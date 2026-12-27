/**
 * 闲时压缩这一行接官方 agents 服务的部分。0.2.2-rc.2 的 agents 服务只有 get、list，没有 roots：
 * 主会话靠会话头 origin 认出来，空闲压缩、带说明的 /compact、压缩提示词替换都要照常挂上。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, createHost } from '../lib/compaction.js'
import { parseCompactionConfig } from '../lib/compaction-config.js'
import { OFFICIAL_HEAD } from '../lib/compaction-prompt.js'

/** 只有 get、list 的 agents 服务，和 rc.2 一样。 */
function agentsService(list) {
  return { get: id => list.find(agent => agent.id === id), list: () => [...list] }
}

/** 假的官方 agent：mounted 记下在它的 ctx 里注册的命令。 */
function fakeAgent(id, header = {}) {
  const events = [{ type: 'turn/end', data: { reason: { kind: 'completed' } }, time: Date.now() }]
  const agent = {
    id,
    status: 'idle',
    mounted: [],
    session: {
      id,
      header: { ...header },
      get seq() { return events.length },
      eventAt: seq => events[seq],
      append: (type, data, time = Date.now()) => events.push({ type, data, time }),
      requestHeader: () => ({ config: { provider: 'p', model: 'm' } }),
    },
  }
  agent.ctx = {
    plugin(spec) {
      const disposers = []
      spec.apply({ effect: body => { disposers.push(body()) }, commands: { register: definition => {
        agent.mounted.push(definition)
        const unregister = () => { agent.mounted = agent.mounted.filter(item => item !== definition) }
        disposers.push(unregister)
        return unregister
      } } })
      return { dispose: async () => { await Promise.resolve(); for (const dispose of disposers) dispose?.() } }
    },
  }
  return agent
}

test('host：parentSession 和 rewind 不取代 origin 的会话分类', () => {
  const root = fakeAgent('root')
  const historical = fakeAgent('historical-fork', { parentSession: 'archived-source' })
  const rewind = fakeAgent('rewind', { origin: 'rewind', parentSession: 'archived-source' })
  const children = ['subagent', 'side'].map(origin => fakeAgent(origin, { origin, parentSession: 'parent' }))
  const host = createHost({ agents: agentsService([root, historical, rewind, ...children]) }, parseCompactionConfig())
  assert.deepEqual(host.roots(), [root, historical, rewind])
  assert.equal(host.root(root), true)
  assert.equal(host.root(historical), true)
  assert.equal(host.root(rewind), true)
  for (const child of children) assert.equal(host.root(child), false, child.session.header.origin)
  assert.equal(host.root(fakeAgent('root')), false, '同 id 但不是当前活着的那个 agent')
})

test('stopped context and inbox projections do not authorize compaction from stale prefix values', () => {
  const agent = fakeAgent('stopped-projections')
  const host = createHost({
    agents: agentsService([agent]),
    agentPresets: { serviceFor: () => undefined },
    llm: {},
    sessionProjections: { snapshot: () => ({
      values: {
        contextPressure: { projectedTokens: 900_000, contextWindow: 1_000_000 },
        inbox: { 'next-turn': [], 'next-step': [] },
      },
      meta: { contextPressure: { error: true }, inbox: { error: true } },
    }) },
  }, parseCompactionConfig())

  assert.equal(host.used(agent), null)
  assert.equal(host.inbox(agent), 1)
})

test('关闭自动压缩或当前模型有独立策略时，不提供全局阈值线', async () => {
  const agent = fakeAgent('policy')
  const config = { auto: true, thresholdRatio: .8, headroomTokens: 20000, modelPolicies: [] }
  const host = createHost({
    agentPresets: { serviceFor: () => ({ config }) },
    sessionProjections: { snapshot: () => ({ values: {} }) },
    llm: { resolveModelInfo: async () => ({ context: { contextWindow: 1000000 }, defaultMaxTokens: 8000 }) },
  }, parseCompactionConfig())
  host.limits(agent)
  await Promise.resolve()
  assert.equal(host.limits(agent).official, 800000)
  config.auto = false
  assert.equal(host.limits(agent).official, null)
  config.auto = true
  config.modelPolicies = [{ provider: 'p', model: 'other', thresholdRatio: .6 }]
  assert.equal(host.limits(agent).official, 800000)
  config.modelPolicies[0].model = 'm'
  assert.equal(host.limits(agent).official, null)
  assert.deepEqual(host.limits(agent), { window: 1000000, reserve: 8000, headroom: 20000, official: null, quote: 0 })
})

