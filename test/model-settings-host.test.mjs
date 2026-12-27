/**
 * 模型设置并进工作台后的宿主端：model-settings 这一行向功能登记处报到、撤下时除名；
 * 接口挂在工作台的路由前缀 /api/dsh-workbench.model-settings.* 下，不再注册独立插件的 /api/dsh-model-settings.*；
 * OpenCode 会话 ID 是单独的一行 @miint-sunny/dsh-workbench/opencode-session。
 * lib/model-settings/index.js 依赖的 DSH 包（@deepseek-ai/dsh-llm 的消息构造和流累积）用 module.registerHooks 换成替身。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks, syncBuiltinESMExports } from 'node:module'
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { registerRoutes } from '../lib/model-settings/routes.js'

const STUBS = {
  '@deepseek-ai/dsh-llm': 'export const createUserMessage = message => message; export class BlockAssembler {}',
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (Object.hasOwn(STUBS, specifier)) return { url: `data:text/javascript,${encodeURIComponent(STUBS[specifier])}`, format: 'module', shortCircuit: true }
    return nextResolve(specifier, context)
  },
})
const modelSettings = await import('../lib/model-settings/index.js')
const opencodeSession = await import('../lib/model-settings/opencode-session.js')

const ROUTES = ['catalog-protocols', 'check', 'default-model', 'discover', 'providers']
const CAPABILITY_ROUTES = ['/api/dsh-workbench.model-capabilities', '/api/dsh-workbench.model-capabilities/refresh', '/api/dsh-workbench.model-capabilities/open']

/** 假的插件上下文：effect 收下注销函数，inject 直接给出带 connection 的作用域；disposeAll 对应插件页关掉这一行。 */
function fakeContext(services = {}) {
  const disposers = []
  const routes = new Map()
  const listeners = new Map()
  const ctx = {
    on(name, listener) { listeners.set(name, listener) },
    emit(name, ...args) { listeners.get(name)?.(...args) },
    connection: {
      fetch: {
        register(route) {
          routes.set(route.path, route)
          return () => { routes.delete(route.path) }
        },
      },
    },
    effect(body) {
      const dispose = body()
      disposers.push(dispose)
      return dispose
    },
    inject(_names, mount) { return mount(ctx) },
    get: name => services[name],
    disposeAll() { for (const dispose of disposers.splice(0).reverse()) dispose() },
  }
  return { ctx, routes }
}

test('模型设置的接口挂在 /api/dsh-workbench.model-settings.* 与 /api/dsh-workbench.model-capabilities* 下，独立插件的 /api/dsh-model-settings.* 不再注册；撤下这一行时一起撤掉', async () => {
  const { ctx, routes } = fakeContext({ llm: undefined })
  modelSettings.apply(ctx)
  assert.deepEqual([...routes.keys()].sort(), [...CAPABILITY_ROUTES, ...ROUTES.map(name => `/api/dsh-workbench.model-settings.${name}`)].sort())
  assert.equal([...routes.keys()].some(path => path.startsWith('/api/dsh-model-settings.')), false)
  for (const name of ROUTES) assert.deepEqual(routes.get(`/api/dsh-workbench.model-settings.${name}`).methods, ['POST'])
  assert.deepEqual(routes.get('/api/dsh-workbench.model-capabilities').methods, ['GET'])
  assert.deepEqual(routes.get('/api/dsh-workbench.model-capabilities/refresh').methods, ['POST'])
  assert.deepEqual(routes.get('/api/dsh-workbench.model-capabilities/open').methods, ['POST'])
  // DSH 的模型服务不在时照样回答 JSON，说明原因。
  const answer = await routes.get('/api/dsh-workbench.model-settings.check').fetch(new Request('http://x/api', { method: 'POST', body: JSON.stringify({ provider: 'google', model: 'm' }) }))
  assert.equal(answer.status, 503)
  assert.equal((await answer.json()).ok, false)
  ctx.disposeAll()
  assert.equal(routes.size, 0)
})

test('模型设置行配置：Standard Schema 校验默认通过，非法配置返回 issues 且 apply 拒绝加载', () => {
  const ok = modelSettings.Config['~standard'].validate({})
  assert.equal(ok.issues, undefined)
  assert.deepEqual(ok.value, modelSettings.DEFAULT_MODEL_SETTINGS_CONFIG)
  const bad = modelSettings.Config['~standard'].validate({ capabilitiesTimeoutMs: 1 })
  assert.ok(Array.isArray(bad.issues) && bad.issues.length > 0)
  const { ctx, routes } = fakeContext()
  assert.throws(() => modelSettings.apply(ctx, { capabilitiesMaxBytes: 10 }), /capabilitiesMaxBytes/)
  assert.equal(routes.size, 0)
})

