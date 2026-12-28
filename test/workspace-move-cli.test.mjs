import { undoTree } from './helpers/workspace-move-fixture.mjs'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { emptyWorkspace } from './helpers/workspace-move-empty.mjs'
import { join } from 'node:path'
import { test } from 'node:test'
import { NEEDS_APP, seedHome, treeHashes } from './helpers/dsh-app.mjs'
import { tempDir } from './helpers/temp-dir.mjs'

const CLI = new URL('../scripts/workspace-move.mjs', import.meta.url).pathname
const T0 = 1_700_000_000_000
const MOVES = rel => rel.startsWith(join('dsh-workbench', 'workspace-moves'))
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 120_000 })

test('命令行：预览出 JSON；不带 --yes 不动手；搬完用 App 的代码核对；撤回后回到原样', { skip: NEEDS_APP }, async () => {
  const home = await tempDir('dwb-move-cli-')
  const { folders } = seedHome(home, {
    folders: ['Documents/old', 'Documents/work'],
    sessions: [{ id: 'session-a', folder: 'Documents/old', createdAt: T0, events: [['turn/start', { turn: 1 }], ['turn/end', { turn: 1, reason: 'completed' }]] }],
    workspaces: [{ folder: 'Documents/old', sessions: ['session-a'] }],
  })
  const from = folders['Documents/old']
  const to = folders['Documents/work']
  const before = treeHashes(home, MOVES)
  const id = Object.keys(JSON.parse(await readFile(join(home, 'storages', 'workspace.json'))).tables.workspaces)[0]
  const expected = undoTree(home, id)

  const plan = run('plan', '--home', home, '--from', from, '--to', to, '--json')
  assert.equal(plan.status, 0, plan.stderr)
  assert.deepEqual(JSON.parse(plan.stdout).sessions.map(item => item.id), ['session-a'])

  const refused = run('apply', '--home', home, '--from', from, '--to', to)
  assert.equal(refused.status, 2, refused.stderr)
  assert.deepEqual(treeHashes(home, MOVES), before)

  const applied = run('apply', '--home', home, '--from', from, '--to', to, '--yes')
  assert.equal(applied.status, 0, applied.stderr + applied.stdout)
  assert.match(applied.stdout, /DSH 桌面端核对通过/)
  const moveId = /moveId: (\S+)/.exec(applied.stdout)?.[1]
  assert.ok(moveId, applied.stdout)

  const undone = run('undo', '--home', home, '--move', moveId, '--yes')
  assert.equal(undone.status, 0, undone.stderr + undone.stdout)
  assert.deepEqual(undoTree(home, id), expected)
})

test('命令行核对发现 App 仍显示原工作区时自动撤销', { skip: process.platform === 'win32' }, async () => {
  const { home, old, work, id } = await emptyWorkspace()
  const app = join(home, 'test.app')
  const bin = join(app, 'Contents/MacOS')
  await mkdir(bin, { recursive: true })
  const report = { ok: true, sessions: {}, listed: 0, archived: [], pinned: [], workspaces: [{ id, title: '旧文件夹', path: old, sessionIds: [] }], writeOpen: {} }
  await writeFile(join(bin, 'DeepSeek Harness'), '#!/bin/sh\ncat "$DWB_MOVE_HOME/report.json"\n', { mode: 0o700 })
  await writeFile(join(home, 'report.json'), JSON.stringify(report))
  const before = treeHashes(home, MOVES)
  const applied = spawnSync(process.execPath, [CLI, 'apply', '--home', home, '--from', id, '--to', work, '--yes'], {
    encoding: 'utf8', env: { ...process.env, DSH_APP: app },
  })
  assert.equal(applied.status, 1, applied.stdout + applied.stderr)
  assert.match(applied.stdout, /已自动撤销迁移/)
  assert.deepEqual(treeHashes(home, MOVES), before)
})

test('独立迁移按给定的记忆上限核对新项目头，预览和执行一致，按边界值可往返', async () => {
  const { memoryHeader, memoryKey } = await import('../lib/memory-store.js')
  const { home, old, id } = await emptyWorkspace()
  const to = join(home, 'longer-destination-workspace')
  await mkdir(to)
  const root = join(home, 'dsh-workbench', 'memory')
  const source = join(root, memoryKey('workspace', old))
  await mkdir(source, { recursive: true })
  const header = path => memoryHeader({ kind: 'workspace', path })
  const body = 'x'.repeat(1023 - Buffer.byteLength(header(old))) + '\n'
  await writeFile(join(source, 'MEMORY.md'), header(old) + body)
  const args = ['--home', home, '--from', id, '--to', to]
  const plan = run('plan', ...args, '--json', '--memory-max-bytes', '1024')
  assert.equal(plan.status, 2, plan.stderr)
  assert.ok(JSON.parse(plan.stdout).blockers.some(item => item.code === 'memory-oversized'))
  assert.equal(run('apply', ...args, '--yes', '--memory-max-bytes', '1024').status, 2)
  assert.equal(await readFile(join(source, 'MEMORY.md'), 'utf8'), header(old) + body)
  assert.ok(JSON.parse(run('plan', ...args, '--json').stdout).warnings.some(item => item.code === 'memory-limit-default'))
  for (const limit of ['0', '-1', 'invalid']) assert.equal(run('plan', ...args, '--memory-max-bytes', limit).status, 1)
  const exact = String(Buffer.byteLength(header(to) + body))
  const applied = run('apply', ...args, '--yes', '--memory-max-bytes', exact)
  assert.equal(applied.status, 0, applied.stderr + applied.stdout)
  assert.equal(await readFile(join(root, memoryKey('workspace', to), 'MEMORY.md'), 'utf8'), header(to) + body)
  const undone = run('undo', '--home', home, '--move', /moveId: (\S+)/.exec(applied.stdout)[1], '--yes')
  assert.equal(undone.status, 0, undone.stderr + undone.stdout)
  assert.equal(await readFile(join(source, 'MEMORY.md'), 'utf8'), header(old) + body)
})

