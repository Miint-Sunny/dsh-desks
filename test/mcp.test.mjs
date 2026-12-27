import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rename,rm,symlink,readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mcpServer,groupMcpTool,mcpDenyNames,McpCounters,parseMcpConfig} from '../lib/mcp-state.js'
import {createMcpVisibilityStore} from '../lib/mcp-store.js'
import {createMcpManager} from '../lib/mcp-manager.js'
import {policyProject} from '../lib/policy-scope.js'
import {loadToolDiscoveryRow,loadUpstreamTools,ptcSdkRecordings,upstreamToolsSkipReason} from './helpers/upstream-tools.mjs'
const config=parseMcpConfig()
const server=(id,name,url='https://example.invalid/mcp')=>mcpServer({entryId:id,moduleName:'@deepseek-ai/dsh-mcp-client',enabled:true,fiberPhase:'active'},{serverName:name,transport:'streamable-http',url})
async function root(t){const dir=await mkdtemp(join(tmpdir(),'dwb-mcp-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir}

function singlePreset(id) {
  const key = {}
  return {
    presetForSession: () => id,
    composedPreset: () => id ?? undefined,
    async acquireScope() { return { key, async [Symbol.asyncDispose]() {} } },
  }
}

// 同一会话在不同的真实目录间切换。捕获工具时和 rc.4 一样，先读登记表，再触发 pre-step。
async function movingSession(t, on = () => () => {}) {
  const a = await root(t), b = await root(t), c = await root(t)
  const store = createMcpVisibilityStore(join(a, 'rules.json'), config)
  const one = 'mcp__sample__one', two = 'mcp__sample__two'
  const projectB = await policyProject(b, a)
  await store.change(0, { scope: 'project', scopeKey: projectB.key, serverKey: 'unverified', all: false, hidden: [one], shown: [] })
  let cwd = a
  const masks = new Set()
  const session = { id: 'S', header: { cwd: a } }
  const agent = { id: session.id, session, ctx: {
    effect: f => f(), on,
    tools: { restrict({ deny }) { masks.add(deny); return () => masks.delete(deny) } },
  } }
  const ctx = {
    workingDirectory: { get: () => cwd },
    agents: { list: () => [agent] },
    agentPresets: singlePreset('standard'),
    pluginInventory: { list: async () => ({ entries: [] }) },
    tools: { getAll(scope) {
      return [one, two].filter(name => scope !== agent || ![...masks].some(mask => mask.includes(name))).map(name => ({ name }))
    } },
  }
  const manager = createMcpManager({ ctx, config, store, readServers: () => [] })
  t.after(() => manager.dispose())
  await manager.start()
  return {
    manager, store, a, b, c, one, two, workingDirectory: ctx.workingDirectory,
    capture: () => ctx.tools.getAll(agent).map(tool => tool.name),
    set: path => { cwd = path },
    move(path) {
      cwd = path
      return manager.onEvent(session, { type: 'workspace-root/change', data: { cwd } })
    },
  }
}

test('更新合集撤下旧 MCP 行时，仍在运行的会话不再调用旧行的 pre-step', async t => {
  const hooks = new Set()
  const { manager, workingDirectory } = await movingSession(t, (name, listener) => {
    assert.equal(name, 'agent/pre-step')
    hooks.add(listener)
    return () => hooks.delete(listener)
  })
  const [queued] = hooks
  assert.equal(hooks.size, 1)
  await manager.dispose()
  assert.equal(hooks.size, 0)
  workingDirectory.get = () => assert.fail('旧监听仍在访问已撤下的工作目录服务')
  assert.equal(await queued({}, () => 'next'), 'next')
})

test('391.1-4 首次工具捕获前立即收紧，连续换目录只应用最后一个项目', async t => {
  const { move, capture, b, c, one, two } = await movingSession(t)
  assert.deepEqual(capture(), [one, two])
  const enteringB = move(b)
  assert.deepEqual(capture(), [], '同步捕获不能看到上一个项目的工具清单')
  await enteringB
  assert.deepEqual(capture(), [two])
  const enteringC = move(c)
  const backToB = move(b)
  assert.deepEqual(capture(), [], '回到同一路径也要等本次核对完成')
  await Promise.all([enteringC, backToB])
  assert.deepEqual(capture(), [two])
  await move(c)
  assert.deepEqual(capture(), [one, two])
})

test('391.1-3 同一会话、同一修订换到 B，A 页不能写入，刷新后才接受 B 的操作', async t => {
  const { manager, store, a, b, set, two, capture } = await movingSession(t)
  const page = await manager.read('S')
  const original = await store.read()
  const change = { sessionId: 'S', scope: 'project', projectKey: page.project.key, revision: page.revision,
    target: { kind: 'tool', name: two }, hidden: true }
  set(b)
  await assert.rejects(manager.change(change), { code: 'scope-changed' })
  await assert.rejects(manager.change({ ...change, projectKey: undefined }), { code: 'scope-changed' })
  assert.deepEqual(await store.read(), original)
  assert.deepEqual(capture(), [two])
  const refreshed = await manager.read('S')
  assert.notEqual(refreshed.project.key, page.project.key)
  const updated = await manager.change({ ...change, projectKey: refreshed.project.key })
  assert.equal(updated.revision, original.revision + 1)
  assert.deepEqual(capture(), [])
  set(a)
  const remove = { ...change, revision: updated.revision, projectKey: refreshed.project.key,
    target: { kind: 'remove', id: updated.rules[0].id } }
  await assert.rejects(manager.change(remove), { code: 'scope-changed' })
  const sessionResult = await manager.change({ ...change, scope: 'session', revision: updated.revision })
  assert.equal(sessionResult.rules[0].scope, 'session')
  assert.equal(sessionResult.rules[0].scopeKey, 'S')
})

test('391.1-3 项目规则等待写入时若会话切换目录，拒绝发布', async t => {
  const { manager, store, b, set, two } = await movingSession(t)
  const page = await manager.read('S')
  const change = store.change
  store.change = (...args) => { set(b); return change(...args) }
  await assert.rejects(manager.change({ sessionId: 'S', scope: 'project', projectKey: page.project.key,
    revision: page.revision, target: { kind: 'tool', name: two }, hidden: true }), { code: 'scope-changed' })
  assert.equal((await store.read()).revision, page.revision)
})

test('391.1-3 写入队列期间目录别名改指 B，原始路径字符串不变也要拒绝', async t => {
  const { manager, store, a, b, set, two } = await movingSession(t)
  const alias = join(await root(t), 'work')
  await symlink(a, alias, 'junction')
  set(alias)
  const page = await manager.read('S')
  const change = store.change
  store.change = async (...args) => {
    await rename(alias, alias + '-previous')
    await symlink(b, alias, 'junction')
    return change(...args)
  }
  await assert.rejects(manager.change({ sessionId: 'S', scope: 'project', projectKey: page.project.key,
    revision: page.revision, target: { kind: 'tool', name: two }, hidden: true }), { code: 'scope-changed' })
  assert.equal((await store.read()).revision, page.revision)
})

for (const phase of ['首次核对', '发布前复核']) {
  test(`391.1-R2-1 ${phase}时 Git 不可用，拒绝保存但不误报项目切换`, async t => {
    const { manager, store, a, two } = await movingSession(t)
    const page = await manager.read('S')
    const original = await store.read()
    const path = process.env.PATH
    const noGit = join(a, 'no-git')
    const change = store.change
    try {
      if (phase === '首次核对') process.env.PATH = noGit
      else store.change = (...args) => { process.env.PATH = noGit; return change(...args) }
      await assert.rejects(manager.change({
        sessionId: 'S', scope: 'project', projectKey: page.project.key, revision: page.revision,
        target: { kind: 'tool', name: two }, hidden: true,
      }), { code: 'scope-unavailable' })
      assert.equal((await manager.read('S')).scopeError, 'scope-unavailable')
      assert.deepEqual(await store.read(), original)
    } finally {
      store.change = change
      process.env.PATH = path
    }
    const restored = await manager.read('S')
    assert.deepEqual(restored.project, page.project)
    assert.equal(restored.revision, page.revision)
  })
}

async function mcpRowHost(t,{presetRows,agents,defaultPreset='standard',failures={},withDiscovery=false,ptcSdk,options}={}){
 const dir=await root(t),routes=new Map(),rootCleanups=[],scopeCleanups=[],listeners=new Map(),presetKeys=new Map(),leases={active:0,acquired:[],released:0}
 const emitHost=(name,...args)=>{for(const listener of listeners.get(name)??[])listener(...args)}
 const priorDshHome=process.env.DSH_HOME
 process.env.DSH_HOME=dir
 t.after(async()=>{for(const cleanup of scopeCleanups.reverse())await cleanup?.();for(const cleanup of agentCleanups.reverse())await cleanup?.();for(const cleanup of rootCleanups.reverse())await cleanup?.();if(priorDshHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=priorDshHome})
 const makeTool=name=>({name,description:name,parameters:{type:'object',properties:{},additionalProperties:false},output:{type:'object',properties:{},additionalProperties:false}})
 const schema=definitions=>definitions.map(tool=>typeof tool==='string'?makeTool(tool):tool)
 const globalTools=schema(['mcp__global__read'])
 const allPresetIds=new Set([defaultPreset,...Object.keys(presetRows),...agents.map(agent=>agent.preset)].filter(Boolean))
 for(const id of allPresetIds)presetKeys.set(id,{})
 const preparedAgents=agents.map(({id,preset,composedPreset=preset??undefined})=>{
  const masks=new Set(),providers=new Set(),agent={id,session:{id,header:{cwd:dir,agentPreset:preset??null}},ctx:null}
  agent.ctx={currentPreset:composedPreset,masks,providers,modules:[],
   get presetKey(){return presetKeys.get(this.currentPreset??defaultPreset)},
   effect(register){const cleanup=register();agentCleanups.push(cleanup);return cleanup},
   on(name,listener){const values=agentListeners.get(agent)??[];values.push({name,listener});agentListeners.set(agent,values);return()=>values.splice(values.findIndex(row=>row.listener===listener),1)},
   tools:{
    restrict({deny}){const mask=new Set(deny);masks.add(mask);emitHost('tools/change');return()=>{masks.delete(mask);emitHost('tools/change')}},
    include(registry){providers.add(registry);emitHost('tools/change');return()=>{providers.delete(registry);emitHost('tools/change')}},
   },
  }
  return agent
 })
 const agentListeners=new WeakMap(),agentCleanups=[]
 const allServerNames=new Set(globalTools.map(tool=>tool.name.split('__')[1]))
 for(const definitions of Object.values(presetRows))for(const name of definitions)allServerNames.add(name.split('__')[1])
 const servers=[...allServerNames].map((serverName,index)=>server('mcp-row-'+index,serverName))
 const serverEntries=servers.map(value=>({entry:{entryId:value.entryId,moduleName:'@deepseek-ai/dsh-mcp-client'},configuration:{},server:value}))
 const loaderRows=serverEntries.map(({entry,server:value})=>({id:entry.entryId,options:{id:entry.entryId,name:entry.moduleName,config:{serverName:value.serverName,transport:'streamable-http',url:'https://example.invalid/mcp'}},disabled:false,fiber:{phase:'active'}}))
 const presetIdForScope=scope=>[...presetKeys].find(([,key])=>key===scope)?.[0]
 const presetDefinitions=id=>schema(presetRows[id]??[])
 const visibleAgentTools=agent=>{
  const id=agent.ctx.currentPreset??agent.session.header.agentPreset??defaultPreset
  if(id==='ptc')return[{name:'run_code'}]
  const available=[...schema(globalTools),...presetDefinitions(id)]
  return [...available.filter(tool=>![...agent.ctx.masks].some(mask=>mask.has(tool.name))),
   ...[...agent.ctx.providers].flatMap(registry=>registry.getAll(agent))]
 }
 const ctx={
  [Symbol.for('cordis.root')]:{},
  agents:{list:()=>preparedAgents,get:id=>preparedAgents.find(agent=>agent.id===id),turnBoundaryOf:session=>({lastTurn:session.lastTurn??1,openTurnStartSeq:null})},
  tools:{getAll(scope){
   if(scope===undefined)return schema(globalTools)
   const id=presetIdForScope(scope)
   if(id!==undefined)return id==='ptc'?[{name:'run_code'}]:[...schema(globalTools),...presetDefinitions(id)]
   const agent=preparedAgents.find(value=>value===scope)
   return agent?visibleAgentTools(agent):schema(globalTools)
  }},
  systemPrompt:{async assemble({scope,toolStep}){
   const id=presetIdForScope(scope)
   if(id!=='ptc')return{sections:[],toolStep}
   if(ptcSdk!==undefined)return{sections:[{name:'tools:sdk',text:ptcSdk}],toolStep}
   const {renderToolsSdk}=await loadUpstreamTools()
   const bindings=[...schema(globalTools),...presetDefinitions(id)]
   return{sections:[{name:'tools:sdk',text:renderToolsSdk(bindings)}],toolStep}
  }},
  workingDirectory:{get:session=>session.header.cwd},
  sessionProjections:{async register(){return{stateOf:session=>discoveryStates.get(session.id)??{selected:[],description:null}}}},
  agentPresets:{
   presetForSession:session=>session.header.agentPreset,
   composedPreset:agentCtx=>agentCtx.currentPreset,
   inspectCompositions(agentCtx){return[{modules:agentCtx?.modules??[]}]},
   async acquireScope(id){
    leases.acquired.push(id)
    if(Object.hasOwn(failures,String(id)))throw Object.assign(new Error(failures[String(id)]),{code:failures[String(id)]})
    if(id===undefined&&defaultPreset===undefined)throw Object.assign(new Error('no default preset'),{code:'agent-preset/no-default'})
    const key=presetKeys.get(id??defaultPreset)
    if(!key)throw Object.assign(new Error('missing preset'),{code:'agent-preset/not-found'})
    leases.active++
    let disposed=false
    return{key,[Symbol.asyncDispose]:async()=>{if(disposed)return;disposed=true;leases.active--;leases.released++}}
   },
  },
  pluginInventory:{list:async()=>({entries:[]})},
  loader:{entries:()=>loaderRows},
  connection:{fetch:{register(route){routes.set(route.path,route);return()=>routes.delete(route.path)}}},
  effect(register){const cleanup=register();rootCleanups.push(cleanup);return cleanup},
  on(name,listener){const values=listeners.get(name)??[];values.push(listener);listeners.set(name,values);return()=>values.splice(values.indexOf(listener),1)},
  emit(name,...args){for(const listener of listeners.get(name)??[])listener(...args)},
  inject(_names,callback){scopeStarted=callback(scope);return scopeStarted},
  scope:null,
 }
 let scopeStarted
 const discoveryStates=new Map()
 const scope={...ctx,async effect(register){const cleanup=register();scopeCleanups.push(cleanup);return cleanup},on(name,listener){const values=listeners.get(name)??[];values.push(listener);listeners.set(name,values);return()=>values.splice(values.indexOf(listener),1)}}
 ctx.scope=scope
 if(withDiscovery){
  const{apply:applyDiscovery}=await loadToolDiscoveryRow()
  await applyDiscovery(ctx,{residentTools:[],presets:['dsh-workbench-coding'],subagents:true})
  for(const agent of preparedAgents){discoveryStates.set(agent.id,{selected:[],description:null});for(const listener of listeners.get('agent/created')??[])listener({agent})}
 }
 const{apply}=await import('../lib/mcp.js')
 apply(ctx,options)
 await scopeStarted
 if(!withDiscovery)for(const listener of listeners.get('agent/created')??[])for(const agent of preparedAgents)listener({agent})
 return{ctx,scope,routes,agents:preparedAgents,leases,onTools(){return Promise.all((listeners.get('tools/change')??[]).map(listener=>listener()))},async sessionEvent(agent,type){for(const listener of listeners.get('session/event')??[])await listener(agent.session,{type,data:{agentPreset:agent.session.header.agentPreset}})}}
}

test('MCP 共用预设名单控制隐藏、修改和计数，原 skipPresets 仍按完整名称排除', async t => {
  const names = ['whale', 'whale-extra', 'whalebone', 'demo', 'demo-a']
  const { ctx, routes, agents } = await mcpRowHost(t, {
    presetRows: {}, agents: names.map(preset => ({ id: preset, preset })),
    options: { skipPresets: ['demo'] },
  })
  const state = async id => (await routes.get('/api/dsh-workbench.mcp.state').fetch(
    new Request('http://localhost/?sessionId=' + id))).json()
  const excluded = async () => (await Promise.all(names.map(state))).filter(page => page.excluded).map(page => page.sessionId)
  assert.deepEqual(await excluded(), ['whale', 'whale-extra', 'demo'])
  const { guardPresetSettings } = await import('../lib/guard-presets.js')
  const shared = guardPresetSettings(ctx, join(process.env.DSH_HOME, 'dsh-workbench'))
  const change = async page => routes.get('/api/dsh-workbench.mcp.change').fetch(new Request('http://localhost/', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-workbench-mcp': page.token },
    body: JSON.stringify({ sessionId: 'whale', scope: 'session', revision: page.revision,
      target: { kind: 'tool', name: 'mcp__global__read' }, hidden: true }),
  }))
  const visible = () => ctx.tools.getAll(agents[0]).some(tool => tool.name === 'mcp__global__read')
  const call = id => ctx.emit('session/event', agents[0].session,
    { type: 'tool/call', time: 1, data: { callId: id, name: 'mcp__global__read' } })
  call('excluded')
  shared.write({ excludedPresets: [] })
  assert.deepEqual(await excluded(), ['demo'])
  call('included')
  assert.equal((await change(await state('whale'))).status, 200)
  assert.equal(visible(), false)
  shared.write({ excludedPresets: ['whale', 'demo-*'] })
  assert.equal(visible(), true)
  assert.deepEqual(await excluded(), ['whale', 'demo', 'demo-a'])
  call('again')
  const page = await state('whale')
  assert.equal(page.statistics.rows[0].calls, 1)
  assert.equal((await (await change(page)).json()).error.code, 'excluded')
  shared.write({ excludedPresets: [] })
  assert.equal(visible(), false)
})

test('MCP 排除说明不假定预设的名称', async () => {
  const { MCP_ZH, MCP_EN } = await import('../src/client/mcp-copy.js')
  assert.doesNotMatch(MCP_ZH['mcp.excluded'], /小鲸鱼|whale/i)
  assert.ok(!MCP_EN['mcp.excluded'].toLowerCase().includes('whale'))
})
test('同批工具变化只刷新一次所有会话，组装 PTC 提示期间的变化合并到下一次刷新', async t => {
  const host = await mcpRowHost(t, {
    presetRows: { ptc: [], standard: [] }, ptcSdk: '',
    agents: [{ id: 'P', preset: 'ptc' }, { id: 'S', preset: 'standard' }],
  })
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  let assemblies = 0, name = 'mcp__docs__first'
  host.ctx.systemPrompt.assemble = async () => {
    const text = 'interface ToolArgsMap {\n  ' + name + ': unknown;\n}'
    if (++assemblies === 1) {
      entered.resolve()
      await release.promise
    }
    return { sections: [{ name: 'tools:sdk', text }] }
  }
  host.leases.acquired.length = 0
  const initial = [host.onTools(), host.onTools(), host.onTools()]
  await entered.promise
  name = 'mcp__docs__last'
  const trailing = [host.onTools(), host.onTools()]
  release.resolve()
  await Promise.all([...initial, ...trailing])
  assert.deepEqual(host.leases.acquired, ['ptc', 'standard', 'ptc', 'standard'])
  assert.equal(host.leases.active, 0)
  assert.equal(assemblies, 2)
  const page = await host.routes.get('/api/dsh-workbench.mcp.state').fetch(
    new Request('http://localhost/api/dsh-workbench.mcp.state?sessionId=P'))
  const { tools } = await page.json()
  assert.equal(tools.find(tool => tool.name === name)?.restrictable, true)
  assert.ok(!tools.some(tool => tool.name === 'mcp__docs__first'))
})

for (const kind of ['tool', 'server']) {
  test(`MCP ${kind} 隐藏的工具断线再注册，工具变更监听者始终看不到它`, async t => {
    const x = 'mcp__docs__read', ambiguous = 'mcp__docs__other__read'
    const names = [x, ambiguous]
    const host = await mcpRowHost(t, { presetRows: { standard: names }, agents: [{ id: 'S', preset: 'standard' }] })
    const [agent] = host.agents
    const read = async () => (await host.routes.get('/api/dsh-workbench.mcp.state').fetch(
      new Request('http://localhost/api/dsh-workbench.mcp.state?sessionId=S'))).json()
    const page = await read()
    const serverKey = page.servers.find(s => s.serverName === 'docs').key
    const target = kind === 'server' ? { kind, key: serverKey } : { kind, name: x, serverKey }
    const change = (revision, hidden) => host.routes.get('/api/dsh-workbench.mcp.change').fetch(
      new Request('http://localhost/api/dsh-workbench.mcp.change', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-workbench-mcp': page.token },
        body: JSON.stringify({ revision, sessionId: 'S', scope: 'session', hidden, target }),
      }))
    assert.equal((await change(page.revision, true)).status, 200)
    const visible = () => host.ctx.tools.getAll(agent).map(tool => tool.name)
    const seen = []
    const unsubscribe = host.ctx.on('tools/change', () => seen.push(visible()))
    names.shift()
    await host.onTools()
    const offline = await read()
    assert.ok(!offline.tools.some(tool => tool.name === x))
    names.unshift(x)
    await host.onTools()
    unsubscribe()
    assert.ok(seen.length >= 2)
    assert.ok(seen.every(list => !list.includes(x) && list.includes(ambiguous)), JSON.stringify(seen))
    assert.equal((await change(offline.revision, false)).status, 200)
    assert.ok(visible().includes(x))
  })
}

test('MCP 公开字段不读取 headers/env/args；HTTP 仅显示 origin，不返回加载诊断原文',()=>{
 const raw={serverName:'qa',transport:'streamable-http',url:['https://person:password','example.invalid/mcp?key=private'].join('@'),get headers(){throw Error('credentials read')},get env(){throw Error('credentials read')},get args(){throw Error('arguments read')}}
 const value=mcpServer({entryId:'one',moduleName:'@deepseek-ai/dsh-mcp-client',enabled:true,fiberPhase:'failed',diagnostic:'password=private'},raw)
 assert.equal(value.target,'https://example.invalid');assert(!JSON.stringify(value).includes('password'));assert(!JSON.stringify(value).includes('private'));assert.equal(value.phase,'failed');assert(!('connected' in value))
})
test('只有无歧义规范名称可归组，长名称哈希和双下划线不误归属',()=>{
 const a=server('a','alpha'),b=server('b','alpha__beta')
 assert.equal(groupMcpTool('mcp__alpha__read',[a,b]),a.key)
 for(const name of ['mcp__alpha__beta__read','mcp__alpha__read_012345abcdef','mcp__missing__read'])assert.equal(groupMcpTool(name,[a,b]),null)
})
test('项目与会话隐藏取并集，只向 restrict 传当时可限制的精确名字，失效规则不复用',()=>{
 const s=server('a','alpha'),known=new Set(['mcp__alpha__read','mcp__alpha__write','mcp__other__run'])
 const rules=[{scope:'project',scopeKey:'p',serverKey:s.key,all:true,hidden:[],shown:['mcp__alpha__read']},{scope:'session',scopeKey:'s',serverKey:s.key,all:false,hidden:['mcp__alpha__read','mcp__alpha__gone'],shown:[]}]
 assert.deepEqual(mcpDenyNames(rules,{projectKey:'p',sessionId:'s',servers:[s],known}),['mcp__alpha__read','mcp__alpha__write'])
 assert.deepEqual(mcpDenyNames(rules.map(r=>({...r,retired:true})),{projectKey:'p',sessionId:'s',servers:[s],known}),[])
})
test('只记录本次启动后的普通调用，结果关联 callId，不保存参数或原错误',()=>{
 const counters=new McpCounters(config,100)
 counters.call('s',{callId:'c',name:'mcp__qa__read'},110,'server')
 counters.result('s',{message:{source:{callId:'c'},content:[{text:'SENSITIVE_RESULT'}],isError:true}},130)
 counters.result('s',{message:{source:{callId:'missing'}},isError:true},140)
 const snapshot=counters.snapshot();assert.equal(snapshot.startedAt,100);assert.equal(snapshot.rows[0].calls,1);assert.equal(snapshot.rows[0].failures,1);assert.equal(snapshot.rows[0].durationMs,20);assert(!JSON.stringify(snapshot).includes('SENSITIVE_RESULT'));assert.equal(snapshot.rows[0].completed,1)
})
test('可见性状态原子保存、重开恢复、修订冲突和退役规则',async t=>{
 const dir=await root(t),file=join(dir,'mcp-visibility.json'),store=createMcpVisibilityStore(file,config),s=server('a','alpha')
 const initial=await store.read();const first=await store.change(initial.revision,{scope:'project',scopeKey:'p',serverKey:s.key,entryId:s.entryId,serverName:s.serverName,all:true,hidden:[],shown:[]});assert.equal((await createMcpVisibilityStore(file,config).read()).rules[0].all,true)
 await assert.rejects(store.change(0,{...first.rules[0],all:false}),e=>e.code==='state-changed')
 await store.retire([s.key]);assert.equal((await store.read()).rules[0].retired,true)
})

for (const field of ['hidden', 'shown']) {
  test(`MCP ${field} 写入超限保留原规则和修订，读到超限记录仍报状态无效`, async t => {
    const file = join(await root(t), 'rules.json'), limits = parseMcpConfig({ maxRules: 1, maxTools: 1 })
    const store = createMcpVisibilityStore(file, limits), s = server('a', 'alpha')
    const rule = { scope: 'session', scopeKey: 'S', serverKey: s.key, entryId: s.entryId, serverName: s.serverName,
      all: field === 'shown', hidden: [], shown: [] }
    const x = 'mcp__alpha__read', y = 'mcp__alpha__write'
    const first = await store.change(0, { ...rule, [field]: [x] })
    const both = { ...rule, [field]: [x, y] }
    await assert.rejects(store.change(first.revision, both), { code: 'state-limit' })
    assert.deepEqual(await createMcpVisibilityStore(file, limits).read(), first)
    const replaced = await store.change(first.revision, { ...rule, [field]: [y] })
    assert.deepEqual(replaced.rules[0][field], [y])
    const removed = await store.remove(replaced.revision, replaced.rules[0].id)
    await createMcpVisibilityStore(file, config).change(removed.revision, both)
    await assert.rejects(store.read(), { code: 'invalid-state' })
  })
}

test('分隔符两侧的单下划线也可能形成同名工具，不能归给较短服务器名',()=>{
 const shorter=server('one','alpha_'),longer=server('two','alpha__')
 assert.equal(groupMcpTool('mcp__alpha____read',[shorter,longer]),null)
})

test('较慢的读取不能覆盖刚保存的新规则',async t=>{
 const dir=await root(t),store=createMcpVisibilityStore(join(dir,'state.json'),config),entry={},configuration={},s=server('a','alpha'),masks=new Set(),definitions=[{name:'mcp__alpha__read',description:'Read from alpha.'}]
 const agent={id:'session-fixture',session:{header:{cwd:dir}},ctx:{effect:()=>()=>{},on:()=>()=>{},tools:{restrict:({deny})=>{const set=new Set(deny);masks.add(set);return()=>masks.delete(set)}}}}
 const visible=()=>new Set(definitions.filter(tool=>![...masks].some(set=>set.has(tool.name))).map(tool=>tool.name))
 const ctx={agents:{list:()=>[agent],get:id=>id===agent.id?agent:undefined},tools:{getAll:()=>definitions.filter(tool=>![...masks].some(set=>set.has(tool.name)))},workingDirectory:{get:()=>dir},agentPresets:singlePreset(null),pluginInventory:{list:async()=>({entries:[]})}}
 let delay=false;const entered=Promise.withResolvers(),release=Promise.withResolvers()
 const wrapped={...store,read:async()=>{const value=await store.read();if(delay){delay=false;entered.resolve();await release.promise}return value}}
 const{createMcpManager}=await import('../lib/mcp-manager.js'),manager=createMcpManager({ctx,config,store:wrapped,readServers:()=>[{entry,configuration,server:s}]});t.after(()=>manager.dispose());await manager.start()
 await assert.rejects(manager.change({sessionId:agent.id,scope:'session',revision:0,target:{kind:'tool',name:'mcp__alpha__read',serverKey:'old'},hidden:true}),{code:'tool-unavailable'})
 delay=true;const oldRead=manager.read(agent.id);await entered.promise
 const saved=await manager.change({sessionId:agent.id,scope:'session',revision:0,target:{kind:'tool',name:'mcp__alpha__read'},hidden:true});assert.equal(saved.revision,1);assert(!visible().has('mcp__alpha__read'))
 release.resolve();await oldRead;assert(!visible().has('mcp__alpha__read'))
})

test('计数达到上限仍有明确遗漏数，未结束调用不被标成成功或失败',()=>{
 const counters=new McpCounters({...config,maxPending:1,maxTools:2},0)
 counters.call('one',{callId:'a',name:'mcp__qa__read'},1)
 counters.call('two',{callId:'b',name:'mcp__qa__read'},2)
 counters.result('one',{message:{source:{callId:'a'},isError:true}},3)
 counters.endSession('two')
 const value=counters.snapshot();assert.equal(value.droppedPending,1);assert.equal(value.rows[0].calls,2);assert.equal(value.rows[0].incomplete,2);assert.equal(value.rows[0].failures,0);assert.equal(value.rows[0].completed,0)
})
test('DSH 0.4 永久删除会话：工具的累计次数保留，不再提供打开已删除会话的入口', async t => {
  const { ctx, routes, agents } = await mcpRowHost(t, { presetRows: {}, agents: [{ id: 'one', preset: 'standard' }, { id: 'two', preset: 'standard' }] })
  const call = (agent, callId) => ctx.emit('session/event', agent.session, { type: 'tool/call', time: 1, data: { callId, name: 'mcp__global__read' } })
  const row = async () => (await (await routes.get('/api/dsh-workbench.mcp.state').fetch(new Request('http://localhost/?sessionId=one'))).json()).statistics.rows[0]
  call(agents[0], 'a')
  call(agents[1], 'b')
  ctx.emit('workspace/session-deleted', { sessionIds: ['one'] })
  assert.deepEqual([(await row()).calls, (await row()).lastSessionId], [2, 'two'])
  ctx.emit('workspace/session-deleted', { sessionIds: ['two'] })
  assert.deepEqual([(await row()).calls, (await row()).lastSessionId], [2, null])
})
test('两个写入者不能用同一修订覆盖彼此；损坏状态不被默认空规则覆盖',async t=>{
 const dir=await root(t),file=join(dir,'state.json'),a=createMcpVisibilityStore(file,config),b=createMcpVisibilityStore(file,config),s=server('a','alpha')
 const rule={scope:'session',scopeKey:'one',serverKey:s.key,all:true,hidden:[],shown:[]}
 const result=await Promise.allSettled([a.change(0,rule),b.change(0,{...rule,scopeKey:'two'})]);assert.equal(result.filter(r=>r.status==='fulfilled').length,1)
 const{writeFile,readFile}=await import('node:fs/promises');await writeFile(file,'{corrupt')
 await assert.rejects(a.change(1,rule),e=>e.code==='invalid-state');assert.equal(await readFile(file,'utf8'),'{corrupt')
})

// ---------- 网页端：切换会话、新会话的状态还没回来时，旧菜单不能改上一个会话（替身 React 里跑构建好的 lib/client.js） ----------

function panelState(id = 'A') {
  return {
    sessionId: id, sessions: [{ id: 'A' }, { id: 'B' }], revision: 1, rules: [],
    servers: [{ key: 'srv', serverName: 'srv' }], project: null, excluded: false,
    tools: [{ name: 'mcp__srv__x', serverKey: 'srv', restrictable: true }],
    statistics: { rows: [] },
  }
}

async function mountPanels(t, fetch, count = 1) {
  const { loadClient } = await import('./react-harness.mjs')
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { fetch })
  const { react } = client
  const menus = new Map()
  let actions
  const contextMenus = {
    register(menu) {
      const key = menu.target + '/' + menu.id
      if (menus.has(key)) throw Error('Duplicate menu contribution: ' + key)
      menus.set(key, menu)
      return () => menus.delete(key)
    },
    open({ kind, value }) {
      actions = [...menus.values()].filter(menu => menu.target === kind).flatMap(menu => menu.resolve(value))
    },
  }
  const app = { t: key => key, clock: key => key, ctx: {
    sessions: { list: { getSnapshot: () => ({ byId: { A: { retainedBy: { mainView: 1 } }, B: {} } }) } },
    contextMenus,
  } }
  // 只剩一栏时也保留带 key 的数组，避免测试渲染器把留下的窗格当成新挂载。
  const render = keys => react.React.createElement(react.React.Fragment, null,
    keys.map(key => react.React.createElement(client.get('McpPanel'), { key, app })))
  t.after(() => react.unmount())
  react.mount(render(Array.from({ length: count }, (_, i) => i)))
  await react.settle()
  return {
    react, render, selects: () => react.instancesOf(client.get('WorkbenchSelect')),
    item(index = 0, keyboard = false) {
      const row = react.all(node => node.type === 'tr' && node.props.onContextMenu)[index]
      actions = []
      if (keyboard) react.fire(row, 'onKeyDown', { key: 'F10', shiftKey: true })
      else react.fire(row, 'onContextMenu')
      const visibility = actions.filter(action => action.id === 'visibility')
      assert.equal(visibility.length, 1)
      return visibility[0]
    },
  }
}

test('391.1-5 两个右侧栏 MCP 各自响应右键和 Shift+F10，关闭一栏不影响另一栏', async t => {
  const changed = []
  const { react, render, selects, item } = await mountPanels(t, async (url, init) => {
    if (!init.body) return Response.json(panelState(new URL(url, 'http://localhost').searchParams.get('sessionId')))
    const { sessionId } = JSON.parse(init.body)
    changed.push(sessionId)
    return Response.json(panelState(sessionId))
  }, 2)
  selects()[2].props.onChange('B')
  await react.settle()
  await item(0).run()
  await react.settle()
  await item(1, true).run()
  await react.settle()
  react.update(render([1]))
  await react.settle()
  assert.equal(selects()[0].props.value, 'B')
  await item(0).run()
  assert.deepEqual(changed, ['A', 'B', 'B'])
})

test('391.1-3 客户端发送显示的项目键，拒绝后刷新目录，旧菜单不能再次提交', async t => {
  const changed = []
  let project = { key: 'project-a', path: '/project/A' }
  const { react, selects, item } = await mountPanels(t, async (_, init) => {
    if (init.body) {
      const body = JSON.parse(init.body)
      changed.push(body.projectKey)
      if (body.projectKey !== project.key) return Response.json({ error: { code: 'scope-changed' } }, { status: 409 })
    }
    return Response.json({ ...panelState(), project })
  })
  selects()[1].props.onChange('project')
  await react.settle()
  const previous = item()
  project = { key: 'project-b', path: '/project/B' }
  await previous.run()
  await react.settle()
  assert.deepEqual(changed, ['project-a'])
  assert.ok(react.one(node => node.type === 'p' && node.children.includes('/project/B')))
  await previous.run()
  assert.deepEqual(changed, ['project-a'])
  await item().run()
  assert.deepEqual(changed, ['project-a', 'project-b'])
})

test('391.1-R2-1 保存被拒后刷新无法核对目录时，页面只保留一条无法核对的提示', async t => {
  let refreshing = false
  const { react, selects, item } = await mountPanels(t, async (_, init) => {
    if (init.body) {
      refreshing = true
      return Response.json({ error: { code: 'scope-changed' } }, { status: 409 })
    }
    return Response.json(refreshing
      ? { ...panelState(), scopeError: 'scope-unavailable' }
      : { ...panelState(), project: { key: 'project-a', path: '/project/A' } })
  })
  selects()[1].props.onChange('project')
  await react.settle()
  await item().run()
  await react.settle()
  assert.deepEqual(react.all(node => node.props.role === 'status').flatMap(node => node.children), ['mcp.scope-unavailable'])
  assert.equal(item().disabled, true)
})

test('TC-006 切到会话 B、B 还在加载时，已经开着的菜单不改 A，新开的菜单禁用；B 回来后改的是 B', async (t) => {
 const json=body=>Response.json(body)
 const stateOf=panelState
 let releaseB;const pendingB=new Promise(resolve=>{releaseB=resolve});const changes=[]
 const fetch=async(url,init={})=>{
  const path=String(url)
  if(path.startsWith('/api/dsh-workbench.mcp.state?')){const id=new URLSearchParams(path.split('?')[1]).get('sessionId');if(id==='B')await pendingB;return json(stateOf(id))}
  if(path==='/api/dsh-workbench.mcp.change'){const body=JSON.parse(init.body);changes.push([body.sessionId,body.target.name,body.hidden]);return json(stateOf(body.sessionId))}
  throw new Error('没准备的请求 '+path)
 }
 const {react,selects,item}=await mountPanels(t,fetch)
 const openBeforeSwitch=item()
 assert.equal(openBeforeSwitch.disabled,false)
 selects()[0].props.onChange('B')
 await react.settle()
 openBeforeSwitch.run()
 await react.settle()
 assert.deepEqual(changes,[],'B 加载中，开着的旧菜单不发 A 的修改')
 assert.equal(item().disabled,true,'加载中新开的菜单禁用')
 releaseB()
 await react.settle()
 openBeforeSwitch.run()
 await react.settle()
 assert.deepEqual(changes,[],'B 回来后，切换前打开的那份菜单也不再生效')
 item().run()
 await react.settle()
 assert.deepEqual(changes,[['B','mcp__srv__x',true]])
})

async function toolVisibility(t) {
  const state = { ...panelState(),
    servers: [{ key: 'B', serverName: 'B' }],
    tools: [{ name: 'lookup', serverKey: 'B', restrictable: true }],
    rules: [{ scope: 'session', serverKey: 'A', all: true, shown: [], hidden: [] }],
    statistics: { rows: [{ name: 'lookup', serverKey: 'old', calls: 1, failures: 0 }] },
  }
  const changes = []
  const { item } = await mountPanels(t, async (_, init) => {
    if (init.body) changes.push(JSON.parse(init.body))
    return Response.json(state)
  })
  return { changes, item: serverKey => item(serverKey === 'old' ? 1 : 0) }
}

test('隐藏整台 A 不改变 B 中工具的菜单', async t => {
  const { item, changes } = await toolVisibility(t)
  assert.equal(item('B').label, 'mcp.hide')
  await item('B').run()
  assert.equal(changes[0].hidden, true)
})

test('旧统计行不能隐藏新服务器的同名工具', async t => {
  const { item, changes } = await toolVisibility(t)
  const old = item('old')
  assert.ok(!old || old.disabled)
  await old?.run()
  assert.deepEqual(changes, [])
  await item('B').run()
  assert.equal(changes[0].target.serverKey, 'B')
})

test('切换预设只影响新调用，结果结算按原调用', async () => {
  const { createMcpManager } = await import('../lib/mcp-manager.js')
  let preset = 'normal'
  const ctx = { agentPresets: { presetForSession: () => preset } }
  const manager = createMcpManager({ ctx, config: { ...config, skipPresets: ['skip'] } })
  const call = id => manager.onEvent({ id: 's' }, { type: 'tool/call', time: 10, data: { callId: id, name: 'mcp__qa__read' } })
  const finish = id => manager.onEvent({ id: 's' }, { type: 'tool/result', time: 20, data: { message: { source: { callId: id } } } })
  call('one')
  preset = 'skip'
  finish('one')
  call('two')
  preset = 'normal'
  finish('two')
  const [row] = manager.counters.snapshot().rows
  assert.equal(row.calls, 1)
  assert.equal(row.completed, 1)
  assert.equal(row.inFlight, 0)
})

test('the current root registry refreshes MCP names after removing this row\'s own mask', async t => {
 const dir=await root(t),store=createMcpVisibilityStore(join(dir,'refresh.json'),config),s=server('a','alpha'),entry={entryId:s.entryId,moduleName:'@deepseek-ai/dsh-mcp-client'}
 const agent={id:'session-fixture',session:{header:{cwd:dir}},ctx:{effect:()=>()=>{},on:()=>()=>{},tools:{restrict:({deny})=>{const set=new Set(deny);masks.add(set);return()=>masks.delete(set)}}}}
 const definitions=[{name:'mcp__alpha__read',description:'Read from alpha.'}],masks=new Set()
 const ctx={agents:{list:()=>[agent],get:id=>id===agent.id?agent:undefined},tools:{getAll:scope=>scope===agent?definitions.filter(tool=>![...masks].some(set=>set.has(tool.name))):definitions},workingDirectory:{get:()=>dir},agentPresets:singlePreset('standard'),pluginInventory:{list:async()=>({entries:[]})}}
 await store.change(0,{scope:'session',scopeKey:agent.id,serverKey:s.key,entryId:s.entryId,serverName:s.serverName,all:true,hidden:[],shown:[]})
 const{createMcpManager}=await import('../lib/mcp-manager.js'),manager=createMcpManager({ctx,config,store,readServers:()=>[{entry,configuration:{},server:s}]})
 t.after(()=>manager.dispose())
 await manager.start()
 definitions.push({name:'mcp__alpha__write',description:'Write to alpha.'})
 await manager.onTools()
 const snapshot=await manager.read(agent.id)
 assert.deepEqual(snapshot.tools.map(({name,visible})=>({name,visible})),[
  {name:'mcp__alpha__read',visible:false},
  {name:'mcp__alpha__write',visible:false},
 ])
})

test('PTC Agent MCP inventory comes from the unscoped registration view',async t=>{
 const dir=await root(t),store=createMcpVisibilityStore(join(dir,'ptc.json'),config),s=server('ptc','alpha')
 const entry={entryId:s.entryId,moduleName:'@deepseek-ai/dsh-mcp-client'}
 const agent={id:'ptc-session',session:{header:{cwd:dir}},ctx:{effect:()=>()=>{},on:()=>()=>{},tools:{restrict:()=>()=>{}}}}
 const registered=[{name:'mcp__alpha__read'},{name:'mcp__alpha__write'}]
 const ctx={
  agents:{list:()=>[agent],get:id=>id===agent.id?agent:undefined},
  tools:{getAll:scope=>scope===undefined?registered:[{name:'run_code'}]},
  systemPrompt: { async assemble() { return { sections: [] } } },
  workingDirectory:{get:()=>dir},
  agentPresets:singlePreset('ptc'),
  pluginInventory:{list:async()=>({entries:[]})},
 }
 const{createMcpManager}=await import('../lib/mcp-manager.js')
 const manager=createMcpManager({ctx,config,store,readServers:()=>[{entry,configuration:{},server:s}]})
 t.after(()=>manager.dispose())
 await manager.start()

 const snapshot=await manager.read(agent.id)
 assert.deepEqual(snapshot.tools.map(({name})=>name),['mcp__alpha__read','mcp__alpha__write'])
})

test('coding preset MCP tools remain manageable behind tool-discovery agent restrictions',async t=>{
 const host=await mcpRowHost(t,{
  presetRows:{'dsh-workbench-coding':['mcp__alpha__read','mcp__alpha__write']},
  agents:[{id:'coding-session',preset:'dsh-workbench-coding'}],
  withDiscovery:true,
 })
 const [agent]=host.agents
 const initial=await host.routes.get('/api/dsh-workbench.mcp.state').fetch(
  new Request(`http://localhost/api/dsh-workbench.mcp.state?sessionId=${agent.id}`))
 const page=await initial.json()
 assert.deepEqual(page.tools.map(tool=>tool.name).sort(),['mcp__alpha__read','mcp__alpha__write','mcp__global__read'])
 const response=await host.routes.get('/api/dsh-workbench.mcp.change').fetch(new Request('http://localhost/api/dsh-workbench.mcp.change',{
  method:'POST',headers:{'content-type':'application/json','x-dsh-workbench-mcp':page.token},
  body:JSON.stringify({sessionId:agent.id,scope:'session',revision:0,target:{kind:'tool',name:'mcp__alpha__read'},hidden:true}),
 }))
 assert.equal(response.status,200)
 const afterHide=await response.json()
 assert.deepEqual(afterHide.tools.map(tool=>tool.name).sort(),['mcp__alpha__read','mcp__alpha__write','mcp__global__read'])
 const visibleBeforeRelease=new Set(host.ctx.tools.getAll(agent).map(tool=>tool.name))
 assert.ok(!visibleBeforeRelease.has('mcp__alpha__read'),'MCP hidden rule plus discovery hide the selected tool')
 const search = () => host.ctx.tools.getAll(agent).find(t => t.name === 'workbench_discover_tools')
  .execute({ query: 'mcp__alpha__read' }, { agent }).matches
 assert.deepEqual(search(), [], 'MCP 已隐藏的名称不能从预设层补回搜索目录')
 const seen = []
 const unsubscribe = host.ctx.on('tools/change', () => seen.push(host.ctx.tools.getAll(agent).map(t => t.name)))
 const shown=await host.routes.get('/api/dsh-workbench.mcp.change').fetch(new Request('http://localhost/api/dsh-workbench.mcp.change',{
  method:'POST',headers:{'content-type':'application/json','x-dsh-workbench-mcp':page.token},
  body:JSON.stringify({sessionId:agent.id,scope:'session',revision:afterHide.revision,target:{kind:'tool',name:'mcp__alpha__read'},hidden:false}),
 }))
 assert.equal(shown.status,200)
 const afterShow=await shown.json()
 unsubscribe()
 assert.ok(seen.length && seen.every(names => !names.includes('mcp__alpha__read') && !names.includes('mcp__alpha__write')))
 assert.ok(search().some(row => row.includes('mcp__alpha__read')), '显示后仍按需搜索')
 assert.ok(afterShow.tools.find(tool=>tool.name==='mcp__alpha__read').visible)
 const visibleAfterRelease=new Set(host.ctx.tools.getAll(agent).map(tool=>tool.name))
 assert.ok(!visibleAfterRelease.has('mcp__alpha__read'),'removing the MCP mask must not lift discovery’s mask')
 assert.ok(!visibleAfterRelease.has('mcp__alpha__write'),'the undiscovered sibling must not be exposed while its rule changes')
 assert.ok(!visibleAfterRelease.has('mcp__global__read'),'global MCP definitions remain behind the same discovery mask')
 assert.equal(host.leases.active,0)
})

test('PTC preset MCP tools are read from the preset SDK binding table and can be hidden',{skip:upstreamToolsSkipReason()},async t=>{
 const names=['mcp__everything__get-sum','mcp__my-server__read_file']
 const host=await mcpRowHost(t,{presetRows:{ptc:names},agents:[{id:'ptc-preset-session',preset:'ptc'}]})
 const [agent]=host.agents
 const initialResponse=await host.routes.get('/api/dsh-workbench.mcp.state').fetch(
  new Request(`http://localhost/api/dsh-workbench.mcp.state?sessionId=${agent.id}`))
 const initial=await initialResponse.json()
 assert.deepEqual(initial.tools.map(({name,visible})=>({name,visible})),['mcp__global__read',...names].map(name=>({name,visible:true})))
 const firstResponse=await host.routes.get('/api/dsh-workbench.mcp.change').fetch(new Request('http://localhost/api/dsh-workbench.mcp.change',{
  method:'POST',headers:{'content-type':'application/json','x-dsh-workbench-mcp':initial.token},
  body:JSON.stringify({sessionId:agent.id,scope:'session',revision:0,target:{kind:'tool',name:names[0]},hidden:true}),
 }))
 const hiddenFirst=await firstResponse.json()
 assert.equal(firstResponse.status,200,JSON.stringify(hiddenFirst))
 assert.deepEqual(hiddenFirst.tools.map(({name,visible})=>({name,visible})),['mcp__global__read',...names].map(name=>({name,visible:name!==names[0]})))
 const secondResponse=await host.routes.get('/api/dsh-workbench.mcp.change').fetch(new Request('http://localhost/api/dsh-workbench.mcp.change',{
  method:'POST',headers:{'content-type':'application/json','x-dsh-workbench-mcp':initial.token},
  body:JSON.stringify({sessionId:agent.id,scope:'session',revision:hiddenFirst.revision,target:{kind:'tool',name:names[1]},hidden:true}),
 }))
 const hiddenSecond=await secondResponse.json()
 assert.deepEqual(hiddenSecond.tools.map(({name,visible})=>({name,visible})),['mcp__global__read',...names].map(name=>({name,visible:name==='mcp__global__read'})))
 assert.equal(host.leases.active,0)
})

for(const {upstreamVersion,cases} of ptcSdkRecordings)test(`${upstreamVersion}: recorded mcp-preset SDK names and hide rules work without upstream source`,async t=>{
 const fixture=cases.find(value=>value.id==='mcp-preset')
 const names=['mcp__everything__get-sum','mcp__my-server__read_file']
 const host=await mcpRowHost(t,{
  presetRows:{ptc:names},agents:[{id:'ptc-fixture-session',preset:'ptc'}],ptcSdk:fixture.sdk,
 })
 const [agent]=host.agents
 const stateRoute=host.routes.get('/api/dsh-workbench.mcp.state')
 const initialResponse=await stateRoute.fetch(
  new Request(`http://localhost/api/dsh-workbench.mcp.state?sessionId=${agent.id}`))
 assert.equal(initialResponse.status,200)
 const initial=await initialResponse.json()
 assert.deepEqual(initial.tools.map(tool=>tool.name).sort(),[
  'mcp__everything__get-sum','mcp__global__read','mcp__my-server__read_file',
 ])

 let current=initial
 for(const name of names){
  const response=await host.routes.get('/api/dsh-workbench.mcp.change').fetch(
   new Request('http://localhost/api/dsh-workbench.mcp.change',{
    method:'POST',headers:{'content-type':'application/json','x-dsh-workbench-mcp':initial.token},
    body:JSON.stringify({sessionId:agent.id,scope:'session',revision:current.revision,target:{kind:'tool',name},hidden:true}),
   }))
  assert.equal(response.status,200)
  current=await response.json()
  assert.equal(current.tools.find(tool=>tool.name===name).visible,false)
 }
 assert.deepEqual(current.tools.map(({name,visible})=>({name,visible})),[
  {name:'mcp__global__read',visible:true},
  {name:'mcp__everything__get-sum',visible:false},
  {name:'mcp__my-server__read_file',visible:false},
 ])
 const restricted=new Set([...agent.ctx.masks].flatMap(mask=>[...mask]))
 assert.deepEqual([...restricted].sort(),names)
 assert.equal(host.leases.active,0)
})

for(const [code,preset,defaultPreset] of [
 ['agent-preset/not-found','deleted','standard'],
 ['agent-preset/invalid','broken','standard'],
 ['agent-preset/no-default',null,undefined],
])test(`${code} falls back to global MCP names and both routes still mount`,async t=>{
 const host=await mcpRowHost(t,{
  presetRows:{standard:['mcp__standard__read'],coding:['mcp__coding__read']},
  agents:[{id:'bad-session',preset,composedPreset:preset??undefined},{id:'good-session',preset:'coding'}],
  defaultPreset,failures:{[preset??'undefined']:code},
 })

 assert.deepEqual([...host.routes.keys()].sort(),[
  '/api/dsh-workbench.mcp.change',
  '/api/dsh-workbench.mcp.state',
 ])
 await host.onTools()
 for(const session of ['bad-session','good-session']){
  const route=host.routes.get('/api/dsh-workbench.mcp.state')
  const response=await route.fetch(new Request(`http://localhost/api/dsh-workbench.mcp.state?sessionId=${session}`))
  assert.equal(response.status,200)
  const snapshot=await response.json()
  assert.ok(snapshot.tools.some(tool=>tool.name==='mcp__global__read'))
  assert.ok(snapshot.tools.some(tool=>tool.name===`mcp__${session==='bad-session'?'global':'coding'}__read`))
 }
 assert.equal(host.leases.active,0)
})

test('unrelated preset acquisition errors still fail MCP row startup',async t=>{
 await assert.rejects(mcpRowHost(t,{
  presetRows:{standard:['mcp__standard__read']},
  agents:[{id:'bad-session',preset:'standard'}],
  failures:{standard:'unexpected-preset-error'},
 }),{code:'unexpected-preset-error'})
})

const presetRowsForSelection={
 standard:['mcp__standard__read'],
 'dsh-workbench-coding':['mcp__coding__read'],
 'dsh-workbench-full':['mcp__full__read'],
}

async function assertPresetSelectedAfterRecompose(t,{id,recorded,composed,target,toolName}){
 const host=await mcpRowHost(t,{presetRows:presetRowsForSelection,agents:[{id,preset:recorded,composedPreset:composed}]})
 const [agent]=host.agents
 agent.ctx.currentPreset=target
 await host.onTools() // AgentPresetRegistry emits tools/change after recompose and before appending the selection event.
 assert.equal(host.leases.acquired.at(-1),target)
 agent.session.header.agentPreset=target
 const beforeEvent=host.leases.acquired.length
 await host.sessionEvent(agent,'agent-preset/selected')
 assert.equal(host.leases.acquired.length,beforeEvent+1,'the recorded selection refreshes the preset inventory')
 const response=await host.routes.get('/api/dsh-workbench.mcp.state').fetch(
  new Request(`http://localhost/api/dsh-workbench.mcp.state?sessionId=${agent.id}`))
 const state=await response.json()
 assert.deepEqual(state.tools.map(tool=>tool.name).sort(),['mcp__global__read',toolName].sort())
 assert.equal(host.leases.active,0)
}

test('blank-session preset selection reads the composed preset then refreshes after recording',async t=>{
 await assertPresetSelectedAfterRecompose(t,{id:'blank-selection',recorded:null,composed:'standard',target:'dsh-workbench-coding',toolName:'mcp__coding__read'})
})

test('switching between presets reads the new composition then refreshes after recording',async t=>{
 await assertPresetSelectedAfterRecompose(t,{id:'preset-switch',recorded:'dsh-workbench-coding',composed:'dsh-workbench-coding',target:'dsh-workbench-full',toolName:'mcp__full__read'})
})

test('a new unstarted non-default Agent uses its already composed preset',async t=>{
 const host=await mcpRowHost(t,{presetRows:presetRowsForSelection,agents:[{id:'new-session',preset:null,composedPreset:'dsh-workbench-coding'}]})
 assert.equal(host.leases.acquired[0],'dsh-workbench-coding')
 const response=await host.routes.get('/api/dsh-workbench.mcp.state').fetch(
  new Request('http://localhost/api/dsh-workbench.mcp.state?sessionId=new-session'))
 const state=await response.json()
 assert.ok(state.tools.some(tool=>tool.name==='mcp__coding__read'))
 assert.equal(host.leases.active,0)
})

async function delayedPresetManager(t){
 const dir=await root(t),presetKey={},entered=Promise.withResolvers(),release=Promise.withResolvers()
 let presetReads=0,globalReads=0,leaseDisposals=0,restrictions=0,agentCleanup
 const agent={id:'delayed-preset',session:{header:{cwd:dir,agentPreset:'dsh-workbench-coding'}},ctx:{
  effect(register){agentCleanup=register();return agentCleanup},on:()=>()=>{},
  tools:{restrict:()=>{restrictions++;return()=>{restrictions--}}},
 }}
 const ctx={
  agents:{list:()=>[],get:id=>id===agent.id?agent:undefined},
  tools:{getAll(scope){if(scope===undefined){globalReads++;return[]}if(scope===presetKey){presetReads++;return[]}return[]}},
  workingDirectory:{get:session=>session.header.cwd},
  agentPresets:{presetForSession:session=>session.header.agentPreset,composedPreset:agentCtx=>agentCtx.currentPreset,
   async acquireScope(){entered.resolve();await release.promise;return{key:presetKey,[Symbol.asyncDispose]:async()=>{leaseDisposals++}}}},
  pluginInventory:{list:async()=>({entries:[]})},
 }
 const{createMcpManager}=await import('../lib/mcp-manager.js')
 const manager=createMcpManager({ctx,config,store:createMcpVisibilityStore(join(dir,'state.json'),config),readServers:()=>[]})
 const attaching=manager.attach(agent)
 await entered.promise
 return{manager,agent,attaching,release,presetReads:()=>presetReads,globalReads:()=>globalReads,leaseDisposals:()=>leaseDisposals,restrictions:()=>restrictions,disposeAgent:()=>agentCleanup()}
}

test('a manager disposed during preset-scope acquisition releases the lease without reading tools',async t=>{
 const fixture=await delayedPresetManager(t)
 const disposing=fixture.manager.dispose()
 fixture.release.resolve()
 await Promise.all([fixture.attaching,disposing])
 assert.equal(fixture.presetReads(),0)
 assert.equal(fixture.globalReads(),0)
 assert.equal(fixture.restrictions(),0)
 assert.equal(fixture.leaseDisposals(),1)
})

test('a detached Agent record is not refreshed after preset-scope acquisition returns',async t=>{
 const fixture=await delayedPresetManager(t)
 fixture.disposeAgent()
 fixture.release.resolve()
 await fixture.attaching
 assert.equal(fixture.manager.agents.size,0)
 assert.equal(fixture.presetReads(),0)
 assert.equal(fixture.globalReads(),0)
 assert.equal(fixture.restrictions(),0)
 assert.equal(fixture.leaseDisposals(),1)
 await fixture.manager.dispose()
})

test('会话作用域已失效但尚未执行清理时，不再读取预设和重建 MCP 限制', async t => {
  const fixture = await delayedPresetManager(t)
  t.after(() => fixture.manager.dispose())
  fixture.agent.ctx.fiber = { uid: null }
  fixture.release.resolve()
  await fixture.attaching
  await fixture.manager.onTools()
  assert.equal(fixture.presetReads(), 0)
  assert.equal(fixture.globalReads(), 0)
  assert.equal(fixture.leaseDisposals(), 1)
})

test('refreshing against tool-discovery restrictions retains every MCP name and its own deny mask',async t=>{
 const dir=await root(t),store=createMcpVisibilityStore(join(dir,'discovery.json'),config),s=server('discovery','alpha')
 const entry={entryId:s.entryId,moduleName:'@deepseek-ai/dsh-mcp-client'}
 const definitions=[{name:'mcp__alpha__read'},{name:'mcp__alpha__write'}]
 const discoveryMask=new Set(['mcp__alpha__write']),mcpMasks=new Set()
 const agent={id:'discovery-session',session:{header:{cwd:dir}},ctx:{
  effect:()=>()=>{},on:()=>()=>{},tools:{restrict:({deny})=>{const mask=new Set(deny);mcpMasks.add(mask);return()=>mcpMasks.delete(mask)}},
 }}
 const visible=()=>definitions.filter(tool=>!discoveryMask.has(tool.name)&&![...mcpMasks].some(mask=>mask.has(tool.name)))
 const ctx={
  agents:{list:()=>[agent],get:id=>id===agent.id?agent:undefined},
  tools:{getAll:scope=>scope===agent?visible():definitions},
  workingDirectory:{get:()=>dir},
  agentPresets:singlePreset('dsh-workbench-coding'),
  pluginInventory:{list:async()=>({entries:[]})},
 }
 await store.change(0,{scope:'session',scopeKey:agent.id,serverKey:s.key,entryId:s.entryId,serverName:s.serverName,all:true,hidden:[],shown:[]})
 const{createMcpManager}=await import('../lib/mcp-manager.js')
 const manager=createMcpManager({ctx,config,store,readServers:()=>[{entry,configuration:{},server:s}]})
 t.after(()=>manager.dispose())
 await manager.start()
 await manager.onTools()

 discoveryMask.clear()
 assert.deepEqual(visible(),[])
 const snapshot=await manager.read(agent.id)
 assert.deepEqual(snapshot.tools.map(({name,visible})=>({name,visible})),[
  {name:'mcp__alpha__read',visible:false},
  {name:'mcp__alpha__write',visible:false},
 ])
})

async function serverSession(t) {
  const dir = await root(t), file = join(dir, 'rules.json')
  const store = createMcpVisibilityStore(file, config)
  const masks = new Set(), direct = new Set()
  const s = server('entry', 'docs'), id = 'demo'
  const x = 'mcp__docs__x', y = 'mcp__docs__y'
  const entry = { entry: {}, server: s }
  const servers = [entry]
  const agent = { id, session: { id, header: { cwd: dir } }, ctx: {
    effect: f => f(), on: () => () => {},
    tools: { restrict({ deny }) { masks.add(deny); return () => masks.delete(deny) } },
  } }
  const ctx = {
    agents: { list: () => [agent] }, workingDirectory: { get: () => dir },
    agentPresets: singlePreset('standard'),
    pluginInventory: { list: async () => ({ entries: [] }) },
    tools: { getAll(scope) {
      const inherited = servers.length ? [x, y] : []
      if (scope !== agent) return inherited.map(name => ({ name }))
      const visible = inherited.filter(name => ![...masks].some(mask => mask.includes(name)))
      return [...new Set([...visible, ...direct])].map(name => ({ name }))
    } },
  }
  const manager = createMcpManager({ ctx, config, store, readServers: () => servers })
  t.after(() => manager.dispose())
  await manager.start()
  return {
    x, y, servers, direct, agent, manager, file, read: () => manager.read(id),
    visible: () => ctx.tools.getAll(agent).map(t => t.name),
    hide: (revision, name) => manager.change({ sessionId: id, scope: 'session', revision, hidden: true,
      target: name ? { kind: 'tool', name, serverKey: s.key } : { kind: 'server', key: s.key } }),
  }
}

test('MCP 规则恢复旧备份或移走文件后，刷新按磁盘修订生效并允许继续保存', async t => {
  const { file, x, y, hide, read, visible } = await serverSession(t)
  await hide(0, x)
  const backup = await readFile(file)
  await hide(1, y)
  assert.deepEqual(visible(), [])
  await writeFile(file, '{')
  assert.equal((await read()).error, 'invalid-state')
  await writeFile(file, backup)
  const restored = await read()
  assert.equal(restored.error, null)
  assert.equal(restored.revision, 1)
  assert.deepEqual(visible(), [y])
  await hide(restored.revision, y)
  await rename(file, file + '.bak')
  const empty = await read()
  assert.equal(empty.revision, 0)
  assert.deepEqual(visible(), [x, y])
  assert.equal((await hide(0, y)).revision, 1)
  assert.deepEqual(visible(), [x])
})

test('启动和会话释放只清理持久层已确认删除、且没有当前实例的会话规则', async t => {
  const file = join(await root(t), 'rules.json')
  const store = createMcpVisibilityStore(file, config)
  const retained = new Set(['closed', 'archived'])
  const sessions = new Map([['live', {}]])
  const agents = new Map([['active', {}]])
  const ctx = {
    sessions: { get: id => sessions.get(id) },
    agents: { list: () => [], get: id => agents.get(id) },
    sessionPersistence: { async stat(id) {
      if (id === 'unknown') throw new Error('unavailable')
      if (id === 'reopened') sessions.set(id, {})
      if (retained.has(id)) return { header: { id } }
    } },
  }
  const rule = { scope: 'session', serverKey: 'unverified', all: false, hidden: ['mcp__docs__x'], shown: [] }
  let revision = 0
  for (const scopeKey of ['deleted', 'closed', 'archived', 'live', 'active', 'unknown', 'reopened']) {
    await store.change(revision++, { ...rule, scopeKey })
  }
  await store.change(revision++, { ...rule, scope: 'project', scopeKey: 'deleted' })
  const manager = createMcpManager({ ctx, config, store, readServers: () => [] })
  t.after(() => manager.dispose())
  await manager.start()
  const remaining = async () => (await store.read()).rules.map(r => r.scope + '/' + r.scopeKey)
  const kept = ['session/archived', 'session/live', 'session/active', 'session/unknown', 'session/reopened', 'project/deleted']
  assert.deepEqual(await remaining(), ['session/closed', ...kept])
  await manager.onDisposed({ id: 'closed' })
  assert.deepEqual(await remaining(), ['session/closed', ...kept])
  retained.delete('closed')
  await manager.onDisposed({ id: 'closed' })
  assert.deepEqual(await remaining(), kept)
  agents.delete('active')
  const remove = store.removeSessions
  store.removeSessions = (...args) => {
    sessions.set('active', {})
    return remove(...args)
  }
  await manager.onDisposed({ id: 'active' })
  assert.deepEqual(await remaining(), kept)
})

test('391.1-6 同键服务器移除再加回，隐藏 X 不会复活旧的整台规则', async t => {
  const { x, y, servers, manager, file, read, visible, hide } = await serverSession(t)
  await hide(0)
  assert.deepEqual(visible(), [])
  const [original] = servers.splice(0)
  await manager.onTools()
  const removed = await read()
  assert.equal(removed.rules[0].stale, true)
  servers.push({ ...original, entry: {} })
  await manager.onTools()
  const restored = await read()
  assert.deepEqual(visible(), [x, y])
  const changed = await hide(restored.revision, x)
  assert.deepEqual(visible(), [y])
  assert.deepEqual(changed.tools.filter(t => t.visible).map(t => t.name), [y])
  const { rules } = await createMcpVisibilityStore(file, config).read()
  assert.equal(rules.length, 1)
  assert.equal(rules[0].all, false)
  assert.deepEqual(rules[0].hidden, [x])
  assert.deepEqual(rules[0].shown, [])
  assert.equal(rules[0].retired, false)
})

test('391.1-7 按需加载的会话工具在调用前后均为已注册、只读，隐藏服务器后仍可见', async t => {
  const { direct, manager, agent, read, hide, visible, x, y } = await serverSession(t)
  const loaded = 'mcp__docs__lookup'
  direct.add(loaded)
  await manager.onTools()
  const check = snapshot => {
    const tool = snapshot.tools.find(t => t.name === loaded)
    assert.ok(tool, '应列出当前会话已加载的工具')
    assert.equal(tool.registered, true)
    assert.equal(tool.restrictable, false)
    assert.equal(tool.visible, true)
    return tool
  }
  const first = await read()
  const tool = check(first)
  assert.deepEqual(first.statistics.rows, [])
  await assert.rejects(hide(first.revision, loaded), { code: 'tool-unavailable' })
  manager.onEvent(agent.session, { type: 'tool/call', time: 1, data: { name: loaded, callId: 'call' } })
  manager.onEvent(agent.session, { type: 'tool/result', time: 2, data: { message: { toolCallId: 'call' } } })
  const called = await read()
  check(called)
  assert.equal(called.statistics.rows[0].serverKey, tool.serverKey)
  assert.equal(called.statistics.rows[0].completed, 1)
  const masked = await hide(called.revision)
  check(masked)
  assert.deepEqual(masked.tools.filter(t => !t.visible).map(t => t.name), [x, y])
  assert.deepEqual(visible(), [loaded])
  const { item, react } = await mountPanels(t, async () => Response.json(masked))
  assert.equal(item(2).disabled, true)
  assert.equal(react.all(node => node.type === 'p' && node.children.includes('mcp.readonly')).length, 1)
  direct.clear()
  await manager.onTools()
  assert.equal((await read()).tools.some(t => t.name === loaded), false)
})

test('391.1-R2-2 隐藏同名继承工具后，会话直接登记仍可见且只读，原规则可独立移除', async t => {
  const { x, direct, manager, agent, hide, read, visible } = await serverSession(t)
  direct.add(x)
  await manager.onTools()
  const masked = await hide(0, x)
  assert.ok(visible().includes(x))
  assert.deepEqual(masked.tools.filter(tool => tool.visible).map(tool => tool.name).sort(), visible().sort())
  assert.equal(masked.tools.filter(tool => tool.name === x).length, 1)
  assert.equal(masked.tools.find(tool => tool.name === x).restrictable, false)
  assert.deepEqual(masked.rules[0].hidden, [x])

  direct.delete(x)
  await manager.onTools()
  const inherited = (await read()).tools.find(tool => tool.name === x)
  assert.equal(inherited.visible, false)
  assert.equal(inherited.restrictable, true)
  direct.add(x)
  await manager.onTools()
  const cleared = await manager.change({ sessionId: agent.id, scope: 'session', revision: masked.revision,
    target: { kind: 'remove', id: masked.rules[0].id }, hidden: false })
  assert.deepEqual(cleared.rules, [])
  direct.delete(x)
  await manager.onTools()
  assert.ok(visible().includes(x))
})

test('391.1-R2-2 隐藏整台后仅同名的直接登记保持可见，其他工具仍隐藏', async t => {
  const { x, y, direct, manager, hide, read, visible } = await serverSession(t)
  await hide(0)
  direct.add(x)
  await manager.onTools()
  const snapshot = await read()
  assert.deepEqual(visible(), [x])
  assert.deepEqual(snapshot.tools.map(({ name, visible, restrictable }) => [name, visible, restrictable]), [
    [x, true, false], [y, false, true],
  ])
})

test('391.1-R2-2 同名只读行按实际可见性展示菜单，不提示显示已可见的工具', async t => {
  const state = panelState()
  const [tool] = state.tools
  Object.assign(tool, { visible: true, restrictable: false, registered: true })
  state.rules.push({ id: 'old', scope: 'session', serverKey: tool.serverKey, hidden: [tool.name], shown: [] })
  const { item, react } = await mountPanels(t, async () => Response.json(state))
  assert.equal(item().disabled, true)
  assert.equal(item(0, true).label, 'mcp.hide')
  assert.equal(react.all(node => node.type === 'td' && node.children.includes('mcp.visible')).length, 1)
  assert.equal(react.all(node => node.type === 'p' && node.children.includes('mcp.readonly')).length, 1)
})

test('391.1-7 PTC 会话 SDK 的按需工具只读，预设绑定仍可切换', async t => {
  const sdk = name => 'interface ToolArgsMap {\n  ' + name + ': unknown;\n}'
  const host = await mcpRowHost(t, { presetRows: { ptc: ['mcp__docs__load_tools'] },
    agents: [{ id: 'ptc-docs', preset: 'ptc' }], ptcSdk: sdk('mcp__docs__load_tools') })
  const [agent] = host.agents
  const original = host.ctx.systemPrompt.assemble
  host.ctx.systemPrompt.assemble = input => input.scope === agent
    ? { sections: [{ name: 'tools:sdk', text: sdk('mcp__docs__lookup') }] }
    : original(input)
  await host.onTools()
  const response = await host.routes.get('/api/dsh-workbench.mcp.state').fetch(
    new Request('http://localhost/api/dsh-workbench.mcp.state?sessionId=ptc-docs'))
  const result = await response.json()
  assert.equal(result.tools.find(t => t.name === 'mcp__docs__load_tools')?.restrictable, true)
  assert.equal(result.tools.find(t => t.name === 'mcp__docs__lookup')?.restrictable, false)
})

test('391.1 可选 MCP 只接受 JSON 和本宿主状态页的写入凭据，拒绝时不改变项目规则', async t => {
  const host = await mcpRowHost(t, { presetRows: { standard: [] }, agents: [{ id: 'S', preset: 'standard' }] })
  const read = async () => (await host.routes.get('/api/dsh-workbench.mcp.state').fetch(
    new Request('http://localhost/api/dsh-workbench.mcp.state?sessionId=S'))).json()
  const page = await read()
  const save = (type, token, projectKey = page.project.key) => host.routes.get('/api/dsh-workbench.mcp.change').fetch(
    new Request('http://localhost/api/dsh-workbench.mcp.change', {
      method: 'POST', headers: { 'content-type': type, ...(token ? { 'x-dsh-workbench-mcp': token } : {}) },
      body: JSON.stringify({ sessionId: 'S', scope: 'project', projectKey, revision: page.revision,
        target: { kind: 'tool', name: 'mcp__global__read' }, hidden: true }),
    }))
  assert.equal((await save('text/plain', page.token)).status, 403)
  assert.equal((await save('application/json')).status, 403)
  assert.equal((await save('application/json', 'wrong')).status, 403)
  assert.equal((await save('application/json', page.token, 'different')).status, 409)
  assert.equal((await read()).revision, page.revision)
  const result = await save('application/json; charset=utf-8', page.token)
  assert.equal(result.status, 200)
  assert.equal((await result.json()).rules[0].scopeKey, page.project.key)
})

test('391.1 可选 MCP 保存连续沿用本页凭据，宿主重启后刷新但不自动重放', async t => {
  let issued = 'first'
  const seen = []
  const { react, item } = await mountPanels(t, async (_, init) => {
    if (!init.body) return Response.json({ ...panelState(), token: issued })
    const value = new Headers(init.headers).get('x-dsh-workbench-mcp')
    seen.push(value)
    if (value !== issued) return Response.json({ error: { code: 'forbidden' } }, { status: 403 })
    return Response.json(panelState())
  })
  await item().run()
  await react.settle()
  issued = 'second'
  await item().run()
  await react.settle()
  assert.deepEqual(seen, ['first', 'first'])
  await item().run()
  await react.settle()
  assert.deepEqual(seen, ['first', 'first', 'second'])
})
