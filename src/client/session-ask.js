/**
 * 卡片 A（feat#160 的另一半，dsh-workbench/session-cards 行的网页部分）：模型调 propose_session 并填
 * ask: true 时，宿主在这一轮末尾出一张待处理的卡片 A（投影 workbenchSessionCards 里 kind 是 ask），
 * 这一轮照常结束，输入框一直能用。卡片本身和卡片 B 是同一个组件（session-cards.js 的 SessionCard）；这里是
 * 只有卡片 A 才有的：「不再询问」菜单、Esc、工具行的状态，以及插件页那一行的设置。
 *
 * 菜单里是「总是新建会话」「总是在当前会话处理」和「设置」（打开插件页里装着本功能的包）；「总是……」带上 remember。
 *
 * Esc 只认最新一轮的待处理卡片 A：焦点在页面上（不在输入框和别的可编辑区域里）、没有弹窗菜单弹层、会话没在
 * 运行、没有待处理的交互。DSH 在会话运行时连按两下 Esc 停止这一轮（rc.3 dsh-client-ui-conversation 的
 * stop-shortcut.ts），焦点多半在输入框里；输入框里的 Esc 不算，这一轮刚好停下时，停止的那一下就不会替用户选
 * 「在当前会话处理」。按钮上的 Esc 也只在焦点在页面上时标出。Esc 挂在冒泡阶段，轮次预览、查找条这些上层收起了
 * 东西（defaultPrevented）的那一下不算。
 *
 * 处理以后：开了会话的、用户在卡片上选了在当前会话处理的，显示已处理卡；按设置处理的不出卡。
 * 插件页那一行的设置（plugins.row.config）读写宿主的 /api/dsh-workbench.session-cards.prefs。
 */
import { dismissedPreviewEvents } from './features.js'
import { mountChoiceStyle } from './choice.js'

/**
 * 这一行在插件页里的键（包名#行 id）：单独装时是本包名，装合集时是 dsh-desks。要写成一整个字面量：拆包构建
 * （scripts/build-packs.mjs 的 clientBundle）只替换引号里的「整包名#」，拼出来的键换不到。
 */
const SESSION_CARDS_ROWS = ['@miint-sunny/dsh-workbench#dsh-workbench-session-cards', 'dsh-desks#dsh-workbench-session-cards']
/** 本包名和合集名（「设置」打开其中装着的那个）：取自上面的键。 */
const ASK_PACKAGES = SESSION_CARDS_ROWS.map(key => key.slice(0, key.indexOf('#')))
/** 设置的路由。 */
const ASK_PREFS_PATH = 'api/dsh-workbench.session-cards.prefs'
/** 新建会话带不过去时宿主给的原因（scard 的 notStartedReasons 同名）。 */
const ASK_REASONS = ['options', 'workspace', 'permission']

/**
 * 这张卡要不要挂在这一轮末尾：卡片 B 都挂；卡片 A 里，按设置处理的，以及上一版在通用界面里回答的
 * （没有人在卡片上选），在当前会话处理以后不出卡。纯函数。
 * @param {{kind?: string, state: string, ask?: {auto?: string, custom?: string}}} card 投影里的卡。
 * @returns {boolean} 挂不挂。
 */
export function askCardShown(card) {
  if (card.kind !== 'ask' || card.state !== 'here') return true
  return card.ask?.auto === undefined && card.ask?.custom === undefined
}

/**
 * 这次按键是不是卡片 A 的 Esc：带修饰键、按住不放的重复、输入法组字都不算。纯函数。
 * @param {{key?: string, metaKey?: boolean, ctrlKey?: boolean, altKey?: boolean, shiftKey?: boolean, repeat?: boolean, isComposing?: boolean} | undefined} event 键盘事件。
 * @returns {boolean} 是不是。
 */
export function askEscOf(event) {
  if (event?.key !== 'Escape' || dismissedPreviewEvents.has(event)) return false
  return !(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.repeat || event.isComposing)
}

