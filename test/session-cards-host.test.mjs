/**
 * 新会话卡片的宿主端：真跑 lib/session-cards.js 的 apply，
 * 宿主换成下面这个最小的替身。同一层里同名提示词段重复登记会抛错，
 * 提示词段、工具限制、监听都返回撤销函数；行关掉就是
 * 撤掉这一行 ctx 上登记的全部东西，子会话 agent.ctx 上的东西不跟着撤。
 * lib/session-cards.js 依赖的两个 DSH 包（defineTool、appendPluginRecord）用 module.registerHooks 换成替身。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const recordSinks = new WeakMap()
globalThis.__dwbSessionCardRecords = recordSinks
const STUBS = {
  '@deepseek-ai/dsh-tools': 'export const defineTool = definition => definition',
  // rc.4 的插件记录必须能无损地往返 JSON，连值为 undefined 的可选字段也会拒收。
  '@deepseek-ai/dsh-session-store': `
    import { isDeepStrictEqual } from 'node:util'
    export function appendPluginRecord(session, type, data) {
      if (session.publishing) throw new Error('session append cannot reenter while another append is being published')
      const snapshot = JSON.parse(JSON.stringify(data))
      if (!isDeepStrictEqual(data, snapshot)) throw new Error('插件记录不能无损地往返 JSON')
      globalThis.__dwbSessionCardRecords.get(session).push({ sessionId: session.id, type, data: snapshot })
    }
  `,
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (Object.hasOwn(STUBS, specifier)) return { url: `data:text/javascript,${encodeURIComponent(STUBS[specifier])}`, format: 'module', shortCircuit: true }
    return nextResolve(specifier, context)
  },
})
const { apply } = await import('../lib/session-cards.js')
const { cardsFold, cardsInit } = await import('../lib/session-cards-state.js')
const { SESSION_CARDS_HOST, fillCopy } = await import('../lib/session-cards-copy.js')

const PROPOSE = 'propose_session'
const CARD_RECORD = 'plugin:dsh-workbench/session-card'
const REPORT_SOURCE = 'workbench-session-report'
const SECTION = 'workbench:session-cards'
const WORKTREE = { path: '/work/repo/.agents/worktrees/dsh-1a2b3c4d-0001', branch: 'dsh-1a2b3c4d-0001', baseCommit: 'a'.repeat(40), repositoryRoot: '/work/repo' }

/** 一轮里的会话事件：轮次开始和用户的话。 */
const turnOf = (turn, text) => [
  { type: 'turn/start', data: { turn } },
  { type: 'user/message', data: { id: `u${turn}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] } },
]

/** 一张已经出了的待处理卡。 */
const pendingCard = (turn, callId, title, options = {}) => [
  { type: 'tool/call', data: { turn, step: 1, callId, name: PROPOSE, arguments: '{}' } },
  { type: 'tool/result', data: { turn, step: 1, message: { id: 'm', role: 'tool', toolCallId: callId, source: { kind: 'tool', callId }, content: [] }, meta: { ok: true, card: { title, brief: `${title}的说明`, options } } } },
]

/**
 * 替身宿主。
 * @param {{children?: object, failPrompt?: boolean | ((sessionId: string) => boolean), worktrees?: object, lastModel?: object | null, userQuestions?: object, prefs?: object | string}} [options]
 *   存档里已有的新会话、哪些会话的消息发不出去（true 是新会话的第一条消息）、官方工作树服务、存档里记住的上一次选的模型、官方提问服务、卡片 A 设置文件内容。
 */
function createHost({ children = {}, notices, failPrompt = false, worktrees, lastModel = null, userQuestions, prefs, autoWakeLimit, asyncGate } = {}) {
  const records = []
  const home = mkdtempSync(join(tmpdir(), 'dwb-session-cards-'))
  const dataDir = join(home, 'dsh-workbench')
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(join(dataDir, 'session-cards.json'), JSON.stringify({ version: 1, lastModel, children, ...(notices === undefined ? {} : { notices }) }))
  const prefsFile = join(dataDir, 'session-cards-prefs.json')
  if (prefs !== undefined) writeFileSync(prefsFile, typeof prefs === 'string' ? prefs : JSON.stringify(prefs))
  const listeners = []
  const sections = []
  const tools = new Map()
  const restrictions = []
  const routes = new Map()
  const events = new Map()
  const agents = new Map()
  const permissions = new Map()
  const presets = new Map()
  const archived = []
  const created = []
  const selectedModels = []
  const prompts = []
  const waiting = []
  let layers = 0
  let resolveGate
  const workspace = { id: 'w1', title: 'repo', path: '/work/repo', sessionIds: [] }
  const other = { id: 'w2', title: 'other', path: '/work/other', sessionIds: [] }
  const pending = new Map()
  const services = {
    llm: { async isModelInCatalog() { return true }, async resolveCallConfig() {} },
    typertGateway: {
      getPendingRemoteEvents: () => [...pending].flatMap(([agentId, kinds]) => kinds.map(kind => ({
        agentId, event: kind === 'approval' ? 'approval/request' : kind === 'question' ? 'user-questions/request' : 'other',
      }))),
    },
    permissionPresets: {
      catalog: () => ({ options: ['read-only', 'workspace-write', 'danger-full-access', 'custom'].map(value => ({ value, name: value })) }),
      current: session => permissions.get(session.id),
      set: (session, value) => { permissions.set(session.id, value) },
    },
    ...(worktrees === undefined ? {} : { worktrees }),
    ...(userQuestions === undefined ? {} : { userQuestions }),
  }

  class Scope {
    constructor(layer) {
      this.layer = layer
      this.disposers = []
      this.sessionController = sessionController
      this.modelController = modelController
      this.agents = agentRegistry
      this.agentPresets = agentPresets
      this.workspaceRegistry = workspaceRegistry
    }

    effect(body) {
      const undo = body()
      let done = false
      const dispose = () => {
        if (done) return
        done = true
        const at = this.disposers.indexOf(dispose)
        if (at >= 0) this.disposers.splice(at, 1)
        if (typeof undo === 'function') return undo()
      }
      this.disposers.push(dispose)
      return dispose
    }

    on(name, listener, options) {
      return this.effect(() => {
        const entry = { scope: this, name, listener }
        if (options?.prepend) listeners.unshift(entry)
        else listeners.push(entry)
        return () => { listeners.splice(listeners.indexOf(entry), 1) }
      })
    }

    get(name) {
      return services[name]
    }

    inject(_names, callback) {
      const child = new Scope(this.layer)
      this.disposers.push(() => child.dispose())
      waiting.push(Promise.resolve().then(() => callback(child)))
    }

    dispose() {
      return Promise.all([...this.disposers].reverse().map(dispose => dispose()))
    }

    get systemPrompt() {
      return {
        section: section => this.effect(() => {
          if (sections.some(item => item.layer === this.layer && item.name === section.name)) throw new Error(`prompt section "${section.name}" is already registered in this scope`)
          const entry = { layer: this.layer, ...section }
          sections.push(entry)
          return () => { sections.splice(sections.indexOf(entry), 1) }
        }),
      }
    }

    get tools() {
      return {
        register: definition => this.effect(() => {
          tools.set(definition.name, definition)
          return () => { tools.delete(definition.name) }
        }),
        restrict: (filter) => {
          if (this.layer === 'global') throw new Error('tools.restrict() requires a scoped context (agent.ctx)')
          return this.effect(() => {
            const entry = { layer: this.layer, deny: filter.deny }
            restrictions.push(entry)
            return () => { restrictions.splice(restrictions.indexOf(entry), 1) }
          })
        },
      }
    }

    get connection() {
      return { fetch: { register: route => this.effect(() => { routes.set(route.path, route); return () => { routes.delete(route.path) } }) } }
    }

    get sessionProjections() {
      return { register: async definition => ({ stateOf: session => (events.get(session.id) ?? []).reduce(definition.apply, definition.init()) }) }
    }
  }

  /** 一个 Agent；同一个会话换一个 Agent（清空、压缩）时 layer 也换。 */
  function addAgent(id, { permission = 'workspace-write', preset = 'standard', model = { provider: 'p', model: 'pro', reasoningEffort: 'high' }, home: where = workspace } = {}) {
    const agent = {
      id, status: 'idle', ctx: new Scope(`agent:${id}:${++layers}`), followups: [], injected: [],
      inbox: { nextTurn: [], nextStep: [] },
      session: { id, header: { cwd: where.path }, snapshotEvents: () => events.get(id) ?? [] },
      followup(message) { this.followups.push(message) },
      inject(message) { this.injected.push(message) },
      model: {
        current: () => model,
        select(value) { model = value; selectedModels.push({ sessionId: id, ...value }) },
      },
    }
    recordSinks.set(agent.session, records)
    agents.set(id, agent)
    permissions.set(id, permission)
    presets.set(id, preset)
    if (!where.sessionIds.includes(id)) where.sessionIds.push(id)
    return agent
  }

  const sessionController = {
    async create(request) {
      const id = `child-${created.length + 1}`
      created.push({ id, request })
      const agent = addAgent(id, { preset: request.agentPreset, home: request.workspaceId === 'w2' ? other : workspace })
      emit('agent/created', { agent })
      return { sessionId: id }
    },
    async resolveAgent(id) {
      if (asyncGate !== undefined) await asyncGate('resolveAgent', id)
      if (resolveGate !== undefined) await resolveGate
      cold.delete(id)
      return agents.has(id) ? { agent: agents.get(id) } : { error: 'unknown' }
    },
    async selectModel() { throw new Error('unexpected default model change') },
    async prompt(request) {
      prompts.push(request)
      const fails = typeof failPrompt === 'function' ? failPrompt(request.sessionId) : failPrompt && request.sessionId.startsWith('child-')
      if (fails) throw new Error('message was not accepted')
      return { accepted: true }
    },
    async state({ sessionId }) {
      const agent = agents.get(sessionId)
      const state = agent === undefined ? { running: false, queue: null, pendingInput: [] } : {
        running: agent.status === 'running',
        queue: [...agent.inbox.nextTurn, ...agent.inbox.nextStep],
        pendingInput: pending.get(sessionId) ?? [],
      }
      if (asyncGate !== undefined) await asyncGate('state', sessionId)
      return state
    },
    async modelCatalog() { throw new Error('removed sessionController.modelCatalog') },
  }
  const modelController = {
    async catalog() {
      return {
        routableProviders: ['p'],
        groups: [{
          id: 'p',
          models: [
            { id: 'pro', name: 'Pro', reasoning: { efforts: [{ id: 'high', name: '高' }, { id: 'max', name: '最高' }], defaultEffort: 'high' } },
            { id: 'flash', name: 'Flash', reasoning: { efforts: [{ id: 'high', name: '高' }], defaultEffort: 'high' } },
          ],
        }],
      }
    },
  }
  /** 没加载的会话。rc.3 的 resolveAgent 正常返回前，已经将恢复的实例发布到 agents。 */
  const cold = new Set()
  const agentRegistry = {
    get: id => (cold.has(id) ? undefined : agents.get(id)),
    list: () => [...agents.keys()].filter(id => !cold.has(id)).map(id => ({ id })),
  }
  const agentPresets = {
    list: async () => [{ id: 'standard', name: '标准模式' }, { id: 'minimal', name: '极简模式' }],
    presetForSession: session => presets.get(session.id),
  }
  const workspaceRegistry = {
    list: () => [workspace, other],
    async archiveSession(id) { archived.push(id) },
  }

  function emit(name, ...args) {
    for (const entry of listeners.filter(item => item.name === name && !item.scope.layer.startsWith('agent:'))) entry.listener(...args)
  }

  return {
    home, prefsFile, services, sections, restrictions, tools, routes, events, archived, created, selectedModels, prompts, records, permissions,
    addAgent,
    setPending: (agent, kinds) => pending.set(agent.id, kinds),
    emit,
    /** 会话被卸载（还在，没加载）。 */
    unload(agent) {
      cold.add(agent.id)
    },
    /** 打开这一行（插件页里打开），等它的 inject 回调跑完。locale 是这一行配置的宿主语言。 */
    async open(locale = 'zh', config = {}) {
      const row = new Scope('global')
      process.env.DSH_HOME = home
      apply(row, { locale, ...config })
      await Promise.all(waiting.splice(0))
      return row
    },
    /** 新会话问用户（等待回答、审批、计划审阅）：它 agent.ctx 上的 user-questions/request 监听依次处理。 */
    ask(agent, kind, respond = () => 'asked', callId) {
      const chain = listeners.filter(item => item.name === 'user-questions/request' && item.scope === agent.ctx)
      const request = { questions: [{ intent: { kind } }], ...(callId ? { wait: { callId } } : {}) }
      const run = at => (at < chain.length ? chain[at].listener(request, () => run(at + 1)) : respond())
      return run(0)
    },
    approval(agent, respond = () => 'approved') {
      const chain = listeners.filter(item => item.name === 'approval/request' && item.scope === agent.ctx)
      const run = at => (at < chain.length ? chain[at].listener({ request: { id: `approval-${at}` } }, () => run(at + 1)) : respond())
      return run(0)
    },
    autoApprove(agent) {
      return agent.ctx.on('approval/request', (_request, _next) => 'allowed-once', { prepend: true })
    },
    /** 这个 Agent 上挂着的提示词段、被藏掉的工具。 */
    sectionsOn: agent => sections.filter(item => item.layer === agent.ctx.layer && item.name === SECTION),
    deniedOn: agent => restrictions.filter(item => item.layer === agent.ctx.layer).flatMap(item => item.deny),
    /** 让会话控制器加载 Agent 时等着，返回放行函数。 */
    holdResolve() {
      let release
      resolveGate = new Promise((resolve) => { release = resolve })
      return () => { resolveGate = undefined; release() }
    },
    /** 存档里记着的新会话。 */
    storedChildren: () => JSON.parse(readFileSync(join(home, 'dsh-workbench', 'session-cards.json'), 'utf8')).children,
    /** 存档里记着的上一次选的模型。 */
    storedLastModel: () => JSON.parse(readFileSync(join(home, 'dsh-workbench', 'session-cards.json'), 'utf8')).lastModel,
    storedNotices: () => JSON.parse(readFileSync(join(home, 'dsh-workbench', 'session-cards.json'), 'utf8')).notices ?? {},
    /** 调一个 GET 路由。 */
    async get(path) {
      const response = await routes.get(path.split('?')[0]).fetch(new Request(`http://dsh.test${path}`, { method: 'GET' }))
      return { status: response.status, body: await response.json() }
    },
    /** 调一个 POST 路由。 */
    async post(path, body) {
      const payload = typeof body === 'string' ? body : JSON.stringify(body)
      const response = await routes.get(path).fetch(new Request(`http://dsh.test${path}`, { method: 'POST', body: payload }))
      return { status: response.status, body: await response.json() }
    },
    async settle() {
      for (let round = 0; round < 5; round++) await new Promise(resolve => setImmediate(resolve))
    },
    cleanup() {
      rmSync(home, { recursive: true, force: true })
    },
  }
}

// ---------- 第 5 条：子会话上挂的东西要能撤 ----------

test('row off and on again: the child keeps one prompt section, no throw, and nothing is reported while the row is off', async (t) => {
  const host = createHost({ children: { 'child-9': { parentId: 'parent', cardId: 'c1', title: '更正发布页', startedAt: 1 } } })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const child = host.addAgent('child-9')
  let row = await host.open()
  assert.equal(host.sectionsOn(child).length, 1)
  assert.deepEqual(host.deniedOn(child), [PROPOSE])
  host.ask(child, 'question')
  await host.settle()
  assert.equal(parent.followups.length, 1)
  assert.equal(parent.followups[0].source.state, 'waiting')

  row.dispose()
  assert.equal(host.sectionsOn(child).length, 0, 'the child prompt section goes with the row')
  assert.deepEqual(host.deniedOn(child), [], 'so does the tool restriction')
  assert.equal(host.ask(child, 'approval'), 'asked', 'the question still reaches whoever handles it')
  await host.settle()
  assert.equal(parent.followups.length, 1, 'no report while the row is off')

  row = await host.open()
  assert.equal(host.sectionsOn(child).length, 1)
  assert.deepEqual(host.deniedOn(child), [PROPOSE], 'the tool exists again before the child is restricted')
  host.ask(child, 'plan-review')
  await host.settle()
  assert.equal(parent.followups.length, 2)
  assert.equal(parent.followups[1].source.state, 'plan')
  row.dispose()
})

