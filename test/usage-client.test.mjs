/** 用量主页的客户端：页面上看得见的数字、排序、格子位置和字典是否齐全，以及明细表刷新后的展开状态（替身 React）。页面本身在真实 DSH 里核对。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  usageProviderName, usageTokens, usageMoney, usagePercent, usageCount, usageZ, usagePValue, usageVitalOrder, usageVerdict, usageVitalTone,
  usageHeatLevel, usageGapLabel, usageCacheLifeMinutes,
  usageResetTime, usageCompParts, usageRateLimitUpstream, usageCountList, usageBalanceBlock, usageBalanceText,
  usageMissLevers, usageMoneyText, usageCostText, usageCostZ, usageMonitorSeries,
  usageRmbValid, usageRmbToday, usageRmbSet, usageRmbSubscribe, usageLocalDay, usageLocalMonthDay, usageApiMoney, usageMoneyList, usageApiCostGroups,
  usageCardShouldRead, usageSessionFinished, usageCardToday, usageCardPlans, usageLocalMidnight, usageCardEscapeAction, USAGE_CARD_MIN_GAP_MS,
  usageQuotaPercent, usagePriceGap,
} from '../src/client/usage-model.js'
import { USAGE_RANGES } from '../src/client/usage-charts.js'
import { USAGE_ZH, USAGE_EN } from '../src/client/usage-copy.js'
import { USAGE_CSS } from '../src/client/usage-style.js'

const usageClientFiles = ['../src/client/usage.js', '../src/client/usage-chart-view.js']
// 「折算为人民币」的几条用例把 Date 固定在 RATE_NOW（本机 2026-12-11 00:30），假汇率的 day 从同一刻算，才一直是「今天」取的那一条；日子不写死，过了那天也不失效（fix#352）。
const RATE_NOW = new Date(2026, 11, 11, 0, 30).getTime()
const RATE_OK = { base: 'USD', quote: 'CNY', rate: 7.12, date: '2026-12-09', day: usageLocalDay(RATE_NOW), fetchedAt: new Date(RATE_NOW).toISOString() }

test('数字格式：token 缩写、金额、比例，没有值时都是破折号', () => {
  assert.equal(usageTokens(55684130), '55.68M')
  assert.equal(usageTokens(635000), '635k')
  assert.equal(usageTokens(1349), '1.3k')
  assert.equal(usageTokens(999), '999')
  assert.equal(usageMoney(15.1575), '¥15.16')
  assert.equal(usageMoney(0.0417, 3), '¥0.042')
  assert.equal(usageMoney(2123.43), '¥2,123.43', '千分位')
  assert.equal(usagePercent(0.85), '85.0%')
  for (const text of [usageTokens(null), usageMoney(null), usagePercent(null), usageZ(null)]) assert.equal(text, '—')
})

test('z 和 p 的写法：z 带符号，p 省掉小数点前的 0', () => {
  assert.equal(usageZ(5.33), '+5.3')
  assert.equal(usageZ(-1.72), '-1.7')
  assert.equal(usagePValue(4e-13), 'p < .001')
  assert.equal(usagePValue(0.0526), 'p = .053')
  assert.equal(usagePValue(0.874), 'p = .87')
  assert.equal(usagePValue(undefined), '')
})

test('监控：偏离最大的排最上面，没有基线的排最后；结论只数宿主标的异常', () => {
  const vitals = [
    { key: 'c', z: 2.8, x: 3, m: 1, n: 7, anomaly: false },
    { key: 'retry', z: 22.3, anomaly: true },
    { key: 'tps', z: -4.1, anomaly: true },
    { key: 'hit', z: null, anomaly: false },
  ]
  assert.deepEqual(usageVitalOrder(vitals).map(vital => vital.key), ['retry', 'tps', 'c', 'hit'])
  assert.deepEqual(vitals.map(vital => vital.key), ['c', 'retry', 'tps', 'hit'], '不改接口给的数组')
  assert.deepEqual(usageVerdict(vitals), { bad: 2, ok: 1, serious: true })
  assert.deepEqual(usageVerdict([{ key: 'tps', anomaly: true }]), { bad: 1, ok: 0, serious: false })
})

test('监控行按 |z| 分亮度档', () => {
  assert.equal(usageVitalTone(null), 'none')
  assert.equal(usageVitalTone(undefined), 'none')
  assert.deepEqual([0, 0.99, -0.5].map(usageVitalTone), ['low', 'low', 'low'])
  assert.deepEqual([1, 1.99, -1.5].map(usageVitalTone), ['mid', 'mid', 'mid'])
  assert.deepEqual([2, 2.9, -2, 3, -22.3].map(usageVitalTone), ['strong', 'strong', 'strong', 'strong', 'strong'])
})

test('请求间隔分桶的标签和缓存有效期', () => {
  assert.deepEqual(usageGapLabel({ fromSeconds: 0, toSeconds: 60 }), { kind: 'under', a: 1, unit: 'minute' })
  assert.deepEqual(usageGapLabel({ fromSeconds: 60, toSeconds: 300 }), { kind: 'range', a: 1, b: 5, unit: 'minute' })
  assert.deepEqual(usageGapLabel({ fromSeconds: 3600, toSeconds: 5400 }), { kind: 'range', a: 1, b: 1.5, unit: 'hour' })
  assert.deepEqual(usageGapLabel({ fromSeconds: 43200, toSeconds: null }), { kind: 'over', a: 12, unit: 'hour' })
  const gaps = [
    { toSeconds: 1800, p50: 98 },
    { toSeconds: 3000, p50: 99 },
    { toSeconds: 3600, p50: 0 },
    { toSeconds: 5400, p50: null },
  ]
  assert.equal(usageCacheLifeMinutes(gaps), 50)
  assert.equal(usageCacheLifeMinutes([{ toSeconds: 60, p50: 0 }]), null)
  assert.equal(usageCacheLifeMinutes([{ toSeconds: null, p50: 90 }]), null, '最长的分桶也命中，说不出有效期')
})

test('额度重置时间：今天只写时分，别的日子带月日，坏值是空串', () => {
  const now = new Date(2026, 10, 6, 7, 30).getTime()
  assert.equal(usageResetTime(new Date(2026, 10, 6, 19, 46).toISOString(), now), '19:46')
  assert.equal(usageResetTime(new Date(2026, 10, 8, 2, 5).toISOString(), now), '11-08 02:05')
  assert.equal(usageResetTime(undefined, now), '')
  assert.equal(usageResetTime('不是时间', now), '')
})

test('上下文构成从大到小，缺的部分算 0', () => {
  const parts = usageCompParts({ tools: 5, res: 9, msg: 1 })
  assert.deepEqual(parts.slice(0, 3).map(part => part.key), ['res', 'tools', 'msg'])
  assert.equal(parts.length, 7)
  assert.equal(usageCompParts(undefined).every(part => part.v === 0), true)
})

test('RATE_LIMIT 只有次数和上游原因对得上才说「全部来自上游」', () => {
  assert.equal(usageRateLimitUpstream({ codes: { RATE_LIMIT: 36 }, limitWhy: { overloaded: 15, endpoint_unavailable: 21 } }), true)
  assert.equal(usageRateLimitUpstream({ codes: { RATE_LIMIT: 36 }, why: { overloaded: 15 } }), false)
  assert.equal(usageRateLimitUpstream({ codes: { TIMEOUT: 2 }, why: {} }), false)
  assert.equal(usageCountList({ TIMEOUT: 2, overloaded: 15 }), 'overloaded 15 · TIMEOUT 2')
  assert.equal(usageCountList(undefined), '')
})

test('feat#338 补充 最大来源：金额各币种自己的数，没有汇率时每个币种一句（各按自己币种的占比和最大的原因），有汇率时折成人民币一句；心跳唤醒是超过 1 小时的一部分，只和其余原因比', () => {
  const base = { missXMoney: { CNY: 6.84, USD: 2 }, T: { money: { CNY: 10.69, USD: 8 } } }
  const missBy = [{ why: 'gap-over-1h', money: { CNY: 4.8 } }, { why: 'first-request', money: { CNY: 1.17, USD: 2 } }]
  // 人民币：心跳唤醒比其余原因都大；美元：没有心跳的部分，最大是第一次请求。
  assert.deepEqual(usageMissLevers({ ...base, missBy, wakeInfo: { n: 101, extraMoney: { CNY: 4.45 } } }), [
    { kind: 'wake', cur: 'CNY', top: 4.45, share: 6.84 / 10.69, cost: 6.84 },
    { kind: 'reason', cur: 'USD', reason: 'first-request', top: 2, share: 0.25, cost: 2 },
  ])
  assert.deepEqual(usageMissLevers({ ...base, missBy, wakeInfo: { n: 2, extraMoney: { CNY: 0.1 } } }), [
    { kind: 'reason', cur: 'CNY', reason: 'gap-over-1h', top: 4.7, share: 6.84 / 10.69, cost: 6.84 },
    { kind: 'reason', cur: 'USD', reason: 'first-request', top: 2, share: 0.25, cost: 2 },
  ])
  // 有汇率（7）：额外费用 6.84 + 2 × 7 = 20.84，合计 10.69 + 56 = 66.69；最大来源是折成人民币 15.17 的第一次请求，不是 4.45 的心跳唤醒。
  assert.deepEqual(usageMissLevers({ ...base, missBy, wakeInfo: { n: 101, extraMoney: { CNY: 4.45 } } }, 7), [
    { kind: 'reason', cur: 'CNY', reason: 'first-request', top: 15.17, share: 20.84 / 66.69, cost: 20.84 },
  ])
  assert.deepEqual(usageMissLevers({ missXMoney: {}, T: { money: { CNY: 1 } }, missBy, wakeInfo: { n: 0, extraMoney: {} } }), [])
  assert.deepEqual(usageMissLevers({ ...base, missBy: [], wakeInfo: { n: 0, extraMoney: {} } }), [])
  assert.deepEqual(usageMissLevers({ missXMoney: { CNY: 3 }, T: { money: { USD: 5 } }, missBy, wakeInfo: { n: 0, extraMoney: {} } }), [], '这个币种合计是 0 时不除')
})

test('feat#338 补充 金额怎么写：没有汇率分币种；有汇率折成人民币，有美元的带「≈」，只有人民币的不带', () => {
  assert.equal(usageMoneyText({ USD: 302.88, CNY: 3.27 }), '$302.88 · ¥3.27')
  assert.equal(usageMoneyText({}, null), '¥0.00')
  assert.equal(usageMoneyText(undefined, null), '¥0.00')
  assert.equal(usageMoneyText({ USD: 302.88, CNY: 3.27 }, 7), '≈ ¥2,123.43')
  assert.equal(usageMoneyText({ CNY: 3.27 }, 7), '¥3.27')
  assert.equal(usageMoneyText({ USD: 0.0123, CNY: 1.5 }, 7, 3), '≈ ¥1.586')
  assert.equal(usageCostText(4.73), '¥4.73')
  assert.equal(usageCostText({ CNY: 2, USD: 0.39 }), '$0.39 · ¥2.00')
  assert.equal(usageCostText(null), '—')
  assert.equal(usageCostZ({ x: 1, z: 2.8 }), '+2.8')
  assert.equal(usageCostZ({ x: { CNY: 2 }, by: { CNY: { z: null }, USD: { z: 2.8 } } }), '$+2.8')
  assert.equal(usageCostZ({ x: { CNY: 2 }, by: { CNY: { z: null } } }), '—')
  const series = { token: [1, 2], c: { CNY: [1, 2], USD: [0.5, 0] } }
  assert.deepEqual(usageMonitorSeries('token', series.token, { x: 1, m: 1.5 }), [{ key: 'token', values: [1, 2], median: 1.5 }])
  assert.deepEqual(usageMonitorSeries('c', series.c, { x: { CNY: 2, USD: 0.5 }, by: { CNY: { m: 1 }, USD: { m: 0.25 } } }), [
    { key: 'c:USD', values: [0.5, 0], median: null },
    { key: 'c:CNY', values: [1, 2], median: null },
  ], '没有汇率：每个币种一条并排（美元在前），不画中位线')
  assert.deepEqual(usageMonitorSeries('c', series.c, { x: 2, m: 4.5 }, 7), [{ key: 'c', values: [4.5, 2], median: 4.5 }], '有汇率：页面折成人民币一条')
})

test('feat#338 补充 「折算为人民币」的汇率记录记在这台机器上，用量主页和卡片共用；过了本机日历日就不算数', () => {
  const record = { ...RATE_OK, rate: 6.6744 }
  assert.equal(usageRmbValid(record), true)
  for (const bad of [null, {}, { rate: 0, date: '2026-12-09', day: '2026-12-10' }, { rate: 'x', date: '2026-12-09', day: '2026-12-10' }, { rate: 7, date: '12-09', day: '2026-12-10' }]) assert.equal(usageRmbValid(bad), false)
  assert.equal(usageRmbToday(RATE_NOW), null, '一开始没有')
  let notified = 0
  const off = usageRmbSubscribe(() => { notified += 1 })
  usageRmbSet(record)
  assert.equal(notified, 1)
  assert.equal(usageRmbToday(RATE_NOW), record)
  assert.equal(usageRmbToday(RATE_NOW + 86400e3), null, '第二天的记录不算')
  usageRmbSet({ ...record, day: '2000-01-01' })
  assert.equal(usageRmbToday(RATE_NOW), null)
  usageRmbSet(null)
  assert.equal(usageRmbToday(RATE_NOW), null)
  off()
  usageRmbSet(record)
  assert.equal(notified, 3)
  usageRmbSet(null)
})

test('余额起算日按本机时区，不按 UTC', () => {
  assert.equal(usageLocalMonthDay(new Date(2026, 9, 13, 0, 30).getTime()), '10-13')
})

test('余额块：人民币在前，差额等于余额减少减本机估算；什么都没有时不显示', () => {
  const quota = {
    queriedAt: 5,
    providers: [
      { id: 'deepseek-official', name: 'DeepSeek', state: 'ok', balances: [{ currency: 'USD', total: '380.27' }, { currency: 'CNY', total: '120.5' }] },
      { id: 'opencode-go', name: 'OpenCode Go', state: 'ok', windows: [{ key: '5h', percent: 12 }] },
      { id: 'zai-coding-cn', name: 'GLM Coding Plan', state: 'rate-limited', stale: true, queriedAt: 3, plan: 'pro', windows: [{ key: 'week', percent: 93 }] },
    ],
    spend: { cny: 560.5, since: 1 },
  }
  const block = usageBalanceBlock(quota, { money: { CNY: 0.5, USD: 9 } })
  assert.deepEqual(block.balances.map(balance => balance.currency), ['CNY', 'USD'])
  assert.deepEqual(block.gap, { since: 1, spend: 560.5, local: 0.5, other: 560 })
  assert.deepEqual(block.plans.map(plan => plan.name), ['OpenCode Go', 'GLM Coding Plan pro'])
  assert.deepEqual(block.problems, [{ id: 'zai-coding-cn', name: 'GLM Coding Plan', state: 'rate-limited', stale: true, queriedAt: 3 }])
  assert.equal(usageBalanceBlock(quota, null).gap, null, '本机估算读不到时不算差额')
  assert.equal(usageBalanceBlock({ ...quota, spend: null }, { money: { CNY: 1 } }).gap, null, '还没观察到余额减少时不算差额')
  assert.equal(usageBalanceBlock({ ...quota, spend: { cny: 0, since: 1 } }, { c: 0 }).gap, null, '两边都是 0 时不列')
  assert.equal(usageBalanceBlock({ ...quota, spend: { cny: 0, since: 1 } }, { money: { CNY: 0.5 } }).gap.other, 0, '余额接口比本机估算慢时不写负数')
  const official = balances => ({ providers: [{ id: 'deepseek-official', name: 'DeepSeek', state: 'ok', balances }], spend: null })
  assert.deepEqual(usageBalanceBlock(official([{ currency: 'USD', total: '0.00' }, { currency: 'CNY', total: '380.27' }]), null).balances.map(balance => balance.currency), ['CNY'], '余额为 0 的币种不列')
  assert.deepEqual(usageBalanceBlock(official([{ currency: 'USD', total: '0.00' }, { currency: 'CNY', total: '0.00' }]), null).balances.map(balance => balance.currency), ['CNY'], '全是 0 时留人民币')
  assert.equal(usageBalanceBlock({ providers: [], spend: null }, null), null, '一家密钥都没配')
  assert.deepEqual(usageBalanceBlock({ providers: [{ id: 'x', name: 'X', state: 'unreachable', stale: false }], spend: null }, null).problems[0].stale, false, '查不到时也要说')
  assert.equal(usageBalanceText({ currency: 'CNY', total: '120.5' }), '¥120.50')
  assert.equal(usageBalanceText({ currency: 'USD', total: '380.27' }), 'USD 380.27')
})

test('卡片什么时候读：第一次一定读，窗口不在前台不读，有会话结束才读，至少隔一分钟，换了一天要读', () => {
  const now = new Date(2026, 10, 6, 15, 0).getTime()
  const later = gap => ({ readAt: now - gap, now })
  assert.equal(usageCardShouldRead({ readAt: null, dirty: false, focused: false, now }), true)
  assert.equal(usageCardShouldRead({ ...later(3600e3), dirty: true, focused: false }), false)
  assert.equal(usageCardShouldRead({ ...later(3600e3), dirty: false, focused: true }), false, '没有新东西就不读')
  assert.equal(usageCardShouldRead({ ...later(USAGE_CARD_MIN_GAP_MS - 1), dirty: true, focused: true }), false)
  assert.equal(usageCardShouldRead({ ...later(USAGE_CARD_MIN_GAP_MS), dirty: true, focused: true }), true)
  const yesterday = new Date(2026, 10, 5, 23, 59).getTime()
  assert.equal(usageCardShouldRead({ readAt: yesterday, dirty: false, focused: true, now: new Date(2026, 10, 6, 0, 1).getTime() }), true)
})

test('有会话结束：运行中变成不在运行才算，刚开始和一直在跑都不算', () => {
  const run = running => ({ running })
  assert.equal(usageSessionFinished(new Map([['a', run(true)]]), new Map([['a', run(false)]])), true)
  assert.equal(usageSessionFinished(new Map([['a', run(false)]]), new Map([['a', run(true)]])), false)
  assert.equal(usageSessionFinished(new Map([['a', run(true)]]), new Map([['a', run(true)]])), false)
  assert.equal(usageSessionFinished(new Map(), new Map([['a', run(false)]])), false)
})

// feat#289 改了额度：原来每家只写用得最多的一个窗口（并列时取接口返回的第一个），现在 5 小时和本周都写，本月只在用量主页。
test('卡片的数字：今天的值来自监控，异常项数和页面的结论一致；额度写 5 小时和本周，只有本月的那一家不上卡片', () => {
  const vitals = [{ key: 'token', x: 5540000 }, { key: 'req', x: 113 }, { key: 'c', x: 0.87 }, { key: 'hit', x: 91.6 }, { key: 'retry', x: 29, anomaly: true }, { key: 'ttft', x: null, anomaly: true }]
  assert.deepEqual(usageCardToday({ vitals, baselineDays: 14, todayInfo: { priceMissing: ['MiniMax-M4'] } }),
    { tokens: 5540000, requests: 113, cost: 0.87, bad: 2, serious: true, rmb: null, hit: 91.6, anomalies: ['retry', 'ttft'], priceMissing: ['MiniMax-M4'], baselineDays: 14 })
  assert.deepEqual(usageCardToday({ vitals: [] }), { tokens: 0, requests: 0, cost: {}, bad: 0, serious: false, rmb: null, hit: null, anomalies: [], priceMissing: [], baselineDays: null }, '没有汇率记录时费用是各币种的数')
  const windows = [{ key: '5h', percent: 0 }, { key: 'week', percent: 94, resetsAt: '2026-12-08T01:00:00Z' }, { key: 'month', percent: 99 }]
  assert.deepEqual(usageCardPlans([{ id: 'g', name: 'GLM', windows }]), [{ id: 'g', name: 'GLM', h5: { percent: 0 }, week: { percent: 94, resetsAt: '2026-12-08T01:00:00Z' } }])
  assert.deepEqual(usageCardPlans([{ id: 'o', name: 'Go', windows: [{ key: 'week' }] }]), [{ id: 'o', name: 'Go', week: { percent: undefined } }])
  assert.deepEqual(usageCardPlans([{ id: 'm', name: 'Monthly', windows: [{ key: 'month', percent: 40 }] }]), [], '只有本月的不上卡片')
  assert.equal(usageLocalMidnight(new Date(2026, 10, 6, 15, 30, 12).getTime()), new Date(2026, 10, 6).getTime())
})

test('按 Esc：先收卡片，再回到会话；对话框和菜单优先，输入框里的 Esc 不抢，除非鼠标停在卡片上', () => {
  const base = { open: false, pageActive: false, hovering: false, typing: false, blocked: false }
  assert.equal(usageCardEscapeAction({ ...base, open: true }), 'collapse')
  assert.equal(usageCardEscapeAction({ ...base, open: true, pageActive: true }), 'collapse', '两样都开着时先收卡片')
  assert.equal(usageCardEscapeAction({ ...base, pageActive: true }), 'close-page')
  assert.equal(usageCardEscapeAction(base), null)
  assert.equal(usageCardEscapeAction({ ...base, open: true, blocked: true }), null)
  assert.equal(usageCardEscapeAction({ ...base, open: true, typing: true }), null)
  assert.equal(usageCardEscapeAction({ ...base, open: true, typing: true, hovering: true }), 'collapse')
})

test('用量的文字写「今日」，不写「今天」', () => {
  for (const [key, text] of Object.entries(USAGE_ZH)) assert.ok(!text.includes('今天'), `${key}：${text}`)
  assert.equal(USAGE_ZH['usage.card.today'], '今日用量')
})

test('字典：中英文的键一样，占位符一样，页面用到的键都有', () => {
  assert.deepEqual(Object.keys(USAGE_EN).sort(), Object.keys(USAGE_ZH).sort())
  const holes = text => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort()
  for (const key of Object.keys(USAGE_ZH)) assert.deepEqual(holes(USAGE_EN[key]), holes(USAGE_ZH[key]), key)
  assert.equal(USAGE_ZH['usage.heat.months'].split(',').length, 12)
  assert.equal(USAGE_EN['usage.heat.months'].split(',').length, 12)
  const source = usageClientFiles.map(file => readFileSync(new URL(file, import.meta.url), 'utf8')).join('\n')
  const used = [...source.matchAll(/\bt\('(usage\.[\w.-]+)'/g)].map(match => match[1])
  assert.ok(used.length > 50)
  for (const key of used) assert.ok(key in USAGE_ZH, key)
  // 拼出来的键逐类查：接口给的代码都要有文字。
  for (const key of ['token', 'c', 'req', 'hit', 'ttft', 'tps', 'ctx', 'retry']) assert.ok(`usage.vital.${key}` in USAGE_ZH, key)
  for (const key of ['gap-over-1h', 'first-request', 'resume', 'system-changed', 'tools-changed', 'other']) assert.ok(`usage.miss.${key}` in USAGE_ZH, key)
  for (const key of ['tools', 'res', 'reas', 'msg', 'inject', 'sys', 'comp']) assert.ok(`usage.comp.${key}` in USAGE_ZH, key)
  for (const key of ['all', 'whale', 'other']) assert.ok(`usage.scope.${key}` in USAGE_ZH, key)
  for (const key of USAGE_RANGES) {
    assert.ok(`usage.range.${key}` in USAGE_ZH, key)
    assert.ok(`usage.chart.title.${key}` in USAGE_ZH, key)
  }
  for (const key of ['auth-failed', 'rate-limited', 'unreachable', 'unexpected']) assert.ok(`usage.quota.state.${key}` in USAGE_ZH, key)
})

test('页面不轮询：客户端代码里没有定时器', () => {
  const source = usageClientFiles.map(file => readFileSync(new URL(file, import.meta.url), 'utf8')).join('\n')
  assert.equal(/setInterval|setTimeout|requestAnimationFrame/.test(source), false)
})

test('feat#338 补充 提供方的名字来自概览的 providerNames（宿主按模型设置页的来源查好的）；页面自己不再带一张表，查不到的原样写 ID，缺失 ID 用本地化未知值', () => {
  const names = { anthropic: 'Anthropic', 'minimax-cn': 'MiniMax · 国内', relay: '我的中转' }
  assert.equal(usageProviderName('custom-a', '未知', names), 'custom-a')
  assert.equal(usageProviderName('anthropic', '未知', names), 'Anthropic')
  assert.equal(usageProviderName('minimax-cn', '未知', names), 'MiniMax · 国内')
  assert.equal(usageProviderName('relay', '未知', names), '我的中转')
  assert.equal(usageProviderName('deepseek-official', '未知', names), 'deepseek-official')
  assert.equal(usageProviderName('deepseek-official', '未知'), 'deepseek-official', '没有名字表时也不折回页面自己的表')
  assert.equal(usageProviderName(null, '未知', names), '未知')
  assert.equal(usageProviderName('', '未知', names), '未知')
})

// ---------- 明细表（替身 React 里跑构建好的 lib/client.js） ----------

/** 明细表展开后的标题。 */
const uiExpandedTitles = (react, textOf) => react.all(node => node.props.className === 'dwb-us-detail-expanded').map(node => textOf(node.children[0]))

