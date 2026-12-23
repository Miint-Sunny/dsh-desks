import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCompactionState } from '../lib/compaction-state.js'

function withDir(run) {
  const dir = mkdtempSync(join(tmpdir(), 'dwb-compaction-state-'))
  try { return run(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('旧工作线经校验后忽略，闲时设置和提示词仍可读写', () => withDir(dir => {
  writeFileSync(join(dir, 'compaction.json'), JSON.stringify({
    version: 1,
    defaults: { work: 400_000, idle: 300_000, idleMinutes: 30 },
    sessions: { own: { work: 200_000 }, idle: { work: 100_000, idleMinutes: 60 } },
    prompt: { selection: 'custom', custom: 'keep goals' },
  }))
  const state = createCompactionState({ dir })
  assert.equal(state.reason(), null)
  assert.deepEqual(state.defaults(), { idle: 300_000, idleMinutes: 30 })
  assert.deepEqual(state.effective('own'), { idle: 300_000, idleMinutes: 30, overridden: false })
  assert.deepEqual(state.effective('idle'), { idle: 300_000, idleMinutes: 60, overridden: true })
  state.setSession('new', { idle: 200_000 })
  const reopened = createCompactionState({ dir })
  assert.deepEqual(reopened.prompt(), { selection: 'custom', custom: 'keep goals' })
  assert.equal(reopened.effective('new').idle, 200_000)
  assert.equal(readFileSync(join(dir, 'compaction.json'), 'utf8').includes('"work"'), false)
}))

test('已移除的工作线不再接受写入，旧文件里的无效工作线仍算损坏', () => withDir(dir => {
  const state = createCompactionState({ dir })
  assert.throws(() => state.setSession('a', { work: 100_000 }), /invalid/)
  assert.throws(() => state.setDefaults({ work: null }), /invalid/)
  assert.equal(existsSync(join(dir, 'compaction.json')), false)
  writeFileSync(join(dir, 'compaction.json'), JSON.stringify({ version: 1, defaults: { work: -1 }, sessions: {} }))
  assert.equal(createCompactionState({ dir }).reason(), 'corrupt')
}))

test('什么都没设时默认都关闭，提示词是官方原文，也不写文件', () => withDir(dir => {
  const state = createCompactionState({ dir })
  assert.deepEqual(state.effective('s1'), { idle: null, idleMinutes: 30, overridden: false })
  assert.deepEqual(state.prompt(), { selection: 'official', custom: '' })
  assert.equal(existsSync(join(dir, 'compaction.json')), false)
}))

test('改一个会话只影响这个会话，重开还在', () => withDir(dir => {
  createCompactionState({ dir }).setSession('s1', { idle: 300_000 })
  const state = createCompactionState({ dir })
  assert.deepEqual(state.effective('s1'), { idle: 300_000, idleMinutes: 30, overridden: true })
  assert.deepEqual(state.effective('s2'), { idle: null, idleMinutes: 30, overridden: false })
}))

test('改回和默认一样就不再算单独记', () => withDir(dir => {
  const state = createCompactionState({ dir })
  state.setSession('s1', { idle: 300_000, idleMinutes: 60 })
  state.setSession('s1', { idle: null })
  assert.deepEqual(state.effective('s1'), { idle: null, idleMinutes: 60, overridden: true })
  state.setSession('s1', { idleMinutes: 30 })
  assert.equal(state.effective('s1').overridden, false)
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'compaction.json'), 'utf8')).sessions, {})
}))

test('恢复默认清掉这个会话的设置', () => withDir(dir => {
  const state = createCompactionState({ dir })
  state.setSession('s1', { idle: 400_000 })
  state.resetSession('s1')
  assert.deepEqual(state.effective('s1'), { idle: null, idleMinutes: 30, overridden: false })
}))

test('改默认影响没单独设的会话，不影响单独设过的', () => withDir(dir => {
  const state = createCompactionState({ dir })
  state.setSession('s1', { idle: 200_000 })
  state.setDefaults({ idle: 300_000 })
  assert.deepEqual(state.effective('s1'), { idle: 200_000, idleMinutes: 30, overridden: true })
  assert.deepEqual(state.effective('s2'), { idle: 300_000, idleMinutes: 30, overridden: false })
  assert.deepEqual(state.defaults(), { idle: 300_000, idleMinutes: 30 })
}))

test('分叉的会话没单独设时跟原会话走，自己设了以自己为准', () => withDir(dir => {
  const state = createCompactionState({ dir })
  state.setSession('parent', { idle: 300_000 })
  assert.deepEqual(state.effective('child', 'parent'), { idle: 300_000, idleMinutes: 30, overridden: false })
  state.setSession('child', { idle: 400_000 })
  assert.equal(state.effective('child', 'parent').idle, 400_000)
}))

