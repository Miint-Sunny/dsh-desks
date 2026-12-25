const fallback = Symbol.for('dsh-workbench.preset-fallback')
const modes = new Set(['dsh-workbench-coding', 'dsh-workbench-full'])

/** rc.5 在创建会话时调用 resolve(undefined)，恢复已有会话时传入记录的预设 ID。
 * 注册表没有临时默认值接口。只处理本组预设缺失的情况，保留原来的设置和显式选择。
 */
export function ensurePresetFallback(ctx, service) {
  const group = ctx.fiber?.entry?.parent?.ctx ?? ctx[Symbol.for('cordis.root')]
  const registry = service[Symbol.for('cordis.original')] ?? service
  const resolve = registry.resolve
  if (!group?.effect || !resolve || resolve[fallback]) return
  // 随整个分组卸载，单独停用或重载预设行时仍然有效。
  group.effect(() => {
    const previous = Object.getOwnPropertyDescriptor(registry, 'resolve')
    async function resolvePreset(id) {
      try {
        return await resolve.call(this, id)
      } catch (error) {
        if (id !== undefined || error.code !== 'agent-preset/not-found' ||
            !modes.has(error.details?.agentPreset)) throw error
        return resolve.call(this, 'standard')
      }
    }
    resolvePreset[fallback] = true
    registry.resolve = resolvePreset
    return () => {
      if (registry.resolve !== resolvePreset) return
      if (previous) Object.defineProperty(registry, 'resolve', previous)
      else delete registry.resolve
    }
  }, 'workbench default preset fallback')
}
