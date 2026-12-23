/**
 * 全页按人民币写要的汇率：美元兑人民币的中间价。打开用量页读概览时（带 `rmb=1`）当天还没有记录就取一次并存下，同一天不再出网；
 * 取不到时用最近一次记下的汇率（不管是哪一天），从没记下过汇率又取不到时才分币种写。也可以单独读（GET /api/dsh-workbench.usage.rate）。
 * 来源是 Frankfurter 的中国外汇交易中心（cfets）数据：api.frankfurter.app 已经 301 跳到 api.frankfurter.dev，v1 标了弃用；
 * v2 默认把多家来源的汇率混在一起，所以点明只要 cfets 这一家。不用密钥，请求里不带任何本机信息。
 * 出站请求 redirect: 'error'、带超时、响应体有大小上限；缓存写 `$DSH_HOME/dsh-workbench/usage-rate.json`（原子写、权限 0600），
 * 读不到、损坏或不是美元兑人民币时当没有，重新取；取失败不动原文件。
 * 原因只用代码（network、timeout、http、disallowed、invalid、aborted），界面文字由页面写。
 */
import { mkdir, open, readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { jsonResponse as json } from './data-dir.js'
import { readBoundedResponseText } from './bounded-response.js'
import { usageCalendar } from './usage-api-cost.js'

export const USD_CNY_RATE_URL = 'https://api.frankfurter.dev/v2/providers/cfets/rate/usd/cny'
export const USD_CNY_RATE_FILE = 'usage-rate.json'
export const USD_CNY_RATE_TIMEOUT_MS = 4_000
export const USD_CNY_RATE_MAX_BYTES = 4096
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

function rateError(reason, message, extra = {}) {
  return Object.assign(new Error(message), { reason, ...extra })
}

const validDay = value => {
  if (typeof value !== 'string' || !DAY_RE.test(value)) return false
  const day = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value
}

/**
 * 某个时刻在本机日历日是哪一天。
 * 每次都现建转换器，不在模块顶层建一份：测试会在进程里改 `process.env.TZ`，建好的转换器不跟着换时区。
 * @param {number} at 毫秒时间。
 * @returns {string} `YYYY-MM-DD`。
 */
function localDay(at) {
  return usageCalendar()(at).day
}

/** CFETS 按北京时间发布，缓存的获取日则仍按本机时区判断。 */
const validQuoteDay = (date, at) => validDay(date) && date <= usageCalendar('Asia/Shanghai')(at).day

/**
 * 校验 Frankfurter 的回答：只要 USD 对 CNY、汇率是正的有限数（写字符串的不算）、日期是 YYYY-MM-DD。
 * @param {unknown} body 解析后的 JSON（`{ date, base, quote, rate }`）。
 * @param {number} [at] 校验时刻。
 * @returns {{base: 'USD', quote: 'CNY', rate: number, date: string}} 汇率。
 */
export function parseUsdCnyRate(body, at = Date.now()) {
  const fail = () => rateError('invalid', 'unexpected exchange rate response')
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw fail()
  if (body.base !== 'USD' || body.quote !== 'CNY' || !validQuoteDay(body.date, at)) throw fail()
  if (typeof body.rate !== 'number' || !Number.isFinite(body.rate) || body.rate <= 0) throw fail()
  return { base: 'USD', quote: 'CNY', rate: body.rate, date: body.date }
}

/** 缓存里的一条能不能用：版本 1、美元兑人民币、汇率是正的有限数、两个日期和取的时间都对。 */
function validRecord(value, at) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && value.version === 1
    && value.base === 'USD' && value.quote === 'CNY' && typeof value.rate === 'number' && Number.isFinite(value.rate) && value.rate > 0
    && validDay(value.day) && typeof value.fetchedAt === 'string' && !Number.isNaN(Date.parse(value.fetchedAt))
    && validQuoteDay(value.date, Math.min(at, Date.parse(value.fetchedAt)))
}

/**
 * 读缓存里的汇率。
 * @param {string} dir 工作台数据目录。
 * @param {number} [at] 当前的毫秒时间；给了时默认只有本机同一天取的缓存才算数。
 * @param {{allowStale?: boolean}} [options] 允许回退到以前取的报价。
 * @returns {Promise<object | null>} 缓存的那一条，`day` 一律换算成本机日历日；文件缺失、损坏或不是这一天的是 null。
 */
