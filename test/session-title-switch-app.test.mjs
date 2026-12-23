/**
 * fix#226：会话标题开关不接管 DSH 自带的首条起名；上下文重算始终写入官方会话标题事件。
 * 在 DSH App 自带的 Electron 里用官方的 Loader、Include、标题服务和首条起名拼一棵真的配置树（test/fixtures/session-title-switch-app.mjs），
 * 补丁取自仓库里的 cordis.patch.yml。机器上没有 App 时跳过。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NEEDS_APP, runInApp } from './helpers/dsh-app.mjs'

const OFFICIAL = 'session-title-first-prompt-llm'
const repo = fileURLToPath(new URL('..', import.meta.url))
const fixture = fileURLToPath(new URL('./fixtures/session-title-switch-app.mjs', import.meta.url))

let runs
const runsOnce = (t) => {
  if (runs) return runs
  const dir = mkdtempSync(join(tmpdir(), 'dwb-title-switch-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  ;({ runs } = runInApp(fixture, { DWB_REPO: repo, DWB_DIR: dir, HOME: dir, DSH_HOME: join(dir, '.dsh') }))
  return runs
}
const byName = (t, name) => runsOnce(t).find(run => run.name === name)

/** 每一步结束时在册的提供方：都已注册好，不在收尾。 */
const settled = run => run.steps.map(({ step, current }) => [step, current === null ? null : current.closing ? `${current.id} (closing)` : current.id])

test('会话标题行开关不会接管或停用 DSH 自带的首条起名', { skip: NEEDS_APP }, t => {
  const run = byName(t, 'enabled-at-boot')
  assert.deepEqual(settled(run), [
    ['boot', OFFICIAL], ['off', OFFICIAL], ['on', OFFICIAL], ['off', OFFICIAL], ['on', OFFICIAL], ['off-on', OFFICIAL], ['recheck', OFFICIAL],
  ])
})

test('停着「会话标题」启动：DSH 自带的首条起名仍在册', { skip: NEEDS_APP }, t => {
  const run = byName(t, 'disabled-at-boot')
  assert.deepEqual(settled(run), [['boot', OFFICIAL], ['on', OFFICIAL], ['off', OFFICIAL]])
})

test('整包和单装包混装、守卫拦住功能组时：会话标题这一行不加载，DSH 自带的首条起名照常', { skip: NEEDS_APP }, t => {
  const run = byName(t, 'mixed-install')
  assert.deepEqual(settled(run), [['boot', OFFICIAL]])
  assert.deepEqual(run.registers.map(entry => entry.id), [OFFICIAL])
  // 日志里只有混装冲突：守卫的警告，和状态行在插件页报的错。
  assert.deepEqual(run.problems.map(problem => problem.type).sort(), ['error', 'warn'])
  assert.ok(run.problems.every(problem => /无法同时启用|cannot be enabled together/.test(problem.text)), JSON.stringify(run.problems))
})

test('官方首条起名仅注册一次，工作台开关和守卫重查不会尝试第二次注册', { skip: NEEDS_APP }, t => {
  for (const run of runsOnce(t).filter(item => item.name !== 'mixed-install')) {
    assert.deepEqual(run.registers.filter(entry => entry.error !== undefined), [], run.name)
    assert.deepEqual(run.registers.filter(entry => entry.before !== null), [], run.name)
    assert.deepEqual(run.problems, [], run.name)
    assert.deepEqual(run.registers.map(entry => entry.id), [OFFICIAL], run.name)
  }
})

test('混装冲突时工作台不加载，DSH 自带标题服务注册一次', { skip: NEEDS_APP }, t => {
  const run = byName(t, 'mixed-install')
  assert.deepEqual(run.registers.filter(entry => entry.error !== undefined || entry.before !== null), [])
  assert.deepEqual(run.registers.map(entry => entry.id), [OFFICIAL])
})