test('两行的包内名字：模型设置 @miint-sunny/dsh-workbench/model-settings，OpenCode 会话 ID @miint-sunny/dsh-workbench/opencode-session', () => {
  assert.equal(modelSettings.name, '@miint-sunny/dsh-workbench/model-settings')
  assert.equal(opencodeSession.name, '@miint-sunny/dsh-workbench/opencode-session')
})

test('OpenCode 会话 ID 这一行只听请求头事件', () => {
  const seen = []
  opencodeSession.apply({ on: (event, listener) => seen.push([event, listener]), get: () => undefined })
  assert.deepEqual(seen.map(([event]) => event), ['llm-pi-ai/request-headers'])
})

function storageDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'providers-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/**
 * 照 DSH 写入时的校验（0.3.0-rc.5 和 0.4.0-rc.1 相同）：只看有变化的提供商，先查单独修改，再查模型列表，一次只报第一个型号。
 * installed 是协议混合的提供商的目录：Provider ID → 型号。
 */
function assertServiceable(next, previous, installed) {
  for (const [provider, profile] of Object.entries(next)) {
    const known = installed[provider]
    if (known === undefined || JSON.stringify(profile) === JSON.stringify(previous[provider])) continue
    const override = Object.keys(profile.modelOverrides ?? {}).find(id => !known.includes(id))
    if (override !== undefined) throw new Error(`llm-pi-ai: provider "${provider}" modelOverrides names "${override}", which the installed catalog does not describe`)
    const model = (profile.models ?? []).find(({ id }) => !known.includes(id))
    if (model !== undefined) throw new Error(`llm-pi-ai: provider "${provider}" cannot serve model "${model.id}"; the installed catalog does not list it, and this provider's models use more than one API protocol, so its protocol cannot be inferred; add the model through a custom model API instead`)
  }
}

/** 模拟配置编辑器在锁内同步配置、提交更改。停用文件和原子替换使用真实临时目录。 */
function providerHost(t, providers, { catalog = [], base = {}, defaults, dir = storageDir(t), name = 'lab', installed } = {}) {
  const file = join(dir, 'disabled-providers', name + '.json')
  const pi = { options: { id: 'llm-pi-ai', config: { providers: structuredClone(providers), other: true } } }
  const own = { options: { id: 'dsh-workbench-model-settings', config: { capabilitiesRefreshDays: 0 } } }
  const saved = () => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).providers : {}
  const live = () => pi.options.config.providers
  const writes = []
  let revision = 1
  const editor = {
    configuration: () => [pi, own].map(entry => ({ entry, override: entry.options.config, inherited: {} })),
    async edit(entry, change) {
      await editor.before?.(entry)
      const next = change(structuredClone(entry.options.config), {})
      if (editor.fail === entry) throw new Error('disk')
      if (entry === pi && installed) assertServiceable(next.providers, live(), installed)
      if (entry === own) assert.ok(modelSettings.Config['~standard'].validate(next).value)
      entry.options.config = next
      if (entry === pi) revision++
      writes.push(entry.options.id)
      editor.after?.(entry)
    },
  }
  const settings = { describe: () => [{ ns: pi.options.id, revision, user: pi.options.config, value: pi.options.config, base: { providers: base } }] }
  const llm = { listConfigurableProviders: () => [...new Set([...catalog, ...Object.keys(live())])].map(provider =>
    ({ provider, settingsNs: pi.options.id, settingsPath: ['providers', provider], declared: !catalog.includes(provider) })) }
  const { ctx, routes } = fakeContext({ settings, llm, profileContext: { name }, configEditor: editor, agentDefaultModel: { currentSelection: () => defaults } })
  registerRoutes(ctx, {}, { capabilitiesOptions: { dir } })
  t.after(ctx.disposeAll)
  const send = async body => (await routes.get('/api/dsh-workbench.model-settings.providers').fetch(new Request('http://local/api', {
    method: 'POST', body: JSON.stringify(body),
  }))).json()
  const list = async () => (await send({ action: 'list' })).saved
  const act = async (provider, action, extra = {}) => {
    const prior = (await list()).find(item => item.provider === provider)
    return send({ action, revision, provider, stamp: prior?.stamp, ...extra })
  }
  return { pi, own, live, saved, writes, editor, act, list, send, file, emit: ctx.emit }
}

