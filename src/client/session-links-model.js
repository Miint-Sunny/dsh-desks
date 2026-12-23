/**
 * 关联会话（feat#367.3）的纯函数：宿主父子记录的解析和索引、会话面板「关联会话」清单每一行的状态和时间列、
 * 子会话「环境」分栏里的「来自」行、侧边栏缩进的相邻判断和样式、什么时候重读宿主的父子记录。
 * 不碰 DOM，node --test 直接可跑；界面在 session-links.js，父子记录在宿主的 session-cards.json。
 * 顶层名字都带 links 前缀：客户端各模块拼进同一个作用域，不能和别的模块重名。
 */
import { CARD_TURN_OUTCOMES } from '../../lib/session-cards-state.js'

/** 会话编号的样子（和宿主 session-cards.js 的 SESSION_ID 一致）；也保证能直接写进样式的属性选择器。 */
const LINKS_SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/u

/** 侧边栏子会话的缩进（样稿 B 版）。 */
const LINKS_INDENT_PX = 16

/** 普通对象。 */
function linksIsRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 读宿主 /api/dsh-workbench.session-cards.links 的回答（网络边界）：形状不对的单条记录丢掉。
 * @param {unknown} body 回答的 JSON。
 * @returns {Array<{childId: string, parentId: string, title: string, startedAt: number, state?: string, reportedAt?: number}> | undefined}
 *   父子记录；整份回答不对时 undefined（调用方保留上一次读到的）。
 */
export function linksParse(body) {
  if (!linksIsRecord(body) || body.ok !== true || !linksIsRecord(body.value) || !Array.isArray(body.value.links)) return undefined
  const links = []
  for (const item of body.value.links) {
    if (!linksIsRecord(item) || typeof item.childId !== 'string' || typeof item.parentId !== 'string'
      || !LINKS_SESSION_ID.test(item.childId) || !LINKS_SESSION_ID.test(item.parentId)
      || typeof item.title !== 'string' || !Number.isFinite(item.startedAt)) continue
    links.push({
      childId: item.childId, parentId: item.parentId, title: item.title, startedAt: item.startedAt,
      ...(typeof item.state === 'string' ? { state: item.state } : {}),
      ...(Number.isFinite(item.reportedAt) ? { reportedAt: item.reportedAt } : {}),
    })
  }
  return links
}

/**
 * 父子记录的两个索引。
 * @param {ReturnType<typeof linksParse>} links 父子记录。
 * @returns {{parentOf: Map<string, object>, childrenOf: Map<string, object[]>}} 子会话 → 记录；来源会话 → 它开出的记录（按开出时间）。
 */
export function linksIndex(links) {
  const parentOf = new Map()
  const childrenOf = new Map()
  for (const item of links ?? []) {
    parentOf.set(item.childId, item)
    const list = childrenOf.get(item.parentId)
    if (list === undefined) childrenOf.set(item.parentId, [item])
    else list.push(item)
  }
  return { parentOf, childrenOf }
}

/** 等待类交互对应的时间列简写（和官方侧边栏行尾同一个词）。 */
const LINKS_PENDING_KEYS = { waiting: 'links.compact.answer', approval: 'links.compact.approval', plan: 'links.compact.plan' }

/**
 * 卡片和关联清单共用。实时交互和运行状态优先。停下后用子会话自己的投影，父会话的回报可能
 * 还停在上一轮或上一次提问。只有已知空闲、但日志还有未闭合的一轮时，才把这一轮视为中断。
 */
export function linksChildState(status, entry, reported) {
  const kind = status?.pendingInteraction?.kind
  if (kind === 'question') return 'waiting'
  if (kind === 'approval') return 'approval'
  if (kind === 'plan-review') return 'plan'
  const running = status?.running ?? entry?.running
  if (running === true) return 'running'
  const outcome = entry?.projectionValues?.workbenchSessionCards?.turnOutcome
  if (outcome === 'open') return running === false ? 'interrupted' : 'running'
  if (CARD_TURN_OUTCOMES.includes(outcome)) return outcome
  if (CARD_TURN_OUTCOMES.includes(reported)) return reported
  if (running === false) return 'inactive'
  return ['waiting', 'approval', 'plan'].includes(reported) ? reported : 'running'
}

/** 会话现在的名字；没有时用卡片题目。 */
function linksTitleOf(entry, fallback) {
  return typeof entry?.displayTitle === 'string' && entry.displayTitle.trim() !== '' ? entry.displayTitle : fallback
}

/**
 * 「关联会话」清单的行，状态词用官方活动条目的七种状态。等待回答、审批、计划审阅是「需要处理」，时间列写简写；
 * 进行中交给官方计时；中断用官方取消图标，行尾写明中断。已归档和找不到的会话
 * 留一行，不跳转，时间列写原因（排序由官方面板做：文字时间排在已结束的最后）。
 * @param {{children: object[], byId: Record<string, object>, statuses: Map<string, object> | undefined, archivedIds: string[] | Set<string>}} input
 *   这个会话开出的记录、会话列表、官方的会话状态、已归档的会话。
 * @returns {Array<{id: string, text: string, status: string, time?: number | null, timeKey?: string, kind: 'live' | 'archived' | 'missing'}>} 行。
 */
