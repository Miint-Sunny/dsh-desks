import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createOrganizeStatusStore } from '../src/client/organize-unread.js'

test('official status store publishes availability and ignores an older refresh', async () => {
  const pending = []
  const store = createOrganizeStatusStore(() => new Promise(resolve => pending.push(resolve)))
  const old = store.load()
  const fresh = store.load({ fresh: true })
  pending[1]({ status: 200, body: { ok: true, state: { sessions: { s: { interrupted: { kind: 'stopped' } } } } } })
  await fresh
  pending[0]({ status: 200, body: { ok: true, state: { sessions: {} } } })
  await old
  assert.deepEqual(store.getSnapshot(), {
    available: true,
    sessions: { s: { interrupted: { kind: 'stopped' } } },
  })
})

test('status store marks data unavailable without inventing unread state', async () => {
  const store = createOrganizeStatusStore(async () => ({ status: 503, body: { ok: false } }))
  await store.load()
  assert.deepEqual(store.getSnapshot(), { available: false, sessions: {} })
})

test('status store re-reads once when a useful change arrives during an in-flight request', async () => {
  const pending = []
  const store = createOrganizeStatusStore(() => new Promise(resolve => pending.push(resolve)))
  const first = store.load()
  store.load({ followUp: true })
  pending[0]({ status: 200, body: { ok: true, state: { sessions: {} } } })
  await first
  assert.equal(pending.length, 2)
  pending[1]({ status: 200, body: { ok: true, state: { sessions: { s: { incomplete: { pending: true } } } } } })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(store.getSnapshot().sessions, { s: { incomplete: { pending: true } } })
})

test('重连发出的新请求已覆盖待补读的变化，不再多读一次', async () => {
  const pending = []
  const store = createOrganizeStatusStore(() => new Promise(resolve => pending.push(resolve)))
  const old = store.load()
  store.load({ followUp: true })
  const fresh = store.load({ fresh: true })
  const response = { status: 200, body: { ok: true, state: { sessions: {} } } }
  pending[1](response)
  await fresh
  pending[0](response)
  await old
  assert.equal(pending.length, 2)
})
