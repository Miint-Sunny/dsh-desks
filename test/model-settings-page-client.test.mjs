/** 模型设置。 页面行为：在替身 React 里跑构建好的 lib/client.js，DSH 的接口全是假的，密钥是编的。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadClient, textOf } from './react-harness.mjs'

const CLIENT = new URL('../lib/client.js', import.meta.url)
const t = (key, params) => (params === undefined ? key : `${key} ${JSON.stringify(params)}`)

/** 照 DSH 重试策略 schema 搭的最小节点。 */
const number = (meta = {}) => ({ type: 'number', meta })
const backoff = { type: 'object', meta: {}, dict: { initialDelayMs: number({ min: Number.MIN_VALUE, default: 500 }), maxDelayMs: number({ min: Number.MIN_VALUE, default: 10000 }) } }
const retryNode = { type: 'union', meta: {}, list: [
  { type: 'object', meta: {}, dict: { mode: { type: 'const', value: 'normal' }, maxRetries: number({ min: 0, step: 1, default: 5 }), backoff } },
  { type: 'object', meta: {}, dict: { mode: { type: 'const', value: 'always' }, backoff } },
] }
const getPath = (value, path) => path.reduce((at, key) => (typeof at === 'object' && at !== null ? at[key] : undefined), value)
const schema = {
  rehydrate: value => value,
  nodeAtPath: (_, path) => (path.at(-1) === 'retryPolicy' ? retryNode : path.at(-1) === 'api' ? { type: 'union', list: [{ value: 'openai-completions' }, { value: 'anthropic-messages' }, { value: 'google-generative-ai' }] } : undefined),
  getPath,
  // 照 DSH 的重试策略 schema 真的拒绝非法值：错误码至少一项（retry-policy.ts 的 retryableCodes.min(1)）。
  validate: (node, value) => (node === retryNode && Array.isArray(value?.retryableCodes) && value.retryableCodes.length === 0 ? 'retryableCodes: 至少需要 1 项' : undefined),
}

