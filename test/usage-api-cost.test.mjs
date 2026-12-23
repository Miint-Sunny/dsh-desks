import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildPacks } from '../scripts/build-packs.mjs'
import { parseUsageConfig, priceRows } from '../lib/usage-config.js'
import { equivalentApiCost } from '../lib/usage-api-cost.js'

const approx = (actual, expected, msg) => assert.ok(Math.abs(actual - expected) < 1e-9, `${msg ?? ''}: ${actual} !== ${expected}`)

test('DeepSeek 统一走配置里的人民币官方价（分高峰、闲时与法定节假日），与用量页 priceRows 算出的结果一致', () => {
  const peakMon = Date.parse('2026-12-07T02:00:00Z')    // 北京时间周一 10:00，高峰
  const offMon = Date.parse('2026-12-07T14:00:00Z')     // 北京时间周一 22:00，闲时
  const holiday10 = Date.parse('2026-10-01T02:00:00Z')  // 国庆节 10:00，法定假日全天闲时

  const rows = [
    // deepseek-v4.1-flash 高峰 [2, 0.04, 8] -> 0.1*2 + 0.5*0.04 + 0.02*8 = 0.2 + 0.02 + 0.16 = 0.38 CNY
    { t: peakMon, p: 'deepseek', m: 'deepseek-v4.1-flash', input: 100_000, rd: 500_000, wr: 0, out: 20_000 },
    // deepseek-v4.1-flash 闲时 [1, 0.02, 4] -> 0.19 CNY
    { t: offMon, p: 'deepseek', m: 'deepseek-v4.1-flash', input: 100_000, rd: 500_000, wr: 0, out: 20_000 },
    // deepseek-v4.1-flash 法定节假日 10:00 -> 按闲时 0.19 CNY
    { t: holiday10, p: 'opencode-go', m: 'deepseek-v4.1-flash', input: 100_000, rd: 500_000, wr: 0, out: 20_000 },
    // deepseek-v4-pro 高峰 [9, 0.3, 27] -> 0.1*9 + 0.2*0.3 + 0.05*27 = 0.9 + 0.06 + 1.35 = 2.31 CNY
    { t: peakMon, p: 'deepseek', m: 'deepseek-v4-pro', input: 100_000, rd: 200_000, wr: 0, out: 50_000 },
    // deepseek-v4-pro 闲时 [4.5, 0.15, 13.5] -> 1.155 CNY
    { t: offMon, p: 'deepseek', m: 'deepseek-v4-pro', input: 100_000, rd: 200_000, wr: 0, out: 50_000 },
    // 中转站变体同样先命中配置里的 deepseek.*flash 正则，按人民币计价
    { t: peakMon, p: 'allmodelsio', m: 'deepseek/deepseek-v4.1-flash-abliterated:nitro', input: 100_000, rd: 0, wr: 0, out: 100_000 },
  ]

  const result = equivalentApiCost(rows)
  assert.deepEqual(Object.keys(result.totals), ['CNY'], 'DeepSeek 统一计入 CNY，不进 USD')
  const expectedFlash = 0.38 + 0.19 + 0.19
  const expectedPro = 2.31 + 1.155
  const expectedVariant = 0.1 * 2 + 0.1 * 8 // 1.0 CNY
  approx(result.totals.CNY, expectedFlash + expectedPro + expectedVariant, 'DeepSeek CNY 合计')

  const flash = result.models.find(item => item.model === 'deepseek-v4.1-flash')
  assert.equal(flash.cur, 'CNY')
  assert.equal(flash.requests, 3)
  approx(flash.cost, expectedFlash)
  const pro = result.models.find(item => item.model === 'deepseek-v4-pro')
  assert.equal(pro.cur, 'CNY')
  approx(pro.cost, expectedPro)

  // 与用量页 priceRows 在默认配置下逐项总价完全一致。
  const usagePriced = priceRows(rows, parseUsageConfig({ timeZone: 'Asia/Shanghai' }))
  approx(result.totals.CNY, usagePriced.rows.reduce((sum, r) => sum + r.c, 0), '与 priceRows 一致')

  // 无时间戳的 DeepSeek 行安全按闲时计价，不抛错。
  const noTime = equivalentApiCost([{ m: 'deepseek-v4.1-flash', input: 1_000_000, rd: 0, wr: 0, out: 1_000_000 }])
  approx(noTime.totals.CNY, 5)
})