/** 明细表的一行：统计值随 n 变，刷新后同一行换成新的对象和新数字。 */
function usageDetailRow(identity, n) {
  const stats = { n: 3, p50: n, p90: n * 2, p99: n * 3 }
  return {
    ...identity, ws: '~/w', preset: null, deleted: false, req: n, tokens: n * 1000, c: n / 10, hit: 0.5,
    ttft: stats, tps: stats, context: stats, output: stats, retries: 0, errors: 0, z: 0.5, baselineN: 7,
    todayTokens: n * 100, median: 90, anomaly: false, reasons: {},
  }
}

async function openDetails(t, view, rows) {
  const { loadClient, textOf } = await import('./react-harness.mjs')
  const client = loadClient(new URL('../lib/client.js', import.meta.url))
  client.set('usageT', (key, params) => (params === undefined ? key : `${key} ${JSON.stringify(params)}`))
  const react = client.react
  const Table = client.get('UsageDetailTable')
  const render = list => react.React.createElement(Table, { view, data: { windowN: 30, priceMissing: [], breakdown: { [view]: list } } })
  react.mount(render(rows))
  t.after(() => react.unmount())
  return {
    async search(value) {
      react.fire(react.one(node => node.type === 'input' && node.props.type === 'search'), 'onChange', { target: { value } })
      await react.settle()
    },
    async open(name) {
      react.fire(react.one(node => node.props.className === 'dwb-us-detail-name' && textOf(node) === name, `「${name}」那一行`), 'onClick')
      await react.settle()
    },
    async refresh(list) {
      react.update(render(list))
      await react.settle()
    },
    expanded: () => react.all(node => node.props.className === 'dwb-us-detail-expanded').map(node => textOf(node.children[0])),
  }
}

