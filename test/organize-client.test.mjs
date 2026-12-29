/** organize 客户端的测试：纯函数（分组、筛选、批量、时间、菜单动作）、数据层、applyOrganize 的注册和撤销。 */
import { createWindow, loadClient, textOf } from './react-harness.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyOrganize, createOrganizeStore, groupByDate, groupByLabel, organizeCounts, organizeDefaultClientState,
  organizeAttentionRows, organizeMenuActions, organizeRenameProblem, organizeRows, organizeWaitingCount,
  organizeRunningFlags, organizeTimeParts, organizeWorkbenchKind, organizeVisible,
  organizePanelDotKind,
} from '../src/client/organize.js'
import { defaultOrganizeState, parseOrganizeState } from '../lib/organize-state.js'
import { listedSessions, mainViewSessionId, sessionStatusKey, sessionWorkspaceName } from '../src/client/features.js'

// ---------- 「会话」页列表、筛选、分组 ----------

/** 照列表快照条目的真实字段形状造一条。 */
function entry(id, over = {}) {
  return { id, displayTitle: id, running: false, blank: false, updatedAt: 0, cwd: '/w/x', ...over }
}

/** 照 SessionListState 的形状造快照。 */
const list = (...entries) => ({ ids: entries.map(item => item.id), byId: Object.fromEntries(entries.map(item => [item.id, item])) })

test('工作区目录名：取最后一段，`/` 和 `\\` 都算分隔，尾部分隔符丢掉', () => {
  assert.equal(sessionWorkspaceName('/Users/u/work/写作'), '写作')
  assert.equal(sessionWorkspaceName('C:\\x\\api-docs'), 'api-docs')
  assert.equal(sessionWorkspaceName('/w/x/'), 'x')
  assert.equal(sessionWorkspaceName('单段'), '单段')
  assert.equal(sessionWorkspaceName(undefined), '')
  assert.equal(sessionWorkspaceName(''), '')
})

test('主对话区的会话：retainedBy.mainView 计数大于 0 的那个', () => {
  const byId = {
    a: { id: 'a', retainedBy: {} },
    b: { id: 'b', retainedBy: { mainView: 2 } },
    c: { id: 'c' },
  }
  assert.equal(mainViewSessionId(byId), 'b')
  assert.equal(mainViewSessionId({ a: { id: 'a', retainedBy: { mainView: 0 } } }), undefined)
  assert.equal(mainViewSessionId({}), undefined)
  assert.equal(mainViewSessionId(undefined), undefined)
})

test('会话列表候选：排除当前、已归档、子智能体和空白会话，按活动时间排序', () => {
  const snapshot = list(
    entry('current'),
    entry('archived'),
    entry('sub', { origin: 'subagent' }),
    entry('side', { origin: 'side' }),
    entry('blank', { blank: true }),
    entry('old', { updatedAt: 1 }),
    entry('new', { updatedAt: 9 }),
    entry('mid-b', { updatedAt: 5 }),
    entry('mid-a', { updatedAt: 5 }),
  )
  const ids = listedSessions(snapshot, { currentId: 'current', archivedIds: ['archived'] }).map(item => item.id)
  assert.deepEqual(ids, ['new', 'mid-a', 'mid-b', 'old'])
  assert.deepEqual(
    listedSessions(snapshot, { currentId: 'current', archivedIds: new Set(['archived']) }).map(item => item.id),
    ids,
  )
  assert.deepEqual(listedSessions(undefined, {}), [])
  assert.deepEqual(listedSessions({ byId: undefined }, {}), [])
})

test('会话列表搜索：按标题和工作区目录名过滤，不分大小写并忽略首尾空白', () => {
  const snapshot = list(
    entry('login', { displayTitle: '登录页校验', cwd: '/work/web-app' }),
    entry('doc', { displayTitle: '接口文档整理', cwd: '/work/api-docs' }),
    entry('weekly', { displayTitle: '周报草稿', cwd: '/work/默认工作区' }),
    entry('nocwd', { displayTitle: '没有目录的会话', cwd: undefined }),
  )
  assert.deepEqual(listedSessions(snapshot, { query: '登录' }).map(item => item.id), ['login'])
  assert.deepEqual(listedSessions(snapshot, { query: 'API-DOCS' }).map(item => item.id), ['doc'])
  assert.deepEqual(listedSessions(snapshot, { query: '  周报 ' }).map(item => item.id), ['weekly'])
  assert.deepEqual(listedSessions(snapshot, { query: '没有目录' }).map(item => item.id), ['nocwd'])
  assert.deepEqual(listedSessions(snapshot, { query: '不存在的会话' }), [])
})

test('会话状态词：等待类优先于运行中，已完成不写', () => {
  assert.equal(sessionStatusKey(entry('s'), { pendingInteraction: { kind: 'approval' } }), 'session.status.approval')
  assert.equal(sessionStatusKey(entry('s'), { pendingInteraction: { kind: 'plan-review' } }), 'session.status.planReview')
  assert.equal(sessionStatusKey(entry('s'), { pendingInteraction: { kind: 'question' } }), 'session.status.question')
  assert.equal(sessionStatusKey(entry('s'), { running: true, pendingInteraction: { kind: 'approval' } }), 'session.status.approval')
  assert.equal(sessionStatusKey(entry('s'), { running: true }), 'session.status.running')
  assert.equal(sessionStatusKey(entry('s', { running: true }), undefined), 'session.status.running')
  assert.equal(sessionStatusKey(entry('s', { running: true }), { running: false }), undefined)
  assert.equal(sessionStatusKey(entry('s'), undefined), undefined)
  assert.equal(sessionStatusKey(entry('s'), { pendingInteraction: { kind: 'mystery' }, running: false }), undefined)
})

test('行对象并上标签和未读；筛选和计数一起算', () => {
  const rows = organizeRows([entry('a'), entry('b'), entry('c')], {
    assignments: { a: 'red', b: 'blue' },
    unread: ['b'],
  }, new Map([['b', { completionUnread: true }]]))
  assert.deepEqual(rows.map(row => [row.id, row.labelId, row.unread]), [['a', 'red', false], ['b', 'blue', true], ['c', null, false]])
  // 全部。
  assert.equal(organizeVisible(rows).length, 3)
  // 按标签。
  assert.deepEqual(organizeVisible(rows, { filter: { kind: 'label', labelId: 'red' } }).map(row => row.id), ['a'])
  // 未读、无标签。
  assert.deepEqual(organizeVisible(rows, { filter: { kind: 'unread' } }).map(row => row.id), ['b'])
  assert.deepEqual(organizeVisible(rows, { filter: { kind: 'none' } }).map(row => row.id), ['c'])
  // 搜索和 chip 叠着筛；计数按搜索后的集合算。
  assert.deepEqual(organizeVisible(rows, { query: 'b', filter: { kind: 'none' } }).map(row => row.id), [])
  const counts = organizeCounts(organizeVisible(rows, { query: 'a' }).concat(organizeVisible(rows, { query: 'b' })))
  assert.deepEqual(counts, { all: 2, unread: 1, none: 0, red: 1, orange: 0, yellow: 0, green: 0, blue: 1, purple: 0 })
})

test('八种工作台补点情况尊重官方状态先后', () => {
  const emptyChildren = []
  const noStatuses = new Map()
  const cases = [
    ['待回答且未读仍补黄', { waiting: { kind: 'question' } }, { completionUnread: true }, 'warning'],
    ['待回答且已读补黄', { waiting: { kind: 'question' } }, undefined, 'warning'],
    ['未完成补黄', { incomplete: { pending: true } }, undefined, 'warning'],
    ['手动停止且未读把绿变红', { interrupted: { kind: 'stopped' } }, { completionUnread: true }, 'error'],
    ['手动停止且已读补红', { interrupted: { kind: 'stopped' } }, { completionUnread: false }, 'error'],
    ['宿主退出补红', { interrupted: { kind: 'host-exit' } }, undefined, 'error'],
    ['已读错误仍补红', { interrupted: { kind: 'error' } }, { completionFailed: true, completionUnread: false }, 'error'],
    ['普通未读保留官方绿', {}, { completionUnread: true }, undefined],
  ]
  for (const [name, state, official, expected] of cases) {
    assert.equal(organizeWorkbenchKind(state, official, { running: false }, emptyChildren, noStatuses), expected, name)
  }
  assert.equal(organizeWorkbenchKind({ interrupted: { kind: 'stopped' } }, { pendingInteraction: { kind: 'approval' } }, { running: false }, emptyChildren, noStatuses), undefined)
  assert.equal(organizeWorkbenchKind({ incomplete: { pending: true } }, { running: true }, { running: true }, emptyChildren, noStatuses), undefined)
  assert.equal(organizeWorkbenchKind({ incomplete: { pending: true } }, undefined, { running: false }, [{ running: true }], noStatuses), undefined)
  assert.equal(organizeWorkbenchKind({ interrupted: { kind: 'host-exit' } }, undefined, { running: false }, emptyChildren, noStatuses, true), undefined)
})

test('面板圆点与侧栏共用状态优先级，子智能体状态读会话列表', () => {
  const childCatalog = [{ id: 'child', mode: 'task', createdAt: 0 }]
  const sessionById = { child: entry('child', { running: true }) }
  const statuses = new Map([
    ['approval', { pendingInteraction: { kind: 'approval' }, completionUnread: true }],
    ['running', { running: true, completionUnread: true }],
    ['error', { completionFailed: true, completionUnread: true }],
    ['stopped', { completionUnread: true }],
    ['unread', { completionUnread: true }],
  ])
  assert.equal(organizePanelDotKind({}, statuses.get('approval'), entry('approval'), [], statuses), 'warning')
  assert.equal(organizePanelDotKind({}, statuses.get('running'), entry('running'), [], statuses), 'running')
  assert.equal(organizePanelDotKind({}, statuses.get('child'), entry('child'), childCatalog, statuses, false, false, sessionById), 'running')
  assert.equal(organizePanelDotKind({}, statuses.get('error'), entry('error'), [], statuses), 'error')
  assert.equal(organizePanelDotKind({ interrupted: { kind: 'stopped' } }, statuses.get('stopped'), entry('stopped'), [], statuses), 'error')
  assert.equal(organizePanelDotKind({ waiting: { kind: 'question' } }, {}, entry('waiting'), [], statuses), 'warning')
  assert.equal(organizePanelDotKind({ incomplete: { pending: true } }, {}, entry('incomplete'), [], statuses), 'warning')
  const both = { interrupted: { kind: 'stopped' }, incomplete: { pending: true } }
  for (const kind of [organizeWorkbenchKind, organizePanelDotKind]) {
    assert.equal(kind(both, statuses.get('unread'), entry('unread'), [], statuses), 'error')
  }
  assert.equal(organizePanelDotKind({}, statuses.get('unread'), entry('unread'), [], statuses), 'unread')
  assert.equal(organizePanelDotKind({}, {}, entry('idle'), [], statuses), undefined)
})

