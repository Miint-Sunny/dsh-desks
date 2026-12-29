/**
 * 会话整理（dsh-workbench/organize 的网页部分）：
 * 给会话打颜色标签、标为未读，侧边栏多一个「会话」页（按日期或标签分组、筛选、批量打
 * 标签、改标签名字）。数据存宿主（organize.json，路由 /api/dsh-workbench.organize），
 * 这里是缓存加订阅：写走 POST 用回答更新；窗口重新获得焦点、连接重置时重读一次。
 *
 * 会话行菜单用 0.2.2 的 ctx.contextMenus（旧的 sidebar.workspaces.session.menu.item
 * 槽只兼容渲染、不再按 order 插位，不用），order 320 排在官方「分叉」（300）后面、
 * 「复制 Session ID」（450）前面。contextMenus 的动作没有「当前项打勾」的字段，当前
 * 标签的点旁带组件库的勾（放在图标元数据 icon.current 里，图标组件读它）。行首状态点
 * 挂 sidebar.session.row.leading：DSH 在官方状态点存在时自己画状态点，不渲染这个插槽。
 * 工作台只在官方行首空闲时补待决定、未完成或中断点，官方未读保持绿点，标签名同时
 * 写在悬停卡片（sidebar.session.row.hover）里。
 *
 * 未读状态由官方 uiSession.sessionStatus 提供，宿主负责存盘和恢复。本模块只读取这份
 * 官方状态来画行首、筛选和卡片，不在列表更新时写未读。
 *
 * 每个功能行一个模块，由 scripts/build-client.mjs 按顺序拼进 lib/client.js：模块之间
 * 共用同一个作用域，所以本模块的顶层名字都带 Organize/ORGANIZE 标记，不能和别的模块
 * 重名（test/client-bundle.test.mjs 查这一条）。
 */
import { PACKAGE_NAME } from './package.js'
import { listedSessions, mainViewSessionId, mountWindowFocusReload, sessionStatusKey, sessionWorkspaceName, defineFeature, isPlainKey } from './features.js'
import { ORGANIZE_DEFAULT_NAMES, ORGANIZE_LABEL_IDS, defaultOrganizeState } from '../../lib/organize-defaults.js'
import { mountModuleStyle } from './style.js'
import { createOrganizeStatusStore } from './organize-unread.js'

/** 本功能要的 DSH 服务（并进 main.js 的 INJECT，去重）；名字都在 0.2.2-rc.1 上验证过存在。 */
const ORGANIZE_INJECT = ['contextMenus', 'layout', 'uiWorkspace', 'shortcuts', 'workspaces', 'remoteAccess', 'conversation']

/** 本功能的中文界面文字；键以 `organize.` 开头。有 DSH 叫法的照 DSH 写（搜索会话、
 * 未分组、取消全选、无匹配会话、取消筛选、全选、完成、全部），DSH 没有的
 * 写进仓库根目录 ui-guard.json 的 allow.terms 并写原因。状态词在 copy.js（session.status.*），和命令面板共用。 */
const ORGANIZE_ZH = {
  'organize.panel': '会话',
  'organize.page.search': '搜索会话',
  'organize.page.byDate': '按日期',
  'organize.page.byLabel': '按标签',
  'organize.page.chipAll': '全部',
  'organize.none': '未分组',
  'organize.unread': '未读',
  'organize.status.waiting': '待处理',
  'organize.status.decision': '待决定',
  'organize.status.proposal': '提议新会话：{title}',
  'organize.status.interrupted': '中断',
  'organize.status.incomplete': '未完成',
  'organize.status.incompleteFallback': '任务清单有未完成的项',
  'organize.status.officialError': '运行出错',
  'organize.interrupted.manualStop': '已停止',
  'organize.interrupted.parentCancel': '父会话已停止本轮',
  'organize.interrupted.hookRejected': '执行钩子拒绝了本轮',
  'organize.interrupted.unknownCancel': '取消原因不明',
  'organize.interrupted.hostExit': 'DSH 在本轮完成前退出',
  'organize.interrupted.error': '运行出错：{detail}',
  'organize.status.lastStep': '最后一步：{step}',
  'organize.status.remaining': '另有 {n} 项未完成',
  'organize.selectAll': '全选',
  'organize.page.manage': '管理标签',
  'organize.page.manageDone': '完成',
  'organize.page.manageHint': '仅可修改名称，颜色固定。',
  'organize.page.manageCount': '{n} 个会话',
  'organize.page.nameEmpty': '名称不能为空',
  'organize.page.nameDup': '名称不能重复',
  'organize.page.nameTooLong': '名称最长 20 个字符',
  'organize.page.selected': '已选 {n} 个',
  'organize.page.setLabel': '设置标签',
  'organize.page.clearLabel': '清除标签',
  'organize.page.clearSelection': '取消全选',
  'organize.page.nameChanged': '标签已在别处改名。已保留输入，请核对后再编辑。',
  'organize.page.writeFailed': '保存失败：{message}',
  'organize.page.retry': '重试',
  'organize.page.empty': '无匹配会话',
  'organize.page.clearFilter': '取消筛选',
  'organize.page.corrupt': '标签数据读取失败：organize.json 不是有效的 JSON。会话列表不受影响，暂不显示标签。',
  'organize.page.loadFailed': '读取失败：{message}。会话列表不受影响，暂不显示标签。',
  'organize.page.group.today': '今天',
  'organize.page.group.yesterday': '昨天',
  'organize.page.group.thisWeek': '本周',
  'organize.page.group.earlier': '更早',
  'organize.menu.setLabel': '设置标签',
  'organize.menu.clearLabel': '清除标签',
  'organize.shortcut.unread': '切换已读/未读',
  'organize.hover.label': '标签：{name}',
  'organize.time.yesterday': '昨天',
  'organize.time.date': '{month} 月 {day} 日',
  'organize.label.red': '红色',
  'organize.label.orange': '橙色',
  'organize.label.yellow': '黄色',
  'organize.label.green': '绿色',
  'organize.label.blue': '蓝色',
  'organize.label.purple': '紫色',
  'organize.error.unread': '未能切换已读状态，请稍后重试',
  'organize.error.storage': '无法读取或保存整理设置。',
  'organize.error.batch': '一次最多设置 200 个会话。',
  'organize.error.sessions': '整理记录的会话数超过上限（5000 个）。',
  'organize.error.request': '请求被拒绝（{code}）。',
}

/** 本功能的英文界面文字，键和 ORGANIZE_ZH 一一对应。 */
const ORGANIZE_EN = {
  'organize.panel': 'Sessions',
  'organize.page.search': 'Search sessions',
  'organize.page.byDate': 'By date',
  'organize.page.byLabel': 'By label',
  'organize.page.chipAll': 'All',
  'organize.none': 'Ungrouped',
  'organize.unread': 'Unread',
  'organize.status.waiting': 'Needs action',
  'organize.status.decision': 'Needs decision',
  'organize.status.proposal': 'Proposed a new session: {title}',
  'organize.status.interrupted': 'Interrupted',
  'organize.status.incomplete': 'Incomplete',
  'organize.status.incompleteFallback': 'The task list has unfinished items',
  'organize.status.officialError': 'Run error',
  'organize.interrupted.manualStop': 'Stopped',
  'organize.interrupted.parentCancel': 'Parent session stopped this turn',
  'organize.interrupted.hookRejected': 'Execution hook rejected this turn',
  'organize.interrupted.unknownCancel': 'Cancellation reason unavailable',
  'organize.interrupted.hostExit': 'DSH exited before this turn completed',
  'organize.interrupted.error': 'Run failed: {detail}',
  'organize.status.lastStep': 'Last step: {step}',
  'organize.status.remaining': '{n} more incomplete',
  'organize.selectAll': 'Select all',
  'organize.page.manage': 'Manage labels',
  'organize.page.manageDone': 'Done',
  'organize.page.manageHint': 'Only names can be changed; colors are fixed.',
  'organize.page.manageCount': '{n} sessions',
  'organize.page.nameEmpty': 'The name cannot be empty',
  'organize.page.nameDup': 'The name must be unique',
  'organize.page.nameTooLong': 'Names are at most 20 characters',
  'organize.page.selected': '{n} selected',
  'organize.page.setLabel': 'Set label',
  'organize.page.clearLabel': 'Clear label',
  'organize.page.clearSelection': 'Deselect all',
  'organize.page.nameChanged': 'This label was renamed elsewhere. Your text is here. Check the name before editing again.',
  'organize.page.writeFailed': 'Save failed: {message}',
  'organize.page.retry': 'Retry',
  'organize.page.empty': 'No matching sessions',
  'organize.page.clearFilter': 'Clear filter',
  'organize.page.corrupt': 'Label data could not be read: organize.json is not valid JSON. The session list is not affected; labels are hidden.',
  'organize.page.loadFailed': 'Could not read: {message}. The session list is not affected; labels are hidden.',
  'organize.page.group.today': 'Today',
  'organize.page.group.yesterday': 'Yesterday',
  'organize.page.group.thisWeek': 'This week',
  'organize.page.group.earlier': 'Earlier',
  'organize.menu.setLabel': 'Set label',
  'organize.menu.clearLabel': 'Clear label',
  'organize.shortcut.unread': 'Toggle read/unread',
  'organize.hover.label': 'Label: {name}',
  'organize.time.yesterday': 'Yesterday',
  'organize.time.date': '{month}/{day}',
  'organize.label.red': 'Red',
  'organize.label.orange': 'Orange',
  'organize.label.yellow': 'Yellow',
  'organize.label.green': 'Green',
  'organize.label.blue': 'Blue',
  'organize.label.purple': 'Purple',
  'organize.error.unread': 'Could not change the read status. Try again later.',
  'organize.error.storage': 'Could not read or save organizer settings.',
  'organize.error.batch': 'You can update up to 200 sessions at a time.',
  'organize.error.sessions': 'The organizer can track up to 5000 sessions.',
  'organize.error.request': 'The request was rejected ({code}).',
}

/** 宿主的失败码 → 词条键；改名的几个失败码另有自己的词条（organize.page.name*）。 */
const ORGANIZE_ERROR_KEYS = {
  'storage-failed': 'organize.error.storage',
  'sessionIds.tooMany': 'organize.error.batch',
  'sessions.tooMany': 'organize.error.sessions',
}

/** 保存失败的原因：有失败码的按界面语言取词条，没有的（断线、HTTP 状态码）显示原文。 */
function organizeFailureText(t, result) {
  if (result?.code === undefined) return result?.message ?? ''
  if (Object.hasOwn(ORGANIZE_ERROR_KEYS, result.code)) return t(ORGANIZE_ERROR_KEYS[result.code])
  return t('organize.error.request', { code: result.code })
}

