/** 原厂价格校验和按原始请求模型 ID 生成的每日锁价键，宿主与用量计价共用。 */

const CAPABILITY_PRICE_FIELDS = new Set(['cur', 'rates', 'tiers', 'from', 'source', 'freeUntil'])
const capabilityPriceRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value)
const capabilityPriceTuple = value => Array.isArray(value) && (value.length === 3 || value.length === 4)
  && value.every(rate => typeof rate === 'number' && Number.isFinite(rate) && rate >= 0)
const capabilityPriceDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value

/** 一个已归一的原厂价格是否合法，历史记录和能力表使用相同字段约束。 */
export function isValidCapabilityPrice(value) {
  if (!capabilityPriceRecord(value) || Object.keys(value).some(key => !CAPABILITY_PRICE_FIELDS.has(key))) return false
  if (!['USD', 'CNY'].includes(value.cur) || !capabilityPriceTuple(value.rates)) return false
  if (typeof value.from !== 'string' || value.from.length === 0) return false
  if (value.source !== undefined && (typeof value.source !== 'string' || value.source.length === 0)) return false
  if (value.freeUntil !== undefined && !capabilityPriceDate(value.freeUntil)) return false
  if (value.tiers === undefined) return true
  if (!Array.isArray(value.tiers) || value.tiers.length === 0) return false
  let previous = 0
  for (const tier of value.tiers) {
    if (!Array.isArray(tier) || tier.length !== 2) return false
    const [size, rates] = tier
    if (!Number.isSafeInteger(size) || size <= previous || !capabilityPriceTuple(rates)) return false
    previous = size
  }
  return true
}

/** 合法毫秒时间对应的 UTC 日期。 */
export function capabilityPriceDay(time) {
  if (typeof time !== 'number' || !Number.isFinite(time)) return undefined
  const date = new Date(time)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString().slice(0, 10)
}

/** 锁价只认请求中原始模型 ID，保留大小写、提供商前缀和所有变体标记。 */
export function usagePriceKey(model, time) {
  const day = capabilityPriceDay(time)
  return day !== undefined && typeof model === 'string' && model.trim() !== '' ? `${day}\u0000${model}` : undefined
}
