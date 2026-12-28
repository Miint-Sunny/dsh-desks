/**
 * 会话标题并进工作台后的宿主端：真跑 lib/session-title.js 的 apply，DSH 换成下面的替身。
 * 替身照 DSH 0.2.2-rc.5 的几处行为写：标题服务同时只有一个提供方，register 返回撤销函数、登记在调用方的 ctx 上；
 * 轮末是 session/event 的 turn/end；/retitle 经 commands 注册，返回撤销函数。effect 照 cordis：async generator 的
 * effect 在后台跑，yield 出来的撤销函数归这个 effect，撤下时倒序、一个接一个跑。
 * lib/session-title.js 依赖的五个 DSH 包用 module.registerHooks 换成替身：schemastery 记下每个字段的默认值，
 * BlockAssembler 把流里的文字收成一块，deadline 交回调用方的 signal。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

const STUBS = {
  '@deepseek-ai/schemastery': `
    const field = () => {
      const node = { defaultValue: undefined }
      for (const name of ['step', 'min', 'max']) node[name] = () => node
      node.description = value => { node.described = value; return node }
      node.default = value => { node.defaultValue = value; return node }
      return node
    }
    const z = { number: field, string: field, array: field, object: shape => ({ shape }) }
    export default z`,
  '@deepseek-ai/dsh-llm': `
    export const createUserMessage = message => ({ role: 'user', ...message })
    export class BlockAssembler {
      constructor() { this.text = ''; this.finish = { kind: 'stop' } }
      push(chunk) { if (chunk.type === 'text') this.text += chunk.text }
      blocks() { return [{ type: 'text', text: this.text }] }
    }`,
  '@deepseek-ai/dsh-timeout': 'export const deadline = signal => ({ signal, [Symbol.dispose]() {} })',
  '@deepseek-ai/dsh-session-title': 'export const SessionTitleProviderId = id => id; export const normalizeSessionTitle = text => text.trim()',
  // 0.3 没有 bindSessionTitleModel；测 0.4 时用 use 换上。
  '@deepseek-ai/dsh-session-title-llm': 'export let bindSessionTitleModel; export const use = bind => { bindSessionTitleModel = bind }',
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (Object.hasOwn(STUBS, specifier)) return { url: `data:text/javascript,${encodeURIComponent(STUBS[specifier])}`, format: 'module', shortCircuit: true }
    return nextResolve(specifier, context)
  },
})
const row = await import('../lib/session-title.js')
const { DEFAULTS, PROVIDER_ID } = await import('../lib/session-title-provider.js')

const HAN = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/u
const human = (seq, text) => ({ type: 'user/message', seq, data: { content: [{ type: 'text', text }], source: { kind: 'user' } } })
const assistant = (seq, text) => ({ type: 'assistant/message', seq, data: { message: { role: 'assistant', content: [{ type: 'text', text }] } } })
const turnEnd = seq => ({ type: 'turn/end', seq, data: {} })
const liveSessions = new Map()

/** 一个会话：日志、追加的事件、标题服务里的当前标题。 */
function sessionOf(id, events, { title, header = {} } = {}) {
  const session = { id, header, events, appended: [], title, snapshotEvents: () => [...events], requestHeader: () => ({ config: { provider: 'p', model: 'm' } }), append(type, data) {
    this.appended.push({ type, data })
    if (type === 'session/title') {
      const priorEventSeq = Number.isSafeInteger(this.title?.eventSeq) ? this.title.eventSeq : -1
      const eventSeq = Math.max(0, ...events.map(event => event.seq), priorEventSeq) + 1
      this.title = { ...data, eventSeq }
      events.push({ type, seq: eventSeq, data })
    }
  } }
  liveSessions.set(id, session)
  return session
}

/**
 * 替身宿主。register 和 commands.register 的撤销函数登记在调用方的 ctx 上，disposeAll 对应插件页关掉这一行。
 * @param {{ answer?: string, failRefresh?: Error, onRegister?: () => void, onUnregister?: () => void }} [options] 模型回答的标题、refresh 要抛的错、注册和注销时的回调。
 */
