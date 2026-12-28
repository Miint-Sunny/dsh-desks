/**
 * 「更新能力数据」：把各提供商的模型行按能力数据算出改动清单，确认后改行。
 * 改的字段只有上下文窗口、输入类型和推理等级；最大输出 token 数（maxTokens）永远不填、不改。
 */
import { diffModelCapabilities } from '../../../lib/model-settings/capabilities.js'
import { GENERATED_CAPABILITIES } from '../../../lib/model-settings/capabilities-generated.js'
import { adoptCandidate, formatCapacity, modelDrafts, pathOps, validateReasoningEfforts, withInputTypes } from './models.js'
import { protocolReasoningLevels } from './protocol.js'

/** 清单里只认这三个字段：上下文窗口、输入类型（pi-ai 写 input，DeepSeek 写 inputModalities）、推理等级。 */
const CAPABILITY_FIELDS = new Set(['contextWindow', 'input', 'inputModalities', 'reasoningEfforts'])

/**
 * 按改动清单改模型行（不改原行）。同一模型 ID 的改动按清单里的顺序落到同一 ID 的行上，ID 重复的行按出现顺序分。
 * 输入类型走 withInputTypes：DeepSeek 去掉图片时一并去掉图片的上限字段，适配器在没有图片输入时会拒绝它们。
 * @param {readonly Record<string, unknown>[]} rows 模型行。
 * @param {readonly { model: string, field: string, to: unknown }[]} changes 改动清单（diffModelCapabilities 的 changes）。
 * @returns {Record<string, unknown>[]} 新的行；没有改动的行还是原来那一个。
 */
export function applyCapabilityChanges(rows, changes) {
  const pending = new Map()
  for (const change of changes) {
    if (!CAPABILITY_FIELDS.has(change.field)) continue
    const key = change.index ?? change.model
    const queue = pending.get(key)
    if (queue === undefined) pending.set(key, [change])
    else queue.push(change)
  }
  return rows.map((row, index) => {
    const queue = typeof row?.id === 'string' ? pending.get(index) ?? pending.get(row.id) : undefined
    if (queue === undefined || queue.length === 0) return row
    let next = row
    while (queue.length > 0) {
      const change = queue.shift()
      next = change.field === 'input' || change.field === 'inputModalities'
        ? withInputTypes(next, change.field === 'inputModalities' ? 'deepseek' : 'pi-ai', change.to)
        : { ...next, [change.field]: change.to }
    }
    return next
  })
}

/**
 * 这一行的推理档位能不能写：协议只收某几档且参数值须和档位同名（Gemini API）时，能力数据里的档位对不上就不写，免得写进去保存不了。
 * @param {{ rows: readonly Record<string, unknown>[], levelsFor?: (row: Record<string, unknown>) => { levels: readonly string[], levelsOnly: boolean } }} target 这一组提供商。
 * @param {{ model: string, field: string, to: unknown }} change 一处改动。
 * @returns {boolean} 能写时为 true。
 */
function effortsFit(target, change) {
  if (change.field !== 'reasoningEfforts' || target.levelsFor === undefined) return true
  const row = target.rows[change.index]
  const levels = row === undefined ? undefined : target.levelsFor(row)
  if (levels?.levelsOnly !== true) return true
  return validateReasoningEfforts([{ reasoningEfforts: change.to }], levels.levels) === undefined
}

/**
 * 各提供商按能力数据算出的改动清单：每家一组，另有合计和查不到能力数据的模型。
 * @param {readonly { provider: string, rows: readonly Record<string, unknown>[], endpoint?: string, endpoints?: readonly (string | undefined)[], family?: 'pi-ai' | 'deepseek', levelsFor?: (row: Record<string, unknown>) => { levels: readonly string[], levelsOnly: boolean } }[]} targets 每组共用一个地址，伴随条目则按行提供地址。
 * @param {object} [data] 能力数据（接口返回的对象）；省略时用随包的那一份。
 * @returns {{ groups: { target: object, changes: object[], unknown: object[] }[], changes: number, models: number, unknown: { provider: string, model: string }[] }}
 *   changes 是改动处数，models 是有改动的模型数（按提供商分别计），unknown 是查不到能力数据的模型。
 */
