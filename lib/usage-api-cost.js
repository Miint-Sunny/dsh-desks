/**
 * 按官方 API 价算出这段时间的等价费用。
 * 选价顺序与用量页 lib/usage-config.js 的 priceFor 完全一致：
 * 1) 先按配置的 prices（正则按顺序首次命中）；
 * 2) 再套用 DeepSeek 默认人民币峰谷价等默认规则；
 * 3) 最后读取每日原厂查表锁或按 capabilityKeys 查询能力表原厂价。
 * 按币种分别合计、绝不换汇；未计价的模型单独列出；免费期模型按正式版标价计费并保留免费期截止日。
 * 另按提供商分组（`providers`，用量页「等价的 API 费用」表用）：每家一行、展开是各模型；「模型请求」只数主请求
 * （`kind` 为 main，没写 kind 的行也算），Token 和费用算这家全部的行（重试尝试、压缩也算钱）。
 * 由宿主统一计价，网页直接显示概览里的分组结果。
 */
import { officialPriceFor } from './model-settings/capabilities.js'
import { usagePriceKey } from './model-settings/capabilities-prices.js'
import { GENERATED_CAPABILITIES } from './model-settings/capabilities-generated.js'
import { holidaySet } from './usage-holidays.js'

export const lookupUsageCatalogPrice = (model, capabilities = GENERATED_CAPABILITIES) => officialPriceFor(model, capabilities)

/** DeepSeek 官方人民币价（元 / 百万 token：[输入, 缓存读取, 输出]），高峰时段按 on。经别家提供商、带中转站标记的 DeepSeek 模型也按这两条（正则）。其余模型查官方价目表。 */
export const DEFAULT_USAGE_PRICES = [
  { pattern: 'deepseek-v4-pro', cur: 'CNY', peak: true, off: [4.5, .15, 13.5], on: [9, .3, 27] },
  { pattern: 'deepseek.*flash', cur: 'CNY', peak: true, off: [1, .02, 4], on: [2, .04, 8] },
]

/** 默认高峰时段配置（北京时间工作日 9–12、14–18 时；法定节假日与 extraHolidays 全天闲时）。 */
export const DEFAULT_USAGE_PEAK = {
  timeZone: 'Asia/Shanghai',
  weekdays: [1, 2, 3, 4, 5],
  hours: [[9, 12], [14, 18]],
  extraHolidays: [],
}

