import test from 'node:test'
import assert from 'node:assert/strict'
import { pageOverview } from './fixtures/usage/page-data.mjs'
import { mountUsagePage, USAGE_EN, USAGE_ZH } from './usage-page-harness.mjs'
import { textOf } from './react-harness.mjs'
import { usageCardToday, usageVerdict } from '../src/client/usage-model.js'
import { usageBarView } from '../src/client/usage-charts.js'
import { buildOverview } from '../lib/usage-overview.js'
import { parseUsageConfig } from '../lib/usage-config.js'

const cls = (react, name) => react.all(node => node.props.className?.split(' ').includes(name))
const page = async (t, data, options = {}) => {
  const { react } = await mountUsagePage(data, options)
  t.after(() => react.unmount())
  return react
}
const empty = () => pageOverview({ idleDays: 70 })
const quota = { queriedAt: new Date(2020, 10, 11, 10, 5).getTime(), providers: [{ id: 'plan', name: 'Plan', state: 'ok', windows: [{ key: '5h', percent: 44 }] }] }
const content = react => textOf(cls(react, 'dwb-us-page')[0])
const verdict = react => cls(react, 'dwb-us-verdict').map(textOf).join('')

const now = Date.parse('2026-12-24T10:30:00+08:00')
const at = (daysAgo, hour = 9) => now - daysAgo * 86400e3 + (hour - 10.5) * 36e5
const sixDays = { 1: 15, 3: 17, 5: 19, 8: 21, 11: 23, 14: 25 }
const daily = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [i + 1, 10 + i % 7]))
const volume = ['token', 'c', 'req']
const volumes = data => data.vitals.filter(v => volume.includes(v.key))
function requests(plan, s = 'a', hour = 9) {
  return Object.entries(plan).flatMap(([back, count]) => Array.from({ length: count }, (_, i) => ({
    s, m: 'model', p: 'provider', kind: 'main', t: at(back, hour) + i, turn: i, input: 1000, prompt: 1000, rd: 0, wr: 0, out: 0, hit: 0,
  })))
}
function overview(rows, { config, ...extra } = {}) {
  const options = parseUsageConfig({ timeZone: 'Asia/Shanghai', prices: [{ pattern: '^model', cur: 'CNY', off: [1, 0, 0] }], ...config })
  return buildOverview([{ session: { s: 'a', preset: 'whale' }, rows, tools: [], retryLog: [], turnEnds: [], ...extra },
    { session: { s: 'b', preset: 'other' }, rows: requests(daily, 'b'), tools: [], retryLog: [], turnEnds: [] },
  ], options, { now, group: 'whale' })
}

for (const [name, history, count, anomalies] of [
  ['第二天使用，昨天 10 次，今天 11 次', { 1: 10 }, 11, []],
  ['两周内用过 3 天，每天 20 次，今天 1 次', { 3: 20, 7: 20, 14: 20 }, 1, []],
  ['两周内用过 6 天，每天 15–25 次，今天 20 次', sixDays, 20, []],
  ['两周内用过 6 天，每天 15–25 次，今天 200 次', sixDays, 200, volume],
  ['每天使用 10–16 次，今天 15 次', daily, 15, []],
  ['每天使用 10–16 次，今天 80 次', daily, 80, volume],
]) {
  test('用量基线 · ' + name, () => {
    const data = overview(requests({ ...history, 0: count }))
    const n = Object.keys(history).length
    const card = usageCardToday(data)
    assert.deepEqual(data.vitals.filter(v => v.anomaly).map(v => v.key), anomalies)
    assert.deepEqual(card.anomalies, anomalies)
    assert.equal(card.bad, anomalies.length)
    assert.equal(usageVerdict(volumes(data)).ok, n < 5 ? 0 : 3 - anomalies.length)
    for (const v of volumes(data)) {
      assert.equal(v.n, n)
      assert.equal(v.z == null, n < 5)
      const metric = { token: 'tokens', c: 'c:CNY', req: 'n' }[v.key]
      for (const kind of ['today', 'day', '24h']) {
        const chart = usageBarView(data, kind, data.today, metric)
        if (n < 5) assert.equal(chart.base, null)
        else {
          const point = chart.base[chart.last]
          assert.deepEqual([point.n, point.m], [n, v.key === 'c' ? v.m.CNY : v.m], kind)
        }
      }
    }
  })
}