/**
 * Esc 这一下要不要回答卡片 A（在当前会话处理）。规矩同 next-step.js 的 shouldRunNextStep，只是焦点只认页面：
 * 空的输入框也不算（见文件开头）。纯函数。
 * @param {{focus: string, modal: string | null | undefined, overlay?: boolean, running?: boolean, pending?: boolean}} input
 *   焦点（focusKindOf 的结果）、最上面一层弹窗、有没有开着的菜单／候选列表／弹层、会话在不在运行、有没有待处理的交互。
 * @returns {boolean} 要不要。
 */
export function askEscAnswers({ focus, modal, overlay = false, running = false, pending = false }) {
  if (overlay || running || pending) return false
  // DSH 把焦点在侧边栏也记成 modal 'sidebar'，那不是弹窗。
  if (modal !== null && modal !== undefined && modal !== 'sidebar') return false
  return focus === 'page'
}

/**
 * 焦点在不在页面上（focusKindOf 是 page）：按钮上的 Esc 只在这时标出。随 focusin、focusout 更新。
 * @param {boolean} enabled 这张卡接不接 Esc；不接时不装监听，返回 false。
 * @returns {boolean} 在页面上。
 */
function usePageFocus(enabled) {
  // 网页测试的环境里可能没有 document，按焦点在页面上算。
  const read = () => focusKindOf(typeof document === 'undefined' ? null : document.activeElement, () => false) === 'page'
  const [page, setPage] = useState(() => enabled && read())
  useEffect(() => {
    if (!enabled) return undefined
    const update = () => { setPage(read()) }
    update()
    window.addEventListener('focusin', update)
    window.addEventListener('focusout', update)
    return () => {
      window.removeEventListener('focusin', update)
      window.removeEventListener('focusout', update)
    }
  }, [enabled])
  return enabled && page
}

/**
 * 工具行上写什么：还在问（运行中，或者卡片待处理）；开了会话；用户在卡片上选了在当前会话处理；按设置
 * 在当前会话处理；上一版里没有人选（没有界面能回答，或者用户在通用界面里自己打字回复）。纯函数。
 * @param {unknown} meta 工具结果的 meta（{ ok, card }）；还没有结果时 undefined。
 * @returns {'asking' | 'new' | 'here' | 'hereSetting' | 'hereOther'} 工具行的状态。
 */
export function askRowStateOf(meta) {
  const ask = meta?.ok === true ? meta.card?.ask : undefined
  if (ask?.choice === 'new' && typeof meta.card.started?.childId === 'string') return 'new'
  if (ask?.choice !== 'here') return 'asking'
  if (ask.auto === 'setting') return 'hereSetting'
  return ask.auto === undefined && ask.custom === undefined ? 'here' : 'hereOther'
}

/**
 * 各会话最新一轮的待处理卡片 A：sessionId → 选择函数，按挂上的先后排。同一会话可能同时开着几张（复制
 * 出来的侧栏标签），是同一张卡；Esc 交给最后挂上、还在的那张，关掉其中一张不影响别的。
 */
const askCards = new Map()

/** Esc 在这台设备上的写法（DSH 的 describeBinding）；拿不到就写 Esc。 */
function escKeys(shortcuts) {
  try {
    const keys = shortcuts?.describeBinding?.({ code: 'Escape', modifiers: [] })?.keys
    if (Array.isArray(keys) && keys.length > 0) return keys
  } catch {
    // 拿不到就用下面的默认写法。
  }
  return ['Esc']
}

/**
 * 插件页只列 profile 直接装的包：装合集时四个台是它的依赖，不单独列出。先取启用着的，本包在前；
 * 读不到列表时按单装处理。
 */
