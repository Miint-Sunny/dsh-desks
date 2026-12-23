/** 会话内允许独立存放。登记只追加到对应会话；页面撤销按读取时的修订号提交。 */
import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { createApprovalStateFile } from './approval-rules-store.js'
import { rulesFail } from './approval-rules-state.js'
import { commandScope, elevatedSessionIssue } from './approval-session-scope.js'

const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 128
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

// 范围已淘汰时只丢弃这一项。结构损坏仍报 invalid-state，不能用旧前缀推测原命令。
function keepScope(scope, config) {
  if (!scope || typeof scope.cwd !== 'string' || !isAbsolute(scope.cwd) ||
      !['read-only', 'workspace-write', 'danger-full-access'].includes(scope.sandboxMode) ||
      ![null, 'workspace-write', 'danger-full-access'].includes(scope.sandboxPermissions) ||
      !digest(scope.policyKey) || !scope.target) rulesFail('invalid-state')
  const { target } = scope
  if (scope.toolName === 'bash') {
    const grouped = target.kind === 'subcommand'
    if (grouped && (!Array.isArray(target.prefix) || !target.prefix.every(word => typeof word === 'string' && word)))
      rulesFail('invalid-state')
    const current = commandScope(grouped ? target.prefix.join(' ') : target.command, config)
    if (current === null || (grouped && current.kind === 'exact')) return false
    // 旧版本只存前缀。按当前安全参数清单补齐范围后再判断，不能继续沿用旧的任意参数匹配。
    if (grouped && target.safeArgs === undefined) target.safeArgs = current.safeArgs
    if (grouped && !Array.isArray(target.safeArgs)) return false
    if (!isDeepStrictEqual(target, current)) rulesFail('invalid-state')
    return elevatedSessionIssue(scope) === null
  }
  const valid = ['read', 'read_image', 'write', 'edit', 'apply_patch', 'str_replace_editor'].includes(scope.toolName) &&
    target.kind === 'files' && Array.isArray(target.paths) && target.paths.length > 0 &&
    target.paths.length <= config.maxArgs && target.paths.every(isAbsolute) &&
    Array.isArray(target.operations) && target.operations.length === target.paths.length &&
    target.operations.every(op => ['add', 'read', 'edit', 'write'].includes(op))
  if (!valid) rulesFail('invalid-state')
  return elevatedSessionIssue(scope) === null
}

export const entriesFor = (buckets, sessionId) =>
  buckets.find(bucket => bucket.sessionId === sessionId)?.entries ?? []

export function capacityIssue(buckets, sessionId, config) {
  if (entriesFor(buckets, sessionId).length >= config.maxSessionAllows) return 'session-limit'
  if (buckets.reduce((n, bucket) => n + bucket.entries.length, 0) >= config.maxTotalAllows)
    return 'total-limit'
  return null
}

export function createSessionAllowStore(file, config) {
  function validate(state) {
    const sessions = new Set(), ids = new Set()
    try {
      for (const bucket of state.buckets) {
        const { sessionId, entries } = bucket
        if (!validId(sessionId) || sessions.has(sessionId) || !Array.isArray(entries) || !entries.length)
          rulesFail('invalid-state')
        sessions.add(sessionId)
        bucket.entries = entries.filter(({ id, createdAt, scope, source }) => {
          if (!validId(id) || ids.has(id) || !Number.isSafeInteger(createdAt))
            rulesFail('invalid-state')
          if (!keepScope(scope, config)) return false
          if (source !== undefined) {
            if (scope.toolName !== 'bash' || !validId(source.callId) || !validId(source.approvalId) || !digest(source.fingerprint))
              rulesFail('invalid-state')
            // 有来源命令的旧许可必须能按新规则重新归入同一范围，否则整项失效。
            if (!isDeepStrictEqual(commandScope(source.args.command, config), scope.target)) return false
          }
          ids.add(id)
          return true
        })
        if (bucket.entries.length > config.maxSessionAllows) rulesFail('invalid-state')
      }
      state.buckets = state.buckets.filter(bucket => bucket.entries.length)
      if (ids.size > config.maxTotalAllows) rulesFail('invalid-state')
    } catch {
      rulesFail('invalid-state')
    }
  }
  const { read, transaction, update, dispose } = createApprovalStateFile(file, config, 'buckets', validate)
  return {
    read, dispose,
    add: (sessionId, entry) => update(buckets => {
      const entries = entriesFor(buckets, sessionId)
      if (entries.some(e => isDeepStrictEqual(e.scope, entry.scope))) return
      const issue = capacityIssue(buckets, sessionId, config)
      if (issue) rulesFail(issue)
      if (!entries.length) buckets.push({ sessionId, entries })
      entries.push({ ...entry, id: randomUUID(), createdAt: Date.now() })
      return buckets
    }),
    remove: (revision, sessionId, id) => transaction(revision, buckets => {
      const entries = entriesFor(buckets, sessionId)
      const index = entries.findIndex(entry => entry.id === id)
      if (index < 0) rulesFail('invalid-input')
      entries.splice(index, 1)
      return buckets.filter(b => b.entries.length)
    }),
    clear: sessionId => update(buckets => {
      if (entriesFor(buckets, sessionId).length) return buckets.filter(b => b.sessionId !== sessionId)
    }),
  }
}
