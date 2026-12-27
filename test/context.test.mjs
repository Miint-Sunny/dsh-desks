import test from 'node:test'
import assert from 'node:assert/strict'
import { officialSpace } from '../lib/compaction-policy.js'
import { parseContextConfig } from '../lib/context-config.js'
import { summarizeContext } from '../lib/context-stats.js'
import { createContextStore } from '../lib/context-store.js'
import { idleThresholds } from '../src/client/context-model.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLifeReader } from '../lib/compaction.js'
import { parseCompactionConfig } from '../lib/compaction-config.js'
import { writeDigest } from './fixtures/usage/digest-files.mjs'
import { createWindow } from './react-harness.mjs'
const contextFeatures = { has: id => id === 'compaction', subscribe: () => () => {} }
const config = parseContextConfig({ timeZone: 'UTC', chunkEvents: 2 })
const estimateMessage = message => message.content.reduce((n,b)=>n+(b.type==='text'||b.type==='reasoning'?b.text.length:0),0)
function fixture() {
 const events=[]; const add=(type,data,extra={})=>events.push({seq:events.length,time:Date.parse('2026-11-06T10:00:00Z')+events.length,type,data,...extra})
 add('system/message',{message:{role:'system',content:[{type:'text',text:'secret-system'}]}})
 add('request/header',{header:{config:{provider:'fixture',model:'fixture',maxTokens:100},tools:[]}})
 add('request/context',{provider:'fixture',model:'fixture',contextWindow:100000})
 add('user/message',{role:'user',content:[{type:'text',text:'secret-user'}],source:{kind:'user-rpc'}},{surfaceOp:'append'})
 add('assistant/message',{message:{role:'assistant',content:[{type:'text',text:'answer'}]},usage:{inputTokens:24}},{surfaceOp:'append'})
 return {header:{id:'fixture'},inheritedEventCount:0,cursor:events.length-1,events}
}
test('实际输入只对应本次请求之前的估算，当前 surface 包含响应且不泄露原文',async()=>{
 const result=await summarizeContext(fixture(),{config,estimateMessage})
 assert.equal(result.lastRequest.actual,24);assert.equal(result.lastRequest.raw,24)
 assert.equal(result.lastRequest.calibration,'aligned');assert.equal(result.current.raw,30)
 assert.equal(result.current.afterLastRequest,true);assert.equal(result.current.parts.sys,13)
 assert(!JSON.stringify(result).includes('secret-'))
})
test('替换去掉旧消息，继承调用仍计数，压缩次数只算自有事件，附件不按 base64 估算',async()=>{
 const obs=fixture(), es=obs.events;obs.inheritedEventCount=es.length
 es.push({seq:es.length,time:es[0].time,type:'tool/call',data:{name:'look',callId:'old'}})
 obs.inheritedEventCount=es.length
 es.push({seq:es.length,time:es[0].time,type:'compaction/summary',data:{}})
 es.push({seq:es.length,time:es[0].time,type:'user/message',surfaceOp:{op:'replace',startSeq:3,endSeq:4},data:{role:'user',source:{kind:'compact-checkpoint'},content:[{type:'text',text:'sum'}]}})
 es.push({seq:es.length,time:es[0].time,type:'user/message',surfaceOp:'append',data:{role:'user',source:{kind:'user-rpc'},content:[{type:'image',data:'do-not-count-this-secret-data'}]}})
 const result=await summarizeContext(obs,{config,estimateMessage})
 assert.equal(result.current.parts.comp,3);assert.equal(result.current.parts.msg,0)
 assert.equal(result.compactions.count,1);assert.equal(result.current.unknownMedia,1)
 assert(!JSON.stringify(result).includes('do-not-count'))
})
test('连续压缩按可见顺序移除上次保留的尾部，在下一请求校准前生效', async () => {
  const obs = fixture(), events = obs.events
  const add = (type, data, extra) => events.push({ seq: events.length, time: events[0].time + events.length, type, data, ...extra })
  const compact = (shadowedSeqs, text) => {
    const startSeq = shadowedSeqs[0], endSeq = shadowedSeqs.at(-1)
    const compactionId = 'summary-' + events.length
    add('compaction/start', { compactionId, turn: null })
    add('compaction/summary', { compactionId, shadowedSeqs, shadowedRange: { start: startSeq, end: endSeq } })
    add('user/message', { role: 'user', source: { kind: 'compact-checkpoint', compactionId }, content: [{ type: 'text', text }] },
      { surfaceOp: { op: 'replace', startSeq, endSeq }, sourceEventSeqs: [events.length - 2, events.length - 1, ...shadowedSeqs] })
    add('compaction/end', { compactionId, turn: null })
  }
  compact([3], 'sum')
  add('user/message', { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'next' }] }, { surfaceOp: 'append' })
  add('assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }, { surfaceOp: 'append' })
  compact([7, 4, 9], 'new')
  add('assistant/message', { message: { role: 'assistant', content: [] }, usage: { inputTokens: 18 } }, { surfaceOp: 'append' })
  obs.cursor = events.length - 1
  const measure = () => ({ nodes: [0, 13, 10, 15].map(seq => ({ seq })), totalTokens: 18 })
  const result = await summarizeContext(obs, { config, estimateMessage, measure })
  assert.equal(result.lastRequest.raw, 18)
  assert.equal(result.lastRequest.calibration, 'aligned')
  assert.equal(result.display.parts.msg, 2)
  assert.equal(result.display.parts.comp, 3)
})
test('偏差过大或缺实际用量时不校准，缺窗口或输出预算不造压缩线',async()=>{
 const obs=fixture();obs.events.at(-1).data.usage.inputTokens=1000
 let result=await summarizeContext(obs,{config,estimateMessage});assert.equal(result.lastRequest.calibration,'divergent');assert.equal(result.lastRequest.scaledParts,null)
 delete obs.events.at(-1).data.usage;delete obs.events[1].data.header.config.maxTokens
 result=await summarizeContext(obs,{config,estimateMessage});assert.equal(result.lastRequest,null);assert.equal(result.threshold.tokens,null)
})
test('工具增减交给估算器，清空定义后保留校准，图片和未知扩展仍不估算', async () => {
  const obs = fixture()
  const add = (type, data, surfaceOp) => obs.events.push({ type, data, seq: obs.events.length, time: obs.events[0].time + obs.events.length, surfaceOp })
  const seen = []
  const meter = message => {
    if (message.role !== 'developer') return estimateMessage(message)
    seen.push(...message.content.map(block => block.type))
    return message.content.length * 10
  }
  for (const type of ['tool-addition', 'tool-removal']) {
    const adding = type === 'tool-addition', headerSeq = obs.events.length
    add('request/header', { reason: 'change', header: { config: { provider: 'fixture', model: 'fixture' }, ...(adding ? { tools: [{ name: 'read' }] } : {}) } })
    add('developer/message', { ...(adding ? { headerSeq } : {}), message: { role: 'developer', source: { kind: 'tool-registry' }, content: [{ type, toolName: 'read' }] } }, 'append')
  }
  add('assistant/message', { message: { role: 'assistant', content: [] }, usage: { inputTokens: 50 } }, 'append')
  obs.cursor = obs.events.length - 1
  const result = await summarizeContext(obs, { config, estimateMessage: meter })
  assert.deepEqual(seen, ['tool-addition', 'tool-removal'])
  assert.equal(result.current.unknownMedia, 0)
  assert.equal(result.tools.total, 0)
  assert.equal(result.lastRequest.calibration, 'aligned')
  add('user/message', { role: 'user', content: [{ type: 'image' }, { type: 'extension' }] }, 'append')
  obs.cursor++
  assert.equal((await summarizeContext(obs, { config, estimateMessage: meter })).current.unknownMedia, 2)
})