function createHost({ answer = '新标题', failRefresh, onRegister, onUnregister, official = false, locale = 'zh' } = {}) {
  // 界面语言：和 DSH 一样记在 loader 里 id 为 locale 的那一条上，改了发 settings/document-updated。
  let preference = locale
  const settingsListeners = new Set()
  const providers = official ? [{ id: 'session-title-first-prompt-llm', generate: async () => ({ title: '官方标题', messageSeqs: [1] }) }] : []
  const commands = new Map()
  const listeners = new Set()
  const refreshes = []
  const requests = []
  const warnings = []
  const disposers = []
  const running = []
  const keep = dispose => { disposers.push(dispose); return dispose }
  const runEffect = (body) => {
    const result = body()
    if (typeof result === 'function') return keep(result)
    if (result && typeof result[Symbol.asyncIterator] === 'function') {
      const collected = []
      const task = (async () => {
        for await (const dispose of result) {
          // 照 cordis：yield 出来的撤销函数从 ctx 上挪进这个 effect。
          if (disposers.includes(dispose)) disposers.splice(disposers.indexOf(dispose), 1)
          collected.push(dispose)
        }
      })()
      running.push(task)
      keep(async () => {
        await task
        for (const dispose of collected.splice(0).reverse()) await dispose()
      })
      return undefined
    }
    if (result && typeof result[Symbol.iterator] === 'function') for (const dispose of result) keep(dispose)
    return undefined
  }
  const ctx = {
    get: name => name === 'loader' ? { *entries() { yield { options: { id: 'locale', config: { preference } } } } } : undefined,
    sessionTitle: {
      register(provider) {
        assert.equal(providers.length, 0, '标题服务同时只接受一个提供方')
        providers.push(provider)
        onRegister?.()
        return keep(async () => { providers.splice(providers.indexOf(provider), 1); onUnregister?.() })
      },
      get: session => session.title,
      async refresh(session) {
        refreshes.push(session.id)
        throw failRefresh ?? new Error('重算不应再调用官方 refresh')
      },
    },
    sessions: { get: id => liveSessions.get(id) },
    llm: {
      resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } }),
      async *stream(options) {
        requests.push(options)
        yield { type: 'text', text: answer }
      },
    },
    logger: { warn: message => warnings.push(message) },
    on(event, listener) {
      assert.ok(['session/event', 'session/disposed'].includes(event))
      const entry = { event, listener }
      listeners.add(entry)
      return keep(() => listeners.delete(entry))
    },
    effect: runEffect,
    inject(names, mount) {
      assert.deepEqual(names, ['commands'])
      mount({
        effect: runEffect,
        on(event, listener) {
          assert.equal(event, 'settings/document-updated')
          settingsListeners.add(listener)
          return keep(() => settingsListeners.delete(listener))
        },
        commands: {
          register(command) {
            commands.set(command.name, command)
            return () => commands.delete(command.name)
          },
        },
      })
    },
    disposeAll: async () => { for (const dispose of disposers.splice(0).reverse()) await dispose() },
  }
  const emit = (session, event) => { for (const entry of listeners) if (entry.event === 'session/event') entry.listener(session, event) }
  const ready = () => Promise.all(running)
  const switchLocale = next => {
    preference = next
    for (const listener of [...settingsListeners]) listener('locale')
  }
  return { ctx, providers, commands, listeners, refreshes, requests, warnings, emit, ready, switchLocale }
}

const config = (overrides = {}) => ({ ...DEFAULTS, titleEfforts: [...DEFAULTS.titleEfforts], ...overrides })
const settle = async () => { for (let turn = 0; turn < 5; turn++) await new Promise(resolve => setImmediate(resolve)) }

test('默认值等于独立插件补丁里写的 10 个值；Config 的默认值从这里取，补丁不写显式 config', () => {
  assert.deepEqual({ ...DEFAULTS, titleEfforts: [...DEFAULTS.titleEfforts] }, {
    tailMessages: 6, refreshEveryPrompts: 0, headMaxChars: 2000, messageMaxChars: 1500, maxInputChars: 8000,
    targetWords: 6, targetCjkCharacters: 12, maxOutputTokens: 2048, titleEfforts: ['off', 'none', 'minimal', 'low'], timeoutMs: 60000,
  })
  const defaults = Object.fromEntries(Object.entries(row.Config.shape).filter(([, node]) => node.defaultValue !== undefined).map(([key, node]) => [key, node.defaultValue]))
  assert.deepEqual(defaults, { ...DEFAULTS, titleEfforts: [...DEFAULTS.titleEfforts] })
  assert.equal(row.name, '@miint-sunny/dsh-workbench/session-title')
  assert.deepEqual(row.inject, ['sessionTitle', 'sessions', 'llm'])
})

