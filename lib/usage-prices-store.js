/** 每日原始模型 ID 的原厂查表结果。配置价格和默认规则永远不写入这里。 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isPlainObject, writeJsonConfig } from './data-dir.js'
import { readActiveCapabilities } from './model-settings/capabilities-store.js'
import { lookupUsageCatalogPrice } from './usage-api-cost.js'
import { capabilityPriceDay, isValidCapabilityPrice, usagePriceKey } from './model-settings/capabilities-prices.js'
import { readDigestRows } from './usage-store.js'

export const USAGE_PRICES_FILE = 'usage-prices.json'
export const UNPRICED = null

const validDay = day => typeof day === 'string'
  && /^\d{4}-\d{2}-\d{2}$/u.test(day)
  && capabilityPriceDay(Date.parse(`${day}T00:00:00Z`)) === day

export function readUsagePriceState(dir) {
  if (typeof dir !== 'string' || dir.length === 0) return { version: 2, prices: {}, corruptDates: [], estimatedDates: [] }
  try {
    const raw = JSON.parse(readFileSync(join(dir, USAGE_PRICES_FILE), 'utf8'))
    if (!isPlainObject(raw) || raw.version !== 2 || !isPlainObject(raw.prices)
      || Object.keys(raw).some(key => !['version', 'prices', 'estimatedDates'].includes(key))
      || (raw.estimatedDates !== undefined && !Array.isArray(raw.estimatedDates))) return undefined
    const prices = {}
    const corruptDates = new Set()
    const estimatedDates = new Set()
    for (const day of raw.estimatedDates ?? []) {
      if (validDay(day)) estimatedDates.add(day)
      else corruptDates.add('未知日期')
    }
    for (const [key, value] of Object.entries(raw.prices)) {
      const day = key.slice(0, 10)
      if (!/^\d{4}-\d{2}-\d{2}\u0000.+$/u.test(key) || !validDay(day)) {
        corruptDates.add('未知日期')
      } else if (value === UNPRICED || isValidCapabilityPrice(value)) {
        prices[key] = value
      } else {
        corruptDates.add(day)
      }
    }
    return { version: 2, prices, corruptDates: [...corruptDates], estimatedDates: [...estimatedDates] }
  } catch (error) {
    return error.code === 'ENOENT' ? { version: 2, prices: {}, corruptDates: [], estimatedDates: [] } : undefined
  }
}

export function usagePriceStateKey(dir) {
  const state = readUsagePriceState(dir)
  return state === undefined ? 'corrupt' : JSON.stringify([state.prices, state.corruptDates, state.estimatedDates])
}

function writeState(dir, state) { writeJsonConfig(dir, USAGE_PRICES_FILE, { version: 2, prices: state.prices, estimatedDates: state.estimatedDates ?? [] }, { indent: undefined }) }

/** 只存最终原厂查表价或 null。默认规则和配置规则由显示时现套。 */
export function lockUsagePrices(dir, rows, capabilities) {
  if (dir === undefined) return capabilities
  const state = readUsagePriceState(dir)
  if (state === undefined) return { ...capabilities, priceHistoryMissing: true, priceHistoryMissingDates: [...new Set(rows.map(row => usagePriceKey(row.m, row.t)?.slice(0, 10)).filter(Boolean))].sort() }
  if (state.corruptDates?.length > 0) {
    const missingDates = new Set([...state.corruptDates, ...(state.estimatedDates ?? [])])
    for (const row of rows) {
      const key = usagePriceKey(row.m, row.t)
      if (key !== undefined && !Object.hasOwn(state.prices, key)) missingDates.add(key.slice(0, 10))
    }
    return { ...capabilities, usagePrices: state.prices, priceHistoryMissing: true, priceHistoryMissingDates: [...missingDates].sort() }
  }
  const create = !existsSync(join(dir, USAGE_PRICES_FILE))
  const changedDates = new Set()
  const estimatedDates = new Set(state.estimatedDates ?? [])
  if (create) {
    for (const row of rows) {
      const day = usagePriceKey(row.m, row.t)?.slice(0, 10)
      if (day !== undefined) estimatedDates.add(day)
    }
  }
  for (const row of rows) {
    const key = usagePriceKey(row.m, row.t)
    if (key === undefined) continue
    const hadEntry = Object.hasOwn(state.prices, key)
    if (hadEntry && state.prices[key] !== UNPRICED) continue
    const price = lookupUsageCatalogPrice(row.m, capabilities) ?? UNPRICED
    if (!hadEntry || price !== UNPRICED) {
      state.prices[key] = price
      changedDates.add(key.slice(0, 10))
    }
  }
  state.estimatedDates = [...estimatedDates].sort()
  try {
    if (create || changedDates.size) writeState(dir, state)
  } catch {
    // 旧日锁仍有效，新增的内存估价下次读取时重试写入。
    for (const day of changedDates) estimatedDates.add(day)
    return { ...capabilities, usagePrices: state.prices, priceWriteFailed: true, priceHistoryMissing: true, priceHistoryMissingDates: [...estimatedDates].sort() }
  }
  return { ...capabilities, usagePrices: state.prices, priceHistoryMissing: estimatedDates.size > 0, priceHistoryMissingDates: [...estimatedDates] }
}

export async function beforeAdoptUsagePrices(dir, previous, now = Date.now()) {
  if (dir === undefined) return
  const rows = await readDigestRows(join(dir, 'usage'))
  lockUsagePrices(dir, rows.filter(row => row.t <= now), previous)
}

export async function initializeUsagePrices(dir, capabilities, now) {
  if (dir === undefined || existsSync(join(dir, USAGE_PRICES_FILE))) return
  await beforeAdoptUsagePrices(dir, readActiveCapabilities(dir, capabilities), now)
}
