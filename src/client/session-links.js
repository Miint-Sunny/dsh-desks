/**
 * 关联会话（dsh-workbench/session-cards 行的网页部分）：从新会话卡片开出的会话叫子会话，
 * 开它的叫来源会话。官方 0.3.0 的会话面板、会话岛、会话菜单、归档和右侧栏都直接用，这里只补三处：
 * 1. 会话面板的活动分栏「关联会话」（官方 sessionPanelActivities）：列这个会话开出的会话和状态，单击行在主视图
 *    打开，行尾在右侧栏打开（官方 subagentchat 标签），右键是官方会话菜单。面板负责排序、折叠和会话岛。
 * 2. 子会话「环境」分栏里的「来自」行（官方 conversation.session.panel.environment.row），单击回到来源会话。
 * 3. 侧边栏：子会话行尾一个「关联」图标（官方 sidebar.session.row.trailing）；子会话紧跟来源会话时缩进 16。
 *    缩进越过官方接口：只靠官方会话行的 data-row-key，写法全在 linksIndentCss 和 linksMountIndent 里；
 *    找不到这个属性时不缩进，只留行尾标记。子会话的右键菜单加「打开来源会话」；「在右侧栏打开」由会话快捷键行给所有会话加。
 * 父子记录来自宿主 /api/dsh-workbench.session-cards.links（只读）。不轮询：页面打开、连接重置、会话列表里
 * 出现没见过的会话、子会话从进行中停下时重读；状态和名字取官方的会话列表、会话状态和工作区快照。
 * 宿主读不到或官方服务不在时，分栏和「来自」行不出现，侧边栏照官方原样。
 * 顶层名字都带 links / LINKS 前缀：客户端各模块拼进同一个作用域，不能和别的模块重名。
 */
import { linksFromOf, linksIndentCss, linksIndented, linksIndex, linksItemsOf, linksParse, linksStopped, linksUnseen } from './session-links-model.js'
import { mainViewSessionId } from './features.js'
import { mountModuleStyle } from './style.js'

/** 本功能要的 DSH 服务（并进 main.js 的 INJECT，去重）。会话面板的服务另用 ctx.inject 等，不在这里。 */
export const SESSION_LINKS_INJECT = ['workspaces', 'contextMenus', 'uiWorkspace', 'sidebarRight']

/** 本功能的中文界面文字；键以 `links.` 开头。 */
export const SESSION_LINKS_ZH = {
  'links.title': '关联会话',
  'links.from': '来自：{title}',
  'links.fromUnknown': '来自：找不到会话',
  'links.fromAria': '回到来源会话「{name}」',
  'links.openSource': '打开来源会话',
  'links.openInSidebarAria': '在右侧栏打开「{name}」',
  'links.childMark': '由其他会话开出',
  'links.compact.answer': '待回答',
  'links.compact.approval': '待审批',
  'links.compact.plan': '计划待审',
  'links.archived': '已归档',
  'links.missing': '找不到会话',
  'links.archivedHint': '已归档的会话取消归档后才能打开。',
  'links.missingHint': '会话记录已不存在。',
}

/** 本功能的英文界面文字，键和 SESSION_LINKS_ZH 一一对应。 */
export const SESSION_LINKS_EN = {
  'links.title': 'Linked sessions',
  'links.from': 'From: {title}',
  'links.fromUnknown': 'From: session not found',
  'links.fromAria': 'Back to the source session “{name}”',
  'links.openSource': 'Open source session',
  'links.openInSidebarAria': 'Open “{name}” in the right sidebar',
  'links.childMark': 'Started from another session',
  'links.compact.answer': 'Answer',
  'links.compact.approval': 'Approval',
  'links.compact.plan': 'Plan review',
  'links.archived': 'Archived',
  'links.missing': 'Session not found',
  'links.archivedHint': 'Unarchive the session to open it.',
  'links.missingHint': 'The session record no longer exists.',
}

