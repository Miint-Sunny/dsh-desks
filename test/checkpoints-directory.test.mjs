import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { captureFile, previewFiles } from '../lib/checkpoints-files.js'
import { createCheckpointsService } from '../lib/checkpoints.js'
import { createCheckpointsStore } from '../lib/checkpoints-store.js'
import { COMMIT_IDENTITY, createLocalSubprocess, fileToolChange, runGit } from './checkpoints-spawn.mjs'
import { tempDir } from './helpers/temp-dir.mjs'

test('W-004: a directory is skipped even when the OS refuses directory open', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'dwb-directory-'))
  const directory = join(root, 'entry')
  await fs.mkdir(directory)
  const originalOpen = fs.open
  t.mock.method(fs, 'open', async (path, ...args) => {
    if (path === directory) throw Object.assign(new Error('directory open refused'), { code: 'EISDIR' })
    return originalOpen(path, ...args)
  })
  syncBuiltinESMExports()
  t.after(async () => { t.mock.restoreAll(); syncBuiltinESMExports(); await fs.rm(root, { recursive: true, force: true }) })
  assert.equal(await captureFile(directory, join(root, 'copies'), 1024), undefined)
  assert.deepEqual(await previewFiles(root, join(root, 'copies'), new Map([['entry', { kind: 'absent' }]]), 1024), [])
})

// 同名文件在两个目录里有不同的内容。会话头一直留在原目录，只有宿主的目录投影会变化。
async function directoryScene(t, git = false) {
  const base = await fs.realpath(await tempDir('dwb-cwd-'))
  const a = join(base, 'src'), b = join(base, 'branch')
  await fs.mkdir(a)
  const put = (dir, text, path = 'note') => fs.writeFile(join(dir, path), text)
  const read = (dir, path = 'note') => fs.readFile(join(dir, path), 'utf8')
  await put(a, 'a0')
  if (git) {
    for (const args of [['init'], ['add', 'note'], [...COMMIT_IDENTITY, 'commit', '-m', '初始文件'], ['worktree', 'add', '-b', 'topic', b]]) {
      const result = await runGit(a, args)
      assert.equal(result.exitCode, 0, result.stderr)
    }
  } else await fs.mkdir(b)
  await put(b, 'b0')
  const dataRoot = join(base, 'checkpoints')
  const store = createCheckpointsStore(dataRoot)
  const events = []
  const session = { id: 's', header: { cwd: a }, get seq() { return events.length }, eventAt: i => events[i] }
  const agent = { session }
  const host = { cwd: a, agent }
  const subprocess = createLocalSubprocess()
  const make = () => {
    const service = createCheckpointsService({
      subprocess, fs: { processPath: target => target.path }, dataRoot,
      agents: { get: () => host.agent },
      workingDirectory: { get: () => host.cwd, host: () => host.remote, ensure: (...args) => host.ensure?.(...args) },
    })
    t.after(() => service.dispose())
    return service
  }
  const service = make()
  const emit = (type, data) => {
    const event = { type, data, seq: events.length }
    events.push(event)
    service.onSessionEvent(session, event)
  }
  const change = cwd => { host.cwd = cwd; emit('workspace-root/change', { cwd }) }
  const tool = async () => {
    const exec = { agent }
    await service.onPreExecute(exec, () => 'ok')
    return exec
  }
  const start = (turn = 1) => { emit('turn/start', { turn }); return tool() }
  const edit = async (dir, text, path = 'note') => {
    await fileToolChange(service, await tool(), join(dir, path), text)
  }
  const end = (turn = 1) => emit('turn/end', { turn })
  return { a, b, put, read, store, service, make, change, start, end, edit, host, events, subprocess }
}

