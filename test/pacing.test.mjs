import test from 'node:test'
import assert from 'node:assert/strict'
import { createPause, finishSteps, pacedSteps } from '../lib/pacing.js'

/** 占用主线程一段时间。 */
const busy = ms => { const from = performance.now(); while (performance.now() - from < ms) { /* 等待 */ } }

test('分步计算在占用主线程过久后让出，短的步骤连续执行', async () => {
  const log = []
  function* steps(ms) {
    for (let i = 0; i < 3; i++) {
      busy(ms)
      log.push(i)
      yield
    }
    return 'done'
  }
  setImmediate(() => log.push('其他任务'))
  assert.equal(await pacedSteps(steps(12)), 'done')
  assert.deepEqual(log, [0, '其他任务', 1, 2])
  log.length = 0
  setImmediate(() => log.push('其他任务'))
  // 检查点刚让出过，几个很短的步骤不必再等。
  assert.equal(await pacedSteps(steps(0)), 'done')
  assert.deepEqual(log, [0, 1, 2])
})

test('不停顿时一次算完，错误原样抛出', async () => {
  function* fail() { yield; throw new Error('坏数据') }
  function* sum() { let n = 0; for (let i = 1; i <= 4; i++) { n += i; yield } return n }
  assert.equal(finishSteps(sum()), 10)
  assert.throws(() => finishSteps(fail()), /坏数据/)
  await assert.rejects(pacedSteps(fail(), createPause()), /坏数据/)
})