/** 会话面板里的活动 id，也是活动图标和行尾控件插槽的 key。 */
const LINKS_ACTIVITY_ID = 'dsh-workbench.linked-sessions'

/** 活动在面板里的排序：官方变更请求 100、子智能体 200、共享任务 250，排在子智能体后面。 */
const LINKS_ACTIVITY_ORDER = 205

/** 官方右侧栏会话标签的地址前缀（dsh-client-ui-subagent 的 sessionChatAddress）。 */
const LINKS_CHAT_ADDRESS = 'dsh-resource://subagentchat/session/'

/** 子会话菜单项排在官方「复制 Session ID」（450）前面。 */
const LINKS_MENU_ORDER = 320

/** 宿主的父子记录接口。 */
const LINKS_PATH = 'api/dsh-workbench.session-cards.links'

/** 列表里出现没见过的会话后，再读一次父子记录前等多久（宿主在建好会话后才写记录）。 */
const LINKS_UNSEEN_RETRY_MS = 1500

/** 子会话停下后等宿主写回报的时间（宿主判断停下要 400 毫秒）。 */
const LINKS_SETTLE_MS = 600


/**
 * 父子记录的读取器：getSnapshot 是 { links, parentOf, childrenOf }，宿主读失败时留着上一次的；
 * 同一时间只发一个请求，期间又要求重读的，结束后再读一次。
 * @returns {{getSnapshot: Function, subscribe: Function, onReload: Function, load: () => void, dispose: () => void}} 读取器。
 */
function linksCreateStore() {
  let snapshot = { links: [], ...linksIndex([]) }
  const listeners = new Set()
  const reloadListeners = new Set()
  let inFlight = false
  let again = false
  let alive = true
  const load = () => {
    if (!alive) return
    if (inFlight) { again = true; return }
    inFlight = true
    void (async () => {
      try {
        const response = await fetch(LINKS_PATH, { cache: 'no-store' })
        const links = linksParse(await response.json())
        if (!alive || links === undefined) return
        if (JSON.stringify(links) !== JSON.stringify(snapshot.links)) {
          snapshot = { links, ...linksIndex(links) }
          for (const listener of [...listeners]) listener()
        }
        // 父子关系没变时，先前没读到的投影仍有机会在本次重读时补齐。
        for (const listener of [...reloadListeners]) listener()
      } catch {
        // 宿主没开这一行、连接断开或回答不是 JSON：留着上一次的记录，分栏和缩进照旧（第一次就失败时都不出现）。
      } finally {
        inFlight = false
        if (again) { again = false; load() }
      }
    })()
  }
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    onReload: (listener) => { reloadListeners.add(listener); return () => { reloadListeners.delete(listener) } },
    load,
    dispose: () => { alive = false; listeners.clear(); reloadListeners.clear() },
  }
}

/**
 * 请父子记录重读一次（新会话卡片「新建会话」成功后调用）；这一行没挂时什么都不做。
 * @returns {void}
 */
export function linksRequestReload() {
  linksStore?.load()
}

/**
 * 旧版缓存缺少结束原因，宿主退出时的缓存也可能还停在轮次中。按需向官方控制器读一次
 * 确切投影，不打开会话、不恢复 Agent。卡片和面板共用控制器的加载状态和在途请求。
 */
export function linksReadOutcome(sessions, entry, allowRetry = true) {
  if (!entry || entry.running || entry.blank || entry.formatStatus === 'migration-required') return
  if (typeof sessions?.refreshProjections !== 'function') return
  const outcome = entry.projectionValues?.workbenchSessionCards?.turnOutcome
  if (outcome != null && outcome !== 'open') return
  const read = sessions.list.getSnapshot().projectionsBySession?.[entry.id]
  if (read && read.state !== 'idle' && !(allowRetry && read.state === 'error')) return
  void sessions.refreshProjections(entry.id).catch(() => {
    // 读取失败时保留能确定的回报或空闲状态。
  })
}

