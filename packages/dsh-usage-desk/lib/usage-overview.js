/** 用量主页响应；算法来自 research/raw/M 的样稿脚本，费用按当前配置计算。 */
import { calendar, hasExplicitUsagePrices, peakPeriod, priceRows } from './usage-config.js'
import { equivalentApiCost } from './usage-api-cost.js'
import { usageBreakdown } from './usage-breakdown.js'
import { FAMILIES, routeMeta } from './provider-catalog.js'
import { moneyAdd, moneyOf, moneyToCny, moneyRank, moneySample } from './usage-money.js'
import { HOLIDAY_TABLE_LAST_YEAR } from './usage-holidays.js'
import { quantile as q, mad, robustZ, mannWhitney, gini, streaks, shiftDay } from './usage-stats.js'

const sum = (a, f) => a.reduce((x, y) => x + f(y), 0)
const tok = r => r.input + r.rd + r.wr + r.out
const HOUR = 3600e3
const MINUTE = 60e3

/** 所在的实际小时起点。重复出现的本地时刻对应不同的时间戳。 */
export function usageHourStart(now, clock) {
  return (Math.floor(now / MINUTE) - Number(clock.hm.slice(3))) * MINUTE
}

/** 在统计时区找到该日首分钟。按上个日界推算，跨时区偏移变化时改用二分定位。 */
function startOfDay(at, day, guess) {
  if (guess != null && at(guess).day === day && at(guess - MINUTE).day !== day) return guess
  const utc = Date.parse(day + 'T00:00Z') / MINUTE
  let lo = utc - 1440, hi = utc + 1440
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (at(mid * MINUTE).day < day) lo = mid + 1
    else hi = mid
  }
  return lo * MINUTE
}

/** 小时、日期、范围和月合计均按币种补偿求和，计价记录保留显式零价。 */
function addCharge(target, { cur, c }) {
  if (cur == null) {
    target.unpricedRequests++
    return
  }
  target.pricedRequests++
  moneyAdd(target.money, cur, c, target.correction ??= {})
}

function chargesOf(rows = []) {
  const totals = { money: {}, pricedRequests: 0, unpricedRequests: 0 }
  for (const row of rows) addCharge(totals, row)
  // 补偿量只在累加时使用，不随概览返回。
  const { money, pricedRequests, unpricedRequests } = totals
  return { money, pricedRequests, unpricedRequests }
}

/** 统计样本按金额从小到大补偿求和，同一组请求的排列不影响结果。只排序分组副本。 */
function sampleTotals(rows) {
  return chargesOf(rows.sort((a, b) => a.c - b.c)).money
}

/** 每个币种的样本和折算后的样本在进入统计函数前按同一精度归一。 */
function sampleMoney(rows) {
  const money = sampleTotals(rows)
  for (const cur of Object.keys(money)) money[cur] = moneySample(money[cur])
  return money
}
const cnySample = (money, rate) => moneySample(moneyToCny(money, rate))

const newHour = () => ({ tokens: 0, ...chargesOf(), n: 0, rd: 0, prompt: 0 })

/** 少数时区只调整半小时，24 个实际小时无法直接由日历图的整点相加。 */
function rollingHours(at, now) {
  const last = usageHourStart(now, at(now)), first = last - 23 * HOUR
  if (at(first).hm.endsWith(':00') && at(last).hm.endsWith(':00')) return null
  return Array.from({ length: 24 }, (_, index) => {
    const start = first + index * HOUR
    const { day, hour, hm } = at(start)
    return { day, hour, minute: Number(hm.slice(3)), start, use: newHour(), now: index === 23, future: false }
  })
}

/** 热力图按本地钟点合计，小时图单独给出夏令时切换日的实际小时顺序。 */
function hourlyHistory(at, now, rows, baselineDays, firstRecord) {
  const { day: today, hour: nowH } = at(now), hoursSince = shiftDay(today, -365 - baselineDays)
  const todayStart = startOfDay(at, today)
  const tomorrowStart = startOfDay(at, shiftDay(today, 1), todayStart + 24 * HOUR)
  const hourlyOverrides = {}, recentHours = {}
  const rollingSince = shiftDay(today, -baselineDays), rolling = {}, windowsByDay = new Map()
  const weekStart = shiftDay(today, -6)
  const first = firstRecord != null && firstRecord < weekStart ? firstRecord : weekStart
  let end = tomorrowStart
  for (let day = today; day >= hoursSince && day >= first; day = shiftDay(day, -1)) {
    const begin = day === today ? todayStart : startOfDay(at, day, end - 24 * HOUR)
    if (end - begin !== 24 * HOUR) {
      const slots = hourlyOverrides[day] = []
      for (let start = begin; start < end;) {
        const { hour, hm } = at(start)
        const minute = Number(hm.slice(3))
        const next = Math.min(end, start + HOUR - minute * MINUTE)
        slots.push({ day, hour, minute, start, use: newHour(), now: start <= now && now < next, future: start > now })
        start = next
      }
    }
    // 历史滚动窗口与当前窗口使用同一算法。只有跨过非整小时调钟时才需要重新按时间戳分桶。
    if (day >= rollingSince) {
      const local = hourlyOverrides[day]
      const anchor = day === today ? now : local ? local.findLast(slot => slot.hour <= nowH)?.start : begin + nowH * HOUR
      const slots = anchor == null ? null : rollingHours(at, anchor)
      if (slots) {
        rolling[day] = slots
        for (const date of new Set(slots.map(slot => slot.day))) {
          if (!windowsByDay.has(date)) windowsByDay.set(date, [])
          windowsByDay.get(date).push(slots)
        }
      }
    }
    end = begin
  }
  // 小时桶同时用于费用基线和份额。统一求和顺序，但不在这里舍入。
  const hourRows = new Map()
  function addHour(hour, row) {
    hour.tokens += tok(row)
    if (row.cur == null) hour.unpricedRequests++
    else {
      hour.pricedRequests++
      if (!hourRows.has(hour)) hourRows.set(hour, [])
      hourRows.get(hour).push(row)
    }
    if (row.kind === 'main') {
      hour.n++
      hour.rd += row.rd
      hour.prompt += row.prompt
    }
  }
  for (const row of rows) {
    if (row.day < hoursSince) continue
    const hours = recentHours[row.day] ??= {}
    addHour(hours[row.hour] ??= newHour(), row)
    const slots = hourlyOverrides[row.day]
    if (slots) addHour(slots.findLast(slot => slot.start <= row.t).use, row)
    for (const window of windowsByDay.get(row.day) ?? []) {
      const index = Math.floor((row.t - window[0].start) / HOUR)
      if (window[index]) addHour(window[index].use, row)
    }
  }
  for (const [hour, charges] of hourRows) hour.money = sampleTotals(charges)
  const { [today]: slots24, ...history24 } = rolling
  return { todayStart, tomorrowStart, hoursSince, recentHours, hourlyOverrides,
    ...(slots24 ? { slots24 } : {}), ...(Object.keys(history24).length ? { history24 } : {}) }
}

