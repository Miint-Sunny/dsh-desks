/** feat#338「按人民币合计」：只在页面点了才向 Frankfurter 取一次中国外汇交易中心的美元兑人民币中间价，当天缓存；测试全部用替身，不联网。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { USD_CNY_RATE_FILE, USD_CNY_RATE_MAX_BYTES, USD_CNY_RATE_URL, applyUsageRateRoute, ensureUsdCnyRate, fetchUsdCnyRate, parseUsdCnyRate, readUsdCnyRate } from '../lib/usage-rate.js'

const OK = { date: '2026-12-09', base: 'USD', quote: 'CNY', rate: 6.6744 }
const respond = (body, init = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' }, ...init })
const NOW = new Date(2026, 11, 10, 12).getTime()
const DAY = 86400e3
async function lab(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dwb-rate-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
/** 记下每次出网的替身；next 给什么就答什么。 */
function spy(next = () => respond(OK)) {
  const calls = []
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return next(calls.length) }
  return { calls, fetchImpl }
}

test('解析 Frankfurter 的回答：只要 USD 对 CNY、汇率是正数、日期对；其余都算内容不对', () => {
  assert.deepEqual(parseUsdCnyRate(OK), { base: 'USD', quote: 'CNY', rate: 6.6744, date: '2026-12-09' })
  for (const bad of [null, 'x', [], [OK], { ...OK, rate: 0 }, { ...OK, rate: -1 }, { ...OK, rate: '6.67' }, { ...OK, rate: 'abc' }, { ...OK, base: 'EUR' }, { ...OK, quote: 'JPY' }, { ...OK, date: '2026-12-9' }, { ...OK, date: 'yesterday' }]) {
    assert.throws(() => parseUsdCnyRate(bad), error => error.reason === 'invalid', JSON.stringify(bad))
  }
})

test('取一次汇率：地址是 Frankfurter 的中国外汇交易中心美元兑人民币中间价，不跟跳转、带超时；取到的写进当天的缓存文件，同一天再要不再出网，第二天再取', async t => {
  const dir = await lab(t)
  const { calls, fetchImpl } = spy()
  const first = await ensureUsdCnyRate({ dir, now: () => NOW, fetchImpl })
  assert.deepEqual(first, { ...OK, day: '2026-12-10', fetchedAt: new Date(NOW).toISOString() })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, USD_CNY_RATE_URL)
  assert.match(USD_CNY_RATE_URL, /^https:\/\/api\.frankfurter\.dev\/v2\/providers\/cfets\/rate\/usd\/cny$/, 'api.frankfurter.app 已 301 跳到 frankfurter.dev，v2 默认是多家央行混出来的，所以点明中国外汇交易中心（cfets）这一家')
  assert.equal(calls[0].init.redirect, 'error')
  assert.equal(calls[0].init.method, 'GET')
  assert.ok(calls[0].init.signal instanceof AbortSignal)
  const file = join(dir, USD_CNY_RATE_FILE)
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { version: 1, ...first })
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600, '缓存文件只有本机用户可读写')

  const again = await ensureUsdCnyRate({ dir, now: () => NOW + 3600e3, fetchImpl })
  assert.deepEqual(again, first)
  assert.equal(calls.length, 1, '当天取过就不再出网')
  const midnight = new Date(2026, 11, 11, 0, 30).getTime()
  const tomorrow = await ensureUsdCnyRate({ dir, now: () => midnight, fetchImpl })
  assert.deepEqual([tomorrow.day, tomorrow.fetchedAt], ['2026-12-11', new Date(midnight).toISOString()])
  assert.equal(calls.length, 2, '本机过了午夜就重新取')
  const later = await ensureUsdCnyRate({ dir, now: () => NOW + DAY, fetchImpl })
  assert.deepEqual(later, tomorrow)
  assert.equal(calls.length, 2)
  assert.equal((await readUsdCnyRate(dir, midnight)).day, '2026-12-11')
  assert.equal(await readUsdCnyRate(dir, NOW + 2 * DAY), null, '前一天的缓存不算数')
})

