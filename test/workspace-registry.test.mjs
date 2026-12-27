/**
 * 读工作区登记的两种格式：DSH 0.3 的工作区各记一个目录，会话按目录归组；0.4 的工作区拥有一个列出几个目录的环境，会话按 id 归组。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listWorkspaces, otherFolders, registryVersion, storedFolders, workspaceFolders, workspaceOfSession } from '../lib/workspace-registry.js'

const old = { list: () => [{ id: 'w1', title: 'a', path: '/a', sessionIds: ['s1'] }, { id: 'w2', title: 'b', path: '/b', sessionIds: [] }] }

/** 0.4 的登记服务：工作区的字段是 getter，没有 path。 */
function current(rows, environments) {
  class Workspace {
    #row
    constructor(row) { this.#row = row }
    get id() { return this.#row.id }
    get title() { return this.#row.title }
    get defaultEnvironmentId() { return this.#row.environment }
    get sessionIds() { return this.#row.sessions ?? [] }
  }
  return { list: () => rows.map(row => new Workspace(row)), environments: { get: id => environments[id] } }
}
const dirs = (...paths) => ({ resources: paths.map(path => ({ kind: 'dir', path })) })

test('0.3 的工作区只有一个文件夹，会话按目录归组', () => {
  const workspaces = listWorkspaces(old)
  assert.deepEqual(workspaces.map(({ id, path, folders }) => ({ id, path, folders })), [{ id: 'w1', path: '/a', folders: ['/a'] }, { id: 'w2', path: '/b', folders: ['/b'] }])
  assert.equal(workspaceOfSession(workspaces, { id: 'x', cwd: '/b' })?.id, 'w2')
  assert.equal(workspaceOfSession(workspaces, { id: 's1', cwd: '/link' }, { cwd: '/a' })?.id, 'w1', '用真实路径比较')
  assert.equal(workspaceOfSession(workspaces, { id: 's1', cwd: '/a/sub' }), undefined)
  assert.deepEqual(otherFolders(workspaces[0], '/a'), [])
})

test('0.4 的工作区可以有几个文件夹，主文件夹在最前；会话按登记归组，不看目录', () => {
  const registry = current([
    { id: 'w1', title: 'a', environment: 'e1', sessions: ['s1', 'moved'] },
    { id: 'w2', title: 'b', environment: 'e2', sessions: ['s2'] },
  ], { e1: dirs('/a', '/shared'), e2: dirs('/a') })
  const workspaces = listWorkspaces(registry)
  assert.deepEqual(workspaces.map(({ id, title, path, folders }) => ({ id, title, path, folders })), [
    { id: 'w1', title: 'a', path: '/a', folders: ['/a', '/shared'] }, { id: 'w2', title: 'b', path: '/a', folders: ['/a'] },
  ])
  assert.equal(workspaceOfSession(workspaces, { id: 's2', cwd: '/a' })?.id, 'w2', '两个工作区用同一个主文件夹时不会认错')
  assert.equal(workspaceOfSession(workspaces, { id: 'moved', cwd: '/old' })?.id, 'w1', '主文件夹换过以后，旧会话仍属于它')
  assert.equal(workspaceOfSession(workspaces, { id: 'loose', cwd: '/a' }), undefined, '没有登记的会话不因为目录相同就算进来')
  assert.deepEqual(otherFolders(workspaces[0], '/a'), ['/shared'])
  assert.deepEqual(otherFolders(workspaces[0], '/old'), ['/a', '/shared'])
})

test('0.4 的子智能体沿父会话归组；其他没有登记的会话不归组；父子关系成环时停下', () => {
  const workspaces = listWorkspaces(current([{ id: 'w1', title: 'a', environment: 'e1', sessions: ['root'] }], { e1: dirs('/a') }))
  const headers = {
    root: { id: 'root' }, child: { id: 'child', origin: 'subagent', parentSession: 'root' },
    grandchild: { id: 'grandchild', origin: 'subagent', parentSession: 'child' },
    fork: { id: 'fork', parentSession: 'root' }, side: { id: 'side', origin: 'side', parentSession: 'root' },
    loop: { id: 'loop', origin: 'subagent', parentSession: 'loop' }, orphan: { id: 'orphan', origin: 'subagent', parentSession: 'gone' },
  }
  const owner = id => workspaceOfSession(workspaces, headers[id], { headerOf: parent => headers[parent] })?.id
  assert.deepEqual(['root', 'child', 'grandchild', 'fork', 'side', 'loop', 'orphan'].map(owner), ['w1', 'w1', 'w1', undefined, undefined, undefined, undefined])
  assert.equal(workspaceOfSession(workspaces, undefined), undefined)
})

test('读不出主文件夹时抛错，不当成没有工作区', () => {
  for (const environment of [undefined, { resources: [] }, { resources: [{ kind: 'dir' }] }, { resources: [{ kind: 'dir', path: ' ' }] }, { resources: [{ kind: 'remote', path: '/a' }] }]) {
    const registry = current([{ id: 'w1', title: 'a', environment: 'e1' }], { e1: environment })
    assert.throws(() => listWorkspaces(registry), /no readable main folder/)
  }
  assert.throws(() => workspaceFolders({}, { id: 'w1' }), /no readable main folder/)
  // 官方以后增加的资源种类不影响已经认得的目录。
  assert.deepEqual(workspaceFolders(current([], { e1: { resources: [{ kind: 'dir', path: '/a' }, { kind: 'remote', url: 'x' }] } }), { id: 'w1', defaultEnvironmentId: 'e1' }), ['/a'])
})

test('登记表文件：认得第 2 版和第 3 版，其余一律不认', () => {
  const global = { initialized: true, workspaceIds: ['w1'] }
  const second = { unit: { name: 'workspace', version: 2 }, global, tables: { workspaces: { w1: { path: '/a' } } } }
  const third = { unit: { name: 'workspace', version: 3 }, global, tables: { workspaces: { w1: { defaultEnvironmentId: 'e1' } }, environments: { e1: dirs('/a', '/b') } } }
  assert.equal(registryVersion(second), 2)
  assert.equal(registryVersion(third), 3)
  assert.deepEqual(storedFolders(second, 'w1'), ['/a'])
  assert.deepEqual(storedFolders(third, 'w1'), ['/a', '/b'])
  assert.throws(() => storedFolders(third, 'gone'), /no readable main folder/)
  for (const data of [undefined, {}, { ...third, unit: { name: 'workspace', version: 4 } }, { ...third, unit: { name: 'schedule', version: 3 } },
    { ...third, tables: { workspaces: {} } }, { ...second, tables: {} }, { ...second, global: {} }]) assert.equal(registryVersion(data), undefined)
})
