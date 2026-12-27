/**
 * dsh-workbench/organize 行的宿主端：提供标签、标为未读
 * 标签数据的读写路由（存取和校验在同目录 organize-state.js，纯函数，测试直接跑它）。
 */
import { applyOrganizeRoutes, createOrganizeFile } from './organize-state.js'
import { applySessionStatusRoute, createSessionStatusTracker } from './session-status-state.js'
import { applySessionUnreadRoute, createSessionUnreadService } from './session-unread-state.js'
import { workbenchDataDir } from './data-dir.js'

export const name = '@miint-sunny/dsh-workbench/organize'

/**
 * 注册 organize 行。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文。
 */
export function apply(ctx) {
  ctx.inject(['connection', 'sessionStatus', 'sessionPersistence', 'workspaceRegistry', 'sessionQuery', 'sessions'], (scope) => {
    const dir = workbenchDataDir(process.env)
    const organize = createOrganizeFile(dir)
    scope.effect(() => applyOrganizeRoutes(scope, { dir, file: organize }), '@miint-sunny/dsh-workbench/organize: state routes')
    const tracker = createSessionStatusTracker({
      dir,
      resume: async id => {
        const { events } = await scope.sessionQuery.readSession(id)
        return { events, live: scope.sessions.get(id) !== undefined }
      },
    })
    void tracker.reconcile(async id => scope.sessions.get(id) !== undefined || (await scope.sessionPersistence.stat(id)) !== undefined)
    scope.effect(() => applySessionStatusRoute(scope, tracker), '@miint-sunny/dsh-workbench/organize: session status route')
    const unread = createSessionUnreadService({
      dir,
      organize,
      official: scope.sessionStatus,
      exists: async id => (await scope.sessionPersistence.stat(id)) !== undefined,
      archived: () => new Set(scope.workspaceRegistry.archivedSessionIds ?? []),
    })
    scope.effect(() => applySessionUnreadRoute(scope, unread), '@miint-sunny/dsh-workbench/organize: unread toggle route')
    scope.effect(() => {
      const task = unread.start()
      return async () => { await unread.stop(); await task }
    }, '@miint-sunny/dsh-workbench/organize: official unread persistence')
    const isSubagent = session => session?.header?.origin === 'subagent' || session?.origin === 'subagent'
    scope.on('session/event', (session, event) => { if (!isSubagent(session)) tracker.onEvent(session.id, event) })
    scope.on('session/disposed', session => {
      if (isSubagent(session)) return
      tracker.onDisposed(session.id)
      void unread.onDisposed(session.id)
      void scope.sessionPersistence.stat(session.id).then(found => {
        if (found === undefined) tracker.onDeleted(session.id)
      }).catch(() => {})
    })
    // 0.4 可以永久删除会话：没有打开的会话不会另发 session/disposed。
    scope.on('workspace/session-deleted', ({ sessionIds }) => {
      for (const id of sessionIds) {
        tracker.onDeleted(id)
        void unread.onDisposed(id)
      }
    })
    scope.effect(() => () => tracker.dispose(), '@miint-sunny/dsh-workbench/organize: session status cleanup')
  })
}
