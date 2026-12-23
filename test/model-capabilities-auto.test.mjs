/** 每周能力表刷新只使用假抓取函数和假时钟，模型行与正式数据目录均不参与。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCapabilitiesStore, parseModelSettingsConfig } from '../lib/model-settings/capabilities-store.js'
import { CAPABILITY_SOURCES } from '../lib/model-settings/capabilities-source.js'
import { registerRoutes } from '../lib/model-settings/routes.js'

const DAY = 24 * 60 * 60 * 1000
const BUNDLED_AT = Date.parse('2026-12-01T00:00:00.000Z')
const BUNDLED = {
  generated: '2026-12-01',
  modelsDev: { source: CAPABILITY_SOURCES.modelsDev, models: { 'existing-model': { contextWindow: 1000 } } },
  openRouter: { source: CAPABILITY_SOURCES.openRouter, models: {} },
  endpoints: { source: CAPABILITY_SOURCES.modelsDev, narrowed: {} },
}
const MODELS_DEV = {
  openai: {
    api: 'https://api.openai.com/v1',
    models: { a: { id: 'existing-model', limit: { context: 2000, output: 1000 }, modalities: { input: ['text', 'image'] } } },
  },
}
const OPENROUTER = { data: [{ id: 'vendor/new-model', context_length: 3000 }] }

function fixture(t, options = {}) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), 'dwb-cap-auto-'))
  if (options.dir === undefined) t.after(() => rmSync(dir, { recursive: true, force: true }))
  const calls = []
  let time = options.time ?? BUNDLED_AT + 8 * DAY
  let mode = 'ok'
  const store = createCapabilitiesStore({
    dir,
    bundled: BUNDLED,
    config: options.config,
    now: () => time,
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      if (mode === 'failed') throw new TypeError('离线测试故障')
      if (mode === 'limited') return new Response('{}', { status: 429 })
      if (mode === 'invalid') return new Response('{}')
      return Response.json(url === CAPABILITY_SOURCES.modelsDev ? MODELS_DEV : OPENROUTER)
    },
  })
  t.after(() => store.dispose())
  return { dir, calls, store, setTime: value => { time = value }, setMode: value => { mode = value } }
}

test('自动刷新配置默认7天，可关闭或指定天数，拒绝负数与非整数', () => {
  assert.equal(parseModelSettingsConfig().capabilitiesRefreshDays, 7)
  assert.equal(parseModelSettingsConfig({ capabilitiesRefreshDays: 0 }).capabilitiesRefreshDays, 0)
  assert.equal(parseModelSettingsConfig({ capabilitiesRefreshDays: 3 }).capabilitiesRefreshDays, 3)
  for (const value of [-1, 0.5, '7', NaN]) {
    assert.throws(() => parseModelSettingsConfig({ capabilitiesRefreshDays: value }), /capabilitiesRefreshDays/)
  }
})

test('启动、只读与未过期的页面通知不抓，超过7天才抓两个固定来源一次', async t => {
  const f = fixture(t, { time: BUNDLED_AT + 7 * DAY })
  assert.equal(f.store.get().source, 'bundled')
  assert.equal(f.calls.length, 0)
  assert.equal((await f.store.maybeRefresh()).generated, BUNDLED.generated)
  assert.equal(f.calls.length, 0)
  f.setTime(BUNDLED_AT + 7 * DAY + 1)
  const live = await f.store.maybeRefresh()
  assert.equal(live.source, 'live')
  assert.equal(live.modelsDev.models['existing-model'].contextWindow, 2000)
  assert.deepEqual(f.calls.map(call => call.url).sort(), Object.values(CAPABILITY_SOURCES).sort())
  await f.store.maybeRefresh()
  f.store.get()
  assert.equal(f.calls.length, 2)
  for (const { init } of f.calls) {
    const headers = new Headers(init.headers)
    assert.equal(headers.has('authorization'), false)
    assert.equal(headers.has('cookie'), false)
    assert.equal(init.redirect, 'error')
  }
})

test('0关闭自动刷新，手动刷新仍可使用', async t => {
  const f = fixture(t, { config: { capabilitiesRefreshDays: 0 } })
  assert.equal((await f.store.maybeRefresh()).source, 'bundled')
  assert.equal(f.calls.length, 0)
  assert.equal((await f.store.refresh()).source, 'live')
  assert.equal(f.calls.length, 2)
})

test('失败保持旧表并静默返回，24小时冷却存盘且重建存储后有效', async t => {
  const f = fixture(t)
  f.setMode('failed')
  assert.equal((await f.store.maybeRefresh()).source, 'bundled')
  const attemptedCalls = f.calls.length
  assert.ok(attemptedCalls > 0)
  f.setTime(BUNDLED_AT + 9 * DAY - 1)
  await f.store.maybeRefresh()
  assert.equal(f.calls.length, attemptedCalls)
  const restarted = fixture(t, { dir: f.dir, time: BUNDLED_AT + 9 * DAY - 1 })
  await restarted.store.maybeRefresh()
  assert.equal(restarted.calls.length, 0)
  restarted.setTime(BUNDLED_AT + 9 * DAY)
  assert.equal((await restarted.store.maybeRefresh()).source, 'live')
  assert.equal(restarted.calls.length, 2)
})

test('多个页面通知及手动刷新并发只抓一份能力表', async t => {
  const f = fixture(t)
  const answers = await Promise.all([f.store.maybeRefresh(), f.store.maybeRefresh(), f.store.refresh(), f.store.maybeRefresh()])
  assert.equal(f.calls.length, 2)
  assert.ok(answers.every(value => value.generated === answers[0].generated))
})

test('坏数据不覆盖已有缓存，429没有重发且同样进入24小时冷却', async t => {
  const f = fixture(t)
  await f.store.refresh()
  const cachePath = join(f.dir, 'model-capabilities.json')
  const previous = readFileSync(cachePath, 'utf8')
  f.setTime(BUNDLED_AT + 16 * DAY)
  f.setMode('invalid')
  const beforeInvalid = f.calls.length
  assert.equal((await f.store.maybeRefresh()).source, 'live')
  assert.equal(readFileSync(cachePath, 'utf8'), previous)
  assert.equal(f.calls.length, beforeInvalid + 2)
  f.setTime(BUNDLED_AT + 17 * DAY)
  f.setMode('limited')
  const beforeLimited = f.calls.length
  assert.equal((await f.store.maybeRefresh()).source, 'live')
  assert.equal(f.calls.length, beforeLimited + 2)
  await f.store.maybeRefresh()
  assert.equal(f.calls.length, beforeLimited + 2)
  assert.equal(readFileSync(cachePath, 'utf8'), previous)
})

test('页面通知路由只更新能力表，失败回旧表，模型行文件逐字节不变', async t => {
  const f = fixture(t)
  const rowsPath = join(f.dir, 'model-rows.json')
  const rows = JSON.stringify([{ id: 'existing-model', contextWindow: 500, maxTokens: 7 }, { id: 'unfilled-model' }])
  writeFileSync(rowsPath, rows)
  const routes = new Map()
  const disposers = []
  const scope = {
    connection: { fetch: { register: route => { routes.set(route.path, route); return () => routes.delete(route.path) } } },
    effect: action => { const cleanup = action(); if (typeof cleanup === 'function') disposers.push(cleanup) },
  }
  const ctx = { inject: (_names, mount) => mount(scope), get: () => { throw new Error('自动刷新不得访问模型行服务') } }
  registerRoutes(ctx, {}, { capabilities: f.store })
  t.after(() => { for (const cleanup of disposers.reverse()) cleanup() })
  const route = routes.get('/api/dsh-workbench.model-capabilities/open')
  assert.ok(route)
  assert.equal(route.requestBody, 'buffered')
  const response = await route.fetch(new Request('http://local/api/dsh-workbench.model-capabilities/open', { method: 'POST' }))
  assert.equal(response.status, 200)
  assert.equal((await response.json()).source, 'live')
  assert.equal(readFileSync(rowsPath, 'utf8'), rows)
  f.setTime(BUNDLED_AT + 16 * DAY)
  f.setMode('failed')
  const failed = await route.fetch(new Request('http://local/api/dsh-workbench.model-capabilities/open', { method: 'POST' }))
  assert.equal(failed.status, 200)
  assert.equal((await failed.json()).source, 'live')
  assert.equal(readFileSync(rowsPath, 'utf8'), rows)
  assert.equal((await route.fetch(new Request('http://local/api/dsh-workbench.model-capabilities/open'))).status, 405)
})
