/**
 * 更换主文件夹时读写工作区登记表文件（`storages/workspace.json`）的唯一入口。两种格式：
 * - 第 2 版（DSH 0.3）：工作区记录的 `path` 就是它的文件夹，一个文件夹只能属于一个工作区。
 * - 第 3 版（DSH 0.4）：记录里是 `defaultEnvironmentId`，目录在 `environments` 表里，第一个是主文件夹。会话按 id 归工作区，
 *   几个工作区可以用同一个主文件夹。
 * 其他版本由 registryProblems 拒绝，迁移、撤销和恢复都不写入。本模块只处理内容，不读写磁盘。
 */
import { registryVersion, storedFolders } from './workspace-registry.js'

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isTexts = value => Array.isArray(value) && value.every(item => typeof item === 'string')

/** 把缺少的成员插回原有相邻成员之间，保留当前列表的顺序。 */
export function insertOriginal(list, item, before) {
  if (list.includes(item)) return
  const index = before.indexOf(item)
  const next = before.slice(index + 1).find(key => list.includes(key))
  const prev = before.slice(0, index).reverse().find(key => list.includes(key))
  const at = next !== undefined ? list.indexOf(next) : prev !== undefined ? list.indexOf(prev) + 1 : Math.min(index, list.length)
  list.splice(at, 0, item)
}

/**
 * 登记表里一个工作区的全部目录，主文件夹在最前。
 * @param {object} data 登记表内容。
 * @param {string} id 工作区 id。
 * @returns {string[]} 没有这个工作区或读不出目录时为空。
 */
export function registeredFolders(data, id) {
  try {
    return data.tables.workspaces[id] === undefined ? [] : storedFolders(data, id)
  } catch {
    return [] // 目录写法不对：registryProblems 会列出原因并拒绝迁移
  }
}

/** 登记表里一个工作区的主文件夹；读不出时 undefined。 */
export const mainFolder = (data, id) => registeredFolders(data, id)[0]

/** 第 3 版的一条工作区记录和它的环境，照官方启动时的数据校验（dsh-workspace 的 spec.ts、validateStoredState）。 */
function recordProblems3(id, record, environments, owners) {
  if (!isObject(record) || typeof record.title !== 'string' || typeof record.defaultEnvironmentId !== 'string' || !isTexts(record.sessionIds)) return [`工作区 ${id} 的记录不完整`]
  const environment = environments[record.defaultEnvironmentId]
  if (environment === undefined) return [`工作区 ${id} 的目录记录 ${record.defaultEnvironmentId} 不存在`]
  const owner = owners.get(record.defaultEnvironmentId)
  if (owner !== undefined) return [`目录记录 ${record.defaultEnvironmentId} 同时被 ${owner} 和 ${id} 使用`]
  owners.set(record.defaultEnvironmentId, id)
  const resources = environment?.resources
  if (!Array.isArray(resources) || resources.length === 0 || !resources.every(item => item?.kind === 'dir' && typeof item.path === 'string' && item.path !== '')) {
    return [`工作区 ${id} 的目录无法识别`]
  }
  const paths = resources.map(item => item.path)
  return new Set(paths).size === paths.length ? [] : [`工作区 ${id} 的目录有重复`]
}

/**
 * DSH 启动工作区登记表时做的检查（dsh-workspace src/index.ts validateStoredState、recoverPendingMutation）。
 * @param {object} data workspace.json 的内容。
 * @returns {string[]} 问题；空数组表示过得了。
 */
