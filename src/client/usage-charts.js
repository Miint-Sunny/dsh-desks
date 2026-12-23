/**
 * 用量页的图：范围、格子、柱子和图下面的数字。都是纯函数，不碰 DOM，界面在 usage.js。
 * 时间从左往右。图和统计使用同一指标，连续天数来自全部历史。
 * 方案在 docs/plans/2026-11-07-用量页热力图.md。
 */
import { usageQuantile } from './usage-model.js'
import { moneySum, moneyToCny, moneySample } from '../../lib/usage-money.js'

const USAGE_CHART_DAY_MS = 86400000
const USAGE_SEGMENT_DAYS = 30
const USAGE_MAX_SEGMENTS = 6
const USAGE_NO_USE = Object.freeze({ tokens: 0, money: Object.freeze({}), n: 0 })
const USAGE_SIGNED_FORMAT = new Intl.NumberFormat('en-US', { style: 'percent', signDisplay: 'always', maximumFractionDigits: 0 })

/** 今日、24 小时、7 天用柱状图，其余用热力图。 */
export const USAGE_SMALL_RANGES = ['today', '24h', '7d']
export const USAGE_RANGES = [...USAGE_SMALL_RANGES, '30', '365', 'all']
export const USAGE_DEFAULT_RANGE = '30'

/** @param {string} range 范围。@returns {boolean} 是不是柱状图的范围。 */
export function usageIsSmallRange(range) {
  return USAGE_SMALL_RANGES.includes(range)
}

const usageNoon = day => Date.parse(`${day}T12:00:00Z`)
const usageWeekdayOf = day => (new Date(usageNoon(day)).getUTCDay() + 6) % 7
const usageDayUse = (data, day) => data.year[day] ?? USAGE_NO_USE
const usageHourUse = (data, day, hour) => data.recentHours?.[day]?.[hour] ?? USAGE_NO_USE
/**
 * 几个小时或日期合并成一格。主请求数与计价记录数独立，后者还包括压缩和重试尝试。
 */
export function usageSumUse(uses) {
  const total = { tokens: 0, money: moneySum(uses.map(use => use.money)), n: 0, pricedRequests: 0, unpricedRequests: 0 }
  if (uses.some(use => use.displayMoney)) total.displayMoney = moneySum(uses.map(use => use.displayMoney))
  for (const use of uses) {
    total.tokens += use.tokens
    total.n += use.n
    total.pricedRequests += use.pricedRequests ?? 0
    total.unpricedRequests += use.unpricedRequests ?? 0
  }
  return total
}

/** 以显示单位分配尾差，余数相同时较早的小时优先。只写显示副本。 */
function usageDistributeMoney(items, cur, scale, units) {
  const parts = items.map(money => {
    const value = moneySample(money[cur] * scale)
    const whole = Math.floor(value)
    units -= whole
    return { money, whole, remainder: value - whole }
  })
  parts.sort((a, b) => b.remainder - a.remainder)
  parts.forEach(({ money, whole }, i) => { money[cur] = (whole + (i < units ? 1 : 0)) / scale })
}

/** 小时与累计共用显示金额，统计、柱高和占比始终读原始 money。 */
function usageHourReadings(slots, total, rate) {
  const amounts = money => rate == null || !Object.keys(money).length ? { ...money } : { CNY: moneyToCny(money, rate) }
  const round = value => Math.round(moneySample(value))
  const shown = slots.map(slot => slot.future ? {} : amounts(slot.use.money ?? {}))
  for (const [cur, sum] of Object.entries(amounts(total))) {
    const cents = round(sum * 100)
    const charged = shown.filter(money => money[cur] > 0)
    if (charged.length < 2 || !Number.isSafeInteger(cents)) continue
    // 小于一分的读数占用多少分就先扣多少。小于万分之一的仍显示上界，不抹成零。
    const regular = [], small = []
    let smallSum = 0, tiny = 0
    for (const money of charged) {
      const amount = moneySample(money[cur])
      if (amount >= .01) regular.push(money)
      else if (amount >= .0001) { small.push(money); smallSum += amount }
      else tiny += amount
    }
    const reserved = round((smallSum + tiny) * 100)
    usageDistributeMoney(regular, cur, 100, cents - reserved)
    // 避免连续舍入跨过半分。例如 0.02496 先变成 0.0250 再取两位会多一分。
    let units = round(smallSum * 10000)
    if (sum >= .01) units += reserved - round(units / 100 + tiny * 100)
    else units = round(sum * 10000) - round(tiny * 10000)
    usageDistributeMoney(small, cur, 10000, units)
  }
  return slots.map((slot, i) => Object.keys(shown[i]).length
    ? { ...slot, use: { ...slot.use, displayMoney: shown[i] } }
    : slot)
}

