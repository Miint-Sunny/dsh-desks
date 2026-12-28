/** 提供商详情：API 密钥、检查连接、模型目录、高级设置和删除都在这一页。写入规则照 DSH 内置页：路径操作带 revision，密钥只写。 */

/** 页头只显示这几种状态：密钥状态、检查结果在页面下面各自的位置显示。 */
const HEADER_STATUS = new Set(['statusSignedIn', 'statusCatalogError', 'statusCatalogUnread', 'statusUnknown', 'statusNotRunning'])

/** 标题行只写短状态；配置有误的原因（problems）在标题行下面占满宽度写一次。saved 是保存成功后的一句话。 */
function DetailHeader({ app, snapshot, row, go, saved, notice, action, problems = [] }) {
  const meta = metaOf(app, row)
  const status = statusOf(app, snapshot, row)
  const keyStatusInField = snapshot.credentialError && status.key === 'statusUnknown'
  const headerStatus = HEADER_STATUS.has(status.key) && !keyStatusInField ? status : undefined
  return h(Fragment, null,
    h(Crumb, { label: app.t('back'), onClick: () => go({ page: 'list' }) }),
    h(HeadRow, { meta, name: meta.name, tags: [meta.tag, row.entry.declared === true ? app.t('customTag') : undefined].filter(Boolean), domain: meta.domain, side: action },
      headerStatus === undefined ? null : h(State, { status: headerStatus })),
    problems.map(text => h('p', { key: text, className: 'dms-note dms-err', role: 'alert' }, text)),
    snapshot.writable ? null : h('p', { className: 'dms-note dms-warn' }, app.t('readOnly')),
    saved === undefined ? null : h('p', { className: 'dms-note dms-ok', role: 'status', 'aria-live': 'polite' }, saved),
    notice === undefined ? null : h('p', { className: `dms-note ${notice.ok ? 'dms-ok' : 'dms-err'}`, role: notice.ok ? 'status' : 'alert', 'aria-live': 'polite' }, notice.text))
}

/** DeepSeek 账号：和内置页一样只读，登录、退出在账号菜单里。 */
function AccountDetail({ app, snapshot, row, go }) {
  const group = snapshot.catalog?.groups.find(candidate => candidate.id === row.entry.provider)
  const defaultModel = snapshot.catalog?.default?.provider === row.entry.provider ? snapshot.catalog.default.model : undefined
  return h(Fragment, null,
    h(DetailHeader, { app, snapshot, row, go }), h(ModelReadFailure, { app, snapshot }),
    h('p', { className: 'dms-hint' }, app.t('accountNote')),
    h('div', { className: 'dms-sec' }, h('span', null, app.t('models'), ' ', h('span', { className: 'dms-meta' }, app.t('modelsCount', { count: group?.models.length ?? 0 })))),
    (group?.models ?? []).map(model => h('div', { key: model.id, className: 'dms-model', style: { cursor: 'default' } },
      h('span', { className: 'dms-main' }, h('span', { className: 'dms-idline' }, h('span', { className: 'dms-mono' }, model.id), model.id === defaultModel ? h('span', { className: 'dms-tag' }, app.t('defaultModel')) : null),
        model.name !== model.id ? h('span', { className: 'dms-meta' }, model.name) : null),
      h('span'), h('span'))))
}

const isRecordValue = value => typeof value === 'object' && value !== null && !Array.isArray(value)

const MODEL_OVERRIDE_FIELDS = {
  contextWindow: 'contextWindow', maxTokens: 'maxTokens', input: 'inputTypes', inputModalities: 'inputTypes',
  reasoningEfforts: 'modelReasoning', name: 'modelName', compat: 'modelCompat',
}

function modelOverrideFieldLabel(app, field) {
  return app.t(MODEL_OVERRIDE_FIELDS[field] ?? field)
}

function modelOverrideValueText(app, field, value) {
  if (field === 'contextWindow' || field === 'maxTokens') return formatCapacity(value)
  if (field === 'input' || field === 'inputModalities') return (Array.isArray(value) ? value : []).map(item => app.t(item === 'image' ? 'inputImage' : 'inputText')).join(punctuation(app).list)
  if (field === 'reasoningEfforts') return Object.entries(value ?? {}).map(([level, wire]) => level + punctuation(app).colon + (wire === null ? app.t('modelValueDisabled') : wire)).join(punctuation(app).list)
  if (typeof value === 'number') return formatCapacity(value)
  if (typeof value === 'string') return value
  if (typeof value === 'boolean') return app.t(value ? 'modelValueEnabled' : 'modelValueDisabled')
  if (isRecordValue(value)) {
    return Object.entries(value).map(([key, item]) => {
      const label = key.replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
      const display = typeof item === 'boolean' ? app.t(item ? 'modelValueEnabled' : 'modelValueDisabled')
        : Array.isArray(item) ? item.join(punctuation(app).list)
          : isRecordValue(item) ? app.t('followCustomValues', { count: Object.keys(item).length }) : String(item)
      return label + punctuation(app).colon + display
    }).join(punctuation(app).list)
  }
  if (Array.isArray(value)) return value.map(item => typeof item === 'string' || typeof item === 'number' ? item : app.t('modelValueCustom')).join(punctuation(app).list)
  return String(value)
}

function PendingModelEditPrompt({ app, pending, promptRef, onCancel, onChoice, onContinue }) {
  const ready = pending.conflicts.every(item => pending.choices[item.key] !== undefined)
  const action = pending.invalid.length > 0 && pending.mergeIds.length > 0 ? 'invalidOverridesMergeRemove'
    : pending.invalid.length > 0 ? 'invalidOverridesRemove' : 'retiredOverrideMergeContinue'
  return h('section', { ref: promptRef, className: 'dms-fold dms-invalid-overrides' },
    pending.invalid.length === 0 ? null : h('p', { className: 'dms-note dms-warn', role: 'status' },
      app.t('invalidOverridesPrompt', { models: pending.invalid.join(punctuation(app).list) })),
    pending.mergeIds.length === 0 ? null : h('p', { className: 'dms-note dms-warn', role: 'status' },
      app.t('retiredOverrideMergePrompt', { models: pending.mergeIds.join(punctuation(app).list) })),
    pending.conflicts.map(item => h('div', { key: item.key, className: 'dms-field' },
      h('label', { className: 'dms-label', htmlFor: 'dms-override-choice-' + item.key },
        app.t('retiredOverrideFieldConflict', { model: item.model, field: modelOverrideFieldLabel(app, item.field) })),
      h('select', {
        id: 'dms-override-choice-' + item.key, className: 'dms-select dms-select-full',
        value: pending.choices[item.key] ?? '',
        'aria-label': app.t('retiredOverrideChoice', { model: item.model, field: modelOverrideFieldLabel(app, item.field) }),
        onChange: event => onChoice(item.key, event.target.value),
      },
      h('option', { value: '', disabled: true }, app.t('retiredOverrideChoicePlaceholder')),
      h('option', { value: 'row' }, app.t('retiredOverrideKeepRow', { value: modelOverrideValueText(app, item.field, item.rowValue) })),
      h('option', { value: 'saved' }, app.t('retiredOverrideKeepSaved', { value: modelOverrideValueText(app, item.field, item.savedValue) }))))),
    h('div', { className: 'dms-row' },
      h(ui.Button, { variant: 'outline', onClick: onCancel }, app.t('cancel')),
      h(ui.Button, { variant: 'outline', disabled: !ready, onClick: onContinue }, app.t(action))))
}

/** 恢复摘要突出保留的修改，完整恢复名单按需展开。 */
function FollowCatalogDialog({ app, plan, onCancel, onConfirm }) {
  const overrides = Object.entries(plan.overrides)
  const invalid = plan.invalid ?? []
  const changes = overrides.reduce((total, [, fields]) => total + Object.keys(fields).length, 0)
  const overrideText = (model, fields) => Object.entries(fields).map(([field, value]) => app.t('followField', {
    model, field: modelOverrideFieldLabel(app, field), value: modelOverrideValueText(app, field, value),
  })).join(punctuation(app).clause)
  return h(ui.Modal, {
    open: true, title: app.t('followCatalogTitle'), closeLabel: app.t('close'), description: app.t('followCatalogDescription'), className: 'dms-cdlg', onClose: onCancel,
    footer: h(Fragment, null,
      h(ui.Button, { variant: 'outline', onClick: onCancel }, app.t('cancel')),
      invalid.length > 0
        ? h(ui.Button, { variant: 'primary', disabled: plan.blocked.length > 0, onClick: () => onConfirm(true) }, app.t('followCatalogRemoveInvalid'))
        : h(ui.Button, { variant: 'primary', disabled: plan.blocked.length > 0, onClick: () => onConfirm(false) }, app.t('followCatalog'))),
  }, h('div', { className: 'dms-follow-body' },
    h('p', { className: 'dms-note' }, app.t('followCatalogSummary', { models: plan.restored.length, changes, order: app.t(plan.orderChanged ? 'followCatalogOrderChanged' : 'followCatalogOrderSame') })),
    overrides.map(([model, fields]) => h('p', { key: model, className: 'dms-note' }, overrideText(model, fields))),
    plan.moved.map(model => h('p', { key: model.id, className: 'dms-note' }, app.t('followCatalogMove', { model: model.id, protocol: protocolLabel(app, model.__api) }))),
    invalid.map(item => h('p', { key: `invalid-${item.id}`, className: 'dms-note dms-err', role: 'alert' }, app.t('followCatalogInvalidOverride', { model: item.id, fields: overrideText(item.id, item.fields) }))),
    plan.blocked.map(item => h('p', { key: item.model, className: 'dms-note dms-err', role: 'alert' }, app.t(item.key, { model: item.model }))),
    plan.restored.length === 0 ? null : h('details', { className: 'dms-follow-group' },
      h('summary', null, app.t('followCatalogRestored', { count: plan.restored.length })),
      h('ul', { className: 'dms-follow-list' }, plan.restored.map(id => h('li', { key: id, className: 'dms-mono' }, id))))))
}

/**
 * 目录外的模型实际发往哪里：每种协议一行。原提供商在自定义设置里写了地址时，它和安装包目录的地址都能选，并写明为什么要选；
 * 存着的地址已经不是可选的（例如原提供商删掉了自定义地址）时写出旧地址和保存后的新地址。读不到安装包目录时只写明这件事。
 */
function CompanionAddresses({ app, provider, providerName, apis, catalogMissing, override, choicesFor, addressFor, storedUrlOf, compatNoteFor, disabled, onChoose }) {
  if (catalogMissing) return h('p', { className: 'dms-note dms-err', role: 'alert' }, app.t('companionCatalogMissing'))
  const split = override !== undefined && apis.some(api => choicesFor(api).length > 1)
  return h('div', { className: 'dms-fold' },
    split ? h('p', { className: 'dms-hint' }, app.t('companionAddressNote', { provider: providerName })) : null,
    apis.map((api) => {
      const choices = choicesFor(api)
      const url = addressFor(api)
      const stored = storedUrlOf(api)
      const id = `dms-companion-url-${provider}-${api}`
      const label = app.t('companionAddress', { protocol: protocolLabel(app, api) })
      return h('div', { key: api, className: 'dms-field' },
        h('label', { className: 'dms-label', htmlFor: id }, label),
        choices.length > 1
          ? h('select', { id, className: 'dms-select dms-select-full', value: url, disabled, 'aria-label': label, onChange: event => onChoose(api, event.target.value) },
            choices.map(choice => h('option', { key: choice, value: choice },
              choice === override ? app.t('companionAddressOverride', { url: choice, provider: providerName }) : app.t('companionAddressCatalog', { url: choice }))))
          : h('span', { className: 'dms-mono dms-idle' }, url ?? '—'),
        stored !== undefined && url !== undefined && stored !== url && !choices.includes(stored)
          ? h('p', { className: 'dms-hint' }, app.t('companionAddressStale', { old: stored, url, provider: providerName })) : null,
        compatNoteFor(api) === undefined ? null : h('p', { className: 'dms-hint' }, compatNoteFor(api)))
    }))
}

