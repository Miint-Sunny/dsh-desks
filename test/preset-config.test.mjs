import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerHooks } from 'node:module'
import { officialPresetPair, declaredPresetIds, readPresetConfiguration } from '../lib/preset-config.js'
import { registerPresetMcp, presetMcpGroup, forgetPresetMcp } from '../lib/preset-mcp-state.js'
import { apply as applyPresetMcp, inject as presetMcpInject } from '../lib/preset-mcp.js'

test('runtime presets keep current official tools and expressions, ordered between Standard and PTC', () => {
  const plugins = [{ id: 'new-tool', name: '@official/new-tool', disabled: { __jsExpr: 'process.platform === "win32"' } }]
  const patch = (id, order) => [{ insert: [{ name: '@deepseek-ai/dsh-agent-preset', config: { id, order, plugins } }] }]
  const result = officialPresetPair(patch('standard', 10), patch('ptc', 30))
  assert.deepEqual(result.plugins, plugins)
  assert.equal(result.orders.coding, 12)
  assert.equal(result.orders.full, 14)
  result.plugins[0].id = 'changed'
  assert.equal(plugins[0].id, 'new-tool')
  assert.throws(() => officialPresetPair(patch('standard', 30), patch('ptc', 10)), /order/)
})

test('only enabled legacy declarations reserve IDs, irrespective of row order or disabled groups', () => {
  const row = id => ({ name: '@deepseek-ai/dsh-agent-preset', config: { id } })
  const rows = [row('dsh-workbench-coding'), { ...row('dsh-workbench-full'), disabled: true },
    { name: 'cordis:group', group: true, disabled: true, config: [row('disabled-group')] }]
  assert.deepEqual([...declaredPresetIds(rows)], ['dsh-workbench-coding'])
  assert.deepEqual([...declaredPresetIds([...rows].reverse())], ['dsh-workbench-coding'])
})

test('optional exported MCP preserves four configurations without adding any for unconfigured profiles', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dwb-preset-config-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mcpConfigFile = join(dir, 'mcp.json'), configFile = join(dir, 'lsp.json')
  const servers = ['example-a', 'example-b', 'example-c', 'example-d'].map(serverName => ({
    id: 'fixture-mcp-' + serverName, name: '@deepseek-ai/dsh-mcp-client',
    config: { serverName, transport: 'stdio', command: '/fixture/mcp', env: { SECRET: 'fixture-only' } },
  }))
  writeFileSync(mcpConfigFile, JSON.stringify({ version: 1, target: 'dsh-desktop', servers }))
  writeFileSync(configFile, JSON.stringify({ lsp: { nodePath: '/n', serverPath: '/s', typescriptPath: '/t' } }))
  const result = readPresetConfiguration({ configFile, mcpConfigFile })
  assert.deepEqual(result.mcpRows.map(row => row.config), servers.map(row => row.config))
  assert.equal(result.lsp.nodePath, '/n')
  assert.deepEqual(readPresetConfiguration().mcpRows, [])
  servers[3].config.serverName = 'example-a'
  writeFileSync(mcpConfigFile, JSON.stringify({ version: 1, target: 'dsh-desktop', servers }))
  const bad = readPresetConfiguration({ mcpConfigFile })
  assert.deepEqual(bad.mcpRows, [])
  assert.equal(bad.mcpUnavailable, true)
  assert(!JSON.stringify(bad).includes('fixture-only'))
})

test('optional MCP state is keyed by the Cordis root context symbol', () => {
  const root = {}
  const first = { [Symbol.for('cordis.root')]: root }
  const second = { [Symbol.for('cordis.root')]: root }
  const initial = registerPresetMcp(first, 'generation', [])
  initial.set('fiber', true)
  assert.equal(presetMcpGroup(second, 'generation').states.get('fiber'), true)
  initial.delete('fiber')
  forgetPresetMcp(second, 'generation')
  assert.equal(presetMcpGroup(first, 'generation'), undefined)
})

const presetHooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@deepseek-ai/dsh-app-boot') return {
      url: 'data:text/javascript,' + encodeURIComponent("export const getDshRuntimeVersion = () => '0.3.0-rc.1'"),
      format: 'module', shortCircuit: true,
    }
    return next(specifier, context)
  },
})
let applyRuntimePresets
try { ({ apply: applyRuntimePresets } = await import('../lib/presets.js')) } finally { presetHooks.deregister() }

function presetFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dwb-preset-entries-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const anchor = join(dir, 'node_modules/@deepseek-ai/dsh-app-boot/lib/index.js')
  const webPresets = join(dir, 'node_modules/@deepseek-ai/dsh-web-app/presets')
  mkdirSync(join(dir, 'node_modules/@deepseek-ai/dsh-app-boot/lib'), { recursive: true })
  mkdirSync(webPresets, { recursive: true })
  writeFileSync(anchor, '')
  writeFileSync(join(dir, 'node_modules/@deepseek-ai/dsh-app-boot/package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-app-boot' }))
  writeFileSync(join(dir, 'node_modules/@deepseek-ai/dsh-web-app/package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-web-app' }))
  for (const [id, order] of [['standard', 1], ['ptc', 3]]) {
    writeFileSync(join(webPresets, id + '.patch.yml'), JSON.stringify([{ insert: [{ name: '@deepseek-ai/dsh-agent-preset', config: {
      id, order, plugins: [{ id: 'fixture-tool', name: '@fixture/tool' }],
    } }] }]))
  }
  const parseCalls = [], registered = [], active = new Map()
  const disposals = [], tree = { entries: () => [], root: { data: [] }, cache: { data: [] }, ctx: { fiber: { entry: {} } } }
  let patchContext
  const loader = {
    entries: () => [],
    internal: { async import(id) {
      if (id === '@deepseek-ai/cordis-plugin-include') return {
        parseEntryYaml(...args) { parseCalls.push(args.length); return JSON.parse(args[0]) },
        applyEntryPatches(_rows, patches) { return { data: patches.flatMap(patch => patch.insert ?? []) } },
      }
      if (id === '@deepseek-ai/cordis-plugin-loader') return { isJsExpr: () => false, evaluate: () => false }
      if (id.endsWith('/package.json')) return { default: { version: '0.3.0-rc.1' } }
      throw new Error('Unexpected internal import ' + id)
    } },
  }
  const profile = { dir, installAnchor: anchor }
  const ctx = {
    [Symbol.for('cordis.root')]: {},
    fiber: { entry: { parent: { tree } } },
    loader,
    agentPresets: { async register(definition) {
      registered.push(definition); active.set(definition.id, definition)
      return async () => { disposals.push(definition.id); active.delete(definition.id) }
    } },
    get(name) { return name === 'profileContext' ? profile : name === 'loader' ? loader : undefined },
    on(name, listener) { if (name === 'loader/patch-context') patchContext = listener; return () => {} },
    effect(register) { return register() },
  }
  const entry = tree.ctx.fiber.entry
  entry.options = { config: { patches: [] } }
  return { ctx, dir, registered, active, tree, parseCalls, disposals,
    patch: next => patchContext(entry, next ?? (async () => {})) }
}

test('停用默认的代码模式或全开模式时仅新会话暂用标准模式，重新启用后恢复', async t => {
  const { ctx, active } = presetFixture(t)
  const groupCleanup = [], rows = []
  ctx.fiber.entry.parent.ctx = { effect: start => groupCleanup.push(start()) }
  ctx.effect = start => rows.push(start())
  const registry = ctx.agentPresets
  const resolve = registry.resolve = async function (id = this.defaultId) {
    if (!active.has(id)) throw Object.assign(new Error(id), { code: 'agent-preset/not-found', details: { agentPreset: id } })
    return { id }
  }
  active.set('standard', {})
  for (const id of ['dsh-workbench-coding', 'dsh-workbench-full']) {
    registry.defaultId = id
    await applyRuntimePresets(ctx)
    assert.equal((await registry.resolve()).id, id)
    await rows.pop()()
    assert.equal((await registry.resolve()).id, 'standard')
    assert.equal(registry.defaultId, id)
    await assert.rejects(registry.resolve(id), { code: 'agent-preset/not-found' })
    active.set(id, {})
    assert.equal((await registry.resolve()).id, id)
    active.delete(id)
    await applyRuntimePresets(ctx)
    assert.equal((await registry.resolve()).id, id)
    await rows.pop()()
  }
  registry.defaultId = 'other'
  await assert.rejects(registry.resolve(), { code: 'agent-preset/not-found' })
  registry.defaultId = 'standard'
  assert.equal((await registry.resolve()).id, 'standard')
  registry.defaultId = 'dsh-workbench-coding'
  active.delete('standard')
  await assert.rejects(registry.resolve(), { code: 'agent-preset/not-found' })
  for (const dispose of groupCleanup.reverse()) dispose()
  assert.equal(registry.resolve, resolve)
})

