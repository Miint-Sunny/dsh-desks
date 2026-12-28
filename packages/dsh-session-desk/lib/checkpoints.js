/**
 * dsh-workbench/checkpoints 行的宿主端：回到某条消息之前。
 * 每个顶层轮次开始和首次切入一个目录时给合格会话存一份检查点：git 仓库里存整个工作树的快照
 * （lib/checkpoints-git.js）；不在 git 里的目录记 files 种类，文件工具改文件前整份捕获
 * （lib/checkpoints-files.js）。记录走 lib/checkpoints-store.js。第一个工具执行前等检查点
 * 存完（最多 waitSeconds 秒，超时放行）；路由提供 list / preview / restore / undo / config；
 * 预览和写回按快照的工作目录逐一核对。启动时和每天清一次
 * 过期的、归档满天数的、会话已不在的检查点。挂接的钩子照官方 dsh-workspace-changes，
 * 不写新的会话事件类型。
 */
import { createHash, randomUUID } from 'node:crypto'
import { dirname, isAbsolute, join } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { lstatSync, realpathSync, statSync } from 'node:fs'
import { SESSION_ID_PATTERN, plainJsonResponse as json, workbenchDataDir } from './data-dir.js'
import { createCheckpointsStore, movingSessions, recordPublished, storedSessionDirs } from './checkpoints-store.js'
import {
  DAY_MS, checkpointsConfigResult, eligibility, fullBy, legacyDirectories, parseCheckpointsConfig, readCheckpointsConfig, sessionExpired,
  writeCheckpointsConfig,
} from './checkpoints-state.js'
import {
  canonicalPath, createGitRunner, diffNumstat, diffRaw, dirNotRemovable, hasFilterAttributes,
  ignoredPaths, indexFlags, isInside, isGitlink, locateWorkspace, planGit,
  resolveGitExecutable, snapshotIgnoreRules, snapshotTree, treeComplete, withTemporaryObjects,
} from './checkpoints-git.js'
import {
  captureFile, clearStaged, describe, directoryClears, diskFile, fileSwaps, gitFiles, gitTarget, identity, matches,
  planFilesRestore, previewFiles, published, publishFile, relativeInside, restoreTargets, safeRelative, saveBytes, writeReason,
} from './checkpoints-files.js'

export const name = '@miint-sunny/dsh-workbench/checkpoints'

/** 一 MiB 的字节数。 */
const MIB = 1024 * 1024

/** 文件工具改文件前触发的三个钩子。 */
export const FS_INTENTS = ['fs/write-intent', 'fs/edit-intent', 'fs/delete-intent']

/** 写进日志的异常原文。失败回答里只给错误码和参数，不带原文。 */
const errorText = error => String(error?.stack ?? error)

/**
 * 异常换成失败回答里的错误码和参数，网页端按界面语言从词典取原因。自己判定的失败带着 errorCode
 * （codedError）；系统错误按 code 归类；其余答 unknown。
 * @param {unknown} error 抛出的值。
 * @returns {{errorCode: string, errorParams?: Record<string, string>}} 错误码和参数。
 */
export function failureCause(error) {
  if (typeof error?.errorCode === 'string') {
    return { errorCode: error.errorCode, ...(error.errorParams === undefined ? {} : { errorParams: error.errorParams }) }
  }
  const code = error?.code
  if (typeof code !== 'string' || !/^E[A-Z0-9]+$/.test(code)) return { errorCode: 'unknown' }
  const reason = writeReason(error)
  if (reason === 'disk-full') return { errorCode: reason }
  if (reason === 'write-failed') return { errorCode: 'system-error', errorParams: { code } }
  return { errorCode: reason, errorParams: { target: typeof error.path === 'string' ? error.path : code } }
}

/**
 * 一个会话记录里最新一条检查点的序号（turn/start 事件的序号，同一个会话里只增不减）。
 * @param {{ seq: number }[]} entries 检查点记录。
 * @returns {number} 最大的序号；没有记录时 -1。
 */
const latestSeqOf = entries => entries.reduce((latest, entry) => Math.max(latest, entry.seq), -1)

/**
 * 撤销点写下之后这个会话有没有新的检查点：按记录的先后（序号）比，
 * 不看系统时间；旧撤销点没有 latestSeq 时按时间比。
 * @param {{ time: number, latestSeq?: number, damage?: number }} point 撤销点。
 * @param {{ seq: number, time: number }[]} entries 这个会话的检查点记录。
 * @param {number} [damage] 最后一条坏记录的位置，不能沿用日志中断前的撤销点。
 * @returns {boolean} 有新的检查点时 true。
 */
const newerCheckpoint = (point, entries, damage) => point.damage !== damage || (point.latestSeq === undefined
  ? !entries.some(entry => entry.turn === point.turn) || entries.some(entry => entry.time > point.time)
  : latestSeqOf(entries) !== point.latestSeq)

/**
 * 会话 ID 和轮次号的基本校验，出错给 bad-request 的 message。
 * @param {string} sessionId 会话 ID。
 * @param {number} [turn] 轮次号。
 * @returns {string | undefined} 不合法时的原因；合法时 undefined。
 */
const badCoordinate = (sessionId, turn) => {
  if (typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId)) return '会话 ID 无效。'
  if (turn !== undefined && (!Number.isSafeInteger(turn) || turn < 1)) return '轮次号无效。'
  return undefined
}

/** 会话工作目录和它在仓库根之内的祖先（恢复删空目录时绝不清它们）。 */
async function keepDirsOf(root, cwd) {
  const keep = new Set()
  let dir = await canonicalPath(cwd)
  while (isInside(root, dir) && dir !== root) {
    keep.add(dir)
    dir = dirname(dir)
  }
  return keep
}

/** git 种类的会话工作目录已不在任何 git 仓库里时返回 409 not-in-repo。 */
const notInRepo = cwd => json({ ok: false, reason: 'not-in-repo', cwd, message: `工作目录 ${cwd} 已不在 Git 仓库中。` }, 409)

const previewVersion = (...fields) => createHash('sha256').update(JSON.stringify(fields)).digest('hex')
// 跨会话和服务实例共用，同根或互相包含的目录不能同时写回。
const writingRoots = new Set()
const busy = () => json({ ok: false, reason: 'busy', message: '此目录正在恢复或撤销，请稍后重试。' }, 409)
const unverifiedRoot = () => json({ ok: false, reason: 'root-unverified', message: '无法确认检查点的原目录，未更改文件。' }, 409)
const unverifiedCurrent = () => json({ ok: false, reason: 'current-unverified', message: '无法确认会话当前的工作目录。' }, 409)
const previewChanged = () => json({ ok: false, reason: 'preview-changed', message: '文件已变化，请重新预览。' }, 409)

const absolute = value => typeof value === 'string' && isAbsolute(value) && !value.includes('\0')

// 仅首次见到目录时同步绑定实体。排队之后再取会认错被改向的链接。
function directoryAt(path) {
  if (!absolute(path)) return
  try {
    const cwd = realpathSync.native(path)
    const info = statSync(cwd, { bigint: true })
    if (info.isDirectory()) return { cwd, directoryId: identity(info) }
  } catch {}
}

function repositoryAt(workspace) {
  const root = directoryAt(workspace.root), git = directoryAt(workspace.gitDir)
  if (root?.cwd !== workspace.root || !git) return
  try {
    const markerId = identity(lstatSync(join(root.cwd, '.git'), { bigint: true }))
    return { rootId: root.directoryId, gitDir: git.cwd, gitId: git.directoryId, markerId }
  } catch {}
}

// 旧格式只知道路径。新建时间晚于快照或文件系统不能证明创建时间时一律拒绝。
function existedAt(id, time) {
  const birth = Number(id?.split(':').at(-1)) / 1e6
  return birth > 0 && birth <= time
}

function directoryConflict(cwd, missing = false) {
  if (!absolute(cwd)) return unverifiedRoot()
  return json(missing
    ? { ok: false, reason: 'directory-missing', cwd, message: `原工作目录 ${cwd} 已不存在或已被替换。` }
    : { ok: false, reason: 'directory-mismatch', cwd, message: `请先切回工作目录 ${cwd}。` }, 409)
}

/** 返回给客户端的整份清单和版本都不包含正文。清单不能提供新的写入路径或目标。 */
const manifestOf = items => items.map(({ path, before, after }) => ({ path, before, after }))
const versionOf = ({ entry, directory }, manifest) =>
  previewVersion(directory, entry.seq, entry.root, entry.tree, manifest)

async function prepareGit({ entry, git, workspace: saved }, workspace, preview) {
  const now = await snapshotTree(git, workspace)
  const plan = await planGit(git, workspace, now, entry.tree, undefined, entry)
  // 目标正文只从保存时的对象库读取，当前树仅参与差异计算。
  const items = await gitFiles(git, saved, plan)
  if (!preview) return { items, skipped: plan.skipped }
  const counts = new Map((await diffNumstat(git, workspace, now, entry.tree)).map(row => [row.path, row]))
  const notes = []
  if (plan.gitignoreChanged) notes.push('gitignore-changed')
  const files = [...items, ...plan.skipped].map(({ path, after, reason }) => {
    const record = counts.get(path)
    return {
      path, added: record?.added ?? 0, deleted: record?.deleted ?? 0, binary: record?.binary ?? false,
      action: reason ? 'skip' : after.kind === 'absent' ? 'delete' : 'restore', reason,
    }
  })
  return { items, files, notes }
}

