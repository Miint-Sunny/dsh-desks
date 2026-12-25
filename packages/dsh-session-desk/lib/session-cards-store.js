/**
 * session-cards.json 保存上一次选的模型、父子关系、通知版本与交付状态、连续唤醒计数。
 * 父会话日志负责恢复卡片。动作已执行但未能记账时，单独保留回执以便重试时补写。
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { tryLock } from './file-lock.js'
import { readJsonConfig, registerJsonConfigRoute, writeJsonConfig } from './data-dir.js'
import { defaultOwnSessionPrefs, ownSessionPrefsOf } from './session-cards-state.js'

// 同一宿主内的行重载共用进行中的动作；只有父会话拒绝记账才需要留下回执。
const activeDeliveries = new Map()
const unwrittenReceipts = new Map()

/** 按 profile、父会话和卡片隔离。文件名不直接使用日志中的 ID。 */
export function askDelivery(dir, sessionId, cardId) {
  const filename = createHash('sha256').update(JSON.stringify([sessionId, cardId])).digest('hex') + '.json'
  const directory = join(dir, 'session-card-receipts')
  const file = join(directory, filename)
  return {
    claim() {
      if (activeDeliveries.has(file)) return false
      activeDeliveries.set(file, 'preparing')
      return true
    },
    release() { activeDeliveries.delete(file) },
    // 撤回和过期可以中止准备，不能覆盖已经发出的消息或尚未补记的回执。
    decision() {
      const phase = activeDeliveries.get(file)
      if (phase && phase !== 'preparing') return { reason: phase }
      const receipt = this.read()
      if (receipt) return { reason: receipt.record.action === 'start' ? 'started' : 'here', receipt }
    },
    mark(phase) {
      if (activeDeliveries.has(file)) activeDeliveries.set(file, phase)
    },
    read() {
      if (unwrittenReceipts.has(file)) return unwrittenReceipts.get(file)
      let saved
      try {
        saved = JSON.parse(readFileSync(file, 'utf8'))
      } catch (error) {
        if (error.code === 'ENOENT') return undefined
        throw error
      }
      const record = saved?.record
      if (saved?.sessionId !== sessionId || record?.cardId !== cardId
        || (record.action !== 'here' && record.action !== 'start')
        || (record.action === 'start' && (typeof record.childId !== 'string' || !isRecord(record.options)))
        || (record.remember !== undefined && record.remember !== (record.action === 'start' ? 'always-new' : 'always-here'))
        || typeof saved.notSaved !== 'boolean') throw new Error('invalid session card delivery receipt')
      return saved
    },
    save(receipt) {
      // 即使存回执的磁盘也暂时不可写，本次宿主运行期间仍不能再次执行动作。
      unwrittenReceipts.set(file, receipt)
      writeJsonConfig(directory, filename, receipt)
      unwrittenReceipts.delete(file)
    },
    clear() {
      unwrittenReceipts.delete(file)
      try { unlinkSync(file) } catch (error) { if (error.code !== 'ENOENT') throw error }
    },
  }
}

/** 卡片 A 设置文件名（放在 `$DSH_HOME/dsh-workbench/` 下）。 */
export const SESSION_CARDS_PREFS_FILE = 'session-cards-prefs.json'
/** 卡片 A 设置的 GET/POST 路由。 */
export const SESSION_CARDS_PREFS_PATH = '/api/dsh-workbench.session-cards.prefs'

/** 最多记多少个开出来的会话，多了丢最早开的。 */
export const MAX_CHILDREN = 500

/** 空存档。 */
export function emptyCardsStore() {
  return { version: 1, lastModel: null, children: {}, notices: {}, wakeups: {}, noticeSeq: 0, noticeVersion: 0 }
}

/** 普通对象。 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 读存档：形状不对的部分丢掉，不抛错（存档是文件边界，坏了按空的来）。
 * @param {unknown} value 文件里的 JSON。
 * @returns {ReturnType<typeof emptyCardsStore>} 规范化后的存档。
 */