test('等待和中断筛选分别涵盖全部黄色点和红色点', () => {
  const rows = organizeRows(
    ['approval', 'question', 'plan', 'incomplete', 'error', 'stopped', 'unread'].map(id => entry(id)),
    organizeDefaultClientState(),
    new Map([
      ['approval', { pendingInteraction: { kind: 'approval' }, completionUnread: true }],
      ['question', { pendingInteraction: { kind: 'question' } }],
      ['plan', { pendingInteraction: { kind: 'plan-review' } }],
      ['error', { completionFailed: true, completionUnread: true }],
      ['unread', { completionUnread: true }],
    ]),
    {
      question: { waiting: { kind: 'question' } },
      incomplete: { incomplete: { pending: true } },
      stopped: { interrupted: { kind: 'stopped' } },
    },
  )
  assert.deepEqual(organizeVisible(rows, { filter: { kind: 'waiting' } }).map(row => row.id), ['approval', 'question', 'plan', 'incomplete'])
  assert.deepEqual(organizeVisible(rows, { filter: { kind: 'interrupted' } }).map(row => row.id), ['error', 'stopped'])
  assert.deepEqual(organizeVisible(rows, { filter: { kind: 'unread' } }).map(row => row.id), ['approval', 'error', 'unread'])
})

test('会话面板行首点、运行与错误签及状态筛选和侧栏一致', async t => {
  const state = organizeDefaultClientState()
  state.assignments = { label: 'red' }
  const workbench = {
    waiting: { waiting: { kind: 'question', question: '请确认问题' } },
    incomplete: { incomplete: { pending: true } },
    interrupted: { interrupted: { kind: 'stopped', reason: { code: 'manual-stop' } } },
    child: { interrupted: { kind: 'stopped' }, incomplete: { pending: true } },
  }
  const official = new Map([
    ['approval', { pendingInteraction: { kind: 'approval' }, completionUnread: true }],
    ['running', { running: true }],
    ['child', { running: false }],
    ['error', { completionFailed: true, completionUnread: true }],
    ['unread', { completionUnread: true }],
  ])
  const sessionList = list(
    entry('approval'), entry('running'), entry('child'), entry('error'), entry('interrupted'),
    entry('waiting'), entry('incomplete'), entry('unread'), entry('label'), entry('empty'),
  )
  sessionList.projectionsBySession = {
    child: { values: { subagentCatalog: [{ id: 'child-agent', mode: 'task', createdAt: 0 }] } },
  }
  sessionList.byId['child-agent'] = entry('child-agent', { running: true })
  const { ctx } = fakeCtx()
  const client = loadClient(new URL('../lib/client.js', import.meta.url), {
    fetch: async path => String(path).includes('session-status')
      ? Response.json({ ok: true, state: { sessions: workbench } })
      : Response.json({ ok: true, state }),
  })
  const dispose = client.get('applyOrganize')({ ctx, t: key => key })
  t.after(() => { client.react.unmount(); dispose() })
  const View = client.get('OrganizePage')
  client.react.mount(client.react.React.createElement(View, {
    useSessions: select => select(sessionList),
    useSessionStatus: select => select(official),
    useWorkspaces: select => select({ archivedSessionIds: [] }),
  }))
  await client.react.settle()
  await new Promise(resolve => setImmediate(resolve))
  const rows = () => client.react.all(node => node.props.className === 'dwb-og-row')
  const rowFor = id => rows().find(row => textOf(row.children[2]) === id)
  const dotFor = id => rowFor(id)?.children[1]?.children?.[0]
  const cssDotKind = id => dotFor(id)?.props?.className

  assert.match(cssDotKind('approval'), /dwb-og-row-dot-warning/u)
  assert.equal(dotFor('running')?.type, 'ui.StateDot')
  assert.equal(dotFor('running')?.props?.state, 'ongoing')
  assert.equal(dotFor('child')?.type, 'ui.StateDot')
  assert.equal(dotFor('child')?.props?.state, 'ongoing')
  assert.match(cssDotKind('error'), /dwb-og-row-dot-error/u)
  assert.match(cssDotKind('interrupted'), /dwb-og-row-dot-error/u)
  assert.match(cssDotKind('waiting'), /dwb-og-row-dot-warning/u)
  assert.match(cssDotKind('incomplete'), /dwb-og-row-dot-warning/u)
  assert.match(cssDotKind('unread'), /dwb-og-row-dot-unread/u)
  assert.equal(dotFor('empty'), undefined)
  assert.equal(dotFor('label')?.props?.className, 'dwb-og-dot')

  const tags = id => rowFor(id).children[4].children.map(tag => textOf(tag))
  // 子项运行时父项仍有中断签，但只将最终为红点的会话计入中断筛选。
  assert.deepEqual(tags('child'), ['session.status.running', 'organize.status.interrupted', 'organize.status.incomplete'])
  assert.deepEqual(tags('error'), ['organize.status.officialError', 'organize.unread'])

  const filters = [
    ['organize.status.waiting', ['approval', 'incomplete', 'waiting']],
    ['organize.status.interrupted', ['error', 'interrupted']],
    ['organize.unread', ['approval', 'error', 'unread']],
  ]
  for (const [label, expected] of filters) {
    const button = client.react.one(node => node.type === 'button' && textOf(node).startsWith(label))
    client.react.fire(button, 'onClick')
    await client.react.settle()
    const titles = rows().map(row => textOf(row.children[2]))
    assert.deepEqual(new Set(titles), new Set(expected))
  }
})

test('实际行首点将已读错误标红并将纯未完成标黄', async t => {
  const client = loadClient(new URL('../lib/client.js', import.meta.url), {
    fetch: async path => String(path).includes('session-status')
      ? Response.json({
        ok: true,
        state: { sessions: {
          errorRead: { interrupted: { kind: 'error' } },
          incomplete: { incomplete: { pending: true } },
        } },
      })
      : Response.json({ ok: true, state: organizeDefaultClientState() }),
  })
  const { ctx } = fakeCtx()
  const official = new Map([
    ['errorRead', { completionFailed: true, completionUnread: false }],
    ['incomplete', { completionFailed: false, completionUnread: false }],
  ])
  ctx.sessions.list.getSnapshot = () => ({
    byId: { errorRead: entry('errorRead'), incomplete: entry('incomplete') },
    projectionsBySession: {},
  })
  ctx.sessions.list.subscribe = () => () => {}
  ctx.uiSession = { sessionStatus: { getSnapshot: () => official, subscribe: () => () => {} } }
  const dispose = client.get('applyOrganize')({ ctx, t: key => key })
  t.after(() => { client.react.unmount(); dispose() })
  const Lead = client.get('OrganizeRowDot')
  client.react.mount(client.react.React.createElement(client.react.React.Fragment, null,
    client.react.React.createElement(Lead, { sessionId: 'errorRead' }),
    client.react.React.createElement(Lead, { sessionId: 'incomplete' })))
  await client.react.settle()
  assert.equal(client.react.all(item => item.props.className === 'dwb-og-row-dot dwb-og-row-dot-error').length, 1)
  assert.equal(client.react.all(item => item.props.className === 'dwb-og-row-dot dwb-og-row-dot-warning').length, 1)
})

test('悬停状态块的点列和标题行高度', () => {
  const client = loadClient(new URL('../lib/client.js', import.meta.url))
  const css = client.get('ORGANIZE_CSS')
  assert.match(css, /\.dwb-og-status-block\{[^}]*grid-template-columns:10px minmax\(0,1fr\) auto;[^}]*align-items:center;[^}]*line-height:20px/)
  assert.match(css, /\.dwb-og-status-detail\{[^}]*line-height:16px/)
  assert.match(css, /\.dwb-og-status-extra\{[^}]*line-height:16px/)
})

test('行首插槽实际绘制工作台点并为同时未读的官方绿点提供单行标记', async t => {
  const status = { interrupted: { kind: 'stopped', reason: { code: 'manual-stop' } } }
  const client = loadClient(new URL('../lib/client.js', import.meta.url), {
    fetch: async path => String(path).includes('session-status')
      ? Response.json({ ok: true, state: { sessions: { s: status } } })
      : Response.json({ ok: true, state: organizeDefaultClientState() }),
  })
  const { ctx } = fakeCtx()
  const official = new Map([['s', { completionUnread: true }]])
  ctx.sessions.list.getSnapshot = () => ({ byId: { s: entry('s') }, projectionsBySession: {} })
  ctx.sessions.list.subscribe = () => () => {}
  ctx.uiSession = { sessionStatus: { getSnapshot: () => official, subscribe: () => () => {} } }
  const dispose = client.get('applyOrganize')({ ctx, t: key => key })
  t.after(() => { client.react.unmount(); dispose() })
  const Lead = client.get('OrganizeRowDot')
  const StateMarker = client.get('OrganizeRowStateMarker')
  assert.equal(typeof Lead, 'function')
  assert.equal(typeof StateMarker, 'function')
  const node = client.react.React.createElement(client.react.React.Fragment, null,
    client.react.React.createElement(Lead, { sessionId: 's' }),
    client.react.React.createElement(StateMarker, { sessionId: 's' }))
  client.react.mount(node)
  await client.react.settle()
  assert.equal(client.react.all(item => item.props.className === 'dwb-og-state-lead').length, 1)
  assert.equal(client.react.all(item => item.props.className === 'dwb-og-row-dot dwb-og-row-dot-error').length, 1)
  assert.equal(client.react.all(item => item.props.className === 'dwb-og-row-state' && item.props['data-dwb-og-kind'] === 'error').length, 1)
})

test('子智能体和主会话运行状态在官方状态缺值时回退到会话列表', () => {
  assert.deepEqual(organizeRunningFlags(undefined, { running: true }, [], new Map()), { primary: true, child: false })
  assert.deepEqual(organizeRunningFlags({ running: false }, { running: false }, [{ id: 'child', mode: 'task', createdAt: 0 }], new Map(), { child: { running: true } }), { primary: false, child: true })
})

