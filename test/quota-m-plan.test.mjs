/**
 * 余额与额度的 MiniMax M Plan。按 llm-pi-ai 配置里的 API 地址认出自定义的提供商（lib/quota-adapters.js 的
 * mPlanAdapters），解析 token_plan/remains（字段照第三方记录），HTTP 200 里的错误码（base_resp.status_code）
 * 按认证失败或返回格式不对报，行加载后每次查询重读配置、按这一家自己的路由 id 解析凭据。DSH 自带的
 * minimax-cn、minimax 两条路由也按路由 id 查；两种都只查订阅 Key（sk-cp- 开头），按量计费的 API 密钥不查、不列；
 * 两种认出同一个路由 id 时只查一次。不出网。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, createQuotaService } from '../lib/quota.js'
import { QUOTA_ADAPTERS, mPlanAdapters } from '../lib/quota-adapters.js'

const adapterById = id => QUOTA_ADAPTERS.find(adapter => adapter.id === id)

const CN_REMAINS = 'https://www.minimax.cn/v1/token_plan/remains'
const INTL_REMAINS = 'https://www.minimax.io/v1/token_plan/remains'
/** 5 小时窗口和每周窗口的结束时间（毫秒，取自第三方记录里的样例）。 */
const END = 1780365600000
const WEEK_END = 1780848000000

/** 一份 token_plan/remains 的回答：general 用给的字段，另带一项 video。 */
function remains(general, extra = {}) {
  return {
    base_resp: { status_code: 0, status_msg: 'success' },
    model_remains: [
      { model_name: 'video', current_interval_remaining_percent: 3, current_weekly_remaining_percent: 4, end_time: END, weekly_end_time: WEEK_END },
      ...general === undefined ? [] : [{ model_name: 'general', ...general }],
    ],
    ...extra,
  }
}

const PERCENT_GENERAL = {
  current_interval_remaining_percent: 72.5, current_interval_total_count: 0, current_interval_usage_count: 0,
  start_time: END - 5 * 3600_000, end_time: END, remains_time: 3600_000,
  current_weekly_remaining_percent: 90, current_weekly_total_count: 0, current_weekly_usage_count: 0,
  weekly_start_time: WEEK_END - 7 * 86400_000, weekly_end_time: WEEK_END, weekly_remains_time: 86400_000,
}

const parseOf = providers => mPlanAdapters(providers)[0].parse

test('M Plan 按 API 地址认：自定义提供商用它自己的路由 id，国内查 minimax.cn、国际查 minimax.io；别的地址不认', () => {
  const adapters = mPlanAdapters({
    'my-plan': { displayName: '我的 M Plan', apiKeyEnv: 'MY_PLAN_KEY', api: 'anthropic-messages', baseURL: 'https://API.minimax.cn/anthropic/' },
    relay: { baseURL: 'https://api.minimax.cn/v1' },
    'old-domain': { baseURL: 'https://api.minimaxi.com/anthropic' },
    'with-query': { baseURL: 'https://api.minimax.io/anthropic?x=1' },
    broken: null,
    'no-url': {},
    'intl-plan': { baseURL: 'https://api.minimax.io/anthropic' },
  })
  assert.deepEqual(adapters.map(adapter => [adapter.id, adapter.name, adapter.kind, adapter.url]), [
    ['my-plan', '我的 M Plan', 'plan', CN_REMAINS],
    ['intl-plan', 'MiniMax M Plan', 'plan', INTL_REMAINS],
  ])
  assert.deepEqual(adapters[0].headers('sk-cp-key'), { authorization: 'Bearer sk-cp-key' })
  assert.deepEqual(mPlanAdapters(undefined), [])
  assert.deepEqual(mPlanAdapters({}), [])
})

