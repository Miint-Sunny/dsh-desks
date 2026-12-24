/** 在真实读写边界插入并发编辑、目录切换和写盘失败，重开服务核对可撤销的范围。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { createCheckpointsService } from '../lib/checkpoints.js'
import { createCheckpointsStore } from '../lib/checkpoints-store.js'
import { COMMIT_IDENTITY, createLocalSubprocess, fileToolChange, runGit } from './checkpoints-spawn.mjs'
import { tempDir } from './helpers/temp-dir.mjs'

async function scene(t, git = true) {
  const base = await fs.realpath(await tempDir('dwb-publish-'))
  const root = join(base, 'repo'), away = join(base, 'other'), dataRoot = join(base, 'checkpoints')
  const file = p => join(root, p)
  const put = (p, v) => fs.writeFile(file(p), v)
  const get = p => fs.readFile(file(p), 'utf8')
  const command = async (...args) => {
    const result = await runGit(root, args)
    assert.equal(result.exitCode, 0, result.stderr)
    return result.stdout
  }
  await fs.mkdir(root)
  await fs.mkdir(away)
  if (git) await command('init')
  const agents = new Map(), subprocess = createLocalSubprocess()
  const store = createCheckpointsStore(dataRoot)
  const make = () => {
    const service = createCheckpointsService({
      agents, dataRoot, subprocess, fs: { processPath: t => t.path },
      workingDirectory: { get: s => s.cwd },
    })
    t.after(() => service.dispose())
    return service
  }
  const service = make()
  const attach = (id, cwd = root, parentSession) => {
    const events = []
    const session = { id, header: { cwd, parentSession }, cwd, get seq() { return events.length }, eventAt: i => events[i] }
    const agent = { session }
    agents.set(id, agent)
    const emit = (type, data) => {
      const event = { type, data, seq: events.length }
      events.push(event)
      service.onSessionEvent(session, event)
    }
    const change = path => { session.cwd = path; emit('workspace-root/change', { cwd: path }) }
    const start = async (turn = 1) => {
      emit('turn/start', { turn })
      const actor = { agent }
      await service.onPreExecute(actor, () => true)
      return actor
    }
    const edit = async (actor, name, value) => {
      await fileToolChange(service, actor, file(name), value)
    }
    const end = (turn = 1) => emit('turn/end', { turn })
    const preview = async (turn = 1) => (await service.preview(id, turn)).json()
    const restore = (p, turn = 1) => service.restore(id, turn, p.version, p.cwd, p.manifest)
    const undo = (api = service) => api.undo(id)
    const point = () => store.readRestore(id)
    return { change, agent, start, edit, end, preview, restore, undo, point }
  }
  return { base, root, away, put, get, file, command, store, make, subprocess, service, attach, a: attach('A') }
}

async function intercept(method, after, run) {
  const original = fs[method]
  fs[method] = async (...args) => {
    const answer = await original(...args)
    await after(...args)
    return answer
  }
  syncBuiltinESMExports()
  try { return await run() } finally { fs[method] = original; syncBuiltinESMExports() }
}

const atBackup = (action, run) => {
  let hit = false
  return intercept('rename', async (_, dest) => {
    if (!hit && /[/\\]A[/\\]restore(?:-v2)?\.jsonl?$/.test(dest)) {
      hit = true
      await action()
    }
  }, run).then(result => { assert.ok(hit, '应先发布备份'); return result })
}

async function afterPublish(s, name, action, run) {
  let hit = false
  const once = async () => {
    if (!hit) { hit = true; await action() }
  }
  const onFile = (_, dest) => dest === s.file(name) && once()
  const spawn = s.subprocess.spawn
  // 上一版本在 Git 子进程完成时发布，新版本在文件改名时发布。
  s.subprocess.spawn = spec => {
    const child = spawn(spec)
    if (spec.argv.includes('checkout-index')) child.done = child.done.then(async r => { await once(); return r })
    return child
  }
  try {
    const result = await intercept('link', onFile, () => intercept('rename', onFile, run))
    assert.ok(hit, '应已写入 ' + name)
    return result
  } finally { s.subprocess.spawn = spawn }
}

for (const mode of ['fork', 'other', 'nonGitConcurrent']) {
  test('同一恢复范围拒绝并发写入 ' + mode, async t => {
    const s = await scene(t, mode !== 'nonGitConcurrent')
    const { a, put, get, file } = s
    await fs.mkdir(file('child'))
    const b = s.attach('B', mode === 'other' ? file('child') : s.root, mode === 'fork' ? 'A' : undefined)
    await put('note', 'first')
    await a.edit(await a.start(), 'note', 'second')
    a.end()
    await b.edit(await b.start(), 'note', 'shared')
    b.end()
    const pa = await a.preview(), pb = await b.preview()
    let other
    const one = await atBackup(async () => { other = await b.restore(pb) }, () => a.restore(pa))
    assert.equal(other.status, 409)
    assert.equal((await other.json()).reason, 'busy')
    assert.equal(one.status, 200)
    assert.equal(await get('note'), 'first')
    assert.equal((await a.undo()).status, 200)
    assert.equal(await get('note'), 'shared')
  })
}

test('writer 备份后其他会话刚写的内容保持不动，其他项仍可恢复与撤销', async t => {
  const { a, attach, put, get } = await scene(t)
  await put('note', 'first')
  await put('other', 'old')
  await a.start()
  a.end()
  await put('note', 'shared')
  await put('other', 'new')
  const plan = await a.preview()
  const writer = attach('writer')
  const r = await atBackup(async () => {
    await writer.edit(await writer.start(), 'note', 'second session')
    writer.end()
  }, () => a.restore(plan))
  assert.equal(await get('note'), 'second session')
  assert.equal(await get('other'), 'old')
  assert.ok((await r.json()).skipped.some(x => x.path === 'note' && x.reason === 'changed-since-preview'))
  assert.equal((await a.undo()).status, 200)
  assert.equal(await get('note'), 'second session')
  assert.equal(await get('other'), 'new')
})

test('cooperative 正常的宿主切换等写回完成', async t => {
  const { a, get, put, service, away } = await scene(t)
  await put('note', 'first')
  await a.start()
  a.end()
  await put('note', 'second')
  let moving
  const p = await a.preview()
  const r = await atBackup(async () => {
    moving = service.onDirectoryAccess({ agent: a.agent, path: away }, () => { a.change(away); return get('note') })
  }, () => a.restore(p))
  assert.equal(r.status, 200)
  assert.equal(await moving, 'first')
  assert.equal((await a.undo()).status, 409)
})

test('afterSnapshot 写回完成时发生的计划外编辑和新增一律不撤销', async t => {
  const s = await scene(t)
  const { a, put, get } = s
  await put('note', 'original')
  await put('independent', 'previous')
  await a.start()
  a.end()
  await put('note', 'pending')
  const p = await a.preview()
  const r = await afterPublish(s, 'note', async () => {
    await put('independent', 'hand edit')
    await put('unrelated', 'new')
  }, () => a.restore(p))
  assert.equal(r.status, 200)
  assert.equal((await a.undo()).status, 200)
  assert.equal(await get('independent'), 'hand edit')
  assert.equal(await get('unrelated'), 'new')
  assert.equal(await get('note'), 'pending')
})

for (const scenario of ['retryDifferent', 'double', 'manual']) {
  test('重启后按路径继续撤销连续中断 ' + scenario, async t => {
    const s = await scene(t, false)
    const { a, root, away, get, put, make } = s
    const names = ['a', 'b', 'c']
    for (const name of names) await put(name, name + '0')
    const actor = await a.start()
    for (const name of names) await a.edit(actor, name, name + '1')
    a.end()
    const stop = async (name, run) => {
      const result = await afterPublish(s, name, () => a.change(away), run)
      assert.equal(result.status, 500)
      a.change(root)
    }
    const restore = async () => a.restore(await a.preview())
    if (scenario === 'double') {
      await stop('b', restore)
      await stop('a', () => a.undo())
    } else {
      await stop('a', restore)
      await stop('b', restore)
      if (scenario === 'manual') assert.equal((await restore()).status, 200)
    }
    await s.service.dispose()
    const restarted = make()
    assert.equal((await a.undo(restarted)).status, 200)
    assert.deepEqual(await Promise.all(names.map(get)), ['a1', 'b1', 'c1'])
  })
}

test('newIndex 暂存区假定未变时，以磁盘内容生成预览与备份，不改用户索引', async t => {
  const { a, command, put, get, file } = await scene(t)
  await put('note', 'base')
  await command('add', 'note')
  await command(...COMMIT_IDENTITY, 'commit', '-m', '初始')
  await put('note', 'checkpoint')
  await a.start()
  a.end()
  await command('update-index', '--assume-unchanged', 'note')
  await put('note', 'disk only')
  const index = await fs.readFile(file('.git/index'))
  const p = await a.preview()
  assert.equal((await a.restore(p)).status, 200)
  assert.equal(await get('note'), 'checkpoint')
  assert.equal((await a.undo()).status, 200)
  assert.equal(await get('note'), 'disk only')
  assert.deepEqual(await fs.readFile(file('.git/index')), index)
})

for (const git of [false, true]) {
  test('清单覆盖显示截断后的文件，变动项逐项跳过，无关新项不碰 ' + git, async t => {
    const { a, get, put, file } = await scene(t, git)
    const actor = await a.start()
    for (let i = 0; i < 51; i++) await a.edit(actor, 'note' + i, 'edit')
    a.end()
    const p = await a.preview()
    assert.equal(p.manifest?.length, 51)
    const tampered = structuredClone(p)
    tampered.manifest.pop()
    assert.equal((await a.restore(tampered)).status, 409)
    await put('note50', 'newer')
    await put('independent', 'other')
    await fs.chmod(file('note0'), 0o755)
    const answer = await (await a.restore(p)).json()
    assert.equal(answer.restored, 49)
    assert.equal(await get('note50'), 'newer')
    assert.equal(await get('note0'), 'edit')
    assert.equal(await get('independent'), 'other')
    assert.equal((await a.undo()).status, 200)
    assert.equal(await get('note49'), 'edit')
  })
  test('撤销只撤当前仍等于写后状态的文件，保留手改的正文和执行位 ' + git, async t => {
    const { a, get, put, file } = await scene(t, git)
    const names = ['a','b','c']
    for (const n of names) await put(n, 'start')
    const exec = await a.start()
    for (const n of names) await a.edit(exec, n, 'version')
    a.end()
    await a.restore(await a.preview())
    await put('a', 'user')
    await fs.chmod(file('b'), 0o755)
    const result = await (await a.undo()).json()
    assert.equal(result.restored, 1)
    assert.equal(result.skipped.length, 2)
    assert.equal(await get('a'), 'user')
    assert.equal((await fs.stat(file('b'))).mode & 0o111, 0o111)
    assert.equal(await get('c'), 'version')
  })
}

test('稀疏检出和手动跳过路径不参与写回，不改真实索引', async t => {
  const { a, get, put, command, file } = await scene(t)
  await fs.mkdir(file('hidden'))
  await fs.mkdir(file('visible'))
  for (const p of ['hidden/x','visible/x','visible/y']) await put(p, 'initial')
  await command('add', '-A')
  await command(...COMMIT_IDENTITY, 'commit', '-m', '初始')
  for (const p of ['hidden/x','visible/x','visible/y']) await put(p, 'target')
  await a.start()
  a.end()
  for (const p of ['hidden/x','visible/x','visible/y']) await put(p, 'initial')
  // 写回原内容后先刷新索引里的文件时间：跨过整秒时 Git 会把它当成有改动，稀疏检出就不收起这个文件。
  await command('update-index', '--refresh')
  await command('sparse-checkout', 'set', '--cone', 'visible')
  assert.match(await command('ls-files','-v'), /^S hidden\/x$/m)
  await assert.rejects(get('hidden/x'), { code: 'ENOENT' })
  const index = await fs.readFile(file('.git/index'))
  const p = await a.preview()
  await a.restore(p)
  await assert.rejects(get('hidden/x'), { code: 'ENOENT' })
  assert.equal(await get('visible/x'), 'target')
  assert.deepEqual(await fs.readFile(file('.git/index')), index)
})

for (const [code, reason] of [['ENOSPC','disk-full'], ['EACCES','permission-denied'], ['EBUSY','file-busy']]) {
  test('按路径报告写入失败并且只撤销实际发布项 ' + code, async t => {
    const { a, get, put, file } = await scene(t)
    for (const n of ['a','b','c']) await put(n, 'start')
    await a.start()
    a.end()
    for (const n of ['a','b','c']) await put(n, 'changed')
    const p = await a.preview()
    const rename = fs.rename
    fs.rename = async (from, to) => {
      if (to === file('b')) throw Object.assign(new Error(code), { code })
      return rename(from, to)
    }
    syncBuiltinESMExports()
    let result
    try { result = await (await a.restore(p)).json() }
    finally { fs.rename = rename; syncBuiltinESMExports() }
    assert.equal(result.ok, false)
    assert.ok(result.skipped.some(x => x.path === 'b' && x.reason === reason))
    assert.equal(await get('b'), 'changed')
    await put('b', 'outside')
    assert.equal((await a.undo()).status, 200)
    assert.deepEqual(await Promise.all(['a','b','c'].map(get)), ['changed','outside','changed'])
  })
}

test('轮中切换后不能用旧组合请求写回，分叉起点仍在原目录', async t => {
  const { a, root, away, service } = await scene(t)
  await a.start()
  a.change(away)
  const actor = { agent: a.agent }
  await service.onPreExecute(actor, () => {})
  const path = join(away, 'note')
  await fs.writeFile(path, 'initial')
  await fileToolChange(service, actor, path, 'edit')
  a.end()
  const p = await a.preview()
  assert.equal(p.forkCwd, root)
  assert.equal(p.separateFork, true)
  assert.equal((await service.restore('A', 1, p.version, p.cwd, p.manifest, true)).status, 409)
  assert.equal(await fs.readFile(path, 'utf8'), 'edit')
})

test('Git 符号链接只恢复和撤销链接自身，保留目标内容', async t => {
  const { a, file, put, get } = await scene(t)
  await put('dest', 'content')
  await fs.symlink('dest', file('link'))
  await a.start()
  a.end()
  await fs.rename(file('link'), file('moved'))
  await fs.symlink('missing', file('link'))
  const p = await a.preview()
  assert.equal((await a.restore(p)).status, 200)
  assert.equal(await fs.readlink(file('link')), 'dest')
  assert.equal((await a.undo()).status, 200)
  assert.equal(await fs.readlink(file('link')), 'missing')
  assert.equal(await fs.readlink(file('moved')), 'dest')
  assert.equal(await get('dest'), 'content')
})

test('第一项的准备日志失败后仍能撤销上一次成功的恢复', async t => {
  const { a, put, get } = await scene(t)
  await put('note', 'first')
  await a.start()
  a.end()
  await put('note', 'second')
  await a.start(2)
  a.end(2)
  const r = await (await a.restore(await a.preview())).json()
  const append = fs.appendFile
  fs.appendFile = async (path, line, ...args) => {
    if (path.endsWith('restore-v2.jsonl')) throw Object.assign(new Error('磁盘满'), { code: 'ENOSPC' })
    return append(path, line, ...args)
  }
  syncBuiltinESMExports()
  try { assert.equal((await a.restore(await a.preview(2), 2)).status, 500) }
  finally { fs.appendFile = append; syncBuiltinESMExports() }
  assert.equal(await get('note'), 'first')
  assert.equal((await a.point()).undoId, r.undoId)
  assert.equal((await a.undo()).status, 200)
  assert.equal(await get('note'), 'second')
})

test('删除已改名但追加确认失败，重开撤销能恢复且不遗留临时文件', async t => {
  const { a, put, get, root, make } = await scene(t)
  await a.start()
  a.end()
  await put('extra', 'user text')
  const p = await a.preview(), append = fs.appendFile
  fs.appendFile = async (path, line, ...args) => {
    if (path.endsWith('restore-v2.jsonl') && JSON.parse(line).written) throw Object.assign(new Error('日志满'), { code: 'ENOSPC' })
    return append(path, line, ...args)
  }
  syncBuiltinESMExports()
  try { assert.equal((await a.restore(p)).status, 500) }
  finally { fs.appendFile = append; syncBuiltinESMExports() }
  assert.equal((await a.undo(make())).status, 200)
  assert.equal(await get('extra'), 'user text')
  assert.deepEqual((await fs.readdir(root)).sort(), ['.git', 'extra'])
})

test('删除收据追加后立即中断，重开撤销不遗留改名暂存的原件', async t => {
  const { a, put, get, root, make } = await scene(t)
  await a.start()
  a.end()
  await put('extra', 'user text')
  const p = await a.preview()
  const answer = await intercept('appendFile', (path, line) => {
    if (path.endsWith('restore-v2.jsonl') && JSON.parse(line).written) throw new Error('中断')
  }, () => a.restore(p))
  assert.equal(answer.status, 500)
  assert.equal((await a.undo(make())).status, 200)
  assert.equal(await get('extra'), 'user text')
  assert.deepEqual((await fs.readdir(root)).sort(), ['.git', 'extra'])
})

test('旧版整树撤销中断后能从逐文件日志继续，已撤销的路径不再覆盖', async t => {
  const s = await scene(t)
  const { a, put, get, root, away, store } = s
  for (const path of ['a','b']) await put(path, 'original')
  await a.start()
  a.end()
  for (const path of ['a','b']) await put(path, 'edited')
  await a.start(2)
  a.end(2)
  const entries = await store.readEntries('A')
  const dir = store.sessionDir('A')
  const legacy = entries.map(({ turn, seq, time, tree, root, kind }) => ({ turn, seq, time, tree, root, kind }))
  await fs.rename(join(dir,'checkpoints-v2.jsonl'), join(dir,'fixture'))
  await fs.rename(join(dir,'meta-v2.json'), join(dir,'meta.json'))
  await fs.writeFile(join(dir,'checkpoints.jsonl'), legacy.map(e => JSON.stringify(e)).join('\n') + '\n')
  const point = { time: Date.now(), turn: 1, kind: 'git', root, tree: entries[1].tree, afterTree: entries[0].tree, latestSeq: entries[1].seq }
  await fs.writeFile(join(dir,'restore.json'), JSON.stringify(point))
  for (const path of ['a','b']) await put(path, 'original')
  const part = await afterPublish(s,'a',() => a.change(away), () => a.undo())
  assert.equal(part.status, 500)
  assert.equal(await get('a'), 'edited')
  await put('a', 'manual')
  a.change(root)
  assert.equal((await a.undo(s.make())).status, 200)
  assert.equal(await get('a'), 'manual')
  assert.equal(await get('b'), 'edited')
})

test('临时文件只写了一半就磁盘满，原文不变且不留下半份文件', async t => {
  const { a, put, root, get } = await scene(t)
  await put('note', 'old')
  await a.start()
  a.end()
  await put('note', 'new')
  const p = await a.preview(), write = fs.writeFile
  fs.writeFile = async (path, bytes, options) => {
    if (path.includes('/.dwb-restore-')) {
      await write(path, bytes.subarray(0,1), options)
      throw Object.assign(new Error('磁盘满'), { code: 'ENOSPC' })
    }
    return write(path, bytes, options)
  }
  syncBuiltinESMExports()
  try { assert.equal((await (await a.restore(p)).json()).skipped[0].reason, 'disk-full') }
  finally { fs.writeFile = write; syncBuiltinESMExports() }
  assert.equal(await get('note'), 'new')
  assert.deepEqual((await fs.readdir(root)).sort(), ['.git', 'note'])
})

for (const rule of ['ignored-now', 'sparse']) {
  for (const partial of [false, true]) {
    test(`撤销保留暂不可写项，重开后只重试余项：${rule}，部分成功 ${partial}`, async t => {
      const { a, command, put, get, make, service } = await scene(t)
      const name = 'notes.local'
      await put(name, 'checkpoint')
      if (rule === 'sparse') await command('add', name)
      if (partial) await put('other', 'old')
      await a.start()
      a.end()
      await put(name, 'personal draft')
      if (partial) await put('other', 'latest')
      const { undoId } = await (await a.restore(await a.preview())).json()
      const original = await a.point()
      if (rule === 'sparse') await command('update-index', '--skip-worktree', name)
      else await put('.gitignore', '*.local\n')
      const result = await (await service.undo('A', undoId)).json()
      assert.deepEqual(result.skipped, [{ path: name, reason: rule }])
      assert.equal(result.restored, partial ? 1 : 0)
      assert.equal(await get(name), 'checkpoint')
      const kept = await a.point()
      assert.equal(kept?.undoId, undoId)
      assert.deepEqual(kept.captures, { [name]: original.captures[name] })
      assert.deepEqual(kept.afterCaptures, { [name]: original.afterCaptures[name] })
      assert.equal(result.ok, false)
      assert.equal(result.reason, 'undo-incomplete')
      if (partial) {
        assert.equal(await get('other'), 'latest')
        await put('other', 'leave alone')
      }
      await service.dispose()
      const restarted = make()
      assert.equal((await (await restarted.list('A')).json()).undo.undoId, undoId)
      if (rule === 'sparse') await command('update-index', '--no-skip-worktree', name)
      else await put('.gitignore', '')
      if (partial) {
        await put(name, 'later edit')
        const blocked = await (await restarted.undo('A', undoId)).json()
        assert.equal(blocked.skipped[0].reason, 'changed-since-restore')
        assert.equal(await get(name), 'later edit')
        await put(name, 'checkpoint')
      }
      assert.equal((await restarted.undo('A', undoId)).status, 200)
      assert.equal(await get(name), 'personal draft')
      if (partial) assert.equal(await get('other'), 'leave alone')
      assert.equal((await (await restarted.list('A')).json()).undo, null)
    })
  }
}

for (const kind of ['普通目录', '过滤器仓库', 'Git 仓库']) {
  for (const undo of [false, true]) {
    test(`子目录成为独立仓库后只跳过该目录：${kind}，${undo ? '撤销' : '恢复'}`, async t => {
      const { a, put, get, file, command, make } = await scene(t, kind !== '普通目录')
      const child = 'project/draft.md'
      await fs.mkdir(file('project'))
      await put('outside', 'before')
      if (kind === '过滤器仓库') await put('.gitattributes', '*.asset filter=example\n')
      if (kind === 'Git 仓库' || undo) await put(child, 'original')
      if (kind === 'Git 仓库') await command('add', child, 'outside')
      const actor = await a.start()
      await a.edit(actor, child, 'parent draft')
      await a.edit(actor, 'outside', 'independent')
      a.end()
      if (undo) assert.equal((await a.restore(await a.preview())).status, 200)
      await command('-C', 'project', 'init')
      await command('-C', 'project', 'add', 'draft.md')
      await command(...COMMIT_IDENTITY, '-C', 'project', 'commit', '-m', '建立子仓库')
      const expected = undo ? 'original' : 'uncommitted in child'
      await put(child, expected)
      const initial = await command('-C', 'project', 'status', '--porcelain')
      const preview = undo ? undefined : await a.preview()
      const response = undo ? await a.undo() : await a.restore(preview)
      const body = await response.json()
      assert.equal(await get(child), expected)
      if (preview) {
        assert.equal(preview.ok, true)
        assert.equal(preview.files.find(f => f.path === child)?.reason, 'nested-repo')
        assert.ok(!preview.manifest.some(item => item.path === child))
      }
      assert.equal(await command('-C', 'project', 'status', '--porcelain'), initial)
      assert.equal(await get('outside'), undo ? 'independent' : 'before')
      assert.equal(body.restored, 1)
      assert.deepEqual(body.skipped, [{ path: child, reason: 'nested-repo' }])
      if (undo) {
        assert.deepEqual(Object.keys((await a.point()).captures), [child])
        assert.equal((await a.undo(make())).status, 409)
        assert.equal(await get(child), expected)
      }
    })
  }
}

test('父仓库走文件捕获，预览后挂入其他仓库的真实工作树不能覆盖同名文件', async t => {
  const { a, base, away, put, file, get } = await scene(t)
  await put('.gitattributes', '*.asset filter=fixture\n')
  await fs.mkdir(file('draft'))
  await put('draft/note', 'parent original')
  const actor = await a.start()
  await a.edit(actor, 'draft/note', 'matching bytes')
  await a.edit(actor, 'outside', 'parent file')
  a.end()
  const plan = await a.preview()
  assert.equal(plan.kind, 'files')
  await fs.rename(file('draft'), join(base, 'old-draft'))
  await fs.writeFile(join(away, 'note'), 'other repository')
  for (const args of [['init'], ['add', 'note'], [...COMMIT_IDENTITY, 'commit', '-m', '另一个仓库'], ['worktree', 'add', '--detach', file('draft')]]) {
    const result = await runGit(away, args)
    assert.equal(result.exitCode, 0, result.stderr)
  }
  await put('draft/note', 'matching bytes')
  assert.ok((await fs.stat(file('draft/.git'))).isFile())
  const result = await (await a.restore(plan)).json()
  assert.equal(await get('draft/note'), 'matching bytes')
  assert.deepEqual(result.skipped, [{ path: 'draft/note', reason: 'nested-repo' }])
  await assert.rejects(get('outside'), { code: 'ENOENT' })
})

for (const git of [true, false]) {
  test('恢复准备记录落盘后子目录才出现 .git，不能在子目录发布 ' + git, async t => {
    const { a, put, file, get } = await scene(t, git)
    await fs.mkdir(file('child'))
    await put('child/name', 'initial')
    const actor = await a.start()
    await a.edit(actor, 'child/name', 'user text')
    await a.edit(actor, 'other', 'added')
    a.end()
    const p = await a.preview()
    const response = await intercept('appendFile', async (path, line) => {
      if (path.endsWith('restore-v2.jsonl') && JSON.parse(line).prepare?.path === 'child/name') {
        await fs.mkdir(file('child/.git'))
      }
    }, () => a.restore(p))
    const result = await response.json()
    assert.equal(await get('child/name'), 'user text')
    assert.deepEqual(result.skipped, [{ path: 'child/name', reason: 'nested-repo' }])
    await assert.rejects(get('other'), { code: 'ENOENT' })
  })
}

test('Git 预览、写入和撤销保留已有文件的限制权限，只按需切换执行位', async t => {
  const { a, put, get, file } = await scene(t)
  const cases = [
    ['private', 0o600, 0o600, 0o600], ['readonly', 0o444, 0o444, 0o444],
    ['script', 0o751, 0o751, 0o751], ['group', 0o640, 0o640, 0o640],
    ['enable', 0o755, 0o600, 0o700], ['disable', 0o644, 0o700, 0o600],
  ]
  for (const [name, mode] of cases) {
    await put(name, 'checkpoint')
    await fs.chmod(file(name), mode)
  }
  await a.start()
  a.end()
  for (const [name, , current] of cases) {
    await fs.chmod(file(name), 0o600)
    await put(name, 'edit')
    await fs.chmod(file(name), current)
  }
  const plan = await a.preview()
  assert.equal((await a.restore(plan)).status, 200)
  for (const [name, , , expected] of cases) {
    assert.equal((await fs.stat(file(name))).mode & 0o777, expected, name)
    assert.equal(plan.manifest.find(item => item.path === name).after.mode, expected, name)
    assert.equal(await get(name), 'checkpoint')
  }
  assert.equal((await a.undo()).status, 200)
  for (const [name, , current] of cases) {
    assert.equal((await fs.stat(file(name))).mode & 0o777, current, name)
    assert.equal(await get(name), 'edit')
  }
})

test('Git 新建普通文件和可执行文件时遵守 077 掩码，清单和撤销状态一致', async t => {
  const { a, put, file, base, get } = await scene(t)
  const old = process.umask(0o077)
  try {
    await put('text', 'private')
    await put('app', 'run')
    await fs.chmod(file('app'), 0o700)
    await a.start()
    a.end()
    for (const name of ['text', 'app']) await fs.rename(file(name), join(base, name))
    const p = await a.preview()
    assert.equal((await a.restore(p)).status, 200)
    for (const [name, expected] of [['text', 0o600], ['app', 0o700]]) {
      assert.equal((await fs.stat(file(name))).mode & 0o777, expected)
      assert.equal(p.manifest.find(item => item.path === name).after.mode, expected)
    }
    assert.equal((await a.undo()).status, 200)
    for (const name of ['text','app']) await assert.rejects(get(name), { code: 'ENOENT' })
  } finally { process.umask(old) }
})

test('确认日志写满只把未执行的项列为未写，实际已写的两项仍能撤销', async t => {
  const { a, put, get, make } = await scene(t)
  for (const name of ['a','b','c']) await put(name, 'before')
  await a.start()
  a.end()
  for (const name of ['a','b','c']) await put(name, 'edit')
  const p = await a.preview()
  const append = fs.appendFile
  fs.appendFile = async (path, line, ...args) => {
    if (path.endsWith('restore-v2.jsonl') && JSON.parse(line).written === 'b') {
      throw Object.assign(new Error('日志空间不足'), { code: 'ENOSPC' })
    }
    return append(path, line, ...args)
  }
  syncBuiltinESMExports()
  let result
  try { result = await (await a.restore(p)).json() }
  finally { fs.appendFile = append; syncBuiltinESMExports() }
  assert.deepEqual(result.changed, ['a', 'b'])
  assert.deepEqual(result.skipped, [{ path: 'c', reason: 'not-attempted' }])
  assert.deepEqual(result.receiptError, { path: 'b', reason: 'disk-full' })
  assert.deepEqual(await Promise.all(['a','b','c'].map(get)), ['before','before','edit'])
  assert.equal((await a.undo(make())).status, 200)
  assert.deepEqual(await Promise.all(['a','b','c'].map(get)), ['edit','edit','edit'])
})

test('预览之后改忽略规则，跳过原因只列一次', async t => {
  const { a, get, put } = await scene(t)
  await put('build.out', 'before')
  await a.start()
  a.end()
  await put('build.out', 'my edits')
  const p = await a.preview()
  await put('.gitignore', 'build.out\n')
  const result = await (await a.restore(p)).json()
  assert.deepEqual(result.skipped, [{ path: 'build.out', reason: 'ignored-now' }])
  assert.equal(await get('build.out'), 'my edits')
})

test('Git 父目录中未跟踪的目录变成未提交的独立仓库，不阻断普通文件的预览和恢复', async t => {
  const { a, put, file, command, get } = await scene(t)
  await fs.mkdir(file('child'))
  await put('child/first', 'old')
  await put('outside', 'before')
  await a.start()
  a.end()
  await command('-C', 'child', 'init')
  await put('child/first', 'child edit')
  await put('outside', 'later')
  const p = await a.preview()
  assert.ok(p.files.some(f => f.path === 'child/first' && f.reason === 'nested-repo'))
  assert.equal((await (await a.restore(p)).json()).restored, 1)
  assert.equal(await get('outside'), 'before')
  assert.equal(await get('child/first'), 'child edit')
})

test('撤销同时遇到忽略项和手改项，保留重试入口及其他编辑', async t => {
  const { a, put, get } = await scene(t)
  for (const name of ['notes.local','file']) await put(name, 'start')
  await a.start()
  a.end()
  for (const name of ['notes.local','file']) await put(name, 'edit')
  await a.restore(await a.preview())
  await put('.gitignore', '*.local\n')
  await put('file', 'newer')
  const first = await (await a.undo()).json()
  assert.equal(first.reason, 'undo-incomplete')
  assert.deepEqual(first.skipped.map(item => item.reason).sort(), ['changed-since-restore', 'ignored-now'])
  await put('.gitignore', '')
  const retry = await (await a.undo()).json()
  assert.equal(retry.restored, 1)
  assert.deepEqual(retry.skipped, [{ path: 'file', reason: 'changed-since-restore' }])
  assert.equal(await get('file'), 'newer')
  assert.equal(await get('notes.local'), 'edit')
})

test('解除忽略时保留手改的规则文件，旧规则不能永久挡住其他项的撤销', async t => {
  const { a, base, put, get, file } = await scene(t)
  await put('.gitignore', '# original\n')
  await put('notes.local', 'checkpoint')
  await a.start()
  a.end()
  await fs.rename(file('notes.local'), join(base, 'saved'))
  await put('.gitignore', '*.local\n')
  await a.restore(await a.preview())
  assert.equal(await get('notes.local'), 'checkpoint')
  await put('.gitignore', '*.local\n# manual\n')
  assert.equal((await a.undo()).status, 409)
  assert.equal(await get('notes.local'), 'checkpoint')
  await put('.gitignore', '# manual\n')
  const retry = await (await a.undo()).json()
  assert.equal(retry.restored, 1)
  assert.deepEqual(retry.skipped, [{ path: '.gitignore', reason: 'changed-since-restore' }])
  assert.equal(await get('.gitignore'), '# manual\n')
  await assert.rejects(get('notes.local'), { code: 'ENOENT' })
})

for (const undo of [false, true]) {
  test(`普通父子目录对同一文件的恢复与${undo ? '撤销' : '恢复'}互斥`, async t => {
    const { a, attach, file, put, get } = await scene(t, false)
    await fs.mkdir(file('child'))
    const b = attach('B', file('child'))
    await put('child/note', 'original')
    await a.edit(await a.start(), 'child/note', 'second')
    a.end()
    await b.edit(await b.start(), 'child/note', 'shared')
    b.end()
    const child = await b.preview()
    if (undo) assert.equal((await b.restore(child)).status, 200)
    const parent = await a.preview()
    let other
    const first = await atBackup(async () => { other = await (undo ? b.undo() : b.restore(child)) }, () => a.restore(parent))
    assert.equal(other.status, 409)
    assert.equal((await other.json()).reason, 'busy')
    assert.equal(first.status, 200)
    assert.equal(await get('child/note'), 'original')
  })
}

async function swappedPaths(t, git, original, secondTurn = false) {
  const s = await scene(t, git)
  const { a, file, put } = s
  const replacement = original === 'a' ? 'a/b' : 'a'
  if (original === 'a/b') await fs.mkdir(file('a'))
  await put(original, 'baseline')
  await put('z', 'z-before')
  const swap = async (actor, from, to, text) => {
    await a.edit(actor, from, null)
    if (from === 'a') await fs.mkdir(file('a'))
    else await fs.rmdir(file('a'))
    await a.edit(actor, to, text)
  }
  const actor = await a.start()
  await swap(actor, original, replacement, 'tool')
  await a.edit(actor, 'z', 'z-after')
  a.end()
  if (secondTurn) {
    const next = await a.start(2)
    if (git) await a.edit(next, replacement, 'second')
    else {
      // 文件模式只记录工具实际改过的路径，第二轮来回互换才能同时记录两侧。
      await swap(next, replacement, original, 'temporary')
      await swap(next, original, replacement, 'second')
    }
    await a.edit(next, 'z', 'z-second')
    a.end(2)
  }
  await put(replacement, 'user-before-restore')
  return { ...s, replacement }
}

for (const original of ['a', 'a/b']) {
  for (const undo of [false, true]) test(`Git ${undo ? '撤销' : '恢复'}互换时移走待删路径，只写无关项（原件 ${original}）`, async t => {
    const { a, file, get, replacement } = await swappedPaths(t, true, original)
    const preview = await a.preview()
    if (undo) assert.equal((await a.restore(preview)).status, 200)
    const removed = undo ? original : replacement
    await fs.unlink(file(removed))
    const response = await (undo ? a.undo() : a.restore(preview))
    const result = await response.json()
    assert.equal(result.reason, undo ? 'undo-stale' : 'preview-changed')
    assert.deepEqual(result.changed, ['z'])
    assert.equal(await get('z'), undo ? 'z-after' : 'z-before')
    if (removed === 'a/b') assert.ok((await fs.stat(file('a'))).isDirectory())
    else await assert.rejects(fs.stat(file('a')), { code: 'ENOENT' })
    assert.deepEqual(result.skipped.map(x => x.path).sort(), ['a', 'a/b'])
  })
}

for (const git of [false, true]) {
  for (const original of ['a', 'a/b']) {
    test(`${git ? 'Git' : '普通目录'}互换部分恢复后重开改选另一轮，撤销找回手改原件（${original}）`, async t => {
      const { a, put, get, make, service, replacement } = await swappedPaths(t, git, original, true)
      const first = await a.preview()
      await put('z', 'z-manual')
      const partial = await (await a.restore(first)).json()
      assert.equal(partial.reason, 'preview-changed')
      assert.deepEqual(partial.changed, [replacement, original])
      await service.dispose()
      const restarted = make()
      const p = await (await restarted.preview('A', 2)).json()
      const retry = await (await restarted.restore('A', 2, p.version, p.cwd, p.manifest)).json()
      assert.equal(retry.ok, true)
      assert.equal(await get(replacement), 'tool')
      assert.equal(await get('z'), 'z-after')
      const undo = await (await restarted.undo('A', retry.undoId)).json()
      assert.equal(undo.ok, true, JSON.stringify(undo))
      assert.equal(await get(replacement), 'user-before-restore')
      assert.equal(await get('z'), 'z-manual')
      assert.equal(undo.restored, 2)
    })

    for (const manual of [false, true]) {
      test(`${git ? 'Git' : '普通目录'}互换部分恢复后重开重试，${manual ? '手改时保留原收据并报冲突' : '撤销找回原件'}（${original}）`, async t => {
        const { a, put, get, make, service, store, replacement } = await swappedPaths(t, git, original)
        const preview = await a.preview()
        await put('z', 'z-manual')
        const first = await (await a.restore(preview)).json()
        assert.equal(first.reason, 'preview-changed')
        assert.deepEqual(first.changed, [replacement, original])
        assert.equal(await get(original), 'baseline')
        const journal = join(store.sessionDir('A'), 'restore-v2.jsonl')
        const receipt = await fs.readFile(journal)
        await service.dispose()
        if (manual) await put(original, 'new manual edit')
        const restarted = make()
        const p = await (await restarted.preview('A', 1)).json()
        assert.equal(p.ok, true)
        const retry = await restarted.restore('A', 1, p.version, p.cwd, p.manifest)
        if (manual) {
          assert.equal(retry.status, 409)
          assert.deepEqual(await fs.readFile(journal), receipt)
          assert.equal(await get(original), 'new manual edit')
          assert.equal(await get('z'), 'z-manual')
          return
        }
        assert.equal((await retry.json()).ok, true)
        assert.equal(await get('z'), 'z-before')
        const undone = await (await a.undo(make())).json()
        assert.equal(undone.ok, true)
        assert.equal(await get(replacement), 'user-before-restore')
        assert.equal(await get('z'), 'z-manual')
        assert.equal(undone.restored, 3)
      })
    }
  }
}
