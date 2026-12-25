/**
 * 卡片 A 的网页部分：在构建好的 lib/client.js 里挂这一轮
 * 末尾的卡片区，宿主的动作路由用替身。卡片 A 和卡片 B 一样挂在这一轮末尾，待回答时整张卡片是重点，「新建会话」
 * 是推荐项（标 ⌘↵），「在当前会话处理」是另一行（焦点在页面上时标 Esc），选项行和菜单走 /act，失败时多一行
 * 原因和「重试」；⌘↵ 是下一步框的推荐动作，Esc 只在焦点在页面上时回答「在当前会话处理」；工具行按结果写，
 * 插件页那一行的设置选了就存。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildPacks } from '../scripts/build-packs.mjs'
import { loadClient, textOf } from './react-harness.mjs'

const CLIENT = new URL('../lib/client.js', import.meta.url)
const ACT = 'api/dsh-workbench.session-cards.act'

/** 词典替身：带参数时把参数接在键后面，好断言参数也对。 */
const t = (key, params) => (params === undefined ? key : `${key}:${Object.values(params).join(',')}`)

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

/** 替身元素（照 next-step-keys.test.mjs）：selectors 是它符合的选择器，parent 是上一层。 */
class FakeElement {
  constructor({ selectors = [], attributes = {}, parent = null, editable = false } = {}) {
    this.selectors = new Set(selectors)
    this.attributes = attributes
    this.parent = parent
    this.isContentEditable = editable || (parent?.isContentEditable ?? false)
  }

  matches(selector) {
    return String(selector).split(',').some(part => this.selectors.has(part.trim()))
  }

  closest(selector) {
    for (let node = this; node !== null; node = node.parent) if (node.matches(selector)) return node
    return null
  }

  getAttribute(name) {
    return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null
  }

  checkVisibility() {
    return true
  }
}

/** 有 overlays 的 document 替身：querySelectorAll 只返回符合选择器的那几个。 */
function fakeDocument() {
  return { overlays: [], activeElement: null, querySelectorAll(selector) { return this.overlays.filter(node => node.matches(selector)) }, querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null } }
}

const expectedCurrent = { workspaceId: 'w1', agentPreset: 'standard', model: { provider: 'p', model: 'pro' }, permission: 'read-only' }
const contextReply = () => Response.json({ ok: true, value: {
  current: expectedCurrent,
  choices: { workspaces: [{ id: 'w1' }], presets: [{ id: 'standard' }], models: [expectedCurrent.model], permissions: [{ value: 'read-only' }] },
} })

/** 宿主替身：动作路由按 replies 依次回答。 */
function fakeHost(replies = []) {
  const requests = []
  const fetch = async (url, init) => {
    if (String(url) === ACT) {
      requests.push(JSON.parse(init.body))
      const reply = replies.shift() ?? { body: { ok: true } }
      return Response.json(reply.body, { status: reply.status ?? 200 })
    }
    return contextReply()
  }
  return { fetch, requests }
}

const base = { turn: 2, order: 0, brief: 'b', options: {} }
const pendingA = { ...base, id: 'a1', title: '整理发布说明', state: 'pending', kind: 'ask' }

/** 挂这一轮末尾的卡片区；view(cards) 给出换一组卡时的新根元素。 */
async function mountTurn(t0, { cards = [pendingA], latestTurn = 2, host = fakeHost(), navigation, pluginManager, clientFile = CLIENT, document, window } = {}) {
  const globals = { fetch: host.fetch, ...(document === undefined ? {} : { document, Element: FakeElement }), ...(window === undefined ? {} : { window }) }
  const client = loadClient(clientFile, globals)
  const { react } = client
  const services = { pluginNavigation: navigation, 'remote.pluginManager': pluginManager }
  const app = { t, ctx: { get: name => services[name], remote: {}, uiWorkspace: { openSession() {} } } }
  const view = list => react.React.createElement(client.get('SessionCards'), {
    app, turn: { turn: 2 }, sessionId: 's1', useProjection: () => ({ lastTurn: latestTurn, cards: list }), useSessionStatus: () => undefined,
  })
  react.mount(view(cards))
  t0.after(() => react.unmount())
  await react.settle()
  const rows = () => react.all(node => node.props?.className === 'dwb-ch-opt')
  const row = at => rows()[at]
  /** [文字, 状态, 强调, 停用, 行尾] */
  const shape = node => [textOf(findIn(node, 'dwb-ch-opt-label')), node.props['data-state'] ?? 'idle', node.props['data-emph'] !== undefined, node.props.disabled === true, findIn(node, 'dwb-ch-spin') === undefined ? (findIn(node, 'dwb-ch-opt-end')?.children.find(child => typeof child !== 'string')?.type ?? '') : 'spin']
  const alerts = () => react.all(node => node.props?.role === 'alert').map(textOf)
  const retry = () => findIn(react.one(node => node.props?.role === 'alert'), 'dwb-ch-link')
  return { client, react, app, rows, row, shape, alerts, retry, view, menu: () => react.one(node => node.type === 'ui.Menu', '「不再询问」菜单') }
}

