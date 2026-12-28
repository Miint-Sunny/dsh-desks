import test from 'node:test'
import assert from 'node:assert/strict'
import { mountUsagePage } from './usage-page-harness.mjs'
import { textOf } from './react-harness.mjs'
import { pageOverview } from './fixtures/usage/page-data.mjs'
import { parseUsageConfig } from '../lib/usage-config.js'
import { buildOverview } from '../lib/usage-overview.js'
import { usageMoneyText, usageCostText, usageProviderName, usageVerdict } from '../src/client/usage-model.js'
import { moneyOf } from '../lib/usage-money.js'
import { usageBarView, usageViewStats, usageBarGeometry } from '../src/client/usage-charts.js'

const at = Date.parse('2026-12-20T10:10Z')
const quote = { day: '2026-12-20', date: '2025-12-19', rate: 7 }
const charge = (m, t = at, kind = 'main') => ({ t, s: 'a', m, p: 'deepseek-official', kind, turn: t, input: 1e6, prompt: 1e6, hit: 0, rd: 0, wr: 0, out: 0 })
// 单点和舍入测试只需一两天的样本，显式缩短比较门槛。
const prices = parseUsageConfig({ timeZone: 'UTC', baselineMinDays: 1, prices: [
  { pattern: '^known$', cur: 'CNY', off: [1, 0, 0] },
  { pattern: '^free$', cur: 'USD', off: [0, 0, 0] },
  { pattern: '^usd$', cur: 'USD', off: [1, 0, 0] },
] })
function chargedSnapshot(rows, rmb = quote) {
  const tools = [{ s: 'a', t: at, tok: 1, ms: 1, err: false, name: 'T' }]
  return buildOverview([{ session: { s: 'a', title: 'Example', ws: 'w' }, rows, tools, retryLog: [], turnEnds: [] }], prices, { now: at, rmb })
}

const screen = async (t, patch = {}, range = '30') => {
  const data = Object.assign(pageOverview(), patch)
  const { react } = await mountUsagePage(data, { store: { 'dsh-workbench.usage.range': range }, rmbData: data })
  t.after(() => react.unmount())
  return react
}
const cls = (react, name) => react.all(n => n.props.className?.split(' ').includes(name))
const cols = row => row.children.map(textOf)

test('A01 无对照组时不显示虚构的零均价', async t => {
  const react = await screen(t, { wakeInfo: { n: 2, hit0: 2, avgMoney: { CNY: 7 }, extraMoney: {} }, warmInfo: { n: 0, avgMoney: null } })
  const panel = textOf(cls(react, 'dwb-us-pg-miss')[0])
  assert.match(panel, /¥7\.000.*—/)
})

for (const view of ['providers', 'sessions', 'models']) {
  test('A03 C8 未计价、部分计价、无请求和真实零价可以区分 · ' + view, async t => {
    const rows = [[0, 2, {}], [1, 1, { USD: 3 }], [0, 0, {}], [1, 0, { USD: 0 }]].map(([pricedRequests, unpricedRequests, money], i) => ({
      name: 'row' + i, id: String(i), money, req: pricedRequests + unpricedRequests, tokens: 0, pricedRequests, unpricedRequests,
    }))
    const react = await screen(t, { breakdown: { [view]: rows } })
    react.one(n => n.props.items?.[0]?.id === 'dwb-us-views-overview').props.onChange(view)
    await react.settle()
    const cells = react.all(n => n.type === 'tr' && n.parent.type === 'tbody').map(row => cols(row)[3])
    assert.match(cells[0], /未计价/)
    assert.match(cells[1], /\$3\.00/)
    assert.match(cells[1], /部分/)
    assert.equal(cells[2], '—')
    assert.equal(cells[3], '$0.00')
  })
}

test('A24 双周费用前周独有币种仍展示，中位数不补零', async t => {
  const data = pageOverview()
  data.quant.cost.by = {}
  data.cmp.find(c => c.label === 'turn-cost').by = { USD: { a: 2, b: null } }
  const react = await screen(t, data)
  assert.ok(react.all(n => n.type === 'tr').some(row => cols(row)[6] === '$2.000' && cols(row)[2] === '—'))
})