test('上下文提示区分高于和低于中位数，历史中位绝对偏差为零时也一样', async () => {
  const { loadClient } = await import('./react-harness.mjs')
  const client = loadClient(new URL('../lib/client.js', import.meta.url))
  const caption = client.get('contextCaption')
  for (const prior of [[90000, 100000, 110000], [100000, 100000, 100000]]) {
    for (const input of [10000, 190000]) {
      const events = [...prior, input].map((inputTokens, seq) => ({
        seq, type: 'assistant/message', time: Date.UTC(2026, 10, 1 + seq), surfaceOp: 'append',
        data: { message: { role: 'assistant', content: [] }, usage: { inputTokens } },
      }))
      const data = await summarizeContext({ header: { id: 's' }, events, cursor: 3, inheritedEventCount: 0 }, { config, estimateMessage })
      assert.equal(data.baseline.anomaly, true)
      for (const [locale, below, above] of [['ZH', '低于', '高于'], ['EN', 'below', 'above']]) {
        const copy = client.get('CONTEXT_' + locale)
        const text = elementText(caption({ data, t: key => copy[key] }))
        assert.ok(text.includes(input < 100000 ? below : above), text)
      }
    }
  }
})
test('缓存同一观察只聚合一次，更新 cursor 后重算，始终释放 lease',async()=>{
 let cursor=1,disposed=0,aggregated=0
 const query={async observeSession(){return{source:'live',header:{id:'a'},cursor,events:[],[Symbol.dispose](){disposed++}}}}
 const store=createContextStore({sessionQuery:query,config,aggregate:async lease=>{aggregated++;return{cursor:lease.cursor}}})
 assert.equal((await store.read('a')).cursor,1);await store.read('a');assert.equal(aggregated,1);assert.equal(disposed,2)
 cursor=2;assert.equal((await store.read('a')).cursor,2);assert.equal(aggregated,2);assert.equal(disposed,3);await store.dispose()
})
test('聚合失败和取消释放观察，排队请求可取消，卸载等待已有读取',async()=>{
 let release,entered,disposed=0;const ready=new Promise(r=>entered=r),pending=new Promise(r=>release=r)
 const store=createContextStore({sessionQuery:{async observeSession(){return{source:'live',header:{id:'a'},cursor:1,events:[],[Symbol.dispose](){disposed++}}}},config:{...config,maxConcurrentReads:1},aggregate:async(_lease,{signal})=>{entered();await pending;signal.throwIfAborted();return{}}})
 const first=store.read('a');await ready;const cancel=new AbortController();const queued=store.read('b',cancel.signal);cancel.abort();await assert.rejects(queued)
 const stopping=store.dispose();release();await assert.rejects(first);await stopping;assert.equal(disposed,1)
})
test('上下文配置拒绝无效比例、限额与时区',()=>{
 for(const bad of [{calibrationTolerance:-1},{maxConcurrentReads:0},{chunkEvents:0},{timeZone:'bad/time'},{defaultThresholdRatio:2},{historyLimit:0}])assert.throws(()=>parseContextConfig(bad))
})

test('上下文路由拒绝多余参数和路径，失败响应不带内部信息',async()=>{
 const {applyContextRoutes}=await import('../lib/context.js');let route,read=0
 applyContextRoutes({connection:{fetch:{register(value){route=value;return()=>{}}}}},{async read(){read++;throw new Error('/private/secret')}})
 for(const query of ['','sessionId=a&sessionId=b','sessionId=../x','sessionId=a&path=x'])assert.equal((await route.fetch(new Request('http://local/api?'+query))).status,400)
 assert.equal(read,0);const response=await route.fetch(new Request('http://local/api?sessionId=a'));assert.equal(response.status,500);assert.deepEqual(await response.json(),{error:{code:'context-read-failed'}})
})

test('只有已提交的摘要替换计入压缩次数，失败的摘要生成不算压缩',async()=>{
 const obs=fixture();obs.events.push({seq:5,time:obs.events[0].time,type:'compaction/summary',data:{}})
 const result=await summarizeContext(obs,{config,estimateMessage});assert.equal(result.compactions.count,0);assert.equal(result.compactions.lastReduction,null)
})

test('只报告输出用量的响应不能当成实际输入零，真实零输入不报偏差',async()=>{
 const obs=fixture();obs.events.at(-1).data.usage={outputTokens:3}
 let result=await summarizeContext(obs,{config,estimateMessage});assert.equal(result.lastRequest,null)
 obs.events=[{seq:0,time:0,type:'assistant/message',surfaceOp:'append',data:{message:{role:'assistant',content:[]},usage:{inputTokens:0}}}];obs.cursor=0
 result=await summarizeContext(obs,{config,estimateMessage});assert.equal(result.lastRequest.calibration,'aligned')
})

