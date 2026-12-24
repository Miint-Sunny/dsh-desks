/** 和设置页取同一份生效配置。字典本身是观测值，取出后可直接按线路读。 */
export function activeProviderConfig(ctx, ns) {
  const loader = ctx[Symbol.for('cordis.root')]?.loader ?? ctx.loader
  for (const entry of loader?.entries?.() ?? []) {
    if (entry.options?.id !== ns) continue
    const config = entry.fiber?.effectiveConfig
    if (ns === 'llm-pi-ai' && typeof config?.providers?.get === 'function') return { providers: config.providers.get() }
    return config
  }
}

/** 同名的独立行可接管路由。目录明确指出配置另有来源时，不用字典里的旧条目。 */
export function dictionaryRoute(directory, provider) {
  const entry = directory?.find(row => row.provider === provider)
  return !entry || (entry.settingsNs === 'llm-pi-ai' && entry.settingsPath?.length === 2
    && entry.settingsPath[0] === 'providers' && entry.settingsPath[1] === provider)
}