test('feat#338 补充 明细表的提供方一行写概览 providerNames 里的名字（同模型设置页），查不到的写 ID；展开后标题也是这个名字', async (t) => {
  const { loadClient, textOf } = await import('./react-harness.mjs')
  const client = loadClient(new URL('../lib/client.js', import.meta.url))
  client.set('usageT', (key, params) => (params === undefined ? key : `${key} ${JSON.stringify(params)}`))
  const react = client.react
  const Table = client.get('UsageDetailTable')
  const rows = [usageDetailRow({ name: 'anthropic' }, 1), usageDetailRow({ name: 'minimax-cn' }, 2), usageDetailRow({ name: 'relay' }, 3)]
  react.mount(react.React.createElement(Table, { view: 'providers', data: { windowN: 30, priceMissing: [], breakdown: { providers: rows }, providerNames: { anthropic: 'Anthropic', relay: '我的中转' } } }))
  t.after(() => react.unmount())
  const names = () => react.all(node => node.props.className === 'dwb-us-detail-name').map(textOf)
  assert.deepEqual(names(), ['Anthropic', 'minimax-cn', '我的中转'])
  react.fire(react.one(node => node.props.className === 'dwb-us-detail-name' && textOf(node) === '我的中转', '「我的中转」那一行'), 'onClick')
  await react.settle()
  assert.deepEqual(uiExpandedTitles(react, textOf), ['我的中转'])
})

test('C 批用量明细：会话行展开后刷新，换成新数据也保持展开，那一行没了才收起', async (t) => {
  const ui = await openDetails(t, 'sessions', [usageDetailRow({ id: 's1', name: '整理文档' }, 1), usageDetailRow({ id: 's2', name: '写周报' }, 2)])
  await ui.open('整理文档')
  assert.deepEqual(ui.expanded(), ['整理文档'])
  await ui.refresh([usageDetailRow({ id: 's1', name: '整理文档' }, 5), usageDetailRow({ id: 's2', name: '写周报' }, 2)])
  assert.deepEqual(ui.expanded(), ['整理文档'])
  await ui.refresh([usageDetailRow({ id: 's2', name: '写周报' }, 2)])
  assert.deepEqual(ui.expanded(), [])
})

test('C 批用量明细：模型行按名字认，刷新后保持展开', async (t) => {
  const ui = await openDetails(t, 'models', [usageDetailRow({ name: 'deepseek-v4' }, 1), usageDetailRow({ name: 'glm-5' }, 2)])
  await ui.open('deepseek-v4')
  await ui.refresh([usageDetailRow({ name: 'glm-5' }, 3), usageDetailRow({ name: 'deepseek-v4' }, 4)])
  assert.deepEqual(ui.expanded(), ['deepseek-v4'])
})

// ---------- 按请求间隔的缓存命中：末尾「工具变更后的请求」那一行（feat#273，替身 React 里挂载整个用量页） ----------

/** 挂载用量页，取「按请求间隔的缓存命中」那一块的子节点：类名（没有类名的写标签名）、文字和条的样式。 */
async function gapsPanel(afterTools, dictionary = USAGE_ZH) {
  const { mountUsagePage } = await import('./usage-page-harness.mjs')
  const { pageOverview } = await import('./fixtures/usage/page-data.mjs')
  const { textOf } = await import('./react-harness.mjs')
  const data = pageOverview()
  // 前四档（50 分钟以内）命中、之后不命中，页面就写出「缓存有效期约 50 分钟」，看新的一行在它上面。
  data.gaps = data.gaps.map((gap, index) => ({ ...gap, n: 10, p50: index < 4 ? 95 : 5 }))
  if (afterTools === undefined) delete data.afterTools
  else data.afterTools = afterTools
  const { react } = await mountUsagePage(data, { dictionary })
  const panel = react.one(node => node.props.className === 'dwb-us-pan dwb-us-pg-gaps' && textOf(node.children[0]).startsWith(dictionary['usage.gaps.title']), '按请求间隔那一块')
  return panel.children.filter(child => typeof child !== 'string').map(node => {
    const kind = node.props.className ?? node.type
    return { kind, text: textOf(node), bar: kind.startsWith('dwb-us-gb') ? node.children[1].children[0].props.style : undefined }
  })
}
const NINE = Array(9).fill('dwb-us-gb')

test('feat#273 添加过工具时，九档下面一条分隔线，再一行「工具变更后的请求」：中位数的条、百分比和 n', async () => {
  const parts = await gapsPanel({ n: 14, p50: 21.4 })
  assert.deepEqual(parts.map(part => part.kind), ['h6', ...NINE, 'dwb-us-div', 'dwb-us-gb added', 'dwb-us-cap'])
  assert.equal(parts[12].text, '缓存有效期约 50 分钟。')
  const added = parts[11]
  assert.equal(added.text, '工具变更后的请求21%n = 14')
  assert.deepEqual(added.bar, { width: '21.4%', background: 'var(--dsw-alias-chart-messages)' }, '不到 50% 用蓝')
  assert.deepEqual((await gapsPanel({ n: 3, p50: 80 }))[11].bar, { width: '80.0%', background: 'var(--dsw-alias-label-secondary)' }, '高于 50% 用灰')
  assert.equal((await gapsPanel({ n: 2, p50: 50 }))[11].bar.background, 'var(--dsw-alias-chart-messages)', '正好 50% 和上面各档一样算蓝')
  assert.equal((await gapsPanel({ n: 1, p50: 0 }))[11].bar.width, '0.6%', '0% 也留一点条，和上面各档一样')
})

test('feat#273 近 N 天没有添加过工具（n = 0 或接口没给）时，分隔线和这一行都不画', async () => {
  for (const afterTools of [{ n: 0, p50: null }, undefined]) {
    assert.deepEqual((await gapsPanel(afterTools)).map(part => part.kind), ['h6', ...NINE, 'dwb-us-cap'], JSON.stringify(afterTools))
  }
})

test('feat#273 英文界面的那一行', async () => {
  const added = (await gapsPanel({ n: 14, p50: 21 }, USAGE_EN)).find(part => part.kind === 'dwb-us-gb added')
  assert.equal(added.text, `${USAGE_EN['usage.gaps.afterTools']}21%n = 14`)
})

// ---------- feat#289 今日用量卡片展开后的行（样稿 docs/mocks/2026-12-05-今日用量卡片.html 第二版） ----------

/** 卡片测试里的「现在」：本机时区 2026-12-05 09:36。卡片按它判断重置时间是不是今天，不读真实时钟（跨午夜那一瞬会错一天）。 */
const CARD_NOW = new Date(2026, 11, 5, 9, 36).getTime()

/** 加载网页包，用中文词典取卡片的行。 */
async function cardRows(facts) {
  const { loadClient } = await import('./react-harness.mjs')
  const { usageTranslator } = await import('./usage-page-harness.mjs')
  const client = loadClient(new URL('../lib/client.js', import.meta.url))
  client.set('usageT', usageTranslator(USAGE_ZH))
  client.set('usageResetTime', iso => usageResetTime(iso, CARD_NOW))
  return { rows: client.get('usageCardRows')(facts), client }
}
const localIso = (date, hours, minutes) => { const at = new Date(date); at.setHours(hours, minutes, 0, 0); return at.toISOString() }
const CARD_TODAY = { tokens: 20260000, requests: 269, cost: {}, rmb: null, bad: 3, serious: false, hit: 91.6, anomalies: ['token', 'req', 'ctx'], priceMissing: ['MiniMax-M4', 'glm-5.4'], baselineDays: 14 }
const CARD_PLANS = [
  { id: 'glm', name: 'GLM Coding Plan', windows: [{ key: '5h', percent: 0 }, { key: 'week', percent: 3, resetsAt: localIso(new Date(2030, 11, 8), 9, 0) }] },
  { id: 'mm', name: 'MiniMax M Plan', windows: [{ key: '5h', percent: 100, resetsAt: localIso(new Date(CARD_NOW), 14, 20) }, { key: 'week', percent: 83, resetsAt: localIso(new Date(2030, 11, 8), 9, 0) }] },
  { id: 'go', name: 'OpenCode Go', windows: [{ key: 'week', percent: 12 }, { key: 'month', percent: 40 }] },
  { id: 'month', name: 'Monthly Plan', windows: [{ key: 'month', percent: 70 }] },
]
const shown = row => [row.label, row.value ?? row.parts?.map(part => part.text + (part.tone ? `(${part.tone})` : '')).join(' · ') ?? '']

