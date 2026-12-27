/**
 * 新会话卡片的网页部分：在构建好的
 * lib/client.js 里挂一张卡，宿主的两个路由换成替身。待回答时整张卡片是重点，「新建会话」是推荐项（标 ⌘↵），
 * 「在当前会话处理」是另一行；要用完全权限而当前会话不是时，点「新建会话」和按 ⌘↵ 都先弹官方的完全权限确认，
 * 确认了才发开始的请求；当前会话的权限是 custom 时，默认选项也能直接开始。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadClient, textOf } from './react-harness.mjs'
import { validateStartOptions } from '../lib/session-cards-state.js'

const FULL = 'danger-full-access'
const CHOICES = {
  workspaces: [{ id: 'w1', title: 'repo', path: '/work/repo' }],
  presets: [{ id: 'standard', name: '标准模式' }],
  models: [{ provider: 'p', model: 'pro', name: 'Pro', efforts: [{ id: 'high', name: '高' }], defaultEffort: 'high' }],
  permissions: ['read-only', 'workspace-write', FULL].map(value => ({ value, name: value })),
  worktree: false,
}

/** 在一棵子树里找第一个带某个类名的节点。 */
function findIn(root, className) {
  if (root === null || root === undefined || typeof root === 'string') return undefined
  if (typeof root.props?.className === 'string' && root.props.className.split(' ').includes(className)) return root
  for (const child of root.children ?? []) {
    const hit = findIn(child, className)
    if (hit !== undefined) return hit
  }
  return undefined
}

/**
 * 挂一张卡。
 * @param {object} t 测试上下文。
 * @param {{proposed?: object, current?: object, lastModel?: object | null, contextFails?: (() => Response) | null, actFails?: (() => Response) | null, translate?: (key: string, params?: object) => string, state?: string, latestTurn?: number}} options
 *   模型定的选项、当前会话的选项、宿主记住的上一次选的模型；读选项、卡片动作的请求要失败时给出宿主的回答（抛错就是没连上）；
 *   词典替身（缺省只回键名，要看参数时换成带参数的）；卡片的状态（缺省待处理）；最新一轮是第几轮（缺省就是这张卡所在的轮次）。
 */
async function mountCard(t, { choices = CHOICES, proposed = {}, current = { workspaceId: 'w1', agentPreset: 'standard', model: { provider: 'p', model: 'pro' }, reasoningEffort: 'high', permission: 'workspace-write' }, lastModel = null, contextFails = null, actFails = null, translate = key => key, state = 'pending', latestTurn = 2 } = {}) {
  const sent = []
  const fetch = async (url, init) => {
    const path = String(url)
    // 读的是 current 和 contextFails 现在的值：卡片挂上以后，测试可以改当前会话的选项或让读取失败。
    if (path.startsWith('api/dsh-workbench.session-cards.context?')) return contextFails ? contextFails() : Response.json({ ok: true, value: { current, lastModel, choices } })
    if (path === 'api/dsh-workbench.session-cards.act') {
      const body = JSON.parse(init.body)
      sent.push(body)
      if (actFails) return actFails()
      // 和宿主的 act 路由一样，开始前按模型目录核对选项，不在目录里的回 invalid-options。
      if (body.verb === 'start') {
        try {
          validateStartOptions(body.options, choices)
        } catch (error) {
          if (error?.code !== 'invalid-options') throw error
          return Response.json({ ok: false, error: { code: 'invalid-options', field: error.field } }, { status: 400 })
        }
      }
      return Response.json({ ok: true, value: { childId: 'child-1' } })
    }
    throw new Error(`没准备的请求 ${path}`)
  }
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { fetch })
  const { react } = client
  const card = { id: 'c1', turn: 2, order: 0, title: '更正发布页', brief: '只改说明', options: proposed, state }
  const app = { t: translate, ctx: { remote: {}, uiWorkspace: { openSession() {} } } }
  react.mount(react.React.createElement(client.get('SessionCard'), { app, card, sessionId: 's-parent', latestTurn, useSessionStatus: () => undefined }))
  t.after(() => react.unmount())
  await react.settle()
  const button = label => react.one(node => node.type === 'ui.Button' && textOf(node) === label, `「${label}」按钮`)
  const confirms = () => react.all(node => node.type === 'ui.Modal')
  const root = () => react.one(node => node.props?.['data-testid'] === 'dwb-session-card', '卡片')
  const rows = () => react.all(node => node.props?.className === 'dwb-ch-opt')
  const row = at => rows()[at]
  /** [文字, 状态, 强调, 停用, 行尾] */
  const shape = node => [textOf(findIn(node, 'dwb-ch-opt-label')), node.props['data-state'] ?? 'idle', node.props['data-emph'] !== undefined, node.props.disabled === true, findIn(node, 'dwb-ch-spin') === undefined ? (findIn(node, 'dwb-ch-opt-end')?.children.find(child => typeof child !== 'string')?.type ?? '') : 'spin']
  const alerts = () => react.all(node => node.props?.role === 'alert').map(textOf)
  const retry = () => react.one(node => node.props?.className === 'dwb-ch-link', '「重试」')
  return {
    client, react, sent, button, confirms, root, rows, row, shape, alerts, retry,
    /** 卡片等待时当前会话的选项改了（比如在官方的权限菜单里换了权限）。 */
    setChoices(next) { choices = next },
    setCurrent(next) { current = next },
    /** 之后再读选项时宿主这样回答。 */
    setContextFails(answer) { contextFails = answer },
    /** 按 ⌘↵：执行这个会话登记的推荐项。 */
    nextStep() {
      assert.equal(client.get('nextStepOf')('s-parent'), 'card:c1')
      assert.equal(client.get('runNextStep')('s-parent'), true)
    },
    /** 在确认框里勾上「我已了解风险」并启用。 */
    async confirm() {
      react.one(node => node.type === 'ui.Checkbox', '确认框的勾选').props.onChange()
      await react.settle()
      react.fire(button('scard.confirm.enable'), 'onClick')
      await react.settle()
    },
  }
}

