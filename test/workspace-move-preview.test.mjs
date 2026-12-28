import assert from 'node:assert/strict'
import { appendFile, mkdir, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { dirname, join, parse, relative } from 'node:path'
import { test } from 'node:test'
import { zstdCompressSync } from 'node:zlib'
import { createCheckpointsService } from '../lib/checkpoints.js'
import { identity } from '../lib/checkpoints-files.js'
import { createCheckpointsStore } from '../lib/checkpoints-store.js'
import { applyWorkspaceMove, pendingWorkspaceMoves, planWorkspaceMove, recoverWorkspaceMove, undoWorkspaceMove, workspaceMoveUndoCheck } from '../lib/workspace-move.js'
import { planView } from '../lib/workspace-move-route.js'
import { memoryHeader, memoryKey } from '../lib/memory-store.js'
import { projectKey, readLog } from '../lib/workspace-move-log.js'
import { createLocalSubprocess, fileToolChange, runGit } from './checkpoints-spawn.mjs'
import { emptyWorkspace, previousWorkspaceMove } from './helpers/workspace-move-empty.mjs'
import { treeHashes } from './helpers/dsh-app.mjs'
import { tempDir } from './helpers/temp-dir.mjs'

async function fixture({ nested = false } = {}) {
  const home = await realpath(await tempDir('dwb-preview-'))
  const target = join(home, 'new')
  const source = nested ? join(target, 'a') : join(home, 'old')
  const data = join(home, 'dsh-workbench')
  const log = join(home, 'sessions', projectKey(source), 'session-a', 'session.v4.jsonl')
  await Promise.all([source, target, data, dirname(log), join(home, 'storages')].map(dir => mkdir(dir, { recursive: true })))
  const registry = {
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, workspaceIds: ['ws'] },
    tables: { workspaces: { ws: { title: 'old', path: source, sessionIds: ['session-a'] } } },
  }
  await writeFile(join(home, 'storages/workspace.json'), JSON.stringify(registry))
  await writeFile(log, JSON.stringify({ type: 'session', version: 4, id: 'session-a', cwd: source, createdAt: 1 }) + '\n')
  const preview = (targetPath = target) => planWorkspaceMove({ home, workspaceId: 'ws', targetPath, appRunning: () => false })
  return { home, source, target, data, log, preview }
}

// 用实际服务写出检查点和一次恢复的收据，迁移后用新实例读回。
async function savedCheckpoint(t, { nested = false, git = true, added = false, writer = createCheckpointsService, mixed = false } = {}) {
  const f = await fixture({ nested })
  const { source, target, data, log } = f
  const id = 'session-a', store = createCheckpointsStore(join(data, 'checkpoints'))
  const events = []
  const session = { id, header: JSON.parse(await readFile(log)), get seq() { return events.length }, eventAt: i => events[i] }
  const agent = { session, status: 'idle' }
  const host = { cwd: source }
  const start = (create = createCheckpointsService) => create({
    agents: new Map([[id, agent]]), workingDirectory: { get: () => host.cwd },
    subprocess: createLocalSubprocess(), dataRoot: store.root, fs: { processPath: target => target.path },
  })
  if (nested) await mkdir(join(target, 'b'))
  if (git) for (const dir of nested ? [target] : [source, target]) {
    const result = await runGit(dir, ['init', '--template='])
    assert.equal(result.exitCode, 0, result.stderr)
  }
  const path = join(source, 'note')
  const save = async (create, turn, content) => {
    const service = start(create)
    const emit = type => {
      const event = { type, seq: events.length, time: Date.now(), data: { turn } }
      events.push(event)
      service.onSessionEvent(session, event)
    }
    emit('turn/start')
    const exec = { agent }
    await service.onPreExecute(exec, () => {})
    await fileToolChange(service, exec, path, content)
    emit('turn/end')
    return service
  }
  if (!added) await writeFile(path, mixed ? 'original' : 'before')
  if (mixed) await (await save(writer, 1, 'before')).dispose()
  const turn = mixed ? 2 : 1
  const service = await save(mixed ? createCheckpointsService : writer, turn, 'after')
  await appendFile(log, events.map(event => JSON.stringify(event) + '\n').join(''))
  const restore = async service => {
    const preview = await service.preview(id, turn)
    assert.equal(preview.status, 200)
    const { version, manifest, kind } = await preview.json()
    assert.equal(kind, git ? 'git' : 'files')
    const result = await service.restore(id, turn, version, host.cwd, manifest)
    assert.equal(result.status, 200)
    const note = readFile(join(host.cwd, 'note'), 'utf8')
    if (added) await assert.rejects(note, { code: 'ENOENT' })
    else assert.equal(await note, 'before')
    return (await result.json()).undoId
  }
  const undoId = await restore(service)
  await service.dispose()
  const records = () => treeHashes(store.sessionDir(id))
  const move = async (to = target) => {
    const plan = await f.preview(to)
    const { moveId } = await applyWorkspaceMove({ home: f.home, plan, appRunning: () => false })
    session.header.cwd = host.cwd = to
    const undo = async () => {
      await undoWorkspaceMove({ home: f.home, moveId, appRunning: () => false })
      session.header.cwd = source
    }
    return { view: planView(plan, []), undo }
  }
  const check = async (back = async () => {}) => {
    const restarted = start()
    t.after(() => restarted.dispose())
    const before = treeHashes(f.home)
    assert.equal((await restarted.undo(id, undoId)).status, 409)
    for (let n = 1; n <= turn; n++) {
      assert.equal((await restarted.preview(id, n)).status, 409)
      assert.equal((await restarted.restore(id, n)).status, 409)
    }
    assert.deepEqual(treeHashes(f.home), before)
    await back()
    host.cwd = source
    assert.equal((await restarted.preview(id, turn)).status, 200)
    assert.equal((await restarted.undo(id, undoId)).status, 200)
    assert.equal(await readFile(join(source, 'note'), 'utf8'), 'after')
    await restore(restarted)
  }
  return { ...f, id, store, records, move, check }
}

