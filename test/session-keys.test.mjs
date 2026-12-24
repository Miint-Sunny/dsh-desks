/** 会话快捷键的测试：侧边栏上一个／下一个和第几个，以及全局快捷键的注册和撤销。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sidebarNthId, sidebarStepId } from '../src/client/session-keys-model.js'
import { applySessionKeys } from '../src/client/session-keys.js'

globalThis.ui = { IconQueueOutlineRegular: 'icon' }

// ---------- 侧边栏顺序 ----------

test('上一个、下一个：按侧边栏顺序走，到头绕回去', () => {
  const ids = ['a', 'b', 'c']
  assert.equal(sidebarStepId(ids, 'a', 1), 'b')
  assert.equal(sidebarStepId(ids, 'b', 1), 'c')
  assert.equal(sidebarStepId(ids, 'c', 1), 'a')
  assert.equal(sidebarStepId(ids, 'b', -1), 'a')
  assert.equal(sidebarStepId(ids, 'a', -1), 'c')
  assert.equal(sidebarStepId(ids, 'a', 1), sidebarStepId(ids, 'a', 5))
  // 只有一个会话时上一个、下一个都是它自己。
  assert.equal(sidebarStepId(['a'], 'a', 1), 'a')
  assert.equal(sidebarStepId(['a'], 'a', -1), 'a')
})

test('当前会话不在侧边栏里（或者没有当前会话）：下一个取第一个，上一个取最后一个；列表为空时不去任何地方', () => {
  const ids = ['a', 'b', 'c']
  assert.equal(sidebarStepId(ids, 'zzz', 1), 'a')
  assert.equal(sidebarStepId(ids, 'zzz', -1), 'c')
  assert.equal(sidebarStepId(ids, undefined, 1), 'a')
  assert.equal(sidebarStepId(ids, undefined, -1), 'c')
  assert.equal(sidebarStepId([], 'a', 1), undefined)
  assert.equal(sidebarStepId([], 'a', -1), undefined)
  assert.equal(sidebarStepId(undefined, 'a', 1), undefined)
})

test('跳到第 n 个：从 1 数起，没有第 n 个就不去', () => {
  const ids = ['a', 'b', 'c']
  assert.equal(sidebarNthId(ids, 1), 'a')
  assert.equal(sidebarNthId(ids, 2), 'b')
  assert.equal(sidebarNthId(ids, 3), 'c')
  assert.equal(sidebarNthId(ids, 4), undefined)
  assert.equal(sidebarNthId(ids, 0), undefined)
  assert.equal(sidebarNthId(ids, -1), undefined)
  assert.equal(sidebarNthId(ids, 1.5), undefined)
  assert.equal(sidebarNthId(ids, '1'), undefined)
  assert.equal(sidebarNthId([], 1), undefined)
  assert.equal(sidebarNthId(undefined, 1), undefined)
})

// ---------- 快捷键的注册和撤销 ----------

/**
 * 造一个假的客户端上下文：effect 立刻执行并记下撤销函数，快捷键注册处记账。
 * @param {Record<string, object>} byId 会话列表快照的 byId。
 * @returns {{ctx: object, log: object}} 假上下文和记账。
 */
function fakeCtx(byId = {}) {
  const log = { shortcuts: [], commands: [], invoked: [], warnings: [], openedRight: [], menuActions: [], menuIcons: [], focused: [], disposers: 0 }
  const ctx = {
    effect(fn) { const dispose = fn(); return () => { log.disposers += 1; dispose() } },
    contextMenus: {
      active: { getSnapshot: () => null, subscribe: () => () => {} },
      register(def) { log.menuActions.push(def); return () => { log.menuActions.splice(log.menuActions.indexOf(def), 1) } },
    },
    slots: {
      inject: (_name, mount) => mount(),
      register(entry, component) { const item = { entry, component }; log.menuIcons.push(item); return () => { log.menuIcons.splice(log.menuIcons.indexOf(item), 1) } },
    },
    sessions: { list: { getSnapshot: () => ({ byId }) }, binding: id => ({ ctx: { id } }) },
    uiWorkspace: { openSession: id => assert.fail(`不应切换主区到 ${id}`) },
    sidebarRight: {
      mounted: { getSnapshot: () => Object.values(byId).find(session => session.retainedBy?.mainView)?.id },
      openResource: (address, options) => { log.openedRight.push({ address, options }) },
    },
    conversation: { input: { for: bindingCtx => ({ focus: () => { log.focused.push(bindingCtx.id) } }) } },
    shortcuts: {
      register(def) { log.shortcuts.push(def); return () => { log.shortcuts.splice(log.shortcuts.indexOf(def), 1) } },
      catalog: { getSnapshot: () => log.shortcuts },
      registry: { invoke: (id, context) => { log.invoked.push([id, context]) } },
    },
    commandUi: { register(def) { log.commands.push(def); return () => { log.commands.splice(log.commands.indexOf(def), 1) } } },
    logger: { warn: text => { log.warnings.push(text) } },
  }
  return { ctx, log }
}