/** 统一为同名工作区加短标识。保留旧版已删除摘要的尾名，不假定它属于同名的新目录。 */
function workspaceNames(digests) {
  const byName = new Map()
  for (const { session: { ws, wsKey } } of digests) {
    if (!byName.has(ws)) byName.set(ws, new Set())
    byName.get(ws).add(wsKey)
  }
  const names = new Map(), reserved = new Set(byName.keys())
  for (const [name, keys] of byName) {
    if (keys.size < 2) continue
    for (const key of [...keys].sort()) {
      if (!key) continue
      let length = 5, label
      do { label = name + ' · ' + key.slice(0, length++) } while (reserved.has(label) && length <= key.length)
      reserved.add(label)
      names.set(key, label)
    }
  }
  return session => names.get(session.wsKey) ?? (session.ws || null)
}

function sessionIds(...events) {
  const ids = new Set()
  for (const list of events) for (const row of list) ids.add(row.s)
  return ids
}
/** 按键分组的 token 占比，从大到小。@param {object[]} rs 记录。@param {(row: object) => string | null} key 分组键。@returns {Array<{n: string | null, v: number, p: number}>} 名称、token、占这些记录合计的比例。 */
function shares(rs, key) {
  const values = new Map(), total = sum(rs, tok)
  for (const r of rs) { const k = key(r); values.set(k, (values.get(k) ?? 0) + tok(r)) }
  return [...values].map(([n, v]) => ({ n, v, p: total ? v / total : 0 })).sort((a, b) => b.v - a.v)
}
const blankParts = () => ({ sys: 0, tools: 0, inject: 0, msg: 0, reas: 0, res: 0, comp: 0 })
const newDay = () => ({ tokens: 0, ...chargesOf(), n: 0, rd: 0, p: 0, ttft: [], tps: [], prompt: [], retries: 0 })
const moneyQuantile = (values, p) => moneySample(q(values, p))
const pct = (a, quantile = q) => ({ n: a.length, p50: quantile(a, .5), p90: quantile(a, .9), p99: quantile(a, .99), max: quantile(a, 1) })
const tpsOf = rows => rows.filter(r => r.dec > 200 && r.out > 20).map(r => r.out / (r.dec / 1000))
/** 有汇率时各币种合计共用已计价请求数作分母，折算相加即总体均价。无汇率时各币种独立计算。 */
function moneyAvg(rows, rmb) {
  const totals = {}, counts = {}
  let priced = 0
  for (const row of rows) {
    if (row.cur == null) continue
    moneyAdd(totals, row.cur, row.c)
    counts[row.cur] = (counts[row.cur] ?? 0) + 1
    priced++
  }
  if (!priced) return null
  return Object.fromEntries(Object.entries(totals).map(([cur, amount]) => [cur, Number((amount / (rmb ? priced : counts[cur])).toPrecision(12))]))
}

const unpricedModels = rows => [...new Set(rows.filter(r => r.cur == null).map(r => r.m || null))].sort()
function mainHit(main) {
  const prompt = sum(main, r => r.prompt)
  return prompt ? sum(main, r => r.rd) / prompt : null
}

/** 按站点或计费方式分几条线路的那几家（FAMILIES 的 variantLabel）；这些家的线路名后面带线路标签，和模型设置页一样能分出是哪一条。 */
const VARIANT_LABELLED = new Set(FAMILIES.filter(family => family.variantLabel !== undefined).map(family => family.id))

/**
 * 一个提供方在用量页写的名字，和模型设置页同一个来源（lib/provider-catalog.js 的 routeMeta，再看 DSH 提供商目录这一行的显示名称）：
 * 表里的产品名；按站点、计费方式分线路的那几家带上线路标签（MiniMax · 国内）；自定义的写它的显示名称；都查不到时是 null，页面原样写 ID。
 * @param {string} route Provider ID。
 * @param {{ registered?: { id: string, name?: string }[], directory?: object[]}} [source] `llm.listProviders` 和 `llm.listConfigurableProviders` 的结果。
 * @returns {string | null} 名字；查不到时 null。
 */
export function providerNameOf(route, { registered = [], directory = [] } = {}) {
  const entry = directory.find(item => item.provider === route) ?? registered.find(item => item.id === route)
  const meta = routeMeta(route, entry === undefined ? {} : { displayName: entry.displayName, defaultBaseURL: entry.defaultBaseURL })
  if (meta.known === false && meta.name === route) return null
  return meta.tag !== undefined && VARIANT_LABELLED.has(meta.familyId) ? `${meta.name} · ${meta.tag}` : meta.name
}

