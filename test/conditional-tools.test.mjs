import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registerHooks } from 'node:module'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { hideUnavailablePtcBindingPrompts } from '../lib/preset-prompt-tools.js'
import { parseToolSdkBindings } from '../lib/tool-sdk-bindings.js'
import { loadUpstreamTools, ptcSdkRecordings, upstreamRecording, upstreamToolsSkipReason } from './helpers/upstream-tools.mjs'
import { tempDir } from './helpers/temp-dir.mjs'

test.beforeEach(async t => {
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = await tempDir('conditional-tools-')
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  })
})

class AgentToolRegistry {
  constructor() {
    this.tools = new Map()
    this.agents = new WeakMap()
  }

  register(tool) {
    this.tools.set(tool.name, tool)
    return () => this.tools.delete(tool.name)
  }

  set(agent, names) {
    assert(names.every(name => this.tools.has(name)), 'AgentToolRegistry only accepts registered names')
    this.agents.set(agent, new Set(names))
  }

  getAll(agent) {
    const names = this.agents.get(agent)
    return names ? [...names].map(name => this.tools.get(name)) : []
  }
}

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@deepseek-ai/dsh-tools') {
      return { url: 'data:text/javascript,export const defineTool = definition => definition', format: 'module', shortCircuit: true }
    }
    if (specifier === '@deepseek-ai/dsh-tools/pipeline') {
      const source = `export class AgentToolRegistry {
        constructor() { this.tools = new Map(); this.agents = new WeakMap() }
        register(tool) { this.tools.set(tool.name, tool); return () => this.tools.delete(tool.name) }
        set(agent, names) { this.agents.set(agent, new Set(names)) }
        getAll(agent) { const names = this.agents.get(agent); return names ? [...names].map(name => this.tools.get(name)) : [] }
      }`
      return { url: 'data:text/javascript,' + encodeURIComponent(source), format: 'module', shortCircuit: true }
    }
    return next(specifier, context)
  },
})
let applyTasks, applyMemory, tasksInject
try {
  ;({ apply: applyTasks, inject: tasksInject } = await import('../lib/tasks.js'))
  ;({ apply: applyMemory } = await import('../lib/memory.js'))
} finally {
  hooks.deregister()
}

function agent(id, header = {}) {
  return { id, session: { id, header: { cwd: '/project', agentPreset: 'dsh-workbench-coding', ...header } }, ctx: { tools: {} } }
}

function host(initialAgents) {
  const globalTools = new Map()
  const registries = []
  const listeners = new Map()
  const cleanups = []
  const sections = []
  const restrictions = new WeakMap()
  for (const subject of initialAgents) {
    subject.ctx.tools.restrict = filter => {
      const previous = restrictions.get(subject) ?? { allow: undefined, deny: new Set() }
      const allow = filter.allow === undefined ? previous.allow : new Set(filter.allow)
      const deny = new Set([...previous.deny, ...filter.deny ?? []])
      restrictions.set(subject, { allow, deny })
      return () => restrictions.delete(subject)
    }
  }
  const visibleRegistrations = subject => {
    const all = [...globalTools.values(), ...registries.flatMap(registry => registry.getAll(subject))]
    const restriction = subject && restrictions.get(subject)
    return restriction
      ? all.filter(tool => !restriction.deny.has(tool.name) && (!restriction.allow || restriction.allow.has(tool.name)))
      : all
  }
  const ctx = {
    agents: { list: () => [...initialAgents], get: id => initialAgents.find(subject => subject.id === id) },
    sessionProjections: { register() {} },
    workingDirectory: { get: session => session.header.cwd },
    get(name) {
      return name === 'agentPresets' ? { presetForSession: session => session.header.agentPreset } : undefined
    },
    tools: {
      register(tool) {
        globalTools.set(tool.name, tool)
        return () => globalTools.delete(tool.name)
      },
      include(registry) {
        registries.push(registry)
        return () => registries.splice(registries.indexOf(registry), 1)
      },
      getAll(subject) {
        const visible = visibleRegistrations(subject)
        return subject?.session.header.agentPreset === 'ptc' ? [{ name: 'run_code' }] : visible
      },
    },
    systemPrompt: { section(section) { sections.push(section); return () => {} } },
    effect(register) {
      const cleanup = register()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return cleanup
    },
    on(name, listener) {
      const entries = listeners.get(name) ?? []
      entries.push(listener)
      listeners.set(name, entries)
      return () => entries.splice(entries.indexOf(listener), 1)
    },
  }
  return {
    ctx,
    sections,
    toolsFor: subject => ctx.tools.getAll(subject),
    promptFor: async subject => {
      const toolStep = { agent: subject, declarations: ctx.tools.getAll(subject) }
      let assembly = { sections: sections.map(section => ({
        ...section,
        text: typeof section.text === 'function' ? section.text({ scope: subject, toolStep }) : section.text,
      })) }
      if (subject.session.header.agentPreset === 'ptc') {
        const bindings = visibleRegistrations(subject).map(tool => `  ${tool.name}: unknown;`).join('\n')
        assembly.sections.push({ name: 'tools:sdk', text: `interface ToolArgsMap {\n${bindings}\n}` })
      }
      const handlers = listeners.get('system-prompt/assemble') ?? []
      const run = async index => index === handlers.length ? assembly : handlers[index](assembly, { scope: subject, toolStep }, async () => run(index + 1))
      assembly = await run(0)
      return assembly.sections.map(section => section.text).filter(Boolean).join('\n')
    },
    emit(name, value) { for (const listener of listeners.get(name) ?? []) listener(value) },
    emitSessionEvent(session, event) {
      for (const listener of listeners.get('session/event') ?? []) listener(session, event)
    },
    async preStep(subject) {
      let nextCalls = 0
      const next = async () => { nextCalls++; return 'continue' }
      for (const listener of listeners.get('agent/pre-step') ?? []) await listener({ agent: subject }, next)
      return nextCalls
    },
    async dispose() { for (const cleanup of cleanups.reverse()) await cleanup() },
  }
}

