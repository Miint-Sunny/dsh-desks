/**
 * DSH 升级后，模型目录可能去掉一些型号，而配置中仍有它们。DSH 启动时照常读取这样的配置，但不接受再次写入。
 * 宿主端（routes.js 的重新启用）和页面（构建时拼进 lib/client.js）共用这一份。
 */

/**
 * DSH 报告型号不在安装包目录中的两种原文（0.3.0-rc.5 和 0.4.0-rc.1 相同）。DSH 每次只报第一个型号。
 * @param {string} [message] DSH 的原文。
 * @returns {{ provider: string, field: 'models' | 'modelOverrides', id: string } | undefined} 提供商、型号和它所在的配置字段；其他报错返回 undefined。
 */
export function missingCatalogModel(message = '') {
  const listed = /provider "([^"]+)" cannot serve model "([^"]+)"; the installed catalog does not list it/.exec(message)
  if (listed !== null) return { provider: listed[1], field: 'models', id: listed[2] }
  const override = /provider "([^"]+)" modelOverrides names "([^"]+)", which the installed catalog does not describe/.exec(message)
  return override === null ? undefined : { provider: override[1], field: 'modelOverrides', id: override[2] }
}

/**
 * 单独修改过、但已不在目录中的型号。
 * 只按读到的目录判断：目录为空、读取失败或正在读取时返回空列表，不移除任何内容。
 * @param {unknown} overrides 配置中的 `modelOverrides`。
 * @param {readonly { id: string }[] | undefined} catalog 读到的 DSH 模型目录；没有读到时为 undefined。
 * @returns {string[]} 型号 ID。
 */
export function staleOverrideIds(overrides, catalog) {
  if (typeof overrides !== 'object' || overrides === null || !(catalog?.length > 0)) return []
  const known = new Set(catalog.map(model => model.id))
  return Object.keys(overrides).filter(id => !known.has(id))
}

/** 移除这些型号的单独修改，一项都不剩时连同 `modelOverrides` 一起移除，其余配置项的顺序不变；没有要移除的返回原对象。 */
export function withoutOverrides(profile, ids) {
  if (ids.length === 0) return profile
  return Object.fromEntries(Object.entries(profile).flatMap(([key, value]) => {
    if (key !== 'modelOverrides') return [[key, value]]
    const kept = Object.entries(value ?? {}).filter(([id]) => !ids.includes(id))
    return kept.length > 0 ? [[key, Object.fromEntries(kept)]] : []
  }))
}

/**
 * 写入停用期间留存的设置。DSH 因为型号不在目录中而拒绝时，移除这个型号后重试；其他原因的拒绝照原样抛出。
 * @param {Record<string, object>} routes 留存的设置：Provider ID → 配置。
 * @param {(routes: Record<string, object>) => Promise<void>} write 写入，被拒绝时抛出 DSH 的错误。
 * @returns {Promise<{ routes: Record<string, object>, removed: string[], empty?: boolean }>} 实际写入的设置和移除的型号；
 *   empty 表示固定的模型列表已没有可用的型号，没有写入。空的模型列表在 DSH 中等于跟随目录，不能写。
 */
export async function writeWithoutMissing(routes, write) {
  const removed = new Set()
  for (;;) {
    try {
      await write(routes)
      return { routes, removed: [...removed] }
    } catch (error) {
      const missing = missingCatalogModel(error instanceof Error ? error.message : undefined)
      const profile = missing !== undefined && Object.hasOwn(routes, missing.provider) ? routes[missing.provider] : undefined
      const present = missing?.field === 'models' ? profile?.models?.some(model => model?.id === missing.id) : profile?.modelOverrides?.[missing?.id] !== undefined
      if (!present) throw error
      removed.add(missing.id)
      const next = missing.field === 'models' ? { ...profile, models: profile.models.filter(model => model?.id !== missing.id) } : withoutOverrides(profile, [missing.id])
      if (missing.field === 'models' && next.models.length === 0) return { routes, removed: [...removed], empty: true }
      routes = { ...routes, [missing.provider]: next }
    }
  }
}