for (const nested of [true, false]) {
  test(`换到${nested ? '仓库根目录' : '另一个仓库'}后切回原目录，可以预览、撤销和再次恢复`, async t => {
    const { source, records, move, check, preview } = await savedCheckpoint(t, { nested })
    const before = records()
    const { view } = await move()
    assert.deepEqual(records(), before)
    assert.equal(view.carries.includes('checkpoints'), false)
    assert.deepEqual(view.warnings, [{ code: 'checkpoints-retained', count: 1 }])
    // 若直接把主文件夹改回原目录，检查点已经指向目标，不应再提示切回。
    assert.deepEqual(planView(await preview(source), []).warnings, [])
    await check()
  })
}

for (const kind of ['仓库子目录', '上级仓库', '仓库根目录', '普通文件夹']) {
  test(`v2 检查点在${kind}改名后拒绝写入，改回原名后能撤销和恢复`, async t => {
    const nested = kind === '仓库子目录' || kind === '上级仓库'
    const { home, source, records, move, check } = await savedCheckpoint(t, { nested, git: kind !== '普通文件夹', added: true })
    const original = records()
    const from = kind === '上级仓库' ? dirname(source) : source
    const to = from + '-renamed'
    await rename(from, to)
    // 复用旧名称的另一目录不应收到撤销写回的文件。
    await mkdir(from)
    await writeFile(join(from, 'other'), 'unrelated')
    const { view } = await move(kind === '上级仓库' ? join(to, 'a') : to)
    const after = records()
    await check(async () => {
      await rename(from, join(home, 'unrelated'))
      await rename(to, from)
    })
    assert.deepEqual(after, original)
    assert.equal(view.carries.includes('checkpoints'), false)
    assert.deepEqual(view.warnings, [{ code: 'checkpoints-retained', count: 1 }])
  })
}

for (const kind of ['同仓兄弟目录', '同仓根目录']) {
  test(`旧 Git 检查点与迁移后的会话头冲突时只允许分叉，撤销迁移后恢复可用（${kind}）`, async t => {
    const old = await previousWorkspaceMove(t, 'ca836a68196c7ee4b7d787be919c926799406bc4')
    if (!old) return
    const { createCheckpointsService: writer } = await import(new URL('./checkpoints.js', old.moduleUrl))
    const { move, check, store, id, target } = await savedCheckpoint(t, { nested: true, writer })
    const destination = kind === '同仓兄弟目录' ? join(target, 'b') : target
    const { undo } = await move(destination)
    // 后来写入的新版元信息不能替旧版证明原目录。
    await store.writeMeta(id, { kind: 'git', root: target, cwd: destination })
    await writeFile(join(destination, 'draft'), 'new')
    await check(undo)
  })
}