test('官方首条起名提供方不被工作台接管', async () => {
  const host = createHost({ official: true })
  const official = host.providers[0]
  row.apply(host.ctx, config())
  await host.ready()
  assert.deepEqual(host.providers, [official])
  assert.equal(host.commands.has('retitle'), true)
  await host.ctx.disposeAll()
})

test('/retitle：注册成命令；带参数时报用法；成功写出新标题并带上最近的对话；失败、没有消息、已取消各有说明', async () => {
  const host = createHost()
  row.apply(host.ctx, config())
  await host.ready()
  const command = host.commands.get('retitle')
  assert.ok(command)
  const session = sessionOf('s1', [human(1, '写一个解析器'), assistant(2, '好的'), human(3, '换成流式的')])
  const invoke = (rawInput, signal = new AbortController().signal) => command.handler({ rawInput, signal, agent: { session } })
  assert.deepEqual(await invoke('现在'), { kind: 'error', text: '用法：/retitle（不带参数）' })
  assert.deepEqual(await invoke(''), { kind: 'success', text: '会话标题：新标题' })
  assert.match(host.requests.at(-1).messages[0].content[0].text, /recent_conversation/)
  assert.deepEqual(host.refreshes, [])

  const failing = createHost()
  failing.ctx.llm.stream = async function* () { throw new Error('rate limited') }
  row.apply(failing.ctx, config())
  await failing.ready()
  const failed = await failing.commands.get('retitle').handler({ rawInput: '', signal: new AbortController().signal, agent: { session } })
  assert.deepEqual(failed, { kind: 'error', text: '重新生成标题失败：rate limited' })
  const aborted = new AbortController()
  aborted.abort()
  assert.deepEqual(await failing.commands.get('retitle').handler({ rawInput: '', signal: aborted.signal, agent: { session } }), { kind: 'error', text: '已取消。' })
  await failing.ctx.disposeAll()

  const empty = createHost()
  empty.ctx.sessionTitle.refresh = async () => undefined
  row.apply(empty.ctx, config())
  await empty.ready()
  const emptySession = sessionOf('empty', [])
  assert.deepEqual(await empty.commands.get('retitle').handler({ rawInput: '', signal: new AbortController().signal, agent: { session: emptySession } }), { kind: 'error', text: '这个会话还没有可用于生成标题的消息。' })
  await empty.ctx.disposeAll()
  await host.ctx.disposeAll()
})

test('DSH 0.4：重新生成标题用辅助模型的设置，用户指定的推理等级优先；配置里固定了模型时不用', async t => {
  const titleLlm = await import('@deepseek-ai/dsh-session-title-llm')
  t.after(() => titleLlm.use(undefined))
  const seen = []
  let selection
  titleLlm.use(ctx => ({ resolve: async (route, signal) => { seen.push({ ctx, route, aborted: signal.aborted }); return selection } }))
  const run = async (options) => {
    const host = createHost()
    row.apply(host.ctx, config(options))
    await host.ready()
    const session = sessionOf(`aux-${seen.length}`, [human(1, '写一个解析器')])
    const answer = await host.commands.get('retitle').handler({ rawInput: '', signal: new AbortController().signal, agent: { session } })
    await host.ctx.disposeAll()
    return { answer, host, session, request: host.requests.at(-1) }
  }
  // 没有单独指定等级：仍按这一行的偏好取最安静的一档（替身模型声明 low、high）。
  selection = { route: { provider: 'aux', model: 'small' }, configure: () => { throw new Error('不应调用') } }
  const plain = await run()
  assert.equal(plain.answer.kind, 'success')
  assert.deepEqual([plain.request.provider, plain.request.model, plain.request.reasoningEffort], ['aux', 'small', 'low'])
  assert.deepEqual(seen.map(({ ctx, route, aborted }) => [ctx === plain.host.ctx, route, aborted]), [[true, { provider: 'p', model: 'm' }, false]])
  assert.deepEqual(plain.session.title.source.model, { provider: 'aux', model: 'small' })

  selection = { route: { provider: 'aux', model: 'small' }, requestedEffort: 'high', configure: (controls, info) => ({ ...controls, reasoningEffort: info.reasoning.efforts.find(item => item.id === 'high').id }) }
  const chosen = await run()
  const logged = ({ session }) => session.appended.find(event => event.type === 'session/title-llm-request').data
  assert.deepEqual([chosen.request.reasoningEffort, logged(chosen).reasoningEffort, logged(plain).reasoningEffort], ['high', 'high', 'low'], '请求用的等级同时记进会话日志')
  selection = { route: { provider: 'aux', model: 'small' }, requestedEffort: 'max', configure: () => { throw new Error('does not support reasoning effort "max"') } }
  assert.deepEqual((await run()).answer, { kind: 'error', text: '重新生成标题失败：does not support reasoning effort "max"' })

  const before = seen.length
  const pinned = await run({ provider: 'fixed', model: 'title' })
  assert.deepEqual([pinned.request.provider, pinned.request.model, seen.length], ['fixed', 'title', before])
})