/** 未能计价的小时可以留空柱，但不能把费用占比写成 0%。 */
function usageHasMetric(use, metric) {
  if (metric === 'tokens' || metric === 'n') return true
  if (metric === 'c') return Object.keys(use.money ?? {}).length > 0
  return use.money?.[metric.slice(2)] != null
}

// 费用只在统计比较前取整，累计线和份额仍使用原始金额。
const usageMetricSample = (value, metric) => metric === 'tokens' || metric === 'n' ? value : moneySample(value)

/**
 * 一小时的缓存命中率：缓存读取 Token ÷ 提示 Token。
 * @param {{rd?: number, prompt?: number}} use 一小时的用量。
 * @returns {number | null} 0 到 1；这个小时没有请求（或旧数据没有这两个字段）时是 null。
 */
export function usageHitRate(use) {
  return use.prompt > 0 ? (use.rd ?? 0) / use.prompt : null
}

/**
 * 一小时（或一格）的用量在所选指标上的数。金额的指标 `c:USD`、`c:CNY` 是各币种自己的数；有汇率时 `c` 是页面折成人民币的数。
 * @param {{money?: Record<string, number>}} use 用量。
 * @param {string} metric 指标。
 * @param {number} [rate] 1 美元换多少人民币。
 * @returns {number} 这个指标上的数。
 */
export function usageUseValue(use, metric, rate) {
  if (metric === 'tokens' || metric === 'n') return use[metric]
  return metric === 'c' ? moneyToCny(use.money, rate) : (use.money?.[metric.slice(2)] ?? 0)
}

/**
 * 日期加减。
 * @param {string} day `YYYY-MM-DD`。
 * @param {number} offset 天数，可以是负数。
 * @returns {string} `YYYY-MM-DD`。
 */
export function usageShiftDay(day, offset) {
  return new Date(usageNoon(day) + offset * USAGE_CHART_DAY_MS).toISOString().slice(0, 10)
}

/**
 * 上面的轴：每个月占哪几列。只占一列的月放不下字，只留最后一个，靠右写。
 * @param {Array<string | null>} days 每一列的日期，不画的列是 null。
 * @param {number} minSpan 至少占几列才写。
 * @returns {Array<{from: number, to: number, month: number, end: boolean, year: string}>} 按列排。
 */
export function usageMonthSpans(days, minSpan) {
  const spans = []
  days.forEach((day, col) => {
    if (day === null) return
    const key = day.slice(0, 7)
    const last = spans.at(-1)
    if (last?.key === key) last.to = col
    else spans.push({ key, from: col, to: col, month: Number(day.slice(5, 7)) })
  })
  const wide = (span) => span.to - span.from + 1 >= minSpan
  return spans
    .filter((span, index) => wide(span) || index === spans.length - 1)
    .map(({ from, to, month, key }) => ({ from, to, month, year: key.slice(0, 4), end: to - from + 1 < minSpan }))
}

/**
 * 30 天的格子：一列一天，一格 3 小时，今天在最右边，更早的往左滚动，列数按 30 天一段取整。
 * 每月 1 号那一列前面一条分隔线，左边那一列是第一次使用之前（不画）时不画。第一次使用之前和还没到的时段不算格子。
 * @param {object} data 用量接口的回答。
 * @returns {object} 格子、分隔线和轴。
 */