export function planCapabilityUpdate(targets, data) {
  const groups = []
  const unknown = []
  const models = new Set()
  let changes = 0
  for (const target of targets) {
    const diff = { changes: [], unknown: [] }
    target.rows.forEach((row, index) => {
      const endpoint = target.endpoints?.[index] ?? target.endpoint
      const result = diffModelCapabilities([row], data, { provider: target.provider, endpoint, family: target.family })
      diff.changes.push(...result.changes.map(change => ({ ...change, index })))
      diff.unknown.push(...result.unknown)
    })
    const kept = diff.changes.filter(change => CAPABILITY_FIELDS.has(change.field) && effortsFit(target, change))
    for (const change of kept) models.add(`${target.provider}\u0000${change.model}`)
    changes += kept.length
    unknown.push(...diff.unknown)
    groups.push({ target, changes: kept, unknown: diff.unknown })
  }
  return { groups, changes, models: models.size, unknown }
}

/**
 * 能力数据的日期写成 MM-DD：随包的 YYYY-MM-DD 直接取月日，现抓的 ISO 时间按本地时区取。
 * @param {unknown} generated 接口给的 generated。
 * @returns {string} 月日；读不出来时照原样。
 */
export function capabilityDate(generated) {
  const text = typeof generated === 'string' ? generated : ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text.slice(5)
  const at = Date.parse(text)
  if (Number.isNaN(at)) return text
  const date = new Date(at)
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** 页面上显示的数据日期：中文写“M月D日”，英文保留 MM-DD。 */
function shownDate(app, generated) {
  const text = capabilityDate(generated)
  const match = /^(\d{2})-(\d{2})$/.exec(text)
  return match === null || app.t('catalogLang') !== 'zh' ? text : `${Number(match[1])}月${Number(match[2])}日`
}

/** 清单里字段的叫法（copy.js 的键）。 */
const CAPABILITY_FIELD_KEYS = { contextWindow: 'contextWindow', input: 'inputTypes', inputModalities: 'inputTypes', reasoningEfforts: 'modelReasoning' }

const capIsRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value)

/** 能力数据的生成时间：接口没给时用随包那一份的。 */
const generatedOf = data => (typeof data?.generated === 'string' ? data.generated : GENERATED_CAPABILITIES.generated)

/** 完整数字：整数带千分位（1,048,576），不是整数的照原样。 */
const fullNumber = value => (Number.isInteger(value) ? value.toLocaleString('en-US') : String(value))

/** 清单里单独一个窗口大小的写法：能缩写成 K、M 的缩写（128K、1M），否则写带千分位的完整数字。 */
const windowText = value => (formatCapacity(value) === String(value) ? fullNumber(value) : formatCapacity(value))

/**
 * 清单里上下文窗口两边的写法：两边用同一种格式。
 * 两边都能缩写、缩写后还不一样时用缩写（128K › 400K）；否则两边都写带千分位的完整数字（1,048,576 › 1,000,000），
 * 免得一边缩写一边照原样，也免得不同的值被缩写成同一个样子（1,048,576 和 1,000,000 都是「1M」）。值相等的不进清单。
 * @param {object} app 插件的共享对象。
 * @param {unknown} from 当前值。
 * @param {unknown} to 改为后的值。
 * @returns {[string, string]} 当前值和改为后的值的写法。
 */
function contextWindowPair(app, from, to) {
  const isNumber = value => typeof value === 'number'
  if (!isNumber(from) || !isNumber(to)) return [isNumber(from) ? windowText(from) : app.t('capUnset'), isNumber(to) ? windowText(to) : app.t('capUnset')]
  const shortFrom = formatCapacity(from)
  const shortTo = formatCapacity(to)
  const short = shortFrom !== String(from) && shortTo !== String(to) && shortFrom !== shortTo
  return short ? [shortFrom, shortTo] : [fullNumber(from), fullNumber(to)]
}

/**
 * 清单里一个值的写法：输入类型写「文本、图片」；推理等级写档位名，没写写「未填写」，关掉写「关闭」。上下文窗口两边一起写，见 contextWindowPair。
 * @param {object} app 插件的共享对象。
 * @param {string} field 字段名。
 * @param {unknown} value 值。
 * @returns {string} 写法。
 */
