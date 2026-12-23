import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixtures/usage/events.mjs'
import { digestSession } from '../lib/usage-digest.js'
import { parseUsageConfig, peakPeriod } from '../lib/usage-config.js'
import { buildOverview, providerNamesOf, buildCost } from '../lib/usage-overview.js'
import { moneySum } from '../lib/usage-money.js'

test('压缩没有轮次：不算进会话的轮数，也不算每轮分布里的一轮', () => {
  const digest = digestSession(fixture())
  const now = Date.parse('2026-11-06T02:00:00Z')
  const config = parseUsageConfig({})
  const compaction = { ...digest.rows.find(row => row.kind === 'main'), kind: 'compaction', turn: null }
  const before = buildOverview([digest], config, { now })
  const after = buildOverview([{ ...digest, rows: [...digest.rows, compaction] }], config, { now })
  assert.ok(before.topSes[0].turns > 0)
  assert.equal(after.topSes[0].turns, before.topSes[0].turns)
  assert.equal(after.quant.cost.n, before.quant.cost.n)
  assert.equal(after.life.turns, before.life.turns)
  assert.ok(after.life.money.CNY > before.life.money.CNY, '压缩的费用还算在累计里')
})

test('高峰时段：现在的状态和结束时间，节假日和周末跳过', () => {
  const config = parseUsageConfig({ peak: { timeZone: 'Asia/Shanghai', weekdays: [1, 2, 3, 4, 5], hours: [[9, 12], [14, 18]] } })
  const beijing = text => Date.parse(`${text}:00+08:00`)
  assert.deepEqual(peakPeriod(beijing('2026-11-06T15:00'), config), { peak: true, until: beijing('2026-11-06T18:00') })
  assert.deepEqual(peakPeriod(beijing('2026-11-06T12:30'), config), { peak: false, until: beijing('2026-11-06T14:00') })
  assert.deepEqual(peakPeriod(beijing('2026-11-06T19:00'), config), { peak: false, until: beijing('2026-11-09T09:00') }, '周五晚上到下周一')
  assert.deepEqual(peakPeriod(beijing('2026-02-15T12:30'), config), { peak: false, until: beijing('2026-02-24T09:00') }, '春节假期连着跳过')
  const never = parseUsageConfig({ peak: { timeZone: 'Asia/Shanghai', weekdays: [], hours: [] } })
  assert.deepEqual(peakPeriod(beijing('2026-11-06T15:00'), never), { peak: false, until: null })
  const now = beijing('2026-11-06T15:00')
  assert.deepEqual(buildOverview([], config, { now }).period, { peak: true, until: beijing('2026-11-06T18:00') })
})

test('recentHours：按小时的用量，加起来等于当天，一年以前的不放', () => {
  const digest = digestSession(fixture())
  const config = parseUsageConfig({ timeZone: 'Asia/Shanghai' })
  const main = digest.rows.find(row => row.kind === 'main')
  const now = main.t + 3600e3
  const old = { ...main, t: now - 400 * 86400e3 }
  const data = buildOverview([{ ...digest, rows: [...digest.rows, old] }], config, { now })
  assert.equal(data.baselineDays, config.baselineDays)
  assert.equal(Object.keys(data.recentHours).length, Object.keys(data.year).length - 1, '400 天前那条只在 year 里')
  for (const [day, hours] of Object.entries(data.recentHours)) {
    const values = Object.values(hours)
    assert.equal(values.reduce((sum, hour) => sum + hour.tokens, 0), data.year[day].tokens)
    assert.equal(values.reduce((sum, hour) => sum + hour.n, 0), data.year[day].n)
    assert.deepEqual(moneySum(values.map(hour => hour.money)), data.year[day].money, '每小时加起来等于当天')
    assert.ok(Object.keys(hours).every(hour => Number(hour) >= 0 && Number(hour) < 24))
  }
  assert.equal('band' in data, false)
  assert.equal('todayCurve' in data, false)
})