export function parseCardsStore(value) {
  const store = emptyCardsStore()
  if (!isRecord(value)) return store
  const model = value.lastModel
  if (isRecord(model) && typeof model.provider === 'string' && typeof model.model === 'string') {
    store.lastModel = { provider: model.provider, model: model.model }
  }
  if (isRecord(value.children)) {
    for (const [id, link] of Object.entries(value.children)) {
      if (isRecord(link) && typeof link.parentId === 'string' && typeof link.cardId === 'string'
        && typeof link.title === 'string' && Number.isFinite(link.startedAt)) {
        store.children[id] = { parentId: link.parentId, cardId: link.cardId, title: link.title, startedAt: link.startedAt }
      }
    }
  }
  if (isRecord(value.notices)) {
    for (const [parentId, children] of Object.entries(value.notices)) {
      if (!isRecord(children)) continue
      const parsed = {}
      for (const [childId, notice] of Object.entries(children)) {
        if (!isRecord(notice) || notice.parentId !== parentId || notice.childId !== childId
          || typeof notice.cardId !== 'string' || typeof notice.title !== 'string'
          || typeof notice.state !== 'string' || typeof notice.last !== 'string'
          || !Number.isFinite(notice.sequence) || typeof notice.delivered !== 'boolean'
          || typeof notice.userTurn !== 'boolean') continue
        if (notice.deliveryId !== undefined && typeof notice.deliveryId !== 'string') continue
        if (notice.version !== undefined && (!Number.isSafeInteger(notice.version) || notice.version < 0)) continue
        parsed[childId] = {
          parentId, childId, cardId: notice.cardId, title: notice.title,
          state: notice.state, last: notice.last, sequence: notice.sequence,
          version: Number.isSafeInteger(notice.version) ? notice.version : notice.sequence,
          reportedAt: Number.isFinite(notice.reportedAt) ? notice.reportedAt : notice.sequence,
          delivered: notice.delivered, userTurn: notice.userTurn,
          ...(notice.deliveryId === undefined ? {} : { deliveryId: notice.deliveryId }),
        }
      }
      if (Object.keys(parsed).length > 0) store.notices[parentId] = parsed
    }
  }
  if (isRecord(value.wakeups)) {
    for (const [parentId, wakeup] of Object.entries(value.wakeups)) {
      if (!isRecord(wakeup) || !Number.isSafeInteger(wakeup.count) || wakeup.count < 0) continue
      store.wakeups[parentId] = {
        count: wakeup.count,
        ...(typeof wakeup.reason === 'string' ? { reason: wakeup.reason } : {}),
      }
    }
  }
  if (Number.isSafeInteger(value.noticeSeq) && value.noticeSeq >= 0) store.noticeSeq = value.noticeSeq
  if (Number.isSafeInteger(value.noticeVersion) && value.noticeVersion >= 0) store.noticeVersion = value.noticeVersion
  for (const children of Object.values(store.notices)) {
    for (const notice of Object.values(children)) {
      store.noticeSeq = Math.max(store.noticeSeq, notice.sequence)
      store.noticeVersion = Math.max(store.noticeVersion, notice.version)
    }
  }
  return store
}

/** 记下一条子会话通知；每个子会话只保留最新状态，新的状态会重新变为待交付。 */
export function withNotice(store, parentId, childId, notice) {
  const previous = store.notices[parentId]?.[childId]
  const reportedAt = Number.isFinite(notice.reportedAt) ? notice.reportedAt : Date.now()
  if (previous !== undefined && reportedAt < previous.reportedAt) return store
  const sequence = reportedAt
  const version = store.noticeVersion + 1
  const parent = { ...(store.notices[parentId] ?? {}) }
  parent[childId] = {
    parentId, childId, cardId: notice.cardId, title: notice.title,
    state: notice.state, last: notice.last, sequence, version, delivered: false,
    userTurn: notice.userTurn === true,
    reportedAt,
  }
  return {
    ...store, noticeSeq: Math.max(store.noticeSeq, sequence), noticeVersion: version,
    notices: { ...store.notices, [parentId]: parent },
  }
}

/** 把已投递的通知标记为已交付。 */
export function deliveredNotices(store, parentId, deliveries) {
  const current = store.notices[parentId]
  if (current === undefined) return store
  const wanted = new Map(deliveries.map(delivery => [delivery.childId, delivery]))
  const next = { ...current }
  for (const [childId, notice] of Object.entries(current)) {
    const expected = wanted.get(childId)
    if (expected !== undefined && typeof expected.deliveryId === 'string'
      && notice.version === expected.version
      && notice.deliveryId === expected.deliveryId) {
      next[childId] = { ...notice, delivered: true }
    }
  }
  return { ...store, notices: { ...store.notices, [parentId]: next } }
}

/** 在投递通知前持久化消息 ID，以便重启后检查收件箱和会话日志并避免重复投递。 */
export function withNoticeDelivery(store, parentId, deliveries, deliveryId) {
  const current = store.notices[parentId]
  if (current === undefined) return store
  const wanted = new Map(deliveries.map(notice => [notice.childId, notice]))
  const next = { ...current }
  for (const [childId, notice] of Object.entries(current)) {
    const expected = wanted.get(childId)
    if (expected !== undefined && notice.delivered === false
      && notice.version === expected.version && notice.deliveryId === expected.deliveryId) {
      next[childId] = { ...notice, deliveryId }
    }
  }
  return { ...store, notices: { ...store.notices, [parentId]: next } }
}

