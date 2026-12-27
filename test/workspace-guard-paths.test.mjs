/** 工作区保护解析路径的次数，以及磁盘或登记变化后立即按新的位置判断。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs, { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { inspectToolExecution } from '../lib/workspace-guard.js'

/** 登记的工作区可以随时增减，每次检查都读当时的登记。 */
function setup(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dwb-wg-paths-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'home'), dshHome = join(home, '.dsh'), roots = []
  const make = (...parts) => { const path = join(root, ...parts); mkdirSync(path, { recursive: true }); return path }
  for (const name of ['storages', 'sessions']) make('home', '.dsh', name)
  const inspect = (name, args) => inspectToolExecution({ name, arguments: args }, {
    dshHome, home, cwd: home, env: { HOME: home }, workspaceRegistry: { list: () => roots.map(path => ({ path })) },
  })
  return { root, home, dshHome, roots, make, inspect, remove: path => inspect('bash', { command: `rm -rf '${path}'` })?.kind ?? null }
}

test('链接、上级目录或登记变化后，下一次检查立即按新的位置判断', t => {
  const { root, home, dshHome, roots, make, inspect, remove } = setup(t)
  const first = make('data', 'first'), second = make('data', 'second'), plain = make('home', 'code', 'app')
  const link = join(home, 'code', 'linked')
  symlinkSync(first, link)
  roots.push(link, plain)
  assert.deepEqual([first, second, plain, link].map(remove), ['workspace-root', null, 'workspace-root', 'workspace-root'])

  // 工作区自己是链接，改为指向另一个文件夹。
  unlinkSync(link)
  symlinkSync(second, link)
  assert.deepEqual([first, second].map(remove), [null, 'workspace-root'])

  // 工作区自己没有变，上级目录换成了链接。
  const moved = join(root, 'data', 'code')
  assert.equal(remove(join(moved, 'app')), null)
  renameSync(dirname(plain), moved)
  symlinkSync(moved, dirname(plain))
  assert.deepEqual([join(moved, 'app'), moved, plain].map(remove), ['workspace-root', 'workspace-root', 'workspace-root'])

  // 普通文件夹换成同名的链接。
  rmSync(join(moved, 'app'), { recursive: true })
  symlinkSync(first, join(moved, 'app'))
  assert.equal(remove(first), 'workspace-root')

  // 登记增减。
  const added = make('home', 'other', 'new')
  assert.equal(remove(added), null)
  roots.push(added)
  assert.equal(remove(added), 'workspace-root')
  roots.length = 0
  assert.deepEqual([added, first, second].map(remove), [null, null, null])

  // 文件写入和补丁：DSH 数据目录换成链接，别的链接改为指向它。
  const write = path => ['write', 'apply_patch'].map(name => inspect(name, {
    file_path: path, input: `*** Begin Patch\n*** Add File: ${path}\n+x\n*** End Patch`,
  })?.kind ?? null)
  const elsewhere = join(root, 'data', 'sessions')
  for (const folder of [elsewhere, link]) assert.deepEqual(write(join(folder, 'a.jsonl')), [null, null])
  renameSync(join(dshHome, 'sessions'), elsewhere)
  symlinkSync(elsewhere, join(dshHome, 'sessions'))
  unlinkSync(link)
  symlinkSync(elsewhere, link)
  for (const folder of [elsewhere, link, join(dshHome, 'sessions')]) assert.deepEqual(write(join(folder, 'a.jsonl')), ['dsh-data', 'dsh-data'])
})

test('DSH 0.4 的一个工作区有几个文件夹：文件夹增减、链接改指后，下一次检查立即按新的位置判断', t => {
  const { root, home, dshHome, make } = setup(t)
  const [main, extra] = ['main', 'extra'].map(name => make('home', 'code', name)), [first, second] = ['first', 'second'].map(name => make('data', name))
  const link = join(home, 'code', 'linked')
  symlinkSync(first, link)
  let folders = [main, link]
  const workspaceRegistry = {
    list: () => [{ id: 'w', title: 'w', defaultEnvironmentId: 'e', sessionIds: [] }],
    environments: { get: () => ({ id: 'e', resources: folders.map(path => ({ kind: 'dir', path })) }) },
  }
  const remove = path => inspectToolExecution({ name: 'bash', arguments: { command: `rm -rf '${path}'` } },
    { dshHome, home, cwd: home, env: { HOME: home }, workspaceRegistry })?.kind ?? null
  assert.deepEqual([main, link, first, extra].map(remove), ['workspace-root', 'workspace-root', 'workspace-root', null])

  // 同一个工作区增加一个文件夹。
  folders = [main, link, extra]
  assert.deepEqual([main, extra].map(remove), ['workspace-root', 'workspace-root'])

  // 主文件夹没有变，另一个文件夹是链接，改为指向别处。
  unlinkSync(link)
  symlinkSync(second, link)
  assert.deepEqual([main, first, second].map(remove), ['workspace-root', null, 'workspace-root'])

  // 换掉主文件夹，移除其他文件夹。
  folders = [extra]
  assert.deepEqual([main, link, second, extra].map(remove), [null, null, null, 'workspace-root'])
  assert.equal(remove(join(root, 'home', 'code')), 'workspace-root')
})

test('磁盘上用另一种编码形式保存的文件夹名、大小写不同的登记和不存在的工作区照常识别', t => {
  const { root, roots, make, inspect, remove } = setup(t)
  const stored = make('home', 'code', 'cafe\u0301')
  roots.push(join(dirname(stored), 'caf\u00e9'), join(root, 'home', 'code', 'gone'))
  assert.equal(remove(join(root, 'home', 'code', 'gone')), 'workspace-root')
  // 只有不区分编码形式的磁盘上，两种写法才是同一个文件夹。
  if (fs.existsSync(roots[0])) assert.equal(remove(stored), 'workspace-root')
  if (fs.existsSync(join(root, 'HOME'))) {
    make('home', 'code', 'App')
    const stored = join(root, 'home', 'code', 'App')
    roots.push(join(root, 'home', 'code', 'app'))
    assert.equal(remove(stored), 'workspace-root')
    // 经链接登记的，提示里显示磁盘上的实际名称。
    symlinkSync(dirname(stored), join(root, 'link'))
    roots.splice(0, roots.length, join(root, 'link', 'app'))
    assert.equal(inspect('bash', { command: `rm -rf '${stored}'` }).folder, stored)
  }
})

test('工作区很多时，每次检查只解析共同的上级目录，补丁中的文件共用解析结果', t => {
  const { home, roots, make, inspect, remove } = setup(t)
  for (let i = 0; i < 60; i++) roots.push(make('home', 'code', 'group' + i % 3, 'project-' + i))
  const real = t.mock.method(fs.realpathSync, 'native')
  const count = run => { real.mock.resetCalls(); run(); return real.mock.callCount() }
  // 三个上级目录、DSH 数据目录和目标自己，与工作区数量无关。
  assert.ok(count(() => assert.equal(remove(join(home, 'nothing')), null)) <= 8)
  // 通配符前的固定目录不随工作区数量重复解析。
  assert.ok(count(() => assert.equal(inspect('bash', { command: 'rm -f code/group1/project-1/*.log' }), null)) <= 10)
  const input = ['*** Begin Patch', ...Array.from({ length: 40 }, (_, i) => `*** Add File: code/group1/project-1/new/${i}.js\n+x`), '*** End Patch'].join('\n')
  assert.ok(count(() => assert.equal(inspect('apply_patch', { input }), null)) <= 6)
})
