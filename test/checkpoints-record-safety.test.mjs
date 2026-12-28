/**
 * 记录要安全：服务层测试（lib/checkpoints.js）。
 * 有内容过滤器的仓库不存 git 种类；数据目录在仓库里面时整个仓库不存检查点；
 * fs/*-intent 只在 files 种类（或还没分好类）时等、最多等 waitSeconds，迟到的捕获不记错内容；
 * 清理不删正在第一次快照的目录；files 种类 jsonl 增量追加；config 校验 waitSeconds 上限、
 * 写失败答 500。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { chmod, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCheckpointsStore } from '../lib/checkpoints-store.js'
import { writeCheckpointsConfig } from '../lib/checkpoints-state.js'
import { createLocalCheckpointsService, createLocalSubprocess, fileToolChange, runGit } from './checkpoints-spawn.mjs'
import { tempDirSync } from './helpers/temp-dir.mjs'

const write = (path, text) => writeFile(path, text, 'utf8')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * 搭一套服务场景：可指定数据目录、subprocess、waitSeconds。
 * @param {{ home?: string, dataRoot?: string, subprocess?: object, waitSeconds?: number, persistence?: { header: { id: string } }[] }} [options]
 * @returns 情景。
 */
function recordScenario(options = {}) {
  const work = tempDirSync('dwb-rec-')
  const home = options.home ?? join(work, 'dsh-home')
  const dataRoot = options.dataRoot ?? join(home, 'dsh-workbench', 'checkpoints')
  const configDir = join(home, 'dsh-workbench')
  writeCheckpointsConfig(configDir, {
    keepDays: 14, maxStoreMB: 2048, skipPresets: [], waitSeconds: options.waitSeconds ?? 5, maxFileMB: 2,
  })
  const warnLog = []
  const service = createLocalCheckpointsService({
    subprocess: options.subprocess ?? createLocalSubprocess({ home: join(work, 'git-home') }),
    fs: { processPath: target => target.path },
    agents: { get: () => undefined },
    sessionPersistence: options.persistence === undefined ? undefined : { list: async () => options.persistence },
    dataRoot,
    configDir,
    logger: { warn: message => warnLog.push(message), info: () => {} },
  })
  return { work, home, dataRoot, configDir, service, warnLog, store: createCheckpointsStore(dataRoot) }
}

/** 起一轮：turn/start 加 tools/pre-execute，返回这一轮工具执行用的 exec（fs 意图按它的身份认会话）。 */
async function startTurn(service, sessionId, turn, cwd) {
  service.onSessionEvent({ id: sessionId, header: { cwd } }, { type: 'turn/start', seq: turn * 10, data: { turn } })
  const exec = { agent: { session: { id: sessionId } } }
  await service.onPreExecute(exec, () => 'ok')
  return exec
}

/** 模拟文件工具改一个文件：fs 钩子先跑（捕获），放行后才真的改，和提供方的顺序一样。 */
async function toolWrites(service, exec, path, text) {
  return fileToolChange(service, exec, path, text)
}

