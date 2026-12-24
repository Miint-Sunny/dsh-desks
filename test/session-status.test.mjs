import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  applySessionStatusEvent,
  applySessionStatusRoute,
  createSessionStatusTracker,
  defaultSessionStatusState,
  parseSessionStatusState,
  readSessionStatusState,
} from '../lib/session-status-state.js'

const event = (type, data) => ({ type, data })

test('session status fold derives waiting, incomplete and interrupted state and clears on the next turn', () => {
  let state = defaultSessionStatusState()
  state = applySessionStatusEvent(state, 's1', event('turn/start', { turn: 1 }))
  state = applySessionStatusEvent(state, 's1', event('todo/write', {
    todos: [
      { content: '已完成步骤', status: 'completed' },
      { content: '下一步', status: 'in_progress' },
      { content: '最后一步', status: 'pending' },
    ],
  }))
  state = applySessionStatusEvent(state, 's1', event('tool/call', {
    turn: 1, step: 1, callId: 'c1', name: 'wrap_up',
    arguments: JSON.stringify({ recap: '完成一部分', ask: '继续吗？', actions: ['继续', '停止'] }),
  }))
  state = applySessionStatusEvent(state, 's1', event('turn/end', {
    turn: 1,
    reason: { kind: 'aborted', reason: { kind: 'user' } },
  }))
  assert.deepEqual(state.sessions.s1, {
    waiting: { kind: 'question', question: '继续吗？', options: ['继续', '停止'] },
    incomplete: { completed: 1, total: 3, next: '下一步', remaining: 1 },
    interrupted: { kind: 'stopped', reason: { code: 'manual-stop' } },
  })

  state = applySessionStatusEvent(state, 's1', event('turn/start', { turn: 2 }))
  assert.deepEqual(state.sessions.s1, undefined)
})

test('代码模式的子调用提出的问题和新会话提议也算等待处理，处理后撤下', () => {
  const dispatch = (type, id, name, extra) => ({ type, data: { rootCallId: 'root', parentCallId: 'root', subCallId: `root:ptc:${id}`, name, ...extra } })
  const wrap = { arguments: { recap: '做完一半', ask: '继续吗？', actions: ['继续', '停止'] } }
  const fold = events => events.reduce((state, item) => applySessionStatusEvent(state, 's1', item), defaultSessionStatusState())
  const end = event('turn/end', { turn: 3, reason: { kind: 'completed' } })
  const asked = fold([event('turn/start', { turn: 3 }), dispatch('tool/ptc-dispatch-start', 1, 'wrap_up', wrap),
    dispatch('tool/ptc-dispatch', 1, 'wrap_up', { ...wrap, isError: false, content: [] }), end])
  assert.deepEqual(asked.sessions.s1?.waiting, { kind: 'question', question: '继续吗？', options: ['继续', '停止'] })

  const card = { ok: true, card: { title: '补测试', brief: '覆盖空订单。', options: {} } }
  const proposed = fold([event('turn/start', { turn: 3 }),
    dispatch('tool/ptc-dispatch', 2, 'propose_session', { arguments: {}, isError: false, content: [], meta: card }), end])
  assert.deepEqual(proposed.sessions.s1?.waiting, { kind: 'proposal', title: '补测试' })
  const settled = applySessionStatusEvent(proposed, 's1', { type: 'plugin:dsh-workbench/session-card', ignorable: true, data: { cardId: 'root:ptc:2', action: 'dismiss' } })
  assert.equal(settled.sessions.s1, undefined)
})

