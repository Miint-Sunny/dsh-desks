/** 改动审阅服务的测试：反向应用落到真文件、新建和删除的文件、整文件回退、冲突拒绝、运行中拒绝、越界下标、二进制和过大、撤销回退（正常、回退后又被改过、写失败收尾）。改动记录服务是假的，文件和回退记录用临时目录里的真文件。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmod, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { reviewHunkDigest } from '../lib/review/copy.js'
import { createReviewService } from '../lib/review/service.js'
import { createRevertStore } from '../lib/review/store.js'
import { tempDir } from './helpers/temp-dir.mjs'

/** 改动摘要里的一行。 */
const row = (path, display, over) => ({ path, display, added: 1, deleted: 1, ...over })

/** 一个改动过的文本文件的差异（第 2 行 l2 改成 L2）。 */
const EDIT_DIFF = {
  kind: 'text', path: 'a.ts', display: 'a.ts', before: true, after: true, coarse: false,
  hunks: [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: [' l1', '-l2', '+L2', ' l3'] }],
}

/** 常用的「a.ts 改了一行」的改动摘要。 */
const summaryOf = (cwd) => ({ turn: 3, cwd, files: [row('a.ts', 'a.ts')], total: 1, added: 1, deleted: 1 })

/**
 * 搭一套服务：临时工作区（放文件）+ 临时记录目录 + 假的改动记录服务。
 * @param {(cwd: string) => object} [summaryOfFixture] 拿工作区路径拼改动摘要；不传就没有这一轮的记录。
 * @param {object} [diffOf] index → 差异对象。
 * @param {object} [over] 覆盖依赖（isRunning、io、summary）。
 */
async function setup(summaryOfFixture, diffOf, over = {}) {
  const workspace = await tempDir('dsh-workbench-ws-')
  const records = await tempDir('dsh-workbench-store-')
  const store = createRevertStore(records)
  const changes = {
    summary: over.summary ?? ((_sessionId, _seq) => summaryOfFixture?.(workspace)),
    diff: over.diff ?? (async (_sessionId, _seq, index) => diffOf[index]),
  }
  const service = createReviewService({
    changes, isRunning: over.isRunning ?? (() => false), store, io: over.io,
  })
  return { workspace, store, service, changes, records }
}

const coord = (over) => ({ sessionId: 's1', seq: 3, fileIndex: 0, hunkIndex: 0, ...over })

test('回退这一处（正常）：文件换回这一轮开始前的行，留了记录，返回指代说法', async () => {
  const { workspace, service } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\n')
  const result = await service.revert(coord({}))
  assert.deepEqual(result, { ok: true, display: 'a.ts', description: '第 1–3 行这一处' })
  assert.equal(await readFile(file, 'utf8'), 'l1\nl2\nl3\n')
})

test('回退这一处（位置有偏移）：这一轮之后上面加过行，内容对得上照样回退', async () => {
  const { workspace, service } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'x\nl1\nL2\nl3\n')
  const result = await service.revert(coord({}))
  assert.equal(result.ok, true)
  assert.equal(await readFile(file, 'utf8'), 'x\nl1\nl2\nl3\n')
})

test('回退这一处（冲突）：那几行和这一轮结束时不一样就拒绝，文件不动，不留记录', async () => {
  const { workspace, service, store } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\n改过的\nl3\n')
  const result = await service.revert(coord({}))
  assert.equal(result.ok, false)
  assert.equal(result.status, 409)
  assert.equal(result.reason, 'conflict')
  assert.deepEqual([result.code, result.params], ['conflict-lines', { file: 'a.ts', start: 1, end: 3 }])
  assert.equal(await readFile(file, 'utf8'), 'l1\n改过的\nl3\n')
  assert.equal(await store.load(coord({})), undefined)
})