test('feat#289 卡片：每行一个短的值；额度两个百分比各自着色；本月只有的那一家不出现', async () => {
  const { rows } = await cardRows({ today: CARD_TODAY, extra: { block: { balances: [], plans: CARD_PLANS, problems: [] }, official: null }, period: undefined, queried: '05:36' })
  assert.deepEqual(rows.map(shown), [
    [USAGE_ZH['usage.card.deviations'].replace('{n}', '3'), ''], ['模型请求', '269'], ['缓存命中', '92%'], ['估算费用', '未计价'],
    ['额度', '5 小时 · 本周'], ['GLM Coding Plan', '0% · 3%'], ['MiniMax M Plan', '100%(serious) · 83%(warn)'], ['OpenCode Go', '— · 12%'],
    ['查询于 05:36', ''],
  ])
  assert.deepEqual(rows.filter(row => row.gap).map(row => row.key), ['quota', 'queried'])
})

test('feat#289 卡片：重置时间、异常是哪几项、哪些模型没有价格放进悬停提示', async () => {
  const { rows } = await cardRows({ today: CARD_TODAY, extra: { block: { balances: [], plans: CARD_PLANS, problems: [] }, official: null }, period: undefined, queried: '05:36' })
  const tips = Object.fromEntries(rows.filter(row => row.tip !== undefined).map(row => [row.key, row.tip]))
  assert.deepEqual(tips, {
    bad: 'Token、模型请求、上下文\n偏离近 14 天基线',
    cost: '未计价：MiniMax-M4、glm-5.4',
    'plan-glm': 'GLM Coding Plan\n5 小时 0%\n本周 3% · 12-08 09:00 重置',
    'plan-mm': 'MiniMax M Plan\n5 小时 已用尽 · 14:20 重置\n本周 83% · 12-08 09:00 重置',
    'plan-go': 'OpenCode Go\n本周 12%',
  })
  // 有一部分模型有价格：照写金额，提示仍列出没有价格的模型；都有价格时没有提示。
  const partial = (await cardRows({ today: { ...CARD_TODAY, cost: { CNY: 0.42 } }, extra: null, period: undefined, queried: undefined })).rows.find(row => row.key === 'cost')
  assert.deepEqual([partial.value, partial.tip], [usageMoney(0.42), '未计价：MiniMax-M4、glm-5.4'])
  const priced = (await cardRows({ today: { ...CARD_TODAY, cost: { CNY: 0.42 }, priceMissing: [] }, extra: null, period: undefined, queried: undefined })).rows.find(row => row.key === 'cost')
  assert.deepEqual([priced.value, priced.tip], [usageMoney(0.42), undefined])
  // 保留原币种，使用概览汇率折算。
  const both = (await cardRows({ today: { ...CARD_TODAY, cost: { USD: 0.42, CNY: 1.5 }, priceMissing: [] }, extra: null, period: undefined, queried: undefined })).rows.find(row => row.key === 'cost')
  assert.deepEqual([both.value, both.tip], ['$0.42 · ¥1.50', undefined])
  const rmb = { rate: 6.6744, date: '2026-12-09', day: '2026-12-10' }
  const converted = (await cardRows({ today: { ...CARD_TODAY, cost: { CNY: 1.5, USD: 0.42 }, rmb, priceMissing: [], official: { money: { CNY: 1.5, USD: 0.42 }, pricedRequests: 2, unpricedRequests: 0 } }, extra: { block: { balances: [{ currency: 'CNY', total: '374.76' }], plans: [], problems: [] } }, period: undefined, queried: undefined })).rows
  const total = converted.find(row => row.key === 'cost')
  assert.deepEqual(converted.filter(row => ['cost', 'official'].includes(row.key)).map(row => row.value), ['≈ ¥4.30', '≈ ¥4.30'])
  assert.match(total.tip, /6\.6744 .*12-09/)
  const zero = (await cardRows({ today: { ...CARD_TODAY, cost: {}, pricedRequests: 0, rmb, priceMissing: ['MiniMax-M4'] }, extra: null })).rows.find(row => row.key === 'cost')
  assert.equal(zero.value, '未计价')
  assert.match(zero.tip, /MiniMax-M4/)
  const mixed = (await cardRows({ today: { ...CARD_TODAY, cost: { USD: 0.42, CNY: 1.5 }, rmb, priceMissing: ['MiniMax-M4'] }, extra: null })).rows.find(row => row.key === 'cost')
  assert.equal(mixed.value, total.value)
  assert.deepEqual(mixed.tip.split('\n'), zero.tip.split('\n'))
  assert.equal(mixed.tip.split('\n')[1], total.tip)
  // 还没有请求时缓存命中写破折号。
  assert.equal((await cardRows({ today: { ...CARD_TODAY, hit: null }, extra: null, period: undefined, queried: undefined })).rows.find(row => row.key === 'hit').value, '—')
})

test('今日用量卡片在洛杉矶也显示参考汇率原来的日期', async t => {
  const previousTimeZone = process.env.TZ
  process.env.TZ = 'America/Los_Angeles'
  t.after(() => {
    if (previousTimeZone === undefined) delete process.env.TZ
    else process.env.TZ = previousTimeZone
  })

  const today = { ...CARD_TODAY, cost: 7.12, rmb: RATE_OK, priceMissing: [] }
  const { rows } = await cardRows({ today, extra: null })
  assert.match(rows.find(row => row.key === 'cost').tip, /7\.12 .*12-09/)
})

test('fix#294 卡片：高峰时段和额度出错的那一家用「 · 」分隔，结尾不加句号', async () => {
  const queriedAt = new Date(2030, 11, 5, 7, 1).toISOString()
  const block = { balances: [{ currency: 'CNY', total: '374.76' }], plans: [], problems: [
    { id: 'kimi', name: 'Kimi', state: 'unreachable', stale: false },
    { id: 'glm', name: 'GLM Coding Plan', state: 'rate-limited', stale: true, queriedAt },
  ] }
  const { rows } = await cardRows({ today: null, extra: { block, official: null }, period: { peak: false, until: new Date(2030, 11, 8, 9, 0).getTime() }, queried: undefined })
  assert.match(rows.at(-1).tip, /12-05 07:01/)
  assert.equal(rows.at(-1).label, rows.at(-1).tip)
  assert.deepEqual(rows.slice(0, -1).map(row => [row.label, row.tip]), [
    ['DeepSeek 余额', undefined], ['空闲时段 · 12-08 09:00 进入高峰', undefined],
    ['Kimi：无法连接', 'Kimi：无法连接'],
  ])
})

test('feat#289 卡片的一行：有提示时套 DSH 的 ui.Tooltip（0.5 秒），没有提示时就是那一行', async (t) => {
  const { client, rows } = await cardRows({ today: CARD_TODAY, extra: { block: { balances: [], plans: CARD_PLANS, problems: [] }, official: null }, period: undefined, queried: '05:36' })
  const { textOf } = await import('./react-harness.mjs')
  const react = client.react
  const Row = client.get('UsageCardRow')
  const plan = rows.find(row => row.key === 'plan-mm')
  react.mount(react.React.createElement(Row, { row: plan }))
  t.after(() => react.unmount())
  const tip = react.one(node => node.type === 'ui.Tooltip', '提示')
  assert.deepEqual([tip.props.label, tip.props.delayMs], [plan.tip, 500])
  const line = react.one(node => node.props?.className === 'dwb-us-glance-row', '那一行')
  assert.equal(textOf(line), 'MiniMax M Plan100% · 83%')
  assert.deepEqual(react.all(node => node.type === 'span' && node.props['data-tone'] !== undefined).map(node => node.props['data-tone']), ['serious', 'warn'])
  react.update(react.React.createElement(Row, { row: rows.find(row => row.key === 'requests') }))
  await react.settle()
  assert.equal(react.all(node => node.type === 'ui.Tooltip').length, 0)
})

test('chore#295 额度没用尽不显示 100%：99.5% 写 99%，到 100% 才写「已用尽」并标红', async () => {
  assert.deepEqual([0, 3.2, 99.4, 99.5, 99.99, 100, 104.6].map(usageQuotaPercent), ['0%', '3%', '99%', '99%', '99%', '100%', '105%'])
  const plans = [{ id: 'z', name: 'GLM Coding Plan', windows: [{ key: '5h', percent: 99.5, resetsAt: localIso(new Date(CARD_NOW), 14, 20) }, { key: 'week', percent: 100 }] }]
  const { rows } = await cardRows({ today: CARD_TODAY, extra: { block: { balances: [], plans, problems: [] }, official: null }, period: undefined, queried: undefined })
  const row = rows.find(item => item.key === 'plan-z')
  assert.deepEqual(shown(row), ['GLM Coding Plan', '99%(warn) · 100%(serious)'])
  assert.equal(row.tip, 'GLM Coding Plan\n5 小时 99% · 14:20 重置\n本周 已用尽')
})

// ---------- feat#338 实现：「估算费用和上下文」里的「API 估算费用（按官方价格）」表（docs/mocks/2026-12-10-等价API费用.html） ----------

