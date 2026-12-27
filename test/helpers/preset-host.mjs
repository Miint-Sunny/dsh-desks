import childProcess, { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:net'
import { lspPackages } from '../../lib/lsp-config.js'

export const repository = fileURLToPath(new URL('../..', import.meta.url))

export const presetHostAvailable = (app = process.env.DSH_APP) => Boolean(app && existsSync(app))

const presetCli = app => join(app, 'Contents/Resources/runtime/cli/bin/dsh')

/** 临时宿主的 --version 和 LSP 检查都使用 getDshRuntimeVersion，保留完整的预发布版本号。 */
export function lspDependencies({ app = process.env.DSH_APP, fixtures = process.env.DSH_LSP_FIXTURES, match = true } = {}) {
  const version = childProcess.execFileSync(presetCli(app), ['--version'], { encoding: 'utf8', timeout: 5000, env: { PATH: '/usr/bin:/bin' } }).trim()
  const current = 'lsp-' + version
  const fixture = readdirSync(fixtures, { withFileTypes: true })
    .find(entry => entry.isDirectory() && /^lsp-\d/.test(entry.name) && (entry.name === current) === match)?.name
  if (!fixture) return
  return Object.fromEntries(lspPackages.map(name => [name, resolve(fixtures, fixture, 'node_modules', name)]))
}

export async function presetHost({ app = process.env.DSH_APP, rows = [], dependencies = {}, bundles = [], inspect = '', files = {}, packageName = '@miint-sunny/dsh-workbench', source = repository, timeout = 30000, waitForMcp = false } = {}) {
  if (!app) throw new Error('DSH_APP must point to a disposable App copy')
  const appPath = realpathSync(app)
  for (const root of [source, ...Object.values(dependencies)]) {
    const inside = relative(realpathSync(root), appPath)
    if (inside === '' || (inside !== '..' && !inside.startsWith('..' + sep) && !inside.startsWith(sep))) {
      throw new Error('DSH_APP must be outside linked plugin roots: HMR treats nested App ASAR files as plugin sources')
    }
  }
  const dir = mkdtempSync(join(tmpdir(), 'dwb-presets-'))
  const home = join(dir, 'home'), profile = join(home, 'profiles', 'preset-host')
  mkdirSync(join(profile, 'node_modules'), { recursive: true })
  const links = { [packageName]: source, ...dependencies }
  for (const [name, source] of Object.entries(links)) {
    const target = join(profile, 'node_modules', name)
    mkdirSync(resolve(target, '..'), { recursive: true })
    symlinkSync(source, target, 'dir')
  }
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ name: 'workbench-preset-test', private: true,
    dependencies: Object.fromEntries(Object.entries(links).map(([name, path]) => [name, 'link:' + path])),
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', packageName, ...bundles] } },
  }))
  writeFileSync(join(profile, 'cordis.yml'), '[]\n')
  writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'nodeLinker: hoisted\nautoInstallPeers: false\nminimumReleaseAgeStrict: true\n')
  for (const [name, text] of Object.entries(files)) writeFileSync(join(profile, name), text)
  writeFileSync(join(profile, 'inspect.mjs'), `
import { writeFileSync } from 'node:fs'
export const inject = ['agentPresets', 'loader', 'tools']
export function apply(ctx) {
  let stopped = false
  const registry = ctx.agentPresets, loader = ctx.loader, tools = ctx.tools
  const timer = setTimeout(async () => {
    try {
      await loader.await()
      if (stopped) return
      // 共享 MCP 在加载完成后才连接，等两个模式的说明都写出结果。
      for (const until = Date.now() + 5000; ${waitForMcp} && Date.now() < until; await new Promise(r => setTimeout(r, 10))) {
        const modes = (await registry.list()).filter(row => ['dsh-workbench-coding', 'dsh-workbench-full'].includes(row.id))
        if (modes.every(row => /MCP/.test(row.description))) break
      }
      if (stopped) return
      const roster = await registry.list()
      if (stopped) return
      const compositions = await registry.compositionInventory()
      if (stopped) return
      const toolNames = {}
      for (const preset of roster.filter(row => row.broken === undefined)) {
        const lease = await registry.acquireScope(preset.id)
        try { toolNames[preset.id] = tools.getAll(lease.key).map(tool => tool.name).sort() }
        finally { await lease[Symbol.asyncDispose]() }
        if (stopped) return
      }
      const extra = await (async () => { ${inspect}; return {} })()
      if (stopped) return
      const rootRows = [...loader.entries()].map(entry => ({ id: entry.options.id, module: entry.options.name, state: entry.fiber?.state, disabled: entry.disabled }))
      writeFileSync(${JSON.stringify(join(dir, 'result.json'))}, JSON.stringify({ roster, compositions, toolNames, rootRows, extra }))
      process.exit(0)
    } catch (error) { if (!stopped) { console.error('PRESET_INSPECTION_FAILED', error); process.exit(1) } }
  }, 0)
  ctx.effect(() => () => { stopped = true; clearTimeout(timer) })
}
`)
  writeFileSync(join(profile, 'cordis.patch.yml'), JSON.stringify([...rows, { insert: [{ id: 'preset-host-inspect', name: './inspect.mjs' }] }]))
  const port = await new Promise((res, reject) => {
    const server = createServer().once('error', reject).listen(0, '127.0.0.1', () => {
      const value = server.address().port
      server.close(() => res(value))
    })
  })
  const env = { HOME: join(dir, 'user'), PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8',
    DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', npm_config_offline: 'true', npm_config_update_notifier: 'false' }
  mkdirSync(env.HOME)
  const child = spawn(presetCli(app), ['--profile', 'preset-host', '--port', String(port), '--no-open'],
    { cwd: dir, env, stdio: ['pipe', 'pipe', 'pipe'] })
  let log = ''
  child.stdout.on('data', chunk => { log += chunk })
  child.stderr.on('data', chunk => { log += chunk })
  const timer = setTimeout(() => child.kill('SIGKILL'), timeout)
  try {
    const code = await new Promise((res, reject) => { child.once('exit', res); child.once('error', reject) })
    log = log.replace(/([?&]token=)[^\s]+/g, '$1[temporary-token]')
    if (code !== 0) throw new Error(`Preset Host exited ${code}:\n${log}`)
    return { ...JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8')), log }
  } finally {
    clearTimeout(timer)
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    rmSync(dir, { recursive: true, force: true })
  }
}
