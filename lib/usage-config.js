/**
 * 用量统计配置与查询时计价；缺失配置用默认值，损坏配置拒绝加载。
 * 价格优先匹配用户当前配置，然后套用默认规则，最后读取每日原厂查表锁或能力表中的原厂价。
 */
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { GENERATED_CAPABILITIES } from './model-settings/capabilities-generated.js'
import { capabilityPriceDay } from './model-settings/capabilities-prices.js'
import { DEFAULT_USAGE_PEAK, DEFAULT_USAGE_PRICES, apiCostTierRates, createPeakChecker, resolveUsagePriceRecord, usageCalendar } from './usage-api-cost.js'

export { usageCalendar as calendar, resolveUsagePrice as priceFor } from './usage-api-cost.js'

const fail = field => { throw new Error(`usage config: invalid ${field}`) }
function object(value, field) { if (!value || typeof value !== 'object' || Array.isArray(value)) fail(field) }
function zone(value) { if (typeof value !== 'string' || !value) fail('timeZone'); try { new Intl.DateTimeFormat('en', { timeZone: value }).format(0) } catch { fail('timeZone') } }
function pattern(value, field) { if (typeof value !== 'string' || !value) fail(field); try { new RegExp(value) } catch { fail(field) } }
function price(value) { return Array.isArray(value) && (value.length === 3 || value.length === 4) && value.every(x => Number.isFinite(x) && x >= 0) }

/** 校验配置并补默认字段。@param {unknown} value JSON 对象。@returns {object} 可序列化的配置。 */
export function parseUsageConfig(value = {}) {
  object(value, 'object')
  const defaults = { baselineDays: 14, zThreshold: 3, anomalyMinShare: .05, minRequestsPerDay: 5, missHitBelow: .5, missPromptAbove: 2000, recentDays: 30, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, prices: DEFAULT_USAGE_PRICES, peak: DEFAULT_USAGE_PEAK, groups: [{ id: 'whale', preset: '^whale' }], wakeGroup: 'whale' }
  // 已经不起作用的字段：老配置里还写着也不报错，值是什么都不看，也不留在配置里。usdCny（美元折人民币的写死汇率）feat#338 补充起去掉，金额一律是所用价格自己币种的数。
  const retired = new Set(['usdCny'])
  for (const key of Object.keys(value)) if (!Object.hasOwn(defaults, key) && !retired.has(key)) fail(key)
  const c = structuredClone({ ...defaults, ...Object.fromEntries(Object.entries(value).filter(([key]) => !retired.has(key))) })
  if (Object.hasOwn(value, 'prices')) {
    EXPLICIT_USAGE_PRICES.add(c)
    Object.defineProperty(c, EXPLICIT_USAGE_PRICES_MARKER, { value: true })
  }
  for (const key of ['baselineDays', 'minRequestsPerDay', 'recentDays']) if (!Number.isSafeInteger(c[key]) || c[key] < 1) fail(key)
  if (!Number.isFinite(c.zThreshold) || c.zThreshold <= 0) fail('zThreshold')
  if (!Number.isFinite(c.missPromptAbove) || c.missPromptAbove < 0) fail('missPromptAbove')
  if (!Number.isFinite(c.missHitBelow) || c.missHitBelow < 0 || c.missHitBelow > 1) fail('missHitBelow')
  if (!Number.isFinite(c.anomalyMinShare) || c.anomalyMinShare < 0 || c.anomalyMinShare > 1) fail('anomalyMinShare')
  zone(c.timeZone)
  object(c.peak, 'peak'); zone(c.peak.timeZone)
  // peak 是整对象替换，老配置没写 extraHolidays 时补空数组，其余三个字段照旧必填。
  if (c.peak.extraHolidays === undefined) c.peak.extraHolidays = []
  if (!Array.isArray(c.peak.extraHolidays) || !c.peak.extraHolidays.every(x => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x) && !Number.isNaN(Date.parse(`${x}T00:00:00Z`)) && new Date(`${x}T00:00:00Z`).toISOString().slice(0, 10) === x)) fail('peak.extraHolidays')
  if (!Array.isArray(c.peak.weekdays) || !c.peak.weekdays.every(x => Number.isInteger(x) && x >= 0 && x <= 6)) fail('peak.weekdays')
  if (!Array.isArray(c.peak.hours) || !c.peak.hours.every(x => Array.isArray(x) && x.length === 2 && x.every(Number.isInteger) && x[0] >= 0 && x[1] <= 24 && x[0] < x[1])) fail('peak.hours')
  if (!Array.isArray(c.prices)) fail('prices')
  for (const p of c.prices) {
    object(p, 'prices'); pattern(p.pattern, 'prices.pattern')
    if (!['CNY', 'USD'].includes(p.cur) || !price(p.off) || p.peak !== undefined && typeof p.peak !== 'boolean' || p.peak && !price(p.on)) fail('prices')
  }
  if (!Array.isArray(c.groups)) fail('groups')
  const ids = new Set(['all', 'other'])
  for (const g of c.groups) {
    object(g, 'groups')
    if (typeof g.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(g.id) || ids.has(g.id)) fail('groups.id')
    ids.add(g.id); pattern(g.preset, 'groups.preset')
  }
  if (typeof c.wakeGroup !== 'string' || !c.groups.some(g => g.id === c.wakeGroup)) fail('wakeGroup')
  return c
}

const USAGE_CONFIG_CACHE = new Map()
const DEFAULT_USAGE_CONFIG_CACHE = new Map()
const MAX_USAGE_CONFIG_CACHE = 32
const EXPLICIT_USAGE_PRICES = new WeakSet()
const EXPLICIT_USAGE_PRICES_MARKER = Symbol.for('dsh-workbench.usage.explicitPrices')

