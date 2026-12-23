/**
 * 用量主页的纯计算：数字格式、监控排序和结论、热力图的网格和分级、额度窗口、余额块。
 * 不碰 React 和 DOM，测试直接 import。文字一律不在这里拼，由 usage.js 经字典取。
 */
import { moneySample, moneySum, moneyToCny } from '../../lib/usage-money.js'

const USAGE_Z_FORMAT = new Intl.NumberFormat('en-US', { signDisplay: 'always', minimumFractionDigits: 1, maximumFractionDigits: 1 })

/** 上下文构成的各部分在接口里的键。 */
export const USAGE_COMP_KEYS = ['tools', 'res', 'reas', 'msg', 'inject', 'sys', 'comp']

/**
 * token 数的缩写。
 * @param {number | null | undefined} value token 数。
 * @returns {string} 例如 55.68M、1.3k；没有值时是破折号。
 */
export function usageTokens(value) {
  if (value == null) return '—'
  if (value >= 1e6) return `${(value / 1e6).toFixed(2)}M`
  if (value >= 1e3) return `${(value / 1e3).toFixed(value >= 1e5 ? 0 : 1)}k`
  return String(Math.round(value))
}

/**
 * 人民币金额，带千分位。
 * @param {number | null | undefined} value 金额。
 * @param {number} [digits] 小数位，默认 2。
 * @returns {string} 例如 ¥15.16、¥2,123.43；没有值时是破折号。
 */
export function usageMoney(value, digits = 2) {
  return usageApiMoney(value, 'CNY', digits)
}

/**
 * 等价的 API 费用表里的一个金额：写它自己币种的符号（美元 $、人民币 ¥），带千分位。
 * 不到 0.01 的写四位小数（免得一串 0.00），不到 0.0001 的写「< $0.0001」。
 * @param {number | null | undefined} value 金额。
 * @param {'USD' | 'CNY'} cur 币种。
 * @param {number} [digits] 固定的小数位；不写时按上面说的定。
 * @returns {string} 例如 $189.47、¥2,179.01、$0.0032；没有值时是破折号。
 */
export function usageApiMoney(value, cur, digits) {
  // 小时和汇总的求和顺序可能不同。显示前统一消除浮点尾差，累计和占比仍用原值。
  const amount = moneySample(value)
  if (amount == null) return '—'
  const sign = cur === 'USD' ? '$' : cur === 'CNY' ? '¥' : `${cur} `
  const fixed = places => sign + amount.toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places })
  if (digits !== undefined && !(amount > 0 && amount < 10 ** -digits)) return fixed(digits)
  if (!(amount > 0)) return fixed(2)
  if (amount < 0.0001) return `< ${sign}0.0001`
  return fixed(amount < 0.01 ? 4 : 2)
}

/** 分币种的金额里先写美元、再写人民币，其余按字母序。 */
const USAGE_MONEY_ORDER = ['USD', 'CNY']

/**
 * 币种的先后：美元在前、人民币在后，其余按字母序。页面上凡是分币种并排写的（金额、监控的柱子、z、集中度）都用这个顺序。
 * @param {string} a 币种。
 * @param {string} b 币种。
 * @returns {number} 排序用的数。
 */
export const usageMoneyCompare = (a, b) => USAGE_MONEY_ORDER.indexOf(a) - USAGE_MONEY_ORDER.indexOf(b) || a.localeCompare(b)

/**
 * 分币种的几个金额写成一行，用「 · 」隔开；合计为零时保留明确的币种。
 * @param {Record<string, number> | null | undefined} money 币种 → 金额。
 * @param {number} [digits] 固定的小数位（不写时每一位按 usageApiMoney 自己定）。
 * @returns {string} 例如 $302.88 · ¥3.27。
 */
export function usageMoneyList(money, digits) {
  const entries = Object.entries(money ?? {})
    .filter(([, amount]) => amount > 0)
    .sort(([a], [b]) => USAGE_MONEY_ORDER.indexOf(a) - USAGE_MONEY_ORDER.indexOf(b) || a.localeCompare(b))
    .map(([cur, amount]) => usageApiMoney(amount, cur, digits))
  return entries.length > 0 ? entries.join(' · ') : usageApiMoney(0, money?.CNY == null && money?.USD === 0 ? 'USD' : 'CNY', digits)
}