test('选价顺序同用量页 priceFor：先配置的 prices（支持 extraHolidays 与自定义覆盖），再官方价目表', () => {
  const peakMon = Date.parse('2026-12-07T02:00:00Z') // 周一 10:00 北京时间

  // 1) extraHolidays 把普通工作日改成全天闲时。
  const cfgHoliday = parseUsageConfig({ peak: { timeZone: 'Asia/Shanghai', weekdays: [1, 2, 3, 4, 5], hours: [[9, 12], [14, 18]], extraHolidays: ['2026-12-07'] } })
  const byConfig = equivalentApiCost(
    [{ t: peakMon, m: 'deepseek-v4.1-flash', input: 1_000_000, rd: 0, wr: 0, out: 1_000_000 }],
    { config: cfgHoliday },
  )
  approx(byConfig.totals.CNY, 5, 'extraHolidays 生效，按闲时 1+4=5 元')

  // 2) 自定义 prices 优先于官方价目表。
  const custom = equivalentApiCost(
    [{ t: peakMon, m: 'claude-opus-5-5', input: 1_000_000, rd: 0, wr: 0, out: 1_000_000 }],
    { prices: [{ pattern: '^claude-opus-5-5$', cur: 'CNY', off: [10, 1, 50] }] },
  )
  assert.deepEqual(Object.keys(custom.totals), ['CNY'])
  approx(custom.totals.CNY, 60)

  // 3) 清空用户规则后，仍按默认 DeepSeek 人民币峰谷规则计价。
  const officialOnly = equivalentApiCost(
    [{ t: peakMon, m: 'deepseek-v4.1-flash', input: 1_000_000, rd: 0, wr: 0, out: 1_000_000 }],
    { prices: [] },
  )
  assert.deepEqual(Object.keys(officialOnly.totals), ['CNY'])
  approx(officialOnly.totals.CNY, 10)
})

