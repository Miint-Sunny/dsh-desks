/**
 * ask_user_question 的参数解析和 workbenchAsk 投影的折叠——纯函数，不 import 任何
 * @deepseek-ai 包，`node --test` 直接可跑（注册路径在 lib/ask.js）。客户端的节点定义
 * （src/client/ask.js）也用它判断哪一次调用出卡片，所以它同时登记在 scripts/build-client.mjs
 * 的 ORDER 里：顶层名字都带 ask 前缀，和别的模块不重名。
 *
 * DSH 自己的 userQuestions 投影只跟带倒计时的调用（dsh-user-questions/src/projection.ts），
 * 这里两种都跟：旧的阻塞式调用和带倒计时的调用。回答状态按会话记录判断，刷新、往上翻旧轮次都一样。
 */

/** 工具名。 */
export const ASK_TOOL = 'ask_user_question'
/** 投影里保留最近多少次提问（往上翻旧轮次还能看到）。 */
export const ASK_MAX_ENTRIES = 50
/** 条目的几种状态：还在问；已继续（超时，或恢复时补的结果）；已回答；失败（出错、取消、读不出答案）。 */
export const ASK_STATES = ['open', 'continued', 'answered', 'failed']
/** 会话恢复时补的合成工具结果（dsh-session 的 TOOL_OUTCOME_UNKNOWN）：这次调用没跑完。 */
const ASK_OUTCOME_UNKNOWN = 'TOOL_OUTCOME_UNKNOWN'

/** 是不是一个普通对象（不是数组、不是 null）。 */
function askRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 内容里第一段文字；没有文字返回 undefined。 */
function askTextOf(content) {
  if (!Array.isArray(content)) return undefined
  const block = content.find(item => askRecord(item) && item.type === 'text')
  return askRecord(block) && typeof block.text === 'string' ? block.text : undefined
}

/**
 * 一个问题规范化成 {id, question, header?, options?: [{label, description?}], multiSelect?}；
 * 类型不对、带计划审阅意图（intent.kind === 'plan-review'）的返回 null。
 * 工具参数里多选字段叫 multi_select，投影里存成 multiSelect。
 * @param {unknown} item 模型给的问题，或投影里存的问题。
 * @returns {object | null} 规范化后的问题。
 */
function askQuestionOf(item) {
  if (!askRecord(item) || typeof item.id !== 'string' || typeof item.question !== 'string') return null
  if (askRecord(item.intent) && item.intent.kind === 'plan-review') return null
  if (item.header !== undefined && typeof item.header !== 'string') return null
  const multi = item.multi_select !== undefined ? item.multi_select : item.multiSelect
  if (multi !== undefined && typeof multi !== 'boolean') return null
  let options
  if (item.options !== undefined) {
    if (!Array.isArray(item.options)) return null
    options = []
    for (const option of item.options) {
      if (!askRecord(option) || typeof option.label !== 'string') return null
      if (option.description !== undefined && typeof option.description !== 'string') return null
      options.push(option.description === undefined ? { label: option.label } : { label: option.label, description: option.description })
    }
  }
  return {
    id: item.id,
    question: item.question,
    ...(item.header === undefined ? {} : { header: item.header }),
    ...(options === undefined ? {} : { options }),
    ...(multi === true ? { multiSelect: true } : {}),
  }
}

/**
 * 一批问题；空数组、id 重复、任何一个读不出的都返回 null。
 * @param {unknown} list 问题列表。
 * @returns {Array<object> | null} 规范化后的问题。
 */
export function askQuestionListOf(list) {
  if (!Array.isArray(list) || list.length === 0) return null
  const ids = new Set()
  const questions = []
  for (const item of list) {
    const question = askQuestionOf(item)
    if (question === null || ids.has(question.id)) return null
    ids.add(question.id)
    questions.push(question)
  }
  return questions
}

/**
 * 读出一次调用里的问题。参数可以是 tool/call 记下的 JSON 文本，也可以是 PTC 记下的对象。
 * 读不出问题、问题 id 重复、带计划审阅意图的调用不出卡片。
 * @param {unknown} raw 工具参数。
 * @returns {Array<object> | null} 规范化后的问题。
 */