/**
 * 一个金额合计怎么写（feat#338 补充）：用量页的金额都是各币种自己的数。没有汇率时分币种写（usageMoneyList）；
 * 概览有有效汇率时折成人民币，里面有美元的带「≈」（参考汇率是约数），只有人民币的就是人民币的数。
 * @param {Record<string, number> | null | undefined} money 币种 → 金额。
 * @param {number | null | undefined} rate 1 美元换多少人民币；没有时 null。
 * @param {number} [digits] 人民币的小数位，默认 2。
 * @returns {string} 例如 $302.88 · ¥3.27、≈ ¥2,020.68、¥3.27。
 */
export function usageMoneyText(money, rate, digits) {
  if (rate == null) return usageMoneyList(money, digits)
  const cny = moneyToCny(money ?? {}, rate)
  return money?.USD > 0 ? `≈ ${usageMoney(cny, digits)}` : usageMoney(cny, digits)
}

/**
 * 对有计价覆盖信息的合计使用同一套缺值和部分计价标注。
 * 币种键保留真实零价。指定单币种时只显示该币种的金额。
 */
export function usageChargeText(t, use, rate, currency = null) {
  const money = use?.money ?? use?.totals ?? {}
  const missing = use?.unpricedRequests > 0
  if (!(use?.pricedRequests ?? Object.keys(money).length)) return missing ? t('usage.details.noPrice') : '—'
  if (currency && money[currency] == null) return '—'
  // 小时图的显示金额已经按当前汇率分配，换汇标记仍看该小时实际的美元费用。
  const shown = use.displayMoney ?? money
  const amount = currency ? usageApiMoney(shown[currency], currency)
    : use.displayMoney && rate != null ? usageCostText(shown.CNY, money.USD > 0) : usageMoneyText(shown, rate)
  return missing ? t('usage.details.partial', { amount }) : amount
}

/**
 * 监控里「估算费用」这一项今天的数和中位数怎么写：有汇率时宿主给的是人民币的一个数，没有时是各币种的（`x`、`m` 是币种 → 金额）。
 * @param {number | Record<string, number> | null | undefined} value 这一项的 x 或 m。
 * @param {boolean} [approx] 这个数是从美元折算来的（带「≈」）。
 * @returns {string} 例如 ¥4.73、≈ ¥4.73、¥2.00 · $0.39；没有值时是破折号。
 */
export function usageCostText(value, approx = false) {
  if (value == null || (typeof value === 'object' && Object.keys(value).length === 0)) return '—'
  return typeof value === 'number' ? `${approx ? '≈ ' : ''}${usageMoney(value)}` : usageMoneyList(value)
}

/**
 * 监控里「估算费用」的 z：有汇率时是一个数；没有汇率时各币种自己的 z，带币种符号，只写算得出来的。
 * @param {{x?: number | Record<string, number> | null, z?: number | null, by?: Record<string, {z?: number | null}>}} vital 这一项。
 * @returns {string} 例如 +5.3、$ +5.3 · ¥0.0；都算不出来时是破折号。
 */
export function usageCostZ(vital) {
  if (typeof vital.x === 'number' || vital.by === undefined) return usageZ(vital.z)
  const parts = Object.entries(vital.by).sort(([a], [b]) => usageMoneyCompare(a, b)).filter(([, own]) => own.z != null).map(([cur, own]) => `${cur === 'USD' ? '$' : '¥'}${usageZ(own.z)}`)
  return parts.length === 0 ? '—' : parts.join(' · ')
}

/**
 * 监控一项的柱子：一般一项一条（30 天，最后一根是今天）。金额那一项没有汇率时每个币种一条并排（各是各的数，不画中位线）；
 * 有汇率时页面把各币种的数折成人民币画一条，中位线是宿主给的人民币中位数。
 * @param {string} key 监控项的名字。
 * @param {number[] | Record<string, number[]>} values 接口的 `series[key]`。
 * @param {{x?: number | Record<string, number> | null, m?: number | null, by?: Record<string, {m?: number | null}>}} vital 这一项。
 * @param {number | null} [rate] 汇率。
 * @returns {Array<{key: string, values: number[], median: number | null}>} 每条柱子的数和中位线。
 */
