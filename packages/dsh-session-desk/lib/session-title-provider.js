/**
 * 会话标题这一行沿用官方的首条起名提供方，不再登记第二个提供方；
 * `/retitle`、侧栏会话菜单的「重新生成标题」和可选的轮末重算（`refreshEveryPrompts`）另取最近的对话（用户和助手的文字）。
 * 标题请求选模型声明的最安静的思考档位（`titleEfforts`），会思考的模型也只交回标题。
 * 每次发给模型的内容先记成 DSH 的 `session/title-llm-request` 事件，再发请求，和 DSH 自带的标题插件一样。
 *
 * 本模块不 import DSH 的包：消息构造、流累积、超时和标题服务的两个函数由 session-title.js 传进来，`node --test` 直接可跑。
 * 写法照独立插件 dsh-session-title-headtail 的 lib/index.js（它照 DSH 0.2.0-rc.2 的 @deepseek-ai/dsh-session-title-llm）。
 */
import { presetLocale } from './preset-locale.js'
import { conversationOf, frameSample, humanSeqsOf, isHumanMessage, promptsSince, selectSample, systemPrompt, titleEffortOf } from './session-title-sample.js'
import { assertWritableSource } from './writable-source.js'

/** 标题提供方的 id，会话日志 `session/title-llm-request` 的 `titleProvider` 记的就是它：沿用独立插件的，前后的日志一致。 */
export const PROVIDER_ID = 'dsh-session-title-headtail'

/** 与 rc.4 基础包的 maxTitleBytes 一致，独立写入前仍执行官方的控制字符清理和 UTF-8 截断。 */
const MAX_TITLE_BYTES = 80

const TIMEOUT_CODE = 'SESSION_TITLE_TIMEOUT'

/** `/retitle` 的说明和执行结果，按界面语言取。失败原因 reason 是标题请求抛出的原文。 */
const COMMAND_COPY = {
  zh: {
    description: '用开头和最近的对话重新生成本会话标题（会替换手动改过的标题）',
    usage: '用法：/retitle（不带参数）',
    empty: '这个会话还没有可用于生成标题的消息。',
    done: title => `会话标题：${title}`,
    cancelled: '已取消。',
    failed: reason => `重新生成标题失败：${reason}`,
  },
  en: {
    description: 'Regenerate this session’s title from its opening and recent messages (replaces a title you edited)',
    usage: 'Usage: /retitle (no arguments)',
    empty: 'This session has no messages to create a title from.',
    done: title => `Session title: ${title}`,
    cancelled: 'Cancelled.',
    failed: reason => `Could not regenerate the title: ${reason}`,
  },
}

/** 配置的默认值。补丁不写显式 config，Config 的默认值从这里取；等于独立插件补丁里写的 10 个值。 */
export const DEFAULTS = Object.freeze({
  tailMessages: 6,
  refreshEveryPrompts: 0,
  headMaxChars: 2000,
  messageMaxChars: 1500,
  maxInputChars: 8000,
  targetWords: 6,
  targetCjkCharacters: 12,
  maxOutputTokens: 2048,
  titleEfforts: Object.freeze(['off', 'none', 'minimal', 'low']),
  timeoutMs: 60000,
})

/** 把流的结束原因换成标题请求的失败。 */
function finishError(finish) {
  switch (finish.kind) {
    case 'stop':
      return undefined
    case 'error':
    case 'aborted': {
      const error = new Error(finish.failure.message)
      error.code = finish.failure.code
      return error
    }
    case 'max-tokens':
      return new Error('session-title-headtail: title output reached maxOutputTokens')
    case 'tool-calls':
      return new Error('session-title-headtail: title model unexpectedly requested a tool')
    default:
      return new Error(`session-title-headtail: unsupported finish reason "${String(finish.kind)}"`)
  }
}

/**
 * 标题请求用哪个模型：配置里固定了 provider 和 model 就用它们；DSH 0.4 起由辅助模型的设置决定；
 * 都没有时用会话日志里最近一次主请求的路由。
 * @returns {Promise<{route: {provider: string, model: string}, requestedEffort?: string, configure?: Function}>}
 *   requestedEffort 是用户为标题指定的推理等级，configure 按模型实际支持的等级核对它。
 */