test('实际行首插槽用列表里的子智能体 running 兜底并隐藏工作台状态点', async t => {
  const client = loadClient(new URL('../lib/client.js', import.meta.url), {
    fetch: async path => String(path).includes('session-status')
      ? Response.json({ ok: true, state: { sessions: { parent: { incomplete: { pending: true } } } } })
      : Response.json({ ok: true, state: organizeDefaultClientState() }),
  })
  const { ctx } = fakeCtx()
  const official = new Map([['parent', { running: false }]])
  ctx.sessions.list.getSnapshot = () => ({
    byId: { parent: entry('parent'), child: entry('child', { running: true }) },
    projectionsBySession: { parent: { values: { subagentCatalog: [{ id: 'child', mode: 'task', createdAt: 0 }] } } },
  })
  ctx.sessions.list.subscribe = () => () => {}
  ctx.uiSession = { sessionStatus: { getSnapshot: () => official, subscribe: () => () => {} } }
  const dispose = client.get('applyOrganize')({ ctx, t: key => key })
  t.after(() => { client.react.unmount(); dispose() })
  const node = client.react.React.createElement(client.get('OrganizeRowDot'), { sessionId: 'parent' })
  client.react.mount(node)
  await client.react.settle()
  assert.equal(client.react.all(item => item.props.className?.startsWith('dwb-og-row-dot')).length, 0)
})

test('普通轮次只刷新一次工作台状态，时间更新不重读', async t => {
  const { ctx } = fakeCtx()
  let listListener
  let statusListener
  let sessions = { byId: { s: entry('s') }, archivedSessionIds: [] }
  let official = new Map([['s', { running: false, completionUnread: false, completionFailed: false }]])
  const reads = []
  ctx.sessions.list.getSnapshot = () => sessions
  ctx.sessions.list.subscribe = listener => { listListener = listener; return () => {} }
  ctx.uiSession = { sessionStatus: {
    getSnapshot: () => official,
    subscribe: listener => { statusListener = listener; return () => {} },
  } }
  const client = loadClient(new URL('../lib/client.js', import.meta.url), {
    fetch: async path => {
      reads.push(String(path))
      return String(path).includes('session-status')
        ? Response.json({ ok: true, state: { sessions: {} } })
        : Response.json({ ok: true, state: organizeDefaultClientState() })
    },
  })
  const dispose = client.get('applyOrganize')({ ctx, t: key => key })
  t.after(() => { client.react.unmount(); dispose() })
  const statusReads = () => reads.filter(path => path.includes('session-status')).length
  await new Promise(resolve => setTimeout(resolve, 20))
  const initialReads = statusReads()
  assert.ok(initialReads > 0)

  sessions = { byId: { s: entry('s', { updatedAt: 10 }) }, archivedSessionIds: [] }
  listListener()
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(statusReads(), initialReads)

  sessions = { byId: { s: entry('s', { updatedAt: 20 }) }, archivedSessionIds: [] }
  listListener()
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(statusReads(), initialReads)

  sessions = { byId: { s: entry('s', { running: true, updatedAt: 30 }) }, archivedSessionIds: [] }
  listListener()
  await new Promise(resolve => setTimeout(resolve, 40))
  official = new Map([['s', { running: true, completionUnread: false, completionFailed: false }]])
  statusListener()
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(statusReads(), initialReads)

  sessions = { byId: { s: entry('s', { running: false, updatedAt: 40 }) }, archivedSessionIds: [] }
  listListener()
  await new Promise(resolve => setTimeout(resolve, 40))
  official = new Map([['s', { running: false, completionUnread: true, completionFailed: false }]])
  statusListener()
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.equal(statusReads(), initialReads + 1)
})

async function holdFirstStatusRead(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { ctx } = fakeCtx()
  const listListeners = new Set()
  const statusListeners = new Set()
  let sessions = list(entry('s'))
  let official = new Map([['s', { running: false, completionUnread: false, completionFailed: false }]])
  const initialStatus = Promise.withResolvers()
  let statusRequests = 0
  ctx.sessions.list.getSnapshot = () => sessions
  ctx.sessions.list.subscribe = listener => { listListeners.add(listener); return () => listListeners.delete(listener) }
  ctx.uiSession = { sessionStatus: {
    getSnapshot: () => official,
    subscribe: listener => { statusListeners.add(listener); return () => statusListeners.delete(listener) },
  } }
  const client = loadClient(new URL('../lib/client.js', import.meta.url), {
    fetch: async path => {
      if (String(path).includes('session-status')) {
        statusRequests += 1
        const sessions = statusRequests === 1 ? {} : { s: { incomplete: { pending: true } } }
        if (statusRequests === 1) await initialStatus.promise
        return Response.json({ ok: true, state: { sessions } })
      }
      return Response.json({ ok: true, state: organizeDefaultClientState() })
    },
  })
  const dispose = client.get('applyOrganize')({ ctx, t: key => key })
  t.after(() => { client.react.unmount(); dispose() })
  client.react.mount(client.react.React.createElement(client.get('OrganizeRowDot'), { sessionId: 's' }))
  await client.react.settle()
  const warningDots = () => client.react.all(node => node.props.className === 'dwb-og-row-dot dwb-og-row-dot-warning').length
  assert.equal(statusRequests, 1)
  assert.equal(warningDots(), 0)
  return {
    update(running, pendingInteraction, notify = true) {
      sessions = list(entry('s', { running }))
      if (notify) for (const listener of listListeners) listener()
      official = new Map([['s', { running, pendingInteraction, completionUnread: false, completionFailed: false }]])
      if (notify) for (const listener of statusListeners) listener()
    },
    async release(afterResponse) {
      assert.equal(statusRequests, 1)
      initialStatus.resolve()
      await client.react.settle()
      t.mock.timers.tick(300)
      afterResponse?.()
      await client.react.settle()
      assert.deepEqual({ requests: statusRequests, yellow: warningDots() }, { requests: 2, yellow: 1 })
    },
    async checkIdle() {
      t.mock.timers.tick(1000)
      await client.react.settle()
      assert.equal(statusRequests, 2)
    },
  }
}

test('轮次在旧响应前已通知结束，合并计时器先到仍补读一次并画出黄点', async t => {
  const read = await holdFirstStatusRead(t)
  read.update(true)
  read.update(false)
  t.mock.timers.tick(780)
  await read.release()
  await read.checkIdle()
})

test('结束快照先于订阅通知到达，旧响应返回时仍能发现轮次结束', async t => {
  const read = await holdFirstStatusRead(t)
  read.update(true)
  read.update(false, undefined, false)
  await read.release(() => read.update(false))
  await read.checkIdle()
})

test('一次读取期间连续变化只补读一次，之后相同的通知不再重读', async t => {
  const read = await holdFirstStatusRead(t)
  for (let i = 0; i < 20; i++) {
    read.update(false, { kind: i % 2 ? 'approval' : 'question' })
    t.mock.timers.tick(56)
  }
  read.update(false)
  t.mock.timers.tick(300)
  await read.release()
  for (let i = 0; i < 100; i++) read.update(false)
  await read.checkIdle()
})

test('等待筛选包含只有未完成标志的会话', () => {
  const rows = organizeRows([{ id: 'unfinished' }], organizeDefaultClientState(), new Map(), {
    unfinished: { incomplete: { pending: true } },
  })
  assert.deepEqual(organizeVisible(rows, { filter: { kind: 'waiting' } }).map(row => row.id), ['unfinished'])
})

test('待处理筛选合并黄色状态与官方等待，并把未列入会话页的子智能体加入结果', () => {
  const sessions = [entry('parent'), entry('yellow', { waiting: true })]
  const attention = [
    { id: 'parent', kind: 'question', title: 'parent', cwd: '/w/project', child: false, receivedAt: 100 },
    { id: 'child-agent', kind: 'approval', title: 'Child task', cwd: '/w/project', child: true, parentId: 'parent', receivedAt: null },
  ]
  const rows = organizeAttentionRows(sessions, attention, { childTitle: 'Subagent request' })
  const filtered = organizeVisible(rows, { filter: { kind: 'waiting' }, attentionIds: new Set(attention.map(row => row.id)) })
  assert.deepEqual(filtered.map(row => row.id), ['parent', 'yellow', 'child-agent'])
  assert.equal(filtered.at(-1).displayTitle, 'Child task')
  assert.equal(filtered.at(-1).cwd, '/w/project', '子智能体保留窄屏行内工作区提示的数据')
  assert.equal(organizeWaitingCount(rows, new Set(attention.map(row => row.id))), 3, '同一会话只计一次')
})

test('会话面板始终显示未读零数签，状态数据不可用时隐藏等待和中断签', async t => {
  const state = organizeDefaultClientState()
  const { ctx } = fakeCtx()
  const client = loadClient(new URL('../lib/client.js', import.meta.url), {
    fetch: async path => String(path).includes('session-status')
      ? Response.json({ ok: false, state: { sessions: {} } })
      : Response.json({ ok: true, state }),
  })
  const dispose = client.get('applyOrganize')({ ctx, t: key => key })
  t.after(() => { client.react.unmount(); dispose() })
  client.react.mount(client.react.React.createElement(client.get('OrganizePage'), {
    useSessions: fn => fn(list(entry('s'))), useSessionStatus: fn => fn(new Map()), useWorkspaces: fn => fn({ archivedSessionIds: [] }),
  }))
  await client.react.settle()
  const chips = client.react.all(node => node.props.className?.includes('dwb-og-chip') === true)
  assert.ok(chips.some(node => textOf(node).includes('organize.unread0')))
  assert.equal(chips.some(node => textOf(node).includes('organize.status.waiting')), false)
  assert.equal(chips.some(node => textOf(node).includes('organize.status.interrupted')), false)
})

