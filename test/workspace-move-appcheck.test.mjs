import assert from 'node:assert/strict'
import { copyFile, mkdir, realpath, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { constants, zstdCompressSync } from 'node:zlib'
import { compareAppChecks, runAppCheck } from '../lib/workspace-move-check.js'
import { projectKey } from '../lib/workspace-move-log.js'
import { applyWorkspaceMove, planWorkspaceMove } from '../lib/workspace-move.js'
import { appCheck, NEEDS_APP, seedHome, treeHashes } from './helpers/dsh-app.mjs'
import { tempDir } from './helpers/temp-dir.mjs'

const T0 = 1_700_000_000_000

// 用 Node 加载单独安装的 DSH 模块，避免依赖桌面应用或现有会话。
const appModules = process.env.DWB_APP_MODULES
const needsModules = { skip: !appModules && '需要通过 DWB_APP_MODULES 指定 DSH 模块目录' }
const checkWithNode = home => runAppCheck({ home, appBinary: process.execPath })

async function jsonlFixture(compression) {
  const home = await realpath(await tempDir('dwb-appcheck-jsonl-'))
  const registry = join(home, 'storages', 'workspace.json')
  const targetPath = join(home, 'target')
  await mkdir(join(home, 'storages'))
  await mkdir(targetPath)
  const workspaces = {}
  const time = new Date(T0).toISOString()
  const frame = text => zstdCompressSync(Buffer.from(text), { params: { [constants.ZSTD_c_checksumFlag]: 1 } })
  for (const [id, version] of [['source', 3], ['other', 3], ['current', 4]]) {
    const cwd = join(home, id)
    await mkdir(cwd)
    workspaces[id] = { path: cwd, title: id, sessionIds: [id], createdAt: time, updatedAt: time }
    const dir = join(home, 'sessions', projectKey(cwd), id)
    await mkdir(dir, { recursive: true })
    const head = JSON.stringify({ type: 'session', version, id, cwd, createdAt: T0, isSeeded: false, delegationDepth: 0 }) + '\n'
    const body = '{"type":"turn/start","seq":0,"time":1,"data":{"turn":1}}\n{"type":"turn/end","seq":1,"time":2,"data":{"turn":1,"reason":{"kind":"completed"}}}\n'
    const plain = compression === 'none' || (compression === 'mixed' && id === 'other')
    await writeFile(join(dir, `session.v${version}.jsonl${plain ? '' : '.zstd'}`),
      plain ? head + body : Buffer.concat([frame(head), frame(body)]))
  }
  await writeFile(registry, JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, workspaceIds: Object.keys(workspaces) },
    tables: { workspaces },
  }))
  return { home, targetPath }
}

for (const compression of ['zstd', 'none']) {
  test(`核对和迁移保留原工作区及其他工作区的旧日志，不生成新版日志（${compression}）`, needsModules, async () => {
    const { home, targetPath } = await jsonlFixture(compression)
    const appRunning = () => false
    // 夹具写的是 0.3 的登记；0.4 的模块第一次启动时改写成新格式，之后的核对不再改任何文件。
    assert.equal((await checkWithNode(home)).ok, true)
    const plan = await planWorkspaceMove({ home, workspaceId: 'source', targetPath, appRunning })
    assert.deepEqual(plan.blockers, [])
    const hashes = () => treeHashes(home, name => basename(name) === 'session.lock')
    const original = hashes()
    const before = await checkWithNode(home)
    assert.equal(before.ok, true, before.error)
    assert.deepEqual(before.writeOpen, { source: 'ok', other: 'ok', current: 'ok' })
    assert.equal(before.sessions.source.events, 2)
    assert.deepEqual(hashes(), original)
    await applyWorkspaceMove({ home, plan, appRunning })
    const moved = hashes()
    assert.equal(compareAppChecks(before, await checkWithNode(home), ['source'], plan), undefined)
    assert.deepEqual(hashes(), moved)
  })
}