test('recentHours：缓存读取和提示 Token 与主请求数使用同一批记录', () => {
  const digest = digestSession(fixture())
  const config = parseUsageConfig({ timeZone: 'Asia/Shanghai' })
  const main = digest.rows.find(row => row.kind === 'main')
  const data = buildOverview([digest], config, { now: main.t + 3600e3 })
  const hours = Object.values(data.recentHours).flatMap(day => Object.values(day))
  const requests = digest.rows.filter(r => r.kind === 'main')
  assert.equal(hours.reduce((sum, hour) => sum + hour.rd, 0), requests.reduce((sum, row) => sum + row.rd, 0))
  assert.equal(hours.reduce((sum, hour) => sum + hour.prompt, 0), requests.reduce((sum, row) => sum + row.input + row.rd + row.wr, 0))
  assert.ok(hours.some(hour => hour.rd > 0), '夹具里有缓存读取，否则上面两条没有意义')
  assert.ok(hours.every(hour => hour.prompt >= hour.rd))
})

test('feat#273 添加工具后：近 N 天里工具比上一次主请求多了的主请求，命中率中位数和 n，上下文门槛同按间隔各档', () => {
  const digest = digestSession(fixture())
  const config = parseUsageConfig({ timeZone: 'Asia/Shanghai' })
  const main = digest.rows.find(row => row.kind === 'main')
  const now = main.t + 3600e3
  const row = (hit, extra = {}) => ({ ...main, input: 10000 * (1 - hit), rd: 10000 * hit, wr: 0, prompt: 10000, hit, ...extra })
  const rows = [
    row(0.125, { added: 1 }),
    row(0.25, { added: 3 }),
    row(0.875, { added: 1 }),
    row(0.5, { added: 1, input: 1000, rd: 1000, prompt: 2000 }), // 没超过 missPromptAbove
    row(0.99), // 工具没多
    row(0.0625, { added: 1, kind: 'attempt' }), // 失败的尝试不是主请求
    row(0.0625, { added: 1, t: now - 40 * 86400e3 }), // 近 30 天以外
  ]
  const digests = [{ ...digest, rows }]
  assert.deepEqual(buildOverview(digests, config, { now }).afterTools, { n: 3, p50: 25 })
  assert.deepEqual(buildOverview(digests, { ...config, missPromptAbove: 1999 }, { now }).afterTools, { n: 4, p50: 37.5 }, '门槛用 missPromptAbove')
  assert.equal(buildOverview(digests, { ...config, recentDays: 60 }, { now }).afterTools.n, 4, '时间窗跟 recentDays')
  assert.deepEqual(buildOverview(digests, config, { now, group: 'other' }).afterTools, { n: 0, p50: null }, '跟着范围走：这些请求都在小鲸鱼组')
  assert.deepEqual(buildOverview([{ ...digest, rows: [row(0.5)] }], config, { now }).afterTools, { n: 0, p50: null }, '没有新增工具就没有样本')
  const all = buildOverview(digests, config, { now })
  assert.deepEqual(all.gaps.map(gap => Object.keys(gap)), all.gaps.map(() => ['fromSeconds', 'toSeconds', 'n', 'p50']), '按间隔的九档不变')
})

// ---------- feat#338 实现：「费用和上下文」一节的等价的 API 费用表，金额分币种 ----------

const approx = (actual, expected, what = '') => assert.ok(Math.abs(actual - expected) < 1e-9, `${what}: ${actual} ≠ ${expected}`)
const near = (actual, expected, what = '') => assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), `${what} 的币种`) || Object.keys(expected).forEach(cur => approx(actual[cur], expected[cur], `${what} ${cur}`))