test('上下文资源地址拒绝坏转义与路径，普通 guide 使用所在会话',async()=>{
 const {contextAddressSession}=await import('../src/client/context.js')
 assert.equal(contextAddressSession('sidebar://wbcontext','session-a'),'session-a')
 assert.equal(contextAddressSession('dsh-resource://wbcontext/session-a'),'session-a')
 for(const address of ['dsh-resource://wbcontext/%','dsh-resource://wbcontext/..%2Fprivate','dsh-resource://wbcontext/'])assert.equal(contextAddressSession(address),undefined)
})

test('路由切换后的窗口未记录时不沿用旧窗口，最近实际用量保留自己的路由',async()=>{
 const obs=fixture();obs.events.push({seq:5,time:1,type:'request/header',data:{header:{config:{provider:'next',model:'next',maxTokens:200},tools:[]}}});obs.cursor=5
 const result=await summarizeContext(obs,{config,estimateMessage})
 assert.equal(result.model,'next');assert.equal(result.window,null);assert.equal(result.threshold.tokens,null)
 assert.equal(result.lastRequest.model,'fixture');assert.equal(result.lastRequest.window,100000)
})

test('同一路由的新请求系列保留窗口，并用于下一次实际请求的压缩线',async()=>{
 const obs=fixture(),header=structuredClone(obs.events.find(e=>e.type==='request/header').data)
 obs.events.push({seq:obs.events.length,time:1,type:'request/header',data:{...header,reason:'series'}})
 obs.events.push({seq:obs.events.length,time:2,type:'assistant/message',surfaceOp:'append',data:{message:{role:'assistant',content:[]},usage:{inputTokens:25}}});obs.cursor=obs.events.length-1
 const result=await summarizeContext(obs,{config,estimateMessage});assert.equal(result.window,100000);assert.equal(result.lastRequest.window,100000);assert.notEqual(result.threshold.tokens,null)
})