test('同一会话根目录混用两种编码时核对失败', needsModules, async () => {
  const { home } = await jsonlFixture('mixed')
  const report = await checkWithNode(home)
  assert.equal(report.ok, false)
  assert.match(report.error, /compression/)
})

test('实际工作区登记表无法加载时核对失败', needsModules, async () => {
  const { home } = await jsonlFixture('zstd')
  await writeFile(join(home, 'storages', 'workspace.json'), '{"unit":{"name":"workspace","version":2},"global":{},"tables":{}}')
  assert.equal((await checkWithNode(home)).ok, false)
})

test('新旧会话的写锁被占用时核对失败，释放后可以核对', needsModules, async () => {
  const { home } = await jsonlFixture('zstd')
  const load = name => import(pathToFileURL(join(appModules, name, 'lib/index.js')))
  const { Context } = await load('cordis')
  const ctx = new Context()
  try {
    await ctx.plugin(await load('dsh-session-persistence-jsonl'), { root: join(home, 'sessions') })
    for (const id of ['source', 'current']) {
      const { header } = await ctx.sessionPersistence.stat(id)
      const lease = await ctx.sessionPersistence.acquireWriteLease(header)
      try {
        const report = await checkWithNode(home)
        assert.equal(report.ok, false)
        assert.match(report.writeOpen[id], /already owned/)
      } finally { await lease.release() }
    }
    assert.equal((await checkWithNode(home)).ok, true)
  } finally { await ctx.fiber.dispose() }
})

test('App 代码核对：报出各组的会话、每个会话的事件数和继承数，能以写方式打开，不改任何文件', { skip: NEEDS_APP }, async () => {
  const home = await tempDir('dwb-appcheck-')
  const { folders } = seedHome(home, {
    folders: ['Documents/old'],
    sessions: [
      { id: 'session-s1', folder: 'Documents/old', createdAt: T0, events: [['turn/start', { turn: 1 }], ['turn/end', { turn: 1, reason: 'completed' }]] },
      { id: 'session-s2', folder: 'Documents/old', createdAt: T0 + 10, parent: 'session-s1', inherit: 2, events: [['turn/start', { turn: 1 }], ['turn/end', { turn: 1, reason: 'completed' }], ['session/end-seed', { inherited: true }], ['turn/start', { turn: 2 }]] },
      { id: 'sub-1', folder: 'Documents/old', createdAt: T0 + 20, parent: 'session-s1', origin: 'subagent', depth: 1, events: [['turn/start', { turn: 1 }]] },
    ],
    workspaces: [{ folder: 'Documents/old', sessions: ['session-s2', 'session-s1'] }],
  })
  const before = treeHashes(home)
  const report = appCheck(home)
  assert.equal(report.ok, true, report.error)
  assert.deepEqual(report.workspaces.map(({ title, path, sessionIds }) => ({ title, path, sessionIds })),
    [{ title: 'old', path: folders['Documents/old'], sessionIds: ['session-s2', 'session-s1'] }])
  assert.equal(report.listed, 3)
  assert.deepEqual(Object.fromEntries(Object.entries(report.sessions).map(([id, s]) => [id, [s.events, s.inherited, s.cwd]])), {
    'session-s1': [2, 0, folders['Documents/old']],
    'session-s2': [4, 2, folders['Documents/old']],
    'sub-1': [1, 0, folders['Documents/old']],
  })
  assert.deepEqual(report.writeOpen, { 'session-s1': 'ok', 'session-s2': 'ok', 'sub-1': 'ok' })
  assert.deepEqual(treeHashes(home), before)
})

