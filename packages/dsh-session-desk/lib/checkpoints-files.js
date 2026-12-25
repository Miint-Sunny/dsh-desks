/**
 * 检查点的 files 种类（不在 git 里的目录）：文件工具（写入、编辑、应用补丁、删除）改一个
 * 文件之前，把这一轮第一次碰到的路径整份捕获（照官方 dsh-workspace-changes 的 captureFile，
 * 非 git 目录），按内容 SHA-1 存进 `captures/`；恢复到第 N 轮开始前时，对第 N
 * 轮及以后碰过的每个路径取最早那一轮的「改动前」捕获写回，`absent` 就删。命令行改的文件
 * 不经过文件工具，不记。预览和恢复共用一个恢复计划（planFilesRestore）：目录符号链接出
 * 工作区的跳过（unsafe-path）、现在超过上限的文件不改不删（oversized）、副本内容对不上
 * 的不写回（changed-after）。本模块不 import 任何 @deepseek-ai 包，`node --test` 直接可跑。
 */
import { createHash, randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, open, readdir, readlink, realpath, rename, rm, rmdir, stat, symlink, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { batchBlobs, blobBytes, canonicalPath, codedError } from './checkpoints-git.js'

/** git 判断二进制时看的前几个字节数（照官方）。 */
const BINARY_PROBE_BYTES = 8_000

/**
 * 捕获里的路径是不是安全的相对路径（相对会话工作目录、`/` 分隔、不越界）。jsonl 是磁盘
 * 文件，读回来要核对，免得坏记录把恢复写到工作目录外面。
 * @param {string} path 路径。
 * @returns {boolean} 安全时 true。
 */
export function safeRelative(path) {
  if (typeof path !== 'string' || path === '' || isAbsolute(path) || path.includes('\\')) return false
  return path.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..' && segment.toLowerCase() !== '.git')
}

/**
 * 进程路径换成相对工作目录的 `/` 路径；不在工作目录里的答 undefined（工作目录外的文件不记）。
 * @param {string} root 会话工作目录（规范拼法）。
 * @param {string} absolute 文件的绝对路径（规范拼法）。
 * @returns {string | undefined} 相对路径。
 */
export function relativeInside(root, absolute) {
  const rel = relative(root, absolute)
  if (rel === '' || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) return undefined
  const posix = rel.split(sep).join('/')
  return safeRelative(posix) ? posix : undefined
}

/**
 * 有界地读一个路径：最多读 maxBytes + 1 字节。不存在（或父路径不是目录）答 absent；不是普通文件（目录等）答
 * undefined；超过上限答 oversized（不留内容）；否则带上内容和权限位。
 * @param {string} absolute 文件的绝对路径。
 * @param {number} maxBytes 字节上限。
 * @returns {Promise<{ kind: 'file', bytes: Buffer, mode: number } | { kind: 'absent' } | { kind: 'oversized' } | { kind: 'unsafe' } | undefined>} 读到的；符号链接记 unsafe。
 * @throws 打开或读失败（不是「不存在」）时。
 */
async function readBounded(absolute, maxBytes) {
  let handle
  try {
    const entry = await lstat(absolute)
    if (entry.isSymbolicLink()) return { kind: 'unsafe' }
    if (!entry.isFile()) return undefined
    handle = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch (error) {
    if (error?.code === 'ELOOP') return { kind: 'unsafe' }
    if (error?.code === 'EISDIR') return undefined
    // 父路径不是目录（ENOTDIR）时这个路径同样不可能有文件，和不存在一样记 absent。
    if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error
    return { kind: 'absent' }
  }
  try {
    const info = await handle.stat()
    if (!info.isFile()) return undefined
    if (info.size > maxBytes) return { kind: 'oversized' }
    if (maxBytes === Infinity) return { kind: 'file', bytes: await handle.readFile(), mode: info.mode & 0o777 }
    const probe = Buffer.allocUnsafe(Math.min(info.size + 1, maxBytes + 1))
    let length = 0
    while (length < probe.length) {
      const { bytesRead } = await handle.read(probe, length, probe.length - length, length)
      if (bytesRead === 0) break
      length += bytesRead
    }
    if (length !== info.size) throw codedError('file-size-changed', '读取期间文件大小发生变化', { target: absolute })
    return { kind: 'file', bytes: probe.subarray(0, length), mode: info.mode & 0o777 }
  } finally {
    await handle.close()
  }
}

/** 内容的 SHA-1（副本的文件名）。 */
const sha1Of = bytes => createHash('sha1').update(bytes).digest('hex')

/**
 * 存一个路径此刻的内容（照官方 captureFile）：超过上限记 oversized（不存内容），不存在记
 * absent，不是普通文件答 undefined 不记；副本按内容 SHA-1 命名，先写临时文件、校验大小、
 * 再改名过去——崩溃留下的半截副本会被完整内容顶掉，不能按名字信任。
 * @param {string} absolute 文件的绝对路径。
 * @param {string} directory captures/ 目录（不存在就建）。
 * @param {number} maxBytes 单个文件的字节上限。
 * @returns {Promise<{ kind: 'file', sha1: string, mode: number } | { kind: 'absent' } | { kind: 'oversized' } | undefined>} 捕获。
 * @throws 读写失败（不是「不存在」）时。
 */
export async function captureFile(absolute, directory, maxBytes) {
  const read = await readBounded(absolute, maxBytes)
  if (read?.kind === 'unsafe') return undefined
  if (read?.kind !== 'file') return read
  await saveBytes(directory, read.bytes)
  return describe(read)
}

export async function saveBytes(directory, bytes) {
  const sha1 = sha1Of(bytes)
  await mkdir(directory, { recursive: true })
  const temp = join(directory, '.tmp-' + randomUUID())
  try {
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 })
    if ((await stat(temp)).size !== bytes.length) throw codedError('backup-incomplete', '文件备份不完整')
    await rename(temp, join(directory, sha1))
  } finally {
    await rm(temp, { force: true })
  }
}

