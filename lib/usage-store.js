/** 按需刷新会话摘要。仅官方服务读取日志；本模块只读日志元数据并写自己的缓存。 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, writeFile, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { DIGEST_VERSION, usageTimestamp, usageCountValid } from './usage-digest.js'

const hash = value => createHash('sha256').update(value).digest('hex')
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = value => value === null || typeof value === 'string'
const numeric = (value, keys) => object(value) && keys.every(k => Number.isFinite(value[k]))
const counts = (value, keys) => keys.every(k => usageCountValid(value[k]))
const timed = row => object(row) && usageTimestamp(row.t)
const maybeNumeric = (value, keys) => keys.every(k => value[k] === null || Number.isFinite(value[k]))
function valid(entry) {
  const d = entry?.digest
  if (entry?.version !== DIGEST_VERSION || typeof entry.key !== 'string' || !object(d) || typeof d.deleted !== 'boolean') return false
  const s = d.session
  if (!numeric(s, ['snap']) || !usageTimestamp(s.created) || !counts(s, ['req','turns','lastPrompt']) || typeof s.s !== 'string' || typeof s.ws !== 'string' || !text(s.preset) || !text(s.title)) return false
  if (s.wsKey !== undefined && (typeof s.wsKey !== 'string' || !/^[a-f0-9]{64}$/.test(s.wsKey))) return false
  if (d.incomplete !== undefined && typeof d.incomplete !== 'boolean') return false
  if (!['rows', 'tools', 'retryLog', 'turnEnds'].every(k => Array.isArray(d[k]))) return false
  if (!d.rows.every(r => timed(r) && counts(r, ['input','rd','wr','out','reas','prompt','retries','attempts']) && usageCountValid(r.input + r.rd + r.wr + r.out) && r.s === s.s
    && maybeNumeric(r, ['ttft','dur','dec','turn','gap','hit']) && ['main','attempt','compaction'].includes(r.kind)
    && [r.m,r.p,r.preset].every(text) && [null,'first','resume','system','header'].includes(r.reason)
    && (r.comp === undefined || numeric(r.comp, ['sys','tools','inject','msg','reas','res','comp']))
    && (r.added === undefined || Number.isSafeInteger(r.added) && r.added > 0))) return false
  if (!d.tools.every(r => timed(r) && Number.isFinite(r.ms) && usageCountValid(r.tok) && r.s === s.s && typeof r.name === 'string' && typeof r.err === 'boolean')) return false
  if (!d.retryLog.every(r => timed(r) && r.s === s.s && [r.p,r.code,r.why].every(text) && maybeNumeric(r, ['status']))) return false
  return d.turnEnds.every(r => timed(r) && r.s === s.s && [r.p,r.kind,r.code].every(text))
}

/** 已删除会话没有日志可重算。只投影已验证的共有字段，旧文件保持原版本。 */
function readEntry(name, entry, includeCandidates = false) {
  // 版本 4 有准确的新增工具数和模型用量，仍可用于每日锁价。活会话在刷新时补工作区键。
  if (entry?.version === 4 && typeof entry.key === 'string' && entry.digest) {
    if (entry.digest.deleted && entry.digest.session?.title !== null) return
    const key = includeCandidates && !entry.digest.deleted ? 'legacy:' + entry.key : entry.key
    entry = { ...entry, version: DIGEST_VERSION, key }
  }
  if ([1, 2, 3].includes(entry?.version) && (entry.digest?.deleted === true || includeCandidates && entry.digest?.deleted === false)) {
    if ((entry.digest.deleted && entry.digest.session?.title !== null) || !/^(?:[a-f0-9]{64}|live:[a-f0-9-]{36}:\d+)$/.test(entry.key)) return
    if (!Array.isArray(entry.digest.rows) || !entry.digest.rows.every(object)) return
    const rows = entry.digest.rows.map(({ added, ...row }) => row)
    // 旧版活摘要仅作候选。仍有日志时不能命中，已删除时沿用清标题的保存路径。
    const key = entry.digest.deleted ? entry.key : 'legacy:' + entry.key
    entry = { ...entry, key, version: DIGEST_VERSION, digest: { ...entry.digest, rows, addedUnknown: true } }
  }
  if (valid(entry) && name === `${hash(entry.digest.session.s)}.json`) return entry
}

/**
 * 创建缓存。冷会话使用官方 location 的文件元数据，活会话使用对象身份和 seq。
 * 持久层没有可复用文件位置时，revision 只在当前服务实例内复用。
 * 一个会话读取失败时留着上次的摘要，其他会话照常；被删除的会话留下数字，不留标题。
 * @param {object} options dir、sessionQuery、digest，变更观察所需的 sessionPersistence、sessions，以及可选的 logger。
 * @returns {{refresh: function(AbortSignal=): Promise<object[]>, unreadable: function(): number}} 共享刷新入口，单个调用取消不影响其他调用；上一轮读取失败的会话数。
 */
