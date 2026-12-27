/** 页面数据：提供商目录、设置命名空间、凭据状态和模型目录拼成一份快照，再加上这次打开设置后的检查结果。读取顺序照 DSH 内置模型页（MIT，见 NOTICE）。 */

/** 只补目录和凭据引用，不能把停用设置合进可写的 llm-pi-ai 快照。 */
function withDisabledProviders(directory, namespace, { saved = [], order = [] }) {
  const entries = [...directory]
  const profiles = new Map()
  const groups = new Map()
  const live = namespace?.value.providers ?? {}
  for (const group of saved) {
    groups.set(group.provider, group)
    if (Object.hasOwn(live, group.provider)) continue
    for (const profile of group.routes) {
      const { provider, displayName, baseURL } = profile
      if (Object.hasOwn(live, provider)) continue
      profiles.set(provider, profile)
      const index = entries.findIndex(item => item.provider === provider)
      if (index >= 0) {
        const entry = entries[index]
        entries[index] = { ...entry, displayName: displayName ?? entry.displayName }
      } else {
        // 自定义线路在官方目录中按配置顺序排在内置目录后面。
        const next = entries.findIndex(item => item.declared && order.indexOf(item.provider) > order.indexOf(provider))
        entries.splice(next < 0 ? entries.length : next, 0, {
          provider, displayName: displayName ?? provider, defaultBaseURL: baseURL, declared: true,
          settingsNs: 'llm-pi-ai', settingsPath: ['providers', provider],
        })
      }
    }
  }
  return { entries, profiles, groups }
}

// 只保留描述和变更序号。一次编辑沿用首次输入或点清除时看到的版本。
const keyChanged = Symbol('credential changed')
const keyUseChanged = Symbol('credential users changed')

function credentialVersionOf(snapshot, ref) {
  const info = snapshot.verifiedKey?.ref === ref ? snapshot.verifiedKey.info : credentialInfoOf(snapshot.rows, ref)
  const changes = snapshot.credentialChanges
  return {
    ref, clock: snapshot.credentialClock, configured: info?.configured,
    push: Math.max(changes?.get(ref) ?? 0, changes?.get(undefined) ?? 0),
    description: JSON.stringify([info?.configured, info?.source, info?.writable, info?.masked, info?.revision]),
  }
}

function credentialChanged(snapshot, before) {
  const current = credentialVersionOf(snapshot, before.ref)
  const clock = current.clock
  if (current.push !== before.push || current.description !== before.description) return true
  // 旧宿主不提供序号。两次读取都没有序号时，仍按凭据描述和收到的通知复核。
  if (!clock || !before.clock) return clock !== before.clock
  return clock.session !== before.clock.session || clock.ref !== before.ref || clock.lastChange > before.clock.sequence
}

/**
 * 建一份页面数据。停用的线路由宿主按 profile 单独保存。
 * @param {object} ctx 客户端上下文（需要 remote、configForms、settingsSchema）。
 * @returns {object} 快照、订阅、刷新和写入操作。
 */