test('按日期分组：今天、昨天、本周（周一起）、更早，本地时区', () => {
  // 2026-11-06 是周五；这一周的周一是 11-02。
  const now = new Date(2026, 10, 6, 15, 0, 0).getTime()
  const at = (month, day, hour = 12) => new Date(2026, month - 1, day, hour, 0, 0).getTime()
  const entries = [
    entry('today', { updatedAt: at(11, 6, 9) }),
    entry('today-edge', { updatedAt: new Date(2026, 10, 6, 0, 0, 0).getTime() }),
    entry('yesterday', { updatedAt: at(11, 5, 23) }),
    entry('yesterday-edge', { updatedAt: new Date(2026, 10, 5, 0, 0, 0).getTime() }),
    entry('tuesday', { updatedAt: at(11, 3) }),
    entry('monday-start', { updatedAt: new Date(2026, 10, 2, 0, 0, 0).getTime() }),
    entry('sunday-before', { updatedAt: new Date(2026, 10, 1, 23, 59, 59).getTime() }),
    entry('last-month', { updatedAt: at(10, 20) }),
  ]
  const groups = groupByDate(entries, now)
  assert.deepEqual(groups.map(group => [group.key, group.entries.map(item => item.id)]), [
    ['today', ['today', 'today-edge']],
    ['yesterday', ['yesterday', 'yesterday-edge']],
    ['thisWeek', ['tuesday', 'monday-start']],
    ['earlier', ['sunday-before', 'last-month']],
  ])
  // 周一当天：昨天（周日）归「昨天」，虽然按周一起算它也在这一周里。
  const monday = groupByDate([entry('sunday', { updatedAt: at(11, 1) })], new Date(2026, 10, 2, 8, 0, 0).getTime())
  assert.deepEqual(monday.map(group => group.entries.length), [0, 1, 0, 0])
  // 比现在还晚的时间（时钟偏差）也归今天，不把后面的组挤乱。
  assert.equal(groupByDate([entry('future', { updatedAt: now + 60000 })], now)[0].entries.length, 1)
})

test('按标签分组：六个标签各一组加未分组，空组留给页面跳过', () => {
  const labels = organizeDefaultClientState().labels
  const rows = [
    { id: 'a', labelId: 'red' }, { id: 'b', labelId: 'blue' }, { id: 'c', labelId: null }, { id: 'd', labelId: 'red' },
  ]
  assert.deepEqual(groupByLabel(rows, labels).map(group => [group.key, group.entries.map(row => row.id)]), [
    ['red', ['a', 'd']], ['orange', []], ['yellow', []], ['green', []], ['blue', ['b']], ['purple', []], [null, ['c']],
  ])
  // 不认识的 labelId 落不进任何组（防御，不该发生）。
  assert.equal(groupByLabel([{ id: 'x', labelId: 'scarlet' }], labels).reduce((sum, group) => sum + group.entries.length, 0), 0)
})

test('行尾时间：今天 HH:mm，昨天写「昨天」，更早取月日', () => {
  const now = new Date(2026, 10, 6, 15, 0, 0).getTime()
  assert.deepEqual(organizeTimeParts(new Date(2026, 10, 6, 9, 5, 0).getTime(), now), { kind: 'today', hh: '09', mm: '05' })
  assert.deepEqual(organizeTimeParts(new Date(2026, 10, 6, 0, 0, 0).getTime(), now), { kind: 'today', hh: '00', mm: '00' })
  assert.deepEqual(organizeTimeParts(new Date(2026, 10, 5, 23, 0, 0).getTime(), now), { kind: 'yesterday' })
  assert.deepEqual(organizeTimeParts(new Date(2026, 10, 2, 8, 0, 0).getTime(), now), { kind: 'date', month: 11, day: 2 })
  assert.deepEqual(organizeTimeParts(new Date(2025, 2, 9, 8, 0, 0).getTime(), now), { kind: 'date', month: 3, day: 9 })
})

// ---------- 改名预检、菜单动作 ----------

test('改名预检：空、超长、重名各返回词典键', () => {
  const labels = organizeDefaultClientState().labels
  assert.equal(organizeRenameProblem(' 待回复 ', labels, 'red'), undefined)
  assert.equal(organizeRenameProblem('', labels, 'red'), 'organize.page.nameEmpty')
  assert.equal(organizeRenameProblem('  ', labels, 'red'), 'organize.page.nameEmpty')
  assert.equal(organizeRenameProblem(42, labels, 'red'), 'organize.page.nameEmpty')
  assert.equal(organizeRenameProblem('x'.repeat(21), labels, 'red'), 'organize.page.nameTooLong')
  assert.equal(organizeRenameProblem('橙色', labels, 'red'), 'organize.page.nameDup')
  // 和自己原来的名字一样不算重名。
  assert.equal(organizeRenameProblem('红色', labels, 'red'), undefined)
})

test('菜单动作：每一项带图标，当前标签在图标上带 current，没标签时「清除标签」置灰', () => {
  const t = key => key
  const applied = []
  const state = { ...organizeDefaultClientState(), assignments: { s1: 'red' }, unread: [] }
  const actions = organizeMenuActions(state, t, 's1', op => { applied.push(op) })
  const [setLabel] = actions
  assert.equal(setLabel.id, 'set-label')
  assert.equal(setLabel.label, 'organize.menu.setLabel')
  assert.equal(setLabel.icon.key, 'dsh-workbench.organize.labels')
  assert.equal(setLabel.children.length, 7)
  // 六个颜色：名字用状态里的（可以改过），当前的带 current 元数据，点当前的不发请求。
  const red = setLabel.children[0]
  assert.equal(red.icon.key, 'dsh-workbench.label.red')
  assert.equal(red.icon.current, true)
  red.run()
  assert.deepEqual(applied, [])
  setLabel.children[1].run()
  assert.deepEqual(applied, [{ op: 'setLabel', sessionIds: ['s1'], labelId: 'orange' }])
  const clear = setLabel.children.at(-1)
  assert.equal(clear.separatorBefore, true)
  assert.equal(clear.icon.key, 'dsh-workbench.organize.clear')
  assert.equal('disabled' in clear, false)
  clear.run()
  assert.deepEqual(applied.at(-1), { op: 'setLabel', sessionIds: ['s1'], labelId: null })
  assert.equal(actions.length, 1)

  // 没有标签的会话：「清除标签」置灰，子项都不带 current。
  const plain = organizeMenuActions(organizeDefaultClientState(), t, 's2', () => {})
  assert.equal(plain[0].children.at(-1).disabled, true)
  assert.equal(plain[0].children.some(item => item.icon.current === true), false)
  assert.equal(organizeMenuActions({ ...organizeDefaultClientState(), unread: ['s2'] }, t, 's2', () => {}).length, 1)
})

// ---------- 数据层 ----------

/** 造一个假的接口调用：按脚本回答，记下发出去的请求。 */
function fakeFetch(script) {
  const calls = []
  const fetchJson = async (path, init) => {
    calls.push({ path, init })
    const step = script[calls.length - 1] ?? { status: 500, body: undefined }
    if (step.throw !== undefined) throw new Error(step.throw)
    return { status: step.status, body: step.body }
  }
  return { fetchJson, calls }
}

test('数据层：读、写、订阅，快照身份稳定', async () => {
  const labeled = { ...organizeDefaultClientState(), assignments: { s1: 'red' } }
  const { fetchJson, calls } = fakeFetch([
    { status: 200, body: { ok: true, state: labeled } },
    { status: 200, body: { ok: true, state: labeled } },
  ])
  const store = createOrganizeStore(fetchJson)
  assert.deepEqual(store.getSnapshot(), { state: organizeDefaultClientState(), error: undefined })
  const heard = []
  store.subscribe(() => { heard.push(store.getSnapshot()) })
  await store.load()
  assert.deepEqual(store.getSnapshot().state, labeled)
  assert.equal(heard.length, 1)
  // 同样的状态再读一遍：快照不换，订阅者不多叫。
  await store.load()
  assert.equal(heard.length, 1)
  assert.ok(store.getSnapshot() === heard[0])
  // 写成功：用回答里的新状态，发的是 POST 加 JSON 体。
  const next = { ...labeled, unread: ['s2'] }
  fetchJson; void calls
  const writer = createOrganizeStore(async (path, init) => ({ status: 200, body: { ok: true, state: next } }))
  const writeResult = await writer.apply({ op: 'setUnread', sessionIds: ['s2'], unread: true })
  assert.deepEqual(writeResult, { ok: true })
  assert.deepEqual(writer.getSnapshot().state.unread, ['s2'])
})

test('数据层：损坏文件、坏回答、断线各自落到 error，状态保留', async () => {
  const { fetchJson } = fakeFetch([
    { status: 200, body: { ok: true, state: { ...organizeDefaultClientState(), assignments: { s1: 'blue' } } } },
    { status: 200, body: { ok: false, reason: 'corrupt', state: organizeDefaultClientState() } },
    { status: 500, body: undefined },
    { throw: '网络断了' },
    { status: 200, body: { ok: true, state: { version: 9 } } },
  ])
  const store = createOrganizeStore(fetchJson)
  await store.load()
  assert.equal(store.getSnapshot().error, undefined)
  // 损坏：换默认状态、带 corrupt。
  await store.load()
  assert.equal(store.getSnapshot().error, 'corrupt')
  assert.deepEqual(store.getSnapshot().state, organizeDefaultClientState())
  // 500、断线、坏形状：保留上一份状态，带 message。
  await store.load()
  assert.equal(store.getSnapshot().error.message, 'HTTP 500')
  assert.equal(store.getSnapshot().state.assignments.s1, undefined)
  await store.load()
  assert.equal(store.getSnapshot().error.message, '网络断了')
  await store.load()
  assert.match(store.getSnapshot().error.message, /HTTP/)
})

test('数据层：写失败带回 code 或 message，状态不动', async () => {
  const { fetchJson } = fakeFetch([
    { status: 400, body: { ok: false, code: 'name.duplicate', message: 'duplicate' } },
    { status: 500, body: undefined },
  ])
  const store = createOrganizeStore(fetchJson)
  assert.deepEqual(await store.apply({ op: 'renameLabel', labelId: 'red', name: '橙色' }), { ok: false, code: 'name.duplicate', message: 'duplicate' })
  assert.deepEqual(await store.apply({ op: 'renameLabel', labelId: 'red', name: 'x' }), { ok: false, message: 'HTTP 500' })
  assert.deepEqual(store.getSnapshot().state, organizeDefaultClientState())
})

// ---------- applyOrganize：注册和撤销 ----------

/**
 * 造一个假的客户端上下文：effect 立刻执行并记下撤销函数，注册处都记账。
 * @returns {{ctx: object, log: object}} 假上下文和记账。
 */
