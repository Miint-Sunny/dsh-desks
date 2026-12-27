import { createCheckpointsStore } from '../lib/checkpoints-store.js'
/**
 * 检查点的路由和整条链路（lib/checkpoints.js 的 createCheckpointsService + 路由注册）：
 * 真 git 临时仓库里 turn/start 存档 → 改文件 → preview 列差异 → restore 恢复 → undo 撤销，
 * 每一步前后的树对得上；list / config、bad-request、no-checkpoint、not-eligible、
 * running、busy、expired（gc 之后）各答各的状态码。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerCheckpointsRoutes } from '../lib/checkpoints.js'
import { writeCheckpointsConfig } from '../lib/checkpoints-state.js'
import { COMMIT_IDENTITY, createLocalCheckpointsService, createLocalSubprocess, runGit } from './checkpoints-spawn.mjs'

const write = (path, text) => writeFile(path, text, 'utf8')

/**
 * 搭一套服务场景：临时 DSH_HOME（configDir 是它下面的 dsh-workbench，dataRoot 是
 * dsh-workbench/checkpoints）、真 git 仓库当会话工作目录、五个路由都注册好。
 * @param {{ runningIds?: string[], persistence?: { header: { id: string } }[], clock?: () => number, writableRoots?: Function }} [options] 会话运行态和持久清单、时钟、会话的其他可写文件夹。
 * @returns 情景：service、routes、repo、home 等。
 */
async function serviceScenario(options = {}) {
  const work = mkdtempSync(join(tmpdir(), 'dwb-svc-'))
  const repo = join(work, 'repo')
  const made = await runGit(work, ['init', repo])
  assert.equal(made.exitCode, 0, made.stderr)
  const home = join(work, 'dsh-home')
  const dataRoot = join(home, 'dsh-workbench', 'checkpoints')
  const configDir = join(home, 'dsh-workbench')
  writeCheckpointsConfig(configDir, { keepDays: 14, maxStoreMB: 2048, skipPresets: ['whale'], waitSeconds: 5, maxFileMB: 2 })
  const running = new Set(options.runningIds ?? [])
  const service = createLocalCheckpointsService({
    subprocess: createLocalSubprocess({ home: join(work, 'git-home') }),
    agents: { get: id => (running.has(id) ? { status: 'running' } : undefined) },
    sessionPersistence: options.persistence === undefined ? undefined : { list: async () => options.persistence },
    dataRoot,
    configDir,
    clock: options.clock,
    writableRoots: options.writableRoots,
    logger: { warn: () => {}, info: () => {} },
  })
  const routes = new Map()
  const scope = {
    effect: fn => { const dispose = fn(); return () => dispose() },
    connection: { fetch: { register: route => { routes.set(route.path, route); return () => routes.delete(route.path) } } },
  }
  registerCheckpointsRoutes(scope, service)
  return { work, repo, home, dataRoot, configDir, service, routes, running }
}

/** 起一轮：turn/start 事件喂给服务。 */
const startTurn = (service, sessionId, turn, cwd, header = {}) =>
  service.onSessionEvent({ id: sessionId, header: { cwd, ...header } }, { type: 'turn/start', seq: turn * 10, data: { turn } })

const post = async (route, body) => route.fetch(new Request('http://dsh/api', { method: 'POST', body: JSON.stringify(body) }))

