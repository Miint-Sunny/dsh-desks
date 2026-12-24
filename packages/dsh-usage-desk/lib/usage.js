/** dsh-workbench/usage：按需统计的宿主入口，只通过 DSH 已鉴权的 connection 注册路由。 */
import { join } from 'node:path'
import { applyUsageRateRoute, ensureUsdCnyRate, readUsdCnyRate } from './usage-rate.js'
import { jsonResponse as json, workbenchDataDir } from './data-dir.js'
import { calendar, peakPeriod, readUsageConfig } from './usage-config.js'
import { disabledProviderStore, readActiveCapabilities } from './model-settings/capabilities-store.js'
import { digestSession } from './usage-digest.js'
import { createUsageStore } from './usage-store.js'
import { initializeUsagePrices, lockUsagePrices, usagePriceStateKey } from './usage-prices-store.js'
import { buildOverview, buildCost, providerNamesOf, usageHourStart } from './usage-overview.js'

export const name = '@miint-sunny/dsh-workbench/usage'
const error = (code, status) => json({ error: { code } }, status)

/** 注册功能和依赖作用域。@param {object} ctx Cordis 上下文。@param {object} options 可选的数据目录覆盖。@returns {void} */
export function apply(ctx, options = {}) {
  const dir = options.dir ?? workbenchDataDir()
  readUsageConfig(dir)
  ctx.inject(['connection', 'sessionQuery', 'sessions', 'sessionPersistence'], scope => {
    const store = createUsageStore({ dir: join(dir, 'usage'), sessionQuery: scope.sessionQuery, sessionPersistence: scope.sessionPersistence, sessions: scope.sessions, hasSessionData: () => scope.get('sessionData') !== undefined, digest: digestSession })
    scope.effect(() => applyUsageRoutes(scope, { dir, store, getConfig: () => readUsageConfig(dir), getCapabilities: () => readActiveCapabilities(dir) }), '@miint-sunny/dsh-workbench/usage: routes')
  })
}

/** 问 DSH 的提供商服务要已注册的提供商和可配置的目录（模型设置页拼名字用的两份）；没有这个服务时是两份空表。 */
async function usageProviderDirectory(scope, dir) {
  const llm = scope?.get?.('llm')
  const registered = await llm?.listProviders?.() ?? []
  const directory = await llm?.listConfigurableProviders?.() ?? []
  // 停用的自定义线路会从官方目录消失。仅补缺失项，启用写回的名字优先。
  const known = new Set([...directory.map(item => item.provider), ...registered.map(item => item.id)])
  const saved = Object.values(disabledProviderStore(scope, dir)?.read() ?? {}).flatMap(group =>
    Object.entries(group.routes).filter(([id]) => !known.has(id)).map(([provider, profile]) =>
      ({ provider, displayName: profile.displayName, defaultBaseURL: profile.baseURL })))
  return { registered, directory: [...directory, ...saved] }
}

/** 这些提供方的名字（概览里出现过的：监控的提供方、等价 API 费用表、明细四个维度；或者一个会话用过的）。问不到名字（没有提供商服务、它出错）就是空对象，概览照常返回。 */
async function usageProviderNames(routes, listProviders) {
  try {
    return providerNamesOf(routes, await listProviders())
  } catch {
    return {}
  }
}

const RATE_RETRY_MS = 10 * 60e3

/** 只给已经发生的请求锁价。下一条暂时排除的记录到时，即使摘要没有变化，也需要重算。 */
function priceSnapshot(dir, digests, capabilities, now) {
  let nextEvent = Infinity
  const rows = []
  for (const digest of digests) {
    for (const row of digest.rows) {
      if (row.t <= now) rows.push(row)
      else if (row.t < nextEvent) nextEvent = row.t
    }
    for (const log of [digest.tools, digest.retryLog, digest.turnEnds]) for (const { t } of log) {
      if (t > now && t < nextEvent) nextEvent = t
    }
  }
  return { nextEvent, capabilities: lockUsagePrices(dir, rows, capabilities) }
}