/** 读取 usage.json；只有 ENOENT 使用默认值。按文件元数据与当前默认时区缓存已校验配置。@param {string} dir 工作台数据目录。@returns {object} 已校验配置。 */
export function readUsageConfig(dir) {
  const filePath = join(dir, 'usage.json')
  const defaultTz = Intl.DateTimeFormat().resolvedOptions().timeZone
  let info
  try {
    info = statSync(filePath, { bigint: true })
  } catch (e) {
    USAGE_CONFIG_CACHE.delete(filePath)
    if (e.code === 'ENOENT') {
      if (!DEFAULT_USAGE_CONFIG_CACHE.has(defaultTz)) {
        if (DEFAULT_USAGE_CONFIG_CACHE.size >= MAX_USAGE_CONFIG_CACHE) DEFAULT_USAGE_CONFIG_CACHE.clear()
        DEFAULT_USAGE_CONFIG_CACHE.set(defaultTz, parseUsageConfig())
      }
      return DEFAULT_USAGE_CONFIG_CACHE.get(defaultTz)
    }
    throw e
  }
  const stamp = `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}:${defaultTz}`
  const hit = USAGE_CONFIG_CACHE.get(filePath)
  if (hit !== undefined && hit.stamp === stamp) return hit.value
  const text = readFileSync(filePath, 'utf8')
  const parsed = JSON.parse(text)
  const value = parseUsageConfig(parsed)
  if (Object.hasOwn(parsed, 'prices')) {
    EXPLICIT_USAGE_PRICES.add(value)
    Object.defineProperty(value, EXPLICIT_USAGE_PRICES_MARKER, { value: true })
  }
  if (USAGE_CONFIG_CACHE.size >= MAX_USAGE_CONFIG_CACHE) USAGE_CONFIG_CACHE.clear()
  USAGE_CONFIG_CACHE.set(filePath, { stamp, value })
  return value
}

/** 是否由用户显式写了 prices，而非工作台提供的默认 DeepSeek 价格。 */
export function hasExplicitUsagePrices(config) { return EXPLICIT_USAGE_PRICES.has(config) || config?.[EXPLICIT_USAGE_PRICES_MARKER] === true }

/**
 * 现在是不是高峰时段，这个状态什么时候结束。IANA 时区的偏移都是 15 分钟的整数倍，所以每 15 分钟看一次。
 * @param {number} now 毫秒时间。
 * @param {object} config 校验过的配置。
 * @returns {{peak: boolean, until: number | null}} until 是状态变化的毫秒时间，14 天内不变时是 null。
 */
export function peakPeriod(now, config) {
  const isPeak = createPeakChecker(config.peak), peak = isPeak(now), step = 15 * 60000, end = now + 14 * 86400000
  for (let time = (Math.floor(now / step) + 1) * step; time <= end; time += step) {
    if (isPeak(time) !== peak) return { peak, until: time }
  }
  return { peak, until: null }
}

/** 按配置顺序计价，不改摘要。每行带 `cur`（所用价格的币种，没计价时 null），金额（c、costIn、costRd、costOut、saved、missX、shift）都是所用价格自己币种的数，不折算。法定节假日（内置表加 extraHolidays）在 peak.timeZone 下全天闲时，调休上班的周六日不被表收进去、照常闲时。缓存写入有单独标价（第四位）时按它，否则按输入价；有长上下文档位的按 prompt（缺省是 input + rd + wr）选档。@param {object[]} rows 原始请求数值。@param {object} config 已校验配置。@param {object} [capabilities] 能力与价格数据集，默认 GENERATED_CAPABILITIES。@returns {object} 带费用的行和未计价的模型。 */
export function priceRows(rows, config, capabilities = GENERATED_CAPABILITIES) {
  const table = config.prices.map(p => ({ ...p, re: new RegExp(p.pattern) }))
  const missing = new Set(), prices = new Map(), peakRules = new Map()
  return { rows: rows.map(row => {
    const priceKey = `${row.m || ''}\u0000${capabilityPriceDay(row.t) ?? ''}`
    if (!prices.has(priceKey)) prices.set(priceKey, resolveUsagePriceRecord(row.m, table, capabilities, row.t, config.peak, hasExplicitUsagePrices(config)))
    const record = prices.get(priceKey), pr = record?.price
    const ruleKey = JSON.stringify(record?.peakRule ?? config.peak)
    if (!peakRules.has(ruleKey)) peakRules.set(ruleKey, createPeakChecker(record?.peakRule ?? config.peak))
    const peak = peakRules.get(ruleKey)(row.t)
    const base = pr ? pr.peak && peak ? pr.on : pr.off : [0, 0, 0]
    const tab = pr ? apiCostTierRates(pr.tiers, base, row.prompt ?? row.input + row.rd + row.wr) : base
    if (!pr) missing.add(row.m || null)
    const costIn = (row.input * tab[0] + row.wr * (tab[3] ?? tab[0])) / 1e6, costRd = row.rd * tab[1] / 1e6, costOut = row.out * tab[2] / 1e6
    const off = pr?.off ?? [0, 0, 0]
    const shift = pr?.peak && peak ? costIn + costRd + costOut - (row.input * off[0] + row.wr * (off[3] ?? off[0]) + row.rd * off[1] + row.out * off[2]) / 1e6 : 0
    return { ...row, peak, cur: pr?.cur ?? null, costIn, costRd, costOut, c: costIn + costRd + costOut, saved: row.rd * (tab[0] - tab[1]) / 1e6, missX: (row.input * (tab[0] - tab[1]) + row.wr * ((tab[3] ?? tab[0]) - tab[1])) / 1e6, shift }
  }), priceMissing: [...missing].sort() }
}