/** 一家目录里的提供商 google，带已保存的密钥（凭据文件里的，带打码预览）。 */
function googleRow({ masked = 'AIzaS••••••••k9Qw', apiKeyEnv = 'GOOGLE_API_KEY' } = {}) {
  return {
    entry: { provider: 'google', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'google'], active: true, defaultBaseURL: 'https://generativelanguage.googleapis.com/v1beta', nativeAuth: { env: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'], oauth: false } },
    configured: true, removable: true, apiKeyEnv,
    credential: { configured: true, writable: true, source: 'file', masked },
  }
}
function snapshotOf(rows, providers) {
  return {
    status: 'ready', writable: true, checks: new Map(), rows, catalog: { groups: [], default: { provider: 'google', model: 'gemini-a' } },
    namespaces: new Map([['llm-pi-ai', { ns: 'llm-pi-ai', revision: 3, schema: {}, value: { providers }, user: { providers }, base: {} }]]),
  }
}

function open(t0, component, props, ops = {}) {
  const client = loadClient(CLIENT)
  const calls = []
  const app = {
    t, schema, ctx: { locale: { getSnapshot: () => ({ active: 'zh' }) } },
    ops: {
      async writeSettings(ns, written) {
        calls.push(['write', written.map(op => `${op.op} ${op.path.join('.')}`)])
        const answer = ops.write?.(written)
        if (answer) return answer
        const before = props.snapshot.namespaces.get(ns)
        const view = { ...before, revision: before.revision + 1 }
        if (written.some(op => op.op === 'unset' && op.path.join('.') === 'providers.google.apiKeyEnv')) {
          view.user = { providers: { google: {} } }
          view.value = view.user
          props.snapshot.rows = props.snapshot.rows.map(r => ({ ...r, apiKeyEnv: undefined, derivedCredential: r.credential }))
        }
        props.snapshot.namespaces.set(ns, view)
        return { kind: 'written', view }
      },
      async storeCredential(ref) { calls.push(['store', ref]); return undefined },
      async removeCredential(ref) { calls.push(['remove', ref]); return undefined },
      async discoverModels(ns, request) { calls.push(['discover', request]); return ops.discover?.() ?? { kind: 'found', models: [{ id: 'gemini-a', name: 'Gemini A' }, { id: 'gemini-b', name: 'Gemini B' }] } },
      async discoverLive(provider) { calls.push(['live', provider]); return ops.live ?? { ok: true, models: [{ id: 'gemini-b' }, { id: 'gemini-new' }], url: 'https://generativelanguage.googleapis.com/v1beta/models', at: 0, acceptsUnlisted: true } },
      async setDefaultModel(provider, model) { calls.push(['default', provider, model]); return { ok: true } },
      async check() { calls.push(['check']); return ops.check?.() ?? { ok: true, model: 'gemini-a', ms: 10 } },
    },
    store: { async load() { calls.push(['load']) }, setCheck(provider, result) { ops.result?.(result) }, getSnapshot: () => props.snapshot },
  }
  const react = client.react
  react.mount(react.React.createElement(client.get(component), { app, go() {}, back() {}, ...props }))
  t0.after(() => react.unmount())
  return { client, react, calls }
}
const button = (react, label) => react.one(node => node.type === 'ui.Button' && textOf(node) === label, `「${label}」按钮`)
const keyInput = react => react.one(node => node.type === 'input' && node.props.className === 'dms-keyinput', '密钥输入')
const detail = (t0, row, ops) => {
  const snapshot = snapshotOf([row], { google: { apiKeyEnv: row.apiKeyEnv } })
  return open(t0, 'ProviderDetail', { snapshot, row, namespace: snapshot.namespaces.get('llm-pi-ai') }, ops)
}

test('已保存的密钥只显示打码预览；点「清除」后检查连接禁用，保存时先去掉派生的凭据名再删凭据', async (t0) => {
  const { react, calls } = detail(t0, googleRow())
  await react.settle()
  assert.equal(keyInput(react).props.placeholder, 'AIzaS••••••••k9Qw')
  assert.equal(keyInput(react).props.value, '')
  assert.equal(button(react, 'check').props.disabled, false)
  react.fire(react.one(node => node.type === 'button' && textOf(node) === 'keyClear', '「清除」'), 'onClick')
  await react.settle()
  // 清除后输入框照样能输入，只有清除已经执行过才禁用。
  assert.equal(keyInput(react).props.disabled, false)
  assert.equal(button(react, 'check').props.disabled, true)
  assert.ok(react.all(node => textOf(node) === 'keyCheckPending').length > 0)
  calls.length = 0
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.deepEqual(calls.filter(call => call[0] !== 'load'), [['write', ['unset providers.google.apiKeyEnv']], ['remove', 'GOOGLE_API_KEY']])
})

test('清除时写配置失败保留凭据，重试成功才删除', async (t0) => {
  let fail = true
  const { react, calls } = detail(t0, googleRow(), { write: () => (fail ? { kind: 'refused', message: 'disk full' } : undefined) })
  await react.settle()
  react.fire(react.one(node => node.type === 'button' && textOf(node) === 'keyClear', '「清除」'), 'onClick')
  await react.settle()
  calls.length = 0
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.equal(calls.some(call => call[0] === 'remove'), false)
  fail = false
  calls.length = 0
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.equal(calls.some(call => call[0] === 'remove'), true)
  assert.deepEqual(calls.find(call => call[0] === 'write'), ['write', ['unset providers.google.apiKeyEnv']])
})

test('输入新密钥是替换：检查连接禁用，保存只存凭据', async (t0) => {
  const { react, calls } = detail(t0, googleRow())
  await react.settle()
  react.fire(keyInput(react), 'onChange', { target: { value: 'AIza-new-key' } })
  await react.settle()
  assert.ok(react.all(node => textOf(node) === 'keyReplacePending').length > 0)
  assert.equal(button(react, 'check').props.disabled, true)
  calls.length = 0
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.deepEqual(calls.filter(call => call[0] !== 'load'), [['store', 'GOOGLE_API_KEY']])
})

test('目录里的提供商：打开页面不向提供商请求；点「获取可用模型」才请求一次，结果和目录合在一起', async (t0) => {
  const { react, calls } = detail(t0, googleRow())
  await react.settle()
  assert.deepEqual(calls.filter(call => call[0] === 'live'), [])
  react.fire(button(react, 'fetchModels'), 'onClick')
  await react.settle()
  assert.deepEqual(calls.filter(call => call[0] === 'live'), [['live', 'google']])
  const modal = react.one(node => node.type === 'ui.Modal' && node.props.title === 'fetchTitle', '选择模型')
  assert.match(modal.props.description, /^sourceCatalogAndLive /)
  assert.match(modal.props.description, /"catalog":2/)
  assert.match(modal.props.description, /"live":2/)
  assert.ok(react.all(node => node.props?.className === 'dms-meta' && textOf(node) === 'onlyFromProvider').length === 1)
  // 切标签页不再请求。
  react.one(node => node.type === 'ui.SegmentedControl' && node.props.label === 'fetchTitle', '标签页').props.onChange('all')
  await react.settle()
  assert.equal(calls.filter(call => call[0] === 'live').length, 1)
})

test('目录里的提供商：密钥或 API 地址有没保存的改动时，「获取可用模型」禁用并说明（宿主端只用已保存的）', async (t0) => {
  const { react, calls } = detail(t0, googleRow())
  await react.settle()
  assert.equal(button(react, 'fetchModels').props.disabled, false)
  react.fire(keyInput(react), 'onChange', { target: { value: 'AIza-new-key' } })
  await react.settle()
  assert.equal(button(react, 'fetchModels').props.disabled, true)
  assert.ok(react.all(node => node.props?.className === 'dms-hint' && textOf(node) === 'fetchNeedsSave').length > 0)
  react.fire(keyInput(react), 'onChange', { target: { value: '' } })
  await react.settle()
  assert.equal(button(react, 'fetchModels').props.disabled, false)
  react.fire(react.one(node => node.type === 'button' && node.props.className === 'dms-disc', '高级设置'), 'onClick')
  await react.settle()
  react.fire(react.one(node => node.type === 'input' && node.props.id === 'dms-url-google', 'API 地址'), 'onChange', { target: { value: 'http://127.0.0.1:3493/v1beta' } })
  await react.settle()
  assert.equal(button(react, 'fetchModels').props.disabled, true)
  assert.equal(calls.some(call => call[0] === 'live'), false)
})

test('向提供商请求失败：照样列出目录，第一行写明原因', async (t0) => {
  const { react } = detail(t0, googleRow(), { live: { ok: false, reason: 'auth', status: 401 } })
  await react.settle()
  react.fire(button(react, 'fetchModels'), 'onClick')
  await react.settle()
  const modal = react.one(node => node.type === 'ui.Modal' && node.props.title === 'fetchTitle', '选择模型')
  assert.match(modal.props.description, /^sourceCatalogOnly /)
  assert.match(modal.props.description, /liveauth/)
})

test('跟随安装目录时，生效配置补出的空列表不阻止设置默认模型', async t0 => {
  for (const fields of [{}, { models: [] }, { modelOverrides: { 'gemini-b': { name: 'B' } } }]) {
    const row = googleRow()
    const profile = { apiKeyEnv: row.apiKeyEnv, ...fields }
    const snapshot = snapshotOf([row], { google: profile })
    const namespace = snapshot.namespaces.get('llm-pi-ai')
    namespace.value = { providers: { google: { ...profile, models: [] } } }
    const { react, calls } = open(t0, 'ProviderDetail', { snapshot, row, namespace })
    await react.settle()
    const item = react.all(node => node.props.className === 'dms-mrow')[1]
    react.fire(item, 'onContextMenu', { clientX: 10, clientY: 20 })
    await react.settle()
    const menu = react.one(node => node.type === 'ui.Menu')
    assert.equal(menu.props.items[0].disabled, false)
    menu.props.onSelect('default')
    await react.settle()
    assert.deepEqual(calls.find(call => call[0] === 'default'), ['default', 'google', 'gemini-b'])
  }
})

test('右键模型行：设为默认模型走宿主端接口；移到最前改顺序', async (t0) => {
  const row = googleRow()
  const snapshot = snapshotOf([row], { google: { apiKeyEnv: 'GOOGLE_API_KEY', models: [{ id: 'gemini-a' }, { id: 'gemini-b' }] } })
  const { react, calls } = open(t0, 'ProviderDetail', { snapshot, row, namespace: snapshot.namespaces.get('llm-pi-ai') })
  await react.settle()
  const rowB = () => react.all(node => node.props?.className === 'dms-mrow')[1]
  react.fire(rowB(), 'onContextMenu', { clientX: 10, clientY: 20 })
  await react.settle()
  const menu = react.one(node => node.type === 'ui.Menu', '右键菜单')
  assert.deepEqual(menu.props.items.map(item => item.id), ['default', 'sep-default', 'up', 'down', 'first', 'last', 'sep-remove', 'remove'])
  assert.equal(menu.props.items[0].disabled, false)
  menu.props.onSelect('default')
  await react.settle()
  assert.deepEqual(calls.find(call => call[0] === 'default'), ['default', 'google', 'gemini-b'])
  react.fire(rowB(), 'onContextMenu', { clientX: 10, clientY: 20 })
  await react.settle()
  react.one(node => node.type === 'ui.Menu', '右键菜单').props.onSelect('first')
  await react.settle()
  calls.length = 0
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.deepEqual(calls.find(call => call[0] === 'write'), ['write', ['set providers.google.models']])
})

test('重试策略：改一个退避字段只写那一个叶子', async (t0) => {
  const row = googleRow()
  const snapshot = snapshotOf([row], { google: { apiKeyEnv: 'GOOGLE_API_KEY', retryPolicy: { mode: 'normal', backoff: { initialDelayMs: 500 } } } })
  const { react, calls } = open(t0, 'ProviderDetail', { snapshot, row, namespace: snapshot.namespaces.get('llm-pi-ai') })
  await react.settle()
  react.fire(react.one(node => node.type === 'button' && node.props.className === 'dms-disc', '高级设置'), 'onClick')
  await react.settle()
  react.fire(react.one(node => node.type === 'input' && node.props.id === 'dms-retry-google-backoff-maxDelayMs', '最大延迟'), 'onChange', { target: { value: '8000' } })
  await react.settle()
  calls.length = 0
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.deepEqual(calls.find(call => call[0] === 'write'), ['write', ['set providers.google.retryPolicy.backoff.maxDelayMs']])
})

test('自定义模型 API：地址以 /v1beta 结尾先按 Gemini API 问；Gemini 没有密钥不能创建', async (t0) => {
  const snapshot = snapshotOf([], {})
  const { react, client, calls } = open(t0, 'CustomStep', { snapshot, initialName: 'Moss' })
  await react.settle()
  react.fire(react.one(node => node.type === 'input' && node.props.id === 'dms-custom-url', 'API 地址'), 'onChange', { target: { value: 'https://gateway.example/v1beta' } })
  await react.settle()
  react.instancesOf(client.get('ModelsEditor'))[0].props.onChange([{ id: 'gemini-x' }])
  await react.settle()
  assert.ok(react.all(node => textOf(node) === 'protocolNeedsKey').length > 0)
  assert.equal(button(react, 'create').props.disabled, true)
  assert.equal(button(react, 'fetchModels').props.disabled, true)
  react.fire(keyInput(react), 'onChange', { target: { value: 'sk-test' } })
  await react.settle()
  assert.equal(button(react, 'create').props.disabled, false)
  react.fire(button(react, 'fetchModels'), 'onClick')
  await react.settle()
  assert.equal(calls.find(call => call[0] === 'discover')[1].api, 'google-generative-ai')
})

test('重试策略的整体校验：已保存的策略被 DSH 的 schema 拒绝时写出原因，「保存」不可用', async (t0) => {
  const row = googleRow()
  const snapshot = snapshotOf([row], { google: { apiKeyEnv: 'GOOGLE_API_KEY', retryPolicy: { mode: 'normal', retryableCodes: [] } } })
  const { react, calls } = open(t0, 'ProviderDetail', { snapshot, row, namespace: snapshot.namespaces.get('llm-pi-ai') })
  await react.settle()
  assert.ok(react.all(node => node.props?.role === 'alert' && textOf(node) === 'retryableCodes: 至少需要 1 项').length > 0)
  react.fire(keyInput(react), 'onChange', { target: { value: 'AIza-new-key' } })
  await react.settle()
  assert.equal(button(react, 'save').props.disabled, true)
  assert.equal(calls.some(call => call[0] === 'write' || call[0] === 'store'), false)
})

test('目录里的提供商：宿主端读不到内置模型目录或地址不合法时，来源一行写清原因', async (t0) => {
  for (const [reason, key] of [['noCatalog', 'livenoCatalog'], ['badBaseUrl', 'livebadBaseUrl']]) {
    const { react } = detail(t0, googleRow(), { live: { ok: false, reason } })
    await react.settle()
    react.fire(button(react, 'fetchModels'), 'onClick')
    await react.settle()
    const modal = react.one(node => node.type === 'ui.Modal' && node.props.title === 'fetchTitle', '选择模型')
    assert.match(modal.props.description, new RegExp(`"reason":"${key}`), reason)
    react.unmount()
  }
})

test('目录协议不统一的提供商：只在提供商返回的行写明不能添加，「+」禁用，「添加全部」不出现', async (t0) => {
  const { react } = detail(t0, googleRow(), { live: { ok: true, models: [{ id: 'gemini-b' }, { id: 'gemini-new' }], url: 'https://openrouter.ai/api/v1/models', at: 0, acceptsUnlisted: false } })
  await react.settle()
  react.fire(button(react, 'fetchModels'), 'onClick')
  await react.settle()
  const row = react.one(node => node.type === 'li' && textOf(node).startsWith('gemini-new'), '仅提供商返回的行')
  assert.match(textOf(row), /onlyFromProviderBlocked/)
  const plus = react.all(node => node.type === 'button' && node.props['aria-label'] === 'addModel gemini-new')
  assert.equal(plus.length, 1)
  assert.equal(plus[0].props.disabled, true)
  assert.equal(react.all(node => node.type === 'ui.Button' && textOf(node) === 'pickAddAll').length, 0)
})

test('清除草稿在保存前重读凭据，引用改变或新增共用者时不写入', async t0 => {
  for (const shared of [true, false]) {
    const row = googleRow({ apiKeyEnv: 'OLD' })
    const snapshot = snapshotOf([row], { google: { apiKeyEnv: 'OLD' } })
    const { react, calls } = open(t0, 'ProviderDetail', { snapshot, row, namespace: snapshot.namespaces.get('llm-pi-ai') })
    await react.settle()
    react.fire(react.one(node => node.type === 'button' && textOf(node) === 'keyClear'), 'onClick')
    await react.settle()
    snapshot.rows = shared ? [row, { ...row, entry: { provider: 'other' } }] : [googleRow({ apiKeyEnv: 'NEW' })]
    react.fire(button(react, 'save'), 'onClick')
    await react.settle()
    assert.deepEqual(calls.filter(([op]) => ['write', 'remove'].includes(op)), [])
  }
})

test('改地址后禁用检查，保存清空旧结果且忽略在途检查', async t0 => {
  const pending = Promise.withResolvers()
  const results = []
  const { react } = detail(t0, googleRow(), { check: () => pending.promise, result: value => results.push(value) })
  await react.settle()
  react.fire(react.one(node => node.type === 'button' && node.props.className === 'dms-disc'), 'onClick')
  await react.settle()
  const change = value => react.fire(react.one(node => node.type === 'input' && node.props.id === 'dms-url-google'), 'onChange', { target: { value } })
  change('https://other.example/v1')
  await react.settle()
  assert.equal(button(react, 'check').props.disabled, true)
  change('')
  await react.settle()
  react.fire(button(react, 'check'), 'onClick')
  change('https://other.example/v1')
  await react.settle()
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  pending.resolve({ ok: true })
  await react.settle()
  assert.deepEqual(results, [undefined])
})

test('修改地址后旧发现结果不能设置协议或打开候选列表', async t => {
  const pending = Promise.withResolvers()
  const { react, client } = open(t, 'CustomStep', { snapshot: snapshotOf([], {}), initialName: 'Moss' }, { discover: () => pending.promise })
  const edit = async value => {
    react.fire(react.one(node => node.type === 'input' && node.props.id === 'dms-custom-url'), 'onChange', { target: { value } })
    await react.settle()
  }
  await edit('https://first.example/v1')
  react.fire(button(react, 'fetchModels'), 'onClick')
  await react.settle()
  await edit('https://second.example/v1beta')
  pending.resolve({ kind: 'found', models: [{ id: 'stale' }] })
  await react.settle()
  assert.equal(react.instancesOf(client.get('ModelPicker')).length, 0)
  assert.ok(react.all(node => textOf(node) === 'protocolNeedsKey').length > 0)
})

for (const change of ['手选协议', '改密钥', '自动识别']) {
  test('详情页发现模型时' + change + '，仅采纳当前请求结果', async t0 => {
    const row = { ...googleRow(), entry: { ...googleRow().entry, declared: true } }
    const snapshot = snapshotOf([row], { google: {
      api: 'openai-completions', apiKeyEnv: row.apiKeyEnv, baseURL: 'https://relay.example/v1', models: [{ id: 'm1' }],
    } })
    const pending = Promise.withResolvers()
    let attempts = 0
    const { react, client } = open(t0, 'ProviderDetail', { snapshot, row, namespace: snapshot.namespaces.get('llm-pi-ai') }, {
      discover: () => ++attempts === 1 ? { kind: 'refused', message: 'endpoint answered 404' } : pending.promise,
    })
    await react.settle()
    react.fire(react.one(n => n.props.className === 'dms-disc'), 'onClick')
    await react.settle()
    react.fire(button(react, 'fetchModels'), 'onClick')
    await react.settle()
    assert.equal(attempts, 2)
    const select = () => react.one(n => n.type === 'select' && n.props.id === 'dms-protocol-google')
    if (change === '手选协议') {
      react.fire(react.one(n => n.type === 'button' && textOf(n) === 'changeProtocol'), 'onClick')
      await react.settle()
      react.fire(select(), 'onChange', { target: { value: 'google-generative-ai' } })
    } else if (change === '改密钥') react.fire(keyInput(react), 'onChange', { target: { value: 'fixture' } })
    await react.settle()
    pending.resolve({ kind: 'found', models: [{ id: 'm2' }] })
    await react.settle()
    if (change === '手选协议') assert.equal(select().props.value, 'google-generative-ai')
    assert.equal(react.instancesOf(client.get('ModelPicker')).length, change === '自动识别' ? 1 : 0)
  })
}

test('重试次数取消后恢复基线输入值', async t => {
  const row = googleRow()
  const snapshot = snapshotOf([row], { google: { apiKeyEnv: row.apiKeyEnv, retryPolicy: { mode: 'normal', maxRetries: 3 } } })
  const { react } = open(t, 'ProviderDetail', { snapshot, row, namespace: snapshot.namespaces.get('llm-pi-ai') })
  await react.settle()
  react.fire(react.one(n => n.props.className === 'dms-disc'), 'onClick')
  await react.settle()
  const input = () => react.one(n => n.props.id === 'dms-retry-google-maxRetries')
  react.fire(input(), 'onChange', { target: { value: '12' } })
  await react.settle()
  react.fire(button(react, 'cancel'), 'onClick')
  await react.settle()
  assert.equal(input().props.value, '3')
})

test('清空自定义地址后使用同一有效地址发现并显示来源', async t => {
  const row = { ...googleRow(), entry: { ...googleRow().entry, declared: true } }
  const baseURL = 'https://relay.example/v1'
  const snapshot = snapshotOf([row], { google: { api: 'openai-completions', baseURL, models: [{ id: 'm' }] } })
  const { client, react, calls } = open(t, 'ProviderDetail', { snapshot, row, namespace: snapshot.namespaces.get('llm-pi-ai') })
  await react.settle()
  react.fire(react.one(n => n.props.className === 'dms-disc'), 'onClick')
  await react.settle()
  react.fire(react.one(n => n.props.id === 'dms-url-google'), 'onChange', { target: { value: '' } })
  await react.settle()
  const result = await react.instancesOf(client.get('ModelsEditor'))[0].props.discover()
  assert.equal(calls.find(([op]) => op === 'discover')[1].baseURL, baseURL)
  assert.match(result.source, /relay\.example/)
})

for (const action of ['保存', '添加', '取消']) test('DeepSeek 恢复默认后按上级模型列表继续操作 ' + action, async t => {
  const row = { entry: { provider: 'deepseek-official', settingsNs: 'llm-deepseek', settingsPath: [], active: true }, configured: true }
  const user = { models: [{ id: 'legacy' }], baseURL: 'https://relay.example/v1' }
  const base = { models: [{ id: 'default-a', name: 'A' }, { id: 'default-b' }] }
  const namespace = { ns: 'llm-deepseek', revision: 3, schema: {}, value: user, user, base }
  const snapshot = { ...snapshotOf([row], {}), namespaces: new Map([[namespace.ns, namespace]]) }
  const writes = []
  const { react, client } = open(t, 'ProviderDetail', { snapshot, row, namespace }, {
    write: ops => { writes.push(...ops); return { kind: 'written', view: { ...namespace, revision: 4, user: { baseURL: user.baseURL } } } },
  })
  const editor = () => react.instancesOf(client.get('ModelsEditor'))[0].props
  const click = async key => { react.fire(button(react, key), 'onClick'); await react.settle() }
  await react.settle()
  assert.deepEqual(editor().rows, user.models)
  await click('resetModels')
  assert.deepEqual(editor().rows, base.models)
  assert.equal(editor().inherited, true)
  assert.ok(react.all(n => textOf(n).includes('modelsInheritedFixed')).length > 0, 'DeepSeek 继承基础配置时显示基础配置中的模型列表')
  assert.deepEqual([...editor().savedIds], ['legacy'])
  if (action === '取消') {
    await click('cancel')
    assert.deepEqual(editor().rows, user.models)
    assert.deepEqual(writes, [])
    return
  }
  if (action === '添加') {
    await click('addModel')
    react.fire(react.one(n => n.props.id === 'dms-model-2-id'), 'onChange', { target: { value: 'extra' } })
    await react.settle()
  }
  await click('save')
  assert.deepEqual(writes, action === '添加'
    ? [{ op: 'set', path: ['models'], value: [...base.models, { id: 'extra' }] }]
    : [{ op: 'unset', path: ['models'] }])
})