export function registryProblems(data) {
  const version = registryVersion(data)
  if (version === undefined) return ['登记表不是 workspace v2 或 v3 格式']
  const problems = []
  const table = data.tables.workspaces
  const state = data.global
  if (state.pendingMutation !== undefined) problems.push('登记表有未完成的操作（pendingMutation）')
  const order = new Set()
  for (const id of state.workspaceIds) {
    if (order.has(id)) problems.push(`顺序里重复出现工作区 ${id}`)
    if (table[id] === undefined) problems.push(`顺序里的工作区 ${id} 没有记录`)
    order.add(id)
  }
  if (state.initialized && order.size !== Object.keys(table).length) problems.push('有工作区记录不在顺序里')
  const paths = new Map()
  const environments = new Map()
  const accounted = new Map()
  for (const [id, record] of Object.entries(table)) {
    if (version === 3) {
      const found = recordProblems3(id, record, data.tables.environments, environments)
      problems.push(...found)
      if (found.length > 0 && !isTexts(record?.sessionIds)) continue
    } else {
      if (paths.has(record.path)) problems.push(`路径 ${record.path} 同时被 ${paths.get(record.path)} 和 ${id} 占用`)
      paths.set(record.path, id)
    }
    for (const sessionId of record.sessionIds) {
      if (accounted.has(sessionId)) problems.push(`会话 ${sessionId} 同时记录在 ${accounted.get(sessionId)} 和 ${id}`)
      accounted.set(sessionId, id)
    }
  }
  return problems
}

/** 写回一个工作区的目录。第 2 版只有一个文件夹。 */
function setFolders(data, id, folders, updatedAt) {
  const record = data.tables.workspaces[id]
  if (registryVersion(data) === 2) {
    record.path = folders[0]
    return
  }
  const environment = data.tables.environments[record.defaultEnvironmentId]
  environment.resources = folders.map(path => ({ kind: 'dir', path }))
  if (updatedAt !== undefined) environment.updatedAt = updatedAt
}

/**
 * 主文件夹换成 path 以后的目录列表：其他目录保留，path 原本就在其他目录里时只留最前面的一份。
 * @param {string[]} folders 现在的目录。
 * @param {string} path 新的主文件夹。
 * @returns {string[]} 新的目录。
 */
export const foldersAfterChange = (folders, path) => [path, ...folders.slice(1).filter(item => item !== path)]

/**
 * 合并以后目标工作区的目录：原有的不动，再接上源工作区主文件夹以外的目录。
 * @param {string[]} target 目标工作区的目录。
 * @param {string[]} source 源工作区的目录。
 * @returns {string[]} 新的目录。
 */
export const foldersAfterMerge = (target, source) => [...new Set([...target, ...source.slice(1)])]

/**
 * 合并时会话日志要跟着改的目录记录编号：会话第一次运行时记下所属工作区的目录记录，源工作区的那份随合并删除。
 * @param {object} data 登记表内容。
 * @param {string} from 源工作区。
 * @param {string} to 目标工作区。
 * @returns {{ from: string, to: string } | undefined} 第 2 版没有目录记录。
 */
export function environmentChange(data, from, to) {
  if (registryVersion(data) !== 3) return undefined
  const { workspaces } = data.tables
  return { from: workspaces[from].defaultEnvironmentId, to: workspaces[to].defaultEnvironmentId }
}

/**
 * 按预览改登记表：换主文件夹，或者把源工作区并入目标工作区。
 * @param {object} data 登记表内容，就地修改。
 * @param {object} plan planWorkspaceMove 的结果。
 * @param {string} time 更新时间。
 */
export function moveInRegistry(data, plan, time) {
  const table = data.tables.workspaces
  const from = plan.source.workspaceId, to = plan.result.workspaceId
  const folders = plan.result.folders ?? [plan.result.path]
  if (plan.target.kind !== 'workspace') {
    table[from] = { ...table[from], title: plan.result.title, updatedAt: time }
    setFolders(data, from, folders, time)
    return
  }
  table[to] = { ...table[to], sessionIds: plan.result.sessionIds, updatedAt: time }
  if (folders.length > registeredFolders(data, to).length) setFolders(data, to, folders, time)
  if (registryVersion(data) === 3) delete data.tables.environments[table[from].defaultEnvironmentId]
  delete table[from]
  data.global.workspaceIds = data.global.workspaceIds.filter(id => id !== from)
  if (data.global.defaultWorkspaceId === from) data.global.defaultWorkspaceId = to
}

/** 把一个字段还原成备份里的样子；备份里没有时删除。 */
export function copyField(record, original, key) {
  if (Object.hasOwn(original, key)) record[key] = original[key]
  else delete record[key]
}