export function askQuestionsOf(raw) {
  let parsed = raw
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw)
    } catch {
      // 模型给的参数不是 JSON：这次调用会被工具拒绝，没有卡片。
      return null
    }
  }
  if (!askRecord(parsed)) return null
  return askQuestionListOf(parsed.questions)
}

/**
 * 这次事件是不是一次会出卡片的 ask_user_question 调用（tool/call 或 PTC 的子调用开始）。
 * 宿主折叠和客户端的节点定义共用它，两边对「哪些调用出卡片」的判断一致。
 * @param {{type?: unknown, data?: unknown} | null | undefined} event 会话事件。
 * @returns {{callId: string, questions: Array<object>} | null} 调用和它的问题。
 */
export function askCardCallOf(event) {
  if (!askRecord(event) || (event.type !== 'tool/call' && event.type !== 'tool/ptc-dispatch-start')) return null
  const data = event.data
  if (!askRecord(data) || data.name !== ASK_TOOL) return null
  const id = event.type === 'tool/call' ? data.callId : data.subCallId
  if (typeof id !== 'string' && typeof id !== 'number') return null
  const questions = askQuestionsOf(data.arguments)
  return questions === null ? null : { callId: String(id), questions }
}

/**
 * 一批答案 {id, selected: string[], custom?}；任何一项类型不对返回 null。
 * @param {unknown} list 答案列表。
 * @returns {Array<{id: string, selected: string[], custom?: string}> | null} 规范化后的答案。
 */
export function askAnswerListOf(list) {
  if (!Array.isArray(list)) return null
  const answers = []
  for (const item of list) {
    if (!askRecord(item) || typeof item.id !== 'string' || !Array.isArray(item.selected)) return null
    if (!item.selected.every(label => typeof label === 'string')) return null
    if (item.custom !== undefined && typeof item.custom !== 'string') return null
    answers.push({ id: item.id, selected: [...item.selected], ...(item.custom === undefined ? {} : { custom: item.custom }) })
  }
  return answers
}

/**
 * 读出记下来的答案批次（工具结果和迟到回复用的是同一种写法：{answers: [...]}）。
 * @param {unknown} content 消息的内容块。
 * @returns {Array<{id: string, selected: string[], custom?: string}> | null} 答案批次；读不出是 null。
 */
export function askAnswersOf(content) {
  const text = askTextOf(content)
  if (text === undefined) return null
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    // 出错、取消这类结果文字不是 JSON，没有批次。
    return null
  }
  if (!askRecord(parsed)) return null
  return askAnswerListOf(parsed.answers)
}

/** 结果是不是「到点没等到回答」的待回答结果（{pending: true}）。 */
function askPendingResult(content) {
  const text = askTextOf(content)
  if (text === undefined) return false
  try {
    const parsed = JSON.parse(text)
    return askRecord(parsed) && parsed.pending === true
  } catch {
    return false
  }
}

/** 投影的空状态。 */
export function askInit() {
  return { entries: [] }
}

/** 加一条（或把同一个 callId 的旧条目换到末尾），只留最近 ASK_MAX_ENTRIES 条。 */
function askAppend(state, entry) {
  const entries = [...state.entries.filter(item => item.callId !== entry.callId), entry]
  if (entries.length > ASK_MAX_ENTRIES) entries.splice(0, entries.length - ASK_MAX_ENTRIES)
  return { entries }
}

/** 结算一条已经在投影里的调用；它不在投影里时原样交回状态。位置不变。 */
function askSettle(state, callId, next, answers) {
  const at = state.entries.findIndex(entry => entry.callId === callId)
  if (at < 0) return state
  const entries = [...state.entries]
  entries[at] = { callId, questions: entries[at].questions, state: next, ...(next === 'answered' ? { answers } : {}) }
  return { entries }
}

/**
 * workbenchAsk 投影的折叠：ask_user_question 的调用记成一条还在问的条目；工具结果、PTC 子调用的结果
 * 和迟到的回复决定它变成已回答、已继续还是失败。工具结果和用户消息只认追加的那一份（surfaceOp 是
 * 'append'；替换件是给模型看的副本，原追加件仍在日志里）。
 * @param {{entries: Array<{callId: string, questions: Array<object>, state: string, answers?: Array<object>}>}} state 当前状态。
 * @param {{type?: unknown, data?: unknown, surfaceOp?: unknown}} event 会话事件。
 * @returns {{entries: Array<object>}} 新状态；事件无关时原样交回 state。
 */
