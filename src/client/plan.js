/**
 * 计划全文行（dsh-workbench/plan）：把计划全文显示在对话里。待审时（提交计划的事件一落盘）
 * 全文直接显示在对话流里，无需等待本轮结束。做法照官方 goal 和 user-questions：
 * `ctx.uiConversation.events.register` 加一个事件定义（认官方 submittedPlan 的三种事件，只带
 * callId，不自己解析计划正文），`conversation.chat.node` 插槽按节点的 kind 渲染；正文从官方
 * `turnDataSource(轮次, 'submitted-plan')` 按 callId 取，和官方「打开计划」卡片同一个数据源。
 * 节点站在轮这一级（groupTree 'turn'），这一轮结束后不会被折叠进「已完成」。待审时按调用号
 * 让出官方轮尾卡和自动侧栏 opener，仍保留官方的手动打开入口；数据缺失时官方展示照常回退。
 */
import { defineFeature } from './features.js'
import { PACKAGE_NAME } from './package.js'
import { mountModuleStyle } from './style.js'

/** 计划全文行要的 DSH 服务：会话绑定、对话视图（事件定义和聊天快照里的计划节点）。 */
const PLAN_INJECT = ['sessions', 'uiConversation']

/** 本功能的中文界面文字（都是 DSH 词典里已有的叫法）。 */
export const PLAN_ZH = {
  'plan.state.pending': '计划待审',
  'plan.expand': '展开',
  'plan.collapse': '收起',
  'plan.copy': '复制',
  'plan.copied': '已复制',
  'plan.codeBlock': '代码块',
  'plan.wrap': '换行',
  'plan.unwrap': '不换行',
  'plan.footnotes': '脚注',
}

/** 本功能的英文界面文字，键和 PLAN_ZH 一一对应。 */
export const PLAN_EN = {
  'plan.state.pending': 'Plan review',
  'plan.expand': 'Expand',
  'plan.collapse': 'Collapse',
  'plan.copy': 'Copy',
  'plan.copied': 'Copied',
  'plan.codeBlock': 'Code block',
  'plan.wrap': 'Wrap',
  'plan.unwrap': 'Do not wrap',
  'plan.footnotes': 'Footnotes',
}

const PLAN_CSS = `
[data-chat-flow-kind=dsh-workbench-plan]:has(>[data-slot="conversation.chat.node"]:empty){display:none}
.dwb-plan{box-sizing:border-box;width:100%;min-width:0;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-card-fill);overflow:hidden}
.dwb-plan+.dwb-plan{margin-top:10px}
.dwb-plan-head{display:flex;align-items:center;gap:8px;padding:10px 14px;color:var(--dsw-alias-label-secondary)}
.dwb-plan-state{flex:none;display:inline-flex;align-items:center;gap:6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.dwb-plan-body{padding:2px 16px 14px;color:var(--dsw-alias-label-primary);font-size:14px;line-height:1.75;overflow-wrap:anywhere}
.dwb-plan-body[data-collapsed]{box-sizing:content-box;max-height:176px;overflow-y:auto;overscroll-behavior:contain}
.dwb-plan-foot{display:flex;justify-content:center;padding:0 14px 10px}
`

/** 正文高过这个值才收起（CSS 像素）：短计划约 404，不收；长计划要收。收起后限高 176。 */
const PLAN_ROLLUP_HEIGHT = 480

const PLAN_NODE_KIND = 'dsh-workbench-plan'
const OFFICIAL_PLAN_MODULE = '@deepseek-ai/dsh-client-ui-plan'
const OFFICIAL_PLAN_TAIL = 'conversation.chat.turnTail'
const OFFICIAL_PLAN_REVIEW_ACTIONS = 'conversation.plan-review.actions'
const OFFICIAL_PLAN_SLOT_ID = OFFICIAL_PLAN_MODULE

const NO_CHAT_SUBSCRIBE = () => () => {}
const NO_CHAT_SNAPSHOT = () => undefined
const NO_STATUS_SUBSCRIBE = () => () => {}
const EMPTY_STATUS = new Map()
const NO_STATUS_SNAPSHOT = () => EMPTY_STATUS