test('缓存文件缺失、损坏、不是美元兑人民币、版本不对都不用，重新取；取不到时不动原文件', async t => {
  const dir = await lab(t)
  assert.equal(await readUsdCnyRate(dir), null)
  const file = join(dir, USD_CNY_RATE_FILE)
  for (const bad of ['{not json', 'null', JSON.stringify({ version: 2, base: 'USD', quote: 'CNY', rate: 7, date: '2026-12-10', day: '2026-12-10', fetchedAt: '2026-12-10T04:00:00.000Z' }), JSON.stringify({ version: 1, base: 'EUR', quote: 'CNY', rate: 7, date: '2026-12-10', day: '2026-12-10', fetchedAt: 'x' })]) {
    await writeFile(file, bad)
    assert.equal(await readUsdCnyRate(dir), null, bad)
    const { calls, fetchImpl } = spy()
    await ensureUsdCnyRate({ dir, now: () => NOW, fetchImpl })
    assert.equal(calls.length, 1, `重新取：${bad}`)
  }
  const good = { version: 1, base: 'USD', quote: 'CNY', rate: 7.1, date: '2026-12-10', day: '2026-12-10', fetchedAt: new Date(NOW).toISOString() }
  await writeFile(file, JSON.stringify(good))
  const { calls, fetchImpl } = spy(async () => respond({}, { status: 500 }))
  await assert.rejects(ensureUsdCnyRate({ dir, now: () => NOW + DAY, fetchImpl }), error => error.reason === 'http' && error.status === 500, '第二天的缓存不算数，要重新取')
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), good, '取失败不动原文件')
  assert.equal(calls.length, 1)
})

test('取汇率失败的几种原因：连不上、超时、HTTP 状态码、跳转、内容不对；调用方中途不要了就停', async t => {
  const base = { dir: await lab(t), now: () => NOW }
  await assert.rejects(fetchUsdCnyRate({ ...base, fetchImpl: async () => { throw new TypeError('fetch failed') } }), error => error.reason === 'network')
  await assert.rejects(fetchUsdCnyRate({ ...base, timeoutMs: 20, fetchImpl: (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))) }), error => error.reason === 'timeout' && error.timeoutMs === 20, '超时带着等了多少毫秒，界面写「几秒内没有响应」')
  await assert.rejects(fetchUsdCnyRate({ ...base, fetchImpl: async () => respond({ message: 'boom' }, { status: 503 }) }), error => error.reason === 'http' && error.status === 503)
  await assert.rejects(fetchUsdCnyRate({ ...base, fetchImpl: async () => new Response(null, { status: 302, headers: { location: 'https://example.com/' } }) }), error => error.reason === 'disallowed')
  const elsewhere = respond(OK)
  Object.defineProperty(elsewhere, 'url', { value: 'https://example.com/x' })
  await assert.rejects(fetchUsdCnyRate({ ...base, fetchImpl: async () => elsewhere }), error => error.reason === 'disallowed', '跳到别的地址也算跳转')
  for (const body of ['not json', '[]', JSON.stringify({ ...OK, rate: 0 }), 'x'.repeat(5000)]) {
    await assert.rejects(fetchUsdCnyRate({ ...base, fetchImpl: async () => respond(body) }), error => error.reason === 'invalid', body.slice(0, 20))
  }
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(fetchUsdCnyRate({ ...base, signal: controller.signal, fetchImpl: async () => respond(OK) }), error => error.reason === 'aborted', '请求已经不要了就不出网')
  assert.equal(await readUsdCnyRate(base.dir), null, '没取到不写缓存')
})

