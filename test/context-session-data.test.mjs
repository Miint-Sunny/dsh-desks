import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registerHooks } from 'node:module'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

globalThis.__dwbContextCheckedLog = undefined
globalThis.__dwbContextBoundService = undefined
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@deepseek-ai/dsh-session') {
      return {
        url: 'data:text/javascript,' + encodeURIComponent(`export function checkSessionLog(id, header, events, inheritedEventCount, mode) {
          globalThis.__dwbContextCheckedLog = { id, header, events, inheritedEventCount, mode }
          return { header, events: [...events], inheritedEventCount }
        }`),
        format: 'module',
        shortCircuit: true,
      }
    }
    if (specifier === '@deepseek-ai/dsh-app-boot') {
      return { url: 'data:text/javascript,export const getDshRuntimeVersion = () => globalThis.__dwbContextVersion ?? "0.3.0-rc.5"', format: 'module', shortCircuit: true }
    }
    if (specifier === '@deepseek-ai/dsh-session-data') {
      const gate = globalThis.__dwbContextImportGate
      if (gate) {
        const source = `globalThis.__dwbContextImportGate.started.resolve(); await globalThis.__dwbContextImportGate.release.promise;
          export class ArraySessionData { constructor(log) { Object.assign(this, log) } append(events) { this.events.push(...events) } }`
        return { url: 'data:text/javascript,' + encodeURIComponent(source), format: 'module', shortCircuit: true }
      }
      return {
        url: 'data:text/javascript,' + encodeURIComponent(`
          export class ReadonlyArraySessionData {
            constructor(log, service) { Object.assign(this, log); this.service = service; globalThis.__dwbContextBoundService = service }
            append() { const error = new Error('session data is read-only'); error.code = 'SESSION_DATA_READONLY'; throw error }
          }
          export class ArraySessionData extends ReadonlyArraySessionData {
            append(events) { this.events.push(...events) }
          }
        `),
        format: 'module',
        shortCircuit: true,
      }
    }
    return next(specifier, context)
  },
})
const { apply: applyContext } = await import('../lib/context.js')

test('cold context measurements prepare Sessions from service-bound readonly data', async t => {
  const contextModule = await import('../lib/context.js')
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(manifest.peerDependencies['@deepseek-ai/dsh-session-data'], '>=0.3.0-rc.1 <0.5.0-0')
  const priorHome = process.env.DSH_HOME
  const home = mkdtempSync(join(tmpdir(), 'dwb-context-session-data-'))
  process.env.DSH_HOME = home
  t.after(() => {
    if (priorHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = priorHome
    rmSync(home, { recursive: true, force: true })
  })

  const sessionData = { identity: 'fixture-session-data-service' }
  const sessionId = 'cold-session'
  const header = { id: sessionId, version: 4, createdAt: 1, isSeeded: false }
  const events = [
    { seq: 0, time: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'hello' }] } },
  ]
  let route
  let prepared
  let measured
  const scope = {
    sessionData,
    connection: { fetch: { register(value) { route = value; return () => {} } } },
    sessionQuery: { async observeSession() {
      return { header, events, cursor: 0, inheritedEventCount: 0, source: 'prepared', [Symbol.dispose]() {} }
    } },
    sessions: {
      get() { return undefined },
      prepare(data, options) {
        prepared = { data, options }
        if (data.events.length && data.events.at(-1).type !== 'session/end-seed') {
          data.append([{ type: 'session/end-seed', data: {} }])
        }
        return { id: sessionId, seq: data.events.length, header, data }
      },
    },
    tokenMeter: {
      estimateMessage: message => message.content?.[0]?.text?.length ?? 0,
      measure(session) {
        measured = session
        return { logRevision: 1, nodes: [], totalTokens: 0 }
      },
    },
    effect(register) { return register() },
  }
  const hostServices = new Set(['connection', 'sessionData', 'sessionQuery', 'sessions', 'tokenMeter'])
  const missing = contextModule.inject.filter(service => !hostServices.has(service))
  const mounted = missing.length === 0
  if (mounted) await applyContext(scope)
  assert.equal(mounted, true, `the context row should mount with its used services, missing: ${missing.join(', ')}`)
  assert.equal(typeof route.fetch, 'function')
  const response = await route.fetch(new Request(`http://localhost/api/dsh-workbench.context?sessionId=${sessionId}`))
  assert.equal(response.status, 200)
  assert.deepEqual(globalThis.__dwbContextCheckedLog, { id: sessionId, header, events, inheritedEventCount: 0, mode: 'detached' })
  assert.equal(globalThis.__dwbContextBoundService, sessionData)
  assert.equal(prepared.data.service, sessionData)
  assert.deepEqual(prepared.options, { mode: 'create' })
  assert.equal(measured.data.service, sessionData)
  assert.equal(prepared.data.constructor.name, 'ArraySessionData')
  assert.deepEqual(prepared.data.events.map(event => event.type), ['user/message', 'session/end-seed'])
})

