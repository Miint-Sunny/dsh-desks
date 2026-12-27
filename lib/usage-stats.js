/** 用量统计的纯数值函数；缺少样本的统计量返回 null。 */
import { moneyAdd, moneySample } from './usage-money.js'

export const USAGE_BASELINE_MIN_DAYS = 5

/** 按统计日回溯固定窗口。重试保留日历日，累计用量只比较当天有主请求的日期。 */
export function usageBaselineWindow(end, { baselineDays }, requestCount, first = '') {
  const calendar = Array.from({ length: baselineDays }, (_, i) => shiftDay(end, -i - 1))
    .filter(day => day >= (first ?? end))
  return { calendar, active: calendar.filter(day => requestCount(day) > 0) }
}

/** 同一天累计到各个本地小时末。费用只在取样时舍入，按币种保留明确的零价。 */
export function usageDailyCurve(hours, lastHour = 23) {
  let tokens = 0, n = 0
  const totals = {}, correction = {}
  return Array.from({ length: lastHour + 1 }, (_, hour) => {
    const use = hours?.[hour]
    if (use) {
      tokens += use.tokens
      n += use.n
      for (const [cur, amount] of Object.entries(use.money ?? {})) moneyAdd(totals, cur, amount, correction)
    }
    const money = {}
    for (const cur of Object.keys(totals)) money[cur] = moneySample(totals[cur])
    return { tokens, n, money }
  })
}

/** 监控、明细和图表按各自实际可比的天数判断，费用只计截至该时刻已有价格的日期。 */
export function usageBaselineReady(samples, { baselineMinDays = USAGE_BASELINE_MIN_DAYS }) {
  return samples.length >= baselineMinDays
}

export const usageIsVolume = key => key === 'token' || key === 'req' || key === 'c'

/** 监控和明细共用偏离判断。样本不足时保留样本量和描述统计，不给出 z 值。 */
export function usageDeviation(key, value, samples, config) {
  const median = quantile(samples, .5)
  const m = key === 'c' ? moneySample(median) : median
  const s = mad(samples, m)
  const enough = !usageIsVolume(key) || usageBaselineReady(samples, config)
  const z = enough ? robustZ(value, samples, m, s) : null
  const anomaly = z != null ? Math.abs(z) >= config.zThreshold : key === 'retry' && s === 0 && value > m
  return { m, s, n: samples.length, z, anomaly, ...(!enough && { baselineReady: false }) }
}

function usageSortedQuantile(sorted, p) {
  const i = (sorted.length - 1) * p
  return sorted[Math.floor(i)] + (sorted[Math.ceil(i)] - sorted[Math.floor(i)]) * (i - Math.floor(i))
}

/** 插值分位数。@param {number[]} values 样本。@param {number} p 分位点。@returns {number|null} 分位数。 */
export function quantile(values, p) {
  if (!values.length) return null
  return usageSortedQuantile([...values].sort((a, b) => a - b), p)
}

/** 同一组样本的几个分位数，只排序一次。@param {number[]} values 有限数。@param {number[]} points 分位点。@returns {Array<number|null>} 依次对应各分位点。 */
export function usageQuantiles(values, points) {
  if (!values.length) return points.map(() => null)
  // 定长数组排序不调用比较函数，样本多时快几倍。
  const sorted = values.length === 1 ? values : new Float64Array(values).sort()
  return points.map(p => usageSortedQuantile(sorted, p))
}

/** 正态一致性缩放的 MAD。可传入已经按费用精度归一的中位数。 */
export function mad(values, median = quantile(values, .5)) {
  if (!values.length) return null
  return quantile(values.map(x => Math.abs(x - median)), .5) * 1.4826
}

/** 鲁棒标准分。可复用监控展示的中位数和 MAD，MAD 为零且偏离时返回 null。 */
export function robustZ(value, baseline, m = quantile(baseline, .5), s = mad(baseline, m)) {
  if (value == null || !baseline.length) return null
  return s > 0 ? (value - m) / s : value === m ? 0 : null
}

/** 含并列和连续性修正的双尾 Mann–Whitney 正态近似。@param {number[]} a 第一组。@param {number[]} b 第二组。@returns {object|null} p 值与样本量，每组至少八个。 */
export function mannWhitney(a, b) {
  if (a.length < 8 || b.length < 8) return null
  const all = [...a.map(v => [v, 0]), ...b.map(v => [v, 1])].sort((x, y) => x[0] - y[0])
  let ranks = 0, tie = 0
  for (let i = 0; i < all.length;) {
    let j = i
    while (j + 1 < all.length && all[j + 1][0] === all[i][0]) j++
    for (let k = i; k <= j; k++) if (all[k][1] === 0) ranks += (i + j) / 2 + 1
    tie += (j - i + 1) ** 3 - (j - i + 1)
    i = j + 1
  }
  const n1 = a.length, n2 = b.length, n = n1 + n2
  const u = ranks - n1 * (n1 + 1) / 2, mean = n1 * n2 / 2
  const variance = n1 * n2 / 12 * (n + 1 - tie / (n * (n - 1)))
  const delta = Math.max(0, Math.abs(u - mean) - .5)
  if (variance <= 0 || delta === 0) return { p: 1, n1, n2 }
  const x = delta / Math.sqrt(variance * 2), t = 1 / (1 + .5 * x)
  const p = t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (.37409196 + t * (.09678418 + t * (-.18628806 + t * (.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-.82215223 + t * .17087277)))))))))
  return { p: Math.min(1, Math.max(0, p)), n1, n2 }
}

/** 非负样本的基尼系数。@param {number[]} values 样本。@returns {number} 空集或总量零为零。 */
export function gini(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const total = sorted.reduce((a, x) => a + x, 0)
  return total ? sorted.reduce((a, x, i) => a + (2 * (i + 1) - sorted.length - 1) * x, 0) / (sorted.length * total) : 0
}

/** 日历日期加天数，不受夏令时影响。@param {string} day YYYY-MM-DD。@param {number} offset 天数。@returns {string} 日期。 */
export function shiftDay(day, offset) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + offset * 86400e3).toISOString().slice(0, 10)
}

/** 活跃日期的当前和最长连续天数。@param {string[]} days 活跃日期。@param {string} today 当前日。@returns {object} 连续天数。 */
export function streaks(days, today) {
  const sorted = [...new Set(days)].filter(d => d <= today).sort(), set = new Set(sorted)
  let longest = 0, run = 0, prev = null, streak = 0
  for (const day of sorted) { run = prev && shiftDay(prev, 1) === day ? run + 1 : 1; longest = Math.max(longest, run); prev = day }
  for (let day = set.has(today) ? today : shiftDay(today, -1); set.has(day); day = shiftDay(day, -1)) streak++
  return { streak, longest }
}