export function usageMonitorSeries(key, values, vital, rate) {
  if (key !== 'c') return [{ key, values, median: vital.m ?? null }]
  if (typeof vital.x === 'number') {
    const length = Math.max(values.USD?.length ?? 0, values.CNY?.length ?? 0)
    const merged = Array.from({ length }, (_, i) => (values.CNY?.[i] ?? 0) + (values.USD?.[i] ?? 0) * rate)
    return [{ key, values: merged, median: vital.m ?? null }]
  }
  return Object.keys(values).sort(usageMoneyCompare).map(cur => ({ key: `c:${cur}`, values: values[cur], median: null }))
}

/**
 * 监控下面那句「最大来源」（feat#338 补充）：没有汇率时每个有额外费用的币种一句，各按自己币种的占比和最大的原因；
 * 有汇率时折成人民币说一句。心跳唤醒是「距上次请求超过 1 小时」里的一部分，所以它和其余原因比，不和包含它的那一项比；
 * 比其余原因都大时说心跳唤醒，否则说这个币种里最大的那个原因。
 * @param {{missXMoney: Record<string, number>, T: {money: Record<string, number>}, missBy: Array<{why: string, money: Record<string, number>}>, wakeInfo: {n: number, extraMoney: Record<string, number>}}} data 接口的总览。
 * @param {number | null} [rate] 汇率。
 * @returns {Array<{kind: 'wake' | 'reason', reason?: string, cur: string, share: number, cost: number, top: number}>} 每个币种（有汇率时只有人民币）一项，金额是这个币种的数；没有额外费用时是空数组。
 */
export function usageMissLevers({ missXMoney, T, missBy, wakeInfo }, rate = null) {
  const amount = rate == null ? (money, cur) => money?.[cur] ?? 0 : money => moneyToCny(money ?? {}, rate)
  return (rate == null ? Object.keys(missXMoney) : ['CNY']).flatMap((cur) => {
    const total = amount(T.money, cur), miss = amount(missXMoney, cur)
    if (!(miss > 0) || !(total > 0) || missBy.length === 0) return []
    const extra = wakeInfo.n > 0 ? amount(wakeInfo.extraMoney, cur) : 0
    const pick = missBy.reduce((best, row) => {
      const top = amount(row.money, cur) - (row.why === 'gap-over-1h' ? extra : 0)
      return top > best.top ? { kind: 'reason', reason: row.why, top } : best
    }, { kind: 'wake', top: extra })
    if (!(pick.top > 0)) return []
    return [{ ...pick, cur, share: miss / total, cost: miss }]
  })
}

/**
 * 等价的 API 费用表的行：每家提供商一行，带它下面要说明的两件事——没有官方价格的模型（有多少次模型请求没计入）、
 * 还在免费期的模型（免费期已经过了的不写）。未计价的非主请求保留在分项中。
 * @param {object | undefined} apiCost 接口总览的 `apiCost`（`equivalentApiCost` 的结果）。
 * @param {string} today 接口给的今天（YYYY-MM-DD）。
 * @returns {Array<{provider: string | null, requests: number, tokens: number, totals: Record<string, number>, models: object[], unpriced: object[], notes: Array<object>}>} 顺序同接口。
 */
export function usageApiCostGroups(apiCost, today) {
  return (apiCost?.providers ?? []).map(group => {
    const unpriced = group.unpriced.filter(item => item.mainRequests > 0)
    const free = group.models.filter(item => item.freeUntil !== undefined && item.freeUntil >= today)
    return {
      provider: group.provider,
      requests: group.mainRequests,
      tokens: group.tokens.total,
      totals: group.totals,
      pricedRequests: group.models.reduce((n, item) => n + (item.requests ?? item.mainRequests ?? 0), 0),
      unpricedRequests: group.unpriced.reduce((n, item) => n + (item.requests ?? item.mainRequests ?? 0), 0),
      models: group.models,
      unpriced: group.unpriced,
      notes: [
        ...(unpriced.length > 0 ? [{ kind: 'unpriced', models: unpriced.map(item => item.model), n: unpriced.reduce((sum, item) => sum + item.mainRequests, 0) }] : []),
        ...free.map(item => ({ kind: 'free', model: item.model, until: item.freeUntil })),
      ],
    }
  })
}

/**
 * 比例转百分数。
 * @param {number | null | undefined} value 0–1 的比例。
 * @param {number} [digits] 小数位，默认 1。
 * @returns {string} 例如 85.0%；没有值时是破折号。
 */
export function usagePercent(value, digits = 1) {
  return value == null ? '—' : `${(value * 100).toFixed(digits)}%`
}

