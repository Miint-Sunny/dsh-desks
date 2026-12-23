/** Optional MCP status belongs to one retained preset generation, never a profile file. */
const roots = new WeakMap()
export function presetMcpStates(ctx, token) {
  const root = ctx[Symbol.for('cordis.root')]
  let groups = roots.get(root)
  if (!groups) roots.set(root, groups = new Map())
  let states = groups.get(token)
  if (!states) groups.set(token, states = new Map())
  return states
}
export function forgetPresetMcp(ctx, token) { roots.get(ctx[Symbol.for('cordis.root')])?.delete(token) }