test('A25 目录只接受自有的非空显示名', () => {
  for (const id of ['__proto__', 'constructor', 'toString']) assert.equal(usageProviderName(id, '?', {}), id)
  assert.equal(usageProviderName('p', '?', { p: {} }), 'p')
  assert.equal(usageProviderName('p', '?', { p: ' ' }), 'p')
})

test('A26 小额从合计到人民币显示均能和真零区分', () => {
  const money = moneyOf([{ cur: 'USD', amount: 1e-8 }], x => x.amount)
  assert.ok(money.USD > 0)
  for (const digits of [undefined, 2, 3, 4]) {
    assert.notEqual(usageMoneyText(money, 7, digits), usageMoneyText({ USD: 0 }, 7, digits))
    assert.match(usageMoneyText(money, 7, digits), /<|[1-9]/)
    assert.match(usageMoneyText({ USD: .00001 }, null, digits), /<|[1-9]/)
  }
})

test('A27 无法求中位数为空，真实零按对应币种显示', () => {
  assert.equal(usageCostText({}), '—')
  assert.equal(usageCostText({ USD: 0 }), '$0.00')
})

test('A31 未计价尝试及缺失模型 ID 仍有模型行和各自用量', async t => {
  const unpriced = ['missing-slug', null].map((model, i) => ({ model, mainRequests: 0, requests: 1, tokens: { total: 123 + i } }))
  const react = await screen(t, { apiCost: { providers: [{ provider: 'p', models: [], totals: {}, mainRequests: 0, tokens: { total: 247 }, unpriced }] } })
  const list = cls(react, 'dwb-us-pc-m').map(textOf)
  assert.ok(list.some(text => text.includes('missing-slug')))
  assert.ok(list.some(text => text.includes('未知')))
  for (const n of [123, 124]) assert.ok(list.some(text => text.includes(String(n))))
})

test('A34 未计价的会话集中度没有假零或空标签', async t => {
  const react = await screen(t, { gini: { by: {}, cny: null } })
  assert.ok(react.all(n => n.type === 'header').some(n => /Gini\s*—/.test(textOf(n))))
})

test('A38 无汇率监控分币种逐行对应，零值和缺测也保留位置', async t => {
  const data = pageOverview()
  const cost = data.vitals.find(row => row.key === 'c')
  Object.assign(cost, { x: { USD: 25 }, m: { USD: 0, CNY: 1 }, by: { USD: { x: 25, m: 0, z: null }, CNY: { x: 0, m: 1, z: -1 } } })
  const react = await screen(t, data)
  const row = cls(react, 'dwb-us-mr').find(n => textOf(n).includes('$25'))
  assert.deepEqual(row.children.slice(1, 4).map(n => n.children.map(textOf)), [['$25.00', '¥0.00'], ['$0.00', '¥1.00'], ['—', '¥-1.0']])
})

test('A50 只有旧日美元用量时仍可核对跨年汇率', async t => {
  const data = pageOverview({ idleDays: 45 })
  data.life.money = { USD: 1 }
  data.rmb = { rate: 6.7123, date: '2025-12-31' }
  const react = await screen(t, data, 'all')
  const side = textOf(cls(react, 'dwb-us-side')[0])
  assert.match(side, /2025-12-31/)
  assert.match(side, /6\.7123/)
})

test('A45 排除说明有独立换行机会，不会与大额一同截掉', async t => {
  const data = pageOverview()
  data.life.priceMissing = Array.from({ length: 12 }, (_, i) => 'm' + i)
  data.life.money = { CNY: 99999.99 }
  const react = await screen(t, data, 'all')
  const head = cls(react, 'dwb-us-head')[0]
  assert.ok(cls(react, 'dwb-us-item').filter(n => head.contains(n)).every(n => !/¥.*未计价/.test(textOf(n))))
  assert.match(textOf(head), /12.*未计价/)
})

test('A23 宿主未提供汇率时，速览不会自行套用已失效的客户端旧记录', async t => {
  const data = pageOverview()
  const { react, client } = await mountUsagePage(data)
  t.after(() => react.unmount())
  client.get('usageRmbSet')({ day: client.get('usageLocalDay')(Date.now()), date: '2099-12-31', rate: 9 })
  const today = client.get('usageCardToday')({ vitals: [{ key: 'c', x: { USD: 1 } }], rmb: null })
  const rows = client.get('usageCardRows')({ today })
  assert.equal(rows.find(row => row.key === 'cost').value, '$1.00')
})