test('待回答：题目和说明在顶上，「关闭」在右上角；下面一排是「新建会话」（推荐，标 ⌘↵）、「选项」、「在当前会话处理」', async (t) => {
  const card = await mountCard(t)
  assert.equal(card.root().props['data-focus'], '')
  assert.equal(card.root().props['data-state'], 'pending')
  assert.deepEqual(card.rows().map(card.shape), [['ask.new', 'idle', true, false, 'ui.ShortcutKeys'], ['scard.here', 'idle', false, false, '']])
  assert.deepEqual(card.root().children.map(node => node.props.className), ['dwb-ch-head', 'dwb-ch-inset'])
  const [head, body] = card.root().children
  assert.equal(textOf(findIn(head, 'dwb-ch-title')), '更正发布页')
  assert.equal(textOf(findIn(head, 'dwb-ch-desc')), '只改说明')
  assert.deepEqual(card.react.all(node => node.type === 'ui.Button' && head.children.includes(node)).map(node => node.props['aria-label']), ['scard.close'])
  assert.deepEqual(findIn(body, 'dwb-ch-opts').children.map(node => textOf(findIn(node, 'dwb-ch-opt-label') ?? node)), ['ask.new', 'scard.options', 'scard.here'], '「选项」紧跟在「新建会话」后面')
  assert.ok(findIn(body, 'dwb-scard-summary'), '下面写着现在的选项')
  assert.equal(card.react.one(node => node.type === 'ui.Button' && card.react.all(other => other === node).length === 1 && node.props['aria-label'] === 'scard.close', '关闭').props['aria-label'], 'scard.close')
  assert.equal(card.client.get('nextStepOf')('s-parent'), 'card:c1')
  card.react.fire(card.row(1), 'onClick')
  await card.react.settle()
  assert.deepEqual(card.sent.map(body => body.verb), ['here'])
})

test('选项还没读出来时两行都停用，⌘↵ 不登记；读出来以后恢复', async (t) => {
  const gate = Promise.withResolvers()
  const card = await mountCard(t, { contextFails: () => gate.promise.then(() => Response.json({ ok: true, value: { current: { workspaceId: 'w1', agentPreset: 'standard', permission: 'workspace-write' }, lastModel: null, choices: CHOICES } })) })
  assert.deepEqual(card.rows().map(row => row.props.disabled), [true, true])
  assert.equal(card.client.get('nextStepOf')('s-parent'), undefined)
  gate.resolve()
  await card.react.settle()
  assert.deepEqual(card.rows().map(row => row.props.disabled), [false, false])
  assert.equal(card.client.get('nextStepOf')('s-parent'), 'card:c1')
})