/**
 * 恢复到第 N 轮开始前要写回的目标：第 N 轮及以后碰过的每个路径，取最早碰过它的那一轮
 * 的「改动前」捕获（纯函数）。最早那一轮缺少原件，或旧记录无法确认是新建的，返回跳过的原因。
 * @param {{ turn: number, kind: string, captures?: Record<string, object> }[]} entries 检查点记录（按 turn 升序）。
 * @param {number} turn 第 N 轮。
 * @param {Set<number>} [elsewhere] 确认未使用此目录的轮次。
 * @returns {Map<string, object>} 路径 → 捕获。
 */
export function restoreTargets(entries, turn, elsewhere = new Set()) {
  const targets = new Map()
  let next = turn
  for (const entry of entries) {
    if (entry.turn < turn || !entry.captures) continue
    while (next < entry.turn && elsewhere.has(next)) next++
    const missing = next < entry.turn
    if (!missing) next = entry.turn + 1
    const record = (path, capture) => {
      if (!targets.has(path) && safeRelative(path)) targets.set(path, missing ? { kind: 'missing-turn' } : capture)
    }
    for (const path of entry.gaps ?? []) record(path, { kind: 'missing-original' })
    for (const [path, capture] of Object.entries(entry.captures)) {
      // 旧记录没有写入确认。已保存的原件仍可写回；当时不存在的文件可能是用户后来新建的，不列入删除。
      const unsure = capture.kind === 'absent' && entry.unconfirmed?.has(path)
      record(path, unsure ? { kind: 'unconfirmed' } : capture)
    }
    // 没有写入确认，也没有轮末核对结果。后续副本不能证明此前的文件状态。
    for (const path of entry.pending?.keys() ?? []) record(path, { kind: 'pending-write' })
  }
  return targets
}

