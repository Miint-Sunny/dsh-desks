/** 检查点只写私有索引和对象库。仓库使用内容过滤器时，调用方改按文件保存。 */
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { inflateSync } from 'node:zlib'
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { codedError, DEFAULT_OUTPUT_BYTES } from './git-runner.js'

export { codedError, createGitRunner, gitBaseEnv, resolveGitExecutable } from './git-runner.js'

/** git 的 stderr 里能认出的系统原因单独给错误码，认不出的只说是哪条命令失败。 */
function gitFailure(what, stderr) {
  const command = /^git [\w-]+/.exec(what)?.[0] ?? what
  const message = `${what} failed: ${stderr.trim()}`
  if (/no space left on device|disk quota exceeded/i.test(stderr)) return codedError('disk-full', message)
  if (/permission denied|operation not permitted|read-only file system/i.test(stderr)) return codedError('permission-denied', message, { target: command })
  return codedError('git-failed', message, { command })
}

// Git 读不到部分路径时也可能退出 0。普通属性和换行提示不影响收录。
function incompleteRead({ stderr, stderrTruncated }) {
  return stderrTruncated || /^(?:fatal:|error:|warning: (?:could not|unable to|cannot|failed to|skipping|cannot stat))|permission denied/im.test(stderr ?? '')
}

/** 退出码不是 0 时带着 stderr 抛错。 */
function ok(result, what) {
  if (result.exitCode !== 0) throw gitFailure(what, result.stderr)
  return result
}

/**
 * 符号链接解析后的路径：还不存在的路径按最近的存在祖先解析（照官方 canonicalPath），
 * 这样经过目录符号链接建出来的文件在存在前后是同一种拼法。
 * @param {string} path 绝对路径。
 * @returns {Promise<string>} git 会报的那种规范拼法。
 */
export async function canonicalPath(path) {
  const missing = []
  let head = path
  while (true) {
    try {
      return join(await realpath(head), ...missing)
    } catch {
      const parent = dirname(head)
      if (parent === head || dirname(parent) === parent) return path
      missing.unshift(basename(head))
      head = parent
    }
  }
}

/** 斜杠分隔的相对路径写法。 */
export function toPosix(path) {
  return path.split(sep).join('/')
}

/** path 是不是 root 本身或在 root 之下。 */
export function isInside(root, path) {
  const rel = relative(root, path)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
}

/**
 * 定位会话工作目录所在的仓库，并准备好这一会话私有的对象目录。仓库自己的对象库只读地
 * 挂成 alternate（快照能读提交过的内容、写不进去）；检查点根目录在仓库工作树内时，整个
 * 根从每一次快照里排除——只排除本会话自己的目录会漏掉别的会话的存储，恢复时会被当成
 * 检查点之后新建的文件删掉。
 * @param {object} runner createGitRunner 的运行器。
 * @param {string} cwd 会话工作目录（绝对路径）。
 * @param {string} sessionDir 这一会话的检查点目录（objects/ 和临时 index 建在它下面）。
 * @param {string} [checkpointsRoot] 检查点根目录（`…/checkpoints`）；缺省用 sessionDir（只排除它自己）。
 * @param {AbortSignal | undefined} signal 取消。
 * @returns {Promise<{ root: string, gitDir: string, scratch: string, objects: string, env: object, excludes: string[] } | null>} 仓库定位；目录不在任何仓库里时 null。excludes 非空即检查点目录在仓库里。
 * @throws git 失败（不是「不在仓库里」）时。
 */
export async function locateWorkspace(runner, cwd, sessionDir, checkpointsRoot = sessionDir, signal) {
  const found = await runner.run(
    ['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-path', 'objects', '--git-path', 'info/attributes'],
    { cwd, signal },
  )
  if (found.exitCode === 128 && /not a git repository/i.test(found.stderr)) return null
  const lines = ok(found, 'git rev-parse').stdout.split('\n').map(line => resolve(cwd, line))
  const [root, gitDir, repositoryObjects, infoAttributes] = lines
  const scratch = await canonicalPath(sessionDir)
  const objects = join(scratch, 'objects')
  await mkdir(objects, { recursive: true })
  const rootCanonical = await canonicalPath(root)
  const storeCanonical = await canonicalPath(checkpointsRoot)
  const excludes = isInside(rootCanonical, storeCanonical) ? [toPosix(relative(root, storeCanonical))] : []
  const env = { GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: repositoryObjects }
  return { root, gitDir, scratch, objects, env, excludes, infoAttributes }
}

