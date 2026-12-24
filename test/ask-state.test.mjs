/**
 * workbenchAsk 投影的折叠（lib/ask-state.js）：ask_user_question 的调用记成一条，工具结果和迟到回复
 * 决定它是还在问、已继续（超时或没跑完）、已回答还是失败。DSH 自己的 userQuestions 投影只跟带倒计时的
 * 调用，这里两种都跟；参数解析和 DSH 的投影（dsh-user-questions/src/projection.ts）同一套规矩。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ASK_MAX_ENTRIES, askAnswersOf, askCardCallOf, askFold, askInit, askQuestionsOf, parseAskState } from '../lib/ask-state.js'

/** 一次 ask_user_question 调用；args 是模型给的参数对象。 */
const call = (callId, args, extra = {}) => ({
  type: 'tool/call', seq: 1,
  data: { turn: 1, step: 1, callId, name: 'ask_user_question', arguments: JSON.stringify(args), ...extra },
})
/** 工具结果；value 是结果文字（对象会 JSON 化）。 */
const result = (callId, value, extra = {}) => ({
  type: 'tool/result', seq: 2, surfaceOp: 'append',
  data: {
    message: {
      toolCallId: callId, source: { callId },
      content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
      ...(extra.isError === true ? { isError: true } : {}),
    },
    ...(extra.error === undefined ? {} : { error: extra.error }),
  },
})
/** 迟到回复：宿主把答案作为一条用户消息塞进会话。 */
const reply = (callId, answers) => ({
  type: 'user/message', seq: 3, surfaceOp: 'append',
  data: {
    id: 'm1', source: { kind: 'user-question-reply', callId, outcome: 'answered' },
    content: [{ type: 'text', text: JSON.stringify({ kind: 'answer_to_pending_question', tool: 'ask_user_question', callId, questions: [], answers }) }],
  },
})
const fold = events => events.reduce(askFold, askInit())

const one = { id: 'q1', question: '报告用哪种格式交？', header: '格式', options: [{ label: 'Word（.docx）', description: '评审要在上面批注' }, { label: 'PDF' }] }
const two = { id: 'q2', question: '附录带哪些？', multi_select: true, options: [{ label: '数据表' }, { label: '会议记录' }] }
const batch = [{ id: 'q1', selected: ['PDF'] }, { id: 'q2', selected: [], custom: '只带数据表' }]

test('askQuestionsOf：读出 tool/call 的参数文本和 PTC 的参数对象，多选字段归一成 multiSelect', () => {
  const expected = [
    { id: 'q1', question: '报告用哪种格式交？', header: '格式', options: [{ label: 'Word（.docx）', description: '评审要在上面批注' }, { label: 'PDF' }] },
    { id: 'q2', question: '附录带哪些？', options: [{ label: '数据表' }, { label: '会议记录' }], multiSelect: true },
  ]
  assert.deepEqual(askQuestionsOf(JSON.stringify({ questions: [one, two] })), expected)
  assert.deepEqual(askQuestionsOf({ questions: [one, two] }), expected)
  // 没给选项、没给短标题的题照样读得出；多余的字段丢掉。
  assert.deepEqual(askQuestionsOf({ questions: [{ id: 'q', question: '就这一句？', note: 'x' }], extra: 1 }), [{ id: 'q', question: '就这一句？' }])
  assert.deepEqual(askQuestionsOf({ questions: [{ id: 'q', question: '?', options: [{ label: 'a', description: 'd', extra: 1 }] }] }), [{ id: 'q', question: '?', options: [{ label: 'a', description: 'd' }] }])
})

