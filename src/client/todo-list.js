/**
 * 对话末尾任务清单（feat#334，独立模块；以后可按 chore#344 直接拆成单独的包）。
 *
 * 状态来源：对齐 DSH 原生 `todos` 投影，直接由已提交的 `todo/write` 事件驱动（顶层调用、
 * PTC `run_code` 子调用、分叉切在 `todo/write` 与错误 `tool/result` 之间都不会丢清单）；
 * 分页截断窗口若在 `todo/write` 之后才开始，运行中与最新已结束轮回退读 `useProjection('todos')`，
 * 向前补页 `prepend` 载入历史后自动切回事件快照。
 *
 * 运行中（样稿图 11）：通过 `ctx.uiConversation.events.register` 登记会话级节点
 * （`dsh-workbench-todo:session`，`target: 'chat'`，`groupTree: 'turn'`，`anchorSeq = 1e15 + turn`），
 * 只列任务，不加标题和计数。圆形图标区分三态：做完是灰色实心圆加勾（`done`），
 * 正在做是转圈的圆（`now`），没做是空心圆（`todo`）。超过 8 项在容器内滚动（216px = 8×20 + 7×8），
 * 正在做的一项自动滚入视野。
 *
 * 轮次结束（样稿图 12、图 13）：把会话节点切为 `visibility: 'hidden'`（保留同一 key 避免撤回报错，
 * 并释放 turn 末尾位置，不干扰官方 `TurnTailNodeView.lastContent` 的分支按钮和常驻操作排），
 * 同时把各轮已提交清单留在 `data.byTurn`；`conversation.chat.turnTail`（`id: 'dsh-workbench-todo-tail'`，
 * `order: -10`，紧跟在回答下面、排在官方文件卡和别的卡片之前）通过 `useChat` 读取对应轮次收成一行，点开展开完整清单。
 *
 * 输入框上方（`conversation.input.dock`）：复用官方 `todo` 行的公开登记和会话作用域；仅当本会话有
 * 工作台任务清单时盖住同 ID 行。其他会话将原组件和注入原样呈现，不影响排队消息等抽屉项。
 */
import { mountModuleStyle } from './style.js'

/** 本模块需要的 DSH 服务（并进 main.js 的 INJECT，去重）。 */
export const TODO_LIST_INJECT = ['uiConversation']

/** 本模块的中文文案，用词遵循 DSH 任务词典（`todo.*`）。 */
export const TODO_LIST_ZH = {
  'todoList.title': '任务',
  'todoList.status.completed': '已完成',
  'todoList.status.inProgress': '进行中',
  'todoList.status.pending': '待处理',
  'todoList.tailDone': '已完成 {done}/{total}',
  'todoList.tailStopped': '已完成 {done}/{total} · 停在 {current}',
}

/** 本模块的英文文案，键与 TODO_LIST_ZH 一一对应，用词遵循 DSH 英文词典。 */
export const TODO_LIST_EN = {
  'todoList.title': 'To-dos',
  'todoList.status.completed': 'Completed',
  'todoList.status.inProgress': 'In progress',
  'todoList.status.pending': 'Pending',
  'todoList.tailDone': 'Completed {done}/{total}',
  'todoList.tailStopped': 'Completed {done}/{total} · Stopped at {current}',
}

/**
 * 独立样式（前缀 `.dwb-tl-`）：颜色全用 DSH `--dsw-alias-*` / `--dsw-radius-*` 变量。
 * 外框和每轮末尾的其他卡片一样，照 DSH 文件卡的圆角、描边和底色（DESIGN.md「每轮末尾的卡片」）；
 * 列表最大高度 216px（8 行 × 20px + 7 个 × 8px 间距），恰好 8 项不滚动，第 9 项起内部滚动。
 */