function capabilityValueText(app, field, value) {
  if (field === 'input' || field === 'inputModalities') {
    return Array.isArray(value) && value.length > 0
      ? value.map(type => (type === 'image' ? app.t('inputImage') : type === 'text' ? app.t('inputText') : String(type))).join(punctuation(app).list)
      : app.t('capUnset')
  }
  if (field === 'reasoningEfforts') {
    if (value === null || (typeof value === 'object' && Object.keys(value).length === 0)) return app.t('capEffortsOff')
    return typeof value === 'object' ? Object.entries(value).map(([level, param]) => level === param ? level : `${level} (${JSON.stringify(param)})`).join(punctuation(app).list) : app.t('capUnset')
  }
  return String(value ?? '')
}

/**
 * 清单顶上的数据来源和日期，写明这次用的是哪一份：现抓成功的写「现抓」；
 * 现抓失败、改用之前现抓的缓存时写「{date} 现抓的缓存」，改用随包数据时写「随包（{date}）」。
 * @param {object} app 插件的共享对象。
 * @param {object} [data] 这次用的能力数据。
 * @param {string} [failure] 现抓失败的原因；现抓成功时省略。
 * @returns {string} 一行字。
 */
function capabilitySourceText(app, data, failure) {
  const date = shownDate(app, generatedOf(data))
  if (failure === undefined) return app.t('capSourceLive', { date })
  return app.t(data?.source === 'live' ? 'capSourceCache' : 'capSourceBundled', { date })
}

/**
 * 现抓失败的原因换成界面语言时认得的几类（后端 fetchJsonBounded 的原话格式）：超时、HTTP 状态码、连不上、不是合法 JSON、超过大小上限。
 * 每条都带上出错的地址和关键数字；其余少见的照后端原话。
 */
const CAPABILITY_FAILURES = [
  { pattern: /^(.+?) request timed out after (\d+)ms$/, key: 'capFailTimeout', params: match => ({ source: match[1], ms: fullNumber(Number(match[2])) }) },
  { pattern: /^(.+?) returned HTTP (\d{3})$/, key: 'capFailHttp', params: match => ({ source: match[1], status: match[2] }) },
  { pattern: /^(.+?) (?:fetch|stream read) failed: (.+)$/, key: 'capFailNetwork', params: match => ({ source: match[1], detail: match[2] }) },
  { pattern: /^(.+?) returned invalid JSON: (.+)$/, key: 'capFailJson', params: match => ({ source: match[1], detail: match[2] }) },
  { pattern: /^(.+?) JSON root must be an object$/, key: 'capFailJsonRoot', params: match => ({ source: match[1] }) },
  { pattern: /^(.+?) response exceeds size limit \((\d+) bytes\)$/, key: 'capFailSize', params: match => ({ source: match[1], bytes: fullNumber(Number(match[2])) }) },
]

/**
 * 现抓失败的原因：认得的几类按界面语言写明出错的地址和关键数字，其余照原话。
 * @param {object} app 插件的共享对象。
 * @param {unknown} message 接口给的失败原因。
 * @returns {string} 写法。
 */
function capabilityFailureText(app, message) {
  const text = typeof message === 'string' ? message : String(message ?? '')
  for (const { pattern, key, params } of CAPABILITY_FAILURES) {
    const match = pattern.exec(text)
    if (match !== null) return app.t(key, params(match))
  }
  return text
}

/** 一家提供商的改动：图标、名字、标签、「N 个模型 · M 处改动」，下面是每个字段一行（模型、字段、当前值 → 改为后的值）。 */
function ChangeGroup({ app, group }) {
  const { target, changes } = group
  const models = new Set(changes.map(change => change.model)).size
  return h('div', { className: 'dms-cgrp' },
    h('div', { className: 'dms-cghead' },
      h(Icon, { meta: target.meta, size: 'sm' }),
      h('span', { className: 'dms-cgname' }, target.name, (target.tags ?? []).map(tag => h('span', { key: tag, className: 'dms-tag' }, tag))),
      h('span', { className: 'dms-cgmeta' }, app.t('capGroupMeta', { models, changes: changes.length }))),
    changes.map((change, index) => {
      const pair = change.field === 'contextWindow' ? contextWindowPair(app, change.from, change.to)
        : [capabilityValueText(app, change.field, change.from), capabilityValueText(app, change.field, change.to)]
      return h('div', { key: `${change.model}-${change.field}-${index}`, className: 'dms-crow' },
        h('span', { className: 'dms-cmodel dms-mono' }, change.model),
        h('span', { className: 'dms-cfield' }, app.t(CAPABILITY_FIELD_KEYS[change.field])),
        h('span', { className: 'dms-cold' }, pair[0]),
        h(ui.IconChevronRightOutlineRegular, { size: 14, className: 'dms-carrow' }),
        h('span', { className: 'dms-cnew' }, pair[1]))
    }))
}

