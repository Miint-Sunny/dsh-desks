/** 模型设置。
 * 凭据名被别的提供商用着时，新建和存密钥前让人选共用还是单独存一把，不悄悄覆盖；删除提供商也不删别人在用的凭据。
 * 在替身 React 里跑构建好的 lib/client.js，凭据和设置接口全是假的，不碰真实凭据。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadClient, textOf } from './react-harness.mjs'

const CLIENT = new URL('../lib/client.js', import.meta.url)
const t = (key, params) => (params === undefined ? key : `${key} ${JSON.stringify(params)}`)
const schema = {
  rehydrate: value => value,
  nodeAtPath: (_, path) => (path.at(-1) === 'api' ? { type: 'union', list: [{ value: 'openai-completions' }] } : undefined),
  getPath: (value, path) => path.reduce((at, key) => at?.[key], value),
}
const profileOf = apiKeyEnv => ({ api: 'openai-completions', baseURL: 'https://relay.example/v1', models: [{ id: 'm1' }], ...apiKeyEnv === undefined ? {} : { apiKeyEnv } })
/** 一行提供商；declared 表示自定义的，apiKeyEnv 写了就带上本地可写的凭据（saved 为 false 时凭据库里还没有这把，masked 给了就是存在文件里的）。 */
function row(provider, { declared = false, apiKeyEnv, env, configured = true, saved = true, masked } = {}) {
  const credential = !saved ? { configured: false, writable: true } : masked === undefined ? { configured: true, writable: true, source: 'local' } : { configured: true, writable: true, source: 'file', masked }
  return {
    entry: { provider, settingsNs: 'llm-pi-ai', settingsPath: ['providers', provider], active: true, ...declared ? { declared: true } : {}, ...env === undefined ? {} : { nativeAuth: { env } } },
    configured, removable: configured,
    ...apiKeyEnv === undefined ? {} : { apiKeyEnv, credential },
  }
}
function snapshotOf(rows) {
  const providers = Object.fromEntries(rows.filter(r => r.configured).map(r => [r.entry.provider, profileOf(r.apiKeyEnv)]))
  return {
    status: 'ready', writable: true, checks: new Map(), rows,
    namespaces: new Map([['llm-pi-ai', { ns: 'llm-pi-ai', revision: 7, schema: {}, value: { providers }, user: { providers }, base: {} }]]),
  }
}

const freeCredentials = async refs => ({ ok: true, value: Object.fromEntries(refs.map(ref => [ref, { configured: false }])) })

function open(t0, component, props) {
  const client = loadClient(CLIENT)
  const calls = []
  const app = {
    t, schema, ctx: {},
    ops: {
      describeCredentials: freeCredentials,
      async writeSettings(ns, ops) {
        calls.push(['write', ops[0].op, ops[0].path.join('.'), ops[0].value])
        if (ops[0].op === 'unset' && ops[0].path.length === 2) {
          props.snapshot.rows = props.snapshot.rows.filter(r => r.entry.provider !== ops[0].path[1])
          props.snapshot.namespaces.get(ns).revision = 8
        }
        return { kind: 'written', view: { revision: 8, user: {} } }
      },
      async storeCredential(ref) { calls.push(['store', ref]); return undefined },
      async removeCredential(ref) { calls.push(['remove', ref]); return undefined },
      async discoverModels() { return { kind: 'refused', message: 'offline' } },
    },
    store: { async load() {}, setCheck() {}, getSnapshot: () => props.snapshot },
  }
  const react = client.react
  react.mount(react.React.createElement(client.get(component), { app, go() {}, back() {}, ...props }))
  t0.after(() => react.unmount())
  return { client, react, calls }
}
const alerts = react => react.all(node => node.props.role === 'alert').map(textOf)
const button = (react, label) => react.one(node => node.type === 'ui.Button' && textOf(node) === label, `「${label}」按钮`)
const typeKey = async (react, key) => {
  react.fire(react.one(node => node.type === 'input' && node.props.className === 'dms-keyinput', '密钥输入'), 'onChange', { target: { value: key } })
  await react.settle()
}

const radios = react => react.all(node => node.type === 'button' && node.props.role === 'radio')
const choose = async (react, value) => {
  react.fire(react.one(node => node.type === 'button' && node.props.role === 'radio' && radios(react).indexOf(node) === ['share', 'separate', 'both', 'only'].indexOf(value) % 2, value + ' 选项'), 'onClick')
  await react.settle()
}
const notes = react => react.all(node => node.props.className === 'dms-note' && node.type === 'p').map(textOf)
const keyInputs = react => react.all(node => node.type === 'input' && node.props.className === 'dms-keyinput')
/** 自定义模型 API 填好地址和一个模型，只差密钥那一块。 */
async function fillCustom(react, client) {
  react.fire(react.one(node => node.type === 'input' && node.props.id === 'dms-custom-url', 'API 地址'), 'onChange', { target: { value: 'https://foo.example/v1' } })
  react.instancesOf(client.get('ModelsEditor'))[0].props.onChange([{ id: 'foo-chat' }])
  await react.settle()
}