export const TODO_LIST_CSS = `
[data-chat-flow-kind=dsh-workbench-todo]:empty{display:none}
.dwb-tl-card{box-sizing:border-box;display:grid;gap:0;padding:10px 16px;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-card-fill);min-width:0}
.dwb-tl-list{list-style:none;margin:0;padding:0;display:grid;gap:8px;max-height:216px;overflow-y:auto;scrollbar-width:thin;scrollbar-color:var(--dsw-alias-label-dimmed) transparent;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2)}
.dwb-tl-line+.dwb-tl-list{margin-top:8px}
.dwb-tl-item{display:flex;align-items:center;gap:10px;min-width:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.dwb-tl-item[data-status=completed]{color:var(--dsw-alias-label-caption)}
.dwb-tl-item[data-status=in_progress]{color:var(--dsw-alias-label-primary)}
.dwb-tl-text{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.dwb-tl-glyph{box-sizing:border-box;display:grid;flex:none;place-items:center;width:16px;height:16px;border-radius:50%;corner-shape:round}
.dwb-tl-glyph svg{width:11px;height:11px}
.dwb-tl-glyph[data-state=done]{background:var(--dsw-alias-label-caption);color:var(--dsw-alias-bg-base)}
.dwb-tl-glyph[data-state=now]{border:1.5px solid var(--dsw-alias-label-dimmed);border-top-color:var(--dsw-alias-label-primary);animation:dwb-tl-spin 1s linear infinite}
.dwb-tl-card[data-ended] .dwb-tl-glyph[data-state=now]{animation:none}
.dwb-tl-glyph[data-state=todo]{border:1.5px solid var(--dsw-alias-label-dimmed)}
.dwb-tl-line{display:flex;align-items:center;gap:10px;width:100%;min-height:0;height:24px;padding:0;border:0;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer}
.dwb-tl-line:hover{color:var(--dsw-alias-label-secondary)}
.dwb-tl-line:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px;border-radius:var(--dsw-radius-xs)}
.dwb-tl-line-text{flex:1 1 auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-variant-numeric:tabular-nums}
.dwb-tl-chev{display:grid;flex:none;place-items:center;width:16px;height:16px;color:var(--dsw-alias-label-tertiary)}
.dwb-tl-chev svg{width:14px;height:14px}
@keyframes dwb-tl-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.dwb-tl-glyph[data-state=now]{animation:none}}
`

/** 自定义对话节点的种类。 */
export const TODO_NODE_KIND = 'dsh-workbench-todo'
/** 会话级节点 key（对齐 DSH `conversationContextKey(kind, id) = \`${kind.length}:${kind}${id}\``）。 */
export const TODO_SESSION_KEY = `${TODO_NODE_KIND.length}:${TODO_NODE_KIND}session`
/** 轮次结束后的清单摘要在 conversation.chat.turnTail 里的条目 id。 */
const TODO_TAIL_SLOT_ID = 'dsh-workbench-todo-tail'
/** 运行中节点锚点基准：大于本轮所有真实/暂态事件 seq，保证始终排在轮次末尾且流式块到来时不重排。 */
export const TODO_LIVE_ANCHOR_BASE = 1e15
/** 轮次结束后已物化隐藏节点的 seq 偏移（贴在 turn/end 之后、官方 turn-tail 0.1 之前）。 */
export const TODO_ENDED_SEQ_OFFSET = 0.05

const TODO_VALID_STATUSES = new Set(['pending', 'in_progress', 'completed'])
const TODO_TURN_EVENTS = new Set([
  'turn/start',
  'turn/end',
  'step/start',
  'tool/call',
  'tool/ptc-dispatch',
  'assistant/message',
  'user/message',
  'user/steering',
])

/**
 * 校验并规范化任务数组（规则与官方 `dsh-tool-todo` 一致，允许空数组 `[]` 表示清空）。纯函数。
 * @param {unknown} raw `todo/write` 或 `todos` 投影里的任务数组。
 * @returns {ReadonlyArray<{content: string, status: 'pending' | 'in_progress' | 'completed'}> | undefined} 合法任务数组；不合法时 undefined。
 */
export function normalizeTodoList(raw) {
  if (!Array.isArray(raw)) return undefined
  const seen = new Set()
  const items = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return undefined
    if (typeof item.content !== 'string' || !TODO_VALID_STATUSES.has(item.status)) return undefined
    const content = item.content.trim()
    if (content === '' || seen.has(content)) return undefined
    seen.add(content)
    items.push({ content, status: item.status })
  }
  return items
}

/**
 * 把任务状态映射成圆形图标的 `data-state` 值（`done` / `now` / `todo`）。纯函数。
 * @param {string} status 任务状态。
 * @returns {'done' | 'now' | 'todo'} 圆形图标状态。
 */
export function todoItemGlyphState(status) {
  if (status === 'completed') return 'done'
  if (status === 'in_progress') return 'now'
  return 'todo'
}

/** 任务状态对应的可读文案（DSH 词典用语）。 */
function todoItemStatusLabel(status, t) {
  if (status === 'completed') return t('todoList.status.completed')
  if (status === 'in_progress') return t('todoList.status.inProgress')
  return t('todoList.status.pending')
}

