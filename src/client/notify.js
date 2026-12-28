/**
 * 系统通知（dsh-workbench/notify 的网页部分）。
 *
 * 订阅 ctx.uiSession.sessionStatus 的 running 和 pendingInteraction：
 * 会话完成、出错、等待审批、等待回答、计划待审，而 DSH 不在前台时，发系统通知（网页的
 * Notification）。标题是会话名，正文默认只写状态。同一会话连续变化只留
 * 最新一条（新的通知出来前先关掉旧的）。点通知回到 DSH 并打开那个会话。
 *
 * 会话列表快照里可能还没有 agentPreset，所以
 * 要发通知又不知道预设时，先 refreshProjections 补齐再决定；还读不到就照常发，同时记
 * 一条日志（notificationsBetween 保持纯函数，补齐在 admitUnknownPresets）。
 *
 * 配置存宿主（/api/dsh-workbench.notify.config，文件在 $DSH_HOME/dsh-workbench/notify.json）：
 * 通知哪几种事件、不通知哪些预设的会话（默认排除指定预设）、DSH 在前台时也通知、
 * 通知里显示回复的第一句。配置页挂在插件页这一行的「配置」上（plugins.row.config）。
 */
import { registerRowConfig } from './package.js'
import { settingsFormLabels } from './copy.js'
import { clientPlatform, defineFeature } from './features.js'
import { NOTIFY_EVENT_KEYS, defaultNotifyConfig } from '../../lib/notify-defaults.js'
import { cardTurnOutcome } from '../../lib/session-cards-state.js'

const NOTIFY_ZH = {
  'notify.state.completed': '已完成',
  'notify.state.error': '运行出错',
  'notify.state.ended': '已结束',
  'notify.state.approval': '等待审批',
  'notify.state.question': '等待回答',
  'notify.state.planReview': '计划待审',
  'notify.stateLine': '{state}：{line}',
  'notify.page.summary': 'DSH 不在前台时发送 macOS 通知；点击通知打开对应会话。',
  'notify.page.summaryWindows': 'DSH 不在前台时发送系统通知；点击通知打开对应会话。',
  'notify.page.events': '会话进入这些状态时通知',
  'notify.page.event.completed': '完成或出错',
  'notify.page.event.approval': '等待审批',
  'notify.page.event.question': '等待回答',
  'notify.page.event.planReview': '计划待审',
  'notify.page.presets': '不通知这些预设的会话',
  'notify.page.other': '其他',
  'notify.page.notifyForeground': 'DSH 在前台时也发送通知',
  'notify.page.showFirstLine': '在通知里显示回复的第一句',
  'notify.page.showFirstLineHint': 'macOS 通知中心会保留通知里的文字。',
  'notify.page.showFirstLineHintWindows': 'Windows 通知中心会保留通知里的文字。',
  'notify.page.permissionInfo': '首次发送通知时，macOS 会请求通知权限；可在“系统设置 → 通知 → DeepSeek Harness”中修改。',
  'notify.page.permissionInfoWindows': '可在“设置 → 系统 → 通知”中修改通知权限；DeepSeek Harness 发出第一条通知后才会出现在列表中。开启“请勿打扰”时，通知只进入通知中心，不弹出。',
  'notify.page.retry': '重试',
  'notify.form.unavailable': '通知设置暂不可用',
}
const NOTIFY_EN = {
  'notify.state.completed': 'Completed',
  'notify.state.error': 'Turn failed',
  'notify.state.ended': 'Ended',
  'notify.state.approval': 'Waiting for approval',
  'notify.state.question': 'Waiting for an answer',
  'notify.state.planReview': 'Plan review',
  'notify.stateLine': '{state}: {line}',
  'notify.page.summary': 'Sends macOS notifications while DSH is not in the foreground. Clicking a notification opens its session.',
  'notify.page.summaryWindows': 'Sends system notifications while DSH is not in the foreground. Clicking a notification opens its session.',
  'notify.page.events': 'Notify when a session enters these states',
  'notify.page.event.completed': 'Completed or failed',
  'notify.page.event.approval': 'Waiting for approval',
  'notify.page.event.question': 'Waiting for an answer',
  'notify.page.event.planReview': 'Plan review',
  'notify.page.presets': 'Skip sessions on these agent presets',
  'notify.page.other': 'Other',
  'notify.page.notifyForeground': 'Also notify while DSH is in the foreground',
  'notify.page.showFirstLine': 'Show the first line of the reply in the notification',
  'notify.page.showFirstLineHint': 'macOS Notification Center keeps the text of notifications.',
  'notify.page.showFirstLineHintWindows': 'Windows keeps the text of notifications in notification center.',
  'notify.page.permissionInfo': 'macOS asks for notification permission the first time. Change it in System Settings → Notifications → DeepSeek Harness.',
  'notify.page.permissionInfoWindows': 'Change notification permission in Settings → System → Notifications. DeepSeek Harness is listed there only after it sends its first notification. With Do not disturb on, notifications go to notification center without popping up.',
  'notify.page.retry': 'Retry',
  'notify.form.unavailable': 'Notification settings are unavailable',
}

