/**
 * 跨进程的锁：几个 DSH 进程（桌面端、命令行、网页版）或几个台共用一份数据文件时，读、算、写之间不插进别的写。
 *
 * 锁是一个目录，里面放一个写着进程号的持有者目录，两者一次改名发布，持有期间不会是空的。进程被强制结束时留下的锁，
 * 由下一个来拿的人按进程号认出来清掉；认不出内容的不动。
 */
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const OWNER = /^owner-([1-9]\d*)-[a-f\d-]{36}$/
/** 空的锁目录过多久算没人要。释放时只空一瞬间；0.4.0 的 MCP 规则和项目记忆整个写入期间都是空目录，几毫秒就写完。 */
const EMPTY_MS = 2000
const RETRY_MS = 40
/** 另一个进程同时在拿、在释放或在清理时会遇到的错误。 */
const RACES = ['ENOENT', 'ENOTEMPTY', 'EEXIST', 'EPERM', 'ENOTDIR']

function ignoreRace(run) {
  try { run() } catch (error) {
    if (!RACES.includes(error.code)) throw error
  }
}

function running(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code !== 'ESRCH'
  }
}

function clearAbandoned(lock) {
  ignoreRace(() => {
    const stat = lstatSync(lock)
    const entries = readdirSync(lock)
    if (entries.length === 0) {
      if (Date.now() - stat.mtimeMs > EMPTY_MS) rmdirSync(lock)
      return
    }
    const owner = entries.length === 1 && OWNER.exec(entries[0])
    if (!owner || running(Number(owner[1]))) return
    rmdirSync(join(lock, entries[0]))
    rmdirSync(lock)
  })
}

/**
 * 拿一次锁，不等。
 * @param {string} lock 锁的路径，上层目录要在。
 * @returns {(() => void) | undefined} 释放函数；别人拿着时 undefined。
 */
export function tryLock(lock) {
  clearAbandoned(lock)
  // 改名能盖掉空目录，所以先看锁在不在。
  if (lstatSync(lock, { throwIfNoEntry: false })) return undefined
  const owner = `owner-${process.pid}-${randomUUID()}`
  const stage = `${lock}.${owner}`
  mkdirSync(join(stage, owner), { recursive: true, mode: 0o700 })
  try {
    renameSync(stage, lock)
  } catch (error) {
    rmSync(stage, { recursive: true, force: true })
    if (RACES.includes(error.code)) return undefined
    throw error
  }
  return () => {
    rmdirSync(join(lock, owner))
    ignoreRace(() => rmdirSync(lock))
  }
}

/**
 * 拿着锁做一件事，做完或抛错都释放。
 * @param {string} lock 锁的路径，上层目录要在。
 * @param {() => Promise<unknown>} task 要做的事。
 * @param {{ waitMs?: number, busy?: () => Error }} [options] 别人拿着时最多等多久，默认不等；busy 给出等不到时抛的错误。
 * @returns {Promise<unknown>} task 的结果。
 */
export async function withLock(lock, task, { waitMs = 0, busy = () => Object.assign(new Error(`locked by another process: ${lock}`), { code: 'EBUSY' }) } = {}) {
  const deadline = Date.now() + waitMs
  let release = tryLock(lock)
  while (!release) {
    if (Date.now() >= deadline) throw busy()
    await delay(RETRY_MS)
    release = tryLock(lock)
  }
  try { return await task() } finally { release() }
}
