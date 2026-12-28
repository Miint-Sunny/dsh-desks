/**
 * 审阅面板网页端：在替身 React 里跑构建好的 lib/client.js，宿主是内存替身
 * （/api/dsh-workbench.git-review、改动审阅的 changes.* 和 review.*）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMemoryStorage, loadClient, textOf } from './react-harness.mjs'
import { reviewHunkDigest } from '../lib/review/copy.js'

const CLIENT = new URL('../lib/client.js', import.meta.url)
const SESSION = 's1'
const REPO = '0123456789abcdef'
const PANEL = `dsh-resource://wbreview/session/${SESSION}`
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const ctxLine = (old, now, text) => ({ kind: 'context', old, new: now, text })
const addLine = (now, text) => ({ kind: 'add', new: now, text })
const delLine = (old, text) => ({ kind: 'delete', old, text })
const redirectTs = () => ({
  path: 'src/auth/redirect.ts', status: 'modified', binary: false, tooLarge: false, added: 2, deleted: 1,
  hunks: [{ id: 'h0', oldStart: 12, oldLines: 3, newStart: 12, newLines: 4, lines: [
    ctxLine(12, 12, 'export function rememberTarget(url: string) {'),
    delLine(13, "  sessionStorage.setItem('target', url)"),
    addLine(13, '  if (!isSameOrigin(url)) return'),
    addLine(14, '  sessionStorage.setItem(TARGET_KEY, url)'),
    ctxLine(14, 15, '}'),
  ] }],
})
const loginMd = () => ({
  path: 'docs/login.md', status: 'untracked', binary: false, tooLarge: false, added: 2, deleted: 0,
  hunks: [{ id: 'h0', oldStart: 0, oldLines: 0, newStart: 1, newLines: 2, lines: [addLine(1, '# 登录'), addLine(2, '跳转回原页面')] }],
})
const diffOf = (scope, files, version = 'v1') => ({
  ok: true, scope, version, files,
  totals: { files: files.length, added: files.reduce((n, f) => n + f.added, 0), deleted: files.reduce((n, f) => n + f.deleted, 0) },
})
const repoStatus = (over = {}) => ({
  id: REPO, name: 'app', kind: 'git', root: '/work/app', branch: 'feat/login-redirect', head: 'a1b2c3d', headOid: 'a1b2c3d'.padEnd(40, '0'), detached: false,
  upstream: 'origin/feat/login-redirect', remoteBranchMissing: false, ahead: 2, behind: 0, conflicts: 0,
  pushTarget: { remote: 'origin', branch: 'feat/login-redirect', setUpstream: false },
  counts: { unstaged: 2, staged: 1, uncommitted: 2 }, ...over,
})

/** 内存里的宿主。diffs 按范围给回答；posts 记下每个 POST（带头）；reply[action] 改某个动作的回答。 */
function reviewHost() {
  const host = {
    token: 'tok-1', running: false, repos: [repoStatus()],
    diffs: { unstaged: diffOf('unstaged', [loginMd(), redirectTs()]), staged: diffOf('staged', [redirectTs()]), uncommitted: diffOf('uncommitted', [loginMd(), redirectTs()]), branch: diffOf('branch', [redirectTs()]) },
    branches: { ok: true, defaultBase: 'main', local: ['main', 'feat/login-redirect'], remote: ['origin/main'] },
    commits: { ok: true, commits: [
      { sha: 'c3'.padEnd(40, '3'), short: 'c333333', subject: '登录后跳转回原来的页面', time: '2026-11-20T10:00:00Z' },
      { sha: 'c2'.padEnd(40, '2'), short: 'c222222', subject: '会话过期后重新登录', time: '2026-11-19T10:00:00Z' },
    ], truncated: false },
    gets: [], posts: [], reply: {}, generation: [],
  }
  host.fetch = async (url, init = {}) => {
    const at = new URL(String(url), 'http://dsh.test/')
    const query = Object.fromEntries(at.searchParams)
    const method = init.method ?? 'GET'
    if (at.pathname === '/api/dsh-workbench.git-review' && method === 'GET') {
      host.gets.push(query)
      if (query.requestId !== undefined) return json(host.generation.shift() ?? { ok: true, status: 'running' })
      if (Object.keys(query).length === 1) return json({ ok: true, token: host.token, running: host.running, repos: host.repos })
      if (query.branches === '1') return json(host.branches)
      if (query.commits === '1') return json(host.commits)
      const answer = typeof host.diffs[query.scope] === 'function' ? await host.diffs[query.scope](query) : host.diffs[query.scope]
      return json(answer, answer.ok === false ? 409 : 200)
    }
    if (at.pathname === '/api/dsh-workbench.git-review' && method === 'POST') {
      const body = JSON.parse(init.body)
      const headers = new Headers(init.headers)
      host.posts.push({ ...body, token: headers.get('x-dsh-workbench-git-review'), type: headers.get('content-type') })
      if (headers.get('x-dsh-workbench-git-review') !== host.token) return json({ ok: false, code: 'forbidden' }, 403)
      const reply = host.reply[body.action]
      const answer = typeof reply === 'function' ? await reply(body) : reply ?? { ok: true, ...(body.action === 'revert' ? { undoId: '00000000-0000-4000-8000-000000000001' } : {}) }
      return json(answer, answer.ok === false ? 409 : 200)
    }
    if (at.pathname === '/api/changes.summary') {
      host.gets.push({ summary: query.seq })
      return json({ turn: 5, files: [{ path: 'src/editor/save.ts', display: 'src/editor/save.ts', added: 2, deleted: 1 }], total: 1, added: 2, deleted: 1 })
    }
    if (at.pathname === '/api/changes.diff') {
      return json({ kind: 'text', path: 'src/editor/save.ts', display: 'src/editor/save.ts', before: true, after: true, coarse: false, hunks: [{ oldStart: 40, oldLines: 2, newStart: 40, newLines: 3, lines: [' export async function saveDraft(doc) {', '-  await store.write(doc.id, doc.text)', '+  const token = beginWrite(doc.id)', '+  await store.write(doc.id, doc.text)'] }] })
    }
    if (at.pathname === '/api/dsh-workbench.review.state') return json({ ok: true, reverts: host.turnReverts ?? [] })
    if (at.pathname === '/api/dsh-workbench.review.revert' || at.pathname === '/api/dsh-workbench.review.undo') {
      host.posts.push({ turnAction: at.pathname.split('.').pop(), ...JSON.parse(init.body) })
      return host.turnAnswer === undefined ? json({ ok: true }) : json(host.turnAnswer, 409)
    }
    throw new Error(`没准备的请求 ${method} ${url}`)
  }
  return host
}

/** 元素树（没渲染出来的属性里的元素，比如 ui.Menu 的 anchor、ui.Modal 的 footer）里按条件找元素。 */
function findElements(element, predicate, out = []) {
  if (Array.isArray(element)) {
    for (const child of element) findElements(child, predicate, out)
    return out
  }
  if (element === null || typeof element !== 'object' || element.props === undefined) return out
  if (predicate(element)) out.push(element)
  findElements(element.props.children, predicate, out)
  return out
}
const elementText = element => (Array.isArray(element) ? element.map(elementText).join('')
  : typeof element === 'string' || typeof element === 'number' ? String(element)
    : element === null || typeof element !== 'object' || element.props === undefined ? '' : elementText(element.props.children))

/**
 * 挂一个审阅标签。params 是入口给的 navigation.params；status 是会话状态（running）。
 * 返回查找、点击的帮手，以及记下的右侧栏调用、右键菜单注册和发出的消息。
 */
async function openPanel(t, { host = reviewHost(), params, running = false, contentId = PANEL, turns, inputActions, prompt, before, storage, language = 'zh' } = {}) {
  const client = loadClient(CLIENT, { fetch: host.fetch })
  if (storage !== undefined) client.window.sessionStorage = storage
  before?.(client)
  const react = client.react
  const opened = []
  const closed = []
  const menus = new Map()
  const menuOpens = []
  const prompts = []
  const statuses = new Map([[SESSION, { running }]])
  const chat = { snapshot: { timeline: { turns: turns ?? new Map() } }, listeners: new Set() }
  const session = { prompt: prompt ?? (async (content, _mode, _x, requestId) => { prompts.push({ text: content[0].text, requestId }); return { ok: true } }) }
  const events = new Map()
  const ctx = {
    on(name, callback) { events.set(name, callback); return () => events.delete(name) },
    locale: { getSnapshot: () => ({ active: language }) },
    contextMenus: {
      register: (entry) => { menus.set(entry.target, entry); return () => menus.delete(entry.target) },
      open: (target, point) => { menuOpens.push({ target, point }) },
    },
    sessions: { binding: () => ({ session }), using: async (_id, _o, run) => run({ binding: { session } }), refresh: async () => {} },
    uiConversation: { binding: () => ({ target: () => ({ getSnapshot: () => chat.snapshot, subscribe: (fn) => { chat.listeners.add(fn); return () => chat.listeners.delete(fn) } }) }) },
    sidebarRight: { openResource: (address, options) => { opened.push({ address, options }) } },
    uiWorkspace: { openSession() {} },
  }
  const app = { t: (key, values) => (values === undefined ? key : `${key} ${JSON.stringify(values)}`), clock: key => key, ctx }
  let navigation = params === undefined ? undefined : { params, revision: 1 }
  let tabVisible = true
  const tab = () => ({ contentId, visible: tabVisible, navigation, actions: { openResource: (address, options) => { opened.push({ address, options, fromTab: true }) }, close: () => { closed.push(contentId) } } })
  const element = () => react.React.createElement(client.get('ReviewPanelTab'), {
    app, sessionId: SESSION, useTabInfo: () => ({ tab: tab() }), useSessionStatus: select => select(statuses), inputActions,
  })
  react.mount(element())
  t.after(() => react.unmount())
  await react.settle()
  const view = {
    react, host, opened, closed, menus, menuOpens, prompts, client,
    all: predicate => react.all(predicate),
    text: () => react.all(node => node.props?.className === 'dwb-rp').map(textOf).join(''),
    button(label) {
      return react.one(node => (node.type === 'button' || node.type === 'ui.Button') && textOf(node) === label, `「${label}」按钮`)
    },
    buttons: label => react.all(node => (node.type === 'button' || node.type === 'ui.Button') && textOf(node) === label),
    byLabel: label => react.one(node => node.props?.['aria-label'] === label, `「${label}」`),
    async click(node, init) { react.fire(node, 'onClick', init); await react.settle() },
    file: path => react.one(node => node.type === 'section' && node.props['data-path'] === path, `文件 ${path}`),
    within: (node, label) => {
      const found = []
      const walk = (n) => { if (typeof n === 'string') return; if ((n.type === 'button' || n.type === 'ui.Button') && textOf(n) === label) found.push(n); n.children.forEach(walk) }
      walk(node)
      if (found.length !== 1) throw new Error(`应当正好有一个「${label}」，找到 ${found.length} 个`)
      return found[0]
    },
    menu: className => react.one(node => node.type === 'ui.Menu' && String(node.props.className ?? '').includes(className), `菜单 ${className}`),
    dialog: () => react.one(node => node.type === 'ui.Modal', '对话框'),
    footer: label => {
      const found = findElements(react.one(node => node.type === 'ui.Modal', '对话框').props.footer, el => elementText(el) === label)
      if (found.length !== 1) throw new Error(`对话框底部应当有一个「${label}」，找到 ${found.length} 个`)
      return found[0]
    },
    async type(node, value) { react.fire(node, 'onChange', { target: { value } }); await react.settle() },
    notices: () => react.all(node => String(node.props?.className ?? '').includes('dwb-rp-notice')).map(textOf),
    async reconnect() { events.get('connection/reset')?.(); await react.settle() },
    async setRunning(value) { statuses.set(SESSION, { running: value }); react.update(element()); await react.settle() },
    async setVisible(value) { tabVisible = value; react.update(element()); await react.settle() },
    async pushChat(snapshot) { chat.snapshot = snapshot; for (const fn of chat.listeners) fn(); await react.settle() },
    async navigate(next) { navigation = { params: next, revision: (navigation?.revision ?? 0) + 1 }; react.update(element()); await react.settle() },
  }
  return view
}