export function linksItemsOf({ children, byId, statuses, archivedIds }) {
  const archived = archivedIds instanceof Set ? archivedIds : new Set(archivedIds ?? [])
  return (children ?? []).map((item) => {
    const entry = byId?.[item.childId]
    const base = { id: item.childId, text: linksTitleOf(entry, item.title) }
    if (archived.has(item.childId)) return { ...base, kind: 'archived', status: 'inactive', timeKey: 'links.archived' }
    if (entry === undefined) return { ...base, kind: 'missing', status: 'inactive', timeKey: 'links.missing' }
    const state = linksChildState(statuses?.get(item.childId), entry, item.state)
    const pending = LINKS_PENDING_KEYS[state]
    if (pending !== undefined) return { ...base, kind: 'live', status: 'attention', timeKey: pending }
    if (state === 'running') return { ...base, kind: 'live', status: 'running', time: undefined }
    if (state === 'interrupted') return { ...base, kind: 'live', status: 'canceled', timeKey: 'scard.state.interrupted' }
    const stopped = state === 'error' ? 'failed' : state === 'stopped' ? 'canceled' : state
    const time = Number.isFinite(entry.updatedAt) ? entry.updatedAt : Number.isFinite(item.reportedAt) ? item.reportedAt : null
    return { ...base, kind: 'live', status: stopped, time }
  })
}

/**
 * 子会话「环境」分栏里的「来自」行。
 * @param {{sessionId: string, parentOf: Map<string, object>, byId: Record<string, object>, archivedIds: string[] | Set<string>}} input
 * @returns {{parentId: string, title: string | undefined, kind: 'live' | 'archived' | 'missing'} | undefined} 来源会话；不是子会话时 undefined。
 */
export function linksFromOf({ sessionId, parentOf, byId, archivedIds }) {
  const item = parentOf?.get(sessionId)
  if (item === undefined) return undefined
  const archived = archivedIds instanceof Set ? archivedIds : new Set(archivedIds ?? [])
  const entry = byId?.[item.parentId]
  const title = entry === undefined ? undefined : linksTitleOf(entry, item.parentId)
  const kind = archived.has(item.parentId) ? 'archived' : entry === undefined ? 'missing' : 'live'
  return { parentId: item.parentId, title, kind }
}

/**
 * 侧边栏里要缩进的子会话：一行是子会话，往上数紧挨着的会话行，跳过同一来源的子会话，碰到的第一行是它的来源会话。
 * 中间隔着分组标题、「更多」行或别的会话就不缩进（按「最近更新」排序时子会话离开来源会话，只留行尾标记）。
 * @param {string[]} rowKeys 官方侧边栏各行的 data-row-key，按页面顺序。
 * @param {Map<string, {parentId: string}>} parentOf 子会话 → 记录。
 * @returns {Set<string>} 要缩进的子会话编号。
 */
export function linksIndented(rowKeys, parentOf) {
  const indented = new Set()
  const sessionAt = index => (typeof rowKeys[index] === 'string' && rowKeys[index].startsWith('session:') ? rowKeys[index].slice('session:'.length) : undefined)
  for (let index = 0; index < rowKeys.length; index += 1) {
    const id = sessionAt(index)
    const parentId = id === undefined ? undefined : parentOf.get(id)?.parentId
    if (parentId === undefined) continue
    for (let back = index - 1; back >= 0; back -= 1) {
      const above = sessionAt(back)
      if (above === parentId) { indented.add(id); break }
      if (above === undefined || parentOf.get(above)?.parentId !== parentId) break
    }
  }
  return indented
}

/**
 * 缩进的样式：给官方会话行（data-row-key="session:<编号>"）的第一个子元素加起始外边距，行的底色仍占满整行。
 * 官方改了行属性时选择器不再命中，侧边栏退回不缩进。
 * @param {Set<string>} ids 要缩进的子会话。
 * @returns {string} 样式文本；没有要缩进的时是空串。
 */
export function linksIndentCss(ids) {
  return [...ids].filter(id => LINKS_SESSION_ID.test(id))
    .map(id => `[data-row-key="session:${id}"]>:first-child{margin-inline-start:${LINKS_INDENT_PX}px}`)
    .join('\n')
}

/**
 * 会话列表里有没有没见过的会话（可能是刚开出的子会话，要重读父子记录）。
 * @param {Set<string>} seen 上次读父子记录时已有的会话。
 * @param {Record<string, unknown>} byId 现在的会话列表。
 * @returns {boolean} 有没见过的。
 */
export function linksUnseen(seen, byId) {
  for (const id of Object.keys(byId ?? {})) if (!seen.has(id)) return true
  return false
}

/**
 * 有没有子会话从进行中停下（宿主的回报状态会变，要重读父子记录）。
 * @param {Map<string, {running?: boolean}> | undefined} previous 上一次的官方会话状态。
 * @param {Map<string, {running?: boolean}> | undefined} next 这一次的。
 * @param {Set<string>} childIds 子会话。
 * @returns {boolean} 有子会话停下。
 */
export function linksStopped(previous, next, childIds) {
  if (previous === undefined || next === undefined) return false
  for (const id of childIds) {
    if (previous.get(id)?.running === true && next.get(id)?.running !== true) return true
  }
  return false
}
