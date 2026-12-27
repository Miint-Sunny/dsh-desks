import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, writeFile, rm, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixture } from './fixtures/usage/events.mjs'
import { digestSession, DIGEST_VERSION } from '../lib/usage-digest.js'
const mod=await import('../lib/usage-store.js').catch(e=>{if(e.code!=='ERR_MODULE_NOT_FOUND')throw e;return {}})
async function setup(t) {
  assert.equal(typeof mod.createUsageStore,'function')
  const dir=await mkdtemp(join(tmpdir(),'usage-store-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const source=fixture(), log=join(dir,'source.jsonl')
  await writeFile(log,'synthetic log')
  let exists=true,reads=0,gate=null
  const sessionQuery={
    async listSessions(signal){signal?.throwIfAborted();return exists?[{header:source.session,live:false,persisted:true,formatStatus:'current'}]:[]},
    async readSession(){reads++;if(gate)await gate;return structuredClone(source)},
  }
  const sessionPersistence={async list(){return exists?[{header:source.session,revision:'opaque',location:{kind:'jsonl',path:log}}]:[]}}
  const options={dir:join(dir,'cache'),sessionQuery,sessionPersistence,sessions:{get:()=>undefined}}
  return {dir,log,source,options,create:()=>mod.createUsageStore(options),reads:()=>reads,delete:()=>{exists=false},undelete:()=>{exists=true},gate:p=>{gate=p}}
}
test('大量冷会话只有固定两次持久层列表，未变化时不再读取日志', async t => {
  const size = 360
  const { options, source } = await setup(t)
  const snapshots = Array.from({ length: size }, (_, i) => ({
    header: { ...source.session, id: 'cold-' + i }, revision: 'first', formatStatus: 'current',
  }))
  let lists = 0, reads = 0, released = 0
  const persistence = { async list() { lists++; return snapshots } }
  const query = {
    async listSessions() {
      return (await persistence.list()).map(({ header, formatStatus }) => ({ header, formatStatus, live: false, persisted: true }))
    },
    async readSession(id) {
      const { header } = (await persistence.list()).find(item => item.header.id === id)
      reads++
      return { ...source, session: header }
    },
    async observeSession(id, { projectionMode, signal }) {
      assert.equal(projectionMode, 'none')
      signal.throwIfAborted()
      const { header, revision } = snapshots[Number(id.slice(5))]
      const { events, inheritedEventCount } = source
      return {
        source: 'prepared', header, revision, cursor: events.length - 1, inheritedEventCount,
        data: { async readEvents(from, end) {
          assert.deepEqual([from, end], [0, events.length])
          reads++
          return events.slice(from, end)
        } },
        [Symbol.dispose]() { released++ },
      }
    },
  }
  const store = mod.createUsageStore({ ...options, sessionQuery: query, sessionPersistence: persistence })
  const counts = async label => {
    lists = reads = released = 0
    const digests = await store.refresh()
    t.diagnostic(`${size} 会话，${label}：持久层列表 ${lists}，读日志 ${reads}，释放观察 ${released}`)
    assert.equal(digests.length, size)
    assert.equal(digests.every(d => d.rows.length === 4), true)
    return [lists, reads, released]
  }
  const cold = await counts('首次')
  const warm = await counts('未变化')
  snapshots[1].revision = 'changed'
  const changed = await counts('一份变化')
  assert.deepEqual(cold, [2, size, size])
  assert.deepEqual(warm, [2, 0, 0])
  assert.deepEqual(changed, [2, 1, 1])
})

test('定点观察只读截止位置，读取失败和取消都释放观察', async t => {
  const s = await setup(t)
  const controller = new AbortController()
  let mode = 'ok', released = 0
  const live = { seq: 15 }
  s.options.sessions = { get: () => live }
  s.options.logger = { warn() {} }
  s.options.sessionQuery.observeSession = async () => {
    const { events, inheritedEventCount, session: header } = s.source
    return { header, inheritedEventCount, source: 'live', cursor: events.length - 1,
      data: { async readEvents(from, to) {
        if (mode === 'error') throw new Error('read failed')
        if (mode === 'abort') controller.abort()
        return [...events, events.find(e => e.type === 'assistant/message')].slice(from, to)
      } },
      [Symbol.dispose]() { released++ } }
  }
  const store = s.create()
  assert.equal((await store.refresh())[0].rows.length, 4)
  assert.equal(released, 1)
  mode = 'error'
  live.seq++
  assert.equal((await store.refresh())[0].rows.length, 4)
  assert.equal(store.unreadable(), 1)
  assert.equal(released, 2)
  mode = 'abort'
  await assert.rejects(store.refresh(controller.signal), { name: 'AbortError' })
  mode = 'ok'
  await store.refresh()
  assert.equal(released, 4)
  assert.equal(store.unreadable(), 0)
})

test('只有持久层没有 sessionData 时仍可经会话查询服务读旧日志', async t => {
  const s = await setup(t)
  s.options.hasSessionData = () => false
  s.options.sessionQuery.observeSession = async () => { throw new Error('no sessionData') }
  assert.equal((await s.create().refresh())[0].rows.length, 4)
  assert.equal(s.reads(), 1)
})

test('第二次和重新创建 store 不重读未变日志；文件变更才重读',async t=>{
  const s=await setup(t), store=s.create()
  const first=await store.refresh()
  assert.equal(first[0].rows.length,4)
  await store.refresh();assert.equal(s.reads(),1)
  await s.create().refresh();assert.equal(s.reads(),1)
  await writeFile(s.log,'changed synthetic log')
  await store.refresh();assert.equal(s.reads(),2)
})
test('旧键只使仍有日志的摘要重算一次，已删除会话继续保留数字', async t => {
  for (const deleted of [false, true]) {
    const s = await setup(t)
    await s.create().refresh()
    const path = join(s.options.dir, (await readdir(s.options.dir))[0])
    const entry = JSON.parse(await readFile(path, 'utf8'))
    const info = await stat(s.log, { bigint: true })
    const old = ['tool-result-once', s.log, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs]
    entry.key = createHash('sha256').update(old.join(':')).digest('hex')
    entry.digest.rows[1].comp.msg = 12345
    await writeFile(path, JSON.stringify(entry))
    if (deleted) s.delete()
    for (let pass = 0; pass < 2; pass++) {
      const [digest] = await s.create().refresh()
      assert.equal(digest.deleted, deleted)
      assert.equal(digest.rows[1].comp.msg === 12345, deleted)
      assert.equal(s.reads(), deleted ? 1 : 2)
    }
  }
})
test('损坏、格式版本不同和结构无效的摘要会重算',async t=>{
  const s=await setup(t)
  await s.create().refresh()
  const path=join(s.options.dir,(await readdir(s.options.dir)).find(f=>f.endsWith('.json')))
  for(const text of ['{','{"version":999}',JSON.stringify({version:1,digest:{rows:[]}})]){
    await writeFile(path,text)
    const rows=await s.create().refresh()
    assert.equal(rows[0].rows.length,4)
  }
  assert.equal(s.reads(),4)
})
test('会话删除保留累计数、不留标题，持久保存 deleted 标记',async t=>{
  const s=await setup(t),store=s.create()
  const before=await store.refresh();s.delete()
  const after=await store.refresh()
  assert.deepEqual(after[0].rows,before[0].rows)
  assert.equal(after[0].deleted,true)
  assert.equal((await s.create().refresh())[0].deleted,true)
  assert.equal(before[0].session.title,'测试 (2)')
  assert.equal(after[0].session.title,null)
  const name=(await readdir(s.options.dir)).find(f=>f.endsWith('.json'))
  assert.doesNotMatch(await readFile(join(s.options.dir,name),'utf8'),/测试 \(2\)/)
})
test('并发刷新共用一次读取，一个请求取消不影响另一个',async t=>{
  const s=await setup(t),store=s.create()
  let release;s.gate(new Promise(r=>{release=r}))
  const controller=new AbortController()
  const a=store.refresh(controller.signal),b=store.refresh()
  controller.abort();await assert.rejects(a,{name:'AbortError'})
  release();assert.equal((await b)[0].rows.length,4);assert.equal(s.reads(),1)
})
test('全部请求取消后不提交迟到的读取，下次刷新能重试',async t=>{
  const s=await setup(t),store=s.create()
  let release;s.gate(new Promise(r=>{release=r}))
  const c=new AbortController(),p=store.refresh(c.signal)
  while(!s.reads()) await new Promise(r=>setImmediate(r))
  c.abort();await assert.rejects(p,{name:'AbortError'});release()
  s.gate(null)
  assert.equal((await store.refresh())[0].rows.length,4)
  assert.equal(s.reads(),2)
  const c2=new AbortController();c2.abort()
  await assert.rejects(store.refresh(c2.signal),{name:'AbortError'})
})
test('活会话边读边增长：本次为固定观察，下次序号变化后更新',async t=>{
  const s=await setup(t), live={seq:24}
  s.options.sessions={get:()=>live}
  s.options.sessionQuery.listSessions=async()=>[{header:s.source.session,live:true,persisted:true}]
  const original=s.options.sessionQuery.readSession
  s.options.sessionQuery.readSession=async()=>{const snap=await original();live.seq++;return snap}
  const store=s.create()
  assert.equal((await store.refresh())[0].rows.length,4)
  await store.refresh();assert.equal(s.reads(),2)
})
test('结构损坏的各类记录被丢弃重算，不把实例锁死',async t=>{
  const s=await setup(t)
  await s.create().refresh()
  const path=join(s.options.dir,(await readdir(s.options.dir)).find(f=>f.endsWith('.json')))
  const original=JSON.parse(await readFile(path,'utf8'))
  for(const key of ['rows','tools','retryLog','turnEnds']){
    const broken=structuredClone(original);broken.digest[key]=[null]
    await writeFile(path,JSON.stringify(broken))
    const store=s.create()
    assert.equal((await store.refresh())[0].rows.length,4)
    assert.equal((await store.refresh())[0].rows.length,4)
  }
  const broken=structuredClone(original);broken.digest.rows[1].comp.sys='bad'
  await writeFile(path,JSON.stringify(broken))
  assert.equal((await s.create().refresh())[0].rows.length,4)
  assert.equal(s.reads(),6)
})
test('取消后的刷新完成清理前不启动另一轮，旧写入不能追过新写入',async t=>{
  const s=await setup(t),store=s.create()
  let release;s.gate(new Promise(r=>{release=r}))
  const controller=new AbortController(),old=store.refresh(controller.signal)
  while(!s.reads())await new Promise(r=>setImmediate(r))
  controller.abort();await assert.rejects(old,{name:'AbortError'})
  s.gate(null)
  const next=store.refresh()
  try {
    await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r))
    assert.equal(s.reads(),1)
  }finally{release();await next}
  assert.equal(s.reads(),2)
})
test('一个会话读取失败不影响其他会话：留着上次的摘要、报告数量，恢复后更新',async t=>{
  const s=await setup(t), store=s.create(), warnings=[]
  s.options.logger={warn:m=>warnings.push(m)}
  const quiet=s.create()
  await store.refresh()
  await writeFile(s.log,'changed synthetic log')
  const original=s.options.sessionQuery.readSession
  s.options.sessionQuery.readSession=async()=>{throw new Error('broken log')}
  const kept=await quiet.refresh()
  assert.equal(kept[0].rows.length,4,'上次的摘要还在')
  assert.equal(quiet.unreadable(),1)
  assert.match(warnings.join(),/broken log/)
  s.options.sessionQuery.readSession=original
  assert.equal((await quiet.refresh())[0].rows.length,4)
  assert.equal(quiet.unreadable(),0)
})
test('从没读成功过的会话只计数，不让整次刷新失败',async t=>{
  const s=await setup(t)
  s.options.logger={warn(){}}
  s.options.sessionQuery.readSession=async()=>{throw new Error('broken log')}
  const store=s.create()
  assert.deepEqual(await store.refresh(),[])
  assert.equal(store.unreadable(),1)
})
test('被删除的会话重新出现时重读，标题回来',async t=>{
  const s=await setup(t), store=s.create()
  await store.refresh();s.delete()
  await store.refresh();s.undelete()
  const back=await store.refresh()
  assert.equal(back[0].deleted,false)
  assert.equal(back[0].session.title,'测试 (2)')
  assert.equal(s.reads(),2)
})
test('请求行的 added 只收正整数，写坏了重算；格式版本 1–3 的旧摘要也重算',async t=>{
  const s=await setup(t)
  await s.create().refresh()
  const path=join(s.options.dir,(await readdir(s.options.dir)).find(f=>f.endsWith('.json')))
  const entry=JSON.parse(await readFile(path,'utf8'))
  assert.equal(entry.version,DIGEST_VERSION)
  const write=change=>{const copy=structuredClone(entry);change(copy);return writeFile(path,JSON.stringify(copy))}
  await write(e=>{e.digest.rows[1].added=2})
  assert.equal((await s.create().refresh())[0].rows[1].added,2)
  assert.equal(s.reads(),1,'合法的 added 照常用缓存')
  for(const bad of [0,-1,1.5,'2',null,['schedule_list']]){
    await write(e=>{e.digest.rows[1].added=bad})
    await s.create().refresh()
  }
  assert.equal(s.reads(),7)
  for(const version of [1,2,3]){
    await write(e=>{e.version=version})
    await s.create().refresh()
  }
  assert.equal(s.reads(),10)
})
test('旧版已删除摘要按会话哈希验证后保留共有用量，不推断新增工具数', async t => {
  const s = await setup(t)
  const store = s.create()
  await store.refresh()
  s.delete()
  const [deleted] = await store.refresh()
  const [name] = await readdir(s.options.dir)
  const path = join(s.options.dir, name)
  const previous = JSON.parse(await readFile(path, 'utf8'))
  previous.version = 1
  for (const row of previous.digest.rows) delete row.added
  await writeFile(path, JSON.stringify(previous))
  await writeFile(join(s.options.dir, '0'.repeat(64) + '.json'), JSON.stringify(previous))
  const rows = await mod.readDigestRows(s.options.dir)
  assert.equal(rows.length, deleted.rows.length)
  const migrated = await s.create().refresh()
  assert.equal(migrated.length, 1)
  assert.equal(migrated[0].session.title, null)
  assert.deepEqual(migrated[0].rows.map(r => r.input), deleted.rows.map(r => r.input))
  assert.equal(migrated[0].addedUnknown, true)
  assert.equal((await s.create().refresh())[0].addedUnknown, true)
  assert.equal(s.reads(), 1)
})