export function usageHeatDayGrid(data) {
  const first = data.life.first ?? data.today
  const age = Math.round((usageNoon(data.today) - usageNoon(first)) / USAGE_CHART_DAY_MS) + 1
  const cols = Math.min(USAGE_MAX_SEGMENTS, Math.ceil(age / USAGE_SEGMENT_DAYS)) * USAGE_SEGMENT_DAYS
  const cells = []
  const rules = []
  const dayLabels = []
  const days = []
  for (let col = 0; col < cols; col += 1) {
    const day = usageShiftDay(data.today, col - cols + 1)
    const hidden = day < first
    days.push(hidden ? null : day)
    if (hidden) continue
    const date = Number(day.slice(8))
    if (date === 1 && col > 0 && days[col - 1] !== null) rules.push(col)
    dayLabels.push({ col, date, minor: !(date === 1 || date % 5 === 0), today: day === data.today })
    for (let row = 0; row < 8; row += 1) {
      const from = row * 3
      if (day === data.today && from > data.nowH) continue
      const use = usageSumUse([0, 1, 2].map(step => usageHourUse(data, day, from + step)))
      cells.push({ col, row, day, from, size: 3, use, now: day === data.today && data.nowH >= from && data.nowH < from + 3 })
    }
  }
  return { kind: 'days', cols, rows: 8, cells, rules, months: usageMonthSpans(days, 2), dayLabels, rowLabels: [0, 1, 2, 3].map(step => ({ row: step * 2, span: 2, hour: step * 6 })) }
}

/**
 * 1 年和全部的格子：一列一周，周一在最上面，一格一天。
 * @param {object} data 用量接口的回答。
 * @param {string} startDay 从哪天开始画。
 * @returns {object} 格子和轴。
 */
export function usageHeatWeekGrid(data, startDay) {
  const start = usageShiftDay(startDay, -usageWeekdayOf(startDay))
  const cols = Math.floor((usageNoon(data.today) - usageNoon(start)) / USAGE_CHART_DAY_MS / 7) + 1
  const cells = []
  const mondays = []
  for (let col = 0; col < cols; col += 1) {
    mondays.push(usageShiftDay(start, col * 7))
    for (let row = 0; row < 7; row += 1) {
      const day = usageShiftDay(start, col * 7 + row)
      if (day > data.today || day < startDay) continue
      cells.push({ col, row, day, from: 0, size: 24, use: usageDayUse(data, day), now: day === data.today })
    }
  }
  return { kind: 'weeks', cols, rows: 7, cells, rules: [], months: usageMonthSpans(mondays, 2), rowLabels: [0, 2, 4].map(row => ({ row, span: 2, weekday: row })) }
}

/**
 * 某个热力图范围的格子。
 * @param {object} data 用量接口的回答。
 * @param {'30' | '365' | 'all'} range 范围。
 * @returns {object} `usageHeatDayGrid` 或 `usageHeatWeekGrid` 的结果。
 */
export function usageHeatGridOf(data, range) {
  if (range === '30') return usageHeatDayGrid(data)
  return usageHeatWeekGrid(data, range === '365' ? usageShiftDay(data.today, -364) : (data.life.first ?? data.today))
}

/**
 * 分级线：有用量的值取 20、40、60、80 分位。
 * @param {number[]} values 画出来的所有格子在当前指标上的值。
 * @returns {number[]} 四条分级线；都没有用量时是空数组。
 */
export function usageHeatCuts(values) {
  const used = values.filter(value => value > 0)
  return used.length === 0 ? [] : [0.2, 0.4, 0.6, 0.8].map(p => usageQuantile(used, p))
}

/**
 * 热力图的列：第一列是纵轴，每条分隔线单占一列。
 * @param {{cols: number, rules: number[]}} grid 格子。
 * @returns {{template: string, lineOf: number[]}} `grid-template-columns` 的值和每一列的起始网格线。
 */
export function usageHeatTracks(grid) {
  const rules = new Set(grid.rules)
  const tracks = ['38px']
  const lineOf = []
  let line = 2
  for (let col = 0; col < grid.cols; col += 1) {
    if (rules.has(col)) {
      tracks.push('3px')
      line += 1
    }
    tracks.push('var(--cell)')
    lineOf.push(line)
    line += 1
  }
  return { template: tracks.join(' '), lineOf }
}

/**
 * 键盘在格子之间移动。
 * @param {Array<{col: number, row: number}>} cells 格子。
 * @param {number} index 现在在哪一格。
 * @param {string} key 按键。
 * @returns {number | null} 要去的格子；不处理这个键或那个位置没有格子时是 null。
 */
