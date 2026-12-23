/** fix#354：模型设置页的「API 协议」和「线路」两行改成下拉选择，不再用 DSH 的分段控件。
 *  DSH 的 SegmentedControl 把选中的底块按「轨道等分」摆（--dsh-segment-count），四项协议名排不进轨道时各项改按文字宽度排、
 *  底块仍停在等分的位置，于是底块和选中的那一项对不上，最后一项还被裁掉。DSH 官方模型页的协议本来就是下拉选择。
 *  在替身 React 里跑构建好的 lib/client.js，DSH 的接口全是假的。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadClient, textOf } from './react-harness.mjs'

const CLIENT = new URL('../lib/client.js', import.meta.url)
/** 协议的产品名（照 DSH 官方词条），其余词条照键名返回。 */
const PROTOCOL_NAMES = {
  'openai-completions': 'OpenAI Chat Completions',
  'openai-responses': 'OpenAI Responses',
  'anthropic-messages': 'Anthropic Messages',
  'google-generative-ai': 'Gemini API',
}
const protocolName = api => PROTOCOL_NAMES[api] ?? api
const t = (key, params) => (key.startsWith('protocol.') ? protocolName(key.slice('protocol.'.length))
  : params === undefined ? key : `${key} ${JSON.stringify(params)}`)
const getPath = (value, path) => path.reduce((at, key) => (typeof at === 'object' && at !== null ? at[key] : undefined), value)
/** schema 给的四种协议，和 DSH 0.2.2-rc.2 的 pi-ai 一样。 */
const PROTOCOLS = ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai']
const schema = {
  rehydrate: value => value,
  nodeAtPath: (_, path) => (path.at(-1) === 'api' ? { type: 'union', list: PROTOCOLS.map(value => ({ value })) } : undefined),
  getPath,
}

/** pi-ai 目录里的一行。 */
function piRow(provider, { configured = false, declared = false, displayName, baseURL } = {}) {
  return {
    entry: { provider, displayName: displayName ?? provider, settingsNs: 'llm-pi-ai', settingsPath: ['providers', provider], active: configured,
      ...declared ? { declared: true } : {}, ...baseURL === undefined ? {} : { defaultBaseURL: baseURL } },
    configured, removable: configured, credentialChecks: {},
  }
}

/** 页面快照：pi-ai 命名空间可写，user/value 里是已有的配置。 */
function snapshotOf(rows, { user = {}, value = {} } = {}) {
  return {
    status: 'ready', writable: true, checks: new Map(), rows, catalog: { groups: [] },
    namespaces: new Map([['llm-pi-ai', { ns: 'llm-pi-ai', revision: 3, schema: {}, value: { providers: value }, user: { providers: user }, base: {} }]]),
  }
}

function open(t0, component, props) {
  const client = loadClient(CLIENT)
  const app = {
    t, schema, memory: {}, ctx: { locale: { getSnapshot: () => ({ active: 'zh' }) } },
    ops: {
      async writeSettings() { return { kind: 'written', view: {} } },
      async storeCredential() { return undefined },
      async discoverModels() { return { kind: 'refused', message: 'offline' } },
      async discoverLive() { return { ok: false, reason: 'noCatalog' } },
      async check() { return { ok: true, model: 'relay-chat', ms: 1 } },
      async setDefaultModel() { return { ok: true } },
    },
    store: { async load() {}, getSnapshot: () => props.snapshot, subscribe: () => () => {}, setCheck() {} },
  }
  const react = client.react
  react.mount(react.React.createElement(client.get(component), { app, go() {}, back() {}, ...props }))
  t0.after(() => react.unmount())
  return { client, react }
}

const protocolSelect = (react, id) => react.one(node => node.type === 'select' && node.props.id === id, `下拉 ${id}`)
const optionsOf = (react, select) => react.all(node => node.type === 'option' && node.parent === select)
const segmented = react => react.all(node => node.type === 'ui.SegmentedControl')