test('升级前才删除的会话仍保留旧摘要的用量并清标题', async t => {
  const s = await setup(t)
  const [before] = await s.create().refresh()
  const path = join(s.options.dir, (await readdir(s.options.dir))[0])
  const entry = JSON.parse(await readFile(path, 'utf8'))
  entry.version = 3
  await writeFile(path, JSON.stringify(entry))
  s.delete()
  const [after] = await s.create().refresh()
  assert.equal(after?.deleted, true)
  assert.equal(after.session.title, null)
  assert.equal(after.addedUnknown, true)
  assert.deepEqual(after.rows.map(r => r.input), before.rows.map(r => r.input))
  assert.equal(JSON.parse(await readFile(path, 'utf8')).digest.session.title, null)
})

test('A08 时间戳超出日期范围时保留该会话的有效记录，重启后仍报告损坏', async t => {
  const s = await setup(t)
  for (const type of ['assistant/attempt', 'tool/result', 'llm/retry', 'turn/end']) {
    s.source.events.find(event => event.type === type).time = 9e15
  }
  for (let run = 0; run < 2; run++) {
    const store = s.create(), [digest] = await store.refresh()
    assert.deepEqual([digest.rows.length, digest.tools.length, digest.retryLog.length, digest.turnEnds.length], [3, 0, 0, 1])
    assert.equal(store.unreadable(), 1)
  }
  s.source.events = fixture().events
  await writeFile(s.log, 'repaired')
  const store = s.create()
  assert.equal((await store.refresh())[0].rows.length, 4)
  assert.equal(store.unreadable(), 0)
})

