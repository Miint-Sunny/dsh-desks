/** 改动审阅服务的测试：反向应用落到真文件、新建和删除的文件、整文件回退、冲突拒绝、运行中拒绝、越界下标、二进制和过大、撤销回退（正常、回退后又被改过、写失败收尾）。改动记录服务是假的，文件和回退记录用临时目录里的真文件。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmod, lstat, mkdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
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
 * @param {object} [over] 覆盖依赖（isRunning、io、summary）和回退记录目录（records）。
 */
async function setup(summaryOfFixture, diffOf, over = {}) {
  const workspace = await tempDir('dsh-workbench-ws-')
  const records = over.records ?? await tempDir('dsh-workbench-store-')
  const store = createRevertStore(records)
  const changes = {
    summary: over.summary ?? ((_sessionId, _seq) => summaryOfFixture?.(workspace)),
    diff: over.diff ?? (async (_sessionId, _seq, index) => diffOf[index]),
  }
  const service = createReviewService({
    changes, isRunning: over.isRunning ?? (() => false), store, io: over.io,
  })
  const session = { id: 's1' }
  service.onSessionEvent(session, { type: 'turn/start', time: Date.now() - 1, data: { turn: 3 } })
  const finish = () => service.onSessionEvent(session, { type: 'workspace/changes', seq: 3, time: Date.now(), data: { turn: 3 } })
  return { workspace, store, service, changes, records, finish }
}

const coord = (over) => ({ sessionId: 's1', seq: 3, fileIndex: 0, hunkIndex: 0, ...over })

function localGit(workspace) {
  return (args, input) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: workspace, input, encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: workspace, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: '' },
  }).trim()
}

async function dirtyRepo(workspace) {
  const git = localGit(workspace)
  git(['init', '-q', '--template='])
  const other = join(workspace, 'other')
  await writeFile(other, 'staged\n')
  git(['add', 'other'])
  await writeFile(other, 'unstaged\n')
  await writeFile(join(workspace, 'draft'), 'untracked\n')
  return git
}

// 用本地树对象表示轮次快照，无需提交或检出文件。
function snapshotOf(workspace, bytes, mode = '100644') {
  const git = localGit(workspace)
  git(['init', '--quiet', '--template='])
  const oid = git(['hash-object', '-w', '--stdin'], bytes)
  return { before: git(['mktree'], mode + ' blob ' + oid + '\ta.ts\n'), after: git(['mktree'], '') }
}

const deletedDiff = text => ({
  ...EDIT_DIFF, after: false,
  hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 0, lines: ['-' + text] }],
})