test('feat#338 实现 概览带近 30 天的等价 API 费用（按提供商分组、跟着范围走），这一节的金额分币种写，不再折算', () => {
  const config = parseUsageConfig({ timeZone: 'Asia/Shanghai' })
  const now = Date.parse('2026-12-10T22:30:00+08:00')
  const offPeak = Date.parse('2026-12-07T22:00:00+08:00'), onPeak = Date.parse('2026-12-07T10:00:00+08:00')
  const row = (m, p, input, rd, out, t, extra = {}) => ({ s: 's1', preset: 'whale', m, p, kind: 'main', input, rd, wr: 0, out, prompt: input + rd, t, hit: rd / (input + rd), ttft: 800, dur: 2000, dec: 1000, gap: 100e3, reason: 'first', retries: 0, ...extra })
  const rows = [
    row('claude-sonnet-5', 'anthropic', 1_000_000, 0, 1_000_000, offPeak), // 12 美元；缓存未命中，多花 1.8 美元
    row('claude-sonnet-5', 'anthropic', 50_000, 950_000, 10_000, offPeak, { gap: 20 * 60e3 }), // 0.39 美元；缓存命中，省 1.71 美元
    row('deepseek-v4.1-flash', 'opencode-go', 1_000_000, 0, 0, offPeak), // 闲时 1 元；多花 0.98 元
    row('deepseek-v4.1-flash', 'opencode-go', 1_000_000, 0, 0, onPeak, { gap: 2 * 3600e3, reason: null }), // 高峰 2 元；多花 1.96 元
    row('glm-5.3-highspeed', 'zai-coding-cn', 10_000, 0, 100, offPeak), // 无官方价格
    row(null, null, 500, 0, 500, offPeak), // 没有模型名
    row('claude-sonnet-5', 'anthropic', 1_000_000, 0, 1_000_000, now - 40 * 86400e3), // 30 天以外，不进表
  ]
  const digests = [{ session: { s: 's1', ws: 'w', preset: 'whale', title: '任务', created: 0, req: 0, turns: 0, lastPrompt: 0, snap: 0 }, rows, tools: [], retryLog: [], turnEnds: [], deleted: false }]

  const data = buildOverview(digests, config, { now })
  assert.deepEqual(data.apiCost.totals, { CNY: 3, USD: 12.39 })
  assert.deepEqual([data.apiCost.mainRequests, data.apiCost.requests, data.apiCost.unpricedRequests], [6, 6, 2], '合计行的模型请求数含未计价和没有模型名的行')
  assert.deepEqual(data.apiCost.providers.map(item => [item.provider, item.mainRequests, item.tokens.total, item.totals]), [
    ['anthropic', 2, 3_010_000, { USD: 12.39 }],
    ['opencode-go', 2, 2_000_000, { CNY: 3 }],
    ['zai-coding-cn', 1, 10_100, {}],
    [null, 1, 1000, {}],
  ])
  assert.deepEqual(data.apiCost.providers[0].models.map(item => [item.model, item.mainRequests, item.cost]), [['claude-sonnet-5', 2, 12.39]])
  assert.deepEqual(data.apiCost.unpricedModels, ['glm-5.3-highspeed'])

  // 分节标题和「缓存未命中的额外费用」用的金额：各币种自己的数，美元不乘 usdCny。
  near(data.T.savedMoney, { USD: 1.71 }, '缓存节省（DeepSeek 那两行没省下钱，不写）')
  near(data.missXMoney, { CNY: 2.94, USD: 1.8 }, '额外费用合计')
  assert.deepEqual(data.missBy.map(item => item.why), ['first-request', 'gap-over-1h'])
  near(data.missBy[0].money, { CNY: 0.98, USD: 1.8 }, '第一次请求')
  assert.deepEqual(data.missBy[1].money, { CNY: 1.96 })
  assert.equal('x' in data.missBy[0], false, '额外费用不再有人民币口径的一个数')
  assert.deepEqual(data.wakeInfo, { n: 1, hit0: 1, extraMoney: { CNY: 1.96 }, avgMoney: { CNY: 2 } })
  assert.deepEqual(data.warmInfo, { n: 1, avgMoney: { USD: 0.39 } })
  // 「估算费用」面板没了，它独用的几项不再算。
  for (const key of ['costParts', 'fc', 'groups']) assert.equal(key in data, false, key)
  assert.equal('peakC' in data.T, false)
  assert.equal('saved' in data.T, false)
  assert.equal('avgCost' in data.wakeInfo, false)

  // 跟着范围走：这些请求都在小鲸鱼组。
  const other = buildOverview(digests, config, { now, group: 'other' })
  assert.deepEqual([other.apiCost.providers, other.apiCost.totals, other.missXMoney, other.T.savedMoney], [[], {}, {}, {}])
  // 老配置里的 usdCny 不起作用：分币种的数不变。
  near(buildOverview(digests, { ...config, usdCny: 7 }, { now }).missXMoney, { CNY: 2.94, USD: 1.8 }, 'usdCny 还在配置里')
})

