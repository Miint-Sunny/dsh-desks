/** Optional MCP adapter: an unavailable server cannot invalidate the base preset. */
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import { presetMcpGroup, forgetPresetMcp } from './preset-mcp-state.js'
import { refreshPresetDisplay } from './preset-locale.js'

export const name = '@miint-sunny/dsh-workbench/preset-mcp'
export const inject = ['loader', 'tools']
export async function apply(ctx, { generation, server: summary, waitMs = 0 }) {
  const group = presetMcpGroup(ctx, generation)
  if (!group) return
  const { states, connecting } = group, key = ctx.fiber
  const server = group.servers.get(summary?.serverName)
  let closed = false
  let instance
  let stopping
  let unsubscribe
  const stop = () => stopping ??= instance?.dispose()
  const update = state => {
    if (closed) return
    const next = state === 'connected' ? state : 'unavailable'
    if (states.get(key) === next) return
    states.set(key, next)
    refreshPresetDisplay(ctx)
  }
  states.set(key, server ? 'connecting' : 'unavailable')
  ctx.effect(() => async () => {
    closed = true
    try {
      unsubscribe?.()
      await stop()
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
  } catch {
    // Configuration and startup errors are optional here. Never expose config or credentials.
    update('unavailable')
    return
  }
  // DSH 等所有行挂载完成才显示窗口。连接可能需要几秒到几十秒，因此在后台进行。
  const connection = instance.ready.then(handle => {
    if (closed) return
    unsubscribe = handle.onChange(status => update(status.state))
    update(handle.current().state)
  }, () => update('unavailable'))
    .catch(() => {}) // 状态已经登记，只是其他插件处理刷新通知时出错。
    .finally(() => connecting.delete(connection))
  connecting.set(connection, stop)
  // DSH 在每一步开头取定工具列表。连接期间收到消息时，用官方的空闲期任务推迟这一轮；同一预设的服务器都有结果，
  // 或到了时限，DSH 会自动开始。这样第一步就能使用这些工具。
  const deadline = AbortSignal.timeout(waitMs)
  ctx.on('agent/inbox/inserted', async ({ agent }) => {
    if (!connecting.size || deadline.aborted) return
    let waiting
    try {
      waiting = agent.runMaintenance(signal => Promise.race([Promise.all(connecting.keys()), once(AbortSignal.any([signal, deadline]), 'abort')]))
    } catch { return } // 正在工作，或同一预设的另一行已经在等待。
    await waiting
  })
}
