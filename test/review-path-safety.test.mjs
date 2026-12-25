import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { chmod, mkdtemp, mkdir, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createReviewService } from '../lib/review/service.js'
import { createRevertStore } from '../lib/review/store.js'
import { tempDir } from './helpers/temp-dir.mjs'

const coord = { sessionId: 'fixture', seq: 1, fileIndex: 0, hunkIndex: null }
async function fixture(t, external = false) {
  const temp = await mkdtemp(join(tmpdir(), 'dwb-review-path-')), root = await realpath(temp)
  t.after(() => rm(root, { recursive: true, force: true }))
  const cwd = join(root, 'workspace'), outside = join(root, 'outside')
  await mkdir(cwd); await mkdir(outside); await mkdir(join(cwd, 'src'))
  const path = external ? join(outside, 'file') : join(cwd, 'src', 'file')
  await writeFile(path, 'after\n')
  const store = createRevertStore(join(root, 'records'))
  const service = createReviewService({
    changes: {
      summary: () => ({ turn: 1, cwd, files: [{ path: external ? path : 'src/file', display: 'file' }] }),
      diff: async () => ({ kind: 'text', before: true, after: true, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-before', '+after'] }] }),
    }, isRunning: () => false, store,
  })
  return { root, cwd, outside, path, store, service }
}

const remember = service => service.onSessionEvent({ id: coord.sessionId },
  { type: 'workspace/changes', time: Date.now(), seq: coord.seq, data: { turn: 1 } })

for (const part of ['cwd', 'parent', 'repo', 'alias']) {
  test('轮末目录被替换后拒绝回退和撤销 ' + part, async t => {
    for (const action of ['hunk', 'whole', 'undo']) {
      const f = await fixture(t)
      if (part === 'alias') {
        await rename(f.cwd, f.cwd + '-source')
        await symlink(f.cwd + '-source', f.cwd)
      }
      await remember(f.service)
      const item = { ...coord, hunkIndex: action === 'whole' ? null : 0 }
      if (action === 'undo') assert.ok((await f.service.revert(item)).ok)
      const text = await readFile(f.path)
      if (part === 'repo') {
        await mkdir(join(dirname(f.path), '.git'))
      } else {
        if (part === 'parent') await rename(dirname(f.path), join(f.root, 'saved'))
        else await rename(f.cwd, join(f.root, 'saved'))
        if (part === 'alias') await symlink(f.outside, f.cwd)
        await mkdir(dirname(f.path), { recursive: true })
        await writeFile(f.path, text)
      }
      const result = action === 'undo' ? await f.service.undo(item) : await f.service.revert(item)
      assert.equal(result.code, 'unsafe-path', action)
      assert.deepEqual(await readFile(f.path), text)
      assert.equal(!!await f.store.load(item), action === 'undo')
    }
  })
}

test('轮末仍指向原目录的别名和摘要中的外部绝对路径可以回退和撤销', async t => {
  for (const external of [false, true]) {
    const f = await fixture(t, external)
    await rename(f.cwd, f.cwd + '-source')
    await symlink(f.cwd + '-source', f.cwd)
    await remember(f.service)
    assert.ok((await f.service.revert(coord)).ok)
    assert.equal(await readFile(f.path, 'utf8'), 'before\n')
    assert.ok((await f.service.undo(coord)).ok)
    assert.equal(await readFile(f.path, 'utf8'), 'after\n')
  }
})

async function removedTree() {
  const cwd = await tempDir('dwb-review-removed-')
  const store = createRevertStore(join(cwd, 'records'))
  const files = ['lib/src/a', 'lib/src/b', 'lib/c'].map(path => ({ path, display: path }))
  const changes = {
    summary: () => ({ turn: 1, cwd, files }),
    diff: async (_, seq, i) => ({ kind: 'text', before: true, after: false,
      hunks: [{ oldStart: 1, newStart: 1, oldLines: 1, newLines: 0, lines: ['-before' + i] }] }),
  }
  const create = () => createReviewService({ changes, isRunning: () => false, store })
  await remember(create())
  return { cwd, files, create, store }
}

test('目录与文件一起删除后可以逐个恢复，撤销后可以再次恢复', async () => {
  for (const hunkIndex of [null, 0]) {
    const { cwd, files, create } = await removedTree()
    for (const fileIndex of [0, 2, 1]) {
      const key = { ...coord, fileIndex, hunkIndex }
      assert.ok((await create().revert(key)).ok)
      assert.equal(await readFile(join(cwd, files[fileIndex].path), 'utf8'), 'before' + fileIndex + '\n')
    }
    for (const fileIndex of [1, 0, 2]) assert.ok((await create().undo({ ...coord, fileIndex, hunkIndex })).ok)
    assert.ok((await create().revert({ ...coord, hunkIndex })).ok)
    assert.equal(await readFile(join(cwd, 'lib/src/a'), 'utf8'), 'before0\n')
  }
})

test('轮末缺失的目录可重建为普通目录，不能改成链接、文件或另一个仓库', async () => {
  for (const level of ['lib', 'lib/src']) for (const kind of ['link', 'file', 'repo', 'worktree', 'plain']) {
    const { cwd, create, store } = await removedTree()
    const dir = join(cwd, level)
    await mkdir(dirname(dir), { recursive: true })
    if (kind === 'link') await symlink(cwd, dir)
    else if (kind === 'file') await writeFile(dir, 'keep')
    else {
      await mkdir(dir)
      if (kind === 'repo') await mkdir(join(dir, '.git'))
      if (kind === 'worktree') await writeFile(join(dir, '.git'), 'gitdir: ../other')
    }
    const result = await create().revert(coord)
    assert.equal(result.ok, kind === 'plain', level + '/' + kind)
    assert.equal(!!await store.load(coord), kind === 'plain')
    if (!result.ok) await assert.rejects(stat(join(cwd, 'lib/src/a')), /ENOENT|ENOTDIR/)
  }
})

test('回退记录落盘后再次核对文件所在目录', async t => {
  const f = await fixture(t)
  await remember(f.service)
  const save = f.store.save
  f.store.save = async record => {
    await save(record)
    await rename(dirname(f.path), join(f.root, 'saved'))
    await mkdir(dirname(f.path))
    await writeFile(f.path, 'after\n')
  }
  assert.equal((await f.service.revert(coord)).code, 'unsafe-path')
  assert.equal(await readFile(f.path, 'utf8'), 'after\n')
  assert.equal(await f.store.load(coord), undefined)
})

for (const part of ['file', 'parent']) test(`W-005: revert rejects a replaced ${part} symlink`, async t => {
  const f = await fixture(t)
  await remember(f.service)
  const victim = join(f.outside, 'file')
  await writeFile(victim, 'after\n')
  const replaced = part === 'file' ? f.path : join(f.cwd, 'src')
  await rename(replaced, `${replaced}-old`)
  await symlink(part === 'file' ? victim : f.outside, replaced)
  assert.equal((await f.service.revert(coord)).code, 'unsafe-path')
  assert.equal(await readFile(victim, 'utf8'), 'after\n')
  assert.equal(await f.store.load(coord), undefined)
})

test('W-005: undo rejects a link substituted after revert', async t => {
  const f = await fixture(t), victim = join(f.outside, 'file')
  await remember(f.service)
  assert.equal((await f.service.revert(coord)).ok, true)
  await writeFile(victim, 'before\n')
  await rm(f.path); await symlink(victim, f.path)
  assert.equal((await f.service.undo(coord)).code, 'unsafe-path')
  assert.equal(await readFile(victim, 'utf8'), 'before\n')
})

test('W-005: canonical recorded files outside cwd still revert and undo', async t => {
  const f = await fixture(t, true)
  await remember(f.service)
  assert.equal((await f.service.revert(coord)).ok, true)
  assert.equal(await readFile(f.path, 'utf8'), 'before\n')
  assert.equal((await f.service.undo(coord)).ok, true)
  assert.equal(await readFile(f.path, 'utf8'), 'after\n')
})

test('W-005: atomic revert preserves an existing private file mode', async t => {
  const f = await fixture(t)
  await remember(f.service)
  await chmod(f.path, 0o600)
  assert.equal((await f.service.revert(coord)).ok, true)
  assert.equal((await stat(f.path)).mode & 0o777, 0o600)
})


test('TW-006: partial ENOSPC writes preserve the original target even after removing the revert record', async t => {
  const f = await fixture(t)
  const original = Buffer.from('after\nunchanged tail\n原始内容必须完整保留。\n')
  await writeFile(f.path, original)
  await remember(f.service)
  const nativeWriteFile = fs.promises.writeFile
  let partialWrite = false, savedBeforeFailure, result
  fs.promises.writeFile = async (path, data, options) => {
    if (typeof path !== 'string' || (path !== f.path && !path.startsWith(join(dirname(f.path), '.dwb-review-')))) {
      return nativeWriteFile(path, data, options)
    }
    // Keep the real store and the service's default atomic IO. Only this
    // target's low-level write fails, after bytes really reach the filesystem.
    savedBeforeFailure = await f.store.load(coord)
    await nativeWriteFile(path, Buffer.from(data).subarray(0, 2), options)
    partialWrite = true
    throw Object.assign(new Error('fixture: ENOSPC after a partial write'), { code: 'ENOSPC' })
  }
  syncBuiltinESMExports()
  try {
    result = await f.service.revert(coord)
  } finally {
    fs.promises.writeFile = nativeWriteFile
    syncBuiltinESMExports()
  }
  assert.equal(partialWrite, true, 'the target write must reach the injected disk failure')
  assert.equal(savedBeforeFailure.before.text, original.toString('utf8'), 'the real store saved the original before publication')
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'write-failed')
  assert.equal(result.code, 'revert-write-failed')
  assert.match(result.params.reason, /ENOSPC/)
  assert.equal(await f.store.load(coord), undefined, 'the failure path removed its revert record')
  assert.deepEqual(await readFile(f.path), original, 'all original bytes remain in the real target')
})

function patchFs(t, name, wrap) {
  const original = fs.promises[name]
  fs.promises[name] = wrap(original)
  syncBuiltinESMExports()
  t.after(() => { fs.promises[name] = original; syncBuiltinESMExports() })
}

for (const action of ['revert', 'undo']) {
  test('复核后原句柄写入可找回 ' + action, async t => {
    const f = await fixture(t)
    await remember(f.service)
    if (action === 'undo') assert.ok((await f.service.revert(coord)).ok)
    const handle = await fs.promises.open(f.path, 'a')
    t.after(() => handle.close())
    let injected = false
    patchFs(t, 'link', link => async (from, to) => {
      if (to === f.path && !injected) {
        injected = true
        await handle.writeFile('saved\n')
        await handle.sync()
      }
      return link(from, to)
    })
    const result = await f.service[action](coord)
    assert.equal(injected, true)
    assert.equal(result.ok, true)
    assert.ok(result.recoveryPath, '保留通过旧句柄写入的原件并明确告知位置')
    assert.match(await readFile(result.recoveryPath, 'utf8'), /saved\n$/)
    await handle.writeFile('later\n')
    await handle.close()
    if (action === 'revert') assert.ok((await f.service.undo(coord)).ok)
    await f.store.prune(Date.now() + 1000)
    assert.match(await readFile(result.recoveryPath, 'utf8'), /saved\nlater\n$/)
  })
}

test('工作区不支持硬链接时原路径仍在', async t => {
  const f = await fixture(t)
  await remember(f.service)
  patchFs(t, 'link', link => async (from, to) => {
    if (dirname(from) === dirname(f.path)) throw Object.assign(new Error('unsupported'), { code: 'ENOTSUP' })
    return link(from, to)
  })
  assert.equal((await f.service.revert(coord)).ok, false)
  assert.equal(await readFile(f.path, 'utf8'), 'after\n')
  assert.equal(await f.store.load(coord), undefined)
})

test('写回成功后隐藏原件清理失败仍保留撤销记录', async t => {
  const f = await fixture(t)
  await remember(f.service)
  patchFs(t, 'rm', rm => async (file, options) => {
    if (String(file).includes('.dwb-held-')) throw new Error('cleanup failed')
    return rm(file, options)
  })
  const result = await f.service.revert(coord)
  assert.equal(result.ok, true)
  assert.equal(result.cleanupFailed, true)
  assert.ok(await f.store.load(coord))
  assert.equal(await readFile(f.path, 'utf8'), 'before\n')
  assert.equal((await f.service.undo(coord)).ok, true)
  assert.equal(await readFile(f.path, 'utf8'), 'after\n')
})

test('正式记录已发布，临时名清理失败仍写回且可撤销', async t => {
  const f = await fixture(t)
  await remember(f.service)
  let temp
  patchFs(t, 'rm', rm => async (path, options) => {
    if (!temp && String(path).includes('/.revert-')) {
      temp = path
      throw new Error('busy')
    }
    return rm(path, options)
  })
  const result = await f.service.revert(coord)
  assert.ok(temp)
  assert.equal(result.ok, true)
  assert.equal(result.cleanupFailed, true)
  assert.equal(await readFile(f.path, 'utf8'), 'before\n')
  assert.ok(await f.store.load(coord))
  await f.store.prune(0)
  await assert.rejects(stat(temp), { code: 'ENOENT' })
  assert.equal((await f.service.undo(coord)).ok, true)
  assert.equal(await readFile(f.path, 'utf8'), 'after\n')
})