test('卡片 A 和卡片 B 一样挂在这一轮末尾；按设置处理的、上一版没有人选的不挂', async (t0) => {
  const cards = [
    { ...base, id: 'b1', title: 'B 待处理', state: 'pending' },
    { ...pendingA, order: 1 },
    { ...base, id: 'a2', order: 2, title: 'A 在卡片上选了在这里做', state: 'here', kind: 'ask', ask: { choice: 'here' } },
    { ...base, id: 'a3', order: 3, title: 'A 按设置在这里做', state: 'here', kind: 'ask', ask: { choice: 'here', auto: 'setting' } },
    { ...base, id: 'a4', order: 4, title: 'A 上一版自己打字回复', state: 'here', kind: 'ask', ask: { choice: 'here', custom: '先放着' } },
    { ...base, id: 'a5', order: 5, title: 'A 开了会话', state: 'started', kind: 'ask', ask: { choice: 'new' }, childId: 'c1', started: {} },
  ]
  const { react } = await mountTurn(t0, { cards })
  react.fire(react.one(node => node.props?.className === 'dwb-scards-rest', '「另有 N 项」'), 'onClick')
  await react.settle()
  const shown = react.all(node => node.props?.['data-testid'] === 'dwb-session-card' || node.props?.['data-testid'] === 'dwb-ask-card')
    .map(node => [node.props['data-testid'], node.props['data-state']])
  assert.deepEqual(shown, [['dwb-session-card', 'pending'], ['dwb-ask-card', 'pending'], ['dwb-session-card', 'here'], ['dwb-session-card', 'started']])
  // 卡片 A 的读屏名字是问句；题目是卡片的标题，说明在它下面。
  const ask = react.one(node => node.props?.['data-testid'] === 'dwb-ask-card', '卡片 A')
  assert.equal(ask.props['aria-label'], 'ask.question')
  assert.equal(textOf(findIn(ask, 'dwb-ch-desc')), 'b')
  assert.equal(textOf(findIn(ask, 'dwb-ch-title')), '整理发布说明')
})

test('点「新建会话」发 start，不带选项；点「在当前会话处理」发 here 和那一句', async (t0) => {
  const host = fakeHost()
  const { react, row } = await mountTurn(t0, { host })
  react.fire(row(0), 'onClick')
  await react.settle()
  react.fire(row(1), 'onClick')
  await react.settle()
  assert.deepEqual(host.requests, [
    { sessionId: 's1', cardId: 'a1', verb: 'start', expectedCurrent },
    { sessionId: 's1', cardId: 'a1', verb: 'here', text: 'scard.hereMessage:整理发布说明' },
  ])
})

test('菜单里选「总是……」带上 remember 做对应的动作；「设置」打开插件页的工作台，打不开时写明去哪里改', async (t0) => {
  const host = fakeHost()
  const opened = []
  const { react, menu, alerts } = await mountTurn(t0, { host, navigation: { openBundle: name => opened.push(name) } })
  assert.deepEqual(menu().props.items.map(item => item.id), ['always-new', 'always-here', 'settings'])
  menu().props.onSelect('always-new')
  await react.settle()
  menu().props.onSelect('always-here')
  await react.settle()
  menu().props.onSelect('settings')
  await react.settle()
  assert.deepEqual(host.requests, [
    { sessionId: 's1', cardId: 'a1', verb: 'start', expectedCurrent, remember: 'always-new' },
    { sessionId: 's1', cardId: 'a1', verb: 'here', text: 'scard.hereMessage:整理发布说明', remember: 'always-here' },
  ])
  assert.deepEqual(opened, ['@miint-sunny/dsh-workbench'])
  assert.deepEqual(alerts(), [])
  react.unmount()

  const second = await mountTurn(t0, { host: fakeHost() })
  second.menu().props.onSelect('settings')
  await second.react.settle()
  assert.deepEqual(second.alerts(), ['ask.settingsUnavailablechoice.retry'])
})