for (const kind of ['两个普通文件夹', '两个独立仓库', '两代检查点混用']) {
  test(`更换文件夹后拒绝用旧记录写入新位置（${kind}）`, async t => {
    const old = await previousWorkspaceMove(t, 'ca836a68196c7ee4b7d787be919c926799406bc4')
    if (!old) return
    const { createCheckpointsService: writer } = await import(new URL('./checkpoints.js', old.moduleUrl))
    const mixed = kind === '两代检查点混用'
    const { target, records, move, check, store, id } = await savedCheckpoint(t, { git: kind === '两个独立仓库', writer, mixed })
    assert.deepEqual((await store.readEntries(id)).map(row => row.legacy), mixed ? [true, false] : [true])
    await writeFile(join(target, 'note'), 'other-folder')
    const original = records()
    const { undo, view } = await move()
    assert.deepEqual(view.warnings, [{ code: 'checkpoints-retained', count: mixed ? 2 : 1 }])
    const after = records()
    await check(mixed ? undefined : undo)
    assert.deepEqual(after, original)
  })
}

test('撤销迁移时，原记录不变，迁移后在另一目录保存的检查点和撤销记录也留在各自的目录', async t => {
  const { source, target, id, store, records, move } = await savedCheckpoint(t, { git: false })
  const [entry] = await store.readEntries(id)
  const { view, undo } = await move()
  const directoryId = identity(await stat(target, { bigint: true }))
  const next = { ...entry, turn: 2, seq: 2, cwd: target, root: target, directoryId, rootId: directoryId }
  await store.appendEntry(id, next)
  await store.writeMeta(id, { kind: 'files', cwd: target, root: target })
  await store.writeRestore(id, next)
  const current = records()
  await undo()
  assert.equal((await store.readEntries(id))[0].cwd, source)
  assert.deepEqual(records(), current)
  assert.deepEqual(view.warnings, [{ code: 'checkpoints-retained', count: 1 }])
})

// rc.4 的 workingDirectory 从会话头开始，按顺序回放 workspace-root/change。
function replay(bytes, compression) {
  const [header, ...events] = readLog(bytes, compression).text.trimEnd().split('\n').map(line => JSON.parse(line))
  const cwd = events.reduce((path, event) => event.type === 'workspace-root/change' ? event.data.cwd : path, header.cwd)
  return { header, events, cwd }
}

for (const compression of ['none', 'zstd']) {
  test(`迁移并撤销回到旧主目录的会话：A → C → A，保留对话、执行主机和迁后追加（${compression}）`, async () => {
    const { home, source, target, log, preview } = await fixture()
    const appRunning = () => false
    const third = join(home, 'third')
    await mkdir(third)
    const header = { type: 'session', version: 4, id: 'session-a', cwd: source, createdAt: 1, isSeeded: true, parentSession: 'parent', delegationDepth: 0 }
    const events = [
      { seq: 0, time: 2, type: 'workspace-root/change', data: { cwd: source } },
      { seq: 1, time: 3, type: 'workspace-root/change', data: { cwd: third } },
      { seq: 2, time: 4, type: 'workspace-root/change', data: { cwd: source, host: { id: 'vm', cwd: source } } },
      { seq: 3, time: 5, type: 'session/end-seed', data: { inherited: true } },
      { seq: 4, time: 6, type: 'working-directory/change', data: { cwd: third } },
      { seq: 5, time: 7, type: 'message', data: { text: source, cwd: source } },
    ]
    const batch = rows => {
      const plain = Buffer.from(rows.map(row => JSON.stringify(row) + '\n').join(''))
      return compression === 'zstd' ? zstdCompressSync(plain) : plain
    }
    const path = compression === 'zstd' ? log + '.zstd' : log
    if (path !== log) await rename(log, path)
    const original = Buffer.concat([batch([header]), batch(events.slice(0, 4)), batch(events.slice(4))])
    await writeFile(path, original)
    const plan = await preview()
    assert.deepEqual(plan.blockers, [])
    const { moveId } = await applyWorkspaceMove({ home, plan, appRunning })
    assert.ok((await stat(source)).isDirectory())
    const moved = path.replace(projectKey(source), projectKey(target))
    const result = replay(await readFile(moved), compression)
    assert.equal(result.cwd, target)
    assert.equal(result.header.cwd, target)
    const expected = structuredClone(events)
    expected[2].data.cwd = target
    assert.deepEqual(result.events, expected)
    const tail = batch([{ seq: 6, time: 8, type: 'message', data: { text: target } }])
    await appendFile(moved, tail)
    assert.deepEqual(await workspaceMoveUndoCheck({ home, moveId }), { undoable: true, appended: ['session-a'] })
    await undoWorkspaceMove({ home, moveId, appRunning })
    const restored = await readFile(path)
    assert.equal(replay(restored, compression).cwd, source)
    assert.deepEqual(restored, Buffer.concat([original, tail]))
  })
}

