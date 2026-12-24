import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply as applyRoot } from '../lib/index.js'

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

test('根行按同组正在运行的行回答功能清单：没起来的、停用的、别的分组的都不列，热更新只换了根行时也照样列全', async () => {
  const ctx = fakeContext()
  const rows = []
  const group = { tree: { entries: () => rows.values() } }
  ctx.fiber = { entry: { parent: group } }
  const row = (id, state, parent = group) => ({ parent, options: { id }, fiber: { state } })
  const active = 2
  const tasks = row('dsh-workbench-tasks', active)
  rows.push(row('dsh-workbench', active), tasks, row('dsh-workbench-notify', 0), row('dsh-workbench-rerun', 3), row('dsh-workbench-review', active, {}))
  applyRoot(ctx)
  assert.equal(ctx.connection.fetch.routes.length, 1)
  const [route] = ctx.connection.fetch.routes
  assert.equal(route.path, '/api/dsh-workbench.features')
  assert.deepEqual(route.methods, ['GET'])
  const response = route.fetch()
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), null)
  assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8')
  assert.deepEqual(await response.json(), { features: [{ id: 'tasks' }] })
  tasks.fiber = undefined
  rows[2].fiber.state = active
  assert.deepEqual(await route.fetch().json(), { features: [{ id: 'notify' }] })
  ctx.disposeAll()
  assert.equal(ctx.connection.fetch.routes.length, 0)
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
