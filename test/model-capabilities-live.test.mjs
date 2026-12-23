/**
 * 能力数据按需现抓与缓存测试（feat#301 第三步）：
 * 全程用本地假 HTTP 服务器（127.0.0.1:0）和临时目录，不连真网、不碰真实 ~/.dsh。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GENERATED_CAPABILITIES } from '../lib/model-settings/capabilities-generated.js'
import { guardCapabilityUpdate } from '../lib/model-settings/capabilities-guard.js'
import { officialPriceFor } from '../lib/model-settings/capabilities.js'
import {
  CAPABILITY_SOURCES,
  MAKER_PLATFORMS,
  TRACKED_PROVIDERS,
  buildCapabilityData,
  curatedConflicts,
  diffCapabilities,
  endpointNarrowings,
  fetchJsonBounded,
  fetchLiveCapabilities,
  isValidCapabilityDataset,
  modelsDevCapabilities,
  normalizeModel,
  normalizeOpenRouterModel,
  officialPrice,
  officialPrices,
  openRouterCapabilities,
  priceTuple,
} from '../lib/model-settings/capabilities-source.js'
import {
  CAPABILITIES_CACHE_FILE,
  CAPABILITIES_REFRESH_FILE,
  DEFAULT_MODEL_SETTINGS_CONFIG,
  createCapabilitiesStore,
  isCacheNewer,
  parseModelSettingsConfig,
  readActiveCapabilities,
} from '../lib/model-settings/capabilities-store.js'
import { workbenchDataDir } from '../lib/data-dir.js'
import { registerRoutes } from '../lib/model-settings/routes.js'
import * as scriptModule from '../scripts/model-capabilities.mjs'

/** 启动本地假服务器，测试结束时强行断开残留连接再关闭，不留挂起句柄。 */
async function startFakeServer(t, handler) {
  const server = http.createServer(handler)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address()
  const baseUrl = `http://127.0.0.1:${address.port}`
  t.after(async () => {
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(() => resolve()))
  })
  return { server, baseUrl }
}

const SAMPLE_MODELS_DEV = {
  deepseek: {
    api: 'https://api.deepseek.com/v1',
    models: {
      a: {
        id: 'deepseek-live-x',
        reasoning: true,
        reasoning_options: [{ type: 'effort', values: ['low', 'high', 'max'] }],
        limit: { context: 1000000, output: 131072 },
        modalities: { input: ['text', 'image'] },
      },
    },
  },
  relay: {
    api: 'https://relay.example/v1',
    models: {
      a: {
        id: 'deepseek-live-x',
        limit: { context: 256000 },
        modalities: { input: ['text'] },
      },
    },
  },
}

const SAMPLE_OPENROUTER = {
  data: [
    {
      id: 'vendor/or-live-y',
      context_length: 512000,
      top_provider: { max_completion_tokens: 65536 },
      architecture: { input_modalities: ['text', 'image'] },
      reasoning: { supported_efforts: ['none', 'low', 'high'] },
    },
    {
      // models.dev 已经收录的键不重复进 openRouter 段。
      id: 'deepseek/deepseek-live-x',
      context_length: 128000,
    },
  ],
}

test('一份实现：生成脚本与运行时模块共用同一份归一、合并、收窄函数引用', () => {
  assert.equal(CAPABILITY_SOURCES.modelsDev, 'https://models.dev/api.json')
  assert.equal(CAPABILITY_SOURCES.openRouter, 'https://openrouter.ai/api/v1/models')
  assert.equal(scriptModule.TRACKED_PROVIDERS, TRACKED_PROVIDERS)
  assert.equal(scriptModule.normalizeModel, normalizeModel)
  assert.equal(scriptModule.normalizeOpenRouterModel, normalizeOpenRouterModel)
  assert.equal(scriptModule.modelsDevCapabilities, modelsDevCapabilities)
  assert.equal(scriptModule.openRouterCapabilities, openRouterCapabilities)
  assert.equal(scriptModule.endpointNarrowings, endpointNarrowings)
  assert.equal(scriptModule.diffCapabilities, diffCapabilities)
  assert.equal(scriptModule.curatedConflicts, curatedConflicts)
  assert.equal(scriptModule.MAKER_PLATFORMS, MAKER_PLATFORMS)
  assert.equal(scriptModule.priceTuple, priceTuple)
  assert.equal(scriptModule.officialPrice, officialPrice)
  assert.equal(scriptModule.officialPrices, officialPrices)
})

test('现抓 URL 白名单：默认只允许 models.dev 和 OpenRouter 两个固定地址，拒绝其他地址且不发起请求', async () => {
  let called = false
  const fakeFetch = async () => {
    called = true
    return new Response('{}', { status: 200 })
  }
  await assert.rejects(
    () => fetchJsonBounded('https://evil.example/api.json', { fetchImpl: fakeFetch }),
    /allow|allowed|permitted|disallowed/i,
  )
  await assert.rejects(
    () => fetchJsonBounded('http://models.dev/api.json', { fetchImpl: fakeFetch }),
    /allow|allowed|permitted|disallowed/i,
  )
  assert.equal(called, false)
})