async function resolveModel(config, titleModel, request, signal) {
  if (config.provider && config.model) return { route: { provider: config.provider, model: config.model } }
  if (titleModel !== undefined) return titleModel.resolve(request.route, signal)
  if (request.route === undefined) throw new Error('session-title-headtail: no logged request route; set provider and model together')
  return { route: request.route }
}

/**
 * 按首条和最近的对话起一个标题。
 * @param {object} ctx 插件上下文（要有 llm）。
 * @param {object} config 校验过的配置。
 * @param {object} dsh DSH 的构造：BlockAssembler、createUserMessage、deadline、normalizeSessionTitle，以及 0.4 的 titleModel。
 * @param {string} providerId 打上标题服务品牌的提供方 id。
 * @param {object} request 本次重算的会话、样本、取消信号和模型路由。
 * @returns {Promise<{title: string, messageSeqs: number[], model: {provider: string, model: string}}>} 标题、用到的用户消息序号和模型路由。
 */
async function generate(ctx, config, dsh, providerId, request) {
  request.signal.throwIfAborted()
  const { sample } = request
  const messageSeqs = humanSeqsOf(sample)
  const system = systemPrompt(config)
  // 这些消息随 session/title-llm-request 写进会话日志，读日志时和 followup 交的消息一样查来源。
  const messages = [
    assertWritableSource(dsh.createUserMessage({
      content: [{ type: 'text', text: frameSample(sample) }],
      source: { kind: 'dsh-session-title-llm' },
    })),
  ]
  const call = dsh.deadline(request.signal, config.timeoutMs, TIMEOUT_CODE)
  try {
    const { route, requestedEffort, configure } = await resolveModel(config, dsh.titleModel, request, call.signal)
    const info = await ctx.llm.resolveModelInfo(route.provider, route.model, call.signal)
    const effort = requestedEffort === undefined ? titleEffortOf(info, config.titleEfforts) : configure({}, info).reasoningEffort
    call.signal.throwIfAborted()
    request.session.append('session/title-llm-request', {
      titleProvider: providerId,
      messageSeqs,
      route,
      system,
      messages,
      maxTokens: config.maxOutputTokens,
      ...(effort === undefined ? {} : { reasoningEffort: effort }),
    })
    call.signal.throwIfAborted()
    const assembler = new dsh.BlockAssembler()
    const options = Object.freeze({
      provider: route.provider,
      model: route.model,
      messages,
      system,
      maxTokens: config.maxOutputTokens,
      sessionId: request.session.id,
      purpose: 'session-title',
      signal: call.signal,
      ...(effort === undefined ? {} : { reasoningEffort: effort }),
    })
    for await (const chunk of ctx.llm.stream(options)) {
      call.signal.throwIfAborted()
      assembler.push(chunk)
    }
    call.signal.throwIfAborted()
    const failure = finishError(assembler.finish)
    if (failure !== undefined) throw failure
    const blocks = assembler.blocks()
    if (blocks.some((block) => block.type === 'tool-call')) throw new Error('session-title-headtail: title output must contain text only')
    const title = dsh.normalizeSessionTitle(
      blocks.filter((block) => block.type === 'text').map((block) => block.text).join(' '),
      MAX_TITLE_BYTES,
    )
    if (title.length === 0) throw new Error('session-title-headtail: title model produced no text')
    return { title, messageSeqs, model: route }
  } finally {
    call[Symbol.dispose]()
  }
}

/** 会话是不是子智能体的（不是人发起的对话）。 */
function isSubagent(session) {
  return session.header.origin !== undefined || (session.header.delegationDepth ?? 0) > 0
}