test('英文界面：/retitle 的说明和每一种执行结果都不含汉字；改界面语言后命令说明跟着换', async () => {
  const host = createHost({ locale: 'en', answer: 'Streaming parser' })
  row.apply(host.ctx, config())
  await host.ready()
  const run = (target, session, rawInput = '', signal = new AbortController().signal) =>
    target.commands.get('retitle').handler({ rawInput, signal, agent: { session } })
  const session = sessionOf('en', [human(1, 'write a parser'), assistant(2, 'ok'), human(3, 'make it streaming')])
  const texts = [host.commands.get('retitle').description]
  texts.push((await run(host, session, 'now')).text)
  const done = await run(host, session)
  assert.equal(done.kind, 'success')
  assert.match(done.text, /Streaming parser/u)
  texts.push(done.text)

  const failing = createHost({ locale: 'en' })
  failing.ctx.llm.stream = async function* () { throw new Error('rate limited') }
  row.apply(failing.ctx, config())
  await failing.ready()
  const failed = await run(failing, sessionOf('en-failing', [human(1, 'a')]))
  assert.match(failed.text, /rate limited/u)
  const aborted = new AbortController()
  aborted.abort()
  texts.push(failed.text, (await run(failing, sessionOf('en-aborted', [human(1, 'a')]), '', aborted.signal)).text)
  const empty = createHost({ locale: 'en' })
  row.apply(empty.ctx, config())
  await empty.ready()
  texts.push((await run(empty, sessionOf('en-empty', []))).text)
  for (const text of texts) assert.doesNotMatch(text, HAN, text)

  host.switchLocale('zh')
  assert.match(host.commands.get('retitle').description, HAN)
  assert.match((await run(host, session, 'x')).text, /^用法：/u)
  host.switchLocale('en')
  assert.doesNotMatch(host.commands.get('retitle').description, HAN)

  for (const target of [host, failing, empty]) await target.ctx.disposeAll()
  assert.equal(host.commands.has('retitle'), false)
  host.switchLocale('zh')
  assert.equal(host.commands.has('retitle'), false, '撤下以后改语言不再注册命令')
})

test('配置表单的说明中英各一份，英文不含汉字', () => {
  for (const [field, node] of Object.entries(row.Config.shape)) {
    assert.match(node.described.zh, HAN, field)
    assert.ok(node.described.en.length > 0, field)
    assert.doesNotMatch(node.described.en, HAN, field)
  }
})

test('轮末：临时标题的会话又发过消息时用最近对话补一次；手动改过的标题不碰；refreshEveryPrompts 到了才带上下文重算；子智能体不管', async () => {
  const host = createHost()
  row.apply(host.ctx, config({ refreshEveryPrompts: 2 }))
  await host.ready()
  const fallback = sessionOf('fallback', [human(1, '第一条'), human(2, '第二条')], { title: { title: '第一条', messageSeqs: [1], source: { kind: 'fallback' } } })
  host.emit(fallback, turnEnd(3))
  await settle()
  host.emit(fallback, turnEnd(4))
  await settle()
  assert.deepEqual(host.refreshes, [], '补救每次启动只做一次')
  assert.match(host.requests[0].messages[0].content[0].text, /recent_conversation/, '补救使用最新上下文更新标题')

  const renamed = sessionOf('renamed', [human(1, 'a'), human(2, 'b'), human(3, 'c')], { title: { title: '我起的', messageSeqs: [], source: { kind: 'user' } } })
  host.emit(renamed, turnEnd(4))
  const fresh = sessionOf('fresh', [human(1, 'a'), human(2, 'b')], { title: { title: '模型起的', messageSeqs: [1], source: { kind: 'provider' } } })
  host.emit(fresh, turnEnd(3))
  const subagent = sessionOf('child', [human(1, 'a'), human(2, 'b'), human(3, 'c')], { title: { title: '模型起的', messageSeqs: [1], source: { kind: 'provider' } }, header: { origin: 'subagent' } })
  host.emit(subagent, turnEnd(4))
  await settle()
  assert.deepEqual(host.refreshes, [], '手动标题、还没到间隔的、子智能体都不重算')

  const due = sessionOf('due', [human(1, 'a'), assistant(2, 'x'), human(3, 'b'), human(4, 'c')], { title: { title: '模型起的', messageSeqs: [1], source: { kind: 'provider' } } })
  host.emit(due, turnEnd(5))
  await settle()
  assert.deepEqual(host.refreshes, [])
  assert.equal(host.requests.length, 2)
  assert.match(host.requests.at(-1).messages[0].content[0].text, /recent_conversation/, '到了间隔就带上下文重算')
  await host.ctx.disposeAll()
})

