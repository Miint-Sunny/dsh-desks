/** 用量页左侧汇总跟随范围：替身 React 里挂载构建好的 UsagePage，数据是合成的（test/fixtures/usage/page-data.mjs）。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { pageOverview } from './fixtures/usage/page-data.mjs'
import { parseUsageConfig } from '../lib/usage-config.js'
import { buildOverview } from '../lib/usage-overview.js'
import { mountUsagePage, usageTranslator, USAGE_EN } from './usage-page-harness.mjs'
import { textOf, loadClient, createWindow } from './react-harness.mjs'
import { usageTokens, usageCount, usageMoneyText } from '../src/client/usage-model.js'

const t = usageTranslator()
const RANGE_KEY = 'dsh-workbench.usage.range'
const DETAILS_KEY = 'dsh-workbench.usage.details'
const data = pageOverview()

const byClass = (react, name) => react.all(node => typeof node.props.className === 'string' && node.props.className.split(' ').includes(name))
const tabs = react => react.one(node => node.type === 'ui.SegmentedTabs' && node.props.items?.[0]?.id === 'dwb-us-range-today', '页面顶部的范围标签')
const choose = async (react, range) => { tabs(react).props.onChange(range); await react.settle() }
const head = react => {
  const root = react.one(node => node.props.className === 'dwb-us-head')
  const stack = react.all(node => node.props.className?.startsWith('dwb-us-stack') && root.contains(node))[0]
  return {
    hero: textOf(byClass(react, 'dwb-us-hero')[0]),
    caption: textOf(root.children.find(child => typeof child !== 'string' && child.children.some(grand => typeof grand !== 'string' && grand.props.className === 'dwb-us-cap')).children[1]),
    legend: textOf(byClass(react, 'dwb-us-legend')[0]),
    counts: byClass(react, 'dwb-us-grid3')[0].children.map(textOf),
    flex: stack.children.map(part => part.props.style.flex),
    stackClass: stack.props.className,
  }
}
const headersIn = section => { const found = []; const walk = node => { if (typeof node === 'string') return; if (node.type === 'header') found.push(node); node.children.forEach(walk) }; walk(section); return found }
const factNames = react => byClass(react, 'dwb-us-hstats')[0].children.map(item => textOf(item.children[0]))
const summaryOf = range => (range === 'all' ? data.life : data.ranges[range])

test('热力图跟随连续变宽的视口，向左滚动后刷新仍保留位置', context => {
  let resize
  class ResizeObserver {
    constructor(callback) { resize = callback }
    observe(node) {
      if (!node.addEventListener) Object.assign(node, createWindow())
    }
    disconnect() {}
  }
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { ResizeObserver })
  const { react } = client
  context.after(() => react.unmount())
  const heat = () => react.React.createElement(client.get('UsageHeatMap'), {
    t, grid: client.get('usageHeatGridOf')(data, '30'), metric: 'tokens',
  })
  react.mount(heat())
  const root = byClass(react, 'dwb-us-hscroll')[0]
  let left = 0
  Object.defineProperty(root, 'scrollLeft', {
    get: () => left,
    set: x => { left = Math.min(x, root.scrollWidth - root.clientWidth) },
  })
  const scroll = () => root.dispatchEvent({ type: 'scroll' })
  Object.assign(root, { clientWidth: 399, scrollWidth: 756 })
  resize()
  // 上一帧滚到末尾的事件，在下一帧重新布局之后、尺寸观察器之前才送达。
  Object.assign(root, { clientWidth: 486, scrollWidth: 928 })
  scroll()
  resize()
  assert.equal(root.scrollLeft, 442)
  root.scrollLeft = 150
  scroll()
  react.update(heat())
  resize()
  assert.equal(root.scrollLeft, 150)
})

test('不含未计价模型的说明：跟所选时间范围走，范围里没有未计价模型时不出现', async () => {
  const usesUnpriced = { ...data, ranges: { ...data.ranges, today: { ...data.ranges.today, priceMissing: [] }, '7d': { ...data.ranges['7d'], priceMissing: ['m1', 'm2'] } }, life: { ...data.life, priceMissing: ['m1', 'm2', 'm3'] } }
  const { react } = await mountUsagePage(usesUnpriced)
  const expected = { today: null, '7d': 2, all: 3 }
  for (const [range, n] of Object.entries(expected)) {
    await choose(react, range)
    const caption = head(react).caption
    if (n === null) assert.equal(caption.includes('未计价'), false, range)
    else assert.match(caption, new RegExp(`不含 ${n} 个未计价模型$`), range)
  }
})

test('左侧汇总：大数、说明、构成条图例和六个计数都跟着所选范围，「全部」是累计', async () => {
  const { react } = await mountUsagePage(data)
  for (const range of ['today', '24h', '7d', '30', '365', 'all']) {
    await choose(react, range)
    const summary = summaryOf(range)
    const shown = head(react)
    assert.equal(shown.hero, `${usageTokens(summary.tokens)} Token`, range)
    assert.equal(shown.caption.replace(/ 不含 \d+ 个未计价模型$/, ''), range === 'all'
      ? `${data.life.first} 起累计 · 估算费用 ${usageMoneyText(data.life.money)}`
      : `${t(`usage.chart.title.${range}`)} · 估算费用 ${usageMoneyText(summary.money)}`, range)
    const total = summary.tokens
    assert.equal(summary.rd + summary.wr + summary.input + summary.out, total)
    assert.equal(shown.legend, `缓存读取 ${(summary.rd / total * 100).toFixed(1)}%缓存写入 ${(summary.wr / total * 100).toFixed(1)}%未缓存输入 ${(summary.input / total * 100).toFixed(1)}%输出 ${(summary.out / total * 100).toFixed(1)}%`, range)
    assert.deepEqual(shown.counts, [['sessions', 'sessions'], ['turns', 'turns'], ['req', 'req'], ['tools', 'tools'], ['comp', 'comp'], ['retries', 'retries']].map(([key, label]) => `${usageCount(summary[key])}${t(`usage.stat.${label === 'req' ? 'requests' : label === 'comp' ? 'compactions' : label}`)}`), range)
  }
})

test('说明的英文：范围用 usage.hero.range，累计用 usage.hero.total', async () => {
  const { react } = await mountUsagePage(data, { dictionary: USAGE_EN })
  await choose(react, '7d')
  assert.equal(head(react).caption.replace(/ \d+ unpriced models? not included$/, ''), `Past 7 days · estimated cost ${usageMoneyText(data.ranges['7d'].money)}`)
  await choose(react, 'all')
  assert.equal(head(react).caption.replace(/ \d+ unpriced models? not included$/, ''), `Since ${data.life.first} · estimated cost ${usageMoneyText(data.life.money)}`)
})

test('范围状态由页面持有：页面顶部只有一个范围标签，图里和左栏没有，选择记在这台机器上', async () => {
  const store = {}
  const { react } = await mountUsagePage(data, { store })
  const all = react.all(node => node.type === 'ui.SegmentedTabs' && node.props.items?.some(item => item.value === 'today' && item.value !== undefined) && node.props.items.some(item => item.value === 'all'))
  assert.equal(all.length, 1, '整页一个范围标签')
  assert.equal(tabs(react).props.items.length, 6)
  assert.equal(tabs(react).props.value, '30', '默认范围')
  tabs(react).props.onChange('24h')
  await react.settle()
  assert.equal(tabs(react).props.value, '24h')
  assert.equal(store[RANGE_KEY], '24h')
  assert.equal(head(react).hero, `${usageTokens(data.ranges['24h'].tokens)} Token`)
  const again = await mountUsagePage(data, { store })
  assert.equal(tabs(again.react).props.value, '24h', '重新打开时还是上次的范围')
})

test('范围里没有用量：四个比例是破折号，构成条是空的，计数是 0', async () => {
  const idle = pageOverview({ idleDays: 10 })
  assert.equal(idle.ranges['7d'].tokens, 0)
  assert.ok(idle.ranges['30'].tokens > 0)
  const { react } = await mountUsagePage(idle)
  await choose(react, '7d')
  const shown = head(react)
  assert.equal(shown.hero, '0 Token')
  assert.equal(shown.caption.replace(/ 不含 \d+ 个未计价模型$/, ''), t('usage.hero.range', { title: t('usage.chart.title.7d'), cost: '—' }))
  assert.equal(shown.legend, '缓存读取 —缓存写入 —未缓存输入 —输出 —')
  assert.deepEqual(shown.flex, [], '构成条里没有任何一段')
  assert.equal(shown.stackClass, 'dwb-us-stack dwb-us-stack-empty')
  assert.deepEqual(shown.counts.map(text => text.replace(/\D+$/, '')), ['0', '0', '0', '0', '0', '0'])
})

test('C10 A46 页面只有一组范围。历史日可看小时详情，今日和 24 小时只显示一张图', async () => {
  const { react } = await mountUsagePage(data, { store: { [DETAILS_KEY]: '1' } })
  for (const range of ['today', '24h', '7d', '30', '365', 'all']) {
    await choose(react, range)
    const [top, second] = byClass(react, 'dwb-us-chart')
    assert.equal(top.props['aria-label'], range === 'all' ? t('usage.chart.title.all', { day: data.life.first }) : t(`usage.chart.title.${range}`), range)
    assert.deepEqual(headersIn(top), [], `${range} 没有标题行`)
    assert.equal(react.all(node => node.type === 'ui.SegmentedTabs' && node.props.items.some(item => item.value === 'today')).length, 1)
    if (range === 'today' || range === '24h') assert.equal(second, undefined)
    else assert.equal(headersIn(second).length, 1)
  }
  const grid = byClass(react, 'dwb-us-hgrid')[0]
  react.fire(grid, 'onClick', { target: { closest: () => ({ dataset: { index: '0' } }) } })
  await react.settle()
  const panel = react.one(node => node.props.id === 'dwb-us-detail-panel')
  const heading = react.one(node => node.props.id === panel.props['aria-labelledby'])
  assert.ok(textOf(heading).includes(data.life.first.slice(5)))
})

const metricTabs = react => react.one(node => node.type === 'ui.SegmentedTabs' && node.props.items.some(item => item.value === 'tokens'))

test('A32 A14 跨年同月日有不同名称，早于小时存档的日期只给出合计', async () => {
  const old = '2025-11-10'
  const history = structuredClone(data)
  history.life.first = old
  history.hoursSince = '2025-11-11'
  history.year[old] = history.year[data.today]
  const { react } = await mountUsagePage(history, { store: { [DETAILS_KEY]: '1', [RANGE_KEY]: 'all' } })
  const cells = byClass(react, 'dwb-us-cell')
  assert.ok(cells[0].props['aria-label'].includes(old))
  assert.ok(cells.at(-1).props['aria-label'].includes(data.today))
  assert.ok(byClass(react, 'dwb-us-month').some(month => textOf(month).includes('2026')))
  const grid = byClass(react, 'dwb-us-hgrid')[0]
  react.fire(grid, 'onClick', { target: { closest: () => ({ dataset: { index: '0' } }) } })
  await react.settle()
  assert.ok(textOf(byClass(react, 'dwb-us-chart')[1]).includes(old))
  assert.equal(byClass(react, 'dwb-us-rcol').length, 0)
})

test('A33 C11 单币种详情、峰值和中位数都跟随指标', async () => {
  const mixed = structuredClone(data)
  mixed.life.money = { USD: 1, CNY: 7 }
  mixed.recentHours[data.today] = { 0: { money: mixed.life.money, n: 2, tokens: 10 } }
  mixed.year = { [data.today]: mixed.recentHours[data.today][0] }
  const { react } = await mountUsagePage(mixed, { store: { [DETAILS_KEY]: '1' } })
  metricTabs(react).props.onChange('c:USD')
  await react.settle()
  const title = textOf(headersIn(byClass(react, 'dwb-us-chart')[1])[0])
  assert.match(title, /\$1\.00/)
  assert.doesNotMatch(title, /¥/)
  const stats = () => byClass(react, 'dwb-us-hstats')[0].children.map(row => textOf(row.children[1]))
  assert.ok(stats().slice(3, 5).every(value => value.includes('$1.00')))
  metricTabs(react).props.onChange('n')
  await react.settle()
  assert.ok(stats().slice(3, 5).every(value => value.includes('2') && !value.includes('$')))
})

test('A26 小额和单个 Token 的顶部与半高刻度可区分', async () => {
  const little = structuredClone(data)
  little.life.first = data.today
  little.life.money = { CNY: 0.00001 }
  little.recentHours[data.today] = { 0: { money: little.life.money, n: 1, tokens: 1 } }
  const { react } = await mountUsagePage(little, { store: { [RANGE_KEY]: 'today' } })
  for (const metric of ['tokens', 'c:CNY']) {
    metricTabs(react).props.onChange(metric)
    await react.settle()
    const ticks = byClass(react, 'dwb-us-ry')[0].children.map(node => Number(textOf(node).replace('¥', '')))
    assert.deepEqual(ticks, metric === 'tokens' ? [1, 0.5, 0] : [0.00001, 0.000005, 0])
  }
})

test('A58 C2 按图例实际绘制的系列和可比较天数标注', async () => {
  const short = structuredClone(data)
  short.life.first = '2026-11-08'
  short.baselineMinDays = 2
  const { react } = await mountUsagePage(short, { store: { [RANGE_KEY]: 'today' } })
  const legend = () => byClass(react, 'dwb-us-lg')[0]?.children.map(textOf) ?? []
  assert.ok(legend().includes(t('usage.chart.band', { n: 2 })))
  await choose(react, '7d')
  assert.ok(legend().includes(t('usage.chart.perHour')))
  assert.ok(legend().includes(t('usage.chart.hit')))
  assert.ok(!legend().includes(t('usage.chart.median')))
  const idle = await mountUsagePage(pageOverview({ idleDays: 10 }), { store: { [RANGE_KEY]: 'today' } })
  assert.ok(!textOf(byClass(idle.react, 'dwb-us-lg')[0]).includes(t('usage.chart.perHour')))
})

test('A12 秋季同一日期两个 1 时带不同的可访问名称', async () => {
  const fall = structuredClone(data)
  const hours = Array.from({ length: 25 }, (_, i) => ({
    day: data.today, hour: i <= 1 ? i : i - 1,
    start: Date.parse(data.today + 'T04:00Z') + 36e5 * i, now: i === 15, future: i > 15,
    use: { tokens: 1, money: {}, n: 1 },
  }))
  fall.hourlyOverrides = { [data.today]: hours }
  const { react } = await mountUsagePage(fall, { store: { [RANGE_KEY]: 'today' } })
  const bars = byClass(react, 'dwb-us-rcol')
  assert.equal(bars.length, 25)
  assert.match(bars[1].props['aria-label'], /UTC-04:00/)
  assert.match(bars[2].props['aria-label'], /UTC-05:00/)
})

test('A12 半小时夏令时切换后，滚动窗口的时刻标签带起点分钟', async () => {
  const half = structuredClone(data)
  half.slots24 = Array.from({ length: 24 }, (_, i) => ({
    day: i < 9 ? '2026-11-09' : data.today, hour: (15 + i) % 24, minute: i < 9 ? 30 : 0,
    now: i === 23, future: false, use: { tokens: 1, money: {}, n: 1 },
  }))
  const { react } = await mountUsagePage(half, { store: { [RANGE_KEY]: '24h' } })
  assert.match(byClass(react, 'dwb-us-rcol')[0].props['aria-label'], /15:30/)
  assert.match(textOf(byClass(react, 'dwb-us-rx')[0]), /15:30/)
})

test('A14 仅有当日总计时，打开历史详情不会伪造零值小时', async () => {
  const sparse = structuredClone(data)
  delete sparse.recentHours[data.today]
  const { react } = await mountUsagePage(sparse, { store: { [DETAILS_KEY]: '1' } })
  const detail = byClass(react, 'dwb-us-chart')[1]
  assert.ok(textOf(detail).includes(usageTokens(sparse.year[data.today].tokens)))
  assert.equal(byClass(react, 'dwb-us-rcol').length, 0)
})

test('没有选中时第一张图下面的数字：去掉合计 token、费用和模型请求，其余保留', async () => {
  const { react } = await mountUsagePage(data)
  const expected = {
    today: ['usage.chart.vsMedian', 'usage.chart.activeHours', 'usage.chart.peakHour'],
    '24h': ['usage.chart.vsMedian', 'usage.chart.activeHours', 'usage.chart.peakHour'],
    '7d': ['usage.life.active', 'usage.chart.activeHours', 'usage.chart.medianHour', 'usage.chart.peakHour'],
    30: ['usage.life.active', 'usage.life.streak', 'usage.life.longest', 'usage.life.median', 'usage.life.peak', 'usage.life.busy'],
    365: ['usage.life.active', 'usage.life.streak', 'usage.life.longest', 'usage.life.median', 'usage.life.peak', 'usage.life.busy'],
    all: ['usage.life.active', 'usage.life.streak', 'usage.life.longest', 'usage.life.median', 'usage.life.peak', 'usage.life.busy'],
  }
  for (const [range, keys] of Object.entries(expected)) {
    await choose(react, range)
    assert.deepEqual(factNames(react), keys.map(key => t(key)), range)
    const fit = byClass(react, 'dwb-us-hstats')[0].props['data-fit']
    assert.equal(fit, keys.length, `${range} 列数跟着项数走`)
    for (const dropped of ['usage.chart.cumulative', 'usage.metric.cost', 'usage.metric.requests']) assert.equal(factNames(react).includes(t(dropped)), false, `${range} 不再写${t(dropped)}`)
  }
})

test('选中一根柱子：数字不变（仍含 token、费用、模型请求），换范围后选中清掉', async () => {
  const { react } = await mountUsagePage(data)
  await choose(react, '7d')
  const bars = byClass(react, 'dwb-us-rbars')[0]
  const index = 7 * 24 - 12
  react.fire(bars, 'onClick', { target: { closest: () => ({ dataset: { index: String(index) }, disabled: false }) } })
  await react.settle()
  assert.deepEqual(factNames(react).slice(0, 3), [t('usage.metric.tokens'), t('usage.metric.cost'), t('usage.metric.requests')])
  assert.equal(factNames(react).length, 7, '这一小时有请求，多一项缓存命中')
  assert.equal(factNames(react).at(-1), t('usage.chart.hit'))
  assert.equal(byClass(react, 'dwb-us-factlabel').length, 1)
  await choose(react, 'today')
  assert.equal(byClass(react, 'dwb-us-factlabel').length, 0)
  assert.equal(factNames(react).length, 3)
})

test('换范围的那一次渲染里就没有旧的选中：从页面顶部的标签换', async () => {
  for (const which of ['页面顶部']) {
    const { react, client } = await mountUsagePage(data)
    const stats = client.get('usagePickStats')
    const seen = []
    client.set('usagePickStats', (...args) => { seen.push(args[2]); return stats(...args) })
    await choose(react, '7d')
    const bars = byClass(react, 'dwb-us-rbars')[0]
    react.fire(bars, 'onClick', { target: { closest: () => ({ dataset: { index: '150' }, disabled: false }) } })
    await react.settle()
    assert.ok(seen.includes('7d'), '选中后第一张图下面显示了这根柱子的数字')
    seen.length = 0
    tabs(react).props.onChange('today')
    await react.settle()
    assert.deepEqual(seen, [], `${which} 标签：新范围的任何一次渲染都不再算旧选中的数字`)
    assert.equal(byClass(react, 'dwb-us-factlabel').length, 0)
  }
})

const sideSection = (react, key) => react.all(node => node.type === 'section' && node.children[0]?.type === 'h5' && textOf(node.children[0]).startsWith(t(key)))[0]
const rowsOf = section => section.children.filter(child => typeof child !== 'string' && child.props.className?.startsWith('dwb-us-kv')).map(textOf)

test('左栏的模型和工作区跟着范围：数字、条和行来自所选范围，「全部」是累计', async () => {
  const { react } = await mountUsagePage(data)
  for (const range of ['today', '7d', '30', 'all']) {
    await choose(react, range)
    const scoped = range === 'all' ? data : data.ranges[range]
    const models = sideSection(react, 'usage.models')
    const workspaces = sideSection(react, 'usage.workspaces')
    assert.equal(textOf(models.children[0]), `模型 ${scoped.models.length}`, range)
    assert.deepEqual(rowsOf(models), scoped.models.map(model => `${model.n}${(model.p * 100).toFixed(1)}%`), range)
    assert.equal(textOf(workspaces.children[0]), `工作区 ${scoped.workspaces.length}`, range)
    assert.deepEqual(rowsOf(workspaces), scoped.workspaces.slice(0, 5).map(ws => `${ws.n}${(ws.p * 100).toFixed(1)}%`), range)
  }
  await choose(react, 'today')
  assert.equal(rowsOf(sideSection(react, 'usage.models')).some(row => row.startsWith('gemini')), false, '今日没有只出现在更早日子里的模型')
  await choose(react, 'all')
  assert.equal(rowsOf(sideSection(react, 'usage.models')).some(row => row.startsWith('gemini')), true)
  assert.equal(rowsOf(sideSection(react, 'usage.workspaces')).some(row => row.startsWith('legacy-tool')), true)
})

test('C15 所选范围无用量时，模型和工作区合并为空状态，不画空条', async () => {
  const { react } = await mountUsagePage(pageOverview({ idleDays: 10 }))
  await choose(react, '7d')
  for (const key of ['usage.models', 'usage.workspaces']) assert.ok(!sideSection(react, key))
  assert.equal(react.all(node => node.type === 'p' && textOf(node).includes('用量')).length, 1)
  await choose(react, '30')
  assert.ok(sideSection(react, 'usage.models'))
  assert.ok(sideSection(react, 'usage.workspaces'))
})

test('缓存写入占六成时按总 token 计算四项比例', async () => {
  const sample = structuredClone(data)
  for (const summary of [sample.life, ...Object.values(sample.ranges)]) Object.assign(summary, { rd: 2000, input: 1000, wr: 6000, out: 1000, tokens: 10000 })
  const { react } = await mountUsagePage(sample)
  assert.equal(head(react).legend, '缓存读取 20.0%缓存写入 60.0%未缓存输入 10.0%输出 10.0%')
  react.unmount()
})

/** 用真实计价和分桶结果挂载图表，更新概览时保留同一个组件。 */
function chartSnapshot(now, timeZone, times, inputPrice = 1) {
  const config = parseUsageConfig({ timeZone, prices: [{ pattern: '^sample$', cur: 'CNY', off: [inputPrice, 0, 0] }] })
  const rows = times.map((time, i) => ({ t: time, s: 'test', m: 'sample', p: 'p', kind: 'main', turn: i, input: 1, prompt: 1, hit: 0, rd: 0, wr: 0, out: 0 }))
  return buildOverview([{ session: { s: 'test' }, rows, tools: [], retryLog: [], turnEnds: [] }], config, { now })
}

