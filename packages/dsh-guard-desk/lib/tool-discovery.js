/** 按预设逐 Agent 隐藏工具，发现入口与选择状态只属于当前 Agent。 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { scopeParentOf } from '@deepseek-ai/dsh-scope'
import { hiddenMcpTools } from './mcp-state.js'
import { subagentSession } from './session-scope.js'
import {
  DISCOVERY_TOOL, discoveryConfig, discoveryDescription, discoveryResult, foldDiscovery, parseDiscoveryState,
  visibleDefinitions,
} from './tool-discovery-state.js'

export const name = '@miint-sunny/dsh-workbench/tool-discovery'
export const inject = ['agents', 'agentPresets', 'sessionProjections', 'tools']

const PTC_REGISTRY = '@deepseek-ai/dsh-tool-registry-ptc'

function hasPtcRegistry(composition) {
  return composition?.modules.some(({ moduleName }) => moduleName === PTC_REGISTRY)
}

function createDiscoveryTool(record, config, projection) {
  const session = record.agent.session
  return defineTool({
    name: DISCOVERY_TOOL,
    description: discoveryDescription(record.catalog, config, projection.stateOf(session)),
    parameters: {
      query: { type: 'string', description: 'Keywords to search.' },
      select: { type: 'array', items: { type: 'string' }, description: 'Tool names to select for the next request.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          selected: { type: 'array', items: { type: 'string' }, required: true },
          matches: { type: 'array', items: { type: 'string' }, required: true },
          groups: { type: 'array', items: { type: 'string' }, required: true },
        },
      },
      render(_args, { selected, matches, groups }) {
        if (selected.length) return [{ type: 'text', text: `Selected for the next request: ${selected.join(', ')}` }]
        if (matches.length) return [{ type: 'text', text: matches.join('\n') }]
        const text = groups.length ? `No matching hidden tools. Try a group or MCP server name.\n${groups.join('\n')}` : 'No matching hidden tools.'
        return [{ type: 'text', text }]
      },
      presentationMeta(_args, { selected }) {
        return { workbenchToolDiscovery: selected }
      },
    },
    execute(args, { agent }) {
      if (!agent || agent.session !== session) throw new Error('Tool discovery requires its active Agent.')
      const current = projection.stateOf(agent.session)
      if (!current) throw new Error('Tool discovery state is unavailable.')
      return discoveryResult(record.catalog, config, current.selected, args)
    },
  })
}

/** 只在目标原生预设锁定后挂接。工具变化会同步通知其他行，更新期间也要保留未选工具的限制。 */
export async function apply(ctx, options) {
  const config = discoveryConfig(options)
  const projection = await ctx.sessionProjections.register({
    key: 'workbenchToolDiscovery',
    stateVersion: 2,
    stateSchema: { parse: parseDiscoveryState },
    init: () => ({ selected: [], description: null }),
    apply: foldDiscovery,
  })

  const attached = new Map()
  let closed = false
  let updating = false

  function targets(agent) {
    const session = agent.session
    const child = subagentSession(session.header)
    return (config.subagents || !child) && config.presets.has(ctx.agentPresets.presetForSession(session))
  }

  function removeAgentTools(record) {
    record.removeMask?.()
    record.removeMask = undefined
    record.hidden.clear()
    removeDiscovery(record)
  }

  function removeDiscovery(record) {
    record.removeDiscovery?.()
    record.removeDiscovery = undefined
    record.discoveryTool = undefined
  }

  function definitionsFor(agent) {
    try {
      return ctx.tools.getAll(agent)
    } catch (error) {
      if (error?.code === 'TOOL_REGISTRY_UNAVAILABLE') return undefined
      throw error
    }
  }

  function rebuild(record) {
    // 作用域会在 agent/disposed 通知前释放，期间撤下工具也会发出 tools/change。
    if (record.agent.ctx.fiber?.uid === null) return
    const offered = definitionsFor(record.agent)
    if (!offered) {
      removeDiscovery(record)
      return
    }
    const [composition] = ctx.agentPresets.inspectCompositions(record.agent.ctx)
    if (!composition || hasPtcRegistry(composition)) {
      removeAgentTools(record)
      return
    }
    const state = projection.stateOf(record.agent.session)
    if (!state) {
      removeAgentTools(record)
      return
    }

    // 从预设层只补回本行此前隐藏的定义，不能为了读目录而撤掉已有的限制。
    const denied = hiddenMcpTools.get(record.agent)
    const catalog = new Map(offered.map(tool => [tool.name, tool]))
    if (record.hidden.size) {
      const missing = ({ name }) => record.hidden.has(name) && !denied?.has(name) && !catalog.has(name)
      for (const tool of definitionsFor(scopeParentOf(record.agent)) ?? []) {
        if (missing(tool)) catalog.set(tool.name, tool)
      }
      // AgentToolRegistry 的条件工具不在预设层。仅保留本会话见过且仍登记的同一份定义。
      const conditional = record.catalog.filter(missing)
      if (conditional.length) {
        const registered = new Set(definitionsFor() ?? [])
        for (const tool of conditional) if (registered.has(tool)) catalog.set(tool.name, tool)
      }
    }
    const definitions = [...catalog.values()]
    record.catalog = definitions
    record.known = new Set(catalog.keys())
    const hidden = new Set(record.hidden)
    const visible = new Set(visibleDefinitions(offered, config, state.selected).map(tool => tool.name))
    for (const { name } of offered) if (!visible.has(name)) hidden.add(name)
    for (const name of denied ?? []) if (!config.residentTools.has(name)) hidden.add(name)
    for (const name of state.selected) hidden.delete(name)
    if (hidden.size !== record.hidden.size || [...hidden].some(name => !record.hidden.has(name))) {
      const previous = record.removeMask
      record.removeMask = hidden.size ? record.agent.ctx.tools.restrict({ deny: [...hidden] }) : undefined
      record.hidden = hidden
      previous?.()
    }

    if (!record.discoveryTool) {
      const registry = new AgentToolRegistry()
      const tool = createDiscoveryTool(record, config, projection)
      const unregister = registry.register(tool)
      const removeRegistry = record.agent.ctx.tools.include(registry)
      try {
        registry.set(record.agent, [DISCOVERY_TOOL])
        record.discoveryTool = tool
        record.removeDiscovery = () => {
          removeRegistry()
          unregister()
        }
      } catch (error) {
        removeRegistry()
        unregister()
        throw error
      }
    }
    record.discoveryTool.description = discoveryDescription(definitions, config, state)
  }

  function refresh(record) {
    if (closed || updating || !record || !attached.has(record.agent)) return
    updating = true
    try { rebuild(record) } finally { updating = false }
  }

  function refreshAll() {
    if (closed || updating) return
    updating = true
    try {
      for (const record of attached.values()) rebuild(record)
    } finally {
      updating = false
    }
  }

  function detach(agent) {
    const record = attached.get(agent)
    if (!record) return
    attached.delete(agent)
    const removePreStep = record.removePreStep
    record.removePreStep = undefined
    const wasUpdating = updating
    updating = true
    try {
      removeAgentTools(record)
      removePreStep?.()
    } finally {
      updating = wasUpdating
    }
  }

  function attach(agent) {
    if (closed || attached.has(agent) || !targets(agent)) return
    const [composition] = ctx.agentPresets.inspectCompositions(agent.ctx)
    if (!composition || hasPtcRegistry(composition)) return
    const record = { agent, hidden: new Set() }
    attached.set(agent, record)
    record.removePreStep = agent.ctx.on('agent/pre-step', async (_input, next) => {
      // 按会话增补的工具可以没有 tools/change，稳定步骤只检查有没有新名称。
      const current = definitionsFor(agent)
      if (!record.discoveryTool || !current || current.some(tool => tool.name !== DISCOVERY_TOOL && !record.known.has(tool.name))) refresh(record)
      return next()
    }, { prepend: true })
    refresh(record)
  }

  ctx.effect(() => async () => {
    closed = true
    for (const agent of [...attached.keys()]) detach(agent)
  }, 'workbench tool discovery')
  ctx.on('agent/created', ({ agent }) => {
    const { openTurnStartSeq, lastTurn } = ctx.agents.turnBoundaryOf(agent.session)
    if (openTurnStartSeq !== null || lastTurn > 0) attach(agent)
  })
  ctx.on('agent/disposed', ({ agent }) => detach(agent))
  ctx.on('session/event', (session, event) => {
    const agent = ctx.agents.get(session.id)
    if (!agent || agent.session !== session) return
    if (event.type === 'agent-preset/selected') {
      detach(agent)
      return
    }
    if (event.type === 'turn/start') {
      attach(agent)
      return
    }
    if (event.type === 'tool/result' && !event.data.message.isError) {
      const record = attached.get(agent)
      const selected = event.data.meta?.workbenchToolDiscovery
      if (record && Array.isArray(selected) && selected.some(name => record.hidden.has(name))) refresh(record)
    }
  })
  ctx.on('tools/change', refreshAll)
}