test('feat#338 补充 提供方的名字和模型设置页同一个来源（lib/provider-catalog.js 的 routeMeta 加 DSH 的提供商目录）：表里的产品名、自定义提供商的显示名称，查不到的不写', () => {
  assert.equal(typeof providerNamesOf, 'function')
  const registered = [{ id: 'deepseek-official', name: 'DSH 自己的名字' }, { id: 'gone-provider', name: '已删除' }]
  const directory = [
    { provider: 'relay', displayName: '我的中转', declared: true, defaultBaseURL: 'https://relay.example.com/v1' },
    { provider: 'minimax-cn', displayName: 'MiniMax 中国', declared: true },
    { provider: 'ark-agent-plan', displayName: '', declared: true, defaultBaseURL: 'https://ark.cn-beijing.volces.com/api/plan/v3' },
  ]
  // 目录行里带的 displayName 只对表外的路由有用；表里的产品名不看它，和模型设置页一样。
  const names = providerNamesOf(['anthropic', 'minimax-cn', 'meta', 'opencode-go', 'deepseek-official', 'deepseek-account', 'zai-coding-cn', 'google', 'relay', 'no-name', 'ark-agent-plan', 'gone-provider'], { registered, directory })
  assert.deepEqual(names, {
    anthropic: 'Anthropic',
    'minimax-cn': 'MiniMax · 国内',
    meta: 'Meta Llama API',
    'opencode-go': 'OpenCode Go',
    'deepseek-official': 'DeepSeek',
    'deepseek-account': 'DeepSeek 账号',
    'zai-coding-cn': '智谱 GLM Coding Plan · 国内',
    google: 'Google Gemini',
    relay: '我的中转',
  })
  assert.deepEqual(providerNamesOf(['anthropic', 'relay']), { anthropic: 'Anthropic' }, '没有 DSH 目录时只有表里的')
  assert.deepEqual(providerNamesOf([]), {})
})

/** JSON 里还有没有叫这个名字的键（递归）；`skip` 里的顶层键不进（监控的柱子按监控项的名字分组，其中有一项就叫 c）。 */
function hasKey(value, key, skip = new Set(), depth = 0) {
  if (value === null || typeof value !== 'object') return false
  return Object.entries(value).some(([name, child]) => name === key || (depth > 0 || !skip.has(name)) && hasKey(child, key, skip, depth + 1))
}