test('目录事件最后指向另一个工作目录时，迁移不替换该选择', async () => {
  const { home, source, target, log, preview } = await fixture()
  const third = join(home, 'third')
  await mkdir(third)
  const events = [source, third].map((cwd, seq) => ({ type: 'workspace-root/change', seq, time: seq + 2, data: { cwd } }))
  await appendFile(log, events.map(row => JSON.stringify(row) + '\n').join(''))
  await applyWorkspaceMove({ home, plan: await preview(), appRunning: () => false })
  const result = replay(await readFile(log.replace(projectKey(source), projectKey(target))), 'none')
  assert.equal(result.cwd, third)
  assert.equal(result.header.cwd, target)
  assert.deepEqual(result.events, events)
})

test('目录事件无法安全回放时，预览拒绝迁移而非只改会话头', async () => {
  const { log, preview } = await fixture()
  await appendFile(log, '{"type":"workspace-root/change","seq":0,"time":2,"data":{"cwd":"relative"}}\n')
  assert.ok((await preview()).blockers.some(row => row.code === 'log-format' && row.sessionId === 'session-a'))
})

test('目录别名在预览后从源工作区改指另一个目录时要求重新预览', async () => {
  const { home, source, target, log, preview } = await fixture()
  const alias = join(home, 'alias')
  await symlink(source, alias, 'dir')
  await appendFile(log, JSON.stringify({ type: 'workspace-root/change', seq: 0, time: 2, data: { cwd: alias } }) + '\n')
  const plan = await preview()
  assert.deepEqual(plan.blockers, [])
  await rename(alias, alias + '.old')
  await symlink(target, alias, 'dir')
  await assert.rejects(applyWorkspaceMove({ home, plan, appRunning: () => false }), { code: 'stale-plan' })
})

test('撤销带回迁后追加的目录事件时，最后一次回到新主目录的选择也跟着回到原位置', async () => {
  const { home, source, target, log, preview } = await fixture()
  const appRunning = () => false
  const { moveId } = await applyWorkspaceMove({ home, plan: await preview(), appRunning })
  const events = [home, target].map((cwd, seq) => ({ type: 'workspace-root/change', seq, time: seq + 2, data: { cwd } }))
  await appendFile(log.replace(projectKey(source), projectKey(target)), events.map(row => JSON.stringify(row) + '\n').join(''))
  await undoWorkspaceMove({ home, moveId, appRunning })
  const restored = replay(await readFile(log), 'none')
  assert.equal(restored.cwd, source)
  assert.equal(restored.events[0].data.cwd, home)
})

test('撤销预检拒绝无法回放的追加目录事件，保留迁后文件', async () => {
  const { home, source, target, log, preview } = await fixture()
  const appRunning = () => false
  const { moveId } = await applyWorkspaceMove({ home, plan: await preview(), appRunning })
  const moved = log.replace(projectKey(source), projectKey(target))
  await appendFile(moved, '{"type":"workspace-root/change","seq":0,"time":2,"data":{"cwd":"relative"}}\n')
  const before = await readFile(moved)
  assert.equal((await workspaceMoveUndoCheck({ home, moveId })).undoable, false)
  await assert.rejects(undoWorkspaceMove({ home, moveId, appRunning }), { code: 'changed-since-move' })
  assert.deepEqual(await readFile(moved), before)
})

test('预览只计原文件夹内的检查点，同轮增量、重开轮次和格式重叠按存储的读法去重', async () => {
  const { home, data, source, target, preview } = await fixture()
  const dir = join(data, 'checkpoints/session-a')
  await mkdir(dir, { recursive: true })
  const row = (turn, seq, cwd) => JSON.stringify({ turn, seq, time: 1, kind: 'files', root: cwd, cwd, captures: {} }) + '\n'
  await writeFile(join(dir, 'meta.json'), JSON.stringify({ kind: 'git', root: home, cwd: source }))
  const git = JSON.stringify({ turn: 1, seq: 0, time: 1, kind: 'git', root: home, tree: 'tree' }) + '\n'
  await writeFile(join(dir, 'checkpoints.jsonl'), git + row(2, 2, source))
  await writeFile(join(dir, 'checkpoints-v2.jsonl'),
    row(2, 2, target) + row(3, 4, source).repeat(2) + row(3, 4, join(source, 'sub')) +
    row(4, 6, source) + row(4, 8, target) + row(5, 10, source + '-other') + 'broken\n' +
    JSON.stringify({ turn: 6, seq: 12, root: source }) + '\n')
  const view = planView(await preview(), [])
  assert.deepEqual(view.warnings, [{ code: 'checkpoints-retained', count: 3 }])
  assert.ok(!view.carries.includes('checkpoints'))
})

