/** 插件运行 Git 的共用入口。宿主注入 subprocess，目录查询和原始字节读取使用 execFile。 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

/** git 子进程收到终止信号后的宽限毫秒数（固定生命周期常量，照官方）。 */
const TERMINATE_GRACE_MS = 2_000

/** Git 命令默认的标准输出上限。 */
export const DEFAULT_OUTPUT_BYTES = 8 * 1024 * 1024

/** stderr 最多收多少字节（诊断用，照官方）。 */
const STDERR_TAIL_BYTES = 16 * 1024

/** macOS 上 /usr/bin/git 是 Xcode 桩时探测 xcode-select 的超时毫秒数（卡住的 CLT 不能拖住整条队列）。 */
const XCODE_PROBE_TIMEOUT_MS = 10_000

/** 要从继承环境里逐个删掉的 git 变量（照 dsh-experimental-worktree 的名单，G 文档 Q2）。 */
const SCRUBBED_VARS = [
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_CONFIG', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT',
  'GIT_CEILING_DIRECTORIES', 'GIT_PREFIX', 'GIT_SHALLOW_FILE', 'GIT_GRAFT_FILE',
  'GIT_REPLACE_REF_BASE', 'GIT_ATTR_SOURCE',
  'GIT_LITERAL_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS',
]

/**
 * git 子进程的基础环境：不问终端、不拿可选锁、stderr 固定英文（locateWorkspace 靠它认
 * 「not a git repository」）、不读继承来的 config 键值对；再叠上面那份名单的删除。
 * 值为 undefined 表示从净化后的父环境里删掉这一项（subprocess 本地提供方的语义）。
 * @returns {Record<string, string | undefined>} 环境。
 */
export function gitBaseEnv() {
  const env = { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' }
  for (const name of SCRUBBED_VARS) env[name] = undefined
  env.GIT_CONFIG_COUNT = '0'
  return env
}

/**
 * 解析 git 可执行文件；macOS 上 /usr/bin/git 是 Xcode 桩时先跑 xcode-select -p，退出码
 * 不是 0 就当没有 git（照官方 resolveGit）。探测有 10 秒超时（卡住的 CLT 不能让解析永远
 * 挂着，进而拖住会话队列和恢复路由）。
 * @param {{ resolveExecutable: Function, spawn: Function }} subprocess 注入的 subprocess 服务。
 * @param {AbortSignal | undefined} signal 取消。
 * @param {number} [probeTimeoutMs] xcode-select 探测的毫秒数（默认 10 秒；测试注入短的）。
 * @returns {Promise<string | null>} 可执行文件路径；找不到可用的 git 时 null。
 */
export async function resolveGitExecutable(subprocess, signal, probeTimeoutMs = XCODE_PROBE_TIMEOUT_MS) {
  let executable
  try {
    executable = await subprocess.resolveExecutable('git', undefined, signal)
  } catch {
    return null
  }
  if (process.platform !== 'darwin' || executable !== '/usr/bin/git') return executable
  const timeout = AbortSignal.timeout(probeTimeoutMs)
  const probe = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
  const outcome = await subprocess.spawn({
    argv: ['/usr/bin/xcode-select', '-p'],
    cwd: '/',
    stdio: { stdin: 'ignore', stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } },
    graceMs: 1_000,
    signal: probe,
  }).done.catch(() => ({ exitCode: null }))
  return outcome.exitCode === 0 ? executable : null
}

/**
 * 带错误码的异常：界面上的原因按 errorCode 和 errorParams 从网页端的词典取，message 只进日志。
 * @param {string} errorCode 错误码。
 * @param {string} message 写进日志的说明。
 * @param {Record<string, string>} [errorParams] 词条要的参数。
 * @returns {Error} 异常。
 */
export const codedError = (errorCode, message, errorParams) =>
  Object.assign(new Error(message), { errorCode, ...(errorParams === undefined ? {} : { errorParams }) })

const exec = promisify(execFile)
const DIFF = new Set(['diff', 'diff-files', 'diff-index', 'diff-tree'])
const CONVERTS_FILES = new Set([...DIFF, 'status', 'add', 'apply', 'update-index', 'read-tree', 'reset',
  'switch', 'checkout-index', 'hash-object', 'show', 'log'])

/** 键和值分开传递，保留过滤器名和远程地址里的等号以及重复配置项的顺序。 */
function configEnv(pairs) {
  const env = { GIT_CONFIG_COUNT: String(pairs.length) }
  for (const [i, [key, value]] of pairs.entries()) {
    env['GIT_CONFIG_KEY_' + i] = key
    env['GIT_CONFIG_VALUE_' + i] = value
  }
  return env
}

