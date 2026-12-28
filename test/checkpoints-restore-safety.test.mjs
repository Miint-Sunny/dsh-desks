import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { createCheckpointsStore } from '../lib/checkpoints-store.js'
/**
 * 恢复要安全：服务层测试（lib/checkpoints.js 和 git、files 两层）。
 * files 种类不跟着目录符号链接写到工作区外（unsafe-path）；超过 maxFileMB 的当前文件
 * 不改不删（oversized）；files 恢复用每条检查点自己的 root；撤销有过期判断（undo-stale）、
 * 撤销自己先存「撤销前」的点；恢复期间新轮次的工具等恢复结束、恢复开始后再查一次运行中；
 * 树里缺对象整个答 410 一个文件不碰、做到一半失败写明改了哪些（核对时出错、
 * 记恢复后的状态时出错也写明，确实不知道时答 null）；写回没做完后再恢复按路径合成撤销点、直接撤销
 * 也按路径合成，出错之后的改动撤销后还在，本会话有了新检查点后不再合成；现在被 git 忽略、
 * 盘上还在的文件不覆盖、撤销时不算没撤回，盘上没有的照写回，子模块下面的不写；不清会话
 * 工作目录；预览和恢复用同一个计划、preview 给 counts。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdtempSync, realpathSync, statSync } from 'node:fs'
import { chmod, mkdir, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeCheckpointsConfig } from '../lib/checkpoints-state.js'
import { failureCause } from '../lib/checkpoints.js'
import { COMMIT_IDENTITY, createLocalCheckpointsService, createLocalSubprocess, fileToolChange, runGit } from './checkpoints-spawn.mjs'

const write = (path, text) => writeFile(path, text, 'utf8')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * 搭一套服务场景：真 git 或普通目录当工作区、可注入的运行态表。fault 每起一条子进程问一次，
 * 答 { exitCode, stderr } 时这一条不真跑、直接按这个结果结束。
 * @param {{ cwd?: string, initGit?: boolean, maxFileMB?: number, maxStoreMB?: number, waitSeconds?: number, slowMs?: number, fault?: (argv: string[]) => { exitCode: number, stderr: string } | undefined, clock?: () => number }} [options]
 * @returns 情景。
 */
async function restoreScenario(options = {}) {
  // 故障按路径注入，要和插件解析后的路径一致。macOS 的默认临时目录是符号链接，先取真实路径。
  const work = mkdtempSync(join(realpathSync(tmpdir()), 'dwb-rst-'))
  const cwd = options.cwd ?? join(work, 'repo')
  if (options.initGit !== false) {
    const made = await runGit(work, ['init', cwd])
    assert.equal(made.exitCode, 0, made.stderr)
  } else {
    await mkdir(cwd, { recursive: true })
  }
  const home = join(work, 'dsh-home')
  const dataRoot = join(home, 'dsh-workbench', 'checkpoints')
  writeCheckpointsConfig(join(home, 'dsh-workbench'), {
    keepDays: 14, maxStoreMB: options.maxStoreMB ?? 2048, skipPresets: [], waitSeconds: options.waitSeconds ?? 5, maxFileMB: options.maxFileMB ?? 2,
  })
  const base = createLocalSubprocess({ home: join(work, 'git-home') })
  const subprocess = options.slowMs === undefined && options.fault === undefined ? base : {
    resolveExecutable: base.resolveExecutable,
    spawn(spec) {
      const injected = options.fault?.(spec.argv)
      if (injected !== undefined) {
        const output = text => ({ readFrom: () => ({ text, lossy: false }) })
        return { done: Promise.resolve({ exitCode: injected.exitCode }), collected: { stdout: output(''), stderr: output(injected.stderr) } }
      }
      const handle = base.spawn(spec)
      if (options.slowMs === undefined) return handle
      return {
        done: (async () => { await sleep(options.slowMs); return handle.done })(),
        collected: handle.collected,
      }
    },
  }
  const running = new Set()
  const warnLog = []
  const service = createLocalCheckpointsService({
    subprocess,
    fs: { processPath: target => target.path },
    agents: { get: id => (running.has(id) ? { status: 'running' } : undefined) },
    dataRoot,
    configDir: join(home, 'dsh-workbench'),
    clock: options.clock,
    logger: { warn: message => warnLog.push(message), info: () => {} },
  })
  return { work, cwd, home, dataRoot, service, running, warnLog }
}

/** 起一轮并等检查点存完，返回这一轮的 exec。 */
async function startTurn(service, sessionId, turn, cwd) {
  service.onSessionEvent({ id: sessionId, header: { cwd } }, { type: 'turn/start', seq: turn * 10, data: { turn } })
  const exec = { agent: { session: { id: sessionId } } }
  await service.onPreExecute(exec, () => 'ok')
  return exec
}

/** 文件工具改一个文件：fs 钩子先跑（捕获），放行后才真的改。 */
async function toolWrites(service, exec, path, text) {
  await fileToolChange(service, exec, path, text)
}

/**
 * e5、e5b 的场景：第 1 轮文件工具改了 lib/foo.js、新建了 lib/new.js（keep 时还改了工作区里的
 * keep.txt），之后用户把 lib 挪走，原地留一个指向工作区外 OUTSIDE 目录的符号链接。
 * @returns {Promise<{ ws: string, outside: string }>} 工作区和外面的目录。
 */
async function linkLibOutside(scene, { keep = false } = {}) {
  const ws = scene.cwd
  const outside = join(scene.work, 'OUTSIDE')
  await mkdir(join(ws, 'lib'), { recursive: true })
  await mkdir(outside)
  await write(join(ws, 'lib', 'foo.js'), 'workspace copy\n')
  await write(join(outside, 'foo.js'), 'OUTSIDE user data\n')
  await write(join(outside, 'new.js'), 'OUTSIDE new\n')
  if (keep) await write(join(ws, 'keep.txt'), 'v0\n')
  const exec = await startTurn(scene.service, 's1', 1, ws)
  await toolWrites(scene.service, exec, join(ws, 'lib', 'foo.js'), 'edited\n')
  await toolWrites(scene.service, exec, join(ws, 'lib', 'new.js'), 'agent new\n')
  if (keep) await toolWrites(scene.service, exec, join(ws, 'keep.txt'), 'edited\n')
  await rm(join(ws, 'lib'), { recursive: true })
  await symlink(outside, join(ws, 'lib'))
  return { ws, outside }
}