test('askQuestionsOf：读不出问题、id 重复、类型不对、带计划审阅意图的调用都不出卡片', () => {
  for (const raw of [
    '不是 JSON',
    null,
    42,
    {},
    { questions: [] },
    { questions: 'x' },
    { questions: [null] },
    { questions: [{ question: '没有 id' }] },
    { questions: [{ id: 'q' }] },
    { questions: [{ id: 1, question: '?' }] },
    { questions: [{ id: 'q', question: '?', header: 1 }] },
    { questions: [{ id: 'q', question: '?', options: 'x' }] },
    { questions: [{ id: 'q', question: '?', options: [{ description: '没有文字' }] }] },
    { questions: [{ id: 'q', question: '?', multi_select: 'yes' }] },
    { questions: [{ id: 'q', question: '?' }, { id: 'q', question: '重复' }] },
    { questions: [{ id: 'q', question: '?', detail: '# 计划', intent: { kind: 'plan-review', approve: '同意' }, options: [{ label: '同意' }] }] },
  ]) assert.equal(askQuestionsOf(raw), null, JSON.stringify(raw))
})

test('askCardCallOf：只认 ask_user_question 的 tool/call 和 PTC 子调用，callId 是字符串', () => {
  assert.deepEqual(askCardCallOf(call('c1', { questions: [one] })), { callId: 'c1', questions: askQuestionsOf({ questions: [one] }) })
  assert.equal(askCardCallOf({ type: 'tool/ptc-dispatch-start', seq: 4, data: { name: 'ask_user_question', subCallId: 's1', arguments: { questions: [two] } } })?.callId, 's1')
  for (const event of [
    { type: 'tool/call', data: { callId: 'c', name: 'wrap_up', arguments: '{}' } },
    { type: 'tool/call', data: { name: 'ask_user_question', arguments: '{}' } },
    { type: 'tool/ptc-dispatch-start', data: { name: 'read_file', subCallId: 's', arguments: {} } },
    { type: 'tool/ptc-dispatch', data: { name: 'ask_user_question', subCallId: 's', arguments: {}, content: [] } },
    { type: 'tool/result', data: { message: { toolCallId: 'c' } } },
    { type: 'tool/call', data: null },
    null,
  ]) assert.equal(askCardCallOf(event), null)
})

test('折叠：调用记成一条还在问的条目；别的工具、读不出问题的调用不进投影', () => {
  const state = fold([call('c1', { questions: [one, two] })])
  assert.deepEqual(state, { entries: [{ callId: 'c1', questions: askQuestionsOf({ questions: [one, two] }), state: 'open' }] })
  assert.deepEqual(fold([call('c1', { questions: [one] }, { name: 'wrap_up' })]), askInit())
  assert.deepEqual(fold([call('c1', { questions: [] })]), askInit())
  assert.deepEqual(fold([{ type: 'turn/start', data: {} }, { type: 'tool/call', data: undefined }]), askInit())
  // 没有事件时原样交回同一个状态（DSH 靠引用判断有没有变）。
  const same = askInit()
  assert.equal(askFold(same, { type: 'assistant/message', data: {} }), same)
})

test('折叠：工具结果带答案批次算已回答；超时、恢复时补的结果算已继续；出错或读不出批次算失败', () => {
  const opened = fold([call('c1', { questions: [one, two] })])
  const answered = askFold(opened, result('c1', { answers: batch }))
  assert.deepEqual(answered.entries[0], { ...opened.entries[0], state: 'answered', answers: batch })
  assert.equal(askFold(opened, result('c1', { pending: true, callId: 'c1', message: '超时了' })).entries[0].state, 'continued')
  assert.deepEqual(askFold(opened, result('c1', '工具出错了', { isError: true, error: { name: 'UserQuestionError', code: 'ASK_ABORTED' } })).entries[0], { ...opened.entries[0], state: 'failed' })
  assert.equal(askFold(opened, result('c1', { pending: true }, { isError: true, error: { name: 'X', code: 'TOOL_OUTCOME_UNKNOWN' } })).entries[0].state, 'continued')
  assert.equal(askFold(opened, result('c1', 'the user cancelled ask_user_question')).entries[0].state, 'failed')
  assert.equal(askFold(opened, result('c1', { answers: 'x' })).entries[0].state, 'failed')
  assert.equal(askFold(opened, result('c1', 'x', { error: { code: 'TOOL_NOT_STARTED' } })).entries[0].state, 'failed')
  // 已继续的条目不带答案；失败的不带答案。
  assert.deepEqual(Object.keys(askFold(opened, result('c1', { pending: true })).entries[0]), ['callId', 'questions', 'state'])
})

