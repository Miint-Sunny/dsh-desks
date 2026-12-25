import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildOverview } from '../lib/usage-overview.js'
import { equivalentApiCost } from './helpers/api-cost.mjs'
import { parseUsageConfig } from '../lib/usage-config.js'
import { moneyToCny } from '../lib/usage-money.js'
import { lockUsagePrices, USAGE_PRICES_FILE, readUsagePriceState } from '../lib/usage-prices-store.js'
import { applyUsageRoutes } from '../lib/usage.js'
import { usageMissLevers } from '../src/client/usage-model.js'

const now = Date.parse('2026-12-10T10:30Z')
const rmb = { rate: 7, date: '2026-12-10', day: '2026-12-10' }
const config = parseUsageConfig({ timeZone: 'UTC', prices: [
  { pattern: '^usd$', cur: 'USD', off: [1, .1, 1] },
  { pattern: '^yuan$', cur: 'CNY', off: [7, .5, 7, 10] },
  { pattern: '^zero$', cur: 'USD', off: [0, 0, 0] },
] })
const row = (m, fields = {}) => ({
  s: 'a', p: 'p', m, kind: 'main', t: now, turn: 1, input: 1e6, rd: 0, wr: 0, out: 0,
  hit: 0, prompt: 1e6, gap: 7200e3, ...fields,
})
const digest = (rows, s = 'a', preset = 'whale') => ({ session: { s, preset }, rows, retryLog: [], turnEnds: [], tools: [] })
const overview = (rows, options = {}) => buildOverview([digest(rows)], config, { now, ...options })

test('概览和按提供商分项共用已计价的请求，不二次查价', () => {
  let reads = 0
  const capabilities = { modelsDev: { models: { unique: { get price() {
    reads++
    return { from: 'maker', cur: 'CNY', rates: [2, 0, 0], freeUntil: '2027-01-01' }
  } } } } }
  const one = [row('unique'), row('unique')]
  equivalentApiCost(one, { config, capabilities })
  const once = reads
  reads = 0
  const data = overview(one, { capabilities })
  assert.ok(once > 0)
  assert.equal(reads, once)
  assert.equal(data.apiCost.providers[0].models[0].freeUntil, '2027-01-01')
  assert.deepEqual(data.apiCost.totals, data.life.money)
})

test('A01 换汇后的唤醒均价按全部已计价请求计算，无对照样本时无均价', () => {
  const rows = [row('usd'), row('yuan'), row('missing-id')]
  const data = overview(rows, { rmb })
  assert.equal(moneyToCny(data.wakeInfo.avgMoney, 7), 7)
  assert.equal(data.warmInfo.avgMoney, null)
  assert.deepEqual(overview(rows).wakeInfo.avgMoney, { USD: 1, CNY: 7 })
  assert.equal(overview([row('missing-id')]).wakeInfo.avgMoney, null)
})

test('A02 双周和分布使用相同的每轮费用样本，未知费用不补零，明确的零价算一个样本', () => {
  const rows = [row('yuan'), row('missing-id', { turn: 2 }), row('missing-id', { turn: 3 })]
  for (const [list, n, median] of [[rows, 1, 7], [[...rows, row('zero', { turn: 4 })], 2, 3.5]]) {
    const data = overview(list, { rmb })
    const week = data.cmp.find(item => item.label === 'turn-cost')
    assert.deepEqual([week.n2, week.b], [n, median])
    assert.deepEqual([data.quant.cost.cny.n, data.quant.cost.cny.p50], [n, median])
    if (n === 2) {
      assert.deepEqual([week.by.USD.n2, week.by.USD.b], [1, 0])
      assert.equal(data.quant.cost.by.USD.p50, 0)
    }
  }
})

test('A03 会话、模型、提供方能分清未计价、仅部分计价和零价，缺少模型 ID 也可见', () => {
  const data = overview([row('zero'), row(null), row('unknown-id', { t: now - 86400e3 })])
  assert.deepEqual(data.todayInfo.priceMissing, [null])
  assert.deepEqual(data.ranges.today.priceMissing, [null])
  assert.ok(data.life.priceMissing.includes(null))
  for (const item of [data.topSes[0], data.breakdown.sessions[0], data.breakdown.providers[0]]) {
    assert.deepEqual([item.pricedRequests, item.unpricedRequests], [1, 2])
    assert.deepEqual(item.money, { USD: 0 })
  }
  for (const [name, priced, missing] of [['unknown-id', 0, 1], ['zero', 1, 0], [null, 0, 1]]) {
    const item = data.breakdown.models.find(r => r.name === name)
    assert.deepEqual([item.pricedRequests, item.unpricedRequests], [priced, missing])
  }
})