async function prepareFiles({ entry, capturesDir, targets, maxBytes }, preview) {
  const args = [entry.root, capturesDir, targets, maxBytes]
  const plan = await planFilesRestore(...args)
  const items = [], skipped = []
  for (const { path, target, current, wanted, action, reason } of plan) {
    if (action === 'skip') skipped.push({ path, reason })
    else items.push({ path, before: describe(current), after: target, wanted })
  }
  const files = preview ? await previewFiles(...args, plan) : undefined
  return { items, skipped, files, notes: ['nongit'] }
}

function selectConfirmed(opened, plan, version, manifest) {
  if (manifest === undefined) {
    // 旧客户端只有版本，清单变化时整次拒绝。内部调用可直接使用刚算出的计划。
    return version === undefined || version === versionOf(opened, manifestOf(plan.items)) ? plan : undefined
  }
  if (!Array.isArray(manifest) || version !== versionOf(opened, manifest)) return
  const current = new Map(plan.items.map(item => [item.path, item]))
  const skipped = new Set(plan.skipped.map(item => item.path))
  const selected = new Set(), conflicts = []
  for (const expected of manifest) {
    if (skipped.has(expected?.path)) continue
    const item = current.get(expected?.path)
    if (!item || !matches(expected.before, item.before) || !matches(expected.after, item.after)) {
      conflicts.push({ path: expected?.path, reason: 'changed-since-preview' })
    } else selected.add(item)
  }
  if (!opened.git) {
    for (const group of fileSwaps(plan.items)) {
      if (group.every(item => selected.has(item))) continue
      for (const item of group) {
        if (selected.delete(item)) conflicts.push({ path: item.path, reason: 'changed-since-preview' })
      }
    }
  }
  return { ...plan, items: plan.items.filter(item => selected.has(item)), conflicts }
}

/**
 * 建一个检查点服务：钩子（turn/start、tools/pre-execute、三个 fs/*-intent、session/disposed、
 * domain/changed）和路由都调它。不 import @deepseek-ai 包，靠注入的 subprocess / fs / agents /
 * sessionPersistence 工作，测试给假的。
 * @param {object} options 注入项。
 * @param {{ spawn: Function, resolveExecutable: Function }} options.subprocess 跑 git 的服务。
 * @param {{ processPath: (target: object) => string }} [options.fs] 把文件工具的目标换成进程路径（files 种类用）。
 * @param {{ get: (id: string) => { status?: string } | undefined }} options.agents 会话运行态。
 * @param {{ get: Function, host?: Function }} options.workingDirectory 宿主的实时工作目录。
 * @param {(session: object) => string | null | undefined} [options.presetForSession] 会话当前选用的预设。
 * @param {{ list: Function, stat?: Function, root?: string, rootPath?: string }} [options.sessionPersistence] 持久会话清单与单项查询。
 * @param {() => string[] | undefined} [options.archivedSessionIds] 当前工作区的归档会话。
 * @param {string} options.dataRoot 检查点根目录（`$DSH_HOME/dsh-workbench/checkpoints`）。
 * @param {string} [options.configDir] 配置目录；缺省是 dataRoot 的上一层（workbenchDataDir）。
 * @param {(session: object) => readonly string[]} [options.writableRoots] 会话除工作目录以外还能写的文件夹，预览时用来写明检查点不包含哪些。
 * @param {() => number} [options.clock] 时间戳，测试注入固定的。
 * @param {{ warn: Function, info: Function }} [options.logger] 日志。
 * @returns {object} 服务：list / preview / restore / undo、config 路由处理、钩子入口、清理和卸载。
 */