test('App 代码核对：同一个会话出现在两个项目目录时报不通过，并带上 App 的原话', { skip: NEEDS_APP }, async () => {
  const home = await tempDir('dwb-appcheck-dup-')
  seedHome(home, {
    folders: ['Documents/old'],
    sessions: [{ id: 'session-s1', folder: 'Documents/old', createdAt: T0, events: [['turn/start', { turn: 1 }], ['turn/end', { turn: 1, reason: 'completed' }]] }],
    workspaces: [{ folder: 'Documents/old', sessions: ['session-s1'] }],
  })
  const { cpSync, readdirSync } = await import('node:fs')
  const [project] = readdirSync(join(home, 'sessions'))
  cpSync(join(home, 'sessions', project, 'session-s1'), join(home, 'sessions', '--elsewhere--', 'session-s1'), { recursive: true })
  const report = appCheck(home)
  assert.equal(report.ok, false)
  assert.match(report.error, /session log|duplicate/)
})

test('App 核对目标分组、会话位置，并保留归档、置顶与其他会话', async () => {
  const session = { events: 2, digest: 'abc', inherited: 0, cwd: '/old', effectiveCwd: '/old' }
  const before = {
    ok: true, listed: 2, sessions: { a: session, b: { ...session, cwd: '/other', effectiveCwd: '/other' } }, archived: ['b'], pinned: ['a'],
    workspaces: [{ id: 'w1', title: 'old', path: '/old', sessionIds: ['a'] }, { id: 'w2', title: 'other', path: '/other', sessionIds: ['b'] }],
  }
  const expected = structuredClone(before)
  expected.sessions.a.cwd = '/new'
  expected.sessions.a.effectiveCwd = '/new'
  Object.assign(expected.workspaces[0], { path: '/new', title: 'new' })
  const plan = { source: { workspaceId: 'w1' }, result: { workspaceId: 'w1', title: 'new', path: '/new', sessionIds: ['a'] } }
  assert.equal(compareAppChecks(before, expected, ['a'], plan), undefined)
  for (const change of [
    report => { report.workspaces[0].sessionIds = [] },
    report => { report.sessions.a.cwd = '/old' },
    report => { report.sessions.a.effectiveCwd = '/old' },
    report => { delete report.sessions.a.effectiveCwd },
    report => { report.archived = [] },
    report => { report.pinned = [] },
    report => { delete report.sessions.b; report.listed = 1 },
    report => { report.workspaces[1].sessionIds = [] },
  ]) {
    const after = structuredClone(expected)
    change(after)
    assert.equal(typeof compareAppChecks(before, after, ['a'], plan), 'string')
  }
})

test('App 核对回放后的目录，允许迁移当前目录，拒绝漏迁和历史正文变化', async () => {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const { fileURLToPath } = await import('node:url')
  const modules = await tempDir('dwb-move-effective-')
  const context = `export class Context {
    plugin() {}
    get() { return { list: () => [{id:'W',title:'Demo',path:process.env.HEADER,sessionIds:['s']}], archivedSessionIds: [], pinnedSessionIds: [] } }
    sessionPersistence = {
      list: () => [{ header: {id:'s'} }],
      open: () => ({ header: {cwd:process.env.HEADER}, inheritedEventCount: 1, read: () => ({events: [
        {type:'workspace-root/change',seq:0,time:2,data:{cwd:'/C'}},
        {type:'workspace-root/change',seq:1,time:3,data:{cwd:process.env.EFFECTIVE,host:{id:'vm',cwd:'/A'}}},
        {type:'message',seq:2,time:4,data:{text:process.env.MESSAGE}},
      ]}), close() {} })
    }
  }`
  for (const pkg of ['cordis', 'dsh-storage', 'dsh-storage-json', 'dsh-storage-domain', 'dsh-session-persistence-jsonl', 'dsh-workspace']) {
    const lib = join(modules, pkg, 'lib')
    await mkdir(lib, { recursive: true })
    await writeFile(join(lib, 'index.js'), pkg === 'cordis' ? context : 'export function apply() {}')
  }
  const check = async (header, effective, message = '/A') => {
    const { stdout } = await promisify(execFile)(process.execPath, [fileURLToPath(new URL('../lib/workspace-move-appcheck.mjs', import.meta.url))],
      { env: { ...process.env, DWB_MOVE_HOME: modules, DWB_APP_MODULES: modules, HEADER: header, EFFECTIVE: effective, MESSAGE: message } })
    return JSON.parse(stdout)
  }
  const plan = { source: { workspaceId: 'W', path: '/A' }, result: { workspaceId: 'W', title: 'Demo', path: '/B', sessionIds: ['s'] } }
  const before = await check('/A', '/A')
  assert.equal(typeof compareAppChecks(before, await check('/B', '/A'), ['s'], plan), 'string')
  assert.equal(compareAppChecks(before, await check('/B', '/B'), ['s'], plan), undefined)
  assert.equal(typeof compareAppChecks(before, await check('/B', '/B', '/B'), ['s'], plan), 'string')
  const elsewhere = await check('/A', '/C')
  assert.equal(compareAppChecks(elsewhere, await check('/B', '/C'), ['s'], plan), undefined)
  assert.equal(typeof compareAppChecks(elsewhere, await check('/B', '/B'), ['s'], plan), 'string')
})