test('session status fold records errors and host exits for an active turn', () => {
  let state = defaultSessionStatusState()
  state = applySessionStatusEvent(state, 's2', event('turn/start', { turn: 4 }))
  state = applySessionStatusEvent(state, 's2', event('tool/call', {
    name: 'bash',
    arguments: JSON.stringify({ command: '运行测试' }),
  }))
  state = applySessionStatusEvent(state, 's2', event('turn/end', {
    turn: 4,
    reason: { kind: 'error', error: { code: 'TIMEOUT', message: '模型请求超时' } },
  }))
  assert.deepEqual(state.sessions.s2, {
    interrupted: { kind: 'error', reason: { code: 'error', raw: '模型请求超时' }, lastStep: 'bash' },
  })

  let trackerState = defaultSessionStatusState()
  const tracker = createSessionStatusTracker({
    state: trackerState,
    write: next => { trackerState = next },
  })
  tracker.onEvent('s3', event('turn/start', { turn: 8 }))
  tracker.onEvent('s3', event('tool/call', {
    name: 'write_file',
    arguments: JSON.stringify({ path: 'report.md' }),
  }))
  tracker.onDisposed('s3')
  assert.deepEqual(tracker.read().sessions.s3, {
    interrupted: { kind: 'host-exit', reason: { code: 'host-exit' }, lastStep: 'write_file' },
  })
})

test('session status fold keeps a normal completion result in turn metadata without a display record', () => {
  let state = defaultSessionStatusState()
  state = applySessionStatusEvent(state, 's4', event('turn/start', { turn: 1 }))
  state = applySessionStatusEvent(state, 's4', event('turn/end', {
    turn: 1,
    reason: { kind: 'completed' },
  }))
  assert.equal(state.sessions.s4, undefined)
  assert.equal(state.turns.s4, undefined)
  state = applySessionStatusEvent(state, 's4', event('turn/start', { turn: 2 }))
  assert.equal(state.sessions.s4, undefined)
})

test('session status persists across tracker instances and treats corrupt data as empty', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dwb-session-status-'))
  try {
    const tracker = createSessionStatusTracker({ dir })
    tracker.onEvent('s1', event('turn/start', { turn: 1 }))
    tracker.onEvent('s1', event('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } }))
    assert.deepEqual(readSessionStatusState(dir).sessions.s1, { interrupted: { kind: 'stopped', reason: { code: 'manual-stop' } } })
    assert.deepEqual(createSessionStatusTracker({ dir }).read().sessions.s1, { interrupted: { kind: 'stopped', reason: { code: 'manual-stop' } } })

    writeFileSync(join(dir, 'session-status.json'), '{bad')
    assert.deepEqual(readSessionStatusState(dir), defaultSessionStatusState())
    assert.deepEqual(parseSessionStatusState(defaultSessionStatusState()), defaultSessionStatusState())
  } finally {
    execFileSync('/usr/bin/trash', [dir])
  }
})

function statusDirectory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dwb-status-'))
  t.after(() => execFileSync('/usr/bin/trash', [dir]))
  return dir
}

test('an unfinished turn is durable before shutdown and becomes an interruption after a cold restart', t => {
  const dir = statusDirectory(t)
  const first = createSessionStatusTracker({ dir })
  first.onEvent('s', event('turn/start', { turn: 3 }))
  first.onEvent('s', event('todo/write', { todos: [{ content: '写入文件', status: 'in_progress' }] }))
  assert.equal(first.read().sessions.s, undefined)
  const recovered = createSessionStatusTracker({ dir })
  assert.deepEqual(recovered.read().sessions.s, {
    incomplete: { completed: 0, total: 1, next: '写入文件' },
    interrupted: { kind: 'host-exit', reason: { code: 'host-exit' } },
  })
  recovered.onEvent('s', event('turn/start', { turn: 4 }))
  assert.equal(recovered.read().sessions.s, undefined)
  recovered.onEvent('s', event('turn/end', { turn: 4, reason: { kind: 'completed' } }))
  assert.equal(createSessionStatusTracker({ dir }).read().sessions.s, undefined)
})

test('proposal waiting follows successful pending cards and disappears after the card is handled', t => {
  const tracker = createSessionStatusTracker({ dir: statusDirectory(t) })
  tracker.onEvent('s', event('turn/start', { turn: 1 }))
  tracker.onEvent('s', event('tool/call', { turn: 1, callId: 'c', name: 'propose_session', arguments: JSON.stringify({ title: '整理记录', brief: '处理记录' }) }))
  tracker.onEvent('s', event('tool/result', {
    message: { toolCallId: 'c', content: [] },
    meta: { ok: true, card: { title: '整理记录', brief: '处理记录', options: {} } },
  }))
  tracker.onEvent('s', event('turn/end', { turn: 1, reason: { kind: 'completed' } }))
  assert.equal(tracker.read().sessions.s.waiting.title, '整理记录')
  tracker.onEvent('s', { type: 'plugin:dsh-workbench/session-card', ignorable: true, data: { cardId: 'c', action: 'dismiss' } })
  assert.equal(tracker.read().sessions.s?.waiting, undefined)
})