const calendars = new Map()
const DAY_MINUTES = 24 * 60
const clockTimes = Array.from({ length: DAY_MINUTES }, (_, minute) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`)
// 9999 年之后 ISO 日期的写法不同，逐次交给 Intl。
const LAST_PLAIN_MINUTE = Date.UTC(9999, 11, 30) / 60000

/**
 * 分天、分小时的时区转换器。Intl 每次换算要几微秒，因此只用它取每个小时的时区偏移，其余直接计算。
 * 同一时区共用一个转换器，已取得的偏移跨请求保留。
 * @param {string} [timeZone] IANA 时区，省略时使用本机当前的时区。@returns {function(number): object} 日历字段。
 */
export function usageCalendar(timeZone) {
  // 本机时区在运行期间可能改变，不能按“未指定”缓存。
  const zone = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, shared = calendars.get(zone)
  if (shared !== undefined) return shared
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  function format(time) {
    const parts = Object.fromEntries(formatter.formatToParts(time).map(p => [p.type, p.value]))
    const day = `${parts.year}-${parts.month}-${parts.day}`
    return { day, month: day.slice(0, 7), hour: Number(parts.hour), wd: (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7, hm: `${parts.hour}:${parts.minute}` }
  }
  const offsetAt = minute => {
    const { day, hm } = format(minute * 60000)
    return Date.parse(`${day}T${hm}:00Z`) / 60000 - minute
  }
  const offsets = new Map(), days = new Map()
  function at(time) {
    const minute = Math.floor(time / 60000)
    if (!(minute < LAST_PLAIN_MINUTE)) return format(time)
    const hour = Math.floor(minute / 60)
    let offset = offsets.get(hour)
    if (offset === undefined) {
      // 首尾两分钟的偏移不同，说明这个小时内调整过时钟，里面的时间逐次换算。
      offset = offsetAt(hour * 60)
      if (offsetAt(hour * 60 + 59) !== offset) offset = null
      offsets.set(hour, offset)
    }
    if (offset === null) return format(time)
    const local = minute + offset, index = Math.floor(local / DAY_MINUTES), clock = local - index * DAY_MINUTES
    let date = days.get(index)
    if (date === undefined) {
      const day = new Date(index * DAY_MINUTES * 60000).toISOString().slice(0, 10)
      days.set(index, date = { day, month: day.slice(0, 7), wd: (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7 })
    }
    return { day: date.day, month: date.month, hour: Math.floor(clock / 60), wd: date.wd, hm: clockTimes[clock] }
  }
  // 时区来自配置，数量很少；反复修改配置时不一直保留。
  if (calendars.size >= 8) calendars.clear()
  calendars.set(zone, at)
  return at
}

/** 某个时刻是不是高峰时段的判断；法定节假日（内置表加 extraHolidays）全天闲时，缺合法时间戳时返回 false。 */
export function createPeakChecker(peak = DEFAULT_USAGE_PEAK) {
  const rule = peak ?? DEFAULT_USAGE_PEAK
  const at = usageCalendar(rule.timeZone ?? DEFAULT_USAGE_PEAK.timeZone)
  const holidays = holidaySet(rule.extraHolidays ?? [])
  const weekdays = Array.isArray(rule.weekdays) ? rule.weekdays : DEFAULT_USAGE_PEAK.weekdays
  const hours = Array.isArray(rule.hours) ? rule.hours : DEFAULT_USAGE_PEAK.hours
  return time => {
    if (typeof time !== 'number' || !Number.isFinite(time)) return false
    const b = at(time)
    return weekdays.includes((b.wd + 1) % 7) && !holidays.has(b.day) && hours.some(([from, to]) => b.hour >= from && b.hour < to)
  }
}

/**
 * 统一选价顺序：先配置的 prices（带编译好的 re，按顺序首次命中），再按 capabilityKeys 查统一能力数据的原厂价；都没有时 undefined。
 * @param {string | null | undefined} model 模型 ID。
 * @param {ReadonlyArray<object>} table 配置的 prices，带编译好的 re。
 * @param {object} [capabilities] 能力与价格数据集，默认 GENERATED_CAPABILITIES。
 * @param {number} [time] 请求发生的毫秒时间，用于按原始模型 ID 读取已持久化的每日单价。
 * @returns {{ cur: 'CNY' | 'USD', off: number[], on?: number[], peak?: boolean, tiers?: Array<[number, number[]]>, from?: string, source?: string, freeUntil?: string } | undefined}
 */
export function resolveUsagePrice(model, table, capabilities = GENERATED_CAPABILITIES, time) {
  return resolveUsagePriceRecord(model, table, capabilities, time)?.price
}

/** 用户价格、默认规则、已保存的原厂价与当前原厂价按同一顺序选用。规则始终使用当前配置。 */
export function resolveUsagePriceRecord(model, table, capabilities = GENERATED_CAPABILITIES, time, peakRule = DEFAULT_USAGE_PEAK, explicitPrices = true) {
  if (!model) return undefined
  const configured = table.find(item => item.re.test(model))
  if (configured) return { price: { ...configured, from: explicitPrices ? 'config' : 'default' }, peakRule }
  const fallback = DEFAULT_USAGE_PRICES.find(item => new RegExp(item.pattern).test(model))
  if (fallback) return { price: { ...fallback, from: 'default' }, peakRule }
  const key = usagePriceKey(model, time)
  const saved = key === undefined ? undefined : capabilities?.usagePrices?.[key]
  const official = saved ?? lookupUsageCatalogPrice(model, capabilities)
  if (official === undefined) return undefined
  const { rates, ...metadata } = official
  return { price: { ...metadata, off: rates }, peakRule }
}

/** 一次请求用的那一档：输入（含缓存读取和写入）超过档位起点时整次按那一档，取起点最大的一档。 */
export function apiCostTierRates(tiers, base, prompt) {
  if (!Array.isArray(tiers) || tiers.length === 0) return base
  let chosen = base
  for (const [size, rates] of tiers) {
    if (prompt > size) chosen = rates
  }
  return chosen
}

// 同一次统计共用查价结果和峰谷日历。分项保留选中的价格来源，不再按模型重查一次。
export function createUsagePricer(prices, peakRule, capabilities, explicitPrices) {
  const table = prices.map(p => p.re instanceof RegExp ? p : { ...p, re: new RegExp(p.pattern) })
  // 同一模型在同一 UTC 日期内单价相同。
  const cache = new Map()
  let checkPeak
  return row => {
    const model = row.m || '', day = Math.floor(row.t / 86400e3)
    let prices = cache.get(model)
    if (prices === undefined) cache.set(model, prices = new Map())
    if (!prices.has(day)) prices.set(day, resolveUsagePriceRecord(row.m, table, capabilities, row.t, peakRule, explicitPrices)?.price)
    const price = prices.get(day)
    const peak = !!price?.peak && (checkPeak ??= createPeakChecker(peakRule))(row.t)
    const off = price?.off ?? [0, 0, 0]
    const rates = apiCostTierRates(price?.tiers, peak ? price.on : off, row.prompt ?? row.input + row.rd + row.wr)
    const costIn = (row.input * rates[0] + row.wr * (rates[3] ?? rates[0])) / 1e6
    const costRd = row.rd * rates[1] / 1e6, costOut = row.out * rates[2] / 1e6
    const c = costIn + costRd + costOut
    const shift = peak ? c - (row.input * off[0] + row.wr * (off[3] ?? off[0]) + row.rd * off[1] + row.out * off[2]) / 1e6 : 0
    const saved = row.rd * (rates[0] - rates[1]) / 1e6
    const missX = (row.input * (rates[0] - rates[1]) + row.wr * ((rates[3] ?? rates[0]) - rates[1])) / 1e6
    return { ...row, price, peak, cur: price?.cur ?? null, costIn, costRd, costOut, c, saved, missX, shift }
  }
}

function apiCostEmptyTokens() {
  return { input: 0, rd: 0, wr: 0, out: 0, total: 0 }
}

/** 按提供商、按模型累计的计数：全部行数、主请求数和 token。 */
function apiCostCounts() {
  return { requests: 0, mainRequests: 0, tokens: apiCostEmptyTokens() }
}

function apiCostCountsAdd(counts, isMain, input, rd, wr, out) {
  counts.requests++
  if (isMain) counts.mainRequests++
  apiCostAddTokens(counts.tokens, input, rd, wr, out)
}

/** 没有提供商 ID 的行归到 provider 为 null 的那一组，排在最后。 */
const apiCostProviderOf = row => (typeof row.p === 'string' && row.p !== '' ? row.p : null)
function apiCostByRequestsDesc(a, b) {
  return b.mainRequests - a.mainRequests || b.requests - a.requests || (a.model ?? '').localeCompare(b.model ?? '')
}

function apiCostAddTokens(target, input, rd, wr, out) {
  target.input += input
  target.rd += rd
  target.wr += wr
  target.out += out
  target.total += input + rd + wr + out
}

/**
 * 把计过价的行按模型和提供商汇总，分币种合计、不换汇。概览已经为全部请求计价，近期窗口用同一批金额。
 * @param {ReadonlyArray<object>} rows createUsagePricer 算过的行。
 * 行的 `kind` 是 `main`（或没写）时算一次「模型请求」；重试尝试（attempt）和压缩（compaction）的行只进 Token 和费用。
 * @returns {{
 *   totals: Record<string, number>,
 *   models: Array<{ model: string, requests: number, mainRequests: number, tokens: Tokens, cur: 'USD' | 'CNY', cost: number, costIn: number, costRd: number, costOut: number, from: string, source?: string, freeUntil?: string }>,
 *   unpriced: Array<{ model: string | null, requests: number, mainRequests: number, tokens: Tokens }>,
 *   unpricedModels: string[],
 *   freePeriodModels: Array<{ model: string, freeUntil: string, cur: 'USD' | 'CNY', cost: number, source?: string }>,
 *   providers: Array<{
 *     provider: string | null,
 *     requests: number,
 *     mainRequests: number,
 *     tokens: Tokens,
 *     totals: Record<string, number>,
 *     models: Array<{ model: string, requests: number, mainRequests: number, tokens: Tokens, cur: 'USD' | 'CNY', cost: number, from: string, source?: string, freeUntil?: string }>,
 *     unpriced: Array<{ model: string | null, requests: number, mainRequests: number, tokens: Tokens }>,
 *   }>,
 *   requests: number,
 *   mainRequests: number,
 *   pricedRequests: number,
 *   unpricedRequests: number,
 * }} 分币种等价 API 费用合计、按模型明细、未计价模型清单、免费期提示和按提供商的分组（按模型请求数从多到少，展开的模型一样）。
 * `Tokens` 是 `{ input, rd, wr, out, total }`。合计行的模型请求数和 Token 是全部行的和，含未计价的和没有模型名的行。
 * `providers` 里各家的 `totals` 加起来等于顶层的 `totals`。
 */
export function groupPricedApiCost(rows) {
  const totalsMap = new Map()
  const pricedByModel = new Map()
  const unpricedByModel = new Map()
  const byProvider = new Map()
  let requests = 0
  let mainRequests = 0
  let pricedRequests = 0
  let unpricedRequests = 0

  for (const row of rows) {
    const { input, rd, wr, out, price, costIn, costRd, costOut, c: cost } = row
    const isMain = row.kind == null || row.kind === 'main'
    requests++
    if (isMain) mainRequests++
    const model = typeof row.m === 'string' ? row.m : ''
    const provider = apiCostProviderOf(row)
    let group = byProvider.get(provider)
    if (!group) {
      group = { provider, ...apiCostCounts(), totals: {}, models: new Map(), unpriced: new Map() }
      byProvider.set(provider, group)
    }
    apiCostCountsAdd(group, isMain, input, rd, wr, out)

    if (price === undefined) {
      unpricedRequests++
      for (const [bucket, key] of [[unpricedByModel, model], [group.unpriced, model]]) {
        let entry = bucket.get(key)
        if (!entry) {
          entry = { model: model || null, ...apiCostCounts() }
          bucket.set(key, entry)
        }
        apiCostCountsAdd(entry, isMain, input, rd, wr, out)
      }
      continue
    }

    pricedRequests++
    totalsMap.set(price.cur, (totalsMap.get(price.cur) ?? 0) + cost)
    group.totals[price.cur] = (group.totals[price.cur] ?? 0) + cost
    const modelCurrency = `${model}\u0000${price.cur}`
    let entry = pricedByModel.get(modelCurrency)
    if (!entry) {
      entry = {
        model,
        ...apiCostCounts(),
        cur: price.cur,
        cost: 0,
        costIn: 0,
        costRd: 0,
        costOut: 0,
        from: price.from,
        ...(price.source ? { source: price.source } : {}),
        ...(price.freeUntil ? { freeUntil: price.freeUntil } : {}),
      }
      pricedByModel.set(modelCurrency, entry)
    }
    apiCostCountsAdd(entry, isMain, input, rd, wr, out)
    entry.costIn += costIn
    entry.costRd += costRd
    entry.costOut += costOut
    entry.cost += cost
    let own = group.models.get(modelCurrency)
    if (!own) {
      own = {
        model,
        ...apiCostCounts(),
        cur: price.cur,
        cost: 0,
        from: price.from,
        ...(price.source ? { source: price.source } : {}),
        ...(price.freeUntil ? { freeUntil: price.freeUntil } : {}),
      }
      group.models.set(modelCurrency, own)
    }
    apiCostCountsAdd(own, isMain, input, rd, wr, out)
    own.cost += cost
  }

  const totals = Object.fromEntries([...totalsMap.entries()].sort(([a], [b]) => a.localeCompare(b)))
  const models = [...pricedByModel.values()].sort((a, b) => b.cost - a.cost || b.tokens.total - a.tokens.total || a.model.localeCompare(b.model))
  const unpriced = [...unpricedByModel.values()].sort((a, b) => b.tokens.total - a.tokens.total || (a.model ?? '').localeCompare(b.model ?? ''))
  const providers = [...byProvider.values()]
    .map(group => ({
      provider: group.provider,
      requests: group.requests,
      mainRequests: group.mainRequests,
      tokens: group.tokens,
      totals: Object.fromEntries(Object.entries(group.totals).sort(([a], [b]) => a.localeCompare(b))),
      models: [...group.models.values()].sort(apiCostByRequestsDesc),
      unpriced: [...group.unpriced.values()].sort(apiCostByRequestsDesc),
    }))
    .sort((a, b) => b.mainRequests - a.mainRequests || b.requests - a.requests || Number(a.provider === null) - Number(b.provider === null) || (a.provider ?? '').localeCompare(b.provider ?? ''))
  const unpricedModels = [...unpricedByModel.keys()].filter(Boolean).sort()
  const freePeriodModels = models
    .filter(item => item.freeUntil !== undefined)
    .map(item => ({
      model: item.model,
      freeUntil: item.freeUntil,
      cur: item.cur,
      cost: item.cost,
      ...(item.source ? { source: item.source } : {}),
    }))
    .sort((a, b) => a.model.localeCompare(b.model))

  return {
    totals,
    models,
    unpriced,
    unpricedModels,
    freePeriodModels,
    providers,
    requests,
    mainRequests,
    pricedRequests,
    unpricedRequests,
  }
}