test('runtime presets parse Include YAML with parseEntryYaml and mount both custom presets', async t => {
  const { ctx, registered, active, tree, parseCalls, disposals, patch } = presetFixture(t)
  await applyRuntimePresets(ctx)
  assert.deepEqual(parseCalls, [1, 1])
  assert.deepEqual(registered.map(row => row.plugins[0]?.id), ['fixture-tool', 'fixture-tool'])
  assert.deepEqual(registered.map(row => row.order), [1.2, 1.4])
  const presetEntry = tree.ctx.fiber.entry
  presetEntry.options = { config: { patches: [{ insert: [{
    id: 'dsh-workbench-coding', name: '@deepseek-ai/dsh-agent-preset', config: { id: 'dsh-workbench-coding' },
  }] }] } }
  tree.cache.data = [{ id: 'runtime-row', name: '@fixture/runtime-row' }]
  await patch(async () => {
    tree.root.data = [{ name: '@deepseek-ai/dsh-agent-preset', config: { id: 'dsh-workbench-coding' } }]
    return 'patched'
  })
  assert.deepEqual(disposals, ['dsh-workbench-coding'])
  assert.deepEqual([...active.keys()], ['dsh-workbench-full'])
})

const local = { serverName: 'local', transport: 'stdio', command: '/fixture-private/bin/example',
  args: ['fixture-private-arg', 'value'], env: { EXAMPLE: 'fixture-private-env' }, cwd: '/fixture-private',
  extra: { data: 'fixture-private-extra' } }
const remote = { serverName: 'remote', transport: 'streamable-http',
  url: 'https://fixture-private:fixture-private@192.0.2.1:8443/s/fixture-private/mcp?q=fixture-private#fixture-private',
  headers: { Example: 'fixture-private-header' } }
function sharedFile(dir, ...servers) {
  const mcpConfigFile = join(dir, 'shared.json')
  writeFileSync(mcpConfigFile, JSON.stringify({ version: 1, target: 'dsh-desktop',
    servers: servers.map(row => ({ name: '@deepseek-ai/dsh-mcp-client', ...row })) }))
  return { mcpConfigFile, locale: 'zh' }
}

test('代码模式和全开模式只公开共享 MCP 摘要，停用项和无效地址也不会泄露原值', async t => {
  const { ctx, dir, registered } = presetFixture(t)
  await applyRuntimePresets(ctx, sharedFile(dir, { config: local }, { config: remote, disabled: true },
    { config: { ...remote, serverName: 'bad', url: 'fixture-private-invalid' } },
    { config: { ...local, serverName: 'win', command: 'C:\\fixture-private\\bin\\example.exe' } }))
  assert.equal(registered.length, 2)
  for (const { plugins } of registered) {
    assert.doesNotMatch(JSON.stringify(plugins), /fixture-private/)
    const [, stdio, http, bad, win] = plugins
    assert.deepEqual(stdio.config.server, { serverName: 'local', transport: 'stdio', command: 'example',
      argsCount: 2, env: { EXAMPLE: '***' } })
    assert.equal(http.disabled, true)
    assert.deepEqual(http.config.server, { serverName: 'remote', transport: 'streamable-http',
      url: 'https://192.0.2.1:8443', headers: { Example: '***' } })
    assert.equal(bad.config.server.url, undefined)
    assert.equal(win.config.server.command, 'example.exe')
  }
})

function adapter(ctx, mounted) {
  let cleanup
  class McpClientHost {
    validate(config) { return config }
    mount(config) {
      mounted.push(config)
      return { ready: Promise.resolve({ current: () => ({ state: 'connected' }), onChange() {} }), dispose() {} }
    }
  }
  return { ...ctx, fiber: {}, isolate() {}, loader: { internal: { import: async () => ({ McpClientHost }) } },
    effect(start) { cleanup = start() }, close: () => cleanup?.() }
}

test('共享 MCP 按宿主和预设版本挂载完整配置，更新和停用不影响旧会话，最后一个会话释放后引用失效', async t => {
  const { ctx, dir, registered, patch } = presetFixture(t)
  const input = sharedFile(dir, { config: local }, { config: remote })
  await applyRuntimePresets(ctx, input)
  const mounted = [], old = adapter(ctx, mounted)
  const mount = (host, i, n = 1) => applyPresetMcp(host, structuredClone(registered[i].plugins[n].config))
  await mount(old, 0)
  assert.deepEqual(mounted[0], { ...local, failOnStartupError: false })
  mounted[0].env.EXAMPLE = 'mutated'
  const updated = { ...local, env: { EXAMPLE: 'new-private-value' } }
  sharedFile(dir, { config: updated }, { config: remote, disabled: true })
  await patch()
  await patch()
  assert.equal(registered.length, 4)
  const current = adapter(ctx, mounted), retained = adapter(ctx, mounted), again = adapter(ctx, mounted)
  await mount(current, 2)
  await mount(retained, 0, 2)
  await mount(again, 0)
  assert.deepEqual(mounted.slice(1), [updated, remote, local].map(config => ({ ...config, failOnStartupError: false })))
  await Promise.all([old.close(), retained.close(), again.close(), current.close()])
  await mount(adapter(ctx, mounted), 0)
  await mount(adapter({ ...ctx, [Symbol.for('cordis.root')]: {} }, mounted), 2)
  await mount(adapter(ctx, mounted), 2, 2)
  assert.equal(mounted.length, 4)
})