/** 取一个父会话尚未交付的通知，按最近一次回报时间排列。 */
export function pendingNoticesOf(store, parentId) {
  return Object.values(store.notices[parentId] ?? {}).filter(notice => notice.delivered === false)
    .sort((left, right) => left.reportedAt - right.reportedAt || left.childId.localeCompare(right.childId))
}

/** 取或增加父会话连续自动唤醒次数。 */
export function withWakeup(store, parentId, reason = undefined) {
  const current = store.wakeups[parentId] ?? { count: 0 }
  return {
    ...store,
    wakeups: {
      ...store.wakeups,
      [parentId]: { count: current.count + 1, ...(reason === undefined ? {} : { reason }) },
    },
  }
}

/** 用户在父会话里说话后清零连续自动唤醒次数，并记下上一轮结果。 */
export function resetWakeup(store, parentId, reason = undefined) {
  return {
    ...store,
    wakeups: {
      ...store.wakeups,
      [parentId]: { count: 0, ...(reason === undefined ? {} : { reason }) },
    },
  }
}

/** 取父会话的连续自动唤醒次数和上一轮结果。 */
export function wakeupOf(store, parentId) {
  return store.wakeups[parentId] ?? { count: 0 }
}

/**
 * 记下一个开出来的会话，超过上限丢最早开的。
 * @param {object} store 存档。
 * @param {string} childId 新会话。
 * @param {{parentId: string, cardId: string, title: string, startedAt: number}} link 它挂在哪。
 * @returns {object} 新存档。
 */
export function withChild(store, childId, link) {
  const children = { ...store.children, [childId]: { ...link } }
  const ids = Object.keys(children)
  if (ids.length > MAX_CHILDREN) {
    ids.sort((a, b) => children[a].startedAt - children[b].startedAt)
    for (const id of ids.slice(0, ids.length - MAX_CHILDREN)) delete children[id]
  }
  return { ...store, children }
}

/**
 * 忘掉一个开出来的会话（开到一半失败的）。
 * @param {object} store 存档。
 * @param {string} childId 新会话。
 * @returns {object} 新存档；本来就没有时原样返回。
 */
export function withoutChild(store, childId) {
  if (!Object.hasOwn(store.children, childId)) return store
  const children = { ...store.children }
  delete children[childId]
  return { ...store, children }
}

/**
 * 关联会话清单要的父子记录：每个开出来的会话挂在哪个会话、卡片题目、开出的时间，
 * 以及同一对父子最近一次回报的状态和时间。最近一句不在这里：它在父会话的卡片上。纯函数。
 * @param {object} store parseCardsStore 读出的存档。
 * @returns {Array<{childId: string, parentId: string, title: string, startedAt: number, state?: string, reportedAt?: number}>} 按开出时间排的记录。
 */
export function linksOf(store) {
  return Object.entries(store.children)
    .map(([childId, link]) => {
      const notice = store.notices[link.parentId]?.[childId]
      return {
        childId, parentId: link.parentId, title: link.title, startedAt: link.startedAt,
        ...(notice === undefined ? {} : { state: notice.state, reportedAt: notice.reportedAt }),
      }
    })
    .sort((a, b) => a.startedAt - b.startedAt || (a.childId < b.childId ? -1 : 1))
}

/**
 * 文件存档：写时独占，重读后只合并本次变动。
 * @param {string} file 存档路径。
 * @returns {object} 存档接口。
 */
