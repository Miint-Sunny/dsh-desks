import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import test from 'node:test'
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { lspDependencies, presetHost, presetHostAvailable } from './helpers/preset-host.mjs'
import { buildPacks } from '../scripts/build-packs.mjs'

const ids = ['dsh-workbench-coding', 'dsh-workbench-full']
const host = { skip: !presetHostAvailable() && 'requires a disposable DSH_APP', timeout: 60000 }
function scratch(t) { const dir = mkdtempSync(join(tmpdir(), 'dwb-138-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir }
function healthy(result) {
  for (const id of ids) {
    const row = result.roster.find(row => row.id === id)
    assert(row, result.log); assert.equal(row.broken, undefined, result.log)
  }
  assert.equal(result.rootRows.find(row => row.id === 'dsh-workbench-presets')?.state, 2, result.log)
}
function mcpExport(dir, config) {
  const file = join(dir, 'mcp.json')
  writeFileSync(file, JSON.stringify({ version: 1, target: 'dsh-desktop', servers: [{ name: '@deepseek-ai/dsh-mcp-client', config }] }))
  return file
}
const reconcile = `
  const { pathToFileURL } = await import('node:url')
  const profile = ctx.get('profileContext')
  const { reconcileProfilePatches } = await loader.internal.import('@deepseek-ai/dsh-app-boot', pathToFileURL(profile.installAnchor).href, {})
  const base = structuredClone(loader.resolve('include').options.config.patches)
`

test('preset names and descriptions follow live DSH language', host, async () => {
  const result = await presetHost({ rows: [{ id: 'locale', config: { preference: 'en' } }], inspect: `
    const states = [await registry.list()]
    for (const preference of ['zh', 'en']) {
      await ctx.get('settings').update('locale', { preference })
      states.push(await registry.list())
    }
    return { states }
  ` })
  healthy(result)
  for (const [index, roster] of result.extra.states.entries()) {
    const chinese = index === 1
    for (const id of ids) {
      const row = roster.find(row => row.id === id); assert(row)
      assert.equal(/[\u3400-\u9fff]/.test(row.name), chinese, row.name)
      assert.equal(/[\u3400-\u9fff]/.test(row.description), chinese, row.description)
    }
  }
})

test('explicit preset locale overrides the DSH language', host, async () => {
  const result = await presetHost({ rows: [{ id: 'locale', config: { preference: 'en' } },
    { id: 'dsh-workbench-presets', config: { locale: 'zh' } }],
    inspect: `await ctx.get('settings').update('locale', { preference: 'en' }); return { roster: await registry.list() }` })
  healthy(result)
  for (const row of result.extra.roster.filter(row => ids.includes(row.id))) assert.match(row.name, /[\u3400-\u9fff]/)
})

test('unrelated row toggles keep both presets present and retain MCP processes', host, async t => {
  const dir = scratch(t), starts = join(dir, 'starts.jsonl')
  const fixture = join(dir, 'mcp.mjs')
  const original = readFileSync(fileURLToPath(new URL('./fixtures/mcp-preset-server.mjs', import.meta.url)), 'utf8')
  writeFileSync(fixture, `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(starts)}, JSON.stringify(process.pid)+'\\n');\n` + original)
  const file = mcpExport(dir, { serverName: 'fixture', transport: 'stdio', command: process.execPath, args: [fixture] })
  const result = await presetHost({ waitForMcp: true, rows: [{ id: 'dsh-workbench-presets', config: { mcpConfigFile: file } },
    { insert: [{ id: 'unrelated-row', name: './unrelated.mjs', disabled: true }] }],
    files: { 'unrelated.mjs': `export async function apply() { await new Promise(r => setTimeout(r, 80)) }` }, inspect: `
      ${reconcile}
      const { readFileSync } = await import('node:fs')
      const started = () => readFileSync(${JSON.stringify(starts)}, 'utf8').trim().split('\\n').map(Number).sort()
      const pluginManager = ctx.get('pluginManager')
      const entry = (await pluginManager.listPlugins()).find(row => row.patchId === 'unrelated-row')
      const before = started(), missing = [], reads = []
      const timer = setInterval(() => { for (const id of ${JSON.stringify(ids)}) reads.push(registry.resolve(id).catch(() => missing.push(id))) }, 1)
      try {
        for (const disabled of [false, true, false, true]) {
          await pluginManager.setPluginEnabled(entry.entryId, !disabled)
        }
      } finally { clearInterval(timer) }
      await Promise.all(reads)
      await ctx.get('settings').update('locale', { preference: 'zh' })
      await registry.list()
      return { before, after: started(), missing, samples: reads.length, roster: await registry.list() }
    ` })
  healthy(result)
  t.diagnostic(JSON.stringify({ before: result.extra.before, after: result.extra.after, missing: result.extra.missing, samples: result.extra.samples }))
  assert(result.extra.before.length >= 2)
  assert(result.extra.samples > 0)
  assert.deepEqual(result.extra.missing, [])
  assert.deepEqual(result.extra.after, result.extra.before)
  for (const id of ids) assert(result.toolNames[id].includes('mcp__fixture__probe'))
})

test('throwing disabled expressions are treated as disabled without losing modes', host, async () => {
  const result = await presetHost({ rows: [{ insert: [{ id: 'invalid-expression', name: 'cordis:group', group: true,
    disabled: { __jsExpr: 'missingVariable.value' }, config: [] }] }] })
  healthy(result)
})

test('presets row exposes bilingual plugin metadata through the official manager', host, async () => {
  const result = await presetHost({ inspect: `return { bundles: await ctx.get('pluginManager').listBundles() }` })
  const row = result.extra.bundles.find(b => b.name === '@miint-sunny/dsh-workbench').rows.find(r => r.rowId === 'dsh-workbench-presets')
  for (const lang of ['zh', 'en']) {
    assert(row.meta?.title?.[lang], JSON.stringify(row))
    assert(row.meta?.description?.[lang], JSON.stringify(row))
    assert.doesNotMatch(row.meta.title[lang], /dsh-workbench\//)
  }
})

test('根据临时宿主的完整版本选择匹配和不匹配的 LSP 夹具', t => {
  const app = scratch(t), fixtures = join(app, 'fixtures')
  let version = '0.3.0-rc.5'
  t.mock.method(childProcess, 'execFileSync', (command, args) => {
    assert.equal(command, join(app, 'Contents/Resources/runtime/cli/bin/dsh'))
    assert.deepEqual(args, ['--version'])
    return version + '\n'
  })
  mkdirSync(join(fixtures, 'lsp-0.3.0-rc.5'), { recursive: true })
  assert.equal(lspDependencies({ app, fixtures, match: false }), undefined)
  version = '0.3.0-rc.4'
  assert.equal(lspDependencies({ app, fixtures }), undefined)
  version = '0.3.0-rc.5'
  mkdirSync(join(fixtures, 'lsp-0.3.0-rc.4'))
  for (const [match, expected] of [[true, 'lsp-0.3.0-rc.5'], [false, 'lsp-0.3.0-rc.4']]) {
    const dependencies = lspDependencies({ app, fixtures, match })
    for (const name of ['@deepseek-ai/dsh-lsp', '@deepseek-ai/dsh-lsp-stdio', '@deepseek-ai/dsh-tool-lsp']) {
      assert.equal(dependencies[name], join(fixtures, expected, 'node_modules', name))
    }
  }
  version = '0.3.0-rc.4'
  assert.equal(lspDependencies({ app, fixtures })['@deepseek-ai/dsh-lsp'], join(fixtures, 'lsp-0.3.0-rc.4/node_modules/@deepseek-ai/dsh-lsp'))
})

test('directories in any language server path omit LSP without breaking either preset',
  { ...host, skip: !(presetHostAvailable() && process.env.DSH_LSP_CONFIG && process.env.DSH_LSP_FIXTURES) && 'requires cached LSP fixtures' }, async t => {
    const dependencies = lspDependencies()
    if (!dependencies) return t.skip('requires LSP fixtures matching the disposable DSH host')
    const dir = scratch(t), { lsp } = JSON.parse(readFileSync(process.env.DSH_LSP_CONFIG, 'utf8'))
    for (const key of ['nodePath', 'serverPath', 'typescriptPath']) {
      const result = await presetHost({ dependencies, rows: [{ id: 'dsh-workbench-presets', config: { lsp: { ...lsp, [key]: dir } } }] })
      healthy(result)
      for (const id of ids) { assert(!result.toolNames[id].includes('lsp'), key); assert.match(result.roster.find(row => row.id === id).description, /not configured|未配置语言服务器/) }
    }
  })

for (const [label, fields] of [
  ['startup failure', { command: '/nonexistent/mcp', failOnStartupError: true }],
  ['invalid reconnect', { reconnect: { initialDelayMs: 500, maxDelayMs: 100 } }],
  ['malformed template', { expandTemplates: true, command: '${broken}' }],
  ['missing credential', { expandTemplates: true, env: { TOKEN: '${credential:CHORE138_MISSING}' } }],
]) test(`MCP ${label} preserves both modes and reports MCP not loaded`, host, async t => {
  const file = mcpExport(scratch(t), { serverName: 'fixture', transport: 'stdio', command: process.execPath,
    args: [fileURLToPath(new URL('./fixtures/mcp-preset-server.mjs', import.meta.url))], startupTimeoutMs: 100, reconnect: { enabled: false }, ...fields })
  const result = await presetHost({ waitForMcp: true, rows: [{ id: 'dsh-workbench-presets', config: { mcpConfigFile: file } }] })
  healthy(result)
  for (const id of ids) {
    assert.match(result.roster.find(row => row.id === id).description, /共享 MCP 未加载|Shared MCP not loaded/)
    assert.equal(result.toolNames[id].some(n => n.startsWith('mcp__')), false)
  }
})

test('Guard Desk keeps on-demand tool loading on for Code mode', host, async t => {
  const dir = scratch(t), packageName = 'dsh-guard-desk'
  const source = buildPacks({ output: join(dir, 'packs') }).find(pack => pack.name === packageName).dir
  const result = await presetHost({ packageName, source, inspect: `
    const handle = await ctx.get('agents').create({ sessionId: 'small-discovery', meta: { cwd: process.cwd(), agentPreset: 'dsh-workbench-coding' },
      setup: async scope => { await registry.mount(scope, 'dsh-workbench-coding') } })
    try {
      handle.agent.session.append('turn/start', { turn: 1 })
      const visible = tools.getAll(handle.agent).map(t => t.name)
      const discover = tools.get('workbench_discover_tools', handle.agent)
      const matches = discover ? await discover.execute({ query: 'schedule_list' }, { agent: handle.agent }) : { matches: [] }
      const all = [...new Set([...visible, ...matches.matches.map(value => value.split(' — ', 1)[0])])]
      return { all, visible, bundles: await ctx.get('pluginManager').listBundles() }
    } finally { await handle.dispose() }
  ` })
  healthy(result)
  assert(result.extra.visible.includes('workbench_discover_tools'))
  assert(result.extra.visible.includes('read'))
  assert(result.extra.all.includes('schedule_list'))
  assert(!result.extra.visible.includes('schedule_list'))
  const row = result.extra.bundles.find(b => b.name === packageName).rows.find(r => r.rowId === 'dsh-workbench-tool-discovery')
  assert.match(row.meta.description.zh, /代码模式/)
  assert.match(row.meta.description.en, /Code mode/)
})

test('connected MCP disconnects visibly while both base presets stay healthy', host, async t => {
  const dir = scratch(t), starts = join(dir, 'starts.jsonl'), fixture = join(dir, 'mcp.mjs')
  writeFileSync(fixture, `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(starts)}, JSON.stringify(process.pid)+'\\n');\n` +
    readFileSync(fileURLToPath(new URL('./fixtures/mcp-preset-server.mjs', import.meta.url)), 'utf8'))
  const file = mcpExport(dir, { serverName: 'fixture', transport: 'stdio', command: process.execPath, args: [fixture], reconnect: { enabled: false } })
  const result = await presetHost({ waitForMcp: true, rows: [{ id: 'dsh-workbench-presets', config: { mcpConfigFile: file } }], inspect: `
    const { readFileSync } = await import('node:fs')
    const pids = readFileSync(${JSON.stringify(starts)}, 'utf8').trim().split('\\n').map(Number)
    const before = await registry.list()
    for (const pid of pids) { try { process.kill(pid, 'SIGTERM') } catch (e) { if (e.code !== 'ESRCH') throw e } }
    const until = Date.now() + 3000; let after
    do {
      after = await registry.list()
      if (after.filter(r => ${JSON.stringify(ids)}.includes(r.id)).every(r => /not loaded|未加载/.test(r.description))) break
      await new Promise(r => setTimeout(r, 10))
    } while (Date.now() < until)
    return { before, after }
  ` })
  healthy(result)
  for (const id of ids) {
    assert.match(result.extra.before.find(r => r.id === id).description, /Shared MCP loaded|已加载共享 MCP/)
    const row = result.extra.after.find(r => r.id === id)
    assert(row); assert.equal(row.broken, undefined)
    assert.match(row.description, /Shared MCP not loaded|共享 MCP 未加载/)
  }
})

test('连接期间发出的消息等共享 MCP 连接后才开始，第一步就有这些工具', host, async t => {
  const dir = scratch(t), fixture = join(dir, 'slow-mcp.mjs')
  writeFileSync(fixture, readFileSync(fileURLToPath(new URL('./fixtures/mcp-preset-server.mjs', import.meta.url)), 'utf8')
    .replace("input.on('line', line =>", "input.on('line', async line =>")
    .replace("  let result = {}", "  if (request.method === 'initialize') await new Promise(r => setTimeout(r, 1500))\n  let result = {}"))
  const file = mcpExport(dir, { serverName: 'fixture', transport: 'stdio', command: process.execPath, args: [fixture] })
  const result = await presetHost({ rows: [{ id: 'dsh-workbench-presets', config: { mcpConfigFile: file } }], inspect: `
    const id = 'dsh-workbench-full'
    const { agent, dispose } = await ctx.get('agents').create({ sessionId: 'first-message', meta: { cwd: process.cwd(), agentPreset: id },
      setup: async scope => { await registry.mount(scope, id) } })
    try {
      const names = () => tools.getAll(agent).map(tool => tool.name).filter(name => name.startsWith('mcp__'))
      const before = names(), started = Promise.withResolvers()
      ctx.on('session/event', (session, event) => { if (session === agent.session && event.type === 'turn/start') started.resolve(names()) })
      agent.followup({ id: 'first', role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } })
      return { before, status: agent.status, first: await started.promise }
    } finally { await dispose() }
  ` })
  healthy(result)
  assert.deepEqual(result.extra, { before: [], status: 'idle', first: ['mcp__fixture__probe'] })
})

test('disabling the runtime during MCP handshake leaves no presets or child process', host, async t => {
  const dir = scratch(t), starts = join(dir, 'starts.jsonl'), fixture = join(dir, 'slow-mcp.mjs')
  let server = readFileSync(fileURLToPath(new URL('./fixtures/mcp-preset-server.mjs', import.meta.url)), 'utf8')
  server = server.replace("input.on('line', line =>", "input.on('line', async line =>")
    .replace("  let result = {}", "  if (request.method === 'initialize') await new Promise(r => setTimeout(r, 250))\n  let result = {}")
  writeFileSync(fixture, `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(starts)}, JSON.stringify(process.pid)+'\\n');\n` + server)
  const file = mcpExport(dir, { serverName: 'fixture', transport: 'stdio', command: process.execPath, args: [fixture], startupTimeoutMs: 2000, reconnect: { enabled: true, initialDelayMs: 40, maxDelayMs: 40 } })
  const result = await presetHost({ inspect: `
    const { existsSync, readFileSync } = await import('node:fs')
    const entry = [...loader.entries()].find(row => row.options.id === 'dsh-workbench-presets')
    const updating = entry.fiber.update({ mcpConfigFile: ${JSON.stringify(file)} }, true)
    const until = Date.now() + 3000
    while (!existsSync(${JSON.stringify(starts)}) && Date.now() < until) await new Promise(r => setTimeout(r, 5))
    if (!existsSync(${JSON.stringify(starts)})) throw new Error('MCP handshake never began')
    await entry.update({ disabled: true })
    await updating
    const pids = readFileSync(${JSON.stringify(starts)}, 'utf8').trim().split('\\n').map(Number)
    const alive = () => pids.filter(pid => { try { process.kill(pid, 0); return true } catch (e) { if (e.code === 'ESRCH') return false; throw e } })
    while (alive().length && Date.now() < until) await new Promise(r => setTimeout(r, 10))
    await new Promise(r => setTimeout(r, 120))
    const finalPids = readFileSync(${JSON.stringify(starts)}, 'utf8').trim().split('\\n').map(Number)
    return { roster: await registry.list(), pids, finalPids, alive: alive() }
  ` })
  assert(result.extra.pids.length > 0)
  assert.deepEqual(result.extra.alive, [])
  assert.deepEqual(result.extra.finalPids, result.extra.pids)
  assert.deepEqual(result.extra.roster.filter(row => ids.includes(row.id)), [])
})

test('连接期间已有会话时停用或修改配置，正在连接的服务器进程也会结束', host, async t => {
  const dir = scratch(t), fixture = join(dir, 'hung-mcp.mjs')
  // 一直不回答 initialize。每个配置把进程号写到自己的文件。
  writeFileSync(fixture, `import { appendFileSync } from 'node:fs'; appendFileSync(process.argv[2], process.pid + '\\n'); process.stdin.resume()`)
  const [first, second] = ['first', 'second'].map(name => {
    const pids = join(dir, name + '.pids'), folder = join(dir, name)
    writeFileSync(pids, ''); mkdirSync(folder)
    return { pids, file: mcpExport(folder, { serverName: 'fixture', transport: 'stdio', command: process.execPath, args: [fixture, pids] }) }
  })
  const result = await presetHost({ rows: [{ id: 'dsh-workbench-presets', config: { mcpConfigFile: first.file } }], inspect: `
    const { readFileSync } = await import('node:fs')
    const entry = [...loader.entries()].find(row => row.options.id === 'dsh-workbench-presets')
    const alive = path => readFileSync(path, 'utf8').split('\\n').filter(Boolean).map(Number)
      .filter(pid => { try { process.kill(pid, 0); return true } catch (e) { if (e.code === 'ESRCH') return false; throw e } }).length
    const until = async test => { for (const end = Date.now() + 5000; !test() && Date.now() < end;) await new Promise(r => setTimeout(r, 10)); return test() }
    const open = id => ctx.get('agents').create({ sessionId: id, meta: { cwd: process.cwd(), agentPreset: 'dsh-workbench-full' },
      setup: async scope => { await registry.mount(scope, 'dsh-workbench-full') } })
    const sessions = [], seen = {}
    try {
      seen.firstStarted = await until(() => alive(${JSON.stringify(first.pids)}) >= 2)
      sessions.push(await open('uses-first'))
      await entry.fiber.update({ mcpConfigFile: ${JSON.stringify(second.file)} }, true)
      seen.firstEnded = await until(() => alive(${JSON.stringify(first.pids)}) === 0)
      seen.secondStarted = await until(() => alive(${JSON.stringify(second.pids)}) >= 2)
      sessions.push(await open('uses-second'))
      await entry.update({ disabled: true })
      seen.secondEnded = await until(() => alive(${JSON.stringify(second.pids)}) === 0)
      return seen
    } finally { for (const session of sessions) await session.dispose() }
  ` })
  assert.deepEqual(result.extra, { firstStarted: true, firstEnded: true, secondStarted: true, secondEnded: true }, result.log)
})

test('预设宿主路径不存在时与未指定一样跳过', async t => {
  const dir = scratch(t)
  assert.equal(presetHostAvailable(join(dir, 'missing.app')), false)
  assert.equal(presetHostAvailable(''), false)
  assert.equal(presetHostAvailable(dir), true)
})