test('DSH 0.4 解析过的压缩配置按新公式算线，不预留输出；关闭自动压缩时没有线和余量', async () => {
  const agent = fakeAgent('policy-040')
  const config = { auto: true, thresholdRatio: .9, headroomTokens: 32_768, maxTokens: 65_536, minSummaryTokens: 16_384, quoteRatio: .16, quoteTokens: 32_768, summarizationProvider: '', modelPolicies: [] }
  const host = createHost({
    agentPresets: { serviceFor: () => ({ config }) },
    sessionProjections: { snapshot: () => ({ values: {} }) },
    llm: { resolveModelInfo: async () => ({ context: { contextWindow: 1_048_576 }, defaultMaxTokens: 256_000 }) },
  }, parseCompactionConfig())
  host.limits(agent)
  await Promise.resolve()
  assert.deepEqual(host.limits(agent), { window: 1_048_576, reserve: 0, headroom: 104_858, official: 943_718, quote: 32_768 })
  config.auto = false
  assert.deepEqual(host.limits(agent), { window: 1_048_576, reserve: 0, headroom: null, official: null, quote: 32_768 })
})

test('host：增量追加的后续 system/message 留在可压缩区域之外', () => {
  const events = [
    { type: 'system/message' },
    { type: 'user/message', data: { source: { kind: 'user' } } },
    { type: 'system/message' },
    { type: 'user/message', data: { source: { kind: 'user' } } },
    { type: 'assistant/message', data: { message: { content: [] } } },
  ]
  const agent = fakeAgent('incremental', { origin: 'side' })
  agent.session = {
    header: { origin: 'side' },
    seq: events.length,
    eventAt: seq => events[seq],
    requestHeader: () => ({ config: { provider: 'p', model: 'm' } }),
  }
  const host = createHost({
    agents: { get: () => agent, list: () => [agent] },
    agentPresets: { serviceFor: () => undefined },
    llm: { resolveModelInfo: async () => ({ context: { contextWindow: 1_000_000 }, defaultMaxTokens: 8_000 }) },
    sessionProjections: { snapshot: () => ({ values: { contextPressure: { contextWindow: 1_000_000 } } }) },
    tokenMeter: { measure: () => ({ totalTokens: 240, nodes: events.map((_, seq) => ({ seq, tokens: [100, 30, 50, 40, 20][seq] })) }) },
  }, parseCompactionConfig())
  const measured = host.measure(agent)
  assert.equal(measured.compactable, 70)
})

const previous = { provider: 'old', model: 'alpha' }
const selected = { provider: 'new', model: 'beta' }
const summaryRequest = (sessionId = 'root') => ({
  ...previous, purpose: 'compaction', sessionId,
  messages: [{ role: 'user', content: [{ type: 'text', text: `${OFFICIAL_HEAD} for this assistant.` }] }],
})