const companion = { displayName: 'Go (Anthropic Messages)', api: 'anthropic-messages', apiKeyEnv: 'GO_API_KEY',
  baseURL: 'https://example.invalid/v1', models: [{ id: 'extra', contextWindow: 8192, compat: { supportsStrictTools: false } }] }

test('停用只搬用户原值，目录、自定义和带覆盖与附属线路的提供商都能完整恢复', async t => {
  for (const [id, routes] of [
    ['zai-coding-cn', { 'zai-coding-cn': { apiKeyEnv: 'ZAI_CODING_CN_API_KEY' } }],
    ['custom', { custom: { ...companion, displayName: 'My API', retryPolicy: { mode: 'normal', maxRetries: 0 } } }],
    ['go', { go: { modelOverrides: { a: { name: 'A', reasoningEfforts: { high: null } } } }, 'go--anthropic': companion }],
  ]) {
    const initial = { before: {}, ...routes, 'go--openai': { api: 'openai-completions', displayName: 'Other' }, after: {} }
    const host = providerHost(t, initial, { catalog: ['zai-coding-cn', 'go'] })
    assert.equal((await host.act(id, 'disable')).ok, true)
    assert.deepEqual(host.saved()[id].routes, routes)
    assert.deepEqual(Object.keys(host.live()), ['before', 'go--openai', 'after'])
    assert.equal((await host.act(id, 'enable')).ok, true)
    assert.deepEqual(host.live(), initial)
    assert.deepEqual(Object.keys(host.live()), Object.keys(initial))
    assert.equal(host.pi.options.config.other, true)
    assert.deepEqual(host.own.options.config, { capabilitiesRefreshDays: 0 })
    assert.deepEqual(host.writes, ['llm-pi-ai', 'llm-pi-ai'])
  }
})

test('停用期间 DSH 去掉了型号：重新启用时移除这些型号和它们的单独修改，其余原样恢复，并列出移除了哪些', async t => {
  const installed = { go: ['a', 'b'], router: ['a'] }
  const initial = {
    go: { apiKeyEnv: 'GO_API_KEY', models: [{ id: 'gone-1' }, { id: 'a', maxTokens: 1 }, { id: 'gone-2' }, { id: 'b' }] },
    'go--anthropic': companion,
    router: { modelOverrides: { gone: { name: 'Old' }, a: { name: 'Mine' } } },
    only: { modelOverrides: { gone: { name: 'Old' } } },
  }
  const host = providerHost(t, initial, { catalog: ['go', 'router', 'only'], installed: { ...installed, only: ['a'] } })
  for (const id of ['go', 'router', 'only']) assert.equal((await host.act(id, 'disable')).ok, true)
  assert.deepEqual(await host.act('go', 'enable'), { ok: true, removed: ['gone-1', 'gone-2'] })
  assert.deepEqual(await host.act('router', 'enable'), { ok: true, removed: ['gone'] })
  assert.deepEqual(await host.act('only', 'enable'), { ok: true, removed: ['gone'] })
  assert.deepEqual(host.live(), {
    go: { apiKeyEnv: 'GO_API_KEY', models: [{ id: 'a', maxTokens: 1 }, { id: 'b' }] },
    'go--anthropic': companion,
    router: { modelOverrides: { a: { name: 'Mine' } } },
    only: {},
  })
  assert.deepEqual(host.saved(), {})
})

test('固定的模型列表移除后一个型号都不剩时不启用，保留停用的设置并列出型号；不能写成空列表，否则会变成跟随目录', async t => {
  const initial = { go: { models: [{ id: 'gone-1' }, { id: 'gone-2' }] } }
  const host = providerHost(t, initial, { catalog: ['go'], installed: { go: ['a'] } })
  await host.act('go', 'disable')
  assert.deepEqual(await host.act('go', 'enable'), { ok: false, reason: 'models', models: ['gone-1', 'gone-2'] })
  assert.deepEqual(host.live(), {})
  assert.deepEqual(host.saved().go.routes, initial)
})

test('启用被拒绝的其他原因不移除任何内容；报错指向别的提供商时也不移除', async t => {
  const initial = { go: { models: [{ id: 'a' }], modelOverrides: {} } }
  for (const message of ['disk full', 'llm-pi-ai: provider "other" modelOverrides names "a", which the installed catalog does not describe', 'llm-pi-ai: provider "go" modelOverrides names "missing", which the installed catalog does not describe']) {
    const host = providerHost(t, initial, { catalog: ['go'] })
    await host.act('go', 'disable')
    host.editor.before = () => { throw new Error(message) }
    assert.deepEqual(await host.act('go', 'enable'), { ok: false, reason: 'write' }, message)
    assert.deepEqual(host.saved().go.routes, initial, message)
  }
})

