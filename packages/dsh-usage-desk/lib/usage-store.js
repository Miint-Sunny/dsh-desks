/** 按需刷新会话摘要。仅官方服务读取日志；本模块只读日志元数据并写自己的缓存。 */
import { createHash, randomUUID } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from './atomic-file.js'
import { createSessionFold, DIGEST_VERSION, usageTimestamp, usageCountValid } from './usage-digest.js'
import { createPause } from './pacing.js'

// 逐个等待文件时，会话越多越慢。一批文件同时读取，结果仍按原来的顺序处理。
// DSH 的文件操作默认共用 4 个线程，一批更多只会让其他读写排队，总时间几乎不变。
const FILE_BATCH = 16
// 长日志分段折叠，每段之间可以让出主线程。
const EVENT_BATCH = 200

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

/** 读取目录中的摘要，有效的按目录顺序交给 use；目录不存在时没有摘要。 */
async function readEntries(dir, includeCandidates, use) {
  let names
  try { names = await readdir(dir) } catch (e) { if (e.code === 'ENOENT') return; throw e }
  names = names.filter(name => /^[a-f0-9]{64}\.json$/.test(name))
  const pause = createPause()
  const read = name => readFile(join(dir, name), 'utf8').catch(e => { if (e.code === 'ENOENT') return 'null'; throw e })
  for (let from = 0; from < names.length; from += FILE_BATCH) {
    const batch = names.slice(from, from + FILE_BATCH), texts = await Promise.all(batch.map(read))
    for (const [i, name] of batch.entries()) {
      let entry
      try { entry = JSON.parse(texts[i]) } catch (e) { if (e instanceof SyntaxError) continue; throw e }
      entry = readEntry(name, entry, includeCandidates)
      if (entry) use(entry)
      await pause()
    }
  }
}

/**
 * 创建缓存。冷会话使用官方 location 的文件元数据，活会话使用对象身份和 seq。
 * 持久层没有可复用文件位置时，revision 只在当前服务实例内复用。
 * 一个会话读取失败时留着上次的摘要，其他会话照常；被删除的会话留下数字，不留标题。
 * @param {object} options dir、sessionQuery，变更观察所需的 sessionPersistence、sessions，以及可选的 hasSessionData、logger。
 * @returns {{refresh: function(AbortSignal=): Promise<object[]>, unreadable: function(): number}} 共享刷新入口，单个调用取消不影响其他调用；上一轮读取失败的会话数。
 */