test('the report to the parent session gives the state in the same words as the card summary, in both languages', async (t) => {
  for (const [locale, opening] of [
    ['zh', '【新会话回报】你提议、用户开始的新会话「更正发布页」状态：等待回答。'],
    ['en', '[New session report] State of the new session "更正发布页" that you proposed and the user started: Waiting for answer.'],
  ]) {
    const host = createHost({ children: { 'child-9': { parentId: 'parent', cardId: 'c1', title: '更正发布页', startedAt: 1 } } })
    t.after(() => host.cleanup())
    const parent = host.addAgent('parent')
    const child = host.addAgent('child-9')
    const row = await host.open(locale)
    host.ask(child, 'question')
    await host.settle()
    assert.equal(parent.followups.length, 1)
    const text = parent.followups[0].content[0].text
    assert.ok(text.startsWith(opening), text)
    assert.match(text, locale === 'zh'
      ? /状态和最后一句只是该会话的说法。向用户报告已完成前，应先核对改动或结果。/
      : /The status and last sentence are that session's account\. Verify the changes or result before telling the user it is done\./)
    row.dispose()
  }
})

test('a pending approval audit event reports once and an already-decided approval is skipped', async t => {
  const host = createHost({ children: {
    'child-waiting': { parentId: 'parent', cardId: 'c1', title: '等待审批', startedAt: 1 },
    'child-approved': { parentId: 'parent', cardId: 'c2', title: '自动允许', startedAt: 2 },
  } })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const waiting = host.addAgent('child-waiting')
  const approved = host.addAgent('child-approved')
  const row = await host.open()

  host.setPending(waiting, ['approval'])
  host.emit('session/event', waiting.session, { type: 'approval/asked', data: { id: 'waiting-approval' } })
  await new Promise(resolve => setTimeout(resolve, 20))
  await host.settle()
  assert.equal(parent.followups.length, 1)
  assert.equal(parent.followups[0].source.state, 'approval')

  host.emit('session/event', approved.session, { type: 'approval/asked', data: { id: 'allowed-approval' } })
  host.emit('session/event', approved.session, { type: 'approval/decided', data: { id: 'allowed-approval', outcome: 'allowed-once' } })
  await new Promise(resolve => setTimeout(resolve, 20))
  await host.settle()
  assert.equal(parent.followups.length, 1)
  row.dispose()
})

test('a child reports both approvals in one turn after the first decision without another running status event', async t => {
  const host = createHost({ children: { 'child-9': { parentId: 'parent', cardId: 'c1', title: '更正发布页', startedAt: 1 } } })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const child = host.addAgent('child-9')
  const row = await host.open()
  t.after(() => row.dispose())
  child.status = 'running'
  host.emit('session/event', child.session, { type: 'turn/start', data: { turn: 1 } })
  host.setPending(child, ['approval'])
  const first = Promise.withResolvers()
  host.emit('session/event', child.session, { type: 'approval/asked', data: { id: 'first' } })
  assert.equal(host.approval(child, () => first.promise), first.promise)
  await host.settle()
  assert.equal(parent.followups.length, 1)
  assert.equal(parent.followups[0].source.state, 'approval')
  first.resolve('allowed-once')
  assert.equal(await first.promise, 'allowed-once')
  host.setPending(child, [])
  host.emit('session/event', child.session, { type: 'approval/decided', data: { id: 'first', outcome: 'allowed-once' } })
  host.emit('session/event', child.session, { type: 'tool/result', data: { turn: 1, message: { toolCallId: 'first-call' } } })

  host.setPending(child, ['approval'])
  const second = Promise.withResolvers()
  host.emit('session/event', child.session, { type: 'approval/asked', data: { id: 'second' } })
  assert.equal(host.approval(child, () => second.promise), second.promise)
  await host.settle()
  assert.equal(parent.followups.length, 2)
  assert.equal(parent.followups[1].source.state, 'approval')
  assert.notEqual(parent.followups[0].id, parent.followups[1].id)
  second.resolve('rejected')
  assert.equal(await second.promise, 'rejected')
  host.setPending(child, [])
  host.emit('session/event', child.session, { type: 'approval/decided', data: { id: 'second', outcome: 'rejected' } })
})

test('子会话在同一轮连续提问，回答或取消后下一次同类请求仍会回报', async t => {
  const host = createHost({ children: { child: { parentId: 'parent', cardId: 'c', title: '核对', startedAt: 1 } } })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const child = host.addAgent('child')
  const row = await host.open()
  t.after(() => row.dispose())
  child.status = 'running'
  host.setPending(child, ['question'])
  host.emit('session/event', child.session, { type: 'turn/start', data: { turn: 1 } })
  for (const callId of [undefined, 'second', 'root:ptc:1']) {
    const answer = Promise.withResolvers()
    const result = host.ask(child, 'question', () => answer.promise, callId)
    await host.settle()
    if (callId === 'second') {
      answer.reject(new Error('cancelled'))
      await assert.rejects(result, /cancelled/)
    } else {
      answer.resolve({ answers: [{ id: 'q', selected: ['x'] }] })
      assert.deepEqual(await result, { answers: [{ id: 'q', selected: ['x'] }] })
    }
  }
  assert.deepEqual(parent.followups.map(message => message.source.state), ['waiting', 'waiting', 'waiting'])
  assert.equal(new Set(parent.followups.map(message => message.id)).size, 3)
})

test('a rule-approved child request skips the approval report and reaches only the later handlers', async t => {
  const host = createHost({ children: { 'child-9': { parentId: 'parent', cardId: 'c1', title: '更正发布页', startedAt: 1 } } })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const child = host.addAgent('child-9')
  const autoRule = host.autoApprove(child)
  const row = await host.open()
  assert.equal(host.approval(child), 'allowed-once')
  await host.settle()
  assert.equal(parent.followups.length, 0)
  autoRule()
  assert.equal(host.approval(child), 'approved')
  await host.settle()
  assert.equal(parent.followups.length, 1)
  assert.equal(parent.followups[0].source.state, 'approval')
  row.dispose()
})

async function finishChild(host, child, { text = '完成了。', reason = { kind: 'completed' }, user = false } = {}) {
  child.status = 'running'
  host.emit('session/event', child.session, { type: 'turn/start', data: { turn: (child.nextTurn ?? 0) + 1 } })
  child.nextTurn = (child.nextTurn ?? 0) + 1
  if (user) host.emit('session/event', child.session, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '用户补充' }] } })
  host.emit('session/event', child.session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
  host.emit('session/event', child.session, { type: 'turn/end', data: { reason } })
  child.status = 'idle'
  host.emit('agent/status', { agent: child, status: 'idle' })
  await new Promise(resolve => setTimeout(resolve, 450))
  await host.settle()
}

test('未正常结束的轮次按实际结果回报，重新加载卡片不会再投递或继续子会话', async t => {
  const host = createHost({ children: { child: { parentId: 'parent', cardId: 'c1', title: '核对说明', startedAt: 1 } } })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const child = host.addAgent('child')
  const row = await host.open()
  await finishChild(host, child, { reason: { kind: 'max-tokens' }, text: '核对到第二节' })
  assert.deepEqual(parent.followups.map(message => message.source.state), ['interrupted'])
  await row.dispose()
  const reopened = await host.open()
  t.after(() => reopened.dispose())
  await host.settle()
  assert.equal(parent.followups.length, 1)
  assert.deepEqual(parent.injected, [])
  assert.deepEqual(host.prompts, [])
})

test('wake waits until every child in the family has stopped, then combines latest notices in order', async t => {
  const host = createHost({ children: {
    'child-1': { parentId: 'parent', cardId: 'c1', title: '先做', startedAt: 1 },
    'child-2': { parentId: 'parent', cardId: 'c2', title: '后做', startedAt: 2 },
  } })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const first = host.addAgent('child-1')
  const second = host.addAgent('child-2')
  second.status = 'running'
  const row = await host.open()
  await finishChild(host, first, { text: '先做完。' })
  assert.equal(parent.followups.length, 0)
  await finishChild(host, second, { text: '后做完。' })
  assert.equal(parent.followups.length, 1)
  assert.match(parent.followups[0].content[0].text, /先做完。/)
  assert.match(parent.followups[0].content[0].text, /后做完。/)
  assert.ok(parent.followups[0].content[0].text.indexOf('先做完。') < parent.followups[0].content[0].text.indexOf('后做完。'))
  row.dispose()
})

test('children waiting for approval, an answer or plan review do not block the family wake', async t => {
  for (const pendingInput of ['approval', 'question', 'other']) {
    await t.test(pendingInput, async t => {
      const host = createHost({ children: {
        'child-1': { parentId: 'parent', cardId: 'c1', title: '先做', startedAt: 1 },
        'child-2': { parentId: 'parent', cardId: 'c2', title: '等待中', startedAt: 2 },
      } })
      t.after(() => host.cleanup())
      const parent = host.addAgent('parent')
      const first = host.addAgent('child-1')
      const second = host.addAgent('child-2')
      second.status = 'running'
      host.setPending(second, [pendingInput])
      const row = await host.open()
      await finishChild(host, first)
      assert.equal(parent.followups.length, 1)
      row.dispose()
    })
  }
})

test('a parent idle event without an undelivered notice does not wake it', async t => {
  const host = createHost()
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const row = await host.open()
  host.emit('agent/status', { agent: parent, status: 'idle' })
  await host.settle()
  assert.equal(parent.followups.length, 0)
  row.dispose()
})

test('wake waits for a running parent turn and retries at its turn end', async t => {
  const host = createHost({ children: { 'child-9': { parentId: 'parent', cardId: 'c1', title: '更正发布页', startedAt: 1 } } })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const child = host.addAgent('child-9')
  parent.status = 'running'
  const row = await host.open()
  await finishChild(host, child)
  assert.equal(parent.followups.length, 0)
  parent.status = 'idle'
  host.emit('session/event', parent.session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await host.settle()
  assert.equal(parent.followups.length, 1)
  row.dispose()
})

test('wake does not run when the parent has queued user input or pending interaction', async t => {
  for (const blocked of [{ queued: [{ source: { kind: 'user' } }] }, { pendingInput: ['approval'] }, { pendingInput: ['question'] }, { pendingInput: ['other'] }]) {
    await t.test(JSON.stringify(blocked), async t => {
      const host = createHost({ children: { 'child-9': { parentId: 'parent', cardId: 'c1', title: '更正发布页', startedAt: 1 } } })
      t.after(() => host.cleanup())
      const parent = host.addAgent('parent')
      if (blocked.queued) parent.inbox.nextTurn.push(...blocked.queued)
      else host.setPending(parent, blocked.pendingInput)
      const child = host.addAgent('child-9')
      const row = await host.open()
      await finishChild(host, child)
      assert.equal(parent.followups.length, 0)
      assert.equal(parent.injected.length, 0)
      row.dispose()
    })
  }
})

test('wake is suppressed after a user-stopped or errored parent turn', async t => {
  for (const reason of [{ kind: 'aborted', reason: { kind: 'user' } }, { kind: 'error' }]) {
    await t.test(reason.kind, async t => {
      const host = createHost({ children: { 'child-9': { parentId: 'parent', cardId: 'c1', title: '更正发布页', startedAt: 1 } } })
      t.after(() => host.cleanup())
      const parent = host.addAgent('parent')
      const child = host.addAgent('child-9')
      const row = await host.open()
      host.emit('session/event', parent.session, { type: 'turn/end', data: { reason } })
      await finishChild(host, child)
      assert.equal(parent.followups.length, 0)
      row.dispose()
    })
  }
})

test('a parent turn aborted by another session does not count as a user stop', async t => {
  const host = createHost({ children: { 'child-9': { parentId: 'parent', cardId: 'c1', title: '更正发布页', startedAt: 1 } } })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const child = host.addAgent('child-9')
  const row = await host.open()
  host.emit('session/event', parent.session, { type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: 'parent' } } } })
  await finishChild(host, child)
  assert.equal(parent.followups.length, 1)
  row.dispose()
})

test('a child turn started by its user reports but does not wake the parent', async t => {
  const host = createHost({ children: { 'child-9': { parentId: 'parent', cardId: 'c1', title: '更正发布页', startedAt: 1 } } })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const child = host.addAgent('child-9')
  const row = await host.open()
  await finishChild(host, child, { user: true })
  assert.equal(parent.followups.length, 0)
  assert.equal(parent.injected.length, 0)
  assert.equal(Object.keys(host.storedNotices()).length, 1)
  row.dispose()
})

test('only the first message in a child turn decides whether the user initiated that turn', async t => {
  const host = createHost({ children: { 'child-9': { parentId: 'parent', cardId: 'c1', title: '更正发布页', startedAt: 1 } } })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const child = host.addAgent('child-9')
  const row = await host.open()
  child.status = 'running'
  host.emit('session/event', child.session, { type: 'turn/start', data: { turn: 1 } })
  host.emit('session/event', child.session, { type: 'user/message', data: { source: { kind: REPORT_SOURCE }, content: [{ type: 'text', text: '自动开始' }] } })
  host.emit('session/event', child.session, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '用户补充' }] } })
  host.emit('session/event', child.session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '结束' }] } } })
  host.emit('session/event', child.session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  child.status = 'idle'
  host.emit('agent/status', { agent: child, status: 'idle' })
  await new Promise(resolve => setTimeout(resolve, 450))
  await host.settle()
  assert.equal(parent.followups.length, 1)
  row.dispose()
})

test('a card-started child prompt remains automatic when turn/start precedes its first user-role message', async t => {
  const { host, row, start } = await setupPendingStart(t, 'automatic-first-message')
  const result = await start()
  assert.equal(result.body.ok, true)
  const child = row.agents.get('child-1')
  host.emit('session/event', child.session, { type: 'turn/start', data: { turn: 1 } })
  host.emit('session/event', child.session, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '卡片交接说明' }] } })
  host.emit('session/event', child.session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '新会话完成。' }] } } })
  host.emit('session/event', child.session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  child.status = 'idle'
  host.emit('agent/status', { agent: child, status: 'idle' })
  await new Promise(resolve => setTimeout(resolve, 450))
  await host.settle()
  assert.equal(host.storedNotices().parent['child-1'].userTurn, false)
  row.dispose()
})

test('automatic wakeups stop at the configured limit and a parent user message resets the limit', async t => {
  const host = createHost({ children: { 'child-9': { parentId: 'parent', cardId: 'c1', title: '更正发布页', startedAt: 1 } } })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const child = host.addAgent('child-9')
  const row = await host.open('zh', { autoWakeLimit: 1 })
  await finishChild(host, child, { text: '第一次。' })
  assert.equal(parent.followups.length, 1)
  child.status = 'running'
  await finishChild(host, child, { text: '第二次。' })
  assert.equal(parent.followups.length, 1)
  assert.ok(Object.keys(host.storedNotices()).length > 0)
  host.emit('session/event', parent.session, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '继续' }] } })
  await host.settle()
  assert.equal(parent.injected.length, 1)
  row.dispose()
})

test('autoWakeLimit is a positive integer configuration with a default of ten', async t => {
  for (const value of [0, -1, 1.5, '10', null]) {
    const host = createHost()
    t.after(() => host.cleanup())
    await assert.rejects(() => host.open('zh', { autoWakeLimit: value }), /autoWakeLimit/)
  }
})

test('proposalExpiryDays is a positive integer configuration with a default of seven', async t => {
  for (const value of [0, -1, 1.5, '7', null]) {
    const host = createHost()
    t.after(() => host.cleanup())
    await assert.rejects(() => host.open('zh', { proposalExpiryDays: value }), /proposalExpiryDays/)
  }
})

test('automatic turns cannot directly start from userQuote or always-new ask settings', async t => {
  const host = createHost({ prefs: { ownSession: 'always-new' } })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const row = await host.open()
  host.events.set('parent', [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', data: { source: { kind: REPORT_SOURCE }, content: [{ type: 'text', text: '子会话已经完成' }] } },
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '这件事另开一个会话做' }] } },
  ])
  const direct = await propose(host, parent, { title: '自动直接开', brief: '核对', userQuote: '另开一个会话' }, 'automatic-direct')
  assert.equal(direct.notStarted, 'automatic')
  assert.equal(direct.card.started, undefined)
  const ask = await propose(host, parent, { title: '自动询问', brief: '核对', ask: true }, 'automatic-ask')
  assert.equal(ask.card.kind, 'ask')
  assert.equal(ask.card.started, undefined)
  row.dispose()
})

test('model can withdraw a pending proposal, while started, closed, expired and missing cards explain that it must not reopen the same task', async t => {
  const host = createHost()
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const row = await host.open('zh', { proposalExpiryDays: 7 })
  host.events.set('parent', [...turnOf(1, '核对'), ...pendingCard(1, 'withdraw-me', '撤回这件事')])
  const withdraw = host.tools.get(PROPOSE)
  const success = await withdraw.execute({ title: '撤回这件事', withdraw: true }, { agent: parent, callId: 'withdraw-1', signal: AbortSignal.timeout(1000) })
  assert.equal(success.withdrawn, true)
  assert.equal(host.records.at(-1).data.action, 'withdraw')

  host.events.set('parent', [...pendingCard(1, 'started', '已开始'), { type: CARD_RECORD, ignorable: true, data: { cardId: 'started', action: 'start', childId: 'child-1', options: {} } }])
  const started = await withdraw.execute({ title: '已开始', withdraw: true }, { agent: parent, callId: 'withdraw-2', signal: AbortSignal.timeout(1000) })
  assert.equal(started.withdrawn, false)
  assert.equal(started.reason, 'started')
  assert.match(withdraw.output.render({}, started)[0].text, /不要再开同一件事/)

  host.events.set('parent', [...pendingCard(1, 'closed', '已关闭'), { type: CARD_RECORD, ignorable: true, data: { cardId: 'closed', action: 'dismiss' } }])
  const closed = await withdraw.execute({ title: '已关闭', withdraw: true }, { agent: parent, callId: 'withdraw-3', signal: AbortSignal.timeout(1000) })
  assert.equal(closed.withdrawn, false)
  assert.equal(closed.reason, 'closed')
  const missing = await withdraw.execute({ title: '找不到', withdraw: true }, { agent: parent, callId: 'withdraw-4', signal: AbortSignal.timeout(1000) })
  assert.equal(missing.withdrawn, false)
  assert.equal(missing.reason, 'not-found')

  host.events.set('parent', pendingCard(1, 'expired', '已过期'))
  host.events.get('parent')[1].time = 0
  const expired = await withdraw.execute({ title: '已过期', withdraw: true }, { agent: parent, callId: 'withdraw-5', signal: AbortSignal.timeout(1000) })
  assert.equal(expired.withdrawn, false)
  assert.equal(expired.reason, 'expired')
  row.dispose()
})

test('proposal expiry is recorded on session activity and an expired card cannot start', async t => {
  const host = createHost()
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const row = await host.open('zh', { proposalExpiryDays: 1 })
  host.events.set('parent', [...pendingCard(1, 'old', '过期卡')])
  const cardEvents = host.events.get('parent')
  cardEvents[1].data.meta.card.createdAt = 0
  parent.session.publishing = true
  host.emit('session/event', parent.session, { type: 'turn/start', data: { turn: 2 } })
  host.emit('session/event', parent.session, { type: 'tool/result', data: { turn: 2 } })
  parent.session.publishing = false
  await host.settle()
  assert.equal(host.records.filter(record => record.data.cardId === 'old' && record.data.action === 'expire').length, 1)
  const answer = await host.post('/api/dsh-workbench.session-cards.act', { sessionId: 'parent', cardId: 'old', verb: 'start', options: START_OPTIONS })
  assert.equal(answer.body.error?.code, 'card-decided')
  row.dispose()
})

