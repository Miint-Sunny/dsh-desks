/** 评审面板共用 Git 运行器，按字面解析路径，并检查路径是否位于仓库内。 */
import { lstat, mkdir, readdir, realpath } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { createGitRunner, resolveGitExecutable } from '../git-runner.js'

const COMMIT_OUTPUT_MAX_BYTES = 64 * 1024

/**
 * 校验仓库内相对路径写法：拒绝空串、绝对路径、盘符、反斜杠、控制字符以及 `.`、`..` 段。
 * @param {unknown} path 待校验路径。
 * @returns {boolean} 合法相对路径为 true。
 */
export function safeRelativePath(path) {
  if (typeof path !== 'string' || path.length === 0 || path.length > 1024) return false
  if (/[\x00-\x1f\x7f\\\ufffd]/.test(path)) return false
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) return false
  return !path.split('/').some(segment => segment === '' || segment === '.' || segment === '..' || /^(?:\.git|git~1)[. ]*$/i.test(segment))
}

/**
 * 核对相对路径的父目录段不经过符号链接且落在仓库根目录之内；可选是否同时拒绝指向仓库外的末端符号链接。
 * @param {string} repoRoot 仓库根目录绝对路径。
 * @param {string} relPath 仓库内相对路径。
 * @param {{ allowEscapingLeafSymlink?: boolean }} [options] 选项。
 * @returns {Promise<{ canonicalRoot: string, absolutePath: string, leafEscapes?: boolean }>} 解析后的根路径与目标绝对路径。
 */
export function assertPathInsideRepo(repoRoot, relPath, options = {}) {
  return checkPath(relPath, options, () => realpath(repoRoot), lstat)
}

/** 每次检查单独解析仓库根目录。并行检查的文件共用上级目录的查询，下一批重新检查，防止目录被换成符号链接。 */
export function createPathVerifier(repoRoot) {
  let root
  const pending = new Map()
  const resolveRoot = () => root ??= realpath(repoRoot)
  function inspectParent(path) {
    if (!pending.has(path)) pending.set(path, lstat(path).finally(() => pending.delete(path)))
    return pending.get(path)
  }
  return (relPath, options) => checkPath(relPath, options, resolveRoot, inspectParent)
}

async function checkPath(relPath, { allowEscapingLeafSymlink = false } = {}, resolveRoot, inspectParent) {
  if (!safeRelativePath(relPath)) {
    throw Object.assign(new Error('invalid repository relative path'), { code: 'bad-path' })
  }
  const canonicalRoot = await resolveRoot()
  const segments = relPath.split('/')
  let current = canonicalRoot
  let leafEscapes = false

  for (let i = 0; i < segments.length; i++) {
    current = join(current, segments[i])
    let info
    try {
      info = await (i < segments.length - 1 ? inspectParent(current) : lstat(current))
    } catch (error) {
      if (error?.code === 'ENOENT') {
        // 缺失路径的后续段仍在当前规范父目录之下，不会逃逸。
        break
      }
      throw error
    }
    if (info.isSymbolicLink()) {
      if (i < segments.length - 1) {
        throw Object.assign(new Error('path traverses symbolic link directory'), { code: 'bad-path' })
      }
      const target = await realpath(current).catch(error => {
        if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) return null
        throw error
      })
      const rel = target === null ? null : relative(canonicalRoot, target).split(sep).join('/')
      if (rel !== '' && !safeRelativePath(rel)) {
        if (!allowEscapingLeafSymlink) {
          throw Object.assign(new Error('symlink target cannot be verified inside repository'), { code: 'bad-path' })
        }
        leafEscapes = true
      }
    } else if (i < segments.length - 1 && !info.isDirectory()) {
      throw Object.assign(new Error('parent path segment is not a directory'), { code: 'bad-path', parentIsFile: info.isFile() })
    }
  }

  const absolutePath = resolve(canonicalRoot, relPath)
  if (!safeRelativePath(relative(canonicalRoot, absolutePath).split(sep).join('/'))) {
    throw Object.assign(new Error('path escapes repository root'), { code: 'bad-path' })
  }
  return { canonicalRoot, absolutePath, leafEscapes }
}