/** 倒回时把目录还原：主文件夹回到原处，因去重而少掉的那一项放回原来的位置，之后另外增减的目录保留。 */
function restoreFolderList(value, before, plan, { undo, time }) {
  const id = plan.source.workspaceId
  const original = registeredFolders(before, id)
  const folders = [original[0], ...registeredFolders(value, id).slice(1).filter(path => path !== original[0])]
  if (original.includes(plan.result.path)) insertOriginal(folders, plan.result.path, original)
  setFolders(value, id, folders, time)
  if (undo || registryVersion(value) !== 3 || registryVersion(before) !== 3) return
  const environment = data => data.tables.environments[data.tables.workspaces[id].defaultEnvironmentId]
  copyField(environment(value), environment(before), 'updatedAt')
}

/**
 * 从登记表现在的内容倒回一次迁移，只改这次迁移改过的字段。
 * @param {object} value 登记表现在的内容，就地修改。
 * @param {object} before 迁移前的备份。
 * @param {object} plan 预览。
 * @param {{ retry?: boolean, time: string, undo?: boolean, returning?: Map<string, object> }} options
 *   retry：可能已经倒回过；undo：用户撤销（更新时间记现在），否则是失败回滚；returning：随登记一起放回原处的空白会话。
 * @returns {{ code: string, count?: number } | undefined} 不能倒回的原因。
 */
export function restoreRegistry(value, before, plan, { retry, time, undo, returning }) {
  const from = plan.source.workspaceId, to = plan.result.workspaceId
  const version = registryVersion(value)
  if (version === undefined) return { code: 'registry-changed' }
  const table = value.tables.workspaces, original = before.tables.workspaces[from]
  const row = table[to], path = mainFolder(value, to), originalPath = mainFolder(before, from)
  if (!row || (path !== plan.result.path && !(retry && from === to && path === originalPath))) return { code: 'path-changed' }
  // 第 3 版允许几个工作区使用同一个主文件夹，原文件夹另有工作区不妨碍倒回。
  if (version === 2 && Object.entries(table).some(([id, record]) => id !== from && record.path === originalPath)) return { code: 'original-occupied' }
  if (plan.target.kind !== 'workspace') {
    if (path === originalPath) return
    const extra = row.sessionIds.filter(id => !plan.result.sessionIds.includes(id) && !returning?.has(id))
    if (extra.length) return { code: 'new-sessions', count: extra.length }
    restoreFolderList(value, before, plan, { undo, time })
    if (row.title === plan.result.title) copyField(row, original, 'title')
    if (undo) row.updatedAt = time
    else copyField(row, original, 'updatedAt')
    return
  }
  if (Object.hasOwn(table, from)) {
    // 登记表整份原子改名；源行已经在原位时，这一步尚未发布或已还原。
    if (retry && mainFolder(value, from) === originalPath && value.global.workspaceIds.includes(from)) return
    return { code: 'original-occupied' }
  }
  // 合并后升级过 DSH：备份里的源工作区是旧格式，不能原样放回新格式的登记表。
  if (version !== registryVersion(before)) return { code: 'registry-upgraded' }
  table[from] = original
  if (version === 3) {
    const { environments } = value.tables
    environments[original.defaultEnvironmentId] = before.tables.environments[original.defaultEnvironmentId]
    const kept = registeredFolders(before, to)
    const added = new Set(plan.result.folders.filter(folder => !kept.includes(folder)))
    const folders = registeredFolders(value, to)
    if (folders.some(folder => added.has(folder))) {
      setFolders(value, to, folders.filter(folder => !added.has(folder)), time)
      if (!undo) copyField(environments[row.defaultEnvironmentId], before.tables.environments[row.defaultEnvironmentId], 'updatedAt')
    }
  }
  insertOriginal(value.global.workspaceIds, from, before.global.workspaceIds)
  const added = new Set(plan.result.sessionIds.filter(id => !before.tables.workspaces[to].sessionIds.includes(id)))
  row.sessionIds = row.sessionIds.filter(id => !added.has(id))
  if (before.global.defaultWorkspaceId === from && value.global.defaultWorkspaceId === to) value.global.defaultWorkspaceId = from
}
