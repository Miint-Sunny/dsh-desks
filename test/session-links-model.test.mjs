/**
 * 关联会话（feat#367.3）的纯函数（src/client/session-links-model.js）：宿主回答的解析、清单每一行的状态和
 * 时间列、子会话「来自」行、侧边栏缩进的相邻判断、什么时候重读宿主的父子记录。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  linksFromOf, linksIndentCss, linksIndented, linksIndex, linksItemsOf, linksParse, linksStopped, linksUnseen,
} from '../src/client/session-links-model.js'

const link = (childId, parentId, over = {}) => ({ childId, parentId, title: `题目-${childId}`, startedAt: 1, ...over })
const entry = (id, over = {}) => ({ id, displayTitle: `会话-${id}`, updatedAt: 100, ...over })

test('宿主回答形状不对时返回 undefined，单条坏记录丢掉', () => {
  assert.equal(linksParse(undefined), undefined)
  assert.equal(linksParse({ ok: false, error: { code: 'links-failed' } }), undefined)
  assert.equal(linksParse({ ok: true, value: {} }), undefined)
  const parsed = linksParse({ ok: true, value: { links: [
    link('a', 'p', { state: 'done', reportedAt: 5 }),
    { childId: 'b', parentId: 'p', title: 3, startedAt: 1 },
    { childId: 'bad id', parentId: 'p', title: 'x', startedAt: 1 },
    link('c', 'p', { state: 7 }),
    'junk',
  ] } })
  assert.deepEqual(parsed, [link('a', 'p', { state: 'done', reportedAt: 5 }), link('c', 'p')])
})

test('索引按子会话找来源，按来源找子会话', () => {
  const { parentOf, childrenOf } = linksIndex([link('a', 'p'), link('b', 'p'), link('c', 'q')])
  assert.equal(parentOf.get('a').parentId, 'p')
  assert.deepEqual(childrenOf.get('p').map(item => item.childId), ['a', 'b'])
  assert.equal(childrenOf.get('x'), undefined)
})

test('清单行：等待类排在官方「需要处理」，时间列写侧边栏同一个简写', () => {
  const children = [link('q', 'p'), link('a', 'p'), link('pl', 'p')]
  const byId = { q: entry('q'), a: entry('a'), pl: entry('pl') }
  const statuses = new Map([
    ['q', { running: true, pendingInteraction: { kind: 'question' } }],
    ['a', { running: true, pendingInteraction: { kind: 'approval' } }],
    ['pl', { running: false, pendingInteraction: { kind: 'plan-review' } }],
  ])
  const items = linksItemsOf({ children, byId, statuses, archivedIds: [] })
  assert.deepEqual(items.map(item => [item.id, item.status, item.timeKey]), [
    ['q', 'attention', 'links.compact.answer'],
    ['a', 'attention', 'links.compact.approval'],
    ['pl', 'attention', 'links.compact.plan'],
  ])
  assert.ok(items.every(item => item.kind === 'live'))
})

test('清单行：进行中交给官方计时，停下来的按回报分完成、失败、已停止，时间取会话的更新时间', () => {
  const children = [link('r', 'p'), link('d', 'p', { state: 'done' }), link('e', 'p', { state: 'error' }), link('s', 'p', { state: 'stopped' }), link('w', 'p', { state: 'waiting' })]
  const byId = { r: entry('r'), d: entry('d', { updatedAt: 200 }), e: entry('e'), s: entry('s'), w: entry('w', { updatedAt: 300 }) }
  const statuses = new Map([['r', { running: true }], ['d', { running: false }], ['e', { running: false }], ['s', { running: false }], ['w', { running: false }]])
  const items = Object.fromEntries(linksItemsOf({ children, byId, statuses, archivedIds: [] }).map(item => [item.id, item]))
  assert.equal(items.r.status, 'running')
  assert.equal(items.r.time, undefined)
  assert.equal(items.d.status, 'done')
  assert.equal(items.d.time, 200)
  assert.equal(items.e.status, 'failed')
  assert.equal(items.s.status, 'canceled')
  assert.notEqual(items.w.status, 'done')
})

test('关联会话重启后按子会话的实际结果显示图标和中断标记，优先于旧回报', () => {
  const read = (turnOutcome, status, reported = 'waiting') => linksItemsOf({
    children: [link('child', 'p', { state: reported })],
    byId: { child: entry('child', { running: false, projectionValues: { workbenchSessionCards: { turnOutcome } } }) },
    statuses: new Map([['child', status]]),
  })[0]
  for (const turnOutcome of ['interrupted', 'open']) {
    const row = read(turnOutcome, { running: false })
    assert.equal(row.status, 'canceled')
    assert.equal(row.timeKey, 'scard.state.interrupted')
  }
  assert.equal(read('stopped').status, 'canceled')
  assert.equal(read('error').status, 'failed')
  assert.equal(read('done').status, 'done')
  assert.deepEqual([
    read('interrupted', { running: false }, 'done').status,
    read('done', { running: false }, 'error').status,
  ], ['canceled', 'done'])
  assert.equal(read('interrupted', { running: true }).status, 'running')
  assert.equal(read('done', { pendingInteraction: { kind: 'approval' } }).status, 'attention')
})

test('清单行：DSH 还没给出状态时用会话条目上的 running', () => {
  const items = linksItemsOf({ children: [link('r', 'p')], byId: { r: entry('r', { running: true }) }, statuses: new Map(), archivedIds: [] })
  assert.equal(items[0].status, 'running')
})

test('清单行：标题用会话现在的名字，取不到时用卡片题目', () => {
  const items = linksItemsOf({ children: [link('a', 'p'), link('b', 'p')], byId: { a: entry('a', { displayTitle: '改过的名字' }), b: entry('b', { displayTitle: '' }) }, statuses: new Map(), archivedIds: [] })
  assert.deepEqual(items.map(item => item.text), ['改过的名字', '题目-b'])
})

test('清单行：已归档和找不到的会话保留一行，不跳转，时间列写原因', () => {
  const items = linksItemsOf({
    children: [link('arch', 'p'), link('gone', 'p')],
    byId: { arch: entry('arch') },
    statuses: new Map([['arch', { running: true }]]),
    archivedIds: ['arch'],
  })
  assert.deepEqual(items.map(item => [item.id, item.kind, item.status, item.timeKey, item.text]), [
    ['arch', 'archived', 'inactive', 'links.archived', '会话-arch'],
    ['gone', 'missing', 'inactive', 'links.missing', '题目-gone'],
  ])
})

test('「来自」行：只给子会话，来源归档或找不到时写明', () => {
  const { parentOf } = linksIndex([link('c', 'p'), link('d', 'gone'), link('e', 'arch')])
  const byId = { p: entry('p', { displayTitle: '整理发版说明' }), c: entry('c'), arch: entry('arch') }
  assert.equal(linksFromOf({ sessionId: 'p', parentOf, byId, archivedIds: [] }), undefined)
  assert.deepEqual(linksFromOf({ sessionId: 'c', parentOf, byId, archivedIds: [] }), { parentId: 'p', title: '整理发版说明', kind: 'live' })
  assert.deepEqual(linksFromOf({ sessionId: 'c', parentOf, byId: { p: entry('p', { displayTitle: '' }) } }),
    { parentId: 'p', title: 'p', kind: 'live' })
  assert.deepEqual(linksFromOf({ sessionId: 'd', parentOf, byId, archivedIds: [] }), { parentId: 'gone', title: undefined, kind: 'missing' })
  assert.equal(linksFromOf({ sessionId: 'e', parentOf, byId, archivedIds: ['arch'] }).kind, 'archived')
})

test('缩进：子会话紧跟来源会话或紧跟同一来源的子会话时缩进', () => {
  const { parentOf } = linksIndex([link('c1', 'p'), link('c2', 'p'), link('x', 'q')])
  const keys = ['workspace:w', 'session:p', 'session:c1', 'session:c2', 'session:o', 'session:x']
  assert.deepEqual([...linksIndented(keys, parentOf)].sort(), ['c1', 'c2'])
})

test('缩进：按「最近更新」排序、子会话离开来源会话时不缩进', () => {
  const { parentOf } = linksIndex([link('c1', 'p'), link('c2', 'p')])
  assert.deepEqual([...linksIndented(['session:c2', 'session:o', 'session:p', 'session:c1'], parentOf)], ['c1'])
  assert.deepEqual([...linksIndented(['session:c2', 'session:o', 'session:p'], parentOf)], [])
})

test('缩进：分组标题、「更多」行隔开时不缩进；找不到官方行时什么都不缩进', () => {
  const { parentOf } = linksIndex([link('c', 'p')])
  assert.deepEqual([...linksIndented(['session:p', 'workspace:w2', 'session:c'], parentOf)], [])
  assert.deepEqual([...linksIndented(['session:p', 'overflow:w', 'session:c'], parentOf)], [])
  assert.deepEqual([...linksIndented([], parentOf)], [])
})

test('缩进样式只认官方会话行属性，编号形状不对的不写', () => {
  const css = linksIndentCss(new Set(['c1', 'bad"]{}']))
  assert.match(css, /\[data-row-key="session:c1"\]>:first-child\{margin-inline-start:16px\}/)
  assert.doesNotMatch(css, /bad/)
  assert.equal(linksIndentCss(new Set()), '')
})

test('重读时机：出现没见过的会话，或子会话从进行中停下', () => {
  assert.equal(linksUnseen(new Set(['a']), { a: {}, b: {} }), true)
  assert.equal(linksUnseen(new Set(['a', 'b']), { a: {} }), false)
  const childIds = new Set(['c'])
  assert.equal(linksStopped(new Map([['c', { running: true }]]), new Map([['c', { running: false }]]), childIds), true)
  assert.equal(linksStopped(new Map([['c', { running: false }]]), new Map([['c', { running: false }]]), childIds), false)
  assert.equal(linksStopped(new Map([['o', { running: true }]]), new Map([['o', { running: false }]]), childIds), false)
  assert.equal(linksStopped(undefined, new Map(), childIds), false)
})
