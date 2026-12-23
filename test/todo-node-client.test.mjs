/**
 * feat#334 正式实现：对话末尾任务清单模块（src/client/todo-list.js）的测试。
 * 覆盖：
 * 1. 模块独立性与清理：独立模块 todo-list.js、独立样式前缀 .dwb-tl- 且不与其他文件重名、
 *    只用 DSH CSS 变量无硬编码色值、外框照 DSH 的文件卡（DESIGN.md）、8 项无滚/超 8 项内部滚动（216px）、
 *    旧 dock.js 与 style.js 里的 .dwb-todo 已清理、locale/tasks 与 FEATURE_META 同步。
 * 2. DSH 对话节点契约与 todo/write 驱动（Codex 审查 #1）：
 *    正常调用、PTC run_code（tool/ptc-dispatch）、分叉切在 todo/write 与错误 tool/result 之间、
 *    截断窗口（首条即 todo/write 及不含 todo/write 走 useProjection('todos') 基线）、向前补页 prepend、
 *    多轮隔离、清空 todos: []、无 todo_write 什么都不画。
 * 3. 中途挂载失败全量逆序回滚（Codex 审查 #2）：applyTodoList 与 tasks 组合挂载（mountSequence）。
 * 4. 可见排序测试（Codex 审查 #3）：不依赖生产常量自比，直接断言后到工具/正文/插话都在清单之前。
 * 5. 组件真实渲染（test/react-harness.mjs）：图 11/12/13、8 项与 9 项滚入进行中项、英文词典、QueueDock 不受影响。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import {
  TODO_NODE_KIND,
  TODO_SESSION_KEY,
  TODO_ENDED_SEQ_OFFSET,
  TODO_LIST_INJECT,
  TODO_LIST_ZH,
  TODO_LIST_EN,
  TODO_LIST_CSS,
  normalizeTodoList,
  matchTodoEvent,
  todoListDefinition,
  todoTailSummary,
  todoItemGlyphState,
  applyTodoList,
} from '../src/client/todo-list.js'
import { mountSequence, reconcileFeatures } from '../src/client/features.js'
import { loadClient, textOf } from './react-harness.mjs'

const CLIENT_BUNDLE = new URL('../lib/client.js', import.meta.url)
const SESSION_NODE_KEY = TODO_SESSION_KEY

const turnStart = (turn, seq = 1) => ({ type: 'turn/start', seq, data: { turn } })
const stepStart = (turn, step, seq) => ({ type: 'step/start', seq, data: { turn, step } })
const turnEnd = (turn, seq = 20, kind = 'completed') => ({ type: 'turn/end', seq, data: { turn, reason: { kind } } })
const todoWrite = (seq, todos) => ({ type: 'todo/write', seq, data: { todos } })
const toolCall = (turn, seq, callId, name, args = '{}', step = 1) => ({
  type: 'tool/call',
  seq,
  data: { turn, step, callId, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) },
})
const ptcDispatch = (turn, seq, parentCallId, callId, name, step = 1) => ({
  type: 'tool/ptc-dispatch',
  seq,
  data: { turn, step, parentCallId, callId, name },
})
const toolResult = (turn, seq, callId, { isError = false, surfaceOp = 'append', step = 1 } = {}) => ({
  type: 'tool/result',
  seq,
  surfaceOp,
  data: { turn, step, message: { source: { callId }, isError, content: [{ type: 'text', text: isError ? 'err' : 'ok' }] } },
})
const assistantMessage = (turn, seq, text = '回答正文', step = 1) => ({
  type: 'assistant/message',
  seq,
  data: { turn, step, message: { role: 'assistant', content: [{ type: 'text', text }] } },
})

/**
 * 轻量模拟 DSH ConversationLocationIndex + ConversationNodeAssembler，
 * 与 dsh-client-ui-conversation/src/client/conversation/location-index.ts & assembler.ts 同构：
 * 支持 replaceWindow、append、prepend（刷新位置并重放）。
 */
function createMiniAssembler(def = todoListDefinition) {
  let entries = []
  let matches = []
  let start
  let state
  const current = new Map()

  const buildLocations = (list) => {
    const turns = new Map()
    let curTurn
    let curStep
    const coords = new Map()
    const ensureTurn = (t) => {
      let info = turns.get(t)
      if (!info) {
        info = { turn: t, start: undefined, end: undefined, status: 'unknown', steps: [], data: { get: () => undefined, source: () => ({ subscribe: () => () => {}, getSnapshot: () => undefined }) } }
        turns.set(t, info)
      }
      return info
    }
    for (const ev of list) {
      const explicitTurn = typeof ev.data?.turn === 'number' ? ev.data.turn : undefined
      const explicitStep = typeof ev.data?.step === 'number' ? ev.data.step : undefined
      if (ev.type === 'turn/start') { curTurn = explicitTurn; curStep = undefined }
      if (ev.type === 'step/start') { curTurn = explicitTurn; curStep = explicitStep }
      if (explicitTurn !== undefined) {
        if (curTurn !== explicitTurn) curStep = undefined
        curTurn = explicitTurn
        if (explicitStep !== undefined) curStep = explicitStep
      }
      const turn = explicitTurn ?? curTurn
      const step = ev.type === 'turn/start' || ev.type === 'turn/end' ? undefined : (explicitStep ?? (turn === curTurn ? curStep : undefined))
      if (turn !== undefined) {
        const info = ensureTurn(turn)
        if (ev.type === 'turn/start') info.start = ev
        if (ev.type === 'turn/end') info.end = ev
        info.status = info.end ? 'closed' : info.start ? 'open' : 'unknown'
      }
      coords.set(ev.seq, { turn, step })
      if (ev.type === 'turn/end' && curTurn === explicitTurn) { curTurn = undefined; curStep = undefined }
    }
    return (ev) => {
      const c = coords.get(ev.seq)
      if (!c || c.turn === undefined) return { kind: 'session' }
      const turnLoc = turns.get(c.turn)
      if (c.step !== undefined) return { kind: 'step', turn: turnLoc, step: { turn: c.turn, step: c.step, status: 'open' } }
      return { kind: 'turn', turn: turnLoc }
    }
  }

  const matchOf = (ev) => {
    const fn = typeof def.match === 'function' ? def.match : def.match?.[ev.type]
    return fn ? fn(ev) : null
  }

  const replayAll = () => {
    const sorted = [...entries].sort((a, b) => a.seq - b.seq)
    const locOf = buildLocations(sorted)
    matches = []
    start = undefined
    state = undefined
    const keyOf = (id) => `${def.kind.length}:${def.kind}${id}`
    for (const ev of sorted) {
      const m = matchOf(ev)
      if (!m) continue
      const full = { ...m, event: ev, location: locOf(ev) }
      matches.push(full)
      if (m.role === 'start' && start === undefined) {
        start = full
        if (matches[0] !== start) throw new Error('received an update before its start Match')
        state = def.start({ key: keyOf(m.id), kind: def.kind, id: m.id, matches, start, state, current }, full)
      } else if (state !== undefined) {
        state = def.update({ key: keyOf(m.id), kind: def.kind, id: m.id, matches, start, state, current }, full)
      }
    }
    const id = matches[0]?.id ?? 'session'
    const ctx = { key: keyOf(id), kind: def.kind, id, matches, start, state, current }
    const node = matches.length > 0 ? def.buildViewNode(ctx) : null
    if (node === null && (current.get('chat') ?? null) !== null) {
      throw new Error(`withdrew materialized target "chat" for ${ctx.key}`)
    }
    current.set('chat', node)
    return { ctx, state, node }
  }

  return {
    replaceWindow(list) {
      current.clear()
      entries = [...list]
      return replayAll()
    },
    append(ev) {
      entries.push(ev)
      return replayAll()
    },
    prepend(older) {
      entries = [...older, ...entries]
      return replayAll()
    },
  }
}