/**
 * 保留官方首条起名，只登记轮末重算和 `/retitle`。头尾取样的标题通过公开会话事件写入，
 * 官方 refresh 会另发模型请求，因此直接生成，写回前核对标题版本和对话。
 * @param {object} ctx 插件上下文（要有 sessionTitle、sessions、llm；界面语言从它的 loader 读）。
 * @param {object} config 校验过的配置。
 * @param {{BlockAssembler: new () => object, createUserMessage: Function, deadline: Function, SessionTitleProviderId: (id: string) => string, normalizeSessionTitle: Function, titleModel?: { resolve: Function }}} dsh DSH 的构造；titleModel 是 0.4 的会话标题模型设置，0.3 没有。
 * @throws {Error} provider 和 model 没有同时设置时。
 */
export function registerSessionTitle(ctx, config, dsh) {
  if (Boolean(config.provider) !== Boolean(config.model)) throw new Error('session-title-headtail: provider and model must be set together')
  const providerId = dsh.SessionTitleProviderId(PROVIDER_ID)
  const lifetime = new AbortController()
  const active = new Set()
  const revisions = new WeakMap()
  const processed = new WeakMap()
  const firstProvider = 'session-title-first-prompt-llm'
  const pendingFirst = new WeakMap()
  const assertLive = session => {
    lifetime.signal.throwIfAborted()
    if (ctx.sessions.get(session.id) !== session) throw new Error('session-title-headtail: session is no longer live')
  }
  const refreshWithContext = (session, upstream, events = session.snapshotEvents()) => {
    revisions.get(session)?.abort(new Error('session-title-headtail: newer title refresh superseded this request'))
    const controller = new AbortController()
    revisions.set(session, controller)
    const signal = AbortSignal.any([lifetime.signal, controller.signal, ...(upstream === undefined ? [] : [upstream])])
    const operation = (async () => {
      signal.throwIfAborted()
      assertLive(session)
      const items = conversationOf(events)
      const first = items.find(item => item.role === 'user')
      if (!first) return undefined
      const current = ctx.sessionTitle.get(session)
      const sample = selectSample(items, first, config)
      const header = session.requestHeader()?.config
      const result = await generate(ctx, config, dsh, providerId, {
        session, sample, signal,
        ...(header === undefined ? {} : { route: { provider: header.provider, model: header.model } }),
      })
      signal.throwIfAborted()
      assertLive(session)
      const latest = ctx.sessionTitle.get(session)
      if (latest?.eventSeq !== current?.eventSeq) throw new Error('session-title-headtail: title changed during generation')
      const latestEvents = session.snapshotEvents()
      if (latestEvents.slice(events.length).some(event => isHumanMessage(event) || event.type === 'assistant/message')) {
        throw new Error('session-title-headtail: conversation changed during generation')
      }
      const accepted = {
        title: result.title,
        messageSeqs: result.messageSeqs,
        source: { kind: 'provider', provider: providerId, model: result.model },
      }
      session.append('session/title', accepted)
      // 官方模型准备完成才会记请求。首条消息在本次载入前就已存在时，不猜测有未发出的请求。
      const pending = pendingFirst.get(session)
      if (pending) pending.accepted = accepted
      else if (!current || current.source.kind === 'fallback') {
        const issued = latestEvents.some(event => event.type === 'session/title-llm-request'
          && event.data.titleProvider === firstProvider && event.seq >= (session.firstLifecycleSeq ?? 0))
        if (issued || (!session.header.isSeeded && first.seq >= session.firstLifecycleSeq)) {
          pendingFirst.set(session, { accepted, issued, firstSeq: first.seq })
        }
      }
      processed.set(session, items.findLast(item => item.role === 'user').seq)
      return ctx.sessionTitle.get(session)
    })()
    active.add(operation)
    const retire = () => {
      active.delete(operation)
      if (revisions.get(session) === controller) revisions.delete(session)
    }
    operation.then(retire, retire)
    return operation
  }

  // 自动更新仍跳过用户改名、子会话和本会话的在途操作；临时标题每次启动只重试一次。
  const inFlight = new Set()
  const retried = new Set()
  const track = (session, operation, what) => {
    inFlight.add(session.id)
    active.add(operation)
    operation
      .catch((error) => ctx.logger.warn(`session "${session.id}": ${what} failed: ${String(error)}`))
      .finally(() => { inFlight.delete(session.id); active.delete(operation) })
  }
  ctx.on('session/disposed', session => revisions.get(session)?.abort(new Error('session-title-headtail: session disposed')))
  ctx.on('session/event', (session, event) => {
    const pending = pendingFirst.get(session)
    if (pending) {
      if (event.type === 'session/title-llm-request' && event.data.titleProvider === firstProvider) {
        if (pending.issued || event.data.messageSeqs?.[0] !== pending.firstSeq) pendingFirst.delete(session)
        else pending.issued = true
      }
      if (event.type === 'session/title') {
        const late = event.data.source.kind === 'provider' && event.data.source.provider === firstProvider
        if (event.data.source.provider !== providerId) pendingFirst.delete(session)
        // 事件发布期间 DSH 禁止重入追加，等发布完成后再复核标题版本。
        if (late && pending.issued) return Promise.resolve().then(() => {
          if (!lifetime.signal.aborted && ctx.sessions.get(session.id) === session
            && ctx.sessionTitle.get(session)?.eventSeq === event.seq) session.append('session/title', pending.accepted)
        })
      }
    }
    if (event.type !== 'turn/end' || isSubagent(session) || inFlight.has(session.id) || revisions.has(session)) return
    const current = ctx.sessionTitle.get(session)
    if (current === undefined || current.source.kind === 'user') return
    if (current.source.kind === 'fallback') {
      if (retried.has(session.id)) return
    } else if (config.refreshEveryPrompts === 0) {
      return
    }
    const events = session.snapshotEvents()
    const since = promptsSince(events, [...current.messageSeqs, processed.get(session) ?? -1])
    if (current.source.kind === 'fallback') {
      if (since < 1) return
      retried.add(session.id)
      track(session, refreshWithContext(session, lifetime.signal, events), 'first-prompt title retry')
      return
    }
    if (since < config.refreshEveryPrompts) return
    track(session, refreshWithContext(session, undefined, events), 'head+tail title refresh')
  })

  ctx.inject(['commands'], (commandsCtx) => {
    const activeCommands = new Set()
    let locale, unregister
    // 命令的说明在注册时定下，改界面语言后要重新注册。
    const register = () => {
      locale = presetLocale(ctx)
      unregister = commandsCtx.commands.register({
        name: 'retitle',
        description: COMMAND_COPY[locale].description,
        handler: invocation => {
          const operation = retitle(refreshWithContext, invocation, COMMAND_COPY[presetLocale(ctx)])
          activeCommands.add(operation)
          const retire = () => activeCommands.delete(operation)
          operation.then(retire, retire)
          return operation
        },
      })
    }
    commandsCtx.effect(function* () {
      yield async () => { await Promise.allSettled(activeCommands) }
      register()
      yield () => unregister()
    }, '@miint-sunny/dsh-workbench/session-title: retitle command')
    commandsCtx.on('settings/document-updated', namespace => {
      if (namespace !== 'locale' || presetLocale(ctx) === locale) return
      unregister()
      register()
    })
  })
  ctx.effect(() => async () => {
    lifetime.abort(new Error('session-title-headtail: plugin disposed'))
    await Promise.allSettled(active)
  }, '@miint-sunny/dsh-workbench/session-title: active title requests')
}

/** 对发起命令的会话执行一次 `/retitle`，带最近的对话。 */
async function retitle(refreshWithContext, invocation, copy) {
  if (invocation.rawInput.trim().length > 0) return { kind: 'error', text: copy.usage }
  try {
    const snapshot = await refreshWithContext(invocation.agent.session, invocation.signal)
    return snapshot === undefined
      ? { kind: 'error', text: copy.empty }
      : { kind: 'success', text: copy.done(snapshot.title) }
  } catch (error) {
    if (invocation.signal.aborted) return { kind: 'error', text: copy.cancelled }
    return { kind: 'error', text: copy.failed(error instanceof Error ? error.message : String(error)) }
  }
}