test('旧一轮的待处理卡片照样是重点、能点，只是不登记 ⌘↵', async (t) => {
  const card = await mountCard(t, { latestTurn: 3 })
  assert.equal(card.root().props['data-focus'], '')
  assert.deepEqual(card.rows().map(card.shape), [['ask.new', 'idle', true, false, ''], ['scard.here', 'idle', false, false, '']])
  assert.equal(card.client.get('nextStepOf')('s-parent'), undefined)
  card.react.fire(card.row(1), 'onClick')
  await card.react.settle()
  assert.deepEqual(card.sent.map(body => body.verb), ['here'])
})

test('发送中：点了哪一行哪一行转圈，另一行变灰；宿主答完恢复', async (t) => {
  const gate = Promise.withResolvers()
  const card = await mountCard(t, { actFails: () => gate.promise.then(() => Response.json({ ok: true })) })
  card.react.fire(card.row(1), 'onClick')
  await card.react.settle()
  assert.equal(card.root().props['data-focus'], '')
  assert.deepEqual(card.rows().map(card.shape), [['ask.new', 'muted', false, true, ''], ['scard.here', 'idle', true, true, 'spin']])
  assert.equal(card.client.get('nextStepOf')('s-parent'), undefined)
  gate.resolve()
  await card.react.settle()
  assert.deepEqual(card.rows().map(card.shape), [['ask.new', 'idle', true, false, 'ui.ShortcutKeys'], ['scard.here', 'idle', false, false, '']])
  assert.deepEqual(card.sent.map(body => body.verb), ['here'])
})

test('操作失败：回到待回答，卡片里多一行原因和「重试」，重试重做上一次点的', async (t) => {
  let calls = 0
  const actFails = () => {
    calls += 1
    return calls === 1 ? Response.json({ ok: false, error: { code: 'act-failed' } }, { status: 500 }) : Response.json({ ok: true })
  }
  const card = await mountCard(t, { actFails, translate: (key, params) => (params === undefined ? key : `${key}(${Object.values(params).join('|')})`) })
  card.react.fire(card.row(1), 'onClick')
  await card.react.settle()
  assert.equal(card.root().props['data-focus'], '')
  assert.deepEqual(card.rows().map(row => row.props.disabled), [false, false])
  assert.deepEqual(card.alerts(), ['scard.failed(scard.error.other)choice.retry'])
  card.react.fire(card.retry(), 'onClick')
  await card.react.settle()
  assert.deepEqual(card.sent.map(body => body.verb), ['here', 'here'])
  assert.deepEqual(card.alerts(), [])
})

test('选了以后同样收起：开了会话只留「新建会话」和勾，在当前会话处理只留那一项；关掉了是「2 个选项，没有选」', async (t) => {
  const started = await mountCard(t, { state: 'started', translate: withParams })
  assert.equal(started.root().props['data-focus'], undefined)
  assert.deepEqual(started.rows().map(started.shape), [['ask.new', 'chosen', false, true, 'ui.IconCheckOutlineRegular'], ['scard.here', 'muted', false, true, '']])
  assert.equal(textOf(started.react.one(node => node.props?.className === 'dwb-ch-more', '其余 1 项')), 'choice.more(1)')

  const here = await mountCard(t, { state: 'here', translate: withParams })
  // 选中的那一行留在上面，没选的收在「其余 N 项」后面（按画出来的先后找）。
  assert.deepEqual(here.rows().map(here.shape), [['scard.here', 'chosen', false, true, 'ui.IconCheckOutlineRegular'], ['ask.new', 'muted', false, true, '']])
  assert.deepEqual(here.react.all(node => node.props?.className === 'dwb-ch-desc dwb-scard-note').map(textOf), [], '选中的那一行已经说明了，不再另写一句')

  const dismissed = await mountCard(t, { state: 'dismissed', translate: withParams })
  assert.deepEqual(dismissed.rows().map(dismissed.shape), [['ask.new', 'muted', false, true, ''], ['scard.here', 'muted', false, true, '']])
  assert.equal(textOf(dismissed.react.one(node => node.props?.className === 'dwb-ch-more', '没有选')), 'choice.none(2)')
  assert.deepEqual(dismissed.react.all(node => node.props?.className === 'dwb-ch-desc dwb-scard-note').map(textOf), ['scard.dismissedNote'], '关闭没有对应的选项行，说明照旧留着')
  assert.equal(started.client.get('nextStepOf')('s-parent'), undefined)
})

