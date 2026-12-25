import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/approval-rules.js'
import { parseApprovalRulesConfig } from '../lib/approval-rules-state.js'
import { createApprovalRuleStore } from '../lib/approval-rules-store.js'
import { createExecutableInspector } from '../lib/approval-rules-executable.js'

const prefix = '/api/dsh-workbench.approval-rules.'

// 只替代 Cordis 的事件和路由分发。请求、响应、规则核验、持久化与重读使用实际实现。
async function host(t, registry = {}) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'approval-routes-')))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  const events = new Map(), routes = new Map(), cleanup = []
  let started, prompt
  t.after(async () => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    for (const stop of cleanup.reverse()) await stop?.()
  })
  class LocalBashExecutor {
    resolve(input) { return { ...input, stdoutMaxBytes: 100 } }
    spawnSpec(input, argv) { return { argv, cwd: input.workdir, env: { PATH: '/bin:/usr/bin' } } }
  }
  const agent = { id: 's', session: { id: 's', header: { cwd: dir } } }
  const ctx = {
    fiber: { entry: { parent: { ctx: { effect: start => cleanup.push(start()) } } } },
    inject(_deps, install) { started = install(ctx) },
    effect(start) { cleanup.push(start()) },
    on(name, fn) { events.set(name, fn); return () => events.delete(name) },
    emit(name, ...args) { events.get(name)?.(...args) },
    agents: { list: () => [agent], get: id => id === agent.id ? agent : undefined },
    agentPresets: { presetForSession: () => null, serviceFor: () => undefined, ...registry },
    workingDirectory: { get: () => dir },
    approval: { overrideOf: () => undefined, config: { policy: 'ask' } },
    sandboxPolicy: { resolve: () => ({ mode: 'read-only', workspaceRoot: dir }) },
    shell: new LocalBashExecutor(),
    subprocess: { resolveExecutable: async cmd => cmd === 'bash' ? '/bin/bash' : cmd },
    sessionPersistence: { stat: async () => ({}) },
    connection: { fetch: { register(route) {
      routes.set(route.path, route)
      return () => routes.delete(route.path)
    } } },
    systemPrompt: { section(definition) { prompt = definition; return () => {} } },
  }
  agent.ctx = ctx
  apply(ctx, { executableRoots: ['/bin'], maxNoteChars: 8 })
  await started
  async function request(action, body, status = 200, contentType = 'application/json') {
    const method = body === undefined ? 'GET' : 'POST'
    const path = prefix + action
    const route = routes.get(path.split('?')[0])
    assert.ok(route?.methods.includes(method), method + ' ' + path)
    assert.equal(route.requestBody, 'buffered')
    const response = await route.fetch(new Request('http://localhost' + path, {
      method, headers: { 'content-type': contentType },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }))
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const value = await response.json()
    assert.equal(response.status, status, action + ' ' + JSON.stringify(value))
    return value
  }
  const emit = (type, data) => events.get('session/event')(agent.session, { type, data })
  const ask = async (callId, next, { reason = 'manual', command = '/bin/echo hello', sandboxPermissions } = {}) => {
    const args = { command, description: 'example', ...(sandboxPermissions === undefined ? {} : { sandbox_permissions: sandboxPermissions }) }
    const exec = { agent, callId, name: 'bash', arguments: args, signal: new AbortController().signal, token: Symbol() }
    emit('tool/call', { callId, name: exec.name, arguments: JSON.stringify(args) })
    const gate = { kind: 'ask', reason }
    let reviews = 0
    const result = await events.get('tools/pre-execute')(exec, () => { reviews++; return gate })
    assert.equal(reviews, 1)
    assert.equal(result, gate)
    const id = 'approval-' + callId
    emit('approval/asked', { id, toolName: exec.name, callId, reason })
    const outcome = await events.get('approval/request')({ agent, callId, toolName: exec.name, reason, signal: exec.signal }, next)
    emit('approval/decided', { id, outcome })
    const post = await events.get('tools/post-execute')(exec, { isError: outcome === 'rejected' }, () => ({ kind: 'accept' }))
    emit('tool/result', { message: { source: { callId } } })
    return { outcome, post }
  }
  return { ask, request, prompt, ctx, agent, routes, dir }
}