// 每次在目标命令的目录和环境下重新查询，不能沿用另一份索引或上一次的配置。
async function filterOverrides(execute, env) {
  const result = await execute(['config', '--null', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|smudge|process|required)$'], env)
  const { stdout, exitCode } = result
  if (result.truncated) throw Object.assign(new Error('Incomplete Git filter configuration'), { code: 'too-large' })
  if (exitCode === 1 && !stdout) return []
  if (exitCode !== 0 || !stdout.endsWith('\0') || stdout.includes('\uFFFD')) {
    throw new Error('Could not read Git filter configuration')
  }
  const drivers = new Set(stdout.slice(0, -1).split('\0').map(key => key.slice(0, key.lastIndexOf('.'))))
  return [...drivers].flatMap(key => [
    [key + '.clean', ''], [key + '.smudge', ''], [key + '.process', ''], [key + '.required', 'false'],
  ])
}

/** 每条命令默认隔离工作区配置。只有用户发起的提交、推送和整文件转换需要仓库程序。 */
async function runGit(args, { hooksDir, env: extra, config = [], allowFilters = false }, execute) {
  const [command, ...rest] = args
  const commit = command === 'commit'
  const push = command === 'push'
  const diff = DIFF.has(command)
  const env = { ...gitBaseEnv(), ...extra }
  const pairs = [...config, ['core.fsmonitor', 'false'], ['gc.auto', '0']]
  if (!commit) {
    pairs.push(['core.hooksPath', hooksDir], ['core.splitIndex', 'false'], ['core.untrackedCache', 'false'],
      ['hook.post-index-change.enabled', 'false'], ['hook.reference-transaction.enabled', 'false'],
      ['hook.post-checkout.enabled', 'false'], ['hook.pre-push.enabled', 'false'])
  }
  if (!commit && !push) {
    pairs.push(['log.showSignature', 'false'], ['submodule.recurse', 'false'], ['status.submoduleSummary', 'false'],
      ['diff.submodule', 'short'], ['maintenance.auto', 'false'])
    if (!allowFilters) {
      // 缺失的对象按本地读取失败处理，不能为预览或检查点启动远程传输。
      Object.assign(env, { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_PAGER: 'cat' })
      if (CONVERTS_FILES.has(command)) pairs.push(...await filterOverrides(execute, { ...env, ...configEnv(pairs) }))
    }
    const flags = []
    if (diff || command === 'show' || command === 'log') flags.push('--no-ext-diff', '--no-textconv')
    // 检查点只比较两棵树。即使用户隐藏了子模块差异，恢复计划也要看到 gitlink 边界。
    if (command === 'diff-tree') {
      flags.push('--ignore-submodules=none')
    } else if (command === 'status' || (diff && rest[0] !== '--cached')) {
      // --cached 只比较索引和树，保留仓库对已暂存子模块指针的显示设置。
      flags.push('--ignore-submodules=dirty')
    }
    if (command === 'update-index' && rest.includes('--refresh')) flags.push('--ignore-submodules')
    args = [command, ...flags, ...rest]
  }
  return execute(args, { ...env, ...configEnv(pairs) })
}

function localRead(cwd, args, parent, options, extra) {
  return runGit(args, { hooksDir: '/dev/null', env: extra }, (argv, env) =>
    exec('git', argv, { cwd, ...options, windowsHide: true, env: { ...parent, ...env } }))
}

/** 审批策略和项目记忆只需要 rev-parse，沿用独立进程原来的环境隔离和错误码。 */
export function gitProjectPath(cwd, args, options = {}) {
  const parent = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
  return localRead(cwd, ['rev-parse', ...args], parent, { ...options, maxBuffer: 65536 })
}

/** 轮次快照需要原始字节。只允许查询目录、属性、树条目和未经转换的对象。 */
export async function gitReadBytes(cwd, args, { signal, maxBytes = 64 * 1024 } = {}) {
  const [command, type] = args
  if (!['rev-parse', 'check-attr', 'ls-tree'].includes(command) && !(command === 'cat-file' && type === 'blob')) {
    throw new TypeError('Unsupported Git snapshot query')
  }
  const result = await localRead(cwd, args, process.env, {
    encoding: 'buffer', signal, timeout: 10_000, maxBuffer: maxBytes,
  }, { GIT_LITERAL_PATHSPECS: '1', GIT_NO_REPLACE_OBJECTS: '1' })
  return result.stdout
}

/** 为宿主的 subprocess 设置统一的超时、取消信号、诊断和输出上限。 */
export function createGitRunner(subprocess, executable, limits = {}) {
  if (typeof limits.hooksDir !== 'string' || limits.hooksDir === '') {
    throw new Error('createGitRunner requires limits.hooksDir (an empty directory for core.hooksPath)')
  }
  const timeoutMs = limits.timeoutMs ?? 30_000
  const outputMaxBytes = limits.outputMaxBytes ?? DEFAULT_OUTPUT_BYTES

  async function run(args, options) {
    if (typeof options?.cwd !== 'string' || options.cwd === '') {
      throw new TypeError('createGitRunner.run requires options.cwd (a non-empty working directory string)')
    }
    return runGit(args, { ...options, hooksDir: limits.hooksDir }, async (argv, env) => {
      const query = argv[0] === 'config'
      const timeout = AbortSignal.timeout(timeoutMs)
      const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout])
      const handle = subprocess.spawn({
        argv: [executable, ...argv],
        cwd: options.cwd,
        stdio: {
          stdin: query || options.stdin === undefined ? 'ignore' : { data: options.stdin },
          stdout: { maxBytes: query ? outputMaxBytes : options.maxBytes ?? outputMaxBytes },
          stderr: { maxBytes: options.stderrBytes ?? STDERR_TAIL_BYTES },
        },
        graceMs: TERMINATE_GRACE_MS,
        signal,
        env,
      })
      const outcome = await handle.done
      if (signal.aborted) {
        if (timeout.aborted) throw codedError('git-timeout', `git ${argv.join(' ')} timed out after ${timeoutMs}ms`, { command: `git ${argv[0]}` })
        throw new Error(`git ${argv.join(' ')} was aborted`)
      }
      const stdout = handle.collected.stdout?.readFrom(0) ?? { text: '', lossy: false }
      const diagnostic = handle.collected.stderr?.readFrom(0)
      return { exitCode: outcome.exitCode, stdout: stdout.text, stderr: diagnostic?.text ?? '', truncated: stdout.lossy,
        ...(diagnostic?.lossy ? { stderrTruncated: true } : {}) }
    })
  }
  return { run }
}