test('慢读管道取到完整迁移清单和末项', async () => {
  const { home, work, id } = await emptyWorkspace()
  const path = join(home, 'storages/workspace.json')
  const data = JSON.parse(await readFile(path))
  const ids = Array.from({ length: 15000 }, (_, i) => 'session-' + i)
  data.tables.workspaces[id].sessionIds = ids
  await writeFile(path, JSON.stringify(data))
  const { spawn } = await import('node:child_process')
  const { once } = await import('node:events')
  const child = spawn(process.execPath, [CLI, 'plan', '--home', home, '--from', id, '--to', work, '--json'])
  const closed = once(child, 'close')
  let json = ''
  child.stdout.setEncoding('utf8').pause()
  child.stdout.on('data', chunk => { json += chunk })
  setTimeout(() => child.stdout.resume(), 550)
  assert.equal((await closed)[0], 0)
  assert.equal(JSON.parse(json).result.sessionIds.at(-1), ids.at(-1))
})

test('命令行只提示真正缺少的参数', async () => {
  const { home, work, id } = await emptyWorkspace()
  const missingTo = run('plan', '--home', home, '--from', id)
  assert.equal(missingTo.status, 1)
  assert.equal(missingTo.stderr.trim(), '缺少参数 --to。')
  const missingFrom = run('plan', '--home', home, '--to', work)
  assert.equal(missingFrom.status, 1)
  assert.equal(missingFrom.stderr.trim(), '缺少参数 --from。')
  const missingBoth = run('plan', '--home', home)
  assert.equal(missingBoth.status, 1)
  assert.equal(missingBoth.stderr.trim(), '缺少参数 --from 和 --to。')
})

test('显式缺失的目录值不能退回默认数据目录', async () => {
  const { home, work, id } = await emptyWorkspace()
  for (const rest of [['--home'], ['--home', '  '], ['--home', home, '--home', home], ['--unknown', 'foo'], ['--home', '--yes']]) {
    const result = spawnSync(process.execPath, [CLI, 'plan', '--from', id, '--to', work, '--json', ...rest], {
      encoding: 'utf8', env: { ...process.env, DSH_HOME: home },
    })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /参数/)
    assert.equal(result.stdout, '')
  }
})

for (const action of ['plan', 'apply']) test('W163-1 再补 等号上限不能按默认值继续 ' + action, async () => {
  const { memoryHeader, memoryKey } = await import('../lib/memory-store.js')
  const { home, old, id } = await emptyWorkspace()
  const to = join(home, 'longer-destination-workspace')
  await mkdir(to)
  const root = join(home, 'dsh-workbench', 'memory')
  const dir = join(root, memoryKey('workspace', old))
  await mkdir(dir, { recursive: true })
  const header = memoryHeader({ kind: 'workspace', path: old })
  const text = header + 'x'.repeat(1023 - Buffer.byteLength(header)) + '\n'
  await writeFile(join(dir, 'MEMORY.md'), text)
  const before = treeHashes(home)
  const result = run(action, '--home', home, '--from', id, '--to', to, action === 'plan' ? '--json' : '--yes', '--memory-max-bytes=1024')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /参数/)
  assert.deepEqual(treeHashes(home), before)
  assert.equal(await readFile(join(dir, 'MEMORY.md'), 'utf8'), text)
  await assert.rejects(readFile(join(root, memoryKey('workspace', to), 'MEMORY.md')), { code: 'ENOENT' })
})

test('命令行预览按实际留在原位置的检查点计数，只显示一次', async () => {
  const { projectKey } = await import('../lib/workspace-move-log.js')
  const { home, old, work, id } = await emptyWorkspace()
  const args = ['plan', '--home', home, '--from', id, '--to', work]
  const dir = join(home, 'sessions', projectKey(old), 's')
  const points = join(home, 'dsh-workbench', 'checkpoints', 's')
  await mkdir(dir, { recursive: true })
  await mkdir(points, { recursive: true })
  const file = join(home, 'storages', 'workspace.json')
  const registry = JSON.parse(await readFile(file))
  registry.tables.workspaces[id].sessionIds.push('s')
  await writeFile(file, JSON.stringify(registry))
  await writeFile(join(dir, 'session.v4.jsonl'), JSON.stringify({ type: 'session', version: 4, id: 's', cwd: old, createdAt: T0 }) + '\n')
  const row = turn => JSON.stringify({ turn, seq: turn * 2, time: T0, root: old, kind: 'files', captures: {} }) + '\n'
  await writeFile(join(points, 'checkpoints.jsonl'), row(1) + row(1) + row(2))
  const result = run(...args)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /2 个检查点/)
  assert.equal(result.stdout.match(/检查点/g)?.length, 1)
})