/** 事件键 → 词条键（完成、等待审批、等待回答、计划待审）。 */
const EVENT_KIND = { approval: 'approval', question: 'question', 'plan-review': 'planReview' }

/** 客户端起手的默认配置（与宿主共用 defaultNotifyConfig）。 */
export function defaultConfig() {
  return defaultNotifyConfig()
}

/**
 * 两个 sessionStatus 快照之间该发哪些通知。纯函数：前台判断、预设和标题的查表都由
 * 调用方注入，测试里好造。
 * @param {Map|null} prev 上一个快照（null 表示刚起步，不触发）。
 * @param {Map} next 当前快照（sessionId → {running, pendingInteraction}）。
 * @param {object} config 当前配置。
 * @param {boolean} frontmost DSH 是否在前台。
 * @param {(sessionId: string) => string | undefined} presetOf 会话 → 已知的预设 id。
 * @returns {{sessionId: string, event: string}[]} 该发的通知。
 */
export function notificationsBetween(prev, next, config, frontmost, presetOf) {
  if (prev === null) return []
  if (frontmost && !config.notifyForeground) return []
  const batch = []
  for (const [sessionId, status] of next) {
    const before = prev.get(sessionId)
    const event = eventEdgeOf(before, status)
    if (event === undefined) continue
    if (!config.events[event]) continue
    const preset = presetOf(sessionId)
    if (preset !== undefined && config.excludedPresets.includes(preset)) continue
    batch.push({ sessionId, event })
  }
  return batch
}

/** 一个会话这次变化落在哪种事件上（一次变化只报一种，等待类的变化优先于完成）。 */
function eventEdgeOf(before, status) {
  const interaction = status?.pendingInteraction
  if (interaction !== undefined) {
    const kind = EVENT_KIND[interaction.kind]
    if (kind !== undefined && before?.pendingInteraction?.key !== interaction.key) return kind
    return undefined
  }
  if (before?.running === true && status?.running === false) return 'completed'
  return undefined
}

/**
 * 候选里预设未知的先补齐再决定去留。等待期间其他候选也可能刚好读到预设。
 * @param {{sessionId: string, event: string}[]} candidates 候选通知。
 * @param {object} config 当前配置。
 * @param {{presetOf: (sessionId: string) => string | undefined, refreshPresetOf: (sessionId: string) => Promise<string | undefined>, onUnknownPreset: (sessionId: string) => void}} deps 查表、补齐和日志。
 * @returns {Promise<{sessionId: string, event: string}[]>} 去留之后的候选。
 */
export async function admitUnknownPresets(candidates, config, deps) {
  const admitted = []
  for (const item of candidates) {
    const refreshed = deps.presetOf(item.sessionId) ?? await deps.refreshPresetOf(item.sessionId)
    if (refreshed !== undefined && config.excludedPresets.includes(refreshed)) continue
    if (refreshed === undefined) deps.onUnknownPreset(item.sessionId)
    admitted.push(item)
  }
  return admitted
}

/** 通知配置的读取器：宿主是真身，这里只是缓存；配置页保存成功后用宿主回答里的配置调 set，正在跑的监听下一次就用新的。 */
function createNotifyConfig(app) {
  let config
  let revision = 0
  const load = async () => {
    const mine = ++revision
    try {
      const response = await fetch('api/dsh-workbench.notify.config', { credentials: 'same-origin' })
      if (!response.ok) return
      const body = await response.json()
      if (!Array.isArray(body?.excludedPresets) || !body.excludedPresets.every(id => typeof id === 'string' && id.trim())
        || typeof body.notifyForeground !== 'boolean' || typeof body.showFirstLine !== 'boolean'
        || NOTIFY_EVENT_KEYS.some(key => typeof body.events?.[key] !== 'boolean')) return
      if (mine !== revision) return
      config = adoptConfig(body, config ?? defaultConfig())
      return config
    } catch {
      // 监听器保留已有快照，编辑页必须重新取得有效配置。
    }
  }
  return { load, get: () => config, set: next => { revision++; config = next } }
}

