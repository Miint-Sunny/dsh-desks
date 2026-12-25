/** 人工规则与可信审计：原子修订、提交前检查、受限追加，无模型写入接口。 */
import { open, mkdir, writeFile, rename, unlink, link, lstat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { basename, dirname, join, isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import { withLock } from './file-lock.js'
import { GIT_STATUS_OPTIONS, rulesFail, approvalPattern, choosePattern, simpleArgv, sameRuleTarget } from './approval-rules-state.js'
// 两种许可分别持锁、排队、缓存；调用方只提供集合字段和条目校验。
export function createApprovalStateFile(file, config, collection, validate) {
  const latest = Symbol()
  let queue = Promise.resolve(),
    readCache
  // 锁用同目录硬链接发布已写入并 sync 的 owner 文件，避免创建锁后 owner 元数据尚未落盘的空窗。
  async function lockInfo(path) {
    let handle
    try {
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
      const before = await handle.stat()
      if (!before.isFile() || before.size > 4096) return { kind: 'invalid' }
      const text = await handle.readFile('utf8')
      const after = await handle.stat()
      if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || text.length > 4096) return { kind: 'invalid' }
      const owner = JSON.parse(text)
      if (owner.version !== 1 || !Number.isSafeInteger(owner.pid) || owner.pid <= 0 ||
        !Number.isSafeInteger(owner.startedAt) || typeof owner.token !== 'string' || !owner.token) return { kind: 'invalid' }
      return { kind: 'owner', stat: after, owner }
    } catch (error) {
      return { kind: error.code === 'ENOENT' ? 'missing' : 'invalid' }
    } finally {
      await handle?.close().catch(() => {})
    }
  }
  async function ownerIsAlive(pid) {
    try {
      process.kill(pid, 0)
      return true
    } catch (error) {
      return error.code !== 'ESRCH'
    }
  }
  async function createLock(path) {
    const owner = { version: 1, pid: process.pid, startedAt: Date.now(), token: randomUUID() }
    const temp = path + '.' + randomUUID() + '.tmp'
    try {
      const handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
      try {
        await handle.writeFile(JSON.stringify(owner))
        await handle.sync()
      } finally {
        await handle.close()
      }
      await link(temp, path)
      return owner
    } finally {
      await unlink(temp).catch(() => {})
    }
  }
  async function releaseLock(path, owner) {
    const current = await lockInfo(path)
    if (current.kind !== 'owner' || current.owner.token !== owner.token) return
    await unlink(path).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
  }
  async function recoverStaleLock(path, expected, depth = 0) {
    if (depth >= 16 || await ownerIsAlive(expected.owner.pid)) return false
    const recovery = path + '.recovering'
    const existingRecovery = await lockInfo(recovery)
    if (existingRecovery.kind === 'owner') {
      if (await ownerIsAlive(existingRecovery.owner.pid) || !(await recoverStaleLock(recovery, existingRecovery, depth + 1))) return false
    } else if (existingRecovery.kind !== 'missing') return false

    let recoveryOwner
    try {
      recoveryOwner = await createLock(recovery)
    } catch (error) {
      if (error.code === 'EEXIST') return false
      throw error
    }
    let quarantine
    try {
      const current = await lockInfo(path)
      if (current.kind !== 'owner' || current.stat.dev !== expected.stat.dev || current.stat.ino !== expected.stat.ino ||
        current.owner.token !== expected.owner.token || await ownerIsAlive(current.owner.pid)) return false
      quarantine = path + '.stale-' + randomUUID()
      await rename(path, quarantine)
      const moved = await lockInfo(quarantine)
      if (moved.kind !== 'owner' || moved.stat.dev !== expected.stat.dev || moved.stat.ino !== expected.stat.ino ||
        moved.owner.token !== expected.owner.token || await ownerIsAlive(moved.owner.pid)) {
        try {
          await link(quarantine, path)
          await unlink(quarantine)
        } catch {}
        return false
      }
      await unlink(quarantine)
      return true
    } catch {
      if (quarantine) {
        try {
          await link(quarantine, path)
          await unlink(quarantine)
        } catch {}
      }
      return false
    } finally {
      await releaseLock(recovery, recoveryOwner)
    }
  }
  async function acquireLock(path) {
    const recovery = path + '.recovering'
    for (;;) {
      const recoveryInfo = await lockInfo(recovery)
      if (recoveryInfo.kind === 'owner') {
        if (await ownerIsAlive(recoveryInfo.owner.pid) || !(await recoverStaleLock(recovery, recoveryInfo))) rulesFail('busy')
        continue
      }
      if (recoveryInfo.kind !== 'missing') rulesFail('busy')

      let owner
      try {
        owner = await createLock(path)
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
        const stale = await lockInfo(path)
        if (stale.kind !== 'owner' || !(await recoverStaleLock(path, stale))) rulesFail('busy')
        continue
      }
      const afterAcquire = await lockInfo(recovery)
      if (afterAcquire.kind !== 'missing') {
        await releaseLock(path, owner)
        rulesFail('busy')
      }
      return owner
    }
  }
  function parse(value) {
    if (value?.version !== 1 || !Number.isSafeInteger(value.revision) ||
        value.revision < 0 || !Array.isArray(value[collection])) rulesFail('invalid-state')
    validate(value)
    return value
  }
  async function read() {
    let h
    try {
      h = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
    } catch (e) {
      readCache = undefined
      if (e.code === 'ENOENT') return { version: 1, revision: 0, [collection]: [] }
      throw e
    }
    try {
      const stat = await h.stat()
      if (!stat.isFile() || stat.size > config.maxStateBytes) rulesFail('invalid-state')
      const stamp = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
      if (readCache?.stamp === stamp) return structuredClone(readCache.value)
      const buffer = Buffer.alloc(stat.size + 1),
        { bytesRead } = await h.read(buffer, 0, buffer.length, 0)
      if (bytesRead > stat.size) rulesFail('invalid-state')
      let v
      try {
        v = JSON.parse(buffer.subarray(0, bytesRead).toString())
      } catch {
        rulesFail('invalid-state')
      }
      const parsed = parse(v)
      readCache = { stamp, value: structuredClone(parsed) }
      return parsed
    } finally {
      await h.close()
    }
  }
  function transaction(revision, mutate, valid = () => true) {
    const task = queue.then(async () => {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      const lock = file + '.lock',
        temp = file + '.' + randomUUID() + '.tmp',
        lockOwner = await acquireLock(lock)
      try {
        const current = await read()
        if (revision !== latest && current.revision !== revision) rulesFail('state-changed')
        if (!(await valid())) rulesFail('request-ended')
        const items = mutate(current[collection])
        if (items === undefined) return current
        const next = parse({ version: 1, revision: current.revision + 1, [collection]: items })
        const text = JSON.stringify(next) + '\n'
        if (Buffer.byteLength(text) > config.maxStateBytes) rulesFail('state-limit')
        await writeFile(temp, text, { flag: 'wx', mode: 0o600 })
        if (!(await valid())) rulesFail('request-ended')
        await rename(temp, file)
        return next
      } finally {
        await unlink(temp).catch((e) => {
          if (e.code !== 'ENOENT') throw e
        })
        await releaseLock(lock, lockOwner)
      }
    })
    queue = task.catch(() => {})
    return task
  }
  return {
    read: () => queue.then(read),
    transaction,
    update: mutate => transaction(latest, mutate),
    dispose: () => queue,
  }
}

export function createApprovalRuleStore(file, config) {
  let auditQueue = Promise.resolve()
  const auditFile = join(dirname(file), 'approval-rules-audit.jsonl')
  const { read, transaction, dispose } = createApprovalStateFile(file, config, 'rules', validate)
  function validate(value) {
    if (value.rules.length > config.maxRules) rulesFail('invalid-state')
    const ids = new Set()
    for (const r of value.rules) {
      if (
        !r ||
        typeof r.id !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(r.id) ||
        ids.has(r.id) ||
        typeof r.enabled !== 'boolean' ||
        typeof r.projectKey !== 'string' ||
        !r.projectKey ||
        !isAbsolute(r.projectPath ?? '') ||
        !isAbsolute(r.cwd ?? '') ||
        !isAbsolute(r.executable ?? '') ||
        (r.invocation !== undefined &&
          (typeof r.invocation !== 'string' || !r.invocation || /[\s/\0]/.test(r.invocation))) ||
        typeof r.identity !== 'string' ||
        !r.identity ||
        !['read-only', 'workspace-write', 'danger-full-access'].includes(r.sandboxMode) ||
        !Number.isSafeInteger(r.createdAt) ||
        !r.pattern ||
        !Array.isArray(r.pattern.fixed) ||
        !Array.isArray(r.pattern.optional)
      )
        rulesFail('invalid-state')
      ids.add(r.id)
      if (
        r.pattern.fixed.length + r.pattern.optional.length > config.maxArgs ||
        r.pattern.fixed.some(
          (a) => typeof a !== 'string' || simpleArgv('x ' + a, config).length !== 2,
        ) ||
        r.pattern.optional.some((a) => !GIT_STATUS_OPTIONS.includes(a)) ||
        new Set(r.pattern.optional).size !== r.pattern.optional.length ||
        (r.pattern.optional.length &&
          (r.pattern.fixed.length !== 1 ||
            r.pattern.fixed[0] !== 'status' ||
            !/(?:^|\/)git$/.test(r.executable)))
      )
        rulesFail('invalid-state')
    }
  }
  async function auditInfo(path) {
    try {
      const info = await lstat(path)
      if (!info.isFile() || info.nlink !== 1) rulesFail('audit-unavailable')
      return info
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  async function appendAudit(text, bytes) {
    const current = await auditInfo(auditFile)
    const rotate = current && current.size + bytes > config.maxAuditBytes
    if (rotate) {
      const archive = auditFile + '.1'
      await auditInfo(archive)
      await rename(auditFile, archive)
    }
    const create = !current || rotate
    const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK
    const h = await open(auditFile, create ? flags | constants.O_CREAT | constants.O_EXCL : flags, 0o600)
    try {
      const info = await h.stat()
      if (!info.isFile() || info.nlink !== 1 || info.size + bytes > config.maxAuditBytes ||
          (!create && (info.dev !== current.dev || info.ino !== current.ino)))
        rulesFail('audit-unavailable')
      await h.writeFile(text)
      await h.sync()
    } finally {
      await h.close()
    }
  }
  function audit(record) {
    const task = auditQueue.then(async () => {
      const text = JSON.stringify({ version: 1, time: Date.now(), ...record }) + '\n'
      const bytes = Buffer.byteLength(text)
      if (bytes > config.maxStateBytes || bytes > config.maxAuditBytes) rulesFail('audit-unavailable')
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      // 进程内排队，跨进程将检查大小、轮换和追加放在同一把锁内。
      await withLock(auditFile + '.lock', () => appendAudit(text, bytes), { waitMs: 3000 })
    })
    auditQueue = task.catch(() => {})
    return task
  }
  return {
    read,
    audit,
    create: (revision, candidate, options, valid) =>
      transaction(
        revision,
        (rules) => {
          const pattern = choosePattern(approvalPattern(candidate.argv), options),
            same = rules.find(
              r => sameRuleTarget(r, candidate) && JSON.stringify(r.pattern) === JSON.stringify(pattern),
            )
          if (!same && rules.length >= config.maxRules) rulesFail('state-limit')
          if (pattern.fixed.length + pattern.optional.length > config.maxArgs) rulesFail('state-limit')
          const rule = {
            id: same?.id ?? randomUUID(),
            projectKey: candidate.project.key,
            projectPath: candidate.project.path,
            cwd: candidate.cwd,
            executable: candidate.executable,
            invocation: basename(candidate.argv[0]),
            identity: candidate.identity,
            sandboxMode: candidate.sandboxMode,
            pattern,
            enabled: true,
            createdAt: same?.createdAt ?? Date.now(),
          }
          return [...rules.filter((r) => r.id !== rule.id), rule]
        },
        valid,
      ),
    change: (revision, id, action) =>
      transaction(revision, (rules) => {
        if (!['enable', 'disable', 'remove'].includes(action) || !rules.some((r) => r.id === id))
          rulesFail('invalid-input')
        return action === 'remove'
          ? rules.filter((r) => r.id !== id)
          : rules.map((r) => (r.id === id ? { ...r, enabled: action === 'enable' } : r))
      }),
    dispose: () => Promise.allSettled([dispose(), auditQueue]),
  }
}