export function usageHeatMove(cells, index, key) {
  if (cells.length === 0) return null
  if (key === 'Home') return 0
  if (key === 'End') return cells.length - 1
  const offsets = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
  const offset = offsets[key]
  const here = cells[index]
  if (offset === undefined || here === undefined) return null
  const next = cells.findIndex(cell => cell.col === here.col + offset[0] && cell.row === here.row + offset[1])
  return next === -1 ? null : next
}

function usageRangeStart(data, range) {
  if (range === '30') return usageShiftDay(data.today, -29)
  if (range === '365') return usageShiftDay(data.today, -364)
  return data.life.first ?? data.today
}

/**
 * 范围里的日期，升序。合计保留零 Token 的请求，活跃日再按指标过滤。
 * @param {object} data 用量接口的回答。
 * @param {'30' | '365' | 'all'} range 范围。
 * @returns {string[]} 日期。
 */
function usageRecordedDays(data, range) {
  const start = usageRangeStart(data, range)
  return Object.keys(data.year).filter(day => day >= start && day <= data.today).sort()
}

export function usageRangeDays(data, range, metric = 'tokens', rate) {
  return usageRecordedDays(data, range).filter(day => usageUseValue(data.year[day], metric, rate) > 0)
}

/**
 * 范围的合计，只算最右边这一段。
 * @param {object} data 用量接口的回答。
 * @param {'30' | '365' | 'all'} range 范围。
 * @returns {{tokens: number, money: Record<string, number>, n: number}} 合计。
 */
export function usageRangeTotals(data, range) {
  return usageSumUse(usageRecordedDays(data, range).map(day => data.year[day]))
}

/**
 * 左侧汇总在所选范围的数字：「全部」是累计，其余范围来自接口的 `ranges`，窗口和图一致。
 * @param {object} data 用量接口的回答。
 * @param {string} range 范围。
 * @returns {{tokens: number, money: Record<string, number>, input: number, rd: number, wr: number, out: number, req: number, turns: number, sessions: number, tools: number, comp: number, retries: number}} 汇总字段，同 `data.life` 里的同名字段。
 */
export function usageRangeSummary(data, range) {
  return range === 'all' ? data.life : data.ranges[range]
}

/**
 * 热力图下面的数字。「连续」两项从今天往回算，不随范围变。
 * @param {object} data 用量接口的回答。
 * @param {'30' | '365' | 'all'} range 范围。
 * @returns {object} 活跃天数、连续、中位数、单日最高和最活跃的时段。
 */
export function usageRangeStats(data, range, metric = 'tokens', rate) {
  const days = usageRangeDays(data, range, metric, rate)
  const valueOf = use => usageUseValue(use, metric, rate)
  const values = days.map(day => valueOf(data.year[day]))
  const peak = values.reduce((best, value, i) => best === -1 || value > values[best] ? i : best, -1)
  let busy = { wd: null, hour: null }
  let top = 0
  const totals = new Map()
  const addHour = (wd, hour, use) => {
    const key = wd * 24 + hour
    const sum = (totals.get(key) ?? 0) + valueOf(use)
    totals.set(key, sum)
    if (sum > top) { top = sum; busy = { wd, hour } }
  }
  if (range === 'all') {
    // 超过小时明细保留期的数据也参与统计。
    for (const use of data.life.byHour ?? []) addHour(use.wd, use.hour, use)
    if (!data.life.byHour && metric === 'tokens') busy = { wd: data.life.busyWd, hour: data.life.busyHour }
  } else {
    for (const day of days) {
      const wd = usageWeekdayOf(day)
      for (const [hour, use] of Object.entries(data.recentHours?.[day] ?? {})) {
        addHour(wd, Number(hour), use)
      }
    }
  }
  return {
    activeDays: days.length,
    streak: data.life.streak,
    longest: data.life.longest,
    median: days.length === 0 ? null : usageQuantile(values, 0.5),
    converted: metric === 'c' && days.some(day => data.year[day].money?.USD > 0),
    peakDay: days[peak] ?? null,
    peakValue: values[peak] ?? 0,
    busyWd: busy.wd,
    busyHour: busy.hour,
  }
}