/**
 * 一个事件是不是提交计划。照官方 dsh-client-ui-plan 的 submittedPlan 认的三种事件
 * （tool/call、tool/ptc-dispatch-start、tool/ptc-dispatch，工具名 exit_plan_mode，计划要有
 * 首个 # 标题）；这里只用来认身份，正文渲染走 turnDataSource，不经过这里。
 * @param {{type: string, data: object}} event 会话日志事件。
 * @returns {{callId: string, markdown: string, title: string} | undefined} 认得的计划；别的 undefined。
 */
export function submittedPlanOf(event) {
  if (event.type !== 'tool/call' && event.type !== 'tool/ptc-dispatch-start' && event.type !== 'tool/ptc-dispatch') return undefined
  const data = event.data
  if (typeof data !== 'object' || data === null || Array.isArray(data) || data.name !== 'exit_plan_mode') return undefined
  const callId = event.type === 'tool/call' ? data.callId : data.subCallId
  if (typeof callId !== 'string' || callId === '') return undefined
  let args = data.arguments
  if (event.type === 'tool/call') {
    if (typeof args !== 'string') return undefined
    try {
      args = JSON.parse(args)
    } catch {
      return undefined
    }
  }
  if (typeof args !== 'object' || args === null || Array.isArray(args) || typeof args.plan !== 'string') return undefined
  const title = /^#\s+(\S[^\r\n]*)/.exec(args.plan.trim())?.[1]
  return title === undefined ? undefined : { callId, markdown: args.plan, title }
}

/**
 * 这份计划要不要收起。按实际渲染的高度算，窄窗口里同一份计划更高，也算得对。
 * @param {number} height 正文实际高度。
 * @param {boolean} expanded 用户点开了。
 * @returns {{collapsed: boolean, showsToggle: boolean}} 现在收起没有、要不要显示「展开/收起」。
 */
export function planRollupState(height, expanded) {
  const showsToggle = height > PLAN_ROLLUP_HEIGHT
  return { collapsed: showsToggle && !expanded, showsToggle }
}

/**
 * 这一次 exit_plan_mode 的结果。一份被要求修改的计划不是「已批准」，所以要看工具结果，
 * 不能看「现在没在等审阅」。
 * @param {{locations: {getTurn: Function}, nodes: {get: Function}}} snapshot useChat 的 ChatSnapshot。
 * @param {number} turn 计划所在的轮次号。
 * @param {string} callId 工具调用 id。
 * @returns {'open' | 'closed'} 还没有结果或已经结束（包括这一轮找不到这次调用）。
 */
export function planOutcomeOf(snapshot, turn, callId) {
  for (const key of snapshot.locations.getTurn(turn)) {
    const node = snapshot.nodes.get(key)
    const root = node?.kind === 'tool-call' ? node.data.root : undefined
    if (!root) continue
    const calls = [root]
    for (const call of calls) {
      if (call.callId === callId) return call.kind === 'tool-result' ? 'closed' : 'open'
      for (const child of call.subCalls ?? []) calls.push(child)
    }
  }
  return 'closed'
}

/**
 * 头部只显示对应调用仍待审的状态。
 * @param {'open' | 'closed'} outcome planOutcomeOf 的结果。
 * @param {string | undefined} pendingCallId 当前等待审阅的工具调用号。
 * @param {string} callId 这份计划的工具调用号。
 * @returns {{key: string, tone: 'pending'} | undefined} 词典键和样子；没有状态时 undefined。
 */
export function planViewState(outcome, pendingCallId, callId) {
  return outcome === 'open' && pendingCallId === callId
    ? { key: 'plan.state.pending', tone: 'pending' }
    : undefined
}

/**
 * Whether the exact submitted plan already renders as a full-text workbench node.
 * Unknown snapshots, missing Nodes, unsupported locations, and unavailable plan
 * projections all preserve the official plan UI.
 * @param {object | undefined} snapshot Chat snapshot.
 * @param {string | undefined} callId Submitted-plan invocation identity.
 * @returns {boolean} Whether the corresponding full-text card can render.
 */