test('撤下这一行：/retitle 和轮末监听都撤下', async () => {
  const host = createHost({ official: true })
  const official = host.providers[0]
  row.apply(host.ctx, config())
  await host.ready()
  assert.deepEqual(host.providers, [official])
  await host.ctx.disposeAll()
  assert.deepEqual(host.providers, [official])
  assert.equal(host.commands.has('retitle'), false)
  assert.equal(host.listeners.size, 0)
})

test('临时标题重算只用指定模型，官方失败不妨碍新标题，迟到的首条起名不能覆盖它', async t => {
  const host = createHost({ official: true, failRefresh: new Error('official offline') })
  row.apply(host.ctx, config({ provider: 'aux', model: 'title' }))
  t.after(() => host.ctx.disposeAll())
  const official = host.providers[0].id
  const session = sessionOf('initial', [human(1, '开头'), assistant(2, '后续'),
    { type: 'session/title-llm-request', seq: 3, data: { titleProvider: official, messageSeqs: [1] } }], {
    title: { title: '开头', messageSeqs: [1], source: { kind: 'fallback' }, eventSeq: 2 },
  })
  const result = await host.commands.get('retitle').handler({ rawInput: '', signal: new AbortController().signal, agent: { session } })
  assert.equal(result.kind, 'success')
  assert.deepEqual(host.refreshes, [])
  assert.deepEqual(host.requests.map(req => [req.provider, req.model]), [['aux', 'title']])
  const newer = session.title
  const arrive = () => {
    session.append('session/title', { title: '迟到', messageSeqs: [1], source: { kind: 'provider', provider: official } })
    const append = session.append
    session.append = () => assert.fail('session/event 发布中不能追加事件')
    try { host.emit(session, session.events.at(-1)) } finally { session.append = append }
  }
  arrive()
  await settle()
  assert.equal(session.title.title, newer.title)
  assert.equal(session.title.source.provider, PROVIDER_ID)
  assert.equal(host.requests.length, 1)
  host.emit(session, { type: 'session/title-llm-request', data: { titleProvider: official } })
  arrive()
  await settle()
  assert.equal(session.title.title, '迟到')
})

test('并发更新期间发生人工改名时不覆盖人工标题', async t => {
  let release
  const host = createHost({ official: true, answer: '自动标题' })
  host.ctx.llm.stream = async function* (options) {
    host.requests.push(options)
    await new Promise(resolve => { release = resolve })
    yield { type: 'text', text: '自动标题' }
  }
  const session = sessionOf('manual-race', [human(1, '开头'), assistant(2, '最近')], {
    title: { title: '旧标题', messageSeqs: [1], source: { kind: 'provider', provider: 'official' }, eventSeq: 4 },
  })
  row.apply(host.ctx, config())
  await host.ready()
  const command = host.commands.get('retitle')
  const updating = command.handler({ rawInput: '', signal: new AbortController().signal, agent: { session } })
  while (!release) await settle()
  session.append('session/title', { title: '人工标题', messageSeqs: [], source: { kind: 'user' } })
  release()
  const result = await updating
  assert.equal(result.kind, 'error')
  assert.equal(session.title.title, '人工标题')
  assert.equal(session.appended.filter(event => event.type === 'session/title').length, 1)
  await host.ctx.disposeAll()
})