export async function readUsdCnyRate(dir, at, { allowStale = false } = {}) {
  let text
  try { text = await readFile(join(dir, USD_CNY_RATE_FILE), 'utf8') } catch { return null }
  try {
    const record = JSON.parse(text)
    if (!validRecord(record, at ?? Date.now())) return null
    // fix#352 之前的缓存按用量统计的时区记 day：按取汇率的那一刻换算回本机日历日。
    const day = localDay(Date.parse(record.fetchedAt))
    if (at !== undefined && !allowStale && localDay(at) !== day) return null
    return { ...record, day }
  } catch {
    return null
  }
}

async function writeUsdCnyRate(dir, record) {
  await mkdir(dir, { recursive: true })
  const target = join(dir, USD_CNY_RATE_FILE), temp = `${target}.${process.pid}-${Math.random().toString(36).slice(2)}.tmp`
  const handle = await open(temp, 'w', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(record)}\n`, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(temp, target)
}

/**
 * 向 Frankfurter 取一次中国外汇交易中心（cfets）的美元兑人民币中间价。
 * @param {{fetchImpl?: typeof fetch, timeoutMs?: number, signal?: AbortSignal, now?: () => number}} [options]
 * @returns {Promise<{base: 'USD', quote: 'CNY', rate: number, date: string, day: string, fetchedAt: string}>} `date` 是中间价的日子，`day` 是取的那天（本机时区），`fetchedAt` 是取的时刻。
 * @throws {Error & {reason: string, status?: number}} `reason` 是 network、timeout、http、disallowed、invalid 或 aborted。
 */
export async function fetchUsdCnyRate({ fetchImpl = globalThis.fetch, timeoutMs = USD_CNY_RATE_TIMEOUT_MS, signal, now = Date.now } = {}) {
  if (signal?.aborted) throw rateError('aborted', 'exchange rate request aborted')
  const controller = new AbortController()
  let timedOut = false
  const onAbort = () => controller.abort(signal.reason)
  signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
  timer.unref?.()
  try {
    let response
    try {
      response = await fetchImpl(USD_CNY_RATE_URL, { method: 'GET', headers: { accept: 'application/json', 'user-agent': 'dsh-workbench-usage-rate' }, redirect: 'error', signal: controller.signal })
    } catch (error) {
      if (signal?.aborted) throw rateError('aborted', 'exchange rate request aborted')
      const detail = error instanceof Error && error.cause instanceof Error ? error.cause.message : error instanceof Error ? error.message : String(error)
      throw rateError(timedOut ? 'timeout' : 'network', `exchange rate fetch failed: ${detail}`, timedOut ? { timeoutMs } : {})
    }
    if (signal?.aborted) throw rateError('aborted', 'exchange rate request aborted')
    if (response.redirected === true || (response.status >= 300 && response.status < 400) || (response.url !== undefined && response.url !== '' && response.url !== USD_CNY_RATE_URL)) {
      await response.body?.cancel?.().catch(() => {})
      throw rateError('disallowed', 'exchange rate redirect is not allowed')
    }
    if (!response.ok) {
      await response.body?.cancel?.().catch(() => {})
      throw rateError('http', `exchange rate service returned HTTP ${response.status}`, { status: response.status })
    }
    let text
    try {
      const body = await readBoundedResponseText(response, USD_CNY_RATE_MAX_BYTES)
      if (!body.ok) throw rateError('invalid', 'exchange rate response exceeds size limit')
      text = body.text
    } catch (error) {
      if (error?.reason === 'invalid') throw error
      if (signal?.aborted) throw rateError('aborted', 'exchange rate request aborted')
      throw rateError(timedOut ? 'timeout' : 'network', `exchange rate stream read failed: ${error instanceof Error ? error.message : String(error)}`, timedOut ? { timeoutMs } : {})
    }
    if (signal?.aborted) throw rateError('aborted', 'exchange rate request aborted')
    let parsed
    try { parsed = JSON.parse(text) } catch { throw rateError('invalid', 'exchange rate response is not JSON') }
    const at = now()
    const rate = parseUsdCnyRate(parsed, at)
    return { ...rate, day: localDay(at), fetchedAt: new Date(at).toISOString() }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

/**
 * 本机今天的汇率：当天缓存里有就用缓存，没有才出网，取到后写缓存；同一天并发的调用共用一个出网的请求。调用方中途不要了（signal 已断开）直接停，不影响别的调用方。
 * @param {{dir: string, fetchImpl?: typeof fetch, timeoutMs?: number, signal?: AbortSignal, now?: () => number}} options `timeoutMs` 缺省 4 秒（`USD_CNY_RATE_TIMEOUT_MS`）。
 * @returns {Promise<object>} 同 `fetchUsdCnyRate` 的返回（缓存里多存的 `version` 不带出去）。
 */
export async function ensureUsdCnyRate({ dir, fetchImpl, timeoutMs = USD_CNY_RATE_TIMEOUT_MS, signal, now = Date.now }) {
  if (signal?.aborted) throw rateError('aborted', 'exchange rate request aborted')
  const cached = await readUsdCnyRate(dir, now())
  if (cached !== null) { const { version, ...record } = cached; return record }
  // 同一个目录、同一个本机日期只有一个取汇率的请求在进行，并发的调用共用它的结果；请求本身不跟某个调用方的 signal，各调用方自己断开只影响自己。
  const key = `${dir}\0${localDay(now())}`
  let flight = inflight.get(key)
  if (flight === undefined) {
    flight = (async () => {
      const again = await readUsdCnyRate(dir, now())
      if (again !== null) { const { version, ...record } = again; return record }
      const fetched = await fetchUsdCnyRate({ fetchImpl, timeoutMs, now })
      await writeUsdCnyRate(dir, { version: 1, ...fetched })
      return fetched
    })().finally(() => { inflight.delete(key) })
    inflight.set(key, flight)
  }
  const result = await untilAborted(flight, signal)
  if (signal?.aborted) throw rateError('aborted', 'exchange rate request aborted')
  return result
}

const inflight = new Map()

/** 等 promise 结果；signal 先断开就以 aborted 退出，promise 本身不受影响。 */
function untilAborted(promise, signal) {
  if (signal === undefined) return promise
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(rateError('aborted', 'exchange rate request aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

const error = (code, status, extra = {}) => json({ error: { code, ...extra } }, status)
const REASONS = new Set(['network', 'timeout', 'http', 'disallowed', 'invalid'])

/**
 * 注册 GET /api/dsh-workbench.usage.rate：答今天的美元兑人民币中间价（当天缓存）。不带查询参数。
 * 取不到时 502：`error.code` 是 `rate-unavailable`，`error.reason` 是原因代码（network、timeout、http、disallowed、invalid），
 * 上游的 HTTP 状态码在 `error.status`，超时等了多久在 `error.timeoutMs`；请求中途断开 499。
 * @param {object} scope 已鉴权的 connection 作用域。
 * @param {{dir: string, now?: () => number, fetchImpl?: typeof fetch, timeoutMs?: number}} options 数据目录、时钟、替身和超时（测试用短的超时）。
 * @returns {function(): void} 注销函数。
 */
export function applyUsageRateRoute(scope, { dir, now = Date.now, fetchImpl, timeoutMs } = {}) {
  return scope.connection.fetch.register({
    path: '/api/dsh-workbench.usage.rate',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async request => {
      try {
        const params = new URL(request.url).searchParams
        if ([...params.keys()].length > 0) return error('invalid-query', 400)
        const { base, quote, rate, date, day, fetchedAt } = await ensureUsdCnyRate({ dir, fetchImpl, timeoutMs, signal: request.signal, now })
        return json({ base, quote, rate, date, day, fetchedAt })
      } catch (failure) {
        if (request.signal.aborted || failure?.reason === 'aborted') return error('request-aborted', 499)
        if (REASONS.has(failure?.reason)) return error('rate-unavailable', 502, { reason: failure.reason, ...(failure.status === undefined ? {} : { status: failure.status }), ...(failure.timeoutMs === undefined ? {} : { timeoutMs: failure.timeoutMs }) })
        return error('rate-read-failed', 500)
      }
    },
  })
}