test('M Plan 解析：只读 general，出 5 小时和每周两个窗口，用掉的 = 100 − 剩余百分比，重置时间用 end_time、weekly_end_time；video 不读', () => {
  const parse = parseOf({ p: { baseURL: 'https://api.minimax.cn/anthropic' } })
  assert.deepEqual(parse(200, remains(PERCENT_GENERAL)), {
    plan: undefined,
    windows: [
      { key: '5h', percent: 27.5, resetsAt: new Date(END).toISOString() },
      { key: 'week', percent: 10, resetsAt: new Date(WEEK_END).toISOString() },
    ],
  })
  // 套餐名：顶层优先，其次 general 这一项。
  assert.equal(parse(200, remains(PERCENT_GENERAL, { current_subscribe_title: 'Explore', plan_name: 'x' })).plan, 'Explore')
  assert.equal(parse(200, remains({ ...PERCENT_GENERAL, plan_name: 'Build' })).plan, 'Build')
  assert.equal(parse(200, remains(PERCENT_GENERAL, { plan: { name: 'not a string' } })).plan, undefined)
  // 百分比夹进 0–100。
  assert.equal(parse(200, remains({ ...PERCENT_GENERAL, current_interval_remaining_percent: -5 })).windows[0].percent, 100)
})

test('M Plan 解析：没有剩余百分比时按次数算（用掉的 ÷ 总数）；总数为 0（积分制）的窗口不出', () => {
  const parse = parseOf({ p: { baseURL: 'https://api.minimax.io/anthropic' } })
  const counted = remains({
    current_interval_total_count: 600, current_interval_usage_count: 150, end_time: END,
    current_weekly_total_count: 0, current_weekly_usage_count: 0, weekly_end_time: WEEK_END,
  })
  assert.deepEqual(parse(200, counted).windows, [{ key: '5h', percent: 25, resetsAt: new Date(END).toISOString() }])
})

test('M Plan 解析：缺 general、model_remains 不是数组、两个窗口都算不出、HTTP 不是 200 时答 undefined（按返回格式不对报）', () => {
  const parse = parseOf({ p: { baseURL: 'https://api.minimax.cn/anthropic' } })
  assert.equal(parse(200, remains(undefined)), undefined)
  assert.equal(parse(200, { base_resp: { status_code: 0 }, model_remains: 'x' }), undefined)
  assert.equal(parse(200, remains({ current_interval_total_count: 0, current_interval_usage_count: 0 })), undefined)
  assert.equal(parse(200, null), undefined)
  assert.equal(parse(500, remains(PERCENT_GENERAL)), undefined)
})