test('回退整个文件（改动过的文件）：全部改动处倒回去，正好是这一轮开始前的内容', async () => {
  const diff = {
    kind: 'text', path: 'a.ts', display: 'a.ts', before: true, after: true, coarse: false,
    hunks: [
      { oldStart: 1, oldLines: 4, newStart: 1, newLines: 4, lines: [' l1', '-l2', '+L2', ' l3'] },
      { oldStart: 6, oldLines: 3, newStart: 6, newLines: 3, lines: [' l6', '-l7', '+L7', ' l8'] },
    ],
  }
  const { workspace, service } = await setup(summaryOf, { 0: diff })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\nl4\nl5\nl6\nL7\nl8\n')
  const result = await service.revert(coord({ hunkIndex: null }))
  assert.deepEqual(result, { ok: true, display: 'a.ts', description: '整个文件' })
  assert.equal(await readFile(file, 'utf8'), 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\n')
})

test('回退整个文件（本轮新建的文件）：就是删掉它；撤销回退把它原样写回来', async () => {
  const diff = {
    kind: 'text', path: 'new.ts', display: 'new.ts', before: false, after: true, coarse: false,
    hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 3, lines: ['+a', '+b', '+c'] }],
  }
  const fixture = (cwd) => ({ turn: 3, cwd, files: [row('new.ts', 'new.ts', { added: 3, deleted: 0 })], total: 1, added: 3, deleted: 0 })
  const { workspace, service } = await setup(fixture, { 0: diff })
  const file = join(workspace, 'new.ts')
  await writeFile(file, 'a\nb\nc\n')
  assert.deepEqual(await service.revert(coord({ hunkIndex: null })), { ok: true, display: 'new.ts', description: '整个文件' })
  await assert.rejects(readFile(file, 'utf8'), /ENOENT/)
  assert.deepEqual(await service.undo(coord({ hunkIndex: null })), { ok: true, display: 'new.ts', description: '整个文件' })
  assert.equal(await readFile(file, 'utf8'), 'a\nb\nc\n')
})

test('回退整个文件（本轮新建、这一轮之后又加过行）：删掉会连后来的行一起丢，拒绝', async () => {
  const diff = {
    kind: 'text', path: 'new.ts', display: 'new.ts', before: false, after: true, coarse: false,
    hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 3, lines: ['+a', '+b', '+c'] }],
  }
  const fixture = (cwd) => ({ turn: 3, cwd, files: [row('new.ts', 'new.ts', { added: 3, deleted: 0 })], total: 1, added: 3, deleted: 0 })
  const { workspace, service } = await setup(fixture, { 0: diff })
  const file = join(workspace, 'new.ts')
  await writeFile(file, 'a\nb\nc\nd\n')
  const result = await service.revert(coord({ hunkIndex: null }))
  assert.equal(result.status, 409)
  assert.deepEqual([result.code, result.params], ['conflict-changed-file', { file: 'new.ts' }])
  assert.equal(await readFile(file, 'utf8'), 'a\nb\nc\nd\n')
})

test('回退整个文件（本轮删除的文件）：把这一轮开始前的内容写回来；撤销回退再删掉', async () => {
  const diff = {
    kind: 'text', path: 'gone.ts', display: 'gone.ts', before: true, after: false, coarse: false,
    hunks: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 0, lines: ['-x', '-y'] }],
  }
  const fixture = (cwd) => ({ turn: 3, cwd, files: [row('gone.ts', 'gone.ts', { added: 0, deleted: 2 })], total: 1, added: 0, deleted: 2 })
  const { workspace, service } = await setup(fixture, { 0: diff })
  const file = join(workspace, 'gone.ts')
  await rm(file, { force: true })
  assert.deepEqual(await service.revert(coord({ hunkIndex: null })), { ok: true, display: 'gone.ts', description: '整个文件' })
  assert.equal(await readFile(file, 'utf8'), 'x\ny\n')
  assert.deepEqual(await service.undo(coord({ hunkIndex: null })), { ok: true, display: 'gone.ts', description: '整个文件' })
  await assert.rejects(readFile(file, 'utf8'), /ENOENT/)
})

test('本轮删除的文件这一轮之后又被建了回来：对不上这一轮结束时（不在），拒绝', async () => {
  const diff = {
    kind: 'text', path: 'gone.ts', display: 'gone.ts', before: true, after: false, coarse: false,
    hunks: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 0, lines: ['-x', '-y'] }],
  }
  const fixture = (cwd) => ({ turn: 3, cwd, files: [row('gone.ts', 'gone.ts', { added: 0, deleted: 2 })], total: 1, added: 0, deleted: 2 })
  const { workspace, service } = await setup(fixture, { 0: diff })
  await writeFile(join(workspace, 'gone.ts'), 'z\n')
  const result = await service.revert(coord({ hunkIndex: null }))
  assert.equal(result.status, 409)
  assert.deepEqual([result.code, result.params], ['conflict-changed-file', { file: 'gone.ts' }])
})