/** 投影失败也会发布列表快照，不能据此立刻再试。只在挂载或重读父子关系时重试。 */
export function linksWatchOutcomes(sessions, children) {
  if (typeof sessions?.refreshProjections !== 'function') return () => {}
  const read = allowRetry => {
    const { byId } = sessions.list.getSnapshot()
    for (const { childId } of children() ?? []) linksReadOutcome(sessions, byId?.[childId], allowRetry)
  }
  const offList = sessions.list.subscribe(() => read(false))
  const offReload = linksStore?.onReload(() => read(true))
  read(true)
  return () => { offList(); offReload?.() }
}

/** 入口上下文和父子记录读取器，applySessionLinks 时记下（插槽组件用）。 */
let linksApp
let linksStore

/** 订阅一个快照。官方的快照对象靠 this 取值，方法要带着对象调用，不能拆下来单传。 */
function linksUse(source) {
  const bound = useMemo(() => ({
    subscribe: listener => source.subscribe(listener),
    getSnapshot: () => source.getSnapshot(),
  }), [source])
  return useSyncExternalStore(bound.subscribe, bound.getSnapshot)
}

/**
 * 在右侧栏打开一个会话（官方 subagentchat 标签；已开着时官方聚焦那个标签）。作为当前窗格里的一个标签打开，
 * 不另分窗格：右侧栏常在 300 宽，再分一格两边都放不下对话。
 */
function linksOpenAside(sessionId) {
  linksApp.ctx.sidebarRight.openResource(LINKS_CHAT_ADDRESS + encodeURIComponent(sessionId), { kind: 'subagentchat' })
}

/**
 * 「关联会话」行尾：在右侧栏打开。已归档、找不到的行不放。
 * @param {{itemId: string, dismissOverlay: () => void}} props 官方给的行 id 和关浮层。
 * @returns {unknown} React 节点。
 */
function LinksRowActions({ itemId, dismissOverlay }) {
  const { ctx, t } = linksApp
  const entry = linksUse(ctx.sessions.list).byId?.[itemId]
  const archived = (linksUse(ctx.workspaces.list).archivedSessionIds ?? []).includes(itemId)
  if (entry === undefined || archived) return null
  return h('button', {
    type: 'button',
    'aria-label': t('links.openInSidebarAria', { name: entry.displayTitle || itemId }),
    onClick: () => { linksOpenAside(itemId); dismissOverlay() },
  }, h(ui.IconChevronRightOutlineRegular, { size: 14 }))
}

/**
 * 子会话「环境」分栏里的「来自」行：照官方行的结构（data-session-panel-row、data-row-part），单击回到来源会话。
 * 来源会话已归档或找不到时整行置灰、不能点，行尾写原因。不是子会话时不画。
 * @param {{sessionId: string, dismissOverlay: () => void}} props 官方给的会话和关浮层。
 * @returns {unknown} React 节点。
 */
function LinksFromRow({ sessionId, dismissOverlay }) {
  const { ctx, t } = linksApp
  const { parentOf } = linksUse(linksStore)
  const byId = linksUse(ctx.sessions.list).byId
  const archivedIds = linksUse(ctx.workspaces.list).archivedSessionIds
  const from = linksFromOf({ sessionId, parentOf, byId, archivedIds })
  if (from === undefined) return null
  const live = from.kind === 'live'
  const label = from.title === undefined ? t('links.fromUnknown') : t('links.from', { title: from.title })
  const parts = [
    h('span', { key: 'icon', 'data-row-part': 'icon' }, h(ui.IconLinkOutlineRegular, { size: 16 })),
    h('span', { key: 'content', 'data-row-part': 'content' }, label),
  ]
  return h('div', { 'data-session-panel-row': '', 'data-dwb-links-from': from.kind },
    live
      ? h('button', {
        type: 'button', 'data-row-part': 'body', 'aria-label': t('links.fromAria', { name: from.title }),
        onClick: () => { ctx.uiWorkspace.openSession(from.parentId); dismissOverlay() },
      }, parts)
      : h('span', { 'data-row-part': 'body' }, parts),
    h('span', { 'data-row-part': 'trailing' }, live
      ? h('span', { className: 'dwb-links-goto', 'aria-hidden': true }, h(ui.IconRightUpOutlineRegular, { size: 14 }))
      : t(from.kind === 'archived' ? 'links.archived' : 'links.missing')))
}