test('用量基线 · 平时只在晚上使用，今天上午发出 1 次请求不标异常', () => {
  const data = overview([...requests(daily, 'a', 21), ...requests({ 0: 1 })])
  assert.equal(usageVerdict(data.vitals).bad, 0)
  assert.deepEqual(volumes(data).map(v => v.z), [null, null, null])
  for (const kind of ['today', '24h']) {
    const chart = usageBarView(data, kind, data.today, 'n')
    assert.deepEqual([chart.base[chart.last].n, chart.base[chart.last].m], [14, 0])
  }
})

test('用量基线 · 历史没有重试，今天重试 1 次仍标异常', () => {
  const data = overview(requests({ 1: 10, 0: 11 }), { retryLog: [{ s: 'a', p: 'provider', t: at(0) }] })
  assert.deepEqual(usageCardToday(data).anomalies, ['retry'])
  const retry = data.vitals.find(v => v.key === 'retry')
  assert.deepEqual([retry.z, retry.anomaly], [null, true])
})

test('用量基线 · 首次使用的模型占今日用量的一半，历史按零计，不标异常', () => {
  const data = overview([...requests({ ...sixDays, 0: 10 }), ...requests({ 0: 10 }).map(r => ({ ...r, m: 'model-new' }))])
  const model = data.breakdown.models.find(r => r.name === 'model-new')
  assert.equal(model.todayTokens, data.ranges.today.tokens / 2)
  assert.deepEqual([model.baselineN, model.median, model.z, model.anomaly], [6, 0, null, false])
})

test('用量基线 · 自定义门槛只统计范围内的主请求日，明细缺项按零计', () => {
  const rows = requests({ 0: 20, 1: 3, 4: 4, 6: 6, 15: 200 })
  rows.push({ ...rows[0], kind: 'compaction', t: at(5) }, { ...rows[0], kind: 'attempt', t: at(7) })
  const tools = [0, 1, 4, 5].map(day => ({ s: 'a', name: 'read', t: at(day), tok: day ? 10 : 200, ms: 1 }))
  for (const baselineMinDays of [3, 4]) {
    const data = overview(rows, { tools, config: { baselineMinDays } })
    const enough = baselineMinDays === 3
    assert.equal(data.baselineMinDays, baselineMinDays)
    for (const v of volumes(data)) assert.deepEqual([v.n, v.anomaly, v.z != null], [3, enough, enough])
    for (const dimension of Object.values(data.breakdown)) assert.equal(dimension[0].baselineN, 3)
    assert.equal(data.breakdown.models[0].anomaly, enough)
    assert.equal(data.breakdown.tools[0].anomaly, false, '工具的 MAD 为零')
    assert.equal(usageBarView(data, 'today', data.today, 'n').base != null, enough)
  }
})

test('用量基线 · 顶栏、监控和侧边栏提示只列可判断的指标', async t => {
  for (const [plan, summary, names, medianLines] of [
    [{ 0: 1 }, '暂无可比指标', [], 0],
    [{ 1: 10, 0: 11 }, '3 项指标正常', [], 0],
    [{ ...sixDays, 0: 20 }, '6 项指标正常', [], 1],
    [{ ...sixDays, 0: 200 }, '3 项异常 · 3 项指标正常', ['Token', '估算费用', '模型请求'], 1],
  ]) {
    const data = overview(requests(plan))
    const { react, client } = await mountUsagePage(data, { store: { 'dsh-workbench.usage.range': 'today' } })
    t.after(() => react.unmount())
    assert.equal(verdict(react), summary)
    const monitor = cls(react, 'dwb-us-mr')
    assert.equal(monitor.filter(row => row.props.className.includes('hot')).length, names.length)
    const token = monitor.find(row => textOf(row).startsWith('Token'))
    assert.equal(react.all(node => node.type === 'line' && token.contains(node)).length, medianLines)
    const notice = client.get('usageCardRows')({ today: usageCardToday(data) }).find(row => row.key === 'bad')
    assert.equal(notice?.tip.split('\n')[0] ?? '', names.join('、'))
  }
})