/** 查不到能力数据的模型：单独一组，标「未变更」，每行是提供商和模型 ID。 */
function UnknownGroup({ app, items, targetOf }) {
  return h('div', { className: 'dms-cgrp' },
    h('div', { className: 'dms-cghead' },
      h('span', { className: 'dms-ico dms-sm', style: { '--dms-c': '#4b4d52' }, 'aria-hidden': 'true' }, h(ui.IconSearchOutlineRegular, { size: 12 })),
      h('span', { className: 'dms-cgname' }, app.t('capUnknownTitle')),
      h('span', { className: 'dms-cgmeta' }, app.t('capUnknownMeta', { count: items.length }))),
    items.map((item, index) => {
      const target = targetOf.get(item.provider)
      return h('div', { key: `${item.provider}-${item.model}-${index}`, className: 'dms-cunk' },
        h('span', { className: 'dms-cunkp' },
          target === undefined ? null : h(Icon, { meta: target.meta, size: 'sm' }),
          target?.name ?? item.provider,
          (target?.tags ?? []).map(tag => h('span', { key: tag, className: 'dms-tag' }, tag))),
        h('span', { className: 'dms-mono' }, item.model))
    }))
}

/**
 * 「更新能力数据」的入口和改动清单对话框。
 * 点了先现抓最新能力数据（失败就改用 GET 到的数据并在清单顶部写明），再列出每一处要改什么；确认后交给 onApply。
 * @param {object} props
 * @param {object} props.app 插件的共享对象。
 * @param {(data: object | undefined) => { list: object[], unreadable: { name: string, reason: string }[] } | Promise<{ list: object[], unreadable: object[] }>} props.targets 要检查的提供商（见 planCapabilityUpdate），按这次用的能力数据给。
 * @param {(plan: object) => object | Promise<object>} props.onApply 确认后怎么改（模型页直接写入，详情页只改草稿）。
 * @param {(result: object) => void} [props.onDone] 改完后的结果。
 * @param {boolean} [props.disabled] 入口暂时不可点。
 */