test('已开始的卡片从子会话列表读到中断结果，不能把上一次等待显示成完成', async t => {
  const client = loadClient(new URL('../lib/client.js', import.meta.url), {
    fetch: async () => Response.json({ ok: true, value: { current: {}, choices: CHOICES } }),
  })
  const { react } = client
  const card = { id: 'c1', state: 'started', turn: 1, childId: 'child', title: '核对说明', report: { state: 'waiting' } }
  const child = { id: 'child', running: false, projectionValues: { workbenchSessionCards: { turnOutcome: 'interrupted' } } }
  react.mount(react.React.createElement(client.get('SessionCards'), {
    app: { t: key => key, ctx: { remote: {} } }, sessionId: 'parent', turn: { turn: 1 },
    useProjection: () => ({ lastTurn: 1, cards: [card] }),
    useSessions: select => select({ byId: { child } }),
    useSessionStatus: select => select(new Map([['child', { running: false }]])),
  }))
  t.after(() => react.unmount())
  await react.settle()
  assert.equal(textOf(react.one(node => node.props?.className === 'dwb-scard-state')), 'scard.state.interrupted')
  assert.equal(react.one(node => node.type === 'ui.StateDot').props.state, 'warning')
})

/** 同一组父子关系，刷新时数据不变。官方投影加载状态随会话列表一起发布。 */
async function mountLinks(t) {
  const links = [{ childId: 'child', parentId: 'parent', title: '核对说明', startedAt: 1 }]
  const client = loadClient(new URL('../lib/client.js', import.meta.url), {
    fetch: async () => Response.json({ ok: true, value: { links } }),
  })
  const source = initial => {
    const listeners = new Set()
    return {
      getSnapshot: () => initial,
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
      publish(next) { initial = next; for (const listener of [...listeners]) listener() },
    }
  }
  const list = source({ byId: { child: { id: 'child', running: false }, parent: { id: 'parent', displayTitle: '' } } })
  let activity, menu
  const ctx = {
    sessions: { list }, workspaces: { list: source({}) }, uiSession: { sessionStatus: source(new Map()) }, locale: source('zh'),
    effect: fn => fn(), on: () => () => {}, slots: { inject: () => () => {} },
    inject(_services, apply) { apply(ctx); return { dispose() {} } },
    sessionPanelActivities: { register(value) { activity = value; return () => {} } },
    contextMenus: { register(value) { menu = value; return () => {} } },
  }
  const translate = (key, params) => params?.name ?? params?.title ?? key
  const dispose = client.get('applySessionLinks')({ ctx, t: translate, store: { has: () => false } })
  t.after(() => { client.react.unmount(); dispose() })
  await client.react.settle()
  return { client, ctx, list, menu, panel: activity.observe('parent') }
}

test('关联会话只在下次重读时重试失败的投影，加载中和已读完不重复请求', async t => {
  const { client, ctx, list, panel } = await mountLinks(t)
  const requests = []
  const publish = state => list.publish({ ...list.getSnapshot(), projectionsBySession: { child: { state } } })
  ctx.sessions.refreshProjections = async id => { requests.push(id); publish('loading') }
  const reload = async () => { client.get('linksRequestReload')(); await client.react.settle() }
  const unsubscribe = panel.subscribe(() => {})
  t.after(unsubscribe)
  await reload()
  assert.deepEqual(requests, ['child'])
  publish('error')
  publish('error')
  assert.deepEqual(requests, ['child'])
  await reload()
  assert.deepEqual(requests, ['child', 'child'])
  publish('ready')
  await reload()
  assert.equal(requests.length, 2)
})