test('官方工作树首轮恢复和重启撤销只改工作树，换回原仓库时两边都不写', async t => {
  const { a, b, put, read, store, service, make, change, start, end } = await directoryScene(t, true)
  change(b)
  await start()
  await put(a, 'a1')
  await put(b, 'b1')
  end()
  const preview = await (await service.preview('s', 1)).json()
  assert.equal(preview.root, b)
  assert.equal((await store.readEntries('s'))[0].cwd, b)
  change(a)
  for (const response of [await service.preview('s', 1), await service.restore('s', 1, preview.version)]) {
    assert.equal(response.status, 409)
    assert.equal((await response.json()).cwd, b)
  }
  assert.equal(await store.readRestore('s'), undefined)
  assert.equal(await read(a), 'a1')
  assert.equal(await read(b), 'b1')
  change(b)
  const restored = await (await service.restore('s', 1, preview.version)).json()
  assert.equal(restored.restored, 1)
  assert.equal(await read(a), 'a1')
  assert.equal(await read(b), 'b0')
  assert.equal((await store.readRestore('s')).cwd, b)
  const restarted = make()
  change(a)
  assert.equal((await restarted.undo('s', restored.undoId)).status, 409)
  assert.equal(await read(b), 'b0')
  change(b)
  assert.equal((await restarted.undo('s', restored.undoId)).status, 200)
  assert.equal(await read(b), 'b1')
  assert.equal(await read(a), 'a1')
})

for (const git of [true, false]) {
  test(`同轮来回切换按目录恢复首次改动前的内容，不能借用另一处的预览（${git ? 'Git' : '文件'}）`, async t => {
    const { a, b, read, change, start, end, edit, service } = await directoryScene(t, git)
    await start()
    await edit(a, 'a1')
    change(b)
    await edit(b, 'b1')
    change(a)
    await edit(a, 'a2')
    end()
    const first = await (await service.preview('s', 1)).json()
    change(b)
    assert.equal((await service.restore('s', 1, first.version)).status, 409)
    assert.equal(await read(a), 'a2')
    assert.equal(await read(b), 'b1')
    const second = await (await service.preview('s', 1)).json()
    assert.equal(second.root, b)
    assert.equal((await service.restore('s', 1, second.version)).status, 200)
    assert.equal(await read(a), 'a2')
    assert.equal(await read(b), 'b0')
    change(a)
    assert.equal((await service.restore('s', 1, first.version)).status, 200)
    assert.equal(await read(a), 'a0')
    assert.equal(await read(b), 'b0')
  })
}

test('文件增量只追溯同目录，切换后再开始一轮也不串路径', async t => {
  const { a, b, read, change, start, end, edit, service } = await directoryScene(t)
  await start()
  await edit(a, 'a1')
  end()
  change(b)
  await start(2)
  await edit(b, 'b1')
  await edit(b, 'extra', 'other')
  end(2)
  change(a)
  assert.equal((await service.restore('s', 1)).status, 200)
  assert.equal(await read(a), 'a0')
  assert.equal(await read(b), 'b1')
  assert.equal(await read(b, 'other'), 'extra')
  change(b)
  assert.equal((await service.restore('s', 2)).status, 200)
  assert.equal(await read(b), 'b0')
  await assert.rejects(read(b, 'other'), { code: 'ENOENT' })
  assert.equal(await read(a), 'a0')
})

for (const visit of [false, true]) {
  test('按实际工作目录判断中间一轮是否缺失（' + (visit ? '切回时未能保存' : '整轮在其他目录') + '）', async t => {
    const { a, b, read, change, start, end, edit, service, store } = await directoryScene(t)
    await start()
    await edit(a, 'first', 'added')
    end()
    change(b)
    await start(2)
    await edit(b, 'b1')
    if (visit) {
      const append = fs.appendFile
      const hook = t.mock.method(fs, 'appendFile', (path, line, ...args) => {
        if (JSON.parse(line).cwd === a) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
        return append(path, line, ...args)
      })
      syncBuiltinESMExports()
      try { change(a); await edit(a, 'a1') }
      finally { hook.mock.restore(); syncBuiltinESMExports() }
    }
    end(2)
    change(a)
    await start(3)
    await edit(a, 'a2')
    end(3)
    const p = await (await service.preview('s', 1)).json()
    assert.deepEqual((await store.readEntries('s')).map(item => item.cwd), [a, b, a])
    const result = await (await service.restore('s', 1, p.version, p.cwd, p.manifest)).json()
    assert.deepEqual(result.skipped, visit ? [{ path: 'note', reason: 'missing-turn' }] : [])
    assert.equal(await read(a), visit ? 'a2' : 'a0')
    assert.equal(await read(b), 'b1')
    await assert.rejects(read(a, 'added'), { code: 'ENOENT' })
  })
}

