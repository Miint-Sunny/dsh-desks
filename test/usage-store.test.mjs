import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, writeFile, rm } from 'node:fs/promises'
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
  const options={dir:join(dir,'cache'),sessionQuery,sessionPersistence,sessions:{get:()=>undefined},digest:digestSession}
  return {dir,log,source,options,create:()=>mod.createUsageStore(options),reads:()=>reads,delete:()=>{exists=false},undelete:()=>{exists=true},gate:p=>{gate=p}}
}
test('第二次和重新创建 store 不重读未变日志；文件变更才重读',async t=>{
  const s=await setup(t), store=s.create()
  const first=await store.refresh()
  assert.equal(first[0].rows.length,4)
  await store.refresh();assert.equal(s.reads(),1)
  await s.create().refresh();assert.equal(s.reads(),1)
  await writeFile(s.log,'changed synthetic log')
  await store.refresh();assert.equal(s.reads(),2)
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
test('feat#273 请求行的 added 只收正整数，写坏了重算；格式版本 1–3 的旧摘要也重算',async t=>{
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
test('refreshOne：活会话定向刷新不枚举全库，删除的会话仍保存 deleted 并清标题',async t=>{
  const s=await setup(t), id=s.source.session.id
  let live={seq:1}, lists=0
  const origList=s.options.sessionQuery.listSessions
  s.options.sessionQuery.listSessions=async signal=>{lists++;return origList(signal)}
  s.options.sessions={get:sid=>sid===id?live:undefined}
  const store=s.create()
  const first=await store.refreshOne(id)
  assert.equal(first.rows.length,4); assert.equal(lists,0); assert.equal(s.reads(),1)
  assert.equal((await store.refreshOne(id)).rows.length,4); assert.equal(s.reads(),1,'活会话序号未变不重读')
  live.seq++
  assert.equal((await store.refreshOne(id)).rows.length,4); assert.equal(s.reads(),2); assert.equal(lists,0)
  live=undefined; s.delete()
  const gone=await store.refreshOne(id)
  assert.equal(gone.deleted,true); assert.equal(gone.session.title,null)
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

/** 一定时间内落定才算返回；互相等待的 Promise 不会落定。 */
const settles = (promise, ms = 1000) => Promise.race([promise.then(() => true, () => false), new Promise(r => setTimeout(() => r(false), ms))])

test('审-1 全库刷新和单会话刷新同一轮发起时两个都返回，不互相等', async t => {
  for (const order of ['全库先', '单会话先']) {
    const s = await setup(t), id = s.source.session.id, store = s.create()
    const calls = order === '全库先' ? [store.refresh(), store.refreshOne(id)] : [store.refreshOne(id), store.refresh()]
    assert.equal(await settles(Promise.all(calls)), true, order)
    const [full, one] = order === '全库先' ? calls : [calls[1], calls[0]]
    assert.equal((await full)[0].rows.length, 4, order)
    assert.equal((await one).rows.length, 4, order)
    assert.equal(s.reads(), 1, order + '：后登记的一边取先登记的写好的摘要，不多读')
  }
})

test('审-1 全库和单会话刷新共用取消信号被取消后，新的全库刷新照常返回', async t => {
  const s = await setup(t), id = s.source.session.id, store = s.create()
  const c = new AbortController(), hung = [store.refresh(c.signal), store.refreshOne(id, c.signal)]
  c.abort()
  await assert.rejects(hung[0], { name: 'AbortError' })
  await assert.rejects(hung[1], { name: 'AbortError' })
  assert.equal(await settles(store.refresh()), true)
  assert.equal((await store.refresh())[0].rows.length, 4)
})

test('审-1 只等先登记的一边：全库等在途的单会话写完再枚举，单会话等在途的全库结束再取', async t => {
  {
    const s = await setup(t), id = s.source.session.id, live = { seq: 1 }, lists = []
    const list = s.options.sessionQuery.listSessions
    s.options.sessionQuery.listSessions = async signal => { lists.push(1); return list(signal) }
    s.options.sessions = { get: sid => sid === id ? live : undefined }
    let release; s.gate(new Promise(r => { release = r }))
    const store = s.create(), one = store.refreshOne(id)
    while (!s.reads()) await new Promise(r => setImmediate(r))
    const full = store.refresh()
    await new Promise(r => setTimeout(r, 20))
    assert.deepEqual(lists, [], '全库不等单会话收尾就枚举，会并发写同一个摘要文件')
    release(); s.gate(null)
    assert.equal((await one).rows.length, 4)
    assert.equal((await full)[0].rows.length, 4)
  }
  {
    const s = await setup(t), id = s.source.session.id
    let release; s.gate(new Promise(r => { release = r }))
    const store = s.create(), full = store.refresh()
    while (!s.reads()) await new Promise(r => setImmediate(r))
    const one = store.refreshOne(id)
    await new Promise(r => setTimeout(r, 20))
    assert.equal(s.reads(), 1, '单会话不等全库结束')
    release(); s.gate(null)
    assert.equal((await full)[0].rows.length, 4)
    assert.equal((await one).rows.length, 4)
    assert.equal(s.reads(), 1)
  }
})

test('FW1-37 旧摘要在升级前才删除，定向和全量刷新均保留用量并清标题', async t => {
  for (const single of [true, false]) {
    const s = await setup(t)
    const [before] = await s.create().refresh()
    const path = join(s.options.dir, (await readdir(s.options.dir))[0])
    const entry = JSON.parse(await readFile(path, 'utf8'))
    entry.version = 3
    await writeFile(path, JSON.stringify(entry))
    s.delete()
    const after = single ? await s.create().refreshOne(s.source.session.id) : (await s.create().refresh())[0]
    assert.equal(after?.deleted, true)
    assert.equal(after.session.title, null)
    assert.equal(after.addedUnknown, true)
    assert.deepEqual(after.rows.map(r => r.input), before.rows.map(r => r.input))
    assert.equal(JSON.parse(await readFile(path, 'utf8')).digest.session.title, null)
  }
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
