/** 每个 Agent 独立持有限制；运行事件只更新计数和掩码，不扫描历史。 */
import{policyProject}from'./policy-scope.js'
import { guardPresetExcluded } from './guard-presets.js'
import{McpCounters,isMcpName,groupMcpTool,mcpDenyNames,MCP_SHARED,mcpFail,hiddenMcpTools}from'./mcp-state.js'
import{parseToolSdkBindings}from'./tool-sdk-bindings.js'
const UNAVAILABLE_PRESET_CODES=new Set(['agent-preset/not-found','agent-preset/invalid','agent-preset/no-default'])
export function createMcpManager({ctx,config,store,readServers,presets}){
 let state={version:1,revision:0,rules:[]},stateError=null,servers=[],closed=false
 const agents=new Map(),entryHistory=new Map(),retired=new Set(),jobs=new Set(),counters=new McpCounters(config),abort=new AbortController()
 let applyingTools=false,refreshQueue=Promise.resolve(),pendingTools
 // 备份恢复或文件移走都会降低磁盘修订。用本次运行的读写顺序排除迟到的旧读。
 let sequence = 0, published = 0
 function install(next, order = ++sequence) {
  state = next
  published = order
 }
 const track=promise=>{jobs.add(promise);promise.finally(()=>jobs.delete(promise)).catch(()=>{});return promise}
 const skipped = session => {
  const preset = ctx.agentPresets.presetForSession(session)
  return guardPresetExcluded(preset, presets?.patterns) || config.skipPresets.includes(preset)
 }
 const excluded = agent => skipped(agent.session)
 const active = record => !closed && agents.get(record.agent.id) === record && record.agent.ctx.fiber?.uid !== null
 function inventory(){
  const current=readServers();const retireKeys=[]
  for(const item of current){const old=entryHistory.get(item.server.entryId);if(old&&(old.entry.deref()!==item.entry||old.key!==item.server.key)&&!retired.has(old.key)){retired.add(old.key);retireKeys.push(old.key)}entryHistory.set(item.server.entryId,{entry:new WeakRef(item.entry),key:item.server.key})}
  const ids=new Set(current.map(item=>item.server.entryId));for(const[id,old]of entryHistory)if(!ids.has(id)&&!state.rules.some(r=>r.serverKey===old.key))entryHistory.delete(id)
  servers=current.map(item=>item.server)
  if(retireKeys.length&&!closed)track(store.retire(retireKeys).then(next=>{install(next);applyAll()},()=>{stateError='save-failed';applyAll()}))
  return servers
 }
 function deniedTools(record){
  if(excluded(record.agent))return[]
  // 断线下架时仍按当前规则核对曾经隐藏的精确名称，重登前就保留相应限制。
  const known = record.knownNames.isSupersetOf(record.denied) ? record.knownNames : record.knownNames.union(record.denied)
  if(stateError==='invalid-state'||record.error||!record.project)return[...known].sort()
  return mcpDenyNames(state.rules,{projectKey:record.project?.key,sessionId:record.agent.id,servers,known,retired})
 }
 function applyMask(record){
  const deny = deniedTools(record)
  const { agent } = record
  if (deny.length !== record.denied.size || deny.some(name => !record.denied.has(name))) {
   const previous = record.dispose
   // restrict 会同步发出 tools/change，搜索目录此时就要知道新的隐藏范围。
   const hidden = new Set(deny)
   hiddenMcpTools.set(agent, hidden)
   try { record.dispose = deny.length ? agent.ctx.tools.restrict({ deny }) : undefined }
   catch (error) { hiddenMcpTools.set(agent, record.denied); throw error }
   record.denied = hidden
   previous?.()
  }
  record.visibleNames = record.knownNames.difference(record.denied)
 }
 function applyOne(record){
  if(applyingTools||!active(record))return
  applyingTools=true
  try{applyMask(record)}finally{applyingTools=false}
 }
 function scheduleRefresh(action){
  const pending=refreshQueue.then(action)
  refreshQueue=pending.catch(()=>{})
  return track(pending)
 }
 async function scopedMcpNames(scope) {
  const definitions = ctx.tools.getAll(scope)
  const names = new Set(definitions.map(tool => tool.name).filter(isMcpName))
  if (definitions.some(tool => tool.name === 'run_code')) {
   const toolStep = { agent: scope, declarations: definitions }
   const assembly = await ctx.systemPrompt.assemble({ scope, toolStep })
   const sdk = assembly.sections.find(section => section.name === 'tools:sdk')?.text ?? ''
   for (const name of parseToolSdkBindings(sdk)) if (isMcpName(name)) names.add(name)
  }
  return names
 }
 async function presetToolNames(record) {
  const { agent } = record
  const id = ctx.agentPresets.composedPreset(agent.ctx) ?? ctx.agentPresets.presetForSession(agent.session)
  let lease
  try { lease = await ctx.agentPresets.acquireScope(id ?? undefined) }
  catch (error) { if (UNAVAILABLE_PRESET_CODES.has(error?.code)) return []; throw error }
  try {
   if (!active(record)) return []
   return await scopedMcpNames(lease.key)
  } finally { await lease[Symbol.asyncDispose]() }
 }
 async function refreshRecord(record){
  if(!active(record))return
  const presetNames=await presetToolNames(record)
  if(!active(record))return
  const previousKnown=record.knownNames,previousVisible=record.visibleNames,previousDenied=record.denied
  try{
   record.knownNames=new Set([...ctx.tools.getAll(),...presetNames].map(tool=>typeof tool==='string'?tool:tool.name).filter(isMcpName))
   applyOne(record)
  }catch(error){
   record.knownNames=previousKnown;record.visibleNames=previousVisible;record.denied=previousDenied
   throw error
  }
 }
 function refreshOne(record){return scheduleRefresh(()=>refreshRecord(record))}
 function applyAll(){for(const record of agents.values())applyOne(record)}
 function project(record, { force = false, changed = false } = {}) {
  const { agent } = record
  const cwd = ctx.workingDirectory.get(agent.session)
  if (!changed && record.pending?.cwd === cwd) return record.pending.promise
  if (!force && !changed && record.cwd === cwd && record.project && !record.error) return

  // rc.4 在 pre-step 之前捕获工具。目录事件中先同步撤掉旧项目的可见性，
  // 即使刚切回旧目录，也必须等最新一次核对完成。
  if (changed || record.cwd !== cwd) {
   record.project = null
   applyOne(record)
  }
  const pending = { cwd }
  record.pending = pending
  pending.promise = (async () => {
   let resolved = null
   try {
    resolved = await policyProject(cwd, agent.session.header.cwd, config.gitTimeoutMs, abort.signal)
   } catch { /* 无法确认时保持隐藏。 */ }
   if (closed || agents.get(agent.id) !== record || record.pending !== pending) return
   record.pending = null
   record.cwd = cwd
   record.project = resolved
   record.error = resolved ? null : 'scope-unavailable'
   applyOne(record)
  })()
  return pending.promise
 }
 async function attach(agent){
  if(closed||agents.has(agent.id))return
  const record={agent,dispose:null,project:null,cwd:null,error:null,knownNames:new Set(),visibleNames:new Set(),denied:new Set()};agents.set(agent.id,record)
  // 更新插件时会话可以继续运行。会话结束或本行卸载，任一方都要撤下这份监听和工具限制。
  record.detach = agent.ctx.effect(() => () => {
   agents.delete(agent.id)
   if (hiddenMcpTools.get(agent) === record.denied) hiddenMcpTools.delete(agent)
   record.removePreStep?.()
   record.dispose?.()
  }, 'MCP visibility scope')
  record.removePreStep = agent.ctx.on('agent/pre-step', async (_request, next) => {
   if (closed || agents.get(agent.id) !== record) return next()
   await project(record)
   applyOne(record)
   return next()
  }, { prepend: true })
  await project(record);inventory();await refreshOne(record)
 }
 async function load(){
  const order = ++sequence
  try {
   const next = await store.read()
   if (order < published) return
   install(next, order)
   if (state.rules.some(r => retired.has(r.serverKey) && !r.retired)) install(await store.retire([...retired]))
   stateError = null
  } catch {
   if (order < published) return
   published = order
   stateError = 'invalid-state'
  }
  inventory()
  applyAll()
 }
 async function removeDeleted(sessionId) {
  if (!ctx.sessionPersistence || stateError || closed) return
  const live = id => ctx.sessions.get(id) || ctx.agents.get(id)
  const ids = new Set(state.rules.filter(rule => rule.scope === 'session'
    && (sessionId === undefined || rule.scopeKey === sessionId)).map(rule => rule.scopeKey))
  const deleted = new Set()
  for (const id of ids) {
   if (closed) return
   if (live(id)) continue
   try {
    if (await ctx.sessionPersistence.stat(id) === undefined && !live(id)) deleted.add(id)
   } catch { /* 无法确认已删除时保留该会话的规则。 */ }
  }
  if (!deleted.size || closed) return
  try {
   install(await store.removeSessions(deleted, () => {
    if (closed || [...deleted].some(live)) mcpFail('session-unavailable')
   }))
   applyAll()
  } catch (error) {
   if (!closed && error.code !== 'session-unavailable') stateError = 'save-failed'
  }
 }
 function onTools(){
  if(closed||applyingTools)return
  // 同批登记、撤销共用一次排队。开始读取后再有变化，另排一次取最新清单。
  return pendingTools ??= scheduleRefresh(async () => {
   pendingTools = undefined
   if (closed) return
   inventory()
   for (const record of agents.values()) await refreshRecord(record)
  })
 }
 return{
  counters,agents,refreshExclusions:applyAll,
  async start(){await load();for(const agent of ctx.agents.list())await attach(agent);await removeDeleted()},
  onDisposed: session => track(removeDeleted(session.id)),
  attach:agent=>track(attach(agent)),onTools,
  onEvent(session,event){if(closed)return
   if(event.type==='tool/result')return counters.result(session.id,event.data,event.time)
   if(event.type==='agent-preset/selected'){const record=agents.get(session.id);if(record)return track(refreshOne(record));return}
   if (event.type === 'workspace-root/change') {
    const record = agents.get(session.id)
    if (record) return track(project(record, { changed: true }))
    return
   }
   if(skipped(session))return
   if(event.type==='tool/call'&&isMcpName(event.data.name))counters.call(session.id,event.data,event.time,groupMcpTool(event.data.name,servers)??(MCP_SHARED.includes(event.data.name)?'resources':'unverified'))
  },
  async read(sessionId){
   await load()
   const missing=state.rules.filter(r=>!r.retired&&!['resources','unverified'].includes(r.serverKey)&&!servers.some(s=>s.key===r.serverKey)).map(r=>r.serverKey)
   if(missing.length){for(const key of missing)retired.add(key);try{install(await store.retire(missing))}catch{stateError='save-failed'}applyAll()}
   let record=sessionId?agents.get(sessionId):[...agents.values()].find(r=>!excluded(r.agent))??agents.values().next().value
   if(sessionId&&!record){const agent=ctx.agents.get(sessionId);if(agent){await attach(agent);record=agents.get(sessionId)}}
   if(record)await project(record,{force:true})
   const inventoryState=await ctx.pluginInventory.list(),phase=new Map(inventoryState.entries.map(r=>[String(r.entryId),r]))
   // 保留会话实际清单，不能只按名字合并后就丢掉来源。
   let scoped = new Set()
   if (record && !excluded(record.agent)) {
    try {
     scoped = await scopedMcpNames(record.agent)
    } catch (error) {
     if (error?.code !== 'TOOL_REGISTRY_UNAVAILABLE') throw error
    }
   }
   const names = new Set(record?.knownNames)
   for (const name of scoped) names.add(name)
   const toolRows = [...names].map(name => {
    // rc.4 的 restrict 只限制继承项。继承项被隐藏后仍可见的同名工具是会话自己的登记。
    const inheritedVisible = record.visibleNames.has(name)
    const direct = !inheritedVisible && scoped.has(name)
    const serverKey = groupMcpTool(name, servers) ?? (MCP_SHARED.includes(name) ? 'resources' : 'unverified')
    return { name, serverKey, registered: true, visible: inheritedVisible || direct, restrictable: !direct }
   })
   return{revision:state.revision,error:stateError,scopeError:sessionId&&!record?'session-unavailable':record?.error??null,sessionId:record?.agent.id??null,project:record?.project??null,excluded:record?excluded(record.agent):false,sessions:[...agents.keys()].map(id=>({id})),servers:servers.map(s=>({...s,enabled:phase.get(s.entryId)?.enabled??s.enabled,phase:phase.get(s.entryId)?.fiberPhase??'unloaded'})),tools:toolRows,statistics:counters.snapshot(),rules:state.rules.filter(r=>record&&(r.scope==='session'?r.scopeKey===record.agent.id:r.scopeKey===record.project?.key)).map(r=>({...r,stale:r.retired||retired.has(r.serverKey)||!['resources','unverified'].includes(r.serverKey)&&!servers.some(s=>s.key===r.serverKey)}))}
  },
  async change(body){
   if(closed)mcpFail('disabled');await load();if(stateError)mcpFail(stateError)
   const record=agents.get(body.sessionId);if(!record)mcpFail('session-unavailable')
   if(!['project','session'].includes(body.scope)||!Number.isSafeInteger(body.revision)||typeof body.hidden!=='boolean'||!body.target||typeof body.target!=='object'||Array.isArray(body.target))mcpFail('invalid-input')
   const { target } = body
   const scopeKey = body.scope === 'project' ? body.projectKey : record.agent.id
   const checkTarget = () => {
    if (closed || agents.get(body.sessionId) !== record) mcpFail('session-unavailable')
    if (excluded(record.agent)) mcpFail('excluded')
    if (record.error) mcpFail(record.error)
    if (body.scope !== 'project') return
    if (!record.project) mcpFail('scope-unavailable')
    if (scopeKey !== record.project.key || ctx.workingDirectory.get(record.agent.session) !== record.cwd) mcpFail('scope-changed')
   }
   await project(record, { force: true })
   checkTarget()
   // 工作目录字符串未变时，目录链接也可能在写入队列中改指了另一个项目。
   const beforePublish = async () => {
    if (body.scope === 'project') await project(record, { force: true })
    checkTarget()
   }
   const known = record.knownNames
   if (target.kind === 'remove') {
    if (Object.keys(target).some(k => !['kind', 'id'].includes(k)) ||
      !state.rules.some(r => r.id === target.id && r.scope === body.scope && r.scopeKey === scopeKey)) mcpFail('invalid-input')
    install(await store.remove(body.revision, target.id, beforePublish))
   }
   else{
    let serverKey,name,server
    if(target.kind==='server'){if(Object.keys(target).some(k=>!['kind','key'].includes(k)))mcpFail('invalid-input');server=servers.find(s=>s.key===target.key);if(!server||!server.bulk||!server.serverName||server.serverName.includes('__'))mcpFail('unverified');serverKey=server.key}
    else if(target.kind==='tool'){if(Object.keys(target).some(k=>!['kind','name','serverKey'].includes(k)))mcpFail('invalid-input');name=target.name;if(!isMcpName(name)||!known.has(name))mcpFail('tool-unavailable');serverKey=groupMcpTool(name,servers)??(MCP_SHARED.includes(name)?'resources':'unverified');if(target.serverKey!==undefined&&target.serverKey!==serverKey)mcpFail('tool-unavailable');server=servers.find(s=>s.key===serverKey)}
    else mcpFail('invalid-input')
    // 重装可能得到同一个键。失效的整台规则和例外都不属于这次操作。
    const previous = retired.has(serverKey) ? undefined : state.rules.find(r =>
     !r.retired && r.scope === body.scope && r.scopeKey === scopeKey && r.serverKey === serverKey)
    const rule = {
     scope: body.scope, scopeKey, serverKey, entryId: server?.entryId ?? null, serverName: server?.serverName ?? null,
     all: previous?.all ?? false, hidden: [...previous?.hidden ?? []], shown: [...previous?.shown ?? []],
    }
    if(target.kind==='server'){rule.all=body.hidden;rule.hidden=[];rule.shown=[]}
    else if(body.hidden){rule.shown=rule.shown.filter(n=>n!==name);if(!rule.all&&!rule.hidden.includes(name))rule.hidden.push(name)}
    else{rule.hidden=rule.hidden.filter(n=>n!==name);if(rule.all&&!rule.shown.includes(name))rule.shown.push(name)}
    install(await store.change(body.revision,rule,beforePublish));retired.delete(serverKey)
   }
   applyAll();return this.read(body.sessionId)
  },
  async dispose(){
   closed=true
   abort.abort()
   await Promise.allSettled([...jobs])
   await Promise.all([...agents.values()].map(record=>record.detach()))
   agents.clear()
   await store.dispose()
  },
 }
}