async function settingsPackage(app) {
  const [own] = ASK_PACKAGES
  try {
    const result = await app.ctx.get?.('remote.pluginManager')?.listBundles({ names: ASK_PACKAGES })
    if (!result?.ok) return own
    const installed = ASK_PACKAGES.map(name => result.value.find(bundle => bundle.name === name && bundle.installed)).filter(Boolean)
    return (installed.find(bundle => bundle.enabled) ?? installed[0])?.name ?? own
  } catch {
    // 插件管理的接口不可用（例如没有权限）时，和读到空列表一样处理。
    return own
  }
}

/** 打开插件页里装着本功能的包（「设置」）。打不开返回 false。 */
async function openWorkbenchSettings(app) {
  const navigation = app.ctx.get?.('pluginNavigation')
  if (typeof navigation?.openBundle !== 'function') return false
  navigation.openBundle(await settingsPackage(app))
  return true
}

/**
 * 最新一轮的待处理卡片 A 接 Esc（installAskKeys）。
 * @param {string | undefined} sessionId 会话。
 * @param {boolean} offered 这张卡接不接。
 * @param {() => void} run 选「在当前会话处理」；每次都用最新的一份。
 */
function useAskEsc(sessionId, offered, run) {
  const latest = useRef(run)
  latest.current = run
  useEffect(() => {
    if (!offered || sessionId === undefined) return undefined
    const answer = () => { latest.current() }
    askCards.set(sessionId, [...askCards.get(sessionId) ?? [], answer])
    return () => {
      const rest = (askCards.get(sessionId) ?? []).filter(item => item !== answer)
      if (rest.length === 0) askCards.delete(sessionId)
      else askCards.set(sessionId, rest)
    }
  }, [sessionId, offered])
}

/** 卡片 A 右上角的「不再询问」菜单；选了哪一项交给 onPick。 */
function AskMenu({ app, disabled, onPick }) {
  const t = app.t
  const [menuOpen, setMenuOpen] = useState(false)
  const open = menuOpen && !disabled
  return h(ui.Menu, {
    open,
    onClose: () => setMenuOpen(false),
    items: [
      { id: 'always-new', label: t('ask.alwaysNew') },
      { id: 'always-here', label: t('ask.alwaysHere') },
      { id: 'settings', label: t('ask.settings'), separatorBefore: true },
    ],
    onSelect: (id) => { setMenuOpen(false); onPick(id) },
    align: 'start',
    portal: true,
    autoFocus: true,
    anchor: h('button', {
      type: 'button',
      className: 'dwb-ask-select',
      'aria-haspopup': 'menu',
      'aria-expanded': open,
      disabled,
      onClick: () => setMenuOpen(current => !current),
    },
    h('span', null, t('ask.dontAsk')),
    open ? h(ui.IconChevronUpOutlineRegular, { size: 14 }) : h(ui.IconChevronDownOutlineRegular, { size: 14 })),
  })
}

/** 装上 Esc 的监听（冒泡阶段，见文件开头）；返回撤销函数。 */
function installAskKeys(app) {
  const { ctx } = app
  const onKeyDown = (event) => {
    if (!askEscOf(event) || event.defaultPrevented) return
    const element = keyTargetOf(event)
    const sessionId = element?.closest?.('[data-conversation-session]')?.getAttribute('data-conversation-session') ?? mainViewSession(ctx)
    const run = sessionId === undefined ? undefined : askCards.get(sessionId)?.at(-1)
    if (run === undefined) return
    const binding = ctx.sessions?.binding?.(sessionId)
    const focus = focusKindOf(element, () => {
      try {
        return composerIsEmpty(ctx.conversation?.input?.for(binding.ctx)?.state?.getSnapshot())
      } catch {
        return false
      }
    })
    const running = binding?.session?.getSnapshot?.()?.running === true
    if (!askEscAnswers({ focus, modal: topModal(), overlay: overlayOpen(), running, pending: pendingInteractionOf(ctx, sessionId) })) return
    event.preventDefault()
    event.stopPropagation()
    run()
  }
  window.addEventListener('keydown', onKeyDown)
  return () => { window.removeEventListener('keydown', onKeyDown) }
}