function richFixture() {
 const events=[];const add=(type,data,extra={})=>events.push({seq:events.length,time:Date.parse('2026-11-06T10:00:00Z')+events.length*1000,type,data,...extra})
 const user=(kind,text,source={})=>add('user/message',{role:'user',content:[{type:'text',text}],source:{kind,...source}},{surfaceOp:'append'})
 add('system/message',{message:{role:'system',content:[{type:'text',text:'s'.repeat(10)}]}})
 add('request/header',{header:{config:{provider:'go',model:'flash',maxTokens:384000},tools:[{name:'read',description:'x'.repeat(396)},{name:'mcp__github__get',description:'x'.repeat(796)},{name:'mcp__github__put',description:'x'.repeat(396)},{name:'mcp__fetch__fetch',description:'x'.repeat(796)}]}})
 add('request/context',{provider:'go',model:'flash',contextWindow:1000000})
 user('agent-instructions','m'.repeat(20),{changes:[{action:'add',path:'/home/x/AGENTS.md'},{action:'add',path:'/repo/CLAUDE.md'}]})
 user('skill-catalog','c'.repeat(30),{entries:[{name:'alpha',description:'secret-desc'},{name:'beta',description:'secret-desc'}]})
 user('skill-invocation','i'.repeat(40),{name:'alpha'})
 user('runtime-context','r'.repeat(5))
 user('time-context','t'.repeat(5))
 user('subagent-report','b'.repeat(50))
 user('tool-jobs','o'.repeat(60))
 user('user','u'.repeat(70))
 add('tool/call',{name:'mcp__github__get',callId:'c1'})
 add('tool/call',{name:'read',callId:'c2'})
 add('tool/result',{message:{role:'tool',toolCallId:'c1',source:{kind:'tool',callId:'c1'},content:[{type:'text',text:'q'.repeat(80)}]}},{surfaceOp:'append'})
 add('assistant/message',{message:{role:'assistant',content:[{type:'reasoning',text:'k'.repeat(90)},{type:'text',text:'a'.repeat(100)}]},usage:{inputTokens:400,cacheReadTokens:300}},{surfaceOp:'append'})
 return {header:{id:'rich',agentPreset:'standard'},inheritedEventCount:0,cursor:events.length-1,events,projections:{values:{contextPressure:{contextWindow:1000000,pressureTokens:700,projectedTokens:900}}}}
}
test('上下文页的分项：工具定义按内置和 MCP 分，注入按来源分，原文不外泄',async()=>{
 const result=await summarizeContext(richFixture(),{config,estimateMessage})
 const p=result.current.parts
 assert.equal(p.sys,10);assert.equal(p.mem,20);assert.equal(p.skill,70);assert.equal(p.rt,10);assert.equal(p.sub,50);assert.equal(p.other,60)
 assert.equal(p.msg,170);assert.equal(p.reas,90);assert.equal(p.res,80)
 assert(p.builtin>90&&p.builtin<130);assert(p.mcp>480&&p.mcp<560)
 assert(!JSON.stringify(result).includes('secret-desc'))
})
test('分组：MCP 按服务器汇总并记未调用，技能和记忆文件只有名字',async()=>{
 const result=await summarizeContext(richFixture(),{config,estimateMessage})
 const github=result.groups.mcp.find(g=>g.server==='github'),fetch=result.groups.mcp.find(g=>g.server==='fetch')
 assert.equal(github.tools,2);assert.equal(github.unused,1);assert.equal(fetch.tools,1);assert.equal(fetch.unused,1)
 assert.equal(result.groups.mcp[0].server,'github')
 assert.deepEqual(github.rows.map(r=>[r.name,r.calls]),[['mcp__github__get',1],['mcp__github__put',0]])
 assert.deepEqual(result.groups.builtin.map(r=>[r.name,r.calls]),[['read',1]])
 assert.deepEqual(result.groups.skills,{catalog:2,loaded:['alpha']})
 assert.deepEqual(result.groups.memory,['/home/x/AGENTS.md','/repo/CLAUDE.md'])
})
test('已用和窗口取官方投影，和输入框旁边的圆环一样',async()=>{
 const result=await summarizeContext(richFixture(),{config,estimateMessage})
 assert.equal(result.pressure.used,900);assert.equal(result.pressure.window,1000000);assert.equal(result.pressure.percent,0)
 const obs=richFixture();obs.projections.values.contextPressure={contextWindow:1000,pressureTokens:505};const second=await summarizeContext(obs,{config,estimateMessage})
 assert.equal(second.pressure.used,505);assert.equal(second.pressure.percent,51)
 const none=richFixture();delete none.projections;const third=await summarizeContext(none,{config,estimateMessage})
 assert.equal(third.pressure.used,third.current.officialTokens);assert.equal(third.pressure.window,1000000)
})
test('压缩能清掉的部分：对话、工具结果、推理和后来的注入算，工具定义、系统提示词、记忆文件、技能、运行时上下文不算',async()=>{
 const result=await summarizeContext(richFixture(),{config,estimateMessage})
 const d=result.display
 const blue=['res','reas','msg','comp','sub','other'].reduce((n,k)=>n+d.parts[k],0)
 assert.equal(d.reducible,blue+d.since)
 assert.equal(result.lastRequest.calibration,'divergent')
 assert.equal(d.gap,result.lastRequest.actual-result.lastRequest.raw)
})
test('估算对得上时按实际值缩放，上次请求之后单独一行',async()=>{
 const obs=fixture()
 obs.events.push({seq:obs.events.length,time:obs.events[0].time+99,type:'user/message',surfaceOp:'append',data:{role:'user',source:{kind:'user-rpc'},content:[{type:'text',text:'later-msg!'}]}})
 obs.cursor=obs.events.length-1
 const result=await summarizeContext(obs,{config,estimateMessage})
 const d=result.display
 assert.equal(d.gap,null);assert.deepEqual(d.parts,result.lastRequest.scaledParts);assert.equal(d.since,16)
})
test('未调用的工具按行分开，和这一行同一个比例',async()=>{
 const loose=parseContextConfig({timeZone:'UTC',chunkEvents:2,calibrationTolerance:.9})
 const obs=richFixture();obs.events.find(e=>e.type==='request/header').data.header.tools.push({name:'write',description:'x'.repeat(396)})
 const result=await summarizeContext(obs,{config:loose,estimateMessage}),d=result.display
 assert.equal(result.lastRequest.calibration,'aligned');assert.equal(d.ratio,result.lastRequest.ratio);assert(d.ratio<1)
 const uncalled=result.tools.rows.filter(t=>t.calls===0),sum=list=>list.reduce((n,t)=>n+t.tokens,0)
 assert.equal(d.unused.mcp.n,2);assert.equal(d.unused.builtin.n,1)
 assert.equal(d.unused.mcp.tokens,Math.round(sum(uncalled.filter(t=>t.name.startsWith('mcp__')))*d.ratio))
 assert.equal(d.unused.builtin.tokens,Math.round(sum(uncalled.filter(t=>t.name==='write'))*d.ratio))
 const divergent=(await summarizeContext(richFixture(),{config,estimateMessage})).display
 assert.equal(divergent.ratio,1);assert.equal(divergent.unused.mcp.n,2);assert.equal(divergent.unused.builtin.n,0)
})
test('各工具分开估算的和超过这一行时，未调用的数字不超过这一行',async()=>{
 const obs=richFixture();obs.events.find(e=>e.type==='request/header').data.header.tools=Array.from({length:20},(_,i)=>({name:`mcp__a__a${String.fromCharCode(97+i)}`}))
 const d=(await summarizeContext(obs,{config,estimateMessage})).display
 assert.equal(d.unused.mcp.n,20);assert.equal(d.unused.mcp.tokens,d.parts.mcp)
})
test('压缩记录：按类型分，带前后大小；失败的也记',async()=>{
 const obs=richFixture(),es=obs.events,t=es[0].time
 const add=(type,data,extra={})=>es.push({seq:es.length,time:t+es.length*1000,type,data,...extra})
 add('compaction/start',{compactionId:'c1',turn:null})
 add('compaction/summary',{compactionId:'c1',shadowedTokenCount:500,provider:'go',model:'flash',usage:{inputTokens:10,cacheReadTokens:700,outputTokens:50}})
 add('compaction/end',{compactionId:'c1',turn:null})
 add('compaction/start',{compactionId:'c2',turn:{id:'t'}})
 add('compaction/end',{compactionId:'c2',turn:{id:'t'},error:{message:'429 capacity'}})
 add('compaction/start',{compactionId:'c3',turn:null,sourceCommandId:'cmd'})
 add('compaction/summary',{compactionId:'c3',sourceCommandId:'cmd',shadowedTokenCount:9,provider:'go',model:'flash'})
 add('compaction/end',{compactionId:'c3',turn:null,sourceCommandId:'cmd'})
 add('assistant/message',{message:{role:'assistant',content:[{type:'text',text:'after'}]},usage:{inputTokens:50,cacheReadTokens:150}},{surfaceOp:'append'})
 obs.cursor=es.length-1
 const {records}=await summarizeContext(obs,{config,estimateMessage})
 assert.deepEqual(records.map(r=>[r.kind,r.ok]),[['idle',true],['auto',false],['manual',true]])
 assert.equal(records[0].before,700);assert.equal(records[0].shadowed,500);assert.deepEqual(records[0].usage,{input:10,rd:700,wr:0,out:50})
 assert.equal(records[2].after,200);assert.equal(records[0].after,null)
 assert.equal(records[1].error,'429 capacity')
})
test('计价函数把当前模型每百万 token 的价和压缩记录的费用带上',async()=>{
 const price=rows=>rows.map(r=>({...r,cur:'USD',costIn:r.input/1e6,costRd:r.rd/1e6*.02,costOut:r.out/1e6*4,c:r.input/1e6+r.rd/1e6*.02+r.out/1e6*4}))
 const obs=richFixture(),es=obs.events,t=es[0].time
 es.push({seq:es.length,time:t+99000,type:'compaction/start',data:{compactionId:'c1',turn:null}})
 es.push({seq:es.length,time:t+99001,type:'compaction/summary',data:{compactionId:'c1',shadowedTokenCount:5,provider:'go',model:'flash',usage:{inputTokens:1000000,outputTokens:1000000}}})
 es.push({seq:es.length,time:t+99002,type:'compaction/end',data:{compactionId:'c1',turn:null}})
 const result=await summarizeContext(obs,{config,estimateMessage,price})
 assert.deepEqual(result.prices,{miss:1,hit:.02,out:4,cur:'USD'})
 assert.equal(result.records[0].cur,'USD')
 assert.equal(result.records[0].cost,5)
})
test('闲时压缩阈值档位不依赖模型输出上限',()=>{
 assert.deepEqual(idleThresholds({min:100_000,step:100_000,max:700_000}),[100_000,200_000,300_000,400_000,500_000,600_000,700_000])
})
test('模型没有官方线时上下文页仍显示闲时阈值档位',async t=>{
 const page=await lifePage(t,[[2,40,40],[10,2,2]])
 assert.deepEqual(page.idleOptions,['off','100000','200000','300000','400000','500000','600000','700000'])
})

