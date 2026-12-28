/** 统计日与本机日不同时，页面分组和速览卡片仍以概览的日界为准。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { loadClient, textOf, createWindow } from './react-harness.mjs'
import { mountUsagePage, usageTranslator } from './usage-page-harness.mjs'
import { buildOverview, buildCost } from '../lib/usage-overview.js'
import { parseUsageConfig } from '../lib/usage-config.js'
import { pageOverview } from './fixtures/usage/page-data.mjs'

const day = 86400e3
const start = Date.parse('2026-11-10T00:00:00+05:45')
const groups = ['all', 'whale', 'other'].map(id => ({ id, sessions: 1 }))
const snapshot = (data, date, since) => ({ ...data, groupsAvailable: groups, today: date, todayStart: since, tomorrowStart: since + day, timeZone: 'Asia/Kathmandu' })
const tabs = react => react.one(n => n.props.items?.[0]?.id === 'dwb-us-scope-all')
const select = async (react, id) => { tabs(react).props.onChange(id); await react.settle() }

for (const cached of [true, false]) {
  test('A11 统计日切换后不再显示昨天的分组数字，目标组' + (cached ? '已经缓存' : '首次读取'), async t => {
    let now = start + day - 1000
    t.mock.method(Date, 'now', () => now)
    const data = pageOverview()
    const yesterday = snapshot(data, '2026-11-10', start)
    const today = snapshot(pageOverview({ idleDays: 1 }), '2026-11-11', start + day)
    const { react } = await mountUsagePage(yesterday, {
      store: { 'dsh-workbench.usage.range': 'today' },
      overview: async () => Response.json(now < start + day ? yesterday : today),
    })
    t.after(() => react.unmount())
    const value = () => textOf(react.one(n => n.props.className === 'dwb-us-hero'))
    assert.doesNotMatch(value(), /^0 /)
    if (cached) await select(react, 'other')
    now += 2000
    if (!cached) await select(react, 'other')
    await select(react, 'all')
    assert.match(value(), /^0 /)
  })
}

function source(initial) {
  const listeners = new Set()
  let value = initial
  return {
    getSnapshot: () => value,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    publish(next) { value = next; for (const listener of listeners) listener() },
  }
}

function usageFeatures() {
  const state = source(true)
  return { has: id => id === 'usage' || (id === 'quota' && state.getSnapshot()), subscribe: state.subscribe, quota: state.publish }
}

async function mountGlance(t, { fetch, pinned = true, active = false }) {
  const window = createWindow()
  window.localStorage = { getItem: key => key.endsWith('.expanded') && pinned ? '1' : null, setItem() {} }
  const document = { ...createWindow(), visibilityState: 'visible', hasFocus: () => true }
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { window, document, fetch })
  const sessionStatus = source(new Map())
  const layout = { panelInfo: source({ activePanelId: active ? 'dsh-workbench-usage' : null }) }
  const features = usageFeatures()
  client.set('usageCtx', { layout, uiSession: { sessionStatus } })
  client.set('usageT', usageTranslator())
  client.set('usageStore', features)
  const { react } = client
  t.after(() => react.unmount())
  const card = wide => react.React.createElement(client.get('UsageCard'), { wide })
  react.mount(card(true))
  await react.settle()
  return { window, document, react, client, features, sessionStatus, setWide: wide => react.update(card(wide)) }
}

test('A13 速览官方分项和自动跨日更新使用同一统计日起点', async t => {
  let now = start + day - 1000
  t.mock.method(Date, 'now', () => now)
  const digests = dailyRows([officialUsage(now, 12), officialUsage(start + day, 34)])
  const config = officialConfig('Asia/Kathmandu')
  const { window, react } = await mountGlance(t, { fetch: async url => {
    if (url.includes('quota.overview')) return Response.json(officialQuota)
    if (!url.includes('usage.overview')) return Response.json({}, { status: 404 })
    return Response.json(buildOverview(digests, config, { now }))
  } })
  assert.deepEqual(glanceCosts(react), ['¥12.00', '¥12.00'])
  now += 2000
  window.dispatchEvent({ type: 'focus' })
  await react.settle()
  assert.deepEqual(glanceCosts(react), ['¥34.00', '¥34.00'])
})

test('A22 A51 速览区分未知和 0%，仅把统计偏离列入指标计数', async t => {
  const quota = { providers: [{ id: 'p', name: 'P', state: 'ok', windows: [{ key: '5h' }, { key: 'week', percent: 0 }] }] }
  const { react } = await mountGlance(t, { fetch: async url => Response.json(url.includes('quota') ? quota : { vitals: [{ key: 'token', anomaly: true, x: 1 }] }) })
  const row = react.one(n => n.props.className === 'dwb-us-glance-row' && textOf(n).startsWith('P'))
  assert.match(textOf(row), /—.*0%/)
  const label = react.one(n => n.props.className === 'dwb-us-glance-main').props['aria-label']
  assert.match(label, /5 小时 —/)
  assert.match(label, /1 项指标异常/)
})

test('A54 悬停、固定和返回会话三个操作状态可区分', async t => {
  const { react } = await mountGlance(t, { pinned: false, active: true, fetch: async () => Response.json({ vitals: [], providers: [] }) })
  const toggle = () => react.one(n => n.props.className === 'dwb-us-glance-toggle')
  react.fire(react.one(n => n.props.className === 'dwb-us-glance'), 'onMouseEnter')
  await react.settle()
  assert.equal(toggle().props['aria-expanded'], true)
  assert.equal(toggle().props['aria-pressed'], false)
  react.fire(toggle(), 'onClick')
  await react.settle()
  assert.equal(toggle().props['aria-pressed'], true)
  assert.match(react.one(n => n.props.className === 'dwb-us-glance-main').props['aria-label'], /返回/)
})

test('C8 统计日内无请求，速览不把费用写成免费', async t => {
  const data = pageOverview({ idleDays: 10 })
  const { react } = await mountGlance(t, { fetch: async url => Response.json(url.includes('quota') ? { providers: [] } : data) })
  const row = react.one(n => n.props.className === 'dwb-us-glance-row' && textOf(n).startsWith('估算费用'))
  assert.equal(textOf(row.children[1]), '—')
})

const officialQuota = { providers: [{ id: 'deepseek-official', name: 'DeepSeek', state: 'ok', balances: [{ currency: 'CNY', total: '88' }] }] }

test('用量主页停用额度后立即清除余额与故障，重新启用补读且不再为旧查询对账', async t => {
  const features = usageFeatures(), delayed = Promise.withResolvers(), calls = []
  let reads = 0, onSettings
  const { react } = await mountUsagePage(pageOverview({ idleDays: 70 }), {
    before(client) {
      client.set('usageStore', features)
      client.get('usageCtx').remote = { $on(event, listener) {
        if (event === 'settings/document-updated') onSettings = listener
        return () => { onSettings = undefined }
      } }
    },
    fetchCalls: calls,
    quota: () => {
      if (++reads === 2) return delayed.promise
      return Response.json(reads === 1 ? { providers: [...officialQuota.providers, { id: 'p', name: 'Plan', state: 'unreachable' }] } : officialQuota)
    },
  })
  t.after(() => react.unmount())
  const shown = () => textOf(react.one(n => n.props.className === 'dwb-us-page'))
  assert.match(shown(), /¥88\.00/)
  assert.match(shown(), /额度读取失败/)
  react.fire(react.one(n => n.props.className === 'dwb-us-refresh'), 'onClick')
  await react.settle()
  features.quota(false)
  await react.settle()
  assert.doesNotMatch(shown(), /¥88\.00|额度读取失败/)
  onSettings('llm-pi-ai', 5)
  assert.equal(reads, 2)
  features.quota(true)
  await react.settle()
  assert.match(shown(), /¥88\.00/)
  delayed.resolve(Response.json({ providers: [], spend: { since: start, cny: 20 } }))
  await react.settle()
  assert.match(shown(), /¥88\.00/)
  assert.equal(reads, 3)
  assert.equal(calls.filter(([url]) => url.includes('usage.overview')).length, 2)
  assert.equal(calls.some(([url]) => url.includes('usage.cost')), false)
  onSettings('llm-pi-ai', 6)
  await react.settle()
  assert.equal(reads, 4)
})

test('固定卡片停用额度时丢弃旧请求，隐藏时重启额度等到前台再补读', async t => {
  const delayed = Promise.withResolvers()
  let reads = 0
  const { react, client, document, features } = await mountGlance(t, { fetch: async url => {
    if (!url.includes('quota.overview')) return Response.json({ vitals: [] })
    return ++reads === 2 ? delayed.promise : Response.json(officialQuota)
  } })
  const spoken = () => react.one(n => n.props.className === 'dwb-us-glance-main').props['aria-label']
  assert.match(spoken(), /¥88\.00/)
  client.get('usageCardSink')({ vitals: [] })
  await react.settle()
  features.quota(false)
  await react.settle()
  assert.doesNotMatch(spoken(), /¥88\.00/)
  delayed.resolve(Response.json(officialQuota))
  await react.settle()
  assert.doesNotMatch(spoken(), /¥88\.00/)
  document.visibilityState = 'hidden'
  features.quota(true)
  await react.settle()
  assert.equal(reads, 2)
  document.visibilityState = 'visible'
  document.dispatchEvent({ type: 'visibilitychange' })
  await react.settle()
  assert.equal(reads, 3)
  assert.match(spoken(), /¥88\.00/)
})

test('侧栏收起期间结束会话，恢复宽栏后按一分钟间隔补读，卡片展开才查额度', async t => {
  let now = start + 3600e3, reads = 0, extras = 0
  t.mock.method(Date, 'now', () => now)
  const { react, window, features, sessionStatus, setWide } = await mountGlance(t, { pinned: false, fetch: async url => {
    if (url.includes('quota.overview')) { extras++; return Response.json(officialQuota) }
    return Response.json({ todayStart: start, tomorrowStart: start + day, vitals: [{ key: 'token', x: 100 * ++reads }] })
  } })
  for (const gap of [5000, 60000]) {
    sessionStatus.publish(new Map([['s', { running: true }]]))
    setWide(false)
    sessionStatus.publish(new Map([['s', { running: false }]]))
    now += gap
    setWide(true)
    await react.settle()
    if (gap < 60000) {
      assert.equal(reads, 1)
      now += 55000
      window.dispatchEvent({ type: 'focus' })
      await react.settle()
    }
    assert.equal(reads, gap < 60000 ? 2 : 3)
  }
  features.quota(false)
  await react.settle()
  features.quota(true)
  await react.settle()
  assert.equal(extras, 0)
  react.fire(react.one(n => n.props.className === 'dwb-us-glance-toggle'), 'onClick')
  await react.settle()
  assert.equal(extras, 1)
  assert.match(textOf(react.one(n => n.props.className === 'dwb-us-glance-head')), /300/)
})

test('时段结束后重新展开或聚焦时刷新卡片，没有新会话也不显示过去的时段', async t => {
  const config = officialConfig('Asia/Shanghai')
  let now = Date.parse('2026-12-22T11:59:55+08:00'), reads = 0
  t.mock.method(Date, 'now', () => now)
  const { react, window } = await mountGlance(t, { pinned: false, fetch: async url => {
    if (url.includes('quota.overview')) return Response.json(officialQuota)
    reads++
    return Response.json(buildOverview([], config, { now }))
  } })
  now += 5000
  react.fire(react.one(n => n.props.className === 'dwb-us-glance-toggle'), 'onClick')
  await react.settle()
  assert.match(textOf(react.one(n => n.props.className === 'dwb-us-glance')), /空闲时段/)
  now += 2 * 3600e3
  window.dispatchEvent({ type: 'focus' })
  await react.settle()
  assert.equal(reads, 3)
  assert.match(textOf(react.one(n => n.props.className === 'dwb-us-glance')), /高峰时段/)
})

test('速览首读失败后后台会话结束不触发请求，回到前台仍遵守自动读取间隔', async t => {
  let now = start, reads = 0
  t.mock.method(Date, 'now', () => now)
  const { react, window, document, sessionStatus } = await mountGlance(t, { pinned: false, fetch: async () => {
    return ++reads === 1 ? Response.json({}, { status: 503 }) : Response.json({ vitals: [] })
  } })
  document.visibilityState = 'hidden'
  for (const running of [true, false]) sessionStatus.publish(new Map([['s', { running }]]))
  await react.settle()
  assert.equal(reads, 1)
  document.visibilityState = 'visible'
  window.dispatchEvent({ type: 'focus' })
  await react.settle()
  assert.equal(reads, 1)
  now += 60000
  window.dispatchEvent({ type: 'focus' })
  await react.settle()
  assert.equal(reads, 2)
})

const officialUsage = (t, units, p = 'deepseek-official') => ({
  t, s: 'a', m: 'known', p, kind: 'main', turn: t, input: units * 1e6, prompt: units * 1e6, rd: 0, wr: 0, out: 0, hit: 0,
})
const dailyRows = rows => [{ session: { s: 'a' }, rows, tools: [], retryLog: [], turnEnds: [] }]
const officialConfig = timeZone => parseUsageConfig({ timeZone, prices: [{ pattern: '^known$', cur: 'CNY', off: [1, 0, 0] }] })
const glanceCosts = react => react.all(n => n.props.className === 'dwb-us-glance-row' && textOf(n).includes('估算费用')).map(n => textOf(n.children[1]))

test('今日用量卡片仅在监控判定异常时显示橙点和偏离提示', async t => {
  const now = Date.parse('2026-12-24T10:30Z')
  t.mock.method(Date, 'now', () => now)
  for (const [counts, warning] of [[[11, 10], false], [[200, 15, 17, 19, 21, 23, 25], true]]) {
    const rows = counts.flatMap((count, i) => Array.from({ length: count }, (_, j) => officialUsage(now - i * day - j, 1)))
    const data = buildOverview(dailyRows(rows), officialConfig('UTC'), { now })
    const { react } = await mountGlance(t, { fetch: async url => Response.json(url.includes('quota') ? { providers: [] } : data) })
    const head = react.one(n => n.props.className === 'dwb-us-glance-head')
    assert.equal(react.all(n => head.contains(n) && n.props.className === 'dwb-us-dot').length, Number(warning))
    const label = react.one(n => n.props.className === 'dwb-us-glance-main').props['aria-label']
    assert.equal(label.includes('3 项指标异常'), warning)
  }
})

test('F02 先读总额再发生新请求，悬停时官方分项仍同源，下一快照同时更新', async t => {
  let clock = Date.parse('2026-12-20T10:10Z')
  t.mock.method(Date, 'now', () => clock)
  const config = officialConfig('UTC')
  const digests = dailyRows([officialUsage(clock, 1), officialUsage(clock + 5000, 3), officialUsage(clock + 11000, 2, 'relay')])
  const read = () => buildOverview(digests, config, { now: clock })
  const { react, client } = await mountGlance(t, { pinned: false, fetch: async url => {
    if (url.includes('quota.overview')) return Response.json(officialQuota)
    if (url.includes('usage.cost')) return Response.json(buildCost(digests, config, { providers: ['deepseek-official'], since: Number(url.split('since=')[1]), now: clock }))
    return Response.json(read())
  } })
  clock += 10000
  react.fire(react.one(n => n.props.className === 'dwb-us-glance'), 'onMouseEnter')
  await react.settle()
  react.fire(react.one(n => n.props.className === 'dwb-us-glance-body'), 'onAnimationStart')
  await react.settle()
  assert.deepEqual(glanceCosts(react), ['¥1.00', '¥1.00'])
  client.get('usageCardSink')(read())
  await react.settle()
  assert.deepEqual(glanceCosts(react), ['¥4.00', '¥4.00'])
  clock += 2000
  client.get('usageCardSink')(read())
  await react.settle()
  assert.deepEqual(glanceCosts(react), ['¥6.00', '¥4.00'])
})

test('F02 跨日失败后展开速览，旧概览不混入次日官方费用', async t => {
  let clock = start + day - 1000
  t.mock.method(Date, 'now', () => clock)
  const config = officialConfig('Asia/Kathmandu')
  const digests = dailyRows([officialUsage(clock, 2), officialUsage(clock + 2000, 5)])
  const { react } = await mountGlance(t, { pinned: false, fetch: async url => {
    if (url.includes('quota.overview')) return Response.json(officialQuota)
    if (url.includes('usage.cost')) return Response.json(buildCost(digests, config, { providers: ['deepseek-official'], since: start, now: clock }))
    if (clock >= start + day) return Response.json({}, { status: 500 })
    return Response.json(buildOverview(digests, config, { now: clock }))
  } })
  clock += 3000
  react.fire(react.one(n => n.props.className === 'dwb-us-glance'), 'onMouseEnter')
  await react.settle()
  react.fire(react.one(n => n.props.className === 'dwb-us-glance-body'), 'onAnimationStart')
  await react.settle()
  assert.deepEqual(glanceCosts(react), ['¥2.00', '¥2.00'])
})