/** 读设置；读不到时抛错。 */
async function loadAskPrefs() {
  const response = await fetch(ASK_PREFS_PATH, { credentials: 'same-origin', cache: 'no-store' })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return ownSessionPrefsOf(await response.json())
}

/** 存设置；存不进时抛错。 */
async function saveAskPrefs(ownSession) {
  const response = await fetch(ASK_PREFS_PATH, {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ownSession }),
  })
  const body = await response.json().catch(() => undefined)
  if (!response.ok || body?.ok !== true) throw new Error(body?.message ?? `HTTP ${response.status}`)
  return ownSessionPrefsOf(body.config)
}

/** 插件页里这一行的设置：「模型提议另开会话时」，选了就存。 */
function AskPrefsPage({ app }) {
  const t = app.t
  const [prefs, setPrefs] = useState(undefined)
  const [failure, setFailure] = useState(undefined)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    let live = true
    loadAskPrefs().then((value) => { if (live) setPrefs(value) }, () => { if (live) setFailure(t('ask.setting.loadFailed')) })
    return () => { live = false }
  }, [])
  if (prefs === undefined) return failure === undefined ? null : h('p', { className: 'dwb-wrapup-note', 'data-tone': 'error', role: 'alert' }, failure)
  const change = async (next) => {
    if (next === prefs.ownSession) return
    setSaving(true)
    setFailure(undefined)
    try {
      setPrefs(await saveAskPrefs(next))
    } catch {
      setFailure(t('ask.setting.saveFailed'))
    } finally {
      setSaving(false)
    }
  }
  return h('div', { className: 'dwb-ask-prefs' },
    h(WorkbenchSelect, {
      label: t('ask.setting.label'),
      value: prefs.ownSession,
      disabled: saving,
      options: OWN_SESSION_MODES.map(mode => ({ id: mode, label: t(`ask.setting.${mode}`) })),
      onChange: (next) => { void change(next) },
    }),
    failure === undefined ? null : h('p', { className: 'dwb-wrapup-note', 'data-tone': 'error', role: 'alert' }, failure))
}

/** 插件页这一行：收起时一句说明，展开时是设置。 */
function AskPrefsEntry(props) {
  const { app, view } = props
  return view === 'summary' ? app.t('ask.setting.summary') : h(AskPrefsPage, { app })
}

/**
 * 卡片 A 的样式：卡片的外壳和按钮都在 choice.js 和 session-cards.js；这里只有「不再询问」的下拉
 * 按钮和插件页那一行的设置。
 */
const SESSION_ASK_CSS = `
.dwb-ask-select{display:inline-flex;flex:none;align-items:center;gap:6px;height:28px;padding:0 8px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;cursor:pointer}
.dwb-ask-select>svg{display:block;flex:none}
.dwb-ask-select:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dwb-ask-select:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.dwb-ask-prefs{display:grid;gap:8px;min-width:0}
`

/**
 * 挂卡片 A：样式、Esc、插件页那一行的设置；返回撤销函数（session-cards 行关掉时调）。卡片本身由
 * SessionCards 挂在这一轮末尾。
 * @param {object} app 入口准备的上下文。
 * @returns {() => void} 撤销函数。
 */
function applySessionAsk(app) {
  const { ctx } = app
  const disposers = [
    mountModuleStyle('dsh-workbench-session-ask', SESSION_ASK_CSS),
    mountChoiceStyle(),
    installAskKeys(app),
    ...SESSION_CARDS_ROWS.map(key => ctx.slots.inject('plugins.row.config', () => ctx.slots.register(
      { name: 'plugins.row.config', key, locale: '@miint-sunny/dsh-workbench' },
      (props) => h(AskPrefsEntry, { app, ...props })))),
  ]
  return () => {
    askCards.clear()
    for (const dispose of disposers.reverse()) dispose()
  }
}
