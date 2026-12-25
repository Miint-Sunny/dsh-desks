/** 添加模型提供商的填写页：在模型页（list.js）点开没添加的线路就到这里。目录里的提供商只要填 API 密钥；目录外的和火山方舟的预设走「自定义模型 API」。 */

/** 选择只对当时的引用、共用者和密钥状态生效。 */
function useKeySharing(ref, sharers, configured) {
  const [selection, setSelection] = useState(undefined)
  const key = JSON.stringify([ref, configured, ...sharers])
  return [selection?.key === key ? selection.value : undefined, value => setSelection({ key, value })]
}

/** 旧快照保留输入用，首次写入前还要核对当前读取结果。 */
function addSnapshotReady(snapshot, committed, writesKey) {
  if (writesKey && snapshot.providerReadError) return false
  return committed || (snapshot.status === 'ready' && snapshot.writable && !snapshot.credentialError)
}

/** 配置已经写成。重读后只允许单独改凭据名，保留同一提供商的其他配置。 */
async function retryAddedKey(app, route, ref, target, sharers, usersOf, newKey) {
  await app.store.load()
  const latest = app.store.getSnapshot()
  if (latest.status !== 'ready') return { kind: 'refused', message: latest.error ?? app.t('conflict') }
  const row = latest.rows.find(item => item.entry.provider === route && item.configured)
  const ns = latest.namespaces.get('llm-pi-ai')
  if (!credentialSnapshotReady(latest) || !ns || !row || keyRefOf(row) !== ref
    || JSON.stringify(usersOf(latest.rows, ref, route)) !== JSON.stringify(sharers)) return { kind: 'conflict' }
  if (target === ref) {
    if (!sharers.length && row.credential?.configured) return { kind: 'occupied' }
    return { kind: 'written', view: ns }
  }
  return writeProviderSettings(app, ns, [{ op: 'set', path: [...row.entry.settingsPath, 'apiKeyEnv'], value: target }], ns.revision, newKey)
}

/** 只有填写前已经读到的同名密钥才能替换。新名称和补存重试都只能写空位。 */
async function saveAddedKey(app, target, value, binding, newKey, written) {
  const stored = newKey ? written.keyError : await app.ops.storeCredential(target, value, {
    binding, revision: written.view.revision, createOnly: !binding.version, unavailable: app.t('keyProbeFailed'),
  })
  if (stored === keyChanged) return app.t('keyChangedAdd')
  if (stored !== undefined) return app.t('saveFailed', { message: stored })
}

