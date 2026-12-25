/** 同名服务器可能在新旧预设中使用不同配置。每次注册都独立保存，停用项不提供挂载配置。 */
const roots = new WeakMap()
export function registerPresetMcp(ctx, generation, rows) {
  const root = ctx[Symbol.for('cordis.root')]
  let groups = roots.get(root)
  if (!groups) roots.set(root, groups = new Map())
  const servers = new Map(rows.filter(row => !row.disabled).map(({ config }) => [config.serverName, config]))
  const states = new Map()
  groups.set(generation, { servers, states, retired: false })
  return states
}

export function presetMcpGroup(ctx, generation) {
  return roots.get(ctx[Symbol.for('cordis.root')])?.get(generation)
}

/** 注销只阻止新会话选用旧定义。宿主在最后一个使用者退出时才卸载旧服务器。 */
export function forgetPresetMcp(ctx, generation, failed = false) {
  const groups = roots.get(ctx[Symbol.for('cordis.root')])
  const group = groups?.get(generation)
  if (!group) return
  group.retired = true
  if (failed || !group.states.size) groups.delete(generation)
}