const API_COST = {
  totals: { CNY: 3.27, USD: 302.88 },
  mainRequests: 5527,
  requests: 5600,
  providers: [
    {
      provider: 'anthropic', mainRequests: 1901, requests: 1950, tokens: { input: 100_000_000, rd: 150_000_000, wr: 8_000_000, out: 400_000, total: 258_400_000 },
      totals: { USD: 189.47 }, models: [{ model: 'claude-sonnet-5', requests: 1901, mainRequests: 1901, tokens: { input: 0, rd: 0, wr: 0, out: 0, total: 258_400_000 }, cur: 'USD', cost: 189.47, from: 'anthropic' }], unpriced: [],
    },
    {
      provider: 'opencode-go', mainRequests: 1021, requests: 1030, tokens: { input: 0, rd: 0, wr: 0, out: 0, total: 97_700_000 },
      totals: { CNY: 4.31, USD: 69.71 },
      models: [
        { model: 'claude-sonnet-5', requests: 612, mainRequests: 612, tokens: { input: 0, rd: 0, wr: 0, out: 0, total: 66_700_000 }, cur: 'USD', cost: 48.89, from: 'anthropic' },
        { model: 'gpt-5.2', requests: 198, mainRequests: 198, tokens: { input: 0, rd: 0, wr: 0, out: 0, total: 16_600_000 }, cur: 'USD', cost: 14.91, from: 'openai' },
        { model: 'deepseek-v4.1-flash', requests: 84, mainRequests: 84, tokens: { input: 0, rd: 0, wr: 0, out: 0, total: 4_450_000 }, cur: 'CNY', cost: 4.31, from: 'config' },
      ],
      unpriced: [],
    },
    {
      provider: 'muse', mainRequests: 412, requests: 412, tokens: { input: 0, rd: 0, wr: 0, out: 0, total: 26_150_000 },
      totals: { USD: 10.85 },
      models: [{ model: 'muse-ember-1.1-free', requests: 300, mainRequests: 300, tokens: { input: 0, rd: 0, wr: 0, out: 0, total: 20_000_000 }, cur: 'USD', cost: 9, from: 'meta', freeUntil: '2026-11-15' }],
      unpriced: [],
    },
    {
      provider: 'relay', mainRequests: 212, requests: 208, tokens: { input: 0, rd: 0, wr: 0, out: 0, total: 18_620_000 },
      totals: { CNY: 3.27, USD: 12.28 },
      models: [{ model: 'qwen3.8-27b', requests: 46, mainRequests: 46, tokens: { input: 0, rd: 0, wr: 0, out: 0, total: 1_980_000 }, cur: 'CNY', cost: 3.27, from: 'alibaba-cn' }, { model: 'subq-savant-1.4-free', requests: 140, mainRequests: 137, tokens: { input: 0, rd: 0, wr: 0, out: 0, total: 15_000_000 }, cur: 'USD', cost: 12.28, from: 'subquadratic', freeUntil: '2026-11-01' }],
      unpriced: [{ model: 'glm-5.3-highspeed', requests: 29, mainRequests: 29, tokens: { input: 0, rd: 0, wr: 0, out: 0, total: 1_620_000 } }],
    },
    { provider: null, mainRequests: 1, requests: 1, tokens: { input: 0, rd: 0, wr: 0, out: 0, total: 1000 }, totals: { USD: 20.33 }, models: [{ model: 'o3-pro', requests: 1, mainRequests: 1, tokens: { input: 0, rd: 0, wr: 0, out: 0, total: 1000 }, cur: 'USD', cost: 20.33, from: 'openai' }], unpriced: [] },
  ],
}

const textOf = node => (typeof node === 'string' ? node : node.children.map(textOf).join(''))


test('feat#338 实现 分币种的金额：各币种自己的符号和两位小数，美元在前人民币在后，千分位；很小的金额多写两位，不写成 0.00', () => {
  assert.equal(usageApiMoney(189.47, 'USD'), '$189.47')
  assert.equal(usageApiMoney(14.92, 'CNY'), '¥14.92')
  assert.equal(usageApiMoney(2179.01, 'CNY'), '¥2,179.01')
  assert.equal(usageApiMoney(0.0032, 'USD'), '$0.0032')
  assert.equal(usageApiMoney(0.000062, 'USD'), '< $0.0001')
  assert.equal(usageApiMoney(0, 'CNY'), '¥0.00')
  assert.equal(usageApiMoney(null, 'USD'), '—')
  assert.deepEqual([usageMoneyList({ CNY: 3.27, USD: 302.88 }), usageMoneyList({ CNY: 14.92 }), usageMoneyList({ USD: 0, CNY: 0 }), usageMoneyList({}), usageMoneyList(null), usageMoneyList({ CNY: 0.0417, USD: 0.0123 }, 3)], ['$302.88 · ¥3.27', '¥14.92', '¥0.00', '¥0.00', '¥0.00', '$0.012 · ¥0.042'])
})

test('feat#338 实现 表的行：每家一行（模型请求数、Token、分币种的费用），下面是这家要说明的两件事；没有官方价格的模型和过了免费期的说明怎么写', () => {
  const tokens = { input: 0, rd: 0, wr: 0, out: 0, total: 5 }
  const groups = usageApiCostGroups({
    providers: [
      { provider: 'a', mainRequests: 9, requests: 10, tokens, totals: { USD: 1 }, models: [{ model: 'm-free', freeUntil: '2026-11-15' }, { model: 'm-old', freeUntil: '2026-11-01' }], unpriced: [{ model: 'x', mainRequests: 3 }, { model: 'y', mainRequests: 0 }] },
      { provider: 'b', mainRequests: 4, requests: 4, tokens, totals: {}, models: [], unpriced: [{ model: 'x', mainRequests: 2 }, { model: 'y', mainRequests: 1 }] },
      { provider: null, mainRequests: 1, requests: 1, tokens, totals: {}, models: [], unpriced: [] },
    ],
  }, '2026-11-10')
  assert.deepEqual(groups.map(group => [group.provider, group.requests, group.totals]), [['a', 9, { USD: 1 }], ['b', 4, {}], [null, 1, {}]])
  assert.deepEqual(groups[0].notes, [{ kind: 'unpriced', models: ['x'], n: 3 }, { kind: 'free', model: 'm-free', until: '2026-11-15' }], '没有主请求的未计价模型不写；免费期已经过了的不写')
  assert.deepEqual(groups[1].notes, [{ kind: 'unpriced', models: ['x', 'y'], n: 3 }])
  assert.deepEqual(groups[2].notes, [])
  assert.deepEqual(usageApiCostGroups(undefined).length, 0)
})

test('feat#338 补充 页面上的提供方写概览 providerNames 里的名字（API 估算费用（按官方价格）表、监控里的提供方），和模型设置页同一个来源；概览没给名字的原样写 ID', async (t) => {
  const { mountUsagePage } = await import('./usage-page-harness.mjs')
  const { pageOverview } = await import('./fixtures/usage/page-data.mjs')
  const { textOf } = await import('./react-harness.mjs')
  const source = pageOverview()
  const ids = [...new Set(source.apiCost.providers.map(group => group.provider))]
  assert.deepEqual(ids, ['opencode-go'])
  assert.deepEqual(source.providerNames, { 'opencode-go': 'OpenCode Go' }, '合成数据里只有表里查得到的产品名')
  const named = await mountUsagePage({ ...source, providerNames: Object.fromEntries(ids.map(id => [id, `名字·${id}`])) })
  const table = react => react.all(node => node.props.className === 'dwb-us-pc').map(row => textOf(row.children[0].children[0]))
  assert.deepEqual(table(named.react), ids.map(id => `名字·${id}`), '左栏每个提供方一行写名字')
  assert.deepEqual(named.react.all(node => node.props.className === 'dwb-us-pn').map(node => textOf(node.children[0])), source.status.map(item => `名字·${item.p}`), '监控里的提供方')
  const raw = await mountUsagePage({ ...source, providerNames: {} })
  assert.deepEqual(table(raw.react), ids, '没有名字时原样写 ID')
  const fixture = await mountUsagePage(source)
  assert.deepEqual(table(fixture.react), ['OpenCode Go'], '合成数据自带的名字')
  t.after(() => { named.react.unmount(); raw.react.unmount(); fixture.react.unmount() })
})

// ---------- feat#338 实现：「折算为人民币」——点一下才联网取一次汇率，只折合计 ----------

const httpJson = (status, body) => ({ ok: status < 400, status, json: async () => body })
const rmbButton = ui => ui.react.one(node => node.type === 'ui.Button' && ((textOf(node).includes('折算为人民币') || textOf(node).includes('Convert totals to RMB'))), '「折算为人民币」按钮')

// ---------- feat#338 补充：整页的金额各币种自己的数，点了「折算为人民币」跟着当天的汇率记录走 ----------

test('美元柱图刻度和未命中来源金额使用美元符号', async t => {
  const { mountUsagePage } = await import('./usage-page-harness.mjs')
  const { pageOverview } = await import('./fixtures/usage/page-data.mjs')
  const data = pageOverview()
  Object.assign(data, { missXMoney: { USD: 2 }, missBy: [{ why: 'gap-over-1h', money: { USD: 2 } }], wakeInfo: { n: 0, extraMoney: {} } })
  data.T.money = { USD: 5 }
  const { react, client } = await mountUsagePage(data)
  t.after(() => react.unmount())
  assert.equal(client.get('usageChartTick')(2, 'c:USD'), '$2.00')
  assert.equal(client.get('usageChartTick')(2, 'c'), '¥2.00')
  const lever = textOf(react.one(node => node.props.className === 'dwb-us-lever'))
  assert.equal(lever.split('$2.00').length, 3)
})

test('折算监控按完整时间轴保留纯人民币和较长币种序列', () => {
  const series = money => usageMonitorSeries('c', money, { x: 2 }, 7)[0].values
  assert.deepEqual(series({ CNY: [2, 3] }), [2, 3])
  assert.deepEqual(series({ USD: [1], CNY: [2, 3] }), [9, 3])
  assert.deepEqual(series({ USD: [1, 2] }), [7, 14])
})

test('额外费用为零的心跳不参与最大来源排名', () => {
  const data = { T: { money: { USD: 2 } }, missXMoney: { USD: 0.18 }, wakeInfo: { n: 1, extraMoney: {} } }
  const rows = money => usageMissLevers({ ...data, missBy: [{ why: 'gap-over-1h', money }] })
  assert.equal(rows({ USD: 0.18 })[0].reason, 'gap-over-1h')
  assert.deepEqual(rows({}), [])
})

test('分组读取失败时选择器仍标明已显示金额所属的分组', async t => {
  const { mountUsagePage } = await import('./usage-page-harness.mjs')
  const { pageOverview } = await import('./fixtures/usage/page-data.mjs')
  const data = pageOverview()
  data.groupsAvailable = ['all', 'whale', 'other'].map(id => ({ id, sessions: 1 }))
  const { react } = await mountUsagePage(data, { overview: async url => url.includes('group=all') ? Response.json(data) : Response.json({}, { status: 503 }) })
  t.after(() => react.unmount())
  const tabs = () => react.one(node => node.type === 'ui.SegmentedTabs' && node.props.label === '统计范围')
  tabs().props.onChange('other')
  await react.settle()
  assert.equal(tabs().props.value, 'all')
  assert.equal(react.one(node => node.props.id === 'dwb-us-body').props['aria-labelledby'], 'dwb-us-scope-all')
})

test('固定展开的速览卡片先显示余额，不等概览也不重复查询', async () => {
  const { loadClient, textOf } = await import('./react-harness.mjs')
  const { usageTranslator } = await import('./usage-page-harness.mjs')
  const window = { localStorage: { getItem: key => key.endsWith('.expanded') ? '1' : null }, addEventListener() {}, removeEventListener() {} }
  const document = { visibilityState: 'visible', hasFocus: () => true, addEventListener() {}, removeEventListener() {} }
  const requests = []
  let release
  const fetch = async url => {
    requests.push(url)
    if (url.includes('usage.overview')) return new Promise(resolve => { release = resolve })
    const quota = { providers: [{ id: 'deepseek-official', name: 'DeepSeek', state: 'ok', balances: [{ currency: 'CNY', total: '88' }] }] }
    return { ok: true, json: async () => url.includes('quota') ? quota : { money: { CNY: 2 } } }
  }
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { fetch, window, document })
  const info = { subscribe: () => () => {}, getSnapshot: () => new Map() }
  client.set('usageCtx', { layout: { panelInfo: info }, uiSession: { sessionStatus: info } })
  client.set('usageStore', { has: () => true })
  client.set('usageT', usageTranslator())
  const { react } = client
  react.mount(react.React.createElement(client.get('UsageCard'), { wide: true }))
  await react.settle()
  const card = () => textOf(react.one(n => n.props.className === 'dwb-us-glance', '卡片'))
  assert.match(card(), /88/)
  assert.equal(requests.filter(url => url.includes('quota.overview')).length, 1)
  assert.equal(requests.some(url => url.includes('usage.cost')), false)
  release({ ok: false, status: 503 })
  await react.settle()
  assert.match(card(), /88/)
  assert.equal(requests.some(url => url.includes('usage.cost')), false)
})