// ---------- 模块独立性、旧代码清理与样式约束（图 11–13、DESIGN.md 12-10、Codex #4） ----------

test('模块独立与清理：旧 src/client/dock.js 已删，style.js 不再留 .dwb-todo 规则，locale/tasks 同步为对话末尾，服务声明仅依赖 uiConversation', () => {
  assert.equal(existsSync(new URL('../src/client/dock.js', import.meta.url)), false, '旧 dock.js 应删除')
  const styleSource = readFileSync(new URL('../src/client/style.js', import.meta.url), 'utf8')
  assert.doesNotMatch(styleSource, /\.dwb-todo\b/, 'style.js 里不能留旧的任务窗格样式')
  assert.deepEqual(TODO_LIST_INJECT, ['uiConversation'])

  // 独立类名前缀 .dwb-tl- 不被任何其他客户端模块占用（方便后续按 chore#344 拆成单包）
  const clientDir = new URL('../src/client/', import.meta.url)
  for (const file of readdirSync(clientDir).filter(f => f.endsWith('.js') && f !== 'todo-list.js')) {
    const src = readFileSync(new URL(file, clientDir), 'utf8')
    assert.doesNotMatch(src, /\.dwb-tl-/, `${file} 不应占用 .dwb-tl- 前缀`)
  }

  const zhMeta = JSON.parse(readFileSync(new URL('../locale/tasks/zh.json', import.meta.url), 'utf8')).meta
  const enMeta = JSON.parse(readFileSync(new URL('../locale/tasks/en.json', import.meta.url), 'utf8')).meta
  assert.doesNotMatch(zhMeta.description, /输入框上方/)
  assert.match(zhMeta.description, /对话末尾/)
  assert.doesNotMatch(enMeta.description, /above the composer/i)
  assert.match(enMeta.description, /end of the conversation/i)
})

test('样式约束与 8 项分界（Codex #4）：独立前缀 .dwb-tl-、只用 DSH 变量、外框照 DSH 的文件卡、容器恰好容纳 8 项（216px）超 8 项滚动', () => {
  assert.match(TODO_LIST_CSS, /\.dwb-tl-card\b/)
  assert.match(TODO_LIST_CSS, /\.dwb-tl-list\b/)
  assert.match(TODO_LIST_CSS, /\.dwb-tl-item\b/)
  assert.match(TODO_LIST_CSS, /\.dwb-tl-glyph\b/)
  assert.match(TODO_LIST_CSS, /\.dwb-tl-line\b/)
  assert.doesNotMatch(TODO_LIST_CSS, /\.dwb-todo\b/, '不能沿用旧的 .dwb-todo 前缀')
  const classes = [...TODO_LIST_CSS.matchAll(/\.([a-zA-Z][\w-]*)/g)].map(m => m[1])
  assert.ok(classes.length > 0)
  for (const cls of classes) assert.match(cls, /^dwb-tl-/, `类名 .${cls} 应使用 .dwb-tl- 前缀`)
  assert.doesNotMatch(TODO_LIST_CSS, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, '不能有写死色值')

  const cardRule = TODO_LIST_CSS.match(/\.dwb-tl-card\{([^}]*)\}/)?.[1] ?? ''
  assert.ok(cardRule.length > 0, '必须声明 .dwb-tl-card')
  assert.match(cardRule, /background:var\(--dsw-alias-card-fill\)/)
  assert.match(cardRule, /border:\.5px solid var\(--dsw-alias-border-l1\)/)
  // 官方主题给所有圆角套方圆曲线，圆形要自己写明。
  assert.match(TODO_LIST_CSS, /\.dwb-tl-glyph\{[^}]*border-radius:50%;corner-shape:round/)
  // chore#336：任务清单卡片按种类表取 lg 16（feat#335 时是 xl 20）
  assert.match(cardRule, /var\(--dsw-radius-lg\)/)

  // 8 项 × 20px 行高 + 7 × 8px 间距 = 216px：恰好 8 项不滚动，第 9 项起（244px）内部滚动
  assert.match(TODO_LIST_CSS, /\.dwb-tl-list\{[^}]*gap:8px[^}]*max-height:216px[^}]*overflow-y:auto/)
  assert.match(TODO_LIST_CSS, /\[data-chat-flow-kind=dsh-workbench-todo\]:empty\{display:none\}/)
  assert.match(TODO_LIST_CSS, /\.dwb-tl-item\{[^}]*line-height:20px/)
  assert.match(TODO_LIST_CSS, /\.dwb-tl-glyph\[data-state=done\][^}]*background:var\(--dsw-alias-label-caption\)/)
  assert.match(TODO_LIST_CSS, /\.dwb-tl-glyph\[data-state=done\][^}]*color:var\(--dsw-alias-bg-base\)/)
  assert.match(TODO_LIST_CSS, /\.dwb-tl-glyph\[data-state=now\][^}]*border-top-color:var\(--dsw-alias-label-primary\)/)
  assert.match(TODO_LIST_CSS, /\.dwb-tl-card\[data-ended\]\s+\.dwb-tl-glyph\[data-state=now\][^}]*animation:none/)
  assert.match(TODO_LIST_CSS, /\.dwb-tl-glyph\[data-state=todo\][^}]*border:1\.5px solid var\(--dsw-alias-label-dimmed\)/)
  assert.match(TODO_LIST_CSS, /prefers-reduced-motion:\s*reduce/)
})