test('启动时预设行已停用，权限台仍能为新会话选择标准模式', async t => {
  const { ctx } = await host(t, {
    defaultId: 'dsh-workbench-full',
    async resolve(id = this.defaultId) {
      if (id === 'standard') return { id }
      throw Object.assign(new Error(id), { code: 'agent-preset/not-found', details: { agentPreset: id } })
    },
  })
  assert.equal((await ctx.agentPresets.resolve()).id, 'standard')
  assert.equal(ctx.agentPresets.defaultId, 'dsh-workbench-full')
})

test('插件页保存共用的预设排除名单，当前会话立即按新名单判断，清空后不再排除', async t => {
  const { ctx, dir, ask, request } = await host(t)
  const file = join(dir, 'dsh-workbench', 'guard-presets.json')
  const defaults = { excludedPresets: ['whale', 'whale-*'] }
  assert.deepEqual(await request('presets'), defaults)
  await assert.rejects(readFile(file), { code: 'ENOENT' })
  let call = 0
  async function check(preset, excluded) {
    ctx.agentPresets.presetForSession = () => preset
    const callId = 'preset-' + ++call
    const { outcome } = await ask(callId, async () => {
      const card = await request('card?sessionId=s&callId=' + callId, undefined, excluded ? 409 : 200)
      if (excluded) assert.equal(card.error.code, 'request-ended')
      else assert.equal(card.sessionAllow.eligible, true)
      return 'rejected'
    })
    assert.equal(outcome, 'rejected')
  }
  await check('whale', true)
  await check('whale-extra', true)
  await check('whalebone', false)
  const custom = { excludedPresets: ['demo', 'team-*'] }
  assert.deepEqual(await request('presets', custom), custom)
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), custom)
  await check('demo', true)
  await check('team-a', true)
  await check('demo-a', false)
  await check('whale-extra', false)
  for (const excludedPresets of [['*'], ['a*b'], [''], [false], 'whale', ['a'.repeat(129)]]) {
    assert.equal((await request('presets', { excludedPresets }, 400)).error.code, 'invalid-input')
  }
  assert.deepEqual(await request('presets'), custom)
  await request('presets', { excludedPresets: [] })
  await check('team-a', false)
  await check('whale', false)
  await check('whale-dream', false)
})

test('旧的破坏性规则逐次询问，查看时不修改文件，仍可停用和移除，普通规则照常生效', async t => {
  const { ask, request, ctx, agent, dir } = await host(t)
  const file = join(dir, 'dsh-workbench', 'approval-rules.json')
  const config = parseApprovalRulesConfig({ executableRoots: ['/bin'] })
  const legacy = createApprovalRuleStore(file, config)
  const inspector = createExecutableInspector(config)
  const commands = ['/bin/rm fixture', '/bin/echo hello']
  // 只核对程序身份并构造旧文件。两条命令都不执行。
  for (const [revision, command] of commands.entries()) {
    const candidate = await inspector.inspect(ctx, { agent }, { command, description: 'example' }, new AbortController().signal)
    await legacy.create(revision, candidate, [])
  }
  await legacy.dispose()
  const original = await readFile(file, 'utf8')
  for (const callId of ['first', 'again']) {
    const response = await ask(callId, async () => {
      const card = await request('card?sessionId=s&callId=' + callId)
      assert.equal(card.sessionAllow.reason, 'destructive')
      return 'rejected'
    }, { command: commands[0] })
    assert.equal(response.outcome, 'rejected')
  }
  assert.equal((await ask('ordinary', () => 'rejected')).outcome, 'allowed-once')
  const { revision, rules, matches } = await request('list')
  assert.equal(matches, 1)
  assert.equal(rules[0].blockedReason, 'destructive')
  assert.equal(rules[1].blockedReason, undefined)
  assert.equal(await readFile(file, 'utf8'), original)
  const id = rules[0].id
  const disabled = await request('change', { id, revision, action: 'disable' })
  assert.equal(disabled.rules[0].enabled, false)
  assert.equal(disabled.rules[0].blockedReason, 'destructive')
  assert.ok(!(await readFile(file, 'utf8')).includes('blockedReason'))
  const remaining = await request('change', { id, revision: disabled.revision, action: 'remove' })
  assert.deepEqual(remaining.rules, [rules[1]])
})

