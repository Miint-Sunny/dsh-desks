/**
 * 检查点的接线（lib/checkpoints.js 的 applyCheckpoints）：假 ctx 上挂钩子和路由，真 git
 * 临时仓库里验证 session/event 触发存档、tools/pre-execute 等队列且不吞 next()、超时放行、
 * 卸载撤掉全部注册；清理（过期、归档满天数、对账 sessionPersistence）和 domain/changed
 * 记归档时间。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import fs, { mkdir, readFile, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { createCheckpointsStore } from '../lib/checkpoints-store.js'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, registerCheckpointsRoutes } from '../lib/checkpoints.js'
import { parseCheckpointsConfig, writeCheckpointsConfig } from '../lib/checkpoints-state.js'
import { createLocalCheckpointsService, createLocalSubprocess, runGit } from './checkpoints-spawn.mjs'
import { tempDirSync } from './helpers/temp-dir.mjs'
import { checkpointsEntryView, createCheckpointsApi } from '../src/client/checkpoints.js'

/**
 * 假 ctx：effect 收注销函数、inject 收依赖和回调、on 收监听器，测试里手动驱动。
 * @param {object} services inject 回调拿到的服务表。
 * @returns 假 ctx 和登记簿。
 */
function makeCtx(services) {
  const book = { effects: [], injects: [], listeners: [] }
  const ctx = {
    effect(fn) {
      const dispose = fn()
      book.effects.push(dispose)
      return dispose
    },
    inject(deps, callback) {
      book.injects.push({ deps, callback })
      return {}
    },
  }
  const makeScope = extra => ({
    ...services,
    ...extra,
    on: (event, listener) => {
      book.listeners.push({ event, listener })
    },
    effect: ctx.effect,
    inject: ctx.inject,
    logger: { warn: () => {}, info: () => {} },
  })
  book.runInjects = () => {
    for (const { deps, callback } of book.injects.splice(0)) {
      callback(makeScope({}))
      book.runInjects()
    }
  }
  return { ctx, book }
}

/** 一套假的 DSH 服务。 */
const fakeServices = work => ({
  subprocess: createLocalSubprocess({ home: join(work, 'git-home') }),
  fs: {},
  agents: { get: () => undefined },
  sessionPersistence: { list: async () => [] },
  connection: { fetch: { register: () => () => {} } },
})

test('wiring：apply 在假 ctx 上挂钩子、注册路由，卸载全撤', async () => {
  // 等这一行的卸载钩子后，测试才释放数据目录。
  const work = tempDirSync('dwb-wire-')
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = join(work, 'dsh-home')
  try {
    await runGit(work, ['init', join(work, 'repo')])
    const { ctx, book } = makeCtx(fakeServices(work))
    apply(ctx)
    assert.deepEqual(book.injects.map(item => item.deps), [['subprocess', 'fs', 'agents', 'sessionPersistence', 'workingDirectory']])
    book.runInjects()
    // 钩子挂上了；connection 的 inject 排在队尾也被驱动，路由注册过。
    assert.deepEqual(book.listeners.map(item => item.event).sort(), [
      'domain/changed', 'fs/delete-intent', 'fs/edit-intent', 'fs/observed', 'fs/write-intent', 'session/disposed', 'session/event', 'tools/pre-execute', 'tools/result', 'working-directory/access', 'workspace/session-deleted',
    ])
    // 撤销：全部注销函数跑一遍不抛错。
    for (const dispose of book.effects.splice(0)) await dispose()
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(work, { recursive: true, force: true })
  }
})

test('wiring：会话被永久删除后马上清理它的检查点，还在的会话不动', async () => {
  const work = tempDirSync('dwb-wire-deleted-')
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = join(work, 'dsh-home')
  const sessions = join(work, 'dsh-home', 'sessions'), checkpoints = join(work, 'dsh-home', 'dsh-workbench', 'checkpoints')
  try {
    mkdirSync(sessions, { recursive: true })
    const existing = new Set(['kept', 'gone'])
    const { ctx, book } = makeCtx({ ...fakeServices(work), sessionPersistence: {
      root: sessions, list: async () => [...existing].map(id => ({ header: { id } })), stat: async id => existing.has(id) ? {} : undefined,
    } })
    apply(ctx)
    book.runInjects()
    for (const id of existing) {
      const store = createCheckpointsStore(checkpoints)
      await store.appendEntry(id, { turn: 1, seq: 0, time: Date.now(), kind: 'files', root: work, cwd: work, directoryId: 'd', rootId: 'd', captures: {} })
    }
    existing.delete('gone')
    book.listeners.find(item => item.event === 'workspace/session-deleted').listener({ sessionIds: ['gone'] })
    for (let i = 0; i < 100 && existsSync(join(checkpoints, 'gone')); i++) await new Promise(resolve => setTimeout(resolve, 10))
    assert.deepEqual(['gone', 'kept'].map(id => existsSync(join(checkpoints, id))), [false, true])
    for (const dispose of book.effects.splice(0)) await dispose()
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(work, { recursive: true, force: true })
  }
})