/**
 * 标签显示出来的名字：名字还是默认中文名时按界面语言取，用户改过的照原样。状态文件里存的内容不变。
 * @param {(key: string) => string} t 词典。
 * @param {{id: string, name: string}} label 状态里的标签。
 * @returns {string} 显示的名字。
 */
function organizeLabelText(t, label) {
  return label.name === ORGANIZE_DEFAULT_NAMES[label.id] ? t(`organize.label.${label.id}`) : label.name
}

/** 标签点和官方未读点的颜色。 */
const ORGANIZE_LABEL_COLORS = {
  red: '#e5484d', orange: '#f5822a', yellow: '#e5b800', green: '#30a46c', blue: '#3b82f6', purple: '#8e4ec6',
}

/** 侧边栏面板的 id，也是 `main` 页面的 key。 */
const ORGANIZE_PANEL_ID = 'dsh-workbench-organize'

/** Optional session state can augment an existing organizer filter while its feature is enabled. */
let organizeExtraFilters = []
const organizeFilterListeners = new Set()
const organizeFilterSource = {
  getSnapshot: () => organizeExtraFilters,
  subscribe: listener => { organizeFilterListeners.add(listener); return () => organizeFilterListeners.delete(listener) },
}
export function registerOrganizeFilter(filter) {
  if (organizeExtraFilters.some(item => item.id === filter.id)) throw new Error(`Duplicate session filter: ${filter.id}`)
  const notify = () => {
    organizeExtraFilters = [...organizeExtraFilters]
    for (const listener of organizeFilterListeners) listener()
  }
  const unsubscribe = filter.store?.subscribe?.(notify)
  organizeExtraFilters = [...organizeExtraFilters, filter]
  notify()
  return () => {
    unsubscribe?.()
    organizeExtraFilters = organizeExtraFilters.filter(item => item !== filter)
    notify()
  }
}

// ---------- 纯函数（测试直接 import） ----------

/** 客户端起手的默认状态（真正的状态从宿主读；与宿主共用 defaultOrganizeState）。 */
export function organizeDefaultClientState() {
  return defaultOrganizeState()
}

/** 接口回答的状态能不能用（最低限度的形状检查，防版本错位时整页崩掉）。 */
export function organizeStateOk(value) {
  return typeof value === 'object' && value !== null
    && Array.isArray(value.labels) && value.labels.length === ORGANIZE_LABEL_IDS.length
    && typeof value.assignments === 'object' && value.assignments !== null
    && Array.isArray(value.unread)
}

// 在下一次宿主补读到达前，只展示与当前轮次和提议投影仍相符的状态。
function organizeCurrentStatus(status, official, entry, list) {
  if (!status || (official?.running ?? entry?.running)) return undefined
  if (!status.proposalId) return status
  const cards = list?.projectionsBySession?.[entry?.id]?.values?.workbenchSessionCards?.cards
  const card = cards?.find(item => item.id === status.proposalId)
  if (!card || card.state === 'pending') return status
  const { waiting, ...rest } = status
  return rest
}

/**
 * 会话条目并上标签和未读（之后分组、筛选、画点都只看行对象）。
 * @param {object[]} entries listedSessions 的结果。
 * @param {{assignments?: Record<string, string>, unread?: string[]}} state organize 状态。
 * @returns {{id: string, labelId: string | null, unread: boolean}[]} 行对象。
 */
export function organizeRows(entries, state, officialStatus, statusState, sessionList) {
  const assignments = state?.assignments ?? {}
  return entries.map(entry => {
    const official = officialStatus?.get?.(entry.id)
    const status = organizeCurrentStatus(statusState?.[entry.id], official, entry, sessionList) ?? {}
    const children = sessionList?.projectionsBySession?.[entry.id]?.values?.subagentCatalog
    const panelDotKind = organizePanelDotKind(status, official, entry, children, officialStatus, false, entry.blank === true, sessionList?.byId)
    const runningChild = organizeRunningFlags(official, entry, children, officialStatus, sessionList?.byId).child
    return { ...entry, labelId: assignments[entry.id] ?? null,
      unread: official?.completionUnread === true,
      panelDotKind, runningChild, officialError: official?.completionFailed === true,
      waiting: panelDotKind === 'warning',
      interrupted: panelDotKind === 'error',
      status,
    }
  })
}

/**
 * 筛选 chip 的选择。
 * @typedef {{kind: 'all' | 'unread' | 'none'} | {kind: 'label', labelId: string}} OrganizeFilter
 */

export function organizeSearchMatch(title, cwd, needle) {
  return !needle || (title ?? '').toLowerCase().includes(needle) || sessionWorkspaceName(cwd).toLowerCase().includes(needle)
}

/**
 * 搜索词加 chip 之后的可见行。搜索先筛（chip 上的数量按搜索后的集合算），chip 再筛。
 * @param {object[]} rows organizeRows 的结果。
 * @param {{query?: string, filter?: OrganizeFilter, attentionIds?: Set<string>}} options 搜索词、chip 选择和 attention 会话 ID。
 * @returns {object[]} 可见行。
 */
export function organizeVisible(rows, { query, filter = { kind: 'all' }, attentionIds = new Set() } = {}) {
  const needle = typeof query === 'string' && query.trim() !== '' ? query.trim().toLowerCase() : ''
  return rows.filter(row => {
    if (!organizeSearchMatch(row.displayTitle, row.cwd, needle)) return false
    if (filter.kind === 'label') return row.labelId === filter.labelId
    if (filter.kind === 'unread') return row.unread === true
    if (filter.kind === 'waiting') return row.waiting === true || attentionIds.has(row.id)
    if (filter.kind === 'interrupted') return row.interrupted === true
    if (filter.kind === 'none') return row.labelId === null
    return true
  })
}

/** Merge official pending states into organizer rows and add child sessions to the waiting view. */
export function organizeAttentionRows(rows, attentionRows, { childTitle = 'Subagent request', unavailable = false } = {}) {
  const attentionById = new Map(attentionRows.map(row => [row.id, row]))
  const known = new Set(rows.map(row => row.id))
  const annotated = rows.map(entry => {
    const pending = attentionById.get(entry.id)
    return pending ? {
      ...entry,
      attentionPending: true,
      attentionKind: pending.kind,
      attentionReceivedAt: pending.receivedAt,
      attentionUnconfirmed: pending.unconfirmed === true,
      attentionUnavailable: unavailable || pending.unconfirmed === true,
    } : entry
  })
  const children = attentionRows.filter(row => row.child && !known.has(row.id)).map(row => ({
    id: row.id,
    child: true,
    displayTitle: row.title ?? childTitle,
    cwd: row.cwd,
    updatedAt: row.receivedAt ?? 0,
    labelId: null,
    unread: false,
    panelDotKind: 'warning',
    runningChild: false,
    officialError: false,
    waiting: true,
    interrupted: false,
    status: {},
    attentionPending: true,
    attentionKind: row.kind,
    attentionReceivedAt: row.receivedAt,
    attentionUnconfirmed: row.unconfirmed === true,
    attentionUnavailable: unavailable || row.unconfirmed === true,
  }))
  return [...annotated, ...children]
}

/** Count each pending session once, including attention sessions that have no yellow organizer marker. */
export function organizeWaitingCount(rows, attentionIds = new Set()) {
  const rowIds = new Set(rows.map(row => row.id))
  const ids = new Set(rows.filter(row => row.waiting === true).map(row => row.id))
  for (const id of attentionIds) if (rowIds.has(id)) ids.add(id)
  return ids.size
}

/**
 * 各 chip 的数量（按搜索词筛过、chip 没筛的集合算）：全部、各标签、未读、无标签。
 * @param {object[]} rows organizeRows 的结果。
 * @returns {Record<string, number>} 数量表，键是 'all'、六个标签 id、'unread'、'none'。
 */
export function organizeCounts(rows) {
  const counts = { all: rows.length, unread: 0, none: 0 }
  Object.defineProperties(counts, {
    waiting: { value: 0, writable: true, enumerable: false },
    interrupted: { value: 0, writable: true, enumerable: false },
  })
  for (const id of ORGANIZE_LABEL_IDS) counts[id] = 0
  for (const row of rows) {
    if (row.unread) counts.unread += 1
    if (row.waiting) counts.waiting += 1
    if (row.interrupted) counts.interrupted += 1
    if (row.labelId === null) counts.none += 1
    else if (counts[row.labelId] !== undefined) counts[row.labelId] += 1
  }
  return counts
}

/**
 * 按日期分组（本地时区）：今天、昨天、本周（周一起）、更早。四个组都返回，空的由
 * 页面跳过；组内保持输入顺序（调用方已按从新到旧排）。
 * @param {object[]} entries 会话条目。
 * @param {number} now 当前时间（毫秒）。
 * @returns {{key: 'today' | 'yesterday' | 'thisWeek' | 'earlier', entries: object[]}[]} 四个组。
 */
export function groupByDate(entries, now) {
  const groups = { today: [], yesterday: [], thisWeek: [], earlier: [] }
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)
  const week = new Date(today)
  week.setDate(week.getDate() - ((week.getDay() + 6) % 7))
  const startOfToday = today.getTime()
  const startOfYesterday = yesterday.getTime()
  const startOfWeek = week.getTime()
  for (const entry of entries) {
    const at = typeof entry.updatedAt === 'number' ? entry.updatedAt : Number(entry.updatedAt)
    if (at >= startOfToday) groups.today.push(entry)
    else if (at >= startOfYesterday) groups.yesterday.push(entry)
    else if (at >= startOfWeek) groups.thisWeek.push(entry)
    else groups.earlier.push(entry)
  }
  return [
    { key: 'today', entries: groups.today },
    { key: 'yesterday', entries: groups.yesterday },
    { key: 'thisWeek', entries: groups.thisWeek },
    { key: 'earlier', entries: groups.earlier },
  ]
}

/**
 * 按标签分组：每个标签一组（labels 的顺序），没标签的最后一组。
 * @param {object[]} entries 会话条目（带 labelId 的行对象，或自己带 labelId 字段的对象）。
 * @param {{id: string}[]} labels 状态里的标签。
 * @returns {{key: string | null, entries: object[]}[]} 各组。
 */
export function groupByLabel(entries, labels) {
  const groups = [...(labels ?? []).map(label => ({ key: label.id, entries: [] })), { key: null, entries: [] }]
  const byKey = new Map(groups.map(group => [group.key, group]))
  for (const entry of entries) {
    const group = byKey.get(entry.labelId ?? null)
    if (group !== undefined) group.entries.push(entry)
  }
  return groups
}