test('放宽权限时能登记的会话许可不能转存，附加的普通人工询问可以转存', async t => {
  const { ask, request } = await host(t)
  for (const [callId, options] of [
    ['sandbox', { sandboxPermissions: 'workspace-write' }],
    ['manual', { command: '/bin/echo ordinary' }],
  ]) {
    await ask(callId, async () => {
      const card = await request('card?sessionId=s&callId=' + callId)
      assert.equal(card.sessionAllow.eligible, true)
      await request('intent', { sessionId: 's', callId, approvalId: card.approvalId, intentSeq: 1, allowSession: true })
      return 'allowed-once'
    }, options)
  }
  const { entries, revision, ruleRevision } = await request('sessions')
  const elevated = entries.find(entry => entry.scope.sandboxPermissions)
  assert.equal(elevated.proposal, null)
  const body = { sessionId: 's', revision, ruleRevision, options: [] }
  assert.equal((await request('promote', { ...body, id: elevated.id }, 400)).error.code, 'unsupported-call')
  const manual = entries.find(entry => entry.proposal)
  assert.equal(manual.proposal.command, '/bin/echo ordinary')
  assert.equal((await request('promote', { ...body, id: manual.id })).saved, true)
})

test('提权请求只允许 Git/GitHub 安全清单命令登记会话许可', async t => {
  const { ask, request, ctx } = await host(t)
  ctx.sandboxPolicy.resolve = () => ({ mode: 'danger-full-access' })
  ctx.get = key => key === 'permissionPresets' ? { current: () => 'auto' } : undefined
  let humanRequests = 0

  const result = await ask('wrapped-test', async ids => {
    humanRequests += 1
    const card = await request('card?sessionId=s&callId=wrapped-test')
    assert.equal(card.sessionAllow.eligible, false)
    assert.equal(card.sessionAllow.reason, 'elevated-command')
    const denied = await request('intent', {
      sessionId: 's', callId: 'wrapped-test', approvalId: card.approvalId,
      intentSeq: 1, allowSession: true,
    }, 400)
    assert.equal(denied.error.code, 'elevated-command')
    return 'rejected'
  }, { command: 'env npm test', sandboxPermissions: 'danger-full-access' })

  assert.equal(result.outcome, 'rejected')
  assert.equal(humanRequests, 1)
})

test('卡片登记不直接答复；官方决定后返回用户消息，列表可转换、撤销，永久规则优先', async t => {
  const { ask, request } = await host(t)
  const query = '?sessionId=s&callId=a'
  const { outcome, post } = await ask('a', async () => {
    const card = await request('card' + query)
    assert.equal(card.command, '/bin/echo hello')
    assert.equal(card.maxNoteChars, 8)
    assert.equal(card.sessionAllow.scope.target.kind, 'exact')
    const intent = { sessionId: 's', callId: 'a', approvalId: card.approvalId, intentSeq: 1, allowSession: true, note: '  hi ' }
    assert.equal((await request('intent', { ...intent, approvalId: 'old' }, 409)).error.code, 'request-changed')
    assert.equal((await request('intent', { ...intent, note: '123456789' }, 400)).error.code, 'note-limit')
    assert.deepEqual(await request('intent', { ...intent, intentSeq: 2 }), { registered: true })
    assert.deepEqual((await request('sessions')).entries, [])
    return 'allowed-once'
  })
  assert.equal(outcome, 'allowed-once')
  assert.equal(post.additionalContexts[0].content[0].text, '  hi ')
  assert.equal((await request('card' + query, undefined, 409)).error.code, 'request-ended')
  assert.equal((await ask('b', () => 'rejected')).outcome, 'allowed-once')
  const { revision, entries, ruleRevision } = await request('sessions?sessionId=s')
  assert.equal(entries.length, 1)
  const target = { sessionId: 's', id: entries[0].id, revision }
  assert.deepEqual(await request('promote', { ...target, ruleRevision, options: [] }), { saved: true, ruleRevision: 1 })
  assert.equal((await request('forget', target)).removed, true)
  assert.equal((await request('forget', target, 409)).error.code, 'state-changed')
  assert.deepEqual((await request('sessions')).entries, [])
  assert.equal((await ask('c', () => 'rejected')).outcome, 'allowed-once')
  const state = await request('list')
  assert.equal(state.matches, 1)
  const disabled = await request('change', { id: state.rules[0].id, revision: state.revision, action: 'disable' })
  assert.equal(disabled.rules[0].enabled, false)
  assert.equal((await ask('d', () => 'rejected')).outcome, 'rejected')
})

