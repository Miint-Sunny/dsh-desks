/**
 * 用 DSH 的会话存储和工作区登记表核对 DWB_MOVE_HOME 下的分组、归档、置顶、事件和工作目录。
 * writeOpen 记录每个会话的写锁检查结果，当前格式还会以写方式打开再关闭。
 * 仅在 App 退出后核对。获取写锁可能留下空的 session.lock 文件。
 * 输出一行 JSON：{ ok, error?, workspaces, archived, pinned, listed, sessions, writeOpen }。
 */
import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'

const modules = process.env.DWB_APP_MODULES ?? join(dirname(process.execPath), '../Resources/app.asar/dsh/node_modules/@deepseek-ai')
const load = async (name) => {
  const module = await import(pathToFileURL(join(modules, name, 'lib/index.js')))
  return typeof module.apply === 'function' ? module : module.default
}
const message = error => (error instanceof Error ? error.message : String(error))
const digest = events => createHash('sha256').update(JSON.stringify(events)).digest('hex')

// 用第一份日志确定编码。官方后端列举会话时会核对整个根目录，拒绝混用两种编码。
async function sessionCompression(root) {
  let projects
  try {
    projects = await readdir(root, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return 'zstd'
    throw error
  }
  const { parseLogFileName } = await import('./workspace-move-log.js')
  for (const project of projects) {
    if (!project.isDirectory()) continue
    const dir = join(root, project.name)
    for (const session of await readdir(dir, { withFileTypes: true })) {
      if (!session.isDirectory()) continue
      for (const name of await readdir(join(dir, session.name))) {
        const log = parseLogFileName(name)
        if (log) return log.compression
      }
    }
  }
  return 'zstd'
}

async function check(home) {
  const { Context } = await import(pathToFileURL(join(modules, 'cordis/lib/index.js')))
  const ctx = new Context()
  try {
    await ctx.plugin(await load('dsh-storage'), {})
    await ctx.plugin(await load('dsh-storage-json'), { root: join(home, 'storages') })
    await ctx.plugin(await load('dsh-storage-domain'), { backend: 'json' })
    const root = join(home, 'sessions')
    await ctx.plugin(await load('dsh-session-persistence-jsonl'), { root, compression: await sessionCompression(root) })
    let listed
    try {
      listed = await ctx.sessionPersistence.list()
    } catch (error) {
      return { ok: false, error: message(error) }
    }
    await ctx.plugin(await load('dsh-workspace'), {})
    const registry = ctx.get('workspaceRegistry')
    if (registry === undefined) return { ok: false, error: 'workspace registry did not start' }
    const sessions = {}
    const writeOpen = {}
    for (const { header, formatStatus } of listed) {
      const reader = await ctx.sessionPersistence.open(header.id, 'read')
      try {
        const { events } = await reader.read()
        // 跟 rc.4 的 workingDirectory 一样，从会话头开始，以最后一次本地目录选择为准。
        // 另算一份只排除该 cwd 的摘要，确保迁移没有改动其他事件、继承边界或远端 host.cwd。
        const index = events.findLastIndex(event => event.type === 'workspace-root/change')
        const change = events[index]
        sessions[header.id] = {
          cwd: reader.header.cwd,
          effectiveCwd: change ? change.data.cwd : reader.header.cwd,
          events: events.length,
          inherited: Number(reader.inheritedEventCount),
          digest: digest(events),
          ...change ? { otherDigest: digest(events.with(index, { ...change, data: { ...change.data, cwd: null } })) } : {},
        }
      } finally {
        await reader.close()
      }
      try {
        if (formatStatus === 'migration-required') {
          // 写方式打开会发布新版日志，改变已确认的迁移范围。
          const lease = await ctx.sessionPersistence.acquireWriteLease(header)
          await lease.release()
        } else {
          const writer = await ctx.sessionPersistence.open(header.id, 'write')
          await writer.close()
        }
        writeOpen[header.id] = 'ok'
      } catch (error) {
        writeOpen[header.id] = message(error)
      }
    }
    return {
      ok: Object.values(writeOpen).every(result => result === 'ok'),
      workspaces: registry.list().map(item => ({ id: item.id, title: item.title, path: item.path, sessionIds: [...item.sessionIds] })),
      archived: [...registry.archivedSessionIds],
      pinned: [...registry.pinnedSessionIds],
      listed: listed.length,
      sessions,
      writeOpen,
    }
  } catch (error) {
    return { ok: false, error: message(error) }
  } finally {
    await ctx.fiber?.dispose?.()
  }
}

const home = process.env.DWB_MOVE_HOME
const report = home ? await check(home) : { ok: false, error: 'DWB_MOVE_HOME is not set' }
await new Promise((resolve, reject) => process.stdout.write(JSON.stringify(report), error => error ? reject(error) : resolve()))
process.exit(0)