/** 从接口回答里挑认识的字段；不认识的忽略，缺的保持原值。 */
function adoptConfig(body, fallback) {
  if (typeof body !== 'object' || body === null) return fallback
  const events = { ...fallback.events }
  for (const key of Object.keys(events)) {
    if (typeof body.events?.[key] === 'boolean') events[key] = body.events[key]
  }
  const excludedPresets = Array.isArray(body.excludedPresets)
    ? body.excludedPresets.filter(preset => typeof preset === 'string' && preset !== '')
    : fallback.excludedPresets
  return {
    events,
    excludedPresets,
    notifyForeground: body.notifyForeground === true,
    showFirstLine: body.showFirstLine === true,
  }
}

/** DSH 在不在前台（别的程序在最前时页面没有焦点）。 */
function isFrontmost() {
  return document.hasFocus()
}

/** 发通知；同一会话只留最新一条。点通知回到 DSH 并打开那个会话。 */
function createNotifier(app) {
  const live = new Map()
  return {
    show(sessionId, title, body) {
      if (typeof Notification === 'undefined' || Notification.permission === 'denied') return
      live.get(sessionId)?.close()
      const notification = new Notification(title, { body })
      notification.onclick = () => {
        try { window.focus() } catch { /* 拒绝聚焦就算了：打开会话仍会执行 */ }
        app.ctx.get('uiWorkspace')?.openSession(sessionId)
      }
      live.set(sessionId, notification)
      notification.onclose = () => { if (live.get(sessionId) === notification) live.delete(sessionId) }
    },
  }
}

/** running 变为 false 只表示本轮结束。只在最后一个 turn/start 之后查找同一轮的结果和可选的回复预览。 */
async function turnNotification(app, sessionId, showFirstLine) {
  let reference
  try {
    reference = app.ctx.sessions.retain(sessionId, { source: 'workbenchNotify' })
    await reference.ready
    const entries = reference.binding.eventSource.getSnapshot().entries
    const start = entries.findLastIndex(entry => entry.event.type === 'turn/start')
    const turn = entries[start]?.event.data?.turn
    if (!Number.isSafeInteger(turn) || turn < 1) return { state: 'ended' }
    let state = 'ended', line
    for (let at = entries.length - 1; at > start; at--) {
      const { type, event } = entries[at]
      if (type !== 'event' || event.data?.turn !== turn) continue
      if (event.type === 'turn/end') {
        // 列表可能比会话窗口先收到新消息。两个时间都来自宿主的会话记录。
        const lastPromptAt = app.ctx.sessions.list.getSnapshot().byId[sessionId]?.projectionValues?.sessionListMetadata?.lastPromptAt
        if (event.time < lastPromptAt) return { state: 'ended' }
        const outcome = cardTurnOutcome(event.data.reason)
        if (outcome === 'stopped') return { state: 'stopped' }
        if (outcome === 'done') state = 'completed'
        if (outcome === 'error') state = 'error'
        if (!showFirstLine) break
      }
      if (showFirstLine && !line && event.type === 'assistant/message') {
        const first = blocksText(event.data.message?.content).trim().split('\n')[0]
        line = first.length > 60 ? `${first.slice(0, 60)}…` : first
      }
    }
    return { state, line }
  } catch {
    return { state: 'ended' }
  } finally {
    reference?.release()
  }
}

/** 从消息的内容块里拼文字。 */
function blocksText(content) {
  if (!Array.isArray(content)) return ''
  return content.map(block => (block?.type === 'text' && typeof block.text === 'string' ? block.text : '')).join('')
}

/** 会话用的预设（列表行里带着投影值；没有就 undefined，由 admitUnknownPresets 补齐）。 */
function presetReader(app) {
  const read = (sessionId) => {
    const summary = app.ctx.sessions?.list.getSnapshot().byId[sessionId]
    const preset = summary?.projectionValues?.agentPreset
    return typeof preset === 'string' ? preset : undefined
  }
  const refresh = async (sessionId) => {
    try {
      await app.ctx.sessions?.refreshProjections(sessionId)
    } catch {
      return undefined
    }
    return read(sessionId)
  }
  return { read, refresh }
}