test('现抓成功：从本地假服务器抓取两个来源，完成归一、去重、按地址收窄，并标记 canonical source 与 ISO 时间', async (t) => {
  const seen = []
  const { baseUrl } = await startFakeServer(t, (req, res) => {
    seen.push(req.url)
    res.setHeader('content-type', 'application/json')
    if (req.url === '/models.dev.json') {
      res.end(JSON.stringify(SAMPLE_MODELS_DEV))
      return
    }
    if (req.url === '/openrouter.json') {
      res.end(JSON.stringify(SAMPLE_OPENROUTER))
      return
    }
    res.statusCode = 404
    res.end('{}')
  })

  const fixedNow = Date.parse('2026-12-11T08:30:00.000Z')
  const result = await fetchLiveCapabilities({
    sources: {
      modelsDev: `${baseUrl}/models.dev.json`,
      openRouter: `${baseUrl}/openrouter.json`,
    },
    timeoutMs: 2000,
    maxBytes: 1024 * 1024,
    now: () => fixedNow,
  })

  assert.deepEqual(seen.sort(), ['/models.dev.json', '/openrouter.json'])
  assert.equal(result.generated, '2026-12-11T08:30:00.000Z')
  assert.equal(result.source, 'live')
  assert.equal(result.modelsDev.source, CAPABILITY_SOURCES.modelsDev)
  assert.equal(result.openRouter.source, CAPABILITY_SOURCES.openRouter)
  assert.equal(result.endpoints.source, CAPABILITY_SOURCES.modelsDev)
  assert.deepEqual(result.modelsDev.models, {
    'deepseek-live-x': {
      contextWindow: 1000000,
      maxTokens: 131072,
      input: ['text', 'image'],
      reasoningEfforts: { low: 'low', high: 'high', max: 'max' },
    },
  })
  assert.deepEqual(result.openRouter.models, {
    'or-live-y': {
      contextWindow: 512000,
      maxTokens: 65536,
      input: ['text', 'image'],
      reasoningEfforts: { off: 'none', low: 'low', high: 'high' },
    },
  })
  assert.deepEqual(result.endpoints.narrowed, {
    'relay.example': {
      'deepseek-live-x': { input: ['text'], contextWindow: 256000 },
    },
  })
})

test('现抓超时：慢响应在配置的 timeoutMs 内被中止并返回超时原因', async (t) => {
  const timers = []
  t.after(() => { for (const timer of timers) clearTimeout(timer) })
  const { baseUrl } = await startFakeServer(t, (req, res) => {
    if (req.url === '/slow') {
      const timer = setTimeout(() => {
        if (!res.destroyed) {
          res.setHeader('content-type', 'application/json')
          res.end(JSON.stringify(SAMPLE_MODELS_DEV))
        }
      }, 3000)
      timer.unref()
      timers.push(timer)
      return
    }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(SAMPLE_OPENROUTER))
  })

  const started = Date.now()
  await assert.rejects(
    () => fetchLiveCapabilities({
      sources: { modelsDev: `${baseUrl}/slow`, openRouter: `${baseUrl}/fast` },
      timeoutMs: 120,
      maxBytes: 1024 * 1024,
    }),
    /timed out|timeout/i,
  )
  assert.ok(Date.now() - started < 1500, '应在 timeoutMs 后及时中止，不等慢接口')
})

test('现抓大小上限：超限时无论带 Content-Length 还是分块传输都会拒绝', async (t) => {
  const bigBody = JSON.stringify({
    deepseek: {
      models: {
        a: { id: 'deepseek-x', limit: { context: 1000 }, note: 'x'.repeat(3000) },
      },
    },
  })
  const { baseUrl } = await startFakeServer(t, (req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.url === '/content-length') {
      res.setHeader('content-length', String(Buffer.byteLength(bigBody)))
      res.end(bigBody)
      return
    }
    if (req.url === '/chunked') {
      res.flushHeaders()
      const chunk = Buffer.from(bigBody)
      for (let at = 0; at < chunk.length; at += 512) res.write(chunk.subarray(at, at + 512))
      res.end()
      return
    }
    res.end(JSON.stringify(SAMPLE_OPENROUTER))
  })

  for (const path of ['/content-length', '/chunked']) {
    await assert.rejects(
      () => fetchLiveCapabilities({
        sources: { modelsDev: `${baseUrl}${path}`, openRouter: `${baseUrl}/ok` },
        timeoutMs: 2000,
        maxBytes: 1024,
      }),
      /size limit|too large|exceed/i,
      path,
    )
  }
})

