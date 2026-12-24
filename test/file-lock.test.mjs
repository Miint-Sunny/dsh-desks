/** 跨进程锁：同一时刻只有一个拿着；持有者进程退出后、空锁放久了以后由下一个接手，活着的和认不出内容的不动。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tryLock, withLock } from '../lib/file-lock.js'
import { tempDirSync } from './helpers/temp-dir.mjs'

const lockIn = () => join(tempDirSync('dwb-lock-'), 'state.json.lock')
const left = lock => readdirSync(dirname(lock))

test('拿着的时候别人拿不到，释放以后能拿，不留东西', () => {
  const lock = lockIn()
  const release = tryLock(lock)
  assert.equal(typeof release, 'function')
  assert.equal(tryLock(lock), undefined)
  release()
  assert.deepEqual(left(lock), [])
  tryLock(lock)()
  assert.deepEqual(left(lock), [])
})

test('进程被强制结束时留下的锁由下一个接手', () => {
  const lock = lockIn()
  const url = new URL('../lib/file-lock.js', import.meta.url).href
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `import { tryLock } from ${JSON.stringify(url)}; tryLock(process.argv[1]); process.exit(42)`, lock])
  assert.equal(child.status, 42, child.stderr.toString())
  assert.deepEqual(left(lock), ['state.json.lock'])
  tryLock(lock)()
  assert.deepEqual(left(lock), [])
})

test('0.4.0 的 MCP 规则和项目记忆用空目录当锁：刚建的算有人拿着，放久了的能接手', () => {
  const lock = lockIn()
  mkdirSync(lock)
  assert.equal(tryLock(lock), undefined)
  utimesSync(lock, 1, 1)
  tryLock(lock)()
  assert.deepEqual(left(lock), [])
})

test('锁的位置上是别的东西时不动它', () => {
  const lock = lockIn()
  mkdirSync(lock)
  writeFileSync(join(lock, 'unknown'), 'keep')
  utimesSync(lock, 1, 1)
  assert.equal(tryLock(lock), undefined)
  assert.deepEqual(readdirSync(lock), ['unknown'])
})

test('withLock：等到别人释放再做；等不到时抛给定的错误；做的事抛错也释放', async () => {
  const lock = lockIn()
  const release = tryLock(lock)
  await assert.rejects(withLock(lock, async () => {}, { busy: () => new Error('有人在写') }), /有人在写/)
  setTimeout(release, 60)
  assert.equal(await withLock(lock, async () => 'done', { waitMs: 5000 }), 'done')
  await assert.rejects(withLock(lock, async () => { throw new Error('boom') }), /boom/)
  assert.deepEqual(left(lock), [])
})