export function createCheckpointsService(options) {
  const { subprocess, fs, agents, sessionPersistence, workingDirectory, dataRoot, writableRoots = () => [], clock = Date.now } = options
  const logger = options.logger ?? console
  const configDir = options.configDir ?? join(dataRoot, '..')
  const store = createCheckpointsStore(dataRoot)
  const configOf = () => readCheckpointsConfig(configDir)

  // git 运行器只解析一次；解析不出可用的 git 时记住 null：新轮次记 files 种类，git 种类的
  // 检查点答 git-unavailable。
  let runnerPromise
  const runner = () => {
    runnerPromise ??= resolveGitExecutable(subprocess, undefined).then(async executable => {
      if (executable === null) {
        logger.warn?.('@miint-sunny/dsh-workbench/checkpoints: 未找到可用的 git，只能记录文件工具修改过的文件')
        return null
      }
      // 钩子空目录固定放在数据目录下（建好不删），不在系统临时目录里每次启动留一个。
      const hooksDir = join(dataRoot, '.no-hooks')
      await mkdir(hooksDir, { recursive: true })
      return createGitRunner(subprocess, executable, { hooksDir })
    })
    return runnerPromise
  }

  /** 每个会话一条串行队列（照官方 enqueue 写法）：存检查点、捕获文件、恢复都排在这里。 */
  const queues = new Map()
  let closing = false
  // Startup pruning and workspace notifications both rewrite the archive index.
  // Serialize them and keep their settlement observable during row teardown.
  let archiveWork = Promise.resolve()
  const queueArchive = task => {
    if (closing) return Promise.resolve()
    const operation = archiveWork.then(task)
    archiveWork = operation.catch(() => {})
    return operation
  }
  const chainTask = (sessionId, task) => {
    // 前一个任务不管成败，这一个都接着跑；链条本身不保留失败。
    const next = (queues.get(sessionId) ?? Promise.resolve()).then(task, task)
    const settledTask = next.catch(() => {})
    queues.set(sessionId, settledTask)
    void settledTask.then(() => { if (queues.get(sessionId) === settledTask) queues.delete(sessionId) })
    return next
  }
  const enqueue = (sessionId, task) =>
    chainTask(sessionId, task).catch(error => {
      logger.warn?.(`dsh-workbench/checkpoints: ${sessionId} 的检查点保存失败：${String(error?.stack ?? error)}`)
    })
  // 轮次开始时记下会话头和实际选用的预设，供列表和恢复判断未存档原因。
  const headers = new Map()
  // 每个活动轮次按实际目录保留第一份快照和各自的文件捕获，切回时沿用。
  const turns = new Map()
  // 警告只记一次的仓库根（数据目录在仓库里、有内容过滤器）。
  const warnedRoots = new Set()
  // 工具与它启动时的轮次和目录绑定，迟到的意图不能落到下一轮或另一个工作树。
  const mutations = new WeakMap()
  // 宿主把同一会话的 set / ensure 串行化。与恢复锁互斥，避免 Git 子进程写入期间切换。
  const changing = new Set()
  // 占用大小只在检查点存完后算，缓存到下一次存：会话 ID → { bytes, gen }。gen 是这个会话存储目录的
  // 变更序号：检查点存储以外的写入（恢复/撤销、捕获文件、写元信息）和存到一半
  // 失败都让序号前进（storeChanged），记着的字节数随之作废、下次现算。
  const sizes = new Map()
  const generations = new Map()
  const storeChanged = sessionId => {
    generations.set(sessionId, (generations.get(sessionId) ?? 0) + 1)
    sizes.delete(sessionId)
  }
  // 每个会话最近一次存上的 git 检查点的 tree id（和记录一起记下）：连续两轮 tree 相同时不会新增对象文件，可按 jsonl 追加字节增量记账。
  const lastTrees = new Map()
  // 首次保存 Git 树时才查历史。已有文件副本的目录在切换后仍需逐项记录工具改动。
  const fileRoots = new Map()
  const needsFileHistory = async (id, cwd) => {
    if (!fileRoots.has(id)) {
      let unreadable = false
      const entries = await store.readEntries(id, undefined, error => { unreadable = error.code !== 'ENOENT' })
      if (unreadable) return false
      fileRoots.set(id, new Set(entries.filter(item => item.kind === 'files').map(item => item.root)))
    }
    return fileRoots.get(id).has(cwd)
  }
  // 恢复/撤销进行中的会话 → 完成时解决的 promise（恢复锁）。
  const restoreLocks = new Map()

  const onDirectoryAccess = async ({ agent }, next) => {
    const id = agent.session.id
    changing.add(id)
    try {
      const lock = restoreLocks.get(id)
      if (lock) await lock
      return await next()
    } finally {
      changing.delete(id)
    }
  }

  // 只读已提交的目录。只有放行工具前才能请求宿主自动切回原项目。
  const localCwd = session => {
    try {
      if (!session || workingDirectory.host?.(session) != null) return
      const cwd = workingDirectory.get(session)
      if (absolute(cwd)) return cwd
    } catch {
      // 投影未就绪时不猜目录。
    }
  }

  /**
   * 给一个合格会话存这一轮的检查点：git 仓库里快照整个工作树；不在仓库里（或没有 git）
   * 记 files 种类，这一轮文件工具碰到的文件在改之前捕获。两种仓库整个不存：数据目录在
   * 仓库里面（快照和恢复都会缠上别的会话的存储）；仓库里有内容过滤器
   * （filter= 属性，包括 lfs——快照会跑仓库里的 clean/smudge 命令），后者改按
   * files 种类存（files 种类不跑 git）。
   * @param {string} sessionId 会话 ID。
   * @param {number} turn 轮次号。
   * @param {number} seq turn/start 事件的序号。
   * @param {object} state 这一轮此目录的记录状态。
   * @returns {Promise<void>}
   */
  const storeCheckpoint = async (sessionId, turn, seq, state) => {
    try {
      const { directory } = state
      const { cwd } = directory
      const config = configOf()
      const meta = await store.readMeta(sessionId)
      // 大小只在写入后重算。恢复、捕获文件或写元信息会使缓存失效。
      // 超过上限后只更新 meta 的 full 标记，让列表反映调低后的上限。
      const gen = generations.get(sessionId) ?? 0
      const cached = sizes.get(sessionId)
      const size = cached?.gen === gen ? cached.bytes : await store.sizeBytes(sessionId)
      if (fullBy(size, config.maxStoreMB)) {
        if (meta !== undefined && meta.full !== true) await store.writeMeta(sessionId, { ...meta, full: true })
        return
      }
      const git = await runner()
      const workspace = git === null ? null : await locateWorkspace(git, cwd, store.sessionDir(sessionId), dataRoot)
      let kind
      let root
      let sameTree = false, tree, binding, recordFiles, ignoreRules, treeKey
      if (workspace === null) {
        kind = 'files'
        root = cwd
      } else if (workspace.excludes.length > 0) {
        // 检查点数据目录在这个仓库里面：快照范围是整个仓库，恢复会回退别的项目的文件、
        // 删掉别的会话的存储。整个仓库不存检查点，警告每个仓库一次。
        if (!warnedRoots.has(workspace.root)) {
          warnedRoots.add(workspace.root)
          logger.warn?.(`dsh-workbench/checkpoints: 检查点目录在仓库内（${workspace.root}），不为此仓库保存检查点`)
        }
        return
      } else if (await hasFilterAttributes(git, workspace)) {
        // 有内容过滤器：git 种类的快照和恢复都会跑仓库里配置的过滤器命令，改按 files 种类存。
        if (!warnedRoots.has(workspace.root)) {
          warnedRoots.add(workspace.root)
          logger.info?.(`dsh-workbench/checkpoints: 仓库使用内容过滤器（${workspace.root}），改为按文件工具修改过的文件保存`)
        }
        kind = 'files'
        root = cwd
      } else {
        kind = 'git'
        root = workspace.root
        binding = repositoryAt(workspace)
        if (!binding) return
        recordFiles = await needsFileHistory(sessionId, cwd)
        if (!state.released) tree = await snapshotTree(git, workspace)
        if (!state.released) {
          try {
            ignoreRules = await snapshotIgnoreRules(git, workspace)
          } catch (error) {
            logger.warn?.(`dsh-workbench/checkpoints: 无法保存 Git 忽略规则，恢复时将保留可能新增的文件。${error}`)
            ignoreRules = null
          }
        }
        if (state.released) {
          storeChanged(sessionId)
          if (!recordFiles) return
          // 放行后取得的 Git 树不能代表轮前状态。已有副本的目录继续按文件工具记录。
          kind = 'files'
          root = cwd
        } else {
          treeKey = JSON.stringify([tree, ignoreRules])
          sameTree = lastTrees.get(sessionId) === treeKey
        }
        if (directoryAt(cwd)?.directoryId !== directory.directoryId ||
          JSON.stringify(repositoryAt(workspace)) !== JSON.stringify(binding)) return
      }
      const entry = { turn, seq, time: clock(), kind, root, ...directory,
        ...(kind === 'git' ? { ...binding, tree, rawBytes: true, startedAt: state.startedAt, ignoreRules } : { rootId: directory.directoryId }) }
      if (kind === 'git' && workspace.unverifiedBytes.size) entry.unverifiedBytes = [...workspace.unverifiedBytes]
      if (kind === 'git' && workspace.sparse.size) entry.sparse = [...workspace.sparse]
      const captureChanges = kind === 'files' || recordFiles
      const addedBytes = await store.appendEntry(sessionId, captureChanges ? { ...entry, captures: {} } : entry)
      if (captureChanges) state.files = { entry, captures: Object.create(null), pending: new Map() }
      if (kind === 'git') lastTrees.set(sessionId, treeKey)
      else {
        fileRoots.get(sessionId)?.add(cwd)
        lastTrees.delete(sessionId)
      }
      // 存完更新占用：上次记的账还有效、没有新增对象、元信息没变、离上限尚有余量时按本次追加字节
      // 增量记账，避免每轮递归 stat 整棵对象树；其余情况全量重算。
      const metaUnchanged = meta !== undefined && meta.cwd === cwd && meta.root === root && meta.kind === kind && meta.full !== true
      const incremental = !state.released && cached?.gen === gen && metaUnchanged
        && (sameTree || kind === 'files') && !fullBy(cached.bytes + addedBytes + MIB, config.maxStoreMB)
      const bytes = incremental ? cached.bytes + addedBytes : await store.sizeBytes(sessionId)
      const full = fullBy(bytes, config.maxStoreMB)
      if (full) logger.info?.(`dsh-workbench/checkpoints: ${sessionId} 的检查点已达上限（${bytes} 字节），不再保存新轮次的检查点`)
      if (meta === undefined || meta.cwd !== cwd || meta.root !== root || meta.kind !== kind || full !== (meta.full === true)) {
        await store.writeMeta(sessionId, { cwd, root, kind, full })
        // 元信息刚写过，算出来的字节数已经不准：下次现算（第一轮的 meta-v2.json 也在这里才算进去）。
        sizes.delete(sessionId)
      } else if ((generations.get(sessionId) ?? 0) === gen) {
        // 字节数和 tree 一起记下；期间有别的写入（序号变了）就不记，下次现算。
        sizes.set(sessionId, { bytes, gen })
      }
    } catch (error) {
      // 快照已经往私有对象目录写了对象、记录却没写上（或元信息没写成）：这时的占用只能下次现算。
      storeChanged(sessionId)
      lastTrees.delete(sessionId)
      throw error
    }
  }

  /** 在事件回调中立即读目录。异步队列排到时，宿主可能已经再次切换。 */
  const trackDirectory = active => {
    const { session, turn, seq, paths, directories } = active
    const path = localCwd(session)
    if (!path) return
    const known = paths.get(path)
    if (known) return known
    const directory = directoryAt(path)
    if (!directory) return
    const previous = directories.get(directory.cwd)
    if (previous) {
      if (previous.directory.directoryId !== directory.directoryId) return
      paths.set(path, previous)
      return previous
    }
    const state = { pending: true, directory, startedAt: active.startedAt }
    paths.set(path, state)
    directories.set(directory.cwd, state)
    enqueue(session.id, async () => {
      try {
        if (directoryAt(path)?.directoryId !== directory.directoryId) return
        await storeCheckpoint(session.id, turn, seq, state)
      } finally {
        state.pending = false
      }
    })
    return state
  }

  // 只保留已落地但写日志失败的增量。正常写盘期间，列表仍应显示本轮和更早的检查点。
  const unsaved = new Map()
  const incomplete = (id, item) => item.kind === 'files' && unsaved.size > 0 && [...unsaved].some(([entry, batch]) =>
    batch.id === id && item.root === entry.cwd && item.turn <= entry.turn)
  const appendFiles = async (id, entry, { captures, pendingCapture, gap, unchanged } = {}) => {
    const previous = unsaved.get(entry)
    const batch = captures || gap ? {
      id, captures: { ...previous?.captures, ...captures },
      gaps: gap ? [...(previous?.gaps ?? []), gap] : previous?.gaps,
    } : previous
    if (!batch && !pendingCapture && !unchanged?.length) return
    storeChanged(id)
    try {
      await store.appendEntry(id, { ...entry, captures: batch?.captures ?? {}, gaps: batch?.gaps, pendingCapture, unchanged })
    } catch (error) {
      if (batch) unsaved.set(entry, batch)
      throw error
    }
    unsaved.delete(entry)
  }

  /**
   * 补丁预检也会发写入意图。先保存原件，待工具确认实际改动后才追加可恢复的增量。
   */
  const captureTarget = async (sessionId, rel, files) => {
    if (!files) return
    const { entry, captures } = files
    if (directoryAt(entry.cwd)?.directoryId !== entry.directoryId) return
    if (rel === undefined || captures[rel] !== undefined) return
    const capture = await captureFile(join(entry.cwd, rel), store.capturesDir(sessionId), configOf().maxFileMB * MIB)
    if (capture === undefined) return
    await appendFiles(sessionId, entry, { pendingCapture: { [rel]: capture } })
    files.pending.set(rel, capture)
    return capture
  }

  // 补丁预检可能根本没有写入。轮末仍与原件一致时，下一轮可以独立记录首次改动。
  const finishFiles = async (id, { entry, pending }) => {
    const unchanged = []
    if (pending.size && directoryAt(entry.cwd)?.directoryId === entry.directoryId) {
      const limit = configOf().maxFileMB * MIB
      for (const [path, original] of pending) {
        if (original.kind === 'oversized') continue
        const current = await diskFile(entry.cwd, path, limit).catch(() => undefined)
        if (current && matches(original, describe(current))) unchanged.push(path)
      }
    }
    await appendFiles(id, entry, unchanged.length ? { unchanged } : undefined)
  }

  // 宿主同步派发逐项结果。移动可能只写成目标，不能以整批工具的成败代替每个路径的结果。
  const onFsObserved = (target, observation, actor) => {
    const mutation = mutations.get(actor)
    const candidate = mutation?.pending.get(target.targetKey)
    if (!candidate) return
    mutation.pending.delete(target.targetKey)
    const { relative, capture, event } = candidate
    const { sessionId, state } = mutation
    if (observation.kind === 'absent') {
      // 移动源发编辑意图。编辑不存在的文件失败也会报告 absent。
      if (capture?.kind === 'absent' || !(event === 'fs/delete-intent' ||
        (event === 'fs/edit-intent' && actor.name === 'apply_patch'))) return
    } else if (observation.kind !== 'present' || observation.version === undefined || event === 'fs/delete-intent') return
    // 超时放行时，前面的任务可能还没确定保存方式。等队列结算，只为实际写入的路径记缺口。
    return enqueue(sessionId, async () => {
      const rel = await relative
      const { files } = state
      if (!files || rel === undefined || files.captures[rel] !== undefined) return
      files.pending.delete(rel)
      files.captures[rel] = capture ?? null
      return appendFiles(sessionId, files.entry, capture ? { captures: { [rel]: capture } } : { gap: rel })
    })
  }

  /**
   * session/event 钩子：turn/start 时给合格会话排队存检查点（监听器本身不 await，
   * session/event 不会等它）。
   * @param {{ id: string, header: object }} session 会话。
   * @param {{ type: string, seq: number, data?: { turn?: number } }} event 会话事件。
   * @returns {void}
   */
  const onSessionEvent = (session, event) => {
    if (event.type === 'turn/end') {
      for (const { files } of turns.get(session.id)?.directories.values() ?? []) {
        if (files) enqueue(session.id, () => finishFiles(session.id, files))
      }
      turns.delete(session.id)
      return
    }
    if (event.type === 'workspace-root/change') {
      const active = turns.get(session.id)
      if (active && active.session === session) trackDirectory(active)
      return
    }
    if (event.type !== 'turn/start') return
    // 空白会话改选预设不会修改创建时的会话头。
    const preset = options.presetForSession?.(session)
    const header = preset === undefined ? session.header : { ...session.header, agentPreset: preset }
    headers.set(session.id, header)
    if (!eligibility(header, configOf()).eligible) {
      turns.delete(session.id)
      return
    }
    const active = { session, turn: event.data.turn, seq: event.seq, startedAt: clock(), paths: new Map(), directories: new Map() }
    turns.set(session.id, active)
    trackDirectory(active)
  }

  /**
   * tools/pre-execute 钩子（waterfall）：记下 exec 属于哪个会话，等这个会话排着的检查点
   * 存完，最多 waitSeconds 秒，超时放行并记一条日志。这个会话正在恢复/撤销时一直等到做完
   * （恢复锁，不受 waitSeconds 限制：恢复进行中放行写工具，恢复会把它写
   * 的覆盖掉）；必须 return next()。
   * @param {{ agent?: { session?: { id: string } }, signal?: AbortSignal, host?: object }} exec 工具执行请求。
   * @param {Function} next 链上下一个监听器。
   * @returns {Promise<*>} next() 的决定。
   */
  const onPreExecute = async (exec, next) => {
    const sessionId = exec?.agent?.session?.id
    if (sessionId !== undefined && headers.has(sessionId)) {
      const lock = restoreLocks.get(sessionId)
      if (lock !== undefined) await lock
      // 工具内部才切回会漏掉第一笔写入。等宿主提交目录变化，再按新目录登记和等待。
      const session = exec.agent.session
      const cwd = exec.host == null && turns.get(sessionId)?.session === session && localCwd(session)
      if (cwd && !directoryAt(cwd)) {
        try {
          await workingDirectory.ensure(exec.agent, exec.signal)
        } catch {
          // 原项目也不可用时，仍由工具处理目录错误。
        }
      }
      const active = turns.get(sessionId)
      const state = active && trackDirectory(active)
      // 没有文件副本历史的 Git 目录无需再关联文件意图。
      if (state?.pending || state?.files) mutations.set(exec, { sessionId, active, state, pending: new Map() })
      // 队列已空时本轮检查点已落盘，直接放行，免去每次工具调用同步读配置与建/清定时器。
      const pending = queues.get(sessionId)
      if (pending !== undefined) {
        const waitSeconds = configOf().waitSeconds
        let timer
        const timedOut = new Promise(resolve => {
          timer = setTimeout(() => resolve(true), waitSeconds * 1000)
          timer.unref?.()
        })
        const late = await Promise.race([pending.then(() => false), timedOut])
        clearTimeout(timer)
        if (late) {
          // 工具可以改到同仓其他目录。放行前还没取得的树不能再证明轮前状态。
          for (const dir of active?.directories.values() ?? []) if (dir.pending) dir.released = true
          logger.warn?.(`dsh-workbench/checkpoints: ${sessionId} 的检查点在 ${waitSeconds} 秒内未保存完成，先放行工具执行`)
        }
      }
    }
    return next()
  }

  /**
   * fs/write-intent、fs/edit-intent、fs/delete-intent 钩子（waterfall，注册时 prepend）：
   * 先 await next() 拿到放行的 intent，再在提供方真正改文件之前捕获，最后原样交回 intent。
   * 需要文件副本或仍在确定保存方式时，最多再等 waitSeconds 秒。
   * 仅保存 Git 树的目录不等待文件副本。
   * 超时后不再使用迟到的副本。等工具确认写入，再把缺少原件的路径记进本轮。
   * @param {object} target 文件工具的目标（FsTarget）。
   * @param {object | undefined} actor tools/pre-execute 收到的同一个 exec。
   * @param {Function} next 链上下一个监听器。
   * @param {string} event 意图类型。
   * @returns {Promise<*>} next() 给的 intent。
   */
  const onFsIntent = async (target, actor, next, event) => {
    const intent = await next()
    const mutation = mutations.get(actor)
    if (!mutation || actor.host != null || fs === undefined || !target.targetKey) return intent
    mutation.pending.delete(target.targetKey)
    const { sessionId, active, state } = mutation
    if (turns.get(sessionId) !== active || (!state.files && !state.pending)) return intent
    // 新工作树可能嵌在上一个目录中。只检查路径前缀会把迟到的意图记进上级目录。
    if (active.paths.get(localCwd(active.session)) !== state) return intent
    let path
    try {
      path = fs.processPath(target)
    } catch (error) {
      // 非本地目标（远程会话的 fs）解析不出进程路径：不记，也别把异常带进文件工具。
      logger.warn?.(`dsh-workbench/checkpoints: ${sessionId} 的文件目标无法解析为进程路径，未记录：${String(error?.message ?? error)}`)
      return intent
    }
    const waitSeconds = configOf().waitSeconds
    const deadline = clock() + waitSeconds * 1000
    const relative = canonicalPath(path).then(absolute => relativeInside(state.directory.cwd, absolute))
    let timer, released = false
    const timedOut = new Promise(resolve => {
      timer = setTimeout(() => resolve({ late: true }), waitSeconds * 1000)
      timer.unref?.()
    })
    try {
      const { late, capture } = await Promise.race([
        chainTask(sessionId, async () => {
          const rel = await relative
          if (released || clock() > deadline) return { late: true }
          return { capture: await captureTarget(sessionId, rel, state.files) }
        }),
        timedOut,
      ])
      if (late) {
        released = true
        logger.warn?.(`dsh-workbench/checkpoints: ${sessionId} 的文件备份超时（等待上限 ${waitSeconds} 秒），已放行文件工具`)
      }
      if (late || capture) mutation.pending.set(target.targetKey, { relative, capture, event })
    } finally {
      clearTimeout(timer)
    }
    return intent
  }

  /** session/disposed 钩子：只放内存状态和排着的活，不删磁盘数据（检查点要跨重启）。 */
  const onSessionDisposed = sessionId => {
    headers.delete(sessionId)
    turns.delete(sessionId)
    // A detached Session can still have a write in flight; the queue retires on settlement.
    storeChanged(sessionId)
    lastTrees.delete(sessionId)
    fileRoots.delete(sessionId)
  }

  // 文件副本要合并后续轮次。只信任最后一条坏行之后从头记录的轮次，Git 树可独立核对。
  const readHistory = async id => {
    let damage, unreadable = false
    const entries = await store.readEntries(id, (_, position) => { damage = position }, () => { unreadable = true })
    const affected = entry => entry.kind === 'files' && damage !== undefined && entry.startLine <= damage
    return { entries, damage, unreadable, affected }
  }

  /** 只列可用的入口。真正执行时逐项核对写后状态。 */
  const list = async sessionId => {
    const problem = badCoordinate(sessionId)
    if (problem !== undefined) return json({ ok: false, reason: 'bad-request', message: problem }, 400)
    // 无工具调用的轮次可能先结束。等已排队的存档结算再答复这一次列表刷新。
    if (!turns.has(sessionId)) await queues.get(sessionId)
    const meta = await store.readMeta(sessionId)
    const { entries, damage, unreadable, affected } = await readHistory(sessionId)
    const header = headers.get(sessionId)
    // 后来排除预设只停止新存档，旧检查点和撤销点仍可用。
    const eligible = meta !== undefined || (header !== undefined && eligibility(header, configOf()).eligible)
    const restorePoint = await store.readRestore(sessionId)
    const stale = restorePoint !== undefined && (unreadable || !restorePoint.root || newerCheckpoint(restorePoint, entries, damage))
    const undo = restorePoint !== undefined && !stale ? { time: restorePoint.time, turn: restorePoint.turn, undoId: restorePoint.undoId } : null
    return json({
      ok: true,
      eligible,
      full: meta?.full === true,
      entries: entries.filter(item => !incomplete(sessionId, item)).map(item => {
        const { turn, seq, time, kind, cwd } = item
        return { turn, seq, time, kind, cwd, reason: affected(item) ? 'journal-incomplete' : undefined }
      }),
      undo,
    })
  }

  /** 工作目录决定选择哪一份记录，真正的写入范围还要核对仓库根、Git 目录及 .git 入口。 */
  const openDirectory = async (id, candidates, entries, requestedCwd, undo = false) => {
    const session = agents.get(id)?.session
    if (session?.id !== id) return { response: unverifiedCurrent() }
    const currentPath = localCwd(session)
    const current = directoryAt(currentPath)
    const history = legacyDirectories(session)
    // 迁移会改写会话头。旧 Git 点只记仓库根，同仓不同工作目录要用旧元数据交叉核实。
    const legacyMeta = entries.some(item => item.legacy) ? await store.readMeta(id, true) : undefined
    const savedCwd = item => {
      if (item.cwd !== undefined) return item.directoryId ? item.cwd : undefined
      if (!item.legacy || item.directoryId !== undefined || !history) return
      if (legacyMeta ? legacyMeta.cwd !== history.original : item.kind === 'git' || item.tree) return
      if (undo) {
        if (!history.unchanged || !entries.some(e => e.legacy && e.turn === item.turn && e.root === item.root
          && e.cwd === undefined && history.turns.get(e.seq) === e.turn)) return
      } else if (history.turns.get(item.seq) !== item.turn) return
      return history.original
    }
    const wanted = requestedCwd ?? current?.cwd
    const filtered = candidates.filter(item => savedCwd(item) === wanted)
    if (filtered.length > 1) return { response: unverifiedRoot() }
    if (requestedCwd !== undefined && !filtered.length) return { response: previewChanged() }
    const entry = filtered[0] ?? candidates[0]
    const cwd = savedCwd(entry)
    if (!absolute(cwd) || !absolute(entry.root)) return { response: unverifiedRoot() }
    const directory = directoryAt(cwd)
    if (directory?.cwd !== cwd || (entry.directoryId && directory.directoryId !== entry.directoryId)) {
      return { response: directoryConflict(cwd, true) }
    }
    if (!current) return { response: unverifiedCurrent() }
    if (current.cwd !== cwd || current.directoryId !== directory.directoryId) return { response: directoryConflict(cwd) }
    const kind = entry.kind ?? (entry.tree ? 'git' : 'files')
    if (kind === 'files' ? entry.root !== cwd : !isInside(entry.root, cwd)) return { response: unverifiedRoot() }
    const root = directoryAt(entry.root)
    if (root?.cwd !== entry.root) return { response: directoryConflict(entry.root, true) }
    directory.rootId = root.directoryId
    if (entry.legacy) {
      if (!existedAt(directory.directoryId, entry.time) || !existedAt(root.directoryId, entry.time)) {
        return { response: unverifiedRoot() }
      }
    } else if (!entry.rootId || !entry.directoryId) return { response: unverifiedRoot() }
    if (entry.rootId && entry.rootId !== root.directoryId) return { response: directoryConflict(entry.root, true) }

    const opened = { session, entry, entries, kind, directory, history, savedCwd, capturesDir: store.capturesDir(id),
      maxBytes: kind === 'git' ? Infinity : configOf().maxFileMB * MIB }
    if (kind === 'git') {
      const git = await runner()
      if (!git) return { response: json({ ok: false, reason: 'git-unavailable', message: '未找到可用的 Git。' }, 503) }
      const workspace = await locateWorkspace(git, cwd, store.sessionDir(id), dataRoot)
      if (!workspace || workspace.root !== entry.root || workspace.excludes.length) return { response: notInRepo(cwd) }
      const binding = repositoryAt(workspace)
      if (!binding || binding.rootId !== root.directoryId) return { response: directoryConflict(entry.root, true) }
      if (entry.legacy) {
        if (!existedAt(binding.gitId, entry.time) || !existedAt(binding.markerId, entry.time)) return { response: unverifiedRoot() }
      } else if (Object.keys(binding).some(key => entry[key] !== binding[key])) return { response: unverifiedRoot() }
      Object.assign(directory, binding)
      Object.assign(opened, { git, workspace })
    }

    opened.check = () => {
      if (directoryAt(currentPath)?.directoryId !== directory.directoryId) return directoryConflict(cwd, true)
      if (opened.workspace) {
        const now = repositoryAt(opened.workspace)
        if (!now || Object.keys(now).some(key => directory[key] !== now[key])) return directoryConflict(entry.root, true)
      }
      if (agents.get(id)?.session !== session || localCwd(session) !== currentPath) return directoryConflict(cwd)
    }
    const conflict = opened.check()
    if (conflict) return { response: conflict }
    const fork = history?.forks.get(entry.seq)
    const forkCwd = directoryAt(fork?.cwd)?.cwd
    opened.forkCwd = forkCwd
    opened.separateFork = !fork?.complete || fork.turn !== entry.turn || fork.changed || forkCwd !== cwd || candidates.length > 1
    opened.multiple = candidates.length > 1
    return opened
  }

  const openForRestore = async (id, turn, requestedCwd) => {
    const meta = await store.readMeta(id)
    const { entries, damage, unreadable, affected } = await readHistory(id)
    const candidates = entries.filter(item => item.turn === turn)
    if (!meta || !candidates.length) {
      const header = headers.get(id)
      const reason = header && !eligibility(header, configOf()).eligible ? 'not-eligible' : 'no-checkpoint'
      return { response: json({ ok: false, reason, message: '此轮没有检查点。' }, 404) }
    }
    if (unreadable) return { response: unverifiedRoot() }
    const opened = await openDirectory(id, candidates, entries, requestedCwd)
    if (opened.response) return opened
    opened.damage = damage
    const { entry, directory, savedCwd } = opened
    if (incomplete(id, entry)) return { response: json({ ok: false, reason: 'failed', errorCode: 'backup-incomplete' }, 409) }
    if (entry.kind === 'files') {
      const related = entries.filter(item => item.turn >= turn && (item.kind === 'files'
        ? item.root === entry.root : (savedCwd(item) ?? item.root) === entry.root))
      if (related.some(affected)) return { response: json({ ok: false, reason: 'journal-incomplete' }, 409) }
      if (related.some(item => item.captures === undefined)) {
        return { response: json({ ok: false, reason: 'coverage-interrupted' }, 409) }
      }
      if (related.some(item => savedCwd(item) !== directory.cwd ||
        (item.legacy ? !existedAt(directory.directoryId, item.time)
          : item.directoryId !== directory.directoryId || (item.kind === 'files' && item.rootId !== directory.rootId)))) {
        return { response: unverifiedRoot() }
      }
      // 轮中切到父目录或子目录也可能改动同一文件。只有目录范围不重叠时才能跨过该轮。
      const elsewhere = new Set()
      const saved = new Set(related.map(item => item.turn))
      const paths = new Map([[directory.cwd, directory.cwd]])
      for (const fork of opened.history?.forks.values() ?? []) {
        if (fork.turn <= turn || fork.turn >= related.at(-1).turn || saved.has(fork.turn) || !fork.complete) continue
        const overlaps = [...fork.directories].some(path => {
          if (!paths.has(path)) paths.set(path, directoryAt(path)?.cwd ?? path)
          const other = paths.get(path)
          return absolute(other) && (isInside(other, directory.cwd) || isInside(directory.cwd, other))
        })
        if (!overlaps) elsewhere.add(fork.turn)
      }
      opened.targets = restoreTargets(related, turn, elsewhere)
    } else if (!await treeComplete(opened.git, opened.workspace, entry.tree)) {
      return { response: json({ ok: false, reason: 'expired', message: '检查点内容已被清理。' }, 410) }
    } else if (await hasFilterAttributes(opened.git, opened.workspace, undefined, entry.tree)) {
      // 旧 Git 点保存后可能切换了分支。预览和确认都要在 git add 前检查，逐项撤销不需要新建树。
      return { response: json({ ok: false, reason: 'content-filter', message: '仓库使用内容过滤器，无法从此检查点恢复文件。' }, 409) }
    }
    return opened
  }

  const prepare = (opened, preview) => opened.git
    ? withTemporaryObjects(opened.workspace, workspace => prepareGit(opened, workspace, preview))
    : prepareFiles(opened, preview)
  /** folder 在 root 里面，但属于其中另一个仓库（子模块或嵌套仓库）。快照不保存那些仓库的内容。 */
  const inNestedRepository = (root, folder) => {
    for (let dir = folder; dir !== root && isInside(root, dir); dir = dirname(dir)) {
      if (lstatSync(join(dir, '.git'), { throwIfNoEntry: false }) !== undefined) return true
    }
    return false
  }
  /** 会话能写、但不全在这份检查点范围内的文件夹。读不出时不列，不妨碍预览。 */
  const uncoveredFolders = (sessionId, root, git) => {
    const session = agents.get(sessionId)?.session
    if (session === undefined) return []
    try {
      return [...new Set(writableRoots(session))].filter(folder => !isInside(root, folder) || (git && inNestedRepository(root, folder)))
    } catch (error) {
      logger.warn?.(`dsh-workbench/checkpoints: 读不出会话的其他可写文件夹：${errorText(error)}`)
      return []
    }
  }
  const preview = async (sessionId, turn) => {
    const problem = badCoordinate(sessionId, turn)
    if (problem) return json({ ok: false, reason: 'bad-request', message: problem }, 400)
    if (!turns.has(sessionId)) await queues.get(sessionId)
    const opened = await openForRestore(sessionId, turn)
    if (opened.response) return opened.response
    const { items, files, notes } = await prepare(opened, true)
    const conflict = opened.check()
    if (conflict) return conflict
    const manifest = manifestOf(items)
    const counts = { restore: 0, delete: 0, skip: 0 }
    for (const file of files) counts[file.action]++
    if (opened.multiple) notes.push('multiple-directories')
    const { entry: { root }, directory: { cwd }, kind, forkCwd, separateFork } = opened
    return json({
      ok: true, root, cwd, cwdInside: root === cwd, kind, forkCwd, separateFork, manifest,
      version: versionOf(opened, manifest), files, total: files.length, truncated: false, counts, notes,
      uncovered: uncoveredFolders(sessionId, root, opened.git),
    })
  }

  /**
   * 恢复类操作（restore / undo）的公共骨架：会话运行中拒绝（running）、同一个会话同时
   * 只做一件事（busy）、排进这个会话的串行队列做，排到了再查一次运行中
   * （排队等的时候会话可能开跑了，这时恢复一个文件都不碰）。期间挂一把恢复锁：恢复没做完，
   * 这个会话的 tools/pre-execute 一直等（不受 waitSeconds 限制），恢复进行中新的一轮不
   * 抢着写。期间别的错误由路由按 failed 答。
   * @param {string} sessionId 会话 ID。
   * @param {() => Promise<Response>} work 要做的事。
   * @returns {Promise<Response>} work 的回答或 running / busy。
   */
  const mutate = async (sessionId, work) => {
    if (agents.get(sessionId)?.status === 'running') {
      return json({ ok: false, reason: 'running', message: '会话进行中，结束后才能回到这一轮开始前。' }, 409)
    }
    if (restoreLocks.has(sessionId) || changing.has(sessionId)) return busy()
    let releaseLock
    const lock = new Promise(resolve => { releaseLock = resolve })
    restoreLocks.set(sessionId, lock)
    try {
      return await chainTask(sessionId, async () => {
        if (agents.get(sessionId)?.status === 'running') {
          return json({ ok: false, reason: 'running', message: '会话进行中，结束后才能回到这一轮开始前。' }, 409)
        }
        return await work()
      })
    } finally {
      releaseLock()
      restoreLocks.delete(sessionId)
      storeChanged(sessionId)
      lastTrees.delete(sessionId)
    }
  }

  const staleUndo = () => json({ ok: false, reason: 'undo-stale', message: '无法核对原撤销记录。' }, 409)

  /** 先锁实际写入范围，再从磁盘重算清单。写工具和其他程序的改动由每次发布前的核对处理。 */
  const withRoot = async (opened, work) => {
    if (opened.response) return opened.response
    const root = opened.entry.root
    for (const other of writingRoots) {
      if (isInside(other, root) || isInside(root, other)) return busy()
    }
    writingRoots.add(root)
    try { return await work() } finally { writingRoots.delete(root) }
  }

  // 同目录恢复中断后重试，之前写过而且保持原状的项仍沿用最早的备份。
  const retained = async (opened, previous) => {
    const captures = Object.create(null), afterCaptures = Object.create(null)
    const { entry, directory, entries, maxBytes } = opened
    if (previous?.interrupted && previous.kind === entry.kind && previous.root === entry.root
      && Object.keys(directory).every(key => previous[key] === directory[key]) && !newerCheckpoint(previous, entries, opened.damage)) {
      await settlePending(opened, previous)
      const created = new Set(), masked = new Set()
      for (const [path, before] of Object.entries(previous.captures)) {
        const expected = previous.afterCaptures[path]
        const current = await diskFile(entry.root, path, maxBytes).catch(() => undefined)
        const same = current && matches(describe(current), expected)
        if (same && before.kind === 'absent' && expected.kind !== 'absent') created.add(path)
        if (expected?.kind === 'absent' && (!current || current.kind === 'directory')) masked.add(path)
        if (same || current?.kind === 'nested-repo') {
          captures[path] = before
          afterCaptures[path] = expected
        }
      }
      // 互换后，已删的子路径被父文件挡住，或已删的父文件变成了目录。
      // 必须由同批收据中仍匹配的另一侧证明，不能仅凭现在的路径类型推断。
      const directories = new Set()
      for (const path of Object.keys(previous.captures)) {
        for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
          const parent = path.slice(0, i)
          if (!Object.hasOwn(previous.captures, parent)) continue
          const removedParent = previous.afterCaptures[parent]?.kind === 'absent'
          const removed = removedParent ? parent : path
          if (previous.afterCaptures[removed]?.kind !== 'absent' || !created.has(removedParent ? path : parent)) return
          if (removedParent) directories.add(parent)
          captures[removed] = previous.captures[removed]
          afterCaptures[removed] = previous.afterCaptures[removed]
          masked.delete(removed)
        }
      }
      if (masked.size) return
      for (const path of directories) {
        if (await dirNotRemovable(join(entry.root, path), created, path)) return
      }
    }
    return { captures, afterCaptures }
  }

  const settlePending = async ({ session, check }, point) => {
    if (point.cleanup) await clearStaged(point.root, point.cleanup, check)
    const pending = point.pending
    if (!pending) return
    if (await published(point.root, pending)) {
      recordPublished(point)
      // 删除操作的临时文件是改名已经发生的证据，先把收据持久化再清理。
      await store.writeRestore(session.id, point)
    } else delete point.pending
    await clearStaged(point.root, pending, check)
  }

  /** 用相同的逐文件发布流程执行正向和反向操作。只有写入成功才追加确认。 */
  const execute = async (opened, plan, previous, undo = false) => {
    const { entry, directory, entries, session, kind, capturesDir, maxBytes, check } = opened
    const id = session.id, root = entry.root
    const changed = [], failures = [...(plan.conflicts ?? [])]
    const skipped = plan.skipped ?? []
    const operation = undo ? 'undo' : 'restore'
    const backups = undo ? previous : await retained(opened, previous)
    if (!backups) return previewChanged()
    const point = {
      time: clock(), turn: entry.turn, seq: entry.seq, kind, root, ...directory,
      latestSeq: latestSeqOf(entries), damage: opened.damage, undoId: undo ? previous.undoId : randomUUID(),
      captures: backups.captures, afterCaptures: backups.afterCaptures,
      interrupted: operation,
    }
    if (!undo && opened.git) {
      const added = plan.items.filter(item => item.before.kind === 'absent').map(item => item.path)
      point.ignoredPaths = [...await ignoredPaths(opened.git, opened.workspace, added)]
    } else if (undo) point.ignoredPaths = previous.ignoredPaths
    const keep = await keepDirsOf(root, directory.cwd)
    const checkScope = () => {
      const failure = check()
      if (failure) throw Object.assign(new Error('工作目录已变化'), { directoryConflict: failure })
    }
    let conflict, journalError, receiptError, firstError, started = false
    const append = async data => {
      try { await store.appendRestore(id, data) }
      catch (error) { journalError = error; throw error }
    }
    const prepare = async pending => {
      // 一处可能连续多次写入。保留最早备份，但只允许在最近一次写后状态上撤销。
      if (!undo && matches(point.afterCaptures[pending.path], pending.before)) pending.before = point.captures[pending.path]
      await append({ prepare: pending })
    }
    const commit = async path => {
      changed.push(path)
      await append({ written: path })
    }
    for (const [index, item] of plan.items.entries()) {
      const { path } = item
      // 文件与目录互换时，预览要求先删掉的路径即使被人移走了，也不能补写依赖它的路径。
      const blocksWrite = ({ path: other }) => typeof other === 'string' &&
        (path.startsWith(other + '/') || other.startsWith(path + '/'))
      if (item.after.kind !== 'absent' && (failures.some(blocksWrite) || skipped.some(blocksWrite))) {
        failures.push({ path, reason: undo ? 'changed-since-restore' : 'changed-since-preview' })
        continue
      }
      try {
        checkScope()
        if (!started) {
          // 先落盘可恢复的日志头，再开始任何工作区改动。若此步失败不影响原撤销点。
          try { await store.writeRestore(id, point) }
          catch (error) { journalError = error; throw error }
          started = true
        }
        await publishFile(item, { root, keep, maxBytes, capturesDir, check: checkScope, prepare, commit })
      } catch (error) {
        if (error.directoryConflict) {
          conflict = error.directoryConflict
          break
        }
        if (error.code === 'nested-repo') {
          skipped.push({ path, reason: 'nested-repo' })
          continue
        }
        firstError ??= error
        const reason = error.code === 'checkpoint-changed'
          ? (undo ? 'changed-since-restore' : 'changed-since-preview') : writeReason(error)
        if (journalError && changed.at(-1) === path) receiptError = { path, reason }
        else failures.push({ path, reason })
        if (journalError) {
          for (const next of plan.items.slice(index + 1)) failures.push({ path: next.path, reason: 'not-attempted' })
          break
        }
      }
    }

    if (!changed.length && started) {
      try {
        if (previous?.legacy) await store.discardAttempt(id)
        else if (previous) await store.writeRestore(id, previous)
        else await store.clearRestore(id)
      } catch (error) { journalError = error }
    }
    if (firstError) logger.warn?.(`dsh-workbench/checkpoints: ${id} 的${undo ? '撤销' : '恢复'}没有全部写入：${errorText(firstError)}`)
    if (journalError && journalError !== firstError) logger.warn?.(`dsh-workbench/checkpoints: ${id} 的撤销记录写入失败：${errorText(journalError)}`)
    if (conflict && !changed.length) return conflict
    const issues = [...skipped, ...failures]
    const result = { restored: changed.length, skipped: issues }
    if (changed.length && !undo) result.undoId = point.undoId
    const noWriteError = !conflict && !journalError && failures.every(item => item.reason.startsWith('changed-since-'))
    // 日志已逐项扣除确认撤回的路径。有暂不可写的项时，即使同时有手改项，也要允许重试。
    if (undo && skipped.length && noWriteError) {
      return json({ ok: false, reason: 'undo-incomplete', ...result, changed, operation,
        undoId: point.undoId, message: '保留了未撤销的文件记录，可稍后重试。' }, 409)
    }
    if (conflict || failures.length || journalError) {
      const reason = noWriteError ? (undo ? 'undo-stale' : 'preview-changed') : 'failed'
      return json({ ok: false, reason, ...result, changed, operation, receiptError,
        ...(firstError || journalError ? failureCause(firstError ?? journalError) : {}),
        undoPointError: undo && journalError ? failureCause(journalError) : undefined,
        message: conflict ? '工作目录已变化，已停止写回。' : '部分文件未写入。' }, noWriteError ? 409 : 500)
    }
    if (undo) {
      try { await store.clearRestore(id) }
      catch (error) { logger.warn?.('恢复已撤销，但清除撤销记录失败：' + errorText(error)) }
    } else if (changed.length) {
      try { await append({ done: true }) }
      catch { result.afterIncomplete = true }
    }
    return json({ ok: true, ...result })
  }

  const restore = async (id, turn, version, cwd, manifest, fork = false) => {
    const problem = badCoordinate(id, turn)
    if (problem) return json({ ok: false, reason: 'bad-request', message: problem }, 400)
    return mutate(id, async () => {
      const opened = await openForRestore(id, turn, cwd)
      return withRoot(opened, async () => {
        if (fork && opened.separateFork) return json({ ok: false, reason: 'fork-directory', message: '请分别恢复文件和分叉会话。' }, 409)
        const plan = selectConfirmed(opened, await prepare(opened, false), version, manifest)
        if (!plan) return previewChanged()
        return execute(opened, plan, await store.readRestore(id))
      })
    })
  }

  /** 旧 Git 备份没有逐项收据。只有写后树恰为该轮目标树，且能验证原始记录时才能反推范围。 */
  const legacyUndo = async (opened, point) => {
    if (point.interrupted) return
    const { entries, git, workspace } = opened
    const sources = entries.filter(item => item.legacy && item.turn === point.turn && item.root === point.root && item.kind === opened.kind)
    if (sources.length !== 1) return
    const [source] = sources
    point.seq = source.seq
    if (!git) {
      if (!point.afterCaptures) return
      return Object.entries(point.captures).map(([path, after]) => ({ path, before: point.afterCaptures[path], after }))
    }
    if (!point.afterTree || point.afterTree !== source.tree || !await treeComplete(git, workspace, point.tree)) return
    // 先将所有已确证的旧撤销目标存成逐项副本，确保第一项发布后中断也能继续。
    const items = []
    point.captures = Object.create(null)
    point.afterCaptures = Object.create(null)
    for (const row of await diffRaw(git, workspace, point.afterTree, point.tree)) {
      if (isGitlink(row) || !safeRelative(row.path)) return
      const before = await gitTarget(git, workspace, row.oldSha, row.oldMode)
      const after = await gitTarget(git, workspace, row.newSha, row.newMode, before)
      if (after.bytes) await saveBytes(opened.capturesDir, after.bytes)
      const path = row.path
      point.captures[path] = describe(after)
      point.afterCaptures[path] = describe(before)
      items.push({ path, before: point.afterCaptures[path], after: point.captures[path] })
    }
    return items
  }

  const undo = async (id, undoId) => {
    const problem = badCoordinate(id)
    if (problem) return json({ ok: false, reason: 'bad-request', message: problem }, 400)
    return mutate(id, async () => {
      const point = await store.readRestore(id)
      if (!point) return json({ ok: false, reason: 'no-checkpoint', message: '没有可撤销的恢复。' }, 404)
      if (undoId !== undefined && (point.undoId ?? null) !== undoId) return staleUndo()
      const { entries, damage, unreadable } = await readHistory(id)
      if (unreadable || newerCheckpoint(point, entries, damage) || !entries.some(e => e.turn === point.turn)) return staleUndo()
      const opened = await openDirectory(id, [point], entries, undefined, true)
      opened.damage = damage
      return withRoot(opened, async () => {
        await settlePending(opened, point)
        let items
        if (point.legacy) {
          items = await legacyUndo(opened, point)
          if (!items) return unverifiedRoot()
        } else {
          if (!point.captures || !point.afterCaptures) return staleUndo()
          items = Object.entries(point.captures).map(([path, after]) => ({ path, before: point.afterCaptures[path], after }))
        }
        if (items.some(item => !item.before || item.before.kind === 'unknown')) return staleUndo()
        // 多次恢复之间曾短暂出现的文件，两端都不存在，不需要撤销它。
        items = items.filter(({ before, after }) => before.kind !== 'absent' || after.kind !== 'absent')
        // 文件和目录互换时先删后建。撤销的候选项只能来自逐文件收据。
        items.sort((a, b) => Number(b.after.kind === 'absent') - Number(a.after.kind === 'absent'))
        const skipped = []
        if (opened.git) {
          const { git, workspace } = opened
          const { sparse } = await indexFlags(git, workspace)
          const ignored = await ignoredPaths(git, workspace, items.filter(item => item.before.kind !== 'absent').map(item => item.path))
          // 只有还会写回的 .gitignore 才可能重新引入旧规则。手改的规则文件原样保留，
          // 不能用历史跳过清单永久挡住已解除忽略的路径。
          if (point.ignoredPaths?.length) {
            for (const rule of items) {
              if (rule.path !== '.gitignore' && !rule.path.endsWith('/.gitignore')) continue
              const current = await diskFile(point.root, rule.path).catch(() => undefined)
              if (current && !matches(describe(current), rule.before)) continue
              const prefix = rule.path.slice(0, -'.gitignore'.length)
              for (const path of point.ignoredPaths) if (path.startsWith(prefix)) ignored.add(path)
            }
          }
          items = items.filter(({ path }) => {
            if (!sparse.has(path) && !ignored.has(path)) return true
            skipped.push({ path, reason: sparse.has(path) ? 'sparse' : 'ignored-now' })
            return false
          })
        } else {
          const blocked = new Set()
          for (const [parent, ...children] of fileSwaps(items)) {
            if (parent.after.kind === 'absent') continue
            const deletes = new Set(children.filter(item => item.after.kind === 'absent').map(item => item.path))
            if (!await directoryClears(point.root, parent.path, deletes)) {
              blocked.add(parent)
              for (const child of children) blocked.add(child)
            }
          }
          for (const { path } of blocked) skipped.push({ path, reason: 'path-blocked' })
          items = items.filter(item => !blocked.has(item))
        }
        return execute(opened, { items, skipped }, point, true)
      })
    })
  }

  /** config 路由的处理：GET 读、POST 校验后写，回答 `{ ok, config }`。 */
  const configFetch = async request => {
    let body
    if (request.method !== 'GET') {
      try {
        body = await request.json()
      } catch {
        return json({ ok: false, reason: 'bad-request', message: '请求体不是 JSON。' }, 400)
      }
    }
    const { config: current, reason } = checkpointsConfigResult(configDir)
    if (reason) return json({ ok: false, reason, config: {} }, 503)
    if (request.method === 'GET') return json({ ok: true, config: current })
    let config
    try {
      if (body?.base && body?.config) {
        const base = parseCheckpointsConfig(body.base)
        const draft = parseCheckpointsConfig(body.config)
        config = { ...current }
        for (const key of Object.keys(draft)) {
          const old = JSON.stringify(base[key]), next = JSON.stringify(draft[key])
          if (old === next) continue
          const live = JSON.stringify(current[key])
          if (live !== old && live !== next) return json({ ok: false, reason: 'config-changed', message: '配置已变化，请重新加载后重试。' }, 409)
          config[key] = draft[key]
        }
      } else config = parseCheckpointsConfig(body)
    } catch (error) {
      return json({ ok: false, reason: 'bad-request', ...failureCause(error), message: '配置无效。' }, 400)
    }
    try {
      writeCheckpointsConfig(configDir, config)
    } catch (error) {
      // 校验过了还写不进（磁盘满、权限）：是服务器的事，不是请求的事。
      logger.warn?.(`dsh-workbench/checkpoints: 配置保存失败：${errorText(error)}`)
      return json({ ok: false, reason: 'failed', ...failureCause(error), message: '配置保存失败。' }, 500)
    }
    return json({ ok: true, config })
  }

  const currentArchive = () => {
    try {
      const ids = options.archivedSessionIds?.()
      if (Array.isArray(ids)) return ids
    } catch (error) {
      logger.warn?.(`dsh-workbench/checkpoints: 无法读取当前归档列表，暂停按归档时间清理：${errorText(error)}`)
    }
  }
  const reconcileArchive = (archived, sessions, ids) => {
    const current = new Set(ids)
    for (const id of sessions) if (current.has(id)) archived[id] ??= clock()
    for (const id of Object.keys(archived)) if (!current.has(id)) delete archived[id]
  }

  // 两份日志都不存在时才允许仅凭目录时间清空残留目录。读失败或坏行可能掩盖新记录。
  const expiredAt = async (id, now, keepDays) => {
    const entries = await store.readEntries(id, (_, line) => {
      throw new Error(`检查点日志第 ${line} 条记录损坏`)
    }, error => {
      if (error.code !== 'ENOENT') throw error
    })
    const mtime = await store.sessionMtime(id)
    if (!Number.isSafeInteger(mtime)) throw new Error('无法核实检查点目录的修改时间')
    return keepDays !== undefined && sessionExpired(entries, now, keepDays, mtime)
  }

  /**
   * 启动时和每天清理一次。①检查点都超过
   * keepDays 的会话目录整个删（「列表是空的」不算过期，按目录修改时间判）；
   * ②核对当前归档集合后，清理持续归档满 keepDays 天的会话；③对账
   * sessionPersistence，会话不在了的目录删。删一个会话的目录要走这个会话自己的写队列，
   * 到队头再核一遍——不然清理撞上正在存的检查点（第一次快照 jsonl 还没落盘）会把目录
   * 连着新检查点一起删掉。占用上限不在这里管（存的时候置 full）。
   * @returns {Promise<void>}
   */
  const cleanup = () => queueArchive(async () => {
    const { config, reason } = checkpointsConfigResult(configDir)
    if (reason) logger.warn?.(`dsh-workbench/checkpoints: 无法读取保留天数，暂停按时间清理：${reason}`)
    const now = clock()
    const sessions = await store.listSessionIds()
    const keep = await store.readArchived(true)
    const live = sessionPersistence === undefined ? null : new Set((await sessionPersistence.list()).map(item => item.header.id))
    const moving = await movingSessions(configDir)
    const active = id => agents.get(id)?.session || turns.has(id) || restoreLocks.has(id)
    let stored
    const ids = currentArchive()
    if (ids) reconcileArchive(keep, sessions, ids)
    const check = async sessionId => {
      const expired = await expiredAt(sessionId, now, config?.keepDays)
      const archivedOld = config && ids && keep[sessionId] !== undefined && now - keep[sessionId] >= config.keepDays * DAY_MS
      const missing = live !== null && !live.has(sessionId) && typeof sessionPersistence.stat === 'function'
      if (!expired && !archivedOld && !missing) return
      await chainTask(sessionId, async () => {
        const stillExpired = await expiredAt(sessionId, clock(), config?.keepDays)
        const timed = (expired && stillExpired) || (archivedOld && currentArchive()?.includes(sessionId))
        if (timed) {
          // 排队和核对日志期间，保留天数可能已改变。
          if (checkpointsConfigResult(configDir).config?.keepDays !== config.keepDays) return
        } else {
          if (!missing || await sessionPersistence.stat(sessionId) !== undefined) return
          // SQLite 仍会查旧 JSONL。只有旧根允许不存在，扫描中断时保留整批检查点。
          const root = sessionPersistence.root || sessionPersistence.rootPath || join(configDir, '..', 'sessions')
          stored ??= storedSessionDirs(root, !sessionPersistence.root).catch(error => {
            logger.warn?.(`dsh-workbench/checkpoints: 无法核实旧会话目录，暂停清理列表中缺少的会话：${errorText(error)}`)
          })
          const dirs = await stored
          if (!dirs || dirs.has(sessionId)) return
        }
        if (active(sessionId)) return
        await store.removeSession(sessionId)
        delete keep[sessionId]
        storeChanged(sessionId)
        lastTrees.delete(sessionId)
        fileRoots.delete(sessionId)
      })
    }
    for (const sessionId of sessions) {
      if (moving.has(sessionId) || active(sessionId)) continue
      await check(sessionId).catch(error => {
        logger.warn?.(`dsh-workbench/checkpoints: 跳过会话 ${sessionId} 的清理：${errorText(error)}`)
      })
    }
    await store.writeArchived(keep)
  }).catch(error => {
    logger.warn?.(`dsh-workbench/checkpoints: 暂停本次清理：${errorText(error)}`)
  })

  /**
   * domain/changed 钩子：归档、取消归档都从 workspace 域的全局记录看，记下
   * 每个会话被归档的时间，满 keepDays 天的由清理删。
   * @param {{ domain?: string, table?: string, operation?: string, value?: { archivedSessionIds?: string[] } }} change 域变化。
   * @returns {void | Promise<void>} workspace 全局归档列表的写入完成时兑现，其余变化直接返回。
   */
  const onDomainChanged = change => {
    if (change?.domain !== 'workspace' || change?.table !== '' || change?.operation !== 'put') return
    return syncArchive(change.value?.archivedSessionIds)
  }

  const syncArchive = ids => {
    if (!Array.isArray(ids)) return
    return queueArchive(async () => {
      try {
        const sessions = await store.listSessionIds()
        const archived = await store.readArchived(true)
        reconcileArchive(archived, sessions, ids)
        await store.writeArchived(archived)
      } catch (error) {
        logger.warn?.(`dsh-workbench/checkpoints: 记录归档时间失败：${String(error?.stack ?? error)}`)
      }
    })
  }

  /** 等最后一笔清理、归档及会话写入完成后，才释放内存状态。 */
  const dispose = async () => {
    closing = true
    await archiveWork
    await Promise.all(queues.values())
    headers.clear()
    turns.clear()
    warnedRoots.clear()
    queues.clear()
    sizes.clear()
    generations.clear()
    lastTrees.clear()
    fileRoots.clear()
    changing.clear()
  }

  return {
    list, preview, restore, undo, configFetch,
    onSessionEvent, onPreExecute, onFsIntent, onFsObserved, onToolResult: exec => { mutations.delete(exec) },
    onSessionDisposed, onDomainChanged, onDirectoryAccess,
    syncArchive: () => syncArchive(currentArchive()), cleanup, dispose,
  }
}