test('A03 C8 汇总区分有请求但全部未计价和真实零价，排除说明不以标点起行', async t => {
  const data = pageOverview()
  const summary = data.ranges.today
  Object.assign(summary, { money: {}, priceMissing: [null], req: 1 })
  const unknown = await screen(t, data, 'today')
  assert.doesNotMatch(textOf(cls(unknown, 'dwb-us-head')[0]), /¥0\.00/)
  assert.match(textOf(cls(unknown, 'dwb-us-head')[0]), /未计价/)
  Object.assign(summary, { money: { USD: 0 }, req: 2 })
  const partial = await screen(t, data, 'today')
  assert.match(textOf(cls(partial, 'dwb-us-head')[0]), /\$0\.00/)
  assert.doesNotMatch(textOf(cls(partial, 'dwb-us-exclusion')[0]), /^\s*[，·,;]/)
})

test('F06 无有效历史费用时监控显示缺值，不进入正常或异常计数', async t => {
  const data = chargedSnapshot([charge('known'), charge('unknown___', at - 86400e3)])
  const react = await screen(t, data)
  const row = cls(react, 'dwb-us-mr').find(n => textOf(n).startsWith('估算费用'))
  assert.deepEqual(cols(row).slice(1, 4), ['¥1.00', '—', '—'])
  assert.equal(row.props.className.includes('hot'), false)
  const cost = data.vitals.find(v => v.key === 'c')
  assert.deepEqual(usageVerdict([cost]), { bad: 0, ok: 0, serious: false })
})

const selectMetric = async (react, metric) => {
  react.one(n => n.props.items?.[0]?.id === 'dwb-us-chart-metric-tokens').props.onChange(metric)
  await react.settle()
}
const selectBucket = async (react, cell, index) => {
  const target = { closest: () => ({ dataset: { index: String(index) } }) }
  react.fire(cls(react, cell ? 'dwb-us-hgrid' : 'dwb-us-rbars')[0], 'onClick', { target })
  await react.settle()
  return cls(react, 'dwb-us-hstats')[0].children.map(item => textOf(item.children[1]))
}

for (const [name, rows, expected] of [
  ['仅工具', [], /^—$/],
  ['全部未计价', [charge('unknown___')], /^未计价$/],
  ['真实零价', [charge('free')], /^¥0\.00$/],
  ['零价和未知价', [charge('free'), charge('unknown___')], /¥0\.00.*部分计价/],
  ['只含未计价的尝试', [charge(null, at, 'attempt')], /^未计价$/],
  ['只含已计价的压缩', [charge('known', at, 'compaction')], /^¥1\.00$/],
  ['部分计价', [charge('known'), charge('unknown___', at - 36e5)], /¥1\.00.*部分计价/],
]) {
  test('F04 费用状态在月表、日格和三小时格一致 · ' + name, async t => {
    const react = await screen(t, chargedSnapshot(rows), '30')
    const month = cls(react, 'dwb-us-mh2')[0]
    const cost = textOf(month).match(/估算费用 ([^·]+)/)?.[1]?.trim()
    assert.match(cost, expected)
    for (const range of ['30', 'all']) {
      react.one(n => n.props.items?.[0]?.id === 'dwb-us-range-today').props.onChange(range)
      await react.settle()
      const cells = cls(react, 'dwb-us-cell')
      const selected = await selectBucket(react, true, cells.length - 1)
      assert.match(selected[1], expected)
      assert.ok(cells.at(-1).props['aria-label'].includes(' · ' + selected[1] + ' · '))
      await selectMetric(react, 'c')
      assert.match(cls(react, 'dwb-us-hstats')[0].children.map(n => textOf(n.children[1]))[1], expected)
      if (range === '30') assert.match(textOf(cls(react, 'dwb-us-hstats')[0].children[4].children[1]), expected)
    }
  })
  test('F04 小时读数、费用累计和读屏区分计价状态 · ' + name, async t => {
    const react = await screen(t, chargedSnapshot(rows), 'today')
    const single = name === '部分计价' ? /^¥1\.00$/ : expected
    const values = await selectBucket(react, false, 10)
    assert.match(values[1], single)
    assert.ok(cls(react, 'dwb-us-rcol')[10].props['aria-label'].includes(' · ' + values[1] + ' · '))
    await selectMetric(react, 'c')
    const cost = cls(react, 'dwb-us-hstats')[0].children.map(item => textOf(item.children[1]))
    assert.match(cost[1], single)
    assert.match(cost[3], expected)
  })
}