/**
 * 行尾时间的各部分：今天写 HH:mm，昨天写「昨天」，更早写「M 月 D 日」（文字由页面过词典）。
 * @param {number} updatedAt 会话的最近活动时间（毫秒）。
 * @param {number} now 当前时间（毫秒）。
 * @returns {{kind: 'today', hh: string, mm: string} | {kind: 'yesterday'} | {kind: 'date', month: number, day: number}} 时间各部分。
 */
export function organizeTimeParts(updatedAt, now) {
  const at = new Date(updatedAt)
  const current = new Date(now)
  const sameDay = at.getFullYear() === current.getFullYear() && at.getMonth() === current.getMonth() && at.getDate() === current.getDate()
  if (sameDay) {
    return { kind: 'today', hh: String(at.getHours()).padStart(2, '0'), mm: String(at.getMinutes()).padStart(2, '0') }
  }
  const yesterday = new Date(current)
  yesterday.setDate(yesterday.getDate() - 1)
  if (at.getFullYear() === yesterday.getFullYear() && at.getMonth() === yesterday.getMonth() && at.getDate() === yesterday.getDate()) {
    return { kind: 'yesterday' }
  }
  return { kind: 'date', month: at.getMonth() + 1, day: at.getDate() }
}

/**
 * 改标签名字的本地预检（宿主还会再校验一遍）：返回失败码或 undefined。
 * @param {unknown} name 输入的名字。
 * @param {{id: string, name: string}[]} labels 状态里的标签。
 * @param {string} labelId 正在改的标签。
 * @returns {'organize.page.nameEmpty' | 'organize.page.nameDup' | 'organize.page.nameTooLong' | undefined} 词典键。
 */
export function organizeRenameProblem(name, labels, labelId) {
  if (typeof name !== 'string') return 'organize.page.nameEmpty'
  const trimmed = name.trim()
  if (trimmed === '') return 'organize.page.nameEmpty'
  if (trimmed.length > 20) return 'organize.page.nameTooLong'
  const clash = (labels ?? []).some(label => label.id !== labelId && label.name === trimmed)
  return clash ? 'organize.page.nameDup' : undefined
}

/**
 * 会话行菜单的动作（纯函数，resolve 只管取状态和调它）：「设置标签」（六个颜色的子菜单
 * 加「清除标签」，当前的标签点旁带组件库的勾、没标签时置灰）。官方的未读动作由官方菜单
 * 提供，工作台不再注册第二项。
 * @param {{labels: {id: string, name: string}[], assignments: Record<string, string>}} state organize 标签状态。
 * @param {(key: string, params?: object) => string} t 词典。
 * @param {string} sessionId 会话 id。
 * @param {(op: object) => void} apply 往宿主发一个写操作。
 * @returns {object[]} contextMenus 的动作数组。
 */
export function organizeMenuActions(state, t, sessionId, apply) {
  const current = state.assignments[sessionId] ?? null
  const children = state.labels.map(label => ({
    id: `label-${label.id}`,
    label: organizeLabelText(t, label),
    icon: { key: `dsh-workbench.label.${label.id}`, ...(label.id === current ? { current: true } : {}) },
    run: () => { if (label.id !== current) return apply({ op: 'setLabel', sessionIds: [sessionId], labelId: label.id }) },
  }))
  children.push({
    id: 'clear-label',
    label: t('organize.menu.clearLabel'),
    icon: { key: 'dsh-workbench.organize.clear' },
    separatorBefore: true,
    ...(current === null ? { disabled: true } : {}),
    run: () => apply({ op: 'setLabel', sessionIds: [sessionId], labelId: null }),
  })
  return [{
    id: 'set-label',
    label: t('organize.menu.setLabel'),
    icon: { key: 'dsh-workbench.organize.labels' },
    children,
  }]
}

// ---------- 数据层 ----------

/** 默认的接口调用（测试注入假的替换）。 */
async function organizeFetchJson(path, init) {
  const response = await fetch(path, { credentials: 'same-origin', ...init })
  const body = await response.json().catch(() => undefined)
  return { status: response.status, body }
}

/**
 * 客户端的数据层：宿主是真身，这里是缓存加订阅。写走 POST、用回答里的新状态更新；
 * 读失败保留上一份状态并带 error（'corrupt' 或 { message }）。快照身份稳定：状态和
 * 错误都没变就不换对象，订阅者不被多叫。
 * @param {(path: string, init?: object) => Promise<{status: number, body: unknown}>} [fetchJson] 接口调用（测试注入）。
 * @returns {{getSnapshot: () => {state: object, error: unknown}, subscribe: (fn: () => void) => () => void, load: (options?: {fresh?: boolean}) => Promise<void>, apply: (op: object) => Promise<{ok: boolean, code?: string, message?: string}>}} 可观察的存储。
 */
export function createOrganizeStore(fetchJson = organizeFetchJson) {
  let state = organizeDefaultClientState()
  let error = undefined
  let snapshot = { state, error }
  // 重连发出新请求或写入成功后，先前的读取都失效。
  let inFlight, writing, requested = 0
  const listeners = new Set()
  const publish = () => {
    const next = { state, error }
    if (next.state === snapshot.state && Object.is(next.error, snapshot.error)) return
    snapshot = next
    for (const listener of listeners) listener()
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    /**
     * 读一次状态。
     * @param {{fresh?: boolean}} [options] fresh 为 true 是重连这类要求拿到新版本的读取：不并入在途的那一次
     *   （它拿到的可能是变化前的状态，也可能失败）。其余读取并入在途的那一次。
     */
    load({ fresh = false } = {}) {
      if (inFlight !== undefined && !fresh) return inFlight
      const mine = ++requested
      const pending = (async () => {
        try {
          const { status, body } = await fetchJson('api/dsh-workbench.organize', { method: 'GET' })
          if (mine !== requested) return
          if (body?.ok === true && organizeStateOk(body.state)) {
            if (JSON.stringify(state) !== JSON.stringify(body.state)) state = body.state
            error = undefined
          } else if (body?.ok === false && body.reason === 'corrupt' && organizeStateOk(body.state)) {
            state = body.state
            error = 'corrupt'
          } else {
            error = { message: typeof body?.message === 'string' && body.message.trim() ? body.message : `HTTP ${status}` }
          }
        } catch (caught) {
          // 网络/断线：保留上一份状态，只换错误。
          if (mine !== requested) return
          error = { message: caught instanceof Error ? caught.message : String(caught) }
        }
        publish()
      })()
      inFlight = pending
      // 重叠的读取里先结束的那一次不清掉后一次的在途标记。
      const settled = () => { if (inFlight === pending) inFlight = undefined }
      pending.then(settled, settled)
      return pending
    },
    apply(op) {
      // 每次写返回完整状态。同一窗口按序发送，避免晚到的旧响应盖住新标签。
      const send = async () => {
        try {
          const { status, body } = await fetchJson('api/dsh-workbench.organize', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(op),
          })
          if (body?.ok === true && organizeStateOk(body.state)) {
            state = body.state
            error = undefined
            // 写之前发出的读取晚回来，也不能把写入结果盖掉。
            ++requested
            publish()
            return { ok: true }
          }
          return { ok: false, ...(body?.code === undefined ? {} : { code: body.code }), message: body?.message ?? `HTTP ${status}` }
        } catch (caught) {
          return { ok: false, message: caught instanceof Error ? caught.message : String(caught) }
        }
      }
      const next = writing ? writing.then(send, send) : send()
      writing = next
      const done = () => { if (writing === next) writing = undefined }
      next.then(done, done)
      return next
    },
  }
}

/**
 * 「当前会话切换已读/未读」这条快捷键的 resolve：沿用官方读状态动作的可用条件；
 * 接下以后按下时再读一次当前会话和官方未读状态（已标着就清掉，没标就标上）。
 * 单独成一个函数：注册处那个对象里同时有 label 和 run 会被 dsh-ui-guard 当成没带图标的菜单项。
 * @param {object} ctx 客户端上下文。
 * @param {object} officialStatus 官方 uiSession.sessionStatus。
 * @returns {(context: object) => {status: string, run?: () => void}} 快捷键的 resolve。
 */
function organizeUnreadResolve(ctx, officialStatus, t) {
  return context => {
    if (context?.modal != null) return { status: 'pass' }
    if (ctx.layout?.panelInfo?.getSnapshot?.().activePanelId != null) return { status: 'pass' }
    const target = () => {
      const list = ctx.sessions.list.getSnapshot()
      const id = mainViewSessionId(list.byId)
      return id === undefined ? undefined : list.byId?.[id]
    }
    const entry = target()
    if (entry === undefined || entry.blank === true) return { status: 'pass' }
    if (ctx.workspaces?.list?.getSnapshot?.().archivedSessionIds?.includes(entry.id)) return { status: 'pass' }
    const allowed = ctx.remoteAccess?.source?.('session', entry.id, 'sessionStatus/mark')?.getSnapshot?.()
    if (ctx.remoteAccess?.source !== undefined && !allowed) return { status: 'pass' }
    if (officialStatus?.readingReady?.getSnapshot?.() !== true) return { status: 'pass' }
    return { status: 'handled', run: async () => {
      const current = target()
      if (current === undefined || current.id !== entry.id) return
      const response = await fetch('api/dsh-workbench.session-unread.toggle', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        credentials: 'same-origin', body: JSON.stringify({ sessionId: entry.id }),
      }).catch(() => undefined)
      if (!response?.ok) {
        const binding = ctx.sessions.binding(entry.id)
        if (binding) ctx.conversation.input.for(binding.ctx).notify('error', t('organize.error.unread'))
      }
    } }
  }
}

// ---------- 界面 ----------

/** 入口上下文里的 DSH 客户端上下文、词典和数据层，applyOrganize 时记下（各处组件用）。 */
let organizeCtx
let organizeT
let organizeStore
let organizeStatusStore
let organizeOfficialStatus

/** 用模块级数据层订阅一份快照（行首圆点、悬停卡片、页面共用）。 */
function organizeUseStore() {
  const [snapshot, setSnapshot] = useState(() => organizeStore.getSnapshot())
  useEffect(() => organizeStore.subscribe(() => setSnapshot(organizeStore.getSnapshot())), [])
  return snapshot
}

function organizeUseStatusStore() {
  const store = organizeStatusStore
  const [snapshot, setSnapshot] = useState(() => store?.getSnapshot?.() ?? { available: false, sessions: {} })
  useEffect(() => store?.subscribe?.(() => setSnapshot(store.getSnapshot())), [store])
  return snapshot
}