test('C-007 记忆文件只显示最后两段，Windows 的反斜杠路径也一样',async t=>{
 const {loadClient,textOf}=await import('./react-harness.mjs')
 const client=loadClient(new URL('../lib/client.js',import.meta.url))
 const react=client.react,data={groups:{memory:['C:\\Users\\me\\repo\\AGENTS.md','/home/me/repo/CLAUDE.md']},display:{ratio:1}}
 react.mount(react.React.createElement(react.React.Fragment,null,client.get('contextExpansion')('mem',data,key=>key)))
 t.after(()=>react.unmount())
 assert.deepEqual(react.all(n=>n.props.className==='dwb-ctx-kid').map(textOf),['repo/AGENTS.md','repo/CLAUDE.md'])
})

test('TC-007 压缩中连续两次查到的还是压缩中，照样每 2 秒接着查，查到完成为止',async t=>{
 const {loadClient,textOf}=await import('./react-harness.mjs')
 const snapshot=await summarizeContext(fixture(),{config,estimateMessage})
 const states=['compacting','compacting','compacting','done'],seen=[]
 const comp=state=>({runtime:state==='done'?{state,at:Date.parse('2026-11-06T10:05:00Z'),before:5000,after:2000}:{state},settings:{idle:null,idleMinutes:30},root:false,live:true,presets:[],defaultPreset:'default'})
 const fetch=async url=>{
  const path=String(url)
  if(path.startsWith('/api/dsh-workbench.context?'))return new Response(JSON.stringify(snapshot),{status:200})
  if(path.startsWith('/api/dsh-workbench.compaction?')){const state=states[Math.min(seen.length,states.length-1)];seen.push(state);return new Response(JSON.stringify(comp(state)),{status:200})}
  throw new Error('没准备的请求 '+path)
 }
 // 只给包换计时器，测试自己拨钟，不真等 2 秒。
 const timers=new Map();let now=0,ids=0
 const setTimeout=(fn,ms)=>{timers.set(++ids,{fn,at:now+ms});return ids}
 const clearTimeout=id=>{timers.delete(id)}
 const client=loadClient(new URL('../lib/client.js',import.meta.url),{fetch,setTimeout,clearTimeout,document:createWindow()})
 const react=client.react
 const tick=async ms=>{now+=ms;for(const [id,timer] of [...timers].sort((a,b)=>a[1].at-b[1].at))if(timer.at<=now){timers.delete(id);await timer.fn()}await react.settle()}
 react.mount(react.React.createElement(client.get('ContextPanel'),{sessionId:snapshot.sessionId,app:{t:key=>key,ctx:{},store:contextFeatures},useTabInfo:()=>({tab:{visible:true}})}))
 t.after(()=>react.unmount())
 await react.settle()
 const caption=()=>react.all(n=>typeof n.props.className==='string'&&n.props.className.startsWith('dwb-ctx-cap')).map(textOf).join(' | ')
 assert.match(caption(),/context\.compacting/)
 await tick(2000);await tick(2000);await tick(2000)
 assert.deepEqual(seen.slice(0,4),['compacting','compacting','compacting','done'])
 assert.match(caption(),/context\.capDone/)
})

/** 没挂载的元素里的文字。 */
const elementText=el=>el==null||typeof el==='boolean'?'':typeof el==='string'||typeof el==='number'?String(el):Array.isArray(el)?el.map(elementText).join(''):elementText(el.props?.children)
/**
 * 使用合成请求分布：名单外预设有长间隔低命中样本，名单内预设使用 code 表。上下文页处于空闲 1 小时、已排定压缩的状态。
 * 文案键后面括号里是参数。
 */
