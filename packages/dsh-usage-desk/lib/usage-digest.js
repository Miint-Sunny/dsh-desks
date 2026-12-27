/** 将 sessionQuery 的完整观察折叠成不含对话内容和费用的摘要。 */
import { createHash } from 'node:crypto'
import { basename, normalize, sep } from 'node:path'

/** 持久摘要格式。5：工作区增加路径摘要，跳过无效记录并标记读取不完整。 */
export const DIGEST_VERSION = 5
export const usageTimestamp = value => Number.isFinite(value) && value >= 0 && value <= 8.64e15
export const usageCountValid = value => Number.isSafeInteger(value) && value >= 0
const timedEvents = new Set(['tool/call', 'tool/result', 'llm/retry', 'turn/end', 'step/start', 'assistant/message', 'assistant/attempt', 'compaction/summary'])
const messageEvents = new Set(['system/message', 'developer/message', 'user/message', 'assistant/message', 'tool/result'])

/** 按可见顺序更新节点序号，返回本次替换遮住的节点。新摘要和裁剪结果会占据原位置，序号不再递增。 */
export function updateVisibleSeqs(visible, { seq, type, surfaceOp }) {
  if (surfaceOp && typeof surfaceOp === 'object') {
    const start = visible.indexOf(surfaceOp.startSeq)
    const end = visible.indexOf(surfaceOp.endSeq, start)
    if (start >= 0 && end >= start) return visible.splice(start, end - start + 1, seq)
  }
  // 旧日志里的消息没有 surfaceOp，仍要保留它们的位置。
  if (surfaceOp === 'append' || messageEvents.has(type)) visible.push(seq)
  return []
}

/** 只保留工作区尾名和不可直接还原路径的分组键。 */
function workspace(cwd) {
  if (!cwd) return { ws: '' }
  let path = normalize(cwd)
  if (path.endsWith(sep) && basename(path)) path = path.slice(0, -1)
  return { ws: basename(path) || sep, wsKey: createHash('sha256').update(path).digest('hex') }
}
const parts = () => ({ sys: 0, tools: 0, inject: 0, msg: 0, reas: 0, res: 0, comp: 0 })
const HAN = /\p{Script=Han}/u
// 每个 UTF-16 单元第一次出现时用正则判断并记下：1 是汉字，2 不是。逐字执行正则占摘要的大半时间。
const hanUnits = new Uint8Array(0x10000)
/** 估算 token。版本 4 的舍入依赖逐码点累加顺序，不能先计数再相乘。 */
export function tokensOf(text) {
  let n = 0
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i)
    // 汉字从 U+2E80 开始。
    if (unit < 0x2e80) n += .3
    else if (hanUnits[unit] === 1) n += .6
    else if (hanUnits[unit] === 2) n += .3
    else {
      const point = text.codePointAt(i), han = HAN.test(String.fromCodePoint(point))
      if (point > 0xffff) i++
      // 代理对的前一半要和后一半一起判断，不能单独记下。
      else if (unit < 0xd800 || unit > 0xdbff) hanUnits[unit] = han ? 1 : 2
      n += han ? .6 : .3
    }
  }
  return n
}
function firstToken(stream) {
  for (const r of stream ?? []) {
    if (r.type === 'chunk') {
      const c = r.chunk
      if ((c.type === 'text-delta' || c.type === 'reasoning-delta') && c.text !== '' || c.type === 'tool-call-delta' && (c.argumentsDelta !== '' || c.name !== undefined)) return r.time
    } else if (r.time0 !== undefined) return r.time0
  }
}

/**
 * 折叠一次不可变的会话观察。
 * @param {{session: object, inheritedEventCount: number, events: object[]}} source 同一次官方会话观察的头部、继承边界和事件。
 * @returns {object} 仅数字、标识、分类代码与允许的名称；价格留到查询时计算。
 */
export function digestSession({ session, inheritedEventCount, events }) {
  const fold = createSessionFold(session, inheritedEventCount)
  fold.push(events)
  return fold.result()
}