test('汇率响应超过上限时取消流，不把完整响应读进内存', async t => {
  const dir = await lab(t)
  let consumed = 0
  let canceled = false
  const total = 1024 * 1024
  const response = new Response(new ReadableStream({
    pull(controller) {
      if (consumed >= total) { controller.close(); return }
      const chunk = new Uint8Array(1024)
      consumed += chunk.byteLength
      controller.enqueue(chunk)
    },
    cancel() { canceled = true },
  }), { status: 200, headers: { 'content-type': 'application/json' } })
  await assert.rejects(fetchUsdCnyRate({ dir, now: () => NOW, fetchImpl: async () => response }), error => error.reason === 'invalid')
  assert.ok(consumed <= USD_CNY_RATE_MAX_BYTES + 2 * 1024)
  assert.ok(consumed < total)
  assert.equal(canceled, true)
})

test('路由 GET /api/dsh-workbench.usage.rate：答汇率，不带参数；带了参数 400；取不到 502 带原因代码，不把本机路径带出去；请求中途断开 499', async t => {
  const dir = await lab(t)
  const registered = []
  const scope = { connection: { fetch: { register: r => { registered.push(r); return () => registered.splice(registered.indexOf(r), 1) } } } }
  let clock = NOW
  const { calls, fetchImpl } = spy()
  let answer = () => respond(OK)
  const wired = async (url, init) => { calls.push({ url, init }); return answer(url, init) }
  const dispose = applyUsageRateRoute(scope, { dir, now: () => clock, fetchImpl: wired })
  t.after(dispose)
  const [route] = registered
  assert.equal(route.path, '/api/dsh-workbench.usage.rate')
  assert.deepEqual(route.methods, ['GET'])
  assert.equal(route.requestBody, 'buffered', '连接层只接受声明了 requestBody 的路由')
  const ok = await route.fetch(new Request(`http://localhost${route.path}`))
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await ok.json(), { ...OK, day: '2026-12-10', fetchedAt: new Date(NOW).toISOString() })
  assert.equal(calls.length, 1)
  const bad = await route.fetch(new Request(`http://localhost${route.path}?refresh=1`))
  assert.equal(bad.status, 400)
  assert.deepEqual(await bad.json(), { error: { code: 'invalid-query' } })
  // 同一天再要：即使现在取不到，也答缓存里那一条，不出网。
  answer = async () => respond({ message: 'boom' }, { status: 500 })
  assert.equal((await route.fetch(new Request(`http://localhost${route.path}`))).status, 200)
  assert.equal(calls.length, 1)
  // 第二天取不到：502，原因代码在 error.reason，HTTP 状态码在 error.status；响应里没有本机路径。
  clock = NOW + DAY
  const failed = await route.fetch(new Request(`http://localhost${route.path}`))
  const body = await failed.json()
  assert.equal(failed.status, 502)
  assert.equal(failed.headers.get('cache-control'), 'no-store')
  assert.deepEqual(body, { error: { code: 'rate-unavailable', reason: 'http', status: 500 } })
  assert.equal(JSON.stringify(body).includes(dir), false)
  answer = async () => { throw new TypeError('fetch failed') }
  assert.deepEqual(await (await route.fetch(new Request(`http://localhost${route.path}`))).json(), { error: { code: 'rate-unavailable', reason: 'network' } })
  // 超时：502 带原因和等了的毫秒数（这里把超时缩到 20 毫秒，替身等到断开才拒绝，和真实超时走同一条路）。
  answer = (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))))
  clock = NOW + 2 * DAY
  const slow = applyUsageRateRoute(scope, { dir, now: () => clock, fetchImpl: wired, timeoutMs: 20 })
  assert.deepEqual(await (await registered.at(-1).fetch(new Request(`http://localhost${route.path}`))).json(), { error: { code: 'rate-unavailable', reason: 'timeout', timeoutMs: 20 } })
  slow()
  // 请求中途断开：不出网、不写缓存。
  clock = NOW
  answer = () => respond(OK)
  const before = calls.length
  const gone = await route.fetch(new Request(`http://localhost${route.path}`, { signal: AbortSignal.abort() }))
  assert.deepEqual([gone.status, await gone.json(), calls.length], [499, { error: { code: 'request-aborted' } }, before])
  assert.equal((await readUsdCnyRate(dir, NOW)).day, '2026-12-10', '失败不覆盖原缓存')
  dispose()
  assert.equal(registered.length, 0)
})