test('关联清单用卡片的错误用语，快照缺少归档或会话列表时仍能显示可用操作', async t => {
  const { client, list, menu, panel } = await mountLinks(t)
  const { react } = client
  const child = { id: 'child', projectionValues: { workbenchSessionCards: { turnOutcome: 'error' } } }
  list.publish({ byId: { ...list.getSnapshot().byId, child } })
  const [row] = panel.getSnapshot()
  assert.equal(row.status, 'failed')
  assert.equal(row.details?.statusText, 'scard.state.error')
  const sourceAction = () => menu.resolve({ sessionId: 'child' }).find(item => item.id === 'open-source')
  assert.ok(!sourceAction().disabled)
  react.mount(react.React.createElement(client.get('LinksFromRow'), { sessionId: 'child' }))
  const from = react.one(node => node.type === 'button')
  assert.equal(textOf(from), 'parent')
  assert.equal(from.props['aria-label'], 'parent')
  react.update(react.React.createElement(client.get('LinksRowActions'), { itemId: 'child' }))
  assert.equal(react.all(node => node.type === 'button').length, 1)
  list.publish({})
  await react.settle()
  assert.equal(react.all(node => node.type === 'button').length, 0)
  assert.equal(sourceAction().disabled, true)
})

test('撤回和过期沿用关闭卡片的收起样式，只替换状态文字', async t => {
  for (const [state, note] of [['withdrawn', 'scard.withdrawnNote'], ['expired', 'scard.expiredNote']]) {
    const card = await mountCard(t, { state })
    assert.deepEqual(card.rows().map(card.shape), [['ask.new', 'muted', false, true, ''], ['scard.here', 'muted', false, true, '']])
    assert.deepEqual(card.react.all(node => node.props?.className === 'dwb-ch-desc dwb-scard-note').map(textOf), [note])
  }
})

test('Start with the full access the model proposed asks first; nothing starts until it is confirmed', async (t) => {
  const card = await mountCard(t, { proposed: { permission: FULL } })
  card.react.fire(card.row(0), 'onClick')
  await card.react.settle()
  assert.equal(card.confirms().length, 1)
  assert.deepEqual(card.sent, [])
  await card.confirm()
  assert.equal(card.confirms().length, 0)
  assert.equal(card.sent.length, 1)
  assert.equal(card.sent[0].verb, 'start')
  assert.equal(card.sent[0].options.permission, FULL)
})

test('⌘↵ on such a card asks the same; cancelling starts nothing', async (t) => {
  const card = await mountCard(t, { proposed: { permission: FULL } })
  card.nextStep()
  await card.react.settle()
  assert.equal(card.confirms().length, 1)
  card.react.fire(card.button('scard.confirm.cancel'), 'onClick')
  await card.react.settle()
  assert.equal(card.confirms().length, 0)
  assert.deepEqual(card.sent, [])
})

test('no question when this session already has full access, or the card does not use it', async (t) => {
  const already = await mountCard(t, { proposed: { permission: FULL }, current: { workspaceId: 'w1', agentPreset: 'standard', model: { provider: 'p', model: 'pro' }, permission: FULL } })
  already.react.fire(already.row(0), 'onClick')
  await already.react.settle()
  assert.equal(already.confirms().length, 0)
  assert.equal(already.sent[0].options.permission, FULL)
})

/** 当前会话是完全权限时挂上的卡：默认选项就是完全权限，不用确认。 */
const FULL_SESSION = { workspaceId: 'w1', agentPreset: 'standard', model: { provider: 'p', model: 'pro' }, reasoningEffort: 'high', permission: FULL }

test('Start asks first when this session lost full access while the card waited', async (t) => {
  const card = await mountCard(t, { current: { ...FULL_SESSION } })
  card.setCurrent({ ...FULL_SESSION, permission: 'workspace-write' })
  card.react.fire(card.row(0), 'onClick')
  await card.react.settle()
  assert.equal(card.confirms().length, 1)
  assert.deepEqual(card.sent, [])
  await card.confirm()
  assert.equal(card.sent.length, 1)
  assert.equal(card.sent[0].options.permission, FULL)
})