test('A16 工具和重试记录不依赖 Token 合计，空态也保留余额和故障说明', async t => {
  const data = empty()
  Object.assign(data.life, { tools: 1, retries: 1, hasRecords: true })
  data.toolTab = [{ name: 'listFiles', tok: 0, calls: 1, err: 0 }]
  data.toolN = 1
  const active = await page(t, data, { quota })
  assert.match(content(active), /listFiles/)
  assert.equal(cls(active, 'dwb-us-state').length, 0)
  const idle = await page(t, empty(), { quota })
  assert.match(content(idle), /44%/)
  assert.equal(cls(idle, 'dwb-us-state').length, 1)
})

test('A17 无观测和无基线都不能计入正常，真实零仍可比较', () => {
  assert.equal(usageVerdict([{ key: 'ttft', n: 7, x: null, m: 2 }, { key: 'req', n: 0, x: 8, m: null },
    { key: 'c', x: {}, m: {}, n: 14 }, { key: 'retry', n: 7, x: 0, m: 0 }]).ok, 1)
})

test('A17 A53 全部会话读取失败时只列已知故障，标明全库范围', async t => {
  const react = await page(t, { ...empty(), unreadable: 3 })
  assert.doesNotMatch(verdict(react), /正常/)
  assert.match(cls(react, 'dwb-us-mr').map(textOf).join(''), /所有范围/)
})

test('A18 A19 首 Token 注明有效样本数，今日未完成数不归到重试区间', async t => {
  const data = pageOverview()
  Object.assign(data.todayInfo, { reqs: 2, ttftN: 1, ttft90: 9, why: { LIMIT: 1 }, errorTurns: 1, abortedTurns: 0, firstHm: '10:10', lastHm: '10:10' })
  for (const item of data.vitals) item.anomaly = ['retry', 'ttft'].includes(item.key)
  const react = await page(t, data)
  const notes = cls(react, 'dwb-us-mr').map(textOf)
  assert.match(notes.find(text => text.includes('LIMIT')), /今日.*1/)
  assert.match(notes.find(text => text.includes('p90')), /n = 1\D/)
})

test('A20 启用额度遇整次接口故障，仍可查看带日期的旧额度，恢复后撤下故障', async t => {
  let failed = false
  const react = await page(t, empty(), { quota: () => failed ? Response.json({}, { status: 500 }) : Response.json(quota) })
  const refresh = async () => { react.fire(cls(react, 'dwb-us-refresh')[0], 'onClick'); await react.settle() }
  failed = true
  await refresh()
  assert.match(verdict(react), /1/)
  assert.match(content(react), /44%/)
  assert.match(content(react), /2020-11-11/)
  assert.equal(cls(react, 'dwb-us-mr').length, 1)
  failed = false
  await refresh()
  assert.equal(cls(react, 'dwb-us-mr').length, 0)
  assert.doesNotMatch(content(react), /2020-11-11/)
})

test('A20 首次接口失败和功能关闭、未配置三种结果分开', async t => {
  for (const [value, count] of [[undefined, 0], [{ providers: [] }, 0], [() => Response.json({}, { status: 500 }), 1]]) {
    assert.equal(cls(await page(t, empty(), { quota: value }), 'dwb-us-mr').length, count)
  }
})

test('A52 旧额度跨年带日期，失败的套餐在空态也有说明', async t => {
  const react = await page(t, empty(), { quota: { providers: [{ id: 'p', name: 'Plan', state: 'unreachable', stale: true, queriedAt: quota.queriedAt }] } })
  assert.match(content(react), /2020-11-11 10:05/)
})

test('A28 A44 提供方长窗口可分段，异常名称仍保留重试、失败的具体日期', async t => {
  const data = pageOverview()
  const ticks = Array.from({ length: 365 }, (_, i) => ({
    d: new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10), n: 1, f: +(i === 27 || i === 28), bad: +(i === 28),
  }))
  data.windowN = 365
  data.status = [{ ...data.status[0], ticks }]
  const react = await page(t, data)
  const bar = cls(react, 'dwb-us-ticks')[0]
  assert.match(bar.props['aria-label'], /2025-01-28.*重试/)
  assert.match(bar.props['aria-label'], /2025-01-29.*失败/)
  assert.ok(bar.children.length <= 31)
  assert.ok(bar.children.some(n => n.props.className.includes('bad')))
})

test('A29 没有重试也能看到失败轮次，且注明成功率的分母', async t => {
  const data = pageOverview()
  data.status = [{ ...data.status[0], req: 1, fails: 0, ok: 1, errorTurns: 1, turnsAll: 1 }]
  const react = await page(t, data)
  assert.match(textOf(cls(react, 'dwb-us-pr')[0]), /1\s*\/\s*1/)
  assert.match(content(react), /请求.*重试.*总数/)
})