test('恢复：files 种类目录符号链接指到工作区外，跳过并标 unsafe-path（e5）', async () => {
  const scene = await restoreScenario({ initGit: false })
  try {
    const { ws, outside } = await linkLibOutside(scene)

    const preview = await (await scene.service.preview('s1', 1)).json()
    assert.equal(preview.ok, true)
    assert.deepEqual(preview.files.map(file => [file.path, file.action, file.reason]), [
      ['lib/foo.js', 'skip', 'unsafe-path'],
      ['lib/new.js', 'skip', 'unsafe-path'],
    ])
    assert.deepEqual(preview.counts, { restore: 0, delete: 0, skip: 2 })
    const restored = await (await scene.service.restore('s1', 1)).json()
    assert.equal(restored.ok, true)
    assert.deepEqual(restored.skipped.map(item => [item.path, item.reason]), [['lib/foo.js', 'unsafe-path'], ['lib/new.js', 'unsafe-path']])
    // 外面的文件一个都没动。
    assert.equal(await readFile(join(outside, 'foo.js'), 'utf8'), 'OUTSIDE user data\n')
    assert.equal(existsSync(join(outside, 'new.js')), true)
    // 全部跳过就是没有文件要改，不写撤销点（TC-004）。
    assert.equal(existsSync(join(scene.dataRoot, 's1', 'restore-v2.jsonl')), false, '全部跳过不写撤销点')
    // 工作区里的符号链接原样保留。
    assert.equal(lstatSync(join(ws, 'lib')).isSymbolicLink(), true)
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('恢复：files 种类同时有要恢复的文件时，撤销点只存工作区里的文件，撤销不碰外面（e5b）', async () => {
  const scene = await restoreScenario({ initGit: false })
  try {
    const { ws, outside } = await linkLibOutside(scene, { keep: true })
    const preview = await (await scene.service.preview('s1', 1)).json()
    assert.deepEqual(preview.counts, { restore: 1, delete: 0, skip: 2 })
    const restored = await (await scene.service.restore('s1', 1)).json()
    assert.equal(restored.restored, 1)
    assert.equal(await readFile(join(ws, 'keep.txt'), 'utf8'), 'v0\n')
    const undoPoint = (await createCheckpointsStore(scene.dataRoot).readRestore('s1'))
    assert.deepEqual(Object.keys(undoPoint.captures), ['keep.txt'], '撤销点不存外面的文件')
    const undone = await (await scene.service.undo('s1')).json()
    assert.equal(undone.ok, true)
    assert.equal(await readFile(join(ws, 'keep.txt'), 'utf8'), 'edited\n')
    assert.equal(await readFile(join(outside, 'foo.js'), 'utf8'), 'OUTSIDE user data\n')
    assert.equal(await readFile(join(outside, 'new.js'), 'utf8'), 'OUTSIDE new\n')
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('恢复：files 种类超过 maxFileMB 的当前文件不改不删，预览同标（e6）', async () => {
  const scene = await restoreScenario({ initGit: false, maxFileMB: 1 })
  try {
    const ws = scene.cwd
    const exec = await startTurn(scene.service, 's1', 1, ws)
    await toolWrites(scene.service, exec, join(ws, 'data.json'), '{"small":true}\n')
    await toolWrites(scene.service, exec, join(ws, 'big-new.log'), 'new')
    await write(join(ws, 'data.json'), 'x'.repeat(1.5 * 1024 * 1024))
    await write(join(ws, 'big-new.log'), 'y'.repeat(1.5 * 1024 * 1024))

    const preview = await (await scene.service.preview('s1', 1)).json()
    assert.deepEqual(preview.files.map(file => [file.path, file.action, file.reason]), [
      ['big-new.log', 'skip', 'oversized'],
      ['data.json', 'skip', 'oversized'],
    ])
    const restored = await (await scene.service.restore('s1', 1)).json()
    assert.equal(restored.restored, 0)
    assert.equal(statSync(join(ws, 'data.json')).size, 1.5 * 1024 * 1024, '改过的当前文件不被覆盖')
    assert.equal(existsSync(join(ws, 'big-new.log')), true, '超限的新文件不被删')
    // 撤销同样不碰它们。
    await scene.service.undo('s1')
    assert.equal(statSync(join(ws, 'data.json')).size, 1.5 * 1024 * 1024)
    assert.equal(existsSync(join(ws, 'big-new.log')), true)
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('恢复：files 用每条检查点自己的 root，不被后来的轮次改写（e1）', async () => {
  const work = mkdtempSync(join(realpathSync(tmpdir()), 'dwb-rst-'))
  try {
    const repo = join(work, 'repo')
    const sub = join(repo, 'sub')
    await runGit(work, ['init', repo])
    await mkdir(sub, { recursive: true })
    await write(join(sub, 'a.txt'), 'SUB original a\n')
    await write(join(repo, 'a.txt'), 'REPO-ROOT a\n')
    await write(join(repo, 'b.txt'), 'REPO-ROOT b\n')
    const home = join(work, 'dsh-home')
    const dataRoot = join(home, 'dsh-workbench', 'checkpoints')
    writeCheckpointsConfig(join(home, 'dsh-workbench'), { keepDays: 14, maxStoreMB: 2048, skipPresets: [], waitSeconds: 5, maxFileMB: 2 })
    const quiet = { warn: () => {}, info: () => {} }
    // 第一个服务：没有 git，第 1 轮记 files 种类（root 是 repo/sub）。
    const s1 = createLocalCheckpointsService({
      subprocess: { resolveExecutable: async () => { throw new Error('no git') }, spawn: () => { throw new Error('unused') } },
      fs: { processPath: target => target.path }, agents: { get: () => undefined },
      dataRoot, configDir: join(home, 'dsh-workbench'), logger: quiet,
    })
    const exec = await startTurn(s1, 's1', 1, sub)
    await toolWrites(s1, exec, join(sub, 'a.txt'), 'SUB edited\n')
    await toolWrites(s1, exec, join(sub, 'b.txt'), 'SUB new b\n')
    // 「重启」后有 git：第 2 轮是 git 种类，root 是 repo/。
    const s2 = createLocalCheckpointsService({
      subprocess: createLocalSubprocess({ home: join(work, 'git-home') }),
      fs: { processPath: target => target.path }, agents: { get: () => undefined },
      dataRoot, configDir: join(home, 'dsh-workbench'), logger: quiet,
    })
    await startTurn(s2, 's1', 2, sub)
    // 恢复第 1 轮：只用第 1 轮自己的 root（repo/sub），仓库根的文件不动。
    const preview = await (await s2.preview('s1', 1)).json()
    assert.equal(preview.kind, 'files')
    assert.equal(preview.root, await realpath(sub))
    const restored = await (await s2.restore('s1', 1)).json()
    assert.equal(restored.ok, true)
    assert.equal(await readFile(join(sub, 'a.txt'), 'utf8'), 'SUB original a\n')
    assert.equal(existsSync(join(sub, 'b.txt')), false)
    assert.equal(await readFile(join(repo, 'a.txt'), 'utf8'), 'REPO-ROOT a\n', '仓库根的别的文件不动')
    assert.equal(await readFile(join(repo, 'b.txt'), 'utf8'), 'REPO-ROOT b\n')
    // 撤销也用条目自己的 root。
    await s2.undo('s1')
    assert.equal(await readFile(join(sub, 'a.txt'), 'utf8'), 'SUB edited\n')
    assert.equal(existsSync(join(sub, 'b.txt')), true)
    assert.equal(await readFile(join(repo, 'b.txt'), 'utf8'), 'REPO-ROOT b\n')
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})

test('恢复：树里缺对象整个答 410，一个文件不碰（e15）', async () => {
  const scene = await restoreScenario({})
  try {
    const g = (...args) => runGit(scene.cwd, [...COMMIT_IDENTITY, ...args])
    await write(join(scene.cwd, 'keep.txt'), 'K1 committed\n')
    await g('add', '-A')
    await g('commit', '-m', 'one')
    await write(join(scene.cwd, 'pending.txt'), 'P1 untracked\n')
    await startTurn(scene.service, 's1', 1, scene.cwd)
    // 改历史再 gc：检查点树还引用的 blob 被清掉。
    await write(join(scene.cwd, 'keep.txt'), 'K2 amended\n')
    await g('add', '-A')
    await g('commit', '--amend', '-m', 'one-amended')
    await g('reflog', 'expire', '--expire=now', '--all')
    await g('gc', '--prune=now')
    await write(join(scene.cwd, 'later.txt'), 'created after\n')
    await write(join(scene.cwd, 'pending.txt'), 'P2 edited\n')
    for (const method of ['preview', 'restore']) {
      const response = await scene.service[method]('s1', 1)
      assert.equal(response.status, 410, `${method} 答 410 不是 500`)
      assert.equal((await response.json()).reason, 'expired')
    }
    assert.equal(await readFile(join(scene.cwd, 'later.txt'), 'utf8'), 'created after\n', '一个文件都不碰')
    assert.equal(await readFile(join(scene.cwd, 'pending.txt'), 'utf8'), 'P2 edited\n')
    assert.equal(await readFile(join(scene.cwd, 'keep.txt'), 'utf8'), 'K2 amended\n')
    assert.equal(existsSync(join(scene.dataRoot, 's1', 'restore-v2.jsonl')), false, '没有写撤销点')
    const listed = await (await scene.service.list('s1')).json()
    assert.equal(listed.undo, null)
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('恢复：做到一半失败写明已经改了哪些，撤销点留着能用', async () => {
  const scene = await restoreScenario({})
  try {
    // 检查点时仓库是空的；之后建 a.txt 和 locked/x.txt，再把 locked 目录改成不可写。
    await startTurn(scene.service, 's1', 1, scene.cwd)
    await write(join(scene.cwd, 'a.txt'), '新建的 a\n')
    await mkdir(join(scene.cwd, 'locked'))
    await write(join(scene.cwd, 'locked', 'x.txt'), 'locked file\n')
    await chmod(join(scene.cwd, 'locked'), 0o500)
    let response
    try {
      response = await scene.service.restore('s1', 1)
    } finally {
      await chmod(join(scene.cwd, 'locked'), 0o755)
    }
    assert.equal(response.status, 500)
    const body = await response.json()
    assert.equal(body.reason, 'failed')
    // 宿主只给原因码和数据：是恢复、已经改了哪些、错误码和参数；句子由网页端按界面语言写。
    assert.equal(body.operation, 'restore')
    assert.deepEqual(body.changed, ['a.txt'])
    assert.equal(body.errorCode, 'permission-denied')
    assert.match(body.errorParams.target, /locked/u)
    assert.equal(body.detail, undefined, '原始报错不出现在回答里')
    assert.match(scene.warnLog.join('\n'), /EACCES|permission denied/iu, '原始报错记进日志')
    assert.equal(existsSync(join(scene.cwd, 'a.txt')), false, 'a.txt 已经删掉')
    assert.equal(await readFile(join(scene.cwd, 'locked', 'x.txt'), 'utf8'), 'locked file\n', '删不动的还在')
    // 撤销点保留：撤销能把 a.txt 写回来。
    assert.equal(existsSync(join(scene.dataRoot, 's1', 'restore-v2.jsonl')), true)
    const undone = await (await scene.service.undo('s1')).json()
    assert.equal(undone.ok, true)
    assert.equal(await readFile(join(scene.cwd, 'a.txt'), 'utf8'), '新建的 a\n')
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('恢复：恢复期间新的一轮的工具等恢复结束，不抢着写（e22）', async () => {
  // 首轮没有工具，先等快照完成。恢复时每条 Git 命令延迟 200 ms，超过工具的一秒等待上限。
  const scene = await restoreScenario({ slowMs: 200, waitSeconds: 1 })
  try {
    await write(join(scene.cwd, 'a.txt'), 'v0\n')
    const session = { id: 's1', header: { cwd: scene.cwd } }
    scene.service.onSessionEvent(session, { type: 'turn/start', seq: 10, data: { turn: 1 } })
    scene.service.onSessionEvent(session, { type: 'turn/end', seq: 11, data: { turn: 1 } })
    assert.equal((await (await scene.service.list('s1')).json()).entries.length, 1)
    await write(join(scene.cwd, 'a.txt'), 'v1\n')
    const started = Date.now()
    let restoreDone = 0
    const restoring = scene.service.restore('s1', 1).then(async response => {
      restoreDone = Date.now() - started
      return response.json()
    })
    await sleep(250)
    // 用户在恢复进行中发了新消息：新的一轮开始，第一个工具要等恢复做完。
    const exec = { agent: { session: { id: 's1' } } }
    scene.service.onSessionEvent({ id: 's1', header: { cwd: scene.cwd } }, { type: 'turn/start', seq: 20, data: { turn: 2 } })
    await scene.service.onPreExecute(exec, () => 'ok')
    const released = Date.now() - started
    // 工具放行后立刻写一笔。
    await write(join(scene.cwd, 'a.txt'), 'v2 (new turn)\n')
    const restored = await restoring
    assert.equal(restored.ok, true)
    assert.ok(released >= restoreDone - 50, `第一个工具在恢复结束后才放行（放行 ${released} ms，恢复完成 ${restoreDone} ms）`)
    assert.equal(await readFile(join(scene.cwd, 'a.txt'), 'utf8'), 'v2 (new turn)\n', '恢复没有覆盖新的一轮写的文件')
  } finally {
    await scene.service.dispose()
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('恢复：恢复开始后再查一次运行中，新的一轮让恢复放弃（不碰文件）', async () => {
  const scene = await restoreScenario({ slowMs: 150 })
  try {
    await write(join(scene.cwd, 'a.txt'), 'v0\n')
    await startTurn(scene.service, 's1', 1, scene.cwd)
    await write(join(scene.cwd, 'a.txt'), 'v1\n')
    // 第 2 轮的检查点先排上（每条 git 150 ms），恢复排在它后面。
    scene.service.onSessionEvent({ id: 's1', header: { cwd: scene.cwd } }, { type: 'turn/start', seq: 20, data: { turn: 2 } })
    const restoring = scene.service.restore('s1', 1)
    await sleep(250)
    // 恢复还在排队，用户这时发了新消息：会话变成运行中。
    scene.running.add('s1')
    const response = await restoring
    assert.equal(response.status, 409)
    assert.equal((await response.json()).reason, 'running')
    assert.equal(await readFile(join(scene.cwd, 'a.txt'), 'utf8'), 'v1\n', '恢复没碰文件')
    assert.equal(existsSync(join(scene.dataRoot, 's1', 'restore-v2.jsonl')), false, '没写撤销点')
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('恢复：不清会话工作目录和它的祖先（e3）', async () => {
  const work = mkdtempSync(join(realpathSync(tmpdir()), 'dwb-rst-'))
  try {
    const repo = join(work, 'repo')
    await runGit(work, ['init', repo])
    const cwd = join(repo, 'newpkg', 'src')
    await write(join(repo, 'README.md'), 'x\n')
    await mkdir(cwd, { recursive: true })
    const home = join(work, 'dsh-home')
    const dataRoot = join(home, 'dsh-workbench', 'checkpoints')
    writeCheckpointsConfig(join(home, 'dsh-workbench'), { keepDays: 14, maxStoreMB: 2048, skipPresets: [], waitSeconds: 5, maxFileMB: 2 })
    const service = createLocalCheckpointsService({
      subprocess: createLocalSubprocess({ home: join(work, 'git-home') }),
      fs: { processPath: target => target.path },
      agents: { get: () => undefined },
      dataRoot, configDir: join(home, 'dsh-workbench'),
      logger: { warn: () => {}, info: () => {} },
    })
    await startTurn(service, 's1', 1, cwd)
    await write(join(cwd, 'index.js'), 'agent made this\n')
    const restored = await (await service.restore('s1', 1)).json()
    assert.equal(restored.ok, true)
    assert.equal(existsSync(join(cwd, 'index.js')), false)
    assert.equal(existsSync(cwd), true, '会话工作目录还在')
    assert.equal(existsSync(join(repo, 'newpkg')), true, '祖先目录还在')
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})

test('恢复：预览和恢复用同一个计划（.gitignore 改过，e16）', async () => {
  const scene = await restoreScenario({})
  try {
    await write(join(scene.cwd, '.gitignore'), 'keep.log\n')
    await write(join(scene.cwd, 'b'), 'b was a file\n')
    await write(join(scene.cwd, 'x.txt'), 'x\n')
    await startTurn(scene.service, 's1', 1, scene.cwd)
    // 之后：b 变成装着被忽略文件的目录，.gitignore 清空。
    await rm(join(scene.cwd, 'b'))
    await mkdir(join(scene.cwd, 'b'))
    await write(join(scene.cwd, 'b', 'keep.log'), 'user log\n')
    await write(join(scene.cwd, '.gitignore'), '')

    const preview = await (await scene.service.preview('s1', 1)).json()
    assert.equal(preview.ok, true)
    const actions = preview.files.map(file => [file.path, file.action, file.reason ?? ''])
    assert.deepEqual(actions, [
      ['.gitignore', 'restore', ''],
      ['b/keep.log', 'skip', 'ignored-before'],
      ['b', 'skip', 'ignored-inside'],
    ])
    assert.deepEqual(preview.counts, { restore: 1, delete: 0, skip: 2 })
    // 预览列出原先忽略的文件和不能替换的目录，恢复时两者都保留。
    const restored = await (await scene.service.restore('s1', 1)).json()
    assert.equal(restored.restored, 1)
    assert.deepEqual(restored.skipped, [{ path: 'b/keep.log', reason: 'ignored-before' }, { path: 'b', reason: 'ignored-inside' }])
    assert.equal(await readFile(join(scene.cwd, '.gitignore'), 'utf8'), 'keep.log\n')
    assert.equal(await readFile(join(scene.cwd, 'b', 'keep.log'), 'utf8'), 'user log\n', '被忽略的文件保留')
    assert.equal(existsSync(join(scene.cwd, 'x.txt')), true)
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('撤销：恢复之后工作区又改过，list 答 null、undo 答 409 undo-stale（e2）', async () => {
  const scene = await restoreScenario({})
  try {
    await write(join(scene.cwd, 'app.js'), 'v0\n')
    await startTurn(scene.service, 's1', 1, scene.cwd)
    await write(join(scene.cwd, 'app.js'), 'v1\n')
    await startTurn(scene.service, 's1', 2, scene.cwd)
    const restored = await (await scene.service.restore('s1', 1)).json()
    assert.equal(restored.ok, true)
    assert.equal(await readFile(join(scene.cwd, 'app.js'), 'utf8'), 'v0\n')
    // 用户接着干：新的一轮跑了，写了不少新东西。
    await startTurn(scene.service, 's1', 3, scene.cwd)
    await write(join(scene.cwd, 'app.js'), 'v2 NEW WORK\n')
    await write(join(scene.cwd, 'new-module.js'), 'brand new\n')
    let listed = await (await scene.service.list('s1')).json()
    assert.equal(listed.undo, null, '过期的撤销不再提供')
    const response = await scene.service.undo('s1')
    assert.equal(response.status, 409)
    assert.equal((await response.json()).reason, 'undo-stale')
    assert.equal(await readFile(join(scene.cwd, 'app.js'), 'utf8'), 'v2 NEW WORK\n', '新工作没有被撤销掉')
    assert.equal(existsSync(join(scene.cwd, 'new-module.js')), true)
    // 撤销点还在（没有清掉），但一直答过期。
    listed = await (await scene.service.list('s1')).json()
    assert.equal(listed.undo, null)
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('撤销：files 种类恢复之后文件被手改，undo 答 409（真核对，不靠内存标记）', async () => {
  const scene = await restoreScenario({ initGit: false })
  try {
    const ws = join(scene.work, 'workspace')
    await mkdir(ws, { recursive: true })
    const service = createLocalCheckpointsService({
      subprocess: createLocalSubprocess({ home: join(scene.work, 'git-home') }),
      fs: { processPath: target => target.path },
      agents: { get: () => undefined },
      dataRoot: scene.dataRoot,
      configDir: join(scene.home, 'dsh-workbench'),
      logger: { warn: () => {}, info: () => {} },
    })
    const exec = await startTurn(service, 's1', 1, ws)
    await toolWrites(service, exec, join(ws, 'a.txt'), '改了\n')
    await (await service.restore('s1', 1)).json()
    // 不经过任何工具，直接手改。list 只看盘上的检查点时间，手改看不出来，
    // undo 还列着；undo 路由里 afterCaptures 的真核对兜底，点了才答过期。
    await write(join(ws, 'a.txt'), '手工改的\n')
    let listed = await (await service.list('s1')).json()
    assert.notEqual(listed.undo, null, '没有新检查点，list 的 undo 还在（手改由 undo 路由核对）')
    const response = await service.undo('s1')
    assert.equal(response.status, 409)
    assert.equal((await response.json()).reason, 'undo-stale')
    assert.equal(await readFile(join(ws, 'a.txt'), 'utf8'), '手工改的\n')
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('撤销：成功后撤销点清掉，list 的 undo 回到 null，再撤销答 404', async () => {
  const scene = await restoreScenario({})
  try {
    await write(join(scene.cwd, 'app.js'), 'v0\n')
    await startTurn(scene.service, 's1', 1, scene.cwd)
    await write(join(scene.cwd, 'app.js'), 'v1\n')
    await startTurn(scene.service, 's1', 2, scene.cwd)
    await (await scene.service.restore('s1', 1)).json()
    assert.equal(await readFile(join(scene.cwd, 'app.js'), 'utf8'), 'v0\n')
    const undone = await (await scene.service.undo('s1')).json()
    assert.equal(undone.ok, true)
    assert.equal(await readFile(join(scene.cwd, 'app.js'), 'utf8'), 'v1\n')
    const listed = await (await scene.service.list('s1')).json()
    assert.equal(listed.undo, null)
    const again = await scene.service.undo('s1')
    assert.equal(again.status, 404)
    assert.equal((await again.json()).reason, 'no-checkpoint')
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('撤销：做到一半失败时答 500 failed，撤销点还在', { skip: process.getuid?.() === 0 }, async () => {
  const scene = await restoreScenario({})
  try {
    await write(join(scene.cwd, 'app.js'), 'v0\n')
    await startTurn(scene.service, 's1', 1, scene.cwd)
    await write(join(scene.cwd, 'app.js'), 'v1\n')
    await startTurn(scene.service, 's1', 2, scene.cwd)
    await (await scene.service.restore('s1', 1)).json()
    // 仓库根目录变成只读：撤销要把 app.js 写回 v1，写不进去。
    await chmod(scene.cwd, 0o555)
    try {
      const failed = await scene.service.undo('s1')
      assert.equal(failed.status, 500)
      const body = await failed.json()
      assert.equal(body.reason, 'failed')
      // 写回中途失败：是撤销、还没改动任何文件、具体失败路径和原因。
      assert.equal(body.operation, 'undo')
      assert.deepEqual(body.changed, [])
      assert.deepEqual(body.skipped, [{ path: 'app.js', reason: 'permission-denied' }])
    } finally {
      await chmod(scene.cwd, 0o755)
    }
    assert.equal(await readFile(join(scene.cwd, 'app.js'), 'utf8'), 'v0\n')
    const listed = await (await scene.service.list('s1')).json()
    assert.notEqual(listed.undo, null, '失败时撤销点留在盘上')
  } finally {
    await chmod(scene.cwd, 0o755).catch(() => {})
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('预览、恢复、撤销：工作目录已不在 git 仓库中时答 409 not-in-repo，带上工作目录，一个文件都不碰', async () => {
  const scene = await restoreScenario({})
  try {
    await write(join(scene.cwd, 'app.js'), 'v0\n')
    await startTurn(scene.service, 's1', 1, scene.cwd)
    await write(join(scene.cwd, 'app.js'), 'v1\n')
    await startTurn(scene.service, 's1', 2, scene.cwd)
    assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
    // 仓库被删掉（.git 不在了），工作目录还在：git rev-parse 答 not a git repository。
    await rm(join(scene.cwd, '.git'), { recursive: true, force: true })
    for (const [name, call] of [['preview', () => scene.service.preview('s1', 1)], ['restore', () => scene.service.restore('s1', 1)], ['undo', () => scene.service.undo('s1')]]) {
      const response = await call()
      assert.equal(response.status, 409, name)
      const body = await response.json()
      assert.equal(body.reason, 'not-in-repo', name)
      assert.equal(body.cwd, scene.cwd, name)
    }
    assert.equal(await readFile(join(scene.cwd, 'app.js'), 'utf8'), 'v0\n', '没有写回')
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})


test('TW-001 Git undo retains the original target tree after a failed write and can retry', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await restoreScenario({})
  t.after(async () => { await chmod(scene.cwd, 0o755); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const path = join(scene.cwd, 'app.js')
  await write(path, 'checkpoint\n')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  await write(path, 'before restore\n')
  await scene.service.restore('s1', 1)
  const target = (await createCheckpointsStore(scene.dataRoot).readRestore('s1')).captures
  await chmod(scene.cwd, 0o555)
  assert.equal((await scene.service.undo('s1')).status, 500)
  assert.deepEqual((await createCheckpointsStore(scene.dataRoot).readRestore('s1')).captures, target)
  await chmod(scene.cwd, 0o755)
  assert.equal((await scene.service.undo('s1')).status, 200)
  assert.equal(await readFile(path, 'utf8'), 'before restore\n')
})

test('TW-001 Git undo keeps skipped targets retryable without deleting ignored files', async t => {
  const scene = await restoreScenario({})
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const path = join(scene.cwd, 'shape')
  await write(join(scene.cwd, '.gitignore'), 'shape/\n')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  await write(path, 'before restore\n')
  assert.equal((await scene.service.restore('s1', 1)).status, 200)
  const target = (await createCheckpointsStore(scene.dataRoot).readRestore('s1')).captures
  await mkdir(path)
  await write(join(path, 'keep.txt'), 'ignored fixture\n')
  const failed = await scene.service.undo('s1')
  assert.equal(failed.status, 409)
  assert.ok((await failed.json()).skipped.some(item => item.path === 'shape'))
  assert.deepEqual((await createCheckpointsStore(scene.dataRoot).readRestore('s1')).captures, target)
  assert.equal(await readFile(join(path, 'keep.txt'), 'utf8'), 'ignored fixture\n')
  await rm(path, { recursive: true })
  assert.equal((await scene.service.undo('s1')).status, 200)
  assert.equal(await readFile(path, 'utf8'), 'before restore\n')
})

// 在日志的实际写入边界模拟故障。即使 Git 再也无法构建整树也能按已落盘的文件撤销。
async function failRecord(key, run) {
  const original = fs.appendFile
  let fired = false
  fs.appendFile = async (path, line, ...args) => {
    if (!fired && path.endsWith('restore-v2.jsonl') && JSON.parse(line)[key]) {
      fired = true
      throw Object.assign(new Error('日志已满'), { code: 'ENOSPC' })
    }
    return original(path, line, ...args)
  }
  syncBuiltinESMExports()
  try { return await run() } finally {
    fs.appendFile = original
    syncBuiltinESMExports()
    assert.ok(fired)
  }
}

for (const key of ['written','done']) {
  test('写回后的日志追加失败，仍能核实发布状态并撤销 ' + key, async t => {
    let forbidSnapshot = false
    const scene = await restoreScenario({ fault: argv => forbidSnapshot && argv.includes('write-tree')
      ? { exitCode: 128, stderr: '不能再做整树快照' } : undefined })
    t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
    const file = join(scene.cwd, 'app.js')
    await write(file, 'before')
    await startTurn(scene.service, 's1', 1, scene.cwd)
    await write(file, 'after')
    const result = await failRecord(key, () => scene.service.restore('s1', 1))
    const body = await result.json()
    assert.equal(await readFile(file, 'utf8'), 'before')
    if (key === 'done') assert.equal(body.afterIncomplete, true)
    else {
      assert.equal(result.status, 500)
      assert.deepEqual(body.changed, ['app.js'])
      assert.deepEqual(body.skipped, [])
      assert.deepEqual(body.receiptError, { path: 'app.js', reason: 'disk-full' })
    }
    forbidSnapshot = true
    assert.equal((await scene.service.undo('s1', body.undoId)).status, 200)
    assert.equal(await readFile(file, 'utf8'), 'after')
  })
}


test('git 种类：恢复中途失败后重试，撤销点沿用第一次恢复之前的，撤销回到那时', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await restoreScenario({})
  const locked = join(scene.cwd, 'locked')
  t.after(async () => { await chmod(locked, 0o755); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await mkdir(locked)
  await write(join(scene.cwd, 'a.txt'), 'a1\n')
  await write(join(locked, 'b.txt'), 'b1\n')
  await write(join(scene.cwd, 'z.txt'), 'z1\n')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  await write(join(scene.cwd, 'a.txt'), 'a2\n')
  await write(join(locked, 'b.txt'), 'b2\n')
  await write(join(scene.cwd, 'z.txt'), 'z2\n')
  await write(join(scene.cwd, 'later.txt'), '检查点之后新建\n')
  // locked 只读：逐文件写回 写了 a.txt、z.txt，删不掉旧的 b.txt，恢复中途失败。
  await chmod(locked, 0o555)
  const failed = await (await scene.service.restore('s1', 1)).json()
  assert.equal(failed.operation, 'restore')
  assert.deepEqual(failed.changed, ['later.txt', 'a.txt', 'z.txt'])
  await chmod(locked, 0o755)
  // 重试：这时工作区是写了一半的样子，撤销点不能拿它顶掉恢复之前的状态。
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  assert.equal(await readFile(join(locked, 'b.txt'), 'utf8'), 'b1\n')
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readFile(join(scene.cwd, 'a.txt'), 'utf8'), 'a2\n')
  assert.equal(await readFile(join(locked, 'b.txt'), 'utf8'), 'b2\n')
  assert.equal(await readFile(join(scene.cwd, 'z.txt'), 'utf8'), 'z2\n')
  assert.equal(await readFile(join(scene.cwd, 'later.txt'), 'utf8'), '检查点之后新建\n')
})

test('git 种类：恢复中途失败（真写了文件）之后又跑过一轮，没做完的标记失效，再恢复存现在的状态，撤销回到这次恢复之前', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await restoreScenario({})
  t.after(async () => { await chmod(join(scene.cwd, 'locked'), 0o755); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  // 第一次恢复真写了 a.txt、z.txt，删了 later.txt，locked/b.txt 没写成。
  await interruptedGitRestore(scene)
  assert.equal(await readIn(scene, 'a.txt'), 'a1\n')
  // 新的一轮改了 z.txt：本会话有了新检查点，第一次恢复的标记失效（第二轮第 7 条）。
  await startTurn(scene.service, 's1', 2, scene.cwd)
  await write(join(scene.cwd, 'z.txt'), 'z 第 2 轮写的\n')
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  assert.equal(await readIn(scene, 'locked/b.txt'), 'b1\n')
  assert.equal(await readIn(scene, 'z.txt'), 'z1\n')
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  // 回到第二次恢复之前：第 2 轮的改动在，第一次恢复写过的保持那时的样子。
  assert.equal(await readIn(scene, 'z.txt'), 'z 第 2 轮写的\n')
  assert.equal(await readIn(scene, 'locked/b.txt'), 'b2\n')
  assert.equal(await readIn(scene, 'a.txt'), 'a1\n')
  assert.equal(await readIn(scene, 'later.txt'), null)
})

test('git 种类：上一次恢复做完了，再恢复另一轮照常存现在的状态，撤销回到这次恢复之前', async t => {
  const scene = await restoreScenario({})
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await write(join(scene.cwd, 'app.js'), 'v0\n')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  await write(join(scene.cwd, 'app.js'), 'v1\n')
  await startTurn(scene.service, 's1', 2, scene.cwd)
  await write(join(scene.cwd, 'app.js'), 'v2\n')
  assert.equal((await (await scene.service.restore('s1', 2)).json()).ok, true)
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  assert.equal(await readFile(join(scene.cwd, 'app.js'), 'utf8'), 'v0\n')
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readFile(join(scene.cwd, 'app.js'), 'utf8'), 'v1\n')
})

// ---- 按路径合成撤销点，出错之后的改动撤销后还在 ----

/**
 * git 场景里做一次中途失败的恢复：第 1 轮检查点时 a.txt=a1、locked/b.txt=b1、z.txt=z1，之后改成
 * a2、b2、z2，另建 later.txt。locked 只读时恢复第 1 轮：later.txt 删了，逐文件写回 写了 a.txt、
 * z.txt，删不掉旧的 b.txt，中途失败；之后放开 locked。
 * @returns {Promise<string>} locked 目录。
 */
async function interruptedGitRestore(scene, sessionId = 's1') {
  const locked = join(scene.cwd, 'locked')
  await mkdir(locked)
  await write(join(scene.cwd, 'a.txt'), 'a1\n')
  await write(join(locked, 'b.txt'), 'b1\n')
  await write(join(scene.cwd, 'z.txt'), 'z1\n')
  await startTurn(scene.service, sessionId, 1, scene.cwd)
  await write(join(scene.cwd, 'a.txt'), 'a2\n')
  await write(join(locked, 'b.txt'), 'b2\n')
  await write(join(scene.cwd, 'z.txt'), 'z2\n')
  await write(join(scene.cwd, 'later.txt'), 'later\n')
  await chmod(locked, 0o555)
  try {
    const failed = await (await scene.service.restore(sessionId, 1)).json()
    assert.equal(failed.operation, 'restore')
  } finally {
    await chmod(locked, 0o755)
  }
  return locked
}

/** 读工作区里的一个文件；不存在时答 null。 */
const readIn = (scene, path) => readFile(join(scene.cwd, path), 'utf8').catch(() => null)

test('git 种类：恢复中途失败后手改、新建了文件（没开新的一轮），重试再撤销，这些改动都在（G1）', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await restoreScenario({})
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await interruptedGitRestore(scene)
  await write(join(scene.cwd, 'z.txt'), 'z 手改\n')
  await write(join(scene.cwd, 'notes.txt'), '笔记\n')
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  assert.equal(await readIn(scene, 'notes.txt'), null, '重试删掉了检查点之后才有的 notes.txt')
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readIn(scene, 'notes.txt'), '笔记\n')
  assert.equal(await readIn(scene, 'z.txt'), 'z 手改\n')
  assert.equal(await readIn(scene, 'a.txt'), 'a2\n')
  assert.equal(await readIn(scene, 'locked/b.txt'), 'b2\n')
  assert.equal(await readIn(scene, 'later.txt'), 'later\n')
})

test('git 种类：恢复中途失败后同一仓库的另一个会话跑了一轮、写了文件，重试再撤销，那个文件还在（G2）', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await restoreScenario({})
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await interruptedGitRestore(scene)
  await startTurn(scene.service, 's2', 1, scene.cwd)
  await write(join(scene.cwd, 's2work.txt'), 's2 写的\n')
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  assert.equal(await readIn(scene, 's2work.txt'), null)
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readIn(scene, 's2work.txt'), 's2 写的\n')
  assert.equal(await readIn(scene, 'a.txt'), 'a2\n')
  assert.equal(await readIn(scene, 'locked/b.txt'), 'b2\n')
})

test('git 种类：检查点占用满、新的一轮没存检查点，那一轮写的文件在重试、撤销之后还在（G3）', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await restoreScenario({ maxStoreMB: 1 })
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  // 1.5 MiB 随机内容进第 1 轮的快照：这个会话占用超过 1 MB，之后的轮次不再存检查点。
  await writeFile(join(scene.cwd, 'big.bin'), randomBytes(1.5 * 1024 * 1024))
  await interruptedGitRestore(scene)
  await startTurn(scene.service, 's1', 2, scene.cwd)
  assert.deepEqual((await (await scene.service.list('s1')).json()).entries.map(entry => entry.turn), [1], '第 2 轮没存检查点')
  await write(join(scene.cwd, 'turn2.txt'), '第 2 轮写的\n')
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  assert.equal(await readIn(scene, 'turn2.txt'), null)
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readIn(scene, 'turn2.txt'), '第 2 轮写的\n')
  assert.equal(await readIn(scene, 'a.txt'), 'a2\n')
})

test('中断时仅已写入文件进撤销记录，重试不丢后续手改', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await restoreScenario({})
  t.after(async () => { await chmod(join(scene.cwd, 'locked'), 0o755); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const locked = join(scene.cwd, 'locked')
  await mkdir(locked)
  await write(join(scene.cwd, 'a.txt'), 'a1\n')
  await write(join(locked, 'b.txt'), 'b1\n')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  await write(join(scene.cwd, 'a.txt'), 'a2\n')
  await write(join(locked, 'b.txt'), 'b2\n')
  await chmod(locked, 0o555)

  const failed = await (await scene.service.restore('s1', 1)).json()

  await chmod(locked, 0o755)
  assert.deepEqual(failed.changed, ['a.txt'])
  const point = await createCheckpointsStore(scene.dataRoot).readRestore('s1')
  assert.equal(point.interrupted, 'restore')
  assert.deepEqual(Object.keys(point.captures), ['a.txt'])
  assert.equal(await readIn(scene, 'a.txt'), 'a1\n')
  await write(join(scene.cwd, 'notes.txt'), '笔记\n')
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readIn(scene, 'a.txt'), 'a2\n')
  assert.equal(await readIn(scene, 'locked/b.txt'), 'b2\n')
  assert.equal(await readIn(scene, 'notes.txt'), '笔记\n')
})

test('git 种类：撤销中途失败后改去恢复，再撤销回到第一次恢复之前（U1）', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await restoreScenario({})
  const locked = join(scene.cwd, 'locked')
  t.after(async () => { await chmod(locked, 0o755); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await mkdir(locked)
  await write(join(scene.cwd, 'a.txt'), 'a1\n')
  await write(join(locked, 'b.txt'), 'b1\n')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  await write(join(scene.cwd, 'a.txt'), 'a2\n')
  await write(join(locked, 'b.txt'), 'b2\n')
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  // locked 只读时撤销：a.txt 撤回了 a2，locked/b.txt 还是恢复出来的 b1。
  await chmod(locked, 0o555)
  assert.equal((await scene.service.undo('s1')).status, 500)
  await chmod(locked, 0o755)
  assert.equal(await readIn(scene, 'a.txt'), 'a2\n')
  assert.equal(await readIn(scene, 'locked/b.txt'), 'b1\n')
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readIn(scene, 'a.txt'), 'a2\n')
  assert.equal(await readIn(scene, 'locked/b.txt'), 'b2\n')
})

test('撤销副本丢失只拦住此项，恢复副本后能重试', async t => {
  const scene = await restoreScenario({})
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const store = createCheckpointsStore(scene.dataRoot)
  for (const n of ['a','b']) await write(join(scene.cwd, n), 'old')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  for (const n of ['a','b']) await write(join(scene.cwd, n), n)
  await scene.service.restore('s1', 1)
  const point = await store.readRestore('s1')
  const copy = join(store.capturesDir('s1'), point.captures.a.sha1)
  await fs.rename(copy, copy + '.moved')
  const failure = await (await scene.service.undo('s1')).json()
  assert.equal(failure.ok, false)
  assert.equal(failure.skipped[0].path, 'a')
  assert.equal(await readIn(scene, 'a'), 'old')
  assert.equal(await readIn(scene, 'b'), 'b')
  await fs.rename(copy + '.moved', copy)
  assert.equal((await scene.service.undo('s1')).status, 200)
  assert.equal(await readIn(scene, 'a'), 'a')
})

test('种类不同时不沿用：git 种类恢复中途失败后仓库没了，files 种类的恢复照常存现在的状态', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await restoreScenario({})
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await interruptedGitRestore(scene)
  await rm(join(scene.cwd, '.git'), { recursive: true, force: true })
  // 仓库没了：第 2 轮记 files 种类，文件工具新建 x.txt。
  const exec = await startTurn(scene.service, 's1', 2, scene.cwd)
  await toolWrites(scene.service, exec, join(scene.cwd, 'x.txt'), 'x\n')
  const restored = await scene.service.restore('s1', 2)
  assert.equal(restored.status, 200)
  assert.equal(await readIn(scene, 'x.txt'), null)
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readIn(scene, 'x.txt'), 'x\n')
})

// ---- 撤销没做完时的撤销进度 ----

test('git 种类：撤销没做完、撤销进度写不进撤销点时，回答带 undoPointError（不再只记日志）', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await restoreScenario({})
  const locked = join(scene.cwd, 'locked')
  t.after(async () => { await chmod(locked, 0o755); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await mkdir(locked)
  await write(join(scene.cwd, 'a.txt'), 'a1\n')
  await write(join(locked, 'b.txt'), 'b1\n')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  await write(join(scene.cwd, 'a.txt'), 'a2\n')
  await write(join(locked, 'b.txt'), 'b2\n')
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  const failed = await failRecord('written', () => scene.service.undo('s1'))
  assert.equal(failed.status, 500)
  const body = await failed.json()
  assert.equal(body.operation, 'undo')
  assert.equal(typeof body.undoPointError.errorCode, 'string')
  assert.doesNotMatch(JSON.stringify(body), /日志已满/u)
  await write(join(scene.cwd, 'a.txt'), 'hand edit')
  assert.equal((await scene.service.undo('s1')).status, 200)
  assert.equal(await readIn(scene, 'a.txt'), 'hand edit')
  assert.equal(await readIn(scene, 'locked/b.txt'), 'b2\n')
})

test('部分撤销后只保留尚未成功的路径及其预期内容', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await restoreScenario({})
  const locked = join(scene.cwd, 'locked')
  t.after(async () => { await chmod(locked, 0o755); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await mkdir(locked)
  await write(join(scene.cwd, 'a.txt'), 'a1\n')
  await write(join(locked, 'b.txt'), 'b1\n')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  await write(join(scene.cwd, 'a.txt'), 'a2\n')
  await write(join(locked, 'b.txt'), 'b2\n')
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  await chmod(locked, 0o555)

  assert.equal((await scene.service.undo('s1')).status, 500)

  await chmod(locked, 0o755)
  const kept = (await createCheckpointsStore(scene.dataRoot).readRestore('s1'))
  assert.equal(kept.interrupted, 'undo')
  assert.deepEqual(Object.keys(kept.afterCaptures), ['locked/b.txt'])
  await write(join(scene.cwd, 'a.txt'), '外部编辑')
  assert.equal((await scene.service.undo('s1')).status, 200)
  assert.equal(await readIn(scene, 'a.txt'), '外部编辑')
  assert.equal(await readFile(join(locked, 'b.txt'), 'utf8'), 'b2\n')
})

test('Git 恢复按字面匹配以冒号开头的文件名，保留原先忽略的文件并删除新增文件', async t => {
  const scene = await restoreScenario()
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const names = [':!log', ':(glob)log', ':x']
  const rules = names.join('\n') + '\n'
  await write(join(scene.cwd, '.gitignore'), rules)
  for (const name of names) await write(join(scene.cwd, name), 'private')
  await write(join(scene.cwd, 'other'), 'original')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  await write(join(scene.cwd, '.gitignore'), '')
  await write(join(scene.cwd, 'other'), 'latest')
  await write(join(scene.cwd, ':(glob)new'), 'new')
  const preview = await (await scene.service.preview('s1', 1)).json()
  assert.equal(preview.ok, true, scene.warnLog.join('\n'))
  assert.deepEqual(preview.counts, { restore: 2, delete: 1, skip: 3 })
  assert.deepEqual(preview.files.filter(file => file.reason === 'ignored-before').map(file => file.path), names)
  const restored = await (await scene.service.restore('s1', 1)).json()
  assert.equal(restored.ok, true)
  assert.deepEqual(restored.skipped, names.map(path => ({ path, reason: 'ignored-before' })))
  for (const name of names) assert.equal(await readIn(scene, name), 'private')
  assert.equal(await readIn(scene, 'other'), 'original')
  assert.equal(existsSync(join(scene.cwd, ':(glob)new')), false)
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readIn(scene, ':(glob)new'), 'new')
  assert.equal(await readIn(scene, 'other'), 'latest')
})

test('Git 保存时跳过的路径在取消 skip-worktree 后仍保留，文件与目录互换也不删除关联项', async t => {
  const scene = await restoreScenario()
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const git = async (...args) => {
    const result = await runGit(scene.cwd, args)
    assert.equal(result.exitCode, 0, result.stderr)
  }
  const file = name => join(scene.cwd, name)
  const skipped = ['edited', 'missing', 'folder', 'parent/child']
  const all = [...skipped, 'still', 'regular', 'assumed']
  await mkdir(file('parent'))
  for (const name of all) await write(file(name), 'INDEX')
  await git('add', '-A')
  await git('update-index', '--skip-worktree', ...skipped, 'still')
  await git('update-index', '--assume-unchanged', 'assumed')
  for (const name of all) await write(file(name), 'ORIGINAL')
  await rm(file('missing'))
  const index = await readFile(file('.git/index'))
  await startTurn(scene.service, 's1', 1, scene.cwd)
  assert.deepEqual(await readFile(file('.git/index')), index)
  await git('update-index', '--no-skip-worktree', ...skipped)
  await rm(file('folder'))
  await mkdir(file('folder'))
  await rm(file('parent'), { recursive: true })
  const keep = ['edited', 'missing', 'still', 'folder/new', 'parent']
  for (const name of [...keep, 'regular', 'assumed', 'added']) await write(file(name), 'LATEST')
  const updated = await readFile(file('.git/index'))
  const preview = await (await scene.service.preview('s1', 1)).json()
  for (const path of skipped) assert.equal(preview.files.find(row => row.path === path)?.reason, 'sparse-before', path)
  assert.deepEqual(preview.files.filter(row => row.action === 'delete').map(row => row.path), ['added'])
  const restored = await (await scene.service.restore('s1', 1)).json()
  assert.equal(restored.ok, true)
  for (const path of skipped) assert.ok(restored.skipped.some(row => row.path === path && row.reason === 'sparse-before'))
  for (const path of keep) assert.equal(await readIn(scene, path), 'LATEST')
  for (const path of ['regular', 'assumed']) assert.equal(await readIn(scene, path), 'ORIGINAL')
  assert.equal(await readIn(scene, 'added'), null)
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  for (const path of [...keep, 'regular', 'assumed', 'added']) assert.equal(await readIn(scene, path), 'LATEST')
  assert.deepEqual(await readFile(file('.git/index')), updated)
})

for (const configured of [false, true]) test(`Git 恢复沿用保存时的仓库排除规则、全局规则和未入树的 .gitignore（自定义全局路径：${configured}）`, async t => {
  const scene = await restoreScenario()
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const home = join(scene.work, 'git-home')
  const file = name => join(scene.cwd, name)
  const global = join(home, configured ? 'custom rules' : '.config/git/ignore')
  const local = file('.git/info/exclude')
  await mkdir(join(home, '.config/git'), { recursive: true })
  if (configured) assert.equal((await runGit(scene.cwd, ['config', '--global', 'core.excludesFile', global], { home })).exitCode, 0)
  await write(global, 'global.log\n*.tmp\n')
  await write(local, 'local.log\n!allowed.tmp\nsub/.gitignore\n')
  await write(file('.gitignore'), '.gitignore\nself.log\n')
  await mkdir(file('sub'))
  await write(file('sub/.gitignore'), 'hidden.log\n')
  const keep = ['global.log', 'local.log', 'self.log', 'sub/hidden.log']
  for (const path of keep) await write(file(path), 'original')
  await write(file('other'), 'original')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  await write(local, 'tracked\n')
  await write(global, '')
  await write(file('.gitignore'), '.gitignore\n')
  await write(file('sub/.gitignore'), '')
  for (const path of [...keep, 'other', 'allowed.tmp', 'tracked']) await write(file(path), 'latest')
  assert.equal((await runGit(scene.cwd, ['add', '-f', 'tracked'], { home })).exitCode, 0)
  const preview = await (await scene.service.preview('s1', 1)).json()
  for (const path of keep) assert.equal(preview.files.find(row => row.path === path)?.reason, 'ignored-before', path)
  assert.deepEqual(preview.files.filter(row => row.action === 'delete').map(row => row.path), ['allowed.tmp', 'tracked'])
  const restored = await (await scene.service.restore('s1', 1)).json()
  assert.equal(restored.ok, true)
  for (const path of keep) assert.equal(await readIn(scene, path), 'latest')
  assert.equal(await readIn(scene, 'other'), 'original')
  assert.equal(await readIn(scene, 'allowed.tmp'), null)
  assert.equal(await readIn(scene, 'tracked'), null)
  assert.equal(await readFile(global, 'utf8'), '')
  assert.equal(await readFile(local, 'utf8'), 'tracked\n')
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  for (const path of [...keep, 'other', 'allowed.tmp', 'tracked']) assert.equal(await readIn(scene, path), 'latest')
})

test('Git 恢复保留状态改变时间早于轮初的文件，新增文件的旧修改时间不影响删除', async t => {
  const scene = await restoreScenario()
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const other = join(scene.work, 'other')
  await mkdir(other)
  await write(join(other, 'old'), 'original')
  await mkdir(join(scene.cwd, 'moved/old'), { recursive: true })
  await write(join(scene.cwd, 'moved/old/child'), 'child')
  const before = (await fs.lstat(join(other, 'old'))).ctimeMs
  await sleep(5)
  await startTurn(scene.service, 's1', 1, scene.cwd)
  await fs.rename(join(scene.cwd, 'moved'), join(scene.work, 'previous'))
  await fs.rename(other, join(scene.cwd, 'moved'))
  const added = join(scene.cwd, 'added')
  await write(added, 'new')
  await fs.utimes(added, 1, 1)
  assert.equal((await fs.lstat(join(scene.cwd, 'moved/old'))).ctimeMs, before)
  const preview = await (await scene.service.preview('s1', 1)).json()
  assert.equal(preview.files.find(row => row.path === 'moved/old')?.reason, 'predates-checkpoint')
  const restored = await (await scene.service.restore('s1', 1)).json()
  assert.deepEqual(restored.skipped, [
    { path: 'moved/old', reason: 'predates-checkpoint' },
    { path: 'moved/old/child', reason: 'path-blocked' },
  ])
  assert.equal(await readIn(scene, 'moved/old'), 'original')
  assert.equal(await readIn(scene, 'added'), null)
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readIn(scene, 'added'), 'new')
})

test('旧 Git 检查点按保存时间保留原有文件，仍可恢复普通文件和删除新增文件', async t => {
  const scene = await restoreScenario()
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const file = name => join(scene.cwd, name)
  await write(file('.git/info/exclude'), 'local\n')
  await write(file('local'), 'private')
  await write(file('other'), 'original')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  const log = join(scene.dataRoot, 's1', 'checkpoints-v2.jsonl')
  const entry = JSON.parse(await readFile(log, 'utf8'))
  delete entry.startedAt
  delete entry.ignoreRules
  await write(log, JSON.stringify(entry) + '\n')
  await write(file('.git/info/exclude'), '')
  await write(file('other'), 'latest')
  await write(file('added'), 'new')
  assert.ok(statSync(file('local')).ctimeMs < entry.time)
  assert.ok(statSync(file('added')).ctimeMs >= entry.time)

  const preview = await (await scene.service.preview('s1', 1)).json()
  assert.equal(preview.files.find(row => row.path === 'local')?.reason, 'predates-checkpoint')
  assert.deepEqual(preview.counts, { restore: 1, delete: 1, skip: 1 })
  const restored = await (await scene.service.restore('s1', 1, preview.version, preview.cwd, preview.manifest)).json()
  assert.deepEqual(restored.skipped, [{ path: 'local', reason: 'predates-checkpoint' }])
  assert.equal(await readIn(scene, 'local'), 'private')
  assert.equal(await readIn(scene, 'other'), 'original')
  assert.equal(await readIn(scene, 'added'), null)
})

test('保存 Git 忽略规则失败时保留可能新增的文件，其他文件仍可恢复', async t => {
  const scene = await restoreScenario({ fault: argv => argv.includes('hash-object')
    ? { exitCode: 1, stderr: 'cannot write object' } : undefined })
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await write(join(scene.cwd, '.git/info/exclude'), 'local\n')
  await write(join(scene.cwd, 'local'), 'original')
  await write(join(scene.cwd, 'other'), 'original')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  await write(join(scene.cwd, '.git/info/exclude'), '')
  await write(join(scene.cwd, 'local'), 'latest')
  await write(join(scene.cwd, 'other'), 'latest')
  const preview = await (await scene.service.preview('s1', 1)).json()
  assert.equal(preview.files.find(row => row.path === 'local')?.reason, 'ignore-unverified')
  const restored = await (await scene.service.restore('s1', 1)).json()
  assert.deepEqual(restored.skipped, [{ path: 'local', reason: 'ignore-unverified' }])
  assert.equal(await readIn(scene, 'local'), 'latest')
  assert.equal(await readIn(scene, 'other'), 'original')
})

test('Git 树内和树外超过 8 MiB 的忽略规则仍按完整内容判断，其他新增文件仍可删除', async t => {
  const scene = await restoreScenario()
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const file = name => join(scene.cwd, name)
  const padding = ('#' + '-'.repeat(1022) + '\n').repeat(8192)
  const rules = padding + 'from-tree\n'
  await write(file('.gitignore'), rules)
  await write(file('.git/info/exclude'), padding + 'from-info\n')
  const keep = ['from-tree', 'from-info']
  for (const path of keep) await write(file(path), 'original')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  await write(file('.gitignore'), '')
  await write(file('.git/info/exclude'), '')
  for (const path of [...keep, 'new']) await write(file(path), 'latest')
  const preview = await (await scene.service.preview('s1', 1)).json()
  for (const path of keep) assert.equal(preview.files.find(row => row.path === path)?.reason, 'ignored-before', path)
  const restored = await (await scene.service.restore('s1', 1)).json()
  assert.equal(restored.ok, true)
  for (const path of keep) assert.equal(await readIn(scene, path), 'latest')
  assert.equal(await readIn(scene, '.gitignore') === rules, true)
  assert.equal(await readIn(scene, 'new'), null)
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readIn(scene, 'new'), 'latest')
})

for (const mode of ['skip-worktree', '原始字节无法核实', '正常读取']) {
  test('Git 恢复按保存时工作区的 .gitignore 核对删除范围（' + mode + '）', async t => {
    const scene = await restoreScenario()
    t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
    const file = name => join(scene.cwd, name)
    const rule = 'sub/.gitignore'
    await mkdir(file('sub/child'), { recursive: true })
    await mkdir(file('sub-other'))
    await write(file(rule), '# shared\n')
    assert.equal((await runGit(scene.cwd, ['add', rule])).exitCode, 0)
    if (mode === 'skip-worktree') assert.equal((await runGit(scene.cwd, ['update-index', '--skip-worktree', rule])).exitCode, 0)
    if (mode === '原始字节无法核实') await write(file('.git/info/attributes'), rule + ' text\n')
    await write(file(rule), 'notes.local\n')
    await write(file('sub/notes.local'), 'v1')
    await write(file('sub/other'), 'original')
    assert.equal((await runGit(scene.cwd, ['check-ignore', '--', 'sub/notes.local'])).exitCode, 0)
    await startTurn(scene.service, 's1', 1, scene.cwd)
    await write(file(rule), '# shared\n')
    await write(file('.git/info/attributes'), '')
    for (const path of ['sub/notes.local', 'sub/child/new', 'sub/other', 'sub-other/new']) await write(file(path), 'v2')

    const normal = mode === '正常读取'
    const p = await (await scene.service.preview('s1', 1)).json()
    const reason = normal ? 'ignored-before' : 'ignore-unverified'
    assert.equal(p.files.find(row => row.path === 'sub/notes.local')?.reason, reason)
    assert.deepEqual(p.files.filter(row => row.action === 'delete').map(row => row.path),
      normal ? ['sub-other/new', 'sub/child/new'] : ['sub-other/new'])
    const result = await (await scene.service.restore('s1', 1, p.version, p.cwd, p.manifest)).json()
    assert.ok(result.skipped.some(row => row.path === 'sub/notes.local' && row.reason === reason))
    assert.equal(await readIn(scene, 'sub/notes.local'), 'v2')
    assert.equal(await readIn(scene, 'sub/child/new'), normal ? null : 'v2')
    assert.equal(await readIn(scene, 'sub/other'), 'original')
    assert.equal(await readIn(scene, 'sub-other/new'), null)
  })
}

for (const omitted of [false, true]) test(`子目录的忽略规则无法核实时只暂停该目录的删除（规则未入树：${omitted}）`, async t => {
  const scene = await restoreScenario()
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const file = name => join(scene.cwd, name)
  const rule = 'sub/.gitignore'
  await mkdir(file('sub'))
  if (omitted) await write(file('.git/info/exclude'), rule + '\n')
  await write(file(rule), 'local.log\n')
  await write(file('sub/local.log'), 'original')
  await write(file('other'), 'original')
  const oid = (await runGit(scene.cwd, ['hash-object', '--no-filters', '--', rule])).stdout.trim()
  await startTurn(scene.service, 's1', 1, scene.cwd)
  await write(file('sub/local.log'), 'latest')
  assert.equal((await runGit(scene.cwd, ['add', '-f', 'sub/local.log'])).exitCode, 0)
  await write(file('new'), 'new')
  await write(file('other'), 'latest')
  const object = join(scene.dataRoot, 's1', 'objects', oid.slice(0, 2), oid.slice(2))
  const original = fs.readFile
  fs.readFile = async (path, ...args) => {
    if (path !== object) return original(path, ...args)
    if (omitted) throw Object.assign(new Error('I/O error'), { code: 'EIO' })
    return (await original(path)).subarray(0, 4)
  }
  syncBuiltinESMExports()
  try {
    const preview = await (await scene.service.preview('s1', 1)).json()
    assert.equal(preview.files.find(row => row.path === 'sub/local.log')?.reason, 'ignore-unverified')
    const restored = await (await scene.service.restore('s1', 1)).json()
    assert.deepEqual(restored.skipped, [{ path: 'sub/local.log', reason: 'ignore-unverified' }])
    assert.equal(await readIn(scene, 'sub/local.log'), 'latest')
    assert.equal(await readIn(scene, 'other'), 'original')
    assert.equal(await readIn(scene, 'new'), null)
  } finally {
    fs.readFile = original
    syncBuiltinESMExports()
  }
})

// ---- 检查点里有、现在被忽略的文件 ----

test('git 种类：检查点里有、现在被忽略、盘上还在的文件，预览标 ignored-now，恢复不覆盖，撤销后还是现在的内容', async t => {
  const scene = await restoreScenario({})
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await write(join(scene.cwd, 'app.js'), 'v0\n')
  await write(join(scene.cwd, 'cfg.local'), 'v1 第 1 轮的配置\n')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  // 之后 cfg.local 被加进 .git/info/exclude，内容改成 v2：快照不再收它。
  await write(join(scene.cwd, '.git', 'info', 'exclude'), 'cfg.local\n')
  await write(join(scene.cwd, 'cfg.local'), 'v2 现在的配置\n')
  await write(join(scene.cwd, 'app.js'), 'v1\n')
  const preview = await (await scene.service.preview('s1', 1)).json()
  const row = preview.files.find(file => file.path === 'cfg.local')
  assert.equal(row.action, 'skip')
  assert.equal(row.reason, 'ignored-now')
  const restored = await (await scene.service.restore('s1', 1)).json()
  assert.equal(restored.ok, true)
  assert.deepEqual(restored.skipped, [{ path: 'cfg.local', reason: 'ignored-now' }])
  assert.equal(await readFile(join(scene.cwd, 'cfg.local'), 'utf8'), 'v2 现在的配置\n', '没有覆盖')
  assert.equal(await readFile(join(scene.cwd, 'app.js'), 'utf8'), 'v0\n')
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readFile(join(scene.cwd, 'app.js'), 'utf8'), 'v1\n')
  assert.equal(await readFile(join(scene.cwd, 'cfg.local'), 'utf8'), 'v2 现在的配置\n')
})

test('git 种类：逐文件写回 写到一半失败时，现在被忽略、盘上原本没有的文件写回了也照实列进 changed（I2）', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await restoreScenario({})
  const locked = join(scene.cwd, 'locked')
  t.after(async () => { await chmod(locked, 0o755); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await mkdir(locked)
  await write(join(scene.cwd, 'cfg.local'), 'v1\n')
  await write(join(locked, 'b.txt'), 'b1\n')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  // cfg.local 之后被忽略、从盘上删了：恢复照检查点写回它（盘上没有，不算覆盖）。
  await write(join(scene.cwd, '.git', 'info', 'exclude'), 'cfg.local\n')
  await rm(join(scene.cwd, 'cfg.local'))
  await write(join(locked, 'b.txt'), 'b2\n')
  await chmod(locked, 0o555)
  const failed = await (await scene.service.restore('s1', 1)).json()
  await chmod(locked, 0o755)
  assert.equal(failed.operation, 'restore')
  assert.deepEqual(failed.changed, ['cfg.local'], '快照不收被忽略的文件，逐个比内容才看得出写了它')
  assert.equal(await readFile(join(scene.cwd, 'cfg.local'), 'utf8'), 'v1\n')
  assert.equal(await readFile(join(locked, 'b.txt'), 'utf8'), 'b2\n')
})

test('git 种类：恢复时被忽略的新建项，解除忽略后可继续撤销（I2b）', async t => {
  const scene = await restoreScenario({})
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await write(join(scene.cwd, 'app.js'), 'v0\n')
  await write(join(scene.cwd, 'cfg.local'), 'v1 第 1 轮的配置\n')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  await write(join(scene.cwd, '.git', 'info', 'exclude'), 'cfg.local\n')
  await rm(join(scene.cwd, 'cfg.local'))
  await write(join(scene.cwd, 'app.js'), 'v1\n')
  // 第一次撤销只能写 app.js，忽略项的撤销记录要一直保留到能安全处理。
  const preview = await (await scene.service.preview('s1', 1)).json()
  assert.equal(preview.files.find(file => file.path === 'cfg.local').action, 'restore')
  const restored = await (await scene.service.restore('s1', 1)).json()
  assert.equal(restored.ok, true)
  assert.equal(await readIn(scene, 'cfg.local'), 'v1 第 1 轮的配置\n')
  assert.equal(await readIn(scene, 'app.js'), 'v0\n')
  assert.equal((await scene.service.undo('s1')).status, 409)
  assert.equal(await readIn(scene, 'app.js'), 'v1\n')
  assert.equal(await readIn(scene, 'cfg.local'), 'v1 第 1 轮的配置\n')
  await write(join(scene.cwd, '.git', 'info', 'exclude'), '')
  assert.equal((await scene.service.undo('s1')).status, 200)
  assert.equal(await readIn(scene, 'cfg.local'), null)
})

test('git 种类：检查点之后被删、又加进 .gitignore 的文件，恢复照检查点写回；撤销回到恢复之前（RG1）', async t => {
  const scene = await restoreScenario({})
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await write(join(scene.cwd, '.gitignore'), '# 不忽略\n')
  await write(join(scene.cwd, 'secret.env'), 'S1\n')
  await write(join(scene.cwd, 'app.js'), 'v0\n')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  // 这一轮删了 secret.env、把它加进 .gitignore，改了 app.js。
  await rm(join(scene.cwd, 'secret.env'))
  await write(join(scene.cwd, '.gitignore'), 'secret.env\n')
  await write(join(scene.cwd, 'app.js'), 'v1 这一轮的改动\n')
  const preview = await (await scene.service.preview('s1', 1)).json()
  assert.equal(preview.files.find(file => file.path === 'secret.env').action, 'restore')
  const { undoId, ...answer } = await (await scene.service.restore('s1', 1)).json()
  assert.equal(typeof undoId, 'string')
  assert.deepEqual(answer, { ok: true, restored: 3, skipped: [] })
  assert.equal(await readIn(scene, 'secret.env'), 'S1\n')
  assert.equal(await readIn(scene, '.gitignore'), '# 不忽略\n')
  assert.equal(await readIn(scene, 'app.js'), 'v0\n')
  assert.equal((await scene.service.undo('s1')).status, 409)
  assert.equal(await readIn(scene, 'app.js'), 'v1 这一轮的改动\n')
  assert.equal(await readIn(scene, '.gitignore'), 'secret.env\n')
  assert.equal(await readIn(scene, 'secret.env'), 'S1\n')
  await write(join(scene.cwd, '.gitignore'), '# 用户解除忽略\n')
  assert.equal((await scene.service.undo('s1', undoId)).status, 200)
  assert.equal(await readIn(scene, 'secret.env'), null)
  assert.equal(await readIn(scene, '.gitignore'), '# 用户解除忽略\n')
})

test('git 种类：恢复没有动过的忽略文件后来被删，撤销不重建（UI3）', async t => {
  const scene = await restoreScenario({})
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await write(join(scene.cwd, '.gitignore'), 'out.cfg\n')
  await write(join(scene.cwd, 'app.js'), 'v0\n')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  await write(join(scene.cwd, '.gitignore'), '# 不忽略\n')
  await write(join(scene.cwd, 'out.cfg'), 'O1\n')
  await write(join(scene.cwd, 'app.js'), 'v1\n')
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  assert.equal(await readIn(scene, 'out.cfg'), 'O1\n', '按检查点的规则原本被忽略，恢复不删')
  await rm(join(scene.cwd, 'out.cfg'))
  assert.deepEqual(await (await scene.service.undo('s1')).json(), { ok: true, restored: 2, skipped: [] })
  assert.equal(await readIn(scene, 'out.cfg'), null, '从未写入，不得撤销用户之后的删除')
  assert.equal(await readIn(scene, '.gitignore'), '# 不忽略\n')
  assert.equal(await readIn(scene, 'app.js'), 'v1\n')
  assert.equal((await scene.service.undo('s1')).status, 404, '撤销点清掉了')
})

test('git 种类：检查点之后目录换成了子模块，预览和恢复都正常，原来在它下面的文件标 submodule、不往子模块里写（SUBM）', async t => {
  const scene = await restoreScenario({})
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const pkg = join(scene.cwd, 'pkg')
  await mkdir(pkg)
  await write(join(pkg, 'old.txt'), 'old\n')
  await write(join(pkg, 's.txt'), '检查点时的 s\n')
  await write(join(scene.cwd, 'app.js'), 'v0\n')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  // pkg 换成嵌套仓库并登记进 index（子模块）：子模块里也有 s.txt，old.txt 不在盘上。
  await rm(pkg, { recursive: true })
  assert.equal((await runGit(scene.work, ['init', pkg])).exitCode, 0)
  await write(join(pkg, 's.txt'), '子模块里的 s\n')
  assert.equal((await runGit(pkg, [...COMMIT_IDENTITY, 'add', '-A'])).exitCode, 0)
  assert.equal((await runGit(pkg, [...COMMIT_IDENTITY, 'commit', '-m', 'sub'])).exitCode, 0)
  assert.equal((await runGit(scene.cwd, ['add', 'pkg'])).exitCode, 0)
  await write(join(scene.cwd, 'app.js'), 'v1\n')
  const preview = await scene.service.preview('s1', 1)
  assert.equal(preview.status, 200)
  const rows = (await preview.json()).files.map(file => [file.path, file.action, file.reason])
  for (const path of ['pkg', 'pkg/old.txt', 'pkg/s.txt']) assert.deepEqual(rows.find(row => row[0] === path), [path, 'skip', 'submodule'])
  const restored = await (await scene.service.restore('s1', 1)).json()
  assert.equal(restored.ok, true)
  assert.deepEqual(restored.skipped.map(item => [item.path, item.reason]).sort(), [['pkg', 'submodule'], ['pkg/old.txt', 'submodule'], ['pkg/s.txt', 'submodule']])
  assert.equal(await readIn(scene, 'app.js'), 'v0\n')
  assert.equal(await readIn(scene, 'pkg/old.txt'), null, '没往子模块里写')
  assert.equal(await readIn(scene, 'pkg/s.txt'), '子模块里的 s\n')
  assert.equal((await runGit(pkg, ['status', '--porcelain'])).stdout, '')
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readIn(scene, 'app.js'), 'v1\n')
})

test('git 种类：撤销时现在被忽略、不覆盖的文件不算没撤回，答成功并清掉撤销点（UI2）', async t => {
  const scene = await restoreScenario({})
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await write(join(scene.cwd, '.gitignore'), 'cfg.local\n')
  await write(join(scene.cwd, 'app.js'), 'v0\n')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  // 之后 .gitignore 不再忽略 cfg.local，cfg.local 进了快照。
  await write(join(scene.cwd, '.gitignore'), '# 不忽略\n')
  await write(join(scene.cwd, 'cfg.local'), 'v1\n')
  await write(join(scene.cwd, 'app.js'), 'v1\n')
  // 恢复带回会忽略 cfg.local 的 .gitignore；cfg.local 按检查点的规则原本被忽略，保留。
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  assert.equal(await readIn(scene, 'cfg.local'), 'v1\n')
  await write(join(scene.cwd, 'cfg.local'), 'v2 恢复之后改的\n')
  const undone = await scene.service.undo('s1')
  assert.equal(undone.status, 200)
  assert.deepEqual(await undone.json(), { ok: true, restored: 2, skipped: [] })
  assert.equal(await readIn(scene, 'cfg.local'), 'v2 恢复之后改的\n')
  assert.equal(await readIn(scene, '.gitignore'), '# 不忽略\n')
  assert.equal(await readIn(scene, 'app.js'), 'v1\n')
  assert.equal((await scene.service.undo('s1')).status, 404, '撤销点清掉了')
})

test('git 种类：撤销没做完时现在被忽略、不覆盖的文件记进撤销点，重试也不覆盖（UI2）', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await restoreScenario({})
  const locked = join(scene.cwd, 'locked')
  t.after(async () => { await chmod(locked, 0o755); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await mkdir(locked)
  await write(join(scene.cwd, '.gitignore'), 'cfg.local\n')
  await write(join(locked, 'b.txt'), 'b1\n')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  await write(join(scene.cwd, '.gitignore'), '# 不忽略\n')
  await write(join(scene.cwd, 'cfg.local'), 'v1\n')
  await write(join(locked, 'b.txt'), 'b2\n')
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  await write(join(scene.cwd, 'cfg.local'), 'v2 恢复之后改的\n')
  // locked 只读：撤销写回了 .gitignore（cfg.local 不再被忽略），locked/b.txt 没写成。
  await chmod(locked, 0o555)
  const failed = await (await scene.service.undo('s1')).json()
  await chmod(locked, 0o755)
  assert.equal(failed.operation, 'undo')
  assert.deepEqual(Object.keys((await createCheckpointsStore(scene.dataRoot).readRestore('s1')).captures), ['locked/b.txt'])
  const retried = await (await scene.service.undo('s1')).json()
  assert.deepEqual(retried, { ok: true, restored: 1, skipped: [] })
  assert.equal(await readIn(scene, 'cfg.local'), 'v2 恢复之后改的\n', '重试没有覆盖')
  assert.equal(await readIn(scene, 'locked/b.txt'), 'b2\n')
})

// ---- 直接撤销没做完的恢复、出错后的状态不知道、标记失效 ----

test('git 种类：恢复中途失败后不重试，手改、新建了文件再直接撤销，这些改动都在（H1）', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await restoreScenario({})
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await interruptedGitRestore(scene)
  await write(join(scene.cwd, 'z.txt'), 'z 手改\n')
  await write(join(scene.cwd, 'notes.txt'), '笔记\n')
  const undone = await (await scene.service.undo('s1')).json()
  assert.equal(undone.skipped[0].reason, 'changed-since-restore')
  assert.equal(await readIn(scene, 'notes.txt'), '笔记\n')
  assert.equal(await readIn(scene, 'z.txt'), 'z 手改\n')
  // 第一次恢复写过、出错之后没再变过的照样撤回。
  assert.equal(await readIn(scene, 'a.txt'), 'a2\n')
  assert.equal(await readIn(scene, 'locked/b.txt'), 'b2\n')
  assert.equal(await readIn(scene, 'later.txt'), 'later\n')
})

test('git 种类：恢复中途失败后同一仓库的另一个会话跑了一轮、写了文件，直接撤销，那个文件还在（H1s）', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await restoreScenario({})
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await interruptedGitRestore(scene)
  await startTurn(scene.service, 's2', 1, scene.cwd)
  await write(join(scene.cwd, 's2work.txt'), 's2 写的\n')
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readIn(scene, 's2work.txt'), 's2 写的\n')
  assert.equal(await readIn(scene, 'a.txt'), 'a2\n')
  assert.equal(await readIn(scene, 'later.txt'), 'later\n')
})

test('git 种类：恢复做完但撤销点写不进（afterIncomplete）→ 手改 → 恢复另一轮 → 撤销，手改还在（AI1）', async t => {
  const scene = await restoreScenario({})
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })

  await write(join(scene.cwd, 'app.js'), 'v0\n')
  await write(join(scene.cwd, 'b.txt'), 'b0\n')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  await write(join(scene.cwd, 'app.js'), 'v1\n')
  await write(join(scene.cwd, 'b.txt'), 'b1\n')
  await startTurn(scene.service, 's1', 2, scene.cwd)
  await write(join(scene.cwd, 'app.js'), 'v2\n')
  const { undoId, ...answer } = await (await failRecord('done', () => scene.service.restore('s1', 2))).json()
  assert.equal(typeof undoId, 'string')
  assert.deepEqual(answer, { ok: true, restored: 1, skipped: [], afterIncomplete: true })

  await write(join(scene.cwd, 'app.js'), 'v 手改\n')
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  assert.equal(await readIn(scene, 'app.js'), 'v0\n')
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readIn(scene, 'app.js'), 'v 手改\n')
  assert.equal(await readIn(scene, 'b.txt'), 'b1\n')
})

test('中断后重试遇到日志满，再恢复仍然按第一次备份和手改分别撤销', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await restoreScenario({})
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  // 第一次：写了 a.txt、z.txt，删了 later.txt，locked/b.txt 没写成。
  await interruptedGitRestore(scene)
  await write(join(scene.cwd, 'a.txt'), 'a 手改\n')
  const second = await failRecord('written', () => scene.service.restore('s1', 1))
  assert.equal(second.status, 500)
  // 再恢复（这次要删出错之后新建的 notes.txt）→ 撤销。
  await write(join(scene.cwd, 'notes.txt'), '笔记\n')
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  assert.equal(await readIn(scene, 'notes.txt'), null)
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readIn(scene, 'a.txt'), 'a 手改\n')
  assert.equal(await readIn(scene, 'locked/b.txt'), 'b2\n')
  assert.equal(await readIn(scene, 'z.txt'), 'z2\n')
  assert.equal(await readIn(scene, 'later.txt'), 'later\n')
  assert.equal(await readIn(scene, 'notes.txt'), '笔记\n')
})

test('git 种类：恢复中途失败后本会话又跑了一轮（系统时间往回调过），标记失效，撤销只动这次恢复改的文件（NT1）', { skip: process.getuid?.() === 0 }, async t => {
  let now = 1_000_000
  const scene = await restoreScenario({ clock: () => now })
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await interruptedGitRestore(scene)
  // 时钟往回调：新的一轮记的时间早于撤销点，只能按记录的先后认出它在后面。
  now -= 60_000
  await startTurn(scene.service, 's1', 2, scene.cwd)
  await write(join(scene.cwd, 'c.txt'), '第 2 轮新建\n')
  assert.equal((await (await scene.service.list('s1')).json()).undo, null, 'list 收起撤销入口')
  const preview = await (await scene.service.preview('s1', 2)).json()
  assert.deepEqual(preview.files.map(file => [file.path, file.action]), [['c.txt', 'delete']])
  assert.equal((await (await scene.service.restore('s1', 2)).json()).ok, true)
  const undone = await (await scene.service.undo('s1')).json()
  assert.deepEqual(undone, { ok: true, restored: 1, skipped: [] })
  assert.equal(await readIn(scene, 'c.txt'), '第 2 轮新建\n')
  // 第一次恢复写过的没被这次撤销改回去。
  assert.equal(await readIn(scene, 'a.txt'), 'a1\n')
  assert.equal(await readIn(scene, 'z.txt'), 'z1\n')
  assert.equal(await readIn(scene, 'later.txt'), null)
})

test('重试没有一项能写时保留先前的撤销范围', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await restoreScenario({})
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  // 第 1 轮检查点 a1、b1、z1；改成 a2、b2、z2、later 之后第 2 轮存检查点。
  const locked = join(scene.cwd, 'locked')
  await mkdir(locked)
  await write(join(scene.cwd, 'a.txt'), 'a1\n')
  await write(join(locked, 'b.txt'), 'b1\n')
  await write(join(scene.cwd, 'z.txt'), 'z1\n')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  await write(join(scene.cwd, 'a.txt'), 'a2\n')
  await write(join(locked, 'b.txt'), 'b2\n')
  await write(join(scene.cwd, 'z.txt'), 'z2\n')
  await write(join(scene.cwd, 'later.txt'), 'later\n')
  await startTurn(scene.service, 's1', 2, scene.cwd)
  // 第一次（回到第 1 轮之前）：写了 a.txt、z.txt，删了 later.txt，locked/b.txt 没写成。
  await chmod(locked, 0o555)
  assert.equal((await (await scene.service.restore('s1', 1)).json()).operation, 'restore')
  await chmod(locked, 0o755)
  const second = await failRecord('prepare', () => scene.service.restore('s1', 2))
  assert.equal(second.status, 500)
  assert.equal((await (await scene.service.restore('s1', 2)).json()).ok, true)
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readIn(scene, 'a.txt'), 'a2\n')
  assert.equal(await readIn(scene, 'z.txt'), 'z2\n')
  assert.equal(await readIn(scene, 'later.txt'), 'later\n')
  assert.equal(await readIn(scene, 'locked/b.txt'), 'b2\n')
})

test('git 种类：直接撤销没做完的恢复时撤销又中途失败，重试仍不动出错之后改过的文件（H1 的重试）', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await restoreScenario({})
  t.after(async () => { await chmod(scene.cwd, 0o755); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await interruptedGitRestore(scene)
  await write(join(scene.cwd, 'z.txt'), 'z 手改\n')
  await write(join(scene.cwd, 'locked', 'b.txt'), 'b 手改\n')
  // 撤销要把 a.txt 写回 a2、later.txt 写回来；仓库根只读时 逐文件写回 失败。
  await chmod(scene.cwd, 0o555)
  const failed = await (await scene.service.undo('s1')).json()
  await chmod(scene.cwd, 0o755)
  assert.equal(failed.operation, 'undo')
  const retried = await (await scene.service.undo('s1')).json()
  assert.equal(retried.restored, 2)
  assert.equal(await readIn(scene, 'z.txt'), 'z 手改\n')
  assert.ok(retried.skipped.some(x => x.path === 'z.txt' && x.reason === 'changed-since-restore'))
  assert.equal(await readIn(scene, 'locked/b.txt'), 'b 手改\n')
  assert.equal(await readIn(scene, 'a.txt'), 'a2\n')
  assert.equal(await readIn(scene, 'later.txt'), 'later\n')
})

test('git 种类：出错后手改执行位也算变化，重试撤销保留这次手改', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await restoreScenario({})
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await interruptedGitRestore(scene)
  await chmod(join(scene.cwd, 'a.txt'), 0o755)
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readIn(scene, 'a.txt'), 'a1\n')
  assert.equal(statSync(join(scene.cwd, 'a.txt')).mode & 0o111, 0o111, '保留中断后的手改权限')
})

const turnsOf = async scene => (await (await scene.service.list('s1')).json()).entries.map(entry => entry.turn)

for (const warm of [false, true]) {
  test(`${warm ? '已有占用缓存' : '首轮'}时反复预览并取消，不占用后续轮次的 Git 对象额度`, async t => {
    const scene = await restoreScenario({ maxStoreMB: 2 })
    t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
    if (warm) await startTurn(scene.service, 's1', 1, scene.cwd)
    await startTurn(scene.service, 's1', 2, scene.cwd)
    const big = join(scene.cwd, 'big.bin')
    await writeFile(big, randomBytes(2_500_000))
    const objects = join(scene.dataRoot, 's1', 'objects')
    const before = await readdir(objects, { recursive: true })
    for (let i = 0; i < 2; i++) {
      const preview = await (await scene.service.preview('s1', 2)).json()
      assert.equal(preview.counts.delete, 1)
      assert.deepEqual(await readdir(objects, { recursive: true }), before)
    }
    await rm(big)
    await startTurn(scene.service, 's1', 3, scene.cwd)
    await startTurn(scene.service, 's1', 4, scene.cwd)
    const listed = await (await scene.service.list('s1')).json()
    assert.equal(listed.full, false)
    assert.deepEqual(listed.entries.map(entry => entry.turn), warm ? [1, 2, 3, 4] : [2, 3, 4])
  })

  test(`${warm ? '已有占用缓存' : '首轮'}：快照写完对象、记录没追加上（追加失败）：占用作废，下一次现算，不按旧账增量`, { skip: process.getuid?.() === 0 }, async t => {
    const scene = await restoreScenario({ maxStoreMB: 2 })
    const jsonl = join(scene.dataRoot, 's1', 'checkpoints-v2.jsonl')
    t.after(async () => { await chmod(jsonl, 0o644).catch(() => {}); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
    if (warm) await startTurn(scene.service, 's1', 1, scene.cwd)
    await startTurn(scene.service, 's1', 2, scene.cwd)
    await chmod(jsonl, 0o444)
    await writeFile(join(scene.cwd, 'big.bin'), randomBytes(2_500_000))
    // 第 3 轮：快照已经写了 2.5 MB 对象，往 jsonl 追加时 EACCES，这一轮没记上。
    await startTurn(scene.service, 's1', 3, scene.cwd)
    assert.ok(scene.warnLog.some(message => message.includes('检查点保存失败')), '追加失败要记一条警告')
    await chmod(jsonl, 0o644)
    await startTurn(scene.service, 's1', 4, scene.cwd)
    await startTurn(scene.service, 's1', 5, scene.cwd)
    const listed = await (await scene.service.list('s1')).json()
    assert.equal(listed.full, true, '第 3 轮写下的对象要算进占用')
    assert.deepEqual(listed.entries.map(entry => entry.turn), warm ? [1, 2] : [2], '超限之后的轮次不再存检查点')
  })
}

test('git 命令失败、我们自己判定的失败都带错误码和参数，不靠报错文字', async t => {
  let fail = false
  const scene = await restoreScenario({ fault: argv => (fail && argv.includes('write-tree') ? { exitCode: 1, stderr: 'fatal: unable to write new index file' } : undefined) })
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await write(join(scene.cwd, 'a'), '1')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  fail = true
  await assert.rejects(scene.service.preview('s1', 1), error => {
    assert.deepEqual(failureCause(error), { errorCode: 'git-failed', errorParams: { command: 'git write-tree' } })
    return true
  })
  assert.deepEqual(failureCause(Object.assign(new Error('x'), { code: 'ENOSPC' })), { errorCode: 'disk-full' })
  assert.deepEqual(failureCause(Object.assign(new Error('x'), { code: 'EBUSY', path: '/w/a' })), { errorCode: 'file-busy', errorParams: { target: '/w/a' } })
  assert.deepEqual(failureCause(new TypeError('boom')), { errorCode: 'unknown' })
})

test('Git 确认和预览出错都释放临时对象，原树和已发布文件的撤销备份仍可读', async t => {
  let fail = false
  const scene = await restoreScenario({ fault: args => fail && args.includes('diff-tree') ? { exitCode: 1, stderr: 'failed' } : undefined })
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const file = join(scene.cwd, 'note')
  await writeFile(file, 'original')
  await startTurn(scene.service, 's1', 1, scene.cwd)
  const list = () => readdir(scene.dataRoot, { recursive: true })
  const before = await list()
  await writeFile(file, 'edit')
  fail = true
  await assert.rejects(scene.service.preview('s1', 1), { errorCode: 'git-failed' })
  assert.deepEqual(await list(), before)
  fail = false
  const p = await (await scene.service.preview('s1', 1)).json()
  const result = await (await scene.service.restore('s1', 1, p.version, p.cwd, p.manifest)).json()
  assert.equal(result.restored, 1)
  assert.equal(await readFile(file, 'utf8'), 'original')
  assert.deepEqual((await list()).filter(name => !name.includes('captures') && !name.endsWith('restore-v2.jsonl')), before)
  assert.equal((await scene.service.undo('s1', result.undoId)).status, 200)
  assert.equal(await readFile(file, 'utf8'), 'edit')
})