test('现抓校验：非 2xx、非法 JSON、空壳响应或低于 minModels 都报错', async (t) => {
  const { baseUrl } = await startFakeServer(t, (req, res) => {
    if (req.url === '/status-503') {
      res.statusCode = 503
      res.end('service unavailable')
      return
    }
    if (req.url === '/bad-json') {
      res.setHeader('content-type', 'text/html')
      res.end('<html>not json</html>')
      return
    }
    if (req.url === '/array-json') {
      res.setHeader('content-type', 'application/json')
      res.end('[]')
      return
    }
    if (req.url === '/empty-md') {
      res.setHeader('content-type', 'application/json')
      res.end('{}')
      return
    }
    if (req.url === '/empty-or') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ data: [] }))
      return
    }
    if (req.url === '/garbage-or') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ data: [{}] }))
      return
    }
    if (req.url === '/ok-md') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(SAMPLE_MODELS_DEV))
      return
    }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(SAMPLE_OPENROUTER))
  })

  await assert.rejects(
    () => fetchLiveCapabilities({ sources: { modelsDev: `${baseUrl}/status-503`, openRouter: `${baseUrl}/ok-or` }, timeoutMs: 2000, maxBytes: 1024 * 1024 }),
    /503/,
  )
  await assert.rejects(
    () => fetchLiveCapabilities({ sources: { modelsDev: `${baseUrl}/bad-json`, openRouter: `${baseUrl}/ok-or` }, timeoutMs: 2000, maxBytes: 1024 * 1024 }),
    /JSON/i,
  )
  await assert.rejects(
    () => fetchLiveCapabilities({ sources: { modelsDev: `${baseUrl}/array-json`, openRouter: `${baseUrl}/ok-or` }, timeoutMs: 2000, maxBytes: 1024 * 1024 }),
    /object|JSON/i,
  )
  await assert.rejects(
    () => fetchLiveCapabilities({ sources: { modelsDev: `${baseUrl}/empty-md`, openRouter: `${baseUrl}/ok-or` }, timeoutMs: 2000, maxBytes: 1024 * 1024 }),
    /models\.dev|model/i,
  )
  await assert.rejects(
    () => fetchLiveCapabilities({ sources: { modelsDev: `${baseUrl}/ok-md`, openRouter: `${baseUrl}/empty-or` }, timeoutMs: 2000, maxBytes: 1024 * 1024 }),
    /openrouter|model/i,
  )
  await assert.rejects(
    () => fetchLiveCapabilities({ sources: { modelsDev: `${baseUrl}/ok-md`, openRouter: `${baseUrl}/garbage-or` }, timeoutMs: 2000, maxBytes: 1024 * 1024 }),
    /openrouter|model/i,
  )
  await assert.rejects(
    () => fetchLiveCapabilities({ sources: { modelsDev: `${baseUrl}/ok-md`, openRouter: `${baseUrl}/ok-or` }, timeoutMs: 2000, maxBytes: 1024 * 1024, minModels: 2 }),
    /\b1 tracked model\b/,
  )
  assert.throws(
    () => buildCapabilityData(null, SAMPLE_OPENROUTER, { generated: '2026-12-11' }),
    /object/i,
  )
})

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dwb-cap-cache-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function fakeRouteContext() {
  const routes = new Map()
  const disposers = []
  const scope = {
    connection: {
      fetch: {
        register(route) {
          routes.set(route.path, route)
          return () => { routes.delete(route.path) }
        },
      },
    },
    effect(body) {
      const dispose = body()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
  }
  const ctx = {
    inject(_names, mount) { return mount(scope) },
    get: () => undefined,
    disposeAll() { for (const dispose of disposers.splice(0).reverse()) dispose() },
  }
  return { ctx, routes }
}

test('行配置校验：默认超时、大小上限和模型数下限可配置，非法值或未知键报错', () => {
  assert.deepEqual(parseModelSettingsConfig(), DEFAULT_MODEL_SETTINGS_CONFIG)
  assert.deepEqual(parseModelSettingsConfig({}), DEFAULT_MODEL_SETTINGS_CONFIG)
  assert.deepEqual(
    parseModelSettingsConfig({ capabilitiesTimeoutMs: 5000, capabilitiesMaxBytes: 4096, capabilitiesMinModels: 3 }),
    { capabilitiesRefreshDays: 7, capabilitiesTimeoutMs: 5000, capabilitiesMaxBytes: 4096, capabilitiesMinModels: 3, capabilitiesMaxModelDropPercent: 30, capabilitiesMaxPriceRatio: 10, capabilitiesMaxContextRatio: 4 },
  )
  assert.throws(() => parseModelSettingsConfig(null), /object/)
  assert.throws(() => parseModelSettingsConfig([]), /object/)
  assert.throws(() => parseModelSettingsConfig({ unknownField: 1 }), /unknownField/)
  assert.throws(() => parseModelSettingsConfig({ capabilitiesTimeoutMs: 50 }), /capabilitiesTimeoutMs/)
  assert.throws(() => parseModelSettingsConfig({ capabilitiesTimeoutMs: 999_999 }), /capabilitiesTimeoutMs/)
  assert.throws(() => parseModelSettingsConfig({ capabilitiesMaxBytes: 512 }), /capabilitiesMaxBytes/)
  assert.throws(() => parseModelSettingsConfig({ capabilitiesMinModels: 0 }), /capabilitiesMinModels/)
})

test('缓存路径与新旧判断：落在 $DSH_HOME/dsh-workbench/model-capabilities.json，仅严格晚于随包日期时用缓存', (t) => {
  const fakeHome = makeTempDir(t)
  assert.equal(
    join(workbenchDataDir({ DSH_HOME: fakeHome }), CAPABILITIES_CACHE_FILE),
    join(fakeHome, 'dsh-workbench', 'model-capabilities.json'),
  )
  // 随包日期是 YYYY-MM-DD（UTC 零点）：同一天之后的时间更新，早于或等于零点均以随包为准。
  assert.equal(isCacheNewer('2026-12-10T00:00:01.000Z', '2026-12-10'), true)
  assert.equal(isCacheNewer('2026-12-11T00:00:00.000Z', '2026-12-10'), true)
  assert.equal(isCacheNewer('2026-12-10T00:00:00.000Z', '2026-12-10'), false)
  assert.equal(isCacheNewer('2026-12-09T23:59:59.999Z', '2026-12-10'), false)
  assert.equal(isCacheNewer('not-a-date', '2026-12-10'), false)
  assert.equal(isCacheNewer('2026-12-11T00:00:00.000Z', 'not-a-date'), false)
})

test('缓存存储：启动和只读不联网；缓存更新用 live、旧于随包或损坏回退 bundled；刷新成功原子落盘、失败不动原缓存', async (t) => {
  const dir = makeTempDir(t)
  let requestCount = 0
  let mode = 'v1'
  const { baseUrl } = await startFakeServer(t, (req, res) => {
    requestCount++
    if (mode === 'fail-503') {
      res.statusCode = 503
      res.end('upstream error')
      return
    }
    res.setHeader('content-type', 'application/json')
    if (req.url === '/md') {
      res.end(JSON.stringify(SAMPLE_MODELS_DEV))
      return
    }
    res.end(JSON.stringify(SAMPLE_OPENROUTER))
  })

  const bundled = {
    ...GENERATED_CAPABILITIES,
    generated: '2026-12-10',
  }
  let nowMs = Date.parse('2026-12-11T02:00:00.000Z')
  const store = createCapabilitiesStore({
    dir,
    bundled,
    config: { capabilitiesMaxModelDropPercent: 100 },
    sources: { modelsDev: `${baseUrl}/md`, openRouter: `${baseUrl}/or` },
    now: () => nowMs,
  })
  t.after(() => store.dispose())

  // 启动与 GET 都不联网。
  assert.equal(requestCount, 0)
  const initial = store.get()
  assert.equal(requestCount, 0)
  assert.equal(initial.source, 'bundled')
  assert.equal(initial.generated, '2026-12-10')
  assert.equal(initial.modelsDev, bundled.modelsDev)

  // 写入一份比随包旧的缓存 -> 仍用 bundled。
  const cacheFile = join(dir, 'model-capabilities.json')
  writeFileSync(cacheFile, JSON.stringify({
    generated: '2026-12-09T23:00:00.000Z',
    source: 'live',
    modelsDev: { source: CAPABILITY_SOURCES.modelsDev, models: { 'old-model': { contextWindow: 1000 } } },
    openRouter: { source: CAPABILITY_SOURCES.openRouter, models: {} },
    endpoints: { source: CAPABILITY_SOURCES.modelsDev, narrowed: {} },
  }))
  assert.equal(store.get().source, 'bundled')
  assert.equal(store.get().generated, '2026-12-10')

  // 写入损坏的缓存 -> 仍安全回退 bundled。
  writeFileSync(cacheFile, '{broken json')
  assert.equal(store.get().source, 'bundled')
  writeFileSync(cacheFile, JSON.stringify({ generated: '2099-01-01T00:00:00.000Z', source: 'live', modelsDev: { source: 'x', models: {} } }))
  assert.equal(store.get().source, 'bundled')

  // 刷新成功 -> 抓假服务器、原子落盘且不留临时文件、GET 返回 live。
  const refreshed = await store.refresh()
  assert.equal(requestCount, 2)
  assert.equal(refreshed.source, 'live')
  assert.equal(refreshed.generated, '2026-12-11T02:00:00.000Z')
  assert.ok(Object.hasOwn(refreshed.modelsDev.models, 'deepseek-live-x'))
  assert.deepEqual(readdirSync(dir).sort(), [CAPABILITIES_REFRESH_FILE, CAPABILITIES_CACHE_FILE].sort(), '只有能力缓存和独立刷新状态，原子写后不残留临时文件')
  const onDiskBeforeFail = readFileSync(cacheFile, 'utf8')
  assert.equal(onDiskBeforeFail, JSON.stringify(refreshed) + '\n')
  const active = store.get()
  assert.equal(requestCount, 2, 'GET 读缓存不联网')
  assert.equal(active.source, 'live')
  assert.equal(active.generated, '2026-12-11T02:00:00.000Z')
  assert.ok(Object.hasOwn(active.modelsDev.models, 'deepseek-live-x'))

  // 再次刷新失败 -> 抛错、原缓存文件与 GET 结果完全不动。
  mode = 'fail-503'
  await assert.rejects(() => store.refresh(), /503/)
  assert.equal(readFileSync(cacheFile, 'utf8'), onDiskBeforeFail, '失败后原缓存文件字节不变')
  const afterFail = store.get()
  assert.equal(afterFail.source, 'live')
  assert.equal(afterFail.generated, '2026-12-11T02:00:00.000Z')
  assert.ok(Object.hasOwn(afterFail.modelsDev.models, 'deepseek-live-x'))
})

test('缓存存储：并发刷新合并为一次抓取，不重复请求两个来源', async (t) => {
  const dir = makeTempDir(t)
  let requests = 0
  const timers = []
  t.after(() => { for (const timer of timers) clearTimeout(timer) })
  const { baseUrl } = await startFakeServer(t, (req, res) => {
    requests++
    const timer = setTimeout(() => {
      if (!res.destroyed) {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(req.url === '/md' ? SAMPLE_MODELS_DEV : SAMPLE_OPENROUTER))
      }
    }, 30)
    timer.unref()
    timers.push(timer)
  })
  const store = createCapabilitiesStore({
    dir,
    bundled: { ...GENERATED_CAPABILITIES, generated: '2026-12-10' },
    config: { capabilitiesMaxModelDropPercent: 100 },
    sources: { modelsDev: `${baseUrl}/md`, openRouter: `${baseUrl}/or` },
    now: () => Date.parse('2026-12-11T03:00:00.000Z'),
  })
  t.after(() => store.dispose())
  const [first, second] = await Promise.all([store.refresh(), store.refresh()])
  assert.equal(requests, 2, '并发 refresh 只抓一次两个来源')
  assert.equal(first.generated, '2026-12-11T03:00:00.000Z')
  assert.deepEqual(second, first)
})