test('确认后新出现的检查点需要重新预览', async () => {
  const { home, source, data, preview } = await fixture()
  const plan = await preview()
  const dir = join(data, 'checkpoints/session-a')
  await mkdir(dir, { recursive: true })
  const contents = JSON.stringify({ kind: 'files', cwd: source, root: source })
  await writeFile(join(dir, 'meta.json'), contents)
  await assert.rejects(applyWorkspaceMove({ home, plan, appRunning: () => false }), { code: 'stale-plan' })
  assert.equal(await readFile(join(dir, 'meta.json'), 'utf8'), contents)
})

test('SQLite 会话存储存在时预览阻止迁移', async () => {
  const { home, preview } = await fixture()
  await mkdir(join(home, 'sessions', '.segments'), { recursive: true })
  await writeFile(join(home, 'sessions', '.segments', 'sessions.sqlite'), 'sqlite fixture')
  const plan = await preview()
  assert.deepEqual(plan.blockers.map(item => item.code), ['sqlite-unsupported'])
  assert.match(plan.blockers[0].message, /SQLite/)
})

test('目标记忆目录含其他数据时预览明确保留两处记忆目录', async () => {
  const { source, target, data, preview } = await fixture()
  const oldMemory = join(data, 'memory', memoryKey('workspace', source))
  const newMemory = join(data, 'memory', memoryKey('workspace', target))
  await Promise.all([oldMemory, newMemory].map(dir => mkdir(dir, { recursive: true })))
  await writeFile(join(oldMemory, 'MEMORY.md'), memoryHeader({ kind: 'workspace', path: source }) + 'sample')
  await writeFile(join(newMemory, 'notes.txt'), 'existing')
  assert.equal((await preview()).workbench.memory.action, 'conflict')
})

test('无关旧会话的路径上级变成文件仍可预览和并入，源工作区登记的同类会话不能跳过', async () => {
  const { home, id, old, work } = await emptyWorkspace()
  const preview = () => planWorkspaceMove({ home, workspaceId: id, targetPath: work, appRunning: () => false })
  const log = async (id, cwd, createdAt) => {
    const path = join(home, 'sessions', projectKey(cwd), id, 'session.v4.jsonl')
    const header = { type: 'session', version: 4, id, cwd, createdAt, isSeeded: false, delegationDepth: 0 }
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, JSON.stringify(header) + '\n')
    return path
  }
  await log('session-a', old, 1)
  await writeFile(join(home, 'retired'), '已改作普通文件')
  const path = await log('retired', join(home, 'retired', 'old'), 2)
  const before = await readFile(path)
  const file = join(home, 'storages/workspace.json')
  const registry = JSON.parse(await readFile(file))
  const source = registry.tables.workspaces[id]
  source.sessionIds = ['session-a', 'retired']
  await writeFile(file, JSON.stringify(registry))
  await assert.rejects(preview(), { code: 'ENOTDIR' })

  // 同一旧日志若只登记在目标组，不参与源工作区迁移，搬后核对也应保留它。
  source.sessionIds = ['session-a']
  registry.global.workspaceIds.push('dest')
  registry.tables.workspaces.dest = { ...source, title: 'new', path: work, sessionIds: ['retired'] }
  await writeFile(file, JSON.stringify(registry))
  const plan = await preview()
  assert.deepEqual(plan.sessions.map(item => item.id), ['session-a'])
  assert.deepEqual(plan.blockers, [])
  await applyWorkspaceMove({ home, plan, appRunning: () => false })
  assert.deepEqual(await readFile(path), before)
  assert.deepEqual(JSON.parse(await readFile(file)).tables.workspaces.dest.sessionIds, ['retired', 'session-a'])
})

test('无法辨认源工作区的会话头时阻止整组迁移', async () => {
  const { log, preview } = await fixture()
  await writeFile(log, '{"type":"session"')
  assert.ok((await preview()).blockers.some(item => item.code === 'log-format'))
})

test('迁移预览识别目标项目目录和工作台记录中的符号链接', async () => {
  const { home, data, target, preview } = await fixture()
  const snapshots = join(home, 'snapshots')
  await mkdir(snapshots)
  await symlink(snapshots, join(home, 'sessions', projectKey(target)), 'dir')
  await assert.rejects(preview(), { code: 'data-format' })
  await rename(join(home, 'sessions', projectKey(target)), join(home, 'saved-link'))
  await symlink(snapshots, join(data, 'checkpoints'), 'dir')
  await assert.rejects(preview(), { code: 'data-format' })
})