test('F04 无汇率的单币读数不能把缺少的币种补零，ARIA 与图下取相同币种', async t => {
  const data = chargedSnapshot([charge('known'), charge('usd', at - 36e5), charge('unknown___', at - 2 * 36e5), charge('free', at - 3 * 36e5)], null)
  const react = await screen(t, data, 'today')
  await selectMetric(react, 'c:USD')
  for (const [index, expected] of [[10, '—'], [9, '$1.00'], [8, '未计价'], [7, '$0.00'], [6, '—']]) {
    const values = await selectBucket(react, false, index)
    assert.equal(values[1], expected)
    assert.ok(cls(react, 'dwb-us-rcol')[index].props['aria-label'].includes(' · ' + expected + ' · '))
  }
})

for (const model of ['free', 'known']) {
  test('F05 计价和未知价并存，提供方小计与明细都标部分计价 · ' + model, async t => {
    const data = chargedSnapshot([charge(model), charge('unknown___', at - 36e5)])
    const react = await screen(t, data)
    const subtotal = textOf(cls(react, 'dwb-us-pc-h')[0].children.at(-1))
    react.one(n => n.props.items?.[0]?.id === 'dwb-us-views-overview').props.onChange('providers')
    await react.settle()
    const detail = cols(react.one(n => n.type === 'tr' && n.parent.type === 'tbody'))[3]
    assert.match(detail, /部分计价/)
    assert.equal(subtotal, detail)
  })
}

test('F05 真实零价和未知价并存，速览保留金额与缺价提示', async t => {
  for (const rate of [null, quote]) {
    const data = chargedSnapshot([charge('free'), charge('unknown___', at - 36e5)], rate)
    const { react, client } = await mountUsagePage(data, { rmbData: data })
    t.after(() => react.unmount())
    const today = client.get('usageCardToday')(data)
    const cost = client.get('usageCardRows')({ today }).find(v => v.key === 'cost')
    assert.ok(cost.value.includes(rate ? '¥0.00' : '$0.00'))
    assert.match(cost.tip, /unknown___/)
  }
})

test('可选1 速览与主页共用汇率精度、跨年日期和近似号规则', async t => {
  for (const m of ['known', 'usd']) {
    const data = chargedSnapshot([charge(m)], { ...quote, rate: 6.71234 })
    const { react, client } = await mountUsagePage(data, { rmbData: data, store: { 'dsh-workbench.usage.range': 'today' } })
    t.after(() => react.unmount())
    const today = client.get('usageCardToday')(data)
    const cost = client.get('usageCardRows')({ today }).find(v => v.key === 'cost')
    assert.equal(cost.value, m === 'known' ? '¥1.00' : '≈ ¥6.71')
    assert.ok(textOf(cls(react, 'dwb-us-head')[0]).includes(cost.value))
    const provider = cls(react, 'dwb-us-pc-h')[0].parent.parent
    assert.match(cost.tip, /6\.71234/)
    assert.match(cost.tip, /2025-12-19/)
    assert.ok(textOf(provider.children[0]).includes(cost.tip))
  }
})

test('F04 费用未知时不显示 0% 占比，明确零价仍可算 0%', async t => {
  const data = chargedSnapshot([charge('known'), charge('unknown___', at - 3 * 36e5), charge('free', at - 6 * 36e5)])
  const react = await screen(t, data, 'today')
  await selectMetric(react, 'c')
  for (const [i, expected] of [[7, '—'], [4, '0%']]) assert.equal((await selectBucket(react, false, i))[4], expected)
  react.one(n => n.props.items?.[0]?.id === 'dwb-us-range-today').props.onChange('30')
  await react.settle()
  for (const [i, expected] of [[2, '—'], [1, '0%']]) assert.equal((await selectBucket(react, true, i))[3], expected)
})