test('整文件替换的粗对比（coarse）：一个改动处就是整文件对调，整文件回退按它来', async () => {
  const diff = {
    kind: 'text', path: 'a.ts', display: 'a.ts', before: true, after: true, coarse: true,
    hunks: [{
      oldStart: 1, oldLines: 2, newStart: 1, newLines: 3,
      lines: ['-o1', '-o2', '+n1', '+n2', '+n3'],
    }],
  }
  const { workspace, service } = await setup(summaryOf, { 0: diff })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'n1\nn2\nn3\n')
  await service.revert(coord({ hunkIndex: null }))
  assert.equal(await readFile(file, 'utf8'), 'o1\no2\n')
})

test('越界下标：文件下标和改动处下标都拒绝，文件不动', async () => {
  const { service } = await setup(summaryOf, { 0: EDIT_DIFF })
  const fileIndex = await service.revert(coord({ fileIndex: 5 }))
  assert.equal(fileIndex.status, 404)
  assert.equal(fileIndex.reason, 'file-index')
  const hunkIndex = await service.revert(coord({ hunkIndex: 9 }))
  assert.equal(hunkIndex.status, 404)
  assert.equal(hunkIndex.reason, 'hunk-index')
})

test('改动记录不在了（DSH 重启后）：摘要和差异都拿不到时拒绝，原因写明重启的事', async () => {
  const { service } = await setup(undefined, undefined, {
    summary: () => undefined,
    diff: async () => undefined,
  })
  const result = await service.revert(coord({}))
  assert.equal(result.status, 404)
  assert.equal(result.reason, 'summary-gone')
  assert.deepEqual([result.code, result.params], ['summary-gone', undefined])
})

test('二进制和过大的文件：没有内容可比，拒绝；文件不动', async () => {
  const binaryFixture = (cwd) => ({ turn: 3, cwd, files: [row('logo.png', 'logo.png', { binary: true })], total: 1, added: 0, deleted: 0 })
  const { workspace, service } = await setup(binaryFixture, { 0: { kind: 'binary', path: 'logo.png', display: 'logo.png' } })
  const file = join(workspace, 'logo.png')
  await writeFile(file, '\u0000png')
  const binary = await service.revert(coord({ hunkIndex: null }))
  assert.equal(binary.status, 409)
  assert.deepEqual([binary.code, binary.params], ['binary', undefined])

  const bigFixture = (cwd) => ({ turn: 3, cwd, files: [row('big.bin', 'big.bin', { oversized: true })], total: 1, added: 0, deleted: 0 })
  const { workspace: bigWorkspace, service: bigService } = await setup(bigFixture, { 0: { kind: 'oversized', path: 'big.bin', display: 'big.bin' } })
  const bigFile = join(bigWorkspace, 'big.bin')
  await writeFile(bigFile, '大')
  const oversized = await bigService.revert(coord({ hunkIndex: null }))
  assert.equal(oversized.status, 409)
  assert.deepEqual([oversized.code, oversized.params], ['oversized', undefined])
})

test('会话运行中：回退和撤销回退都拒绝，改动记录一概不碰', async () => {
  let summaryReads = 0
  const { service } = await setup(summaryOf, { 0: EDIT_DIFF }, {
    isRunning: () => true,
    summary: (cwd) => {
      summaryReads += 1
      return summaryOf(cwd)
    },
  })
  const revert = await service.revert(coord({}))
  assert.equal(revert.status, 409)
  assert.deepEqual([revert.code, revert.params], ['running', undefined])
  const undo = await service.undo(coord({}))
  assert.equal(undo.status, 409)
  assert.deepEqual([undo.code, undo.params], ['running-undo', undefined])
  assert.equal(summaryReads, 0)
})

test('撤销回退（正常）：恢复成回退前的样子，记录用掉；再撤销就没有这条记录了', async () => {
  const { workspace, service } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\n')
  await service.revert(coord({}))
  assert.deepEqual(await service.undo(coord({})), { ok: true, display: 'a.ts', description: '第 1–3 行这一处' })
  assert.equal(await readFile(file, 'utf8'), 'l1\nL2\nl3\n')
  const again = await service.undo(coord({}))
  assert.equal(again.status, 404)
  assert.equal(again.reason, 'no-record')
})

test('撤销回退（一处、后来在别处又加过行）：正向应用找得到回退时写回去的行就撤销，后来的行留着', async () => {
  const { workspace, service } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\n')
  await service.revert(coord({}))
  await writeFile(file, 'l1\nl2\nl3\n又改的\n')
  assert.deepEqual(await service.undo(coord({})), { ok: true, display: 'a.ts', description: '第 1–3 行这一处' })
  assert.equal(await readFile(file, 'utf8'), 'l1\nL2\nl3\n又改的\n')
})