test('A04 补写日价失败时沿用旧锁，只标记新增日期，下一次概览可补写', async t => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'usage-price-retry-'))
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }))
  const price = amount => ({ modelsDev: { models: { custom: { price: { from: 'vendor', cur: 'USD', rates: [amount, 0, amount] } } } }, openRouter: { models: {} } })
  const rows = [row('custom', { t: now - 86400e3 }), row('custom')]
  lockUsagePrices(dir, [], price(2))
  lockUsagePrices(dir, rows.slice(0, 1), price(2))
  const caps = price(9), routes = []
  const dispose = applyUsageRoutes({ connection: { fetch: { register(route) { routes.push(route); return () => {} } } } }, {
    dir, store: { refresh: async () => [digest(rows)], version: () => 1, unreadable: () => 0 },
    getConfig: () => config, getCapabilities: () => caps, now: () => now,
  })
  t.after(dispose)
  const route = routes.find(r => r.path.endsWith('.overview'))
  const read = async () => (await route.fetch(new Request('http://localhost' + route.path))).json()
  const rename = fs.renameSync
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === join(dir, USAGE_PRICES_FILE)) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    return rename(from, to)
  })
  syncBuiltinESMExports()
  let failed
  try { failed = await read() } finally { t.mock.restoreAll(); syncBuiltinESMExports() }
  assert.deepEqual(failed.life.money, { USD: 11 })
  assert.deepEqual(failed.priceHistoryMissingDates, ['2026-12-10'])
  assert.equal(Object.keys(readUsagePriceState(dir).prices).length, 1)
  const next = await read()
  assert.equal(next.priceHistoryMissing, false)
  assert.deepEqual(next.life.money, { USD: 11 })
  assert.equal(Object.keys(readUsagePriceState(dir).prices).length, 2)
})

test('A05 缓存未命中费用按实际写入价和读取价的差额计算，未设写入价才按输入价', () => {
  const data = overview(['yuan', 'usd'].map(m => row(m, { input: 0, wr: 1e6 })))
  assert.deepEqual(data.T.money, { CNY: 10, USD: 1 })
  assert.deepEqual(data.missXMoney, { CNY: 9.5, USD: .9 })
})

test('A06 概览和双周命中率与监控、明细一样只看主请求，费用与 Token 仍含其他用量', () => {
  const data = overview([row('usd', { input: 0, rd: 1e6, hit: 1 }), row('usd', { kind: 'compaction', turn: null }), row('usd', { kind: 'attempt' })])
  assert.equal(data.life.tokens, 3e6)
  assert.equal(data.T.money.USD, 2.1)
  assert.equal(data.T.hit, 1)
  assert.equal(data.cmp.find(item => item.label === 'hit').b, 100)
  assert.equal(data.vitals.find(item => item.key === 'hit').x, 100)
  assert.equal(data.breakdown.models[0].hit, 1)
})

test('A27 无费用基线时没有中位数，美元零价基线保留币种', () => {
  const cost = rows => overview(rows).vitals.find(item => item.key === 'c')
  assert.equal(cost([row('usd')]).m, null)
  assert.deepEqual(cost([row('zero', { t: now - 86400e3 })]).m, { USD: 0 })
})

test('A34 无计价会话时费用集中度未知，确有零价时可为零', () => {
  assert.equal(overview([row('unknown-id')], { rmb }).gini.cny, null)
  assert.deepEqual(overview([row('unknown-id')]).gini.by, {})
  assert.equal(overview([row('zero')], { rmb }).gini.cny, 0)
  assert.deepEqual(overview([row('zero')]).gini.by, { USD: 0 })
})

test('A36 非峰谷价与峰谷时区无关，大批量中按各自时间选择峰谷价', () => {
  const rows = Array.from({ length: 12000 }, () => row('usd'))
  assert.equal(equivalentApiCost(rows, { prices: config.prices, peak: { timeZone: 'invalid' } }).totals.USD, rows.length)
  const mixed = rows.map((r, i) => ({ ...r, m: 'deepseek-v4-flash', t: now - (i % 2 ? 8 : 0) * 3600e3 }))
  assert.equal(equivalentApiCost(mixed).totals.CNY, 18000)
})

test('C14 合计与各统计范围分别用本组缓存未命中费用除以本组费用', () => {
  const digests = [digest([row('usd')]), digest([row('usd', { s: 'b', out: 1e6 })], 'b', 'other')]
  for (const [group, share] of [['all', .6], ['whale', .9], ['other', .45]]) {
    const data = buildOverview(digests, config, { now, group, rmb })
    for (const rate of [null, 7]) assert.ok(Math.abs(usageMissLevers(data, rate)[0].share - share) < 1e-8)
  }
})