function CapabilitiesUpdate({ app, targets, onApply, onDone, disabled, capabilities, comparisonKey }) {
  const [state, setState] = useState(undefined)
  const [changes, setChanges] = useState(undefined)
  const live = useRef(true)
  const run = useRef(0)
  useEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])
  useEffect(() => {
    let active = true
    setChanges(undefined)
    if (capabilities !== undefined && !disabled) {
      void Promise.resolve().then(() => targets(capabilities)).then(({ list }) => {
        if (active) setChanges(planCapabilityUpdate(list, capabilities).changes)
      }).catch(() => {})
    }
    return () => { active = false }
  }, [capabilities, comparisonKey, disabled])
  const close = () => {
    run.current += 1
    if (live.current) setState(undefined)
  }
  const open = async () => {
    const mine = ++run.current
    setState({ phase: 'loading' })
    const fresh = await app.ops.refreshCapabilities()
    if (!live.current || run.current !== mine) return
    let data
    let failure
    if (fresh.ok) {
      data = fresh.data
      app.store.setCapabilities?.(data)
    } else {
      // 现抓失败不动原来的缓存：再读一次当前生效的数据接着列。
      failure = fresh.message
      const current = await app.ops.capabilities()
      if (!live.current || run.current !== mine) return
      data = current.ok ? current.data : undefined
    }
    let next
    try {
      const { list, unreadable } = await targets(data)
      next = { phase: 'ready', data, failure, plan: planCapabilityUpdate(list, data), unreadable }
    } catch (error) {
      next = { phase: 'ready', data, failure, plan: planCapabilityUpdate([], data), unreadable: [], planFailed: error instanceof Error ? error.message : String(error) }
    }
    if (!live.current || run.current !== mine) return
    setState(next)
  }
  const apply = async () => {
    if (state?.phase !== 'ready' || state.plan.changes === 0) return
    setState({ ...state, phase: 'applying' })
    const result = await onApply(state.plan)
    close()
    onDone?.(result)
  }
  const entry = h('span', { className: 'dms-cap-entry' },
    h(ui.Button, { variant: 'outline', size: 'sm', disabled, onClick: () => { void open() } }, app.t('capUpdate'),
      changes > 0 ? h('span', { className: 'dms-cap-count' }, app.t('capChangeCount', { count: changes })) : null),
    h('span', { className: 'dms-cap-date' }, app.t('capDataDate', { date: shownDate(app, generatedOf(capabilities)) }),
      capabilities?.incompleteRefresh === true ? ` · ${app.t('capIncompleteRefresh')}` : null))
  if (state === undefined) return entry
  const plan = state.plan
  const body = state.phase === 'loading'
    ? h('div', { className: 'dms-cbody', 'aria-busy': 'true' }, h('p', { className: 'dms-note', role: 'status' }, app.t('capFetching')))
    : state.planFailed !== undefined
      ? h('div', { className: 'dms-cbody' }, h('p', { className: 'dms-note dms-err', role: 'alert' }, app.t('capPlanFailed', { message: state.planFailed })))
      : h('div', { className: 'dms-cbody' },
        state.failure === undefined ? null : h('p', { className: 'dms-note dms-err', role: 'alert' }, app.t('capFetchFailed', { reason: capabilityFailureText(app, state.failure), date: shownDate(app, generatedOf(state.data)) })),
        h('p', { className: 'dms-note' }, capabilitySourceText(app, state.data, state.failure)),
        // 改动清单可能很长，会移除的修改写在清单上面。
        plan.groups.filter(group => group.changes.length > 0 && group.target.staleOverrides?.length > 0).map(({ target }) => h('p', { key: target.provider, className: 'dms-note dms-warn' },
          spaced(app.t('capOverridesStale', { provider: target.title, models: target.staleOverrides.join(punctuation(app).list) })))),
        plan.changes === 0 && plan.unknown.length === 0 && state.unreadable.length === 0
          ? h('div', { className: 'dms-cempty' },
            h('p', { className: 'dms-cempty-title' }, app.t('capNoChanges')),
            h('p', { className: 'dms-note' }, app.t('capNoChangesHint')))
          : h('div', { className: 'dms-clist' },
            plan.groups.filter(group => group.changes.length > 0).map(group => h(ChangeGroup, { key: group.target.provider, app, group })),
            plan.unknown.length === 0 ? null : h(UnknownGroup, { app, items: plan.unknown, targetOf: new Map(plan.groups.map(group => [group.target.provider, group.target])) }),
            state.unreadable.map((item, index) => h('p', { key: `${item.name}-${index}`, className: 'dms-note dms-warn', role: 'status' }, spaced(app.t('capUnreadable', { provider: item.name }))))))
  const footer = state.phase === 'loading'
    ? h(ui.Button, { variant: 'outline', onClick: close }, app.t('cancel'))
    : state.phase === 'applying'
      ? h(Fragment, null,
        h(ui.Button, { variant: 'outline', disabled: true }, app.t('cancel')),
        h(ui.Button, { variant: 'primary', disabled: true }, app.t('capApply', { count: plan.changes })))
      : state.planFailed !== undefined || plan.changes === 0
        ? h(ui.Button, { variant: 'primary', onClick: close }, app.t('close'))
        : h(Fragment, null,
          h(ui.Button, { variant: 'outline', onClick: close }, app.t('cancel')),
          h(ui.Button, { variant: 'primary', onClick: () => { void apply() } }, app.t('capApply', { count: plan.changes })))
  return h(Fragment, null, entry, h(ui.Modal, {
    open: true, onClose: () => { if (state.phase !== 'applying') close() },
    closeLabel: app.t('close'), title: app.t('capUpdate'), description: app.t('capDescription'), className: 'dms-cdlg', footer,
  }, body))
}