for (const where of ['父目录', '子目录', '同名前缀的相邻目录']) {
  test('恢复文件副本时核对中间一轮的目录范围（' + where + '）', async t => {
    const { a, put, read, change, start, end, edit, service } = await directoryScene(t)
    const child = join(a, 'child')
    await fs.mkdir(child)
    await put(child, 'A')
    const first = where === '父目录' ? child : a
    const middle = where === '父目录' ? a : where === '子目录' ? child : a + '-other'
    const overlaps = middle === a || middle === child
    if (!overlaps) await fs.mkdir(middle)
    change(first)
    await start()
    await edit(first, 'first', 'added')
    end()
    change(middle)
    await start(2)
    await edit(overlaps ? child : middle, 'B')
    end(2)
    change(first)
    await start(3)
    await edit(child, 'C')
    end(3)

    const p = await (await service.preview('s', 1)).json()
    const issues = overlaps ? [{ path: first === a ? 'child/note' : 'note', reason: 'missing-turn' }] : []
    assert.deepEqual(p.files.filter(row => row.action === 'skip').map(({ path, reason }) => ({ path, reason })), issues)
    const result = await (await service.restore('s', 1, p.version, p.cwd, p.manifest)).json()
    assert.deepEqual(result.skipped, issues)
    assert.equal(await read(child), overlaps ? 'C' : 'A')
    await assert.rejects(read(first, 'added'), { code: 'ENOENT' })
    assert.equal((await service.undo('s', result.undoId)).status, 200)
    assert.equal(await read(child), 'C')
    assert.equal(await read(first, 'added'), 'first')
  })
}

test('目录移走、被同名目录或符号链接替换后拒绝恢复和撤销，不重建目录', async t => {
  const { a, b, read, put, start, end, edit, service } = await directoryScene(t)
  await start()
  await edit(a, 'a1')
  end()
  const result = await (await service.restore('s', 1)).json()
  await fs.rename(a, a + '-old')
  for (const replace of [async () => {}, async () => fs.symlink(b, a, 'dir'), async () => {
    await fs.rename(a, a + '-link')
    await fs.mkdir(a)
    await put(a, 'a0')
  }]) {
    await replace()
    for (const response of [await service.preview('s', 1), await service.restore('s', 1), await service.undo('s', result.undoId)]) {
      assert.equal(response.status, 409)
      assert.equal((await response.json()).cwd, a)
    }
    assert.equal(await read(b), 'b0')
  }
  assert.equal(await read(a), 'a0')
})

test('同一 Git 仓库下换子目录也要拒绝，拿不到本地目录不能退回会话头', async t => {
  const { a, put, read, start, end, service, host, store } = await directoryScene(t, true)
  const sub = join(a, 'sub')
  await fs.mkdir(sub)
  await start()
  end()
  await put(a, 'a1')
  for (const cwd of [sub, undefined, 'relative']) {
    host.cwd = cwd
    assert.equal((await service.restore('s', 1)).status, 409)
    assert.equal(await read(a), 'a1')
  }
  await start(2)
  end(2)
  host.cwd = a
  host.remote = { id: 'remote', cwd: a }
  await start(3)
  end(3)
  assert.equal((await service.restore('s', 1)).status, 409)
  assert.deepEqual((await store.readEntries('s')).map(item => item.turn), [1])
  host.remote = undefined
  host.agent = undefined
  assert.equal((await service.restore('s', 1)).status, 409)
  assert.equal(await read(a), 'a1')
})

