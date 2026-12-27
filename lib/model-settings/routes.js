/** 模型设置的宿主端接口，从 index.js 拆出来：这里不 import DSH 的包，DSH 的服务和消息构造都由调用方给，测试可以直接注册假的上下文。 */
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { ownCompanion } from './companion.js'
import { writeWithoutMissing } from './missing-models.js'
import { plainJsonResponse as json, jsonResponse as noStoreJson, workbenchDataDir } from '../data-dir.js'
import { beforeAdoptUsagePrices } from '../usage-prices-store.js'
import { runCheck, checkRequestOf } from './check.js'
import { catalogApiOf, catalogModelsOf, discoverRequestOf, runCatalogProtocols, runDiscover } from './discover.js'
import { defaultModelRequestOf, setDefaultModel } from './default-model.js'
import { createCapabilitiesStore, disabledProviderStore } from './capabilities-store.js'

const providerReadError = Symbol('provider storage unavailable')
const PI_ROW = 'llm-pi-ai'

function providerRequest(body) {
  if (body?.action === 'list') return { action: 'list', credentialRef: body.credentialRef }
  const { provider, action, revision, stamp, confirmedModel } = body ?? {}
  if (!['enable', 'disable', 'delete'].includes(action) || !Number.isSafeInteger(revision)) return
  if (typeof provider !== 'string' || !provider || ['deepseek-official', 'deepseek-account', '__proto__'].includes(provider)) return
  return { provider, action, revision, stamp, confirmedModel }
}

// 停用多家时仍按完整目录记位置。恢复时只插回本组，其他停用的线路不会顺带上线。
function providerOrder(active, saved) {
  const order = Object.keys(active)
  const missing = Object.values(saved).flatMap(group => Object.entries(group.positions))
    .filter(([id]) => !Object.hasOwn(active, id)).sort((a, b) => a[1] - b[1])
  for (const [id, index] of missing) order.splice(index, 0, id)
  return order
}

function groupStamp(group) {
  return group && createHash('sha256').update(JSON.stringify(group)).digest('hex')
}

/** 页面只需要目录、凭据引用名和版本。请求头等完整设置始终留在宿主。 */
function providerList(saved, active) {
  return {
    ok: true, order: providerOrder(active, saved),
    saved: Object.entries(saved).map(([provider, group]) => ({
      provider, stamp: groupStamp(group),
      routes: Object.entries(group.routes).map(([id, { apiKeyEnv, displayName, api, baseURL }]) =>
        ({ provider: id, apiKeyEnv, displayName, api, baseURL })),
    })),
  }
}

const providerConflict = Symbol('provider conflict')

/** 只按删除规则收集用户层原值，不能把默认值或手写的同名线路带进去。 */
function providerGroup(provider, current, directory, saved) {
  const profiles = current.user.providers ?? {}
  const entry = directory.find(item => item.provider === provider)
  if (entry?.settingsNs !== PI_ROW || !Object.hasOwn(profiles, provider)) throw providerConflict
  const routes = Object.fromEntries(Object.entries(profiles).filter(([id, profile]) =>
    id === provider || (!entry.declared && ownCompanion(id, profile, origin => origin === provider))))
  const ids = Object.keys(routes)
  if (ids.some(id => Object.hasOwn(current.base?.providers ?? {}, id))) throw providerConflict
  const order = providerOrder(profiles, saved)
  return { routes, positions: Object.fromEntries(ids.map(id => [id, order.indexOf(id)])) }
}

/** 每次都从磁盘读最新的整表，只改目标组。读失败不能退回空表。 */
function readGroups(store) {
  const groups = store?.read()
  if (!groups) throw providerReadError
  return groups
}

/**
 * 停用先存后移，启用先写回再清理。DSH 同步配置并获得写锁后再复核版本和目标。
 * 停用期间 DSH 可能升级，目录去掉了留存设置中的型号。启用时移除这些型号，在回答的 removed 中列出；固定的模型列表没有可用的型号时不启用，回答 reason: 'models'。
 */