test('折叠：结果只认追加的那一份；callId 先取 toolCallId 再取 source.callId；别的调用的结果不动', () => {
  const opened = fold([call('c1', { questions: [one] })])
  const replaced = { ...result('c1', { answers: [{ id: 'q1', selected: ['PDF'] }] }), surfaceOp: { op: 'replace', startSeq: 1, endSeq: 2 } }
  assert.equal(askFold(opened, replaced), opened)
  const bySource = { type: 'tool/result', seq: 2, surfaceOp: 'append', data: { message: { source: { callId: 'c1' }, content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: 'q1', selected: [] }] }) }] } } }
  assert.equal(askFold(opened, bySource).entries[0].state, 'answered')
  assert.equal(askFold(opened, result('c2', { answers: [] })), opened)
  assert.equal(askFold(opened, { type: 'tool/result', surfaceOp: 'append', data: { message: { content: [] } } }), opened)
  assert.equal(askFold(opened, { type: 'tool/result', data: { message: { toolCallId: 'c1', content: [] } } }), opened, '没有 surfaceOp 的结果不是追加的那一份')
})

test('折叠：迟到的回复把已继续的条目记成已回答；普通用户消息不是回答', () => {
  const continued = fold([call('c1', { questions: [one, two] }), result('c1', { pending: true, callId: 'c1' })])
  const answered = askFold(continued, reply('c1', batch))
  assert.deepEqual(answered.entries[0], { ...continued.entries[0], state: 'answered', answers: batch })
  // 回复里读不出批次时按空批次记（DSH 的投影也是这样）。
  const unreadable = reply('c1', [])
  assert.deepEqual(askFold(continued, { ...unreadable, data: { ...unreadable.data, content: [{ type: 'text', text: '不是 JSON' }] } }).entries[0].answers, [])
  const plain = { type: 'user/message', seq: 9, surfaceOp: 'append', data: { id: 'm2', source: { kind: 'user' }, content: [{ type: 'text', text: 'PDF' }] } }
  assert.equal(askFold(continued, plain), continued)
  assert.equal(askFold(continued, reply('c2', batch)), continued)
  assert.equal(askFold(continued, { ...reply('c1', batch), surfaceOp: { op: 'replace', startSeq: 1, endSeq: 2 } }), continued)
})

test('折叠：PTC 子调用按 subCallId 记，结果是待回答、答案批次或出错', () => {
  const start = { type: 'tool/ptc-dispatch-start', seq: 5, data: { name: 'ask_user_question', subCallId: 's1', arguments: { questions: [one] } } }
  const opened = fold([start])
  assert.deepEqual(opened.entries[0], { callId: 's1', questions: askQuestionsOf({ questions: [one] }), state: 'open' })
  const dispatch = (value, isError) => ({
    type: 'tool/ptc-dispatch', seq: 6,
    data: { name: 'ask_user_question', subCallId: 's1', arguments: { questions: [one] }, content: [{ type: 'text', text: JSON.stringify(value) }], ...(isError === true ? { isError: true } : {}) },
  })
  assert.equal(askFold(opened, dispatch({ pending: true, callId: 's1' })).entries[0].state, 'continued')
  assert.deepEqual(askFold(opened, dispatch({ answers: [{ id: 'q1', selected: ['PDF'] }] })).entries[0].answers, [{ id: 'q1', selected: ['PDF'] }])
  assert.equal(askFold(opened, dispatch({ answers: [] }, true)).entries[0].state, 'failed')
  assert.equal(askFold(opened, { ...dispatch({ answers: [] }), data: { ...dispatch({ answers: [] }).data, name: 'read_file' } }), opened)
  assert.equal(askFold(opened, { ...dispatch({ answers: [] }), data: { ...dispatch({ answers: [] }).data, subCallId: 's2' } }), opened)
  // 已经在 DSH 投影里算「已继续」的 PTC 调用（没有 start 事件）也补一条。
  assert.deepEqual(fold([dispatch({ pending: true, callId: 's1' })]).entries[0], { callId: 's1', questions: askQuestionsOf({ questions: [one] }), state: 'continued' })
})