export function createCardsStore(file) {
  const pending = new Set()
  const read = () => {
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'))
      if (data?.version !== 1 || !isRecord(data.children)) throw new Error('invalid session card store')
      return parseCardsStore(data)
    } catch (error) {
      if (error.code === 'ENOENT') return emptyCardsStore()
      throw error
    }
  }
  // 原子替换会更换文件身份。先取标记再读内容，期间若又被替换，下一次查询会重新读。
  const stamp = () => {
    const info = statSync(file, { bigint: true, throwIfNoEntry: false })
    return info ? [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':') : null
  }
  let version = stamp()
  let previous = read()
  let indexed, parents
  const view = () => {
    try {
      const current = stamp()
      if (current !== version) {
        previous = read()
        version = current
      }
    } catch {
      // 临时不可读仍沿用上次的规则。写路径必须先在锁内成功重读。
    }
    return previous
  }
  const update = change => {
    mkdirSync(dirname(file), { recursive: true })
    const unlock = tryLock(file + '.lock')
    if (!unlock) throw new Error('session card store is locked by another process')
    try {
      let store = read()
      for (const id of pending) store = withoutChild(store, id)
      const next = change(store)
      if (next === store && pending.size === 0) return false
      writeJsonConfig(dirname(file), basename(file), next)
      previous = next
      try { version = stamp() } catch { version = undefined }
      pending.clear()
      return next !== store
    } finally {
      unlock()
    }
  }
  return {
    lastModel: () => view().lastModel ?? undefined,
    setLastModel(model) {
      update(store => ({ ...store, lastModel: { provider: model.provider, model: model.model } }))
    },
    linkOf(id) {
      const { children } = view()
      return !pending.has(id) && Object.hasOwn(children, id) ? children[id] : undefined
    },
    roleOf(id) {
      const { children } = view()
      if (!pending.has(id) && Object.hasOwn(children, id)) return 'child'
      if (indexed !== children) {
        indexed = children
        parents = new Set(Object.values(children).map(link => link.parentId))
      }
      return parents.has(id) ? 'parent' : undefined
    },
    links() {
      return linksOf(view())
    },
    childrenOf(parentId) {
      return Object.entries(view().children).filter(([, link]) => link.parentId === parentId)
        .map(([childId, link]) => ({ childId, ...link }))
    },
    addChild(childId, link) {
      update(store => withChild(store, childId, link))
    },
    removeChild(childId) {
      pending.add(childId)
      update(store => store)
    },
    noticeVersionOf(parentId, childId) {
      return view().notices[parentId]?.[childId]?.version
    },
    addNotice(parentId, childId, notice, expectedVersion) {
      return update(store => {
        const link = store.children[childId]
        if (link?.parentId !== parentId || link.cardId !== notice.cardId) return store
        const current = store.notices[parentId]?.[childId]
        // 同一毫秒内也可能产生多次回报，重试时不能替换其他进程已经写入的新版本。
        if (current && current.version !== expectedVersion && current.reportedAt >= notice.reportedAt) return store
        return withNotice(store, parentId, childId, notice)
      })
    },
    pendingNotices(parentId) {
      return pendingNoticesOf(view(), parentId)
    },
    pendingParentIds() {
      return Object.entries(view().notices)
        .filter(([, notices]) => Object.values(notices).some(notice => notice.delivered === false))
        .map(([parentId]) => parentId)
    },
    markNoticesDelivered(parentId, deliveries) {
      update(store => deliveredNotices(store, parentId, deliveries))
    },
    prepareNoticeDelivery(parentId, deliveries, deliveryId) {
      update(store => withNoticeDelivery(store, parentId, deliveries, deliveryId))
    },
    wakeupCount(parentId) {
      return wakeupOf(view(), parentId).count
    },
    wakeupReason(parentId) {
      return wakeupOf(view(), parentId).reason
    },
    incrementWakeup(parentId) {
      update(store => withWakeup(store, parentId))
    },
    resetWakeup(parentId, reason) {
      update(store => resetWakeup(store, parentId, reason))
    },
    setWakeupReason(parentId, reason) {
      update(store => ({ ...store, wakeups: { ...store.wakeups, [parentId]: { ...wakeupOf(store, parentId), reason } } }))
    },
  }
}

/**
 * 读卡片 A 的「模型提议另开会话时」设置（session-cards-prefs.json）；没有或坏了当 ask，不写回。
 * @param {string} dir 数据目录。
 * @returns {{ownSession: 'ask' | 'always-new' | 'always-here'}} 设置。
 */
export const readOwnSessionPrefs = dir => readJsonConfig(dir, SESSION_CARDS_PREFS_FILE, ownSessionPrefsOf, defaultOwnSessionPrefs)

/**
 * 原子写卡片 A 的设置（session-cards-prefs.json）。
 * @param {string} dir 数据目录。
 * @param {unknown} prefs 要写的设置。
 * @returns {void}
 */
export const writeOwnSessionPrefs = (dir, prefs) => writeJsonConfig(dir, SESSION_CARDS_PREFS_FILE, ownSessionPrefsOf(prefs))

/**
 * 注册卡片 A 设置的 GET/POST 路由：GET 回当前设置，POST 校验并保存。
 * @param {object} scope 带有 connection 服务的插件作用域（进来前已过鉴权）。
 * @param {object} [options] 注入项：dir 覆盖数据目录（测试用）。
 * @returns {() => void} 注销函数。
 */
export function applySessionCardsPrefsRoutes(scope, options = {}) {
  return registerJsonConfigRoute(scope, {
    path: SESSION_CARDS_PREFS_PATH,
    file: SESSION_CARDS_PREFS_FILE,
    parse: ownSessionPrefsOf,
    fallback: defaultOwnSessionPrefs,
    dir: options.dir,
  })
}