/** 从事件载荷读取合法的轮次号（非负安全整数）。 */
function todoEventTurn(event) {
  const turn = event?.data?.turn
  return typeof turn === 'number' && Number.isSafeInteger(turn) && turn >= 0 ? turn : undefined
}

/**
 * 筛选会话级任务清单关心的事件：直接认 `todo/write` 与轮次边界/归属事件（均以 `role: 'start'`
 * 汇入同一 `session` 上下文，确保任意截断窗口和向前补页 `prepend` 都能重放），
 * 拒绝非 `append` 的 `tool/result`、非法轮次号和高频 `assistant/live-chunk`。纯函数。
 * @param {object} event 会话流事件。
 * @returns {{id: 'session', role: 'start'} | null} 匹配结果或 null。
 */
export function matchTodoEvent(event) {
  if (event === null || event === undefined || typeof event !== 'object') return null
  if (event.type === 'todo/write') return { id: 'session', role: 'start' }
  const turn = todoEventTurn(event)
  if (turn === undefined) return null
  if (TODO_TURN_EVENTS.has(event.type)) return { id: 'session', role: 'start' }
  if (event.type === 'tool/result' && (event.surfaceOp === undefined || event.surfaceOp === 'append')) {
    return { id: 'session', role: 'start' }
  }
  return null
}

/** 从匹配事件提取轮次位置；step 位置提升成 turn 位置并尽量复用原对象引用。 */
function todoTurnLocationOf(match, previous) {
  const loc = match.location
  if (loc === undefined) return previous
  if (loc.kind === 'turn') {
    return previous?.kind === 'turn' && previous.turn === loc.turn ? previous : loc
  }
  if (loc.kind === 'step') {
    return previous?.kind === 'turn' && previous.turn === loc.turn ? previous : { kind: 'turn', turn: loc.turn }
  }
  return previous
}

/** 读匹配事件归属的轮次号（优先 `location.turn.turn`，缺省再读 `event.data.turn`）。 */
function todoMatchTurn(match) {
  const loc = match.location
  if (loc?.kind === 'turn' || loc?.kind === 'step') return loc.turn.turn
  return todoEventTurn(match.event)
}

/** 会话级任务状态初始值。 */
function todoInitialState() {
  return {
    turns: new Map(),
    byTurn: {},
    activeTurn: undefined,
    pendingLeadingTodos: undefined,
    lastTurnLocation: undefined,
    latestEndSeq: undefined,
    latestSeq: 0,
  }
}