/** 目录里的提供商：选好点开的那条线路（已添加的不能选），填密钥。 */
function FillStep({ app, snapshot, entry, route: opened, go }) {
  const firstFree = entry.variants.find(variant => variant.route === opened && !variant.added) ?? entry.variants.find(variant => !variant.added) ?? entry.variants[0]
  const [route, setRoute] = useState(firstFree.route)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(undefined)
  const [committed, setCommitted] = useState(false)
  const [committedRef, setCommittedRef] = useState(undefined)
  const variant = entry.variants.find(item => item.route === route) ?? firstFree
  const row = snapshot.rows.find(candidate => candidate.entry.provider === route)
  const namespace = snapshot.namespaces.get('llm-pi-ai')
  const [revision, setRevision] = useState(namespace?.revision)
  const occupied = !committed && (variant.added || row?.configured || namespace?.revision !== revision)
  const keyed = row === undefined || needsKey(row)
  // 别的提供商在配置里点名了这个派生凭据名：直接存会盖掉它的密钥，先让人选共用还是单独存一把。
  const ref = committedRef ?? deriveKeyRef(route)
  const [keyDraft, setKeyDraft, draftVersion] = useCredentialDraft(snapshot, ref, '')
  const sharers = keyed ? credentialNamedBy(snapshot.rows, ref, route) : []
  const [share, setShare] = useKeySharing(ref, sharers)
  const separate = useKeyDestination(app, snapshot.rows, ref, sharers.length > 0, committed)
  const choice = sharers.length === 0 ? undefined : shareChoiceOf(app, snapshot, ref, sharers, share, separate.ref)
  const showKey = keyed && (choice === undefined || choice.showKey)
  const keyFailure = showKey ? apiKeyFailure(keyDraft) : undefined
  const keyValue = keyDraft.trim()
  // 目录里要密钥的提供商，出了密钥框就得填（共用而对方还没存时，填的这把两边都用）。
  const keyMissing = showKey && keyValue.length === 0
  const ready = addSnapshotReady(snapshot, committed, showKey && keyValue) && !occupied && row !== undefined && namespace !== undefined && snapshot.writable && keyFailure === undefined && (choice === undefined || share !== undefined)
    && !separate.blocked && !(choice !== undefined && share === 'separate' && separate.pending) && !keyMissing && !busy
  const gate = occupied ? app.t('conflict') : !snapshot.writable ? app.t('readOnly') : choice !== undefined && share === undefined ? spaced(app.t('keyShareChoose', { provider: choice.provider })) : undefined
  const keyBox = !showKey ? null : h(Fragment, null,
    h(ApiKeyInput, {
      app, id: 'dms-new-key', bare: choice !== undefined, view: { state: 'unset', canClear: false }, draft: keyDraft === '' ? undefined : keyDraft, disabled: busy, invalid: keyFailure !== undefined,
      hint: keyFailure === undefined ? app.t('keyHintNew') : app.t(keyFailure), hintTone: keyFailure === undefined ? 'hint' : 'err',
      onDraft: next => setKeyDraft(typeof next === 'string' ? next : ''),
    }),
    variant.keyUrl === undefined ? null : h('p', { className: 'dms-hint' }, h(ExternalLink, { href: variant.keyUrl }, app.t('keyGet'))))
  const meta = routeMeta(route, row?.entry, catalogLang(app))
  // 模型来自安装包目录：读一次数一数有几个。DSH 本机回答，不发请求。
  const [catalogCount, setCatalogCount] = useState(undefined)
  useEffect(() => {
    let live = true
    setCatalogCount(undefined)
    void app.ops.discoverModels('llm-pi-ai', { provider: route }).then((answer) => { if (live && answer.kind === 'found') setCatalogCount(answer.models.length) })
    return () => { live = false }
  }, [route])
  const add = async () => {
    if (!ready || !addSnapshotReady(app.store?.getSnapshot?.() ?? snapshot, committed, showKey && keyValue)) return
    setBusy(true)
    setFailure(undefined)
    try {
      const target = separate.replacement ?? choice?.target ?? ref
      const binding = {
        version: !committed && !share && draftVersion?.ref === target && draftVersion.configured ? draftVersion : undefined,
        provider: route, ns: namespace.ns, path: row.entry.settingsPath, changed: app.t('keyWriteChanged'),
        users: JSON.stringify(target === ref ? sharers.slice().sort() : []),
        usersOf: rows => credentialNamedBy(rows, target, route),
      }
      const newKey = target !== ref || (!committed && share === 'share' && showKey && keyValue) ? {
        ref: target, value: keyValue, binding,
        refresh: revision => {
          if (!committed && revision !== undefined) setRevision(revision)
          separate.refresh?.()
        },
      } : undefined
      let written
      if (committed) {
        written = await retryAddedKey(app, route, ref, target, sharers, credentialNamedBy, newKey)
      } else {
        const value = choice !== undefined || keyValue.length > 0 ? { apiKeyEnv: target } : {}
        written = await writeProviderSettings(app, namespace, [{ op: 'set', path: [...row.entry.settingsPath], value }], revision, newKey)
      }
      if (written.kind === 'occupied') { separate.markTaken(); setFailure(app.t('keyProbeFailed')); return }
      if (written.kind !== 'written') { setFailure(written.kind === 'conflict' ? app.t('conflict') : app.t('saveFailed', { message: written.message })); return }
      setCommitted(true)
      setCommittedRef(target)
      if (showKey && keyValue.length > 0) {
        const error = await saveAddedKey(app, target, keyValue, binding, newKey, written)
        if (error) { setFailure(error); return }
      }
      await app.store.load()
      go({ page: 'detail', provider: route, saved: route })
    } finally {
      setBusy(false)
    }
  }
  return h(Fragment, null,
    h(Crumb, { label: app.t('back'), onClick: () => go({ page: 'list' }) }),
    h(HeadRow, { meta: entry.family, name: meta.name, tags: meta.tag === undefined ? [] : [meta.tag], domain: variant.domain }),
    entry.variants.length > 1 ? h('div', { className: 'dms-field' },
      // 线路用下拉不用分段控件：DSH 的 SegmentedControl 把选中的底块按轨道等分摆，
      // 线路名长、条数多时（如小米的四条）排不进轨道，各项改按文字宽度排，底块就和选中的那一项对不上。
      h('label', { className: 'dms-label', htmlFor: 'dms-variant' }, entry.family.variantLabel ?? entry.family.name),
      h('select', {
        id: 'dms-variant', className: 'dms-select dms-select-wide', value: route, disabled: busy || committed,
        'aria-label': entry.family.variantLabel ?? entry.family.name,
        onChange: event => { setRoute(event.target.value); setRevision(namespace?.revision); setShare(undefined); setKeyDraft(''); setFailure(undefined) },
      }, entry.variants.map(item => h('option', { key: item.route, value: item.route, disabled: item.added },
        item.added ? app.t('variantAdded', { label: item.label }) : item.label))),
      entry.family.variantNote === undefined ? null : h('p', { className: 'dms-hint' }, entry.family.variantNote)) : null,
    !keyed ? h('p', { className: 'dms-hint' }, app.t('keyNotNeeded'))
      : choice === undefined ? h('div', { className: 'dms-field' }, keyBox)
        : h('div', { className: 'dms-field' },
          h('div', { className: 'dms-label' }, app.t('keyField')),
          h('p', { id: 'dms-new-key-choice-notice', className: 'dms-hint' }, spaced(app.t('keyShareNotice', { ref, provider: choice.provider }))),
          h(KeyChoice, {
            id: 'dms-new-key-choice', label: app.t('keyField'), describedBy: 'dms-new-key-choice-notice', value: share, options: choice.options, detail: keyBox, disabled: busy || !snapshot.writable,
            onChange: (next) => { setShare(next); if (!committed) setKeyDraft(''); setFailure(undefined) },
          })),
    h('p', { className: 'dms-hint' }, catalogCount === undefined ? app.t('modelsFromCatalogPlain') : app.t('modelsFromCatalog', { count: catalogCount })),
    h(ModelReadFailure, { app, snapshot, catalog: false }),
    separate.control(busy || !snapshot.writable),
    share === 'separate' ? h(SeparateKeyRetry, { app, retry: separate.retry }) : null,
    h('div', { className: 'dms-foot' },
      failure !== undefined ? h('p', { className: 'dms-note dms-err', role: 'alert' }, failure)
        : gate !== undefined ? h('p', { className: 'dms-note' }, gate) : null,
      h(ui.Button, { variant: 'outline', disabled: busy, onClick: () => go({ page: 'list' }) }, app.t('cancel')),
      h(ui.Button, { variant: 'primary', disabled: !ready, onClick: () => { void add() } }, busy ? app.t('adding') : app.t('addAction'))))
}