/**
 * 订阅会话状态，按状态转换发通知；返回停订函数。
 * @param {object} app 入口上下文。
 * @param {object} configStore 配置读取器。
 * @returns {() => void} 停订函数。
 */
function startWatcher(app, configStore) {
  const notifier = createNotifier(app)
  const presets = presetReader(app)
  // 客户端守卫的 ctx 不暴露 logger，日志直接进网页控制台。
  const log = console
  let prev = app.ctx.uiSession.sessionStatus.getSnapshot()
  const pending = new Map()
  const onStatus = () => {
    const next = app.ctx.uiSession.sessionStatus.getSnapshot()
    const config = configStore.get()
    const candidates = config ? notificationsBetween(prev, next, config, isFrontmost(), presets.read) : []
    for (const id of pending.keys()) {
      const status = next.get(id)
      if (!status || status.running !== prev?.get(id)?.running || status.pendingInteraction?.key !== prev?.get(id)?.pendingInteraction?.key
        || status.pendingInteraction?.kind !== prev?.get(id)?.pendingInteraction?.kind) pending.delete(id)
    }
    for (const item of candidates) pending.set(item.sessionId, item)
    prev = next
    if (!candidates.length) return
    void admitUnknownPresets(candidates, config, {
      presetOf: presets.read,
      refreshPresetOf: presets.refresh,
      onUnknownPreset: (sessionId) => { log.warn(`dsh-workbench/notify: 未读取到会话 ${sessionId} 的预设，仍发送通知`) },
    }).then((batch) => {
      for (const item of batch) {
        const { sessionId, event } = item
        if (pending.get(sessionId) !== item) continue
        const show = ({ state = event, line } = {}) => {
          if (pending.get(sessionId) !== item) return
          pending.delete(sessionId)
          if (state === 'stopped') return
          const current = configStore.get()
          if (!current?.events[event] || (isFrontmost() && !current.notifyForeground)
            || current.excludedPresets.includes(presets.read(sessionId))) return
          const title = app.ctx.sessions?.list.getSnapshot().byId[sessionId]?.displayTitle ?? sessionId
          const label = app.t(`notify.state.${state}`)
          notifier.show(sessionId, title, current.showFirstLine && line ? app.t('notify.stateLine', { state: label, line }) : label)
        }
        if (event === 'completed') {
          void turnNotification(app, sessionId, configStore.get().showFirstLine).then(show)
        } else {
          show()
        }
      }
    }).catch(error => { log.warn(`dsh-workbench/notify: 决定通知时出错：${error instanceof Error ? error.message : String(error)}`) })
  }
  const dispose = app.ctx.effect(() => app.ctx.uiSession.sessionStatus.subscribe(onStatus), '@miint-sunny/dsh-workbench/notify: session status watcher')
  return () => { pending.clear(); dispose() }
}

// ---------- 配置页（插件页 → 工作台 → 系统通知 → 配置） ----------

/**
 * 配置页里写到操作系统的三句（概要、第一句的说明、权限说明）用哪组词条。插件页这一行的概要也用这组的 summary。
 * @param {'macos' | 'windows' | 'linux'} platform clientPlatform() 的结果。
 * @returns {{summary: string, showFirstLineHint: string, permissionInfo: string}} 词条键；Windows 以外的平台照 macOS 的原句。
 */
function notifyPageCopy(platform) {
  return platform === 'windows'
    ? { summary: 'notify.page.summaryWindows', showFirstLineHint: 'notify.page.showFirstLineHintWindows', permissionInfo: 'notify.page.permissionInfoWindows' }
    : { summary: 'notify.page.summary', showFirstLineHint: 'notify.page.showFirstLineHint', permissionInfo: 'notify.page.permissionInfo' }
}