export function askFold(state, event) {
  if (!askRecord(event) || typeof event.type !== 'string') return state
  const data = event.data
  switch (event.type) {
    case 'tool/call':
    case 'tool/ptc-dispatch-start': {
      const call = askCardCallOf(event)
      return call === null ? state : askAppend(state, { callId: call.callId, questions: call.questions, state: 'open' })
    }
    case 'tool/ptc-dispatch': {
      if (!askRecord(data) || data.name !== ASK_TOOL) return state
      if (typeof data.subCallId !== 'string' && typeof data.subCallId !== 'number') return state
      const callId = String(data.subCallId)
      if (data.isError === true) return askSettle(state, callId, 'failed')
      if (askPendingResult(data.content)) {
        if (state.entries.some(entry => entry.callId === callId)) return askSettle(state, callId, 'continued')
        // 没有开始事件的 PTC 子调用（DSH 的投影也是这样认的）：按待回答补一条。
        const questions = askQuestionsOf(data.arguments)
        return questions === null ? state : askAppend(state, { callId, questions, state: 'continued' })
      }
      const answers = askAnswersOf(data.content)
      return askSettle(state, callId, answers === null ? 'failed' : 'answered', answers ?? undefined)
    }
    case 'tool/result': {
      if (event.surfaceOp !== 'append' || !askRecord(data) || !askRecord(data.message)) return state
      const message = data.message
      const source = askRecord(message.source) ? message.source : undefined
      const callId = typeof message.toolCallId === 'string' ? message.toolCallId
        : typeof source?.callId === 'string' ? source.callId : undefined
      if (callId === undefined) return state
      const error = askRecord(data.error) ? data.error : undefined
      if (error?.code === ASK_OUTCOME_UNKNOWN || askPendingResult(message.content)) return askSettle(state, callId, 'continued')
      const answers = error === undefined && message.isError !== true ? askAnswersOf(message.content) : null
      return askSettle(state, callId, answers === null ? 'failed' : 'answered', answers ?? undefined)
    }
    case 'user/message': {
      if (event.surfaceOp !== 'append' || !askRecord(data)) return state
      const source = data.source
      if (!askRecord(source) || source.kind !== 'user-question-reply' || typeof source.callId !== 'string') return state
      // 回复里读不出批次时按空批次记（DSH 的投影也是这样）。
      return askSettle(state, source.callId, 'answered', askAnswersOf(data.content) ?? [])
    }
    default:
      return state
  }
}

/**
 * 校验持久化的投影状态（检查点文件里的 JSON 是文件边界，要校验）。
 * @param {unknown} value 存档里的值。
 * @returns {{entries: Array<object>}} 规范化后的状态。
 * @throws {Error} 形状不对时（这一轮的检查点作废，从空状态重放）。
 */
export function parseAskState(value) {
  if (!askRecord(value)) throw new Error('workbenchAsk state must be an object')
  if (!Array.isArray(value.entries)) throw new Error('workbenchAsk state.entries must be an array')
  const entries = value.entries.map((entry) => {
    if (!askRecord(entry) || typeof entry.callId !== 'string' || entry.callId === '') {
      throw new Error('workbenchAsk entry.callId must be a non-empty string')
    }
    const questions = askQuestionListOf(entry.questions)
    if (questions === null) throw new Error('workbenchAsk entry.questions must be a readable question list')
    if (!ASK_STATES.includes(entry.state)) throw new Error('workbenchAsk entry.state must be open, continued, answered or failed')
    if (entry.state !== 'answered') {
      if (entry.answers !== undefined) throw new Error('workbenchAsk entry.answers belong to an answered entry only')
      return { callId: entry.callId, questions, state: entry.state }
    }
    const answers = askAnswerListOf(entry.answers)
    if (answers === null) throw new Error('workbenchAsk entry.answers must be an answer batch')
    return { callId: entry.callId, questions, state: entry.state, answers }
  })
  return { entries }
}