test('会话列表摘要不携带收尾记录，打开会话仍能读取完整视图', async () => {
  const testHost = host([])
  let projection
  testHost.ctx.sessionProjections.register = def => { projection = def }
  await applyTasks(testHost.ctx)
  assert.equal(projection.wire.summary, false)
  const state = { entries: [{ turn: 1, recap: '总结' }], buttonsLive: false }
  assert.deepEqual(projection.wire.view({ ...state, currentTurn: 2 }), state)
  await testHost.dispose()
})

test('tasks keeps wrap_up off subagents; a side conversation keeps the same tools and guidance as its source', async () => {
  assert.ok(tasksInject.includes('systemPrompt'))
  const root = agent('root')
  const child = agent('child', { origin: 'subagent', parentSession: 'root' })
  const testHost = host([root, child])
  await applyTasks(testHost.ctx)
  assert.deepEqual(testHost.toolsFor(root).map(tool => tool.name), ['wrap_up'])
  assert.deepEqual(testHost.toolsFor(child).map(tool => tool.name), [])
  assert.match(await testHost.promptFor(root), /多步任务先用 todo_write/)
  // 侧边对话继承主对话的前缀：少一个工具，模型服务的前缀缓存就全部作废。
  const side = agent('side', { origin: 'side', parentSession: 'root' })
  testHost.emit('agent/created', { agent: side })
  assert.deepEqual(testHost.toolsFor(side).map(tool => tool.name), ['wrap_up'])
  assert.equal(await testHost.promptFor(side), await testHost.promptFor(root))
  const laterChild = agent('later-child', { origin: 'subagent', parentSession: 'root' })
  testHost.emit('agent/created', { agent: laterChild })
  assert.deepEqual(testHost.toolsFor(laterChild).map(tool => tool.name), [])
  const laterRoot = agent('later-root')
  testHost.emit('agent/created', { agent: laterRoot })
  assert.deepEqual(testHost.toolsFor(laterRoot).map(tool => tool.name), ['wrap_up'])
  await testHost.dispose()
})

test('wrap_up 工具行的标题跟随界面语言', async () => {
  const root = agent('root')
  const testHost = host([root])
  const get = testHost.ctx.get
  let preference = 'en-US'
  testHost.ctx.get = name => name === 'loader'
    ? { entries: () => [{ options: { id: 'locale', config: { preference } } }] }
    : get(name)
  await applyTasks(testHost.ctx)
  const [wrapUp] = testHost.toolsFor(root)
  assert.doesNotMatch(wrapUp.presentCall({ recap: 'x' }).title, /\p{Script=Han}/u)
  preference = 'zh-CN'
  assert.match(wrapUp.presentCall({ recap: 'x' }).title, /\p{Script=Han}/u)
  await testHost.dispose()
})