test('feat#338 补充 整个概览的金额都是分币种的数（没有人民币口径的 c）：累计、各范围、每天每小时、会话、月份、明细、对账、每轮；按人民币的统计只有带当天汇率（rmb）时才算', () => {
  const config = parseUsageConfig({ timeZone: 'Asia/Shanghai' })
  const now = Date.parse('2026-12-10T22:30:00+08:00')
  const at = (back, hour) => Date.parse(`2026-12-${String(10 - back).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00+08:00`)
  // A 会话每天一条 claude（0.39 美元，10 点）；B 会话每天一条 DeepSeek 闪存（人民币，22 点闲时 1 元；今天 10 点高峰 2 元），三天前另有一条 claude。每条自己一轮。
  const row = (m, p, s, input, rd, out, t, turn) => ({ s, preset: 'whale', m, p, kind: 'main', input, rd, wr: 0, out, prompt: input + rd, t, turn, hit: rd / (input + rd), ttft: 800, dur: 2000, dec: 1000, gap: 100e3, reason: 'first', retries: 0 })
  const claude = (s, t, turn) => row('claude-sonnet-5', 'anthropic', s, 50_000, 950_000, 10_000, t, turn)
  const flash = (s, t, turn) => row('deepseek-v4.1-flash', 'opencode-go', s, 1_000_000, 0, 0, t, turn)
  const rows = []
  for (let back = 0; back < 6; back += 1) {
    rows.push(claude('A', at(back, 10), back * 2))
    rows.push(flash('B', back === 0 ? at(0, 10) : at(back, 22), back * 2 + 1))
  }
  rows.push(claude('B', at(3, 11), 20))
  const digest = s => ({ session: { s, ws: 'w', preset: 'whale', title: `任务 ${s}`, created: 0, req: 0, turns: 0, lastPrompt: 0, snap: 0 }, rows: rows.filter(r => r.s === s), tools: [], retryLog: [], turnEnds: [], deleted: false })
  const digests = [digest('A'), digest('B')]
  const data = buildOverview(digests, config, { now })
  assert.equal(hasKey(data, 'c', new Set(['series'])), false, '没有人民币口径的 c 了')
  assert.deepEqual(data.rmb, null)
  near(data.life.money, { CNY: 7, USD: 2.73 }, '累计')
  near(data.ranges.today.money, { CNY: 2, USD: 0.39 }, '今天')
  near(data.ranges['7d'].money, { CNY: 7, USD: 2.73 }, '7 天')
  near(data.year['2026-12-10'].money, { CNY: 2, USD: 0.39 }, '今天这一天')
  near(data.recentHours['2026-12-10']['10'].money, { CNY: 2, USD: 0.39 }, '今天 10 点')
  near(data.recentHours['2026-12-09']['22'].money, { CNY: 1 }, '昨天 22 点')
  near(data.recentHours['2026-12-07']['11'].money, { USD: 0.39 }, '三天前 11 点')
  near(data.year['2026-12-09'].money, { CNY: 1, USD: 0.39 }, '昨天')
  assert.deepEqual(data.series.c.CNY.slice(-6), [1, 1, 1, 1, 1, 2], '监控的柱子：每个币种一条')
  assert.ok(data.series.c.USD.slice(-6).every((value, index) => Math.abs(value - [0.39, 0.39, 0.78, 0.39, 0.39, 0.39][index]) < 1e-9))
  assert.equal(data.series.c.CNY.length, 30)
  // 会话卡片按 token 排：B（7 条）在 A（6 条）前面。
  assert.deepEqual(data.topSes.map(item => [item.title, Object.keys(item.money)]), [['任务 B', ['CNY', 'USD']], ['任务 A', ['USD']]])
  near(data.topSes[0].money, { CNY: 7, USD: 0.39 }, '会话卡片')
  near(data.months[0].money, { CNY: 7, USD: 2.73 }, '每月用量')
  near(data.T.money, { CNY: 7, USD: 2.73 }, '费用和上下文')
  // 明细的提供方按提供方分，不按会话：anthropic 是 A 的 6 条加 B 的 1 条。
  assert.deepEqual(data.breakdown.providers.map(item => item.name), ['anthropic', 'opencode-go'])
  near(data.breakdown.providers[0].money, { USD: 2.73 }, '明细')
  near(data.breakdown.providers[1].money, { CNY: 7 }, '明细')
  assert.deepEqual(buildCost(digests, config, { providers: ['opencode-go'], since: 0 }), { money: { CNY: 7 }, n: 6 })
  assert.deepEqual(buildCost(digests, config, { providers: ['opencode-go'], since: now + 1 }), { money: {}, n: 0 })
  // 监控的「估算费用」：每个币种自己的今天、基线和异常；没有汇率时没有一个合计的数。
  const vital = data.vitals.find(item => item.key === 'c')
  assert.deepEqual(vital.by, {
    CNY: { x: 2, m: 1, s: 0, z: null, n: 5, anomaly: true },
    USD: { x: 0.39, m: 0.39, s: 0, z: 0, n: 5, anomaly: false },
  })
  near(vital.x, { CNY: 2, USD: 0.39 }, '今天的估算费用')
  near(vital.m, { CNY: 1, USD: 0.39 }, '基线中位数')
  assert.equal(vital.s, null); assert.equal(vital.z, 0, '各币种里绝对值最大的 z'); assert.equal(vital.n, 5)
  assert.equal(vital.anomaly, true, '人民币那部分反常就算反常')
  assert.deepEqual([data.quant.cost.by.CNY.n, data.quant.cost.by.CNY.p50, data.quant.cost.by.CNY.max], [6, 1, 2], '每轮费用的人民币部分')
  assert.deepEqual([data.quant.cost.by.USD.n, data.quant.cost.by.USD.p50], [7, 0.39], '每轮费用的美元部分')
  assert.equal('cny' in data.quant.cost, false, '没有汇率时没有人民币合计')
  approx(data.gini.by.CNY, 0, '会话集中度：人民币只有 B 一家')
  approx(data.gini.by.USD, 1.95 / (2 * 2.73), '会话集中度：A 2.34、B 0.39（两家差的一半比两家的和）')
  assert.equal('cny' in data.gini, false)
  // 七笔 0.39 的原始浮点合计与 2.73 最多相差一个末位，不能为此提前舍入费用。
  const { b: thisWeek, ...comparison } = data.cmp[0]
  assert.deepEqual(comparison, { label: 'cost', unit: 'money', a: {}, d: 2 })
  assert.deepEqual(Object.keys(thisWeek).sort(), ['CNY', 'USD'])
  assert.equal(thisWeek.CNY, 7)
  assert.ok(Math.abs(thisWeek.USD - 2.73) <= Number.EPSILON * 2.73)
  assert.deepEqual(data.cmp[3].by, {
    CNY: { a: null, b: 1, p: null, n1: 0, n2: 6 },
    USD: { a: null, b: 0.39, p: null, n1: 0, n2: 7 },
  })
  assert.equal(data.cmp[3].a, null, '没有汇率时没有人民币合计')

  // 带当天的汇率：按人民币的统计（监控的估算费用、每轮费用、会话集中度、本周对比）另算一份，分币种的数不变。汇率原样带回给页面。
  const rmb = { rate: 7, date: '2026-12-09', day: '2026-12-10' }
  const withRate = buildOverview(digests, config, { now, rmb })
  assert.deepEqual(withRate.rmb, rmb)
  near(withRate.life.money, { CNY: 7, USD: 2.73 }, '分币种的数不变')
  assert.deepEqual(withRate.series.c, data.series.c, '柱子不折算，页面自己按汇率折')
  assert.deepEqual(withRate.topSes.map(item => item.money), data.topSes.map(item => item.money), '会话卡片还是分币种')
  const rmbVital = withRate.vitals.find(item => item.key === 'c')
  approx(rmbVital.x, 4.73, '今天的估算费用'); approx(rmbVital.m, 3.73, '基线中位数'); assert.equal(rmbVital.s, 0); assert.equal(rmbVital.z, null)
  assert.equal(rmbVital.n, 5); assert.equal(rmbVital.anomaly, true)
  assert.deepEqual(rmbVital.by, vital.by, '各币种自己的照旧')
  // 每轮折成人民币：闪存那几轮 2 元和 1×5，claude 的 7 轮各 2.73；13 个数排开，中位数和最大值都是 2.73。
  assert.deepEqual([withRate.quant.cost.cny.n, withRate.quant.cost.cny.p50, withRate.quant.cost.cny.max], [13, 2.73, 2.73])
  approx(withRate.gini.cny, 6.65 / (2 * 26.11), '会话集中度：A 16.38、B 9.73')
  approx(withRate.cmp[3].b, 2.73, '本周每轮费用'); assert.equal(withRate.cmp[3].a, null); assert.equal(withRate.cmp[3].n2, 13)
  assert.equal(hasKey(withRate, 'c', new Set(['series'])), false)
})