/**
 * 模型页这一边要检查的提供商：已添加、设置可写、不是 DeepSeek 账号；目录外的模型（伴随条目）按它自己的条目算。
 * @param {object} snapshot 页面快照。
 * @returns {object[]} 行。
 */
function capableRows(snapshot) {
  return snapshot.rows.filter(row => row.configured === true && !row.disabled && row.entry.provider !== 'deepseek-account' && snapshot.namespaces.get(row.entry.settingsNs) !== undefined)
}

/** schema 给的全部推理档位；读不到时当作没有（Gemini API 这时什么档位都不写）。 */
function schemaLevelsOf(schema, namespace) {
  try { return reasoningLevelsOf(schema, namespace) } catch { return [] }
}

/**
 * 模型页要检查的每一家：模型行、API 地址、写入要用的命名空间、路径和 revision。
 * 还在用安装包自带模型目录的提供商，模型行向 DSH 本机读一次目录（不发请求）；读不到的那一家写进 unreadable，不检查。
 * @param {object} app 插件的共享对象。
 * @param {object} snapshot 页面快照。
 * @param {object} [data] 这次用的能力数据。
 * @returns {Promise<{ list: object[], unreadable: { name: string, reason: string }[] }>} 要检查的提供商和没检查到的。
 */
async function listCapabilityTargets(app, snapshot, data) {
  const schema = app.schema
  const list = []
  const unreadable = []
  for (const row of capableRows(snapshot)) {
    const namespace = snapshot.namespaces.get(row.entry.settingsNs)
    const path = row.entry.settingsPath
    const family = namespace.ns === 'llm-deepseek' ? 'deepseek' : 'pi-ai'
    const declared = row.entry.declared === true
    const companion = row.companionOf !== undefined
    const userValue = schema.getPath(namespace.user, path)
    const user = capIsRecord(userValue) ? userValue : undefined
    const fallback = schema.getPath(namespace.value, path) ?? {}
    const inherited = schema.getPath(namespace.base, path) ?? {}
    const endpoint = (user?.baseURL ?? fallback.baseURL ?? row.entry.defaultBaseURL ?? '').trim()
    const meta = metaOf(app, row)
    const target = {
      // title 用在提示中：同一提供商的几条线路名称相同，靠线路标签区分。
      provider: row.entry.provider, name: meta.name, title: [meta.name, meta.tag].filter(Boolean).join(' · '), meta, endpoint, family,
      ns: namespace.ns, path, revision: namespace.revision, user, inherited, declared,
      tags: companion ? [] : [meta.tag, declared ? app.t('customTag') : undefined].filter(Boolean),
    }
    const own = user !== undefined && hasFixedModels(user) ? modelDrafts(user.models) : undefined
    if (own !== undefined) target.rows = own
    else if (family === 'deepseek' || declared || hasFixedModels(inherited)) target.rows = modelDrafts(fallback.models)
    else {
      const answer = await app.ops.discoverModels(namespace.ns, { provider: row.entry.provider })
      if (answer.kind !== 'found') { unreadable.push({ name: meta.name, reason: answer.message }); continue }
      target.catalogRows = catalogRowsWithOverrides(answer.models.map(candidate => adoptCandidate(candidate, family, endpoint)), inherited.modelOverrides)
      target.fixed = false
      target.rows = catalogRowsWithOverrides(target.catalogRows, user?.modelOverrides)
      target.staleOverrides = staleOverrideIds(user?.modelOverrides, answer.models)
    }
    if (target.catalogRows === undefined && family === 'pi-ai' && !declared) {
      target.catalogRows = target.rows
      target.fixed = true
    }
    // 推理档位按协议收窄：自定义的提供商看它选的协议，目录外的模型看它所在条目的协议。
    if (companion) {
      const levels = schemaLevelsOf(schema, namespace)
      target.levelsFor = () => protocolReasoningLevels(row.companionOf.api, levels)
    } else if (declared) {
      const levels = protocolReasoningLevels(user?.api ?? fallback.api, schemaLevelsOf(schema, namespace))
      target.levelsFor = () => levels
    }
    list.push(target)
  }
  return { list, unreadable }
}