/** 比较当前工作树产生的对象只在本次操作内使用，不能占用会话的持久额度。 */
export async function withTemporaryObjects(workspace, work) {
  const scratch = await mkdtemp(join(dirname(workspace.scratch), '.preview-'))
  try {
    const objects = join(scratch, 'objects')
    await mkdir(objects)
    const alternates = [workspace.objects, workspace.env.GIT_ALTERNATE_OBJECT_DIRECTORIES]
      .map(path => path.includes(delimiter) ? JSON.stringify(path) : path).join(delimiter)
    const env = { ...workspace.env, GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: alternates }
    return await work({ ...workspace, scratch, objects, env, saved: workspace })
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/** 把树外的忽略规则保存为私有对象。全局路径由 Git 展开，链接工作树与主仓库共用 info 目录。 */
export async function snapshotIgnoreRules(runner, workspace) {
  const options = { cwd: workspace.root, env: workspace.env }
  const config = async (key, type, fallback) => {
    const result = await runner.run(['config', '-z', type, '--default', fallback, '--get', key], options)
    const [value] = nulFields(result, 'git config')
    if (value === undefined || value.includes('\uFFFD')) throw new Error('无法核对 Git 忽略设置')
    return value
  }
  const fallback = join(process.env.XDG_CONFIG_HOME || '~/.config', 'git', 'ignore')
  const global = await config('core.excludesFile', '--path', fallback)
  const ignoreCase = await config('core.ignoreCase', '--bool', 'false') === 'true'
  const paths = new Map()
  for (const [name, file] of [['info', join(dirname(workspace.infoAttributes), 'exclude')], ['global', global]]) {
    if (!file) continue
    const absolute = resolve(workspace.root, file)
    try {
      if ((await stat(absolute)).isFile()) paths.set(name, absolute)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  // .gitignore 自身也可能被忽略。整目录被忽略时，父目录的规则已经覆盖其全部内容。
  const omitted = await runner.run(['ls-files', '-z', '--others', '--ignored', '--directory',
    '--exclude-standard', '--', ':(glob)**/.gitignore'], options)
  for (const path of nulFields(omitted, 'git ls-files')) {
    if (path.endsWith('/')) continue
    if (path.includes('\uFFFD')) throw new Error('无法核对 Git 忽略文件路径')
    if ((await lstat(join(workspace.root, path))).isFile()) paths.set(path, path)
  }
  const files = {}
  if (paths.size) {
    const result = ok(await runner.run(['hash-object', '-w', '--no-filters', '--', ...paths.values()], options), 'git hash-object')
    const ids = result.stdout.trim().split('\n')
    if (result.truncated || ids.length !== paths.size) throw new Error('无法核对 Git 忽略规则的副本')
    let index = 0
    for (const name of paths.keys()) files[name] = ids[index++]
  }
  return { ignoreCase, files }
}

// 只有 Git 识别为独立仓库且磁盘上仍有 .git 标记的目录才可排除。不能用诊断文字提取路径。
async function untrackedRepositories(runner, workspace, signal) {
  const listing = await runner.run(['ls-files', '-z', '--others', '--exclude-standard'],
    { cwd: workspace.root, env: workspace.env, signal })
  const nested = []
  for (const path of nulFields(listing, 'git ls-files')) {
    if (!path.endsWith('/') || path.includes('\uFFFD')) continue
    const dir = join(workspace.root, path)
    if (!isInside(workspace.root, dir) || !(await lstat(dir)).isDirectory()) continue
    const marker = await lstat(join(dir, '.git'))
    if (marker.isDirectory() || marker.isFile()) nested.push(path.slice(0, -1))
  }
  return nested
}

/** 保存、预览和恢复都从未改动的索引副本开始，失败的 add 结果不能用于下一次尝试。 */
export async function snapshotTree(runner, workspace, signal) {
  const scratch = await mkdtemp(join(workspace.scratch, 'index-'))
  try {
    return await capture(join(scratch, 'index'), [])
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }

  async function capture(index, nested) {
    // 还没有 index 的仓库（刚 git init）从空 index 起步。
    const source = join(workspace.gitDir, 'index')
    const original = await stat(source).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (original) {
      await copyFile(source, index)
      // 保持 Git 的时间戳竞争检测：副本时间变新会让刚检出就等长改写的文件被误判为未改动。
      await utimes(index, original.mtime, original.mtime)
    }
    const env = { ...workspace.env, GIT_INDEX_FILE: index }
    const excludes = [...workspace.excludes, ...nested]
    workspace.sparse = new Set()
    const options = { cwd: workspace.root, env, signal }
    if (original) {
      // 只改私有索引。Git 的 assume-unchanged 会漏掉真实编辑，稀疏检出标记必须保留。
      const { assumed, sparse, gitlinks, regular } = await snapshotFlags(index, runner, workspace, env, signal)
      // 保留私有索引中的子仓库提交号。add 不应读取子仓库的工作区状态。
      excludes.push(...gitlinks)
      workspace.sparse = sparse
      // 转换规则可能在暂存后被删除。即使时间戳相同，也不能把以前转换过的对象当作磁盘原件。
      if (regular) ok(await runner.run(['update-index', '-z', '--index-info'], {
        ...options, stdin: regular,
      }), 'git update-index')
      if (assumed.length) ok(await runner.run(['update-index', '--no-assume-unchanged', '-z', '--stdin'], {
        cwd: workspace.root, env, signal, stdin: assumed.join('\0') + '\0',
      }), 'git update-index')
    }
    // 让 Git 读取工作区原件，保留仓库的忽略规则。空属性树只存入检查点的对象目录。
    const emptyTree = ok(await runner.run(['mktree'], { ...options, stdin: '' }), 'git mktree').stdout.trim()
    const raw = { ...options, env: { ...env, GIT_ATTR_SOURCE: emptyTree, GIT_ATTR_NOSYSTEM: '1' },
      config: [['core.autocrlf', 'false'], ['core.attributesFile', '/dev/null']] }
    // info/attributes 优先级更高，旧版 Git 也可能不支持 GIT_ATTR_SOURCE。
    // 在 add 前排除仍会转换的文件，避免一个文件的编码错误使整个检查点失效。
    const listed = await runner.run(['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      { ...raw, maxBytes: DEFAULT_OUTPUT_BYTES })
    const paths = filterCandidates(listed, 'git ls-files').filter(path => !path.endsWith('/') && !workspace.sparse.has(path))
    workspace.unverifiedBytes = await conversionPaths(runner, paths, raw)
    for (const path of workspace.unverifiedBytes) excludes.push(path)
    const args = ['add', '--all', '--ignore-errors']
    if (excludes.length) {
      args.push('--pathspec-from-file=-', '--pathspec-file-nul')
      raw.stdin = ['.', ...excludes.map(path => `:(exclude,literal)${path}`)].join('\0') + '\0'
    }
    const added = await runner.run(args, raw)
    if (!nested.length && added.exitCode !== 0 && added.stderr.includes('does not have a commit checked out')) {
      const confirmed = await untrackedRepositories(runner, workspace, signal)
      if (confirmed.length) return capture(join(scratch, 'retry'), confirmed)
    }
    ok(added, `git add in ${workspace.root}`)
    if (incompleteRead(added)) {
      throw codedError('snapshot-incomplete', 'git add 未能确认快照完整性，请核对工作区文件与目录的读取权限。')
    }
    workspace.nested = nested
    if (nested.length) {
      // 未提交的子仓库没有提交号。用空树的对象号在私有树中标记边界，不创建提交或修改父仓库。
      const stdin = nested.map(path => `160000 ${emptyTree}\t${path}\0`).join('')
      ok(await runner.run(['update-index', '-z', '--index-info'], { ...options, stdin }), 'git update-index')
    }
    return ok(await runner.run(['write-tree'], options), 'git write-tree').stdout.trim()
  }
}

/**
 * 解析 `git diff-tree -r -M -z --numstat` 的输出（照官方 parseNumstat）。改名记录带一个
 * 空路径和旧、新两个路径。
 * @param {string} output 完整 stdout。
 * @returns {{ path: string, oldPath?: string, added: number, deleted: number, binary: boolean }[]} 按输出顺序的记录。
 * @throws 记录不完整（多半是输出被截断）时。
 */
export function parseNumstat(output) {
  const queue = output.split('\0')
  if (queue.at(-1) !== '') throw new Error('numstat output is not NUL-terminated')
  queue.pop()
  const entries = []
  while (queue.length > 0) {
    const record = queue.shift()
    const first = record.indexOf('\t')
    const second = first < 0 ? -1 : record.indexOf('\t', first + 1)
    if (second < 0) throw new Error(`malformed numstat record: ${record}`)
    const added = record.slice(0, first)
    const deleted = record.slice(first + 1, second)
    const path = record.slice(second + 1)
    let target = path
    let oldPath
    if (target === '') {
      oldPath = queue.shift()
      const renamed = queue.shift()
      if (oldPath === undefined || renamed === undefined) throw new Error('malformed numstat rename record')
      target = renamed
    }
    const binary = added === '-'
    entries.push({ path: target, ...(oldPath === undefined ? {} : { oldPath }), added: binary ? 0 : Number(added), deleted: binary ? 0 : Number(deleted), binary })
  }
  return entries
}

/**
 * 两棵树每行的行数（带改名识别），方向 from → to。
 * @param {object} runner 运行器。
 * @param {{ root: string, env: object }} workspace 仓库定位。
 * @param {string} from 起始 tree id。
 * @param {string} to 目标 tree id。
 * @param {AbortSignal | undefined} signal 取消。
 * @returns {Promise<object[]>} parseNumstat 的记录。
 */
export async function diffNumstat(runner, workspace, from, to, signal) {
  if (from === to) return []
  const result = ok(await runner.run(['diff-tree', '-r', '-M', '-z', '--numstat', from, to], {
    cwd: workspace.root, env: workspace.env, signal,
  }), 'git diff-tree')
  if (result.truncated) throw new Error('git diff-tree output exceeded the configured cap')
  return parseNumstat(result.stdout)
}

/**
 * 解析 `git diff-tree -r -z --raw --no-renames --no-abbrev` 的输出：`-z` 下每条两段
 * （`:旧模式 新模式 旧sha 新sha 状态` 和路径）。不带改名识别，改名是一条 D 加一条 A。
 * @param {string} output 完整 stdout。
 * @returns {{ path: string, oldMode: string, newMode: string, oldSha: string, newSha: string, status: string }[]} 按输出顺序。
 * @throws 记录不完整时。
 */
export function parseDiffRaw(output) {
  const queue = output.split('\0')
  if (queue.at(-1) !== '') throw new Error('diff-tree --raw output is not NUL-terminated')
  queue.pop()
  const entries = []
  while (queue.length > 0) {
    const meta = queue.shift()
    const path = queue.shift()
    if (path === undefined) throw new Error(`malformed raw record: ${meta}`)
    const match = /^:(\d{6}) (\d{6}) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])$/.exec(meta)
    if (match === null) throw new Error(`malformed raw record: ${meta}`)
    entries.push({ oldMode: match[1], newMode: match[2], oldSha: match[3], newSha: match[4], status: match[5], path })
  }
  return entries
}

/**
 * 两棵树的操作表（`--no-renames`）：状态 D 是 from 有、to 没有（要删）；A、M、T 是要写；
 * 任一边模式是 160000（gitlink，嵌套仓库 / submodule）整条跳过。
 * @param {object} runner 运行器。
 * @param {{ root: string, env: object }} workspace 仓库定位。
 * @param {string} from 起始 tree id。
 * @param {string} to 目标 tree id。
 * @param {AbortSignal | undefined} signal 取消。
 * @returns {Promise<object[]>} parseDiffRaw 的记录。
 */
export async function diffRaw(runner, workspace, from, to, signal) {
  if (from === to) return []
  const result = ok(await runner.run(['diff-tree', '-r', '-z', '--raw', '--no-renames', '--no-abbrev', from, to], {
    cwd: workspace.root, env: workspace.env, signal,
  }), 'git diff-tree')
  if (result.truncated) throw new Error('git diff-tree output exceeded the configured cap')
  return parseDiffRaw(result.stdout)
}

/** 记录是不是 gitlink（任一边模式 160000）。 */
export const isGitlink = entry => entry.oldMode === '160000' || entry.newMode === '160000'

// check-ignore 也会解析标准输入中的路径表达式。当前规则和保存的规则都按字面文件名查询。
async function checkIgnored(runner, options, paths, noIndex = false) {
  const stdin = paths.map(path => `./${path}\0`).join('')
  const args = ['check-ignore', ...(noIndex ? ['--no-index'] : []), '-z', '--stdin']
  const result = await runner.run(args, { ...options, stdin })
  if (result.exitCode === 1 && !result.truncated && !incompleteRead(result)) return new Set()
  if (!noIndex && result.exitCode === 128) return undefined
  return new Set(nulFields(result, 'git check-ignore').map(path => path.slice(2)))
}

/**
 * 路径里哪些被仓库忽略（跟踪的文件永远不会算被忽略）。退出码 1 是没有被忽略的。每个路径前面加
 * `./` 再问，名字像 pathspec 魔法（`:!x`、`:(glob)x`）的也照字面判断。有路径让整条命令报错退出
 * （128：子模块里、经过符号链接等）时逐个再问，问不了的当没被忽略。
 * @param {object} runner 运行器。
 * @param {{ root: string, env: object }} workspace 仓库定位。
 * @param {string[]} paths 相对仓库根、`/` 分隔的路径。
 * @param {AbortSignal | undefined} signal 取消。
 * @returns {Promise<Set<string>>} 被忽略的那些路径。
 * @throws git 以别的退出码失败、超时或被取消时。
 */
export async function ignoredPaths(runner, workspace, paths, signal) {
  if (paths.length === 0) return new Set()
  const options = { cwd: workspace.root, env: workspace.env, signal }
  const result = await checkIgnored(runner, options, paths)
  if (result) return result
  const ignored = new Set()
  for (const path of paths) {
    if ((await checkIgnored(runner, options, [path]))?.has(path)) ignored.add(path)
  }
  return ignored
}

/**
 * 一棵 tree 是不是完整的：树里的每个对象（子树和 blob）都在对象库里。只查最上层会漏掉
 * 被 gc 清掉一半的树——恢复做到一半才发现缺 blob，会留下半成品。用
 * `rev-list --objects --quiet`（git 自己查连通性的办法）：沿树走到每个子树和 blob，缺一个
 * 就退出非 0。gitlink（子仓库、submodule）指向的提交不归这个对象库管，不跟进；没有输出，
 * 所以不受运行器输出上限影响（列出整棵树的输出会被截断，漏查尾部）。
 * @param {object} runner 运行器。
 * @param {{ root: string, env: object }} workspace 仓库定位。
 * @param {string} tree tree 对象 id。
 * @param {AbortSignal | undefined} signal 取消。
 * @returns {Promise<boolean>} 完整时 true（树本身不在也算不完整）。
 * @throws 超时、被取消或 git 起不来时。
 */
export async function treeComplete(runner, workspace, tree, signal) {
  const result = await runner.run(['rev-list', '--objects', '--quiet', tree], {
    cwd: workspace.root, env: workspace.env, signal,
  })
  return result.exitCode === 0
}

const isGitignore = path => path === '.gitignore' || path.endsWith('/.gitignore')

function markUnverifiedRule(name, paths, unverified) {
  const scope = name.slice(0, name.lastIndexOf('/') + 1)
  if (isGitignore(name)) unverified.add(name)
  for (const path of paths) if (path.startsWith(scope)) unverified.add(path)
}

/**
 * 按目标树（检查点）的 .gitignore 规则问哪些路径会被忽略。check-ignore 只认工作树里的
 * .gitignore 文件，所以把目标树里的每个 .gitignore 写到临时目录，用 GIT_DIR + GIT_WORK_TREE
 * 指过去问——不碰用户的工作树，预览和恢复得到同一套规则。
 * @param {object} runner 运行器。
 * @param {{ root: string, gitDir: string, scratch: string, env: object }} workspace 仓库定位。
 * @param {string} targetTree 检查点的 tree 对象 id。
 * @param {string[]} paths 相对仓库根、`/` 分隔的路径。
 * @param {AbortSignal | undefined} signal 取消。
 * @param {object} [rules] 树外规则的对象号和保存时的大小写设置。旧检查点沿用仓库设置。
 * @param {Set<string>} [unverified] 收集因规则无法核实而需保留的路径。未提供时读取失败会抛错。
 * @returns {Promise<Set<string>>} 按检查点的规则被忽略的路径。
 */
export async function ignoredByTree(runner, workspace, targetTree, paths, signal, rules, unverified) {
  if (paths.length === 0) return new Set()
  const scratch = await mkdtemp(join(workspace.scratch, 'ignore-'))
  try {
    // 目标树读进临时 index，ls-files 用 glob 只问 .gitignore 文件：ls-tree 不认 glob，列整棵
    // 树的输出会撞运行器的输出上限，尾部的 .gitignore 读不到，规则缺了就会多删被忽略的文件。
    const root = join(scratch, 'work')
    await mkdir(root)
    const indexEnv = { ...workspace.env, GIT_INDEX_FILE: join(scratch, 'index') }
    ok(await runner.run(['read-tree', targetTree], { cwd: workspace.root, env: indexEnv, signal }), 'git read-tree')
    const listing = await stagedEntries(runner, {
      cwd: workspace.root, env: indexEnv, signal,
    }, [], ['--', ':(glob)**/.gitignore'])
    const files = new Map(Object.entries(rules?.files ?? {}))
    for (const row of listing) {
      const [, mode, oid, name] = /^(\d{6}) ([0-9a-f]+) 0\t(.+)$/s.exec(row) ?? []
      if (!name || name.includes('\uFFFD')) throw new Error('无法核对 Git 忽略文件路径')
      // Git 不跟随工作树里的 .gitignore 符号链接。
      if (mode.startsWith('100')) files.set(name, oid)
    }
    const env = { ...workspace.env, GIT_DIR: workspace.gitDir, GIT_WORK_TREE: root }
    const config = []
    const global = join(scratch, 'global')
    if (rules) {
      // 单独指定公共目录，避免用户此刻的 info/exclude 参与历史判断。由 Git 处理各级规则的优先级。
      env.GIT_COMMON_DIR = scratch
      await mkdir(join(scratch, 'refs'))
      config.push(['core.ignoreCase', String(rules.ignoreCase)], ['core.excludesFile', global])
    }
    // 与写回共用对象读取和校验，避免命令输出截断或文本解码改变规则。
    for (const [name, oid] of files) {
      const path = name === 'info' ? join(scratch, 'info', 'exclude') : name === 'global' ? global : join(root, name)
      try {
        await mkdir(dirname(path), { recursive: true })
        await writeFile(path, await blobBytes(runner, workspace.saved ?? workspace, oid))
      } catch (error) {
        if (!unverified) throw error
        markUnverifiedRule(name, paths, unverified)
      }
    }
    // --no-index：路径在不在用户仓库的 index 里（已跟踪）不影响规则怎么判，只看检查点的规则。
    return await checkIgnored(runner, { cwd: root, env, config, signal }, paths, true)
  } catch (error) {
    if (!unverified || signal?.aborted) throw error
    for (const path of paths) unverified.add(path)
    return new Set()
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/**
 * 路径前面的某一级目录现在是不是符号链接（`git check-ignore` 遇到这种路径整条命令报错退出）。
 * @param {string} root 仓库根。
 * @param {string} path 相对仓库根、`/` 分隔的路径。
 * @param {Map<string, boolean>} seen 已经查过的目录前缀 → 是不是符号链接（同一次计划里共用）。
 * @returns {Promise<boolean>} 经过符号链接时 true。
 */
async function behindSymlink(root, path, seen) {
  const parts = path.split('/')
  let prefix = ''
  for (const part of parts.slice(0, -1)) {
    prefix = prefix === '' ? part : `${prefix}/${part}`
    let link = seen.get(prefix)
    if (link === undefined) {
      try {
        link = (await lstat(join(root, prefix))).isSymbolicLink()
      } catch {
        // 这一级不在（或读不了）：更深的路径不会经过符号链接。
        link = false
      }
      seen.set(prefix, link)
    }
    if (link) return true
  }
  return false
}

/**
 * 算 git 种类的恢复计划（预览和恢复共用同一个）：哪些路径删、哪些写、哪些
 * 跳过。要删的先按检查点的 .gitignore 规则过滤（原本被忽略的文件保留）；写的目标路径现在
 * 是删不干净的目录时跳过（ignored-inside）；gitlink 整条跳过（submodule），要写的路径在
 * gitlink 下面的（检查点之后那个目录换成了子模块）同样跳过，不往子模块里写。检查点里有、现在
 * 被 git 忽略（.gitignore、.git/info/exclude、全局排除）、盘上还在的文件跳过（ignored-now）：
 * 快照不收它，覆盖了撤销拿不回来。盘上没有的照检查点写回（写回之前
 * 的忽略规则判断不了它恢复之后算不算被忽略）；前面某一级目录现在是符号链接的路径问不了忽略
 * 规则，照常写回。
 * @param {object} runner 运行器。
 * @param {{ root: string, gitDir: string, scratch: string, env: object, excludes: string[] }} workspace 仓库定位。
 * @param {string} nowTree 现在的 tree id。
 * @param {string} targetTree 检查点的 tree id。
 * @param {AbortSignal | undefined} signal 取消。
 * @param {object} [entry] 保存时的原始字节标记与无法核对的路径。
 * @returns {Promise<{ raw: object[], deletes: string[], writes: string[], skipped: { path: string, reason: string }[], gitignoreChanged: boolean }>} 计划。
 */
export async function planGit(runner, workspace, nowTree, targetTree, signal, entry) {
  const raw = [], skipped = []
  for (const entry of await diffRaw(runner, workspace, nowTree, targetTree, signal)) {
    // 不同的 Git 文件名可能被解码成同一路径，不能用它定位写入或删除目标。
    if (entry.path.includes('\uFFFD')) skipped.push({ path: entry.path, reason: 'unsafe-path' })
    else raw.push(entry)
  }
  const submodules = raw.filter(isGitlink).map(entry => `${entry.path}/`)
  const sparse = workspace.sparse ?? new Set()
  const savedSparse = new Set(entry?.sparse)
  const savedUnverified = new Set(entry?.unverifiedBytes)
  if (entry && !entry.rawBytes) {
    const paths = raw.filter(row => row.newMode.startsWith('100')).map(row => row.path)
    for (const path of await legacyConvertedPaths(runner, workspace, paths, targetTree, signal)) savedUnverified.add(path)
  }
  const unverified = new Set([...(workspace.unverifiedBytes ?? []), ...savedUnverified])
  // 两棵树中的子仓库都限制恢复范围。原来的子仓库即使变成普通目录，也不能删除其中的文件。
  const candidates = raw.filter(row => {
    const { path } = row
    if (workspace.nested?.some(dir => path === dir || path.startsWith(dir + '/'))) skipped.push({ path, reason: 'nested-repo' })
    else if (isGitlink(row) || submodules.some(prefix => path.startsWith(prefix))) skipped.push({ path, reason: 'submodule' })
    else if (sparse.has(path)) skipped.push({ path, reason: 'sparse' })
    else if (savedSparse.has(path)) skipped.push({ path, reason: 'sparse-before' })
    else if (unverified.has(path)) skipped.push({ path, reason: 'unverified-bytes' })
    else return true
    return false
  })
  // 即使转换后对象相同，磁盘字节也可能不同。
  for (const { path } of skipped) unverified.delete(path)
  for (const path of unverified) skipped.push({ path, reason: 'unverified-bytes' })
  const deletes = candidates.filter(entry => entry.status === 'D').map(entry => entry.path)
  const unverifiedRules = new Set()
  // 保存时未读到工作区原件的规则可能只留下索引版本，即使两棵树中没有差异也不能据此删除。
  for (const name of [...savedSparse, ...savedUnverified]) {
    if (isGitignore(name)) markUnverifiedRule(name, deletes, unverifiedRules)
  }
  const ignored = entry?.ignoreRules === null ? null
    : await ignoredByTree(runner, workspace, targetTree, deletes, signal, entry?.ignoreRules, unverifiedRules)
  const checkpointTime = entry?.startedAt ?? entry?.time
  const deleteSet = new Set()
  for (const path of deletes) {
    if (!ignored || unverifiedRules.has(path)) skipped.push({ path, reason: 'ignore-unverified' })
    else if (ignored.has(path)) skipped.push({ path, reason: 'ignored-before' })
    else if (checkpointTime !== undefined && (await lstat(join(workspace.root, path))).ctimeMs < checkpointTime) {
      skipped.push({ path, reason: 'predates-checkpoint' })
    } else deleteSet.add(path)
  }
  const writes = []
  // 快照里没有（状态 A）、盘上却有文件的写入目标：多半是现在被忽略的文件。
  const unsnapshotted = []
  const links = new Map()
  for (const entry of candidates) {
    if (entry.status === 'D') continue
    if (unverifiedRules.has(entry.path)) {
      skipped.push({ path: entry.path, reason: 'ignore-unverified' })
      continue
    }
    const absolute = join(workspace.root, entry.path)
    let stat
    try {
      stat = await lstat(absolute)
    } catch {
      stat = undefined
    }
    if (stat?.isDirectory() === true && await dirNotRemovable(absolute, deleteSet, entry.path)) {
      skipped.push({ path: entry.path, reason: 'ignored-inside' })
      continue
    }
    if (entry.status === 'A' && stat !== undefined && !stat.isDirectory() && !await behindSymlink(workspace.root, entry.path, links)) unsnapshotted.push(entry.path)
    writes.push(entry.path)
  }
  const ignoredNow = await ignoredPaths(runner, workspace, unsnapshotted, signal)
  for (const path of unsnapshotted) if (ignoredNow.has(path)) skipped.push({ path, reason: 'ignored-now' })
  const kept = writes.filter(path => !ignoredNow.has(path))
  return {
    raw,
    deletes: [...deleteSet].sort(),
    writes: kept.sort(),
    skipped,
    gitignoreChanged: deletes.concat(kept).some(isGitignore),
  }
}

// 只有完整的 NUL 分隔输出才能用于核对索引和属性。
function nulFields(result, command) {
  const { stdout, truncated } = ok(result, command)
  if (truncated || incompleteRead(result) || (stdout && !stdout.endsWith('\0'))) {
    throw codedError('git-index-unverified', '无法核对完整的 Git 索引')
  }
  return stdout ? stdout.slice(0, -1).split('\0') : []
}

// 子进程把无法解码的字节替换为 U+FFFD。不能拿替换后的名字去读属性文件或查询 Git。
function filterCandidates(result, command) {
  const paths = nulFields(result, command)
  return result.stdout.includes('\uFFFD') ? paths.filter(path => !path.includes('\uFFFD')) : paths
}

/**
 * 路径列表里有没有 git 会用它改写内容的过滤器（LFS、.gitattributes 的 filter）。
 * `git check-attr -z filter --stdin` 逐个路径问 filter 属性，值不是 unspecified/unset 的算有。
 * @param {object} runner 运行器。
 * @param {{ root: string, env: object }} workspace 仓库定位。
 * @param {string[]} paths 相对仓库根、`/` 分隔的路径。
 * @param {AbortSignal | undefined} signal 取消。
 * @returns {Promise<boolean>} 有过滤器时 true。
 */
export async function hasContentFilters(runner, workspace, paths, signal) {
  const filtered = await contentFilterPaths(paths, (args, options) =>
    runner.run(args, { ...options, cwd: workspace.root, env: workspace.env, signal }))
  return filtered.size > 0
}

/** 只查询生效的 filter 属性，不对文件内容执行转换。 */
export async function contentFilterPaths(paths, run, cached = false) {
  const filtered = new Set()
  if (paths.length === 0) return filtered
  const stdin = paths.join('\0') + '\0'
  // 保留原来的路径容量。旧树和工作树合并后可能更大，另给每条无过滤器的结果留足属性和值。
  const maxBytes = Math.max(DEFAULT_OUTPUT_BYTES, Buffer.byteLength(stdin)) + paths.length * Buffer.byteLength('filter\0unspecified\0')
  const args = ['check-attr', '-z', ...(cached ? ['--cached'] : []), 'filter', '--stdin']
  const fields = nulFields(await run(args, { stdin, maxBytes }), 'git check-attr')
  collectAttributes(fields, paths, ['filter'], filtered)
  return filtered
}

// 每个输入都必须有按顺序返回的「路径、属性名、值」，不能接受缺项的查询结果。
function collectAttributes(fields, paths, attributes, result) {
  if (fields.length !== paths.length * attributes.length * 3) throw codedError('git-index-unverified', '无法核对完整的 Git 索引')
  let pos = 0
  for (const path of paths) {
    for (const attr of attributes) {
      if (fields[pos++] !== path || fields[pos++] !== attr) throw codedError('git-index-unverified', '无法核对 Git 文件属性')
      const value = fields[pos++]
      if (value !== 'unspecified' && value !== 'unset') result.add(path)
    }
  }
}

// 查询真正作用于路径的规则，包含子目录、全局和 info/attributes 中的设置。
const byteAttributes = ['text', 'eol', 'crlf', 'working-tree-encoding', 'ident']
async function conversionPaths(runner, paths, options, cached = false) {
  const result = new Set()
  if (!paths.length) return result
  const args = ['check-attr', '-z', ...(cached ? ['--cached'] : []), ...byteAttributes, '--stdin']
  // 按批检查，限制长路径重复出现在属性结果中时的内存用量。
  for (let at = 0; at < paths.length; at += 4096) {
    const batch = paths.slice(at, at + 4096)
    const stdin = batch.join('\0') + '\0'
    const maxBytes = DEFAULT_OUTPUT_BYTES + Buffer.byteLength(stdin) * byteAttributes.length
    const fields = nulFields(await runner.run(args, { ...options, stdin, maxBytes }), 'git check-attr')
    collectAttributes(fields, batch, byteAttributes, result)
  }
  return result
}

/** 旧检查点没有原始字节标记。保存时或当前的规则可能转换文件时，不用 Git 对象覆盖工作区。 */
async function legacyConvertedPaths(runner, workspace, paths, tree, signal) {
  if (!paths.length) return []
  const options = { cwd: workspace.root, env: workspace.env, signal }
  const auto = await runner.run(['config', 'core.autocrlf'], options)
  if (auto.exitCode !== 1 && !/^(false|no|off|0)$/i.test(ok(auto, 'git config').stdout.trim())) return paths
  const current = await conversionPaths(runner, paths, options)
  const rest = paths.filter(path => !current.has(path))
  if (!rest.length) return current
  // 老版本 Git 不支持 check-attr --source。通过只读的临时索引核对树里的各级属性文件。
  const scratch = await mkdtemp(join(workspace.scratch, 'attr-'))
  try {
    const saved = { ...options, env: { ...workspace.env, GIT_INDEX_FILE: join(scratch, 'index') } }
    ok(await runner.run(['read-tree', tree], saved), 'git read-tree')
    for (const path of await conversionPaths(runner, rest, saved, true)) current.add(path)
    return current
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/**
 * 一行 .gitattributes（或 info/attributes）里有没有设置 filter 属性：token 是 `filter` 或
 * `filter=名字` 算有（会跑 clean/smudge）；`-filter`、`!filter`（unset）不算。只看 git 自己
 * 会据它跑过滤器的写法，注释和别的属性不认。
 * @param {string} line 一行原文（去掉了换行）。
 * @returns {boolean} 设置了 filter 时 true。
 */
function lineSetsFilter(line) {
  const trimmed = line.trim()
  if (trimmed === '' || trimmed.startsWith('#')) return false
  const tokens = trimmed.split(/\s+/).slice(1)
  return tokens.some(token => token === 'filter' || (/^filter=.+/.test(token) && !token.includes('!')))
}

/**
 * 仓库明确声明了过滤器时继续按文件存。再让 Git 按实际路径解析全局、系统和工作树里
 * 被忽略的属性文件。打开旧快照时也要核对只在目标树里存在的路径。
 * @param {object} runner 运行器。
 * @param {{ root: string, env: object, infoAttributes: string }} workspace locateWorkspace 的结果。
 * @param {AbortSignal | undefined} signal 取消。
 * @param {string} [tree] 打开已有检查点时的目标树。
 * @returns {Promise<boolean>} 有过滤器时 true。
 */
export async function hasFilterAttributes(runner, workspace, signal, tree) {
  const options = { cwd: workspace.root, env: workspace.env, signal }
  const listed = await runner.run(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], options)
  const paths = filterCandidates(listed, 'git ls-files')
  for (const path of paths) {
    if (path !== '.gitattributes' && !path.endsWith('/.gitattributes')) continue
    let text
    try {
      text = await readFile(join(workspace.root, path), 'utf8')
    } catch {
      continue
    }
    if (text.split('\n').some(line => lineSetsFilter(line))) return true
  }
  try {
    const info = await readFile(workspace.infoAttributes, 'utf8')
    if (info.split('\n').some(line => lineSetsFilter(line))) return true
  } catch {}
  if (!tree) return hasContentFilters(runner, workspace, paths, signal)
  const saved = await runner.run(['ls-tree', '-rz', '--name-only', tree], options)
  return hasContentFilters(runner, workspace, [...new Set(paths.concat(filterCandidates(saved, 'git ls-tree')))], signal)
}

/**
 * 一个要写成文件的路径现在是不是个删不干净的目录：目录里每个条目都要么本身在待删列表
 * 里、要么是个最终能删空的子目录，否则 rmdir 会失败（典型是里面只剩被忽略的文件）。
 * 恢复和预览都用它（预览是静态判断，恢复是 rmdir 失败后再核对）。
 * @param {string} absolute 相对仓库根拼好的绝对路径。
 * @param {Set<string>} deletes 待删路径（`/` 分隔，相对仓库根）。
 * @param {string} [prefix] 递归时用的当前相对路径。
 * @returns {Promise<boolean>} 删不干净（应跳过、记 ignored-inside）时 true。
 */
export async function dirNotRemovable(absolute, deletes, prefix = '') {
  let entries
  try {
    entries = await readdir(absolute)
  } catch {
    // 读不了就当删不干净，交给恢复后的核对兜底。
    return true
  }
  for (const name of entries) {
    const child = join(absolute, name)
    const childPath = prefix === '' ? name : `${prefix}/${name}`
    let stat
    try {
      stat = await lstat(child)
    } catch {
      return true
    }
    if (stat.isDirectory()) {
      if (await dirNotRemovable(child, deletes, childPath)) return true
    } else if (!deletes.has(childPath)) {
      return true
    }
  }
  return false
}

// 仅缓存索引标志，不缓存文件状态。核对复制后索引的全部字节，避免同时间戳的变化漏检。
const flagsCache = new Map()
async function snapshotFlags(index, runner, workspace, env, signal) {
  const key = createHash('sha256').update(workspace.gitDir).update(await readFile(index)).digest('hex')
  if (!flagsCache.has(key)) {
    const flags = await indexFlags(runner, workspace, env, signal)
    // 对象号和路径较多时不常驻内存。
    if (Buffer.byteLength(flags.regular) > DEFAULT_OUTPUT_BYTES) return flags
    if (flagsCache.size >= 8) flagsCache.delete(flagsCache.keys().next().value)
    flagsCache.set(key, flags)
  }
  return flagsCache.get(key)
}

async function stagedEntries(runner, options, flags, paths = []) {
  const args = ['ls-files', ...flags, '-s', '-z', ...paths]
  let listing = await runner.run(args, options)
  if (listing.truncated && listing.exitCode === 0 && !incompleteRead(listing)) {
    // 先按原上限核实路径清单，再为每条记录补足模式、最长 64 位对象号和暂存阶段的空间。
    const names = await runner.run(['ls-files', ...flags, '-z', ...paths], options)
    const count = nulFields(names, 'git ls-files').length
    const maxBytes = Buffer.byteLength(names.stdout) + count * ('100644 '.length + 64 + ' 0\t'.length)
    listing = await runner.run(args, { ...options, maxBytes })
  }
  return nulFields(listing, 'git ls-files')
}

/** 小写标签表示 assume-unchanged，S/s 表示 skip-worktree。路径按 NUL 分割。 */
export async function indexFlags(runner, workspace, env = workspace.env, signal) {
  const options = { cwd: workspace.root, env, signal }
  const assumed = [], sparse = new Set(), gitlinks = new Set(), regular = []
  for (const record of await stagedEntries(runner, options, ['-v'])) {
    const tab = record.indexOf('\t')
    const path = record.slice(tab + 1)
    if (tab < 0 || !path) throw codedError('git-index-unverified', '无法核对完整的 Git 索引')
    if (record.startsWith('160000 ', 2)) {
      if (path.includes('\uFFFD')) throw codedError('git-index-unverified', '无法核对子仓库路径')
      gitlinks.add(path)
    } else if (record[0] === 'S' || record[0] === 's') sparse.add(path)
    else {
      if (/^[a-z] /.test(record)) assumed.push(path)
      if (/^. 100(?:644|755) [0-9a-f]+ 0\t/.test(record) && !path.includes('\uFFFD')) regular.push(record.slice(2) + '\0')
    }
  }
  return { assumed, sparse, gitlinks, regular: regular.join('') }
}

const blobId = (bytes, oid) => createHash(oid.length === 40 ? 'sha1' : 'sha256')
  .update(`blob ${bytes.length}\0`).update(bytes).digest('hex')

/** 对可无损传输的对象复用一次 Git 调用。按声明长度切字节并验证每个对象，不能信任文本分隔符。 */
export async function batchBlobs(runner, workspace, oids) {
  const result = new Map()
  if (oids.length < 2) return result
  const output = await runner.run(['cat-file', '--batch'], {
    cwd: workspace.root, env: workspace.env, stdin: oids.join('\n') + '\n',
  })
  if (output.exitCode !== 0 || output.truncated) return result
  const bytes = Buffer.from(output.stdout)
  let pos = 0
  for (const oid of oids) {
    const end = bytes.indexOf(10, pos)
    if (end < 0) break
    const [id, type, size] = bytes.toString('ascii', pos, end).split(' ')
    if (id !== oid || type !== 'blob' || !/^\d+$/.test(size)) break
    pos = end + 1 + Number(size)
    const body = bytes.subarray(end + 1, pos)
    if (bytes[pos++] !== 10 || blobId(body, oid) !== oid) break
    result.set(oid, body)
  }
  return result
}

/** 运行器的 stdout 是文本。直接取私有松散对象，其余交给 Git 解包到私有临时目录，校验实际字节。 */
export async function blobBytes(runner, workspace, oid) {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid)) throw codedError('git-object-invalid', '无效的 Git 对象')
  let bytes
  try {
    const loose = root => readFile(join(root, oid.slice(0, 2), oid.slice(2)))
    const compressed = await loose(workspace.objects).catch(error => {
      if (error.code !== 'ENOENT') throw error
      return loose(workspace.env.GIT_ALTERNATE_OBJECT_DIRECTORIES)
    })
    const object = inflateSync(compressed)
    bytes = object.subarray(object.indexOf(0) + 1)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    const scratch = await mkdtemp(join(workspace.scratch, 'blob-'))
    try {
      const name = ok(await runner.run(['unpack-file', oid], {
        cwd: scratch, env: { ...workspace.env, GIT_DIR: workspace.gitDir },
      }), 'git unpack-file').stdout.trim()
      if (!/^\.merge_file_[a-zA-Z0-9]+$/.test(name)) throw codedError('git-object-invalid', '无法确认 Git 解包文件')
      bytes = await readFile(join(scratch, name))
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  }
  if (blobId(bytes, oid) !== oid) throw codedError('git-object-invalid', 'Git 对象内容与记录不符')
  return bytes
}