/** 概览里出现过的提供方的名字，只写查得到的。@param {Iterable<string>} routes Provider ID。@param {object} [source] 同 providerNameOf。@returns {Record<string, string>} Provider ID → 名字。 */
export function providerNamesOf(routes, source = {}) {
  return Object.fromEntries([...new Set(routes)].flatMap(route => {
    if (typeof route !== 'string' || !route.trim()) return []
    try {
      const name = providerNameOf(route, source)
      return name === null ? [] : [[route, name]]
    } catch {
      // 单条目录数据损坏时仍展示其他提供商名称。
      return []
    }
  }))
}


/** 一次缓存未命中的原因（代码）。 */
const missWhy = r => r.reason === 'first' ? 'first-request' : r.gap !== null && r.gap > 3600e3 ? 'gap-over-1h' : r.reason === 'resume' ? 'resume' : r.reason === 'system' ? 'system-changed' : r.reason === 'header' ? 'tools-changed' : 'other'
const ttftOf = rows => rows.filter(r => r.ttft > 0).map(r => r.ttft / 1000)
function counts(values, key) {
  const result = Object.create(null)
  for (const item of values) { const k = key(item); if (k != null) result[k] = (result[k] ?? 0) + 1 }
  return result
}
function assignGroups(digests, config) {
  const groups = config.groups.map(g => ({ ...g, re: new RegExp(g.preset) }))
  return new Map(digests.map(d => [d.session.s, groups.find(g => g.re.test(d.session.preset ?? ''))?.id ?? 'other']))
}
function turnsOf(rows) {
  const turns = new Map()
  for (const r of rows) {
    if (r.turn == null) continue // 压缩不属于某一轮
    const key = `${r.s}/${r.turn}`
    if (!turns.has(key)) turns.set(key, { charges: [], priced: true, steps: 0, ttft: [], prompt: [], tps: [], day: r.day })
    const v = turns.get(key)
    v.charges.push(r)
    if (r.cur == null) v.priced = false
    if (r.kind === 'main') {
      v.steps++; v.prompt.push(r.prompt)
      if (r.ttft > 0) v.ttft.push(r.ttft / 1000)
      if (r.dec > 200 && r.out > 20) v.tps.push(r.out / (r.dec / 1000))
    }
  }
  return [...turns.values()].map(({ charges, ...turn }) => ({ ...turn, money: sampleMoney(charges) }))
}
function addParts(target, r) {
  if (!r.comp) return
  const total = sum(Object.values(r.comp), x => x)
  if (total) for (const key in target) target[key] += r.comp[key] / total * r.prompt
}

/** 余额对账使用全部保留摘要。@param {object[]} digests 摘要。@param {object} config 价目。@param {object} options providers 与 since、now（毫秒）。@returns {{money:Record<string, number>,n:number}} 费用（各币种自己的数）和请求行数。 */
export function buildCost(digests, config, { providers, since, now = Date.now(), capabilities }) {
  const rows = digests.flatMap(d => d.rows).filter(r => r.t >= since && r.t <= now && providers.includes(r.p))
  const priced = priceRows(rows, config, capabilities).rows
  return { money: moneyOf(priced, r => r.c), n: priced.length }
}

/**
 * 生成概览；分组按配置顺序首次命中。已删除会话仍参与累计和窗口统计。
 * @param {object[]} digests 会话摘要。
 * @param {object} config 已校验配置。
 * @param {{now?:number,group?:string,rmb?:{rate:number,date:string,day:string}|null}} [options] 固定观察时间与范围；`rmb` 是可用的汇率记录，带了才另算按人民币的统计（feat#338 补充）。
 * @returns {object} 样稿字段、分组可用性、缺价模型与异常标记；`holidayTableLastYear` 是内置假日表覆盖到的末年；
 * `afterTools` 是近 N 天里工具比上一次主请求多了的主请求的缓存命中（`{ n, p50 }`，门槛同 `gaps`）；
 * `apiCost` 是近 N 天等价 API 费用的按提供商分组（`equivalentApiCost` 的结果）；无界面文字。
 */
