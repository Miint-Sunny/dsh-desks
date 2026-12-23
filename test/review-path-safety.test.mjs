import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { chmod, mkdtemp, mkdir, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createReviewService } from '../lib/review/service.js'
import { createRevertStore } from '../lib/review/store.js'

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
      summary: () => ({ cwd, files: [{ path: external ? path : 'src/file', display: 'file' }] }),
      diff: async () => ({ kind: 'text', before: true, after: true, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-before', '+after'] }] }),
    }, isRunning: () => false, store,
  })
  return { root, cwd, outside, path, store, service }
}

for (const part of ['file', 'parent']) test(`W-005: revert rejects a replaced ${part} symlink`, async t => {
  const f = await fixture(t)
  const victim = join(f.outside, 'file')
  await writeFile(victim, 'after\n')
  const replaced = part === 'file' ? f.path : join(f.cwd, 'src')
  await rename(replaced, `${replaced}-old`)
  await symlink(part === 'file' ? victim : f.outside, replaced)
  assert.equal((await f.service.revert(coord)).ok, false)
  assert.equal(await readFile(victim, 'utf8'), 'after\n')
  assert.equal(await f.store.load(coord), undefined)
})

test('W-005: undo rejects a link substituted after revert', async t => {
  const f = await fixture(t), victim = join(f.outside, 'file')
  assert.equal((await f.service.revert(coord)).ok, true)
  await writeFile(victim, 'before\n')
  await rm(f.path); await symlink(victim, f.path)
  assert.equal((await f.service.undo(coord)).ok, false)
  assert.equal(await readFile(victim, 'utf8'), 'before\n')
})

test('W-005: canonical recorded files outside cwd still revert and undo', async t => {
  const f = await fixture(t, true)
  assert.equal((await f.service.revert(coord)).ok, true)
  assert.equal(await readFile(f.path, 'utf8'), 'before\n')
  assert.equal((await f.service.undo(coord)).ok, true)
  assert.equal(await readFile(f.path, 'utf8'), 'after\n')
})

test('W-005: atomic revert preserves an existing private file mode', async t => {
  const f = await fixture(t)
  await chmod(f.path, 0o600)
  assert.equal((await f.service.revert(coord)).ok, true)
  assert.equal((await stat(f.path)).mode & 0o777, 0o600)
})


test('TW-006: partial ENOSPC writes preserve the original target even after removing the revert record', async t => {
  const f = await fixture(t)
  const original = Buffer.from('after\nunchanged tail\n原始内容必须完整保留。\n')
  await writeFile(f.path, original)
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
  test('FW2-21 补 复核后原句柄写入可找回 ' + action, async t => {
    const f = await fixture(t)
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

test('FW2-21 补 工作区不支持硬链接时原路径仍在', async t => {
  const f = await fixture(t)
  patchFs(t, 'link', link => async (from, to) => {
    if (dirname(from) === dirname(f.path)) throw Object.assign(new Error('unsupported'), { code: 'ENOTSUP' })
    return link(from, to)
  })
  assert.equal((await f.service.revert(coord)).ok, false)
  assert.equal(await readFile(f.path, 'utf8'), 'after\n')
  assert.equal(await f.store.load(coord), undefined)
})

test('FW2-21 补 写回成功后隐藏原件清理失败仍保留撤销记录', async t => {
  const f = await fixture(t)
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

test('FW2-25 补 正式记录已发布，临时名清理失败仍写回且可撤销', async t => {
  const f = await fixture(t)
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
