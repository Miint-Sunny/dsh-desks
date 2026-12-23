/**
 * 能力数据的行配置校验、本地缓存读写与按需现抓存储（feat#301 第三步）。
 * 能力快照路径：`$DSH_HOME/dsh-workbench/model-capabilities.json`。最近尝试时间独立保存。
 * 启动和只读（GET）永不联网；页面打开通知由 maybeRefresh() 判断过期，手动 refresh() 可立即刷新。
 * 宿主端模块，不打进浏览器包 lib/client.js。
 */
import { randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isPlainObject, workbenchDataDir } from '../data-dir.js'
import { GENERATED_CAPABILITIES } from './capabilities-generated.js'
import { guardCapabilityUpdate } from './capabilities-guard.js'
import { DEFAULT_CAPABILITY_FETCH_CONFIG, fetchLiveCapabilities, isValidCapabilityDataset, mergeCapabilitySources } from './capabilities-source.js'

/** 缓存文件名，位于 `$DSH_HOME/dsh-workbench/` 下。 */
export const CAPABILITIES_CACHE_FILE = 'model-capabilities.json'
/** 自动刷新的尝试时间单独持久化，失败时保持能力缓存原样。 */
export const CAPABILITIES_REFRESH_FILE = 'model-capabilities-refresh.json'

const DAY_MS = 24 * 60 * 60 * 1000
const CAPABILITIES_REFRESHES = new Map()

/** `@miint-sunny/dsh-workbench/model-settings` 行配置的默认值。 */
export const DEFAULT_MODEL_SETTINGS_CONFIG = Object.freeze({
  capabilitiesRefreshDays: 7,
  capabilitiesTimeoutMs: DEFAULT_CAPABILITY_FETCH_CONFIG.timeoutMs,
  capabilitiesMaxBytes: DEFAULT_CAPABILITY_FETCH_CONFIG.maxBytes,
  capabilitiesMinModels: DEFAULT_CAPABILITY_FETCH_CONFIG.minModels,
  capabilitiesMaxModelDropPercent: 30,
  capabilitiesMaxPriceRatio: 10,
  capabilitiesMaxContextRatio: 4,
})

const CONFIG_BOUNDS = Object.freeze({
  capabilitiesRefreshDays: { min: 0, max: Number.MAX_SAFE_INTEGER },
  capabilitiesTimeoutMs: { min: 100, max: 300_000 },
  capabilitiesMaxBytes: { min: 1024, max: 64 * 1024 * 1024 },
  capabilitiesMinModels: { min: 1, max: 100_000 },
  capabilitiesMaxModelDropPercent: { min: 0, max: 100, integer: false },
  capabilitiesMaxPriceRatio: { min: 1, max: Number.MAX_VALUE, integer: false },
  capabilitiesMaxContextRatio: { min: 1, max: Number.MAX_VALUE, integer: false },
})

/**
 * 校验并规范化 model-settings 行配置。
 * 缺省时全部采用经过检验的默认值；存在未知字段、非对象或越界数值时抛错。
 * @param {unknown} [raw] cordis.patch.yml 这一行的 config；省略时为 undefined。
 * @returns {{ capabilitiesRefreshDays: number, capabilitiesTimeoutMs: number, capabilitiesMaxBytes: number, capabilitiesMinModels: number, capabilitiesMaxModelDropPercent: number, capabilitiesMaxPriceRatio: number, capabilitiesMaxContextRatio: number }}
 */
export function parseModelSettingsConfig(raw = {}) {
  if (!isPlainObject(raw)) {
    throw new TypeError('dsh-workbench/model-settings: config must be a plain object')
  }
  for (const key of Object.keys(raw)) {
    if (!Object.hasOwn(CONFIG_BOUNDS, key)) {
      throw new TypeError(`dsh-workbench/model-settings: unknown config field ${key}`)
    }
  }
  const result = { ...DEFAULT_MODEL_SETTINGS_CONFIG }
  for (const [key, { min, max, integer = true }] of Object.entries(CONFIG_BOUNDS)) {
    if (raw[key] === undefined) continue
    const value = raw[key]
    const validNumber = Number.isFinite(value) && value >= min && value <= max
    if (!validNumber || (integer !== false && !Number.isSafeInteger(value))) {
      throw new RangeError(`dsh-workbench/model-settings: ${key} must be a ${integer === false ? 'number' : 'safe integer'} between ${min} and ${max}`)
    }
    result[key] = value
  }
  return result
}

/**
 * 判断缓存时间是否严格晚于随包生成日期。
 * 随包的 `YYYY-MM-DD` 按 ES 规范解析为该日 UTC 零点，因此同一天稍后抓取的 ISO 时间会更晚；
 * 任一方不是合法日期或相等时均返回 false（以随包数据为准）。
 * @param {unknown} cacheGenerated 缓存的 ISO 时间字符串。
 * @param {unknown} bundledGenerated 随包的日期或时间字符串。
 * @returns {boolean} 缓存严格更新时 true。
 */