test('「设置」打开插件页里装着本功能的那个包：单装开本台，装合集开合集', async (t0) => {
  const scratch = mkdtempSync(join(tmpdir(), 'dwb-ask-desk-'))
  t0.after(() => rmSync(scratch, { recursive: true, force: true }))
  const desk = buildPacks({ output: join(scratch, 'packs') }).find(pack => pack.name === 'dsh-session-desk')
  const clientFile = pathToFileURL(join(desk.dir, 'lib/client.js'))
  const bundle = (name, enabled = true, installed = true) => ({ name, enabled, installed })
  const openedWith = async listBundles => {
    const opened = []
    const asked = []
    const { react, menu, alerts } = await mountTurn(t0, {
      clientFile, navigation: { openBundle: name => opened.push(name) },
      pluginManager: { listBundles: async options => { asked.push(options); return listBundles(options) } },
    })
    menu().props.onSelect('settings')
    await react.settle()
    assert.deepEqual(asked, [{ names: ['dsh-session-desk', 'dsh-desks'] }])
    assert.deepEqual(alerts(), [])
    react.unmount()
    return opened
  }
  const listed = (...value) => () => ({ ok: true, value })
  assert.deepEqual(await openedWith(listed(bundle('dsh-session-desk'))), ['dsh-session-desk'])
  assert.deepEqual(await openedWith(listed(bundle('dsh-desks'))), ['dsh-desks'])
  // 两样都装着时开本台；本台停用、合集开着时开合集。只是清单里列着、profile 没直接装的不算。
  assert.deepEqual(await openedWith(listed(bundle('dsh-desks'), bundle('dsh-session-desk'))), ['dsh-session-desk'])
  assert.deepEqual(await openedWith(listed(bundle('dsh-session-desk', false), bundle('dsh-desks'))), ['dsh-desks'])
  assert.deepEqual(await openedWith(listed(bundle('dsh-session-desk', true, false), bundle('dsh-desks'))), ['dsh-desks'])
  // 读不到列表时按单装处理。
  assert.deepEqual(await openedWith(() => ({ ok: false, error: { message: 'denied' } })), ['dsh-session-desk'])
  assert.deepEqual(await openedWith(() => { throw new Error('offline') }), ['dsh-session-desk'])
})

test('没开成时写明原因、两行恢复可点；「总是……」的设置没存上时，处理以后在卡下面写一句', async (t0) => {
  const host = fakeHost([
    { status: 409, body: { ok: false, error: { code: 'ask-not-inheritable', reason: 'permission' } } },
    { status: 500, body: { ok: false, error: { code: 'send-failed' } } },
    { status: 503, body: { ok: false, error: { code: 'record-pending' } } },
    { body: { ok: true, notSaved: true } },
  ])
  const { react, row, rows, alerts, menu, view } = await mountTurn(t0, { host })
  react.fire(row(0), 'onClick')
  await react.settle()
  assert.deepEqual(alerts(), ['ask.error.notInheritable:ask.reason.permissionchoice.retry'])
  assert.deepEqual(rows().map(node => node.props.disabled), [false, false])
  react.fire(row(1), 'onClick')
  await react.settle()
  assert.deepEqual(alerts(), ['scard.error.send-failedchoice.retry'])
  // 宿主已经处理、只是没记进会话：写明再选一次只补记。
  react.fire(row(1), 'onClick')
  await react.settle()
  assert.deepEqual(alerts(), ['scard.error.record-pendingchoice.retry'])
  menu().props.onSelect('always-here')
  await react.settle()
  // 宿主处理完，投影里这张卡变成已处理：同一张卡片 A 换成已处理的样子，那一句留着。
  react.update(view([{ ...pendingA, state: 'here', ask: { choice: 'here', remember: 'always-here' } }]))
  await react.settle()
  assert.equal(react.one(node => node.props?.['data-testid'] === 'dwb-session-card', '已处理的卡').props['data-state'], 'here')
  assert.deepEqual(react.all(node => node.props?.role === 'status').map(textOf), ['ask.notSaved'])
})

test('失败后的「重试」重做上一次点的：菜单里的「总是……」也原样重做', async (t0) => {
  const host = fakeHost([{ status: 500, body: { ok: false, error: { code: 'send-failed' } } }])
  const { react, menu, alerts, retry } = await mountTurn(t0, { host })
  menu().props.onSelect('always-here')
  await react.settle()
  assert.deepEqual(alerts(), ['scard.error.send-failedchoice.retry'])
  react.fire(retry(), 'onClick')
  await react.settle()
  const request = { sessionId: 's1', cardId: 'a1', verb: 'here', text: 'scard.hereMessage:整理发布说明', remember: 'always-here' }
  assert.deepEqual(host.requests, [request, request])
  assert.deepEqual(alerts(), [])
})

test('「总是……」没保存时那一句不说下次还会询问：原来的设置可能就是总是新建会话', () => {
  const client = loadClient(CLIENT)
  const zh = client.get('SESSION_CARDS_ZH')['ask.notSaved']
  const en = client.get('SESSION_CARDS_EN')['ask.notSaved']
  assert.doesNotMatch(zh, /询问/)
  assert.match(zh, /原来的设置/)
  assert.doesNotMatch(en, /asked again/i)
  assert.match(en, /previous setting/)
})