function createModelsStore(ctx) {
  const schema = ctx.settingsSchema
  const describe = ctx.configForms.describe()
  let state = { status: 'idle', error: null, credentialError: false, catalogError: false, writable: false, rows: [], namespaces: new Map(), catalog: undefined, checks: new Map(), capabilities: undefined }
  const listeners = new Set()
  const publish = (patch) => {
    state = { ...state, ...patch }
    for (const listener of listeners) listener()
  }
  let generation = 0
  let dirty = false
  let credentialVersion = 0
  const credentialChanges = new Map()
  let capabilityVersion = 0
  let pending = []
  let disabledDirectory = {}
  let lastCredentials = {}

  const fail = (message, settingsError = false) => publish({ status: 'error', error: message, settingsError })
  const settle = (current, finish) => {
    if (current !== generation) return
    const waiting = pending
    pending = []
    for (const load of waiting) finish(load)
  }

  async function read(current, refreshSettings, credentialRef) {
    if (state.status !== 'ready') publish({ status: 'loading', error: null })
    // 镜像刷新失败时仍保留上次的视图，ensure 不会主动重读。
    const refresh = describe.load && (refreshSettings || describe.getSnapshot().error != null)
    const [registered, declared, stored] = await Promise.all([
      ctx.remote.llm.listProviders(), ctx.remote.llm.listConfigurableProviders(),
      post('providers', { action: 'list', credentialRef }), refresh ? describe.load() : describe.ensure(),
    ])
    if (current !== generation) return
    if (!registered.ok) return fail(registered.error.message)
    if (!declared.ok) return fail(declared.error.message)
    const mirrored = describe.getSnapshot()
    if (mirrored.error != null || !mirrored.view) return fail(mirrored.error, true)
    const namespaces = new Map(mirrored.view.namespaces.map(view => [view.ns, view]))
    const piAi = namespaces.get('llm-pi-ai')
    const providerReadError = stored.ok !== true || !Array.isArray(stored.saved)
    const directory = providerReadError ? disabledDirectory : stored
    const { entries, profiles, groups } = withDisabledProviders(declared.value, piAi, directory)
    let rows = joinDirectory(registered.value, entries).map((entry) => {
      const namespace = namespaces.get(entry.settingsNs)
      const disabled = profiles.has(entry.provider)
      const profile = disabled ? profiles.get(entry.provider) : namespace && schema.getPath(namespace.value, entry.settingsPath)
      const ref = entry.provider === 'deepseek-account' || typeof profile !== 'object' || profile === null ? undefined : profile.apiKeyEnv
      const baseURL = typeof profile === 'object' && profile !== null && typeof profile.baseURL === 'string' ? profile.baseURL : undefined
      const api = typeof profile === 'object' && profile !== null && typeof profile.api === 'string' ? profile.api : undefined
      return {
        // 手工声明的路由没有目录给的默认地址，卡片的域名从它自己的 API 地址来。
        entry: baseURL === undefined || entry.defaultBaseURL !== undefined ? entry : { ...entry, defaultBaseURL: baseURL },
        disabled, savedGroup: groups.get(entry.provider),
        configured: namespace !== undefined && (entry.settingsPath.length === 0 || profile !== undefined),
        removable: namespace !== undefined && entry.settingsPath.length > 0
          && (disabled || schema.hasPath(namespace.user, entry.settingsPath)) && !schema.hasPath(namespace.base, entry.settingsPath),
        apiKeyEnv: typeof ref === 'string' && ref.length > 0 ? ref : undefined,
        // 协议：Gemini API 没有密钥不能用，列表状态要按它判断。
        ...api === undefined ? {} : { api },
      }
    })
    // 协议混合的提供商的伴随条目：列表上并进原提供商，凭据名的判断视同原提供商。
    rows = markCompanions(rows, route => profiles.get(route) ?? (piAi && schema.getPath(piAi.value, ['providers', route])))
    let catalog = state.catalog
    let catalogError = false
    try {
      const answer = await ctx.remote.models.catalog()
      if (answer.ok && Array.isArray(answer.value?.groups)) catalog = answer.value
      else catalogError = true
    } catch { catalogError = true }
    if (current !== generation) return
    const accountAvailable = catalog !== undefined && catalog.groups.some(group => group.id === 'deepseek-account' && group.models.length > 0)
    rows = rows.map(row => row.entry.provider === 'deepseek-account' ? { ...row, accountAvailable } : row)
    const refs = [...new Set(rows.filter(row => row.entry.provider !== 'deepseek-account').flatMap(row =>
      row.apiKeyEnv === undefined ? [deriveKeyRef(row.entry.provider), ...row.entry.nativeAuth?.env ?? []] : [row.apiKeyEnv]))]
    // 删除提供商后，原凭据名可能已不在任何一行中。
    if (credentialRef && !refs.includes(credentialRef)) refs.push(credentialRef)
    const credentials = {}
    let credentialError = false
    for (let index = 0; index < refs.length; index += 64) {
      const batch = refs.slice(index, index + 64)
      const response = await operations.describeCredentials(batch)
      if (current !== generation) return
      if (!response.ok || batch.some(ref => typeof response.value?.[ref]?.configured !== 'boolean')) {
        credentialError = true
        break
      }
      Object.assign(credentials, response.value)
    }
    // 分批读取时有一批失败，旧预览只供显示，不能用于判断能否写入。
    const known = credentialError ? lastCredentials : credentials
    rows = rows.filter(row => row.entry.provider !== 'deepseek-account' || row.accountAvailable === true).map((row) => {
      if (row.entry.provider === 'deepseek-account') return row
      const named = row.apiKeyEnv === undefined ? undefined : known[row.apiKeyEnv]
      const derived = row.apiKeyEnv !== undefined ? undefined : known[deriveKeyRef(row.entry.provider)]
      const checked = row.apiKeyEnv === undefined ? row.entry.nativeAuth?.env ?? [] : [row.apiKeyEnv]
      return {
        ...row,
        ...named === undefined ? {} : { credential: named },
        ...derived === undefined ? {} : { derivedCredential: derived },
        ...!credentialError ? { credentialChecks: Object.fromEntries(checked.flatMap(ref => credentials[ref] === undefined ? [] : [[ref, credentials[ref]]])) } : {},
      }
    })
    // 只比对检查所用的配置与凭据描述。密钥变更推送不一定能从打码预览看出。
    const checks = new Map()
    for (const row of rows) {
      const { provider, settingsNs, settingsPath, defaultBaseURL } = row.entry
      const ns = namespaces.get(settingsNs)
      const profile = ns && schema.getPath(ns.value, settingsPath)
      const group = catalog?.groups.find(item => item.id === provider)
      row.checkInput = JSON.stringify([
        profile?.baseURL ?? defaultBaseURL, row.api, row.apiKeyEnv, row.entry.nativeAuth?.env,
        Array.isArray(profile?.models) ? profile.models.map(model => [model?.id, model?.api]) : [],
        group?.models.map(model => model.id), catalog?.default?.provider === provider ? catalog.default.model : undefined,
        credentialVersion, row.credential, row.derivedCredential, row.credentialChecks,
      ])
      const previous = state.checks.get(provider)
      if (previous && previous.input === row.checkInput && !credentialError && !catalogError) checks.set(provider, previous)
    }
    disabledDirectory = directory
    if (!credentialError) lastCredentials = credentials
    const credentialClock = stored.credentialClock ? { ...stored.credentialClock, ref: credentialRef }
      : providerReadError ? state.credentialClock : undefined
    const verifiedKey = credentialRef && { ref: credentialRef, info: known[credentialRef] }
    publish({ status: 'ready', error: null, settingsError: false, credentialError, catalogError, providerReadError,
      writable: mirrored.view.writable, rows, namespaces, catalog, checks, verifiedKey, credentialClock, credentialChanges: new Map(credentialChanges) })
  }

  /** 刷新一次；同时在等的调用都在最新一次读完后结束。 */
  function load({ refreshSettings = true, credentialRef } = {}) {
    dirty = false
    const current = ++generation
    return new Promise((resolve, reject) => {
      credentialRef ??= pending.at(-1)?.credentialRef
      pending.push({ resolve, reject, credentialRef })
      read(current, refreshSettings, credentialRef).then(() => settle(current, load => load.resolve()), error => {
        if (current === generation) fail(error instanceof Error ? error.message : String(error))
        settle(current, load => load.resolve())
      })
    })
  }

  const message = error => error instanceof Error ? error.message : String(error)
  /** 调插件宿主端的接口；回答不是 JSON 时按「其他」报。 */
  const post = async (name, body) => {
    try {
      const response = await fetch(`api/dsh-workbench.model-settings.${name}`, {
        method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      })
      const answer = await response.json()
      return typeof answer === 'object' && answer !== null ? answer : { ok: false, reason: 'other', message: `HTTP ${response.status}` }
    } catch (error) { return { ok: false, reason: 'other', message: message(error) } }
  }
  /**
   * 能力数据的两个接口：GET 读当前生效的数据，永远不联网；POST 现抓一次（models.dev 和 OpenRouter）。
   * 失败时带上原因（上游原话或 HTTP 状态码），不抛错；现抓失败不会动原来的缓存。
   * @param {string} path 接口地址。
   * @param {'GET' | 'POST'} method 请求方法。
   * @returns {Promise<{ ok: true, data: object } | { ok: false, message: string }>} 能力数据或失败原因。
   */
  const capabilitiesCall = async (path, method, body = {}) => {
    try {
      const response = await fetch(path, { method, credentials: 'same-origin', ...method === 'GET' ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } })
      const answer = await response.json().catch(() => undefined)
      if (response.ok && typeof answer === 'object' && answer !== null) return { ok: true, data: answer }
      return { ok: false, message: typeof answer?.error === 'string' && answer.error.length > 0 ? answer.error : `HTTP ${response.status}` }
    } catch (error) { return { ok: false, message: message(error) } }
  }
  const operations = {
    capabilities: () => capabilitiesCall('api/dsh-workbench.model-capabilities', 'GET'),
    openCapabilities: () => capabilitiesCall('api/dsh-workbench.model-capabilities/open', 'POST'),
    refreshCapabilities: () => capabilitiesCall('api/dsh-workbench.model-capabilities/refresh', 'POST'),
    async describeCredentials(refs) {
      if (refs.length === 0) return { ok: true, value: {} }
      try {
        const response = await ctx.remote.credentials.describe(refs)
        return response.ok ? { ok: true, value: response.value } : { ok: false, message: response.error.message }
      } catch (error) { return { ok: false, message: message(error) } }
    },
    async storeCredential(ref, value, { createOnly, unavailable, locked = false, binding, revision } = {}) {
      const write = async () => {
        if (createOnly) {
          const answer = await operations.describeCredentials([ref])
          if (!answer.ok || answer.value?.[ref]?.configured !== false) {
            return binding && !locked && answer.value?.[ref]?.configured === true ? keyChanged : unavailable
          }
        }
        // 等锁、发布设置、迁移默认模型期间，其他入口都可能改过引用。
        if (binding) {
          await load({ credentialRef: ref })
          const ns = state.namespaces.get(binding.ns)
          const row = state.rows.find(item => item.entry.provider === binding.provider)
          if (locked && createOnly && state.verifiedKey?.ref === ref && state.verifiedKey.info?.configured === true) return unavailable
          if (!credentialSnapshotReady(state) || !ns || !row?.configured
            || ns.revision !== revision || row.entry.settingsNs !== ns.ns || keyRefOf(row) !== ref
            || JSON.stringify(row.entry.settingsPath) !== JSON.stringify(binding.path)
            || JSON.stringify(binding.usersOf(state.rows, row, ns).sort()) !== binding.users
            || (createOnly && credentialInfoOf(state.rows, ref)?.configured !== false)) return binding.changed
          if (binding.version && (binding.version.ref !== ref || credentialChanged(state, binding.version))) return keyChanged
        }
        const response = await ctx.remote.credentials.set(ref, value)
        return response.ok ? undefined : response.error.message
      }
      try {
        return await (locked ? write() : withCredentialLock(ref, write))
      } catch (error) { return message(error) }
    },
    async removeCredential(ref, version) {
      try {
        if (!version || version.ref !== ref || credentialChanged(state, version)) return keyChanged
        const response = await ctx.remote.credentials.unset(ref)
        return response.ok ? undefined : response.error.message
      } catch (error) { return message(error) }
    },
    async writeSettings(ns, ops, revision) {
      try {
        const response = await ctx.remote.settings.mutate(ns, ops, revision)
        if (response.ok) return { kind: 'written', view: response.value }
        // rejected：DSH 收到请求、校验后拒绝。连接中断、超时等没有这一项。
        return response.error.code === 'settings/conflict'
          ? { kind: 'conflict', message: response.error.message }
          : { kind: 'refused', message: response.error.message, ...response.error.code === 'settings/rejected' ? { rejected: true } : {} }
      } catch (error) { return { kind: 'refused', message: message(error) } }
    },
    async discoverModels(ns, request) {
      try {
        const response = await ctx.remote.llm.discoverModels(ns, request)
        return response.ok ? { kind: 'found', models: response.value } : { kind: 'refused', message: response.error.message }
      } catch (error) { return { kind: 'refused', message: message(error) } }
    },
    async changeProvider(request) {
      const answer = await post('providers', request)
      await describe.load?.()
      return answer
    },
    check: (provider, model) => post('check', { provider, model }),
    /** 目录里的提供商向提供商请求一次模型列表。只传 Provider ID：地址、协议和密钥都由宿主端从已保存的配置和凭据里取，密钥不到浏览器。 */
    discoverLive: provider => post('discover', { provider }),
    /** 设为默认模型：宿主端调用 DSH 自己的 agentDefaultModel.saveSelection。 */
    setDefaultModel: (provider, model) => post('default-model', { provider, model }),
    /** 协议混合的提供商加目录外模型要的目录信息：宿主端只读安装包目录，不读密钥、不发请求。 */
    catalogProtocols: provider => post('catalog-protocols', { provider }),
  }

  return {
    schema,
    operations,
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      if (dirty) void load({ refreshSettings: false })
      return () => { listeners.delete(listener) }
    },
    load,
    /** 每次打开页面通知宿主一次；是否过期、是否抓取由宿主决定，失败继续用已有数据。 */
    async openCapabilities() {
      const mine = ++capabilityVersion
      const current = await operations.capabilities()
      if (mine === capabilityVersion && current.ok) publish({ capabilities: current.data })
      const fresh = await operations.openCapabilities()
      if (mine === capabilityVersion && fresh.ok) publish({ capabilities: fresh.data })
    },
    /** 现抓成功后换成新数据。 */
    setCapabilities(capabilities) { capabilityVersion++; publish({ capabilities }) },
    /** 模型页关闭时只记变化。合并同批推送，写入前后的主动读取始终立即执行。 */
    refreshIfLoaded(credentialsChanged = false, ref) {
      if (credentialsChanged) credentialChanges.set(typeof ref === 'string' ? ref : undefined, ++credentialVersion)
      if (dirty || state.status === 'idle') return
      dirty = true
      if (listeners.size) queueMicrotask(() => { if (dirty && listeners.size) void load({ refreshSettings: false }) })
    },
    setCheck(provider, result) {
      const checks = new Map(state.checks)
      if (result === undefined) checks.delete(provider)
      else checks.set(provider, { ...result, at: Date.now(), input: state.rows.find(row => row.entry.provider === provider)?.checkInput })
      publish({ checks })
    },
  }
}