export function createUsageStore({ dir, sessionQuery, sessionPersistence, sessions, hasSessionData, logger = console }) {
  const cache = new Map(), identities = new WeakMap(), folds = new WeakMap(), epoch = randomUUID()
  let loaded, flight, unreadable = 0, version = 0
  const file = id => join(dir, `${hash(id)}.json`)
  const ensureLoaded = () => {
    loaded ??= readEntries(dir, true, entry => { cache.set(entry.digest.session.s, entry); version++ })
      .catch(error => { loaded = undefined; throw error })
    return loaded
  }
  async function save(id, entry, signal) {
    signal?.throwIfAborted()
    await writeFileAtomic(file(id), `${JSON.stringify(entry)}\n`, { mode: 0o600, check: () => signal?.throwIfAborted() })
    cache.set(id, entry)
    version++
  }
  function liveKey(live) {
    if (!identities.has(live)) identities.set(live, randomUUID())
    return `live:${identities.get(live)}:${live.seq}`
  }
  async function coldKey(record, persisted, signal) {
    if (record.live) throw new Error('usage source changed')
    const snapshot = persisted.get(record.header.id)
    if (!snapshot) throw new Error('usage source unavailable')
    if (snapshot.location?.kind === 'jsonl' && record.formatStatus === 'current') {
      const info = await stat(snapshot.location.path, { bigint: true })
      signal?.throwIfAborted()
      return hash(['visible-surface-and-preset', snapshot.location.path, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':'))
    }
    if (!identities.has(sessionPersistence)) identities.set(sessionPersistence, randomUUID())
    return hash(`${epoch}:${identities.get(sessionPersistence)}:${snapshot.revision}`)
  }
  async function foldAll(fold, events, signal, pause) {
    for (let from = 0; from < events.length; from += EVENT_BATCH) {
      fold.push(events.slice(from, from + EVENT_BATCH))
      await pause()
      signal.throwIfAborted()
    }
    return fold.result()
  }
  /** 活会话的事件只增不改。折叠状态随会话对象保留，下次刷新只处理新增的事件。 */
  async function foldLive(live, lease, signal, pause) {
    const { header, inheritedEventCount } = lease, end = lease.cursor + 1
    let state = folds.get(live)
    // 连同上次的最后一条一起读。它不再是同一个对象，说明日志已经换了，要从头折叠。
    let events = state?.count > 0 && state.count <= end ? await lease.data.readEvents(state.count - 1, end) : []
    if (events.length > 0 && events[0] === state.last && state.header === header && state.inheritedEventCount === inheritedEventCount) events = events.slice(1)
    else {
      state = { header, inheritedEventCount, fold: createSessionFold(header, inheritedEventCount), count: 0 }
      events = await lease.data.readEvents(0, end)
    }
    // 折叠中断时状态只处理了一部分，不能留给下次使用。
    folds.delete(live)
    signal.throwIfAborted()
    const value = await foldAll(state.fold, events, signal, pause)
    folds.set(live, { ...state, count: state.count + events.length, last: events.at(-1) ?? state.last })
    return value
  }
  async function refreshDigest(id, key, live, signal, pause) {
    let value
    if (sessionQuery.observeSession && (hasSessionData?.() ?? true)) {
      // 定点观察不会重新列举持久层。活会话仍可能增长，只读这次观察的前缀。
      const lease = await sessionQuery.observeSession(id, { projectionMode: 'none', signal })
      try {
        signal.throwIfAborted()
        if (live) value = await foldLive(live, lease, signal, pause)
        else {
          const events = await lease.data.readEvents(0, lease.cursor + 1)
          signal.throwIfAborted()
          value = await foldAll(createSessionFold(lease.header, lease.inheritedEventCount), events, signal, pause)
        }
      } finally {
        lease[Symbol.dispose]()
      }
    } else {
      // 只挂持久层、未挂 sessionData 的宿主仍可读完整日志。
      const { session, inheritedEventCount, events } = await sessionQuery.readSession(id)
      signal.throwIfAborted()
      value = await foldAll(createSessionFold(session, inheritedEventCount), events, signal, pause)
    }
    await save(id, { version: DIGEST_VERSION, key, digest: { ...value, deleted: false } }, signal)
  }
  async function run(signal) {
    await ensureLoaded()
    signal.throwIfAborted()
    const records = await sessionQuery.listSessions(signal)
    const persisted = new Map((await sessionPersistence?.list({ signal }) ?? []).map(s => [s.header.id, s]))
    const present = new Set(records.map(r => r.header.id))
    const failed = new Set(), pause = createPause()
    for (let from = 0; from < records.length; from += FILE_BATCH) {
      const batch = records.slice(from, from + FILE_BATCH)
      // 键总是先于日志内容取得，日志在这之后变化时，下次刷新会重读。
      const cold = batch.map(record => sessions?.get(record.header.id) ? undefined : coldKey(record, persisted, signal))
      for (const key of cold) key?.catch(() => {})
      for (const [i, record] of batch.entries()) {
        signal.throwIfAborted()
        const id = record.header.id
        try {
          const live = sessions?.get(id), previous = cache.get(id)
          const key = live ? liveKey(live) : await (cold[i] ?? coldKey(record, persisted, signal))
          // 被删除时标题已经清掉，会话重新出现要重读。
          if (previous?.key !== key || previous.digest.deleted) {
            await refreshDigest(id, key, live, signal, pause)
          }
        } catch (error) {
          if (signal.aborted) throw error
          failed.add(id)
          logger.warn?.(`dsh-workbench/usage: 会话 ${id} 读取失败：${String(error?.message ?? error)}`)
        }
        await pause()
      }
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
      next.promise = Promise.resolve(previous).then(() => run(controller.signal)).finally(() => { if (flight === next) flight = undefined })
      flight = next
    }
    return attachFlight(flight, signal)
  }
  return { refresh, unreadable: () => unreadable, version: () => version }
}

/**
 * 读磁盘上的摘要，只取请求行。不刷新，给只需要大致统计的页面用（缓存寿命）。
 * @param {string} dir 摘要目录。
 * @returns {Promise<object[]>} 所有有效摘要的请求行；目录不存在时是空的。
 */
export async function readDigestRows(dir) {
  const rows = []
  await readEntries(dir, false, entry => { for (const row of entry.digest.rows) rows.push(row) })
  return rows
}