test('撤销回退（一处、回退时写回去的行又被改过）：找不到那几行，拒绝，后来的改动留着', async () => {
  const { workspace, service } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\n')
  await service.revert(coord({}))
  await writeFile(file, 'l1\n改过的\nl3\n')
  const result = await service.undo(coord({}))
  assert.equal(result.status, 409)
  assert.equal(result.reason, 'undo-changed')
  assert.deepEqual([result.code, result.params], ['undo-lines-missing', { file: 'a.ts' }])
  assert.equal(await readFile(file, 'utf8'), 'l1\n改过的\nl3\n')
})

test('撤销回退（整个文件、回退后又改过）：整文件核对不过就拒绝，后来的改动留着', async () => {
  const { workspace, service } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\n')
  await service.revert(coord({ hunkIndex: null }))
  await writeFile(file, 'l1\nl2\nl3\n又改的\n')
  const result = await service.undo(coord({ hunkIndex: null }))
  assert.equal(result.status, 409)
  assert.equal(result.reason, 'undo-changed')
  assert.deepEqual([result.code, result.params], ['undo-modified', { file: 'a.ts' }])
  assert.equal(await readFile(file, 'utf8'), 'l1\nl2\nl3\n又改的\n')
})

test('同一文件先回退两处：撤销前一处不碰后一处，再撤销后一处，全部回到这一轮结束时', async () => {
  const diff = {
    kind: 'text', path: 'a.ts', display: 'a.ts', before: true, after: true, coarse: false,
    hunks: [
      { oldStart: 1, oldLines: 4, newStart: 1, newLines: 4, lines: [' l1', '-l2', '+L2', ' l3'] },
      { oldStart: 6, oldLines: 3, newStart: 6, newLines: 3, lines: [' l6', '-l7', '+L7', ' l8'] },
    ],
  }
  const { workspace, service } = await setup(summaryOf, { 0: diff })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\nl4\nl5\nl6\nL7\nl8\n')
  await service.revert(coord({ hunkIndex: 0 }))
  await service.revert(coord({ hunkIndex: 1 }))
  assert.equal(await readFile(file, 'utf8'), 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\n')
  // 撤销第一处：第二处的回退还在。
  assert.deepEqual(await service.undo(coord({ hunkIndex: 0 })), { ok: true, display: 'a.ts', description: '第 1–4 行这一处' })
  assert.equal(await readFile(file, 'utf8'), 'l1\nL2\nl3\nl4\nl5\nl6\nl7\nl8\n')
  // 再撤销第二处：回到这一轮结束时的样子。
  assert.deepEqual(await service.undo(coord({ hunkIndex: 1 })), { ok: true, display: 'a.ts', description: '第 6–8 行这一处' })
  assert.equal(await readFile(file, 'utf8'), 'l1\nL2\nl3\nl4\nl5\nl6\nL7\nl8\n')
})

test('本轮删除的文件回退这一处（整段补回）再撤销：文件又删掉，回到回退前的不在', async () => {
  const diff = {
    kind: 'text', path: 'gone.ts', display: 'gone.ts', before: true, after: false, coarse: false,
    hunks: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 0, lines: ['-x', '-y'] }],
  }
  const fixture = (cwd) => ({ turn: 3, cwd, files: [row('gone.ts', 'gone.ts', { added: 0, deleted: 2 })], total: 1, added: 0, deleted: 2 })
  const { workspace, service } = await setup(fixture, { 0: diff })
  const file = join(workspace, 'gone.ts')
  await rm(file, { force: true })
  await service.revert(coord({}))
  assert.equal(await readFile(file, 'utf8'), 'x\ny\n')
  assert.deepEqual(await service.undo(coord({})), { ok: true, display: 'gone.ts', description: '第 1–2 行这一处' })
  await assert.rejects(readFile(file, 'utf8'), /ENOENT/)
})