test('fix#354 添加服务商：点「更改」以后 API 协议是下拉选择，四种协议都列得出来，不再有分段控件', async (t0) => {
  const { react } = open(t0, 'CustomStep', { snapshot: snapshotOf([]), initialName: 'My Relay' })
  await react.settle()
  assert.equal(segmented(react).length, 0, '自动识别协议时不出现分段控件')
  react.fire(react.one(node => node.type === 'button' && node.props.className === 'dms-link', '「更改」'), 'onClick')
  await react.settle()
  const select = protocolSelect(react, 'dms-custom-protocol')
  assert.deepEqual(optionsOf(react, select).map(node => node.props.value), PROTOCOLS)
  assert.deepEqual(optionsOf(react, select).map(textOf), PROTOCOLS.map(protocolName), '协议名不缩短、不截断')
  assert.equal(segmented(react).length, 0, '协议这一行不再用分段控件')
  react.fire(select, 'onChange', { target: { value: 'anthropic-messages' } })
  await react.settle()
  assert.equal(protocolSelect(react, 'dms-custom-protocol').props.value, 'anthropic-messages', '选中的协议跟着变')
})

test('fix#354 详情页：自定义设置里的 API 协议是下拉选择，四种协议都列得出来，不再有分段控件', async (t0) => {
  const row = { entry: { provider: 'relay', displayName: '中转站', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'relay'], declared: true, active: true },
    configured: true, removable: true, credentialChecks: {} }
  const profile = { api: 'openai-responses', baseURL: 'https://relay.example/v1', models: [{ id: 'relay-chat' }] }
  const snapshot = snapshotOf([row], { user: { relay: profile }, value: { relay: profile } })
  const { react } = open(t0, 'ProviderDetail', { snapshot, row, namespace: snapshot.namespaces.get('llm-pi-ai') })
  await react.settle()
  react.fire(react.one(node => node.type === 'button' && node.props.className === 'dms-disc' && textOf(node).startsWith('customized'), '「自定义设置」'), 'onClick')
  await react.settle()
  react.fire(react.one(node => node.type === 'button' && node.props.className === 'dms-link', '「更改」'), 'onClick')
  await react.settle()
  const select = protocolSelect(react, 'dms-protocol-relay')
  assert.equal(select.props.value, 'openai-responses')
  assert.deepEqual(optionsOf(react, select).map(node => node.props.value), PROTOCOLS)
  assert.equal(segmented(react).length, 0, '协议这一行不再用分段控件')
  react.fire(select, 'onChange', { target: { value: 'google-generative-ai' } })
  await react.settle()
  assert.equal(protocolSelect(react, 'dms-protocol-relay').props.value, 'google-generative-ai', '改协议写进草稿')
  const save = () => react.one(n => n.type === 'ui.Button' && textOf(n) === 'save')
  assert.equal(save().props.disabled, true)
  react.fire(react.one(n => n.props.className === 'dms-keyinput'), 'onChange', { target: { value: 'fixture' } })
  await react.settle()
  assert.equal(save().props.disabled, false)
})

test('fix#354 填写页：线路多的一家（小米 MiMo 四条）用下拉选择，已添加的那条不能选', async (t0) => {
  const snapshot = snapshotOf([piRow('xiaomi'), piRow('xiaomi-token-plan-cn', { configured: true }), piRow('xiaomi-token-plan-sgp'), piRow('xiaomi-token-plan-ams')])
  const probe = loadClient(CLIENT)
  const entry = probe.get('pickerEntries')(probe.get('catalogRows')(snapshot)).find(item => item.family.id === 'xiaomi')
  const { react } = open(t0, 'FillStep', { snapshot, entry, route: 'xiaomi' })
  await react.settle()
  const select = protocolSelect(react, 'dms-variant')
  const options = optionsOf(react, select)
  assert.deepEqual(options.map(node => node.props.value), ['xiaomi', 'xiaomi-token-plan-cn', 'xiaomi-token-plan-sgp', 'xiaomi-token-plan-ams'])
  assert.equal(options[1].props.disabled, true, '已添加的线路不能选')
  assert.equal(segmented(react).length, 0, '线路这一行不再用分段控件')
  react.fire(select, 'onChange', { target: { value: 'xiaomi-token-plan-sgp' } })
  await react.settle()
  assert.equal(protocolSelect(react, 'dms-variant').props.value, 'xiaomi-token-plan-sgp', '换线路以后选中项跟着变')
})