async function changeProvider(ctx, request, store) {
  const { provider, action, revision, stamp, confirmedModel } = request
  const editor = ctx.get('configEditor')
  const pi = editor?.configuration().find(item => item.entry.options.id === PI_ROW)?.entry
  if (action === 'list') return providerList(readGroups(store), pi?.options.config?.providers ?? {})

  const settings = ctx.get('settings')
  const llm = ctx.get('llm')
  const defaults = ctx.get('agentDefaultModel')
  if (!pi || !settings) throw providerConflict
  const view = expected => {
    const current = settings.describe().find(item => item.ns === PI_ROW)
    if (!current || (expected !== undefined && current.revision !== expected)) throw providerConflict
    if (Object.hasOwn(current.base?.providers ?? {}, provider)) throw providerConflict
    return current
  }
  const checkSaved = expected => {
    const groups = readGroups(store)
    const group = Object.hasOwn(groups, provider) ? groups[provider] : undefined
    if (groupStamp(group) !== expected) throw providerConflict
    return groups
  }

  const groups = checkSaved(stamp)
  if (action === 'disable') {
    const snapshot = saved => {
      const group = providerGroup(provider, view(revision), llm.listConfigurableProviders(), saved)
      const selection = defaults?.currentSelection()
      if (selection && Object.hasOwn(group.routes, selection.provider) && selection.model !== confirmedModel) throw providerConflict
      return group
    }
    const copy = snapshot(groups)
    store.write({ ...groups, [provider]: copy })
    await editor.edit(pi, raw => {
      const saved = checkSaved(groupStamp(copy))
      if (!isDeepStrictEqual(snapshot(saved).routes, copy.routes)) throw providerConflict
      const providers = { ...raw.providers }
      for (const id of Object.keys(copy.routes)) delete providers[id]
      return { ...raw, providers }
    })
    return { ok: true }
  }

  if (!Object.hasOwn(groups, provider)) throw providerConflict
  const group = groups[provider]
  // 两边都有时以生效配置为准。启用中断后重试只清副本，绝不把旧值再写一次。
  const restoring = action === 'enable' && !Object.hasOwn(view(revision).user.providers ?? {}, provider)
  const restored = !restoring ? undefined : await writeWithoutMissing(group.routes, routes => editor.edit(pi, raw => {
    const saved = checkSaved(stamp)
    const current = view(revision)
    const active = raw.providers ?? {}
    for (const id of Object.keys(routes)) {
      if (Object.hasOwn(current.value.providers ?? {}, id) || Object.hasOwn(active, id)) throw providerConflict
    }
    const combined = { ...active, ...routes }
    const order = providerOrder(active, saved).filter(id => Object.hasOwn(combined, id))
    return { ...raw, providers: Object.fromEntries(order.map(id => [id, combined[id]])) }
  }))
  if (restored?.empty) return { ok: false, reason: 'models', models: restored.removed }
  const active = view(restoring ? undefined : revision).user.providers ?? {}
  if (action === 'delete') {
    if (Object.hasOwn(active, provider)) throw providerConflict
  } else {
    for (const [id, profile] of Object.entries(restored?.routes ?? group.routes)) {
      if (!Object.hasOwn(active, id) || (restoring && !isDeepStrictEqual(active[id], profile))) throw providerConflict
    }
  }
  const latest = checkSaved(stamp)
  delete latest[provider]
  store.write(latest)
  return { ok: true, ...restored?.removed.length > 0 ? { removed: restored.removed } : {} }
}

const UPSTREAM_ERROR_CODES = new Set(['network', 'http', 'size', 'json', 'validation', 'disallowed'])

function capabilitiesErrorStatus(error) {
  if (error?.code === 'timeout') return 504
  if (UPSTREAM_ERROR_CODES.has(error?.code)) return 502
  return 500
}

/**
 * 读请求体并校验；不合法时返回 400 的回答。
 * @param {Request} request 请求。
 * @param {(body: unknown) => object | undefined} parse 校验函数。
 * @returns {Promise<{ value: object } | { response: Response }>} 合法的请求或回答。
 */
async function bodyOf(request, parse) {
  let body
  try {
    body = await request.json()
  } catch {
    // 请求体不是 JSON：按参数错误回答，不往下走。
    return { response: json({ ok: false, reason: 'other', message: 'invalid request body' }, 400) }
  }
  const value = parse(body)
  return value === undefined ? { response: json({ ok: false, reason: 'other', message: 'invalid request' }, 400) } : { value }
}