function fakeCtx() {
  const shortcutWindow = createWindow()
  const log = {
    menuActions: [], slotNames: [], slotDefs: [], events: [], shortcuts: [], disposers: 0, locale: { subscribe: () => () => {} },
  }
  log.press = async (id, context = {}) => {
    const command = log.shortcuts.find(item => item.id === id)
    const resolved = command?.resolve(context)
    return resolved?.run?.()
  }
  log.keydown = (overrides = {}) => shortcutWindow.dispatchEvent({
    type: 'keydown', code: 'KeyU', metaKey: true, altKey: true, ctrlKey: false, shiftKey: false,
    repeat: false, target: null, ...overrides,
  })
  const ctx = {
    effect(fn) { const dispose = fn(); return () => { log.disposers += 1; dispose() } },
    on(event, listener) { log.events.push({ event, listener }); return () => {} },
    contextMenus: { register(def) { log.menuActions.push(def); return () => { log.menuActions.pop() } } },
    shortcuts: { register(def) {
      log.shortcuts.push(def)
      const onKeydown = event => {
        const binding = def.defaults?.['desktop:macos']
        if (event.code !== binding?.code || event.metaKey !== true || event.altKey !== true || event.ctrlKey || event.shiftKey || event.repeat) return
        const resolution = def.resolve({ source: 'keyboard', region: 'page', modal: null, target: null })
        if (resolution.status === 'handled') void resolution.run()
      }
      shortcutWindow.addEventListener('keydown', onKeydown)
      return () => { shortcutWindow.removeEventListener('keydown', onKeydown); log.shortcuts.pop() }
    } },
    slots: {
      inject(name, factory) {
        log.slotNames.push(name)
        const yielded = factory()
        if (yielded && typeof yielded[Symbol.iterator] === 'function') {
          const disposers = [...yielded]
          return () => { for (const dispose of disposers) dispose() }
        }
        return yielded
      },
      register(def) { log.slotDefs.push(def); return () => {} },
    },
    sessions: { list: { getSnapshot: () => ({ byId: {} }), subscribe: () => () => {} } },
    workspaces: { list: { getSnapshot: () => ({ archivedSessionIds: [] }) } },
    remoteAccess: { source: () => ({ getSnapshot: () => true }) },
    locale: log.locale,
    uiWorkspace: { openSession: () => {} },
  }
  return { ctx, log }
}

test('applyOrganize：注册菜单、图标、行首、悬停、面板和页面，撤销函数把它们都撤掉', async () => {
  const { ctx, log } = fakeCtx()
  const dispose = applyOrganize({ ctx, store: {}, t: key => key })
  try {
    // 等起步的那次读落定（Node 里 fetch 相对地址直接失败，落到 error，不影响注册）。
    await new Promise(resolve => setTimeout(resolve, 10))
    // 会话行菜单：target 'session'、order 320（官方「分叉」300 后面、「复制 Session ID」450 前面）。
    assert.equal(log.menuActions.length, 1)
    const menu = log.menuActions[0]
    assert.equal(menu.id, 'dsh-workbench.organize')
    assert.equal(menu.target, 'session')
    assert.equal(menu.order, 320)
    // observe 带上数据层和 locale，标签或语言变了菜单重算。
    const [observed] = menu.observe({ sessionId: 's1', displayTitle: 's1' })
    assert.equal(typeof observed.getSnapshot, 'function')
    assert.equal(typeof observed.subscribe, 'function')
    assert.ok(menu.observe({ sessionId: 's1' }).includes(log.locale))
    // resolve 给到的动作：形状由 organizeMenuActions 的测试查，这里看它接得上。
    const actions = menu.resolve({ sessionId: 's1', displayTitle: 's1' })
    assert.equal(actions[0].id, 'set-label')
    // 行尾时间仍由官方显示，工作台把行状态合并到官方行首。
    assert.deepEqual(log.slotNames, [
      'contextMenu.icon', 'sidebar.session.row.leading', 'sidebar.session.row.hover', 'sidebar.workspaces.session.row.action', 'sidebar.panellist', 'main',
    ])
    const icons = log.slotDefs.filter(def => def.name === 'contextMenu.icon')
    assert.deepEqual(icons.map(icon => icon.key), [
      'dsh-workbench.label.red', 'dsh-workbench.label.orange', 'dsh-workbench.label.yellow',
      'dsh-workbench.label.green', 'dsh-workbench.label.blue', 'dsh-workbench.label.purple',
      'dsh-workbench.organize.labels', 'dsh-workbench.organize.clear',
    ])
    const leading = log.slotDefs.filter(def => def.name === 'sidebar.session.row.leading')
    assert.equal(leading.length, 1)
    assert.equal(leading[0].id, 'dsh-workbench-organize')
    assert.equal(leading[0].order, 50)
    const hover = log.slotDefs.filter(def => def.name === 'sidebar.session.row.hover')
    assert.equal(hover.length, 1)
    assert.equal(hover[0].id, 'dsh-workbench-organize')
    const panel = log.slotDefs.filter(def => def.name === 'sidebar.panellist')
    assert.equal(panel.length, 1)
    assert.equal(panel[0].id, 'dsh-workbench-organize')
    assert.equal(panel[0].order, 20)
    assert.equal(panel[0].label(), 'organize.panel')
    const main = log.slotDefs.filter(def => def.name === 'main')
    assert.equal(main.length, 1)
    assert.equal(main[0].key, 'dsh-workbench-organize')
    // 当前会话切换已读/未读的快捷键：⌥⌘U（Windows Ctrl+Alt+U），没有主会话时不接。
    assert.deepEqual(log.shortcuts.map(item => item.id), ['dsh-workbench.session.unread'])
    assert.deepEqual(log.shortcuts[0].defaults, {
      'desktop:macos': { code: 'KeyU', modifiers: ['primary', 'alt'] },
      'desktop:windows': { code: 'KeyU', modifiers: ['primary', 'alt'] },
    })
    assert.deepEqual(log.shortcuts[0].resolve({}), { status: 'pass' })
    assert.deepEqual(log.shortcuts[0].resolve({ modal: 'dialog' }), { status: 'pass' })
    // 连接重置时重读数据。
    assert.deepEqual(log.events.map(item => item.event), ['connection/reset'])
  } finally {
    dispose()
  }
  assert.equal(log.menuActions.length, 0)
  // 注册、连接和快捷键 effects 都完成撤销。
  assert.equal(log.disposers, 10)
})

test('⌥⌘U 实际键盘事件只在官方读状态可用且会话可操作时切换', async () => {
  const { ctx, log } = fakeCtx()
  const calls = []
  let entry = { id: 's', blank: false, retainedBy: { mainView: 1 } }
  let ready = true
  ctx.sessions.list.getSnapshot = () => ({ byId: { s: entry } })
  ctx.uiSession = { sessionStatus: {
    readingReady: { getSnapshot: () => ready },
    getSnapshot: () => new Map([['s', { completionUnread: false }]]),
    subscribe: () => () => {},
  } }
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (_path, init) => {
    calls.push(JSON.parse(init.body))
    return Response.json({ ok: true })
  }
  const dispose = applyOrganize({ ctx, store: {}, t: key => key })
  try {
    const shortcut = log.shortcuts.find(item => item.id === 'dsh-workbench.session.unread')
    assert.deepEqual(shortcut.resolve({ modal: 'dialog' }), { status: 'pass' })
    assert.equal(shortcut.resolve({}).status, 'handled')
    await log.keydown()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(calls, [{ sessionId: 's' }])
    await log.keydown()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(calls, [{ sessionId: 's' }, { sessionId: 's' }])
    ready = false
    assert.deepEqual(shortcut.resolve({}), { status: 'pass' })
    ready = true
    entry = { ...entry, blank: true }
    assert.deepEqual(shortcut.resolve({}), { status: 'pass' })
    entry = { ...entry, blank: false }
    ctx.workspaces.list.getSnapshot = () => ({ archivedSessionIds: ['s'] })
    assert.deepEqual(shortcut.resolve({}), { status: 'pass' })
  } finally {
    dispose()
    globalThis.fetch = originalFetch
  }
})

test('筛选到另一会话后清除隐藏的选择与批量操作', async t => {
  const { ctx } = fakeCtx()
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { fetch: async () => Response.json({ ok: true, state: organizeDefaultClientState() }) })
  const dispose = client.get('applyOrganize')({ ctx, t: key => key })
  const { react } = client
  t.after(() => { react.unmount(); dispose() })
  const sessions = list(entry('alpha'), entry('beta'))
  react.mount(react.React.createElement(client.get('OrganizePage'), {
    useSessions: fn => fn(sessions), useSessionStatus: fn => fn(new Map()), useWorkspaces: fn => fn({ archivedSessionIds: [] }),
  }))
  await react.settle()
  const input = label => react.one(node => node.type === 'input' && node.props['aria-label'] === label, label)
  react.fire(input('alpha'), 'onChange')
  await react.settle()
  react.fire(input('organize.page.search'), 'onChange', { target: { value: 'beta' } })
  await react.settle()
  assert.equal(input('beta').props.checked, false)
  assert.equal(react.all(node => node.props.className === 'dwb-og-batch').length, 0)
})

test('数据层：在途的读取还没返回时，要求新版本的读取再发一次；先发的旧回答、写之前发出的读取都不盖掉新的', async () => {
  const pending = []
  const calls = []
  const store = createOrganizeStore((path, init) => { calls.push(1); return new Promise((resolve, reject) => pending.push({ resolve, reject })) })
  const answer = unread => ({ status: 200, body: { ok: true, state: { ...organizeDefaultClientState(), unread } } })
  const first = store.load(), second = store.load({ fresh: true })
  assert.equal(calls.length, 2, '要求新版本的读取不并入在途的那一次')
  pending[1].resolve(answer(['s']))
  await second
  assert.deepEqual(store.getSnapshot().state.unread, ['s'])
  pending[0].reject(new TypeError('fetch failed'))
  await first
  assert.deepEqual(store.getSnapshot().state.unread, ['s'], '旧请求失败后仍是新的状态')
  assert.equal(store.getSnapshot().error, undefined)
  // 普通读取并入在途的那一次。
  const third = store.load(), joined = store.load()
  assert.equal(calls.length, 3)
  pending[2].resolve(answer([]))
  await Promise.all([third, joined])
  assert.deepEqual(store.getSnapshot().state.unread, [])
  // 写成功之前发出的读取，晚回来也不把写的结果盖掉。
  const beforeWrite = store.load()
  assert.equal(calls.length, 4)
  const writing = store.apply({ op: 'setUnread', sessionIds: ['written'], unread: true })
  assert.equal(calls.length, 5)
  pending[4].resolve({ status: 200, body: { ok: true, state: { ...organizeDefaultClientState(), unread: ['written'] } } })
  assert.deepEqual(await writing, { ok: true })
  assert.deepEqual(store.getSnapshot().state.unread, ['written'])
  pending[3].resolve(answer(['stale']))
  await beforeWrite
  assert.deepEqual(store.getSnapshot().state.unread, ['written'], '写之前发出的读取不盖掉写入结果')
})

