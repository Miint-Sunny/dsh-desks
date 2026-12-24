/**
 * “审批规则”页（ApprovalRulesPanel）：在替身 React 里跑构建好的 lib/client.js，宿主按路径回答。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadClient, textOf } from './react-harness.mjs'
import { commandScope } from '../lib/approval-session-scope.js'
import { parseApprovalRulesConfig } from '../lib/approval-rules-state.js'

const CLIENT = new URL('../lib/client.js', import.meta.url)
const json = value => Response.json(value)

test('会话内允许按宿主范围显示完整命令或允许的参数，不把命令开头当成许可', () => {
  const client = loadClient(CLIENT)
  const { react } = client
  const config = parseApprovalRulesConfig()
  for (const dict of [client.get('APCARD_ZH'), client.get('APCARD_EN')]) {
    const t = (key, params = {}) => dict[key].replace(/\{(\w+)\}/g, (_, field) => params[field])
    const render = target => {
      react.mount(react.React.createElement('span', null, client.get('rulesSessionScope')(t, { target })))
      return textOf(react.one(node => node.type === 'span'))
    }
    for (const command of ['gh pr list', 'git status --ignored', 'npm run build']) {
      const text = render(commandScope(command, config))
      assert.ok(text.includes(command), text)
      assert.match(text, /完全相同|exact/i)
    }
    const target = commandScope('git status --short', config)
    const text = render(target)
    assert.ok(text.includes('git status'))
    const code = react.all(node => node.type === 'code').map(textOf)
    assert.deepEqual(code, ['git status', ...target.safeArgs])
    assert.doesNotMatch(text, /完全相同|exact|--ignored/i)
  }
})

test('规则变更后忽略迟到的刷新', async () => {
  const slow = Promise.withResolvers()
  const answer = enabled => json({ revision: enabled ? 1 : 2, rules: [{ id: 'r', enabled, pattern: { fixed: [], optional: [] }, cwd: '/work' }] })
  let count = 0, menu
  const client = loadClient(CLIENT, {
    fetch: async url => url.includes('.explanation') ? json({ level: 'off', locale: 'zh' })
      : url.includes('.sessions') ? json({ revision: 0, ruleRevision: 1, entries: [] })
        : url.includes('.change') ? answer(false) : ++count === 1 ? answer(true) : slow.promise,
  })
  const { react } = client
  let target
  const app = { t: k => k, ctx: { contextMenus: { register(entry) { menu = entry }, open(value) { target = value.value } } } }
  react.mount(react.React.createElement(client.get('ApprovalRulesPanel'), { app }))
  await react.settle()
  react.fire(react.one(n => n.type === 'button' && textOf(n) === 'rules.refresh'), 'onClick')
  await react.settle()
  react.fire(react.one(n => n.type === 'article'), 'onContextMenu', { preventDefault() {}, stopPropagation() {}, currentTarget: { focus() {}, getBoundingClientRect: () => ({ left: 0, bottom: 0 }) } })
  await menu.resolve(target)[0].run()
  slow.resolve(answer(true))
  await react.settle()
  assert.equal(react.one(n => n.type === 'article').props['data-enabled'], false)
})

test('审批规则页：说明程度、会话内允许（删除、存为审批规则或写明原因）、已保存的规则依次排列', async () => {
  const posts = []
  const entries = [
    { sessionId: 'other', id: 'e1', createdAt: 2, scope: { toolName: 'bash', sandboxPermissions: null, target: { kind: 'subcommand', prefix: ['git', 'push'] } }, proposal: { command: 'git push', pattern: { fixed: ['push'], required: [], offered: [] } }, promotionIssue: null },
    { sessionId: 'cur', id: 'e2', createdAt: 1, scope: { toolName: 'write', sandboxPermissions: null, target: { kind: 'files', paths: ['/w/a.txt'], operations: ['write'] } }, proposal: null, promotionIssue: 'unsupported-call' },
  ]
  const client = loadClient(CLIENT, {
    fetch: async (url, init = {}) => {
      if (init.method === 'POST') posts.push({ url: String(url), body: JSON.parse(init.body) })
      if (url.includes('.explanation')) return json({ level: init.method === 'POST' ? JSON.parse(init.body).level : 'off', locale: 'zh' })
      if (url.includes('.sessions')) return json({ revision: 4, ruleRevision: 1, entries })
      if (url.includes('.forget')) return json({ removed: true, revision: 5 })
      return json({ version: 1, revision: 1, rules: [], error: null, lastIssue: null, matches: 0 })
    },
  })
  const { react } = client
  const byId = { cur: { id: 'cur', retainedBy: { mainView: 1 } }, other: { id: 'other', displayTitle: '另一个会话' } }
  const app = {
    t: (k, p) => k + (p ? JSON.stringify(p) : ''), clock: k => k,
    ctx: { contextMenus: { register() { return () => {} } }, locale: { getSnapshot: () => ({ active: 'zh-CN' }) }, sessions: { list: { getSnapshot: () => ({ byId }) } } },
  }
  react.mount(react.React.createElement(client.get('ApprovalRulesPanel'), { app }))
  await react.settle()
  const headings = react.all(n => n.type === 'h3').map(textOf)
  assert.deepEqual(headings, ['rules.explain.title', 'rules.session.title', 'rules.saved'])
  const rows = react.all(n => n.type === 'article')
  assert.ok(textOf(rows[0]).includes('rules.session.current'), '当前会话排最前')
  assert.equal(rows.some(row => textOf(row).includes('rules.promoteIssue')), false, '原因不逐条重复')
  const issues = react.all(n => n.props?.className === 'dwb-rules-note dwb-rules-issues')
  assert.equal(issues.length, 1)
  assert.ok(textOf(issues[0]).includes('rules.promoteIssue.files') && !textOf(issues[0]).includes('rules.promoteIssue.sandbox'))
  assert.equal(rows[0].children.flatMap(c => typeof c === 'string' ? [] : [c]).some(c => textOf(c).includes('rules.promote.open')), false)
  assert.ok(textOf(rows[1]).includes('rules.promote.open'))
  react.one(n => n.type === 'ui.SegmentedControl').props.onChange('detailed')
  await react.settle()
  assert.deepEqual(posts.at(-1), { url: '/api/dsh-workbench.approval-rules.explanation', body: { level: 'detailed', locale: 'zh' } })
  const forget = react.all(n => n.type === 'button' && textOf(n) === 'rules.session.forget')[0]
  react.fire(forget, 'onClick')
  await react.settle()
  assert.deepEqual(posts.at(-1).body, { sessionId: 'cur', id: 'e2', revision: 4 })
})

test('会话许可显示文件完整路径及操作，能区分不同目录的同名文件', () => {
  const client = loadClient(CLIENT)
  const { react } = client
  const target = { kind: 'files', paths: ['/work/first/app.js', '/work/second/app.js'], operations: ['edit', 'add'] }
  react.mount(react.React.createElement('div', null, client.get('rulesSessionScope')(key => key, { target })))
  const scope = textOf(react.one(n => n.type === 'div'))
  for (const field of [...target.paths, 'apcard.op.edit', 'apcard.op.add']) assert.ok(scope.includes(field), scope)
})

test('改动规则后刷新转存版本，确认框保留打开时的目录、沙箱和修订', async () => {
  const entries = ['/work/a', '/work/b'].map((cwd, i) => ({
    id: String(i), sessionId: 'cur', createdAt: i, promotionIssue: null,
    scope: { toolName: 'bash', cwd, sandboxMode: 'read-only', target: { kind: 'exact', command: '/bin/echo ok' } },
    proposal: { command: '/bin/echo ok', pattern: { fixed: ['ok'], required: [], offered: [] } },
  }))
  let ruleRevision = 3, menu, owner, submitted, lastSessionsRevision
  const rules = [{ id: 'r', enabled: true, pattern: { fixed: [], optional: [] }, cwd: '/work' }]
  const client = loadClient(CLIENT, {
    fetch: async (url, init) => {
      if (url.includes('.explanation')) return json({ level: 'off' })
      if (url.includes('.sessions')) {
        lastSessionsRevision = ruleRevision
        return json({ entries, ruleRevision, revision: 2 })
      }
      if (url.includes('.change')) ruleRevision++
      if (url.includes('.promote')) {
        submitted = JSON.parse(init.body)
        return Response.json({ error: { code: 'state-changed' } }, { status: 409 })
      }
      return json({ revision: ruleRevision, rules })
    },
  })
  const { react } = client
  const app = { t: k => k, clock: k => k, ctx: { contextMenus: {
    register(entry) { menu = entry; owner = entry.id; return () => {} },
  } } }
  react.mount(react.React.createElement(client.get('ApprovalRulesPanel'), { app }))
  await react.settle()
  await menu.resolve({ owner, id: 'r' })[0].run()
  await react.settle()
  assert.equal(lastSessionsRevision, 4)
  const button = label => react.all(n => n.type === 'button' && textOf(n) === label)[0]
  react.fire(button('rules.promote.open'), 'onClick')
  await react.settle()
  // 另一处随后更新了规则，不能拿新读到的版本替换确认框中的版本。
  ruleRevision++
  react.fire(button('rules.refresh'), 'onClick')
  await react.settle()
  react.fire(button('rules.promote.confirm'), 'onClick')
  await react.settle()
  assert.equal(submitted.ruleRevision, 4)
  const dialog = textOf(react.one(n => n.type === 'dialog'))
  for (const value of ['/work/b', 'rules.mode.read-only', 'rules.state-changed']) assert.ok(dialog.includes(value), dialog)
  assert.ok(!dialog.includes('/work/a'))
  assert.deepEqual(react.all(n => n.props?.className?.includes('dwb-rules-allow') && n.type === 'article')
    .map(n => textOf(n).includes('/work/')), [true, true])
})

test('审批规则页同时挂两份（插件页的配置页和设置页）：菜单登记不重名，菜单项只作用在打开它的那一份', async () => {
  const posts = [], entries = new Map(), opened = []
  const contextMenus = {
    register(entry) {
      // 和 DSH 一样：同一个目标下 id 重复时抛错。
      if (entries.has(entry.id)) throw new Error('Duplicate menu contribution: ' + entry.target + '/' + entry.id)
      entries.set(entry.id, entry)
      return () => entries.delete(entry.id)
    },
    open(target) { opened.push(target) },
  }
  const client = loadClient(CLIENT, {
    fetch: async (url, init = {}) => {
      if (url.includes('.explanation')) return json({ level: 'off', locale: 'zh' })
      if (url.includes('.sessions')) return json({ revision: 0, ruleRevision: 1, entries: [] })
      if (url.includes('.change')) posts.push(JSON.parse(init.body))
      return json({ revision: 1, rules: [{ id: 'r', enabled: true, pattern: { fixed: [], optional: [] }, cwd: '/work' }] })
    },
  })
  const { react } = client
  const app = { t: k => k, ctx: { contextMenus } }
  const panel = client.get('ApprovalRulesPanel')
  react.mount(react.React.createElement(react.React.Fragment, null,
    react.React.createElement(panel, { app, close() {}, key: 'plugins' }),
    react.React.createElement(panel, { app, close() {}, key: 'settings' })))
  await react.settle()
  const rows = react.all(n => n.type === 'article')
  assert.equal(rows.length, 2)
  for (const row of rows) react.fire(row, 'onContextMenu', { preventDefault() {}, stopPropagation() {}, currentTarget: { focus() {}, getBoundingClientRect: () => ({ left: 0, bottom: 0 }) } })
  assert.equal(opened.length, 2)
  for (const target of opened) {
    const items = [...entries.values()].map(entry => entry.resolve(target.value)).filter(list => list.length)
    assert.equal(items.length, 1, '只有一份响应自己打开的菜单')
  }
})