test('第二步写入失败时不丢配置，重复停用采用最新值，恢复后能重试清理', async t => {
  const host = providerHost(t, { mine: { displayName: 'A' } })
  host.editor.fail = host.pi
  assert.equal((await host.act('mine', 'disable')).ok, false)
  assert.deepEqual(host.saved().mine.routes, host.live())
  host.live().mine.displayName = 'B'
  host.editor.fail = null
  assert.equal((await host.act('mine', 'disable')).ok, true)
  assert.equal(host.saved().mine.routes.mine.displayName, 'B')
  // 只让清理文件的原子替换失败，检查磁盘原值和已写回的配置都还在。
  const original = readFileSync(host.file)
  const rename = fs.renameSync
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === host.file) throw new Error('disk')
    return rename(from, to)
  })
  syncBuiltinESMExports()
  try {
    assert.equal((await host.act('mine', 'enable')).ok, false)
    assert.deepEqual(host.live(), host.saved().mine.routes)
    assert.deepEqual(readFileSync(host.file), original)
  } finally {
    mock.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal((await host.act('mine', 'enable')).ok, true)
  assert.deepEqual(host.saved(), {})
  assert.deepEqual(host.live(), { mine: { displayName: 'B' } })
})

test('写锁内复核版本、继承和两份内容，别处先改过就不删', async t => {
  const host = providerHost(t, { mine: {}, inherited: {} }, { base: { inherited: {} } })
  for (const [id, revision] of [['mine', 0], ['inherited', 1], ['deepseek-official', 1]]) {
    assert.equal((await host.act(id, 'disable', { revision })).ok, false)
  }
  assert.deepEqual(host.writes, [])
  host.editor.before = () => { writeFileSync(host.file, JSON.stringify({ version: 1, providers: {} })) }
  assert.equal((await host.act('mine', 'disable')).ok, false)
  assert.ok(host.live().mine)
  host.editor.before = null
  assert.equal((await host.act('mine', 'disable')).ok, true)
  host.editor.after = () => { delete host.live().mine }
  assert.equal((await host.act('mine', 'enable')).ok, false)
  assert.ok(host.saved().mine)
  assert.equal((await host.act('mine', 'delete', { stamp: 'stale' })).ok, false)
  assert.equal((await host.act('mine', 'delete')).ok, true)
  assert.deepEqual(host.saved(), {})
})

test('默认模型在附属线路上也必须确认，恢复时不覆盖同名线路，清单不泄露其他字段', async t => {
  const route = 'go--anthropic'
  const host = providerHost(t, { go: { headers: { hidden: 'private-data' } }, [route]: companion },
    { catalog: ['go'], defaults: { provider: route, model: 'extra' } })
  assert.equal((await host.act('go', 'disable')).reason, 'conflict')
  assert.deepEqual(host.writes, [])
  assert.equal((await host.act('go', 'disable', { confirmedModel: 'extra' })).ok, true)
  assert.ok(!JSON.stringify(await host.list()).includes('private-data'))
  host.live()[route] = { displayName: 'New' }
  assert.equal((await host.act('go', 'enable')).reason, 'conflict')
  assert.deepEqual(host.live()[route], { displayName: 'New' })
  assert.deepEqual(host.saved().go.routes[route], companion)
})

test('模型设置行沿用原配置，停用只写每个 profile 自己的私有文件，换装后还能恢复', async t => {
  const validate = modelSettings.Config['~standard'].validate
  assert.ok(validate({ disabledProviders: {} }).issues)
  assert.deepEqual(validate({}).value, modelSettings.DEFAULT_MODEL_SETTINGS_CONFIG)
  const dir = storageDir(t)
  const first = providerHost(t, { mine: { displayName: 'A' } }, { dir, name: 'first' })
  const other = providerHost(t, { mine: { displayName: 'B' } }, { dir, name: 'second' })
  assert.ok((await first.act('mine', 'disable')).ok)
  assert.deepEqual(first.own.options.config, { capabilitiesRefreshDays: 0 })
  assert.deepEqual(await other.list(), [])
  assert.equal(statSync(first.file).mode & 0o777, 0o600)
  assert.ok((await other.act('mine', 'disable')).ok)
  const bundle = providerHost(t, {}, { dir, name: 'first' })
  bundle.own.options.name = 'dsh-usage-desk/collection/model-settings'
  assert.equal((await bundle.list())[0].provider, 'mine')
  assert.ok((await bundle.act('mine', 'enable')).ok)
  assert.deepEqual(bundle.live(), { mine: { displayName: 'A' } })
  assert.deepEqual(other.saved().mine.routes, { mine: { displayName: 'B' } })
  assert.ok((await bundle.act('mine', 'disable')).ok)
  assert.ok((await other.act('mine', 'delete')).ok)
  assert.deepEqual(first.saved().mine.routes, { mine: { displayName: 'A' } })
  assert.deepEqual(other.saved(), {})
})