test('HTTP 接口：GET 返回当前生效数据，POST /refresh 现抓写缓存、失败回 { error } 且不动原数据，行配置生效，卸载注销路由', async (t) => {
  const dir = makeTempDir(t)
  let requests = 0
  let mode = 'ok'
  const timers = []
  t.after(() => { for (const timer of timers) clearTimeout(timer) })
  const { baseUrl } = await startFakeServer(t, (req, res) => {
    requests++
    if (mode === 'slow') {
      const timer = setTimeout(() => {
        if (!res.destroyed) {
          res.setHeader('content-type', 'application/json')
          res.end(JSON.stringify(SAMPLE_MODELS_DEV))
        }
      }, 3000)
      timer.unref()
      timers.push(timer)
      return
    }
    if (mode === 'oversize') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ pad: 'a'.repeat(4000) }))
      return
    }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(req.url === '/md' ? SAMPLE_MODELS_DEV : SAMPLE_OPENROUTER))
  })

  const { ctx, routes } = fakeRouteContext()
  registerRoutes(ctx, {}, {
    config: { capabilitiesTimeoutMs: 120, capabilitiesMaxBytes: 1024, capabilitiesMinModels: 1, capabilitiesMaxModelDropPercent: 100 },
    capabilitiesOptions: {
      dir,
      bundled: { ...GENERATED_CAPABILITIES, generated: '2026-12-10' },
      sources: { modelsDev: `${baseUrl}/md`, openRouter: `${baseUrl}/or` },
      now: () => Date.parse('2026-12-12T04:00:00.000Z'),
    },
  })
  t.after(() => ctx.disposeAll())

  // 注册阶段不联网。
  assert.equal(requests, 0)
  const getRoute = routes.get('/api/dsh-workbench.model-capabilities')
  const refreshRoute = routes.get('/api/dsh-workbench.model-capabilities/refresh')
  assert.ok(getRoute)
  assert.ok(refreshRoute)
  assert.deepEqual(getRoute.methods, ['GET'])
  assert.deepEqual(refreshRoute.methods, ['POST'])

  // GET 初始返回随包数据。
  const getRes1 = await getRoute.fetch(new Request('http://x/api/dsh-workbench.model-capabilities', { method: 'GET' }))
  assert.equal(getRes1.status, 200)
  assert.equal(getRes1.headers.get('cache-control'), 'no-store')
  const body1 = await getRes1.json()
  assert.equal(body1.source, 'bundled')
  assert.equal(body1.generated, '2026-12-10')
  assert.equal(requests, 0)

  // 方法不对回 405。
  const wrongMethod = await getRoute.fetch(new Request('http://x/api/dsh-workbench.model-capabilities', { method: 'POST' }))
  assert.equal(wrongMethod.status, 405)

  // POST /refresh 成功。
  const refreshRes = await refreshRoute.fetch(new Request('http://x/api/dsh-workbench.model-capabilities/refresh', { method: 'POST' }))
  assert.equal(refreshRes.status, 200)
  assert.equal(refreshRes.headers.get('cache-control'), 'no-store')
  const refreshed = await refreshRes.json()
  assert.equal(refreshed.source, 'live')
  assert.equal(refreshed.generated, '2026-12-12T04:00:00.000Z')
  assert.ok(Object.hasOwn(refreshed.modelsDev.models, 'deepseek-live-x'))
  assert.ok(Object.hasOwn(refreshed.openRouter.models, 'or-live-y'))
  assert.deepEqual(refreshed.endpoints.narrowed['relay.example']['deepseek-live-x'], { input: ['text'], contextWindow: 256000 })

  // GET 读回 live 缓存。
  const getRes2 = await getRoute.fetch(new Request('http://x/api/dsh-workbench.model-capabilities', { method: 'GET' }))
  const body2 = await getRes2.json()
  assert.equal(body2.source, 'live')
  assert.equal(body2.generated, '2026-12-12T04:00:00.000Z')

  // 行配置 capabilitiesTimeoutMs: 120 生效 -> 慢接口返回 504 { error }，原数据不动。
  mode = 'slow'
  const slowRes = await refreshRoute.fetch(new Request('http://x/api/dsh-workbench.model-capabilities/refresh', { method: 'POST' }))
  assert.equal(slowRes.status, 504)
  const slowBody = await slowRes.json()
  assert.equal(typeof slowBody.error, 'string')
  assert.match(slowBody.error, /timed out|timeout/i)
  assert.equal((await (await getRoute.fetch(new Request('http://x/api/dsh-workbench.model-capabilities'))).json()).generated, '2026-12-12T04:00:00.000Z')

  // 行配置 capabilitiesMaxBytes: 1024 生效 -> 超大响应返回 502 { error }，原数据不动。
  mode = 'oversize'
  const bigRes = await refreshRoute.fetch(new Request('http://x/api/dsh-workbench.model-capabilities/refresh', { method: 'POST' }))
  assert.equal(bigRes.status, 502)
  const bigBody = await bigRes.json()
  assert.equal(typeof bigBody.error, 'string')
  assert.match(bigBody.error, /size limit|exceed/i)
  assert.equal((await (await getRoute.fetch(new Request('http://x/api/dsh-workbench.model-capabilities'))).json()).generated, '2026-12-12T04:00:00.000Z')

  // 卸载时注销所有路由。
  ctx.disposeAll()
  assert.equal(routes.size, 0)
})

