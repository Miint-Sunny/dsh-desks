/**
 * 审阅面板宿主端核心服务：
 * - 只读查询：仓库状态、四种范围差异（unstaged / staged / uncommitted / branch）、分支、提交链；
 * - 写操作：暂存、取消暂存、回退、撤销（同仓写锁、version 乐观锁、index.lock 拦截、路径与冲突护栏）；
 * - 未跟踪文件回退移入废纸篓；tracked 回退保存完整原文和权限位到独立备份目录。
 */
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { chmod, copyFile, lstat, mkdir, mkdtemp, open, readFile, readlink, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { canonicalPath, contentFilterPaths, isGitlink, isInside } from '../checkpoints-git.js'
import { reviewDirectories } from '../review/directories.js'
import {
  gitReviewDataDir,
  gitReviewTrashDir,
} from './config.js'
import { readCommitMessagePrompt } from './commit-message.js'
import {
  buildSingleHunkPatch,
  preservesUnselectedBytes,
  parseDiffRaw,
  parseUnifiedDiff,
  buildUntrackedFileDiff,
  inspectWorktreeFile,
  fingerprintWorktreePath,
  stripInternalFields,
} from './diff.js'
import { assertPathInsideRepo, createPathVerifier } from './git.js'
import {
  discoverRepos,
  inspectRepoStatus,
  submoduleVisibility,
  listBranches,
  listCommits,
  resolveBaseRef,
  resolveCommitRange,
  runComparisonDiff,
  withIndexCopy,
} from './repos.js'
import {
  captureFileState,
  capturedFingerprint,
  createGitReviewStore,
  moveFileToTrash,
  restoreFileFromTrash,
  replaceFileState,
  trashFingerprint,
  trashPathFor,
  verifyTrashPath,
  verifyWorktreeDirectory,
  sameFileState,
} from './store.js'

const ZERO_OID_RE = /^0+$/
const FILE_BATCH = 16

// 同时打开的文件数有上限。等本批读完并关闭文件，再按输入顺序处理结果和错误。
async function readInBatches(items, signal, read, apply) {
  for (let from = 0; from < items.length; from += FILE_BATCH) {
    signal?.throwIfAborted()
    const batch = items.slice(from, from + FILE_BATCH)
    const results = await Promise.allSettled(batch.map(item => read(item)))
    signal?.throwIfAborted()
    for (const [i, result] of results.entries()) {
      if (result.status === 'rejected') throw result.reason
      apply?.(batch[i], result.value)
    }
  }
}

/** 批量查询 Git blob 对象的真实字节大小，避免把超大文件拉进 unified diff 管道。 */
async function queryBlobSizes(git, repoRoot, oids, signal) {
  const unique = [...new Set(oids.filter(oid => oid && !ZERO_OID_RE.test(oid)))]
  const sizes = new Map()
  if (unique.length === 0) return sizes
  const res = await git.run(repoRoot, ['cat-file', '--batch-check=%(objectname) %(objectsize)'], {
    stdin: `${unique.join('\n')}\n`,
    signal,
  })
  if (res.exitCode !== 0) return sizes
  for (const line of res.stdout.split('\n')) {
    const space = line.indexOf(' ')
    if (space <= 0) continue
    const oid = line.slice(0, space)
    const size = Number(line.slice(space + 1))
    if (Number.isSafeInteger(size)) sizes.set(oid, size)
  }
  return sizes
}

/** 读取 Git index 文件字节的摘要，若尚无 index（刚 init 的空仓库）返回固定标记。 */
async function hashIndexFile(gitDir) {
  try {
    const bytes = await readFile(join(gitDir, 'index'))
    return createHash('sha256').update(bytes).digest('hex')
  } catch (error) {
    if (error?.code === 'ENOENT') return 'NO_INDEX'
    throw error
  }
}

/** 判断 Git 报错是否因并发 `index.lock` 引起。 */
const isLockStderr = stderr => /index\.lock|Unable to create '[^']*\.lock'/i.test(stderr ?? '')

const staleMutation = () => Object.assign(new Error('reviewed state changed'), { code: 'stale' })

// 用同一个基准比较真实索引和私有索引。关闭重命名合并才能分别核验源、目标。
const indexChanges = tree => ['diff-index', '--cached', '--ignore-submodules=none', '--no-renames', '--raw', '-z', '--no-abbrev', tree, '--']

function markIndexConflicts(files, paths) {
  const selected = new Map()
  const ancestors = new Map()
  for (const file of files) {
    for (const path of [file.path, file.oldPath]) {
      if (!path) continue
      selected.set(path, file)
      for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) {
        const parent = path.slice(0, i)
        if (!ancestors.has(parent)) ancestors.set(parent, [])
        ancestors.get(parent).push(file)
      }
    }
  }
  for (const path of paths) {
    for (const child of ancestors.get(path) ?? []) child.readOnlyReason ??= 'path-conflict'
    for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) {
      const parent = selected.get(path.slice(0, i))
      if (parent) parent.readOnlyReason ??= 'path-conflict'
    }
  }
}

// Holding Git's index.lock excludes other conforming index writers. All index edits use a
// private copy until their source files, HEAD and the live index have been checked again.
async function withIndexTransaction(git, repo, signal, action) {
  const index = join(repo.gitDir, 'index')
  const lock = index + '.lock'
  const handle = await open(lock, 'wx').catch(error => {
    if (error.code === 'EEXIST') throw Object.assign(new Error('index is locked'), { code: 'locked' })
    throw error
  })
  let scratch
  try {
    await handle.close()
    scratch = await mkdtemp(join(repo.gitDir, 'dwb-review-'))
    const privateIndex = join(scratch, 'index')
    await copyFile(index, privateIndex).catch(error => { if (error.code !== 'ENOENT') throw error })
    const env = { GIT_INDEX_FILE: privateIndex, GIT_DIR: repo.gitDir }
    const run = (args, opts = {}) => git.run(repo.root, args, { signal, ...opts, env: { ...env, ...opts.env } })
    return await action({
      scratch, env, run,
      async publish(paths, checkActive) {
        if (paths) {
          const head = await run(['rev-parse', '--verify', '--quiet', 'HEAD'])
          const tree = head.exitCode === 0 ? head.stdout.trim() : await git.emptyTreeOid(repo.root, signal)
          const allowed = new Set(paths)
          const outside = async env => {
            const result = await git.runDiff(repo.root, indexChanges(tree), { signal, env })
            if (result.exitCode !== 0 || result.truncated) throw staleMutation()
            return JSON.stringify(parseDiffRaw(result.stdout).filter(entry => !allowed.has(entry.path)))
          }
          if (await outside(undefined) !== await outside(env)) throw staleMutation()
        }
        checkActive?.()
        await rename(privateIndex, index)
      },
    })
  } finally {
    try {
      if (scratch) await rm(scratch, { recursive: true, force: true })
    } finally {
      await unlink(lock)
    }
  }
}

