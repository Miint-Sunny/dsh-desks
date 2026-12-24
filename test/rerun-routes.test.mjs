/** rerun 行的路由：GET 答存着的配置，POST 校验后保存，坏的请求体答 400（照 notify 的写法）。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyRerunReplayRoute, applyRerunRoutes, defaultRerunConfig, parseRerunConfig, replayQueuedMessage } from '../lib/rerun-state.js'
import { readJsonConfig } from '../lib/data-dir.js'

const readRerun = dir => readJsonConfig(dir, 'rerun.json', parseRerunConfig, defaultRerunConfig)

test('rerun routes: GET serves defaults, POST validates and saves, bad bodies answer 400', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dwb-rerun-routes-'))
  const routes = []
  const scope = {
    connection: { fetch: { register: route => { routes.push(route); return () => routes.pop() } } },
  }
  try {
    const dispose = applyRerunRoutes(scope, { dir })
    assert.equal(routes.length, 1)
    const route = routes[0]
    assert.equal(route.path, '/api/dsh-workbench.rerun.config')
    assert.deepEqual(route.methods, ['GET', 'POST'])
    assert.deepEqual((await (await route.fetch(new Request('http://dsh/api'))).json()), defaultRerunConfig())

    const saved = { archiveOriginal: true }
    const post = await route.fetch(new Request('http://dsh/api', { method: 'POST', body: JSON.stringify(saved) }))
    assert.equal(post.status, 200)
    assert.deepEqual((await post.json()), { ok: true, config: saved })
    assert.deepEqual(readRerun(dir), saved)

    const bad = await route.fetch(new Request('http://dsh/api', { method: 'POST', body: '{nope' }))
    assert.equal(bad.status, 400)
    const invalid = await route.fetch(new Request('http://dsh/api', { method: 'POST', body: JSON.stringify({ archiveOriginal: 'x' }) }))
    assert.equal(invalid.status, 400)
    assert.match((await invalid.json()).message, /archiveOriginal/)
    // 保存失败以后文件里还是上一次存的
    assert.deepEqual(readRerun(dir), saved)

    dispose()
    assert.equal(routes.length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('replayQueuedMessage takes the inherited queued message out of next-turn and follows it up unchanged; otherwise it changes nothing', () => {
  const message = { id: 'm1', source: { kind: 'user' }, content: [{ type: 'text', text: 'look at this' }, { type: 'image', attachmentId: 'a1' }] }
  const injected = { id: 's1', source: { kind: 'system' }, content: [] }
  const calls = []
  const agent = { status: 'idle', inbox: { nextTurn: [injected, message], remove: id => { calls.push(['remove', id]); return true } }, followup: next => { calls.push(['followup', next]) } }
  const agents = { get: id => (id === 'child' ? agent : undefined) }
  assert.deepEqual(replayQueuedMessage(agents, { sessionId: 'child', messageId: 'm1' }), { ok: true })
  assert.deepEqual(calls, [['remove', 'm1'], ['followup', message]])
  // The very same message goes back in, so its images, files, references and skills are kept.
  assert.equal(calls[1][1], message)
  calls.length = 0
  assert.deepEqual(replayQueuedMessage(agents, { sessionId: 'gone', messageId: 'm1' }), { ok: false, reason: 'notLoaded' })
  agent.status = 'running'
  assert.deepEqual(replayQueuedMessage(agents, { sessionId: 'child', messageId: 'm1' }), { ok: false, reason: 'notIdle' })
  agent.status = 'idle'
  assert.deepEqual(replayQueuedMessage(agents, { sessionId: 'child', messageId: 'missing' }), { ok: false, reason: 'notQueued' })
  assert.deepEqual(calls, [])
  // A message whose source the session log would refuse is refused before the queue is touched.
  agent.inbox.nextTurn.push({ id: 'bad', source: { kind: 'plugin' }, content: [] })
  assert.throws(() => replayQueuedMessage(agents, { sessionId: 'child', messageId: 'bad' }), /source 要写成对象/)
  assert.deepEqual(calls, [])
})

test('the replay route checks its body and answers the replay result', async () => {
  const routes = []
  const agent = { session: { inheritedEventCount: 5, seq: 6, readEvents: async () => [] }, status: 'idle', inbox: { nextTurn: [{ id: 'm1', source: { kind: 'user' } }, { id: 'bad', source: { kind: 'plugin' } }], remove: () => true }, followup: () => {} }
  const scope = { connection: { fetch: { register: route => { routes.push(route); return () => routes.pop() } } }, agents: { get: () => agent } }
  const dispose = applyRerunReplayRoute(scope)
  const route = routes[0]
  assert.equal(route.path, '/api/dsh-workbench.rerun.replay')
  assert.deepEqual(route.methods, ['POST'])
  const ok = await route.fetch(new Request('http://dsh/api', { method: 'POST', body: JSON.stringify({ sessionId: 'child', messageId: 'm1' }) }))
  assert.deepEqual([ok.status, await ok.json()], [200, { ok: true }])
  const refused = await route.fetch(new Request('http://dsh/api', { method: 'POST', body: JSON.stringify({ sessionId: 'child', messageId: 'bad' }) }))
  assert.equal(refused.status, 500)
  assert.equal((await refused.json()).ok, false)
  for (const body of ['{nope', JSON.stringify({ sessionId: 'child' }), JSON.stringify({ sessionId: '', messageId: 'm1' })]) {
    const bad = await route.fetch(new Request('http://dsh/api', { method: 'POST', body }))
    assert.equal(bad.status, 400, body)
  }
  dispose()
  assert.equal(routes.length, 0)
})

test('附件投递前抛错可原位重试，已收后抛错不重复补入', () => {
  const message = { id: 'm', source: { kind: 'user' }, content: [{ type: 'image', data: 'abcd' }] }
  const items = [{ id: 'a' }, message, { id: 'b' }]
  const agent = { session: { inheritedEventCount: 5, seq: 6, readEvents: async () => [] }, status: 'idle', inbox: { nextTurn: items, remove(id) {
    items.splice(items.findIndex(item => item.id === id), 1)
    return true
  } }, followup() { throw new Error('offline') } }
  const replay = () => replayQueuedMessage({ get: () => agent }, { sessionId: 's', messageId: 'm' })
  assert.throws(replay, /offline/)
  assert.deepEqual(items.map(item => item.id), ['a','m','b'])
  agent.followup = item => { items.push(item); throw new Error('late') }
  assert.throws(replay, /late/)
  assert.equal(items.filter(item => item.id === 'm').length, 1)
  agent.followup = item => assert.deepEqual(item, message)
  assert.equal(replay().ok, true)
})

test('附件重放只执行分叉时的原问题，分叉以后有入队或来源不明时保留队列', async () => {
  const user = id => ({ id, source: { kind: 'user' }, content: [{ type: 'image', data: id }] })
  for (const mode of ['inherited', 'added', 'unknown', 'during-read']) {
    const original = [user('A'), user('B')]
    const queue = original.slice(), sent = []
    const session = {
      inheritedEventCount: mode === 'unknown' ? 0 : 7, seq: 9,
      async readEvents(from) {
        assert.equal(from, 7)
        if (mode === 'during-read') this.seq++
        return [{ type: 'session/end-seed', seq: 7, data: { inherited: true } }, mode === 'added'
          ? { type: 'agent/inbox/spliced', seq: 8, data: { target: 'next-turn', start: 1, inserted: [queue[1]] } }
          : { type: 'session/title', seq: 8 }]
      },
    }
    const agent = { session, status: 'idle', inbox: {
      get nextTurn() { return Object.freeze(queue.slice()) }, nextStep: [],
      remove(id) { const index = queue.findIndex(item => item.id === id); return index >= 0 && !!queue.splice(index, 1).length },
    }, followup(item) { queue.push(item); sent.push(...queue) } }
    let route
    applyRerunReplayRoute({ connection: { fetch: { register: r => { route = r } } }, agents: { get: () => agent } })
    const result = await (await route.fetch(new Request('http://dsh/api', { method: 'POST', body: JSON.stringify({ sessionId: 'child', messageId: 'A' }) }))).json()
    assert.deepEqual(sent, mode === 'inherited' ? [original[0]] : [], mode)
    assert.equal(result.ok, mode === 'inherited')
    if (!result.ok) assert.deepEqual(queue, original)
    assert.deepEqual(original.map(item => item.id), ['A', 'B'])
  }
})

test('归档配置不存在用默认值，文件损坏则返回不可用', async t => {
  const { writeFileSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'dwb-rerun-bad-'))
  t.after(async () => (await import('node:child_process')).execFileSync('/usr/bin/trash', [dir]))
  let route
  applyRerunRoutes({ connection: { fetch: { register(r) { route = r } } } }, { dir })
  const read = () => route.fetch(new Request('http://dsh/api'))
  assert.deepEqual(await (await read()).json(), defaultRerunConfig())
  writeFileSync(join(dir, 'rerun.json'), '{')
  assert.equal((await read()).status, 503)
})