/** 未存档的一天不能补出一组全零的柱子和基线。 */
export function usageHasHours(data, day) {
  if (day < (data.hoursSince ?? usageShiftDay(data.today, -365))) return false
  const use = data.year[day]
  return !(use?.tokens > 0 || use?.n > 0) || data.recentHours?.[day] != null || data.hourlyOverrides?.[day] != null
}

/** 夏令时切换日由宿主给出实际发生的整点。重复小时加上时区偏移，便于选中后区分。 */
const USAGE_ZONE_FORMAT = new Intl.NumberFormat('en-US', { signDisplay: 'always', minimumIntegerDigits: 2 })
function usageDistinguishHours(actual) {
  return actual.map((slot, i) => {
    if (!Number.isFinite(slot.start) || slot.hour !== actual[i - 1]?.hour && slot.hour !== actual[i + 1]?.hour) return slot
    const minutes = (usageNoon(slot.day) + (slot.hour - 12) * 36e5 - slot.start) / 6e4 + (slot.minute ?? 0)
    const offset = `${USAGE_ZONE_FORMAT.format(Math.trunc(minutes / 60))}:${String(Math.abs(minutes) % 60).padStart(2, '0')}`
    return { ...slot, offset }
  })
}

function usageDaySlots(data, day) {
  const actual = data.hourlyOverrides?.[day]
  if (actual) return usageDistinguishHours(actual)
  return Array.from({ length: 24 }, (_, hour) => ({
    day,
    hour,
    use: usageHourUse(data, day, hour),
    future: day === data.today && hour > data.nowH,
    now: day === data.today && hour === data.nowH,
  }))
}

/**
 * 柱状图的柱子。
 * @param {object} data 用量接口的回答。
 * @param {'today' | '24h' | '7d' | 'day'} kind 窗口。
 * @param {string} end 窗口结束那天。
 * @returns {Array<{day: string, hour: number, use: object, future: boolean, now: boolean}>} 一小时一根。
 */
export function usageBarSlots(data, kind, end) {
  if (kind === '24h') {
    const actual = end === data.today ? data.slots24 : data.history24?.[end]
    if (actual) return usageDistinguishHours(actual)
  }
  if (kind === '7d') {
    return Array.from({ length: 7 }, (_, i) => usageDaySlots(data, usageShiftDay(end, i - 6))).flat()
  }
  const slots = usageDaySlots(data, end)
  if (kind !== '24h') return slots
  const last = slots.findLastIndex(slot => !slot.future && slot.hour <= data.nowH)
  let elapsed = slots.slice(0, last + 1)
  for (let back = 1; elapsed.length < 24; back++) elapsed = usageDaySlots(data, usageShiftDay(end, -back)).concat(elapsed)
  return elapsed.slice(-24)
}

/**
 * 基线：前几天里每天取同样窗口的累计，每个小时取中位数和 p25、p75。第一次使用之前的日子不算。
 * @param {object} data 用量接口的回答。
 * @param {'today' | '24h' | 'day'} kind 窗口。
 * @param {string} end 窗口结束那天。
 * @param {string} metric 指标（见 usageUseValue）。
 * @param {number} [rate] 汇率，金额折成人民币的指标要。
 * @returns {Array<{m: number|null, lo: number|null, hi: number|null, n: number}> | null} 每小时一个点；截至当前时段没有可比的日子时是 null。
 */