test('App 核对完整输出大型报告，安装目录和模块目录可包含 #', async () => {
  const { mkdirSync, writeFileSync } = await import('node:fs')
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const home = await tempDir('dwb-big-report-')
  const installed = join(home, 'guard #1', 'lib')
  await mkdir(installed, { recursive: true })
  await mkdir(join(home, 'sessions'))
  for (const name of ['workspace-move-appcheck.mjs', 'workspace-move-log.js']) {
    await copyFile(new URL('../lib/' + name, import.meta.url), join(installed, name))
  }
  const appcheck = join(installed, 'workspace-move-appcheck.mjs')
  const context = `export class Context {
    plugin() {}
    get() { return { list: () => [], archivedSessionIds: [], pinnedSessionIds: [] } }
    sessionPersistence = {
      list: () => Array.from({ length: 6000 }, (_, i) => ({ header: { id: 's' + i } })),
      open: () => ({ header: { cwd: '/fixture' }, inheritedEventCount: 0, read: () => ({ events: [] }), close() {} })
    }
  }`
  for (const name of ['plain', 'suite #2']) {
    const modules = join(home, name)
    for (const pkg of ['cordis', 'dsh-storage', 'dsh-storage-json', 'dsh-storage-domain', 'dsh-session-persistence-jsonl', 'dsh-workspace']) {
      const lib = join(modules, pkg, 'lib')
      mkdirSync(lib, { recursive: true })
      writeFileSync(join(lib, 'index.js'), pkg === 'cordis' ? context : 'export function apply() {}')
    }
    const { stdout } = await promisify(execFile)(process.execPath, [appcheck], { env: { ...process.env, DWB_MOVE_HOME: home, DWB_APP_MODULES: modules }, maxBuffer: 4 * 1024 * 1024 })
    assert.ok(stdout.endsWith('}'), '核对报告未完整写出')
    const report = JSON.parse(stdout)
    assert.equal(report.ok, true, report.error)
    assert.equal(Object.keys(report.sessions).length, 6000)
  }
})

test('核对进程声称成功但缺少会话或工作区记录时，按核对失败处理', async () => {
  const { chmodSync, writeFileSync } = await import('node:fs')
  const home = await tempDir('dwb-check-report-')
  const binary = join(home, 'checker')
  writeFileSync(binary, `#!/usr/bin/env node
process.stdout.write(JSON.stringify({ ok: true, listed: 1, sessions: { a: null }, workspaces: [null], pinned: [], archived: [] }))
`)
  chmodSync(binary, 0o700)
  const report = await runAppCheck({ home, appBinary: binary })
  assert.equal(report.ok, false)
  assert.equal(typeof report.error, 'string')
})
