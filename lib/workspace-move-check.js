/**
 * 会话迁移的 App 核对：在 App 的 Electron 里运行 workspace-move-appcheck.mjs，
 * 比较搬前搬后两次报告。命令行和小进程共用。
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const APPCHECK = fileURLToPath(new URL('./workspace-move-appcheck.mjs', import.meta.url))

/**
 * 用 App 的模块读取工作区和会话，核对写锁。旧日志不以写方式打开，以免自动升级。
 * @param {{ home: string, appBinary?: string | null }} options DSH_HOME 和 App 的可执行文件。
 * @returns {Promise<object | undefined>} 核对报告。没有 App 时返回 undefined，执行或读取报告失败时返回失败原因。
 */
export async function runAppCheck({ home, appBinary }) {
  if (!appBinary || !existsSync(appBinary)) return undefined
  try {
    const { stdout } = await execFileAsync(appBinary, [APPCHECK], {
      encoding: 'utf8',
      timeout: 300_000,
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DWB_MOVE_HOME: home },
    })
    const report = JSON.parse(stdout)
    if (report?.ok === false) return report
    const sessions = Object.entries(report?.sessions ?? {})
    if (report?.ok !== true || report.listed !== sessions.length || !report.sessions || !report.writeOpen
      || !sessions.every(([id, data]) => typeof data?.digest === 'string' && Number.isInteger(data.events)
        && (data.cwd === undefined || typeof data.effectiveCwd === 'string')
        && Number.isInteger(data.inherited) && report.writeOpen[id] === 'ok')
      || !Array.isArray(report.workspaces) || !report.workspaces.every(group => typeof group?.id === 'string' && typeof group.path === 'string' && Array.isArray(group.sessionIds))
      || !Array.isArray(report.archived) || !Array.isArray(report.pinned)) return { ok: false, error: 'DSH 桌面端返回的核对报告不完整。' }
    return report
  } catch (error) {
    return { ok: false, error: error.message }
  }
}

/**
 * 比较 App 读到的事件、工作区登记和会话位置。
 * @param {object} before 搬前的报告。
 * @param {object | undefined} after 搬后的报告。
 * @param {string[]} ids 日志改过的会话。
 * @param {object} [plan] 预览中的工作区和会话顺序。
 * @returns {string | undefined} 核对失败的原因。
 */
export function compareAppChecks(before, after, ids, plan) {
  if (!after?.ok) return `DSH 桌面端无法读取迁移后的数据：${after?.error ?? JSON.stringify(after?.writeOpen) ?? '没有核对报告'}`
  const roots = new Map(plan?.sessions?.map(item => [item.id, Object.values(item.movedRoots ?? {})]))
  // 合并工作区时，跟随源工作区目录记录的会话改为跟随目标工作区的；其中用其他文件夹的留在原处，目录不变。
  const environment = plan?.internal?.environment
  const stays = new Set(plan?.sessions?.filter(item => item.stays).map(item => item.id))
  for (const id of ids) {
    const a = before.sessions[id]
    const b = after.sessions[id]
    if (a === undefined || b === undefined || a.events !== b.events || a.inherited !== b.inherited) return `按 DSH 桌面端的读取结果，会话 ${id} 迁移前后不一致`
    const follows = plan && !stays.has(id) && (a.effectiveCwd === a.cwd || a.effectiveCwd === plan.source?.path || roots.get(id)?.includes(a.effectiveCwd))
    if (plan && (typeof a.effectiveCwd !== 'string' || b.effectiveCwd !== (follows ? plan.result.path : a.effectiveCwd))) {
      return `DSH 桌面端读取的会话 ${id} 与预览不符。`
    }
    const refollows = environment !== undefined && a.environment === environment.from
    if (b.environment !== (refollows ? environment.to : a.environment)) return `DSH 桌面端读取的会话 ${id} 与预览不符。`
    if (a.digest !== b.digest && !((follows || refollows) && typeof a.otherDigest === 'string' && a.otherDigest === b.otherDigest)) {
      return `按 DSH 桌面端的读取结果，会话 ${id} 迁移前后不一致`
    }
  }
  if (!plan) return undefined
  const moved = new Set(ids)
  if (before.listed !== after.listed || !isDeepStrictEqual(Object.keys(before.sessions).sort(), Object.keys(after.sessions).sort())) return 'DSH 桌面端列出的会话发生了变化。'
  for (const [id, session] of Object.entries(before.sessions)) {
    if (moved.has(id) ? after.sessions[id].cwd !== (stays.has(id) ? session.cwd : plan.result.path) : !isDeepStrictEqual(after.sessions[id], session)) return `DSH 桌面端读取的会话 ${id} 与预览不符。`
  }
  if (!isDeepStrictEqual([...before.archived].sort(), [...after.archived].sort())
    || !isDeepStrictEqual([...before.pinned].sort(), [...after.pinned].sort())) return 'DSH 桌面端读取的置顶或归档会话发生了变化。'

  const { workspaceId, title, path, folders, sessionIds } = plan.result
  // 0.4 按登记列出会话：源工作区里留在原处的会话，合并后在目标工作区里照样列出。
  const visible = new Set([...ids, ...before.workspaces.filter(item => [workspaceId, plan.source.workspaceId].includes(item.id)).flatMap(item => item.sessionIds)])
  const expected = before.workspaces.flatMap(group => {
    if (group.id === workspaceId) return [{ id: workspaceId, title, path, ...folders === undefined ? {} : { folders }, sessionIds: sessionIds.filter(id => visible.has(id)) }]
    return group.id === plan.source.workspaceId ? [] : [group]
  })
  if (!isDeepStrictEqual(after.workspaces, expected)) return 'DSH 桌面端读取的工作区、文件夹或会话顺序与预览不符。'
  return undefined
}