test('路由登记：每条路由都写明 requestBody（实验室里 GET 缺了它被 DSH 的 HTTP 桥当成流式请求，真实运行时回 400）', (t) => {
  const { ctx, routes } = fakeRouteContext()
  registerRoutes(ctx, {}, { capabilitiesOptions: { dir: makeTempDir(t) } })
  t.after(() => ctx.disposeAll())
  assert.ok(routes.size > 0)
  for (const [path, route] of routes) {
    assert.equal(route.requestBody, 'buffered', `${path} 没有写明 requestBody`)
  }
})

test('端到端串联：POST /refresh 返回的数据可直接传给 knownCapabilities、adoptCandidate 与 diffModelCapabilities，且手写条目优先', async (t) => {
  const { diffModelCapabilities, knownCapabilities } = await import('../lib/model-settings/capabilities.js')
  const { adoptCandidate } = await import('../src/client/model-settings/models.js')
  const dir = makeTempDir(t)
  const { baseUrl } = await startFakeServer(t, (req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.url === '/md') {
      res.end(JSON.stringify({
        ...SAMPLE_MODELS_DEV,
        minimax: {
          api: 'https://api.minimax.io/v1',
          models: {
            m4: {
              id: 'MiniMax-M4',
              reasoning: true,
              reasoning_options: [{ type: 'effort', values: ['low'] }],
              limit: { context: 64000, output: 16384 },
              modalities: { input: ['text'] },
            },
          },
        },
      }))
      return
    }
    res.end(JSON.stringify(SAMPLE_OPENROUTER))
  })
  const { ctx, routes } = fakeRouteContext()
  registerRoutes(ctx, {}, {
    config: { capabilitiesMaxModelDropPercent: 100 },
    capabilitiesOptions: {
      dir,
      bundled: { ...GENERATED_CAPABILITIES, generated: '2026-12-10' },
      sources: { modelsDev: `${baseUrl}/md`, openRouter: `${baseUrl}/or` },
      now: () => Date.parse('2026-12-12T07:00:00.000Z'),
    },
  })
  t.after(() => ctx.disposeAll())

  const livePayload = await (await routes.get('/api/dsh-workbench.model-capabilities/refresh')
    .fetch(new Request('http://x/api/dsh-workbench.model-capabilities/refresh', { method: 'POST' }))).json()
  assert.equal(livePayload.source, 'live')

  // 新模型走 livePayload（含收窄），手写条目 MiniMax-M4 依然优先于 livePayload 的冲突值。
  assert.equal(knownCapabilities('deepseek-live-x', 'https://relay.example/v1', livePayload).contextWindow, 256000)
  assert.equal(knownCapabilities('MiniMax-M4', undefined, livePayload).contextWindow, 1000000)
  const adopted = adoptCandidate({ id: 'or-live-y', origin: 'provider', maxTokens: 65536 }, 'pi-ai', undefined, livePayload)
  assert.equal(adopted.contextWindow, 512000)
  assert.equal('maxTokens' in adopted, false)

  const plan = diffModelCapabilities(
    [
      { id: 'deepseek-live-x', contextWindow: 1000000, input: ['text', 'image'], maxTokens: 4096 },
      { id: 'MiniMax-M4', contextWindow: 64000, input: ['text'] },
      { id: 'unlisted-model-z' },
    ],
    livePayload,
    { provider: 'relay', endpoint: 'https://relay.example/v1', family: 'pi-ai' },
  )
  assert.equal(plan.changes.some(item => item.field === 'maxTokens'), false)
  assert.deepEqual(plan.unknown, [{ provider: 'relay', model: 'unlisted-model-z' }])
  assert.deepEqual(plan.changes, [
    { provider: 'relay', model: 'deepseek-live-x', field: 'contextWindow', from: 1000000, to: 256000 },
    { provider: 'relay', model: 'deepseek-live-x', field: 'input', from: ['text', 'image'], to: ['text'] },
    { provider: 'relay', model: 'deepseek-live-x', field: 'reasoningEfforts', from: undefined, to: { low: 'low', high: 'high', max: 'max' } },
    { provider: 'relay', model: 'MiniMax-M4', field: 'contextWindow', from: 64000, to: 1000000 },
    { provider: 'relay', model: 'MiniMax-M4', field: 'input', from: ['text'], to: ['text', 'image'] },
    { provider: 'relay', model: 'MiniMax-M4', field: 'reasoningEfforts', from: undefined, to: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' } },
  ])
})

