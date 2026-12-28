import { test } from 'node:test'
import assert from 'node:assert/strict'
import { replyMessageText, wrapUpReplyPrefix } from '../lib/reply-text.js'
import { wrapUpArgsOf, wrapUpFold, wrapUpInit, parseWrapUpState } from '../lib/wrapup-state.js'

/** 一次 wrap_up 的 tool/call 事件。 */
function wrapUpCall(turn, args) {
  return { type: 'tool/call', data: { turn, step: 1, callId: `c${turn}`, name: 'wrap_up', arguments: JSON.stringify(args) } }
}

/** 一条用户自己发的消息。 */
function userMessage(text, kind = 'user') {
  return { type: 'user/message', data: { id: `m-${text}`, source: { kind }, content: [{ type: 'text', text }] } }
}

/** 新版点选同时带问题引用和这次调用的请求标识。 */
function picked(entry, label) {
  const message = userMessage(replyMessageText(entry.ask, label))
  message.data.source.rpcId = wrapUpReplyPrefix(entry, false) + 'request'
  return message
}

test('wrap_up args: recap alone, recap with ask, recap with ask and actions all canonicalize', () => {
  assert.deepEqual(wrapUpArgsOf({ recap: ' 做完了 ' }), { recap: '做完了' })
  assert.deepEqual(wrapUpArgsOf({ recap: '做完了', ask: '继续吗？' }), { recap: '做完了', ask: '继续吗？' })
  assert.deepEqual(
    wrapUpArgsOf({ recap: '做完了', ask: '继续吗？', actions: ['现在继续', '暂不继续'] }),
    { recap: '做完了', ask: '继续吗？', actions: [{ label: '现在继续' }, { label: '暂不继续' }] })
})

test('wrap_up args: blank recap, over-long fields, actions without ask, duplicate actions all reject', () => {
  assert.throws(() => wrapUpArgsOf({ recap: '   ' }), /recap/)
  assert.throws(() => wrapUpArgsOf({}), /recap/)
  assert.throws(() => wrapUpArgsOf({ recap: 'x'.repeat(601) }), /600/)
  assert.throws(() => wrapUpArgsOf({ recap: 'a', ask: 'x'.repeat(201) }), /200/)
  assert.throws(() => wrapUpArgsOf({ recap: 'a', ask: 'q', actions: ['x'.repeat(25)] }), /24/)
  assert.throws(() => wrapUpArgsOf({ recap: 'a', actions: ['继续'] }), /ask/)
  assert.throws(() => wrapUpArgsOf({ recap: 'a', ask: 'q', actions: ['同', '同'] }), /differ/)
  assert.throws(() => wrapUpArgsOf({ recap: 'a', ask: 'q', actions: [] }), /1 to 4/)
  assert.throws(() => wrapUpArgsOf({ recap: 'a', ask: 'q', actions: ['1', '2', '3', '4', '5'] }), /1 to 4/)
  assert.throws(() => wrapUpArgsOf('nope'), /object/)
})

test('wrap_up args: up to four options, the first is the recommended one', () => {
  assert.deepEqual(
    wrapUpArgsOf({ recap: 'r', ask: 'q', actions: ['现在发', '只发预览版', '先发预览', '先不发'] }),
    { recap: 'r', ask: 'q', actions: [{ label: '现在发' }, { label: '只发预览版' }, { label: '先发预览' }, { label: '先不发' }] })
})

test('wrap_up args: an option may carry a one-line detail; a blank detail is dropped', () => {
  assert.deepEqual(
    wrapUpArgsOf({ recap: 'r', ask: 'q', actions: [{ label: ' 现在发 ', detail: ' 合并后建正式版 ' }, '先不发', { label: '只发预览版', detail: '   ' }] }),
    { recap: 'r', ask: 'q', actions: [{ label: '现在发', detail: '合并后建正式版' }, { label: '先不发' }, { label: '只发预览版' }] })
  assert.throws(() => wrapUpArgsOf({ recap: 'r', ask: 'q', actions: [{ label: 'a', detail: 'x'.repeat(61) }] }), /60/)
  assert.throws(() => wrapUpArgsOf({ recap: 'r', ask: 'q', actions: [{ detail: '没有 label' }] }), /label/)
  assert.throws(() => wrapUpArgsOf({ recap: 'r', ask: 'q', actions: [{ label: 'a', detail: 1 }] }), /detail/)
  assert.throws(() => wrapUpArgsOf({ recap: 'r', ask: 'q', actions: [1] }), /actions\[0\]/)
  assert.throws(() => wrapUpArgsOf({ recap: 'r', ask: 'q', actions: ['甲', '乙', '丙', { label: '甲' }] }), /differ/)
})