const shortcutOf = (log, id) => log.shortcuts.find(item => item.id === id)

test('注册上一个、下一个会话、跳到第 1–9 个会话和聚焦输入框，只声明桌面端的默认键', () => {
  const { ctx, log } = fakeCtx()
  const dispose = applySessionKeys({ ctx, store: {}, t: (key, params) => (params === undefined ? key : `${key}:${params.n}`) })
  assert.deepEqual(log.shortcuts.map(item => item.id), [
    'dsh-workbench.session.previous', 'dsh-workbench.session.next',
    'dsh-workbench.session.jump1', 'dsh-workbench.session.jump2', 'dsh-workbench.session.jump3',
    'dsh-workbench.session.jump4', 'dsh-workbench.session.jump5', 'dsh-workbench.session.jump6',
    'dsh-workbench.session.jump7', 'dsh-workbench.session.jump8', 'dsh-workbench.session.jump9',
    'dsh-workbench.focus.input',
  ])
  for (const item of log.shortcuts) {
    assert.deepEqual(Object.keys(item.defaults), ['desktop:macos', 'desktop:windows'], item.id)
    assert.deepEqual(item.defaults['desktop:macos'], item.defaults['desktop:windows'], item.id)
    assert.deepEqual(item.aliases, [], item.id)
    assert.deepEqual(item.regions, ['page', 'editable'], item.id)
  }
  assert.deepEqual(shortcutOf(log, 'dsh-workbench.session.previous').defaults['desktop:macos'], { code: 'BracketLeft', modifiers: ['primary', 'shift'] })
  assert.deepEqual(shortcutOf(log, 'dsh-workbench.session.next').defaults['desktop:macos'], { code: 'BracketRight', modifiers: ['primary', 'shift'] })
  assert.deepEqual(shortcutOf(log, 'dsh-workbench.focus.input').defaults['desktop:macos'], { code: 'KeyH', modifiers: ['primary', 'shift'] })
  for (let n = 1; n <= 9; n += 1) {
    assert.deepEqual(shortcutOf(log, `dsh-workbench.session.jump${n}`).defaults['desktop:macos'], { code: `Digit${n}`, modifiers: ['primary'] })
  }
  // 名字和说明用工作台自己的词典。
  assert.equal(shortcutOf(log, 'dsh-workbench.session.previous').label(), 'sessionKeys.previous')
  assert.equal(shortcutOf(log, 'dsh-workbench.session.next').label(), 'sessionKeys.next')
  assert.equal(shortcutOf(log, 'dsh-workbench.session.jump1').label(), 'sessionKeys.jump:1')
  assert.equal(shortcutOf(log, 'dsh-workbench.session.jump9').label(), 'sessionKeys.jump:9')
  assert.equal(shortcutOf(log, 'dsh-workbench.focus.input').label(), 'sessionKeys.focusInput')
  // 12 个全局快捷键仍然全部注册。
  assert.equal(log.shortcuts.length, 12)
  dispose()
  assert.equal(log.shortcuts.length, 0)
})

test('在右侧栏打开：主区保持在 A，右侧栏直接打开右键选中的会话', () => {
  const { ctx, log } = fakeCtx({ A: { id: 'A', retainedBy: { mainView: 1 } } })
  const dispose = applySessionKeys({ ctx, store: {}, t: key => key })
  const menu = log.menuActions.find(item => item.id === 'dsh-workbench.session.open-right')
  assert.equal(menu?.target, 'session')
  const action = menu.resolve({ sessionId: 'B/1#2?%' }).find(item => item.id === 'open-right')
  assert.equal(action.label, 'sessionKeys.openRight')
  assert.ok(!action.disabled)
  action.run()
  assert.deepEqual(log.openedRight, [{
    address: 'dsh-resource://subagentchat/session/B%2F1%232%3F%25',
    options: { kind: 'subagentchat', destination: 'sidebar' },
  }])
  assert.equal(log.menuIcons.some(item => item.entry.key === menu.id), true)
  dispose()
  assert.equal(log.menuActions.length, 0)
  assert.equal(log.menuIcons.length, 0)
})

test('在右侧栏打开：主区会话已卸载时禁用，旧菜单也不再打开资源', () => {
  const byId = { A: { id: 'A', retainedBy: { mainView: 1 } } }
  const { ctx, log } = fakeCtx(byId)
  const dispose = applySessionKeys({ ctx, store: {}, t: key => key })
  const menu = log.menuActions.find(item => item.id === 'dsh-workbench.session.open-right')
  const resolve = () => menu.resolve({ sessionId: 'B' }).find(item => item.id === 'open-right')
  const action = resolve()
  delete byId.A
  assert.equal(resolve().disabled, true)
  action.run()
  assert.deepEqual(log.openedRight, [])
  dispose()
})