/**
 * 注册宿主端接口。它们挂在 DSH 共用的 `/api` 通道上：进来之前已经过了 Host/Origin 校验和登录状态（`connection.admit`，和 `requestRejection` 同一套），而且只接受本人。
 * - `POST /api/dsh-workbench.model-settings.providers`：读取停用的线路、切换提供商、删除停用设置。
 * - `POST /api/dsh-workbench.model-settings.check`：检查连接。
 * - `POST /api/dsh-workbench.model-settings.discover`：目录里的提供商向提供商请求一次模型列表。只收 Provider ID，密钥在这里读、这里用完。
 * - `POST /api/dsh-workbench.model-settings.catalog-protocols`：协议混合的提供商加目录外模型要的目录信息，只读安装包目录。
 * - `POST /api/dsh-workbench.model-settings.default-model`：设为默认模型。
 * - `GET /api/dsh-workbench.model-capabilities`：返回当前生效的能力数据（缓存比随包新时用缓存，否则用随包）与 `{ generated, source }`；不联网。
 * - `POST /api/dsh-workbench.model-capabilities/refresh`：按需现抓 models.dev 与 OpenRouter、校验并原子写缓存，返回同样格式；失败返回 `{ error }`，原数据不动。
 * - `POST /api/dsh-workbench.model-capabilities/open`：页面打开通知；宿主按配置与持久尝试时间决定刷新，失败返回原数据。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文。
 * @param {{ createUserMessage: Function, BlockAssembler: new () => object }} protocol DSH 的消息构造和流累积（检查连接用）。
 * @param {{ config?: object, capabilities?: { get: () => object, refresh: () => Promise<object>, maybeRefresh: () => Promise<object>, dispose: () => void }, capabilitiesOptions?: object }} [options] 行配置或测试注入的能力存储。
 */
