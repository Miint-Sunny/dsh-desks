/**
 * 会话快捷键（dsh-workbench/session-keys 的网页部分）。
 *
 * 全局快捷键：上一个／下一个会话（侧边栏顺序）、跳到侧边栏第 1–9 个会话、聚焦输入框。
 *    照 find.js、attention.js 的写法用 ctx.shortcuts.register，只声明桌面端的默认键。
 * 输入框里的 /btw：打开官方的侧边对话，和官方的 /side 是同一个；没装官方那个插件时不出现。
 *
 * 每个功能行一个模块，由 scripts/build-client.mjs 按顺序拼进 lib/client.js：模块之间共用同一个
 * 作用域，所以本模块的顶层名字都带 SessionKeys／SESSION_KEYS 标记，不能和别的模块重名。
 */
import { sidebarNthId, sidebarStepId } from './session-keys-model.js'
import { mainViewSessionId, defineFeature } from './features.js'

/** 本功能要的 DSH 服务（并进 main.js 的 INJECT，去重）。 */
const SESSION_KEYS_INJECT = ['shortcuts', 'contextMenus', 'uiWorkspace', 'conversation', 'sidebarRight', 'commandUi']
/** 官方侧边对话插件（@deepseek-ai/dsh-client-ui-sidechat）登记的「新建侧边对话」。 */
const SESSION_KEYS_SIDE_CHAT = 'sidechat.new'
const SESSION_LINK_MENU_ID = 'dsh-workbench.session.open-right'

