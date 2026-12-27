/** 每日原始模型 ID 的原厂查表结果。配置价格和默认规则永远不写入这里。 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { isPlainObject, writeJsonConfig } from './data-dir.js'
import { readActiveCapabilities } from './model-settings/capabilities-store.js'
import { lookupUsageCatalogPrice } from './usage-api-cost.js'
import { priceRows, readUsageConfig } from './usage-config.js'
import { capabilityPriceDay, isValidCapabilityPrice, usagePriceKey } from './model-settings/capabilities-prices.js'
import { readDigestRows } from './usage-store.js'

export const USAGE_PRICES_FILE = 'usage-prices.json'
export const UNPRICED = null

const validDay = day => typeof day === 'string'
  && /^\d{4}-\d{2}-\d{2}$/u.test(day)
  && capabilityPriceDay(Date.parse(`${day}T00:00:00Z`)) === day

// 只保留最近一次读取。用量、上下文和对账共用只读快照，补价时不修改它。
let lastPriceState

export function usagePriceStateKey(dir) {
  if (!dir) return 'none'
  try {
    const s = statSync(join(dir, USAGE_PRICES_FILE), { bigint: true })
    return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`
  } catch (error) {
    return error.code === 'ENOENT' ? 'missing' : null
  }
}

export function readUsagePriceState(dir) {
  const stamp = usagePriceStateKey(dir)
  if (stamp === 'none' || stamp === 'missing') return { version: 2, prices: {}, corruptDates: [], estimatedDates: [] }
  if (stamp === null) return undefined
  if (lastPriceState?.stamp === stamp && lastPriceState.dir === dir) return lastPriceState.state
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
    const state = { version: 2, prices, corruptDates: [...corruptDates], estimatedDates: [...estimatedDates] }
    lastPriceState = { dir, stamp, state }
    return state
  } catch (error) {
    return error.code === 'ENOENT' ? { version: 2, prices: {}, corruptDates: [], estimatedDates: [] } : undefined
  }
}

/** 上下文页只读取已有日价，预估和浏览历史都不能提前锁价。 */
export function priceUsageReadOnly(dir, rows) {
  const capabilities = { ...readActiveCapabilities(dir), usagePrices: readUsagePriceState(dir)?.prices }
  return priceRows(rows, readUsageConfig(dir), capabilities).rows
}

function writeState(dir, state) { writeJsonConfig(dir, USAGE_PRICES_FILE, { version: 2, prices: state.prices, estimatedDates: state.estimatedDates ?? [] }, { indent: 0 }) }

/** 请求涉及的“模型和日期”，按首次出现的顺序各取一条。锁价只看这两项。 */
function pricedDays(rows) {
  const seen = new Map(), list = []
  for (const { m, t } of rows) {
    let days = seen.get(m)
    if (days === undefined) seen.set(m, days = new Set())
    const index = Math.floor(t / 86400e3)
    if (days.has(index)) continue
    days.add(index)
    const key = usagePriceKey(m, t)
    if (key !== undefined) list.push({ m, key, day: key.slice(0, 10) })
  }
  return list
}

/** 只存最终原厂查表价或 null。默认规则和配置规则由显示时现套。 */
export function lockUsagePrices(dir, rows, capabilities) {
  if (dir === undefined) return capabilities
  const state = readUsagePriceState(dir), entries = pricedDays(rows)
  if (state === undefined) return { ...capabilities, priceHistoryMissing: true, priceHistoryMissingDates: [...new Set(entries.map(entry => entry.day))].sort() }
  if (state.corruptDates?.length > 0) {
    const missingDates = new Set([...state.corruptDates, ...(state.estimatedDates ?? [])])
    for (const { key, day } of entries) if (!Object.hasOwn(state.prices, key)) missingDates.add(day)
    return { ...capabilities, usagePrices: state.prices, priceHistoryMissing: true, priceHistoryMissingDates: [...missingDates].sort() }
  }
  const create = !existsSync(join(dir, USAGE_PRICES_FILE))
  let prices = state.prices
  const changedDates = new Set()
  const estimatedDates = new Set(state.estimatedDates ?? [])
  if (create) for (const { day } of entries) estimatedDates.add(day)
  // 没有目录价格的模型每天都要再查，等待以后补价。同一模型在这次只查一次。
  const catalog = new Map()
  for (const { m, key, day } of entries) {
    const hadEntry = Object.hasOwn(prices, key)
    if (hadEntry && prices[key] !== UNPRICED) continue
    if (!catalog.has(m)) catalog.set(m, lookupUsageCatalogPrice(m, capabilities) ?? UNPRICED)
    const price = catalog.get(m)
    if (!hadEntry || price !== UNPRICED) {
      if (prices === state.prices) prices = { ...prices }
      prices[key] = price
      changedDates.add(day)
    }
  }
  try {
    if (create || changedDates.size) writeState(dir, { prices, estimatedDates: [...estimatedDates].sort() })
  } catch {
    // 旧日锁仍有效，新增的内存估价下次读取时重试写入。
    for (const day of changedDates) estimatedDates.add(day)
    return { ...capabilities, usagePrices: prices, priceWriteFailed: true, priceHistoryMissing: true, priceHistoryMissingDates: [...estimatedDates].sort() }
  }
  return { ...capabilities, usagePrices: prices, priceHistoryMissing: estimatedDates.size > 0, priceHistoryMissingDates: [...estimatedDates] }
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