/** 让重发也经过同一个监听，模拟官方在读完流后才从原请求记下总结的模型。 */
function mountCompaction(t, adapter = () => []) {
  const dir = mkdtempSync(join(tmpdir(), 'dwb-compaction-host-'))
  const root = fakeAgent('root')
  const child = fakeAgent('child', { origin: 'subagent' })
  const listeners = new Map()
  const routes = new Map()
  const disposers = []
  const streamed = []
  const warnings = []
  root.model = { current: () => selected }
  const stream = request => listeners.get('llm/stream')(request, () => {
    streamed.push({ ...request })
    return adapter(request)
  })
  const official = {
    definitionId: 'official-compact',
    description: 'Compact',
    handler: async ({ agent, signal, commandId }) => {
      agent.session.append('compaction/start', { turn: null, sourceCommandId: commandId })
      const request = { ...summaryRequest(agent.id), signal }
      const chunks = await Array.fromAsync(stream(request))
      agent.session.append('compaction/end', { turn: null, sourceCommandId: commandId })
      return { chunks, provider: request.provider, model: request.model }
    },
  }
  const scope = {
    agents: agentsService([root, child]),
    agentPresets: { composedPreset: () => 'standard', serviceFor: (_agent, kind) => kind === 'compaction' ? { config: { thresholdRatio: 0.8, headroomTokens: 20_000 } } : undefined, defaultId: 'standard' },
    tokenMeter: {},
    llm: { resolveModelInfo: async () => ({ context: { contextWindow: 1_000_000 }, defaultMaxTokens: 8_000 }), stream },
    commands: { find: (agent, name) => name === 'compact' ? agent.mounted[0] ?? official : undefined },
    sessionProjections: { snapshot: () => ({ values: { contextPressure: { projectedTokens: 300_000, contextWindow: 1_000_000 } } }) },
    logger: { warn: message => warnings.push(message) },
    on: (name, listener) => { listeners.set(name, listener) },
    effect: body => { disposers.push(body()) },
    inject: (_names, body) => body({ ...scope, effect: inner => { disposers.push(inner()) }, connection: { fetch: { register: route => { routes.set(route.path, route); return () => {} } } } }),
  }
  const ctx = { effect: body => { disposers.push(body()) }, inject: (_names, body) => body(scope) }
  t.after(async () => {
    for (const dispose of disposers.reverse()) await dispose?.()
    rmSync(dir, { recursive: true, force: true })
  })
  apply(ctx, { dir })
  return { root, child, listeners, routes, streamed, warnings, scope, stream, official }
}

test('同一会话切换预设时，按新预设撤销或重新挂载带说明的压缩命令', async t => {
  const { root, scope, listeners, official, streamed } = mountCompaction(t)
  const select = async agentPreset => {
    scope.agentPresets.composedPreset = () => agentPreset
    await listeners.get('session/event')(root.session, { type: 'agent-preset/selected', data: { agentPreset } })
    return scope.commands.find(root, 'compact')
  }
  assert.equal(root.mounted.length, 1)
  assert.equal(await select('external'), official)
  const command = await select('standard')
  assert.ok(command.input)
  await command.handler({ agent: root, commandId: 'c', rawInput: '保留文件名' })
  assert.match(streamed.at(-1).messages.at(-1).content[0].text, /保留文件名/)
  const current = { ...official, handler: async () => 'current' }
  scope.commands.find = agent => agent.mounted[0] ?? current
  const changed = await select('dsh-workbench-coding')
  assert.equal(root.mounted.length, 1)
  assert.equal(await changed.handler({ agent: root, rawInput: '' }), 'current')
})

test('空闲压缩将在高峰开始后执行，预估按执行时间的价格算', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-07T00:45:00Z'))
  const { root, routes } = mountCompaction(t)
  root.session.requestHeader = () => ({ config: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } })
  const request = new Request('http://dsh/api/dsh-workbench.compaction', {
    method: 'POST', body: JSON.stringify({ sessionId: 'root', set: { idle: 100000, idleMinutes: 30 } }),
  })
  const view = await (await routes.get('/api/dsh-workbench.compaction').fetch(request)).json()
  assert.equal(view.runtime.dueAt, Date.parse('2026-12-07T01:15:00Z'))
  assert.deepEqual(view.estimate, { cur: 'CNY', cold: 300600 * 2 / 1e6 + .016, warm: .0012 + .012 + .016 })
})

