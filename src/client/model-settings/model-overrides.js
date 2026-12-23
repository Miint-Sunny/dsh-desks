/** 内置模型列表遵循 DSH 的非空 models 语义，并只记录用户实际改过的覆盖字段。 */
const overrideRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value)
const sameValue = (left, right) => JSON.stringify(left) === JSON.stringify(right)
export const hasFixedModels = profile => Array.isArray(profile?.models) && profile.models.length > 0

/** 继承对象按字段递归合并，数组整体替换。unset 后字段会恢复上级值。 */
export function effectiveModelProfile(inherited = {}, own = {}) {
  const value = { ...inherited }
  for (const [field, next] of Object.entries(own)) {
    value[field] = overrideRecord(next) ? effectiveModelProfile(inherited?.[field] ?? {}, next) : next
  }
  return value
}

export function catalogRowsWithOverrides(catalogRows, overrides) {
  return catalogRows.map(model => ({ ...model, ...(overrideRecord(overrides?.[model.id]) ? overrides[model.id] : {}), id: model.id }))
}

/** 按宿主最终写入后的有效对象检查官方 models / modelOverrides 互斥规则。 */
export function modelProfileProblem(profile, inherited = {}) {
  const effective = effectiveModelProfile(inherited, profile)
  const overrides = effective.modelOverrides
  if (overrides === undefined) return undefined
  if (!overrideRecord(overrides) || Object.entries(overrides).some(([id, value]) => !id || !overrideRecord(value) || Object.hasOwn(value, 'id'))) return 'modelOverrideInvalid'
  if (hasFixedModels(effective) && Object.keys(overrides).length > 0) return 'modelSelectionConflict'
  return undefined
}

/** 把一次行列表变更合入用户草稿，只写改动的 ID 与字段，并保留目录消失 ID 的覆盖。 */
export function modelProfileForRows(profile, rows, catalogRows, fixed = hasFixedModels(profile), beforeRows = catalogRowsWithOverrides(catalogRows, profile.modelOverrides)) {
  if (sameValue(rows, beforeRows)) return profile
  if (rows.length === 0) throw new Error('modelLastRequired')
  const sameIds = rows.length === beforeRows.length && rows.every((model, index) => model.id === beforeRows[index].id)
  if (fixed) {
    const next = { ...profile, models: rows }
    if (overrideRecord(profile.modelOverrides) && Object.keys(profile.modelOverrides).length === 0) delete next.modelOverrides
    return next
  }
  if (!sameIds) {
    const targetIds = new Set(rows.map(model => model.id))
    const unmatched = Object.fromEntries(Object.entries(profile.modelOverrides ?? {}).filter(([id]) => !targetIds.has(id)))
    const { modelOverrides: _overrides, ...rest } = profile
    return Object.keys(unmatched).length > 0 ? { ...rest, models: rows, modelOverrides: unmatched } : { ...rest, models: rows }
  }
  const overrides = { ...(overrideRecord(profile.modelOverrides) ? profile.modelOverrides : {}) }
  const defaults = new Map(catalogRows.map(model => [model.id, model]))
  rows.forEach((model, index) => {
    const before = beforeRows[index]
    const fields = { ...(overrideRecord(overrides[model.id]) ? overrides[model.id] : {}) }
    for (const field of new Set([...Object.keys(before), ...Object.keys(model)])) {
      if (field === 'id' || sameValue(before[field], model[field])) continue
      if (model[field] === undefined || sameValue(model[field], defaults.get(model.id)?.[field])) delete fields[field]
      else fields[field] = model[field]
    }
    if (Object.keys(fields).length) overrides[model.id] = fields
    else delete overrides[model.id]
  })
  const next = { ...profile }
  if (!hasFixedModels(profile)) delete next.models
  if (Object.keys(overrides).length) next.modelOverrides = overrides
  else delete next.modelOverrides
  return next
}

/** 将行列表草稿差异转换成精确的提供商配置路径操作。 */
export function modelProfileOps(basePath, before, after, diffSettings) {
  const beforeProfile = overrideRecord(before) ? before : {}
  const afterProfile = overrideRecord(after) ? after : {}
  const withoutOverrides = profile => Object.fromEntries(Object.entries(profile).filter(([key]) => key !== 'modelOverrides'))
  const operations = diffSettings(basePath, withoutOverrides(beforeProfile), withoutOverrides(afterProfile))
  const oldOverrides = overrideRecord(beforeProfile.modelOverrides) ? beforeProfile.modelOverrides : {}
  const newOverrides = overrideRecord(afterProfile.modelOverrides) ? afterProfile.modelOverrides : {}
  if (Object.keys(oldOverrides).length > 0 && Object.keys(newOverrides).length === 0) {
    operations.push({ op: 'unset', path: [...basePath, 'modelOverrides'] })
    return operations
  }
  for (const id of new Set([...Object.keys(oldOverrides), ...Object.keys(newOverrides)])) {
    const oldFields = overrideRecord(oldOverrides[id]) ? oldOverrides[id] : undefined
    const newFields = overrideRecord(newOverrides[id]) ? newOverrides[id] : undefined
    const path = [...basePath, 'modelOverrides', id]
    if (newFields === undefined) {
      if (oldFields !== undefined) operations.push({ op: 'unset', path })
      continue
    }
    for (const field of new Set([...Object.keys(oldFields ?? {}), ...Object.keys(newFields)])) {
      if (sameValue(oldFields?.[field], newFields[field])) continue
      const fieldPath = [...path, field]
      if (newFields[field] === undefined) operations.push({ op: 'unset', path: fieldPath })
      else operations.push({ op: 'set', path: fieldPath, value: newFields[field] })
    }
  }
  return operations
}

/** 恢复跟随预览：固定列表按当前 App 顺序重建，失效 ID 由调用方作为异常列出。 */
export function planCatalogFollowing(profile, catalogRows, beforeRows = profile.models ?? []) {
  if (!catalogRows.length) throw new Error('installed model catalog is unavailable')
  const fixed = Array.isArray(profile.models) ? profile.models : []
  const byId = new Map(fixed.map(model => [model.id, model]))
  const catalogIds = new Set(catalogRows.map(model => model.id))
  const { models: _models, ...rest } = profile
  const rows = catalogRows.map(model => ({
    ...model,
    ...(overrideRecord(profile.modelOverrides?.[model.id]) ? profile.modelOverrides[model.id] : {}),
    ...(byId.get(model.id) ?? {}),
    id: model.id,
  }))
  const result = modelProfileForRows(rest, rows, catalogRows, false, catalogRowsWithOverrides(catalogRows, profile.modelOverrides))
  const invalid = Object.entries(profile.modelOverrides ?? {}).filter(([id]) => !catalogIds.has(id))
    .map(([id, fields]) => ({ id, fields }))
  if (invalid.length > 0) result.modelOverrides = { ...result.modelOverrides, ...Object.fromEntries(invalid.map(({ id, fields }) => [id, fields])) }
  const oldOrder = beforeRows.filter(model => catalogIds.has(model.id)).map(model => model.id)
  const newOrder = catalogRows.filter(model => byId.has(model.id)).map(model => model.id)
  return {
    profile: result,
    overrides: result.modelOverrides ?? {},
    restored: catalogRows.filter(model => !byId.has(model.id)).map(model => model.id),
    invalid,
    outside: fixed.filter(model => !catalogIds.has(model.id)),
    orderChanged: !sameValue(oldOrder, newOrder),
  }
}
