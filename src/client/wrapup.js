/**
 * 收尾框（dsh-workbench/tasks 的网页部分）：画在轮次末尾（conversation.chat.turnTail）其他卡片的最后，
 * 离输入框最近。投影 workbenchWrapUp 给出每一轮的总结、问题和「最新一次还没被回答」。
 *
 * 样子和每轮末尾的其他卡片一样：有问题时标题是问题、说明是总结，下面是选项。
 * 提示词只让模型在有事要用户决定时才收尾；没有问题的多半是旧会话的记录，照旧显示总结和当时列的成果：
 * - 成果里文件、文件夹用 DSH 打开工作区路径的方式（ctx.remote.desktopFiles.open），网页是外部链接
 *   （浏览器打开），其余种类（分支、通过、说明）不能点。
 * - 有问题和选项时，既能点选也能自己填。两种回答都引用问题原文、共用发送和重试。
 * - 回答以后保留各项，选中的打勾，其余变灰。直接发消息只留「N 个选项，没有选」。
 *   回答状态按会话记录判断（lib/choice-answer.js），刷新、往上翻旧轮次都一样。点了关闭不在会话记录里，
 *   由这个浏览器自己记（localStorage），记成没选。
 */
import { TODO_LIST_EN, TODO_LIST_INJECT, TODO_LIST_ZH } from './todo-list.js'
import { replyMessageText, wrapUpReplyPrefix } from '../../lib/reply-text.js'
import { ChoiceCard, ChoiceDesc, ChoiceFailure, ChoiceQuestion, mountChoiceStyle, CHOICE_EN, CHOICE_ZH } from './choice.js'
import { choicePhaseOf } from './choice-model.js'
import { sendUserMessage, defineFeature, mountSequence } from './features.js'

const WRAPUP_ZH = {
  'wrap.summary': '本轮总结',
  'wrap.disconnected': '和 DSH 的连接已断开',
  'wrap.openFailed': '打开失败：{reason}',
  'wrap.openFailed.unknown': '未知原因',
  'wrap.toolRow': '本轮总结',
  'wrap.close': '关闭',
  'wrap.other': '输入其他答案',
  'wrap.send': '发送消息',
  'next.shortcut': '执行推荐的下一步（输入框为空时）',
}
const WRAPUP_EN = {
  'wrap.summary': 'Turn summary',
  'wrap.disconnected': 'the connection to DSH is down',
  'wrap.openFailed': 'Open failed: {reason}',
  'wrap.openFailed.unknown': 'unknown reason',
  'wrap.toolRow': 'Turn summary',
  'wrap.close': 'Close',
  'wrap.other': 'Enter another answer',
  'wrap.send': 'Send message',
  'next.shortcut': 'Run the recommended next step (when the composer is empty)',
}

/** 浏览器本地记下各会话关掉了哪几轮的收尾框（只是这台浏览器的偏好，存不了也不影响使用）。 */
const WRAPUP_CLOSED_STORAGE = 'dsh-workbench.wrapup.closed'
/** 最多记多少个会话，多了丢最早记下的。 */
const WRAPUP_CLOSED_LIMIT = 200
/** 每个会话最多记多少轮，多了丢最早的。 */
const WRAPUP_CLOSED_TURNS = 50

/**
 * 按轮次位置找这一轮的收尾条目，并决定这张卡片现在还能不能回答。纯函数。
 * @param {{entries: Array<{turn: number, recap: string, ask?: string, actions?: Array<{label: string, detail?: string}>, results?: Array<object>, answer?: number | {other: string} | null}>, buttonsLive: boolean} | null | undefined} state 投影状态。
 * @param {{turn: number} | undefined} location turnTail 传进来的 TurnLocation；轮次号在 .turn。
 * @param {number[] | undefined} closedTurns 这个会话关掉的收尾框在第几轮。
 * @returns {{entry: object, live: boolean} | undefined} 条目和还能不能回答；这一轮没有收尾时 undefined。
 */
export function wrapUpViewOf(state, location, closedTurns) {
  if (state === null || state === undefined) return undefined
  const number = typeof location?.turn === 'number' ? location.turn : undefined
  if (number === undefined) return undefined
  const entry = state.entries.find(item => item.turn === number)
  if (entry === undefined) return undefined
  const isLatest = state.entries[state.entries.length - 1] === entry
  return { entry, live: isLatest && state.buttonsLive && !(Array.isArray(closedTurns) && closedTurns.includes(number)) }
}