test('可选1 零价美元或仅历史美元不使今日人民币金额带近似号', async t => {
  for (const usd of [charge('free'), charge('usd', at - 86400e3)]) {
    const react = await screen(t, chargedSnapshot([charge('known'), usd]), 'today')
    const row = cls(react, 'dwb-us-mr').find(n => textOf(n).startsWith('估算费用'))
    assert.equal(textOf(row.children[1]), '¥1.00')
  }
})

const dayMs = 86400e3
function costRow(daysAgo, input, model = 'known', hourOffset = 0) {
  return { ...charge(model, at - daysAgo * dayMs + hourOffset * 36e5), input, prompt: input }
}
const monitorCells = react => cols(cls(react, 'dwb-us-mr').find(n => textOf(n).startsWith('估算费用'))).slice(1, 3)

for (const rmb of [quote, null]) {
  test('G03 今日费用图与监控都排除未计价日，保留明确零价 · ' + (rmb ? '折算' : '分币种'), async t => {
    const metric = rmb ? 'c' : 'c:CNY'
    for (const [yesterday, n, median] of [
      [costRow(1, 1e6, 'unknown___'), 1, 2],
      [costRow(1, 0), 2, 1],
      [costRow(1, 1e6, 'free'), rmb ? 2 : 1, rmb ? 1 : 2],
    ]) {
      const data = chargedSnapshot([costRow(0, 2e6), yesterday, costRow(2, 2e6)], rmb)
      const monitor = data.vitals.find(v => v.key === 'c')
      const chart = usageBarView(data, 'today', data.today, metric, rmb?.rate)
      const point = chart.base[chart.last]
      assert.deepEqual([monitor.n, rmb ? monitor.m : monitor.m.CNY, point.n, point.m], [n, median, n, median])
      assert.equal(usageViewStats(chart).vsMedian, median === 2 ? 0 : 1)
      assert.equal(usageBarView(data, 'today', data.today, 'tokens').base[10].n, 2)
      assert.equal(usageBarView(data, 'today', data.today, 'n').base[10].n, 2)
      const react = await screen(t, data, 'today')
      await selectMetric(react, metric)
      const stats = cls(react, 'dwb-us-hstats')[0]
      assert.equal(textOf(stats.children[0].children[1]), median === 2 ? '+0%' : '+100%')
      assert.match(textOf(cls(react, 'dwb-us-lg')[0]), new RegExp(n === 1 ? '1 天' : n + ' 个可比日'))
    }
  })
}

test('G03 按每个小时末判断费用是否可比，较晚的有价请求不提前进入基线', () => {
  const data = chargedSnapshot([
    costRow(0, 2e6), costRow(1, 1e6, 'unknown___'), costRow(1, 4e6, 'known', 1), costRow(2, 2e6),
  ])
  const view = usageBarView(data, 'today', data.today, 'c', quote.rate)
  assert.deepEqual([view.base[9].n, view.base[9].m], [0, null])
  assert.deepEqual([view.base[10].n, view.base[10].m], [1, 2])
  assert.deepEqual([view.base[11].n, view.base[11].m], [2, 3])
  const { median, band } = usageBarGeometry(view)
  for (const path of [median, band]) assert.doesNotMatch(path, /NaN|Infinity|^M0 100L/)
})

test('费用样本逐小时达到门槛后才画基线，其他币种和缺价日不补零', () => {
  const rows = [costRow(0, 2e6), costRow(1, 1e6, 'known', -1), costRow(2, 3e6),
    costRow(3, 1e6, 'usd'), costRow(4, 1e6, 'unknown___'), costRow(5, 1e6, 'usd')]
  const digest = { session: { s: 'a' }, rows, tools: [], retryLog: [], turnEnds: [] }
  for (const baselineMinDays of [2, 3]) {
    const data = buildOverview([digest], { ...prices, baselineMinDays }, { now: at })
    const cost = data.vitals.find(v => v.key === 'c')
    const view = usageBarView(data, 'today', data.today, 'c:CNY')
    if (baselineMinDays === 3) {
      assert.equal(view.base, null)
      assert.deepEqual(usageVerdict([cost]), { bad: 0, ok: 0, serious: false })
    } else {
      assert.deepEqual(view.base[9], { n: 1, m: null, lo: null, hi: null })
      assert.deepEqual(view.base[10], { n: 2, m: cost.by.CNY.m, lo: 1.5, hi: 2.5 })
      assert.equal(cost.z, 0)
      assert.doesNotMatch(usageBarGeometry(view).band, /NaN|Infinity|^M0 100L/)
    }
  }
})

