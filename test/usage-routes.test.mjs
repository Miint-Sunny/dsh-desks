import test from 'node:test'
import assert from 'node:assert/strict'
import fs, { existsSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fixture } from './fixtures/usage/events.mjs'
import { digestSession } from '../lib/usage-digest.js'
import { parseUsageConfig } from '../lib/usage-config.js'
import { readActiveCapabilities } from '../lib/model-settings/capabilities-store.js'
import { usageLocalDay, usageRmbSet, usageRmbToday } from '../src/client/usage-model.js'
const overview=await import('../lib/usage-overview.js').catch(e=>{if(e.code!=='ERR_MODULE_NOT_FOUND')throw e;return {}})
const routes=await import('../lib/usage.js').catch(e=>{if(e.code!=='ERR_MODULE_NOT_FOUND')throw e;return {}})
const config=parseUsageConfig({timeZone:'Asia/Singapore'}),now=Date.parse('2026-11-06T02:00:00Z')
function finite(value) {
  if(typeof value==='number')assert.ok(Number.isFinite(value))
  else if(value&&typeof value==='object')for(const child of Object.values(value))finite(child)
}
test('新安装、今天无请求、短基线都有可序列化的完整概览',()=>{
  assert.equal(typeof overview.buildOverview,'function')
  const empty=overview.buildOverview([],config,{now})
  finite(empty);assert.equal(empty.life.tokens,0);assert.equal(empty.life.peakTokens,0)
  assert.equal(empty.todayInfo.topTitle,null);assert.equal(empty.vitals[0].m,null)
  assert.equal(empty.vitals[0].anomaly,false)
  assert.deepEqual(empty.recentHours,{});assert.equal(empty.last30.length,30)
  assert.equal('quota' in empty,false);assert.equal('byPreset' in empty,false)
  const d={...digestSession(fixture()),deleted:true}
  const today=overview.buildOverview([d],config,{now})
  finite(today);assert.equal(today.life.tokens,154);assert.equal(today.T.n,4)
  assert.equal(today.life.retries,1);assert.equal(today.life.tools,1)
  assert.equal(today.topSes[0].title,'测试 (2)');assert.equal(today.topSes[0].deleted,true)
  assert.equal(today.todayInfo.topTitle.title,'测试');assert.equal(today.todayInfo.topTitle.share,1)
  assert.deepEqual(today.priceMissing,['unknown-model'])
  assert.deepEqual(today.todayInfo.priceMissing,['unknown-model'])
  assert.equal(today.vitals[0].n,0)
  const tomorrow=overview.buildOverview([d],config,{now:now+86400e3})
  finite(tomorrow);assert.equal(tomorrow.todayInfo.reqs,0);assert.equal(tomorrow.todayInfo.topTitle,null)
  assert.deepEqual(tomorrow.priceMissing,['unknown-model']);assert.deepEqual(tomorrow.todayInfo.priceMissing,[],'今天没用过没价格的模型')
  assert.equal(tomorrow.vitals[0].n,1)
  for(const g of today.gaps)assert.deepEqual(Object.keys(g),['fromSeconds','toSeconds','n','p50'])
})
test('范围切换和余额对账过滤提供方及起点，改价格不改摘要',()=>{
  assert.equal(typeof overview.buildCost,'function')
  const a={...digestSession(fixture()),deleted:false},b=structuredClone(a)
  b.session={...b.session,s:'other',preset:'standard',title:'测试 (7)'}
  for(const key of ['rows','tools','retryLog','turnEnds']) b[key]=b[key].map(r=>({...r,s:'other',preset:'standard'}))
  const all=overview.buildOverview([a,b],config,{now})
  const whale=overview.buildOverview([a,b],config,{now,group:'whale'})
  const other=overview.buildOverview([a,b],config,{now,group:'other'})
  assert.equal(all.life.tokens,308);assert.equal(whale.life.tokens,154);assert.equal(other.life.tokens,154)
  assert.equal(all.todayInfo.topTitle.share,1)
  assert.deepEqual(all.groupsAvailable.map(x=>[x.id,x.sessions]),[['all',2],['whale',1],['other',1]])
  assert.equal(overview.buildCost([a],config,{providers:['opencode-go'],since:0}).n,3)
  assert.deepEqual(overview.buildCost([a],config,{providers:['opencode-go'],since:now+1}),{money:{},n:0})
})
test('MAD 为零时 Token 增加也不标异常，未达请求下限的比例不造基线',()=>{
  assert.equal(typeof overview.buildOverview,'function')
  const d={...digestSession(fixture()),deleted:false}
  const prior={...d.rows.find(r=>r.kind==='main'),input:0,rd:0,out:0,wr:0,prompt:0}
  for(let day=1;day<=5;day++)d.rows.push({...prior,t:now-day*86400e3})
  const out=overview.buildOverview([d],config,{now})
  const token=out.vitals.find(v=>v.key==='token')
  assert.deepEqual([token.n,token.m,token.s,token.z,token.anomaly],[5,0,0,null,false])
  assert.equal(out.vitals.find(v=>v.key==='hit').n,0)
})
test('路由参数错误为 400 代码；不读数据；正确路由响应字段可用',async()=>{
  assert.equal(typeof routes.applyUsageRoutes,'function')
  const registered=[],scope={connection:{fetch:{register:r=>{registered.push(r);return()=>registered.splice(registered.indexOf(r),1)}}}}
  let reads=0
  const dispose=routes.applyUsageRoutes(scope,{store:{async refresh(){reads++;return[]},unreadable:()=>2},getConfig:()=>config,now:()=>now})
  const [main,cost]=registered
  assert.equal(main.path,'/api/dsh-workbench.usage.overview')
  assert.deepEqual(main.methods,['GET'])
  // 连接层只接受声明了 requestBody 的路由，没写时真实请求答 400。
  for(const route of registered)assert.equal(route.requestBody,'buffered')
  for(const query of ['group=no','group=all&group=other','extra=1']){
    const r=await main.fetch(new Request(`http://localhost${main.path}?${query}`))
    assert.equal(r.status,400);assert.deepEqual(Object.keys(await r.json()),['error'])
  }
  for(const query of ['','providers=a&since=-1','providers=a&since=NaN','providers=a,,b&since=0','providers=a&since=1.5','providers=a&since=0&since=1']) assert.equal((await cost.fetch(new Request(`http://localhost${cost.path}?${query}`))).status,400)
  assert.equal(reads,0)
  const body=await (await main.fetch(new Request(`http://localhost${main.path}`))).json()
  assert.ok(body.life);finite(body)
  assert.equal(body.unreadable,2)
  assert.deepEqual(await (await cost.fetch(new Request(`http://localhost${cost.path}?providers=a,b&since=0`))).json(),{money:{},n:0})
  dispose();assert.equal(registered.length,0)
})
test('配置损坏在行启动时拒绝，读取错误不把路径带到响应',async t=>{
  assert.equal(typeof routes.apply,'function')
  const dir=await mkdtemp(join(tmpdir(),'usage-route-'));t.after(()=>rm(dir,{recursive:true,force:true}))
  await writeFile(join(dir,'usage.json'),'{')
  assert.throws(()=>routes.apply({},{dir}),SyntaxError)
  const registrations=[],scope={connection:{fetch:{register:r=>{registrations.push(r);return()=>{}}}}}
  routes.applyUsageRoutes(scope,{store:{async refresh(){throw new Error('/private/secret')}},getConfig:()=>config,now:()=>now})
  const response=await registrations[0].fetch(new Request('http://localhost/api/dsh-workbench.usage.overview'))
  assert.equal(response.status,500)
  assert.deepEqual(await response.json(),{error:{code:'usage-read-failed'}})
})
test('双周比较独立于近 N 天展示范围',()=>{
  const d={...digestSession(fixture()),deleted:false}
  for(const key of ['rows','tools','retryLog','turnEnds'])d[key]=d[key].map(r=>({...r,t:r.t-8*86400e3}))
  const out=overview.buildOverview([d],{...config,recentDays:7},{now})
  assert.equal(out.T.n,0)
  assert.equal(out.cmp.find(r=>r.label==='requests').a,2)
  assert.ok(Object.values(out.cmp[0].a).some(v => v > 0),'上周的费用在 cmp 里，各币种自己的数')
})
test('用量路由读取 model-capabilities.json 单缓存中的最新价格，且旧价目表和独立脚本已删除', async t => {
  assert.equal(existsSync(new URL('../lib/usage-prices-generated.js', import.meta.url)), false, '旧价目表应已删除')
  assert.equal(existsSync(new URL('../scripts/model-prices.mjs', import.meta.url)), false, '旧价格生成脚本应已删除')

  const dir = await mkdtemp(join(tmpdir(), 'usage-live-cap-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const digest = {
    session: { s: 'S-live', title: 'Live', ws: '/tmp', preset: 'standard' },
    deleted: false,
    rows: [{ s: 'S-live', t: now, m: 'brand-new-live-model', p: 'custom-prov', input: 1e6, rd: 0, wr: 0, out: 1e6, prompt: 1e6, ttft: 500, dur: 1000, dec: 500, kind: 'main', turn: 1 }],
    tools: [], retryLog: [], turnEnds: [],
  }
  const registered = []
  const scope = { connection: { fetch: { register: r => { registered.push(r); return () => {} } } } }
  routes.applyUsageRoutes(scope, {
    store: { async refresh() { return [digest] }, unreadable: () => 0 },
    getConfig: () => parseUsageConfig({ timeZone: 'UTC' }),
    getCapabilities: () => readActiveCapabilities(dir),
    now: () => now,
  })
  const overviewRoute = registered.find(r => r.path === '/api/dsh-workbench.usage.overview')
  const costRoute = registered.find(r => r.path === '/api/dsh-workbench.usage.cost')

  // 无缓存时 brand-new-live-model 未计价。
  const beforeOverview = await (await overviewRoute.fetch(new Request('http://localhost/api/dsh-workbench.usage.overview'))).json()
  assert.deepEqual(beforeOverview.priceMissing, ['brand-new-live-model'])
  assert.deepEqual(beforeOverview.life.money, {})

  // 模拟「更新能力数据」写入单缓存 model-capabilities.json，用量路由立即读到新价格。
  await writeFile(join(dir, 'model-capabilities.json'), JSON.stringify({
    generated: '2099-01-01T00:00:00.000Z',
    source: 'live',
    modelsDev: {
      source: 'https://models.dev/api.json',
      models: {
        'brand-new-live-model': {
          contextWindow: 500000,
          input: ['text'],
          price: { cur: 'USD', rates: [2, 0.2, 8], from: 'openai' },
        },
      },
    },
    openRouter: { source: 'https://openrouter.ai/api/v1/models', models: {} },
    endpoints: { source: 'https://models.dev/api.json', narrowed: {} },
  }))

  const afterOverview = await (await overviewRoute.fetch(new Request('http://localhost/api/dsh-workbench.usage.overview'))).json()
  assert.deepEqual(afterOverview.priceMissing, [])
  assert.deepEqual(afterOverview.life.money, { USD: 10 }, '美元价就是美元数')
  const afterCost = await (await costRoute.fetch(new Request('http://localhost/api/dsh-workbench.usage.cost?providers=custom-prov&since=0'))).json()
  assert.deepEqual(afterCost.money, { USD: 10 })
})

test('汇率路由随用量路由一起注册、一起注销；注册和读概览时不出网，只有页面要汇率才取', async t => {
  const registered=[],scope={connection:{fetch:{register:r=>{registered.push(r);return()=>registered.splice(registered.indexOf(r),1)}}}}
  const dir=await mkdtemp(join(tmpdir(),'dwb-rate-route-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  let out=0
  const fetchImpl=async()=>{out++;return new Response(JSON.stringify({date:'2026-11-05',base:'USD',quote:'CNY',rate:6.6744}),{status:200,headers:{'content-type':'application/json'}})}
  const dispose=routes.applyUsageRoutes(scope,{dir,store:{async refresh(){return[]},unreadable:()=>0},getConfig:()=>config,now:()=>now,fetchImpl})
  assert.deepEqual(registered.map(r=>r.path),['/api/dsh-workbench.usage.overview','/api/dsh-workbench.usage.cost','/api/dsh-workbench.usage.rate'])
  assert.equal(out,0,'注册时不联网')
  await registered[0].fetch(new Request('http://localhost/api/dsh-workbench.usage.overview'))
  await registered[1].fetch(new Request('http://localhost/api/dsh-workbench.usage.cost?providers=a&since=0'))
  assert.equal(out,0,'读概览和对账都不联网')
  const rate=registered[2]
  const response=await rate.fetch(new Request(`http://localhost${rate.path}`))
  assert.equal(response.status,200)
  assert.equal((await response.json()).rate,6.6744)
  assert.equal(out,1)
  await rate.fetch(new Request(`http://localhost${rate.path}`))
  assert.equal(out,1,'当天缓存')
  dispose()
  assert.equal(registered.length,0)
})

test('概览带 providerNames：名字来自 DSH 的提供商服务（同模型设置页）；没有这个服务时只有表里的产品名，它出错时是空对象，概览都照常返回', async t => {
  const registered = []
  const scope = { connection: { fetch: { register: r => { registered.push(r); return () => {} } } } }
  const dir = await mkdtemp(join(tmpdir(), 'dwb-names-route-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const digest = {
    session: { s: 'S1', title: '会话', ws: '/tmp', preset: 'standard' }, deleted: false,
    rows: [
      { s: 'S1', t: now, m: 'claude-sonnet-5', p: 'anthropic', input: 1000, rd: 0, wr: 0, out: 100, prompt: 1000, ttft: 500, dur: 1000, dec: 500, kind: 'main', turn: 1 },
      { s: 'S1', t: now, m: 'deepseek-v4.1-flash', p: 'relay', input: 1000, rd: 0, wr: 0, out: 100, prompt: 1000, ttft: 500, dur: 1000, dec: 500, kind: 'main', turn: 1 },
    ],
    tools: [], retryLog: [], turnEnds: [],
  }
  let asked = 0
  const listProviders = async () => { asked++; return { registered: [{ id: 'deepseek-official', name: 'x' }], directory: [{ provider: 'relay', displayName: '我的中转', declared: true }] } }
  const options = { dir, store: { async refresh() { return [digest] }, unreadable: () => 0 }, getConfig: () => config, now: () => now }
  routes.applyUsageRoutes(scope, { ...options, listProviders })
  const overviewRoute = registered.find(r => r.path === '/api/dsh-workbench.usage.overview')
  const data = await (await overviewRoute.fetch(new Request('http://localhost/api/dsh-workbench.usage.overview'))).json()
  assert.deepEqual(data.providerNames, { anthropic: 'Anthropic', relay: '我的中转' })
  assert.equal(asked, 1, '每次读概览问一次目录')
  digest.session.title = null
  const untitled = await (await overviewRoute.fetch(new Request('http://localhost/api/dsh-workbench.usage.overview'))).json()
  assert.deepEqual(untitled.providerNames, data.providerNames)

  // 没有 DSH 的提供商服务：只有表里查得到的产品名，自定义的查不到就不写。
  registered.length = 0
  routes.applyUsageRoutes(scope, options)
  const bare = await (await registered[0].fetch(new Request('http://localhost/api/dsh-workbench.usage.overview'))).json()
  assert.deepEqual(bare.providerNames, { anthropic: 'Anthropic' })
  assert.equal(bare.life.tokens, 2200)

  // 停用后仍显示自定义名称，启用写回后取目录中的新名称。
  const directory = []
  await mkdir(join(dir, 'disabled-providers'))
  await writeFile(join(dir, 'disabled-providers', 'lab.json'), JSON.stringify({
    version: 1, providers: { relay: { routes: { relay: { displayName: '我的中转' } }, positions: { relay: 0 } } },
  }))
  scope.get = name => ({
    llm: { listConfigurableProviders: () => directory },
    profileContext: { name: 'lab' },
  })[name]
  const read = async () => (await registered[0].fetch(new Request('http://localhost/api/dsh-workbench.usage.overview'))).json()
  const disabled = await read()
  assert.deepEqual(disabled.providerNames, data.providerNames)
  assert.equal(disabled.life.tokens, 2200)
  directory.push({ provider: 'relay', displayName: '新名称' })
  assert.equal((await read()).providerNames.relay, '新名称')

  // 服务出错：名字是空对象，概览照常返回。
  registered.length = 0
  routes.applyUsageRoutes(scope, { ...options, listProviders: async () => { throw new Error('boom') } })
  const failed = await (await registered[0].fetch(new Request('http://localhost/api/dsh-workbench.usage.overview'))).json()
  assert.deepEqual(failed.providerNames, {})
  assert.equal(failed.life.tokens, 2200)
})
test('概览带 rmb=1 时用当天缓存的汇率另算按人民币的统计，并把用的那条汇率记录带回（rmb）；一条记录都没有又取不到时 rmb 是 null、照旧分币种；不写 rmb 就算有缓存也不折算；rmb 的值不是 1 或重复出现是 400', async t => {
  const registered=[]
  const scope={connection:{fetch:{register:r=>{registered.push(r);return()=>{}}}}}
  const dir=await mkdtemp(join(tmpdir(),'dwb-rmb-route-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const digest={session:{s:'S1',title:'会话',ws:'/tmp',preset:'standard'},deleted:false,tools:[],retryLog:[],turnEnds:[],rows:[
    {s:'S1',t:now-3600e3,m:'claude-sonnet-5',p:'anthropic',input:1000,rd:0,wr:0,out:100,prompt:1000,ttft:500,dur:1000,dec:500,kind:'main',turn:1},
  ]}
  // 汇率接口的替身：不联网，取不到（连不上）。
  const offline=async()=>{throw new TypeError('offline')}
  routes.applyUsageRoutes(scope,{dir,store:{async refresh(){return [digest] },version:()=>1,unreadable:()=>0},getConfig:()=>config,now:()=>now,fetchImpl:offline})
  const route=registered.find(r=>r.path==='/api/dsh-workbench.usage.overview')
  const get=async query=>{const response=await route.fetch(new Request(`http://localhost${route.path}${query}`));return {status:response.status,body:await response.json()}}
  // 从没记下过汇率、又取不到：带 rmb=1 也照旧分币种，rmb 是 null。
  const none=await get('?rmb=1')
  assert.equal(none.status,200);assert.equal(none.body.rmb,null)
  assert.equal(typeof none.body.vitals.find(v=>v.key==='c').x,'object')
  // 本机当天的缓存。
  const today=usageLocalDay(now)
  await writeFile(join(dir,'usage-rate.json'),JSON.stringify({version:1,base:'USD',quote:'CNY',rate:6.6744,date:'2026-11-05',day:today,fetchedAt:new Date(now).toISOString()}))
  assert.equal((await get('?rmb=1')).body.rmb.rate,6.6744)
  const rmb=await get('?rmb=1')
  assert.deepEqual(rmb.body.rmb,{rate:6.6744,date:'2026-11-05',day:today,fetchedAt:new Date(now).toISOString()})
  const fetchedAt = new Date(now + 1000).toISOString()
  await writeFile(join(dir, 'usage-rate.json'), JSON.stringify({ version: 1, base: 'USD', quote: 'CNY', ...rmb.body.rmb, fetchedAt }))
  assert.deepEqual((await get('?rmb=1')).body.rmb, { ...rmb.body.rmb, fetchedAt })
  const vital=rmb.body.vitals.find(v=>v.key==='c')
  assert.equal(typeof vital.x,'number','有汇率时监控的估算费用是人民币的一个数')
  assert.ok(vital.x>0&&Math.abs(vital.x-(rmb.body.life.money.USD*6.6744))<1e-9)
  assert.equal('cny' in rmb.body.quant.cost,true)
  assert.equal(typeof rmb.body.gini.cny,'number')
  assert.deepEqual(rmb.body.life.money,none.body.life.money,'分币种的数不变')
  // 不写 rmb：有缓存也不折算。
  const plain=await get('')
  assert.equal(plain.body.rmb,null);assert.equal(typeof plain.body.vitals.find(v=>v.key==='c').x,'object')
  // 别的值、重复、和别的参数一起写错都是 400，不读数据。
  for(const query of ['?rmb=0','?rmb=true','?rmb=1&rmb=1','?rmb=1&rate=7']) {const bad=await get(query);assert.equal(bad.status,400,query);assert.equal(bad.body.error.code,'invalid-query')}
  assert.equal((await get('?group=other&rmb=1')).status,200)
})
test('本机时区切换后，刚取到的汇率和概览认新时区当天的缓存', async t => {
  const systemTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const day = '2026-12-11'
  // 选一个与启动时区跨日的 00:30，让用例也能抓到提前创建的转换器。
  const midnight = [
    { timeZone: 'Pacific/Kiritimati', at: Date.parse(`${day}T00:30:00+14:00`) },
    { timeZone: 'Etc/GMT+12', at: Date.parse(`${day}T00:30:00-12:00`) },
  ].find(({ timeZone, at }) => timeZone !== systemTimeZone && usageLocalDay(at) !== day)
  assert.ok(midnight, `找不到与 ${systemTimeZone} 跨日的 00:30`)
  const { timeZone, at } = midnight
  const oldDay = usageLocalDay(at)
  const previousTimeZone = process.env.TZ
  process.env.TZ = timeZone
  t.after(() => {
    if (previousTimeZone === undefined) delete process.env.TZ
    else process.env.TZ = previousTimeZone
    usageRmbSet(null)
  })
  const statsConfig = parseUsageConfig({ timeZone: systemTimeZone })
  const dir = await mkdtemp(join(tmpdir(), 'dwb-rmb-midnight-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const registered = []
  const scope = { connection: { fetch: { register: route => { registered.push(route); return () => {} } } } }
  let fetches = 0
  const dispose = routes.applyUsageRoutes(scope, {
    dir,
    store: { async refresh() { return [] }, unreadable: () => 0 },
    getConfig: () => statsConfig,
    now: () => at,
    fetchImpl: async () => {
      fetches += 1
      return Response.json({ base: 'USD', quote: 'CNY', rate: 6.6744, date: '2026-12-09' })
    },
  })
  t.after(dispose)
  const get = (kind, query = '') => {
    const route = registered.find(route => route.path === `/api/dsh-workbench.usage.${kind}`)
    return route.fetch(new Request(`http://localhost${route.path}${query}`))
  }
  const rateResponse = await get('rate')
  assert.equal(rateResponse.status, 200)
  const record = await rateResponse.json()
  assert.equal(record.day, day, `取汇率时 ${timeZone} 已经是 ${day}`)
  usageRmbSet(record)
  assert.equal(usageRmbToday(at), record)
  const overviewResponse = await get('overview', '?rmb=1')
  assert.equal(overviewResponse.status, 200)
  const { base, quote, ...rmb } = record
  assert.deepEqual((await overviewResponse.json()).rmb, rmb)
  await writeFile(join(dir, 'usage-rate.json'), JSON.stringify({ version: 1, ...record, day: oldDay }))
  assert.deepEqual(await (await get('rate')).json(), record, '旧缓存按取到的时刻还原本机日期')
  assert.equal(fetches, 1, '读概览和再次查汇率都用当天的缓存')
})
test('在线能力缓存未变时命中概览，同版日价不反复读文件，原子替换后重算', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'usage-live-hit-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const capFile = join(dir, 'model-capabilities.json'), priceFile = join(dir, 'usage-prices.json')
  const live = generated => JSON.stringify({ source: 'live', generated,
    modelsDev: { source: 'https://models.dev/api.json', models: { alpha: { contextWindow: 300000 } } },
    openRouter: { source: 'https://openrouter.ai/api/v1/models', models: {} },
    endpoints: { source: 'https://models.dev/api.json', narrowed: {} } })
  await writeFile(capFile, live('2099-01-01'))
  const digest = digestSession(fixture())
  const rates = value => JSON.stringify({ version: 2, prices: {
    [new Date(now).toISOString().slice(0, 10) + '\0alpha']: { cur: 'USD', from: 'vendor', rates: [value, 0, 0] },
  } })
  await writeFile(priceFile, rates(2))
  const rows = [{ ...digest.rows[0], t: now, m: 'alpha', input: 1e6, rd: 0, wr: 0, out: 0 }]
  let scans = 0, reads = 0
  const data = { ...digest, get rows() { scans++; return rows } }
  const registered = []
  const stop = routes.applyUsageRoutes({ connection: { fetch: { register: r => { registered.push(r); return () => {} } } } }, {
    dir, store: { refresh: async () => [data], version: () => 1, unreadable: () => 0 },
    getConfig: () => config, getCapabilities: () => readActiveCapabilities(dir), now: () => now,
  })
  t.after(stop)
  const read = fs.readFileSync
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === priceFile) reads++
    return read(file, ...args)
  })
  syncBuiltinESMExports()
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  const route = registered.find(r => r.path.endsWith('.overview'))
  const get = async () => (await route.fetch(new Request('http://localhost' + route.path))).json()
  const first = await get(), before = scans
  assert.equal(first.life.money.USD, 2)
  assert.deepEqual(await get(), first)
  t.diagnostic(`同小时两次概览，摘要访问 ${before} → ${scans}，日价文件读取 ${reads}`)
  assert.equal(scans, before)
  assert.equal(reads, 1)
  const replace = async (file, text) => {
    await writeFile(file + '.new', text)
    await fs.promises.rename(file + '.new', file)
  }
  await replace(capFile, live('2099-01-02'))
  await get()
  assert.ok(scans > before)
  await replace(priceFile, rates(3))
  assert.equal((await get()).life.money.USD, 3)
})

test('随包能力生效时重复读取概览不再扫描同版摘要，版本变化才重算', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'usage-bundled-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const digest = digestSession(fixture())
  let scans = 0, version = 0
  const data = { ...digest, get rows() { scans++; return digest.rows } }
  const registered = []
  routes.applyUsageRoutes({ connection: { fetch: { register: r => registered.push(r) } } }, {
    dir, store: { refresh: async () => [data], version: () => version, unreadable: () => 0 },
    getConfig: () => config, getCapabilities: () => readActiveCapabilities(dir), now: () => now,
  })
  const route = registered.find(r => r.path.endsWith('.overview'))
  const get = async () => (await route.fetch(new Request('http://localhost' + route.path))).json()
  const first = await get()
  const before = scans
  assert.ok(first.life.tokens > 0 && before > 0)
  assert.deepEqual(await get(), first)
  await writeFile(join(dir, 'model-capabilities.json'), '{')
  assert.deepEqual(await get(), first)
  assert.equal(scans, before)
  version++
  await get()
  assert.ok(scans > before)
})

test('概览带 rmb=1：当天没有记录就取一次并存下，同一天不再出网；取不到用最近一次的（不管哪一天）；从没有过又取不到才分币种',async t => {
  const dir=await mkdtemp(join(tmpdir(),'dwb-rmb-auto-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const digest={session:{s:'S1',title:'会话',ws:'/tmp',preset:'standard'},deleted:false,tools:[],retryLog:[],turnEnds:[],rows:[
    {s:'S1',t:now-3600e3,m:'claude-sonnet-5',p:'anthropic',input:1000,rd:0,wr:0,out:100,prompt:1000,ttft:500,dur:1000,dec:500,kind:'main',turn:1},
  ]}
  let calls=0,mode='ok'
  const fetchImpl=async()=>{
    calls++
    if(mode==='down')throw new TypeError('offline')
    return new Response(JSON.stringify({date:'2026-11-05',base:'USD',quote:'CNY',rate:6.7}),{status:200,headers:{'content-type':'application/json'}})
  }
  let clock=now
  const registered=[]
  const scope={connection:{fetch:{register:r=>{registered.push(r);return()=>{}}}}}
  routes.applyUsageRoutes(scope,{dir,store:{async refresh(){return [digest] },version:()=>1,unreadable:()=>0},getConfig:()=>config,now:()=>clock,fetchImpl})
  const route=registered.find(r=>r.path==='/api/dsh-workbench.usage.overview')
  const get=async()=>(await (await route.fetch(new Request(`http://localhost${route.path}?rmb=1`))).json())
  const first=await get()
  assert.equal(first.rmb.rate,6.7);assert.equal(first.rmb.date,'2026-11-05');assert.equal(calls,1,'当天没有记录，取了一次')
  assert.ok(existsSync(join(dir,'usage-rate.json')),'存下了')
  await get();assert.equal(calls,1,'同一天不再出网')
  // 第二天：取不到，用最近一次的（前一天取的），汇率不变、day 还是取的那天。
  mode='down';clock=now+86400e3
  const stale=await get()
  assert.equal(calls,2);assert.equal(stale.rmb.rate,6.7);assert.equal(stale.rmb.day,first.rmb.day)
  assert.equal(typeof stale.vitals.find(v=>v.key==='c').x,'number','有旧记录时监控的估算费用也是人民币的数')
  assert.equal('cny' in stale.quant.cost,true,'分布里每轮估算费用有数')
  await get();assert.equal(calls,2,'取失败后一段时间内不再出网')
})

test('概览读汇率时请求被取消不算上游失败：不进入冷却，下一次照常取；真正的上游失败才冷却',async t => {
  const dir=await mkdtemp(join(tmpdir(),'dwb-rmb-abort-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const digest={session:{s:'S1',title:'会话',ws:'/tmp',preset:'standard'},deleted:false,tools:[],retryLog:[],turnEnds:[],rows:[
    {s:'S1',t:now-3600e3,m:'claude-sonnet-5',p:'anthropic',input:1000,rd:0,wr:0,out:100,prompt:1000,ttft:500,dur:1000,dec:500,kind:'main',turn:1},
  ]}
  let calls=0,mode='hang'
  const fetchImpl=(url,init)=>{
    calls++
    if(mode==='hang')return new Promise((resolve,reject)=>setTimeout(()=>reject(new TypeError('upstream down')),40))
    if(mode==='down')return Promise.reject(new TypeError('offline'))
    return Promise.resolve(new Response(JSON.stringify({date:'2026-11-05',base:'USD',quote:'CNY',rate:6.7}),{status:200,headers:{'content-type':'application/json'}}))
  }
  const registered=[]
  const scope={connection:{fetch:{register:r=>{registered.push(r);return()=>{}}}}}
  routes.applyUsageRoutes(scope,{dir,store:{async refresh(){return [digest] },version:()=>1,unreadable:()=>0},getConfig:()=>config,now:()=>now,fetchImpl})
  const route=registered.find(r=>r.path==='/api/dsh-workbench.usage.overview')
  const get=async signal=>(await (await route.fetch(new Request(`http://localhost${route.path}?rmb=1`,{signal}))).json())
  // 用户离开页面：请求中途取消。上游那次请求随后因为被掐断而失败，但取消本身不算失败。
  const stopped=new AbortController()
  const first=get(stopped.signal)
  await new Promise(resolve=>setTimeout(resolve,20))
  stopped.abort()
  await first.catch(()=>{})
  mode='ok'
  await new Promise(resolve=>setTimeout(resolve,100))
  const again=await get()
  assert.equal(calls>=2,true,'取消后没有进入冷却，下一次照常出网')
  assert.equal(again.rmb.rate,6.7)
})

test('同时到达的相同概览请求只计算一次，不同分组分别计算', async () => {
  const digest = digestSession(fixture())
  let scans = 0
  const data = { ...digest, deleted: false, get rows() { scans++; return digest.rows } }
  const registered = []
  routes.applyUsageRoutes({ connection: { fetch: { register: r => registered.push(r) } } }, {
    store: { refresh: async () => [data], version: () => 1, unreadable: () => 0 }, getConfig: () => config, now: () => now,
  })
  const get = async query => (await registered[0].fetch(new Request(`http://localhost${registered[0].path}${query}`))).json()
  const alone = await get('')
  const once = scans
  scans = 0
  const [a, b, other] = await Promise.all([get('?group=whale'), get('?group=whale'), get('?group=other')])
  assert.deepEqual(a, b)
  // 另一组没有会话，只在锁价时读一次记录。
  assert.equal(scans, once + 1)
  assert.deepEqual([a.life.tokens, other.life.tokens], [alone.life.tokens, 0])
})

test('计算概览期间价格文件被替换，下一次请求按新价格重算', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'usage-price-race-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'usage-prices.json'), key = new Date(now).toISOString().slice(0, 10) + '\0alpha'
  const write = rate => fs.writeFileSync(file, JSON.stringify({ version: 2, prices: { [key]: { cur: 'USD', from: 'vendor', rates: [rate, 0, 0] } } }))
  write(2)
  const digest = digestSession(fixture()), rows = [{ ...digest.rows[0], t: now, m: 'alpha', input: 1e6, rd: 0, wr: 0, out: 0 }]
  let access = 0
  // 第一次读取是锁价，第二次起已经开始计算。
  const data = { ...digest, deleted: false, get rows() { if (++access === 2) write(3); return rows } }
  const registered = []
  routes.applyUsageRoutes({ connection: { fetch: { register: r => registered.push(r) } } }, {
    dir, store: { refresh: async () => [data], version: () => 1, unreadable: () => 0 }, getConfig: () => config, now: () => now,
  })
  const get = async () => (await registered[0].fetch(new Request(`http://localhost${registered[0].path}`))).json()
  assert.equal((await get()).life.money.USD, 2)
  assert.equal((await get()).life.money.USD, 3)
})