test('登记成功但页面没有收到响应，重读卡后改选允许一次，不保存许可或旧说明', async t => {
  const { ask, request } = await host(t)
  const query = 'card?sessionId=s&callId=retry'
  const { outcome, post } = await ask('retry', async () => {
    const card = await request(query)
    assert.equal(card.intentRegistered, false)
    assert.equal(card.intentSeq, 0)
    const first = {
      sessionId: 's', callId: 'retry', approvalId: card.approvalId,
      intentSeq: 1, allowSession: true, note: 'old',
    }
    // 不使用第一次登记的回包，模拟重挂载后只知道重新读取的卡片。
    await request('intent', first)
    const reloaded = await request(query)
    assert.equal(reloaded.intentRegistered, true)
    assert.equal(reloaded.intentSeq, 1)
    assert.equal(reloaded.approvalId, card.approvalId)
    assert.equal('note' in reloaded, false)
    const override = { ...first, intentSeq: reloaded.intentSeq + 1, allowSession: false, note: '' }
    assert.deepEqual(await request('intent', override), { registered: true })
    for (const intentSeq of [1, 2]) {
      const error = await request('intent', { ...first, intentSeq }, 409)
      assert.equal(error.error.code, 'request-changed')
    }
    assert.equal((await request(query)).intentSeq, 2)
    return 'allowed-once'
  })
  assert.equal(outcome, 'allowed-once')
  assert.deepEqual(post, { kind: 'accept' })
  assert.deepEqual((await request('sessions')).entries, [])
})

test('意图登记拒绝缺失、非正整数或不安全的序号', async t => {
  const { ask, request } = await host(t)
  await ask('seq', async () => {
    const query = 'card?sessionId=s&callId=seq'
    const { approvalId } = await request(query)
    for (const intentSeq of [undefined, null, 0, -1, 1.5, '1', true, Number.MAX_SAFE_INTEGER + 1]) {
      const body = { sessionId: 's', callId: 'seq', approvalId, intentSeq, allowSession: true }
      assert.equal((await request('intent', body, 400)).error.code, 'invalid-input')
    }
    assert.equal((await request(query)).intentRegistered, false)
    return 'rejected'
  })
})

test('设置与提示词联动；关闭时无额外正文、无说明时原样交给官方；旧卡入口已移除', async t => {
  const { ask, request, prompt, routes } = await host(t)
  for (const action of ['pending', 'create']) assert.equal(routes.has(prefix + action), false, action)
  assert.deepEqual(await request('explanation'), { level: 'off', locale: 'zh' })
  assert.equal(prompt.text({}), '')
  await request('explanation', { level: 'detailed', locale: 'en' })
  assert.match(prompt.text({}), /If rejected:/)
  const result = await ask('old', async () => {
    assert.equal((await request('card?sessionId=s&callId=old')).level, 'detailed')
    return 'allowed-once'
  })
  assert.deepEqual(result.post, { kind: 'accept' })
  await request('explanation', { level: 'off' })
  assert.equal(prompt.text({}), '')
  const missing = await ask(undefined, () => 'rejected')
  assert.equal(missing.outcome, 'rejected')
})