/** 默认只有一家按地址认出的 M Plan（id my-plan）的查询服务：fetcher 按 behavior 答，日志收在 warnings 里；默认每家的密钥都是订阅 Key。 */
function mPlanService(behavior, { adapters = [], configured, resolveKey } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dwb-quota-mplan-'))
  const calls = []
  const warnings = []
  let t = 5_000_000
  const service = createQuotaService({
    dir,
    adapters,
    configuredAdapters: configured ?? (() => mPlanAdapters({ 'my-plan': { displayName: 'MiniMax M Plan 国内', baseURL: 'https://api.minimax.cn/anthropic' } })),
    fetcher: async (url, init) => { calls.push({ url, init }); return behavior(url) },
    resolveKey: resolveKey ?? (adapter => `sk-cp-secret-${adapter.id}`),
    getConfig: () => ({ timeoutSeconds: 10, cacheSeconds: 300 }),
    now: () => t,
    logger: { warn: message => warnings.push(message), info: () => {} },
  })
  return { dir, calls, warnings, service, advance: ms => { t += ms }, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}
const jsonResponse = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const LOGIN_FAIL = { base_resp: { status_code: 1004, status_msg: "login fail: Please carry the API secret key in the 'Authorization' field of the request header" } }

test('M Plan 的错误码：1004 按认证失败，别的非 0 码按返回格式不对；日志只写路由 id 和错误码，不写密钥；失败时回退上次成功的值', async () => {
  let answer = jsonResponse(200, LOGIN_FAIL)
  const q = mPlanService(() => answer)
  try {
    let response = await q.service.overview()
    assert.deepEqual(response.providers, [{ id: 'my-plan', name: 'MiniMax M Plan 国内', state: 'auth-failed', queriedAt: 5_000_000, stale: false }])
    assert.equal(q.calls[0].url, CN_REMAINS)
    assert.equal(q.calls[0].init.headers.authorization, 'Bearer sk-cp-secret-my-plan')
    assert.deepEqual(q.warnings, ['dsh-workbench/quota: my-plan 答了错误码 1004'])

    answer = jsonResponse(200, { base_resp: { status_code: 2013, status_msg: 'invalid params' } })
    response = await q.service.overview({ refresh: true })
    assert.equal(response.providers[0].state, 'unexpected')

    answer = jsonResponse(200, remains(PERCENT_GENERAL, { current_subscribe_title: 'Explore' }))
    response = await q.service.overview({ refresh: true })
    assert.deepEqual(response.providers[0].windows.map(window => [window.key, window.percent]), [['5h', 27.5], ['week', 10]])
    assert.equal(response.providers[0].plan, 'Explore')

    q.advance(1000)
    answer = jsonResponse(200, LOGIN_FAIL)
    response = await q.service.overview({ refresh: true })
    assert.equal(response.providers[0].state, 'auth-failed')
    assert.equal(response.providers[0].stale, true)
    assert.equal(response.providers[0].windows.length, 2)

    const leaked = [...q.warnings, JSON.stringify(response), readFileSync(join(q.dir, 'quota-state.json'), 'utf8')].filter(text => text.includes('sk-cp-secret'))
    assert.deepEqual(leaked, [])
  } finally { q.cleanup() }
})

test('M Plan 与内置线路同名同站只查一次，同名不同站两边都不查', async () => {
  const configured = () => mPlanAdapters({
    'opencode-go': { baseURL: 'https://api.minimax.io/anthropic' },
    minimax: { displayName: '国际站', baseURL: 'https://api.minimax.io/anthropic' },
    mine: { baseURL: 'https://api.minimax.io/anthropic' },
  })
  const q = mPlanService(url => (url === INTL_REMAINS ? jsonResponse(200, remains(PERCENT_GENERAL)) : jsonResponse(500, {})), { adapters: QUOTA_ADAPTERS, configured })
  try {
    const response = await q.service.overview()
    assert.deepEqual(response.providers.map(provider => [provider.id, provider.name]), [
      ['deepseek-official', 'DeepSeek'], ['zai-coding-cn', 'GLM Coding Plan'],
      ['minimax-cn', 'MiniMax M Plan 国内'], ['minimax', 'MiniMax M Plan 国际'], ['mine', 'MiniMax M Plan'],
    ])
    const sentWith = id => q.calls.filter(call => call.init.headers.authorization === `Bearer sk-cp-secret-${id}`).map(call => call.url)
    assert.deepEqual(sentWith('minimax'), [INTL_REMAINS])
    assert.deepEqual(sentWith('opencode-go'), [])
    assert.deepEqual(sentWith('mine'), [INTL_REMAINS])
    assert.equal(q.calls.length, 5)
    assert.deepEqual(response.providers.filter(provider => provider.state === 'ok').map(provider => provider.id), ['minimax', 'mine'])
  } finally { q.cleanup() }
})

test('自带的两条路由：订阅 Key 才查、才列出；按量计费的 API 密钥不查、不列、不报错；日志、响应、状态文件里都没有密钥', async () => {
  const keys = { 'minimax-cn': 'sk-cp-secret-cn', minimax: 'sk-api-secret-paygo' }
  const q = mPlanService(() => jsonResponse(200, remains(PERCENT_GENERAL)), { adapters: QUOTA_ADAPTERS, configured: () => [], resolveKey: adapter => keys[adapter.id] })
  try {
    let response = await q.service.overview()
    assert.deepEqual(response.providers.map(provider => [provider.id, provider.name, provider.state]), [['minimax-cn', 'MiniMax M Plan 国内', 'ok']])
    assert.deepEqual(q.calls.map(call => [call.url, call.init.headers.authorization]), [[CN_REMAINS, 'Bearer sk-cp-secret-cn']])
    assert.deepEqual(q.warnings, [])
    // 国际站换成订阅 Key：下一次查询就查、就列出。
    keys.minimax = 'sk-cp-secret-intl'
    response = await q.service.overview({ refresh: true })
    assert.deepEqual(response.providers.map(provider => [provider.id, provider.state]), [['minimax-cn', 'ok'], ['minimax', 'ok']])
    assert.deepEqual(q.calls.slice(1).map(call => `${call.url} ${call.init.headers.authorization}`).sort(), [`${CN_REMAINS} Bearer sk-cp-secret-cn`, `${INTL_REMAINS} Bearer sk-cp-secret-intl`])
    const leaked = [...q.warnings, JSON.stringify(response), readFileSync(join(q.dir, 'quota-state.json'), 'utf8')].filter(text => text.includes('secret'))
    assert.deepEqual(leaked, [])
  } finally { q.cleanup() }
})

test('按地址认出的自定义提供商也只查订阅 Key：别的密钥不查、不列、不报错', async () => {
  let key = 'sk-api-secret-paygo'
  const q = mPlanService(() => jsonResponse(200, remains(PERCENT_GENERAL)), { resolveKey: () => key })
  try {
    let response = await q.service.overview()
    assert.deepEqual([response.providers, q.calls, q.warnings], [[], [], []])
    key = 'sk-cp-secret-plan'
    response = await q.service.overview({ refresh: true })
    assert.deepEqual(response.providers.map(provider => [provider.id, provider.state]), [['my-plan', 'ok']])
    assert.deepEqual(q.calls.map(call => [call.url, call.init.headers.authorization]), [[CN_REMAINS, 'Bearer sk-cp-secret-plan']])
  } finally { q.cleanup() }
})

test('DSH 自带的 minimax-cn、minimax 按路由 id 查 M Plan，国内查 minimax.cn、国际查 minimax.io；它们和按地址认出的只在密钥以 sk-cp- 开头时查，第一批三家不看密钥的样子', async () => {
  const cn = adapterById('minimax-cn')
  const intl = adapterById('minimax')
  assert.deepEqual([cn.name, cn.kind, cn.url], ['MiniMax M Plan 国内', 'plan', CN_REMAINS])
  assert.deepEqual([intl.name, intl.kind, intl.url], ['MiniMax M Plan 国际', 'plan', INTL_REMAINS])
  assert.deepEqual(cn.headers('sk-cp-key'), { authorization: 'Bearer sk-cp-key' })
  const configured = () => mPlanAdapters({ mine: { baseURL: 'https://api.minimax.io/anthropic' } })
  const fixed = ['deepseek-official', 'opencode-go', 'zai-coding-cn']
  for (const key of ['sk-cp-abc', 'sk-api-abc', 'eyJhbGciOiJIUzI1NiJ9.e30.x', 'sk-cp']) {
    const q = mPlanService(() => jsonResponse(200, remains(PERCENT_GENERAL)), { adapters: QUOTA_ADAPTERS, configured, resolveKey: () => key })
    try {
      const listed = (await q.service.overview()).providers.map(provider => provider.id)
      assert.deepEqual(listed, key === 'sk-cp-abc' ? [...fixed, 'minimax-cn', 'minimax', 'mine'] : fixed, key)
    } finally { q.cleanup() }
  }
})

/** 假的 quota 行宿主：settings 服务答 llm-pi-ai 的配置，credentials 按表答，inject 直接挂载（照 quota-wiring 的写法）。 */
function hostWith({ config, records = {}, values = {} }) {
  const book = { effects: [], routes: [], records: [], refs: [] }
  const effect = fn => { const dispose = fn(); book.effects.push(dispose); return dispose }
  const settings = { get: ns => ns === 'llm-pi-ai' ? config.current : config.deepseek }
  const launch = { get: name => name === 'DEEPSEEK_BASE_URL' ? config.environment : undefined }
  const scope = {
    get loader() { return config.loader },
    credentials: {
      readRecord: async key => { book.records.push(key); return records[key] },
      resolve: async ref => { book.refs.push(ref); return values[ref] === undefined ? undefined : { value: values[ref], source: 'file' } },
    },
    connection: { fetch: { register: route => { book.routes.push(route); return () => book.routes.splice(book.routes.indexOf(route), 1) } } },
    effect,
    get: name => ({ profileContext: { name: 'lab' }, llm: config.llm, settings: config.settings ?? settings, launchEnvironment: launch, configEditor: config.editor })[name],
    logger: { warn: () => {}, info: () => {} },
  }
  return { ctx: { effect, inject: (_deps, mount) => mount(scope) }, book, dispose: () => { for (const dispose of book.effects.splice(0)) dispose() } }
}

function addressHost(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dwb-quota-address-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const calls = []
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url)
    if (url === adapterById('opencode-go').url) return jsonResponse(200, { usage: { rolling: { percent: 25 } } })
    if (url === adapterById('deepseek-official').url) return jsonResponse(200, { balance_infos: [{ currency: 'CNY', total_balance: '20' }] })
    if (url === adapterById('zai-coding-cn').url) return jsonResponse(200, { success: true, data: { limits: [{ type: 'TOKENS_LIMIT', unit: 3, percentage: 45 }] } })
    return jsonResponse(200, remains(PERCENT_GENERAL))
  })
  const config = { current: { providers: {} }, deepseek: { apiKeyEnv: 'DS' },
    llm: { listConfigurableProviders: () => QUOTA_ADAPTERS.map(({ id: provider }) =>
      provider === 'deepseek-official' ? { provider, settingsNs: 'llm-deepseek', settingsPath: [] }
        : { provider, settingsNs: 'llm-pi-ai', settingsPath: ['providers', provider] }) } }
  const records = { 'llm-pi-ai/opencode-go': { kind: 'api-key', key: 'fake' } }
  const host = hostWith({
    config, records,
    values: { DS: 'fake', ZAI_CODING_CN_API_KEY: 'fake', MINIMAX_CN_API_KEY: 'sk-cp-cn', MINIMAX_API_KEY: 'sk-cp-intl' },
  })
  apply(host.ctx, { dir })
  t.after(host.dispose)
  const overview = async (query = '') => {
    const response = await host.book.routes[0].fetch(new Request('https://dsh/api/dsh-workbench.quota.overview' + query))
    assert.equal(response.status, 200)
    return response.json()
  }
  return { config, records, calls, host, overview, dir }
}