export function buildOverview(digests, config, { now = Date.now(), group = 'all', capabilities, rmb = null } = {}) {
  const groupOf = assignGroups(digests, config)
  const groupsAvailable = ['all', ...config.groups.map(g => g.id), 'other'].map(id => ({ id, sessions: id === 'all' ? digests.length : digests.filter(d => groupOf.get(d.session.s) === id).length }))
  const selected = digests.filter(d => group === 'all' || groupOf.get(d.session.s) === group)
  const at = calendar(config.timeZone), clock = at(now), today = clock.day
  const workspace = workspaceNames(digests)
  const sessions = selected.map(d => ({ ...d.session, ws: workspace(d.session), deleted: d.deleted, ...(d.addedUnknown ? { addedUnknown: true } : {}) })), sMap = new Map(sessions.map(s => [s.s, s]))
  const observed = key => selected.flatMap(d => d[key].filter(row => row.t <= now))
  const priced = priceRows(observed('rows'), config, capabilities)
  const rows = priced.rows.map(r => ({ ...r, ...at(r.t) })).sort((a, b) => a.t - b.t || a.s.localeCompare(b.s))
  const timed = key => observed(key).map(r => ({ ...r, ...at(r.t) }))
  const toolsTimed = timed('tools'), retryLog = timed('retryLog').sort((a, b) => a.t - b.t), turnEnds = timed('turnEnds')
  const days = new Map(), rowsByDay = new Map(), rowsByMonth = new Map(), retryByMonth = new Map()
  for (const r of rows) {
    if (!days.has(r.day)) days.set(r.day, newDay())
    const d = days.get(r.day); d.tokens += tok(r); addCharge(d, r)
    if (r.kind === 'main') {
      d.n++; d.rd += r.rd; d.p += r.prompt; d.prompt.push(r.prompt)
      if (r.ttft > 0) d.ttft.push(r.ttft / 1000)
      if (r.dec > 200 && r.out > 20) d.tps.push(r.out / (r.dec / 1000))
    }
    let dayRows = rowsByDay.get(r.day); if (dayRows === undefined) { dayRows = []; rowsByDay.set(r.day, dayRows) }
    dayRows.push(r)
    let monthRows = rowsByMonth.get(r.month); if (monthRows === undefined) { monthRows = []; rowsByMonth.set(r.month, monthRows) }
    monthRows.push(r)
  }
  for (const r of retryLog) {
    if (!days.has(r.day)) days.set(r.day, newDay())
    days.get(r.day).retries++
    let monthRetries = retryByMonth.get(r.month); if (monthRetries === undefined) { monthRetries = []; retryByMonth.set(r.month, monthRetries) }
    monthRetries.push(r)
  }
  const active = [...days.keys()].filter(day => days.get(day).tokens > 0).sort()
  const peakDay = active.reduce((best, day) => best === null || days.get(day).tokens > days.get(best).tokens ? day : best, null)
  const busy = new Map()
  for (const r of rows) {
    const key = r.wd * 24 + r.hour
    if (!busy.has(key)) busy.set(key, { wd: r.wd, hour: r.hour, tokens: 0, money: {}, n: 0 })
    const slot = busy.get(key)
    slot.tokens += tok(r)
    if (r.kind === 'main') slot.n++
    moneyAdd(slot.money, r.cur, r.c)
  }
  const byHour = [...busy.values()]
  const busiest = byHour.reduce((best, slot) => slot.tokens > (best?.tokens ?? 0) ? slot : best, null)
  let first = rows[0]?.day ?? null
  for (const events of [toolsTimed, retryLog, turnEnds]) for (const { day } of events) {
    if (first === null || day < first) first = day
  }
  const life = {
    ...summary(rows, toolsTimed, retryLog, turnEnds), byHour,
    hasRecords: first !== null, first, activeDays: active.length, ...streaks(active, today), peakDay,
    medianActive: q(active.map(d => days.get(d).tokens), .5), peakTokens: peakDay ? days.get(peakDay).tokens : 0,
    busyWd: busiest?.wd ?? null, busyHour: busiest?.hour ?? null,
  }
  const ranges = rangeSummaries({ workspaceOf: r => sMap.get(r.s)?.ws ?? null, rows, tools: toolsTimed, retryLog, turnEnds, today, hourStart: usageHourStart(now, clock) })
  const year = Object.fromEntries([...rowsByDay.keys()].map(day => {
    const { tokens, money, pricedRequests, unpricedRequests, n } = days.get(day)
    return [day, { tokens, money, pricedRequests, unpricedRequests, n }]
  }))
  const history = hourlyHistory(at, now, rows, config.baselineDays, first)
  const models = shares(rows, r => r.m), workspaces = shares(rows, r => sMap.get(r.s)?.ws ?? null)
  const baseline = Array.from({ length: config.baselineDays }, (_, i) => shiftDay(today, -i - 1)).filter(d => first && d >= first)
  function hoursOf(day, value = tok) {
    const hours = Array(24).fill(0)
    for (const r of rowsByDay.get(day) ?? []) hours[r.hour] += value(r)
    for (let i = 1; i < 24; i++) hours[i] += hours[i - 1]
    return hours
  }
  const curves = baseline.map(d => hoursOf(d)), todayCurve = hoursOf(today).slice(0, clock.hour + 1)
  const TDay = days.get(today) ?? newDay()
  const rateBase = fn => baseline.map(d => days.get(d)?.n >= config.minRequestsPerDay ? fn(days.get(d)) : null).filter(v => v != null)
  const hasUsage = rowsByDay.has(today)
  const hasPrice = Object.keys(TDay.money).length > 0
  function vital(key, x, base, count = false) {
    const m = key === 'c' ? moneyQuantile(base, .5) : q(base, .5)
    const s = mad(base, m)
    // 计数保留实际的零，缺观测时不给偏离值，也不把该行计入正常。
    const observed = key === 'c' ? hasPrice : hasUsage || (key === 'retry' && TDay.retries > 0)
    if (!observed) return { key, x, m, s, n: base.length, observed: false, anomaly: false, z: null }
    const z = robustZ(x, base, m, s)
    return { key, x, m, s, z, n: base.length, anomaly: x != null && m != null && (z == null ? count && s === 0 && x > m : Math.abs(z) >= config.zThreshold) }
  }
  const dayRowsUpToHour = day => (rowsByDay.get(day) ?? []).filter(r => r.hour <= clock.hour)
  const cum = (day, fn) => sum(dayRowsUpToHour(day), fn)
  /** 监控的「估算费用」：各币种自己的今天和基线（`by`）。带了当天的汇率时另算一份人民币的放在外面（x、m、s、z、anomaly，同别的监控项）；
   * 没有时 x、m 是各币种的数，s 是 null，z 取各币种里绝对值最大的，任一币种反常就算反常。 */
  const costVital = () => {
    const cumMoney = day => sampleMoney(dayRowsUpToHour(day))
    // 有价的零保留币种键。没有计价记录的日期不能提供费用样本。
    const todayMoney = cumMoney(today)
    const baseMoney = baseline.map(cumMoney).filter(money => Object.keys(money).length > 0)
    const curs = [...new Set([todayMoney, ...baseMoney].flatMap(money => Object.keys(money)))].sort()
    const by = Object.fromEntries(curs.map(cur => {
      const samples = baseMoney.map(money => money[cur]).filter(Number.isFinite)
      const { key, ...own } = vital('c', todayMoney[cur] ?? null, samples, true)
      return [cur, own]
    }))
    if (rmb) {
      // 按折算后的日合计排序，保留决定中位数的一项（奇数）或两项（偶数）的币种来源。
      const samples = baseMoney.map(money => ({ value: cnySample(money, rmb.rate), converted: money.USD > 0 }))
        .sort((a, b) => a.value - b.value)
      const mid = (samples.length - 1) / 2
      const converted = {
        x: todayMoney.USD > 0,
        m: samples.length > 0 && (samples[Math.floor(mid)].converted || samples[Math.ceil(mid)].converted),
      }
      return { ...vital('c', cnySample(todayMoney, rmb.rate), samples.map(sample => sample.value), true), by, converted }
    }
    const pick = field => { const best = curs.filter(cur => by[cur][field] != null).sort((a, b) => Math.abs(by[b][field]) - Math.abs(by[a][field]))[0]; return best === undefined ? null : by[best][field] }
    const medians = curs.filter(cur => by[cur].m != null).map(cur => [cur, by[cur].m])
    const n = baseMoney.filter(money => !hasPrice || curs.some(cur => todayMoney[cur] != null && money[cur] != null)).length
    return { key: 'c', unit: 'CNY', observed: hasPrice, x: todayMoney, m: medians.length ? Object.fromEntries(medians) : null, s: null, z: pick('z'), n, anomaly: curs.some(cur => by[cur].anomaly), by }
  }
  /** 每轮费用的分位数：各币种只看有这个币种的轮；带了当天的汇率时另算一份人民币的（`cny`）。 */
  const costQuant = turns => ({
    by: Object.fromEntries([...new Set(turns.flatMap(t => Object.keys(t.money)))].sort().map(cur => [cur, pct(turns.filter(t => t.money[cur] != null).map(t => t.money[cur]), moneyQuantile)])),
    ...rmb ? { cny: pct(turns.map(t => cnySample(t.money, rmb.rate)), moneyQuantile) } : {},
  })
  const vitals = [
    vital('token', todayCurve[clock.hour], curves.map(c => c[clock.hour]), true),
    costVital(),
    vital('req', cum(today, r => Number(r.kind === 'main')), baseline.map(d => cum(d, r => Number(r.kind === 'main'))), true),
    vital('hit', TDay.p ? TDay.rd / TDay.p * 100 : null, rateBase(d => d.p ? d.rd / d.p * 100 : null)),
    vital('ttft', q(TDay.ttft, .5), rateBase(d => q(d.ttft, .5))),
    vital('tps', q(TDay.tps, .5), rateBase(d => q(d.tps, .5))),
    vital('ctx', q(TDay.prompt, .5), rateBase(d => q(d.prompt, .5))),
    vital('retry', TDay.retries, baseline.map(d => days.get(d)?.retries ?? 0), true),
  ]
  const last30 = Array.from({ length: config.recentDays }, (_, i) => shiftDay(today, i + 1 - config.recentDays))
  const ser = f => last30.map(d => days.get(d)?.n > 0 ? f(days.get(d)) : null)
  /** 监控柱子的估算费用：各币种一条，没有用量的日子是 0；不折算，页面按汇率自己折。 */
  const seriesMoney = () => Object.fromEntries([...new Set(last30.flatMap(d => Object.keys(days.get(d)?.money ?? {})))].sort().map(cur => [cur, last30.map(d => days.get(d)?.money[cur] ?? 0)]))
  const series = { token: last30.map(d => days.get(d)?.tokens ?? 0), c: seriesMoney(), req: last30.map(d => days.get(d)?.n ?? 0), hit: ser(d => d.p ? d.rd / d.p * 100 : null), ttft: ser(d => q(d.ttft, .5)), ttft90: ser(d => q(d.ttft, .9)), tps: ser(d => q(d.tps, .5)), ctx: ser(d => q(d.prompt, .5)), retry: last30.map(d => days.get(d)?.retries ?? 0) }
  const todayEnds = turnEnds.filter(e => e.day === today), todayRetry = retryLog.filter(e => e.day === today)
  const titleTokens = new Map(), sessionTokens = new Map()
  const todayRows = rowsByDay.get(today) ?? []
  for (const r of todayRows) {
    const title = sMap.get(r.s)?.title?.replace(/ \(\d+\)$/, '') ?? null
    titleTokens.set(title, (titleTokens.get(title) ?? 0) + tok(r)); sessionTokens.set(r.s, (sessionTokens.get(r.s) ?? 0) + tok(r))
  }
  const topTitle = [...titleTokens].sort((a, b) => b[1] - a[1])[0], todayTokens = sum([...sessionTokens.values()], x => x)
  const retriesWithReason = todayRetry.filter(x => (x.why ?? x.code) != null)
  // 速览的官方分项和总额必须来自这一次观察，展开时不能重新查询另一个截止时刻。
  const official = chargesOf(todayRows.filter(row => row.p === 'deepseek-official'))
  const todayInfo = { official, reqs: TDay.n, ttftN: TDay.ttft.length, errorTurns: todayEnds.filter(e => e.kind === 'error').length, abortedTurns: todayEnds.filter(e => e.kind === 'aborted').length, turns: todayEnds.length, why: counts(todayRetry, x => x.why ?? x.code), ttft90: q(TDay.ttft, .9), firstHm: retriesWithReason[0]?.hm ?? null, lastHm: retriesWithReason.at(-1)?.hm ?? null, top: [...sessionTokens].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id, tokens]) => ({ title: sMap.get(id)?.title ?? null, preset: sMap.get(id)?.preset ?? null, share: todayTokens ? tokens / todayTokens : 0, id })), topTitle: topTitle && todayTokens ? { title: topTitle[0], share: topTitle[1] / todayTokens } : null,
    // 今天用过、价格表里没有的模型：卡片的「估算费用」按它写「未计价」并在提示里列出；priceMissing 是整个范围的。
    priceMissing: unpricedModels(todayRows) }
  const within = x => x.day >= last30[0] && x.day <= today
  const win = rows.filter(within), winMain = win.filter(r => r.kind === 'main'), winRetry = retryLog.filter(within), winEnds = turnEnds.filter(within)
  const provs = [...new Set([...winMain.map(r => r.p), ...winRetry.map(r => r.p), ...winEnds.map(r => r.p)])].filter(Boolean)
  const groupByProv = list => {
    const map = new Map()
    for (const item of list) { let arr = map.get(item.p); if (arr === undefined) { arr = []; map.set(item.p, arr) }; arr.push(item) }
    return map
  }
  const reqByProv = groupByProv(winMain), rlByProv = groupByProv(winRetry), endsByProv = groupByProv(winEnds)
  const status = provs.map(p => {
    const req = reqByProv.get(p) ?? [], rl = rlByProv.get(p) ?? [], ends = endsByProv.get(p) ?? []
    const reqDay = new Map(), rlDay = new Map(), badDay = new Map()
    for (const r of req) reqDay.set(r.day, (reqDay.get(r.day) ?? 0) + 1)
    for (const r of rl) rlDay.set(r.day, (rlDay.get(r.day) ?? 0) + 1)
    for (const e of ends) if (e.kind === 'error') badDay.set(e.day, (badDay.get(e.day) ?? 0) + 1)
    return { p, req: req.length, fails: rl.length, ok: req.length + rl.length ? req.length / (req.length + rl.length) : null, codes: counts(rl, x => x.code), why: counts(rl, x => x.why), limitWhy: counts(rl.filter(x => x.code === 'RATE_LIMIT'), x => x.why), ticks: last30.map(d => ({ d, n: reqDay.get(d) ?? 0, f: rlDay.get(d) ?? 0, bad: badDay.get(d) ?? 0 })), errorTurns: ends.filter(e => e.kind === 'error').length, turnsAll: ends.length, ttft: q(ttftOf(req), .5), ttft90: q(ttftOf(req), .9), tps: q(tpsOf(req), .5), model: req[0]?.m ?? null }
  }).sort((a, b) => b.req - a.req)
  const winTools = toolsTimed.filter(within)
  const bySes = new Map()
  for (const s of sessionIds(win, winTools, winRetry, winEnds)) {
    bySes.set(s, { s, tokens: 0, ...chargesOf(), req: 0, rd: 0, p: 0, turns: new Set(), models: new Map(), comp: blankParts(), days: new Map() })
  }
  for (const r of win) {
    const v = bySes.get(r.s); v.tokens += tok(r); addCharge(v, r)
    if (r.turn != null) v.turns.add(r.turn)
    v.models.set(r.m, (v.models.get(r.m) ?? 0) + 1); v.days.set(r.day, (v.days.get(r.day) ?? 0) + tok(r))
    if (r.kind === 'main') { v.req++; v.rd += r.rd; v.p += r.prompt; addParts(v.comp, r) }
  }
  const sesTotal = sum([...bySes.values()], v => v.tokens)
  const topSes = [...bySes.values()].sort((a, b) => b.tokens - a.tokens).slice(0, 6).map(v => ({ title: sMap.get(v.s)?.title ?? null, id: v.s, ws: sMap.get(v.s)?.ws ?? '', preset: sMap.get(v.s)?.preset ?? null, deleted: !!sMap.get(v.s)?.deleted, model: [...v.models].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null, tokens: v.tokens, share: sesTotal ? v.tokens / sesTotal : 0, money: v.money, pricedRequests: v.pricedRequests, unpricedRequests: v.unpricedRequests, req: v.req, turns: v.turns.size, hit: v.p ? v.rd / v.p : null, comp: v.comp, spark: last30.map(d => v.days.get(d) ?? 0) }))
  const turns = turnsOf(win), quant = { ctx: pct(winMain.map(r => r.prompt)), out: pct(winMain.map(r => r.out)), ttft: pct(ttftOf(winMain)), tps: pct(tpsOf(winMain)), cost: costQuant(turns.filter(t => t.priced)), steps: pct(turns.filter(t => t.steps > 0).map(t => t.steps)) }
  const edges = [0, 60, 300, 1800, 3000, 3600, 5400, 10800, 43200, null]
  const gaps = edges.slice(0, -1).map((fromSeconds, i) => { const toSeconds = edges[i + 1]; const a = winMain.filter(r => r.gap != null && r.prompt > config.missPromptAbove && r.gap / 1000 >= fromSeconds && (toSeconds === null || r.gap / 1000 < toSeconds)).map(r => r.hit * 100); return { fromSeconds, toSeconds, n: a.length, p50: q(a, .5) } })
  const added = winMain.filter(r => r.prompt > config.missPromptAbove && r.added > 0).map(r => r.hit * 100)
  const afterTools = { n: added.length, p50: q(added, .5), ...(winMain.some(r => sMap.get(r.s)?.addedUnknown) ? { incomplete: true } : {}) }
  const tb = new Map()
  for (const t of winTools) {
    if (!tb.has(t.name)) tb.set(t.name, { name: t.name, calls: 0, err: 0, ms: [], tok: 0 })
    const v = tb.get(t.name); v.calls++; if (t.err) v.err++; v.ms.push(t.ms / 1000); v.tok += t.tok
  }
  const toolTab = [...tb.values()].map(v => ({ name: v.name, calls: v.calls, err: v.err, p50: q(v.ms, .5), p90: q(v.ms, .9), tok: v.tok })).sort((a, b) => b.tok - a.tok).slice(0, 8)
  const firstModel = new Map()
  for (const r of rows) if (r.m && !firstModel.has(r.m)) firstModel.set(r.m, r.day)
  const monthSessions = new Map()
  for (const list of [rows, toolsTimed, retryLog, turnEnds]) for (const { month, s } of list) {
    if (!monthSessions.has(month)) monthSessions.set(month, new Set())
    monthSessions.get(month).add(s)
  }
  const months = [...monthSessions.keys()].sort().reverse().map(m => {
    const rs = rowsByMonth.get(m) ?? [], ws = new Map(), ds = active.filter(d => d.startsWith(m))
    for (const r of rs) {
      const key = sMap.get(r.s)?.ws ?? null
      if (!ws.has(key)) ws.set(key, { n: key, req: 0, tokens: 0, ses: new Set() })
      const v = ws.get(key); if (r.kind === 'main') v.req++; v.tokens += tok(r); v.ses.add(r.s)
    }
    const pk = ds.reduce((a, d) => days.get(d).tokens > days.get(a).tokens ? d : a, ds[0] ?? null)
    return { m, tokens: sum(rs, tok), ...chargesOf(rs), req: rs.filter(r => r.kind === 'main').length, ses: monthSessions.get(m).size, days: ds.length, comp: rs.filter(r => r.kind === 'compaction').length, retries: (retryByMonth.get(m) ?? []).length, ws: [...ws.values()].map(v => ({ ...v, ses: v.ses.size })).sort((a, b) => b.tokens - a.tokens).slice(0, 4), wsN: ws.size, peak: pk, peakT: days.get(pk)?.tokens ?? 0, newModels: [...firstModel].filter(([, d]) => d.startsWith(m)).map(([n, d]) => ({ n, d })) }
  })
  const comparisonRows = rows.filter(r => r.day >= shiftDay(today, -13) && r.day <= today)
  const cmp = compareWeeks(comparisonRows, turnsOf(comparisonRows), today, rmb)
  const breakdown = usageBreakdown({ rows, tools: toolsTimed, sessions, retryLog, turnEnds, today, hour: clock.hour, config })
  const details = windowStats(win, winMain, winRetry, turns, bySes, groupOf, first, today, config, rmb)
  const apiCost = equivalentApiCost(win, { config, capabilities, explicitPrices: hasExplicitUsagePrices(config) })
  return { generated: now, nowH: clock.hour, nowHm: clock.hm, today, period: peakPeriod(now, config), life, ranges, year, timeZone: config.timeZone, ...history, baselineDays: config.baselineDays, models, workspaces, vitals, todayInfo, last30, series, status, topSes, quant, gaps, afterTools, toolTab, toolN: tb.size, months, sesN: bySes.size, modelN: models.length, provN: provs.length, ...details, apiCost, cmp, windowN: last30.length, since30: last30[0], groupsAvailable, priceMissing: priced.priceMissing, holidayTableLastYear: HOLIDAY_TABLE_LAST_YEAR, breakdown, rmb }
}

