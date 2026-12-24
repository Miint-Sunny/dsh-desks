/** 数据目录的解析和共用的 JSON 配置路由。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { dshHomeDir, registerJsonConfigRoute, workbenchDataDir } from '../lib/data-dir.js'
import { tempDir } from './helpers/temp-dir.mjs'

test('数据目录的解析和 DSH 一致：没设或空白用默认，开头的 ~ 展开，相对路径按当前目录', () => {
  for (const blank of [undefined, '', '   ']) assert.equal(dshHomeDir({ DSH_HOME: blank }, '/home/u'), '/home/u/.dsh')
  assert.equal(dshHomeDir({ DSH_HOME: '~' }, '/home/u'), '/home/u')
  assert.equal(dshHomeDir({ DSH_HOME: '~/dsh' }, '/home/u'), '/home/u/dsh')
  assert.equal(dshHomeDir({ DSH_HOME: '~other/dsh' }, '/home/u'), resolve('~other/dsh'))
  assert.equal(dshHomeDir({ DSH_HOME: '/data/dsh/' }, '/home/u'), '/data/dsh')
  assert.equal(workbenchDataDir({ DSH_HOME: '/data/dsh' }), '/data/dsh/dsh-workbench')
  assert.equal(workbenchDataDir({}), join(homedir(), '.dsh/dsh-workbench'))
})

test('还没有配置文件时回答默认值，坏的请求体答 400', async () => {
  const routes = []
  const scope = { connection: { fetch: { register: route => { routes.push(route) } } } }
  registerJsonConfigRoute(scope, { dir: await tempDir('config-'), path: '/config', file: 'missing.json', parse: value => value, fallback: () => ({ on: true }) })
  const read = await routes[0].fetch(new Request('http://localhost/config'))
  assert.equal(read.status, 200)
  assert.deepEqual(await read.json(), { on: true })
  const write = await routes[0].fetch(new Request('http://localhost/config', { method: 'POST' }))
  assert.equal(write.status, 400)
})