test('五条线路命中额度缓存时共用设置，能读生效配置时不投影整份设置', async t => {
  const { config, calls, overview } = addressHost(t)
  let descriptions = 0
  config.settings = { describe() {
    descriptions++
    return [{ ns: 'llm-pi-ai', value: config.current }, { ns: 'llm-deepseek', value: config.deepseek }]
  } }
  await overview()
  descriptions = calls.length = 0
  assert.equal((await overview()).providers.length, 5)
  t.diagnostic('只有设置服务，命中缓存时总投影次数 ' + descriptions)
  assert.ok(descriptions <= 3)
  config.loader = { entries: () => [
    { options: { id: 'llm-pi-ai' }, fiber: { effectiveConfig: { providers: { get: () => config.current.providers } } } },
    { options: { id: 'llm-deepseek' }, fiber: { effectiveConfig: { apiKeyEnv: { get: () => 'DS' } } } },
  ] }
  descriptions = 0
  assert.equal((await overview()).providers.length, 5)
  assert.equal(descriptions, 0)
  assert.deepEqual(calls, [])
})

test('解析凭据时线路改用另一引用，放弃旧凭据', async t => {
  const { config, records, calls, overview } = addressHost(t)
  Object.defineProperty(records, 'llm-pi-ai/opencode-go', {
    get() {
      config.current.providers['opencode-go'] = { apiKeyEnv: 'OTHER' }
      return { kind: 'api-key', key: 'old' }
    },
  })
  assert.ok(!(await overview()).providers.some(row => row.id === 'opencode-go'))
  assert.ok(!calls.includes(adapterById('opencode-go').url))
})