test('an archived parent or a closed card keeps the notice without waking', async t => {
  for (const mode of ['archived', 'closed']) {
    await t.test(mode, async t => {
      const host = createHost({ children: { 'child-9': { parentId: 'parent', cardId: 'c1', title: '更正发布页', startedAt: 1 } } })
      t.after(() => host.cleanup())
      const parent = host.addAgent('parent')
      const child = host.addAgent('child-9')
      const row = await host.open()
      if (mode === 'archived') row.workspaceRegistry.archivedSessionIds = ['parent']
      if (mode === 'closed') host.events.set('parent', [...pendingCard(1, 'c1', '更正发布页'), { type: 'plugin:dsh-workbench/session-card', ignorable: true, data: { cardId: 'c1', action: 'dismiss' } }])
      await finishChild(host, child)
      assert.equal(parent.followups.length, 0)
      row.dispose()
    })
  }
})

test('pending notices are delivered once after restart without any further session events', async t => {
  const host = createHost({ children: { 'child-9': { parentId: 'parent', cardId: 'c1', title: '更正发布页', startedAt: 1 } } })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const child = host.addAgent('child-9')
  parent.status = 'running'
  let row = await host.open()
  await finishChild(host, child)
  assert.equal(parent.followups.length, 0)
  assert.equal(host.storedNotices().parent['child-9'].delivered, false)
  await row.dispose()
  parent.status = 'idle'
  row = await host.open()
  await host.settle()
  assert.equal(parent.followups.length, 1)
  assert.equal(host.storedNotices().parent['child-9'].delivered, true)
  await row.dispose()
  row = await host.open()
  await host.settle()
  assert.equal(parent.followups.length, 1)
  row.dispose()
})

test('restart checks every parent with pending notices including an unloaded parent', async t => {
  const children = Object.fromEntries(['first', 'second'].map(name => [`child-${name}`, {
    parentId: `parent-${name}`, cardId: `card-${name}`, title: name, startedAt: 1,
  }]))
  const notices = Object.fromEntries(['first', 'second'].map(name => [`parent-${name}`, {
    [`child-${name}`]: {
      parentId: `parent-${name}`, childId: `child-${name}`, cardId: `card-${name}`, title: name,
      state: 'done', last: `${name} complete`, sequence: 1, delivered: false, userTurn: false,
    },
  }]))
  const host = createHost({ children, notices })
  t.after(() => host.cleanup())
  const parents = ['first', 'second'].map(name => host.addAgent(`parent-${name}`))
  for (const name of ['first', 'second']) host.addAgent(`child-${name}`)
  host.unload(parents[1])
  const row = await host.open()
  t.after(() => row.dispose())
  await host.settle()
  for (const parent of parents) assert.equal(parent.followups.length, 1, parent.id)
  assert.notEqual(parents[0].followups[0].id, parents[1].followups[0].id)
  assert.equal(host.storedNotices()['parent-first']['child-first'].delivered, true)
  assert.equal(host.storedNotices()['parent-second']['child-second'].delivered, true)
})

test('an already queued notice ID is recognized after restart and is not delivered twice', async t => {
  const notices = { parent: { 'child-9': {
    parentId: 'parent', childId: 'child-9', cardId: 'c1', title: '更正发布页', state: 'done', last: '完成',
    sequence: 1, delivered: false, userTurn: false, deliveryId: 'notice-once',
  } } }
  const host = createHost({
    children: { 'child-9': { parentId: 'parent', cardId: 'c1', title: '更正发布页', startedAt: 1 } }, notices,
  })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  parent.inbox.nextTurn.push({ id: 'notice-once' })
  const row = await host.open()
  await host.settle()
  assert.equal(parent.followups.length, 0)
  assert.equal(host.storedNotices().parent['child-9'].delivered, true)
  row.dispose()
})