test('档位只收 100K 的整数倍，时长只收列出的几档，其余报错不写入', () => withDir(dir => {
  const state = createCompactionState({ dir })
  for (const bad of [{ idle: 50_000 }, { idle: 150_000 }, { work: null }, { work: 100_000 }, { idle: '300000' }, { idleMinutes: 7 }, { nope: 1 }]) {
    assert.throws(() => state.setSession('s1', bad), /invalid/)
    assert.throws(() => state.setDefaults(bad), /invalid/)
  }
  assert.equal(state.effective('s1').overridden, false)
  assert.equal(existsSync(join(dir, 'compaction.json')), false)
}))

test('会话 id 不合法时报错', () => withDir(dir => {
  const state = createCompactionState({ dir })
  for (const id of ['', '../x', 'a b', 'x'.repeat(201)]) assert.throws(() => state.setSession(id, { idle: 300_000 }), /invalid/)
}))

test('提示词三档能存能读，自定义文字选别的档也留着', () => withDir(dir => {
  const state = createCompactionState({ dir })
  state.setPrompt({ selection: 'custom', custom: '只保留目标' })
  assert.deepEqual(createCompactionState({ dir }).prompt(), { selection: 'custom', custom: '只保留目标' })
  state.setPrompt({ selection: 'seven' })
  assert.deepEqual(createCompactionState({ dir }).prompt(), { selection: 'seven', custom: '只保留目标' })
  state.setPrompt({ selection: 'official' })
  assert.equal(state.prompt().selection, 'official')
}))

test('自定义不能是空的，也不能太长', () => withDir(dir => {
  const state = createCompactionState({ dir, maxPromptChars: 100 })
  assert.throws(() => state.setPrompt({ selection: 'custom', custom: '   ' }), /invalid/)
  assert.throws(() => state.setPrompt({ selection: 'custom' }), /invalid/)
  assert.throws(() => state.setPrompt({ selection: 'custom', custom: 'x'.repeat(101) }), /invalid/)
  assert.throws(() => state.setPrompt({ selection: 'other' }), /invalid/)
  assert.equal(state.prompt().selection, 'official')
}))

test('文件坏了按默认回答并报出来，第一次写之前留一份 .bad', () => withDir(dir => {
  writeFileSync(join(dir, 'compaction.json'), '{bad json')
  const state = createCompactionState({ dir })
  assert.equal(state.reason(), 'corrupt')
  assert.equal(state.effective('s1').idle, null)
  assert.equal(readFileSync(join(dir, 'compaction.json'), 'utf8'), '{bad json')
  state.setSession('s1', { idle: 300_000 })
  assert.equal(readFileSync(join(dir, 'compaction.json.bad'), 'utf8'), '{bad json')
  assert.equal(createCompactionState({ dir }).reason(), null)
}))

test('形状不对也算坏文件', () => withDir(dir => {
  writeFileSync(join(dir, 'compaction.json'), JSON.stringify({ version: 1, defaults: { idle: 7 }, sessions: {} }))
  assert.equal(createCompactionState({ dir }).reason(), 'corrupt')
}))

test('会话数有上限，超过时丢最早的', () => withDir(dir => {
  const state = createCompactionState({ dir, maxSessions: 2 })
  state.setSession('a', { idle: 300_000 })
  state.setSession('b', { idle: 300_000 })
  state.setSession('c', { idle: 300_000 })
  assert.equal(state.effective('a').overridden, false)
  assert.equal(state.effective('b').overridden, true)
  assert.equal(state.effective('c').overridden, true)
}))

test('写文件走临时文件改名，不留临时文件', () => withDir(dir => {
  createCompactionState({ dir }).setSession('s1', { idle: 300_000 })
  assert.deepEqual(readdirSync(dir), ['compaction.json'])
}))

test('FW1-10 自定义空闲档位可重新载入，只迁移过期时长', () => withDir(dir => {
  const old = createCompactionState({ dir })
  old.setSession('a', { idle: 100000, idleMinutes: 15 })
  old.setPrompt({ selection: 'custom', custom: 'keep' })
  const create = () => createCompactionState({ dir, idleChoices: [10, 20] })
  const s = create()
  assert.equal(s.reason(), null)
  assert.equal(s.defaults().idleMinutes, 10)
  assert.equal(s.effective('a').idle, 100000)
  assert.equal(s.effective('a').idleMinutes, 10)
  s.setSession('b', { idle: 200000 })
  assert.equal(create().prompt().custom, 'keep')
  assert.equal(create().effective('b').idle, 200000)
}))

test('FW1-11 落盘失败后原实例与重开配置保持一致', () => withDir(dir => {
  const path = join(dir, 'blocked')
  writeFileSync(path, 'file')
  const state = createCompactionState({ dir: path })
  assert.throws(() => state.setDefaults({ work: null }))
  assert.equal(state.defaults().idle, null)
  assert.throws(() => state.setSession('a', { idle: 200000 }))
  assert.equal(state.effective('a').overridden, false)
}))
