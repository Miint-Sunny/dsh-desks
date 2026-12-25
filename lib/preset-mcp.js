/** Optional MCP adapter: an unavailable server cannot invalidate the base preset. */
import { pathToFileURL } from 'node:url'
import { presetMcpGroup, forgetPresetMcp } from './preset-mcp-state.js'
import { refreshPresetDisplay } from './preset-locale.js'

export const name = '@miint-sunny/dsh-workbench/preset-mcp'
export const inject = ['loader', 'tools']
export async function apply(ctx, { generation, server: summary }) {
  const group = presetMcpGroup(ctx, generation)
  if (!group) return
  const { states } = group, key = ctx.fiber
  const server = group.servers.get(summary?.serverName)
  let closed = false
  let instance
  let unsubscribe
  const update = state => {
    if (closed) return
    const ready = state === 'connected'
    if (states.get(key) === ready) return
    states.set(key, ready)
    refreshPresetDisplay(ctx)
  }
  states.set(key, false)
  ctx.effect(() => async () => {
    closed = true
    try {
      unsubscribe?.()
      await instance?.dispose()
    } finally {
      states.delete(key)
      if (group.retired) forgetPresetMcp(ctx, generation)
    }
  }, 'optional MCP server')
  if (!server) return
  try {
    const profile = ctx.get('profileContext')
    const anchor = profile ? pathToFileURL(profile.installAnchor).href : ctx.baseUrl
    const mcp = await ctx.loader.internal.import('@deepseek-ai/dsh-mcp-client', anchor, {})
    if (closed) return
    const host = new mcp.McpClientHost(ctx.isolate('mcpClientHost'))
    const config = host.validate({ ...structuredClone(server), failOnStartupError: false }, ['preset', server.serverName])
    instance = host.mount(config)
    const handle = await instance.ready
    if (closed) return
    update(handle.current().state)
    unsubscribe = handle.onChange(status => update(status.state))
  } catch {
    // Configuration and startup errors are optional here. Never expose config or credentials.
    update('unavailable')
  }
}