export function usageBaseline(data, kind, end, metric, rate) {
  const target = usageBarSlots(data, kind, end)
  const curves = []
  for (let back = 1; back <= data.baselineDays; back++) {
    const day = usageShiftDay(end, -back)
    const slots = usageBarSlots(data, kind, day)
    if (slots[0].day < (data.life.first ?? data.today)) break
    if (![...new Set(slots.map(slot => slot.day))].every(d => usageHasHours(data, d))) continue
    let sum = 0
    let next = 0
    // 与监控共用计价口径。累计到该小时末有过所选币种的记录才入样，明确零价也算。
    let eligible = metric === 'tokens' || metric === 'n'
    const add = use => {
      eligible ||= usageHasMetric(use, metric)
      sum += usageUseValue(use, metric, rate)
    }
    // 滚动窗口按经过的小时比较，日历日按本地时钟的同一小时末比较。
    curves.push(target.map((slot, index) => {
      if (kind === '24h') add(slots[index].use)
      else while (next < slots.length && slots[next].hour <= slot.hour) add(slots[next++].use)
      return eligible ? usageMetricSample(sum, metric) : null
    }))
  }
  const last = target.findLastIndex(slot => !slot.future)
  if (!curves.some(curve => curve[last] != null)) return null
  return target.map((_, index) => {
    const column = curves.map(curve => curve[index]).filter(value => value != null)
    const quantile = p => column.length ? usageMetricSample(usageQuantile(column, p), metric) : null
    return { n: column.length, m: quantile(.5), lo: quantile(.25), hi: quantile(.75) }
  })
}

/**
 * 高轴的最大值，取整到好读的数。
 * @param {number} value 实际的最大值。
 * @returns {number} 不小于它的整数倍。
 */
export function usageNiceMax(value) {
  if (!(value > 0)) return 1
  const unit = 10 ** Math.floor(Math.log10(value))
  // 次正规数下 10 的整数次幂可能下溢，至少给半高刻度保留一个非零单位。
  if (unit === 0) return 2 * Number.MIN_VALUE
  const step = [1, 1.5, 2, 3, 4, 5, 6, 8, 10].find(item => value <= item * unit * (1 + 1e-9)) ?? 10
  return step * unit
}

/**
 * 键盘在柱子之间移动。还没到的小时不能选。
 * @param {number} last 最后一根能选的柱子。
 * @param {number} index 现在在哪一根。
 * @param {string} key 按键。
 * @returns {number | null} 要去的柱子；不处理这个键或已经到头时是 null。
 */
export function usageBarMove(last, index, key) {
  if (key === 'Home') return 0
  if (key === 'End') return last
  if (key === 'ArrowLeft') return index > 0 ? index - 1 : null
  if (key === 'ArrowRight') return index < last ? index + 1 : null
  return null
}

/**
 * 柱状图要画的全部东西。7 天没有可靠的同期基线，只画柱子。
 * @param {object} data 用量接口的回答。
 * @param {'today' | '24h' | '7d' | 'day'} kind 窗口。
 * @param {string} end 窗口结束那天。
 * @param {string} metric 指标（见 usageUseValue）。
 * @param {number} [rate] 汇率，金额折成人民币的指标要。
 * @returns {object} 柱子、累计、基线、合计和高轴最大值。
 */
export function usageBarView(data, kind, end, metric, rate) {
  const slots = usageBarSlots(data, kind, end)
  const lines = kind !== '7d'
  const done = slots.filter(slot => !slot.future)
  const total = usageSumUse(done.map(slot => slot.use))
  const valueOf = use => usageUseValue(use, metric, rate)
  let run = 0
  const cum = slots.map((slot) => {
    if (slot.future) return null
    run += valueOf(slot.use)
    return run
  })
  const base = lines ? usageBaseline(data, kind, end, metric, rate) : null
  const peak = Math.max(
    0,
    ...done.map(slot => valueOf(slot.use)),
    ...(lines ? cum.filter(value => value !== null) : []),
    ...(base === null ? [] : base.filter(point => point.n).map(point => point.hi)),
  )
  const hitAny = done.some(slot => usageHitRate(slot.use) !== null)
  return { kind, end, metric, rate, slots: usageHourReadings(slots, total.money, rate), lines, total, cum, base, hitAny, top: usageNiceMax(peak), empty: peak === 0, last: done.length - 1 }
}

/**
 * 柱状图的横轴：一天的窗口每 3 小时写一次，过零点和 7 天每天的开头写日期并画一条竖线。
 * @param {object} view `usageBarView` 的结果。
 * @returns {{seps: number[], labels: Array<{index: number, kind: 'date' | 'hour' | 'minor', day: string, hour: number}>}} 竖线和标签都按第几根柱子算位置；`minor` 窄的时候不显示。
 */