/** 所有范围和累计共用统计口径。主请求、压缩、重试尝试产生用量，另外三类事件也能证明会话在窗口内活动过。 */
function summary(rows, tools, retryLog, turnEnds) {
  return {
    tokens: sum(rows, tok), ...chargesOf(rows), priceMissing: unpricedModels(rows),
    input: sum(rows, r => r.input), rd: sum(rows, r => r.rd), wr: sum(rows, r => r.wr), out: sum(rows, r => r.out),
    req: rows.filter(r => r.kind === 'main').length,
    turns: new Set(rows.filter(r => r.turn != null).map(r => `${r.s}/${r.turn}`)).size,
    sessions: sessionIds(rows, tools, retryLog, turnEnds).size,
    tools: tools.length, comp: rows.filter(r => r.kind === 'compaction').length, retries: retryLog.length,
  }
}

/** 输入已按观察时刻截断。24 小时按实际经过的小时，其他范围按统计时区的日历日。 */
function rangeSummaries({ workspaceOf, rows, tools, retryLog, turnEnds, today, hourStart }) {
  const calendarDays = back => {
    const first = shiftDay(today, -back)
    return row => row.day >= first
  }
  const windows = {
    today: calendarDays(0),
    '24h': row => row.t >= hourStart - 23 * HOUR,
    '7d': calendarDays(6),
    30: calendarDays(29),
    365: calendarDays(364),
  }
  return Object.fromEntries(Object.entries(windows).map(([key, inside]) => {
    const rs = rows.filter(inside)
    return [key, {
      ...summary(rs, tools.filter(inside), retryLog.filter(inside), turnEnds.filter(inside)),
      models: shares(rs, r => r.m), workspaces: shares(rs, workspaceOf),
    }]
  }))
}