/** 把一条匹配事件折叠进会话级任务状态。 */
function todoFoldMatch(state, match) {
  const event = match.event
  const seq = typeof event.seq === 'number' ? event.seq : state.latestSeq
  const latestSeq = Math.max(state.latestSeq, seq)

  if (event.type === 'todo/write') {
    const todos = normalizeTodoList(event.data?.todos)
    if (todos === undefined) return latestSeq === state.latestSeq ? state : { ...state, latestSeq }
    const turn = todoMatchTurn(match) ?? state.activeTurn
    if (turn === undefined) {
      return { ...state, pendingLeadingTodos: todos, latestSeq }
    }
    const prev = state.turns.get(turn)
    const location = todoTurnLocationOf(match, prev?.location)
    const ended = prev?.ended ?? false
    const nextEntry = {
      turn,
      hasStart: prev?.hasStart ?? false,
      hasTodoWrite: true,
      todos,
      ended,
      endSeq: prev?.endSeq,
      location,
    }
    const turns = new Map(state.turns)
    turns.set(turn, nextEntry)
    const byTurn = { ...state.byTurn, [turn]: { turn, todos, ended } }
    return {
      ...state,
      turns,
      byTurn,
      activeTurn: ended ? state.activeTurn : turn,
      lastTurnLocation: location ?? state.lastTurnLocation,
      latestSeq,
    }
  }

  const turn = todoMatchTurn(match)
  if (turn === undefined) return latestSeq === state.latestSeq ? state : { ...state, latestSeq }
  const prev = state.turns.get(turn)
  const location = todoTurnLocationOf(match, prev?.location)
  const lastTurnLocation = location ?? state.lastTurnLocation

  if (event.type === 'turn/start') {
    const nextEntry = {
      turn,
      hasStart: true,
      hasTodoWrite: false,
      todos: null,
      ended: false,
      endSeq: undefined,
      location,
    }
    const turns = new Map(state.turns)
    turns.set(turn, nextEntry)
    let byTurn = state.byTurn
    if (Object.hasOwn(byTurn, turn)) {
      byTurn = { ...byTurn }
      delete byTurn[turn]
    }
    return {
      ...state,
      turns,
      byTurn,
      activeTurn: turn,
      pendingLeadingTodos: undefined,
      lastTurnLocation,
      latestSeq,
    }
  }

  if (event.type === 'turn/end') {
    const bindLeading = state.pendingLeadingTodos !== undefined && !(prev?.hasStart) && !(prev?.hasTodoWrite)
    const hasTodoWrite = bindLeading || (prev?.hasTodoWrite ?? false)
    const todos = bindLeading ? state.pendingLeadingTodos : (prev?.todos ?? null)
    const nextEntry = {
      turn,
      hasStart: prev?.hasStart ?? false,
      hasTodoWrite,
      todos,
      ended: true,
      endSeq: seq,
      location,
    }
    const turns = new Map(state.turns)
    turns.set(turn, nextEntry)
    const byTurn = hasTodoWrite
      ? { ...state.byTurn, [turn]: { turn, todos, ended: true } }
      : state.byTurn
    const latestEndSeq = state.latestEndSeq === undefined ? seq : Math.max(state.latestEndSeq, seq)
    return {
      ...state,
      turns,
      byTurn,
      activeTurn: state.activeTurn === turn ? undefined : state.activeTurn,
      pendingLeadingTodos: bindLeading ? undefined : state.pendingLeadingTodos,
      lastTurnLocation,
      latestEndSeq,
      latestSeq,
    }
  }

  // 其余带轮次号的事件：若窗口首条是无轮次信息的 todo/write，在这里归属到首个无 turn/start 的截断轮次。
  if (state.pendingLeadingTodos !== undefined && !(prev?.hasStart) && !(prev?.hasTodoWrite)) {
    const ended = prev?.ended ?? false
    const todos = state.pendingLeadingTodos
    const nextEntry = {
      turn,
      hasStart: false,
      hasTodoWrite: true,
      todos,
      ended,
      endSeq: prev?.endSeq,
      location,
    }
    const turns = new Map(state.turns)
    turns.set(turn, nextEntry)
    const byTurn = { ...state.byTurn, [turn]: { turn, todos, ended } }
    return {
      ...state,
      turns,
      byTurn,
      activeTurn: ended ? state.activeTurn : turn,
      pendingLeadingTodos: undefined,
      lastTurnLocation,
      latestSeq,
    }
  }

  if (prev === undefined) {
    const nextEntry = {
      turn,
      hasStart: false,
      hasTodoWrite: false,
      todos: null,
      ended: false,
      endSeq: undefined,
      location,
    }
    const turns = new Map(state.turns)
    turns.set(turn, nextEntry)
    return {
      ...state,
      turns,
      activeTurn: turn,
      lastTurnLocation,
      latestSeq,
    }
  }

  const nextActive = prev.ended ? state.activeTurn : turn
  if (location === prev.location && nextActive === state.activeTurn && lastTurnLocation === state.lastTurnLocation) {
    return latestSeq === state.latestSeq ? state : { ...state, latestSeq }
  }
  const turns = new Map(state.turns)
  turns.set(turn, { ...prev, location })
  return {
    ...state,
    turns,
    activeTurn: nextActive,
    lastTurnLocation,
    latestSeq,
  }
}

/** 比较两个运行中 live 载荷是否等价，用于避免无关事件触发视图节点重创。 */
function sameTodoLive(left, right) {
  if (left === right) return true
  if (!left || !right) return false
  return left.turn === right.turn
    && left.todos === right.todos
    && left.allowProjectionFallback === right.allowProjectionFallback
}

/**
 * 登记到 `ctx.uiConversation.events.register` 的事件定义：
 * 会话级单实例（`id: 'session'`），由 `todo/write` 驱动，维护运行中活节点和 `byTurn` 历史快照。
 */
