/** 先逐来源判断完整性，再保留最后模型值、过滤异常字段，最后合并去重。 */
import { mergeCapabilitySources } from './capabilities-source.js'

const SOURCES = ['modelsDev', 'openRouter']

/** 旧缓存或随包数据没有原始来源快照时，使用现有分段建立基线。 */
function snapshotsOf(data) {
  return Object.fromEntries(SOURCES.map(source => [source, structuredClone(data.sourceSnapshots?.[source] ?? {
    source: data[source].source,
    generated: data.generated,
    count: data.sourceCounts?.[source] ?? Object.keys(data[source].models).length,
    models: data[source].models,
    ...(source === 'modelsDev' ? { narrowed: data.endpoints.narrowed } : {}),
  })]))
}

function exceedsRatio(before, after, threshold) {
  if (before === after) return false
  return Math.min(before, after) === 0 || Math.max(before, after) / Math.min(before, after) >= threshold
}

function ratesAt(price, prompt) {
  let rates = price.rates
  for (const [size, tier] of price.tiers ?? []) if (prompt > size) rates = tier
  return [rates[0], rates[1], rates[2], rates[3] ?? rates[0]]
}

function priceChanged(before, after, threshold) {
  if (before.cur !== after.cur) return true
  const prompts = new Set([0, ...[...before.tiers ?? [], ...after.tiers ?? []].map(([size]) => size + 1)])
  return [...prompts].some(prompt => {
    const old = ratesAt(before, prompt)
    return ratesAt(after, prompt).some((value, index) => exceedsRatio(old[index], value, threshold))
  })
}

/** 连续两次成功刷新给出同一异常值时才采用，待确认字段与活动表一次保存。 */
export function guardCapabilityUpdate(previous, incoming, thresholds) {
  for (const [key, min, max] of [
    ['capabilitiesMaxModelDropPercent', 0, 100],
    ['capabilitiesMaxPriceRatio', 1, Number.MAX_VALUE],
    ['capabilitiesMaxContextRatio', 1, Number.MAX_VALUE],
  ]) {
    if (!Number.isFinite(thresholds?.[key]) || thresholds[key] < min || thresholds[key] > max) throw new RangeError(`invalid capability guard threshold ${key}`)
  }
  const snapshots = snapshotsOf(incoming)
  if (previous === undefined) return { data: mergeCapabilitySources(snapshots, incoming.generated), rejected: false }
  const old = snapshotsOf(previous)
  const pendingFields = {}
  const rejected = new Set()
  const hold = (path, value) => {
    const key = JSON.stringify(path)
    if (JSON.stringify(previous.pendingFields?.[key]) === JSON.stringify(value)) return false
    pendingFields[key] = structuredClone(value)
    return true
  }
  for (const source of SOURCES) {
    if (snapshots[source].count * 100 < old[source].count * (100 - thresholds.capabilitiesMaxModelDropPercent)) {
      snapshots[source] = old[source]
      rejected.add(source)
      for (const [path, value] of Object.entries(previous.pendingFields ?? {})) {
        if (JSON.parse(path)[0] === source) pendingFields[path] = structuredClone(value)
      }
      continue
    }
    const listed = snapshots[source].models
    const models = structuredClone(old[source].models)
    for (const [id, fields] of Object.entries(listed)) {
      const before = old[source].models[id] ?? previous.modelsDev.models[id] ?? previous.openRouter.models[id] ?? {}
      const next = { ...before, ...fields }
      if (before.contextWindow !== undefined && fields.contextWindow !== undefined
        && exceedsRatio(before.contextWindow, fields.contextWindow, thresholds.capabilitiesMaxContextRatio)
        && hold([source, id, 'contextWindow'], fields.contextWindow)) next.contextWindow = before.contextWindow
      if (before.price !== undefined && fields.price !== undefined
        && priceChanged(before.price, fields.price, thresholds.capabilitiesMaxPriceRatio)
        && hold([source, id, 'price'], fields.price)) next.price = structuredClone(before.price)
      models[id] = next
    }
    snapshots[source].models = models
  }
  const data = mergeCapabilitySources(snapshots, rejected.size === SOURCES.length ? previous.generated : incoming.generated)
  if (!rejected.has('modelsDev')) {
    const narrowed = data.endpoints.narrowed
    const oldNarrowed = previous.endpoints.narrowed
    for (const endpoint of new Set([...Object.keys(oldNarrowed), ...Object.keys(narrowed)])) {
      const oldModels = oldNarrowed[endpoint] ?? {}
      const models = narrowed[endpoint] ??= {}
      for (const id of new Set([...Object.keys(oldModels), ...Object.keys(models)])) {
        const before = oldModels[id]?.contextWindow ?? previous.modelsDev.models[id]?.contextWindow ?? previous.openRouter.models[id]?.contextWindow
        const after = models[id]?.contextWindow ?? data.modelsDev.models[id]?.contextWindow ?? data.openRouter.models[id]?.contextWindow
        if (before === undefined || after === undefined || !exceedsRatio(before, after, thresholds.capabilitiesMaxContextRatio)) continue
        const candidate = { window: after, restriction: models[id]?.contextWindow ?? null }
        if (hold(['modelsDev', endpoint, id, 'contextWindow'], candidate)) models[id] = { ...models[id], contextWindow: before }
      }
      if (Object.keys(models).length === 0) delete narrowed[endpoint]
    }
    snapshots.modelsDev.narrowed = structuredClone(narrowed)
  }
  if (rejected.size > 0) data.incompleteRefresh = true
  if (Object.keys(pendingFields).length > 0) data.pendingFields = pendingFields
  return { data, rejected: rejected.size > 0 }
}
