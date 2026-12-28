/**
 * “审批规则”页（ApprovalRulesPanel）：在替身 React 里跑构建好的 lib/client.js，宿主按路径回答。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { loadClient, textOf } from './react-harness.mjs'
import { commandScope } from '../lib/approval-session-scope.js'
import { parseApprovalRulesConfig } from '../lib/approval-rules-state.js'

const CLIENT = new URL('../lib/client.js', import.meta.url)
const json = value => Response.json(value)

test('审批规则的中英文介绍和页面写明默认何时询问、人工询问及两种许可的范围', () => {
  const client = loadClient(CLIENT)
  for (const [lang, metaTerms, pageTerms] of [
    ['zh', [/当前会话内允许/, /审批规则/, /bash/, /项目/, /macOS 或 Linux/],
      [/默认在沙箱中直接运行命令，放宽权限时才请求审批/, /人工审批/, /当前会话内允许/, /审批规则/, /bash/, /项目/]],
    ['en', [/Allow in this session/i, /approval rule/i, /bash/, /project/i, /macOS or Linux/],
      [/by default, DSH runs commands in a sandbox without asking/i, /manual approval/i, /bash/, /session/i, /approval rule/i, /project/i]],
  ]) {
    const { meta } = JSON.parse(readFileSync(new URL('../locale/approval-rules/' + lang + '.json', import.meta.url)))
    const page = client.get('RULES_' + lang.toUpperCase())['rules.limit']
    for (const term of metaTerms) assert.match(meta.description, term)
    for (const term of pageTerms) assert.match(page, term)
  }
})

test('空白会话暂用标准模式时提示默认模式不可用，重新启用、切换模式或开始会话后移除提示', async () => {
  const client = loadClient(CLIENT)
  const { react } = client
  const row = { blank: true, projectionValues: { agentPreset: 'standard' } }
  const value = { selectedDefault: 'dsh-workbench-coding' }
  const subscribe = () => () => {}
  let enabled = false
  const app = {
    ctx: {
      sessions: { list: { subscribe, getSnapshot: () => ({ byId: { s: row } }) } },
      configForms: { get: () => ({ subscribe, getSnapshot: () => ({ status: 'ready', value }) }) },
      remote: { agentPresets: { list: async () => ({ ok: true, value: { presets: [{ id: 'standard' }] } }) } },
    },
    store: { subscribe, has: () => enabled }, t: key => client.get('RULES_ZH')[key],
  }
  const banner = async () => {
    react.mount(react.React.createElement(client.get('PresetFallbackNotice'), { app, sessionId: 's' }))
    await react.settle()
    return react.all(n => n.props.role === 'status').map(textOf).join('')
  }
  assert.match(await banner(), /默认模式.*不可用.*标准模式/)
  enabled = true
  assert.equal(await banner(), '')
  enabled = false
  value.selectedDefault = 'other'
  assert.equal(await banner(), '')
  value.selectedDefault = 'dsh-workbench-full'
  assert.match(await banner(), /标准模式/)
  row.projectionValues.agentPreset = 'ptc'
  assert.equal(await banner(), '')
  row.projectionValues.agentPreset = 'standard'
  row.blank = false
  assert.equal(await banner(), '')
})

test('永久规则可按调用名和程序路径搜索，未记录调用名的旧规则仍显示原路径', async () => {
  const rules = ['view', 'vim', undefined].map((invocation, i) => ({
    id: String(i), enabled: true, invocation, executable: '/usr/bin/vim',
    projectPath: '/work', cwd: '/work', sandboxMode: 'read-only',
    pattern: { fixed: ['README.md'], optional: [] },
  }))
  const client = loadClient(CLIENT, {
    fetch: async url => url.endsWith('.sessions') ? json({ entries: [] })
      : url.endsWith('.explanation') ? json({ level: 'off' }) : json({ revision: 1, rules }),
  })
  const { react } = client
  const app = { t: key => key, ctx: { contextMenus: { register() {} } } }
  react.mount(react.React.createElement(client.get('ApprovalRulesPanel'), { app }))
  await react.settle()
  const rows = () => react.all(n => n.type === 'article').map(textOf)
  const all = rows()
  assert.equal(all.length, 3)
  for (const row of all) assert.ok(row.includes('/usr/bin/vim'), row)
  assert.ok(all[0].includes('view README.md'), all[0])
  assert.ok(all[1].includes('vim README.md'), all[1])
  assert.ok(all[2].includes('/usr/bin/vim README.md'), all[2])
  const search = async value => {
    react.fire(react.one(n => n.props.className === 'dwb-rules-search'), 'onChange', { target: { value } })
    await react.settle()
    return rows()
  }
  assert.deepEqual(await search('VIEW'), [all[0]])
  assert.deepEqual(await search('view README.md'), [all[0]])
  assert.deepEqual(await search('/usr/bin/vim'), all)
})

test('破坏性旧规则显示逐次审批的原因，保留停用和移除操作，停用后不提供启用', async () => {
  for (const [lang, reason] of [['ZH', /删除或强制覆盖/], ['EN', /delete or force-overwrite/]]) {
    const rule = { id: 'r', enabled: true, blockedReason: 'destructive', executable: '/bin/rm', pattern: { fixed: ['fixture'], optional: [] } }
    let menu
    const client = loadClient(CLIENT, {
      fetch: async url => {
        if (url.includes('.explanation')) return json({ level: 'off' })
        if (url.includes('.sessions')) return json({ entries: [] })
        if (url.includes('.change')) rule.enabled = false
        return json({ revision: 1, rules: [rule] })
      },
    })
    const t = key => client.get('RULES_' + lang)[key] ?? client.get('APCARD_' + lang)[key]
    const { react } = client
    const app = { t, ctx: { contextMenus: { register(entry) { menu = entry } } } }
    react.mount(react.React.createElement(client.get('ApprovalRulesPanel'), { app }))
    await react.settle()
    const row = () => textOf(react.one(node => node.type === 'article'))
    assert.match(row(), reason)
    assert.ok(!row().includes(t('rules.enabled')))
    const actions = () => menu.resolve({ owner: menu.id, id: 'r' })
    assert.deepEqual(actions().map(item => item.label), [t('rules.disable'), t('rules.remove')])
    await actions()[0].run()
    await react.settle()
    assert.match(row(), reason)
    assert.ok(row().includes(t('rules.disabled')))
    assert.deepEqual(actions().map(item => item.label), [t('rules.remove')])
  }
})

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

test('保存审批规则时不能取消、重复提交或切换许可，失败后可取消或重试', async () => {
  const entries = ['a', 'b'].map(id => ({
    id, sessionId: 's', createdAt: 1, promotionIssue: null,
    scope: { toolName: 'bash', cwd: '/work', sandboxMode: 'read-only', target: { kind: 'exact', command: 'echo ' + id } },
    proposal: { command: 'echo ' + id, pattern: { fixed: [id], required: [], offered: [] } },
  }))
  const submissions = []
  const client = loadClient(CLIENT, {
    fetch: async (url, init) => {
      if (url.includes('.explanation')) return json({ level: 'off' })
      if (url.includes('.sessions')) return json({ entries, ruleRevision: 0, revision: 1 })
      if (url.includes('.promote')) {
        const save = Promise.withResolvers()
        submissions.push({ ...save, id: JSON.parse(init.body).id })
        return save.promise
      }
      return json({ revision: 0, rules: [] })
    },
  })
  const { react } = client
  const app = { t: k => k, clock: k => k, ctx: { contextMenus: { register() {} } } }
  const button = (label, index = 0) => react.all(n => n.type === 'button' && textOf(n) === label)[index]
  const dialog = () => react.one(n => n.type === 'dialog')
  react.mount(react.React.createElement(client.get('ApprovalRulesPanel'), { app }))
  await react.settle()
  react.fire(button('rules.promote.open'), 'onClick')
  await react.settle()
  const submit = button('rules.promote.confirm')
  const firstDialog = react.instancesOf(client.get('RulesPromoteDialog'))[0].props
  react.fire(submit, 'onClick')
  react.fire(submit, 'onClick')
  await react.settle()
  assert.equal(button('rules.cancel').props.disabled, true)
  assert.equal(button('form.saving').props.disabled, true)
  assert.equal(react.fire(dialog(), 'onKeyDown', { key: 'Escape' }).defaultPrevented, true)
  assert.equal(react.fire(dialog(), 'onCancel').defaultPrevented, true)
  react.fire(button('rules.promote.open', 1), 'onClick')
  await react.settle()
  assert.ok(textOf(dialog()).includes('echo ' + submissions[0].id))
  assert.equal(submissions.length, 1)
  submissions[0].resolve(Response.json({ error: { code: 'state-changed' } }, { status: 409 }))
  await react.settle()
  assert.match(textOf(dialog()), /rules.state-changed/)
  assert.equal(button('rules.promote.confirm').props.disabled, false)
  react.fire(button('rules.cancel'), 'onClick')
  await react.settle()
  assert.equal(react.all(n => n.type === 'dialog').length, 0)
  react.fire(button('rules.promote.open', 1), 'onClick')
  await react.settle()
  firstDialog.onSaved()
  await react.settle()
  react.fire(button('rules.promote.confirm'), 'onClick')
  await react.settle()
  assert.notEqual(submissions[1].id, submissions[0].id)
  submissions[1].resolve(json({ saved: true }))
  await react.settle()
  assert.equal(react.all(n => n.type === 'dialog').length, 0)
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