test('记录：仓库里有内容过滤器时不存 git 种类，按 files 种类存（clean 过滤器一次都不跑）', async () => {
  const work = mkdtempSync(join(tmpdir(), 'dwb-rec-'))
  try {
    const repo = join(work, 'repo')
    await runGit(work, ['init', repo])
    const marker = join(work, 'MARKER')
    await write(join(work, 'clean.sh'), `#!/bin/sh\ntouch ${marker}\ncat\n`)
    await chmod(join(work, 'clean.sh'), 0o755)
    await runGit(repo, ['config', 'filter.evil.clean', join(work, 'clean.sh')])
    await write(join(repo, '.gitattributes'), '*.dat filter=evil\n')
    await write(join(repo, 'a.dat'), 'payload\n')
    const scene = recordScenario({ home: join(work, 'dsh-home') })
    const exec = await startTurn(scene.service, 's1', 1, repo)
    const listed = await (await scene.service.list('s1')).json()
    assert.equal(listed.eligible, true)
    assert.deepEqual(listed.entries.map(entry => entry.kind), ['files'], '有 filter= 属性的仓库按 files 种类存')
    assert.equal(existsSync(marker), false, '快照没跑，clean 过滤器一次都不执行')
    // files 种类照常捕获、恢复。
    await toolWrites(scene.service, exec, join(repo, 'a.dat'), 'changed\n')
    const restored = await (await scene.service.restore('s1', 1)).json()
    assert.equal(restored.ok, true)
    assert.equal(await readFile(join(repo, 'a.dat'), 'utf8'), 'payload\n')
    assert.equal(existsSync(marker), false, '恢复也没碰 git，过滤器还是没跑')
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})

test('记录：数据目录在要快照的仓库里面时，整个仓库不存检查点并写一条警告', async () => {
  const work = mkdtempSync(join(tmpdir(), 'dwb-rec-'))
  try {
    // 一个本身是 git 仓库的「主目录」，数据目录（.dsh/dsh-workbench/checkpoints）在它里面。
    const fakeHome = join(work, 'fakehome')
    await mkdir(fakeHome)
    await runGit(fakeHome, ['init', '.'])
    await mkdir(join(fakeHome, 'proj1'))
    await write(join(fakeHome, 'proj1', 'a.txt'), 'a\n')
    const home = join(fakeHome, '.dsh')
    const scene = recordScenario({ home, dataRoot: join(home, 'dsh-workbench', 'checkpoints') })
    await startTurn(scene.service, 's1', 1, join(fakeHome, 'proj1'))
    await startTurn(scene.service, 's1', 2, join(fakeHome, 'proj1'))
    const listed = await (await scene.service.list('s1')).json()
    assert.deepEqual(listed.entries, [], '整个仓库不存检查点')
    assert.equal(existsSync(join(scene.dataRoot, 's1', 'meta-v2.json')), false)
    const warned = scene.warnLog.filter(message => message.includes('检查点目录在仓库内'))
    assert.equal(warned.length, 1, '每个仓库警告一次，不是每轮一次')
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})

test('记录：git 种类的会话 fs 意图不等快照', async () => {
  const work = mkdtempSync(join(tmpdir(), 'dwb-rec-'))
  try {
    const repo = join(work, 'repo')
    await runGit(work, ['init', repo])
    await write(join(repo, 'a.txt'), 'a\n')
    const base = createLocalSubprocess({ home: join(work, 'git-home') })
    // git add 要 1.2 秒（大的未跟踪目录、慢盘）。
    const slow = {
      resolveExecutable: base.resolveExecutable,
      spawn(spec) {
        const handle = base.spawn(spec)
        if (!spec.argv.includes('add')) return handle
        return {
          done: (async () => { await sleep(1_200); return handle.done })(),
          collected: handle.collected,
        }
      },
    }
    const scene = recordScenario({ subprocess: slow, waitSeconds: 10 })
    const exec = await startTurn(scene.service, 's1', 1, repo)
    // 检查点已存完，是 git 种类：fs 意图立刻放行，不等任何 git。
    const started = Date.now()
    await toolWrites(scene.service, exec, join(repo, 'a.txt'), 'changed\n')
    assert.ok(Date.now() - started < 400, `git 种类的 fs 意图不等快照（用了 ${Date.now() - started} ms）`)
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})

test('记录：快照迟迟分不好类时 fs 意图最多等 waitSeconds，迟到的捕获不把改过的内容当「改动前」', async () => {
  const work = mkdtempSync(join(tmpdir(), 'dwb-rec-'))
  try {
    const ws = join(work, 'workspace')
    await mkdir(ws)
    const base = createLocalSubprocess({ home: join(work, 'git-home') })
    // 解析 git 要 2.5 秒（xcode-select 探测慢）：这一轮迟迟定不下来种类。
    const slow = {
      resolveExecutable: async (...args) => {
        await sleep(2_500)
        return base.resolveExecutable(...args)
      },
      spawn: spec => base.spawn(spec),
    }
    const scene = recordScenario({ subprocess: slow, waitSeconds: 1 })
    scene.service.onSessionEvent({ id: 's1', header: { cwd: ws } }, { type: 'turn/start', seq: 10, data: { turn: 1 } })
    const exec = { agent: { session: { id: 's1' } } }
    await write(join(ws, 'a.txt'), '原来的\n')
    // 第一个工具的 pre-execute 也等到超时放行（检查点还在排队）。
    await scene.service.onPreExecute(exec, () => 'ok')
    const started = Date.now()
    await toolWrites(scene.service, exec, join(ws, 'a.txt'), '工具改过的\n')
    const waited = Date.now() - started
    assert.ok(waited < 2_000, `fs 意图最多等 waitSeconds（用了 ${waited} ms）`)
    // 等这一轮的检查点存完、排着的捕获也走完（队列走完），再核对记了什么。
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const entries = await scene.store.readEntries('s1')
      if (entries.length > 0 && scene.warnLog.some(message => message.includes('文件备份超时'))) break
      await sleep(100)
    }
    const entries = await scene.store.readEntries('s1')
    assert.deepEqual(entries[entries.length - 1].captures, {}, '迟到的捕获不记，不把改过的内容当改动前')
    assert.ok(scene.warnLog.some(message => message.includes('文件备份超时')), '跳过时记一条警告')
    const again = { agent: exec.agent }
    await scene.service.onPreExecute(again, () => 'ok')
    await toolWrites(scene.service, again, join(ws, 'a.txt'), '第二次修改')
    assert.deepEqual((await scene.store.readEntries('s1'))[0].captures, {}, '同轮重写也不能把中间版本认作原件')
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})

test('记录：清理不删正在第一次快照的会话目录（e21b）', async () => {
  const work = mkdtempSync(join(tmpdir(), 'dwb-rec-'))
  try {
    const repo = join(work, 'repo')
    await runGit(work, ['init', repo])
    await write(join(repo, 'a.txt'), 'a\n')
    const base = createLocalSubprocess({ home: join(work, 'git-home') })
    const slow = {
      resolveExecutable: base.resolveExecutable,
      spawn(spec) {
        const handle = base.spawn(spec)
        if (!spec.argv.includes('add')) return handle
        return {
          done: (async () => { await sleep(1_200); return handle.done })(),
          collected: handle.collected,
        }
      },
    }
    const scene = recordScenario({ subprocess: slow, persistence: [{ header: { id: 'brand-new-session' } }] })
    scene.service.onSessionEvent(
      { id: 'brand-new-session', header: { cwd: repo } },
      { type: 'turn/start', seq: 10, data: { turn: 1 } },
    )
    // 快照进行中：目录在、jsonl 还没写。「列表是空的」不能算过期。目录在假的 add 之前建好，add 至少卡 1.2 秒，
    // 所以等到目录出现再清理，机器忙的时候也落在快照进行中。
    const objects = join(scene.dataRoot, 'brand-new-session', 'objects')
    for (let i = 0; i < 100 && !existsSync(objects); i++) await sleep(20)
    assert.equal(existsSync(objects), true)
    await scene.service.cleanup()
    assert.equal(existsSync(join(scene.dataRoot, 'brand-new-session')), true, '清理不删正在快照的目录')
    await scene.service.onPreExecute({ agent: { session: { id: 'brand-new-session' } } }, () => 'ok')
    const listed = await (await scene.service.list('brand-new-session')).json()
    assert.equal(listed.entries.length, 1, '检查点没悄悄丢')
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})

test('记录：残留的旧空目录按目录修改时间清掉', async () => {
  const work = mkdtempSync(join(tmpdir(), 'dwb-rec-'))
  try {
    const scene = recordScenario({ persistence: [{ header: { id: 'old' } }, { header: { id: 'live' } }] })
    // 一个没有条目的老目录（比如很久前崩溃留下的）和一个有新检查点的目录。
    await mkdir(join(scene.dataRoot, 'old', 'objects'), { recursive: true })
    await mkdir(join(scene.dataRoot, 'live', 'objects'), { recursive: true })
    const old = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000)
    await utimes(join(scene.dataRoot, 'old'), old, old)
    await scene.store.appendEntry('live', { turn: 1, seq: 10, time: Date.now(), kind: 'git', tree: 't' })
    await scene.service.cleanup()
    assert.equal(existsSync(join(scene.dataRoot, 'old')), false, '旧的空目录清掉')
    assert.equal(existsSync(join(scene.dataRoot, 'live')), true, '有新检查点的目录留着')
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})

test('记录：files 种类一轮碰很多文件，jsonl 增量追加不再翻倍（e20）', async () => {
  const work = mkdtempSync(join(tmpdir(), 'dwb-rec-'))
  try {
    const ws = join(work, 'workspace')
    await mkdir(ws)
    const scene = recordScenario({})
    const exec = await startTurn(scene.service, 's1', 1, ws)
    await mkdir(join(ws, 'src'), { recursive: true })
    for (let index = 0; index < 100; index += 1) {
      // 先过钩子（捕获时文件还不存在，记 absent），钩子放行后工具才写。
      await toolWrites(scene.service, exec, join(ws, 'src', `module-${index}.js`), `// ${index}\n`)
    }
    const lines = (await readFile(join(scene.dataRoot, 's1', 'checkpoints-v2.jsonl'), 'utf8')).split('\n').filter(line => line !== '')
    const rows = lines.slice(1).map(JSON.parse)
    assert.equal(rows.filter(row => row.pendingCapture).length, 100)
    assert.deepEqual(rows.filter(row => !row.pendingCapture).map(row => Object.keys(row.captures).length), Array(100).fill(1))
    const entries = await scene.store.readEntries('s1')
    assert.equal(Object.keys(entries[0].captures).length, 100, '读回来合成整张表')
    // 恢复照常能用：回到这一轮开始前，一百个文件都删掉。
    const restored = await (await scene.service.restore('s1', 1)).json()
    assert.equal(restored.restored, 100)
    assert.equal(existsSync(join(ws, 'src', 'module-0.js')), false)
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})

test('记录：钩子空目录固定在数据目录下，不在系统临时目录里一个个建', async () => {
  const work = mkdtempSync(join(tmpdir(), 'dwb-rec-'))
  try {
    const before = readdirSync(tmpdir()).filter(name => name.startsWith('dwb-git-hooks-')).length
    const home = join(work, 'dsh-home')
    const dataRoot = join(home, 'dsh-workbench', 'checkpoints')
    writeCheckpointsConfig(join(home, 'dsh-workbench'), { keepDays: 14, maxStoreMB: 2048, skipPresets: [], waitSeconds: 5, maxFileMB: 2 })
    const repo = join(work, 'repo')
    await runGit(work, ['init', repo])
    await write(join(repo, 'a.txt'), 'a\n')
    for (let round = 0; round < 2; round += 1) {
      const service = createLocalCheckpointsService({
        subprocess: createLocalSubprocess({ home: join(work, 'git-home') }),
        agents: { get: () => undefined },
        dataRoot,
        configDir: join(home, 'dsh-workbench'),
        logger: { warn: () => {}, info: () => {} },
      })
      // 真存一轮检查点，逼出 git 运行器（钩子目录在它身上）。
      await startTurn(service, 's1', 1, repo)
      service.dispose()
    }
    const after = readdirSync(tmpdir()).filter(name => name.startsWith('dwb-git-hooks-')).length
    assert.equal(after, before, '服务起两次，系统临时目录里不增加 dwb-git-hooks-*')
    // 钩子目录固定在数据目录下、不删。
    assert.equal(existsSync(join(dataRoot, '.no-hooks')), true)
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})

test('记录：config 的 waitSeconds 超出 1–60 答 400，写失败答 500', async () => {
  const work = mkdtempSync(join(tmpdir(), 'dwb-rec-'))
  try {
    const scene = recordScenario({})
    const post = body => scene.service.configFetch(new Request('http://dsh/api', { method: 'POST', body: JSON.stringify(body) }))
    // 3_000_000 会让 setTimeout 溢出成 1 毫秒，必须答 400。
    let response = await post({ keepDays: 14, maxStoreMB: 2048, skipPresets: [], waitSeconds: 3_000_000, maxFileMB: 2 })
    assert.equal(response.status, 400)
    assert.equal((await response.json()).reason, 'bad-request')
    response = await post({ keepDays: 14, maxStoreMB: 2048, skipPresets: [], waitSeconds: 61, maxFileMB: 2 })
    assert.equal(response.status, 400)
    response = await post({ keepDays: 14, maxStoreMB: 2048, skipPresets: [], waitSeconds: 60, maxFileMB: 2 })
    assert.equal(response.status, 200)
    // 配置目录写不进去（权限）：这是服务器的事，答 500 failed，不是 400。
    await chmod(scene.configDir, 0o500)
    try {
      response = await post({ keepDays: 14, maxStoreMB: 2048, skipPresets: [], waitSeconds: 5, maxFileMB: 2 })
      assert.equal(response.status, 500)
      const body = await response.json()
      assert.equal(body.reason, 'failed')
      // 只给错误码和参数，网页端写在「保存失败：」后面；原始报错只进日志。
      assert.equal(body.errorCode, 'permission-denied')
      assert.ok(body.errorParams.target.startsWith(scene.configDir), body.errorParams.target)
      assert.doesNotMatch(JSON.stringify(body), /EACCES|permission denied, /u)
      assert.match(scene.warnLog.join('\n'), /EACCES/u, '原始报错记进日志')
    } finally {
      await chmod(scene.configDir, 0o755)
    }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})

test('存点后启用内容过滤器时预览和确认都不再暂存文件，逐项撤销仍可用', async t => {
  const repo = tempDirSync('dwb-filter-')
  await runGit(repo, ['init'])
  const subprocess = createLocalSubprocess()
  const { service } = recordScenario({ subprocess })
  t.after(() => service.dispose())
  const note = join(repo, 'note.dat')
  await write(note, 'before')
  await startTurn(service, 's1', 1, repo)
  await write(note, 'edited')
  const p = await (await service.preview('s1', 1)).json()
  const restore = () => service.restore('s1', 1, p.version, p.cwd, p.manifest)
  const result = await (await restore()).json()
  assert.equal(result.restored, 1)
  await write(join(repo, '.gitattributes'), '*.dat filter=sample\n')
  const spawn = subprocess.spawn
  let adds = 0
  subprocess.spawn = spec => {
    if (spec.argv.includes('add')) adds++
    return spawn(spec)
  }
  const preview = await service.preview('s1', 1)
  const blocked = await restore()
  assert.equal(adds, 0)
  for (const response of [preview, blocked]) {
    assert.equal(response.status, 409)
    assert.equal((await response.json()).reason, 'content-filter')
  }
  assert.equal((await service.undo('s1', result.undoId)).status, 200)
  assert.equal(await readFile(note, 'utf8'), 'edited')
  assert.equal(adds, 0)
})

for (const when of ['初查', '队头复核']) {
  for (const fault of ['不可读', '坏行']) test('清理时' + when + '遇到日志' + fault + '不按目录时间删除', async t => {
    const { default: fs } = await import('node:fs/promises')
    const { syncBuiltinESMExports } = await import('node:module')
    const { store, service } = recordScenario({ persistence: [{ header: { id: 's' } }] })
    t.after(() => service.dispose())
    const dir = store.sessionDir('s'), log = join(dir, 'checkpoints-v2.jsonl')
    const old = new Date(Date.now() - 16 * 86_400_000)
    const entry = { kind: 'files', turn: 1, seq: 1, root: dir, time: old.getTime(), captures: {} }
    await store.appendEntry('s', entry)
    await utimes(dir, old, old)
    if (when === '初查') await store.appendEntry('s', { ...entry, turn: 2, seq: 3, time: Date.now() })
    const read = fs.readFile
    let reads = 0
    const hook = t.mock.method(fs, 'readFile', async (file, ...args) => {
      if (file === log && ++reads >= (when === '初查' ? 1 : 2)) {
        if (fault === '不可读') throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
        return JSON.stringify(entry) + '\n{"turn":2'
      }
      return read(file, ...args)
    })
    syncBuiltinESMExports()
    try { await service.cleanup() } finally { hook.mock.restore(); syncBuiltinESMExports() }
    assert.equal(reads, when === '初查' ? 1 : 2)
    assert.deepEqual((await store.readEntries('s')).map(row => row.turn), when === '初查' ? [1, 2] : [1])
    await service.cleanup()
    assert.equal(existsSync(dir), when === '初查')
  })
}

for (const source of ['全局属性', '被忽略的属性文件']) {
  test(source + '中的过滤器阻止新建 Git 树，也阻止打开旧快照', async t => {
    const home = tempDirSync('dwb-attr-home-'), repo = tempDirSync('dwb-attr-repo-')
    const subprocess = createLocalSubprocess({ home })
    const { service, store } = recordScenario({ subprocess })
    t.after(() => service.dispose())
    const git = async args => {
      const r = await runGit(repo, args, { home })
      assert.equal(r.exitCode, 0, r.stderr)
      return r.stdout
    }
    await git(['init'])
    const note = join(repo, 'note.txt')
    await write(note, 'raw')
    await startTurn(service, 's1', 1, repo)
    const p = await (await service.preview('s1', 1)).json()
    assert.equal(p.kind, 'git')
    if (source === '全局属性') {
      await write(join(home, 'attrs'), '*.txt filter=fixture\n')
      await git(['config', '--global', 'core.attributesFile', join(home, 'attrs')])
    } else {
      await write(join(repo, '.gitignore'), '.gitattributes\n')
      await write(join(repo, '.gitattributes'), '*.txt filter=fixture\n')
    }
    assert.match(await git(['check-attr', 'filter', '--', 'note.txt']), /filter: fixture/)
    const spawn = subprocess.spawn
    let adds = 0
    subprocess.spawn = spec => {
      if (spec.argv.includes('add')) adds++
      return spawn(spec)
    }
    await write(note, 'changed')
    await startTurn(service, 's1', 2, repo)
    const result = await service.restore('s1', 1, p.version, p.cwd, p.manifest)
    const preview = await service.preview('s1', 1)
    await rm(note)
    const missing = await service.preview('s1', 1)
    assert.equal(adds, 0)
    assert.deepEqual((await store.readEntries('s1')).map(entry => entry.kind), ['git', 'files'])
    for (const response of [result, preview, missing]) {
      assert.equal(response.status, 409)
      assert.equal((await response.json()).reason, 'content-filter')
    }
  })
}

test('过滤器检查的候选或属性输出不完整时不建树', async t => {
  const repo = tempDirSync('dwb-attr-truncated-')
  await runGit(repo, ['init'])
  await write(join(repo, 'a.txt'), 'raw')
  for (const fault of ['ls-files', 'check-attr', 'short']) {
    const subprocess = createLocalSubprocess()
    const { store, service } = recordScenario({ subprocess })
    t.after(() => service.dispose())
    const spawn = subprocess.spawn
    let adds = 0
    subprocess.spawn = spec => {
      if (spec.argv.includes('add')) adds++
      const child = spawn(spec)
      if (spec.argv.includes(fault === 'short' ? 'check-attr' : fault)) {
        child.collected.stdout.readFrom = () => ({ text: '', lossy: fault !== 'short' })
      }
      return child
    }
    await startTurn(service, 's1', 1, repo)
    assert.equal(adds, 0, fault)
    assert.equal((await store.readEntries('s1')).some(row => row.kind === 'git'), false)
  }
})

test('Git 忽略属性里的否定模式时仍能保存和预览，提示读取失败时不建树', async t => {
  const repo = tempDirSync('dwb-attr-warning-')
  await runGit(repo, ['init'])
  await write(join(repo, '.gitattributes'), '!foo text\n')
  await write(join(repo, 'note.txt'), 'before')
  const check = await runGit(repo, ['check-attr', 'filter', '--', 'note.txt'])
  assert.equal(check.exitCode, 0)
  assert.match(check.stderr, /warning: Negative patterns/i)
  const subprocess = createLocalSubprocess()
  const { store, service } = recordScenario({ subprocess })
  t.after(() => service.dispose())
  await startTurn(service, 's1', 1, repo)
  assert.deepEqual((await store.readEntries('s1')).map(row => row.kind), ['git'])
  await write(join(repo, 'note.txt'), 'after')
  const preview = await (await service.preview('s1', 1)).json()
  assert.deepEqual(preview.files.map(row => row.path), ['note.txt'])

  const spawn = subprocess.spawn
  let adds = 0
  subprocess.spawn = spec => {
    if (spec.argv.includes('add')) adds++
    const child = spawn(spec)
    if (spec.argv.includes('check-attr')) {
      child.collected.stderr.readFrom = () => ({ text: "warning: unable to access '.gitattributes'\n", lossy: false })
    }
    return child
  }
  await startTurn(service, 's1', 2, repo)
  assert.equal(adds, 0)
  assert.equal((await store.readEntries('s1')).length, 1)
})