/**
 * 注册检查点的五个路由（`/api/dsh-workbench.checkpoints.*`，`/api` 通道进来前已过鉴权）。
 * @param {object} scope 带有 connection 服务的插件作用域。
 * @param {object} service 检查点服务。
 * @returns {void}
 */
export function registerCheckpointsRoutes(scope, service) {
  scope.effect(() => scope.connection.fetch.register({
    path: '/api/dsh-workbench.checkpoints.list',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: request => {
      let sessionId
      try {
        sessionId = new URL(request.url).searchParams.get('sessionId')
      } catch {
        // 地址解析不了：按缺参数处理，list 答 bad-request。
        sessionId = null
      }
      return service.list(sessionId)
    },
  }), 'dsh-workbench: checkpoints list route')
  for (const [suffix, handler] of [['preview', service.preview], ['restore', service.restore], ['undo', service.undo]]) {
    scope.effect(() => scope.connection.fetch.register({
      path: `/api/dsh-workbench.checkpoints.${suffix}`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async request => {
        let body
        try {
          body = await request.json()
        } catch {
          return json({ ok: false, reason: 'bad-request', message: '请求体不是 JSON。' }, 400)
        }
        if (typeof body !== 'object' || body === null) {
          return json({ ok: false, reason: 'bad-request', message: '请求体不是 JSON 对象。' }, 400)
        }
        try {
          // 客户端只能恢复亲自预览过的版本，不能将缺省值当作最新确认。
          if (suffix === 'restore' && (typeof body.version !== 'string' || !/^[0-9a-f]{64}$/.test(body.version))) return previewChanged()
          // 旧版请求没有标识，只允许它撤销同样没有标识的旧点。
          if (suffix === 'undo') return await handler(body.sessionId, body.undoId ?? null)
          if (suffix === 'restore') return await handler(body.sessionId, body.turn, body.version, body.cwd, body.manifest, body.fork === true)
          return await handler(body.sessionId, body.turn)
        } catch (error) {
          scope.logger?.warn(`dsh-workbench/checkpoints: ${suffix} 请求处理失败：${errorText(error)}`)
          return json({ ok: false, reason: 'failed', ...failureCause(error), message: '处理请求时出错。' }, 500)
        }
      },
    }), `dsh-workbench: checkpoints ${suffix} route`)
  }
  scope.effect(() => scope.connection.fetch.register({
    path: '/api/dsh-workbench.checkpoints.config',
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: service.configFetch,
  }), 'dsh-workbench: checkpoints config route')
}