test('state：回答这一轮已回退的坐标，撤销以后少一条', async () => {
  const diff = {
    kind: 'text', path: 'a.ts', display: 'a.ts', before: true, after: true, coarse: false,
    hunks: [
      { oldStart: 1, oldLines: 4, newStart: 1, newLines: 4, lines: [' l1', '-l2', '+L2', ' l3'] },
      { oldStart: 6, oldLines: 3, newStart: 6, newLines: 3, lines: [' l6', '-l7', '+L7', ' l8'] },
    ],
  }
  const { workspace, service } = await setup(summaryOf, { 0: diff })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\nl4\nl5\nl6\nL7\nl8\n')
  assert.deepEqual(await service.state({ sessionId: 's1', seq: 3 }), { ok: true, reverts: [] })
  await service.revert(coord({ hunkIndex: 1 }))
  await service.revert(coord({ hunkIndex: 0 }))
  assert.deepEqual(await service.state({ sessionId: 's1', seq: 3 }), {
    ok: true,
    reverts: [
      { fileIndex: 0, hunkIndex: 0, display: 'a.ts', description: '第 1–4 行这一处', range: { start: 1, end: 4 } },
      { fileIndex: 0, hunkIndex: 1, display: 'a.ts', description: '第 6–8 行这一处', range: { start: 6, end: 8 } },
    ],
  })
  await service.undo(coord({ hunkIndex: 0 }))
  assert.deepEqual(await service.state({ sessionId: 's1', seq: 3 }), {
    ok: true,
    reverts: [{ fileIndex: 0, hunkIndex: 1, display: 'a.ts', description: '第 6–8 行这一处', range: { start: 6, end: 8 } }],
  })
})

test('从没有记录的空状态撤销回退：按没有这条记录回答', async () => {
  const { service } = await setup()
  const result = await service.undo(coord({}))
  assert.equal(result.status, 404)
  assert.deepEqual([result.code, result.params], ['no-record', undefined])
})

test('末行没有换行的文件：核对按行归一，回退写回补上换行，撤销回退原样回来', async () => {
  const { workspace, service } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3')
  await service.revert(coord({}))
  assert.equal(await readFile(file, 'utf8'), 'l1\nl2\nl3\n')
  await service.undo(coord({}))
  assert.equal(await readFile(file, 'utf8'), 'l1\nL2\nl3')
})

test('读文件失败：原因带上出错信息，不动文件', async () => {
  const { service } = await setup(summaryOf, { 0: EDIT_DIFF }, {
    io: {
      readFile: async () => { throw Object.assign(new Error('不许读'), { code: 'EACCES' }) },
      modeOf: async () => undefined,
      writeFile: async () => {},
      deleteFile: async () => {},
    },
  })
  const result = await service.revert(coord({}))
  assert.equal(result.status, 500)
  assert.equal(result.reason, 'read-failed')
  assert.deepEqual([result.code, result.params], ['read-failed', { file: 'a.ts', reason: '不许读' }])
})

test('写文件失败：回退失败，刚存的记录收走（撤销回退时不会撞上残记录）', async () => {
  const { workspace, service, store } = await setup(summaryOf, { 0: EDIT_DIFF }, {
    io: {
      readFile: async (path) => readFile(path, 'utf8'),
      modeOf: async () => undefined,
      writeFile: async () => { throw new Error('磁盘满了') },
      deleteFile: async () => {},
    },
  })
  await writeFile(join(workspace, 'a.ts'), 'l1\nL2\nl3\n')
  const result = await service.revert(coord({}))
  assert.equal(result.status, 500)
  assert.equal(result.reason, 'write-failed')
  assert.equal(await store.load(coord({})), undefined)
})

test('撤销回退恢复文件权限：模型新建的 0600 文件，回退整个文件删掉后撤销，内容和权限都照原样回来', async () => {
  const diff = {
    kind: 'text', path: 'b.md', display: 'b.md', before: false, after: true, coarse: false,
    hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 2, lines: ['+第一行', '+第二行'] }],
  }
  const { workspace, service } = await setup(
    (cwd) => ({ turn: 3, cwd, files: [row('b.md', 'b.md', { added: 2, deleted: 0 })] }), { 0: diff })
  const file = join(workspace, 'b.md')
  await writeFile(file, '第一行\n第二行\n')
  await chmod(file, 0o600)
  const reverted = await service.revert(coord({ fileIndex: 0, hunkIndex: null }))
  assert.equal(reverted.ok, true)
  // 这一轮新建的文件：回退整个文件是删掉它
  await assert.rejects(stat(file), /ENOENT/)
  const undone = await service.undo(coord({ fileIndex: 0, hunkIndex: null }))
  assert.equal(undone.ok, true)
  assert.equal(await readFile(file, 'utf8'), '第一行\n第二行\n')
  assert.equal((await stat(file)).mode & 0o777, 0o600)
})

test('撤销回退不动已有文件的权限：改内容不重设权限位', async () => {
  const { workspace, service } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\n')
  await chmod(file, 0o640)
  await service.revert(coord({}))
  await service.undo(coord({}))
  assert.equal(await readFile(file, 'utf8'), 'l1\nL2\nl3\n')
  assert.equal((await stat(file)).mode & 0o777, 0o640)
})

