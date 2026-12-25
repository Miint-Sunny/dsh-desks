/**
 * 审阅面板宿主（写操作与安全护栏）测试：
 * - 按块、按文件、按整个范围的暂存与取消暂存（含未跟踪、无末尾换行、重命名、删除、空仓库）
 * - 按块、按文件、按整个范围的回退与撤销（含权限位保留、未跟踪移进废纸篓与取回、uncommitted 还原暂存区和工作区）
 * - 第 7 节安全护栏：过时 version、index.lock、并发 busy、会话运行中拒绝回退放行暂存、冲突文件、越界路径/符号链接、备份隔离与修剪、钩子不执行。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmod, lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { COMMIT_IDENTITY, createLocalSubprocess, runGit } from './checkpoints-spawn.mjs'
import { tempDir } from './helpers/temp-dir.mjs'
import { parseGitReviewConfig } from '../lib/git-review/config.js'
import { createGitReviewGit } from '../lib/git-review/git.js'
import { createGitReviewStore } from '../lib/git-review/store.js'
import { createGitReviewService } from '../lib/git-review/service.js'

const write = (path, content) => writeFile(path, content, typeof content === 'string' ? 'utf8' : undefined)

async function mustGit(cwd, args, options) {
  const result = await runGit(cwd, args, options)
  assert.equal(result.exitCode, 0, `git ${args.join(' ')} failed: ${result.stderr}`)
  return result
}

async function commitAll(repo, msg) {
  await mustGit(repo, ['add', '-A'])
  await mustGit(repo, [...COMMIT_IDENTITY, 'commit', '-qm', msg])
  return (await mustGit(repo, ['rev-parse', 'HEAD'])).stdout.trim()
}

async function setupWriteEnv(overrides = {}) {
  // 故障按路径注入，要和插件解析后的路径一致。macOS 的默认临时目录是符号链接，先取真实路径。
  const root = await realpath(await tempDir('dwb-gr-write-'))
  const dataDir = join(root, 'dsh-workbench', 'git-review')
  const reviewDir = join(root, 'dsh-workbench', 'review')
  const trashDir = join(root, 'trash')
  const home = join(root, 'git-home')
  await mkdir(home, { recursive: true })
  await mkdir(reviewDir, { recursive: true })
  const subprocess = createLocalSubprocess({ home })
  let running = false
  const foldersMap = new Map()
  const config = parseGitReviewConfig({
    gitReviewDataDir: dataDir,
    trashDir,
    ...overrides,
  })
  const git = createGitReviewGit({
    subprocess,
    dataDir,
    timeoutMs: config.gitTimeoutMs,
    maxDiffBytes: config.maxDiffBytes,
  })
  const store = createGitReviewStore(dataDir)
  const service = createGitReviewService({
    config,
    git,
    store,
    isRunning: () => running,
    foldersOf: async (sessionId) => foldersMap.get(sessionId),
  })
  return {
    root,
    dataDir,
    reviewDir,
    trashDir,
    git,
    store,
    service,
    setRunning: (val) => { running = val },
    setFolders: (id, dirs) => foldersMap.set(id, dirs),
  }
}

test('stage 与 unstage：按块、按文件、整个范围（含多块、未跟踪无末尾换行、重命名、空仓库）', async () => {
  const { root, service, setFolders } = await setupWriteEnv()
  const repo = join(root, 'repo')
  const empty = join(root, 'empty')
  await mkdir(repo, { recursive: true })
  await mkdir(empty, { recursive: true })
  await mustGit(repo, ['init', '-b', 'main'])
  await mustGit(empty, ['init', '-b', 'main'])

  const baseLines = Array.from({ length: 20 }, (_, i) => `line-${i + 1}`).join('\n') + '\n'
  await write(join(repo, 'multi.txt'), baseLines)
  await write(join(repo, 'old.txt'), 'row1\nrow2\nrow3\nrow4\nrow5\nrow6\n')
  await commitAll(repo, 'init')

  // multi.txt 改两处（分开成为 2 个 hunk）
  const editedLines = baseLines
    .replace('line-2\n', 'line-2-changed\n')
    .replace('line-18\n', 'line-18-changed\n')
  await write(join(repo, 'multi.txt'), editedLines)
  // 未跟踪且无末尾换行
  await write(join(repo, 'noeol.txt'), 'alpha\nbeta')

  setFolders('s1', [repo, empty])
  const st = await service.status('s1')
  const repoId = st.repos[0].id
  const emptyId = st.repos[1].id

  // 1. 按块暂存 multi.txt 的第 1 块
  let uDiff = await service.diff({ sessionId: 's1', repo: repoId, scope: 'unstaged' })
  const multi = uDiff.files.find(f => f.path === 'multi.txt')
  assert.equal(multi.hunks.length, 2)
  const resH0 = await service.stage({
    sessionId: 's1',
    repo: repoId,
    scope: 'unstaged',
    version: uDiff.version,
    path: 'multi.txt',
    hunk: multi.hunks[0].id,
  })
  assert.deepEqual(resH0, { ok: true })

  let sDiff = await service.diff({ sessionId: 's1', repo: repoId, scope: 'staged' })
  assert.equal(sDiff.files.find(f => f.path === 'multi.txt').hunks.length, 1)
  assert.ok(sDiff.files[0].hunks[0].lines.some(l => l.text === 'line-2-changed'))

  uDiff = await service.diff({ sessionId: 's1', repo: repoId, scope: 'unstaged' })
  assert.equal(uDiff.files.find(f => f.path === 'multi.txt').hunks.length, 1)
  assert.ok(uDiff.files.find(f => f.path === 'multi.txt').hunks[0].lines.some(l => l.text === 'line-18-changed'))

  // 2. 按块暂存未跟踪且无末尾换行的文件 noeol.txt
  const resUntrackedHunk = await service.stage({
    sessionId: 's1',
    repo: repoId,
    scope: 'unstaged',
    version: uDiff.version,
    path: 'noeol.txt',
    hunk: 'h0',
  })
  assert.deepEqual(resUntrackedHunk, { ok: true })
  sDiff = await service.diff({ sessionId: 's1', repo: repoId, scope: 'staged' })
  assert.equal(sDiff.files.find(f => f.path === 'noeol.txt').status, 'added')

  // 3. 按块取消暂存新加文件 noeol.txt（staged -> h0）
  const resUnstageNew = await service.unstage({
    sessionId: 's1',
    repo: repoId,
    scope: 'staged',
    version: sDiff.version,
    path: 'noeol.txt',
    hunk: 'h0',
  })
  assert.deepEqual(resUnstageNew, { ok: true })
  uDiff = await service.diff({ sessionId: 's1', repo: repoId, scope: 'unstaged' })
  assert.equal(uDiff.files.find(f => f.path === 'noeol.txt').status, 'untracked')

  // 4. 整个范围全部暂存 & 全部取消暂存
  const stageAll = await service.stage({
    sessionId: 's1',
    repo: repoId,
    scope: 'unstaged',
    version: uDiff.version,
  })
  assert.deepEqual(stageAll, { ok: true })
  uDiff = await service.diff({ sessionId: 's1', repo: repoId, scope: 'unstaged' })
  assert.equal(uDiff.files.length, 0)

  sDiff = await service.diff({ sessionId: 's1', repo: repoId, scope: 'staged' })
  assert.equal(sDiff.files.length, 2)
  const unstageAll = await service.unstage({
    sessionId: 's1',
    repo: repoId,
    scope: 'staged',
    version: sDiff.version,
  })
  assert.deepEqual(unstageAll, { ok: true })
  sDiff = await service.diff({ sessionId: 's1', repo: repoId, scope: 'staged' })
  assert.equal(sDiff.files.length, 0)

  // 5. 重命名+修改后，按块取消暂存只回退修改部分保留重命名；按文件取消暂存则还原整个重命名
  await mustGit(repo, ['mv', 'old.txt', 'renamed.txt'])
  await write(join(repo, 'renamed.txt'), 'row1\nrow2-edited\nrow3\nrow4\nrow5\nrow6\n')
  await mustGit(repo, ['add', 'renamed.txt'])
  sDiff = await service.diff({ sessionId: 's1', repo: repoId, scope: 'staged' })
  const ren = sDiff.files.find(f => f.path === 'renamed.txt')
  assert.equal(ren.status, 'renamed')
  assert.equal(ren.hunks.length, 1)
  const unstageRenHunk = await service.unstage({
    sessionId: 's1',
    repo: repoId,
    scope: 'staged',
    version: sDiff.version,
    path: 'renamed.txt',
    hunk: ren.hunks[0].id,
  })
  assert.deepEqual(unstageRenHunk, { ok: true })
  sDiff = await service.diff({ sessionId: 's1', repo: repoId, scope: 'staged' })
  assert.equal(sDiff.files.find(f => f.path === 'renamed.txt').status, 'renamed')
  assert.equal(sDiff.files.find(f => f.path === 'renamed.txt').hunks.length, 0)

  const unstageRenFile = await service.unstage({
    sessionId: 's1',
    repo: repoId,
    scope: 'staged',
    version: sDiff.version,
    path: 'renamed.txt',
  })
  assert.deepEqual(unstageRenFile, { ok: true })
  sDiff = await service.diff({ sessionId: 's1', repo: repoId, scope: 'staged' })
  assert.equal(sDiff.files.some(f => f.path === 'renamed.txt'), false)

  // 6. 空仓库取消暂存（按文件与整个范围）
  await write(join(empty, 'first.txt'), 'one\n')
  let eUnstaged = await service.diff({ sessionId: 's1', repo: emptyId, scope: 'unstaged' })
  assert.deepEqual(await service.stage({ sessionId: 's1', repo: emptyId, scope: 'unstaged', version: eUnstaged.version, path: 'first.txt' }), { ok: true })
  let eStaged = await service.diff({ sessionId: 's1', repo: emptyId, scope: 'staged' })
  assert.equal(eStaged.files.length, 1)
  assert.deepEqual(await service.unstage({ sessionId: 's1', repo: emptyId, scope: 'staged', version: eStaged.version, path: 'first.txt' }), { ok: true })
  eStaged = await service.diff({ sessionId: 's1', repo: emptyId, scope: 'staged' })
  assert.equal(eStaged.files.length, 0)
})

test('revert 与 undo：按块、按文件、整个范围、权限位、未跟踪移入废纸篓、uncommitted 还原暂存区和工作区', async () => {
  const { root, dataDir, reviewDir, trashDir, store, service, setFolders } = await setupWriteEnv()
  const repo = join(root, 'repo')
  await mkdir(repo, { recursive: true })
  await mustGit(repo, ['init', '-b', 'main'])

  const baseLines = Array.from({ length: 20 }, (_, i) => `l${i + 1}`).join('\n') + '\n'
  await write(join(repo, 'script.sh'), baseLines)
  await chmod(join(repo, 'script.sh'), 0o755)
  await write(join(repo, 'mix.txt'), 'a\nb\n')
  await commitAll(repo, 'init')

  // 在 review/ 放一个文件确认 Git 审阅修剪不会碰它
  await write(join(reviewDir, 'unrelated.json'), '{"keep":true}\n')

  setFolders('s1', [repo])
  const st = await service.status('s1')
  const repoId = st.repos[0].id

  // 1. 按块回退并撤销（同时改了 0o755 文件的两处，只回退一处再撤销）
  const modContent = baseLines.replace('l2\n', 'L2\n').replace('l18\n', 'L18\n')
  await write(join(repo, 'script.sh'), modContent)
  let uDiff = await service.diff({ sessionId: 's1', repo: repoId, scope: 'unstaged' })
  const revH0 = await service.revert({
    sessionId: 's1',
    repo: repoId,
    scope: 'unstaged',
    version: uDiff.version,
    path: 'script.sh',
    hunk: 'h0',
  })
  assert.equal(revH0.ok, true)
  assert.ok(revH0.undoId)
  assert.equal(await readFile(join(repo, 'script.sh'), 'utf8'), baseLines.replace('l18\n', 'L18\n'))

  // 回退后若人为修改过文件，undo 必须因内容对不上而拒绝（stale）
  await write(join(repo, 'script.sh'), baseLines.replace('l18\n', 'L18-dirty\n'))
  const badUndo = await service.undo({ sessionId: 's1', repo: repoId, undoId: revH0.undoId })
  assert.equal(badUndo.ok, false)
  assert.equal(badUndo.code, 'stale')

  // 恢复回退后一模一样的内容，undo 成功并保留 0o755 权限
  await write(join(repo, 'script.sh'), baseLines.replace('l18\n', 'L18\n'))
  const okUndo = await service.undo({ sessionId: 's1', repo: repoId, undoId: revH0.undoId })
  assert.deepEqual(okUndo, { ok: true })
  assert.equal(await readFile(join(repo, 'script.sh'), 'utf8'), modContent)
  assert.equal((await stat(join(repo, 'script.sh'))).mode & 0o777, 0o755)

  // 2. 未跟踪文件回退 -> 移入废纸篓（不直接删除），撤销 -> 取回
  await write(join(repo, 'scratch.txt'), 'keep me safe\n')
  uDiff = await service.diff({ sessionId: 's1', repo: repoId, scope: 'unstaged' })
  const revUntracked = await service.revert({
    sessionId: 's1',
    repo: repoId,
    scope: 'unstaged',
    version: uDiff.version,
    path: 'scratch.txt',
  })
  assert.equal(revUntracked.ok, true)
  assert.equal(existsSync(join(repo, 'scratch.txt')), false)
  const trashedItems = await readdir(trashDir)
  assert.equal(trashedItems.length, 1)
  assert.equal(await readFile(join(trashDir, trashedItems[0]), 'utf8'), 'keep me safe\n')

  assert.deepEqual(await service.undo({ sessionId: 's1', repo: repoId, undoId: revUntracked.undoId }), { ok: true })
  assert.equal(await readFile(join(repo, 'scratch.txt'), 'utf8'), 'keep me safe\n')
  assert.equal((await readdir(trashDir)).length, 0)

  // 3. 整个 unstaged 范围回退（同时包含 tracked 与 untracked）并撤销
  uDiff = await service.diff({ sessionId: 's1', repo: repoId, scope: 'unstaged' })
  const revAll = await service.revert({
    sessionId: 's1',
    repo: repoId,
    scope: 'unstaged',
    version: uDiff.version,
  })
  assert.equal(revAll.ok, true)
  assert.equal(await readFile(join(repo, 'script.sh'), 'utf8'), baseLines)
  assert.equal(existsSync(join(repo, 'scratch.txt')), false)
  assert.deepEqual(await service.undo({ sessionId: 's1', repo: repoId, undoId: revAll.undoId }), { ok: true })
  assert.equal(await readFile(join(repo, 'script.sh'), 'utf8'), modContent)
  assert.equal(await readFile(join(repo, 'scratch.txt'), 'utf8'), 'keep me safe\n')

  // 4. uncommitted 整文件回退回到 HEAD（暂存区 + 工作区一起回退），撤销时连暂存区状态一并恢复
  await write(join(repo, 'mix.txt'), 'a\nb-staged\n')
  await mustGit(repo, ['add', 'mix.txt'])
  await write(join(repo, 'mix.txt'), 'a\nb-worktree\n')
  const cDiff = await service.diff({ sessionId: 's1', repo: repoId, scope: 'uncommitted' })
  const revMixed = await service.revert({
    sessionId: 's1',
    repo: repoId,
    scope: 'uncommitted',
    version: cDiff.version,
    path: 'mix.txt',
  })
  assert.equal(revMixed.ok, true)
  assert.equal(await readFile(join(repo, 'mix.txt'), 'utf8'), 'a\nb\n')
  assert.equal((await service.diff({ sessionId: 's1', repo: repoId, scope: 'staged' })).files.length, 0)
  assert.equal((await service.diff({ sessionId: 's1', repo: repoId, scope: 'unstaged' })).files.some(f => f.path === 'mix.txt'), false)

  assert.deepEqual(await service.undo({ sessionId: 's1', repo: repoId, undoId: revMixed.undoId }), { ok: true })
  assert.equal(await readFile(join(repo, 'mix.txt'), 'utf8'), 'a\nb-worktree\n')
  const restoredStaged = await service.diff({ sessionId: 's1', repo: repoId, scope: 'staged' })
  assert.equal(restoredStaged.files.length, 1)
  assert.ok(restoredStaged.files[0].hunks[0].lines.some(l => l.text === 'b-staged'))

  // 5. 备份存储独立性与按天修剪（不碰 review/ 目录）
  await write(join(dataDir, 'corrupt.json'), '{bad json')
  await store.save({
    kind: 'git-review-revert',
    undoId: '00000000-0000-4000-8000-000000000001',
    sessionId: 's1',
    repoId,
    repoRoot: repo,
    scope: 'unstaged',
    entries: [],
  })
  await store.prune(Date.now() + 1000)
  assert.equal(existsSync(join(dataDir, 'corrupt.json')), true)
  assert.equal(existsSync(join(dataDir, '00000000-0000-4000-8000-000000000001.json')), false)
  assert.equal(existsSync(join(reviewDir, 'unrelated.json')), true)
})

async function writeFixture(options = {}) {
  const env = await setupWriteEnv(options)
  const repo = join(env.root, 'repo')
  await mkdir(repo)
  await mustGit(repo, ['init', '-b', 'main'])
  await write(join(repo, 'a.txt'), 'one\n')
  await commitAll(repo, 'base')
  await write(join(repo, 'a.txt'), 'two\n')
  env.setFolders('s1', [repo])
  const repoId = (await env.service.status('s1')).repos[0].id
  const base = { sessionId: 's1', repo: repoId }
  async function params(scope = 'unstaged', path = 'a.txt') {
    const { version } = await env.service.diff({ ...base, scope })
    return { ...base, scope, path, version }
  }
  return { ...env, repo, base, params }
}

for (const source of ['modules', 'local', 'default', 'override']) {
  test('子模块忽略规则决定评审清单和全部暂存的范围 ' + source, async () => {
    const { repo, base, root, service } = await writeFixture()
    const path = 'vendor/lib [a]', child = join(repo, path)
    await mkdir(child, { recursive: true })
    await mustGit(child, ['init', '-b', 'main'])
    await write(join(child, 'file'), 'one\n')
    const pointer = await commitAll(child, 'first')
    const ignored = source === 'modules' || source === 'local'
    const setting = source === 'modules' || source === 'override' ? '\tignore = all\n' : ''
    await write(join(repo, '.gitmodules'), '[submodule "tool.core"]\n\tpath = ' + path + '\n' + setting)
    await mustGit(repo, ['add', '.gitmodules'])
    await mustGit(repo, ['update-index', '--add', '--cacheinfo', '160000,' + pointer + ',' + path])
    await mustGit(repo, [...COMMIT_IDENTITY, 'commit', '-qm', 'record module'])
    if (source === 'local' || source === 'override') {
      await mustGit(repo, ['config', 'submodule.tool.core.ignore', source === 'local' ? 'all' : 'dirty'])
    }
    await write(join(child, 'file'), 'two\n')
    const changed = await commitAll(child, 'second')
    const marker = join(root, 'child-filter')
    await mustGit(child, ['config', 'filter.record.clean', 'touch "' + marker + '" && cat'])
    await write(join(child, '.git/info/attributes'), 'file filter=record\n')
    await write(join(child, 'file'), 'changed\n')
    const unstaged = { ...base, scope: 'unstaged' }
    const diff = await service.diff(unstaged)
    const expected = ignored ? ['a.txt'] : ['a.txt', path]
    assert.deepEqual(diff.files.map(file => file.path), expected)
    assert.deepEqual((await service.diff({ ...base, scope: 'uncommitted' })).files.map(file => file.path), expected)
    const status = (await service.status('s1')).repos[0]
    assert.equal(status.counts.unstaged, expected.length)
    assert.equal(status.counts.uncommitted, expected.length)
    const result = await service.stage({ ...unstaged, version: diff.version, path: ignored ? undefined : 'a.txt' })
    assert.ok(result.ok, JSON.stringify(result))
    assert.equal((await mustGit(repo, ['show', ':a.txt'])).stdout, 'two\n')
    assert.equal((await mustGit(repo, ['rev-parse', ':' + path])).stdout.trim(), pointer)
    assert.equal((await mustGit(child, ['rev-parse', 'HEAD'])).stdout.trim(), changed)
    assert.equal(existsSync(marker), false)
  })
}

test('忽略未检出的子模块时，工作区和暂存区都改过的普通文件只计一次', async () => {
  const { repo, base, service } = await writeFixture()
  const pointer = (await mustGit(repo, ['rev-parse', 'HEAD'])).stdout.trim()
  await write(join(repo, '.gitmodules'), '[submodule "item"]\n\tpath = item\n\tignore = all\n')
  await mustGit(repo, ['add', '.gitmodules'])
  await mustGit(repo, ['update-index', '--add', '--cacheinfo', '160000,' + pointer + ',item'])
  await mustGit(repo, [...COMMIT_IDENTITY, 'commit', '-qm', 'record module'])
  await write(join(repo, 'a.txt'), 'staged\n')
  await mustGit(repo, ['add', 'a.txt'])
  await write(join(repo, 'a.txt'), 'working\n')
  const status = (await service.status('s1')).repos[0]
  assert.deepEqual(status.counts, { unstaged: 1, staged: 1, uncommitted: 1 })
  for (const scope of ['unstaged', 'staged', 'uncommitted']) {
    const diff = await service.diff({ ...base, scope })
    assert.deepEqual(diff.files.map(file => file.path), ['a.txt'])
  }
  const request = { ...base, scope: 'unstaged' }
  const { version } = await service.diff(request)
  assert.ok((await service.stage({ ...request, version })).ok)
  assert.equal((await mustGit(repo, ['show', ':a.txt'])).stdout, 'working\n')
  assert.equal((await mustGit(repo, ['rev-parse', ':item'])).stdout.trim(), pointer)
})

for (const change of ['replace', 'nested', 'undo', 'root', 'save']) {
  test('Git 回退和撤销核对仓库与文件所在目录 ' + change, async () => {
    const { repo, root, service, store, base, params } = await writeFixture()
    const folder = join(repo, 'inner'), path = 'inner/doc', file = join(repo, path)
    await mkdir(folder)
    await write(file, 'parent\n')
    await mustGit(repo, ['add', path])
    await write(file, 'child\n')
    const input = await params('unstaged', path)
    const reverted = change === 'undo' ? await service.revert(input) : null
    if (reverted) assert.ok(reverted.ok)
    const live = await readFile(file)
    const swap = async () => {
      if (change === 'root') {
        await rename(repo, join(root, 'previous'))
        await mkdir(repo)
        for (const name of ['inner', '.git', 'a.txt']) await rename(join(root, 'previous', name), join(repo, name))
      } else if (change === 'nested') {
        await mustGit(folder, ['init', '-b', 'main'])
        await mustGit(folder, ['add', 'doc'])
      } else {
        await rename(folder, join(root, 'previous'))
        await mkdir(folder)
        await write(file, live)
      }
    }
    if (change === 'save') {
      const save = store.save
      store.save = async record => { await save(record); await swap() }
    } else await swap()
    const result = reverted
      ? await service.undo({ ...base, undoId: reverted.undoId })
      : await service.revert({ ...input, hunk: change === 'root' ? 'h0' : undefined })
    assert.equal(result.ok, false)
    assert.deepEqual(await readFile(file), live)
    assert.equal((await mustGit(repo, ['show', ':' + path])).stdout, 'parent\n')
    if (reverted) assert.ok(await store.load(reverted.undoId))
  })
}

for (const folder of ['', 'src/sub/']) test(`逐块回退沿用 ${folder}.gitattributes 的 CRLF 规则，撤销恢复原始字节`, async () => {
  const { repo, service, base } = await writeFixture()
  if (folder) {
    await mkdir(join(repo, folder), { recursive: true })
    await write(join(repo, '.gitattributes'), '*.txt text eol=lf\n')
  }
  await write(join(repo, folder, '.gitattributes'), '*.txt text eol=crlf\n')
  const path = folder + 'two.txt'
  const file = join(repo, path)
  const before = Array.from({ length: 24 }, (_, i) => 'line ' + i + '\r\n').join('')
  const second = before.replace('line 18', 'last')
  const both = second.replace('line 2\r', 'first\r')
  await write(file, before)
  await commitAll(repo, 'crlf')
  await write(file, both)
  const request = { ...base, scope: 'unstaged' }
  const diff = await service.diff(request)
  const hunks = diff.files.find(item => item.path === path).hunks
  assert.equal(hunks.length, 2)
  const result = await service.revert({ ...request, version: diff.version, path, hunk: hunks[0].id })
  assert.equal(result.ok, true)
  assert.deepEqual(await readFile(file), Buffer.from(second))
  assert.equal((await mustGit(repo, ['show', ':' + path])).stdout, before.replaceAll('\r\n', '\n'))
  assert.equal((await service.undo({ ...base, undoId: result.undoId })).ok, true)
  assert.deepEqual(await readFile(file), Buffer.from(both))
})

for (const attr of ['-text', 'text eol=crlf', 'text eol=lf', 'ident']) {
  test('逐块回退不得改变选区外的字节 ' + attr, async () => {
    const { service, repo, base } = await writeFixture()
    const path = 'a.txt', file = join(repo, path)
    const same = Array.from({ length: 16 }, (_, i) => 'line ' + i + '\n').join('')
    const before = 'old\n' + same + (attr === 'ident' ? '$Id$\n' : '') + 'old footer\n'
    const edited = 'new\n' + same + (attr === 'ident' ? '$Id: incoming $\n' : '') + 'own footer\n'
    const current = Buffer.from(attr === 'text eol=lf' ? edited.replaceAll('\n', '\r\n') : edited)
    await write(file, before)
    await write(join(repo, '.gitattributes'), '*.txt ' + attr + '\n')
    await mustGit(repo, ['add', '-A'])
    await write(file, current)
    const request = { ...base, scope: 'unstaged' }
    const diff = await service.diff(request)
    assert.equal(diff.files.find(item => item.path === path).hunks.length, 2)
    const input = { ...request, version: diff.version, path }
    const result = await service.revert({ ...input, hunk: 'h0' })
    if (attr === '-text') {
      assert.ok(result.ok)
      assert.deepEqual(await readFile(file), Buffer.from(edited.replace(/^new/, 'old')))
      assert.ok((await service.undo({ ...base, undoId: result.undoId })).ok)
    } else {
      assert.equal(result.code, 'whole-file-only')
      assert.deepEqual(await readFile(file), current)
      const whole = await service.revert(input)
      assert.ok(whole.ok)
      assert.ok((await service.undo({ ...base, undoId: whole.undoId })).ok)
    }
    assert.deepEqual(await readFile(file), current)
    assert.equal((await mustGit(repo, ['show', ':a.txt'])).stdout, before)
  })
}

test('使用内容过滤器的文件只允许整文件操作，暂存结果与 Git 一致', async () => {
  const { service, repo, base, params } = await writeFixture()
  await mustGit(repo, ['config', 'filter.case=upper.clean', 'tr a-z A-Z'])
  await mustGit(repo, ['config', 'filter.case=upper.smudge', 'tr A-Z a-z'])
  await write(join(repo, '.gitattributes'), '*.txt filter=case=upper\nplain.txt -filter\n')
  await write(join(repo, 'plain.txt'), 'normal\n')
  await write(join(repo, 'new.txt'), 'new\n')
  const diff = await service.diff({ ...base, scope: 'unstaged' })
  const request = { ...base, version: diff.version, scope: 'unstaged', path: 'a.txt' }
  for (const path of ['a.txt', 'new.txt']) {
    for (const action of ['stage', 'revert']) {
      assert.equal((await service[action]({ ...request, path, hunk: 'h0' })).code, 'whole-file-only')
    }
    assert.equal(diff.files.find(file => file.path === path).contentFilter, true)
  }
  assert.equal(diff.files.find(file => file.path === 'plain.txt').contentFilter, undefined)
  assert.equal((await mustGit(repo, ['show', ':a.txt'])).stdout, 'one\n')
  assert.equal(await readFile(join(repo, 'a.txt'), 'utf8'), 'two\n')
  assert.equal((await service.stage(request)).ok, true)
  assert.equal((await mustGit(repo, ['show', ':a.txt'])).stdout, 'TWO\n')
  const staged = await params('staged')
  assert.equal((await service.unstage({ ...staged, hunk: 'h0' })).code, 'whole-file-only')
  assert.equal((await service.unstage(staged)).ok, true)
  assert.equal((await service.revert(await params())).ok, true)
  assert.equal(await readFile(join(repo, 'a.txt'), 'utf8'), 'one\n')
})

test('工作区与索引的属性不同时按整文件操作，属性变化后旧的逐块请求失效', async () => {
  const { service, repo, base, params } = await writeFixture()
  const earlier = await params()
  const attributes = join(repo, '.git/info/attributes')
  await write(attributes, 'a.txt filter=normalize\n')
  assert.equal((await service.stage({ ...earlier, hunk: 'h0' })).code, 'stale')
  await write(attributes, '')
  await write(join(repo, '.gitattributes'), 'a.txt filter=normalize\n')
  await mustGit(repo, ['add', '.gitattributes'])
  await write(join(repo, '.gitattributes'), 'a.txt -filter\n')
  const diff = await service.diff({ ...base, scope: 'unstaged' })
  assert.equal(diff.files.find(file => file.path === 'a.txt').contentFilter, true)
  assert.equal((await service.stage({ ...await params(), hunk: 'h0' })).code, 'whole-file-only')
})

test('a stale version preserves the working file and the index', async () => {
  const { service, repo, params } = await writeFixture()
  const observed = await params()
  await write(join(repo, 'a.txt'), 'later\n')
  for (const op of ['stage', 'revert']) {
    assert.equal((await service[op](observed)).code, 'stale')
  }
  assert.equal(await readFile(join(repo, 'a.txt'), 'utf8'), 'later\n')
  assert.equal((await mustGit(repo, ['show', ':a.txt'])).stdout, 'one\n')
})

test('index.lock is reported and remains owned by its creator', async () => {
  const { service, repo, params } = await writeFixture()
  const observed = await params()
  const lock = join(repo, '.git', 'index.lock')
  await write(lock, 'owner')
  assert.equal((await service.stage(observed)).code, 'locked')
  assert.equal(await readFile(lock, 'utf8'), 'owner')
})

test('an active turn allows index edits and refuses revert and undo', async () => {
  const { service, setRunning, base, params, repo } = await writeFixture()
  const reverted = await service.revert(await params())
  setRunning(true)
  assert.equal((await service.undo({ ...base, undoId: reverted.undoId })).code, 'running')
  await write(join(repo, 'a.txt'), 'edited\n')
  const observed = await params()
  assert.equal((await service.revert(observed)).code, 'running')
  assert.equal((await service.stage(observed)).ok, true)
  assert.equal((await service.unstage(await params('staged'))).ok, true)
})

test('overlapping writes to one repository return busy', async () => {
  const { service, params } = await writeFixture()
  const observed = await params()
  const pair = await Promise.all([service.stage(observed), service.stage(observed)])
  assert.deepEqual(pair.map(r => r.ok ? 'ok' : r.code).sort(), ['busy', 'ok'])
})

test('a conflicting path blocks file and scope mutations', async () => {
  const { service, repo, params } = await writeFixture()
  await mustGit(repo, ['checkout', '-b', 'side'])
  await commitAll(repo, 'side')
  await mustGit(repo, ['checkout', 'main'])
  await write(join(repo, 'a.txt'), 'three\n')
  await commitAll(repo, 'main')
  assert.notEqual((await runGit(repo, ['merge', 'side'])).exitCode, 0)
  const observed = await params()
  assert.equal((await service.stage(observed)).code, 'conflict')
  assert.equal((await service.revert({ ...observed, path: undefined })).code, 'conflict')
})

test('a file outside the displayed diff cannot be selected', async () => {
  const { service, params } = await writeFixture()
  assert.equal((await service.stage(await params('unstaged', 'other.txt'))).code, 'not-found')
})

test('invalid repository paths are rejected before selection', async () => {
  const { service, params } = await writeFixture()
  const observed = await params()
  for (const path of ['../other', 'sub/../../other', '/other', 'a\\b']) {
    assert.equal((await service.stage({ ...observed, path })).code, 'bad-request')
  }
})

test('outward and dangling symlinks are rejected for individual and whole-scope writes', async () => {
  const { service, repo, params, root } = await writeFixture()
  const outside = join(root, 'unrelated.txt')
  await write(outside, 'independent\n')
  await symlink(outside, join(repo, 'first-link'))
  await symlink(join(root, 'missing'), join(repo, 'missing-link'))
  const observed = await params()
  for (const path of ['first-link', 'missing-link', undefined]) {
    assert.equal((await service.stage({ ...observed, path })).code, 'bad-request')
  }
  assert.equal((await mustGit(repo, ['show', ':a.txt'])).stdout, 'one\n')
})

test('revert leaves the working file intact when its backup would exceed the limit', async () => {
  const { service, repo, params } = await writeFixture({ maxBackupBytes: 4 })
  await write(join(repo, 'a.txt'), 'too long')
  assert.equal((await service.revert(await params())).code, 'too-large')
  assert.equal(await readFile(join(repo, 'a.txt'), 'utf8'), 'too long')
})

test('non-commit writes leave repository hooks disabled', async () => {
  const { service, repo, root, params, base } = await writeFixture()
  const hook = join(repo, '.git', 'hooks', 'post-index-change')
  const marker = join(root, 'index-hook')
  await write(hook, '#!/bin/sh\ntouch "' + marker + '"\n')
  await chmod(hook, 0o755)
  assert.equal((await service.stage(await params())).ok, true)
  assert.equal((await service.unstage(await params('staged'))).ok, true)
  const { undoId } = await service.revert(await params())
  assert.equal((await service.undo({ ...base, undoId })).ok, true)
  assert.equal(existsSync(marker), false)
  await mustGit(repo, ['add', '--', 'a.txt'])
  assert.equal(existsSync(marker), true, 'plain Git invokes this repository hook')
})

test('revert preflights the restored file size before replacing working content', async () => {
  const { service, repo, params } = await writeFixture({ maxBackupBytes: 4 })
  await write(join(repo, 'a.txt'), 'large committed version\n')
  await commitAll(repo, 'larger')
  await write(join(repo, 'a.txt'), 'new\n')
  assert.equal((await service.revert(await params())).code, 'too-large')
  assert.equal(await readFile(join(repo, 'a.txt'), 'utf8'), 'new\n')
})

test('the working edit survives a failure to persist the undo record', async () => {
  const { service, store, repo, params } = await writeFixture()
  store.save = async () => { throw new Error('storage unavailable') }
  await assert.rejects(service.revert(await params()), /storage unavailable/)
  assert.equal(await readFile(join(repo, 'a.txt'), 'utf8'), 'two\n')
})

test('an edit made while the backup is saved survives revert', async () => {
  const { service, store, repo, params } = await writeFixture()
  const save = store.save.bind(store)
  store.save = async record => {
    await save(record)
    await write(join(repo, 'a.txt'), 'later\n')
  }
  assert.equal((await service.revert(await params())).code, 'stale')
  assert.equal(await readFile(join(repo, 'a.txt'), 'utf8'), 'later\n')
})

test('a concurrent edit during git add is never published to the index', async () => {
  const { git, service, repo, params } = await writeFixture()
  const observed = await params()
  const run = git.run.bind(git)
  git.run = async (cwd, args, options) => {
    if (args.includes('add')) await write(join(repo, 'a.txt'), 'later\n')
    return run(cwd, args, options)
  }
  assert.equal((await service.stage(observed)).code, 'stale')
  assert.equal((await mustGit(repo, ['show', ':a.txt'])).stdout, 'one\n')
})

test('undo backs up arbitrary staged blob bytes without UTF-8 transcoding', async () => {
  const { store, service, repo, params, base } = await writeFixture()
  const original = Buffer.from([0, 0xff, 0x80, 0x62])
  await write(join(repo, 'a.txt'), original)
  await mustGit(repo, ['add', 'a.txt'])
  const before = (await mustGit(repo, ['rev-parse', ':a.txt'])).stdout.trim()
  await write(join(repo, 'a.txt'), 'working\n')
  const { undoId } = await service.revert(await params('uncommitted'))
  assert.deepEqual(Buffer.from((await store.load(undoId)).entries[0].indexBefore.base64, 'base64'), original)
  await mustGit(repo, ['prune', '--expire=now'])
  assert.equal((await service.undo({ ...base, undoId })).ok, true)
  assert.equal((await mustGit(repo, ['rev-parse', ':a.txt'])).stdout.trim(), before)
})

test('undo refuses an edited trash item', async () => {
  const { service, repo, params, base, trashDir } = await writeFixture()
  await write(join(repo, 'note'), 'keep')
  const { undoId } = await service.revert(await params('unstaged', 'note'))
  await write(join(trashDir, (await readdir(trashDir))[0]), 'changed')
  assert.equal((await service.undo({ ...base, undoId })).code, 'stale')
  assert.equal(existsSync(join(repo, 'note')), false)
})

test('an unborn index entry can be unstaged after the working copy has changed', async () => {
  const env = await setupWriteEnv()
  const repo = join(env.root, 'unborn')
  await mkdir(repo)
  await mustGit(repo, ['init', '-b', 'main'])
  await write(join(repo, 'note'), 'first')
  await mustGit(repo, ['add', 'note'])
  await write(join(repo, 'note'), 'second')
  env.setFolders('s1', [repo])
  const base = { sessionId: 's1', repo: (await env.service.status('s1')).repos[0].id, scope: 'staged' }
  const { version } = await env.service.diff(base)
  assert.equal((await env.service.unstage({ ...base, version, path: 'note' })).ok, true)
  assert.equal(await readFile(join(repo, 'note'), 'utf8'), 'second')
})

test('an undo record belongs to its file name and recorded root', async () => {
  const { service, store, base, params, dataDir } = await writeFixture()
  const { undoId } = await service.revert(await params())
  const record = await store.load(undoId)
  await write(join(dataDir, undoId + '.json'), JSON.stringify({ ...record, undoId: '00000000-0000-4000-8000-000000000456' }))
  assert.equal(await store.load(undoId), undefined)
  await store.save({ ...record, repoRoot: 'retired worktree' })
  assert.equal((await service.undo({ ...base, undoId })).code, 'not-found')
})

test('undo leaves all files in place when a later restore cannot proceed', async () => {
  const { service, repo, base, params, git } = await writeFixture()
  await write(join(repo, 'a.txt'), 'staged')
  await mustGit(repo, ['add', 'a.txt'])
  await write(join(repo, 'a.txt'), 'work')
  const { undoId } = await service.revert(await params('uncommitted'))
  const run = git.run.bind(git)
  git.run = async (cwd, args, options) => {
    if (args.includes('update-index')) throw new Error('index unavailable')
    return run(cwd, args, options)
  }
  await assert.rejects(service.undo({ ...base, undoId }), /index unavailable/)
  assert.equal(await readFile(join(repo, 'a.txt'), 'utf8'), 'one\n')
  git.run = run
  assert.equal((await service.undo({ ...base, undoId })).ok, true)
  assert.equal(await readFile(join(repo, 'a.txt'), 'utf8'), 'work')
})

test('prune reserves unrelated JSON files in a shared data directory', async () => {
  const { dataDir, store } = await setupWriteEnv()
  await mkdir(dataDir, { recursive: true })
  await write(join(dataDir, 'preferences.json'), '{incomplete')
  await store.prune(Date.now())
  assert.equal(await readFile(join(dataDir, 'preferences.json'), 'utf8'), '{incomplete')
})

test('undo preserves a legacy trash item without an identity fingerprint', async () => {
  const { service, repo, base, params, store, trashDir } = await writeFixture()
  await write(join(repo, 'note'), 'keep')
  const { undoId } = await service.revert(await params('unstaged', 'note'))
  const record = await store.load(undoId)
  delete record.entries[0].fingerprint
  await store.save(record)
  assert.equal((await service.undo({ ...base, undoId })).code, 'stale')
  assert.equal(existsSync(join(repo, 'note')), false)
  assert.equal(await readFile(join(trashDir, (await readdir(trashDir))[0]), 'utf8'), 'keep')
})

test('staging publishes only reviewed bytes when an editor rewrites then restores a file', async () => {
  const { git, service, repo, params } = await writeFixture()
  const observed = await params()
  const run = git.run.bind(git)
  git.run = async (cwd, args, options) => {
    if (!args.includes('add')) return run(cwd, args, options)
    await write(join(repo, 'a.txt'), 'transient\n')
    const result = await run(cwd, args, options)
    await write(join(repo, 'a.txt'), 'two\n')
    return result
  }
  const result = await service.stage(observed)
  const staged = (await mustGit(repo, ['show', ':a.txt'])).stdout
  assert.ok(result.ok ? staged === 'two\n' : result.code === 'stale' && staged === 'one\n')
})

test('a checked-out internal symlink is validated against its real repository', async () => {
  const { service, repo, base, params } = await writeFixture()
  await write(join(repo, 'neighbor'), 'neighbor bytes')
  await symlink('neighbor', join(repo, 'alias'))
  await commitAll(repo, 'internal link')
  await (await import('node:fs/promises')).rename(join(repo, 'alias'), join(repo, 'other-alias'))
  await write(join(repo, 'alias'), 'edited')
  const reverted = await service.revert(await params('unstaged', 'alias'))
  assert.equal(reverted.ok, true)
  assert.equal((await lstat(join(repo, 'alias'))).isSymbolicLink(), true)
  assert.equal(await readFile(join(repo, 'alias'), 'utf8'), 'neighbor bytes')
  assert.equal((await service.undo({ ...base, undoId: reverted.undoId })).ok, true)
  assert.equal(await readFile(join(repo, 'alias'), 'utf8'), 'edited')
})

test('undo restores all saved permission bits on a tracked file', { skip: process.platform === 'win32' }, async () => {
  const { service, repo, params, base } = await writeFixture()
  await chmod(join(repo, 'a.txt'), 0o1755)
  const { undoId } = await service.revert(await params())
  assert.equal((await service.undo({ ...base, undoId })).ok, true)
  assert.equal((await stat(join(repo, 'a.txt'))).mode & 0o7777, 0o1755)
})

test('scope revert and undo keep an untracked internal link together with its target', async () => {
  const { service, repo, base, params } = await writeFixture()
  await write(join(repo, 'b-target'), 'neighbor')
  await symlink('b-target', join(repo, 'z-link'))
  const reverted = await service.revert({ ...await params(), path: undefined })
  assert.equal(reverted.ok, true)
  assert.equal(existsSync(join(repo, 'b-target')), false)
  assert.equal((await service.undo({ ...base, undoId: reverted.undoId })).ok, true)
  assert.equal((await lstat(join(repo, 'z-link'))).isSymbolicLink(), true)
  assert.equal(await readFile(join(repo, 'z-link'), 'utf8'), 'neighbor')
})

test('目录被普通文件替换时仍可审阅旧子项的删除和其他改动', async () => {
  const { repo, service, base } = await writeFixture()
  const item = join(repo, 'item')
  await mkdir(item)
  await write(join(item, 'child'), 'old\n')
  await mustGit(repo, ['add', 'item'])
  await rm(item, { recursive: true })
  await write(item, 'new\n')
  const diff = await service.diff({ ...base, scope: 'unstaged' })
  assert.equal(diff.ok, true)
  assert.deepEqual(diff.files.map(file => [file.path, file.status]), [['a.txt', 'modified'], ['item', 'untracked'], ['item/child', 'deleted']])
  assert.equal(diff.files.at(-1).deleted, 1)
  assert.equal(diff.files.at(-1).readOnlyReason, 'parent-file')
  const request = { ...base, scope: 'unstaged', version: diff.version }
  for (const method of ['stage', 'revert']) {
    for (const path of ['item/child', undefined]) {
      assert.equal((await service[method]({ ...request, path })).code, 'bad-request')
    }
  }
  assert.equal((await service.stage({ ...request, path: 'a.txt' })).ok, true)
  assert.equal((await mustGit(repo, ['show', ':a.txt'])).stdout, 'two\n')
  const staged = await service.diff({ ...base, scope: 'staged' })
  assert.equal(staged.files.find(f => f.path === 'item/child').readOnlyReason, 'parent-file')
})

test('普通文件变成内部链接保留两段补丁并只允许整文件暂存', async () => {
  const { repo, base, service } = await writeFixture()
  await write(join(repo, 'item'), 'one\ntwo\n')
  await mustGit(repo, ['add', 'item'])
  await rm(join(repo, 'item'))
  await symlink('a.txt', join(repo, 'item'))
  const scope = 'unstaged'
  const diff = await service.diff({ ...base, scope })
  const file = diff.files.find(item => item.path === 'item')
  assert.deepEqual([file.deleted, file.added, file.hunks.map(h => h.id)], [2, 1, ['h0', 'h1']])
  assert.equal(file.typeChanged, true)
  const request = { ...base, scope, path: file.path, version: diff.version }
  assert.equal((await service.stage({ ...request, hunk: 'h0' })).code, 'bad-request')
  assert.equal((await service.stage(request)).ok, true)
  assert.match((await mustGit(repo, ['ls-files', '-s', 'item'])).stdout, /^120000/)
})

test('全部回退跳过仅时间变化的文件，保留普通文件的读写权限', async () => {
  const { service, repo, base } = await writeFixture()
  const same = join(repo, 'same'), edit = join(repo, 'a.txt')
  await write(same, 'same')
  await chmod(same, 0o640)
  await chmod(edit, 0o640)
  await mustGit(repo, ['add', 'same'])
  await utimes(same, 1, 1)
  const scope = 'unstaged'
  const diff = await service.diff({ ...base, scope })
  assert.deepEqual(diff.files.map(file => file.path), ['a.txt'])
  const before = await stat(same)
  const old = process.umask(0o077)
  try {
    assert.equal((await service.revert({ ...base, scope, version: diff.version })).ok, true)
  } finally { process.umask(old) }
  assert.equal((await stat(same)).ino, before.ino)
  assert.equal((await stat(edit)).mode & 0o777, 0o640)
})

for (const [scope, mask] of [['unstaged', 0o022], ['unstaged', 0o077], ['uncommitted', 0o077]]) {
  test('回退保留原执行权限范围，撤销还原权限 ' + scope + ' mask ' + mask.toString(8), { skip: process.platform === 'win32' }, async () => {
    const { repo, service, base } = await writeFixture()
    const cases = [
      ['private', 0o700, 0o700, 0o700],
      ['team', 0o750, 0o750, 0o750],
      ['enable', 0o700, 0o600, 0o700],
      ['disable', 0o600, 0o700, 0o600],
    ].filter(([name]) => scope === 'unstaged' || name === 'team')
    for (const [name, mode] of cases) {
      await write(join(repo, name), 'old\n')
      await chmod(join(repo, name), mode)
    }
    await commitAll(repo, 'mode fixture')
    for (const [name, , mode] of cases) {
      await write(join(repo, name), 'new\n')
      await chmod(join(repo, name), mode)
    }
    const { version } = await service.diff({ ...base, scope })
    const old = process.umask(mask)
    let result
    try { result = await service.revert({ ...base, scope, version, path: scope === 'uncommitted' ? 'team' : undefined }) }
    finally { process.umask(old) }
    assert.equal(result.ok, true)
    for (const [name, , , expected] of cases) {
      assert.equal((await stat(join(repo, name))).mode & 0o777, expected, name)
      assert.equal(await readFile(join(repo, name), 'utf8'), 'old\n')
    }
    assert.equal((await service.undo({ ...base, undoId: result.undoId })).ok, true)
    for (const [name, , mode] of cases) assert.equal((await stat(join(repo, name))).mode & 0o777, mode, name)
  })
}

for (const op of ['stage', 'unstage', 'revert']) test('重复上下文中只改第二块 ' + op, async () => {
  const { repo, base, service } = await writeFixture()
  const rows = ['start', ...Array(48).fill('same'), 'end']
  rows[9] = "separator"
  rows[36] = "anchor"
  const before = op === 'stage' ? 'same' : 'target'
  const after = op === 'stage' ? 'target' : 'same'
  rows[20] = before
  const writeRows = () => write(join(repo, 'f'), rows.join('\n') + '\n')
  await writeRows()
  await commitAll(repo, 'base')
  rows[20] = after
  rows.splice(1, 0, ...Array(10).fill('inserted'))
  await writeRows()
  if (op === 'unstage') await mustGit(repo, ['add', 'f'])
  const scope = op === 'unstage' ? 'staged' : 'unstaged'
  const diff = await service.diff({ ...base, scope })
  assert.equal(diff.files[0].hunks.length, 2)
  assert.ok((await service[op]({ ...base, scope, version: diff.version, path: 'f', hunk: 'h1' })).ok)
  const actual = op === 'revert' ? await readFile(join(repo, 'f'), 'utf8') : (await mustGit(repo, ['show', ':f'])).stdout
  assert.equal(actual.split('\n').indexOf('target'), op === 'stage' ? 20 : 30)
})

test('单独暂存替代目录的普通文件不能移除原索引子项', async () => {
  const { repo, service, base } = await writeFixture()
  const item = join(repo, 'item')
  await mkdir(item)
  await write(join(item, 'child'), 'only in index')
  await mustGit(repo, ['add', 'item'])
  await rm(item, { recursive: true })
  await write(item, 'replacement')
  const scope = 'unstaged'
  const diff = await service.diff({ ...base, scope })
  const result = await service.stage({ ...base, scope, version: diff.version, path: 'item' })
  assert.equal(result.ok, false)
  assert.equal((await mustGit(repo, ['show', ':item/child'])).stdout, 'only in index')
  assert.ok(diff.files.find(f => f.path === 'item').readOnlyReason)
  assert.equal((await service.stage({ ...base, scope, version: diff.version, path: 'a.txt' })).ok, true)
})

test('意向添加不计入暂存差异，回退撤销仍为意向添加', async () => {
  const { service, repo, base } = await writeFixture()
  await write(join(repo, 'f'), 'foo')
  await mustGit(repo, ['add', '-N', 'f'])
  const staged = await service.diff({ ...base, scope: 'staged' })
  const scope = 'uncommitted'
  const { version } = await service.diff({ ...base, scope })
  const result = await service.revert({ ...base, scope, version, path: 'f' })
  assert.equal(result.ok, true)
  assert.equal((await service.undo({ ...base, undoId: result.undoId })).ok, true)
  assert.match((await mustGit(repo, ['status', '--porcelain=v2', '--', 'f'])).stdout, /^1 \.A /)
  assert.deepEqual(staged.files, [])
})

test('空行上下文配置不截断差异', async () => {
  const { repo, service, base } = await writeFixture()
  await write(join(repo, 'a.txt'), 'alpha\n\nbefore\nz\n')
  await mustGit(repo, ['add', 'a.txt'])
  await mustGit(repo, ['config', 'diff.suppressBlankEmpty', 'true'])
  await write(join(repo, 'a.txt'), 'alpha\n\nafter\nz\n')
  const scope = 'unstaged'
  const { files, version } = await service.diff({ ...base, scope })
  assert.deepEqual([files[0].added, files[0].deleted], [1, 1])
  assert.ok((await service.stage({ ...base, scope, version, path: 'a.txt', hunk: 'h0' })).ok)
})

test('类型变化的第二段截断时整项标超限', async () => {
  const { repo, service, base } = await writeFixture({ maxDiffBytes: 185 })
  await write(join(repo, 'a'), 'one\ntwo\n')
  await write(join(repo, 'b'), 'x')
  await mustGit(repo, ['add', '-A'])
  await rm(join(repo, 'a'))
  await symlink('b', join(repo, 'a'))
  const diff = await service.diff({ ...base, scope: 'unstaged' })
  const file = diff.files.find(f => f.path === 'a')
  assert.equal(file.typeChanged, true)
  assert.equal(file.tooLarge, true)
  assert.deepEqual(file.hunks, [])
})

test('未跟踪全文块遵循 Git 属性与所有者执行标志', async () => {
  const { repo, service, base } = await writeFixture()
  await write(join(repo, '.gitattributes'), '*.txt text eol=lf\n')
  await mustGit(repo, ['add', '.gitattributes'])
  const path = 'new.txt'
  await write(join(repo, path), 'aa\r\nbb\r\n')
  await chmod(join(repo, path), 0o654)
  const scope = 'unstaged'
  const { version } = await service.diff({ ...base, scope })
  assert.ok((await service.stage({ ...base, scope, version, path, hunk: 'h0' })).ok)
  assert.equal((await mustGit(repo, ['show', ':' + path])).stdout, 'aa\nbb\n')
  assert.match((await mustGit(repo, ['ls-files', '-s', path])).stdout, /^100644/)
})

test('含补充平面字符和双引号的 Git 路径保留差异', async () => {
  const { repo, service, base } = await writeFixture()
  const path = '𐐀"x.txt'
  await write(join(repo, path), 'before\n')
  await mustGit(repo, ['add', path])
  await write(join(repo, path), 'after\n')
  const diff = await service.diff({ ...base, scope: 'unstaged' })
  assert.equal(diff.files.find(f => f.path === path).added, 1)
})

for (const scope of ['unstaged', 'uncommitted']) {
  test('W163-7 再补 回退只改变所有者执行位并可撤销 ' + scope, { skip: process.platform === 'win32' }, async () => {
    const { repo, service, base } = await writeFixture()
    const cases = [['team', 0o750, 0o650], ['private', 0o700, 0o600], ['other', 0o641, 0o741]]
    for (const [name, mode] of cases) {
      await write(join(repo, name), 'old\n')
      await chmod(join(repo, name), mode)
    }
    await commitAll(repo, 'owner execute')
    for (const [name, expected, mode] of cases) {
      const path = join(repo, name)
      await write(path, 'new\n')
      await chmod(path, mode)
      const { version } = await service.diff({ ...base, scope })
      const previous = process.umask(0o027)
      let result
      try { result = await service.revert({ ...base, scope, version, path: name }) }
      finally { process.umask(previous) }
      assert.equal(result.ok, true)
      assert.equal((await stat(path)).mode & 0o777, expected, name)
      assert.equal((await service.undo({ ...base, undoId: result.undoId })).ok, true)
      assert.equal((await stat(path)).mode & 0o777, mode, name)
      assert.equal(await readFile(path, 'utf8'), 'new\n')
    }
  })
}

test('W163-5 再补 已暂存子项的父目录被仓内链接取代时拒绝单块、单文件和整组取消暂存', async () => {
  const { repo, service, base } = await writeFixture()
  const item = join(repo, 'item'), target = join(repo, 'target')
  await mkdir(item)
  await mkdir(target)
  await write(join(item, 'child'), 'staged text\n')
  await mustGit(repo, ['add', 'item/child', 'a.txt'])
  const tree = async () => (await mustGit(repo, ['write-tree'])).stdout
  const before = await tree()
  await rm(item, { recursive: true })
  await symlink('target', item, 'dir')
  const scope = 'staged'
  const diff = await service.diff({ ...base, scope })
  assert.equal(diff.ok, true)
  const child = diff.files.find(file => file.path === 'item/child')
  assert.equal(child.added, 1)
  assert.equal(child.hunks.length, 1)
  for (const selection of [{ path: child.path }, { path: child.path, hunk: child.hunks[0].id }, {}]) {
    const result = await service.unstage({ ...base, scope, version: diff.version, ...selection })
    assert.equal(result.code, 'bad-request')
    assert.equal(await tree(), before)
    assert.ok((await lstat(item)).isSymbolicLink())
    assert.deepEqual(await readdir(target), [])
  }
})

for (const scope of ['unstaged', 'uncommitted']) {
  for (const parentInIndex of [false, true]) test('暂存不丢仅在索引的父项或子项 ' + scope + '/' + parentInIndex, async () => {
    const { repo, service, base } = await writeFixture()
    const item = join(repo, 'item'), child = join(item, 'child')
    const indexed = parentInIndex ? 'item' : 'item/child'
    const path = parentInIndex ? 'item/child' : 'item'
    if (!parentInIndex) await mkdir(item)
    await write(join(repo, indexed), 'unique content')
    await mustGit(repo, ['add', 'item'])
    await rm(item, { recursive: true })
    if (parentInIndex) await mkdir(item)
    await write(parentInIndex ? child : item, 'replacement')
    const diff = await service.diff({ ...base, scope })
    const result = await service.stage({ ...base, scope, version: diff.version, path })
    assert.equal(result.ok, false)
    assert.equal((await mustGit(repo, ['show', ':' + indexed])).stdout, 'unique content')
    assert.equal(diff.files.find(file => file.path === path).readOnlyReason, 'path-conflict')
    assert.equal((await service.stage({ ...base, scope, version: diff.version, path: 'a.txt' })).ok, true)
  })
}

test('私有索引额外改动非所选项时不发布', async () => {
  const { repo, service, params, git } = await writeFixture()
  await write(join(repo, 'extra'), 'only in index')
  await mustGit(repo, ['add', 'extra'])
  const request = await params()
  const run = git.run
  git.run = async (cwd, args, options) => {
    const result = await run(cwd, args, options)
    if (args[0] === 'add' && options.env?.GIT_INDEX_FILE) {
      await run(cwd, ['update-index', '--force-remove', '--', 'extra'], options)
    }
    return result
  }
  assert.equal((await service.stage(request)).ok, false)
  assert.equal((await mustGit(repo, ['show', ':extra'])).stdout, 'only in index')
  assert.equal((await mustGit(repo, ['show', ':a.txt'])).stdout, 'one\n')
})

for (const moved of [false, true]) for (const action of ['stage', 'revert']) test(`未提交范围保护已忽略的本地副本（${moved ? '改名' : '删除'}，${action}）`, async () => {
  const { repo, service, base } = await writeFixture()
  const original = join(repo, 'a.txt')
  await write(original, 'one\n')
  await write(join(repo, '.gitignore'), 'a.txt\n')
  await mustGit(repo, moved ? ['mv', 'a.txt', 'new.txt'] : ['rm', '--cached', 'a.txt'])
  await write(original, 'local only\n')
  const scope = 'uncommitted'
  const diff = await service.diff({ ...base, scope })
  const path = moved ? 'new.txt' : 'a.txt'
  const file = diff.files.find(item => item.path === path)
  assert.equal(file.status, moved ? 'renamed' : 'deleted')
  const tree = () => mustGit(repo, ['ls-files', '--stage']).then(res => res.stdout)
  const before = await tree()
  const result = await service[action]({ ...base, scope, version: diff.version, path })
  assert.equal(result.ok, false)
  assert.equal(await tree(), before)
  assert.equal(await readFile(original, 'utf8'), 'local only\n')
  assert.equal(file.readOnlyReason, 'hidden-copy')
})

for (const op of ['revert', 'undo']) for (const stopped of ['running', 'abort']) {
  test(`批量 ${op} 在首项写入后遇到 ${stopped} 会停止并还原已写项`, async t => {
    const fs = await import('node:fs/promises')
    const { syncBuiltinESMExports } = await import('node:module')
    const { service, repo, setRunning, base, params } = await writeFixture()
    const a = join(repo, 'a.txt'), b = join(repo, 'b.txt')
    await write(b, 'extra\n')
    const all = { ...await params(), path: undefined }
    const prior = op === 'undo' ? await service.revert(all) : undefined
    const ctrl = new AbortController()
    let touchedB = false, injected = false
    const link = fs.default.link
    t.mock.method(fs.default, 'link', async (from, to) => {
      const result = await link(from, to)
      if (to === a && !injected) {
        injected = true
        if (stopped === 'running') setRunning(true)
        else ctrl.abort()
      }
      if (to === b || (injected && String(to).includes('dsh-git-review-'))) touchedB = true
      return result
    })
    syncBuiltinESMExports()
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
    const request = prior ? { ...base, undoId: prior.undoId } : all
    const result = await service[op](request, ctrl.signal).catch(error => ({ code: error.name }))
    assert.equal(injected, true)
    assert.equal(result.code, stopped === 'running' ? 'running' : 'AbortError')
    assert.equal(touchedB, false)
    assert.equal(await readFile(a, 'utf8'), prior ? 'one\n' : 'two\n')
    assert.equal(existsSync(b), !prior)
  })
}