test('自定义提供商的 ID 派生出的凭据名别人在用：ID 不报错，先选共用还是单独，没选时不能创建', async (t0) => {
  const snapshot = snapshotOf([row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY', masked: 'sk-ab••••9f2c' })])
  const { react, calls, client } = open(t0, 'CustomStep', { snapshot, initialName: 'Foo' })
  await react.settle()
  await fillCustom(react, client)
  assert.deepEqual(alerts(react), [])
  assert.equal(react.all(node => node.props.className === 'dms-hint' && textOf(node).startsWith('keyShareNoticeId ')).length, 1)
  assert.deepEqual(radios(react).map(node => node.props['aria-checked']), ['false', 'false'])
  assert.deepEqual(notes(react), ['keyShareChoose {"provider":"bar"}'])
  assert.equal(button(react, 'create').props.disabled, true)
  assert.deepEqual(calls, [])
})

test('自定义提供商选共用：对方存好了密钥，不出密钥框，配置点名同一个凭据名，不存新密钥', async (t0) => {
  const snapshot = snapshotOf([row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY', masked: 'sk-ab••••9f2c' })])
  const { react, calls, client } = open(t0, 'CustomStep', { snapshot, initialName: 'Foo' })
  await react.settle()
  await fillCustom(react, client)
  await choose(react, 'share')
  assert.equal(keyInputs(react).length, 0)
  assert.match(textOf(radios(react)[0]), /keyShareSaved \{"provider":"bar","masked":"sk-ab••••9f2c"\}/)
  react.fire(button(react, 'create'), 'onClick')
  await react.settle()
  assert.equal(calls.length, 1)
  assert.equal(calls[0][2], 'providers.foo')
  assert.equal(calls[0][3].apiKeyEnv, 'FOO_API_KEY')
})

test('自定义提供商选单独：要填密钥，配置点名新凭据名 FOO_2_API_KEY，密钥存到它下面', async (t0) => {
  const snapshot = snapshotOf([row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY', masked: 'sk-ab••••9f2c' })])
  const { react, calls, client } = open(t0, 'CustomStep', { snapshot, initialName: 'Foo' })
  await react.settle()
  await fillCustom(react, client)
  await choose(react, 'separate')
  assert.match(textOf(radios(react)[1]), /keySeparateNote \{"ref":"FOO_2_API_KEY","provider":"bar"\}/)
  assert.equal(button(react, 'create').props.disabled, true)
  await typeKey(react, 'sk-new')
  react.fire(button(react, 'create'), 'onClick')
  await react.settle()
  assert.equal(calls[0][3].apiKeyEnv, 'FOO_2_API_KEY')
  assert.deepEqual(calls[1], ['store', 'FOO_2_API_KEY'])
})

test('添加目录里的提供商：别的提供商点名了它的派生凭据名，选之前不出密钥框、不能添加', async (t0) => {
  const snapshot = snapshotOf([row('foo', { configured: false, env: ['FOO_API_KEY'] }), row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY', masked: 'sk-ab••••9f2c' })])
  const entry = { family: { id: 'foo', name: 'Foo', color: '#333', initials: 'F' }, variants: [{ route: 'foo', added: false }] }
  const { react, calls } = open(t0, 'FillStep', { snapshot, entry })
  await react.settle()
  assert.equal(keyInputs(react).length, 0)
  assert.deepEqual(notes(react), ['keyShareChoose {"provider":"bar"}'])
  assert.equal(button(react, 'addAction').props.disabled, true)
  assert.deepEqual(calls, [])
})

test('添加目录里的提供商选共用：配置点名同一个凭据名，不存新密钥，对方的密钥不动', async (t0) => {
  const snapshot = snapshotOf([row('foo', { configured: false, env: ['FOO_API_KEY'] }), row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY', masked: 'sk-ab••••9f2c' })])
  const entry = { family: { id: 'foo', name: 'Foo', color: '#333', initials: 'F' }, variants: [{ route: 'foo', added: false }] }
  const { react, calls } = open(t0, 'FillStep', { snapshot, entry })
  await react.settle()
  await choose(react, 'share')
  react.fire(button(react, 'addAction'), 'onClick')
  await react.settle()
  assert.deepEqual(calls, [['write', 'set', 'providers.foo', { apiKeyEnv: 'FOO_API_KEY' }]])
})

test('添加目录里的提供商选单独：配置点名 FOO_2_API_KEY，密钥存到它下面', async (t0) => {
  const snapshot = snapshotOf([row('foo', { configured: false, env: ['FOO_API_KEY'] }), row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY', masked: 'sk-ab••••9f2c' })])
  const entry = { family: { id: 'foo', name: 'Foo', color: '#333', initials: 'F' }, variants: [{ route: 'foo', added: false }] }
  const { react, calls } = open(t0, 'FillStep', { snapshot, entry })
  await react.settle()
  await choose(react, 'separate')
  assert.equal(button(react, 'addAction').props.disabled, true)
  await typeKey(react, 'sk-new')
  react.fire(button(react, 'addAction'), 'onClick')
  await react.settle()
  assert.deepEqual(calls, [['write', 'set', 'providers.foo', { apiKeyEnv: 'FOO_2_API_KEY' }], ['store', 'FOO_2_API_KEY']])
})

test('选共用而对方还没存密钥：出密钥框，必须填，填的存到共用的凭据名下', async (t0) => {
  const snapshot = snapshotOf([row('foo', { configured: false, env: ['FOO_API_KEY'] }), row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY', saved: false })])
  const entry = { family: { id: 'foo', name: 'Foo', color: '#333', initials: 'F' }, variants: [{ route: 'foo', added: false }] }
  const { react, calls } = open(t0, 'FillStep', { snapshot, entry })
  await react.settle()
  await choose(react, 'share')
  assert.match(textOf(radios(react)[0]), /keyShareUnsaved \{"provider":"bar"\}/)
  assert.equal(keyInputs(react).length, 1)
  assert.equal(button(react, 'addAction').props.disabled, true)
  await typeKey(react, 'sk-new')
  react.fire(button(react, 'addAction'), 'onClick')
  await react.settle()
  assert.deepEqual(calls, [['write', 'set', 'providers.foo', { apiKeyEnv: 'FOO_API_KEY' }], ['store', 'FOO_API_KEY']])
})

test('两个选项用方向键切换，Tab 先落在第一项', async (t0) => {
  const snapshot = snapshotOf([row('foo', { configured: false, env: ['FOO_API_KEY'] }), row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY', masked: 'sk-ab••••9f2c' })])
  const entry = { family: { id: 'foo', name: 'Foo', color: '#333', initials: 'F' }, variants: [{ route: 'foo', added: false }] }
  const { react } = open(t0, 'FillStep', { snapshot, entry })
  await react.settle()
  assert.deepEqual(radios(react).map(node => node.props.tabIndex), [0, -1])
  react.fire(radios(react)[0], 'onKeyDown', { key: 'ArrowDown' })
  await react.settle()
  assert.deepEqual(radios(react).map(node => node.props['aria-checked']), ['false', 'true'])
  assert.deepEqual(radios(react).map(node => node.props.tabIndex), [-1, 0])
  react.fire(radios(react)[1], 'onKeyDown', { key: 'ArrowDown' })
  await react.settle()
  assert.deepEqual(radios(react).map(node => node.props['aria-checked']), ['true', 'false'])
})

test('详情页换密钥时别的提供商点名了同一个凭据名：先选，两边一起换就存到原来的名字下', async (t0) => {
  const snapshot = snapshotOf([row('foo', { env: ['FOO_API_KEY'] }), row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY' })])
  // 这个测试替身让本地 App 模型目录读取失败，详情页会显示目录不可用和固定列表状态。
  const { react, calls } = open(t0, 'ProviderDetail', { snapshot, row: snapshot.rows[0], namespace: snapshot.namespaces.get('llm-pi-ai') })
  await react.settle()
  await typeKey(react, 'sk-new')
  assert.deepEqual(alerts(react), [])
  assert.deepEqual(notes(react), [
    'fixedModelsDirectoryFailed',
    'keyReplaceChoose {"provider":"bar"}',
  ])
  assert.equal(button(react, 'save').props.disabled, true)
  await choose(react, 'both')
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.deepEqual(calls.at(-1), ['store', 'FOO_API_KEY'])
})

test('详情页只换这一家：配置改点名 FOO_2_API_KEY，新密钥存到它下面，别人的凭据名不动', async (t0) => {
  const snapshot = snapshotOf([row('foo', { env: ['FOO_API_KEY'] }), row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY' })])
  const { react, calls } = open(t0, 'ProviderDetail', { snapshot, row: snapshot.rows[0], namespace: snapshot.namespaces.get('llm-pi-ai') })
  await react.settle()
  await typeKey(react, 'sk-new')
  await choose(react, 'only')
  assert.match(textOf(radios(react)[1]), /keyReplaceOnlyNote \{"ref":"FOO_2_API_KEY","provider":"bar"\}/)
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  const writes = calls.filter(call => call[0] === 'write')
  assert.equal(writes.length, 1)
  assert.ok(JSON.stringify(writes[0]).includes('FOO_2_API_KEY'))
  assert.deepEqual(calls.at(-1), ['store', 'FOO_2_API_KEY'])
})

test('两个提供商显式写了同一个凭据名（显式共用），详情页换密钥也先选，两边一起换照旧存到共用的名字下', async (t0) => {
  const snapshot = snapshotOf([row('foo', { declared: true, apiKeyEnv: 'SHARED_API_KEY' }), row('bar', { declared: true, apiKeyEnv: 'SHARED_API_KEY' })])
  const { react, calls } = open(t0, 'ProviderDetail', { snapshot, row: snapshot.rows[0], namespace: snapshot.namespaces.get('llm-pi-ai') })
  await react.settle()
  await typeKey(react, 'sk-new')
  assert.equal(button(react, 'save').props.disabled, true)
  await choose(react, 'both')
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.deepEqual(calls, [['store', 'SHARED_API_KEY']])
})

test('单独存一把时的新凭据名：原名去掉 _API_KEY 加 _2_API_KEY，有人在读就往上加', async () => {
  const { separateKeyRef } = await import('../src/client/model-settings/status.js')
  assert.equal(separateKeyRef([row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY' })], 'FOO_API_KEY'), 'FOO_2_API_KEY')
  assert.equal(separateKeyRef([row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY' }), row('baz', { declared: true, apiKeyEnv: 'FOO_2_API_KEY' })], 'FOO_API_KEY'), 'FOO_3_API_KEY')
  assert.equal(separateKeyRef([row('foo-2', {}), row('qux', { env: ['FOO_3_API_KEY'] })], 'FOO_API_KEY'), 'FOO_4_API_KEY')
  assert.equal(separateKeyRef([], 'TOKEN'), 'TOKEN_2_API_KEY')
})

test('在用同一个凭据名的写成列表上的名字：几家时写第一家加「等 N 个提供商」，伴随条目算原提供商', async () => {
  const client = loadClient(CLIENT)
  const sharersLabel = client.get('sharersLabel')
  const rows = [row('bar', { declared: true }), row('baz', { declared: true }), { ...row('go--openai', {}), companionOf: { origin: 'bar' } }]
  assert.equal(sharersLabel({ t }, { rows }, ['bar']), 'bar')
  assert.equal(sharersLabel({ t }, { rows }, ['bar', 'go--openai']), 'bar')
  assert.equal(sharersLabel({ t }, { rows }, ['bar', 'baz']), 'keySharers {"provider":"bar","count":2,"more":1}')
})

test('删除提供商时，它的凭据还被别的提供商用着，就只删配置、不删凭据', async (t0) => {
  const snapshot = snapshotOf([row('foo', { declared: true, apiKeyEnv: 'FOO_API_KEY' }), row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY' })])
  const { react, calls } = open(t0, 'ProviderDetail', { snapshot, row: snapshot.rows[0], namespace: snapshot.namespaces.get('llm-pi-ai') })
  await react.settle()
  const modal = react.one(node => node.type === 'ui.Modal', '删除确认框')
  assert.match(modal.props.description, /^deleteDescription /)
  modal.props.footer.props.children[1].props.onClick()
  await react.settle()
  assert.deepEqual(calls, [['write', 'unset', 'providers.foo', undefined]])
})

test('删除提供商时，确认期间出现新的共享者也不删凭据', async (t0) => {
  const client = loadClient(CLIENT)
  let current = snapshotOf([row('foo', { declared: true, apiKeyEnv: 'FOO_API_KEY' })])
  const latest = snapshotOf([row('foo', { declared: true, apiKeyEnv: 'FOO_API_KEY' }), row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY' })])
  const calls = []
  let release
  const opened = new Promise(resolve => { release = resolve })
  let loads = 0
  const app = {
    t, schema, ctx: {},
    ops: {
      async writeSettings(ns, ops) { calls.push(['write', ops[0].op, ops[0].path.join('.'), ops[0].value]); return { kind: 'written', view: { revision: 8, user: {} } } },
      async removeCredential(ref) { calls.push(['remove', ref]); return undefined },
      async discoverModels() { return { kind: 'refused', message: 'offline' } },
    },
    store: {
      async load() { loads++; if (loads === 1) { await opened; current = latest } },
      setCheck() {},
      getSnapshot: () => current,
    },
  }
  const react = client.react
  react.mount(react.React.createElement(client.get('ProviderDetail'), { app, go() {}, back() {}, snapshot: current, row: current.rows[0], namespace: current.namespaces.get('llm-pi-ai') }))
  t0.after(() => react.unmount())
  await react.settle()
  const modal = react.one(node => node.type === 'ui.Modal', '删除确认框')
  modal.props.footer.props.children[1].props.onClick()
  assert.equal(loads, 1)
  release()
  await react.settle()
  assert.deepEqual(calls, [['write', 'unset', 'providers.foo', undefined]])
})

test('删除提供商时，没有别人用它的凭据，照旧一起删', async (t0) => {
  const snapshot = snapshotOf([row('foo', { declared: true, apiKeyEnv: 'FOO_API_KEY' }), row('bar', { declared: true, apiKeyEnv: 'BAR_API_KEY' })])
  const { react, calls } = open(t0, 'ProviderDetail', { snapshot, row: snapshot.rows[0], namespace: snapshot.namespaces.get('llm-pi-ai') })
  await react.settle()
  const modal = react.one(node => node.type === 'ui.Modal', '删除确认框')
  assert.match(modal.props.description, /^deleteDescriptionWithCredential /)
  modal.props.footer.props.children[1].props.onClick()
  await react.settle()
  // 先写配置，成功后才删凭据（写配置失败时凭据留着）。
  assert.deepEqual(calls, [['write', 'unset', 'providers.foo', undefined], ['remove', 'FOO_API_KEY']])
})

test('删除 opencode 时 opencode-go 还按环境变量名读同一把密钥，凭据留着', async (t0) => {
  const snapshot = snapshotOf([row('opencode', { apiKeyEnv: 'OPENCODE_API_KEY', env: ['OPENCODE_API_KEY'] }), row('opencode-go', { env: ['OPENCODE_API_KEY'] })])
  const { react, calls } = open(t0, 'ProviderDetail', { snapshot, row: snapshot.rows[0], namespace: snapshot.namespaces.get('llm-pi-ai') })
  await react.settle()
  const modal = react.one(node => node.type === 'ui.Modal', '删除确认框')
  assert.match(modal.props.description, /^deleteDescription /)
  modal.props.footer.props.children[1].props.onClick()
  await react.settle()
  assert.deepEqual(calls, [['write', 'unset', 'providers.opencode', undefined]])
})

test('credentialUsers 认点名的、目录环境变量名和派生名；credentialNamedBy 只认点名的', async () => {
  const { credentialUsers, credentialNamedBy } = await import('../src/client/model-settings/status.js')
  const rows = [
    row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY' }),
    row('opencode-go', { env: ['OPENCODE_API_KEY'] }),
    row('foo', { env: ['FOO_API_KEY'] }),
    row('named', { apiKeyEnv: 'OTHER_KEY', env: ['FOO_API_KEY'] }),
    { entry: { provider: 'deepseek-account', settingsNs: '', settingsPath: [] } },
  ]
  assert.deepEqual(credentialUsers(rows, 'FOO_API_KEY', 'new'), ['bar', 'foo'])
  assert.deepEqual(credentialUsers(rows, 'FOO_API_KEY', 'foo'), ['bar'])
  assert.deepEqual(credentialUsers(rows, 'OPENCODE_API_KEY', 'opencode'), ['opencode-go'])
  assert.deepEqual(credentialUsers(rows, 'DEEPSEEK_ACCOUNT_API_KEY', 'x'), [])
  assert.deepEqual(credentialNamedBy(rows, 'FOO_API_KEY', 'foo'), ['bar'])
  assert.deepEqual(credentialNamedBy(rows, 'OPENCODE_API_KEY', 'opencode'), [])
})

test('带提供商名字的句子：中文名字两边不加空格，英文名字和中文之间补一个空格', () => {
  const spaced = loadClient(CLIENT).get('spaced')
  assert.equal(spaced('凭据名 FOO_API_KEY 已被公司网关使用。'), '凭据名 FOO_API_KEY 已被公司网关使用。')
  assert.equal(spaced('凭据名 FOO_API_KEY 已被 公司网关 使用。'), '凭据名 FOO_API_KEY 已被公司网关使用。')
  assert.equal(spaced('凭据名 FOO_API_KEY 已被Google Gemini使用。'), '凭据名 FOO_API_KEY 已被 Google Gemini 使用。')
  assert.equal(spaced('The credential name FOO_API_KEY is already used by bar.'), 'The credential name FOO_API_KEY is already used by bar.')
})

test('已经共用的提供商：不输入时写「与 X 共用此 API 密钥，无法在此清除」；输入新密钥时只出选项，这句不再挂', async (t0) => {
  const shared = row('foo', { declared: true, apiKeyEnv: 'SHARED_API_KEY', masked: 'sk-ab••••9f2c' })
  const snapshot = snapshotOf([shared, row('bar', { declared: true, apiKeyEnv: 'SHARED_API_KEY', masked: 'sk-ab••••9f2c' })])
  const { react } = open(t0, 'ProviderDetail', { snapshot, row: shared, namespace: snapshot.namespaces.get('llm-pi-ai') })
  await react.settle()
  const hints = () => react.all(node => node.type === 'p' && node.props.className === 'dms-hint').map(textOf)
  assert.ok(hints().includes('keyTakenNoClear {"ref":"SHARED_API_KEY","provider":"bar"}'))
  await typeKey(react, 'sk-new')
  assert.ok(!hints().some(text => text.startsWith('keyTakenNoClear ')))
  assert.ok(hints().includes('keyReplaceNotice {"ref":"SHARED_API_KEY","provider":"bar"}'))
})

test('详情页选「只替换这一家」遇写配置冲突重载后，单选项默认都不选，且按新快照重算不撞上刚被占用的凭据名', async (t0) => {
  const client = loadClient(CLIENT)
  const calls = []
  let snap = snapshotOf([row('foo', { env: ['FOO_API_KEY'] }), row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY' })])
  let nextWrite = { kind: 'conflict' }
  const app = {
    t, schema, ctx: {},
    ops: {
      describeCredentials: freeCredentials,
      async writeSettings(ns, ops) { calls.push(['write', ops]); return nextWrite },
      async storeCredential(ref) { calls.push(['store', ref]); return undefined },
      async removeCredential() { return undefined },
      async discoverModels() { return { kind: 'refused', message: 'offline' } },
    },
    store: {
      async load() {
        snap = snapshotOf([
          row('foo', { env: ['FOO_API_KEY'] }),
          row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY' }),
          row('baz', { declared: true, apiKeyEnv: 'FOO_2_API_KEY' }),
        ])
      },
      setCheck() {},
      getSnapshot: () => snap,
    },
  }
  const react = client.react
  const Detail = client.get('ProviderDetail')
  const render = () => react.React.createElement(Detail, { app, go() {}, back() {}, snapshot: snap, row: snap.rows[0], namespace: snap.namespaces.get('llm-pi-ai') })
  react.mount(render())
  t0.after(() => react.unmount())
  await react.settle()
  await typeKey(react, 'sk-new')
  await choose(react, 'only')
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  react.fire(button(react, 'reload'), 'onClick')
  await react.settle()
  react.update(render())
  await react.settle()
  await typeKey(react, 'sk-after-reload')
  assert.deepEqual(radios(react).map(node => node.props['aria-checked']), ['false', 'false'])
  await choose(react, 'only')
  assert.match(textOf(radios(react)[1]), /keyReplaceOnlyNote \{"ref":"FOO_3_API_KEY","provider":"bar"\}/)
  nextWrite = { kind: 'written', view: { revision: 8, user: { providers: { foo: profileOf('FOO_3_API_KEY') } } } }
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.deepEqual(calls.at(-1), ['store', 'FOO_3_API_KEY'])
})

test('详情页选「只替换这一家」配置写入成功但存密钥失败（快照未重读）：不再切回旧共用单选，重试存到已写入的新凭据名下', async (t0) => {
  const client = loadClient(CLIENT)
  const calls = []
  const snap = snapshotOf([row('foo', { env: ['FOO_API_KEY'] }), row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY' })])
  // 编辑器仍持有未重读的旧快照。重试主动读取时，宿主应回报已经写成的第 8 版。
  let latest = snap
  const storeResults = ['keychain locked', undefined]
  const app = {
    t, schema, ctx: {},
    ops: {
      describeCredentials: freeCredentials,
      async writeSettings(ns, ops) {
        calls.push(['write', ops])
        return { kind: 'written', view: { revision: 8, user: { providers: { foo: profileOf('FOO_2_API_KEY') } } } }
      },
      async storeCredential(ref) { calls.push(['store', ref]); return storeResults.shift() },
      async removeCredential() { return undefined },
      async discoverModels() { return { kind: 'refused', message: 'offline' } },
    },
    store: {
      async load() {
        if (!calls.some(([op]) => op === 'write')) return
        latest = snapshotOf([row('foo', { env: ['FOO_API_KEY'], apiKeyEnv: 'FOO_2_API_KEY', saved: false }), snap.rows[1]])
        latest.namespaces.get('llm-pi-ai').revision = 8
      },
      setCheck() {}, getSnapshot: () => latest,
    },
  }
  const react = client.react
  react.mount(react.React.createElement(client.get('ProviderDetail'), { app, go() {}, back() {}, snapshot: snap, row: snap.rows[0], namespace: snap.namespaces.get('llm-pi-ai') }))
  t0.after(() => react.unmount())
  await react.settle()
  await typeKey(react, 'sk-new')
  await choose(react, 'only')
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.deepEqual(alerts(react), ['saveFailed {"message":"keychain locked"}'])
  assert.equal(radios(react).length, 0)
  await typeKey(react, 'sk-retry')
  assert.equal(radios(react).length, 0)
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.equal(calls.filter(call => call[0] === 'write').length, 1)
  assert.deepEqual(calls.filter(call => call[0] === 'store'), [['store', 'FOO_2_API_KEY'], ['store', 'FOO_2_API_KEY']])
})

test('DeepSeek（llm-deepseek）详情页替换共用密钥也支持两边一起换或只换这一家，不再拦死', async (t0) => {
  const dsRow = {
    entry: { provider: 'deepseek-official', settingsNs: 'llm-deepseek', settingsPath: [], active: true },
    configured: true, removable: false, apiKeyEnv: 'DEEPSEEK_API_KEY',
    credential: { configured: true, writable: true, source: 'file', masked: 'sk-ds••••1234' },
  }
  const barRow = row('bar', { declared: true, apiKeyEnv: 'DEEPSEEK_API_KEY', masked: 'sk-ds••••1234' })
  const nsDeepseek = { ns: 'llm-deepseek', revision: 3, schema: {}, value: { apiKeyEnv: 'DEEPSEEK_API_KEY' }, user: { apiKeyEnv: 'DEEPSEEK_API_KEY' }, base: {} }
  const snapshot = { status: 'ready', writable: true, checks: new Map(), rows: [dsRow, barRow], namespaces: new Map([['llm-deepseek', nsDeepseek]]) }
  const { react, calls } = open(t0, 'ProviderDetail', { snapshot, row: dsRow, namespace: nsDeepseek })
  await react.settle()
  await typeKey(react, 'sk-ds-new')
  assert.deepEqual(alerts(react), [])
  assert.equal(radios(react).length, 2)
  assert.equal(button(react, 'save').props.disabled, true)
  await choose(react, 'only')
  assert.match(textOf(radios(react)[1]), /keyReplaceOnlyNote \{"ref":"DEEPSEEK_2_API_KEY","provider":"bar"\}/)
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.deepEqual(calls, [['write', 'set', 'apiKeyEnv', 'DEEPSEEK_2_API_KEY'], ['store', 'DEEPSEEK_2_API_KEY']])
})

test('未知命名空间（不能写 apiKeyEnv）仍用 keyRefTakenSave 拦下，且中文提供商名两边不加多余空格', async (t0) => {
  const customNsRow = {
    entry: { provider: 'other-gw', settingsNs: 'llm-custom-ro', settingsPath: [], active: true, nativeAuth: { env: ['OTHER_GW_API_KEY'] } },
    configured: true, removable: false,
  }
  const zhSharer = {
    ...row('cn-gw', { declared: true, apiKeyEnv: 'OTHER_GW_API_KEY' }),
    entry: { ...row('cn-gw', { declared: true, apiKeyEnv: 'OTHER_GW_API_KEY' }).entry, displayName: '公司网关' },
  }
  const nsOther = { ns: 'llm-custom-ro', revision: 1, schema: {}, value: {}, user: {}, base: {} }
  const snapshot = { status: 'ready', writable: true, checks: new Map(), rows: [customNsRow, zhSharer], namespaces: new Map([['llm-custom-ro', nsOther]]) }
  const { react } = open(t0, 'ProviderDetail', { snapshot, row: customNsRow, namespace: nsOther })
  await react.settle()
  await typeKey(react, 'sk-x')
  assert.deepEqual(alerts(react), ['followCatalogUnavailable', 'keyRefTakenSave {"ref":"OTHER_GW_API_KEY","provider":"公司网关"}'])
  assert.equal(button(react, 'save').props.disabled, true)
  const { MODEL_SETTINGS_ZH: zh } = await import('../src/client/model-settings/copy.js')
  const spaced = loadClient(CLIENT).get('spaced')
  assert.equal(
    spaced(zh.keyRefTakenSave.replaceAll('{ref}', 'OTHER_GW_API_KEY').replaceAll('{provider}', '公司网关')),
    '凭据名 OTHER_GW_API_KEY 已被公司网关使用。在此保存会覆盖其 API 密钥。如需使用不同的 API 密钥，请先在 cordis.patch.yml 中为公司网关设置其他凭据名。',
  )
})

test('separateKeyRef 支持跳过额外已存在的凭据名，且 FillStep/CustomStep/ProviderDetail 探测凭据库里已有的名字时跳过 FOO_2_API_KEY 改用 FOO_3_API_KEY', async (t0) => {
  const { separateKeyRef } = await import('../src/client/model-settings/status.js')
  assert.equal(separateKeyRef([row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY' })], 'FOO_API_KEY', ['FOO_2_API_KEY']), 'FOO_3_API_KEY')

  const client = loadClient(CLIENT)
  // 1. FillStep：FOO_2_API_KEY 已在凭据库中且无人引用；起初 describeCredentials 挂起，选 separate 时「添加」先禁用，返回后显示 FOO_3_API_KEY 并可提交
  let releaseDescribe
  const pendingGate = new Promise((resolve) => { releaseDescribe = resolve })
  const callsFill = []
  const snapFill = snapshotOf([row('foo', { configured: false, env: ['FOO_API_KEY'] }), row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY', masked: 'sk-ab••••9f2c' })])
  const entry = { family: { id: 'foo', name: 'Foo', color: '#333', initials: 'F' }, variants: [{ route: 'foo', added: false }] }
  const appFill = {
    t, schema, ctx: {},
    ops: {
      async describeCredentials(refs) {
        await pendingGate
        return { ok: true, value: Object.fromEntries(refs.map(ref => [ref, ref === 'FOO_2_API_KEY' ? { configured: true, source: 'file', writable: true } : { configured: false, writable: true }])) }
      },
      async writeSettings(ns, ops) { callsFill.push(['write', ops[0].value]); return { kind: 'written', view: { revision: 8, user: {} } } },
      async storeCredential(ref) { callsFill.push(['store', ref]); return undefined },
      async discoverModels() { return { kind: 'refused', message: 'offline' } },
    },
    store: { async load() {}, setCheck() {}, getSnapshot: () => snapFill },
  }
  const rFill = client.react
  rFill.mount(rFill.React.createElement(client.get('FillStep'), { app: appFill, snapshot: snapFill, entry, back() {}, go() {} }))
  t0.after(() => rFill.unmount())
  await rFill.settle()
  await choose(rFill, 'separate')
  await typeKey(rFill, 'sk-new')
  assert.equal(button(rFill, 'addAction').props.disabled, true)
  releaseDescribe()
  await rFill.settle()
  assert.match(textOf(rFill.all(node => node.type === 'button' && node.props.role === 'radio')[1]), /keySeparateNote \{"ref":"FOO_3_API_KEY","provider":"bar"\}/)
  assert.equal(button(rFill, 'addAction').props.disabled, false)
  rFill.fire(button(rFill, 'addAction'), 'onClick')
  await rFill.settle()
  assert.deepEqual(callsFill, [['write', { apiKeyEnv: 'FOO_3_API_KEY' }], ['store', 'FOO_3_API_KEY']])

  // 2. CustomStep：describeCredentials 跳过 FOO_2_API_KEY 用 FOO_3_API_KEY
  const callsCustom = []
  const snapCustom = snapshotOf([row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY', masked: 'sk-ab••••9f2c' })])
  const appCustom = {
    t, schema, ctx: {},
    ops: {
      async describeCredentials(refs) {
        return { ok: true, value: Object.fromEntries(refs.map(ref => [ref, ref === 'FOO_2_API_KEY' ? { configured: true, source: 'env', writable: true } : { configured: false, writable: true }])) }
      },
      async writeSettings(ns, ops) { callsCustom.push(['write', ops[0].value]); return { kind: 'written', view: { revision: 8, user: {} } } },
      async storeCredential(ref) { callsCustom.push(['store', ref]); return undefined },
      async discoverModels() { return { kind: 'refused', message: 'offline' } },
    },
    store: { async load() {}, setCheck() {}, getSnapshot: () => snapCustom },
  }
  const c2 = loadClient(CLIENT)
  const rCustom = c2.react
  rCustom.mount(rCustom.React.createElement(c2.get('CustomStep'), { app: appCustom, snapshot: snapCustom, initialName: 'Foo', back() {}, go() {} }))
  t0.after(() => rCustom.unmount())
  await rCustom.settle()
  await fillCustom(rCustom, c2)
  await choose(rCustom, 'separate')
  await typeKey(rCustom, 'sk-custom')
  await rCustom.settle()
  assert.match(textOf(radios(rCustom)[1]), /keySeparateNote \{"ref":"FOO_3_API_KEY","provider":"bar"\}/)
  rCustom.fire(button(rCustom, 'create'), 'onClick')
  await rCustom.settle()
  assert.equal(callsCustom[0][1].apiKeyEnv, 'FOO_3_API_KEY')
  assert.deepEqual(callsCustom[1], ['store', 'FOO_3_API_KEY'])

  // 3. ProviderDetail：describeCredentials 跳过 FOO_2_API_KEY 用 FOO_3_API_KEY；查询失败保留草稿并允许重试
  const callsDetail = []
  const snapDetail = snapshotOf([row('foo', { env: ['FOO_API_KEY'] }), row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY' })])
  const appDetail = {
    t, schema, ctx: {},
    ops: {
      async describeCredentials(refs) {
        return { ok: true, value: Object.fromEntries(refs.map(ref => [ref, ref === 'FOO_2_API_KEY' ? { configured: true, source: 'file', writable: true } : { configured: false, writable: true }])) }
      },
      async writeSettings(ns, ops) { callsDetail.push(['write', ops]); return { kind: 'written', view: { revision: 8, user: {} } } },
      async storeCredential(ref) { callsDetail.push(['store', ref]); return undefined },
      async removeCredential() { return undefined },
      async discoverModels() { return { kind: 'refused', message: 'offline' } },
    },
    store: { async load() {}, setCheck() {}, getSnapshot: () => snapDetail },
  }
  const c3 = loadClient(CLIENT)
  const rDetail = c3.react
  rDetail.mount(rDetail.React.createElement(c3.get('ProviderDetail'), { app: appDetail, snapshot: snapDetail, row: snapDetail.rows[0], namespace: snapDetail.namespaces.get('llm-pi-ai'), go() {} }))
  t0.after(() => rDetail.unmount())
  await rDetail.settle()
  await typeKey(rDetail, 'sk-detail')
  await choose(rDetail, 'only')
  await rDetail.settle()
  assert.match(textOf(radios(rDetail)[1]), /keyReplaceOnlyNote \{"ref":"FOO_3_API_KEY","provider":"bar"\}/)
  rDetail.fire(button(rDetail, 'save'), 'onClick')
  await rDetail.settle()
  assert.ok(JSON.stringify(callsDetail[0]).includes('FOO_3_API_KEY'))
  assert.deepEqual(callsDetail[1], ['store', 'FOO_3_API_KEY'])

  const c4 = loadClient(CLIENT)
  const rErr = c4.react
  let offline = true
  const appErr = {
    ...appDetail,
    ops: { ...appDetail.ops, async describeCredentials(refs) { return offline ? { ok: false, message: 'unavailable' } : appDetail.ops.describeCredentials(refs) } },
  }
  rErr.mount(rErr.React.createElement(c4.get('ProviderDetail'), { app: appErr, snapshot: snapDetail, row: snapDetail.rows[0], namespace: snapDetail.namespaces.get('llm-pi-ai'), go() {} }))
  t0.after(() => rErr.unmount())
  await rErr.settle()
  await typeKey(rErr, 'sk-fallback')
  await choose(rErr, 'only')
  await rErr.settle()
  assert.equal(button(rErr, 'save').props.disabled, true)
  assert.equal(keyInputs(rErr)[0].props.value, 'sk-fallback')
  offline = false
  rErr.fire(rErr.one(n => n.type === 'ui.Button' && textOf(n) === 'retry' && textOf(n.parent).includes('keyProbeFailed')), 'onClick')
  await rErr.settle()
  assert.match(textOf(radios(rErr)[1]), /FOO_3_API_KEY/)
  assert.equal(button(rErr, 'save').props.disabled, false)
})

test('自定义提供商显式点名了目录原生环境变量（GEMINI_API_KEY）且目录提供商已配置时，详情页替换也先选；未配置时不弹', async (t0) => {
  const customGemini = row('my-gemini', { declared: true, apiKeyEnv: 'GEMINI_API_KEY', masked: 'AIza••••1234' })
  const catalogConfigured = row('google', { configured: true, env: ['GEMINI_API_KEY'] })
  const snap1 = snapshotOf([customGemini, catalogConfigured])
  const { react, calls } = open(t0, 'ProviderDetail', { snapshot: snap1, row: customGemini, namespace: snap1.namespaces.get('llm-pi-ai') })
  await react.settle()
  await typeKey(react, 'AIza-new')
  assert.equal(radios(react).length, 2)
  assert.equal(button(react, 'save').props.disabled, true)
  await choose(react, 'only')
  assert.match(textOf(radios(react)[1]), /keyReplaceOnlyNote \{"ref":"GEMINI_2_API_KEY","provider":"Google Gemini"\}/)
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.ok(JSON.stringify(calls[0]).includes('GEMINI_2_API_KEY'))
  assert.deepEqual(calls.at(-1), ['store', 'GEMINI_2_API_KEY'])

  const snap2 = snapshotOf([customGemini, row('google', { configured: false, env: ['GEMINI_API_KEY'] })])
  const c2 = open(t0, 'ProviderDetail', { snapshot: snap2, row: customGemini, namespace: snap2.namespaces.get('llm-pi-ai') })
  await c2.react.settle()
  await typeKey(c2.react, 'AIza-direct')
  assert.equal(radios(c2.react).length, 0)
  assert.equal(button(c2.react, 'save').props.disabled, false)
})

test('同目录共用环境变量名的其他条目（opencode 与 opencode-go）：替换不弹选项；未配置的一方不拦清除、不留孤儿凭据', async (t0) => {
  const opencode = row('opencode', { configured: true, apiKeyEnv: 'OPENCODE_API_KEY', env: ['OPENCODE_API_KEY'], masked: 'oc-12••••89ab' })
  const snapBoth = snapshotOf([opencode, row('opencode-go', { configured: true, env: ['OPENCODE_API_KEY'] })])
  const both = open(t0, 'ProviderDetail', { snapshot: snapBoth, row: opencode, namespace: snapBoth.namespaces.get('llm-pi-ai') })
  await both.react.settle()
  await typeKey(both.react, 'oc-new')
  assert.equal(radios(both.react).length, 0)
  assert.equal(button(both.react, 'save').props.disabled, false)

  const snapOnlyOne = snapshotOf([opencode, row('opencode-go', { configured: false, env: ['OPENCODE_API_KEY'] })])
  const onlyOne = open(t0, 'ProviderDetail', { snapshot: snapOnlyOne, row: opencode, namespace: snapOnlyOne.namespaces.get('llm-pi-ai') })
  await onlyOne.react.settle()
  const clearBtn = onlyOne.react.one(node => node.type === 'button' && textOf(node) === 'keyClear', '清除按钮')
  assert.ok(clearBtn)
  const modal = onlyOne.react.one(node => node.type === 'ui.Modal', '删除确认框')
  assert.match(modal.props.description, /^deleteDescriptionWithCredential /)
  modal.props.footer.props.children[1].props.onClick()
  await onlyOne.react.settle()
  assert.deepEqual(onlyOne.calls, [['write', 'unset', 'providers.opencode', undefined], ['remove', 'OPENCODE_API_KEY']])
})

test('重复点击已经选中的单选项不再触发 onChange 清空刚输入的 API 密钥', async (t0) => {
  const snapshotFill = snapshotOf([row('foo', { configured: false, env: ['FOO_API_KEY'] }), row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY', masked: 'sk-ab••••9f2c' })])
  const entry = { family: { id: 'foo', name: 'Foo', color: '#333', initials: 'F' }, variants: [{ route: 'foo', added: false }] }
  const fill = open(t0, 'FillStep', { snapshot: snapshotFill, entry })
  await fill.react.settle()
  await choose(fill.react, 'separate')
  await typeKey(fill.react, 'sk-keep-me')
  await choose(fill.react, 'separate')
  assert.equal(keyInputs(fill.react)[0].props.value, 'sk-keep-me')
  assert.equal(button(fill.react, 'addAction').props.disabled, false)

  const snapCustom = snapshotOf([row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY', masked: 'sk-ab••••9f2c' })])
  const custom = open(t0, 'CustomStep', { snapshot: snapCustom, initialName: 'Foo' })
  await custom.react.settle()
  await fillCustom(custom.react, custom.client)
  await choose(custom.react, 'separate')
  await typeKey(custom.react, 'sk-keep-me')
  await choose(custom.react, 'separate')
  assert.equal(keyInputs(custom.react)[0].props.value, 'sk-keep-me')
  assert.equal(button(custom.react, 'create').props.disabled, false)
})

test('CustomStep 隐藏密钥框时不被旧的非法草稿吞掉底栏「请选择」提示', async (t0) => {
  const snapshot = snapshotOf([row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY', masked: 'sk-ab••••9f2c' })])
  const { react, client } = open(t0, 'CustomStep', { snapshot, initialName: 'Baz' })
  await react.settle()
  await fillCustom(react, client)
  await typeKey(react, 'bad key')
  react.fire(react.one(node => node.type === 'input' && node.props.id === 'dms-custom-route', 'Provider ID'), 'onChange', { target: { value: 'foo' } })
  await react.settle()
  assert.equal(keyInputs(react).length, 0)
  assert.deepEqual(notes(react), ['keyShareChoose {"provider":"bar"}'])
})

test('添加页无冲突写配置成功、存密钥失败后，新增共用者后须重选，单独存只改引用，共用不覆盖已有值', async (t0) => {
  // 1. CustomStep
  const client = loadClient(CLIENT)
  const callsCustom = []
  const storeCustom = ['keychain locked', undefined]
  let snapCustom = snapshotOf([row('other', { declared: true, apiKeyEnv: 'OTHER_API_KEY' })])
  const appCustom = {
    t, schema, ctx: {},
    ops: {
      describeCredentials: freeCredentials,
      async writeSettings(ns, ops) { callsCustom.push(['write', ops]); return { kind: 'written', view: { revision: 8, user: {} } } },
      async storeCredential(ref) { callsCustom.push(['store', ref]); return storeCustom.shift() },
      async discoverModels() { return { kind: 'refused', message: 'offline' } },
    },
    store: { async load() {}, setCheck() {}, getSnapshot: () => snapCustom },
  }
  const CustomStep = client.get('CustomStep')
  const renderCustom = () => client.react.React.createElement(CustomStep, { app: appCustom, snapshot: snapCustom, initialName: 'Foo', back() {}, go() {} })
  client.react.mount(renderCustom())
  t0.after(() => client.react.unmount())
  await client.react.settle()
  await fillCustom(client.react, client)
  await typeKey(client.react, 'sk-foo')
  client.react.fire(button(client.react, 'create'), 'onClick')
  await client.react.settle()
  assert.deepEqual(alerts(client.react), ['saveFailed {"message":"keychain locked"}'])
  snapCustom = snapshotOf([row('foo', { declared: true, apiKeyEnv: 'FOO_API_KEY' }), row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY', masked: 'sk-ab••••9f2c' })])
  client.react.update(renderCustom())
  await client.react.settle()
  assert.equal(button(client.react, 'create').props.disabled, true)
  await choose(client.react, 'separate')
  assert.equal(keyInputs(client.react)[0].props.value, 'sk-foo')
  assert.equal(button(client.react, 'create').props.disabled, false)
  client.react.fire(button(client.react, 'create'), 'onClick')
  await client.react.settle()
  assert.deepEqual(callsCustom[2], ['write', [{ op: 'set', path: ['providers', 'foo', 'apiKeyEnv'], value: 'FOO_2_API_KEY' }]])
  assert.deepEqual(callsCustom.filter(call => call[0] === 'store'), [['store', 'FOO_API_KEY'], ['store', 'FOO_2_API_KEY']])

  // 2. FillStep
  const c2 = loadClient(CLIENT)
  const callsFill = []
  const storeFill = ['keychain locked', undefined]
  let snapFill = snapshotOf([row('foo', { configured: false, env: ['FOO_API_KEY'] })])
  const entry = { family: { id: 'foo', name: 'Foo', color: '#333', initials: 'F' }, variants: [{ route: 'foo', added: false }] }
  const appFill = {
    t, schema, ctx: {},
    ops: {
      async writeSettings(ns, ops) { callsFill.push(['write', ops]); return { kind: 'written', view: { revision: 8, user: {} } } },
      async storeCredential(ref) { callsFill.push(['store', ref]); return storeFill.shift() },
      async discoverModels() { return { kind: 'refused', message: 'offline' } },
    },
    store: { async load() {}, setCheck() {}, getSnapshot: () => snapFill },
  }
  const FillStep = c2.get('FillStep')
  const renderFill = () => c2.react.React.createElement(FillStep, { app: appFill, snapshot: snapFill, entry, back() {}, go() {} })
  c2.react.mount(renderFill())
  t0.after(() => c2.react.unmount())
  await c2.react.settle()
  await typeKey(c2.react, 'sk-foo')
  c2.react.fire(button(c2.react, 'addAction'), 'onClick')
  await c2.react.settle()
  snapFill = snapshotOf([row('foo', { configured: true, apiKeyEnv: 'FOO_API_KEY', env: ['FOO_API_KEY'] }), row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY', masked: 'sk-ab••••9f2c' })])
  c2.react.update(renderFill())
  await c2.react.settle()
  assert.equal(button(c2.react, 'addAction').props.disabled, true)
  await choose(c2.react, 'share')
  assert.equal(button(c2.react, 'addAction').props.disabled, false)
  c2.react.fire(button(c2.react, 'addAction'), 'onClick')
  await c2.react.settle()
  assert.deepEqual(callsFill.filter(call => call[0] === 'store'), [['store', 'FOO_API_KEY']])
})

test('三处两选一的 radiogroup 都通过 aria-describedby 关联到上方的冲突说明', async (t0) => {
  const assertDescribed = (react, prefix) => {
    const group = react.one(node => node.props.role === 'radiogroup', '单选组')
    const id = group.props['aria-describedby']
    assert.ok(typeof id === 'string' && id.length > 0)
    const notice = react.one(node => node.props.id === id, '冲突说明')
    assert.ok(textOf(notice).startsWith(prefix))
  }

  const snapFill = snapshotOf([row('foo', { configured: false, env: ['FOO_API_KEY'] }), row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY', masked: 'sk-ab••••9f2c' })])
  const entry = { family: { id: 'foo', name: 'Foo', color: '#333', initials: 'F' }, variants: [{ route: 'foo', added: false }] }
  const fill = open(t0, 'FillStep', { snapshot: snapFill, entry })
  await fill.react.settle()
  assertDescribed(fill.react, 'keyShareNotice ')

  const snapCustom = snapshotOf([row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY', masked: 'sk-ab••••9f2c' })])
  const custom = open(t0, 'CustomStep', { snapshot: snapCustom, initialName: 'Foo' })
  await custom.react.settle()
  assertDescribed(custom.react, 'keyShareNoticeId ')

  const snapDetail = snapshotOf([row('foo', { env: ['FOO_API_KEY'] }), row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY' })])
  const detail = open(t0, 'ProviderDetail', { snapshot: snapDetail, row: snapDetail.rows[0], namespace: snapDetail.namespaces.get('llm-pi-ai') })
  await detail.react.settle()
  await typeKey(detail.react, 'sk-new')
  assertDescribed(detail.react, 'keyReplaceNotice ')
})

test('目录添加页收到同一线路已配置的刷新后不再写入', async t0 => {
  const snapshot = snapshotOf([row('foo', { configured: false, env: ['FOO_API_KEY'] })])
  const entry = { family: { id: 'foo', name: 'Foo' }, variants: [{ route: 'foo', added: false }] }
  const { react, client, calls } = open(t0, 'FillStep', { snapshot, entry })
  await typeKey(react, 'example')
  const props = react.instancesOf(client.get('FillStep'))[0].props
  const latest = snapshotOf([row('foo', { apiKeyEnv: 'EXISTING' })])
  latest.namespaces.get('llm-pi-ai').revision++
  react.update(react.React.createElement(client.get('FillStep'), { ...props, snapshot: latest, entry: { ...entry, variants: [{ route: 'foo', added: true }] } }))
  await react.settle()
  const add = button(react, 'addAction')
  if (!add.props.disabled) react.fire(add, 'onClick')
  await react.settle()
  assert.deepEqual(calls, [])
})

test('单独存储写入前发现名字刚被占用，保留旧凭据', async () => {
  const client = loadClient(CLIENT)
  const written = []
  const store = client.get('createModelsStore')({
    configForms: { describe: () => ({}) },
    remote: { credentials: {
      describe: async () => ({ ok: true, value: { FOO: { configured: true } } }),
      set: async ref => { written.push(ref); return { ok: true } },
    } },
  })
  const result = await store.operations.storeCredential('FOO', 'fixture', { createOnly: true, unavailable: 'occupied' })
  assert.equal(result, 'occupied')
  assert.deepEqual(written, [])
})

// 远端设置和凭据用内存替身，刷新、合并与检查结果走页面的真实存储。
async function modelsFixture(t0, initial, { saved = [], order = [], failedRead = false, checked = { ok: true, ms: 12, model: 'm1' }, catalog } = {}) {
  const client = loadClient(CLIENT, { fetch: async (url, init) => {
    if (!url.endsWith('.providers')) return Response.json(checked)
    const { credentialRef } = JSON.parse(init.body)
    return Response.json({ ok: !host.failedRead, saved, order, credentialClock: {
      session: 'fixture', sequence: host.sequence, lastChange: host.changes.get(credentialRef) ?? 0,
    } })
  } })
  const { react } = client
  const calls = []
  const host = {
    failedRead, providers: initial, revision: 7, sequence: 0, changes: new Map(),
    changed(ref) { host.changes.set(ref, ++host.sequence) },
    describe: () => ({ configured: true, writable: true, source: 'file', masked: '••' }),
  }
  const view = () => ({ ns: 'llm-pi-ai', revision: host.revision, schema: {}, base: {},
    value: { providers: host.providers }, user: { providers: host.providers } })
  const ok = value => ({ ok: true, value })
  const settingsSchema = { ...schema, hasPath: (value, path) => schema.getPath(value, path) !== undefined }
  const mirror = {
    ensure() {},
    load() { host.refresh?.() },
    getSnapshot: () => ({ status: 'ready', error: host.mirrorError, view: { writable: true, namespaces: [host.held ?? view()] } }),
  }
  const ctx = {
    settingsSchema, locale: { getSnapshot: () => ({ active: "zh" }) },
    configForms: { describe: () => mirror },
    remote: {
      llm: {
        listProviders: () => ok(Object.keys(host.providers).map(id => ({ id }))),
        listConfigurableProviders: () => ok(Object.keys(host.providers).map(id => row(id, { declared: catalog === undefined }).entry)),
        discoverModels: () => (catalog === undefined ? { ok: false, error: { message: 'offline' } } : ok(catalog)),
      },
      models: { catalog: () => ok({ groups: [] }) },
      credentials: {
        describe: refs => ok(Object.fromEntries(refs.map(ref => [ref, host.describe(ref)]))),
        unset: ref => { calls.push(['unset', ref]); return ok() },
        set: ref => { calls.push(['set', ref]); return ok() },
      },
      settings: { async mutate(ns, ops, revision) {
        calls.push(['write', revision])
        if (revision !== host.revision) return { ok: false, error: { code: 'settings/conflict' } }
        const providers = structuredClone(host.providers)
        // 和 DSH 一样：删除不存在的配置项时会补出空的上级对象。
        for (const op of ops) {
          let target = { providers }
          for (const key of op.path.slice(0, -1)) target = target[key] ??= {}
          if (op.op === 'unset') delete target[op.path.at(-1)]
          else target[op.path.at(-1)] = op.value
        }
        const stale = catalog && Object.values(providers).flatMap(profile => Object.keys(profile.modelOverrides ?? {})).find(id => !catalog.some(model => model.id === id))
        if (stale) return { ok: false, error: { code: 'settings/invalid', message: `modelOverrides names "${stale}", which the installed catalog does not describe` } }
        host.providers = providers
        host.revision++
        const written = view()
        await host.afterWrite?.()
        return ok(written)
      } },
    },
  }
  const store = client.get('createModelsStore')(ctx)
  const app = { t, ctx, schema: settingsSchema, store, ops: store.operations }
  const render = () => {
    const snapshot = store.getSnapshot()
    return react.React.createElement(client.get('ProviderDetail'), { app, go() {}, snapshot,
      row: snapshot.rows.find(r => r.entry.provider === 'foo'), namespace: snapshot.namespaces.get('llm-pi-ai') })
  }
  await store.load()
  react.mount(render())
  t0.after(() => react.unmount())
  await react.settle()
  return { client, react, host, store, app, calls, render, async update() { await store.load(); react.update(render()); await react.settle() } }
}

test('清除时设置写成后收到了新的共用者，保留凭据并说明配置已保存', async t0 => {
  const { react, calls, host, store } = await modelsFixture(t0, { foo: profileOf('FOO_API_KEY') })
  host.afterWrite = async () => {
    host.providers = { ...host.providers, bar: profileOf('FOO_API_KEY') }
    host.revision++
    await store.load()
  }
  react.fire(react.one(n => n.type === 'button' && textOf(n) === 'keyClear'), 'onClick')
  await react.settle()
  react.fire(react.one(n => n.type === 'button' && n.props.className === 'dms-disc'), 'onClick')
  await react.settle()
  react.fire(react.one(n => n.type === 'input' && n.props.id === 'dms-url-foo'), 'onChange', { target: { value: 'https://other.example/v1' } })
  await react.settle()
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.deepEqual(calls, [['write', 7]])
  assert.match(alerts(react).join(' '), /keyRemoveChanged/)
})

for (const stage of ['确认前移除共用者', '写入后新增共用者']) {
  test('删除时保留凭据：' + stage, async t0 => {
    const shared = stage === '确认前移除共用者'
    const foo = profileOf('FOO_API_KEY'), bar = profileOf('FOO_API_KEY')
    const { react, host, calls, store, update } = await modelsFixture(t0, shared ? { foo, bar } : { foo })
    react.fire(react.one(n => n.props.className === 'dms-danger'), 'onClick')
    await react.settle()
    const modal = () => react.one(n => n.type === 'ui.Modal' && n.props.open)
    assert.match(modal().props.description, shared ? /^deleteDescription / : /^deleteDescriptionWithCredential /)
    if (shared) {
      host.providers = { foo }
      host.revision++
      await update()
      assert.match(modal().props.description, /^deleteDescription /)
    } else {
      host.afterWrite = async () => {
        host.providers = { bar }
        host.revision++
        await store.load()
      }
    }
    modal().props.footer.props.children[1].props.onClick()
    await react.settle()
    assert.deepEqual(calls, [['write', shared ? 8 : 7]])
    assert.equal(host.providers.foo, undefined)
  })
}

test('检查已成功后推送新地址，详情不保留旧结果，列表也不沿用旧失败', async t0 => {
  const { react, host, store, client, app, update } = await modelsFixture(t0, { foo: profileOf('FOO_API_KEY') })
  const visible = () => react.all(n => n.props.className === 'dms-state').map(textOf).join(' ')
  react.fire(button(react, 'check'), 'onClick')
  await react.settle()
  await update()
  assert.match(visible(), /checkOk/)
  host.providers = { foo: { ...host.providers.foo, baseURL: 'https://second.example/v1' } }
  host.revision++
  await update()
  assert.doesNotMatch(visible(), /checkOk/)
  const status = () => client.get('statusOf')(app, store.getSnapshot(), store.getSnapshot().rows[0]).key
  for (const patch of [{ api: 'anthropic-messages' }, { models: [{ id: 'm2' }] }, { apiKeyEnv: 'SECOND' }]) {
    store.setCheck('foo', { ok: false, reason: 'network' })
    assert.equal(status(), 'statusCheckFailed')
    host.providers = { foo: { ...host.providers.foo, ...patch } }
    host.revision++
    await update()
    assert.notEqual(status(), 'statusCheckFailed')
  }
  store.setCheck('foo', { ok: false, reason: 'auth' })
  host.describe = () => ({ configured: true, writable: true, source: 'file', masked: '••', revision: 2 })
  await update()
  assert.notEqual(status(), 'statusCheckFailed')
})

for (const phase of ['提交前', '提交期间']) {
  test('单独替换时新名字在' + phase + '被占用，不留下错误引用并能改用空闲名', async t0 => {
    const original = { foo: profileOf('FOO_API_KEY'), bar: profileOf('FOO_API_KEY') }
    const { react, host, calls } = await modelsFixture(t0, original)
    let taken = false
    host.describe = ref => ({ configured: ref === 'FOO_API_KEY' || (taken && ref === 'FOO_2_API_KEY'), source: 'file', writable: true })
    await typeKey(react, 'fixture')
    await choose(react, 'only')
    if (phase === '提交前') taken = true
    else host.afterWrite = () => { taken = true }
    react.fire(button(react, 'save'), 'onClick')
    await react.settle()
    assert.deepEqual(host.providers, original)
    assert.equal(calls.some(([op]) => op === 'set'), false)
    if (phase === '提交前') assert.deepEqual(calls, [])
    assert.ok(alerts(react).length)
    assert.equal(keyInputs(react)[0].props.value, 'fixture')
    react.fire(button(react, 'save'), 'onClick')
    await react.settle()
    assert.equal(host.providers.foo.apiKeyEnv, 'FOO_3_API_KEY')
    assert.deepEqual(calls.filter(([op]) => op === 'set'), [['set', 'FOO_3_API_KEY']])
  })
}

const withStale = () => ({ apiKeyEnv: 'FOO_API_KEY', modelOverrides: { gone: { name: 'Old' }, m1: { name: 'Mine' } } })
const status = react => react.all(node => node.props.role === 'status').map(textOf).join(' ')

// 撤回的是写入前的配置，和保存前在页面上做过什么无关。
for (const reset of [false, true]) test('单独替换写入后撤回时，恢复原来的凭据名和有效的修改，不写回失效的，并写明已移除' + (reset ? '（先恢复默认）' : ''), async t0 => {
  let taken = false
  const { react, host } = await modelsFixture(t0, { foo: withStale(), bar: { apiKeyEnv: 'FOO_API_KEY' } }, { catalog: [{ id: 'm1' }] })
  host.describe = ref => ({ configured: ref === 'FOO_API_KEY' || (taken && ref === 'FOO_2_API_KEY'), source: 'file', writable: true })
  host.afterWrite = () => { taken = true }
  if (reset) { react.fire(button(react, 'resetLocalOverrides'), 'onClick'); await react.settle() }
  await typeKey(react, 'fixture')
  await choose(react, 'only')
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.deepEqual(host.providers.foo, { apiKeyEnv: 'FOO_API_KEY', modelOverrides: { m1: { name: 'Mine' } } })
  assert.doesNotMatch(alerts(react).join(' '), /keyRollbackFailed|modelOverridesMissing/)
  assert.match(status(react), /modelOverridesRemoved \{"models":"gone"\}/)
})

test('配置已写入、密钥保存失败时，写明哪些修改已经移除', async t0 => {
  const { react, host, app } = await modelsFixture(t0, { foo: withStale() }, { catalog: [{ id: 'm1' }] })
  app.ops.storeCredential = async () => 'fixture-error'
  await typeKey(react, 'fixture')
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.deepEqual(Object.keys(host.providers.foo.modelOverrides), ['m1'])
  assert.match(alerts(react).join(' '), /saveFailed/)
  assert.match(status(react), /modelOverridesRemoved \{"models":"gone"\}/)
})

test('遇到版本冲突后恢复默认，仍保留冲突提示和重新加载', async t0 => {
  const { react, host } = await modelsFixture(t0, { foo: withStale() }, { catalog: [{ id: 'm1' }] })
  host.revision += 1
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  react.fire(button(react, 'resetLocalOverrides'), 'onClick')
  await react.settle()
  assert.ok(alerts(react).includes('conflict'))
  assert.ok(button(react, 'reload'))
  assert.equal(button(react, 'save').props.disabled, true)
})

test('单独替换回滚遇到新修订时不覆盖第三方更新，明确提示核对引用', async t0 => {
  const { react, host, calls } = await modelsFixture(t0, { foo: profileOf('FOO_API_KEY'), bar: profileOf('FOO_API_KEY') })
  host.describe = ref => ({ configured: ref === 'FOO_API_KEY' || host.revision > 7, writable: true, source: 'file' })
  host.afterWrite = () => {
    host.providers = { ...host.providers, foo: profileOf('LATEST') }
    host.revision++
  }
  await typeKey(react, 'fixture')
  await choose(react, 'only')
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.equal(host.providers.foo.apiKeyEnv, 'LATEST')
  assert.equal(calls.some(([op]) => op === 'set'), false)
  assert.match(alerts(react).join(' '), /keyRollbackFailed/)
})

for (const extra of [false, true]) test('替换草稿不跟随推送改写新目标或新共用者 ' + extra, async t => {
  const foo = profileOf('FIRST')
  const { react, host, calls, update } = await modelsFixture(t, extra ? { foo, bar: foo } : { foo })
  await typeKey(react, 'fixture')
  if (extra) await choose(react, 'both')
  host.providers = extra ? { ...host.providers, baz: foo } : { foo: profileOf('SECOND') }
  host.revision++
  await update()
  const save = button(react, 'save')
  if (!save.props.disabled) react.fire(save, 'onClick')
  await react.settle()
  assert.deepEqual(calls, [])
  assert.equal(keyInputs(react)[0].props.value, 'fixture')
})

test('同名线路在确认删除时被换过，保留新配置', async t => {
  const { react, host, calls } = await modelsFixture(t, { foo: profileOf('FIRST') })
  react.fire(react.one(n => n.props.className === 'dms-danger'), 'onClick')
  await react.settle()
  host.providers = { foo: { ...profileOf('FOO_API_KEY'), baseURL: 'https://other.example' } }
  host.revision++
  react.one(n => n.type === 'ui.Modal' && n.props.open).props.footer.props.children[1].props.onClick()
  await react.settle()
  assert.deepEqual(calls, [])
  assert.ok(host.providers.foo)
})

for (const custom of [false, true]) test('首次共用不能覆盖提交时已存在的凭据 ' + custom, async t0 => {
  const client = loadClient(CLIENT)
  const { react } = client
  const snapshot = snapshotOf([row('bar', { declared: true, apiKeyEnv: 'FOO_API_KEY', saved: false })])
  if (!custom) snapshot.rows.push(row('foo', { configured: false, env: ['FOO_API_KEY'] }))
  const entry = { family: { id: 'foo', name: 'Foo' }, variants: [{ route: 'foo', added: false }] }
  const writes = []
  let taken = false
  const remote = { credentials: {
    describe: refs => ({ ok: true, value: Object.fromEntries(refs.map(r => [r, { configured: taken }])) }),
    set: ref => { writes.push(ref); return { ok: true } },
  } }
  const ops = client.get('createModelsStore')({ configForms: { describe: () => ({}) }, remote }).operations
  ops.discoverModels = async () => ({ kind: 'refused', message: 'offline' })
  ops.writeSettings = async () => { taken = true; return { kind: 'written', view: { revision: 8 } } }
  const app = { t, schema, ctx: {}, ops, store: { async load() {} } }
  react.mount(react.React.createElement(client.get(custom ? 'CustomStep' : 'FillStep'), { app, snapshot, entry, initialName: 'Foo', go() {} }))
  t0.after(() => react.unmount())
  await react.settle()
  if (custom) await fillCustom(react, client)
  await choose(react, 'share')
  await typeKey(react, 'fixture')
  react.fire(button(react, custom ? 'create' : 'addAction'), 'onClick')
  await react.settle()
  assert.equal(taken, true)
  assert.deepEqual(writes, [])
  assert.ok(alerts(react).length)
})

test('已声明无需凭据的线路允许检查', async t => {
  const snapshot = snapshotOf([row('foo', { declared: true })])
  const { react } = open(t, 'ProviderDetail', { snapshot, row: snapshot.rows[0], namespace: snapshot.namespaces.get('llm-pi-ai') })
  await react.settle()
  assert.equal(button(react, 'check').props.disabled, false)
})

async function interruptedSeparateKey(t0) {
  const f = await modelsFixture(t0, { foo: profileOf('FOO_API_KEY'), bar: profileOf('FOO_API_KEY') })
  const occupied = new Set(['FOO_API_KEY'])
  f.host.describe = ref => ({ configured: occupied.has(ref), writable: true, source: 'file' })
  const sets = []
  f.app.ctx.remote.credentials.set = ref => {
    sets.push(ref)
    if (sets.length === 1) return { ok: false, error: { message: 'locked' } }
    return { ok: true }
  }
  const save = async () => {
    f.react.fire(button(f.react, 'save'), 'onClick')
    await f.react.settle()
  }
  await typeKey(f.react, 'fixture')
  await choose(f.react, 'only')
  await save()
  assert.deepEqual(sets, ['FOO_2_API_KEY'])
  assert.equal(f.host.providers.foo.apiKeyEnv, 'FOO_2_API_KEY')
  return { ...f, save, occupied, sets }
}

test('W263-29 再补 补存前新增共用者，重新选择只替换本家也不能写给别人', async t0 => {
  const { react, host, update, sets, save } = await interruptedSeparateKey(t0)
  host.providers = { ...host.providers, third: profileOf('FOO_2_API_KEY') }
  host.revision++
  await update()
  await choose(react, 'only')
  await save()
  assert.notEqual(sets.at(-1), 'FOO_2_API_KEY')
  assert.equal(host.providers.foo.apiKeyEnv, sets[1])
  assert.equal(host.providers.third.apiKeyEnv, 'FOO_2_API_KEY')
  assert.equal(host.providers.bar.apiKeyEnv, 'FOO_API_KEY')
})

test('W263-29 再补 详情快照未推送时重读也要查新增使用者', async t0 => {
  const { host, save, sets, react } = await interruptedSeparateKey(t0)
  host.providers = { ...host.providers, other: profileOf('FOO_2_API_KEY') }
  host.revision++
  await save()
  assert.deepEqual(sets, ['FOO_2_API_KEY'])
  assert.equal(keyInputs(react)[0].props.value, 'fixture')
})

test('W263-29 再补 详情补存前仅有值被占用，允许重新选名后保存', async t0 => {
  const { react, host, update, save, sets, occupied } = await interruptedSeparateKey(t0)
  occupied.add('FOO_2_API_KEY')
  await update()
  assert.equal(button(react, 'save').props.disabled, true)
  react.fire(button(react, 'keySeparateOption'), 'onClick')
  await react.settle()
  await save()
  assert.equal(sets.length, 2)
  assert.ok(!occupied.has(sets[1]))
  assert.equal(host.providers.foo.apiKeyEnv, sets[1])
})

for (const custom of [true, false]) test('W263-29 再补 添加后凭据名被占用，另选空名只改引用 ' + (custom ? '自定义' : '目录'), async t0 => {
  const client = loadClient(CLIENT), { react } = client
  let snapshot = snapshotOf(custom ? [] : [row('foo', { configured: false, env: ['FOO_API_KEY'] })])
  const writes = [], sets = []
  const app = { t, schema, ctx: {}, store: { async load() {}, getSnapshot: () => snapshot }, ops: {
    describeCredentials: async refs => ({ ok: true, value: Object.fromEntries(refs.map(ref => [ref, { configured: ref === 'FOO_API_KEY' && sets.length > 0 }])) }),
    async discoverModels() { return { kind: 'refused', message: 'offline' } },
    async writeSettings(ns, ops, revision) { writes.push({ ops, revision }); return { kind: 'written', view: { revision: revision + 1, user: {} } } },
    async storeCredential(ref) { sets.push(ref); if (sets.length === 1) return 'locked' },
  } }
  const entry = { family: { id: 'foo', name: 'Foo', initials: 'F' }, variants: [{ route: 'foo', added: false }] }
  const render = () => react.React.createElement(client.get(custom ? 'CustomStep' : 'FillStep'), { app, snapshot, entry, initialName: 'Foo', go() {} })
  const confirm = () => button(react, custom ? 'create' : 'addAction')
  react.mount(render())
  t0.after(() => react.unmount())
  await react.settle()
  if (custom) await fillCustom(react, client)
  await typeKey(react, 'fixture')
  react.fire(confirm(), 'onClick')
  await react.settle()
  assert.deepEqual(sets, ['FOO_API_KEY'])
  snapshot = snapshotOf([row('foo', { declared: custom, apiKeyEnv: 'FOO_API_KEY' })])
  snapshot.namespaces.get('llm-pi-ai').revision = 9
  react.update(render())
  await react.settle()
  assert.equal(confirm().props.disabled, true)
  react.fire(button(react, 'keySeparateOption'), 'onClick')
  await react.settle()
  react.fire(confirm(), 'onClick')
  await react.settle()
  assert.deepEqual(sets, ['FOO_API_KEY', 'FOO_2_API_KEY'])
  assert.deepEqual(writes[1], { revision: 9, ops: [{ op: 'set', path: ['providers', 'foo', 'apiKeyEnv'], value: 'FOO_2_API_KEY' }] })
})

for (const mode of ['独用', '已确认共用', '只替换本家', '改名', '无变化']) {
  test('设置写成与存凭据之间重新核对 ' + mode, async t0 => {
    const shared = mode === '已确认共用' || mode === '只替换本家'
    const foo = profileOf('FOO_API_KEY')
    const { react, host, calls, store } = await modelsFixture(t0, shared ? { foo, other: foo } : { foo })
    host.describe = ref => ({ configured: ref === 'FOO_API_KEY', writable: true, source: 'file', masked: '••' })
    host.afterWrite = async () => {
      if (mode === '无变化') return
      const ref = host.providers.foo.apiKeyEnv
      host.providers = mode === '改名'
        ? { ...host.providers, foo: profileOf('SECOND') }
        : { ...host.providers, bar: profileOf(ref) }
      host.revision++
      await store.load()
    }
    react.fire(react.one(n => n.type === 'button' && n.props.className === 'dms-disc'), 'onClick')
    await react.settle()
    react.fire(react.one(n => n.props.id === 'dms-url-foo' && n.type === 'input'), 'onChange', { target: { value: 'https://other.example/v1' } })
    await typeKey(react, 'fixture')
    if (shared) await choose(react, mode === '只替换本家' ? 'only' : 'both')
    react.fire(button(react, 'save'), 'onClick')
    await react.settle()
    if (mode === '无变化') {
      assert.deepEqual(calls, [['write', 7], ['set', 'FOO_API_KEY']])
    } else {
      assert.deepEqual(calls, [['write', 7]])
      assert.equal(keyInputs(react)[0].props.value, 'fixture')
      assert.match(alerts(react).join(' '), /keyWriteChanged/)
    }
  })
}

for (const custom of [false, true]) test('添加配置后多出凭据使用者 ' + (custom ? '自定义' : '目录'), async t0 => {
  const { react, client, app, calls, host } = await modelsFixture(t0, { foo: profileOf('OLD') })
  react.unmount()
  host.providers = {}
  host.describe = () => ({ configured: false, writable: true })
  host.afterWrite = () => {
    host.providers.bar = profileOf('FOO_API_KEY')
    host.revision++
  }
  const snapshot = snapshotOf(custom ? [] : [row('foo', { configured: false, env: ['FOO_API_KEY'] })])
  const entry = { family: { id: 'foo', name: 'Foo' }, variants: [{ route: 'foo', added: false }] }
  react.mount(react.React.createElement(client.get(custom ? 'CustomStep' : 'FillStep'), { app, snapshot, entry, initialName: 'Foo', go() {} }))
  await react.settle()
  if (custom) await fillCustom(react, client)
  await typeKey(react, 'fixture')
  react.fire(button(react, custom ? 'create' : 'addAction'), 'onClick')
  await react.settle()
  assert.deepEqual(calls, [['write', 7]])
  assert.match(alerts(react).join(' '), /keyWriteChanged/)
  assert.equal(keyInputs(react)[0].props.value, 'fixture')
})

const enabledSwitch = react => react.one(n => n.type === 'ui.Switch' && n.props.label === 'providerEnabled')
const openModal = react => react.one(n => n.type === 'ui.Modal' && n.props.open)

test('详情页有未保存的密钥时开关锁定，取消后可以立即切换，写入期间不重复提交', async t0 => {
  const { react, app, calls } = await modelsFixture(t0, { foo: profileOf('FOO_API_KEY') })
  let release
  app.ops.changeProvider = async request => {
    calls.push([request.provider, request.action, request.revision])
    return new Promise(resolve => { release = resolve })
  }
  await typeKey(react, 'new-value')
  assert.equal(enabledSwitch(react).props.disabled, true)
  assert.ok(react.all(n => n.props.className === 'dms-hint').some(n => textOf(n) === 'providerDirty'))
  enabledSwitch(react).props.onChange(false)
  assert.deepEqual(calls, [])
  react.fire(button(react, 'cancel'), 'onClick')
  await react.settle()
  const toggle = enabledSwitch(react)
  assert.equal(toggle.props.disabled, false)
  toggle.props.onChange(false)
  toggle.props.onChange(false)
  await react.settle()
  assert.equal(enabledSwitch(react).props.disabled, true)
  assert.deepEqual(calls, [['foo', 'disable', 7]])
  release({ ok: false, reason: 'conflict' })
  await react.settle()
  assert.equal(enabledSwitch(react).props.disabled, false)
  assert.ok(alerts(react).includes('providerChanged'))
})

test('重新启用时写明移除了哪些失效的型号；一个型号都不剩时写明原因和处理方法，提供商保持停用', async t0 => {
  const saved = [{ provider: 'foo', stamp: 'v1', routes: [{ provider: 'foo', ...profileOf('FOO_API_KEY') }] }]
  const { react, app, host, update } = await modelsFixture(t0, {}, { saved })
  app.ops.changeProvider = async () => ({ ok: false, reason: 'models', models: ['gone-a', 'gone-b'] })
  enabledSwitch(react).props.onChange(true)
  await react.settle()
  assert.ok(alerts(react).includes('providerModelsGone {"models":"gone-a、gone-b"}'))
  assert.equal(enabledSwitch(react).props.checked, false)
  app.ops.changeProvider = async () => {
    saved.pop()
    host.providers = { foo: profileOf('FOO_API_KEY') }
    host.revision++
    return { ok: true, removed: ['gone-a'] }
  }
  enabledSwitch(react).props.onChange(true)
  await react.settle()
  await update()
  assert.equal(enabledSwitch(react).props.checked, true)
  assert.match(status(react), /providerModelsRemoved \{"models":"gone-a"\}/)
})

test('默认模型属于此提供商时先确认，取消不写，确认后传入已确认的模型', async t0 => {
  const snapshot = snapshotOf([row('foo', { declared: true, apiKeyEnv: 'FOO_API_KEY' })])
  snapshot.catalog = { groups: [], default: { provider: 'foo', model: 'm1' } }
  const { react, calls, client } = open(t0, 'ProviderDetail', { snapshot, row: snapshot.rows[0], namespace: snapshot.namespaces.get('llm-pi-ai') })
  await react.settle()
  react.instancesOf(client.get('ProviderDetail'))[0].props.app.ops.changeProvider = async request => {
    calls.push([request.action, request.confirmedModel])
    return { ok: true }
  }
  enabledSwitch(react).props.onChange(false)
  await react.settle()
  assert.match(openModal(react).props.description, /m1/)
  openModal(react).props.onClose()
  await react.settle()
  assert.equal(enabledSwitch(react).props.checked, true)
  assert.deepEqual(calls, [])
  enabledSwitch(react).props.onChange(false)
  await react.settle()
  openModal(react).props.footer.props.children[1].props.onClick()
  await react.settle()
  assert.deepEqual(calls, [['disable', 'm1']])
})

for (const shared of [false, true]) test('停用后先删存着的设置，' + (shared ? '保留共用的密钥' : '再删本地独用的密钥'), async t0 => {
  const saved = [{ provider: 'foo', stamp: 'v1', routes: [{ provider: 'foo', ...profileOf('FOO_API_KEY'), displayName: 'My Foo' }] }]
  const { react, calls, app, store } = await modelsFixture(t0, shared ? { bar: profileOf('FOO_API_KEY') } : {}, { saved })
  assert.equal(enabledSwitch(react).props.checked, false)
  assert.equal(react.all(n => ['dms-disc', 'dms-keyinput', 'dms-model'].includes(n.props.className)).length, 0)
  assert.equal(store.getSnapshot().rows.find(item => item.entry.provider === 'foo').entry.displayName, 'My Foo')
  app.ops.changeProvider = async request => {
    calls.push([request.action, request.stamp, request.revision])
    saved.pop()
    return { ok: true }
  }
  react.fire(react.one(n => n.props.className === 'dms-danger'), 'onClick')
  await react.settle()
  openModal(react).props.footer.props.children[1].props.onClick()
  await react.settle()
  assert.deepEqual(calls, [['delete', 'v1', 7], ...shared ? [] : [['unset', 'FOO_API_KEY']]])
  assert.ok(!store.getSnapshot().rows.some(item => item.entry.provider === 'foo'))
})

test('重复配置按启用显示，使用生效的引用名和模型，自定义线路插回原处', async t0 => {
  const saved = [{ provider: 'foo', stamp: 'old', routes: [{ provider: 'foo', apiKeyEnv: 'OLD' }] },
    { provider: 'middle', stamp: 'v1', routes: [{ provider: 'middle', displayName: 'Middle' }] }]
  const { react, store, client } = await modelsFixture(t0, { foo: profileOf('NEW'), last: {} }, { saved, order: ['foo', 'middle', 'last'] })
  const { rows } = store.getSnapshot()
  assert.deepEqual(rows.map(r => r.entry.provider), ['foo', 'middle', 'last'])
  assert.equal(rows[0].apiKeyEnv, 'NEW')
  assert.equal(rows[0].disabled, false)
  assert.equal(rows[1].disabled, true)
  assert.deepEqual(client.get('capableRows')(store.getSnapshot()).map(row => row.entry.provider), ['foo', 'last'])
  assert.equal(enabledSwitch(react).props.checked, true)
})

test('无法读取停用清单时禁止切换和清除密钥，仍可修改地址', async t0 => {
  const { react, store, calls } = await modelsFixture(t0, { foo: profileOf('FOO_API_KEY') }, { failedRead: true })
  assert.equal(store.getSnapshot().status, 'ready')
  assert.equal(enabledSwitch(react).props.disabled, true)
  assert.ok(react.all(n => n.props.className === 'dms-hint').some(n => textOf(n) === 'providerReadFailed'))
  enabledSwitch(react).props.onChange(false)
  assert.equal(keyInputs(react)[0].props.disabled, false)
  assert.deepEqual(calls, [])
  assert.equal(react.all(n => textOf(n) === 'keyClear').length, 0)
  react.fire(keyInputs(react)[0], 'onKeyDown', { key: 'Delete' })
  await react.settle()
  assert.equal(react.all(n => textOf(n) === 'keyUndo').length, 0)
  react.fire(react.one(n => n.props.className === 'dms-disc'), 'onClick')
  await react.settle()
  react.fire(react.one(n => n.props.id === 'dms-url-foo'), 'onChange', { target: { value: 'https://updated.example/v1' } })
  await react.settle()
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.deepEqual(calls, [['write', 7]])
})

for (const clear of [true, false]) test('保存前无法读取停用清单，保留草稿并在重试后复核共用者 ' + (clear ? '清除' : '替换'), async t => {
  const saved = []
  const { react, calls, host, update } = await modelsFixture(t, { foo: profileOf('FOO_API_KEY') }, { saved })
  if (clear) react.fire(react.one(n => n.type === 'button' && textOf(n) === 'keyClear'), 'onClick')
  else await typeKey(react, 'fixture')
  await react.settle()
  host.failedRead = true
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.deepEqual(calls, [])
  await update()
  assert.equal(button(react, 'save').props.disabled, true)
  assert.equal(keyInputs(react)[0].props.value, clear ? '' : 'fixture')
  assert.equal(react.all(n => n.type === 'button' && textOf(n) === 'retry').length, 1)
  host.failedRead = false
  saved.push({ provider: 'bar', routes: [{ provider: 'bar', apiKeyEnv: 'FOO_API_KEY' }] })
  await update()
  if (clear) {
    react.fire(button(react, 'save'), 'onClick')
    await react.settle()
  } else assert.equal(radios(react).length, 2)
  assert.deepEqual(calls, [])
})

for (const clear of [true, false]) test('设置写入后无法读取停用清单，保留密钥 ' + (clear ? '清除' : '替换'), async t => {
  const { react, calls, host } = await modelsFixture(t, { foo: profileOf('FOO_API_KEY') })
  if (clear) react.fire(react.one(n => n.type === 'button' && textOf(n) === 'keyClear'), 'onClick')
  else await typeKey(react, 'fixture')
  react.fire(react.one(n => n.props.className === 'dms-disc'), 'onClick')
  await react.settle()
  react.fire(react.one(n => n.props.id === 'dms-url-foo'), 'onChange', { target: { value: 'https://updated.example/v1' } })
  await react.settle()
  host.afterWrite = () => { host.failedRead = true }
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.deepEqual(calls, [['write', 7]])
  assert.match(alerts(react).join(' '), clear ? /keyRemoveApplied/ : /keyWriteChanged/)
})

for (const part of ['providers', 'credentials', 'catalog']) test('详情重读失败后保留草稿，提示来源并可在原页重试 ' + part, async t => {
  const { react, app, store, render, calls, update } = await modelsFixture(t, { foo: profileOf('FOO_API_KEY') })
  const { remote } = app.ctx
  remote.models.catalog = () => ({ ok: true, value: { groups: [], default: { provider: 'foo', model: 'm1' } } })
  await update()
  await typeKey(react, 'draft')
  const [service, method] = part === 'providers' ? [remote.llm, 'listProviders']
    : part === 'credentials' ? [remote.credentials, 'describe'] : [remote.models, 'catalog']
  const read = service[method]
  service[method] = () => ({ ok: false, error: { message: 'offline' } })
  await update()
  const errorKey = { providers: 'loadFailed', credentials: 'loadFailedCredentials', catalog: 'loadFailedCatalog' }[part]
  assert.ok(alerts(react).some(text => text.startsWith(errorKey)))
  assert.equal(keyInputs(react)[0].props.value, 'draft')
  assert.equal(button(react, 'save').props.disabled, part !== 'catalog')
  assert.equal(keyInputs(react)[0].props.disabled, part !== 'catalog')
  assert.equal(store.getSnapshot().catalog.default.model, 'm1')
  assert.equal(react.all(n => textOf(n) === 'keyUnset' || textOf(n) === 'checkNeedsKey').length, 0)
  service[method] = read
  const unsubscribe = store.subscribe(() => react.update(render()))
  react.fire(button(react, 'retry'), 'onClick')
  await react.settle()
  unsubscribe()
  assert.equal(keyInputs(react)[0].props.value, 'draft')
  assert.equal(button(react, 'save').props.disabled, false)
  assert.deepEqual(alerts(react), [])
  assert.deepEqual(calls, [])
})

test('凭据或目录读取异常时显示未知状态，保留上次的默认模型，仍可保存地址', async t => {
  const { react, app, store, update, calls } = await modelsFixture(t, { foo: profileOf('FOO_API_KEY') })
  app.ctx.remote.credentials.describe = () => { throw new Error('offline') }
  app.ctx.remote.models.catalog = () => { throw new Error('offline') }
  await update()
  assert.equal(store.getSnapshot().status, 'ready')
  assert.ok(react.all(n => n.type === 'ui.Tag' && textOf(n) === 'statusUnknown').length)
  assert.equal(react.all(n => textOf(n) === 'keyUnset' || textOf(n) === 'checkNeedsKey').length, 0)
  assert.equal(react.all(n => n.props.className === 'dms-state' && textOf(n).includes('statusUnknown')).length, 0)
  assert.equal(button(react, 'check').props.disabled, true)
  assert.equal(enabledSwitch(react).props.disabled, true)
  react.fire(react.one(n => n.props.className === 'dms-disc'), 'onClick')
  await react.settle()
  react.fire(react.one(n => n.props.id === 'dms-url-foo'), 'onChange', { target: { value: 'https://updated.example/v1' } })
  await react.settle()
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.deepEqual(calls, [['write', 7]])
})

test('详情读取凭据时若缺少所请求的引用，则不显示未配置', async t => {
  const { react, app, update } = await modelsFixture(t, { foo: profileOf('FOO_API_KEY') })
  app.ctx.remote.credentials.describe = () => ({ ok: true, value: {} })
  await update()
  assert.ok(react.all(n => n.type === 'ui.Tag' && textOf(n) === 'statusUnknown').length)
  assert.equal(react.all(n => textOf(n) === 'keyUnset' || textOf(n) === 'checkNeedsKey').length, 0)
  assert.ok(button(react, 'retry'))
})

test('设置镜像保留旧值时刷新失败不丢草稿，恢复后重新加载并用新版本保存', async t => {
  const { react, host, store, render, calls } = await modelsFixture(t, { foo: profileOf('FOO_API_KEY') })
  const unsubscribe = store.subscribe(() => react.update(render()))
  t.after(unsubscribe)
  react.fire(react.one(n => n.props.className === 'dms-disc'), 'onClick')
  await react.settle()
  const url = () => react.one(n => n.props.id === 'dms-url-foo')
  const edit = async value => {
    react.fire(url(), 'onChange', { target: { value } })
    await react.settle()
  }
  await edit('https://draft.example/v1')
  host.held = store.getSnapshot().namespaces.get('llm-pi-ai')
  host.providers = { foo: { ...profileOf('FOO_API_KEY'), baseURL: 'https://latest.example/v1' } }
  host.revision++
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  let refreshes = 0
  host.refresh = () => {
    if (++refreshes === 1) host.mirrorError = 'offline'
    else { host.mirrorError = null; host.held = undefined }
  }
  react.fire(button(react, 'reload'), 'onClick')
  await react.settle()
  assert.equal(refreshes, 1)
  assert.equal(store.getSnapshot().status, 'error')
  assert.equal(url().props.value, 'https://draft.example/v1')
  assert.equal(url().props.disabled, true)
  react.fire(button(react, 'reload'), 'onClick')
  await react.settle()
  assert.equal(refreshes, 2)
  assert.equal(url().props.value, 'https://latest.example/v1')
  await edit('https://saved.example/v1')
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.deepEqual(calls, [['write', 7], ['write', 8]])
  assert.equal(host.providers.foo.baseURL, 'https://saved.example/v1')
})

test('设置镜像带错误时推送刷新也重新请求，保留可用的旧视图直到读取成功', async t => {
  const { host, store, react } = await modelsFixture(t, { foo: profileOf('FOO_API_KEY') })
  const current = () => store.getSnapshot().namespaces.get('llm-pi-ai').revision
  host.held = store.getSnapshot().namespaces.get('llm-pi-ai')
  host.revision++
  host.mirrorError = 'offline'
  let refreshes = 0
  host.refresh = () => {
    if (++refreshes === 2) { host.mirrorError = null; host.held = undefined }
  }
  const unsubscribe = store.subscribe(() => {})
  t.after(unsubscribe)
  store.refreshIfLoaded()
  await react.settle()
  assert.equal(store.getSnapshot().status, 'error')
  assert.equal(current(), 7)
  store.refreshIfLoaded()
  await react.settle()
  assert.equal(store.getSnapshot().status, 'ready')
  assert.equal(current(), 8)
  assert.equal(refreshes, 2)
})

for (const action of ['清除', '替换']) {
  for (const change of ['预览改变', '同一预览收到推送', '同一预览未收到推送', '保存设置后改变', '等待凭据锁时改变', '其他名称改变']) {
    test('同名密钥写入前核对版本 ' + action + ' ' + change, async t => {
      const ref = 'FOO_API_KEY'
      const { react, client, host, calls, store, update } = await modelsFixture(t, { foo: profileOf(ref) })
      if (action === '清除') react.fire(react.one(n => n.type === 'button' && textOf(n) === 'keyClear'), 'onClick')
      else await typeKey(react, 'draft')
      await react.settle()
      if (change === '预览改变') host.describe = () => ({ configured: true, writable: true, source: 'file', masked: 'new••' })
      if (change === '同一预览收到推送') {
        store.refreshIfLoaded(true, ref)
        await update()
        if (action === '替换') await typeKey(react, 'draft')
      }
      if (change === '同一预览未收到推送') host.changed(ref)
      if (change === '其他名称改变') {
        host.changed('OTHER')
        store.refreshIfLoaded(true, 'OTHER')
      }
      if (change === '保存设置后改变') {
        react.fire(react.one(n => n.props.className === 'dms-disc'), 'onClick')
        await react.settle()
        react.fire(react.one(n => n.props.id === 'dms-url-foo'), 'onChange', { target: { value: 'https://latest.example/v1' } })
        await react.settle()
        host.afterWrite = () => host.changed(ref)
      }
      if (change === '等待凭据锁时改变') {
        client.set('withCredentialLock', async (name, write) => { host.changed(name); return write() })
      }
      react.fire(button(react, 'save'), 'onClick')
      await react.settle()
      if (change === '其他名称改变') {
        assert.deepEqual(calls, [[action === '清除' ? 'unset' : 'set', ref]])
        return
      }
      assert.deepEqual(calls, change === '保存设置后改变' ? [['write', 7]] : [])
      assert.match(alerts(react).join(' '), /keyChanged/)
      assert.ok(button(react, 'reload'))
      if (action === '替换') assert.equal(keyInputs(react)[0].props.value, 'draft')
    })
  }
}

for (const after of [false, true]) test('删除提供商时保留其他窗口更新的同名密钥 ' + (after ? '写入后' : '确认前'), async t => {
  const ref = 'FOO_API_KEY'
  const { react, host, calls, client } = await modelsFixture(t, { foo: profileOf(ref) })
  const gone = []
  react.instancesOf(client.get('ProviderDetail'))[0].props.go = next => gone.push(next)
  react.fire(react.one(n => n.props.className === 'dms-danger'), 'onClick')
  await react.settle()
  if (after) host.afterWrite = () => host.changed(ref)
  else host.changed(ref)
  openModal(react).props.footer.props.children[1].props.onClick()
  await react.settle()
  assert.deepEqual(calls, after ? [['write', 7]] : [])
  assert.match(after ? gone[0].notice : alerts(react).join(' '), /keyChanged/)
})

async function rebuildCustom(t, shared = false) {
  const profile = profileOf('FOO_API_KEY')
  const f = await modelsFixture(t, shared ? { foo: profile, bar: profile } : { foo: profile })
  const { client, react, host, app, calls, store } = f
  for (const provider of Object.keys(host.providers)) {
    react.unmount()
    react.mount(react.React.createElement(client.get('DetailPage'), { app, snapshot: store.getSnapshot(), provider, go() {} }))
    await react.settle()
    react.fire(react.one(n => n.props.className === 'dms-danger'), 'onClick')
    await react.settle()
    openModal(react).props.footer.props.children[1].props.onClick()
    await react.settle()
  }
  assert.deepEqual(host.providers, {})
  assert.equal(calls.some(([op]) => op === 'unset'), !shared)
  calls.length = 0
  host.describe = ref => ({ configured: shared && ref === 'FOO_API_KEY', source: 'file', writable: true })
  react.unmount()
  const render = () => react.React.createElement(client.get('CustomStep'), { app, snapshot: store.getSnapshot(), initialName: 'Foo', go() {} })
  react.mount(render())
  t.after(store.subscribe(() => react.update(render())))
  await fillCustom(react, client)
  return { ...f, async create() {
    const submit = button(react, 'create')
    assert.equal(submit.props.disabled, false)
    react.fire(submit, 'onClick')
    await react.settle()
  } }
}

for (const reuse of [true, false]) test('重建自定义线路前核对删除后保留的共用密钥，选择' + (reuse ? '使用已有密钥' : '另存新密钥'), async t => {
  const { calls, host, react, create } = await rebuildCustom(t, true)
  host.describe = ref => ({ configured: ['FOO_API_KEY', 'FOO_2_API_KEY'].includes(ref), source: 'file', writable: true })
  await typeKey(react, 'draft')
  await create()
  assert.deepEqual(calls, [])
  assert.deepEqual(host.providers, {})
  assert.equal(keyInputs(react)[0].props.value, 'draft')
  assert.deepEqual(radios(react).map(n => n.props['aria-checked']), ['false', 'false'])
  assert.equal(button(react, 'create').props.disabled, true)
  await choose(react, 'share')
  if (!reuse) {
    await choose(react, 'separate')
    assert.equal(keyInputs(react)[0].props.value, 'draft')
  }
  await create()
  assert.equal(host.providers.foo.baseURL, 'https://foo.example/v1')
  assert.equal(host.providers.foo.apiKeyEnv, reuse ? 'FOO_API_KEY' : 'FOO_3_API_KEY')
  assert.deepEqual(calls, [['write', 9], ...reuse ? [] : [['set', 'FOO_3_API_KEY']]])
})

test('环境变量占用凭据名时须明确选择已有密钥，更改地址或密钥后需要重新选择', async t => {
  const { calls, host, react, create } = await rebuildCustom(t)
  host.describe = ref => ({ configured: ref === 'FOO_API_KEY', source: 'env' })
  await create()
  assert.deepEqual(calls, [])
  await choose(react, 'share')
  react.fire(react.one(n => n.props.id === 'dms-custom-url'), 'onChange', { target: { value: 'https://other.example' } })
  await react.settle()
  assert.equal(button(react, 'create').props.disabled, true)
  await choose(react, 'share')
  host.changed('FOO_API_KEY')
  await create()
  assert.deepEqual(calls, [])
  assert.equal(button(react, 'create').props.disabled, true)
  await choose(react, 'share')
  await create()
  assert.deepEqual(calls, [['write', 8]])
  assert.equal(host.providers.foo.apiKeyEnv, 'FOO_API_KEY')
})

test('重建自定义线路时无法核对凭据名则保留草稿，确认空闲后正常保存', async t => {
  const { calls, host, react, create } = await rebuildCustom(t)
  const describe = host.describe
  host.describe = () => undefined
  await typeKey(react, 'draft')
  await create()
  assert.deepEqual(calls, [])
  assert.equal(keyInputs(react)[0].props.value, 'draft')
  assert.match(alerts(react).join(' '), /keyProbeFailed/)
  host.describe = describe
  await create()
  assert.deepEqual(calls, [['write', 8], ['set', 'FOO_API_KEY']])
  assert.equal(host.providers.foo.apiKeyEnv, 'FOO_API_KEY')
})

test('自定义线路无需密钥且凭据名空闲时仍可直接创建', async t => {
  const { calls, host, create } = await rebuildCustom(t)
  await create()
  assert.deepEqual(calls, [['write', 8]])
  assert.equal(host.providers.foo.baseURL, 'https://foo.example/v1')
  assert.ok(!Object.hasOwn(host.providers.foo, 'apiKeyEnv'))
})

for (const phase of ['等锁时', '写入后', '复核时']) test('自定义线路' + phase + '凭据名被占用，不保留配置并允许另存草稿', async t => {
  const { calls, host, react, client, create } = await rebuildCustom(t)
  const occupy = () => { host.describe = ref => ({ configured: ref === 'FOO_API_KEY', source: 'file' }) }
  if (phase === '等锁时') client.set('withCredentialLock', (ref, write) => { occupy(); return write() })
  else if (phase === '写入后') host.afterWrite = occupy
  else host.refresh = occupy
  await typeKey(react, 'draft')
  await create()
  assert.deepEqual(host.providers, {})
  assert.deepEqual(calls, phase === '等锁时' ? [] : [['write', 8], ['write', 9]])
  await choose(react, 'separate')
  assert.equal(keyInputs(react)[0].props.value, 'draft')
  await create()
  assert.equal(host.providers.foo.apiKeyEnv, 'FOO_2_API_KEY')
  assert.deepEqual(calls.at(-1), ['set', 'FOO_2_API_KEY'])
})

for (const custom of [false, true]) test('添加提供商时保留其他窗口刚存入的同名密钥 ' + (custom ? '自定义' : '目录'), async t => {
  const { react, client, app, calls, host, store } = await modelsFixture(t, { foo: profileOf('FOO_API_KEY') })
  react.unmount()
  host.providers = {}
  const snapshot = { ...store.getSnapshot(), rows: custom ? [] : [row('foo', { configured: false, env: ['FOO_API_KEY'] })] }
  const entry = { family: { id: 'foo', name: 'Foo' }, variants: [{ route: 'foo', added: false }] }
  const render = () => react.React.createElement(client.get(custom ? 'CustomStep' : 'FillStep'), { app, snapshot, entry, initialName: 'Foo', go() {} })
  react.mount(render())
  await react.settle()
  if (custom) await fillCustom(react, client)
  await typeKey(react, 'draft')
  host.changed('FOO_API_KEY')
  react.fire(button(react, custom ? 'create' : 'addAction'), 'onClick')
  await react.settle()
  assert.equal(calls.some(([op]) => op === 'set'), false)
  assert.ok(alerts(react).length)
  assert.equal(keyInputs(react)[0].props.value, 'draft')
})

test('两个窗口先后保存相同打码预览的密钥，旧清除草稿不能删除新值', async t => {
  const ref = 'FOO_API_KEY'
  const provider = { foo: profileOf(ref) }
  const older = await modelsFixture(t, provider)
  const newer = await modelsFixture(t, provider)
  const writes = []
  newer.app.ctx.remote.credentials.set = name => {
    writes.push(['set', name])
    older.host.changed(name)
    return { ok: true }
  }
  older.react.fire(older.react.one(n => n.type === 'button' && textOf(n) === 'keyClear'), 'onClick')
  await older.react.settle()
  await typeKey(newer.react, 'new-value')
  newer.react.fire(button(newer.react, 'save'), 'onClick')
  await newer.react.settle()
  older.react.fire(button(older.react, 'save'), 'onClick')
  await older.react.settle()
  assert.deepEqual(writes, [['set', ref]])
  assert.deepEqual(older.calls, [])
  assert.match(alerts(older.react).join(' '), /keyChanged/)
})

test('读取停用清单失败期间输入的密钥，重试后只在原密钥未变时写入', async t => {
  for (const changed of [false, true]) {
    const ref = 'FOO_API_KEY'
    const { react, host, calls, update } = await modelsFixture(t, { foo: profileOf(ref) }, { failedRead: true })
    await typeKey(react, 'draft')
    assert.equal(button(react, 'save').props.disabled, true)
    host.failedRead = false
    if (changed) host.changed(ref)
    await update()
    react.fire(button(react, 'save'), 'onClick')
    await react.settle()
    assert.deepEqual(calls, changed ? [] : [['set', ref]])
    if (changed) assert.match(alerts(react).join(' '), /keyChanged/)
    react.unmount()
  }
})

test('设置写入后重读停用清单失败，重试成功可以继续清除，无需重复写设置', async t => {
  const { react, host, calls, update } = await modelsFixture(t, { foo: profileOf('FOO_API_KEY') })
  react.fire(react.one(n => n.type === 'button' && textOf(n) === 'keyClear'), 'onClick')
  react.fire(react.one(n => n.props.className === 'dms-disc'), 'onClick')
  await react.settle()
  react.fire(react.one(n => n.props.id === 'dms-url-foo'), 'onChange', { target: { value: 'https://updated.example/v1' } })
  await react.settle()
  host.afterWrite = () => { host.failedRead = true }
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  await update()
  assert.deepEqual(calls, [['write', 7]])
  host.failedRead = false
  await update()
  assert.equal(button(react, 'save').props.disabled, false)
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.deepEqual(calls, [['write', 7], ['unset', 'FOO_API_KEY']])
})