test('⌘↵ asks the same after this session lost full access', async (t) => {
  const card = await mountCard(t, { current: { ...FULL_SESSION } })
  card.setCurrent({ ...FULL_SESSION, permission: 'read-only' })
  card.nextStep()
  await card.react.settle()
  assert.equal(card.confirms().length, 1)
  assert.deepEqual(card.sent, [])
})

test('Start starts nothing and says why when this session options cannot be read again', async (t) => {
  const card = await mountCard(t, { current: { ...FULL_SESSION } })
  card.setContextFails(() => Response.json({ ok: false, error: { code: 'session-not-found' } }, { status: 404 }))
  card.react.fire(card.row(0), 'onClick')
  await card.react.settle()
  assert.equal(card.confirms().length, 0)
  assert.deepEqual(card.sent, [])
  assert.deepEqual(card.alerts(), ['scard.failedchoice.retry'])
})

test('full access chosen in the options is confirmed there once; Start then goes ahead', async (t) => {
  const card = await mountCard(t)
  card.react.fire(card.react.one(node => node.props?.className === 'dwb-ch-btn dwb-scard-toggle', '「选项」'), 'onClick')
  await card.react.settle()
  const permission = card.react.one(node => node.type === 'ui.Menu' && node.props.items.some(item => item.id === FULL), '权限下拉')
  permission.props.onSelect(FULL)
  await card.react.settle()
  assert.equal(card.confirms().length, 1)
  await card.confirm()
  card.react.fire(card.row(0), 'onClick')
  await card.react.settle()
  assert.equal(card.confirms().length, 0)
  assert.equal(card.sent.length, 1)
  assert.equal(card.sent[0].options.permission, FULL)
})

test('a custom permission on this session still gives defaults that start (workspace write)', async (t) => {
  const card = await mountCard(t, { current: { workspaceId: 'w1', agentPreset: 'standard', model: { provider: 'p', model: 'pro' } } })
  card.react.fire(card.row(0), 'onClick')
  await card.react.settle()
  assert.equal(card.confirms().length, 0)
  assert.equal(card.sent[0].options.permission, 'workspace-write')
})

test('a remembered model that was removed falls back to this session\'s model, and Start goes ahead', async (t) => {
  const card = await mountCard(t, { lastModel: { provider: 'p', model: 'gone' } })
  card.react.fire(card.row(0), 'onClick')
  await card.react.settle()
  assert.equal(card.sent.length, 1)
  assert.deepEqual(card.sent[0].options.model, { provider: 'p', model: 'pro' })
  assert.deepEqual(card.alerts(), [], 'no error under the card')
})

/** 带参数的词典替身：看得出原因里填的是哪一句。 */
const withParams = (key, params) => params === undefined ? key : `${key}(${Object.values(params).join('|')})`
/** 宿主答一个错误码。 */
const failing = (status, code) => () => Response.json({ ok: false, error: { code } }, { status })
/** 卡片上选项摘要那一行。 */
const summaryOf = card => card.react.all(node => node.props.className === 'dwb-scard-summary').map(textOf)

test('options that fail to load say why in the card\'s own words, not as the error code', async (t) => {
  const card = await mountCard(t, { contextFails: failing(404, 'session-unavailable'), translate: withParams })
  assert.deepEqual(summaryOf(card), ['scard.loadFailed(scard.error.session-unavailable)'])
})

test('a code the card has no words for gets one generic sentence; no connection says the connection failed', async (t) => {
  const unknown = await mountCard(t, { contextFails: failing(500, 'context-failed'), translate: withParams })
  assert.deepEqual(summaryOf(unknown), ['scard.loadFailed(scard.error.other)'])
  const offline = await mountCard(t, { contextFails: () => { throw new TypeError('fetch failed') }, translate: withParams })
  assert.deepEqual(summaryOf(offline), ['scard.loadFailed(scard.error.unknown)'])
})

test('a card action that fails with a code the card has no words for shows the same generic sentence', async (t) => {
  const card = await mountCard(t, { actFails: failing(500, 'act-failed'), translate: withParams })
  card.react.fire(card.row(1), 'onClick')
  await card.react.settle()
  assert.deepEqual(card.alerts(), ['scard.failed(scard.error.other)choice.retry'])
})