test('G03 无可比历史不画费用基线，今日只有未知价时不显示下降 100%', async t => {
  for (const [today, old] of [['known', 'unknown___'], ['unknown___', 'known']]) {
    const data = chargedSnapshot([costRow(0, 2e6, today), costRow(1, 1e6, old)])
    const view = usageBarView(data, 'today', data.today, 'c', quote.rate)
    assert.equal(usageViewStats(view).vsMedian, null)
    const react = await screen(t, data, 'today')
    await selectMetric(react, 'c')
    assert.equal(textOf(cls(react, 'dwb-us-hstats')[0].children[0].children[1]), '—')
    if (old === 'unknown___') {
      assert.equal(view.base, null)
      assert.equal(cls(react, 'med').length + cls(react, 'band').length, 0)
    }
  }
})

test('G03 今日没有可计价历史时不显示虚构的费用基线，稍后的计价记录不参与比较', () => {
  const data = chargedSnapshot([costRow(0, 2e6), costRow(1, 1e6, 'unknown___'), costRow(1, 4e6, 'known', 1)])
  const chart = usageBarView(data, 'today', data.today, 'c', quote.rate)
  assert.equal(data.vitals.find(v => v.key === 'c').n, 0)
  assert.equal(chart.base, null)
  assert.equal(usageViewStats(chart).vsMedian, null)
})

test('G01 G03 费用图按统计精度比较，偶数基线与今日实际金额相等时偏差为零', () => {
  const data = chargedSnapshot([costRow(0, 150000), costRow(1, 100000), costRow(2, 200000)])
  const chart = usageBarView(data, 'today', data.today, 'c', quote.rate)
  assert.equal(chart.base[chart.last].m, .15)
  assert.equal(usageViewStats(chart).vsMedian, 0)
})

for (const [name, history, median] of [
  ['美元子样本中位数为零，实际中位数为美元折算', ['free', 'free', 'usd', 10, 15], '≈ ¥7.00'],
  ['美元子样本为正，实际中位数来自人民币', ['usd', 10, 15], '¥10.00'],
  ['偶数样本仅中间两项之一折算', ['free', 'free', 'usd', 10], '≈ ¥3.50'],
  ['偶数样本两项均为人民币', ['usd', 10, 12, 15], '¥11.00'],
]) {
  test('G04 监控只标记参与中位数的折算费用 · ' + name, async t => {
    const rows = history.map((v, i) => typeof v === 'number' ? costRow(i + 1, v * 1e6) : costRow(i + 1, 1e6, v))
    const react = await screen(t, chargedSnapshot([costRow(0, 1e6), ...rows]))
    assert.deepEqual(monitorCells(react), ['¥1.00', median])
  })
}

test('G04 今日含美元时只给实际折算的格子加近似号，缺失中位数仍为破折号', async t => {
  for (const prior of [[], [costRow(1, 2e6)]]) {
    const react = await screen(t, chargedSnapshot([costRow(0, 1e6, 'usd'), ...prior]))
    assert.deepEqual(monitorCells(react), ['≈ ¥7.00', prior.length ? '¥2.00' : '—'])
  }
})

// 统计时区 UTC，输入单价为每百万 Token 1 元。
const late = Date.parse('2026-12-20T23:15Z')
function lateSnapshot(rows, rmb = null) {
  const requests = rows.map(([time, input], turn) => ({ ...charge('known', time), input, prompt: input, turn }))
  return buildOverview([{ session: { s: 'a' }, rows: requests, tools: [], turnEnds: [], retryLog: [] }], prices, { now: late, rmb })
}

