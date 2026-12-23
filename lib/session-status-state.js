/** Session outcomes and crash recovery, stored outside the model conversation. */
import { existsSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { isPlainObject, writeJsonConfig } from './data-dir.js'
import { wrapUpFold, wrapUpInit } from './wrapup-state.js'
import { cardsFold, cardsInit, CARD_RECORD } from './session-cards-state.js'

export const SESSION_STATUS_FILE = 'session-status.json'
const text = value => typeof value === 'string' && value.trim() !== ''
const copy = value => JSON.parse(JSON.stringify(value))
const HOST_EXIT = { kind: 'interrupted' }
const MAX_STEP_LENGTH = 200
const MAX_REASON_LENGTH = 300

export function defaultSessionStatusState() {
  return { version: 1, sessions: {}, active: {}, decisions: {}, turns: {} }
}

function check(condition) {
  if (!condition) throw new Error('Invalid workbench session status')
}

function bounded(value, limit = MAX_STEP_LENGTH) {
  if (!text(value)) return undefined
  return value.trim().slice(0, limit)
}

function legacyReasonCode(value) {
  if (value === '已停止') return 'manual-stop'
  if (value === 'DSH 在本轮完成前退出') return 'host-exit'
  if (typeof value === 'string' && value.startsWith('运行出错')) return 'error'
  return 'unknown-cancel'
}

function parseReason(value) {
  if (text(value)) return { code: legacyReasonCode(value) }
  check(isPlainObject(value) && text(value.code))
  return {
    code: value.code,
    ...(text(value.raw) ? { raw: bounded(value.raw, MAX_REASON_LENGTH) } : {}),
  }
}

function parseDecision(value) {
  if (!isPlainObject(value) || !text(value.id)) return undefined
  if (value.kind === 'proposal') return text(value.title) ? { id: value.id, kind: 'proposal', title: bounded(value.title) } : undefined
  if (!text(value.question)) return undefined
  if (value.options !== undefined && (!Array.isArray(value.options) || !value.options.every(text))) return undefined
  return { id: value.id, kind: 'question', question: bounded(value.question), ...(value.options === undefined ? {} : { options: value.options.map(item => bounded(item)) }) }
}

function parseTurn(value) {
  if (!isPlainObject(value) || !Number.isInteger(value.turn) || value.turn < 0) return undefined
  return {
    turn: value.turn,
    ...(value.reason === undefined ? {} : { reason: storedTurnReason(value.reason) }),
    ...(value.result === 'completed' ? { result: 'completed' } : {}),
    ...(isPlainObject(value.tasks) ? { tasks: copy(value.tasks) } : {}),
    ...(text(value.lastStep) ? { lastStep: bounded(value.lastStep) } : {}),
    ...(text(value.currentTask) ? { currentTask: bounded(value.currentTask) } : {}),
  }
}

function storedTurnReason(reason) {
  if (!isPlainObject(reason) || !text(reason.kind)) return { kind: 'unknown' }
  if (reason.kind === 'error') {
    return { kind: 'error', ...(isPlainObject(reason.error) ? {
      error: {
        ...(text(reason.error.code) ? { code: bounded(reason.error.code, 80) } : {}),
        ...(text(reason.error.message) ? { message: bounded(reason.error.message, MAX_REASON_LENGTH) } : {}),
      },
    } : {}) }
  }
  if (reason.kind === 'aborted') {
    const cause = isPlainObject(reason.reason) ? reason.reason : {}
    return { kind: 'aborted', reason: {
      kind: text(cause.kind) ? bounded(cause.kind, 80) : 'legacy',
      ...(text(cause.reason) ? { reason: bounded(cause.reason, MAX_REASON_LENGTH) } : {}),
    } }
  }
  return { kind: bounded(reason.kind, 80) }
}

function parseStatus(status) {
  check(isPlainObject(status))
  const { waiting, incomplete, interrupted, result } = status
  check(result === undefined || result === 'completed')
  if (waiting !== undefined) {
    check(isPlainObject(waiting) && (waiting.kind === 'proposal' && text(waiting.title) || waiting.kind !== 'proposal' && text(waiting.question)))
    check(waiting.options === undefined || Array.isArray(waiting.options) && waiting.options.every(text))
  }
  if (incomplete !== undefined) {
    check(isPlainObject(incomplete))
    if (incomplete.pending === true && incomplete.completed === undefined && incomplete.total === undefined) {
      // Historical records only carried the unfinished flag.
    } else {
      check(Number.isInteger(incomplete.completed) && incomplete.completed >= 0)
      check(Number.isInteger(incomplete.total) && incomplete.total > incomplete.completed)
      check(incomplete.next === undefined || text(incomplete.next))
      check(incomplete.remaining === undefined || Number.isInteger(incomplete.remaining) && incomplete.remaining > 0)
    }
  }
  if (interrupted !== undefined) {
    check(isPlainObject(interrupted) && ['stopped', 'cancelled', 'error', 'host-exit'].includes(interrupted.kind))
    check(interrupted.reason !== undefined)
    const reason = parseReason(interrupted.reason)
    interrupted.reason = reason
    if (interrupted.lastStep !== undefined) check(text(interrupted.lastStep))
    if (interrupted.lastStep !== undefined) interrupted.lastStep = bounded(interrupted.lastStep)
  }
  return copy(status)
}

export function parseSessionStatusState(value) {
  check(isPlainObject(value) && value.version === 1 && isPlainObject(value.sessions))
  const state = defaultSessionStatusState()
  for (const [id, status] of Object.entries(value.sessions)) {
    check(text(id))
    try { state.sessions[id] = parseStatus(status) } catch {}
  }
  for (const [id, decisions] of Object.entries(isPlainObject(value.decisions) ? value.decisions : {})) {
    if (!text(id) || !Array.isArray(decisions)) continue
    state.decisions[id] = decisions.map(parseDecision).filter(item => item !== undefined)
  }
  for (const [id, turn] of Object.entries(isPlainObject(value.turns) ? value.turns : {})) {
    if (!text(id)) continue
    const parsed = parseTurn(turn)
    if (parsed !== undefined) state.turns[id] = parsed
  }
  for (const [id, active] of Object.entries(isPlainObject(value.active) ? value.active : {})) {
    if (!text(id) || !isPlainObject(active) || !Number.isInteger(active.turn)) continue
    try { state.sessions[id] = parseStatus(active.status) } catch { continue }
    state.turns[id] = { ...state.turns[id], turn: active.turn, reason: HOST_EXIT }
  }
  return state
}

function backupStatusFile(dir) {
  const file = join(dir, SESSION_STATUS_FILE)
  if (!existsSync(file)) return true
  const plain = `${file}.bad`
  const target = existsSync(plain) ? `${file}.${Date.now()}.bad` : plain
  try { renameSync(file, target); return true } catch { return false }
}

function load(dir) {
  try {
    return { available: true, writable: true, state: parseSessionStatusState(JSON.parse(readFileSync(join(dir, SESSION_STATUS_FILE), 'utf8'))) }
  } catch (error) {
    if (error?.code === 'ENOENT') return { available: true, writable: true, state: defaultSessionStatusState() }
    return { available: false, writable: backupStatusFile(dir), state: defaultSessionStatusState() }
  }
}

export function readSessionStatusState(dir) {
  return load(dir).state
}

function todoSummary(todos) {
  const valid = todos.filter(todo => isPlainObject(todo) && text(todo.content) && text(todo.status))
  if (valid.length === 0 && todos.length > 0) return { pending: true }
  const pending = valid.filter(todo => todo.status !== 'completed')
  return {
    completed: valid.length - pending.length,
    total: valid.length,
    ...(pending.length ? { next: bounded(pending[0].content) } : {}),
    ...(pending.length > 1 ? { remaining: pending.length - 1 } : {}),
  }
}

function pendingDecisions(active) {
  const wrap = Array.isArray(active.wrap?.entries) ? active.wrap.entries.at(-1) : undefined
  const decisions = []
  if (wrap?.ask && wrap.answer === undefined) {
    decisions.push({
      id: wrap.callId ?? 'wrap', kind: 'question', question: bounded(wrap.ask),
      ...(wrap.actions?.length ? { options: wrap.actions.map(action => action.label) } : {}),
    })
  }
  for (const card of Array.isArray(active.cards?.cards) ? active.cards.cards : []) {
    if (card.turn === active.turn && card.state === 'pending') {
      decisions.push({ id: card.id, kind: 'proposal', title: bounded(card.title) })
    }
  }
  return decisions
}

function waitingOf(decisions) {
  const first = decisions?.[0]
  if (!first) return undefined
  const { id, ...waiting } = first
  return waiting
}

function lastStepOf(active) {
  return active.lastStep
}

function interruption(reason, lastStep) {
  let value
  if (reason?.kind === 'error') {
    const detail = reason.error?.message ?? reason.error?.code
    value = { kind: 'error', reason: { code: 'error', ...(text(detail) ? { raw: bounded(detail, MAX_REASON_LENGTH) } : {}) } }
  } else if (reason?.kind === 'interrupted' || reason?.kind === 'aborted' && reason.reason?.kind === 'disposed') {
    value = { kind: 'host-exit', reason: { code: 'host-exit' } }
  } else if (reason?.kind === 'aborted') {
    const cause = reason.reason?.kind
    if (cause === 'user') value = { kind: 'stopped', reason: { code: 'manual-stop' } }
    else if (cause === 'parent') value = { kind: 'cancelled', reason: { code: 'parent-cancel' } }
    else if (cause === 'hook') value = { kind: 'cancelled', reason: { code: 'hook-rejected', raw: bounded(reason.reason.reason, MAX_REASON_LENGTH) } }
    else value = { kind: 'cancelled', reason: { code: 'unknown-cancel' } }
  }
  return value && { ...value, ...(text(lastStep) ? { lastStep: bounded(lastStep) } : {}) }
}

function outcome(active, reason) {
  const status = {}
  if (reason?.kind === 'completed') status.result = 'completed'
  const waiting = waitingOf(pendingDecisions(active))
  if (waiting) status.waiting = waiting
  if (active.tasks?.pending === true || active.tasks?.total > active.tasks?.completed) status.incomplete = active.tasks
  const stopped = interruption(reason, lastStepOf(active))
  if (stopped) status.interrupted = stopped
  if (status.result === 'completed' && Object.keys(status).length === 1) return {}
  return status
}

function toolStep(data) {
  if (['wrap_up', 'propose_session', 'todo_write'].includes(data.name)) return undefined
  let args
  try { args = JSON.parse(data.arguments) } catch { return undefined }
  return [args?.description, data.name].find(text)
}

export function applySessionStatusEvent(state, sessionId, event) {
  if (!text(sessionId)) return state
  const next = {
    ...state, sessions: { ...state.sessions }, active: { ...state.active },
    decisions: { ...state.decisions }, turns: { ...state.turns },
  }
  const data = event.data ?? {}
  if (event.type === 'turn/start') {
    delete next.sessions[sessionId]
    delete next.decisions[sessionId]
    delete next.turns[sessionId]
    next.active[sessionId] = { turn: data.turn, wrap: wrapUpInit(), cards: cardsInit() }
    return next
  }
  const previous = next.active[sessionId]
  if (!previous) {
    if (event.type === CARD_RECORD && event.ignorable === true && ['start', 'here', 'dismiss'].includes(data.action)) {
      const decisions = Array.isArray(next.decisions[sessionId]) ? next.decisions[sessionId] : []
      next.decisions[sessionId] = decisions.filter(item => item.id !== data.cardId)
      const status = { ...next.sessions[sessionId] }
      delete status.waiting
      const waiting = waitingOf(next.decisions[sessionId])
      if (waiting) status.waiting = waiting
      next.sessions[sessionId] = status
    }
    return next
  }
  let wrap = previous.wrap
  let cards = previous.cards
  try { wrap = wrapUpFold(previous.wrap, event) } catch {}
  try { cards = cardsFold(previous.cards, event) } catch {}
  const active = { ...previous, wrap, cards }
  next.active[sessionId] = active
  if (event.type === 'todo/write' && Array.isArray(data.todos)) {
    active.tasks = todoSummary(data.todos)
    active.currentTask = bounded(data.todos.find(todo => isPlainObject(todo) && todo.status === 'in_progress' && text(todo.content))?.content)
  }
  if (event.type === 'tool/call') active.lastStep = toolStep(data) ?? active.lastStep
  next.decisions[sessionId] = pendingDecisions(active)
  if (event.type === 'turn/end') {
    const status = outcome(active, data.reason)
    if (Object.keys(status).length === 0) {
      delete next.sessions[sessionId]
      delete next.decisions[sessionId]
      delete next.turns[sessionId]
    } else {
      next.sessions[sessionId] = status
      next.turns[sessionId] = {
        turn: active.turn, reason: storedTurnReason(data.reason ?? { kind: 'interrupted' }),
        ...(data.reason?.kind === 'completed' ? { result: 'completed' } : {}),
        ...(active.tasks ? { tasks: active.tasks } : {}),
        ...(text(active.lastStep) ? { lastStep: bounded(active.lastStep) } : {}),
        ...(text(active.currentTask) ? { currentTask: bounded(active.currentTask) } : {}),
      }
    }
    delete next.active[sessionId]
  }
  return next
}

function storedState(state) {
  const turns = { ...state.turns }
  for (const [id, active] of Object.entries(state.active)) {
    turns[id] = {
      ...turns[id], turn: active.turn, reason: HOST_EXIT,
      ...(active.tasks ? { tasks: active.tasks } : {}),
      ...(text(active.lastStep) ? { lastStep: bounded(active.lastStep) } : {}),
      ...(text(active.currentTask) ? { currentTask: bounded(active.currentTask) } : {}),
    }
  }
  return {
    ...state,
    turns,
    active: Object.fromEntries(Object.entries(state.active).map(([id, active]) => [id, {
      turn: active.turn, status: outcome(active, HOST_EXIT),
    }])),
  }
}

export function createSessionStatusTracker(options = {}) {
  const initial = options.state ? { state: options.state, available: true, writable: true } : load(options.dir)
  let state = initial.state
  let available = initial.available
  let writable = initial.writable
  const save = options.write ?? (next => writeJsonConfig(options.dir, SESSION_STATUS_FILE, storedState(next)))
  const flush = () => {
    if (!writable) return
    try { save(state); available = true } catch { available = false }
  }
  const onEvent = (sessionId, event) => {
    let next
    const beforeDecision = state.decisions[sessionId]
    const beforeTasks = state.active[sessionId]?.tasks
    try { next = applySessionStatusEvent(state, sessionId, event) } catch { return }
    const before = state.sessions[sessionId]
    state = next
    const persist = ['turn/start', 'turn/end', 'todo/write', CARD_RECORD, 'user/message'].includes(event.type)
    if (persist && (event.type === 'turn/start' || event.type === 'turn/end' || JSON.stringify(before) !== JSON.stringify(state.sessions[sessionId])
      || JSON.stringify(beforeDecision) !== JSON.stringify(state.decisions[sessionId])
      || JSON.stringify(beforeTasks) !== JSON.stringify(state.active[sessionId]?.tasks))) flush()
  }
  const onDisposed = sessionId => {
    const active = state.active[sessionId]
    if (active) onEvent(sessionId, { type: 'turn/end', data: { turn: active.turn, reason: HOST_EXIT } })
  }
  const onDeleted = sessionId => {
    if (!text(sessionId)) return
    delete state.sessions[sessionId]
    delete state.active[sessionId]
    delete state.decisions[sessionId]
    delete state.turns[sessionId]
    flush()
  }
  const reconcile = async exists => {
    const ids = new Set([...Object.keys(state.sessions), ...Object.keys(state.decisions), ...Object.keys(state.turns)])
    let changed = false
    for (const id of ids) {
      try {
        if (await exists(id) !== false) continue
      } catch { continue }
      delete state.sessions[id]
      delete state.active[id]
      delete state.decisions[id]
      delete state.turns[id]
      changed = true
    }
    if (changed) flush()
  }
  const visibleSessions = () => Object.fromEntries(Object.entries(state.sessions).map(([id, value]) => [id, copy(value)]))
  return {
    onEvent, onDisposed, onDeleted, reconcile,
    dispose() { for (const id of Object.keys(state.active)) onDisposed(id) },
    available: () => available,
    read: () => ({ version: 1, sessions: visibleSessions(), active: {} }),
  }
}

export function applySessionStatusRoute(scope, tracker) {
  return scope.connection.fetch.register({
    path: '/api/dsh-workbench.session-status', methods: ['GET'], requestBody: 'buffered',
    fetch: () => Response.json({ ok: tracker.available(), state: tracker.available() ? tracker.read() : defaultSessionStatusState() }, {
      headers: { 'cache-control': 'no-store' },
    }),
  })
}