export function registerRoutes(ctx, protocol, options = {}) {
  const capabilityOptions = options.capabilitiesOptions ?? {}
  const capabilityDataDir = capabilityOptions.dir ?? workbenchDataDir(capabilityOptions.env ?? process.env)
  ctx.inject(['connection'], (scope) => {
    const capabilities = options.capabilities ?? createCapabilitiesStore({
      config: options.config,
      ...capabilityOptions,
      beforeAdopt: previous => beforeAdoptUsagePrices(capabilityDataDir, previous),
    })
    const lifetime = new AbortController()
    const callSignal = request => AbortSignal.any([request.signal, lifetime.signal])
    scope.effect(() => () => { lifetime.abort(); capabilities.dispose() }, '@miint-sunny/dsh-workbench/model-settings: capabilities store')

    const route = (name, handle) => scope.effect(() => scope.connection.fetch.register({
      path: `/api/dsh-workbench.model-settings.${name}`, methods: ['POST'], requestBody: 'buffered',
      fetch: async (request) => {
        try {
          return await handle(request)
        } catch (error) {
          return json({ ok: false, reason: 'other', message: (error instanceof Error ? error.message : String(error)).slice(0, 300) }, 500)
        }
      },
    }), `@miint-sunny/dsh-workbench/model-settings: ${name} route`)
    // DSH 的打码预览无法区分所有修改。只在内存中记录变更顺序，宿主重启后旧版本失效。
    const session = randomUUID()
    let sequence = 0
    const changes = new Map()
    scope.on?.('credentials/reference-updated', ref => { changes.set(ref, ++sequence) })
    route('providers', async request => {
      const parsed = await bodyOf(request, providerRequest)
      if ('response' in parsed) return parsed.response
      const credentialClock = parsed.value.action === 'list'
        ? { session, sequence, lastChange: changes.get(parsed.value.credentialRef) ?? 0 } : undefined
      try {
        const store = disabledProviderStore(ctx, capabilityDataDir)
        if (!store) throw providerReadError
        const run = () => changeProvider(ctx, parsed.value, store)
        if (parsed.value.action !== 'list') return noStoreJson(await store.run(run))
        return noStoreJson({ ...await run(), credentialClock })
      } catch (error) {
        return noStoreJson({ ok: false, credentialClock, reason: error === providerConflict ? 'conflict' : error === providerReadError ? 'read' : 'write' })
      }
    })
    route('check', async (request) => {
      const parsed = await bodyOf(request, checkRequestOf)
      if ('response' in parsed) return parsed.response
      const llm = ctx.get('llm')
      if (llm === undefined) return json({ ok: false, reason: 'other', message: 'DSH LLM service is unavailable' }, 503)
      return json(await runCheck(llm, protocol, parsed.value, callSignal(request)))
    })
    route('discover', async (request) => {
      const parsed = await bodyOf(request, discoverRequestOf)
      if ('response' in parsed) return parsed.response
      const llm = ctx.get('llm')
      if (llm === undefined) return json({ ok: false, reason: 'other', message: 'DSH LLM service is unavailable' }, 503)
      const credentials = ctx.get('credentials')
      return json(await runDiscover({
        describeSettings: () => ctx.get('settings')?.describe() ?? [],
        listDirectory: () => llm.listConfigurableProviders(),
        // 用 DSH 的凭据服务读，和 DSH 自己发模型请求时一样；不直接读凭据文件。
        ...credentials === undefined ? {} : { resolveCredential: async ref => (await credentials.resolve(ref))?.value },
        discoverModels: (ns, discovery, signal) => llm.discoverModels(ns, discovery, signal),
        catalogApi: catalogApiOf,
        now: () => Date.now(),
      }, parsed.value, { signal: callSignal(request) }))
    })
    // 协议混合的提供商加目录外模型时要的目录信息：只读安装包目录，不读密钥、不发请求。
    route('catalog-protocols', async (request) => {
      const parsed = await bodyOf(request, discoverRequestOf)
      if ('response' in parsed) return parsed.response
      const llm = ctx.get('llm')
      if (llm === undefined) return json({ ok: false, reason: 'other', message: 'DSH LLM service is unavailable' }, 503)
      return json(await runCatalogProtocols({
        describeSettings: () => ctx.get('settings')?.describe() ?? [],
        listDirectory: () => llm.listConfigurableProviders(),
        catalogModels: provider => catalogModelsOf(provider),
        describeCredentials: refs => ctx.get('credentials')?.describe?.(refs),
      }, parsed.value))
    })
    route('default-model', async (request) => {
      const parsed = await bodyOf(request, defaultModelRequestOf)
      if ('response' in parsed) return parsed.response
      const llm = ctx.get('llm')
      const defaults = ctx.get('agentDefaultModel')
      if (llm === undefined || defaults === undefined) return json({ ok: false, reason: 'notSavable' })
      return json(await setDefaultModel({
        canSave: () => ctx.get('configEditor') !== undefined,
        currentSelection: () => defaults.currentSelection(),
        resolveCallConfig: config => llm.resolveCallConfig(config),
        saveSelection: selection => defaults.saveSelection(selection),
      }, parsed.value))
    })

    scope.effect(() => scope.connection.fetch.register({
      path: '/api/dsh-workbench.model-capabilities',
      methods: ['GET'],
      // DSH 的 HTTP 桥按 requestBody 决定怎么读请求体：缺了它 GET 会被当成流式请求，真实运行时回 400。
      requestBody: 'buffered',
      fetch: async (request) => {
        if (request.method !== 'GET') return noStoreJson({ error: 'method not allowed' }, 405)
        try {
          return noStoreJson(capabilities.get(), 200)
        } catch (error) {
          return noStoreJson({ error: (error instanceof Error ? error.message : String(error)).slice(0, 500) }, 500)
        }
      },
    }), '@miint-sunny/dsh-workbench/model-settings: model-capabilities route')

    scope.effect(() => scope.connection.fetch.register({
      path: '/api/dsh-workbench.model-capabilities/open',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        if (request.method !== 'POST') return noStoreJson({ error: 'method not allowed' }, 405)
        return noStoreJson(await capabilities.maybeRefresh(), 200)
      },
    }), '@miint-sunny/dsh-workbench/model-settings: model-capabilities open route')

    scope.effect(() => scope.connection.fetch.register({
      path: '/api/dsh-workbench.model-capabilities/refresh',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        if (request.method !== 'POST') return noStoreJson({ error: 'method not allowed' }, 405)
        try {
          return noStoreJson(await capabilities.refresh(), 200)
        } catch (error) {
          return noStoreJson(
            { error: (error instanceof Error ? error.message : String(error)).slice(0, 500) },
            capabilitiesErrorStatus(error),
          )
        }
      },
    }), '@miint-sunny/dsh-workbench/model-settings: model-capabilities refresh route')
  })
}