test('rejected proposals and answered or replaced wrap-ups never leave a waiting state', t => {
  const tracker = createSessionStatusTracker({ dir: statusDirectory(t) })
  tracker.onEvent('s', event('turn/start', { turn: 1 }))
  tracker.onEvent('s', event('tool/call', { turn: 1, callId: 'c', name: 'propose_session', arguments: JSON.stringify({ title: '整理记录' }) }))
  tracker.onEvent('s', event('tool/result', { message: { toolCallId: 'c', isError: true, content: [] } }))
  tracker.onEvent('s', event('tool/call', { turn: 1, callId: 'w', name: 'wrap_up', arguments: JSON.stringify({ recap: '摘要', ask: '继续吗？' }) }))
  tracker.onEvent('s', event('tool/call', { turn: 1, callId: 'w2', name: 'wrap_up', arguments: JSON.stringify({ recap: '已完成' }) }))
  tracker.onEvent('s', event('turn/end', { turn: 1, reason: { kind: 'completed' } }))
  assert.equal(tracker.read().sessions.s, undefined)
})

test('missing and corrupt status files yield an unavailable read route without throwing', async t => {
  const dir = statusDirectory(t)
  writeFileSync(join(dir, 'session-status.json'), '{broken')
  let route
  const tracker = createSessionStatusTracker({ dir })
  applySessionStatusRoute({ connection: { fetch: { register(value) { route = value } } } }, tracker)
  assert.equal((await (await route.fetch()).json()).ok, false)
  tracker.onEvent('s', event('turn/start', { turn: 1 }))
  tracker.onEvent('s', event('turn/end', { turn: 1, reason: { kind: 'completed' } }))
  assert.equal((await (await route.fetch()).json()).ok, true)
  const blocked = join(dir, 'unwritable')
  writeFileSync(blocked, 'file instead of directory')
  const failed = createSessionStatusTracker({ dir: blocked })
  assert.doesNotThrow(() => failed.onEvent('s', event('turn/start', { turn: 1 })))
  assert.doesNotThrow(() => failed.onEvent('s', event('turn/end', { turn: 1, reason: { kind: 'completed' } })))
  assert.equal(failed.available(), false)
})

test('cancellation causes stay distinct and tool steps do not persist full commands', () => {
  const reasons = [
    ['user', 'manual-stop'],
    ['parent', 'parent-cancel'],
    ['hook', 'hook-rejected'],
    ['legacy', 'unknown-cancel'],
  ]
  for (const [kind, code] of reasons) {
    let state = defaultSessionStatusState()
    state = applySessionStatusEvent(state, kind, event('turn/start', { turn: 1 }))
    state = applySessionStatusEvent(state, kind, event('tool/call', {
      name: 'bash', arguments: JSON.stringify({ command: 'echo secret '.repeat(100) }),
    }))
    state = applySessionStatusEvent(state, kind, event('turn/end', {
      turn: 1, reason: { kind: 'aborted', reason: kind === 'hook' ? { kind, reason: '权限检查失败' } : { kind } },
    }))
    assert.equal(state.sessions[kind].interrupted.reason.code, code)
    assert.ok(!JSON.stringify(state).includes('echo secret'))
  }
})

test('state reads quarantine corrupt files and keep the tracker unavailable until a safe write', t => {
  const dir = statusDirectory(t)
  writeFileSync(join(dir, 'session-status.json'), '{broken')
  const tracker = createSessionStatusTracker({ dir })
  assert.equal(tracker.available(), false)
  assert.doesNotThrow(() => tracker.onEvent('s', event('turn/start', { turn: 1 })))
  assert.equal(tracker.available(), true)
  assert.ok(existsSync(join(dir, 'session-status.json.bad')))
})

