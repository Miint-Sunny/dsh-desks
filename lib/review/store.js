/** 回退记录的存取：每条记录一个 JSON 文件，放在插件数据目录（默认 $DSH_HOME/dsh-workbench/review/，见 index.js）下，按会话分目录。记录文件里存回退前后文件的完整内容，「撤销回退」靠它；记录按天数清理（prune），DSH 重启不影响。 */

import { createHash, randomUUID } from 'node:crypto'
import { isUtf8 } from 'node:buffer'
import { constants } from 'node:fs'
import { mkdir, open, readdir, readFile, realpath, lstat, link, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

/**
 * 记录里一份文件状态：文件（内容原样）或不在。
 * @typedef {{ kind: 'file', text: string } | { kind: 'file', base64: string } | { kind: 'absent' }} FileState
 */

// 保留原有文本记录。只有从快照原样恢复的非 UTF-8 文件需要按字节核对撤销。
export function fileState(content, mode) {
  if (typeof content === 'string') return { kind: 'file', text: content, mode }
  return isUtf8(content)
    ? { kind: 'file', text: content.toString('utf8'), mode }
    : { kind: 'file', base64: content.toString('base64'), mode }
}

export const fileContent = state => state.base64 === undefined ? state.text : Buffer.from(state.base64, 'base64')

/**
 * 一个改动处（hunk），按轮末行号重算仍然有效的回退时使用。字段同 DSH workspace-changes 的差异。
 * @typedef {Object} RevertHunk
 * @property {number} oldStart 开始前的 1 起行号。
 * @property {number} oldLines 开始前一侧的行数。
 * @property {number} newStart 结束时的 1 起行号。
 * @property {number} newLines 结束时一侧的行数。
 * @property {string[]} lines 每行带 `+`、`-` 或空格前缀。
 */

/**
 * 一条回退记录，按坐标存在 `数据目录/<会话>/<序号>.<文件下标>[.<改动处下标>].json`。
 * @typedef {Object} RevertRecord
 * @property {'revert'} kind 记录种类，读回时核对。
 * @property {string} sessionId 会话 ID。
 * @property {number} seq 改动事件的序号。
 * @property {number} fileIndex 文件在改动摘要里的下标。
 * @property {number | null} hunkIndex 改动处下标；null 表示整个文件。
 * @property {string} path 文件的绝对路径（按改动摘要解析好的）。
 * @property {string} display 文件的显示路径。
 * @property {string} description 指代这处回退的中文说法（「第 3–7 行这一处」或「整个文件」），读记录时要求它在。
 * @property {{start: number, end: number} | null} [range] 回退的行区间，null 是整个文件；界面按它取字，没有这一项的记录原样显示 description。
 * @property {FileState} before 本轮首次回退前的文件状态。
 * @property {FileState} after 回退后的文件状态（整个文件的撤销回退先核对现在还是它）。
 * @property {RevertHunk} [hunk] 一处的回退才带：改动处本身。
 * @property {number} savedAt 存下时的时间戳（毫秒），按天数清理用；由 save 盖上。
 */

const RECORD_NAME = /^(\d+)\.(\d+)(?:\.(\d+))?\.json$/

/** 记录是否是合法的文件状态。 */
function isFileState(state, allowBytes = false) {
  if (state?.kind === 'absent') return true
  if (state?.kind !== 'file') return false
  if (state.base64 === undefined) return typeof state.text === 'string'
  return allowBytes && state.text === undefined && typeof state.base64 === 'string'
    && fileContent(state).toString('base64') === state.base64
}

/** 改动处是否是撤销「回退这一处」要用的完整样子。 */
const isHunk = (hunk) =>
  typeof hunk === 'object' && hunk !== null
  && Number.isSafeInteger(hunk.oldStart) && Number.isSafeInteger(hunk.newStart)
  && Array.isArray(hunk.lines) && hunk.lines.every((line) => typeof line === 'string')

/** 记录里的行区间能不能拿来取字。 */
const isRange = range => range === null
  || (Number.isSafeInteger(range?.start) && Number.isSafeInteger(range?.end))

/** 读一个记录文件并核对形状；坐标和路径来源见 fileOf。 */
async function readRecord(file) {
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
  try {
    const record = JSON.parse(raw)
    const shaped = record.kind === 'revert' && typeof record.sessionId === 'string'
      && Number.isSafeInteger(record.seq) && Number.isSafeInteger(record.fileIndex)
      && (record.hunkIndex === null || Number.isSafeInteger(record.hunkIndex))
      && typeof record.path === 'string' && typeof record.display === 'string' && typeof record.description === 'string'
      && isFileState(record.before) && isFileState(record.after, record.before.kind === 'absent')
      && Number.isSafeInteger(record.savedAt)
      && (record.hunkIndex === null ? record.hunk === undefined : isHunk(record.hunk))
    return shaped ? record : undefined
  } catch {
    // JSON 坏了按没有这条记录处理：记录是插件自己的数据，坏到解析不了只能放弃这条回退的撤销。
    return undefined
  }
}

// 原件保留到回退记录的保留期结束。旧句柄后续改过的原件不自动清理。
const originalHash = value => createHash('sha256').update(value).digest('hex')
async function pruneOriginals(dir, cutoffMs) {
  if (!(await lstat(dir).catch(() => null))?.isDirectory()) return
  const names = await readdir(dir).catch(() => [])
  for (const name of names) {
    if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue
    try {
      const meta = join(dir, name), file = meta.slice(0, -5)
      const rec = JSON.parse(await readFile(meta, 'utf8'))
      if (rec.kind !== 'review-original' || rec.id + '.json' !== name || !Number.isSafeInteger(rec.time) || rec.time >= cutoffMs) continue
      const before = await lstat(file)
      if (!before.isFile() || before.ino !== rec.ino || before.dev !== rec.dev || before.size !== rec.size
        || (before.mode & 0o777) !== rec.mode || originalHash(await readFile(file)) !== rec.hash) continue
      const after = await lstat(file)
      if (after.ino !== before.ino || after.ctimeMs !== before.ctimeMs) continue
      await rm(file)
      await rm(meta)
    } catch { /* 不能证实归属或内容未变的原件保持原状。 */ }
  }
}

const undoFingerprint = state => state.kind === 'absent' ? 'absent'
  : originalHash(JSON.stringify([state.text ?? { base64: state.base64 }, state.mode]))

// 只有上次进程中断且没有完成标志时才读目标；不确定时既不重放也不删记录。
async function interruptedUndo(record, file) {
  let text
  try { text = await readFile(file, 'utf8') }
  catch (error) { if (error.code === 'ENOENT') return 'none'; throw error }
  try {
    const [header, finished] = text.split('\n')
    const intent = JSON.parse(header)
    if (intent.kind !== 'review-undo' || !Number.isSafeInteger(intent.pid) || intent.pid <= 0) return 'unknown'
    if (finished === 'done') return 'done'
    try { process.kill(intent.pid, 0); return 'busy' }
    catch (error) { if (error.code !== 'ESRCH') return 'unknown' }
    let actual
    try {
      const handle = await open(record.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const info = await handle.stat()
        if (!info.isFile() || info.size > intent.limit) return 'unknown'
        actual = undoFingerprint(fileState(await handle.readFile(), info.mode & 0o777))
      } finally { await handle.close() }
    } catch (error) {
      if (error.code !== 'ENOENT') return 'unknown'
      actual = 'absent'
    }
    if (actual === intent.after) return 'done'
    if (actual === intent.before) {
      await rm(file)
      return 'none'
    }
  } catch { /* 残缺记录留在原处。 */ }
  return 'unknown'
}

/**
 * 建一个回退记录存取器。
 * @param {string} root 记录目录（插件数据目录，如 $DSH_HOME/dsh-workbench/review）。
 * @param {{ clock?: () => number }} [options] clock 供 save 盖时间戳，测试注入固定的。
 * @returns 记录存取器：save / load / remove / list / prune，都返回 Promise。
 */
export function createRevertStore(root, { clock = Date.now } = {}) {
  const fileOf = ({ sessionId, seq, fileIndex, hunkIndex }) =>
    join(root, sessionId, `${seq}.${fileIndex}${hunkIndex === null ? '' : `.${hunkIndex}`}.json`)
  // 子目录无法移除或改名时，仍可在存储根目录按本次操作留一个已完成标记。
  // 标记不含正文，也不能使同坐标之后的新操作失效。
  const consumed = new Set()
  const pendingTemps = new Map()
  const marker = record => join(root, '.done-' + createHash('sha256')
    .update(JSON.stringify([record.sessionId, record.seq, record.fileIndex, record.hunkIndex, record.operationId ?? record.savedAt])).digest('hex'))
  const intentFiles = record => {
    const intent = marker(record) + '.undo'
    return [intent, join(dirname(fileOf(record)), basename(intent))]
  }
  const active = async file => {
    const record = await readRecord(file)
    if (!record || fileOf(record) !== file) return
    const done = marker(record)
    let completed
    for (const intent of intentFiles(record)) {
      const phase = await interruptedUndo(record, intent)
      if (phase === 'done') { completed = intent; break }
      if (phase !== 'none') return
    }
    if (!completed && !consumed.has(done)) {
      try { await lstat(done) } catch (error) {
        if (error.code === 'ENOENT') return record
        throw error
      }
    }
    // 补清理只触碰同一条记录，绝不再改工作区文件。
    try {
      const latest = await readRecord(file)
      if (latest && marker(latest) === done) await rm(file)
      await rm(done, { force: true })
      if (completed) await rm(completed, { force: true })
      consumed.delete(done)
      return latest && marker(latest) !== done ? latest : undefined
    } catch {
      // 仍不可写时继续隐藏已完成的记录。
      return undefined
    }
  }
  const turnFile = ({ sessionId, seq }) => join(root, sessionId, seq + '.turn.json')
  // 回退和轮末记录共用独占发布。正式文件不能覆盖已有坐标。
  async function publish(file, record) {
    await mkdir(dirname(file), { recursive: true })
    const temp = join(dirname(file), '.revert-' + randomUUID())
    let identity, cleanupFailed = false
    try {
      await writeFile(temp, `${JSON.stringify({ ...record, savedAt: clock() }, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
      identity = await lstat(temp)
      await link(temp, file)
    } finally {
      // 正式名发布成功才算保存成功；清理失败不能覆盖发布结果或原始异常。
      if (identity) await rm(temp, { force: true }).catch(() => {
        cleanupFailed = true
        pendingTemps.set(temp, identity)
      })
    }
    if (cleanupFailed) return { cleanupFailed: true }
  }
  const originals = join(root, '.review-originals')
  return {
    /** 先持久化操作意图。持有文件句柄，写回后即使目录变只读也能追加完成标记。 */
    async beginUndo(record, current, target) {
      const [primary, fallback] = intentFiles(record)
      let file = primary, handle
      try { handle = await open(file, 'wx', 0o600) }
      catch (error) {
        if (!['EACCES', 'EROFS', 'EPERM'].includes(error.code)) throw error
        file = fallback
        handle = await open(file, 'wx', 0o600)
      }
      const discard = () => rm(file, { force: true })
      try {
        const intent = { kind: 'review-undo', pid: process.pid, before: undoFingerprint(current), after: undoFingerprint(target),
          limit: Math.max(Buffer.byteLength(fileContent(current) ?? ''), Buffer.byteLength(fileContent(target) ?? '')) }
        await handle.writeFile(JSON.stringify(intent) + '\n')
        await handle.sync()
      } catch (error) {
        await handle.close()
        await discard().catch(() => {})
        throw error
      }
      return {
        discard,
        async cancel() { await handle.close(); await discard() },
        async complete() {
          try { await handle.writeFile('done\n'); await handle.sync() } finally { await handle.close() }
        },
      }
    },
    /** 在挪走文件前验证链接能力，并让已打开的编辑器句柄始终有可找回的落点。 */
    async retainOriginal(path, expected) {
      await mkdir(originals, { recursive: true, mode: 0o700 })
      // 数据目录可以是符号链接。发布后要按实际路径读回原件核对，否则会误报原件仍保留在原处。
      const base = await realpath(originals)
      const id = randomUUID()
      let file = join(base, id)
      try { await link(path, file) } catch (error) {
        if (error.code !== 'EXDEV') throw error
        // 外置卷不能跨设备链接，改在原卷保存；由调用方告知实际位置。
        const dir = join(dirname(path), '.dwb-recovery-' + id)
        await mkdir(dir, { mode: 0o700 })
        file = join(dir, id)
        await link(path, file)
      }
      try {
        const info = await lstat(file)
        if (!info.isFile()) throw new Error('invalid review original')
        const content = fileContent(expected)
        const record = { kind: 'review-original', id, path, time: clock(), ino: info.ino, dev: info.dev,
          mode: expected.mode, size: Buffer.byteLength(content), hash: originalHash(content) }
        await writeFile(file + '.json', JSON.stringify(record), { flag: 'wx', mode: 0o600 })
        return { file, ino: info.ino, dev: info.dev, external: dirname(file) !== base }
      } catch (error) {
        await rm(file, { force: true }).catch(() => {})
        throw error
      }
    },
    save: record => publish(fileOf(record), record),
    saveTurn: record => publish(turnFile(record), { ...record, kind: 'turn-end' }),
    async loadTurn(coord) {
      const file = turnFile(coord)
      try {
        const record = JSON.parse(await readFile(file, 'utf8'))
        if (record.kind === 'turn-end' && Number.isSafeInteger(record.savedAt)
          && record.sessionId === coord.sessionId && record.seq === coord.seq && Array.isArray(record.files)) return record
        throw new Error('Invalid turn record')
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
    },
    /**
     * 按坐标读一条记录。
     * @param {{ sessionId: string, seq: number, fileIndex: number, hunkIndex: number | null }} coord 回退时的坐标。
     * @returns {Promise<RevertRecord | undefined>} 记录；坐标没有记录、或文件损坏不是合法记录时是 undefined。
     */
    async load(coord) {
      return active(fileOf(coord))
    },
    /**
     * 列一个会话某一轮已经回退的坐标，页面重新打开后照它显示「已回退」和「撤销回退」。
     * @param {string} sessionId 会话 ID。
     * @param {number} seq 改动事件的序号。
     * @returns {Promise<{ fileIndex: number, hunkIndex: number | null, display: string, description: string, range?: {start: number, end: number} | null }[]>} 按文件下标、改动处下标排好（整文件在同文件的一处前面）。
     */
    async list(sessionId, seq) {
      return (await this.records({ sessionId, seq })).map(({ fileIndex, hunkIndex, display, description, range }) =>
        ({ fileIndex, hunkIndex, display, description, ...(isRange(range) ? { range } : {}) }))
    },
    async records({ sessionId, seq, fileIndex }) {
      let entries
      try {
        entries = await readdir(join(root, sessionId))
      } catch (error) {
        if (error?.code === 'ENOENT') return []
        throw error
      }
      const reverts = []
      for (const name of entries) {
        const match = RECORD_NAME.exec(name)
        if (!match || Number(match[1]) !== seq || (fileIndex !== undefined && Number(match[2]) !== fileIndex)) continue
        const coord = {
          sessionId, seq,
          fileIndex: Number(match[2]),
          hunkIndex: match[3] === undefined ? null : Number(match[3]),
        }
        const record = await active(fileOf(coord))
        // 坏记录跳过，不挡着别的坐标。
        if (record) reverts.push(record)
      }
      return reverts.sort((left, right) =>
        left.fileIndex - right.fileIndex || (left.hunkIndex ?? -1) - (right.hunkIndex ?? -1))
    },
    /**
     * 删一条记录（撤销回退成功后调用）。
     * @param {{ sessionId: string, seq: number, fileIndex: number, hunkIndex: number | null }} coord 回退时的坐标。
     */
    async retire(coord, operationId) {
      const file = fileOf(coord)
      const record = await readRecord(file)
      if (!record || record.operationId !== operationId) return
      const used = file + '.done-' + randomUUID()
      try {
        await rename(file, used)
      } catch {
        const done = marker(record)
        consumed.add(done)
        await writeFile(done, '', { flag: 'wx', mode: 0o600 })
        return
      }
      await rm(used, { force: true }).catch(() => {})
    },
    async remove(coord, operationId) {
      if (operationId && (await readRecord(fileOf(coord)))?.operationId !== operationId) return
      await rm(fileOf(coord), { force: true })
    },
    /**
     * 按天数清理：仅删除能核对归属、坐标且 savedAt 早于截止时间的记录。
     * 尽力而为不抛错：一条删不掉不影响其余的。
     * @param {number} cutoffMs 截止时间戳（毫秒），比它早的删。
     */
    async prune(cutoffMs) {
      for (const [file, saved] of pendingTemps) {
        try {
          const info = await lstat(file)
          if (info.dev === saved.dev && info.ino === saved.ino && info.isFile()) await rm(file)
          pendingTemps.delete(file)
        } catch (error) {
          if (error.code === 'ENOENT') pendingTemps.delete(file)
        }
      }
      await pruneOriginals(originals, cutoffMs)
      let sessions
      try {
        sessions = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name)
      } catch {
        // 记录目录不存在或读不了（比如权限），这轮清理放弃，明天再来。
        return
      }
      for (const sessionId of sessions) {
        let entries
        try {
          entries = await readdir(join(root, sessionId))
        } catch {
          // 单个会话目录读不了就跳过它，不挡着其余的。
          continue
        }
        for (const name of entries) {
          const used = /^(\d+\.\d+(?:\.\d+)?\.json)\.done-[\da-f-]{36}$/.exec(name)
          const turn = /^(\d+)\.turn\.json$/.exec(name)
          if (!used && !turn && !RECORD_NAME.test(name)) continue
          const file = join(root, sessionId, name)
          try {
            const before = await lstat(file)
            if (!before.isFile()) continue
            if (turn) {
              const record = await this.loadTurn({ sessionId, seq: Number(turn[1]) })
              if (!record || record.savedAt >= cutoffMs || turnFile(record) !== file) continue
            } else {
              const record = await readRecord(file)
              if (!record || record.sessionId !== sessionId || record.savedAt >= cutoffMs
                || fileOf(record) !== join(root, sessionId, used?.[1] ?? name)) continue
              if (!used && !await active(file)) continue
            }
            const after = await lstat(file)
            if (after.dev === before.dev && after.ino === before.ino && after.ctimeMs === before.ctimeMs) await rm(file)
          } catch {
            // 这一条读不了或删不了就留着，下一轮清理再看它。
          }
        }
      }
    },
  }
}
