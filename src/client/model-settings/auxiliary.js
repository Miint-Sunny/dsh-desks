/**
 * 「默认辅助模型」：DSH 0.4.0 起的设置，决定生成会话标题、自动审查等任务使用哪个模型。0.3 没有这项设置，整行不显示。
 * 这一页盖住了官方模型页，官方的辅助模型卡片随之看不到，所以在这里提供同一项设置。
 * 取值和写入照官方（dsh-client-ui-settings-models 的 AuxiliaryModels.tsx）：更换模型时清除推理等级，只改推理等级时不写模型。
 */

const AUXILIARY_NS = 'auxiliary-model'
const AUTOMATIC = 'automatic'

const auxiliaryKey = route => JSON.stringify([route.provider, route.model])

/**
 * 从页面数据里取出辅助模型的当前值和可选项。
 * @param {object} schema 设置 schema 操作。
 * @param {object} snapshot 页面快照。
 * @param {(groups: readonly object[]) => readonly object[]} [pickerGroups] 按 DSH 模型选择器的顺序和名称整理提供商。
 * @returns {{ namespace: object, key: string, effort: string | undefined, groups: readonly object[], routes: Map<string, object>, efforts: readonly { id: string, name: string }[], saved: object | undefined } | undefined}
 *   当前 DSH 没有这项设置，或者模型目录还没读到时为 undefined。
 */
export function auxiliaryModelOf(schema, snapshot, pickerGroups = groups => groups) {
  const namespace = snapshot.namespaces.get(AUXILIARY_NS)
  const catalog = snapshot.catalog
  if (namespace === undefined || catalog?.auxiliarySlots === undefined) return undefined
  const provider = schema.getPath(namespace.value, ['model', 'provider'])
  const model = schema.getPath(namespace.value, ['model', 'model'])
  const saved = typeof provider === 'string' && typeof model === 'string' ? { provider, model } : undefined
  const effort = schema.getPath(namespace.value, ['reasoningEffort'])
  const groups = pickerGroups(catalog.groups)
  const routes = new Map(groups.flatMap(group => group.models.map(item => {
    const route = { provider: group.id, model: item.id }
    return [auxiliaryKey(route), { route, item, group }]
  })))
  // 「自动」按宿主给出的结果预览推理等级；宿主没有结论时不猜。
  const automatic = catalog.auxiliaryAutomatic === 'primary' ? catalog.default : catalog.auxiliaryAutomatic
  const target = saved ?? automatic ?? undefined
  return {
    namespace, saved, groups, routes,
    key: saved === undefined ? AUTOMATIC : auxiliaryKey(saved),
    effort: typeof effort === 'string' ? effort : undefined,
    efforts: (target && routes.get(auxiliaryKey(target))?.item.reasoning?.efforts) ?? [],
  }
}

/** 一个下拉；不能更改时只显示当前值，不画箭头。 */
function AuxiliaryPicker({ label, value, valueLabel, items, disabled, busy, className, onSelect }) {
  const [open, setOpen] = useState(false)
  const id = React.useId()
  if (disabled) return h('span', { className: 'dms-aux-value' }, valueLabel)
  return h(ui.Menu, {
    className, open: open && !busy, onClose: () => setOpen(false), items, selectedId: value,
    portal: true, autoFocus: true, align: 'end', minWidthFromAnchor: true,
    onSelect: (next) => {
      setOpen(false)
      if (next !== value) onSelect(next)
    },
    anchor: h('button', {
      type: 'button', className: 'dms-aux-trigger', 'aria-label': label, 'aria-describedby': id,
      'aria-haspopup': 'menu', 'aria-expanded': open && !busy, 'aria-busy': busy, disabled: busy,
      onClick: () => setOpen(current => !current),
    }, h('span', { id }, valueLabel), h(ui.IconChevronDownOutlineRegular, { size: 14 })),
  })
}