test('中英文字典：键一一对应，文案遵循 DSH 任务词典用语', () => {
  assert.deepEqual(Object.keys(TODO_LIST_EN).sort(), Object.keys(TODO_LIST_ZH).sort())
  assert.equal(TODO_LIST_ZH['todoList.title'], '任务')
  assert.equal(TODO_LIST_EN['todoList.title'], 'To-dos')
  assert.equal(TODO_LIST_ZH['todoList.status.completed'], '已完成')
  assert.equal(TODO_LIST_ZH['todoList.status.inProgress'], '进行中')
  assert.equal(TODO_LIST_ZH['todoList.status.pending'], '待处理')
  assert.equal(TODO_LIST_EN['todoList.status.completed'], 'Completed')
  assert.equal(TODO_LIST_EN['todoList.status.inProgress'], 'In progress')
  assert.equal(TODO_LIST_EN['todoList.status.pending'], 'Pending')
})

// ---------- DSH 对话节点契约 & todo/write 驱动（Codex #1） ----------

test('todoListDefinition 遵循 DSH ConversationNodeDefinition 契约：以 todo/write 为准、不订阅 assistant/live-chunk', () => {
  assert.equal(todoListDefinition.kind, TODO_NODE_KIND)
  assert.equal(todoListDefinition.target, 'chat')
  assert.equal(typeof todoListDefinition.match, 'object')
  assert.equal(typeof todoListDefinition.match['todo/write'], 'function', '必须直接订阅 todo/write 事件')
  assert.equal(todoListDefinition.match['assistant/live-chunk'], undefined, '不能订阅高频 assistant/live-chunk')
  assert.equal(typeof todoListDefinition.publication, 'function')
  assert.equal(todoListDefinition.publication({ event: todoWrite(4, []) }), 'immediate')
  assert.equal(todoListDefinition.publication({ event: turnEnd(1, 20) }), 'immediate')
  assert.equal(todoListDefinition.publication({ event: assistantMessage(1, 10) }), 'none')
})

test('normalizeTodoList 与 todoItemGlyphState：校验合法列表（含空数组）并映射三态图标', () => {
  assert.deepEqual(normalizeTodoList([
    { content: '  写代码  ', status: 'in_progress' },
    { content: '跑测试', status: 'pending' },
  ]), [
    { content: '写代码', status: 'in_progress' },
    { content: '跑测试', status: 'pending' },
  ])
  assert.deepEqual(normalizeTodoList([]), [])
  assert.equal(normalizeTodoList(null), undefined)
  assert.equal(normalizeTodoList([{ content: '   ', status: 'pending' }]), undefined)
  assert.equal(normalizeTodoList([{ content: '重复', status: 'pending' }, { content: '重复', status: 'completed' }]), undefined)
  assert.equal(normalizeTodoList([{ content: '坏状态', status: 'done' }]), undefined)
  assert.equal(todoItemGlyphState('completed'), 'done')
  assert.equal(todoItemGlyphState('in_progress'), 'now')
  assert.equal(todoItemGlyphState('pending'), 'todo')
})

test('matchTodoEvent：认 todo/write 与轮次事件，拒绝非 append 的 tool/result 和非法轮次号', () => {
  assert.deepEqual(matchTodoEvent(todoWrite(4, [])), { id: 'session', role: 'start' })
  assert.deepEqual(matchTodoEvent(turnStart(2, 10)), { id: 'session', role: 'start' })
  assert.deepEqual(matchTodoEvent(turnEnd(2, 16)), { id: 'session', role: 'start' })
  assert.deepEqual(matchTodoEvent(ptcDispatch(2, 13, 'p1', 'c1', 'todo_write')), { id: 'session', role: 'start' })
  assert.deepEqual(matchTodoEvent(toolResult(2, 14, 'c1')), { id: 'session', role: 'start' })
  assert.equal(matchTodoEvent(toolResult(2, 15, 'c1', { surfaceOp: { op: 'replace', startSeq: 1, endSeq: 2 } })), null)
  assert.equal(matchTodoEvent({ type: 'assistant/live-chunk', seq: 12.5, data: { turn: 2, step: 1 } }), null)
  assert.equal(matchTodoEvent(turnStart(-1, 1)), null)
  assert.equal(matchTodoEvent(turnStart(1.5, 1)), null)
})

test('正常顶层调用：todo/write 落盘即更新活节点，turn/end 切 hidden 并保留 byTurn，空清单隐藏清空', () => {
  const items1 = [{ content: '步骤一', status: 'in_progress' }, { content: '步骤二', status: 'pending' }]
  const items2 = [{ content: '步骤一', status: 'completed' }, { content: '步骤二', status: 'in_progress' }]
  const asm = createMiniAssembler()

  assert.equal(asm.append(turnStart(1, 1)).node, null)
  assert.equal(asm.append(stepStart(1, 1, 2)).node, null)
  assert.equal(asm.append(toolCall(1, 3, 'c1', 'todo_write', { todos: items1 })).node, null)

  // todo/write 落盘即更新，无需等 tool/result
  const live1 = asm.append(todoWrite(4, items1)).node
  assert.equal(live1.key, SESSION_NODE_KEY)
  assert.equal(live1.kind, TODO_NODE_KIND)
  assert.equal(live1.target, 'chat')
  assert.equal(live1.visibility, 'visible')
  assert.equal(live1.groupTree, 'turn')
  assert.equal(live1.location.kind, 'turn')
  assert.equal(live1.location.turn.turn, 1)
  assert.deepEqual(live1.data.live, { turn: 1, todos: items1, allowProjectionFallback: false })
  assert.deepEqual(live1.data.byTurn[1], { turn: 1, todos: items1, ended: false })

  // 后续无关工具结果到来不改变内容
  const afterResult = asm.append(toolResult(1, 5, 'c1')).node
  assert.deepEqual(afterResult.data.live.todos, items1)

  // 二次 todo/write 原地更新
  const live2 = asm.append(todoWrite(10, items2)).node
  assert.equal(live2.key, live1.key)
  assert.equal(live2.anchorSeq, live1.anchorSeq)
  assert.deepEqual(live2.data.live.todos, items2)

  // turn/end 切 hidden（不撤回 key），byTurn[1].ended 置 true
  const ended = asm.append(turnEnd(1, 20)).node
  assert.equal(ended.key, live1.key)
  assert.equal(ended.visibility, 'hidden')
  assert.equal(ended.anchorSeq, 20 + TODO_ENDED_SEQ_OFFSET)
  assert.equal(ended.data.live, null)
  assert.deepEqual(ended.data.byTurn[1], { turn: 1, todos: items2, ended: true })

  // 第二轮写入再清空 todos: []：活节点切 hidden，byTurn[2].todos 为 []（不污染第 1 轮）
  asm.append(turnStart(2, 21))
  assert.equal(asm.append(todoWrite(22, [{ content: '临时项', status: 'in_progress' }])).node.visibility, 'visible')
  const cleared = asm.append(todoWrite(23, [])).node
  assert.equal(cleared.visibility, 'hidden')
  assert.equal(cleared.data.live, null)
  assert.deepEqual(cleared.data.byTurn[2], { turn: 2, todos: [], ended: false })
  assert.deepEqual(cleared.data.byTurn[1], { turn: 1, todos: items2, ended: true })
})

