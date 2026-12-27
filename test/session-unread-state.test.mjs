import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { apply as applyOrganize } from '../lib/organize.js'
import { createOrganizeFile } from '../lib/organize-state.js'
import { applySessionUnreadRoute, createSessionUnreadService, readSessionUnreadState } from '../lib/session-unread-state.js'

const record = (sessionId, over = {}) => ({ sessionId, completedTurn: 0, failed: false, readTurn: 0, manualUnread: false, ...over })

function fixture(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dwb-host-unread-v2-'))
  t.after(() => execFileSync('/usr/bin/trash', [dir]))
  const organize = createOrganizeFile(dir)
  const official = controlledOfficial(options)
  return {
    dir, organize, official,
    archived: options.archived ?? new Set(),
    present: options.present ?? new Set(),
  }
}

function controlledOfficial({ present = new Set(), markDelay = undefined, deferMarkFrames = false } = {}) {
  const records = new Map()
  const frames = []
  const waiters = []
  const marks = []
  const returns = []
  const pendingMarkFrames = []
  let rejectNext = false
  let markGate = undefined
  const push = frame => {
    const waiter = waiters.shift()
    if (waiter) waiter({ value: frame, done: false })
    else frames.push(frame)
  }
  const setRecord = (item, emit = true) => { records.set(item.sessionId, item); if (emit) push({ type: 'changed', state: item }) }
  const mark = async (sessionId, action) => {
    marks.push({ sessionId, action })
    if (rejectNext) {
      rejectNext = false
      throw new Error('temporary mark failure')
    }
    if (!records.has(sessionId) && !present.has(sessionId)) throw new Error('session-status/not-found')
    const previous = records.get(sessionId) ?? record(sessionId)
    let next = { ...previous }
    if (action.type === 'unread') next.manualUnread = true
    if (action.type === 'read') {
      next.manualUnread = false
      next.readTurn = Math.max(next.readTurn, Math.min(action.throughTurn, next.completedTurn))
    }
    if (action.type === 'acknowledge') next.readTurn = Math.max(next.readTurn, Math.min(action.throughTurn, next.completedTurn))
    records.set(sessionId, next)
    if (markGate !== undefined) await markGate.promise
    if (markDelay !== undefined) await markDelay()
    const frame = { type: 'changed', state: next }
    if (deferMarkFrames) pendingMarkFrames.push(frame)
    else push(frame)
    return { ok: true }
  }
  return {
    marks, returns,
    set rejectNextMark(value) { rejectNext = value },
    set markGate(value) { markGate = value },
    push,
    pushBaseline(items = [...records.values()]) {
      records.clear()
      for (const item of items) records.set(item.sessionId, item)
      push({ type: 'baseline', items })
    },
    snapshot(id) { return records.get(id) },
    complete(item) { setRecord(item) },
    completeTurn(id) {
      const previous = records.get(id) ?? record(id)
      setRecord({ ...previous, completedTurn: previous.completedTurn + 1, failed: false })
    },
    flushMarkFrames() { for (const frame of pendingMarkFrames.splice(0)) push(frame) },
    end() { const waiter = waiters.shift(); waiter?.({ done: true }) },
    fail(error = new Error('stream failed')) { const waiter = waiters.shift(); waiter?.(Promise.reject(error)) },
    async mark(sessionId, action) { return mark(sessionId, action) },
    async *follow(signal) {
      try {
        while (!signal.aborted) {
          if (frames.length) { yield frames.shift(); continue }
          const next = await new Promise((resolve, reject) => {
            const wake = value => value instanceof Promise ? value.then(resolve, reject) : resolve(value)
            waiters.push(wake)
            signal.addEventListener('abort', () => resolve({ done: true }), { once: true })
          })
          if (next.done) return
          yield next.value
        }
      } finally {
        returns.push(true)
      }
    },
  }
}

function stateOnDisk(dir) {
  return JSON.parse(readFileSync(join(dir, 'session-unread.json'), 'utf8'))
}

async function waitFor(check, message = 'expected condition was not reached') {
  for (let i = 0; i < 200; i += 1) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.fail(message)
}

