/**
 * 按官方 API 价列出一段时间内用量等价 API 费用的纯函数（feat#338）：
 * 选价顺序与用量页 lib/usage-config.js 的 priceFor 完全一致：
 * 1) 先按配置的 prices（正则按顺序首次命中）；
 * 2) 再套用 DeepSeek 默认人民币峰谷价等默认规则；
 * 3) 最后读取每日原厂查表锁或按 capabilityKeys 查询能力表原厂价。
 * 按币种分别合计、绝不换汇；未计价的模型单独列出；免费期模型按正式版标价计费并保留免费期截止日。
 * 另按提供商分组（`providers`，用量页「等价的 API 费用」表用）：每家一行、展开是各模型；「模型请求」只数主请求
 * （`kind` 为 main，没写 kind 的行也算），Token 和费用算这家全部的行（重试尝试、压缩也算钱）。
 * 无 Node 依赖，拼进浏览器包 lib/client.js（整包与「用量」小包）。
 */
import { officialPriceFor } from './model-settings/capabilities.js'
export function lookupUsageCatalogPrice(model, capabilities = GENERATED_CAPABILITIES) {
  return officialPriceFor(model, capabilities)
}
import { capabilityPriceDay, usagePriceKey } from './model-settings/capabilities-prices.js'
import { GENERATED_CAPABILITIES } from './model-settings/capabilities-generated.js'
import { holidaySet } from './usage-holidays.js'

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

/** 创建分天、分小时的时区转换器。@param {string} timeZone IANA 时区。@returns {function(number): object} 日历字段。 */
export function usageCalendar(timeZone) {
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const cache = new Map()
  return time => {
    const minute = Math.floor(time / 60000)
    if (cache.has(minute)) return cache.get(minute)
    const parts = Object.fromEntries(formatter.formatToParts(time).map(p => [p.type, p.value]))
    const day = `${parts.year}-${parts.month}-${parts.day}`
    const result = { day, month: day.slice(0, 7), hour: Number(parts.hour), wd: (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7, hm: `${parts.hour}:${parts.minute}` }
    cache.set(minute, result)
    return result
  }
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

function apiCostNonNeg(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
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
 * 列出一段时间内一组用量行的等价 API 费用（纯函数，不改原数组，分币种合计、不换汇）。
 * 选价顺序与用量页 priceFor 相同：当前配置、默认规则、每日锁定或能力表原厂价。
 *
 * @param {ReadonlyArray<{ m?: string | null, input?: number, rd?: number, wr?: number, out?: number, prompt?: number, t?: number, p?: string | null }>} rows 用量行（字段与 usage-digest.js 一致；缺省的 token 字段按 0，缺省的 prompt 按 input + rd + wr）。
 * @param {{ capabilities?: object, config?: { prices?: ReadonlyArray<object>, peak?: object }, prices?: ReadonlyArray<object>, peak?: object, from?: number, to?: number, providers?: ReadonlyArray<string> }} [options]
 *   - `capabilities`：能力与原厂价格数据集（可传 `/api/dsh-workbench.model-capabilities` 返回的实时/缓存数据，省略时用随包 `GENERATED_CAPABILITIES`）。
 *   - `config`：可选的用量配置对象（`parseUsageConfig` / `readUsageConfig` 返回值）；提供时默认取其中的 `prices` 与 `peak`。
 *   - `prices`：可选的正则价目表覆盖（优先于 `config.prices`，省略时默认 `DEFAULT_USAGE_PRICES`，即 DeepSeek 官方人民币峰/闲价；显式传 `[]` 时使用默认规则与原厂价）。
 *   - `peak`：可选的高峰时段规则覆盖（优先于 `config.peak`，省略时默认 `DEFAULT_USAGE_PEAK` + 中国法定节假日表）。
 *   - `from` / `to`：可选毫秒时间戳闭区间 `[from, to]`；提供任一端时，跳过缺少合法时间戳 `t` 的行。
 *   - `providers`：可选提供商 ID 列表；提供时仅计入 `row.p` 在该列表内的行。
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
export function equivalentApiCost(rows, options = {}) {
  const dataset = options?.capabilities ?? GENERATED_CAPABILITIES
  const rawPrices = options?.prices ?? options?.config?.prices ?? DEFAULT_USAGE_PRICES
  const table = (Array.isArray(rawPrices) ? rawPrices : []).map(p => (p.re instanceof RegExp ? p : { ...p, re: new RegExp(p.pattern) }))
  const hasFrom = typeof options?.from === 'number' && Number.isFinite(options.from)
  const hasTo = typeof options?.to === 'number' && Number.isFinite(options.to)
  const providerSet = Array.isArray(options?.providers) ? new Set(options.providers) : null

  const priceCache = new Map()
  let checkPeak
  const totalsMap = new Map()
  const pricedByModel = new Map()
  const unpricedByModel = new Map()
  const byProvider = new Map()
  let requests = 0
  let mainRequests = 0
  let pricedRequests = 0
  let unpricedRequests = 0

  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue
    if (hasFrom || hasTo) {
      if (typeof row.t !== 'number' || !Number.isFinite(row.t)) continue
      if (hasFrom && row.t < options.from) continue
      if (hasTo && row.t > options.to) continue
    }
    if (providerSet !== null && !providerSet.has(row.p)) continue

    const isMain = row.kind == null || row.kind === 'main'
    requests++
    if (isMain) mainRequests++
    const input = apiCostNonNeg(row.input)
    const rd = apiCostNonNeg(row.rd)
    const wr = apiCostNonNeg(row.wr)
    const out = apiCostNonNeg(row.out)
    const prompt = typeof row.prompt === 'number' && Number.isFinite(row.prompt) && row.prompt >= 0
      ? row.prompt
      : input + rd + wr
    const model = typeof row.m === 'string' ? row.m : ''
    const provider = apiCostProviderOf(row)
    let group = byProvider.get(provider)
    if (!group) {
      group = { provider, ...apiCostCounts(), totals: {}, models: new Map(), unpriced: new Map() }
      byProvider.set(provider, group)
    }
    apiCostCountsAdd(group, isMain, input, rd, wr, out)

    const cacheKey = `${model}\u0000${capabilityPriceDay(row.t) ?? ''}`
    if (!priceCache.has(cacheKey)) priceCache.set(cacheKey, resolveUsagePriceRecord(model, table, dataset, row.t,
      options?.peak ?? options?.config?.peak ?? DEFAULT_USAGE_PEAK,
      options?.explicitPrices ?? (options?.config?.[Symbol.for('dsh-workbench.usage.explicitPrices')] === true || Object.hasOwn(options, 'prices'))))
    const record = priceCache.get(cacheKey)
    const price = record?.price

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
    // 一次统计共用一套峰谷规则，不分时段的价格无需查询日历。
    if (price.peak) checkPeak ??= createPeakChecker(record.peakRule)
    const base = price.peak && checkPeak(row.t) ? price.on : price.off
    const rates = apiCostTierRates(price.tiers, base, prompt)
    const costIn = (input * rates[0] + wr * (rates[3] ?? rates[0])) / 1e6
    const costRd = (rd * rates[1]) / 1e6
    const costOut = (out * rates[2]) / 1e6
    const cost = costIn + costRd + costOut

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
