import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reverseHunks } from '../lib/review/revert.js'

const edit = { newStart: 1, lines: [' l1', '-l2', '+L2', ' l3'] }

test('按原行号回退，不能把另一处相同的段落当作原段', () => {
  const text = 'l1\nL2\nl3\n'
  assert.deepEqual(reverseHunks(text + text, [edit]), { text: 'l1\nl2\nl3\n' + text })
  for (const prefix of ['added\n', 'l1\nchanged\nl3\n', 'l1\nL2\nextra\nl3\n']) {
    assert.equal(reverseHunks(prefix + text, [edit]), undefined)
  }
})

test('多处增删均按轮末行号拼接，保留未选行和统一换行', () => {
  const add = { newStart: 1, lines: ['+a', '+b', ' c'] }
  const remove = { newStart: 5, lines: [' d', '-e', '-f', ' g'] }
  const text = 'a\r\nb\r\nc\r\n保留\r\nd\r\ng\r\n'
  assert.deepEqual(reverseHunks(text, [add, remove]), { text: 'c\r\n保留\r\nd\r\ne\r\nf\r\ng\r\n' })
  assert.equal(reverseHunks(text, [remove, add]), undefined)
  assert.equal(reverseHunks(text, [add, add]), undefined)
  assert.equal(reverseHunks(text.replace('g', 'X'), [add, remove]), undefined)
})

test('新建、删除、整文件替换和空文件', () => {
  assert.deepEqual(reverseHunks('a\nb\n', [{ newStart: 1, lines: ['+a', '+b'] }]), { text: '' })
  assert.deepEqual(reverseHunks('', [{ newStart: 1, lines: ['-x', '-y'] }]), { text: 'x\ny\n' })
  assert.deepEqual(reverseHunks('new\n', [{ newStart: 1, lines: ['-old', '+new'] }]), { text: 'old\n' })
  assert.deepEqual(reverseHunks('', []), { text: '' })
})

test('整文件不能用刚改出的内容匹配另一块', () => {
  const hunks = [{ newStart: 1, lines: ['-old', '+new'] }, { newStart: 2, lines: ['-new', '+third'] }]
  assert.equal(reverseHunks('user\nthird\n', hunks), undefined)
})

test('几十万短行按顺序写回', () => {
  const size = 180000
  const hunk = { newStart: 1, lines: Array(size).fill('-a').concat(Array(size).fill('+b')) }
  assert.equal(reverseHunks('b\n'.repeat(size), [hunk]).text, 'a\n'.repeat(size))
})