test('wrap_up args: results canonicalize kind, title, detail and location', () => {
  assert.deepEqual(
    wrapUpArgsOf({ recap: 'r', results: [
      { kind: 'file', title: ' 报告终稿.docx ', detail: ' 报告文件夹 · 24 页 ', location: '/tmp/报告终稿.docx' },
      { kind: 'folder', title: '分镜图', location: '/tmp/分镜图' },
      { kind: 'web', title: '预览', location: 'https://example.com/p' },
      { kind: 'branch', title: 'mcode-feat335', detail: '已推送' },
      { kind: 'note', title: '中断原因' },
    ] }),
    { recap: 'r', results: [
      { kind: 'file', title: '报告终稿.docx', detail: '报告文件夹 · 24 页', location: '/tmp/报告终稿.docx' },
      { kind: 'folder', title: '分镜图', location: '/tmp/分镜图' },
      { kind: 'web', title: '预览', location: 'https://example.com/p' },
      { kind: 'branch', title: 'mcode-feat335', detail: '已推送' },
      { kind: 'note', title: '中断原因' },
    ] })
})

test('wrap_up args: results limits and wrong shapes reject', () => {
  const item = at => ({ kind: 'note', title: `成果 ${at}` })
  assert.deepEqual(wrapUpArgsOf({ recap: 'r', results: [] }), { recap: 'r' })
  assert.deepEqual(wrapUpArgsOf({ recap: 'r', results: [{ kind: 'note', title: 't', detail: '  ' }] }), { recap: 'r', results: [{ kind: 'note', title: 't' }] })
  assert.throws(() => wrapUpArgsOf({ recap: 'r', results: 'x' }), /array/)
  assert.throws(() => wrapUpArgsOf({ recap: 'r', results: [item(1), item(2), item(3), item(4), item(5), item(6)] }), /at most 5/)
  assert.throws(() => wrapUpArgsOf({ recap: 'r', results: ['x'] }), /results\[0\]/)
  assert.throws(() => wrapUpArgsOf({ recap: 'r', results: [{ kind: 'zip', title: 't', location: '/a' }] }), /kind/)
  assert.throws(() => wrapUpArgsOf({ recap: 'r', results: [{ kind: 'file', location: '/a' }] }), /title/)
  assert.throws(() => wrapUpArgsOf({ recap: 'r', results: [{ kind: 'file', title: 't' }] }), /location/)
  assert.throws(() => wrapUpArgsOf({ recap: 'r', results: [{ kind: 'folder', title: 't', location: '  ' }] }), /location/)
  assert.throws(() => wrapUpArgsOf({ recap: 'r', results: [{ kind: 'web', title: 't', location: 'file:///etc/passwd' }] }), /http/)
  assert.throws(() => wrapUpArgsOf({ recap: 'r', results: [{ kind: 'web', title: 't', location: 'javascript:alert(1)' }] }), /http/)
  assert.throws(() => wrapUpArgsOf({ recap: 'r', results: [{ kind: 'branch', title: 't', location: '/repo' }] }), /location/)
  assert.throws(() => wrapUpArgsOf({ recap: 'r', results: [{ kind: 'note', title: 'x'.repeat(41) }] }), /40/)
  assert.throws(() => wrapUpArgsOf({ recap: 'r', results: [{ kind: 'note', title: 't', detail: 'x'.repeat(61) }] }), /60/)
})

test('wrap_up args: results and a question can come together', () => {
  assert.deepEqual(
    wrapUpArgsOf({ recap: 'r', ask: 'q', actions: ['现在发'], results: [{ kind: 'passed', title: '独立评审', detail: '6 处数字补了出处' }] }),
    { recap: 'r', ask: 'q', actions: [{ label: '现在发' }], results: [{ kind: 'passed', title: '独立评审', detail: '6 处数字补了出处' }] })
})