test('打开会话菜单时不安装全局字母键监听', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const listeners = []
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { addEventListener: type => listeners.push(type), removeEventListener() {} },
  })
  try {
    const { ctx } = fakeCtx()
    const dispose = applySessionKeys({ ctx, store: {}, t: key => key })
    assert.deepEqual(listeners, [])
    dispose()
  } finally {
    if (previous === undefined) delete globalThis.window
    else Object.defineProperty(globalThis, 'window', previous)
  }
})

test('快捷键的 resolve：弹窗开着时不接；没有可去的会话时不接；聚焦输入框对当前会话生效', () => {
  const { ctx, log } = fakeCtx({ a: { id: 'a', retainedBy: { mainView: 1 } }, b: { id: 'b' } })
  const dispose = applySessionKeys({ ctx, store: {}, t: key => key })
  const focus = shortcutOf(log, 'dsh-workbench.focus.input')
  const resolved = focus.resolve({})
  assert.equal(resolved.status, 'handled')
  resolved.run()
  assert.deepEqual(log.focused, ['a'])
  // 弹窗（不是侧边栏）开着时不接。
  assert.deepEqual(focus.resolve({ modal: 'dialog' }), { status: 'pass' })
  assert.deepEqual(shortcutOf(log, 'dsh-workbench.session.next').resolve({ modal: 'dialog' }), { status: 'pass' })
  // 测试环境里没有页面，侧边栏顺序读不到：上一个、下一个、跳到第几个都不接，不吞键。
  for (const id of ['dsh-workbench.session.previous', 'dsh-workbench.session.next', 'dsh-workbench.session.jump1']) {
    assert.deepEqual(shortcutOf(log, id).resolve({}), { status: 'pass' }, id)
  }
  dispose()

  // 没有当前会话时聚焦输入框也不接。
  const empty = fakeCtx()
  const disposeEmpty = applySessionKeys({ ctx: empty.ctx, store: {}, t: key => key })
  assert.deepEqual(shortcutOf(empty.log, 'dsh-workbench.focus.input').resolve({}), { status: 'pass' })
  disposeEmpty()
})

test('/btw 打开官方的侧边对话：装了官方插件才出现，执行的是官方那条命令；行关掉时撤掉', () => {
  const { ctx, log } = fakeCtx()
  globalThis.document = { activeElement: 'composer' }
  const dispose = applySessionKeys({ ctx, store: {}, t: key => key })
  assert.deepEqual(log.commands.map(item => [item.name, item.label(), item.description(), item.available()]), [['btw', 'sessionKeys.sideChat', 'sessionKeys.sideChatHint', false]])
  log.shortcuts.push({ id: 'sidechat.new' })
  assert.equal(log.commands[0].available(), true)
  ctx.sidebarRight.commandTarget = () => ({ sessionId: 'A' })
  log.commands[0].ui.run({ sessionId: 'A' })
  assert.deepEqual(log.invoked, [['sidechat.new', { region: 'editable', modal: null, target: 'composer' }]])
  dispose()
  assert.deepEqual(log.commands, [])
  delete globalThis.document
})

test('/btw 已经被别的插件登记：用别人的，这里其余的快捷键照常', () => {
  const { ctx, log } = fakeCtx()
  ctx.commandUi.register = () => { throw new Error('ui-commands: duplicate contribution for /btw') }
  const dispose = applySessionKeys({ ctx, store: {}, t: key => key })
  assert.equal(log.shortcuts.length, 12)
  assert.equal(log.warnings.length, 1)
  dispose()
  assert.equal(log.shortcuts.length, 0)
})

test('/btw 在右侧栏的其他会话中执行时提示，不从主区分支', () => {
  const { ctx, log } = fakeCtx()
  const notices = []
  ctx.sidebarRight.commandTarget = () => ({ sessionId: 'A' })
  ctx.conversation.input.for = owner => ({ notify: (level, message) => notices.push([owner.id, message]) })
  const dispose = applySessionKeys({ ctx, t: key => key })
  try {
    globalThis.document = { activeElement: {} }
    log.shortcuts.push({ id: 'sidechat.new' })
    const command = log.commands[0]
    assert.equal(command.available({ sessionId: 'B' }), true)
    command.ui.run({ sessionId: 'B' })
    assert.deepEqual(log.invoked, [])
    assert.equal(notices[0][0], 'B')
  } finally { dispose(); delete globalThis.document }
})