/**
 * 自定义模型 API。协议默认自动，想手动指定才点「更改」。preset 是一种预设（catalog.js 的 PRESETS）：显示名称、Provider ID、API 地址和模型行（连同容量、输入类型和推理等级）预先填好，
 * 顶上写成那一家的那一种，密钥框下给获取 API 密钥的链接和说明。
 */
function CustomStep({ app, snapshot, initialName, preset, go }) {
  const namespace = snapshot.namespaces.get('llm-pi-ai')
  const protocols = useMemo(() => protocolChoicesOf(app.schema, namespace), [namespace])
  const levels = useMemo(() => reasoningLevelsOf(app.schema, namespace), [namespace])
  const [openedAt, setOpenedAt] = useState(() => namespace?.revision)
  const lang = catalogLang(app)
  const shownPreset = preset === undefined ? undefined : catalogText(preset, lang)
  // 预填的预设名称没改过时跟着界面语言。
  const [typedName, setName] = useState(undefined)
  const name = typedName ?? shownPreset?.name ?? initialName ?? ''
  const [routeId, setRouteId] = useState(() => preset?.route ?? routeIdFromName(initialName ?? ''))
  // 预设的 Provider ID 是起好的，改显示名称时不跟着变。
  const [routeTouched, setRouteTouched] = useState(preset !== undefined)
  const [baseURL, setBaseURL] = useState(preset?.baseURL ?? '')
  const [protocolMode, setProtocolMode] = useState('auto')
  const [chosen, setChosen] = useState(undefined)
  const [detected, setDetected] = useState(undefined)
  // 预设的模型行是共用的常量：拷一份再编辑。
  const [models, setModels] = useState(() => structuredClone(preset?.models ?? []))
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(undefined)
  const [committed, setCommitted] = useState(false)
  const [committedRef, setCommittedRef] = useState(undefined)
  const taken = snapshot.rows.map(row => row.entry.provider)
  const protocol = protocolMode === 'manual' && chosen !== undefined ? chosen : detected ?? protocolProbeOrder(baseURL, protocols)[0] ?? guessProtocol(baseURL, protocols)
  const reasoning = protocolReasoningLevels(protocol, levels)
  // 配置写好以后这个 ID 是这里刚建的：设置推送让页面重读，它出现在已有提供商里，不再算重名，存密钥失败后还能重试。
  const routeFailure = committed ? undefined : routeIdFailure(routeId, taken)
  const routeError = routeFailure === undefined ? undefined : app.t(routeFailure)
  // 这个 ID 派生出的凭据名已经有别的提供商在读：直接存会盖掉它的密钥，先让人选共用还是单独存一把，也可以换个 ID。
  const ref = committedRef ?? deriveKeyRef(routeId)
  const [keyDraft, setKeyDraft] = useState('')
  const [existing, setExisting] = useState()
  const sharers = routeId.length === 0 || routeFailure !== undefined ? [] : credentialUsers(snapshot.rows, ref, routeId)
  const retained = !committed && !sharers.length && existing?.ref === ref
  const [share, setShare] = useKeySharing(ref, sharers, credentialInfoOf(snapshot.rows, ref)?.configured)
  const separate = useKeyDestination(app, snapshot.rows, ref, retained || sharers.length > 0, committed)
  const choice = retained ? {
    options: [
      { value: 'share', label: app.t('keyReuseOption'), note: share === 'share' ? app.t('keyReuseNote') : undefined },
      { value: 'separate', label: app.t('keySeparateOption'), note: share === 'separate' ? app.t('keyRetryTarget', { ref: separate.ref }) : undefined },
    ],
    target: share === 'separate' ? separate.ref : ref,
    showKey: share !== 'share', keyRequired: share === 'separate',
  } : sharers.length === 0 ? undefined : shareChoiceOf(app, snapshot, ref, sharers, share, separate.ref)
  const showKey = choice === undefined || choice.showKey
  // Gemini API 没有密钥不能用：DSH 照样会建，第一次请求才失败，所以这里先拦下（官方 rc.2 同样做法）。共用已经存好的那把时不用再填。
  const geminiNeedsKey = showKey && protocolNeedsKey(protocol)
  const keyRequired = geminiNeedsKey || choice?.keyRequired === true
  const url = baseURL.trim()
  const urlInvalid = url.length > 0 && !isHttpUrl(url)
  const keyFailure = showKey ? apiKeyFailure(keyDraft) : undefined
  const keyValue = keyDraft.trim()
  const modelFailure = validateModels(models) ?? validateReasoningEfforts(models, reasoning.levelsOnly ? reasoning.levels : undefined)
  const ready = addSnapshotReady(snapshot, committed, showKey && keyValue) && namespace !== undefined && snapshot.writable && !busy && routeId.length > 0 && routeError === undefined && (choice === undefined || share !== undefined)
    && !separate.blocked && !(choice !== undefined && share === 'separate' && separate.pending)
    && url.length > 0 && !urlInvalid && models.length > 0 && modelFailure === undefined && keyFailure === undefined && protocols.includes(protocol)
    && (!keyRequired || keyValue.length > 0)
  const gate = ready || routeId.length === 0 || routeError !== undefined || urlInvalid || keyFailure !== undefined ? undefined
    : !snapshot.writable ? app.t('readOnly')
      : choice !== undefined && share === undefined ? retained ? app.t('keyReuseChoose') : spaced(app.t('keyShareChoose', { provider: choice.provider }))
        : url.length === 0 ? app.t('customNeedsBaseUrl')
          : modelFailure !== undefined ? app.t('modelRowFailure', { index: modelFailure.index + 1, message: app.t(modelFailure.key) })
            : models.length === 0 ? app.t('customNeedsModels') : undefined
  const discoveryInput = useMemo(() => ({}), [url, protocolMode, chosen, showKey, keyValue])
  const preview = requestUrlPreview(url, protocol)
  const keyBox = !showKey ? null : h(ApiKeyInput, {
    app, id: 'dms-custom-key', bare: true, view: { state: 'unset', canClear: false }, draft: keyDraft === '' ? undefined : keyDraft, disabled: busy, invalid: keyFailure !== undefined,
    hint: keyFailure !== undefined ? app.t(keyFailure) : geminiNeedsKey && keyValue.length === 0 ? app.t('protocolNeedsKey') : app.t('keyHintNew'),
    hintTone: keyFailure === undefined ? 'hint' : 'err',
    onDraft: next => setKeyDraft(typeof next === 'string' ? next : ''),
  })
  const editRoute = (next) => {
    setRouteId(next)
    setShare(undefined)
    setFailure(undefined)
  }
  const editName = (text) => {
    setName(text)
    if (!routeTouched) editRoute(routeIdFromName(text))
  }
  const create = async () => {
    if (!ready || !addSnapshotReady(app.store?.getSnapshot?.() ?? snapshot, committed, showKey && keyValue)) return
    setBusy(true)
    setFailure(undefined)
    try {
      const target = separate.replacement ?? choice?.target ?? ref
      const typed = showKey && keyValue.length > 0
      const binding = {
        provider: routeId, ns: namespace.ns, path: ['providers', routeId], changed: app.t('keyWriteChanged'),
        users: JSON.stringify(target === ref ? sharers.slice().sort() : []),
        usersOf: rows => credentialUsers(rows, target, routeId),
      }
      const offerReuse = !committed && !sharers.length && target === ref
      const newKey = offerReuse || target !== ref || (!committed && showKey) ? {
        ref: target, value: typed ? keyValue : undefined, binding,
        offerReuse, reuse: retained && share === 'share' ? existing : undefined,
        refresh: revision => {
          if (!committed && revision !== undefined) setOpenedAt(revision)
          if (offerReuse) { setExisting(undefined); setShare(undefined) }
          separate.refresh?.()
        },
      } : undefined
      let written
      if (committed) {
        written = await retryAddedKey(app, routeId, ref, target, sharers, credentialUsers, newKey)
      } else {
        const profile = {
          ...name.trim().length === 0 ? {} : { displayName: name.trim() },
          ...choice !== undefined || typed ? { apiKeyEnv: target } : {},
          api: protocol, baseURL: url, models: models.map(model => ({ ...model })),
        }
        written = await writeProviderSettings(app, namespace, [{ op: 'set', path: ['providers', routeId], value: profile }], openedAt, newKey)
      }
      if (written.kind === 'occupied' && written.version) {
        setExisting(written.version)
        setShare(undefined)
        setFailure(app.t('keyReuseChoose'))
        return
      }
      if (written.kind === 'occupied') { separate.markTaken(); setFailure(app.t('keyProbeFailed')); return }
      if (written.kind !== 'written') { setFailure(written.kind === 'conflict' ? app.t('conflict') : app.t('saveFailed', { message: written.message })); return }
      setCommitted(true)
      setCommittedRef(target)
      if (typed) {
        const error = await saveAddedKey(app, target, keyValue, binding, newKey, written)
        if (error) { setFailure(error); return }
      }
      await app.store.load()
      go({ page: 'detail', provider: routeId, saved: routeId })
    } finally {
      setBusy(false)
    }
  }
  const locked = busy || committed
  const presetMeta = preset === undefined ? undefined : routeMeta(preset.route, { displayName: shownPreset.name, defaultBaseURL: preset.baseURL }, lang)
  // 预设：密钥那一栏最后写这一种要用哪种 API 密钥、去哪里获取，有没有共用还是单独的选择都写。
  const presetKeyNote = shownPreset?.keyNote === undefined ? null : h('p', { className: 'dms-hint' }, shownPreset.keyNote)
  const presetKeyLink = preset?.keyUrl === undefined ? null : h('p', { className: 'dms-hint' }, h(ExternalLink, { href: preset.keyUrl }, app.t('keyGet')))
  return h(Fragment, null,
    h(Crumb, { label: app.t('back'), onClick: () => go({ page: 'list' }) }),
    presetMeta === undefined ? h('h2', { className: 'dms-title' }, app.t('customTitle'))
      : h(HeadRow, { meta: presetMeta, name: presetFamilyOf(preset, lang).name, tags: [preset.label], domain: presetMeta.domain }),
    h(Field, { id: 'dms-custom-name', label: app.t('displayName') },
      h(TextInput, { id: 'dms-custom-name', value: name, placeholder: 'MOSS Pro', disabled: locked, onChange: editName, autoFocus: true })),
    h(Field, { id: 'dms-custom-route', label: app.t('routeId'), error: routeError,
      hint: routeId.length > 0 && routeError === undefined ? app.t('routeIdHint', { ref: choice?.target ?? ref }) : app.t('routeIdHintEmpty') },
    h(TextInput, { id: 'dms-custom-route', mono: true, value: routeId, placeholder: 'moss', disabled: locked, invalid: routeError !== undefined,
      onChange: (text) => { setRouteTouched(true); editRoute(text.trim()) } })),
    h(Field, { id: 'dms-custom-url', label: app.t('baseUrl'), error: urlInvalid ? app.t('customBaseUrlInvalid') : undefined,
      hint: preview === undefined ? undefined : app.t('requestPreview', { url: preview }) },
    h(TextInput, { id: 'dms-custom-url', value: baseURL, placeholder: 'https://gateway.example/v1', disabled: locked, invalid: urlInvalid,
      onChange: (text) => { setBaseURL(text); setDetected(undefined); if (share === 'share') setShare(undefined) } })),
    protocolMode === 'auto'
      ? h('div', { className: 'dms-row' },
        h('span', { className: 'dms-hint' }, detected === undefined
          ? `${app.t('protocol')}${punctuation(app).colon}${app.t('protocolAuto', { name: protocolLabel(app, protocol) })}`
          : `${app.t('protocol')}${punctuation(app).colon}${app.t('protocolDetected', { name: protocolLabel(app, protocol) })}`),
        h('button', { type: 'button', className: 'dms-link', disabled: locked, onClick: () => { setChosen(protocol); setProtocolMode('manual') } }, app.t('changeProtocol')))
      : h('div', { className: 'dms-field' },
        // 协议用下拉不用分段控件（照 DSH 官方模型页的协议选择）：四种协议名排成一行放不进分段控件的轨道，
        // 底块按等分摆，就和选中的那一项对不上，最后一项还被裁掉。
        h('label', { className: 'dms-label', htmlFor: 'dms-custom-protocol' }, app.t('protocol')),
        h('select', {
          id: 'dms-custom-protocol', className: 'dms-select dms-select-wide', value: protocol, disabled: locked, 'aria-label': app.t('protocol'),
          onChange: event => setChosen(event.target.value),
        }, protocols.map(api => h('option', { key: api, value: api }, protocolLabel(app, api))))),
    choice === undefined ? h(Field, { id: 'dms-custom-key', label: app.t('keyField') }, keyBox, presetKeyNote, presetKeyLink)
      : h('div', { className: 'dms-field' },
        h('div', { className: 'dms-label' }, app.t('keyField')),
        h('p', { id: 'dms-custom-key-choice-notice', className: 'dms-hint' }, retained ? app.t('keyRetryOccupied', { ref }) : spaced(app.t('keyShareNoticeId', { ref, provider: choice.provider }))),
        h(KeyChoice, {
          id: 'dms-custom-key-choice', label: app.t('keyField'), describedBy: 'dms-custom-key-choice-notice', value: share, options: choice.options, detail: keyBox, disabled: busy || !snapshot.writable,
          onChange: (next) => { setShare(next); if (!committed && !retained) setKeyDraft(''); setFailure(undefined) },
        }),
        retained && !share ? keyBox : null,
        presetKeyNote, presetKeyLink),
    h(ModelsEditor, {
      app, family: 'pi-ai', rows: models, inherited: false, showSource: false, onChange: setModels, reasoningLevels: reasoning.levels, levelsOnly: reasoning.levelsOnly, disabled: locked, endpoint: url,
      capabilities: snapshot.capabilities,
      discoveryInput,
      discover: endpointDiscover(app, 'llm-pi-ai', { baseURL: url, ...!showKey || keyValue.length === 0 ? {} : { apiKey: keyValue } },
        protocolMode === 'manual' ? [protocol] : protocolProbeOrder(url, protocols), api => { if (protocolMode === 'auto') setDetected(api) }),
      // 没填地址时说明要先填；Gemini API 缺密钥时密钥框下已经说了，这里只禁用不再重复。
      discoverBlocked: url.length === 0 || urlInvalid ? app.t('fetchNeedsBaseUrl') : geminiNeedsKey && keyValue.length === 0 ? '' : undefined,
    }),
    h(ModelReadFailure, { app, snapshot, catalog: false }),
    separate.control(busy || !snapshot.writable),
    share === 'separate' ? h(SeparateKeyRetry, { app, retry: separate.retry }) : null,
    h('div', { className: 'dms-foot' },
      failure !== undefined ? h('p', { className: 'dms-note dms-err', role: 'alert' }, failure)
        : gate !== undefined ? h('p', { className: 'dms-note' }, gate) : null,
      h(ui.Button, { variant: 'outline', disabled: busy, onClick: () => go({ page: 'list' }) }, app.t('cancel')),
      h(ui.Button, { variant: 'primary', disabled: !ready, onClick: () => { void create() } }, busy ? app.t('creating') : app.t('create'))))
}