function windowStats(rows, main, retries, turns, bySes, groupOf, first, today, config, rmb) {
  // 这一块的金额都是各币种自己的数（feat#338 补充）；带了当天的汇率（rmb）时，会话集中度另算一份人民币的。
  const T = { n: rows.length, main: main.length, input: sum(rows, r => r.input), rd: sum(rows, r => r.rd), wr: sum(rows, r => r.wr), out: sum(rows, r => r.out), money: moneyOf(rows, r => r.c), savedMoney: moneyOf(rows.filter(r => r.saved), r => r.saved), compN: rows.filter(r => r.kind === 'compaction').length, attempts: rows.filter(r => r.kind === 'attempt').length, turns: turns.length, sessions: bySes.size }
  T.hit = mainHit(main)
  const misses = main.filter(r => r.prompt > config.missPromptAbove && r.hit < config.missHitBelow), missBy = new Map()
  for (const r of misses) {
    const why = missWhy(r)
    if (!missBy.has(why)) missBy.set(why, { why, n: 0, money: {}, rows: [] })
    const v = missBy.get(why); v.n++; moneyAdd(v.money, r.cur, r.missX); v.rows.push(r)
  }
  const wakes = main.filter(r => groupOf.get(r.s) === config.wakeGroup && r.gap !== null && r.gap > 3600e3 && r.prompt > config.missPromptAbove)
  const wakeMisses = wakes.filter(r => r.hit < config.missHitBelow)
  const wakeInfo = { n: wakes.length, hit0: wakeMisses.length, extraMoney: moneyOf(wakeMisses, r => r.missX), avgMoney: moneyAvg(wakes, rmb) }
  const warm = main.filter(r => groupOf.get(r.s) === config.wakeGroup && r.gap !== null && r.gap > 600e3 && r.gap < 3000e3 && r.hit > .9)
  const warmInfo = { n: warm.length, avgMoney: moneyAvg(warm, rmb) }
  const compT = blankParts(); for (const r of main) addParts(compT, r)
  const stall = main.filter(r => r.retries > 0 && r.ttft > 0)
  const stallInfo = { n: stall.length, hours: sum(stall, r => r.ttft) / 3600e3, by: [...new Set(stall.map(r => groupOf.get(r.s)))].map(k => { const rs = stall.filter(r => groupOf.get(r.s) === k); return { k, n: rs.length, ms: sum(rs, r => r.ttft) } }) }
  const slow = main.filter(r => r.ttft > 30000), noRetry = main.filter(r => !r.retries && r.ttft > 0)
  const rel = { retries: retries.length, codes: counts(retries, r => r.code), stepsWithRetry: stall.length, retryTtftP50: q(ttftOf(stall), .5), noRetryP50: q(ttftOf(noRetry), .5), noRetryP99: q(ttftOf(noRetry), .99), slow: slow.length, slowMax: slow.length ? Math.max(...ttftOf(slow)) : null, compStarted: null }
  // 原因从大到小：有汇率按人民币，没有汇率按各币种里占那个币种额外费用合计最大的比例（分币种的数没法直接比）。
  const missXMoney = moneyOf(misses, r => r.missX)
  const rank = money => moneyRank(money, rmb ? { rate: rmb.rate } : { totals: missXMoney })
  const missRows = [...missBy.values()].map(({ rows: own, ...item }) => item).sort((a, b) => rank(b.money) - rank(a.money) || b.n - a.n)
  const sessionCosts = [...bySes.values()].filter(v => v.pricedRequests > 0)
  const giniOf = values => values.length ? gini(values) : null
  const giniBy = Object.fromEntries([...new Set(sessionCosts.flatMap(v => Object.keys(v.money)))].sort().map(cur => [cur, giniOf(sessionCosts.map(v => v.money[cur]).filter(value => value != null))]))
  return { T, missBy: missRows, missN: misses.length, missXMoney, wakeInfo, warmInfo, compT, gini: { by: giniBy, ...rmb ? { cny: giniOf(sessionCosts.map(v => moneyToCny(v.money, rmb.rate))) } : {} }, stallInfo, rel }
}