/**
 * 可以分段进行的折叠：事件按日志顺序分几次送入，与一次送完的结果相同。继承段只恢复上下文，不产生统计记录。
 * 主请求行的 `added` 是这次请求比上一次主请求多出的工具个数，取 DSH 自己的记录：两次请求之间来源为 `tool-registry`
 * 的 `developer/message`（对话里画成「已添加工具：…」）里 `tool-addition` 的工具名，去重；加了又移除的、移除了又加回的
 * 不算。没有新增时不写。会话恢复（重启后、分叉后）那次请求的 `request/header` 理由是 `resume`：它带出来的增减是把原有
 * 工具重新带上，不算，之前记下、还没算给请求的新增也在这里作废，所以分叉继承段里的记录也不会算进来。
 * @param {object} header 会话头部。
 * @param {number} inheritedEventCount 继承段的事件数。
 * @returns {{push: function(object[]): void, result: function(): object}} push 送入接下来的事件；result 给出到目前为止的摘要，之后再送入事件不会改变它。
 */
export function createSessionFold(header, inheritedEventCount) {
  const rows = [], tools = [], retryLog = [], turnEnds = []
  const visible = []
  let preset = header.agentPreset ?? null
  const items = new Map(), calls = new Map(), starts = new Map(), retries = new Map(), attempts = new Map(), addedTools = new Set(), removedTools = new Set()
  let title = null, model = null, provider = null, toolsTok = 0, prevMsgT = null, sinceHeader = null, sinceSystem = false, headerReason = null
  let lastPrompt = 0, snap = 0, nTurns = 0, nReq = 0, incomplete = false, index = 0
  // 可见内容按类别的合计。内容只增加时接着累加；有内容移除或工具表变化时，下次请求按原顺序重新累加，舍入结果相同。
  let totals = parts(), stale = false
  function show(seq, list) {
    if (items.has(seq)) stale = true
    items.set(seq, list)
    if (!stale) for (const { cat, n } of list) totals[cat] += n
  }
  function composition() {
    if (stale) {
      totals = parts(); totals.tools = toolsTok
      for (const list of items.values()) for (const { cat, n } of list) totals[cat] += n
      stale = false
    }
    return { ...totals }
  }
  function add(e) {
    const d = e.data ?? {}, inherited = index++ < inheritedEventCount
    if (e.type === 'session/end-seed') return
    if (timedEvents.has(e.type) && !usageTimestamp(e.time)) {
      if (!inherited) incomplete = true
      return
    }
    if (e.type === 'session/title') title = d.title ?? title
    if (e.type === 'agent-preset/selected') preset = d.agentPreset ?? preset
    for (const seq of updateVisibleSeqs(visible, e)) if (items.delete(seq)) stale = true
    if (e.type === 'system/message') { show(e.seq, [{ cat: 'sys', n: tokensOf(JSON.stringify(d.message?.content ?? '')) }]); sinceSystem = true }
    if (e.type === 'developer/message') {
      show(e.seq, [{ cat: 'tools', n: tokensOf(JSON.stringify(d.message?.content ?? '')) }])
      // DSH 在工具表变化的那次请求之前、紧跟着那次的 request/header 记下按名字比出的增减，哪种线路、哪种方式加的工具都一样。
      if (headerReason !== 'resume' && d.message?.source?.kind === 'tool-registry') for (const block of d.message.content ?? []) {
        const name = block?.toolName
        if (typeof name !== 'string') continue
        if (block.type === 'tool-addition' && !removedTools.delete(name)) addedTools.add(name)
        if (block.type === 'tool-removal' && !addedTools.delete(name)) removedTools.add(name)
      }
    }
    if (e.type === 'request/header') {
      toolsTok = d.header?.tools?.length ? tokensOf(JSON.stringify(d.header.tools)) : 0
      stale = true
      sinceHeader = d.reason ?? sinceHeader
      headerReason = d.reason ?? null
      // 新的一次运行（重启后、分叉后）从这里开始：之前记下、还没算给请求的新增作废。
      if (headerReason === 'resume') { addedTools.clear(); removedTools.clear() }
    }
    if (e.type === 'request/context') { model = d.model ?? model; provider = d.provider ?? provider }
    if (e.type === 'user/message') {
      const kind = d.source?.kind ?? 'user'
      show(e.seq, [{ cat: kind === 'user' ? 'msg' : kind === 'compact-checkpoint' ? 'comp' : 'inject', n: tokensOf(JSON.stringify(d.content ?? '')) }])
    }
    if (e.type === 'tool/call') calls.set(d.callId, { name: d.name, t: e.time })
    if (e.type === 'tool/result') {
      const id = d.message?.source?.callId ?? d.message?.toolCallId
      // 替换仅更新上下文。旧日志没有 surfaceOp，首次结果即结算这次调用。
      const call = e.surfaceOp?.op === 'replace' ? undefined : calls.get(id)
      if (call) calls.delete(id)
      const n = tokensOf(JSON.stringify(d.message?.content ?? ''))
      show(e.seq, [{ cat: 'res', n }])
      if (!inherited && call) tools.push({ s: header.id, t: e.time, name: call.name, ms: e.time - call.t, err: !!d.message?.isError, tok: Math.round(n) })
    }
    let comp, added = 0
    if (e.type === 'assistant/message') {
      comp = composition()
      snap = Object.values(comp).reduce((a, x) => a + x, 0)
      show(e.seq, (d.message?.content ?? []).map(b => ({ cat: b.type === 'reasoning' ? 'reas' : 'msg', n: tokensOf(b.type === 'text' || b.type === 'reasoning' ? b.text ?? '' : JSON.stringify(b)) })))
      // 每次主请求都清空，没有用量、不出行的也一样：新增只算给记下它之后的第一次主请求。
      added = addedTools.size; addedTools.clear(); removedTools.clear()
    }
    if (inherited) return
    const step = `${d.turn}/${d.step}`
    if (e.type === 'llm/retry') {
      const message = d.failure?.message ?? ''
      retryLog.push({ t: e.time, s: header.id, p: d.provider ?? null, code: d.failure?.code ?? null, why: /\[([\w.-]+)\]/.exec(message)?.[1] ?? (/Endpoint is unavailable/.test(message) ? 'endpoint_unavailable' : null), status: /^(\d{3}):/.test(message) ? Number(message.slice(0, 3)) : null })
      retries.set(step, (retries.get(step) ?? 0) + 1)
    }
    let usage = d.usage
    if (e.type === 'assistant/attempt') {
      attempts.set(step, (attempts.get(step) ?? 0) + 1)
      for (const r of d.stream ?? []) if (r.type === 'chunk' && r.chunk?.type === 'usage') usage = r.chunk.usage ?? r.chunk
    }
    if (e.type === 'turn/start') nTurns++
    if (e.type === 'turn/end') {
      const state = d.status ?? d.reason ?? d.outcome ?? {}
      turnEnds.push({ t: e.time, s: header.id, kind: state.kind ?? null, code: state.error?.code ?? null, p: provider })
    }
    if (e.type === 'step/start') starts.set(step, e.time)
    if (!['assistant/message', 'assistant/attempt', 'compaction/summary'].includes(e.type) || !usage) return
    const kind = e.type === 'assistant/message' ? 'main' : e.type === 'assistant/attempt' ? 'attempt' : 'compaction'
    const m = kind === 'compaction' ? d.model : d.message?.source?.model ?? model
    const p = kind === 'compaction' ? d.provider : d.message?.source?.provider ?? provider
    const input = usage.inputTokens ?? 0, rd = usage.cacheReadTokens ?? 0, wr = usage.cacheWriteTokens ?? 0, out = usage.outputTokens ?? 0
    if (![input, rd, wr, out, usage.reasoningTokens ?? 0].every(usageCountValid) || !usageCountValid(input + rd + wr + out)) {
      incomplete = true
      return
    }
    const prompt = input + rd + wr, start = starts.get(step), first = firstToken(d.stream)
    const ft = usageTimestamp(first) ? first : undefined
    if (first !== undefined && ft === undefined) incomplete = true
    rows.push({ t: e.time, s: header.id, preset, m: m ?? null, p: p ?? null, input, rd, wr, out, reas: usage.reasoningTokens ?? 0, prompt, ttft: start !== undefined && ft !== undefined ? ft - start : null, dur: start !== undefined ? e.time - start : null, dec: ft !== undefined ? e.time - ft : null, kind, turn: d.turn ?? null, gap: prevMsgT === null || start === undefined ? null : start - prevMsgT, reason: prevMsgT === null ? 'first' : sinceHeader === 'resume' ? 'resume' : sinceSystem ? 'system' : sinceHeader ? 'header' : null, hit: prompt ? rd / prompt : null, retries: retries.get(step) ?? 0, attempts: attempts.get(step) ?? 0, ...(comp ? { comp } : {}), ...(added ? { added } : {}) })
    if (kind === 'main') { prevMsgT = e.time; sinceHeader = null; sinceSystem = false; lastPrompt = prompt; nReq++ }
  }
  const push = events => { for (const e of events) add(e) }
  const result = () => ({ session: { s: header.id, ...workspace(header.cwd), preset, title, created: header.createdAt, req: nReq, turns: nTurns, lastPrompt, snap }, rows: [...rows], tools: [...tools], retryLog: [...retryLog], turnEnds: [...turnEnds], ...(incomplete ? { incomplete } : {}) })
  return { push, result }
}