test('未暂存：工具栏写范围、文件数和行数，分支栏写分支、领先几个和推送，文件头有暂存，每一处有暂存这一处和回退这一处', async (t) => {
  const view = await openPanel(t)
  const scope = view.menu('dwb-rp-scope-menu')
  assert.match(elementText(scope.props.anchor), /rp\.scope\.unstaged/)
  assert.match(view.text(), /rp\.files \{"n":2\}/)
  assert.match(view.text(), /\+4/)
  assert.match(view.text(), /−1/)
  assert.match(view.text(), /feat\/login-redirect/)
  assert.equal(view.byLabel('rp.ahead {"n":2}').children.join(''), '↑2')
  view.button('rp.push')
  view.button('rp.stageAll')
  view.button('rp.revertAll')
  view.within(view.file('src/auth/redirect.ts'), 'rp.stage')
  view.within(view.file('src/auth/redirect.ts'), 'rp.stageHunk')
  view.within(view.file('src/auth/redirect.ts'), 'rp.revertHunk')
  assert.match(textOf(view.file('docs/login.md')), /rp\.untracked/)
  // 读差异只带第 8 节的三个参数。
  assert.deepEqual(view.host.gets.find(q => q.scope === 'unstaged'), { sessionId: SESSION, repo: REPO, scope: 'unstaged' })
})
test('内容过滤器文件仍可预览和整文件操作，工具栏和右键菜单都不提供逐块写入', async t => {
  const host = reviewHost()
  const filtered = { ...redirectTs(), contentFilter: true }
  host.diffs.unstaged = diffOf('unstaged', [filtered, loginMd()])
  host.diffs.staged = diffOf('staged', [filtered])
  const view = await openPanel(t, { host })
  const item = view.file(filtered.path)
  assert.match(textOf(item), /rememberTarget/)
  assert.match(textOf(item), /rp\.err\.wholeFileOnly.*rememberTarget/)
  assert.doesNotMatch(textOf(view.file('docs/login.md')), /rp\.err\.wholeFileOnly/)
  assert.doesNotMatch(textOf(item), /rp\.(stageHunk|revertHunk)/)
  view.within(item, 'rp.stage')
  view.within(view.file('docs/login.md'), 'rp.stageHunk')
  const block = view.react.one(node => node.props?.['data-hunk'] === 'h0' && item.contains(node))
  view.react.fire(block, 'onContextMenu', { clientX: 10, clientY: 20 })
  await view.react.settle()
  const items = view.menus.get('file').resolve(view.menuOpens.at(-1).target.value)
  assert.deepEqual(items.map(entry => entry.label), ['rp.addComment', 'rp.copyHunk'])
  await view.navigate({ scope: 'staged' })
  view.within(view.file(filtered.path), 'rp.unstage')
  assert.match(textOf(view.file(filtered.path)), /rp\.err\.wholeFileOnly/)
  assert.equal(view.buttons('rp.unstageHunk').length, 0)
})
test('暂存这一处：POST 带令牌头和 JSON、范围、版本号、路径和这一处的编号，之后重读状态和差异', async (t) => {
  const view = await openPanel(t)
  const before = view.host.gets.length
  await view.click(view.within(view.file('src/auth/redirect.ts'), 'rp.stageHunk'))
  assert.deepEqual(view.host.posts.at(-1), { action: 'stage', sessionId: SESSION, repo: REPO, scope: 'unstaged', version: 'v1', path: 'src/auth/redirect.ts', hunk: 'h0', token: 'tok-1', type: 'application/json' })
  assert.ok(view.host.gets.slice(before).some(q => Object.keys(q).length === 1), '重读了状态')
  assert.ok(view.host.gets.slice(before).some(q => q.scope === 'unstaged'), '重读了差异')
})
test('令牌过期（403）：重新取令牌后重试一次', async (t) => {
  const view = await openPanel(t)
  view.host.token = 'tok-2'
  await view.click(view.within(view.file('src/auth/redirect.ts'), 'rp.stage'))
  assert.deepEqual(view.host.posts.map(p => [p.action, p.token, p.path]), [['stage', 'tok-1', 'src/auth/redirect.ts'], ['stage', 'tok-2', 'src/auth/redirect.ts']])
  assert.deepEqual(view.notices(), [])
})
test('回退这一处：直接做，出「已回退…这一处」和撤销；撤销带 undoId', async (t) => {
  const view = await openPanel(t)
  await view.click(view.within(view.file('src/auth/redirect.ts'), 'rp.revertHunk'))
  assert.deepEqual(view.host.posts.at(-1).action, 'revert')
  assert.equal(view.host.posts.at(-1).hunk, 'h0')
  assert.match(view.text(), /rp\.reverted\.hunk \{"path":"src\/auth\/redirect\.ts","range":"rp\.lines \{\\"start\\":12,\\"end\\":15\}"\}/)
  await view.click(view.button('rp.undo'))
  assert.deepEqual(view.host.posts.at(-1), { action: 'undo', sessionId: SESSION, repo: REPO, undoId: '00000000-0000-4000-8000-000000000001', token: 'tok-1', type: 'application/json' })
  assert.equal(view.buttons('rp.undo').length, 0)
})
test('撤销时文件又改过：说明不能撤销', async (t) => {
  const view = await openPanel(t)
  await view.click(view.within(view.file('src/auth/redirect.ts'), 'rp.revertHunk'))
  view.host.reply.undo = { ok: false, code: 'stale' }
  await view.click(view.button('rp.undo'))
  assert.deepEqual(view.notices(), ['rp.err.undoStale'])
})
test('会话进行中：回退不能点、出横幅（原文照旧），暂存照常', async (t) => {
  const view = await openPanel(t, { running: true })
  assert.equal(view.within(view.file('src/auth/redirect.ts'), 'rp.revertHunk').props.disabled, true)
  assert.equal(view.button('rp.revertAll').props.disabled, true)
  assert.notEqual(view.within(view.file('src/auth/redirect.ts'), 'rp.stageHunk').props.disabled, true)
  assert.match(view.text(), /review\.running/)
  // 会话停下：重读一次，回退能点了。
  const before = view.host.gets.length
  await view.setRunning(false)
  assert.ok(view.host.gets.length > before, '一轮结束时刷新')
  assert.notEqual(view.within(view.file('src/auth/redirect.ts'), 'rp.revertHunk').props.disabled, true)
})
test('版本过时：宿主回 stale 时说明已重新读取，并重读差异', async (t) => {
  const view = await openPanel(t)
  view.host.reply.stage = { ok: false, code: 'stale' }
  const before = view.host.gets.filter(q => q.scope === 'unstaged').length
  await view.click(view.within(view.file('src/auth/redirect.ts'), 'rp.stage'))
  assert.deepEqual(view.notices(), ['rp.err.stale'])
  assert.ok(view.host.gets.filter(q => q.scope === 'unstaged').length > before)
})
test('全部回退：先确认，按钮写清几个文件，未跟踪的文件说明移到废纸篓；取消不发请求', async (t) => {
  const view = await openPanel(t)
  await view.click(view.button('rp.revertAll'))
  const dialog = view.dialog()
  assert.equal(dialog.props.title, 'rp.revertAll.title')
  assert.match(textOf(dialog), /rp\.revertAll\.body \{"n":2\}/)
  assert.match(textOf(dialog), /rp\.revertAll\.untracked \{"paths":"docs\/login\.md"\}/)
  view.footer('rp.cancel').props.onClick()
  await view.react.settle()
  assert.equal(view.host.posts.length, 0)
  await view.click(view.button('rp.revertAll'))
  view.footer('rp.revertAll.confirm {"n":2}').props.onClick()
  await view.react.settle()
  const post = view.host.posts.at(-1)
  assert.equal(post.action, 'revert')
  assert.equal(post.path, undefined)
  assert.match(view.text(), /rp\.reverted\.all \{"n":2\}/)
})
test('有冲突：横幅写几个文件有冲突，冲突文件头只有更多操作，整个范围不能暂存', async (t) => {
  const host = reviewHost()
  host.repos = [repoStatus({ conflicts: 1 })]
  host.diffs.unstaged = diffOf('unstaged', [redirectTs(), { path: 'src/routes.ts', status: 'conflict', binary: false, tooLarge: false, added: 0, deleted: 0, hunks: [] }])
  const view = await openPanel(t, { host })
  assert.match(view.text(), /rp\.conflicts \{"n":1\}/)
  const conflicted = view.file('src/routes.ts')
  assert.match(textOf(conflicted), /rp\.conflict/)
  assert.equal(view.all(node => (node.type === 'ui.Button') && textOf(node) === 'rp.stage' && conflicted.contains(node)).length, 0)
  assert.equal(view.button('rp.stageAll').props.disabled, true)
})
test('有冲突时不能取消暂存整个范围，可以取消暂存其他文件', async (t) => {
  const host = reviewHost()
  host.repos = [repoStatus({ conflicts: 1 })]
  const view = await openPanel(t, { host, params: { scope: 'staged' } })
  assert.equal(view.button('rp.unstageAll').props.disabled, true)
  assert.equal(view.within(view.file('src/auth/redirect.ts'), 'rp.unstage').props.disabled, false)
})
test('宿主报告会话进行中时回退不可用，仍可暂存', async (t) => {
  const host = reviewHost()
  host.running = true
  const view = await openPanel(t, { host })
  assert.match(view.text(), /review\.running/)
  assert.equal(view.button('rp.revertAll').props.disabled, true)
  assert.equal(view.button('rp.stageAll').props.disabled, false)
  host.running = false
  await view.click(view.byLabel('rp.refresh'))
  assert.equal(view.button('rp.revertAll').props.disabled, false)
})
test('切换范围后忽略较早的迟到刷新', async (t) => {
  const host = reviewHost()
  const fetch = host.fetch
  const status = Promise.withResolvers()
  let holdNext = false
  host.fetch = (url, init) => {
    const u = new URL(url, 'http://dsh.test/')
    if (holdNext && u.pathname.endsWith('git-review') && u.searchParams.size === 1) {
      holdNext = false
      return status.promise.then(() => fetch(url, init))
    }
    return fetch(url, init)
  }
  const view = await openPanel(t, { host })
  holdNext = true
  await view.click(view.byLabel('rp.refresh'))
  await view.navigate({ scope: 'staged' })
  assert.doesNotMatch(view.text(), /login\.md/)
  status.resolve()
  await view.react.settle()
  assert.doesNotMatch(view.text(), /login\.md/)
  await view.click(view.within(view.file('src/auth/redirect.ts'), 'rp.unstage'))
  assert.equal(host.posts.at(-1).version, host.diffs.staged.version)
})
test('写操作结束后刷新时使用此时查看的范围', async (t) => {
  const host = reviewHost()
  const stage = Promise.withResolvers()
  host.reply.stage = () => stage.promise
  const view = await openPanel(t, { host })
  await view.click(view.button('rp.stageAll'))
  await view.navigate({ scope: 'staged' })
  host.diffs.staged = diffOf('staged', [redirectTs()], 'v2')
  stage.resolve({ ok: true })
  await view.react.settle()
  assert.doesNotMatch(view.text(), /login\.md/)
  await view.click(view.within(view.file('src/auth/redirect.ts'), 'rp.unstage'))
  assert.equal(host.posts.at(-1).version, 'v2')
})
test('切换仓库时先撤下旧仓库的文件，等待新仓库的差异', async (t) => {
  const host = reviewHost()
  const second = 'fedcba9876543210'
  const diff = Promise.withResolvers()
  const initial = host.diffs.unstaged
  host.repos.push(repoStatus({ id: second, name: 'second', root: '/work/second' }))
  host.diffs.unstaged = query => query.repo === second ? diff.promise : initial
  const view = await openPanel(t, { host })
  view.menu('dwb-rp-repo-menu').props.onSelect(second)
  await view.react.settle()
  const hadOldFile = /login\.md/.test(view.text())
  diff.resolve(diffOf('unstaged', [{ ...loginMd(), path: 'second.md' }], 'v2'))
  await view.react.settle()
  assert.equal(hadOldFile, false)
  assert.match(view.text(), /second\.md/)
})
for (const action of ['default', 'same', 'switch', 'missing']) {
  test('默认仓库暂时不可读时保留选择，只有主动切换才操作另一仓库 ' + action, async t => {
    const host = reviewHost(), first = host.repos[0]
    const second = repoStatus({ id: 'fedcba9876543210', root: '/work/docs', name: 'docs' })
    host.repos.push(second)
    host.diffs.unstaged = ({ repo }) => diffOf('unstaged', [{ ...redirectTs(), path: 'README.md' }], repo)
    const view = await openPanel(t, { host })
    const menu = () => view.menu('dwb-rp-repo-menu').props
    assert.equal(menu().selectedId, first.id)
    if (action === 'same') menu().onSelect(first.id)
    await view.setRunning(true)
    host.repos = action === 'missing' ? [second] : [second, { ...first, kind: 'unavailable', error: 'git-failed' }]
    await view.setRunning(false)
    assert.equal(menu().selectedId, first.id)
    assert.ok(menu().items.find(item => item.id === first.id).disabled)
    assert.match(view.text(), action === 'missing' ? /rp\.repo\.unverified/ : /rp\.repo\.failed/)
    assert.equal(view.buttons('rp.stage').length, 0)
    assert.equal(view.buttons('rp.stageAll').length, 0)
    assert.deepEqual(host.gets.filter(q => q.scope).map(q => q.repo), [first.id])
    if (action === 'switch') {
      menu().onSelect(second.id)
      await view.react.settle()
    }
    host.repos = [first, second]
    if (action === 'switch') await view.reconnect()
    else await view.click(view.button('rp.retry'))
    const expected = action === 'switch' ? second.id : first.id
    assert.equal(menu().selectedId, expected)
    await view.click(view.within(view.file('README.md'), 'rp.stage'))
    assert.deepEqual(host.posts.map(item => [item.repo, item.version]), [[expected, expected]])
  })
}