function organizeUseOfficialStatus() {
  const source = organizeOfficialStatus
  const [snapshot, setSnapshot] = useState(() => source?.getSnapshot?.() ?? new Map())
  useEffect(() => source?.subscribe?.(() => setSnapshot(source.getSnapshot())), [source])
  return snapshot
}

function organizeUseSessionList() {
  const source = organizeCtx?.sessions?.list
  const [snapshot, setSnapshot] = useState(() => source?.getSnapshot?.() ?? { byId: {}, projectionsBySession: {} })
  useEffect(() => source?.subscribe?.(() => setSnapshot(source.getSnapshot())), [source])
  return snapshot
}

function organizeUseWorkspaces() {
  const source = organizeCtx?.workspaces?.list
  const [snapshot, setSnapshot] = useState(() => source?.getSnapshot?.() ?? { archivedSessionIds: [] })
  useEffect(() => source?.subscribe?.(() => setSnapshot(source.getSnapshot())), [source])
  return snapshot
}

/** 状态里某个标签显示的名字（读不到时回退到默认名字）。 */
function organizeLabelName(state, labelId) {
  const label = (state?.labels ?? []).find(item => item.id === labelId)
    ?? (Object.hasOwn(ORGANIZE_DEFAULT_NAMES, labelId) ? { id: labelId, name: ORGANIZE_DEFAULT_NAMES[labelId] } : undefined)
  return label === undefined ? labelId : organizeLabelText(organizeT, label)
}

/** 8 像素的实心圆点（行首、悬停卡片、菜单图标、页面行里共用）。 */
function OrganizeDot({ color }) {
  return h('span', { className: 'dwb-og-dot', style: { background: color }, 'aria-hidden': 'true' })
}

/**
 * 行首圆点：有标签画标签色点，没有标签不画。
 * DSH 在行上有状态点时自己占这个格子、不渲染本插槽，标签点自动藏起来。
 * @param {{sessionId: string}} props 行首插槽属性。
 * @returns {unknown} React 节点。
 */
function OrganizeStateDot({ kind }) {
  return h('span', { className: `dwb-og-row-dot dwb-og-row-dot-${kind}`, 'aria-hidden': 'true' })
}

function OrganizePanelDot({ kind, labelColor }) {
  if (kind === 'running') return h(ui.StateDot, { state: 'ongoing' })
  if (kind !== undefined) return h(OrganizeStateDot, { kind })
  if (labelColor === null) return null
  return h(OrganizeDot, { color: labelColor })
}

function OrganizeRowDot({ sessionId }) {
  const { state } = organizeUseStore()
  const statusSnapshot = organizeUseStatusStore()
  const officialSnapshot = organizeUseOfficialStatus()
  const sessions = organizeUseSessionList()
  const workspaces = organizeUseWorkspaces()
  const labelId = state.assignments[sessionId]
  const official = officialSnapshot?.get?.(sessionId)
  const entry = sessions.byId?.[sessionId]
  const children = sessions.projectionsBySession?.[sessionId]?.values?.subagentCatalog
  const archived = workspaces.archivedSessionIds?.includes(sessionId) === true
  const status = organizeCurrentStatus(statusSnapshot.sessions[sessionId], official, entry, sessions)
  const kind = organizeWorkbenchKind(status, official, entry, children, officialSnapshot, archived, entry?.blank === true, sessions.byId)
  if (kind !== undefined) return h('span', { className: 'dwb-og-state-lead' }, h(OrganizeStateDot, { kind }))
  if (labelId === undefined || archived || entry?.blank === true) return null
  return h('span', { className: 'dwb-og-lead' },
    h(OrganizeDot, { color: ORGANIZE_LABEL_COLORS[labelId] }))
}

/** Hidden row marker used to merge workbench state with an official green dot. */
function OrganizeRowStateMarker({ sessionId }) {
  const statusSnapshot = organizeUseStatusStore()
  const officialSnapshot = organizeUseOfficialStatus()
  const sessions = organizeUseSessionList()
  const workspaces = organizeUseWorkspaces()
  const official = officialSnapshot?.get?.(sessionId)
  const entry = sessions.byId?.[sessionId]
  const children = sessions.projectionsBySession?.[sessionId]?.values?.subagentCatalog
  const archived = workspaces.archivedSessionIds?.includes(sessionId) === true
  const status = organizeCurrentStatus(statusSnapshot.sessions[sessionId], official, entry, sessions)
  const kind = organizeWorkbenchKind(status, official, entry, children, officialSnapshot, archived, entry?.blank === true, sessions.byId)
  if (kind === undefined) return null
  return h('span', { className: 'dwb-og-row-state', 'data-dwb-og-kind': kind, 'aria-hidden': 'true' })
}

function organizeWorkbenchOverride(status, officialKind) {
  if (officialKind !== undefined && officialKind !== 'unread') return undefined
  if (status?.interrupted !== undefined) return 'error'
  if (status?.waiting !== undefined || status?.incomplete !== undefined) return 'warning'
  return undefined
}

export function organizeWorkbenchKind(status, official, entry, children, allOfficial, archived = false, blank = false, sessionById = {}) {
  if (archived || blank) return undefined
  const officialKind = organizeOfficialDotKind(official, entry, children, allOfficial, sessionById)
  return organizeWorkbenchOverride(status, officialKind)
}

export function organizePanelDotKind(status, official, entry, children, allOfficial, archived = false, blank = false, sessionById = {}) {
  if (archived || blank) return undefined
  const officialKind = organizeOfficialDotKind(official, entry, children, allOfficial, sessionById)
  return organizeWorkbenchOverride(status, officialKind) ?? officialKind
}

function organizeOfficialDotKind(official, entry, children, allOfficial, sessionById) {
  if (['approval', 'plan-review', 'question'].includes(official?.pendingInteraction?.kind)) return 'warning'
  const running = organizeRunningFlags(official, entry, children, allOfficial, sessionById)
  if (running.primary || running.child) return 'running'
  if (official?.completionFailed === true && official?.completionUnread === true) return 'error'
  if (official?.completionUnread === true) return 'unread'
  return undefined
}

export function organizeRunningFlags(official, entry, children, allOfficial, sessionById = {}) {
  const primary = (official?.running ?? entry?.running) === true
  const child = Array.isArray(children) && children.some(item => (allOfficial?.get(item.id)?.running ?? sessionById?.[item.id]?.running ?? item.running) === true)
  return { primary, child }
}

/**
 * 悬停卡片里的一两行：有标签写「标签：红色」（带圆点），没有标签不画。
 * @param {{sessionId: string}} props 悬停插槽属性。
 * @returns {unknown} React 节点。
 */
function OrganizeRowHover({ sessionId }) {
  const { state } = organizeUseStore()
  const statusSnapshot = organizeUseStatusStore()
  const labelId = state.assignments[sessionId]
  const sessions = organizeUseSessionList()
  const official = organizeUseOfficialStatus()
  const status = organizeCurrentStatus(statusSnapshot.sessions[sessionId], official.get(sessionId), sessions.byId?.[sessionId], sessions)
  if (labelId === undefined && status === undefined) return null
  return h(Fragment, null,
    labelId === undefined ? null : h('div', { className: 'dwb-og-hover' },
      h(OrganizeDot, { color: ORGANIZE_LABEL_COLORS[labelId] }),
      h('span', null, organizeT('organize.hover.label', { name: organizeLabelName(state, labelId) }))),
    status === undefined ? null : h(OrganizeStatusBlocks, { status }))
}

function organizeInterruptionReason(reason) {
  const code = typeof reason === 'string' ? reason : reason?.code
  if (code === 'manual-stop') return organizeT('organize.interrupted.manualStop')
  if (code === 'parent-cancel') return organizeT('organize.interrupted.parentCancel')
  if (code === 'hook-rejected') return organizeT('organize.interrupted.hookRejected')
  if (code === 'host-exit') return organizeT('organize.interrupted.hostExit')
  if (code === 'error') return organizeT('organize.interrupted.error', { detail: reason?.raw ?? '' })
  return organizeT('organize.interrupted.unknownCancel')
}

function organizeWaitingDetail(waiting) {
  if (waiting?.kind === 'proposal') return organizeT('organize.status.proposal', { title: waiting.title ?? '' })
  return waiting?.question
}

function OrganizeStatusBlocks({ status }) {
  const blocks = []
  if (status.interrupted) blocks.push({ tone: 'error', name: organizeT('organize.status.interrupted'), detail: organizeInterruptionReason(status.interrupted.reason), extra: status.interrupted.lastStep === undefined ? undefined : organizeT('organize.status.lastStep', { step: status.interrupted.lastStep }) })
  if (status.waiting) blocks.push({ tone: 'warning', name: organizeT('organize.status.decision'), detail: organizeWaitingDetail(status.waiting), extra: status.waiting.options?.join(' · ') })
  if (status.incomplete) {
    const hasProgress = Number.isInteger(status.incomplete.completed) && Number.isInteger(status.incomplete.total)
    blocks.push({
      tone: 'warning', name: organizeT('organize.status.incomplete'),
      ...(hasProgress ? { progress: `${status.incomplete.completed}/${status.incomplete.total}` } : {}),
      detail: status.incomplete.next ?? organizeT('organize.status.incompleteFallback'),
      ...(Number.isInteger(status.incomplete.remaining) && status.incomplete.remaining > 0
        ? { extra: organizeT('organize.status.remaining', { n: String(status.incomplete.remaining) }) } : {}),
    })
  }
  if (blocks.length === 0) return null
  return h('div', { className: 'dwb-og-status-blocks' }, blocks.map((block, index) => h('div', { className: 'dwb-og-status-block', key: `${block.name}-${index}` },
    h('div', { className: 'dwb-og-status-head' }, h('span', { className: `dwb-og-state-dot dwb-og-state-dot-${block.tone}`, 'aria-hidden': 'true' }), h('span', null, block.name), block.progress === undefined ? null : h('span', { className: 'dwb-og-status-progress' }, block.progress)),
    block.detail === undefined ? null : h('div', { className: 'dwb-og-status-detail' }, block.detail),
    block.extra === undefined ? null : h('div', { className: 'dwb-og-status-extra' }, block.extra))))
}

/** 侧边栏「会话」面板按钮的图标：组件库的 IconFlatListOutlineRegular（一列会话）。 */
function OrganizePanelIcon(props) {
  return h(ui.IconFlatListOutlineRegular, props)
}

/**
 * 会话行菜单里各标签的图标：标签色的圆点（颜色色板，不是图标库的图形）；当前标签在
 * 点旁加组件库的 IconCheckOutlineRegular（contextMenus 的动作没有「当前项」的字段）。
 * @param {{icon?: {current?: boolean}, color: string}} props 图标元数据和标签色。
 * @returns {unknown} React 节点。
 */