test('回退记录落盘期间被编辑，拒绝覆盖或删除', async () => {
  for (const added of [false, true]) {
    const diff = added ? { ...EDIT_DIFF, before: false, hunks: [{ newStart: 1, oldStart: 0, lines: ['+l1', '+L2', '+l3'] }] } : EDIT_DIFF
    const { service, workspace, store } = await setup(summaryOf, { 0: diff })
    const file = join(workspace, 'a.ts')
    await writeFile(file, 'l1\nL2\nl3\n')
    const save = store.save
    store.save = async record => { await save(record); await writeFile(file, 'newer') }
    const result = await service.revert(coord({ hunkIndex: null }))
    assert.equal(result.status, 409)
    assert.equal(await readFile(file, 'utf8'), 'newer')
    assert.deepEqual(await store.list('s1', 3), [])
  }
})

test('重复片段不允许同一坐标执行两次或跳过手改', async () => {
  for (const edit of [false, true]) {
    const { workspace, service } = await setup(summaryOf, { 0: EDIT_DIFF })
    const file = join(workspace, 'a.ts')
    const original = ['l1', edit ? 'user' : 'L2', 'l3', 'mid', 'l1', 'L2', 'l3', ''].join('\n')
    await writeFile(file, original)
    if (!edit) assert.ok((await service.revert(coord({}))).ok)
    assert.equal((await service.revert(coord({}))).status, 409)
    if (!edit) assert.ok((await service.undo(coord({}))).ok)
    assert.equal(await readFile(file, 'utf8'), original)
  }
})

test('轮次结束后出现非法 UTF-8，局部回退和撤销均保留原字节', async () => {
  const { workspace, service, store } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  for (const op of ['revert', 'undo']) {
    if (op === 'undo') {
      await writeFile(file, 'l1\nL2\nl3\n')
      assert.ok((await service.revert(coord())).ok)
    }
    const bytes = Buffer.concat([Buffer.from('l1\n' + (op === 'undo' ? 'l2' : 'L2') + '\nl3\n'), Buffer.of(255, 10)])
    await writeFile(file, bytes)
    assert.equal((await service[op](coord())).ok, false)
    assert.deepEqual(await readFile(file), bytes)
    assert.equal(Boolean(await store.load(coord())), op === 'undo')
  }
})

test('回退和撤销沿用当前权限而不受掩码影响', { skip: process.platform === 'win32' }, async () => {
  for (const whole of [true, false]) {
    const { service, workspace } = await setup(summaryOf, { 0: EDIT_DIFF })
    const file = join(workspace, 'a.ts'), item = coord({ hunkIndex: whole ? null : 0 })
    await writeFile(file, 'l1\nL2\nl3\n')
    await chmod(file, 0o755)
    const mask = process.umask(0o077)
    try { assert.ok((await service.revert(item)).ok) } finally { process.umask(mask) }
    assert.equal((await stat(file)).mode & 0o777, 0o755)
    if (!whole) await writeFile(file, 'add\nl1\nl2\nl3\n')
    await chmod(file, 0o600)
    assert.ok((await service.undo(item)).ok)
    assert.equal((await stat(file)).mode & 0o777, 0o600)
  }
})

test('记录写成后运行或取消阻止写回，撤销同样复核', async () => {
  for (const how of ['abort', 'running', 'undo']) {
    let running = false
    const ctl = new AbortController()
    const { workspace, store, service } = await setup(summaryOf, { 0: EDIT_DIFF }, { isRunning: () => running })
    const file = join(workspace, 'a.ts')
    await writeFile(file, 'l1\nL2\nl3\n')
    const save = store.save
    store.save = async r => { await save(r); if (how === 'abort') ctl.abort(); if (how === 'running') running = true }
    const result = await service.revert(coord(), ctl.signal)
    if (how === 'undo') {
      const load = store.load
      store.load = async c => { const item = await load(c); ctl.abort(); return item }
      assert.equal((await service.undo(coord(), ctl.signal)).ok, false)
      assert.equal(await readFile(file, 'utf8'), 'l1\nl2\nl3\n')
    } else {
      assert.equal(result.ok, false)
      assert.equal(await readFile(file, 'utf8'), 'l1\nL2\nl3\n')
      assert.equal(await store.load(coord()), undefined)
    }
  }
})