test('独立行接管后不读字典里的凭据或返回已缓存额度', async t => {
  const { config, host, calls, overview } = addressHost(t)
  const id = 'zai-coding-cn'
  config.current.providers[id] = { apiKeyEnv: 'ZAI_CODING_CN_API_KEY' }
  assert.ok((await overview()).providers.some(entry => entry.id === id))
  const rows = config.llm.listConfigurableProviders()
  Object.assign(rows.find(row => row.provider === id), { settingsNs: 'team-glm', settingsPath: [] })
  config.llm.listConfigurableProviders = () => rows
  host.book.refs.length = calls.length = 0
  for (const q of ['', '?refresh=1']) assert.ok(!(await overview(q)).providers.some(entry => entry.id === id))
  assert.ok(!host.book.refs.includes('ZAI_CODING_CN_API_KEY'))
  assert.ok(!calls.includes(adapterById(id).url))
})

test('DeepSeek 和 GLM 使用官方兼容路径时，仍向原来的余额和额度接口查询', async t => {
  const { config, calls, overview } = addressHost(t)
  config.current.providers['zai-coding-cn'] = { baseURL: 'https://open.bigmodel.cn/api/anthropic' }
  for (const path of ['/anthropic', '/beta']) {
    config.deepseek.baseURL = 'https://api.deepseek.com' + path
    calls.length = 0
    const { providers } = await overview('?refresh=1')
    for (const id of ['deepseek-official', 'zai-coding-cn']) {
      assert.equal(providers.find(p => p.id === id)?.state, 'ok', id + path)
      assert.ok(calls.includes(adapterById(id).url))
    }
  }
})

