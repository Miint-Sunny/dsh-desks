/**
 * 闲时压缩的判断。纯函数，不碰定时器和官方服务，结果都带原因，页面和日志用同一个词。
 * 本模块不 import 任何 @deepseek-ai 包，`node --test` 直接可跑。
 */

const declined = reason => ({ arm: false, reason })
const skipped = reason => ({ go: false, reason })
/**
 * 一轮结束时要不要开定时器。
 * @param {{allowed: boolean, root: boolean, status: string, turnKind: string|null, idle: number|null, used: number|null}} input 会话的当前状态和设置。
 * @returns {{arm: boolean, reason: string}} 原因是 excluded、subagent、off、running、turn-failed、below 或 armed。
 */
export function armDecision({ allowed, root, status, turnKind, idle, used }) {
  if (!allowed) return declined('excluded')
  if (!root) return declined('subagent')
  if (idle === null) return declined('off')
  if (status !== 'idle') return declined('running')
  if (turnKind !== 'completed') return declined('turn-failed')
  if (used === null || used < idle) return declined('below')
  return { arm: true, reason: 'armed' }
}

/**
 * 定时器到点时要不要压。排队的情况带 wait，由调用方稍后再判断。
 * @param {object} input status、inbox（待处理消息数）、activity（session-activity 的结果）、now、dueAt、lateMs、cooldownUntil、busy、idle、used、compactable、minCompactable。
 * @returns {{go: boolean, reason: string, wait?: boolean}} 原因是 running、inbox、activity、slept、cooldown、queue、below、small 或 go。
 */
export function fireDecision({ status, inbox, activity, now, dueAt, lateMs, cooldownUntil, busy, idle, used, compactable, minCompactable }) {
  if (status !== 'idle') return skipped('running')
  if (inbox > 0) return skipped('inbox')
  if (activity.some(item => item.kind !== 'schedule')) return skipped('activity')
  if (now > dueAt + lateMs) return skipped('slept')
  if (cooldownUntil > now) return skipped('cooldown')
  if (busy) return { go: false, reason: 'queue', wait: true }
  if (used === null || used < idle) return skipped('below')
  if (compactable < minCompactable) return skipped('small')
  return { go: true, reason: 'go' }
}

/**
 * App 重启后怎么接着算。定时器不存盘，按日志里上一轮结束的时间推。
 * @param {{endedAt: number, now: number, idleMinutes: number, lateMs: number}} input 上一轮结束时间、当前时间、空闲时长和迟到容忍。
 * @returns {{action: 'wait'|'fire'|'stale', dueAt?: number}} 没到点等，刚过点照常判断，过久不压。
 */
export function resumeDecision({ endedAt, now, idleMinutes, lateMs }) {
  const dueAt = endedAt + idleMinutes * 60_000
  if (now < dueAt) return { action: 'wait', dueAt }
  if (now <= dueAt + lateMs) return { action: 'fire', dueAt }
  return { action: 'stale' }
}

/** 官方给摘要请求留的误差：剩余空间的四分之一，最多这么多（dsh-compaction-basic 的 output-cap）。 */
const SUMMARY_MARGIN_TOKENS = 32_768

/**
 * 官方没有另外配置时的压缩策略。会话没有加载、读不到实际配置时按它估算。
 * @param {string} version DSH 的版本号。
 * @returns {{thresholdRatio: number, headroomTokens: number, maxTokens?: number, minSummaryTokens?: number, quoteRatio?: number, quoteTokens?: number}} officialSpace 和 officialQuote 的 policy。
 */
export const defaultPolicy = version => (/^0\.[0-3]\./.test(version)
  ? { thresholdRatio: 0.8, headroomTokens: 65_536 }
  : { thresholdRatio: 0.9, headroomTokens: 32_768, maxTokens: 65_536, minSummaryTokens: 16_384, quoteRatio: 0.16, quoteTokens: 32_768 })

/**
 * 压缩以后随摘要一起留下的最近对话最多有多少 token（DSH 0.4 起，resolveQuoteTokens）；0.3 不留，另存末尾的几条消息时也不留。
 * @param {{window: number|null, policy: {quoteRatio?: number, quoteTokens?: number, retainTail?: boolean}}} input 窗口和官方解析过的配置。
 * @returns {number} 上限；没有时 0。
 */
export const officialQuote = ({ window, policy: { quoteRatio, quoteTokens, retainTail } }) =>
  quoteTokens === undefined || retainTail === true || !Number.isFinite(window) ? 0 : Math.min(quoteTokens, Math.floor(window * quoteRatio))

/**
 * 官方自动压缩的线和线上方的空间，公式和 dsh-compaction-basic 的 resolveCompactSpec 相同，两种版本都算得出：
 * - DSH 0.3 先扣掉整份输出上限，再扣余量；
 * - DSH 0.4 不扣输出上限（空间不够时请求自己调低上限），线上方的空间都是余量；留给摘要的输出太少时官方不自动压缩。
 * 官方解析过的配置里只有 0.4 有 minSummaryTokens，据此区分。
 * @param {{window: number|null, output: number|null, applies?: boolean, policy: {thresholdRatio: number, headroomTokens: number, maxTokens?: number, minSummaryTokens?: number, summarizationProvider?: string}}} input
 *   窗口、输出上限、官方是否按这份配置自动压缩当前模型（关掉自动压缩或模型另有策略时 false）、官方解析过的配置。
 * @returns {{line: number|null, reserve: number|null, headroom: number|null}} 压缩线、输出预留和余量，单位是 token；算不出或不自动压缩时 line 是 null，不预留输出时 reserve 是 0。
 */
export function officialSpace({ window, output, applies = true, policy }) {
  const { thresholdRatio, headroomTokens, maxTokens, minSummaryTokens, summarizationProvider } = policy
  if (minSummaryTokens === undefined) {
    const known = applies && Number.isFinite(window) && Number.isFinite(output)
    const line = known ? Math.max(0, Math.floor(Math.min(window * thresholdRatio, window - output - headroomTokens))) : null
    return { line, reserve: output ?? null, headroom: headroomTokens }
  }
  const none = { line: null, reserve: 0, headroom: null }
  if (!applies || !Number.isFinite(window) || window <= headroomTokens) return none
  const line = Math.floor(Math.min(window * thresholdRatio, window - headroomTokens))
  const room = window - line
  // 另指定了摘要模型时，摘要的输出由那个模型的窗口决定，官方不在这里检查。
  const summary = Math.min(maxTokens, Math.floor(room - Math.min(SUMMARY_MARGIN_TOKENS, room / 4)))
  return summary < minSummaryTokens && !summarizationProvider ? none : { line, reserve: 0, headroom: room }
}

/**
 * 判断压缩失败是不是限流。限流要全局冷却，其它失败只影响这个会话。
 * @param {unknown} error 官方 compactNow 抛出的错误或 compaction/end 带的错误。
 * @returns {'rate'|'other'} 分类。
 */
export function classifyFailure(error) {
  // compactNow 把模型错误放在 cause，模型返回的状态码在 failure 中。
  const seen = new Set()
  for (let item = error; item && seen.size < 8 && !seen.has(item); item = item.cause) {
    seen.add(item)
    for (const detail of [item, item.failure]) {
      if (detail?.status === 429 || detail?.code === 'RATE_LIMIT') return 'rate'
      if (/\b429\b|overload|capacity|rate.?limit|too many requests/i.test(detail?.message ?? '')) return 'rate'
    }
  }
  return 'other'
}