test('A47 同名卡片依靠工作区和标识区分，原生按钮打开对应会话', async t => {
  const data = pageOverview()
  data.topSes = ['api', 'docs'].map((ws, i) => ({ ...data.topSes[0], title: null, deleted: false, ws, id: 'session-' + i }))
  const opened = []
  const react = await page(t, data, { before: client => { client.get('usageCtx').uiWorkspace.openSession = id => opened.push(id) } })
  const cards = cls(react, 'dwb-us-card')
  assert.equal(new Set(cards.map(n => n.props['aria-label'])).size, 2)
  assert.ok(cards.every(node => node.type === 'button'))
  react.fire(cards[1], 'onClick')
  assert.deepEqual(opened, ['session-1'])
})

test('零用量不画色段，模型构成条与前五项和合计行一致', async t => {
  const data = pageOverview()
  const models = Array.from({ length: 75 }, (_, i) => ({ n: 'model' + i, v: 1, p: 1 / 75 }))
  Object.assign(data.ranges['30'], { input: 0, rd: 0, wr: 0, out: 75, tokens: 75, models })
  const react = await page(t, data)
  const [head, model] = cls(react, 'dwb-us-stack')
  assert.equal(head.children.length, 1)
  assert.equal(model.children.length, 6)
  assert.match(model.props['aria-label'], /70.*93\.3%/)
  assert.doesNotMatch(model.props['aria-label'], /model74/)
  assert.doesNotMatch(textOf(cls(react, 'dwb-us-side')[0]), /model74/)
})

test('A15 C8 未知工作区仍有名称，工具有调用无失败显示 0，未调用写破折号', async t => {
  const data = pageOverview()
  data.ranges['30'].workspaces = [{ n: null, p: 1 }]
  data.toolTab = [{ name: 'read', calls: 2, err: 0, tok: 0 }, { name: 'write', calls: 0, err: 0, tok: 0 }]
  const react = await page(t, data)
  const tools = cls(react, 'dwb-us-tg').slice(1)
  assert.deepEqual(tools.map(row => textOf(row.children[2])), ['0', '—'])
  assert.match(textOf(cls(react, 'dwb-us-side')[0]), /未知100/)
})

test('A17 C8 有历史但今日无任何观测，顶部不报正常，监控费用和偏离未知', async t => {
  const data = pageOverview({ idleDays: 10 })
  const react = await page(t, data, { store: { 'dsh-workbench.usage.range': 'today' } })
  assert.doesNotMatch(verdict(react), /正常|异常/)
  assert.match(textOf(cls(react, 'dwb-us-head')[0]), /估算费用\s*—/)
  for (const row of cls(react, 'dwb-us-mr').slice(1)) {
    assert.ok(/^—+$/.test(textOf(row.children[3])))
    if (textOf(row).startsWith('估算费用')) assert.ok(/^—+$/.test(textOf(row.children[1])))
  }
})

const cachedQuota = {
  queriedAt: new Date(2026, 11, 19, 12).getTime(),
  providers: [
    { id: 'q', name: 'Example', state: 'unreachable', stale: true, queriedAt: new Date(2025, 10, 5, 1).getTime(), windows: [{ key: 'week', percent: 88 }] },
    { id: 'p', name: 'Other', state: 'ok', queriedAt: new Date(2026, 11, 19, 11, 53).getTime(), windows: [{ key: '5h', percent: 41 }] },
    { id: 'deepseek-official', name: 'DeepSeek', state: 'rate-limited', stale: true, queriedAt: new Date(2025, 10, 4, 9).getTime(), balances: [{ currency: 'CNY', total: '98' }] },
  ],
}
function verifyCachedReadings(text) {
  assert.match(text, /88%/)
  assert.match(text, /41%/)
  assert.match(text, /¥98\.00/)
  assert.match(text, /Example.*无法连接.*2025-11-05 01:00/)
  assert.match(text, /DeepSeek.*频繁.*2025-11-04 09:00/)
  assert.match(text, /Other.*12-19 11:53/)
  assert.doesNotMatch(text, /显示 12-19 12:00/)
}

