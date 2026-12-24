/**
 * 重新生成和编辑重发（dsh-workbench/rerun）的宿主端：行配置的默认值、校验和存取路由，以及带附件的轮次的重放路由。
 * 分叉、发送、归档都在客户端做（ctx.sessions.fork / prompt / uiWorkspace，见
 * src/client/rerun.js）；宿主端存「分叉后归档原会话」这一个开关。提问带图片、文件、@ 引用或技能的轮次，
 * 客户端重发文字带不上它们，改由宿主端把分叉出的会话里继承的那条排队消息原样再投递一次（replayQueuedMessage）。
 * 本模块不 import 任何 @deepseek-ai 包，`node --test` 直接可跑。
 *
 * 配置存 `$DSH_HOME/dsh-workbench/rerun.json`（目录见 lib/data-dir.js），读写都走
 * `/api` 通道（进来前已查 Host、Origin、登录 cookie，只放本人）。
 */
import { randomUUID } from 'node:crypto'
import { plainJsonResponse as replayJson, registerJsonConfigRoute } from './data-dir.js'
import { defaultRerunConfig } from './rerun-defaults.js'
import { assertWritableSource } from './writable-source.js'

export { defaultRerunConfig }

/**
 * 校验并规范化网页端交来的配置（HTTP 请求体，要校验）。
 * @param {unknown} value 请求体里的配置。
 * @returns {{archiveOriginal: boolean}} 规范化后的配置。
 * @throws {Error} 形状不对时。
 */
export function parseRerunConfig(value) {
  if (typeof value !== 'object' || value === null) throw new Error('rerun config must be an object')
  const { archiveOriginal } = value
  if (typeof archiveOriginal !== 'boolean') throw new Error('rerun config archiveOriginal must be a boolean')
  return { archiveOriginal }
}

/**
 * 注册 rerun 行的路由：GET/POST /api/dsh-workbench.rerun.config（回答见 lib/data-dir.js 的 registerJsonConfigRoute）。
 * @param {object} scope 带有 connection 服务的插件作用域（进来前已过鉴权）。
 * @param {object} [options] 注入项：dir 覆盖数据目录（测试用）。
 * @returns {() => void} 注销函数。
 */
export function applyRerunRoutes(scope, options = {}) {
  return registerJsonConfigRoute(scope, { path: '/api/dsh-workbench.rerun.config', file: 'rerun.json', parse: parseRerunConfig, fallback: defaultRerunConfig, strictRead: true, dir: options.dir })
}

// 只读投影无法原地恢复时，保留同一空闲 agent 的重试项，随 agent 一起释放。
const interrupted = new WeakMap()

/**
 * 把分叉出的会话里继承的那条排队消息原样再投递一次：从「下一轮」排队消息里取出它，再用 followup 放回去并唤醒会话。
 * 分叉点是这一轮提问入队的事件，分叉出的会话带着这条还没被领走的消息；会话载入时不会为排着的消息自己开一轮，所以要唤醒。
 * 先检查消息来源，再从已核对的副本中移除同批继承的其他用户消息，避免唤醒后连带执行。
 * @param {{get(id: string): object | undefined}} agents DSH 的 agents 服务。
 * @param {{sessionId: string, messageId: string}} request 分叉出的会话和那条排队消息的 id。
 * @returns {{ok: true} | {ok: false, reason: 'notLoaded' | 'notIdle' | 'notQueued'}} 结果：会话没载入、正在运行、排队消息里没有这一条。
 * @throws {Error} 这条消息的来源写不进会话日志时（assertWritableSource），队列没动。
 */