test('点了哪一行哪一行转圈、另一行变灰；宿主答完恢复', async (t0) => {
  const gates = []
  const requests = []
  const fetch = async (url, init) => {
    if (String(url) !== ACT) return contextReply()
    requests.push(JSON.parse(init.body))
    const gate = Promise.withResolvers()
    gates.push(gate)
    await gate.promise
    return Response.json({ ok: true })
  }
  const { react, row, rows, shape } = await mountTurn(t0, { host: { fetch, requests } })
  const idle = [['ask.new', 'idle', true, false, 'ui.ShortcutKeys'], ['scard.here', 'idle', false, false, 'ui.ShortcutKeys']]
  assert.deepEqual(rows().map(shape), idle)
  react.fire(row(1), 'onClick')
  await react.settle()
  assert.deepEqual(rows().map(shape), [['ask.new', 'muted', false, true, ''], ['scard.here', 'idle', true, true, 'spin']])
  gates.shift().resolve()
  await react.settle()
  assert.deepEqual(rows().map(shape), idle)
  react.fire(row(0), 'onClick')
  await react.settle()
  assert.deepEqual(rows().map(shape), [['ask.new', 'idle', true, true, 'spin'], ['scard.here', 'muted', false, true, '']])
  gates.shift().resolve()
  await react.settle()
  assert.deepEqual(requests.map(body => body.verb), ['here', 'start'])
})

test('⌘↵：最新一轮的待处理卡片 A 是下一步框的推荐动作（新建会话），按钮上标出键位；旧一轮的不算', async (t0) => {
  const host = fakeHost()
  const { client, react } = await mountTurn(t0, { host })
  assert.equal(client.get('nextStepOf')('s1'), 'card:a1')
  assert.equal(react.all(node => node.type === 'ui.ShortcutKeys').length, 2, 'Esc 和 ⌘↵ 两处键位')
  assert.equal(client.get('runNextStep')('s1'), true)
  await react.settle()
  assert.deepEqual(host.requests, [{ sessionId: 's1', cardId: 'a1', verb: 'start', expectedCurrent }])
  react.unmount()

  const later = fakeHost()
  const older = await mountTurn(t0, { latestTurn: 3, host: later })
  assert.equal(older.client.get('nextStepOf')('s1'), undefined)
  assert.equal(older.react.all(node => node.type === 'ui.ShortcutKeys').length, 0)
  assert.deepEqual(older.rows().map(node => node.props.disabled), [false, false], '旧一轮的卡片照样能点')
  older.react.fire(older.row(0), 'onClick')
  await older.react.settle()
  assert.deepEqual(later.requests.map(body => body.verb), ['start'])
})

test('Esc 的规矩：不带修饰键；焦点在页面上（空的输入框也不算），没有弹窗菜单、会话没在运行、没有待处理的交互才算', () => {
  const client = loadClient(CLIENT)
  const escOf = client.get('askEscOf')
  const key = init => ({ key: 'Escape', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, ...init })
  assert.equal(escOf(key()), true)
  for (const init of [{ shiftKey: true }, { metaKey: true }, { repeat: true }, { isComposing: true }, { key: 'Enter' }]) assert.equal(escOf(key(init)), false)
  const answers = client.get('askEscAnswers')
  assert.equal(answers({ focus: 'page', modal: null }), true)
  assert.equal(answers({ focus: 'page', modal: 'sidebar' }), true)
  for (const input of [
    { focus: 'composer-empty', modal: null },
    { focus: 'composer-filled', modal: null },
    { focus: 'editable', modal: null },
    { focus: 'terminal', modal: null },
    { focus: 'page', modal: 'settings' },
    { focus: 'page', modal: null, overlay: true },
    { focus: 'page', modal: null, running: true },
    { focus: 'page', modal: null, pending: true },
  ]) assert.equal(answers(input), false, JSON.stringify(input))
})

/**
 * 分两段派发 keydown 的 window 替身：先跑捕获阶段的监听，再跑 upper（两段之间的别的层：挂在 document 上的
 * 监听、元素自己的 onKeyDown），最后跑冒泡阶段的监听。stopPropagation 以后不再往下派发。
 */
function phasedWindow() {
  const listeners = { capture: new Set(), bubble: new Set() }
  const phaseOf = options => (options === true || options?.capture === true ? 'capture' : 'bubble')
  return {
    addEventListener(type, listener, options) { if (type === 'keydown') listeners[phaseOf(options)].add(listener) },
    removeEventListener(type, listener, options) { if (type === 'keydown') listeners[phaseOf(options)].delete(listener) },
    dispatchEvent() { return true },
    press(event, upper) {
      for (const listener of [...listeners.capture]) {
        listener(event)
        if (event.stopped) return event
      }
      upper?.(event)
      if (!event.stopped) for (const listener of [...listeners.bubble]) listener(event)
      return event
    },
  }
}

/** 键盘事件替身；target 是焦点元素。 */
function keyEvent(target, init) {
  return {
    type: 'keydown', key: '', code: '', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false,
    defaultPrevented: false, stopped: false, composedPath: () => [target],
    preventDefault() { this.defaultPrevented = true }, stopPropagation() { this.stopped = true }, ...init,
  }
}

