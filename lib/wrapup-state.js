/**
 * wrap_up 的参数校验和 workbenchWrapUp 投影的折叠——纯函数，不 import 任何
 * @deepseek-ai 包，`node --test` 直接可跑。投影从会话日志里的原生调用和 PTC 子调用恢复收尾。
 *
 * 回答状态（卡片后面下一条用户消息选了哪个）在 choice-answer.js 里算，这里只把它接进折叠。
 */
import { choiceAnswerFold } from './choice-answer.js'

/** recap 的长度上限（字符）。旧会话里有写到这么长的，读记录时照样收。 */
export const MAX_RECAP_CHARS = 600
/** 要模型把 recap 写到多长以内（字符）；写长了照收，卡片超过三行收起。 */
export const RECAP_TARGET_CHARS = 120
/** ask 的长度上限（字符）。 */
export const MAX_ASK_CHARS = 200
/** 每个选项文字的长度上限（字符）。 */
export const MAX_ACTION_CHARS = 24
/** 选项说明的长度上限（字符）。 */
export const MAX_ACTION_DETAIL_CHARS = 60
/** 一张卡片最多几个选项。 */
export const MAX_ACTIONS = 4
/** 成果最多几项。 */
export const MAX_RESULTS = 5
/** 成果短标题的长度上限（字符）。 */
export const MAX_RESULT_TITLE_CHARS = 40
/** 成果说明的长度上限（字符）。 */
export const MAX_RESULT_DETAIL_CHARS = 60
/** 成果位置（路径或地址）的长度上限（字符）。 */
export const MAX_RESULT_LOCATION_CHARS = 1024
/** 成果的种类：文件、文件夹、网页、分支、通过、说明。 */
export const RESULT_KINDS = ['file', 'folder', 'web', 'branch', 'passed', 'note']
/** 能打开的成果种类：位置是路径（file、folder）或 http(s) 地址（web）。 */
const OPENABLE_KINDS = ['file', 'folder', 'web']
/** 投影里保留最近多少轮的收尾（往上翻旧轮次还能看到总结）。 */
export const MAX_ENTRIES = 50

/**
 * 校验并规范化 wrap_up 的参数。参数已经过工具注册表的 JSON Schema 检查，这里补
 * schema 表达不了的约束：去空白、长度、ask 和 actions 的搭配、成果的位置。
 * @param {unknown} raw 模型给的参数。
 * @returns {{recap: string, ask?: string, actions?: Array<{label: string, detail?: string}>, results?: Array<{kind: string, title: string, detail?: string, location?: string}>}} 规范化后的参数。
 * @throws {Error} 参数不合法时，消息给模型看。
 */
export function wrapUpArgsOf(raw) {
  if (typeof raw !== 'object' || raw === null) throw new Error('wrap_up requires an object')
  const { recap, ask, actions, results } = raw
  const recapText = textOf(recap, 'recap', MAX_RECAP_CHARS, true)
  let askText
  if (ask !== undefined) askText = textOf(ask, 'ask', MAX_ASK_CHARS, true)
  const actionList = actions === undefined ? undefined : actionListOf(actions)
  if (actionList !== undefined && askText === undefined) {
    throw new Error('wrap_up actions need ask: write the question the options answer')
  }
  const resultList = results === undefined ? undefined : resultListOf(results)
  return {
    recap: recapText,
    ...(askText === undefined ? {} : { ask: askText }),
    ...(actionList === undefined ? {} : { actions: actionList }),
    ...(resultList === undefined ? {} : { results: resultList }),
  }
}

/** 选项：1–4 个，每项是文字或 {label, detail}；文字不能重复。 */
function actionListOf(actions) {
  if (!Array.isArray(actions) || actions.length < 1 || actions.length > MAX_ACTIONS) {
    throw new Error(`wrap_up actions must be 1 to ${MAX_ACTIONS} options`)
  }
  const list = actions.map((action, at) => {
    if (typeof action === 'string') return { label: textOf(action, `actions[${at}]`, MAX_ACTION_CHARS, true) }
    if (typeof action !== 'object' || action === null || Array.isArray(action)) {
      throw new Error(`wrap_up actions[${at}] must be a string or {label, detail}`)
    }
    const label = textOf(action.label, `actions[${at}].label`, MAX_ACTION_CHARS, true)
    const detail = optionalText(action.detail, `actions[${at}].detail`, MAX_ACTION_DETAIL_CHARS)
    return detail === undefined ? { label } : { label, detail }
  })
  if (new Set(list.map(item => item.label)).size !== list.length) throw new Error('wrap_up actions must differ')
  return list
}