function OrganizeMenuLabelIcon({ icon, color }) {
  return h('span', { className: 'dwb-og-micon' },
    h(OrganizeDot, { color }),
    icon?.current === true ? h(ui.IconCheckOutlineRegular, { size: 10 }) : null)
}

/**
 * 「会话」页。搜索、分组方式、筛选 chip、批量打标签、管理标签；点一行
 * （不点复选框）在主对话区打开这个会话。读取失败只影响标签，会话列表照常显示。
 * @param {object} props `main` 插槽属性（useSessions、useSessionStatus、useWorkspaces 等全局钩子）。
 * @returns {unknown} React 节点。
 */
function OrganizePage({ useSessions, useSessionStatus, useWorkspaces }) {
  const t = organizeT
  const list = useSessions(value => value)
  const statuses = useSessionStatus(value => value)
  const archivedIds = useWorkspaces(value => value.archivedSessionIds)
  const snapshot = organizeUseStore()
  const statusSnapshot = organizeUseStatusStore()
  const state = snapshot.state
  const [query, setQuery] = useState('')
  const [by, setBy] = useState('date')
  const [filter, setFilter] = useState({ kind: 'all' })
  const [selection, setSelected] = useState(() => new Set())
  const [managing, setManaging] = useState(false)
  const [drafts, setDrafts] = useState(undefined)
  const [nameProblems, setNameProblems] = useState({})
  const [batchFailed, setBatchFailed] = useState(undefined)
  const [batchRetry, setBatchRetry] = useState(undefined)
  const [labelMenuOpen, setLabelMenuOpen] = useState(false)
  const [labelMenuFocus, setLabelMenuFocus] = useState(0)
  const labelButtonRef = useRef(null)
  const labelItemRefs = useRef([])
  const searchRef = useRef(null)
  const rowChecks = useRef(new Map())
  // 批量操作栏移除时浏览器不派发可用的 blur，所以事先记下焦点是否在栏里。
  const batchFocused = useRef(false)
  const batchReturn = useRef(undefined)
  useEffect(() => {
    if (!labelMenuOpen) return
    labelItemRefs.current[labelMenuFocus]?.focus?.()
  }, [labelMenuOpen, labelMenuFocus])
  const extraFilters = React.useSyncExternalStore(organizeFilterSource.subscribe, organizeFilterSource.getSnapshot)
  const attentionFilter = extraFilters.find(item => item.id === 'attention')
  const attentionSnapshot = attentionFilter?.store.getSnapshot()
  const attentionRows = attentionSnapshot?.rows ?? []
  const attentionIds = useMemo(() => new Set(attentionRows.map(row => row.id)), [attentionRows])
  useEffect(() => {
    if (!statusSnapshot.available && filter.kind === 'interrupted') setFilter({ kind: 'all' })
    if (!statusSnapshot.available && attentionFilter === undefined && filter.kind === 'waiting') setFilter({ kind: 'all' })
  }, [statusSnapshot.available, attentionFilter, filter.kind])
  useEffect(() => {
    attentionFilter?.setOrganizerFilter({ active: filter.kind === 'waiting', query })
    return () => attentionFilter?.setOrganizerFilter({ active: false, query: '' })
  }, [attentionFilter, filter.kind, query])
  const rows = useMemo(
    () => organizeRows(listedSessions(list, { archivedIds }), state, statuses, statusSnapshot.sessions, list),
    [list, archivedIds, state, statuses, statusSnapshot.sessions],
  )
  const searchableRows = useMemo(() => organizeVisible(rows, { query }), [rows, query])
  const rowsWithAttention = useMemo(() => organizeAttentionRows(rows, attentionRows, {
    childTitle: attentionFilter?.childTitle ?? 'Subagent request',
    unavailable: !['ready', 'syncing'].includes(attentionSnapshot?.phase),
  }), [rows, attentionRows, attentionFilter, attentionSnapshot?.phase])
  const searched = useMemo(() => organizeVisible(rowsWithAttention, { query }), [rowsWithAttention, query])
  const matchingAttentionIds = useMemo(
    () => new Set(searched.filter(row => attentionIds.has(row.id)).map(row => row.id)),
    [searched, attentionIds],
  )
  const visibleRows = filter.kind === 'waiting' ? searched : searchableRows
  const visible = useMemo(() => organizeVisible(visibleRows, { filter, attentionIds: matchingAttentionIds }), [visibleRows, filter, matchingAttentionIds])
  const selectable = useMemo(() => new Set(visible.filter(entry => !entry.child && !entry.attentionUnavailable).map(entry => entry.id)), [visible])
  const selected = useMemo(() => new Set([...selection].filter(id => selectable.has(id))), [selectable, selection])
  useEffect(() => {
    if (selected.size !== selection.size) {
      setSelected(selected)
      setBatchFailed(undefined)
    }
  }, [selected, selection])
  const counts = useMemo(() => {
    const next = organizeCounts(searchableRows)
    next.waiting = organizeWaitingCount(searched, matchingAttentionIds)
    return next
  }, [searchableRows, searched, matchingAttentionIds])
  const waitingCount = attentionSnapshot?.phase === 'syncing'
    ? t('attention.unknownCount')
    : attentionSnapshot?.phase !== 'ready' && attentionRows.length === 0 && !statusSnapshot.available
      ? '—'
      : counts.waiting
  const groups = useMemo(() => (
    by === 'label' ? groupByLabel(visible, state.labels) : groupByDate(visible, Date.now())
  ), [by, visible, state.labels])
  const orderedIds = groups.flatMap(group => group.entries).map(entry => entry.id).filter(id => selectable.has(id))
  useEffect(() => {
    if (labelMenuOpen && (selected.size === 0 || managing)) closeLabelMenu(false)
    const pending = batchReturn.current
    if (pending === undefined || selected.size > 0) return
    batchReturn.current = undefined
    if (!batchFocused.current) return
    batchFocused.current = false
    const id = orderedIds[Math.min(pending.index, orderedIds.length - 1)]
    ;(rowChecks.current.get(id) ?? searchRef.current)?.focus?.()
  })
  /** 批量操作栏可能随操作消失：记下这些会话中第一条所在的行，消失后焦点移到那一行。 */
  const keepBatchPlace = ids => { batchReturn.current = { index: Math.max(0, orderedIds.findIndex(id => ids.includes(id))) } }
  const openManage = () => {
    setDrafts({})
    setNameProblems({})
    setManaging(true)
  }
  const savingNames = useRef(new WeakMap())
  const [finishing, setFinishing] = useState(false)
  const saveName = async (labelId, draft) => {
    const name = draft.value
    const clear = () => setDrafts(current => current[labelId] === draft ? { ...current, [labelId]: undefined } : current)
    if (draft.base === name.trim()) {
      clear()
      setNameProblems(current => ({ ...current, [labelId]: undefined }))
      return true
    }
    // 和其他标签存着的名字、显示出来的名字都不能相同。
    const shown = state.labels.map(label => ({ id: label.id, name: organizeLabelText(t, label) }))
    const problem = organizeRenameProblem(name, [...state.labels, ...shown], labelId)
    setNameProblems(current => ({ ...current, [labelId]: problem }))
    if (problem !== undefined) return false
    // 输入的是当前语言下的默认名时存默认中文名，换语言后名字照常跟着走。
    const stored = name.trim() === t(`organize.label.${labelId}`) ? ORGANIZE_DEFAULT_NAMES[labelId] : name
    const result = await organizeStore.apply({ op: 'renameLabel', labelId, name: stored, expectedName: draft.stored })
    if (result.ok) clear()
    if (result.code === 'name.changed') {
      setNameProblems(current => ({ ...current, [labelId]: 'organize.page.nameChanged' }))
      await organizeStore.load({ fresh: true })
      return false
    }
    if (result.ok !== true) {
      const key = result.code === 'name.empty' ? 'organize.page.nameEmpty'
        : result.code === 'name.duplicate' ? 'organize.page.nameDup'
          : result.code === 'name.tooLong' ? 'organize.page.nameTooLong' : undefined
      setNameProblems(current => ({ ...current, [labelId]: key ?? { message: organizeFailureText(t, result) } }))
      if (key === undefined) console.warn(`dsh-workbench/organize: 改名失败：${result.code ?? result.message}`)
    }
    return result.ok
  }
  const rename = labelId => {
    const draft = drafts?.[labelId]
    if (!draft) return true
    const pending = savingNames.current.get(draft)
    if (pending) return pending
    const saving = saveName(labelId, draft).finally(() => savingNames.current.delete(draft))
    savingNames.current.set(draft, saving)
    return saving
  }
  const finishManage = async () => {
    setFinishing(true)
    const results = await Promise.all(ORGANIZE_LABEL_IDS.map(rename))
    setFinishing(false)
    if (results.every(Boolean)) setManaging(false)
  }
  const runBatch = async (op) => {
    if (!op.sessionIds.every(id => selectable.has(id))) return
    setBatchFailed(undefined)
    setBatchRetry(undefined)
    keepBatchPlace(op.sessionIds)
    const result = await organizeStore.apply(op)
    if (result.ok !== true) {
      batchReturn.current = undefined
      setBatchFailed(organizeFailureText(t, result))
      setBatchRetry(op)
    }
  }
  const toggle = (id) => {
    if (!selectable.has(id)) return
    batchReturn.current = undefined
    setSelected(current => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const openSession = (id) => {
    organizeCtx.uiWorkspace?.openSession(id)
  }
  const openLabelMenu = (focusIndex = 0) => {
    setLabelMenuFocus(focusIndex)
    setLabelMenuOpen(true)
    // 菜单已经打开时两个状态可能都不变，聚焦效果不会重跑。
    labelItemRefs.current[focusIndex]?.focus?.()
  }
  const closeLabelMenu = (restoreFocus) => {
    setLabelMenuOpen(false)
    setLabelMenuFocus(0)
    if (restoreFocus) labelButtonRef.current?.focus?.()
  }
  const row = (entry) => {
    const labelId = entry.labelId
    const unread = entry.unread
    const statusKey = entry.attentionUnconfirmed || entry.attentionUnavailable
      ? undefined
      : sessionStatusKey(entry, statuses.get(entry.id) ?? { pendingInteraction: { kind: entry.attentionKind } })
    const statusTags = []
    if (entry.attentionUnconfirmed || entry.attentionUnavailable) statusTags.push(h('span', { key: 'attention-unknown', className: 'dwb-og-status', 'data-tone': 'pending' }, t('attention.unknown')))
    if (statusKey !== undefined) statusTags.push(h('span', { key: 'official', className: 'dwb-og-status', 'data-tone': statusKey === 'session.status.running' ? 'running' : 'pending' }, t(statusKey)))
    if (entry.runningChild && statusKey !== 'session.status.running') statusTags.push(h('span', { key: 'child-running', className: 'dwb-og-status', 'data-tone': 'running' }, t('session.status.running')))
    if (entry.officialError) statusTags.push(h('span', { key: 'official-error', className: 'dwb-og-status', 'data-tone': 'error' }, t('organize.status.officialError')))
    if (entry.status?.interrupted) statusTags.push(h('span', { key: 'interrupted', className: 'dwb-og-status', 'data-tone': 'error' }, t('organize.status.interrupted')))
    if (entry.status?.waiting) statusTags.push(h('span', { key: 'waiting', className: 'dwb-og-status', 'data-tone': 'pending' }, t('organize.status.decision')))
    if (entry.status?.incomplete) statusTags.push(h('span', { key: 'incomplete', className: 'dwb-og-status', 'data-tone': 'pending' }, t('organize.status.incomplete')))
    if (unread) statusTags.push(h('span', { key: 'unread', className: 'dwb-og-status', 'data-tone': 'unread' }, t('organize.unread')))
    const time = organizeTimeParts(entry.updatedAt, Date.now())
    const timeText = entry.attentionPending
      ? entry.attentionReceivedAt === null ? '—' : new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(entry.attentionReceivedAt)
      : time.kind === 'today' ? `${time.hh}:${time.mm}`
        : time.kind === 'yesterday' ? t('organize.time.yesterday')
          : t('organize.time.date', { month: String(time.month), day: String(time.day) })
    return h('div', {
      key: entry.id, className: 'dwb-og-row',
      onClick: () => { if (!entry.attentionUnavailable) openSession(entry.id) },
    },
    h('input', {
      type: 'checkbox', className: 'dwb-og-check', checked: selected.has(entry.id), disabled: !selectable.has(entry.id),
      'aria-label': entry.displayTitle,
      ref: node => { if (node) rowChecks.current.set(entry.id, node); else rowChecks.current.delete(entry.id) },
      onClick: (event) => { event.stopPropagation() },
      onChange: () => { toggle(entry.id); setBatchFailed(undefined) },
    }),
    h('span', { className: 'dwb-og-rowdot' },
      h(OrganizePanelDot, {
        kind: entry.panelDotKind,
        labelColor: labelId === null ? null : ORGANIZE_LABEL_COLORS[labelId],
      })),
    h('button', {
      type: 'button', className: 'dwb-og-title', disabled: entry.attentionUnavailable || undefined,
      onClick: (event) => { event.stopPropagation(); if (!entry.attentionUnavailable) openSession(entry.id) },
    }, entry.displayTitle),
    h('span', { className: 'dwb-og-ws' }, sessionWorkspaceName(entry.cwd)),
    h('span', { className: 'dwb-og-statuses' }, ...statusTags),
    h('span', { className: 'dwb-og-time' }, timeText))
  }
  const chip = (kind, labelId, labelNode, count, active) => h('button', {
    key: labelId ?? kind, type: 'button', className: 'dwb-og-chip' + (active ? ' on' : ''),
    'aria-pressed': active, onClick: () => { setFilter(kind === 'label' ? { kind, labelId } : { kind }) },
  }, labelNode, h('span', { className: 'dwb-og-chipn' }, String(count)))
  const labelChips = state.labels
    .filter(label => counts[label.id] > 0 || filter.kind === 'label' && filter.labelId === label.id)
    .map(label => chip('label', label.id, h(Fragment, null,
      h(OrganizeDot, { color: ORGANIZE_LABEL_COLORS[label.id] }),
      h('span', null, organizeLabelText(t, label))), counts[label.id], filter.kind === 'label' && filter.labelId === label.id))
  const groupTitle = (key) => key === null ? t('organize.none')
    : by === 'label' ? organizeLabelName(state, key)
    : t(`organize.page.group.${key === 'today' || key === 'yesterday' || key === 'thisWeek' || key === 'earlier' ? key : 'earlier'}`)
  const error = snapshot.error
  return h('div', { className: 'dwb-og-page' },
    h('div', { className: 'dwb-og-bar' },
      h('h4', null, t('organize.panel')),
      h('span', { className: 'dwb-og-grow' }),
      h('div', { className: 'dwb-og-search' },
        h(ui.IconSearchOutlineRegular, { size: 14 }),
        h('input', {
          ref: searchRef, type: 'text', value: query, placeholder: t('organize.page.search'), 'aria-label': t('organize.page.search'),
          onChange: (event) => { setQuery(event.target.value) },
        })),
      h('div', { className: 'dwb-og-seg', role: 'group', 'aria-label': t('organize.page.byDate') },
        h('button', { type: 'button', className: by === 'date' ? 'on' : '', 'aria-pressed': by === 'date', onClick: () => { setBy('date') } }, t('organize.page.byDate')),
        h('button', { type: 'button', className: by === 'label' ? 'on' : '', 'aria-pressed': by === 'label', onClick: () => { setBy('label') } }, t('organize.page.byLabel')))),
    managing ? h('div', { className: 'dwb-og-manage' },
      h('div', { className: 'dwb-og-bar' },
        h('h4', null, t('organize.page.manage')),
        h('span', { className: 'dwb-og-grow' }),
        h(ui.Button, { variant: 'primary', size: 'sm', disabled: finishing, onClick: finishManage }, t('organize.page.manageDone'))),
      h('div', { className: 'dwb-og-manage-rows' }, state.labels.map(label => h('div', { key: label.id, className: 'dwb-og-manage-row' },
        h(OrganizeDot, { color: ORGANIZE_LABEL_COLORS[label.id] }),
        h('input', {
          type: 'text', className: 'dwb-og-manage-input', value: drafts?.[label.id]?.value ?? organizeLabelText(t, label),
          'aria-label': organizeLabelText(t, label),
          onChange: event => {
            const value = event.target.value
            // base 是开始编辑时框里显示的名字，stored 是那时存着的名字（写入时核对别处有没有改过）。
            const latest = { base: organizeLabelText(t, label), stored: label.name }
            setDrafts(current => ({ ...current, [label.id]: { ...(nameProblems[label.id] === 'organize.page.nameChanged' ? latest : current[label.id] ?? latest), value } }))
            setNameProblems(current => ({ ...current, [label.id]: undefined }))
          },
          readOnly: finishing,
          'aria-invalid': nameProblems[label.id] !== undefined || undefined,
          'aria-describedby': nameProblems[label.id] === undefined ? undefined : 'dwb-og-problem-' + label.id,
          onBlur: () => { void rename(label.id) },
          onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); event.target.blur() } },
        }),
        h('span', { className: 'dwb-og-manage-count' }, t('organize.page.manageCount', { n: String(counts[label.id]) })),
        nameProblems[label.id] === undefined ? null
          : h('span', { className: 'dwb-og-manage-problem', id: 'dwb-og-problem-' + label.id, role: 'alert' }, typeof nameProblems[label.id] === 'string'
            ? t(nameProblems[label.id])
            : t('organize.page.writeFailed', nameProblems[label.id]))))),
      h('p', { className: 'dwb-og-hint' }, t('organize.page.manageHint'))) : null,
    !managing ? h('div', { className: 'dwb-og-bar' },
      chip('all', undefined, h('span', null, t('organize.page.chipAll')), counts.all, filter.kind === 'all'),
      ...labelChips,
      chip('unread', undefined, h('span', null, t('organize.unread')), counts.unread, filter.kind === 'unread'),
      statusSnapshot.available || attentionFilter ? chip('waiting', undefined, h('span', null, t('organize.status.waiting')), waitingCount, filter.kind === 'waiting') : null,
      statusSnapshot.available ? chip('interrupted', undefined, h('span', null, t('organize.status.interrupted')), counts.interrupted, filter.kind === 'interrupted') : null,
      chip('none', undefined, h('span', null, t('organize.none')), counts.none, filter.kind === 'none'),
      h('span', { className: 'dwb-og-grow' }),
      h(ui.Button, { variant: 'outline', size: 'sm', onClick: openManage }, t('organize.page.manage'))) : null,
    attentionFilter ? h(Fragment, null,
      h('p', { className: 'dwb-og-hint', role: 'status' }, filter.kind !== 'waiting' ? ''
        : attentionSnapshot?.phase === 'ready' ? t('attention.timeHint') : t(`attention.${attentionSnapshot?.phase ?? 'loading'}`)),
      attentionSnapshot?.phase === 'syncing' && filter.kind === 'waiting'
        ? h('button', { type: 'button', className: 'dwb-og-chip', onClick: () => { window.location.reload() } }, t('attention.reload'))
        : null) : null,
    selected.size > 0 && !managing ? h('div', {
      className: 'dwb-og-batch',
      onFocus: () => { batchFocused.current = true },
      onBlur: (event) => { if (!event.currentTarget.contains(event.relatedTarget)) batchFocused.current = false },
    },
      h('input', {
        type: 'checkbox', className: 'dwb-og-check', checked: selectable.size === selected.size,
        'aria-label': t('organize.selectAll'),
        onChange: (event) => {
          if (event.target.checked) batchReturn.current = undefined
          else keepBatchPlace([...selected])
          setSelected(event.target.checked ? new Set(selectable) : new Set())
        },
      }),
      h('span', null, t('organize.page.selected', { n: String(selected.size) })),
      h('span', { className: 'dwb-og-grow' }),
      h('span', { className: 'dwb-og-batch-labels' },
        h(ui.Button, {
          ref: labelButtonRef, variant: 'outline', size: 'sm', 'aria-haspopup': 'menu', 'aria-expanded': labelMenuOpen,
          // 收起菜单时不让按下鼠标先移走焦点，否则菜单失焦关闭后，随后的点击又把它打开。
          onMouseDown: (event) => { if (labelMenuOpen) event.preventDefault() },
          onClick: () => { if (labelMenuOpen) closeLabelMenu(true); else openLabelMenu(0) },
          onKeyDown: (event) => {
            if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && isPlainKey(event)) {
              event.preventDefault()
              openLabelMenu(event.key === 'ArrowUp' ? Math.max(0, state.labels.length - 1) : 0)
            } else if (event.key === 'Escape' && labelMenuOpen) {
              event.preventDefault()
              closeLabelMenu(true)
            }
          },
        },
          t('organize.page.setLabel'), h(ui.IconChevronDownOutlineRegular, { size: 12 })),
        labelMenuOpen ? h('div', {
          className: 'dwb-og-labelmenu', role: 'menu', 'aria-label': t('organize.page.setLabel'),
          onMouseDown: (event) => { event.preventDefault() },
          onBlur: (event) => {
            if (event.currentTarget.contains(event.relatedTarget)) return
            // 整个窗口失去焦点时焦点元素不变，菜单保持打开。
            if (typeof document !== 'undefined' && document.activeElement === event.target) return
            closeLabelMenu(false)
          },
          onKeyDown: (event) => {
            const count = state.labels.length
            if (count === 0) return
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              closeLabelMenu(true)
            } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') && isPlainKey(event)) {
              event.preventDefault()
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1
                : (labelMenuFocus + (event.key === 'ArrowDown' ? 1 : -1) + count) % count
              setLabelMenuFocus(next)
            }
          },
        },
          state.labels.map((label, itemIndex) => h('button', {
            key: label.id, type: 'button', role: 'menuitem', className: 'dwb-og-labelmenu-item',
            tabIndex: itemIndex === labelMenuFocus ? 0 : -1,
            ref: node => { if (node) labelItemRefs.current[itemIndex] = node; else delete labelItemRefs.current[itemIndex] },
            onClick: () => {
              closeLabelMenu(true)
              void runBatch({ op: 'setLabel', sessionIds: [...selected], labelId: label.id })
            },
          }, h(OrganizeDot, { color: ORGANIZE_LABEL_COLORS[label.id] }), h('span', null, organizeLabelText(t, label))))) : null),
      h(ui.Button, {
        variant: 'outline', size: 'sm',
        onClick: () => { void runBatch({ op: 'setLabel', sessionIds: [...selected], labelId: null }) },
      }, t('organize.page.clearLabel')),
      h(ui.Button, { variant: 'ghost', size: 'sm', onClick: () => { keepBatchPlace([...selected]); setSelected(new Set()) } }, t('organize.page.clearSelection')),
      batchFailed === undefined || !batchRetry?.sessionIds.every(id => selected.has(id)) ? null : h('span', { className: 'dwb-og-batch-fail', role: 'alert' },
        t('organize.page.writeFailed', { message: batchFailed }),
        h(ui.Button, { variant: 'ghost', size: 'sm', onClick: () => { void runBatch(batchRetry) } }, t('organize.page.retry')))) : null,
    error !== undefined ? h('div', { className: 'dwb-og-error', role: 'alert' },
      h(ui.IconWarningOutlineRegular, { size: 14 }),
      h('span', null, error === 'corrupt' ? t('organize.page.corrupt') : t('organize.page.loadFailed', { message: error.message })),
      h(ui.Button, { variant: 'ghost', size: 'sm', onClick: () => { void organizeStore.load() } }, t('organize.page.retry'))) : null,
    !managing && visible.length === 0 ? h('div', { className: 'dwb-og-empty' },
      h('b', null, t('organize.page.empty')),
      h(ui.Button, { variant: 'outline', size: 'sm', onClick: () => { setQuery(''); setFilter({ kind: 'all' }) } }, t('organize.page.clearFilter'))) : null,
    !managing && visible.length > 0 ? h('div', { className: 'dwb-og-groups' }, groups
      .filter(group => group.entries.length > 0)
      .map(group => h('section', { key: String(group.key), className: 'dwb-og-group' },
        h('div', { className: 'dwb-og-gh' }, groupTitle(group.key),
          h('span', { className: 'dwb-og-ghn' }, String(group.entries.length))),
        ...group.entries.map(row)))) : null)
}