function successful(state, call) {
  const { turn, step, callId } = call.data
  return wrapUpFold(wrapUpFold(state, call), { type: 'tool/result', surfaceOp: 'append',
    data: { turn, step, message: { toolCallId: callId, isError: false, content: [] } } })
}

test('wrap_up projection: starts empty, records the call in its turn, replaces within a turn', () => {
  let state = wrapUpInit()
  assert.deepEqual(state, { entries: [], buttonsLive: false })
  state = successful(state, wrapUpCall(3, { recap: '第一版总结' }))
  assert.deepEqual(state, { entries: [{ turn: 3, callId: 'c3', recap: '第一版总结' }], buttonsLive: true })
  state = successful(state, wrapUpCall(3, { recap: '第二版总结' }))
  assert.deepEqual(state, { entries: [{ turn: 3, callId: 'c3', recap: '第二版总结' }], buttonsLive: true })
})

test('wrap_up projection: buttons collapse on the next turn/start, summaries stay', () => {
  let state = wrapUpInit()
  state = successful(state, wrapUpCall(3, { recap: '总结三', ask: '要继续吗？', actions: ['继续'] }))
  state = wrapUpFold(state, { type: 'turn/end', data: { turn: 3, reason: 'completed' } })
  assert.equal(state.buttonsLive, true)
  state = wrapUpFold(state, { type: 'turn/start', data: { turn: 4 } })
  assert.deepEqual(state, { currentTurn: 4, entries: [{ turn: 3, callId: 'c3', recap: '总结三', ask: '要继续吗？', actions: [{ label: '继续' }] }], buttonsLive: false })
  state = successful(state, wrapUpCall(4, { recap: '总结四' }))
  assert.deepEqual(state.entries.map(entry => entry.turn), [3, 4])
  assert.equal(state.buttonsLive, true)
})

test('wrap_up projection: other tools and events leave the state alone', () => {
  let state = wrapUpInit()
  state = successful(state, wrapUpCall(1, { recap: '总结' }))
  const unchanged = state
  state = wrapUpFold(state, { type: 'tool/call', data: { turn: 1, step: 1, callId: 'c', name: 'todo_write', arguments: '{}' } })
  state = wrapUpFold(state, { type: 'turn/end', data: {} })
  state = wrapUpFold(state, { type: 'tool/call', data: { turn: 1, step: 2, callId: 'c2', name: 'wrap_up', arguments: '{bad json' } })
  state = successful(state, wrapUpCall(1, { recap: '' }))
  assert.equal(state, unchanged)
})

test('wrap_up projection: invalid model arguments are skipped, valid later call still records', () => {
  let state = wrapUpInit()
  state = wrapUpFold(state, { type: 'tool/call', data: { turn: 2, step: 1, callId: 'c', name: 'wrap_up', arguments: '{"recap":"  "}' } })
  assert.deepEqual(state, { entries: [], buttonsLive: false })
  state = successful(state, wrapUpCall(2, { recap: '好的总结' }))
  assert.deepEqual(state, { entries: [{ turn: 2, callId: 'c2', recap: '好的总结' }], buttonsLive: true })
})

test('wrap_up projection: keeps at most the latest 50 turns', () => {
  let state = wrapUpInit()
  for (let turn = 1; turn <= 55; turn++) state = successful(state, wrapUpCall(turn, { recap: `总结 ${turn}` }))
  assert.equal(state.entries.length, 50)
  assert.equal(state.entries[0].turn, 6)
  assert.equal(state.entries[state.entries.length - 1].turn, 55)
})

test('wrap_up projection: the next user message after the card decides the answer', () => {
  let state = wrapUpInit()
  state = successful(state, wrapUpCall(3, { recap: 'r', ask: '现在发布吗？', actions: ['现在发', '只发预览版', '先不发'] }))
  assert.equal(state.entries[0].answer, undefined)
  state = wrapUpFold(state, picked(state.entries[0], ' 只发预览版 '))
  assert.equal(state.entries[0].answer, 1)
  // 后面的消息不改已经定下的回答。
  state = wrapUpFold(state, userMessage('现在发'))
  assert.equal(state.entries[0].answer, 1)
  state = wrapUpFold(state, { type: 'turn/start', data: { turn: 4 } })
  assert.equal(state.buttonsLive, false)
  assert.deepEqual(state.entries[0].actions, [{ label: '现在发' }, { label: '只发预览版' }, { label: '先不发' }])
})

