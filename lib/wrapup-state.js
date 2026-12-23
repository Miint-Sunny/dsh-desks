/**
 * wrap_up 的参数校验和 workbenchWrapUp 投影的折叠——纯函数，不 import 任何
 * @deepseek-ai 包，`node --test` 直接可跑（注册路径在临时 DSH 演练里验，见
 * test/host-smoke.mjs 和 docs/spikes/）。投影不追加新的会话事件类型：wrap_up 的
 * 调用本身记在会话日志的 tool/call 事件里，折叠只读它。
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

/**
 * workbenchWrapUp 投影的折叠：tool/call 里名字是 wrap_up 的调用记进所在轮次（同一
 * 轮多次调用以最后一次为准），下一次 turn/start 把按钮收起（总结留着），用户消息记成
 * 对最近一张待回答卡片的回答。参数不是合法的 wrap_up 参数（模型给错会被工具拒绝）就
 * 跳过，不影响投影。
 * @param {{entries: Array<{turn: number, recap: string, ask?: string, actions?: Array<{label: string, detail?: string}>, results?: Array<object>, answer?: number | {other: string} | null}>, buttonsLive: boolean}} state 当前状态。
 * @param {{type: string, data: unknown}} event 会话事件。
 * @returns {object} 新状态。
 */
export function wrapUpFold(state, event) {
  if (event.type === 'turn/start') {
    return state.buttonsLive ? { ...state, buttonsLive: false } : state
  }
  if (event.type === 'user/message') return choiceAnswerFold(state, event)
  // 旧版点击只发选项文字，rc.4 同样会分配 rpcId。只认本次调用的旧回执，
  // 不把新卡片之后用户自己输入的同名文字当作点选。
  if (event.type === 'tool/result') {
    const entry = state.entries.at(-1)
    const { turn, message } = event.data
    if (!entry?.actions || entry.answer !== undefined || entry.turn !== turn || !entry.callId
      || message?.toolCallId !== entry.callId || message.isError || message.content?.length !== 1
      || message.content[0]?.text !== '已显示总结和选项。') return state
    return { ...state, entries: [...state.entries.slice(0, -1), { ...entry, legacyChoices: true }] }
  }
  if (event.type !== 'tool/call') return state
  const data = event.data
  if (data.name !== 'wrap_up') return state
  let args
  try {
    args = wrapUpArgsOf(JSON.parse(data.arguments))
  } catch {
    // 模型给错参数：这次调用会被工具拒绝，不进投影。
    return state
  }
  const entry = { turn: data.turn, ...args, ...(typeof data.callId === 'string' ? { callId: data.callId } : {}) }
  const entries = [...state.entries.filter(item => item.turn !== data.turn), entry]
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES)
  return { entries, buttonsLive: true }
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
  const entries = value.entries.map((entry) => {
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
  })
  return { entries, buttonsLive: value.buttonsLive }
}
