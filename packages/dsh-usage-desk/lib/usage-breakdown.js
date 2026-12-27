/** 用量标签页的完整明细；窗口过滤与基线均使用统计时区，不保存额外日志。 */
import { calendar } from './usage-config.js'
import { shiftDay, usageBaselineWindow, usageDeviation, usageQuantiles } from './usage-stats.js'
import { finishSteps, STEP_ROWS } from './pacing.js'
import { moneyAdd } from './usage-money.js'
const sum = (a, f) => a.reduce((n, x) => n + f(x), 0)
const tokens = r => r.input + r.rd + r.wr + r.out
function distribution(values) {
  const [p50, p90, p99] = usageQuantiles(values, [.5, .9, .99])
  return { n: values.length, p50, p90, p99 }
}
function grouped(values, key) {
  const map = new Map()
  for (const value of values) { const id = key(value); if (!map.has(id)) map.set(id, []); map.get(id).push(value) }
  return map
}
function requestSummary(rows, retryLog, ends) {
  const ttft = [], tps = [], context = [], output = [], money = {}, codes = Object.create(null)
  let pricedRequests = 0, attempts = 0, compactions = 0, total = 0, prompt = 0, cached = 0
  for (const r of rows) {
    total += tokens(r)
    moneyAdd(money, r.cur, r.c)
    if (r.cur != null) pricedRequests++
    if (r.kind === 'attempt') attempts++
    if (r.kind === 'compaction') compactions++
    if (r.kind !== 'main') continue
    prompt += r.prompt
    cached += r.rd
    if (r.ttft > 0) ttft.push(r.ttft / 1000)
    if (r.dec > 200 && r.out > 20) tps.push(r.out / (r.dec / 1000))
    context.push(r.prompt)
    output.push(r.out)
  }
  for (const r of retryLog) { const key = r.why ?? r.code; if (key) codes[key] = (codes[key] ?? 0) + 1 }
  return { req: context.length, pricedRequests, unpricedRequests: rows.length - pricedRequests, attempts, compactions, tokens: total, money, hit: prompt ? cached / prompt : null, ttft: distribution(ttft), tps: distribution(tps), context: distribution(context), output: distribution(output), retries: retryLog.length, errors: ends.filter(e => e.kind === 'error').length, aborted: ends.filter(e => e.kind === 'aborted').length, reasons: codes }
}

/** 生成四个维度，包含完整条目和样本量。@param {object} input 已按范围选择、计价并添加日历字段的请求及摘要。@returns {object} 会话、模型、工具、提供方明细；每行的 `money` 是费用，各币种自己的数。 */
export const usageBreakdown = input => finishSteps(breakdownSteps(input))