test('整行挂载：agents 服务没有 roots 时，空闲压缩、带说明的 /compact、提示词替换照常挂上', async t => {
  const { root, child, listeners, routes, streamed, warnings } = mountCompaction(t)
  assert.deepEqual(root.mounted.map(command => command.name), ['compact'], '主会话挂上带说明的 /compact')
  assert.deepEqual(child.mounted, [], '子智能体不挂')
  for (const name of ['agent/created', 'llm/stream']) assert.ok(listeners.has(name), name)

  const settings = routes.get('/api/dsh-workbench.compaction.settings')
  const invalid = await settings.fetch(new Request('http://dsh/settings', { method: 'POST',
    body: JSON.stringify({ prompt: { selection: 'seven' }, defaults: { work: null } }) }))
  assert.equal(invalid.status, 400)
  const unchanged = await settings.fetch(new Request('http://dsh/settings'))
  assert.equal((await unchanged.json()).prompt.selection, 'official')
  const saved = await settings.fetch(new Request('http://dsh/api/dsh-workbench.compaction.settings', { method: 'POST', body: JSON.stringify({ defaults: { idle: 100_000 } }) }))
  assert.equal(saved.status, 200)
  const view = async id => (await routes.get('/api/dsh-workbench.compaction').fetch(new Request(`http://dsh/api/dsh-workbench.compaction?sessionId=${id}`))).json()
  const rootView = await view('root')
  assert.equal(rootView.root, true)
  assert.equal(rootView.runtime.state, 'armed', '改了默认后主会话的空闲压缩排上')
  const childView = await view('child')
  assert.equal(childView.root, false)
  assert.equal(childView.runtime.state, 'inactive', '挂载和改默认都只算主会话')

  await root.mounted[0].handler({ agent: root, signal: AbortSignal.timeout(1_000), commandId: 'c', rawInput: ' 保留改过的文件列表 ' })
  const sent = streamed.at(-1).messages.at(-1).content[0].text
  assert.ok(sent.startsWith(OFFICIAL_HEAD))
  assert.match(sent, /保留改过的文件列表/, '/compact 的说明文字进了压缩提示词')
  assert.deepEqual(warnings, [])
})

const failed = (status, code = 'PI_AI_ERROR') => ({ type: 'finish', reason: { kind: 'error', failure: { code, status, message: '不该写进日志的错误内容' } } })
const gone = failed(410)
const success = [{ type: 'text-delta', index: 0, text: '总结' }, { type: 'finish', reason: { kind: 'stop' } }]

test('旧模型 410：/compact 的自定义提示词和说明只换一次，记录真正写总结的模型', async t => {
  const { root, routes, streamed, warnings } = mountCompaction(t, req => req.provider === previous.provider ? [gone] : success)
  const custom = `${OFFICIAL_HEAD} 只留进度`
  const settings = routes.get('/api/dsh-workbench.compaction.settings')
  const saved = await settings.fetch(new Request('http://dsh/settings', { method: 'POST', body: JSON.stringify({ prompt: { selection: 'custom', custom } }) }))
  assert.equal(saved.status, 200)
  const result = await root.mounted[0].handler({ agent: root, signal: AbortSignal.timeout(1000), commandId: 'c', rawInput: ' 记下文件名 ' })
  assert.deepEqual(result, { ...selected, chunks: success })
  assert.equal(streamed.length, 2)
  assert.equal(streamed[0].messages.at(-1).content[0].text, `${custom}\n\n这次压缩的补充要求：记下文件名`)
  assert.deepEqual(streamed[1], { ...streamed[0], ...selected })
  assert.equal(warnings.length, 1)
  for (const fact of ['old/alpha', 'new/beta', '410', 'PI_AI_ERROR']) assert.ok(warnings[0].includes(fact))
  assert.doesNotMatch(warnings[0], /错误内容|只留进度|文件名/)
})

test('只有提供商或模型 ID 变化也接手，不限失败类型；用量和空块不能混进新总结', async t => {
  const empty = [{ type: 'block-start', index: 0, blockType: 'text' }, { type: 'usage', usage: { inputTokens: 20 } }]
  for (const [status, choice] of [[401, { ...previous, provider: 'new' }], [404, { ...previous, model: 'beta' }], [429, selected], [503, selected]]) {
    const { root, stream } = mountCompaction(t, req => req.provider === 'old' && req.model === 'alpha' ? [...empty, failed(status)] : success)
    root.model.current = () => choice
    const request = summaryRequest()
    assert.deepEqual(await Array.fromAsync(stream(request)), success)
    assert.deepEqual(request, { ...summaryRequest(), ...choice })
  }
})