test('记忆行独立读取共享名单，保存后已打开会话的工具和提示词一起更新', async t => {
  const dir = join(process.env.DSH_HOME, 'dsh-workbench')
  await mkdir(dir)
  await writeFile(join(dir, 'guard-presets.json'), JSON.stringify({ excludedPresets: [] }))
  const whale = agent('whale', { agentPreset: 'whale-dream' })
  const demo = agent('demo', { agentPreset: 'demo' })
  const fixture = host([whale, demo])
  t.after(() => fixture.dispose())
  fixture.ctx.emit = fixture.emit
  applyMemory(fixture.ctx, { skipPresets: ['demo'] })
  assert.equal(fixture.toolsFor(whale).length, 2)
  assert.match(await fixture.promptFor(whale), /memory_view/)
  assert.deepEqual(fixture.toolsFor(demo), [])
  const { guardPresetSettings } = await import('../lib/guard-presets.js')
  guardPresetSettings(fixture.ctx, dir).write({ excludedPresets: ['whale-*'] })
  assert.deepEqual(fixture.toolsFor(whale), [])
  assert.equal(await fixture.promptFor(whale), '')
  assert.deepEqual(fixture.toolsFor(demo), [])
})

test('memory tools and guidance follow current session eligibility', async () => {
  assert.ok((await import('../lib/memory.js')).inject.includes('systemPrompt'))
  const root = agent('root')
  const child = agent('child', { origin: 'subagent', parentSession: 'root' })
  const whale = agent('whale', { agentPreset: 'whale-dream' })
  const testHost = host([root, child, whale])
  applyMemory(testHost.ctx)
  assert.deepEqual(testHost.toolsFor(root).map(tool => tool.name).sort(), ['memory_view', 'memory_write'])
  assert.deepEqual(testHost.toolsFor(child).map(tool => tool.name), [])
  assert.deepEqual(testHost.toolsFor(whale).map(tool => tool.name), [])
  assert.match(await testHost.promptFor(root), /开始项目工作时先用 memory_view/)
  assert.equal(await testHost.promptFor(child), '')
  assert.doesNotMatch(await testHost.promptFor(whale), /开始项目工作时先用 memory_view/)

  root.session.header.cwd = ''
  assert.equal(await testHost.preStep(root), 1)
  assert.deepEqual(testHost.toolsFor(root).map(tool => tool.name), [])
  assert.doesNotMatch(await testHost.promptFor(root), /开始项目工作时先用 memory_view/)
  root.session.header.cwd = '/project'
  await testHost.preStep(root)
  assert.deepEqual(testHost.toolsFor(root).map(tool => tool.name).sort(), ['memory_view', 'memory_write'])
  assert.match(await testHost.promptFor(root), /开始项目工作时先用 memory_view/)
  await testHost.dispose()
})

test('tasks and memory instructions render only while their Agent tools are available', async () => {
  const root = agent('root')
  const child = agent('child', { origin: 'subagent', parentSession: 'root' })
  const whale = agent('whale', { agentPreset: 'whale-dream' })
  const testHost = host([root, child, whale])
  await applyTasks(testHost.ctx)
  applyMemory(testHost.ctx)

  assert.match(await testHost.promptFor(root), /多步任务先用 todo_write/)
  assert.match(await testHost.promptFor(root), /开始项目工作时先用 memory_view/)
  assert.equal(await testHost.promptFor(child), '')
  assert.match(await testHost.promptFor(whale), /多步任务先用 todo_write/)
  assert.doesNotMatch(await testHost.promptFor(whale), /开始项目工作时先用 memory_view/)

  root.session.header.cwd = ''
  await testHost.preStep(root)
  assert.match(await testHost.promptFor(root), /多步任务先用 todo_write/)
  assert.doesNotMatch(await testHost.promptFor(root), /开始项目工作时先用 memory_view/)

  root.session.header.cwd = '/project'
  await testHost.preStep(root)
  assert.match(await testHost.promptFor(root), /开始项目工作时先用 memory_view/)
  await testHost.dispose()
})