test('nested bad decisions and turns are isolated without throwing event callbacks', t => {
  const dir = statusDirectory(t)
  writeFileSync(join(dir, 'session-status.json'), JSON.stringify({
    version: 1, sessions: {}, decisions: { bad: {} }, turns: { bad: 'broken' },
  }))
  const tracker = createSessionStatusTracker({ dir })
  assert.equal(tracker.available(), true)
  assert.doesNotThrow(() => tracker.onEvent('bad', { type: 'plugin:dsh-workbench/session-card', ignorable: true, data: { action: 'dismiss', cardId: 'c' } }))
})

test('repeated identical todo writes do not rewrite the status file', t => {
  const writes = []
  const tracker = createSessionStatusTracker({ state: defaultSessionStatusState(), write: state => writes.push(state) })
  tracker.onEvent('s', event('turn/start', { turn: 1 }))
  const todos = [{ content: '同一项', status: 'in_progress' }]
  tracker.onEvent('s', event('todo/write', { todos }))
  const afterFirst = writes.length
  tracker.onEvent('s', event('todo/write', { todos }))
  assert.equal(writes.length, afterFirst)
})

test('high-frequency tool events stay in memory until a visible state transition', t => {
  const writes = []
  const tracker = createSessionStatusTracker({ state: defaultSessionStatusState(), write: state => writes.push(state) })
  tracker.onEvent('s', event('turn/start', { turn: 1 }))
  const afterStart = writes.length
  tracker.onEvent('s', event('tool/call', { name: 'bash', arguments: JSON.stringify({ description: '一步' }) }))
  tracker.onEvent('s', event('tool/result', { message: { content: [] } }))
  assert.equal(writes.length, afterStart)
  tracker.onEvent('s', event('turn/end', { turn: 1, reason: { kind: 'completed' } }))
  assert.ok(writes.length > afterStart)
})

test('a changed todo list is flushed while the turn is still active', t => {
  const writes = []
  const tracker = createSessionStatusTracker({ state: defaultSessionStatusState(), write: state => writes.push(state) })
  tracker.onEvent('s', event('turn/start', { turn: 1 }))
  const before = writes.length
  tracker.onEvent('s', event('todo/write', { todos: [{ content: '第 1 项', status: 'in_progress' }] }))
  assert.equal(writes.length, before + 1)
  tracker.onEvent('s', event('todo/write', { todos: [{ content: '第 1 项', status: 'in_progress' }] }))
  assert.equal(writes.length, before + 1)
  tracker.onEvent('s', event('todo/write', { todos: [{ content: '第 2 项', status: 'in_progress' }] }))
  assert.equal(writes.length, before + 2)
  assert.equal(writes.at(-1).active.s.tasks.next, '第 2 项')
})

test('deleted sessions are removed from every status table', t => {
  const tracker = createSessionStatusTracker({ dir: statusDirectory(t) })
  tracker.onEvent('gone', event('turn/start', { turn: 1 }))
  tracker.onEvent('gone', event('todo/write', { todos: [{ content: '还没做', status: 'pending' }] }))
  tracker.onDeleted('gone')
  assert.equal(tracker.read().sessions.gone, undefined)
})

test('startup reconciliation removes records for sessions that no longer exist', async t => {
  const trackerState = defaultSessionStatusState()
  trackerState.sessions.gone = { interrupted: { kind: 'stopped', reason: { code: 'manual-stop' } } }
  trackerState.turns.gone = { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } }
  trackerState.decisions.gone = [{ id: 'x', kind: 'question', question: 'x' }]
  const tracker = createSessionStatusTracker({ state: trackerState, write: () => {} })
  await tracker.reconcile(async id => id !== 'gone')
  assert.equal(tracker.read().sessions.gone, undefined)
})

test('historical unfinished records without details remain displayable with a fallback', t => {
  const dir = statusDirectory(t)
  writeFileSync(join(dir, 'session-status.json'), JSON.stringify({
    version: 1, sessions: { old: { incomplete: { pending: true } } }, decisions: {}, turns: {},
  }))
  const tracker = createSessionStatusTracker({ dir })
  assert.deepEqual(tracker.read().sessions.old, { incomplete: { pending: true } })
})