test('空文件和缺失路径不可互换', async () => {
  for (const after of [true, false]) {
    const diff = { ...EDIT_DIFF, after, hunks: [{ oldStart: 1, newStart: 1, lines: ['-old'] }] }
    const { service, workspace } = await setup(summaryOf, { 0: diff })
    const file = join(workspace, 'a.ts')
    if (!after) await writeFile(file, '')
    for (const hunkIndex of [0, null]) assert.equal((await service.revert(coord({ hunkIndex }))).status, 409)
    if (after) await assert.rejects(readFile(file), { code: 'ENOENT' })
    else assert.equal(await readFile(file, 'utf8'), '')
  }
})

test('存储竞争失败不删胜者的撤销记录', async () => {
  const { service, workspace, store } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\n')
  const save = store.save
  store.save = async record => {
    await save({ ...record, description: 'winner', operationId: 'winner' })
    return save(record)
  }
  assert.equal((await service.revert(coord())).ok, false)
  assert.equal((await store.load(coord()))?.description, 'winner')
  assert.equal(await readFile(file, 'utf8'), 'l1\nL2\nl3\n')
})

test('撤销写完后记录清理失败不允许再执行', async () => {
  const { service, workspace, store } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\n')
  assert.ok((await service.revert(coord())).ok)
  store.remove = async () => { throw new Error('cleanup') }
  const result = await service.undo(coord())
  assert.ok(result.ok)
  assert.ok(result.cleanupFailed)
  assert.deepEqual((await service.state(coord())).reverts, [])
  assert.equal(await store.load(coord()), undefined)
  assert.equal((await service.undo(coord())).status, 404)
  assert.equal(await readFile(file, 'utf8'), 'l1\nL2\nl3\n')
})

test('同目录较长文件名可回退和撤销', async () => {
  const name = 'x'.repeat(225)
  const { workspace, service } = await setup(cwd => ({ ...summaryOf(cwd), files: [row(name, name)] }), { 0: { ...EDIT_DIFF, path: name } })
  const file = join(workspace, name)
  await writeFile(file, 'l1\nL2\nl3\n')
  assert.equal((await service.revert(coord())).ok, true)
  assert.equal((await service.undo(coord())).ok, true)
  assert.equal(await readFile(file, 'utf8'), 'l1\nL2\nl3\n')
})

test('记录目录暂不可写时已撤销的坐标不再可执行，恢复权限后只补清理', { skip: process.getuid?.() === 0 }, async () => {
  const { service, workspace, store, records } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts'), dir = join(records, 's1')
  await writeFile(file, 'l1\nL2\nl3\n')
  assert.ok((await service.revert(coord())).ok)
  await chmod(dir, 0o500)
  try {
    const result = await service.undo(coord())
    assert.ok(result.ok && result.cleanupFailed)
    assert.deepEqual((await service.state(coord())).reverts, [])
    assert.equal(await createRevertStore(records).load(coord()), undefined)
    assert.equal((await service.undo(coord())).status, 404)
  } finally { await chmod(dir, 0o700) }
  assert.equal(await store.load(coord()), undefined)
  assert.equal(await createRevertStore(records).load(coord()), undefined)
  assert.equal(await readFile(file, 'utf8'), 'l1\nL2\nl3\n')
})

for (const edge of ['first', 'last']) {
  for (const op of ['revert', 'whole', 'undo']) test('原位置冲突不改另一处重复段 ' + edge + '/' + op, async () => {
    const first = edge === 'first', start = first ? 1 : 6
    const lines = first ? ['-old', '+new', ' a', ' b', ' c'] : [' a', ' b', ' c', '-old', '+new']
    const hunk = { oldStart: start, newStart: start, oldLines: 4, newLines: 4, lines }
    const { service, workspace } = await setup(summaryOf, { 0: { ...EDIT_DIFF, hunks: [hunk] } })
    const file = join(workspace, 'a.ts')
    const duplicate = op === 'undo' ? 'old' : 'new'
    const text = word => first ? [word, 'a','b','c','gap',duplicate,'a','b','c',''].join('\n')
      : ['a','b','c',duplicate,'gap','a','b','c',word,''].join('\n')
    if (op === 'undo') {
      await writeFile(file, text('new'))
      assert.ok((await service.revert(coord())).ok)
    }
    await writeFile(file, text('user'))
    const result = op === 'undo' ? await service.undo(coord()) : await service.revert(coord(op === 'whole' ? { hunkIndex: null } : {}))
    assert.equal(result.status, 409)
    assert.equal(await readFile(file, 'utf8'), text('user'))
  })
}