test('preview 写明会话能写、但检查点不包含的文件夹；读不出时照常预览', async () => {
  let roots
  const scene = await serviceScenario({ writableRoots: session => roots(session) })
  try {
    await startTurn(scene.service, 's1', 1, scene.repo)
    await scene.service.onPreExecute({ agent: { session: { id: 's1' } } }, () => 'next-result')
    const root = await realpath(scene.repo), outside = join(scene.work, '第二个目录')
    const uncovered = async () => (await (await scene.service.preview('s1', 1)).json()).uncovered
    // 仓库里面的目录在快照范围内；同一个目录登记几次只列一次。
    roots = session => session.id === 's1' ? [outside, join(root, 'packages'), root, outside] : []
    assert.deepEqual(await uncovered(), [outside])
    // 快照不保存嵌套仓库和子模块的内容，写在里面的改动同样不会恢复。
    const vendor = join(root, 'vendor'), submodule = join(root, 'packages', 'sub')
    await mkdir(join(vendor, '.git'), { recursive: true })
    await mkdir(join(submodule, 'src'), { recursive: true })
    await write(join(submodule, '.git'), 'gitdir: ../../.git/modules/sub\n')
    roots = () => [vendor, join(submodule, 'src'), join(root, 'packages')]
    assert.deepEqual(await uncovered(), [vendor, join(submodule, 'src')])
    roots = () => { throw new Error('sandbox root is invalid') }
    assert.deepEqual(await uncovered(), [])
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('routes：整条链路 turn/start 存档、preview 列差异、restore 恢复、undo 撤销', async () => {
  const scene = await serviceScenario()
  try {
    await write(join(scene.repo, 'base.txt'), '底稿\n')
    await startTurn(scene.service, 's1', 1, scene.repo)
    // 等这一轮的检查点存完（pre-execute 等的就是这条队列）。
    await scene.service.onPreExecute({ agent: { session: { id: 's1' } } }, () => 'next-result')

    // list：合格、一条记录、还没有可撤销的恢复。
    let answered = await (await scene.routes.get('/api/dsh-workbench.checkpoints.list').fetch(new Request('http://dsh/api?sessionId=s1'))).json()
    assert.equal(answered.ok, true)
    assert.equal(answered.eligible, true)
    assert.equal(answered.full, false)
    assert.deepEqual(answered.entries.map(entry => ({ turn: entry.turn, kind: entry.kind })), [{ turn: 1, kind: 'git' }])
    assert.equal(answered.undo, null)

    // 改文件再开第二轮，检查点记的是每轮开始前的样子。
    await write(join(scene.repo, 'notes.md'), '这一轮写的\n')
    await write(join(scene.repo, 'base.txt'), '改过的底稿\n')
    await startTurn(scene.service, 's1', 2, scene.repo)
    await scene.service.onPreExecute({ agent: { session: { id: 's1' } } }, () => 'next-result')

    answered = await (await scene.routes.get('/api/dsh-workbench.checkpoints.list').fetch(new Request('http://dsh/api?sessionId=s1'))).json()
    assert.deepEqual(answered.entries.map(entry => entry.turn), [1, 2])

    // preview 第 1 轮：notes.md 是删除（检查点之后新建），base.txt 是写回。
    let preview = await (await post(scene.routes.get('/api/dsh-workbench.checkpoints.preview'), { sessionId: 's1', turn: 1 })).json()
    assert.equal(preview.ok, true)
    assert.equal(preview.kind, 'git')
    assert.equal(preview.cwdInside, true)
    assert.equal(preview.root, await realpath(scene.repo))
    assert.equal(preview.total, 2)
    const byPath = Object.fromEntries(preview.files.map(file => [file.path, file]))
    assert.equal(byPath['notes.md'].action, 'delete')
    assert.equal(byPath['base.txt'].action, 'restore')
    assert.equal(byPath['base.txt'].deleted, 1)

    // restore 第 1 轮：文件回到第 1 轮开始前，list 的 undo 有了。
    let restored = await (await post(scene.routes.get('/api/dsh-workbench.checkpoints.restore'), { sessionId: 's1', turn: 1, version: preview.version })).json()
    assert.equal(restored.ok, true)
    assert.equal(restored.restored, 2)
    assert.deepEqual(restored.skipped, [])
    assert.equal(await readFile(join(scene.repo, 'base.txt'), 'utf8'), '底稿\n')
    await assert.rejects(stat(join(scene.repo, 'notes.md')), /ENOENT/)
    answered = await (await scene.routes.get('/api/dsh-workbench.checkpoints.list').fetch(new Request('http://dsh/api?sessionId=s1'))).json()
    assert.deepEqual(answered.undo, { time: answered.undo.time, turn: 1, undoId: restored.undoId })
    assert.ok(Number.isSafeInteger(answered.undo.time))

    // 撤销：文件回到恢复前（第 2 轮开始）的样子。
    const stale = await post(scene.routes.get('/api/dsh-workbench.checkpoints.undo'), { sessionId: 's1', undoId: 'another-point' })
    assert.equal(stale.status, 409)
    assert.ok(restored.undoId)
    const legacy = await post(scene.routes.get('/api/dsh-workbench.checkpoints.undo'), { sessionId: 's1' })
    assert.equal(legacy.status, 409)
    assert.equal((await legacy.json()).reason, 'undo-stale')
    assert.equal(await readFile(join(scene.repo, 'base.txt'), 'utf8'), '底稿\n')
    let undone = await post(scene.routes.get('/api/dsh-workbench.checkpoints.undo'), { sessionId: 's1', undoId: restored.undoId })
    assert.equal(undone.ok, true)
    assert.equal(await readFile(join(scene.repo, 'base.txt'), 'utf8'), '改过的底稿\n')
    assert.equal(await readFile(join(scene.repo, 'notes.md'), 'utf8'), '这一轮写的\n')
    // 撤销成功后撤销点清掉：list 的 undo 回到 null，再 undo 答 404 no-checkpoint。
    answered = await (await scene.routes.get('/api/dsh-workbench.checkpoints.list').fetch(new Request('http://dsh/api?sessionId=s1'))).json()
    assert.equal(answered.undo, null)
    const again = await post(scene.routes.get('/api/dsh-workbench.checkpoints.undo'), { sessionId: 's1' })
    assert.equal(again.status, 404)
    assert.equal((await again.json()).reason, 'no-checkpoint')
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('routes：预览包含第 50 项之后的删除路径和操作，保留忽略规则提示', async () => {
  const scene = await serviceScenario()
  try {
    await write(join(scene.repo, '.gitignore'), 'build/\n')
    for (let index = 0; index < 60; index += 1) await write(join(scene.repo, `f${index}.txt`), `${index}\n`)
    await startTurn(scene.service, 's1', 1, scene.repo)
    await scene.service.onPreExecute({ agent: { session: { id: 's1' } } }, () => undefined)
    for (let index = 0; index < 60; index += 1) await write(join(scene.repo, `f${index}.txt`), '改\n')
    await write(join(scene.repo, '.gitignore'), '')
    await write(join(scene.repo, 'z-notes.txt'), 'draft')
    const preview = await (await post(scene.routes.get('/api/dsh-workbench.checkpoints.preview'), { sessionId: 's1', turn: 1 })).json()
    assert.equal(preview.total, 62)
    assert.equal(preview.files.length, 62)
    assert.equal(preview.truncated, false)
    assert.equal(preview.counts.delete, 1)
    assert.equal(preview.files.find(item => item.path === 'z-notes.txt').action, 'delete')
    assert.deepEqual(preview.files.map(item => item.path), preview.manifest.map(item => item.path))
    assert.deepEqual(preview.notes, ['gitignore-changed'])
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('routes：bad-request、no-checkpoint、not-eligible、running、busy 按状态码答', async () => {
  const scene = await serviceScenario()
  try {
    await write(join(scene.repo, 'a.txt'), 'a\n')
    await startTurn(scene.service, 's1', 1, scene.repo)
    await scene.service.onPreExecute({ agent: { session: { id: 's1' } } }, () => undefined)

    const { version } = await (await scene.service.preview('s1', 1)).json()
    // bad-request：会话 ID 不合法、轮次号不合法、请求体不是 JSON。
    let response = await scene.routes.get('/api/dsh-workbench.checkpoints.list').fetch(new Request('http://dsh/api?sessionId=../etc'))
    assert.equal(response.status, 400)
    assert.equal((await response.json()).reason, 'bad-request')
    response = await post(scene.routes.get('/api/dsh-workbench.checkpoints.preview'), { sessionId: 's1', turn: 0 })
    assert.equal(response.status, 400)
    response = await scene.routes.get('/api/dsh-workbench.checkpoints.restore').fetch(new Request('http://dsh/api', { method: 'POST', body: '{nope' }))
    assert.equal(response.status, 400)

    // no-checkpoint：这一轮没有存过。
    response = await post(scene.routes.get('/api/dsh-workbench.checkpoints.preview'), { sessionId: 's1', turn: 9 })
    assert.equal(response.status, 404)
    assert.equal((await response.json()).reason, 'no-checkpoint')
    // 什么都没有的会话也是 no-checkpoint。
    response = await post(scene.routes.get('/api/dsh-workbench.checkpoints.restore'), { sessionId: 's2', turn: 1, version })
    assert.equal(response.status, 404)
    assert.equal((await response.json()).reason, 'no-checkpoint')

    // not-eligible：子智能体会话。
    await startTurn(scene.service, 's3', 1, scene.repo, { origin: 'subagent' })
    response = await post(scene.routes.get('/api/dsh-workbench.checkpoints.preview'), { sessionId: 's3', turn: 1 })
    assert.equal(response.status, 404)
    assert.equal((await response.json()).reason, 'not-eligible')

    // running：会话运行中拒绝恢复和撤销。
    scene.running.add('s1')
    response = await post(scene.routes.get('/api/dsh-workbench.checkpoints.restore'), { sessionId: 's1', turn: 1, version })
    assert.equal(response.status, 409)
    assert.equal((await response.json()).reason, 'running')
    response = await post(scene.routes.get('/api/dsh-workbench.checkpoints.undo'), { sessionId: 's1' })
    assert.equal(response.status, 409)
    assert.equal((await response.json()).reason, 'running')
    scene.running.delete('s1')

    // busy：同一个会话并发两次恢复，第二次 409。
    const first = post(scene.routes.get('/api/dsh-workbench.checkpoints.restore'), { sessionId: 's1', turn: 1, version })
    const second = await post(scene.routes.get('/api/dsh-workbench.checkpoints.restore'), { sessionId: 's1', turn: 1, version })
    assert.equal(second.status, 409)
    assert.equal((await second.json()).reason, 'busy')
    assert.equal((await first).status, 200)
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('routes：检查点对象被 gc 清掉后 restore 答 410 expired', async () => {
  const scene = await serviceScenario()
  try {
    await write(join(scene.repo, 'a.txt'), '第一版\n')
    await runGit(scene.repo, [...COMMIT_IDENTITY, 'add', '-A'])
    await runGit(scene.repo, [...COMMIT_IDENTITY, 'commit', '-m', 'one'])
    await startTurn(scene.service, 's1', 1, scene.repo)
    await scene.service.onPreExecute({ agent: { session: { id: 's1' } } }, () => undefined)
    const { version } = await (await scene.service.preview('s1', 1)).json()
    // 树在仓库对象库里：改历史再 gc，检查点就失效了。
    await write(join(scene.repo, 'a.txt'), '第二版\n')
    await runGit(scene.repo, [...COMMIT_IDENTITY, 'add', '-A'])
    await runGit(scene.repo, [...COMMIT_IDENTITY, 'commit', '--amend', '-m', 'two'])
    await runGit(scene.repo, ['reflog', 'expire', '--expire=now', '--all'])
    await runGit(scene.repo, ['gc', '--prune=now'])
    const response = await post(scene.routes.get('/api/dsh-workbench.checkpoints.restore'), { sessionId: 's1', turn: 1, version })
    assert.equal(response.status, 410)
    assert.equal((await response.json()).reason, 'expired')
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('routes：list 按头判合格性（预设被排除、没有工作目录），重启后按 meta', async () => {
  const scene = await serviceScenario({ clock: () => 12345 })
  try {
    await write(join(scene.repo, 'a.txt'), 'a\n')
    // 预设被排除的会话不存。
    await startTurn(scene.service, 'whale-1', 1, scene.repo, { agentPreset: 'whale' })
    await scene.service.onPreExecute({ agent: { session: { id: 'whale-1' } } }, () => undefined)
    let answered = await (await scene.routes.get('/api/dsh-workbench.checkpoints.list').fetch(new Request('http://dsh/api?sessionId=whale-1'))).json()
    assert.equal(answered.eligible, false)
    assert.deepEqual(answered.entries, [])

    // 没有工作目录的会话不存。
    await startTurn(scene.service, 'no-cwd', 1, undefined, {})
    await scene.service.onPreExecute({ agent: { session: { id: 'no-cwd' } } }, () => undefined)
    answered = await (await scene.routes.get('/api/dsh-workbench.checkpoints.list').fetch(new Request('http://dsh/api?sessionId=no-cwd'))).json()
    assert.equal(answered.eligible, false)

    // 正常会话存了以后「重启」（放掉内存状态），list 按 meta 照样答合格、条目还在。
    await startTurn(scene.service, 's1', 1, scene.repo)
    await scene.service.onPreExecute({ agent: { session: { id: 's1' } } }, () => undefined)
    scene.service.dispose()
    answered = await (await scene.routes.get('/api/dsh-workbench.checkpoints.list').fetch(new Request('http://dsh/api?sessionId=s1'))).json()
    assert.equal(answered.eligible, true)
    assert.deepEqual(answered.entries.map(entry => entry.turn), [1])
    assert.equal(answered.entries[0].time, 12345)
    // 时间是注入的固定值。
    assert.equal(answered.entries[0].time, 12345)
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('后来排除预设只停止新存档，旧检查点和撤销入口在释放会话前后都可用', async t => {
  const scene = await serviceScenario()
  const { service, repo, routes } = scene
  t.after(async () => { await service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const { checkpointsEntryView } = await import('../src/client/checkpoints.js')
  const session = { id: 's1', header: { cwd: repo, agentPreset: 'coding' } }
  await write(join(repo, 'a'), 'before')
  await startTurn(service, session.id, 1, repo, session.header)
  await service.onPreExecute({ agent: { session } }, () => true)
  await write(join(repo, 'a'), 'after')
  service.onSessionEvent(session, { type: 'turn/end', seq: 11, data: { turn: 1, reason: { kind: 'completed' } } })
  const restored = await (await service.restore(session.id, 1)).json()
  assert.ok(restored.undoId)
  const config = routes.get('/api/dsh-workbench.checkpoints.config')
  const { config: base } = await (await config.fetch(new Request('http://dsh/api'))).json()
  assert.equal((await post(config, { base, config: { ...base, skipPresets: ['coding'] } })).status, 200)
  await startTurn(service, session.id, 2, repo, session.header)
  await service.onPreExecute({ agent: { session } }, () => true)
  service.onSessionEvent(session, { type: 'turn/end', seq: 21, data: { turn: 2, reason: { kind: 'completed' } } })
  for (const released of [false, true]) {
    if (released) service.onSessionDisposed(session.id)
    const value = await (await service.list(session.id)).json()
    assert.deepEqual(value.entries.map(entry => entry.turn), [1])
    assert.equal(value.undo?.undoId, restored.undoId)
    assert.equal(checkpointsEntryView({ value }, { turn: 1, seq: 10, running: false }).ok, true)
  }
})

test('routes：config 读写（GET 默认、POST 校验保存、坏体 400）', async () => {
  const scene = await serviceScenario()
  try {
    const route = scene.routes.get('/api/dsh-workbench.checkpoints.config')
    let answered = await (await route.fetch(new Request('http://dsh/api'))).json()
    assert.equal(answered.ok, true)
    assert.equal(answered.config.keepDays, 14)
    assert.deepEqual(answered.config.skipPresets, ['whale']) // 情景里写进去的
    answered = await (await post(route, { keepDays: 7, maxStoreMB: 100, skipPresets: ['whale'], waitSeconds: 3, maxFileMB: 4 })).json()
    assert.equal(answered.ok, true)
    assert.deepEqual(answered.config, { keepDays: 7, maxStoreMB: 100, skipPresets: ['whale'], waitSeconds: 3, maxFileMB: 4 })
    answered = await (await route.fetch(new Request('http://dsh/api'))).json()
    assert.deepEqual(answered.config, { keepDays: 7, maxStoreMB: 100, skipPresets: ['whale'], waitSeconds: 3, maxFileMB: 4 })
    // 缺 maxFileMB 也是 400（五个字段都要有）。
    const missing = await post(route, { keepDays: 7, maxStoreMB: 100, skipPresets: [], waitSeconds: 3 })
    assert.equal(missing.status, 400)
    const bad = await post(route, { keepDays: -1, maxStoreMB: 100, skipPresets: [], waitSeconds: 3, maxFileMB: 2 })
    assert.equal(bad.status, 400)
    const badBody = await bad.json()
    assert.equal(badBody.reason, 'bad-request')
    // 只给错误码和参数，句子由网页端按界面语言写。
    assert.equal(badBody.errorCode, 'config-invalid')
    assert.deepEqual(badBody.errorParams, { field: 'keepDays' })
    assert.equal(badBody.detail, undefined)
    const notJson = await route.fetch(new Request('http://dsh/api', { method: 'POST', body: 'nope' }))
    assert.equal(notJson.status, 400)
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('routes：处理函数抛错时答 500 failed 加错误码，原始报错只进日志', async () => {
  const routes = new Map()
  const scope = {
    effect: fn => { const dispose = fn(); return () => dispose() },
    connection: { fetch: { register: route => { routes.set(route.path, route); return () => routes.delete(route.path) } } },
  }
  const boom = async () => { throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' }) }
  const warned = []
  scope.logger = { warn: message => warned.push(message) }
  registerCheckpointsRoutes(scope, { list: boom, preview: boom, restore: boom, undo: boom, configFetch: boom })
  for (const suffix of ['preview', 'restore', 'undo']) {
    const response = await post(routes.get(`/api/dsh-workbench.checkpoints.${suffix}`), { sessionId: 's1', turn: 1, version: '0'.repeat(64) })
    assert.equal(response.status, 500, suffix)
    const body = await response.json()
    assert.equal(body.reason, 'failed', suffix)
    assert.equal(body.errorCode, 'system-error', suffix)
    assert.deepEqual(body.errorParams, { code: 'EIO' }, suffix)
    assert.doesNotMatch(JSON.stringify(body), /i\/o error/u, suffix)
    assert.match(warned.at(-1), /EIO: i\/o error, read/u, suffix)
  }
})

test('预览后 Git 工作区变化不覆盖，重新预览后可恢复', async t => {
  const s = await serviceScenario()
  t.after(async () => { await s.service.dispose(); await rm(s.work, { recursive: true, force: true }) })
  const file = join(s.repo, 'a')
  await write(file, '0')
  await startTurn(s.service, 's1', 1, s.repo)
  await s.service.onPreExecute({ agent: { session: { id: 's1' } } }, () => {})
  await write(file, '1')
  const call = (name, version) => post(s.routes.get('/api/dsh-workbench.checkpoints.' + name), { sessionId: 's1', turn: 1, version })
  const first = await (await call('preview')).json()
  await write(file, '2')
  assert.equal((await call('restore', first.version)).status, 409)
  assert.equal(await readFile(file, 'utf8'), '2')
  const next = await (await call('preview')).json()
  assert.equal((await call('restore', next.version)).status, 200)
  assert.equal(await readFile(file, 'utf8'), '0')
})

test('两页分别保存保留天数和文件上限，冲突时不覆盖', async t => {
  const s = await serviceScenario()
  t.after(async () => { await s.service.dispose(); await rm(s.work, { recursive: true, force: true }) })
  const route = s.routes.get('/api/dsh-workbench.checkpoints.config')
  const { createCheckpointsApi } = await import('../src/client/checkpoints.js')
  const open = () => createCheckpointsApi((url, init) => route.fetch(new Request('http://localhost/' + url, init))).config
  const a = open(), b = open()
  const { config: first } = await a.read(), { config: second } = await b.read()
  assert.ok((await a.write({ ...first, keepDays: 90 }, first)).ok)
  assert.ok((await b.write({ ...second, maxFileMB: 3 }, second)).ok)
  const saved = (await a.read()).config
  assert.deepEqual([saved.keepDays, saved.maxFileMB], [90, 3])
  assert.equal((await b.write({ ...second, keepDays: 5 }, second)).ok, false)
})

test('原工作目录变成独立仓库后不回放父仓库的树', async t => {
  const s = await serviceScenario()
  t.after(async () => { await s.service.dispose(); await rm(s.work, { recursive: true, force: true }) })
  const { mkdir } = await import('node:fs/promises')
  const cwd = join(s.repo, 'module'), file = join(cwd, 'a')
  await mkdir(cwd)
  await write(file, 'before')
  await write(join(s.repo, 'top'), 'top')
  const turn = async n => {
    startTurn(s.service, 's1', n, cwd)
    await s.service.onPreExecute({ agent: { session: { id: 's1' } } }, () => {})
  }
  await turn(1)
  await write(file, 'after')
  const restored = await (await s.service.restore('s1', 1)).json()
  assert.ok(restored.ok)
  assert.equal((await runGit(cwd, ['init'])).exitCode, 0)
  assert.equal((await s.service.preview('s1', 1)).status, 409)
  assert.equal((await s.service.undo('s1', restored.undoId)).status, 409)
  await turn(2)
  assert.equal((await s.service.restore('s1', 1)).status, 409)
  assert.equal(await readFile(file, 'utf8'), 'before')
  assert.equal((await s.service.preview('s1', 2)).status, 200)
})

test('Git 旧请求漏传版本不能覆盖预览后新改动的第二个文件', async t => {
  const s = await serviceScenario()
  t.after(async () => { await s.service.dispose(); await rm(s.work, { recursive: true, force: true }) })
  const a = join(s.repo, 'a'), b = join(s.repo, 'b')
  for (const f of [a, b]) await write(f, '0')
  await startTurn(s.service, 's1', 1, s.repo)
  await s.service.onPreExecute({ agent: { session: { id: 's1' } } }, () => {})
  await write(a, '1')
  const before = await (await s.service.preview('s1', 1)).json()
  assert.deepEqual(before.files.map(f => f.path), ['a'])
  await write(b, 'later')
  for (const version of [undefined, null, '', {}, 'bad', before.version]) {
    const reply = await post(s.routes.get('/api/dsh-workbench.checkpoints.restore'), { sessionId: 's1', turn: 1, version })
    assert.equal((await reply.json()).reason, 'preview-changed')
    assert.equal(reply.status, 409)
    assert.equal(await readFile(a, 'utf8'), '1')
    assert.equal(await readFile(b, 'utf8'), 'later')
  }
})

test('缺根目录的旧树不借用子仓库下一轮的元信息', async t => {
  const s = await serviceScenario()
  t.after(async () => { await s.service.dispose(); await rm(s.work, { recursive: true, force: true }) })
  const { mkdir } = await import('node:fs/promises')
  const cwd = join(s.repo, 'module'), file = join(cwd, 'a')
  await mkdir(cwd)
  await write(file, 'before')
  await write(join(s.repo, 'top'), 'top')
  const turn = async n => {
    await startTurn(s.service, 's1', n, cwd)
    await s.service.onPreExecute({ agent: { session: { id: 's1' } } }, () => {})
  }
  await turn(1)
  const log = join(s.dataRoot, 's1', 'checkpoints-v2.jsonl')
  const first = JSON.parse(await readFile(log, 'utf8'))
  delete first.root
  await write(log, JSON.stringify(first) + '\n')
  assert.equal((await runGit(cwd, ['init'])).exitCode, 0)
  await write(file, 'latest')
  await turn(2)
  const preview = await s.service.preview('s1', 1)
  assert.equal(preview.status, 409)
  assert.equal((await s.service.restore('s1', 1, '0'.repeat(64))).status, 409)
  assert.equal(await readFile(file, 'utf8'), 'latest')
  assert.equal((await s.service.preview('s1', 2)).status, 200)
})

test('无法确认归属的旧撤销树不能使用会话元信息补根', async t => {
  const s = await serviceScenario()
  t.after(async () => { await s.service.dispose(); await rm(s.work, { recursive: true, force: true }) })
  const file = join(s.repo, 'a')
  await write(file, 'before')
  await startTurn(s.service, 's1', 1, s.repo)
  await s.service.onPreExecute({ agent: { session: { id: 's1' } } }, () => {})
  await write(file, 'later')
  const result = await (await s.service.restore('s1', 1)).json()
  const path = join(s.dataRoot, 's1', 'restore-v2.jsonl')
  const point = await createCheckpointsStore(s.dataRoot).readRestore('s1')
  delete point.root
  await write(path, JSON.stringify(point))
  assert.equal((await s.service.undo('s1', result.undoId)).status, 409)
  assert.equal((await (await s.service.list('s1')).json()).undo, null)
  assert.equal(await readFile(file, 'utf8'), 'before')
})