test('请求拒绝未知字段、错类型、重复参数、非 JSON 和缺失的审批编号', async t => {
  const { request } = await host(t)
  const ids = { sessionId: 's', callId: 'c', intentSeq: 1 }
  for (const [path, body, type] of [
    ['card?sessionId=s&callId=c&callId=x'], ['card?sessionId=s'], ['sessions?sessionId='], ['list?extra=1'],
    ['intent', { ...ids, allowSession: true }], ['intent', { ...ids, approvalId: 'a', allowSession: 1 }],
    ['intent', { ...ids, approvalId: 'a', allowSession: false, command: 'git status' }],
    ['explanation', { level: 'brief' }, 'text/plain'], ['explanation', '{bad'], ['explanation', { level: 'no' }],
    ['explanation', { level: 'brief', locale: 'bad' }], ['forget', { id: 'x', sessionId: 's', revision: -1 }],
    ['promote', { sessionId: 's', id: 'x', revision: 1, ruleRevision: 1, options: 'all' }],
    ['change', []], ['change', { id: 'a', revision: null, action: 'remove' }],
  ]) {
    assert.equal((await request(path, body, 400, type)).error.code, 'invalid-input', path)
  }
})

test('官方 auto 的 review-denied 始终进人工，已有会话许可和重复请求都不能代答', async t => {
  const { ask, request, ctx, agent } = await host(t)
  let preset = 'auto'
  ctx.get = key => key === 'permissionPresets' ? { current: () => preset } : undefined
  ctx.sandboxPolicy.resolve = () => ({ mode: 'danger-full-access' })
  const command = 'gh pr list'
  const review = { reason: 'Auto review denied tool "bash": review', command }
  const seeded = await ask('seed', async () => {
    const card = await request('card?sessionId=s&callId=seed')
    assert.equal(card.sessionAllow.eligible, true)
    await request('intent', { sessionId: 's', callId: 'seed', approvalId: card.approvalId, intentSeq: 1, allowSession: true })
    return 'allowed-once'
  }, { command })
  assert.equal(seeded.outcome, 'allowed-once')

  let humanRequests = 0
  for (const callId of ['review-first', 'review-again']) {
    const result = await ask(callId, async () => {
      humanRequests += 1
      const card = await request(`card?sessionId=s&callId=${callId}`)
      assert.equal(card.sessionAllow.eligible, false)
      assert.equal(card.sessionAllow.reason, 'review-denied')
      const attempt = await request('intent', {
        sessionId: 's', callId, approvalId: card.approvalId, intentSeq: 1, allowSession: true,
      }, 400)
      assert.equal(attempt.error.code, 'review-denied')
      return 'rejected'
    }, { ...review, command })
    assert.equal(result.outcome, 'rejected', callId)
  }
  assert.equal(humanRequests, 2)

  const { formatGuardPrompt } = await import('../lib/workspace-guard-copy.js')
  const guard = formatGuardPrompt({ kind: 'dsh-data', folder: 'sessions' })
  assert.equal((await ask('guard', () => 'rejected', { command, ...review, reason: guard.reason })).outcome, 'rejected')
  preset = 'danger-full-access'
  assert.equal((await ask('full', () => 'rejected', { ...review, command })).outcome, 'rejected')
  preset = 'auto'
  agent.session.header.origin = 'subagent'
  assert.equal((await ask('sub', () => 'rejected', { ...review, command })).outcome, 'rejected')
  delete agent.session.header.origin
  ctx.approval.config.policy = 'never'
  assert.equal((await ask('never', () => 'rejected', { command })).outcome, 'rejected')
  ctx.approval.overrideOf = () => 'ask'
  assert.equal((await ask('override', () => 'rejected', { command })).outcome, 'allowed-once')
})
