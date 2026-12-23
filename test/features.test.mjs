import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply as applyRoot } from '../lib/index.js'
import { FEATURE_META, registerFeature, enabledFeatures } from '../lib/features.js'

/**
 * 假的 cordis 上下文：只实现根行用到的 effect 和 inject。effect 收下注销函数，
 * disposeAll 按挂载的相反顺序全部执行，对应插件行卸载。
 */
function fakeContext() {
  const disposers = []
  return {
    connection: {
      fetch: {
        routes: [],
        register(route) {
          this.routes.push(route)
          return () => { this.routes.splice(this.routes.indexOf(route), 1) }
        },
      },
    },
    effect(body) {
      const dispose = body()
      disposers.push(dispose)
      return () => { const at = disposers.indexOf(dispose); if (at >= 0) disposers.splice(at, 1) }
    },
    inject(_names, mount) {
      return mount(this)
    },
    disposeAll() {
      for (const dispose of disposers.splice(0)) dispose()
    },
  }
}

test('feature registry: register reports the row with its catalog meta, unregister removes it', () => {
  assert.deepEqual(enabledFeatures(), [])
  const dispose = registerFeature('tasks')
  assert.deepEqual(enabledFeatures(), [{ id: 'tasks', ...FEATURE_META.tasks }])
  dispose()
  assert.deepEqual(enabledFeatures(), [])
})

test('feature registry: unknown feature ids fail loud', () => {
  assert.throws(() => registerFeature('nope'), /unknown dsh-workbench feature/)
})

test('feature registry: snapshot copies entries so later edits do not mutate past answers', () => {
  const dispose = registerFeature('tasks')
  const snapshot = enabledFeatures()
  dispose()
  assert.deepEqual(snapshot, [{ id: 'tasks', ...FEATURE_META.tasks }])
  assert.deepEqual(enabledFeatures(), [])
})

test('root row serves the registry through GET /api/dsh-workbench.features', async () => {
  const ctx = fakeContext()
  applyRoot(ctx)
  const dispose = registerFeature('notify')
  try {
    assert.equal(ctx.connection.fetch.routes.length, 1)
    const route = ctx.connection.fetch.routes[0]
    assert.equal(route.path, '/api/dsh-workbench.features')
    assert.deepEqual(route.methods, ['GET'])
    const response = route.fetch()
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), null)
    assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8')
    const body = await response.json()
    assert.deepEqual(body.features, [{ id: 'notify', ...FEATURE_META.notify }])
  } finally {
    dispose()
    ctx.disposeAll()
  }
  assert.deepEqual(enabledFeatures(), [])
})

test('a row enabled then disabled answers with one fewer feature, disabling the root row removes the route', () => {
  const ctx = fakeContext()
  applyRoot(ctx)
  const disposeTasks = registerFeature('tasks')
  const disposeNotify = registerFeature('notify')
  assert.deepEqual(enabledFeatures().map(f => f.id), ['tasks', 'notify'])
  disposeNotify()
  assert.deepEqual(enabledFeatures().map(f => f.id), ['tasks'])
  disposeTasks()
  assert.deepEqual(enabledFeatures(), [])
  ctx.disposeAll()
  assert.equal(ctx.connection.fetch.routes.length, 0)
})

test('热更新只换了根行，列表仍包含同组继续运行的功能，停用后随即消失', async () => {
  const ctx = fakeContext()
  const rows = []
  const group = { tree: { entries: () => rows.values() } }
  ctx.fiber = { entry: { parent: group } }
  const row = (id, state, parent = group) => ({
    parent, options: { id: 'dsh-workbench-' + id }, fiber: { state },
  })
  const active = 2
  const tasks = row('tasks', active)
  rows.push(tasks, row('notify', 0), row('rerun', 3), row('review', active, {}), row('presets', active))
  applyRoot(ctx)
  try {
    const read = async () => (await ctx.connection.fetch.routes[0].fetch().json()).features
    assert.deepEqual(await read(), [{ id: 'tasks', ...FEATURE_META.tasks }])
    tasks.fiber = undefined
    rows[1].fiber.state = active
    assert.deepEqual(await read(), [{ id: 'notify', ...FEATURE_META.notify }])
  } finally {
    ctx.disposeAll()
  }
})

test('快速切回两次各刷新一次，合并同一次切回的可见与焦点事件', async t => {
  const { mountWindowFocusReload } = await import('../src/client/features.js')
  globalThis.window = new EventTarget()
  globalThis.document = new EventTarget()
  t.after(() => { delete globalThis.window; delete globalThis.document })
  let reads = 0
  const off = mountWindowFocusReload(() => { reads++ })
  const change = state => {
    document.visibilityState = state
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
  }
  for (let i = 0; i < 2; ++i) {
    change('hidden')
    assert.equal(reads, i)
    change('visible')
    assert.equal(reads, i + 1)
  }
  window.dispatchEvent(new Event('blur'))
  window.dispatchEvent(new Event('focus'))
  assert.equal(reads, 3)
  off()
  change('hidden')
  change('visible')
  assert.equal(reads, 3)
})

test('缺失配置的 GET 保持原响应头，错误回答也不添加缓存策略', async () => {
  const { registerJsonConfigRoute } = await import('../lib/data-dir.js')
  const { tempDir } = await import('./helpers/temp-dir.mjs')
  const ctx = fakeContext()
  registerJsonConfigRoute(ctx, { dir: await tempDir('config-'), path: '/config', file: 'missing.json', fallback: () => ({}) })
  for (const method of ['GET', 'POST']) {
    const response = await ctx.connection.fetch.routes[0].fetch(new Request('http://localhost/config', { method }))
    assert.equal(response.status, method === 'GET' ? 200 : 400)
    assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8')
    assert.equal(response.headers.get('cache-control'), null)
  }
})
