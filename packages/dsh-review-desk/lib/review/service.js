/** 改动审阅的宿主服务：核对坐标，按 DSH 的改动记录反向应用，写回文件，留回退记录，撤销回退。拒绝时返回错误码和参数，网页端按界面语言从词典取字；会话运行中一律拒绝，免得和正在改同一文件的模型互相踩。 */

import { chmod, copyFile, link, lstat, mkdir, open, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { isUtf8 } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import { canonicalPath } from '../checkpoints-git.js'
import { linesToText, textToLines } from './lines.js'
import { forwardHunk, reverseHunk, reverseHunks } from './revert.js'
import { describeRevert, hunkRange, reviewHunkDigest } from './copy.js'

// All review services and sessions share a queue for the normalized file target.
const fileQueues = new Map()
async function serialPath(path, operation) {
  const normalized = resolve(path)
  const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized
  const task = (fileQueues.get(key) ?? Promise.resolve()).then(operation)
  const settled = task.catch(() => {})
  fileQueues.set(key, settled)
  try { return await task } finally { if (fileQueues.get(key) === settled) fileQueues.delete(key) }
}

/** 记录的目标必须仍是原来的规范路径；缺失目标允许恢复，链接不能代替目标或父目录。 */
async function checkPath(path) {
  if (await canonicalPath(dirname(path)) !== dirname(path)) throw new Error('review path changed')
  try {
    const entry = await lstat(path)
    if (entry.isSymbolicLink()) throw new Error('review path changed')
    if (!entry.isFile()) throw new Error('review target is not a regular file')
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
}

const changedFile = () => Object.assign(new Error('review file changed'), { code: 'review-changed' })

/**
 * 回退对不上现状时的错误码和参数。
 * @param {string} file 文件的显示路径。
 * @param {boolean} whole 是否回退整个文件。
 * @param {{ start: number, end: number } | undefined} range 对不上的行区间；整文件不给。
 * @param {boolean} absentNow 文件现在已经不在了（这一轮结束时还在）。
 * @returns {[string, object]} 错误码和参数。
 */
function conflictOf(file, whole, range, absentNow) {
  const scope = whole ? 'file' : 'hunk'
  if (absentNow) return [`conflict-gone-${scope}`, { file }]
  if (range === undefined) return [`conflict-changed-${scope}`, { file }]
  return ['conflict-lines', { file, ...range }]
}

// 先保留实际要替换的文件，再比内容。新建与恢复都只发布到空位。
async function publishFile(path, expected, temp, verify, store) {
  await checkPath(path)
  const held = resolve(dirname(path), '.dwb-held-' + randomUUID())
  const move = expected.kind === 'file'
  const original = move ? await store.retainOriginal(path, expected) : undefined
  verify()
  if (move) await rename(path, held).catch(error => { throw error.code === 'ENOENT' ? changedFile() : error })
  try {
    if (move) {
      const info = await lstat(held)
      if (info.ino !== original.ino || info.dev !== original.dev) throw changedFile()
      const actual = await readState(defaultIo(), held)
      if (!sameState(actual, expected) || actual.mode !== expected.mode) throw changedFile()
    }
    await checkPath(path)
    verify()
    if (temp) await link(temp, path).catch(error => { throw error.code === 'EEXIST' ? changedFile() : error })
  } catch (error) {
    if (move) {
      await link(held, path).catch(async failure => {
        if (failure.code !== 'EEXIST' && (await lstat(held)).isFile()) {
          try { await copyFile(held, path, constants.COPYFILE_EXCL); return } catch {}
        }
        throw Object.assign(new Error('review original held'), { code: 'review-held', held })
      })
      await rm(held).catch(() => {})
    }
    throw error
  }
  const result = {}
  if (move) {
    // 发布已经完成。清理失败不能将其伪装成写入失败、删掉撤销记录。
    await rm(held).catch(() => { result.cleanupFailed = true })
    const latest = await readState(defaultIo(), original.file).catch(() => null)
    if (original.external || !latest || !sameState(latest, expected) || latest.mode !== expected.mode) result.recoveryPath = original.file
  }
  return result
}

/** 默认文件操作不跟随链接；原子替换保留已捕获权限。 */
const defaultIo = store => ({
  readFile: async (path) => {
    await checkPath(path)
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      if (!(await file.stat()).isFile()) throw new Error('review target is not a regular file')
      const bytes = await file.readFile()
      if (!isUtf8(bytes)) throw Object.assign(new Error('review target is not valid UTF-8'), { code: 'review-not-utf8' })
      return bytes.toString('utf8')
    } finally { await file.close() }
  },
  writeFile: async (path, text, mode, expected, verify) => {
    await checkPath(path)
    await mkdir(dirname(path), { recursive: true })
    const temp = resolve(dirname(path), '.dwb-review-' + randomUUID())
    let result
    try {
      await writeFile(temp, text, { encoding: 'utf8', mode, flag: 'wx' })
      if (mode !== undefined) await chmod(temp, mode & 0o777)
      result = await publishFile(path, expected, temp, verify, store)
      return result
    } finally {
      await rm(temp, { force: true }).catch(() => { if (result) result.cleanupFailed = true })
    }
  },
  modeOf: async (path) => {
    try {
      return (await stat(path)).mode & 0o777
    } catch {
      return undefined
    }
  },
  deleteFile: (path, expected, verify) => publishFile(path, expected, undefined, verify, store),
})

/** 读文件现在的状态：不在也算一种状态。在的带上权限位（撤销回退要照原样恢复）。 */
async function readState(io, path) {
  try {
    const [text, mode] = await Promise.all([io.readFile(path), io.modeOf(path)])
    return { kind: 'file', text, mode }
  } catch (error) {
    if (error?.code === 'ENOENT') return { kind: 'absent' }
    throw error
  }
}

/** 把一种文件状态写回去：不在就删掉文件；带着记录里的权限位新建（比如撤销对新建文件的回退，恢复模型建文件时的 0600）。 */
async function writeState(io, path, state, expected, verify) {
  verify()
  if (state.kind === 'absent') return io.deleteFile(path, expected, verify)
  return io.writeFile(path, state.text, state.mode, expected, verify)
}

/** 两种文件状态是否一致（撤销回退前核对用）。 */
const sameState = (left, right) =>
  left.kind === right.kind && (left.kind === 'absent' || left.text === right.text)

/**
 * 建改动审阅服务。
 * @param {object} deps 依赖，测试注入假的。
 * @param {{ summary(sessionId: string, seq: number): object | undefined, diff(sessionId: string, seq: number, index: number, signal?: AbortSignal): Promise<object | undefined> }} deps.changes DSH 的改动记录服务（ctx.workspaceChanges）。
 * @param {(sessionId: string) => boolean} deps.isRunning 会话是否正在运行一轮。
 * @param {ReturnType<typeof import('./store.js').createRevertStore>} deps.store 回退记录存取器。
 * @param {object} [deps.io] 文件读写，默认用宿主文件系统。
 * @param {(cwd: string, path: string) => string | Promise<string>} [deps.resolvePath] 从改动摘要解析文件绝对路径，默认先规范工作目录。
 * @returns {{ revert(coord: object, signal?: AbortSignal): Promise<object>, undo(coord: object): Promise<object>, state(coord: object): Promise<object> }} 服务；revert/undo 成功返回 { ok: true, display, description }，失败返回 { ok: false, status, reason, code, params? }；state 返回 { ok: true, reverts }。
 */
export function createReviewService({ changes, isRunning, store, io = defaultIo(store), resolvePath = async (cwd, path) => resolve(await realpath(cwd), path) }) {
  const fail = (status, reason, code, params) => ({ ok: false, status, reason, code, ...(params === undefined ? {} : { params }) })
  const conflict = (...args) => fail(409, 'conflict', ...conflictOf(...args))
  const running = op => fail(409, 'running', op === 'undo' ? 'running-undo' : 'running')
  const unreadable = (file, error) => (error?.code === 'review-not-utf8'
    ? fail(500, 'read-failed', 'not-utf8', { file })
    : fail(500, 'read-failed', 'read-failed', { file, reason: String(error?.message ?? error) }))
  const verify = (sessionId, signal, op) => () => {
    if (signal?.aborted) throw Object.assign(new Error('cancelled'), { result: fail(409, 'cancelled', 'cancelled') })
    if (isRunning(sessionId)) throw Object.assign(new Error('running'), { result: running(op) })
  }

  return {
    /**
     * 回退一处改动或整个文件：核对改动记录和文件现状，反向应用，写回，留回退记录。
     * @param {{ sessionId: string, seq: number, fileIndex: number, hunkIndex: number | null, hunkDigest?: string }} coord 整文件的 hunkIndex 为 null。网页逐块回退传入所见摘要。
     * @param {AbortSignal} [signal] 取消信号，透传给改动记录服务。
     */
    async revert({ sessionId, seq, fileIndex, hunkIndex, hunkDigest }, signal) {
      if (isRunning(sessionId)) return running('revert')
      const summary = changes.summary(sessionId, seq)
      if (summary === undefined) {
        return fail(404, 'summary-gone', 'summary-gone')
      }
      const file = summary.files[fileIndex]
      if (file === undefined) return fail(404, 'file-index', 'file-index')
      let diff
      try {
        diff = await changes.diff(sessionId, seq, fileIndex, signal)
      } catch (error) {
        return fail(500, 'read-failed', 'changes-read-failed', { reason: String(error?.message ?? error) })
      }
      if (diff === undefined) {
        return fail(404, 'summary-gone', 'summary-gone')
      }
      if (diff.kind !== 'text') {
        return diff.kind === 'binary'
          ? fail(409, 'binary', 'binary')
          : fail(409, 'oversized', 'oversized')
      }
      if (hunkDigest !== undefined && hunkDigest !== reviewHunkDigest(diff, hunkIndex)) {
        return fail(409, 'conflict', 'hunk-changed')
      }
      if (hunkIndex === null && diff.before === diff.after && !diff.hunks.length) {
        return fail(409, 'conflict', 'no-text-change')
      }
      const hunk = hunkIndex === null ? null : diff.hunks[hunkIndex] ?? null
      if (hunkIndex !== null && hunk === null) return fail(404, 'hunk-index', 'hunk-index')
      const path = await resolvePath(summary.cwd, file.path)
      return serialPath(path, async () => {
        if (signal?.aborted) return fail(409, 'cancelled', 'cancelled')
        if (isRunning(sessionId)) return running('revert')
        const coord = { sessionId, seq, fileIndex, hunkIndex }
        if (await store.load(coord)) return conflict(file.display, hunk === null)
        let current
        try {
          current = await readState(io, path)
        } catch (error) {
          return unreadable(file.display, error)
        }
        const whole = hunk === null
        if (typeof diff.after === 'boolean' && diff.after !== (current.kind === 'file')) {
          return conflict(file.display, whole, undefined, current.kind === 'absent')
        }
        const currentLines = current.kind === 'file' ? textToLines(current.text) : []
        let target
        let appliedAt
        if (whole && !diff.after) {
          // 这一轮删掉了这个文件：现在必须也不在才对得上，回退就是把这一轮开始前的内容写回去。
          if (current.kind !== 'absent') return conflict(file.display, true)
          const restored = reverseHunks([], diff.hunks)
          if (!restored.ok) return conflict(file.display, true)
          target = { kind: 'file', text: linesToText(restored.lines) }
        } else if (whole) {
          const reversed = reverseHunks(currentLines, diff.hunks)
          if (!reversed.ok) return conflict(file.display, true)
          if (!diff.before && reversed.lines.length !== 0) {
            // 这一轮新建的文件：回退整个文件是删掉它。改动处之外还有行，说明这一轮之后又加过，删掉会把它们一起丢掉。
            return conflict(file.display, true)
          }
          target = diff.before ? { kind: 'file', text: linesToText(reversed.lines) } : { kind: 'absent' }
        } else {
          const reversed = reverseHunk(currentLines, hunk)
          if (!reversed.ok) {
            return conflict(file.display, false,
              current.kind === 'absent' ? undefined : hunkRange(hunk), current.kind === 'absent')
          }
          target = { kind: 'file', text: linesToText(reversed.lines) }
          appliedAt = reversed.at
        }
        if (target.kind === 'file' && current.kind === 'file') target.mode = current.mode
        const record = {
          kind: 'revert', ...coord, path, operationId: randomUUID(),
          display: file.display, description: describeRevert(hunk), range: hunk === null ? null : hunkRange(hunk),
          before: current, after: target,
          ...(hunk === null ? {} : { hunk, appliedAt }),
        }
        let published
        try {
          published = await store.save(record)
        } catch (error) {
          return fail(500, 'write-failed', 'record-save-failed', { reason: String(error?.message ?? error) })
        }
        let outcome
        try {
          outcome = await writeState(io, path, target, current, verify(sessionId, signal, 'revert'))
        } catch (error) {
          // 写文件失败就撤掉刚存的记录；撤不掉也无所谓，留下的记录对不上现状，撤销时会被拒绝。
          await store.remove(coord, record.operationId).catch(() => { /* 保留无法确认归属的记录 */ })
          if (error.result) return error.result
          if (error.code === 'review-changed') return conflict(file.display, whole)
          if (error.code === 'review-held') return fail(500, 'write-failed', 'revert-held', { file: file.display, held: error.held })
          return fail(500, 'write-failed', 'revert-write-failed', { file: file.display, reason: String(error?.message ?? error) })
        }
        return { ok: true, ...(published?.cleanupFailed ? { cleanupFailed: true } : {}), ...outcome, display: file.display, description: record.description }
      })
    },

    /**
     * 撤销一处回退，删掉记录。「这一处」按这一处正向应用（在现在的行里找回退时写回去的行，换回这一轮结束时的行），同一文件后来回退的别处不碍事；「整个文件」保持整文件核对，现在还是回退后的样子才撤销。回退时写回去的行找不到了就拒绝。
     * 只依赖记录和文件现状，改动记录不在了（DSH 重启过）也能撤销。
     * @param {{ sessionId: string, seq: number, fileIndex: number, hunkIndex: number | null }} coord 回退时的坐标。
     */
    async undo(coord, signal) {
      if (isRunning(coord.sessionId)) return running('undo')
      const initial = await store.load(coord)
      if (initial === undefined) return fail(404, 'no-record', 'no-record')
      return serialPath(initial.path, async () => {
        if (signal?.aborted) return fail(409, 'cancelled', 'cancelled')
        if (isRunning(coord.sessionId)) return running('undo')
        const record = await store.load(coord)
        if (record === undefined) return fail(404, 'no-record', 'no-record')
        if (resolve(record.path) !== resolve(initial.path)) return fail(409, 'undo-changed', 'record-changed')
        let current
        try {
          current = await readState(io, record.path)
        } catch (error) {
          return unreadable(record.display, error)
        }
        let target
        if (current.kind !== record.after.kind) return fail(409, 'undo-changed', 'state-changed')
        if (record.hunkIndex === null) {
          if (!sameState(current, record.after)) {
            return fail(409, 'undo-changed', 'undo-modified', { file: record.display })
          }
          target = record.before
        } else if (sameState(current, record.after)) {
          // 回退之后文件没再动过：按记录原样写回，连末行换行的细节都和回退前一致。
          target = record.before
        } else {
          const currentLines = current.kind === 'file' ? textToLines(current.text) : []
          const redone = forwardHunk(currentLines, record.hunk, record.appliedAt)
          if (!redone.ok) {
            return fail(409, 'undo-changed', 'undo-lines-missing', { file: record.display })
          }
          // 回退前文件不在、正向应用完也没有行（这一轮删掉的文件又被回退整段补了回来）：把文件删掉，回到回退前的状态。
          target = redone.lines.length === 0 && record.before.kind === 'absent'
            ? { kind: 'absent' }
            : { kind: 'file', text: linesToText(redone.lines) }
        }
        if (target.kind === 'file' && current.kind === 'file') target = { ...target, mode: current.mode }
        let outcome, intent
        try {
          intent = await store.beginUndo?.(record, current, target)
          outcome = await writeState(io, record.path, target, current, verify(coord.sessionId, signal, 'undo'))
        } catch (error) {
          await intent?.cancel().catch(() => {})
          if (error.result) return error.result
          if (error.code === 'review-changed') return fail(409, 'undo-changed', 'undo-file-changed')
          if (error.code === 'review-held') return fail(500, 'write-failed', 'undo-held', { file: record.display, held: error.held })
          return fail(500, 'write-failed', 'undo-write-failed', { file: record.display, reason: String(error?.message ?? error) })
        }
        let cleanupFailed = false
        try { await intent?.complete() } catch { cleanupFailed = true }
        try {
          await store.remove(coord, record.operationId)
          await intent?.discard()
        } catch {
          cleanupFailed = true
          // 保留完成标记直到正式记录移除，不能只依赖内存去重。
          if (store.retire) {
            try {
              await store.retire(coord, record.operationId)
              await intent?.discard()
            } catch { /* 下次读取会按操作标识恢复或清理。 */ }
          }
        }
        return { ok: true, ...outcome, ...(cleanupFailed ? { cleanupFailed: true } : {}), display: record.display, description: record.description }
      })
    },

    /**
     * 一个会话某一轮已经回退的坐标，页面重新打开后照它显示「已回退」和「撤销回退」。
     * @param {{ sessionId: string, seq: number }} coord 会话和序号。
     * @returns {Promise<{ ok: true, reverts: { fileIndex: number, hunkIndex: number | null, display: string, description: string }[] }>} 按文件下标、改动处下标排好的坐标。
     */
    async state({ sessionId, seq }) {
      return { ok: true, reverts: await store.list(sessionId, seq) }
    },
  }
}
