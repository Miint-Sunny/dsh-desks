/** 额度查询与对话使用相同的线路和凭据。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readEntryConfig, resolveQuotaCredential } from '../lib/quota.js'

/** 假的 credentials 服务：记录按表答，resolve 按表答并记调用。 */
function makeCredentials({ records = {}, values = {}, failRead = false } = {}) {
  const resolved = []
  return {
    resolved,
    async readRecord(key) {
      if (failRead) throw new Error('nope')
      return records[key]
    },
    async resolve(ref) {
      resolved.push(ref)
      const value = values[ref]
      return value === undefined ? undefined : { value, source: 'env' }
    },
  }
}

test('credentials: 未点名时读取本线路的 API 密钥记录', async () => {
  const credentials = makeCredentials({ records: { 'llm-pi-ai/opencode-go': { kind: 'api-key', key: 'sk-record' } }, values: { OPENCODE_API_KEY: 'sk-env' } })
  assert.equal(await resolveQuotaCredential(credentials, 'opencode-go', () => undefined), 'sk-record')
  assert.deepEqual(credentials.resolved, [])
})

test('显式引用优先，缺失时不取旧记录或原生凭据', async () => {
  for (const value of ['new', undefined]) {
    const credentials = makeCredentials({
      records: { 'llm-pi-ai/opencode-go': { kind: 'api-key', key: 'old' } },
      values: { MY_OC_REF: value, OPENCODE_API_KEY: 'ambient' },
    })
    const config = () => ({ providers: { 'opencode-go': { apiKeyEnv: 'MY_OC_REF' } } })
    assert.equal(await resolveQuotaCredential(credentials, 'opencode-go', config), value)
    assert.deepEqual(credentials.resolved, ['MY_OC_REF'])
  }
})

test('已有授权记录、不可用记录或读失败时不试环境凭据', async () => {
  for (const record of [{ kind: 'grant', payload: {} }, { kind: 'api-key', key: '' }, undefined]) {
    const credentials = makeCredentials({
      records: { 'llm-pi-ai/zai-coding-cn': record }, failRead: record === undefined,
      values: { ZAI_CODING_CN_API_KEY: 'ambient' },
    })
    assert.equal(await resolveQuotaCredential(credentials, 'zai-coding-cn', () => undefined), undefined)
    assert.deepEqual(credentials.resolved, [])
  }
})

test('仅内置线路可以用本站原生引用，OpenCode Go 不猜派生名，MiniMax 不跨站', async () => {
  const credentials = makeCredentials({ values: {
    OPENCODE_API_KEY: 'native', OPENCODE_GO_API_KEY: 'derived', MY_PLAN_API_KEY: 'unused', MINIMAX_API_KEY: 'intl',
  } })
  for (const [provider, expected] of [['opencode-go', 'native'], ['minimax-cn', undefined], ['my-plan', undefined]]) {
    assert.equal(await resolveQuotaCredential(credentials, provider, () => undefined), expected)
  }
  assert.deepEqual(credentials.resolved, ['OPENCODE_API_KEY', 'MINIMAX_CN_API_KEY'])
})

test('DeepSeek 只读官方线路点名的引用或其默认值，不读 pi-ai 同名记录', async () => {
  for (const ref of [undefined, 'MY_DS_REF', 'MISSING']) {
    const credentials = makeCredentials({
      records: { 'llm-pi-ai/deepseek-official': { kind: 'api-key', key: 'old' } },
      values: { MY_DS_REF: 'new', DEEPSEEK_API_KEY: 'official', DEEPSEEK_OFFICIAL_API_KEY: 'unrelated' },
    })
    const config = ns => ns === 'llm-deepseek' ? { apiKeyEnv: ref } : {}
    assert.equal(await resolveQuotaCredential(credentials, 'deepseek-official', config),
      ref === undefined ? 'official' : ref === 'MY_DS_REF' ? 'new' : undefined)
    assert.deepEqual(credentials.resolved, [ref ?? 'DEEPSEEK_API_KEY'])
  }
})

test('credentials: readRecord 抛错、resolve 抛错都按没有处理', async () => {
  const credentials = {
    async readRecord() { throw new Error('boom') },
    async resolve() { throw new Error('boom') },
  }
  assert.equal(await resolveQuotaCredential(credentials, 'opencode-go', () => undefined), undefined)
})

test('readEntryConfig: settings 服务、loader、configEditor 三层，观测值解包', async () => {
  // settings.get 优先
  const settingsService = { get: ns => ns === 'llm-pi-ai' ? { providers: { 'opencode-go': { get: () => ({ apiKeyEnv: 'A' }) } } } : undefined }
  const settingsCtx = { get: name => name === 'settings' ? settingsService : undefined }
  assert.deepEqual(readEntryConfig(settingsCtx, 'llm-pi-ai'), { providers: { 'opencode-go': { apiKeyEnv: 'A' } } })
  // settings 没有 get 时用 describe，只读剥掉 secret 字段后的配置；apiKeyEnv 是引用名，不会被剥掉
  const describeCalls = []
  const describeService = { describe: options => { describeCalls.push(options); return [{ ns: 'llm-pi-ai', value: { providers: 1 } }, { ns: 'other' }] } }
  const describeCtx = { get: name => name === 'settings' ? describeService : undefined }
  assert.deepEqual(readEntryConfig(describeCtx, 'llm-pi-ai'), { providers: 1 })
  assert.deepEqual(describeCalls, [{ redactSecrets: true }])
  // llm 是另一个服务。
  const aliasService = { describe: () => [{ ns: 'llm', value: { providers: 2 } }] }
  const aliasCtx = { get: name => name === 'settings' ? aliasService : undefined }
  assert.equal(readEntryConfig(aliasCtx, 'llm-pi-ai'), undefined)
  // settings 不在：loader 的 entry 配置
  const loaderCtx = {
    get: () => undefined,
    [Symbol.for('cordis.root')]: { loader: { entries: () => [
      { options: { id: 'llm-deepseek', name: '@deepseek-ai/dsh-llm-deepseek' }, fiber: { config: { apiKeyEnv: 'B' } } },
    ] } },
  }
  assert.deepEqual(readEntryConfig(loaderCtx, 'llm-deepseek'), { apiKeyEnv: 'B' })
  // loader 也没有：configEditor 的合并视图
  const editor = { configuration: () => [{ entry: { options: { id: 'llm-deepseek' } }, inherited: { baseURL: 'x' }, override: { apiKeyEnv: 'C' } }] }
  const editorCtx = { get: name => name === 'configEditor' ? editor : undefined, [Symbol.for('cordis.root')]: {} }
  assert.deepEqual(readEntryConfig(editorCtx, 'llm-deepseek'), { baseURL: 'x', apiKeyEnv: 'C' })
  // 都没有：undefined
  assert.equal(readEntryConfig({ get: () => undefined }, 'llm-pi-ai'), undefined)
})
