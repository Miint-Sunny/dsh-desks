/**
 * 选择卡片的宿主侧：按会话记录判断一张卡片回答了没有、选了哪个。纯函数，不 import 任何
 * @deepseek-ai 包，`node --test` 直接可跑。
 *
 * 收尾框从下一条用户消息的来源和引用还原选择。普通消息不推断为回答；
 * 关闭仍是浏览器本地偏好。只有旧回执标记的卡片保留按选项文字匹配的兼容路径。
 */
import { replyMessageText, wrapUpReplyPrefix } from './reply-text.js'

/**
 * 用户自己发的消息的文字。
 * @param {{type: string, data: unknown} | null | undefined} event 会话事件。
 * @returns {string | undefined} 文字；不是用户消息或没有文字时 undefined。
 */
export function userMessageTextOf(event) {
  if (event?.type !== 'user/message') return undefined
  const data = event.data
  if (data?.source?.kind !== 'user' || !Array.isArray(data.content)) return undefined
  const text = data.content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
    .trim()
  return text === '' ? undefined : text
}

/**
 * 这条消息回答了哪个选项。
 * @param {Array<{label: string}>} options 卡片的选项。
 * @param {string} text 用户消息的文字。
 * @returns {number | null} 选项的下标；说的不是任何一个选项就是 null。
 */
export function choiceAnswerOf(options, text) {
  const at = options.findIndex(option => option.label === text)
  return at < 0 ? null : at
}

/**
 * 两种入口可以发出相同的文字。先核对来源和问题，再取回答，自己填的文字不匹配选项。
 */
function recordedAnswer(entry, text, rpcId) {
  const id = typeof rpcId === 'string' ? rpcId : ''
  const other = id.startsWith(wrapUpReplyPrefix(entry, true))
  if (!other && !id.startsWith(wrapUpReplyPrefix(entry, false))) {
    // 旧日志无法区分点选和手打同名文字。为保留旧选择，在旧卡片上手打完整选项也会算作点选。
    return entry.legacyChoices === true ? choiceAnswerOf(entry.actions, text) : null
  }
  if (!entry.ask) return null
  const quote = replyMessageText(entry.ask, '')
  if (!text.startsWith(quote)) return null
  const body = text.slice(quote.length).trim()
  if (!body) return null
  return other ? { other: body } : choiceAnswerOf(entry.actions, body)
}

/**
 * 把一条会话事件记到最新的那张卡片上：它是待回答的选择卡片（带选项、还没被回答）才记。
 * 已经被后面的条目盖过的旧卡片不再追认——用户那时回答的不是它。
 * @param {{entries: Array<{turn: number, callId?: string, actions?: Array<{label: string}>, ask?: string, legacyChoices?: boolean, answer?: number | {other: string} | null}>}} state 投影状态；带 actions 的条目是选择卡片。
 * @param {{type: string, data: unknown}} event 会话事件。
 * @returns {object} 新状态；这条事件不回答任何卡片时原样返回。
 */
export function choiceAnswerFold(state, event) {
  const text = userMessageTextOf(event)
  if (text === undefined) return state
  const entries = state.entries
  const at = entries.length - 1
  const entry = entries[at]
  if (entry?.actions === undefined || entry.answer !== undefined) return state
  const next = entries.slice()
  next[at] = { ...entry, answer: recordedAnswer(entry, text, event.data.source.rpcId) }
  delete next[at].legacyChoices
  return { ...state, entries: next }
}