test('wake rechecks pending input, archive and running status after every asynchronous lookup', async t => {
  const waits = [
    { label: 'parent load', operation: 'resolveAgent', sessionId: 'parent', unloadParent: true },
    { label: 'parent state', operation: 'state', sessionId: 'parent' },
    { label: 'family state', operation: 'state', sessionId: 'child-9' },
  ]
  const changes = ['child-state', 'user-message', 'archive', 'card-close', 'parent-running']

  for (const wait of waits) {
    for (const change of changes) {
      await t.test(`${wait.label}: ${change}`, async t => {
        const entered = Promise.withResolvers()
        const release = Promise.withResolvers()
        let blocked = false
        const host = createHost({
          children: { 'child-9': { parentId: 'parent', cardId: 'c1', title: '更正发布页', startedAt: 1 } },
          asyncGate: async (operation, sessionId) => {
            if (!blocked && operation === wait.operation && sessionId === wait.sessionId) {
              blocked = true
              entered.resolve()
              await release.promise
            }
          },
        })
        t.after(() => host.cleanup())
        const parent = host.addAgent('parent')
        const child = host.addAgent('child-9')
        if (wait.unloadParent) host.unload(parent)
        const row = await host.open()
        t.after(() => row.dispose())

        if (change === 'child-state') t.mock.method(Date, 'now', () => 100)
        host.ask(child, 'question')
        await entered.promise

        if (change === 'child-state') {
          host.ask(child, 'approval')
          for (let attempt = 0; attempt < 20 && host.storedNotices().parent?.['child-9']?.state !== 'approval'; attempt++) {
            await new Promise(resolve => setImmediate(resolve))
          }
          assert.equal(host.storedNotices().parent['child-9'].state, 'approval')
        } else if (change === 'user-message') {
          parent.inbox.nextTurn.push({ id: `user-${wait.label}`, role: 'user', source: { kind: 'user' }, content: [] })
          host.emit('session/event', parent.session, { type: 'user/message', data: { source: { kind: 'user' } } })
        } else if (change === 'archive') {
          row.workspaceRegistry.archivedSessionIds = ['parent']
        } else if (change === 'card-close') {
          host.events.set('parent', [
            ...pendingCard(1, 'c1', '更正发布页'),
            { type: CARD_RECORD, ignorable: true, data: { cardId: 'c1', action: 'dismiss' } },
          ])
        } else {
          parent.status = 'running'
          host.emit('agent/status', { agent: parent, status: 'running' })
        }

        release.resolve()
        for (let attempt = 0; attempt < 40; attempt++) {
          if (change === 'child-state' && parent.followups.length === 2) break
          if (change === 'user-message' && parent.injected.length === 1) break
          await new Promise(resolve => setImmediate(resolve))
        }
        await host.settle()
        const notice = host.storedNotices().parent['child-9']
        if (change === 'child-state') {
          assert.deepEqual(parent.followups.map(message => message.source.state), ['waiting', 'approval'])
          assert.equal(notice.state, 'approval')
          assert.equal(notice.delivered, true)
        } else if (change === 'user-message') {
          assert.equal(parent.followups.length, 0)
          assert.equal(parent.injected.length, 1)
          assert.equal(notice.delivered, true)
        } else if (change === 'archive' || change === 'card-close') {
          assert.equal(parent.followups.length, 0)
          assert.equal(notice.delivered, false)
        } else {
          assert.equal(parent.followups.length, 0)
          assert.equal(notice.delivered, false)
          parent.status = 'idle'
          host.emit('session/event', parent.session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
          await host.settle()
          assert.equal(parent.followups.length, 1)
          assert.equal(host.storedNotices().parent['child-9'].delivered, true)
        }
      })
    }
  }
})

test('a report already on its way when the row turns off is dropped', async (t) => {
  const host = createHost({ children: { 'child-9': { parentId: 'parent', cardId: 'c1', title: '更正发布页', startedAt: 1 } } })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const child = host.addAgent('child-9')
  const row = await host.open()
  // 父会话没加载：回报要等会话控制器把它加载起来，这期间这一行被关掉
  host.unload(parent)
  const release = host.holdResolve()
  host.ask(child, 'question')
  row.dispose()
  release()
  await host.settle()
  assert.deepEqual(parent.followups, [])
})

test('a disposed child agent takes its rules with it; the agent that replaces it gets them again', async (t) => {
  const host = createHost({ children: { 'child-9': { parentId: 'parent', cardId: 'c1', title: '更正发布页', startedAt: 1 } } })
  t.after(() => host.cleanup())
  host.addAgent('parent')
  const child = host.addAgent('child-9')
  const row = await host.open()
  assert.equal(host.sectionsOn(child).length, 1)
  host.emit('agent/disposed', { agent: child })
  assert.equal(host.sectionsOn(child).length, 0)
  assert.deepEqual(host.deniedOn(child), [])
  const next = host.addAgent('child-9')
  host.emit('agent/created', { agent: next })
  assert.equal(host.sectionsOn(next).length, 1)
  assert.deepEqual(host.deniedOn(next), [PROPOSE])
  row.dispose()
  assert.equal(host.sectionsOn(next).length, 0)
})

// ---------- 第 5 条：开会话中途失败要收拾干净 ----------

const START_OPTIONS = { workspaceId: 'w1', worktree: false, agentPreset: 'standard', model: { provider: 'p', model: 'pro' }, reasoningEffort: 'high', permission: 'workspace-write' }

/** 在隔离宿主留一张待开始的卡。 */
async function setupPendingStart(t, cardId, options = {}) {
  const host = createHost(options)
  t.after(() => host.cleanup())
  host.addAgent('parent')
  host.events.set('parent', [...turnOf(1, '核对说明'), ...pendingCard(1, cardId, '核对说明')])
  const row = await host.open()
  t.after(() => row.dispose())
  const start = (overrides = {}) => host.post('/api/dsh-workbench.session-cards.act', {
    sessionId: 'parent', cardId, verb: 'start', options: { ...START_OPTIONS, ...overrides },
  })
  const file = join(host.home, 'dsh-workbench', 'session-cards.json')
  function blockWrites() {
    renameSync(file, file + '.saved')
    mkdirSync(file)
  }
  function allowWrites() {
    renameSync(file, file + '.blocked-directory')
    renameSync(file + '.saved', file)
  }
  return { host, row, start, blockWrites, allowWrites }
}

for (const field of ['reasoningEffort', 'permission']) test('普通卡片首次开始就能写入记录，缺少可选项 ' + field, async t => {
  const { host, row, start } = await setupPendingStart(t, 'first-start')
  if (field === 'reasoningEffort') {
    row.modelController.catalog = async () => ({ routableProviders: ['p'], groups: [{ id: 'p', models: [{ id: 'pro', name: 'Pro' }] }] })
  } else {
    row.get('permissionPresets').catalog = () => ({ options: [] })
  }
  const result = await start({ [field]: undefined })
  assert.equal(result.status, 200)
  assert.equal(host.created.length, 1)
  const options = { ...START_OPTIONS }
  delete options[field]
  assert.deepEqual(host.records, [{
    sessionId: 'parent', type: CARD_RECORD,
    data: { cardId: 'first-start', action: 'start', childId: result.body.value.childId, options },
  }])
})

test('a child whose initial registration cannot be saved is archived before the card can be retried', async t => {
  const { host, start, blockWrites, allowWrites } = await setupPendingStart(t, 'registration-error')
  blockWrites()
  const result = await start()
  allowWrites()
  assert.equal(result.body.error?.code, 'start-failed')
  assert.deepEqual(host.archived, ['child-1'])
  assert.deepEqual(host.storedChildren(), {})
  assert.deepEqual(host.prompts, [])
})

test('a temporary storage failure during rollback still releases child rules and archives the failed child', async t => {
  const { host, row, start, blockWrites, allowWrites } = await setupPendingStart(t, 'rollback-error', {
    failPrompt: () => { blockWrites(); return true },
  })
  const archive = row.workspaceRegistry.archiveSession
  row.workspaceRegistry.archiveSession = async (...args) => {
    await archive(...args)
    allowWrites()
  }
  const result = await start()
  assert.equal(result.body.error?.code, 'start-failed')
  assert.deepEqual(host.archived, ['child-1'])
  assert.deepEqual(host.deniedOn(row.agents.get('child-1')), [])
  assert.deepEqual(host.storedChildren(), {})
})

test('an asynchronous child-rule cleanup failure settles before rollback answers and does not prevent archiving', async t => {
  const { host, row, start } = await setupPendingStart(t, 'rule-cleanup-error', { failPrompt: true })
  const entered = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const create = row.sessionController.create
  row.sessionController.create = async request => {
    const created = await create(request)
    const agent = row.agents.get(created.sessionId)
    const listen = agent.ctx.on.bind(agent.ctx)
    agent.ctx.on = (...args) => {
      const remove = listen(...args)
      return () => {
        remove()
        entered.resolve()
        const cleanup = finish.promise.then(() => { throw new Error('listener cleanup failed') })
        cleanup.catch(() => {}) // 旧实现会忽略这个 Promise；红测仍应能检查用户收到的结果。
        return cleanup
      }
    }
    return created
  }
  let answered = false
  const action = start().then(result => { answered = true; return result })
  await entered.promise
  try {
    await host.settle()
    assert.equal(answered, false, 'rollback should still own the unfinished cleanup')
  } finally {
    finish.resolve()
    await action
  }
  assert.equal((await action).body.error?.code, 'start-failed')
  assert.deepEqual(host.archived, ['child-1'])
  assert.deepEqual(host.storedChildren(), {})
  assert.deepEqual(host.deniedOn(row.agents.get('child-1')), [])
})

test('when the worktree cleanup service disappears the failed start still reports its unconfirmed worktree', async t => {
  let unavailable = false
  const { host, row, start } = await setupPendingStart(t, 'missing-cleanup-service', {
    worktrees: worktreeService(null),
    failPrompt: () => { unavailable = true; return true },
  })
  const get = row.get.bind(row)
  row.get = name => {
    if (unavailable && name === 'worktrees') throw new Error('service retired')
    return get(name)
  }
  const result = await start({ worktree: true })
  assert.equal(result.body.error?.worktree, WORKTREE.path)
  assert.deepEqual(host.archived, ['child-1'])
})

test('a warning sink that has already shut down cannot interrupt rollback', async t => {
  const { host, row, start, blockWrites, allowWrites } = await setupPendingStart(t, 'cleanup-warning-error', {
    failPrompt: () => { blockWrites(); return true },
  })
  Object.defineProperty(row.constructor.prototype, 'logger', { value: { warn() { throw new Error('logger closed') } } })
  const result = await start()
  allowWrites()
  assert.equal(result.body.error?.code, 'start-failed')
  assert.deepEqual(host.archived, ['child-1'])
  assert.deepEqual(host.deniedOn(row.agents.get('child-1')), [])
})

test('after the first message was accepted a preference write failure still leaves the card started', async t => {
  const { host, start, blockWrites, allowWrites } = await setupPendingStart(t, 'preference-error', {
    failPrompt: () => { blockWrites(); return false },
  })
  const result = await start()
  allowWrites()
  assert.equal(result.body.ok, true)
  assert.equal(result.body.value.childId, 'child-1')
  assert.deepEqual(host.prompts.map(item => item.sessionId), ['child-1'])
  assert.equal(host.records.find(item => item.data.cardId === 'preference-error')?.data.action, 'start')
})

test('two repeated card starts stay busy until the first start completes', async t => {
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const { host, start } = await setupPendingStart(t, 'only-one-start', {
    worktrees: { async create(agent) {
      if (agent.id === 'child-1') {
        entered.resolve()
        await release.promise
      }
      return WORKTREE
    } },
  })
  const first = start({ worktree: true })
  await entered.promise
  try {
    for (let count = 0; count < 2; count++) {
      const busy = await start()
      assert.equal(busy.body.error?.code, 'busy')
    }
  } finally {
    release.resolve()
    await first
  }
  assert.deepEqual(host.prompts.map(request => request.sessionId), ['child-1'])
})

test('a start that fails half way forgets the new session, archives it and leaves the card to retry', async (t) => {
  const host = createHost({ failPrompt: true })
  t.after(() => host.cleanup())
  host.addAgent('parent')
  host.events.set('parent', [...turnOf(1, '改一下发布页'), ...pendingCard(1, 'c1', '更正发布页')])
  const row = await host.open()
  const answer = await host.post('/api/dsh-workbench.session-cards.act', { sessionId: 'parent', cardId: 'c1', verb: 'start', options: START_OPTIONS })
  assert.equal(answer.body.ok, false)
  assert.equal(answer.body.error.code, 'start-failed')
  assert.equal(answer.body.error.worktree, undefined)
  assert.deepEqual(host.created.map(item => item.id), ['child-1'])
  assert.deepEqual(host.storedChildren(), {}, 'the failed session is not remembered as started from a card')
  assert.deepEqual(host.archived, ['child-1'])
  assert.equal(host.records.some(item => item.data.action === 'start'), false)
  row.dispose()
})

test('a failed "handle in this session" says the message was not sent, not that a session failed', async (t) => {
  const host = createHost({ failPrompt: id => id === 'parent' })
  t.after(() => host.cleanup())
  host.addAgent('parent')
  host.events.set('parent', [...turnOf(1, '改一下发布页'), ...pendingCard(1, 'c1', '更正发布页')])
  const row = await host.open()
  const answer = await host.post('/api/dsh-workbench.session-cards.act', { sessionId: 'parent', cardId: 'c1', verb: 'here', text: '在当前会话处理：更正发布页' })
  assert.equal(answer.body.ok, false)
  assert.equal(answer.body.error.code, 'send-failed')
  assert.deepEqual(host.created, [])
  row.dispose()
})

/** 官方工作树服务的替身：create 返回新建的工作树，归档后的清理结果由 status 定（null 是没有清理，比如设了归档时保留）。 */
function worktreeService(status) {
  const calls = []
  return {
    calls,
    async create(agent) { calls.push(['create', agent.id]); return { ...WORKTREE } },
    async cleanupOf(sessionId, revision) {
      assert.equal(typeof sessionId, 'string')
      calls.push(['cleanupOf', sessionId, revision])
      if (status === null) return null
      return revision === null ? { revision: 7, status: 'scheduled' } : { revision, status }
    },
  }
}

test('a worktree made for a start that failed is cleaned up by the official service, or named in the reason', async (t) => {
  for (const [status, left] of [['removed', false], ['retained', true], ['failed', true], [null, true]]) {
    const worktrees = worktreeService(status)
    const host = createHost({ failPrompt: true, worktrees })
    t.after(() => host.cleanup())
    host.addAgent('parent')
    host.events.set('parent', [...turnOf(1, '改一下发布页'), ...pendingCard(1, 'c1', '更正发布页')])
    const row = await host.open()
    const answer = await host.post('/api/dsh-workbench.session-cards.act', { sessionId: 'parent', cardId: 'c1', verb: 'start', options: { ...START_OPTIONS, worktree: true } })
    assert.equal(answer.body.error.code, 'start-failed', String(status))
    assert.deepEqual(host.archived, ['child-1'], String(status))
    assert.equal(answer.body.error.worktree, left ? WORKTREE.path : undefined, String(status))
    assert.deepEqual(host.storedChildren(), {})
    row.dispose()
  }
})

// ---------- 第 2 条：直接开不能越过当前会话 ----------

/** 调 propose_session。 */
function propose(host, agent, args, callId = 'call-1') {
  return host.tools.get(PROPOSE).execute(args, { agent, callId, signal: AbortSignal.timeout(10_000) })
}

test('直接新建不支持推理等级的会话，工具结果能无损写入并还原已开始卡片', async t => {
  const host = createHost()
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  host.events.set(parent.id, turnOf(1, '请另开一个会话核对说明'))
  const row = await host.open()
  t.after(() => row.dispose())
  row.modelController.catalog = async () => ({ routableProviders: ['p'], groups: [{ id: 'p', models: [{ id: 'plain', name: 'Plain' }] }] })
  const result = await propose(host, parent, { title: '核对说明', brief: '核对', userQuote: '另开一个会话', options: { model: 'plain' } })
  assert.equal(host.prompts.length, 1)
  assert.deepEqual(result, JSON.parse(JSON.stringify(result)))
  const [call, reply] = pendingCard(1, 'call-1', '核对说明')
  reply.data.meta = result
  const [card] = [call, reply].reduce(cardsFold, cardsInit()).cards
  assert.equal(card.state, 'started')
  assert.equal(card.childId, host.prompts[0].sessionId)
})

test('direct starts use the effective permission bundle when the local catalog redefines a standard name', async t => {
  const { host, row } = await setupPendingStart(t, 'permission-catalog')
  const service = row.get('permissionPresets')
  const parent = row.agents.get('parent')
  host.events.set(parent.id, turnOf(1, '请另开一个会话核对说明。'))
  const cases = [
    { source: { sandbox: 'workspace-write', approval: 'ask' }, target: { sandbox: 'danger-full-access', approval: 'never' }, blocked: true },
    { source: { sandbox: 'workspace-write', approval: 'never' }, target: { sandbox: 'workspace-write', approval: 'ask' }, blocked: true },
    { source: { sandbox: 'workspace-write', approval: 'ask' }, target: { sandbox: 'workspace-write', approval: 'never' }, blocked: false },
  ]
  for (const [index, { source, target, blocked }] of cases.entries()) {
    service.resolve = name => name === 'read-only' ? target : source
    const result = await propose(host, parent, {
      title: `说明 ${index}`, brief: '核对说明', userQuote: '另开一个会话', options: { permission: 'read-only' },
    }, `check-${index}`)
    if (blocked) assert.equal(result.notStarted, 'permission')
    else assert.equal(result.card.started?.options.permission, 'read-only')
  }
  assert.equal(host.created.length, 1)
})

for (const answer of ['不用', '继续', '请另开一个会话做。']) {
  test(`引用里的另开会话要求不能代替用户授权，实际回答「${answer}」`, async t => {
    const host = createHost()
    t.after(() => host.cleanup())
    const parent = host.addAgent('parent', { permission: 'workspace-write' })
    host.events.set('parent', turnOf(1, `> 另开一个会话做\n\n${answer}`))
    const row = await host.open()
    t.after(() => row.dispose())
    const result = await propose(host, parent, { title: '核对说明', brief: '检查文档', userQuote: '另开一个会话做' })
    const requested = answer === '请另开一个会话做。'
    assert.equal(result.ok, true)
    assert.equal(result.notStarted, requested ? undefined : 'quote')
    assert.equal(host.created.length, requested ? 1 : 0)
    assert.equal(host.prompts.length, requested ? 1 : 0)
  })
}

test('userQuote that only mentions a session shows a card instead of starting one', async (t) => {
  const host = createHost()
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  host.events.set('parent', turnOf(1, '看看 session.ts'))
  const row = await host.open()
  const args = { title: '看 session.ts', brief: '读一遍 session.ts', userQuote: 'session.ts' }
  const result = await propose(host, parent, args)
  assert.equal(result.ok, true)
  assert.equal(result.card.started, undefined)
  assert.equal(result.notStarted, 'quote')
  assert.deepEqual(host.created, [])
  const said = host.tools.get(PROPOSE).output.render(args, result)[0].text
  assert.match(said, /开始/)
  assert.match(said, /userQuote/)
  row.dispose()
})

test('a direct start that would raise the permission or change the workspace shows a pending card instead', async (t) => {
  const host = createHost()
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent', { permission: 'workspace-write' })
  host.events.set('parent', turnOf(1, '发布页那件事另开一个会话做，用完全权限。'))
  const row = await host.open()
  const full = await propose(host, parent, { title: '更正发布页', brief: '只改说明', userQuote: '另开一个会话做', options: { permission: '完全权限' } }, 'call-1')
  assert.equal(full.notStarted, 'permission')
  assert.equal(full.card.options.permission, 'danger-full-access', 'the card keeps the full access the user asked for, for the user to start')
  const elsewhere = await propose(host, parent, { title: '整理另一个仓库', brief: '整理', userQuote: '另开一个会话做', options: { workspace: 'other' } }, 'call-2')
  assert.equal(elsewhere.notStarted, 'workspace')
  assert.deepEqual(host.created, [])
  row.dispose()
})

test('DSH 0.4 的工作区不带 path：按主文件夹的路径和目录名仍认得工作区，卡片选项里有路径', async t => {
  const host = createHost()
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent', { permission: 'workspace-write' })
  host.events.set('parent', turnOf(1, '整理一下。'))
  const row = await host.open()
  const environments = { e1: ['/work/repo', '/work/shared'], e2: ['/work/other'] }
  row.workspaceRegistry.list = () => [
    { id: 'w1', title: '主仓库', defaultEnvironmentId: 'e1', sessionIds: ['parent'] }, { id: 'w2', title: '另一个', defaultEnvironmentId: 'e2', sessionIds: [] },
  ]
  row.workspaceRegistry.environments = { get: id => ({ id, resources: environments[id].map(path => ({ kind: 'dir', path })) }) }
  for (const [index, [workspace, id]] of [['/work/other/', 'w2'], ['repo', 'w1'], ['另一个', 'w2']].entries()) {
    host.events.set('parent', turnOf(index + 1, '整理一下。'))
    const result = await propose(host, parent, { title: `整理 ${index}`, brief: '整理', options: { workspace } }, `call-${index}`)
    assert.equal(result.card.options.workspaceId, id, workspace)
  }
  const { body } = await host.get('/api/dsh-workbench.session-cards.context?sessionId=parent')
  assert.deepEqual(body.value.choices.workspaces, [{ id: 'w1', title: '主仓库', path: '/work/repo' }, { id: 'w2', title: '另一个', path: '/work/other' }])
  assert.equal(body.value.current.workspaceId, 'w1')
  row.dispose()
})

test('a custom permission counts as read-only for a direct start, not as the fallback default', async (t) => {
  const host = createHost()
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent', { permission: 'custom' })
  host.events.set('parent', turnOf(1, '发布页那件事另开一个会话做。'))
  const row = await host.open()
  const result = await propose(host, parent, { title: '更正发布页', brief: '只改说明', userQuote: '另开一个会话做' })
  assert.equal(result.notStarted, 'permission')
  const readOnly = await propose(host, parent, { title: '只读一遍发布页', brief: '只读', userQuote: '另开一个会话做', options: { permission: 'read-only' } }, 'call-2')
  assert.equal(readOnly.notStarted, undefined)
  assert.equal(typeof readOnly.card.started.childId, 'string')
  row.dispose()
})

test('a direct start the user asked for, within this session\'s workspace and permission, starts right away', async (t) => {
  const host = createHost()
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent', { permission: 'workspace-write' })
  host.events.set('parent', turnOf(1, '发布页那件事另开一个会话做，用极简模式。'))
  const row = await host.open()
  const result = await propose(host, parent, { title: '更正发布页', brief: '只改说明', userQuote: '另开一个会话做', options: { agentPreset: 'minimal', reasoningEffort: 'max' } })
  assert.equal(result.notStarted, undefined)
  assert.equal(result.card.started.childId, 'child-1')
  assert.deepEqual(result.card.started.options, { workspaceId: 'w1', worktree: false, agentPreset: 'minimal', model: { provider: 'p', model: 'pro' }, reasoningEffort: 'max', permission: 'workspace-write' })
  assert.deepEqual(host.prompts.map(item => [item.sessionId, item.content[0].text]), [['child-1', '只改说明']])
  assert.deepEqual(Object.keys(host.storedChildren()), ['child-1'])
  row.dispose()
})

test('a direct start whose remembered model was removed uses this session\'s model instead of stopping at the options', async (t) => {
  const host = createHost({ lastModel: { provider: 'p', model: 'gone' } })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent', { permission: 'workspace-write' })
  host.events.set('parent', turnOf(1, '发布页那件事另开一个会话做。'))
  const row = await host.open()
  const result = await propose(host, parent, { title: '更正发布页', brief: '只改说明', userQuote: '另开一个会话做' })
  assert.equal(result.notStarted, undefined)
  assert.deepEqual(result.card.started.options.model, { provider: 'p', model: 'pro' })
  row.dispose()
})

// ---------- 卡片 A（ask: true）：轮末出卡、三种设置、动作路由、校验和回报 ----------

const renderPropose = (host, args, result) => host.tools.get(PROPOSE).output.render(args, result)[0].text

const askTask = { title: '核对说明', brief: '核对最新选项', ask: true }

/** 一张已经在日志里的待处理卡片 A。 */
const pendingAskCard = (turn, callId, title) => [
  { type: 'tool/call', data: { turn, step: 1, callId, name: PROPOSE, arguments: '{}' } },
  { type: 'tool/result', data: { turn, step: 1, message: { id: 'm', role: 'tool', toolCallId: callId, source: { kind: 'tool', callId }, content: [] }, meta: { ok: true, card: { title, brief: `${title}的说明`, options: {}, kind: 'ask' } } } },
]

async function setupAskParent(t, agentOptions = {}, prefs = { ownSession: 'ask' }) {
  const host = createHost({ prefs })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent', agentOptions)
  host.events.set(parent.id, [...turnOf(1, '核对说明'), ...pendingAskCard(1, 'a1', '核对说明')])
  const row = await host.open()
  t.after(() => row.dispose())
  const act = (verb, remember) => host.post('/api/dsh-workbench.session-cards.act', {
    sessionId: parent.id, cardId: 'a1', verb, remember,
  })
  return { host, parent, row, act }
}

/** 模拟子会话选好模型、还没发首条消息时，父会话的权限或状态发生变化。 */
function afterModelSelection(row, change) {
  row.on('agent/created', ({ agent }) => {
    const select = agent.model.select
    agent.model.select = value => { select(value); change() }
  })
}

test('Card A parent lifecycle: cold resume publishes the live agent; stale or archived actions leave preferences and messages alone', async t => {
  for (const condition of ['resumed', 'released at resume', 'archived', 'replaced at resume']) {
    for (const [verb, remember] of [['start', 'always-new'], ['here', 'always-here']]) {
      await t.test(`${condition} / ${verb}`, async t => {
        const { host, parent, row, act } = await setupAskParent(t)
        host.unload(parent)
        const resolve = row.sessionController.resolveAgent.bind(row.sessionController)
        row.sessionController.resolveAgent = async id => {
          const found = await resolve(id)
          if (id === parent.id) {
            if (condition === 'released at resume') host.unload(parent)
            if (condition === 'replaced at resume') host.addAgent(id)
            if (condition === 'archived') row.workspaceRegistry.archivedSessionIds = [id]
          }
          return found
        }
        const response = await act(verb, remember)
        if (condition === 'resumed') {
          assert.equal(response.status, 200)
          assert.equal(host.prompts.length, 1)
        } else {
          assert.equal(response.body.ok, false)
          assert.deepEqual(host.created, [])
          assert.deepEqual(host.prompts, [])
          assert.deepEqual(host.records, [])
          assert.deepEqual(JSON.parse(readFileSync(host.prefsFile)), { ownSession: 'ask' })
        }
      })
    }
  }
})

test('Card A reports the workspace reason when no workspace or session directory can be inherited', async t => {
  const { parent, row, act, host } = await setupAskParent(t)
  parent.session.header.cwd = undefined
  row.workspaceRegistry.list = () => []
  const response = await act('start')
  assert.equal(response.status, 409)
  assert.deepEqual(response.body.error, { code: 'ask-not-inheritable', reason: 'workspace' })
  assert.deepEqual(host.created, [])
})

test('Card A exact inheritance: retired effort, implicit effort and changed permission', async t => {
  for (const condition of ['retired effort', 'implicit effort', 'permission absent from catalog', 'permission raised before delivery']) {
    await t.test(condition, async t => {
      const model = { provider: 'p', model: 'pro', ...(condition === 'implicit effort' ? {} : { reasoningEffort: condition === 'retired effort' ? 'retired' : 'high' }) }
      const { host, parent, row, act } = await setupAskParent(t, { model })
      if (condition === 'permission absent from catalog') {
        row.get('permissionPresets').catalog = () => ({ options: [{ value: 'read-only', name: 'Read only' }] })
      }
      if (condition === 'permission raised before delivery') {
        afterModelSelection(row, () => host.permissions.set(parent.id, 'danger-full-access'))
      }
      const response = await act('start')
      if (condition === 'implicit effort') {
        assert.equal(response.status, 200)
        assert.deepEqual(host.selectedModels, [{ sessionId: 'child-1', provider: 'p', model: 'pro' }])
        assert.equal('reasoningEffort' in host.records[0].data.options, false)
      } else {
        assert.deepEqual(response.body, { ok: false, error: { code: 'ask-not-inheritable', reason: condition === 'retired effort' ? 'options' : 'permission' } })
        assert.deepEqual(host.prompts, [])
        assert.deepEqual(host.records, [])
        assert.deepEqual(host.storedChildren(), {})
        if (condition === 'permission raised before delivery') assert.deepEqual(host.archived, ['child-1'])
        else assert.deepEqual(host.created, [])
      }
    })
  }
})

test('Card A parent lifecycle: a cold-resumed parent must still be current before dispatching the first message', async t => {
  for (const condition of ['released', 'replaced', 'archived']) await t.test(condition, async t => {
    const { host, parent, row, act } = await setupAskParent(t)
    host.unload(parent)
    afterModelSelection(row, () => {
      if (condition === 'released') host.unload(parent)
      if (condition === 'replaced') host.addAgent(parent.id)
      if (condition === 'archived') row.workspaceRegistry.archivedSessionIds = [parent.id]
    })
    assert.equal((await act('start')).body.ok, false)
    assert.deepEqual(host.prompts, [])
    assert.deepEqual(host.records, [])
    assert.deepEqual(host.storedChildren(), {})
    assert.deepEqual(host.archived, ['child-1'])
  })
})

test('Card A directory waits settle on cancellation while a provider remains unresponsive', async t => {
  for (const [setting, stop] of [
    ['always-new', 'turn'], ['always-here', 'dispose agent'], ['act', 'archive'], ['act', 'unload row'],
  ]) await t.test(`${setting} / ${stop}`, async t => {
    const { host, parent, row, act } = await setupAskParent(t, {}, { ownSession: setting === 'act' ? 'ask' : setting })
    if (setting !== 'act') host.events.set(parent.id, turnOf(1, '核对说明'))
    const entered = Promise.withResolvers()
    const provider = Promise.withResolvers()
    const catalog = row.modelController.catalog
    row.modelController.catalog = () => { entered.resolve(); return provider.promise }
    const controller = new AbortController()
    const action = setting === 'act' ? act('start') : host.tools.get(PROPOSE).execute(
      { title: '另一个题目', brief: '核对', ask: true }, { agent: parent, callId: 'a2', signal: controller.signal },
    )
    let outcome
    const settled = action.then(response => { outcome = response }, error => { outcome = error })
    try {
      await entered.promise
      if (stop === 'turn') controller.abort()
      if (stop === 'dispose agent') {
        host.unload(parent)
        host.emit('agent/disposed', { agent: parent })
      }
      if (stop === 'archive') {
        row.workspaceRegistry.archivedSessionIds = [parent.id]
        host.emit('workspace/session-archived', { sessionId: parent.id })
      }
      if (stop === 'unload row') row.dispose()
      await host.settle()
      if (setting === 'act') assert.equal(outcome?.body?.ok, false)
      else assert.equal(outcome?.name, 'AbortError')
    } finally {
      provider.resolve(await catalog())
      await settled
    }
    assert.deepEqual(host.created, [])
    assert.deepEqual(host.records, [])
  })
})

test('Card A row teardown waits for a child creation already sent and archives it before finishing', async t => {
  const { host, row, act } = await setupAskParent(t)
  const create = row.sessionController.create.bind(row.sessionController)
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  row.sessionController.create = async request => { started.resolve(); await finish.promise; return create(request) }
  const action = act('start')
  await started.promise
  let unloaded = false
  const disposal = row.dispose().then(() => { unloaded = true })
  try {
    await host.settle()
    assert.equal(unloaded, false)
  } finally {
    finish.resolve()
    await Promise.all([disposal, action])
  }
  assert.deepEqual(host.archived, ['child-1'])
  assert.deepEqual(host.storedChildren(), {})
  assert.deepEqual(host.prompts, [])
  assert.deepEqual(host.records, [])
})

test('Card A in ask mode (default): returns a pending Card A right away without calling userQuestions, renders askPending, and folds to pending', async (t) => {
  for (const locale of ['zh', 'en']) {
    let asked = 0
    const host = createHost({
      userQuestions: {
        async ask() {
          asked += 1
          throw new Error('userQuestions.ask must not be called')
        },
      },
    })
    t.after(() => host.cleanup())
    const parent = host.addAgent('parent')
    const events = turnOf(1, '把发布说明整理一下')
    host.events.set('parent', events)
    const row = await host.open(locale)
    t.after(() => row.dispose())

    const args = { title: '整理发布说明', brief: '核对 CHANGELOG', ask: true }
    const result = await propose(host, parent, args, 'ask-pending-1')
    assert.equal(asked, 0)
    assert.deepEqual(result, { ok: true, card: { title: '整理发布说明', brief: '核对 CHANGELOG', options: {}, kind: 'ask' } })
    assert.equal('ask' in result.card, false)
    assert.equal('started' in result.card, false)
    assert.deepEqual(host.created, [])
    assert.deepEqual(host.prompts, [])
    assert.equal(typeof SESSION_CARDS_HOST[locale].askPending, 'string')
    assert.equal(renderPropose(host, args, result), fillCopy(SESSION_CARDS_HOST[locale].askPending, { title: '整理发布说明' }))

    const folded = [
      ...events,
      { type: 'tool/call', data: { turn: 1, step: 1, callId: 'ask-pending-1', name: PROPOSE, arguments: '{}' } },
      { type: 'tool/result', data: { turn: 1, step: 1, message: { id: 'm1', role: 'tool', toolCallId: 'ask-pending-1', source: { kind: 'tool', callId: 'ask-pending-1' }, content: [] }, meta: result } },
    ].reduce(cardsFold, cardsInit())
    assert.equal(folded.cards.length, 1)
    assert.deepEqual(folded.cards[0], {
      id: 'ask-pending-1', turn: 1, order: 0, title: '整理发布说明', brief: '核对 CHANGELOG', options: {}, kind: 'ask', state: 'pending',
    })
  }
})

test('ask setting always-new: starts immediately with current session options without asking and preserves lastModel', async (t) => {
  let asked = 0
  const host = createHost({
    lastModel: { provider: 'p', model: 'flash' },
    prefs: { ownSession: 'always-new' },
    userQuestions: {
      async ask() {
        asked += 1
        throw new Error('userQuestions.ask must not be called')
      },
    },
  })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent', {
    preset: 'minimal',
    model: { provider: 'p', model: 'pro', reasoningEffort: 'max' },
    permission: 'workspace-write',
  })
  host.events.set('parent', turnOf(1, '把发布说明整理一下'))
  const row = await host.open()
  t.after(() => row.dispose())

  const args = { title: '整理发布说明', brief: '核对 CHANGELOG', ask: true }
  const result = await propose(host, parent, args, 'ask-auto-new')
  assert.equal(asked, 0)
  assert.equal(result.ok, true)
  assert.equal(result.card.kind, 'ask')
  assert.deepEqual(result.card.ask, { choice: 'new', auto: 'setting' })
  assert.equal(result.card.started.childId, 'child-1')
  assert.deepEqual(result.card.started.options, {
    workspaceId: 'w1',
    worktree: false,
    agentPreset: 'minimal',
    model: { provider: 'p', model: 'pro' },
    reasoningEffort: 'max',
    permission: 'workspace-write',
  })
  assert.deepEqual(result.card.options, result.card.started.options)
  assert.deepEqual(host.selectedModels[0], { sessionId: 'child-1', provider: 'p', model: 'pro', reasoningEffort: 'max' })
  assert.deepEqual(host.prompts.map(item => [item.sessionId, item.content[0].text]), [['child-1', '核对 CHANGELOG']])
  assert.deepEqual(host.storedLastModel(), { provider: 'p', model: 'flash' })
  assert.equal(typeof SESSION_CARDS_HOST.zh.askStartedAuto, 'string')
  assert.equal(renderPropose(host, args, result), fillCopy(SESSION_CARDS_HOST.zh.askStartedAuto, { title: '整理发布说明' }))
})