test('迁移预览沿用工作区信任对根目录的限制', async () => {
  const { source, data, preview } = await fixture()
  await writeFile(join(data, 'workspace-trust.json'), JSON.stringify({ version: 1, workspaces: [{ path: source }] }))
  await assert.rejects(preview(parse(process.cwd()).root), { code: 'target-trust' })
})

test('迁移预览拒绝无效的目标路径', async () => {
  const { preview } = await fixture()
  await assert.rejects(preview('relative-target'), { code: 'target-invalid' })
})

test('恢复列表只列迁移目录，忽略访达和用户写入的普通文件', async () => {
  const { home, data } = await fixture()
  const records = join(data, 'workspace-moves')
  await mkdir(records)
  await writeFile(join(records, '.DS_Store'), 'finder')
  await writeFile(join(records, 'README'), 'notes')
  assert.deepEqual(await pendingWorkspaceMoves(home), [])
})

test('直接调用撤销检查和恢复时也要提供有效的迁移号', async () => {
  const { home } = await fixture()
  for (const op of [workspaceMoveUndoCheck, recoverWorkspaceMove]) {
    await assert.rejects(op({ home, moveId: ['unfinished'], appRunning: () => false }), { code: 'bad-request' })
  }
})

test('源记忆中有未完成写入时保留原目录并提醒', async () => {
  const { source, data, preview } = await fixture()
  const dir = join(data, 'memory', memoryKey('workspace', source))
  await mkdir(join(dir, '.write-lock'), { recursive: true })
  await writeFile(join(dir, 'MEMORY.md'), memoryHeader({ kind: 'workspace', path: source }) + 'sample')
  const plan = await preview()
  assert.equal(plan.workbench.memory.action, 'unreadable')
  assert.ok(plan.warnings.some(item => item.code === 'memory-unreadable'))
})

test('用相对数据目录迁移时记录绝对位置，撤销可恢复原目录', async () => {
  const { home, target } = await fixture()
  const relativeHome = relative(process.cwd(), home)
  const plan = await planWorkspaceMove({ home: relativeHome, workspaceId: 'ws', targetPath: target, appRunning: () => false })
  const { moveId } = await applyWorkspaceMove({ home: relativeHome, plan, appRunning: () => false })
  assert.deepEqual(await workspaceMoveUndoCheck({ home, moveId }), { undoable: true })
  assert.deepEqual(await undoWorkspaceMove({ home: relativeHome, moveId, appRunning: () => false }), { status: 'undone' })
})

test('迁移记录本身只允许所有者访问，即使数据目录允许其他用户进入', { skip: process.platform === 'win32' }, async () => {
  const { home, preview } = await fixture()
  const { moveDir } = await applyWorkspaceMove({ home, plan: await preview(), appRunning: () => false })
  assert.equal((await stat(moveDir)).mode & 0o077, 0)
})

test('迁移记忆按目标头计算实际字节，超限时原文件不动', async () => {
  const { home, source, data, preview } = await fixture()
  const target = join(home, '更长的项目名称')
  const dir = join(data, 'memory', memoryKey('workspace', source))
  await mkdir(target)
  await mkdir(dir, { recursive: true })
  const header = memoryHeader({ kind: 'workspace', path: source })
  const text = header + 'x'.repeat(16383 - Buffer.byteLength(header)) + '\n'
  await writeFile(join(dir, 'MEMORY.md'), text)
  const plan = await preview(target)
  assert.ok(plan.blockers.some(item => item.code === 'memory-oversized'))
  await assert.rejects(applyWorkspaceMove({ home, plan, appRunning: () => false }), { code: 'memory-oversized' })
  assert.equal(await readFile(join(dir, 'MEMORY.md'), 'utf8'), text)
})

test('零会话且没有 sessions 目录时仍可搬迁和撤销', async () => {
  const { home, target, source, preview } = await fixture()
  const path = join(home, 'storages/workspace.json')
  const registry = JSON.parse(await readFile(path, 'utf8'))
  registry.tables.workspaces.ws.sessionIds = []
  await writeFile(path, JSON.stringify(registry))
  await rm(join(home, 'sessions'), { recursive: true })
  const plan = await preview()
  assert.deepEqual(plan.blockers, [])
  const { moveId } = await applyWorkspaceMove({ home, plan, appRunning: () => false })
  assert.equal(JSON.parse(await readFile(path, 'utf8')).tables.workspaces.ws.path, target)
  await undoWorkspaceMove({ home, moveId, appRunning: () => false })
  assert.equal(JSON.parse(await readFile(path, 'utf8')).tables.workspaces.ws.path, source)
  await assert.rejects(stat(join(home, 'sessions')), { code: 'ENOENT' })
})

