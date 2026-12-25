/** workspace/changes 只提供差异。轮末补记文件状态，不保存正文。 */
import { lstat, realpath } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import { SESSION_ID_PATTERN } from '../data-dir.js'
import { reviewDirectories } from './directories.js'

export const fingerprint = bytes => createHash('sha256').update(bytes).digest('hex')

async function captureFile(entry, readFile, started, ended, git) {
  const info = await lstat(entry.path).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!info) {
    entry.hash = 'absent'
    return
  }
  if (!info.isFile() || info.ctimeMs >= ended + 1) return
  const bytes = await readFile(entry.path)
  const latest = await lstat(entry.path)
  if (latest.dev !== info.dev || latest.ino !== info.ino || latest.ctimeMs !== info.ctimeMs) return
  entry.hash = fingerprint(bytes)
  // 权限变化也会更新 ctime。创建时间缺失或早于轮次时，不能凭 Git 的新增标记移除文件。
  entry.created = Number.isSafeInteger(started) && info.ctimeMs >= started
    && info.birthtimeMs >= started + (git ? 1 : 0) && info.birthtimeMs < ended + 1
}

export function createTurnHistory(changes, store, readFile) {
  const starts = new WeakMap()
  const pending = new Map()
  const unsaved = new WeakMap()
  const key = (id, seq) => id + ':' + seq

  async function capture(sessionId, event, started) {
    // rc.5 先 append 事件，再把摘要登记在该序号下。
    await Promise.resolve()
    const { seq, time, data } = event
    const summary = changes.summary(sessionId, seq)
    if (!summary?.files.length || summary.turn !== data.turn) return
    const cwd = await realpath(summary.cwd)
    const parents = new Map()
    const files = await Promise.all(summary.files.map(async file => {
      const path = resolve(cwd, file.path)
      const parent = dirname(path)
      if (!parents.has(parent)) parents.set(parent, reviewDirectories(summary.cwd, path).catch(() => null))
      return { path, created: false, directories: await parents.get(parent) }
    }))
    // 只读取工作区文件，不在每轮结束时重新计算差异。
    let next = 0
    async function worker() {
      while (next < files.length) {
        const i = next++
        const file = summary.files[i]
        if (file.binary || file.oversized || !files[i].directories) continue
        try {
          await captureFile(files[i], readFile, started, time, !!summary.snapshot)
        } catch { /* 单个文件读取失败不影响其他文件。 */ }
      }
    }
    await Promise.all(Array.from({ length: Math.min(files.length, 4) }, worker))
    const record = { sessionId, seq, turn: data.turn, started, files }
    try { await store.saveTurn(record) }
    catch {
      // rc.5 在会话存续期间返回同一份摘要。写盘失败不能让新轮次退回旧轮次的判断。
      unsaved.set(summary, record)
    }
  }

  return {
    onSessionEvent(session, event) {
      if (event.type === 'turn/start') {
        starts.set(session, { turn: event.data.turn, time: event.time })
        return
      }
      if (event.type !== 'workspace/changes' || !SESSION_ID_PATTERN.test(session.id) || !Number.isSafeInteger(event.seq)) return
      const start = starts.get(session)
      const id = key(session.id, event.seq)
      const task = capture(session.id, event, start && start.turn === event.data.turn ? start.time : undefined)
        .catch(() => { /* 没有轮末记录时无法自动回退。 */ })
        .finally(() => pending.delete(id))
      pending.set(id, task)
      return task
    },
    async file(coord, summary, path) {
      await pending.get(key(coord.sessionId, coord.seq))
      const record = await store.loadTurn(coord).catch(() => undefined)
        ?? unsaved.get(summary ?? changes.summary?.(coord.sessionId, coord.seq))
      if (!record) return
      const entry = record.files[coord.fileIndex]
      if ((summary && record.turn !== summary.turn) || entry?.path !== path) throw Object.assign(new Error('Review path changed'), { code: 'review-path' })
      if (entry.hash) return entry
    },
  }
}