test('旧快照和旧撤销点须有完整的会话事件佐证，切回原目录不能证明当时就在原目录', async t => {
  const { a, b, read, start, end, edit, store, service, events } = await directoryScene(t)
  await start()
  await edit(a, 'a1')
  end()
  const path = join(store.sessionDir('s'), 'checkpoints.jsonl')
  const [entry] = await store.readEntries('s')
  const legacy = { turn: entry.turn, seq: entry.seq, time: entry.time, kind: entry.kind, root: entry.root, captures: entry.captures }
  await useLegacyEntry(store, legacy)
  const last = events.pop()
  assert.equal((await service.restore('s', 1)).status, 409)
  assert.equal(await read(a), 'a1')
  events.push(last)
  const before = await captureFile(join(a, 'note'), store.capturesDir('s'), 1024)
  const restored = await (await service.restore('s', 1)).json()
  assert.equal(await read(a), 'a0')
  assert.deepEqual(JSON.parse(await fs.readFile(path, 'utf8')), legacy)
  const dir = store.sessionDir('s')
  if ((await fs.readdir(dir)).includes('restore-v2.jsonl')) await fs.rename(join(dir, 'restore-v2.jsonl'), join(dir, 'saved-undo'))
  await fs.writeFile(join(dir, 'restore.json'), JSON.stringify({
    time: Date.now(), turn: 1, root: a, kind: 'files', undoId: restored.undoId,
    captures: { note: before }, afterCaptures: entry.captures,
  }))
  events.unshift({ type: 'workspace-root/change', data: { cwd: b } })
  events.push({ type: 'workspace-root/change', data: { cwd: a } })
  events.forEach((e, i) => { e.seq = i })
  await fs.writeFile(path, JSON.stringify({ ...legacy, seq: 1 }) + '\n')
  assert.equal((await service.undo('s', restored.undoId)).status, 409)
  assert.equal((await service.restore('s', 1)).status, 409)
  assert.equal(await read(a), 'a0')
})

test('Git 恢复排队和计算计划期间切换目录时不写回，也不覆盖撤销点', async t => {
  const { a, b, read, put, host, start, end, service, subprocess, store } = await directoryScene(t, true)
  await start()
  await put(a, 'a1')
  end()
  const spawn = subprocess.spawn
  subprocess.spawn = spec => {
    if (spec.argv.includes('write-tree')) host.cwd = b
    return spawn(spec)
  }
  assert.equal((await service.restore('s', 1)).status, 409)
  assert.equal(await read(a), 'a1')
  assert.equal(await store.readRestore('s'), undefined)
})

test('写好备份后到 Git 真正写文件前切目录，保留原撤销点，撤销也要复核目录', async t => {
  const { a, b, read, put, host, start, end, service, store } = await directoryScene(t, true)
  await start()
  await put(a, 'a1')
  end()
  await start(2)
  end(2)
  const first = await (await service.restore('s', 1)).json()
  assert.equal(await read(a), 'a0')
  const write = fs.writeFile
  t.mock.method(fs, 'writeFile', async (path, ...args) => {
    await write(path, ...args)
    if (typeof path === 'string' && path.startsWith(join(a, '.dwb-restore-'))) host.cwd = b
  })
  syncBuiltinESMExports()
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  for (const run of [() => service.restore('s', 2), () => service.undo('s', first.undoId)]) {
    host.cwd = a
    const response = await run()
    assert.equal(host.cwd, b)
    assert.equal(response.status, 409)
    assert.equal(await read(a), 'a0')
    assert.equal((await store.readRestore('s')).undoId, first.undoId)
  }
})

