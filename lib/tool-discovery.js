/** 按预设逐 Agent 隐藏工具，发现入口与选择状态只属于当前 Agent。 */
import { defineTool, projectToolSchema } from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { subagentSession } from './session-scope.js'
import {
  DISCOVERY_TOOL, discoveryConfig, discoveryDescription, discoveryResult, foldDiscovery, parseDiscoveryState,
  registerDiscoveryPreview, visibleDefinitions,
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

/** 只在目标原生预设锁定后挂接，且每次重算都先移除自己的限制。 */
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

  function isTargetPreset(preset, session) {
    const child = subagentSession(session.header)
    return (config.subagents || !child) && config.presets.has(preset)
  }

  function preview(preset, session, schemas, previewCtx) {
    if (!isTargetPreset(preset, session)) return schemas
    if (!previewCtx) return null
    try {
      const [composition] = ctx.agentPresets.inspectCompositions(previewCtx)
      if (!composition || hasPtcRegistry(composition)) return schemas
      const state = projection.stateOf(session)
      if (!state) return null
      const tool = createDiscoveryTool({ agent: { session }, catalog: schemas }, config, projection)
      const candidates = [...schemas, projectToolSchema(tool, false)]
      return visibleDefinitions(candidates, config, state.selected)
    } catch {
      return null
    }
  }

  function removeAgentTools(record) {
    record.removeMask?.()
    record.removeMask = undefined
    record.removeDiscovery?.()
    record.removeDiscovery = undefined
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
    record.removeMask?.()
    record.removeMask = undefined
    const definitions = definitionsFor(record.agent)
    record.catalog = definitions
    if (!definitions) {
      removeDiscovery(record)
      return
    }
    const [composition] = ctx.agentPresets.inspectCompositions(record.agent.ctx)
    if (!composition || hasPtcRegistry(composition)) {
      removeDiscovery(record)
      return
    }
    const state = projection.stateOf(record.agent.session)
    if (!state) {
      removeDiscovery(record)
      return
    }

    const visible = new Set(visibleDefinitions(definitions, config, state.selected).map(tool => tool.name))
    const hidden = definitions.filter(tool => !visible.has(tool.name)).map(tool => tool.name)
    if (hidden.length) record.removeMask = record.agent.ctx.tools.restrict({ deny: hidden })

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
    const record = { agent, catalog: undefined, discoveryTool: undefined, removeMask: undefined, removeDiscovery: undefined, removePreStep: undefined }
    attached.set(agent, record)
    record.removePreStep = agent.ctx.on('agent/pre-step', async (_input, next) => {
      refresh(record)
      return next()
    }, { prepend: true })
    refresh(record)
  }

  ctx.effect(() => registerDiscoveryPreview(ctx, preview, agent => attached.get(agent)?.catalog), 'workbench tool discovery preview')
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
    if (event.type === 'tool/result' && event.data.meta?.workbenchToolDiscovery !== undefined) {
      refresh(attached.get(agent))
    }
  })
  ctx.on('tools/change', refreshAll)
}