test('F01 纽约回拨日选第 25 根柱后跨日刷新，首屏不再引用失效小时', async context => {
  const now = Date.parse('2026-11-01T23:40:00-05:00'), next = now + 36e5
  const snapshot = at => chartSnapshot(at, 'America/New_York', [now, next])
  let current = snapshot(now)
  const { react } = await mountUsagePage(current, { store: { [RANGE_KEY]: 'today' }, rmbData: () => current })
  context.after(() => react.unmount())
  assert.equal(byClass(react, 'dwb-us-rcol').length, 25)
  react.fire(byClass(react, 'dwb-us-rbars')[0], 'onClick', { target: { closest: () => ({ dataset: { index: '24' } }) } })
  await react.settle()
  assert.match(textOf(byClass(react, 'dwb-us-factlabel')[0]), /2026-11-01.*23/)
  current = snapshot(next)
  react.fire(byClass(react, 'dwb-us-refresh')[0], 'onClick')
  await react.settle()
  const bars = byClass(react, 'dwb-us-rcol')
  assert.equal(bars.length, 24)
  assert.match(bars[0].props['aria-label'], /2026-11-02/)
  assert.equal(bars.some(bar => bar.props['aria-pressed']), false)
  assert.equal(byClass(react, 'dwb-us-factlabel').length, 0)
})