export function isCacheNewer(cacheGenerated, bundledGenerated) {
  if (typeof cacheGenerated !== 'string' || typeof bundledGenerated !== 'string') return false
  const cacheMs = Date.parse(cacheGenerated)
  const bundledMs = Date.parse(bundledGenerated)
  return Number.isFinite(cacheMs) && Number.isFinite(bundledMs) && cacheMs > bundledMs
}

function sourceSnapshotOf(data, source) {
  return data.sourceSnapshots?.[source] ?? {
    source: data[source].source,
    generated: data.generated,
    count: data.sourceCounts?.[source] ?? Object.keys(data[source].models).length,
    models: data[source].models,
    ...(source === 'modelsDev' ? { narrowed: data.endpoints.narrowed } : {}),
  }
}

/** Guard 前先把旧有效快照与当前随包快照合并，避免新包模型漏出比较基线。 */
function mergeCachedAndBundledCapabilities(cached, bundled, preferCache) {
  const [preferred, fallback] = preferCache ? [cached, bundled] : [bundled, cached]
  const sourceSnapshots = {}
  for (const source of ['modelsDev', 'openRouter']) {
    const selected = sourceSnapshotOf(preferred, source)
    const other = sourceSnapshotOf(fallback, source)
    sourceSnapshots[source] = {
      ...selected,
      count: selected.count,
      models: { ...other.models, ...selected.models },
      ...(source === 'modelsDev' ? { narrowed: { ...(other.narrowed ?? {}), ...(selected.narrowed ?? {}) } } : {}),
    }
  }
  const active = mergeCapabilitySources(sourceSnapshots, preferred.generated)
  return {
    ...active,
    source: preferCache ? 'live' : 'bundled',
    ...(preferCache && cached.refreshedAt === undefined ? {} : preferCache ? { refreshedAt: cached.refreshedAt } : {}),
    ...(cached.pendingFields === undefined ? {} : { pendingFields: cached.pendingFields }),
    ...(cached.incompleteRefresh === true ? { incompleteRefresh: true } : {}),
  }
}

/** 原子写入 JSON 缓存：先独占写临时文件再 rename，失败时清理临时文件且不动原缓存。 */
function writeAtomicJson(dir, file, value) {
  mkdirSync(dir, { recursive: true })
  const target = join(dir, file)
  const temp = `${target}.${randomUUID()}.tmp`
  const fd = openSync(temp, 'wx')
  try {
    try {
      writeFileSync(fd, `${JSON.stringify(value)}\n`)
    } finally {
      closeSync(fd)
    }
    renameSync(temp, target)
  } catch (error) {
    rmSync(temp, { force: true })
    const wrapped = new Error(`failed to write capability cache: ${error instanceof Error ? error.message : String(error)}`)
    wrapped.code = 'storage'
    throw wrapped
  }
}

/** 读取最近一次尝试时间，缺失或损坏时允许重新尝试。只访问独立刷新状态文件。 */
function readRefreshState(dir) {
  try {
    const state = JSON.parse(readFileSync(join(dir, CAPABILITIES_REFRESH_FILE), 'utf8'))
    return isPlainObject(state) ? state : {}
  } catch {
    return {}
  }
}

const BUNDLED_CAPABILITIES = Object.freeze({ ...GENERATED_CAPABILITIES, source: 'bundled' })
const CAPABILITIES_READ_CACHE = new Map()
const MAX_CAPABILITIES_CACHE = 32