test('v2 merges legacy unread once, restores sessions absent from an empty baseline, and prunes deleted IDs', async t => {
  const f = fixture(t, { present: new Set(['saved', 'legacy', 'archived']), archived: new Set(['archived']) })
  await f.organize.apply({ op: 'setUnread', sessionIds: ['legacy'], unread: true })
  writeFileSync(join(f.dir, 'session-unread.json'), JSON.stringify({ version: 1, sessions: ['saved', 'deleted', 'archived'] }))
  const service = createSessionUnreadService({
    dir: f.dir, organize: f.organize, official: f.official,
    exists: async id => f.present.has(id), archived: () => f.archived,
    retryDelays: [0],
  })
  const task = service.start()
  f.official.pushBaseline([])
  await service.ready()
  await service.idle()
  assert.deepEqual(f.official.marks.map(item => item.sessionId), ['legacy', 'saved'])
  assert.deepEqual(stateOnDisk(f.dir), { version: 2, sessions: ['archived', 'legacy', 'saved'], legacyImported: true })
  await service.stop()
  await task
})

test('DSH 0.4 permanently deletes a closed session: its unread mark goes with it, and the others stay', async t => {
  const f = fixture(t, { present: new Set(['gone', 'kept']) })
  const dir = join(f.dir, 'dsh-workbench'), listeners = new Map(), disposers = []
  const { DSH_HOME } = process.env
  process.env.DSH_HOME = f.dir
  t.after(async () => {
    for (const dispose of disposers) await dispose?.()
    if (DSH_HOME === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = DSH_HOME
  })
  const scope = {
    connection: { fetch: { register: () => () => {} } }, sessionStatus: f.official, workspaceRegistry: { archivedSessionIds: [] },
    sessionPersistence: { stat: async id => (f.present.has(id) ? { header: { id } } : undefined) },
    sessionQuery: { readSession: async () => ({ events: [] }) }, sessions: { get: () => undefined },
    effect: install => { disposers.push(install()) }, on: (event, listener) => { listeners.set(event, listener) },
  }
  applyOrganize({ inject: (_names, mount) => mount(scope) })
  f.official.pushBaseline(['gone', 'kept'].map(id => record(id, { manualUnread: true })))
  const saved = () => readSessionUnreadState(dir).state.sessions
  await waitFor(() => saved().length === 2)
  f.present.delete('gone')
  listeners.get('workspace/session-deleted')({ sessionIds: ['gone'] })
  await waitFor(() => saved().length === 1, 'the deleted session is still marked unread')
  assert.deepEqual(saved(), ['kept'])
})

test('baseline records are authoritative and changed frames move unread IDs to the end', async t => {
  const f = fixture(t, { present: new Set(['a', 'b']) })
  writeFileSync(join(f.dir, 'session-unread.json'), JSON.stringify({ version: 2, sessions: ['a', 'b'] }))
  const service = createSessionUnreadService({ dir: f.dir, organize: f.organize, official: f.official, exists: async id => f.present.has(id), archived: () => new Set(), retryDelays: [0] })
  const task = service.start()
  f.official.pushBaseline([
    record('a', { completedTurn: 1, readTurn: 1 }),
    record('b', { completedTurn: 1, readTurn: 0 }),
  ])
  await service.ready()
  await service.idle()
  assert.deepEqual(stateOnDisk(f.dir).sessions, ['b'])
  f.official.complete(record('b', { completedTurn: 2, readTurn: 0 }))
  await service.idle()
  assert.deepEqual(stateOnDisk(f.dir).sessions, ['b'])
  f.official.complete(record('b', { completedTurn: 2, readTurn: 2 }))
  await service.idle()
  assert.deepEqual(stateOnDisk(f.dir).sessions, [])
  await service.stop(); await task
})

test('the official fake starts empty, marks a cold session, and advances completed turns independently', async () => {
  const controller = new AbortController()
  const official = controlledOfficial({ present: new Set(['cold', 'turn']), deferMarkFrames: true })
  const actions = []
  official.pushBaseline([])
  const follower = (async () => {
    for await (const frame of official.follow(controller.signal)) actions.push(frame)
  })()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(actions[0].type, 'baseline')
  assert.deepEqual(actions[0].items, [])
  await official.mark('cold', { type: 'unread' })
  assert.equal(actions.length, 1, 'mark success does not synthesize a push frame')
  official.completeTurn('turn')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(actions.at(-1).state.sessionId, 'turn')
  assert.equal(actions.at(-1).state.completedTurn, 1)
  assert.equal(actions.at(-1).state.manualUnread, false)
  official.flushMarkFrames()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(actions.at(-1).state.sessionId, 'cold')
  assert.equal(actions.at(-1).state.manualUnread, true)
  controller.abort()
  await follower
})

test('the official fake keeps acknowledge separate from explicit read and manual unread', async () => {
  const official = controlledOfficial({ present: new Set(['s']) })
  const initial = record('s', { completedTurn: 3, manualUnread: true })
  official.pushBaseline([initial])

  await official.mark('s', { type: 'acknowledge', throughTurn: 2 })
  assert.deepEqual(
    { manualUnread: official.snapshot('s').manualUnread, readTurn: official.snapshot('s').readTurn },
    { manualUnread: true, readTurn: 2 },
  )

  await official.mark('s', { type: 'read', throughTurn: 3 })
  assert.deepEqual(
    { manualUnread: official.snapshot('s').manualUnread, readTurn: official.snapshot('s').readTurn },
    { manualUnread: false, readTurn: 3 },
  )

  await official.mark('s', { type: 'unread' })
  assert.deepEqual(
    { manualUnread: official.snapshot('s').manualUnread, readTurn: official.snapshot('s').readTurn },
    { manualUnread: true, readTurn: 3 },
  )
})

test('unread order and the 5000 cap are deterministic', async t => {
  const ids = Array.from({ length: 5000 }, (_, i) => `s-${i}`)
  const f = fixture(t, { present: new Set([...ids, 'new']) })
  writeFileSync(join(f.dir, 'session-unread.json'), JSON.stringify({ version: 2, sessions: ids }))
  const service = createSessionUnreadService({ dir: f.dir, organize: f.organize, official: f.official, exists: async id => f.present.has(id), archived: () => new Set(), retryDelays: [0] })
  const task = service.start(); f.official.pushBaseline([]); await service.ready(); await service.idle()
  f.official.complete(record('new', { completedTurn: 1 }))
  await service.idle()
  const sessions = stateOnDisk(f.dir).sessions
  assert.equal(sessions.length, 5000)
  assert.equal(sessions[0], 's-1')
  assert.equal(sessions.at(-1), 'new')
  await service.stop(); await task
})

test('mark success and push are independent, and a delayed failed write retries on the next change', async t => {
  let fail = true
  const f = fixture(t, { present: new Set(['s']), deferMarkFrames: true })
  const service = createSessionUnreadService({
    dir: f.dir, organize: f.organize, official: f.official, exists: async () => true, archived: () => new Set(), retryDelays: [0],
    write: state => { if (fail) throw new Error('write failed'); return writeFileSync(join(f.dir, 'session-unread.json'), `${JSON.stringify(state)}\n`) },
  })
  const task = service.start(); f.official.pushBaseline([]); await service.ready();
  const mark = f.official.mark('s', { type: 'unread' })
  await mark
  assert.equal(existsSync(join(f.dir, 'session-unread.json')), false)
  fail = false
  f.official.complete(record('s', { completedTurn: 1, readTurn: 0 }))
  await service.idle()
  assert.deepEqual(stateOnDisk(f.dir).sessions, ['s'])
  await service.stop(); await task
})

test('a failed read-clear write does not mark the official session unread again', async t => {
  const f = fixture(t, { present: new Set(['s']) })
  let failWrites = false
  const service = createSessionUnreadService({
    dir: f.dir,
    organize: f.organize,
    official: f.official,
    exists: async id => f.present.has(id),
    archived: () => new Set(),
    retryInterval: 20,
    retryDelays: [0],
    write: state => {
      if (failWrites) throw new Error('read clear write failed')
      writeFileSync(join(f.dir, 'session-unread.json'), JSON.stringify(state))
    },
  })
  const task = service.start()
  f.official.pushBaseline([record('s', { completedTurn: 1, manualUnread: true })])
  await service.ready()
  await service.idle()
  assert.deepEqual(stateOnDisk(f.dir).sessions, ['s'])

  failWrites = true
  assert.equal(await service.toggle('s'), true)
  await service.idle()
  await new Promise(resolve => setTimeout(resolve, 45))
  assert.deepEqual(f.official.marks.map(item => item.action.type), ['read'])
  assert.deepEqual(stateOnDisk(f.dir).sessions, ['s'])

  failWrites = false
  await service.stop()
  await task
  assert.deepEqual(stateOnDisk(f.dir).sessions, [])
})

test('stream termination reconnects, ready becomes false until the next baseline, and iterator return is awaited', async t => {
  const f = fixture(t, { present: new Set(['s']) })
  const service = createSessionUnreadService({ dir: f.dir, organize: f.organize, official: f.official, exists: async id => f.present.has(id), archived: () => new Set(), retryDelays: [0] })
  const task = service.start()
  t.after(async () => { await service.stop(); await task })
  f.official.pushBaseline([])
  await service.ready()
  await service.idle()
  f.official.end()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(service.snapshot().ready, false)
  await service.idle()
  f.official.pushBaseline([])
  for (let i = 0; i < 20 && !service.snapshot().ready; i += 1) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(service.snapshot().ready, true)
  await service.stop()
  assert.ok(f.official.returns.length >= 1)
})

test('toggle serializes two shortcut requests against the latest requested target', async t => {
  const f = fixture(t, { present: new Set(['s']) })
  const service = createSessionUnreadService({ dir: f.dir, organize: f.organize, official: f.official, exists: async id => f.present.has(id), archived: () => new Set(), retryDelays: [0] })
  const task = service.start()
  f.official.pushBaseline([record('s')])
  await service.ready()
  const first = service.toggle('s')
  const second = service.toggle('s')
  await Promise.all([first, second])
  await service.idle()
  assert.deepEqual(f.official.marks.map(item => item.action.type), ['unread', 'read'])
  assert.deepEqual(stateOnDisk(f.dir).sessions, [])
  await service.stop(); await task
})

test('host toggle route serializes the official action and rejects malformed requests', async t => {
  const f = fixture(t, { present: new Set(['s']) })
  const service = createSessionUnreadService({ dir: f.dir, organize: f.organize, official: f.official, exists: async id => f.present.has(id), archived: () => new Set(), retryDelays: [0] })
  const task = service.start()
  f.official.pushBaseline([record('s')])
  await service.ready()
  let route
  applySessionUnreadRoute({ connection: { fetch: { register(value) { route = value; return () => {} } } } }, service)
  assert.equal((await route.fetch(new Request('http://dsh/toggle', { method: 'POST', body: '{}' }))).status, 400)
  assert.equal((await route.fetch(new Request('http://dsh/toggle', { method: 'POST', body: JSON.stringify({ sessionId: 's' }) }))).status, 200)
  await service.idle()
  assert.deepEqual(f.official.marks.map(item => item.action.type), ['unread'])
  await service.stop(); await task
})


test('a repeated unread update moves its ID to the end and persists the order', async t => {
  const f = fixture(t, { present: new Set(['a', 'b']) })
  writeFileSync(join(f.dir, 'session-unread.json'), JSON.stringify({ version: 2, sessions: ['a', 'b'] }))
  const service = createSessionUnreadService({ dir: f.dir, organize: f.organize, official: f.official, exists: async id => f.present.has(id), retryDelays: [0] })
  const task = service.start()
  f.official.pushBaseline([
    record('a', { completedTurn: 1 }),
    record('b', { completedTurn: 1 }),
  ])
  await service.ready()
  f.official.complete(record('a', { completedTurn: 1 }))
  await service.idle()
  assert.deepEqual(stateOnDisk(f.dir).sessions, ['b', 'a'])
  await service.stop()
  await task
})

test('a failed restore is retried without blocking another ID and a read frame cancels it', async t => {
  const f = fixture(t, { present: new Set(['a', 'b']) })
  writeFileSync(join(f.dir, 'session-unread.json'), JSON.stringify({ version: 2, sessions: ['a', 'b'] }))
  f.official.rejectNextMark = true
  const service = createSessionUnreadService({ dir: f.dir, organize: f.organize, official: f.official, exists: async id => f.present.has(id), retryInterval: 20, retryDelays: [0] })
  const task = service.start()
  f.official.pushBaseline([])
  await service.ready()
  await waitFor(() => f.official.marks.some(item => item.sessionId === 'b'))
  f.official.complete(record('a', { completedTurn: 1, readTurn: 1 }))
  await service.idle()
  const count = f.official.marks.filter(item => item.sessionId === 'a').length
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(f.official.marks.filter(item => item.sessionId === 'a').length, count)
  await service.stop()
  await task
})

test('clearing unread with a failed disk write never marks the official record unread again', async t => {
  const f = fixture(t, { present: new Set(['s']), deferMarkFrames: true })
  let failWrites = false
  const service = createSessionUnreadService({
    dir: f.dir, organize: f.organize, official: f.official,
    exists: async id => f.present.has(id), archived: () => new Set(),
    retryInterval: 20, retryDelays: [0],
    write: state => {
      if (failWrites) throw new Error('read clear write failed')
      writeFileSync(join(f.dir, 'session-unread.json'), JSON.stringify(state))
    },
  })
  const task = service.start()
  t.after(async () => { failWrites = false; await service.stop(); await task })
  f.official.pushBaseline([record('s', { completedTurn: 1, manualUnread: true })])
  await service.ready()
  await service.idle()
  assert.deepEqual(stateOnDisk(f.dir).sessions, ['s'])

  failWrites = true
  assert.equal(await service.toggle('s'), true)
  f.official.flushMarkFrames()
  await service.idle()
  await new Promise(resolve => setTimeout(resolve, 45))
  assert.deepEqual(f.official.marks.map(item => item.action.type), ['read'])
  assert.deepEqual(stateOnDisk(f.dir).sessions, ['s'])

  failWrites = false
  await service.stop()
  await task
  assert.deepEqual(stateOnDisk(f.dir).sessions, [])
})

test('an unread storage read failure never overwrites the existing file and retries later', async t => {
  const f = fixture(t, { present: new Set(['a', 'b']) })
  const original = JSON.stringify({ version: 2, sessions: ['a', 'b'] })
  writeFileSync(join(f.dir, 'session-unread.json'), original)
  let readable = false
  const service = createSessionUnreadService({
    dir: f.dir, organize: f.organize, official: f.official, retryInterval: 15, retryDelays: [0],
    read: dir => readable ? readSessionUnreadState(dir) : { unreadable: true },
  })
  const task = service.start()
  f.official.pushBaseline([])
  await service.ready()
  await service.idle()
  assert.equal(readFileSync(join(f.dir, 'session-unread.json'), 'utf8'), original)
  readable = true
  await waitFor(() => f.official.marks.length >= 2)
  assert.deepEqual(stateOnDisk(f.dir).sessions, ['a', 'b'])
  await service.stop()
  await task
})

for (const delayed of [false, true]) test('冷启动合并一千条未读恢复确认，正常已读和再次标记仍持久化，延迟=' + delayed, async t => {
  const ids = Array.from({ length: 1000 }, (_, i) => 's-' + String(i).padStart(34, '0'))
  const f = fixture(t, { present: new Set(ids), deferMarkFrames: delayed })
  let writes = 0, bytes = 0
  const service = createSessionUnreadService({
    dir: f.dir, organize: f.organize, official: f.official,
    read: () => ({ state: { version: 2, sessions: ids, legacyImported: true } }),
    write: state => { writes++; bytes += Buffer.byteLength(JSON.stringify(state, null, 2) + '\n') },
  })
  service.start()
  t.after(() => service.stop())
  f.official.pushBaseline([])
  await service.ready()
  await service.idle()
  f.official.flushMarkFrames()
  await service.idle()
  assert.equal(f.official.marks.length, ids.length)
  assert.deepEqual(service.snapshot().sessions, ids)
  t.diagnostic('恢复确认写入 ' + writes + ' 次，共 ' + bytes + ' 字节')
  assert.ok(writes <= 1)
  const before = writes
  f.official.complete(record(ids[0]))
  await service.idle()
  assert.equal(service.snapshot().sessions.includes(ids[0]), false)
  f.official.complete(record(ids[0], { manualUnread: true }))
  await service.idle()
  assert.equal(service.snapshot().sessions.at(-1), ids[0])
  assert.equal(writes, before + 2)
})
