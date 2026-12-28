/**
 * 更换主文件夹时读写 DSH 0.4 的工作区登记（第 3 版）：一个工作区有一份目录记录，按顺序列出几个目录，会话按 id 归工作区。
 * 登记和会话日志由测试直接写成官方的格式，不需要 App；用官方代码核对的在 workspace-move-appcheck.test.mjs 和 workspace-move.test.mjs。
 */
import assert from 'node:assert/strict'
import { appendFile, mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { createMemoryStore } from '../lib/memory-store.js'
import { compareAppChecks } from '../lib/workspace-move-check.js'
import { projectKey, readLog } from '../lib/workspace-move-log.js'
import { registryProblems } from '../lib/workspace-move-registry.js'
import { planView } from '../lib/workspace-move-route.js'
import { applyWorkspaceMove, planWorkspaceMove, recoverWorkspaceMove, undoWorkspaceMove, workspaceMoveUndoCheck } from '../lib/workspace-move.js'
import { createTrustStore } from '../lib/workspace-trust-store.js'
import { treeHashes } from './helpers/dsh-app.mjs'
import { tempDir } from './helpers/temp-dir.mjs'

const appRunning = () => false
const LOG = 'session.v4.jsonl'
const TIME = '2026-01-01T00:00:00.000Z'
const MOVES = rel => rel.startsWith(join('dsh-workbench', 'workspace-moves'))
const follow = id => ['environment/change', { id }]
const turn = n => [['turn/start', { turn: n }], ['turn/end', { turn: n, reason: 'completed' }]]

/**
 * 造一个 0.4 的 DSH_HOME。
 * @param {{ workspaces: Record<string, { folders: string[], sessions?: string[], title?: string }>, sessions?: Record<string, object>, version?: 2 | 3 }} spec
 *   目录写相对 DSH_HOME 的路径；会话的 cwd 也是，events 是 [类型, 数据]。工作区 w 的目录记录编号是 env-w。
 */
async function dsh({ workspaces, sessions = {}, version = 3 }) {
  const home = await realpath(await tempDir('dwb-move-env-'))
  const at = folder => join(home, folder)
  const registry = join(home, 'storages', 'workspace.json')
  await mkdir(join(home, 'storages'))
  for (const { folders } of Object.values(workspaces)) for (const folder of folders) await mkdir(at(folder), { recursive: true })
  let createdAt = 0
  for (const [id, { cwd, events = [], ...header }] of Object.entries(sessions)) {
    const dir = join(home, 'sessions', projectKey(at(cwd)), id)
    await mkdir(at(cwd), { recursive: true })
    await mkdir(dir, { recursive: true })
    const lines = [{ type: 'session', version: 4, id, createdAt: ++createdAt, cwd: at(cwd), isSeeded: false, delegationDepth: 0, ...header },
      ...events.map(([type, data], seq) => ({ type, seq, time: seq + 1, data }))]
    await writeFile(join(dir, LOG), lines.map(line => JSON.stringify(line) + '\n').join(''))
  }
  const times = { createdAt: TIME, updatedAt: TIME }
  const row = ([id, { folders, sessions: ids = [], title = folders[0].split('/').at(-1) }]) => [id,
    version === 2 ? { path: at(folders[0]), title, sessionIds: ids, ...times } : { title, defaultEnvironmentId: `env-${id}`, sessionIds: ids, ...times }]
  await writeFile(registry, JSON.stringify({
    unit: { name: 'workspace', version },
    global: { initialized: true, defaultWorkspaceId: 'w', workspaceIds: Object.keys(workspaces), archivedSessionIds: [], pinnedSessionIds: [] },
    tables: {
      workspaces: Object.fromEntries(Object.entries(workspaces).map(row)),
      ...version === 2 ? {} : { environments: Object.fromEntries(Object.entries(workspaces).map(([id, { folders }]) => [`env-${id}`, { resources: folders.map(folder => ({ kind: 'dir', path: at(folder) })), ...times }])) },
    },
  }))
  const read = async () => JSON.parse(await readFile(registry, 'utf8'))
  return {
    home, at, registry, read,
    write: value => writeFile(registry, JSON.stringify(value)),
    logOf: (id, folder) => join(home, 'sessions', projectKey(at(folder)), id, LOG),
    foldersOf: async id => (await read()).tables.environments[`env-${id}`]?.resources.map(item => item.path),
    plan: (workspaceId, folder) => planWorkspaceMove({ home, workspaceId, targetPath: at(folder), appRunning }),
    async move(workspaceId, folder, io) {
      const plan = await this.plan(workspaceId, folder)
      assert.deepEqual(plan.blockers, [])
      return { plan, ...await applyWorkspaceMove({ home, plan, appRunning, io }) }
    },
    check: moveId => workspaceMoveUndoCheck({ home, moveId }),
    undo: moveId => undoWorkspaceMove({ home, moveId, appRunning }),
    files: () => treeHashes(home, MOVES),
  }
}

/** 登记里的更新时间撤销后会变，其余逐字段相同。 */
const withoutTimes = registry => JSON.parse(JSON.stringify(registry), (key, value) => key === 'updatedAt' ? undefined : value)
const events = async path => {
  const { headerLine, text } = readLog(await readFile(path), 'none')
  return text.slice(headerLine.length).split('\n').filter(Boolean).map(line => JSON.parse(line))
}
const followed = async path => (await events(path)).findLast(event => event.type === 'environment/change')?.data.id
const warning = (plan, code) => plan.warnings.find(item => item.code === code)

test('登记表检查：0.4 的格式照官方启动时的规则核对，认不出的版本一律不通过', () => {
  const valid = () => ({
    unit: { name: 'workspace', version: 3 },
    global: { initialized: true, workspaceIds: ['a', 'b'] },
    tables: {
      workspaces: { a: { title: 'a', defaultEnvironmentId: 'ea', sessionIds: ['s'] }, b: { title: 'b', defaultEnvironmentId: 'eb', sessionIds: [] } },
      // 两个工作区可以用同一个主文件夹；没有工作区使用的目录记录由 DSH 启动时清理，不算问题。
      environments: { ea: { resources: [{ kind: 'dir', path: '/a' }] }, eb: { resources: [{ kind: 'dir', path: '/a' }, { kind: 'dir', path: '/x' }] }, unused: { resources: [{ kind: 'dir', path: '/u' }] } },
    },
  })
  assert.deepEqual(registryProblems(valid()), [])
  const broken = {
    '版本太新': data => { data.unit.version = 4 },
    '没有目录表': data => { delete data.tables.environments },
    '目录记录不存在': data => { delete data.tables.environments.eb },
    '两个工作区共用一份目录记录': data => { data.tables.workspaces.b.defaultEnvironmentId = 'ea' },
    '没有目录': data => { data.tables.environments.ea.resources = [] },
    '第一项不是目录': data => { data.tables.environments.ea.resources = [{ kind: 'url', path: '/a' }] },
    '目录重复': data => { data.tables.environments.eb.resources[1].path = '/a' },
    '记录仍是旧格式': data => { data.tables.workspaces.a = { title: 'a', path: '/a', sessionIds: [] } },
    '会话登记两次': data => { data.tables.workspaces.b.sessionIds = ['s'] },
    '有没做完的操作': data => { data.global.pendingMutation = { operation: 'delete', workspaceId: 'c' } },
    '顺序里少一个': data => { data.global.workspaceIds = ['a'] },
  }
  for (const [name, damage] of Object.entries(broken)) {
    const data = valid()
    damage(data)
    assert.notDeepEqual(registryProblems(data), [], name)
  }
})

test('认不出的登记版本：预览就拒绝并给出单独的原因，任何文件都不改', async () => {
  const f = await dsh({ workspaces: { w: { folders: ['old'], sessions: ['a'] } }, sessions: { a: { cwd: 'old' } } })
  await mkdir(f.at('new'))
  const registry = await f.read()
  registry.unit.version = 4
  await f.write(registry)
  const before = treeHashes(f.home)
  await assert.rejects(f.plan('w', 'new'), { code: 'registry-unsupported' })
  assert.deepEqual(treeHashes(f.home), before)
})

test('几个目录的工作区换主文件夹：其他目录保留，会话迁到新位置，撤销后回到原样', async () => {
  const f = await dsh({
    workspaces: { w: { folders: ['old', 'docs'], sessions: ['a'] }, other: { folders: ['other', 'old/sub'], sessions: ['o'] } },
    sessions: { a: { cwd: 'old', events: [follow('env-w'), ...turn(1)] }, o: { cwd: 'other' } },
  })
  await mkdir(f.at('new'))
  const before = f.files(), registry = await f.read()
  const { plan, moveId } = await f.move('w', 'new')
  assert.deepEqual(plan.result, { workspaceId: 'w', title: 'new', path: f.at('new'), folders: [f.at('new'), f.at('docs')], sessionIds: ['a'] })
  const moved = await f.read()
  assert.deepEqual(await f.foldersOf('w'), [f.at('new'), f.at('docs')])
  assert.equal(moved.tables.workspaces.w.defaultEnvironmentId, 'env-w', '目录记录的编号不变，已有会话继续跟随它')
  assert.equal(Object.hasOwn(moved.tables.workspaces.w, 'path'), false, '不写旧格式的字段')
  assert.deepEqual([moved.tables.workspaces.other, moved.tables.environments['env-other']], [registry.tables.workspaces.other, registry.tables.environments['env-other']])
  const log = readLog(await readFile(f.logOf('a', 'new')), 'none')
  assert.equal(log.header.cwd, f.at('new'))
  assert.equal(await followed(f.logOf('a', 'new')), 'env-w')
  assert.deepEqual(await f.check(moveId), { undoable: true })
  await f.undo(moveId)
  assert.deepEqual(withoutTimes(await f.read()), withoutTimes(registry))
  assert.deepEqual({ ...f.files(), 'storages/workspace.json': '' }, { ...before, 'storages/workspace.json': '' })
})

test('目标原本就是这个工作区的另一个目录：只留最前面的一份，撤销时放回原来的位置，之后添加的目录保留', async () => {
  const f = await dsh({ workspaces: { w: { folders: ['old', 'docs', 'assets', 'data'] } } })
  await mkdir(f.at('later'))
  const { plan, moveId } = await f.move('w', 'assets')
  assert.equal(plan.target.kind, 'folder')
  assert.deepEqual(await f.foldersOf('w'), ['assets', 'docs', 'data'].map(f.at))
  const registry = await f.read()
  registry.tables.environments['env-w'].resources.push({ kind: 'dir', path: f.at('later') })
  await f.write(registry)
  await f.undo(moveId)
  assert.deepEqual(await f.foldersOf('w'), ['old', 'docs', 'assets', 'data', 'later'].map(f.at))
})

test('迁移后又在 DSH 里换过主目录：不撤销，什么都不改', async () => {
  const f = await dsh({ workspaces: { w: { folders: ['old', 'docs'], sessions: ['a'] } }, sessions: { a: { cwd: 'old' } } })
  await mkdir(f.at('new'))
  const { moveId } = await f.move('w', 'new')
  const registry = await f.read()
  registry.tables.environments['env-w'].resources.reverse()
  await f.write(registry)
  const before = f.files()
  const check = await f.check(moveId)
  assert.deepEqual([check.undoable, check.conflict], [false, { code: 'path-changed' }])
  await assert.rejects(f.undo(moveId), { code: 'changed-since-move' })
  assert.deepEqual(f.files(), before)
})

test('迁移后原文件夹又添加成了工作区：0.4 允许同一个主文件夹，照常撤销，两个工作区各管各的会话', async () => {
  const f = await dsh({ workspaces: { w: { folders: ['old'], sessions: ['a'] } }, sessions: { a: { cwd: 'old' } } })
  await mkdir(f.at('new'))
  const { moveId } = await f.move('w', 'new')
  const registry = await f.read()
  registry.tables.workspaces.again = { ...registry.tables.workspaces.w, title: 'old', defaultEnvironmentId: 'env-again', sessionIds: [] }
  registry.tables.environments['env-again'] = { ...registry.tables.environments['env-w'], resources: [{ kind: 'dir', path: f.at('old') }] }
  registry.global.workspaceIds.unshift('again')
  await f.write(registry)
  await f.undo(moveId)
  const undone = await f.read()
  assert.deepEqual([await f.foldersOf('w'), await f.foldersOf('again')], [[f.at('old')], [f.at('old')]])
  assert.deepEqual([undone.tables.workspaces.w.sessionIds, undone.tables.workspaces.again.sessionIds], [['a'], []])
})

/** 同一个文件夹里有几种会话：本工作区的、它的子智能体、未分组的、别的工作区的，另有一个本工作区的会话用别的文件夹。 */
const mixed = others => dsh({
  workspaces: { w: { folders: ['old'], sessions: ['own', 'elsewhere'] }, x: { folders: others, sessions: ['foreign'] } },
  sessions: {
    own: { cwd: 'old' }, helper: { cwd: 'old', origin: 'subagent', parentSession: 'own', delegationDepth: 1 }, loose: { cwd: 'old' },
    elsewhere: { cwd: 'previous' }, foreign: { cwd: 'old' }, 'foreign-helper': { cwd: 'old', origin: 'subagent', parentSession: 'foreign', delegationDepth: 1 },
  },
})

test('会话按登记归工作区：别的工作区的会话、未分组的会话和用其他文件夹的会话留在原处，后两种写明数量', async () => {
  const f = await mixed(['x'])
  await mkdir(f.at('new'))
  const { plan, moveId } = await f.move('w', 'new')
  assert.deepEqual(plan.sessions.map(item => item.id).sort(), ['helper', 'own'])
  assert.equal(warning(plan, 'other-folder-sessions')?.count, 1)
  assert.equal(warning(plan, 'ungrouped-sessions')?.count, 1)
  assert.equal(warning(plan, 'unmatched-accounted'), undefined)
  assert.deepEqual((await f.read()).tables.workspaces.w.sessionIds, ['own', 'elsewhere'])
  for (const id of ['foreign', 'foreign-helper', 'loose']) assert.equal(readLog(await readFile(f.logOf(id, 'old')), 'none').header.cwd, f.at('old'), id)
  assert.equal((await f.undo(moveId)).status, 'undone')
})

test('别的工作区也在用原文件夹：项目记忆和信任设置留在原处', async () => {
  const f = await mixed(['x', 'old'])
  await mkdir(f.at('new'))
  const data = join(f.home, 'dsh-workbench')
  const memory = createMemoryStore({ root: join(data, 'memory'), maxBytes: 16384 })
  await memory.write(f.at('old'), { content: '两个工作区共用的约定', revision: (await memory.view(f.at('old'))).revision })
  createTrustStore(data).trust(f.at('old'))
  const { plan } = await f.move('w', 'new')
  assert.deepEqual(plan.sessions.map(item => item.id).sort(), ['helper', 'own'])
  assert.deepEqual([plan.workbench.memory.action, plan.workbench.trust.action], ['none', 'none'])
  assert.ok(warning(plan, 'memory-retained'))
  assert.equal((await memory.view(f.at('old'))).content, '两个工作区共用的约定\n')
  assert.deepEqual([createTrustStore(data).isTrusted(f.at('old')), createTrustStore(data).isTrusted(f.at('new'))], [true, false])
})

/**
 * 源工作区 w 并入 t；a 跟随 w 的目录记录，b 还没运行过，c 跟随一份已经不在的记录。
 * w 换过主文件夹：stay 和它的子智能体仍在以前的文件夹里，跟随 w 的目录记录；nested 在主文件夹的子文件夹里；quiet 也在以前的文件夹里，还没运行过。
 */
const mergeable = () => dsh({
  workspaces: { w: { folders: ['old', 'docs', 'shared'], sessions: ['c', 'b', 'a', 'stay', 'nested', 'quiet'] }, t: { folders: ['work', 'shared'], sessions: ['kept'] } },
  sessions: {
    stay: { cwd: 'previous', events: [follow('env-w'), ...turn(1)] }, 'stay-helper': { cwd: 'previous', origin: 'subagent', parentSession: 'stay', delegationDepth: 1, events: [follow('env-w')] },
    nested: { cwd: 'old/sub', events: [follow('env-w')] }, quiet: { cwd: 'previous' },
    a: { cwd: 'old', events: [follow('env-gone'), ...turn(1), follow('env-w'), ...turn(2)] }, b: { cwd: 'old' }, c: { cwd: 'old', events: [follow('env-gone')] },
    kept: { cwd: 'work', events: [follow('env-t')] },
  },
})

test('并入时留在原处的会话：目录不变，跟随的目录记录改为目标工作区的，撤销后逐字节还原，新说的内容保留', async () => {
  const f = await mergeable()
  const kept = [['stay', 'previous'], ['stay-helper', 'previous'], ['nested', 'old/sub']]
  const original = Object.fromEntries(await Promise.all(kept.map(async ([id, folder]) => [id, await readFile(f.logOf(id, folder), 'utf8')])))
  const quiet = await readFile(f.logOf('quiet', 'previous'), 'utf8')
  const { plan, moveId } = await f.move('w', 'work')
  assert.deepEqual([plan.counts.sessions, plan.counts.subagents], [3, 0], '只数随迁的')
  assert.equal(planView(plan, []).target.sessions, 1, '目标工作区原有的会话数，不含合并带来的')
  assert.deepEqual([warning(plan, 'other-folder-sessions')?.count, warning(plan, 'subfolder-sessions')?.count], [2, 1])
  for (const [id, folder] of kept) assert.equal(await readFile(f.logOf(id, folder), 'utf8'), original[id].replace('"env-w"', '"env-t"'), id)
  assert.equal(await readFile(f.logOf('quiet', 'previous'), 'utf8'), quiet, '没有记过目录记录的不改')

  const more = [['turn/start', { turn: 2 }], follow('env-t'), ['workspace-root/change', { cwd: f.at('work') }], ['turn/end', { turn: 2, reason: 'completed' }]]
  const added = more.map(([type, data], i) => JSON.stringify({ type, seq: i + 3, time: 9, data }) + '\n').join('')
  await appendFile(f.logOf('stay', 'previous'), added)
  assert.deepEqual(await f.check(moveId), { undoable: true, appended: ['stay'] })
  await f.undo(moveId)
  assert.equal(await readFile(f.logOf('stay', 'previous'), 'utf8'), original.stay + added.replace('"env-t"', '"env-w"'), '留在原处的会话自己选过的目录不改')
  for (const id of ['stay-helper', 'nested']) assert.equal(await readFile(f.logOf(id, id === 'nested' ? 'old/sub' : 'previous'), 'utf8'), original[id], id)
})

test('留在原处的会话还有没结束的轮次时，不能并入', async () => {
  const f = await mergeable()
  await appendFile(f.logOf('stay', 'previous'), JSON.stringify({ type: 'turn/start', seq: 3, time: 9, data: { turn: 2 } }) + '\n')
  assert.deepEqual((await f.plan('w', 'work')).blockers.map(item => [item.code, item.sessionId]), [['open-turn', 'stay']])
  await mkdir(f.at('new'))
  assert.deepEqual((await f.plan('w', 'new')).blockers, [], '换文件夹时目录记录不变，不改这个会话')
})

test('并入另一个工作区：目录合并，源工作区的目录记录删除，跟随它的会话改为跟随目标工作区', async () => {
  const f = await mergeable()
  const registry = await f.read(), original = await readFile(f.logOf('a', 'old'), 'utf8')
  const { plan, moveId } = await f.move('w', 'work')
  assert.equal(plan.target.kind, 'workspace')
  assert.deepEqual(plan.result.folders, ['work', 'shared', 'docs'].map(f.at))
  const merged = await f.read()
  assert.deepEqual(registryProblems(merged), [])
  assert.deepEqual([Object.keys(merged.tables.workspaces), Object.keys(merged.tables.environments), merged.global.workspaceIds, merged.global.defaultWorkspaceId], [['t'], ['env-t'], ['t'], 't'])
  assert.deepEqual(await f.foldersOf('t'), ['work', 'shared', 'docs'].map(f.at))
  assert.deepEqual(await Promise.all(['a', 'b', 'c', 'kept'].map(id => followed(f.logOf(id, 'work')))), ['env-t', undefined, 'env-gone', 'env-t'])
  // 只有最后一条跟随记录变了，更早的记录和其他事件逐字不变。
  assert.equal(await readFile(f.logOf('a', 'work'), 'utf8'), original.replace(JSON.stringify(f.at('old')), JSON.stringify(f.at('work'))).replace('"env-w"', '"env-t"'))

  // b 合并后第一次运行，DSH 记下的是目标工作区的目录记录；撤销后要跟着原工作区。
  await appendFile(f.logOf('b', 'work'), JSON.stringify({ type: 'environment/change', seq: 0, time: 9, data: { id: 'env-t' } }) + '\n')
  assert.deepEqual(await f.check(moveId), { undoable: true, appended: ['b'] })
  await f.undo(moveId)
  assert.deepEqual(withoutTimes(await f.read()), withoutTimes(registry))
  assert.equal(await readFile(f.logOf('a', 'old'), 'utf8'), original)
  assert.equal(await followed(f.logOf('b', 'old')), 'env-w')
})

test('并入以后目标工作区自己增减过目录：撤销只去掉合并带来的那些', async () => {
  const f = await mergeable()
  await mkdir(f.at('later'))
  const { moveId } = await f.move('w', 'work')
  const registry = await f.read()
  registry.tables.environments['env-t'].resources = ['work', 'docs', 'later'].map(folder => ({ kind: 'dir', path: f.at(folder) }))
  await f.write(registry)
  await f.undo(moveId)
  assert.deepEqual([await f.foldersOf('w'), await f.foldersOf('t')], [['old', 'docs', 'shared'].map(f.at), ['work', 'later'].map(f.at)])
})

test('几个工作区用同一个主文件夹时，并入登记顺序中的第一个', async () => {
  const f = await dsh({ workspaces: { w: { folders: ['old'] }, second: { folders: ['x', 'work'] }, first: { folders: ['work'] }, third: { folders: ['work'] } } })
  assert.equal((await f.plan('w', 'work')).result.workspaceId, 'first')
})

test('并入时有自动化任务在源工作区新建会话：预览写明个数；换文件夹不影响这些任务', async () => {
  const f = await mergeable()
  await mkdir(f.at('new'))
  const task = destination => ({ target: { kind: 'new', create: { destination } } })
  await writeFile(join(f.home, 'storages', 'schedule.json'), JSON.stringify({ unit: { name: 'schedule', version: 3 }, tables: { tasks: {
    1: task({ kind: 'workspace', workspaceId: 'w' }), 2: task({ kind: 'workspace', workspaceId: 't' }), 3: { target: { kind: 'session', sessionId: 'a' } }, 4: task({ kind: 'directory', cwd: f.at('old') }),
  } } }))
  assert.equal(warning(await f.plan('w', 'work'), 'schedules-affected')?.count, 1)
  assert.equal(warning(await f.plan('w', 'new'), 'schedules-affected'), undefined)
})

for (const target of ['new', 'work']) {
  test(`写完登记以后出错：文件和登记逐字节回到原样（${target === 'new' ? '换文件夹' : '并入工作区'}）`, async () => {
    const f = await mergeable()
    await mkdir(f.at('new'), { recursive: true })
    const before = f.files()
    const io = { rename: async (from, to) => { await rename(from, to); if (to === f.registry) throw new Error('interrupted (test)') } }
    await assert.rejects(f.move('w', target, io), /interrupted/)
    assert.deepEqual(f.files(), before)
  })

  test(`写完登记以后进程中断：恢复后回到原样（${target === 'new' ? '换文件夹' : '并入工作区'}）`, async () => {
    const f = await mergeable()
    await mkdir(f.at('new'), { recursive: true })
    const before = f.files()
    const { moveId, moveDir } = await f.move('w', target)
    const journal = JSON.parse(await readFile(join(moveDir, 'journal.json'), 'utf8'))
    await writeFile(join(moveDir, 'journal.json'), JSON.stringify({ ...journal, status: 'applying' }))
    assert.deepEqual(await recoverWorkspaceMove({ home: f.home, moveId, appRunning }), { status: 'rolled-back' })
    assert.deepEqual(f.files(), before)
  })
}

/** 照 DSH 0.4 第一次启动时的改写，把 0.3 的登记换成新格式。 */
async function upgrade(f) {
  const registry = await f.read()
  registry.unit.version = 3
  registry.tables.environments = {}
  for (const [id, { path, title, sessionIds, createdAt, updatedAt }] of Object.entries(registry.tables.workspaces)) {
    registry.tables.environments[`env-${id}`] = { resources: [{ kind: 'dir', path }], createdAt, updatedAt: createdAt }
    registry.tables.workspaces[id] = { title, defaultEnvironmentId: `env-${id}`, sessionIds, createdAt, updatedAt }
  }
  await f.write(registry)
}

test('在 0.3 换过主文件夹，升级到 0.4 以后仍能撤销，升级后写的内容一起回到原处', async () => {
  const f = await dsh({ version: 2, workspaces: { w: { folders: ['old'], sessions: ['a'] } }, sessions: { a: { cwd: 'old', events: turn(1) } } })
  await mkdir(f.at('new'))
  const { plan, moveId } = await f.move('w', 'new')
  assert.equal(Object.hasOwn(plan.result, 'folders'), false)
  await upgrade(f)
  await appendFile(f.logOf('a', 'new'), JSON.stringify({ type: 'environment/change', seq: 2, time: 9, data: { id: 'env-w' } }) + '\n')
  assert.deepEqual(await f.check(moveId), { undoable: true, appended: ['a'] })
  await f.undo(moveId)
  assert.deepEqual(await f.foldersOf('w'), [f.at('old')])
  assert.deepEqual(registryProblems(await f.read()), [])
  assert.equal(await followed(f.logOf('a', 'old')), 'env-w')
})

test('在 0.3 合并过工作区，升级到 0.4 以后不能撤销：说明原因，什么都不改', async () => {
  const f = await dsh({ version: 2, workspaces: { w: { folders: ['old'], sessions: ['a'] }, t: { folders: ['work'], sessions: [] } }, sessions: { a: { cwd: 'old' } } })
  const { moveId } = await f.move('w', 'work')
  await upgrade(f)
  const before = f.files()
  const check = await f.check(moveId)
  assert.deepEqual([check.undoable, check.conflict], [false, { code: 'registry-upgraded' }])
  await assert.rejects(f.undo(moveId), { code: 'changed-since-move' })
  assert.deepEqual(f.files(), before)
})

test('撤销把迁移后 DSH 自动建的空白会话一起带回，有消息的新会话仍然阻止撤销', async () => {
  const f = await dsh({ workspaces: { w: { folders: ['old', 'docs'], sessions: ['a'] } }, sessions: { a: { cwd: 'old' } } })
  await mkdir(f.at('new'))
  const { moveId } = await f.move('w', 'new')
  const blank = f.logOf('blank', 'new')
  await mkdir(join(blank, '..'), { recursive: true })
  const initial = [['permission/preset', { preset: 'default' }], ['sandbox/mode', { mode: 'workspace-write' }], ['approval/policy', { policy: 'on-request' }]]
  await writeFile(blank, [{ type: 'session', version: 4, id: 'blank', createdAt: 9, cwd: f.at('new'), isSeeded: false, delegationDepth: 0 },
    ...initial.map(([type, data], seq) => ({ type, seq, time: seq + 9, data }))].map(line => JSON.stringify(line) + '\n').join(''))
  const registry = await f.read()
  registry.tables.workspaces.w.sessionIds.unshift('blank')
  await f.write(registry)
  assert.deepEqual(await f.check(moveId), { undoable: true })
  const written = await readFile(blank, 'utf8')
  await appendFile(blank, JSON.stringify({ type: 'user/message', seq: 3, time: 20, data: { text: '留下这句话' } }) + '\n')
  assert.deepEqual((await f.check(moveId)).conflict, { code: 'new-sessions', count: 1 })
  await writeFile(blank, written)
  await f.undo(moveId)
  assert.equal(readLog(await readFile(f.logOf('blank', 'old')), 'none').header.cwd, f.at('old'))
  assert.deepEqual((await f.read()).tables.workspaces.w.sessionIds, ['blank', 'a'])
})

test('App 核对：留在原处的会话只能改目录记录，合并后在目标工作区里列出', () => {
  const moved = { cwd: '/new', effectiveCwd: '/new', environment: 'env-w', events: 1, inherited: 0, digest: 'm1', otherDigest: 'm' }
  const stay = { cwd: '/old', effectiveCwd: '/docs', environment: 'env-w', events: 2, inherited: 0, digest: 's1', otherDigest: 's' }
  const quiet = { cwd: '/old', effectiveCwd: '/old', events: 0, inherited: 0, digest: 'q' }
  const report = (sessions, workspaces) => ({ ok: true, listed: 3, archived: [], pinned: [], sessions, workspaces })
  const target = extra => ({ id: 't', title: 't', path: '/work', folders: ['/work'], sessionIds: ['kept'], ...extra })
  const plan = {
    source: { workspaceId: 'w', path: '/new' }, internal: { environment: { from: 'env-w', to: 'env-t' } }, sessions: [{ id: 'moved' }, { id: 'stay', stays: true }],
    result: { workspaceId: 't', title: 't', path: '/work', folders: ['/work'], sessionIds: ['moved', 'stay', 'quiet', 'kept'] },
  }
  const before = report({ moved, stay, quiet }, [{ id: 'w', title: 'w', path: '/new', folders: ['/new'], sessionIds: ['moved', 'stay', 'quiet'] }, target()])
  const after = (extra = {}, sessionIds = plan.result.sessionIds) => report({
    moved: { ...moved, cwd: '/work', effectiveCwd: '/work', environment: 'env-t', digest: 'm2' }, stay: { ...stay, environment: 'env-t', digest: 's2', ...extra }, quiet,
  }, [target({ sessionIds })])
  const compare = report => compareAppChecks(before, report, ['moved', 'stay'], plan)
  assert.equal(compare(after()), undefined)
  assert.match(compare(after({ environment: 'env-w', digest: 's1' })), /会话 stay 与预览不符/)
  assert.match(compare(after({ cwd: '/work' })), /会话 stay 与预览不符/)
  assert.match(compare(after({ effectiveCwd: '/work' })), /会话 stay 与预览不符/)
  assert.match(compare(after({}, ['moved', 'kept'])), /工作区、文件夹或会话顺序/)
})

test('App 核对：合并后会话跟随目标工作区的目录记录才算通过，其他内容仍须逐条相同', () => {
  const session = extra => ({ cwd: '/old', effectiveCwd: '/old', environment: 'env-w', events: 3, inherited: 0, digest: 'd1', otherDigest: 'same', ...extra })
  const report = (a, workspaces) => ({ ok: true, listed: 1, archived: [], pinned: [], sessions: { a }, workspaces })
  const plan = {
    source: { workspaceId: 'w', path: '/old' }, internal: { environment: { from: 'env-w', to: 'env-t' } }, sessions: [{ id: 'a' }],
    result: { workspaceId: 't', title: 't', path: '/work', folders: ['/work', '/docs'], sessionIds: ['a'] },
  }
  const before = report(session(), [{ id: 'w', title: 'w', path: '/old', folders: ['/old', '/docs'], sessionIds: ['a'] }, { id: 't', title: 't', path: '/work', folders: ['/work'], sessionIds: [] }])
  const after = (extra, folders = ['/work', '/docs']) => report(session({ cwd: '/work', effectiveCwd: '/work', environment: 'env-t', digest: 'd2', ...extra }), [{ id: 't', title: 't', path: '/work', folders, sessionIds: ['a'] }])
  assert.equal(compareAppChecks(before, after(), ['a'], plan), undefined)
  assert.match(compareAppChecks(before, after({ environment: 'env-w' }), ['a'], plan), /预览不符/)
  assert.match(compareAppChecks(before, after({ otherDigest: 'changed' }), ['a'], plan), /前后不一致/)
  assert.match(compareAppChecks(before, after({}, ['/work']), ['a'], plan), /文件夹/)
})