test('wrap_up projection: another message means none chosen; messages that are not the user\'s do not answer', () => {
  let state = wrapUpInit()
  state = successful(state, wrapUpCall(3, { recap: 'r', ask: 'q', actions: ['现在发', '先不发'] }))
  state = wrapUpFold(state, userMessage('等我先看一眼发版说明'))
  assert.equal(state.entries[0].answer, null)

  let other = wrapUpInit()
  other = successful(other, wrapUpCall(3, { recap: 'r', ask: 'q', actions: ['现在发', '先不发'] }))
  const before = other
  other = wrapUpFold(other, userMessage('现在发', 'compact-checkpoint'))
  assert.equal(other, before)

  // 卡片之前的消息不算回答。
  let earlier = wrapUpInit()
  earlier = wrapUpFold(earlier, userMessage('现在发'))
  earlier = successful(earlier, wrapUpCall(3, { recap: 'r', ask: 'q', actions: ['现在发', '先不发'] }))
  assert.equal(earlier.entries[0].answer, undefined)
  assert.equal(earlier.buttonsLive, true)
})

test('wrap_up projection: a message answers only the newest card; a recap without options is not a card', () => {
  let state = wrapUpInit()
  state = successful(state, wrapUpCall(3, { recap: 'r', ask: 'q', actions: ['甲', '乙'] }))
  state = wrapUpFold(state, { type: 'turn/start', data: { turn: 4 } })
  state = successful(state, wrapUpCall(4, { recap: 'r', ask: 'q', actions: ['丙', '丁'] }))
  state = wrapUpFold(state, picked(state.entries[1], '丙'))
  assert.equal(state.entries[0].answer, undefined)
  assert.equal(state.entries[1].answer, 0)

  let plain = wrapUpInit()
  plain = successful(plain, wrapUpCall(1, { recap: '只有总结' }))
  const unchanged = plain
  plain = wrapUpFold(plain, userMessage('随便一句'))
  assert.equal(plain, unchanged)
})

test('wrap_up state parse: checkpoint values round-trip and malformed ones throw', () => {
  let state = successful(wrapUpInit(), wrapUpCall(3, {
    recap: '总结', ask: '问题', actions: [{ label: '甲', detail: '说明' }, '乙'],
    results: [{ kind: 'file', title: '报告', location: '/tmp/报告.docx' }],
  }))
  state = wrapUpFold(state, picked(state.entries[0], '乙'))
  assert.deepEqual(state.entries[0].answer, 1)
  assert.deepEqual(parseWrapUpState(JSON.parse(JSON.stringify(state))), state)
  // 没有回答过的旧存档照样能读。
  assert.deepEqual(
    parseWrapUpState({ entries: [{ turn: 1, recap: 'r', ask: 'q', actions: ['甲'] }], buttonsLive: false }),
    { entries: [{ turn: 1, recap: 'r', ask: 'q', actions: [{ label: '甲' }] }], buttonsLive: false })
  assert.throws(() => parseWrapUpState({ entries: [], buttonsLive: 'yes' }), /buttonsLive/)
  assert.throws(() => parseWrapUpState({ entries: [{ turn: 1 }], buttonsLive: false }), /recap/)
  assert.throws(() => parseWrapUpState({ entries: [{ turn: 1.5, recap: 'a' }], buttonsLive: false }), /turn/)
  assert.throws(() => parseWrapUpState({ entries: [{ turn: 1, recap: 'a', ask: 'q', actions: ['甲'], answer: 1 }], buttonsLive: false }), /answer/)
  assert.throws(() => parseWrapUpState({ entries: [{ turn: 1, recap: 'a', ask: 'q', actions: ['甲'], answer: 'yes' }], buttonsLive: false }), /answer/)
  assert.throws(() => parseWrapUpState({ entries: [{ turn: 1, recap: 'a', answer: null }], buttonsLive: false }), /answer/)
  assert.throws(() => parseWrapUpState(null), /object/)
})

