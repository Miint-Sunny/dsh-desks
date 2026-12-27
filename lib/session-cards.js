/**
 * propose_session 在轮末给出提议或询问卡。同一轮最多三张，其中最多一张询问卡。
 * 用户明确要求另开会话，且工作区相同、权限不提高时，普通提议可以直接开始。
 * 询问卡按偏好处理，未改选时必须能继承当前会话的设置。发出首条消息前再次核对。
 * 创建失败时归档未派发的会话，工作树由官方服务清理。
 *
 * 卡片和决定由父会话日志恢复。另存模型偏好、父子关系、最新通知和唤醒计数。
 * 子会话等待处理或结束时先记通知。父会话空闲且满足唤醒条件时合并回报，
 * 其余通知保留到下次检查，父会话收到用户消息时可以静默注入。
 * 停用时撤掉子会话上的限制和监听，中止尚未派发的任务，等待已经发出的消息结算。
 */
import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import { subagentSession } from './session-scope.js'
import { jsonResponse as json, workbenchDataDir } from './data-dir.js'
import { presetLocale } from './preset-locale.js'
import { SESSION_CARDS_HOST, fillCopy } from './session-cards-copy.js'
import { applySessionCardsPrefsRoutes, askDelivery, createCardsStore, readOwnSessionPrefs, writeOwnSessionPrefs } from './session-cards-store.js'
import {
  CARD_RECORD, MAX_REPORT_LAST, PROPOSE_TOOL, REPORT_SOURCE,
  cardDefaults, cardsFold, cardsInit, cardsViewOf, cardTurnOutcome, checkProposal, directStartBlock, expiredCardIds, parseCardsState, parseCardsView,
  proposalArgsOf, quoteFromUser, resolveProposedOptions, sameSessionSettings, titleKey, validateStartOptions, withdrawArgsOf,
} from './session-cards-state.js'
import { listWorkspaces } from './workspace-registry.js'
import { assertWritableSource } from './writable-source.js'

export const name = '@miint-sunny/dsh-workbench/session-cards'
export const inject = ['tools', 'systemPrompt', 'connection', 'sessionProjections']

/** 投影名（网页端 useProjection 用同一个）。 */
const PROJECTION = 'workbenchSessionCards'
/** 当前会话不在任何工作区（只按目录开的）时，卡片上「同一个目录」这一项的 id。 */
const UNGROUPED = 'ungrouped'
/** 不在卡片里列出的内部预设：旧版只读审查和生成提交信息。 */
const HIDDEN_PRESETS = ['dsh-workbench-readonly-review', 'dsh-workbench-commit-message']
/** 会话 id 的样子。 */
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/u
/** 回报里一行摘要的长度上限（DSH 的 notice 摘要最多 120 字）。 */
const MAX_SUMMARY = 120
/** 新会话空闲多久才算停下来（排队的下一轮紧接着开始时不报）。 */
const SETTLE_MS = 400
/** 开一个新会话最多等多久（新建工作树要跑 git）。 */
const START_TIMEOUT_MS = 120_000
/** 开会话失败以后，最多等官方工作树服务的归档清理多久（超过就按工作树留着说）。 */
const CLEANUP_WAIT_MS = 20_000
/** 连续由子会话通知自动唤醒父会话的默认上限。 */
const DEFAULT_AUTO_WAKE_LIMIT = 10
/** 待处理提议卡默认保留天数。 */
const DEFAULT_PROPOSAL_EXPIRY_DAYS = 7

/** 深冻结一条消息，交给 Agent 的消息不再被改。 */
function freeze(value) {
  if (typeof value === 'object' && value !== null) {
    for (const item of Object.values(value)) freeze(item)
    Object.freeze(value)
  }
  return value
}

/** 消息里的文字。 */
function textOfContent(content) {
  return Array.isArray(content) ? content.filter(block => block?.type === 'text').map(block => block.text).join('\n') : ''
}

/** 宿主出错时给网页的代码。 */
class CardError extends Error {
  constructor(code, status = 400) {
    super(code)
    this.code = code
    this.status = status
  }
}

/** 开会话中途失败：原因，加上新建以后没能删掉的工作树（有的话）。 */
class StartError extends Error {
  constructor(cause, worktree) {
    super(cause instanceof Error ? cause.message : String(cause), { cause })
    this.worktree = worktree
  }
}

/**
 * 等一个结果，最多等 ms 毫秒；超时给 fallback。
 * @param {Promise<unknown>} promise 要等的。
 * @param {number} ms 毫秒。
 * @param {unknown} fallback 超时给的值。
 * @returns {Promise<unknown>} 结果或 fallback。
 */
async function within(promise, ms, fallback) {
  let timer
  try {
    return await Promise.race([promise, new Promise((resolve) => { timer = setTimeout(resolve, ms, fallback) })])
  } finally {
    clearTimeout(timer)
  }
}

/** 去掉值为 undefined 的字段，保证内存对象和检查点 JSON 往返一致。 */
function compactOptions(options) {
  return Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined))
}

/**
 * 注册 session-cards 行：提示词段、propose_session 工具、workbenchSessionCards
 * 投影、两个卡片路由、关联会话的只读路由与设置路由、新会话的观察和回报。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文。
 * @param {{locale?: 'zh'|'en', autoWakeLimit?: number, proposalExpiryDays?: number}} [options] 宿主语言、连续自动唤醒上限和待处理卡保留天数。
 */