test('F03 已过期的套餐与余额在整体读取失败后保留各自时间，整体故障仅计一项', async t => {
  t.mock.method(Date, 'now', () => new Date(2026, 11, 20).getTime())
  let unavailable = false
  const react = await page(t, empty(), { quota: () => unavailable ? Response.json({}, { status: 500 }) : Response.json(cachedQuota) })
  assert.match(verdict(react), /^2\D/)
  assert.match(content(react), /2025-11-05 01:00/)
  unavailable = true
  for (let i = 0; i < 2; i++) {
    react.fire(cls(react, 'dwb-us-refresh')[0], 'onClick')
    await react.settle()
    assert.match(verdict(react), /^1\D/)
    assert.equal(cls(react, 'dwb-us-mr').length, 1)
    verifyCachedReadings(content(react))
  }
})

test('F03 速览在整体失败后按套餐和余额的原始读数标记时间', async t => {
  t.mock.method(Date, 'now', () => new Date(2026, 11, 20).getTime())
  const { react, client } = await mountUsagePage(empty())
  t.after(() => react.unmount())
  const previous = client.get('usageBalanceBlock')(cachedQuota, null)
  const block = client.get('usageNextBalance')(previous, { failed: true })
  const lines = client.get('usageCardRows')({ today: null, extra: { block } })
  verifyCachedReadings(lines.map(row => row.label + (row.value ?? row.parts?.map(p => p.text).join('') ?? '')).join(' '))
})

test('F03 整体时间与余额成功时间不同，余额沿用上次成功读数', async t => {
  t.mock.method(Date, 'now', () => new Date(2026, 11, 20).getTime())
  const source = { ...cachedQuota, providers: [{ ...cachedQuota.providers[2], state: 'ok', stale: false }] }
  const react = await page(t, empty(), { quota: path => path.includes('refresh=1') ? Response.json({}, { status: 500 }) : Response.json(source) })
  react.fire(cls(react, 'dwb-us-refresh')[0], 'onClick')
  await react.settle()
  assert.match(content(react), /DeepSeek.*2025-11-04 09:00/)
  assert.doesNotMatch(content(react), /显示 12-19 12:00/)
})

test('模型与工作区只列前五，剩余按原始占比相加，工具保留八条', async t => {
  const data = pageOverview()
  data.ranges['30'].models = Array.from({ length: 57 }, (_, i) => ({ n: 'm-' + i, v: 1, p: 1 / 57 }))
  data.ranges['30'].workspaces = [17, 16, 15, 14, 13, 13, 12].map((v, i) => ({ n: 'w-' + i, v, p: v / 100 }))
  data.toolTab = Array.from({ length: 8 }, (_, i) => ({ name: 'tool-' + i, calls: 1, err: 0, tok: 42 }))
  data.toolN = data.toolTab.length
  for (const dictionary of [USAGE_ZH, USAGE_EN]) {
    const react = await page(t, data, { dictionary })
    for (const [key, prefix, count, left, share] of [['models', 'm-', 57, 52, '91.2%'], ['workspaces', 'w-', 7, 2, '25.0%']]) {
      const title = dictionary['usage.' + key]
      const section = react.one(node => node.type === 'section' && node.children[0]?.type === 'h5' && textOf(node.children[0]).startsWith(title))
      assert.ok(textOf(section.children[0]).includes(String(count)))
      const rows = cls(react, 'dwb-us-kv').filter(n => section.contains(n))
      assert.equal(rows.length, 6)
      for (let i = 0; i < 5; i++) assert.ok(textOf(rows[i]).startsWith(prefix + i))
      const last = rows.at(-1)
      assert.match(textOf(last), dictionary === USAGE_ZH ? /其余/ : /more/i)
      assert.ok(textOf(last).includes(String(left)))
      assert.equal(textOf(last.children.at(-1)), share)
    }
    assert.equal(cls(react, 'dwb-us-tg').length - 1, 8)
  }
})

test('恰好五条时不增加其余行', async t => {
  const data = pageOverview()
  for (const key of ['models', 'workspaces']) data[key] = Array.from({ length: 5 }, (_, i) => ({ n: key + i, v: 1, p: .2 }))
  const react = await page(t, data, { store: { 'dsh-workbench.usage.range': 'all' } })
  const side = textOf(cls(react, 'dwb-us-side')[0])
  assert.match(side, /models4/)
  assert.match(side, /workspaces4/)
  assert.doesNotMatch(side, /其余/)
})