export function hasInlinePlan(snapshot, callId) {
  if (typeof callId !== 'string' || callId === '' || snapshot?.nodes === undefined) return false
  try {
    const node = snapshot.nodes.values().find(value => value.kind === PLAN_NODE_KIND && value.id === callId)
    if (node === undefined || (node.location?.kind !== 'turn' && node.location?.kind !== 'step')) return false
    const turn = node.location.turn?.turn
    if (!Number.isInteger(turn)) return false
    const plans = snapshot.nodes.turnDataSource(turn, 'submitted-plan')?.getSnapshot()
    return Array.isArray(plans) && plans.some(plan => plan.callId === callId)
  } catch {
    return false
  }
}

/**
 * Remove only the pending invocation whose full-text card is available.
 * @param {readonly object[] | undefined} plans Official submitted plans for one turn.
 * @param {string | undefined} pendingCallId Currently reviewed invocation.
 * @param {boolean} inlineAvailable Whether its workbench full-text node can render.
 * @returns {readonly object[] | undefined} Original plans with only the duplicate removed.
 */
export function plansAfterReviewDeduplication(plans, pendingCallId, inlineAvailable) {
  if (!Array.isArray(plans) || !inlineAvailable || typeof pendingCallId !== 'string' || pendingCallId === '') return plans
  if (!plans.some(plan => plan.callId === pendingCallId)) return plans
  return plans.filter(plan => plan.callId !== pendingCallId)
}

/** Read the official Chat observable for one Session without touching transcript internals. */
function planChat(ctx, sessionId) {
  try {
    const binding = ctx.sessions.binding(sessionId)
    return binding === undefined ? undefined : ctx.uiConversation.binding(binding).target('chat')
  } catch {
    return undefined
  }
}

/** Read a Session-bound official slot registration and its injected capability as a shadow. */
function shadowOfficialPlanSlot(ctx, name, componentFactory) {
  let official
  let disposeShadow
  const reconcile = () => {
    const next = ctx.slots.entries(name).find(entry =>
      entry.module === OFFICIAL_PLAN_MODULE && entry.options.id === OFFICIAL_PLAN_SLOT_ID)
    if (next === official) return
    disposeShadow?.()
    disposeShadow = undefined
    official = next
    // A child declaration belongs to its original entry and cannot be declared twice.
    if (official === undefined || official.children !== undefined) return
    const { id, order, label, priority } = official.options
    disposeShadow = ctx.slots.register({
      name,
      id,
      order,
      label,
      priority: (priority ?? 0) - 1,
      ...(official.locale === undefined ? {} : { locale: official.locale }),
      ...(official.inject === undefined ? {} : { inject: official.inject }),
      ...(official.store === undefined ? {} : { store: official.store }),
    }, componentFactory(ctx, official))
  }
  return ctx.slots.inject(name, () => {
    const unsubscribe = ctx.slots.subscribe(name, reconcile)
    reconcile()
    return () => {
      unsubscribe()
      disposeShadow?.()
      disposeShadow = undefined
      official = undefined
    }
  })
}

/** React hook over the Session's plan projection snapshot, used by slot shadows. */
function usePlanSnapshot(ctx, sessionId) {
  const chat = planChat(ctx, sessionId)
  return React.useSyncExternalStore(
    chat?.subscribe ?? NO_CHAT_SUBSCRIBE,
    chat?.getSnapshot ?? NO_CHAT_SNAPSHOT,
    chat?.getSnapshot ?? NO_CHAT_SNAPSHOT,
  )
}

// 阻塞式计划审阅没有 wait，调用号随问题的 plan-review 意图传递。
function pendingPlanCallId(pending) {
  if (pending?.kind !== 'plan-review') return undefined
  const intent = pending.questions?.[0]?.intent
  return intent?.kind === 'plan-review' ? intent.callId : pending.callId
}