/**
 * 带千分位的整数。
 * @param {number} value 数。
 * @returns {string} 例如 1,349。
 */
export function usageCount(value) {
  return Math.round(value).toLocaleString('en-US')
}

/**
 * z 值的显示：带符号，一位小数。
 * @param {number | null | undefined} z z 值。
 * @returns {string} 例如 +5.3、-1.7；没有基线时是破折号。
 */
export function usageZ(z) {
  if (z == null) return '—'
  return USAGE_Z_FORMAT.format(z)
}

/**
 * 日期去掉年份。
 * @param {string} day `YYYY-MM-DD`。
 * @returns {string} `MM-DD`。
 */
export function usageMonthDay(day) {
  return day.slice(5)
}

/**
 * 「没有当天价格记录」的日子写成一句话要用的字段：一天写那天，多天写起止和天数；起止跨年时两端带年份。
 * @param {string[]} dates `YYYY-MM-DD`，不要求有序。
 * @returns {{key: 'one', day: string} | {key: 'many', from: string, to: string, n: number} | null} 没有缺的日子时是 null。
 */
export function usagePriceGap(dates) {
  if (dates.length === 0) return null
  const sorted = [...dates].sort()
  const first = sorted[0], last = sorted.at(-1)
  if (sorted.length === 1) return { key: 'one', day: usageMonthDay(first) }
  const sameYear = first.slice(0, 4) === last.slice(0, 4)
  return { key: 'many', from: sameYear ? usageMonthDay(first) : first, to: sameYear ? usageMonthDay(last) : last, n: sorted.length }
}

/**
 * p 值的显示，照统计惯例省掉小数点前的 0。
 * @param {number | null | undefined} p p 值。
 * @returns {string} 例如 p < .001、p = .053；没有值时是空串。
 */
export function usagePValue(p) {
  if (p == null) return ''
  if (p < 0.001) return 'p < .001'
  return `p = ${p.toFixed(p < 0.1 ? 3 : 2).replace(/^0/, '')}`
}

/**
 * 毫秒时间在本机时区的月日。
 * @param {number} at 毫秒时间。
 * @returns {string} `MM-DD`。
 */
