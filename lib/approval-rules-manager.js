/** 人工询问层的应答者；只有 approval/request 能代答，不修改任何权限预设。 */
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { assertWritableSource } from './writable-source.js'
import { cardDetails } from './approval-explanation.js'
import { elevatedSessionIssue, resolveScope, scopePolicy } from './approval-session-scope.js'
import { capacityIssue, entriesFor } from './approval-session-store.js'
import { policyHash, whalePreset } from './policy-scope.js'
import { approvalPattern, simpleArgv, rulesFail, ruleMatches } from './approval-rules-state.js'
import { createExecutableInspector } from './approval-rules-executable.js'
import { isWorkspaceGuardReason } from './workspace-guard-copy.js'

export const validIntentSeq = value => Number.isSafeInteger(value) && value > 0

export function createApprovalRulesManager({ ctx, config, store, sessionStore }) {
  const calls = new Map(),
    decisions = new Map(),
    pending = new Map(),
    agents = new Map(),
    owned = new Set(),
    lifecycle = new AbortController(),
    inspector = createExecutableInspector(config)
  let closed = false,
    state = { version: 1, revision: 0, rules: [] },
    stateError = null,
    lastIssue = null,
    matches = 0
  const keyOf = (sessionId, callId) => JSON.stringify([sessionId, callId])
  const excluded = ({ session }) => session.header?.origin === 'subagent' ||
    session.header?.delegationDepth > 0 || whalePreset(ctx.agentPresets.presetForSession(session)) ||
    ctx.get?.('permissionPresets')?.current?.(session) === 'danger-full-access'
  const install = (value) => {
    if (value.revision >= state.revision || (value.revision === 0 && value.rules.length === 0)) {
      state = value
      return true
    }
    return false
  }
  const track = (promise) => {
    owned.add(promise)
    promise.finally(() => owned.delete(promise)).catch(() => {})
    return promise
  }
  async function readState() {
    try {
      stateError = install(await store.read()) ? null : 'invalid-state'
    } catch {
      stateError = 'invalid-state'
    }
    return state
  }
  const rejection = (req) =>
    closed
      ? 'disabled'
      : excluded(req.agent)
        ? 'excluded'
        : ctx.approval.effectivePolicy(req.agent.session) === 'never'
          ? 'never-policy'
          : isWorkspaceGuardReason(req.reason)
            ? 'protected-target'
            : typeof req.reason === 'string' && req.reason.startsWith('Auto review denied tool ')
              ? 'review-denied'
              : null
  function present(record) {
    return (
      !closed &&
      !record.req.signal?.aborted &&
      pending.get(record.key) === record &&
      calls.get(record.key) === record.call &&
      record.call.ask?.id === record.approvalId
    )
  }
  function live(record) {
    return present(record) && !rejection(record.req)
  }
  async function resolve(record) {
    const reason = rejection(record.req)
    if (reason) rulesFail(reason)
    if (!record.call || record.call.name !== 'bash' || record.req.toolName !== 'bash')
      rulesFail('unsupported-call')
    const signal = AbortSignal.any([
      lifecycle.signal,
      ...(record.req.signal ? [record.req.signal] : []),
    ])
    return inspector.inspect(ctx, record.req, record.call.args, signal)
  }
  async function prepare(record) {
    try {
      const candidate = await track(resolve(record))
      if (record.candidate?.fingerprint !== candidate.fingerprint) {
        record.candidate = candidate
      }
      record.issue = null
    } catch (error) {
      record.candidate = null
      record.issue = record.req.signal?.aborted
        ? 'request-ended'
        : (error.code ?? 'unverified-executable')
    }
    return record
  }
  async function audit(record, kind, rule, revision) {
    try {
      await store.audit({
        kind,
        sessionId: record.req.agent.id,
        callId: record.req.callId,
        approvalId: record.approvalId,
        ruleId: rule?.id ?? null,
        revision,
        projectKey: record.candidate?.project.key,
        cwd: record.candidate?.cwd,
        executable: record.candidate?.executable,
        identity: record.candidate?.identity,
        commandHash: policyHash(record.call.raw),
        sandboxMode: record.candidate?.sandboxMode,
      })
    } catch {
      rulesFail('audit-unavailable')
    }
  }
  // 官方自动审核拒绝、工作区保护和其他官方拒绝都必须留给人工处理。
  function sessionBlock(record) {
    return rejection(record.req)
  }
  async function matchSession(record) {
    const { req, call } = record
    const blocked = sessionBlock(record)
    if (blocked || !sessionStore || stateError || record.ruleAttempted) {
      record.sessionIssue = blocked ?? stateError ?? 'unavailable'
      return false
    }
    try {
      const scope = await resolveScope(ctx, req.agent, call, config, req.signal)
      const { buckets } = await sessionStore.read()
      const entry = entriesFor(buckets, req.agent.id).find(e => isDeepStrictEqual(e.scope, scope))
      if (!entry) {
        record.sessionIssue = capacityIssue(buckets, req.agent.id, config)
        if (!record.sessionIssue) record.scope = scope
        return false
      }
      // 等待路径解析或文件读取时可能撤销、换目录或换权限。只接受原来那一条。
      record.sessionIssue = 'source-changed'
      const current = await resolveScope(ctx, req.agent, call, config, req.signal)
      const latest = await sessionStore.read()
      return scopePolicy(ctx, req.agent).policyKey === scope.policyKey && isDeepStrictEqual(current, scope) &&
        entriesFor(latest.buckets, req.agent.id).some(e => e.id === entry.id && isDeepStrictEqual(e.scope, current))
    } catch (error) {
      record.sessionIssue = ['unsupported-call', 'unsupported-request', 'destructive', 'elevated-command', 'invalid-state'].includes(error.code)
        ? error.code : 'unverified-path'
      return false
    }
  }
  function pendingCard({ sessionId, callId, approvalId }) {
    const record = pending.get(keyOf(sessionId, callId))
    if (!record?.manual || !present(record)) rulesFail('request-ended')
    if (approvalId !== undefined && approvalId !== record.approvalId) rulesFail('request-changed')
    return record
  }
  async function answer(req, next) {
    if (closed || excluded(req.agent) || !req.callId || typeof req.callId !== 'string' ||
        ctx.approval.effectivePolicy(req.agent.session) === 'never') return next()
    const key = keyOf(req.agent.id, req.callId), call = calls.get(key)
    if (!call || (sessionStore && !call.local) || call.session !== req.agent.session || call.name !== req.toolName ||
        !call.ask || call.ask.reason !== req.reason || pending.has(key) || pending.size >= config.maxPending)
      return next()
    const record = {
      key,
      req,
      call,
      approvalId: call.ask.id,
      intentSeq: 0,
      candidate: null,
      issue: null,
    }
    pending.set(key, record)
    try {
      await readState()
      if (!stateError) await prepare(record)
      if (live(record) && !stateError && record.candidate) {
        const rule = state.rules.find((r) => ruleMatches(r, record.candidate))
        if (rule)
          try {
            record.ruleAttempted = true
            const revision = state.revision
            await track(audit(record, 'match-attempt', rule, revision))
            const current = await track(resolve(record))
            if (current.fingerprint !== record.candidate.fingerprint) rulesFail('source-changed')
            await readState()
            if (
              live(record) &&
              !stateError &&
              state.revision === revision &&
              state.rules.some((r) => r.id === rule.id && ruleMatches(r, record.candidate))
            ) {
              decisions.set(record.approvalId, {
                sessionId: req.agent.id,
                callId: req.callId,
                ruleId: rule.id,
                revision,
                approvalId: record.approvalId,
              })
              lastIssue = null
              return 'allowed-once'
            }
          } catch (error) {
            if (!req.signal?.aborted) lastIssue = error.code ?? 'source-changed'
          }
      }
      if (present(record) && await matchSession(record) && present(record) && !sessionBlock(record))
        return 'allowed-once'
      if (req.signal?.aborted) return 'cancelled'
      record.manual = true
      const outcome = await next()
      if (present(record) && record.intent && ['allowed-once', 'rejected'].includes(outcome)) {
        const { allowSession, note } = record.intent
        const response = { outcome, note, signal: req.signal }
        if (allowSession && outcome === 'allowed-once' && !sessionBlock(record)) {
          response.entry = { scope: record.scope }
          if (record.candidate) response.entry.source = {
            callId: req.callId, approvalId: record.approvalId, args: call.args,
            fingerprint: record.candidate.fingerprint,
          }
        }
        call.response = response
      }
      return outcome
    } finally {
      if (pending.get(key) === record) pending.delete(key)
    }
  }
  async function saveRule(record, revision, options, valid) {
    await readState()
    if (stateError) rulesFail(stateError)
    if (state.revision !== revision) rulesFail('state-changed')
    await track(audit(record, 'create-request', null, revision))
    const next = await track(store.create(revision, record.candidate, options, valid))
    install(next)
    return next.revision
  }
  function promotionIssue(agent, source, scope) {
    if (!source) return 'unsupported-call'
    if (!agent) return 'session-inactive'
    const elevatedIssue = elevatedSessionIssue(scope)
    if (elevatedIssue) return elevatedIssue
    return rejection({ agent })
  }
  async function sessionEntry({ revision, sessionId, id }) {
    const current = await sessionStore.read()
    if (current.revision !== revision) rulesFail('state-changed')
    const entry = entriesFor(current.buckets, sessionId).find(e => e.id === id)
    if (!entry) rulesFail('invalid-input')
    return entry
  }
  function attach(agent) {
    if (closed || agents.has(agent.id)) return
    const stop = agent.ctx.on(
      'approval/request',
      (req, next) => (req.agent === agent ? answer(req, next) : next()),
      { prepend: true },
    )
    agents.set(agent.id, stop)
  }
  function clearCalls(session) {
    for (const [key, call] of calls) if (call.session === session) calls.delete(key)
  }
  async function removeDeleted(sessionId, disposed) {
    try {
      if (await ctx.sessionPersistence.stat(sessionId) !== undefined) return
      const current = ctx.agents.get(sessionId)?.session
      if (!current || current === disposed) await sessionStore.clear(sessionId)
    } catch { lastIssue = 'cleanup-failed' }
  }
  return {
    attach,
    detach(agent) {
      agents.get(agent.id)?.()
      agents.delete(agent.id)
      for (const [key, record] of pending) if (record.req.agent === agent) pending.delete(key)
      clearCalls(agent.session)
    },
    async start() {
      await readState()
      for (const agent of ctx.agents.list()) attach(agent)
      if (sessionStore && ctx.sessionPersistence) {
        try {
          const { buckets } = await sessionStore.read()
          for (const { sessionId } of buckets)
            if (!ctx.agents.get(sessionId)) await removeDeleted(sessionId)
        } catch { lastIssue = 'invalid-state' }
      }
    },
    onDisposed(session) {
      clearCalls(session)
      if (!closed && sessionStore) return track(removeDeleted(session.id, session))
    },
    // 同一工具名也可能在另一台机器上执行。这里只记下官方已经选定的执行位置。
    observeExecution(exec) {
      if (!exec.agent) return
      const call = calls.get(keyOf(exec.agent.id, exec.callId))
      if (call?.session === exec.agent.session && call.name === exec.name) {
        call.local = false
        try { call.local = exec.host === undefined && isDeepStrictEqual(call.args, exec.arguments) } catch {}
        call.execution = exec.token
      }
    },
    onEvent(session, { type, data }) {
      if (closed) return
      if (type === 'turn/end') return clearCalls(session)
      if (type === 'approval/decided') {
        const fact = decisions.get(data.id)
        if (fact?.sessionId === session.id) {
          decisions.delete(data.id)
          if (data.outcome === 'allowed-once') matches++
          track(store.audit({ kind: 'automatic-result', ...fact, outcome: data.outcome }))
            .catch(() => { lastIssue = 'audit-unavailable' })
        }
        // 官方 decided 不带 callId，按同一会话中 asked 的唯一审批编号反查。
        for (const call of calls.values()) {
          if (call.session !== session || call.ask?.id !== data.id) continue
          const response = call.response
          const sameCall = data.callId === undefined || data.callId === call.ask.callId
          delete call.ask
          delete call.response
          call.outcome = data.outcome
          if (!sameCall || !['allowed-once', 'rejected'].includes(data.outcome) || response?.signal?.aborted) {
            call.notes.length = 0
            return
          }
          if (response?.outcome !== data.outcome) return
          if (response.note?.trim()) call.notes.push(response.note)
          if (response.entry && data.outcome === 'allowed-once') {
            track(sessionStore.add(session.id, response.entry)).catch(error => {
              lastIssue = error.code ?? 'write-failed'
            })
          }
          return
        }
        return
      }
      const nested = type === 'tool/ptc-dispatch-start' || type === 'tool/ptc-dispatch'
      const callId = nested ? data.subCallId : data.callId ?? data.message?.source?.callId
      if (typeof callId !== 'string' || !callId) return
      const key = keyOf(session.id, callId)
      if (type === 'tool/call' || type === 'tool/ptc-dispatch-start') {
        calls.delete(key)
        if (whalePreset(ctx.agentPresets.presetForSession(session))) return
        try {
          const raw = nested ? JSON.stringify(data.arguments) : data.arguments
          if (typeof raw !== 'string' || raw.length > config.maxStateBytes) return
          const args = nested ? data.arguments : JSON.parse(raw)
          if (!args || typeof args !== 'object' || Array.isArray(args)) return
          calls.set(key, { session, name: data.name, args, raw, notes: [] })
          while (calls.size > config.maxPending) calls.delete(calls.keys().next().value)
        } catch {}
      }
      const call = calls.get(key)
      if (!call || call.session !== session) return
      if (type === 'approval/asked') {
        delete call.response
        call.ask = data.toolName === call.name && typeof data.id === 'string' && data.id ? data : null
      }
      if (type === 'tool/result' || type === 'tool/ptc-dispatch') calls.delete(key)
    },
    card(ids, level = 'off') {
      const record = pendingCard(ids)
      const reason = sessionBlock(record) ?? record.sessionIssue
      const otherPending = [...pending.values()].filter(other => other !== record && other.manual &&
        other.req.agent === record.req.agent && present(other)).length
      return {
        sessionId: ids.sessionId, callId: ids.callId, approvalId: record.approvalId,
        intentRegistered: record.intentSeq > 0, intentSeq: record.intentSeq,
        toolName: record.call.name, maxNoteChars: config.maxNoteChars, otherPending,
        ...cardDetails(record, level),
        sessionAllow: { eligible: !reason && !!record.scope, reason, scope: reason ? null : record.scope },
      }
    },
    async intent(body, signal) {
      const record = pendingCard(body)
      // 序号由页面在发送前分配。旧请求到达时不能清空新选择，核验中途被取代也不能写回。
      const { intentSeq } = body
      if (!validIntentSeq(intentSeq)) rulesFail('invalid-input')
      if (intentSeq <= record.intentSeq) rulesFail('request-changed')
      // 先记序号，再核验范围。即使超时或失败，重读卡片仍要知道这次尝试，不能恢复旧意图。
      record.intentSeq = intentSeq
      record.intent = undefined
      if (body.note !== undefined && typeof body.note !== 'string') rulesFail('invalid-input')
      if (body.note?.length > config.maxNoteChars) rulesFail('note-limit')
      if (body.allowSession) {
        if (!record.scope || sessionBlock(record))
          rulesFail(sessionBlock(record) ?? record.sessionIssue ?? 'unavailable')
        const { req, call, scope } = record
        const current = await resolveScope(ctx, req.agent, call, config, req.signal)
          .catch(() => rulesFail('source-changed'))
        if (sessionBlock(record) || !isDeepStrictEqual(scope, current)) rulesFail('source-changed')
      }
      if (signal?.aborted || !present(record)) rulesFail('request-ended')
      if (record.intentSeq !== intentSeq) rulesFail('request-changed')
      record.intent = { allowSession: body.allowSession, note: body.note }
      return { registered: true }
    },
    async postExecute(exec, result, next) {
      const { agent, callId } = exec
      const key = agent && keyOf(agent.id, callId)
      const call = calls.get(key)
      if (!call?.notes.length || call.session !== agent.session || call.name !== exec.name ||
          call.execution !== exec.token) return next()
      const notes = call.notes.splice(0)
      const downstream = await next()
      if (calls.get(key) !== call || exec.signal?.aborted || downstream.kind !== 'accept' ||
          (result.isError && call.outcome !== 'rejected')) return downstream
      const messages = notes.map(text => assertWritableSource({
        id: randomUUID(), role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }],
      }))
      return { ...downstream, additionalContexts: [...downstream.additionalContexts ?? [], ...messages] }
    },
    async list() {
      await readState()
      return { ...state, error: stateError, lastIssue, matches }
    },
    async sessions(filter) {
      if (closed) rulesFail('disabled')
      const [{ revision, buckets }] = await Promise.all([sessionStore.read(), readState()])
      const entries = []
      for (const { sessionId, entries: saved } of buckets) {
        if (filter !== undefined && sessionId !== filter) continue
        const agent = ctx.agents.get(sessionId)
        for (const { id, createdAt, scope, source } of saved) {
          const issue = stateError ?? promotionIssue(agent, source, scope)
          const proposal = issue ? null : {
            command: source.args.command,
            pattern: approvalPattern(simpleArgv(source.args.command, config)),
          }
          entries.push({ sessionId, id, createdAt, scope, proposal, promotionIssue: issue })
        }
      }
      return { revision, ruleRevision: state.revision, entries }
    },
    async forget({ revision, sessionId, id }) {
      if (closed) rulesFail('disabled')
      const next = await track(sessionStore.remove(revision, sessionId, id))
      return { removed: true, revision: next.revision }
    },
    async promote(body, signal) {
      if (closed) rulesFail('disabled')
      const entry = await sessionEntry(body)
      const { source, scope } = entry
      const agent = ctx.agents.get(body.sessionId)
      const issue = promotionIssue(agent, source, scope)
      if (issue) rulesFail(issue)
      // 只接受登记时经核验的原始调用。页面不能改写命令、工作目录或程序身份。
      const record = {
        req: { agent, toolName: 'bash', signal, callId: source.callId },
        call: { name: 'bash', args: source.args, raw: JSON.stringify(source.args) },
        approvalId: source.approvalId,
      }
      await prepare(record)
      if (!record.candidate || record.candidate.fingerprint !== source.fingerprint ||
          !isDeepStrictEqual(scope, await resolveScope(ctx, agent, record.call, config, signal)))
        rulesFail('source-changed')
      const valid = async () => {
        const current = await sessionEntry(body)
        return !signal?.aborted && ctx.agents.get(body.sessionId) === agent &&
          !rejection(record.req) && isDeepStrictEqual(current, entry)
      }
      const ruleRevision = await saveRule(record, body.ruleRevision, body.options, valid)
      return { saved: true, ruleRevision }
    },
    async change(body) {
      if (closed) rulesFail('disabled')
      await readState()
      if (stateError) rulesFail(stateError)
      install(await track(store.change(body.revision, body.id, body.action)))
      return this.list()
    },
    async dispose() {
      closed = true
      lifecycle.abort()
      for (const stop of agents.values()) stop()
      agents.clear()
      pending.clear()
      calls.clear()
      decisions.clear()
      await Promise.allSettled([...owned])
      await Promise.all([store.dispose(), sessionStore?.dispose()])
    },
  }
}