test('同轮切换到嵌套工作目录后，旧工具迟到的文件意图不能让上层目录认领新目录的文件', async t => {
  const { a, put, read, start, end, change, service } = await directoryScene(t)
  const child = join(a, 'nested')
  await fs.mkdir(child)
  await put(child, 'original')
  const exec = await start()
  change(child)
  await fileToolChange(service, exec, join(child, 'note'), 'edited')
  end()
  change(a)
  assert.equal((await service.restore('s', 1)).status, 200)
  assert.equal(await read(child), 'edited')
})

test('目录切换与恢复互斥，Git 写入期间的切换等恢复完成才生效', async t => {
  const { a, b, read, put, host, start, end, service } = await directoryScene(t, true)
  await start()
  end()
  await put(a, 'changed')
  const move = next => service.onDirectoryAccess({ agent: host.agent, path: b }, next)
  let switched
  const rename = fs.rename
  t.mock.method(fs, 'rename', async (from, to) => {
    if (to === join(a, 'note')) {
      switched = move(async () => {
        host.cwd = b
        return read(a)
      })
    }
    return rename(from, to)
  })
  syncBuiltinESMExports()
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  assert.equal((await service.restore('s', 1)).status, 200)
  assert.equal(await switched, 'a0')
  assert.equal(host.cwd, b)
  host.cwd = a
  await move(async () => {
    const response = await service.undo('s')
    assert.equal(response.status, 409)
    assert.equal(await read(a), 'a0')
  })
})

// 先发布真实备份，在下一项工作区操作前切换目录或移走仓库。旧版与新版的发布文件名不同。
function afterBackup(t, store, action) {
  const destinations = ['restore.json', 'restore-v2.jsonl'].map(name => join(store.sessionDir('s'), name))
  const rename = fs.rename
  let triggered = false
  t.mock.method(fs, 'rename', async (from, to) => {
    await rename(from, to)
    if (!triggered && destinations.includes(to)) {
      triggered = true
      await action()
    }
  })
  syncBuiltinESMExports()
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  return () => assert.ok(triggered, '应在恢复前备份落盘后触发目录变化')
}

async function cloneOverOriginal(root) {
  await fs.rename(root, root + '-moved')
  const cloned = await runGit(join(root, '..'), ['-c', 'protocol.file.allow=always', 'clone', '--no-hardlinks', root + '-moved', root])
  assert.equal(cloned.exitCode, 0, cloned.stderr)
}

const confirm = (service, preview, turn = 1) => service.restore('s', turn, preview.version, preview.cwd, preview.manifest)

for (const late of [false, true]) {
  test(`保留会话子目录，在${late ? '备份后' : '预览前'}替换外层 Git 仓库不能写入新仓库`, async t => {
    const { a, service, put, read, change, start, end, store } = await directoryScene(t, true)
    const sub = join(a, 'source')
    await fs.mkdir(sub)
    change(sub)
    await put(a, '父仓库的旧改动')
    await start()
    end()
    await put(a, '父仓库的新编辑')
    const replace = async () => {
      await cloneOverOriginal(a)
      await fs.rename(join(a + '-moved', 'source'), sub)
      await put(a, '替换后仓库的编辑')
      await put(a, '替换后仓库独有的文件', 'draft')
    }
    if (!late) await replace()
    const preview = await (await service.preview('s', 1)).json()
    const check = late && afterBackup(t, store, replace)
    const result = await confirm(service, preview)
    if (late) check()
    else assert.equal(preview.ok, false)
    assert.equal(await read(a), '替换后仓库的编辑')
    assert.equal(await read(a, 'draft'), '替换后仓库独有的文件')
    assert.equal(await read(a + '-moved'), '父仓库的新编辑')
    assert.equal(result.ok, false)
    assert.equal((await service.list('s').then(r => r.json())).undo, null)
  })
}

