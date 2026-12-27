/** 审批规则、会话内允许和审批说明。由官方 connection 统一做鉴权和跨站检查。 */
import { join } from 'node:path'
import { isPlainObject, jsonResponse, workbenchDataDir } from './data-dir.js'
import { parseApprovalRulesConfig, rulesFail } from './approval-rules-state.js'
import { createApprovalRuleStore } from './approval-rules-store.js'
import { createApprovalExplanations } from './approval-explanation.js'
import { createSessionAllowStore } from './approval-session-store.js'
import { createApprovalRulesManager, validIntentSeq } from './approval-rules-manager.js'
import { guardPresetSettings } from './guard-presets.js'
import { ensurePresetFallback } from './preset-fallback.js'

export const name = '@miint-sunny/dsh-workbench/approval-rules'

const id = value => typeof value === 'string' && !!value.trim() && value.length <= 128
const revision = value => Number.isSafeInteger(value) && value >= 0
const options = value => Array.isArray(value) && value.every(item => typeof item === 'string')
const call = { sessionId: id, callId: id }
const entry = { sessionId: id, id, revision }
const conflicts = new Set([
  'state-changed', 'request-ended', 'request-changed', 'source-changed', 'busy', 'session-inactive',
])
const errors = new Set([
  ...conflicts, 'invalid-input', 'invalid-options', 'invalid-state', 'state-limit', 'audit-unavailable',
  'disabled', 'excluded', 'never-policy', 'review-denied', 'protected-target', 'destructive', 'elevated-command', 'unsupported-call',
  'unsupported-request', 'unverified-path', 'session-limit', 'total-limit', 'note-limit', 'unavailable',
])

async function parseRequest(request, shape) {
  const query = new URL(request.url).searchParams
  let body
  if (request.method === 'GET') {
    if ([...query.keys()].some(k => query.getAll(k).length !== 1)) rulesFail('invalid-input')
    body = Object.fromEntries(query)
  } else {
    if (query.size || request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
      rulesFail('invalid-input')
    try { body = await request.json() } catch { rulesFail('invalid-input') }
  }
  if (!isPlainObject(body) || Object.keys(body).some(key => !Object.hasOwn(shape, key)) ||
      Object.entries(shape).some(([key, valid]) => !valid(body[key]))) rulesFail('invalid-input')
  return body
}

function registerRoutes(scope, manager, explanations, presets) {
  const routes = {
    card: { GET: [call, body => manager.card(body, explanations.read().level)] },
    intent: { POST: [{
      ...call, approvalId: id, intentSeq: validIntentSeq,
      allowSession: value => typeof value === 'boolean',
      note: value => value === undefined || typeof value === 'string',
    }, (body, signal) => manager.intent(body, signal)] },
    sessions: { GET: [{ sessionId: value => value === undefined || id(value) }, body => manager.sessions(body.sessionId)] },
    forget: { POST: [entry, body => manager.forget(body)] },
    promote: { POST: [{ ...entry, ruleRevision: revision, options }, (body, signal) => manager.promote(body, signal)] },
    explanation: {
      GET: [{}, () => explanations.read()],
      POST: [{ level: id, locale: value => value === undefined || id(value) }, body => explanations.write(body)],
    },
    presets: {
      GET: [{}, () => presets.read()],
      POST: [{ excludedPresets: options }, body => presets.write(body)],
    },
    list: { GET: [{}, () => manager.list()] },
    change: { POST: [{ id, revision, action: id }, body => manager.change(body)] },
  }
  for (const [action, methods] of Object.entries(routes)) {
    scope.effect(() => scope.connection.fetch.register({
      path: '/api/dsh-workbench.approval-rules.' + action,
      methods: Object.keys(methods),
      requestBody: 'buffered',
      async fetch(request) {
        try {
          if (!Object.hasOwn(methods, request.method)) rulesFail('invalid-input')
          const [shape, handle] = methods[request.method]
          const body = await parseRequest(request, shape)
          if (request.signal.aborted) rulesFail('request-ended')
          return jsonResponse(await handle(body, request.signal))
        } catch (error) {
          const code = errors.has(error.code) ? error.code : 'write-failed'
          return jsonResponse({ error: { code } }, conflicts.has(code) ? 409 : 400)
        }
      },
    }), 'approval rules ' + action)
  }
}

export function apply(ctx, input) {
  const config = parseApprovalRulesConfig(input)
  ctx.inject([
    'agents', 'approval', 'workingDirectory', 'agentPresets', 'shell', 'subprocess',
    'sandboxPolicy', 'connection', 'fs', 'sessionPersistence', 'tools', 'systemPrompt',
  ], async scope => {
    // 启动时预设行可能已停用，由同组的审批规则行恢复临时默认值。
    ensurePresetFallback(ctx, scope.agentPresets)
    const dir = workbenchDataDir()
    const explanations = createApprovalExplanations(dir)
    const presets = guardPresetSettings(scope, dir)
    // 官方渲染会跳过空正文，空 replacement 也不生成默认说明。
    scope.effect(() => scope.systemPrompt.section({
      name: 'workbench:approval-explanation', order: 2970, interpolate: false, replacement: '',
      text: explanations.prompt,
    }), 'approval explanation prompt')
    const store = createApprovalRuleStore(join(dir, 'approval-rules.json'), config)
    const sessionStore = createSessionAllowStore(join(dir, 'approval-session-allows.json'), config)
    const manager = createApprovalRulesManager({ ctx: scope, config, store, sessionStore, presets })
    scope.effect(() => () => manager.dispose(), 'approval rule cleanup')
    scope.on('agent/created', ({ agent }) => manager.attach(agent))
    scope.on('agent/disposed', ({ agent }) => manager.detach(agent))
    scope.on('session/event', (session, event) => manager.onEvent(session, event))
    scope.on('session/disposed', session => { void manager.onDisposed(session) })
    // 0.4 可以永久删除会话：没有打开的会话不会另发 session/disposed。
    scope.on('workspace/session-deleted', ({ sessionIds }) => { for (const id of sessionIds) void manager.onDisposed({ id }) })
    scope.on('tools/pre-execute', (exec, next) => {
      manager.observeExecution(exec)
      return next()
    }, { prepend: true })
    scope.on('tools/post-execute', (exec, result, next) => manager.postExecute(exec, result, next), { prepend: true })
    await manager.start()
    registerRoutes(scope, manager, explanations, presets)
  })
}
