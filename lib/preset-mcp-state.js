/** 同名服务器可能在新旧预设中使用不同配置。每次注册都独立保存，停用项不提供挂载配置。 */
const roots = new WeakMap()
export function registerPresetMcp(ctx, generation, rows) {
  const root = ctx[Symbol.for('cordis.root')]
  let groups = roots.get(root)
  if (!groups) roots.set(root, groups = new Map())
  const servers = new Map(rows.filter(row => !row.disabled).map(({ config }) => [config.serverName, config]))
  // states 的值是 connecting、connected 或 unavailable。
  // connecting 保存还没有结果的连接：键是连接的 Promise，不会拒绝；值是结束该服务器的函数。
  const states = new Map()
  groups.set(generation, { servers, states, connecting: new Map(), retired: false })
  return states
}

export function presetMcpGroup(ctx, generation) {
  return roots.get(ctx[Symbol.for('cordis.root')])?.get(generation)
}

/**
 * 注销只阻止新会话选用旧定义。宿主在最后一个使用者退出时才卸载旧服务器，已经连接的继续供这些会话使用。
 * 还在连接的在这里结束，返回的 Promise 等它们全部结束，不会拒绝。
 */
export async function forgetPresetMcp(ctx, generation, failed = false) {
  const groups = roots.get(ctx[Symbol.for('cordis.root')])
  const group = groups?.get(generation)
  if (!group) return
  group.retired = true
  if (failed || !group.states.size) groups.delete(generation)
  await Promise.allSettled([...group.connecting.values()].map(stop => stop()))
}