/** 跳到第 1–9 个会话的默认键（⌘1…9，Windows 是 Ctrl+1…9）；只声明桌面端。 */
const SESSION_KEYS_JUMP_DEFAULTS = {
  1: { 'desktop:macos': { code: 'Digit1', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit1', modifiers: ['primary'] } },
  2: { 'desktop:macos': { code: 'Digit2', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit2', modifiers: ['primary'] } },
  3: { 'desktop:macos': { code: 'Digit3', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit3', modifiers: ['primary'] } },
  4: { 'desktop:macos': { code: 'Digit4', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit4', modifiers: ['primary'] } },
  5: { 'desktop:macos': { code: 'Digit5', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit5', modifiers: ['primary'] } },
  6: { 'desktop:macos': { code: 'Digit6', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit6', modifiers: ['primary'] } },
  7: { 'desktop:macos': { code: 'Digit7', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit7', modifiers: ['primary'] } },
  8: { 'desktop:macos': { code: 'Digit8', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit8', modifiers: ['primary'] } },
  9: { 'desktop:macos': { code: 'Digit9', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit9', modifiers: ['primary'] } },
}

/** 本功能的中文界面文字；键以 `sessionKeys.` 开头，都是快捷键窗口里的名字。 */
const SESSION_KEYS_ZH = {
  'sessionKeys.previous': '上一个会话',
  'sessionKeys.next': '下一个会话',
  'sessionKeys.jump': '跳到侧边栏第 {n} 个会话',
  'sessionKeys.focusInput': '聚焦输入框',
  'sessionKeys.openRight': '在右侧栏打开',
  'sessionKeys.sideChat': '侧边对话',
  'sessionKeys.sideSource': '请在主区域打开此会话后再创建侧边对话',
  'sessionKeys.sideChatHint': '从当前位置分支，在右侧栏继续',
}

/** 本功能的英文界面文字，键和 SESSION_KEYS_ZH 一一对应。 */
const SESSION_KEYS_EN = {
  'sessionKeys.previous': 'Previous session',
  'sessionKeys.next': 'Next session',
  'sessionKeys.jump': 'Go to session {n} in the sidebar',
  'sessionKeys.focusInput': 'Focus input',
  'sessionKeys.openRight': 'Open in right sidebar',
  'sessionKeys.sideChat': 'Side conversation',
  'sessionKeys.sideSource': 'Open this session in the main area to start a side conversation.',
  'sessionKeys.sideChatHint': 'Branch here and continue in the right sidebar',
}

// ---------- 侧边栏顺序 ----------

/** 侧边栏从上到下的会话 id（折叠起来的分组在 DSH 里只有一个 overflow 行，那些会话不在 DOM 里）。 */
function sessionKeysSidebarIds() {
  if (typeof document === 'undefined') return []
  const area = document.querySelector('[data-sidebar-list-area]')
  if (area === null) return []
  const ids = []
  for (const row of area.querySelectorAll('[data-row-key^="session:"]')) {
    const id = (row.getAttribute('data-row-key') ?? '').slice('session:'.length)
    if (id !== '' && !ids.includes(id)) ids.push(id)
  }
  return ids
}

// ---------- /btw ----------

/**
 * 输入框里的 /btw：打开官方的侧边对话，和官方的 /side 是同一个。官方只把打开侧边对话交给它自己的命令和
 * 快捷键，这里执行它的快捷键命令，只在侧栏所属会话与命令来源一致时执行；没装官方插件时不出现。
 * @param {object} ctx 客户端上下文。
 * @param {(key: string) => string} t 词典。
 * @returns {object} commandUi 的命令。
 */
export function sideChatCommand(ctx, t) {
  return {
    name: 'btw',
    label: () => t('sessionKeys.sideChat'),
    description: () => t('sessionKeys.sideChatHint'),
    icon: ui.IconQueueOutlineRegular,
    available: () => ctx.shortcuts.catalog.getSnapshot().some(row => row.id === SESSION_KEYS_SIDE_CHAT),
    ui: {
      kind: 'action',
      run: ({ sessionId }) => {
        const target = document.activeElement
        if (ctx.sidebarRight.commandTarget(target)?.sessionId !== sessionId) {
          const binding = ctx.sessions.binding(sessionId)
          if (binding) ctx.conversation.input.for(binding.ctx).notify('error', t('sessionKeys.sideSource'))
          return
        }
        const owner = typeof ctx.shortcuts.invoke === 'function' ? ctx.shortcuts : ctx.shortcuts.registry
        owner?.invoke?.(SESSION_KEYS_SIDE_CHAT, { region: 'editable', modal: null, target })
      },
    },
  }
}

// ---------- 挂载 ----------

/**
 * 挂载本功能（插件页里这一行开着时调用）：上一个／下一个会话、
 * 跳到第 1–9 个会话、聚焦输入框；返回撤销函数，这一行关掉时撤掉全部。
 * @param {{ctx: object, store: object, t: Function}} app 入口上下文。
 * @returns {() => void} 撤销函数。
 */
export function applySessionKeys(app) {
  const { ctx } = app
  const t = app.t
  const disposers = []
  const keep = dispose => { disposers.push(dispose) }

  keep(ctx.effect(() => ctx.contextMenus.register({
    id: SESSION_LINK_MENU_ID,
    target: 'session',
    order: 600,
    observe: () => [ctx.locale, ctx.sidebarRight.mounted],
    resolve: ({ sessionId }) => [{
      id: 'open-right',
      label: t('sessionKeys.openRight'),
      icon: { key: SESSION_LINK_MENU_ID },
      disabled: ctx.sidebarRight.mounted.getSnapshot() === undefined,
      run: () => {
        // 菜单打开后，承载右侧栏的主会话可能已经卸载。
        if (ctx.sidebarRight.mounted.getSnapshot() === undefined) return
        ctx.sidebarRight.openResource('dsh-resource://subagentchat/session/' + encodeURIComponent(sessionId), {
          kind: 'subagentchat', destination: 'sidebar',
        })
      },
    }],
  }), '@miint-sunny/dsh-workbench/session-keys: session menu'))
  keep(ctx.effect(() => ctx.slots.inject('contextMenu.icon', () => ctx.slots.register(
    { name: 'contextMenu.icon', key: SESSION_LINK_MENU_ID },
    props => h(ui.IconQueueOutlineRegular, props),
  )), '@miint-sunny/dsh-workbench/session-keys: session menu icon'))

  try {
    keep(ctx.effect(() => ctx.commandUi.register(sideChatCommand(ctx, t)), '@miint-sunny/dsh-workbench/session-keys: /btw'))
  } catch (error) {
    // 官方对重名的命令直接抛错：以后官方或别的插件自己登记了 /btw，就用它的，这里其余的快捷键照常。
    ctx.logger?.warn?.(`/btw is already registered: ${String(error)}`)
  }

  const currentId = () => mainViewSessionId(ctx.sessions.list.getSnapshot().byId)
  const modalOpen = context => context?.modal != null && context.modal !== 'sidebar'
  // 侧边栏里没有可去的会话（侧边栏收着、没有第 n 个）时不接这个键，让别的功能照常用它。
  const openSidebar = id => id === undefined ? { status: 'pass' } : { status: 'handled', run: () => { ctx.uiWorkspace.openSession(id) } }
  const step = direction => () => openSidebar(sidebarStepId(sessionKeysSidebarIds(), currentId(), direction))
  const jump = n => () => openSidebar(sidebarNthId(sessionKeysSidebarIds(), n))
  const focusInput = () => {
    const id = currentId()
    const binding = id === undefined ? undefined : ctx.sessions.binding(id)
    if (binding === undefined) return { status: 'pass' }
    return { status: 'handled', run: () => { ctx.conversation.input.for(binding.ctx).focus() } }
  }
  // 只声明桌面端的默认键：官方注册时会把全部平台的默认键都查一遍，查不过就抛错。
  const register = (id, label, defaults, resolve) => keep(ctx.effect(() => ctx.shortcuts.register({
    id, label, aliases: [], defaults, regions: ['page', 'editable'], modals: [],
    resolve: context => modalOpen(context) ? { status: 'pass' } : resolve(),
  }), `@miint-sunny/dsh-workbench/session-keys: ${id}`))
  register('dsh-workbench.session.previous', () => t('sessionKeys.previous'), {
    'desktop:macos': { code: 'BracketLeft', modifiers: ['primary', 'shift'] },
    'desktop:windows': { code: 'BracketLeft', modifiers: ['primary', 'shift'] },
  }, step(-1))
  register('dsh-workbench.session.next', () => t('sessionKeys.next'), {
    'desktop:macos': { code: 'BracketRight', modifiers: ['primary', 'shift'] },
    'desktop:windows': { code: 'BracketRight', modifiers: ['primary', 'shift'] },
  }, step(1))
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
    register(`dsh-workbench.session.jump${n}`, () => t('sessionKeys.jump', { n }), SESSION_KEYS_JUMP_DEFAULTS[n], jump(n))
  }
  register('dsh-workbench.focus.input', () => t('sessionKeys.focusInput'), {
    'desktop:macos': { code: 'KeyH', modifiers: ['primary', 'shift'] },
    'desktop:windows': { code: 'KeyH', modifiers: ['primary', 'shift'] },
  }, focusInput)

  return () => {
    for (const dispose of disposers.splice(0).reverse()) dispose()
  }
}

defineFeature('session-keys', { inject: SESSION_KEYS_INJECT, zh: SESSION_KEYS_ZH, en: SESSION_KEYS_EN, mount: applySessionKeys })