/** 开关独立于底栏，确认框保留点开时的默认模型和版本。 */
function ProviderToggle({ app, row, namespace, meta, dirty, busy, setSwitching, selection, readError, onSwitched }) {
  const [confirmation, setConfirmation] = useState()
  const [failure, setFailure] = useState()
  const writing = useRef(false)
  const blocked = dirty || busy || readError === true
  const { provider } = row.entry
  const write = async request => {
    if (blocked || writing.current) return
    writing.current = true
    setSwitching(true)
    setConfirmation(undefined)
    setFailure(undefined)
    try {
      const result = await app.ops.changeProvider(request)
      await app.store.load()
      if (!result.ok) {
        const latest = app.store.getSnapshot().rows.find(item => item.entry.provider === provider)
        const cleanup = request.action === 'enable' && latest?.savedGroup && !latest.disabled
        setFailure({ key: cleanup ? 'providerCleanupFailed' : { conflict: 'providerChanged', models: 'providerModelsGone' }[result.reason] ?? 'providerWriteFailed', models: result.models })
      } else {
        app.store.setCheck(provider, undefined)
        onSwitched(result.removed ?? [])
      }
    } finally {
      writing.current = false
      setSwitching(false)
    }
  }
  const request = { provider, revision: namespace.revision, stamp: row.savedGroup?.stamp }
  const change = next => {
    if (blocked || writing.current) return
    const action = next ? 'enable' : 'disable'
    if (!next && selection) setConfirmation({ ...request, action, confirmedModel: selection.model })
    else void write({ ...request, action })
  }
  const close = () => setConfirmation(undefined)
  const label = app.t('providerEnabled')
  const hint = 'dms-enabled-' + provider
  return h('div', { className: 'dms-enable' },
    h('label', { className: 'dms-label' }, label, h(ui.Switch, {
      label, checked: !row.disabled, disabled: blocked, onChange: change, describedBy: hint,
    })),
    h('span', { id: hint, className: 'dms-hint' }, app.t(readError ? 'providerReadFailed' : dirty ? 'providerDirty' : 'providerEnabledHint')),
    readError ? h('div', null, h('button', { type: 'button', className: 'dms-link', onClick: () => { void app.store.load() } }, app.t('retry')))
      : failure ? h('div', { className: 'dms-row' },
      h('span', { className: 'dms-note dms-err', role: 'alert' }, app.t(failure.key, failure.models && { models: failure.models.join(punctuation(app).list) })),
      failure.key === 'providerCleanupFailed' ? h('button', { type: 'button', className: 'dms-link', disabled: blocked,
        onClick: () => { void write({ ...request, action: 'enable' }) } }, app.t('retry')) : null) : null,
    confirmation ? h(ui.Modal, {
      open: true, title: app.t('providerDisableTitle', { provider: meta.name }), closeLabel: app.t('close'),
      description: app.t('providerDisableDescription', { model: confirmation.confirmedModel }), onClose: close,
      footer: h(Fragment, null,
        h(ui.Button, { variant: 'outline', onClick: close }, app.t('cancel')),
        h(ui.Button, { variant: 'primary', disabled: blocked, onClick: () => { void write(confirmation) } }, app.t('providerDisable'))),
    }) : null)
}