export function replayQueuedMessage(agents, { sessionId, messageId, retryId }) {
  const agent = agents.get(sessionId)
  if (agent === undefined) return { ok: false, reason: 'notLoaded' }
  if (agent.status !== 'idle') return { ok: false, reason: 'notIdle' }
  const { inbox } = agent
  const index = inbox.nextTurn.findIndex(item => item.id === messageId)
  const retries = interrupted.get(agent) ?? new Map()
  const saved = retries.get(messageId)
  if (retryId !== undefined && (saved?.retryId !== retryId || saved.seq !== agent.session.seq || inbox.nextStep?.some(item => item.id === messageId)
    || (index >= 0) !== saved.restored)) return { ok: false, reason: 'notQueued' }
  const message = index < 0 && retryId !== undefined ? saved?.message : inbox.nextTurn[index]
  if (message === undefined) return { ok: false, reason: 'notQueued' }
  assertWritableSource(message)
  if (message.source.kind !== 'user') return { ok: false, reason: 'notQueued' }
  for (const item of inbox.nextTurn) {
    if (item.source?.kind === 'user' && item.id !== messageId && !inbox.remove(item.id)) return { ok: false, reason: 'queueChanged' }
  }
  if (index >= 0 && !inbox.remove(message.id)) return { ok: false, reason: 'notQueued' }
  retries.delete(messageId)
  try {
    agent.followup(assertWritableSource(message))
  } catch (error) {
    const accepted = () => [inbox.nextTurn, inbox.nextStep].some(queue => queue?.some(item => item.id === messageId))
    if (agent.status === 'idle' && !accepted()) {
      const queue = inbox.nextTurn
      if (index >= 0 && Array.isArray(queue) && Object.isExtensible(queue)) queue.splice(index, 0, message)
      const retryId = randomUUID()
      retries.set(messageId, { message, retryId, seq: agent.session.seq, restored: accepted() })
      interrupted.set(agent, retries)
      throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), { retryId })
    }
    throw error
  }
  return { ok: true }
}

/**
 * 校验重放请求体（HTTP 请求体，要校验）。
 * @param {unknown} value 请求体。
 * @returns {{sessionId: string, messageId: string}} 规范化后的请求。
 * @throws {Error} 形状不对时。
 */
export function parseReplayRequest(value) {
  if (typeof value !== 'object' || value === null) throw new Error('rerun replay request must be an object')
  const { sessionId, messageId } = value
  if (typeof sessionId !== 'string' || sessionId === '') throw new Error('rerun replay sessionId must be a non-empty string')
  if (typeof messageId !== 'string' || messageId === '') throw new Error('rerun replay messageId must be a non-empty string')
  if (value.retryId !== undefined && (typeof value.retryId !== 'string' || !/^[0-9a-f-]{36}$/.test(value.retryId))) throw new Error('invalid replay retry id')
  return { sessionId, messageId, ...(value.retryId === undefined ? {} : { retryId: value.retryId }) }
}

/**
 * 注册 POST /api/dsh-workbench.rerun.replay：请求体 {sessionId, messageId}，回答 replayQueuedMessage 的结果，坏的请求体答 400。
 * @param {object} scope 带有 connection 和 agents 服务的插件作用域（进来前已过鉴权）。
 * @returns {() => void} 注销函数。
 */
export function applyRerunReplayRoute(scope) {
  return scope.connection.fetch.register({
    path: '/api/dsh-workbench.rerun.replay',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      let body
      try {
        body = parseReplayRequest(await request.json())
      } catch (error) {
        return replayJson({ ok: false, message: error instanceof Error ? error.message : String(error) }, 400)
      }
      try {
        const agent = scope.agents.get(body.sessionId)
        if (agent && agent.status === 'idle' && body.retryId === undefined) {
          // 分叉前缀以外的队列变动属于副本。读取期间会话或序号变了也不能再动它。
          const { session } = agent
          const start = session?.inheritedEventCount
          const seq = session?.seq
          if (!(start > 0) || !Number.isSafeInteger(seq) || !session.readEvents) return replayJson({ ok: false, reason: 'queueChanged' })
          const events = await session.readEvents(start)
          if (scope.agents.get(body.sessionId) !== agent || seq !== session.seq
            || events.some(event => event.type === 'agent/inbox/spliced' || event.type === 'turn/start')
            || agent.inbox.nextStep?.some(item => item.source?.kind === 'user')) {
            return replayJson({ ok: false, reason: 'queueChanged' })
          }
        }
        return replayJson(replayQueuedMessage(scope.agents, body))
      } catch (error) {
        return replayJson({ ok: false, message: error instanceof Error ? error.message : String(error),
          ...(error?.retryId ? { retryId: error.retryId } : {}) }, 500)
      }
    },
  })
}