async function useLegacyEntry(store, entry) {
  const dir = store.sessionDir('s')
  const names = await fs.readdir(dir)
  if (names.includes('checkpoints-v2.jsonl')) await fs.rename(join(dir, 'checkpoints-v2.jsonl'), join(dir, 'saved'))
  if (names.includes('meta-v2.json')) await fs.rename(join(dir, 'meta-v2.json'), join(dir, 'meta.json'))
  await fs.writeFile(join(dir, 'checkpoints.jsonl'), JSON.stringify(entry) + '\n')
}

for (const legacy of [true, false]) {
  test(`${legacy ? '历史完整的旧快照' : '缺失目录身份的新版快照'}不能写入同名新仓库`, async t => {
    const { a, store, make, put, read, start, end } = await directoryScene(t, true)
    await put(a, '原仓库未提交')
    await start()
    end()
    const [entry] = await store.readEntries('s')
    if (legacy) {
      const { turn, seq, time, kind, root, tree } = entry
      await useLegacyEntry(store, { turn, seq, time, kind, root, tree })
    } else {
      const dir = store.sessionDir('s')
      const file = join(dir, (await fs.readdir(dir)).includes('checkpoints-v2.jsonl') ? 'checkpoints-v2.jsonl' : 'checkpoints.jsonl')
      const row = JSON.parse(await fs.readFile(file, 'utf8'))
      assert.ok(row.directoryId)
      delete row.directoryId
      await fs.writeFile(file, JSON.stringify(row) + '\n')
    }
    // 旧格式以毫秒记时，确保新仓库的出生时间严格晚于记录。
    await new Promise(resolve => setTimeout(resolve, 10))
    await cloneOverOriginal(a)
    await put(a, '新仓库的编辑')
    await put(a, '新建的草稿', 'draft')
    const service = make()
    const preview = await (await service.preview('s', 1)).json()
    const result = await confirm(service, preview)
    assert.equal(await read(a), '新仓库的编辑')
    assert.equal(await read(a, 'draft'), '新建的草稿')
    assert.equal(preview.ok, false)
    assert.equal(result.ok, false)
  })
}

test('起轮事件同步返回后链接改向，不得给新目标补记旧轮快照', async t => {
  const { a, b, put, read, change, start, end, service, store } = await directoryScene(t, true)
  const { renameSync, symlinkSync } = await import('node:fs')
  const alias = a + '-alias'
  symlinkSync(a, alias, 'dir')
  change(alias)
  const pending = start()
  renameSync(alias, alias + '-old')
  symlinkSync(b, alias, 'dir')
  await pending
  end()
  await put(b, '新目标编辑')
  const preview = await (await service.preview('s', 1)).json()
  await confirm(service, preview)
  assert.equal(await read(b), '新目标编辑')
  assert.equal(await read(a), 'a0')
  assert.ok((await store.readEntries('s')).every(item => item.cwd !== b))
})

for (const git of [false, true]) {
  test(`备份刚发布便切走，${git ? '仅删除的 Git 计划' : '文件覆盖计划'}不得动文件或丢掉原撤销点`, async t => {
    const { a, b, service, put, read, start, edit, change, end, store } = await directoryScene(t, git)
    await start()
    if (git) await put(a, '私人文件', 'only')
    else await edit(a, '未保存编辑')
    end()
    await start(2)
    await edit(a, '第二轮编辑')
    end(2)
    const first = await (await service.restore('s', 2)).json()
    assert.ok(first.undoId)
    const preview = await (await service.preview('s', 1)).json()
    assert.deepEqual(preview.files.map(item => item.action), [git ? 'delete' : 'restore'])
    const check = afterBackup(t, store, () => change(b))
    const result = await confirm(service, preview)
    check()
    assert.equal(await read(a), git ? 'a0' : '未保存编辑')
    if (git) await fs.access(join(a, 'only'))
    assert.equal(await read(b), 'b0')
    assert.equal(result.status, 409)
    assert.equal((await store.readRestore('s')).undoId, first.undoId)
    change(a)
    assert.equal((await service.undo('s', first.undoId)).status, 200)
    assert.equal(await read(a), '第二轮编辑')
  })
}