export function usageBarAxis(view) {
  const seps = []
  const labels = []
  view.slots.forEach(({ day, hour }, index) => {
    const previous = view.slots[index - 1]
    // 本地零点可能不存在，也可能出现两次。只给日期切换后的第一根柱子标日期。
    if (previous?.day === day && previous.hour === hour) return
    const startsDay = (view.kind === '7d' || view.kind === '24h')
      && (previous ? previous.day !== day : view.kind === '7d' || hour === 0)
    if (startsDay) {
      if (index > 0) seps.push(index)
      labels.push({ index, kind: 'date', day, hour })
    } else if (view.kind === '7d') {
      if (hour === 12) labels.push({ index, kind: 'minor', day, hour })
    } else if (hour % 3 === 0) {
      labels.push({ index, kind: 'hour', day, hour })
    }
  })
  return { seps, labels }
}

/**
 * 缓存命中的点和线，坐标系 0–100，点落在每小时柱子的正中，纵向 0–100 对应命中率 0–100%。每个有请求的小时一个点；只有相邻两个小时都有请求时才在两点之间连线，没有请求（或还没到）的小时什么都不画。
 * @returns {{dots: Array<{index: number, left: number, top: number}>, line: string | null} | null} 没有任何点时是 null。
 */
function usageHitMarks(view) {
  const count = view.slots.length
  const dots = []
  const runs = []
  view.slots.forEach((slot, index) => {
    const rate = slot.future ? null : usageHitRate(slot.use)
    if (rate === null) return
    const dot = { index, left: (index + 0.5) / count * 100, top: 100 - rate * 100 }
    if (dots.at(-1)?.index === index - 1) runs.at(-1).push(dot)
    else runs.push([dot])
    dots.push(dot)
  })
  if (dots.length === 0) return null
  const linked = runs.filter(run => run.length > 1)
  const line = linked.length === 0 ? null : linked.map(run => run.map((dot, order) => `${order === 0 ? 'M' : 'L'}${dot.left.toFixed(3)} ${dot.top.toFixed(2)}`).join('')).join('')
  return { dots, line }
}

/**
 * 柱子的高度和线的路径，坐标系是 0–100。线的点落在这一小时结束的位置，所以从左下角的 0 出发。
 * @param {object} view `usageBarView` 的结果。
 * @returns {{heights: number[], hit: object|null, band: string|null, median: string|null, medianPoint: object|null, cum: string|null, dot: object|null}} 只有末小时有基线时用 medianPoint 表示该点及其分位区间。
 */
export function usageBarGeometry(view) {
  const count = view.slots.length
  const x = index => (index / count * 100).toFixed(3)
  const y = value => (100 - value / view.top * 100).toFixed(2)
  const heights = view.slots.map(slot => (slot.future ? 0 : usageUseValue(slot.use, view.metric, view.rate) / view.top * 100))
  const hit = usageHitMarks(view)
  if (!view.lines) return { heights, hit, band: null, median: null, medianPoint: null, cum: null, dot: null }
  // 缺样本的前缀不连到原点，分位带也从首个有效点开始闭合。
  const points = values => values.flatMap((value, index) => value == null ? [] : [`${x(index + 1)} ${y(value)}`])
  const line = values => (values[0] == null ? 'M' : 'M0 100L') + points(values).join('L')
  // 累计费用从首个有价小时起才有样本。只有末点时不补线，分位上下界重合时不画带。
  const valid = view.base?.filter(point => point.n > 0) ?? []
  const base = valid.length > 1 ? view.base : null
  const spread = valid.some(point => y(point.hi) !== y(point.lo))
  const single = valid.length === 1 ? valid[0] : null
  return {
    heights,
    hit,
    band: base === null || !spread ? null : `${line(base.map(point => point.hi))}L${points(base.map(point => point.lo)).reverse().join('L')}${base[0].n ? 'L0 100' : ''}Z`,
    median: base === null ? null : line(base.map(point => point.m)),
    medianPoint: single && {
      top: y(single.m),
      interval: spread ? { top: y(single.hi), bottom: (single.lo / view.top * 100).toFixed(2) } : null,
    },
    cum: line(view.cum),
    dot: { left: x(view.last + 1), top: y(view.cum[view.last]) },
  }
}