test('ask setting always-new: returns a pending Card A without asking when current session settings cannot be inherited', async (t) => {
  for (const [name, agentOptions, extra] of [
    ['custom permission', { permission: 'custom' }, {}],
    ['removed model', { model: { provider: 'p', model: 'gone' }, permission: 'workspace-write' }, {}],
    ['retired preset', { preset: 'retired' }, {}],
    ['broken preset', {}, { breakStandard: true }],
    ['missing workspace', {}, { clearWorkspace: true }],
    ['permission lowered before prompt', {}, { lowerBeforePrompt: true }],
  ]) await t.test(name, async () => {
    let asked = 0
    const host = createHost({
      prefs: { ownSession: 'always-new' },
      userQuestions: {
        async ask() {
          asked += 1
          throw new Error('userQuestions.ask must not be called')
        },
      },
    })
    t.after(() => host.cleanup())
    const parent = host.addAgent('parent', agentOptions)
    host.events.set('parent', turnOf(1, '整理发布说明'))
    const row = await host.open()
    t.after(() => row.dispose())
    if (extra.breakStandard) {
      const list = row.agentPresets.list.bind(row.agentPresets)
      row.agentPresets.list = async () => (await list()).map(preset =>
        preset.id === 'standard' ? { ...preset, broken: 'provider unavailable' } : preset)
    }
    if (extra.clearWorkspace) {
      for (const ws of row.workspaceRegistry.list()) {
        const at = ws.sessionIds.indexOf(parent.id)
        if (at >= 0) ws.sessionIds.splice(at, 1)
      }
      parent.session.header.cwd = undefined
    }
    if (extra.lowerBeforePrompt) {
      afterModelSelection(row, () => host.permissions.set(parent.id, 'read-only'))
    }

    const args = { title: '整理发布说明', brief: '核对', ask: true }
    const result = await propose(host, parent, args, `fallback-${name}`)
    assert.equal(asked, 0)
    assert.deepEqual(result, { ok: true, card: { title: '整理发布说明', brief: '核对', options: {}, kind: 'ask' } })
    assert.equal(renderPropose(host, args, result), fillCopy(SESSION_CARDS_HOST.zh.askPending, { title: '整理发布说明' }))
    assert.deepEqual(host.prompts, [])
    assert.deepEqual(host.storedChildren(), {})
    if (extra.lowerBeforePrompt) assert.deepEqual(host.archived, ['child-1'])
    else assert.deepEqual(host.created, [])

    const folded = [
      { type: 'tool/call', data: { turn: 1, callId: 'c', name: PROPOSE } },
      { type: 'tool/result', data: { message: { toolCallId: 'c' }, meta: result } },
    ].reduce(cardsFold, cardsInit())
    assert.equal(folded.cards[0].kind, 'ask')
    assert.equal(folded.cards[0].state, 'pending')
    assert.equal('ask' in folded.cards[0], false)
  })
})

test('ask setting always-here: returns handle-here without asking or sending a user message, re-reads prefs, and keeps working if catalog fails', async (t) => {
  let asked = 0
  const host = createHost({
    prefs: { ownSession: 'always-here' },
    userQuestions: {
      async ask() {
        asked += 1
        throw new Error('userQuestions.ask must not be called')
      },
    },
  })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  host.events.set('parent', turnOf(1, '整理发布说明'))
  const row = await host.open()
  t.after(() => row.dispose())

  const args = { title: '整理发布说明', brief: '核对', ask: true }
  const first = await propose(host, parent, args, 'ask-auto-here')
  assert.equal(asked, 0)
  assert.deepEqual(host.created, [])
  assert.deepEqual(host.prompts, [])
  assert.equal(first.card.kind, 'ask')
  assert.deepEqual(first.card.ask, { choice: 'here', auto: 'setting' })
  assert.equal(first.card.started, undefined)
  assert.equal(typeof SESSION_CARDS_HOST.zh.askHereAuto, 'string')
  assert.equal(renderPropose(host, args, first), fillCopy(SESSION_CARDS_HOST.zh.askHereAuto, { title: '整理发布说明' }))

  row.modelController.catalog = async () => { throw new Error('catalog unavailable') }
  host.events.set('parent', turnOf(2, '再按设置留在这里'))
  const catalogDown = await propose(host, parent, { title: '目录挂了的事', brief: '核对', ask: true }, 'ask-auto-here-no-catalog')
  assert.equal(asked, 0)
  assert.deepEqual(catalogDown.card.ask, { choice: 'here', auto: 'setting' })
  assert.deepEqual(catalogDown.card.options.model, { provider: 'p', model: 'pro' })

  writeFileSync(host.prefsFile, JSON.stringify({ ownSession: 'ask' }))
  host.events.set('parent', turnOf(3, '改回每次询问'))
  const third = await propose(host, parent, { title: '第三件事', brief: '核对', ask: true }, 'ask-reread')
  assert.equal(asked, 0)
  assert.deepEqual(third, { ok: true, card: { title: '第三件事', brief: '核对', options: {}, kind: 'ask' } })
})

test('act route on Card A start without options: inherits parent settings, preserves lastModel, and records CARD_RECORD', async (t) => {
  const worktrees = worktreeService('removed')
  const host = createHost({ lastModel: { provider: 'p', model: 'flash' }, worktrees })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent', {
    preset: 'minimal',
    model: { provider: 'p', model: 'pro', reasoningEffort: 'max' },
    permission: 'workspace-write',
  })
  const events = [...turnOf(1, '整理发布说明'), ...pendingAskCard(1, 'ask-1', '整理发布说明')]
  host.events.set('parent', events)
  const row = await host.open()
  t.after(() => row.dispose())

  const answer = await host.post('/api/dsh-workbench.session-cards.act', {
    sessionId: 'parent',
    cardId: 'ask-1',
    verb: 'start',
  })
  assert.equal(answer.status, 200)
  assert.deepEqual(answer.body, { ok: true, value: { childId: 'child-1' } })
  assert.deepEqual(worktrees.calls, [])
  assert.equal(host.created.length, 1)
  assert.deepEqual(host.created[0].request, { workspaceId: 'w1', agentPreset: 'minimal' })
  assert.equal(host.permissions.get('child-1'), 'workspace-write')
  assert.deepEqual(host.selectedModels[0], { sessionId: 'child-1', provider: 'p', model: 'pro', reasoningEffort: 'max' })
  assert.deepEqual(host.prompts.map(item => [item.sessionId, item.content[0].text]), [['child-1', '整理发布说明的说明']])
  assert.deepEqual(host.storedLastModel(), { provider: 'p', model: 'flash' })

  const expectedOptions = {
    workspaceId: 'w1',
    worktree: false,
    agentPreset: 'minimal',
    model: { provider: 'p', model: 'pro' },
    reasoningEffort: 'max',
    permission: 'workspace-write',
  }
  assert.equal(host.records.length, 1)
  assert.deepEqual(host.records[0].data, {
    cardId: 'ask-1',
    action: 'start',
    childId: 'child-1',
    options: expectedOptions,
  })
  const folded = [...events, { type: host.records[0].type, ignorable: true, data: host.records[0].data }].reduce(cardsFold, cardsInit())
  assert.equal(folded.cards[0].kind, 'ask')
  assert.equal(folded.cards[0].state, 'started')
  assert.equal(folded.cards[0].childId, 'child-1')
  assert.deepEqual(folded.cards[0].ask, { choice: 'new' })
  assert.deepEqual(folded.cards[0].started, expectedOptions)
})

test('act route on Card A start: returns 409 ask-not-inheritable with reason and starts nothing when parent settings are not inheritable', async (t) => {
  for (const [name, agentOptions, reason, extra] of [
    ['custom permission', { permission: 'custom' }, 'permission', {}],
    ['removed model', { model: { provider: 'p', model: 'gone' } }, 'options', {}],
    ['retired preset', { preset: 'retired' }, 'options', {}],
    ['broken preset', {}, 'options', { breakStandard: true }],
    ['missing workspace', {}, 'workspace', { clearWorkspace: true }],
    ['permission downgraded before prompt', {}, 'permission', { lowerBeforePrompt: true }],
  ]) await t.test(name, async () => {
    const host = createHost()
    t.after(() => host.cleanup())
    const parent = host.addAgent('parent', agentOptions)
    host.events.set('parent', [...turnOf(1, '整理发布说明'), ...pendingAskCard(1, 'ask-ni', '整理发布说明')])
    const row = await host.open()
    t.after(() => row.dispose())
    if (extra.breakStandard) {
      const list = row.agentPresets.list.bind(row.agentPresets)
      row.agentPresets.list = async () => (await list()).map(preset =>
        preset.id === 'standard' ? { ...preset, broken: 'provider unavailable' } : preset)
    }
    if (extra.clearWorkspace) {
      for (const ws of row.workspaceRegistry.list()) {
        const at = ws.sessionIds.indexOf(parent.id)
        if (at >= 0) ws.sessionIds.splice(at, 1)
      }
      parent.session.header.cwd = undefined
    }
    if (extra.lowerBeforePrompt) {
      afterModelSelection(row, () => host.permissions.set(parent.id, 'read-only'))
    }

    const answer = await host.post('/api/dsh-workbench.session-cards.act', {
      sessionId: 'parent',
      cardId: 'ask-ni',
      verb: 'start',
    })
    assert.equal(answer.status, 409)
    assert.deepEqual(answer.body, { ok: false, error: { code: 'ask-not-inheritable', reason } })
    assert.deepEqual(host.prompts, [])
    assert.deepEqual(host.records, [])
    assert.deepEqual(host.storedChildren(), {})
    if (extra.lowerBeforePrompt) assert.deepEqual(host.archived, ['child-1'])
    else assert.deepEqual(host.created, [])
  })
})

test('act route on Card A start with options the user changed: starts with them, keeps lastModel, and refuses unavailable ones', async (t) => {
  const host = createHost({ lastModel: { provider: 'p', model: 'flash' } })
  t.after(() => host.cleanup())
  host.addAgent('parent', { preset: 'minimal', model: { provider: 'p', model: 'pro', reasoningEffort: 'max' }, permission: 'workspace-write' })
  host.events.set('parent', [...turnOf(1, '整理发布说明'), ...pendingAskCard(1, 'ask-o', '整理发布说明')])
  const row = await host.open()
  t.after(() => row.dispose())
  const chosen = { workspaceId: 'w1', worktree: false, agentPreset: 'standard', model: { provider: 'p', model: 'flash' }, reasoningEffort: 'high', permission: 'read-only' }
  const act = options => host.post('/api/dsh-workbench.session-cards.act', { sessionId: 'parent', cardId: 'ask-o', verb: 'start', options })

  const refused = await act({ ...chosen, agentPreset: 'retired' })
  assert.equal(refused.status, 400)
  assert.equal(refused.body.error.code, 'invalid-options')
  assert.deepEqual(host.created, [])
  assert.deepEqual(host.records, [])

  const answer = await act(chosen)
  assert.equal(answer.status, 200)
  assert.deepEqual(host.created[0].request, { workspaceId: 'w1', agentPreset: 'standard' })
  assert.equal(host.permissions.get('child-1'), 'read-only')
  assert.deepEqual(host.selectedModels[0], { sessionId: 'child-1', provider: 'p', model: 'flash', reasoningEffort: 'high' })
  assert.deepEqual(host.storedLastModel(), { provider: 'p', model: 'flash' })
  assert.deepEqual(host.records[0].data, { cardId: 'ask-o', action: 'start', childId: 'child-1', options: chosen })
})

test('act route on Card A here: sends user message in allowed zh/en wording or host fallback and records CARD_RECORD', async (t) => {
  for (const [label, locale, clientText, expectedText] of [
    ['zh', 'zh', '在当前会话处理：整理发布说明', '在当前会话处理：整理发布说明'],
    ['en from zh host', 'zh', 'Handle it in this session: 整理发布说明', 'Handle it in this session: 整理发布说明'],
    ['arbitrary text falls back to host locale', 'en', 'Do something else entirely', 'Handle it in this session: 整理发布说明'],
  ]) await t.test(label, async () => {
    const host = createHost()
    t.after(() => host.cleanup())
    host.addAgent('parent')
    const events = [...turnOf(1, '整理发布说明'), ...pendingAskCard(1, 'ask-here', '整理发布说明')]
    host.events.set('parent', events)
    const row = await host.open(locale)
    t.after(() => row.dispose())

    const answer = await host.post('/api/dsh-workbench.session-cards.act', {
      sessionId: 'parent',
      cardId: 'ask-here',
      verb: 'here',
      text: clientText,
    })
    assert.equal(answer.status, 200)
    assert.deepEqual(answer.body, { ok: true })
    assert.deepEqual(host.created, [])
    assert.deepEqual(host.prompts.map(item => [item.sessionId, item.content[0].text]), [['parent', expectedText]])
    assert.deepEqual(host.records.map(r => r.data), [{ cardId: 'ask-here', action: 'here' }])

    const folded = [...events, { type: host.records[0].type, ignorable: true, data: host.records[0].data }].reduce(cardsFold, cardsInit())
    assert.equal(folded.cards[0].kind, 'ask')
    assert.equal(folded.cards[0].state, 'here')
    assert.deepEqual(folded.cards[0].ask, { choice: 'here' })
    assert.equal('childId' in folded.cards[0], false)
  })
})