test('wrap_up state parse: entries without options round-trip; an answer on them throws', () => {
  // 实验室走查发现：只列成果的收尾存档后读不回来，宿主的控制流整条报错。
  let state = wrapUpInit()
  state = successful(state, wrapUpCall(1, { recap: 'r', ask: 'q', actions: ['甲', '乙'] }))
  state = wrapUpFold(state, picked(state.entries[0], '乙'))
  state = successful(state, wrapUpCall(2, { recap: '只有总结' }))
  state = successful(state, wrapUpCall(3, { recap: '只列成果', results: [{ kind: 'passed', title: '12 项测试全过' }] }))
  state = successful(state, wrapUpCall(4, { recap: '有问题没选项', ask: '要不要顺手更新截图？' }))
  state = wrapUpFold(state, userMessage('不用'))
  assert.deepEqual(parseWrapUpState(JSON.parse(JSON.stringify(state))), state)
  // 没有选项的条目不能带回答。
  assert.throws(() => parseWrapUpState({ entries: [{ turn: 1, recap: 'a', answer: 0 }], buttonsLive: false }), /answer/)
  assert.throws(() => parseWrapUpState({ entries: [{ turn: 1, recap: 'a', results: [{ kind: 'passed', title: 't' }], answer: null }], buttonsLive: false }), /answer/)
})

test('同轮同文案换调用时持久投影保留新标识', () => {
  const event = wrapUpCall(3, { recap: 'r', ask: 'q', actions: ['A', 'B'] })
  const first = successful(wrapUpInit(), event)
  const next = successful(first, { ...event, data: { ...event.data, callId: 'second' } })
  assert.equal(parseWrapUpState(next).entries[0].callId, 'second')
})

test('新版本轮总结卡片：缺少请求标识、主输入框或别的调用，即使标签或引用完全相同也没有选', () => {
  const call = wrapUpCall(3, { recap: 'r', ask: '现在发布吗？', actions: ['现在发', '先不发'] })
  const result = { type: 'tool/result', data: { turn: 3, message: {
    toolCallId: 'c3', content: [{ type: 'text', text: '已显示总结和选项，用户也可以输入其他答案。' }],
  } } }
  const state = [call, result, { type: 'turn/start', data: { turn: 4 } }].reduce(wrapUpFold, wrapUpInit())
  const wrongCall = wrapUpReplyPrefix({ turn: 3, callId: 'another' }, false) + 'request'
  for (const rpcId of [undefined, 'ordinary-input', wrongCall]) {
    for (const text of ['现在发', '> 现在发布吗？\n\n先不发', '另外一件事']) {
      const message = userMessage(text)
      if (rpcId !== undefined) message.data.source.rpcId = rpcId
      const next = wrapUpFold(state, message)
      assert.equal(next.entries[0].answer, null, JSON.stringify({ rpcId, text }))
      assert.deepEqual(parseWrapUpState(JSON.parse(JSON.stringify(next))), next)
    }
  }
})

test('自填答案随存档恢复，不能是空白、非文字或没有选项的条目', () => {
  const entry = { turn: 1, recap: '总结', ask: '问题', actions: [{ label: '甲' }], answer: { other: '乙' } }
  const state = { entries: [entry], buttonsLive: false }
  assert.deepEqual(parseWrapUpState(JSON.parse(JSON.stringify(state))), state)
  for (const other of ['  ', 1, null]) {
    assert.throws(() => parseWrapUpState({ ...state, entries: [{ ...entry, answer: { other } }] }), /answer/)
  }
  assert.throws(() => parseWrapUpState({ ...state, entries: [{ ...entry, actions: undefined }] }), /answer/)
})