test('同域非默认端口、HTTP 和路径中带官方域名的中转均不查余额', async t => {
  const { config, calls, overview } = addressHost(t)
  for (const url of ['https://api.deepseek.com:8443/beta', 'http://api.deepseek.com', 'https://relay.example/api.deepseek.com']) {
    config.deepseek.baseURL = url
    calls.length = 0
    const { providers } = await overview('?refresh=1')
    assert.equal(providers.some(p => p.id === 'deepseek-official'), false, url)
    assert.deepEqual(calls, QUOTA_ADAPTERS.filter(a => a.id !== 'deepseek-official').map(a => a.url))
  }
})

test('内置 MiniMax 线路可以换路径，不能互换国内站和国际站的域名', async t => {
  const { config, calls, overview } = addressHost(t)
  const cn = { baseURL: 'https://api.minimax.cn/v1' }
  const intl = { baseURL: 'https://api.minimax.io/v1' }
  config.current.providers = { 'minimax-cn': cn, minimax: intl }
  await overview()
  assert.deepEqual(calls.filter(url => [CN_REMAINS, INTL_REMAINS].includes(url)), [CN_REMAINS, INTL_REMAINS])
  config.current.providers = { 'minimax-cn': intl, minimax: cn }
  calls.length = 0
  const { providers } = await overview('?refresh=1')
  assert.equal(providers.some(p => p.id.startsWith('minimax')), false)
  assert.ok(!calls.includes(CN_REMAINS) && !calls.includes(INTL_REMAINS))
})

test('内置线路只查官方地址，改址后不发请求、不返回旧余额或错误，恢复地址后可再查', async t => {
  const { config, records, calls, host, overview } = addressHost(t)
  const first = await overview()
  assert.deepEqual(first.providers.map(p => p.id), QUOTA_ADAPTERS.map(a => a.id))
  assert.ok(first.spend)

  const relay = 'https://relay.example/v1'
  config.deepseek.baseURL = relay
  config.current.providers = {
    'opencode-go': { baseURL: relay },
    'zai-coding-cn': { baseURL: 'https://open.bigmodel.cn.relay.example/api/coding/paas/v4' },
    'minimax-cn': { baseURL: 'https://api.minimax.io/anthropic' },
    minimax: { baseURL: 'invalid' },
  }
  calls.length = 0
  host.book.records.length = host.book.refs.length = 0
  for (const query of ['', '?refresh=1']) {
    const body = await overview(query)
    assert.deepEqual(body.providers, [])
    assert.equal(body.spend, null)
    assert.deepEqual(calls, [])
  }
  assert.deepEqual(host.book.records, [])
  assert.deepEqual(host.book.refs, [])

  delete config.deepseek.baseURL
  config.environment = { value: relay }
  config.current.providers['opencode-go'].baseURL = 'https://OPENCODE.AI:443/zen/go/v1/'
  assert.deepEqual((await overview('?refresh=1')).providers.map(p => p.id), ['opencode-go'])
  assert.deepEqual(calls, [adapterById('opencode-go').url])

  config.deepseek.baseURL = 'https://api.deepseek.com/'
  config.current.providers = {
    'opencode-go': { baseURL: 'https://opencode.ai/zen/go' },
    'zai-coding-cn': { baseURL: 'https://open.bigmodel.cn/api/coding/paas/v4' },
    'minimax-cn': { baseURL: 'https://api.minimaxi.com/anthropic' },
    minimax: { baseURL: 'https://api.minimax.io/anthropic' },
  }
  calls.length = 0
  await overview('?refresh=1')
  assert.deepEqual(calls, QUOTA_ADAPTERS.map(a => a.url))

  // 等凭据返回时改址，不能用刚读到的密钥查原厂。地址由上层提供，用户只改了凭据名。
  config.deepseek = undefined
  config.current.providers = { 'opencode-go': {}, minimax: { baseURL: relay }, 'minimax-cn': { baseURL: relay }, 'zai-coding-cn': { baseURL: relay } }
  Object.defineProperty(records, 'llm-pi-ai/opencode-go', {
    get() {
      const inherited = { providers: { ...config.current.providers, 'opencode-go': { baseURL: relay } } }
      const override = { providers: { 'opencode-go': { apiKeyEnv: 'RELAY_KEY' } } }
      config.editor = { configuration: () => [{ entry: { options: { id: 'llm-pi-ai' } }, inherited, override }] }
      config.current = undefined
      return { kind: 'api-key', key: 'fake-relay' }
    },
  })
  calls.length = 0
  assert.deepEqual((await overview('?refresh=1')).providers, [])
  assert.deepEqual(calls, [])
})