test('整理重挂时按原会话末轮恢复，关闭期间或读取期间结束都不报宿主退出', async t => {
  for (const when of ['before', 'during', 'after', 'crash']) {
    const dir = statusDirectory(t)
    const first = createSessionStatusTracker({ dir })
    const start = { type: 'turn/start', seq: 1, data: { turn: 3 } }
    const end = { type: 'turn/end', seq: 2, data: { turn: 3, reason: { kind: 'completed' } } }
    first.onEvent('s', start)
    first.dispose()
    const next = createSessionStatusTracker({ dir, resume: async () => ({
      events: when === 'before' ? [start, end] : [start], live: when !== 'crash',
    }) })
    if (when === 'during') next.onEvent('s', end)
    await next.ready
    if (when === 'after') {
      assert.equal(next.read().sessions.s, undefined)
      next.onEvent('s', end)
    }
    if (when === 'crash') assert.equal(next.read().sessions.s.interrupted.kind, 'host-exit')
    else assert.equal(next.read().sessions.s, undefined, when)
  }
})

test('轮末收到过期或撤回事件时移除对应提议，保留下一张卡片', () => {
  const state = defaultSessionStatusState()
  state.decisions.s = ['a', 'b'].map(id => ({ id, kind: 'proposal', title: id }))
  state.sessions.s = { result: 'completed', waiting: { kind: 'proposal', title: 'a' } }
  const tracker = createSessionStatusTracker({ state, write() {} })
  const act = (cardId, action) => tracker.onEvent('s', {
    type: 'plugin:dsh-workbench/session-card', ignorable: true, data: { cardId, action },
  })
  act('a', 'expire')
  assert.equal(tracker.read().sessions.s.waiting.title, 'b')
  act('b', 'withdraw')
  assert.equal(tracker.read().sessions.s?.waiting, undefined)
})

test('状态文件暂时不可读时不隔离或覆盖，恢复权限后原记录仍可读', { skip: process.getuid?.() === 0 }, async t => {
  const { chmodSync } = await import('node:fs')
  const dir = statusDirectory(t), path = join(dir, 'session-status.json')
  const original = JSON.stringify({ version: 1, sessions: { saved: { incomplete: { pending: true } } } })
  writeFileSync(path, original)
  chmodSync(path, 0)
  const tracker = createSessionStatusTracker({ dir })
  tracker.onEvent('new', event('turn/start', { turn: 1 }))
  assert.equal(existsSync(path + '.bad'), false)
  assert.equal(tracker.available(), false)
  chmodSync(path, 0o600)
  assert.equal(readFileSync(path, 'utf8'), original)
  tracker.onEvent('new', event('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } }))
  assert.equal(tracker.available(), true)
  const restored = createSessionStatusTracker({ dir }).read().sessions
  assert.equal(restored.saved.incomplete.pending, true)
  assert.equal(restored.new.interrupted.kind, 'stopped')
})

test('无关事件沿用原状态，工具调用和任务只更新涉及的表', () => {
  const first = applySessionStatusEvent(defaultSessionStatusState(), 's', event('turn/start', { turn: 1 }))
  const step = applySessionStatusEvent(first, 's', event('step/start', { turn: 1, step: 1 }))
  assert.equal(step, first)
  const tool = applySessionStatusEvent(first, 's', event('tool/call', { name: 'bash', arguments: '{}' }))
  assert.equal(tool.sessions, first.sessions)
  assert.equal(tool.turns, first.turns)
  assert.equal(tool.decisions, first.decisions)
  assert.equal(first.active.s.lastStep, undefined)
  assert.equal(tool.active.s.lastStep, 'bash')
})

test('关闭最后一张提议后不保存空结果，重复动作不创建新记录', () => {
  const initial = defaultSessionStatusState()
  initial.sessions.s = { waiting: { kind: 'proposal', title: 'A' }, result: 'completed' }
  initial.decisions.s = [{ id: 'a', title: 'A', kind: 'proposal' }]
  initial.turns.s = { turn: 1 }
  const close = { type: 'plugin:dsh-workbench/session-card', ignorable: true, data: { cardId: 'a', action: 'dismiss' } }
  const after = applySessionStatusEvent(initial, 's', close)
  assert.deepEqual(after, defaultSessionStatusState())
  assert.equal(applySessionStatusEvent(after, 's', close), after)
})