test('列出等价 API 费用：分币种合计不换汇，长上下文档位、缓存写入、Kimi 人民币与厂商前缀准确计算，不改原数组', () => {
  const rows = [
    // USD: claude-opus-5-5 ([4, 0.2, 20, 5]) -> in: 0.1*4 + 0.05*5 = 0.65, rd: 0.2*0.2 = 0.04, out: 0.02*20 = 0.4 => 1.09 USD
    { t: 1000, p: 'anthropic', m: 'claude-opus-5-5', input: 100_000, rd: 200_000, wr: 50_000, out: 20_000 },
    // USD: muse-ember-1.0 prompt=200000（正好在起点，按基础档 [0.1, 0.004, 0.5]）-> 0.07 USD
    { t: 2000, p: 'meta', m: 'muse-ember-1.0', input: 200_000, rd: 0, wr: 0, out: 100_000, prompt: 200_000 },
    // USD: muse-ember-1.0 prompt=200001（超过起点，整次按 >200K 档 [0.3, 0.012, 1.5]）-> 0.21 USD
    { t: 3000, p: 'meta', m: 'muse-ember-1.0', input: 200_000, rd: 0, wr: 0, out: 100_000, prompt: 200_001 },
    // USD: muse-ember-1.0 缺 prompt，由 input + rd + wr = 210_000 推导（>200K 档）-> 0.19572 USD
    { t: 4000, p: 'meta', m: 'muse-ember-1.0', input: 150_000, rd: 60_000, wr: 0, out: 100_000 },
    // CNY: qwen/qwen3.8-27b-abliterated:nitro ([3, 0.6, 12, 3.75]) -> 10.05 CNY
    { t: 5000, p: 'allmodelsio', m: 'qwen/qwen3.8-27b-abliterated:nitro', input: 1_000_000, rd: 500_000, wr: 200_000, out: 500_000 },
    // CNY: k3.1-pro ([13, 1.3, 68, 13]) -> 13 + 0.5*13 + 1.3 + 0.5*68 = 54.8 CNY
    { t: 6000, p: 'kimi-coding', m: 'k3.1-pro', input: 1_000_000, rd: 1_000_000, wr: 500_000, out: 500_000 },
  ]
  const snapshot = JSON.stringify(rows)
  const result = equivalentApiCost(rows)

  assert.equal(JSON.stringify(rows), snapshot, '纯函数不得修改输入数组')
  assert.deepEqual(Object.keys(result.totals), ['CNY', 'USD'], '分币种单独合计，不换汇')
  approx(result.totals.CNY, 10.05 + 54.8, 'CNY total')
  approx(result.totals.USD, 1.09 + 0.07 + 0.21 + 0.19572, 'USD total')
  assert.equal(result.requests, 6)
  assert.equal(result.pricedRequests, 6)
  assert.equal(result.unpricedRequests, 0)
  assert.deepEqual(result.unpriced, [])
  assert.deepEqual(result.unpricedModels, [])
  assert.deepEqual(result.freePeriodModels, [])

  const qwen = result.models.find(item => item.model === 'qwen/qwen3.8-27b-abliterated:nitro')
  assert.equal(qwen.cur, 'CNY')
  approx(qwen.costIn, 3.75)
  approx(qwen.costRd, 0.3)
  approx(qwen.costOut, 6)
  approx(qwen.cost, 10.05)
  assert.deepEqual(qwen.tokens, { input: 1_000_000, rd: 500_000, wr: 200_000, out: 500_000, total: 2_200_000 })
  assert.equal(qwen.from, 'alibaba-cn')
  assert.equal(qwen.source, 'https://help.aliyun.com/zh/model-studio/model-pricing')

  const ember = result.models.find(item => item.model === 'muse-ember-1.0')
  assert.equal(ember.requests, 3)
  approx(ember.cost, 0.07 + 0.21 + 0.19572)
  assert.equal(result.models[0].model, 'k3.1-pro', '默认按费用降序排列')
})

test('缓存写入无单独标价时回退输入价；免费期模型按正式版标价计费并标出免费期截止日；未计价模型单独列出', () => {
  const rows = [
    { t: 1000, p: 'opencode', m: 'muse-ember-1.1-free', input: 500_000, rd: 1_000_000, wr: 500_000, out: 1_000_000 },
    { t: 2000, p: 'opencode-go', m: 'subq-savant-1.4-free', input: 1_000_000, rd: 0, wr: 0, out: 1_000_000 },
    { t: 3000, p: 'zai-coding-cn', m: 'glm-5.3-highspeed', input: 200_000, rd: 100_000, wr: 0, out: 50_000 },
    { t: 4000, p: 'kimi-coding', m: 'kimi-for-coding', input: 100_000, rd: 0, wr: 0, out: 20_000 },
    { t: 5000, p: 'zai-coding-cn', m: 'glm-5.3-highspeed', input: 100_000, rd: 0, wr: 0, out: 10_000 },
    { t: 6000, p: 'misc', m: null, input: 1000, rd: 0, wr: 0, out: 1000 },
  ]
  const result = equivalentApiCost(rows)
  approx(result.totals.USD, (0.07 + 0.002 + 0.35) + (0.1 + 0.5), '免费期模型按正式版原厂价算')
  assert.deepEqual(Object.keys(result.totals), ['USD'])
  assert.equal(result.requests, 6)
  assert.equal(result.pricedRequests, 2)
  assert.equal(result.unpricedRequests, 4)
  assert.deepEqual(result.unpricedModels, ['glm-5.3-highspeed', 'kimi-for-coding'])
  assert.deepEqual(result.unpriced, [
    { model: 'glm-5.3-highspeed', requests: 2, mainRequests: 2, tokens: { input: 300_000, rd: 100_000, wr: 0, out: 60_000, total: 460_000 } },
    { model: 'kimi-for-coding', requests: 1, mainRequests: 1, tokens: { input: 100_000, rd: 0, wr: 0, out: 20_000, total: 120_000 } },
    { model: null, requests: 1, mainRequests: 1, tokens: { input: 1000, rd: 0, wr: 0, out: 1000, total: 2000 } },
  ], 'A31 不带 kind 的行按主请求数，未指明模型的行单列')
  assert.deepEqual(result.freePeriodModels.map(x => [x.model, x.freeUntil, x.cur]), [
    ['muse-ember-1.1-free', '2026-12-15', 'USD'],
    ['subq-savant-1.4-free', '2026-12-13', 'USD'],
  ])
  assert.equal(result.models.find(item => item.model === 'muse-ember-1.1-free').freeUntil, '2026-12-15')
})