/** installAskKeys 要的上下文：主区是会话 s1，输入框的状态和会话在不在运行由 state 决定。 */
function keysContext(app, state) {
  return {
    ...app,
    ctx: {
      ...app.ctx,
      layout: { panelInfo: { getSnapshot: () => ({ activePanelId: null }) } },
      uiSession: { adapter: { current: { getSnapshot: () => ({ key: 's1' }) } } },
      sessions: { binding: () => ({ ctx: {}, session: { getSnapshot: () => ({ running: state.running }) } }) },
      conversation: { input: { for: () => ({ state: { getSnapshot: () => ({ phase: 'plain', draft: state.draft, attachmentIds: [], occurrences: [] }) } }) } },
    },
  }
}

test('Esc 在冒泡阶段回答「在当前会话处理」：上层收起了东西、焦点在输入框里（有字没字都算）、菜单开着、会话在运行、别的会话都不管', async (t0) => {
  const host = fakeHost()
  const document = fakeDocument()
  const window = phasedWindow()
  const { client, react, app } = await mountTurn(t0, { host, document, window })
  const state = { running: false, draft: '' }
  t0.after(client.get('installAskKeys')(keysContext(app, state)))
  const conversation = new FakeElement({ selectors: ['[data-conversation-session]'], attributes: { 'data-conversation-session': 's1' } })
  const onPage = new FakeElement({ selectors: ['button'], parent: conversation })
  const composer = new FakeElement({ selectors: ['textarea'], parent: new FakeElement({ selectors: ['[data-input-scroll]'], parent: conversation }) })
  const other = new FakeElement({ selectors: ['button'], parent: new FakeElement({ selectors: ['[data-conversation-session]'], attributes: { 'data-conversation-session': 's2' } }) })
  const esc = { key: 'Escape', code: 'Escape' }
  const press = async (target, upper) => {
    window.press(keyEvent(target, esc), upper)
    await react.settle()
    return host.requests.length
  }
  // 轮次导航挂在 document 上的 Esc：预览开着时收起它，并 preventDefault。
  assert.equal(await press(onPage, event => { event.preventDefault() }), 0, '上层收起了东西')
  state.draft = '还在写'
  assert.equal(await press(composer), 0, '输入框里有字')
  state.draft = ''
  document.overlays = [new FakeElement({ selectors: ['[role="menu"]'] })]
  assert.equal(await press(onPage), 0, '菜单开着')
  document.overlays = []
  state.running = true
  assert.equal(await press(onPage), 0, '会话在运行')
  state.running = false
  assert.equal(await press(other), 0, '别的会话')
  // DSH 连按两下 Esc 停止这一轮，焦点多半在输入框里：这一轮刚好停下时，那一下不能替用户选。
  assert.equal(await press(composer), 0, '空的输入框')
  assert.equal(await press(onPage), 1, '页面上')
  assert.deepEqual(host.requests.map(body => body.verb), ['here'])
})

test('按钮上的 Esc 只在焦点在页面上时标出：焦点进了输入框就收起，回到页面再标出', async (t0) => {
  const document = fakeDocument()
  const conversation = new FakeElement({ selectors: ['[data-conversation-session]'], attributes: { 'data-conversation-session': 's1' } })
  const composer = new FakeElement({ selectors: ['textarea'], parent: new FakeElement({ selectors: ['[data-input-scroll]'], parent: conversation }) })
  document.activeElement = composer
  const { client, react } = await mountTurn(t0, { document })
  const escHints = () => react.all(node => node.type === 'ui.ShortcutKeys' && node.props.keys.includes('Esc')).length
  assert.equal(escHints(), 0, '焦点在输入框里')
  document.activeElement = new FakeElement({ selectors: ['button'], parent: conversation })
  client.window.dispatchEvent({ type: 'focusin' })
  await react.settle()
  assert.equal(escHints(), 1, '焦点回到页面上')
  document.activeElement = composer
  client.window.dispatchEvent({ type: 'focusin' })
  await react.settle()
  assert.equal(escHints(), 0, '又进了输入框')
})

test('同一会话开着两张卡片 A（复制出来的侧栏标签），关掉一张，另一张照样接 Esc', async (t0) => {
  const host = fakeHost()
  const client = loadClient(CLIENT, { fetch: host.fetch, document: fakeDocument(), Element: FakeElement })
  const { react } = client
  const app = { t, ctx: { get: () => undefined } }
  const { createElement, Fragment } = react.React
  const card = () => createElement(client.get('SessionCard'), { app, card: pendingA, sessionId: 's1', latestTurn: 2, useSessionStatus: () => undefined })
  // 第二张换成 null 占位：第一张留在原位，不重挂（替身库按位置对应子节点）。
  const cards = second => createElement(Fragment, null, card(), second ? card() : null)
  react.mount(cards(true))
  t0.after(() => react.unmount())
  await react.settle()
  t0.after(client.get('installAskKeys')(keysContext(app, { running: false, draft: '' })))
  react.update(cards(false))
  await react.settle()
  assert.equal(react.instancesOf(client.get('SessionCard')).length, 1)
  const conversation = new FakeElement({ selectors: ['[data-conversation-session]'], attributes: { 'data-conversation-session': 's1' } })
  client.window.dispatchEvent(keyEvent(new FakeElement({ selectors: ['button'], parent: conversation }), { key: 'Escape', code: 'Escape' }))
  await react.settle()
  assert.deepEqual(host.requests.map(body => body.verb), ['here'])
})

