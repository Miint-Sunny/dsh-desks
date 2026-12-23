/** 中途提问记录卡的纯函数：读取会话投影里的问答状态，并把已选答案映射到可见选项。 */
import { choiceOptionsOf } from './choice-model.js'

function askIsRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 对话里的提问记录：等待态和非答案终态都不带选项，回答后按投影里的答案显示。
 * @param {{callId: string, questions: Array<object>, state: string, answers?: Array<object>} | null | undefined} entry
 *   workbenchAsk 投影里的条目。
 * @returns {{callId: string, phase: 'pending' | 'none' | 'answered', continued: boolean, questions: Array<object>} | undefined}
 */
export function askCardViewOf(entry) {
  if (!askIsRecord(entry) || typeof entry.callId !== 'string' || !Array.isArray(entry.questions)) return undefined
  const answered = entry.state === 'answered'
  const recorded = answered && Array.isArray(entry.answers) ? entry.answers : []
  const phase = answered ? 'answered' : entry.state === 'open' ? 'pending' : 'none'
  return {
    callId: entry.callId,
    phase,
    continued: entry.state === 'continued',
    questions: entry.questions.filter(askIsRecord).map(question => ({
      ...question,
      answer: answered
        ? askQuestionAnswerOf(question, recorded.find(item => askIsRecord(item) && item.id === question.id))
        : undefined,
    })),
  }
}

/** 官方提问面板提交时去掉的推荐后缀（dsh-client-ui-user-questions 的 QuestionComposer，parseRecommendedLabel）。 */
const ASK_RECOMMENDED = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i

/**
 * 记录里的答案是哪个选项：先按全文找；找不到时去掉选项的推荐后缀再找（官方提交的是去掉后缀的文字）。
 * @param {Array<{label: string}>} options 问题的选项。
 * @param {string} label 记录里的文字。
 * @returns {number} 下标，没有对得上的是 -1。
 */
function askOptionIndexOf(options, label) {
  const exact = options.findIndex(option => option.label === label)
  return exact >= 0 ? exact : options.findIndex(option => option.label.replace(ASK_RECOMMENDED, '') === label)
}

/**
 * 把投影里记录的答案换成显示用的选项下标；自定义答案和跳过题目也会保留。
 * @param {{options?: Array<{label: string}>}} question 投影中的问题。
 * @param {{selected: string[], custom?: string} | undefined} answer 投影中的答案。
 * @returns {{selected: number[], custom?: string} | undefined} 显示用答案。
 */
export function askQuestionAnswerOf(question, answer) {
  if (!askIsRecord(answer) || !Array.isArray(answer.selected)) return undefined
  const options = choiceOptionsOf(question?.options)
  const selected = []
  for (const label of answer.selected) {
    if (typeof label !== 'string') continue
    const index = askOptionIndexOf(options, label)
    if (index >= 0 && !selected.includes(index)) selected.push(index)
  }
  const custom = typeof answer.custom === 'string' ? answer.custom.trim() : ''
  return custom === '' ? { selected } : { selected, custom }
}

/**
 * DSH 的官方提问面板会生成 question-reply 节点。它已经是完整记录时隐藏重复的工作台卡片。
 * @param {object} snapshot DSH ChatSnapshot。
 * @param {object} node 当前提问调用节点。
 * @param {object} view askCardViewOf 的回答视图。
 * @param {(key: string) => string} translate question 命名空间的翻译函数。
 * @returns {boolean} 同一轮后续的 question-reply 节点已包含全部问答时为 true。
 */
export function askQuestionReplyPresentOf(snapshot, node, view) {
  if (!askIsRecord(snapshot) || !askIsRecord(node) || view?.phase !== 'answered') return false
  const location = node.location
  let turnNumber = location?.kind === 'turn' || location?.kind === 'step'
    ? location.turn?.turn : undefined
  const sourceSeq = Number.isSafeInteger(node.seq) ? node.seq : node.anchorSeq
  if (!Number.isFinite(sourceSeq)) return false
  if (!Number.isSafeInteger(turnNumber) && snapshot.timeline?.turns instanceof Map) {
    const candidates = [...snapshot.timeline.turns.values()].filter(turn =>
      Number.isSafeInteger(turn?.turn) && Number.isFinite(turn.start?.seq) && turn.start.seq <= sourceSeq &&
      (!Number.isFinite(turn.end?.seq) || sourceSeq <= turn.end.seq))
    if (candidates.length === 1) turnNumber = candidates[0].turn
  }
  if (!Number.isSafeInteger(turnNumber)) return false
  const keys = snapshot.locations?.getTurn?.(turnNumber)
  if (!Array.isArray(keys)) return false
  const sourceIndex = keys.findIndex(key => {
    const item = snapshot.nodes?.get?.(key)
    return item?.kind === 'dsh-workbench-ask' && item.data?.callId === view.callId
  })
  const replies = keys.flatMap((key, index) => {
    const item = snapshot.nodes?.get?.(key)
    const afterSource = sourceIndex >= 0 ? index > sourceIndex : item?.seq > sourceSeq
    return afterSource && askIsRecord(item) && item.kind === 'question-reply' &&
      item.data?.callId === view.callId && item.data?.outcome === 'answered' &&
      Array.isArray(item.data?.questions) && Array.isArray(item.data?.answers)
      ? [item] : []
  })
  return replies.some(reply => {
    const replyData = reply.data
    if (replyData.questions.length !== view.questions.length || replyData.answers.length !== view.questions.length) return false
    return view.questions.every(question => {
      const pairedQuestion = replyData.questions.find(item => item?.id === question.id)
      const answer = replyData.answers.find(item => item?.id === question.id)
      if (pairedQuestion?.question !== question.question || !Array.isArray(answer?.selected)) return false
      const options = choiceOptionsOf(question.options)
      const chosen = question.answer?.selected ?? []
      const custom = typeof question.answer?.custom === 'string' ? question.answer.custom : undefined
      const recordedCustom = typeof answer.custom === 'string' && answer.custom !== '' ? answer.custom : undefined
      return chosen.length === answer.selected.length && chosen.every((index, at) => index === askOptionIndexOf(options, answer.selected[at])) &&
        custom === recordedCustom
    })
  })
}
