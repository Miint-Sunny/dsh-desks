import test from 'node:test'
import assert from 'node:assert/strict'
import { askCardViewOf, askQuestionAnswerOf, askQuestionReplyPresentOf } from '../src/client/ask-model.js'

const one = {
  id: 'q1',
  question: '报告用哪种格式交？',
  options: [{ label: 'Word（.docx）' }, { label: 'PDF' }],
}
const two = {
  id: 'q2',
  question: '附录带哪些？',
  options: [{ label: '数据表' }, { label: '会议记录' }],
  multiSelect: true,
}
const entry = (state, answers) => ({
  callId: 'c1',
  questions: [one, two],
  state,
  ...(answers === undefined ? {} : { answers }),
})

test('等待回答的投影只给出状态，问题数据不带答案', () => {
  const view = askCardViewOf(entry('open'))
  assert.equal(view.phase, 'pending')
  assert.equal(view.continued, false)
  assert.deepEqual(view.questions.map(question => question.answer), [undefined, undefined])
  assert.equal(Object.hasOwn(view, 'answerable'), false)
  assert.equal(Object.hasOwn(view, 'submit'), false)
})

test('回答后的投影按选项文本映射已选答案并保留自定义回答', () => {
  const view = askCardViewOf(entry('answered', [
    { id: 'q1', selected: ['PDF', '不在题目里的选项'] },
    { id: 'q2', selected: ['数据表'], custom: '再加一张图' },
  ]))
  assert.equal(view.phase, 'answered')
  assert.deepEqual(view.questions.map(question => question.answer), [
    { selected: [1] },
    { selected: [0], custom: '再加一张图' },
  ])
})

test('继续和失败状态不会伪装成已回答，坏投影不生成卡片', () => {
  assert.deepEqual([askCardViewOf(entry('continued')).phase, askCardViewOf(entry('continued')).continued], ['none', true])
  assert.deepEqual([askCardViewOf(entry('failed')).phase, askCardViewOf(entry('failed')).continued], ['none', false])
  assert.equal(askCardViewOf(null), undefined)
  assert.equal(askCardViewOf({ callId: 'c1', questions: '坏数据', state: 'open' }), undefined)
})

test('单题答案只接受真实选项，跳过题和自定义文本都能显示', () => {
  assert.equal(askQuestionAnswerOf(one, undefined), undefined)
  assert.deepEqual(askQuestionAnswerOf(one, { id: 'q1', selected: ['PDF', 'Word（.docx）'] }), { selected: [1, 0] })
  assert.deepEqual(askQuestionAnswerOf(one, { id: 'q1', selected: [], custom: '  ' }), { selected: [] })
  assert.deepEqual(askQuestionAnswerOf(one, { id: 'q1', selected: [], custom: '用 PDF' }), { selected: [], custom: '用 PDF' })
  assert.deepEqual(askQuestionAnswerOf({ id: 'q', question: '没有选项' }, { id: 'q', selected: ['x'] }), { selected: [] })
})

test('只在同一轮、提问调用之后的 question-reply 节点与答案完全对应时认作官方问答记录', () => {
  const view = askCardViewOf(entry('answered', [
    { id: 'q1', selected: ['PDF'] },
    { id: 'q2', selected: ['数据表'], custom: '再加一张图' },
  ]))
  const node = { anchorSeq: 12.1, location: { kind: 'step', turn: { turn: 3 } } }
  const reply = (callId, secondAnswer = '再加一张图') => ({
    kind: 'question-reply',
    seq: 14,
    data: {
      callId,
      outcome: 'answered',
      questions: [{ id: 'q1', question: one.question }, { id: 'q2', question: two.question }],
      answers: [{ id: 'q1', selected: ['PDF'] }, { id: 'q2', selected: ['数据表'], custom: secondAnswer }],
    },
  })
  const snapshot = (replyNode, turns = new Map()) => ({
    locations: { getTurn: turn => turn === 3 ? ['call', 'ask', 'reply'] : [] },
    nodes: new Map([
      ['call', { kind: 'tool-call', seq: 12 }],
      ['ask', { kind: 'dsh-workbench-ask', data: { callId: 'c1' } }],
      ['reply', replyNode],
    ]),
    timeline: { turns },
  })
  assert.equal(askQuestionReplyPresentOf(snapshot(reply('c1')), node, view), true)
  assert.equal(askQuestionReplyPresentOf(snapshot(reply('other-call')), node, view), false)
  assert.equal(askQuestionReplyPresentOf(snapshot(reply('c1', '会议记录')), node, view), false)
  assert.equal(askQuestionReplyPresentOf({ ...snapshot(reply('c1')), locations: { getTurn: () => [] } }, node, view), false)
  const unresolved = { ...node, location: { kind: 'unresolved' } }
  const timeline = snapshot(reply('c1'), new Map([[3, { turn: 3, start: { seq: 1 }, end: { seq: 30 } }]]))
  assert.equal(askQuestionReplyPresentOf(timeline, unresolved, view), true)
})

test('官方提交时去掉「（推荐）」后缀，记录照样认得出是哪个选项，也认得出官方已经显示过', () => {
  const question = { id: 'q1', question: '要不要合并？', options: [{ label: '合并（推荐）' }, { label: '先不合并' }] }
  assert.deepEqual(askQuestionAnswerOf(question, { id: 'q1', selected: ['合并'] }), { selected: [0] })
  assert.deepEqual(askQuestionAnswerOf(question, { id: 'q1', selected: ['合并（推荐）'] }), { selected: [0] })
  assert.deepEqual(askQuestionAnswerOf({ options: [{ label: 'Merge (Recommended)' }, { label: 'Merge' }] }, { selected: ['Merge'] }), { selected: [1] }, '有全文一样的先认它')
  const view = askCardViewOf({ callId: 'c1', questions: [question], state: 'answered', answers: [{ id: 'q1', selected: ['合并'] }] })
  const reply = { kind: 'question-reply', seq: 14, data: { callId: 'c1', outcome: 'answered', questions: [{ id: 'q1', question: question.question }], answers: [{ id: 'q1', selected: ['合并'] }] } }
  const snapshot = {
    locations: { getTurn: () => ['ask', 'reply'] },
    nodes: new Map([['ask', { kind: 'dsh-workbench-ask', data: { callId: 'c1' } }], ['reply', reply]]),
    timeline: { turns: new Map() },
  }
  assert.equal(askQuestionReplyPresentOf(snapshot, { anchorSeq: 12.1, location: { kind: 'step', turn: { turn: 3 } } }, view), true)
})