/** Wrap the official turn-tail list, omitting just the pending plan already visible inline. */
function PlanCardsWithoutInlineDuplicate({ ctx, Original, ...props }) {
  const snapshot = usePlanSnapshot(ctx, props.sessionId)
  const statusSource = ctx.uiSession?.sessionStatus
  const status = React.useSyncExternalStore(
    statusSource?.subscribe ?? NO_STATUS_SUBSCRIBE,
    statusSource?.getSnapshot ?? NO_STATUS_SNAPSHOT,
    statusSource?.getSnapshot ?? NO_STATUS_SNAPSHOT,
  )
  const pending = status.get(props.sessionId)?.pendingInteraction
  const pendingCallId = pendingPlanCallId(pending)
  const turnKey = String(props.turn.turn)
  const usePlans = key => {
    const plans = props.usePlans(key)
    if (key !== turnKey) return plans
    return plansAfterReviewDeduplication(plans, pendingCallId, hasInlinePlan(snapshot, pendingCallId))
  }
  return h(Original, { ...props, usePlans })
}

/** Keep the official manual plan link while stopping its automatic duplicate sidebar open. */
function PlanReviewActionWithoutAutoOpen({ ctx, Original, ...props }) {
  const snapshot = usePlanSnapshot(ctx, props.sessionId)
  if (!hasInlinePlan(snapshot, props.review?.callId)) return h(Original, props)
  const t = props.t
  return h(ui.Button, {
    variant: 'ghost',
    size: 'sm',
    title: t('preview.open'),
    'aria-label': t('preview.open'),
    onClick: () => props.openReview(props.review, props.requestKey),
  }, t('preview.full'))
}

/** 计划全文的事件定义：提交计划一落盘就在对话流里占一个位置，正文按 callId 现取。 */
export const planDefinition = {
  kind: PLAN_NODE_KIND,
  target: 'chat',
  match: (event) => {
    const plan = submittedPlanOf(event)
    return plan === undefined ? null : {
      id: plan.callId,
      role: event.type === 'tool/ptc-dispatch' ? 'update' : 'start',
    }
  },
  start: (_context, match) => ({ callId: submittedPlanOf(match.event).callId }),
  update: (context) => context.state,
  buildViewNode: (context) => {
    const start = context.start ?? context.matches[0]
    if (start === undefined) return null
    return {
      key: context.key,
      kind: 'dsh-workbench-plan',
      id: context.id,
      target: 'chat',
      // 站在提交计划事件的位置；groupTree 'turn' 让它站在轮这一级，这一轮结束后不折进「已完成」。
      anchorSeq: start.event.seq,
      location: start.location,
      groupTree: 'turn',
      visibility: 'visible',
      data: { callId: context.id },
    }
  },
}