for (const files of [false, true]) {
  test(`同轮两处的${files ? '文件增量' : 'Git 快照'}和撤销点都不落入旧版读取的文件`, async t => {
    const { a, b, store, put, read, change, start, edit, end, service } = await directoryScene(t, true)
    if (files) for (const dir of [a, b]) await put(dir, '*.test filter=fixture\n', '.gitattributes')
    await put(a, 'A 原文', 'left')
    await put(b, 'B 自己的内容', 'left')
    await put(b, 'B 原文', 'right')
    await start()
    await edit(a, 'A 后续编辑', 'left')
    change(b)
    await edit(b, 'B 后续编辑', 'right')
    end()
    assert.deepEqual((await store.readEntries('s')).map(e => e.kind), Array(2).fill(files ? 'files' : 'git'))
    const preview = await (await service.preview('s', 1)).json()
    const result = await (await confirm(service, preview)).json()
    assert.ok(result.undoId)
    assert.equal(await read(b, 'left'), 'B 自己的内容')
    assert.equal(await read(b, 'right'), 'B 原文')
    assert.equal(await read(a, 'left'), 'A 后续编辑')
    for (const name of ['checkpoints.jsonl', 'restore.json']) {
      await assert.rejects(fs.access(join(store.sessionDir('s'), name)), { code: 'ENOENT' })
    }
  })
}

for (const git of [false, true]) {
  test(`工作目录消失后，自动切回原项目的首次写入也能恢复（${git ? 'Git' : '文件'}）`, async t => {
    const { a, b, host, change, start, edit, end, service } = await directoryScene(t, git)
    change(b)
    await start()
    await fs.rename(b, b + '-gone')
    const exec = { agent: host.agent, signal: new AbortController().signal }
    const calls = []
    host.ensure = async (agent, signal) => {
      calls.push({ agent, signal })
      return service.onDirectoryAccess({ agent }, async () => {
        change(a)
        return a
      })
    }
    const released = await service.onPreExecute(exec, () => host.cwd)
    // 文件工具自己也会检查目录。在这里才切回时，第一笔写入已经等不到新目录的检查点。
    if (host.cwd === b) await host.ensure(exec.agent, exec.signal)
    await fileToolChange(service, exec, join(host.cwd, 'first'), '1')
    await edit(a, '2', 'second')
    end()
    const preview = await (await service.preview('s', 1)).json()
    assert.deepEqual(preview.files.map(file => file.path).sort(), ['first', 'second'])
    assert.equal(released, a)
    assert.deepEqual(calls, [exec])
    assert.equal((await (await service.restore('s', 1, preview.version, preview.cwd, preview.manifest)).json()).restored, 2)
    for (const path of ['first', 'second']) await assert.rejects(fs.stat(join(a, path)), { code: 'ENOENT' })
  })
}

test('工作目录被文件替换时只为本地工具尝试切回，失败仍把执行交给工具', async t => {
  const { b, host, change, start, service } = await directoryScene(t)
  let attempts = 0
  host.ensure = async () => { attempts++; throw new Error('original unavailable') }
  change(b)
  await start()
  assert.equal(attempts, 0)
  await fs.rename(b, b + '-gone')
  await fs.writeFile(b, 'file')
  const exec = { agent: host.agent }
  const next = () => 'released'
  host.remote = { id: 'remote' }
  assert.equal(await service.onPreExecute(exec, next), 'released')
  host.remote = undefined
  assert.equal(await service.onPreExecute({ ...exec, host: { id: 'remote' } }, next), 'released')
  assert.equal(attempts, 0)
  assert.equal(await service.onPreExecute(exec, next), 'released')
  assert.equal(attempts, 1)
  assert.equal(host.cwd, b)
})