test('A09 请求计数必须为非负安全整数，坏请求不污染其余行', async t => {
  const s = await setup(t)
  const event = s.source.events.find(e => e.type === 'assistant/message' && e.data.turn === 3)
  for (const bad of [-1, '10', 2.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    event.data.usage = { inputTokens: bad, outputTokens: 1 }
    await writeFile(s.log, 'bad input ' + bad)
    const store = s.create(), [digest] = await store.refresh()
    assert.deepEqual(digest.rows.map(row => row.input), [0, 20, 7])
    assert.equal(store.unreadable(), 1)
  }
})

test('A08、A09 旧缓存里损坏的时间和计数不能绕过校验', async t => {
  const s = await setup(t)
  const [good] = await s.create().refresh()
  const path = join(s.options.dir, (await readdir(s.options.dir))[0])
  const entry = JSON.parse(await readFile(path, 'utf8'))
  for (const [kind, key, value] of [['rows', 't', 9e15], ['retryLog', 't', 9e15], ['turnEnds', 't', 9e15],
    ['tools', 't', 9e15], ['tools', 'tok', -1], ['rows', 'rd', -2], ['rows', 'out', 2.2], ['rows', 'input', '3']]) {
    const broken = structuredClone(entry)
    broken.digest[kind][0][key] = value
    await writeFile(path, JSON.stringify(broken))
    assert.deepEqual(await mod.readDigestRows(s.options.dir), [], kind + '.' + key)
    assert.deepEqual(await s.create().refresh(), [good])
  }
})

test('A15 旧版在册摘要补工作区标识，旧版已删除摘要保留用量和新增工具数', async t => {
  for (const deleted of [false, true]) {
    const s = await setup(t), store = s.create()
    await store.refresh()
    const path = join(s.options.dir, (await readdir(s.options.dir))[0])
    const previous = JSON.parse(await readFile(path, 'utf8'))
    previous.version = 4
    delete previous.digest.session.wsKey
    previous.digest.session.ws = 'legacy'
    previous.digest.rows[1].added = 5
    await writeFile(path, JSON.stringify(previous))
    if (deleted) s.delete()
    const [digest] = await s.create().refresh()
    assert.equal(digest.deleted, deleted)
    if (deleted) {
      assert.equal(digest.session.title, null)
      assert.equal(digest.rows[1].added, 5)
      assert.deepEqual(await mod.readDigestRows(s.options.dir), digest.rows)
    } else {
      assert.equal(digest.rows[1].added, undefined)
      assert.equal(digest.session.ws, 'workspace')
    }
  }
})

/** 一个进行中的会话：事件只增不改，记下每次读取的区间。 */
async function liveSession(t) {
  const s = await setup(t), { events, session: header, inheritedEventCount } = s.source, live = { seq: 0 }, reads = []
  const state = { events, end: 0, header }
  s.options.sessions = { get: () => live }
  s.options.sessionQuery.listSessions = async () => [{ header, live: true, persisted: true }]
  s.options.sessionQuery.observeSession = async () => ({
    header: state.header, inheritedEventCount, cursor: state.end - 1, [Symbol.dispose]() {},
    data: { async readEvents(from, to) { reads.push([from, to]); await state.gate?.(); return state.events.slice(from, to) } },
  })
  const grow = end => { state.end = live.seq = end }
  const full = () => ({ ...digestSession({ session: state.header, inheritedEventCount, events: state.events.slice(0, state.end) }), deleted: false })
  return { s, store: s.create(), state, reads, grow, full, events }
}

test('进行中的会话只处理新增的事件，结果与从头处理相同；日志或会话头换了就从头处理', async t => {
  const { store, state, reads, grow, full, events } = await liveSession(t)
  const refresh = async () => { reads.length = 0; const [digest] = await store.refresh(); assert.deepEqual(digest, full()); return reads.at(-1) }
  grow(12)
  assert.deepEqual(await refresh(), [0, 12])
  const [first] = await store.refresh(), kept = structuredClone(first)
  for (const end of [13, 20, events.length]) {
    const before = state.end
    grow(end)
    // 从上次的最后一条读起，用来确认仍是同一份日志。
    assert.deepEqual(await refresh(), [before - 1, end])
  }
  assert.deepEqual(first, kept, '之前返回的摘要不随后面的事件改变')
  state.events = structuredClone(events)
  state.events.push({ ...events.at(-1), seq: events.length, type: 'turn/start' })
  grow(events.length + 1)
  assert.deepEqual(await refresh(), [0, events.length + 1])
  state.header = { ...state.header, cwd: '/example/moved' }
  state.events.push({ ...events.at(-1), seq: events.length + 1, type: 'turn/start' })
  grow(events.length + 2)
  assert.deepEqual(await refresh(), [0, events.length + 2])
})

test('处理新增事件时读取失败或取消，之后的结果仍与从头处理相同', async t => {
  const { s, store, state, grow, full, events } = await liveSession(t)
  s.options.logger = { warn() {} }
  const quiet = s.create()
  grow(13)
  await quiet.refresh()
  grow(15)
  state.gate = () => { throw new Error('read failed') }
  assert.equal((await quiet.refresh())[0].rows.length, 2, '失败时保留上次的摘要')
  const controller = new AbortController()
  state.gate = () => controller.abort()
  await assert.rejects(quiet.refresh(controller.signal), { name: 'AbortError' })
  state.gate = undefined
  assert.deepEqual((await quiet.refresh())[0], full())
  // 送入中途抛错的事件会留下处理了一半的状态，不能接着用。
  const bad = { ...events[18], get type() { throw new Error('broken event') } }
  state.events = [...events.slice(0, 18), bad, ...events.slice(19)]
  grow(20)
  await quiet.refresh()
  assert.equal(quiet.unreadable(), 1)
  state.events = events
  grow(events.length)
  assert.deepEqual((await quiet.refresh())[0], full())
  assert.equal(quiet.unreadable(), 0)
})

test('会话多于一批时，摘要按会话列表的先后返回，重启后按文件名的先后返回', async t => {
  const s = await setup(t), ids = Array.from({ length: 150 }, (_, i) => `s${(i * 37) % 150}`)
  const header = id => ({ ...s.source.session, id })
  s.options.sessionQuery = {
    listSessions: async () => ids.map(id => ({ header: header(id), formatStatus: 'current' })),
    readSession: async id => ({ ...s.source, session: header(id) }),
  }
  s.options.sessionPersistence = { list: async () => ids.map(id => ({ header: header(id), revision: '1', location: { kind: 'jsonl', path: s.log } })) }
  const order = digests => digests.map(d => d.session.s)
  assert.deepEqual(order(await s.create().refresh()), ids)
  const byFile = [...ids].sort((a, b) => { const [x, y] = [a, b].map(id => createHash('sha256').update(id).digest('hex')); return x < y ? -1 : 1 })
  const names = (await readdir(s.options.dir)).map(name => name.slice(0, 64))
  const expected = names.map(name => ids.find(id => createHash('sha256').update(id).digest('hex') === name))
  assert.deepEqual([...expected].sort(), [...byFile].sort())
  assert.deepEqual(order(await s.create().refresh()), expected)
})