test('act route on Card A remember and dismiss: validates pairings, saves prefs before acting, and returns notSaved on save failure', async (t) => {
  // 1. 合法配对：always-new + start / always-here + here
  for (const [verb, remember] of [['start', 'always-new'], ['here', 'always-here']]) {
    const host = createHost()
    t.after(() => host.cleanup())
    host.addAgent('parent')
    host.events.set('parent', [...turnOf(1, '整理发布说明'), ...pendingAskCard(1, 'ask-rem', '整理发布说明')])
    const row = await host.open()
    t.after(() => row.dispose())

    const answer = await host.post('/api/dsh-workbench.session-cards.act', {
      sessionId: 'parent',
      cardId: 'ask-rem',
      verb,
      remember,
    })
    assert.equal(answer.status, 200)
    assert.equal(answer.body.ok, true)
    assert.equal('notSaved' in answer.body, false)
    if (verb === 'start') assert.equal(answer.body.value?.childId, 'child-1')
    assert.deepEqual(JSON.parse(readFileSync(host.prefsFile, 'utf8')), { ownSession: remember })
    assert.equal(host.records[0].data.remember, remember)
  }

  // 2. 先写设置再做动作：start 返回 409 ask-not-inheritable 时，合法的 remember 已写入设置文件
  {
    const host = createHost()
    t.after(() => host.cleanup())
    host.addAgent('parent', { permission: 'custom' })
    host.events.set('parent', [...turnOf(1, '整理发布说明'), ...pendingAskCard(1, 'ask-rem-409', '整理发布说明')])
    const row = await host.open()
    t.after(() => row.dispose())

    const answer = await host.post('/api/dsh-workbench.session-cards.act', {
      sessionId: 'parent',
      cardId: 'ask-rem-409',
      verb: 'start',
      remember: 'always-new',
    })
    assert.equal(answer.status, 409)
    assert.deepEqual(answer.body, { ok: false, error: { code: 'ask-not-inheritable', reason: 'permission' } })
    assert.deepEqual(JSON.parse(readFileSync(host.prefsFile, 'utf8')), { ownSession: 'always-new' })
    assert.deepEqual(host.records, [])
  }

  // 3. 非法配对、dismiss、以及卡片 B 带 remember 一律 400 invalid-input，不动设置也不做动作
  for (const [isCardB, payload] of [
    [false, { verb: 'start', remember: 'always-here' }],
    [false, { verb: 'here', remember: 'always-new' }],
    [false, { verb: 'start', remember: 'ask' }],
    [false, { verb: 'here', remember: 123 }],
    [false, { verb: 'dismiss' }],
    [false, { verb: 'dismiss', remember: 'always-here' }],
    [true, { verb: 'start', options: START_OPTIONS, remember: 'always-new' }],
    [true, { verb: 'here', remember: 'always-here' }],
  ]) {
    const host = createHost({ prefs: { ownSession: 'ask' } })
    t.after(() => host.cleanup())
    host.addAgent('parent')
    host.events.set('parent', [
      ...turnOf(1, '整理发布说明'),
      ...(isCardB ? pendingCard(1, 'card-1', '整理发布说明') : pendingAskCard(1, 'card-1', '整理发布说明')),
    ])
    const row = await host.open()
    t.after(() => row.dispose())

    const answer = await host.post('/api/dsh-workbench.session-cards.act', {
      sessionId: 'parent',
      cardId: 'card-1',
      ...payload,
    })
    assert.equal(answer.status, 400, JSON.stringify(payload))
    assert.deepEqual(answer.body, { ok: false, error: { code: 'invalid-input' } }, JSON.stringify(payload))
    assert.deepEqual(JSON.parse(readFileSync(host.prefsFile, 'utf8')), { ownSession: 'ask' })
    assert.deepEqual(host.created, [])
    assert.deepEqual(host.prompts, [])
    assert.deepEqual(host.records, [])
  }

  // 4. 写设置失败时照样做动作，回答带 top-level notSaved: true
  for (const [verb, remember] of [['start', 'always-new'], ['here', 'always-here']]) {
    const host = createHost()
    t.after(() => host.cleanup())
    mkdirSync(host.prefsFile)
    host.addAgent('parent')
    host.events.set('parent', [...turnOf(1, '整理发布说明'), ...pendingAskCard(1, 'ask-notsaved', '整理发布说明')])
    const row = await host.open()
    t.after(() => row.dispose())

    const answer = await host.post('/api/dsh-workbench.session-cards.act', {
      sessionId: 'parent',
      cardId: 'ask-notsaved',
      verb,
      remember,
    })
    assert.equal(answer.status, 200)
    assert.equal(answer.body.ok, true)
    assert.equal(answer.body.notSaved, true)
    if (verb === 'start') {
      assert.deepEqual(answer.body.value, { childId: 'child-1' })
      assert.deepEqual(host.prompts.map(p => [p.sessionId, p.content[0].text]), [['child-1', '整理发布说明的说明']])
    } else {
      assert.equal('value' in answer.body, false)
      assert.deepEqual(host.prompts.map(p => [p.sessionId, p.content[0].text]), [['parent', '在当前会话处理：整理发布说明']])
    }
    assert.equal(host.records[0].data.remember, remember)
  }
})

test('Card A retries repair a rejected decision record without delivering either action again', async t => {
  for (const verb of ['here', 'start']) {
    for (const retrySame of [true, false]) await t.test(verb + (retrySame ? ' same action' : ' opposite action after reload'), async () => {
      const host = createHost()
      t.after(() => host.cleanup())
      const parent = host.addAgent('parent')
      host.events.set(parent.id, [...turnOf(1, 'check'), ...pendingAskCard(1, 'receipt', 'Check the docs')])
      const row = await host.open('en')
      t.after(() => row.dispose())
      const route = '/api/dsh-workbench.session-cards.act'
      const remember = verb === 'start' ? 'always-new' : 'always-here'
      const request = { sessionId: parent.id, cardId: 'receipt', verb, remember }
      recordSinks.set(parent.session, { push() { throw new Error('session log unavailable') } })
      const interrupted = await host.post(route, request)
      assert.equal(interrupted.status, 503)
      assert.equal(interrupted.body.error.code, 'record-pending')
      assert.equal(host.prompts.length, 1)
      row.dispose()
      const replacement = await host.open('en')
      t.after(() => replacement.dispose())
      recordSinks.set(parent.session, host.records)
      const retryVerb = retrySame ? verb : verb === 'start' ? 'here' : 'start'
      const retry = await host.post(route, { ...request, verb: retryVerb, remember: retryVerb === 'start' ? 'always-new' : 'always-here' })
      assert.equal(host.prompts.length, 1, 'the first action was already delivered')
      assert.equal(host.created.length, verb === 'start' ? 1 : 0)
      assert.deepEqual(host.records.map(({ data }) => [data.action, data.childId, data.remember]), [[verb, verb === 'start' ? 'child-1' : undefined, remember]])
      assert.deepEqual(JSON.parse(readFileSync(host.prefsFile, 'utf8')), { ownSession: remember })
      assert.equal(retry.status, retrySame ? 200 : 409)
      if (retrySame && verb === 'start') assert.deepEqual(retry.body.value, { childId: 'child-1' })
      if (!retrySame) assert.equal(retry.body.error.code, 'card-decided')
    })
  }
})

test('Card A reload keeps an in-flight delivery locked until its decision is recorded', async t => {
  const host = createHost()
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  host.events.set(parent.id, [...turnOf(1, 'check'), ...pendingAskCard(1, 'overlap', 'Check the docs')])
  const row = await host.open()
  t.after(() => row.dispose())
  const { promise, resolve } = Promise.withResolvers()
  const entered = Promise.withResolvers()
  const prompt = row.sessionController.prompt
  row.sessionController.prompt = async request => {
    const sent = await prompt(request)
    entered.resolve()
    await promise
    return sent
  }
  const body = { sessionId: parent.id, cardId: 'overlap', verb: 'here' }
  const route = '/api/dsh-workbench.session-cards.act'
  const first = host.post(route, body)
  await entered.promise
  row.dispose()
  const replacement = await host.open()
  t.after(() => replacement.dispose())
  const competing = host.post(route, { ...body, verb: 'start' })
  await host.settle()
  resolve()
  const [answer, second] = await Promise.all([first, competing])
  assert.equal(answer.status, 200)
  assert.equal(second.status, 409)
  assert.equal(host.prompts.length, 1)
  assert.deepEqual(host.created, [])
})

test('act route on Card B: start, here and dismiss keep working unchanged', async (t) => {
  for (const verb of ['start', 'here', 'dismiss']) {
    const host = createHost()
    t.after(() => host.cleanup())
    host.addAgent('parent')
    const events = [...turnOf(1, '改发布页'), ...pendingCard(1, 'b1', '更正发布页')]
    host.events.set('parent', events)
    const row = await host.open()
    t.after(() => row.dispose())

    const body = verb === 'start'
      ? { sessionId: 'parent', cardId: 'b1', verb, options: START_OPTIONS }
      : { sessionId: 'parent', cardId: 'b1', verb }
    const answer = await host.post('/api/dsh-workbench.session-cards.act', body)
    assert.equal(answer.status, 200)
    assert.equal(answer.body.ok, true)
    assert.equal(host.records[0].data.action, verb)
  }
})

test('ask: rejects when options or userQuote is passed alongside ask: true', async (t) => {
  for (const locale of ['zh', 'en']) {
    const host = createHost()
    t.after(() => host.cleanup())
    const parent = host.addAgent('parent')
    const row = await host.open(locale)
    t.after(() => row.dispose())
    for (const extra of [{ options: { agentPreset: 'minimal' } }, { options: {} }, { userQuote: '另开一个会话' }]) {
      await assert.rejects(
        () => propose(host, parent, { title: '整理说明', brief: '核对', ask: true, ...extra }),
        (error) => {
          const expected = SESSION_CARDS_HOST[locale].rejectAskArgs
          assert.equal(typeof expected, 'string')
          assert.equal(error.message, expected)
          return true
        },
      )
    }
  }
})

test('ask reservation is released only when its own final result is logged', async t => {
  const host = createHost()
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const events = turnOf(1, '整理说明')
  host.events.set(parent.id, events)
  const row = await host.open()
  t.after(() => row.dispose())
  const args = { title: '整理说明', brief: '核对', ask: true }
  const ask = callId => propose(host, parent, args, callId)
  const append = event => {
    events.push(event)
    host.emit('session/event', parent.session, event)
  }
  const [call, result] = pendingCard(1, 'ask-1', args.title)
  append(call)
  assert.equal((await ask('ask-1')).card.kind, 'ask')
  result.data.message.isError = true
  // rc.3 can block a tool in post-execute after its body returned successfully.
  delete result.data.meta
  const unrelated = pendingCard(1, 'other-call', '另一件事')[1]
  append(unrelated)
  await assert.rejects(() => ask('too-early'), error => error.message === SESSION_CARDS_HOST.zh.rejectAskLimit)
  append(result)
  assert.equal((await ask('retry')).card.kind, 'ask')
})

test('ask reservation from a disposed session does not block its reopened session', async t => {
  const host = createHost()
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  host.events.set(parent.id, turnOf(1, '整理说明'))
  const row = await host.open()
  t.after(() => row.dispose())
  const args = { title: '整理说明', brief: '核对', ask: true }
  await propose(host, parent, args, 'unfinished')
  host.emit('session/disposed', parent.session)
  const reopened = host.addAgent(parent.id)
  assert.equal((await propose(host, reopened, args, 'retry')).card.kind, 'ask')
})

test('ask: enforces 1-ask-per-turn (parallel and sequential), 3-cards-per-turn, duplicate title, and subagent rejection', async (t) => {
  // 1. ask 模式同一轮并行/连续调两次（第二次先于日志落盘，以及落盘后）均拒绝；三张上限、同题去重与子智能体拒绝照旧
  {
    const host = createHost()
    t.after(() => host.cleanup())
    const parent = host.addAgent('parent')
    const events = turnOf(1, '整理一下发布说明')
    host.events.set('parent', events)
    const row = await host.open()
    t.after(() => row.dispose())

    const first = propose(host, parent, { title: '整理发布说明', brief: '核对', ask: true }, 'ask-1')
    await assert.rejects(
      () => propose(host, parent, { title: '核对更新日志', brief: '核对', ask: true }, 'ask-2'),
      error => error.message === SESSION_CARDS_HOST.zh.rejectAskLimit,
    )
    const firstResult = await first
    assert.equal(firstResult.card.kind, 'ask')
    assert.equal(firstResult.card.ask, undefined)
    events.push(
      { type: 'tool/call', data: { turn: 1, step: 1, callId: 'ask-1', name: PROPOSE, arguments: '{}' } },
      { type: 'tool/result', data: { turn: 1, step: 1, message: { id: 'm1', role: 'tool', toolCallId: 'ask-1', source: { kind: 'tool', callId: 'ask-1' }, content: [] }, meta: firstResult } },
    )

    await assert.rejects(
      () => propose(host, parent, { title: '第三件事', brief: '核对', ask: true }, 'ask-3'),
      error => error.message === SESSION_CARDS_HOST.zh.rejectAskLimit,
    )
    await assert.rejects(
      () => propose(host, parent, { title: '整理发布说明', brief: '再提一次' }, 'card-b-dup'),
      error => error.message === SESSION_CARDS_HOST.zh.rejectPending,
    )

    const b1 = await propose(host, parent, { title: '顺便修第二件事', brief: 'b1' }, 'card-b1')
    events.push(...pendingCard(1, 'card-b1', b1.card.title))
    const b2 = await propose(host, parent, { title: '顺便修第三件事', brief: 'b2' }, 'card-b2')
    events.push(...pendingCard(1, 'card-b2', b2.card.title))
    await assert.rejects(
      () => propose(host, parent, { title: '第四件事', brief: 'b3' }, 'card-b3'),
      error => error.message === SESSION_CARDS_HOST.zh.rejectLimit,
    )

    host.events.set('parent', [...events, ...turnOf(2, '下一轮')])
    const nextTurn = await propose(host, parent, { title: '下一轮的事', brief: '核对', ask: true }, 'ask-4')
    assert.equal(nextTurn.card.kind, 'ask')

    const subagent = host.addAgent('sub')
    subagent.session.header.origin = 'subagent'
    await assert.rejects(
      () => propose(host, subagent, { title: '子智能体的事', brief: '核对', ask: true }, 'ask-sub'),
      error => error.message === SESSION_CARDS_HOST.zh.rejectSubagent,
    )
    const side = host.addAgent('side')
    side.session.header.origin = 'side'
    await assert.rejects(
      () => propose(host, side, { title: 'side', brief: '核对', ask: true }, 'ask-side'),
      error => error.message === SESSION_CARDS_HOST.zh.rejectSide,
    )
  }

  // 2. always-here 异步读目录卡住期间，并行第二个 ask: true 也必须被 rejectAskLimit 拦下
  {
    const host = createHost({ prefs: { ownSession: 'always-here' } })
    t.after(() => host.cleanup())
    const parent = host.addAgent('parent')
    host.events.set('parent', turnOf(1, '整理一下'))
    const row = await host.open()
    t.after(() => row.dispose())

    const entered = Promise.withResolvers()
    const gate = Promise.withResolvers()
    const catalog = row.modelController.catalog
    row.modelController.catalog = () => {
      entered.resolve()
      return gate.promise
    }
    const first = propose(host, parent, { title: '一', brief: '说明', ask: true }, 'p1')
    await entered.promise
    await assert.rejects(
      () => propose(host, parent, { title: '二', brief: '说明', ask: true }, 'p2'),
      error => error.message === SESSION_CARDS_HOST.zh.rejectAskLimit,
    )
    gate.resolve(await catalog())
    const settled = await first
    assert.deepEqual(settled.card.ask, { choice: 'here', auto: 'setting' })
  }
})

test('prefs route: GET defaults to ask when missing or corrupt, POST validates and persists ownSession', async (t) => {
  const host = createHost()
  t.after(() => host.cleanup())
  const row = await host.open()
  t.after(() => row.dispose())

  const path = '/api/dsh-workbench.session-cards.prefs'
  assert.deepEqual(await host.get(path), { status: 200, body: { ownSession: 'ask' } })

  assert.deepEqual(await host.post(path, { ownSession: 'always-new' }), { status: 200, body: { ok: true, config: { ownSession: 'always-new' } } })
  assert.deepEqual(await host.get(path), { status: 200, body: { ownSession: 'always-new' } })
  assert.deepEqual(JSON.parse(readFileSync(host.prefsFile, 'utf8')), { ownSession: 'always-new' })

  const invalid = await host.post(path, { ownSession: 'invalid' })
  assert.equal(invalid.status, 400)
  assert.equal(invalid.body.ok, false)
  assert.match(invalid.body.message, /ownSession/)

  const badJson = await host.post(path, '{broken')
  assert.equal(badJson.status, 400)
  assert.equal(badJson.body.ok, false)
  assert.deepEqual(await host.get(path), { status: 200, body: { ownSession: 'always-new' } })

  writeFileSync(host.prefsFile, '{broken')
  assert.deepEqual(await host.get(path), { status: 200, body: { ownSession: 'ask' } })
  writeFileSync(host.prefsFile, '{"ownSession":123}')
  assert.deepEqual(await host.get(path), { status: 200, body: { ownSession: 'ask' } })
})

test('child session started from Card A (always-new and /act start) gets child rules, cannot propose again, and reports back to parent', async (t) => {
  for (const mode of ['always-new', 'act']) {
    for (const [locale, marker] of [['zh', '用户同意以后开的'], ['en', 'its model proposed you and the user agreed']]) {
      const host = createHost({ prefs: mode === 'always-new' ? { ownSession: 'always-new' } : undefined })
      t.after(() => host.cleanup())
      const parent = host.addAgent('parent')
      const events = turnOf(1, '整理发布说明')
      host.events.set('parent', events)
      const row = await host.open(locale)
      t.after(() => row.dispose())

      const result = await propose(host, parent, { title: '整理发布说明', brief: '核对', ask: true }, 'call-a-report')
      events.push(
        { type: 'tool/call', data: { turn: 1, step: 1, callId: 'call-a-report', name: PROPOSE, arguments: '{}' } },
        { type: 'tool/result', data: { turn: 1, step: 1, message: { id: 'm1', role: 'tool', toolCallId: 'call-a-report', source: { kind: 'tool', callId: 'call-a-report' }, content: [] }, meta: result } },
      )
      if (mode === 'act') {
        const acted = await host.post('/api/dsh-workbench.session-cards.act', { sessionId: 'parent', cardId: 'call-a-report', verb: 'start' })
        assert.equal(acted.status, 200)
        events.push({ type: host.records[0].type, ignorable: true, data: host.records[0].data })
      }

      const child = row.agents.get('child-1')
      assert.equal(host.sectionsOn(child)[0].text.includes(marker), true)
      assert.deepEqual(host.deniedOn(child), [PROPOSE])
      await assert.rejects(
        () => propose(host, child, { title: '孙会话', brief: '核对', ask: true }, 'grandchild'),
        error => error.message === SESSION_CARDS_HOST[locale].rejectChild,
      )

      host.emit('session/event', child.session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '发布说明对完了。' }] } } })
      host.emit('session/event', child.session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
      host.emit('agent/status', { agent: child, status: 'idle' })
      await new Promise(resolve => setTimeout(resolve, 450))
      await host.settle()

      assert.equal(parent.followups.length, 1)
      assert.equal(parent.followups[0].source.kind, 'workbench-session-report')
      assert.equal(parent.followups[0].source.cardId, 'call-a-report')
      assert.equal(parent.followups[0].source.state, 'done')
      assert.equal(parent.followups[0].source.last, '发布说明对完了。')

      const folded = [...events, { type: 'user/message', data: parent.followups[0] }].reduce(cardsFold, cardsInit())
      assert.equal(folded.cards.length, 1)
      assert.equal(folded.cards[0].kind, 'ask')
      assert.equal(folded.cards[0].state, 'started')
      assert.deepEqual(folded.cards[0].report, { state: 'done', last: '发布说明对完了。' })
    }
  }
})