test('停用文件损坏或不能读取时不覆盖，仍保留正在使用的设置', async t => {
  const host = providerHost(t, { mine: {} })
  mkdirSync(dirname(host.file))
  for (const bad of ['{', 'null', '{}', '{"version":2,"providers":{}}', '{"version":1,"providers":{"foo":{"routes":{}}}}']) {
    writeFileSync(host.file, bad)
    const list = await host.send({ action: 'list' })
    assert.equal(list.ok, false)
    assert.equal(list.credentialClock?.sequence, 0)
    assert.equal((await host.send({ action: 'disable', provider: 'mine', revision: 1 })).ok, false)
    assert.equal(readFileSync(host.file, 'utf8'), bad)
  }
  rmSync(host.file)
  mkdirSync(host.file)
  assert.equal((await host.send({ action: 'disable', provider: 'mine', revision: 1 })).ok, false)
  assert.ok(statSync(host.file).isDirectory())
  assert.deepEqual(host.live(), { mine: {} })
  assert.deepEqual(host.writes, [])
})

test('同一 profile 写入排队，第二次在锁内发现旧版本可重试，其他 profile 不受阻', async t => {
  const dir = storageDir(t)
  const host = providerHost(t, { a: {}, b: {} }, { dir })
  const other = providerHost(t, { a: {} }, { dir, name: 'other' })
  let entered = 0
  const gate = Promise.withResolvers()
  host.editor.before = async () => { entered++; await gate.promise }
  const first = host.act('a', 'disable')
  const second = host.act('b', 'disable')
  await new Promise(resolve => setImmediate(resolve))
  try {
    assert.equal(entered, 1)
    assert.ok((await other.act('a', 'disable')).ok)
  } finally {
    gate.resolve()
  }
  assert.ok((await first).ok)
  assert.equal((await second).reason, 'conflict')
  assert.ok((await host.act('b', 'disable')).ok)
  assert.deepEqual(Object.keys(host.saved()), ['a', 'b'])
  assert.deepEqual(Object.keys(other.saved()), ['a'])
})

test('换装期间不同模块实例也共用文件锁，排队后读到前一次的写入', async t => {
  const dir = storageDir(t)
  const module = '../lib/model-settings/capabilities-store.js'
  const ctx = { get: () => ({ name: 'lab' }) }
  const single = (await import(module + '?single')).disabledProviderStore(ctx, dir)
  const bundle = (await import(module + '?bundle')).disabledProviderStore(ctx, dir)
  const observed = []
  const add = (store, id) => store.run(async () => {
    const current = store.read()
    observed.push(Object.keys(current))
    await new Promise(resolve => setTimeout(resolve, 20))
    store.write({ ...current, [id]: { routes: { [id]: {} }, positions: { [id]: 0 } } })
  })
  await Promise.all([add(single, 'one'), add(bundle, 'two')])
  assert.deepEqual(observed, [[], ['one']])
  assert.deepEqual(Object.keys(single.read()), ['one', 'two'])
})

test('凭据版本只反映指定名称的变更，不返回其他凭据名', async t => {
  const host = providerHost(t, {})
  const read = async credentialRef => (await host.send({ action: 'list', credentialRef })).credentialClock
  const before = await read()
  host.emit('credentials/reference-updated', 'FIRST_API_KEY')
  host.emit('credentials/reference-updated', 'SECOND_API_KEY')
  const after = await read('FIRST_API_KEY')
  assert.equal(after.session, before.session)
  assert.equal(after.sequence, before.sequence + 2)
  assert.equal(after.lastChange, before.sequence + 1)
  assert.equal((await read('THIRD_API_KEY')).lastChange, 0)
  assert.doesNotMatch(JSON.stringify(await host.send({ action: 'list' })), /FIRST_API_KEY|SECOND_API_KEY/)
  assert.notEqual((await providerHost(t, {}).send({ action: 'list' })).credentialClock.session, before.session)
})