/** 一份计划的全文卡。 */
function PlanCard({ app, plan, turn, useChat, useSessionStatus, sessionId }) {
  const { t } = app
  const outcome = useChat(snapshot => planOutcomeOf(snapshot, turn, plan.callId))
  const pendingCallId = useSessionStatus(map => {
    const pending = map.get(sessionId)?.pendingInteraction
    return pendingPlanCallId(pending)
  })
  const [height, setHeight] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const content = useRef(null)
  // 量里面这层：收起时外层被限高，里面这层还是全文的高度。
  React.useLayoutEffect(() => {
    const element = content.current
    const measure = () => { setHeight(element.offsetHeight) }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [])
  // MarkdownText 按 labels 的引用决定要不要重新渲染；代码块和脚注要用它，不传会抛错。
  const labels = useMemo(() => ({
    code: {
      copyLabel: t('plan.copy'),
      copiedLabel: t('plan.copied'),
      toolbarLabels: { codeLabel: t('plan.codeBlock'), wrapLabel: t('plan.wrap'), unwrapLabel: t('plan.unwrap') },
    },
    footnotes: t('plan.footnotes'),
  }), [t])
  const state = planViewState(outcome, pendingCallId, plan.callId)
  const rollup = planRollupState(height, expanded)
  return h('article', { className: 'dwb-plan', 'data-plan-full-text': plan.callId },
    state === undefined ? null : h('div', { className: 'dwb-plan-head' },
      h('span', { className: 'dwb-plan-state', 'data-tone': state.tone },
        h(ui.StateDot, { state: 'warning' }), t(state.key))),
    h('div', { className: 'dwb-plan-body', 'data-collapsed': rollup.collapsed ? '' : undefined },
      h('div', { ref: content },
        h(ui.MarkdownText, { text: plan.markdown, labels, textInteractionSource: true }))),
    rollup.showsToggle
      ? h('div', { className: 'dwb-plan-foot' },
        h(ui.Button, {
          variant: 'outline',
          size: 'sm',
          icon: h(rollup.collapsed ? ui.IconChevronDownOutlineRegular : ui.IconChevronUpOutlineRegular, { size: 14 }),
          'aria-expanded': !rollup.collapsed,
          onClick: () => { setExpanded(current => !current) },
        }, t(rollup.collapsed ? 'plan.expand' : 'plan.collapse')))
      : null)
}

/**
 * 对话流里的一处计划全文：节点带 callId，正文从官方 turnDataSource 按轮次取（和官方卡片
 * 同一个来源），快照还没有或这一轮还没有这份计划时不显示。useChat、useSessionStatus 是
 * DSH 给这个插槽的标准 hook。
 * @param {object} props 插槽的属性：node（数据只带 callId 和位置），加 DSH 给的 useChat、useSessionStatus 和本行注入的 usePlans、sessionId。
 * @returns {object | null} 这一份计划的全文卡。
 */
function PlanNodeView({ app, node, sessionId, usePlans, useChat, useSessionStatus }) {
  const turn = node.location.kind === 'turn' || node.location.kind === 'step' ? node.location.turn.turn : undefined
  const plans = usePlans(String(turn))
  const plan = plans?.find(entry => entry.callId === node.data.callId)
  if (turn === undefined || plan === undefined) return null
  return h(PlanCard, { app, plan, turn, useChat, useSessionStatus, sessionId })
}

/**
 * 和官方计划卡片同一个数据源：本会话聊天快照里这一轮的 submitted-plan 节点（开放轮次也
 * 有，待审时全文就取得到）。快照还没建好时返回 undefined，渲染器按「没有值」处理，行不
 * 显示，不让这一轮崩掉。sessionId 跟着一起给组件。只在这个插槽真的渲染时才被调用，
 * 不用官方对话视图的页面不会走到这里。
 * @param {object} ctx 客户端上下文（要 sessions、uiConversation）。
 * @param {string} sessionId 会话 id。
 * @returns {{sessionId: string, keyedHooks: {plans: (turn: string) => object | undefined}}} 插槽的 inject 结果；组件拿到 usePlans。
 */
function planSources(ctx, sessionId) {
  const binding = ctx.sessions.binding(sessionId)
  const chat = binding === undefined ? undefined : ctx.uiConversation.binding(binding).target('chat')
  return {
    sessionId,
    keyedHooks: {
      plans: (turn) => chat?.getSnapshot()?.nodes.turnDataSource(Number(turn), 'submitted-plan'),
    },
  }
}

/**
 * 挂载计划全文行（插件页里这一行开着时调用）。
 * @param {{ctx: object, t: Function}} app 入口上下文。
 * @returns {() => void} 撤销函数；撤销后对话里只剩官方的「打开计划」卡片。
 */
export function applyPlan(app) {
  const { ctx } = app
  const disposers = [mountModuleStyle('dsh-workbench-plan', PLAN_CSS)]
  disposers.push(ctx.uiConversation.events.register(planDefinition))
  disposers.push(shadowOfficialPlanSlot(ctx, OFFICIAL_PLAN_TAIL, (context, entry) => {
    const Original = entry.component
    return props => h(PlanCardsWithoutInlineDuplicate, { ctx: context, Original, ...props })
  }))
  disposers.push(shadowOfficialPlanSlot(ctx, OFFICIAL_PLAN_REVIEW_ACTIONS, (context, entry) => {
    const Original = entry.component
    return props => h(PlanReviewActionWithoutAutoOpen, { ctx: context, Original, ...props })
  }))
  disposers.push(ctx.slots.inject('conversation.chat.node', () => ctx.slots.register(
    {
      name: 'conversation.chat.node', key: 'dsh-workbench-plan', locale: PACKAGE_NAME,
      inject: (sessionId) => planSources(ctx, sessionId),
    },
    (props) => h(PlanNodeView, { app, ...props }))))
  return () => { for (const dispose of disposers) dispose() }
}

defineFeature('plan', { inject: PLAN_INJECT, zh: PLAN_ZH, en: PLAN_EN, mount: applyPlan })