test('生成期间对话继续变化时丢弃旧标题', async t => {
  let release
  const host = createHost({ official: true })
  host.ctx.llm.stream = async function* (options) {
    host.requests.push(options)
    await new Promise(resolve => { release = resolve })
    yield { type: 'text', text: '旧对话标题' }
  }
  const session = sessionOf('conversation-race', [human(1, '开头'), assistant(2, '第一阶段')], {
    title: { title: '现有标题', messageSeqs: [1], eventSeq: 4, source: { kind: 'provider', provider: 'official' } },
  })
  row.apply(host.ctx, config())
  await host.ready()
  const updating = host.commands.get('retitle').handler({ rawInput: '', signal: new AbortController().signal, agent: { session } })
  while (!release) await settle()
  session.events.push(human(5, '第二阶段'), assistant(6, '第二阶段回复'))
  release()
  const result = await updating
  assert.equal(result.kind, 'error')
  assert.equal(session.title.title, '现有标题')
  assert.equal(session.appended.filter(event => event.type === 'session/title').length, 0)
  await host.ctx.disposeAll()
})

test('新一次重算取消同一会话的旧请求，只提交最新标题', async t => {
  let releaseFirst
  let requestCount = 0
  const host = createHost({ official: true })
  host.ctx.llm.stream = async function* (options) {
    requestCount += 1
    host.requests.push(options)
    if (requestCount === 1) {
      await new Promise((resolve, reject) => {
        releaseFirst = resolve
        options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
      })
      yield { type: 'text', text: '旧标题' }
      return
    }
    yield { type: 'text', text: '新标题' }
  }
  const session = sessionOf('superseded', [human(1, '开头'), assistant(2, '最近')], {
    title: { title: '现有标题', messageSeqs: [1], eventSeq: 4, source: { kind: 'provider', provider: 'official' } },
  })
  row.apply(host.ctx, config())
  await host.ready()
  const command = host.commands.get('retitle')
  const oldRequest = command.handler({ rawInput: '', signal: new AbortController().signal, agent: { session } })
  while (!releaseFirst) await settle()
  const newRequest = command.handler({ rawInput: '', signal: new AbortController().signal, agent: { session } })
  const [oldResult, newResult] = await Promise.all([oldRequest, newRequest])
  assert.equal(oldResult.kind, 'error')
  assert.equal(newResult.kind, 'success')
  assert.equal(session.title.title, '新标题')
  assert.equal(session.appended.filter(event => event.type === 'session/title').length, 1)
  releaseFirst?.()
  await host.ctx.disposeAll()
})

test('尾部只有助手消息时成功刷新仍推进计数', async t => {
  const host = createHost()
  row.apply(host.ctx, config({ tailMessages: 1, refreshEveryPrompts: 2 }))
  t.after(() => host.ctx.disposeAll())
  await host.ready()
  const session = sessionOf('timed', [], { title: { title: '模型起的', messageSeqs: [1], source: { kind: 'provider' } } })
  const times = []
  for (let i = 1; i <= 6; i++) {
    session.events.push(human(i * 2 - 1, '问'), assistant(i * 2, '答'))
    host.emit(session, turnEnd(i * 2 + 1))
    await settle()
    if (host.requests.length > times.length) times.push(i)
    assert.deepEqual(session.title.messageSeqs, [1])
  }
  assert.deepEqual(times, [3, 5])
})

test('首条起名准备模型较慢，在工作台写完标题后才记录请求时仍保留重算结果', async t => {
  const host = createHost({ official: true })
  row.apply(host.ctx, config({ provider: 'aux', model: 'title' }))
  t.after(() => host.ctx.disposeAll())
  const session = sessionOf('preparing', [human(1, '开头'), assistant(2, '后续')], {
    title: { title: '开头', messageSeqs: [1], source: { kind: 'fallback' }, eventSeq: 3 },
  })
  session.firstLifecycleSeq = 0
  const run = await host.commands.get('retitle').handler({ rawInput: '', signal: new AbortController().signal, agent: { session } })
  assert.equal(run.kind, 'success')
  const provider = host.providers[0].id
  host.emit(session, { type: 'session/title-llm-request', data: { titleProvider: provider, messageSeqs: [1] } })
  session.append('session/title', { title: '首条', messageSeqs: [1], source: { kind: 'provider', provider } })
  host.emit(session, session.events.at(-1))
  await settle()
  assert.equal(session.title.source.provider, PROVIDER_ID)
  assert.equal(host.requests.length, 1)
})