test('Codex #1a（PTC run_code）：无顶层 todo_write 调用，经 tool/ptc-dispatch 落盘 todo/write 后运行中与结束后都保留清单', () => {
  const ptcTodos = [
    { content: 'PTC 第一步', status: 'completed' },
    { content: 'PTC 第二步', status: 'in_progress' },
  ]
  const asm = createMiniAssembler()
  asm.append(turnStart(1, 1))
  asm.append(stepStart(1, 1, 2))
  asm.append(toolCall(1, 3, 'ptc-root', 'run_code', { code: 'await todo_write(...)' }))
  asm.append(ptcDispatch(1, 4, 'ptc-root', 'sub-todo-1', 'todo_write'))
  const live = asm.append(todoWrite(5, ptcTodos)).node
  assert.equal(live.visibility, 'visible')
  assert.deepEqual(live.data.live.todos, ptcTodos)
  assert.deepEqual(live.data.byTurn[1], { turn: 1, todos: ptcTodos, ended: false })

  asm.append(toolResult(1, 6, 'ptc-root'))
  const ended = asm.append(turnEnd(1, 10)).node
  assert.equal(ended.visibility, 'hidden')
  assert.deepEqual(ended.data.byTurn[1], { turn: 1, todos: ptcTodos, ended: true })
})

test('Codex #1b（分叉切在 todo/write 之后、tool/result 之前）：DSH 补了 isError: true 的工具结果，已提交的 todo/write 清单不丢失', () => {
  const forkedTodos = [
    { content: '分叉前已完成', status: 'completed' },
    { content: '分叉前进行中', status: 'in_progress' },
  ]
  const asm = createMiniAssembler()
  // 重放分叉后的子会话历史：包含继承的 todo/write 与 DSH repair 补出的错误 tool/result
  const res = asm.replaceWindow([
    turnStart(1, 1),
    stepStart(1, 1, 2),
    toolCall(1, 3, 'c1', 'todo_write', { todos: forkedTodos }),
    todoWrite(4, forkedTodos),
    toolResult(1, 5, 'c1', { isError: true }),
  ])
  assert.equal(res.node.visibility, 'visible')
  assert.deepEqual(res.node.data.live.todos, forkedTodos)
  assert.deepEqual(res.node.data.byTurn[1], { turn: 1, todos: forkedTodos, ended: false })

  const ended = asm.append(turnEnd(1, 8, 'interrupted')).node
  assert.equal(ended.visibility, 'hidden')
  assert.deepEqual(ended.data.byTurn[1], { turn: 1, todos: forkedTodos, ended: true })
})

test('Codex #1c（截断窗口缺 turn/start 与 tool/call）：首条即 todo/write 时按后续轮次归属，向前补页 prepend 后仍一致', () => {
  const pagedTodos = [{ content: '分页截断恢复项', status: 'in_progress' }]
  const asm = createMiniAssembler()

  // 初始分页窗口恰好切在 todo/write 处（缺 turn/start 和 tool/call），此时 todo/write 的 location 为 session
  const initial = asm.replaceWindow([
    todoWrite(50, pagedTodos),
    toolResult(4, 51, 'c-paged'),
    assistantMessage(4, 52, '继续说明'),
  ])
  assert.equal(initial.node.visibility, 'visible')
  assert.equal(initial.node.location.kind, 'turn')
  assert.equal(initial.node.location.turn.turn, 4)
  assert.deepEqual(initial.node.data.live.todos, pagedTodos)
  assert.deepEqual(initial.node.data.byTurn[4], { turn: 4, todos: pagedTodos, ended: false })

  // 向前补页 prepend 载入 turn/start 和 tool/call：不报错，位置刷新后清单完整保留
  const prepended = asm.prepend([
    turnStart(4, 40),
    stepStart(4, 1, 41),
    toolCall(4, 49, 'c-paged', 'todo_write', { todos: pagedTodos }),
  ])
  assert.equal(prepended.node.visibility, 'visible')
  assert.deepEqual(prepended.node.data.live.todos, pagedTodos)
  assert.deepEqual(prepended.node.data.byTurn[4], { turn: 4, todos: pagedTodos, ended: false })

  // 首条即 todo/write 且紧接着 turn/end（无中间工具结果）：同样归属到该轮并保留结束记录
  const asmEnd = createMiniAssembler()
  const directEnd = asmEnd.replaceWindow([
    todoWrite(80, pagedTodos),
    turnEnd(6, 85),
  ])
  assert.equal(directEnd.node.visibility, 'hidden')
  assert.equal(directEnd.node.data.live, null)
  assert.deepEqual(directEnd.node.data.byTurn[6], { turn: 6, todos: pagedTodos, ended: true })
})

test('从历史整体载入已结束的多轮会话：直接产出 hidden 会话节点并保留全部轮次的 byTurn', () => {
  const t1 = [{ content: '第一轮任务', status: 'completed' }]
  const t2 = [{ content: '第二轮任务', status: 'in_progress' }]
  const asm = createMiniAssembler()
  const loaded = asm.replaceWindow([
    turnStart(1, 1),
    todoWrite(3, t1),
    turnEnd(1, 10),
    turnStart(2, 11),
    todoWrite(13, t2),
    turnEnd(2, 20),
  ])
  assert.equal(loaded.node.key, SESSION_NODE_KEY)
  assert.equal(loaded.node.visibility, 'hidden')
  assert.equal(loaded.node.data.live, null)
  assert.deepEqual(loaded.node.data.byTurn[1], { turn: 1, todos: t1, ended: true })
  assert.deepEqual(loaded.node.data.byTurn[2], { turn: 2, todos: t2, ended: true })
})

test('Codex #1c（窗口切在 todo/write 之后，窗口内完全没有 todo/write）：运行中与末尾各自走 useProjection("todos") 基线，补页后切回事件快照', () => {
  const asm = createMiniAssembler()
  // 运行中截断窗口：只有 turn 4 的后半段，没有 turn/start 也没有 todo/write
  const openTruncated = asm.replaceWindow([
    toolResult(4, 55, 'other-tool'),
    assistantMessage(4, 56, '还在继续'),
  ])
  assert.equal(openTruncated.node.visibility, 'visible')
  assert.deepEqual(openTruncated.node.data.live, { turn: 4, todos: null, allowProjectionFallback: true })

  // 补页后载入真正的 todo/write，自动切回事件快照，不再依赖投影兜底
  const recovered = asm.prepend([
    turnStart(4, 40),
    todoWrite(45, [{ content: '从历史补页恢复', status: 'in_progress' }]),
  ])
  assert.deepEqual(recovered.node.data.live, {
    turn: 4,
    todos: [{ content: '从历史补页恢复', status: 'in_progress' }],
    allowProjectionFallback: false,
  })
})