export const todoListDefinition = {
  kind: TODO_NODE_KIND,
  target: 'chat',
  match: {
    'todo/write': matchTodoEvent,
    'turn/start': matchTodoEvent,
    'turn/end': matchTodoEvent,
    'step/start': matchTodoEvent,
    'tool/call': matchTodoEvent,
    'tool/result': matchTodoEvent,
    'tool/ptc-dispatch': matchTodoEvent,
    'assistant/message': matchTodoEvent,
    'user/message': matchTodoEvent,
    'user/steering': matchTodoEvent,
  },
  start: (_context, match) => todoFoldMatch(todoInitialState(), match),
  update: (context, match) => todoFoldMatch(context.state, match),
  publication: (match) => (
    match.event.type === 'todo/write' || match.event.type === 'turn/end' || match.event.type === 'turn/start'
      ? 'immediate'
      : 'none'
  ),
  buildViewNode: (context) => {
    const current = context.current?.get?.('chat') ?? null
    const state = context.state
    if (state === undefined) return current

    const active = state.activeTurn !== undefined ? state.turns.get(state.activeTurn) : undefined
    let live = null
    let liveLocation
    if (active !== undefined && !active.ended && active.location !== undefined) {
      if (active.hasTodoWrite) {
        if (active.todos !== null && active.todos.length > 0) {
          live = { turn: active.turn, todos: active.todos, allowProjectionFallback: false }
          liveLocation = active.location
        }
      } else if (!active.hasStart) {
        live = { turn: active.turn, todos: null, allowProjectionFallback: true }
        liveLocation = active.location
      }
    }

    const hasByTurn = Object.keys(state.byTurn).length > 0
    if (live === null) {
      if (!hasByTurn && current === null) return null
      const hiddenAnchor = state.latestEndSeq !== undefined
        ? state.latestEndSeq + TODO_ENDED_SEQ_OFFSET
        : (current?.anchorSeq ?? state.latestSeq + TODO_ENDED_SEQ_OFFSET)
      const hiddenLocation = state.lastTurnLocation ?? current?.location ?? { kind: 'session' }
      const hiddenGroupTree = hiddenLocation.kind === 'session' ? undefined : 'turn'
      if (current !== null
        && current.visibility === 'hidden'
        && current.anchorSeq === hiddenAnchor
        && current.location === hiddenLocation
        && current.groupTree === hiddenGroupTree
        && current.data?.live === null
        && current.data?.byTurn === state.byTurn) {
        return current
      }
      return {
        key: context.key,
        kind: TODO_NODE_KIND,
        id: context.id,
        target: 'chat',
        anchorSeq: hiddenAnchor,
        location: hiddenLocation,
        ...(hiddenGroupTree === undefined ? {} : { groupTree: hiddenGroupTree }),
        visibility: 'hidden',
        data: {
          live: null,
          byTurn: state.byTurn,
        },
      }
    }

    const anchorSeq = TODO_LIVE_ANCHOR_BASE + live.turn
    if (current !== null
      && current.visibility === 'visible'
      && current.anchorSeq === anchorSeq
      && current.location === liveLocation
      && current.groupTree === 'turn'
      && sameTodoLive(current.data?.live, live)
      && current.data?.byTurn === state.byTurn) {
      return current
    }
    return {
      key: context.key,
      kind: TODO_NODE_KIND,
      id: context.id,
      target: 'chat',
      anchorSeq,
      location: liveLocation,
      groupTree: 'turn',
      visibility: 'visible',
      data: {
        live,
        byTurn: state.byTurn,
      },
    }
  },
}

/**
 * 计算轮次结束一行摘要文案和完成标记（图 12、图 13）。纯函数。
 * @param {ReadonlyArray<{content: string, status: string}>} todos 任务列表。
 * @param {(key: string, params?: Record<string, unknown>) => string} t 文案函数。
 * @returns {{allDone: boolean, label: string}} 是否全完成和摘要文案。
 */
export function todoTailSummary(todos, t) {
  const total = todos.length
  const done = todos.filter(item => item.status === 'completed').length
  if (total > 0 && done === total) {
    return { allDone: true, label: t('todoList.tailDone', { done, total }) }
  }
  const stopped = todos.find(item => item.status === 'in_progress')
    ?? todos.find(item => item.status === 'pending')
  const label = stopped === undefined
    ? t('todoList.tailDone', { done, total })
    : t('todoList.tailStopped', { done, total, current: stopped.content })
  return { allDone: false, label }
}

