/**
 * 检查点（dsh-workbench/checkpoints）的磁盘存储：
 * `数据目录/checkpoints/<会话 id>/` 下 meta-v2.json、checkpoints-v2.jsonl、objects/、restore-v2.jsonl
 * （files 种类再加 captures/，第二步接上）；归档时间记在 `checkpoints/archived.json`。
 *
 * 所有整文件写都是先写临时文件再改名；追加用 appendFile（一行一条完整的 JSON）；同一个
 * 会话的写排成一条 promise 链，不并发。坏的 jsonl 行跳过并回调一次 onCorrupt，不让整个
 * 会话读不出来。本模块不 import 任何 @deepseek-ai 包，`node --test` 直接可跑。
 */
import { appendFile, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from './atomic-file.js'
import { safeRelative } from './checkpoints-files.js'

async function directories(root, optional = false) {
  try {
    return (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name)
  } catch (error) {
    if (optional && error.code === 'ENOENT') return []
    throw error
  }
}

// 会话台可单独安装。正向迁移和倒回都用 applying，改名之间会话会暂时离开 sessions。
export async function movingSessions(dataDir) {
  const moves = join(dataDir, 'workspace-moves')
  const protectedIds = new Set()
  for (const name of await directories(moves, true)) {
    if (name === 'requests') continue
    let journal
    try { journal = JSON.parse(await readFile(join(moves, name, 'journal.json'), 'utf8')) }
    catch (error) {
      if (error.code === 'ENOENT') continue // 还没有开始改名。
      throw error
    }
    if (journal.status !== 'applying') continue
    const plan = JSON.parse(await readFile(join(moves, name, 'plan.json'), 'utf8'))
    for (const { id } of plan.sessions) protectedIds.add(id)
    for (const { id } of journal.rollback?.blanks ?? []) protectedIds.add(id)
  }
  return protectedIds
}

// JSONL 的列表和单项查询都可能略过坏头。目录仍在时只能按保留期清理。
export async function storedSessionDirs(root, optional = false) {
  const ids = new Set()
  for (const project of await directories(root, optional)) {
    for (const id of await directories(join(root, project))) ids.add(id)
  }
  return ids
}

/**
 * 一条检查点记录（checkpoints-v2.jsonl 的一行）。git 种类带 tree；files 种类带 captures
 * （相对工作目录的路径 → { kind, sha1?, mode? }）和这一条自己的 root（恢复按条目自己的
 * 走，不被后来轮次的 meta 改写；旧记录缺少 root 时不自动认定归属）。
 * @typedef {Object} CheckpointEntry
 * @property {number} turn 轮次号（turn/start 的 data.turn）。
 * @property {number} seq turn/start 事件的序号。
 * @property {number} time 存下时的毫秒时间戳。
 * @property {'git' | 'files'} kind 存法：git 仓库的树，或文件工具改过的文件副本。
 * @property {string} [root] 这一条自己的恢复范围根目录（绝对路径）。
 * @property {string} [cwd] 当时的工作目录，可能是仓库里的子目录。
 * @property {string} [directoryId] 工作目录的文件系统标识，防止同名目录被替换。
 * @property {string} [tree] git 种类：tree 对象 id。
 * @property {Record<string, { kind: string, sha1: string }>} [captures] files 种类：路径到捕获。
 */

/** 一个 files 种类的捕获是不是合法：file 带 40 位 SHA-1 和权限位，absent、oversized 不带内容。 */
const isCapture = capture => typeof capture === 'object' && capture !== null
  && (capture.kind === 'absent' || capture.kind === 'oversized'
    || ((capture.kind === 'file' || capture.kind === 'link') && typeof capture.sha1 === 'string' && /^[0-9a-f]{40}$/.test(capture.sha1)
      && Number.isSafeInteger(capture.mode) && capture.mode >= 0 && capture.mode <= 0o777))

/** 路径 → 捕获的表是不是合法（路径要是工作目录里的安全相对路径，坏记录不能把恢复写到外面）。 */
const isCaptures = captures => typeof captures === 'object' && captures !== null && !Array.isArray(captures)
  && Object.entries(captures).every(([path, capture]) => safeRelative(path) && isCapture(capture))

/** 路径 → 状态的表（恢复后、写回出错后的状态）是不是合法：同捕获，另认读不出来的 unknown。 */
const isStates = states => typeof states === 'object' && states !== null && !Array.isArray(states)
  && Object.entries(states).every(([path, state]) => safeRelative(path) && (state?.kind === 'unknown' || isCapture(state)))

/** jsonl 一行是不是一条合法的检查点记录。 */
function isEntry(value) {
  if (typeof value !== 'object' || value === null) return false
  if (!Number.isSafeInteger(value.turn) || !Number.isSafeInteger(value.seq) || !Number.isSafeInteger(value.time)) return false
  if (value.root !== undefined && typeof value.root !== 'string') return false
  if (value.kind === 'git') return typeof value.tree === 'string' && value.tree !== ''
  if (value.kind === 'files') return isCaptures(value.captures)
  return false
}

/** 可选的 tree id 字段：没有，或是非空字符串。 */
const isTreeField = value => value === undefined || (typeof value === 'string' && value !== '')

// 新日志首行和旧版整份备份的基础字段。能否用于恢复还要核对历史和范围。
function isRestore(value) {
  return typeof value === 'object' && value !== null
    && Number.isSafeInteger(value.time) && Number.isSafeInteger(value.turn)
    && ((typeof value.tree === 'string' && value.tree !== '') || isCaptures(value.captures))
    && (value.kind === undefined || value.kind === 'git' || value.kind === 'files')
    && (value.root === undefined || typeof value.root === 'string')
    && (value.latestSeq === undefined || Number.isSafeInteger(value.latestSeq))
    && (value.afterTree === undefined || typeof value.afterTree === 'string')
    && (value.afterCaptures === undefined || isStates(value.afterCaptures))
    && (value.interrupted === undefined || value.interrupted === 'restore' || value.interrupted === 'undo')
    && isTreeField(value.partialTree) && isTreeField(value.startTree) && isTreeField(value.plannedTree)
    && [value.partialCaptures, value.startCaptures, value.plannedCaptures].every(states => states === undefined || isStates(states))
    && (value.ignoredPaths === undefined || (Array.isArray(value.ignoredPaths) && value.ignoredPaths.every(path => typeof path === 'string')))
}

/**
 * 建一个检查点存取器。
 * @param {string} root 检查点根目录（`$DSH_HOME/dsh-workbench/checkpoints`；测试给临时目录）。
 * @returns 访问器：目录路径、meta / jsonl / restore / archived 的读写、会话目录的删和列。
 */
export function createCheckpointsStore(root) {
  const sessionDir = sessionId => join(root, sessionId)
  const journal = sessionId => join(sessionDir(sessionId), 'restore-v2.jsonl')
  const read = async (id, name) => {
    try { return await readFile(join(sessionDir(id), name), 'utf8') }
    catch (error) { if (error.code !== 'ENOENT') throw error }
  }

  /** 同一个会话的写排成一条链：读、算、写之间不插进同一个会话的别的写。 */
  const chains = new Map()
  const queued = (sessionId, task) => {
    const run = () => task()
    const next = (chains.get(sessionId) ?? Promise.resolve()).then(run, run)
    chains.set(sessionId, next.catch(() => {}))
    return next
  }

  return {
    /** 根目录。 */
    root,
    /** 一个会话的目录。 */
    sessionDir,

    /**
     * 写一个会话的 meta-v2.json（先写临时文件再改名，排队）。
     * @param {string} sessionId 会话 ID。
     * @param {{ cwd: string, root: string, kind: 'git' | 'files', full?: boolean }} meta 会话元数据。
     */
    writeMeta(sessionId, meta) {
      return queued(sessionId, () => writeFileAtomic(join(sessionDir(sessionId), 'meta-v2.json'), `${JSON.stringify(meta, null, 2)}\n`))
    },

    /**
     * 读一个会话的元数据，兼容旧 meta.json。
     * @param {string} sessionId 会话 ID。
     * @param {boolean} [legacyOnly] 核对旧记录的原目录时不能借用后写的新版元数据。
     * @returns {Promise<{ cwd: string, root: string, kind: string, full?: boolean } | undefined>} 元数据；文件不存在或损坏时 undefined。
     */
    async readMeta(sessionId, legacyOnly = false) {
      let raw
      try {
        if (!legacyOnly) raw = await read(sessionId, 'meta-v2.json')
        raw ??= await read(sessionId, 'meta.json')
      } catch {
        return undefined
      }
      try {
        const meta = JSON.parse(raw)
        if (typeof meta !== 'object' || meta === null) return undefined
        if (typeof meta.cwd !== 'string' || typeof meta.root !== 'string') return undefined
        if (meta.kind !== 'git' && meta.kind !== 'files') return undefined
        return meta
      } catch {
        // JSON 坏了当没有这份 meta：检查点记录还在，恢复按条目走。
        return undefined
      }
    },

    /**
     * 往 checkpoints-v2.jsonl 追加一条记录（排队；一行一条完整 JSON，appendFile 原子性够用）。
     * @param {string} sessionId 会话 ID。
     * @param {CheckpointEntry} entry 记录。
     * @returns {Promise<number>} 实际追加的字节数，供增量容量记账使用。
     */
    appendEntry(sessionId, entry) {
      return queued(sessionId, async () => {
        await mkdir(sessionDir(sessionId), { recursive: true })
        const line = `${JSON.stringify(entry)}\n`
        await appendFile(join(sessionDir(sessionId), 'checkpoints-v2.jsonl'), line, 'utf8')
        return Buffer.byteLength(line, 'utf8')
      })
    },

    /**
     * 读一个会话的全部检查点：按 turn 升序；同一轮同一目录的 files 记录合起来（开头一条空的、
     * 之后每碰一个文件一条增量，合并成整张捕获表，同路径取最后那次——不然 jsonl 会每个文件
     * 重复整张表），git 记录取最后一条（重开的轮次以最新的为准）。坏行跳过，
     * 每行回调一次 onCorrupt。
     * @param {string} sessionId 会话 ID。
     * @param {(line: string) => void} [onCorrupt] 坏行的回调（整行原文）。
     * @param {(error: Error) => void} [onUnreadable] 缺失或读取失败时通知需要完整记录的调用方。
     * @returns {Promise<CheckpointEntry[]>} 排好序的记录。
     */
    async readEntries(sessionId, onCorrupt, onUnreadable) {
      const byTurn = new Map()
      let found = false
      for (const name of ['checkpoints.jsonl', 'checkpoints-v2.jsonl']) {
        const legacy = name === 'checkpoints.jsonl'
        let raw
        try { raw = await read(sessionId, name) }
        catch (error) { onUnreadable?.(error); continue }
        if (raw === undefined) continue
        found = true
        for (const line of raw.split('\n')) {
          if (!line) continue
          let value
          try { value = JSON.parse(line) } catch { onCorrupt?.(line); continue }
          if (!isEntry(value)) { onCorrupt?.(line); continue }
          let group = byTurn.get(value.turn)
          if (!group || value.seq > group.seq || (group.legacy && !legacy && value.seq === group.seq)) {
            group = { seq: value.seq, entries: new Map(), legacy }
            byTurn.set(value.turn, group)
          }
          if (value.seq !== group.seq) continue
          const key = JSON.stringify([value.cwd, value.directoryId, value.root, value.rootId, value.kind])
          const previous = group.entries.get(key)
          if (previous && value.kind === 'files') {
            // 只合入本行的增量。用数据属性保留 __proto__ 等文件名，重复路径取最后一份。
            value.captures = Object.defineProperties(previous.captures, Object.getOwnPropertyDescriptors(value.captures))
          }
          Object.defineProperty(value, 'legacy', { value: legacy })
          group.entries.set(key, value)
        }
      }
      if (!found) onUnreadable?.(Object.assign(new Error('检查点记录不存在'), { code: 'ENOENT' }))
      return [...byTurn].sort(([a], [b]) => a - b).flatMap(([, group]) => [...group.entries.values()])
    },

    // 新版单独落盘。第一行是开始前仍可撤销的项，随后按准备、发布、结束的顺序追加。
    writeRestore(id, point) {
      return queued(id, () => writeFileAtomic(journal(id), JSON.stringify(point) + '\n'))
    },
    appendRestore(id, record) {
      return queued(id, () => appendFile(journal(id), JSON.stringify(record) + '\n'))
    },
    async readRestore(id) {
      const raw = await read(id, 'restore-v2.jsonl')
      try {
        if (raw === undefined) {
          const point = JSON.parse(await read(id, 'restore.json') ?? 'null')
          if (isRestore(point)) return Object.defineProperty(point, 'legacy', { value: true })
          return
        }
        // 中断留下的未结束末行不是已确认的写入。下次执行从完整记录原子重建首行。
        const lines = raw.split('\n')
        const point = JSON.parse(lines.shift())
        if (!isRestore(point) || point.pending || point.cleanup) return
        for (const line of lines.slice(0, -1)) {
          const event = JSON.parse(line)
          delete point.cleanup
          if (event.prepare) {
            const { path, before, after, temp, id } = event.prepare
            if (!safeRelative(path) || !safeRelative(temp) || typeof id !== 'string'
              || !isCapture(before) || !isCapture(after)) return
            point.pending = event.prepare
          } else if (event.written && event.written === point.pending?.path) {
            if (point.pending.after.kind === 'absent') {
              Object.defineProperty(point, 'cleanup', { value: point.pending, configurable: true })
            }
            recordPublished(point)
          } else if (event.done) {
            delete point.interrupted
            delete point.pending
          } else return
        }
        return point
      } catch { return undefined }
    },
    // 原来只有旧记录且本次尚未写入任何文件，只撤掉刚建的新版日志。
    discardAttempt(id) {
      return queued(id, () => rm(journal(id), { force: true }))
    },
    // 墓碑阻止重启后重新认领已撤销的旧记录，不删除或改写旧文件。
    clearRestore(id) {
      return queued(id, () => writeFileAtomic(journal(id), 'null\n'))
    },

    /**
     * 列出根目录下有检查点目录的会话 ID（archived.json 不是目录，不算；点开头的目录是根
     * 目录里的非会话目录，比如运行器的 `.no-hooks`，不算——清理按这份列表删「会话不在了」的目录）。
     * @returns {Promise<string[]>} 会话 ID。
     */
    async listSessionIds() {
      let entries
      try {
        entries = await readdir(root, { withFileTypes: true })
      } catch {
        // 根目录不存在：还没有任何检查点。
        return []
      }
      return entries.filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => entry.name)
    },

    /**
     * 整个删掉一个会话的检查点目录（清理用；archived 记录由调用方维护）。
     * @param {string} sessionId 会话 ID。
     */
    async removeSession(sessionId) {
      await rm(sessionDir(sessionId), { recursive: true, force: true })
    },

    /**
     * 读 archived.json（会话 id → 归档时的毫秒时间戳）。
     * @returns {Promise<Record<string, number>>} 归档记录；文件不存在或损坏时空对象。
     */
    async readArchived() {
      let raw
      try {
        raw = await readFile(join(root, 'archived.json'), 'utf8')
      } catch {
        return {}
      }
      try {
        const value = JSON.parse(raw)
        if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
        const archived = {}
        for (const [id, time] of Object.entries(value)) {
          if (typeof id === 'string' && Number.isSafeInteger(time)) archived[id] = time
        }
        return archived
      } catch {
        // 坏了当没有记录：归档时间会从下一次 domain/changed 重新记。
        return {}
      }
    },

    /**
     * 写 archived.json（先写临时文件再改名）。
     * @param {Record<string, number>} archived 会话 id → 归档时的毫秒时间戳。
     */
    writeArchived(archived) {
      return writeFileAtomic(join(root, 'archived.json'), `${JSON.stringify(archived, null, 2)}\n`)
    },

    /** 一个会话 files 种类的副本目录。 */
    capturesDir: sessionId => join(sessionDir(sessionId), 'captures'),

    /**
     * 会话目录的修改时间（清理的过期判断用；目录里创建新条目会刷新它）。
     * @param {string} sessionId 会话 ID。
     * @returns {Promise<number | undefined>} 毫秒时间戳；目录不存在时 undefined。
     */
    async sessionMtime(sessionId) {
      try {
        return Math.floor((await stat(sessionDir(sessionId))).mtimeMs)
      } catch {
        return undefined
      }
    },

    /**
     * 算一个会话检查点占用的总大小：整个会话目录（objects/、captures/、jsonl、meta、
     * restore 都算：jsonl 不算的话 files 种类翻倍增长不占上限）。
     * @param {string} sessionId 会话 ID。
     * @returns {Promise<number>} 字节数；目录不存在时 0。
     */
    async sizeBytes(sessionId) {
      const walk = async dir => {
        let entries
        try {
          entries = await readdir(dir, { withFileTypes: true })
        } catch {
          return 0
        }
        const parts = await Promise.all(entries.map(async entry => {
          const path = join(dir, entry.name)
          if (entry.isDirectory()) return walk(path)
          if (entry.isFile()) return (await stat(path)).size
          return 0
        }))
        let subtotal = 0
        for (const n of parts) subtotal += n
        return subtotal
      }
      return walk(sessionDir(sessionId))
    },
  }
}

/** 只有已发布的项才参与撤销，未写的计划项始终不入表。 */
export function recordPublished(point) {
  const { path, before, after } = point.pending
  if (point.interrupted === 'undo') {
    delete point.captures[path]
    delete point.afterCaptures[path]
  } else {
    // 特殊文件名（包括 __proto__）必须是普通自有属性。
    Object.defineProperty(point.captures, path, { value: before, enumerable: true, configurable: true })
    Object.defineProperty(point.afterCaptures, path, { value: after, enumerable: true, configurable: true })
  }
  delete point.pending
}