test('预览通过后宿主记忆上限降低，执行前重新计算仍拦截', async () => {
  const { registerMemoryLimit } = await import('../lib/memory-store.js')
  const { home, source, data, preview } = await fixture()
  const target = join(home, 'longer-destination-for-memory')
  const dir = join(data, 'memory', memoryKey('workspace', source))
  await mkdir(target)
  await mkdir(dir, { recursive: true })
  const header = memoryHeader({ kind: 'workspace', path: source })
  const text = header + 'x'.repeat(1023 - Buffer.byteLength(header)) + '\n'
  await writeFile(join(dir, 'MEMORY.md'), text)
  const plan = await preview(target)
  assert.deepEqual(plan.blockers, [])
  const off = registerMemoryLimit({ maxBytes: 1024 })
  try {
    await assert.rejects(applyWorkspaceMove({ home, plan, appRunning: () => false }), { code: 'memory-oversized' })
    assert.equal(await readFile(join(dir, 'MEMORY.md'), 'utf8'), text)
  } finally { off() }
})

test('续写到上限后，撤销需为较长原位置的头部留出字节', async () => {
  const { home, source, data, preview } = await fixture()
  const target = join(home, 'b')
  await mkdir(target)
  const dir = join(data, 'memory', memoryKey('workspace', source))
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'MEMORY.md'), memoryHeader({ kind: 'workspace', path: source }) + 'x\n')
  const { moveId } = await applyWorkspaceMove({ home, plan: await preview(target), appRunning: () => false })
  const live = join(data, 'memory', memoryKey('workspace', target), 'MEMORY.md')
  const header = memoryHeader({ kind: 'workspace', path: target })
  const text = header + 'x'.repeat(16383 - Buffer.byteLength(header)) + '\n'
  await writeFile(live, text)
  const check = await workspaceMoveUndoCheck({ home, moveId })
  assert.equal(check.undoable, false)
  assert.equal(check.conflict.code, 'memory-oversized')
  await assert.rejects(undoWorkspaceMove({ home, moveId, appRunning: () => false }), { code: 'changed-since-move' })
  assert.equal(await readFile(live, 'utf8'), text)
  await writeFile(live, text.slice(0, -3) + '\n')
  assert.ok((await workspaceMoveUndoCheck({ home, moveId })).undoable)
})

test('目录初始化 Git 后迁移当前记忆，失去目录时不猜两份候选', async () => {
  const { execFileSync } = await import('node:child_process')
  const { source, data, preview, home } = await fixture()
  const put = async (kind, path, text) => {
    const dir = join(data, 'memory', memoryKey(kind, path))
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'MEMORY.md'), memoryHeader({ kind, path }) + text)
  }
  await put('workspace', source, 'prior to git')
  execFileSync('git', ['init', '-q', source])
  await put('git', join(source, '.git'), 'current git')
  const plan = await preview()
  assert.equal(plan.internal.memory.fromProject.kind, 'git')
  assert.ok(plan.warnings.some(w => w.code === 'memory-retained'))
  await rename(source, join(home, 'gone'))
  const missing = await preview()
  assert.equal(missing.workbench.memory.action, 'none')
  assert.ok(missing.warnings.some(w => w.code === 'memory-retained'))
})

test('路径编码同名时原址换会话头，撤销保留追加事件', async () => {
  const { home, source, log, preview } = await fixture()
  const from = join(home, 'a-b'), to = join(home, 'a', 'b')
  assert.equal(projectKey(from), projectKey(to))
  await rename(source, from)
  await mkdir(to, { recursive: true })
  await rename(dirname(dirname(log)), join(home, 'sessions', projectKey(from)))
  const path = join(home, 'sessions', projectKey(from), 'session-a', 'session.v4.jsonl')
  for (const file of [path, join(home, 'storages/workspace.json')]) {
    await writeFile(file, (await readFile(file, 'utf8')).replaceAll(source, from))
  }
  const before = await readFile(path, 'utf8')
  const plan = await preview(to)
  assert.deepEqual(plan.blockers, [])
  const { moveId } = await applyWorkspaceMove({ home, plan, appRunning: () => false })
  const after = await readFile(path, 'utf8')
  assert.equal(JSON.parse(after).cwd, to)
  const tail = JSON.stringify({ type: 'turn/end', seq: 0, time: 1, data: {} }) + '\n'
  await writeFile(path, after + tail)
  assert.ok((await workspaceMoveUndoCheck({ home, moveId })).undoable)
  await undoWorkspaceMove({ home, moveId, appRunning: () => false })
  assert.equal(await readFile(path, 'utf8'), before + tail)
})