/** 成果：最多 5 项，每项 {kind, title, detail?, location?}；空数组当作没给。 */
function resultListOf(results) {
  if (!Array.isArray(results)) throw new Error('wrap_up results must be an array')
  if (results.length === 0) return undefined
  if (results.length > MAX_RESULTS) throw new Error(`wrap_up results must be at most ${MAX_RESULTS} items`)
  return results.map((item, at) => {
    const name = `results[${at}]`
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error(`wrap_up ${name} must be an object`)
    const { kind, title, detail, location } = item
    if (!RESULT_KINDS.includes(kind)) throw new Error(`wrap_up ${name}.kind must be one of ${RESULT_KINDS.join(', ')}`)
    const result = { kind, title: textOf(title, `${name}.title`, MAX_RESULT_TITLE_CHARS, true) }
    const detailText = optionalText(detail, `${name}.detail`, MAX_RESULT_DETAIL_CHARS)
    if (detailText !== undefined) result.detail = detailText
    if (OPENABLE_KINDS.includes(kind)) result.location = locationOf(location, `${name}.location`, kind)
    else if (location !== undefined) throw new Error(`wrap_up ${name}.location is only for file, folder and web results`)
    return result
  })
}

/** 成果的位置：文件、文件夹是路径，网页是 http(s) 地址（别的协议不打开）。 */
function locationOf(value, name, kind) {
  const text = textOf(value, name, MAX_RESULT_LOCATION_CHARS, true)
  if (kind !== 'web') return text
  let url
  try {
    url = new URL(text)
  } catch {
    throw new Error(`wrap_up ${name} for a web result must be an http or https URL`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`wrap_up ${name} for a web result must be an http or https URL`)
  }
  return text
}

/** 一个字符串参数的规范化；required 为假时 undefined 原样通过。 */
function textOf(value, name, max, required) {
  if (value === undefined) {
    if (required) throw new Error(`wrap_up ${name} is required`)
    return undefined
  }
  if (typeof value !== 'string') throw new Error(`wrap_up ${name} must be a string`)
  const text = value.trim()
  if (text === '') throw new Error(`wrap_up ${name} must not be blank`)
  if (text.length > max) throw new Error(`wrap_up ${name} must be at most ${max} characters`)
  return text
}

/** 一个可选的字符串参数：空白的当作没给。 */
function optionalText(value, name, max) {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new Error(`wrap_up ${name} must be a string`)
  const text = value.trim()
  if (text === '') return undefined
  if (text.length > max) throw new Error(`wrap_up ${name} must be at most ${max} characters`)
  return text
}

/** 投影的空状态。 */
export function wrapUpInit() {
  return { entries: [], buttonsLive: false }
}

/** 只把已生效的收尾发给客户端。 */
export function wrapUpView({ entries, buttonsLive }) {
  return { entries, buttonsLive }
}

function showWrapUp(state, entry) {
  const entries = [...state.entries.filter(item => item.turn !== entry.turn), entry].slice(-MAX_ENTRIES)
  return { ...state, entries, buttonsLive: true }
}

/** 早期历史可能只有调用。到轮次边界仍无结果时，保留原来的收尾。 */
function finishWrapUp(state) {
  if (!state.pending) return state
  const { pending, ...rest } = state
  const last = pending.findLast(item => !item.ptc)
  return last ? showWrapUp(rest, last.entry) : rest
}