function usagePeakSlot(slots, valueOf) {
  return slots.reduce((best, slot) => (best === null || valueOf(slot.use) > valueOf(best.use) ? slot : best), null)
}

/**
 * 带符号的百分比，比基线高带加号，低带减号。
 * @param {number | null | undefined} value 比例，0.12 是高 12%。
 * @returns {string} 比如 `+12%`；没有值时是破折号。
 */
export function usageSigned(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return USAGE_SIGNED_FORMAT.format(value)
}

/**
 * 柱状图下面的数字，没有选中时。
 * @param {object} view `usageBarView` 的结果。
 * @returns {object} `lines` 为真时是累计和比中位数，否则是 7 天那一组。
 */
export function usageViewStats(view) {
  const valueOf = use => usageUseValue(use, view.metric, view.rate)
  const active = view.slots.filter(slot => !slot.future && valueOf(slot.use) > 0)
  const peak = usagePeakSlot(active, valueOf)
  const common = { tokens: view.total.tokens, cost: view.total.money, requests: view.total.n, activeHours: active.length, peak }
  if (!view.lines) {
    return {
      ...common,
      lines: false,
      activeDays: new Set(active.map(slot => slot.day)).size,
      medianHour: active.length === 0 ? null : usageQuantile(active.map(slot => valueOf(slot.use)), 0.5),
    }
  }
  const baseline = view.base?.[view.last]?.m
  const current = usageHasMetric(view.total, view.metric) ? usageMetricSample(view.cum[view.last], view.metric) : null
  return { ...common, lines: true, vsMedian: current != null && baseline > 0 ? current / baseline - 1 : null }
}

/**
 * 选中第二张图的一根柱子时的数字。
 * @param {object} view `usageBarView` 的结果。
 * @param {number} index 第几根。
 * @returns {object} 这一小时的用量、累计和占这一段的比例。
 */
export function usageHourStats(view, index) {
  const { use } = view.slots[index]
  const total = view.cum[view.last]
  return {
    tokens: use.tokens,
    cost: use.money,
    requests: use.n,
    cum: view.lines ? view.cum[index] : null,
    share: total > 0 && usageHasMetric(use, view.metric) ? usageUseValue(use, view.metric, view.rate) / total : null,
    hit: usageHitRate(use),
  }
}

/**
 * 选中一格或第一张图的一根柱子时的数字。
 * @param {object} data 用量接口的回答。
 * @param {{day: string, size: number, use: object}} pick 选中的是哪天、几小时、用量多少。
 * @param {string} range 第一张图的范围，用来算活跃日中位数。
 * @returns {object} `whole` 为真时选中的是一整天。
 */
export function usagePickStats(data, pick, range, metric = 'tokens', rate) {
  const common = { tokens: pick.use.tokens, cost: pick.use.money, requests: pick.use.n }
  const valueOf = use => usageUseValue(use, metric, rate)
  const day = usageDayUse(data, pick.day)
  const dayTotal = valueOf(day)
  const value = valueOf(pick.use)
  if (pick.size === 24) {
    const hours = usageDaySlots(data, pick.day).filter(slot => !slot.future && valueOf(slot.use) > 0)
    const active = usageRangeDays(data, range, metric, rate).map(d => valueOf(data.year[d]))
    const median = active.length === 0 ? null : usageQuantile(active, 0.5)
    return {
      ...common,
      whole: true,
      activeHours: usageHasHours(data, pick.day) ? hours.length : null,
      peak: usagePeakSlot(usageHourReadings(hours, day.money ?? {}, rate), valueOf),
      vsActiveMedian: value > 0 && median > 0 ? value / median - 1 : null,
    }
  }
  const base = usageBaseline(data, 'day', pick.day, metric, rate)
  const until = usageDaySlots(data, pick.day).findLastIndex(slot => !slot.future)
  const median = base?.[until]?.m
  return {
    ...common,
    whole: false,
    shareOfDay: dayTotal > 0 && usageHasMetric(pick.use, metric) ? value / dayTotal : null,
    dayTotal,
    dayTokens: day.tokens,
    hit: usageHitRate(pick.use),
    dayVsMedian: median > 0 && dayTotal > 0 ? usageMetricSample(dayTotal, metric) / median - 1 : null,
  }
}