test('折叠：同一个 callId 再来一次调用就换到末尾；只留最近 ASK_MAX_ENTRIES 条', () => {
  const again = fold([call('c1', { questions: [one] }), call('c2', { questions: [two] }), call('c1', { questions: [one, two] })])
  assert.deepEqual(again.entries.map(entry => entry.callId), ['c2', 'c1'])
  assert.equal(again.entries[1].questions.length, 2)
  const many = fold(Array.from({ length: ASK_MAX_ENTRIES + 5 }, (_, at) => call('c' + at, { questions: [one] })))
  assert.equal(many.entries.length, ASK_MAX_ENTRIES)
  assert.equal(many.entries[0].callId, 'c5')
  assert.equal(many.entries.at(-1).callId, 'c' + (ASK_MAX_ENTRIES + 4))
  // 结算不改变位置。
  const settled = askFold(fold([call('c1', { questions: [one] }), call('c2', { questions: [two] })]), result('c1', { answers: [{ id: 'q1', selected: [] }] }))
  assert.deepEqual(settled.entries.map(entry => [entry.callId, entry.state]), [['c1', 'answered'], ['c2', 'open']])
})

test('askAnswersOf：读出答案批次；不是批次的结果读不出', () => {
  assert.deepEqual(askAnswersOf([{ type: 'text', text: JSON.stringify({ answers: batch }) }]), batch)
  assert.deepEqual(askAnswersOf([{ type: 'image', url: 'x' }, { type: 'text', text: '{"answers":[]}' }]), [])
  for (const content of [
    undefined, 'x', [],
    [{ type: 'text', text: '不是 JSON' }],
    [{ type: 'text', text: '{"pending":true}' }],
    [{ type: 'text', text: '{"answers":{}}' }],
    [{ type: 'text', text: '{"answers":[{"id":"q"}]}' }],
    [{ type: 'text', text: '{"answers":[{"id":"q","selected":[1]}]}' }],
    [{ type: 'text', text: '{"answers":[{"id":"q","selected":[],"custom":1}]}' }],
  ]) assert.equal(askAnswersOf(content), null)
})

test('parseAskState：折叠出来的状态原样读回；形状不对的存档抛错（这一轮检查点作废、从头重放）', () => {
  const state = fold([
    call('c1', { questions: [one, two] }), result('c1', { answers: batch }),
    call('c2', { questions: [one] }), result('c2', { pending: true }),
    call('c3', { questions: [two] }), result('c3', '出错了', { isError: true }),
    call('c4', { questions: [one] }),
  ])
  assert.deepEqual(parseAskState(JSON.parse(JSON.stringify(state))), state)
  for (const bad of [
    null, 'x', [], {}, { entries: 'x' },
    { entries: [null] },
    { entries: [{ questions: [one], state: 'open' }] },
    { entries: [{ callId: '', questions: [one], state: 'open' }] },
    { entries: [{ callId: 'c', questions: [], state: 'open' }] },
    { entries: [{ callId: 'c', questions: [{ id: 'q' }], state: 'open' }] },
    { entries: [{ callId: 'c', questions: [one], state: 'settled' }] },
    { entries: [{ callId: 'c', questions: [one], state: 'open', answers: [] }] },
    { entries: [{ callId: 'c', questions: [one], state: 'answered' }] },
    { entries: [{ callId: 'c', questions: [one], state: 'answered', answers: [{ id: 'q1' }] }] },
  ]) assert.throws(() => parseAskState(bad), /workbenchAsk/, JSON.stringify(bad))
})

test('无关工具结果不读正文，提问结果只解析一次', () => {
  let reads = 0
  const event = result('other', { answers: batch })
  const block = event.data.message.content[0]
  event.data.message.content = [{ type: 'text', get text() { reads++; return block.text } }]
  const opened = fold([call('c1', { questions: [one, two] })])
  assert.equal(askFold(opened, event), opened)
  assert.equal(reads, 0)
  event.data.message.toolCallId = 'c1'
  assert.equal(askFold(opened, event).entries[0].state, 'answered')
  assert.equal(reads, 1)
})