test('回退这一处（正常）：文件换回这一轮开始前的行，留了记录，返回指代说法', async () => {
  const { workspace, service, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\n')
  await finish()
  const result = await service.revert(coord({}))
  assert.deepEqual(result, { ok: true, display: 'a.ts', description: '第 1–3 行这一处' })
  assert.equal(await readFile(file, 'utf8'), 'l1\nl2\nl3\n')
})

test('数据目录是符号链接时回退，不误报原件仍保留', async () => {
  const records = join(await tempDir('dsh-workbench-link-'), 'records')
  await symlink(await tempDir('dsh-workbench-store-'), records)
  const { workspace, service, finish } = await setup(summaryOf, { 0: EDIT_DIFF }, { records })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\n')
  await finish()
  assert.deepEqual(await service.revert(coord({})), { ok: true, display: 'a.ts', description: '第 1–3 行这一处' })
  assert.equal(await readFile(file, 'utf8'), 'l1\nl2\nl3\n')
})

test('本轮之后在文件开头插行，即使原段仍然唯一也拒绝回退', async () => {
  const { workspace, service, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\n')
  await finish()
  await writeFile(file, 'x\nl1\nL2\nl3\n')
  assert.equal((await service.revert(coord())).status, 409)
  assert.equal(await readFile(file, 'utf8'), 'x\nl1\nL2\nl3\n')
})

test('回退这一处（冲突）：那几行和这一轮结束时不一样就拒绝，文件不动，不留记录', async () => {
  const { workspace, service, store, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\n')
  await finish()
  await writeFile(file, 'l1\n改过的\nl3\n')
  const result = await service.revert(coord({}))
  assert.equal(result.ok, false)
  assert.equal(result.status, 409)
  assert.equal(result.reason, 'conflict')
  assert.deepEqual([result.code, result.params], ['conflict-changed-file', { file: 'a.ts' }])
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
  const { workspace, service, finish } = await setup(summaryOf, { 0: diff })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\nl4\nl5\nl6\nL7\nl8\n')
  await finish()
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
  const { workspace, service, finish } = await setup(fixture, { 0: diff })
  const file = join(workspace, 'new.ts')
  await writeFile(file, 'a\nb\nc\n')
  await finish()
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
  const { workspace, service, finish } = await setup(fixture, { 0: diff })
  const file = join(workspace, 'new.ts')
  await writeFile(file, 'a\nb\nc\n')
  await finish()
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
  const { workspace, service, finish } = await setup(fixture, { 0: diff })
  const file = join(workspace, 'gone.ts')
  await rm(file, { force: true })
  await finish()
  assert.deepEqual(await service.revert(coord({ hunkIndex: null })), { ok: true, checkRestoredFile: true, display: 'gone.ts', description: '整个文件' })
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600)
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
  const { workspace, service, finish } = await setup(fixture, { 0: diff })
  await finish()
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
  const { workspace, service, finish } = await setup(summaryOf, { 0: diff })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'n1\nn2\nn3\n')
  await finish()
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
  const { workspace, service, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\n')
  await finish()
  await service.revert(coord({}))
  assert.deepEqual(await service.undo(coord({})), { ok: true, display: 'a.ts', description: '第 1–3 行这一处' })
  assert.equal(await readFile(file, 'utf8'), 'l1\nL2\nl3\n')
  const again = await service.undo(coord({}))
  assert.equal(again.status, 404)
  assert.equal(again.reason, 'no-record')
})

test('撤销前在改动块外加行也会拒绝，保留后来的改动', async () => {
  const { workspace, service, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\n')
  await finish()
  await service.revert(coord({}))
  await writeFile(file, 'l1\nl2\nl3\n又改的\n')
  assert.equal((await service.undo(coord())).code, 'undo-modified')
  assert.equal(await readFile(file, 'utf8'), 'l1\nl2\nl3\n又改的\n')
})

test('撤销回退（一处、回退时写回去的行又被改过）：找不到那几行，拒绝，后来的改动留着', async () => {
  const { workspace, service, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\n')
  await finish()
  await service.revert(coord({}))
  await writeFile(file, 'l1\n改过的\nl3\n')
  const result = await service.undo(coord({}))
  assert.equal(result.status, 409)
  assert.equal(result.reason, 'undo-changed')
  assert.deepEqual([result.code, result.params], ['undo-modified', { file: 'a.ts' }])
  assert.equal(await readFile(file, 'utf8'), 'l1\n改过的\nl3\n')
})

test('撤销回退（整个文件、回退后又改过）：整文件核对不过就拒绝，后来的改动留着', async () => {
  const { workspace, service, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\n')
  await finish()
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
  const { workspace, service, finish } = await setup(summaryOf, { 0: diff })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\nl4\nl5\nl6\nL7\nl8\n')
  await finish()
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

test('逐处回退后再回退整个文件，撤销整文件时保留先前的回退', async () => {
  const hunks = [1, 3].map(newStart => ({ newStart, oldStart: newStart, oldLines: 1, newLines: 1, lines: ['-old', '+new'] }))
  const { workspace, service, finish } = await setup(summaryOf, { 0: { ...EDIT_DIFF, hunks } })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'new\ngap\nnew')
  await finish()
  const part = coord({ hunkIndex: 1 }), whole = coord({ hunkIndex: null })
  assert.ok((await service.revert(part)).ok)
  assert.ok((await service.revert(whole)).ok)
  assert.equal(await readFile(file, 'utf8'), 'old\ngap\nold\n')
  assert.equal((await service.undo(part)).status, 409)
  assert.ok((await service.undo(whole)).ok)
  assert.equal(await readFile(file, 'utf8'), 'new\ngap\nold\n')
  assert.ok((await service.undo(part)).ok)
  assert.equal(await readFile(file, 'utf8'), 'new\ngap\nnew')
})

test('逐处恢复的文件不能再次按整文件恢复，原始字节仍可撤销', async () => {
  const bytes = Buffer.from('no newline')
  const { workspace, service, changes, finish } = await setup(summaryOf, { 0: deletedDiff(bytes.toString('utf8').trimEnd()) })
  await dirtyRepo(workspace)
  const snapshot = snapshotOf(workspace, bytes)
  changes.summary = () => ({ ...summaryOf(workspace), snapshot })
  await finish()
  assert.ok((await service.revert(coord())).ok)
  assert.equal((await service.revert(coord({ hunkIndex: null }))).status, 409)
  assert.deepEqual(await readFile(join(workspace, 'a.ts')), bytes)
  assert.ok((await service.undo(coord())).ok)
  await assert.rejects(stat(join(workspace, 'a.ts')), { code: 'ENOENT' })
})

test('新文件逐处回退后再整文件回退，撤销时恢复原权限', { skip: process.platform === 'win32' }, async () => {
  const diff = { ...EDIT_DIFF, before: false, hunks: [{ oldStart: 1, newStart: 1, lines: ['+private'] }] }
  const { workspace, service, finish } = await setup(summaryOf, { 0: diff })
  const path = join(workspace, 'a.ts')
  await writeFile(path, 'private\n', { mode: 0o600 })
  await finish()
  const whole = coord({ hunkIndex: null })
  assert.ok((await service.revert(coord())).ok)
  assert.ok((await service.revert(whole)).ok)
  await assert.rejects(stat(path), { code: 'ENOENT' })
  assert.ok((await service.undo(whole)).ok)
  assert.equal(await readFile(path, 'utf8'), '')
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  assert.ok((await service.undo(coord())).ok)
  assert.equal(await readFile(path, 'utf8'), 'private\n')
  assert.equal((await stat(path)).mode & 0o777, 0o600)
})

test('本轮删除的文件回退这一处（整段补回）再撤销：文件又删掉，回到回退前的不在', async () => {
  const diff = {
    kind: 'text', path: 'gone.ts', display: 'gone.ts', before: true, after: false, coarse: false,
    hunks: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 0, lines: ['-x', '-y'] }],
  }
  const fixture = (cwd) => ({ turn: 3, cwd, files: [row('gone.ts', 'gone.ts', { added: 0, deleted: 2 })], total: 1, added: 0, deleted: 2 })
  const { workspace, service, finish } = await setup(fixture, { 0: diff })
  const file = join(workspace, 'gone.ts')
  await rm(file, { force: true })
  await finish()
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
  const { workspace, service, finish } = await setup(summaryOf, { 0: diff })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\nl4\nl5\nl6\nL7\nl8\n')
  assert.deepEqual(await service.state({ sessionId: 's1', seq: 3 }), { ok: true, reverts: [] })
  await finish()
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
  const { workspace, service, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3')
  await finish()
  await service.revert(coord({}))
  assert.equal(await readFile(file, 'utf8'), 'l1\nl2\nl3\n')
  await service.undo(coord({}))
  assert.equal(await readFile(file, 'utf8'), 'l1\nL2\nl3')
})

for (const hunkIndex of [0, null]) {
  test('快照与工作区的统一换行不同，回退和撤销保留工作区换行 ' + hunkIndex, async () => {
    for (const eol of ['\r\n', '\n']) {
      const suffix = eol === '\n' ? '\r' : ''
      const hunk = { ...EDIT_DIFF.hunks[0], oldStart: 2, newStart: 2, lines: EDIT_DIFF.hunks[0].lines.map(line => line + suffix) }
      const diff = { ...EDIT_DIFF, hunks: [hunk] }
      const { workspace, service, store, finish } = await setup(summaryOf, { 0: diff })
      const path = join(workspace, 'a.ts')
      const item = coord({ hunkIndex, hunkDigest: reviewHunkDigest(diff, hunkIndex) })
      const text = middle => ['prefix', 'l1', middle, 'l3', 'tail', ''].join(eol)
      await writeFile(path, text('L2'))
      await finish()
      assert.ok((await service.revert(item)).ok)
      assert.equal(await readFile(path, 'utf8'), text('l2'))
      if (hunkIndex !== null) assert.deepEqual((await store.load(item)).hunk, hunk)
      assert.ok((await service.undo(item)).ok)
      assert.equal(await readFile(path, 'utf8'), text('L2'))
    }
  })

  test('改动块外混用换行或含单独的回车符时，回退和撤销都不写文件 ' + hunkIndex, async () => {
    const { workspace, service, store, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
    const path = join(workspace, 'a.ts')
    const item = coord({ hunkIndex })
    await writeFile(path, 'l1\nL2\nl3\n')
    await finish()
    for (const op of ['revert', 'undo']) {
      if (op === 'undo') {
        await writeFile(path, 'l1\nL2\nl3\n')
        assert.ok((await service.revert(item)).ok)
      }
      for (const tail of ['tail\r\n', 'tail\rmore\n', 'tail\r\r\n']) {
        const text = (op === 'undo' ? 'l1\nl2\nl3\n' : 'l1\nL2\nl3\n') + tail
        await writeFile(path, text)
        const result = await service[op](item)
        assert.equal(result.code, 'mixed-endings')
        assert.equal(await readFile(path, 'utf8'), text)
        assert.equal(Boolean(await store.load(item)), op === 'undo')
      }
    }
  })
}

test('旧侧或其他改动块混用换行时不写回部分结果', async () => {
  for (const hunks of [
    [{ ...EDIT_DIFF.hunks[0], lines: [' l1', '-l2\r', '+L2', ' l3'] }],
    [...EDIT_DIFF.hunks, { oldStart: 5, newStart: 5, lines: ['-old\r', '+new\r'] }],
  ]) {
    const { workspace, service, finish } = await setup(summaryOf, { 0: { ...EDIT_DIFF, hunks } })
    const path = join(workspace, 'a.ts')
    const text = 'l1\nL2\nl3\nother\nnew\n'
    await writeFile(path, text)
    await finish()
    for (const hunkIndex of [0, null]) assert.equal((await service.revert(coord({ hunkIndex }))).code, 'mixed-endings')
    assert.equal(await readFile(path, 'utf8'), text)
  }
})

test('统一换行后仍逐字核对正文，保留末行原状和真正的内容冲突', async () => {
  const { workspace, service, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
  const path = join(workspace, 'a.ts')
  await writeFile(path, 'l1\r\nL2\r\nl3')
  await finish()
  await writeFile(path, 'l1\r\nL2 \r\nl3')
  assert.equal((await service.revert(coord())).code, 'conflict-changed-file')
  await writeFile(path, 'l1\r\nL2\r\nl3')
  assert.ok((await service.revert(coord())).ok)
  assert.equal(await readFile(path, 'utf8'), 'l1\r\nl2\r\nl3\r\n')
  assert.ok((await service.undo(coord())).ok)
  assert.equal(await readFile(path, 'utf8'), 'l1\r\nL2\r\nl3')
})

test('回退后只更换换行符也拒绝撤销', async () => {
  for (const hunkIndex of [0, null]) {
    const { workspace, service, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
    const path = join(workspace, 'a.ts')
    const item = coord({ hunkIndex })
    await writeFile(path, 'l1\nL2\nl3')
    await finish()
    assert.ok((await service.revert(item)).ok)
    await writeFile(path, 'l1\r\nl2\r\nl3\r\n')
    assert.equal((await service.undo(item)).code, 'undo-modified')
    assert.equal(await readFile(path, 'utf8'), 'l1\r\nl2\r\nl3\r\n')
  }
})

test('按轮次回退新建或删除的 CRLF 文件，撤销后恢复原状态', async () => {
  for (const created of [true, false]) {
    const diff = created
      ? { ...EDIT_DIFF, before: false, hunks: [{ oldStart: 1, newStart: 1, lines: ['+only'] }] }
      : deletedDiff('only\r')
    const { workspace, service, finish } = await setup(summaryOf, { 0: diff })
    const path = join(workspace, 'a.ts')
    const item = coord({ hunkIndex: null })
    if (created) await writeFile(path, 'only\r\n')
    await finish()
    assert.ok((await service.revert(item)).ok)
    if (created) await assert.rejects(stat(path), { code: 'ENOENT' })
    else assert.equal(await readFile(path, 'utf8'), 'only\r\n')
    assert.ok((await service.undo(item)).ok)
    if (created) assert.equal(await readFile(path, 'utf8'), 'only\r\n')
    else await assert.rejects(stat(path), { code: 'ENOENT' })
  }
})

test('Git 另有内容转换时不把快照当作只改了换行的原文', async () => {
  for (const filter of ['filter=custom', 'working-tree-encoding=UTF-16', 'ident']) {
    const { workspace, service, changes, store, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
    const snapshot = snapshotOf(workspace, 'l1\nl2\nl3\n')
    const path = join(workspace, 'a.ts')
    await writeFile(join(workspace, '.gitattributes'), '*.ts text eol=crlf ' + filter + '\n')
    const current = 'l1\r\nL2\r\nl3\r\n'
    await writeFile(path, current)
    await finish()
    for (const source of [snapshot, undefined]) {
      changes.summary = () => ({ ...summaryOf(workspace), snapshot: source })
      assert.equal((await service.revert(coord())).code, 'content-filter')
      assert.equal(await readFile(path, 'utf8'), current)
      assert.equal(await store.load(coord()), undefined)
    }
    changes.summary = () => ({ ...summaryOf(workspace), snapshot })
    await writeFile(join(workspace, '.gitattributes'), '*.ts text eol=crlf\n')
    assert.ok((await service.revert(coord())).ok)
    assert.equal(await readFile(path, 'utf8'), 'l1\r\nl2\r\nl3\r\n')
  }
})

for (const attr of ['working-tree-encoding=ISO-8859-1', 'filter=upper', 'ident']) {
  test('换行相同时也核对修改和删除文件的 Git 属性 ' + attr, async () => {
    const old = attr === 'ident' ? '$Id$' : attr === 'filter=upper' ? 'DRAFT' : 'é'
    for (const after of [true, false]) {
      const diff = deletedDiff(old)
      if (after) {
        diff.after = true
        diff.hunks[0].newLines = 1
        diff.hunks[0].lines.push('+OK')
      }
      const { workspace, service, changes, store, finish } = await setup(summaryOf, { 0: diff })
      const file = join(workspace, 'a.ts')
      const snapshot = snapshotOf(workspace, old + '\n')
      changes.summary = () => ({ ...summaryOf(workspace), snapshot })
      await writeFile(join(workspace, '.gitattributes'), '*.ts ' + attr + '\n')
      if (after) await writeFile(file, 'OK\n')
      await finish()
      for (const hunkIndex of [0, null]) {
        assert.equal((await service.revert(coord({ hunkIndex }))).code, 'content-filter')
        if (after) assert.deepEqual(await readFile(file), Buffer.from('OK\n'))
        else await assert.rejects(stat(file), { code: 'ENOENT' })
        assert.equal(await store.load(coord({ hunkIndex })), undefined)
      }
    }
  })
}

test('回退后新增过滤器并编辑文件时保留改动，恢复后可按记录原样撤销', async () => {
  const { workspace, service, changes, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  const snapshot = snapshotOf(workspace, 'l1\nl2\nl3\n')
  changes.summary = () => ({ ...summaryOf(workspace), snapshot })
  await writeFile(file, 'l1\nL2\nl3\n')
  await finish()
  assert.ok((await service.revert(coord())).ok)
  await writeFile(join(workspace, '.gitattributes'), '*.ts filter=upper\n')
  await writeFile(file, 'l1\nl2\nl3\nmore\n')
  assert.equal((await service.undo(coord())).code, 'undo-modified')
  assert.equal(await readFile(file, 'utf8'), 'l1\nl2\nl3\nmore\n')
  await writeFile(file, 'l1\nl2\nl3\n')
  assert.ok((await service.undo(coord())).ok)
  assert.equal(await readFile(file, 'utf8'), 'l1\nL2\nl3\n')
})

test('工作区已移除过滤器时仍核对旧树属性', async () => {
  const { workspace, service, changes, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
  const snapshot = snapshotOf(workspace, 'l1\nl2\nl3\n')
  const file = join(workspace, 'a.ts')
  const git = localGit(workspace)
  await writeFile(file, 'l1\nl2\nl3\n')
  await writeFile(join(workspace, '.gitattributes'), '*.ts filter=upper\n')
  git(['add', '-A'])
  snapshot.before = git(['write-tree'])
  changes.summary = () => ({ ...summaryOf(workspace), snapshot })
  await writeFile(join(workspace, '.gitattributes'), '*.ts -filter\n')
  await writeFile(file, 'l1\nL2\nl3\n')
  await finish()
  assert.equal((await service.revert(coord())).code, 'content-filter')
  assert.equal(await readFile(file, 'utf8'), 'l1\nL2\nl3\n')
})

test('本轮修改了适用的属性文件时，旧树不可读就保留文件', async () => {
  for (const rule of ['.gitattributes', 'src/.gitattributes', 'src2/.gitattributes']) {
    const path = 'src/sub/a.ts'
    const { workspace, service, changes, finish, store } = await setup(summaryOf, { 0: { ...EDIT_DIFF, path } })
    const git = await dirtyRepo(workspace)
    await mkdir(join(workspace, 'src/sub'), { recursive: true })
    await mkdir(join(workspace, 'src2'))
    await writeFile(join(workspace, rule), '*.ts ident\n')
    git(['add', rule])
    await writeFile(join(workspace, rule), '# removed\n')
    const file = join(workspace, path)
    const text = 'l1\nL2\nl3\n'
    await writeFile(file, text)
    const snapshot = { before: '1'.repeat(40), after: '2'.repeat(40) }
    changes.summary = () => ({ cwd: workspace, turn: 3, snapshot, files: [row(path, path), row(rule, rule)] })
    await finish()
    for (const hunkIndex of [null, 0]) {
      const key = coord({ hunkIndex })
      const result = await service.revert(key)
      if (rule.startsWith('src2/')) {
        assert.ok(result.ok)
        assert.equal(await readFile(file, 'utf8'), 'l1\nl2\nl3\n')
        assert.ok((await service.undo(key)).ok)
      } else {
        assert.equal(result.code, 'content-filter')
        assert.equal(await store.load(key), undefined)
      }
      assert.equal(await readFile(file, 'utf8'), text)
    }
  }
})

test('换行不同且无法核对仓库属性时不写回，只有旧树不可见时仍可比较', async () => {
  const { workspace, service, changes, store, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
  const path = join(workspace, 'a.ts')
  const current = 'l1\r\nL2\r\nl3\r\n'
  const snapshot = { before: '1'.repeat(40), after: '2'.repeat(40) }
  changes.summary = () => ({ ...summaryOf(workspace), snapshot })
  await writeFile(path, current)
  await finish()
  assert.equal((await service.revert(coord())).code, 'content-filter')
  assert.equal(await store.load(coord()), undefined)
  assert.equal(await readFile(path, 'utf8'), current)
  // 建立仓库后须重新记录轮末目录，避免把新仓库当作原来的目录。
  snapshotOf(workspace, 'unrelated')
  await writeFile(join(workspace, '.gitattributes'), '*.ts text eol=crlf\n')
  await service.onSessionEvent({ id: 's1' }, { type: 'workspace/changes', seq: 4, time: Date.now(), data: { turn: 3 } })
  assert.ok((await service.revert(coord({ seq: 4 }))).ok)
  assert.equal(await readFile(path, 'utf8'), 'l1\r\nl2\r\nl3\r\n')
})

test('读文件失败：原因带上出错信息，不动文件', async () => {
  const { service, workspace, store } = await setup(summaryOf, { 0: EDIT_DIFF }, {
    io: {
      readFile: async () => { throw Object.assign(new Error('不许读'), { code: 'EACCES' }) },
      modeOf: async () => undefined,
      writeFile: async () => {},
      deleteFile: async () => {},
    },
  })
  await writeFile(join(workspace, 'a.ts'), 'l1\nL2\nl3\n')
  const recorder = createReviewService({ changes: { summary: () => summaryOf(workspace) }, store, isRunning: () => false })
  await recorder.onSessionEvent({ id: 's1' }, { type: 'workspace/changes', seq: 3, time: Date.now(), data: { turn: 3 } })
  const result = await service.revert(coord({}))
  assert.equal(result.status, 500)
  assert.equal(result.reason, 'read-failed')
  assert.deepEqual([result.code, result.params], ['read-failed', { file: 'a.ts', reason: '不许读' }])
})

test('写文件失败：回退失败，刚存的记录收走（撤销回退时不会撞上残记录）', async () => {
  const { workspace, service, store, finish } = await setup(summaryOf, { 0: EDIT_DIFF }, {
    io: {
      readFile: async (path) => readFile(path, 'utf8'),
      modeOf: async () => undefined,
      writeFile: async () => { throw new Error('磁盘满了') },
      deleteFile: async () => {},
    },
  })
  await writeFile(join(workspace, 'a.ts'), 'l1\nL2\nl3\n')
  await finish()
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
  const { workspace, service, finish } = await setup(
    (cwd) => ({ turn: 3, cwd, files: [row('b.md', 'b.md', { added: 2, deleted: 0 })] }), { 0: diff })
  const file = join(workspace, 'b.md')
  await writeFile(file, '第一行\n第二行\n')
  await chmod(file, 0o600)
  await finish()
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
  const { workspace, service, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\n')
  await chmod(file, 0o640)
  await finish()
  await service.revert(coord({}))
  await service.undo(coord({}))
  assert.equal(await readFile(file, 'utf8'), 'l1\nL2\nl3\n')
  assert.equal((await stat(file)).mode & 0o777, 0o640)
})

test('回退记录落盘期间被编辑，拒绝覆盖或删除', async () => {
  for (const added of [false, true]) {
    const diff = added ? { ...EDIT_DIFF, before: false, hunks: [{ newStart: 1, oldStart: 0, lines: ['+l1', '+L2', '+l3'] }] } : EDIT_DIFF
    const { service, workspace, store, finish } = await setup(summaryOf, { 0: diff })
    const file = join(workspace, 'a.ts')
    await writeFile(file, 'l1\nL2\nl3\n')
    const save = store.save
    store.save = async record => { await save(record); await writeFile(file, 'newer') }
    await finish()
    const result = await service.revert(coord({ hunkIndex: null }))
    assert.equal(result.status, 409)
    assert.equal(await readFile(file, 'utf8'), 'newer')
    assert.deepEqual(await store.list('s1', 3), [])
  }
})

test('重复片段不允许同一坐标执行两次或跳过手改', async () => {
  for (const edit of [false, true]) {
    const { workspace, service, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
    const file = join(workspace, 'a.ts')
    const original = ['l1', edit ? 'user' : 'L2', 'l3', 'mid', 'l1', 'L2', 'l3', ''].join('\n')
    await writeFile(file, original.replace('user', 'L2'))
    await finish()
    await writeFile(file, original)
    if (!edit) {
      assert.ok((await service.revert(coord({}))).ok)
    }
    assert.equal((await service.revert(coord({}))).status, 409)
    if (!edit) assert.ok((await service.undo(coord({}))).ok)
    assert.equal(await readFile(file, 'utf8'), original)
  }
})

const gbk = Buffer.from('d6d0cec40a', 'hex')
for (const hunkIndex of [0, null]) {
  test('旧文本含替换字符且无法核对原始字节时，拒绝写回 ' + hunkIndex, async () => {
    for (const after of [false, true]) {
      const diff = deletedDiff(gbk.toString('utf8').trimEnd())
      if (after) {
        diff.after = true
        diff.hunks[0].newLines = 1
        diff.hunks[0].lines.push('+current')
      }
      const { workspace, service, store, finish } = await setup(summaryOf, { 0: diff })
      const path = join(workspace, 'a.ts')
      if (after) await writeFile(path, 'current\n')
      await finish()
      const result = await service.revert(coord({ hunkIndex }))
      assert.equal(result.code, 'unknown-encoding')
      if (after) assert.equal(await readFile(path, 'utf8'), 'current\n')
      else await assert.rejects(stat(path), { code: 'ENOENT' })
      assert.deepEqual(await store.list('s1', 3), [])
    }
  })

  test('按快照原字节恢复删除的文件，重开记录后仍可撤销 ' + hunkIndex, async () => {
    for (const bytes of [gbk, Buffer.from('literal \ufffd'), Buffer.from('no newline')]) {
      const diff = deletedDiff(bytes.toString('utf8').trimEnd())
      const { workspace, service, changes, records, finish } = await setup(summaryOf, { 0: diff })
      const snapshot = snapshotOf(workspace, bytes)
      changes.summary = () => ({ ...summaryOf(workspace), snapshot })
      const path = join(workspace, 'a.ts')
      const item = coord({ hunkIndex })
      await finish()
      assert.equal((await service.revert(item)).ok, true)
      assert.deepEqual(await readFile(path), bytes)
      const store = createRevertStore(records)
      const reopened = createReviewService({ store, changes: {}, isRunning: () => false })
      if (bytes === gbk) {
        await writeFile(path, Buffer.from('d0d6c4ce0a', 'hex'))
        assert.equal((await reopened.undo(item)).ok, false)
        assert.ok(await store.load(item))
        await writeFile(path, bytes)
      }
      assert.equal((await reopened.undo(item)).ok, true)
      await assert.rejects(stat(path), { code: 'ENOENT' })
      assert.equal(await store.load(item), undefined)
    }
  })
}

for (const eol of ['crlf', 'lf']) {
  test('恢复删除的文件时沿用旧树执行位和指定换行 ' + eol, async () => {
    const diff = deletedDiff('first')
    diff.hunks[0].oldLines++
    diff.hunks[0].lines.push('-last')
    const { workspace, service, changes, store, finish } = await setup(summaryOf, { 0: diff })
    const mode = eol === 'crlf' ? '100644' : '100755'
    const snapshot = snapshotOf(workspace, 'first\nlast', mode)
    changes.summary = () => ({ ...summaryOf(workspace), snapshot })
    const file = join(workspace, 'a.ts')
    await writeFile(join(workspace, '.gitattributes'), '*.ts text eol=' + eol + '\n')
    await finish()
    for (const hunkIndex of [null, 0]) {
      const key = coord({ hunkIndex })
      const result = await service.revert(key)
      assert.ok(result.ok)
      assert.deepEqual(await readFile(file), Buffer.from(eol === 'crlf' ? 'first\r\nlast' : 'first\nlast'))
      if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, mode === '100755' ? 0o700 : 0o600)
      assert.equal(result.checkRestoredFile, true)
      assert.ok((await service.undo(key)).ok)
      await assert.rejects(stat(file), { code: 'ENOENT' })
      assert.equal(await store.load(key), undefined)
    }
  })
}

test('旧树不可读时在有未提交改动和未跟踪文件的仓库中恢复已删除文件', async () => {
  const cases = [
    { path: 'test/orders.test.js', head: 'committed' },
    { path: 'staged.ts', head: 'original', index: 'staged' },
    { path: 'head.ts', head: 'from head', index: 'a longer staged version', live: 'from head', expected: 'from head' },
    { path: 'changed.ts', head: 'one\nold\n', live: 'one\nnew' },
    { path: 'notes/1.md', live: 'two\nlines\n' },
    { path: 'notes/2.md', live: 'more\nnotes' },
    { path: 'untracked-empty', live: '' },
    { path: 'empty-line', live: '\n', code: 'unknown-type' },
    { path: 'untracked-single', live: 'one', code: 'unknown-type' },
    { path: 'changed-single', head: 'before', live: 'edited', code: 'unknown-type' },
    { path: 'script', head: '#!/bin/sh\nexit 0', executable: true },
    { path: 'new-script', index: '#!/bin/sh\nexit 1', executable: true },
    { path: 'lines.ini', live: 'first\nlast\n', expected: 'first\r\nlast\r\n' },
    { path: 'filter.ts', live: 'one\ntwo\n', code: 'content-filter' },
    { path: 'encoding.ts', live: 'one\ntwo\n', code: 'content-filter' },
    { path: 'lossy.ts', live: 'bad\n\ufffd\n', code: 'unknown-encoding' },
    { path: 'link', head: 'real', link: 'head', code: 'was-symlink' },
    { path: 'link-in-head', head: 'real', link: 'head', index: 'one\ntwo\n', code: 'was-symlink' },
    { path: 'link-in-index', head: 'real', link: 'index', index: 'real', code: 'was-symlink' },
  ]
  const diffs = []
  const { workspace, service, store, changes, finish } = await setup(summaryOf, diffs)
  const git = await dirtyRepo(workspace)
  const file = name => join(workspace, name)
  for (const dir of ['test', 'notes']) await mkdir(file(dir))
  await writeFile(file('.gitattributes'), 'lines.ini text eol=crlf\nfilter.ts filter=custom\nencoding.ts working-tree-encoding=ISO-8859-1\n')
  git(['add', '.gitattributes'])
  for (const phase of ['head', 'index', 'live']) {
    for (const item of cases) {
      if (item[phase] === undefined) continue
      const path = file(item.path)
      await rm(path, { force: true })
      if (item.link === phase) await symlink(item[phase], path)
      else await writeFile(path, item[phase], { mode: item.executable ? 0o755 : 0o600 })
      if (phase !== 'live') git(['add', '--', item.path])
    }
    if (phase === 'head') git(['-c', 'user.name=Fixture', '-c', 'user.email=test@example.com', 'commit', '-qm', 'fixture'])
  }
  const status = git(['status', '--porcelain'])
  assert.match(status, /M other/)
  assert.match(status, /\?\? draft/)
  const staged = git(['ls-files', '--stage'])
  for (const item of cases) {
    const text = item.live ?? item.index ?? item.head
    const rows = text === '' ? [] : text.replace(/\n$/, '').split('\n')
    diffs.push({ ...deletedDiff(''), path: item.path, hunks: rows.length ? [{
      oldStart: 1, oldLines: rows.length, newStart: 1, newLines: 0, lines: rows.map(line => '-' + line),
    }] : [] })
    item.expected ??= item.live === undefined || !rows.length ? text : rows.join('\n') + '\n'
    await rm(file(item.path))
  }
  await rm(file('notes'), { recursive: true })
  const snapshot = { before: '1'.repeat(40), after: '2'.repeat(40) }
  changes.summary = () => ({ cwd: workspace, turn: 3, snapshot, files: cases.map(({ path }) => row(path, path)) })
  await finish()
  for (const [fileIndex, item] of cases.entries()) {
    const path = file(item.path)
    for (const hunkIndex of diffs[fileIndex].hunks.length ? [null, 0] : [null]) {
      const key = coord({ fileIndex, hunkIndex })
      const result = await service.revert(key)
      if (item.code) {
        assert.equal(result.code, item.code, item.path + ': ' + JSON.stringify(result))
        assert.equal(await store.load(key), undefined)
      } else {
        assert.ok(result.ok && result.checkRestoredFile, item.path + ': ' + JSON.stringify(result))
        assert.deepEqual(await readFile(path), Buffer.from(item.expected), item.path)
        if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, item.executable ? 0o700 : 0o600)
        assert.ok((await service.undo(key)).ok)
      }
      await assert.rejects(lstat(path), { code: 'ENOENT' })
    }
  }
  assert.equal(git(['ls-files', '--stage']), staged)
  assert.equal(await readFile(file('draft'), 'utf8'), 'untracked\n')
  assert.equal(await readFile(file('other'), 'utf8'), 'unstaged\n')
})

test('轮初快照可读却没有对应路径时，不用其他版本补出已删除文件', async () => {
  const { workspace, service, changes, finish } = await setup(summaryOf, { 0: deletedDiff('candidate') })
  const git = await dirtyRepo(workspace)
  const snapshot = { before: git(['write-tree']) }
  await writeFile(join(workspace, 'a.ts'), 'candidate\n')
  git(['add', 'a.ts'])
  await rm(join(workspace, 'a.ts'))
  changes.summary = () => ({ ...summaryOf(workspace), snapshot })
  await finish()
  const result = await service.revert(coord({ hunkIndex: null }))
  assert.equal(result.ok, false)
  await assert.rejects(stat(join(workspace, 'a.ts')), { code: 'ENOENT' })
})

test('轮初快照不可读时，不能用解码后相同的替换字符确认原始字节', async () => {
  const bytes = Buffer.from([0xff, 0xfe, 10])
  const diff = deletedDiff(bytes.toString('utf8').trimEnd())
  const { workspace, service, changes, finish } = await setup(summaryOf, { 0: diff })
  const git = await dirtyRepo(workspace)
  await writeFile(join(workspace, 'a.ts'), Buffer.from([0xfe, 0xff, 10]))
  git(['add', 'a.ts'])
  await rm(join(workspace, 'a.ts'))
  changes.summary = () => ({ ...summaryOf(workspace), snapshot: { before: '1'.repeat(40) } })
  await finish()
  const result = await service.revert(coord({ hunkIndex: null }))
  assert.equal(result.code, 'unknown-encoding')
  await assert.rejects(stat(join(workspace, 'a.ts')), { code: 'ENOENT' })
})

test('快照内容与删除差异不一致时不创建文件', async () => {
  const { workspace, service, changes, finish } = await setup(summaryOf, { 0: deletedDiff('old') })
  const snapshot = snapshotOf(workspace, Buffer.from('other'))
  changes.summary = () => ({ ...summaryOf(workspace), snapshot })
  await finish()
  assert.equal((await service.revert(coord({ hunkIndex: null }))).status, 409)
  await assert.rejects(stat(join(workspace, 'a.ts')), { code: 'ENOENT' })
})

for (const hunkIndex of [0, null]) {
  test('旧快照是符号链接时拒绝文本回退 ' + hunkIndex, async () => {
    for (const after of [false, true]) {
      const diff = deletedDiff('default.ini')
      const { workspace, service, changes, store, finish } = await setup(summaryOf, { 0: diff })
      const snapshot = snapshotOf(workspace, 'default.ini', '120000')
      changes.summary = () => ({ ...summaryOf(workspace), snapshot })
      const path = join(workspace, 'a.ts')
      if (after) {
        diff.after = true
        diff.hunks[0].newLines = 1
        diff.hunks[0].lines.push('+current')
        await writeFile(path, 'current\n')
      }
      await finish()
      const result = await service.revert(coord({ hunkIndex }))
      assert.equal(result.status, 409)
      assert.equal(result.code, 'was-symlink')
      if (after) assert.equal(await readFile(path, 'utf8'), 'current\n')
      else await assert.rejects(lstat(path), { code: 'ENOENT' })
      assert.deepEqual(await store.list('s1', 3), [])
    }
  })

  test('仓库缺少旧快照或树对象不可读时不猜测已删除文件的类型 ' + hunkIndex, async () => {
    const { workspace, service, changes, store, finish } = await setup(summaryOf, { 0: deletedDiff('default.ini') })
    const cwd = join(workspace, 'nested')
    await mkdir(cwd)
    snapshotOf(workspace, 'default.ini', '120000')
    changes.summary = () => summaryOf(cwd)
    await finish()
    for (const snapshot of [undefined, { before: '1'.repeat(40) }, {}]) {
      changes.summary = () => ({ ...summaryOf(cwd), snapshot })
      const result = await service.revert(coord({ hunkIndex }))
      assert.equal(result.code, 'unknown-type')
      await assert.rejects(lstat(join(cwd, 'a.ts')), { code: 'ENOENT' })
      assert.deepEqual(await store.list('s1', 3), [])
    }
  })
}

test('普通文件内容形似路径时仍按原字节恢复，工作目录可在仓库子目录中', async () => {
  const { workspace: given, service, changes, finish } = await setup(summaryOf, { 0: deletedDiff('default.ini') })
  // 工作区是符号链接时，插件不恢复工作目录以外的文件。这里只核对内容，使用真实路径。
  const workspace = await realpath(given)
  const cwd = join(workspace, 'nested')
  await mkdir(cwd)
  const snapshot = snapshotOf(workspace, 'default.ini')
  const path = join(workspace, 'a.ts')
  changes.summary = () => ({ ...summaryOf(cwd), files: [row(path, '../a.ts')], snapshot })
  await finish()
  assert.ok((await service.revert(coord({ hunkIndex: null }))).ok)
  assert.ok((await lstat(path)).isFile())
  assert.equal(await readFile(path, 'utf8'), 'default.ini')
})

test('替换字符属于原文时，只有文件恢复到回退后的内容才能撤销', async () => {
  const hunk = { ...EDIT_DIFF.hunks[0], lines: [' l1', '-old', '+\ufffd', ' l3'] }
  const { workspace, service, store, finish } = await setup(summaryOf, { 0: { ...EDIT_DIFF, hunks: [hunk] } })
  const path = join(workspace, 'a.ts')
  const original = 'l1\n\ufffd\nl3\n'
  await writeFile(path, original)
  await finish()
  assert.ok((await service.revert(coord())).ok)
  await writeFile(path, 'l1\nold\nl3\nextra\n')
  assert.equal((await service.undo(coord())).code, 'undo-modified')
  assert.equal(await readFile(path, 'utf8'), 'l1\nold\nl3\nextra\n')
  assert.ok(await store.load(coord()))
  await writeFile(path, 'l1\nold\nl3\n')
  assert.ok((await service.undo(coord())).ok)
  assert.equal(await readFile(path, 'utf8'), original)
})

test('轮次结束后出现非法 UTF-8，局部回退和撤销均保留原字节', async () => {
  const { workspace, service, store, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\n')
  await finish()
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
    const { service, workspace, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
    const file = join(workspace, 'a.ts'), item = coord({ hunkIndex: whole ? null : 0 })
    await writeFile(file, 'l1\nL2\nl3\n')
    await chmod(file, 0o755)
    const mask = process.umask(0o077)
    await finish()
    try { assert.ok((await service.revert(item)).ok) } finally { process.umask(mask) }
    assert.equal((await stat(file)).mode & 0o777, 0o755)
    await chmod(file, 0o600)
    assert.ok((await service.undo(item)).ok)
    assert.equal((await stat(file)).mode & 0o777, 0o600)
  }
})

test('记录写成后运行或取消阻止写回，撤销同样复核', async () => {
  for (const how of ['abort', 'running', 'undo']) {
    let running = false
    const ctl = new AbortController()
    const { workspace, store, service, finish } = await setup(summaryOf, { 0: EDIT_DIFF }, { isRunning: () => running })
    const file = join(workspace, 'a.ts')
    await writeFile(file, 'l1\nL2\nl3\n')
    const save = store.save
    store.save = async r => { await save(r); if (how === 'abort') ctl.abort(); if (how === 'running') running = true }
    await finish()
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
    const { service, workspace, finish } = await setup(summaryOf, { 0: diff })
    const file = join(workspace, 'a.ts')
    if (after) await writeFile(file, '')
    await finish()
    if (after) await rm(file)
    else await writeFile(file, '')
    for (const hunkIndex of [0, null]) assert.equal((await service.revert(coord({ hunkIndex }))).status, 409)
    if (after) await assert.rejects(readFile(file), { code: 'ENOENT' })
    else assert.equal(await readFile(file, 'utf8'), '')
  }
})

test('存储竞争失败不删胜者的撤销记录', async () => {
  const { service, workspace, store, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\n')
  const save = store.save
  store.save = async record => {
    await save({ ...record, description: 'winner', operationId: 'winner' })
    return save(record)
  }
  await finish()
  assert.equal((await service.revert(coord())).ok, false)
  assert.equal((await store.load(coord()))?.description, 'winner')
  assert.equal(await readFile(file, 'utf8'), 'l1\nL2\nl3\n')
})

test('撤销写完后记录清理失败不允许再执行', async () => {
  const { service, workspace, store, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\n')
  await finish()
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
  const { workspace, service, finish } = await setup(cwd => ({ ...summaryOf(cwd), files: [row(name, name)] }), { 0: { ...EDIT_DIFF, path: name } })
  const file = join(workspace, name)
  await writeFile(file, 'l1\nL2\nl3\n')
  await finish()
  assert.equal((await service.revert(coord())).ok, true)
  assert.equal((await service.undo(coord())).ok, true)
  assert.equal(await readFile(file, 'utf8'), 'l1\nL2\nl3\n')
})

test('记录目录暂不可写时已撤销的坐标不再可执行，恢复权限后只补清理', { skip: process.getuid?.() === 0 }, async () => {
  const { service, workspace, store, records, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
  const file = join(workspace, 'a.ts'), dir = join(records, 's1')
  await writeFile(file, 'l1\nL2\nl3\n')
  await finish()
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

for (const op of ['revert', 'whole', 'undo']) test('原段插行后保留两处相似段落和回退记录 ' + op, async () => {
  const hunk = {
    oldStart: 2, newStart: 2, oldLines: 7, newLines: 7,
    lines: [' a', ' b', ' c', '-old', '+new', ' d', ' e', ' f'],
  }
  const diff = { ...EDIT_DIFF, hunks: [hunk] }
  const { workspace, service, store, finish } = await setup(summaryOf, { 0: diff })
  const path = join(workspace, 'a.ts')
  const item = coord(op === 'whole' ? { hunkIndex: null } : { hunkDigest: reviewHunkDigest(diff, 0) })
  const section = value => ['a', 'b', 'c', value, 'd', 'e', 'f']
  const value = op === 'undo' ? 'old' : 'new'
  const text = first => ['one', ...first, 'two', ...section(value), ''].join('\n')
  await writeFile(path, text(section('new')))
  await finish()
  if (op === 'undo') {
    assert.ok((await service.revert(item)).ok)
  }
  const previous = await store.load(item)
  for (let at = 1; at < hunk.newLines; at++) {
    const edited = section(value)
    edited.splice(at, 0, 'extra')
    await writeFile(path, text(edited))
    const result = op === 'undo' ? await service.undo(item) : await service.revert(item)
    assert.equal(result.status, 409)
    assert.equal(await readFile(path, 'utf8'), text(edited))
    assert.deepEqual(await store.load(item), previous)
  }
})

for (const edge of ['first', 'last']) {
  for (const op of ['revert', 'whole', 'undo']) test('原位置冲突不改另一处重复段 ' + edge + '/' + op, async () => {
    const first = edge === 'first', start = first ? 1 : 6
    const lines = first ? ['-old', '+new', ' a', ' b', ' c'] : [' a', ' b', ' c', '-old', '+new']
    const hunk = { oldStart: start, newStart: start, oldLines: 4, newLines: 4, lines }
    const { service, workspace, finish } = await setup(summaryOf, { 0: { ...EDIT_DIFF, hunks: [hunk] } })
    const file = join(workspace, 'a.ts')
    const duplicate = op === 'undo' ? 'old' : 'new'
    const text = word => first ? [word, 'a','b','c','gap',duplicate,'a','b','c',''].join('\n')
      : ['a','b','c',duplicate,'gap','a','b','c',word,''].join('\n')
    await writeFile(file, text('new'))
    await finish()
    if (op === 'undo') {
      assert.ok((await service.revert(coord())).ok)
    }
    await writeFile(file, text('user'))
    const result = op === 'undo' ? await service.undo(coord()) : await service.revert(coord(op === 'whole' ? { hunkIndex: null } : {}))
    assert.equal(result.status, 409)
    assert.equal(await readFile(file, 'utf8'), text('user'))
  })
}

test('两层记录目录均不可写时不开始撤销，恢复后仅能执行一次', { skip: process.getuid?.() === 0 }, async () => {
  const { service, workspace, records, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
  const path = join(workspace, 'a.ts'), dir = join(records, 's1')
  await writeFile(path, 'l1\nL2\nl3\n')
  await finish()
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
  const { service, workspace, store, records, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
  const path = join(workspace, 'a.ts')
  await writeFile(path, 'l1\nL2\nl3\n')
  await finish()
  assert.ok((await service.revert(coord())).ok)
  store.remove = store.retire = async () => { throw new Error('write failure') }
  assert.ok((await service.undo(coord())).cleanupFailed)
  assert.equal(await createRevertStore(records).load(coord()), undefined)
  assert.equal((await service.undo(coord())).status, 404)
  assert.equal(await readFile(path, 'utf8'), 'l1\nL2\nl3\n')
})

for (const changed of [false, true]) test('意外退出后核对撤销前后指纹 ' + changed, async () => {
  const { service, workspace, records, finish } = await setup(summaryOf, { 0: EDIT_DIFF })
  const path = join(workspace, 'a.ts')
  await writeFile(path, 'l1\nL2\nl3\n')
  await finish()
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
    const { service, workspace, store, finish } = await setup(summaryOf, { 0: { ...EDIT_DIFF, before, after, hunks: [] } })
    const file = join(workspace, 'a.ts')
    if (after) await writeFile(file, before ? 'unchanged' : '')
    await finish()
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