/** 读浏览器本地记下的「关掉的收尾框」；坏的、读不到的都当没有。 */
function readClosedWrapUps(storage) {
  const value = JSON.parse(storage().getItem(WRAPUP_CLOSED_STORAGE) ?? '{}')
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {}
}

/** 存的值里是哪些轮次：旧版每个会话只记一个数字，数组里只留整数，去重、按轮次排好。 */
function turnsOf(value) {
  const list = Number.isInteger(value) ? [value] : Array.isArray(value) ? value.filter(Number.isInteger) : []
  return [...new Set(list)].sort((left, right) => left - right)
}

/**
 * 这个会话关掉了哪几轮的收尾框。
 * @param {string} sessionId 会话。
 * @param {() => Storage} storage 浏览器存储（测试换成假的）。
 * @returns {number[]} 轮次，从早到晚；没关过或读不到时是空数组。
 */
export function closedWrapUpTurns(sessionId, storage = () => globalThis.localStorage) {
  try {
    return turnsOf(readClosedWrapUps(storage)[sessionId])
  } catch {
    return []
  }
}

/**
 * 记下这个会话关掉了第几轮的收尾框；存不了就算了（这个窗口里照样收起，只是刷新后会再出现）。
 * @param {string} sessionId 会话。
 * @param {number} turn 轮次。
 * @param {() => Storage} storage 浏览器存储（测试换成假的）。
 */
export function rememberClosedWrapUp(sessionId, turn, storage = () => globalThis.localStorage) {
  try {
    let all
    try {
      all = readClosedWrapUps(storage)
    } catch {
      all = {}
    }
    const turns = turnsOf(all[sessionId]).filter(item => item !== turn)
    if (turns.length >= WRAPUP_CLOSED_TURNS) turns.splice(0, turns.length - WRAPUP_CLOSED_TURNS + 1)
    turns.push(turn)
    delete all[sessionId]
    all[sessionId] = turns
    const ids = Object.keys(all)
    for (const id of ids.slice(0, Math.max(0, ids.length - WRAPUP_CLOSED_LIMIT))) delete all[id]
    storage().setItem(WRAPUP_CLOSED_STORAGE, JSON.stringify(all))
  } catch {
    // 存不了：调用方照样在这个窗口里收起。
  }
}

/** 成果的图标（都是 DSH 的图标）：文件、文件夹、网页、分支、通过、说明。 */
const RESULT_ICONS = {
  file: 'IconPaperclipOutlineRegular',
  folder: 'IconFolderOpenOutlineRegular',
  web: 'IconGlobeOutlineRegular',
  branch: 'IconBranchOutlineRegular',
  passed: 'IconCheckCircleOutlineRegular',
  note: 'IconInfoOutlineRegular',
}

/**
 * 一项成果。文件、文件夹整行是按钮（点了请 DSH 打开），网页整行是外部链接，其余只是文字。
 * @param {{app: object, result: {kind: string, title: string, detail?: string, location?: string}, onOpen: (result: object) => void}} props
 */
function ResultRow({ app, result, onOpen }) {
  const web = result.kind === 'web' && /^https?:\/\//i.test(result.location ?? '')
  const path = (result.kind === 'file' || result.kind === 'folder') && typeof result.location === 'string' && result.location !== ''
  const body = [
    h('span', { className: 'dwb-wrapup-res-ico' }, h(ui[RESULT_ICONS[result.kind]] ?? ui.IconInfoOutlineRegular, { size: 16 })),
    h('span', { className: 'dwb-wrapup-res-title' }, result.title),
    result.detail === undefined ? null : h('span', { className: 'dwb-wrapup-res-detail' }, result.detail),
    web || path ? h('span', { className: 'dwb-wrapup-res-go' }, h(ui.IconRightUpOutlineRegular, { size: 14 })) : null,
  ]
  if (web) {
    return h('li', null, h('a', { className: 'dwb-wrapup-res', 'data-open': '', href: result.location, target: '_blank', rel: 'noreferrer noopener' }, body))
  }
  if (path) {
    return h('li', null, h('button', { type: 'button', className: 'dwb-wrapup-res', 'data-open': '', onClick: () => { onOpen(result) } }, body))
  }
  return h('li', null, h('div', { className: 'dwb-wrapup-res' }, body))
}