test('时间范围（from/to 闭区间）、提供商筛选（providers）、外部实时能力数据与边界输入', () => {
  const liveCapabilities = {
    generated: '2026-12-12T00:00:00.000Z',
    modelsDev: {
      source: 'https://models.dev/api.json',
      models: {
        'live-model-x': { price: { cur: 'USD', rates: [2, 0.2, 8], from: 'openai' } },
      },
    },
    openRouter: { source: 'https://openrouter.ai/api/v1/models', models: {} },
  }
  const rows = [
    { t: 100, p: 'prov-a', m: 'live-model-x', input: 1_000_000, out: 0 },
    { t: 200, p: 'prov-a', m: 'live-model-x', input: 1_000_000, out: 1_000_000 },
    { t: 300, p: 'prov-b', m: 'live-model-x', input: 1_000_000, out: 1_000_000 },
    { p: 'prov-a', m: 'live-model-x', input: 1_000_000, out: 0 },
    { t: 250, p: 'prov-a', m: 'live-model-x', input: -500, rd: NaN, wr: undefined, out: 500_000 },
  ]

  const filtered = equivalentApiCost(rows, { capabilities: liveCapabilities, from: 200, to: 300, providers: ['prov-a'] })
  assert.equal(filtered.requests, 2)
  assert.equal(filtered.pricedRequests, 2)
  approx(filtered.totals.USD, 14)

  const allProvA = equivalentApiCost(rows, { capabilities: liveCapabilities, providers: ['prov-a'] })
  assert.equal(allProvA.requests, 4)
  approx(allProvA.totals.USD, 2 + 10 + 2 + 4)

  for (const empty of [[], null, undefined]) {
    assert.deepEqual(equivalentApiCost(empty), {
      totals: {},
      models: [],
      unpriced: [],
      unpricedModels: [],
      freePeriodModels: [],
      providers: [],
      requests: 0,
      mainRequests: 0,
      pricedRequests: 0,
      unpricedRequests: 0,
    })
  }
})