test('同一会话开着两份卡片 A，关掉后挂上的那份，⌘↵ 仍交给留下的那份，出错也写在它上面', async (t0) => {
  const host = fakeHost([{ status: 500, body: { ok: false, error: { code: 'start-failed' } } }])
  const client = loadClient(CLIENT, { fetch: host.fetch })
  const { react } = client
  const app = { t, ctx: { get: () => undefined } }
  const { createElement, Fragment } = react.React
  const card = () => createElement(client.get('SessionCard'), { app, card: pendingA, sessionId: 's1', latestTurn: 2, useSessionStatus: () => undefined })
  // 第二份换成 null 占位：第一份留在原位，不重挂（替身库按位置对应子节点）。
  const cards = second => createElement(Fragment, null, card(), second ? card() : null)
  react.mount(cards(true))
  t0.after(() => react.unmount())
  await react.settle()
  react.update(cards(false))
  await react.settle()
  assert.equal(react.instancesOf(client.get('SessionCard')).length, 1)
  assert.equal(client.get('nextStepOf')('s1'), 'card:a1')
  assert.equal(client.get('runNextStep')('s1'), true)
  await react.settle()
  assert.deepEqual(host.requests.map(body => body.verb), ['start'])
  assert.deepEqual(react.all(node => node.props?.role === 'alert').map(textOf), ['scard.error.start-failedchoice.retry'])
})

test('工具行按 DSH 的三个阶段写：运行中、卡片待处理时还在问；开了会话、按设置处理的照结果写；卡片 B 照旧', async (t0) => {
  const client = loadClient(CLIENT)
  const { react } = client
  // 字段照 rc.3 dsh-client-ui-conversation 的 StartedToolCall（argsRaw）和 ToolResultNode（call.argsRaw、isError、meta）。
  const row = (phase, block) => {
    react.mount(react.React.createElement(client.get('SessionCardToolRow'), { app: { t }, phase, block: { args: { text: () => '整理发布说明' }, ...block } }))
    return react.one(node => node.type === 'ui.DisclosureRow', '工具行').props.title
  }
  t0.after(() => react.unmount())
  const asking = JSON.stringify({ title: '整理发布说明', brief: 'b', ask: true })
  const plain = JSON.stringify({ title: '整理发布说明', brief: 'b' })
  assert.equal(row('preparing', {}), 'scard.toolRow')
  assert.equal(row('start', { argsRaw: asking }), 'ask.row.asking')
  assert.equal(row('start', { argsRaw: plain }), 'scard.toolRow')
  assert.equal(row('start', { argsRaw: '{"title":"整理' }), 'scard.toolRow')
  const result = (meta, isError = false) => ({ call: { name: 'propose_session', argsRaw: asking }, isError, ...(meta === undefined ? {} : { meta }) })
  assert.equal(row('result', result({ ok: true, card: { title: '整理发布说明', brief: 'b', options: {}, kind: 'ask' } })), 'ask.row.asking', '卡片待处理')
  assert.equal(row('result', result({ ok: true, card: { kind: 'ask', ask: { choice: 'new', auto: 'setting' }, started: { childId: 'c9' } } })), 'ask.row.new')
  assert.equal(row('result', result({ ok: true, card: { kind: 'ask', ask: { choice: 'here', auto: 'setting' } } })), 'ask.row.hereSetting')
  assert.equal(row('result', result({ ok: true, card: { kind: 'ask', ask: { choice: 'here', custom: '先只对 CHANGELOG' } } })), 'ask.row.hereOther', '上一版自己打字回复')
  assert.equal(row('result', result(undefined, true)), 'scard.toolRow', '被拒或出错')
  assert.equal(row('result', result({ ok: true, card: { kind: 'ask', ask: { choice: 'new', auto: 'setting' }, started: { childId: 'c9' } } }, true)), 'scard.toolRow', '结果标成出错，meta 还是成功的样子')
  assert.equal(row('result', { call: { name: 'propose_session', argsRaw: plain }, isError: false, meta: { ok: true, card: { title: '整理发布说明', brief: 'b', options: {} } } }), 'scard.toolRow')
})