/** 原生调用与 PTC 子调用都等结果。只有成功的调用才能替换同轮已展示的收尾。 */
export function wrapUpFold(state, event) {
  const { type, data } = event
  if (type === 'turn/start') return { entries: finishWrapUp(state).entries, currentTurn: data.turn, buttonsLive: false }
  if (type === 'turn/end') return finishWrapUp(state)
  if (type === 'user/message') return choiceAnswerFold(state, event)
  // 早期的 PTC 只有结果，参数也在结果上。已见过开始事件的轮次严格按子调用号配对。
  const resultOnly = type === 'tool/ptc-dispatch' && !state.ptcStarted
  if (type === 'tool/call' || type === 'tool/ptc-dispatch-start' || resultOnly) {
    if (data.name !== 'wrap_up') return state
    const ptc = type !== 'tool/call'
    const turn = ptc ? state.currentTurn : data.turn
    const callId = ptc ? data.subCallId : data.callId
    if (!Number.isInteger(turn)) return state
    let args
    try {
      args = wrapUpArgsOf(ptc ? data.arguments : JSON.parse(data.arguments))
    } catch {
      return state
    }
    const entry = { turn, ...args }
    if (typeof callId !== 'string') return ptc ? state : showWrapUp(state, entry)
    const pending = [...state.pending ?? [], { entry: { ...entry, callId }, ptc }]
    if (!resultOnly) return { ...state, ...(ptc ? { ptcStarted: true } : {}), pending }
    state = { ...state, pending }
  }
  if (type !== 'tool/result' && type !== 'tool/ptc-dispatch') return state
  const ptc = type === 'tool/ptc-dispatch'
  if (ptc ? data.name !== 'wrap_up' : event.surfaceOp && event.surfaceOp !== 'append') return state
  if (!state.pending) return state
  const message = ptc ? data : data.message
  const callId = ptc ? data.subCallId : message?.toolCallId ?? message?.source?.callId
  const { pending, ...rest } = state
  const index = pending.findIndex(item => item.ptc === ptc && item.entry.callId === callId
    && (ptc || item.entry.turn === data.turn))
  if (index < 0) return state
  const failed = message.isError || data.error !== undefined
  // 较晚发起的调用已经成功时，先前调用的迟到结果不能盖回去。
  const remaining = failed ? pending.filter((_, at) => at !== index) : pending.slice(index + 1)
  if (remaining.length) rest.pending = remaining
  if (failed) return rest
  const { entry } = pending[index]
  const legacy = entry.actions && message.content?.length === 1
    && ['已显示总结和按钮。', '已显示总结和选项。'].includes(message.content[0]?.text)
  return showWrapUp(rest, legacy ? { ...entry, legacyChoices: true } : entry)
}

/**
 * 校验持久化的投影状态（检查点文件里的 JSON 是文件边界，要校验）。
 * @param {unknown} value 存档里的值。
 * @returns {object} 规范化后的状态。
 * @throws {Error} 形状不对时（这一轮的检查点作废，从空状态重放）。
 */
export function parseWrapUpState(value) {
  if (typeof value !== 'object' || value === null) throw new Error('workbenchWrapUp state must be an object')
  if (typeof value.buttonsLive !== 'boolean') throw new Error('workbenchWrapUp state.buttonsLive must be a boolean')
  if (!Array.isArray(value.entries)) throw new Error('workbenchWrapUp state.entries must be an array')
  const parseEntry = entry => {
    if (typeof entry?.turn !== 'number' || !Number.isInteger(entry.turn)) {
      throw new Error('workbenchWrapUp entry.turn must be an integer')
    }
    const args = wrapUpArgsOf(entry)
    const { answer } = entry
    const parsed = { turn: entry.turn, ...args, ...(typeof entry.callId === 'string' ? { callId: entry.callId } : {}) }
    if (answer === undefined) return entry.legacyChoices === true && args.actions ? { ...parsed, legacyChoices: true } : parsed
    if (args.actions === undefined) throw new Error('workbenchWrapUp entry.answer requires actions')
    if (answer === null || (Number.isInteger(answer) && answer >= 0 && answer < args.actions.length)) return { ...parsed, answer }
    if (typeof answer?.other === 'string' && answer.other.trim()) return { ...parsed, answer: { other: answer.other.trim() } }
    throw new Error('workbenchWrapUp entry.answer must be null, an option index or a nonblank custom answer')
  }
  const state = { entries: value.entries.map(parseEntry), buttonsLive: value.buttonsLive }
  if (Number.isInteger(value.currentTurn)) state.currentTurn = value.currentTurn
  if (value.ptcStarted === true) state.ptcStarted = true
  if (value.pending !== undefined) {
    state.pending = value.pending.map(({ entry, ptc }) => ({ entry: parseEntry(entry), ptc: ptc === true }))
  }
  return state
}
