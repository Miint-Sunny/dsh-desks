/** 评论消息的测试：中文的用户消息一字不差，英文界面下不带汉字；回退记录里的说法的格式。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { composeReviewMessage, describeRevert, hunkRange, rangeText, reviewHunkDigest } from '../lib/review/copy.js'
import { REVIEW_PANEL_EN, REVIEW_PANEL_ZH } from '../src/client/review-panel-copy.js'
import { composeScopeMessage, revertWhat, scopeMessageText, turnFailureText } from '../src/client/review-panel-model.js'

const HAN = /\p{Script=Han}/u
const fill = (text, params = {}) => text.replace(/\{(\w+)\}/g, (whole, name) => (name in params ? String(params[name]) : whole))
const placeholders = text => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort()
const panelText = dict => (key, params) => fill(dict[key], params)
const en = panelText(REVIEW_PANEL_EN)

test('评论消息的格式：评论按文件和行号排好，带上那几行原文，最后列回退过的地方', () => {
  const message = composeReviewMessage({
    turn: 3,
    comments: [
      { display: 'src/styles/form.css', line: 21, snippet: '.field-error { color: var(--danger); font-size: 12px; }', text: '颜色用设计稿里的 #D93025，不要用变量。' },
      { display: 'src/pages/Login.tsx', line: 42, snippet: '{email.error && <p className="field-error">{email.error}</p>}', text: '错误提示加 role="alert"，读屏软件才能读到。' },
    ],
    reverts: [{ display: 'src/pages/Login.test.tsx', description: '第 3–7 行这一处' }],
  })
  assert.equal(message, [
    '请按下面的评论修改第 3 轮的改动：',
    '',
    '1. src/pages/Login.tsx 第 42 行',
    '   > {email.error && <p className="field-error">{email.error}</p>}',
    '   错误提示加 role="alert"，读屏软件才能读到。',
    '',
    '2. src/styles/form.css 第 21 行',
    '   > .field-error { color: var(--danger); font-size: 12px; }',
    '   颜色用设计稿里的 #D93025，不要用变量。',
    '',
    '我已经回退了 src/pages/Login.test.tsx 第 3–7 行这一处。',
  ].join('\n'))
})

test('评论消息：多行的评论每行都缩进，保持清单的样子', () => {
  const message = composeReviewMessage({
    turn: 1,
    comments: [{ display: 'a.ts', line: 3, snippet: 'x', text: '第一行\n第二行' }],
    reverts: [],
  })
  assert.equal(message, [
    '请按下面的评论修改第 1 轮的改动：',
    '',
    '1. a.ts 第 3 行',
    '   > x',
    '   第一行',
    '   第二行',
  ].join('\n'))
})

test('评论消息：只有回退没有评论时，只说回退；多处回退列成清单', () => {
  assert.equal(
    composeReviewMessage({ turn: 2, comments: [], reverts: [{ display: 'a.ts', description: '第 3–7 行这一处' }] }),
    '我已经回退了 a.ts 第 3–7 行这一处。',
  )
  assert.equal(
    composeReviewMessage({ turn: 2, comments: [], reverts: [
      { display: 'a.ts', description: '第 3–7 行这一处' },
      { display: 'b/new.ts', description: '整个文件' },
    ] }),
    ['我已经回退了以下改动：', '1. a.ts 第 3–7 行这一处', '2. b/new.ts 整个文件'].join('\n'),
  )
})

test('评论消息：评论和回退都为空时是 undefined，调用方不该发', () => {
  assert.equal(composeReviewMessage({ turn: 1, comments: [], reverts: [] }), undefined)
})

test('行区间的写法：一行一行号，多行用长破折号', () => {
  assert.equal(rangeText({ start: 42, end: 42 }), '第 42 行')
  assert.equal(rangeText({ start: 3, end: 7 }), '第 3–7 行')
})

test('一处回退的说法：优先用这一轮结束时的行号；结束时这里是空的用开始前的行号；整个文件就是整个文件', () => {
  assert.deepEqual(hunkRange({ oldStart: 12, oldLines: 6, newStart: 12, newLines: 6 }), { start: 12, end: 17 })
  assert.deepEqual(hunkRange({ oldStart: 3, oldLines: 5, newStart: 1, newLines: 0 }), { start: 3, end: 7 })
  assert.equal(describeRevert({ oldStart: 12, oldLines: 6, newStart: 12, newLines: 6 }), '第 12–17 行这一处')
  assert.equal(describeRevert({ oldStart: 42, oldLines: 3, newStart: 42, newLines: 3 }), '第 42–44 行这一处')
  assert.equal(describeRevert(null), '整个文件')
})

test('评论消息：报过又撤销的回退写在最后，一句一条；只有撤销时也能单独成一条', () => {
  assert.equal(
    composeReviewMessage({ turn: 2, comments: [], reverts: [], undoneReverts: [{ display: 'b.md', description: '整个文件' }] }),
    '我撤销了对 b.md 整个文件的回退。',
  )
  assert.equal(
    composeReviewMessage({ turn: 2, comments: [], undoneReverts: [
      { display: 'b.md', description: '整个文件' },
      { display: 'a.ts', description: '第 3–7 行这一处' },
    ] }),
    ['我撤销了对以下改动的回退，文件已经变回这一轮结束时的样子：', '1. b.md 整个文件', '2. a.ts 第 3–7 行这一处'].join('\n'),
  )
  // 有评论时：回退清单在前，撤销说明在后，段间空一行
  assert.equal(
    composeReviewMessage({
      turn: 2,
      comments: [{ display: 'a.ts', line: 1, snippet: 'l1', text: '改这里' }],
      reverts: [{ display: 'b.md', description: '整个文件' }],
      undoneReverts: [{ display: 'c.ts', description: '第 2 行这一处' }],
    }),
    ['请按下面的评论修改第 2 轮的改动：', '', '1. a.ts 第 1 行', '   > l1', '   改这里', '', '我已经回退了 b.md 整个文件。', '', '我撤销了对 c.ts 第 2 行这一处的回退。'].join('\n'),
  )
})

test('回退的词条：英文不带汉字，中英文插的值一样', () => {
  const keys = Object.keys(REVIEW_PANEL_ZH).filter(key => /^rp\.(turn|what)\./.test(key))
  assert.ok(keys.length > 0)
  for (const key of keys) {
    assert.doesNotMatch(REVIEW_PANEL_EN[key], HAN, key)
    assert.deepEqual(placeholders(REVIEW_PANEL_EN[key]), placeholders(REVIEW_PANEL_ZH[key]), key)
  }
})

test('回退失败和已回退的说法：英文不带汉字；没见过的码写出码；没记行区间的记录原样显示', () => {
  const failures = [
    { code: 'running' }, { code: 'conflict-changed-file', params: { file: 'a.ts' } },
    { code: 'turn-unavailable', params: { file: 'a.ts' } }, { code: 'network' }, { code: 'http-500' },
  ]
  const t = (key, params) => (key === 'review.disconnected' ? 'disconnected' : en(key, params))
  for (const failure of failures) {
    const text = turnFailureText(t, failure)
    assert.doesNotMatch(text, HAN, failure.code)
    assert.doesNotMatch(text, /[{}]/, failure.code)
  }
  assert.match(turnFailureText(t, failures[1]), /a\.ts changed after this turn/)
  assert.match(turnFailureText(t, failures[2]), /a\.ts/)
  assert.notEqual(turnFailureText(t, failures[2]), turnFailureText(t, failures[1]))
  for (const failure of failures.slice(1, 3)) {
    assert.match(turnFailureText(panelText(REVIEW_PANEL_ZH), failure), /a\.ts.*对照本轮差异手动修改/)
  }
  assert.match(turnFailureText(t, failures[4]), /http-500/)
  for (const range of [null, { start: 2, end: 2 }, { start: 2, end: 9 }]) {
    assert.doesNotMatch(revertWhat(en, { range, description: '整个文件' }), HAN)
  }
  assert.equal(revertWhat(en, { description: '整个文件' }), '整个文件')
})

test('发进对话的消息跟着界面语言；评论认行用的范围标记不变', () => {
  const comments = [{ display: 'a.ts', line: 3, side: 'old', detached: true, snippet: 'x', text: 'rename' }]
  assert.match(composeReviewMessage({ locale: 'en', turn: 2, comments }), /\bcomment\b/)
  const grouped = composeScopeMessage({ locale: 'en', scopeText: 'A', comments: [...comments, ...comments, { ...comments[0], scopeText: 'B' }] })
  assert.match(grouped, /\bcomments\b[\s\S]*\bcomment\b/)
  const scopes = [
    { kind: 'unstaged' }, { kind: 'staged' }, { kind: 'uncommitted' }, { kind: 'branch', base: 'main' },
    { kind: 'branch', base: 'main', includeUncommitted: true }, { kind: 'branch', base: 'main', from: 'a1b2c3d4', to: 'f9e8d7c6' },
  ]
  const staged = { scopeText: scopeMessageText({ kind: 'staged' }, 'feat/x'), scopeRef: { scope: { kind: 'staged' }, branch: 'feat/x' } }
  for (const scope of scopes) {
    const added = { scopeText: scopeMessageText(scope, 'feat/x'), scopeRef: { scope, branch: 'feat/x' } }
    const stored = comments.map(comment => ({ ...comment, ...added }))
    // 现在显示的范围和评论记下的不是同一个时，开头仍按评论自己的范围写。
    for (const shown of [added, staged]) {
      assert.doesNotMatch(composeScopeMessage({ locale: 'en', ...shown, comments: stored }), HAN)
      assert.ok(composeScopeMessage({ locale: 'zh', ...shown, comments: stored }).includes(added.scopeText))
    }
  }
  // 只记了范围标记的评论：还是现在这个范围就按现在的语言写开头。
  const scopeText = scopeMessageText({ kind: 'unstaged' }, null)
  const bare = comments.map(comment => ({ ...comment, scopeText }))
  assert.doesNotMatch(composeScopeMessage({ locale: 'en', scopeText, scopeRef: { scope: { kind: 'unstaged' }, branch: null }, comments: bare }), HAN)
  const reverts = [{ display: 'b.ts', description: revertWhat(en, { range: null }) }, { display: 'c.ts', description: revertWhat(en, { range: { start: 1, end: 2 } }) }]
  for (const input of [{ comments, reverts, undoneReverts: reverts }, { comments: [], reverts: [reverts[0]], undoneReverts: [reverts[1]] }]) {
    assert.doesNotMatch(composeReviewMessage({ locale: 'en', turn: 2, ...input }), HAN)
  }
})

test('改动块的摘要在没有 Web Crypto 的页面上也算得出，比较方式、行号、正文任一不同就不同', t => {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {} })
  t.after(() => Object.defineProperty(globalThis, 'crypto', real))
  const hunk = { oldStart: 3, oldLines: 1, newStart: 3, newLines: 1, lines: ['-旧', '+新'] }
  const digest = reviewHunkDigest({ coarse: false, hunks: [hunk] }, 0)
  assert.match(digest, /^[0-9a-f]{16}$/)
  assert.equal(reviewHunkDigest({ hunks: [{ ...hunk }] }, 0), digest)
  const others = [{ coarse: true, hunks: [hunk] }, ...[{ newStart: 4 }, { oldLines: 2 }, { lines: ['-旧', '+新 '] }].map(change => ({ hunks: [{ ...hunk, ...change }] }))]
  assert.equal(new Set([digest, ...others.map(diff => reviewHunkDigest(diff, 0))]).size, 5)
  assert.equal(reviewHunkDigest({ hunks: [] }, 0), undefined)
})