/** 注册概览、余额对账和中间价查询路由。概览带 `rmb=1` 时用汇率另算按人民币的统计（当天没有记录就取一次，取不到用最近一次的，见 usage-rate.js）。@param {object} scope 已鉴权的 connection 作用域。@param {object} options store、dir、getConfig 和可选 getCapabilities / now 时钟 / fetchImpl / listProviders 替身；listProviders 返回 DSH 提供商服务的 registered 和 directory，默认问作用域里的 llm 服务。@returns {function():void} 注销函数。 */
export function applyUsageRoutes(scope, { store, dir, getConfig, getCapabilities, now = Date.now, fetchImpl, listProviders = () => usageProviderDirectory(scope, dir) }) {
  // 同一摘要版本、同一分组、同一小时与同一配置/汇率下复用概览计算结果，仅更新时间戳与当前时段。
  const overviewCache = new Map()
  let rateFailedAt = -Infinity
  const MAX_OVERVIEW_CACHE = 8
  const disposers = ['overview', 'cost'].map(kind => scope.connection.fetch.register({
    path: `/api/dsh-workbench.usage.${kind}`,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async request => {
      try {
        const params = new URL(request.url).searchParams
        const allowed = kind === 'overview' ? ['group', 'rmb'] : ['providers', 'since']
        for (const key of params.keys()) if (!allowed.includes(key) || params.getAll(key).length !== 1) return error('invalid-query', 400)
        const config = getConfig()
        let options
        if (kind === 'overview') {
          const group = params.get('group') ?? 'all'
          if (!['all', 'other', ...config.groups.map(g => g.id)].includes(group)) return error('invalid-group', 400)
          // 页面带 rmb=1：用汇率另算按人民币的统计，并把用的记录带回；一条汇率记录都没有时 rmb 是 null，照旧分币种。
          const rmb = params.get('rmb')
          if (rmb !== null && rmb !== '1') return error('invalid-query', 400)
          options = { group, now: now(), rmb: null }
          if (rmb === '1') {
            // 全页按人民币写：本机当天有记录就用；没有就取一次并存下；取不到用最近一次记下的（不管哪一天）；从没记下过才分币种。取失败后 10 分钟内不再出网。
            let record = await readUsdCnyRate(dir, options.now)
            if (record === null) {
              if (options.now - rateFailedAt >= RATE_RETRY_MS) {
                try { record = await ensureUsdCnyRate({ dir, fetchImpl, signal: request.signal, now }) } catch (failure) { if (failure?.reason !== 'aborted') rateFailedAt = options.now }
              }
              record ??= await readUsdCnyRate(dir, options.now, { allowStale: true })
            }
            if (record !== null) options.rmb = { rate: record.rate, date: record.date, day: record.day, fetchedAt: record.fetchedAt }
          }
        } else {
          const providers = params.get('providers')?.split(','), text = params.get('since')
          if (!providers?.length || providers.some(p => !/^[\w./-]+$/.test(p)) || text === null || !/^\d+$/.test(text) || !Number.isSafeInteger(Number(text)) || Number(text) > 8640000000000000) return error('invalid-query', 400)
          options = { providers: [...new Set(providers)], since: Number(text), now: now() }
        }
        await initializeUsagePrices(dir, getCapabilities?.(), options.now)
        const digests = await store.refresh(request.signal)
        const activeCapabilities = getCapabilities?.()
        if (kind === 'cost') {
          options.capabilities = priceSnapshot(dir, digests, activeCapabilities, options.now).capabilities
          return json(buildCost(digests, config, options))
        }
        let data
        let priceHistoryMissing = false
        let priceHistoryMissingDates = []
        if (typeof store.version === 'function') {
          const clock = calendar(config.timeZone)(options.now)
          const rmbKey = options.rmb ? `${options.rmb.day}:${options.rmb.rate}:${options.rmb.date}` : ''
          const cacheKey = `${store.version()}|${options.group}|${usageHourStart(options.now, clock)}|${rmbKey}|${store.unreadable()}`
          const hit = overviewCache.get(cacheKey)
          const priceState = usagePriceStateKey(dir)
          if (hit !== undefined && priceState !== null && hit.data.generated <= options.now && options.now < hit.nextEvent
            && hit.config === config && hit.capabilities === activeCapabilities && hit.priceState === priceState) {
            priceHistoryMissing = hit.priceHistoryMissing
            priceHistoryMissingDates = hit.priceHistoryMissingDates ?? []
            data = { ...hit.data, rmb: options.rmb, generated: options.now, nowHm: clock.hm, period: peakPeriod(options.now, config) }
          } else {
            const { capabilities, nextEvent } = priceSnapshot(dir, digests, activeCapabilities, options.now)
            options.capabilities = capabilities
            priceHistoryMissing = capabilities?.priceHistoryMissing === true
            priceHistoryMissingDates = capabilities?.priceHistoryMissingDates ?? []
            data = buildOverview(digests, config, options)
            if (overviewCache.size >= MAX_OVERVIEW_CACHE) overviewCache.clear()
            if (!capabilities?.priceWriteFailed) overviewCache.set(cacheKey, { config, nextEvent, capabilities: activeCapabilities, priceState: usagePriceStateKey(dir), priceHistoryMissing, priceHistoryMissingDates, data })
          }
        } else {
          options.capabilities = priceSnapshot(dir, digests, activeCapabilities, options.now).capabilities
          priceHistoryMissing = options.capabilities?.priceHistoryMissing === true
          priceHistoryMissingDates = options.capabilities?.priceHistoryMissingDates ?? []
          data = buildOverview(digests, config, options)
        }
        const breakdown = Object.values(data.breakdown ?? {}).flat()
        return json({ ...data, priceHistoryMissing, priceHistoryMissingDates, unreadable: store.unreadable(), providerNames: await usageProviderNames([...data.status.map(item => item.p), ...(data.apiCost?.providers ?? []).map(item => item.provider), ...(data.breakdown?.providers ?? []).map(row => row.name), ...breakdown.flatMap(row => row.providers ?? [])], listProviders) })
      } catch {
        return error(request.signal.aborted ? 'request-aborted' : 'usage-read-failed', request.signal.aborted ? 499 : 500)
      }
    },
  }))
  disposers.push(applyUsageRateRoute(scope, { dir, now, fetchImpl }))
  return () => { for (const dispose of disposers) dispose() }
}