/** 一家提供商没有写入的原因：固定的模型列表里有目录没有的型号时写明处理方法，其他的保留 DSH 的原文。 */
function listWriteFailure(app, written) {
  if (written.kind === 'conflict') return app.t('capConflict')
  const missing = missingCatalogModel(written.message)
  return missing?.field === 'models' ? app.t('capModelOutsideCatalog', { model: missing.id }) : written.message
}

/**
 * 模型页：确认后直接写入，照这一页现有的保存路径（pathOps + writeSettings，带读到的 revision）。目录中已没有的型号的单独修改一并移除。
 * 每个命名空间一次写入。DSH 校验整份写入，被拒绝时改为逐家写入，一家的问题不影响其他提供商；连接中断、被别处改过时不再写其余的。写完重新读一次。
 * @param {object} app 插件的共享对象。
 * @param {object} plan planCapabilityUpdate 的结果。
 * @returns {Promise<{ models: number, changes: number, removed: { name: string, models: string[] }[], failures: { name: string, message: string }[] }>}
 *   写进去的模型数和处数、移除了哪些型号的单独修改、没写进去的。
 */
async function applyListCapabilityPlan(app, plan) {
  const byNamespace = new Map()
  const removed = []
  const failures = []
  for (const group of plan.groups) {
    if (group.changes.length === 0) continue
    const target = group.target
    const next = applyCapabilityChanges(target.rows, group.changes)
    const profile = withoutOverrides(target.family === 'pi-ai' && target.declared !== true && Array.isArray(target.catalogRows)
      ? modelProfileForRows(target.user ?? {}, next, target.catalogRows, target.fixed === true, target.rows)
      : { ...(target.user ?? {}), models: next }, target.staleOverrides ?? [])
    const problem = modelProfileProblem(profile, target.inherited)
    if (problem !== undefined) {
      failures.push({ name: target.title, message: app.t(problem) })
      continue
    }
    const bucket = byNamespace.get(target.ns) ?? { revision: target.revision, entries: [] }
    const ops = target.family === 'pi-ai' && target.declared !== true
      ? modelProfileOps(target.path, target.user, profile, pathOps) : pathOps(target.path, target.user, profile)
    bucket.entries.push({ group, ops })
    byNamespace.set(target.ns, bucket)
  }
  let models = 0
  let changes = 0
  for (const [ns, { revision, entries }] of byNamespace) {
    let current = revision
    const write = batch => app.ops.writeSettings(ns, batch.flatMap(entry => entry.ops), current)
    const done = (batch, written) => {
      current = written.view.revision
      for (const { group } of batch) {
        changes += group.changes.length
        models += new Set(group.changes.map(change => change.model)).size
        if (group.target.staleOverrides?.length > 0) removed.push({ name: group.target.title, models: group.target.staleOverrides })
      }
    }
    const failed = (batch, written) => failures.push({ name: batch.map(entry => entry.group.target.title).join(punctuation(app).list), message: listWriteFailure(app, written) })
    const written = await write(entries)
    if (written.kind === 'written') done(entries, written)
    else if (!written.rejected || entries.length === 1) failed(entries, written)
    else for (const [index, entry] of entries.entries()) {
      const each = await write([entry])
      if (each.kind === 'written') done([entry], each)
      else if (each.rejected) failed([entry], each)
      else {
        failed(entries.slice(index), each)
        break
      }
    }
  }
  if (byNamespace.size > 0) await app.store.load()
  return { models, changes, removed, failures }
}

/**
 * 模型页的结果提示，依次写：更新了多少、移除了哪些型号的单独修改、哪一家没有写入和原因。
 * @param {object} app 插件的共享对象。
 * @param {Awaited<ReturnType<typeof applyListCapabilityPlan>>} result 写入的结果。
 * @returns {{ ok: boolean, text: string }} 提示的文字和颜色。
 */
function listCapabilityNotice(app, result) {
  const { list, clause, sentence } = punctuation(app)
  const text = [
    ...result.changes > 0 ? [app.t('capDone', { models: result.models, changes: result.changes })] : [],
    ...result.removed.map(item => app.t('capOverridesRemoved', { provider: item.name, models: item.models.join(list) })),
    ...result.failures.length > 0 ? [result.failures.map(({ name, message }) => app.t('capNotWritten', { failed: name, message })).join(clause)] : [],
  ].join(sentence)
  return { ok: result.failures.length === 0, text: spaced(text) }
}
