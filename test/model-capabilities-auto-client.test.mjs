import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadClient } from './react-harness.mjs'

const CLIENT = new URL('../lib/client.js', import.meta.url)
const OLD = {
  generated: '2026-12-10', source: 'bundled',
  modelsDev: { source: 'https://models.dev/api.json', models: {} },
  openRouter: { source: 'https://openrouter.ai/api/v1/models', models: {} },
  endpoints: { source: 'https://models.dev/api.json', narrowed: {} },
}
const FRESH = {
  ...OLD, generated: '2026-12-18T08:30:00.000Z', source: 'live',
  modelsDev: { ...OLD.modelsDev, models: {
    'relay-chat': { contextWindow: 1000000, maxTokens: 9999, input: ['text', 'image'], reasoningEfforts: { low: 'low' } },
  } },
}
const context = () => ({ configForms: { describe: () => ({}) }, settingsSchema: {} })

test('打开时先读取旧能力表再通知宿主，后台完成只替换能力数据', async () => {
  const calls = []
  let release
  const client = loadClient(CLIENT, { fetch: async (url, init) => {
    calls.push([url, init.method])
    return { ok: true, json: async () => url.endsWith('/open')
      ? new Promise(resolve => { release = resolve }) : OLD }
  } })
  const store = client.get('createModelsStore')(context())
  const initial = store.getSnapshot()
  const pending = store.openCapabilities()
  await client.react.settle()
  assert.deepEqual(store.getSnapshot().capabilities, OLD)
  release(FRESH)
  await pending
  assert.deepEqual(store.getSnapshot().capabilities, FRESH)
  assert.equal(store.getSnapshot().rows, initial.rows)
  assert.equal(store.getSnapshot().namespaces, initial.namespaces)
  assert.deepEqual(calls, [
    ['api/dsh-workbench.model-capabilities', 'GET'],
    ['api/dsh-workbench.model-capabilities/open', 'POST'],
  ])
})

test('后台刷新失败沿用旧表，较迟返回的后台结果也不能覆盖手动更新', async () => {
  let release
  let failing = true
  const client = loadClient(CLIENT, { fetch: async (url) => {
    if (!url.endsWith('/open')) return { ok: true, json: async () => OLD }
    if (failing) throw new Error('offline')
    return { ok: true, json: () => new Promise(resolve => { release = resolve }) }
  } })
  const store = client.get('createModelsStore')(context())
  await store.openCapabilities()
  assert.deepEqual(store.getSnapshot().capabilities, OLD)
  failing = false
  const pending = store.openCapabilities()
  await client.react.settle()
  const manual = { ...FRESH, generated: '2026-12-19' }
  store.setCapabilities(manual)
  release(FRESH)
  await pending
  assert.deepEqual(store.getSnapshot().capabilities, manual)
})