test('equivalentApiCost 已打进整包和用量台的 lib/client.js，且旧文件 lib/usage-plan-cost.js 已改名移除', t => {
  assert.equal(existsSync(new URL('../lib/usage-plan-cost.js', import.meta.url)), false)
  const fullClient = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(fullClient, /function equivalentApiCost\(/)
  assert.doesNotMatch(fullClient, /function estimateApiCost\(/)
  const scratch = mkdtempSync(join(tmpdir(), 'dwb-api-cost-'))
  t.after(() => rmSync(scratch, { recursive: true, force: true }))
  const packs = buildPacks({ output: join(scratch, 'packs') })
  const usagePack = packs.find(item => item.name === 'dsh-usage-desk')
  const usageClient = readFileSync(join(usagePack.dir, 'lib/client.js'), 'utf8')
  assert.match(usageClient, /function equivalentApiCost\(/)
  assert.match(usageClient, /function officialPriceFor\(/)
  assert.match(usageClient, /function holidaySet\(/)
  const sessionPack = packs.find(item => item.name === 'dsh-session-desk')
  assert.doesNotMatch(readFileSync(join(sessionPack.dir, 'lib/client.js'), 'utf8'), /function equivalentApiCost\(/)
})

// ---------- feat#338 实现：用量页「等价的 API 费用」表要的按提供商分组 ----------

const OFF_PEAK = Date.parse('2026-12-07T14:00:00Z') // 北京时间周一 22:00，闲时
const ON_PEAK = Date.parse('2026-12-07T02:00:00Z') // 北京时间周一 10:00，高峰
const mega = (m, p, kind, input, out, t = OFF_PEAK, extra = {}) => ({ t, p, m, kind, input, rd: 0, wr: 0, out, prompt: input, ...extra })

test('feat#356 等价 API 费用识别 gpt-6.3-astra 的基础价格和长上下文缓存写入价格', () => {
  const result = equivalentApiCost([
    { m: 'gpt-6.3-astra', p: 'openai', input: 100_000, rd: 50_000, wr: 10_000, out: 25_000, prompt: 272_000 },
    { m: 'gpt-6.3-astra', p: 'openai', input: 300_000, rd: 50_000, wr: 20_000, out: 50_000, prompt: 272_001 },
  ])
  assert.deepEqual(result.unpricedModels, [])
  assert.deepEqual(result.totals, { USD: 10.16 })
  assert.deepEqual(result.models.map(item => [item.cur, item.from, item.source, item.cost]), [
    ['USD', 'openai', 'https://developers.openai.com/api/docs/models/gpt-6.3-astra', 10.16],
  ])
})

test('feat#338 实现 按提供商分组：模型请求只数主请求，Token 和费用算全部行（重试、压缩），合计含未计价和没有模型名的行', () => {
  const rows = [
    mega('claude-sonnet-5', 'opencode-go', 'main', 1_000_000, 1_000_000), // 2 + 10 = 12 USD
    mega('claude-sonnet-5', 'opencode-go', 'main', 100_000, 100_000), // 1.2 USD
    mega('gpt-5.2', 'opencode-go', 'main', 1_000_000, 0), // 1.75 USD
    mega('deepseek-v4.1-flash', 'opencode-go', 'attempt', 1_000_000, 0), // 闲时 1 CNY，不算模型请求
    mega('deepseek-v4.1-flash', 'deepseek-official', 'main', 1_000_000, 0, ON_PEAK), // 高峰 2 CNY
    mega('deepseek-v4.1-flash', 'deepseek-official', 'compaction', 1_000_000, 0, ON_PEAK), // 高峰 2 CNY，不算模型请求
    mega('glm-5.3-highspeed', 'zai-coding-cn', 'main', 1000, 1000), // 无官方价格
    { t: OFF_PEAK, p: null, m: null, kind: 'main', input: 500, rd: 0, wr: 0, out: 500, prompt: 500 }, // 没有提供商也没有模型名
    mega('muse-ember-1.1-free', 'meta', 'main', 1_000_000, 1_000_000), // 0.07 + 0.35 = 0.42 USD，免费期到 12-15
  ]
  const result = equivalentApiCost(rows)

  assert.deepEqual([result.requests, result.mainRequests, result.pricedRequests, result.unpricedRequests], [9, 7, 7, 2], '没有模型名的那一行照旧算未计价')
  assert.deepEqual(result.totals, { CNY: 5, USD: 12 + 1.2 + 1.75 + 0.42 })
  const providers = result.providers.map(item => [item.provider, item.mainRequests, item.requests])
  assert.deepEqual(providers, [['opencode-go', 3, 4], ['deepseek-official', 1, 2], ['meta', 1, 1], ['zai-coding-cn', 1, 1], [null, 1, 1]], '按模型请求数从多到少，并列时全部行多的在前，没有提供商的排最后')

  const opencode = result.providers[0]
  assert.deepEqual(opencode.totals, { CNY: 1, USD: 14.95 })
  assert.deepEqual(opencode.tokens, { input: 3_100_000, rd: 0, wr: 0, out: 1_100_000, total: 4_200_000 })
  assert.deepEqual(opencode.models.map(item => [item.model, item.mainRequests, item.requests, item.cur]), [
    ['claude-sonnet-5', 2, 2, 'USD'], ['gpt-5.2', 1, 1, 'USD'], ['deepseek-v4.1-flash', 0, 1, 'CNY'],
  ], '展开的模型按模型请求数从多到少')
  approx(opencode.models[0].cost, 13.2)
  assert.deepEqual(opencode.unpriced, [])

  const deepseek = result.providers.find(item => item.provider === 'deepseek-official')
  assert.deepEqual(deepseek.totals, { CNY: 4 })
  assert.deepEqual(deepseek.models.map(item => [item.model, item.mainRequests, item.requests]), [['deepseek-v4.1-flash', 1, 2]])
  assert.deepEqual(result.providers.find(item => item.provider === 'zai-coding-cn').unpriced.map(item => [item.model, item.mainRequests, item.requests]), [['glm-5.3-highspeed', 1, 1]])
  const nameless = result.providers.at(-1)
  assert.equal(nameless.provider, null)
  assert.deepEqual([nameless.totals, nameless.models, nameless.tokens.total, nameless.mainRequests], [{}, [], 1000, 1])
  assert.deepEqual(nameless.unpriced.map(item => [item.model, item.mainRequests, item.tokens.total]), [[null, 1, 1000]], 'A31 没有模型名的行也能在未计价分项中核对')

  const ember = result.providers.find(item => item.provider === 'meta').models[0]
  assert.equal(ember.freeUntil, '2026-12-15', '展开的模型带免费期截止日')
  assert.equal(ember.from, 'meta')
  assert.deepEqual([ember.tokens.total, ember.requests, ember.mainRequests], [2_000_000, 1, 1])
  // 各家的分币种合计加起来等于总的分币种合计。
  const sum = {}
  for (const item of result.providers) for (const [cur, cost] of Object.entries(item.totals)) sum[cur] = (sum[cur] ?? 0) + cost
  assert.deepEqual(sum, result.totals)
  // 顶层按模型的明细也带上模型请求数。
  const flash = result.models.find(item => item.model === 'deepseek-v4.1-flash')
  assert.deepEqual([flash.requests, flash.mainRequests], [3, 1])
})

test('feat#338 实现 按提供商分组：筛选范围和提供商后只剩范围内的行，免费期摘要在所属的提供商里', () => {
  const rows = [
    mega('claude-sonnet-5', 'a', 'main', 1_000_000, 0, 1000),
    mega('claude-sonnet-5', 'b', 'main', 1_000_000, 0, 2000),
    mega('claude-sonnet-5', 'b', 'main', 1_000_000, 0, 3000),
  ]
  const ranged = equivalentApiCost(rows, { from: 2000 })
  assert.deepEqual(ranged.providers.map(item => [item.provider, item.mainRequests]), [['b', 2]])
  const only = equivalentApiCost(rows, { providers: ['a'] })
  assert.deepEqual(only.providers.map(item => [item.provider, item.mainRequests, item.totals]), [['a', 1, { USD: 2 }]])
  const free = equivalentApiCost([mega('muse-ember-1.1-free', 'meta', 'main', 1_000_000, 0)])
  assert.deepEqual(free.providers[0].models.map(item => [item.model, item.freeUntil]), [['muse-ember-1.1-free', '2026-12-15']])
})
