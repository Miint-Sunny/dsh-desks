/** 用量页各维度使用同一个观察截止时刻、统计日和会话口径。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fixture } from './fixtures/usage/events.mjs'
import { digestSession, DIGEST_VERSION } from '../lib/usage-digest.js'
import { calendar, parseUsageConfig, priceRows } from '../lib/usage-config.js'
import { buildOverview, buildCost, costSteps } from '../lib/usage-overview.js'
import { applyUsageRoutes } from '../lib/usage.js'
import { readUsagePriceState } from '../lib/usage-prices-store.js'
import { usageBarSlots, usageBarView, usageBarAxis } from '../src/client/usage-charts.js'

const now = Date.parse('2026-12-20T10:10Z')
const HOUR = 3600e3, DAY = 24 * HOUR
const config = parseUsageConfig({ timeZone: 'UTC' })
const base = digestSession(fixture())
const record = (t, input, turn = 1) => ({
  ...base.rows.find(r => r.kind === 'main'), s: 'a', t, turn, input, rd: 0, wr: 0, out: 0, prompt: input, ttft: null,
})
const digest = (rows, extra = {}) => ({
  session: { ...base.session, s: 'a' }, rows, retryLog: [], tools: [], turnEnds: [], ...extra,
})
const view = (rows, extra = {}) => buildOverview([digest(rows, extra)], config, { now })

test('A07 零 Token 仍有请求和会话，整月只有零 Token 也计入月表', () => {
  const data = view([record(now - 21 * DAY, 1), { ...record(now, 0, 2), s: 'b' }])
  for (const range of ['30', '365']) {
    const r = data.ranges[range]
    assert.deepEqual([r.req, r.turns, r.sessions, r.tokens], [2, 2, 2, 1])
  }
  assert.equal(data.year[data.today].n, 1)
  assert.equal(data.life.activeDays, 1)
  assert.deepEqual(data.months.map(m => [m.m, m.req, m.days, m.peakT]), [['2026-12', 1, 0, 0], ['2026-11', 1, 1, 1]])
})

test('A10 同小时、日内与次日的未来记录在各维度和余额对账中均不可见', () => {
  const times = [now, now + 60e3, now + 6 * HOUR, now + DAY]
  const rows = times.map((time, index) => record(time, 2 ** index, index))
  const d = digest(rows, Object.fromEntries(['tools', 'retryLog', 'turnEnds'].map(key =>
    [key, times.map(t => ({ ...base[key][0], s: 'a', t }))])))
  const data = buildOverview([d], config, { now })
  for (const value of [data.life, ...Object.values(data.ranges)]) {
    assert.deepEqual([value.tokens, value.req, value.tools, value.retries], [1, 1, 1, 1])
  }
  assert.deepEqual([data.todayInfo.turns, data.todayInfo.reqs, data.breakdown.models[0].tokens,
    data.months[0].tokens, data.vitals.find(v => v.key === 'token').x], [1, 1, 1, 1, 1])
  assert.equal(buildCost([d], config, { providers: ['opencode-go'], since: 0, now }).n, 1)
})

test('A10 同版摘要的小时缓存不会提前计入事件，到事件发生后或时钟回拨时重新计算', async () => {
  let clock = now
  const registered = []
  const d = digest([record(now, 1), record(now + 2 * 60e3, 2)],
    { tools: [{ ...base.tools[0], t: now + 60e3, s: 'a' }] })
  applyUsageRoutes({ connection: { fetch: { register: r => registered.push(r) } } }, {
    getConfig: () => config, now: () => clock,
    store: { refresh: async () => [d], version: () => 1, unreadable: () => 0 },
  })
  const get = async (kind, query = '') => {
    const route = registered.find(r => r.path.endsWith('.' + kind))
    return (await route.fetch(new Request('http://localhost' + route.path + query))).json()
  }
  for (const [minutes, tokens, tools] of [[0, 1, 0], [1, 1, 1], [2, 3, 1], [0, 1, 0]]) {
    clock = now + minutes * 60e3
    const { life } = await get('overview')
    assert.deepEqual([life.tokens, life.tools], [tokens, tools])
    assert.equal((await get('cost', '?providers=opencode-go&since=0')).n, minutes === 2 ? 2 : 1)
  }
})

test('A10 旧摘要和新读到的未来请求均不提前锁价', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'usage-future-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const registered = [], session = { ...base.session, s: 'a' }
  const d = digest([record(now + DAY, 1)], { session, deleted: false })
  const key = createHash('sha256').update('a').digest('hex')
  await mkdir(join(dir, 'usage'))
  await writeFile(join(dir, 'usage', key + '.json'), JSON.stringify({ version: DIGEST_VERSION, key, digest: d }))
  let clock = now
  applyUsageRoutes({ connection: { fetch: { register: r => registered.push(r) } } }, {
    dir, getConfig: () => config, now: () => clock,
    store: { refresh: async () => [d], version: () => 1, unreadable: () => 0 },
  })
  const route = registered.find(r => r.path.endsWith('.overview'))
  const read = async () => (await route.fetch(new Request('http://localhost' + route.path))).json()
  await read()
  assert.equal(Object.keys(readUsagePriceState(dir).prices).length, 0)
  clock += DAY
  await read()
  assert.equal(Object.keys(readUsagePriceState(dir).prices).length, 1)
})

test('A12、A13 春季跳时日以经过的小时划窗，卡片和概览的统计日只有 23 小时', () => {
  const ny = parseUsageConfig({ timeZone: 'America/New_York' })
  const end = Date.parse('2026-03-08T05:30:00-04:00')
  const data = buildOverview([digest([record(end - 23 * HOUR, 1), record(end - 24 * HOUR, 2), record(end, 4)])], ny, { now: end })
  assert.equal(data.ranges['24h'].tokens, 5)
  assert.equal(data.todayStart, Date.parse('2026-03-08T00:00:00-05:00'))
  assert.equal(data.tomorrowStart - data.todayStart, 23 * HOUR)
  const day = data.hourlyOverrides[data.today]
  assert.equal(day.length, 23)
  assert.equal(day.some(slot => slot.hour === 2), false)
  assert.deepEqual(day.filter(slot => slot.now).map(slot => slot.use.tokens), [4])
})

test('A12 秋季回拨有两个本地 1 时，只将当前实际小时标为现在', () => {
  const ny = parseUsageConfig({ timeZone: 'America/New_York' })
  const end = Date.parse('2026-11-01T01:30:00-05:00')
  const data = buildOverview([digest([record(end - 24 * HOUR, 4), record(end - HOUR, 1), record(end, 2)])], ny, { now: end })
  assert.equal(data.ranges['24h'].tokens, 3)
  assert.equal(data.tomorrowStart - data.todayStart, 25 * HOUR)
  const ones = data.hourlyOverrides[data.today].filter(slot => slot.hour === 1)
  assert.deepEqual(ones.map(slot => [slot.now, slot.use.tokens]), [[false, 1], [true, 2]])
  assert.equal(ones[1].start - ones[0].start, HOUR)
  assert.equal(data.recentHours[data.today][1].tokens, 3)
})

test('A12 半小时夏令时切换时，24 小时柱子仍按实际经过时间落桶', () => {
  const zone = parseUsageConfig({ timeZone: 'Australia/Lord_Howe' })
  for (const time of ['2026-04-05T05:30:00+10:30', '2026-10-04T05:30:00+11:00']) {
    const end = Date.parse(time), begin = end - 23.5 * HOUR
    const rows = [record(begin - 1, 1), record(begin, 2), record(begin + HOUR - 1, 4), record(begin + HOUR, 8)]
    const data = buildOverview([digest(rows)], zone, { now: end })
    const slots = usageBarSlots(data, '24h', data.today)
    assert.equal(slots.length, 24)
    assert.equal(slots[0].minute, 30)
    assert.equal(slots[0].start, begin)
    assert.deepEqual(slots.slice(0, 2).map(slot => slot.use.tokens), [6, 8])
    assert.equal(data.ranges['24h'].tokens, slots.reduce((n, slot) => n + slot.use.tokens, 0))
  }
})

test('A13 统计日以配置的时区为准，包括非整点偏移的时区', () => {
  const data = buildOverview([], parseUsageConfig({ timeZone: 'Asia/Kathmandu' }), { now })
  assert.equal(data.timeZone, 'Asia/Kathmandu')
  assert.equal(data.todayStart, Date.parse('2026-12-20T00:00+05:45'))
  assert.equal(data.tomorrowStart, data.todayStart + DAY)
})

test('A14 最早一个年度格子的完整基线有小时记录，超出保留期的日总量仍在', () => {
  const rows = Array.from({ length: 15 }, (_, i) => record(now - (364 + i) * DAY, 100))
  const data = view([...rows, record(now - 400 * DAY, 10)])
  assert.ok(data.hoursSince <= '2025-12-07')
  assert.equal(Object.values(data.recentHours).filter(day => day[10]?.tokens === 100).length, 15)
  assert.equal(Object.keys(data.year).length, 16)
})

test('A15 同名工作区分开、重复路径合并，缺路径归入未知，不泄露完整路径', () => {
  const list = ['/a/api', '/b/api', '/b/api', undefined].map((cwd, i) => {
    const s = 'session' + i
    const { session } = digestSession({ ...fixture(), session: { ...fixture().session, id: s, cwd } })
    return digest([{ ...record(now, [100, 100, 200, 0][i]), s }], { session })
  })
  const data = buildOverview(list, config, { now })
  assert.deepEqual(data.workspaces.map(ws => ws.p), [.75, .25, 0])
  assert.equal(new Set(data.workspaces.slice(0, 2).map(ws => ws.n)).size, 2)
  assert.equal(data.workspaces[2].n, null)
  assert.deepEqual(data.ranges.today.workspaces, data.workspaces)
  assert.equal(data.months[0].wsN, 3)
  assert.deepEqual(buildOverview(list.reverse(), config, { now }).workspaces, data.workspaces)
  assert.doesNotMatch(JSON.stringify([data, list]), /\/[ab]\/api/)
})

test('A16、C6 仅重试、仅工具、仅结束的会话在概览和明细均保留且不重复', () => {
  const extras = {
    tools: [{ ...base.tools[0], t: now, s: 'tool' }],
    retryLog: ['failed', 'a'].map(s => ({ ...base.retryLog[0], t: now, s })),
    turnEnds: ['closed', 'failed'].map(s => ({ ...base.turnEnds[0], t: now, s })),
  }
  const data = view([record(now, 0)], extras)
  assert.equal(data.life.hasRecords, true)
  assert.deepEqual([data.life.sessions, data.sesN, data.T.sessions, data.ranges[30].sessions], [4, 4, 4, 4])
  assert.deepEqual(data.breakdown.sessions.map(s => s.id).sort(), ['a', 'closed', 'failed', 'tool'])
  assert.equal(view([], extras).life.hasRecords, true)
  assert.equal(view([]).life.hasRecords, false)
})

test('A18、A19 延迟样本数只含有效观测，重试归因同时支持 why 和 code', () => {
  const data = view([record(now, 1), { ...record(now, 1), ttft: 9000 }], {
    retryLog: [{ ...base.retryLog[0], s: 'a', t: now, why: null, code: 'TIMEOUT' }],
    turnEnds: [{ ...base.turnEnds[0], s: 'a', t: now - HOUR }],
  })
  assert.deepEqual([data.todayInfo.ttftN, data.todayInfo.ttft90], [1, 9])
  assert.equal(data.todayInfo.why.TIMEOUT, 1)
  assert.equal(data.todayInfo.firstHm, '10:10')
  assert.equal(data.todayInfo.lastHm, '10:10')
  assert.equal(data.todayInfo.errorTurns, 1)
})

test('C7 今日无样本和今日有零值分开，历史按同小时结束比较并保留 MAD 标准分', () => {
  const rows = [0, 10, 20, 30, 40].map((input, i) => record(now - (i + 1) * DAY, input))
  const noToday = view(rows, { tools: [{ ...base.tools[0], t: now - DAY, s: 'a', tok: 7 }] })
  for (const group of Object.values(noToday.breakdown)) {
    assert.equal(group.length, 1)
    assert.deepEqual([group[0].z, group[0].anomaly, group[0].todayTokens], [null, false, null])
  }
  const measured = view([...rows, record(now, 0)]).breakdown.models[0]
  assert.equal(measured.todayTokens, 0)
  assert.ok(Math.abs(measured.z + 20 / (10 * 1.4826)) < 1e-8)
  assert.equal(view([record(now, 0), record(now - DAY, 0)]).breakdown.models[0].z, null)
  assert.equal(view(Array.from({ length: 6 }, (_, day) => record(now - day * DAY, 0))).breakdown.models[0].z, 0)
})

test('C11 全部历史的最忙时段明细包含 Token、请求和原始币种费用', () => {
  const data = view([record(now, 1e6), record(now - 420 * DAY, 2e6)])
  assert.deepEqual(data.life.byHour.map(({ wd, hour, tokens, n }) => [wd, hour, tokens, n]), [[6, 10, 3e6, 2]])
  assert.deepEqual(data.life.byHour[0].money, data.life.money)
})

test('A06 小时命中率与主请求使用同一组样本，压缩仍计入总量', () => {
  const data = view([{ ...record(now, 0), rd: 1000, prompt: 1000 }, { ...record(now, 1000), kind: 'compaction', turn: null }])
  const hour = data.recentHours[data.today][10]
  assert.deepEqual([hour.n, hour.rd, hour.prompt, hour.tokens], [1, 1000, 1000, 2000])
  assert.equal(hour.rd / hour.prompt, data.breakdown.sessions[0].hit)
})

test('A12 回拨后的同名小时重新计算 24 小时窗口，即使没有新记录也不沿用旧窗口', async () => {
  const config = parseUsageConfig({ timeZone: 'America/New_York' })
  let clock = Date.parse('2026-11-01T01:30:00-04:00')
  const registered = [], d = digest([record(clock - 23 * HOUR, 1)])
  applyUsageRoutes({ connection: { fetch: { register: r => registered.push(r) } } }, {
    getConfig: () => config, now: () => clock,
    store: { refresh: async () => [d], version: () => 1, unreadable: () => 0 },
  })
  const route = registered.find(r => r.path.endsWith('.overview'))
  const read = async () => (await route.fetch(new Request('http://localhost' + route.path))).json()
  assert.equal((await read()).ranges['24h'].tokens, 1)
  clock += HOUR
  assert.equal((await read()).ranges['24h'].tokens, 0)
})

test('A16 仅工具、重试或结束事件时，累计范围从最早记录开始', () => {
  for (const kind of ['tools', 'retryLog', 'turnEnds']) {
    const extra = { [kind]: [{ ...base[kind][0], t: now - DAY, s: 'a' }] }
    assert.equal(view([], extra).life.first, '2026-12-19')
    assert.equal(view([record(now, 1)], extra).life.first, '2026-12-19')
  }
})

test('F09 豪勋爵岛半小时回拨后，前天 06:45 的用量在昨日滚动窗口内，昨日无请求则不计入基线', () => {
  const zone = parseUsageConfig({ timeZone: 'Australia/Lord_Howe', baselineDays: 1 })
  const rows = [record(Date.parse('2026-04-04T06:45:00+11:00'), 1e6)]
  const end = Date.parse('2026-04-06T05:30:00+10:30')
  const prior = buildOverview([digest(rows)], zone, { now: end - DAY })
  const today = buildOverview([digest(rows)], zone, { now: end })
  assert.equal(prior.ranges['24h'].tokens, 1e6)
  const slots = usageBarSlots(today, '24h', prior.today)
  assert.deepEqual([slots[0].start, slots[0].use.tokens, slots[0].use.n], [Date.parse('2026-04-04T06:30:00+11:00'), 1e6, 1])
  for (const metric of ['tokens', 'n']) assert.equal(usageBarView(today, '24h', today.today, metric).base, null)
})

test('F09 前后半小时调钟的历史窗口按实际 24 小时分桶，首尾都不越界', () => {
  const zone = parseUsageConfig({ timeZone: 'Australia/Lord_Howe', baselineDays: 1 })
  for (const time of ['2026-04-05T05:30:00+10:30', '2026-10-04T05:30:00+11:00', '2026-04-06T00:30:00+10:30']) {
    const end = Date.parse(time), begin = end - 23.5 * HOUR
    const rows = [record(begin - 1, 1), record(begin, 2), record(begin + HOUR - 1, 4), record(begin + HOUR, 8),
      record(begin + DAY - 1, 16), record(begin + DAY, 32)]
    const today = buildOverview([digest(rows)], zone, { now: end + DAY })
    const prior = usageBarView(today, '24h', today.last30.at(-2), 'tokens')
    assert.deepEqual([prior.cum[0], prior.cum[1], prior.cum.at(-1)], [6, 14, 30], time)
    const base = usageBarView(today, '24h', today.today, 'tokens').base
    assert.equal(base.at(-1).m, today.vitals.find(v => v.key === 'token').m, time)
  }
})

for (const [time, index, firstHour] of [
  ['2026-11-01T00:30:00-05:00', 22, 0],
  ['2026-03-08T01:30:00-04:00', 23, 1],
]) {
  test('F10 哈瓦那零点重复或跳过时按日期变化标一次日期和分隔线 ' + time, () => {
    const zone = parseUsageConfig({ timeZone: 'America/Havana' })
    const now = Date.parse(time)
    const data = buildOverview([digest([record(now, 2)])], zone, { now })
    const chart = usageBarView(data, '24h', data.today, 'tokens')
    if (firstHour === 0) assert.deepEqual(chart.slots.slice(-2).map(s => s.offset), ['-04:00', '-05:00'])
    const axis = usageBarAxis(chart)
    assert.deepEqual(axis.labels.filter(label => label.day === data.today).map(l => [l.index, l.kind, l.hour]), [[index, 'date', firstHour]])
    assert.deepEqual(axis.seps, [index])
    const week = usageBarAxis(usageBarView(data, '7d', data.today, 'tokens'))
    assert.equal(week.labels.filter(l => l.kind === 'date' && l.day === data.today).length, 1)
    assert.equal(week.seps.length, 6)
  })
}

test('时区换算与逐分钟用 Intl 格式化的结果相同，包括调整时钟的时刻、半小时时区和很远的年份', () => {
  // 每个时区取一个调整时钟的时刻，前后各看几个小时。
  const moments = {
    'America/New_York': ['2026-03-08T07:00Z', '2026-11-01T06:00Z'], 'Europe/London': ['2026-10-25T01:00Z'],
    'Australia/Lord_Howe': ['2026-04-04T15:00Z', '2026-10-03T15:30Z'], 'Pacific/Chatham': ['2026-09-26T14:00Z'],
    'Asia/Kathmandu': ['2026-06-30T18:15Z'], 'America/St_Johns': ['2026-03-08T05:30Z'], 'Asia/Shanghai': ['2026-12-31T16:00Z'],
    'America/Sao_Paulo': ['2019-02-17T02:00Z'], 'Pacific/Apia': ['2011-12-30T10:00Z'], UTC: ['1970-01-01T03:00Z', '9999-12-30T00:00Z'],
  }
  for (const [timeZone, list] of Object.entries(moments)) {
    const at = calendar(timeZone)
    const format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    for (const moment of list) for (let minute = -190; minute <= 190; minute++) {
      const time = Date.parse(moment) + minute * 60e3 + 1234
      if (time < 0) continue
      const parts = Object.fromEntries(format.formatToParts(time).map(p => [p.type, p.value])), day = `${parts.year}-${parts.month}-${parts.day}`
      assert.deepEqual(at(time), {
        day, month: day.slice(0, 7), hour: Number(parts.hour), wd: (new Date(`${day}T00:00Z`).getUTCDay() + 6) % 7, hm: `${parts.hour}:${parts.minute}`,
      }, `${timeZone} ${new Date(time).toISOString()}`)
    }
  }
  assert.throws(() => calendar('Not/AZone'), RangeError)
})

test('余额对账分步计算，合计与先筛选、再计价、最后相加的结果逐位相同', () => {
  const rows = Array.from({ length: 9000 }, (_, i) => ({ ...record(now - i * 37e3, 1 + i * 7 % 991, i), p: i % 3 ? 'a' : 'b', m: i % 2 ? 'claude-sonnet-5' : 'deepseek-v4-flash', out: i % 50 }))
  const list = [digest(rows.slice(0, 4000)), digest(rows.slice(4000))], options = { providers: ['a'], since: now - 2 * DAY, now }
  const money = {}
  let n = 0
  for (const row of priceRows(rows.filter(r => r.p === 'a' && r.t >= options.since), config).rows) { money[row.cur] = (money[row.cur] ?? 0) + row.c; n++ }
  assert.equal(Object.keys(money).length, 2)
  assert.deepEqual(buildCost(list, config, options), { money, n })
  assert.equal([...costSteps(list, config, options)].length, 4, '每 2000 条停一次')
})
