/** 中途提问记录：问题由 DSH 官方提问面板回答，工作台只在对话里保留问题和答案。 */
import { defineFeature } from './features.js'
import { PACKAGE_NAME, registerRowConfig } from './package.js'
import { ChoiceCard, mountChoiceStyle } from './choice.js'
import { choiceOptionsOf } from './choice-model.js'
import { askCardViewOf, askQuestionReplyPresentOf } from './ask-model.js'
import { mountModuleStyle } from './style.js'

/** 本功能的中文界面文字。 */
export const ASK_ZH = {
  'ask.row.summary': '提问由 DSH 官方面板回答，对话中保留问题和答案。',
  'ask.status.on': '提问由 DSH 官方面板回答，对话中保留问题和答案。',
  'ask.status.waitingAnswer': '等待回答',
  'ask.status.continued': '模型已继续，仍等待回答',
  'ask.status.failed': '没有收到回答',
  'ask.answer.skipped': '没有选择',
  'ask.answer.separator': '、',
  'ask.card.label': '提问记录',
}

/** 本功能的英文界面文字，键和 ASK_ZH 一一对应。 */
export const ASK_EN = {
  'ask.row.summary': 'Questions are answered in DSH’s panel; the conversation keeps the questions and answers.',
  'ask.status.on': 'Questions are answered in DSH’s panel; the conversation keeps the questions and answers.',
  'ask.status.waitingAnswer': 'Waiting for an answer',
  'ask.status.continued': 'The model continued and is still waiting for an answer',
  'ask.status.failed': 'No answer was received',
  'ask.answer.skipped': 'No option selected',
  'ask.answer.separator': ', ',
  'ask.card.label': 'Question history',
}

const ASK_CSS = `
[data-chat-flow-kind=dsh-workbench-ask]:has(>[data-slot="conversation.chat.node"]:empty){display:none}
.dwb-ask-card{margin:8px 0}
.dwb-ask-question{margin:6px 0 0;font-size:13px;font-weight:500;line-height:20px;overflow-wrap:anywhere;white-space:pre-wrap}
.dwb-ask-status{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.dwb-ask-row{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
`

/**
 * 提问工具调用在对话中留下一个记录节点，问题和答案从 workbenchAsk 投影读取。
 * 同一个 callId 只对应这一个节点。
 */
export const askDefinition = {
  kind: 'dsh-workbench-ask',
  target: 'chat',
  match: event => {
    const call = askCardCallOf(event)
    return call === null ? null : { id: call.callId, role: 'start' }
  },
  start: (context, match) => ({ seq: match.event.seq, callId: context.id, data: { callId: context.id } }),
  update: context => context.state,
  buildViewNode: context => {
    const start = context.start
    if (start === undefined) return null
    return {
      key: context.key,
      kind: 'dsh-workbench-ask',
      id: context.id,
      target: 'chat',
      anchorSeq: start.event.seq + 0.1,
      location: start.location ?? { kind: 'unresolved' },
      groupTree: 'turn',
      visibility: 'visible',
      data: context.state.data,
    }
  },
}

function askStatusLine(app, key) {
  return h('p', { className: 'dwb-ask-status', role: 'status' }, app.t(key))
}

function askAnswerText(question, app) {
  const options = choiceOptionsOf(question.options)
  const selected = (question.answer?.selected ?? [])
    .map(index => options[index]?.label)
    .filter(label => typeof label === 'string' && label !== '')
  const custom = question.answer?.custom?.trim()
  if (custom) selected.push(custom)
  return selected.length > 0 ? selected.join(app.t('ask.answer.separator')) : app.t('ask.answer.skipped')
}

function AskRecord({ app, view }) {
  if (view.phase === 'pending') return askStatusLine(app, 'ask.status.waitingAnswer')
  if (view.phase === 'none') {
    return askStatusLine(app, view.continued ? 'ask.status.continued' : 'ask.status.failed')
  }
  // 第一题是卡片的标题，答案是说明；还有别的题时接着往下写。
  return h(ChoiceCard, {
    className: 'dwb-ask-card',
    label: app.t('ask.card.label'),
    'data-call-id': view.callId,
    'data-phase': 'answered',
    icon: 'IconQuestionOutlineRegular',
    title: view.questions[0]?.question,
    desc: view.questions.map((question, at) => h(Fragment, { key: question.id },
      at === 0 ? null : h('p', { className: 'dwb-ask-question' }, question.question),
      h('p', { className: 'dwb-ch-desc dwb-ask-answer' }, askAnswerText(question, app)))),
  })
}

/** 对话节点按调用号读取投影；投影尚未到达时只显示等待状态。 */
function AskNodeView({ app, node, useProjection, useChat }) {
  const callId = node?.data?.callId
  if (typeof callId !== 'string' || callId === '') return null
  const projection = typeof useProjection === 'function' ? useProjection('workbenchAsk') : undefined
  const questions = typeof useProjection === 'function' ? useProjection('userQuestions') : undefined
  const entries = Array.isArray(projection?.entries) ? projection.entries : []
  const entry = entries.find(item => item?.callId === callId)
  const view = askCardViewOf(entry)
  const duplicate = typeof useChat === 'function'
    ? useChat(snapshot => askQuestionReplyPresentOf(snapshot, node, view))
    : false
  if (view === undefined) return projection == null ? askStatusLine(app, 'ask.status.waitingAnswer') : null
  if (duplicate) return null
  // 阻塞式提问中断后也有未知结果，只有官方仍接受回答时才显示继续等待。
  if (view.continued && Array.isArray(questions?.active)
    && !questions.active.some(item => item.callId === callId)) return askStatusLine(app, 'ask.status.failed')
  return h(AskRecord, { app, view })
}

function AskRow({ app, view }) {
  const key = view === 'summary' ? 'ask.row.summary' : 'ask.status.on'
  return h('p', { className: 'dwb-ask-row' }, app.t(key))
}

/**
 * 挂提问记录功能：登记插件页说明、对话记录渲染器和事件定义。
 * 交互面板与输入框仍由 DSH 自己处理。
 */
export function applyAsk(app) {
  const { ctx } = app
  const uiConversation = ctx.uiConversation ?? ctx.get?.('uiConversation')
  const disposers = [mountModuleStyle('dsh-workbench-ask', ASK_CSS), mountChoiceStyle()]
  try {
    disposers.push(...registerRowConfig(ctx, 'ask', props => h(AskRow, { app, ...props })))
    disposers.push(ctx.slots.inject('conversation.chat.node', () => ctx.slots.register(
      { name: 'conversation.chat.node', key: 'dsh-workbench-ask', locale: PACKAGE_NAME },
      props => h(AskNodeView, { app, ...props }))))
    disposers.push(uiConversation.events.register(askDefinition))
  } catch (error) {
    for (const dispose of disposers.reverse()) dispose?.()
    throw error
  }
  return () => {
    for (const dispose of disposers.reverse()) dispose?.()
  }
}

defineFeature('ask', { zh: ASK_ZH, en: ASK_EN, mount: applyAsk })
