/** MCP 页只读 Loader 的四个公开配置字段；可见性写入仅限工作台状态。 */
import { randomBytes } from 'node:crypto'
import{join}from'node:path'
import{workbenchDataDir}from'./data-dir.js'
import{parseMcpConfig,mcpServer,mcpFail}from'./mcp-state.js'
import{createMcpVisibilityStore}from'./mcp-store.js'
import{createMcpManager}from'./mcp-manager.js'
import { guardPresetSettings } from './guard-presets.js'
export const name='@miint-sunny/dsh-workbench/mcp'
export function apply(ctx,input){
 const config=parseMcpConfig(input)
  ctx.inject(['tools','agents','agentPresets','workingDirectory','pluginInventory','loader','connection','systemPrompt','sessions','sessionPersistence'],async scope=>{
  const dir = workbenchDataDir()
  const store=createMcpVisibilityStore(join(dir,'mcp-visibility.json'),config)
  const presets = guardPresetSettings(scope, dir, () => manager.refreshExclusions())
  const readServers=()=>[...scope.loader.entries()].filter(entry=>entry.options.name==='@deepseek-ai/dsh-mcp-client').map(entry=>({entry,server:mcpServer({entryId:String(entry.id),moduleName:entry.options.name,enabled:!entry.disabled},entry.options.config)}))
  const manager=createMcpManager({ctx:scope,config,store,readServers,presets})
  scope.effect(()=>()=>manager.dispose(),'MCP visibility cleanup')
  scope.on('agent/created',({agent})=>manager.attach(agent))
  scope.on('agent/disposed',({agent})=>manager.counters.endSession(agent.id))
  scope.on('session/disposed',session=>{ void manager.onDisposed(session) })
  // 0.4 可以永久删除会话：没有打开的会话不会另发 session/disposed。
  scope.on('workspace/session-deleted',({sessionIds})=>{ for(const id of sessionIds){ manager.counters.forgetSession(id); void manager.onDisposed({id}) } })
  scope.on('session/event',(session,event)=>manager.onEvent(session,event))
  scope.on('tools/change',()=>manager.onTools())
  await manager.start()
  // 同工作区信任路由，写入校验仅由本次挂载的状态页 GET 提供。
  const token = randomBytes(32).toString('base64url')
  for (const action of ['state', 'change']) scope.effect(() => scope.connection.fetch.register({
   path: '/api/dsh-workbench.mcp.' + action,
   methods: [action === 'state' ? 'GET' : 'POST'],
   requestBody: 'buffered',
   async fetch(request) {
    try {
     let body
     if (action === 'state') {
      const query = new URL(request.url).searchParams
      if ([...query.keys()].some(k => k !== 'sessionId') || query.getAll('sessionId').length > 1) mcpFail('invalid-input')
      body = Object.fromEntries(query)
     } else {
      const mediaType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
      if (mediaType !== 'application/json' || request.headers.get('x-dsh-workbench-mcp') !== token) {
       return Response.json({ error: { code: 'forbidden' } }, { status: 403 })
      }
      try { body = await request.json() } catch { mcpFail('invalid-input') }
      if (!body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).some(k => !['sessionId', 'scope', 'projectKey', 'revision', 'target', 'hidden'].includes(k))) mcpFail('invalid-input')
     }
     if (body.sessionId !== undefined && (typeof body.sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(body.sessionId))) mcpFail('invalid-input')
     const value = action === 'state' ? { ...await manager.read(body.sessionId), token } : await manager.change(body)
     return Response.json(value, { headers: { 'cache-control': 'no-store' } })
    } catch (error) {
     const known = ['invalid-input', 'invalid-state', 'state-changed', 'state-limit', 'busy', 'session-unavailable',
      'scope-unavailable', 'scope-changed', 'excluded', 'unverified', 'tool-unavailable', 'disabled', 'save-failed']
     const code = known.includes(error.code) ? error.code : action === 'change' ? 'save-failed' : 'read-failed'
     return Response.json({ error: { code } }, { status: ['state-changed', 'scope-changed', 'busy'].includes(code) ? 409 : 400 })
    }
   },
  }), 'MCP ' + action)
 })
}