test('现抓防重定向绕过白名单：302 重定向到其他地址时立即拒绝且不发出第二次请求，fetch 选项明确带 redirect: error', async (t) => {
  let secondHopHits = 0
  const { baseUrl } = await startFakeServer(t, (req, res) => {
    if (req.url === '/redirect-md') {
      res.statusCode = 302
      res.setHeader('location', `${baseUrl}/evil-second-hop`)
      res.end()
      return
    }
    if (req.url === '/evil-second-hop') {
      secondHopHits++
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(SAMPLE_MODELS_DEV))
      return
    }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(SAMPLE_OPENROUTER))
  })

  await assert.rejects(
    () => fetchLiveCapabilities({
      sources: { modelsDev: `${baseUrl}/redirect-md`, openRouter: `${baseUrl}/or` },
      timeoutMs: 2000,
      maxBytes: 1024 * 1024,
    }),
    error => error?.code === 'disallowed' && /redirect/i.test(error.message),
  )
  assert.equal(secondHopHits, 0, '302 重定向目标绝不能被请求')

  // 无监听依赖的单元测试：验证传给 fetchImpl 的选项固定含 redirect: 'error'，且即使假 fetch 强行返回已重定向响应也拒绝。
  let capturedOptions
  await assert.rejects(
    () => fetchJsonBounded(CAPABILITY_SOURCES.modelsDev, {
      fetchImpl: async (_url, options) => {
        capturedOptions = options
        return { ok: true, status: 200, redirected: true, url: 'https://evil.example/api.json', headers: new Headers(), body: null, arrayBuffer: async () => Buffer.from('{}') }
      },
    }),
    /redirect|disallowed/i,
  )
  assert.equal(capturedOptions?.redirect, 'error')
})

test('feat#338 第一步：现抓结果带原厂价并写入同一份缓存，readActiveCapabilities 只读最新缓存且不联网，损坏价格被校验拒绝', async (t) => {
  const dir = makeTempDir(t)
  const pricedModelsDev = {
    deepseek: {
      api: 'https://api.deepseek.com/v1',
      models: {
        a: {
          id: 'deepseek-live-x',
          canonical_model_id: 'deepseek/deepseek-live-x',
          limit: { context: 1000000, output: 131072 },
          modalities: { input: ['text', 'image'] },
          cost: {
            input: 0.15, output: 0.6, cache_read: 0.003,
            tiers: [{ input: 0.3, output: 1.2, cache_read: 0.006, tier: { type: 'context', size: 200000 } }],
          },
        },
      },
    },
    relay: {
      api: 'https://relay.example/v1',
      models: {
        a: { id: 'deepseek-live-x', limit: { context: 256000 }, modalities: { input: ['text'] }, cost: { input: 99, output: 99 } },
      },
    },
  }
  let requests = 0
  const { baseUrl } = await startFakeServer(t, (req, res) => {
    requests++
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(req.url === '/md' ? pricedModelsDev : SAMPLE_OPENROUTER))
  })
  const bundled = { ...GENERATED_CAPABILITIES, generated: '2026-12-10' }

  // 尚无缓存时返回 bundled 且不联网。
  const before = readActiveCapabilities(dir, bundled)
  assert.equal(before.source, 'bundled')
  assert.equal(requests, 0)

  const store = createCapabilitiesStore({
    dir,
    bundled,
    config: { capabilitiesMaxModelDropPercent: 100 },
    sources: { modelsDev: `${baseUrl}/md`, openRouter: `${baseUrl}/or` },
    now: () => Date.parse('2026-12-12T08:00:00.000Z'),
  })
  t.after(() => store.dispose())
  const live = await store.refresh()
  assert.equal(requests, 2)
  assert.deepEqual(live.modelsDev.models['deepseek-live-x'].price, {
    cur: 'USD',
    rates: [0.15, 0.003, 0.6],
    tiers: [[200000, [0.3, 0.006, 1.2]]],
    from: 'deepseek',
  })

  // readActiveCapabilities 读同一份缓存，拿到 live 价格且不触发网络请求。
  const active = readActiveCapabilities(dir, bundled)
  assert.equal(requests, 2)
  assert.equal(active.source, 'live')
  assert.deepEqual(active.modelsDev.models['deepseek-live-x'].price, live.modelsDev.models['deepseek-live-x'].price)

  // isValidCapabilityDataset 校验 price 结构：合法通过，非法全部拒绝。
  assert.equal(isValidCapabilityDataset(active), true)
  const withPrice = price => ({
    generated: '2026-12-12T08:00:00.000Z',
    source: 'live',
    modelsDev: { source: CAPABILITY_SOURCES.modelsDev, models: { 'm-x': { contextWindow: 1000, price } } },
    openRouter: { source: CAPABILITY_SOURCES.openRouter, models: {} },
    endpoints: { source: CAPABILITY_SOURCES.modelsDev, narrowed: {} },
  })
  assert.equal(isValidCapabilityDataset(withPrice({ cur: 'CNY', rates: [1, 0.02, 4], from: 'deepseek' })), true)
  assert.equal(isValidCapabilityDataset(withPrice({ cur: 'USD', rates: [4, 0.2, 20, 5], from: 'anthropic', freeUntil: '2026-12-15' })), true)
  for (const bad of [
    null,
    { cur: 'EUR', rates: [1, 1, 2], from: 'x' },
    { cur: 'USD', rates: [1, 2], from: 'x' },
    { cur: 'USD', rates: [1, -0.1, 2], from: 'x' },
    { cur: 'USD', rates: [1, 1, 2], from: '' },
    { cur: 'USD', rates: [1, 1, 2], from: 'x', tiers: [[200000, [2, 2, 4]], [100000, [3, 3, 6]]] },
    { cur: 'USD', rates: [1, 1, 2], from: 'x', tiers: [[200000, [2, 2, 4]], [200000, [3, 3, 6]]] },
    { cur: 'USD', rates: [1, 1, 2], from: 'x', freeUntil: '2026-02-30' },
    { cur: 'USD', rates: [1, 1, 2], from: 'x', extra: 1 },
  ]) {
    assert.equal(isValidCapabilityDataset(withPrice(bad)), false, JSON.stringify(bad))
  }
  // 写入带损坏价格的缓存文件 -> readActiveCapabilities 自动回退 bundled。
  writeFileSync(join(dir, 'model-capabilities.json'), JSON.stringify(withPrice({ cur: 'USD', rates: [-1, 0, 1], from: 'bad' })))
  assert.equal(readActiveCapabilities(dir, bundled).source, 'bundled')
})