// ---------- 样式 ----------

/** 本模块自己的样式（style.js 是共用文件，别的分支同时在改，不往里加）。 */
const ORGANIZE_CSS = `
.dwb-og-dot{display:inline-block;width:8px;height:8px;border-radius:50%;flex:0 0 auto}
.dwb-og-micon{display:inline-flex;align-items:center;gap:1px}
.dwb-og-lead{display:inline-flex;width:16px;height:20px;align-items:center;justify-content:center}
.dwb-og-state-lead{display:inline-flex;width:16px;height:20px;align-items:center;justify-content:center}
.dwb-og-row-state{display:none}
.dwb-og-hover{display:flex;align-items:center;gap:6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dwb-og-page{display:flex;flex-direction:column;gap:0;height:100%;min-height:0;box-sizing:border-box;padding:16px 20px calc(16px + var(--dsh-frame-leading-clearance, 0px));font-size:13px;color:var(--dsw-alias-label-primary);overflow-y:auto}
.dwb-og-bar{display:flex;align-items:center;gap:8px;padding:4px 0;flex-wrap:wrap}
.dwb-og-bar h4{margin:0;font-size:14px;font-weight:500}
.dwb-og-grow{flex:1 1 auto}
.dwb-og-search{display:flex;align-items:center;gap:6px;height:28px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-tertiary);min-width:200px}
.dwb-og-search input{flex:1 1 auto;min-width:0;border:none;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;outline:none}
.dwb-og-search input::placeholder{color:var(--dsw-alias-label-dimmed)}
.dwb-og-seg{display:inline-flex;background:var(--dsw-alias-interactive-bg-hover);border-radius:var(--dsw-radius-sm)}
.dwb-og-seg button{border:none;background:transparent;padding:4px 10px;font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer}
.dwb-og-seg button.on{background:var(--dsw-alias-bg-layer-1);box-shadow:var(--dsw-elevation-soft);color:var(--dsw-alias-label-primary)}
.dwb-og-chip{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 9px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer}
.dwb-og-chip:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dwb-og-chip.on{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-label-primary)}
.dwb-og-chipn{color:var(--dsw-alias-label-tertiary)}
.dwb-og-batch{display:flex;align-items:center;gap:8px;padding:6px 10px;margin:2px 0;border-radius:var(--dsw-radius-lg);border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2)}
.dwb-og-batch-labels{position:relative;display:inline-flex}
.dwb-og-labelmenu{position:absolute;top:calc(100% + 4px);left:0;z-index:30;display:grid;gap:2px;min-width:160px;padding:4px;border-radius:var(--dsw-radius-lg);background:var(--dsw-menu-surface-fill);backdrop-filter:var(--dsw-menu-backdrop-filter);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent);border:0}
.dwb-og-labelmenu-item{display:flex;align-items:center;gap:8px;width:100%;padding:5px 8px;border:none;border-radius:var(--dsw-radius-md);background:transparent;font-size:13px;color:var(--dsw-alias-label-primary);text-align:left;cursor:pointer}
.dwb-og-labelmenu-item:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dwb-og-batch-fail{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-state-error-primary)}
.dwb-og-error{display:flex;align-items:center;gap:8px;padding:8px 12px;border-radius:var(--dsw-radius-lg);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent);color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px}
.dwb-og-error>span{flex:1 1 auto}
.dwb-og-empty{display:grid;justify-items:center;gap:6px;padding:36px 12px;color:var(--dsw-alias-label-tertiary);text-align:center}
.dwb-og-empty>b{font-size:14px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.dwb-og-groups{display:grid;grid-template-columns:auto auto minmax(0,1.4fr) minmax(0,.8fr) fit-content(32%) auto;gap:14px 8px;padding-top:6px;container:dwb-og-groups/inline-size}
.dwb-og-group,.dwb-og-row{display:grid;grid-column:1/-1;grid-template-columns:subgrid}
.dwb-og-gh{grid-column:1/-1;display:flex;align-items:baseline;gap:6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);padding:2px 0 4px}
.dwb-og-ghn{color:var(--dsw-alias-label-dimmed)}
.dwb-og-row{align-items:center;gap:8px;padding:6px 8px;border-radius:var(--dsw-radius-md);cursor:pointer}
.dwb-og-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dwb-og-rowdot{display:inline-flex;width:16px;justify-content:center}
.dwb-og-check{margin:0;accent-color:var(--dsw-alias-brand-primary)}
.dwb-og-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary);border:none;background:transparent;padding:0;font:inherit;text-align:left;min-width:0;cursor:pointer}
.dwb-og-search:focus-within{border-color:var(--dsw-alias-state-business-primary)}
.dwb-og-chip:focus-visible,.dwb-og-seg button:focus-visible,.dwb-og-title:focus-visible,.dwb-og-labelmenu-item:focus-visible,.dwb-og-manage-input:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.dwb-og-ws{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.dwb-og-statuses{display:inline-flex;align-items:center;justify-content:flex-end;gap:6px;min-width:0;flex-wrap:wrap}
.dwb-og-status{font-size:12px;line-height:16px;padding:1px 6px;border-radius:var(--dsw-radius-xs);border:.5px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.dwb-og-status[data-tone=pending]{color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 12%,transparent);border:none}
.dwb-og-status[data-tone=running]{color:var(--dsw-alias-state-business-primary);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 10%,transparent);border:none}
.dwb-og-status[data-tone=error]{color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent);border:none}
.dwb-og-status[data-tone=unread]{color:var(--dsw-alias-state-success-primary);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 10%,transparent);border:none}
.dwb-og-time{font-size:12px;color:var(--dsw-alias-label-tertiary);justify-self:end;font-variant-numeric:tabular-nums;white-space:nowrap}
.dwb-og-row-dot{display:inline-block;width:10px;height:10px;border-radius:50%;color:var(--dsw-alias-state-business-primary)}
.dwb-og-row-dot::after{content:'';display:block;width:6px;height:6px;margin:2px;border-radius:50%;background:currentColor}
.dwb-og-row-dot-warning{color:var(--dsw-alias-state-warn-primary)}
.dwb-og-row-dot-error{color:var(--dsw-alias-state-error-primary)}
.dwb-og-row-dot-unread{color:var(--dsw-alias-state-success-primary)}
[data-row-key^='session:']:has(.dwb-og-row-state[data-dwb-og-kind=warning]) > [class*='slot'] [data-state='done']{color:var(--dsw-alias-state-warn-primary)!important}
[data-row-key^='session:']:has(.dwb-og-row-state[data-dwb-og-kind=error]) > [class*='slot'] [data-state='done']{color:var(--dsw-alias-state-error-primary)!important}
[data-row-key^='session:']:has(.dwb-og-row-state[data-dwb-og-kind]) [data-session-schedule-mark]{display:none!important}
.dwb-og-status-blocks{display:grid;gap:8px;margin-top:8px;padding-bottom:8px;border-bottom:.5px solid rgba(255,255,255,.12)}
.dwb-og-status-block{display:grid;grid-template-columns:10px minmax(0,1fr) auto;column-gap:8px;row-gap:2px;align-items:center;font-size:12px;line-height:20px;color:rgb(255,255,255)}
.dwb-og-status-head{display:contents}
.dwb-og-state-dot{width:6px;height:6px;margin-inline-start:2px;border-radius:50%}
.dwb-og-state-dot-warning{background:var(--dsw-alias-state-warn-primary)}
.dwb-og-state-dot-error{background:var(--dsw-alias-state-error-primary)}
.dwb-og-status-progress,.dwb-og-status-extra{color:rgb(173,178,184)}
.dwb-og-status-detail{grid-column:2 / -1;color:rgb(207,211,214);font-size:12px;line-height:16px;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;white-space:normal;overflow-wrap:anywhere}
.dwb-og-status-extra{grid-column:2 / -1;font-size:12px;line-height:16px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dwb-og-manage{display:grid;gap:10px;padding:12px;border-radius:var(--dsw-radius-lg);border:.5px solid var(--dsw-alias-border-l3);margin-top:4px}
.dwb-og-manage-rows{display:grid;gap:8px}
.dwb-og-manage-row{display:grid;grid-template-columns:auto minmax(200px,320px) auto 1fr;align-items:center;gap:10px}
.dwb-og-manage-input{height:28px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;outline:none}
.dwb-og-manage-input:focus{border-color:var(--dsw-alias-state-business-primary)}
.dwb-og-manage-count{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.dwb-og-manage-problem{font-size:12px;color:var(--dsw-alias-state-error-primary)}
.dwb-og-hint{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
/* 分段轨道不再用 overflow 裁切（否则选中滑块的阴影被裁掉）：首尾按钮贴边的那两角自己跟上轨道的圆角 */
.dwb-og-seg button:first-child{border-top-left-radius:var(--dsw-radius-sm);border-bottom-left-radius:var(--dsw-radius-sm)}
.dwb-og-seg button:last-child{border-top-right-radius:var(--dsw-radius-sm);border-bottom-right-radius:var(--dsw-radius-sm)}
@container dwb-og-groups (max-width:400px){
  .dwb-og-group{display:block}
  .dwb-og-row{grid-template-columns:auto auto minmax(0,1fr) auto;align-items:start}
  .dwb-og-title{grid-column:3;grid-row:1;min-width:0}
  .dwb-og-ws{grid-column:3;grid-row:2;min-width:0}
  .dwb-og-statuses{grid-column:3 / -1;grid-row:3;justify-self:start;justify-content:flex-start}
  .dwb-og-time{grid-column:4;grid-row:1;justify-self:end}
}
`