// 暂存和逐块回退都需要目标文件及其各级目录的属性，才能沿用预览时的换行规则。
async function prepareWorkingFiles(repo, shadow, paths, diff, tx, signal) {
  const attributes = new Set()
  for (const path of paths) {
    let parent = dirname(path)
    while (true) {
      attributes.add(join(parent, '.gitattributes'))
      if (parent === '.') break
      parent = dirname(parent)
    }
  }
  const selected = new Set(paths)
  const toAdd = []
  for (const path of new Set([...paths, ...attributes])) {
    const { absolutePath } = await assertPathInsideRepo(repo.root, path, { allowEscapingLeafSymlink: !selected.has(path) })
    const src = await lstat(absolutePath).catch(error => { if (error.code !== 'ENOENT') throw error })
    if (!src && !selected.has(path)) continue
    const dest = join(shadow, path)
    if (src) {
      await mkdir(dirname(dest), { recursive: true })
      if (src.isSymbolicLink()) {
        if (!selected.has(path)) continue
        await symlink(await readlink(absolutePath, { encoding: 'buffer' }), dest)
      } else {
        if (!src.isFile()) throw Object.assign(new Error('unsupported working file'), { code: 'bad-path' })
        const file = await open(absolutePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        const out = await open(dest, 'wx', 0o600)
        try {
          const opened = await file.stat()
          if (!opened.isFile() || opened.dev !== src.dev || opened.ino !== src.ino) throw staleMutation()
          await pipeline(file.createReadStream(), out.createWriteStream(), { signal })
          await chmod(dest, opened.mode & 0o7777)
        } finally {
          await Promise.all([file.close(), out.close()])
        }
      }
    }
    if (selected.has(path)) {
      // The private symlink may point to a different location, but Git stages its link text.
      if (await fingerprintWorktreePath(shadow, path, signal) !== diff.worktreeFingerprints.get(path)) throw staleMutation()
      if (src || checked(await tx.run(['ls-files', '-z', '--', path]), 'git ls-files')) toAdd.push(path)
    }
  }
  return toAdd
}

async function stageWorkingFiles(git, repo, paths, diff, tx, signal) {
  const shadow = join(tx.scratch, 'worktree')
  await mkdir(shadow)
  const toAdd = await prepareWorkingFiles(repo, shadow, paths, diff, tx, signal)
  if (!toAdd.length) return false
  checked(await git.run(shadow, ['add', '-f', '-A', '--', ...toAdd], {
    signal, allowFilters: true, env: { ...tx.env, GIT_WORK_TREE: shadow },
  }), 'git add')
  return true
}

async function refreshIndex(tx) {
  // Other working files can legitimately be modified.
  const res = await tx.run(['update-index', '-q', '--refresh'], { allowFilters: true })
  if (res.exitCode !== 0 && res.exitCode !== 1) checked(res, 'git update-index --refresh')
}

function checked(res, what) {
  if (res.exitCode !== 0) throw Object.assign(new Error(`${what} failed: ${res.stderr.trim()}`), {
    code: isLockStderr(res.stderr) ? 'locked' : 'git-failed',
  })
  return res.stdout
}

async function captureIndexState(git, path, maxBytes, tx, signal) {
  const row = checked(await tx.run(['ls-files', '--stage', '-z', '--', path]), 'git ls-files')
  if (!row) return { kind: 'absent' }
  const match = /^(100644|100755|120000) ([0-9a-f]+) 0\t/.exec(row)
  if (!match || row.slice(row.indexOf('\t') + 1, -1) !== path) throw staleMutation()
  const [, mode, oid] = match
  const size = Number(checked(await tx.run(['cat-file', '-s', oid]), 'git cat-file').trim())
  if (size > maxBytes) throw Object.assign(new Error('staged backup exceeds maxBackupBytes'), { code: 'too-large' })
  // The subprocess collector decodes stdout as text. Git writes the raw blob to a private file.
  const name = checked(await git.run(tx.scratch, ['unpack-file', oid], { env: tx.env, signal }), 'git unpack-file').trim()
  if (!/^\.merge_file_[a-zA-Z0-9]+$/.test(name)) throw new Error('unexpected unpack-file result')
  const bytes = await readFile(join(tx.scratch, name))
  let intent = false
  if (size === 0) {
    const detail = checked(await tx.run(['ls-files', '--debug', '-z', '--', path]), 'git ls-files')
    const flags = /flags: ([0-9a-f]+)\s*$/i.exec(detail)
    if (!flags) throw staleMutation()
    intent = Boolean(parseInt(flags[1], 16) & 0x20000000)
  }
  return { kind: 'entry', mode, oid, base64: bytes.toString('base64'), intent }
}

const sameIndexState = (a, b) => a?.kind === b?.kind && (a.kind === 'absent' || (a.oid === b.oid && a.mode === b.mode && Boolean(a.intent) === Boolean(b.intent)))

async function restoreIndexState(tx, path, state) {
  if (state.kind === 'absent') {
    checked(await tx.run(['update-index', '--force-remove', '--', path]), 'git update-index')
    return
  }
  if (state.intent === true) {
    const root = join(tx.scratch, 'intent')
    const file = join(root, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, '', { flag: 'wx', mode: state.mode === '100755' ? 0o700 : 0o600 })
    checked(await tx.run(['add', '-f', '-N', '--', path], { env: { GIT_WORK_TREE: root } }), 'git add -N')
    return
  }
  const blob = join(tx.scratch, 'blob')
  await writeFile(blob, Buffer.from(state.base64, 'base64'), { mode: 0o600 })
  const oid = checked(await tx.run(['hash-object', '-w', '--no-filters', '--', blob]), 'git hash-object').trim()
  // Old backups passed binary data through a UTF-8 collector. Use the original object
  // while it still exists and refuse to substitute bytes with a different object ID.
  if (oid !== state.oid && (await tx.run(['cat-file', '-e', state.oid + '^{blob}'])).exitCode !== 0) throw staleMutation()
  checked(await tx.run(['update-index', '--add', '--cacheinfo', state.mode + ',' + state.oid + ',' + path]), 'git update-index')
}

/**
 * 创建 Git 审阅面板宿主服务。
 * @param {object} deps 依赖注入。
 * @param {object} deps.config 校验后的行配置。
 * @param {object} deps.git Git 执行器（createGitReviewGit）。
 * @param {object} [deps.store] 回退备份存储（默认使用 gitReviewDataDir）。
 * @param {(sessionId: string) => boolean} deps.isRunning 查询会话是否正在运行一轮。
 * @param {(sessionId: string) => Promise<string[] | undefined>} deps.foldersOf 解析会话的文件夹清单。
 * @param {(sessionId: string) => { provider: string, model: string } | undefined} [deps.resolveModel] 读取当前会话选中的模型。
 * @param {(sessionId: string, onDispose: () => Promise<void>) => (() => void)} [deps.bindParentLifetime] 绑定父会话生命周期。
 * @returns {object} 服务实例。
 */
const fail = (status, code, detail) => ({
  ok: false,
  status,
  code,
  ...(detail !== undefined ? { detail } : {}),
})

/** 按顺序（含符号链接依赖延迟）把工作区备份项写回或回滚。 */
async function applyWorktreeEntries(repo, entries, undo, checkActive, publish) {
  const completed = []
  async function apply(entry, reverse) {
    if (entry.kind === 'trashed') {
      return reverse ? restoreFileFromTrash(repo.root, entry) : moveFileToTrash(repo.root, entry)
    }
    const [from, to] = reverse ? [entry.worktreeAfter, entry.worktreeBefore] : [entry.worktreeBefore, entry.worktreeAfter]
    if (!sameFileState(from, to)) await replaceFileState(repo.root, entry.path, from, to, entry.directories)
  }
  async function applyAll(list, reverse, recording = false) {
    let pending = list
    while (pending.length) {
      const waiting = []
      for (const entry of pending) {
        try {
          // 补偿必须能在取消后执行，仍由文件存储逐项核对现状。
          if (recording) checkActive()
          await apply(entry, reverse)
          if (recording) completed.push(entry)
        } catch (error) {
          if (!error.targetMissing) throw error
          waiting.push(entry)
        }
      }
      if (waiting.length === pending.length) throw staleMutation()
      pending = waiting
    }
  }
  try {
    await applyAll(entries, undo, true)
    checkActive()
    await publish()
  } catch (error) {
    try {
      await applyAll(completed.reverse(), !undo)
    } catch (recovery) {
      throw new AggregateError([error, recovery], 'rollback incomplete; original file backups retained')
    }
    throw error
  }
}

/** 核对并准备撤销单条回退记录的每项工作区/暂存区状态，返回是否修改了暂存区。 */
async function verifyAndStageUndoEntries({ git, repo, record, trashDir, undoId, maxBackupBytes, tx, signal }) {
  let indexChanged = false
  for (const entry of record.entries) {
    await assertPathInsideRepo(repo.root, entry.path)
    await verifyWorktreeDirectory(repo.root, entry.path, entry.directories)
    if (entry.kind === 'trashed') {
      await verifyTrashPath(entry, trashDir, undoId)
      if (!entry.fingerprint || await trashFingerprint(entry.trashPath) !== entry.fingerprint) throw staleMutation()
    }
    const state = await captureFileState(repo.root, entry.path, maxBackupBytes)
    if (!sameFileState(state, entry.worktreeAfter ?? { kind: 'absent' })) throw staleMutation()
    if (entry.indexBefore !== undefined) {
      const actual = await captureIndexState(git, entry.path, maxBackupBytes, tx, signal)
      if (!sameIndexState(actual, entry.indexAfter)) throw staleMutation()
      await restoreIndexState(tx, entry.path, entry.indexBefore)
      indexChanged = true
    }
  }
  return indexChanged
}

export function createGitReviewService(deps) {
  const destinationKey = randomBytes(32)
  const { config, git, isRunning, foldersOf } = deps
  const store = deps.store ?? createGitReviewStore(gitReviewDataDir(config))
  const trashDir = gitReviewTrashDir(config)
  const inFlightRepos = new Set()

  function checkRollback(sessionId, signal) {
    signal?.throwIfAborted()
    if (isRunning(sessionId)) throw Object.assign(new Error('session running'), { code: 'running' })
  }

  async function discoverSessionRepos(folders, signal, inspect) {
    const privateDirs = await Promise.all([gitReviewDataDir(config), trashDir].map(path => canonicalPath(path)))
    return discoverRepos(git, folders, signal, repo => {
      if (repo.kind === 'git' && privateDirs.some(dir => isInside(repo.root, dir))) {
        throw Object.assign(new Error('备份目录和废纸篓必须位于被审仓库之外。'), { code: 'bad-path' })
      }
      return inspect ? inspect(repo) : repo
    })
  }

  async function locateRepo(sessionId, repoId, signal) {
    const folders = await foldersOf(sessionId)
    if (folders === undefined) return fail(404, 'not-found')
    const repos = await discoverSessionRepos(folders, signal)
    const repo = repos.find(item => item.id === repoId)
    if (!repo) return fail(404, 'not-found')
    if (repo.kind === 'not-git') return fail(409, 'not-git')
    if (repo.kind !== 'git') return fail(repo.error === 'bad-path' ? 400 : 409, repo.error)
    return { ok: true, repo }
  }

  /** 同一个仓库同时只做一个写操作，并发进入时直接拒绝返回 `busy`。 */
  async function withRepoLock(repo, fn) {
    if (inFlightRepos.has(repo.root)) {
      return fail(409, 'busy')
    }
    inFlightRepos.add(repo.root)
    try {
      return await fn()
    } finally {
      inFlightRepos.delete(repo.root)
    }
  }

  const stagedPaths = tree => ['diff-index', '--cached', '--ita-invisible-in-index', '--ignore-submodules=none',
    '--no-renames', '--raw', '-z', '--no-abbrev', tree, '--']

  /**
   * 内部差异计算（同时返回供写操作使用的一手内部 hunk / raw 字段与 version 摘要）。
   */
  async function computeDiffInternal({ sessionId, repo: repoId, scope, base, from, to, includeUncommitted }, signal, env) {
    if (!['unstaged', 'staged', 'uncommitted', 'branch'].includes(scope)) {
      return fail(400, 'bad-request')
    }
    const located = await locateRepo(sessionId, repoId, signal)
    if (!located.ok) return located
    const { repo } = located
    const statusInfo = await inspectRepoStatus(git, repo, signal)
    const headRes = await git.run(repo.root, ['rev-parse', '--verify', '--quiet', 'HEAD'], { signal })
    const headOid = headRes.exitCode === 0 ? headRes.stdout.trim() : null

    const unmergedSet = new Set(statusInfo._internal.unmergedPaths)
    let rawArgs = null
    let diffArgs = null
    let includeUntracked = false
    let resolvedBaseName
    let readsWorktree = false
    let readsIndex = false
    let branchKey = ''

    if (scope === 'unstaged') {
      rawArgs = ['diff-files', '--raw', '-z', '--no-abbrev']
      diffArgs = ['diff-files', '-p', '--unified=3', '--no-color', '--src-prefix=a/', '--dst-prefix=b/']
      includeUntracked = true
      readsWorktree = true
      readsIndex = true
    } else if (scope === 'staged') {
      const fromTree = headOid ?? await git.emptyTreeOid(repo.root, signal)
      rawArgs = ['diff-index', '--cached', '--ita-invisible-in-index', '-M', '--raw', '-z', '--no-abbrev', fromTree]
      diffArgs = ['diff-index', '--cached', '--ita-invisible-in-index', '-M', '-p', '--unified=3', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', fromTree]
      readsIndex = true
    } else if (scope === 'uncommitted') {
      const fromTree = headOid ?? await git.emptyTreeOid(repo.root, signal)
      rawArgs = ['diff', '--raw', '-M', '-z', '--no-abbrev', fromTree, '--']
      diffArgs = ['diff', '-M', '--unified=3', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', fromTree, '--']
      includeUntracked = true
      readsWorktree = true
      readsIndex = true
    } else {
      const resolvedBase = await resolveBaseRef(git, repo, base, signal)
      resolvedBaseName = resolvedBase?.name ?? null
      if (headOid === null && !from && !to) {
        if (!includeUncommitted) {
          const indexDigest = await hashIndexFile(repo.gitDir)
          const version = createHash('sha256')
            .update(JSON.stringify(['branch', 'EMPTY', resolvedBaseName, indexDigest, statusInfo._internal.statusRaw]))
            .digest('hex')
          return {
            ok: true,
            repo,
            statusInfo,
            headOid,
            scope,
            version,
            ...(resolvedBaseName !== null ? { base: resolvedBaseName } : {}),
            internalFiles: [],
            files: [],
            totals: { files: 0, added: 0, deleted: 0 },
          }
        }
        const fromTree = await git.emptyTreeOid(repo.root, signal)
        rawArgs = ['diff', '--raw', '-M', '-z', '--no-abbrev', fromTree, '--']
        diffArgs = ['diff', '-M', '--unified=3', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', fromTree, '--']
        includeUntracked = true
        readsWorktree = true
        readsIndex = true
        branchKey = `${fromTree}:WORKTREE`
      } else if (from || to) {
        if (!resolvedBase || !headOid) return fail(404, 'not-found')
        const range = await resolveCommitRange(git, repo, { from, to, base: resolvedBase.ref, head: headOid }, signal)
        if (!range.ok) return range
        rawArgs = ['diff', '--raw', '-M', '-z', '--no-abbrev', range.fromParent, range.to, '--']
        diffArgs = ['diff', '-M', '--unified=3', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', range.fromParent, range.to, '--']
        branchKey = `${range.fromParent}:${range.to}`
      } else {
        if (resolvedBase === null) return fail(404, 'not-found')
        const mb = await git.run(repo.root, ['merge-base', resolvedBase.ref, 'HEAD'], { signal })
        const mergeBase = mb.exitCode === 0 ? mb.stdout.trim() : await git.emptyTreeOid(repo.root, signal)
        if (includeUncommitted) {
          rawArgs = ['diff', '--raw', '-M', '-z', '--no-abbrev', mergeBase, '--']
          diffArgs = ['diff', '-M', '--unified=3', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', mergeBase, '--']
          includeUntracked = true
          readsWorktree = true
          readsIndex = true
          branchKey = `${resolvedBase.name}:${mergeBase}:WORKTREE`
        } else {
          rawArgs = ['diff', '--raw', '-M', '-z', '--no-abbrev', mergeBase, 'HEAD', '--']
          diffArgs = ['diff', '-M', '--unified=3', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', mergeBase, 'HEAD', '--']
          branchKey = `${resolvedBase.name}:${mergeBase}:${headOid}`
        }
      }
    }

    // 展示遵循仓库的子模块忽略规则，确认必须覆盖相对 HEAD 的全部暂存路径、模式和对象号。
    // 只读原始差异，保留无关工作区编辑和索引时间戳不影响确认的行为。
    let stagedChanges = ''
    if (scope === 'staged') {
      const all = await git.runDiff(repo.root, stagedPaths(rawArgs.at(-1)), { signal, env })
      if (all.truncated) return fail(409, 'too-large')
      if (all.exitCode !== 0) return fail(409, 'stale')
      stagedChanges = all.stdout
    }
    let rawRes = await git.runDiff(repo.root, rawArgs, { signal, env })
    if (rawRes.exitCode !== 0) {
      throw new Error(`git diff --raw failed: ${rawRes.stderr.trim()}`)
    }
    if (rawRes.truncated) {
      return fail(409, 'too-large')
    }

    let comparisonTree
    let restoredPaths = []
    const untrackedPaths = new Set(statusInfo._internal.untrackedPaths)
    if (includeUntracked && scope !== 'unstaged' && untrackedPaths.size > 0) {
      comparisonTree = rawArgs.at(-2)
      restoredPaths = parseDiffRaw(rawRes.stdout)
        .flatMap(entry => entry.oldPath ?? (entry.status === 'deleted' ? entry.path : []))
        .filter(path => untrackedPaths.has(path))
      if (restoredPaths.length) {
        rawRes = await runComparisonDiff(git, repo, comparisonTree, restoredPaths, rawArgs, { signal })
        if (rawRes.exitCode !== 0) throw new Error('could not compare recreated files')
        if (rawRes.truncated) return fail(409, 'too-large')
        for (const path of restoredPaths) untrackedPaths.delete(path)
      }
    }
    const entries = parseDiffRaw(rawRes.stdout)
    // 分支差异可能包含当前工作区状态中没有的子模块。
    const submoduleVisible = statusInfo._internal.submoduleVisible
      ?? (entries.some(isGitlink) ? await submoduleVisibility(git, repo.root, signal) : undefined)
    const rawEntries = entries
      .filter(entry => !isGitlink(entry) || submoduleVisible(entry.path))
      // diff-files 也列出索引时间戳过期的文件，status 已比较过内容和模式。
      .filter(entry => scope !== 'unstaged' || statusInfo._internal.unstagedPaths.has(entry.path))
      .filter(entry => !unmergedSet.has(entry.path) && !(entry.oldPath && unmergedSet.has(entry.oldPath)))

    const blobOids = rawEntries.flatMap(entry => [entry.oldSha, entry.newSha])
    const blobSizes = await queryBlobSizes(git, repo.root, blobOids, signal)
    const eligibleEntries = []
    const tooLargePaths = new Set()
    const worktreeFingerprints = new Map()

    const verify = createPathVerifier(repo.root)
    await readInBatches(rawEntries, signal, async entry => {
      let current, oldFingerprint
      if (readsWorktree) {
        try {
          current = await inspectWorktreeFile(repo.root, entry.path, signal, { verify })
          if (entry.oldPath) oldFingerprint = await fingerprintWorktreePath(repo.root, entry.oldPath, signal, { verify })
          // 删除或改名后仍留在原处的忽略文件不在差异中，不能用它暂存或用 HEAD 覆盖它。
          const removed = entry.oldPath ? oldFingerprint : entry.status === 'deleted' ? current.fingerprint : undefined
          if (scope === 'uncommitted' && removed && /^(file|link):/.test(removed)) {
            entry.readOnlyReason = 'hidden-copy'
          }
        } catch (error) {
          if (error.code !== 'bad-path') throw error
          if (entry.status === 'deleted' && error.parentIsFile) {
            entry.readOnlyReason = 'parent-file'
            current = { fingerprint: 'absent' }
          } else {
            entry.unavailable = true
          }
        }
      }
      if (scope === 'staged') {
        // 暂存补丁仍可查看和提交，取消暂存时却需要通过工作区的路径检查。
        for (const path of [entry.path, entry.oldPath]) {
          if (!path?.includes('/')) continue
          signal?.throwIfAborted()
          try { await verify(path) }
          catch (error) {
            if (error.parentIsFile) entry.readOnlyReason = 'parent-file'
            else if (error.code !== 'bad-path') throw error
          }
        }
      }
      return { current, oldFingerprint }
    }, (entry, { current, oldFingerprint }) => {
      if (current) worktreeFingerprints.set(entry.path, current.fingerprint)
      if (oldFingerprint) worktreeFingerprints.set(entry.oldPath, oldFingerprint)
      if (entry.unavailable) return
      const oldSize = blobSizes.get(entry.oldSha) ?? 0
      const newSize = current?.size ?? blobSizes.get(entry.newSha) ?? 0
      if (oldSize > config.maxFileBytes || newSize > config.maxFileBytes) {
        tooLargePaths.add(entry.path)
      } else {
        eligibleEntries.push(entry)
      }
    })

    const parsedByPath = new Map()
    let unifiedOutput = ''
    let diffTruncated = false
    if (eligibleEntries.length > 0) {
      const paths = [...new Set(eligibleEntries.flatMap(e => (e.oldPath ? [e.oldPath, e.path] : [e.path])))]
      const sep = diffArgs.at(-1) === '--' ? [] : ['--']
      const patchRes = await runComparisonDiff(git, repo, comparisonTree, restoredPaths, [...diffArgs, ...sep, ...paths], {
        signal, env,
        maxBytes: config.maxDiffBytes,
      })
      if (patchRes.exitCode !== 0) {
        throw new Error(`git diff failed: ${patchRes.stderr.trim()}`)
      }
      unifiedOutput = patchRes.stdout
      diffTruncated = patchRes.truncated
      const safeText = diffTruncated
        ? unifiedOutput.slice(0, Math.max(0, unifiedOutput.lastIndexOf('\ndiff --git ')))
        : unifiedOutput
      for (const parsedFile of parseUnifiedDiff(safeText, eligibleEntries)) {
        if (!parsedFile.path) continue
        const previous = parsedByPath.get(parsedFile.path)
        if (!previous) parsedByPath.set(parsedFile.path, parsedFile)
        else {
          previous.incomplete ||= parsedFile.incomplete
          previous.paired = true
          previous.binary ||= parsedFile.binary
          previous.newMode = parsedFile.newMode
          for (const hunk of parsedFile.hunks) previous.hunks.push({ ...hunk, id: 'h' + previous.hunks.length })
        }
      }
    }

    const internalFiles = []
    for (const entry of rawEntries) {
      if (tooLargePaths.has(entry.path)) {
        internalFiles.push({ ...entry, binary: false, tooLarge: true, hunks: [] })
        continue
      }
      const parsed = parsedByPath.get(entry.path)
      if (parsed?.incomplete || (diffTruncated && (!parsed || (entry.typeChanged && !parsed.paired)))) {
        internalFiles.push({ ...entry, binary: false, tooLarge: true, hunks: [] })
        continue
      }
      internalFiles.push({
        ...entry,
        binary: Boolean(parsed?.binary),
        tooLarge: false,
        hunks: parsed?.hunks ?? [],
        ...(parsed?.oldMode ? { oldMode: parsed.oldMode } : {}),
        ...(parsed?.newMode ? { newMode: parsed.newMode } : {}),
      })
    }

    if (readsWorktree) {
      for (const conflictPath of statusInfo._internal.unmergedPaths) {
        internalFiles.push({
          path: conflictPath,
          status: 'conflict',
          binary: false,
          tooLarge: false,
          hunks: [],
        })
      }
    }

    let remainingBytes = Math.max(0, config.maxDiffBytes - Buffer.byteLength(unifiedOutput))
    if (includeUntracked) {
      const paths = [...untrackedPaths].filter(path => !unmergedSet.has(path) && !path.endsWith('/'))
      const previewBytes = () => Math.min(config.maxFileBytes, remainingBytes)
      await readInBatches(paths, signal, path => inspectWorktreeFile(repo.root, path, signal, {
        verify, previewBytes: previewBytes(),
      }), (relPath, state) => {
        const { file, fingerprint, size } = buildUntrackedFileDiff(relPath, previewBytes(), state)
        if (file.hunks.length) remainingBytes -= size
        internalFiles.push(file)
        worktreeFingerprints.set(relPath, fingerprint)
      })
    }

    // Git 写入父路径会同时移除索引中的子路径，反方向同样不能按单项处理。
    if (['unstaged', 'uncommitted', 'staged'].includes(scope)) {
      markIndexConflicts(internalFiles, internalFiles.map(file => file.path))
      // HEAD 与工作树的比较看不见仅暂存、后来从工作树移走的路径。
      if (scope === 'uncommitted' && internalFiles.length) {
        const base = headOid ?? await git.emptyTreeOid(repo.root, signal)
        const indexed = await git.runDiff(repo.root, indexChanges(base), { signal })
        if (indexed.truncated) return fail(409, 'too-large')
        if (indexed.exitCode !== 0) return fail(409, 'stale')
        markIndexConflicts(internalFiles, parseDiffRaw(indexed.stdout).filter(entry => entry.status !== 'deleted').map(entry => entry.path))
      }
    }
    internalFiles.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

    const versionHash = createHash('sha256')
    const directories = new Map()
    if (readsWorktree || scope === 'staged') {
      // 工作树和索引可能使用不同的属性。任一侧需要内容转换时，原文补丁不能跨两侧使用。
      const paths = [...new Set(internalFiles.flatMap(file => file.oldPath ? [file.oldPath, file.path] : [file.path]))]
      if (readsWorktree) {
        const parents = new Map()
        for (const path of paths) {
          const parent = dirname(path)
          if (!parents.has(parent)) parents.set(parent, path)
        }
        await readInBatches([...parents], signal,
          ([, path]) => reviewDirectories(repo.root, join(repo.root, path)).catch(() => null),
          ([parent], state) => directories.set(parent, state))
        versionHash.update(JSON.stringify([...directories]))
      }
      const query = (args, options) => git.run(repo.root, args, { ...options, env, signal })
      const filtered = await contentFilterPaths(paths, query)
      const indexed = await contentFilterPaths(paths.filter(path => !filtered.has(path)), query, true)
      for (const path of indexed) filtered.add(path)
      for (const file of internalFiles) {
        if (filtered.has(file.path) || filtered.has(file.oldPath)) {
          file.contentFilter = true
          versionHash.update(file.path + '\0')
        }
      }
    }
    versionHash.update(JSON.stringify([
      scope,
      headOid ?? 'UNBORN',
      branchKey,
      scope === 'staged' ? stagedChanges : readsIndex ? await hashIndexFile(repo.gitDir) : '',
      readsWorktree ? statusInfo._internal.statusRaw : '',
      rawRes.stdout,
      [...worktreeFingerprints],
    ]))
    versionHash.update('\0')
    versionHash.update(unifiedOutput)
    const version = versionHash.digest('hex')

    const files = internalFiles.map(stripInternalFields)
    const totals = files.reduce(
      (acc, file) => {
        acc.files++
        acc.added += file.added
        acc.deleted += file.deleted
        return acc
      },
      { files: 0, added: 0, deleted: 0 },
    )

    return {
      ok: true,
      repo,
      statusInfo,
      headOid,
      scope,
      version,
      ...(resolvedBaseName !== undefined && resolvedBaseName !== null ? { base: resolvedBaseName } : {}),
      internalFiles, stagedChanges,
      worktreeFingerprints, directories,
      files,
      totals,
    }
  }

  /** 将写操作封装在仓库锁与版本核对之中。 */
  async function runGuardedMutation({ sessionId, repo: repoId, scope, version, path, hunk, requireIdle = false }, execute, signal) {
    if (typeof version !== 'string' || version.length === 0) return fail(400, 'bad-request')
    if (requireIdle && isRunning(sessionId)) return fail(409, 'running')
    const located = await locateRepo(sessionId, repoId, signal)
    if (!located.ok) return located
    const { repo } = located

    if (path !== undefined) {
      try {
        await assertPathInsideRepo(repo.root, path)
      } catch {
        return fail(400, 'bad-request')
      }
    }

    return withRepoLock(repo, async () => {
      if (requireIdle && isRunning(sessionId)) return fail(409, 'running')
      if (await git.isIndexLocked(repo.gitDir)) {
        return fail(409, 'locked', '另一个 Git 操作正在进行，稍后重试。')
      }
      const diff = await computeDiffInternal({ sessionId, repo: repoId, scope }, signal)
      if (!diff.ok) return diff
      if (diff.version !== version) return fail(409, 'stale')

      let file = null
      let hunkObj = null
      if (path === undefined) {
        if (diff.statusInfo.conflicts > 0) return fail(409, 'conflict')
      } else {
        file = diff.internalFiles.find(item => item.path === path)
        if (!file) return fail(404, 'not-found')
        if (file.status === 'conflict') return fail(409, 'conflict')
        if (hunk !== undefined) {
          if (file.contentFilter) return fail(409, 'whole-file-only')
          if (file.typeChanged) return fail(400, 'bad-request')
          if (file.binary || file.tooLarge) return fail(409, 'too-large')
          hunkObj = file.hunks.find(item => item.id === hunk)
          if (!hunkObj) return fail(404, 'not-found')
        }
      }
      const files = file ? [file] : diff.internalFiles
      if (files.some(item => item.readOnlyReason)) return fail(400, 'bad-request')
      const paths = [...new Set(files.flatMap(item => item.oldPath ? [item.oldPath, item.path] : [item.path]))]
      const verify = async () => {
        const now = await computeDiffInternal({ sessionId, repo: repoId, scope }, signal)
        if (!now.ok || now.repo.root !== repo.root || now.version !== version) throw staleMutation()
        if (requireIdle) checkRollback(sessionId, signal)
        else signal?.throwIfAborted()
      }
      try {
        await readInBatches(paths, signal, createPathVerifier(repo.root))
        return await withIndexTransaction(git, repo, signal, tx => execute({ repo, diff, file, hunkObj, files, paths, verify, tx }))
      } catch (error) {
        if (error.code === 'bad-path') return fail(400, 'bad-request')
        if (['locked', 'stale', 'too-large', 'running'].includes(error.code)) return fail(409, error.code)
        throw error
      }
    })
  }

  return {
    async status(sessionId, signal) {
      const folders = await foldersOf(sessionId)
      if (folders === undefined) return fail(404, 'not-found')
      const repos = await discoverSessionRepos(folders, signal, async repo => {
        const { _internal: _, ...info } = await inspectRepoStatus(git, repo, signal)
        const push = info.kind === 'git' && !info.detached && info.branch
          ? await resolvePushTarget(repo.root, info.branch, signal)
          : null
        return { ...info, pushTarget: push?.ok ? push.target : null }
      })
      return { ok: true, running: Boolean(isRunning(sessionId)), repos }
    },

    async diff(params, signal) {
      const result = await computeDiffInternal(params, signal)
      if (!result.ok) return result
      return {
        ok: true,
        scope: result.scope,
        version: result.version,
        ...(result.base !== undefined ? { base: result.base } : {}),
        files: result.files,
        totals: result.totals,
      }
    },

    async branches(sessionId, repoId, signal) {
      const located = await locateRepo(sessionId, repoId, signal)
      if (!located.ok) return located
      return { ok: true, ...(await listBranches(git, located.repo, signal)) }
    },

    async commits(sessionId, repoId, base, signal) {
      const located = await locateRepo(sessionId, repoId, signal)
      if (!located.ok) return located
      return listCommits(git, located.repo, base, config.maxCommits, signal)
    },

    /**
     * 暂存整个范围、单个文件或单块差异；会话进行中允许暂存。
     */
    async stage({ sessionId, repo, scope, version, path, hunk }, signal) {
      if (!['unstaged', 'uncommitted'].includes(scope)) return fail(400, 'bad-request')
      if (scope === 'uncommitted' && (path === undefined || hunk !== undefined)) return fail(400, 'bad-request')
      if (path === undefined && hunk !== undefined) return fail(400, 'bad-request')

      return runGuardedMutation({ sessionId, repo, scope, version, path, hunk }, async ({ repo: target, diff, file, hunkObj, paths, verify, tx }) => {
        if (paths.length === 0) return { ok: true }
        if (hunkObj && file.status !== 'untracked') {
          checked(await tx.run(['apply', '--cached', '-'], { stdin: buildSingleHunkPatch(file, hunkObj) }), 'git apply --cached')
        } else {
          if (!await stageWorkingFiles(git, target, paths, diff, tx, signal)) return { ok: true }
          await refreshIndex(tx)
        }
        await verify()
        await tx.publish(paths)
        return { ok: true }
      }, signal)
    },

    /**
     * 取消暂存整个范围、单个文件或单块差异；会话进行中允许取消暂存。
     */
    async unstage({ sessionId, repo, scope, version, path, hunk }, signal) {
      if (scope !== 'staged') return fail(400, 'bad-request')
      if (path === undefined && hunk !== undefined) return fail(400, 'bad-request')

      return runGuardedMutation({ sessionId, repo, scope, version, path, hunk }, async ({ diff, file, hunkObj, paths, verify, tx }) => {
        if (paths.length === 0) return { ok: true }
        if (hunkObj) {
          checked(await tx.run(['apply', '--cached', '--reverse', '-'], { stdin: buildSingleHunkPatch(file, hunkObj, true) }), 'git apply --cached --reverse')
        } else if (diff.headOid) {
          checked(await tx.run(['reset', '-q', diff.headOid, '--', ...paths]), 'git reset')
        } else {
          checked(await tx.run(['update-index', '--force-remove', '--', ...paths]), 'git update-index')
        }
        await verify()
        await tx.publish(paths)
        return { ok: true }
      }, signal)
    },

    /**
     * 回退整个范围、单个文件或单块差异；会话进行中拒绝。
     * 回退前把完整文件内容和权限位存进独立备份目录；未跟踪文件移入废纸篓。
     */
    async revert({ sessionId, repo, scope, version, path, hunk }, signal) {
      if (!['unstaged', 'uncommitted'].includes(scope)) return fail(400, 'bad-request')
      if (scope === 'uncommitted' && (path === undefined || hunk !== undefined)) return fail(400, 'bad-request')
      if (path === undefined && hunk !== undefined) return fail(400, 'bad-request')

      return runGuardedMutation({ sessionId, repo, scope, version, path, hunk, requireIdle: true }, async ({ repo: target, diff, file, hunkObj, files, paths, verify, tx }) => {
        if (!paths.length) return fail(404, 'not-found')
        const undoId = randomUUID()
        const entries = []
        const shadow = join(tx.scratch, 'worktree')
        await mkdir(shadow)
        const tracked = []
        const untracked = new Set(files.filter(f => f.status === 'untracked').map(f => f.path))
        for (const p of paths) {
          const directories = diff.directories.get(dirname(p))
          if (!directories || directories.repository?.dir !== target.root) throw staleMutation()
          if (untracked.has(p)) {
            const fingerprint = await trashFingerprint(join(target.root, p))
            if (fingerprint !== diff.worktreeFingerprints.get(p)) throw staleMutation()
            entries.push({
              kind: 'trashed', path: p, directories, trashPath: await trashPathFor(target.root, p, trashDir, undoId),
              fingerprint,
            })
            continue
          }
          const entry = { kind: 'file-revert', path: p, directories, worktreeBefore: await captureFileState(target.root, p, config.maxBackupBytes) }
          if (capturedFingerprint(entry.worktreeBefore) !== diff.worktreeFingerprints.get(p)) throw staleMutation()
          if (scope === 'uncommitted') entry.indexBefore = await captureIndexState(git, p, config.maxBackupBytes, tx, signal)
          entries.push(entry)
          tracked.push(entry)
        }
        if (hunkObj && tracked.length) {
          await prepareWorkingFiles(target, shadow, [tracked[0].path], diff, tx, signal)
          checked(await git.run(shadow, ['apply', '--reverse', '-'], {
            env: { ...tx.env, GIT_WORK_TREE: shadow }, signal, stdin: buildSingleHunkPatch(file, hunkObj, true),
          }), 'git apply --reverse')
        } else if (tracked.length) {
          if (scope === 'uncommitted') {
            const args = diff.headOid
              ? ['reset', '-q', diff.headOid, '--', ...tracked.map(e => e.path)]
              : ['update-index', '--force-remove', '--', ...tracked.map(e => e.path)]
            checked(await tx.run(args), 'git reset index')
          }
          const checkout = []
          for (const entry of tracked) {
            if (scope === 'uncommitted') entry.indexAfter = await captureIndexState(git, entry.path, config.maxBackupBytes, tx, signal)
            if (entry.indexAfter?.kind !== 'absent') checkout.push(entry.path)
          }
          if (checkout.length) checked(await tx.run(['checkout-index', '--prefix=' + shadow + '/', '--', ...checkout], { allowFilters: true }), 'git checkout-index')
        }
        for (const entry of tracked) {
          entry.worktreeAfter = await captureFileState(shadow, entry.path, config.maxBackupBytes, { privateCopy: true })
          if (entry.worktreeBefore.kind === 'file' && entry.worktreeAfter.kind === 'file') {
            if (hunkObj && !preservesUnselectedBytes(entry.worktreeBefore, entry.worktreeAfter, hunkObj)) {
              return fail(409, 'whole-file-only')
            }
            const before = entry.worktreeBefore.mode, after = entry.worktreeAfter.mode
            // Git 只跟踪所有者的执行位。内容回退保留原权限，恢复可执行时不额外授权给组或其他人。
            entry.worktreeAfter.mode = (before & 0o677) | (after & 0o100)
          }
        }
        await store.save({ kind: 'git-review-revert', undoId, sessionId, repoId: target.id, repoRoot: target.root, scope, entries })
        try {
          await verify()
          const check = () => checkRollback(sessionId, signal)
          await applyWorktreeEntries(target, entries, false, check, async () => {
            if (scope === 'uncommitted' && tracked.length) {
              await refreshIndex(tx)
              await tx.publish(paths, check)
            }
          })
        } catch (error) {
          // A failed compensation keeps the record and any displaced file for recovery.
          if (!(error instanceof AggregateError)) await store.remove(undoId)
          throw error
        }
        return { ok: true, undoId }
      }, signal)
    },

    /**
     * 撤销上一次回退：核对工作区（及 uncommitted 的暂存区）仍为回退后一模一样的字节与权限位，
     * 全部核对通过才恢复，并删除备份记录。
     */
    async undo({ sessionId, repo: repoId, undoId }, signal) {
      if (isRunning(sessionId)) return fail(409, 'running')
      const located = await locateRepo(sessionId, repoId, signal)
      if (!located.ok) return located
      const { repo } = located
      return withRepoLock(repo, async () => {
        const record = await store.load(undoId)
        if (!record || record.sessionId !== sessionId || record.repoId !== repo.id || record.repoRoot !== repo.root) return fail(404, 'not-found')
        try {
          return await withIndexTransaction(git, repo, signal, async tx => {
            const indexChanged = await verifyAndStageUndoEntries({
              git, repo, record, trashDir, undoId, maxBackupBytes: config.maxBackupBytes, tx, signal,
            })
            const check = () => checkRollback(sessionId, signal)
            await applyWorktreeEntries(repo, record.entries, true, check, () => {
              if (indexChanged) return tx.publish(record.entries.map(entry => entry.path), check)
            })
            await store.remove(undoId)
            return { ok: true }
          })
        } catch (error) {
          if (error.code === 'bad-path') return fail(400, 'bad-request')
          if (error.code === 'locked' || error.code === 'running') return fail(409, error.code)
          if (['ENOENT', 'too-large', 'stale'].includes(error.code)) return fail(409, 'stale')
          throw error
        }
      })
    },

    /**
     * 提交已暂存改动（照常跑仓库自己的钩子），勾选 push 时随后执行不强推的推送。
     */
    async commit({ sessionId, repo: repoId, message, expected, push: shouldPush = false }, signal) {
      if (typeof message !== 'string' || message.trim() === '' || message.includes('\0')) {
        return fail(400, 'bad-request')
      }
      if (typeof shouldPush !== 'boolean') {
        return fail(400, 'bad-request')
      }
      const located = await locateRepo(sessionId, repoId, signal)
      if (!located.ok) return located
      const { repo } = located

      return withRepoLock(repo, async () => {
        const statusInfo = await inspectRepoStatus(git, repo, signal)
        if (statusInfo.detached) return fail(409, 'detached')
        if (statusInfo.conflicts > 0) return fail(409, 'conflict')
        if (await git.isIndexLocked(repo.gitDir)) {
          return fail(409, 'locked', '另一个 Git 操作正在进行，稍后重试。')
        }
        if (statusInfo.counts.staged === 0) return fail(409, 'no-staged')

        let diff, tree
        try {
          const failure = await withIndexTransaction(git, repo, signal, async tx => {
            const original = await hashIndexFile(repo.gitDir)
            diff = await computeDiffInternal({ sessionId, repo: repoId, scope: 'staged' }, signal)
            if (!diff.ok) return diff
            if (diff.repo.root !== repo.root || diff.version !== expected?.version || diff.statusInfo.head !== expected.head
              || diff.statusInfo.branch !== expected.branch) return fail(409, 'stale')
            if (shouldPush) {
              const target = await resolvePushTarget(repo.root, expected.branch, signal)
              if (!target.ok || !samePushTarget(target.target, expected.pushTarget)) return fail(409, 'stale')
            }
            tree = await tx.run(['write-tree'])
            if (tree.exitCode !== 0 || original !== await hashIndexFile(repo.gitDir)) return fail(409, 'stale')
            const commitRes = await git.runCommit(repo.root, message, { signal, indexFile: tx.env.GIT_INDEX_FILE })
            if (commitRes.exitCode !== 0) {
              const combined = [commitRes.stdout, commitRes.stderr].filter(Boolean).join('\n')
              if (isLockStderr(combined)) return fail(409, 'locked', '另一个 Git 操作正在进行，稍后重试。')
              if (/nothing to commit/i.test(combined)) return fail(409, 'no-staged')
              // Git 不区分钩子拒绝和其他提交错误，保留诊断，不推测原因。
              return fail(409, 'commit-failed', tailLines(combined, 20))
            }
            // 钩子可以更新私有索引。只在原索引未被替换时发布。
            if (original === await hashIndexFile(repo.gitDir)) await tx.publish()
          })
          if (failure) return failure
        } catch (error) {
          if (error.code === 'locked') return fail(409, 'locked')
          throw error
        }
        const sha = (await git.run(repo.root, ['rev-parse', 'HEAD'], { signal })).stdout.trim()
        if (!shouldPush) return { ok: true, sha }

        const afterStatus = await inspectRepoStatus(git, repo, signal)
        const committed = await git.run(repo.root, ['log', '-1', '--format=%H %T %P', 'HEAD'], { signal })
        const [current, treeId, parent] = committed.stdout.trim().split(' ')
        if (committed.exitCode !== 0 || current !== sha || treeId !== tree.stdout.trim()
          || (parent ?? null) !== diff.headOid || afterStatus.branch !== expected.branch) {
          return { ok: true, sha, pushed: false, pushError: 'stale' }
        }
        const pushRes = await executePush(repo, afterStatus, signal, { ...expected, sha })
        if (pushRes.ok) return { ok: true, sha, pushed: true }
        return { ok: true, sha, pushed: false, pushError: pushRes.code }
      })
    },

    /**
     * 推送当前分支：已有上游推到上游，没有上游按 pushRemote / pushDefault / 唯一远程 / origin 推并设上游；永不强推。
     */
    async push({ sessionId, repo: repoId, expected }, signal) {
      const located = await locateRepo(sessionId, repoId, signal)
      if (!located.ok) return located
      const { repo } = located
      return withRepoLock(repo, async () => {
        const statusInfo = await inspectRepoStatus(git, repo, signal)
        if (!expected || expected.branch !== statusInfo.branch || expected.sha !== statusInfo.headOid) return fail(409, 'stale')
        return executePush(repo, statusInfo, signal, expected)
      })
    },

    /**
     * 在当前提交（常为游离 HEAD）或空仓库上新建分支并切到该分支；用 `git check-ref-format --branch` 校验名字。
     */
    async createBranch({ sessionId, repo: repoId, name, expected }, signal) {
      if (
        typeof name !== 'string'
        || name.trim() !== name
        || name === ''
        || /[\x00-\x1f\x7f]/.test(name)
        || name.startsWith('-')
        || name === 'HEAD'
        || name === '@'
      ) {
        return fail(400, 'invalid-branch-name')
      }
      const located = await locateRepo(sessionId, repoId, signal)
      if (!located.ok) return located
      const { repo } = located

      return withRepoLock(repo, async () => {
        const fmtRes = await git.run(repo.root, ['check-ref-format', '--branch', name], { signal })
        if (fmtRes.exitCode !== 0 || fmtRes.stdout.trim() !== name) return fail(400, 'invalid-branch-name')
        const branch = fmtRes.stdout.trim()
        if (await git.isIndexLocked(repo.gitDir)) {
          return fail(409, 'locked', '另一个 Git 操作正在进行，稍后重试。')
        }
        const existsRes = await git.run(repo.root, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { signal })
        if (existsRes.exitCode === 0) return fail(409, 'conflict', '分支已存在')

        const current = await inspectRepoStatus(git, repo, signal)
        if (!expected || expected.headOid !== current.headOid || expected.branch !== current.branch
          || expected.detached !== current.detached) return fail(409, 'stale')
        if (current.headOid !== null) {
          const sw = await git.run(repo.root, ['switch', '-c', branch, current.headOid], { signal })
          if (sw.exitCode !== 0) {
            if (isLockStderr(sw.stderr)) return fail(409, 'locked', '另一个 Git 操作正在进行，稍后重试。')
            return fail(409, 'branch-failed')
          }
        } else {
          const sym = await git.run(repo.root, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`], { signal })
          if (sym.exitCode !== 0) return fail(409, isLockStderr(sym.stderr) ? 'locked' : 'branch-failed')
        }
        return { ok: true, branch }
      })
    },

    /** 启动独立只读提交信息生成作业，立刻返回 requestId。 */
    async generateMessage({ sessionId, repo: repoId, version }, signal) {
      const cm = deps.commitMessageManager
      if (!cm || cm.closed) return fail(409, 'not-found', 'commit-message generator unavailable')
      const located = await locateRepo(sessionId, repoId, signal)
      if (!located.ok) return located
      const { repo } = located

      const selected = deps.resolveModel?.(sessionId)
      const effectiveModel = config.commitModel && selected?.provider
        ? { ...selected, model: config.commitModel }
        : selected
      if (!effectiveModel?.provider || !effectiveModel?.model) {
        return fail(409, 'not-found', 'no-model')
      }

      const prepared = await withIndexCopy(repo, async env => {
        const diff = await computeDiffInternal({ sessionId, repo: repoId, scope: 'staged' }, signal, env)
        if (!diff.ok) return diff
        if (diff.statusInfo.conflicts > 0) return fail(409, 'conflict')
        if (diff.version !== version) return fail(409, 'stale')
        if (diff.statusInfo.counts.staged === 0) return fail(409, 'no-staged')
        const { headOid, stagedChanges } = diff
        const prompt = await readCommitMessagePrompt(git, repo.root, config, signal, { env, headOid })
        return { ok: true, prompt, stagedChanges, headOid }
      })
      if (!prepared.ok) return prepared
      const { prompt, headOid, stagedChanges } = prepared
      // 生成素材期间可能另有暂存。只比较提交号和暂存项，忽略无关的工作区编辑。
      signal?.throwIfAborted()
      const head = await git.run(repo.root, ['rev-parse', '--verify', '--quiet', 'HEAD'], { signal })
      if ((head.exitCode === 0 ? head.stdout.trim() : null) !== headOid) return fail(409, 'stale')
      const live = await git.runDiff(repo.root, stagedPaths(headOid ?? await git.emptyTreeOid(repo.root, signal)), { signal })
      if (live.exitCode !== 0 || live.truncated || live.stdout !== stagedChanges) return fail(409, 'stale')
      if (prompt === null) return fail(409, 'no-reviewable-files', '已暂存文件均无法安全用于生成提交信息。')

      signal?.throwIfAborted()
      if (cm.closed || deps.commitMessageManager !== cm) return fail(409, 'not-found', 'commit-message generator unavailable')
      try {
        const { requestId } = cm.start({
          sessionId, repoId: repo.id, cwd: repo.root, model: effectiveModel, prompt,
          bindParent: handler => deps.bindParentLifetime?.(sessionId, handler),
        })
        return { ok: true, requestId }
      } catch (error) {
        if (error?.code === 'parent-unavailable') return fail(409, 'not-found', 'parent session closed')
        throw error
      }
    },

    /** 取消正在生成的提交信息作业。 */
    async cancelGenerate({ requestId, sessionId, repo }) {
      const cm = deps.commitMessageManager
      if (!cm) return fail(404, 'not-found')
      const found = await cm.cancel(requestId, {
        ...(sessionId !== undefined ? { sessionId } : {}),
        ...(repo !== undefined ? { repoId: repo } : {}),
      })
      return found ? { ok: true } : fail(404, 'not-found')
    },

    /** 查询提交信息生成作业状态。 */
    generationStatus(requestId) {
      const cm = deps.commitMessageManager
      const st = cm?.status(requestId)
      if (!st) return fail(404, 'not-found')
      return { ok: true, ...st }
    },
  }

  function samePushTarget(actual, expected) {
    return actual.remote === expected?.remote && actual.branch === expected.branch && actual.setUpstream === expected.setUpstream
      && actual.destination === expected.destination
  }

  // 临时远程只在本次 push 的进程环境里定义。随机占位名经 Git 单次展开为已确认的地址，
  // 不再按可变的远程名、pushInsteadOf 或对已展开地址的二次 insteadOf 选择仓库。
  function fixedRemote(urls) {
    const name = 'dwb-' + randomUUID()
    const pairs = []
    for (const [i, url] of urls.entries()) {
      const marker = name + '-' + i
      if (!i) pairs.push([`remote.${name}.url`, marker])
      pairs.push([`remote.${name}.pushurl`, marker], [`url.${url}.insteadOf`, marker])
    }
    return { name, pairs }
  }

  // 从对象号推送不会自动登记本地分支。只在原目标仍有效时更新跟踪引用。
  async function recordPush(repo, branch, resolved, sha, signal) {
    const { remote, branch: remoteBranch, setUpstream } = resolved.target
    if (remote === '.') return false
    const run = args => git.run(repo.root, args, { signal })
    const current = await resolvePushTarget(repo.root, branch, signal)
    if (!current.ok || !samePushTarget(current.target, resolved.target)) return false
    const tracking = `refs/remotes/${remote}/${remoteBranch}`
    const tip = await run(['rev-parse', '--verify', 'refs/heads/' + branch])
    if (tip.exitCode !== 0 || tip.stdout.trim() !== sha) return false
    const updated = await run(['update-ref', '--no-deref', tracking, sha])
    if (updated.exitCode !== 0 || !setUpstream) return false
    const configured = await run(['branch', '--set-upstream-to=' + tracking, '--', branch])
    return configured.exitCode === 0
  }

  /** 按第 3 节规则解析目标远程并执行不强推的 `git push`。 */
  async function executePush(repo, statusInfo, signal, expected) {
    if (statusInfo.detached) return fail(409, 'detached')
    if (statusInfo.head === null || !statusInfo.branch) {
      return fail(409, 'push-failed', '当前分支还没有提交。')
    }
    if (await git.isIndexLocked(repo.gitDir)) return fail(409, 'locked', '另一个 Git 操作正在进行，稍后重试。')
    const branch = statusInfo.branch
    const source = `refs/heads/${branch}`
    try {
      const resolved = await resolvePushTarget(repo.root, branch, signal)
      if (!resolved.ok) return resolved
      if (expected) {
        const tip = await git.run(repo.root, ['rev-parse', '--verify', source], { signal })
        if (!samePushTarget(resolved.target, expected.pushTarget) || tip.exitCode !== 0 || tip.stdout.trim() !== expected.sha) return fail(409, 'stale')
      }
      const { remote, branch: targetBranch } = resolved.target
      const target = `refs/heads/${targetBranch}`
      const fixed = fixedRemote(resolved.urls)
      const sha = expected.sha
      const args = ['push', '--porcelain', '--no-follow-tags', '--recurse-submodules=no', '--', fixed.name, `${sha}:${target}`]
      const result = await git.run(repo.root, args, { signal, config: fixed.pairs, env: { GIT_NO_REPLACE_OBJECTS: '1' } })
      if (result.exitCode !== 0) {
        // 仅判断 porcelain 的引用状态；stderr 和远端诊断可能含凭据或带认证的 URL。
        const rejected = result.stdout.split('\n').find(line => line.startsWith('!\t'))
        if (rejected) {
          const detail = /\((?:fetch first|non-fast-forward)\)/.test(rejected)
            ? '远程有新的提交，无法快进推送，请先检查并拉取。'
            : '远程拒绝更新该分支，请检查分支状态和远程规则。'
          return fail(409, 'push-rejected', detail)
        }
        return fail(409, 'push-failed', 'Git 无法完成推送，请检查连接与凭据。')
      }
      // 推送已经生效，登记失败不能报告成推送失败而引导重复发送。
      const createdUpstream = await recordPush(repo, branch, resolved, sha, signal).catch(() => false)
      return { ok: true, remote, branch, createdUpstream }
    } catch (error) {
      if (signal?.aborted) throw error
      return fail(409, 'push-failed', 'Git 无法完成推送。')
    }
  }

  /** 状态预览和推送共用配置校验，预览也支持尚未提交的分支。 */
  async function resolvePushTarget(repoRoot, branch, signal) {
    try {
      const [upstream, merge, listed] = await Promise.all([
        git.run(repoRoot, ['config', '--get', `branch.${branch}.remote`], { signal }),
        git.run(repoRoot, ['config', '--get', `branch.${branch}.merge`], { signal }),
        git.run(repoRoot, ['remote'], { signal }),
      ])
      if (listed.exitCode !== 0 || ![0, 1].includes(upstream.exitCode) || ![0, 1].includes(merge.exitCode)) {
        return fail(409, 'push-failed', '无法读取推送配置。')
      }
      const remotes = listed.stdout.trim().split('\n').filter(Boolean)
      const setUpstream = upstream.exitCode !== 0 || merge.exitCode !== 0
      const remote = setUpstream ? await resolvePushRemote(repoRoot, branch, remotes, signal) : upstream.stdout.trim()
      if (!remote || (!remotes.includes(remote) && !(remote === '.' && !setUpstream))) {
        return fail(409, 'push-failed', '推送目标不是已配置的远程仓库。')
      }
      const target = setUpstream ? `refs/heads/${branch}` : merge.stdout.trim()
      if (!target.startsWith('refs/heads/') || (await git.run(repoRoot, ['check-ref-format', target], { signal })).exitCode !== 0) {
        return fail(409, 'push-failed', '上游分支配置无效。')
      }
      // 点号是本仓上游，不是常规远程。命名为点号的远程、匹配点号的 URL 前缀都可能将它重定向。
      if (remote === '.') {
        if (remotes.includes('.')) return fail(409, 'stale')
        const rules = await git.run(repoRoot, ['config', '--null', '--get-regexp', '^url\\..*\\.(pushinsteadof|insteadof)$'], { signal })
        if (rules.truncated || ![0, 1].includes(rules.exitCode)) return fail(409, 'push-failed')
        for (const pair of rules.stdout.split('\0')) {
          if (!pair) continue
          const separator = pair.indexOf('\n')
          if (separator < 0 || '.'.startsWith(pair.slice(separator + 1))) return fail(409, 'stale')
        }
      }
      // Git 展开 pushInsteadOf 和所有 pushurl。地址可能含凭据，只向页面提供本次服务可核对的摘要。
      const urls = remote === '.' ? { exitCode: 0, stdout: '.' }
        : await git.run(repoRoot, ['remote', 'get-url', '--push', '--all', '--', remote], { signal })
      if (urls.exitCode !== 0 || urls.truncated || !urls.stdout.trim()) return fail(409, 'push-failed')
      const addresses = urls.stdout.replace(/\n$/, '').split('\n')
      if (addresses.some(url => !url || /[\0\r\uFFFD]/.test(url))) return fail(409, 'push-failed')
      if (addresses.length > 1) {
        // get-url 以换行分隔，核实各条确实是独立配置，不能把单条带换行的值拆成新目的地。
        let raw = await git.run(repoRoot, ['config', '--null', '--get-all', `remote.${remote}.pushurl`], { signal })
        if (raw.exitCode === 1) raw = await git.run(repoRoot, ['config', '--null', '--get-all', `remote.${remote}.url`], { signal })
        if (raw.exitCode !== 0 || raw.truncated || raw.stdout.includes('\n') || raw.stdout.split('\0').length !== addresses.length + 1) return fail(409, 'push-failed')
      }
      const destination = createHmac('sha256', destinationKey).update(urls.stdout).digest('hex')
      return { ok: true, urls: addresses, target: { remote, branch: target.slice('refs/heads/'.length), setUpstream, destination } }
    } catch (error) {
      if (signal?.aborted) throw error
      return fail(409, 'push-failed', '无法读取推送配置。')
    }
  }

  async function resolvePushRemote(repoRoot, branch, remotes, signal) {
    if (remotes.length === 0) return null
    for (const key of [`branch.${branch}.pushRemote`, 'remote.pushDefault']) {
      const configured = await git.run(repoRoot, ['config', '--get', key], { signal })
      if (configured.exitCode === 0) return configured.stdout.trim()
      if (configured.exitCode !== 1) return null
    }
    if (remotes.length === 1) return remotes[0]
    return remotes.includes('origin') ? 'origin' : null
  }
}

/** 提取文本最后 N 行非空尾部，供钩子或推送失败时返回详细说明。 */
function tailLines(text, maxLines) {
  const lines = String(text ?? '').split(/\r?\n/)
  while (lines.length > 0 && lines.at(-1) === '') lines.pop()
  return lines.slice(-maxLines).join('\n')
}
