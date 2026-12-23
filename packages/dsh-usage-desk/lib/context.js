/** 按需上下文页：固定观察、官方估算、数值响应；无模型调用或原文接口。 */
import { registerFeature } from './features.js'
import { parseContextConfig } from './context-config.js'
import { summarizeContext } from './context-stats.js'
import { createContextStore } from './context-store.js'
import { SESSION_ID_PATTERN, noStoreResponse as reply, workbenchDataDir } from './data-dir.js'
import { readActiveCapabilities } from './model-settings/capabilities-store.js'
import { priceRows, readUsageConfig } from './usage-config.js'
export const name = '@miint-sunny/dsh-workbench/context'

/** 注册读取路由，严格接受一个会话标识。 */
export function applyContextRoutes(ctx,store) {
  return ctx.connection.fetch.register({path:'/api/dsh-workbench.context',methods:['GET'],requestBody:'buffered',async fetch(request){
    const query=new URL(request.url).searchParams,id=query.get('sessionId')
    if([...query.keys()].some(k=>k!=='sessionId')||query.getAll('sessionId').length!==1||!id||!SESSION_ID_PATTERN.test(id))return reply({error:{code:'invalid-session'}},400)
    try{return reply(await store.read(id,request.signal))}
    catch(error){return reply({error:{code:request.signal.aborted?'request-aborted':error.code==='SESSION_QUERY_SESSION_NOT_FOUND'?'session-not-found':'context-read-failed'}},request.signal.aborted?499:error.code==='SESSION_QUERY_SESSION_NOT_FOUND'?404:500)}
  }})
}

/** 新增独立功能行，卸载等待所有观察释放。 */
export const inject = ['connection','sessionData','sessionQuery','sessions','tokenMeter']
export async function apply(ctx,options) {
  const config=parseContextConfig(options)
  ctx.effect(()=>registerFeature('context'),'workbench context feature')
  let closed=false
  ctx.effect(()=>()=>{closed=true},'workbench context startup')
  const [sessionApi,sessionDataApi]=await Promise.all([
    import('@deepseek-ai/dsh-session'),
    import('@deepseek-ai/dsh-session-data'),
  ])
  if(closed||ctx.fiber?.uid===null)return
  const store=createContextStore({sessionQuery:ctx.sessionQuery,config,
    price:rows=>{const dir=workbenchDataDir();return priceRows(rows,readUsageConfig(dir),readActiveCapabilities(dir)).rows},
    aggregate:(lease,{signal})=>summarizeContext(lease,{
    config,signal,estimateMessage:message=>ctx.tokenMeter.estimateMessage(message),
    measure:()=>{
      const live=ctx.sessions.get(lease.header.id)
      // 聚合过程中会话可能继续运行，只有相同 cut 才使用 live 节点。
      if(live&&live.seq===lease.cursor+1)return ctx.tokenMeter.measure(live)
      if(live)return undefined
      const log=sessionApi.checkSessionLog(lease.header.id,lease.header,lease.events,lease.inheritedEventCount,'detached')
      const data=new sessionDataApi.ArraySessionData(log,ctx.sessionData)
      const detached=ctx.sessions.prepare(data,{mode:'create'})
      return ctx.tokenMeter.measure(detached)
    },
  })})
  // The parent Fiber already guarantees these services and owns route/store cleanup.
  ctx.effect(()=>()=>store.dispose(),'workbench context observations')
  ctx.effect(()=>applyContextRoutes(ctx,store),'workbench context route')
}