test('copy contract: removed Card A v1 keys are gone and the proposal, withdrawal and ask wording match', () => {
  for (const locale of ['zh', 'en']) {
    const text = SESSION_CARDS_HOST[locale]
    for (const removed of ['askQuestion', 'askStarted', 'askHere', 'askHereCustom', 'askHereNoAnswer', 'askNotStarted', 'askNotSaved']) {
      assert.equal(removed in text, false, `${locale}.${removed} should be deleted`)
    }
    assert.equal(typeof text.askPending, 'string')
    assert.equal(typeof text.withdrawParam, 'string')
    assert.equal('withdrawToolDescription' in text, false)
  }
  // 问过用户以后：先别做这件事，两种选择各有下文，新会话停下时有回报。
  assert.match(SESSION_CARDS_HOST.zh.askPending, /\{title\}[\s\S]*先不要做[\s\S]*「新会话回报」[\s\S]*当前会话/)
  assert.match(SESSION_CARDS_HOST.en.askPending, /\{title\}[\s\S]*Do not do it until[\s\S]*"New session report"[\s\S]*handle it here/)
  assert.match(SESSION_CARDS_HOST.zh.askParam, /用户选之前不要做[\s\S]*只填 title 和 brief/)
  assert.match(SESSION_CARDS_HOST.en.askParam, /do not do it until they choose[\s\S]*only title and brief/)
  // 发给模型的文字只称「插件」，不带开发期的整包名。
  for (const locale of ['zh', 'en']) assert.doesNotMatch(JSON.stringify(SESSION_CARDS_HOST[locale]), /工作台|\b[Ww]orkbench\b/)
  assert.match(SESSION_CARDS_HOST.zh.toolDescription, /填 ask: true 时改为在这一轮末尾问用户要不要另开会话。也可填 withdraw: true 和 title 撤回待处理卡，省略 brief。$/)
  assert.match(SESSION_CARDS_HOST.en.toolDescription, /With ask: true it asks the user at the end of this turn whether to start it in its own session\. With withdraw: true, provide title and omit brief to withdraw a pending card\.$/)
  assert.match(
    SESSION_CARDS_HOST.zh.prompt,
    /用户这一轮交代的事和这个会话正在做的事无关、适合单独做时，可以调用 propose_session 并填 ask: true，在这一轮末尾问用户要不要另开会话，然后结束这一轮，用户选之前不要做这件事。一轮最多问一次。符合 userQuote 条件时，摘录请求并省略 ask。$/,
  )
  assert.match(
    SESSION_CARDS_HOST.en.prompt,
    /When the user's task in this turn is unrelated to what this session is doing and fits its own session, you may call propose_session with ask: true to ask at the end of this turn whether to start it in its own session, then end the turn and do not do the task until they choose\. Ask at most once per turn\. When the request meets the userQuote requirements, quote it and omit ask\.$/,
  )
})

for (const verb of ['here', 'start']) test('普通卡片记录失败后只补记，不重复投递 ' + verb, async t => {
  const { host, row } = await setupPendingStart(t, 'retry')
  const parent = row.agents.get('parent')
  const request = { sessionId: 'parent', cardId: 'retry', verb, options: START_OPTIONS, text: 'fixture' }
  const post = () => host.post('/api/dsh-workbench.session-cards.act', request)
  recordSinks.set(parent.session, { push() { throw new Error('log unavailable') } })
  const first = await post()
  row.dispose()
  const replacement = await host.open()
  t.after(() => replacement.dispose())
  recordSinks.set(parent.session, host.records)
  const second = await post()
  assert.equal(host.prompts.length, 1)
  assert.equal(first.body.error.code, 'record-pending')
  assert.equal(second.status, 200)
  assert.equal(host.created.length, verb === 'start' ? 1 : 0)
  if (verb === 'start') assert.equal(second.body.value.childId, 'child-1')
})

test('内部提交信息预设不出现在普通会话卡，也不能直接启动', async t => {
  const { COMMIT_MESSAGE_PRESET } = await import('../lib/git-review/commit-message.js')
  const { host, row, start } = await setupPendingStart(t, 'internal')
  row.agentPresets.list = async () => [{ id: 'standard' }, { id: COMMIT_MESSAGE_PRESET }]
  const context = await host.get('/api/dsh-workbench.session-cards.context?sessionId=parent')
  assert.deepEqual(context.body.value.choices.presets.map(item => item.id), ['standard'])
  const result = await start({ agentPreset: COMMIT_MESSAGE_PRESET })
  assert.equal(result.body.error.code, 'invalid-options')
  assert.deepEqual(host.created, [])
})

test('两个卡片存档实例按 ID 合并，坏文件不被设置覆盖', async t => {
  const { createCardsStore } = await import('../lib/session-cards-store.js')
  const dir = mkdtempSync(join(tmpdir(), 'cards-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'cards.json')
  const a = createCardsStore(file), b = createCardsStore(file)
  const link = { parentId: 'p', cardId: 'c', title: 'demo', startedAt: 1 }
  a.addChild('one', link)
  b.addChild('two', link)
  assert.deepEqual(createCardsStore(file).linkOf('one'), link)
  assert.deepEqual(a.linkOf('two'), link)
  a.removeChild('one')
  assert.equal(b.linkOf('one'), undefined)
  writeFileSync(file, '{')
  assert.throws(() => createCardsStore(file).setLastModel({ provider: 'p', model: 'm' }))
  assert.equal(readFileSync(file, 'utf8'), '{')
})

test('空目录遗留锁可恢复，两个实例分别新增和更新仍保留关联', async t => {
  const { createCardsStore } = await import('../lib/session-cards-store.js')
  const dir = mkdtempSync(join(tmpdir(), 'cards-empty-lock-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'cards.json')
  mkdirSync(file + '.lock')
  utimesSync(file + '.lock', 1, 1)
  const a = createCardsStore(file), b = createCardsStore(file)
  const link = { parentId: 'p', cardId: 'c', title: 'demo', startedAt: 1 }
  a.addChild('one', link)
  b.setLastModel({ provider: 'p', model: 'm' })
  assert.deepEqual(b.linkOf('one'), link)
  assert.equal(a.lastModel().model, 'm')
})

test('进程持锁时不能抢写，退出后允许接手，未知内容不能删除', async t => {
  const { createCardsStore } = await import('../lib/session-cards-store.js')
  const { spawnSync } = await import('node:child_process')
  const dir = mkdtempSync(join(tmpdir(), 'cards-dead-lock-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'cards.json')
  const a = createCardsStore(file), b = createCardsStore(file)
  a.setLastModel({ get provider() {
    assert.throws(() => b.addChild('bad', {}))
    return 'p'
  }, model: 'm' })
  assert.deepEqual(JSON.parse(readFileSync(file)).children, {})
  const url = new URL('../lib/session-cards-store.js', import.meta.url)
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { createCardsStore } from ${JSON.stringify(url.href)}
    createCardsStore(process.argv[1]).setLastModel({ get provider() { process.exit(42) } })
  `, file])
  assert.equal(child.status, 42, child.stderr.toString())
  b.removeChild('missing')
  assert.equal(b.lastModel().model, 'm')
  mkdirSync(file + '.lock')
  const other = join(file + '.lock', 'unknown')
  writeFileSync(other, 'keep')
  assert.throws(() => a.removeChild('missing'))
  assert.equal(readFileSync(other, 'utf8'), 'keep')
})

test('ordinary rewind and historical fork sessions can propose session cards', async t => {
  const host = createHost()
  t.after(() => host.cleanup())
  const row = await host.open()
  t.after(() => row.dispose())

  for (const [id, header] of [
    ['rewind', { origin: 'rewind', parentSession: 'archived-source' }],
    ['historical-fork', { parentSession: 'archived-source' }],
  ]) {
    const agent = host.addAgent(id)
    Object.assign(agent.session.header, header)
    host.events.set(id, turnOf(1, '检查来源'))

    const result = await propose(host, agent, { title: `处理 ${id}`, brief: '核对' }, `card-${id}`)
    assert.equal(result.card.title, `处理 ${id}`)
  }
})

// ---------- 关联会话的只读接口 ----------

test('关联会话接口列出每个开出来的会话、来源会话和最近一次回报的状态', async t => {
  const host = createHost({
    children: {
      'child-a': { parentId: 'parent', cardId: 'c1', title: '核对更新日志', startedAt: 10 },
      'child-b': { parentId: 'parent', cardId: 'c2', title: '补写截图说明', startedAt: 20 },
      'child-c': { parentId: 'other', cardId: 'c3', title: '别处开的', startedAt: 30 },
    },
    notices: {
      parent: {
        'child-a': { parentId: 'parent', childId: 'child-a', cardId: 'c1', title: '核对更新日志', state: 'done', last: '已写进第二节。', sequence: 1, version: 1, reportedAt: 111, delivered: true, userTurn: false },
      },
    },
  })
  t.after(() => host.cleanup())
  const row = await host.open()
  t.after(() => row.dispose())
  const response = await host.get('/api/dsh-workbench.session-cards.links')
  assert.equal(response.status, 200)
  assert.equal(response.body.ok, true)
  const byChild = Object.fromEntries(response.body.value.links.map(link => [link.childId, link]))
  assert.deepEqual(Object.keys(byChild).sort(), ['child-a', 'child-b', 'child-c'])
  assert.deepEqual(byChild['child-a'], { childId: 'child-a', parentId: 'parent', title: '核对更新日志', startedAt: 10, state: 'done', reportedAt: 111 })
  assert.deepEqual(byChild['child-b'], { childId: 'child-b', parentId: 'parent', title: '补写截图说明', startedAt: 20 })
  assert.equal(byChild['child-c'].parentId, 'other')
  // 最近一句不出接口：它在父会话的卡片里，面板行不重复。
  assert.equal(Object.hasOwn(byChild['child-a'], 'last'), false)
})

test('关联会话接口在新开的会话写进存档后立即列出它', async t => {
  const host = createHost()
  t.after(() => host.cleanup())
  const row = await host.open()
  t.after(() => row.dispose())
  assert.deepEqual((await host.get('/api/dsh-workbench.session-cards.links')).body.value.links, [])
  const { createCardsStore } = await import('../lib/session-cards-store.js')
  createCardsStore(join(process.env.DSH_HOME, 'dsh-workbench', 'session-cards.json'))
    .addChild('child-new', { parentId: 'parent', cardId: 'c9', title: '新开的', startedAt: 5 })
  const links = (await host.get('/api/dsh-workbench.session-cards.links')).body.value.links
  assert.deepEqual(links.map(link => link.childId), ['child-new'])
})

test('关联会话接口在这一行关掉后撤掉', async t => {
  const host = createHost()
  t.after(() => host.cleanup())
  const row = await host.open()
  row.dispose()
  await assert.rejects(() => host.get('/api/dsh-workbench.session-cards.links'))
})

test('PTC 提议最终被拒后释放本轮询问名额，重放成功结果不会再创建会话', async t => {
  const host = createHost()
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const events = turnOf(1, '核对说明')
  host.events.set(parent.id, events)
  const row = await host.open()
  t.after(() => row.dispose())
  const data = { name: PROPOSE, subCallId: 'run:ptc:1', rootCallId: 'run', parentCallId: 'run', arguments: askTask }
  events.push({ type: 'tool/ptc-dispatch-start', data })
  await propose(host, parent, askTask, data.subCallId)
  const rejected = { type: 'tool/ptc-dispatch', data: { ...data, isError: true, content: [] } }
  events.push(rejected)
  host.emit('session/event', parent.session, rejected)
  const retry = await propose(host, parent, askTask, 'run:ptc:2')
  assert.equal(retry.card.kind, 'ask')
  events.push({ type: 'tool/ptc-dispatch', data: { ...data, subCallId: 'run:ptc:2', isError: false, content: [],
    meta: { ...retry, card: { ...retry.card, ask: { choice: 'new' }, started: { childId: 'original', options: {} } } } } })
  await assert.rejects(() => propose(host, parent, askTask, 'run:ptc:3'), error => error.message === SESSION_CARDS_HOST.zh.rejectAskLimit)
  assert.equal(events.reduce(cardsFold, cardsInit()).cards[0].childId, 'original')
  assert.equal(host.created.length, 0)
})

test('按用户原话直接新建，在首条消息前发现权限已降低时退回提议', async t => {
  const { host, row } = await setupPendingStart(t, 'direct')
  const parent = row.agents.get('parent')
  host.events.set(parent.id, turnOf(1, '请另开一个会话检查'))
  afterModelSelection(row, () => host.permissions.set(parent.id, 'read-only'))
  const result = await propose(host, parent, { title: '检查', brief: '检查文档', userQuote: '另开一个会话' })
  assert.equal(result.notStarted, 'permission')
  assert.deepEqual(host.prompts, [])
  assert.deepEqual(host.archived, ['child-1'])
  assert.deepEqual(host.storedChildren(), {})
})

for (const entry of ['普通提议', '改选的询问卡', '直接新建']) {
  test(entry + '在选好模型后停用该行，未发出的任务停止并清理', async t => {
    const { host, row, start } = await setupPendingStart(t, 'stop')
    const parent = row.agents.get('parent')
    if (entry === '改选的询问卡') host.events.set(parent.id, pendingAskCard(1, 'stop', '检查'))
    if (entry === '直接新建') host.events.set(parent.id, turnOf(1, '请另开一个会话检查'))
    const entered = Promise.withResolvers(), release = Promise.withResolvers()
    row.get('llm').resolveCallConfig = () => { entered.resolve(); return release.promise }
    const action = entry === '直接新建'
      ? propose(host, parent, { title: '检查', brief: '检查文档', userQuote: '另开一个会话' }).catch(error => error)
      : start()
    await entered.promise
    const disposal = row.dispose()
    release.resolve()
    await Promise.all([action, disposal])
    assert.deepEqual(host.prompts, [])
    assert.deepEqual(host.storedChildren(), {})
    assert.deepEqual(host.archived, ['child-1'])
  })
}

test('停用时已经派发的首条消息等待实际结果，不取消或归档', async t => {
  const { host, row, act } = await setupAskParent(t)
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  row.sessionController.prompt = (_, signal) => { entered.resolve(signal); return release.promise }
  const request = act('start')
  const signal = await entered.promise
  const disposal = row.dispose()
  release.resolve({ accepted: true })
  await disposal
  assert.equal(signal.aborted, false)
  assert.equal((await request).status, 200)
  assert.deepEqual(host.archived, [])
})

test('重名模型的目录保留提供商名称，直接新建拒绝有歧义的短名', async t => {
  const { host, row } = await setupPendingStart(t, 'providers')
  const parent = row.agents.get('parent')
  host.events.set(parent.id, turnOf(1, '另开一个会话处理'))
  row.modelController.catalog = async () => ({
    routableProviders: ['a', 'b'],
    groups: ['a', 'b'].map(id => ({ id, name: id.toUpperCase(), models: [{ id: 'same', name: 'Model' }] })),
  })
  await assert.rejects(propose(host, parent, { title: '另一个', brief: '处理', userQuote: '另开一个会话', options: { model: 'same' } }), /a\/same.*b\/same/)
  assert.deepEqual(host.created, [])
  const { body } = await host.get('/api/dsh-workbench.session-cards.context?sessionId=parent')
  assert.deepEqual(body.value.choices.models.map(m => m.providerName), ['A', 'B'])
})

test('直接新建等待目录时停用，不必等提供商返回', async t => {
  const { host, row } = await setupPendingStart(t, 'slow')
  const parent = row.agents.get('parent')
  host.events.set(parent.id, turnOf(1, '请另开一个会话检查'))
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  const catalog = row.modelController.catalog
  row.modelController.catalog = () => { entered.resolve(); return release.promise }
  let outcome
  const action = propose(host, parent, { title: '检查', brief: '检查文档', userQuote: '另开一个会话' }).catch(error => { outcome = error })
  await entered.promise
  const disposal = row.dispose()
  try {
    await host.settle()
    assert.equal(outcome?.name, 'AbortError')
  } finally {
    release.resolve(await catalog())
    await Promise.all([action, disposal])
  }
  assert.deepEqual(host.created, [])
})

test('普通会话的事件不读写父子存档，其他进程更新后能看到新增的关联', async t => {
  const { default: fs } = await import('node:fs')
  const { syncBuiltinESMExports } = await import('node:module')
  const { execFileSync } = await import('node:child_process')
  const host = createHost()
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const file = join(host.home, 'dsh-workbench', 'session-cards.json')
  const row = await host.open()
  t.after(() => row.dispose())
  const read = fs.readFileSync, rename = fs.renameSync
  let reads = 0, writes = 0
  t.mock.method(fs, 'readFileSync', (path, ...args) => { if (path === file) reads++; return read(path, ...args) })
  t.mock.method(fs, 'renameSync', (from, to) => { if (to === file) writes++; return rename(from, to) })
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  syncBuiltinESMExports()
  const turn = () => {
    for (const event of [...turnOf(1, '普通请求'), { type: 'step/start', data: { turn: 1, step: 1 } },
      { type: 'tool/result', data: { turn: 1, message: { toolCallId: 'x' } } },
      { type: 'assistant/message', data: { turn: 1, message: { content: [] } } },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }]) host.emit('session/event', parent.session, event)
    host.emit('agent/status', { agent: parent, status: 'idle' })
  }
  turn()
  await host.settle()
  assert.deepEqual({ reads, writes }, { reads: 0, writes: 0 })
  const store = new URL('../lib/session-cards-store.js', import.meta.url)
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { createCardsStore } from ${JSON.stringify(store.href)}
    createCardsStore(process.argv[1]).addChild('child', { parentId: 'parent', cardId: 'c', title: '文档', startedAt: 1 })
  `, file], { timeout: 10000 })
  const before = reads
  const path = '/api/dsh-workbench.session-cards.links'
  assert.equal((await host.get(path)).body.value.links[0].childId, 'child')
  await host.get(path)
  assert.equal(reads - before, 1)
  turn()
  await host.settle()
  assert.equal(JSON.parse(read(file)).wakeups.parent.count, 0)
})

test('新通知不扫描父会话历史，子会话释放后仍发完已安排的最终回报', async t => {
  const host = createHost({ children: { child: { parentId: 'parent', cardId: 'c', title: '检查', startedAt: 1 } } })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const child = host.addAgent('child')
  const row = await host.open()
  t.after(() => row.dispose())
  let scans = 0
  parent.session.snapshotEvents = () => { scans++; return [] }
  host.emit('session/event', child.session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '完成。' }] } } })
  host.emit('session/event', child.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  host.emit('agent/status', { agent: child, status: 'idle' })
  host.emit('agent/disposed', { agent: child })
  await new Promise(resolve => setTimeout(resolve, 450))
  await host.settle()
  assert.deepEqual(parent.followups.map(m => m.source.last), ['完成。'])
  assert.equal(scans, 0)
  const again = host.addAgent('child')
  host.emit('agent/created', { agent: again })
  host.ask(again, 'question')
  await host.settle()
  assert.equal(parent.followups.at(-1).source.last, '')
})

