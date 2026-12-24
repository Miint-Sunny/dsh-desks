/** Host-owned persistence for the official Session reading service. */
import { existsSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { isPlainObject, writeJsonConfig } from './data-dir.js'

export const SESSION_UNREAD_FILE = 'session-unread.json'
export const MAX_AUTOMATIC_UNREAD = 5000
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 200
export function defaultSessionUnreadState() {
  return { version: 2, sessions: [] }
}
export function parseSessionUnreadState(value) {
  if (!isPlainObject(value) || ![1, 2].includes(value.version) || !Array.isArray(value.sessions) || !value.sessions.every(validId)) {
    throw new Error('Invalid session unread state')
  }
  const state = { version: 2, sessions: [...new Set(value.sessions)] }
  if (value.legacyImported === true) state.legacyImported = true
  return state
}
export function readSessionUnreadState(dir) {
  let raw
  try {
    raw = readFileSync(join(dir, SESSION_UNREAD_FILE), 'utf8')
  } catch (error) {
    return error?.code === 'ENOENT'
      ? { state: defaultSessionUnreadState() }
      : { unreadable: true }
  }
  try {
    return { state: parseSessionUnreadState(JSON.parse(raw)) }
  } catch {
    return { state: defaultSessionUnreadState(), corrupt: true }
  }
}
function backupUnreadFile(dir) {
  const file = join(dir, SESSION_UNREAD_FILE)
  const target = existsSync(`${file}.bad`) ? `${file}.${Date.now()}.bad` : `${file}.bad`
  try {
    renameSync(file, target)
    return true
  } catch {
    return false
  }
}
function unreadOf(record) {
  return record?.manualUnread === true || (record?.completedTurn ?? 0) > (record?.readTurn ?? 0)
}

export function createSessionUnreadService(options = {}) {
  const {
    dir, organize, official, exists = async () => true, archived = () => [],
    maxUnread = MAX_AUTOMATIC_UNREAD, retryDelays = [2_000, 5_000, 15_000, 60_000],
    retryInterval = 60_000, read = readSessionUnreadState,
    write = state => writeJsonConfig(dir, SESSION_UNREAD_FILE, state),
  } = options
  if (typeof dir !== 'string' || !organize || typeof official?.follow !== 'function' || typeof official?.mark !== 'function') {
    throw new TypeError('Session unread service needs dir, organize, official.follow and official.mark')
  }
  let sessions = new Set()
  let records = new Map()
  let legacyImported = false
  let legacyAttempted = false
  let readable = false
  let loaded = false
  let persisted
  let baselineReady = false
  let closed = false
  let streamTask
  let controller
  let activeIterator
  let maintenanceTimer
  let queue = Promise.resolve()
  let stopResolve
  const stopped = new Promise(resolve => { stopResolve = resolve })
  let readyResolve
  let firstReadyDone = false
  const firstReady = new Promise(resolve => { readyResolve = resolve })
  const finishReady = value => { if (firstReadyDone) return; firstReadyDone = true; readyResolve(value) }
  const targets = new Map()
  const restoring = new Set()
  let recovering = false, needsRecovery = false, retryWrite = false
  const enqueue = operation => {
    const next = queue.then(operation)
    queue = next.catch(() => {})
    return next
  }
  const state = () => legacyImported ? { version: 2, sessions: [...sessions], legacyImported: true } : { version: 2, sessions: [...sessions] }
  const trim = () => {
    while (sessions.size > maxUnread) sessions.delete(sessions.values().next().value)
  }
  function update(record, move = true) {
    if (!validId(record?.sessionId)) return
    records.set(record.sessionId, record)
    if (unreadOf(record)) {
      if (move) sessions.delete(record.sessionId)
      sessions.add(record.sessionId)
      trim()
    } else sessions.delete(record.sessionId)
    if (targets.get(record.sessionId) === unreadOf(record)) targets.delete(record.sessionId)
  }
  function persist() {
    if (!readable) return
    const next = state()
    const serialized = JSON.stringify(next)
    retryWrite = false
    if (serialized === persisted) return
    try {
      write(next)
      persisted = serialized
    } catch { retryWrite = true }
  }
  function load() {
    let result
    try { result = read(dir) } catch { result = { unreadable: true } }
    readable = !result.unreadable && (!result.corrupt || backupUnreadFile(dir))
    if (!readable) return
    const disk = result.state
    persisted = result.corrupt ? undefined : JSON.stringify(disk)
    legacyImported = disk.legacyImported
    let saved = disk.sessions
    if (!legacyImported && !legacyAttempted) {
      legacyAttempted = true
      try {
        const legacy = organize.read()
        if (!legacy.corrupt) {
          saved = [...legacy.state.unread, ...saved]
          legacyImported = true
        }
      } catch { /* Retry legacy import on the next startup. */ }
    }
    sessions = new Set([...saved, ...sessions])
    // Frames received while disk access was unavailable are still authoritative.
    for (const record of records.values()) update(record, false)
    trim()
    loaded = true
    needsRecovery = sessions.size > 0
    persist()
  }
  async function recover() {
    if (closed || !baselineReady || !readable || !needsRecovery) return
    let archivedIds
    try { archivedIds = new Set(await archived()) } catch { return }
    recovering = true
    try {
      for (const id of [...sessions]) {
        if (closed || !baselineReady) return
        if (records.has(id) || archivedIds.has(id)) continue
        let found
        try { found = await exists(id) } catch { continue }
        if (closed || !baselineReady || records.has(id) || !sessions.has(id)) continue
        if (found === false) {
          sessions.delete(id)
          restoring.delete(id)
        } else {
          restoring.add(id)
          try { await official.mark(id, { type: 'unread' }) } catch { restoring.delete(id) }
        }
      }
    } finally {
      recovering = false
      needsRecovery = [...sessions].some(id => !records.has(id))
      persist()
    }
  }
  function frame(value) {
    if (value?.type === 'baseline') {
      records = new Map()
      targets.clear()
      restoring.clear()
      for (const record of value.items ?? []) update(record, false)
      baselineReady = true
      needsRecovery = [...sessions].some(id => !records.has(id))
      persist()
      void enqueue(recover)
      finishReady(true)
    } else if (value?.type === 'changed') {
      const record = value.state
      const confirmation = restoring.delete(record.sessionId) && record.manualUnread && record.completedTurn === 0
      update(record)
      // 恢复确认也要按到达顺序更新。合并这些确认的写入，真实的已读或新轮次仍立即保存。
      if (!confirmation || (!recovering && !restoring.size)) persist()
    }
  }
  function scheduleMaintenance() {
    if (closed) return
    maintenanceTimer = setTimeout(() => {
      void enqueue(async () => {
        if (closed) return
        if (!readable) load()
        if (retryWrite) persist()
        await recover()
      }).finally(scheduleMaintenance)
    }, retryInterval)
  }
  async function pause(ms) {
    let timer
    await Promise.race([new Promise(resolve => { timer = setTimeout(resolve, ms) }), stopped])
    clearTimeout(timer)
  }
  async function follow() {
    let failures = 0
    while (!closed) {
      controller = new AbortController()
      let iterator
      try {
        iterator = official.follow(controller.signal)[Symbol.asyncIterator]()
        activeIterator = iterator
        while (!closed) {
          const next = await iterator.next()
          if (closed || next.done) break
          frame(next.value)
          if (next.value?.type === 'baseline') failures = 0
        }
      } catch { /* Both EOF and errors reconnect with the same bounded backoff. */ }
      finally {
        baselineReady = false
        controller.abort()
        try { await iterator?.return?.() } catch {}
        if (activeIterator === iterator) activeIterator = undefined
      }
      if (!closed) {
        finishReady(false)
        const delay = retryDelays[Math.min(failures++, retryDelays.length - 1)] ?? 60_000
        await pause(delay)
      }
    }
  }
  function start() {
    if (!streamTask) {
      load()
      scheduleMaintenance()
      streamTask = follow()
    }
    return streamTask
  }
  async function stop() {
    closed = true
    baselineReady = false
    clearTimeout(maintenanceTimer)
    stopResolve()
    controller?.abort()
    try { await activeIterator?.return?.() } catch {}
    await streamTask
    await queue
    if (!readable) load()
    persist()
    finishReady(false)
  }
  async function idle() {
    for (;;) {
      const current = queue
      await current
      await new Promise(resolve => setImmediate(resolve))
      if (current === queue) return
    }
  }
  function toggle(id) {
    return enqueue(async () => {
      if (closed || !baselineReady || !validId(id)) return false
      const unread = !(targets.has(id) ? targets.get(id) : unreadOf(records.get(id)))
      targets.set(id, unread)
      try {
        await official.mark(id, unread ? { type: 'unread' } : { type: 'read', throughTurn: records.get(id)?.completedTurn ?? 0 })
        return true
      } catch {
        targets.delete(id)
        return false
      }
    })
  }
  function onDisposed(id) {
    return enqueue(async () => {
      if (closed || !validId(id)) return
      try {
        if (await exists(id) !== false) return
        sessions.delete(id)
        records.delete(id)
        restoring.delete(id)
        targets.delete(id)
        persist()
      } catch { /* A failed stat cannot establish deletion. */ }
    })
  }
  return {
    start, stop, dispose: stop, idle, toggle, onDisposed, ready: () => firstReady,
    snapshot: () => ({ sessions: [...sessions], ready: baselineReady, readable, loaded, dirty: JSON.stringify(state()) !== persisted }),
  }
}

export function applySessionUnreadRoute(scope, service) {
  return scope.connection.fetch.register({
    path: '/api/dsh-workbench.session-unread.toggle', methods: ['POST'], requestBody: 'buffered',
    fetch: async request => {
      let body
      try { body = await request.json() } catch { return Response.json({ ok: false, message: 'invalid request body' }, { status: 400 }) }
      if (!validId(body?.sessionId)) return Response.json({ ok: false, message: 'sessionId is required' }, { status: 400 })
      const ok = await service.toggle(body.sessionId)
      return Response.json({ ok }, { status: ok ? 200 : 409 })
    },
  })
}