/**
 * 侧边栏子会话的行尾标记。每次画完都请缩进重算一次（行挪了位置时官方会重画这一行）。
 * @param {{sessionId: string}} props 官方给的会话。
 * @returns {unknown} React 节点。
 */
function LinksRowMark({ sessionId }) {
  const { t } = linksApp
  const { parentOf } = linksUse(linksStore)
  const child = parentOf.has(sessionId)
  useEffect(() => { linksScheduleIndent?.() })
  useEffect(() => () => { linksScheduleIndent?.() }, [])
  if (!child) return null
  return h('span', { className: 'dwb-links-mark', role: 'img', 'aria-label': t('links.childMark') },
    h(ui.IconLinkOutlineRegular, { size: 12 }))
}

/** 请缩进在下一帧重算；applySessionLinks 时设好。 */
let linksScheduleIndent

/**
 * 侧边栏缩进（越过官方接口的唯一一处）：读官方会话行的 data-row-key 顺序，算出紧跟来源会话的子会话，
 * 写进一个样式元素。在父子记录、会话列表、工作区快照变化和行尾标记画完时重算，一帧最多一次。
 * @param {object} ctx 客户端上下文。
 * @returns {() => void} 撤销函数：移走样式元素，侧边栏回到官方原样。
 */
function linksMountIndent(ctx) {
  if (typeof document === 'undefined') return () => {}
  const style = document.createElement('style')
  style.dataset.plugin = 'dsh-workbench-session-links-indent'
  document.head.appendChild(style)
  let frame
  const recompute = () => {
    frame = undefined
    const keys = [...document.querySelectorAll('[data-row-key]')].map(element => element.getAttribute('data-row-key'))
    const css = linksIndentCss(linksIndented(keys, linksStore.getSnapshot().parentOf))
    if (style.textContent !== css) style.textContent = css
  }
  const schedule = () => { if (frame === undefined) frame = requestAnimationFrame(recompute) }
  linksScheduleIndent = schedule
  const offs = [linksStore.subscribe(schedule), ctx.sessions.list.subscribe(schedule), ctx.workspaces.list.subscribe(schedule)]
  schedule()
  return () => {
    for (const off of offs) off()
    if (frame !== undefined) cancelAnimationFrame(frame)
    linksScheduleIndent = undefined
    style.remove()
  }
}

/**
 * 「关联会话」活动：某个会话开出的会话，按官方活动条目给出。快照只在父子记录、会话列表、会话状态、
 * 工作区或语言变了时重算。
 * @param {object} ctx 客户端上下文。
 * @param {Function} t 词典。
 * @returns {object} 官方 SessionPanelActivity。
 */