async function mountOrganizeForBatch(t, fetch, sessions = list(entry('alpha')), translate = key => key) {
  const { ctx } = fakeCtx()
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { fetch })
  const dispose = client.get('applyOrganize')({ ctx, t: translate })
  const { react } = client
  t.after(() => { react.unmount(); dispose() })
  react.mount(react.React.createElement(client.get('OrganizePage'), {
    useSessions: fn => fn(sessions), useSessionStatus: fn => fn(new Map()), useWorkspaces: fn => fn({ archivedSessionIds: [] }),
  }))
  await react.settle()
  return client
}

test('未编辑的标签跟随刷新，移开焦点不覆盖新名字', async t => {
  const posts = [], state = organizeDefaultClientState()
  const client = await mountOrganizeForBatch(t, async (_, init) => {
    if (init.method === 'POST') posts.push(JSON.parse(init.body))
    return Response.json({ ok: true, state })
  })
  const { react } = client
  react.fire(react.one(n => n.children.includes('organize.page.manage')), 'onClick')
  await react.settle()
  state.labels[0].name = 'Next'
  await client.get('organizeStore').load()
  await react.settle()
  const input = react.one(n => n.props['aria-label'] === 'Next' && n.type === 'input')
  assert.equal(input.props.value, 'Next')
  react.fire(input, 'onBlur', { target: { value: input.props.value } })
  await react.settle()
  assert.deepEqual(posts, [])
})

test('按标签分组显示改过的名称和无标签标题', async t => {
  const state = organizeDefaultClientState()
  state.labels[0].name = 'New red'
  state.assignments = { a: state.labels[0].id, b: state.labels[1].id }
  const { react } = await mountOrganizeForBatch(t, async () => Response.json({ ok: true, state }), list(entry('a'), entry('b'), entry('c')))
  react.fire(react.one(n => n.type === 'button' && n.children.includes('organize.page.byLabel')), 'onClick')
  await react.settle()
  assert.deepEqual(react.all(n => n.props.className === 'dwb-og-gh').map(n => n.children[0]), ['New red', 'organize.label.orange', 'organize.none'])
})

test('无 JSON 的整理读取显示状态码，有说明优先使用', async () => {
  for (const [body, expected] of [[undefined, 'HTTP 503'], [{ ok: false }, 'HTTP 503'], [{ ok: false, message: 'offline' }, 'offline']]) {
    const store = createOrganizeStore(async () => ({ status: 503, body }))
    await store.load()
    assert.equal(store.getSnapshot().error.message, expected)
  }
})

test('再补 重连已发出时旧成功先到、新读取随后失败，保留重连前状态', async () => {
  const pending = []
  const store = createOrganizeStore(() => {
    const request = Promise.withResolvers()
    pending.push(request)
    return request.promise
  })
  const unread = id => ({ status: 200, body: { ok: true, state: { ...organizeDefaultClientState(), unread: [id] } } })
  const initial = store.load()
  pending[0].resolve(unread('keep'))
  await initial
  const changes = []
  const stop = store.subscribe(() => changes.push(store.getSnapshot().state.unread))
  const old = store.load(), fresh = store.load({ fresh: true })
  pending[1].resolve(unread('old'))
  await old
  pending[2].reject(new Error('offline'))
  await fresh
  stop()
  assert.deepEqual(changes, [['keep']], '旧响应也不能短暂发布')
  assert.deepEqual(store.getSnapshot().state.unread, ['keep'])
  assert.equal(store.getSnapshot().error.message, 'offline')
})

// ---------- 界面语言 ----------

const HAN = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/u

/** 照 DSH 的 locale.bind 读词条；键不在词典里时原样返回键名（共用词条由别的模块提供）。 */
const translatorOf = dictionary => (key, params = {}) => Object.hasOwn(dictionary, key)
  ? dictionary[key].replace(/\{(\w+)\}/g, (hole, name) => (Object.hasOwn(params, name) ? String(params[name]) : hole))
  : key

/** 从装好的客户端里取本行的词典。 */
const dictionariesOf = () => {
  const client = loadClient(new URL('../lib/client.js', import.meta.url), {})
  return { zh: client.get('ORGANIZE_ZH'), en: client.get('ORGANIZE_EN') }
}

test('默认标签名按界面语言显示，改过的名字照原样；状态里存的内容不变', () => {
  const { zh, en } = dictionariesOf()
  // 旧状态文件：五个默认中文名加一个用户改过的名字。
  const state = parseOrganizeState(JSON.parse(JSON.stringify({ ...defaultOrganizeState(), assignments: { s1: 'red' } })))
  state.labels[1].name = '待回复'
  const before = JSON.stringify(state)
  const namesIn = dictionary => organizeMenuActions(state, translatorOf(dictionary), 's1', () => {})[0].children.slice(0, 6).map(item => item.label)
  assert.deepEqual(namesIn(zh), ['红色', '待回复', '黄色', '绿色', '蓝色', '紫色'])
  assert.deepEqual(namesIn(en), ['Red', '待回复', 'Yellow', 'Green', 'Blue', 'Purple'])
  assert.equal(JSON.stringify(state), before)
})

test('英文界面的会话页：标签名、悬停以外的各处都不含汉字，改名写回默认名时存默认中文名', async t => {
  const { en } = dictionariesOf()
  const state = organizeDefaultClientState()
  state.assignments = { a: 'red', b: 'orange' }
  const posts = []
  const client = await mountOrganizeForBatch(t, async (_, init) => {
    if (init.method === 'POST') {
      const op = JSON.parse(init.body)
      posts.push(op)
      state.labels = state.labels.map(label => label.id === op.labelId ? { ...label, name: op.name } : label)
    }
    return Response.json({ ok: true, state: structuredClone(state) })
  }, list(entry('a'), entry('b')), translatorOf(en))
  const { react } = client
  const han = () => react.all(() => true).flatMap(node => [...node.children, ...Object.values(node.props)])
    .filter(value => typeof value === 'string' && HAN.test(value) && !value.includes('{'))
  react.fire(react.one(n => n.type === 'button' && n.children.includes('By label')), 'onClick')
  await react.settle()
  assert.deepEqual(react.all(n => n.props.className === 'dwb-og-gh').map(n => n.children[0]), ['Red', 'Orange'])
  assert.deepEqual(han(), [])
  react.fire(react.one(n => n.children.includes('Manage labels')), 'onClick')
  await react.settle()
  assert.deepEqual(han(), [])
  const inputOf = name => react.one(n => n.type === 'input' && n.props['aria-label'] === name)
  assert.equal(inputOf('Red').props.value, 'Red')

  // 点进输入框又按原样离开：不写。
  react.fire(inputOf('Red'), 'onChange', { target: { value: 'Red' } })
  await react.settle()
  react.fire(inputOf('Red'), 'onBlur', { target: { value: 'Red' } })
  await react.settle()
  assert.deepEqual(posts, [])

  react.fire(inputOf('Red'), 'onChange', { target: { value: 'Urgent' } })
  await react.settle()
  react.fire(inputOf('Red'), 'onBlur', { target: { value: 'Urgent' } })
  await react.settle()
  assert.deepEqual(posts.at(-1), { op: 'renameLabel', labelId: 'red', name: 'Urgent', expectedName: '红色' })
  react.fire(inputOf('Urgent'), 'onChange', { target: { value: 'Red' } })
  await react.settle()
  react.fire(inputOf('Urgent'), 'onBlur', { target: { value: 'Red' } })
  await react.settle()
  assert.deepEqual(posts.at(-1), { op: 'renameLabel', labelId: 'red', name: '红色', expectedName: 'Urgent' })
  assert.equal(inputOf('Red').props.value, 'Red')

  // 和另一个标签显示出来的名字相同也算重名。
  react.fire(inputOf('Red'), 'onChange', { target: { value: 'Orange' } })
  await react.settle()
  react.fire(inputOf('Red'), 'onBlur', { target: { value: 'Orange' } })
  await react.settle()
  assert.equal(posts.length, 2)
  assert.ok(react.one(n => n.props.role === 'alert').children.includes('The name must be unique'))
})

test('保存整理设置失败：按错误码写原因，英文界面不含汉字，中文和原来一致', async t => {
  const { zh, en } = dictionariesOf()
  const client = loadClient(new URL('../lib/client.js', import.meta.url), {})
  const text = client.get('organizeFailureText')
  assert.equal(text(translatorOf(zh), { ok: false, code: 'storage-failed', message: 'x' }), '无法读取或保存整理设置。')
  for (const code of ['storage-failed', 'sessions.tooMany', 'sessionIds.tooMany', 'body.bad']) {
    const english = text(translatorOf(en), { ok: false, code, message: '宿主的说明' })
    assert.doesNotMatch(english, HAN, code)
    assert.notEqual(english, '', code)
  }
  assert.equal(text(translatorOf(en), { ok: false, message: 'HTTP 503' }), 'HTTP 503')

  const state = organizeDefaultClientState()
  const mounted = await mountOrganizeForBatch(t, async (_, init) => init.method === 'POST'
    ? Response.json({ ok: false, code: 'storage-failed', message: 'x' }, { status: 500 })
    : Response.json({ ok: true, state }), list(entry('a')), translatorOf(en))
  const { react } = mounted
  react.fire(react.one(n => n.children.includes('Manage labels')), 'onClick')
  await react.settle()
  const input = () => react.one(n => n.type === 'input' && n.props['aria-label'] === 'Red')
  react.fire(input(), 'onChange', { target: { value: 'Urgent' } })
  await react.settle()
  react.fire(input(), 'onBlur', { target: { value: 'Urgent' } })
  await react.settle()
  assert.equal(react.one(n => n.props.role === 'alert').children.join(''), 'Save failed: Could not read or save organizer settings.')
})