test('两层记录目录均不可写时不开始撤销，恢复后仅能执行一次', { skip: process.getuid?.() === 0 }, async () => {
  const { service, workspace, records } = await setup(summaryOf, { 0: EDIT_DIFF })
  const path = join(workspace, 'a.ts'), dir = join(records, 's1')
  await writeFile(path, 'l1\nL2\nl3\n')
  assert.ok((await service.revert(coord())).ok)
  await chmod(dir, 0o500)
  await chmod(records, 0o500)
  try {
    const result = await service.undo(coord())
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'write-failed')
    assert.equal(await readFile(path, 'utf8'), 'l1\nl2\nl3\n')
    assert.ok(await createRevertStore(records).load(coord()))
  } finally {
    await chmod(records, 0o700)
    await chmod(dir, 0o700)
  }
  assert.equal((await service.undo(coord())).ok, true)
  assert.equal(await readFile(path, 'utf8'), 'l1\nL2\nl3\n')
  assert.equal(await createRevertStore(records).load(coord()), undefined)
})

test('撤销写回后移除与改名同时失败，新实例仍不执行已用记录', async () => {
  const { service, workspace, store, records } = await setup(summaryOf, { 0: EDIT_DIFF })
  const path = join(workspace, 'a.ts')
  await writeFile(path, 'l1\nL2\nl3\n')
  assert.ok((await service.revert(coord())).ok)
  store.remove = store.retire = async () => { throw new Error('write failure') }
  assert.ok((await service.undo(coord())).cleanupFailed)
  assert.equal(await createRevertStore(records).load(coord()), undefined)
  assert.equal((await service.undo(coord())).status, 404)
  assert.equal(await readFile(path, 'utf8'), 'l1\nL2\nl3\n')
})

for (const changed of [false, true]) test('意外退出后核对撤销前后指纹 ' + changed, async () => {
  const { execFileSync } = await import('node:child_process')
  const { service, workspace, records } = await setup(summaryOf, { 0: EDIT_DIFF })
  const path = join(workspace, 'a.ts')
  await writeFile(path, 'l1\nL2\nl3\n')
  assert.ok((await service.revert(coord())).ok)
  const url = new URL('../lib/review/store.js', import.meta.url).href
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    const store = (await import(process.argv[1])).createRevertStore(process.argv[2])
    const record = await store.load(JSON.parse(process.argv[3]))
    await store.beginUndo(record, record.after, record.before)
    process.exit(0)
  `, url, records, JSON.stringify(coord())])
  if (changed) await writeFile(path, 'l1\nL2\nl3\n')
  const reopened = createRevertStore(records)
  assert.equal(Boolean(await reopened.load(coord())), !changed)
  assert.equal((await service.undo(coord())).ok, !changed)
  assert.equal(await readFile(path, 'utf8'), 'l1\nL2\nl3\n')
})

test('逐块回退拒绝把所见的普通差异换成全文粗差异或反向替换', async () => {
  const fine = EDIT_DIFF.hunks[0]
  const coarse = { ...fine, lines: ['-l1', '-l2', '-l3', '+l1', '+L2', '+l3'] }
  for (const wasCoarse of [true, false]) {
    const { service, workspace, store } = await setup(summaryOf, {
      0: { ...EDIT_DIFF, coarse: !wasCoarse, hunks: [wasCoarse ? fine : coarse] },
    })
    const file = join(workspace, 'a.ts')
    await writeFile(file, 'l1\nL2\nl3\n')
    const hunkDigest = reviewHunkDigest({ coarse: wasCoarse, hunks: [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: (wasCoarse ? coarse : fine).lines }] }, 0)
    const result = await service.revert(coord({ hunkDigest }))
    assert.equal(result.code, 'hunk-changed')
    assert.equal(await readFile(file, 'utf8'), 'l1\nL2\nl3\n')
    assert.deepEqual(await store.list('s1', 3), [])
  }
})

test('纯改名或权限变化不可按文本回退，空文件新增与删除仍可回退', async () => {
  for (const [before, after] of [[true, true], [false, true], [true, false]]) {
    const { service, workspace, store } = await setup(summaryOf, { 0: { ...EDIT_DIFF, before, after, hunks: [] } })
    const file = join(workspace, 'a.ts')
    if (after) await writeFile(file, before ? 'unchanged' : '')
    const result = await service.revert(coord({ hunkIndex: null }))
    if (before && after) {
      assert.equal(result.code, 'no-text-change')
      assert.equal(await readFile(file, 'utf8'), 'unchanged')
      assert.deepEqual(await store.list('s1', 3), [])
    } else {
      assert.equal(result.ok, true)
      if (before) assert.equal(await readFile(file, 'utf8'), '')
      else await assert.rejects(stat(file), { code: 'ENOENT' })
    }
  }
})