function linksActivity(ctx, t) {
  return {
    id: LINKS_ACTIVITY_ID,
    order: LINKS_ACTIVITY_ORDER,
    title: () => t('links.title'),
    observe: (sessionId) => {
      const sources = [linksStore, ctx.sessions.list, ctx.uiSession.sessionStatus, ctx.workspaces.list, ctx.locale]
      let inputs = []
      let cached = []
      // 行的跳转函数按会话固定，官方面板比较条目时按函数身份比。
      const openers = new Map()
      const openerOf = (id) => {
        if (!openers.has(id)) openers.set(id, () => { ctx.uiWorkspace.openSession(id) })
        return openers.get(id)
      }
      return {
        getSnapshot: () => {
          const next = sources.map(source => source.getSnapshot())
          if (next.every((value, index) => value === inputs[index])) return cached
          inputs = next
          const [links, list, statuses, workspaces] = next
          const rows = linksItemsOf({ children: links.childrenOf.get(sessionId), byId: list.byId, statuses, archivedIds: workspaces.archivedSessionIds })
          cached = rows.map(row => ({
            id: row.id,
            status: row.status,
            text: row.text,
            time: row.timeKey === undefined ? row.time : t(row.timeKey),
            ...(row.status === 'canceled' ? { details: { statusText: t(row.timeKey ?? 'scard.state.stopped') } } : {}),
            ...(row.status === 'failed' ? { details: { statusText: t('scard.state.error') } } : {}),
            ...(row.kind === 'live' ? { action: { kind: 'goto', onClick: openerOf(row.id) } } : {}),
            ...(row.kind === 'missing' ? {} : { contextMenu: { kind: 'session', value: { sessionId: row.id, displayTitle: row.text } } }),
            ...(row.kind === 'archived' ? { details: { description: [t('links.archivedHint')] } } : {}),
            ...(row.kind === 'missing' ? { details: { description: [t('links.missingHint')] } } : {}),
          }))
          return cached
        },
        subscribe: (listener) => {
          const offs = sources.map(source => source.subscribe(listener))
          // 即便卡片在尚未加载的历史轮次里，面板也要能显示子会话的实际结果。
          offs.push(linksWatchOutcomes(ctx.sessions, () => linksStore.getSnapshot().childrenOf.get(sessionId)))
          return () => { for (const off of offs) off() }
        },
      }
    },
  }
}

/**
 * 重读父子记录的时机（不轮询）：会话列表里出现没见过的会话；子会话从进行中停下（等宿主写完回报再读）。
 * @param {object} ctx 客户端上下文。
 * @returns {() => void} 撤销函数。
 */
function linksMountReload(ctx) {
  let seen = new Set(Object.keys(ctx.sessions.list.getSnapshot().byId ?? {}))
  let statuses = ctx.uiSession.sessionStatus.getSnapshot()
  let timer
  let unseenTimer
  const offList = ctx.sessions.list.subscribe(() => {
    const byId = ctx.sessions.list.getSnapshot().byId ?? {}
    if (!linksUnseen(seen, byId)) return
    seen = new Set(Object.keys(byId))
    linksStore.load()
    // 会话控制器建好会话后宿主才写父子记录：列表先看到新会话时，过一会儿再读一次。
    clearTimeout(unseenTimer)
    unseenTimer = setTimeout(() => { linksStore?.load() }, LINKS_UNSEEN_RETRY_MS)
  })
  const offStatus = ctx.uiSession.sessionStatus.subscribe(() => {
    const next = ctx.uiSession.sessionStatus.getSnapshot()
    const stopped = linksStopped(statuses, next, new Set(linksStore.getSnapshot().parentOf.keys()))
    statuses = next
    if (!stopped) return
    clearTimeout(timer)
    timer = setTimeout(() => { linksStore.load() }, LINKS_SETTLE_MS)
  })
  const offReset = ctx.on('connection/reset', () => { linksStore.load() })
  return () => {
    offList()
    offStatus()
    offReset?.()
    clearTimeout(timer)
    clearTimeout(unseenTimer)
  }
}

/** 本模块的样式：侧边栏行尾标记、「来自」行。 */
const SESSION_LINKS_CSS = `
.dwb-links-mark{display:inline-flex;align-items:center;flex:none;margin-inline-start:6px;color:var(--dsw-alias-label-tertiary)}
[data-dwb-links-from] [data-row-part=content]{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
[data-dwb-links-from] [data-row-part=icon]{color:var(--dsw-alias-label-tertiary)}
[data-dwb-links-from=archived],[data-dwb-links-from=missing]{color:var(--dsw-alias-label-tertiary)}
[data-dwb-links-from] [data-row-part=trailing]{flex:none;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.dwb-links-goto{display:inline-flex;color:var(--dsw-alias-label-tertiary)}
`