test('开始前模型失效时更新目录，重选后才提交', async t => {
  const card = await mountCard(t, { translate: (key, params) => params?.reason ?? key })
  const choices = { ...CHOICES, models: [{ ...CHOICES.models[0], model: 'next', name: 'Next' }] }
  card.setChoices(choices)
  card.nextStep()
  await card.react.settle()
  assert.deepEqual(card.sent, [])
  assert.match(card.alerts().join(''), /invalid-options/)
  const select = card.react.instancesOf(card.client.get('WorkbenchSelect')).find(item => item.props.label === 'scard.model')
  assert.deepEqual(select.props.options.map(option => option.id), ['p/next'])
  select.props.onChange('p/next')
  await card.react.settle()
  card.nextStep()
  await card.react.settle()
  assert.equal(card.sent[0].options.model.model, 'next')
  assert.deepEqual(card.alerts(), [])
})

for (const [field, changes, label] of [
  ['worktree', { worktree: false }, 'scard.worktree.none'],
  ['permission', { permissions: [] }, 'scard.permission.clear'],
  ['reasoningEffort', { models: [{ ...CHOICES.models[0], efforts: [] }] }, 'scard.effort.clear'],
]) {
  test('开始前选项失效时保留原选择，允许明确移除后重试 ' + field, async t => {
    const choices = { ...CHOICES, worktree: true }
    const card = await mountCard(t, { choices, proposed: { worktree: true }, translate: withParams })
    card.setChoices({ ...choices, ...changes })
    card.nextStep()
    await card.react.settle()
    assert.deepEqual(card.sent, [])
    assert.match(card.alerts().join(''), /invalid-options/)
    card.react.fire(card.button(label), 'onClick')
    await card.react.settle()
    card.react.fire(card.retry(), 'onClick')
    await card.react.settle()
    assert.equal(card.sent.length, 1)
    assert.equal(card.sent[0].options[field], field === 'worktree' ? false : undefined)
    assert.deepEqual(card.alerts(), [])
  })
}

test('初读失败可单独重试，当前会话动作不依赖目录', async t => {
  const card = await mountCard(t, { contextFails: failing(503, 'context-failed') })
  assert.deepEqual(card.rows().map(row => row.props.disabled), [true, false])
  assert.equal(card.client.get('nextStepOf')('s-parent'), undefined)
  card.setContextFails(null)
  card.react.fire(card.retry(), 'onClick')
  await card.react.settle()
  assert.deepEqual(card.rows().map(row => row.props.disabled), [false, false])
  assert.equal(card.client.get('nextStepOf')('s-parent'), 'card:c1')
})

test('一轮有几项提议：先露出第一张还没处理或已经开了会话的，其余收在「另有 N 项」后面，点开全部列出', async t => {
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { fetch: async () => Response.json({ ok: true, value: { current: {}, choices: CHOICES } }) })
  const { react } = client
  const lead = client.get('leadCardOf')
  assert.equal(lead([{ id: 1, state: 'dismissed' }, { id: 2, state: 'pending' }, { id: 3, state: 'started' }]).id, 2)
  assert.equal(lead([{ id: 1, state: 'here' }, { id: 2, state: 'expired' }]).id, 1)
  const card = (id, state = 'pending') => ({ id, turn: 1, order: 0, title: id, brief: '说明', options: {}, state })
  const view = cards => react.React.createElement(client.get('SessionCards'), {
    app: { t: withParams, ctx: { remote: {} } }, sessionId: 's1', turn: { turn: 1 }, useProjection: () => ({ lastTurn: 1, cards }), useSessionStatus: () => undefined,
  })
  react.mount(view([card('甲'), card('乙'), card('丙')]))
  t.after(() => react.unmount())
  await react.settle()
  const titles = () => react.all(node => node.props?.className === 'dwb-ch-title').map(textOf)
  const rest = () => react.all(node => node.props?.className === 'dwb-scards-rest')
  assert.deepEqual(titles(), ['甲'])
  assert.equal(textOf(rest()[0]), 'scard.rest(2)')
  react.fire(rest()[0], 'onClick')
  await react.settle()
  assert.deepEqual(titles(), ['甲', '乙', '丙'])
  assert.equal(textOf(rest()[0]), 'choice.collapse')
  react.fire(rest()[0], 'onClick')
  react.update(view([card('甲', 'dismissed'), card('乙'), card('丙')]))
  await react.settle()
  assert.deepEqual(titles(), ['乙'], '关掉一张，露出下一张')
  react.update(view([card('甲')]))
  await react.settle()
  assert.deepEqual(rest(), [], '只有一项时不收')
})