for (const retry of [false, true]) {
  test('分组切换失败后' + (retry ? '明确重试才切换目标组' : '普通刷新保留显示组'), async t => {
    const { mountUsagePage } = await import('./usage-page-harness.mjs')
    const { pageOverview } = await import('./fixtures/usage/page-data.mjs')
    const data = pageOverview()
    data.groupsAvailable = ['all', 'whale', 'other'].map(id => ({ id, sessions: 1 }))
    const groups = []
    const { react } = await mountUsagePage(data, { overview: async url => {
      groups.push(new URL(url, 'http://localhost').searchParams.get('group'))
      return groups.length === 2 ? Response.json({}, { status: 503 }) : Response.json(data)
    } })
    t.after(() => react.unmount())
    const tabs = () => react.one(n => n.type === 'ui.SegmentedTabs' && n.props.label === '统计范围')
    tabs().props.onChange('other')
    await react.settle()
    assert.equal(tabs().props.value, 'all')
    react.fire(react.one(n => retry ? n.type === 'ui.Button' && textOf(n) === '重试' : n.props.className === 'dwb-us-refresh'), 'onClick')
    await react.settle()
    const target = retry ? 'other' : 'all'
    assert.deepEqual(groups, ['all', 'other', target])
    assert.equal(tabs().props.value, target)
  })
}

test('FW4-29 侧栏先发的请求不能覆盖主页同步的新用量', async t => {
  const { loadClient, textOf } = await import('./react-harness.mjs')
  const { usageTranslator } = await import('./usage-page-harness.mjs')
  const old = Promise.withResolvers()
  const window = { localStorage: { getItem: () => null }, addEventListener() {}, removeEventListener() {} }
  const document = { visibilityState: 'visible', hasFocus: () => true, addEventListener() {}, removeEventListener() {} }
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { fetch: () => old.promise, window, document })
  const info = { subscribe: () => () => {}, getSnapshot: () => new Map() }
  client.set('usageCtx', { layout: { panelInfo: info }, uiSession: { sessionStatus: info } })
  client.set('usageStore', { has: () => false })
  client.set('usageT', usageTranslator())
  const { react } = client
  t.after(() => react.unmount())
  react.mount(react.React.createElement(client.get('UsageCard'), { wide: true }))
  await react.settle()
  const data = x => ({ vitals: [{ key: 'token', x }] })
  client.get('usageCardSink')(data(500))
  await react.settle()
  old.resolve(Response.json(data(100)))
  await react.settle()
  assert.match(textOf(react.one(n => n.props.className === 'dwb-us-glance')), /500/)
})

test('FW4-31 用量页能选择和刷新原型同名自定义组', async t => {
  const { mountUsagePage } = await import('./usage-page-harness.mjs')
  const { pageOverview } = await import('./fixtures/usage/page-data.mjs')
  const data = pageOverview()
  data.groupsAvailable = ['all', 'constructor', 'other'].map(id => ({ id, sessions: 1 }))
  const calls = []
  const { react } = await mountUsagePage(data, { overview: async url => {
    calls.push(url)
    return Response.json(data)
  } })
  t.after(() => react.unmount())
  const tabs = () => react.one(n => n.type === 'ui.SegmentedTabs' && n.props.label === '统计范围')
  tabs().props.onChange('constructor')
  await react.settle()
  assert.equal(tabs().props.value, 'constructor')
  assert.match(calls.at(-1), /group=constructor/)
  react.fire(react.one(n => n.props.className === 'dwb-us-refresh'), 'onClick')
  await react.settle()
  assert.equal(calls.length, 3)
})

test('FW4-34 长间隔普通请求多于心跳时按两者互斥金额排名', () => {
  const data = { missXMoney: { USD: 10 }, T: { money: { USD: 12 } },
    missBy: [{ why: 'gap-over-1h', money: { USD: 10 } }], wakeInfo: { n: 1, extraMoney: { USD: 1 } } }
  const [row] = usageMissLevers(data)
  assert.equal(row.kind, 'reason')
  assert.equal(row.top, 9)
  assert.equal(usageMissLevers(data, 7)[0].top, 63)
})

test('FW4-30 初次余额与本机费用晚到不覆盖强制刷新', async t => {
  const { mountUsagePage } = await import('./usage-page-harness.mjs')
  const { pageOverview } = await import('./fixtures/usage/page-data.mjs')
  const pending = Promise.withResolvers()
  let amount
  const { react } = await mountUsagePage(pageOverview(), { before(client) {
    client.set('usageFetchBalance', async fresh => fresh ? 70 : pending.promise)
    client.set('UsageSide', ({ balance }) => { amount = balance; return null })
  } })
  t.after(() => react.unmount())
  react.fire(react.one(n => n.props.className === 'dwb-us-refresh'), 'onClick')
  await react.settle()
  assert.equal(amount, 70)
  pending.resolve(80)
  await react.settle()
  assert.equal(amount, 70)
})

test('打开用量主页时仅在模型设置行启用时通知能力数据宿主一次', async t => {
  const { mountUsagePage } = await import('./usage-page-harness.mjs')
  const { pageOverview } = await import('./fixtures/usage/page-data.mjs')
  for (const enabled of [false, true]) {
    const calls = []
    const { react } = await mountUsagePage(pageOverview(), { modelSettings: enabled, fetchCalls: calls })
    t.after(() => react.unmount())
    assert.equal(calls.filter(([url]) => url.includes('model-capabilities/open')).length, enabled ? 1 : 0)
    assert.ok(calls.every(([, method]) => method !== 'POST' || enabled))
  }
})

test('价格历史缺失：多天写起止和天数，一天只写那天，跨年两端带年份', () => {
  assert.deepEqual(usagePriceGap(['2026-12-03', '2026-12-01', '2026-12-02']), { key: 'many', from: '12-01', to: '12-03', n: 3 })
  assert.deepEqual(usagePriceGap(['2026-12-01', '2026-12-09']), { key: 'many', from: '12-01', to: '12-09', n: 2 }, '天数是缺记录的天数，不是跨度')
  assert.deepEqual(usagePriceGap(['2026-12-01']), { key: 'one', day: '12-01' })
  assert.deepEqual(usagePriceGap(['2025-12-30', '2026-01-02']), { key: 'many', from: '2025-12-30', to: '2026-01-02', n: 2 })
  assert.equal(usagePriceGap([]), null)
})

test('FW4-32 搜索隐藏展开行时移除对应详情且不复活', async t => {
  const ui = await openDetails(t, 'sessions', ['alpha', 'beta'].map((name, i) => usageDetailRow({ id: name, name }, i + 1)))
  await ui.open('alpha')
  await ui.search('beta')
  assert.deepEqual(ui.expanded(), [])
  await ui.search('')
  assert.deepEqual(ui.expanded(), [])
})

test('FW4-33 监控缺基线排在零偏差和小偏差后，平局维持原序', () => {
  const values = [null, 0.3, -2, 0, -0.3, undefined]
  assert.deepEqual(usageVitalOrder(values.map(z => ({ z }))).map(row => row.z), [-2, 0.3, -0.3, 0, null, undefined])
})

test('FW4-36 近期统计中英文按 7 天标注，固定范围仍为 30 天', async t => {
  const { mountUsagePage, USAGE_ZH, USAGE_EN } = await import('./usage-page-harness.mjs')
  const { pageOverview } = await import('./fixtures/usage/page-data.mjs')
  const { textOf } = await import('./react-harness.mjs')
  for (const dictionary of [USAGE_ZH, USAGE_EN]) {
    const { react } = await mountUsagePage({ ...pageOverview(), windowN: 7 }, { dictionary })
    t.after(() => react.unmount())
    const text = textOf(react.one(n => n.props.className === 'dwb-us-page'))
    assert.match(text, /近 7 天|Last 7 days/)
    assert.doesNotMatch(text, /近 30 天|Last 30 days|30-day estimated/)
    assert.match(dictionary['usage.range.30'], /30/)
    assert.ok(react.all(n => n.props.className === 'dwb-us-ticks').every(n => n.props['aria-label'].includes('7')))
  }
})


for (const initial of [true, false]) {
  test('W2-02 侧栏自身旧读取不能覆盖主页同步的折算状态，初始开启 ' + initial, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: RATE_NOW })
    const { loadClient } = await import('./react-harness.mjs')
    const { usageTranslator } = await import('./usage-page-harness.mjs')
    const pending = Promise.withResolvers(), requests = []
    const window = { localStorage: { getItem: key => key.endsWith('.expanded') ? '1' : null }, addEventListener() {}, removeEventListener() {} }
    const document = { visibilityState: 'visible', hasFocus: () => true, addEventListener() {}, removeEventListener() {} }
    const client = loadClient(new URL('../lib/client.js', import.meta.url), { window, document,
      fetch: url => { requests.push(url); return pending.promise } })
    const info = { subscribe: () => () => {}, getSnapshot: () => new Map() }
    client.set('usageCtx', { layout: { panelInfo: info }, uiSession: { sessionStatus: info } })
    client.set('usageStore', { has: () => false })
    client.set('usageT', usageTranslator())
    const { react } = client
    t.after(() => react.unmount())
    const data = (nowHm, on) => ({ nowHm, ranges: { today: { money: { USD: 1 }, pricedRequests: 1 } }, vitals: [{ key: 'c', x: on ? 7.12 : { USD: 1 } }], rmb: on ? RATE_OK : null })
    client.get('usageRmbSet')(initial ? RATE_OK : null)
    react.mount(react.React.createElement(client.get('UsageCard'), { wide: true }))
    await react.settle()
    assert.equal(requests[0].includes('rmb=1'), true, '侧栏卡片也总是带 rmb=1')
    client.get('usageRmbSet')(initial ? null : RATE_OK)
    client.get('usageCardSink')(data('FRESH', !initial))
    await react.settle()
    const spoken = () => react.one(n => n.props.className === 'dwb-us-glance-main').props['aria-label']
    const fresh = spoken()
    assert.match(fresh, /查询于 FRESH/)
    assert.equal(fresh.includes('≈ ¥7.12'), !initial)
    assert.equal(fresh.includes(RATE_OK.date.slice(5)), !initial)
    pending.resolve(httpJson(200, data('OLD_CARD', initial)))
    await react.settle()
    assert.equal(spoken(), fresh)
  })
}

test('审-20 再补 速览首读失败后悬停重试，旧余额不能覆盖新余额', async t => {
  const { loadClient, createWindow } = await import('./react-harness.mjs')
  const { usageTranslator } = await import('./usage-page-harness.mjs')
  const window = createWindow(), quotas = [], overview = Promise.withResolvers()
  const document = { visibilityState: 'visible', hasFocus: () => true, addEventListener() {}, removeEventListener() {} }
  let reads = 0
  const fetch = async url => {
    if (url.includes('usage.overview')) return ++reads === 1 ? httpJson(503, {}) : overview.promise
    if (url.includes('quota.overview')) {
      const pending = Promise.withResolvers()
      quotas.push(pending)
      const total = await pending.promise
      return httpJson(200, { providers: [{ id: 'deepseek-official', name: 'DeepSeek', state: 'ok', balances: [{ currency: 'CNY', total }] }] })
    }
    return httpJson(200, { money: { CNY: 2 } })
  }
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { fetch, window, document })
  const info = { subscribe: () => () => {}, getSnapshot: () => new Map() }
  client.set('usageCtx', { layout: { panelInfo: info }, uiSession: { sessionStatus: info } })
  client.set('usageStore', { has: () => true })
  client.set('usageT', usageTranslator())
  const { react } = client
  t.after(() => react.unmount())
  react.mount(react.React.createElement(client.get('UsageCard'), { wide: true }))
  await react.settle()
  const card = () => react.one(n => n.props.className === 'dwb-us-glance')
  react.fire(card(), 'onMouseEnter')
  await react.settle()
  react.fire(react.one(n => n.props.className === 'dwb-us-glance-body'), 'onAnimationStart')
  await react.settle()
  assert.equal(reads, 2)
  assert.ok(quotas.length > 0)
  quotas.pop().resolve('88')
  await react.settle()
  assert.match(textOf(card()), /88/)
  for (const old of quotas) old.resolve('11')
  overview.resolve(httpJson(200, { vitals: [] }))
  await react.settle()
  assert.match(textOf(card()), /88/)
  assert.doesNotMatch(textOf(card()), /¥11\.00/)
})