function ProviderDetail({ app, snapshot, row, namespace, go, saved }) {
  const schema = app.schema
  const provider = row.entry.provider
  const path = row.entry.settingsPath
  const family = namespace.ns === 'llm-deepseek' ? 'deepseek' : 'pi-ai'
  const declared = row.entry.declared === true
  const meta = metaOf(app, row)
  const stale = snapshot.status !== 'ready'
  const readOnly = stale || !snapshot.writable
  const userOf = (view) => {
    const value = schema.getPath(view.user, path)
    return isRecordValue(value) ? value : undefined
  }
  const [base, setBase] = useState(() => ({ original: userOf(namespace), revision: namespace.revision }))
  const [draft, setDraft] = useState(() => structuredClone(base.original ?? {}))
  const [followCatalogPlan, setFollowCatalogPlan] = useState(undefined)
  const [pendingModelEdit, setPendingModelEdit] = useState(undefined)
  const pendingModelEditRef = useRef(undefined)
  useEffect(() => {
    if (pendingModelEdit !== undefined) pendingModelEditRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [pendingModelEdit])
  // 密钥的草稿：undefined 没动；字符串是新输入的；清除时记下当时所见的凭据名和修订号。
  const [keyDraft, setKeyDraft, draftVersion] = useCredentialDraft(snapshot, keyRefOf(row))
  const keyDirty = keyDraft !== undefined
  // 换密钥时别的提供商也在用这个凭据名：选 both 两边一起换，only 只给这一家另起凭据名。
  const [replacement, setReplacement] = useState(undefined)
  // 配置已把这一家改点名到新凭据名、但后面的 storeCredential 失败且快照还没重读时记住它，防止切回旧凭据名或再次递增。
  const [committedKeyRef, setCommittedKeyRef] = useState(undefined)
  // ---- 目录外的模型（协议混合的提供商的伴随条目，Provider ID 为 <这一家>--<协议简称>） ----
  // 只认插件自己建的（lib/companion.js 的 ownCompanion）；自定义的提供商不认，手写的同形条目不列出、不改、不跟着删。
  const companionsOf = (view) => {
    if (declared || family !== 'pi-ai') return {}
    const providers = schema.getPath(view.user, ['providers'])
    return Object.fromEntries(Object.entries(isRecordValue(providers) ? providers : {})
      .filter(([route, profile]) => ownCompanion(route, profile, origin => origin === provider) !== undefined))
  }
  /** 伴随条目里的模型摊成一列，每行记着自己的协议（__api）和保存时所在的条目（__from），写配置时都去掉。 */
  const companionRowsOf = companions => Object.entries(companions).flatMap(([route, profile]) =>
    modelDrafts(profile.models).map(model => ({ ...model, __api: parseCompanion(route).api, __from: route })))
  const companionModelOf = ({ __api, __from, ...model }) => model
  const [companionBase, setCompanionBase] = useState(() => companionsOf(namespace))
  const [companionDraft, setCompanionDraft] = useState(() => companionRowsOf(companionBase))
  // 伴随条目的地址这一页里选过的（协议 → 地址）。
  const [companionUrlChoice, setCompanionUrlChoice] = useState({})
  const fallback = schema.getPath(namespace.value, path) ?? {}
  const inheritedProfile = schema.getPath(namespace.base, path) ?? {}
  const urlNow = (draft.baseURL ?? fallback.baseURL ?? row.entry.defaultBaseURL ?? '').trim()
  const catalogOverrides = isRecordValue(inheritedProfile.modelOverrides) ? inheritedProfile.modelOverrides : {}
  // 别处改了这份设置、这一页又没有未保存的修改时，直接换成最新的值。
  useEffect(() => {
    if (followCatalogPlan !== undefined && namespace.revision !== followCatalogPlan.revision) {
      setFollowCatalogPlan(undefined)
      setNotice({ ok: false, text: app.t('followCatalogChanged') })
    }
    if (dirty || namespace.revision === base.revision) return
    const original = userOf(namespace)
    setBase({ original, revision: namespace.revision })
    setDraft(structuredClone(original ?? {}))
    setReplaceMode(undefined)
    setCommittedKeyRef(undefined)
    const companions = companionsOf(namespace)
    setCompanionBase(companions)
    setCompanionDraft(companionRowsOf(companions))
    setCompanionUrlChoice({})
  }, [namespace.revision])

  const [savedHere, setSavedHere] = useState(saved === provider)
  const [removedOverrides, setRemovedOverrides] = useState([])
  const [notice, setNotice] = useState(undefined)
  const catalogProvider = family === 'pi-ai' && !declared
  const [catalogAttempt, setCatalogAttempt] = useState(0)
  const [catalogResult, setCatalogResult] = useState(undefined)
  const catalogFailed = catalogResult === null
  const inherited = catalogResult ?? undefined
  const installedCatalogRows = (inherited ?? []).map(candidate => adoptCandidate(candidate, family, urlNow))
  const catalogBaseRows = catalogRowsWithOverrides(installedCatalogRows, catalogOverrides)
  // 空目录是有效结果。读取中或失败时还不知道原有模型，不能用空列表代替。
  useEffect(() => {
    if (row.disabled || !catalogProvider) return undefined
    let live = true
    setCatalogResult(undefined)
    void app.ops.discoverModels(namespace.ns, { provider }).then(answer => {
      if (!live) return
      setCatalogResult(answer.kind === 'found' && Array.isArray(answer.models) ? answer.models : null)
      // 因为没有读到目录而保存失败的提示，读到以后不再成立。
      if (answer.models?.length > 0) setSaveState(current => current.catalogUnread ? { busy: false } : current)
    }).catch(() => { if (live) setCatalogResult(null) })
    return () => { live = false }
  }, [provider, row.disabled, catalogProvider, catalogAttempt])
  // 协议混合的提供商要知道目录里每个模型的协议、每种协议的地址和兼容开关：宿主端只读安装包目录，不发请求。
  // 读不到也记下来（{ ok: false }）：有伴随条目时要在页面上说，并且不让保存，免得沿用旧地址。
  const [protocolAttempt, setProtocolAttempt] = useState(0)
  const [catalogInfo, setCatalogInfo] = useState(undefined)
  useEffect(() => {
    if (row.disabled || !catalogProvider || app.ops.catalogProtocols === undefined) return undefined
    setCatalogInfo(undefined)
    let live = true
    void app.ops.catalogProtocols(provider)
      .then((answer) => { if (live) setCatalogInfo(answer?.ok === true ? answer : { ok: false }) })
      .catch(() => { if (live) setCatalogInfo({ ok: false }) })
    return () => { live = false }
  }, [provider, row.disabled, catalogProvider, protocolAttempt])
  const effectiveProfile = effectiveModelProfile(inheritedProfile, draft)
  const ownModels = hasFixedModels(draft) ? modelDrafts(draft.models) : undefined
  const fixedModels = hasFixedModels(effectiveProfile)
  const waitingForCatalog = catalogProvider && !fixedModels && inherited === undefined
  // 恢复默认后，已保存的 value 仍含旧列表。按上级配置和当前草稿计算显示与编辑所用的行。
  const rowsNow = declared ? modelDrafts(draft.models ?? fallback.models)
    : family === 'deepseek' || fixedModels ? modelDrafts(effectiveProfile.models) : catalogRowsWithOverrides(catalogBaseRows, draft.modelOverrides)
  // DSH 每次只报第一个不在目录中的型号，这里按目录列出全部。单独修改过的随保存移除；上级配置中的不能在这里移除。
  const configError = configErrorOf(snapshot, row)
  const reportedMissing = missingCatalogModel(configError)
  const inheritedStaleIds = staleOverrideIds(inheritedProfile.modelOverrides, inherited)
  const staleIds = staleOverrideIds(draft.modelOverrides, inherited).filter(id => !inheritedStaleIds.includes(id))
  const removalPending = staleIds.length > 0 && !readOnly
  const catalogEmpty = !catalogFailed && inherited !== undefined && inherited.length === 0
  const inputDefaults = useMemo(() => new Map((inherited ?? []).map(candidate => [candidate.id, candidate.inputModalities])), [inherited])
  const catalogIds = useMemo(() => (family === 'pi-ai' && !declared && inherited !== undefined ? new Set(inherited.map(candidate => candidate.id)) : undefined), [inherited])
  const group = snapshot.catalog?.groups.find(candidate => candidate.id === provider)
  const reasoningIds = useMemo(() => new Set((group?.models ?? []).filter(model => (model.reasoning?.efforts?.length ?? 0) > 0).map(model => model.id)), [group])
  const defaultModel = snapshot.catalog?.default?.provider === provider ? snapshot.catalog.default.model : undefined
  const protocol = draft.api ?? fallback.api
  const rootSchema = useMemo(() => schema.rehydrate(namespace.schema), [namespace.schema])
  // schema 允许的全部档位。目录里的提供商自己的模型沿用目录的档位，不给控件（照官方）。它的目录外模型按行用 schemaLevels：
  // 协议混合时在伴随条目上；只走一种协议时写在这一家自己的模型列表里，按目录那一种协议给档位。
  const schemaLevels = useMemo(() => reasoningLevelsOf(schema, namespace), [namespace.schema])
  const allLevels = declared ? schemaLevels : []
  const reasoning = protocolReasoningLevels(protocol, allLevels)
  // DSH 优先采用线路指定的协议。只有未指定协议且目录混用协议时，目录外模型才需要伴随条目。
  const mixedCatalog = family === 'pi-ai' && !declared && catalogInfo?.ok === true && catalogInfo.mixed === true
  const needsCompanion = mixedCatalog && protocol === undefined
  const catalogApi = catalogInfo?.ok === true && !mixedCatalog ? Object.keys(catalogInfo.protocols ?? {})[0] : undefined
  // 目录外的行按这一家的协议给档位；协议还没读到或读不到时不给控件（Gemini 原生接口只收其中几档，不能先全部放开）。
  const ownProtocol = protocol ?? catalogApi
  const ownReasoning = model => (catalogIds !== undefined && !needsCompanion && !catalogIds.has(model.id)
    ? (ownProtocol === undefined ? { levels: [], levelsOnly: false } : protocolReasoningLevels(ownProtocol, schemaLevels))
    : reasoning)
  const protocols = useMemo(() => declared ? protocolChoicesOf(schema, namespace) : [], [declared, namespace.schema])
  const setField = (key, text) => setDraft((current) => {
    const next = { ...current }
    if (text === undefined || text.trim().length === 0) delete next[key]
    else next[key] = text
    return next
  })

  // ---- API 密钥 ----
  const keyRef = keyRefOf(row)
  const effectiveKeyRef = committedKeyRef ?? keyRef
  // 自己的伴随条目用同一个凭据名，不算「别的提供商在用」：清除、换密钥对两边同时生效。
  const ownRoutes = new Set(row.disabled
    ? row.savedGroup.routes.map(item => item.provider).filter(id => id !== provider)
    : Object.keys(companionsOf(namespace)))
  const notOwnCompanion = route => !ownRoutes.has(route)
  // 伴随条目的路由被别的条目占着（用户手写的、或我们建的被改了显示名）：协议 → 列表上看得到的名字。这种协议不可选，绝不写那个条目。
  const occupied = useMemo(() => {
    if (declared || family !== 'pi-ai') return {}
    const providers = schema.getPath(namespace.value, ['providers'])
    return Object.fromEntries(['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'].flatMap((api) => {
      const route = companionRoute(provider, api)
      if (!isRecordValue(providers) || providers[route] === undefined || ownRoutes.has(route)) return []
      const named = snapshot.rows.find(candidate => candidate.entry.provider === route)
      return [[api, named === undefined ? route : metaOf(app, named).name]]
    }))
  }, [namespace.value, snapshot.rows])
  const configuredRows = snapshot.rows.filter(candidate => candidate.configured === true)
  const otherUsers = ref => credentialUsers(configuredRows, ref, provider).filter(notOwnCompanion)
  const keyView = keyViewOf(row, otherUsers(keyRef))
  if (snapshot.credentialError) keyView.state = 'unknown'
  if (snapshot.providerReadError || snapshot.credentialError || stale) keyView.canClear = false
  const keyRequired = protocolNeedsKey(protocol) || row.apiKeyEnv !== undefined || (row.entry.nativeAuth?.env?.length ?? 0) > 0
  const showKey = needsKey(row) || keyRequired
  const keyText = typeof keyDraft === 'string' ? keyDraft : ''
  const keyValue = keyText.trim()
  const keyFailure = apiKeyFailure(keyText)
  // 存这把新密钥会改到别的提供商也在用的凭据名（点名的，或已配置且按目录环境变量读取的非同源入口）：能改 apiKeyEnv 的命名空间让人选两边一起换或只换这一家，改不了的照旧拦下。
  const canSetKeyRef = namespace.ns === 'llm-pi-ai' || namespace.ns === 'llm-deepseek' || schema.nodeAtPath(rootSchema, [...path, 'apiKeyEnv']) !== undefined
  const replaceSharers = keyValue.length > 0 ? credentialReplaceSharers(snapshot.rows, effectiveKeyRef, row).filter(notOwnCompanion) : []
  const sharing = JSON.stringify([effectiveKeyRef, ...replaceSharers.slice().sort()])
  const replaceMode = replacement?.sharing === sharing ? replacement.mode : undefined
  const setReplaceMode = mode => setReplacement(mode ? { mode, sharing } : undefined)
  const keyTaken = canSetKeyRef ? undefined : keyRefTakenText(app, snapshot, effectiveKeyRef, replaceSharers, 'keyRefTakenSave')
  const replaceWith = canSetKeyRef && replaceSharers.length > 0 ? sharersLabel(app, snapshot, replaceSharers) : undefined
  const separate = useKeyDestination(app, snapshot.rows, effectiveKeyRef, replaceWith !== undefined, !!committedKeyRef && !!keyValue)
  const onlyRef = separate.ref
  const replaceChoice = replaceWith === undefined ? undefined : [
    { value: 'both', label: app.t('keyReplaceBoth'), note: spaced(app.t('keyReplaceBothNote', { provider: replaceWith })) },
    { value: 'only', label: spaced(app.t('keyReplaceOnly', { name: metaOf(app, row).name })), note: spaced(app.t('keyReplaceOnlyNote', { ref: onlyRef, provider: replaceWith })) },
  ]
  const replacePending = separate.blocked || replaceChoice !== undefined && (replaceMode === undefined || (replaceMode === 'only' && separate.pending))
  // 清除后接上的环境变量：目录给的第一个不是登录凭据的名字。
  const envFallback = (row.entry.nativeAuth?.env ?? []).find(name => !/oauth/i.test(name) && name !== keyRef)
  const keyHint = keyHintOf(app, keyView, keyDraft, keyView.state === 'saved' ? envFallback : undefined)
  const clearBlocked = keyView.state === 'saved' && !keyView.canClear && otherUsers(keyRef).length > 0
    ? keyRefTakenText(app, snapshot, keyRef, otherUsers(keyRef), 'keyTakenNoClear') : undefined
  const geminiKeyMissing = protocolNeedsKey(protocol) && keyView.state === 'unset' && keyValue.length === 0

  const protocolBlocked = declared && protocol !== base.original?.api && (geminiKeyMissing || (protocolNeedsKey(protocol) && !!snapshot.credentialError))
  // ---- 检查连接 ----
  const check = snapshot.checks.get(provider)
  const [checking, setChecking] = useState(false)
  // 先用 DSH 模型目录里这一家的模型（检查请求只认这些），目录里没有时才用这一页的模型行。
  const knownIds = group !== undefined && group.models.length > 0
    ? group.models.map(model => model.id)
    : rowsNow.map(model => model.id).filter(id => typeof id === 'string' && id.length > 0)
  const checkModel = pickCheckModel(knownIds, defaultModel)
  const checkVersion = useRef(0)
  useEffect(() => () => { checkVersion.current++ }, [provider, namespace.revision, checkModel, row.checkInput])
  const modelsChanged = JSON.stringify(draft.models) !== JSON.stringify(base.original?.models)
    || JSON.stringify(draft.modelOverrides) !== JSON.stringify(base.original?.modelOverrides)
  const checkChanged = draft.baseURL !== base.original?.baseURL || draft.api !== base.original?.api || modelsChanged
  const runCheck = async () => {
    if (checkBlocked !== undefined) return
    const version = ++checkVersion.current
    if (checkModel === undefined) { app.store.setCheck(provider, { ok: false, reason: 'noModel' }); return }
    setChecking(true)
    try {
      const result = await app.ops.check(provider, checkModel)
      if (version !== checkVersion.current) return
      app.store.setCheck(provider, { ...result, model: result.model ?? checkModel })
    } finally {
      setChecking(false)
    }
  }
  const checkBlocked = stale || snapshot.catalogError || snapshot.credentialError ? ''
    : keyDirty ? app.t('keyCheckPending') : checkChanged ? app.t('checkNeedsSave')
      : keyRequired && keyView.state === 'unset' ? app.t('checkNeedsKey') : undefined

  // ---- 自定义设置、协议、重试策略 ----
  const [customizedOpen, setCustomizedOpen] = useState(false)
  const [protocolMode, setProtocolMode] = useState('auto')
  const baseUrlShown = draft.baseURL ?? ''
  const urlInvalid = baseUrlShown.trim().length > 0 && !isHttpUrl(baseUrlShown.trim())
  const preview = declared && protocol !== undefined ? requestUrlPreview(urlNow, protocol) : undefined
  const retryNode = useMemo(() => schema.nodeAtPath(rootSchema, [...path, 'retryPolicy']), [rootSchema])
  const retryDefaults = retryNode === undefined ? undefined : retryPolicyDefaults(schema, retryNode, schema.getPath(namespace.base, [...path, 'retryPolicy']))
  const retryFailure = retryNode === undefined || retryDefaults === undefined ? undefined
    : retryPolicyFailure(schema, retryNode, draft.retryPolicy, retryDefaults, (key, vars) => app.t(key, vars))

  // ---- 获取可用模型 ----
  // 自定义的提供商：手动选了协议就只问它；自动时先问已保存的协议，问不通再按地址猜的顺序换。
  const probeOrder = protocolMode === 'manual' && protocol !== undefined ? [protocol]
    : [...new Set([...protocol === undefined ? [] : [protocol], ...protocolProbeOrder(urlNow, protocols)])]
  // 自动探测写回的协议是本次请求的结果，只有手选协议才使它作废。
  const discoveryInput = useMemo(() => ({}), [
    provider, namespace.revision, urlNow, protocolMode, protocolMode === 'manual' ? protocol : undefined,
    effectiveKeyRef, keyDraft, row.checkInput,
  ])
  const discover = family !== 'pi-ai' ? undefined
    : !declared ? catalogDiscover(app, namespace.ns, provider, meta.name, needsCompanion ? { ...catalogInfo, occupied } : undefined)
      : endpointDiscover(app, namespace.ns, { provider, baseURL: urlNow, ...keyValue.length > 0 ? { apiKey: keyValue } : {} },
        probeOrder,
        (api) => { if (protocolMode === 'auto' && api !== protocol) setField('api', api) })
  // 自定义的提供商：要清除密钥时不能拿它去问；Gemini API 没有密钥时问也是被拒。
  // 目录里的提供商由宿主端用已保存的密钥和地址去问：密钥或 API 地址有没保存的改动时，问出来的和页面上的对不上，先保存再问（和检查连接一样）。
  const savedUrlChanged = (draft.baseURL ?? '') !== (base.original?.baseURL ?? '')
  const discoverNeedsSave = !declared && (keyValue.length > 0 || savedUrlChanged)
  const discoverBlocked = stale || (snapshot.credentialError && !keyValue) ? '' : keyDraft !== undefined && typeof keyDraft === 'object' ? app.t('keyRemovePending')
    : declared && !isHttpUrl(urlNow) ? app.t('customBaseUrlInvalid')
      : discoverNeedsSave ? app.t('fetchNeedsSave')
      : geminiKeyMissing && declared ? '' : undefined

  // 伴随条目的显示名 = 这一家的名字接协议名，对话的模型选择器里就显示它。
  const companionNameFor = api => app.t('companionName', { provider: meta.name, protocol: protocolLabel(app, api) })
  const catalogProtocols = catalogInfo?.ok === true ? catalogInfo.protocols ?? {} : undefined
  const textValue = value => (typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined)
  // 原提供商的自定义地址：用户层写的优先，其次是组合层（预设、bundle）给这一家写的；DSH 的 request.baseURL 就是这两层合起来的值。
  const overrideOf = profile => textValue(profile.baseURL) ?? textValue(inheritedProfile.baseURL)
  const storedUrlOf = api => companionBase[companionRoute(provider, api)]?.baseURL
  /** 这种协议的伴随条目能用的地址：原提供商的自定义地址、目录里这种协议的地址（lib/companion.js 的 addressChoices）。目录没读到时不给。 */
  const choicesFor = (api, profile) => (catalogProtocols === undefined ? [] : addressChoices(overrideOf(profile), catalogProtocols[api]?.base))
  /**
   * 这种协议的伴随条目该用的地址：这一页选过的优先；存着的正是保存时的默认地址（第一个可选地址）就跟着现在的默认走，
   * 例如在这一页给原提供商写上自定义地址时一起换过去；用户选过另一个的，还在可选范围里就保留，否则换成第一个（settledAddress）。
   */
  const addressFor = (api, profile) => {
    if (catalogProtocols === undefined) return undefined
    const choices = choicesFor(api, profile)
    if (companionUrlChoice[api] !== undefined) return settledAddress(companionUrlChoice[api], choices)
    const stored = storedUrlOf(api)
    return stored !== undefined && stored === choicesFor(api, base.original ?? {})[0] ? choices[0] : settledAddress(stored, choices)
  }
  const companionApis = [...new Set(companionDraft.map(model => model.__api))].sort()
  // 协议下拉里能选的：目录里能用的协议（地址统一、不要专用请求头）。
  const companionOptions = [...new Set([...Object.keys(catalogProtocols ?? {}), ...companionApis])]
  /** 只有同一协议内的顺序会写回配置。检查待保存的修改时也按协议比较。 */
  const modelsByApi = rows => {
    const wanted = {}
    for (const model of rows) (wanted[model.__api] ??= []).push(companionModelOf(model))
    return wanted
  }
  const companionWanted = modelsByApi(companionDraft)
  /** 写入时每种协议的地址和兼容开关；没有地址的协议不给（这时不让保存）。 */
  const companionEntriesFor = profile => Object.fromEntries(companionApis.flatMap((api) => {
    const url = addressFor(api, profile)
    return url === undefined ? [] : [[api, { baseURL: url, compat: catalogProtocols?.[api]?.compat ?? {} }]]
  }))
  const addressChanged = companionApis.some(api => storedUrlOf(api) !== undefined && addressFor(api, draft) !== undefined && addressFor(api, draft) !== storedUrlOf(api))
  // 兼容开关：条目里存的和现在的目录算出来的不一样（目录升级过、或早先建的没带）时计入待保存，保存时整份换成目录的。
  const sortedJson = value => JSON.stringify(Object.fromEntries(Object.entries(isRecordValue(value) ? value : {}).sort(([a], [b]) => a.localeCompare(b))))
  const compatStale = api => catalogProtocols?.[api] !== undefined && companionBase[companionRoute(provider, api)] !== undefined
    && sortedJson(companionBase[companionRoute(provider, api)].compat) !== sortedJson(catalogProtocols[api].compat)
  const compatText = compat => (Object.keys(compat).length === 0 ? app.t('compatNone') : Object.entries(compat).map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`).join(', '))
  const companionModelsChanged = sortedJson(companionWanted) !== sortedJson(modelsByApi(companionRowsOf(companionBase)))
  const companionDirty = addressChanged || companionApis.some(compatStale) || companionModelsChanged
  const dirty = JSON.stringify(draft) !== JSON.stringify(base.original ?? {}) || keyDirty || companionDirty
  const companionsInvolved = Object.keys(companionBase).length > 0 || companionDraft.length > 0
  // 有伴随条目时，目录读不到（或还在读）就不让保存：凭据名、地址都要按目录核对，不能只改一半。
  const companionBlock = !companionsInvolved ? undefined
    : catalogInfo === undefined ? ''
      : catalogInfo.ok !== true ? app.t('companionCatalogMissing')
        : companionApis.filter(api => occupied[api] !== undefined).map(api => app.t('companionOccupied', { protocol: protocolLabel(app, api), name: occupied[api] }))[0]
          ?? companionApis.filter(api => addressFor(api, draft) === undefined).map(api => app.t('companionNoAddress', { protocol: protocolLabel(app, api) }))[0]
  // 伴随条目可以使用不同协议，推理等级需要逐行校验。
  const companionReasoning = model => protocolReasoningLevels(model.__api, schemaLevels)
  const validateCompanions = rows => validateModels(rows.map(companionModelOf)) ?? validateReasoningByRow(rows, companionReasoning)
  const companionFailure = validateCompanions(companionDraft)
  const catalogModelIds = new Set(mixedCatalog ? (catalogInfo.models ?? []).map(model => model.id) : [])
  // 新加的一行先用获取列表时用的协议（LISTING_API），它不能用或被别的条目占着时用第一个能用的；一种都没有时不给加。
  const addableApis = Object.keys(catalogProtocols ?? {}).filter(api => occupied[api] === undefined).sort()
  const newCompanionApi = addableApis.includes(LISTING_API) ? LISTING_API : addableApis[0]
  const strayIds = new Set(modelDrafts(effectiveProfile.models).map(model => model.id).filter(id => typeof id === 'string' && id.length > 0
    && (needsCompanion ? !catalogModelIds.has(id) : catalogInfo?.ok === false && reportedMissing?.field === 'models' && reportedMissing.id === id)))
  const onlyStrays = strayIds.size > 0 && rowsNow.every(model => strayIds.has(model.id))
  // 目录外的模型里填了安装包目录本来就有的 ID：能保存，只是重复了，提示改用「获取可用模型」加进这一家的目录。
  const catalogDuplicate = mixedCatalog ? companionDraft.find(model => typeof model.id === 'string' && catalogModelIds.has(model.id)) : undefined
  // 默认模型按「条目 + 模型 ID」认；协议改了还没保存时不能设为默认（条目还没建）。
  const savedDefault = snapshot.catalog?.default
  const isCompanionDefault = model => model.__from !== undefined && savedDefault?.provider === model.__from && savedDefault?.model === model.id
  const companionDefaultPending = model => (model.__from !== undefined && parseCompanion(model.__from)?.api !== model.__api ? 'setDefaultProtocolPending' : undefined)
  // 默认模型还在这一家已经删掉的伴随条目下（例如上次搬默认没成功），而这个模型现在在另一个条目里：写明，能一键改过去。
  // 只在默认模型指向的条目在配置里确实不存在时才算：手写的同形条目、被改了显示名的条目还在，默认设在那里是用户自己的选择。
  const providersNow = schema.getPath(namespace.value, ['providers'])
  const defaultRouteGone = savedDefault !== undefined && !(isRecordValue(providersNow) && providersNow[savedDefault.provider] !== undefined)
  const danglingDefault = !defaultRouteGone || parseCompanion(savedDefault.provider)?.origin !== provider ? undefined
    : companionRowsOf(companionBase).find(model => model.id === savedDefault.model)
  /** 把默认模型改到它现在所在的条目；成功、失败都写在页头。 */
  const moveDefault = async (model, route) => {
    const moved = await app.ops.setDefaultModel(route, model)
    if (moved.ok === true) {
      await app.store.load()
      setNotice({ ok: true, text: app.t('defaultMoved', { model, name: companionNameFor(parseCompanion(route).api) }) })
      return
    }
    const reason = app.t(`default${['notSavable', 'unknownModel'].includes(moved.reason) ? moved.reason : 'other'}`, { message: moved.message ?? '' })
    setNotice({ ok: false, text: app.t('defaultMoveFailed', { model, reason }) })
  }

  // ---- 设为默认模型 ----
  // 目录线路的 models 为空时仍提供整个安装目录。可设默认的 ID 只从已保存的配置和目录取。
  const savedModels = family === 'pi-ai' && !declared && !hasFixedModels(fallback) ? inherited : fallback.models
  const savedIds = useMemo(() => new Set(modelDrafts(savedModels).map(model => model.id)), [savedModels])
  const setDefault = async (model, route = provider) => {
    setNotice(undefined)
    const result = await app.ops.setDefaultModel(route, model)
    if (result.ok === true) {
      await app.store.load()
      setNotice({ ok: true, text: app.t('defaultSaved', { model }) })
      return
    }
    const reason = app.t(`default${['notSavable', 'unknownModel'].includes(result.reason) ? result.reason : 'other'}`, { message: result.message ?? '' })
    setNotice({ ok: false, text: app.t('defaultFailed', { reason }) })
  }

  // ---- 保存 ----
  const [saveState, setSaveState] = useState({ busy: false })
  const validateOwn = rows => validateModels(rows) ?? (catalogIds !== undefined ? validateReasoningByRow(rows, ownReasoning)
    : allLevels.length > 0 ? validateReasoningEfforts(rows, reasoning.levelsOnly ? reasoning.levels : undefined) : undefined)
  const modelFailure = validateOwn(rowsNow)
  /** 区分混合目录无法推断协议、没有读到目录因而未能移除失效的修改、自定义线路未指定协议，其他错误保留原文。 */
  const saveFailedText = (message) => {
    const missing = missingCatalogModel(message)
    if (missing?.field === 'models') return app.t('saveNeedsApi', { model: missing.id, provider: meta.name })
    if (missing !== undefined && !inheritedStaleIds.includes(missing.id)) return app.t('saveOverridesMissing', { model: missing.id })
    const missingApi = /model "([^"]+)" needs an api/.exec(message)
    return missingApi ? app.t('saveRouteNeedsApi', { model: missingApi[1], provider: meta.name }) : app.t('saveFailed', { message })
  }
  const canClearKey = (ref, revision) => {
    const latest = app.store.getSnapshot()
    const fresh = latest.namespaces.get(namespace.ns)
    if (!credentialSnapshotReady(latest) || fresh?.revision !== revision) return false
    const target = latest.rows.find(item => item.entry.provider === provider && item.configured)
    if (!target) return false
    const companions = companionsOf(fresh)
    const users = credentialUsers(latest.rows.filter(item => item.configured), ref, provider)
      .filter(route => !Object.hasOwn(companions, route))
    const view = keyViewOf(target, users)
    return view.canClear && view.ref === ref
  }
  const keyConflict = applied => setSaveState({ conflict: true, error: app.t(applied ? 'keyChangedAfterSave' : 'keyChanged') })
  const save = async () => {
    if (readOnly || replacePending || protocolBlocked || keyReadBlocked || modelWriteBlocked || strayIds.size > 0 || pendingModelEdit !== undefined) return
    if (modelFailure !== undefined) { setSaveState({ error: app.t('modelRowFailure', { index: modelFailure.index + 1, message: app.t(modelFailure.key) }) }); return }
    if (companionFailure !== undefined) { setSaveState({ error: app.t('modelRowFailure', { index: companionFailure.index + 1, message: app.t(companionFailure.key) }) }); return }
    if (companionBlock !== undefined) { setSaveState({ error: companionBlock }); return }
    if (urlInvalid) { setSaveState({ error: app.t('customBaseUrlInvalid') }); return }
    if (retryFailure !== undefined) { setSaveState({ error: retryFailure.message }); return }
    const removing = typeof keyDraft === 'object' && keyDraft !== null
    // 清除目录里的提供商存的派生凭据时，一并去掉配置里点名它的 apiKeyEnv，让它回到原生认证（照官方 rc.2 ProviderEditor.tsx:248-249）。
    const clearsDerivedRef = removing && family === 'pi-ai' && !declared && row.entry.nativeAuth !== undefined && draft.apiKeyEnv === deriveKeyRef(provider)
    const kept = withoutOverrides(draft, staleIds)
    let next = clearsDerivedRef ? Object.fromEntries(Object.entries(kept).filter(([key]) => key !== 'apiKeyEnv')) : kept
    // 只换这一家：配置改点名另起的凭据名，新密钥存到它下面；写配置以后快照可能重读或尚未重读，成功后再记住它。
    const keyTarget = separate.replacement ?? (replaceChoice !== undefined && replaceMode === 'only' ? onlyRef : effectiveKeyRef)
    if (keyTarget !== effectiveKeyRef) next = { ...next, apiKeyEnv: keyTarget }
    const modelProblem = family === 'pi-ai' ? modelProfileProblem(next, inheritedProfile) : undefined
    if (modelProblem !== undefined) { setSaveState({ error: app.t(modelProblem) }); return }
    // pi-ai 的配置只在要存 key 时才点名派生的凭据名，否则保留提供商自己的认证方式。
    if (family === 'pi-ai' && keyValue.length > 0 && row.apiKeyEnv === undefined && next.apiKeyEnv === undefined) next = { ...next, apiKeyEnv: effectiveKeyRef }
    if (path.length === 0) {
      const node = schema.nodeAtPath(rootSchema, [])
      const problem = node === undefined ? undefined : schema.validate(node, next)
      if (problem !== undefined) { setSaveState({ error: problem }); return }
    }
    setSaveState({ busy: true })
    setRemovedOverrides([])
    let writeView = namespace, writeRevision = base.revision
    const version = removing || (keyValue && !committedKeyRef && keyTarget === effectiveKeyRef) ? draftVersion : undefined
    if (keyValue || removing) {
      await app.store.load({ credentialRef: version?.ref })
      const read = app.store.getSnapshot()
      if (read.providerReadError || read.credentialError || read.status !== 'ready' || (read.catalogError && writingModels)) {
        setSaveState({ busy: false })
        return
      }
      if (version && (version.ref !== keyTarget || credentialChanged(read, version))) return keyConflict(keyDraft?.committed)
    }
    if (keyValue) {
      const latest = app.store.getSnapshot()
      const fresh = latest.namespaces.get(namespace.ns)
      const target = latest.rows.find(item => item.entry.provider === provider)
      const companions = fresh && companionsOf(fresh)
      const users = target && companions && credentialReplaceSharers(latest.rows, effectiveKeyRef, target)
        .filter(route => !Object.hasOwn(companions, route)).sort()
      if (!credentialSnapshotReady(latest) || !users
        || keyRefOf(target) !== effectiveKeyRef || target.entry.settingsNs !== namespace.ns
        || JSON.stringify(target.entry.settingsPath) !== JSON.stringify(path)
        || effectiveKeyRef !== (base.original?.apiKeyEnv ?? inheritedProfile.apiKeyEnv ?? deriveKeyRef(provider))
        || (!committedKeyRef && fresh.revision !== base.revision)) {
        setSaveState({ conflict: true })
        return
      }
      if (JSON.stringify([effectiveKeyRef, ...users]) !== sharing) {
        setReplaceMode(undefined)
        setSaveState(committedKeyRef ? { error: app.t('conflict') } : { conflict: true })
        return
      }
      if (committedKeyRef) {
        // 可接受别家的修订，但不能把旧的本家草稿写到被改过的配置或伴随条目上。
        if (!target.configured || JSON.stringify(userOf(fresh)) !== JSON.stringify(base.original)
          || JSON.stringify(companions) !== JSON.stringify(companionBase)) {
          setSaveState({ conflict: true })
          return
        }
        if (keyTarget === committedKeyRef && target.credential?.configured) {
          separate.markTaken()
          setSaveState({ error: app.t('keyProbeFailed') })
          return
        }
        writeView = fresh
        writeRevision = fresh.revision
      }
    }
    if (removing) {
      if (base.revision !== keyDraft.revision || !canClearKey(keyDraft.ref, keyDraft.revision)) {
        setSaveState({ conflict: true })
        return
      }
    }
    // 原提供商和伴随条目的修改在同一次写入里完成；凭据名、地址变了，伴随条目同一次跟着改。
    let companionRef = companionKeyRef(provider, next, row.entry.nativeAuth?.env)
    if (companionsInvolved && !next.apiKeyEnv && !removing) {
      const refs = [...new Set([deriveKeyRef(provider), ...(row.entry.nativeAuth?.env ?? []).filter(ref => /_API_KEY$/.test(ref))])]
      const answer = await app.ops.describeCredentials?.(refs)
      if (answer && !answer.ok) { setSaveState({ error: app.t('keyProbeFailed') }); return }
      companionRef = refs.find(ref => answer?.value?.[ref]?.configured === true) ?? catalogInfo?.keyRef ?? companionRef
    }
    const companionOps = !companionsInvolved ? [] : companionPlan({
      origin: provider, current: companionBase, wanted: companionWanted,
      keyRef: companionRef, entries: companionEntriesFor(next), nameFor: companionNameFor,
      taken: Object.keys(occupied).map(api => companionRoute(provider, api)),
    })
    // 默认模型在伴随条目里、这次换了协议：写入后把默认改到新条目（DSH 不会自己跟过去，会留在已经删掉的条目上）。
    const movedDefault = savedDefault === undefined ? undefined
      : companionDraft.find(model => model.__from === savedDefault.provider && model.id === savedDefault.model && parseCompanion(model.__from)?.api !== model.__api)
    const ownOps = family === 'pi-ai' && !declared ? modelProfileOps(path, base.original, next, pathOps) : pathOps(path, base.original, next)
    const ops = [...ownOps, ...companionOps]
    const binding = {
      provider, ns: namespace.ns, path, version, changed: app.t(ops.length ? 'keyWriteChanged' : 'conflict'),
      users: JSON.stringify(keyTarget === effectiveKeyRef ? replaceSharers.slice().sort() : []),
      usersOf: (rows, current, view) => {
        const companions = companionsOf(view)
        return credentialReplaceSharers(rows, keyTarget, current).filter(id => !Object.hasOwn(companions, id))
      },
    }
    // 撤回时恢复写入前的配置，但不写回其中失效的修改，否则 DSH 会拒绝撤回。按写入前的配置判断，草稿可能已经改过。
    const undoStale = staleOverrideIds(userOf(writeView)?.modelOverrides, inherited)
    const newKey = keyTarget !== effectiveKeyRef ? {
      binding,
      ref: keyTarget, value: keyValue,
      refresh: revision => {
        if (revision !== undefined) {
          setBase(current => ({ original: withoutOverrides(current.original, undoStale), revision }))
          setDraft(current => withoutOverrides(current, undoStale))
          setRemovedOverrides(undoStale)
        }
        separate.refresh()
      },
    } : undefined
    let keyError
    let savedRevision = writeRevision
    if (ops.length > 0) {
      const undoView = undoStale.length === 0 ? writeView
        : { ...writeView, user: { ...writeView.user, providers: { ...writeView.user.providers, [provider]: withoutOverrides(userOf(writeView), undoStale) } } }
      const written = await writeProviderSettings(app, undoView, ops, writeRevision, newKey)
      keyError = written.keyError
      if (written.kind === 'conflict') { setSaveState({ conflict: true }); return }
      if (written.kind !== 'written') {
        setSaveState({ error: saveFailedText(written.message), catalogUnread: missingCatalogModel(written.message)?.field === 'modelOverrides' })
        return
      }
      savedRevision = written.view.revision
      setRemovedOverrides(staleIds)
      if (removing) setKeyDraft({ ...keyDraft, revision: written.view.revision, committed: true })
      if (checkChanged) {
        checkVersion.current++
        app.store.setCheck(provider, undefined)
      }
      // 写进去了：页头那条「保存后写入」的提示不再属实。没写成功时草稿还带着这些改动，提示留着。
      setNotice(undefined)
      if (keyTarget !== effectiveKeyRef) setCommittedKeyRef(keyTarget)
      const original = userOf(written.view)
      setBase({ original, revision: written.view.revision })
      setDraft(structuredClone(original ?? {}))
      if (companionOps.length > 0) {
        const companions = companionsOf(written.view)
        setCompanionBase(companions)
        setCompanionDraft(companionRowsOf(companions))
        setCompanionUrlChoice({})
      }
      // 配置写好了就搬默认，不等后面存密钥：存密钥失败时默认也已经跟过去；搬没成功时页头写明，页面上还留着「改过去」可以再点。
      if (movedDefault !== undefined) {
        await app.store.load()
        await moveDefault(movedDefault.id, companionRoute(provider, movedDefault.__api))
      }
    }
    if (removing) {
      const committed = ops.length > 0 || keyDraft.committed
      const removed = await removeCheckedCredential(app, version, () => canClearKey(keyDraft.ref, savedRevision))
      if (removed === keyChanged) return keyConflict(committed)
      if (removed === keyUseChanged) {
        if (!credentialSnapshotReady(app.store.getSnapshot())) {
          setSaveState({ error: committed ? app.t('keyRemoveApplied', { message: '' }).trim() : undefined })
        } else setSaveState({ conflict: true, error: app.t(committed ? 'keyRemoveChanged' : 'conflict') })
        return
      }
      if (removed !== undefined) {
        setSaveState({ error: app.t(committed ? 'keyRemoveApplied' : 'saveFailed', { message: removed }) })
        return
      }
    }
    if (keyValue.length > 0) {
      const stored = newKey ? keyError : await app.ops.storeCredential(keyTarget, keyValue, { binding, revision: savedRevision, createOnly: replaceMode === 'only' || committedKeyRef !== undefined, unavailable: app.t('keyProbeFailed') })
      if (stored === keyChanged) return keyConflict(ops.length > 0)
      if (stored !== undefined) { setSaveState({ error: app.t('saveFailed', { message: stored }) }); return }
    }
    if (keyDirty && !checkChanged) {
      checkVersion.current++
      app.store.setCheck(provider, undefined)
    }
    setKeyDraft(undefined)
    setReplaceMode(undefined)
    setCommittedKeyRef(undefined)
    setSaveState({ busy: false })
    setSavedHere(true)
    await app.store.load()
  }
  const resetDraft = (fresh) => {
    const original = fresh ? userOf(fresh) : base.original
    const companions = fresh ? companionsOf(fresh) : companionBase
    if (fresh) {
      setBase({ original, revision: fresh.revision })
      setCompanionBase(companions)
    }
    setNotice(undefined)
    setRemovedOverrides([])
    setDraft(structuredClone(original ?? {}))
    setKeyDraft(undefined)
    setReplaceMode(undefined)
    setCommittedKeyRef(undefined)
    setCompanionDraft(companionRowsOf(companions))
    setCompanionUrlChoice({})
    setPendingModelEdit(undefined)
    setFollowCatalogPlan(undefined)
    setSaveState({ busy: false })
  }
  const reload = async () => {
    if (busy) return
    setSaveState({ conflict: true, reloading: true })
    await app.store.load()
    const latest = app.store.getSnapshot()
    const fresh = latest.namespaces.get(namespace.ns)
    if (latest.status !== 'ready' || !fresh || latest.providerReadError || latest.credentialError || latest.catalogError) {
      setSaveState({ conflict: true, error: app.t('reloadFailed') })
      return
    }
    resetDraft(fresh)
  }
  const cancel = () => {
    if (keyDraft?.committed) void app.store.load()
    resetDraft(namespace.revision > base.revision ? namespace : undefined)
  }

  // ---- 删除 ----
  // 只有凭据名由本提供商派生、已配置且可写、且没有其他提供商共用时，删配置后才顺手清凭据。
  const removableCredentialRefOf = (rows, targetRow) => {
    if (targetRow?.apiKeyEnv !== deriveKeyRef(provider)) return undefined
    if (targetRow.credential?.configured !== true || targetRow.credential.writable !== true) return undefined
    const sharers = credentialUsers(rows.filter(candidate => candidate.configured === true), targetRow.apiKeyEnv, provider).filter(notOwnCompanion)
    return sharers.length === 0 ? targetRow.apiKeyEnv : undefined
  }
  const credentialRef = credentialSnapshotReady(snapshot) ? removableCredentialRefOf(snapshot.rows, row) : undefined
  const deleteTarget = (view, candidate) => JSON.stringify([
    candidate.entry.settingsNs, candidate.entry.settingsPath, candidate.apiKeyEnv, candidate.disabled, candidate.savedGroup?.stamp,
    userOf(view), schema.getPath(view.value, path), companionsOf(view),
  ])
  const [deletePlan, setDeletePlan] = useState()
  const confirmed = deletePlan ?? { credentialRef, ownRoutes, target: deleteTarget(namespace, row),
    version: credentialRef && credentialVersionOf(snapshot, credentialRef) }
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState(undefined)
  const confirmDelete = async () => {
    setDeleting(true)
    setDeleteError(undefined)
    try {
      // 连同伴随条目一起删，同一次写入。按最新的配置找（这一页有未保存的修改时，页面上的那份不随别处的修改刷新），带上它的 revision。
      await app.store.load({ credentialRef: confirmed.credentialRef })
      const latest = app.store.getSnapshot()
      const fresh = latest.namespaces.get(namespace.ns)
      if (latest.status !== 'ready' || !latest.writable || !fresh) { setDeleteError(app.t('conflict')); return }
      const freshRows = latest.rows ?? []
      const freshRow = freshRows.find(candidate => candidate.entry.provider === provider)
      // 重新读配置后按最新快照复核共享者；确认框打开期间可能已有新提供商共用了同一把凭据。
      if (!freshRow?.removable || confirmed.target !== deleteTarget(fresh, freshRow)) { setDeleteError(app.t('conflict')); return }
      const companions = freshRow.disabled ? [...ownRoutes] : Object.keys(companionsOf(fresh))
      const sameCompanions = companions.length === confirmed.ownRoutes.size && companions.every(route => confirmed.ownRoutes.has(route))
      const freshCredentialRef = sameCompanions && credentialSnapshotReady(latest) &&
        confirmed.credentialRef === removableCredentialRefOf(freshRows, freshRow) ? confirmed.credentialRef : undefined
      if (freshCredentialRef && credentialChanged(latest, confirmed.version)) { setDeleteError(app.t('keyChangedDelete')); return }
      // 先写配置，成功后才删凭据：写配置冲突或失败时，凭据原样留着。
      // 两边同时有值时先清理副本，否则删除生效配置后提供商会重新出现在停用列表。
      if (freshRow.savedGroup) {
        const result = await app.ops.changeProvider({ provider, action: freshRow.disabled ? 'delete' : 'enable',
          revision: fresh.revision, stamp: freshRow.savedGroup.stamp })
        if (!result.ok) { setDeleteError(app.t(result.reason === 'conflict' ? 'providerChanged' : 'providerWriteFailed')); return }
      }
      const written = freshRow.disabled ? { kind: 'written', view: fresh }
        : await app.ops.writeSettings(namespace.ns, [{ op: 'unset', path: [...path] }, ...companions.map(route => ({ op: 'unset', path: ['providers', route] }))], fresh.revision)
      if (written.kind === 'conflict') { setDeleteError(app.t('conflict')); return }
      if (written.kind !== 'written') { setDeleteError(written.message); return }
      if (freshCredentialRef !== undefined) {
        const result = await removeCheckedCredential(app, confirmed.version, after =>
          after.namespaces.get(namespace.ns)?.revision === written.view.revision
          && credentialUsers(after.rows.filter(r => r.configured), freshCredentialRef).length === 0)
        const removed = result === keyChanged ? app.t('keyChangedKept') : result === keyUseChanged ? app.t('conflict') : result
        // 配置已经删了，这一页的提供商可能已经不在（自定义的提供商）：回到列表页，带着这条提示，写明留下的凭据名。
        if (removed !== undefined) {
          app.store.setCheck(provider, undefined)
          await app.store.load()
          go({ page: 'list', notice: app.t('deleteCredentialLeft', { ref: freshCredentialRef, message: removed }) })
          return
        }
      }
      app.store.setCheck(provider, undefined)
      await app.store.load()
      go({ page: 'list' })
    } finally {
      setDeleting(false)
    }
  }

  const [switching, setSwitching] = useState(false)
  const busy = saveState.busy === true || saveState.reloading === true || deleting || switching
  const keyReadBlocked = keyDirty && !credentialSnapshotReady(snapshot)
  const writingModels = companionModelsChanged || modelsChanged || removalPending
  const modelWriteBlocked = (waitingForCatalog || !!snapshot.catalogError) && writingModels
  const blockedSave = busy || readOnly || modelWriteBlocked || keyReadBlocked || protocolBlocked || saveState.conflict === true || urlInvalid || keyFailure !== undefined || keyTaken !== undefined || replacePending
    || retryFailure !== undefined || modelFailure !== undefined || strayIds.size > 0 || companionFailure !== undefined || companionBlock !== undefined
    || pendingModelEdit !== undefined
  // 输入新密钥时，选项已经说了谁也在用这个凭据名，不再挂「不能在这里清除」。
  const keyError = keyFailure !== undefined ? app.t(keyFailure) : keyTaken ?? (replaceChoice === undefined ? clearBlocked : undefined)
  const shownHint = keyError !== undefined ? { text: keyError, tone: keyFailure !== undefined || keyTaken !== undefined ? 'err' : 'hint' }
    : geminiKeyMissing ? { text: app.t('protocolNeedsKey'), tone: 'hint' } : replaceChoice !== undefined ? undefined : keyHint
  // ---- 更新能力数据（入口 B）：只列这一家要改的行；确认后只改本页草稿，由底栏「保存」写入 ----
  // 伴随模型按各自的协议和地址收窄能力。目录未返回时，已有条目仍按保存的地址比较。
  const companionEndpoint = api => addressFor(api, draft) ?? storedUrlOf(api)
  const companionEndpoints = companionDraft.map(model => companionEndpoint(model.__api))
  const capabilityTargets = () => ({
    list: [
      { provider, revision: base.revision, name: meta.name, meta, tags: [meta.tag, declared ? app.t('customTag') : undefined].filter(Boolean), rows: rowsNow, endpoint: urlNow, family, levelsFor: ownReasoning, own: true },
      ...companionDraft.length === 0 ? [] : [{
        provider: `${provider}--outside`, revision: base.revision, name: app.t('companionModels'), meta, tags: [], rows: companionDraft, endpoints: companionEndpoints, family: 'pi-ai', levelsFor: companionReasoning,
      }],
    ],
    unreadable: [],
  })
  const applyCapabilityPlan = (plan) => {
    if (waitingForCatalog) return { conflict: true }
    for (const { target, changes } of plan.groups) {
      const current = target.own ? rowsNow : companionDraft
      const endpointChanged = target.own ? target.endpoint !== urlNow : JSON.stringify(target.endpoints) !== JSON.stringify(companionEndpoints)
      if (changes.length && (target.revision !== namespace.revision || endpointChanged
        || JSON.stringify(target.rows) !== JSON.stringify(current))) return { conflict: true }
    }
    for (const group of plan.groups) {
      if (group.changes.length === 0) continue
      const next = applyCapabilityChanges(group.target.rows, group.changes)
      if (group.target.own === true) setDraft(current => family === 'pi-ai' && !declared && inherited !== undefined
        ? modelProfileForRows(current, next, catalogBaseRows, fixedModels, group.target.rows)
        : { ...current, models: next })
      else setCompanionDraft(next)
    }
    return { models: plan.models, changes: plan.changes }
  }
  const applyModelEdit = (profile, models, extras) => {
    const next = family === 'pi-ai' && !declared
      ? modelProfileForRows(profile, models, catalogBaseRows, fixedModels, rowsNow) : { ...profile, models }
    const problem = family === 'pi-ai' ? modelProfileProblem(next, inheritedProfile) : undefined
    if (problem) return { error: app.t(problem) }
    setDraft(next)
    if (extras) setCompanionDraft(extras)
  }
  const editModels = (models, extras) => {
    if (waitingForCatalog) return { error: app.t(catalogFailed ? 'followCatalogUnavailable' : 'catalogLoading') }
    if (extras) {
      const failure = validateOwn(models) ?? validateCompanions(extras)
      if (failure) return { error: app.t('modelRowFailure', { index: failure.index + 1, message: app.t(failure.key) }) }
      if (models === rowsNow) { setCompanionDraft(extras); return }
    }
    if (!models.length) return { error: app.t('modelLastRequired') }
    const identityChanged = models.length !== rowsNow.length || models.some((model, index) => model.id !== rowsNow[index]?.id)
    const targetIds = new Set(models.map(model => model.id))
    const overrides = isRecordValue(draft.modelOverrides) ? draft.modelOverrides : {}
    const catalogIds = new Set(catalogBaseRows.map(model => model.id))
    const mergeIds = models.filter(model => !catalogIds.has(model.id) && isRecordValue(overrides[model.id])).map(model => model.id)
    const mergeSet = new Set(mergeIds)
    const invalid = Object.keys(overrides).filter(id => !targetIds.has(id) && !mergeSet.has(id))
    if (identityChanged && (invalid.length > 0 || mergeIds.length > 0)) {
      const conflicts = mergeIds.flatMap(id => Object.entries(overrides[id]).flatMap(([field, savedValue]) => {
        const model = models.find(entry => entry.id === id)
        return model && Object.hasOwn(model, field) && JSON.stringify(model[field]) !== JSON.stringify(savedValue)
          ? [{ key: JSON.stringify([id, field]), model: id, field, rowValue: model[field], savedValue }]
          : []
      }))
      setPendingModelEdit({ models, extras, invalid, mergeIds, conflicts, choices: {}, revision: base.revision, modelState: modelState() })
      return { pending: true }
    }
    return applyModelEdit(draft, models, extras)
  }
  const setPendingModelEditChoice = (key, choice) => setPendingModelEdit(current => ({ ...current, choices: { ...current.choices, [key]: choice } }))
  const continueModelEditAfterResolvingOverrides = () => {
    const pending = pendingModelEdit
    if (!pending || waitingForCatalog) return
    const latest = app.store.getSnapshot().namespaces?.get(namespace.ns)
    if (latest?.revision !== pending.revision || pending.modelState !== modelState()) {
      setPendingModelEdit(undefined)
      setNotice({ ok: false, text: app.t('followCatalogChanged') })
      return
    }
    const profile = { ...draft, modelOverrides: { ...(draft.modelOverrides ?? {}) } }
    const models = pending.models.map(model => {
      if (!pending.mergeIds.includes(model.id)) return model
      const saved = profile.modelOverrides[model.id]
      const merged = { ...model }
      for (const [field, value] of Object.entries(saved ?? {})) {
        const key = JSON.stringify([model.id, field])
        if (pending.choices[key] !== 'row') merged[field] = value
      }
      delete profile.modelOverrides[model.id]
      return merged
    })
    for (const id of pending.invalid) delete profile.modelOverrides[id]
    if (Object.keys(profile.modelOverrides).length === 0) delete profile.modelOverrides
    const result = applyModelEdit(profile, models, pending.extras)
    if (result?.error) setNotice({ ok: false, text: result.error })
    setPendingModelEdit(undefined)
  }
  const cancelPendingModelEdit = () => setPendingModelEdit(undefined)
  const resetModelDefaults = () => {
    if (waitingForCatalog) return
    setSaveState(current => current.conflict ? current : { busy: false })
    setDraft(current => {
      const next = { ...current }
      if (family === 'pi-ai') delete next.modelOverrides
      else delete next.models
      return next
    })
  }
  const resetAvailable = family === 'pi-ai' && !fixedModels && Object.keys(draft.modelOverrides ?? {}).length > 0
    && Object.keys(inheritedProfile.modelOverrides ?? {}).length === 0
  const modelState = () => JSON.stringify([draft.models, draft.modelOverrides, companionDraft, companionBase])
  const closeStalePreview = () => { setFollowCatalogPlan(undefined); setNotice({ ok: false, text: app.t('followCatalogChanged') }) }
  const openFollowCatalog = () => {
    if (!inherited?.length || !fixedModels || hasFixedModels(inheritedProfile)) return
    const plan = planCatalogFollowing({ ...draft, models: rowsNow }, catalogBaseRows, rowsNow)
    const available = Object.keys(catalogProtocols ?? {})
    const api = available.includes(ownProtocol) ? ownProtocol : available.length === 1 ? available[0] : undefined
    const moved = []
    const blocked = []
    for (const model of plan.outside) {
      const key = companionDraft.some(existing => existing.id === model.id) ? 'followCatalogDuplicate'
        : api === undefined ? 'followCatalogProtocol' : occupied[api] !== undefined || addressFor(api, draft) === undefined ? 'followCatalogDestination' : undefined
      if (key) blocked.push({ model: model.id, key })
      else moved.push({ ...model, __api: api, __from: provider })
    }
    setFollowCatalogPlan({ ...plan, moved, blocked, revision: base.revision, ns: namespace.ns, path: JSON.stringify(path), original: structuredClone(base.original ?? {}), companionBase: structuredClone(companionBase), modelState: modelState() })
  }
  const confirmFollowCatalog = (removeInvalid = false) => {
    const plan = followCatalogPlan
    const latest = app.store.getSnapshot().namespaces?.get(namespace.ns)
    if (!plan || plan.blocked.length || (plan.invalid?.length > 0 && !removeInvalid)) return
    if (plan.revision !== base.revision || latest?.revision !== plan.revision || namespace.revision !== plan.revision || plan.ns !== namespace.ns
      || plan.path !== JSON.stringify(path) || plan.modelState !== modelState()) { closeStalePreview(); return }
    setDraft(current => {
      const next = { ...current }
      delete next.models
      const overrides = { ...(plan.profile.modelOverrides ?? {}) }
      if (removeInvalid) for (const item of plan.invalid ?? []) delete overrides[item.id]
      if (Object.keys(overrides).length === 0) delete next.modelOverrides
      else next.modelOverrides = overrides
      return next
    })
    if (plan.moved.length) setCompanionDraft(current => [...current, ...plan.moved])
    setFollowCatalogPlan(undefined)
  }
  const retryProtocols = companionsInvolved && catalogInfo?.ok === false
  const retryCatalog = () => {
    if (catalogFailed) setCatalogAttempt(n => n + 1)
    if (retryProtocols) setProtocolAttempt(n => n + 1)
  }
  const catalogRetry = h(ui.Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: retryCatalog }, app.t('retry'))
  const capabilityAction = readOnly ? null : h(CapabilitiesUpdate, {
    app, targets: capabilityTargets, onApply: applyCapabilityPlan,
    capabilities: snapshot.capabilities, comparisonKey: JSON.stringify([provider, namespace.revision, protocol, schemaLevels, urlNow, rowsNow, companionDraft, companionEndpoints]),
    onDone: result => setNotice(result.conflict ? { ok: false, text: app.t('conflict') } : { ok: true, text: app.t('capDoneDraft', result) }),
    disabled: busy || waitingForCatalog,
  })
  const selection = snapshot.catalog?.default
  const toggle = row.removable && !readOnly ? h(ProviderToggle, {
    app, row, namespace, meta, busy: busy || !!snapshot.catalogError, setSwitching, readError: snapshot.providerReadError,
    dirty: !row.disabled && (dirty || !!pendingModelEdit || !!saveState.conflict),
    onSwitched: removed => setNotice(removed.length === 0 ? undefined : { ok: true, text: app.t('providerModelsRemoved', { models: listed(removed) }) }),
    selection: selection?.provider === provider || ownRoutes.has(selection?.provider) ? selection : undefined,
  }) : null
  const deleteButton = row.removable && !readOnly ? h('button', { type: 'button', className: 'dms-danger', style: { marginTop: '8px' }, disabled: busy, onClick: () => { setDeleteError(undefined); setDeletePlan(confirmed) } },
    app.t('deleteProvider', { provider: meta.name })) : null
  const deleteModal = h(ProviderDetailDeleteModal, {
    app, open: deletePlan !== undefined, deleting, onClose: () => setDeletePlan(undefined), meta, ...confirmed, companionNameFor, confirmDelete, deleteError,
  })
  const readFailure = h(ModelReadFailure, { app, snapshot, providers: !toggle })
  const sentences = (...parts) => parts.filter(Boolean).join(punctuation(app).sentence)
  const listed = ids => ids.join(punctuation(app).list)
  // 没有读到目录时不能确认全部型号，只写 DSH 报出的那一个，也不移除。
  const reportedOnly = (catalogFailed || catalogEmpty) && reportedMissing?.field === 'modelOverrides' && effectiveProfile.modelOverrides?.[reportedMissing.id] !== undefined
  const problems = [
    reportedMissing === undefined ? configError : undefined,
    strayIds.size > 0 ? sentences(app.t('modelOutsideCatalog', { ids: listed([...strayIds]) }),
      app.t(onlyStrays ? 'modelOutsideCatalogReplace' : 'modelOutsideCatalogRemove'),
      needsCompanion && newCompanionApi !== undefined && app.t('modelOutsideCatalogReadd')) : undefined,
    staleIds.length > 0 || reportedOnly ? sentences(app.t('modelOverridesMissing', { models: listed(reportedOnly ? [reportedMissing.id] : staleIds) }),
      removalPending && app.t('modelOverridesMissingRemove')) : undefined,
    inheritedStaleIds.length > 0 ? app.t('modelOverridesInherited', { models: listed(inheritedStaleIds) }) : undefined,
  ].filter(Boolean)
  // 配置写入后密钥没有保存成功时，也要写明哪些修改已经移除。
  const savedText = sentences(savedHere && !dirty && app.t('saved', { provider: meta.name }),
    removedOverrides.length > 0 && app.t('modelOverridesRemoved', { models: listed(removedOverrides) })) || undefined
  if (row.disabled) return h(Fragment, null,
    h(DetailHeader, { app, snapshot, row, go }), readFailure, toggle, deleteButton, deleteModal)
  return h(Fragment, null,
    h(DetailHeader, { app, snapshot, row, go, saved: savedText, notice, action: capabilityAction, problems }),
    toggle,
    readFailure,
    waitingForCatalog && !catalogFailed ? h('p', { className: 'dms-note', role: 'status' }, app.t('catalogLoading')) : null,
    catalogFailed && !fixedModels ? h('div', { className: 'dms-row' },
      h('p', { className: 'dms-note dms-err', role: 'alert' }, app.t('followCatalogUnavailable')), catalogRetry) : null,
    catalogEmpty ? h('p', { className: 'dms-note' }, app.t('followCatalogEmpty')) : null,
    showKey ? h('div', { className: 'dms-field' },
      h(ApiKeyInput, {
        app, id: `dms-key-${provider}`, view: keyView, draft: keyDraft, disabled: readOnly || busy || !!snapshot.credentialError, invalid: keyFailure !== undefined,
        hint: shownHint?.text, hintTone: shownHint?.tone,
        onDraft: (next) => { setKeyDraft(next?.remove ? { ...next, ref: keyView.ref, revision: namespace.revision } : next); setSaveState({ busy: false }); if (typeof next !== 'string' || next.trim().length === 0) setReplaceMode(undefined) },
      }),
      replaceChoice === undefined ? null : h(Fragment, null,
        h('p', { id: `dms-key-${provider}-choice-notice`, className: 'dms-hint' }, spaced(app.t('keyReplaceNotice', { ref: effectiveKeyRef, provider: replaceWith }))),
        h(KeyChoice, { id: `dms-key-${provider}-choice`, label: app.t('keyField'), describedBy: `dms-key-${provider}-choice-notice`, value: replaceMode, options: replaceChoice, disabled: readOnly || busy, onChange: setReplaceMode })),
      separate.control(readOnly || busy),
      replaceMode === 'only' ? h(SeparateKeyRetry, { app, retry: separate.retry }) : null,
      meta.keyUrl === undefined ? null : h('p', { className: 'dms-hint' }, h(ExternalLink, { href: meta.keyUrl }, app.t('keyGet'))))
      : h('p', { className: 'dms-hint' }, app.t('keyNotNeeded')),
    h('div', { className: 'dms-row' },
      h(ui.Button, { variant: 'outline', size: 'sm', disabled: busy || checking || checkBlocked !== undefined, onClick: () => { void runCheck() } }, checking ? app.t('checking') : app.t('check')),
      checkBlocked !== undefined ? (checkBlocked && h('span', { className: 'dms-hint' }, checkBlocked))
        : check === undefined || !check.ok ? null
          : h(State, { status: { tone: 'ok', text: app.t('checkOk', { model: check.model, seconds: (check.ms / 1000).toFixed(1), time: formatClock(app, check.at) }) } })),
    checkBlocked === undefined && check !== undefined && !check.ok
      ? h('p', { className: 'dms-note dms-err', role: 'alert' }, app.t('checkFailedLine', { reason: reasonText(app, check, meta, false), model: check.model ?? '', time: formatClock(app, check.at) })) : null,
    pendingModelEdit === undefined ? null : h(PendingModelEditPrompt, {
      app, pending: pendingModelEdit, promptRef: pendingModelEditRef,
      onCancel: cancelPendingModelEdit,
      onChoice: setPendingModelEditChoice,
      onContinue: continueModelEditAfterResolvingOverrides,
    }),
    h(ModelsEditor, {
      app, family, rows: rowsNow, inherited: ownModels === undefined && !declared, overridePending: ownModels !== undefined && base.original?.models === undefined,
      disabled: readOnly || busy || waitingForCatalog, waitingForCatalog,
      onChange: models => {
        const result = editModels(models)
        if (result?.error) setNotice({ ok: false, text: result.error })
      },
      onPick: editModels,
      onReset: declared ? undefined : family === 'pi-ai' ? (resetAvailable ? resetModelDefaults : undefined) : resetModelDefaults,
      resetLabel: family === 'pi-ai' ? 'resetLocalOverrides' : undefined,
      reasoningLevels: reasoning.levels, levelsOnly: reasoning.levelsOnly, reasoningOf: catalogIds === undefined ? undefined : ownReasoning, inputDefaults, reasoningIds, defaultModel, catalogIds, outsideIds: strayIds, savedIds, endpoint: urlNow,
      capabilities: snapshot.capabilities,
      catalogFollowStatus: family === 'pi-ai' && !declared && fixedModels
        ? {
            fixed: true, retry: catalogFailed ? catalogRetry : null,
            available: inherited?.length > 0 && !hasFixedModels(inheritedProfile),
            messageKey: catalogFailed ? 'fixedModelsDirectoryFailed' : inherited === undefined ? 'fixedModelsDirectoryLoading' : hasFixedModels(inheritedProfile) ? 'fixedModelsInherited' : undefined,
            missing: catalogBaseRows.filter(model => !rowsNow.some(current => current.id === model.id)).length,
          }
        : undefined,
      onFollowCatalog: openFollowCatalog,
      resetAvailable,
      onSetDefault: readOnly || snapshot.catalogError ? undefined : (model) => { void setDefault(model) },
      // 模型列表里全是失效型号时，要先获取才能删除最后一个，再要求先保存就互相等待。
      discover, discoverBlocked: discoverNeedsSave && onlyStrays ? app.t('fetchNeedsCancel') : discoverBlocked, discoveryInput,
      hideAdd: needsCompanion,
      extraRows: companionDraft,
      adoptExtra: candidate => ({ ...adoptCandidate(candidate, 'pi-ai', companionEndpoint(candidate.companionApi), snapshot.capabilities), __api: candidate.companionApi }),
    }),
    followCatalogPlan === undefined ? null : h(FollowCatalogDialog, { app, plan: followCatalogPlan, onCancel: () => setFollowCatalogPlan(undefined), onConfirm: confirmFollowCatalog }),
    // 为整条线路指定协议后，仍可编辑之前保存的伴随条目。
    companionDraft.length === 0 && !needsCompanion ? null : h(ModelsEditor, {
      app, family: 'pi-ai', rows: companionDraft, inherited: false, showSource: false, disabled: readOnly || busy || waitingForCatalog, endpoint: urlNow, capabilities: snapshot.capabilities,
      hideAdd: !needsCompanion || newCompanionApi === undefined,
      newRow: newCompanionApi === undefined ? undefined : () => ({ id: '', __api: newCompanionApi }),
      heading: app.t('companionModels'),
      headingMeta: companionDraft.length === 0 ? app.t('companionModelsEmpty')
        : app.t('companionModelsMeta', { count: companionDraft.length, names: companionApis.map(companionNameFor).join(punctuation(app).list) }),
      protocolOptions: companionOptions, catalogIds: new Set(), reasoningOf: companionReasoning,
      protocolBlocked: api => (occupied[api] === undefined ? undefined : app.t('protocolOccupied', { protocol: protocolLabel(app, api), name: occupied[api] })),
      isDefault: isCompanionDefault, defaultPendingFor: companionDefaultPending,
      savedIds: new Set(companionRowsOf(companionBase).map(model => model.id)),
      onChange: models => { if (!waitingForCatalog) setCompanionDraft(models) },
      onSetDefault: readOnly || snapshot.catalogError ? undefined : (id, model) => { if (model?.__from !== undefined) void setDefault(id, model.__from) },
    }),
    needsCompanion && newCompanionApi === undefined ? h('p', { className: 'dms-hint' }, app.t('companionAddBlocked')) : null,
    catalogDuplicate === undefined ? null : h('p', { className: 'dms-hint' }, app.t('modelInCatalog', { id: catalogDuplicate.id })),
    danglingDefault === undefined || readOnly || snapshot.catalogError ? null : h('div', { className: 'dms-row' },
      h('p', { className: 'dms-note dms-warn' }, app.t('defaultDangling', { model: danglingDefault.id, name: companionNameFor(danglingDefault.__api) })),
      h(ui.Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: () => { void moveDefault(danglingDefault.id, danglingDefault.__from) } }, app.t('defaultRepair'))),
    companionsInvolved && companionBlock !== undefined && companionBlock !== '' && catalogInfo?.ok === true ? h('p', { className: 'dms-note dms-err', role: 'alert' }, companionBlock) : null,
    companionsInvolved ? h(CompanionAddresses, {
      app, provider, providerName: meta.name, apis: companionApis, catalogMissing: catalogInfo !== undefined && catalogInfo.ok !== true,
      override: overrideOf(draft), choicesFor: api => choicesFor(api, draft), addressFor: api => addressFor(api, draft), storedUrlOf,
      compatNoteFor: api => (compatStale(api) ? app.t('companionCompatStale', { protocol: protocolLabel(app, api), compat: compatText(catalogProtocols[api].compat) }) : undefined),
      disabled: readOnly || busy, onChoose: (api, url) => setCompanionUrlChoice(current => ({ ...current, [api]: url })),
    }) : null,
    retryProtocols && !catalogFailed ? catalogRetry : null,
    h('button', { type: 'button', className: 'dms-disc', 'aria-expanded': customizedOpen ? 'true' : 'false', onClick: () => setCustomizedOpen(!customizedOpen) },
      h(customizedOpen ? ui.IconChevronDownOutlineRegular : ui.IconChevronRightOutlineRegular, { size: 14, className: 'dms-disc-ico' }), app.t('customized'),
      customizedOpen ? null : h('span', { className: 'dms-meta' }, app.t('customizedSummary'))),
    customizedOpen ? h(ProviderDetailAdvancedSection, {
      app, provider, declared, draft, setField, setDraft, readOnly, busy, urlInvalid, preview,
      baseUrlShown, fallback, row, protocol, protocolMode, setProtocolMode, protocols,
      retryDefaults, retryFailure, showKey, effectiveKeyRef,
    }) : null,
    retryFailure === undefined || customizedOpen ? null : h('p', { className: 'dms-note dms-err', role: 'alert' }, retryFailure.message),
    deleteButton,
    dirty || removalPending || saveState.conflict ? h(ProviderDetailFooter, {
      app, saveState, replaceChoice, replaceMode, replaceWith, busy, blockedSave, keyDraft, reload, save,
      // 只剩失效的修改要移除时，没有可以取消的内容。
      cancel: dirty || saveState.conflict || saveState.error !== undefined ? cancel : undefined,
      blockedText: pendingModelEdit !== undefined ? app.t('pendingEditFirst') : strayIds.size > 0 ? app.t('modelOutsideCatalogLeft', { count: strayIds.size }) : undefined,
    }) : null,
    deleteModal)
}

/** 提供商详情页的高级配置折叠区（显示名、API 地址、协议、重试策略、只读标识）。 */
function ProviderDetailAdvancedSection({
  app, provider, declared, draft, setField, setDraft, readOnly, busy, urlInvalid, preview,
  baseUrlShown, fallback, row, protocol, protocolMode, setProtocolMode, protocols,
  retryDefaults, retryFailure, showKey, effectiveKeyRef,
}) {
  return h('div', { className: 'dms-fold' },
    declared ? h(Field, { id: `dms-name-${provider}`, label: app.t('displayName') },
      h(TextInput, { id: `dms-name-${provider}`, value: draft.displayName ?? '', placeholder: provider, disabled: readOnly || busy, onChange: text => setField('displayName', text) })) : null,
    h(Field, { id: `dms-url-${provider}`, label: app.t('baseUrl'), error: urlInvalid ? app.t('customBaseUrlInvalid') : undefined,
      hint: preview === undefined ? undefined : app.t('requestPreview', { url: preview }) },
    h(TextInput, { id: `dms-url-${provider}`, value: baseUrlShown, disabled: readOnly || busy, invalid: urlInvalid,
      placeholder: fallback.baseURL ?? row.entry.defaultBaseURL ?? app.t('baseUrlDefault'), onChange: text => setField('baseURL', text) })),
    declared && protocol !== undefined ? (protocolMode === 'auto'
      ? h('div', { className: 'dms-field' }, h('div', { className: 'dms-label' }, app.t('protocol')),
        h('div', { className: 'dms-row' }, h('span', null, protocolLabel(app, protocol)), h('span', { className: 'dms-hint' }, app.t('protocolOnFetch')),
          h('button', { type: 'button', className: 'dms-link', disabled: readOnly || busy, onClick: () => setProtocolMode('manual') }, app.t('changeProtocol'))))
      // 协议用下拉不用分段控件（照 DSH 官方模型页的协议选择）：四种协议名排不进分段控件的轨道。
      : h('div', { className: 'dms-field' }, h('label', { className: 'dms-label', htmlFor: `dms-protocol-${provider}` }, app.t('protocol')),
        h('select', {
          id: `dms-protocol-${provider}`, className: 'dms-select dms-select-wide', value: protocol, disabled: readOnly || busy, 'aria-label': app.t('protocol'),
          onChange: event => setField('api', event.target.value),
        }, protocols.map(api => h('option', { key: api, value: api }, protocolLabel(app, api)))))) : null,
    retryDefaults === undefined ? null : h(RetryPolicyEditor, {
      app, idBase: `dms-retry-${provider}`, policy: draft.retryPolicy, defaults: retryDefaults, failure: retryFailure, disabled: readOnly || busy,
      onChange: next => setDraft((current) => {
        const copy = { ...current }
        if (next === undefined) delete copy.retryPolicy
        else copy.retryPolicy = next
        return copy
      }),
    }),
    h('div', { className: 'dms-grid2' },
      h('div', { className: 'dms-field' }, h('div', { className: 'dms-label' }, app.t('routeId')), h('span', { className: 'dms-mono dms-idle' }, provider)),
      showKey ? h('div', { className: 'dms-field' }, h('div', { className: 'dms-label' }, app.t('credentialName')), h('span', { className: 'dms-mono dms-idle' }, effectiveKeyRef)) : null),
    h('p', { className: 'dms-hint' }, app.t('advancedHint')))
}

/** 提供商详情页底部的吸底保存/冲突栏。 */
function ProviderDetailFooter({ app, saveState, replaceChoice, replaceMode, replaceWith, busy, blockedSave, blockedText, keyDraft, reload, cancel, save }) {
  return h('div', { className: 'dms-foot' },
    saveState.conflict ? h('div', { className: 'dms-banner', style: { marginRight: 'auto' } },
      h('p', { className: 'dms-note dms-warn', role: 'alert' }, saveState.error ?? app.t('conflict')),
      h(ui.Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: () => { void reload() } }, app.t('reload')))
      : saveState.error !== undefined ? h('p', { className: 'dms-note dms-err', role: 'alert' }, saveState.error)
        : replaceChoice !== undefined && replaceMode === undefined ? h('p', { className: 'dms-note' }, spaced(app.t('keyReplaceChoose', { provider: replaceWith })))
          : blockedText !== undefined ? h('p', { className: 'dms-note' }, blockedText) : null,
    cancel === undefined ? null : h(ui.Button, { variant: 'outline', disabled: busy, onClick: cancel }, keyDraft?.committed ? app.t('close') : app.t('cancel')),
    h(ui.Button, { variant: 'primary', disabled: blockedSave, onClick: () => { void save() } }, saveState.busy ? app.t('saving') : app.t('save')))
}

/** 删除提供商的确认弹窗。 */
function ProviderDetailDeleteModal({ app, open, deleting, onClose, meta, credentialRef, ownRoutes, companionNameFor, confirmDelete, deleteError }) {
  return h(ui.Modal, {
    open, onClose: () => { if (!deleting) onClose() },
    closeLabel: app.t('close'),
    title: app.t('deleteTitle', { provider: meta.name }),
    description: [credentialRef === undefined ? app.t('deleteDescription', { provider: meta.name }) : app.t('deleteDescriptionWithCredential', { provider: meta.name }),
      ...ownRoutes.size === 0 ? [] : [app.t('deleteDescriptionWithCompanions', { names: [...ownRoutes].map(route => companionNameFor(parseCompanion(route).api)).join(punctuation(app).list) })]].join(punctuation(app).sentence),
    footer: h(Fragment, null,
      h(ui.Button, { variant: 'outline', disabled: deleting, onClick: onClose }, app.t('cancel')),
      h(ui.Button, { variant: 'outline', className: 'dms-btn-danger', disabled: deleting, onClick: () => { void confirmDelete() } },
        deleting ? app.t('deleting', { provider: meta.name }) : app.t('deleteProvider', { provider: meta.name }))),
  }, deleteError === undefined ? null : h('p', { className: 'dms-note dms-err', role: 'alert' }, deleteError))
}

function DetailPage({ app, snapshot, provider, go, saved }) {
  const row = snapshot.rows.find(candidate => candidate.entry.provider === provider)
  if (row === undefined) {
    return h(Fragment, null,
      h(Crumb, { label: app.t('back'), onClick: () => go({ page: 'list' }) }),
      snapshot.status === 'error' || snapshot.providerReadError || snapshot.catalogError ? h(ModelReadFailure, { app, snapshot })
        : snapshot.status === 'ready' ? h('p', { className: 'dms-note' }, app.t('gone')) : h('div', { className: 'dms-skel', 'aria-busy': 'true' }))
  }
  if (row.entry.provider === 'deepseek-account') return h(AccountDetail, { app, snapshot, row, go })
  const namespace = snapshot.namespaces.get(row.entry.settingsNs)
  if (namespace === undefined) {
    return h(Fragment, null, h(DetailHeader, { app, snapshot, row, go, problems: [configErrorOf(snapshot, row)].filter(Boolean) }), h(ModelReadFailure, { app, snapshot }), h('p', { className: 'dms-hint' }, app.t('advancedHint')))
  }
  return h(ProviderDetail, { key: provider, app, snapshot, row, namespace, go, saved })
}
