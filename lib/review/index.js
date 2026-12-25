/** 代码评审共用行配置。轮次回退使用 DSH 改动记录，Git 评审按仓库挂载，两个存储独立清理。 */
import { join } from 'node:path'
import { workbenchDataDir } from '../data-dir.js'
import { createRevertStore } from './store.js'
import { createReviewService } from './service.js'
import { registerReviewRoutes } from './routes.js'
import { registerGitReview } from '../git-review/index.js'
import { reviewRowConfig } from '../git-review/config.js'

export const name = '@miint-sunny/dsh-workbench/review'

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * 回退记录目录：配置给了 dataDir 用它；否则在插件数据目录（`$DSH_HOME/dsh-workbench`，见 lib/data-dir.js）下的 review/。临时 DSH 演练时 DSH_HOME 指着临时目录，记录不会写进真的 ~/.dsh。
 * @param {{ dataDir?: string }} config 行配置。
 * @param {{ DSH_HOME?: string }} [env] 环境变量，缺省用进程的；测试注入。
 * @returns {string} 记录目录的绝对路径。
 */
export function reviewDataDir(config = {}, env = process.env) {
  if (config.dataDir !== undefined) return config.dataDir
  return join(workbenchDataDir(env), 'review')
}

/**
 * 装上改动审阅的宿主端。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文。
 * @param {{ dataDir?: string, keepDays?: number }} [config] 行配置；dataDir 覆盖记录目录，keepDays 覆盖保留天数（默认 30）。
 */
export function applyReview(ctx, config) {
  registerTurnReview(ctx, reviewRowConfig(ctx, config))
}

function registerTurnReview(ctx, config) {
  ctx.inject(['workspaceChanges', 'agents'], (scope) => {
    const store = createRevertStore(reviewDataDir(config))
    const service = createReviewService({
      changes: scope.workspaceChanges,
      isRunning: (sessionId) => scope.agents.get(sessionId)?.status === 'running',
      store,
    })
    scope.on('session/event', (session, event) => { void service.onSessionEvent(session, event) })
    registerReviewRoutes(scope, service)
    // 行启动时清一次，之后每天一次；记录按存下的时间算年头，DSH 重启不清记录。
    const prune = () => {
      void store.prune(Date.now() - config.keepDays * DAY_MS)
    }
    prune()
    const timer = setInterval(prune, DAY_MS)
    scope.effect(() => () => {
      clearInterval(timer)
    }, 'dsh-workbench: review prune timer')
  })
}

/**
 * 注册 review 行。先完成校验，避免配置错误时只挂上一部分路由。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文。
 * @param {{ dataDir?: string, keepDays?: number }} [config] 行配置。
 */
export function apply(ctx, config) {
  const parsed = reviewRowConfig(ctx, config)
  registerGitReview(ctx, parsed)
  registerTurnReview(ctx, parsed)
}