test('上下文的压缩历史按摘要时刻的日锁和峰谷算，预估按实际输入选档且不写锁', async t => {
  const prior = process.env.DSH_HOME
  const home = mkdtempSync(join(tmpdir(), 'context-cost-'))
  process.env.DSH_HOME = home
  t.after(() => {
    if (prior === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prior
    rmSync(home, { recursive: true, force: true })
  })
  const dir = join(home, 'dsh-workbench')
  mkdirSync(dir)
  const locks = join(dir, 'usage-prices.json')
  const saved = JSON.stringify({ version: 2, prices: {
    ['2026-12-07\0old-model']: { cur: 'USD', rates: [3, .1, 5], from: 'vendor' },
  } })
  writeFileSync(locks, saved)
  const at = Date.parse('2026-12-07T01:00:00Z')
  const events = [{ type: 'request/context', time: at - 1, data: { provider: 'p', model: 'claude-haiku-5.5' } }]
  for (const model of ['old-model', 'deepseek-v4-flash']) {
    events.push(
      { type: 'compaction/start', time: at - 1, data: { compactionId: model, turn: null } },
      { type: 'compaction/summary', time: at, data: { compactionId: model, model, provider: 'p', usage: { inputTokens: 1e6 } } },
      { type: 'compaction/end', time: at + 1, data: { compactionId: model, turn: null } },
    )
  }
  let route, used = 99400
  const live = { seq: events.length }
  const sessionQuery = { async observeSession(id) {
    return { source: 'live', header: { id }, events, inheritedEventCount: 0, cursor: events.length - 1,
      projections: { values: { contextPressure: { projectedTokens: used } } }, [Symbol.dispose]() {} }
  } }
  await applyContext({
    sessionQuery, sessions: { get: () => live },
    tokenMeter: { measure: () => ({ nodes: [], totalTokens: used }) },
    connection: { fetch: { register(r) { route = r; return () => {} } } },
    effect: fn => fn(),
  })
  const read = async id => (await route.fetch(new Request('http://localhost/context?sessionId=' + id))).json()
  const first = await read('short')
  assert.deepEqual(first.records.map(r => [r.at, r.cost, r.cur]), [[at - 1, 3, 'USD'], [at - 1, 2, 'CNY']])
  assert.equal(first.estimate.cold, .011)
  used++
  const next = await read('long')
  assert.equal(next.estimate.cold, (100001 * .5 + 2000 * 2.5) / 1e6)
  assert.equal(next.estimate.warm, (99401 * .05 + 600 * .5) / 1e6 + 2000 * 2.5 / 1e6)
  assert.equal(readFileSync(locks, 'utf8'), saved)
})

test('unloading context while host API imports are pending does not register its route afterward', async t => {
  t.after(() => hooks.deregister())
  const started = Promise.withResolvers(), release = Promise.withResolvers()
  globalThis.__dwbContextImportGate = { started, release }
  t.after(() => { delete globalThis.__dwbContextImportGate })
  let routeRegistrations = 0, effectsAfterUnload = 0
  const service = { estimateMessage() {}, measure() {} }
  const cleanups = []
  const ctx = {
    fiber: { uid: 1 },
    connection: { fetch: { register() { routeRegistrations++; return () => {} } } },
    sessionData: {},
    sessionQuery: {},
    sessions: {},
    tokenMeter: service,
    effect(register) {
      if (this.fiber.uid === null) {
        effectsAfterUnload++
        throw Object.assign(new Error('cannot create effect on inactive context'), { code: 'INACTIVE_EFFECT' })
      }
      const cleanup = register()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return cleanup
    },
  }

  const result = applyContext(ctx)
  await started.promise
  ctx.fiber.uid = null
  release.resolve()
  let loadError
  try { await result } catch (error) { loadError = error }
  // Cordis drains effects only after the pending apply has returned.
  for (const cleanup of cleanups.reverse()) await cleanup?.()

  assert.equal(effectsAfterUnload, 0)
  assert.equal(routeRegistrations, 0)
  assert.equal(loadError, undefined)
})