/** 模型页两栏下面的「默认辅助模型」。选中后立即写入。 */
function AuxiliaryModel({ app, snapshot }) {
  const [pending, setPending] = useState(undefined)
  const [failure, setFailure] = useState(undefined)
  const liveRef = useRef(true)
  useEffect(() => {
    liveRef.current = true
    return () => { liveRef.current = false }
  }, [])
  const current = auxiliaryModelOf(app.schema, snapshot, app.pickerGroups)
  if (current === undefined) return null
  const { namespace, groups, routes } = current
  const busy = pending !== undefined
  // 写入期间先显示刚选的值；写完重读，显示的总是已保存的值。
  const key = pending?.key ?? current.key
  const effort = busy ? pending.effort : current.effort
  const efforts = pending?.key !== undefined && pending.key !== current.key ? [] : current.efforts
  const labelOf = ({ item, group }) => `${item.name} · ${group.name}`
  const unavailable = value => `${app.t('auxiliaryUnavailable')} · ${value}`
  const modelLabel = key === AUTOMATIC ? app.t('auxiliaryAutomatic')
    : routes.has(key) ? labelOf(routes.get(key)) : unavailable(JSON.parse(key).join('/'))
  const effortLabel = effort === undefined ? app.t('auxiliaryDefault')
    : efforts.find(item => item.id === effort)?.name ?? unavailable(effort)
  const write = async (next, ops) => {
    setPending(next)
    setFailure(undefined)
    const written = await app.ops.writeSettings(AUXILIARY_NS, ops, namespace.revision)
    await app.store.load()
    if (!liveRef.current) return
    setPending(undefined)
    if (written.kind !== 'written') setFailure(written.kind === 'conflict' ? app.t('auxiliaryConflict') : app.t('saveFailed', { message: written.message }))
  }
  const clearEffort = { op: 'unset', path: ['reasoningEffort'] }
  const chooseModel = next => void write({ key: next }, [
    { op: 'set', path: ['model'], value: next === AUTOMATIC ? AUTOMATIC : routes.get(next).route }, clearEffort,
  ])
  const chooseEffort = next => void write({ key, effort: next === '' ? undefined : next }, [
    next === '' ? clearEffort : { op: 'set', path: ['reasoningEffort'], value: next },
  ])
  const models = [
    { id: AUTOMATIC, label: h(Fragment, null, app.t('auxiliaryAutomatic'), h('small', { className: 'dms-aux-menuhint' }, app.t('auxiliaryAutomaticHint'))) },
    // 已保存的模型不在目录里：列出来说明现状，但不能再选。
    ...key !== AUTOMATIC && !routes.has(key) ? [{ id: key, disabled: true, label: modelLabel }] : [],
    ...groups.flatMap(group => [
      { type: 'label', id: `provider:${group.id}`, text: group.name },
      ...group.models.map(item => ({ id: auxiliaryKey({ provider: group.id, model: item.id }), label: item.name })),
    ]),
  ]
  const levels = [
    { id: '', label: app.t('auxiliaryDefault') },
    ...effort !== undefined && !efforts.some(item => item.id === effort) ? [{ id: effort, disabled: true, label: effortLabel }] : [],
    ...efforts.map(item => ({ id: item.id, label: item.name })),
  ]
  const label = app.t('auxiliaryDefaultModel')
  const disabled = !snapshot.writable
  return h('div', { className: 'dms-aux', role: 'group', 'aria-label': label },
    h('span', { className: 'dms-aux-name' }, label),
    h('div', { className: 'dms-aux-picks' },
      h(AuxiliaryPicker, { label, value: key, valueLabel: modelLabel, items: models, disabled, busy, className: 'dms-aux-model', onSelect: chooseModel }),
      // 所选模型没有推理等级、也没有保存过时不显示这一个。
      efforts.length === 0 && effort === undefined ? null
        : h(AuxiliaryPicker, { label: `${label} · ${app.t('modelReasoning')}`, value: effort ?? '', valueLabel: effortLabel, items: levels, disabled, busy, className: 'dms-aux-effort', onSelect: chooseEffort })),
    h('p', { className: 'dms-hint' }, app.t('auxiliaryHint')),
    failure === undefined ? null : h('p', { className: 'dms-note dms-err', role: 'alert' }, failure))
}