/**
 * 挂关联会话的三处界面（新会话卡片这一行开着时调用）。
 * @param {{ctx: object, t: Function, store: {has: (id: string) => boolean}}} app 入口上下文。
 * @returns {() => void} 撤销函数。
 */
function applySessionLinks(app) {
  const { ctx, t } = app
  linksApp = app
  linksStore = linksCreateStore()
  const disposers = [mountModuleStyle('dsh-workbench-session-links', SESSION_LINKS_CSS)]
  const keep = (dispose) => { disposers.push(dispose) }
  // 会话面板的服务可能不在（官方改版或关掉了会话面板）：那时不注册，分栏不出现，其余照常。
  const fiber = ctx.inject(['sessionPanelActivities'], (inner) => {
    inner.effect(() => inner.sessionPanelActivities.register(linksActivity(ctx, t)), '@miint-sunny/dsh-workbench/session-links: activity')
  })
  keep(() => { fiber.dispose() })
  keep(ctx.slots.inject('conversation.session.panel.activity.icon', () => ctx.slots.register(
    { name: 'conversation.session.panel.activity.icon', key: LINKS_ACTIVITY_ID },
    () => h(ui.IconNewChatOutlineRegular, { size: 16 }))))
  keep(ctx.slots.inject('conversation.session.panel.activity.item.actions', () => ctx.slots.register(
    { name: 'conversation.session.panel.activity.item.actions', key: LINKS_ACTIVITY_ID },
    LinksRowActions)))
  keep(ctx.slots.inject('conversation.session.panel.environment.row', () => ctx.slots.register(
    { name: 'conversation.session.panel.environment.row', id: 'dsh-workbench-session-from', order: 10 },
    LinksFromRow)))
  keep(ctx.slots.inject('sidebar.session.row.trailing', () => ctx.slots.register(
    { name: 'sidebar.session.row.trailing', id: 'dsh-workbench-session-links', order: 50 },
    LinksRowMark)))
  keep(ctx.slots.inject('contextMenu.icon', function* () {
    yield ctx.slots.register({ name: 'contextMenu.icon', key: 'dsh-workbench.links.source' }, (props) => h(ui.IconRightUpOutlineRegular, props))
  }))
  keep(ctx.effect(() => ctx.contextMenus.register({
    id: 'dsh-workbench.session-links',
    target: 'session',
    order: LINKS_MENU_ORDER,
    observe: () => [linksStore, ctx.sessions.list, ctx.workspaces.list, ctx.locale],
    resolve: ({ sessionId }) => {
      const link = linksStore.getSnapshot().parentOf.get(sessionId)
      if (link === undefined) return []
      const byId = ctx.sessions.list.getSnapshot().byId ?? {}
      const archived = ctx.workspaces.list.getSnapshot().archivedSessionIds ?? []
      const current = mainViewSessionId(byId)
      const items = []
      // 已经在来源会话里时不列「打开来源会话」（会话面板「关联会话」行的右键就是这种情况）。
      if (current !== link.parentId) {
        items.push({
          id: 'open-source', label: t('links.openSource'), icon: { key: 'dsh-workbench.links.source' },
          ...(byId[link.parentId] === undefined || archived.includes(link.parentId) ? { disabled: true } : {}),
          run: () => { ctx.uiWorkspace.openSession(link.parentId) },
        })
      }
      return items
    },
  }), '@miint-sunny/dsh-workbench/session-links: menu'))
  keep(linksMountIndent(ctx))
  keep(linksMountReload(ctx))
  linksStore.load()
  return () => {
    for (const dispose of disposers.splice(0).reverse()) dispose()
    linksStore.dispose()
    linksStore = undefined
    linksApp = undefined
  }
}