// ---------- feat#389.5：左栏三块、全页人民币、数据说明就地写 ----------

async function pageWith(overrides, options = {}) {
  const { mountUsagePage } = await import('./usage-page-harness.mjs')
  const { pageOverview } = await import('./fixtures/usage/page-data.mjs')
  return mountUsagePage({ ...pageOverview(), ...overrides }, options)
}
const headings = (react, scope) => react.all(node => node.type === 'h5' && scope.contains(node)).map(node => textOf(node))

test('feat#389.5 左栏在「工具」下面依次是按提供方的估算费用、上下文与缓存；右栏不再有费用和上下文那一块', async t => {
  const { react } = await pageWith({ apiCost: structuredClone(API_COST) })
  t.after(() => react.unmount())
  const side = react.one(node => node.props.className === 'dwb-us-side')
  const names = headings(react, side).map(text => text.replace(/\s.*$/, ''))
  const tools = names.indexOf('工具')
  assert.deepEqual(names.slice(tools), ['工具', '按提供方的估算费用', '上下文与缓存'])
  const main = react.one(node => node.props.className === 'dwb-us-main')
  const mainTitles = headings(react, main).map(text => text.slice(0, 4))
  assert.equal(mainTitles.some(text => text.startsWith('估算费用和') || text.startsWith('官方 A')), false)
  assert.equal(react.all(node => node.props.className === 'dwb-us-pans').length, 0)
  assert.equal(react.all(node => node.props.className === 'dwb-us-notes').length, 0, '页面底部没有单独的说明区')
  const context = react.one(node => node.type === 'section' && node.children[0]?.type === 'h5' && textOf(node.children[0]).startsWith('上下文与缓存'))
  assert.equal(react.all(node => node.type === 'h6' && context.contains(node)).length, 3, '上下文构成、缓存命中、缓存未命中各一块')
})

test('feat#389.5 按提供方的估算费用：每家一行，模型缩进在下面，没有价格的模型在费用格写未计价，汇率和日期写在标题旁', async t => {
  const { pageOverview } = await import('./fixtures/usage/page-data.mjs')
  const source = { ...pageOverview(), apiCost: structuredClone(API_COST), rmb: RATE_OK }
  const { react } = await pageWith(source, { rmbData: source })
  t.after(() => react.unmount())
  const section = react.one(node => node.type === 'section' && node.children[0]?.type === 'h5' && textOf(node.children[0]).startsWith('按提供方的估算费用'))
  const title = textOf(section.children[0])
  assert.ok(title.includes('7.12') && title.includes(RATE_OK.date.slice(5)), '标题旁写汇率和中间价的日子')
  assert.equal(title.includes('欧洲央行'), false)
  const rows = react.all(node => node.props.className === 'dwb-us-pc' && section.contains(node))
  assert.equal(rows.length, API_COST.providers.length, '每个提供方一块')
  const relay = rows.find(row => textOf(row).startsWith('relay'))
  const unpriced = react.all(node => node.props.className?.includes('dwb-us-pc-m') && relay.contains(node)).find(node => textOf(node).includes('glm-5.3-highspeed'))
  assert.ok(textOf(unpriced).endsWith('未计价'))
  assert.equal(textOf(section).includes('¥') && !textOf(section).includes('$'), true, '全页只写人民币')
})

test('feat#389.5 读不了的会话算一项异常：顶部多一项，监控表多一行，没有时不出现', async t => {
  const normal = await pageWith({ unreadable: 0 })
  t.after(() => normal.react.unmount())
  const bad = await pageWith({ unreadable: 3 })
  t.after(() => bad.react.unmount())
  const count = react => Number(textOf(react.one(node => node.props.className === 'dwb-us-verdict')).match(/(\d+) 项异常/)?.[1] ?? 0)
  assert.equal(count(bad.react), count(normal.react) + 1)
  const row = react => react.all(node => node.props.className === 'dwb-us-mr hot' && textOf(node).includes('会话读取失败'))
  assert.equal(row(normal.react).length, 0)
  assert.equal(row(bad.react).length, 1)
  assert.ok(textOf(row(bad.react)[0]).includes('3'))
  assert.equal(textOf(row(bad.react)[0]).includes('未计入'), false, '行里只有数量，没有解释句')
})

test('feat#389.5 价格记录那句、没有价格的模型和读不了的会话都不再单独成句；没有价格的模型跟在费用总数后面', async t => {
  const { react } = await pageWith({ priceHistoryMissing: true, priceHistoryMissingDates: ['2026-12-01'], unreadable: 2 })
  t.after(() => react.unmount())
  const caps = react.all(node => node.props.className === 'dwb-us-cap').map(textOf)
  assert.equal(caps.some(text => text.includes('当前价格估算') || text.includes('无价格信息') || text.includes('无法读取，未计入')), false)
  assert.match(textOf(react.one(node => node.props.className === 'dwb-us-head')), /不含 \d+ 个未计价模型/)
})

test('feat#389.5 余额与额度：全是 0% 的套餐写一行未使用，读取失败的套餐写错误色圆点和原因', async t => {
  const { loadClient } = await import('./react-harness.mjs')
  const client = loadClient(new URL('../lib/client.js', import.meta.url))
  client.set('usageT', (key, params) => USAGE_ZH[key].replace(/\{(\w+)\}/g, (_, name) => String(params?.[name])))
  const { react } = client
  t.after(() => react.unmount())
  const block = {
    balances: [], gap: null,
    plans: [
      { id: 'idle', name: 'OpenCode Go', windows: [{ key: '5h', percent: 0 }, { key: 'week', percent: 0 }] },
      { id: 'busy', name: 'Kimi', windows: [{ key: '5h', percent: 40, resetsAt: '2026-11-10T08:00:00Z' }] },
    ],
    problems: [{ id: 'glm', name: 'GLM Coding Plan', state: 'unexpected', stale: false, queriedAt: 0 }],
  }
  react.mount(react.React.createElement(client.get('UsageBalance'), { block }))
  const text = textOf(react.one(node => node.type === 'section'))
  assert.ok(text.includes('OpenCode Go未使用'))
  assert.equal(react.all(node => node.props.className === 'dwb-us-q').length, 1, '只有用过的套餐画条')
  const problem = react.one(node => node.props.className?.includes('dwb-us-problem'))
  assert.ok(textOf(problem).startsWith('GLM Coding Plan'))
  assert.ok(textOf(problem).includes('读取失败：响应无法解析'))
  assert.ok(problem.children[0].props.style.background.includes('serious'))
})

test('feat#389.5 由美元折算来的金额都带「≈」：监控的估算费用和缓存未命中的最大来源', async t => {
  assert.equal(usageCostText(7.1, true), '≈ ¥7.10')
  assert.equal(usageCostText(7.1, false), '¥7.10')
  const { pageOverview } = await import('./fixtures/usage/page-data.mjs')
  const source = pageOverview()
  const rmb = { rate: 7, date: '2026-11-09', day: '2026-11-10', fetchedAt: '2026-11-10T01:00:00Z' }
  const vitals = usd => source.vitals.map(vital => (vital.key === 'c' ? { ...vital, x: 3.1, m: 1.2, z: 2, s: 0.5, converted: { x: usd, m: usd } } : vital))
  const monitorCost = async usd => {
    const data = { ...source, rmb, vitals: vitals(usd), missXMoney: { USD: usd ? 1 : 0, CNY: 1 } }
    const { react } = await pageWith(data, { rmbData: data })
    t.after(() => react.unmount())
    return react.all(node => node.props.className?.startsWith('dwb-us-mr') && textOf(node).startsWith('估算费用')).map(textOf)[0]
  }
  assert.match(await monitorCost(true), /^估算费用≈ ¥3\.10≈ ¥1\.20/)
  assert.doesNotMatch(await monitorCost(false), /≈/)
})

test('feat#389.5 全部会话都读不了时顶部异常和监控里的「会话读取失败」仍显示，不被空状态盖住', async t => {
  const { pageOverview } = await import('./fixtures/usage/page-data.mjs')
  const empty = pageOverview({ idleDays: 70 })
  const data = { ...empty, life: { ...empty.life, tokens: 0 }, unreadable: 3 }
  const { react } = await pageWith(data)
  t.after(() => react.unmount())
  const verdict = textOf(react.one(node => node.props.className === 'dwb-us-verdict'))
  assert.match(verdict, /1 项异常/)
  assert.ok(react.all(node => node.props.className === 'dwb-us-mr hot' && textOf(node).includes('会话读取失败')).length === 1)
  assert.ok(textOf(react.one(node => node.props.className === 'dwb-us-state')).includes('还没有用量记录'))
})

test('feat#389.5 额度百分比读不出来是未知，不是 0%：只有每个窗口都明确是 0 才写未使用', async t => {
  const { loadClient } = await import('./react-harness.mjs')
  const client = loadClient(new URL('../lib/client.js', import.meta.url))
  client.set('usageT', (key, params) => USAGE_ZH[key].replace(/\{(\w+)\}/g, (_, name) => String(params?.[name])))
  const { react } = client
  t.after(() => react.unmount())
  const block = { balances: [], gap: null, problems: [], plans: [
    { id: 'zero', name: 'A 套餐', windows: [{ key: '5h', percent: 0 }, { key: 'week', percent: 0 }] },
    { id: 'unknown', name: 'B 套餐', windows: [{ key: '5h', percent: undefined }, { key: 'week', percent: 0 }] },
  ] }
  react.mount(react.React.createElement(client.get('UsageBalance'), { block }))
  const text = textOf(react.one(node => node.type === 'section'))
  assert.ok(text.includes('A 套餐未使用'))
  assert.equal(text.includes('B 套餐未使用'), false)
  const rows = react.all(node => node.props.className === 'dwb-us-q').map(textOf)
  assert.equal(rows.length, 2)
  assert.ok(rows[0].startsWith('5 小时—'), '未知的窗口写破折号')
  assert.ok(rows[1].includes('0%'))
})

test('feat#389.5 提供方状态块写明近 30 天；模型行带请求数和 Token；上下文与缓存带整体汇总', async t => {
  const { pageOverview } = await import('./fixtures/usage/page-data.mjs')
  const data = { ...pageOverview(), apiCost: structuredClone(API_COST), rmb: null }
  const { react } = await pageWith(data)
  t.after(() => react.unmount())
  const providers = react.one(node => node.type === 'section' && node.children[0]?.children[0]?.type === 'h5' && textOf(node.children[0]).startsWith('提供方'))
  assert.ok(textOf(providers.children[0]).includes(`近 ${data.windowN} 天`))
  const sonnet = react.all(node => node.props.className?.includes('dwb-us-pc-v') && textOf(node).includes('1,901 模型请求'))
  assert.equal(sonnet.length, 1, '模型那一行下面有它自己的模型请求和 Token')
  assert.ok(textOf(sonnet[0]).includes('258.40M Token'))
  const context = react.one(node => node.type === 'section' && node.children[0]?.type === 'h5' && textOf(node.children[0]).startsWith('上下文与缓存'))
  const summary = textOf(context.children[1])
  assert.ok(summary.includes(usageCount(data.T.main) + ' 模型请求') && summary.includes('缓存命中') && summary.includes('缓存节省'))
})