test('返工4 把新随包行并入旧缓存来源快照后，刷新缺报仍保留原厂值', t => {
  const dir = makeTempDir(t), generated = '2026-12-18', modelId = 'gpt-6.3-astra'
  const url = CAPABILITY_SOURCES.modelsDev
  const oldModels = Object.fromEntries(['alpha', 'beta', 'gamma', 'delta'].map(id => [id, {
    contextWindow: 128000, price: { cur: 'USD', rates: [2, .2, 8], from: 'openai' },
  }]))
  const dataset = (day, models) => ({
    generated: day,
    source: 'live',
    modelsDev: { source: url, models },
    openRouter: { source: CAPABILITY_SOURCES.openRouter, models: {} },
    endpoints: { source: url, narrowed: {} },
    sourceCounts: { modelsDev: Object.keys(models).length, openRouter: 0 },
    sourceSnapshots: {
      modelsDev: { source: url, generated: day, count: Object.keys(models).length, models, narrowed: {} },
      openRouter: { source: CAPABILITY_SOURCES.openRouter, generated: day, count: 0, models: {} },
    },
  })
  const cached = { ...dataset('2026-12-17', oldModels), refreshedAt: '2026-12-19T00:00:00.000Z' }
  const packagedModels = {
    ...oldModels,
    [modelId]: { contextWindow: 500000, price: { cur: 'USD', rates: [6, .6, 30], from: 'openai' } },
  }
  const bundled = { ...dataset(generated, packagedModels), source: 'bundled' }
  writeFileSync(join(dir, CAPABILITIES_CACHE_FILE), JSON.stringify(cached))

  const active = readActiveCapabilities(dir, bundled)
  assert.deepEqual(active.modelsDev.models[modelId], packagedModels[modelId])
  assert.deepEqual(active.sourceSnapshots.modelsDev.models[modelId], packagedModels[modelId])
  assert.equal(active.sourceSnapshots.modelsDev.count, 4)

  const refreshed = guardCapabilityUpdate(active, dataset('2026-12-20', oldModels), DEFAULT_MODEL_SETTINGS_CONFIG).data
  assert.equal(refreshed.modelsDev.models[modelId].contextWindow, 500000)
  assert.equal(officialPriceFor(modelId, refreshed).rates[0], 6)
  assert.deepEqual(refreshed.sourceSnapshots.modelsDev.models[modelId], packagedModels[modelId])
})

test('返工4 刷新采用新包快照时补存用此前缓存与随包合成的活动表', async t => {
  const dir = makeTempDir(t), modelId = 'gpt-6.3-astra', url = CAPABILITY_SOURCES.modelsDev
  const rows = Object.fromEntries(['alpha', 'beta', 'gamma', 'delta'].map(id => [id, {
    contextWindow: 128000, price: { cur: 'USD', rates: [2, .2, 8], from: 'openai' },
  }]))
  const source = { generated: '2026-12-17', count: 4, source: url, models: rows, narrowed: {} }
  const cached = {
    generated: '2026-12-17', source: 'live', refreshedAt: '2026-12-19T00:00:00.000Z',
    modelsDev: { source: url, models: rows },
    openRouter: { source: CAPABILITY_SOURCES.openRouter, models: {} },
    endpoints: { source: url, narrowed: {} },
    sourceCounts: { modelsDev: 4, openRouter: 0 },
    sourceSnapshots: {
      modelsDev: source,
      openRouter: { source: CAPABILITY_SOURCES.openRouter, generated: '2026-12-17', count: 0, models: {} },
    },
  }
  writeFileSync(join(dir, CAPABILITIES_CACHE_FILE), JSON.stringify(cached))
  const bundled = {
    generated: '2026-12-18', source: 'bundled',
    modelsDev: { source: url, models: { ...rows, [modelId]: { contextWindow: 500000, price: { cur: 'USD', rates: [6, .6, 30], from: 'openai' } } } },
    openRouter: { source: CAPABILITY_SOURCES.openRouter, models: {} },
    endpoints: { source: url, narrowed: {} },
    sourceCounts: { modelsDev: 5, openRouter: 0 },
    sourceSnapshots: {
      modelsDev: { ...source, generated: '2026-12-18', count: 5, models: { ...rows, [modelId]: { contextWindow: 500000, price: { cur: 'USD', rates: [6, .6, 30], from: 'openai' } } } },
      openRouter: cached.sourceSnapshots.openRouter,
    },
  }
  let beforeAdopt
  const store = createCapabilitiesStore({
    dir, bundled, config: { capabilitiesMaxModelDropPercent: 100 },
    fetchImpl: async url => Response.json(String(url).includes('models.dev') ? SAMPLE_MODELS_DEV : SAMPLE_OPENROUTER),
    beforeAdopt: previous => { beforeAdopt = previous },
  })
  t.after(() => store.dispose())
  await store.refresh()
  assert.equal(beforeAdopt.modelsDev.models[modelId].contextWindow, 500000)
  assert.equal(officialPriceFor(modelId, beforeAdopt).rates[0], 6)
})