/** 三态圆形图标：done 实心灰圆加勾、now 转圈、todo 空心圆；条目里暴露状态无障碍名，摘要行里作为装饰隐藏。 */
function TodoGlyph({ state, label }) {
  const a11y = label ? { role: 'img', 'aria-label': label, title: label } : { 'aria-hidden': true }
  return h('span', {
    className: 'dwb-tl-glyph',
    'data-state': state,
    ...a11y,
  }, state === 'done' ? h(ui.IconCheckOutlineRegular, { size: 11, 'aria-hidden': true }) : null)
}

/** 任务项列表（运行中与结束展开共用）；超过 8 项在容器内滚动，`scrollCurrent` 为真时把进行中项滚入视野。 */
function TodoItemsList({ todos, t, scrollCurrent }) {
  const listRef = useRef(null)
  const activeIndex = todos.findIndex(item => item.status === 'in_progress')
  useEffect(() => {
    if (!scrollCurrent || activeIndex < 0) return
    const list = listRef.current
    if (!list) return
    const current = list.querySelector?.('[data-current]')
    if (!current) return
    const offset = current.offsetParent === list ? current.offsetTop : current.offsetTop - list.offsetTop
    list.scrollTop = Math.max(0, offset - 26)
  }, [scrollCurrent, activeIndex, todos])
  return h('ul', { className: 'dwb-tl-list', ref: listRef },
    todos.map(item => h('li', {
      key: item.content,
      className: 'dwb-tl-item',
      'data-status': item.status,
      'data-current': item.status === 'in_progress' ? '' : undefined,
      title: item.content,
    },
    h(TodoGlyph, {
      state: todoItemGlyphState(item.status),
      label: todoItemStatusLabel(item.status, t),
    }),
    h('span', { className: 'dwb-tl-text' }, item.content))))
}

/** 运行中对话末尾的活任务清单卡片（图 11）：只列任务，不加标题和计数；截断窗口无 todo/write 时读原生 todos 投影基线。 */
function TodoLiveNodeView({ app, node, useProjection }) {
  const live = node?.data?.live
  const projected = typeof useProjection === 'function' ? useProjection('todos') : undefined
  const todos = live
    ? (live.todos ?? (live.allowProjectionFallback ? normalizeTodoList(projected) : undefined))
    : undefined
  if (!Array.isArray(todos) || todos.length === 0) return null
  return h('section', {
    className: 'dwb-tl-card',
    'data-testid': 'dwb-todo-live',
    'data-turn': String(live.turn),
    'aria-label': app.t('todoList.title'),
  }, h(TodoItemsList, { todos, t: app.t, scrollCurrent: true }))
}

/** 从 ChatSnapshot 读取本模块的会话级节点：优先按 DSH key O(1) 查找，兜底按 kind 扫描以防上游改 key 格式。 */
function findTodoSessionNode(snapshot) {
  const nodes = snapshot?.nodes
  if (!nodes) return undefined
  const direct = nodes.get?.(TODO_SESSION_KEY)
  if (direct !== undefined) return direct
  const all = nodes.values?.()
  return Array.isArray(all) ? all.find(item => item?.kind === TODO_NODE_KIND) : undefined
}

/** Only a Workbench-owned list in this Session may cover the shared todo dock. */
function todoDockHasWorkbenchList(node, projected) {
  const live = node?.data?.live
  if (Array.isArray(live?.todos) && live.todos.length > 0) return true
  // 清单结束以后只在官方投影里还留着它时接着盖住，免得同一份清单显示两遍；投影清空就让出位置。
  if ((normalizeTodoList(projected)?.length ?? 0) === 0) return false
  if (live?.allowProjectionFallback === true) return true
  return Object.values(node?.data?.byTurn ?? {}).some(record => Array.isArray(record?.todos) && record.todos.length > 0)
}

/** Keep the winning todo provider for every Session unless a Workbench list exists there. */
function TodoDockWithOriginal({ Original, ...props }) {
  const node = typeof props.useChat === 'function' ? props.useChat(findTodoSessionNode) : undefined
  const projected = typeof props.useProjection === 'function' ? props.useProjection('todos') : undefined
  if (todoDockHasWorkbenchList(node, projected)) return null
  return h(Original, props)
}