test('tasks and memory instructions disappear when an Agent restricts their tools', async () => {
  const root = agent('root')
  const testHost = host([root])
  await applyTasks(testHost.ctx)
  applyMemory(testHost.ctx)

  root.ctx.tools.restrict({ deny: ['wrap_up', 'memory_view', 'memory_write'] })

  assert.deepEqual(testHost.toolsFor(root), [])
  assert.doesNotMatch(await testHost.promptFor(root), /多步任务先用 todo_write/)
  assert.doesNotMatch(await testHost.promptFor(root), /开始项目工作时先用 memory_view/)
  await testHost.dispose()
})

test('tasks and memory instructions remain available for PTC program bindings', async () => {
  const ptc = agent('ptc', { agentPreset: 'ptc' })
  const testHost = host([ptc])
  await applyTasks(testHost.ctx)
  applyMemory(testHost.ctx)

  assert.deepEqual(testHost.toolsFor(ptc).map(tool => tool.name), ['run_code'])
  assert.match(await testHost.promptFor(ptc), /多步任务先用 todo_write/)
  assert.match(await testHost.promptFor(ptc), /开始项目工作时先用 memory_view/)
  ptc.ctx.tools.restrict({ deny: ['wrap_up', 'memory_view', 'memory_write'] })
  const restrictedPrompt = await testHost.promptFor(ptc)
  assert.doesNotMatch(restrictedPrompt, /多步任务先用 todo_write/)
  assert.doesNotMatch(restrictedPrompt, /开始项目工作时先用 memory_view/)
  await testHost.dispose()
})

test('a session-card helper explicitly registers a detached Agent for tasks and memory tools', async () => {
  const root = agent('root')
  const preview = agent('preview')
  const testHost = host([root])
  await applyTasks(testHost.ctx)
  applyMemory(testHost.ctx)

  testHost.emit('agent/created', { agent: preview })

  assert.deepEqual(testHost.toolsFor(preview).map(tool => tool.name).sort(), ['memory_view', 'memory_write', 'wrap_up'])
  assert.match(await testHost.promptFor(preview), /多步任务先用 todo_write/)
  assert.match(await testHost.promptFor(preview), /开始项目工作时先用 memory_view/)
  await testHost.dispose()
})

test('memory tools update before the next ToolStep after preset and workspace changes', () => {
  const root = agent('root')
  const testHost = host([root])
  applyMemory(testHost.ctx)
  assert.deepEqual(testHost.toolsFor(root).map(tool => tool.name).sort(), ['memory_view', 'memory_write'])

  root.session.header.agentPreset = 'whale-dream'
  testHost.emitSessionEvent(root.session, { type: 'agent-preset/selected', data: { agentPreset: 'whale-dream' } })
  assert.deepEqual(testHost.toolsFor(root), [], 'the following step must not capture memory tools in an excluded preset')

  root.session.header.agentPreset = 'dsh-workbench-coding'
  root.session.header.cwd = ''
  testHost.emitSessionEvent(root.session, { type: 'workspace-root/change', data: { cwd: '' } })
  assert.deepEqual(testHost.toolsFor(root), [], 'the following step must not capture memory tools in an ineligible directory')

  root.session.header.cwd = '/project'
  testHost.emitSessionEvent(root.session, { type: 'workspace-root/change', data: { cwd: '/project' } })
  assert.deepEqual(testHost.toolsFor(root).map(tool => tool.name).sort(), ['memory_view', 'memory_write'])
})