test('F01 小时下标仍有效时，快照更新的第一次提交也不能混用旧日期和新数值', async context => {
  const now = Date.parse('2026-11-01T10:30Z'), next = now + 86400e3
  const snapshot = at => chartSnapshot(at, 'UTC', [now, next])
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { document: createWindow() })
  const { react } = client
  context.after(() => react.unmount())
  const labels = []
  const Chart = client.get('UsageCharts')
  function Screen({ data }) {
    react.React.useLayoutEffect(() => { labels.push(byClass(react, 'dwb-us-factlabel').map(textOf)) })
    return react.React.createElement(Chart, { data, t, range: 'today', clearRef: {}, isPageActive: () => true })
  }
  react.mount(react.React.createElement(Screen, { data: snapshot(now) }))
  react.fire(byClass(react, 'dwb-us-rbars')[0], 'onClick', { target: { closest: () => ({ dataset: { index: '10' } }) } })
  await react.settle()
  assert.ok(byClass(react, 'dwb-us-factlabel').length)
  labels.length = 0
  react.update(react.React.createElement(Screen, { data: snapshot(next) }))
  assert.deepEqual(labels[0], [])
})

test('F08 每百万输入单价 1e-96 时切到费用仍可渲染，三档刻度能区分', async context => {
  const now = Date.parse('2026-12-20T10:10Z')
  const { react } = await mountUsagePage(chartSnapshot(now, 'UTC', [now], 1e-96), { store: { [RANGE_KEY]: 'today' } })
  context.after(() => react.unmount())
  metricTabs(react).props.onChange('c:CNY')
  await react.settle()
  const labels = byClass(react, 'dwb-us-ry')[0].children.map(textOf)
  assert.equal(new Set(labels).size, 3)
  assert.deepEqual(labels.map(label => Number(label.replace('¥', ''))), [1e-102, 5e-103, 0])
  assert.ok(labels.every(label => label.length < 16))
})