test('旧版点选也有普通请求标识：只对同一次调用的旧收尾回执保留原来的文字匹配', () => {
  const call = wrapUpCall(3, { recap: 'r', ask: '发布吗？', actions: ['现在发', '再等等'] })
  const result = toolCallId => ({
    type: 'tool/result',
    data: { turn: 3, message: { toolCallId, content: [{ type: 'text', text: '已显示总结和选项。' }] } },
  })
  for (const [id, expected] of [['c3', 1], ['another', null]]) {
    const state = [call, result(id), { type: 'turn/start', data: { turn: 4 } }].reduce(wrapUpFold, wrapUpInit())
    const saved = parseWrapUpState(JSON.parse(JSON.stringify(state)))
    const message = userMessage('再等等')
    assert.equal(wrapUpFold(saved, message).entries[0].answer, expected)
    message.data.source.rpcId = 'old-request'
    assert.equal(wrapUpFold(saved, message).entries[0].answer, expected)
    assert.equal(wrapUpFold(saved, userMessage('先看一眼')).entries[0].answer, null)
  }
})

test('收尾等同一次调用成功才展示，失败和取消不覆盖上一个有效问题', () => {
  const first = wrapUpCall(3, { recap: '有效' })
  const second = wrapUpCall(3, { recap: '无效', ask: '做吗？', actions: [{ label: '是', description: '未声明' }] })
  second.data.callId = 'other'
  const start = { type: 'turn/start', data: { turn: 3 } }
  const done = (toolCallId, isError) => ({ type: 'tool/result', surfaceOp: 'append',
    data: { turn: 3, step: 1, message: { toolCallId, isError, content: [{ type: 'text', text: 'result' }] } } })
  const pending = [start, first].reduce(wrapUpFold, wrapUpInit())
  assert.deepEqual(pending.entries, [])
  const current = wrapUpFold(parseWrapUpState(JSON.parse(JSON.stringify(pending))), done('c3', false))
  assert.equal(current.entries[0].recap, '有效')
  const failed = [second, done('other', true), { type: 'turn/end', data: { turn: 3 } }].reduce(wrapUpFold, current)
  assert.deepEqual(failed.entries, current.entries)
  assert.deepEqual([start, first, done('c3', true)].reduce(wrapUpFold, wrapUpInit()).entries, [])
  const old = [start, first, { type: 'turn/end', data: { turn: 3 } }].reduce(wrapUpFold, wrapUpInit())
  assert.deepEqual(old.entries, current.entries)
})

test('PTC 收尾按子调用号和开始顺序恢复，失败不生效，旧按钮回执仍可还原选项', () => {
  const dispatch = (n, completed, isError = false) => ({
    type: completed ? 'tool/ptc-dispatch' : 'tool/ptc-dispatch-start',
    data: { rootCallId: 'root', parentCallId: 'root', subCallId: 'root:ptc:' + n,
      name: 'wrap_up', arguments: { recap: String(n), ask: '做吗？', actions: ['是', '否'] },
      ...(completed ? { isError, content: [{ type: 'text', text: '已显示总结和按钮。' }] } : {}) },
  })
  const events = [{ type: 'turn/start', data: { turn: 8 } }, dispatch(1), dispatch(2), dispatch(3),
    dispatch(2, true), dispatch(1, true), dispatch(3, true, true), { type: 'turn/end', data: { turn: 8 } }]
  const state = events.reduce((s, event) => parseWrapUpState(JSON.parse(JSON.stringify(wrapUpFold(s, event)))), wrapUpInit())
  assert.equal(state.entries[0]?.callId, 'root:ptc:2')
  assert.equal(state.entries[0].turn, 8)
  assert.equal(wrapUpFold(state, userMessage('否')).entries[0].answer, 1)
  const old = [events[0], dispatch(1, true)].reduce(wrapUpFold, wrapUpInit())
  assert.equal(old.entries[0]?.callId, 'root:ptc:1')
})

test('旧版按钮的成功回执只认同一次调用，普通请求标识仍可还原点选', () => {
  const call = wrapUpCall(3, { recap: '背景', ask: '继续吗？', actions: ['继续', '暂停'] })
  const message = userMessage('暂停')
  message.data.source.rpcId = 'ordinary'
  const result = { type: 'tool/result', surfaceOp: 'append', data: { turn: 3, step: 1,
    message: { toolCallId: 'c3', isError: false, content: [{ type: 'text', text: '已显示总结和按钮。' }] } } }
  assert.equal([call, result, message].reduce(wrapUpFold, wrapUpInit()).entries[0].answer, 1)
})