for (const rmb of [null, quote]) {
  test('H01 同一批三笔请求合计 0.025 元，小时、累计、今日、日格和月表都显示三分 · ' + (rmb ? '有汇率' : '无汇率'), async t => {
    const data = lateSnapshot([7000, 9000, 9000].map((input, i) => [late - 30 + i, input]), rmb)
    const react = await screen(t, data, 'today')
    const amount = node => textOf(node).match(/¥[\d.]+/)?.[0]
    const total = amount(cls(react, 'dwb-us-head')[0])
    const month = amount(cls(react, 'dwb-us-mh2')[0])
    await selectMetric(react, rmb ? 'c' : 'c:CNY')
    const hourLabel = cls(react, 'dwb-us-rcol')[23].props['aria-label']
    const values = await selectBucket(react, false, 23)
    react.one(n => n.props.items?.[0]?.id === 'dwb-us-range-today').props.onChange('all')
    await react.settle()
    const day = await selectBucket(react, true, 0)
    assert.deepEqual([values[1], values[3], total, day[1], month], Array(5).fill('¥0.03'))
    assert.match(hourLabel, /¥0\.03/)
    assert.equal(values[4], '100%')
  })
}

test('H01 跨小时的累计与合计同样处理尾差，不抬高实际低于半分边界的金额', async t => {
  const data = lateSnapshot([[late - 36e5, 10000], [late - 30, 7000], [late - 29, 9000], [late - 28, 9000]])
  const react = await screen(t, data, 'today')
  await selectMetric(react, 'c:CNY')
  const a = await selectBucket(react, false, 22)
  const b = await selectBucket(react, false, 23)
  assert.deepEqual([a[1], b[1], b[3]], ['¥0.01', '¥0.03', '¥0.04'])
  assert.equal(usageMoneyText({ CNY: .0249999 }), '¥0.02')
  assert.equal(usageMoneyText({ USD: .024999999999999998 }), '$0.03')
  assert.equal(usageMoneyText({ USD: .024999999999999998 }, 7), '≈ ¥0.18')
})

test('H01 同一个小时内一万五千笔微额费用不会在日、月汇总时丢掉一分', () => {
  const data = lateSnapshot(Array.from({ length: 15000 }, (_, i) => [late - 15000 + i, 1]))
  const chart = usageBarView(data, 'today', data.today, 'c:CNY')
  const totals = [chart.slots[23].use, chart.total, data.ranges.today, data.year[data.today], data.months[0]]
  assert.deepEqual(totals.map(item => usageMoneyText(item.money)), Array(totals.length).fill('¥0.02'))
  assert.equal(chart.cum[23], .015)
})

for (const [model, input, rmb, metric, sign] of [
  ['known', 14000, null, 'c:CNY', '¥'],
  ['usd', 16000, null, 'c:USD', '$'],
  ['usd', 2000, quote, 'c', '≈ ¥'],
]) {
  test('H01 两个等额小时的读数相加与累计一致，原始占比各一半 · ' + metric, async t => {
    const data = chargedSnapshot([costRow(0, input, model, -1), costRow(0, input, model)], rmb)
    const react = await screen(t, data, 'today')
    await selectMetric(react, metric)
    const first = await selectBucket(react, false, 9)
    const second = await selectBucket(react, false, 10)
    const hourAmounts = [first[1], second[1]]
    assert.deepEqual(hourAmounts.slice().sort(), [sign + '0.01', sign + '0.02'])
    assert.deepEqual([first[3], second[3]], [first[1], sign + '0.03'])
    assert.deepEqual([first[4], second[4]], ['50%', '50%'])
    const labels = cls(react, 'dwb-us-rcol')
    assert.ok(hourAmounts.every((value, i) => labels[i + 9].props['aria-label'].includes(value)))
    assert.equal(usageMoneyText(data.ranges.today.money, rmb?.rate), second[3])
    assert.equal(usageMoneyText(data.months[0].money, rmb?.rate), second[3])
  })
}

test('H01 多个小时按余数分配一分，单小时最高和累计使用同一套读数', async t => {
  const data = lateSnapshot([[late - 2 * 36e5, 13200], [late - 36e5, 14100], [late, 12700]])
  const react = await screen(t, data, 'today')
  await selectMetric(react, 'c:CNY')
  assert.match(textOf(cls(react, 'dwb-us-hstats')[0]), /¥0\.02/)
  const values = []
  for (const i of [21, 22, 23]) {
    const stats = await selectBucket(react, false, i)
    values.push([stats[1], stats[3]])
  }
  assert.deepEqual(values, [['¥0.01', '¥0.01'], ['¥0.02', '¥0.03'], ['¥0.01', '¥0.04']])
  assert.equal(data.recentHours[data.today][22].money.CNY, .0141)
})