// ---------- feat#389.7：额度读取失败算异常 ----------

const QUOTA_OK = { queriedAt: 0, providers: [{ id: 'kimi', name: 'Kimi', plan: 'Coding', state: 'ok', windows: [{ key: '5h', percent: 10 }] }] }
const quotaWithFailures = n => ({ queriedAt: 0, providers: [...QUOTA_OK.providers, ...Array.from({ length: n }, (_, index) => ({ id: `bad${index}`, name: `坏套餐 ${index}`, state: index === 0 ? 'unexpected' : 'unreachable', stale: index === 1, queriedAt: 0 }))] })
const issueCount = react => Number(react.all(node => node.props.className === 'dwb-us-verdict').map(textOf)[0]?.match(/(\d+) 项异常/)?.[1] ?? 0)
const quotaRow = react => react.all(node => node.props.className === 'dwb-us-mr hot' && textOf(node).includes('额度读取失败'))

test('feat#389.7 读取失败的套餐每个算一项异常：顶部异常数多几项，监控多一行写个数，没有失败时都不出现', async t => {
  const none = await pageWith({}, { quota: QUOTA_OK })
  t.after(() => none.react.unmount())
  const two = await pageWith({}, { quota: quotaWithFailures(2) })
  t.after(() => two.react.unmount())
  assert.equal(issueCount(two.react), issueCount(none.react) + 2, '含「显示旧数据」的那种，两个套餐两项')
  assert.equal(quotaRow(none.react).length, 0)
  assert.equal(quotaRow(two.react).length, 1)
  assert.ok(textOf(quotaRow(two.react)[0]).includes('2'))
  assert.equal(textOf(quotaRow(two.react)[0]).includes('读取失败：'), false, '详细的错误文字只留在余额与额度里')
  // 会话读取失败和额度读取失败各占一项。
  const both = await pageWith({ unreadable: 1 }, { quota: quotaWithFailures(1) })
  t.after(() => both.react.unmount())
  assert.equal(issueCount(both.react), issueCount(none.react) + 2)
})

test('feat#389.7 全部会话都读不了（空状态）时，额度读取失败也在顶部和监控里', async t => {
  const { pageOverview } = await import('./fixtures/usage/page-data.mjs')
  const empty = pageOverview({ idleDays: 70 })
  const data = { life: { ...empty.life, tokens: 0 }, vitals: empty.vitals.map(vital => ({ ...vital, anomaly: false })) }
  const quiet = await pageWith(data, { quota: QUOTA_OK })
  t.after(() => quiet.react.unmount())
  const { react } = await pageWith(data, { quota: quotaWithFailures(1) })
  t.after(() => react.unmount())
  assert.equal(issueCount(quiet.react), 0)
  assert.equal(issueCount(react), 1)
  assert.equal(quotaRow(quiet.react).length, 0)
  assert.equal(quotaRow(react).length, 1)
  assert.ok(textOf(react.one(node => node.props.className === 'dwb-us-state')).includes('还没有用量记录'), '确实是空状态')
})

test('feat#389.7 用「 · 」隔开的说明行：每一项是一个不拆开的整体，只在分隔号处换行', async t => {
  const { react } = await pageWith({}, {})
  t.after(() => react.unmount())
  const context = react.one(node => node.type === 'section' && node.children[0]?.type === 'h5' && textOf(node.children[0]).startsWith('上下文与缓存'))
  const line = context.children[1]
  const items = react.all(node => node.props.className === 'dwb-us-item' && line.contains(node)).map(textOf)
  assert.equal(items.length, 3, '模型请求、缓存命中、缓存节省各一项')
  assert.ok(items[1].startsWith('缓存命中'))
  assert.match(USAGE_CSS, /\.dwb-us-item\{[^}]*white-space:nowrap/)
  const caption = react.all(node => node.props.className === 'dwb-us-item' && react.one(n => n.props.className === 'dwb-us-head').contains(node))
  assert.ok(caption.length >= 2, '左栏顶部的说明行也一样')
})

test('feat#389.7 会话读取失败、额度读取失败两行没有历史数据可比：中位数和 z 都写破折号，只有今日一格是个数', async t => {
  const { react } = await pageWith({ unreadable: 2 }, { quota: quotaWithFailures(1) })
  t.after(() => react.unmount())
  for (const label of ['会话读取失败', '额度读取失败']) {
    const row = react.all(node => node.props.className === 'dwb-us-mr hot' && textOf(node).includes(label))[0]
    const cells = row.children.filter(child => typeof child !== 'string' && child.props.className?.startsWith('dwb-us-n')).map(textOf)
    assert.equal(cells.length, 3, label)
    assert.notEqual(cells[0], '—', `${label}：今日写个数`)
    assert.deepEqual(cells.slice(1), ['—', '—'], `${label}：中位数和 z 写破折号`)
  }
})

test('feat#389.7 左栏所有「名称 + 数值」的行写法一致：名称可缩可截断，数值不缩不截断；左栏各块的网格列不被长名字撑宽', () => {
  assert.match(USAGE_CSS, /\.dwb-us-side section\{display:grid;grid-template-columns:minmax\(0,1fr\);/)
  assert.match(USAGE_CSS, /\.dwb-us-kv>span:first-child,\.dwb-us-kv \.dwb-us-tr\{flex:1 1 0\}/)
  assert.match(USAGE_CSS, /\.dwb-us-kv b\{flex:0 0 auto;/)
  assert.match(USAGE_CSS, /\.dwb-us-rw \.dwb-us-tr\{flex:1 1 0\}/)
  assert.match(USAGE_CSS, /\.dwb-us-tr\{overflow:hidden;text-overflow:ellipsis;white-space:nowrap\}/)
})

test('A61 英文数量按各自的数值变形，标题原文不参与替换', async () => {
  const { usageTranslator } = await import('./usage-page-harness.mjs')
  const en = usageTranslator(USAGE_EN)
  const units = [
    ['verdict.ok', 'metric', 'metrics'],
    ['verdict.bad', 'anomaly', 'anomalies'], ['card.deviations', 'metric deviation', 'metric deviations'],
    ['life.days', 'day', 'days'], ['providers.requests', 'request', 'requests'],
    ['sessions.turns', 'turn', 'turns'], ['details.summary', 'item', 'items'],
    ['hero.unpriced', 'unpriced model', 'unpriced models'], ['months.retries', 'retry', 'retries'],
    ['months.compactions', 'compaction', 'compactions'], ['miss.count', 'time', 'times'],
  ]
  for (const [key, one, other] of units) for (const n of [0, 1, 2, '1', '1,001']) {
    const phrase = en('usage.' + key, { n, days: 1 })
    assert.ok(new RegExp(n + ' ' + (String(n) === '1' ? one : other) + '\\b').test(phrase), phrase)
  }
  const line = en('usage.months.summary', { days: 1, requests: '1', sessions: 2, tokens: '1', cost: '$2' })
  assert.match(line, /1 token\b.*1 request\b.*2 sessions\b.*1 active day\b/)
  assert.ok(en('usage.chart.cell', { label: '1 days 1 requests', tokens: '2', n: 1, cost: '$1' }).startsWith('1 days 1 requests'))
  assert.match(en('usage.chart.band', { n: 1 }), /1 day\b/)
  assert.match(en('usage.chart.aria', { n: 1 }), /1 active day\b/)
  assert.match(en('usage.chart.totalRequests', { value: '1' }), /1 request\b/)
  assert.match(en('usage.sessions.open', { name: 'Quota 1 days' }), /1 days/)
})

test('A57 A59 未命中为总额占比，间隔最后一档含下界', async () => {
  const { usageTranslator } = await import('./usage-page-harness.mjs')
  for (const dictionary of [USAGE_EN, USAGE_ZH]) assert.match(usageTranslator(dictionary)('usage.gaps.over', { value: 12 }), /≥\s*12/)
  for (const kind of ['wake', 'reason', 'wakeIn', 'reasonIn']) {
    assert.match(usageTranslator(USAGE_EN)('usage.lever.' + kind, { days: 7, share: '20%' }), /20% of/)
  }
})

test('英文界面：用量页、明细表、余额与额度和侧边栏卡片里的提供商名与 M Plan 名称没有汉字，自定义提供商的显示名称不变', async t => {
  const { mountUsagePage, usageTranslator } = await import('./usage-page-harness.mjs')
  const { pageOverview } = await import('./fixtures/usage/page-data.mjs')
  const { FAMILIES } = await import('../lib/provider-catalog.js')
  const { providerNamesOf } = await import('../lib/usage-overview.js')
  const { QUOTA_ADAPTERS } = await import('../lib/quota-adapters.js')
  const chinese = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u
  const routes = [...FAMILIES.flatMap(family => family.variants.map(variant => variant.route)), 'deepseek-official', 'deepseek-account']
  // 会话标题是用户自己的内容，换成英文后再查页面。
  const source = JSON.parse(JSON.stringify(pageOverview()).replaceAll('任务 ', 'Task '))
  const names = providerNamesOf([...routes, 'relay'], { directory: [{ provider: 'relay', displayName: 'My relay' }] })
  assert.ok(Object.values(names).some(name => chinese.test(name)), '宿主给的名字照中文目录')
  const data = { ...source, status: [...routes, 'relay'].map(p => ({ ...source.status[0], p })), providerNames: names }
  const nameOf = id => QUOTA_ADAPTERS.find(adapter => adapter.id === id).name
  const windows = [{ key: '5h', percent: 100 }, { key: 'week', percent: 30 }]
  const quota = { queriedAt: 0, spend: null, providers: [
    { id: 'minimax-cn', name: nameOf('minimax-cn'), state: 'ok', plan: 'Max', windows, queriedAt: 0 },
    { id: 'minimax', name: nameOf('minimax'), state: 'unexpected', stale: true, windows, queriedAt: 0 },
    { id: 'mine', name: '我的套餐', state: 'ok', windows, queriedAt: 0 },
  ] }
  const { react, client } = await mountUsagePage(data, { dictionary: USAGE_EN, quota })
  t.after(() => react.unmount())
  const shown = () => react.all(() => true).flatMap(node => [...node.children.filter(child => typeof child === 'string'),
    ...['aria-label', 'placeholder', 'title', 'label', 'value'].map(key => node.props[key]).filter(value => typeof value === 'string')])
  const page = shown()
  assert.ok(page.some(text => text.includes('My relay')))
  assert.ok(page.some(text => text.includes('我的套餐')), '自定义提供商的显示名称不变')
  assert.deepEqual(page.filter(text => chinese.test(text.replaceAll('我的套餐', ''))), [])

  const block = usageBalanceBlock(quota, null)
  client.set('usageT', usageTranslator(USAGE_EN))
  const rows = client.get('usageCardRows')({ today: null, extra: { block: { ...block, failed: true } }, period: undefined, queried: undefined })
  const card = rows.flatMap(row => [row.label, row.value, row.tip, ...(row.parts ?? []).map(part => part.text)]).filter(text => typeof text === 'string')
  assert.deepEqual(card.filter(text => chinese.test(text.replaceAll('我的套餐', ''))), [])

  const detail = client.get('UsageDetailTable')
  react.mount(react.React.createElement(detail, { view: 'providers', data: { windowN: 30, priceMissing: [], baselineDays: 14, providerNames: names, breakdown: { providers: routes.map((name, index) => usageDetailRow({ name }, index + 1)) } } }))
  await react.settle()
  assert.deepEqual(shown().filter(text => chinese.test(text)), [])
})