test('重名模型在选项摘要和菜单中标明提供商，不重名的仍只显示模型名', async t => {
  const models = [
    { ...CHOICES.models[0], providerName: 'First' },
    { ...CHOICES.models[0], provider: 'q', providerName: 'Second' },
    { provider: 'p', model: 'solo', name: 'Solo' },
  ]
  const card = await mountCard(t, { choices: { ...CHOICES, models } })
  assert.match(summaryOf(card)[0], /First/)
  card.react.fire(findIn(card.root(), 'dwb-scard-toggle'), 'onClick')
  await card.react.settle()
  const select = card.react.instancesOf(card.client.get('WorkbenchSelect')).find(item => item.props.label === 'scard.model')
  assert.deepEqual(select.props.options.map(item => item.label), ['Pro · First', 'Pro · Second', 'Solo'])
})

test('选项目录按会话复用，读入新会话时释放过期目录', async t => {
  const client = loadClient(new URL('../lib/client.js', import.meta.url), {
    fetch: async () => Response.json({ ok: true, value: { current: {}, choices: CHOICES } }),
  })
  const load = client.get('loadCardContext'), cache = client.get('cardContexts')
  const app = { ctx: { remote: {} } }
  const first = await load(app, 'one')
  assert.equal(await load(app, 'one'), first)
  cache.get('one').at -= 16000
  await load(app, 'two')
  assert.deepEqual([...cache.keys()], ['two'])
})

for (const [field, key, label, replacement] of [
  ['workspace', 'workspaceId', 'scard.workspace', 'w1'],
  ['preset', 'agentPreset', 'scard.preset', 'standard'],
]) test('重新打开提议时保留已移除的指定选项，重新选择后才能启动 ' + field, async t => {
  const card = await mountCard(t, { proposed: { [key]: 'removed' }, translate: withParams })
  assert.match(textOf(findIn(card.root(), 'dwb-scard-summary')), /removed/)
  assert.match(card.alerts().join(''), new RegExp('scard.field.' + field))
  card.nextStep()
  await card.react.settle()
  assert.deepEqual(card.sent, [])
  const select = card.react.instancesOf(card.client.get('WorkbenchSelect')).find(item => item.props.label === label)
  assert.equal(select.props.value, 'removed')
  select.props.onChange(replacement)
  await card.react.settle()
  assert.deepEqual(card.alerts(), [])
  card.react.fire(card.row(0), 'onClick')
  await card.react.settle()
  assert.equal(card.sent.length, 1)
  assert.equal(card.sent[0].options[key], replacement)
  assert.deepEqual(card.alerts(), [])
})

test('同名工作区附上能区分开的最短路径，名称不重复的不附', () => {
  const suffixes = loadClient(new URL('../lib/client.js', import.meta.url)).get('workspacePathSuffixes')
  const titleOf = item => item.title
  const of = rows => Object.fromEntries(suffixes(rows, titleOf))
  assert.deepEqual(of([{ id: 'a', title: 'app', path: '/w/one/app' }, { id: 'b', title: 'app', path: '/w/two/app' }, { id: 'c', title: 'docs', path: '/w/docs' }]),
    { a: 'one/app', b: 'two/app' })
  assert.deepEqual(of([{ id: 'a', title: '接口', path: 'C:\\w\\api' }, { id: 'b', title: '接口', path: 'C:\\w\\server' }]), { a: 'api', b: 'server' })
  // 主文件夹相同的两个工作区没有能区分的一段，写全路径；没有路径的不附。
  assert.deepEqual(of([{ id: 'a', title: 'x', path: '/w/x' }, { id: 'b', title: 'x', path: '/w/x' }, { id: 'c', title: 'x' }]), { a: 'w/x', b: 'w/x' })
})