/** usageBreakdown 的分步写法，见 pacing.js。 */
export function* breakdownSteps({ rows, tools, sessions, retryLog, turnEnds, today, hour, config, activeDays }) {
  if (!activeDays) {
    const main = grouped(rows.filter(r => r.kind === 'main'), r => r.day)
    activeDays = usageBaselineWindow(today, config, day => main.get(day)?.length).active
  }
  const since = shiftDay(today, 1 - config.recentDays), inside = r => r.day >= since && r.day <= today
  // 明细只用到近期窗口和基线日期。更早的记录仅决定同分条目的先后。
  const counted = new Set([...activeDays, today]), used = r => inside(r) || counted.has(r.day)
  function baseline(items, value) {
    const daily = new Map()
    for (const r of items) if (r.hour <= hour && counted.has(r.day)) daily.set(r.day, (daily.get(r.day) ?? 0) + value(r))
    // 当前范围用过 DSH 但未使用该项时，历史用量为零。今日无观测仍保留空值。
    const history = activeDays.map(day => daily.get(day) ?? 0)
    const todayTokens = daily.get(today) ?? null
    const { m, n, z, anomaly } = usageDeviation('token', todayTokens, history, config)
    return { todayTokens, median: m, baselineN: n, z, anomaly }
  }
  const at = calendar(config.timeZone), sessionMap = new Map(sessions.map(s => [s.s, s]))
  const recentRetriesAll = retryLog.filter(inside), recentEndsAll = turnEnds.filter(inside)
  const timedTools = tools.length > 0 && tools[0].day !== undefined ? tools : tools.map(t => ({ ...t, ...at(t.t) }))
  const toolSessions = new Set(timedTools.filter(inside).map(t => t.s))
  /** 按首次出现的先后分组，只留下明细用得到的记录。 */
  function* usedGroups(list, key) {
    const groups = new Map()
    for (const [i, row] of list.entries()) {
      const name = key(row)
      let group = groups.get(name)
      if (group === undefined) groups.set(name, group = [])
      if (used(row)) group.push(row)
      if (i % STEP_ROWS === STEP_ROWS - 1) yield
    }
    return groups
  }
  function* requests(key, withRetry, extraSessions) {
    const groups = yield* usedGroups(rows, key)
    const retriesByKey = withRetry ? grouped(recentRetriesAll, key) : null
    const endsByKey = withRetry ? grouped(recentEndsAll, key) : null
    if (withRetry) {
      // 同分项按完整日志中首次出现的先后排列，统计仍只读窗口内的桶。
      for (const log of [retryLog, turnEnds]) {
        for (const row of log) {
          const name = key(row)
          if (!groups.has(name) && (retriesByKey.has(name) || endsByKey.has(name))) groups.set(name, [])
        }
      }
    }
    if (extraSessions) for (const id of extraSessions) if (!groups.has(id)) groups.set(id, [])
    const result = []
    for (const [name, all] of groups) {
      const recent = all.filter(inside), retries = withRetry ? (retriesByKey.get(name) ?? []) : [], ends = withRetry ? (endsByKey.get(name) ?? []) : []
      if (!recent.length && !retries.length && !ends.length && !extraSessions?.has(name)) continue
      result.push({ name, ...requestSummary(recent, retries, ends), ...(!withRetry ? { retries: null, errors: null, aborted: null, reasons: null } : {}), ...baseline(all, tokens), providers: [...new Set(recent.map(r => r.p))].filter(Boolean) })
      yield
    }
    return result
  }
  const sessionRows = (yield* requests(r => r.s, true, toolSessions)).map(r => {
    const s = sessionMap.get(r.name)
    return { ...r, id: r.name, name: s?.deleted ? null : s?.title ?? null, ws: s?.ws ?? '', preset: s?.preset ?? null, deleted: !!s?.deleted }
  })
  const toolGroups = yield* usedGroups(timedTools, t => t.name)
  const toolRows = [...toolGroups].flatMap(([name, all]) => {
    const recent = all.filter(inside)
    if (!recent.length) return []
    const errors = recent.filter(t => t.err).length
    return [{ name, calls: recent.length, errors, errorRate: errors / recent.length, tokens: sum(recent, t => t.tok), duration: distribution(recent.map(t => t.ms / 1000)), result: distribution(recent.map(t => t.tok)), ...baseline(all, t => t.tok) }]
  })
  yield
  return applyAnomalyMinShare({ sessions: sessionRows, models: yield* requests(r => r.m, false), tools: toolRows, providers: yield* requests(r => r.p, true) }, config.anomalyMinShare)
}


/**
 * 按各维度今日量占比筛掉小额异常，保留全部条目与统计值，并将剩余异常排在前面。
 * @param {object} dimensions 已算出 todayTokens 和 anomaly 的四维明细。
 * @param {number} minShare 同维度今日总量中的最小占比；0 不限制占比。
 * @returns {object} 不修改输入的明细副本。
 */
export function applyAnomalyMinShare(dimensions, minShare) {
  return Object.fromEntries(Object.entries(dimensions).map(([dimension, rows]) => {
    const total = sum(rows, row => row.todayTokens ?? 0)
    const filtered = rows.map(row => ({ ...row, anomaly: row.anomaly && (total > 0 ? row.todayTokens / total : 0) >= minShare }))
    // 异常的排前面，其余按 token（金额各是各币种的数，没法直接比大小）。
    filtered.sort((a, b) => Number(b.anomaly) - Number(a.anomaly) || b.tokens - a.tokens)
    return [dimension, filtered]
  }))
}