/** 轮次末尾的收尾框。 */
function WrapUpBox(props) {
  const { app, turn, useProjection, sessionId } = props
  const turnNumber = turn.turn
  const [closedTurns, setClosedTurns] = useState(() => closedWrapUpTurns(sessionId))
  const view = wrapUpViewOf(useProjection('workbenchWrapUp'), turn, closedTurns)
  useEffect(() => { setClosedTurns(closedWrapUpTurns(sessionId)) }, [sessionId, turnNumber])
  if (!view) return null
  // 同一轮的后一次工具调用可以替换卡片。旧投影没有 callId，仍要比较文案和选项。
  const key = JSON.stringify([sessionId, turnNumber, view.live, view.entry])
  return [h(WrapUpEntry, { key, app, sessionId, turnNumber, view, setClosedTurns })]
}

/** 选项下的单行回答。草稿跟这次提问一起存在，发送失败时仍能修改。 */
function WrapUpOther({ app, sending, busy, onAnswer }) {
  const [draft, setDraft] = useState('')
  const composing = useRef(false)
  const label = app.t('wrap.other')
  const other = draft.trim()
  const submit = () => {
    if (other && !busy && !composing.current) onAnswer({ other })
  }
  const keyDown = event => {
    if (/^[0-9]$/.test(event.key)) event.stopPropagation()
    if (event.key !== 'Enter') return
    event.stopPropagation()
    if (composing.current || event.nativeEvent?.isComposing || event.isComposing || event.keyCode === 229 || event.nativeEvent?.keyCode === 229) return
    event.preventDefault()
    if (!event.repeat) submit()
  }
  return h('div', { className: 'dwb-wrapup-other' },
    h('input', {
      type: 'text', value: draft, placeholder: label, 'aria-label': label, enterKeyHint: 'send',
      disabled: busy,
      onChange: event => setDraft(event.target.value),
      onCompositionStart: () => { composing.current = true },
      onCompositionEnd: () => { composing.current = false },
      onKeyDown: keyDown,
    }),
    h('button', { type: 'button', disabled: busy || !other, 'aria-label': app.t('wrap.send'), onClick: submit },
      sending ? h('span', { className: 'dwb-ch-spin' }, h(ui.IconLoadingOutlineRegular, { size: 16 }))
        : h(other ? ui.IconSendOutlineRegular : ui.IconEditOutlineRegular, { size: 16 })))
}

/** 每次有效调用拥有自己的发送、确认及重试状态。 */
function WrapUpEntry({ app, sessionId, turnNumber, view, setClosedTurns }) {
  const { entry } = view
  const [sending, setSending] = useState(undefined)
  const [sent, setSent] = useState(undefined)
  const [failure, setFailure] = useState(undefined)
  const [openFailure, setOpenFailure] = useState(undefined)
  const current = useRef(true)
  const pending = useRef(false)
  useEffect(() => {
    current.current = true
    return () => { current.current = false }
  }, [])
  const recorded = entry.answer === undefined ? sent : entry.answer
  // 自填只在回答后占最后一行，不计入待选项数，也不参与快捷键。
  const otherIndex = entry.actions?.length
  const answer = recorded?.other ? otherIndex : recorded
  const phase = choicePhaseOf({ answer, sending, live: view.live && entry.actions !== undefined })
  const choose = async choice => {
    if (!current.current || pending.current || phase !== 'pending') return
    const other = !Number.isInteger(choice)
    const text = other ? choice.other : entry.actions[choice].label
    if (!text.trim()) return
    // 与 DSH 一样使用 getRandomValues，普通 HTTP 页面也可用。
    const requestId = wrapUpReplyPrefix(entry, other) + crypto.getRandomValues(new Uint32Array(4)).join('-')
    pending.current = true
    setSending(other ? otherIndex : choice)
    setFailure(undefined)
    const reason = await sendUserMessage(app, sessionId, replyMessageText(entry.ask, text), 'wrap.disconnected', requestId)
    if (!current.current) return
    pending.current = false
    setSending(undefined)
    if (reason === undefined) {
      current.current = false
      setSent(choice)
    } else setFailure({ reason, choice })
  }
  const open = async (result) => {
    setOpenFailure(undefined)
    try {
      const reply = await app.ctx.remote.desktopFiles.open({ path: result.location })
      // 宿主接口的回答：ok 不是 true 就是没打开，原因取 error.message，没有就取 error.code。
      if (reply !== null && typeof reply === 'object' && reply.ok !== true) {
        const error = typeof reply.error === 'object' && reply.error !== null ? reply.error : {}
        setOpenFailure(typeof error.message === 'string' ? error.message : typeof error.code === 'string' ? error.code : app.t('wrap.openFailed.unknown'))
      }
    } catch (error) {
      setOpenFailure(error instanceof Error ? error.message : String(error))
    }
  }
  const close = () => {
    current.current = false
    rememberClosedWrapUp(sessionId, turnNumber)
    setClosedTurns(current => (current.includes(turnNumber) ? current : [...current, turnNumber]))
  }
  const failed = phase === 'pending' && failure !== undefined
  const lines = entry.results !== undefined || entry.actions !== undefined || failed || openFailure !== undefined
  return h(ChoiceCard, {
    focus: phase === 'pending' || phase === 'sending',
    label: app.t('wrap.summary'),
    className: 'dwb-wrapup',
    testId: 'dwb-wrapup-box',
    // DSH 0.4 用这个标记把轮次末尾的卡片排成同一种间距。
    'data-turn-card': '',
    icon: entry.ask === undefined ? 'IconChecklistOutlineRegular' : 'IconQuestionOutlineRegular',
    title: entry.ask ?? app.t('wrap.summary'),
    desc: h(ChoiceDesc, { app, text: entry.recap }),
    trailing: phase === 'pending'
      ? h(ui.Button, { variant: 'ghost', className: 'dwb-wrapup-close', 'aria-label': app.t('wrap.close'), onClick: close },
        h(ui.IconCloseOutlineRegular, { size: 16 }))
      : null,
  },
  !lines ? null : h('div', { className: 'dwb-ch-body' },
  entry.results === undefined ? null : h('ul', { className: 'dwb-wrapup-results' },
    entry.results.map((result, at) => h(ResultRow, { key: `${at}`, app, result, onOpen: open }))),
  entry.actions === undefined ? null : h(ChoiceQuestion, {
    app,
    sessionId,
    stepKey: `wrap:${turnNumber}`,
    stepKind: 'wrapup',
    stepOrder: 0,
    label: entry.ask,
    options: recorded?.other ? [...entry.actions, { label: recorded.other }] : entry.actions,
    answer,
    keepOptions: true,
    sending,
    live: view.live,
    onAnswer: index => { void choose(index) },
  }, phase === 'pending' || phase === 'sending'
    ? h(WrapUpOther, { app, busy: phase === 'sending', sending: sending === otherIndex, onAnswer: choose })
    : null),
  !failed ? null : h(ChoiceFailure, { app, reason: failure.reason, onRetry: () => { void choose(failure.choice) } }),
  openFailure === undefined ? null : h('p', { className: 'dwb-wrapup-note', 'data-tone': 'error', role: 'alert' }, app.t('wrap.openFailed', { reason: openFailure }))))
}