/**
 * 本周（最近 7 天）对比上周：每项 a、b 是两周的中位数，p 是 Mann-Whitney 的 p 值。费用和每轮费用各币种自己比（`by`）；
 * 带了当天的汇率时每轮费用另算一份人民币的放在外面（a、b、p、n1、n2），没有汇率时是 null。
 */
function compareWeeks(rows, turns, today, rmb) {
  const b0 = shiftDay(today, -6), a0 = shiftDay(today, -13)
  const pa = turns.filter(t => t.day >= a0 && t.day < b0), pb = turns.filter(t => t.day >= b0)
  const ra = rows.filter(r => r.day >= a0 && r.day < b0), rb = rows.filter(r => r.day >= b0)
  const hit = rs => { const ratio = mainHit(rs.filter(r => r.kind === 'main')); return ratio == null ? null : 100 * ratio }
  const metric = (label, unit, fn, d) => {
    const a = pa.map(t => q(fn(t), .5)).filter(x => x != null), b = pb.map(t => q(fn(t), .5)).filter(x => x != null)
    const median = label === 'turn-cost' ? moneyQuantile : q
    return { label, unit, a: median(a, .5), b: median(b, .5), p: mannWhitney(a, b)?.p ?? null, n1: a.length, n2: b.length, d }
  }
  const by = Object.fromEntries([...new Set(turns.filter(t => t.priced).flatMap(t => Object.keys(t.money)))].sort().map(cur => {
    const { label, unit, d, ...own } = metric('turn-cost', 'CNY', t => t.priced && t.money[cur] != null ? [t.money[cur]] : [], 3)
    return [cur, own]
  }))
  const cny = rmb ? metric('turn-cost', 'CNY', t => t.priced ? [cnySample(t.money, rmb.rate)] : [], 3) : null
  return [
    { label: 'cost', unit: 'money', a: moneyOf(ra, r => r.c), b: moneyOf(rb, r => r.c), d: 2 },
    { label: 'requests', unit: 'count', a: ra.filter(r => r.kind === 'main').length, b: rb.filter(r => r.kind === 'main').length, d: 0 },
    { label: 'hit', unit: 'percent', a: hit(ra), b: hit(rb), d: 1 },
    { label: 'turn-cost', unit: 'CNY', a: cny?.a ?? null, b: cny?.b ?? null, p: cny?.p ?? null, n1: cny?.n1 ?? 0, n2: cny?.n2 ?? 0, d: 3, by },
    metric('context', 'tokens', t => t.prompt, 0), metric('ttft', 'seconds', t => t.ttft, 2), metric('tps', 'tokens-per-second', t => t.tps, 0),
  ]
}