test('主会话开新轮不显示上轮状态，提议投影已过期也不再显示待决定', () => {
  const previous = { s: { incomplete: { pending: true }, waiting: { kind: 'proposal', title: '旧卡' }, proposalId: 'c' } }
  const [running] = organizeRows([entry('s')], {}, new Map([['s', { running: true }]]), previous)
  assert.deepEqual(running.status, {})
  const snapshot = { projectionsBySession: { s: { values: { workbenchSessionCards: { cards: [{ id: 'c', state: 'expired' }] } } } } }
  const [expired] = organizeRows([entry('s')], {}, new Map(), previous, snapshot)
  assert.equal(expired.status.waiting, undefined)
  assert.equal(expired.status.incomplete.pending, true)
})

test('关闭提议只改变卡片投影也会补读整理状态', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { ctx } = fakeCtx()
  let reads = 0, notify, state = 'pending'
  ctx.sessions.list = {
    getSnapshot: () => ({ byId: { s: entry('s') }, projectionsBySession: {
      s: { values: { workbenchSessionCards: { cards: [{ id: 'c', state }] } } },
    } }),
    subscribe: fn => { notify = fn; return () => {} },
  }
  const client = loadClient(new URL('../lib/client.js', import.meta.url), {
    fetch: async path => {
      if (path.includes('session-status')) return Response.json({ ok: true, state: { sessions: ++reads === 1
        ? { s: { waiting: { kind: 'proposal', title: '卡' }, proposalId: 'c' } } : {} } })
      return Response.json({ ok: true, state: organizeDefaultClientState() })
    },
  })
  t.after(client.get('applyOrganize')({ ctx, t: k => k }))
  await client.react.settle()
  state = 'dismissed'
  notify()
  t.mock.timers.tick(300)
  await client.react.settle()
  assert.equal(reads, 2)
  assert.deepEqual(client.get('organizeStatusStore').getSnapshot().sessions, {})
})

test('完成时等待失焦保存，重名或保存失败保留输入，不重复提交', async t => {
  const pending = Promise.withResolvers()
  let posts = 0
  const { react } = await mountOrganizeForBatch(t, async (_, init) => {
    if (init?.method === 'POST') { posts++; return pending.promise }
    return Response.json({ ok: true, state: organizeDefaultClientState() })
  })
  const button = text => react.one(n => n.children.includes(text))
  react.fire(button('organize.page.manage'), 'onClick')
  await react.settle()
  const input = () => react.one(n => n.type === 'input' && n.props['aria-label'] === 'organize.label.red')
  const edit = async value => {
    react.fire(input(), 'onChange', { target: { value } })
    await react.settle()
    react.fire(input(), 'onBlur', { target: { value } })
    react.fire(button('organize.page.manageDone'), 'onClick')
    await react.settle()
  }
  await edit('橙色')
  assert.equal(input().props.value, '橙色')
  assert.equal(posts, 0)
  await edit('整理')
  assert.equal(input().props.value, '整理')
  assert.equal(posts, 1)
  pending.resolve(Response.json({ ok: false, code: 'storage-failed' }, { status: 500 }))
  await react.settle()
  assert.equal(input().props.value, '整理')
  assert.equal(react.all(n => n.props.role === 'alert').length, 1)
})

test('行菜单保存失败交回官方提示，未读切换失败在当前输入框提示', async t => {
  const { ctx, log } = fakeCtx()
  const notices = []
  ctx.sessions.list.getSnapshot = () => list(entry('s', { retainedBy: { mainView: 1 } }))
  ctx.sessions.binding = () => ({ ctx: {} })
  ctx.conversation = { input: { for: () => ({ notify: (...args) => notices.push(args) }) } }
  ctx.uiSession = { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {}, readingReady: { getSnapshot: () => true } } }
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { fetch: async path => {
    if (path.includes('toggle') && notices.length) throw new Error('offline')
    return Response.json({ ok: false, code: 'storage-failed' }, { status: 409 })
  } })
  t.after(client.get('applyOrganize')({ ctx, t: k => k }))
  const menu = log.menuActions[0].resolve({ sessionId: 's' })[0]
  await assert.rejects(async () => menu.children[0].run())
  await log.press('dsh-workbench.session.unread')
  await log.press('dsh-workbench.session.unread')
  assert.deepEqual(notices, [['error', 'organize.error.unread'], ['error', 'organize.error.unread']])
})

test('同一窗口的整理写入按提交顺序发送，前一项失败也不阻断下一项', async () => {
  for (const fail of [true, false]) {
    const pending = Promise.withResolvers()
    let calls = 0
    const state = { ...organizeDefaultClientState(), assignments: { b: 'blue' } }
    const store = createOrganizeStore(async () => ++calls === 1 ? pending.promise : { body: { ok: true, state } })
    const one = store.apply({ op: 'setLabel', labelId: 'red', sessionIds: ['a'] })
    const two = store.apply({ op: 'setLabel', labelId: 'blue', sessionIds: ['b'] })
    assert.equal(calls, 1)
    if (fail) pending.reject(new Error('offline'))
    else pending.resolve({ body: { ok: true, state: { ...state, assignments: { a: 'red' } } } })
    assert.equal((await one).ok, !fail)
    assert.equal((await two).ok, true)
    assert.equal(store.getSnapshot().state.assignments.b, 'blue')
  }
})

test('同步中只有未确认的旧行不可打开', () => {
  const rows = organizeAttentionRows([entry('a'), entry('b')], [
    { id: 'a', kind: 'question', unconfirmed: true }, { id: 'b', kind: 'approval' },
  ])
  assert.deepEqual(rows.map(row => row.attentionUnavailable), [true, false])
})

test('待处理子项不能单选打标签，全选及失败重试都只发普通会话', async t => {
  const posts = []
  const state = { ...organizeDefaultClientState(), assignments: { child: 'red' } }
  const client = await mountOrganizeForBatch(t, async (_, init) => {
    if (init?.method !== 'POST') return Response.json({ ok: true, state })
    posts.push(JSON.parse(init.body).sessionIds)
    return Response.json({ ok: false, code: 'storage-failed' }, { status: 500 })
  }, list(entry('a'), entry('b')))
  const { react } = client
  const rows = ['a', 'b', 'child'].map(id => ({ id, child: id === 'child', title: id, kind: 'approval', receivedAt: null }))
  const snapshot = { phase: 'ready', rows }
  t.after(client.get('registerOrganizeFilter')({
    id: 'attention', store: { getSnapshot: () => snapshot }, setOrganizerFilter() {},
  }))
  await react.settle()
  const click = async label => {
    react.fire(react.one(n => (n.type === 'button' || n.type === 'ui.Button') && textOf(n).startsWith(label)), 'onClick')
    await react.settle()
  }
  await click('organize.status.waiting')
  const box = name => react.one(n => n.type === 'input' && n.props['aria-label'] === name)
  assert.equal(box('child').props.disabled, true)
  react.fire(box('a'), 'onChange')
  await react.settle()
  react.fire(box('organize.selectAll'), 'onChange', { target: { checked: true } })
  await react.settle()
  assert.equal(box('child').props.checked, false)
  await click('organize.page.clearLabel')
  await click('organize.page.retry')
  assert.deepEqual(posts, [['a', 'b'], ['a', 'b']])
  assert.equal(state.assignments.child, 'red')
})

test('读取相同标签的两份 JSON 不重新通知全部行', async () => {
  const store = createOrganizeStore(async () => ({ body: { ok: true, state: organizeDefaultClientState() } }))
  let notified = 0
  store.subscribe(() => { notified++ })
  await store.load()
  const before = notified
  await store.load()
  assert.equal(notified, before)
})


test('会话页：行内复选框和打开按钮可用键盘操作，搜索框和自绘控件有键盘焦点样式', async t => {
  const { ctx } = fakeCtx()
  const opened = []
  ctx.uiWorkspace = { openSession: id => opened.push(id) }
  const client = loadClient(new URL('../lib/client.js', import.meta.url), {
    fetch: async () => Response.json({ ok: true, state: organizeDefaultClientState() }),
  })
  const dispose = client.get('applyOrganize')({ ctx, t: key => key })
  const { react } = client
  t.after(() => { react.unmount(); dispose() })
  const sessions = list(entry('alpha'), entry('beta'))
  react.mount(react.React.createElement(client.get('OrganizePage'), {
    useSessions: fn => fn(sessions), useSessionStatus: fn => fn(new Map()), useWorkspaces: fn => fn({ archivedSessionIds: [] }),
  }))
  await react.settle()
  const row = react.all(node => node.props.className === 'dwb-og-row')[0]
  assert.equal(row.props.role, undefined, '行本身不再充当按钮')
  assert.equal(row.props['aria-label'], undefined, '不用整行 aria-label 盖掉工作区、状态和时间')
  assert.equal(row.props.tabIndex, undefined)
  const checkbox = () => react.one(node => node.type === 'input' && node.props['aria-label'] === 'alpha')
  assert.equal(checkbox().props.tabIndex, undefined, '复选框是自然的 Tab 停靠点')
  react.fire(checkbox(), 'onChange')
  await react.settle()
  assert.equal(checkbox().props.checked, true)
  assert.equal(react.all(node => node.props.className === 'dwb-og-batch').length, 1)
  const openButton = react.one(node => node.type === 'button' && node.props.className === 'dwb-og-title' && textOf(node) === 'alpha')
  react.fire(openButton, 'onClick')
  assert.deepEqual(opened, ['alpha'])
  const css = client.get('ORGANIZE_CSS')
  assert.match(css, /\.dwb-og-title:focus-visible[^}]*--dsw-focus-ring-color/)
  assert.match(css, /\.dwb-og-chip:focus-visible[^}]*--dsw-focus-ring-color/)
})

test('会话页搜索框聚焦时只改边框颜色，不画外框', () => {
  const client = loadClient(new URL('../lib/client.js', import.meta.url))
  const css = client.get('ORGANIZE_CSS')
  assert.match(css, /\.dwb-og-search\{[^}]*border:\.5px solid var\(--dsw-alias-border-l4\)/)
  assert.match(css, /\.dwb-og-search:focus-within\{border-color:var\(--dsw-alias-state-business-primary\)\}/)
  assert.doesNotMatch(css, /\.dwb-og-search:focus-within\{[^}]*outline/)
})