test('自定义 M Plan 先读点名引用，换站后按新线路读取', async (t0) => {
  const dir = mkdtempSync(join(tmpdir(), 'dwb-quota-mplan-wire-'))
  const fetched = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    fetched.push({ url: String(url), authorization: init.headers.authorization })
    return jsonResponse(200, remains(PERCENT_GENERAL))
  }
  t0.after(() => { globalThis.fetch = realFetch; rmSync(dir, { recursive: true, force: true }) })
  const config = { current: { providers: { 'my-plan': { displayName: 'MiniMax M Plan 国内', apiKeyEnv: 'MY_PLAN_KEY', api: 'anthropic-messages', baseURL: 'https://api.minimax.cn/anthropic' } } } }
  const host = hostWith({ config, values: { MY_PLAN_KEY: 'sk-cp-from-ref' }, records: { 'llm-pi-ai/my-plan': { kind: 'api-key', key: 'sk-cp-old' }, 'llm-pi-ai/intl-plan': { kind: 'api-key', key: 'sk-cp-from-record' } } })
  apply(host.ctx, { dir })
  t0.after(() => host.dispose())
  const overview = async () => (await host.book.routes[0].fetch(new Request('https://dsh/api/dsh-workbench.quota.overview?refresh=1'))).json()

  let body = await overview()
  assert.deepEqual(body.providers.map(provider => [provider.id, provider.name, provider.state]), [['my-plan', 'MiniMax M Plan 国内', 'ok']])
  assert.deepEqual(fetched, [{ url: CN_REMAINS, authorization: 'Bearer sk-cp-from-ref' }])
  assert.ok(!host.book.records.includes('llm-pi-ai/my-plan'))
  assert.ok(host.book.refs.includes('MY_PLAN_KEY'))

  // 配置改了（换成国际站的另一家）：下一次查询就跟着变，不用重开这一行。
  config.current = { providers: { 'intl-plan': { baseURL: 'https://api.minimax.io/anthropic' } } }
  fetched.length = 0
  body = await overview()
  assert.deepEqual(body.providers.map(provider => provider.id), ['intl-plan'])
  assert.deepEqual(fetched, [{ url: INTL_REMAINS, authorization: 'Bearer sk-cp-from-record' }])

  // 没配密钥的不列出、不出网。
  config.current = { providers: { 'keyless-plan': { baseURL: 'https://api.minimax.io/anthropic' } } }
  fetched.length = 0
  body = await overview()
  assert.deepEqual(body.providers, [])
  assert.deepEqual(fetched, [])
})

