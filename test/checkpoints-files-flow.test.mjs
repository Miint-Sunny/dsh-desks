/**
 * 检查点 files 种类的整条链路（lib/checkpoints.js）：不在 git 里的目录 turn/start 记 files
 * 种类，fs/*-intent 在提供方改文件之前捕获（先 await next()，intent 原样交回），preview 列出
 * 会变的文件（notes 带 nongit），restore 写回，undo 撤销；git 仓库里的会话不走 files 种类；
 * 工作目录外的路径不记；超过 maxFileMB 的文件记 oversized、预览标 skip。逐项核对、备份、
 * 发布和记录，恢复与撤销中断时保留已写过且此后未被手改的路径。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, realpathSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import fs, { mkdir, readdir, readFile, rm, writeFile, symlink, lstat, chmod } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCheckpointsStore } from '../lib/checkpoints-store.js'
import { writeCheckpointsConfig } from '../lib/checkpoints-state.js'
import { createLocalCheckpointsService, createLocalSubprocess, fileToolChange, runGit } from './checkpoints-spawn.mjs'

/**
 * 搭一套 files 种类的场景：临时目录 work/ 不在任何 git 仓库里（tmpdir 下）。
 * @returns 情景：service、store、目录。
 */
async function filesScenario() {
  // 故障按路径注入，要和插件解析后的路径一致。macOS 的默认临时目录是符号链接，先取真实路径。
  const work = mkdtempSync(join(realpathSync(tmpdir()), 'dwb-filesflow-'))
  const cwd = join(work, 'workspace')
  await mkdir(cwd, { recursive: true })
  const home = join(work, 'dsh-home')
  const dataRoot = join(home, 'dsh-workbench', 'checkpoints')
  writeCheckpointsConfig(join(home, 'dsh-workbench'), { keepDays: 14, maxStoreMB: 2048, skipPresets: [], waitSeconds: 5, maxFileMB: 1 })
  const open = agent => createLocalCheckpointsService({
    subprocess: createLocalSubprocess({ home: join(work, 'git-home') }),
    // 假的 fs 服务：文件工具的目标在测试里直接用 { path } 表示。
    fs: { processPath: target => target.path },
    agents: { get: id => agent?.session.id === id ? agent : undefined },
    dataRoot,
    configDir: join(home, 'dsh-workbench'),
    logger: { warn: () => {}, info: () => {} },
  })
  return { work, cwd, home, dataRoot, open, service: open(), store: createCheckpointsStore(dataRoot) }
}

test('W-003: restore and undo never capture an external symlink target', async t => {
  const scene = await filesScenario()
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const file = join(scene.cwd, 'plan.md'), external = join(scene.work, 'private.txt')
  await writeFile(file, 'old\n')
  await writeFile(external, 'private fixture\n')
  const exec = await startTurn(scene.service, 's1', 1, scene.cwd)
  await toolWrites(scene.service, exec, file, 'new\n')
  await rm(file)
  await symlink(external, file)
  const preview = await (await scene.service.preview('s1', 1)).json()
  assert(preview.files.some(row => row.path === 'plan.md' && row.reason === 'unsafe-path'))
  await scene.service.restore('s1', 1)
  await scene.service.undo('s1')
  assert((await lstat(file)).isSymbolicLink())
  assert.equal(await readFile(external, 'utf8'), 'private fixture\n')
})

/** 起一轮并等检查点存完（工具执行前的那一步）。 */
async function startTurn(service, sessionId, turn, cwd) {
  service.onSessionEvent({ id: sessionId, header: { cwd } }, { type: 'turn/start', seq: turn * 10, data: { turn } })
  const exec = { agent: { session: { id: sessionId } } }
  await service.onPreExecute(exec, () => 'allow')
  return exec
}

/**
 * 模拟文件工具改一个文件：fs 钩子先跑（捕获），钩子放行后才真的改，和提供方的顺序一样。
 * @returns {Promise<*>} 钩子交回的 intent。
 */
async function toolWrites(service, exec, path, text, event = 'write') {
  let nextCalls = 0
  const intent = await fileToolChange(service, exec, path, text, async () => {
    nextCalls += 1
    return { version: 7, event }
  })
  assert.equal(nextCalls, 1, 'next 只调一次')
  return intent
}

const post = (service, method, body) => service[method](body.sessionId, body.turn)

for (const [before, after] of [['a', 'a/b'], ['a/b', 'a']]) {
  test(`文件与目录互换 ${before} → ${after}，预览、恢复与撤销都先删后写，保留后续修改`, async t => {
    const { work, cwd, service } = await filesScenario()
    t.after(async () => { await service.dispose(); await rm(work, { recursive: true, force: true }) })
    const original = join(cwd, before), current = join(cwd, after)
    if (before === 'a/b') await mkdir(join(cwd, 'a'))
    await writeFile(original, 'before')
    const exec = await startTurn(service, 's1', 1, cwd)
    await toolWrites(service, exec, original, null)
    if (after === 'a/b') await mkdir(join(cwd, 'a'))
    else await fs.rmdir(join(cwd, 'a'))
    await toolWrites(service, exec, current, 'after')
    const preview = await (await service.preview('s1', 1)).json()
    assert.deepEqual(preview.files.map(x => [x.path, x.action]), [[after, 'delete'], [before, 'restore']])
    const confirm = () => service.restore('s1', 1, preview.version, preview.cwd, preview.manifest)
    await writeFile(current, 'manual')
    assert.equal((await confirm()).status, 409)
    assert.equal(await readFile(current, 'utf8'), 'manual')
    await rm(current)
    if (after === 'a/b') await fs.rmdir(join(cwd, 'a'))
    assert.equal((await confirm()).status, 409)
    assert.equal(existsSync(original), false)
    if (after === 'a/b') await mkdir(join(cwd, 'a'))
    await writeFile(current, 'after')
    const result = await (await confirm()).json()
    assert.equal(result.restored, 2)
    assert.equal(await readFile(original, 'utf8'), 'before')
    assert.equal((await service.undo('s1', result.undoId)).status, 200)
    assert.equal(await readFile(current, 'utf8'), 'after')
  })
}

for (const again of [false, true]) {
  test('普通文件下本应不存在的子路径不妨碍恢复父文件（' + (again ? '恢复后手改' : '同轮换回') + '）', async t => {
    const s = await edits(t, { a: 'before' })
    const exec = await startTurn(s.service, 's1', 1, s.cwd)
    const write = (name, text) => toolWrites(s.service, exec, s.file(name), text)
    await write('a', null)
    await mkdir(s.file('a'))
    await write('a/b', 'child')
    if (!again) {
      await write('a/b', null)
      await fs.rmdir(s.file('a'))
      await write('a', 'latest')
    }
    s.service.onSessionEvent({ id: 's1', header: { cwd: s.cwd } }, { type: 'turn/end', seq: 11, data: { turn: 1 } })
    if (again) {
      assert.equal((await s.restore()).status, 200)
      assert.equal(await s.read('a'), 'before')
      await s.write('a', 'latest')
    }
    const p = await (await s.service.preview('s1', 1)).json()
    const result = await s.service.restore('s1', 1, p.version, p.cwd, p.manifest)
    assert.equal(result.status, 200)
    assert.deepEqual(p.files.map(item => [item.path, item.action]), [['a', 'restore']])
    assert.deepEqual((await result.json()).skipped, [])
    assert.equal(await s.read('a'), 'before')
  })
}

test('父级链接和嵌套仓库下的子路径仍须跳过，不能判定为已删除', async t => {
  const s = await edits(t, {})
  await mkdir(s.file('a'))
  const exec = await startTurn(s.service, 's1', 1, s.cwd)
  await toolWrites(s.service, exec, s.file('a/b'), 'child')
  const check = async reason => {
    const p = await (await s.service.preview('s1', 1)).json()
    assert.deepEqual(p.files.map(item => [item.path, item.reason]), [['a/b', reason]])
  }
  await fs.rename(s.file('a'), s.file('original'))
  await symlink(s.file('original'), s.file('a'))
  await check('unsafe-path')
  await rm(s.file('a'))
  await fs.rename(s.file('original'), s.file('a'))
  await mkdir(s.file('a/.git'))
  await check('nested-repo')
  assert.equal(await s.read('a/b'), 'child')
})