test('A23 回退到旧汇率的概览也不能接受晚于统计时刻的报价', async t => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'usage-rate-fallback-'))
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }))
  fs.writeFileSync(join(dir, 'usage-rate.json'), JSON.stringify({
    version: 1, base: 'USD', quote: 'CNY', date: '2026-12-12', day: '2026-12-12', rate: 10, fetchedAt: '2026-12-12T10:00Z',
  }))
  const routes = []
  const dispose = applyUsageRoutes({ connection: { fetch: { register(route) { routes.push(route); return () => {} } } } }, {
    dir, store: { refresh: async () => [], unreadable: () => 0 },
    getConfig: () => config, now: () => now, fetchImpl: async () => new Response('', { status: 503 }),
  })
  t.after(dispose)
  const route = routes.find(r => r.path.endsWith('.overview'))
  const data = await (await route.fetch(new Request('http://localhost' + route.path + '?rmb=1'))).json()
  assert.equal(data.rmb, null)
})

test('A02 一轮中仍有未计价的步骤时，不用已知部分冒充完整轮次费用', () => {
  const data = overview([row('usd'), row('missing-id'), row('yuan', { turn: 2 })], { rmb })
  assert.deepEqual([data.quant.cost.cny.n, data.quant.cost.cny.p50], [1, 7])
  const week = data.cmp.find(item => item.label === 'turn-cost')
  assert.deepEqual([week.n2, week.b], [1, 7])
})

for (const rate of [null, rmb]) {
  test('F06 只有未计价历史时费用基线无样本，明确零价仍可比较 · ' + (rate ? '换汇' : '分币种'), () => {
    const prices = parseUsageConfig({ timeZone: 'UTC', prices: [
      { pattern: '^known$', cur: 'CNY', off: [1, 0, 0] },
      { pattern: '^free$', cur: 'CNY', off: [0, 0, 0] },
    ] })
    const cost = history => buildOverview([digest([row('known'), ...history.map((model, i) =>
      row(model, { t: now - (i + 1) * 86400e3, turn: 2 + i }))])], prices, { now, rmb: rate }).vitals.find(item => item.key === 'c')
    const missing = cost(['unknown___'])
    assert.deepEqual([missing.n, missing.m, missing.z, missing.anomaly], [0, null, null, false])
    assert.deepEqual([missing.by.CNY.n, missing.by.CNY.m, missing.by.CNY.anomaly], [0, null, false])
    const priced = cost(['unknown___', 'free'])
    assert.deepEqual([priced.n, priced.m, priced.z, priced.anomaly], [1, rate ? 0 : { CNY: 0 }, null, false])
    const both = cost(['known', 'unknown___', 'free'])
    assert.deepEqual([both.n, both.by.CNY.m], [2, .5])
  })
}

test('F06 历史只有其他币种时无汇率不补本币零价，有汇率时可以比较', () => {
  const rows = [row('usd', { t: now - 86400e3 }), row('yuan')]
  const cost = opts => overview(rows, opts).vitals.find(item => item.key === 'c')
  const separate = cost({})
  assert.deepEqual([separate.by.CNY.n, separate.by.CNY.m, separate.anomaly], [0, null, false])
  const converted = cost({ rmb })
  assert.deepEqual([converted.n, converted.m, converted.anomaly], [1, 7, false])
})

// 单价为每百万 Token 一元，三笔总价固定为 0.30。
const observedAt = Date.parse('2026-12-20T10:10:00Z')
const samplePrices = parseUsageConfig({ timeZone: 'UTC', baselineMinDays: 1, prices: [
  { pattern: '^a$', cur: 'CNY', off: [1, 0, 0] },
  { pattern: '^b$', cur: 'USD', off: [1, 0, 0] },
  { pattern: '^small$', cur: 'CNY', off: [.1, 0, 0] },
] })
function costSample(back, inputs, turn = back, offset = 0, model = 'a') {
  return inputs.map((input, i) => row(model, { input, prompt: input, turn, t: observedAt - back * 86400e3 - 100 + offset + i }))
}
const costOverview = (rows, rate) => buildOverview([digest(rows)], samplePrices, {
  now: observedAt, rmb: rate ? { day: '2026-12-20', date: '2026-12-19', rate } : null,
})
const originalOrder = [100000, 150000, 50000]
const swappedOrder = [100000, 50000, 150000]