test('wiring：session/event 存档（合格才存）、tools/pre-execute 等队列不吞 next', async () => {
  const work = mkdtempSync(join(tmpdir(), 'dwb-wire-'))
  const repo = join(work, 'repo')
  await runGit(work, ['init', repo])
  const home = join(work, 'dsh-home')
  writeCheckpointsConfig(join(home, 'dsh-workbench'), parseCheckpointsConfig({ keepDays: 14, maxStoreMB: 2048, skipPresets: [], waitSeconds: 5, maxFileMB: 2 }))
  const calls = []
  const service = createLocalCheckpointsService({
    subprocess: createLocalSubprocess({ home: join(work, 'git-home') }),
    agents: { get: () => undefined },
    dataRoot: join(home, 'dsh-workbench', 'checkpoints'),
    configDir: join(home, 'dsh-workbench'),
    logger: { warn: () => {}, info: () => {} },
  })
  try {
    await writeFile(join(repo, 'a.txt'), 'a\n')
    // 子智能体会话不存；普通会话存。
    service.onSessionEvent({ id: 'sub-1', header: { cwd: repo, origin: 'subagent' } }, { type: 'turn/start', seq: 1, data: { turn: 1 } })
    service.onSessionEvent({ id: 's1', header: { cwd: repo } }, { type: 'turn/start', seq: 10, data: { turn: 1 } })
    // turn/start 之外的会话事件不理会。
    service.onSessionEvent({ id: 's1', header: { cwd: repo } }, { type: 'tool/result', seq: 11 })

    // pre-execute：next() 的返回值原样交回，工具执行前检查点已存完。
    const decision = await service.onPreExecute({ agent: { session: { id: 's1' } } }, () => {
      calls.push('next')
      return 'allowed'
    })
    assert.equal(decision, 'allowed')
    assert.deepEqual(calls, ['next'])
    const raw = await readFile(join(home, 'dsh-workbench', 'checkpoints', 's1', 'checkpoints-v2.jsonl'), 'utf8')
    assert.equal(raw.trim().split('\n').length, 1)
    assert.equal(existsSync(join(home, 'dsh-workbench', 'checkpoints', 'sub-1')), false)
    // 没登记过的会话直接放行。
    assert.equal(await service.onPreExecute({ agent: { session: { id: 'unknown' } } }, () => 'pass'), 'pass')
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})

test('空白会话换预设后按实际选择存点，预设服务缺席时沿用会话头', async () => {
  const home = tempDirSync('dwb-preset-'), cwd = tempDirSync('dwb-cwd-')
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const store = createCheckpointsStore(join(home, 'dsh-workbench', 'checkpoints'))
  const services = fakeServices(home)
  services.workingDirectory = { get: session => session.header.cwd }
  const selected = new Map()
  let registry = { presetForSession: session => selected.get(session) ?? session.header.agentPreset }
  services.get = name => name === 'agentPresets' ? registry : undefined
  const { ctx, book } = makeCtx(services)
  try {
    apply(ctx)
    book.runInjects()
    const emit = book.listeners.find(item => item.event === 'session/event').listener
    const beforeTool = book.listeners.find(item => item.event === 'tools/pre-execute').listener
    const turns = async (id, initial, actual) => {
      const session = { id, header: Object.freeze({ cwd, agentPreset: initial }) }
      if (actual) {
        selected.set(session, actual)
        emit(session, { type: 'agent-preset/selected', seq: 0, data: { agentPreset: actual } })
      }
      emit(session, { type: 'turn/start', seq: 1, data: { turn: 1 } })
      await beforeTool({ agent: { session } }, () => true)
      return (await store.readEntries(id)).map(entry => entry.turn)
    }
    const blocked = await turns('blocked', 'coding', 'whale')
    const allowed = await turns('allowed', 'whale', 'coding')
    assert.deepEqual({ blocked, allowed }, { blocked: [], allowed: [1] })
    registry = undefined
    assert.deepEqual(await turns('original', 'whale'), [])
    assert.deepEqual(await turns('ordinary', 'coding'), [1])
  } finally {
    for (const dispose of book.effects) await dispose()
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
})

for (const fail of [false, true]) {
  test('无工具轮次立即结束，首次列表等本会话的存档' + (fail ? '失败后返回' : '落盘且不挡其他会话'), async t => {
    const work = tempDirSync('dwb-list-'), cwd = join(work, 'repo')
    await runGit(work, ['init', cwd])
    const base = createLocalSubprocess({ home: join(work, 'git-home') })
    const started = Promise.withResolvers(), release = Promise.withResolvers()
    const service = createLocalCheckpointsService({
      subprocess: {
        async resolveExecutable(...args) {
          started.resolve()
          await release.promise
          return base.resolveExecutable(...args)
        },
        spawn(spec) {
          if (fail) throw new Error('git unavailable')
          return base.spawn(spec)
        },
      },
      agents: { get: () => undefined }, dataRoot: join(work, 'checkpoints'), logger: { warn() {} },
    })
    t.after(() => { release.resolve(); return service.dispose() })
    const session = { id: 's1', header: { cwd } }
    service.onSessionEvent(session, { type: 'turn/start', seq: 1, data: { turn: 1 } })
    await started.promise
    service.onSessionEvent(session, { type: 'turn/end', seq: 2, data: { turn: 1, reason: { kind: 'completed' } } })
    const api = createCheckpointsApi(url => service.list(new URL(url, 'http://dsh/').searchParams.get('sessionId')))
    const stop = api.watch('s1')
    t.after(stop)
    const first = api.list('s1')
    assert.deepEqual((await api.list('other')).entries, [])
    release.resolve()
    const result = await first
    assert.equal(result.ok, true)
    assert.equal(checkpointsEntryView(api.peek('s1'), { turn: 1, seq: 1, running: false }).ok, !fail)
  })
}

test('超过等待上限后工具先改了文件，迟到的 Git 树不能作为轮前检查点', async t => {
  const work = mkdtempSync(join(tmpdir(), 'dwb-wire-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const repo = join(work, 'repo')
  await runGit(work, ['init', repo])
  const home = join(work, 'dsh-home')
  writeCheckpointsConfig(join(home, 'dsh-workbench'), parseCheckpointsConfig({ keepDays: 14, maxStoreMB: 2048, skipPresets: [], waitSeconds: 1, maxFileMB: 2 }))
  const releaseGit = Promise.withResolvers()
  const base = createLocalSubprocess({ home: join(work, 'git-home') })
  const slow = {
    ...base,
    async resolveExecutable(...args) {
      await releaseGit.promise
      return base.resolveExecutable(...args)
    },
  }
  const service = createLocalCheckpointsService({
    subprocess: slow,
    agents: { get: () => undefined },
    dataRoot: join(home, 'dsh-workbench', 'checkpoints'),
    configDir: join(home, 'dsh-workbench'),
    logger: { warn: () => {}, info: () => {} },
  })
  try {
    await writeFile(join(repo, 'a.txt'), 'a\n')
    service.onSessionEvent({ id: 's1', header: { cwd: repo } }, { type: 'turn/start', seq: 10, data: { turn: 1 } })
    t.mock.timers.enable({ apis: ['setTimeout'] })
    let allowed = false
    const decision = service.onPreExecute({ agent: { session: { id: 's1' } } }, () => { allowed = true; return 'allowed' })
    t.mock.timers.tick(999)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(allowed, false)
    t.mock.timers.tick(1)
    assert.equal(await decision, 'allowed')
    await writeFile(join(repo, 'a.txt'), 'tool edit')
  } finally {
    t.mock.timers.reset()
    releaseGit.resolve()
    await service.dispose()
  }
  assert.deepEqual((await (await service.list('s1')).json()).entries, [])
})

test('清理复核缺席会话，保护活动会话、迁移和撤销中的会话及未能识别的日志', async t => {
  const home = tempDirSync('dwb-clean-')
  const data = join(home, 'dsh-workbench'), dataRoot = join(data, 'checkpoints')
  const store = createCheckpointsStore(dataRoot)
  const persistence = {
    root: join(home, 'sessions'),
    list: async () => [],
    stat: async id => {
      if (id === 'unreadable') throw new Error('unsupported format')
      if (id === 'returned') return { header: { id } }
    },
  }
  const service = createLocalCheckpointsService({
    dataRoot, sessionPersistence: persistence,
    agents: { get: id => id === 'loaded' ? { session: { id } } : undefined },
  })
  t.after(() => service.dispose())
  const kept = ['loaded', 'moving', 'returning', 'unreadable', 'returned', 'damaged']
  for (const id of [...kept, 'gone', 'completed']) {
    await store.appendEntry(id, { kind: 'files', time: Date.now(), turn: 1, seq: 0, captures: {} })
  }
  const damaged = join(persistence.root, '--project--', 'damaged')
  await mkdir(damaged, { recursive: true })
  await writeFile(join(damaged, 'session.v4.jsonl'), '{"type":"session"')
  for (const id of ['moving', 'returning', 'completed']) {
    const dir = join(data, 'workspace-moves', id)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'plan.json'), JSON.stringify({ sessions: [{ id }] }))
    await writeFile(join(dir, 'journal.json'), JSON.stringify({
      status: id === 'completed' ? 'done' : 'applying', entries: [],
      ...(id === 'returning' && { rollback: { status: 'undone', left: 1 } }),
    }))
  }
  await service.cleanup()
  assert.deepEqual((await store.listSessionIds()).sort(), kept.sort())
})

test('停用期间已取消归档的会话不被旧时间清理，取不到当前归档列表时也不删', async t => {
  const dataRoot = join(tempDirSync('dwb-archive-'), 'checkpoints')
  const store = createCheckpointsStore(dataRoot)
  const now = Date.now(), old = now - 15 * 86_400_000
  const ids = ['resumed', 'still', 'new']
  for (const id of ids) await store.appendEntry(id, { kind: 'files', captures: {}, turn: 2, seq: 4, time: now })
  await store.writeArchived({ resumed: old, still: old })
  let archived
  const service = createLocalCheckpointsService({
    agents: { get: () => undefined }, dataRoot, clock: () => now,
    sessionPersistence: { list: async () => ids.map(id => ({ header: { id } })) },
    archivedSessionIds: () => { if (!archived) throw Error('not ready'); return archived },
  })
  t.after(() => service.dispose())
  await service.cleanup()
  assert.deepEqual(await store.readArchived(), { resumed: old, still: old })
  archived = ['still', 'new']
  await service.cleanup()
  assert.deepEqual((await store.listSessionIds()).sort(), ['new', 'resumed'])
  assert.deepEqual(await store.readArchived(), { new: now })
})

test('wiring：清理（过期、归档满天数、对账），domain/changed 记归档时间', async () => {
  const work = mkdtempSync(join(tmpdir(), 'dwb-wire-'))
  const home = join(work, 'dsh-home')
  const dataRoot = join(home, 'dsh-workbench', 'checkpoints')
  const DAY = 24 * 60 * 60 * 1000
  let now = 100 * DAY
  const config = parseCheckpointsConfig({ keepDays: 14, maxStoreMB: 2048, skipPresets: [], waitSeconds: 5, maxFileMB: 2 })
  writeCheckpointsConfig(join(home, 'dsh-workbench'), config)
  const persistenceHeaders = [{ header: { id: 's1' } }, { header: { id: 'arch-old' } }, { header: { id: 'arch-new' } }, { header: { id: 'fresh' } }]
  const service = createLocalCheckpointsService({
    subprocess: createLocalSubprocess({ home: join(work, 'git-home') }),
    agents: { get: () => undefined },
    sessionPersistence: { list: async () => persistenceHeaders, stat: async id => persistenceHeaders.find(item => item.header.id === id) },
    archivedSessionIds: () => ['arch-old', 'arch-new'],
    dataRoot,
    configDir: join(home, 'dsh-workbench'),
    clock: () => now,
    logger: { warn: () => {}, info: () => {} },
  })
  const store = createCheckpointsStore(dataRoot)
  try {
    // s1：全部检查点都过期（15 天前）、目录也 15 天没动 → 整个删（目录时间也是过期判断的一部分）。
    await store.appendEntry('s1', { turn: 1, seq: 1, time: now - 15 * DAY, kind: 'git', tree: 't' })
    await store.writeMeta('s1', { cwd: '/x', root: '/x', kind: 'git' })
    const stale = new Date(now - 15 * DAY)
    await utimes(join(dataRoot, 's1'), stale, stale)
    // arch-old：归档满 15 天 → 删；arch-new：归档 1 天、检查点新 → 留。
    await store.appendEntry('arch-old', { turn: 1, seq: 1, time: now - 10 * DAY, kind: 'git', tree: 't' })
    await store.appendEntry('arch-new', { turn: 1, seq: 1, time: now - DAY, kind: 'git', tree: 't' })
    await store.writeArchived({ 'arch-old': now - 15 * DAY, 'arch-new': now - DAY })
    // fresh：检查点新、没归档 → 留。gone：不在 sessionPersistence 里 → 删。
    await store.appendEntry('fresh', { turn: 1, seq: 1, time: now - DAY, kind: 'git', tree: 't' })
    await store.appendEntry('gone', { turn: 1, seq: 1, time: now - DAY, kind: 'git', tree: 't' })

    await service.cleanup()
    assert.deepEqual((await store.listSessionIds()).sort(), ['arch-new', 'fresh'])
    // 删掉的会话的归档记号也一起去掉。
    assert.deepEqual(await store.readArchived(), { 'arch-new': now - DAY })

    // domain/changed：新归档的记时间；取消归档的去掉记号（arch-new 一直归着档，全集里有它）。
    await service.onDomainChanged({ domain: 'workspace', table: '', operation: 'put', value: { archivedSessionIds: ['arch-new', 'fresh'] } })
    assert.deepEqual(await store.readArchived(), { 'arch-new': now - DAY, fresh: now })
    await service.onDomainChanged({ domain: 'workspace', table: '', operation: 'put', value: { archivedSessionIds: [] } })
    assert.deepEqual(await store.readArchived(), {})
    // 别的域、别的表不记。
    await service.onDomainChanged({ domain: 'other', table: '', operation: 'put', value: { archivedSessionIds: ['fresh'] } })
    assert.deepEqual(await store.readArchived(), {})

    // 时间过了 14 天：arch-new 有新的检查点（①不删）但归档满 15 天（②删）；fresh 有
    // 新的检查点、没归档，留着。
    now += 14 * DAY
    await store.appendEntry('arch-new', { turn: 2, seq: 2, time: now - DAY, kind: 'git', tree: 't2' })
    await store.appendEntry('fresh', { turn: 2, seq: 2, time: now - DAY, kind: 'git', tree: 't2' })
    await store.writeArchived({ 'arch-new': now - 15 * DAY })
    await service.cleanup()
    assert.deepEqual(await store.listSessionIds(), ['fresh'])
    assert.deepEqual(await store.readArchived(), {})
  } finally {
    await service.dispose()
    rmSync(work, { recursive: true, force: true })
  }
})

test('wiring：session/disposed 只放内存状态，不删磁盘数据', async () => {
  const work = mkdtempSync(join(tmpdir(), 'dwb-wire-'))
  const repo = join(work, 'repo')
  await runGit(work, ['init', repo])
  const home = join(work, 'dsh-home')
  writeCheckpointsConfig(join(home, 'dsh-workbench'), parseCheckpointsConfig({ keepDays: 14, maxStoreMB: 2048, skipPresets: [], waitSeconds: 5, maxFileMB: 2 }))
  const service = createLocalCheckpointsService({
    subprocess: createLocalSubprocess({ home: join(work, 'git-home') }),
    agents: { get: () => undefined },
    dataRoot: join(home, 'dsh-workbench', 'checkpoints'),
    configDir: join(home, 'dsh-workbench'),
    logger: { warn: () => {}, info: () => {} },
  })
  try {
    await writeFile(join(repo, 'a.txt'), 'a\n')
    service.onSessionEvent({ id: 's1', header: { cwd: repo } }, { type: 'turn/start', seq: 10, data: { turn: 1 } })
    await service.onPreExecute({ agent: { session: { id: 's1' } } }, () => undefined)
    service.onSessionDisposed('s1')
    await service.dispose()
    assert.equal(existsSync(join(home, 'dsh-workbench', 'checkpoints', 's1', 'checkpoints-v2.jsonl')), true)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})

test('wiring：占用满了不再存新的，上限调大后能恢复存', async () => {
  // 上限 1 MB：第一轮存进 1.2 MB 的文件就满，第二轮不存，调大后第三轮又存。
  const work = mkdtempSync(join(tmpdir(), 'dwb-wire-'))
  const repo = join(work, 'repo')
  await runGit(work, ['init', repo])
  const home = join(work, 'dsh-home')
  writeCheckpointsConfig(join(home, 'dsh-workbench'), parseCheckpointsConfig({ keepDays: 14, maxStoreMB: 2048, skipPresets: [], waitSeconds: 5, maxFileMB: 2 }))
  const service = createLocalCheckpointsService({
    subprocess: createLocalSubprocess({ home: join(work, 'git-home') }),
    agents: { get: () => undefined },
    dataRoot: join(home, 'dsh-workbench', 'checkpoints'),
    configDir: join(home, 'dsh-workbench'),
    logger: { warn: () => {}, info: () => {} },
  })
  const store = (await import('../lib/checkpoints-store.js')).createCheckpointsStore(join(home, 'dsh-workbench', 'checkpoints'))
  try {
    // 先存第 1 轮（1.2 MB 的随机内容，git 压缩后仍超过 1 MB 上限）。
    await writeFile(join(repo, 'a.txt'), randomBytes(1_200_000))
    service.onSessionEvent({ id: 's1', header: { cwd: repo } }, { type: 'turn/start', seq: 10, data: { turn: 1 } })
    await service.onPreExecute({ agent: { session: { id: 's1' } } }, () => undefined)
    // 上限改成 1 MB：第 2 轮不存，list 答已满。
    writeCheckpointsConfig(join(home, 'dsh-workbench'), parseCheckpointsConfig({ keepDays: 14, maxStoreMB: 1, skipPresets: [], waitSeconds: 5, maxFileMB: 2 }))
    await writeFile(join(repo, 'b.txt'), 'b\n')
    service.onSessionEvent({ id: 's1', header: { cwd: repo } }, { type: 'turn/start', seq: 20, data: { turn: 2 } })
    await service.onPreExecute({ agent: { session: { id: 's1' } } }, () => undefined)
    let listed = await (await service.list('s1')).json()
    assert.deepEqual(listed.entries.map(entry => entry.turn), [1])
    assert.equal(listed.full, true, '1.2 MB 的对象超过 1 MB 上限后 list 的 full 是 true')
    // 上限调大后又能存。
    writeCheckpointsConfig(join(home, 'dsh-workbench'), parseCheckpointsConfig({ keepDays: 14, maxStoreMB: 2048, skipPresets: [], waitSeconds: 5, maxFileMB: 2 }))
    service.onSessionEvent({ id: 's1', header: { cwd: repo } }, { type: 'turn/start', seq: 30, data: { turn: 3 } })
    await service.onPreExecute({ agent: { session: { id: 's1' } } }, () => undefined)
    listed = await (await service.list('s1')).json()
    assert.deepEqual(listed.entries.map(entry => entry.turn), [1, 3])
    assert.equal(listed.full, false)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})

test('checkpoint teardown drains the still-running startup cleanup before releasing the data directory', async () => {
  const work = tempDirSync('dwb-drain-')
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = join(work, 'home')
  const entered = Promise.withResolvers(), allow = Promise.withResolvers()
  const services = fakeServices(work)
  services.sessionPersistence.list = async () => { entered.resolve(); await allow.promise; return [] }
  const { ctx, book } = makeCtx(services)
  try {
    apply(ctx)
    book.runInjects()
    await entered.promise
    let finished = false
    const stop = Promise.all(book.effects.splice(0).map(dispose => dispose?.())).then(() => { finished = true })
    await new Promise(resolve => setImmediate(resolve))
    const returnedTooEarly = finished
    allow.resolve()
    await stop
    assert.equal(returnedTooEarly, false)
  } finally {
    allow.resolve()
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
})

test('会话根移走、链接断开或扫描中途缺项时不按缺席清理，接回后仍清理真删除', async t => {
  const home = tempDirSync('dwb-storage-'), root = join(home, 'sessions'), volume = join(home, 'volume')
  const dataRoot = join(home, 'dsh-workbench', 'checkpoints')
  const store = createCheckpointsStore(dataRoot)
  const persistence = { root, list: async () => [], stat: async () => undefined }
  const service = createLocalCheckpointsService({ dataRoot, agents: new Map(), sessionPersistence: persistence })
  t.after(() => service.dispose())
  const ids = ['absent', 'lost']
  for (const id of ids) {
    const point = { turn: 1, seq: 1, kind: 'files', time: Date.now(), root: home, captures: {} }
    await store.appendEntry(id, point)
    await store.writeRestore(id, point)
  }
  const check = async () => {
    await service.cleanup()
    assert.deepEqual((await store.listSessionIds()).sort(), ids)
    assert.ok(await store.readRestore('lost'))
  }
  await check()
  await fs.symlink(volume, root, 'dir')
  await check()
  const project = join(root, '--project--')
  await mkdir(join(volume, '--project--', 'lost'), { recursive: true })
  const read = fs.readdir
  let lost = false
  const hook = t.mock.method(fs, 'readdir', (path, options) => {
    if (path === project && !lost) {
      lost = true
      throw Object.assign(new Error('unmounted'), { code: 'ENOENT' })
    }
    return read(path, options)
  })
  syncBuiltinESMExports()
  try {
    await check()
    assert.ok(lost)
    // SQLite 的旧根允许尚未创建，但扫描到一半断开仍不能当作空目录。
    delete persistence.root
    persistence.rootPath = root
    lost = false
    await check()
    assert.ok(lost)
  } finally { hook.mock.restore(); syncBuiltinESMExports() }
  await service.cleanup()
  assert.deepEqual(await store.listSessionIds(), ['lost'])
  assert.ok(await store.readRestore('lost'))
})

async function cleanupScene(t, options = {}) {
  const home = tempDirSync('dwb-retain-'), data = join(home, 'dsh-workbench')
  const dataRoot = join(data, 'checkpoints'), store = createCheckpointsStore(dataRoot)
  const warnings = [], old = new Date(Date.now() - 20 * 86_400_000)
  const service = createLocalCheckpointsService({
    dataRoot, agents: new Map(), logger: { warn: text => warnings.push(text) }, ...options,
  })
  t.after(() => service.dispose())
  for (const id of ['saved', 'other']) {
    const point = { kind: 'files', captures: {}, turn: 1, seq: 0, time: old.getTime(), root: home }
    await store.appendEntry(id, point)
    await store.writeRestore(id, { ...point, time: Date.now() })
  }
  const retained = async () => {
    assert.equal((await store.readEntries('saved')).length, 1)
    assert.ok(await store.readRestore('saved'))
    assert.ok(warnings.length, '清理日志应说明保留原因')
  }
  return { home, data, store, old, retained, cleanup: service.cleanup }
}

for (const [name, level] of [['根目录的上级', 0], ['默认根目录', 1], ['指定根目录', 1], ['项目目录', 2], ['会话目录', 3]]) {
  test('旧会话存储中' + name + '链接断开时保留检查点和撤销备份，重新连接后再核实', async t => {
    const sessionPersistence = { list: async () => [], stat: async () => undefined }
    const { home, store, retained, cleanup } = await cleanupScene(t, { sessionPersistence })
    const parts = ['legacy', 'sessions', 'project', 'saved']
    if (name === '默认根目录') parts[0] = '.'
    else sessionPersistence.rootPath = join(home, ...parts.slice(0, 2))
    const link = join(home, ...parts.slice(0, level + 1)), volume = join(home, 'volume')
    await mkdir(join(link, '..'), { recursive: true })
    await symlink(volume, link, 'dir')
    await cleanup()
    await retained()
    await mkdir(join(volume, ...parts.slice(level + 1)), { recursive: true })
    await cleanup()
    assert.deepEqual(await store.listSessionIds(), ['saved'])
    assert.ok(await store.readRestore('saved'))
  })
}

for (const pass of [1, 2]) {
  test(`第 ${pass} 次读取检查点目录时间失败时保留该会话，仍清理其他过期会话`, async t => {
    const { store, old, retained, cleanup } = await cleanupScene(t)
    const dir = store.sessionDir('saved')
    await utimes(store.sessionDir('other'), old, old)
    if (pass === 2) await utimes(dir, old, old)
    const stat = fs.stat
    let reads = 0
    const hook = t.mock.method(fs, 'stat', (path, ...args) => {
      if (path === dir && ++reads >= pass) throw Object.assign(new Error('stat failed'), { code: 'EIO' })
      return stat(path, ...args)
    })
    syncBuiltinESMExports()
    try { await cleanup() } finally { hook.mock.restore(); syncBuiltinESMExports() }
    assert.equal(reads, pass)
    await retained()
    assert.deepEqual(await store.listSessionIds(), ['saved'])
    await cleanup()
    assert.equal(existsSync(dir), pass === 1)
  })
}

for (const [name, content] of [['checkpoints.jsonl', ''], ['checkpoints-v2.jsonl'], ['journal.json', '{"status":"done"}'], ['archived.json', '{}']]) {
  test(name + ' 的链接断开时不按缺少记录清理，重新连接后正常清理', async t => {
    const { home, data, store, old, retained, cleanup } = await cleanupScene(t)
    const dir = store.sessionDir('saved'), volume = join(home, 'volume')
    const parent = name === 'journal.json' ? join(data, 'workspace-moves', 'move') : name === 'archived.json' ? store.root : dir
    await mkdir(parent, { recursive: true })
    const path = join(parent, name), copy = join(home, 'copy')
    if (content === undefined) await rename(path, copy)
    else await writeFile(copy, content)
    await symlink(volume, path, 'file')
    await utimes(dir, old, old)
    await cleanup()
    await rename(copy, volume)
    await retained()
    await cleanup()
    assert.deepEqual(await store.listSessionIds(), ['other'])
  })
}

for (const archive of [true, false]) {
  test((archive ? '归档表' : '迁移记录') + '无效时保留原记录并暂停清理', async t => {
    const { data, store, old, retained, cleanup } = await cleanupScene(t)
    const parent = archive ? store.root : join(data, 'workspace-moves', 'move')
    await mkdir(parent, { recursive: true })
    const path = join(parent, archive ? 'archived.json' : 'journal.json')
    const invalid = archive ? '{"saved":null}' : '{}'
    await writeFile(path, invalid)
    await utimes(store.sessionDir('saved'), old, old)
    await cleanup()
    await retained()
    assert.equal(await readFile(path, 'utf8'), invalid)
    await writeFile(path, archive ? '{}' : '{"status":"done"}')
    await cleanup()
    assert.deepEqual(await store.listSessionIds(), ['other'])
  })
}

test('还没有旧 JSONL 目录时按列表和单项查询清理', async t => {
  const home = tempDirSync('dwb-sqlite-'), dataRoot = join(home, 'dsh-workbench', 'checkpoints')
  const store = createCheckpointsStore(dataRoot)
  const sessionPersistence = { list: async () => [], stat: async id => id === 'back' ? { header: { id } } : undefined }
  const service = createLocalCheckpointsService({ dataRoot, agents: new Map(), sessionPersistence })
  t.after(() => service.dispose())
  for (const id of ['gone', 'back']) await store.appendEntry(id, { turn: 1, seq: 1, time: Date.now(), kind: 'files', captures: {} })
  await service.cleanup()
  assert.deepEqual(await store.listSessionIds(), ['back'])
})

for (const custom of [true, false]) {
  test('SQLite 列表和单查都缺席时核对旧会话目录，保留检查点和撤销备份' + (custom ? '（指定目录）' : '（默认目录）'), async t => {
    const home = tempDirSync('dwb-sqlite-'), dataRoot = join(home, 'dsh-workbench', 'checkpoints')
    const root = join(home, custom ? 'legacy' : 'sessions')
    const sessionPersistence = { list: async () => [], stat: async () => undefined, ...(custom && { rootPath: root }) }
    const service = createLocalCheckpointsService({ dataRoot, agents: new Map(), sessionPersistence })
    t.after(() => service.dispose())
    const store = createCheckpointsStore(dataRoot)
    const point = { turn: 1, seq: 1, time: Date.now(), kind: 'files', root: home, captures: {} }
    for (const id of ['legacy', 'gone']) await store.appendEntry(id, point)
    await store.writeRestore('legacy', point)
    await mkdir(join(root, '--project--', 'legacy'), { recursive: true })
    await service.cleanup()
    assert.deepEqual(await store.listSessionIds(), ['legacy'])
    assert.ok(await store.readRestore('legacy'))
  })
}

for (const late of [true, false]) {
  test('登记表' + (late ? '晚于' : '早于') + '启动清理就绪，期间取消归档的会话再次归档要重新计时', async t => {
    const home = tempDirSync('dwb-archive-ready-')
    const previous = process.env.DSH_HOME
    process.env.DSH_HOME = home
    const store = createCheckpointsStore(join(home, 'dsh-workbench', 'checkpoints'))
    const now = Date.now(), original = now - 13 * 86_400_000
    const ids = ['reopened', 'still']
    for (const id of ids) await store.appendEntry(id, { kind: 'files', captures: {}, time: now, seq: 1, turn: 1 })
    await store.writeArchived({ reopened: original, still: original })
    const services = fakeServices(home)
    const ready = { archivedSessionIds: ['still'] }
    const firstRead = Promise.withResolvers()
    let registry = late ? undefined : ready, mount
    services.get = name => {
      if (name === 'workspaceRegistry') { firstRead.resolve(); return registry }
    }
    services.sessionPersistence.list = async () => ids.map(id => ({ header: { id } }))
    const { ctx, book } = makeCtx(services)
    t.after(async () => {
      for (const dispose of book.effects) await dispose()
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
    })
    const inject = ctx.inject
    ctx.inject = (deps, callback) => {
      if (!deps.includes('workspaceRegistry')) return inject(deps, callback)
      mount = () => callback({ workspaceRegistry: registry })
      if (!late) mount()
    }
    apply(ctx)
    book.runInjects()
    await firstRead.promise
    registry = ready
    if (late) mount?.()
    registry.archivedSessionIds = ids
    await book.listeners.find(x => x.event === 'domain/changed').listener({
      domain: 'workspace', table: '', operation: 'put', value: { archivedSessionIds: ids },
    })
    const archived = await store.readArchived()
    assert.equal(archived.still, original)
    assert.ok(archived.reopened >= now, '重新归档不能沿用上次的时间')
  })
}

for (const [content, reason] of [['{', 'config-malformed'], ['{}', 'config-malformed'], [null, 'config-unreadable']]) {
  test('读取检查点设置失败时暂停两种按时间清理，拒绝覆盖设置 ' + (content ?? '无法读取'), async t => {
    const configDir = tempDirSync('dwb-retention-'), dataRoot = join(configDir, 'checkpoints')
    const path = join(configDir, 'checkpoints.json')
    const store = createCheckpointsStore(dataRoot)
    const old = Date.now(), now = old + 20 * 86_400_000
    const service = createLocalCheckpointsService({
      dataRoot, configDir, agents: { get: () => undefined }, clock: () => now,
      archivedSessionIds: () => ['archived'],
    })
    t.after(() => service.dispose())
    for (const id of ['archived', 'expired']) {
      await store.appendEntry(id, { kind: 'files', time: id === 'archived' ? now : old, turn: 1, seq: 0, captures: {} })
    }
    await store.writeArchived({ archived: old })
    const api = createCheckpointsApi((url, init) => service.configFetch(new Request('http://localhost/' + url, init)))
    const { config } = await api.config.read()
    assert.equal(config.keepDays, 14)
    const base = { ...config, keepDays: 90 }
    assert.equal((await api.config.write(base)).ok, true)
    if (content === null) {
      await rm(path)
      await mkdir(path)
    } else await writeFile(path, content)
    await service.cleanup()
    assert.deepEqual((await store.listSessionIds()).sort(), ['archived', 'expired'])
    assert.equal((await api.config.read()).reason, reason)
    for (const initial of [base, undefined]) assert.equal((await api.config.write(config, initial)).reason, reason)
    if (content === null) await rm(path, { recursive: true })
    else assert.equal(await readFile(path, 'utf8'), content)
    writeCheckpointsConfig(configDir, base)
    assert.deepEqual((await api.config.read()).config, base)
    await service.cleanup()
    assert.equal((await store.listSessionIds()).length, 2)
    assert.equal((await api.config.write(config, base)).ok, true)
    await service.cleanup()
    assert.deepEqual(await store.listSessionIds(), [])
  })
}