test('返工4 实际列出数与保留旧模型集合分开，重复更新只和来源实际数量比', t => {
  const limits = { capabilitiesMaxModelDropPercent: 30, capabilitiesMaxPriceRatio: 10, capabilitiesMaxContextRatio: 4 }
  const snapshot = (ids, day, value = 1) => buildCapabilityData({
    openai: { api: 'https://api.openai.com/v1', models: Object.fromEntries(ids.map(id => [id, {
      id, limit: { context: 128000 }, modalities: { input: ['text', 'image'] },
      cost: { input: value, output: value * 2, cache_read: value / 10 },
    }])) },
  }, { data: ['router-a', 'router-b'].map(id => ({ id, context_length: 100000, architecture: { input_modalities: ['text'] } })) }, { generated: day })
  const bundled = snapshot(['a', 'b', 'c', 'd'], '2026-12-01')
  const firstListed = snapshot(['a', 'b', 'e', 'f'], '2026-12-02')
  const first = { ...guardCapabilityUpdate(bundled, firstListed, limits).data, source: 'live', refreshedAt: '2026-12-03T00:00:00.000Z' }
  const dir = makeTempDir(t)
  writeFileSync(join(dir, CAPABILITIES_CACHE_FILE), JSON.stringify(first))
  const active = readActiveCapabilities(dir, bundled)
  assert.equal(active.sourceSnapshots.modelsDev.count, 4)
  assert.deepEqual(Object.keys(active.sourceSnapshots.modelsDev.models).sort(), ['a', 'b', 'c', 'd', 'e', 'f'])

  const repriced = snapshot(['a', 'b', 'e', 'f'], '2026-12-03', 2)
  const second = guardCapabilityUpdate(active, repriced, limits).data
  assert.equal(second.incompleteRefresh, undefined)
  assert.equal(officialPriceFor('a', second).rates[0], 2)
  assert.equal(second.sourceSnapshots.modelsDev.count, 4)

  const churnDir = makeTempDir(t)
  const churnBundle = snapshot(['a', 'b', 'c', 'd', 'e'], '2026-12-01')
  let churn = { ...churnBundle, source: 'bundled' }
  let listed = ['a', 'b', 'c', 'd', 'e']
  for (let round = 1; round <= 10; round++) {
    listed = [...listed.slice(1), 'new-' + round]
    const monthDay = '2026-12-' + ('0' + (round + 1)).slice(-2)
    const refreshed = {
      ...guardCapabilityUpdate(churn, snapshot(listed, monthDay), limits).data,
      source: 'live',
      refreshedAt: '2026-12-20T00:00:00.000Z',
    }
    assert.equal(refreshed.incompleteRefresh, undefined, '第 ' + round + ' 轮不应拒绝来源')
    writeFileSync(join(churnDir, CAPABILITIES_CACHE_FILE), JSON.stringify(refreshed))
    churn = readActiveCapabilities(churnDir, churnBundle)
    assert.equal(churn.sourceSnapshots.modelsDev.count, 5)
    assert.equal(Object.keys(churn.sourceSnapshots.modelsDev.models).length, 5 + round)
  }
})

test('能力缓存建目录和新建临时文件保留系统错误，替换失败报 storage 并清理', async t => {
  const root = makeTempDir(t)
  const refresh = dir => {
    const store = createCapabilitiesStore({
      dir, fetchImpl: async url => Response.json(String(url).includes('models.dev') ? SAMPLE_MODELS_DEV : SAMPLE_OPENROUTER),
    })
    t.after(() => store.dispose())
    return store.refresh()
  }
  const file = join(root, 'file')
  writeFileSync(file, 'x')
  await assert.rejects(refresh(join(file, 'cache')), { code: 'ENOTDIR' })
  if (process.platform !== 'win32' && process.getuid() !== 0) {
    chmodSync(root, 0o500)
    try { await assert.rejects(refresh(root), { code: 'EACCES' }) }
    finally { chmodSync(root, 0o700) }
  }
  mkdirSync(join(root, CAPABILITIES_CACHE_FILE))
  await assert.rejects(refresh(root), { code: 'storage' })
  assert.deepEqual(readdirSync(root).sort(), ['file', CAPABILITIES_REFRESH_FILE, CAPABILITIES_CACHE_FILE].sort())
})

test('FW2-13 畸形推理档位不能覆盖可用缓存', async t => {
  const dir = makeTempDir(t)
  const source = structuredClone(SAMPLE_MODELS_DEV)
  const store = createCapabilitiesStore({ dir, now: () => Date.parse('2099-01-01'),
    fetchImpl: async url => Response.json(String(url).includes('models.dev') ? source : SAMPLE_OPENROUTER) })
  t.after(() => store.dispose())
  await store.refresh()
  const file = join(dir, CAPABILITIES_CACHE_FILE), before = readFileSync(file)
  source.deepseek.models.a.reasoning_options[0].values = [['low']]
  await assert.rejects(store.refresh(), { code: 'validation' })
  assert.deepEqual(readFileSync(file), before)
  assert.equal(store.get().source, 'live')
})

test('FW2-39 目录来源至少有一个可收录的非空模型标识', () => {
  for (const id of ['', ' ', ':suffix']) {
    assert.throws(() => buildCapabilityData(SAMPLE_MODELS_DEV, { data: [{ id, context_length: 1000 }] },
      { generated: '2026-12-10', minModels: 1 }), { code: 'validation' })
  }
})