/** 文本的行数（最后一行没有换行也算一行；空文本是 0 行）。 */
const linesOf = text => (text === '' ? [] : (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n'))

/**
 * 「现在 → 检查点」的行数：去掉首尾相同的行，中间整段算改动。单处改动是准数；多处分散的
 * 改动会把中间没变的行也算进去（只多不少）。二进制（前 8000 字节里有 NUL）两边都记 0。
 * @param {Buffer | null} now 现在的内容；不存在是 null。
 * @param {Buffer | null} target 检查点的内容；不存在是 null。
 * @returns {{ added: number, deleted: number, binary: boolean }} 恢复会加回去的行数和拿掉的行数。
 */
export function lineCounts(now, target) {
  const binary = [now, target].some(bytes => bytes !== null && bytes.subarray(0, BINARY_PROBE_BYTES).includes(0))
  if (binary) return { added: 0, deleted: 0, binary: true }
  const before = linesOf(now === null ? '' : now.toString('utf8'))
  const after = linesOf(target === null ? '' : target.toString('utf8'))
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1
  let endBefore = before.length
  let endAfter = after.length
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore -= 1
    endAfter -= 1
  }
  return { added: endAfter - start, deleted: endBefore - start, binary: false }
}

// 文件与目录互换时，父路径和相关子路径共用一次检查。相邻的独立文件不受影响。
export function fileSwaps(items) {
  const paths = new Map(items.map(item => [item.path, item]))
  const groups = new Map()
  for (const item of items) {
    for (let i = item.path.indexOf('/'); i >= 0; i = item.path.indexOf('/', i + 1)) {
      const parent = paths.get(item.path.slice(0, i))
      if (!parent) continue
      if (!groups.has(parent)) groups.set(parent, [parent])
      groups.get(parent).push(item)
      break
    }
  }
  return groups.values()
}

// 删除文件只会顺带移除它的空父目录。不能指望其他文件、链接或无关的空目录消失。
export async function directoryClears(root, path, deletes) {
  const parents = new Set()
  for (const file of deletes) {
    if (!file.startsWith(path + '/')) continue
    for (let i = file.lastIndexOf('/'); i >= path.length; i = file.lastIndexOf('/', i - 1)) {
      parents.add(file.slice(0, i))
    }
  }
  const inspect = async dir => {
    if (dir !== path && !parents.has(dir)) return false
    const absolute = join(root, dir)
    if (!(await lstat(absolute)).isDirectory()) return false
    const children = await readdir(absolute, { withFileTypes: true })
    if (!children.length) return dir === path
    for (const child of children) {
      const name = dir + '/' + child.name
      if (child.isDirectory()) {
        if (!await inspect(name)) return false
      } else if (!child.isFile() || !deletes.has(name)) return false
    }
    return true
  }
  try {
    return !await parentBoundary(root, path) && await inspect(path)
  } catch {
    return false
  }
}

// 先核对文件实体，再核对目录项。硬链接可以共享同一个实体，但各有独立名称。
async function fileSpellings(root, targets) {
  const groups = new Map(), names = new Map()
  if (targets.size < 2) return names
  for (const path of targets.keys()) {
    if (await parentBoundary(root, path)) continue
    const absolute = join(root, path)
    let info
    try {
      info = await lstat(absolute, { bigint: true })
    } catch (error) {
      if (!missing(error)) throw error
      continue
    }
    if (!info.isFile()) continue
    const id = identity(info)
    if (!groups.has(id)) groups.set(id, { paths: [], links: info.nlink })
    groups.get(id).paths.push(path)
  }
  for (const { paths, links } of groups.values()) {
    if (paths.length < 2) continue
    const entries = new Set()
    for (const path of paths) {
      try {
        entries.add(relativeInside(root, await realpath(join(root, path))))
      } catch {
        entries.clear()
        break
      }
    }
    if (links >= paths.length && paths.every(path => entries.has(path))) continue
    const [actual] = entries
    const originals = paths.filter(path => targets.get(path).kind !== 'absent')
    const keep = originals[0] ?? actual
    const blocked = entries.size !== 1 || !paths.includes(actual) || originals.length > 1 ||
      paths.some(path => dirname(path) !== dirname(actual))
    for (const path of paths) {
      if (blocked) names.set(path, { blocked: true })
      else if (path !== keep) names.set(path, { omit: true })
      else if (path !== actual) names.set(path, { from: actual })
    }
  }
  return names
}

/**
 * files 种类的恢复计划（预览和恢复共用同一个）：逐个路径定 action。
 * 跳过无法确认的文件和受阻的互换。父目录经符号链接解析出了工作区（unsafe-path，跟着链接写会改到外面的文件）；
 * 现在的文件超过上限（oversized，改了或删了都存不进「恢复前」检查点，找不回）；副本内容
 * 和记录的 SHA-1 对不上（changed-after，被截断的副本写回只会毁文件）。和现在一样的路径
 * 不列（内容连权限位都相同才一样）。
 * @param {string} root 会话工作目录。
 * @param {string} capturesDir captures/ 目录。
 * @param {Map<string, object>} targets restoreTargets 的结果。
 * @param {number} maxBytes 单个文件的字节上限。
 * @returns {Promise<{ path: string, target: object, action: 'restore' | 'delete' | 'skip', reason?: string, current?: object, wanted?: Buffer }[]>} 按路径排的计划。
 */
export async function planFilesRestore(root, capturesDir, targets, maxBytes) {
  const plan = []
  // root 先按符号链接解析成规范拼法再比（macOS 的临时目录就在 /var → /private/var 上）。
  const base = await canonicalPath(root)
  const names = await fileSpellings(base, targets)
  // 只把本次能删除的普通文件视作可让出的父路径。发布时还会重新核对它是否真的已让出。
  const deletes = new Set()
  const ordered = [...targets].sort(([, x], [, y]) => Number(y.kind === 'absent') - Number(x.kind === 'absent'))
  for (const [path, target] of ordered) {
    const absolute = join(base, path)
    const name = names.get(path)
    if (name?.omit) continue
    if (['missing-original', 'unconfirmed', 'pending-write', 'missing-turn'].includes(target.kind)) {
      plan.push({ path, target, action: 'skip', reason: target.kind })
      continue
    }
    if (name?.blocked) {
      plan.push({ path, target, action: 'skip', reason: 'name-unverified' })
      continue
    }
    const boundary = await parentBoundary(base, path, deletes, target.kind === 'absent')
    if (boundary && boundary !== 'absent') {
      plan.push({ path, target, action: 'skip', reason: boundary })
      continue
    }
    if (target.kind === 'oversized') {
      plan.push({ path, target, action: 'skip', reason: 'oversized' })
      continue
    }
    const current = boundary === 'absent' ? { kind: 'absent' } : await readBounded(absolute, maxBytes)
    if (current?.kind === 'unsafe') {
      plan.push({ path, target, action: 'skip', reason: 'unsafe-path' })
      continue
    }
    if (current?.kind === 'oversized') {
      plan.push({ path, target, action: 'skip', reason: 'oversized' })
      continue
    }
    if (target.kind === 'absent') {
      if (current === undefined || current.kind === 'absent') continue
      deletes.add(path)
      plan.push({ path, target, action: 'delete', current })
      continue
    }
    if (current === undefined && !await directoryClears(base, path, deletes)) {
      plan.push({ path, target, action: 'skip', reason: 'path-blocked' })
      continue
    }
    const copy = join(capturesDir, target.sha1)
    const saved = await readBounded(copy, maxBytes).catch(() => undefined)
    if (saved?.kind === 'oversized') {
      plan.push({ path, target, action: 'skip', reason: 'oversized' })
      continue
    }
    const wanted = saved?.kind === 'file' ? saved.bytes : null
    if (wanted === null || sha1Of(wanted) !== target.sha1) {
      plan.push({ path, target, action: 'skip', reason: 'changed-after' })
      continue
    }
    if (name?.from) {
      if (current?.kind !== 'file') {
        plan.push({ path, target, action: 'skip', reason: 'name-unverified' })
        continue
      }
      current.spelling = name.from
    } else if (current?.kind === 'file' && sha1Of(current.bytes) === target.sha1 && current.mode === target.mode) continue
    plan.push({ path, target, action: 'restore', current: current ?? { kind: 'directory' }, wanted })
  }
  for (const group of fileSwaps(plan)) {
    if (!group.some(item => item.action === 'skip')) continue
    for (const item of group) {
      if (item.action !== 'skip') Object.assign(item, { action: 'skip', reason: 'path-blocked' })
    }
  }
  const order = { delete: 0, restore: 1, skip: 2 }
  return plan.sort((a, b) => order[a.action] - order[b.action] || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

/**
 * 预览沿用执行顺序，先删除再恢复，最后列跳过的项。
 * @param {string} root 会话工作目录。
 * @param {string} capturesDir captures/ 目录。
 * @param {Map<string, object>} targets restoreTargets 的结果。
 * @param {number} maxBytes 单个文件的字节上限。
 * @returns {Promise<{ path: string, action: string, added: number, deleted: number, binary: boolean, reason?: string }[]>} 文件列表。
 */
export async function previewFiles(root, capturesDir, targets, maxBytes, prepared) {
  const plan = prepared ?? await planFilesRestore(root, capturesDir, targets, maxBytes)
  return plan.map(({ path, action, reason, current, wanted }) => {
    if (action === 'skip') return { path, action, added: 0, deleted: 0, binary: false, reason }
    return { path, action, ...(current?.spelling && { from: current.spelling }),
      ...lineCounts(current?.kind === 'file' ? current.bytes : null, wanted ?? null) }
  })
}

/** 清单和日志只记录类型、内容摘要及权限，文件正文留在本机。 */
export function describe(read) {
  if (!read) return { kind: 'absent' }
  if (!read.bytes) return { kind: read.kind }
  return { kind: read.kind, sha1: sha1Of(read.bytes), mode: read.mode, ...(read.spelling && { spelling: read.spelling }) }
}

export function matches(left, right) {
  return !!left && !!right && left.kind === right.kind && left.sha1 === right.sha1 && left.mode === right.mode
    && left.spelling === right.spelling
}

const conflict = () => Object.assign(codedError('file-changed', '文件已变化'), { code: 'checkpoint-changed' })
const missing = error => error.code === 'ENOENT' || error.code === 'ENOTDIR'

/** 逐级查到文件的父目录。.git 目录、链接工作树的 .git 文件都划定独立的写入范围。 */
async function parentBoundary(root, path, deletes, wantAbsent = false) {
  if (!safeRelative(path)) return 'unsafe-path'
  let parent = root
  for (const segment of path.split('/').slice(0, -1)) {
    parent = join(parent, segment)
    try {
      const info = await lstat(parent)
      // 普通文件下不可能还有子路径，删除目标已满足。链接不能作此推断。
      if (wantAbsent && info.isFile()) return 'absent'
      if (!info.isDirectory()) {
        if (deletes?.has(relativeInside(root, parent))) return 'absent'
        return info.isFile() ? 'path-blocked' : 'unsafe-path'
      }
    } catch (error) {
      if (missing(error)) return 'absent'
      throw error
    }
    try {
      await lstat(join(parent, '.git'))
      return 'nested-repo'
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
}

/** 不缓存上级目录的检查结果，预览与实际发布之间可能出现新工作树。 */
export async function diskFile(root, path, maxBytes = Infinity, deletes) {
  const boundary = await parentBoundary(root, path, deletes)
  if (boundary === 'unsafe-path' || boundary === 'path-blocked') throw conflict()
  if (boundary) return { kind: boundary }
  const absolute = join(root, path)
  const read = await readBounded(absolute, maxBytes)
  if (read?.kind === 'unsafe' && maxBytes === Infinity) {
    return { kind: 'link', bytes: await readlink(absolute, { encoding: 'buffer' }), mode: 0o777 }
  }
  return read ?? { kind: 'directory' }
}

/** Git 只记录所有者可执行位。切换为可执行时，不向没有读取权限的组或其他人授予执行权限。 */
function gitFileMode(mode, current) {
  const executable = mode === '100755'
  if (current.kind !== 'file') return (executable ? 0o777 : 0o666) & ~process.umask()
  if (executable === !!(current.mode & 0o100)) return current.mode
  return executable ? current.mode | 0o100 | ((current.mode & 0o044) >> 2) : current.mode & ~0o111
}

export async function gitTarget(git, workspace, oid, mode, current, batch) {
  if (mode === '000000') return { kind: 'absent' }
  if (!['100644','100755','120000'].includes(mode)) throw conflict()
  const bytes = batch?.get(oid) ?? await blobBytes(git, workspace, oid)
  if (mode === '120000') return { kind: 'link', mode: 0o777, bytes }
  // 旧版撤销需要先读出旧树记录的预期状态，只有实际写入目标才按现有权限计算。
  return { kind: 'file', mode: current ? gitFileMode(mode, current) : parseInt(mode.slice(-3), 8), bytes }
}

/** Git 负责找候选项。当前内容按磁盘读取，绝不把索引里的旧对象当成备份。 */
export async function gitFiles(git, workspace, plan) {
  const rows = new Map(plan.raw.map(row => [row.path, row]))
  // 原件无法核对或当前文件必须保留时，依赖它的文件与目录互换也要跳过。
  const protectedReasons = new Set(['unverified-bytes', 'sparse', 'sparse-before', 'ignored-before', 'ignore-unverified', 'predates-checkpoint'])
  const uncertain = new Set(plan.skipped.filter(item => protectedReasons.has(item.reason)).map(item => item.path))
  if (uncertain.size) {
    const blocked = new Set()
    const omitted = plan.skipped.filter(item => uncertain.has(item.path) && !rows.has(item.path))
    for (const group of fileSwaps([...plan.raw, ...omitted])) {
      if (!group.some(item => uncertain.has(item.path))) continue
      for (const item of group) blocked.add(item.path)
    }
    const keep = path => {
      if (!blocked.has(path)) return true
      plan.skipped.push({ path, reason: 'path-blocked' })
      return false
    }
    plan.deletes = plan.deletes.filter(keep)
    plan.writes = plan.writes.filter(keep)
  }
  const deletes = new Set(plan.deletes)
  const items = []
  const removed = new Map()
  const batch = await batchBlobs(git, workspace, [...new Set(plan.writes.map(path => rows.get(path).newSha))])
  for (const path of [...plan.deletes, ...plan.writes]) {
    const row = rows.get(path)
    const current = await diskFile(workspace.root, path, Infinity, deletes)
    if (current.kind === 'nested-repo') {
      plan.skipped.push({ path, reason: current.kind })
      continue
    }
    const target = await gitTarget(git, workspace, row.newSha, row.newMode, current, batch)
    let before = describe(current)
    const after = describe(target)
    // 大小写不敏感卷上的改名是先删旧名再写新名，两者可能指向同一文件。
    const spelling = path.normalize('NFC').toLowerCase()
    if (deletes.has(path)) removed.set(spelling, path)
    else if (removed.has(spelling) && before.kind !== 'absent') {
      const name = join(workspace.root, path)
      if (await canonicalPath(name) === await canonicalPath(join(workspace.root, removed.get(spelling)))) before = { kind: 'absent' }
    }
    if (!matches(before, after)) items.push({ path, before, after, wanted: target.bytes })
  }
  return items
}

export async function readCopy(capturesDir, state, maxBytes) {
  if (state.kind === 'absent') return
  const copy = await readBounded(join(capturesDir, state.sha1), maxBytes)
  if (copy?.kind !== 'file' || sha1Of(copy.bytes) !== state.sha1) throw codedError('backup-missing', '文件副本缺失或损坏')
  return copy.bytes
}

async function emptyDirectory(dir, keep) {
  if (keep?.has(dir)) throw conflict()
  for (const child of await readdir(dir, { withFileTypes: true })) {
    if (!child.isDirectory()) throw conflict()
    await emptyDirectory(join(dir, child.name), keep)
  }
  await rmdir(dir)
}

export const writeReason = error => {
  if (['ENOSPC', 'EDQUOT'].includes(error.code)) return 'disk-full'
  if (['EPERM', 'EACCES', 'EROFS'].includes(error.code)) return 'permission-denied'
  if (['EBUSY', 'ETXTBSY'].includes(error.code)) return 'file-busy'
  return 'write-failed'
}

/**
 * 每次只发布一个路径。预览与临时文件准备完毕后各核对一次，绝不沿符号链接写。
 * 删除先把原件移到同目录的唯一临时路径，日志确认后才清理。
 */
export async function publishFile(item, { root, keep, maxBytes = Infinity, capturesDir, check, prepare, commit }) {
  const { path, before, after } = item
  const absolute = join(root, path), parent = dirname(absolute)
  const removing = after.kind === 'absent'
  const spelling = before.spelling ?? after.spelling
  if (spelling !== undefined && (!safeRelative(spelling) || dirname(spelling) !== dirname(path) || (before.spelling && after.spelling) ||
    before.kind !== 'file' || after.kind !== 'file')) throw conflict()
  const source = join(root, before.spelling ?? path), destination = join(root, after.spelling ?? path)
  const verify = async () => {
    const current = await diskFile(root, path, maxBytes)
    if (current.kind === 'nested-repo') throw Object.assign(codedError('nested-repo', '路径属于另一个仓库'), { code: 'nested-repo' })
    if (spelling) {
      if (current.kind !== 'file' || !(await lstat(destination)).isFile() ||
        await realpath(source) !== source || await realpath(destination) !== source) throw conflict()
      current.spelling = before.spelling
    }
    if (!matches(before, describe(current)) && !(before.kind === 'directory' && current.kind === 'absent')) throw conflict()
    return current
  }
  await check?.()
  const current = await verify()
  if (current.bytes && capturesDir) await saveBytes(capturesDir, current.bytes)
  const temp = join(parent, '.dwb-restore-' + randomUUID())
  let staged = false
  try {
    if (!removing) {
      const bytes = item.wanted ?? await readCopy(capturesDir, after, maxBytes)
      if (sha1Of(bytes) !== after.sha1) throw conflict()
      await check?.()
      await mkdir(parent, { recursive: true })
      try {
        if (after.kind === 'link') await symlink(bytes, temp)
        else await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 })
        staged = true
      } catch (error) {
        // writeFile 可能已独占创建临时文件，随后因磁盘满而失败。
        staged = error.code !== 'EEXIST' && after.kind === 'file'
        throw error
      }
      if (after.kind === 'file') await chmod(temp, after.mode)
    }
    if (prepare) {
      const info = await lstat(removing ? absolute : temp, { bigint: true })
      await prepare({ path, before: before.kind === 'directory' ? { kind: 'absent' } : before, after,
        temp: relativeInside(root, temp), id: identity(info) })
    }
    await check?.()
    const now = await verify()
    if (now.kind === 'directory') {
      if (removing || keep?.has(absolute)) throw conflict()
      if (maxBytes === Infinity) await emptyDirectory(absolute, keep)
      else {
        // 文件副本只替换预览中已核对的空目录。期间出现任何子项时，rmdir 会保留整个目录。
        try { await rmdir(absolute) } catch (error) {
          if (error.code === 'ENOTEMPTY' || error.code === 'EEXIST') throw conflict()
          throw error
        }
      }
    }
    await check?.()
    if (removing) await rename(absolute, temp)
    else if (spelling) {
      // 直接覆盖会保留现有拼法。先给原件改名，正文已在临时文件中准备好，写回失败仍可改回原名。
      await rename(source, destination)
      try {
        if (await realpath(destination) !== destination) throw conflict()
        await rename(temp, destination)
      } catch (error) {
        await rename(destination, source)
        throw error
      }
    } else await rename(temp, absolute)
    staged = false
    await commit?.(path)
    if (removing) {
      await rm(temp, { force: true })
      for (let dir = parent; dir !== root && !keep?.has(dir); dir = dirname(dir)) {
        try { await rmdir(dir) } catch { break }
      }
    }
  } finally {
    if (staged) await rm(temp, { force: true }).catch(() => {})
  }
}

export const identity = stat => [stat.dev, stat.ino, stat.birthtimeNs].join(':')

/** 进程若恰好停在改名和日志确认之间，只按同一实体已经到达目的路径的证据补认该项。 */
export async function published(root, pending) {
  const path = pending.after.kind === 'absent' ? pending.temp : pending.path
  try {
    const info = await lstat(join(root, path), { bigint: true })
    return identity(info) === pending.id
  } catch { return false }
}

/** 日志追加中断时只清理能证明是本次暂存的同一实体。 */
export async function clearStaged(root, record, check) {
  if (dirname(record.temp) !== dirname(record.path) || !/^\.dwb-restore-[a-f0-9-]{36}$/.test(basename(record.temp))) return
  try {
    const path = join(root, record.temp)
    if (await parentBoundary(root, record.temp)) return
    if (identity(await lstat(path, { bigint: true })) === record.id && !check()) await rm(path, { force: true })
  } catch { /* 内容和身份无法再确认时，不清理。 */ }
}