/**
 * 装上检查点的宿主端：钩子（session/event、tools/pre-execute、三个 fs/*-intent、
 * session/disposed、domain/changed）、路由和清理。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文。
 */
export function applyCheckpoints(ctx) {
  ctx.inject(['subprocess', 'fs', 'agents', 'sessionPersistence', 'workingDirectory'], scope => {
    const service = createCheckpointsService({
      subprocess: scope.subprocess,
      fs: scope.fs,
      agents: scope.agents,
      workingDirectory: scope.workingDirectory,
      presetForSession: session => scope.get('agentPresets')?.presetForSession(session),
      // 0.4 工作区的其他目录和插件登记的外部文件夹，都由沙箱策略给出。
      writableRoots: session => scope.get('sandboxPolicy')?.resolve({ session }).additionalWritableRoots ?? [],
      sessionPersistence: scope.sessionPersistence,
      archivedSessionIds: () => scope.get('workspaceRegistry')?.archivedSessionIds,
      dataRoot: join(workbenchDataDir(process.env), 'checkpoints'),
      logger: scope.logger,
    })
    scope.on('session/event', service.onSessionEvent)
    scope.on('working-directory/access', service.onDirectoryAccess)
    scope.on('tools/pre-execute', service.onPreExecute)
    // 放到最外层（prepend）：先 await next() 拿放行的 intent，再在改文件之前捕获。
    for (const event of FS_INTENTS) {
      scope.on(event, (target, actor, next) => service.onFsIntent(target, actor, next, event), { prepend: true })
    }
    scope.on('fs/observed', (target, observation, actor) => { void service.onFsObserved(target, observation, actor) })
    scope.on('tools/result', service.onToolResult)
    scope.on('session/disposed', session => service.onSessionDisposed(session?.id))
    scope.on('domain/changed', service.onDomainChanged)
    // 0.4 可以永久删除会话。照每天的清理做一次，仍由它逐个核实会话已经不在。
    scope.on('workspace/session-deleted', () => { void service.cleanup() })
    // 登记表可能比检查点行晚就绪，先记下当时的集合，再按通知顺序对账。
    scope.inject(['workspaceRegistry'], () => service.syncArchive())
    scope.effect(() => () => service.dispose(), '@miint-sunny/dsh-workbench/checkpoints: release memory state')
    // 行启动时清一次，之后每天一次；清理尽力而为，失败不影响别的。
    void service.cleanup()
    const timer = setInterval(service.cleanup, DAY_MS)
    scope.effect(() => () => clearInterval(timer), '@miint-sunny/dsh-workbench/checkpoints: cleanup timer')
    scope.inject(['connection'], connectionScope => {
      registerCheckpointsRoutes(connectionScope, service)
    })
  })
}

/**
 * 注册 checkpoints 行（cordis.patch.yml 里 id 为 dsh-workbench-checkpoints 的行）。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文。
 */
export function apply(ctx) {
  applyCheckpoints(ctx)
}