for (const messages of [
  ['另开一个会话整理文档还是留在这里做，你觉得呢？'],
  ['请另开一个会话整理文档。', '等一下，不用了。留在这里做。'],
  ['请另开一个会话整理文档。', '不要另开一个会话整理文档。'],
  ['请另开一个', '会话整理文档。'],
  ['请帮我改这句文案：', '另开一个会话'],
  ['我说的是不要', '另开一个会话'],
  ['这次请先不要另开一个会话。', '改主意了，请另开一个会话。'],
  ['请另开一个会话核对说明。先别开，等我确认。'],
  ["Open a new session for the docs. Actually, don't do that."],
]) {
  test(`保留新会话提议，等待用户确认：${messages.join(' / ')}`, async t => {
    const { host, row } = await setupPendingStart(t, 'pending')
    const [first, ...rest] = messages
    host.events.set('parent', [...turnOf(1, first), ...rest.map(text => turnOf(1, text)[1])])
    const result = await propose(host, row.agents.get('parent'), {
      title: '整理文档', brief: '整理', userQuote: first.startsWith('Open') ? 'Open a new session' : '另开一个会话',
    })
    assert.equal(result.notStarted, 'quote')
    assert.equal(result.card.started, undefined)
    assert.deepEqual(host.created, [])
    assert.deepEqual(host.prompts, [])
  })
}

/** rc.5 先记入收件箱，当前工具返回后才在下一步取出并写入 user/message。 */
function queueForNextStep(host, parent, kind) {
  const events = host.events.get(parent.id)
  const message = { ...turnOf(2, '不用了，留在这里做。')[1].data, source: { kind } }
  const data = { target: 'next-step', start: parent.inbox.nextStep.length, inserted: [message] }
  const event = { type: 'agent/inbox/spliced', data, seq: events.length }
  events.push(event)
  parent.inbox.nextStep = [...parent.inbox.nextStep, message]
  host.emit('session/event', parent.session, event)
  return message
}

for (const [name, args] of [['按原话直接新建', { userQuote: '另开一个会话' }], ['总是新建会话', { ask: true }]]) {
  for (const [timing, source] of [['创建前', 'user'], ['发送前', 'user'], ['创建前', 'context'], ['发送前', 'context']]) {
    test(`${name}：${timing}收到${source === 'user' ? '用户插话时保留卡片' : '插件上下文时仍发送任务'}`, async t => {
      const { host, row } = await setupPendingStart(t, 'pending', { prefs: { ownSession: 'always-new' } })
      const parent = row.agents.get('parent')
      parent.status = 'running'
      const events = turnOf(1, '请另开一个会话检查说明。')
      const [call, reply] = pendingCard(1, 'call-1', '检查说明')
      events.push(call)
      host.events.set(parent.id, events)
      const entered = Promise.withResolvers(), release = Promise.withResolvers()
      const wait = () => { entered.resolve(); return release.promise }
      if (timing === '创建前') {
        const catalog = row.modelController.catalog
        row.modelController.catalog = async () => { await wait(); return catalog() }
      } else row.get('llm').resolveCallConfig = wait
      const action = propose(host, parent, { title: '检查说明', brief: '检查文档', ...args })
      await entered.promise
      const message = queueForNextStep(host, parent, source)
      release.resolve()
      const result = await action
      assert.deepEqual(parent.inbox.nextStep, [message])
      reply.data.meta = result
      const [card] = [...events, reply].reduce(cardsFold, cardsInit()).cards
      if (source === 'context') {
        assert.equal(card.state, 'started')
        assert.deepEqual(host.prompts.map(p => p.sessionId), ['child-1'])
        assert.deepEqual(host.archived, [])
      } else {
        assert.equal(card.state, 'pending')
        assert.deepEqual(host.prompts, [])
        assert.deepEqual(host.storedChildren(), {})
        assert.equal(host.created.length, timing === '创建前' ? 0 : 1)
        assert.deepEqual(host.archived, timing === '创建前' ? [] : ['child-1'])
      }
    })
  }
}

test('创建工作树期间收到用户插话，归档空会话后保留卡片并说明保留的工作树', async t => {
  const worktrees = worktreeService('retained')
  const { host, row } = await setupPendingStart(t, 'pending', { worktrees })
  const parent = row.agents.get('parent')
  host.events.set(parent.id, turnOf(1, '请另开一个会话检查说明。'))
  const create = worktrees.create
  worktrees.create = async agent => {
    const worktree = await create(agent)
    queueForNextStep(host, parent, 'user')
    return worktree
  }
  const args = { title: '检查说明', brief: '检查文档', userQuote: '另开一个会话', options: { worktree: true } }
  const result = await propose(host, parent, args)
  assert.equal(result.notStarted, 'quote')
  assert.equal(result.card.started, undefined)
  assert.equal(renderPropose(host, args, result).includes(WORKTREE.path), true)
  assert.deepEqual(host.prompts, [])
  assert.deepEqual(host.archived, ['child-1'])
  assert.deepEqual(host.storedChildren(), {})
})

test('处理待确认的询问卡时，用户插话不影响手动新建', async t => {
  const { host, parent, act } = await setupAskParent(t)
  const message = queueForNextStep(host, parent, 'user')
  assert.equal((await act('start')).status, 200)
  assert.deepEqual(host.prompts.map(p => p.sessionId), ['child-1'])
  assert.deepEqual(parent.inbox.nextStep, [message])
})

test('直接新建时在选模型期间收到更正，保留提议并清理空会话', async t => {
  const { host, row } = await setupPendingStart(t, 'pending')
  const events = turnOf(1, '请另开一个会话整理文档。')
  host.events.set('parent', events)
  afterModelSelection(row, () => events.push(turnOf(1, '不用了。')[1]))
  const result = await propose(host, row.agents.get('parent'), {
    title: '整理文档', brief: '整理', userQuote: '另开一个会话',
  })
  assert.equal(result.notStarted, 'quote')
  assert.deepEqual(host.prompts, [])
  assert.deepEqual(host.archived, ['child-1'])
})

for (const [name, pending] of [['普通提议', pendingCard], ['询问卡', pendingAskCard]]) {
  const route = '/api/dsh-workbench.session-cards.act'
  async function setup(t) {
    const { host, row } = await setupPendingStart(t, 'job')
    const parent = row.agents.get('parent')
    const events = [...turnOf(1, '核对'), ...pending(1, 'job', '核对')]
    host.events.set(parent.id, events)
    recordSinks.set(parent.session, { push: ({ type, data }) => events.push({ type, data, ignorable: true }) })
    const act = verb => host.post(route, { sessionId: parent.id, cardId: 'job', verb,
      ...(pending === pendingCard && verb === 'start' ? { options: START_OPTIONS } : {}) })
    const withdraw = () => propose(host, parent, { title: '核对', withdraw: true })
    return { host, row, parent, events, act, withdraw, state: () => events.reduce(cardsFold, cardsInit()).cards[0].state }
  }

  for (const reason of ['withdrawn', 'expired']) test(name + '准备期间停止投递并清理空会话 ' + reason, async t => {
    const { host, row, events, act, withdraw, state } = await setup(t)
    const entered = Promise.withResolvers(), release = Promise.withResolvers()
    row.get('llm').resolveCallConfig = () => { entered.resolve(); return release.promise }
    const action = act('start')
    await entered.promise
    if (reason === 'expired') events[3].data.meta.card.createdAt = 0
    const result = await withdraw()
    release.resolve()
    const response = await action
    assert.equal(result.withdrawn, reason === 'withdrawn')
    assert.equal(response.status, 409)
    assert.equal(state(), reason)
    assert.deepEqual(host.prompts, [])
    assert.deepEqual(host.archived, ['child-1'])
    assert.deepEqual(host.storedChildren(), {})
  })

  for (const verb of ['start', 'here']) test(name + '发送中和已有回执时不再撤回或过期 ' + verb, async t => {
    const { row, events, act, withdraw, state } = await setup(t)
    const entered = Promise.withResolvers(), release = Promise.withResolvers()
    row.sessionController.prompt = () => { entered.resolve(); return release.promise }
    const action = act(verb)
    await entered.promise
    events[3].data.meta.card.createdAt = 0
    const during = await withdraw()
    release.resolve({ accepted: true })
    assert.equal((await action).status, 200)
    assert.equal(during.withdrawn, false)
    assert.equal(during.reason, 'sending')
    assert.equal(state(), verb === 'start' ? 'started' : 'here')

    const next = await setup(t)
    recordSinks.set(next.parent.session, { push() { throw new Error('log unavailable') } })
    assert.equal((await next.act(verb)).status, 503)
    recordSinks.set(next.parent.session, next.host.records)
    const result = await next.withdraw()
    assert.equal(result.withdrawn, false)
    assert.equal(result.reason, verb === 'start' ? 'started' : 'here')
    assert.equal((await next.act(verb)).status, 200)
    assert.equal(next.host.prompts.length, 1)
  })
}

test('询问卡在读取目录期间换模型，宿主拒绝按旧摘要启动', async t => {
  const { host, row, parent } = await setupAskParent(t)
  const expectedCurrent = (await host.get('/api/dsh-workbench.session-cards.context?sessionId=parent')).body.value.current
  const catalog = row.modelController.catalog
  row.modelController.catalog = async () => {
    parent.model.current = () => ({ provider: 'p', model: 'flash', reasoningEffort: 'high' })
    return catalog()
  }
  const reply = await host.post('/api/dsh-workbench.session-cards.act', {
    sessionId: 'parent', cardId: 'a1', verb: 'start', expectedCurrent,
  })
  assert.equal(reply.status, 409)
  assert.equal(reply.body.error.code, 'target-changed')
  assert.deepEqual(host.created, [])
  assert.deepEqual(host.prompts, [])
})

for (const failPrompt of [false, true]) test('子会话选模不改写默认模型和提供商，首条消息' + (failPrompt ? '失败' : '成功'), async t => {
  const { host, row, start } = await setupPendingStart(t, 'local', { failPrompt })
  const defaults = []
  row.sessionController.selectModel = async request => { defaults.push(request) }
  const catalog = row.modelController.catalog
  row.modelController.catalog = async () => {
    const value = await catalog()
    value.routableProviders.push('other')
    value.groups.push({ ...value.groups[0], id: 'other' })
    return value
  }
  const model = { provider: 'other', model: 'flash' }
  const reply = await start({ model })
  assert.equal(reply.status, failPrompt ? 500 : 200)
  assert.deepEqual(defaults, [])
  assert.deepEqual(host.selectedModels, [{ ...model, sessionId: 'child-1', reasoningEffort: 'high' }])
  assert.deepEqual(host.storedLastModel(), failPrompt ? null : model)
  assert.deepEqual(host.archived, failPrompt ? ['child-1'] : [])
})

test('选定的模型已下线或调用设置不可用时不发送首条消息', async t => {
  for (const available of [false, true]) {
    const { host, start } = await setupPendingStart(t, 'unavailable')
    const checked = []
    host.services.llm = {
      async isModelInCatalog(provider, model) { checked.push([provider, model]); return available },
      async resolveCallConfig() { throw new Error('unavailable') },
    }
    assert.equal((await start()).status, 500)
    assert.deepEqual(checked, [['p', 'pro']])
    assert.deepEqual(host.selectedModels, [])
    assert.deepEqual(host.prompts, [])
    assert.deepEqual(host.archived, ['child-1'])
  }
})

test('子会话准备期间实际接收任务的模型变化时停止发送', async t => {
  const { host, row, start } = await setupPendingStart(t, 'changed')
  afterModelSelection(row, () => {
    row.agents.get('child-1').model.current = () => ({ provider: 'other', model: 'pro', reasoningEffort: 'high' })
  })
  const reply = await start()
  assert.equal(reply.status, 409)
  assert.equal(reply.body.error.code, 'target-changed')
  assert.deepEqual(host.prompts, [])
  assert.deepEqual(host.archived, ['child-1'])
})

async function lockedReport(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const host = createHost({ children: { child: { parentId: 'parent', cardId: 'job', title: '检查', startedAt: 1 } } })
  t.after(() => host.cleanup())
  const parent = host.addAgent('parent')
  const child = host.addAgent('child')
  const row = await host.open()
  t.after(() => row.dispose())
  const file = join(host.home, 'dsh-workbench', 'session-cards.json')
  mkdirSync(file + '.lock')
  const unlock = () => renameSync(file + '.lock', file + '.released')
  const tick = async ms => { t.mock.timers.tick(ms); await host.settle() }
  host.emit('session/event', child.session, { type: 'turn/start', data: { turn: 1 } })
  host.emit('session/event', child.session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '完成核对' }] } } })
  host.emit('session/event', child.session, { type: 'turn/end', time: 123, data: { reason: { kind: 'completed' } } })
  host.emit('agent/status', { agent: child, status: 'idle' })
  await tick(400)
  assert.deepEqual(host.storedNotices(), {})
  return { host, row, parent, child, file, unlock, tick }
}

test('回报存档短暂被占用，释放后仍按原时间保存并只唤醒一次', async t => {
  const { host, parent, child, unlock, tick } = await lockedReport(t)
  host.emit('agent/disposed', { agent: child })
  unlock()
  await tick(250)
  const notice = host.storedNotices().parent?.child
  assert.equal(notice?.reportedAt, 123)
  assert.equal(notice.last, '完成核对')
  assert.equal(notice.delivered, true)
  host.emit('agent/status', { agent: parent, status: 'idle' })
  await tick(500)
  assert.equal(parent.followups.length, 1)
})

test('重试回报时保留其他进程同一时刻写入的新版本', async t => {
  const { host, parent, unlock, tick, file } = await lockedReport(t)
  const { withNotice, parseCardsStore } = await import('../lib/session-cards-store.js')
  const saved = withNotice(parseCardsStore(JSON.parse(readFileSync(file, 'utf8'))), 'parent', 'child', {
    title: '检查', cardId: 'job', reportedAt: 123, state: 'waiting', last: '待确认',
  })
  writeFileSync(file, JSON.stringify(saved))
  unlock()
  await tick(500)
  assert.deepEqual(host.storedNotices(), saved.notices)
  assert.deepEqual(parent.followups, [])
})

test('回报存档持续被占用时提示未送达，停用后停止重试', async t => {
  const { host, row, parent, unlock, tick } = await lockedReport(t)
  for (let i = 0; i < 8; i++) await tick(5000)
  assert.deepEqual(host.records.map(record => record.data.action), ['report-delayed'])
  await row.dispose()
  unlock()
  await tick(10000)
  assert.deepEqual(host.storedNotices(), {})
  assert.deepEqual(parent.followups, [])
})

test('待重试的回报被同一子会话的新状态替换', async t => {
  const { host, parent, child, unlock, tick } = await lockedReport(t)
  host.emit('session/event', child.session, { type: 'turn/start', data: { turn: 2 } })
  await host.ask(child, 'question')
  await host.settle()
  unlock()
  await tick(250)
  assert.equal(host.storedNotices().parent?.child.state, 'waiting')
  assert.deepEqual(parent.followups.map(item => item.source.state), ['waiting'])
})

test('卡片到期时优先补记已经投递的动作', async t => {
  for (const pending of [pendingCard, pendingAskCard]) {
    const { host, row, start } = await setupPendingStart(t, 'job')
    const parent = row.agents.get('parent')
    const events = [...turnOf(1, '核对'), ...pending(1, 'job', '核对')]
    host.events.set(parent.id, events)
    recordSinks.set(parent.session, { push() { throw new Error('log unavailable') } })
    assert.equal((await start()).body.error.code, 'record-pending')
    recordSinks.set(parent.session, { push: ({ type, data }) => events.push({ type, data, ignorable: true }) })
    events[3].data.meta.card.createdAt = 0
    host.emit('session/event', parent.session, { type: 'turn/start', data: { turn: 2 } })
    await host.settle()
    const card = events.reduce(cardsFold, cardsInit()).cards[0]
    assert.equal(card.state, 'started')
    assert.equal(card.childId, 'child-1')
    assert.equal((await propose(host, parent, { title: '核对', withdraw: true })).reason, 'started')
    assert.equal(host.prompts.length, 1)
  }
})
