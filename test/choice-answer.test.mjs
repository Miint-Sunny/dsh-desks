import { test } from 'node:test'
import assert from 'node:assert/strict'
import { choiceAnswerFold, choiceAnswerOf, userMessageTextOf } from '../lib/choice-answer.js'
import { wrapUpReplyPrefix } from '../lib/reply-text.js'

/** 一条用户自己发的消息。 */
function message(text, kind = 'user') {
  return { type: 'user/message', data: { id: `m-${text}`, source: { kind }, content: [{ type: 'text', text }] } }
}

test('用户消息的文字：只认用户自己发的，文字块按顺序连起来', () => {
  assert.equal(userMessageTextOf(message(' 现在发 ')), '现在发')
  assert.equal(userMessageTextOf({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第一行' }, { type: 'image' }, { type: 'text', text: '第二行' }] } }), '第一行\n第二行')
  assert.equal(userMessageTextOf({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'image' }] } }), undefined)
  assert.equal(userMessageTextOf({ type: 'user/message', data: { source: { kind: 'user' }, content: '现在发' } }), undefined)
  assert.equal(userMessageTextOf(message('现在发', 'compact-checkpoint')), undefined)
  assert.equal(userMessageTextOf({ type: 'turn/start', data: { turn: 2 } }), undefined)
  assert.equal(userMessageTextOf(undefined), undefined)
})

test('消息等于哪个选项就是选了哪个；说的不是任何一个选项就是没选', () => {
  const options = [{ label: '现在发' }, { label: '只发预览版', detail: '正式版留到下周' }, { label: '先不发' }]
  assert.equal(choiceAnswerOf(options, '现在发'), 0)
  assert.equal(choiceAnswerOf(options, '只发预览版'), 1)
  assert.equal(choiceAnswerOf(options, '现在发布'), null)
  assert.equal(choiceAnswerOf(options, ''), null)
  assert.equal(choiceAnswerOf([], '现在发'), null)
})

test('回答只记在最新的那张卡片上；最新的不是待回答的卡片时状态原样返回', () => {
  const card = (turn, labels) => ({ turn, recap: '总结', ask: '问题', actions: labels.map(label => ({ label })) })
  const state = { entries: [card(1, ['甲', '乙']), { turn: 2, recap: '只有总结' }, card(3, ['丙', '丁'])] }
  const pick = message('> 问题\n\n丁')
  pick.data.source.rpcId = wrapUpReplyPrefix(state.entries[2], false) + 'request'
  const answered = choiceAnswerFold(state, pick)
  assert.equal(answered.entries[0].answer, undefined)
  assert.equal(answered.entries[1].answer, undefined)
  assert.equal(answered.entries[2].answer, 1)
  assert.notEqual(answered, state)
  assert.notEqual(answered.entries, state.entries)
  assert.equal(answered.entries[0], state.entries[0])
  assert.equal(state.entries[2].answer, undefined, '原状态不改')
  // 已经回答过的卡片不再改。
  assert.equal(choiceAnswerFold(answered, message('丙')), answered)
  // 说的不是选项：记成没选。
  const none = choiceAnswerFold(state, message('等我先看一眼'))
  assert.equal(none.entries[2].answer, null)
  // 最新的条目不是卡片：旧卡片已经过期，消息不回答它。
  const superseded = { entries: [card(1, ['甲', '乙']), { turn: 2, recap: '只有总结' }] }
  assert.equal(choiceAnswerFold(superseded, message('甲')), superseded)
  // 没有卡片、不是用户消息：原样返回。
  const plain = { entries: [{ turn: 1, recap: '总结' }] }
  assert.equal(choiceAnswerFold(plain, message('甲')), plain)
  assert.equal(choiceAnswerFold(state, { type: 'turn/start', data: { turn: 4 } }), state)
  assert.deepEqual(choiceAnswerFold({ entries: [] }, message('甲')), { entries: [] })
})