for (const { upstreamVersion, cases } of ptcSdkRecordings) {
  test(`${upstreamVersion}: recorded PTC guidance ignores nested parameter names and U+2028 inside SDK string literals`, () => {
    const { sdk, expectedBindings } = cases.find(fixture => fixture.id === 'nested-literal')
    assert.deepEqual(parseToolSdkBindings(sdk), expectedBindings)
    const assembly = { sections: [
      { name: 'workbench:tasks', text: 'tasks instructions' },
      { name: 'workbench:memory', text: 'memory instructions' },
      { name: 'tools:sdk', text: sdk },
    ] }
    const result = hideUnavailablePtcBindingPrompts(assembly, { toolStep: { declarations: [{ name: 'run_code' }] } }, {
      'workbench:tasks': ['wrap_up'], 'workbench:memory': ['memory_view', 'memory_write'],
    })
    assert.equal(result.sections[0].text, '')
    assert.equal(result.sections[1].text, '')
    assert.equal(result.sections[2].text, assembly.sections[2].text)
  })

  test(`${upstreamVersion}: a recorded SDK without tools cannot borrow bindings from other declarations`, () => {
    const { sdk, expectedBindings } = cases.find(fixture => fixture.id === 'empty')
    assert.deepEqual(parseToolSdkBindings(sdk), expectedBindings)
    const assembly = { sections: [
      { name: 'workbench:tasks', text: 'tasks instructions' },
      { name: 'workbench:memory', text: 'memory instructions' },
      { name: 'tools:sdk', text: sdk },
    ] }
    const result = hideUnavailablePtcBindingPrompts(assembly, { toolStep: { declarations: [{ name: 'run_code' }] } }, {
      'workbench:tasks': ['wrap_up'], 'workbench:memory': ['memory_view', 'memory_write'],
    })
    assert.equal(result.sections[0].text, '')
    assert.equal(result.sections[1].text, '')
    assert.equal(result.sections[2].text, assembly.sections[2].text)
  })

  test(`${upstreamVersion}: recorded PTC SDK quoted keys survive hyphens and Unicode literal line separators`, () => {
    const { sdk, expectedBindings } = cases.find(fixture => fixture.id === 'quoted-literals')
    assert.deepEqual(parseToolSdkBindings(sdk), expectedBindings)
    const assembly = { sections: [
      { name: 'workbench:tasks', text: 'tasks guidance' },
      { name: 'workbench:memory', text: 'memory guidance' },
      { name: 'hyphen-guidance', text: 'MCP guidance' },
      { name: 'phantom-guidance', text: 'phantom guidance' },
      { name: 'tools:sdk', text: sdk },
    ] }
    const result = hideUnavailablePtcBindingPrompts(assembly, { toolStep: { declarations: [{ name: 'run_code' }] } }, {
      'workbench:tasks': ['wrap_up'], 'workbench:memory': ['memory_view', 'memory_write'],
      'hyphen-guidance': ['mcp__everything__get-sum', 'mcp__my-server__read_file'],
      'phantom-guidance': ['phantom'],
    })
    assert.deepEqual(result.sections.slice(0, 4).map(section => section.text), ['tasks guidance', 'memory guidance', 'MCP guidance', ''])
    assert.ok(parseToolSdkBindings(sdk).includes('mcp__everything__get-sum'))
    assert.ok(parseToolSdkBindings(sdk).includes('mcp__my-server__read_file'))
  })
}

test('text without a generated signature yields no PTC bindings', () => {
  assert.deepEqual(['', '## Writing code', undefined, null].map(parseToolSdkBindings), [[], [], [], []])
  // 说明里的一行不是签名，不能当成工具。
  assert.deepEqual(parseToolSdkBindings('Call tools.memory_view: (args: x)\n```ts\nconst tools.memory_view: (args: 1)\n```'), [])
})

test('recorded PTC SDK fixtures match the current upstream renderer', { skip: upstreamToolsSkipReason() }, async () => {
  const { renderToolsSdk } = await loadUpstreamTools()
  const recording = upstreamRecording()
  assert.ok(recording, 'No recording for this upstream version. Add one under test/fixtures.')
  for (const fixture of recording.cases) {
    assert.equal(renderToolsSdk(fixture.schemas), fixture.sdk,
      `PTC SDK output changed for ${fixture.id}. Re-record the ${recording.upstreamVersion} file in test/fixtures from the upstream renderer.`)
  }
})

test('explicit unusable upstream paths fail with the expected SDK source path', async t => {
  const previous = process.env.DSH_UPSTREAM_ROOT
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_UPSTREAM_ROOT
    else process.env.DSH_UPSTREAM_ROOT = previous
  })
  const emptyDirectory = await tempDir('dwb-upstream-path-')
  for (const root of [join(emptyDirectory, 'missing-checkout'), emptyDirectory]) {
    process.env.DSH_UPSTREAM_ROOT = root
    assert.equal(upstreamToolsSkipReason(), false, 'an explicitly configured checkout must run its checks')
    const sourcePath = join(root, 'packages/core/tool-registry-ptc/src/ts-types.ts')
    await assert.rejects(loadUpstreamTools(), error =>
      error.message.includes('DSH_UPSTREAM_ROOT') && error.message.includes(sourcePath))
  }
  for (const root of [undefined, '']) {
    if (root === undefined) delete process.env.DSH_UPSTREAM_ROOT
    else process.env.DSH_UPSTREAM_ROOT = root
    assert.match(upstreamToolsSkipReason(), /Set DSH_UPSTREAM_ROOT/)
  }
})
