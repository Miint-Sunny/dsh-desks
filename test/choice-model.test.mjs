/** 选择卡片的纯函数：选项规范化、卡片现在是什么状态、每一行的样子、「其余 N 项」开关。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { choiceMoreOf, choiceOptionsOf, choicePhaseOf, choiceRowsOf } from '../src/client/choice-model.js'

const options = [{ label: '现在发', detail: '合并后建正式版' }, { label: '只发预览版' }, { label: '先不发' }]

test('选项：文字、{label, detail} 和 DSH 提问的 {label, description} 都成 {label, detail?}', () => {
  assert.deepEqual(choiceOptionsOf(['现在发', { label: '只发预览版', detail: '正式版留到下周' }, { label: 'PDF', description: '只读' }, { label: '空说明', detail: '   ' }]),
    [{ label: '现在发' }, { label: '只发预览版', detail: '正式版留到下周' }, { label: 'PDF', detail: '只读' }, { label: '空说明' }])
  assert.deepEqual(choiceOptionsOf(undefined), [])
  assert.deepEqual(choiceOptionsOf([{ detail: '没有 label' }, null, '  ']), [])
})

test('状态：没回答时是待回答；发出去以后是发送中；选了是已选；没选、或者卡片已经不活动了，是没选', () => {
  assert.equal(choicePhaseOf({}), 'pending')
  assert.equal(choicePhaseOf({ live: true }), 'pending')
  assert.equal(choicePhaseOf({ live: false }), 'none')
  assert.equal(choicePhaseOf({ sending: 0 }), 'sending')
  assert.equal(choicePhaseOf({ answer: 0 }), 'answered')
  assert.equal(choicePhaseOf({ answer: null }), 'none')
  assert.equal(choicePhaseOf({ answer: null, live: true }), 'none')
  assert.equal(choicePhaseOf({ answer: 0, sending: 0 }), 'sending')
})

test('行：待回答时第一项是推荐项，都不灰、都能点', () => {
  const rows = choiceRowsOf(options, {})
  assert.deepEqual(rows.map(row => [row.label, row.state, row.rest, row.disabled]), [
    ['现在发', 'emph', false, false],
    ['只发预览版', 'idle', false, false],
    ['先不发', 'idle', false, false],
  ])
  assert.equal(rows[0].detail, '合并后建正式版')
  assert.equal(rows[1].detail, undefined)
  assert.deepEqual(rows.map(row => row.index), [0, 1, 2])
  assert.deepEqual(choiceRowsOf(['甲', '乙'], { live: false }).map(row => row.state), ['muted', 'muted'])
})

test('行：宿主不让点时（选项还没读出来、正在忙别的）待回答的行也停用，样子不变', () => {
  const rows = choiceRowsOf(options, { disabled: true })
  assert.deepEqual(rows.map(row => [row.state, row.rest, row.disabled]), [['emph', false, true], ['idle', false, true], ['idle', false, true]])
})

test('行：发送中选中的那行在转圈，其余变灰，都不能再点，也都不收起', () => {
  const rows = choiceRowsOf(options, { sending: 1 })
  assert.deepEqual(rows.map(row => [row.state, row.rest, row.disabled]), [['muted', false, true], ['sending', false, true], ['muted', false, true]])
})

test('行：回答以后只留选中的那项，其余收起来；没选就全部收起', () => {
  const answered = choiceRowsOf(options, { answer: 1 })
  assert.deepEqual(answered.map(row => [row.state, row.rest, row.disabled]), [['muted', true, true], ['chosen', false, true], ['muted', true, true]])
  const none = choiceRowsOf(options, { answer: null })
  assert.deepEqual(none.map(row => [row.state, row.rest]), [['muted', true], ['muted', true], ['muted', true]])
  // 下标越界的答案不当选中。
  assert.deepEqual(choiceRowsOf(options, { answer: 7 }).map(row => row.state), ['muted', 'muted', 'muted'])
})

test('其余 N 项：回答后是没选的条数，没选时是全部；没有可收起的就不给开关', () => {
  assert.deepEqual(choiceMoreOf(choiceRowsOf(options, { answer: 0 })), { key: 'choice.more', count: 2 })
  assert.deepEqual(choiceMoreOf(choiceRowsOf(options, { answer: null })), { key: 'choice.none', count: 3 })
  assert.deepEqual(choiceMoreOf(choiceRowsOf(options, { live: false })), { key: 'choice.none', count: 3 })
  assert.equal(choiceMoreOf(choiceRowsOf(options, {})), undefined)
  assert.equal(choiceMoreOf(choiceRowsOf(options, { sending: 0 })), undefined)
  assert.equal(choiceMoreOf(choiceRowsOf([{ label: '只有一项' }], { answer: 0 })), undefined)
  assert.equal(choiceMoreOf([]), undefined)
})