/** 窗口重新获得焦点时重读一次数据（另一个窗口可能改了）；返回移除函数。 */
function mountOrganizeFocusReload(reload) {
  return mountWindowFocusReload(reload)
}

/**
 * 挂载本功能的界面（插件页里这一行开着时调用）：会话行菜单、行首圆点、悬停卡片、
 * 侧边栏「会话」页和官方阅读状态快捷键；返回撤销函数，这一行关掉时撤掉全部。
 * @param {{ctx: object, store: object, t: Function}} app 入口上下文。
 * @returns {() => void} 撤销函数。
 */
export function applyOrganize(app) {
  const { ctx } = app
  organizeCtx = ctx
  organizeT = app.t
  const store = createOrganizeStore()
  organizeStore = store
  const statusStore = createOrganizeStatusStore()
  organizeStatusStore = statusStore
  const officialStatus = ctx.uiSession?.sessionStatus
  organizeOfficialStatus = officialStatus
  // 窗口回到前台时并入在途的读取；连接重置要求拿到新版本，在途的那一次可能是断线前的。
  const reload = () => { void store.load(); void statusStore.load() }
  const refetch = () => { void store.load({ fresh: true }); void statusStore.load({ fresh: true }) }
  const disposers = [mountModuleStyle('dsh-workbench-organize', ORGANIZE_CSS)]
  const keep = (dispose) => { disposers.push(dispose) }
  keep(ctx.effect(() => ctx.contextMenus.register({
    id: 'dsh-workbench.organize',
    target: 'session',
    // 排在官方「分叉」（300）后面、「复制 Session ID」（450）前面；标签或语言变了重算。
    order: 320,
    observe: () => [store, ctx.locale],
    resolve: ({ sessionId }) => organizeMenuActions(
      store.getSnapshot().state, organizeT, sessionId,
      async op => {
        const result = await store.apply(op)
        if (!result.ok) throw new Error(organizeFailureText(app.t, result))
      },
    ),
  }), '@miint-sunny/dsh-workbench/organize: session menu'))
  keep(ctx.effect(() => ctx.slots.inject('contextMenu.icon', function* () {
    for (const id of ORGANIZE_LABEL_IDS) {
      yield ctx.slots.register(
        { name: 'contextMenu.icon', key: `dsh-workbench.label.${id}` },
        (props) => h(OrganizeMenuLabelIcon, { ...props, color: ORGANIZE_LABEL_COLORS[id] }))
    }
    // 图标组件在渲染时才取（ui 是拼进 bundle 后才有的全局，测试环境没有）。
    yield ctx.slots.register(
      { name: 'contextMenu.icon', key: 'dsh-workbench.organize.labels' },
      (props) => h(ui.IconChecklistOutlineRegular, props))
    yield ctx.slots.register(
      { name: 'contextMenu.icon', key: 'dsh-workbench.organize.clear' },
      (props) => h(ui.IconCloseOutlineRegular, props))
  }), '@miint-sunny/dsh-workbench/organize: menu icons'))
  keep(ctx.effect(() => ctx.slots.inject('sidebar.session.row.leading', () => ctx.slots.register(
    { name: 'sidebar.session.row.leading', id: 'dsh-workbench-organize', order: 50, locale: PACKAGE_NAME },
    OrganizeRowDot)), '@miint-sunny/dsh-workbench/organize: row dot'))
  keep(ctx.effect(() => ctx.slots.inject('sidebar.session.row.hover', () => ctx.slots.register(
    { name: 'sidebar.session.row.hover', id: 'dsh-workbench-organize', order: 50, locale: PACKAGE_NAME },
    OrganizeRowHover)), '@miint-sunny/dsh-workbench/organize: row hover'))
  keep(ctx.effect(() => ctx.slots.inject('sidebar.workspaces.session.row.action', () => ctx.slots.register(
    { name: 'sidebar.workspaces.session.row.action', id: 'dsh-workbench-organize-status', order: 50, locale: PACKAGE_NAME },
    OrganizeRowStateMarker)), '@miint-sunny/dsh-workbench/organize: row state marker'))
  keep(ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
    { name: 'sidebar.panellist', id: ORGANIZE_PANEL_ID, order: 20, locale: PACKAGE_NAME, label: () => organizeT('organize.panel') },
    OrganizePanelIcon)), '@miint-sunny/dsh-workbench/organize: panel button'))
  keep(ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register(
    { name: 'main', key: ORGANIZE_PANEL_ID, locale: PACKAGE_NAME },
    OrganizePage)), '@miint-sunny/dsh-workbench/organize: sessions page'))
  keep(ctx.effect(() => ctx.on('connection/reset', refetch), '@miint-sunny/dsh-workbench/organize: refetch on reconnect'))
  // 官方快照不可变。只比较影响补读的字段，避免每条通知都给整张表排序、序列化。
  const facts = () => ({
    list: ctx.sessions.list.getSnapshot(),
    statuses: officialStatus?.getSnapshot() ?? new Map(),
    archived: ctx.workspaces?.list?.getSnapshot?.().archivedSessionIds ?? [],
  })
  const running = (snapshot, id) => snapshot.list.byId?.[id]?.running || snapshot.statuses.get(id)?.running
  const cardsOf = (list, id) => list.projectionsBySession?.[id]?.values?.workbenchSessionCards?.cards
  const changed = (before, after) => {
    if (before.archived !== after.archived && (before.archived.length !== after.archived.length
      || after.archived.some((id, i) => id !== before.archived[i]))) return true
    if (before.list !== after.list) {
      const old = before.list.byId ?? {}, rows = after.list.byId ?? {}
      if (Object.keys(old).length !== Object.keys(rows).length) return true
      for (const id in rows) {
        if (!old[id] || old[id].blank !== rows[id].blank || (running(before, id) && !running(after, id))) return true
        const left = cardsOf(before.list, id), right = cardsOf(after.list, id)
        if (left !== right && (left?.length !== right?.length || left?.some((card, i) =>
          card.id !== right[i].id || card.state !== right[i].state))) return true
      }
    }
    if (before.statuses !== after.statuses) {
      if (before.statuses.size !== after.statuses.size) return true
      for (const [id, status] of after.statuses) {
        const old = before.statuses.get(id)
        if (!old || old.pendingInteraction?.kind !== status.pendingInteraction?.kind || old.completionFailed !== status.completionFailed
          || (running(before, id) && !running(after, id))) return true
      }
    }
    return false
  }
  let previous = facts()
  const scheduleStatusRefresh = () => {
    const current = facts()
    if (changed(previous, current)) statusStore.scheduleRefresh()
    previous = current
  }
  // 读取完成时也核对一次，覆盖快照已变、订阅通知尚未送达的情况。
  keep(statusStore.subscribe(scheduleStatusRefresh))
  keep(ctx.effect(() => ctx.sessions.list.subscribe(scheduleStatusRefresh), '@miint-sunny/dsh-workbench/organize: refresh status after session changes'))
  if (officialStatus !== undefined) {
    keep(ctx.effect(() => officialStatus.subscribe(scheduleStatusRefresh), '@miint-sunny/dsh-workbench/organize: refresh status after official changes'))
  }
  // 当前会话切换已读/未读（⌥⌘U），动作只调用官方读状态服务。
  keep(ctx.effect(() => ctx.shortcuts.register({
    id: 'dsh-workbench.session.unread',
    label: () => organizeT('organize.shortcut.unread'),
    aliases: [],
    // 官方注册时把全部平台的默认键都查一遍，查不过就抛错，所以只声明桌面端的这两个。
    defaults: {
      'desktop:macos': { code: 'KeyU', modifiers: ['primary', 'alt'] },
      'desktop:windows': { code: 'KeyU', modifiers: ['primary', 'alt'] },
    },
    regions: ['page', 'editable'], modals: [],
    resolve: organizeUnreadResolve(ctx, officialStatus, app.t),
  }), '@miint-sunny/dsh-workbench/organize: shortcut'))
  keep(mountOrganizeFocusReload(reload))
  reload()
  return () => {
    statusStore.cancelRefresh()
    for (const dispose of disposers.splice(0).reverse()) dispose()
    organizeStore = undefined
    organizeStatusStore = undefined
    organizeOfficialStatus = undefined
    organizeCtx = undefined
    organizeT = undefined
  }
}

defineFeature('organize', { inject: ORGANIZE_INJECT, zh: ORGANIZE_ZH, en: ORGANIZE_EN, mount: applyOrganize })