export function apply(ctx, options = {}) {
  const localeOf = () => presetLocale(ctx, options?.locale)
  const copy = () => SESSION_CARDS_HOST[localeOf()]
  const autoWakeLimit = options?.autoWakeLimit === undefined ? DEFAULT_AUTO_WAKE_LIMIT : options.autoWakeLimit
  if (!Number.isSafeInteger(autoWakeLimit) || autoWakeLimit < 1) {
    throw new Error('session-cards autoWakeLimit must be a positive integer')
  }
  const proposalExpiryDays = options?.proposalExpiryDays === undefined ? DEFAULT_PROPOSAL_EXPIRY_DAYS : options.proposalExpiryDays
  if (!Number.isSafeInteger(proposalExpiryDays) || proposalExpiryDays < 1) {
    throw new Error('session-cards proposalExpiryDays must be a positive integer')
  }
  ctx.systemPrompt.section({ name: 'workbench:session-cards', order: 2955, text: copy().prompt })
  ctx.effect(() => applySessionCardsPrefsRoutes(ctx), '@miint-sunny/dsh-workbench/session-cards: prefs route')

  ctx.inject(['sessionController', 'modelController', 'agents', 'agentPresets', 'workspaceRegistry'], async (scope) => {
    const store = createCardsStore(join(workbenchDataDir(), 'session-cards.json'))
    const projection = await scope.sessionProjections.register({
      key: PROJECTION,
      stateSchema: { parse: parseCardsState },
      init: () => cardsInit(),
      apply: cardsFold,
      wire: { viewSchema: { parse: parseCardsView }, view: state => cardsViewOf(state, { now: Date.now(), expiryDays: proposalExpiryDays }) },
      // 旧检查点未收录 PTC 子调用，须从日志重新折叠。
      stateVersion: 5,
    })
    /** 同一会话里已经放行、最终结果还没记入日志的提议。 */
    const acceptedNow = new WeakMap()
    /** 行卸载时中止尚未派发的任务，并等已发起的创建、投递和回滚结束。 */
    const parentOperations = new Set()
    /** 新会话这一阵的情况：childId → { last, reason, ended, timer }。 */
    const activity = new Map()
    /** 挂在新会话 agent.ctx 上的东西：Agent → 撤销函数（提示词段、工具限制、提问旁观）。 */
    const childRules = new Map()
    /** 这一行还开着；关掉以后在途的回报也不发。 */
    let alive = true

    /** 拿到会话的 Agent；没加载就让会话控制器加载。 */
    const agentOf = async (sessionId) => {
      const live = scope.agents.get(sessionId)
      if (live !== undefined) return live
      const resolved = await scope.sessionController.resolveAgent(sessionId)
      return 'agent' in resolved ? resolved.agent : undefined
    }

    /** 这个会话所在的工作区。 */
    const workspaceOfSession = sessionId => scope.workspaceRegistry.list().find(item => item.sessionIds.includes(sessionId))

    /** 现在能选的：工作区、预设、模型、权限、有没有工作树。 */
    const choicesOf = async (agent, { forAskStart = false } = {}) => {
      const workspaces = listWorkspaces(scope.workspaceRegistry).map(({ id, title, path }) => ({ id, title, path }))
      if (agent !== undefined && workspaceOfSession(agent.session.id) === undefined && typeof agent.session.header.cwd === 'string') {
        workspaces.push({ id: UNGROUPED, title: basename(agent.session.header.cwd), path: agent.session.header.cwd })
      }
      const presets = (await scope.agentPresets.list())
        .filter(preset => !HIDDEN_PRESETS.includes(preset.id) && (!forAskStart || preset.broken === undefined))
        .map(preset => ({ id: preset.id, ...(typeof preset.name === 'string' ? { name: preset.name } : {}) }))
      const catalog = await scope.modelController.catalog()
      const routable = new Set(catalog.routableProviders)
      const models = catalog.groups.filter(group => routable.has(group.id)).flatMap(group => group.models.map(model => ({
        provider: group.id, providerName: group.name || group.id, model: model.id, name: model.name,
        efforts: (model.reasoning?.efforts ?? []).map(effort => ({ id: effort.id, name: effort.name })),
        ...(model.reasoning?.defaultEffort === undefined ? {} : { defaultEffort: model.reasoning.defaultEffort }),
      })))
      const permissionPresets = ctx.get('permissionPresets')
      const permissions = (permissionPresets?.catalog?.().options ?? [])
        .filter(option => option.value !== 'custom')
        .map(option => ({ value: option.value, name: option.name }))
      return { workspaces, presets, models, permissions, worktree: ctx.get('worktrees') !== undefined }
    }

    /** 当前会话的选项（卡片默认和它一样）。 */
    const currentOf = (agent) => {
      const session = agent.session
      const workspace = workspaceOfSession(session.id)
      let model
      try {
        model = agent.model.current()
      } catch {
        model = undefined
      }
      let permission
      try {
        permission = ctx.get('permissionPresets')?.current?.(session)
      } catch {
        permission = undefined
      }
      return {
        workspaceId: workspace?.id ?? (typeof session.header.cwd === 'string' ? UNGROUPED : undefined),
        agentPreset: scope.agentPresets.presetForSession(session) ?? undefined,
        ...(model?.provider && model.model ? { model: { provider: model.provider, model: model.model } } : {}),
        ...(model?.reasoningEffort === undefined ? {} : { reasoningEffort: model.reasoningEffort }),
        ...(permission === undefined || permission === 'custom' ? {} : { permission }),
      }
    }

    /** 宿主日志里记一条警告。 */
    const warn = (what, error) => {
      try {
        scope.logger?.warn?.(`dsh-workbench session-cards: ${what}: ${error instanceof Error ? error.message : String(error)}`)
      } catch {
        // 作用域或日志服务也可能正在卸载，仍要收完子会话并回答原来的结果。
      }
    }

    /** 撤掉挂在这个新会话上的东西（Agent 被释放、这一行关掉、开到一半失败时）。可以重复调。 */
    const detachChild = async (agent) => {
      const disposers = childRules.get(agent)
      if (disposers === undefined) return
      childRules.delete(agent)
      await Promise.all(disposers.reverse().map(async dispose => {
        try {
          await dispose()
        } catch (error) {
          warn(`could not detach ${agent.id}`, error)
        }
      }))
    }

    /**
     * 给新会话挂上它的规矩：提示词段、藏掉 propose_session、看着它的提问；撤销函数都记在 childRules。
     * 可以重复调；这一行关掉以后不再挂。
     */
    const attachChild = (agent) => {
      if (!alive || agent === undefined || childRules.has(agent) || store.linkOf(agent.id) === undefined) return
      const disposers = []
      childRules.set(agent, disposers)
      try {
        // 同名的作用域段盖住全局的「提议新会话」说明：新会话只看到它自己的规矩。
        disposers.push(agent.ctx.systemPrompt.section({ name: 'workbench:session-cards', order: 2955, text: copy().childPrompt }))
      } catch (error) {
        warn(`could not add the prompt section to ${agent.id}`, error)
      }
      try {
        disposers.push(agent.ctx.tools.restrict({ deny: [PROPOSE_TOOL] }))
      } catch {
        // 这个预设本来就看不到全局工具；工具里还有一道检查。
      }
      // 提问（等待回答、审批、计划审阅）在宿主上就是这一条 waterfall：只旁观，交给下一个处理。
      disposers.push(agent.ctx.on('user-questions/request', async (request, next) => {
        const kinds = (request?.questions ?? []).map(question => question?.intent?.kind)
        const state = kinds.includes('approval') ? 'approval' : kinds.includes('plan-review') ? 'plan' : 'waiting'
        const entry = activityOf(agent.id)
        // 同轮下一次提问可能没有新的用户消息。只去重仍在处理的同一请求。
        const key = request.wait?.callId ?? request
        if (entry.waiting === state && (state === 'approval' || entry.question === key)) return next()
        entry.reportedAt = Date.now()
        entry.waiting = state
        entry.question = key
        queueMicrotask(() => { void reportChild(agent.id, state) })
        try {
          return await next()
        } finally {
          if (entry.question === key) {
            entry.question = undefined
            if (entry.waiting === state) entry.waiting = undefined
          }
        }
      }, { prepend: true }))
      // 工具和命令的权限审批走独立的 approval/request 瀑布，也只旁观并继续交给后续处理者。
      disposers.push(agent.ctx.on('approval/request', (_request, next) => {
        const entry = activityOf(agent.id)
        entry.reportedAt = Date.now()
        if (entry.waiting !== 'approval') {
          entry.waiting = 'approval'
          activity.set(agent.id, entry)
          queueMicrotask(() => { void reportChild(agent.id, 'approval') })
        }
        return next()
      }))
    }

    /** 子会话活动的默认值；等待状态和本轮是否由用户亲手发起都放在内存里。 */
    const activityOf = childId => {
      const current = activity.get(childId)
      if (current !== undefined) return current
      const entry = {
        last: '', reason: undefined, ended: false, timer: undefined, waiting: undefined,
        userTurn: false, turnMessageSeen: false, autoPromptPending: false, reportedAt: 0,
      }
      activity.set(childId, entry)
      return entry
    }

    const pendingEvents = id => (ctx.get('typertGateway')?.getPendingRemoteEvents() ?? [])
      .filter(event => String(event.agentId) === id)

    /** 控制器读取失败时只用已加载的 Agent 和网关的即时状态。 */
    const stateOf = async id => {
      try {
        return await scope.sessionController.state({ sessionId: id }, new AbortController().signal)
      } catch (error) {
        warn(`could not read state of ${id}`, error)
        const agent = scope.agents.get(id)
        if (!agent) return undefined
        return {
          running: agent.status === 'running',
          queue: [...agent.inbox.nextTurn, ...agent.inbox.nextStep],
          pendingInput: pendingEvents(id).map(item => item.event === 'approval/request' ? 'approval' : 'other'),
        }
      }
    }

    const familyRunning = async parentId => {
      for (const link of store.childrenOf(parentId)) {
        const state = await stateOf(link.childId)
        if (state?.running && state.pendingInput.length === 0) return true
      }
      return false
    }

    /** 异步读取状态期间可能有新输入进入收件箱或网关。 */
    const parentHasPendingInput = parent => parent.inbox.nextTurn.length > 0
      || parent.inbox.nextStep.length > 0 || pendingEvents(parent.id).length > 0

    /** 合并所有异步状态读取后，在发送通知的同步代码段内复核最新条件。 */
    const canDeliverNotices = (parentId, parent, notices, mode) => {
      if (!alive || parent.id !== parentId || notices.length === 0) return false
      if (notices.some(notice => {
        const link = store.linkOf(notice.childId)
        return link === undefined || !parentAcceptsNotice(parent, link)
      })) return false
      if (mode === 'user') return true
      if (parent.status === 'running' || parentHasPendingInput(parent)) return false
      if (store.wakeupCount(parentId) >= autoWakeLimit) return false
      const lastReason = store.wakeupReason(parentId)
      if (lastReason === 'error' || lastReason === 'stopped') return false
      for (const link of store.childrenOf(parentId)) {
        const child = scope.agents.get(link.childId)
        if (child === undefined || child.status !== 'running') continue
        if (!pendingEvents(child.id).length) return false
      }
      return !notices.some(notice => notice.userTurn)
    }

    /** 父会话是否已经关闭，或这张卡已经被用户关闭。 */
    const parentAcceptsNotice = (parent, link) => {
      if (scope.workspaceRegistry.archivedSessionIds?.includes(link.parentId)) return false
      try {
        const card = projection.stateOf(parent.session).cards.find(item => item.id === link.cardId)
        return card === undefined || card.state === 'started'
      } catch {
        return true
      }
    }

    /** 只把父会话上一轮的用户停止和错误记作抑制原因；其他中断由下一条通知正常唤醒。 */
    const parentEndReasonOf = reason => {
      if (reason?.kind === 'error') return 'error'
      if (reason?.kind === 'aborted' && reason.reason?.kind === 'user') return 'stopped'
      return undefined
    }

    /** 把一个或多个待交付通知合成一条来源可追溯的消息。 */
    const messageOfNotices = (notices, id) => {
      const text = copy()
      const reports = notices.map(notice => ({
        senderSessionId: notice.childId, cardId: notice.cardId, state: notice.state, last: notice.last,
        title: notice.title,
      }))
      const first = notices[0]
      const source = {
        kind: REPORT_SOURCE, form: 'notice',
        summary: notices.length === 1
          ? fillCopy(text.reportSummary, { title: first.title, state: text.states[first.state] }).slice(0, MAX_SUMMARY)
          : `${notices.length} ${localeOf() === 'zh' ? '个新会话回报' : 'new session reports'}`,
        senderSessionId: first.childId, cardId: first.cardId, state: first.state, last: first.last,
        ...(notices.length === 1 ? {} : { reports }),
      }
      const content = notices.length === 1
        ? fillCopy(text.report, { title: first.title, state: text.states[first.state], last: first.last === '' ? text.noLast : first.last })
        : notices.map(notice => fillCopy(text.report, {
          title: notice.title, state: text.states[notice.state], last: notice.last === '' ? text.noLast : notice.last,
        })).join('\n')
      return freeze({ id, role: 'user', source: { ...source, notificationId: id }, content: [{ type: 'text', text: content }] })
    }

    /** 检查带着同一持久消息 ID 的通知是否已经进入父会话队列或会话记录。 */
    const noticeWasDelivered = (parent, parentState, notificationId) => {
      if ((parentState.queue ?? []).some(item => item.id === notificationId)) return true
      try {
        return (parent.session.snapshotEvents?.() ?? []).some(event => event.type === 'user/message'
          && (event.data?.id === notificationId || event.data?.message?.id === notificationId))
      } catch {
        return false
      }
    }

    /** 交付一批通知；自动唤醒需满足全部条件，用户发消息时静默注入下一步。 */
    const deliverNotices = async (parentId, mode = 'automatic') => {
      if (!alive) return
      const pending = store.pendingNotices(parentId)
      if (pending.length === 0) return
      const parent = await agentOf(parentId)
      if (!alive || parent === undefined) return
      const notices = pending.filter(notice => {
        const link = store.linkOf(notice.childId)
        return link !== undefined && parentAcceptsNotice(parent, link)
      })
      if (notices.length === 0) return
      const deliveryIds = new Set(notices.map(notice => notice.deliveryId).filter(Boolean))
      const recovering = deliveryIds.size === 1 && notices.every(notice => notice.deliveryId !== undefined)
      const notificationId = recovering ? [...deliveryIds][0] : randomUUID()
      store.prepareNoticeDelivery(parentId, notices, notificationId)
      const deliveryNotices = notices.map(notice => ({ ...notice, deliveryId: notificationId }))
      const message = assertWritableSource(messageOfNotices(notices, notificationId))
      const parentState = await stateOf(parent.id)
      if (!parentState) return
      if (recovering && noticeWasDelivered(parent, parentState, notificationId)) {
        store.markNoticesDelivered(parentId, deliveryNotices)
        if (mode === 'user') store.resetWakeup(parentId, 'user')
        else store.incrementWakeup(parentId)
        return
      }
      if (mode === 'user') {
        try {
          if (!canDeliverNotices(parentId, parent, notices, mode)) return
          parent.inject(assertWritableSource(message))
          store.markNoticesDelivered(parentId, deliveryNotices)
          store.resetWakeup(parentId, 'user')
        } catch (error) {
          warn(`could not deliver notices to ${parentId}`, error)
        }
        return
      }
      if (parentState.running === true || (parentState.queue?.length ?? 0) > 0 || (parentState.pendingInput?.length ?? 0) > 0) return
      if (await familyRunning(parentId)) return
      if (notices.some(notice => notice.userTurn)) return
      const wakeup = store.wakeupCount(parentId)
      if (wakeup >= autoWakeLimit) return
      const lastReason = store.wakeupReason(parentId)
      if (lastReason === 'error' || lastReason === 'stopped') return
      try {
        if (!canDeliverNotices(parentId, parent, notices, mode)) return
        parent.followup(assertWritableSource(message))
        store.markNoticesDelivered(parentId, deliveryNotices)
        store.incrementWakeup(parentId)
      } catch (error) {
        warn(`could not wake ${parentId}`, error)
      }
    }

    const wakeInFlight = new Map()
    const scheduleDelivery = (parentId, mode = 'automatic') => {
      const previous = wakeInFlight.get(parentId) ?? Promise.resolve()
      const next = previous.then(() => deliverNotices(parentId, mode))
        .catch(error => warn(`could not process notices for ${parentId}`, error))
        .finally(() => { if (wakeInFlight.get(parentId) === next) wakeInFlight.delete(parentId) })
      wakeInFlight.set(parentId, next)
      return next
    }

    // 每个子会话只保留最新回报。Agent 释放后，已经结束的一轮仍要写完。
    const pendingReports = new Map()
    const persistReport = (childId, report) => {
      if (!alive || pendingReports.get(childId) !== report) return
      const { parentId, notice, version } = report
      let saved
      try {
        saved = store.addNotice(parentId, childId, notice, version)
      } catch (error) {
        report.failures++
        // 短暂冲突从 50 毫秒开始重试，持续失败时最多每 5 秒重试一次。
        report.timer = setTimeout(() => persistReport(childId, report), Math.min(5000, 50 * 2 ** (report.failures - 1)))
        if (report.failures === 6) {
          warn(`could not persist report ${childId}`, error)
          const parent = scope.agents.get(parentId)
          if (parent) {
            try {
              appendPluginRecord(parent.session, CARD_RECORD, { cardId: notice.cardId, childId, action: 'report-delayed' })
            } catch (recordError) {
              warn('could not record delayed report', recordError)
            }
          }
        }
        return
      }
      pendingReports.delete(childId)
      if (saved) return scheduleDelivery(parentId)
    }

    const reportChild = (childId, state, entry = activity.get(childId)) => {
      if (!alive || !entry) return
      const link = store.linkOf(childId)
      if (link === undefined) return
      const last = (entry.last ?? '').replace(/\s+/gu, ' ').trim().slice(0, MAX_REPORT_LAST)
      const notice = {
        cardId: link.cardId, title: link.title, state, last,
        userTurn: entry.userTurn === true, reportedAt: entry.reportedAt ?? Date.now(),
      }
      const previous = pendingReports.get(childId)
      if (previous && previous.notice.reportedAt > notice.reportedAt) return
      clearTimeout(previous?.timer)
      const report = { parentId: link.parentId, notice, version: store.noticeVersionOf(link.parentId, childId), failures: 0 }
      pendingReports.set(childId, report)
      return persistReport(childId, report)
    }

    /** 审批审计事件先于审批瀑布发出；只有控制器确认仍在等待时才补报。 */
    const reportPendingApproval = async childId => {
      if (!alive) return
      const child = await agentOf(childId)
      if (child === undefined) return
      const state = await stateOf(child.id)
      if (!state?.pendingInput.includes('approval')) return
      const entry = activityOf(childId)
      if (entry.waiting === 'approval') return
      entry.waiting = 'approval'
      entry.reportedAt = Date.now()
      activity.set(childId, entry)
      await reportChild(childId, 'approval')
    }

    // 最终工具结果落盘后，投影接管这次提议；被拦下或取消的调用也应释放名额。
    scope.on('session/disposed', session => { acceptedNow.delete(session) })
    scope.on('session/event', (session, event) => {
      if (event.type === 'tool/result') {
        const message = event.data?.message
        releaseAccepted(session, message?.toolCallId ?? message?.source?.callId, event.data?.turn)
      } else if (event.type === 'tool/ptc-dispatch' && event.data?.name === PROPOSE_TOOL) {
        releaseAccepted(session, event.data.subCallId, projection.stateOf(session).lastTurn)
      } else if (event.type === 'turn/end' && acceptedNow.get(session)?.[0]?.turn === event.data?.turn) {
        acceptedNow.delete(session)
      }
      if (!['turn/start', 'turn/end', 'user/message', 'tool/result', 'assistant/message', 'approval/asked', 'approval/decided'].includes(event.type)) return
      const role = store.roleOf(session.id)
      if (role !== 'child') {
        if (['turn/start', 'turn/end', 'user/message', 'tool/result'].includes(event.type)) scheduleExpiry(session)
        if (role !== 'parent') return
        if (event.type === 'turn/end') {
          store.setWakeupReason(session.id, parentEndReasonOf(event.data?.reason))
          void scheduleDelivery(session.id)
        } else if (event.type === 'user/message' && event.data?.source?.kind === 'user') {
          store.resetWakeup(session.id, 'user')
          void scheduleDelivery(session.id, 'user')
        }
        return
      }
      // 记录新会话最后一句以及这一轮怎么结束，供停下来时回报。
      const entry = activityOf(session.id)
      if (event.type === 'approval/asked') {
        setTimeout(() => { void reportPendingApproval(session.id) }, 0)
      }
      if (event.type === 'approval/decided' && entry.waiting === 'approval') entry.waiting = undefined
      if (event.type === 'assistant/message') {
        const text = textOfContent(event.data?.message?.content).trim()
        if (text !== '') entry.last = text
      } else if (event.type === 'turn/end') {
        entry.reason = cardTurnOutcome(event.data?.reason)
        entry.ended = true
        entry.reportedAt = Number.isFinite(event.time) ? event.time : Date.now()
      } else if (event.type === 'turn/start' || event.type === 'user/message') {
        entry.waiting = undefined
        if (event.type === 'user/message' && !entry.turnMessageSeen) {
          entry.turnMessageSeen = true
          entry.userTurn = entry.autoPromptPending ? false : event.data?.source?.kind === 'user'
          entry.autoPromptPending = false
        }
      }
      if (event.type === 'turn/start') {
        entry.userTurn = false
        entry.turnMessageSeen = false
      }
      activity.set(session.id, entry)
    })
    // 新会话停下来：空闲一小会儿还空闲，并且这期间有一轮结束了，才回报。
    scope.on('agent/status', ({ agent, status }) => {
      const role = store.roleOf(agent.id)
      if (role === 'parent' && status === 'idle') void scheduleDelivery(agent.id)
      if (role !== 'child') return
      const entry = activityOf(agent.id)
      clearTimeout(entry.timer)
      if (status === 'running') entry.waiting = undefined
      if (status !== 'idle') return
      entry.timer = setTimeout(() => {
        if (agent.status !== 'idle' || !entry.ended) return
        if (activity.has(agent.id) && activity.get(agent.id) !== entry) return
        entry.ended = false
        void reportChild(agent.id, entry.reason, entry)
      }, SETTLE_MS)
    })
    // 同一会话发布事件时禁止重入写入。等这批事件发布完，再从最新投影判断过期。
    const expiring = new WeakSet()
    const scheduleExpiry = session => {
      if (expiring.has(session)) return
      expiring.add(session)
      queueMicrotask(() => {
        expiring.delete(session)
        if (alive && scope.agents.get(session.id)?.session === session) expirePendingCards(session)
      })
    }
    scope.effect(() => () => {
      for (const entry of activity.values()) clearTimeout(entry.timer)
      for (const report of pendingReports.values()) clearTimeout(report.timer)
      pendingReports.clear()
    }, 'session-cards report timers')

    /**
     * 新建过工作树的会话归档以后，等官方工作树服务的归档清理（rc.3：归档时清理这个会话自己建的、
     * 干净的、没有别的会话在用的工作树，分支留着；设了归档时保留就不清理）。
     * @param {object} session 归档的新会话。
     * @returns {Promise<boolean>} 工作树删掉了。
     */
    const worktreeRemoved = async (session) => {
      try {
        const worktrees = ctx.get('worktrees')
        if (typeof worktrees?.cleanupOf !== 'function') return false
        const attempt = await worktrees.cleanupOf(session.id, null)
        if (attempt === null || attempt === undefined) return false
        if (attempt.status !== 'scheduled') return attempt.status === 'removed'
        const settled = await within(worktrees.cleanupOf(session.id, attempt.revision), CLEANUP_WAIT_MS, null)
        return settled?.status === 'removed'
      } catch (error) {
        warn('could not read the worktree cleanup', error)
        return false
      }
    }

    /**
     * 开新会话：创建、设模型和推理等级、权限、需要时新建工作树、把说明作为第一条消息发出。
     * 中途失败：从存档里删掉它、撤掉挂上的规矩、归档（停下它在做的事）；新建过的工作树交给官方
     * 归档清理，删不掉就在抛出的 StartError 里带上工作树的位置。卡片留着可以重试。
     */
    const startChild = async (parent, card, chosen, operation, beforePrompt) => {
      const { signal } = operation
      requireLiveParent(parent, signal)
      const workspaceRegistry = scope.workspaceRegistry
      const created = await scope.sessionController.create(chosen.workspaceId === UNGROUPED
        ? { cwd: parent.session.header.cwd, agentPreset: chosen.agentPreset }
        : { workspaceId: chosen.workspaceId, agentPreset: chosen.agentPreset })
      const childId = created.sessionId
      let child
      let worktree
      try {
        requireLiveParent(parent, signal)
        store.addChild(childId, { parentId: parent.session.id, cardId: card.id, title: card.title, startedAt: Date.now() })
        child = await agentOf(childId)
        if (child === undefined) throw new Error('new session did not start')
        attachChild(child)
        activityOf(childId).autoPromptPending = true
        // sessionController.selectModel 还会保存 DSH 默认值。新会话只在自己的日志中记录选择。
        const llm = ctx.get('llm')
        const selected = compactOptions({ ...chosen.model, reasoningEffort: chosen.reasoningEffort })
        if (!await llm.isModelInCatalog(selected.provider, selected.model)) throw new Error('model unavailable')
        await llm.resolveCallConfig(selected)
        requireLiveParent(parent, signal)
        child.model.select(selected)
        if (chosen.permission !== undefined) {
          const permissions = ctx.get('permissionPresets')
          if (permissions === undefined) throw new Error('permission presets unavailable')
          permissions.set(child.session, chosen.permission)
        }
        if (chosen.worktree) {
          const worktrees = ctx.get('worktrees')
          if (worktrees === undefined) throw new Error('worktrees unavailable')
          worktree = await worktrees.create(child, {}, signal)
        }
        requireLiveParent(parent, signal)
        const actual = currentOf(child)
        if (scope.agents.get(childId) !== child || !sameSessionSettings({ ...chosen, permission: chosen.permission ?? actual.permission }, actual)) {
          throw new CardError('target-changed', 409)
        }
        beforePrompt?.()
        operation.dispatched = true
        const sent = await scope.sessionController.prompt({ requestId: `wbcard-${randomUUID()}`, sessionId: childId, mode: 'queue', content: [{ type: 'text', text: card.brief }] }, signal)
        if (sent?.accepted === false) throw new Error('first message was not accepted')
      } catch (error) {
        const forget = () => {
          try {
            store.removeChild(childId)
            return true
          } catch (storeError) {
            warn(`could not persist removal of ${childId}`, storeError)
            return false
          }
        }
        const removed = forget()
        clearTimeout(activity.get(childId)?.timer)
        activity.delete(childId)
        clearTimeout(pendingReports.get(childId)?.timer)
        pendingReports.delete(childId)
        const detached = child === undefined ? undefined : detachChild(child)
        let archived = false
        try {
          await workspaceRegistry.archiveSession(childId, { stopActivity: true })
          archived = true
        } catch (archiveError) {
          // 归档不了就留着，用户能在侧边栏看到。
          warn(`could not archive ${childId}`, archiveError)
        }
        if (!removed) forget()
        const left = worktree !== undefined && !(archived && await worktreeRemoved(child.session))
        await detached
        if (!left && error instanceof CardError && (error.code === 'card-decided' || error.code === 'target-changed')) throw error
        throw new StartError(error, left ? worktree.path : undefined)
      }
      if (card.kind !== 'ask') {
        try {
          store.setLastModel(chosen.model)
        } catch (error) {
          // 首条消息已提交；保存偏好失败不应把卡片留在可重试的状态。
          warn('could not save the last model', error)
        }
      }
      return childId
    }

    /** 模型看的工具结果：卡片 A、卡片 B 出卡、直接开，或者没能直接开、改成出卡（带原因）。 */
    const resultText = (value) => {
      const text = copy()
      const title = value?.card?.title ?? ''
      if (typeof value?.withdrawn === 'boolean') {
        return value.withdrawn
          ? fillCopy(text.withdrawSuccess, { title: value.title ?? '' })
          : fillCopy(text.withdrawNone, { title: value.title ?? '', reason: text.withdrawReasons[value.reason] ?? value.reason ?? 'unknown' })
      }
      if (value?.card?.kind === 'ask') {
        const choice = value.card.ask?.choice
        if (choice === 'new') return fillCopy(text.askStartedAuto, { title })
        if (choice === 'here') return fillCopy(text.askHereAuto, { title })
        return fillCopy(text.askPending, { title })
      }
      if (value?.card?.started !== undefined) return fillCopy(text.startedNow, { title })
      if (typeof value?.notStarted === 'string') {
        const message = fillCopy(text.notStarted, { title, reason: text.notStartedReasons[value.notStarted] ?? value.notStarted })
        return value.worktree ? `${message} ${fillCopy(text.worktreeLeft, { path: value.worktree })}` : message
      }
      return fillCopy(text.proposed, { title })
    }

    /** 模型通过 propose_session 的 withdraw 参数撤回当前会话中一张待处理的提议卡。 */
    const withdrawProposal = (agent, rawArgs) => {
      refuseNested(agent)
      if (store.linkOf(agent.session.id) !== undefined) throw new Error(copy().rejectSubagent)
      if (rawArgs.brief !== undefined || rawArgs.options !== undefined || rawArgs.ask !== undefined || rawArgs.userQuote !== undefined) {
        throw new Error('With withdraw: true, provide only title and withdraw.')
      }
      const args = withdrawArgsOf({ title: rawArgs.title })
      expirePendingCards(agent.session)
      const state = projection.stateOf(agent.session)
      const expired = new Set(expiredCardIds(state, { now: Date.now(), expiryDays: proposalExpiryDays }))
      const card = state.cards.find(item => titleKey(item.title) === titleKey(args.title))
      if (card === undefined) return { ok: true, withdrawn: false, title: args.title, reason: 'not-found' }
      const attempt = askDelivery(workbenchDataDir(), agent.session.id, card.id)
      const reason = card.state === 'pending'
        ? attempt.decision()?.reason ?? (expired.has(card.id) ? 'expired' : undefined)
        : card.state === 'dismissed' ? 'closed' : card.state
      if (reason) return { ok: true, withdrawn: false, title: card.title, reason }
      appendPluginRecord(agent.session, CARD_RECORD, { cardId: card.id, action: 'withdraw' })
      attempt.mark('withdrawn')
      return { ok: true, withdrawn: true, title: card.title }
    }

    /** 模型看的拒绝理由。 */
    const rejection = (verdict) => {
      const text = copy()
      if (verdict.code === 'child') return text.rejectChild
      if (verdict.code === 'ask-limit') return text.rejectAskLimit
      if (verdict.code === 'limit') return text.rejectLimit
      return {
        pending: text.rejectPending, started: text.rejectStarted, here: text.rejectHere,
        dismissed: text.rejectDismissed, withdrawn: text.rejectWithdrawn, expired: text.rejectExpired,
      }[verdict.state] ?? text.rejectPending
    }

    /** 已放行、日志里还没有的提议（日志里有了就不再算）。 */
    const acceptedFor = (session, state) => {
      const known = new Set(state.cards.map(card => card.id))
      return (acceptedNow.get(session) ?? []).filter(item => !known.has(item.callId) && item.turn === state.lastTurn)
    }

    /** 一次调用结束只释放自己占的名额，保留同轮仍在等待日志的调用。 */
    function releaseAccepted(session, callId, turn) {
      const list = acceptedNow.get(session)
      if (list === undefined) return
      const at = list.findIndex(item => item.turn === turn && item.callId === callId)
      if (at >= 0) list.splice(at, 1)
      if (list.length === 0) acceptedNow.delete(session)
    }

    /** 活动或动作读取时把过期卡记成同一种插件事件；不启动定时轮询。 */
    const expirePendingCards = session => {
      let state
      try {
        state = projection.stateOf(session)
      } catch (error) {
        warn(`could not read proposals for expiry in ${session.id}`, error)
        return
      }
      for (const cardId of expiredCardIds(state, { now: Date.now(), expiryDays: proposalExpiryDays })) {
        try {
          const attempt = askDelivery(workbenchDataDir(), session.id, cardId)
          const decision = attempt.decision()
          // 卡片过期后不再显示重试按钮，先用已有回执补记，保留查看会话的入口。
          if (decision?.receipt) {
            appendPluginRecord(session, CARD_RECORD, decision.receipt.record)
            attempt.clear()
          }
          if (decision) continue
          appendPluginRecord(session, CARD_RECORD, { cardId, action: 'expire' })
          attempt.mark('expired')
        } catch (error) {
          warn(`could not expire proposal ${cardId}`, error)
        }
      }
    }

    const requireLiveParent = (agent, signal) => {
      signal?.throwIfAborted()
      if (!alive || scope.agents.get(agent.id) !== agent || scope.workspaceRegistry.archivedSessionIds?.includes(agent.id)) {
        throw new DOMException('Session is no longer active', 'AbortError')
      }
    }

    const withParent = async (agent, callerSignal, run) => {
      const controller = new AbortController()
      const signal = callerSignal === undefined ? controller.signal : AbortSignal.any([controller.signal, callerSignal])
      const task = Promise.resolve().then(() => {
        requireLiveParent(agent, signal)
        return run(signal, operation)
      })
      const operation = { agent, signal, task, dispatched: false, cancel() { if (!this.dispatched) controller.abort() } }
      parentOperations.add(operation)
      try {
        return await task
      } finally {
        parentOperations.delete(operation)
      }
    }

    /** 子智能体和侧边对话不能提议。侧边对话看得到这个工具（清单要和主对话一致，见 session-scope.js），调了在这里拒绝。 */
    const refuseNested = (agent) => {
      if (subagentSession(agent.session.header)) throw new Error(copy().rejectSubagent)
      if (agent.session.header?.origin === 'side') throw new Error(copy().rejectSide)
    }

    /** 预设和模型目录不接受 signal。只中止对只读答复的等待；已发起的创建、投递和回滚要等确切结果。 */
    const readChoices = async (agent, signal, options) => {
      signal.throwIfAborted()
      const cancelled = Promise.withResolvers()
      const abort = () => cancelled.reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      try {
        return await Promise.race([choicesOf(agent, options), cancelled.promise])
      } finally {
        signal.removeEventListener('abort', abort)
      }
    }

    const blockedStart = (chosen, current) => {
      const permissions = ctx.get('permissionPresets')
      return directStartBlock(chosen, current, typeof permissions?.resolve === 'function' ? name => permissions.resolve(name) : undefined)
    }

    // 准备工作树或选择模型期间，父会话的工作区和权限仍可能改变。
    const startChecked = async (agent, card, chosen, operation, blockedBy, dispatch) => {
      // 插话在下一步才写入 user/message。只拦截自动新建，用户点击卡片时由 dispatch 核对决定。
      const hasSteering = () => !dispatch && agent.inbox.nextStep.some(message => message.source?.kind === 'user')
      if (hasSteering()) return { notStarted: 'quote' }
      const beforePrompt = () => {
        const reason = hasSteering() ? 'quote' : blockedBy(currentOf(agent))
        if (reason !== undefined) throw new CardError(reason)
        dispatch?.()
      }
      try {
        const childId = await startChild(agent, card, chosen, operation, beforePrompt)
        return { childId, options: chosen }
      } catch (error) {
        if (!dispatch && error instanceof CardError && error.code === 'target-changed') return { notStarted: 'options' }
        if (error instanceof StartError && error.cause instanceof CardError) {
          if (!error.worktree) return { notStarted: error.cause.code }
          if (error.cause.code === 'quote') return { notStarted: 'quote', worktree: error.worktree }
        }
        throw error
      }
    }

    /** 用户没改过选项的 A：原样沿用当前会话。先核对一次，准备完成后、实际投递首条消息前再核对当时的父会话。 */
    const startAskChild = (agent, card, callId, callerSignal, dispatch, expectedCurrent) => withParent(agent, callerSignal, async (signal, operation) => {
      const choices = await readChoices(agent, signal, { forAskStart: true })
      requireLiveParent(agent, signal)
      const current = currentOf(agent)
      if (expectedCurrent !== undefined && !sameSessionSettings(expectedCurrent, current)) return { notStarted: 'target-changed' }
      let chosen
      try {
        chosen = compactOptions(validateStartOptions(cardDefaults({ current, choices }), choices))
        // 未选等级时让模型按自己的默认值运行，不把选择器显示的默认等级写成显式设置。
        if (current.reasoningEffort === undefined) delete chosen.reasoningEffort
      } catch (error) {
        if (error?.code === 'invalid-options') {
          const field = error.field
          return { notStarted: field === 'workspace' || field === 'permission' ? field : 'options' }
        }
        throw error
      }
      const blockedBy = parent => {
        if (expectedCurrent !== undefined && !sameSessionSettings(expectedCurrent, parent)) return 'target-changed'
        if (chosen.agentPreset !== parent.agentPreset || chosen.model.provider !== parent.model?.provider
          || chosen.model.model !== parent.model?.model || chosen.reasoningEffort !== parent.reasoningEffort) return 'options'
        if (chosen.permission !== parent.permission) return 'permission'
        return blockedStart(chosen, parent)
      }
      const notStarted = blockedBy(current)
      if (notStarted !== undefined) return { notStarted }
      return startChecked(agent, { ...card, kind: 'ask', id: callId }, chosen, operation, blockedBy, dispatch)
    })

    /** 执行卡片 A（ask: true）：按设置直接开、在当前会话处理，或立即返回轮末待处理卡。 */
    const runAskProposal = async (agent, args, exec, state) => {
      const { ownSession } = readOwnSessionPrefs(workbenchDataDir())
      const card = { title: args.title, brief: args.brief }
      if (ownSession === 'always-new' && state.turnSource !== 'user') {
        return { ok: true, card: { ...card, options: {}, kind: 'ask' }, notStarted: 'automatic' }
      }
      if (ownSession === 'always-new') {
        const started = await startAskChild(agent, card, exec.callId, exec.signal)
        if (started.childId !== undefined) {
          return { ok: true, card: { ...card, options: started.options, kind: 'ask', ask: { choice: 'new', auto: 'setting' }, started } }
        }
        return { ok: true, card: { ...card, options: {}, kind: 'ask' } }
      }
      if (ownSession === 'always-here') return withParent(agent, exec.signal, async signal => {
        let choices
        try {
          choices = await readChoices(agent, signal)
        } catch (error) {
          requireLiveParent(agent, signal)
          warn('could not read the own-session options', error)
        }
        requireLiveParent(agent, signal)
        let options = {}
        try {
          options = compactOptions(cardDefaults({ current: currentOf(agent), choices }))
        } catch (error) {
          // 没有子会话需要创建；即使连当前工作区也取不到，仍保留设置结果。
          warn('could not read the current session options', error)
        }
        return { ok: true, card: { ...card, options, kind: 'ask', ask: { choice: 'here', auto: 'setting' } } }
      })
      requireLiveParent(agent, exec.signal)
      return { ok: true, card: { ...card, options: {}, kind: 'ask' } }
    }

    scope.effect(() => scope.tools.register(defineTool({
      name: PROPOSE_TOOL,
      description: copy().toolDescription,
      parameters: {
        title: { type: 'string', required: true, description: copy().title },
        brief: { type: 'string', description: copy().brief },
        withdraw: { type: 'boolean', description: copy().withdrawParam },
        ask: { type: 'boolean', description: copy().askParam },
        options: {
          type: 'object',
          description: copy().options,
          additionalProperties: false,
          properties: {
            workspace: { type: 'string', description: copy().workspace },
            worktree: { type: 'boolean', description: copy().worktree },
            agentPreset: { type: 'string', description: copy().agentPreset },
            model: { type: 'string', description: copy().model },
            reasoningEffort: { type: 'string', description: copy().reasoningEffort },
            permission: { type: 'string', description: copy().permission },
          },
        },
        userQuote: { type: 'string', description: copy().userQuote },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: resultText(value) }],
        presentationMeta: (_args, value) => value,
      },
      async execute(rawArgs, exec) {
        const agent = exec.agent
        if (agent === undefined) throw new Error('propose_session needs a session')
        if (rawArgs?.withdraw !== undefined && typeof rawArgs.withdraw !== 'boolean') throw new Error('propose_session withdraw must be true or false')
        if (rawArgs?.withdraw === true) return withdrawProposal(agent, rawArgs)
        let args
        try {
          args = proposalArgsOf(rawArgs)
        } catch (error) {
          if (error?.code === 'ask-args') throw new Error(copy().rejectAskArgs, { cause: error })
          throw error
        }
        refuseNested(agent)
        expirePendingCards(agent.session)
        const state = projection.stateOf(agent.session)
        const accepted = acceptedFor(agent.session, state)
        const verdict = checkProposal({
          cards: state.cards, turn: state.lastTurn, title: args.title,
          isChild: store.linkOf(agent.session.id) !== undefined, ask: args.ask === true, accepted,
        })
        if (!verdict.ok) throw new Error(rejection(verdict))
        // 在第一个 await 之前占住名额：同一步里并行的几次调用不会一起越过一轮一问／三张的上限。
        accepted.push({ callId: exec.callId, turn: state.lastTurn, key: titleKey(args.title), ask: args.ask === true })
        acceptedNow.set(agent.session, accepted)
        try {
          if (args.ask === true) return await runAskProposal(agent, args, exec, state)
          return await withParent(agent, exec.signal, async (signal, operation) => {
            const choices = await readChoices(agent, signal)
            requireLiveParent(agent, signal)
            const proposed = resolveProposedOptions(args.options, choices)
            const card = { title: args.title, brief: args.brief, options: proposed }
            if (args.userQuote === undefined) return { ok: true, card }
            if (state.turnSource !== 'user') return { ok: true, card, notStarted: 'automatic' }
            // 直接开：用户这一轮亲口要求另开会话，并且不越过当前会话（工作区相同、权限不更高，
            // 按当前会话实际的权限比）。不满足的照样出卡（选项照模型给的），等用户点「新建会话」。
            const requested = () => {
              const latest = projection.stateOf(agent.session)
              return latest.lastTurn === state.lastTurn && quoteFromUser(args.userQuote, latest.turnText)
            }
            if (!requested()) return { ok: true, card, notStarted: 'quote' }
            const current = currentOf(agent)
            let chosen
            try {
              chosen = compactOptions(validateStartOptions(cardDefaults({ proposed, current, lastModel: store.lastModel(), choices }), choices))
            } catch (error) {
              if (error?.code === 'invalid-options') return { ok: true, card, notStarted: 'options' }
              throw error
            }
            const blocked = blockedStart(chosen, current)
            if (blocked !== undefined) return { ok: true, card, notStarted: blocked }
            const started = await startChecked(agent, { ...card, id: exec.callId }, chosen, operation, parent => requested() ? blockedStart(chosen, parent) : 'quote')
            return started.notStarted ? { ok: true, card, ...started } : { ok: true, card: { ...card, started } }
          })
        } catch (error) {
          releaseAccepted(agent.session, exec.callId, state.lastTurn)
          if (error instanceof StartError && error.worktree !== undefined) throw new Error(`${error.message} ${fillCopy(copy().worktreeLeft, { path: error.worktree })}`, { cause: error })
          throw error
        }
      },
      presentCall: args => ({ card: 'generic', title: PROPOSE_TOOL, kind: 'other', rawInput: typeof args?.title === 'string' ? args.title : '' }),
    })), 'session-cards tool')

    // 行重载时也给已加载的新会话恢复限制，停用时撤掉这些会话上的登记。
    scope.effect(() => async () => {
      alive = false
      const operations = [...parentOperations]
      for (const operation of operations) operation.cancel()
      await Promise.allSettled([...operations.map(operation => operation.task), ...[...childRules.keys()].map(detachChild)])
    }, 'session-cards child rules')
    scope.on('agent/created', ({ agent }) => { attachChild(agent) })
    scope.on('agent/disposed', ({ agent }) => {
      // 已排定的最终回报持有本次活动的快照，替换后的 Agent 从空状态开始。
      activity.delete(agent.id)
      for (const operation of parentOperations) if (operation.agent === agent) operation.cancel()
      return detachChild(agent)
    })
    scope.on('workspace/session-archived', ({ sessionId }) => {
      for (const operation of parentOperations) if (operation.agent.id === sessionId) operation.cancel()
    })
    for (const entry of scope.agents.list()) attachChild(scope.agents.get(entry.id))
    for (const parentId of store.pendingParentIds()) void scheduleDelivery(parentId)

    /** 网页送来的会话 id。 */
    const sessionIdOf = (value) => {
      if (typeof value !== 'string' || !SESSION_ID.test(value)) throw new CardError('invalid-session')
      return value
    }

    /** 校验 ask 卡片允许的动作与「记住选择」配对，普通卡片不允许带 remember。 */
    const parseCardRemember = (card, body) => {
      if (card.kind !== 'ask') {
        if (body.remember !== undefined) throw new CardError('invalid-input')
        return undefined
      }
      if (body.verb !== 'start' && body.verb !== 'here') throw new CardError('invalid-input')
      if (body.remember === undefined) return undefined
      if (body.verb === 'start' && body.remember !== 'always-new') throw new CardError('invalid-input')
      if (body.verb === 'here' && body.remember !== 'always-here') throw new CardError('invalid-input')
      return body.remember
    }

    /** 网页显式选定的配置可与父会话不同。页面刷新不应取消已提交的创建。 */
    const startWithOptions = (parent, card, options, dispatch) => withParent(parent, AbortSignal.timeout(START_TIMEOUT_MS), async (signal, operation) => {
      let chosen
      try {
        chosen = compactOptions(validateStartOptions(options, await readChoices(parent, signal)))
      } catch (error) {
        if (error?.code === 'invalid-options') return { invalid: json({ ok: false, error: { code: 'invalid-options', field: error.field } }, 400) }
        throw error
      }
      const childId = await startChild(parent, card, chosen, operation, dispatch)
      return { childId, options: chosen }
    })

    /** 两类卡片在发出消息前都要同步核对决定和期限。投递后只允许补记回执。 */
    const handleAction = async (parent, card, body, remember, signal, attempt) => {
      const delivered = attempt.read()
      if (delivered !== undefined) return recordDelivery(parent, attempt, delivered, body.verb)
      const requirePending = () => {
        const state = projection.stateOf(parent.session)
        const latest = cardsViewOf(state, { now: Date.now(), expiryDays: proposalExpiryDays }).cards.find(item => item.id === card.id)
        if (latest?.state !== 'pending' || attempt.decision()) throw new CardError('card-decided', 409)
      }
      const dispatch = () => {
        requirePending()
        attempt.mark('sending')
      }
      requirePending()
      if (body.verb === 'dismiss') {
        appendPluginRecord(parent.session, CARD_RECORD, { cardId: card.id, action: 'dismiss' })
        return json({ ok: true })
      }
      const inherits = body.verb === 'start' && card.kind === 'ask' && body.options === undefined
      if (inherits && body.expectedCurrent !== undefined && !sameSessionSettings(body.expectedCurrent, currentOf(parent))) {
        throw new CardError('target-changed', 409)
      }
      let notSaved = false
      if (remember !== undefined) {
        try {
          writeOwnSessionPrefs(workbenchDataDir(), { ownSession: remember })
        } catch (error) {
          warn('could not save the own-session preference', error)
          notSaved = true
        }
      }
      const record = { cardId: card.id, action: body.verb, ...(remember === undefined ? {} : { remember }) }
      if (body.verb === 'here') {
        dispatch()
        await sendHerePrompt(parent, card, body, signal)
      } else if (body.verb === 'start') {
        const started = inherits
          ? await startAskChild(parent, card, card.id, AbortSignal.timeout(START_TIMEOUT_MS), dispatch, body.expectedCurrent)
          : await startWithOptions(parent, card, body.options, dispatch)
        if (started.invalid !== undefined) return started.invalid
        if (started.notStarted === 'target-changed') throw new CardError('target-changed', 409)
        if (started.notStarted !== undefined) {
          return json({ ok: false, error: { code: 'ask-not-inheritable', reason: started.notStarted } }, 409)
        }
        record.childId = started.childId
        record.options = started.options
      } else throw new CardError('invalid-input')
      return recordDelivery(parent, attempt, { sessionId: parent.session.id, record, notSaved })
    }

    /** 以用户的名义向父会话发「在当前会话处理」这一句；只认中英固定写法，别的照宿主语言。 */
    const sendHerePrompt = async (parent, card, body, signal) => {
      const allowed = Object.values(SESSION_CARDS_HOST).map(text => fillCopy(text.here, { title: card.title }))
      const words = allowed.includes(body.text) ? body.text : fillCopy(copy().here, { title: card.title })
      const sent = await scope.sessionController.prompt({ requestId: `wbcard-${randomUUID()}`, sessionId: parent.session.id, mode: 'queue', content: [{ type: 'text', text: words }] }, signal)
      if (sent?.accepted === false) throw new CardError('send-failed', 409)
    }

    scope.effect(() => scope.connection.fetch.register({
      path: '/api/dsh-workbench.session-cards.context',
      methods: ['GET'],
      requestBody: 'buffered',
      async fetch(request) {
        try {
          const query = new URL(request.url).searchParams
          const agent = await agentOf(sessionIdOf(query.get('sessionId')))
          if (agent === undefined) throw new CardError('session-unavailable', 404)
          const choices = await choicesOf(agent)
          return json({ ok: true, value: { current: currentOf(agent), lastModel: store.lastModel() ?? null, choices } })
        } catch (error) {
          return json({ ok: false, error: { code: error instanceof CardError ? error.code : 'context-failed' } }, error instanceof CardError ? error.status : 500)
        }
      },
    }), 'session-cards context route')

    // 关联会话清单：网页端的会话面板、「来自」行和侧边栏读这份父子记录。只读，不改放行和唤醒。
    scope.effect(() => scope.connection.fetch.register({
      path: '/api/dsh-workbench.session-cards.links',
      methods: ['GET'],
      requestBody: 'buffered',
      async fetch() {
        try {
          return json({ ok: true, value: { links: store.links() } })
        } catch (error) {
          warn('links', error)
          return json({ ok: false, error: { code: 'links-failed' } }, 500)
        }
      },
    }), 'session-cards links route')

    /** 已被 DSH 接受的动作只补记，不再投递；重试须返回第一次的选择及偏好保存结果。 */
    const recordDelivery = (parent, attempt, receipt, retryVerb) => {
      try {
        // 投递期间父会话可能重新加载；记录应写进现在的会话实例。
        const session = scope.agents.get(parent.id)?.session ?? parent.session
        appendPluginRecord(session, CARD_RECORD, receipt.record)
      } catch (error) {
        warn('could not record the delivered card action', error)
        try { attempt.save(receipt) } catch (saveError) { warn('could not persist the delivery receipt', saveError) }
        throw new CardError('record-pending', 503)
      }
      if (retryVerb !== undefined) {
        try { attempt.clear() } catch (error) { warn('could not clear the delivery receipt', error) }
        if (receipt.record.action !== retryVerb) throw new CardError('card-decided', 409)
      }
      return json({ ok: true, ...(receipt.notSaved ? { notSaved: true } : {}),
        ...(receipt.record.action === 'start' ? { value: { childId: receipt.record.childId } } : {}) })
    }

    scope.effect(() => scope.connection.fetch.register({
      path: '/api/dsh-workbench.session-cards.act',
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch(request) {
        let lock
        /** 这次的动作（出错时按它给代码：开始失败、消息没发出）。 */
        let verb
        try {
          const body = await request.json()
          if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new CardError('invalid-input')
          verb = typeof body.verb === 'string' ? body.verb : undefined
          const parent = await agentOf(sessionIdOf(body.sessionId))
          if (parent === undefined) throw new CardError('session-unavailable', 404)
          expirePendingCards(parent.session)
          const state = projection.stateOf(parent.session)
          const card = state.cards.find(item => item.id === body.cardId)
          if (card === undefined) throw new CardError('card-not-found', 404)
          if (card.state !== 'pending') throw new CardError('card-decided', 409)
          if (card.kind === 'ask') requireLiveParent(parent)
          const remember = parseCardRemember(card, body)
          const attempt = askDelivery(workbenchDataDir(), parent.session.id, card.id)
          if (!attempt.claim()) throw new CardError('busy', 409)
          lock = attempt
          return await handleAction(parent, card, body, remember, request.signal, attempt)
        } catch (error) {
          if (error instanceof CardError) return json({ ok: false, error: { code: error.code } }, error.status)
          warn(verb ?? 'act', error)
          // 新建的工作树没能删掉时，告诉网页它留在哪里。
          const worktree = error instanceof StartError && error.worktree !== undefined ? { worktree: error.worktree } : {}
          const code = verb === 'start' ? 'start-failed' : verb === 'here' ? 'send-failed' : 'act-failed'
          return json({ ok: false, error: { code, ...worktree } }, 500)
        } finally {
          lock?.release()
        }
      },
    }), 'session-cards act route')
  })
}