/** 配置页。 */
function NotifyConfigPage(props) {
  const { app } = props
  const [loaded, setLoaded] = useState(undefined)
  const [draft, setDraft] = useState(undefined)
  const [presets, setPresets] = useState([])
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(undefined)
  const [attempt, retry] = useState(0)
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => {
    let live = true
    void (async () => {
      const config = await app.notifyConfig.load()
      if (!live) return
      if (!config) { setUnavailable(true); return }
      setLoaded(config)
      setDraft(config)
      const roster = await app.ctx.remote.agentPresets?.list?.()
      if (live && roster?.ok) setPresets(roster.value.presets)
    })()
    return () => { live = false }
  }, [attempt])
  const t = app.t
  if (unavailable) return h('div', { role: 'alert' }, t('notify.form.unavailable'),
    h(ui.Button, { size: 'sm', onClick: () => { setUnavailable(false); retry(n => n + 1) } }, t('notify.page.retry')))
  if (draft === undefined) return null
  const copy = notifyPageCopy(clientPlatform())
  const dirty = JSON.stringify(draft) !== JSON.stringify(loaded)
  const toggleEvent = (key) => setDraft(current => ({ ...current, events: { ...current.events, [key]: !current.events[key] } }))
  const togglePreset = (id) => setDraft(current => ({
    ...current,
    excludedPresets: current.excludedPresets.includes(id)
      ? current.excludedPresets.filter(preset => preset !== id)
      : [...current.excludedPresets, id],
  }))
  const toggleFlag = (key) => setDraft(current => ({ ...current, [key]: !current[key] }))
  const save = async () => {
    setSaving(true)
    try {
      const response = await fetch('api/dsh-workbench.notify.config', {
        method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(draft),
      })
      const body = await response.json().catch(() => undefined)
      if (!response.ok || body?.ok !== true) throw new Error(body?.message ?? `HTTP ${response.status}`)
      const config = adoptConfig(body.config, draft)
      app.notifyConfig.set(config)
      setLoaded(config)
      setDraft(config)
      setFailed(undefined)
    } catch (error) {
      setFailed(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }
  const eventRows = [['completed', 'notify.page.event.completed'], ['approval', 'notify.page.event.approval'], ['question', 'notify.page.event.question'], ['planReview', 'notify.page.event.planReview']]
  return h('div', { className: 'dwb-notify-page' },
    h('p', { className: 'dwb-notify-hint' }, t(copy.summary)),
    h('div', { className: 'dwb-notify-group' },
      h('h4', null, t('notify.page.events')),
      ...eventRows.map(([key, label]) => h(ui.Checkbox, {
        key, checked: draft.events[key], label: t(label), onChange: () => { toggleEvent(key); setFailed(undefined) },
      }))),
    h('div', { className: 'dwb-notify-group' },
      h('h4', null, t('notify.page.presets')),
      ...presets.map(preset => h(ui.Checkbox, {
        key: preset.id,
        checked: draft.excludedPresets.includes(preset.id),
        label: preset.name ?? preset.id,
        onChange: () => { togglePreset(preset.id); setFailed(undefined) },
      }))),
    h('div', { className: 'dwb-notify-group' },
      h('h4', null, t('notify.page.other')),
      h(ui.Checkbox, { checked: draft.notifyForeground, label: t('notify.page.notifyForeground'), onChange: () => { toggleFlag('notifyForeground'); setFailed(undefined) } }),
      h('div', null,
        h(ui.Checkbox, { checked: draft.showFirstLine, label: t('notify.page.showFirstLine'), onChange: () => { toggleFlag('showFirstLine'); setFailed(undefined) } }),
        h('p', { className: 'dwb-notify-hint' }, t(copy.showFirstLineHint)))),
    h('div', { className: 'dwb-notify-info' }, t(copy.permissionInfo)),
    h(ui.SettingsForm, {
      labels: settingsFormLabels(t, failed, 'notify.form.unavailable'),
      state: { available: true, writable: true, dirty, invalid: false, saving, failed: failed !== undefined },
      onSave: () => { void save() },
      onDiscard: () => { setDraft(loaded); setFailed(undefined) },
    }))
}

/** plugins.row.config 的条目：summary 一句话，page 是配置页。 */
function NotifyConfigEntry(props) {
  const { app, view } = props
  return view === 'summary' ? app.t(notifyPageCopy(clientPlatform()).summary) : h(NotifyConfigPage, { app })
}

/**
 * 挂通知功能：会话状态订阅 + 配置页；返回撤销函数（那一行关掉时入口调用）。
 * @param {object} app 入口准备的上下文。
 * @returns {() => void} 撤销函数。
 */
function applyNotify(app) {
  const { ctx } = app
  app.notifyConfig = createNotifyConfig(app)
  const stopWatcher = startWatcher(app, app.notifyConfig)
  const reload = () => { void app.notifyConfig.load() }
  const offReset = ctx.on('connection/reset', reload)
  reload()
  const disposers = registerRowConfig(ctx, 'notify', (props) => h(NotifyConfigEntry, { app, ...props }))
  return () => {
    for (const dispose of disposers) dispose()
    offReset()
    stopWatcher()
  }
}

defineFeature('notify', { zh: NOTIFY_ZH, en: NOTIFY_EN, mount: applyNotify })