test('设置的下拉按钮，读屏名称是设置名加当前选的值（WorkbenchSelect）', async (t0) => {
  const client = loadClient(CLIENT, { fetch: async () => Response.json({ ownSession: 'always-here' }) })
  const { react } = client
  react.mount(react.React.createElement(client.get('AskPrefsEntry'), { app: { t, ctx: {} }, view: 'page' }))
  t0.after(() => react.unmount())
  await react.settle()
  // 触发按钮是 ui.Menu 的 anchor 属性（替身库不把属性里的元素渲染进树）；设置名的 span 在树里。
  const trigger = react.one(node => node.type === 'ui.Menu', '设置的下拉菜单').props.anchor
  const inTrigger = [trigger.props.children].flat().filter(child => child?.props?.id !== undefined)
  const nameOf = id => {
    const own = inTrigger.find(child => child.props.id === id)
    return own === undefined ? textOf(react.one(node => node.props?.id === id, `id 为 ${id} 的元素`)) : own.props.children
  }
  assert.deepEqual(String(trigger.props['aria-labelledby']).split(/\s+/).map(nameOf), ['ask.setting.label', 'ask.setting.always-here'])
})

test('插件页那一行：读出当前设置，选了就存；读不到、存不进都写明', async (t0) => {
  const posted = []
  let stored = { ownSession: 'ask' }
  let failPost = false
  const fetch = async (url, init) => {
    assert.equal(String(url), 'api/dsh-workbench.session-cards.prefs')
    if (init?.method !== 'POST') return Response.json(stored)
    const body = JSON.parse(init.body)
    posted.push(body)
    if (failPost) return Response.json({ ok: false, message: 'disk full' }, { status: 400 })
    stored = body
    return Response.json({ ok: true, config: body })
  }
  const client = loadClient(CLIENT, { fetch })
  const { react } = client
  const app = { t, ctx: {} }
  react.mount(react.React.createElement(client.get('AskPrefsEntry'), { app, view: 'page' }))
  t0.after(() => react.unmount())
  await react.settle()
  const menu = () => react.one(node => node.type === 'ui.Menu', '设置的下拉菜单')
  assert.equal(menu().props.selectedId, 'ask')
  assert.deepEqual(menu().props.items.map(item => item.id), ['ask', 'always-new', 'always-here'])
  menu().props.onSelect('always-new')
  await react.settle()
  assert.deepEqual(posted, [{ ownSession: 'always-new' }])
  assert.equal(menu().props.selectedId, 'always-new')
  failPost = true
  menu().props.onSelect('always-here')
  await react.settle()
  assert.equal(menu().props.selectedId, 'always-new')
  assert.deepEqual(react.all(node => node.props?.role === 'alert').map(textOf), ['ask.setting.saveFailed'])
  react.unmount()

  const broken = loadClient(CLIENT, { fetch: async () => Response.json({ ownSession: 'sometimes' }) })
  broken.react.mount(broken.react.React.createElement(broken.get('AskPrefsEntry'), { app, view: 'page' }))
  await broken.react.settle()
  assert.deepEqual(broken.react.all(node => node.props?.role === 'alert').map(textOf), ['ask.setting.loadFailed'])
  broken.react.unmount()
})

test('卡片 A 也有「选项」：没改就不带选项，改过就按选的开；读不出选项时只能在当前会话处理', async (t0) => {
  const choices = {
    workspaces: [{ id: 'w1', title: 'repo', path: '/work/repo' }], presets: [{ id: 'standard', name: '标准模式' }],
    models: [{ provider: 'p', model: 'pro', name: 'Pro' }], permissions: ['read-only', 'workspace-write'].map(value => ({ value, name: value })), worktree: false,
  }
  const current = { workspaceId: 'w1', agentPreset: 'standard', model: { provider: 'p', model: 'pro' }, permission: 'workspace-write' }
  const requests = []
  const host = { requests, fetch: async (url, init) => {
    if (String(url) !== ACT) return Response.json({ ok: true, value: { current, lastModel: { provider: 'p', model: 'flash' }, choices } })
    requests.push(JSON.parse(init.body))
    return Response.json({ ok: false, error: { code: 'start-failed' } }, { status: 500 })
  } }
  const { react, row } = await mountTurn(t0, { host })
  const toggle = () => react.one(node => node.props?.className === 'dwb-ch-btn dwb-scard-toggle', '「选项」')
  assert.equal(toggle().props.disabled, false)
  react.fire(row(0), 'onClick')
  await react.settle()
  assert.deepEqual(requests.at(-1), { sessionId: 's1', cardId: 'a1', verb: 'start', expectedCurrent: current })
  react.fire(toggle(), 'onClick')
  await react.settle()
  react.one(node => node.type === 'ui.Menu' && node.props.items.some(item => item.id === 'read-only'), '权限下拉').props.onSelect('read-only')
  await react.settle()
  react.fire(row(0), 'onClick')
  await react.settle()
  assert.deepEqual(requests.at(-1).options, { ...current, permission: 'read-only', worktree: false }, '模型仍是当前会话的，不是上一次选的')

  const offline = await mountTurn(t0, { host: { fetch: async () => { throw new Error('offline') } } })
  assert.equal(offline.react.one(node => node.props?.className === 'dwb-ch-btn dwb-scard-toggle', '「选项」').props.disabled, true)
  assert.deepEqual(offline.rows().map(node => node.props.disabled), [true, false])
})