test('无 todo_write 的完整轮次：不产出任何视图节点（验收 5）', () => {
  const asm = createMiniAssembler()
  const res = asm.replaceWindow([
    turnStart(1, 1),
    toolResult(1, 5, 'other-tool'),
    assistantMessage(1, 8, '普通回复'),
    turnEnd(1, 10),
  ])
  assert.equal(res.node, null)
})

// ---------- 排序测试（Codex #3：不引用生产常量自比，改坏 TODO_LIVE_ANCHOR_BASE=0 必报错） ----------

test('Codex #3 可见序列排序：运行中清单位于后到的工具行、正文、高 seq 回复和插话之后（改坏锚点基准必报错）', () => {
  const items = [{ content: '核对排序', status: 'in_progress' }]
  const asm = createMiniAssembler()
  asm.append(turnStart(1, 1))
  asm.append(toolCall(1, 3, 'c1', 'todo_write', { todos: items }))
  const todoNode = asm.append(todoWrite(4, items)).node
  asm.append(toolResult(1, 5, 'c1'))

  // 模拟 DSH ChatSnapshotBuilder.orderedVisibleChatNodes 按 anchorSeq 排序
  const visibleNodes = [
    { key: 'user:1', kind: 'user', anchorSeq: 1, visibility: 'visible' },
    { key: 'tool-call:c1', kind: 'tool-call', anchorSeq: 3, visibility: 'visible' },
    todoNode,
    { key: 'tool-call:read-after', kind: 'tool-call', anchorSeq: 8, visibility: 'visible' },
    { key: 'assistant-step:1:1', kind: 'assistant-step', anchorSeq: 12, visibility: 'visible' },
    { key: 'assistant-step:1:50', kind: 'assistant-step', anchorSeq: 5000, visibility: 'visible' },
    { key: 'steering:5001', kind: 'steering', anchorSeq: 5001, visibility: 'visible' },
  ]
  const ordered = [...visibleNodes].sort((a, b) => a.anchorSeq - b.anchorSeq || a.key.localeCompare(b.key))
  assert.equal(ordered.at(-1).kind, TODO_NODE_KIND, '运行中任务清单必须排在后到工具、正文和插话之后')
  assert.ok(Number.isSafeInteger(todoNode.anchorSeq) && todoNode.anchorSeq > 5001)

  // 第二轮的活节点同样排在第二轮后到事件之后，且大于第一轮活节点锚点
  asm.append(turnEnd(1, 5010))
  asm.append(turnStart(2, 5020))
  const todoNode2 = asm.append(todoWrite(5022, items)).node
  assert.ok(todoNode2.anchorSeq > todoNode.anchorSeq)
  assert.ok(todoNode2.anchorSeq > 999999)
})

// ---------- 轮次末尾一行摘要 ----------

test('todoTailSummary：全部完成写已完成 N/N，未完成优先停在 in_progress 否则首个 pending', () => {
  const t = (key, p) => (key === 'todoList.tailDone'
    ? `已完成 ${p.done}/${p.total}`
    : `已完成 ${p.done}/${p.total} · 停在 ${p.current}`)
  assert.deepEqual(todoTailSummary([
    { content: '甲', status: 'completed' },
    { content: '乙', status: 'completed' },
  ], t), { allDone: true, label: '已完成 2/2' })
  assert.deepEqual(todoTailSummary([
    { content: '甲', status: 'completed' },
    { content: '乙', status: 'in_progress' },
    { content: '丙', status: 'pending' },
  ], t), { allDone: false, label: '已完成 1/3 · 停在 乙' })
  assert.deepEqual(todoTailSummary([
    { content: '甲', status: 'completed' },
    { content: '丙', status: 'pending' },
  ], t), { allDone: false, label: '已完成 1/2 · 停在 丙' })
})

// ---------- 挂载、撤销与中途失败回滚（Codex #2） ----------

function createFakeMountEnv({ failAtSlot, failAtRegister = false } = {}) {
  const styles = []
  const definitions = []
  const registered = []
  const eventsLog = []
  const slotEntries = new Map([['conversation.input.dock', [{
    module: '@deepseek-ai/dsh-client-ui-conversation',
    options: { name: 'conversation.input.dock', id: 'todo', order: 0 },
    component: () => null,
  }]]])
  const slotListeners = new Map()
  const notifySlot = name => { for (const listener of slotListeners.get(name) ?? []) listener() }
  const prevDoc = globalThis.document
  globalThis.document = {
    createElement: () => {
      const el = {
        dataset: {},
        textContent: '',
        remove() {
          const i = styles.indexOf(el)
          if (i >= 0) styles.splice(i, 1)
          eventsLog.push(`removeStyle:${el.dataset.plugin}`)
        },
      }
      return el
    },
    head: {
      appendChild(el) {
        styles.push(el)
        eventsLog.push(`addStyle:${el.dataset.plugin}`)
      },
    },
  }
  const ctx = {
    uiConversation: {
      events: {
        register(def) {
          if (failAtRegister) throw new Error('register failed')
          if (definitions.some(d => d.kind === def.kind)) {
            throw new Error(`duplicate event definition: ${def.kind}`)
          }
          definitions.push(def)
          eventsLog.push(`regDef:${def.kind}`)
          return () => {
            const i = definitions.indexOf(def)
            if (i >= 0) definitions.splice(i, 1)
            eventsLog.push(`unregDef:${def.kind}`)
          }
        },
      },
    },
    slots: {
      inject(name, mount) {
        if (failAtSlot === name) throw new Error(`slot failed: ${name}`)
        const rec = { name, value: mount() }
        registered.push(rec)
        eventsLog.push(`inject:${name}`)
        return () => {
          rec.value?.()
          const i = registered.indexOf(rec)
          if (i >= 0) registered.splice(i, 1)
          eventsLog.push(`dispose:${name}`)
        }
      },
      register(entry, component) {
        const stored = { module: '@miint-sunny/dsh-workbench', options: entry, component }
        const rows = slotEntries.get(entry.name) ?? []
        rows.push(stored)
        slotEntries.set(entry.name, rows)
        notifySlot(entry.name)
        const dispose = () => {
          const index = rows.indexOf(stored)
          if (index >= 0) rows.splice(index, 1)
          notifySlot(entry.name)
        }
        return Object.assign(dispose, { entry, component })
      },
      entries: name => slotEntries.get(name) ?? [],
      subscribe(name, listener) {
        const listeners = slotListeners.get(name) ?? new Set()
        listeners.add(listener)
        slotListeners.set(name, listeners)
        return () => { listeners.delete(listener) }
      },
    },
  }
  const restore = () => {
    if (prevDoc === undefined) delete globalThis.document
    else globalThis.document = prevDoc
  }
  return { ctx, styles, definitions, registered, eventsLog, restore }
}