test('H01 不将小于一分的费用抹成零，混合金额按合计的精度核对', async t => {
  const data = lateSnapshot([[late - 2 * 36e5, 4000], [late - 36e5, 14000], [late, 11000]])
  const react = await screen(t, data, 'today')
  await selectMetric(react, 'c:CNY')
  const a = await selectBucket(react, false, 21)
  const b = await selectBucket(react, false, 22)
  const c = await selectBucket(react, false, 23)
  assert.deepEqual([a[1], b[1], c[1], c[3]], ['¥0.0040', '¥0.02', '¥0.01', '¥0.03'])
})

test('H01 小额按四位小数分配尾差，不因连续舍入把 0.02496 元变成三分', async t => {
  for (const [count, input] of [[6, 4160], [4, 1340]]) {
    const data = lateSnapshot(Array.from({ length: count }, (_, i) => [late - i * 36e5, input]))
    const react = await screen(t, data, 'today')
    await selectMetric(react, 'c:CNY')
    let total = 0
    for (let i = 24 - count; i < 24; i++) {
      const [, amount] = await selectBucket(react, false, i)
      total += Number(amount.slice(1))
    }
    assert.equal(usageMoneyText({ CNY: total }), usageMoneyText(data.ranges.today.money))
    assert.ok(Math.abs(total - count * input / 1e6) < .0001)
  }
})

test('H01 只有一个付费小时且不足一分时，小时和累计保留与汇总相同的四位小数', async t => {
  const data = lateSnapshot([[late, 9960]])
  const react = await screen(t, data, 'today')
  await selectMetric(react, 'c:CNY')
  const values = await selectBucket(react, false, 23)
  assert.deepEqual([values[1], values[3]], Array(2).fill(usageMoneyText(data.ranges.today.money)))
})

test('H02 只有末小时有费用基线时保留中位数和偏差，不向无样本时段连线', () => {
  const data = lateSnapshot([[late - dayMs, 1e6], [late, 2e6]])
  const view = usageBarView(data, 'today', data.today, 'c:CNY')
  assert.ok(view.base.slice(0, 23).every(point => point.n === 0 && point.m === null))
  assert.deepEqual(view.base[23], { n: 1, m: 1, lo: 1, hi: 1 })
  assert.equal(usageViewStats(view).vsMedian, 1)
  const geometry = usageBarGeometry(view)
  assert.deepEqual([geometry.median, geometry.band], [null, null])
})

for (const spread of [false, true]) {
  test('H02 单点基线可辨认且图例不列中位线和分位带 · ' + (spread ? '有分位区间' : '无分位区间'), async t => {
    const history = spread ? [[late - dayMs * 2, 5e5], [late - dayMs, 15e5]] : [[late - dayMs, 1e6]]
    const react = await screen(t, lateSnapshot([...history, [late, 2e6]]), 'today')
    await selectMetric(react, 'c:CNY')
    const legend = textOf(cls(react, 'dwb-us-lg')[0])
    assert.doesNotMatch(legend, /中位数|p25/)
    assert.equal(cls(react, 'med').length + cls(react, 'band').length, 0)
    const plot = cls(react, 'dwb-us-rplot')[0]
    const mark = react.one(n => plot.contains(n) && n.props.role === 'img' && n.props['aria-label']?.includes('中位数'))
    assert.equal(mark.props['aria-label'].includes('p25'), spread)
    assert.match(textOf(cls(react, 'dwb-us-hstats')[0]), /\+100%/)
  })
}

test('H02 多个小时的中位线仍有图例，分位带只有实际展开时才绘制和标注', async t => {
  for (const spread of [false, true]) {
    const yesterday = late - dayMs - 36e5
    const data = lateSnapshot([[yesterday - dayMs, spread ? 3e6 : 1e6], [yesterday, 1e6], [late, 2e6]])
    const react = await screen(t, data, 'today')
    await selectMetric(react, 'c:CNY')
    const legend = textOf(cls(react, 'dwb-us-lg')[0])
    assert.match(legend, /中位数/)
    assert.ok(cls(react, 'med')[0].props.d.includes('L'))
    assert.equal(legend.includes('p25'), spread)
    assert.equal(cls(react, 'band').length, Number(spread))
  }
})
