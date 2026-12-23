import assert from 'node:assert/strict'
import fs, { appendFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { zstdCompressSync } from 'node:zlib'
import { memoryHeader, createMemoryStore } from '../lib/memory-store.js'
import { projectKey, readLog } from '../lib/workspace-move-log.js'
import * as api from '../lib/workspace-move.js'
import { emptyWorkspace, previousWorkspaceMove } from './helpers/workspace-move-empty.mjs'

const read = async path => JSON.parse(await readFile(path, 'utf8'))
const write = (path, value) => writeFile(path, JSON.stringify(value))
const appRunning = () => false
async function moved({ merge = false, producer = api, checkpointAtDestination = false, withMessage = false } = {}) {
  const { home, id, old, work } = await emptyWorkspace()
  const registry = join(home, 'storages', 'workspace.json'), data = join(home, 'dsh-workbench')
  const session = join(home, 'sessions', projectKey(old), 'a'), cp = join(data, 'checkpoints', 'a')
  await mkdir(session, { recursive: true })
  await mkdir(cp, { recursive: true })
  await writeFile(join(session, 'session.v4.jsonl'), JSON.stringify({ type: 'session', version: 4, id: 'a', createdAt: 1, cwd: old }) + '\n')
  if (withMessage) await appendFile(join(session, 'session.v4.jsonl'), '{"type":"user/message","seq":0,"time":2,"data":{"text":"旧会话"}}\n')
  const reg = await read(registry)
  reg.tables.workspaces[id].sessionIds = ['a']
  reg.tables.workspaces.other = { title: 'Other', path: join(home, 'other'), sessionIds: [] }
  reg.global.workspaceIds.push('other')
  if (merge) {
    reg.tables.workspaces.dst = { title: 'Dest', path: work, sessionIds: ['existing'] }
    reg.global.workspaceIds.push('dst')
  }
  await write(registry, reg)
  const folders = join(data, 'workspace-folders.json'), trust = join(data, 'workspace-trust.json')
  await write(folders, { version: 1, workspaces: { [id]: { externals: ['old-ext'] }, other: { writableSubfolders: [id] } } })
  await write(trust, { version: 1, workspaces: [{ path: old, trustedAt: '2025-01-01T00:00:00Z' }] })
  const lines = join(cp, 'checkpoints.jsonl')
  await writeFile(lines, JSON.stringify({ turn: 1, root: checkpointAtDestination ? work : old }) + '\n')
  const root = join(data, 'memory')
  const memory = createMemoryStore({ root, maxBytes: 16384 })
  await memory.write(old, { content: 'first', revision: (await memory.view(old)).revision })
  const plan = await producer.planWorkspaceMove({ home, workspaceId: id, targetPath: work, appRunning })
  const { moveId } = await producer.applyWorkspaceMove({ home, plan, appRunning })
  const options = { home, moveId, appRunning }
  return { home, id, old, work, registry, folders, trust, lines, cp, options,
    sourceMemory: join(root, plan.workbench.memory.from), targetMemory: join(root, plan.workbench.memory.to),
    check: () => api.workspaceMoveUndoCheck(options), undo: () => api.undoWorkspaceMove(options) }
}

async function unrelated(f) {
  const r = await read(f.registry)
  r.tables.workspaces.other.sessionIds.push('later')
  r.tables.workspaces.other.updatedAt = 'later-time'
  r.global.archivedSessionIds = ['later']
  await write(f.registry, r)
  const start = Date.now()
  await f.undo()
  const restored = await read(f.registry)
  assert.deepEqual(restored.tables.workspaces.other, r.tables.workspaces.other)
  assert.deepEqual(restored.global.archivedSessionIds, ['later'])
  assert.equal(restored.tables.workspaces[f.id].path, f.old)
  assert.equal(restored.tables.workspaces[f.id].title, basename(f.old))
  assert.ok(Date.parse(restored.tables.workspaces[f.id].updatedAt) >= start)
}
test('undo keeps unrelated registrations, timestamps and archive membership', async () => unrelated(await moved()))

test('undo reads a migration written by the 98ada82 release with later registry edits', async t => {
  const rev = '98ada8278163c3f8d6ab74caf96b5f2bbc5c0163'
  const producer = await previousWorkspaceMove(t, rev)
  if (!producer) return
  await unrelated(await moved({ producer }))
})

test('undo keeps a title edited after the folder move', async () => {
  const f = await moved(), r = await read(f.registry)
  r.tables.workspaces[f.id].title = 'Renamed'
  await write(f.registry, r)
  await f.undo()
  const row = (await read(f.registry)).tables.workspaces[f.id]
  assert.deepEqual([row.title, row.path], ['Renamed', f.old])
})

// rc.4 重开后生成的「新会话」已有权限和初始化事件，但还没有消息。
async function reopened(f, { compressed = false, replaceBlank = false, id = 'new', message = false } = {}) {
  const reg = await read(f.registry), row = reg.tables.workspaces[f.id]
  const project = join(f.home, 'sessions', projectKey(f.work))
  const dir = join(project, id), name = compressed ? 'session.v4.jsonl.zstd' : 'session.v4.jsonl'
  const log = join(dir, name)
  const header = { type: 'session', version: 4, id, createdAt: 2, cwd: f.work, isSeeded: false, delegationDepth: 0, agentPreset: 'standard' }
  const line = obj => JSON.stringify(obj) + '\n'
  const encode = text => compressed ? zstdCompressSync(Buffer.from(text)) : Buffer.from(text)
  const events = [
    ['permission/preset', { preset: 'default' }], ['sandbox/mode', { mode: 'workspace-write' }],
    ['approval/policy', { policy: 'on-request' }], ['session/end-seed', {}],
  ].map(([type, data], seq) => line({ type, data, seq, time: seq + 2 })).join('')
  const prompt = encode(line({ type: 'user/message', seq: 4, time: 6, data: { source: { kind: 'user' }, text: '请保留这条消息' } }))
  if (replaceBlank) {
    await rename(join(project, 'a'), join(f.home, 'retired'))
    row.sessionIds = []
  }
  row.sessionIds.unshift(id)
  await mkdir(dir)
  await writeFile(log, Buffer.concat([encode(line(header)), encode(events)]))
  await writeFile(join(dir, 'session.lock'), '')
  if (message) await appendFile(log, prompt)
  await write(f.registry, reg)
  return { log, prompt, header, events, restored: join(f.home, 'sessions', projectKey(f.old), id, name) }
}

for (const compressed of [false, true]) {
  test(`391.1-R3 重开后空白会话随撤销回原目录，保留登记和初始化事件（压缩 ${compressed}）`, async () => {
    const f = await moved()
    const { log, restored, header, events } = await reopened(f, { compressed })
    assert.deepEqual(await f.check(), { undoable: true })
    assert.equal((await f.undo()).status, 'undone')
    const row = (await read(f.registry)).tables.workspaces[f.id]
    assert.equal(row.path, f.old)
    assert.deepEqual(row.sessionIds, ['new', 'a'])
    const result = readLog(await readFile(restored), compressed ? 'zstd' : 'none')
    assert.deepEqual(result.header, { ...header, cwd: f.old })
    assert.equal(result.text.slice(result.headerLine.length), events)
    await assert.rejects(stat(log), { code: 'ENOENT' })
  })
}

test('391.1-R3 重开替换了旧空白会话时，撤销只带回当前空白会话，旧备份不复活', async () => {
  const f = await moved()
  const { restored } = await reopened(f, { compressed: true, replaceBlank: true })
  assert.deepEqual(await f.check(), { undoable: true })
  await f.undo()
  assert.deepEqual((await read(f.registry)).tables.workspaces[f.id].sessionIds, ['new'])
  assert.equal(readLog(await readFile(restored), 'zstd').header.cwd, f.old)
  await assert.rejects(stat(join(f.home, 'sessions', projectKey(f.old), 'a')), { code: 'ENOENT' })
  const before = join(f.home, 'dsh-workbench', 'workspace-moves', f.options.moveId, 'before')
  assert.equal((await read(join(before, 'sessions', projectKey(f.old), 'a', 'session.v4.jsonl'))).id, 'a')
})

test('391.1-R3 消失的旧会话有消息时仍报冲突，不能按空白会话跳过', async () => {
  const f = await moved({ withMessage: true })
  const { log } = await reopened(f, { replaceBlank: true })
  const registry = await readFile(f.registry)
  assert.deepEqual((await f.check()).sessions, ['a'])
  await assert.rejects(f.undo(), { code: 'changed-since-move' })
  assert.deepEqual(await readFile(f.registry), registry)
  assert.equal(readLog(await readFile(log), 'none').header.cwd, f.work)
})

test('391.1-R3 新会话只有一条消息也拒绝撤销，登记及日志保持原样', async () => {
  const f = await moved()
  const { log } = await reopened(f, { compressed: true, message: true })
  const registry = await readFile(f.registry), bytes = await readFile(log)
  assert.deepEqual((await f.check()).conflict, { code: 'new-sessions', count: 1 })
  await assert.rejects(f.undo(), { code: 'changed-since-move' })
  assert.deepEqual(await readFile(f.registry), registry)
  assert.deepEqual(await readFile(log), bytes)
})

test('391.1-R3 预检后发了消息，执行撤销时重新核对，只统计有内容的新会话', async () => {
  const f = await moved()
  const blank = await reopened(f)
  const later = await reopened(f, { id: 'later' })
  assert.equal((await f.check()).undoable, true)
  await appendFile(later.log, later.prompt)
  await assert.rejects(f.undo(), e => e.code === 'changed-since-move' && e.details.conflict.count === 1)
  assert.equal((await read(f.registry)).tables.workspaces[f.id].path, f.work)
  assert.equal(readLog(await readFile(blank.log), 'none').header.cwd, f.work)
  assert.match(await readFile(later.log, 'utf8'), /请保留这条消息/)
})

test('391.1-R3 最后一刻才落盘的消息不被空白会话头覆盖', async t => {
  const f = await moved()
  const { log, prompt } = await reopened(f)
  const registry = await readFile(f.registry)
  const original = fs.rename
  const hook = t.mock.method(fs, 'rename', async (from, to) => {
    if (from === dirname(log)) await appendFile(log, prompt)
    return original(from, to)
  })
  syncBuiltinESMExports()
  try {
    await assert.rejects(f.undo(), { code: 'changed-since-move' })
  } finally {
    hook.mock.restore()
    syncBuiltinESMExports()
  }
  assert.match(await readFile(log, 'utf8'), /请保留这条消息/)
  assert.deepEqual(await readFile(f.registry), registry)
})

test('391.1-R3 只含会话头也能随迁，旧目录已占用或记录不完整时不能写入', async () => {
  const f = await moved()
  const { log, header, restored } = await reopened(f)
  const line = JSON.stringify(header) + '\n'
  await writeFile(log, line + '{"type":"user/message"')
  assert.equal((await f.check()).undoable, false)
  await writeFile(log, line)
  assert.equal((await f.check()).undoable, true)
  await mkdir(dirname(restored), { recursive: true })
  await writeFile(restored, '不能覆盖')
  assert.equal((await f.check()).undoable, false)
  await assert.rejects(f.undo(), { code: 'changed-since-move' })
  assert.equal(await readFile(restored, 'utf8'), '不能覆盖')
  assert.equal(await readFile(log, 'utf8'), line)
})

for (const [conflict, count] of [['path-changed', 0], ['new-sessions', 2], ['original-occupied', 0]]) {
  test('undo identifies ' + conflict + ' before writing', async () => {
    const f = await moved(), r = await read(f.registry)
    if (conflict === 'path-changed') r.tables.workspaces[f.id].path = join(f.home, 'third')
    if (count) r.tables.workspaces[f.id].sessionIds.push('new1', 'new2')
    if (conflict === 'original-occupied') await mkdir(f.sourceMemory)
    await write(f.registry, r)
    const expected = count ? { code: conflict, count } : { code: conflict }
    assert.deepEqual((await f.check()).conflict, expected)
    await assert.rejects(f.undo(), e => e.code === 'changed-since-move' && e.details.conflict.code === conflict && (!count || e.message.includes(count + ' 个会话')))
    assert.deepEqual(await read(f.registry), r)
  })
}

for (const newDefault of ['dst', 'other']) test('undo merge with a later session and default ' + newDefault, async () => {
  const f = await moved({ merge: true }), r = await read(f.registry)
  r.tables.workspaces.dst.sessionIds.push('unrelated')
  r.global.defaultWorkspaceId = newDefault
  await write(f.registry, r)
  await f.undo()
  const restored = await read(f.registry)
  assert.deepEqual(restored.global.workspaceIds, [f.id, 'other', 'dst'])
  assert.deepEqual(restored.tables.workspaces[f.id].sessionIds, ['a'])
  assert.deepEqual(restored.tables.workspaces.dst.sessionIds, ['existing', 'unrelated'])
  assert.equal(restored.global.defaultWorkspaceId, newDefault === 'dst' ? f.id : newDefault)
})

test('undo restores trust and folder memberships while keeping later workspace settings', async () => {
  const f = await moved({ merge: true })
  const trust = await read(f.trust), folders = await read(f.folders)
  trust.workspaces.push({ path: '/another', trustedAt: 'later' })
  folders.workspaces.dst.externals.push('later')
  folders.workspaces.other.writableSubfolders.push('later')
  folders.workspaces.later = { externals: ['independent'] }
  await write(f.trust, trust)
  await write(f.folders, folders)
  await f.undo()
  assert.deepEqual((await read(f.trust)).workspaces, [{ ...trust.workspaces[0], path: f.old }, trust.workspaces[1]])
  const restored = (await read(f.folders)).workspaces
  assert.deepEqual(restored[f.id].externals, ['old-ext'])
  assert.deepEqual(restored.dst.externals, ['later'])
  assert.deepEqual(restored.other.writableSubfolders, [f.id, 'later'])
  assert.deepEqual(restored.later, folders.workspaces.later)
})

test('新迁移和撤销都不改写旧格式的检查点、追加记录和撤销记录', async () => {
  const f = await moved()
  const lines = JSON.stringify({ turn: 1, root: f.old }) + '\n'
  const later = JSON.stringify({ turn: 2, root: f.work }) + '\n'
  await appendFile(f.lines, later)
  const point = join(f.cp, 'restore.json')
  await write(point, { root: f.work })
  await f.undo()
  assert.equal(await readFile(f.lines, 'utf8'), lines + later)
  assert.deepEqual(await read(point), { root: f.work })
})

// 这些路径只有旧版迁移改过，撤销时仍按旧版的备份还原。
function testOldMove(name, verify, options) {
  test('481693c: ' + name, async t => {
    const producer = await previousWorkspaceMove(t)
    if (producer) await verify(await moved({ ...options, producer }))
  })
}

testOldMove('undo rewrites an appended checkpoint and a newly created restore file', async f => {
  assert.equal((await read(f.lines)).root, f.work)
  await appendFile(f.lines, JSON.stringify({ turn: 2, root: join(f.work, 'sub'), note: 'later' }) + '\n')
  await write(join(f.cp, 'restore.json'), { cwd: f.work, value: 'new' })
  await f.undo()
  assert.deepEqual((await readFile(f.lines, 'utf8')).trimEnd().split('\n').map(s => JSON.parse(s)),
    [{ turn: 1, root: f.old }, { turn: 2, root: join(f.old, 'sub'), note: 'later' }])
  assert.deepEqual(await read(join(f.cp, 'restore.json')), { cwd: f.old, value: 'new' })
})

test('undo returns the live memory directory and keeps its new body', async () => {
  const f = await moved(), inode = (await stat(f.targetMemory)).ino
  await writeFile(join(f.targetMemory, 'MEMORY.md'), memoryHeader({ path: f.work, kind: 'workspace' }) + 'replacement\n')
  await f.undo()
  assert.equal((await stat(f.sourceMemory)).ino, inode)
  assert.equal(await readFile(join(f.sourceMemory, 'MEMORY.md'), 'utf8'), memoryHeader({ path: f.old, kind: 'workspace' }) + 'replacement\n')
})

testOldMove('undo refuses a relocated checkpoint whose root no longer identifies the moved workspace', async f => {
  const content = JSON.stringify({ turn: 1, root: join(f.home, 'third') }) + '\n'
  await writeFile(f.lines, content)
  assert.equal((await f.check()).undoable, false)
  await assert.rejects(f.undo(), { code: 'changed-since-move' })
  assert.equal(await readFile(f.lines, 'utf8'), content)
})

testOldMove('undo keeps checkpoint paths already at the destination before the move and remaps only the later rows', async f => {
  await appendFile(f.lines, JSON.stringify({ turn: 2, root: f.work }) + '\n')
  await f.undo()
  const rows = (await readFile(f.lines, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(rows.map(row => row.root), [f.work, f.old])
}, { checkpointAtDestination: true })

testOldMove('undo accepts readable checkpoint JSON with new formatting and preserves additional fields', async f => {
  const path = join(f.cp, 'restore.json')
  await writeFile(path, JSON.stringify({ root: f.work, sequence: 4 }, null, 4))
  await f.undo()
  assert.deepEqual(await read(path), { root: f.old, sequence: 4 })
})

testOldMove('unreadable moved checkpoint paths block undo, while an unrelated malformed appended line is preserved', async f => {
  const movedLine = await readFile(f.lines, 'utf8')
  await writeFile(f.lines, 'broken checkpoint\n')
  assert.equal((await f.check()).conflict?.code, 'checkpoint-changed')
  await writeFile(f.lines, movedLine + 'unrelated broken line\n')
  await f.undo()
  assert.equal(await readFile(f.lines, 'utf8'), JSON.stringify({ turn: 1, root: f.old }) + '\nunrelated broken line\n')
})