/** Shadow the current public `todo` entry and give the next provider back on slot changes or unload. */
function shadowTodoDock(ctx) {
  const name = 'conversation.input.dock'
  let original
  let disposeShadow
  const reconcile = () => {
    const next = ctx.slots.entries(name).find(entry =>
      entry.options.id === 'todo' && entry.module !== '@miint-sunny/dsh-workbench')
    if (next === original) return
    const releasePrevious = disposeShadow
    disposeShadow = undefined
    original = next
    releasePrevious?.()
    if (original === undefined) return
    const provider = original
    disposeShadow = ctx.slots.register({
      ...original.options,
      name,
      priority: -1,
      ...(original.locale === undefined ? {} : { locale: original.locale }),
      ...(original.inject === undefined ? {} : { inject: original.inject }),
      ...(original.store === undefined ? {} : { store: original.store }),
    }, props => h(TodoDockWithOriginal, { ...props, Original: provider.component }))
  }
  return ctx.slots.inject(name, () => {
    const unsubscribe = ctx.slots.subscribe(name, reconcile)
    reconcile()
    return () => {
      unsubscribe()
      const release = disposeShadow
      disposeShadow = undefined
      original = undefined
      release?.()
    }
  })
}

/** 轮次结束收成一行（图 12、图 13），紧跟在回答下面，点开展开完整清单。 */
function TodoTurnTail({ app, turn, useChat, useProjection }) {
  const turnNumber = typeof turn?.turn === 'number' ? turn.turn : undefined
  const record = typeof useChat === 'function'
    ? useChat(snapshot => (turnNumber === undefined ? undefined : findTodoSessionNode(snapshot)?.data?.byTurn?.[turnNumber]))
    : undefined
  const isLatestTurn = typeof useChat === 'function'
    ? useChat(snapshot => (turnNumber !== undefined && snapshot?.timeline?.turnOrder?.at?.(-1) === turnNumber))
    : false
  const projected = typeof useProjection === 'function' ? useProjection('todos') : undefined
  const [expanded, setExpanded] = useState(false)

  let todos
  if (record !== undefined) {
    todos = record.ended ? record.todos : undefined
  } else if (turnNumber !== undefined && turn?.end !== undefined && turn?.start === undefined && isLatestTurn) {
    todos = normalizeTodoList(projected)
  }
  if (!Array.isArray(todos) || todos.length === 0) return null

  const summary = todoTailSummary(todos, app.t)
  return h('section', {
    className: 'dwb-tl-card',
    'data-testid': 'dwb-todo-tail',
    'data-turn': String(turnNumber),
    'data-ended': '',
    'aria-label': app.t('todoList.title'),
  },
  h('button', {
    type: 'button',
    className: 'dwb-tl-line',
    'aria-expanded': expanded,
    onClick: () => setExpanded(v => !v),
  },
  h(TodoGlyph, { state: summary.allDone ? 'done' : 'todo' }),
  h('span', { className: 'dwb-tl-line-text' }, summary.label),
  h('span', { className: 'dwb-tl-chev', 'aria-hidden': true },
    h(expanded ? ui.IconChevronDownOutlineRegular : ui.IconChevronRightOutlineRegular, { size: 14 }))),
  expanded ? h(TodoItemsList, { todos, t: app.t, scrollCurrent: false }) : null)
}

/**
 * 挂载对话末尾任务清单模块；任一步同步抛错时逆序回滚已获取的资源，返回撤销函数。
 * 独立于收尾框，只登记本模块的样式、事件定义、chat.node、turnTail 和条件性盖住官方 todo dock 的公开影子。
 * @param {object} app 客户端入口上下文（`{ ctx, t }`）。
 * @returns {() => void} 撤销函数。
 */
export function applyTodoList(app) {
  const { ctx } = app
  const disposers = []
  const rollback = () => {
    while (disposers.length > 0) {
      try { disposers.pop()?.() } catch { /* 回滚清理失败不掩盖原始挂载错误 */ }
    }
  }
  try {
    disposers.push(mountModuleStyle('dsh-workbench-todo-list', TODO_LIST_CSS))
    disposers.push(ctx.uiConversation.events.register(todoListDefinition))
    disposers.push(ctx.slots.inject('conversation.chat.node', () => ctx.slots.register(
      { name: 'conversation.chat.node', key: TODO_NODE_KIND, locale: '@miint-sunny/dsh-workbench' },
      (props) => h(TodoLiveNodeView, { ...props, app }))))
    disposers.push(ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register(
      { name: 'conversation.chat.turnTail', id: TODO_TAIL_SLOT_ID, order: -10 },
      (props) => h(TodoTurnTail, { ...props, app }))))
    disposers.push(shadowTodoDock(ctx))
  } catch (error) {
    rollback()
    throw error
  }
  return () => {
    while (disposers.length > 0) disposers.pop()?.()
  }
}