test('压缩没有接手时原样返回，不改记录的模型', async t => {
  const aborted = { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED' } } }
  for (const [label, chunks, patch, current = () => selected] of [
    ['正常结束', success],
    ['用户停止', [aborted]],
    ['信号已取消', [gone], { signal: AbortSignal.abort() }],
    ['图片由官方恢复', [failed(400, 'IMAGE_OFFLOAD_REQUIRED')]],
    ['已经有文字', [success[0], gone]],
    ['已经有推理', [{ type: 'reasoning-delta', index: 0, text: '思路' }, gone]],
    ['只改推理等级', [gone], {}, () => ({ ...previous, reasoningEffort: 'high' })],
    ['没有选择', [gone], {}, () => undefined],
    ['读取选择报错', [gone], {}, () => { throw new Error('unavailable') }],
    ['会话已关闭', [gone], { sessionId: 'closed' }],
    ['没有会话', [gone], { sessionId: undefined }],
    ['不是压缩', [gone], { purpose: 'agent' }],
  ]) {
    const { root, stream, streamed, warnings } = mountCompaction(t, () => chunks)
    root.model.current = current
    const request = { ...summaryRequest(), ...patch }
    assert.deepEqual(await Array.fromAsync(stream(request)), chunks, label)
    assert.deepEqual(streamed, [{ ...summaryRequest(), ...patch }], label)
    assert.equal(request.model, previous.model, label)
    assert.deepEqual(warnings, [], label)
  }
})

test('新模型也失败时原样交回，即使用户又换了模型也不再接手', async t => {
  const second = failed(502)
  const { root, stream, streamed, warnings } = mountCompaction(t, request => {
    if (request.model === 'alpha') return [gone]
    root.model.current = () => ({ provider: 'third', model: 'gamma' })
    return [second]
  })
  const chunks = await Array.fromAsync(stream(summaryRequest()))
  assert.deepEqual(chunks, [second])
  assert.equal(chunks[0], second)
  assert.equal(streamed.length, 2)
  assert.equal(warnings.length, 1)
})

test('流直接抛错也能接手；原请求冻结时照样发，第二次的异常保持原样', async t => {
  const refused = new Error('第二次报错')
  const { stream, streamed } = mountCompaction(t, request => {
    if (request.model === 'alpha') throw Object.assign(new Error('gone'), { failure: gone.reason.failure })
    throw refused
  })
  await assert.rejects(async () => Array.fromAsync(stream(Object.freeze(summaryRequest()))), error => error === refused)
  assert.deepEqual(streamed.map(req => req.model), ['alpha', 'beta'])
})

for (const preset of ['standard', 'external']) test(`直接从后台压缩（${preset}），旧模型失败后不向新模型发送历史`, async t => {
  const { root, scope, stream, streamed, warnings } = mountCompaction(t, req => req.model === 'alpha' ? [gone] : success)
  scope.agentPresets.composedPreset = () => preset
  root.session.append('compaction/start', { turn: null, sourceCommandId: 'previous' })
  root.session.append('compaction/end', { turn: null, sourceCommandId: 'previous' })
  root.session.append('compaction/start', { turn: null })
  root.session.append('model/selection', selected)
  const chunks = await Array.fromAsync(stream(summaryRequest()))
  assert.deepEqual(streamed.map(req => req.model), ['alpha'])
  assert.deepEqual(chunks, [gone])
  assert.deepEqual(warnings, [])
})

test('后台压缩结束后，带命令编号的空参数 /compact 和回合内的压缩照常由新模型接手', async t => {
  const { root, stream, streamed } = mountCompaction(t, req => req.model === 'alpha' ? [gone] : success)
  root.session.append('compaction/start', { turn: null })
  root.session.append('compaction/end', { turn: null })
  const manual = await root.mounted[0].handler({ agent: root, commandId: 'manual', rawInput: '' })
  assert.deepEqual(manual, { ...selected, chunks: success })
  root.session.append('compaction/start', { turn: 2 })
  assert.deepEqual(await Array.fromAsync(stream(summaryRequest())), success)
  assert.deepEqual(streamed.map(req => req.model), ['alpha', 'beta', 'alpha', 'beta'])
})

test('工作台闲时压缩仍换提示词，失败后不使用新选模型', async t => {
  const { root, scope, routes, stream, streamed } = mountCompaction(t, () => [gone])
  root.session.append('turn/end', { reason: { kind: 'completed' } }, Date.now() - 31 * 60_000)
  scope.tokenMeter.measure = () => ({ totalTokens: 300_000, nodes: [{ seq: 0, tokens: 200_000 }, { seq: 1, tokens: 100_000 }] })
  scope.waterfall = async () => []
  const done = Promise.withResolvers()
  scope.agentPresets.serviceFor = () => ({
    config: { thresholdRatio: 0.8, headroomTokens: 20_000 },
    async compactNow(agent) {
      agent.session.append('compaction/start', { turn: null })
      done.resolve(await Array.fromAsync(stream(summaryRequest(agent.id))))
    },
  })
  const settings = routes.get('/api/dsh-workbench.compaction.settings')
  const timer = setTimeout(() => done.reject(new Error('闲时压缩未启动')), 2000)
  t.after(() => clearTimeout(timer))
  const prompt = { selection: 'custom', custom: '保留未完成的事项' }
  await settings.fetch(new Request('http://dsh/settings', { method: 'POST', body: JSON.stringify({ defaults: { idle: 100_000 }, prompt }) }))
  assert.deepEqual(await done.promise, [gone])
  assert.deepEqual(streamed.map(req => req.model), ['alpha'])
  assert.equal(streamed[0].messages.at(-1).content[0].text, prompt.custom)
})

test('当前模型有单独的压缩配置时，预计留下的对话原文按合并后的配置算', async () => {
  const agent = fakeAgent('override-040')
  const override = { provider: 'p', model: 'm', quoteTokens: 0 }
  const config = { auto: true, thresholdRatio: .9, headroomTokens: 32_768, maxTokens: 65_536, minSummaryTokens: 16_384, quoteRatio: .16, quoteTokens: 32_768, retainTail: false, modelPolicies: [override] }
  const host = createHost({
    agentPresets: { serviceFor: () => ({ config }) },
    sessionProjections: { snapshot: () => ({ values: {} }) },
    llm: { resolveModelInfo: async () => ({ context: { contextWindow: 1_048_576 } }) },
  }, parseCompactionConfig())
  host.limits(agent)
  await Promise.resolve()
  assert.deepEqual([host.limits(agent).official, host.limits(agent).quote], [null, 0])
  Object.assign(override, { quoteTokens: undefined, quoteRatio: .01 })
  assert.equal(host.limits(agent).quote, 10_485)
  override.retainTail = true
  assert.equal(host.limits(agent).quote, 0)
  override.model = 'other'
  assert.equal(host.limits(agent).quote, 32_768, '别的模型的配置不影响当前模型')
})

/** DSH 0.4 的压缩服务：原模型失败后，自己用会话现在选的模型再请求一次。 */
const engine040 = { config: { thresholdRatio: 0.9, headroomTokens: 32_768, maxTokens: 65_536, minSummaryTokens: 16_384 } }
async function officialSummary(root, stream, signal) {
  const attempt = async target => {
    const chunks = await Array.fromAsync(stream({ ...summaryRequest(root.id), ...target, signal }))
    const finish = chunks.at(-1)
    if (finish.reason.kind === 'error') throw Object.assign(new Error('summary failed'), { failure: finish.reason.failure })
    return { ...target, chunks }
  }
  try { return await attempt(previous) } catch { return attempt(root.model.current()) }
}

test('DSH 0.4 自己换模型重试时，手动压缩只请求新模型一次，提示词和说明在两次请求里都有', async t => {
  const { root, scope, stream, streamed, warnings, official } = mountCompaction(t, request => (request.model === 'alpha' ? [gone] : success))
  scope.agentPresets.serviceFor = (_agent, kind) => (kind === 'compaction' ? engine040 : undefined)
  official.handler = async ({ agent, signal, commandId }) => {
    agent.session.append('compaction/start', { turn: null, sourceCommandId: commandId })
    return officialSummary(agent, stream, signal)
  }
  const result = await root.mounted[0].handler({ agent: root, commandId: 'c', rawInput: '记下文件名' })
  assert.deepEqual(result, { ...selected, chunks: success })
  assert.deepEqual(streamed.map(request => request.model), ['alpha', 'beta'])
  for (const request of streamed) assert.match(request.messages.at(-1).content[0].text, /记下文件名/)
  assert.deepEqual(warnings, [])
})

for (const [label, chunks] of [['还没有内容', [gone]], ['已经有内容', [success[0], gone]]]) {
  test(`DSH 0.4 的后台压缩失败后（${label}），历史不会发给新选的模型`, async t => {
    const { root, scope, stream, streamed, warnings } = mountCompaction(t, request => (request.model === 'alpha' ? chunks : success))
    scope.agentPresets.serviceFor = (_agent, kind) => (kind === 'compaction' ? engine040 : undefined)
    root.session.append('compaction/start', { turn: null })
    await assert.rejects(officialSummary(root, stream), error => error.failure === gone.reason.failure)
    assert.deepEqual(streamed.map(request => request.model), ['alpha'])
    assert.equal(warnings.length, 1)
    // 官方因输入太长删减后重发时模型不变，照常放行；用新模型聊过以后，下一次后台压缩从新模型开始。
    await Array.fromAsync(stream(summaryRequest()))
    root.session.append('compaction/end', { turn: null })
    root.session.append('assistant/message', { message: { source: selected, content: [] } })
    root.session.append('compaction/start', { turn: null })
    await Array.fromAsync(stream({ ...summaryRequest(), ...selected }))
    assert.deepEqual(streamed.map(request => request.model), ['alpha', 'alpha', 'beta'])
  })
}

test('DSH 0.4 读不到原模型的信息、直接改用新选的模型时，后台压缩不发送历史；手动压缩照常', async t => {
  const { root, scope, stream, streamed, warnings } = mountCompaction(t, () => success)
  let config = { ...engine040.config, summarizationProvider: '', summarizationModel: '', modelPolicies: [] }
  scope.agentPresets.serviceFor = (_agent, kind) => (kind === 'compaction' ? { config } : undefined)
  const answered = route => root.session.append('assistant/message', { message: { source: route, content: [] } })
  // 官方先查原模型的信息，查不到就不发请求，插件第一次见到的请求已经是新选的模型。
  const compact = async (source, route = selected) => {
    root.session.append('compaction/start', { turn: null, ...source })
    try { return await Array.fromAsync(stream({ ...summaryRequest(), ...route })) } finally { root.session.append('compaction/end', { turn: null, ...source }) }
  }
  await assert.rejects(compact(), /p\/m/, '还没有回复时，原模型是最近一次请求用的')
  answered(previous)
  await assert.rejects(compact(), /old\/alpha/)
  assert.deepEqual([streamed.length, warnings.length], [0, 2])
  assert.deepEqual(await compact({ sourceCommandId: 'c' }), success)

  config = { ...config, summarizationProvider: selected.provider, summarizationModel: selected.model }
  assert.deepEqual(await compact(), success, '另外指定的摘要模型不算换模型')
  config = { ...config, summarizationProvider: '', summarizationModel: '', modelPolicies: [{ ...previous, summarizationProvider: selected.provider, summarizationModel: selected.model }] }
  assert.deepEqual(await compact(), success, '只为原模型指定的摘要模型也一样')
  config = { ...config, modelPolicies: [] }
  assert.deepEqual(await compact({}, { provider: 'third', model: 'gamma' }), success, '不是会话新选的模型，由替换了官方总结器的插件决定')
  answered(selected)
  assert.deepEqual(await compact(), success, '用新模型聊过以后，后台压缩就用新模型')
})