test('补丁预检没有提交时，恢复不能删除后来手工创建的同名文件', async t => {
  const { work, cwd, service, store } = await filesScenario()
  t.after(async () => { await service.dispose(); await rm(work, { recursive: true, force: true }) })
  const exec = await startTurn(service, 's1', 1, cwd)
  exec.name = 'apply_patch'
  const path = join(cwd, 'draft')
  const target = { path, targetKey: path, displayPath: 'draft' }
  await service.onFsIntent(target, exec, () => ({ kind: 'createIfAbsent' }), 'fs/write-intent')
  // 另一项预检不匹配，整批没有 fs/observed。
  service.onSessionEvent({ id: 's1', header: { cwd } }, { type: 'turn/end', seq: 11, data: { turn: 1 } })
  await service.list('s1')
  await writeFile(path, 'manual')
  const preview = await (await service.preview('s1', 1)).json()
  assert.deepEqual(preview.files, [])
  assert.equal((await (await service.restore('s1', 1)).json()).restored, 0)
  assert.equal(await readFile(path, 'utf8'), 'manual')
  const lines = (await readFile(join(store.sessionDir('s1'), 'checkpoints-v2.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse)
  assert.equal(lines.find(line => line.pendingCapture?.draft).pendingCapture.draft.kind, 'absent')
  assert.ok(lines.every(line => !Object.hasOwn(line.captures, 'draft')))
})

test('补丁移动只确认已落地的路径，失败的观察和其他工具的读取不占用本轮首份备份', async t => {
  const { work, cwd, service, store } = await filesScenario()
  t.after(async () => { await service.dispose(); await rm(work, { recursive: true, force: true }) })
  const exec = await startTurn(service, 's1', 1, cwd)
  exec.name = 'apply_patch'
  const target = name => ({ path: join(cwd, name), displayPath: name, targetKey: name })
  const from = target('from'), to = target('to'), other = target('other')
  await writeFile(from.path, 'before')
  await service.onFsIntent(from, exec, () => ({ version: '1' }), 'fs/edit-intent')
  await service.onFsIntent(to, exec, () => ({ kind: 'createIfAbsent' }), 'fs/write-intent')
  await writeFile(to.path, 'copied')
  await service.onFsObserved(to, { kind: 'present', version: '2' }, exec)
  await service.onFsObserved(from, { kind: 'present', version: '1' }, { ...exec })
  service.onToolResult(exec, { isError: true })
  await service.onFsObserved(from, { kind: 'absent' }, exec)
  assert.deepEqual(Object.keys((await store.readEntries('s1'))[0].captures), ['to'])

  const edit = { agent: exec.agent, name: 'str_replace_editor' }
  await service.onPreExecute(edit, () => ({ kind: 'allow' }))
  await service.onFsIntent(other, edit, () => undefined, 'fs/edit-intent')
  await service.onFsObserved(other, { kind: 'absent' }, edit)
  await writeFile(other.path, 'manual')
  await writeFile(from.path, 'manual')
  const retry = { ...exec }
  await service.onPreExecute(retry, () => ({ kind: 'allow' }))
  await service.onFsIntent(from, retry, () => ({ version: '3' }), 'fs/edit-intent')
  await rm(from.path)
  await service.onFsObserved(from, { kind: 'absent' }, retry)
  const result = await (await service.restore('s1', 1)).json()
  assert.equal(result.restored, 2)
  assert.equal(await readFile(from.path, 'utf8'), 'manual')
  assert.equal(await readFile(other.path, 'utf8'), 'manual')
  assert.equal(existsSync(to.path), false)
})

test('files 种类：存 → 文件工具改 → preview → restore → undo，intent 原样交回', async () => {
  const scene = await filesScenario()
  try {
    await writeFile(join(scene.cwd, 'plan.md'), '一\n二\n')
    const exec1 = await startTurn(scene.service, 's1', 1, scene.cwd)
    // meta 是 files 种类，第 1 轮有一条空捕获的记录。
    const meta = JSON.parse(await readFile(join(scene.dataRoot, 's1', 'meta-v2.json'), 'utf8'))
    assert.equal(meta.kind, 'files')
    let listed = await (await scene.service.list('s1')).json()
    assert.deepEqual(listed.entries.map(entry => [entry.turn, entry.kind]), [[1, 'files']])

    // 第 1 轮：改 plan.md、新建 notes.md；intent 原样交回。
    const intent = await toolWrites(scene.service, exec1, join(scene.cwd, 'plan.md'), '一\n改\n')
    assert.deepEqual(intent, { version: 7, event: 'write' })
    await toolWrites(scene.service, exec1, join(scene.cwd, 'notes.md'), '新文件\n')
    // 同一轮再改 plan.md 不重复捕获（记的是第一次改之前的内容）。
    await toolWrites(scene.service, exec1, join(scene.cwd, 'plan.md'), '一\n再改\n')
    const entries = await scene.store.readEntries('s1')
    assert.deepEqual(Object.keys(entries[0].captures).sort(), ['notes.md', 'plan.md'])
    assert.equal(entries[0].captures['notes.md'].kind, 'absent')

    // 第 2 轮：删 plan.md。
    const exec2 = await startTurn(scene.service, 's1', 2, scene.cwd)
    await toolWrites(scene.service, exec2, join(scene.cwd, 'plan.md'), null, 'delete')

    // preview 第 1 轮：plan.md 写回（现在不存在），notes.md 删除。
    const preview = await (await post(scene.service, 'preview', { sessionId: 's1', turn: 1 })).json()
    assert.equal(preview.ok, true)
    assert.equal(preview.kind, 'files')
    assert.equal(preview.cwdInside, true)
    assert.deepEqual(preview.notes, ['nongit'])
    assert.deepEqual(preview.files.map(file => [file.path, file.action]), [['notes.md', 'delete'], ['plan.md', 'restore']])
    assert.equal(preview.total, 2)
    assert.equal(preview.truncated, false)

    // restore 第 1 轮：回到第 1 轮开始前。
    const restored = await (await post(scene.service, 'restore', { sessionId: 's1', turn: 1 })).json()
    assert.equal(restored.ok, true)
    assert.equal(restored.restored, 2)
    assert.deepEqual(restored.skipped, [])
    assert.equal(await readFile(join(scene.cwd, 'plan.md'), 'utf8'), '一\n二\n')
    assert.equal(existsSync(join(scene.cwd, 'notes.md')), false)
    listed = await (await scene.service.list('s1')).json()
    assert.equal(listed.undo.turn, 1)

    // undo：回到恢复前（plan.md 不存在、notes.md 在）。
    const undone = await (await post(scene.service, 'undo', { sessionId: 's1' })).json()
    assert.equal(undone.ok, true)
    assert.equal(existsSync(join(scene.cwd, 'plan.md')), false)
    assert.equal(await readFile(join(scene.cwd, 'notes.md'), 'utf8'), '新文件\n')
    // 撤销成功后撤销点清掉。
    listed = await (await scene.service.list('s1')).json()
    assert.equal(listed.undo, null)
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('files 种类：超过 maxFileMB 的文件记 oversized，预览标 skip、恢复跳过', async () => {
  const scene = await filesScenario()
  try {
    await writeFile(join(scene.cwd, 'logo.png'), Buffer.alloc(1024 * 1024 + 10, 1))
    const exec = await startTurn(scene.service, 's1', 1, scene.cwd)
    await toolWrites(scene.service, exec, join(scene.cwd, 'logo.png'), 'small now')
    const entries = await scene.store.readEntries('s1')
    assert.deepEqual(entries[0].captures['logo.png'], { kind: 'oversized' })
    const preview = await (await post(scene.service, 'preview', { sessionId: 's1', turn: 1 })).json()
    assert.deepEqual(preview.files, [{ path: 'logo.png', action: 'skip', added: 0, deleted: 0, binary: false, reason: 'oversized' }])
    const restored = await (await post(scene.service, 'restore', { sessionId: 's1', turn: 1 })).json()
    assert.equal(restored.restored, 0)
    assert.deepEqual(restored.skipped, [{ path: 'logo.png', reason: 'oversized' }])
    assert.equal(await readFile(join(scene.cwd, 'logo.png'), 'utf8'), 'small now')
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('files 种类：工作目录外的路径不记；没登记的 exec 不捕获', async () => {
  const scene = await filesScenario()
  try {
    const exec = await startTurn(scene.service, 's1', 1, scene.cwd)
    const outside = join(scene.work, 'outside.txt')
    await toolWrites(scene.service, exec, outside, '工作目录外\n')
    // 没经过 tools/pre-execute 的 actor：钩子照样交回 intent，什么都不记。
    const intent = await scene.service.onFsIntent({ path: join(scene.cwd, 'x.txt') }, { agent: {} }, async () => 'intent')
    assert.equal(intent, 'intent')
    const entries = await scene.store.readEntries('s1')
    assert.deepEqual(entries[0].captures, {})
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('files 种类：git 仓库里的会话不走 files 种类，fs 钩子不捕获', async () => {
  const scene = await filesScenario()
  try {
    const repo = join(scene.work, 'repo')
    const made = await runGit(scene.work, ['init', repo])
    assert.equal(made.exitCode, 0, made.stderr)
    await writeFile(join(repo, 'a.txt'), 'a\n')
    const exec = await startTurn(scene.service, 'g1', 1, repo)
    await toolWrites(scene.service, exec, join(repo, 'a.txt'), 'changed\n')
    const entries = await scene.store.readEntries('g1')
    assert.deepEqual(entries.map(entry => entry.kind), ['git'])
    assert.equal(existsSync(join(scene.dataRoot, 'g1', 'captures')), false)
    const meta = JSON.parse(await readFile(join(scene.dataRoot, 'g1', 'meta-v2.json'), 'utf8'))
    assert.equal(meta.kind, 'git')
    // 预览走 git 种类：没有 nongit 说明。
    const preview = await (await post(scene.service, 'preview', { sessionId: 'g1', turn: 1 })).json()
    assert.equal(preview.kind, 'git')
    assert.deepEqual(preview.notes, [])
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('files 种类：processPath 对非本地目标抛错时，钩子照样交回 intent', async () => {
  const scene = await filesScenario()
  try {
    // fs 服务对非本地目标（比如远程会话的 fs）解析不了进程路径，会抛。
    const throwing = {
      processPath: target => {
        if (target.remote === true) throw new Error('no local path for remote target')
        return target.path
      },
    }
    scene.service.dispose()
    const service = createLocalCheckpointsService({
      subprocess: createLocalSubprocess({ home: join(scene.work, 'git-home') }),
      fs: throwing,
      agents: { get: () => undefined },
      dataRoot: scene.dataRoot,
      configDir: join(scene.work, 'dsh-home', 'dsh-workbench'),
      logger: { warn: () => {}, info: () => {} },
    })
    const exec = await startTurn(service, 's1', 1, scene.cwd)
    const intent = await service.onFsIntent({ remote: true, targetKey: 'remote' }, exec, async () => ({ version: 3 }), 'fs/write-intent')
    assert.deepEqual(intent, { version: 3 }, 'intent 原样交回，钩子不抛')
    const entries = await scene.store.readEntries('s1')
    assert.deepEqual(entries[entries.length - 1].captures, {}, '抛错的路径什么都不记')
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('files 种类：没有可用的 git 时也记 files 种类', async () => {
  const work = mkdtempSync(join(realpathSync(tmpdir()), 'dwb-filesflow-'))
  try {
    const cwd = join(work, 'workspace')
    await mkdir(cwd, { recursive: true })
    const home = join(work, 'dsh-home')
    writeCheckpointsConfig(join(home, 'dsh-workbench'), { keepDays: 14, maxStoreMB: 2048, skipPresets: [], waitSeconds: 5, maxFileMB: 1 })
    const service = createLocalCheckpointsService({
      // 找不到 git：resolveExecutable 抛错。
      subprocess: { resolveExecutable: async () => { throw new Error('git not found') }, spawn: () => { throw new Error('unused') } },
      fs: { processPath: target => target.path },
      agents: { get: () => undefined },
      dataRoot: join(home, 'dsh-workbench', 'checkpoints'),
      configDir: join(home, 'dsh-workbench'),
      logger: { warn: () => {}, info: () => {} },
    })
    await writeFile(join(cwd, 'a.txt'), '原来\n')
    const exec = await startTurn(service, 's1', 1, cwd)
    await toolWrites(service, exec, join(cwd, 'a.txt'), '改了\n')
    const restored = await (await service.restore('s1', 1)).json()
    assert.equal(restored.ok, true)
    assert.equal(await readFile(join(cwd, 'a.txt'), 'utf8'), '原来\n')
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})


for (const partial of [false, true]) {
  test(`TW-001 files undo preserves its target after ${partial ? 'partial' : 'total'} write failure and can retry`, { skip: process.getuid?.() === 0 }, async t => {
    const scene = await filesScenario()
    const blocked = join(scene.cwd, 'blocked')
    await mkdir(blocked)
    t.after(async () => { await chmod(blocked, 0o755); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
    const paths = [join(blocked, 'b.txt'), ...(partial ? [join(scene.cwd, 'a.txt')] : [])]
    for (const path of paths) await writeFile(path, 'checkpoint\n')
    const exec = await startTurn(scene.service, 's1', 1, scene.cwd)
    for (const path of paths) await toolWrites(scene.service, exec, path, 'before restore\n')
    assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
    const target = await scene.store.readRestore('s1')
    await chmod(blocked, 0o555)
    const failed = await scene.service.undo('s1')
    assert.equal(failed.status, 500)
    const body = await failed.json()
    assert.equal(body.ok, false)
    assert.equal(body.restored, partial ? 1 : 0)
    assert.deepEqual(body.skipped.map(x => [x.path, x.reason]), [['blocked/b.txt', 'permission-denied']])
    const pending = await scene.store.readRestore('s1')
    assert.deepEqual(Object.keys(pending.captures), ['blocked/b.txt'])
    assert.deepEqual(pending.captures['blocked/b.txt'], target.captures['blocked/b.txt'])
    if (partial) {
      assert.equal(await readFile(paths[1], 'utf8'), 'before restore\n')
      await writeFile(paths[1], '手改')
    }
    await chmod(blocked, 0o755)
    const retried = await scene.service.undo('s1')
    assert.equal(retried.status, 200)
    assert.equal((await retried.json()).restored, 1)
    assert.equal(await readFile(paths[0], 'utf8'), 'before restore\n')
    if (partial) assert.equal(await readFile(paths[1], 'utf8'), '手改')
    assert.equal(await scene.store.readRestore('s1'), undefined)
  })
}

// 仅在真实 I/O 边界注入故障，其余读写和日志回放都走实际服务。
async function withIO(method, intercept, run) {
  const original = fs[method]
  fs[method] = (...args) => intercept(original, ...args)
  syncBuiltinESMExports()
  try { return await run() }
  finally { fs[method] = original; syncBuiltinESMExports() }
}

const ioError = code => Object.assign(new Error(code), { code })
const publishError = (file, code, run) => withIO('rename', async (rename, from, to) => {
  if (to === file) throw ioError(code)
  return rename(from, to)
}, run)

async function edits(t, initial, ...turns) {
  const s = await filesScenario()
  t.after(async () => { await s.service.dispose(); await rm(s.work, { recursive: true, force: true }) })
  const file = name => join(s.cwd, name)
  const write = (name, value) => writeFile(file(name), value)
  const read = name => readFile(file(name), 'utf8')
  const point = () => s.store.readRestore('s1')
  const restore = (turn = 1) => s.service.restore('s1', turn)
  const undo = () => s.service.undo('s1')
  const restart = async () => {
    await s.service.dispose()
    s.service = s.open({ session: { id: 's1', header: { cwd: s.cwd } } })
  }
  for (const [name, value] of Object.entries(initial)) await write(name, value)
  for (const [at, changes] of turns.entries()) {
    const exec = await startTurn(s.service, 's1', at + 1, s.cwd)
    for (const [name, value] of Object.entries(changes)) await toolWrites(s.service, exec, file(name), value)
  }
  return Object.assign(s, { file, write, read, point, restore, undo, restart })
}

const original = { a: 'a0', c: 'c0', z: 'z0' }
const edited = { a: 'a1', c: 'c1', z: 'z1' }

for (const [from, to, value] of [['Old', 'New', 'same'], ['Title', 'title', 'same'],
  ['Title', 'title', 'changed'], ['café', 'cafe\u0301', 'same']]) {
  test(`文件改名后恢复原名和内容，重启后可撤销（${from} → ${to}，${value}）`, async t => {
    const s = await edits(t, { [from]: 'same' }, { [from]: null, [to]: value })
    const alias = existsSync(s.file(from))
    const preview = await (await s.service.preview('s1', 1)).json()
    if (alias) {
      assert.deepEqual(preview.files.map(row => [row.path, row.from, row.action]), [[from, to, 'restore']])
      assert.equal(preview.counts.delete, 0)
    }
    const result = await (await s.service.restore('s1', 1, preview.version, preview.cwd, preview.manifest)).json()
    assert.equal(result.ok, true)
    assert.deepEqual(await readdir(s.cwd), [from])
    assert.equal(await s.read(from), 'same')
    assert.deepEqual((await (await s.service.preview('s1', 1)).json()).files, [])
    await s.restart()
    assert.equal((await s.undo()).status, 200)
    assert.deepEqual(await readdir(s.cwd), [to])
    assert.equal(await s.read(to), value)
  })
}

for (const fault of ['副本损坏', '无法核实文件名', '预览后改名', '写回失败']) {
  test('仅大小写不同的改名遇到' + fault + '时保留当前文件，其他文件仍可恢复', async t => {
    const s = await edits(t, { Title: 'old', b: 'before' }, { Title: null, title: 'new', b: 'after' })
    if (!existsSync(s.file('Title'))) return t.skip('此卷区分大小写')
    if (fault === '副本损坏') {
      const [entry] = await s.store.readEntries('s1')
      await writeFile(join(s.store.capturesDir('s1'), entry.captures.Title.sha1), 'damaged')
    }
    const checkNames = run => fault === '无法核实文件名' ? withIO('realpath', async (resolve, path, ...args) => {
      if (path === s.file('Title')) throw ioError('EIO')
      return resolve(path, ...args)
    }, run) : run()
    const p = await (await checkNames(() => s.service.preview('s1', 1))).json()
    if (fault === '无法核实文件名') {
      assert.deepEqual(p.counts, { restore: 1, delete: 0, skip: 2 })
      assert.equal(p.files.find(row => row.path === 'Title').reason, 'name-unverified')
    }
    const confirm = () => checkNames(() => s.service.restore('s1', 1, p.version, p.cwd, p.manifest))
    if (fault === '预览后改名') await fs.rename(s.file('title'), s.file('TITLE'))
    const response = fault === '写回失败' ? await withIO('rename', (rename, from, to) => {
      if (from.includes('.dwb-restore-') && to === s.file('Title')) throw ioError('EACCES')
      return rename(from, to)
    }, confirm) : await confirm()
    const result = await response.json()
    assert.equal(result.restored, 1)
    assert.ok(result.skipped.some(item => item.path === 'Title'))
    assert.deepEqual((await readdir(s.cwd)).sort(), [fault === '预览后改名' ? 'TITLE' : 'title', 'b'].sort())
    assert.equal(await s.read('title'), 'new')
    assert.equal(await s.read('b'), 'before')
  })
}

test('新文件名的写入未经确认时，恢复不会通过旧文件名覆盖同一文件', async t => {
  const s = await edits(t, { Title: 'original', other: 'before' })
  if (!existsSync(s.file('title'))) return t.skip('此卷区分大小写')
  const exec = await startTurn(s.service, 's1', 1, s.cwd)
  await toolWrites(s.service, exec, s.file('other'), 'after')
  await toolWrites(s.service, exec, s.file('Title'), null)
  await s.service.onFsIntent({ path: s.file('title'), targetKey: 'title' }, exec, () => ({}), 'fs/write-intent')
  await s.write('title', 'manual')
  s.service.onSessionEvent({ id: 's1' }, { type: 'turn/end' })
  await s.restart()

  const preview = await (await s.service.preview('s1', 1)).json()
  const issues = [{ path: 'Title', reason: 'name-unverified' }, { path: 'title', reason: 'pending-write' }]
  assert.deepEqual(preview.files.filter(row => row.action === 'skip').map(({ path, reason }) => ({ path, reason })), issues)
  const result = await (await s.service.restore('s1', 1, preview.version, preview.cwd, preview.manifest)).json()
  assert.deepEqual(result.skipped, issues)
  assert.equal(await s.read('title'), 'manual')
  assert.equal(await s.read('other'), 'before')
  assert.equal((await s.undo()).status, 200)
  assert.equal(await s.read('title'), 'manual')
  assert.equal(await s.read('other'), 'after')
})

test('同一文件的两个硬链接按各自的目录项恢复', async t => {
  const s = await edits(t, { a: 'original' }, { a: 'updated', b: 'new' })
  await rm(s.file('b'))
  await fs.link(s.file('a'), s.file('b'))
  const p = await (await s.service.preview('s1', 1)).json()
  assert.deepEqual(p.counts, { restore: 1, delete: 1, skip: 0 })
  assert.equal((await s.restore()).status, 200)
  assert.equal(await s.read('a'), 'original')
  assert.equal(existsSync(s.file('b')), false)
  assert.equal((await s.undo()).status, 200)
  for (const name of ['a', 'b']) assert.equal(await s.read(name), 'updated')
})

for (const [code, reason] of [['ENOSPC', 'disk-full'], ['EACCES', 'permission-denied'], ['EBUSY', 'file-busy'], ['EIO', 'write-failed']]) {
  test('文件恢复中途发布失败，只撤销真正写回的文件并保留失败原因 ' + code, async t => {
    const s = await edits(t, original, edited)
    const response = await publishError(s.file('c'), code, () => s.restore())
    assert.equal(response.status, 500)
    const body = await response.json()
    assert.equal(body.restored, 2)
    assert.deepEqual(body.skipped.map(x => [x.path, x.reason]), [['c', reason]])
    assert.equal(await s.read('a'), 'a0')
    assert.equal(await s.read('c'), 'c1')
    assert.equal(await s.read('z'), 'z0')
    assert.deepEqual((await readdir(s.cwd)).sort(), ['a', 'c', 'z'])
    await s.restart()
    const point = await s.point()
    assert.equal(point.interrupted, 'restore')
    assert.deepEqual(Object.keys(point.captures).sort(), ['a', 'z'])
    await s.write('c', 'c 手改')
    const undo = await s.undo()
    assert.equal(undo.status, 200)
    assert.equal((await undo.json()).restored, 2)
    assert.equal(await s.read('a'), 'a1')
    assert.equal(await s.read('c'), 'c 手改')
    assert.equal(await s.read('z'), 'z1')
  })
}

// 每次拒绝对 z 的发布都留下一个未完成的恢复。后续测试改变目录、轮次或文件内容。
async function partialRestore(s, turn = 1) {
  const response = await publishError(s.file('z'), 'EBUSY', () => s.restore(turn))
  assert.equal(response.status, 500)
  const result = await response.json()
  assert.ok(result.skipped.some(item => item.path === 'z' && item.reason === 'file-busy'))
  assert.equal(await s.read('z'), 'z1')
  assert.equal((await s.point()).interrupted, 'restore')
}

for (const variant of ['原轮次', '另一轮', '两处手改', '另一文件超限']) {
  test('恢复中途失败后再恢复，撤销覆盖先前已写且未另改的项 ' + variant, async t => {
    const s = await edits(t, original, edited, { a: 'a2' })
    await partialRestore(s)
    assert.equal(await s.read('a'), 'a0')
    assert.equal(await s.read('c'), 'c0')
    await s.restart()
    const manual = variant === '两处手改'
    const big = variant === '另一文件超限' ? 'x'.repeat(2 * 1024 * 1024) : undefined
    if (manual) {
      await s.write('a', 'a 手改')
      await s.write('c', 'c 手改')
    } else if (big) await s.write('c', big)
    const same = variant === '原轮次'
    const result = await s.restore(same ? 1 : 2)
    assert.equal(result.status, 200)
    assert.equal(await s.read('a'), same ? 'a0' : 'a1')
    assert.equal(await s.read('z'), same ? 'z0' : 'z1')
    await s.restart()
    const response = await s.undo()
    assert.equal(response.status, 200)
    assert.equal((await response.json()).restored, same ? 3 : manual || big ? 1 : 2)
    assert.equal(await s.read('a'), manual ? 'a 手改' : 'a2')
    assert.ok(await s.read('c') === (manual ? 'c 手改' : big ?? 'c1'))
    assert.equal(await s.read('z'), 'z1')
  })
}

test('不同目录不共用上次未完成的撤销范围', async t => {
  const s = await edits(t, original, edited)
  await partialRestore(s)
  const other = join(s.work, 'other')
  await mkdir(other)
  const exec = await startTurn(s.service, 's1', 2, other)
  await toolWrites(s.service, exec, join(other, 'x'), 'x')
  assert.equal((await s.restore(2)).status, 200)
  assert.deepEqual(await readdir(other), [])
  assert.equal((await s.undo()).status, 200)
  assert.deepEqual(await readdir(other), ['x'])
  assert.equal(await readFile(join(other, 'x'), 'utf8'), 'x')
  assert.equal(await s.read('a'), 'a0')
  assert.equal(await s.read('c'), 'c0')
})

test('恢复完成标记写不进，重启仍按已发布项撤销，保留后来手改的文件', async t => {
  const s = await edits(t, original, edited)
  const response = await withIO('appendFile', async (append, path, line, ...rest) => {
    if (path === join(s.dataRoot, 's1', 'restore-v2.jsonl') && JSON.parse(line)?.done) throw ioError('ENOSPC')
    return append(path, line, ...rest)
  }, () => s.restore())
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.afterIncomplete, true)
  assert.equal(body.restored, 3)
  await s.restart()
  await s.write('c', '稍后手改')
  const undone = await (await s.undo()).json()
  assert.equal(undone.restored, 2)
  assert.ok(undone.skipped.some(item => item.path === 'c' && item.reason === 'changed-since-restore'))
  assert.equal(await s.read('a'), 'a1')
  assert.equal(await s.read('z'), 'z1')
  assert.equal(await s.read('c'), '稍后手改')
})

test('撤销已全部写回，清理撤销点失败不会再把后续编辑当作可撤回的改动', async t => {
  const s = await edits(t, { a: 'a0' }, { a: 'a1' })
  assert.equal((await s.restore()).status, 200)
  let denied = false
  const response = await withIO('rename', async (rename, from, to) => {
    if (to === join(s.dataRoot, 's1', 'restore-v2.jsonl') && (await readFile(from, 'utf8')).trim() === 'null') {
      denied = true
      throw ioError('EACCES')
    }
    return rename(from, to)
  }, s.undo)
  assert.equal(denied, true)
  assert.equal(response.status, 200)
  assert.equal((await response.json()).restored, 1)
  assert.equal(await s.read('a'), 'a1')
  await s.write('a', '新编辑')
  await s.restart()
  await s.undo()
  assert.equal(await s.read('a'), '新编辑')
})

for (const manual of [false, true]) {
  test('备份无法写入时保留磁盘内容和原撤销点，解除限制后可以重试 ' + (manual ? '中断后手改' : '新增目标'), { skip: process.getuid?.() === 0 }, async t => {
    const s = await edits(t, { ...original, d: 'd0' }, { d: 'd1' }, edited)
    await partialRestore(s, 2)
    // 重试前 z 已由别处恢复。只需给 d 或手改后的 c 存一份新的备份。
    await s.write('z', 'z0')
    if (manual) await s.write('c', '手改')
    const previous = await s.point()
    const copies = s.store.capturesDir('s1')
    await chmod(copies, 0o555)
    const target = manual ? 2 : 1
    try {
      const result = await s.restore(target)
      assert.equal(result.status, 500)
      const failure = await result.json()
      assert.equal(failure.restored, 0)
      assert.ok(failure.skipped.some(item => item.path === (manual ? 'c' : 'd') && item.reason === 'permission-denied'))
    } finally { await chmod(copies, 0o755) }
    assert.equal(await s.read('d'), 'd1')
    assert.equal(await s.read('c'), manual ? '手改' : 'c0')
    await s.restart()
    const kept = await s.point()
    assert.equal(kept.undoId, previous.undoId)
    assert.deepEqual(kept.captures, previous.captures)
    assert.deepEqual(kept.afterCaptures, previous.afterCaptures)
    assert.equal(kept.interrupted, 'restore')
    assert.equal((await s.restore(target)).status, 200)
    assert.equal(await s.read('d'), manual ? 'd1' : 'd0')
    assert.equal(await s.read('c'), 'c0')
    assert.equal((await s.undo()).status, 200)
    assert.equal(await s.read('d'), 'd1')
    assert.equal(await s.read('a'), 'a1')
    assert.equal(await s.read('c'), manual ? '手改' : 'c1')
    assert.equal(await s.read('z'), 'z0')
  })
}

for (const retry of [false, true]) {
  test('恢复中断后手改的文件不被撤销覆盖' + (retry ? '，撤销再次中断后仍保留' : ''), async t => {
    const s = await edits(t, original, edited)
    await partialRestore(s)
    await s.write('a', 'a 手改')
    if (retry) {
      const response = await publishError(s.file('c'), 'EBUSY', s.undo)
      assert.equal(response.status, 500)
      const { skipped } = await response.json()
      assert.ok(skipped.some(x => x.path === 'c' && x.reason === 'file-busy'))
      assert.ok(skipped.some(x => x.path === 'a' && x.reason === 'changed-since-restore'))
      assert.equal(await s.read('c'), 'c0')
      assert.equal(await s.read('a'), 'a 手改')
      await s.restart()
    }
    const undone = await (await s.undo()).json()
    assert.equal(undone.restored, 1)
    if (!retry) assert.ok(undone.skipped.some(item => item.path === 'a' && item.reason === 'changed-since-restore'))
    assert.equal(await s.read('a'), 'a 手改')
    assert.equal(await s.read('c'), 'c1')
    assert.equal(await s.read('z'), 'z1')
  })
}

test('撤销中断后，手改已撤回的路径，再恢复和撤销都保留这次手改', async t => {
  const s = await edits(t, original, edited)
  assert.equal((await s.restore()).status, 200)
  const failed = await publishError(s.file('c'), 'EBUSY', s.undo)
  assert.equal(failed.status, 500)
  assert.equal((await failed.json()).restored, 2)
  const pending = await s.point()
  assert.equal(pending.interrupted, 'undo')
  assert.deepEqual(Object.keys(pending.captures), ['c'])
  await s.write('a', '独立修改')
  await s.restart()
  assert.equal((await s.restore()).status, 200)
  assert.equal(await s.read('a'), 'a0')
  assert.equal((await s.undo()).status, 200)
  assert.equal(await s.read('a'), '独立修改')
  assert.equal(await s.read('c'), 'c1')
  assert.equal(await s.read('z'), 'z1')
})

test('连续两次恢复中断时，第二次未写的路径仍能撤销第一次的改动', async t => {
  const s = await edits(t, original, edited, { a: 'a2', x: 'x2' })
  await partialRestore(s)
  assert.equal(await s.read('a'), 'a0')
  assert.equal(existsSync(s.file('x')), false)
  const second = await publishError(s.file('a'), 'EACCES', () => s.restore(2))
  assert.equal(second.status, 500)
  assert.equal(await s.read('a'), 'a0')
  await s.restart()
  assert.equal((await s.restore(2)).status, 200)
  assert.equal(await s.read('a'), 'a1')
  assert.equal((await s.undo()).status, 200)
  assert.equal(await s.read('a'), 'a2')
  assert.equal(await s.read('c'), 'c1')
  assert.equal(await s.read('x'), 'x2')
  assert.equal(await s.read('z'), 'z1')
})

test('撤销遇到不可读路径时拒写，解除权限后若已被手改仍拒写', { skip: process.getuid?.() === 0 }, async t => {
  const s = await edits(t, original, edited)
  await partialRestore(s)
  await chmod(s.file('c'), 0o000)
  try {
    const response = await s.undo()
    assert.equal(response.status, 500)
    const result = await response.json()
    assert.equal(result.restored, 1)
    assert.ok(result.skipped.some(item => item.path === 'c' && item.reason === 'permission-denied'))
    assert.equal(await s.read('a'), 'a1')
  } finally { await chmod(s.file('c'), 0o644) }
  assert.equal(await s.read('c'), 'c0')
  await s.write('c', '独立编辑')
  await s.restart()
  const retry = await s.undo()
  assert.equal(retry.status, 409)
  assert.equal((await retry.json()).reason, 'undo-stale')
  assert.equal(await s.read('c'), '独立编辑')
})

test('预览后改动同一文件或新增待恢复项，不能直接恢复', async t => {
  const s = await filesScenario()
  t.after(async () => { await s.service.dispose(); await rm(s.work, { recursive: true, force: true }) })
  const a = join(s.cwd, 'a'), b = join(s.cwd, 'b')
  for (const file of [a, b]) await writeFile(file, '0')
  const exec = await startTurn(s.service, 's1', 1, s.cwd)
  await toolWrites(s.service, exec, a, '1')
  await toolWrites(s.service, exec, b, '0')
  const first = await (await s.service.preview('s1', 1)).json()
  assert.deepEqual(first.files.map(x => x.path), ['a'])
  await writeFile(b, '2')
  assert.equal((await s.service.restore('s1', 1, first.version)).status, 409)
  const second = await (await s.service.preview('s1', 1)).json()
  await writeFile(a, '3')
  assert.equal((await s.service.restore('s1', 1, second.version)).status, 409)
  assert.equal(await readFile(a, 'utf8'), '3')
  assert.equal(await readFile(b, 'utf8'), '2')
})

test('按预览清单恢复，跳过刚改的项并保留清单外的新编辑', async t => {
  const s = await edits(t, original, { ...edited, z: 'z0' })
  const preview = await (await s.service.preview('s1', 1)).json()
  assert.deepEqual(preview.files.map(item => item.path).sort(), ['a', 'c'])
  await s.write('c', '手改')
  await s.write('z', '额外编辑')
  const result = await s.service.restore('s1', 1, preview.version, preview.cwd, preview.manifest)
  assert.equal(result.status, 409)
  const body = await result.json()
  assert.equal(body.restored, 1)
  assert.ok(body.skipped.some(item => item.path === 'c' && item.reason === 'changed-since-preview'))
  assert.equal(await s.read('a'), 'a0')
  assert.equal(await s.read('c'), '手改')
  assert.equal(await s.read('z'), '额外编辑')
  assert.deepEqual(Object.keys((await s.point()).captures), ['a'])
  assert.equal((await s.undo()).status, 200)
  assert.equal(await s.read('a'), 'a1')
  assert.equal(await s.read('c'), '手改')
  assert.equal(await s.read('z'), '额外编辑')
})

test('特殊名字均能捕获、恢复和撤销', async t => {
  const s = await filesScenario()
  t.after(async () => { await s.service.dispose(); await rm(s.work, { recursive: true, force: true }) })
  const names = ['ordinary', 'constructor', 'toString', '__proto__', '..local']
  const exec = await startTurn(s.service, 's1', 1, s.cwd)
  for (const name of names) {
    const file = join(s.cwd, name)
    await writeFile(file, 'before')
    await toolWrites(s.service, exec, file, 'after')
  }
  const preview = await (await s.service.preview('s1', 1)).json()
  assert.deepEqual(preview.files.map(f => f.path).sort(), names.sort())
  const result = await (await s.service.restore('s1', 1)).json()
  assert.equal(result.restored, names.length)
  assert.equal((await (await s.service.undo('s1', result.undoId)).json()).restored, names.length)
  for (const name of names) assert.equal(await readFile(join(s.cwd, name), 'utf8'), 'after')
})

test('文件模式旧客户端漏传版本不写回任何文件', async t => {
  const { registerCheckpointsRoutes } = await import('../lib/checkpoints.js')
  const s = await filesScenario()
  t.after(async () => { await s.service.dispose(); await rm(s.work, { recursive: true, force: true }) })
  let restore
  registerCheckpointsRoutes({ effect: fn => fn(), connection: { fetch: { register: route => {
    if (route.path.endsWith('.restore')) restore = route.fetch
    return () => {}
  } } } }, s.service)
  const file = join(s.cwd, 'a')
  await writeFile(file, '0')
  await toolWrites(s.service, await startTurn(s.service, 's1', 1, s.cwd), file, '1')
  const submit = version => restore(new Request('http://localhost/', {
    method: 'POST', body: JSON.stringify({ sessionId: 's1', turn: 1, version }),
  }))
  const preview = await (await s.service.preview('s1', 1)).json()
  assert.equal((await submit()).status, 409)
  assert.equal(await readFile(file, 'utf8'), '1')
  assert.equal((await submit(preview.version)).status, 200)
  assert.equal(await readFile(file, 'utf8'), '0')
})

for (const variant of ['replace', 'delete', 'create', 'mode', 'oversized', 'partial']) {
  test('备份发布后保留最新编辑 ' + variant, async t => {
    const partial = variant === 'partial'
    const before = variant === 'delete' ? {} : { b: 'before' }
    const s = await edits(t, partial ? { a: 'zero', ...before } : before,
      { ...(partial ? { a: 'one' } : {}), b: variant === 'create' ? null : 'after' })
    const preview = await (await s.service.preview('s1', 1)).json()
    const latest = variant === 'oversized' ? 'x'.repeat(1024 * 1024 + 1) : 'other'
    let changed = false
    const response = await withIO('appendFile', async (append, path, line, ...rest) => {
      await append(path, line, ...rest)
      if (path !== join(s.dataRoot, 's1', 'restore-v2.jsonl') || JSON.parse(line)?.prepare?.path !== 'b') return
      changed = true
      if (variant === 'mode') await chmod(s.file('b'), 0o700)
      else await s.write('b', latest)
    }, () => s.service.restore('s1', 1, preview.version, preview.cwd, preview.manifest))
    assert.equal(changed, true)
    assert.ok(await s.read('b') === (variant === 'mode' ? 'after' : latest))
    if (variant === 'mode') assert.equal((await lstat(s.file('b'))).mode & 0o777, 0o700)
    const body = await response.json()
    assert.ok(body.skipped.some(item => item.path === 'b' && item.reason === 'changed-since-preview'))
    if (partial) {
      assert.equal(response.status, 409)
      assert.equal(body.restored, 1)
      assert.deepEqual(Object.keys((await s.point()).captures), ['a'])
      assert.equal(await s.read('a'), 'zero')
      assert.equal((await s.undo()).status, 200)
      assert.equal(await s.read('a'), 'one')
      assert.equal(await s.read('b'), latest)
    } else {
      assert.equal(response.status, 409)
      assert.equal(body.restored, 0)
      assert.equal(await s.point(), undefined)
    }
  })
}

test('确认增量写盘期间，运行中的会话列表保留本轮和更早的检查点', async t => {
  const s = await edits(t, { a: 'original' }, { a: 'first' })
  s.service.onSessionEvent({ id: 's1', header: { cwd: s.cwd } }, { type: 'turn/end', seq: 11, data: { turn: 1 } })
  const exec = await startTurn(s.service, 's1', 2, s.cwd)
  const turns = async () => (await (await s.service.list('s1')).json()).entries.map(item => item.turn)
  const log = join(s.dataRoot, 's1', 'checkpoints-v2.jsonl')
  let during
  await withIO('appendFile', async (append, path, line, ...rest) => {
    if (path === log && JSON.parse(line).captures?.a) during = await turns()
    return append(path, line, ...rest)
  }, () => toolWrites(s.service, exec, s.file('a'), 'second'))
  assert.deepEqual(during, [1, 2])
  assert.deepEqual(await turns(), [1, 2])
})

for (const when of ['下次追加', '轮次结束', '轮次结束仍失败']) {
  test('确认增量首次写盘失败，保留首份原件且不把未落地的意图当成改动（' + when + '）', async t => {
    const s = await edits(t, { a: 'original' })
    const end = turn => s.service.onSessionEvent({ id: 's1', header: { cwd: s.cwd } },
      { type: 'turn/end', seq: turn * 10 + 1, data: { turn } })
    await startTurn(s.service, 's1', 1, s.cwd)
    end(1)
    const exec = await startTurn(s.service, 's1', 2, s.cwd)
    const log = join(s.dataRoot, 's1', 'checkpoints-v2.jsonl')
    const draft = { path: s.file('draft'), targetKey: 'draft', displayPath: 'draft' }
    await s.service.onFsIntent(draft, exec, () => ({ kind: 'createIfAbsent' }), 'fs/write-intent')
    await s.write('draft', 'manual')
    let attempts = 0
    await withIO('appendFile', async (append, path, line, ...rest) => {
      if (path === log && JSON.parse(line).captures?.a) {
        attempts++
        if (attempts === 1 || when === '轮次结束仍失败') throw ioError('ENOSPC')
      }
      return append(path, line, ...rest)
    }, async () => {
      await toolWrites(s.service, exec, s.file('a'), 'one')
      assert.equal(attempts, 1)
      await toolWrites(s.service, exec, s.file('a'), 'two')
      if (when === '下次追加') {
        await toolWrites(s.service, exec, s.file('b'), 'created')
        assert.equal(attempts, 2)
      }
      end(2)
      const list = await (await s.service.list('s1')).json()
      if (when === '轮次结束仍失败') {
        assert.deepEqual(list.entries, [])
        for (const response of [await s.service.preview('s1', 2), await s.restore(2), await s.restore(1)]) {
          assert.equal(response.status, 409)
          assert.equal((await response.json()).errorCode, 'backup-incomplete')
        }
        assert.equal(await s.read('a'), 'two')
        assert.equal(await s.point(), undefined)
      } else {
        assert.deepEqual(list.entries.map(item => item.turn), [1, 2])
        await s.restart()
        const result = await (await s.restore(2)).json()
        assert.equal(result.restored, when === '下次追加' ? 2 : 1)
        assert.equal(await s.read('a'), 'original')
        assert.equal(existsSync(s.file('b')), false)
      }
      assert.equal(attempts, 2)
      assert.equal(await s.read('draft'), 'manual')
    })
  })
}

for (const phase of ['写入后退出', '确认和补写均失败', '仅预检', '正常确认']) {
  test('重启后恢复文件副本时核对写入确认（' + phase + '）', async t => {
    const s = await edits(t, { a: 'A', keep: 'original' }, { keep: 'changed' })
    const exec = await startTurn(s.service, 's1', 2, s.cwd)
    const log = join(s.dataRoot, 's1', 'checkpoints-v2.jsonl')
    let failures = 0
    await withIO('appendFile', (append, path, line, ...args) => {
      if (phase === '确认和补写均失败' && path === log && JSON.parse(line).captures?.a) {
        failures++
        throw ioError('ENOSPC')
      }
      return append(path, line, ...args)
    }, async () => {
      const targets = ['a', 'draft'].map(name => ({ path: s.file(name), targetKey: name }))
      for (const target of targets) await s.service.onFsIntent(target, exec, () => ({}), 'fs/write-intent')
      for (const target of targets) {
        if (phase === '仅预检') continue
        await s.write(target.targetKey, 'B')
        if (phase !== '写入后退出') await s.service.onFsObserved(target, { kind: 'present', version: '1' }, exec)
      }
      if (phase !== '写入后退出') s.service.onSessionEvent({ id: 's1' }, { type: 'turn/end' })
      await s.service.list('s1')
    })
    if (phase === '确认和补写均失败') assert.ok(failures >= 2)
    await s.restart()
    const unsure = ['写入后退出', '确认和补写均失败'].includes(phase)
    const issues = unsure ? ['a', 'draft'].map(path => ({ path, reason: 'pending-write' })) : []
    const check = async turn => {
      const p = await (await s.service.preview('s1', turn)).json()
      assert.deepEqual(p.files.filter(item => item.action === 'skip').map(({ path, reason }) => ({ path, reason })), issues)
      return p
    }
    await check(2)
    if (unsure) {
      await rm(s.file('draft'))
      await s.write('draft', 'manual')
    }
    const third = await startTurn(s.service, 's1', 3, s.cwd)
    await toolWrites(s.service, third, s.file('a'), 'C')
    await toolWrites(s.service, third, s.file('created'), 'new')
    const p = await check(1)
    const result = await (await s.service.restore('s1', 1, p.version, p.cwd, p.manifest)).json()
    assert.deepEqual(result.skipped, issues)
    assert.equal(await s.read('a'), unsure ? 'C' : 'A')
    assert.equal(await s.read('keep'), 'original')
    assert.equal(existsSync(s.file('created')), false)
    if (unsure) assert.equal(await s.read('draft'), 'manual')
    else assert.equal(existsSync(s.file('draft')), false)
    assert.equal((await s.undo()).status, 200)
    assert.equal(await s.read('a'), 'C')
    assert.equal((await s.restore(3)).status, 200)
    assert.equal(await s.read('a'), phase === '仅预检' ? 'A' : 'B')
  })
}

test('轮次结束早于确认写盘时，在同一队列补写首份原件', async t => {
  const s = await edits(t, { a: 'original' })
  const exec = await startTurn(s.service, 's1', 1, s.cwd)
  const target = { targetKey: 'a', path: s.file('a') }
  await s.service.onFsIntent(target, exec, () => ({ version: '1' }), 'fs/write-intent')
  await s.write('a', 'changed')
  let attempts = 0
  await withIO('appendFile', async (append, path, line, ...rest) => {
    if (path === join(s.dataRoot, 's1', 'checkpoints-v2.jsonl') && JSON.parse(line).captures?.a && ++attempts === 1) {
      throw ioError('ENOSPC')
    }
    return append(path, line, ...rest)
  }, async () => {
    s.service.onFsObserved(target, { kind: 'present', version: '2' }, exec)
    s.service.onSessionEvent({ id: 's1', header: { cwd: s.cwd } }, { type: 'turn/end', seq: 11, data: { turn: 1 } })
    await s.service.list('s1')
  })
  assert.equal(attempts, 2)
  assert.equal((await (await s.restore()).json()).restored, 1)
  assert.equal(await s.read('a'), 'original')
})

test('轮次刚结束时，列表刷新和首次预览都等最后一项确认写完', async t => {
  const s = await edits(t, { a: 'old-a', z: 'old-z' })
  const exec = await startTurn(s.service, 's1', 1, s.cwd)
  await toolWrites(s.service, exec, s.file('a'), 'new-a')
  const log = join(s.dataRoot, 's1', 'checkpoints-v2.jsonl')
  let refresh, preview, earlyRead = false
  await withIO('appendFile', async (append, path, line, ...rest) => {
    if (path === log && JSON.parse(line).captures?.z) {
      s.service.onSessionEvent({ id: 's1', header: { cwd: s.cwd } }, { type: 'turn/end', seq: 11, data: { turn: 1 } })
      // 在确认行落盘前从已缓存的入口打开预览，两次请求都不能提前读旧记录。
      await withIO('readFile', (read, ...args) => { earlyRead = true; return read(...args) }, () => {
        refresh = s.service.list('s1')
        preview = s.service.preview('s1', 1)
      })
    }
    return append(path, line, ...rest)
  }, () => toolWrites(s.service, exec, s.file('z'), 'new-z'))
  const [list, first] = await Promise.all([refresh, preview])
  assert.equal(earlyRead, false)
  assert.equal(list.status, 200)
  const p = await first.json()
  assert.deepEqual(p.files.map(file => file.path).sort(), ['a', 'z'])
  const result = await s.service.restore('s1', 1, p.version, p.cwd, p.manifest)
  assert.equal((await result.json()).restored, 2)
  assert.deepEqual(await Promise.all([s.read('a'), s.read('z')]), ['old-a', 'old-z'])
})

test('首次备份超时且工具写入后，重启仍跳过缺少原件的路径，下一轮可单独恢复', async t => {
  const s = await edits(t, { a: 'A', keep: 'original' })
  writeCheckpointsConfig(join(s.home, 'dsh-workbench'), {
    keepDays: 14, maxStoreMB: 2048, skipPresets: [], waitSeconds: 1, maxFileMB: 1,
  })
  const first = await startTurn(s.service, 's1', 1, s.cwd)
  const log = join(s.dataRoot, 's1', 'checkpoints-v2.jsonl')
  let delayed = false
  await withIO('appendFile', async (append, path, line, ...rest) => {
    if (path === log && !delayed && JSON.parse(line).pendingCapture?.a) {
      delayed = true
      await new Promise(resolve => setTimeout(resolve, 1100))
    }
    return append(path, line, ...rest)
  }, () => toolWrites(s.service, first, s.file('a'), 'B'))
  assert.equal(delayed, true)
  await toolWrites(s.service, first, s.file('a'), 'B2')
  await toolWrites(s.service, first, s.file('keep'), 'changed')
  s.service.onSessionEvent({ id: 's1' }, { type: 'turn/end' })
  await toolWrites(s.service, await startTurn(s.service, 's1', 2, s.cwd), s.file('a'), 'C')
  await s.restart()
  const p = await (await s.service.preview('s1', 1)).json()
  const issue = { path: 'a', reason: 'missing-original' }
  assert.deepEqual(p.files.map(row => [row.path, row.action, row.reason]), [
    ['keep', 'restore', undefined], ['a', 'skip', issue.reason],
  ])
  const result = await (await s.service.restore('s1', 1, p.version, p.cwd, p.manifest)).json()
  assert.deepEqual(result.skipped, [issue])
  assert.equal(await s.read('keep'), 'original')
  assert.equal(await s.read('a'), 'C')
  assert.equal((await (await s.restore(2)).json()).restored, 1)
  assert.equal(await s.read('a'), 'B2')
})

test('确认日志只写入半行时隔开后续记录，重启后可恢复并撤销完整轮次', async t => {
  const s = await edits(t, { a: 'A' })
  const log = join(s.dataRoot, 's1', 'checkpoints-v2.jsonl')
  const first = await startTurn(s.service, 's1', 1, s.cwd)
  let fragment
  await withIO('appendFile', async (append, path, line, ...rest) => {
    if (path !== log || !JSON.parse(line).captures?.a) return append(path, line, ...rest)
    fragment = line.slice(0, 20)
    await append(path, fragment, ...rest)
    throw ioError('ENOSPC')
  }, () => toolWrites(s.service, first, s.file('a'), 'B'))
  s.service.onSessionEvent({ id: 's1' }, { type: 'turn/end' })
  await toolWrites(s.service, await startTurn(s.service, 's1', 2, s.cwd), s.file('a'), 'C')
  await s.restart()
  const list = async () => (await s.service.list('s1')).json()
  const preview = async turn => (await s.service.preview('s1', turn)).json()
  const p = await preview(2)
  assert.equal(p.ok, true, p.reason)
  assert.ok((await readFile(log, 'utf8')).split('\n').includes(fragment))
  assert.deepEqual((await list()).entries.map(entry => entry.reason), ['journal-incomplete', undefined])
  assert.equal((await preview(1)).reason, 'journal-incomplete')
  assert.equal((await s.restore(1)).status, 409)
  assert.equal(await s.read('a'), 'C')
  const restored = await (await s.service.restore('s1', 2, p.version, p.cwd, p.manifest)).json()
  assert.equal(restored.restored, 1)
  assert.equal(await s.read('a'), 'B')
  await s.restart()
  assert.equal((await list()).undo.undoId, restored.undoId)
  assert.equal((await s.undo()).status, 200)
  assert.equal(await s.read('a'), 'C')
  await s.restore(2)
  await fs.appendFile(log, '{"turn":3')
  assert.equal((await list()).undo, null)
  assert.equal((await s.undo()).status, 409)
})

test('残行后的孤立文件增量不能作为新轮次的完整记录', async t => {
  const s = await edits(t, { a: 'A' }, { a: 'B' }, { a: 'C' }, { a: 'D' })
  const log = join(s.dataRoot, 's1', 'checkpoints-v2.jsonl')
  const lines = (await readFile(log, 'utf8')).trim().split('\n')
  const index = lines.findIndex(line => JSON.parse(line).turn === 2)
  lines[index] = lines[index].slice(0, 15)
  await writeFile(log, lines.join('\n') + '\n')
  await s.restart()
  for (const turn of [1, 2]) assert.equal((await (await s.restore(turn)).json()).reason, 'journal-incomplete')
  assert.equal((await s.restore(3)).status, 200)
  assert.equal(await s.read('a'), 'C')
})

test('恢复旧文件副本时写回已保存的原件，保留无法确认由工具新建的文件', async t => {
  const s = await edits(t, { note: 'old' }, { note: 'edited', added: 'new' })
  const log = join(s.dataRoot, 's1', 'checkpoints-v2.jsonl')
  const lines = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse)
  const first = lines[0]
  const prior = lines.find(line => line.pendingCapture?.note).pendingCapture.note
  lines.push({ ...first, pendingCapture: { draft: prior } })
  lines.push({ ...first, captures: { draft: { kind: 'absent' }, other: prior, ['__proto__']: { kind: 'absent' } } })
  const original = lines.map(line => JSON.stringify(line)).join('\n') + '\n'
  await writeFile(log, original)
  for (const name of ['other', 'draft', '__proto__']) await s.write(name, 'manual')
  await s.restart()
  const p = await (await s.service.preview('s1', 1)).json()
  const unknown = ['__proto__', 'draft'].map(path => ({ path, reason: 'unconfirmed' }))
  assert.deepEqual(p.files.filter(row => row.action === 'skip').map(({ path, reason }) => ({ path, reason })), unknown)
  const result = await (await s.service.restore('s1', 1, p.version, p.cwd, p.manifest)).json()
  assert.deepEqual(result.skipped, unknown)
  assert.equal(result.restored, 3)
  assert.equal(await s.read('note'), 'old')
  assert.equal(await s.read('other'), 'old')
  assert.equal(existsSync(s.file('added')), false)
  for (const { path } of unknown) assert.equal(await s.read(path), 'manual')
  assert.equal(await readFile(log, 'utf8'), original)
})

for (const mode of ['超过存储上限', '轮初写入失败', '连续记录']) {
  test('文件副本逐项核对跨轮次的原件（' + mode + '）', async t => {
    const original = Buffer.alloc(1024 * 1024, 65)
    const s = await edits(t, { a: 'A', b: original, gone: 'original' }, { b: 'first', first: 'created' })
    const end = turn => s.service.onSessionEvent({ id: 's1' }, { type: 'turn/end', data: { turn } })
    end(1)
    const config = maxStoreMB => writeCheckpointsConfig(join(s.home, 'dsh-workbench'), {
      keepDays: 14, maxStoreMB, skipPresets: [], waitSeconds: 5, maxFileMB: 1,
    })
    if (mode === '超过存储上限') config(1)
    await s.restart()
    const log = join(s.dataRoot, 's1', 'checkpoints-v2.jsonl')
    let failed = false
    await withIO('appendFile', (append, path, ...args) => {
      if (mode === '轮初写入失败' && path === log && !failed) {
        failed = true
        throw ioError('ENOSPC')
      }
      return append(path, ...args)
    }, async () => {
      const second = await startTurn(s.service, 's1', 2, s.cwd)
      await toolWrites(s.service, second, s.file('a'), 'B')
      end(2)
    })
    assert.equal(failed, mode === '轮初写入失败')
    config(8)
    const third = await startTurn(s.service, 's1', 3, s.cwd)
    for (const [name, value] of Object.entries({ a: 'C', b: 'latest', gone: null, later: 'new' })) {
      await toolWrites(s.service, third, s.file(name), value)
    }
    end(3)
    await s.restart()
    const gap = mode !== '连续记录'
    assert.deepEqual((await s.store.readEntries('s1')).map(row => row.turn), gap ? [1, 3] : [1, 2, 3])
    const p = await (await s.service.preview('s1', 1)).json()
    const issues = gap ? ['a', 'gone', 'later'].map(path => ({ path, reason: 'missing-turn' })) : []
    assert.deepEqual(p.files.filter(row => row.action === 'skip').map(({ path, reason }) => ({ path, reason })), issues)
    const result = await (await s.service.restore('s1', 1, p.version, p.cwd, p.manifest)).json()
    assert.deepEqual(result.skipped, issues)
    assert.deepEqual(await readFile(s.file('b')), original)
    assert.equal(existsSync(s.file('first')), false)
    assert.equal(await s.read('a'), gap ? 'C' : 'A')
    assert.equal(existsSync(s.file('later')), gap)
    assert.equal(existsSync(s.file('gone')), !gap)
    assert.equal((await s.undo()).status, 200)
    assert.equal(await s.read('b'), 'latest')
    assert.equal((await s.restore(3)).status, 200)
    assert.equal(await s.read('a'), 'B')
    assert.equal(await s.read('gone'), 'original')
    assert.equal(existsSync(s.file('later')), false)
  })
}

test('文件副本与 Git 快照切换后，旧轮次只恢复文件工具的改动，缺失增量时不写中间版本', async t => {
  const s = await edits(t, { b: 'B0' }, { a: 'A1' })
  s.service.onSessionEvent({ id: 's1' }, { type: 'turn/end' })
  await s.restart()
  assert.equal((await runGit(s.cwd, ['init'])).exitCode, 0)
  const second = await startTurn(s.service, 's1', 2, s.cwd)
  await toolWrites(s.service, second, s.file('b'), 'B2')
  await toolWrites(s.service, second, s.file('c'), 'C2')
  await s.write('manual', 'keep')
  s.service.onSessionEvent({ id: 's1' }, { type: 'turn/end' })
  const git = await (await s.service.preview('s1', 2)).json()
  assert.equal(git.kind, 'git')
  assert.ok(git.files.some(file => file.path === 'manual'))
  await s.write('.gitattributes', '*.bin filter=lfs\n')
  await toolWrites(s.service, await startTurn(s.service, 's1', 3, s.cwd), s.file('b'), 'B3')
  await s.restart()
  const p = await (await s.service.preview('s1', 1)).json()
  assert.deepEqual(p.files.map(file => file.path), ['a', 'c', 'b'])
  const confirm = () => s.service.restore('s1', 1, p.version, p.cwd, p.manifest)
  const result = await (await confirm()).json()
  assert.equal(result.restored, 3)
  assert.equal(await s.read('b'), 'B0')
  assert.equal(await s.read('manual'), 'keep')
  assert.equal((await s.undo()).status, 200)
  assert.equal(await s.read('b'), 'B3')
  assert.equal((await (await s.restore(3)).json()).restored, 1)
  assert.equal(await s.read('b'), 'B2')
  await s.undo()
  const log = join(s.dataRoot, 's1', 'checkpoints-v2.jsonl')
  const lines = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse)
  const older = lines.filter(line => line.kind !== 'git' || (!line.pendingCapture && !Object.keys(line.captures ?? {}).length))
  for (const line of older) if (line.kind === 'git') delete line.captures
  await writeFile(log, older.map(line => JSON.stringify(line)).join('\n') + '\n')
  assert.equal((await (await s.service.preview('s1', 1)).json()).reason, 'coverage-interrupted')
  assert.equal((await (await confirm()).json()).reason, 'coverage-interrupted')
  assert.equal(await s.read('a'), 'A1')
  assert.equal(await s.read('b'), 'B3')
  assert.equal(await s.read('c'), 'C2')
})

for (const stage of ['预览', '确认', '撤销']) {
  test('文件和目录互换时，' + stage + '前出现的其他文件阻止整组操作，独立路径仍可恢复', async t => {
    const undo = stage === '撤销'
    const s = await edits(t, { z: 'old' })
    const from = undo ? 'a/sub/b' : 'a', to = undo ? 'a' : 'a/sub/b'
    if (undo) await mkdir(s.file('a/sub'), { recursive: true })
    await s.write(from, 'before')
    const exec = await startTurn(s.service, 's1', 1, s.cwd)
    const change = (name, value) => toolWrites(s.service, exec, s.file(name), value)
    await change(from, null)
    if (undo) await rm(s.file('a'), { recursive: true })
    else await mkdir(s.file('a/sub'), { recursive: true })
    await change(to, 'after')
    await change('z', 'new')
    const block = () => s.write('a/other', 'manual')
    if (stage === '预览') await block()
    const p = await (await s.service.preview('s1', 1)).json()
    const skipped = ['a', 'a/sub/b'].map(path => ({ path, reason: 'path-blocked' }))
    if (stage === '预览') {
      assert.deepEqual(p.counts, { delete: 0, restore: 1, skip: 2 })
      assert.deepEqual(p.files.filter(row => row.action === 'skip').map(({ path, reason }) => ({ path, reason })), skipped)
    }
    if (stage === '确认') await block()
    let result = await (await s.service.restore('s1', 1, p.version, p.cwd, p.manifest)).json()
    if (undo) {
      await block()
      result = await (await s.undo()).json()
    }
    assert.equal(result.restored, 1)
    assert.deepEqual(result.skipped.sort((x, y) => x.path.length - y.path.length), skipped)
    assert.equal(await s.read('a/sub/b'), undo ? 'before' : 'after')
    assert.equal(await s.read('a/other'), 'manual')
    assert.equal(await s.read('z'), undo ? 'new' : 'old')
    await rm(s.file('a/other'))
    assert.equal((await (await (undo ? s.undo() : s.restore())).json()).restored, 2)
    assert.equal(await s.read('a'), undo ? 'after' : 'before')
  })
}

test('文件副本可写回同名空目录，确认前新增内容时保留目录', async t => {
  const s = await edits(t, { note: 'original' }, { note: null })
  await mkdir(s.file('note'))
  const preview = async () => (await s.service.preview('s1', 1)).json()
  const p = await preview()
  assert.deepEqual(p.files.map(row => row.action), ['restore'])
  await s.write('note/other', 'manual')
  const confirm = () => s.service.restore('s1', 1, p.version, p.cwd, p.manifest).then(r => r.json())
  assert.equal((await confirm()).restored, 0)
  assert.equal(await s.read('note/other'), 'manual')
  await rm(s.file('note/other'))
  assert.equal((await confirm()).restored, 1)
  assert.equal(await s.read('note'), 'original')
  assert.equal((await s.undo()).status, 200)
  assert.equal(existsSync(s.file('note')), false)
})

test('父文件阻挡和子文件副本丢失时，预览与恢复都保留父文件', async t => {
  const s = await edits(t, {})
  await mkdir(s.file('dir'))
  await s.write('dir/note', 'original')
  const exec = await startTurn(s.service, 's1', 1, s.cwd)
  await toolWrites(s.service, exec, s.file('dir/note'), null)
  await fs.rmdir(s.file('dir'))
  await s.write('dir', 'manual')
  const p = await (await s.service.preview('s1', 1)).json()
  assert.equal(p.files[0].reason, 'path-blocked')
  await rm(s.file('dir'))
  await toolWrites(s.service, exec, s.file('dir'), 'tool')
  await rm(s.store.capturesDir('s1'), { recursive: true })
  const result = await (await s.restore()).json()
  assert.equal(result.restored, 0)
  assert.equal(result.skipped.length, 2)
  assert.equal(await s.read('dir'), 'tool')
})

test('切换到 Git 后快照超时，继续为旧文件副本保存工具改动，不采用迟到的树', async t => {
  const s = await edits(t, { note: 'original' }, {})
  s.service.onSessionEvent({ id: 's1' }, { type: 'turn/end' })
  assert.equal((await runGit(s.cwd, ['init'])).exitCode, 0)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const tool = startTurn(s.service, 's1', 2, s.cwd)
  t.mock.timers.tick(5000)
  const exec = await tool
  t.mock.timers.reset()
  await toolWrites(s.service, exec, s.file('note'), 'changed')
  await s.write('manual', 'keep')
  await s.restart()
  const result = await (await s.restore(1)).json()
  assert.equal(result.restored, 1)
  assert.equal(await s.read('note'), 'original')
  assert.equal(await s.read('manual'), 'keep')
  assert.ok((await s.store.readEntries('s1')).every(item => item.kind === 'files'))
})
