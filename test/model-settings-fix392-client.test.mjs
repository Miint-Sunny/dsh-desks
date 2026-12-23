/** fix#392：点「清除」后不用先保存，直接就能粘贴新密钥；只有清除已经执行过才禁用输入框。
 * 在替身 React 里跑构建好的 lib/client.js，DSH 的接口全是假的，密钥是编的。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadClient, textOf } from './react-harness.mjs'
import { MODEL_SETTINGS_EN as en, MODEL_SETTINGS_ZH as zh } from '../src/client/model-settings/copy.js'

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
  validate: () => undefined,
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

function open(t0, props, ops = {}) {
  const client = loadClient(CLIENT)
  const calls = []
  const app = {
    t, schema, ctx: { locale: { getSnapshot: () => ({ active: 'zh' }) } },
    ops: {
      async writeSettings(ns, written) {
        calls.push(['write', written.map(op => `${op.op} ${op.path.join('.')}`)])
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
      async removeCredential(ref) { calls.push(['remove', ref]); return ops.remove?.() },
      async describeCredentials(refs) { return { ok: true, value: Object.fromEntries(refs.map(ref => [ref, { configured: false }])) } },
      async discoverModels() { return { kind: 'refused', message: 'offline' } },
      async discoverLive() { return { ok: true, models: [], url: 'https://generativelanguage.googleapis.com/v1beta/models', at: 0, acceptsUnlisted: true } },
      async setDefaultModel() { return { ok: true } },
      async check() { return { ok: true, model: 'gemini-a', ms: 10 } },
    },
    store: { async load() { calls.push(['load']) }, setCheck() {}, getSnapshot: () => props.snapshot },
  }
  const react = client.react
  react.mount(react.React.createElement(client.get('ProviderDetail'), { app, go() {}, back() {}, ...props }))
  t0.after(() => react.unmount())
  return { client, react, calls }
}
const detail = (t0, row, ops) => {
  const snapshot = snapshotOf([row], { google: { apiKeyEnv: row.apiKeyEnv } })
  return open(t0, { snapshot, row, namespace: snapshot.namespaces.get('llm-pi-ai') }, ops)
}

const keyInput = react => react.one(node => node.type === 'input' && node.props.className === 'dms-keyinput', '密钥输入')
const buttons = (react, label) => react.all(node => node.type === 'button' && textOf(node) === label)
const button = (react, label) => react.one(node => node.type === 'ui.Button' && textOf(node) === label, `「${label}」按钮`)
const hasText = (react, text) => react.all(node => textOf(node) === text).length > 0
const typeKey = async (react, value) => {
  react.fire(keyInput(react), 'onChange', { target: { value } })
  await react.settle()
}
const clearKey = async (react) => {
  react.fire(buttons(react, 'keyClear')[0], 'onClick')
  await react.settle()
}

test('点「清除」：输入框不禁用、焦点落进输入框，可以直接粘贴新密钥；保存走替换那条路', async (t0) => {
  const { react, calls } = detail(t0, googleRow())
  await react.settle()
  assert.equal(keyInput(react).props.placeholder, 'AIzaS••••••••k9Qw')
  await clearKey(react)
  assert.equal(keyInput(react).props.disabled, false, '清除后输入框还能输入')
  assert.equal(react.focused, keyInput(react), '焦点落进输入框')
  assert.equal(keyInput(react).props.placeholder, 'keyRemovedPlaceholder')
  assert.ok(hasText(react, 'keyRemovePending'))
  assert.equal(buttons(react, 'keyUndo').length, 1)

  await typeKey(react, 'AIza-new-key')
  assert.equal(keyInput(react).props.disabled, false)
  assert.equal(keyInput(react).props.value, 'AIza-new-key')
  assert.ok(hasText(react, 'keyReplacePending'), '说明变成保存后替换')
  assert.equal(buttons(react, 'keyUndo').length, 0, '已经不是清除草稿')
  calls.length = 0
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.deepEqual(calls.filter(call => call[0] !== 'load'), [['store', 'GOOGLE_API_KEY']], '只存新密钥，不清除')
})

test('在框里按 Backspace 或 Delete 清除：焦点留在输入框，输入框不禁用', async (t0) => {
  for (const key of ['Backspace', 'Delete']) {
    const { react } = detail(t0, googleRow())
    await react.settle()
    react.fire(keyInput(react), 'onKeyDown', { key })
    await react.settle()
    assert.equal(keyInput(react).props.disabled, false, `${key} 之后还能输入`)
    assert.equal(react.focused, keyInput(react), `${key} 之后焦点在输入框`)
    assert.equal(buttons(react, 'keyUndo').length, 1)
    react.unmount()
  }
})

test('清除后输入新密钥又删空：回到「保存后清除」，不回到已保存；保存走清除那条路', async (t0) => {
  const { react, calls } = detail(t0, googleRow())
  await react.settle()
  await clearKey(react)
  await typeKey(react, 'AIza-new-key')
  await typeKey(react, '')
  assert.equal(keyInput(react).props.value, '')
  assert.equal(keyInput(react).props.placeholder, 'keyRemovedPlaceholder')
  assert.ok(hasText(react, 'keyRemovePending'))
  assert.equal(buttons(react, 'keyUndo').length, 1, '还是清除草稿')
  assert.equal(buttons(react, 'keyClear').length, 0, '不回到已保存状态')
  calls.length = 0
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.deepEqual(calls.filter(call => call[0] !== 'load'), [['write', ['unset providers.google.apiKeyEnv']], ['remove', 'GOOGLE_API_KEY']])
})

test('点「撤销」：回到已保存状态', async (t0) => {
  const { react } = detail(t0, googleRow())
  await react.settle()
  await clearKey(react)
  react.fire(buttons(react, 'keyUndo')[0], 'onClick')
  await react.settle()
  assert.equal(keyInput(react).props.placeholder, 'AIzaS••••••••k9Qw')
  assert.equal(keyInput(react).props.disabled, false)
  assert.equal(buttons(react, 'keyClear').length, 1, '清除按钮回来了')
  assert.equal(buttons(react, 'keyUndo').length, 0)
  assert.equal(hasText(react, 'keyRemovePending'), false)
  // 撤销之后输入又删空：回到没动过，不是清除。
  await typeKey(react, 'AIza-new-key')
  await typeKey(react, '')
  assert.equal(keyInput(react).props.placeholder, 'AIzaS••••••••k9Qw')
  assert.equal(buttons(react, 'keyClear').length, 1)
})

test('清除已经执行过（committed）：输入框禁用，也没有「撤销」', async (t0) => {
  const { react, calls } = detail(t0, googleRow(), { remove: () => 'keychain locked' })
  await react.settle()
  await clearKey(react)
  calls.length = 0
  react.fire(button(react, 'save'), 'onClick')
  await react.settle()
  assert.deepEqual(calls.filter(call => call[0] !== 'load'), [['write', ['unset providers.google.apiKeyEnv']], ['remove', 'GOOGLE_API_KEY']])
  assert.equal(keyInput(react).props.disabled, true, '清除已经执行过才禁用')
  assert.equal(buttons(react, 'keyUndo').length, 0)
  assert.ok(react.all(node => node.props.role === 'alert').some(node => textOf(node).includes('keyRemoveApplied')))
})

test('清除后的占位文字写明可以直接粘贴，中英文都改', () => {
  assert.match(zh.keyRemovedPlaceholder, /粘贴/)
  assert.match(zh.keyRemovedPlaceholder, /留空/)
  assert.match(zh.keyRemovedPlaceholder, /保存后清除/)
  assert.match(en.keyRemovedPlaceholder, /paste/i)
  assert.match(en.keyRemovedPlaceholder, /blank/i)
})