test('单仓库读取失败后可重试并恢复暂存', async t => {
  const host = reviewHost(), original = host.fetch
  let failed = false
  host.fetch = (...args) => failed ? json({ ok: false, code: 'git-failed' }, 500) : original(...args)
  const view = await openPanel(t, { host })
  failed = true
  await view.click(view.byLabel('rp.refresh'))
  assert.match(view.text(), /rp\.err\.gitFailed/)
  assert.equal(view.buttons('rp.stage').length, 0)
  failed = false
  await view.click(view.button('rp.retry'))
  await view.click(view.within(view.file('src/auth/redirect.ts'), 'rp.stage'))
  assert.equal(host.posts.at(-1).repo, REPO)
})

test('已选仓库无法核验时，菜单保留目录名，不自动把操作转到其他仓库', async t => {
  const host = reviewHost()
  const second = 'fedcba9876543210'
  const tools = { id: second, name: 'tools', root: '/work/tools' }
  host.repos.push(repoStatus(tools))
  const view = await openPanel(t, { host })
  const menu = () => view.menu('dwb-rp-repo-menu').props
  menu().onSelect(second)
  await view.react.settle()
  for (const [error, reason] of [['bad-path', 'rp.repo.unverified'], ['too-large', 'rp.repo.tooLarge'], ['git-failed', 'rp.repo.failed']]) {
    host.repos[1] = { ...tools, kind: 'unavailable', error }
    await view.click(view.byLabel('rp.refresh'))
    assert.equal(menu().selectedId, second)
    assert.equal(menu().items[1].disabled, true)
    assert.equal(elementText(menu().items[1].label), 'tools' + reason)
    assert.match(view.text(), /rp\.repo\.unavailable/)
    assert.ok(view.text().includes(reason))
    assert.doesNotMatch(view.text(), /rp\.notGit/)
    const scopes = view.menu('dwb-rp-scope-menu').props.items
    assert.ok(scopes.slice(0, 4).every(item => item.disabled && elementText(item.label).includes('rp.menu.readFailed')))
    assert.equal(view.buttons('rp.stageAll').length, 0)
  }
  menu().onSelect(REPO)
  await view.react.settle()
  await view.click(view.within(view.file('src/auth/redirect.ts'), 'rp.stage'))
  assert.equal(host.posts.at(-1).repo, REPO)
})
test('手动刷新重读基准分支，选仓库时清除上一仓库的对比范围', async (t) => {
  const host = reviewHost()
  const second = 'fedcba9876543210'
  host.repos.push(repoStatus({ id: second, name: 'second', root: '/work/second' }))
  const view = await openPanel(t, { host, params: { scope: 'branch' } })
  host.branches.defaultBase = 'trunk'
  await view.click(view.byLabel('rp.refresh'))
  const refreshedBase = host.gets.filter(q => q.scope === 'branch').at(-1).base

  await view.navigate({ scope: 'branch', base: 'trunk' })
  host.branches.defaultBase = 'develop'
  view.menu('dwb-rp-repo-menu').props.onSelect(second)
  await view.react.settle()
  assert.equal(refreshedBase, 'trunk')
  assert.deepEqual(host.gets.filter(q => q.scope === 'branch').at(-1), {
    sessionId: SESSION, repo: second, scope: 'branch', base: 'develop',
  })
})
test('已暂存：文件头取消暂存，一处取消暂存这一处，分支栏全部取消暂存和提交', async (t) => {
  const view = await openPanel(t, { params: { scope: 'staged' } })
  view.within(view.file('src/auth/redirect.ts'), 'rp.unstage')
  await view.click(view.within(view.file('src/auth/redirect.ts'), 'rp.unstageHunk'))
  assert.deepEqual([view.host.posts.at(-1).action, view.host.posts.at(-1).scope, view.host.posts.at(-1).hunk], ['unstage', 'staged', 'h0'])
  view.button('rp.unstageAll')
  view.button('rp.commit')
})
test('没有推送目标时仅能提交', async (t) => {
  const host = reviewHost()
  host.repos = [repoStatus({ upstream: null, remoteBranchMissing: true, ahead: 0, pushTarget: null })]
  const view = await openPanel(t, { host, params: { scope: 'staged' } })
  assert.equal(view.buttons('rp.push').length, 0)
  await view.click(view.button('rp.commit'))
  assert.equal(view.all(node => node.type === 'ui.Checkbox' && node.props.label === 'rp.commit.push').length, 0)
  await view.type(view.react.one(node => node.type === 'textarea', '提交信息框'), '本地提交')
  view.footer('rp.commit.submit').props.onClick()
  await view.react.settle()
  assert.equal(host.posts.at(-1).push, false)
})
test('提交：信息必填；勾「提交后推送」按钮变「提交并推送」；没有上游时先写明目标；成功后关框并报提交号', async (t) => {
  const host = reviewHost()
  host.repos = [repoStatus({ upstream: null, remoteBranchMissing: true, ahead: 0,
    pushTarget: { remote: 'publish', branch: 'feat/login-redirect', setUpstream: true } })]
  host.reply.commit = { ok: true, sha: 'f00ba12'.padEnd(40, '0'), pushed: true }
  const view = await openPanel(t, { host, params: { scope: 'staged' } })
  assert.match(view.text(), /rp\.noRemoteBranch/)
  await view.click(view.button('rp.commit'))
  assert.equal(view.dialog().props.title, 'rp.commit.title {"n":1}')
  assert.equal(view.footer('rp.commit.submit').props.disabled, true)
  await view.type(view.react.one(node => node.type === 'textarea', '提交信息框'), '登录后跳转回原来的页面')
  const push = view.react.one(node => node.type === 'ui.Checkbox', '提交后推送')
  assert.equal(push.props.label, 'rp.commit.push')
  push.props.onChange(true)
  await view.react.settle()
  assert.match(textOf(view.dialog()), /rp\.commit\.setUpstream \{"target":"publish\/feat\/login-redirect"\}/)
  view.footer('rp.commit.submitPush').props.onClick()
  await view.react.settle()
  assert.deepEqual(view.host.posts.at(-1), { action: 'commit', sessionId: SESSION, repo: REPO, message: '登录后跳转回原来的页面', push: true, expected: { version: 'v1', head: 'a1b2c3d', branch: 'feat/login-redirect', pushTarget: host.repos[0].pushTarget }, token: 'tok-1', type: 'application/json' })
  assert.equal(view.all(node => node.type === 'ui.Modal').length, 0)
  assert.deepEqual(view.notices(), ['rp.commit.donePushed {"sha":"f00ba12"}'])
})
test('提交：上游和本地分支不同名时写明实际上游', async (t) => {
  const host = reviewHost()
  host.repos = [repoStatus({ upstream: 'publish/release/login',
    pushTarget: { remote: 'publish', branch: 'release/login', setUpstream: false } })]
  const view = await openPanel(t, { host, params: { scope: 'staged' } })
  await view.click(view.button('rp.commit'))
  view.react.one(node => node.type === 'ui.Checkbox', '提交后推送').props.onChange(true)
  await view.react.settle()
  assert.match(textOf(view.dialog()), /rp\.commit\.pushTarget \{"target":"publish\/release\/login"\}/)
})
test('推送成功后不把宿主返回的本地分支写成远程分支', async (t) => {
  const host = reviewHost()
  host.repos = [repoStatus({ upstream: 'publish/release/login',
    pushTarget: { remote: 'publish', branch: 'release/login', setUpstream: false } })]
  host.reply.push = { ok: true, remote: 'publish', branch: 'feat/login-redirect', createdUpstream: false }
  const view = await openPanel(t, { host })
  await view.click(view.button('rp.push'))
  assert.deepEqual(host.posts.at(-1).expected, { branch: host.repos[0].branch, sha: host.repos[0].headOid, pushTarget: host.repos[0].pushTarget })
  assert.deepEqual(view.notices(), ['rp.pushed {"remote":"publish"}'])
})
test('提交被钩子拒绝：显示钩子输出的最后几行，框不关，提交信息留着', async (t) => {
  const host = reviewHost()
  host.reply.commit = { ok: false, code: 'hook-failed', detail: 'trailing whitespace\nsrc/a.ts:3' }
  const view = await openPanel(t, { host, params: { scope: 'staged' } })
  await view.click(view.button('rp.commit'))
  await view.type(view.react.one(node => node.type === 'textarea', '提交信息框'), '修正')
  view.footer('rp.commit.submit').props.onClick()
  await view.react.settle()
  assert.match(textOf(view.dialog()), /rp\.err\.hookFailed/)
  assert.match(textOf(view.dialog()), /trailing whitespace\nsrc\/a\.ts:3/)
  assert.equal(view.react.one(node => node.type === 'textarea', '提交信息框').props.value, '修正')
})
test('提交进行中按 Esc 不关框，钩子拒绝后仍可编辑原信息', async (t) => {
  const host = reviewHost()
  const result = Promise.withResolvers()
  host.reply.commit = () => result.promise
  const view = await openPanel(t, { host, params: { scope: 'staged' } })
  await view.click(view.button('rp.commit'))
  await view.type(view.react.one(node => node.type === 'textarea', '提交信息框'), '暂存改动')
  view.footer('rp.commit.submit').props.onClick()
  await view.react.settle()
  view.dialog().props.onClose()
  result.resolve({ ok: false, code: 'hook-failed', detail: 'fixture rejected' })
  await view.react.settle()
  assert.match(textOf(view.dialog()), /fixture rejected/)
  assert.equal(view.react.one(node => node.type === 'textarea', '提交信息框').props.value, '暂存改动')
})
test('提交成功、推送被拒：报已提交和推送没完成的原因，不强推', async (t) => {
  const host = reviewHost()
  host.reply.commit = { ok: true, sha: 'abcdef1'.padEnd(40, '1'), pushed: false, pushError: 'push-rejected' }
  const view = await openPanel(t, { host, params: { scope: 'staged' } })
  await view.click(view.button('rp.commit'))
  await view.type(view.react.one(node => node.type === 'textarea', '提交信息框'), '修正')
  view.react.one(node => node.type === 'ui.Checkbox', '提交后推送').props.onChange(true)
  await view.react.settle()
  view.footer('rp.commit.submitPush').props.onClick()
  await view.react.settle()
  assert.deepEqual(view.notices(), ['rp.commit.pushFailedAfter {"sha":"abcdef1","reason":"rp.err.pushRejected"}'])
})
test('生成提交信息：单独发请求，生成中能停，完成后填进提交框；失败时说明原因，已有内容不动', async (t) => {
  const host = reviewHost()
  host.reply['generate-message'] = { ok: true, requestId: 'req-1' }
  host.generation.push({ ok: true, status: 'running' }, { ok: true, status: 'done', message: '登录后跳转回原来的页面\n\n- 只接受同源地址' })
  const view = await openPanel(t, { host, params: { scope: 'staged' } })
  await view.click(view.button('rp.commit'))
  await view.click(view.button('rp.commit.generate'))
  assert.equal(view.host.posts.at(-1).action, 'generate-message')
  view.button('rp.commit.stopGenerate')
  // 轮询到 done。
  for (let round = 0; round < 10 && view.react.one(node => node.type === 'textarea', '提交信息框').props.value === ''; round++) {
    await new Promise(resolve => setTimeout(resolve, 60))
    await view.react.settle()
  }
  assert.equal(view.react.one(node => node.type === 'textarea', '提交信息框').props.value, '登录后跳转回原来的页面\n\n- 只接受同源地址')
  assert.ok(view.host.gets.some(q => q.requestId === 'req-1'))
  // 第二次：失败，已有内容不动。
  host.reply['generate-message'] = { ok: false, code: 'no-reviewable-files' }
  await view.click(view.button('rp.commit.generate'))
  assert.match(textOf(view.dialog()), /rp\.commit\.generateFailed \{"reason":"rp\.err\.noReviewableFiles"\}/)
  assert.equal(view.react.one(node => node.type === 'textarea', '提交信息框').props.value, '登录后跳转回原来的页面\n\n- 只接受同源地址')
})
test('生成中点停止：发 cancel-generate，提交框保持原样', async (t) => {
  const host = reviewHost()
  host.reply['generate-message'] = { ok: true, requestId: 'req-2' }
  const view = await openPanel(t, { host, params: { scope: 'staged' } })
  await view.click(view.button('rp.commit'))
  await view.type(view.react.one(node => node.type === 'textarea', '提交信息框'), '手写的')
  await view.click(view.button('rp.commit.generate'))
  await view.click(view.button('rp.commit.stopGenerate'))
  assert.deepEqual([view.host.posts.at(-1).action, view.host.posts.at(-1).requestId], ['cancel-generate', 'req-2'])
  assert.equal(view.react.one(node => node.type === 'textarea', '提交信息框').props.value, '手写的')
  view.button('rp.commit.generate')
})
test('生成请求尚在启动时可以停止，收到作业编号后立即取消', async (t) => {
  const host = reviewHost()
  const starting = Promise.withResolvers()
  host.reply['generate-message'] = () => starting.promise
  host.generation.push({ ok: true, status: 'done', message: '不要覆盖草稿' })
  const view = await openPanel(t, { host, params: { scope: 'staged' } })
  await view.click(view.button('rp.commit'))
  await view.type(view.react.one(node => node.type === 'textarea', '提交信息框'), '手写的')
  await view.click(view.button('rp.commit.generate'))
  const [stop] = view.buttons('rp.commit.stopGenerate')
  if (stop) await view.click(stop)
  starting.resolve({ ok: true, requestId: 'req-starting' })
  await view.react.settle()
  assert.ok(stop, '启动中显示停止按钮')
  assert.deepEqual(host.posts.map(({ action, requestId }) => [action, requestId]), [
    ['generate-message', undefined], ['cancel-generate', 'req-starting'],
  ])
  assert.equal(view.react.one(node => node.type === 'textarea', '提交信息框').props.value, '手写的')
})
test('生成开始响应在关闭提交框之后返回时，仍取消宿主作业', async (t) => {
  const host = reviewHost()
  const starting = Promise.withResolvers()
  host.reply['generate-message'] = () => starting.promise
  host.generation.push({ ok: true, status: 'done', message: '不要覆盖草稿' })
  const view = await openPanel(t, { host, params: { scope: 'staged' } })
  await view.click(view.button('rp.commit'))
  await view.click(view.button('rp.commit.generate'))
  view.dialog().props.onClose()
  await view.react.settle()
  starting.resolve({ ok: true, requestId: 'req-closed' })
  await view.react.settle()
  assert.deepEqual(host.posts.map(({ action, requestId }) => [action, requestId]), [
    ['generate-message', undefined], ['cancel-generate', 'req-closed'],
  ])
  assert.equal(host.gets.some(q => q.requestId === 'req-closed'), false)
})
test('取消生成失败时保留提交信息并报告失败', async (t) => {
  const host = reviewHost()
  host.reply['generate-message'] = { ok: true, requestId: 'req-cancel-failure' }
  host.reply['cancel-generate'] = { ok: false, code: 'network' }
  const view = await openPanel(t, { host, params: { scope: 'staged' } })
  await view.click(view.button('rp.commit'))
  await view.type(view.react.one(node => node.type === 'textarea', '提交信息框'), '手写的')
  await view.click(view.button('rp.commit.generate'))
  await view.click(view.button('rp.commit.stopGenerate'))
  assert.match(textOf(view.dialog()), /rp\.commit\.stopFailed \{"reason":"rp\.err\.network"\}/)
  assert.equal(view.react.one(node => node.type === 'textarea', '提交信息框').props.value, '手写的')
})
test('游离的 HEAD：写明短提交号，“在此创建分支…”校验名字；创建分支以后才能提交', async (t) => {
  const host = reviewHost()
  host.repos = [repoStatus({ branch: null, detached: true, upstream: null, remoteBranchMissing: false, ahead: 0 })]
  host.reply['create-branch'] = body => (body.name === 'bad..name' ? { ok: false, code: 'invalid-branch-name' } : { ok: true, branch: body.name })
  const view = await openPanel(t, { host, params: { scope: 'staged' } })
  assert.match(view.text(), /rp\.detached \{"head":"a1b2c3d"\}/)
  assert.match(view.text(), /rp\.detachedNote/)
  assert.equal(view.button('rp.commit').props.disabled, true)
  await view.click(view.button('rp.createBranch'))
  const input = () => view.react.one(node => node.type === 'input' && node.props.className === 'dwb-rp-branch-input', '分支名')
  await view.type(input(), 'bad..name')
  view.footer('rp.branch.create').props.onClick()
  await view.react.settle()
  assert.match(textOf(view.dialog()), /rp\.err\.invalidBranch/)
  await view.type(input(), 'feat/login')
  view.footer('rp.branch.create').props.onClick()
  await view.react.settle()
  assert.deepEqual([view.host.posts.at(-1).action, view.host.posts.at(-1).name], ['create-branch', 'feat/login'])
  assert.deepEqual(view.host.posts.at(-1).expected, { headOid: host.repos[0].headOid, detached: true, branch: null })
  assert.deepEqual(view.notices(), ['rp.branch.created {"branch":"feat/login"}'])
})
test('不是 Git 仓库：写明，范围菜单里 Git 范围不能选，轮次能选', async (t) => {
  const host = reviewHost()
  host.repos = [repoStatus({ kind: 'not-git', branch: null, head: null, upstream: null, ahead: 0, counts: { unstaged: 0, staged: 0, uncommitted: 0 } })]
  const turns = new Map([['5', { turn: 5, data: new Map([['deliverables', { changes: { seq: 50 } }]]) }]])
  const view = await openPanel(t, { host, turns })
  assert.match(view.text(), /rp\.notGit/)
  const items = view.menu('dwb-rp-scope-menu').props.items
  assert.deepEqual(items.filter(item => item.type !== 'separator' && item.type !== 'label').map(item => [item.id, item.disabled === true]), [
    ['unstaged', true], ['staged', true], ['uncommitted', true], ['branch', true], ['turn:50', false],
  ])
  assert.equal(view.host.gets.filter(q => q.scope !== undefined).length, 0, '不是 Git 仓库不读 Git 差异')
  view.menu('dwb-rp-scope-menu').props.onSelect('turn:50')
  await view.react.settle()
  assert.ok(view.host.gets.some(q => q.summary === '50'))
})
test('分支：读默认基准，勾「包含未提交的修改」，选一个提交；不在同一条提交链上时照官方原话', async (t) => {
  const view = await openPanel(t, { params: { scope: 'branch' } })
  assert.deepEqual(view.host.gets.filter(q => q.scope === 'branch').at(-1), { sessionId: SESSION, repo: REPO, scope: 'branch', base: 'main' })
  assert.match(view.text(), /rp\.branchInfo \{"base":"main"\}/)
  view.react.one(node => node.type === 'ui.Checkbox' && node.props.label === 'rp.includeUncommitted', '包含未提交的修改').props.onChange(true)
  await view.react.settle()
  assert.equal(view.host.gets.filter(q => q.scope === 'branch').at(-1).includeUncommitted, '1')
  const commits = view.menu('dwb-rp-commits-menu')
  findElements(commits.props.children, el => el.props?.['data-commit'] === view.host.commits.commits[1].sha)[0].props.onSelect({ shiftKey: false })
  await view.react.settle()
  const last = view.host.gets.filter(q => q.scope === 'branch').at(-1)
  assert.deepEqual([last.from, last.to], [view.host.commits.commits[1].sha, view.host.commits.commits[1].sha])
  view.host.diffs.branch = { ok: false, code: 'conflict', detail: '这些提交不在同一条提交链上' }
  const menu = view.menu('dwb-rp-commits-menu')
  findElements(menu.props.children, el => el.props?.['data-commit'] === view.host.commits.commits[0].sha)[0].props.onSelect({ shiftKey: true })
  await view.react.settle()
  assert.match(view.text(), /rp\.err\.notLinear/)
})
test('分支：已审阅按文件勾，工具栏写进度；创建变更请求发官方那句消息', async (t) => {
  const view = await openPanel(t, { params: { scope: 'branch' } })
  const box = view.react.one(node => node.type === 'ui.Checkbox' && node.props['aria-label'] === 'rp.reviewedAria {"name":"src/auth/redirect.ts"}', '已审阅')
  box.props.onChange(true)
  await view.react.settle()
  assert.match(view.text(), /rp\.reviewedProgress \{"viewed":1,"total":1\}/)
  await view.click(view.button('rp.createChangeRequest'))
  assert.deepEqual(view.prompts.map(p => p.text), ['rp.changeRequestPrompt'])
})
test('轮次：读 DSH 的改动摘要和差异，回退这一处走改动审阅的路由；会话进行中不能回退', async (t) => {
  const view = await openPanel(t, { params: { scope: 'turn', seq: 50, turn: 5 } })
  assert.match(elementText(view.menu('dwb-rp-scope-menu').props.anchor), /rp\.scope\.turn \{"turn":5\}/)
  await view.within(view.file('src/editor/save.ts'), 'rp.revertHunk').props.onClick()
  await view.react.settle()
  const { hunkDigest, ...posted } = view.host.posts.at(-1)
  assert.match(hunkDigest, /^[a-f0-9]{16}$/)
  assert.deepEqual(posted, { turnAction: 'revert', sessionId: SESSION, seq: 50, fileIndex: 0, hunkIndex: 0 })
  await view.setRunning(true)
  assert.equal(view.within(view.file('src/editor/save.ts'), 'rp.revertFile').props.disabled, true)
})
test('轮次：回退被拒时按宿主回的错误码和参数取字；已回退条带按行区间取字，没记行区间的记录显示存下的说法', async (t) => {
  const host = reviewHost()
  host.turnAnswer = { ok: false, reason: 'conflict', code: 'conflict-changed-file', params: { file: 'save.ts' } }
  const view = await openPanel(t, { host, params: { scope: 'turn', seq: 50, turn: 5 } })
  await view.within(view.file('src/editor/save.ts'), 'rp.revertHunk').props.onClick()
  await view.react.settle()
  assert.match(textOf(view.file('src/editor/save.ts')), /rp\.turn\.conflict-changed-file \{"file":"save\.ts"\}/)

  for (const [record, shown] of [
    [{ range: { start: 3, end: 7 }, description: '存下的说法' }, /review\.revertedStrip \{"what":"rp\.what\.lines /],
    [{ range: null, description: '存下的说法' }, /review\.revertedStrip \{"what":"rp\.what\.file"\}/],
    [{ description: '存下的说法' }, /review\.revertedStrip \{"what":"存下的说法"\}/],
  ]) {
    const next = reviewHost()
    next.turnReverts = [{ fileIndex: 0, hunkIndex: null, display: 'src/editor/save.ts', ...record }]
    const again = await openPanel(t, { host: next, params: { scope: 'turn', seq: 50, turn: 5 } })
    assert.match(textOf(again.file('src/editor/save.ts')), shown)
  }
})
test('界面是英文时，发进对话的评论消息用英文写', async (t) => {
  const view = await openPanel(t, { language: 'en' })
  await openLineComment(view, 14)
  await view.type(view.react.one(node => node.type === 'textarea', '评论框'), 'check it')
  await view.click(view.button('review.commentAdd'))
  await view.click(view.button('review.send'))
  assert.doesNotMatch(view.prompts[0].text, /\p{Script=Han}/u)
  assert.match(view.prompts[0].text, /unstaged changes[^]*line 14[^]*check it/)
})
test('TC-003 轮次：发送等回答期间改了一条、新写了一条，发送成功后这两条都留着', async (t) => {
  const sent = []
  let answer
  const roundKey = `${SESSION}/51`
  const view = await openPanel(t, {
    params: { scope: 'turn', seq: 51, turn: 6 },
    prompt: (content) => { sent.push(content[0].text); return new Promise(resolve => { answer = resolve }) },
    before: (client) => {
      const add = client.get('addRoundComment')
      add(roundKey, { fileIndex: 0, display: 'src/editor/save.ts', line: 41, snippet: 'const token', text: '第一条' })
      add(roundKey, { fileIndex: 0, display: 'src/editor/save.ts', line: 42, snippet: 'await', text: '第二条' })
    },
  })
  const notes = () => view.react.all(node => node.props?.className === 'dwb-rp-cnote-text').map(textOf)
  assert.deepEqual(notes(), ['第一条', '第二条'])
  await view.click(view.button('review.send'))
  assert.equal(sent.length, 1)
  await view.click(view.react.all(node => node.type === 'button' && textOf(node) === 'review.commentEdit')[0])
  await view.type(view.react.one(node => node.type === 'textarea', '评论框'), '第一条改过')
  await view.click(view.button('review.commentSave'))
  await view.click(view.react.one(node => node.props?.className === 'dwb-rp-pick' && textOf(node) === '40', '第 40 行'))
  await view.click(view.react.one(node => node.props?.className === 'dwb-rp-plus', '「+」'))
  await view.type(view.react.one(node => node.type === 'textarea', '评论框'), '新写的')
  await view.click(view.button('review.commentAdd'))
  answer({ ok: true })
  await view.react.settle()
  assert.match(sent[0], /第一条/)
  assert.doesNotMatch(sent[0], /第一条改过|新写的/)
  // 页面上评论在各自那一行下面，按行号排：第 40 行的新评论在第 41 行的前面。
  assert.deepEqual(notes(), ['新写的', '第一条改过'])
  assert.deepEqual(view.client.get('roundComments')(roundKey).map(c => c.text), ['第一条改过', '新写的'])
})
test('Git 范围的评论：点一行出「+」，评论攒在底栏，发出的消息带范围、文件、行号和那一行', async (t) => {
  const view = await openPanel(t)
  await view.click(view.react.one(node => node.props?.className === 'dwb-rp-pick' && textOf(node) === '14' && view.file('src/auth/redirect.ts').contains(node), '第 14 行'))
  await view.click(view.react.one(node => node.props?.className === 'dwb-rp-plus', '「+」'))
  await view.type(view.react.one(node => node.type === 'textarea', '评论框'), '先判断 url 是否存在')
  await view.click(view.button('review.commentAdd'))
  assert.match(view.text(), /review\.footerComments \{"n":1\}/)
  await view.click(view.button('review.send'))
  assert.equal(view.prompts.length, 1)
  assert.match(view.prompts[0].text, /^请按下面的评论修改未暂存的变更：/)
  assert.match(view.prompts[0].text, /src\/auth\/redirect\.ts 第 14 行\n {3}> {3}sessionStorage\.setItem\(TARGET_KEY, url\)\n {3}先判断 url 是否存在/)
  assert.match(view.text(), /review\.footerComments \{"n":0\}/)
})
test('「添加到输入框」插在光标处，末尾带一个换行：输入框里已有一段时，再添加的从新的一行开始', async (t) => {
  const inserted = []
  const view = await openPanel(t, { inputActions: { captureInsertion: () => 'cursor', insertText: (text, span) => { inserted.push({ text, span }); return true } } })
  await view.click(view.react.one(node => node.props?.className === 'dwb-rp-pick' && textOf(node) === '14' && view.file('src/auth/redirect.ts').contains(node), '第 14 行'))
  await view.click(view.react.one(node => node.props?.className === 'dwb-rp-plus', '「+」'))
  await view.type(view.react.one(node => node.type === 'textarea', '评论框'), '先判断 url 是否存在')
  await view.click(view.button('review.commentAdd'))
  await view.click(view.button('review.toDraft'))
  assert.equal(inserted.length, 1)
  assert.equal(inserted[0].span, 'cursor')
  assert.match(inserted[0].text, /^请按下面的评论修改未暂存的变更：[\s\S]*先判断 url 是否存在\n$/)
})

async function openLineComment(view, line) {
  await view.click(view.within(view.file('src/auth/redirect.ts'), String(line)))
  await view.click(view.byLabel(`review.commentAria ${JSON.stringify({ line: String(line) })}`))
}

const commentInput = view => view.react.one(node => node.type === 'textarea', '评论框')
test('评论草稿切换范围和重新加载页面后仍可编辑', async (t) => {
  const storage = createMemoryStorage()
  const view = await openPanel(t, { storage })
  await openLineComment(view, 14)
  await view.type(commentInput(view), '没有添加的评论')
  await view.navigate({ scope: 'staged' })
  assert.equal(view.all(node => node.type === 'textarea').length, 0)
  await view.navigate({ scope: 'unstaged' })
  assert.equal(commentInput(view).props.value, '没有添加的评论')
  await view.click(view.button('review.commentAdd'))
  view.react.unmount()

  const reloaded = await openPanel(t, { storage })
  assert.match(reloaded.text(), /review\.footerComments \{"n":1\}/)
  await reloaded.click(reloaded.button('review.commentEdit'))
  assert.equal(commentInput(reloaded).props.value, '没有添加的评论')
})
test('变更让评论位置失效时仍可查看原文、编辑和删除', async (t) => {
  const host = reviewHost()
  const view = await openPanel(t, { host })
  await openLineComment(view, 14)
  await view.type(commentInput(view), '检查目标键')
  await view.click(view.button('review.commentAdd'))
  const changed = redirectTs()
  changed.hunks[0].lines[3] = addLine(14, '  initializeStore()')
  host.diffs.unstaged = diffOf('unstaged', [changed], 'v2')
  await view.click(view.byLabel('rp.refresh'))
  const note = view.react.one(node => node.props?.['data-testid'] === 'dwb-review-comment', '评论')
  assert.ok(!view.file(changed.path).contains(note))
  assert.match(textOf(note), /src\/auth\/redirect\.ts/)
  assert.match(textOf(note), /sessionStorage\.setItem\(TARGET_KEY, url\)/)
  await view.click(view.within(note, 'review.commentEdit'))
  assert.equal(commentInput(view).props.value, '检查目标键')
  await view.type(commentInput(view), '重新检查目标键')
  await view.click(view.button('review.commentSave'))
  assert.match(view.text(), /重新检查目标键/)
  await view.click(view.button('review.commentDelete'))
  assert.match(view.text(), /review\.footerComments \{"n":0\}/)
})
test('分支评论写明实际基准，默认和同名基准共享草稿', async (t) => {
  const view = await openPanel(t, { params: { scope: 'branch' } })
  await openLineComment(view, 14)
  await view.type(commentInput(view), '检查目标键')
  await view.click(view.button('review.commentAdd'))
  await view.navigate({ scope: 'branch', base: 'main' })
  assert.match(view.text(), /检查目标键/)
  await view.click(view.button('review.send'))
  assert.match(view.prompts[0].text, /相对 main 的变更/)
})
test('发送未完成时切范围，保留原范围的新评论', async (t) => {
  let finish
  const view = await openPanel(t, { prompt: () => new Promise(resolve => { finish = resolve }) })
  await openLineComment(view, 14)
  await view.type(commentInput(view), '先发送')
  await view.click(view.button('review.commentAdd'))
  await view.click(view.button('review.send'))
  await view.click(view.button('review.commentEdit'))
  await view.type(commentInput(view), '编辑后保留')
  await view.click(view.button('review.commentSave'))
  await view.navigate({ scope: 'staged' })
  finish({ ok: true })
  await view.react.settle()
  assert.match(view.text(), /review\.footerComments \{"n":0\}/)
  await view.navigate({ scope: 'unstaged' })
  assert.match(view.text(), /编辑后保留/)
})
test('右键删除行的评论引用被删除的原文和旧行号', async (t) => {
  const view = await openPanel(t)
  const file = view.file('src/auth/redirect.ts')
  const removed = view.react.one(node => node.props?.['data-tone'] === 'del' && file.contains(node), '删除的行')
  const hunk = view.react.one(node => node.props?.['data-hunk'] === 'h0' && file.contains(node), '这一处')
  const dataset = { line: removed.props['data-line'], oldLine: removed.props['data-old-line'] }
  view.react.fire(hunk, 'onContextMenu', { target: { closest: selector => {
    if (selector === '[data-line]' && dataset.line !== undefined) return { dataset }
    if (selector === '[data-old-line]' && dataset.oldLine !== undefined) return { dataset }
    return null
  } } })
  view.menus.get('file').resolve(view.menuOpens.at(-1).target.value).find(item => item.label === 'rp.addComment').run()
  await view.react.settle()
  await view.type(commentInput(view), '保留这一行')
  await view.click(view.button('review.commentAdd'))
  await view.click(view.button('review.send'))
  assert.match(view.prompts[0].text, /src\/auth\/redirect\.ts 旧文件第 13 行\n {3}> {3}sessionStorage\.setItem\('target', url\)/)
})
test('发送其他仓库的评论时引用那个仓库的文件', async (t) => {
  const host = reviewHost()
  const other = 'fedcba9876543210'
  host.repos = [repoStatus(), repoStatus({ id: other, name: 'other', root: '/work/other' })]
  const view = await openPanel(t, { host })
  view.menu('dwb-rp-repo-menu').props.onSelect(other)
  await view.react.settle()
  await openLineComment(view, 14)
  await view.type(commentInput(view), '检查目标键')
  await view.click(view.button('review.commentAdd'))
  await view.click(view.button('review.send'))
  assert.match(view.prompts[0].text, /\/work\/other\/src\/auth\/redirect\.ts 第 14 行/)
})
test('从行号打开评论框后焦点移动到有名称的输入框', async (t) => {
  const view = await openPanel(t)
  await openLineComment(view, 14)
  const input = commentInput(view)
  assert.ok(view.react.focused === input, '焦点应在评论框里')
  assert.equal(input.props['aria-label'], 'review.commentAt {"line":"14"}')
})
test('入口：同一个标签里换范围，不开第二个标签', async (t) => {
  const view = await openPanel(t)
  await view.navigate({ scope: 'staged' })
  assert.equal(view.host.gets.filter(q => q.scope !== undefined).at(-1).scope, 'staged')
  assert.deepEqual(view.opened, [])
})
test('入口：官方「第 N 轮改动」的地址转进本会话的审阅标签，带上轮次和文件，原标签关掉', async (t) => {
  const view = await openPanel(t, { contentId: `dsh-resource://changes-review/session/${SESSION}/50/5`, params: { index: 2 } })
  assert.deepEqual(view.opened, [{ address: PANEL, options: { replaceTab: true, params: { scope: 'turn', seq: 50, turn: 5, index: 2 } }, fromTab: true }])
  assert.deepEqual(view.closed, [`dsh-resource://changes-review/session/${SESSION}/50/5`])
})
test('入口：新标签页打开的审阅页转进本会话的审阅标签（未暂存）', async (t) => {
  const view = await openPanel(t, { contentId: 'sidebar://wbreview' })
  assert.deepEqual(view.opened, [{ address: PANEL, options: { replaceTab: true, params: { scope: 'unstaged' } }, fromTab: true }])
})
test('右键一处改动：用 DSH 的「文件」右键目标（打开类的项由 DSH 给），本面板加暂存、回退、评论、复制这一处，每项带图标', async (t) => {
  const view = await openPanel(t)
  const hunk = view.react.one(node => node.props?.['data-hunk'] === 'h0' && view.file('src/auth/redirect.ts').contains(node), '这一处')
  view.react.fire(hunk, 'onContextMenu', { clientX: 10, clientY: 20 })
  await view.react.settle()
  const opened = view.menuOpens.at(-1)
  assert.equal(opened.target.kind, 'file')
  assert.equal(opened.target.value.sessionId, SESSION)
  assert.equal(opened.target.value.path, '/work/app/src/auth/redirect.ts')
  assert.equal(opened.target.value.line, 12)
  const items = view.menus.get('file').resolve(opened.target.value)
  assert.deepEqual(items.map(item => item.label), ['rp.stageHunk', 'rp.revertHunk', 'rp.addComment', 'rp.copyHunk'])
  for (const item of items) assert.equal(typeof item.icon?.key, 'string')
  // 别处的文件右键菜单（没有本面板的标记）不加项。
  assert.deepEqual(view.menus.get('file').resolve({ sessionId: SESSION, path: '/work/app/src/auth/redirect.ts' }), [])
  items[0].run()
  await view.react.settle()
  assert.deepEqual([view.host.posts.at(-1).action, view.host.posts.at(-1).hunk], ['stage', 'h0'])
})
test('右键某一行再「添加评论」：评论落在右键的那一行，「文件」右键目标也带这一行', async (t) => {
  const view = await openPanel(t)
  const file = view.file('src/auth/redirect.ts')
  view.react.one(node => node.props?.['data-line'] === 14 && file.contains(node), '第 14 行')
  const hunk = view.react.one(node => node.props?.['data-hunk'] === 'h0' && file.contains(node), '这一处')
  // 浏览器里右键事件的 target 在 data-line="14" 的那一行里面。
  const row = { dataset: { line: '14' } }
  view.react.fire(hunk, 'onContextMenu', { clientX: 10, clientY: 20, target: { closest: selector => (selector === '[data-line]' ? row : null) } })
  await view.react.settle()
  const opened = view.menuOpens.at(-1)
  assert.equal(opened.target.value.line, 14)
  view.menus.get('file').resolve(opened.target.value).find(item => item.label === 'rp.addComment').run()
  await view.react.settle()
  assert.match(view.text(), /review\.commentAt \{"line":"14"\}/)
})
test('文件头的更多操作：同一个「文件」右键目标，本面板加暂存和回退整个文件', async (t) => {
  const view = await openPanel(t)
  await view.click(view.byLabel('rp.moreActions {"name":"src/auth/redirect.ts"}'))
  const opened = view.menuOpens.at(-1)
  assert.equal(opened.target.kind, 'file')
  assert.equal(opened.target.value.path, '/work/app/src/auth/redirect.ts')
  const items = view.menus.get('file').resolve(opened.target.value)
  assert.deepEqual(items.map(item => item.label), ['rp.stage', 'rp.revertFile'])
  items[1].run()
  await view.react.settle()
  assert.deepEqual([view.host.posts.at(-1).action, view.host.posts.at(-1).path, view.host.posts.at(-1).hunk], ['revert', 'src/auth/redirect.ts', undefined])
})
test('Shift+F10 在焦点行打开该处改动的菜单', async (t) => {
  const view = await openPanel(t)
  const file = view.file('src/auth/redirect.ts')
  const button = view.react.one(node => node.props?.['aria-label'] === 'review.selectLine {"line":"14"}' && file.contains(node), '选中第 14 行')
  const target = {
    getBoundingClientRect: () => ({ left: 42, bottom: 180 }),
    closest: selector => selector === '[data-line]' ? { dataset: { line: '14' } } : null,
  }
  view.react.fire(button, 'onKeyDown', { key: 'F10', shiftKey: true, target })
  const opened = view.menuOpens.at(-1)
  assert.ok(opened, '键盘打开菜单')
  assert.equal(opened.target.value.dwbReview.hunk, 'h0')
  assert.equal(opened.target.value.line, 14)
  assert.deepEqual(opened.point, { x: 42, y: 180 })
  assert.ok(view.menus.get('file').resolve(opened.target.value).some(item => item.label === 'rp.copyHunk'))
})
test('菜单里按 Tab 只关上菜单、焦点回到按钮，不执行聚焦项', async (t) => {
  const view = await openPanel(t)
  const scopeQueries = () => view.host.gets.filter(q => q.scope !== undefined).length
  let focused = 0
  findElements(view.menu('dwb-rp-scope-menu').props.anchor, el => el.type === 'button')[0].props.onClick({ currentTarget: { focus: () => { focused += 1 } } })
  await view.react.settle()
  assert.equal(view.menu('dwb-rp-scope-menu').props.open, true)
  const before = scopeQueries()
  let stopped = false
  view.react.fire(view.menu('dwb-rp-scope-menu'), 'onKeyDown', {
    key: 'Tab',
    target: { closest: selector => (selector === '[role="menu"]' ? {} : null) },
    stopPropagation() { stopped = true },
  })
  await view.react.settle()
  assert.equal(stopped, true, 'Tab 不再交给共用菜单，共用菜单的 Tab 会执行聚焦项')
  assert.equal(view.menu('dwb-rp-scope-menu').props.open, false)
  assert.equal(focused, 1, '焦点回到范围按钮')
  assert.equal(scopeQueries(), before, '没有切换范围')
})
test('长改动的行号只占一个 Tab 停靠点', async (t) => {
  const host = reviewHost()
  const file = loginMd()
  file.added = 3000
  file.hunks[0].newLines = file.added
  file.hunks[0].lines = Array.from({ length: file.added }, (_, i) => addLine(i + 1, `line ${i + 1}`))
  host.diffs.unstaged = diffOf('unstaged', [file])
  const view = await openPanel(t, { host })
  const buttons = view.react.all(node => node.type === 'button' && node.props?.['aria-label']?.startsWith('review.selectLine '))
  assert.equal(buttons.length, 3000)
  const tabbable = buttons.filter(node => node.props.tabIndex !== -1)
  assert.equal(tabbable.length, 1)
  assert.equal(textOf(tabbable[0]), '1')
})
test('左右对比和自动换行用固定名称和按下状态读出开关', async (t) => {
  const view = await openPanel(t)
  for (const label of ['rp.toggleSplit', 'rp.toggleWrap']) {
    assert.equal(view.byLabel(label).props['aria-pressed'], false)
    await view.click(view.byLabel(label))
    assert.equal(view.byLabel(label).props['aria-pressed'], true)
  }
})
test('空了：写「没有变更」，并指向还有内容的范围', async (t) => {
  const host = reviewHost()
  host.repos = [repoStatus({ counts: { unstaged: 0, staged: 2, uncommitted: 2 } })]
  host.diffs.unstaged = diffOf('unstaged', [])
  const view = await openPanel(t, { host })
  assert.match(view.text(), /rp\.empty/)
  assert.match(view.text(), /rp\.emptyHint\.staged \{"n":2\}/)
  await view.click(view.button('rp.emptyShow.staged'))
  assert.equal(view.host.gets.filter(q => q.scope !== undefined).at(-1).scope, 'staged')
})
test('隐藏标签页轮末延后刷新、切回补刷一次', async (t) => {
  const host = reviewHost()
  const view = await openPanel(t, { host })
  const statusCalls = () => host.gets.filter(query => Object.keys(query).length === 1 && query.sessionId !== undefined).length
  await view.setVisible(false)
  const beforeHidden = statusCalls()
  for (let i = 0; i < 3; i++) {
    await view.setRunning(true)
    await view.setRunning(false)
  }
  assert.equal(statusCalls(), beforeHidden, '隐藏标签页轮末不刷新 Git')
  await view.setVisible(true)
  assert.equal(statusCalls(), beforeHidden + 1, '切回可见时补刷一次')
})
test('从另一行发起评论并刷新后仍可分别续写两份草稿', async t => {
  const storage = createMemoryStorage()
  const first = await openPanel(t, { storage })
  await openLineComment(first, 14)
  await first.type(commentInput(first), '甲')
  await openLineComment(first, 15)
  await first.type(commentInput(first), '乙')
  first.react.unmount()
  const view = await openPanel(t, { storage })
  assert.equal(commentInput(view).props.value, '乙')
  await openLineComment(view, 14)
  assert.equal(commentInput(view).props.value, '甲')
  await view.click(view.button('review.commentAdd'))
  await openLineComment(view, 15)
  assert.equal(commentInput(view).props.value, '乙')
})
for (const endpoint of ['summary', 'diff']) {
  test('轮次读取失败时提示刷新，只有 404 才显示改动不可用 ' + endpoint, async t => {
    const host = reviewHost(), original = host.fetch
    let failure = () => json({}, 503)
    host.fetch = async (url, init) => failure && String(url).includes('changes.' + endpoint) ? failure() : original(url, init)
    const view = await openPanel(t, { host, params: { scope: 'turn', seq: 50, turn: 5 } })
    const refresh = () => view.click(view.byLabel('rp.refresh'))
    const check = () => {
      assert.match(view.text(), endpoint === 'summary' ? /review\.summaryFailed/ : /review\.diffFailed/)
      assert.doesNotMatch(view.text(), /review\.missing|beginWrite/)
      assert.equal(view.buttons('rp.revertFile').length, 0)
    }
    check()
    for (const reply of [
      () => { throw new Error('offline') },
      () => new Response('invalid'),
      () => json(endpoint === 'summary' ? { files: [null] } : { kind: 'text', before: true, after: true, hunks: [null] }),
      () => json(endpoint === 'summary' ? {} : { kind: 'text', hunks: [] }),
    ]) {
      failure = reply
      await refresh()
      check()
    }
    failure = () => json({}, 404)
    await refresh()
    assert.match(view.text(), /review\.missingTitle/)
    if (endpoint === 'summary') assert.match(view.text(), /review\.missingBody/)
    assert.doesNotMatch(view.text(), /review\.(summaryFailed|diffFailed)/)
    failure = undefined
    await refresh()
    assert.match(view.text(), /beginWrite/)
    assert.doesNotMatch(view.text(), /review\.(missing|summaryFailed|diffFailed)/)
  })
}

test('单文件差异读取失败不影响其他文件，刷新时只补读失败的文件', async t => {
  const host = reviewHost(), original = host.fetch, calls = [0, 0]
  const files = ['first', 'second'].map(path => ({ path, display: path }))
  host.fetch = (url, init) => {
    if (String(url).includes('changes.summary')) return json({ files })
    if (String(url).includes('changes.diff')) {
      const index = Number(new URL(url, 'http://host').searchParams.get('index'))
      if (++calls[index] === 1 && index === 0) return json({}, 503)
    }
    return original(url, init)
  }
  const view = await openPanel(t, { host, params: { scope: 'turn', seq: 50, turn: 5 } })
  assert.match(textOf(view.file('first')), /review\.diffFailed/)
  assert.match(textOf(view.file('second')), /beginWrite/)
  await view.click(view.byLabel('rp.refresh'))
  assert.match(textOf(view.file('first')), /beginWrite/)
  assert.deepEqual(calls, [2, 1])
})
test('分支勾选变化会通知独立的工具栏读取进度', async t => {
  const view = await openPanel(t, { params: { scope: 'branch' } })
  const git = view.react.instancesOf(view.client.get('RpGitView'))[0]
  const seen = view.client.get('rpReviewedOf')
  let count = seen(git.props.controller).size
  const toggle = async checked => {
    const { controller } = git.props
    controller.touchReviewed = () => { count = seen(controller).size }
    const box = view.react.one(node => node.type === 'ui.Checkbox' && node.props['aria-label']?.startsWith('rp.reviewedAria'))
    box.props.onChange(checked)
    await view.react.settle()
  }
  await toggle(true)
  assert.equal(count, 1)
  await toggle(false)
  assert.equal(count, 0)
})
test('已审阅按实际基准保存，默认 main 与显式 main 共用', async t => {
  const view = await openPanel(t, { params: { scope: 'branch' } })
  const box = () => view.react.one(node => node.type === 'ui.Checkbox' && node.props['aria-label']?.startsWith('rp.reviewedAria'))
  box().props.onChange(true)
  await view.react.settle()
  await view.navigate({ scope: 'branch', base: 'main' })
  assert.equal(box().props.checked, true)
  await view.navigate({ scope: 'branch', base: 'origin/main' })
  assert.equal(box().props.checked, false)
})
test('提交框打开后刷新差异，不替换确认中的增删行数', async t => {
  const host = reviewHost()
  const view = await openPanel(t, { host, params: { scope: 'staged' } })
  await view.click(view.button('rp.commit'))
  const counts = () => textOf(view.react.one(n => n.props.className === 'dwb-rp-dlg-meta'))
  const original = counts()
  host.diffs.staged = diffOf('staged', [{ ...redirectTs(), added: 95, deleted: 70 }], 'v2')
  await view.click(view.byLabel('rp.refresh'))
  assert.equal(counts(), original)
})
test('父目录已成文件时保留删除补丁，单项和批量写操作不再可用', async t => {
  const host = reviewHost()
  const child = { path: 'item/child', status: 'deleted', readOnlyReason: 'parent-file', added: 0, deleted: 1,
    hunks: [{ id: 'h0', oldStart: 1, oldLines: 1, newStart: 0, newLines: 0, lines: [delLine(1, 'deleted child text')] }] }
  host.diffs.unstaged = diffOf('unstaged', [child, redirectTs()])
  host.diffs.staged = diffOf('staged', [{ ...child, status: 'added' }, redirectTs()])
  const view = await openPanel(t, { host })
  const item = view.file('item/child')
  assert.match(textOf(item), /deleted child text/)
  assert.doesNotMatch(textOf(item), /rp\.(stage|revert)/)
  assert.equal(view.button('rp.stageAll').props.disabled, true)
  assert.equal(view.button('rp.revertAll').props.disabled, true)
  assert.equal(view.within(view.file('src/auth/redirect.ts'), 'rp.stage').props.disabled, false)
  await view.navigate({ scope: 'staged' })
  assert.doesNotMatch(textOf(view.file('item/child')), /rp\.unstage/)
  assert.equal(view.button('rp.unstageAll').props.disabled, true)
  assert.equal(view.button('rp.commit').props.disabled, false)
})
test('查询和取消各失败一次仍可停止同一生成作业', async t => {
  const host = reviewHost()
  host.reply['generate-message'] = { ok: true, requestId: 'interrupted' }
  host.reply['cancel-generate'] = { ok: false, code: 'network' }
  host.generation.push({ ok: false, code: 'network' })
  const view = await openPanel(t, { host, params: { scope: 'staged' } })
  await view.click(view.button('rp.commit'))
  await view.click(view.button('rp.commit.generate'))
  await view.click(view.button('rp.commit.stopGenerate'))
  host.reply['cancel-generate'] = { ok: true }
  await view.click(view.button('rp.commit.stopGenerate'))
  assert.deepEqual(host.posts.map(p => p.action), ['generate-message', 'cancel-generate', 'cancel-generate'])
  assert.ok(host.posts.slice(1).every(p => p.requestId === 'interrupted'))
  view.button('rp.commit.generate')
})
test('范围菜单重开会重试临时失败的轮次摘要', async t => {
  const host = reviewHost(), original = host.fetch
  let reads = 0
  host.fetch = async (url, init) => String(url).includes('changes.summary') && ++reads === 1 ? json({}, 503) : original(url, init)
  const turns = new Map([['5', { turn: 5, data: new Map([['deliverables', { changes: { seq: 50 } }]]) }]])
  const view = await openPanel(t, { host, turns })
  const menu = () => view.menu('dwb-rp-scope-menu').props
  const open = async () => { menu().anchor.props.onClick({ currentTarget: null }); await view.react.settle() }
  await open()
  assert.equal(menu().items.find(item => item.id === 'turn:50').disabled, true)
  assert.match(elementText(menu().items.find(item => item.id === 'turn:50').label), /rp\.menu\.readFailed/)
  menu().onClose()
  await view.react.settle()
  await open()
  assert.equal(reads, 2)
  assert.equal(menu().items.find(item => item.id === 'turn:50').disabled, false)
})
test('轮次恢复已删除文件后提示核对权限和换行', async t => {
  const host = reviewHost(), original = host.fetch
  host.fetch = async (url, init) => String(url).includes('review.revert')
    ? json({ ok: true, checkRestoredFile: true }) : original(url, init)
  const view = await openPanel(t, { host, params: { scope: 'turn', seq: 50, turn: 5 } })
  await view.click(view.within(view.file('src/editor/save.ts'), 'rp.revertHunk'))
  assert.deepEqual(view.notices(), ['rp.checkRestoredFile'])
})

test('轮次撤销成功但记录清理失败，面板提示实际结果', async t => {
  const host = reviewHost(), original = host.fetch
  host.turnReverts = [{ fileIndex: 0, hunkIndex: null, display: 'src/editor/save.ts', description: '整个文件' }]
  host.fetch = async (url, init) => {
    if (!String(url).includes('review.undo')) return original(url, init)
    host.turnReverts = []
    return json({ ok: true, cleanupFailed: true })
  }
  const view = await openPanel(t, { host, params: { scope: 'turn', seq: 50, turn: 5 } })
  await view.click(view.button('rp.undo'))
  assert.deepEqual(view.notices(), ['rp.undoCleanupFailed'])
  assert.equal(view.buttons('rp.undo').length, 0)
})

test('全部回退的确认框不接受刷新后换过的内容或仓库', async t => {
  for (const change of ['version', 'repo']) {
    const view = await openPanel(t)
    await view.click(view.button('rp.revertAll'))
    if (change === 'version') view.host.diffs.unstaged = diffOf('unstaged', [loginMd(), redirectTs()], 'v2')
    else view.host.repos = [repoStatus({ id: 'abcdef0123456789', root: '/work/other' })]
    await view.setRunning(true)
    await view.setRunning(false)
    if (view.all(n => n.type === 'ui.Modal').length) view.footer('rp.revertAll.confirm {"n":2}').props.onClick()
    await view.react.settle()
    assert.equal(view.host.posts.length, 0)
    assert.equal(view.all(n => n.type === 'ui.Modal').length, 0)
    assert.match(view.text(), /rp\.err\.stale/)
  }
})

test('逐块回退发送所见摘要，对不上时重新取该文件的差异', async t => {
  const host = reviewHost(), original = host.fetch
  let reads = 0
  host.fetch = (url, init) => {
    if (!String(url).includes('changes.diff')) return original(url, init)
    const coarse = ++reads > 1
    return json({ kind: 'text', before: true, after: true, coarse, hunks: [{
      oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-old', coarse ? '+whole' : '+part'],
    }] })
  }
  host.turnAnswer = { ok: false, code: 'hunk-changed' }
  const view = await openPanel(t, { host, params: { scope: 'turn', seq: 50, turn: 5 } })
  await view.button('rp.revertHunk').props.onClick()
  await view.react.settle()
  assert.equal(host.posts[0].hunkDigest, reviewHunkDigest({ hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-old', '+part'] }] }, 0))
  assert.equal(reads, 2)
  assert.match(view.text(), /whole/)
  assert.match(view.text(), /rp\.turn\.hunk-changed/)
})

test('轮次的不可逆改动没有回退按钮和菜单，空文件增删可操作', async t => {
  const host = reviewHost(), original = host.fetch
  const files = [{ binary: true }, { oversized: true }, {}, {}, {}].map((flags, index) => ({ ...flags, path: 'file' + index, display: 'file' + index }))
  host.fetch = (url, init) => {
    if (String(url).includes('changes.summary')) return json({ files })
    if (!String(url).includes('changes.diff')) return original(url, init)
    const index = Number(new URL(url, 'http://host').searchParams.get('index'))
    return json({ kind: 'text', before: index !== 3, after: index !== 4, hunks: [] })
  }
  const view = await openPanel(t, { host, params: { scope: 'turn', seq: 50, turn: 5 } })
  assert.equal(view.buttons('rp.revertFile').length, 2)
  assert.match(view.text(), /rp\.turn\.no-text-change/)
  assert.doesNotMatch(view.text(), /rp\.wholeFile\.revert/)
  await view.click(view.byLabel('rp.moreActions {"name":"file0"}'))
  assert.deepEqual(view.menus.get('file').resolve(view.menuOpens.at(-1).target.value), [])
})

test('生成提交信息带上提交框的暂存版本，变化时提示重新查看', async t => {
  const host = reviewHost()
  host.reply['generate-message'] = { ok: false, code: 'stale' }
  const view = await openPanel(t, { host, params: { scope: 'staged' } })
  await view.click(view.button('rp.commit'))
  await view.click(view.button('rp.commit.generate'))
  assert.equal(host.posts[0].version, 'v1')
  assert.match(textOf(view.dialog()), /rp\.commit\.reviewAgain/)
})

test('较早的撤销被拒绝后，仍可按倒序撤销同一文件的两次回退', async t => {
  const host = reviewHost(), ids = ['first', 'second']
  host.reply.revert = () => ({ ok: true, undoId: ids.shift() })
  let secondUndone = false
  host.reply.undo = ({ undoId }) => {
    if (undoId === 'second') secondUndone = true
    return secondUndone ? { ok: true } : { ok: false, code: 'stale' }
  }
  const view = await openPanel(t, { host })
  for (let i = 0; i < 2; i++) await view.click(view.within(view.file('src/auth/redirect.ts'), 'rp.revertHunk'))
  await view.click(view.buttons('rp.undo')[1])
  assert.equal(view.buttons('rp.undo').length, 2)
  await view.click(view.buttons('rp.undo')[0])
  await view.click(view.button('rp.undo'))
  assert.deepEqual(host.posts.filter(p => p.action === 'undo').map(p => p.undoId), ['first', 'second', 'first'])
  assert.equal(view.buttons('rp.undo').length, 0)
})

for (const change of ['none', 'version', 'repo']) test('提交断线后保留草稿，重连先核对仓库和版本且不自动提交：' + change, async t => {
  const host = reviewHost(), original = host.fetch
  let offline = false
  host.fetch = async (url, init) => {
    if (init?.method === 'POST') offline = true
    if (offline) throw new Error('offline')
    return original(url, init)
  }
  const view = await openPanel(t, { host, params: { scope: 'staged' } })
  const draft = () => view.react.one(n => n.type === 'textarea')
  const submit = () => view.footer('rp.commit.submit')
  await view.click(view.button('rp.commit'))
  await view.type(draft(), '手写草稿')
  submit().props.onClick()
  await view.react.settle()
  assert.equal(draft().props.value, '手写草稿')
  assert.equal(submit().props.disabled, true)
  const pending = Promise.withResolvers()
  host.diffs.staged = () => pending.promise
  if (change === 'repo') host.repos = [repoStatus({ id: 'abcdef0123456789' })]
  offline = false
  await view.reconnect()
  assert.equal(submit().props.disabled, true)
  pending.resolve(diffOf('staged', [redirectTs()], change === 'version' ? 'v2' : 'v1'))
  await view.react.settle()
  assert.equal(draft().props.value, '手写草稿')
  assert.equal(submit().props.disabled, change !== 'none')
  assert.equal(offline, false)
  view.dialog().props.onClose()
  await view.react.settle()
  assert.equal(view.all(n => n.type === 'textarea').length, 0)
})

test('提交被拒绝为过期时保留手写信息，直到主动关闭', async t => {
  const view = await openPanel(t, { params: { scope: 'staged' } })
  view.host.reply.commit = { ok: false, code: 'stale' }
  await view.click(view.button('rp.commit'))
  await view.type(view.react.one(n => n.type === 'textarea'), 'draft')
  view.footer('rp.commit.submit').props.onClick()
  await view.react.settle()
  assert.equal(view.react.one(n => n.type === 'textarea').props.value, 'draft')
  assert.match(textOf(view.dialog()), /rp\.err\.stale/)
})

test('提交失败显示 Git 诊断，不把原因写成钩子拒绝', async t => {
  const view = await openPanel(t, { params: { scope: 'staged' } })
  view.host.reply.commit = { ok: false, code: 'commit-failed', detail: 'Author identity unknown' }
  await view.click(view.button('rp.commit'))
  await view.type(view.react.one(n => n.type === 'textarea'), 'draft')
  view.footer('rp.commit.submit').props.onClick()
  await view.react.settle()
  assert.match(textOf(view.dialog()), /rp\.err\.commitFailed.*Author identity unknown/)
  assert.doesNotMatch(textOf(view.dialog()), /hook/i)
})

const scopeMenuOf = view => view.menu('dwb-rp-scope-menu').props
async function openScopeMenu(view) {
  scopeMenuOf(view).anchor.props.onClick({ currentTarget: null })
  await view.react.settle()
}
const turnList = n => new Map(Array.from({ length: n }, (_, i) =>
  [i + 1, { turn: i + 1, data: new Map([['deliverables', { changes: { seq: i + 1 } }]]) }]))

test('已不存在的轮次在手动刷新或重连前不重复读取，临时错误重开菜单就重试', async t => {
  const host = reviewHost(), original = host.fetch, calls = [0, 0]
  host.fetch = (url, init) => {
    if (!String(url).includes('changes.summary')) return original(url, init)
    const i = Number(new URL(url, 'http://host').searchParams.get('seq')) - 1
    calls[i]++
    return new Response('unavailable', { status: i === 0 ? 404 : 503 })
  }
  const view = await openPanel(t, { host, turns: turnList(2) })
  const check = async () => {
    await openScopeMenu(view)
    scopeMenuOf(view).onClose()
    await view.react.settle()
  }
  await check()
  await check()
  assert.deepEqual(calls, [1, 2])
  await view.click(view.byLabel('rp.refresh'))
  await check()
  assert.deepEqual(calls, [2, 3])
  await view.reconnect()
  await check()
  assert.deepEqual(calls, [3, 4])
})

test('轮次摘要和逐文件差异均限制并发，显示截断前后的文件数', async t => {
  const host = reviewHost(), original = host.fetch
  const counts = [0, 0], peak = [0, 0], reads = [0, 0]
  const files = Array.from({ length: 12 }, (_, i) => ({ path: 'doc' + i, display: 'doc' + i }))
  host.fetch = async (url, init) => {
    if (!String(url).includes('changes.')) return original(url, init)
    const i = String(url).includes('summary') ? 0 : 1
    reads[i]++
    peak[i] = Math.max(peak[i], ++counts[i])
    await new Promise(resolve => setImmediate(resolve))
    counts[i]--
    return i ? original(url, init) : json({ files, total: 17, added: 24, deleted: 12 })
  }
  const view = await openPanel(t, { host, turns: turnList(12) })
  await openScopeMenu(view)
  assert.equal(reads[0], 12)
  assert.ok(peak[0] <= 4)
  const item = scopeMenuOf(view).items.find(item => item.id === 'turn:1')
  assert.match(elementText(item.label), /rp\.filesTruncated.*12.*17/)
  scopeMenuOf(view).onSelect(item.id)
  await view.react.settle()
  assert.equal(reads[1], 12)
  assert.ok(peak[1] <= 4)
  assert.match(view.text(), /rp\.filesTruncated.*12.*17/)
  assert.match(view.text(), /rp\.reviewedListed/)
})

test('轮次不等待 Git 状态，切换范围取消旧的状态、摘要和文件读取', async t => {
  const host = reviewHost(), original = host.fetch, requests = []
  const wait = Promise.withResolvers()
  host.fetch = (url, init = {}) => {
    const name = String(url)
    requests.push({ name, signal: init.signal })
    if (name.includes('git-review?sessionId=s1') || name.includes('changes.diff')) return wait.promise.then(() => original(url, init))
    return original(url, init)
  }
  const view = await openPanel(t, { host, params: { scope: 'turn', seq: 50, turn: 5 } })
  const old = [...requests]
  await view.navigate({ scope: 'staged' })
  wait.resolve()
  await view.react.settle()
  for (const kind of ['git-review', 'changes.summary', 'changes.diff']) {
    assert.equal(old.find(r => r.name.includes(kind))?.signal?.aborted, true, kind)
  }
  assert.equal(view.all(n => n.props['data-path'] === 'src/editor/save.ts').length, 0)
  assert.ok(view.button('rp.commit'))
})

test('关闭面板会取消在途查询，已发出的写操作完成后不再刷新', async t => {
  const host = reviewHost(), original = host.fetch
  const held = Promise.withResolvers(), commit = Promise.withResolvers()
  let signal, reads = 0, waiting = false
  host.fetch = (url, init = {}) => {
    if (init.method !== 'POST') {
      reads++
      if (waiting) {
        signal = init.signal
        return held.promise.then(() => original(url, init))
      }
    }
    return original(url, init)
  }
  host.reply.stage = () => commit.promise
  const view = await openPanel(t, { host })
  await view.click(view.button('rp.stageAll'))
  waiting = true
  await view.click(view.byLabel('rp.refresh'))
  const before = reads
  view.react.unmount()
  held.resolve()
  commit.resolve({ ok: true })
  await view.react.settle()
  assert.equal(reads, before)
  assert.equal(signal?.aborted, true)
})

test('切走会丢弃排队的摘要，重开菜单可以重新加载', async t => {
  const host = reviewHost(), original = host.fetch, signals = []
  const waiting = Promise.withResolvers()
  host.fetch = (url, init = {}) => {
    if (!String(url).includes('changes.summary')) return original(url, init)
    signals.push(init.signal)
    return waiting.promise.then(() => original(url, init))
  }
  const view = await openPanel(t, { host, turns: turnList(12) })
  await openScopeMenu(view)
  await view.navigate({ scope: 'staged' })
  waiting.resolve()
  await view.react.settle()
  assert.equal(signals.length, 4)
  assert.ok(signals.every(signal => signal?.aborted))
  await openScopeMenu(view)
  assert.equal(signals.length, 16)
})

test('卸载时停止进度查询，生成作业仍发取消请求', async t => {
  const host = reviewHost(), original = host.fetch, wait = Promise.withResolvers()
  host.reply['generate-message'] = { ok: true, requestId: 'job' }
  let signal
  host.fetch = (url, init) => {
    if (!String(url).includes('?requestId=')) return original(url, init)
    signal = init?.signal
    return wait.promise
  }
  const view = await openPanel(t, { host, params: { scope: 'staged' } })
  await view.click(view.button('rp.commit'))
  await view.click(view.button('rp.commit.generate'))
  view.react.unmount()
  wait.resolve(json({ ok: true, status: 'done', message: 'late' }))
  await view.react.settle()
  assert.equal(signal?.aborted, true)
  assert.equal(host.posts.at(-1).action, 'cancel-generate')
})