test('applyTodoList：挂独立样式、登记事件定义、chat.node、turnTail、只盖 input.dock 的 todo 项，撤销后全清空', () => {
  const env = createFakeMountEnv()
  try {
    const dispose = applyTodoList({ ctx: env.ctx, t: k => k })
    assert.equal(env.styles.length, 1)
    assert.equal(env.styles[0].dataset.plugin, 'dsh-workbench-todo-list')
    assert.equal(env.styles[0].textContent, TODO_LIST_CSS)
    assert.deepEqual(env.definitions, [todoListDefinition])
    const nodeSlot = env.registered.find(r => r.name === 'conversation.chat.node')
    assert.deepEqual(nodeSlot.value.entry, { name: 'conversation.chat.node', key: TODO_NODE_KIND, locale: '@miint-sunny/dsh-workbench' })
    const tailSlot = env.registered.find(r => r.name === 'conversation.chat.turnTail')
    assert.deepEqual(tailSlot.value.entry, { name: 'conversation.chat.turnTail', id: 'dsh-workbench-todo-tail', order: -10 })
    const dockSlots = env.ctx.slots.entries('conversation.input.dock').filter(slot =>
      slot.module === '@miint-sunny/dsh-workbench' && slot.options.id === 'todo')
    assert.equal(dockSlots.length, 1)
    assert.deepEqual(dockSlots[0].options, { name: 'conversation.input.dock', id: 'todo', order: 0, priority: -1 })
    assert.equal(typeof dockSlots[0].component, 'function')
    dispose()
    assert.deepEqual(env.styles, [])
    assert.deepEqual(env.definitions, [])
    assert.deepEqual(env.registered, [])
  } finally {
    env.restore()
  }
})

test('Codex #2 applyTodoList 中途挂载抛错：逆序撤销已登记的样式、事件定义和插槽，再次开启不报重复也不增样式', () => {
  // events.register 失败时必须回滚前面已挂的样式
  {
    const env = createFakeMountEnv({ failAtRegister: true })
    try {
      assert.throws(() => applyTodoList({ ctx: env.ctx, t: k => k }), /register failed/)
      assert.equal(env.styles.length, 0, 'events.register 失败后不能残留样式')
      assert.deepEqual(env.eventsLog, ['addStyle:dsh-workbench-todo-list', 'removeStyle:dsh-workbench-todo-list'])
    } finally {
      env.restore()
    }
  }

  for (const failSlot of ['conversation.chat.node', 'conversation.chat.turnTail', 'conversation.input.dock']) {
    const env = createFakeMountEnv({ failAtSlot: failSlot })
    try {
      assert.throws(() => applyTodoList({ ctx: env.ctx, t: k => k }), new RegExp(`slot failed: ${failSlot}`))
      assert.equal(env.styles.length, 0, `${failSlot} 失败后不能残留样式`)
      assert.equal(env.definitions.length, 0, `${failSlot} 失败后不能残留事件定义`)
      assert.equal(env.registered.length, 0, `${failSlot} 失败后不能残留前面已挂插槽`)
      assert.equal(env.eventsLog.at(-1), 'removeStyle:dsh-workbench-todo-list', '应按逆序最后移除样式')
    } finally {
      env.restore()
    }
  }

  // 模拟先失败一次、再修复并重新开启：只留 1 个样式和 1 个定义，不报重复定义错
  let failOnce = true
  const env = createFakeMountEnv()
  const rawInject = env.ctx.slots.inject
  env.ctx.slots.inject = (name, mount) => {
    if (failOnce && name === 'conversation.chat.node') {
      failOnce = false
      throw new Error('transient slot error')
    }
    return rawInject(name, mount)
  }
  try {
    const mounted = new Map()
    const origErr = console.error
    console.error = () => {}
    try {
      reconcileFeatures(mounted, id => id === 'tasks', { tasks: app => applyTodoList(app) }, { ctx: env.ctx, t: k => k })
      assert.equal(env.styles.length, 0)
      assert.equal(env.definitions.length, 0)
      // 关掉再重新打开
      reconcileFeatures(mounted, () => false, { tasks: app => applyTodoList(app) }, { ctx: env.ctx, t: k => k })
      reconcileFeatures(mounted, id => id === 'tasks', { tasks: app => applyTodoList(app) }, { ctx: env.ctx, t: k => k })
      assert.equal(env.styles.length, 1, '重新开启后应只有 1 份样式')
      assert.equal(env.definitions.length, 1, '重新开启后应只有 1 份事件定义')
      assert.equal(env.registered.length, 3)
    } finally {
      console.error = origErr
    }
  } finally {
    env.restore()
  }
})

test('Codex #2 组合挂载 mountSequence 与 main.js 的 tasks 接线：后一项失败时逆序撤销前一项', () => {
  const mainSource = readFileSync(new URL('../src/client/main.js', import.meta.url), 'utf8')
  assert.match(mainSource, /^\s*tasks:\s*\(app\)\s*=>\s*mountSequence\(app,\s*applyTodoList,\s*applyWrapUp\),$/m, 'main.js 的 tasks 行必须单行经 mountSequence 串联')

  const env = createFakeMountEnv()
  try {
    const failingWrapUp = () => { throw new Error('wrapup slot failed') }
    assert.throws(() => mountSequence({ ctx: env.ctx, t: k => k }, applyTodoList, failingWrapUp), /wrapup slot failed/)
    assert.equal(env.styles.length, 0, '收尾框失败后应回滚任务清单样式')
    assert.equal(env.definitions.length, 0, '收尾框失败后应回滚任务清单事件定义')
    assert.equal(env.registered.length, 0, '收尾框失败后应回滚任务清单全部插槽')
  } finally {
    env.restore()
  }
})

// ---------- 组件真实渲染（react-harness 跑构建后的 lib/client.js） ----------

