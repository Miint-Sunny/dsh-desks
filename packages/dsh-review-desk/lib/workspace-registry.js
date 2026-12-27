/**
 * 读 DSH 的工作区登记。两种格式共用一套读法：
 * - DSH 0.3（登记表第 2 版）：一个工作区就是一个目录，实体和记录上是 `path`；会话按会话头的目录归到工作区。
 * - DSH 0.4（登记表第 3 版）：工作区拥有一个环境，环境按顺序列出本机目录，第一个是主文件夹。会话只按 id 归工作区，
 *   会话头的目录可以不在这些目录里，几个工作区也可以用同一个主文件夹。
 * 读不出目录时一律抛错，由调用处决定拒绝还是按查不清处理。不能当成没有工作区：工作区保护会因此放行删除。
 * 本模块不 import 任何 @deepseek-ai 包。
 */

/** 沿父会话往上找的上限，防止登记里的父子关系成环。 */
const MAX_PARENTS = 64

const isFolder = value => typeof value === 'string' && value.trim() !== ''

/** 环境里的目录，主文件夹在最前。第一项不是目录时认不出主文件夹，按读不出处理。 */
function environmentFolders(environment, workspaceId) {
  const resources = environment?.resources
  if (!Array.isArray(resources) || resources[0]?.kind !== 'dir' || !resources.every(item => item?.kind !== 'dir' || isFolder(item.path))) {
    throw new Error(`Workspace ${workspaceId} has no readable main folder`)
  }
  return resources.filter(item => item.kind === 'dir').map(item => item.path)
}

/**
 * 一个工作区的全部目录。
 * @param {{ environments?: { get: (id: string) => object | undefined } }} registry 宿主的 workspaceRegistry 服务。
 * @param {{ id: string, path?: string, defaultEnvironmentId?: string }} workspace 登记里的工作区。
 * @returns {string[]} 目录，主文件夹在最前。
 * @throws {Error} 读不出主文件夹时。
 */
export function workspaceFolders(registry, workspace) {
  if (isFolder(workspace?.path)) return [workspace.path]
  return environmentFolders(registry.environments?.get?.(workspace?.defaultEnvironmentId), workspace?.id)
}

/**
 * 登记的全部工作区，按登记顺序。
 * @param {{ list: () => object[], environments?: object }} registry 宿主的 workspaceRegistry 服务。
 * @returns {{ id: string, title: string, path: string, folders: string[], sessionIds: readonly string[], byAccount: boolean }[]}
 *   path 是主文件夹；byAccount 表示会话按 id 归工作区（DSH 0.4 起）。
 * @throws {Error} 有工作区读不出主文件夹时。
 */
export function listWorkspaces(registry) {
  return registry.list().map((workspace) => {
    const folders = workspaceFolders(registry, workspace)
    return {
      id: workspace.id, title: workspace.title, path: folders[0], folders,
      sessionIds: workspace.sessionIds ?? [], byAccount: !isFolder(workspace.path),
    }
  })
}

/**
 * 一个会话属于哪个工作区。0.3 比较会话的目录，子智能体和父会话的目录相同，归到同一个；0.4 查登记，
 * 没有登记的子智能体沿父会话往上找，和官方给子智能体的其余目录一致。
 * @param {ReturnType<typeof listWorkspaces>} workspaces 登记的工作区。
 * @param {{ id?: string, cwd?: string, origin?: string, parentSession?: string } | undefined} header 会话头。
 * @param {{ cwd?: string, headerOf?: (id: string) => object | undefined }} [options]
 *   cwd 是会话目录的真实路径，缺省用会话头里的；headerOf 读父会话的会话头。
 * @returns {ReturnType<typeof listWorkspaces>[number] | undefined} 不属于任何工作区时 undefined。
 */
export function workspaceOfSession(workspaces, header, { cwd = header?.cwd, headerOf = () => undefined } = {}) {
  if (!workspaces.some(workspace => workspace.byAccount)) return workspaces.find(workspace => workspace.path === cwd)
  let current = header
  for (let depth = 0; current !== undefined && depth < MAX_PARENTS; depth++) {
    const { id, origin, parentSession } = current
    const own = workspaces.find(workspace => workspace.sessionIds.includes(id))
    if (own !== undefined || origin !== 'subagent' || parentSession === undefined) return own
    current = headerOf(parentSession)
  }
  return undefined
}

/**
 * 一个会话除自己的目录以外还能用的工作区目录，和官方 session-environment 的取法相同：环境里除会话头那个目录以外的全部目录。
 * @param {{ folders: string[] }} workspace 会话所属的工作区。
 * @param {string | undefined} cwd 会话头里的目录。
 * @returns {string[]} 目录，按登记顺序。
 */
export const otherFolders = (workspace, cwd) => workspace.folders.filter(folder => folder !== cwd)

/**
 * 登记表文件的格式版本。
 * @param {object | undefined} data `storages/workspace.json` 的内容。
 * @returns {2 | 3 | undefined} 认不出时 undefined。
 */
export function registryVersion(data) {
  const table = data?.tables
  if (data?.unit?.name !== 'workspace' || !isRecord(table?.workspaces) || !isRecord(data.global) || !Array.isArray(data.global.workspaceIds)) return undefined
  if (data.unit.version === 2) return 2
  return data.unit.version === 3 && isRecord(table.environments) ? 3 : undefined
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * 登记表文件里一条工作区记录的全部目录。
 * @param {object} data `storages/workspace.json` 的内容。
 * @param {string} id 工作区 id。
 * @returns {string[]} 目录，主文件夹在最前。
 * @throws {Error} 没有这条记录，或读不出主文件夹时。
 */
export function storedFolders(data, id) {
  const record = data.tables.workspaces[id]
  if (isFolder(record?.path)) return [record.path]
  return environmentFolders(data.tables.environments?.[record?.defaultEnvironmentId], id)
}