test('MiniMax 未点名时记录优先于原生引用，按量计费的密钥不查、不列出', async (t0) => {
  const dir = mkdtempSync(join(tmpdir(), 'dwb-quota-mplan-route-'))
  const fetched = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    fetched.push({ url: String(url), authorization: init.headers.authorization })
    return jsonResponse(200, remains(PERCENT_GENERAL))
  }
  t0.after(() => { globalThis.fetch = realFetch; rmSync(dir, { recursive: true, force: true }) })
  // 国内站照模型页添加时写的配置，凭据名下存的是订阅 Key。国际站的派生凭据名下也有一把订阅 Key，
  // 但它的凭据记录（优先）是按量计费的 API 密钥：用的是记录里那把，所以不查、不列出。
  const config = { current: { providers: { 'minimax-cn': { apiKeyEnv: 'MINIMAX_CN_API_KEY' } } } }
  const host = hostWith({ config, values: { MINIMAX_CN_API_KEY: 'sk-cp-route-key', MINIMAX_API_KEY: 'sk-cp-env-intl' }, records: { 'llm-pi-ai/minimax': { kind: 'api-key', key: 'sk-api-paygo-key' } } })
  apply(host.ctx, { dir })
  t0.after(() => host.dispose())
  const response = await host.book.routes[0].fetch(new Request('https://dsh/api/dsh-workbench.quota.overview?refresh=1'))
  const text = await response.text()
  assert.deepEqual(JSON.parse(text).providers.map(provider => [provider.id, provider.name, provider.state]), [['minimax-cn', 'MiniMax M Plan 国内', 'ok']])
  assert.deepEqual(fetched, [{ url: CN_REMAINS, authorization: 'Bearer sk-cp-route-key' }])
  assert.equal(['sk-cp-route-key', 'sk-cp-env-intl', 'sk-api-paygo-key'].some(key => text.includes(key)), false)
})

test('M Plan 用掉 0% 的窗口不给重置时间：接口给的是现在 + 窗口长度的占位值', () => {
  const parse = parseOf({ p: { baseURL: 'https://api.minimax.cn/anthropic' } })
  assert.deepEqual(parse(200, remains({ ...PERCENT_GENERAL, current_interval_remaining_percent: 100 })).windows, [
    { key: '5h', percent: 0, resetsAt: undefined },
    { key: 'week', percent: 10, resetsAt: new Date(WEEK_END).toISOString() },
  ])
})

test('同一自定义线路换站时隔离缓存和在途查询', async t => {
  let site = 'cn'
  const configured = () => mPlanAdapters({ mine: { baseURL: 'https://api.minimax.' + site + '/anthropic' } })
  const reply = url => jsonResponse(200, remains({ ...PERCENT_GENERAL, current_interval_remaining_percent: url === CN_REMAINS ? 90 : 30 }))
  const gate = Promise.withResolvers()
  let hold = false
  const q = mPlanService(url => hold && url === CN_REMAINS ? gate.promise : reply(url), { configured })
  t.after(q.cleanup)
  const percent = async result => (await result).providers[0].windows[0].percent
  assert.equal(await percent(q.service.overview()), 10)
  site = 'io'
  assert.equal(await percent(q.service.overview()), 70)
  site = 'cn'
  hold = true
  const pending = q.service.overview({ refresh: true })
  await new Promise(resolve => setImmediate(resolve))
  site = 'io'
  const current = q.service.overview({ refresh: true })
  gate.resolve(reply(CN_REMAINS))
  assert.equal(await percent(current), 70)
  assert.equal(await percent(pending), 10)
  assert.equal(await percent(q.service.overview()), 70)
})

test('停用 GLM 后即使已有密钥和缓存也不解析、不查询、不计异常，两边都有以生效配置为准', async t => {
  const { config, host, overview, calls, dir } = addressHost(t)
  const id = 'zai-coding-cn'
  const url = adapterById(id).url
  assert.ok((await overview()).providers.some(p => p.id === id))
  mkdirSync(join(dir, 'disabled-providers'))
  const data = JSON.stringify({ version: 1, providers: { [id]: { routes: { [id]: {} }, positions: { [id]: 0 } } } })
  writeFileSync(join(dir, 'disabled-providers', 'other.json'), data)
  assert.ok((await overview('?refresh=1')).providers.some(p => p.id === id))
  writeFileSync(join(dir, 'disabled-providers', 'lab.json'), data)
  calls.length = host.book.records.length = host.book.refs.length = 0
  for (const query of ['', '?refresh=1']) assert.ok(!(await overview(query)).providers.some(p => p.id === id))
  assert.ok(!calls.includes(url))
  assert.ok(!host.book.records.includes('llm-pi-ai/' + id))
  assert.ok(!host.book.refs.includes('ZAI_CODING_CN_API_KEY'))
  config.current.providers[id] = {}
  assert.ok((await overview('?refresh=1')).providers.some(p => p.id === id))
  assert.ok(calls.includes(url))
})