async function lifePage(t,code,money){
 const {loadClient,textOf}=await import('./react-harness.mjs')
 const dir=await mkdtemp(join(tmpdir(),'context-life-'))
 t.after(()=>rm(dir,{recursive:true,force:true}))
 await writeDigest(dir,{id:'excluded',preset:'custom-preset',table:[[2,12,12],[10,6,6],[20,6,6],[30,6,6],[40,1,5],[50,1,5],[70,0,8],[100,0,8],[150,0,8]]})
 await writeDigest(dir,{id:'code',preset:'standard',table:code})
 const life=await createLifeReader({dir,presets:parseCompactionConfig().presets,refreshMs:60_000})('opencode-go')
 const snapshot={...await summarizeContext(fixture(),{config,estimateMessage}),estimate:{warm:1,cold:2,cur:'CNY'}}
 snapshot.pressure={...snapshot.pressure,window:1_000_000}
 snapshot.threshold={...snapshot.threshold,tokens:null}
 const comp={runtime:{state:'armed',dueAt:Date.parse('2026-11-06T11:00:00Z')},settings:{idle:300_000,idleMinutes:60},live:true,allowed:true,root:true,presets:['standard'],defaultPreset:'standard',official:null,used:null,tiers:{step:100_000,min:100_000},idleMinutes:[15,30,60,120,240],minCompactable:20_000,life,note:null}
 if (money) {
   comp.estimate = money.cur ? { cur: money.cur, warm: money.same ? 8 : 4, cold: 8 } : null
   snapshot.records = [{ ok: true, kind: 'idle', at: comp.runtime.dueAt, before: 700, after: 200, cost: 1, cur: Object.hasOwn(money, 'historical') ? money.historical : money.cur }]
   comp.life = { ...life, known: true, n: 42, bins: [], goneAfter: money.cold ? 60 : 120, warmAtLeast: 15, warmUntil: 30 }
 }
 const fetch=async url=>{
  const path=String(url)
  if(path.startsWith('/api/dsh-workbench.context?'))return new Response(JSON.stringify(snapshot),{status:200})
  if(path.startsWith('/api/dsh-workbench.compaction?'))return new Response(JSON.stringify(comp),{status:200})
  throw new Error('没准备的请求 '+path)
 }
 const client=loadClient(new URL('../lib/client.js',import.meta.url),{fetch,document:createWindow()})
 const react=client.react
 const tr=(key,vars)=>vars?`${key}(${Object.values(vars).join(',')})`:key
 react.mount(react.React.createElement(client.get('ContextPanel'),{sessionId:snapshot.sessionId,app:{t:tr,clock:tr,ctx:{},store:contextFeatures},useTabInfo:()=>({tab:{visible:true}})}))
 t.after(()=>react.unmount())
 await react.settle()
 let record
 if (money) {
   const group = react.one(n => n.type === 'button' && textOf(n).startsWith('context.records'), '压缩历史')
   react.fire(group, 'onClick')
   await react.settle()
   record = textOf(react.one(n => n.props.className === 'dwb-ctx-kid' && textOf(n).includes('context.kind.idle'), '历史中的一次压缩'))
 }
 const time=react.one(n=>n.type==='ui.Menu'&&n.props.items[0]?.id==='15','空闲时长的菜单')
 return {
  record,
  idleOptions:react.instancesOf(client.get('ContextSelect')).find(item=>item.props.label==='context.idle')?.props.options.map(option=>option.id),
  captions:react.all(n=>typeof n.props.className==='string'&&n.props.className.startsWith('dwb-ctx-cap')).map(textOf),
  lifeButton:react.all(n=>n.props.className==='dwb-ctx-life').map(textOf),
  times:time.props.items.map(item=>({id:item.id,dimmed:item.label.props.className.includes('is-dimmed'),text:elementText(item.label)})),
 }
}

test('名单外预设的长间隔不参与估计：写代码的会话隔得久的样本不够时，写样本不够，不写多久过期',async t=>{
 const page=await lifePage(t,[[2,40,40],[10,2,2]])
 assert(page.captions.includes('context.lifeUnknown'),page.captions.join(' | '))
 assert.deepEqual(page.lifeButton,[])
})

test('名单外预设的长间隔不参与估计：1 小时以上的空闲时长不变灰，状态行按缓存还在的价钱',async t=>{
 // 合成样本：短间隔足够确认下限，长间隔样本不足。
 const page=await lifePage(t,[[2,18,20],[10,3,3],[30,1,1],[40,1,1],[50,1,1],[150,0,2]])
 assert.deepEqual(page.lifeButton,['context.lifeAtLeast(15)'])
 assert.deepEqual(page.times.filter(o=>o.dimmed).map(o=>o.id),[])
 assert.deepEqual(page.times.filter(o=>o.text.includes('context.cold')).map(o=>o.id),[])
 assert.deepEqual(page.times.filter(o=>o.text.includes('context.warm')).map(o=>o.id),['15'])
 assert(page.captions.some(c=>c.startsWith('context.capArmed(')),page.captions.join(' | '))
 assert(!page.captions.some(c=>c.startsWith('context.capArmedCold')),page.captions.join(' | '))
})

test('压缩费用保留美元和人民币符号，未说明币种时不显示金额', async () => {
  const { loadClient } = await import('./react-harness.mjs')
  const client = loadClient(new URL('../lib/client.js', import.meta.url))
  const format = client.get('contextMoney')
  assert.equal(format(1, 'USD'), '$1.00')
  assert.equal(format(1, 'CNY'), '¥1.00')
  assert.equal(format(1), null)
})

for (const [cur, symbol] of [['USD', '$'], ['CNY', '¥'], [undefined, null]]) {
  test('上下文面板预估、冷缓存提示及展开历史使用实际币种 ' + (cur ?? '未知'), async t => {
    for (const cold of [false, true]) {
      const page = await lifePage(t, [[2, 40, 40], [10, 2, 2]], { cur, cold })
      const estimate = page.captions.find(text => text.startsWith('context.capArmed'))
      const hint = page.times.find(item => item.id === '120').text
      assert.match(page.record, /700 → 200/)
      if (symbol === null) {
        assert.match(estimate, /^context\.capArmedPlain/)
        assert.doesNotMatch(estimate + page.record + hint, /[$¥]|context\.cold/)
      } else {
        assert.ok(cold ? /^context\.capArmed(Cold|Expired)\(/.test(estimate) : estimate.startsWith('context.capArmed('), estimate)
        assert.ok(estimate.includes(symbol + (cold ? '8.00' : '4.00')), estimate)
        assert.ok(hint.includes('context.cold(' + symbol) || hint.includes('context.cold(<' + symbol), hint)
        assert.ok(page.record.endsWith(symbol + '1.00'), page.record)
      }
    }
  })
}

async function compactionPage(t, write) {
  const { loadClient, textOf } = await import('./react-harness.mjs')
  const data = { prompt: { selection: 'custom', custom: 'original' }, seven: { zh: 'seven' },
    tiers: { min: 100000, step: 100000 }, defaults: { idle: null, idleMinutes: 30 }, idleMinutes: [30] }
  const calls = []
  const fetch = async (_, init) => {
    if (!init.body) return Response.json(data)
    const body = JSON.parse(init.body)
    calls.push(body)
    if (write) await write(body)
    if (body.prompt) Object.assign(data.prompt, body.prompt)
    if (body.defaults) Object.assign(data.defaults, body.defaults)
    return Response.json(data)
  }
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { fetch })
  const { react } = client
  react.mount(react.React.createElement(client.get('CompactionSettings'), { app: { t: k => k } }))
  t.after(() => react.unmount())
  await react.settle()
  const textarea = () => react.one(n => n.type === 'textarea')
  return { react, calls, textarea, textOf,
    selectors: () => react.instancesOf(client.get('WorkbenchSelect')).map(node => node.props.label),
    select: label => react.instancesOf(client.get('WorkbenchSelect')).find(n => n.props.label === label).props,
    change: value => react.fire(textarea(), 'onChange', { target: { value } }),
    save: () => react.fire(react.one(n => n.type === 'ui.Button' && textOf(n) === 'compaction.save'), 'onClick') }
}