/** 建最小客户端上下文，激活 todo-list 模块，取出登记的 chat.node、turnTail 和 input.dock 渲染组件。 */
function mountTodoComponents({ lang = 'zh' } = {}) {
  const slots = new Map()
  const slotEntries = new Map([['conversation.input.dock', [{
    module: '@deepseek-ai/dsh-client-ui-conversation',
    options: { name: 'conversation.input.dock', id: 'todo', order: 0 },
    component: props => client.react.React.createElement('div', {
      'data-testid': 'official-todo-dock',
      'data-session-id': props.sessionId,
    }),
  }]]])
  const slotListeners = new Map()
  const notifySlot = name => { for (const listener of slotListeners.get(name) ?? []) listener() }
  const dicts = {}
  const ctx = {
    effect: (fn) => { const d = fn(); return () => { d?.() } },
    on: () => () => {},
    remote: { $on: () => () => {} },
    locale: {
      register: (_ns, map) => { Object.assign(dicts, map); return () => {} },
      bind: () => (key, params = {}) => {
        const template = dicts[lang]?.[key] ?? key
        return template.replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? ''))
      },
    },
    uiConversation: { events: { register: () => () => {} } },
    slots: {
      inject: (name, mount) => {
        const item = mount()
        const list = slots.get(name) ?? []
        list.push(item)
        slots.set(name, list)
        return () => { item?.() }
      },
      register: (entry, component) => {
        const stored = { module: '@miint-sunny/dsh-workbench', options: entry, component }
        const rows = slotEntries.get(entry.name) ?? []
        rows.push(stored)
        slotEntries.set(entry.name, rows)
        notifySlot(entry.name)
        const dispose = () => {
          const index = rows.indexOf(stored)
          if (index >= 0) rows.splice(index, 1)
          notifySlot(entry.name)
        }
        return Object.assign(dispose, { entry, component })
      },
      entries: name => slotEntries.get(name) ?? [],
      subscribe(name, listener) {
        const listeners = slotListeners.get(name) ?? new Set()
        listeners.add(listener)
        slotListeners.set(name, listeners)
        return () => { listeners.delete(listener) }
      },
    },
  }
  const client = loadClient(CLIENT_BUNDLE)
  const applyTodo = client.get('applyTodoList')
  const app = { ctx, t: ctx.locale.bind('@miint-sunny/dsh-workbench') }
  ctx.locale.register('@miint-sunny/dsh-workbench', { zh: TODO_LIST_ZH, en: TODO_LIST_EN })
  applyTodo(app)
  return {
    react: client.react,
    Live: slots.get('conversation.chat.node').find(s => s.entry.key === TODO_NODE_KIND).component,
    Tail: slots.get('conversation.chat.turnTail').find(s => s.entry.id === 'dsh-workbench-todo-tail').component,
    Dock: slotEntries.get('conversation.input.dock').find(s => s.module === '@miint-sunny/dsh-workbench' && s.options.id === 'todo')?.component,
  }
}

test('输入框停靠条仅在当前会话有工作台任务清单时让位', () => {
  const withoutWorkbenchList = mountTodoComponents()
  const sessionId = 'muse-plan'
  withoutWorkbenchList.react.mount(withoutWorkbenchList.react.React.createElement(withoutWorkbenchList.Dock, {
    sessionId,
    useChat: select => select({ nodes: new Map() }),
    useProjection: () => [{ content: '官方任务', status: 'pending' }],
  }))
  const official = withoutWorkbenchList.react.all(node => node.props?.['data-testid'] === 'official-todo-dock')
  assert.equal(official.length, 1)
  assert.equal(official[0].props['data-session-id'], sessionId)

  const withWorkbenchList = mountTodoComponents()
  const todos = [{ content: '工作台任务', status: 'in_progress' }]
  const node = {
    kind: TODO_NODE_KIND,
    data: { live: { turn: 1, todos, allowProjectionFallback: false }, byTurn: {} },
  }
  withWorkbenchList.react.mount(withWorkbenchList.react.React.createElement(withWorkbenchList.Dock, {
    sessionId: 'workbench-tasks',
    useChat: select => select({ nodes: new Map([[TODO_SESSION_KEY, node]]) }),
    useProjection: () => todos,
  }))
  assert.equal(withWorkbenchList.react.all(item => item.props?.['data-testid'] === 'official-todo-dock').length, 0)
})

test('工作台任务清单结束以后，官方任务条不再被盖住', () => {
  const ended = [{ content: '工作台任务', status: 'completed' }]
  const node = { kind: TODO_NODE_KIND, data: { live: undefined, byTurn: { 1: { todos: ended } } } }
  const mountWith = (projected) => {
    const mounted = mountTodoComponents()
    mounted.react.mount(mounted.react.React.createElement(mounted.Dock, {
      sessionId: 'ended-list',
      useChat: select => select({ nodes: new Map([[TODO_SESSION_KEY, node]]) }),
      useProjection: () => projected,
    }))
    return mounted.react.all(item => item.props?.['data-testid'] === 'official-todo-dock').length
  }
  // 官方的任务投影已经清空（新一轮开始，或换成别家借这个位置显示计划）：让出位置。
  assert.equal(mountWith([]), 1)
  assert.equal(mountWith(undefined), 1)
  // 官方投影里还留着刚结束的那份清单：对话里已经有工作台的记录，不再显示第二遍。
  assert.equal(mountWith(ended), 0)
})

test('TodoLiveNodeView（图 11）：只列任务无标题计数、三态圆形图标、超 8 项自动滚入进行中项、支持截断窗口投影基线', () => {
  const { react, Live } = mountTodoComponents()
  const todos = [
    { content: '整理数据底稿', status: 'completed' },
    { content: '写活动方案', status: 'in_progress' },
    { content: '最后检查一遍', status: 'pending' },
  ]
  react.mount(react.React.createElement(Live, {
    node: { data: { live: { turn: 1, todos, allowProjectionFallback: false }, byTurn: { 1: { turn: 1, todos, ended: false } } } },
    useProjection: () => null,
  }))
  const card = react.one(n => n.type === 'section' && n.props['data-testid'] === 'dwb-todo-live')
  assert.equal(card.props.className, 'dwb-tl-card')
  assert.equal(card.props['aria-label'], '任务')
  assert.equal(react.all(n => n.type === 'button').length, 0, '运行中卡片不带标题栏/折叠按钮')
  const items = react.all(n => n.type === 'li' && n.props.className === 'dwb-tl-item')
  assert.equal(items.length, 3)
  assert.deepEqual(items.map(li => textOf(li)), ['整理数据底稿', '写活动方案', '最后检查一遍'])
  const glyphs = react.all(n => n.props?.className === 'dwb-tl-glyph')
  assert.deepEqual(glyphs.map(g => g.props['data-state']), ['done', 'now', 'todo'])
  assert.deepEqual(glyphs.map(g => g.props.role), ['img', 'img', 'img'])
  assert.deepEqual(glyphs.map(g => g.props['aria-label']), ['已完成', '进行中', '待处理'])
  assert.equal(glyphs[0].children.length, 1)
  assert.equal(glyphs[0].children[0].type, 'ui.IconCheckOutlineRegular')
  assert.equal(glyphs[1].children.length, 0)
  assert.equal(glyphs[2].children.length, 0)

  // 9 项清单（超过 8 项分界）：进行中项自动滚入视野
  const listNode = react.one(n => n.type === 'ul' && n.props.className === 'dwb-tl-list')
  listNode.offsetTop = 10
  listNode.scrollTop = 0
  listNode.querySelector = (sel) => (sel === '[data-current]' ? { offsetTop: 234 } : null)
  const nineTodos = Array.from({ length: 9 }, (_, i) => ({
    content: `步骤 ${i + 1}`,
    status: i < 8 ? 'completed' : 'in_progress',
  }))
  react.update(react.React.createElement(Live, {
    node: { data: { live: { turn: 1, todos: nineTodos, allowProjectionFallback: false }, byTurn: {} } },
    useProjection: () => null,
  }))
  assert.equal(listNode.scrollTop, 198, '第 9 项进行中时应自动滚入视野（234 - 10 - 26）')

  // 截断窗口无 todo/write 时走 useProjection('todos') 基线
  const projected = [{ content: '投影兜底任务', status: 'in_progress' }]
  react.update(react.React.createElement(Live, {
    node: { data: { live: { turn: 4, todos: null, allowProjectionFallback: true }, byTurn: {} } },
    useProjection: (key) => (key === 'todos' ? projected : undefined),
  }))
  assert.deepEqual(react.all(n => n.type === 'li').map(textOf), ['投影兜底任务'])

  // 显式清空 todos: [] 时，即使投影还没清也不复活旧清单
  react.update(react.React.createElement(Live, {
    node: { data: { live: null, byTurn: { 4: { turn: 4, todos: [], ended: false } } } },
    useProjection: (key) => (key === 'todos' ? projected : undefined),
  }))
  assert.equal(react.all(n => n.type === 'section').length, 0)
})