// 停用的线路仍可能引用同一把密钥。缺少任何一份清单都无法核对共用者。
function credentialSnapshotReady(snapshot) {
  return snapshot.status === 'ready' && snapshot.writable && !snapshot.credentialError && !snapshot.providerReadError
}

function withCredentialLock(ref, write) {
  const locks = globalThis.navigator?.locks
  return locks ? locks.request('dsh-workbench.credential.' + ref, write) : write()
}

// 清除和替换同名凭据共用一把锁。排队后重新检查版本和使用者，包括已删除的提供商。
async function removeCheckedCredential(app, version, allowed) {
  const { ref } = version
  try {
    return await withCredentialLock(ref, async () => {
      await app.store.load({ credentialRef: ref })
      const latest = app.store.getSnapshot()
      if (!credentialSnapshotReady(latest) || !allowed(latest)) return keyUseChanged
      return app.ops.removeCredential(ref, version)
    })
  } catch (error) { return error instanceof Error ? error.message : String(error) }
}

/** 在同一把锁下核对凭据名、写入配置，并在保存新密钥前再次核对。 */
async function writeProviderSettings(app, namespace, ops, revision, key) {
  const write = () => app.ops.writeSettings(namespace.ns, ops, revision)
  if (!key) return write()
  const { ref, value, refresh } = key
  const unavailableName = () => ({ kind: 'refused', message: app.t('keyProbeFailed') })
  // 删除线路后，保留的密钥可能已不在提供商列表中。复用时只接受用户确认过的版本。
  const checkExisting = async () => {
    await app.store.load({ credentialRef: ref })
    const latest = app.store.getSnapshot()
    if (!credentialSnapshotReady(latest) || latest.verifiedKey?.ref !== ref || latest.verifiedKey.info?.configured !== true) return unavailableName()
    if (key.reuse && !credentialChanged(latest, key.reuse)) return write()
    return { kind: 'occupied', version: credentialVersionOf(latest, ref) }
  }
  try {
    return await withCredentialLock(ref, async () => {
      const available = await app.ops.describeCredentials([ref])
      const configured = available.ok ? available.value?.[ref]?.configured : undefined
      if (key.offerReuse && configured === true) return checkExisting()
      if (configured !== false || key.reuse) {
        refresh()
        return unavailableName()
      }
      if (value === undefined) return write()
      // 仅在本次写入的版本上撤回改动，其他窗口写过以后不能覆盖。原来就没有值的删除不用撤回：DSH 删除不存在的配置项时会补出空的上级对象。
      const undo = ops.flatMap(({ op, path }) => {
        const old = app.schema.getPath(namespace.user, path)
        return old !== undefined ? [{ op: 'set', path, value: old }] : op === 'unset' ? [] : [{ op: 'unset', path }]
      })
      const written = await write()
      if (written.kind !== 'written') return written
      const unavailable = Symbol()
      const keyError = await app.ops.storeCredential(ref, value, { createOnly: true, unavailable, locked: true,
        binding: key.binding, revision: written.view.revision })
      if (keyError !== unavailable) return { ...written, keyError }
      const restored = await app.ops.writeSettings(namespace.ns, undo, written.view.revision)
      if (restored.kind !== 'written') return { kind: 'refused', message: app.t('keyRollbackFailed', { ref }) }
      refresh(restored.view.revision)
      if (key.offerReuse) return checkExisting()
      await app.store.load()
      return unavailableName()
    })
  } catch (error) {
    return { kind: 'refused', message: error instanceof Error ? error.message : String(error) }
  }
}