test('压缩设置保留提示词和闲时选项，移除自动工作线', async t => {
  const page = await compactionPage(t)
  assert.deepEqual(page.selectors(), ['compaction.prompt', 'context.idle', 'context.time'])
  assert.deepEqual(page.select('context.idle').options.map(option => option.id), ['off', '100000', '200000', '300000', '400000', '500000', '600000', '700000'])
  assert.equal(page.select('context.idle').value, 'off')
  assert.equal(page.select('compaction.prompt').value, 'custom')
})

test('切回自定义不发布半稿，空稿也可继续编辑', async t => {
  for (const draft of ['half', '']) {
    const p = await compactionPage(t)
    p.change(draft)
    await p.react.settle()
    for (const mode of ['official', 'custom']) {
      p.select('compaction.prompt').onChange(mode)
      await p.react.settle()
    }
    assert.equal(p.textarea().props.value, draft)
    assert.deepEqual(p.calls.map(c => c.prompt.selection), ['official', 'custom'])
    assert.ok(p.calls.every(c => !Object.hasOwn(c.prompt, 'custom')), '切换模式不能回写旧正文')
  }
})

test('已保存只标记实际提交的文字', async t => {
  const hold = Promise.withResolvers()
  const p = await compactionPage(t, () => hold.promise)
  p.change('first')
  await p.react.settle()
  p.save()
  p.change('second')
  hold.resolve()
  await p.react.settle()
  assert.equal(p.textarea().props.value, 'second')
  assert.equal(p.react.all(n => n.props.role === 'status' && p.textOf(n) === 'compaction.saved').length, 0)
})

test('闲时压缩设置后一次选择先返回时不被旧回答覆盖', async t => {
  const a = Promise.withResolvers()
  const p = await compactionPage(t, body => body.defaults.idle === 100000 ? a.promise : undefined)
  const idle = () => p.select('context.idle')
  idle().onChange('100000')
  idle().onChange('200000')
  await p.react.settle()
  a.resolve()
  await p.react.settle()
  assert.equal(idle().value, '200000')
})

test('换会话后旧压缩写入不能覆盖新面板', async t => {
  const { loadClient } = await import('./react-harness.mjs')
  const data = await summarizeContext(fixture(), { config, estimateMessage })
  const gate = Promise.withResolvers()
  const state = idle => Response.json({ settings: { idle, idleMinutes: 30 }, root: true, allowed: true, live: true, runtime: {}, tiers: { min: 100000, step: 100000 }, idleMinutes: [30] })
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { document: createWindow(), fetch: async (url, init) => {
    if (init.method === 'POST') return gate.promise
    const sessionId = new URL(url, 'http://localhost').searchParams.get('sessionId')
    return url.includes('.context?') ? Response.json({ ...data, sessionId }) : state(sessionId === 'a' ? 100000 : 200000)
  } })
  const { react } = client
  const page = sessionId => react.React.createElement(client.get('ContextPanel'), { sessionId, app: { t: k => k, ctx: {}, store: contextFeatures }, useTabInfo: () => ({ tab: { visible: true } }) })
  react.mount(page('a'))
  t.after(() => react.unmount())
  await react.settle()
  const menu = () => react.instancesOf(client.get('ContextSelect')).find(n => n.props.label === 'context.idle').props
  menu().onChange('300000')
  react.update(page('b'))
  await react.settle()
  gate.resolve(state(300000))
  await react.settle()
  assert.equal(menu().value, '200000')
})

test('上下文页跟随压缩行开关，停用时撤掉计时器并丢弃旧请求，隐藏时等到可见再查', async t => {
  const { loadClient } = await import('./react-harness.mjs')
  const data = await summarizeContext(fixture(), { config, estimateMessage })
  const document = createWindow(), pending = Promise.withResolvers(), write = Promise.withResolvers()
  const timers = new Set()
  const state = idle => Response.json({ settings: { idle, idleMinutes: 30 }, root: true, allowed: true, live: true,
    runtime: { state: 'compacting' }, tiers: { min: 100000, step: 100000 }, idleMinutes: [30] })
  let enabled = true, reads = 0, contexts = 0
  const client = loadClient(new URL('../lib/client.js', import.meta.url), {
    document, setTimeout: fn => { timers.add(fn); return fn }, clearTimeout: fn => timers.delete(fn),
    fetch: async (url, init) => {
      if (url.endsWith('.features')) return Response.json({ features: enabled ? [{ id: 'context' }, { id: 'compaction' }] : [{ id: 'context' }] })
      if (url.includes('.context?')) { contexts++; return Response.json(data) }
      if (init?.method === 'POST') return write.promise
      return ++reads === 2 ? pending.promise : state(reads * 100000)
    },
  })
  const { react } = client, store = client.get('createFeatureStore')()
  const toggle = async value => { enabled = value; await store.load(); await react.settle() }
  const menu = () => react.instancesOf(client.get('ContextSelect')).find(n => n.props.label === 'context.idle')?.props
  await store.load()
  const app = { t: key => key, ctx: {}, store }
  const page = visible => react.React.createElement(client.get('ContextPanel'), { sessionId: data.sessionId, app, useTabInfo: () => ({ tab: { visible } }) })
  react.mount(page(true))
  t.after(() => react.unmount())
  await react.settle()
  assert.equal(menu().value, '100000')
  assert.equal(timers.size, 1)
  menu().onChange('200000')
  await toggle(false)
  assert.equal(menu(), undefined)
  assert.equal(timers.size, 0)
  assert.equal(react.all(n => n.props.className === 'dwb-ctx-table').length, 1)
  await toggle(true)
  assert.equal(reads, 2)
  assert.equal(contexts, 1)
  await toggle(false)
  react.update(page(false))
  await toggle(true)
  assert.equal(reads, 2)
  document.visibilityState = 'hidden'
  react.update(page(true))
  await react.settle()
  assert.equal(reads, 2)
  document.visibilityState = 'visible'
  document.dispatchEvent({ type: 'visibilitychange' })
  await react.settle()
  assert.equal(menu().value, '300000')
  pending.resolve(state(400000))
  write.resolve(state(200000))
  await react.settle()
  assert.equal(menu().value, '300000')
  assert.equal(timers.size, 1)
})