/**
 * 创建 Git 审阅面板专用执行器。
 * @param {{ subprocess: { resolveExecutable: Function, spawn: Function }, dataDir: string, timeoutMs: number, maxDiffBytes: number }} options 参数。
 * @returns {object} Git 执行器。
 */
export function createGitReviewGit({ subprocess, dataDir, timeoutMs, maxDiffBytes }) {
  const hooksDir = join(dataDir, '.no-hooks')
  let executableCache
  let runnerCache

  async function resolveExecutable(signal) {
    if (executableCache !== undefined) return executableCache
    const pending = resolveGitExecutable(subprocess, signal)
    const exe = await pending
    if (exe !== null) executableCache = exe
    return exe
  }

  async function getRunner(signal) {
    const exe = await resolveExecutable(signal)
    if (exe === null) return null
    // 每条命令都核一遍：仓库锁管不到别的进程，上一次核验之后目录可能被放了东西。
    if (!runnerCache) await mkdir(hooksDir, { recursive: true, mode: 0o700 })
    if (!(await lstat(hooksDir)).isDirectory() || (await readdir(hooksDir)).length !== 0) {
      throw Object.assign(new Error('代码评审的空钩子目录无效'), { code: 'bad-path' })
    }
    runnerCache ??= createGitRunner(subprocess, exe, {
      hooksDir,
      timeoutMs,
      outputMaxBytes: Math.max(maxDiffBytes + 65536, 8 * 1024 * 1024),
    })
    return runnerCache
  }

  /** 运行带空 hooks 目录、GIT_LITERAL_PATHSPECS=1 与 quotePath=false 的常规 Git 命令。 */
  async function run(cwd, args, options = {}) {
    const runner = await getRunner(options.signal)
    if (runner === null) {
      throw Object.assign(new Error('Git executable is unavailable'), { code: 'git-unavailable' })
    }
    const result = await runner.run(args, {
      ...options,
      cwd,
      config: [['core.quotePath', 'false'], ...options.config ?? []],
      env: { ...options.env, GIT_LITERAL_PATHSPECS: '1' },
    })
    if (result.truncated && options.maxBytes === undefined) {
      throw Object.assign(new Error('Git output exceeded the configured limit'), { code: 'too-large' })
    }
    return result
  }

  function runDiff(cwd, args, options = {}) {
    return run(cwd, args, {
      ...options,
      config: [['diff.suppressBlankEmpty', 'false'], ['diff.noprefix', 'false'], ['diff.mnemonicPrefix', 'false']],
    })
  }

  /** 只有提交命令沿用用户的提交钩子。 */
  function runCommit(cwd, message, options = {}) {
    return run(cwd, ['commit', '--cleanup=whitespace', '-F', '-'], {
      signal: options.signal, stdin: message, env: { GIT_INDEX_FILE: options.indexFile },
      maxBytes: COMMIT_OUTPUT_MAX_BYTES, stderrBytes: COMMIT_OUTPUT_MAX_BYTES,
    })
  }

  /** 检查 gitDir 下是否存在 `index.lock`。 */
  async function isIndexLocked(gitDir) {
    try {
      await lstat(join(gitDir, 'index.lock'))
      return true
    } catch (error) {
      if (error?.code === 'ENOENT') return false
      throw error
    }
  }

  /** 解析当前仓库对象格式下的空树 OID（兼容 SHA-1 与 SHA-256 仓库）。 */
  async function emptyTreeOid(cwd, signal) {
    const res = await run(cwd, ['mktree'], { cwd, stdin: '', signal })
    if (res.exitCode !== 0) {
      throw new Error(`git mktree failed: ${res.stderr.trim()}`)
    }
    return res.stdout.trim()
  }

  return {
    hooksDir,
    hasGit: async (signal) => (await resolveExecutable(signal)) !== null,
    run,
    runRead: run,
    runDiff,
    runCommit,
    isIndexLocked,
    emptyTreeOid,
  }
}