for (const kind of ['file', 'loop', 'broken-git', 'shared']) test('无关登记项不阻断迁移预览 ' + kind, async () => {
  const { execFileSync } = await import('node:child_process')
  const { home, data, source, preview } = await fixture()
  execFileSync('git', ['init', '-q', source])
  const project = { kind: 'git', path: join(source, '.git') }
  const dir = join(data, 'memory', memoryKey(project.kind, project.path))
  await mkdir(dir, { recursive: true })
  const contents = memoryHeader(project) + 'current'
  await writeFile(join(dir, 'MEMORY.md'), contents)
  const other = join(home, 'other')
  const path = join(home, 'storages/workspace.json')
  const registry = JSON.parse(await readFile(path))
  registry.global.workspaceIds.push('other')
  registry.tables.workspaces.other = { title: 'other', path: other, sessionIds: [] }
  await writeFile(path, JSON.stringify(registry))
  assert.equal((await preview()).workbench.memory.action, 'move')
  if (kind === 'file') await writeFile(other, 'plain')
  else if (kind === 'broken-git') {
    await mkdir(other)
    await writeFile(join(other, '.git'), 'bad')
  } else await symlink(kind === 'loop' ? other : source, other, 'dir')
  const plan = await preview()
  assert.deepEqual(plan.blockers, [])
  assert.equal(plan.workbench.memory.action, kind === 'file' ? 'move' : 'none')
  assert.equal(plan.warnings.some(w => w.code === 'memory-retained'), kind !== 'file')
  assert.equal(await readFile(join(dir, 'MEMORY.md'), 'utf8'), contents)
})

for (const compression of ['none', 'zstd']) {
  test(`预览只读无关会话的头，跨多个读取块仍能识别（${compression}）`, async t => {
    const { home, source, preview } = await fixture()
    const { randomBytes } = await import('node:crypto')
    const { syncBuiltinESMExports } = await import('node:module')
    const { default: fs } = await import('node:fs/promises')
    const cwd = join(source, 'sub')
    const path = join(home, 'sessions', projectKey(cwd), 's', 'session.v4.jsonl' + (compression === 'zstd' ? '.zstd' : ''))
    await mkdir(dirname(path), { recursive: true })
    const frame = value => {
      const bytes = Buffer.from(JSON.stringify(value) + '\n')
      return compression === 'zstd' ? zstdCompressSync(bytes) : bytes
    }
    const head = frame({ type: 'session', version: 4, id: 's', cwd, createdAt: 1, agentPreset: randomBytes(16000).toString('hex') })
    const body = frame({ type: 'user/message', seq: 0, time: 2, data: { text: randomBytes(300000).toString('base64') } })
    await writeFile(path, Buffer.concat([head, body]))
    let bytes = 0
    const { open, readFile } = fs
    const whole = t.mock.method(fs, 'readFile', async (file, ...args) => {
      const content = await readFile(file, ...args)
      if (file === path) bytes += content.length
      return content
    })
    const opened = t.mock.method(fs, 'open', async (file, ...args) => {
      const handle = await open(file, ...args)
      if (file === path) {
        const read = handle.read.bind(handle)
        handle.read = async (...params) => {
          const result = await read(...params)
          bytes += result.bytesRead
          return result
        }
      }
      return handle
    })
    syncBuiltinESMExports()
    try {
      const plan = await preview()
      assert.equal(plan.warnings.find(item => item.code === 'subfolder-sessions')?.count, 1)
      assert.ok(bytes >= head.length && bytes < head.length + body.length, String(bytes))
    } finally {
      whole.mock.restore()
      opened.mock.restore()
      syncBuiltinESMExports()
    }
  })
}

test('迁移预览不扫描其他会话的对象和副本，仍提示提到旧路径的设置', async () => {
  const { source, data, preview } = await fixture()
  for (const name of ['objects', 'captures']) {
    const dir = join(data, 'checkpoints', 'other', name)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'snapshot'), Buffer.from(source))
  }
  await writeFile(join(data, 'approval-rules.json'), JSON.stringify({ projectPath: source }))
  assert.deepEqual((await preview()).workbench.untouched, [{ file: 'approval-rules.json', mentions: 1 }])
})