export function createUsageStore({ dir, sessionQuery, digest, sessionPersistence, sessions, logger = console }) {
  const cache = new Map(), identities = new WeakMap(), epoch = randomUUID(), singleFlights = new Map()
  let loaded, flight, unreadable = 0, version = 0
  const file = id => join(dir, `${hash(id)}.json`)
  const ensureLoaded = () => {
    loaded ??= load().catch(error => { loaded = undefined; throw error })
    return loaded
  }
  async function load() {
    let names
    try { names = await readdir(dir) } catch (e) { if (e.code === 'ENOENT') return; throw e }
    for (const name of names) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue
      let entry
      try { entry = JSON.parse(await readFile(join(dir, name), 'utf8')) } catch (e) { if (e instanceof SyntaxError || e.code === 'ENOENT') continue; throw e }
      entry = readEntry(name, entry, true)
      if (entry) { cache.set(entry.digest.session.s, entry); version++ }
    }
  }
  async function save(id, entry, signal) {
    signal?.throwIfAborted()
    await mkdir(dir, { recursive: true })
    const target = file(id), temp = `${target}.${randomUUID()}.tmp`
    try {
      await writeFile(temp, `${JSON.stringify(entry)}\n`, { flag: 'wx', mode: 0o600, ...(signal ? { signal } : {}) })
      signal?.throwIfAborted()
      await rename(temp, target)
      cache.set(id, entry)
      version++
    } finally { await rm(temp, { force: true }) }
  }
  function liveKey(live) {
    if (!identities.has(live)) identities.set(live, randomUUID())
    return `live:${identities.get(live)}:${live.seq}`
  }
  async function keyOf(record, persisted, signal) {
    const live = sessions?.get(record.header.id)
    if (live) return liveKey(live)
    if (record.live) throw new Error('usage source changed')
    const snapshot = persisted.get(record.header.id)
    if (!snapshot) throw new Error('usage source unavailable')
    if (snapshot.location?.kind === 'jsonl' && record.formatStatus === 'current') {
      const info = await stat(snapshot.location.path, { bigint: true })
      signal?.throwIfAborted()
      return hash(['tool-result-once', snapshot.location.path, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':'))
    }
    if (!identities.has(sessionPersistence)) identities.set(sessionPersistence, randomUUID())
    return hash(`${epoch}:${identities.get(sessionPersistence)}:${snapshot.revision}`)
  }
  /** @param {AbortSignal} signal 这一轮的取消信号。@param {Promise[]} singles 登记这一轮时已在途的单会话刷新（已吞掉拒绝）。 */
  async function run(signal, singles) {
    await ensureLoaded()
    // 等登记时已在途的单会话写入收尾，避免与全量刷新并发写同一个摘要文件。
    if (singles.length > 0) await Promise.all(singles)
    signal.throwIfAborted()
    const records = await sessionQuery.listSessions(signal)
    const persisted = new Map((await sessionPersistence?.list({ signal }) ?? []).map(s => [s.header.id, s]))
    const present = new Set(records.map(r => r.header.id))
    const failed = new Set()
    for (const record of records) {
      signal.throwIfAborted()
      const id = record.header.id
      try {
        const key = await keyOf(record, persisted, signal), previous = cache.get(id)
        // 被删除时标题已经清掉，会话重新出现要重读。
        if (previous?.key !== key || previous.digest.deleted) {
          const source = await sessionQuery.readSession(id)
          signal.throwIfAborted()
          await save(id, { version: DIGEST_VERSION, key, digest: { ...digest(source), deleted: false } }, signal)
        }
      } catch (error) {
        if (signal.aborted) throw error
        failed.add(id)
        logger.warn?.(`dsh-workbench/usage: 会话 ${id} 读取失败：${String(error?.message ?? error)}`)
      }
      await setImmediate()
    }
    for (const [id, previous] of cache) {
      if (previous.digest.incomplete) failed.add(id)
      if (present.has(id) || previous.digest.deleted) continue
      const session = { ...previous.digest.session, title: null }
      await save(id, { ...previous, digest: { ...previous.digest, session, deleted: true } }, signal)
    }
    signal.throwIfAborted()
    unreadable = failed.size
    return [...cache.values()].map(e => e.digest)
  }
  async function runOne(id, signal) {
    await ensureLoaded()
    signal.throwIfAborted()
    const live = sessions?.get(id)
    if (live) {
      const key = liveKey(live), previous = cache.get(id)
      if (previous?.key === key && !previous.digest.deleted) return previous.digest
      try {
        const source = await sessionQuery.readSession(id)
        signal.throwIfAborted()
        await save(id, { version: DIGEST_VERSION, key, digest: { ...digest(source), deleted: false } }, signal)
      } catch (error) {
        if (signal.aborted) throw error
        logger.warn?.(`dsh-workbench/usage: 会话 ${id} 读取失败：${String(error?.message ?? error)}`)
      }
      return cache.get(id)?.digest
    }
    const records = await sessionQuery.listSessions(signal)
    const record = records.find(r => r.header.id === id)
    if (!record) {
      const previous = cache.get(id)
      if (previous && !previous.digest.deleted) {
        const session = { ...previous.digest.session, title: null }
        await save(id, { ...previous, digest: { ...previous.digest, session, deleted: true } }, signal)
      }
      return cache.get(id)?.digest
    }
    const persisted = new Map((await sessionPersistence?.list({ signal }) ?? []).map(s => [s.header.id, s]))
    try {
      const key = await keyOf(record, persisted, signal), previous = cache.get(id)
      if (previous?.key !== key || previous.digest.deleted) {
        const source = await sessionQuery.readSession(id)
        signal.throwIfAborted()
        await save(id, { version: DIGEST_VERSION, key, digest: { ...digest(source), deleted: false } }, signal)
      }
    } catch (error) {
      if (signal.aborted) throw error
      logger.warn?.(`dsh-workbench/usage: 会话 ${id} 读取失败：${String(error?.message ?? error)}`)
    }
    return cache.get(id)?.digest
  }
  function attachFlight(slot, signal) {
    slot.users++
    return new Promise((resolve, reject) => {
      let settled = false
      const done = (fn, value) => {
        if (settled) return
        settled = true; signal?.removeEventListener('abort', abort); slot.users--
        if (slot.users === 0) slot.controller.abort()
        fn(value)
      }
      const abort = () => done(reject, signal.reason)
      signal?.addEventListener('abort', abort, { once: true })
      slot.promise.then(value => done(resolve, value), error => done(reject, error))
    })
  }
  function refresh(signal) {
    if (signal?.aborted) return Promise.reject(signal.reason)
    if (!flight || flight.controller.signal.aborted) {
      const controller = new AbortController(), next = { controller, users: 0 }
      // 取消不能撤销已提交的 rename；下一轮须等旧轮的提交和清理结束。
      const previous = flight?.promise.catch(() => {})
      // 两边都只等登记自己时已经在途的那一方：后登记的单会话刷新会等这一轮，这里不能再等它，否则永久互等。
      const singles = [...singleFlights.values()].map(item => item.promise.catch(() => {}))
      next.promise = Promise.resolve(previous).then(() => run(controller.signal, singles)).finally(() => { if (flight === next) flight = undefined })
      flight = next
    }
    return attachFlight(flight, signal)
  }
  /** 仅刷新目标会话的摘要（供单会话 turns 查询使用，避免扫描其余全部历史会话）。 */
  function refreshOne(id, signal) {
    if (signal?.aborted) return Promise.reject(signal.reason)
    let slot = singleFlights.get(id)
    if (!slot || slot.controller.signal.aborted) {
      const controller = new AbortController(), next = { controller, users: 0 }
      const previous = slot?.promise.catch(() => {})
      // 只等登记时已在途的全库刷新：它只等比它先登记的，不会反过来等这一轮；等它写完再定向读，不多读也没并发写。
      const full = flight?.promise.catch(() => {})
      next.promise = Promise.resolve(previous).then(() => full).then(() => runOne(id, controller.signal)).finally(() => { if (singleFlights.get(id) === next) singleFlights.delete(id) })
      singleFlights.set(id, next)
      slot = next
    }
    return attachFlight(slot, signal)
  }
  return { refresh, refreshOne, unreadable: () => unreadable, version: () => version }
}

/**
 * 读磁盘上的摘要，只取请求行。不刷新，给只需要大致统计的页面用（缓存寿命）。
 * @param {string} dir 摘要目录。
 * @returns {Promise<object[]>} 所有有效摘要的请求行；目录不存在时是空的。
 */
export async function readDigestRows(dir) {
  let names
  try { names = await readdir(dir) } catch (e) { if (e.code === 'ENOENT') return []; throw e }
  const rows = []
  for (const name of names) {
    if (!/^[a-f0-9]{64}\.json$/.test(name)) continue
    let entry
    try { entry = JSON.parse(await readFile(join(dir, name), 'utf8')) } catch (e) { if (e instanceof SyntaxError || e.code === 'ENOENT') continue; throw e }
    const saved = readEntry(name, entry)
    if (saved) rows.push(...saved.digest.rows)
  }
  return rows
}