/** 读取并校验磁盘缓存；按文件设备/inode/大小/修改时间复用已校验对象，文件变更立即失效。 */
export function readCachedCapabilities(dir) {
  const filePath = join(dir, CAPABILITIES_CACHE_FILE)
  let info
  try {
    info = statSync(filePath, { bigint: true })
  } catch {
    CAPABILITIES_READ_CACHE.delete(filePath)
    return undefined
  }
  const stamp = `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
  const hit = CAPABILITIES_READ_CACHE.get(filePath)
  if (hit !== undefined && hit.stamp === stamp) return hit.value
  let parsed
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    CAPABILITIES_READ_CACHE.delete(filePath)
    return undefined
  }
  const value = !isPlainObject(parsed) || parsed.source !== 'live' || !isValidCapabilityDataset(parsed)
    ? undefined
    : {
        generated: parsed.generated,
        source: 'live',
        modelsDev: parsed.modelsDev,
        openRouter: parsed.openRouter,
        endpoints: parsed.endpoints,
        ...(parsed.sourceCounts === undefined ? {} : { sourceCounts: parsed.sourceCounts }),
        ...(parsed.sourceSnapshots === undefined ? {} : { sourceSnapshots: parsed.sourceSnapshots }),
        ...(parsed.incompleteRefresh === true ? { incompleteRefresh: true } : {}),
        ...(parsed.pendingFields === undefined ? {} : { pendingFields: parsed.pendingFields }),
        ...(parsed.refreshedAt === undefined ? {} : { refreshedAt: parsed.refreshedAt }),
      }
  if (CAPABILITIES_READ_CACHE.size >= MAX_CAPABILITIES_CACHE) CAPABILITIES_READ_CACHE.clear()
  CAPABILITIES_READ_CACHE.set(filePath, { stamp, value })
  return value
}

/**
 * 只读获取当前生效的能力与原厂价格数据：磁盘缓存存在、合法且严格晚于随包日期时返回缓存，否则返回随包数据；永不联网。
 * 供模型设置（GET）与用量统计共用同一份缓存（`$DSH_HOME/dsh-workbench/model-capabilities.json`）。
 * @param {string | undefined} [dir] 工作台数据目录（省略时按 workbenchDataDir() 解析）。
 * @param {object} [bundled] 随包数据，默认 GENERATED_CAPABILITIES。
 * @returns {object} 当前生效的能力与价格数据集。
 */
export function readActiveCapabilities(dir, bundled = GENERATED_CAPABILITIES) {
  const cached = readCachedCapabilities(dir ?? workbenchDataDir())
  const active = bundled === GENERATED_CAPABILITIES ? BUNDLED_CAPABILITIES : { ...bundled, source: 'bundled' }
  if (cached === undefined) return active
  const preferCache = isCacheNewer(cached.refreshedAt ?? cached.generated, active.generated)
  return mergeCachedAndBundledCapabilities(cached, active, preferCache)
}

/**
 * 创建能力数据存储：读（GET）永远不联网，刷新（POST）按需现抓并原子写盘；并发刷新合并为一次抓取。
 * @param {{ dir?: string, env?: { DSH_HOME?: string }, bundled?: object, config?: object, sources?: { modelsDev: string, openRouter: string }, fetchImpl?: typeof fetch, now?: () => number }} [options]
 * @returns {{ get: () => object, refresh: () => Promise<object>, maybeRefresh: () => Promise<object>, dispose: () => void }}
 */
export function createCapabilitiesStore({
  dir,
  env,
  bundled = GENERATED_CAPABILITIES,
  config,
  sources,
  fetchImpl,
  beforeAdopt,
  now = () => Date.now(),
} = {}) {
  const settings = parseModelSettingsConfig(config)
  const lifetime = new AbortController()
  const cacheDir = () => dir ?? workbenchDataDir(env ?? process.env)

  function get() {
    return readActiveCapabilities(cacheDir(), bundled)
  }

  function refresh() {
    const directory = cacheDir()
    const pending = CAPABILITIES_REFRESHES.get(directory)
    if (pending !== undefined) return pending
    const previous = get()
    const task = Promise.resolve().then(async () => {
      // 先记尝试，再发请求。上游失败或宿主中途退出，24 小时冷却仍可跨重启生效。
      writeAtomicJson(directory, CAPABILITIES_REFRESH_FILE, { attemptedAt: now() })
      const fetched = await fetchLiveCapabilities({
        timeoutMs: settings.capabilitiesTimeoutMs,
        maxBytes: settings.capabilitiesMaxBytes,
        minModels: settings.capabilitiesMinModels,
        sources,
        fetchImpl,
        signal: lifetime.signal,
        now,
      })
      if (!isValidCapabilityDataset(fetched)) throw Object.assign(new Error('invalid capability dataset'), { code: 'validation' })
      const live = { ...guardCapabilityUpdate(previous, fetched, settings).data, source: 'live', refreshedAt: new Date(now()).toISOString() }
      if (!isValidCapabilityDataset(live)) throw Object.assign(new Error('invalid capability dataset'), { code: 'validation' })
      await beforeAdopt?.(previous, live)
      writeAtomicJson(directory, CAPABILITIES_CACHE_FILE, live)
      return live

    }).finally(() => {
      if (CAPABILITIES_REFRESHES.get(directory) === task) CAPABILITIES_REFRESHES.delete(directory)
    })
    CAPABILITIES_REFRESHES.set(directory, task)
    return task
  }

  /** 页面打开时调用一次。宿主负责过期与失败冷却判断，失败静默沿用旧数据。 */
  async function maybeRefresh() {
    const current = get()
    if (settings.capabilitiesRefreshDays === 0) return current
    const pending = CAPABILITIES_REFRESHES.get(cacheDir())
    try {
      if (pending !== undefined) return await pending
      const currentTime = now()
      if (currentTime - Date.parse(current.generated) <= settings.capabilitiesRefreshDays * DAY_MS) return current
      const attemptedAt = readRefreshState(cacheDir()).attemptedAt
      if (Number.isFinite(attemptedAt) && currentTime - attemptedAt < DAY_MS) return current
      return await refresh()
    } catch {
      return get()
    }
  }

  function dispose() {
    lifetime.abort()
  }

  return { get, refresh, maybeRefresh, dispose }
}