test('询问卡读取选项时和读取失败后停用两处新建入口，重试成功后可选择「总是新建会话」', async t0 => {
  const initial = Promise.withResolvers()
  const { fetch, requests } = fakeHost()
  let reads = 0
  const host = { fetch: (url, init) => url !== ACT && ++reads === 1 ? initial.promise : fetch(url, init) }
  const { client, react, row, menu } = await mountTurn(t0, { host })
  const toggle = () => react.one(n => n.props?.className === 'dwb-ch-btn dwb-scard-toggle')
  const check = disabled => {
    assert.equal(row(0).props.disabled, disabled)
    assert.equal(row(1).props.disabled, false)
    assert.equal(toggle().props.disabled, disabled)
    assert.equal(menu().props.anchor.props.disabled, false)
    assert.deepEqual(menu().props.items.filter(item => item.disabled).map(item => item.id), disabled ? ['always-new'] : [])
  }
  check(true)
  initial.reject(new Error('offline'))
  await react.settle()
  check(true)
  assert.equal(client.get('runNextStep')('s1'), false)
  assert.deepEqual(requests, [])
  react.fire(react.one(n => n.type === 'button' && n.props?.className === 'dwb-ch-link' && n.props.disabled === false), 'onClick')
  await react.settle()
  check(false)
  menu().props.onSelect('always-new')
  await react.settle()
  assert.deepEqual(requests, [{ sessionId: 's1', cardId: 'a1', verb: 'start', expectedCurrent, remember: 'always-new' }])
})

test('询问卡沿用的模型、提供商或工作区变化后先更新摘要，再由用户确认', async t0 => {
  const current = { workspaceId: 'w1', agentPreset: 'standard', model: { provider: 'p', model: 'pro' }, permission: 'read-only' }
  const choices = {
    workspaces: [{ id: 'w1', title: 'Docs' }, { id: 'w2', title: 'Web' }], presets: [{ id: 'standard' }],
    models: [{ provider: 'p', model: 'pro', name: 'Pro' }, { provider: 'p', model: 'flash', name: 'Flash' },
      { provider: 'q', model: 'flash', name: 'Flash' }], permissions: [{ value: 'read-only' }],
  }
  const requests = []
  const host = { fetch: async (url, init) => {
    if (String(url) !== ACT) return Response.json({ ok: true, value: { current, choices } })
    requests.push(JSON.parse(init.body))
    return Response.json({ ok: true })
  } }
  const { client, react, row, menu, alerts } = await mountTurn(t0, { host })
  const summary = () => textOf(react.one(node => node.props.className === 'dwb-scard-summary'))
  assert.match(summary(), /Pro/)
  current.model.model = 'flash'
  react.fire(row(0), 'onClick')
  await react.settle()
  assert.deepEqual(requests, [])
  assert.match(summary(), /Flash/)
  assert.match(alerts().join(''), /target-changed/)
  current.model.provider = 'q'
  client.get('runNextStep')('s1')
  await react.settle()
  assert.deepEqual(requests, [])
  assert.match(summary(), /Flash · q/)
  current.workspaceId = 'w2'
  menu().props.onSelect('always-new')
  await react.settle()
  assert.deepEqual(requests, [])
  assert.match(summary(), /Web/)
  react.fire(row(0), 'onClick')
  await react.settle()
  assert.equal(requests.length, 1)
  assert.deepEqual(requests[0].expectedCurrent, current)
  assert.equal(requests[0].options, undefined)
})

test('模型投影更新后询问卡主动重读当前会话设置', async t0 => {
  const current = structuredClone(expectedCurrent)
  const refresh = Promise.withResolvers()
  const host = { fetch: async () => {
    if (current.model.model === 'flash') await refresh.promise
    return Response.json({ ok: true, value: {
      current, choices: { workspaces: [{ id: 'w1' }], presets: [{ id: 'standard' }],
        models: ['pro', 'flash'].map(model => ({ provider: 'p', model })), permissions: [{ value: 'read-only' }] },
    } })
  } }
  const { client, react, menu } = await mountTurn(t0, { host })
  const render = () => react.React.createElement(client.get('SessionCards'), {
    app: { t, ctx: { remote: {} } }, sessionId: 's1', turn: { turn: 2 }, useSessionStatus: () => undefined,
    useProjection: key => key === 'modelSelection' ? { next: current.model } : { lastTurn: 2, cards: [pendingA] },
  })
  react.update(render())
  await react.settle()
  current.model.model = 'flash'
  react.update(render())
  await react.settle()
  const alwaysNew = () => menu().props.items.find(item => item.id === 'always-new')
  assert.equal(alwaysNew().disabled, true)
  refresh.resolve()
  await react.settle()
  assert.equal(alwaysNew().disabled, false)
  assert.match(textOf(react.one(node => node.props.className === 'dwb-scard-summary')), /flash/)
})