for (const rate of [7, null]) {
  test('G01 同样三笔 0.30 元调换顺序，今日等于前十四天基线，z 为零 · ' + (rate ? '折算' : '分币种'), () => {
    const rows = Array.from({ length: 15 }, (_, day) => costSample(day, day ? originalOrder : swappedOrder)).flat()
    const data = costOverview(rows, rate)
    const cost = data.vitals.find(v => v.key === 'c')
    assert.equal(cost.anomaly, false)
    assert.deepEqual([cost.z, cost.n, cost.by.CNY.s], [0, 14, 0])
    assert.deepEqual([cost.by.CNY.x, cost.by.CNY.m], [.3, .3])
    if (rate) assert.deepEqual([cost.x, cost.m, cost.s], [.3, .3, 0])
  })

  test('G02 两周各 14 轮的费用都为 0.30 元，顺序不同仍并列 · ' + (rate ? '折算' : '分币种'), () => {
    const rows = Array.from({ length: 14 }, (_, day) => {
      const inputs = day < 7 ? swappedOrder : originalOrder
      return [...costSample(day, inputs, day * 2), ...costSample(day, inputs, day * 2 + 1, 5)]
    }).flat()
    const data = costOverview(rows, rate)
    const week = data.cmp.find(metric => metric.label === 'turn-cost')
    for (const item of rate ? [week, week.by.CNY] : [week.by.CNY]) {
      assert.equal(item.p, 1)
      assert.deepEqual([item.a, item.b, item.n1, item.n2], [.3, .3, 14, 14])
    }
    for (const stats of rate ? [data.quant.cost.cny, data.quant.cost.by.CNY] : [data.quant.cost.by.CNY]) {
      assert.deepEqual([stats.n, stats.p50, stats.p90, stats.p99, stats.max], [28, .3, .3, .3, .3])
    }
  })
}

test('G01 G02 大小额记录混排后，监控与每轮费用样本仍相同', () => {
  const small = Array(1000).fill(1)
  const rows = [...costSample(1, [1e15, ...small], 1, -1000), ...costSample(0, [...small, 1e15], 2, -1000)]
  const data = costOverview(rows, 7)
  const cost = data.vitals.find(v => v.key === 'c')
  assert.deepEqual([cost.x, cost.m, cost.z, cost.anomaly], [1000000000.001, 1000000000.001, 0, false])
  assert.equal(data.quant.cost.cny.p50, data.quant.cost.cny.max)
})

test('G01 G02 汇率折算后的同额费用也并列，真实的小额差异仍能检出', () => {
  const weeks = fn => Array.from({ length: 14 }, (_, day) => [0, 1].flatMap(i => fn(day, day * 2 + i))).flat()
  const equal = costOverview(weeks((day, turn) => day < 7
    ? costSample(day, [100000], turn, 0, 'b') : costSample(day, [300000], turn)), 3)
  const cost = equal.vitals.find(v => v.key === 'c')
  assert.deepEqual([cost.x, cost.m, cost.z, cost.anomaly], [.6, .6, 0, false])
  assert.equal(equal.cmp.find(v => v.label === 'turn-cost').p, 1)
  const distinct = costOverview(weeks((day, turn) => costSample(day, [day < 7 ? 3000001 : 3000000], turn, 0, 'small')), 7)
  const week = distinct.cmp.find(v => v.label === 'turn-cost')
  assert.deepEqual([week.a, week.b], [.3, .3000001])
  assert.ok(week.p < .001)
})

test('G01 G03 同一小时内大小额顺序相反，图表和监控的费用比较都为零', async () => {
  const { usageBarView, usageViewStats } = await import('../src/client/usage-charts.js')
  const small = Array(1000).fill(1)
  const rows = [...costSample(1, [1e15, ...small], 1, -1000), ...costSample(0, [...small, 1e15], 2, -1000)]
  const data = costOverview(rows, 7)
  const view = usageBarView(data, 'today', data.today, 'c', 7)
  assert.equal(usageViewStats(view).vsMedian, 0)
  assert.equal(view.base[view.last].m, data.vitals.find(v => v.key === 'c').m)
})

test('G01 偶数基线 0.10 和 0.20 的中位数与今日 0.15 相等', () => {
  const data = costOverview([costSample(0, [150000]), costSample(1, [100000]), costSample(2, [200000])].flat(), 7)
  const cost = data.vitals.find(v => v.key === 'c')
  assert.deepEqual([cost.x, cost.m, cost.z, cost.anomaly], [.15, .15, 0, false])
})

test('G02 周中位数和分布中位数的插值保持相同费用精度', () => {
  const rows = Array.from({ length: 14 }, (_, day) => [
    ...costSample(day, [100000], 2 * day), ...costSample(day, [200000], 2 * day + 1),
  ]).flat()
  const data = costOverview(rows, 7)
  const week = data.cmp.find(v => v.label === 'turn-cost')
  assert.deepEqual([week.a, week.b, week.by.CNY.a, week.by.CNY.b, data.quant.cost.cny.p50, data.quant.cost.by.CNY.p50], Array(6).fill(.15))
  assert.equal(week.p, 1)
})