test('共享 MCP 注册失败后丢弃引用，不能用摘要尝试启动', async t => {
  for (const sync of [true, false]) {
    const { ctx, dir } = presetFixture(t)
    let config
    ctx.agentPresets.register = definition => {
      config = definition.plugins[1].config
      if (sync) throw new Error('fixture')
      return Promise.reject(new Error('fixture'))
    }
    await assert.rejects(applyRuntimePresets(ctx, sharedFile(dir, { config: local })), /fixture/)
    const mounted = []
    await applyPresetMcp(adapter(ctx, mounted), config)
    assert.deepEqual(mounted, [])
  }
})

test('optional preset MCP observes and disposes a McpClientHost instance', async () => {
  assert.deepEqual(presetMcpInject, ['loader', 'tools'])
  const callbacks = new Set(), cleanup = [], events = [], mounted = [], validated = []
  const hostContexts = []
  const handle = {
    current: () => ({ state: 'connected' }),
    onChange(callback) { callbacks.add(callback); return () => callbacks.delete(callback) },
  }
  class McpClientHost {
    constructor(hostCtx) {
      if (hostCtx.realm !== 'mcpClientHost') throw new Error('Preset services require isolate realms: mcpClientHost')
      hostContexts.push(hostCtx)
    }
    validate(config, path) { validated.push({ config, path }); return { ...config, resolved: true } }
    mount(config) {
      mounted.push(config)
      return { ready: Promise.resolve(handle), async dispose() { mounted.pop() } }
    }
  }
  const ctx = {
    [Symbol.for('cordis.root')]: {},
    fiber: {},
    baseUrl: import.meta.url,
    loader: { internal: { async import(id) { assert.equal(id, '@deepseek-ai/dsh-mcp-client'); return { McpClientHost } } } },
    get(name) {
      if (name === 'profileContext') return undefined
      if (name === 'settings') return { describe: () => [{ ns: 'agent-preset-registry', revision: 3 }] }
      return undefined
    },
    isolate(name) { return { realm: name } },
    emit(...args) { events.push(args) },
    effect(register) { const dispose = register(); cleanup.push(dispose); return dispose },
  }
  const states = registerPresetMcp(ctx, 'generation', [{ config: { serverName: 'fixture', transport: 'stdio', command: 'local-fixture' } }])
  await applyPresetMcp(ctx, { generation: 'generation', server: { serverName: 'fixture' } })
  assert.deepEqual(validated[0].path, ['preset', 'fixture'])
  assert.equal(validated[0].config.failOnStartupError, false)
  assert.equal(hostContexts[0].realm, 'mcpClientHost')
  assert.equal(states.get(ctx.fiber), true)
  assert.equal(callbacks.size, 1)
  const notify = callbacks.values().next().value
  notify({ state: 'disconnected' })
  assert.equal(states.get(ctx.fiber), false)
  await cleanup[0]()
  // 卸载前排队的通知不能重新登记已释放的实例，否则旧版本的配置无法回收。
  notify({ state: 'connected' })
  forgetPresetMcp(ctx, 'generation')
  assert.equal(presetMcpGroup(ctx, 'generation'), undefined)
  assert.equal(callbacks.size, 0)
  assert.equal(mounted.length, 0)
  assert.equal(states.has(ctx.fiber), false)
  assert.equal(events.length, 2)
})

test('optional preset MCP does not mount after the row is disposed during import', async () => {
  let resolveImport
  const cleanup = [], mounted = []
  class McpClientHost {
    validate(config) { return config }
    mount(config) {
      mounted.push(config)
      return { ready: Promise.resolve({ current: () => ({ state: 'connected' }), onChange: () => () => {} }),
        async dispose() { mounted.pop() } }
    }
  }
  const ctx = {
    [Symbol.for('cordis.root')]: {},
    fiber: {},
    baseUrl: import.meta.url,
    loader: { internal: { import: () => new Promise(resolve => { resolveImport = resolve }) } },
    get(name) { return name === 'profileContext' ? undefined : undefined },
    isolate(name) { return { realm: name } },
    effect(register) { const dispose = register(); cleanup.push(dispose); return dispose },
  }

  registerPresetMcp(ctx, 'generation', [{ config: { serverName: 'fixture', transport: 'stdio' } }])
  const applying = applyPresetMcp(ctx, { generation: 'generation', server: { serverName: 'fixture' } })
  while (!resolveImport) await Promise.resolve()
  await cleanup[0]()
  resolveImport({ McpClientHost })
  await applying

  assert.deepEqual(mounted, [])
})