test('近 30 天工具表按工具事件日期排除同会话早期调用', () => {
  const digest = digestSession(fixture())
  const now = Date.parse('2026-11-06T02:00:00Z')
  const tool = { ...digest.tools[0], t: now }
  const data = buildOverview([{ ...digest, tools: [tool, { ...tool, t: now - 40 * 86400e3 }] }], parseUsageConfig({}), { now })
  assert.equal(data.ranges['30'].tools, 1)
  assert.equal(data.toolTab[0].calls, 1)
  assert.equal(data.life.tools, 2)
})

test('FW4-35 限流归因按同一条重试判断，不用其他错误凑数', async () => {
  const { usageRateLimitUpstream } = await import('../src/client/usage-model.js')
  const digest = digestSession(fixture()), retry = digest.retryLog[0]
  const check = why => {
    digest.retryLog = [{ ...retry, code: 'RATE_LIMIT', why }, { ...retry, code: 'TIMEOUT', why: 'timeout' }]
    const data = buildOverview([digest], parseUsageConfig(), { now: retry.t + 1000 })
    return usageRateLimitUpstream(data.status.find(item => item.p === retry.p))
  }
  assert.equal(check(null), false)
  assert.equal(check('quota'), false)
  assert.equal(check('overloaded'), true)
  assert.equal(check('endpoint_unavailable'), true)
})