test('TodoTurnTail（图 12、图 13）：从会话节点读取多轮摘要、支持截断末轮投影基线不误伤旧轮、点开展开再点收起、支持英文词典', async () => {
  const { react, Tail } = mountTodoComponents({ lang: 'zh' })
  const makeChat = (byTurn, turnOrder) => (selector) => selector({
    nodes: {
      get: (key) => (key === SESSION_NODE_KEY ? { kind: TODO_NODE_KIND, data: { live: null, byTurn } } : undefined),
      values: () => [{ kind: TODO_NODE_KIND, data: { live: null, byTurn } }],
    },
    timeline: { turnOrder },
  })
  const makeTurn = (turn, { hasStart = true } = {}) => ({
    turn,
    start: hasStart ? { type: 'turn/start', seq: 1 } : undefined,
    end: { type: 'turn/end', seq: 20 },
  })

  // 未结束不画末尾收起行
  const runningByTurn = { 1: { turn: 1, todos: [{ content: '第一步', status: 'in_progress' }], ended: false } }
  react.mount(react.React.createElement(Tail, {
    turn: makeTurn(1),
    useChat: makeChat(runningByTurn, [1]),
    useProjection: () => null,
  }))
  assert.equal(react.all(n => n.type === 'section').length, 0)

  // 图 12：全部完成
  const allDoneTodos = [{ content: '第一步', status: 'completed' }, { content: '第二步', status: 'completed' }]
  const partialTodos = [
    { content: '整理数据底稿', status: 'completed' },
    { content: '写第三部分：活动方案', status: 'in_progress' },
    { content: '合成文档', status: 'pending' },
  ]
  const multiByTurn = {
    1: { turn: 1, todos: allDoneTodos, ended: true },
    2: { turn: 2, todos: partialTodos, ended: true },
  }
  react.update(react.React.createElement(Tail, {
    turn: makeTurn(1),
    useChat: makeChat(multiByTurn, [1, 2]),
    useProjection: () => null,
  }))
  const card = react.one(n => n.type === 'section' && n.props['data-testid'] === 'dwb-todo-tail')
  assert.equal(card.props['data-ended'], '')
  const btn = react.one(n => n.type === 'button' && n.props.className === 'dwb-tl-line')
  assert.equal(btn.props['aria-expanded'], false)
  assert.equal(textOf(btn), '已完成 2/2')
  assert.equal(react.one(n => n.props?.className === 'dwb-tl-glyph').props['data-state'], 'done')
  assert.equal(react.all(n => n.type === 'ul').length, 0)

  // 点开展开，再点收起
  react.fire(btn, 'onClick')
  await react.settle()
  assert.equal(react.one(n => n.type === 'button').props['aria-expanded'], true)
  assert.deepEqual(react.all(n => n.type === 'li').map(textOf), ['第一步', '第二步'])
  react.fire(react.one(n => n.type === 'button'), 'onClick')
  await react.settle()
  assert.equal(react.all(n => n.type === 'ul').length, 0)

  // 图 13：第 2 轮未完成停在某一项
  react.update(react.React.createElement(Tail, {
    turn: makeTurn(2),
    useChat: makeChat(multiByTurn, [1, 2]),
    useProjection: () => null,
  }))
  assert.equal(textOf(react.one(n => n.type === 'button')), '已完成 1/3 · 停在 写第三部分：活动方案')
  assert.equal(react.all(n => n.props?.className === 'dwb-tl-glyph')[0].props['data-state'], 'todo')

  // 截断末轮（窗口不含 todo/write 且无 turn/start）走 useProjection('todos') 兜底
  react.update(react.React.createElement(Tail, {
    turn: makeTurn(4, { hasStart: false }),
    useChat: makeChat({}, [3, 4]),
    useProjection: (key) => (key === 'todos' ? allDoneTodos : undefined),
  }))
  assert.equal(textOf(react.one(n => n.type === 'button')), '已完成 2/2')

  // 非末轮（第 3 轮）不借用第 4 轮的投影
  react.update(react.React.createElement(Tail, {
    turn: makeTurn(3, { hasStart: false }),
    useChat: makeChat({}, [3, 4]),
    useProjection: (key) => (key === 'todos' ? allDoneTodos : undefined),
  }))
  assert.equal(react.all(n => n.type === 'section').length, 0)

  // 英文词典核对
  const en = mountTodoComponents({ lang: 'en' })
  en.react.mount(en.react.React.createElement(en.Tail, {
    turn: makeTurn(1),
    useChat: makeChat(multiByTurn, [1, 2]),
    useProjection: () => null,
  }))
  assert.equal(textOf(en.react.one(n => n.type === 'button')), 'Completed 2/2')
  en.react.update(en.react.React.createElement(en.Tail, {
    turn: makeTurn(2),
    useChat: makeChat(multiByTurn, [1, 2]),
    useProjection: () => null,
  }))
  assert.equal(textOf(en.react.one(n => n.type === 'button')), 'Completed 1/3 · Stopped at 写第三部分：活动方案')

  // 若上游改动 key 格式，兜底按 kind 扫描 nodes.values() 依然能读到
  en.react.update(en.react.React.createElement(en.Tail, {
    turn: makeTurn(1),
    useChat: (selector) => selector({
      nodes: {
        get: () => undefined,
        values: () => [{ kind: TODO_NODE_KIND, data: { live: null, byTurn: multiByTurn } }],
      },
      timeline: { turnOrder: [1, 2] },
    }),
    useProjection: () => null,
  }))
  assert.equal(textOf(en.react.one(n => n.type === 'button')), 'Completed 2/2')
})