/** wrap_up 工具调用的折叠行：收成一行，标题「本轮总结」，摘要取总结的第一行。 */
function WrapUpToolRow(props) {
  const { app, phase, block } = props
  const recap = phase === 'preparing' ? undefined : block?.args?.text('recap')
  return h(ui.DisclosureRow, {
    icon: h(ui.IconChecklistOutlineRegular, { size: 14 }),
    title: app.t('wrap.toolRow'),
    open: false,
    expandable: false,
    onToggle: () => {},
    collapsedContent: toolRowSummary(recap === undefined ? undefined : firstLine(recap)),
  })
}

/** 总结的第一行（工具行摘要用），超长截断。 */
function firstLine(text) {
  const line = text.trim().split('\n')[0] ?? ''
  return line.length > 60 ? `${line.slice(0, 60)}…` : line
}

/**
 * 挂收尾框、工具行和 ⌘↵；返回撤销函数（那一行在插件页里关掉时，入口用它撤掉这些界面）。
 * @param {object} app 入口准备的上下文。
 * @returns {() => void} 撤销函数。
 */
function applyWrapUp(app) {
  const { ctx } = app
  const disposers = [
    mountNextStepKeys(app),
    mountChoiceStyle(),
    ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register(
      { name: 'conversation.chat.turnTail', id: 'dsh-workbench-wrapup', order: 80 },
      (props) => h(WrapUpBox, { app, ...props }))),
    ctx.slots.inject('tool.call.toolview', () => ctx.slots.register(
      { name: 'tool.call.toolview', key: 'wrap_up' },
      (props) => h(WrapUpToolRow, { app, ...props }))),
  ]
  return () => { for (const dispose of disposers.reverse()) dispose() }
}

defineFeature('tasks', {
  inject: TODO_LIST_INJECT,
  zh: { ...TODO_LIST_ZH, ...CHOICE_ZH, ...WRAPUP_ZH }, en: { ...TODO_LIST_EN, ...CHOICE_EN, ...WRAPUP_EN },
  mount: app => mountSequence(app, applyTodoList, applyWrapUp),
})