test('上下文页的输出预留、余量和剩余照宿主算好的数显示；会话没有加载时按当前 DSH 的默认策略', async () => {
  const { loadClient } = await import('./react-harness.mjs')
  const { defaultPolicy } = await import('../lib/compaction-policy.js')
  /** 尾部三行里显示的标签和数值。 */
  const tail = async (official, version) => {
    const observed = fixture()
    const policy = parseContextConfig({ timeZone: 'UTC', chunkEvents: 2 }, defaultPolicy(version))
    const data = await summarizeContext(observed, { config: policy, estimateMessage })
    data.pressure = { used: 100_000, window: 1_048_576, percent: 10 }
    if (!official) data.threshold = { ...data.threshold, ...officialSpace({ window: 1_048_576, output: 256_000, policy: policy.officialPolicy }) }
    const comp = { settings: { idle: null, idleMinutes: 30 }, root: true, allowed: true, live: Boolean(official), runtime: {}, presets: [], tiers: { min: 100000, step: 100000 }, idleMinutes: [30], official }
    const client = loadClient(new URL('../lib/client.js', import.meta.url), { document: createWindow(), fetch: async url => Response.json(url.includes('.context?') ? data : comp) })
    const { react } = client
    react.mount(react.React.createElement(client.get('ContextPanel'), { sessionId: data.sessionId, app: { t: key => key, ctx: {}, store: contextFeatures }, useTabInfo: () => ({ tab: { visible: true } }) }))
    await react.settle()
    const rows = react.instancesOf(client.get('ContextRow')).filter(row => ['context.reserve', 'context.headroom', 'context.free'].includes(row.props.label))
    const lines = react.all(node => node.props.className === 'dwb-ctx-reserved').length
    react.unmount()
    return { ...Object.fromEntries(rows.map(row => [row.props.label.slice(8), row.props.value])), lines }
  }
  const window = 1_048_576
  assert.deepEqual(await tail({ window, reserve: 256_000, headroom: 65_536, official: 727_040 }, '0.3.0-rc.5'), { reserve: 256_000, headroom: 65_536, free: 627_040, lines: 1 })
  assert.deepEqual(await tail({ window, reserve: 0, headroom: 104_858, official: 943_718 }, '0.4.0-rc.1'), { headroom: 104_858, free: 843_718, lines: 1 })
  assert.deepEqual(await tail({ window, reserve: 0, headroom: null, official: null }, '0.4.0-rc.1'), { free: 948_576, lines: 0 }, '关闭自动压缩')
  assert.deepEqual(await tail(null, '0.3.0-rc.5'), { reserve: 256_000, headroom: 65_536, free: 627_040, lines: 0 })
  assert.deepEqual(await tail(null, '0.4.0-rc.1'), { headroom: 104_858, free: 843_718, lines: 0 })
})

test('压缩设置与菜单样式在只开启压缩行时仍有效，停用时独立撤销', async () => {
  const { loadClient } = await import('./react-harness.mjs')
  const styles = new Set()
  const document = { createElement: () => ({ dataset: {}, remove() { styles.delete(this) } }), head: { appendChild: el => styles.add(el) } }
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { document })
  const register = () => () => {}
  const ctx = { effect: fn => fn(), commandUi: { register }, sidebarRightTabs: { register }, resources: { register },
    slots: { inject: (_, fn) => fn(), register } }
  const css = () => [...styles].map(style => style.textContent).join('')
  const closeSettings = client.get('applyCompactionSettings')({ ctx })
  assert.match(css(), /\.dwb-cs textarea/)
  const closeContext = client.get('applyContext')({ ctx })
  closeContext()
  assert.match(css(), /\.dwb-cs textarea/)
  assert.match(css(), /\.dwb-ctx-opt/)
  assert.match(css(), /\.dwb-ctx-pill/)
  assert.doesNotMatch(css(), /\.dwb-ctx-table/)
  closeSettings()
  assert.equal(styles.size, 0)
})

test('同价时不夸大过期费用倍数', async t => {
  const page = await lifePage(t, [[2, 40, 40]], { cur: 'USD', cold: true, same: true })
  assert.ok(page.captions.some(c => c.startsWith('context.capArmedExpired(')))
})

test('同一观察命中缓存，修改单价后重新计算压缩费', async t => {
  const { priceRows, parseUsageConfig } = await import('../lib/usage-config.js')
  let rate = 10
  const store = createContextStore({
    sessionQuery: { observeSession: () => ({ cursor: 1, source: 'live', [Symbol.dispose]() {} }) }, config,
    aggregate: () => ({ model: 'x', records: [{ at: 1, model: 'x', usage: { input: 1e6 }, cost: 10 }] }),
    price: rows => priceRows(rows, parseUsageConfig({ prices: [{ pattern: '^x$', cur: 'USD', off: [rate,0,0] }] })).rows,
  })
  t.after(() => store.dispose())
  const first = await store.read('a')
  rate = 20
  const next = await store.read('a')
  assert.ok(next.read.cached)
  assert.equal(next.records[0].cost, 20)
  assert.equal(first.records[0].cost, 10)
  assert.equal(next.prices.miss, 20)
})

for (const [cur, historical, symbol] of [['USD', 'CNY', '¥'], ['CNY', 'USD', '$'], ['USD', undefined, null]]) {
  test('W163-17 再补 当前价格与历史记录币种独立 ' + cur + '/' + historical, async t => {
    const page = await lifePage(t, [[2, 40, 40], [10, 2, 2]], { cur, historical })
    const estimate = page.captions.find(text => text.startsWith('context.capArmed'))
    assert.ok(estimate.includes(cur === 'USD' ? '$' : '¥'))
    assert.match(page.record, /700 → 200/)
    if (symbol) assert.ok(page.record.endsWith(symbol + '1.00'), page.record)
    else assert.doesNotMatch(page.record, /[$¥]|1\.00/)
  })
}