test('FW1-41 汇率日期拒绝月末溢出，闰年二月可用', () => {
  for (const date of ['2026-02-31', '2026-02-29', '2026-04-31']) assert.throws(() => parseUsdCnyRate({ ...OK, date }))
  assert.equal(parseUsdCnyRate({ ...OK, date: '2024-02-29' }).date, '2024-02-29')
})

test('feat#389.5 同一天并发要汇率只出网一次，各调用方拿到同一条；一个调用方中途断开不影响别的调用方', async t => {
  const dir = await lab(t)
  const gate = Promise.withResolvers()
  const { calls, fetchImpl } = spy(() => gate.promise.then(() => respond(OK)))
  const stopped = new AbortController()
  const a = ensureUsdCnyRate({ dir, now: () => NOW, fetchImpl })
  const b = ensureUsdCnyRate({ dir, now: () => NOW, fetchImpl })
  const c = ensureUsdCnyRate({ dir, now: () => NOW, fetchImpl, signal: stopped.signal })
  const cResult = c.then(() => 'done', error => error.reason)
  await new Promise(resolve => setTimeout(resolve, 20))
  stopped.abort()
  assert.equal(await cResult, 'aborted', '断开的那个调用方以 aborted 退出')
  gate.resolve()
  const [first, second] = await Promise.all([a, b])
  assert.equal(calls.length, 1, '只出网一次')
  assert.deepEqual(first, second)
  assert.equal(first.rate, OK.rate)
})

test('feat#389.5 直接读汇率的路由默认 4 秒超时', async t => {
  const dir = await lab(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const registered = []
  const scope = { connection: { fetch: { register: r => { registered.push(r); return () => {} } } } }
  let started
  const reached = new Promise(resolve => { started = resolve })
  const hang = (url, init) => new Promise((resolve, reject) => { started(); init.signal.addEventListener('abort', () => reject(new Error('stopped'))) })
  applyUsageRateRoute(scope, { dir, now: () => NOW, fetchImpl: hang })
  const pending = registered[0].fetch(new Request(`http://localhost${registered[0].path}`))
  await reached
  t.mock.timers.tick(4000)
  const answer = await pending
  assert.equal(answer.status, 502)
  assert.deepEqual((await answer.json()).error, { code: 'rate-unavailable', reason: 'timeout', timeoutMs: 4000 })
})

test('A23 CFETS 报价日期以北京时间为准，拒绝未来的响应并保留旧缓存', async t => {
  const dir = await lab(t)
  const at = Date.parse('2026-12-09T16:01:00Z')
  const today = { ...OK, date: '2026-12-10' }, future = { ...OK, date: '2026-12-11' }
  assert.equal(parseUsdCnyRate(today, at).date, today.date)
  assert.throws(() => parseUsdCnyRate(future, at), error => error.reason === 'invalid')
  await ensureUsdCnyRate({ dir, now: () => at - DAY, fetchImpl: async () => respond(OK) })
  await assert.rejects(ensureUsdCnyRate({ dir, now: () => at, fetchImpl: async () => respond(future) }), error => error.reason === 'invalid')
  assert.equal((await readUsdCnyRate(dir)).date, OK.date)
})

test('A23 旧缓存里的报价日期晚于获取日时也不可用', async t => {
  const dir = await lab(t)
  await writeFile(join(dir, USD_CNY_RATE_FILE), JSON.stringify({ ...OK, version: 1, date: '2026-12-15', day: '2026-12-10', fetchedAt: new Date(NOW).toISOString() }))
  assert.equal(await readUsdCnyRate(dir, NOW), null)
  assert.equal(await readUsdCnyRate(dir), null)
})