export function usageLocalMonthDay(at) {
  const date = new Date(at)
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/**
 * 提供方的显示名：概览的 `providerNames`（宿主按模型设置页同一个来源查好的，feat#338 补充）；查不到的原样写 ID。
 * @param {string} id 接口里的提供方 id。
 * @param {string} [fallback] id 缺失时使用的本地化名称。
 * @param {Record<string, string>} [names] 概览的 `providerNames`。
 * @returns {string} 显示名。
 */
export function usageProviderName(id, fallback, names = {}) {
  const name = id != null && Object.hasOwn(names, id) ? names[id] : null
  return typeof name === 'string' && name.trim() ? name : id || fallback
}

/**
 * 监控行的顺序：偏离基线最大的在最上面，没有基线的排最后；z 相同时保持接口给的顺序。
 * @param {Array<{z: number | null}>} vitals 接口的 `vitals`。
 * @returns {Array<{z: number | null}>} 排好序的新数组。
 */
export function usageVitalOrder(vitals) {
  const score = row => row.z == null ? -1 : Math.abs(row.z)
  return [...vitals].sort((a, b) => score(b) - score(a))
}

/**
 * 监控行的亮度档：偏离越大越亮。|z| ≥ 2 为 `strong`，1 ≤ |z| < 2 为 `mid`，|z| < 1 为 `low`，没有基线为 `none`。
 * @param {number | null | undefined} z 监控行的 z 值。
 * @returns {'strong' | 'mid' | 'low' | 'none'} 亮度档。
 */
export function usageVitalTone(z) {
  if (z == null) return 'none'
  const size = Math.abs(z)
  return size >= 2 ? 'strong' : size >= 1 ? 'mid' : 'low'
}

/**
 * 顶栏的结论。`anomaly` 由宿主按 |z| ≥ 3 算好，这里只数。
 * @param {Array<{key: string, anomaly: boolean}>} vitals 接口的 `vitals`。
 * @returns {{bad: number, ok: number, serious: boolean}} 异常数、正常数，以及重试是否异常（用橙色）。
 */
export function usageVerdict(vitals) {
  const bad = vitals.filter(vital => vital.anomaly)
  const present = value => value != null && (typeof value === 'number' || Object.keys(value).length > 0)
  const ok = vitals.filter(vital => !vital.anomaly && vital.observed !== false && vital.n > 0 && present(vital.x) && present(vital.m)).length
  return { bad: bad.length, ok, serious: bad.some(vital => vital.key === 'retry') }
}

/**
 * 线性插值的分位数。
 * @param {number[]} values 数值，可以无序，至少一个。
 * @param {number} p 0–1。
 * @returns {number} 分位数。
 */
export function usageQuantile(values, p) {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (sorted.length - 1) * p
  const low = Math.floor(at)
  const high = Math.ceil(at)
  return sorted[low] + (sorted[high] - sorted[low]) * (at - low)
}

/**
 * 一天落在第几级。
 * @param {number | undefined} value 当天的值。
 * @param {number[]} cuts `usageHeatCuts` 给的分级线。
 * @returns {number} 0–4；没有用量时是 -1。
 */
export function usageHeatLevel(value, cuts) {
  if (value === undefined || value <= 0) return -1
  return cuts.filter(cut => value > cut).length
}

/**
 * 请求间隔分桶的标签要素，文字由字典拼。
 * @param {{fromSeconds: number, toSeconds: number | null}} gap 接口的一个分桶。
 * @returns {{kind: 'under' | 'over' | 'range', a: number, b?: number, unit: 'minute' | 'hour'}} 例如 1–5 分钟是 range、1、5、minute。
 */
export function usageGapLabel({ fromSeconds, toSeconds }) {
  const hours = (fromSeconds >= 3600) || (fromSeconds === 0 && toSeconds >= 3600)
  const unit = hours ? 'hour' : 'minute'
  const scale = hours ? 3600 : 60
  if (fromSeconds === 0) return { kind: 'under', a: toSeconds / scale, unit }
  if (toSeconds === null) return { kind: 'over', a: fromSeconds / scale, unit }
  return { kind: 'range', a: fromSeconds / scale, b: toSeconds / scale, unit }
}

/**
 * 从命中率分桶推缓存有效期：命中率中位数还过半的最后一个分桶的上界。
 * @param {Array<{toSeconds: number | null, p50: number | null}>} gaps 接口的 `gaps`，按间隔从短到长。
 * @returns {number | null} 分钟数；没有这样的分桶，或者最长的分桶也命中时是 null。
 */
export function usageCacheLifeMinutes(gaps) {
  let last = null
  for (const gap of gaps) if (gap.p50 != null && gap.p50 > 50) last = gap
  return last === null || last.toSeconds === null ? null : Math.round(last.toSeconds / 60)
}

/**
 * 额度用掉的百分比的文字：不足 100 时向下取整，没用尽就不显示 100%（99.5 写 99%）；用尽以后照常四舍五入。
 * @param {number} percent 用掉的百分比。
 * @returns {string} 例如 99%。
 */
export function usageQuotaPercent(percent) {
  if (!Number.isFinite(percent)) return '—'
  return `${percent >= 100 ? Math.round(percent) : Math.max(0, Math.floor(percent))}%`
}

/**
 * 额度重置时间，按本机时区：今天只写时分，别的日子带月日。
 * @param {string | undefined} iso ISO 8601 时间。
 * @param {number} [now] 现在的毫秒数。
 * @returns {string} 例如 19:46、11-08 02:00；没有或解析不了时是空串。
 */
export function usageResetTime(iso, now = Date.now()) {
  if (!iso) return ''
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  const pad = value => String(value).padStart(2, '0')
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`
  const today = new Date(now)
  const sameDay = at.getFullYear() === today.getFullYear() && at.getMonth() === today.getMonth() && at.getDate() === today.getDate()
  return sameDay ? time : `${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${time}`
}

/**
 * 上下文构成，从大到小。
 * @param {Record<string, number> | undefined} comp 接口的 `compT` 或会话的 `comp`。
 * @returns {Array<{key: string, v: number}>} 各部分。
 */
export function usageCompParts(comp) {
  return USAGE_COMP_KEYS
    .map(key => ({ key, v: comp?.[key] ?? 0 }))
    .sort((a, b) => b.v - a.v)
}

/**
 * RATE_LIMIT 是不是全部有上游的具体原因：只比较同一批限流重试里明确的上游错误。
 * @param {{codes: Record<string, number>, limitWhy?: Record<string, number>}} status 接口的一个提供方。
 * @returns {boolean} 是否全部来自上游。
 */
export function usageRateLimitUpstream({ codes, limitWhy }) {
  const limited = codes.RATE_LIMIT ?? 0
  return limited > 0 && (limitWhy?.overloaded ?? 0) + (limitWhy?.endpoint_unavailable ?? 0) === limited
}

/**
 * `{key: 次数}` 按次数从多到少排成一行的要素。
 * @param {Record<string, number> | undefined} counts 次数表。
 * @returns {string} 例如 overloaded 15 · TIMEOUT 2。
 */
export function usageCountList(counts) {
  return Object.entries(counts ?? {})
    .sort((a, b) => b[1] - a[1])
    .map(([key, n]) => `${key} ${n}`)
    .join(' · ')
}

/**
 * 左栏「余额与额度」用的数据：DeepSeek 余额（人民币在前，余额为 0 的币种不列，全是 0 时留第一种）、余额减少和本机估算的差额（两边都是 0 时不列；余额接口比本机估算慢时「其他地方」取 0）、各家的额度窗口、查询出问题的提供方。
 * @param {{queriedAt?: number, providers?: Array<{id: string, name: string, state: string, stale?: boolean, queriedAt?: number, balances?: Array<{currency: string, total: string}>, plan?: string, windows?: Array<{key: string, percent?: number, resetsAt?: string}>}>, spend?: {cny: number, since: number} | null}} quota 宿主 quota.overview 的响应。
 * @param {{money: Record<string, number>} | null} local 余额开始观察以来本机会话的估算费用（各币种自己的数；和余额比只用人民币那部分）。
 * @returns {{balances: Array<{currency: string, total: string}>, gap: {since: number, spend: number, local: number, other: number} | null, plans: Array<{id: string, name: string, windows: Array<object>}>, problems: Array<{id: string, name: string, state: string, stale: boolean, queriedAt?: number}>, readings: Array<{id: string, name: string, queriedAt?: number}>, queriedAt?: number} | null} 什么都没有时是 null，比如一家的密钥都没配。
 */
export function usageBalanceBlock(quota, local) {
  const providers = quota.providers ?? []
  const official = providers.find(provider => provider.id === 'deepseek-official')
  const sorted = [...(official?.balances ?? [])].sort((a, b) => Number(b.currency === 'CNY') - Number(a.currency === 'CNY'))
  const nonzero = sorted.filter(balance => Number(balance.total) !== 0)
  const balances = nonzero.length > 0 ? nonzero : sorted.slice(0, 1)
  const spend = quota.spend
  const localCny = local?.money?.CNY ?? 0
  const gap = spend == null || local === null || (spend.cny === 0 && localCny === 0)
    ? null
    : { since: spend.since, spend: spend.cny, local: local.money?.CNY ?? 0, other: Math.max(0, spend.cny - (local.money?.CNY ?? 0)) }
  const plans = providers
    .filter(provider => (provider.windows?.length ?? 0) > 0)
    .map(provider => ({
      id: provider.id,
      name: [provider.name, provider.plan].filter(Boolean).join(' '),
      windows: provider.windows,
    }))
  const problems = providers
    .filter(provider => provider.state !== 'ok')
    .map(provider => ({ id: provider.id, name: provider.name, state: provider.state, stale: provider.stale === true, queriedAt: provider.queriedAt }))
  if (balances.length === 0 && gap === null && plans.length === 0 && problems.length === 0) return null
  // 普通读取也可能命中几分钟前的缓存。失败套餐的观测时间在 problems 里，
  // 成功读数的时间也要保留，不能在接口整体失败时改用本次查询时间。
  const readings = providers
    .filter(provider => provider.state === 'ok' && (provider.windows?.length || provider.id === 'deepseek-official' && balances.length))
    .map(({ id, name, queriedAt }) => ({ id, name, queriedAt }))
  return { balances, gap, plans, problems, readings, queriedAt: quota.queriedAt }
}

/**
 * 余额的显示：人民币用符号，别的币种写代码。
 * @param {{currency: string, total: string}} balance 余额。
 * @returns {string} 例如 ¥120.50、USD 380.27。
 */
export function usageBalanceText({ currency, total }) {
  const value = Number(total)
  const amount = Number.isFinite(value) ? value.toFixed(2) : total
  return currency === 'CNY' ? `¥${amount}` : `${currency} ${amount}`
}

/**
 * 毫秒时间在本机时区的时分。
 * @param {number | undefined} at 毫秒时间。
 * @returns {string} `HH:mm`；没有值时是空串。
 */
export function usageLocalTime(at) {
  if (at === undefined) return ''
  const date = new Date(at)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** 旧快照同日显示时刻，跨日补日期，跨年保留年份。 */
export function usageSnapshotTime(at, now = Date.now()) {
  if (at == null || !Number.isFinite(new Date(at).getTime())) return '—'
  const date = usageLocalDay(at), today = usageLocalDay(now)
  const prefix = date === today ? '' : (date.slice(0, 4) === today.slice(0, 4) ? date.slice(5) : date) + ' '
  return prefix + usageLocalTime(at)
}

/** 侧边栏卡片两次自动读取之间的最短间隔。 */
export const USAGE_CARD_MIN_GAP_MS = 60_000

/**
 * 侧边栏卡片现在要不要读一次。卡片没有定时器，只在事件发生时问这个函数：挂载、窗口回到前台、有会话结束、展开。
 * 窗口不在前台时不读，事情记下来，等回到前台再读。
 * @param {{readAt: number | null, dirty: boolean, focused: boolean, now: number}} state 上次读到的时间、之后有没有会话结束、窗口在不在前台、现在。
 * @returns {boolean} 要不要读。
 */
export function usageCardShouldRead({ readAt, dirty, focused, now, snapshot }) {
  if (readAt === null) return true
  if (!focused) return false
  if (snapshot?.todayStart != null ? !usageSameDay(snapshot, now) : usageLocalDay(readAt) !== usageLocalDay(now)) return true
  return dirty && now - readAt >= USAGE_CARD_MIN_GAP_MS
}

/** 概览的日界由宿主按统计时区提供，跨夏令时时一天不一定是 24 小时。 */
export function usageSameDay(snapshot, now) {
  return snapshot.todayStart == null || (now >= snapshot.todayStart && now < snapshot.tomorrowStart)
}

/**
 * 两次会话状态之间有没有会话结束。
 * @param {Map<string, {running?: boolean}>} before 之前的状态。
 * @param {Map<string, {running?: boolean}>} after 现在的状态。
 * @returns {boolean} 有会话从运行中变成不在运行时是 true。
 */
export function usageSessionFinished(before, after) {
  for (const [id, status] of after) {
    if (before.get(id)?.running === true && status?.running === false) return true
  }
  return false
}

/**
 * 侧边栏卡片的今日数字。
 * @param {{vitals: Array<{key: string, x?: number | Record<string, number> | null, anomaly?: boolean}>, rmb?: {rate: number, date: string, day: string} | null}} overview 宿主的概览。
 * @returns {{tokens: number, requests: number, cost: number | Record<string, number>, bad: number, serious: boolean}} 今天的 token、模型请求、分币种费用和偏离基线的项数；`rmb` 是这次概览用的汇率记录。
 */
export function usageCardToday(overview) {
  const value = key => overview.vitals.find(vital => vital.key === key)?.x ?? 0
  const verdict = usageVerdict(overview.vitals)
  const cost = overview.vitals.find(vital => vital.key === 'c')
  const summary = overview.ranges?.today
  return {
    tokens: value('token'), requests: value('req'), bad: verdict.bad, serious: verdict.serious,
    // 保留原币种和计价记录数，零价与缺价不通过金额大小来区分。
    cost: summary?.money ?? (cost?.observed === false ? null : cost?.x ?? {}),
    ...(summary ? { day: overview.today, pricedRequests: summary.pricedRequests, unpricedRequests: summary.unpricedRequests } : {}),
    rmb: overview.rmb ?? null,
    hit: overview.vitals.find(vital => vital.key === 'hit')?.x ?? null,
    anomalies: overview.vitals.filter(vital => vital.anomaly).map(vital => vital.key),
    priceMissing: overview.todayInfo?.priceMissing ?? [],
    ...(overview.todayInfo?.official ? { official: overview.todayInfo.official } : {}),
    baselineDays: overview.baselineDays ?? null,
  }
}

/**
 * 卡片上的额度：每家一行，写 5 小时和本周两个窗口（feat#289）。
 * 两个窗口都没有（只有本月）的那一家不上卡片，本月只在用量主页显示。
 * @param {Array<{id: string, name: string, windows: Array<{key: string, percent?: number, resetsAt?: string}>}>} plans usageBalanceBlock 的 plans。
 * @returns {Array<{id: string, name: string, h5?: {percent: number, resetsAt?: string}, week?: {percent: number, resetsAt?: string}}>} 每家一行；没有的窗口不给。
 */
export function usageCardPlans(plans) {
  return plans.flatMap((plan) => {
    const pick = (key) => {
      const item = plan.windows.find(window => window.key === key)
      return item === undefined ? undefined : { percent: item.percent, ...(item.resetsAt ? { resetsAt: item.resetsAt } : {}) }
    }
    const h5 = pick('5h'), week = pick('week')
    return h5 === undefined && week === undefined ? [] : [{ id: plan.id, name: plan.name, ...(h5 ? { h5 } : {}), ...(week ? { week } : {}) }]
  })
}

/**
 * 本机时区今天零点。
 * @param {number} now 毫秒时间。
 * @returns {number} 零点的毫秒时间。
 */
export function usageLocalMidnight(now) {
  const at = new Date(now)
  at.setHours(0, 0, 0, 0)
  return at.getTime()
}

/**
 * 按 Esc 时卡片做什么。对话框和菜单优先；焦点在输入框里时 Esc 归输入框，除非鼠标正停在卡片上。
 * @param {{open: boolean, pageActive: boolean, hovering: boolean, typing: boolean, blocked: boolean}} state 卡片展开没有、用量主页开着没有、鼠标在不在卡片上、焦点在不在输入框里、有没有对话框或菜单。
 * @returns {'collapse' | 'close-page' | null} 收起卡片、回到会话，或者不管。
 */
export function usageCardEscapeAction({ open, pageActive, hovering, typing, blocked }) {
  if (blocked) return null
  if (typing && !hovering) return null
  if (open) return 'collapse'
  return pageActive ? 'close-page' : null
}

const USAGE_RMB_KEY = 'dsh-workbench.usage.rmb'
let usageRmbRecord = null
const usageRmbListeners = new Set()

/** 本机日历日 `YYYY-MM-DD`。@param {number} at 毫秒时间。@returns {string} 日期。 */
export function usageLocalDay(at) {
  const date = new Date(at)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** 一条汇率记录（宿主 usage-rate 的结果）像不像样。@param {unknown} record 记录。@returns {boolean} 像样时 true。 */
export function usageRmbValid(record) {
  return record !== null && typeof record === 'object' && Number.isFinite(record.rate) && record.rate > 0 && typeof record.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(record.date) && typeof record.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(record.day)
}

/**
 * 本机当天取得的汇率记录，记在这台机器上，用量主页和侧边栏卡片共用一份。
 * 过了那一天（按本机日历日）就不算数，页面重新读概览时宿主也会说没有当天的缓存。
 * @param {number} [now] 毫秒时间。
 * @returns {{rate: number, date: string, day: string, fetchedAt?: string} | null} 当天的记录；没有或过了日子时 null。
 */
export function usageRmbToday(now = Date.now()) {
  return usageRmbRecord !== null && usageRmbRecord.day === usageLocalDay(now) ? usageRmbRecord : null
}

function usageRmbLoad() {
  try {
    const text = window.localStorage.getItem(USAGE_RMB_KEY)
    const record = text === null ? null : JSON.parse(text)
    if (usageRmbValid(record)) usageRmbRecord = record
    else if (text !== null) window.localStorage.removeItem(USAGE_RMB_KEY)
  } catch {
    // 存储被禁用或内容坏了：忽略本机记录。
  }
}

/**
 * 记下（或清掉）汇率记录，并通知订阅的组件。
 * @param {{rate: number, date: string, day: string, fetchedAt?: string} | null} record 记录；null 是清掉。
 * @returns {void}
 */
export function usageRmbSet(record) {
  usageRmbRecord = record
  try {
    if (record === null) window.localStorage.removeItem(USAGE_RMB_KEY)
    else window.localStorage.setItem(USAGE_RMB_KEY, JSON.stringify(record))
  } catch {
    // 存储被禁用时这次会话里照样能用，只是下次不记得。
  }
  for (const listener of usageRmbListeners) listener()
}

/** 订阅汇率记录的变化。@param {() => void} listener 回调。@returns {() => void} 退订。 */
export function usageRmbSubscribe(listener) {
  usageRmbListeners.add(listener)
  return () => { usageRmbListeners.delete(listener) }
}

usageRmbLoad()