test('会话页批量标签菜单：方向键移动，Esc 关闭并把焦点还给按钮', async t => {
  const { ctx } = fakeCtx()
  const client = loadClient(new URL('../lib/client.js', import.meta.url), {
    fetch: async () => Response.json({ ok: true, state: organizeDefaultClientState() }),
  })
  const dispose = client.get('applyOrganize')({ ctx, t: key => key })
  const { react } = client
  t.after(() => { react.unmount(); dispose() })
  const sessions = list(entry('alpha'), entry('beta'))
  react.mount(react.React.createElement(client.get('OrganizePage'), {
    useSessions: fn => fn(sessions), useSessionStatus: fn => fn(new Map()), useWorkspaces: fn => fn({ archivedSessionIds: [] }),
  }))
  await react.settle()
  react.fire(react.one(node => node.type === 'input' && node.props['aria-label'] === 'alpha'), 'onChange')
  await react.settle()
  const trigger = () => react.one(node => node.props['aria-haspopup'] === 'menu', '设置标签按钮')
  assert.equal(trigger().props['aria-expanded'], false)
  react.fire(trigger(), 'onClick')
  await react.settle()
  assert.equal(trigger().props['aria-expanded'], true)
  const menu = react.one(node => node.props.role === 'menu')
  assert.equal(menu.props['aria-label'], 'organize.page.setLabel')
  const items = () => react.all(node => node.props.role === 'menuitem')
  assert.equal(items().length, 6)
  assert.deepEqual(items().map(node => node.props.tabIndex), [0, -1, -1, -1, -1, -1])
  assert.equal(react.focused, items()[0], '打开后焦点在第一项')
  react.fire(items()[0], 'onKeyDown', { key: 'ArrowDown' })
  await react.settle()
  assert.equal(react.focused, items()[1])
  assert.deepEqual(items().map(node => node.props.tabIndex), [-1, 0, -1, -1, -1, -1])
  react.fire(items()[1], 'onKeyDown', { key: 'End' })
  await react.settle()
  assert.equal(react.focused, items()[5])
  react.fire(items()[5], 'onKeyDown', { key: 'ArrowDown' })
  await react.settle()
  assert.equal(react.focused, items()[0], '方向键回绕')
  react.fire(items()[0], 'onKeyDown', { key: 'Escape' })
  await react.settle()
  assert.equal(react.all(node => node.props.role === 'menu').length, 0)
  assert.equal(react.focused, trigger(), 'Esc 关闭后焦点回到打开菜单的按钮')
  // 在按钮上按方向键也能打开菜单。
  react.fire(trigger(), 'onKeyDown', { key: 'ArrowDown' })
  await react.settle()
  assert.equal(react.all(node => node.props.role === 'menu').length, 1)
  assert.equal(react.focused, items()[0])
  // 在菜单里选中一个标签后，焦点回到设置标签按钮。
  react.fire(items()[0], 'onClick')
  await react.settle()
  assert.equal(react.all(node => node.props.role === 'menu').length, 0)
  assert.equal(react.focused, trigger(), '选中标签后焦点回到设置标签按钮')
})

async function mountLabelPage(t, sessions) {
  const state = organizeDefaultClientState()
  const { ctx } = fakeCtx()
  const client = loadClient(new URL('../lib/client.js', import.meta.url), {
    fetch: async (_, init) => {
      if (init?.method === 'POST') {
        const op = JSON.parse(init.body)
        for (const id of op.sessionIds) state.assignments[id] = op.labelId
      }
      return Response.json({ ok: true, state: structuredClone(state) })
    },
  })
  const dispose = client.get('applyOrganize')({ ctx, t: key => key })
  const { react } = client
  t.after(() => { react.unmount(); dispose() })
  react.mount(react.React.createElement(client.get('OrganizePage'), {
    useSessions: fn => fn(sessions), useSessionStatus: fn => fn(new Map()), useWorkspaces: fn => fn({ archivedSessionIds: [] }),
  }))
  await react.settle()
  const page = {
    react,
    box: name => react.one(node => node.type === 'input' && node.props['aria-label'] === name, name),
    button: label => react.one(node => (node.type === 'button' || node.type === 'ui.Button') && textOf(node).startsWith(label), label),
    trigger: () => react.one(node => node.props['aria-haspopup'] === 'menu', '设置标签按钮'),
    items: () => react.all(node => node.props.role === 'menuitem'),
    fire: async (node, handler, init) => { const event = react.fire(node, handler, init); await react.settle(); return event },
  }
  return page
}

for (const [name, picked, expected] of [['原位置的下一条', 'a', 'b'], ['列表变短时的最后一条', 'c', 'b']]) {
  test(`设置标签后批量操作栏消失：焦点移到${name}`, async t => {
    const page = await mountLabelPage(t, list(entry('a', { updatedAt: 3 }), entry('b', { updatedAt: 2 }), entry('c', { updatedAt: 1 })))
    await page.fire(page.button('organize.none'), 'onClick')
    await page.fire(page.box(picked), 'onChange')
    await page.fire(page.trigger(), 'onFocus')
    await page.fire(page.trigger(), 'onClick')
    if (picked === 'c') await page.fire(page.box('b'), 'onChange')
    await page.fire(page.items()[0], 'onClick')
    assert.equal(page.react.all(node => node.props.className === 'dwb-og-batch').length, 0)
    assert.equal(page.react.focused, page.box(picked === 'c' ? 'a' : expected))
  })
}

test('设置标签后列表为空：焦点移到搜索框；焦点已在别处时不移动', async t => {
  const page = await mountLabelPage(t, list(entry('a'), entry('b')))
  await page.fire(page.button('organize.none'), 'onClick')
  await page.fire(page.box('a'), 'onChange')
  await page.fire(page.trigger(), 'onFocus')
  await page.fire(page.trigger(), 'onClick')
  await page.fire(page.items()[0], 'onBlur', { relatedTarget: null })
  const moved = page.react.focused
  await page.fire(page.trigger(), 'onClick')
  page.react.fire(page.items()[0], 'onClick')
  page.react.fire(page.trigger(), 'onBlur', { relatedTarget: null })
  await page.react.settle()
  assert.notEqual(page.react.focused, page.box('b'), '焦点已经离开操作栏时不抢')
  assert.ok(moved)
  await page.fire(page.box('b'), 'onChange')
  await page.fire(page.trigger(), 'onFocus')
  await page.fire(page.trigger(), 'onClick')
  await page.fire(page.items()[0], 'onClick')
  assert.equal(page.react.focused, page.box('organize.page.search'))
})

test('取消全选、取消勾选全选框后批量操作栏消失：焦点回到原来选中的第一条会话', async t => {
  const page = await mountLabelPage(t, list(entry('a', { updatedAt: 3 }), entry('b', { updatedAt: 2 }), entry('c', { updatedAt: 1 })))
  await page.fire(page.box('b'), 'onChange')
  await page.fire(page.box('c'), 'onChange')
  await page.fire(page.button('organize.page.clearSelection'), 'onFocus')
  await page.fire(page.button('organize.page.clearSelection'), 'onClick')
  assert.equal(page.react.focused, page.box('b'))
  for (const name of ['a', 'b', 'c']) await page.fire(page.box(name), 'onChange')
  await page.fire(page.box('organize.selectAll'), 'onFocus')
  await page.fire(page.box('organize.selectAll'), 'onChange', { target: { checked: false } })
  assert.equal(page.react.all(node => node.props.className === 'dwb-og-batch').length, 0)
  assert.equal(page.react.focused, page.box('a'))
})

test('批量标签菜单：焦点离开、选中清零、进入管理标签时关闭；按钮方向键直接聚焦菜单项', async t => {
  const page = await mountLabelPage(t, list(entry('a'), entry('b')))
  const open = async () => { await page.fire(page.trigger(), 'onClick') }
  const menus = () => page.react.all(node => node.props.role === 'menu').length
  await page.fire(page.box('a'), 'onChange')
  await open()
  await page.fire(page.items()[0], 'onBlur', { relatedTarget: page.items()[1] })
  assert.equal(menus(), 1, '菜单内移动焦点不关闭')
  page.trigger().focus()
  await page.fire(page.trigger(), 'onKeyDown', { key: 'ArrowDown' })
  assert.equal(page.react.focused, page.items()[0])
  page.trigger().focus()
  await page.fire(page.trigger(), 'onKeyDown', { key: 'ArrowUp' })
  assert.equal(page.react.focused, page.items()[5])
  await page.fire(page.items()[5], 'onBlur', { relatedTarget: page.trigger() })
  assert.equal(menus(), 0, 'Shift+Tab 回到按钮后关闭')
  await open()
  await page.fire(page.items()[0], 'onBlur', { relatedTarget: page.button('organize.page.clearLabel') })
  assert.equal(menus(), 0, 'Tab 到清除标签后关闭')
  await open()
  const down = await page.fire(page.trigger(), 'onMouseDown')
  assert.equal(down.defaultPrevented, true, '点按钮收起时不先让菜单失焦')
  await open()
  assert.equal(menus(), 0)
  assert.equal(page.react.focused, page.trigger())
  await open()
  await page.fire(page.box('a'), 'onChange')
  await page.fire(page.box('b'), 'onChange')
  assert.equal(menus(), 0, '重新选择后菜单不再出现')
  await open()
  await page.fire(page.button('organize.page.manage'), 'onClick')
  await page.fire(page.button('organize.page.manageDone'), 'onClick')
  assert.equal(menus(), 0)
})

test('批量标签菜单和按钮不处理带修饰键、组合输入或已处理过的方向键', async t => {
  const page = await mountLabelPage(t, list(entry('a')))
  await page.fire(page.box('a'), 'onChange')
  const ignored = [{ metaKey: true }, { altKey: true }, { ctrlKey: true }, { shiftKey: true }, { isComposing: true }, { nativeEvent: { isComposing: true } }, { defaultPrevented: true }]
  for (const extra of ignored) await page.fire(page.trigger(), 'onKeyDown', { key: 'ArrowDown', ...extra })
  assert.equal(page.items().length, 0)
  await page.fire(page.trigger(), 'onClick')
  for (const extra of ignored) {
    for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End']) await page.fire(page.items()[0], 'onKeyDown', { key, ...extra })
    assert.equal(page.react.focused, page.items()[0], JSON.stringify(extra))
  }
})
