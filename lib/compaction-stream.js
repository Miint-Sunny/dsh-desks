/**
 * 压缩失败后换模型重试的规矩：手动压缩和回合内的压缩可以改用会话新选的模型，后台压缩不行，因为用户不在场，
 * 整段历史会发给另一家提供商。DSH 0.3 不会自己重试，由这里接手；0.4 起 DSH 自己重试，后台压缩也不例外，由这里拦下。
 */

const sameRoute = (a, b) => a?.provider === b?.provider && a?.model === b?.model

/** 从末尾找这次尚未结束的压缩，返回后台压缩开始的位置。没有所属回合和来源命令的就是后台压缩，任何预设的定时器都算。 */
function backgroundStart(session) {
  for (let seq = session.seq - 1; seq >= 0; seq--) {
    const event = session.eventAt(seq)
    if (event?.type === 'compaction/end') break
    if (event?.type === 'compaction/start') return event.data.turn === null && event.data.sourceCommandId == null ? seq : undefined
  }
  return undefined
}

/** 只在压缩还没给出内容时，允许会话新选的模型接手一次。 */
function fallbackTarget(request, failure, { getAgent, retriedByDsh }) {
  if (request.signal?.aborted || failure?.code === 'ABORTED' || failure?.code === 'IMAGE_OFFLOAD_REQUIRED') return
  let choice
  try {
    const agent = getAgent(request.sessionId)
    if (!agent || backgroundStart(agent.session) !== undefined || retriedByDsh(agent)) return
    choice = agent.model?.current()
  } catch { return }
  if (!choice?.provider || !choice.model) return
  if (sameRoute(choice, request)) return
  return { provider: choice.provider, model: choice.model }
}

/** 在第一段内容之前先留住空块和用量，免得把两次请求的块序号、用量混到一起。 */
function beforeContent(chunk) {
  if (chunk.type === 'block-start' || chunk.type === 'usage') return true
  if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') return chunk.text === ''
  return chunk.type === 'block-end' && chunk.block?.text === ''
}

/**
 * 创建 llm/stream 监听。改提示词和换模型都会再次经过监听，只有最外层决定是否接手。
 * @param {object} deps 发请求、换提示词、读取本次压缩的来源和会话选择、DSH 是否自己重试、官方先选的模型、记日志。
 * @returns {function(object, function): AsyncIterable<object>} 交给官方总结器的流。
 */
export function createCompactionStream({ stream, swap, getAgent, retriedByDsh = () => false, summaryRoute = () => undefined, warn }) {
  const forwarded = new WeakSet()
  /** 会话 → 正在进行的后台压缩：开始的位置、用的模型、最近一次失败。 */
  const background = new WeakMap()
  function send(options) {
    forwarded.add(options)
    return stream(options)
  }

  /**
   * 一次后台压缩该用哪个模型。DSH 0.4 先查原模型的信息，查不到（例如提供商已停用）就不发请求，直接改用会话新选的模型，
   * 所以第一次见到的请求也要核对。既不是原模型也不是新选的，是替换了官方总结器的插件自己定的，照它的来。
   */
  function originalRoute(agent, request) {
    if (!retriedByDsh(agent)) return request
    const original = summaryRoute(agent)
    if (original === undefined || sameRoute(original, request)) return request
    let selected
    try { selected = agent.model?.current() } catch { return request } // 读不出选择时 DSH 也不会换模型
    return sameRoute(selected, request) ? original : request
  }

  /** 请求属于哪一次后台压缩；不是后台压缩时 undefined。 */
  function backgroundOf(request) {
    const agent = getAgent(request.sessionId)
    const session = agent?.session
    const start = session && backgroundStart(session)
    if (start === undefined) return undefined
    if (background.get(session)?.start !== start) {
      const { provider, model } = originalRoute(agent, request)
      background.set(session, { start, provider, model })
    }
    return background.get(session)
  }

  async function* summarize(request, next) {
    const run = backgroundOf(request)
    if (run && !sameRoute(run, request)) {
      // 同一次后台压缩里换了模型，是 DSH 自己的重试。不发出去，交回原模型的失败。
      warn(`dsh-workbench/compaction: background compaction stays on ${run.provider}/${run.model}, not sent to ${request.provider}/${request.model}`)
      if (run.finish === undefined) throw run.thrown ?? new Error(`${run.provider}/${run.model} is unavailable, and background compaction does not change models`)
      yield run.finish
      return
    }
    const messages = swap(request)
    const options = messages === undefined ? request : { ...request, messages }

    const pending = []
    let started = false
    let finish
    let thrown
    try {
      const first = options === request ? next() : send(options)
      for await (const chunk of first) {
        const failed = chunk.type === 'finish' && chunk.reason.kind === 'error'
        if (failed && run) run.finish = chunk
        if (!started) {
          if (failed) { finish = chunk; break }
          if (beforeContent(chunk)) { pending.push(chunk); continue }
          started = true
          yield* pending
        }
        yield chunk
      }
    } catch (error) {
      if (run) run.thrown = error
      if (started) throw error
      thrown = error
    }
    if (started) return
    const failure = finish?.reason.failure ?? thrown?.failure ?? thrown
    const target = failure && thrown?.name !== 'AbortError' && fallbackTarget(request, failure, { getAgent, retriedByDsh })
    if (!target) {
      yield* pending
      if (finish) yield finish
      else if (thrown) throw thrown
      return
    }

    warn(`dsh-workbench/compaction: ${request.provider}/${request.model} -> ${target.provider}/${target.model} (code=${failure.code ?? 'unknown'}, status=${failure.status ?? 'unknown'})`)
    // DSH 在流结束后从最外层的请求写 compaction/summary，换过提示词时也要改回这份。
    if (!Object.isFrozen(request)) Object.assign(request, target)
    yield* send({ ...options, ...target })
  }

  return (request, next) => {
    if (request.purpose !== 'compaction' || !request.sessionId || forwarded.has(request)) return next()
    return summarize(request, next)
  }
}
