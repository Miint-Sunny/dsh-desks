/**
 * 审阅面板宿主总入口：
 * - 校验行配置（失败时阻止加载）；
 * - 注入 connection / agents / subprocess，挂上 `/api/dsh-workbench.git-review`；
 * - 可选注入 agentPresets 挂载内部只读「工作台提交信息（内部）」预设；
 * - 启动时和每天修剪独立目录 `$DSH_HOME/dsh-workbench/git-review/` 下超期备份。
 */
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute } from 'node:path'
import { workbenchDataDir } from '../data-dir.js'
import { externalRefusal, folderList, usableFolder } from '../workspace-folders-model.js'
import { createFoldersStore } from '../workspace-folders-store.js'
import { listWorkspaces, otherFolders, workspaceOfSession } from '../workspace-registry.js'
import { gitReviewDataDir, reviewRowConfig } from './config.js'
import { createGitReviewGit } from './git.js'
import { createGitReviewStore } from './store.js'
import { createGitReviewService } from './service.js'
import { mountCommitMessagePreset } from './commit-message.js'
import { createGitReviewEndpoint } from './routes.js'

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * 会话能看到的目录：正在工作的目录在最前，然后是所属工作区的其他目录（DSH 0.4 的「编辑工作区」里列的）、
 * 登记成工作区的子文件夹和外部文件夹。
 */
async function resolveSessionFolders(ctx, scope, foldersStore, refuseExternal, sessionId) {
  const sessionOf = id => scope.agents.get(id)?.session ?? ctx.get?.('sessions')?.get(id)
  const headerOf = id => { const session = sessionOf(id); return session && { id, ...session.header } }
  const liveSession = sessionOf(sessionId)
  let header = headerOf(sessionId)
  let cwd = liveSession
    ? (ctx.get?.('workingDirectory')?.get(liveSession) ?? header.cwd)
    : undefined
  if (typeof cwd !== 'string' || cwd === '') {
    try {
      header = { id: sessionId, ...(await ctx.get?.('sessionPersistence')?.stat(sessionId))?.header }
      cwd = header.cwd
    } catch {
      cwd = undefined
    }
  }
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) return undefined

  const folders = [cwd]
  const registry = ctx.get?.('workspaceRegistry')
  if (typeof registry?.list !== 'function') return folders
  let canonical = null
  try {
    canonical = realpathSync.native(cwd)
  } catch {
    folders.length = 0 // 会话的文件夹已经不在。0.3 按文件夹认工作区，无从查起；0.4 按登记认，工作区的其他目录仍可以评审
  }
  const workspaces = listWorkspaces(registry)
  const own = workspaceOfSession(workspaces, header, { cwd: canonical, headerOf })
  if (own === undefined) return folders
  const list = folderList({
    workspace: own, workspaces, settings: foldersStore.read(), exists: usableFolder, refuse: refuseExternal,
  })
  // 会话在工作树或原来的主文件夹里工作时，嵌在现在的主文件夹里的子文件夹和它无关。
  const nested = own.path === canonical ? list.subfolders : []
  for (const row of [...otherFolders(own, header.cwd).map(path => ({ path, missing: !usableFolder(path) })), ...nested, ...list.externals]) {
    if (!row.missing && !row.refused && row.path !== canonical && !folders.includes(row.path)) folders.push(row.path)
  }
  return folders
}

/**
 * 在 review 行上挂载 Git 审阅面板宿主端。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文。
 * @param {object} [rawConfig] 行配置。
 */
export function applyGitReview(ctx, rawConfig = {}) {
  registerGitReview(ctx, reviewRowConfig(ctx, rawConfig))
}

/** 由评审行传入已经校验的配置。 */
export function registerGitReview(ctx, config) {
  ctx.inject(['connection', 'agents'], (web) => {
    const endpoint = createGitReviewEndpoint(web)
    web.effect(() => web.connection.fetch.register(endpoint.route), 'dsh-workbench: git-review route')
    web.inject(['subprocess'], scope => mountGitReview(scope, ctx, config, endpoint))
  })
}

function mountGitReview(scope, ctx, config, endpoint) {
  if (typeof scope.subprocess?.spawn !== 'function' || typeof scope.subprocess?.resolveExecutable !== 'function') return

  const dataDir = gitReviewDataDir(config)
  const workspaceData = workbenchDataDir()
  const foldersStore = createFoldersStore(workspaceData)
  const protectedDirs = { homes: [homedir()], dshHomes: [dirname(workspaceData)] }
  const refuseExternal = path => externalRefusal(path, protectedDirs)
  const git = createGitReviewGit({
    subprocess: scope.subprocess,
    dataDir,
    timeoutMs: config.gitTimeoutMs,
    maxDiffBytes: config.maxDiffBytes,
  })
  const store = createGitReviewStore(dataDir)
  let commitManager = null

  if (typeof scope.inject === 'function') {
    scope.inject(['agentPresets', 'agents'], async (presetScope) => {
      if (!presetScope.agentPresets || !presetScope.agents) return
      const mounted = await mountCommitMessagePreset(presetScope, config)
      commitManager = mounted.manager
      presetScope.effect(() => async () => {
        if (commitManager === mounted.manager) commitManager = null
        await mounted.dispose()
      }, 'dsh-workbench: git-review commit-message preset')
    })
  }

  const service = createGitReviewService({
    config,
    git,
    store,
    isRunning: (sessionId) => scope.agents.get(sessionId)?.status === 'running',
    foldersOf: (sessionId) => resolveSessionFolders(ctx, scope, foldersStore, refuseExternal, sessionId),
    resolveModel: (sessionId) => scope.agents.get(sessionId)?.model?.current?.(),
    bindParentLifetime: (sessionId, onDispose) => {
      const agent = scope.agents.get(sessionId)
      if (!agent) throw Object.assign(new Error('parent session closed'), { code: 'parent-unavailable' })
      return agent.ctx.effect(() => onDispose, 'dsh-workbench: git-review commit-message parent lifetime')
    },
    get commitMessageManager() {
      return commitManager
    },
  })

  scope.effect(() => endpoint.mount(service), 'dsh-workbench: git-review operations')

  scope.effect(() => {
    let pruning
    const prune = () => {
      pruning ??= store.prune(Date.now() - config.keepDays * DAY_MS)
        .catch(error => scope.logger?.warn?.(`清理过期的 Git 回退备份失败：${error.message}`))
        .finally(() => { pruning = undefined })
    }
    prune()
    const timer = setInterval(prune, DAY_MS)
    timer.unref?.()
    return async () => {
      clearInterval(timer)
      await pruning
    }
  }, 'dsh-workbench: git-review prune timer')
}

export { DEFAULT_GIT_REVIEW_CONFIG, gitReviewDataDir, gitReviewTrashDir, parseGitReviewConfig } from './config.js'
export { GIT_REVIEW_ROUTE, GIT_REVIEW_TOKEN_HEADER, registerGitReviewRoute } from './routes.js'
export { createGitReviewService } from './service.js'
