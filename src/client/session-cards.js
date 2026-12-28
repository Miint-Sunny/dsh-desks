/**
 * 新会话卡片（dsh-workbench/session-cards 的网页部分），样子和 DSH 文件卡相同：
 * 模型调 propose_session 后，这一轮末尾（conversation.chat.turnTail，收尾卡之前）出一张卡片。卡片 B 是提议；
 * 卡片 A（ask: true）问要不要另开会话。两种用同一个组件，只有这几处不同：
 * - 卡片 A 右上角是「不再询问」菜单，卡片 B 是「关闭」；卡片 A 还认 Esc（session-ask.js）。
 * - 卡片 A 没改过选项时，新会话原样沿用当前会话的设置，由宿主核对；改过就和卡片 B 一样按选的开。
 *
 * 待回答时顶上是题目和说明（超过三行收起），下面一排按钮：「新建会话」（推荐，标 ⌘↵，规则见
 * next-step.js）、「选项」、「在当前会话处理」；再下面是选项摘要，点「选项」展开工作区、工作树、Agent 预设、
 * 模型、推理等级、权限。选项默认值和宿主用同一个函数算（lib/session-cards-state.js 的 cardDefaults）：
 * 卡片 B 里模型定的照它的，没定模型时第一次用当前会话的、以后用上一次选的（它已不在模型目录里时用当前
 * 会话的），其余和当前会话一样（当前会话的权限、预设、工作区不在可选里时换成可选的一项）；卡片 A 都用
 * 当前会话的。要用完全权限而当前会话不是时，点「新建会话」或按 ⌘↵ 先照官方弹出确认，同一张卡确认过一次
 * 就不再问。
 *
 * 一轮有几项提议时只露出一项，其余收在「另有 N 项新会话提议」后面。
 *
 * 处理以后只留选中的那一行和勾，其余收在「其余 N 项」后面，关闭的写「N 个选项，没有选」。开始以后说明换成
 * 状态（进行中、等待回答……，取 DSH 的会话状态和子会话最近一轮的结果）和用到的选项，下面有最后一句，右上角
 * 换成「查看会话」。卡片和决定都在投影 workbenchSessionCards 里，动作走宿主的
 * /api/dsh-workbench.session-cards.act。
 */
import { defineFeature } from './features.js'
import { ChoiceCard, ChoiceDesc, ChoiceFailure, ChoiceQuestion, mountChoiceStyle } from './choice.js'
import { linksRequestReload, linksWatchOutcomes, SESSION_LINKS_EN, SESSION_LINKS_INJECT, SESSION_LINKS_ZH } from './session-links.js'
import { linksChildState } from './session-links-model.js'

const SESSION_CARDS_INJECT = ['uiWorkspace', 'uiSession', 'remote.agentPresets']

const SESSION_CARDS_ZH = {
  'scard.head': '新会话',
  'scard.close': '关闭',
  'scard.open': '查看会话',
  'scard.rest': '另有 {n} 项新会话提议',
  'scard.here': '在当前会话处理',
  'scard.options': '选项',
  'scard.workspace': '工作区',
  'scard.worktree': '工作树',
  'scard.worktree.none': '不使用工作树',
  'scard.worktree.new': '新建工作树',
  'scard.preset': 'Agent 预设',
  'scard.model': '模型',
  'scard.effort': '推理等级',
  'scard.effort.clear': '不指定推理等级',
  'scard.permission.clear': '不指定权限',
  'scard.permission': '权限',
  'scard.permission.read-only': '仅可查看',
  'scard.permission.workspace-write': '工作区内修改',
  'scard.permission.danger-full-access': '完全权限',
  'scard.loading': '正在加载选项…',
  'scard.loadFailed': '未能加载选项：{reason}',
  'scard.state.running': '进行中',
  'scard.state.waiting': '等待回答',
  'scard.state.approval': '等待审批',
  'scard.state.plan': '计划待审',
  'scard.state.done': '已完成',
  'scard.state.error': '运行出错',
  'scard.state.stopped': '已停止',
  'scard.state.interrupted': '已中断',
  'scard.state.inactive': '未运行',
  'scard.lastLine': '最后一句：{text}',
  'scard.hereMessage': '在当前会话处理：{title}',
  'scard.defaultWorkspace': '默认工作区',
  'scard.presetName.standard': '标准模式',
  'scard.presetName.ptc': 'PTC 模式',
  'scard.presetName.minimal': '极简模式',
  'scard.presetName.cordis': '创造模式',
  'scard.dismissedNote': '已关闭，未新建会话。',
  'scard.withdrawnNote': '已撤回，未新建会话。',
  'scard.reportDelayed': '回报尚未送达。请打开新会话查看进度。',
  'scard.expiredNote': '已过期，未新建会话。',
  'scard.failed': '操作未完成：{reason}',
  'scard.error.invalid-options': '选项“{field}”已不可用，请重新选择。',
  'scard.error.card-decided': '此卡片已处理。',
  'scard.error.target-changed': '当前会话的设置已更改。请核对选项后再新建会话。',
  'scard.error.busy': '这张卡片正在处理中。',
  'scard.error.card-not-found': '找不到这张卡片，请刷新后重试。',
  'scard.error.session-unavailable': '当前会话不可用。',
  'scard.error.send-failed': '消息未发送，请重试。',
  'scard.error.start-failed': '无法新建会话，请重试。',
  'scard.error.record-pending': '已处理，未能写入会话记录。再次选择同一操作可补写记录，不会重复处理。',
  'scard.error.worktreeLeft': '新建会话失败；新建的工作树未能删除，仍在 {path}。',
  'scard.error.unknown': '和 DSH 的连接出错',
  'scard.error.other': '请刷新后重试。',
  'scard.field.workspace': '工作区',
  'scard.field.worktree': '工作树',
  'scard.field.preset': 'Agent 预设',
  'scard.field.model': '模型',
  'scard.field.effort': '推理等级',
  'scard.field.permission': '权限',
  'scard.confirm.title': '确认启用完全权限？',
  'scard.confirm.description': '启用完全权限后，新会话将减少确认步骤，并且可以直接执行更多操作，包括敏感操作、文件修改或外部命令。仅建议在你信任后续任务时使用。',
  'scard.confirm.acknowledge': '我已了解风险，并愿意继续',
  'scard.confirm.cancel': '取消',
  'scard.confirm.enable': '启用完全权限',
  'scard.toolRow': '提议新会话',
  'ask.question': '是否在新会话中处理此任务？',
  'ask.new': '新建会话',
  'ask.dontAsk': '不再询问',
  'ask.alwaysNew': '始终新建会话',
  'ask.alwaysHere': '始终在当前会话处理',
  'ask.settings': '设置',
  'ask.notSaved': '“始终……”未保存，以后仍按原来的设置处理。',
  'ask.error.notInheritable': '未新建会话：新会话不能完全沿用当前会话的设置（{reason}）。可以在“选项”里更改。',
  'ask.reason.options': '有选项已不可用',
  'ask.reason.workspace': '工作区不一致',
  'ask.reason.permission': '权限不能原样沿用',
  'ask.settingsUnavailable': '无法打开插件页。请在“插件”页的“已安装插件”中打开本插件，修改“新会话提议”这一行。',
  'ask.row.asking': '询问是否另开会话',
  'ask.row.new': '已新建会话',
  'ask.row.here': '已选择在当前会话处理',
  'ask.row.hereSetting': '按设置在当前会话处理',
  'ask.row.hereOther': '在当前会话处理',
  'ask.setting.label': '模型提议另开会话时',
  'ask.setting.ask': '询问',
  'ask.setting.always-new': '始终新建会话',
  'ask.setting.always-here': '始终在当前会话处理',
  'ask.setting.summary': '模型提议另开会话时的处理方式：询问、始终新建会话或始终在当前会话处理。',
  'ask.setting.loadFailed': '未能读取设置。',
  'ask.setting.saveFailed': '设置未保存，请重试',
}

const SESSION_CARDS_EN = {
  'scard.head': 'New session',
  'scard.close': 'Close',
  'scard.open': 'Open session',
  'scard.rest': 'More proposed sessions: {n}',
  'scard.here': 'Handle in this session',
  'scard.options': 'Options',
  'scard.workspace': 'Workspace',
  'scard.worktree': 'Worktree',
  'scard.worktree.none': 'No worktree',
  'scard.worktree.new': 'New worktree',
  'scard.preset': 'Agent preset',
  'scard.model': 'Model',
  'scard.effort': 'Effort',
  'scard.effort.clear': 'Clear effort selection',
  'scard.permission.clear': 'Clear permission selection',
  'scard.permission': 'Permission',
  'scard.permission.read-only': 'Read Only',
  'scard.permission.workspace-write': 'Workspace Write',
  'scard.permission.danger-full-access': 'Full access',
  'scard.loading': 'Loading options…',
  'scard.loadFailed': 'Could not load options: {reason}',
  'scard.state.running': 'In progress',
  'scard.state.waiting': 'Waiting for answer',
  'scard.state.approval': 'Waiting for approval',
  'scard.state.plan': 'Plan review',
  'scard.state.done': 'Completed',
  'scard.state.error': 'Error',
  'scard.state.stopped': 'Stopped',
  'scard.state.interrupted': 'Interrupted',
  'scard.state.inactive': 'Inactive',
  'scard.lastLine': 'Last sentence: {text}',
  'scard.hereMessage': 'Handle it in this session: {title}',
  'scard.defaultWorkspace': 'Default workspace',
  'scard.presetName.standard': 'Standard mode',
  'scard.presetName.ptc': 'PTC mode',
  'scard.presetName.minimal': 'Minimal mode',
  'scard.presetName.cordis': 'Creator mode',
  'scard.dismissedNote': 'Closed; no session was started.',
  'scard.withdrawnNote': 'Withdrawn; no session was started.',
  'scard.reportDelayed': 'The report hasn’t arrived yet. Open the new session to check its progress.',
  'scard.expiredNote': 'Expired; no session was started.',
  'scard.failed': 'Not done: {reason}',
  'scard.error.invalid-options': 'The option "{field}" is no longer available. Choose again.',
  'scard.error.card-decided': 'This card has already been handled.',
  'scard.error.target-changed': 'The current session settings changed. Review the options before starting a new session.',
  'scard.error.busy': 'This card is being handled.',
  'scard.error.card-not-found': 'This card was not found. Refresh and try again.',
  'scard.error.session-unavailable': 'This session is unavailable.',
  'scard.error.send-failed': 'The message was not sent. Try again.',
  'scard.error.start-failed': 'Could not create a new session. Try again.',
  'scard.error.record-pending': 'It was handled, but the session record was not updated. Choose the same action again to record it; it will not run twice.',
  'scard.error.worktreeLeft': 'New session failed; the new worktree could not be removed and is still at {path}.',
  'scard.error.unknown': 'the connection to DSH failed',
  'scard.error.other': 'Refresh and try again.',
  'scard.field.workspace': 'Workspace',
  'scard.field.worktree': 'Worktree',
  'scard.field.preset': 'Agent preset',
  'scard.field.model': 'Model',
  'scard.field.effort': 'Effort',
  'scard.field.permission': 'Permission',
  'scard.confirm.title': 'Enable Full access?',
  'scard.confirm.description': 'Full access lets new sessions reduce confirmation steps and perform more actions directly, including sensitive operations, file changes, or external commands. Only use it when you trust subsequent tasks.',
  'scard.confirm.acknowledge': 'I understand the risks and want to continue',
  'scard.confirm.cancel': 'Cancel',
  'scard.confirm.enable': 'Enable Full access',
  'scard.toolRow': 'Propose a new session',
  'ask.question': 'Start this in its own session?',
  'ask.new': 'New session',
  'ask.dontAsk': "Don't ask again",
  'ask.alwaysNew': 'Always create a new session',
  'ask.alwaysHere': 'Always handle in this session',
  'ask.settings': 'Settings',
  'ask.notSaved': 'The "always" choice was not saved; later proposals follow your previous setting.',
  'ask.error.notInheritable': 'Not started: the new session cannot reuse this session\'s settings as they are ({reason}). Change them in Options.',
  'ask.reason.options': 'an option is no longer available',
  'ask.reason.workspace': 'the workspace does not match',
  'ask.reason.permission': 'the permission cannot be reused as it is',
  'ask.settingsUnavailable': 'Could not open the plugin page. In Plugins, open this plugin under Installed plugins and change the New session proposals row.',
  'ask.row.asking': 'Asking about a new session',
  'ask.row.new': 'Started a new session',
  'ask.row.here': 'Chose to handle it in this session',
  'ask.row.hereSetting': 'Handled in this session by your setting',
  'ask.row.hereOther': 'Handled in this session',
  'ask.setting.label': 'When the model offers a new session',
  'ask.setting.ask': 'Ask',
  'ask.setting.always-new': 'Always create a new session',
  'ask.setting.always-here': 'Always handle in this session',
  'ask.setting.summary': 'When the model offers a new session: ask, always create one, or always handle it in this session.',
  'ask.setting.loadFailed': 'Could not load the setting.',
  'ask.setting.saveFailed': 'The setting was not saved. Try again.',
}

/** DSH 内置的几个 Agent 预设（界面按 id 取名字）。 */
const BUILTIN_PRESETS = ['standard', 'ptc', 'minimal', 'cordis']

/** 完全权限的取值（官方选它时要确认）。 */
const FULL_ACCESS = 'danger-full-access'

/**
 * 点「新建会话」（或按 ⌘↵）前要不要先确认完全权限：要用的是完全权限，而当前会话不是。纯函数。
 * @param {string | undefined} permission 卡片要用的权限。
 * @param {string | undefined} currentPermission 当前会话的权限（custom、取不到时是 undefined）。
 * @returns {boolean} 要先确认。
 */
export function needsFullAccessConfirm(permission, currentPermission) {
  return permission === FULL_ACCESS && currentPermission !== FULL_ACCESS
}

/**
 * 卡片的回报来自父会话日志。子会话自己的结果可用时，按清单同一规则显示。
 * @param {{running?: boolean, pendingInteraction?: {kind?: string}} | undefined} status 新会话在 DSH 里的状态。
 * @param {{state: string} | undefined} report 宿主最近一次回报。
 * @param {object | undefined} entry 子会话的列表条目。
 * @returns {string} 状态。
 */
export function startedStateOf(status, report, entry) {
  return linksChildState(status, entry, report?.state)
}

/** 状态对应的 DSH 状态点。 */
function dotOf(state) {
  if (state === 'running') return 'ongoing'
  if (state === 'done') return 'done'
  if (state === 'error') return 'error'
  if (state === 'stopped' || state === 'inactive') return 'idle'
  return 'warning'
}

/**
 * 卡片上一行的选项摘要：工作区 · 预设 · 模型 · 推理等级 X · 权限。纯函数。
 * @param {object} options 选项（cardDefaults 的形状）。
 * @param {object} names 各项的显示名查找函数。
 * @returns {string} 摘要。
 */
export function cardSummaryOf(options, names) {
  if (options === undefined) return ''
  return [
    names.workspace(options.workspaceId),
    options.worktree ? names.worktree() : undefined,
    names.preset(options.agentPreset),
    options.model === undefined ? undefined : names.model(options.model),
    options.reasoningEffort === undefined ? undefined : names.effort(options.model, options.reasoningEffort),
    options.permission === undefined ? undefined : names.permission(options.permission),
  ].filter(part => typeof part === 'string' && part !== '').join(' · ')
}

/** 各会话的选项资料（宿主的 context 路由）和预设名：sessionId → { at, promise }。 */
const cardContexts = new Map()
/** 资料多久重读一次。 */
const CARD_CONTEXT_TTL = 15_000

/** 读这个会话的选项资料（当前会话的选项、上一次选的模型、能选的）。宿主答错误时抛出的错误带宿主的 error.code。 */
function loadCardContext(app, sessionId, fresh = false) {
  const now = Date.now()
  for (const [id, context] of cardContexts) {
    if (now - context.at >= CARD_CONTEXT_TTL) cardContexts.delete(id)
  }
  const cached = cardContexts.get(sessionId)
  if (!fresh && cached !== undefined) return cached.promise
  const promise = (async () => {
    const response = await fetch(`api/dsh-workbench.session-cards.context?sessionId=${encodeURIComponent(sessionId)}`, { cache: 'no-store' })
    const body = await response.json()
    if (!body?.ok) throw Object.assign(new Error(`session-cards context: HTTP ${response.status}`), { code: body?.error?.code ?? `http-${response.status}` })
    let presetNames = {}
    try {
      const roster = await app.ctx.remote.agentPresets?.list?.()
      if (roster?.ok) presetNames = Object.fromEntries(roster.value.presets.map(preset => [preset.id, preset.name ?? preset.id]))
    } catch {
      // 拿不到 DSH 的预设名就用宿主给的名字或 id。
    }
    return { ...body.value, presetNames }
  })()
  cardContexts.delete(sessionId)
  if (cardContexts.size >= 50) cardContexts.delete(cardContexts.keys().next().value)
  cardContexts.set(sessionId, { at: now, promise })
  promise.catch(() => { if (cardContexts.get(sessionId)?.promise === promise) cardContexts.delete(sessionId) })
  return promise
}

/**
 * 同名工作区各自能区分开的最短一段路径，写法照 DSH 0.4 的工作区选择器（ui-workspace 的 path-suffix.ts）。纯函数。
 * @param {Array<{id: string, path?: string}>} workspaces 列出的工作区。
 * @param {(workspace: object) => string} titleOf 界面上的名称。
 * @returns {Map<string, string>} 工作区 id 到路径片段；名称不重复的没有。
 */
export function workspacePathSuffixes(workspaces, titleOf) {
  const parts = path => (path ?? '').split(/[\\/]/u).filter(Boolean)
  const suffixes = new Map()
  for (const item of workspaces) {
    const own = parts(item.path)
    const peers = workspaces.filter(other => other !== item && titleOf(other) === titleOf(item)).map(other => parts(other.path))
    if (peers.length === 0 || own.length === 0) continue
    const tail = (list, count) => list.slice(-count).join(item.path.includes('\\') ? '\\' : '/')
    let count = 1
    while (count < own.length && peers.some(peer => tail(peer, count) === tail(own, count))) count++
    suffixes.set(item.id, tail(own, count))
  }
  return suffixes
}

/** 显示名查找：工作区、预设、模型、推理等级、权限。 */
function cardNamesOf(app, context, showProvider = false) {
  const t = app.t
  const choices = context?.choices
  // DSH 的默认工作区存的名字是 default-workspace，界面上叫「默认工作区」（照 workspaceDisplayTitle）。
  const workspaceTitle = item => item?.title === 'default-workspace' ? t('scard.defaultWorkspace')
    : item?.title || (item?.path ?? '').split(/[\\/]/u).filter(Boolean).at(-1)
  const suffixes = workspacePathSuffixes(choices?.workspaces ?? [], workspaceTitle)
  const modelNames = new Map()
  for (const item of choices?.models ?? []) {
    const label = item.name ?? item.model
    modelNames.set(label, (modelNames.get(label) ?? 0) + 1)
  }
  const modelLabel = item => {
    const label = item.name ?? item.model
    return showProvider || modelNames.get(label) > 1 ? `${label} · ${item.providerName ?? item.provider}` : label
  }
  return {
    workspace: id => {
      const title = workspaceTitle(choices?.workspaces.find(item => item.id === id))
      return suffixes.has(id) ? `${title} · ${suffixes.get(id)}` : title || id
    },
    worktree: () => t('scard.worktree.new'),
    // 内置预设的名字由 DSH 界面按 id 查词典（照 presetDisplayText），这里一样；自定义预设用它自己的名字。
    preset: id => (BUILTIN_PRESETS.includes(id) ? t(`scard.presetName.${id}`) : context?.presetNames?.[id] ?? choices?.presets.find(item => item.id === id)?.name ?? id),
    model: model => modelLabel(choices?.models.find(item => item.provider === model.provider && item.model === model.model) ?? model),
    modelLabel,
    effort: (model, effort) => {
      const name = choices?.models.find(item => item.provider === model?.provider && item.model === model?.model)?.efforts?.find(item => item.id === effort)?.name ?? effort
      return `${t('scard.effort')} ${name}`
    },
    permission: value => {
      const known = ['read-only', 'workspace-write', FULL_ACCESS].includes(value)
      return known ? t(`scard.permission.${value}`) : choices?.permissions.find(item => item.value === value)?.name ?? value
    },
  }
}

/** 卡片有自己一句话的宿主错误码（scard.error.<码>）。 */
const CARD_ERROR_CODES = ['card-decided', 'busy', 'card-not-found', 'session-unavailable', 'send-failed', 'start-failed', 'record-pending']

/**
 * 宿主回答的错误码换成给人看的一句话，错误码本身不显示：认得的码用 scard.error.<码>，
 * 不认得的用通用的 scard.error.other，没有码（没连上 DSH、回答不是 JSON）用 scard.error.unknown。
 * 读选项失败和卡片动作失败共用。
 * @param {(key: string) => string} t 词典。
 * @param {unknown} code 宿主回答里的 error.code。
 * @returns {string} 原因。
 */
function cardErrorText(t, code) {
  if (typeof code !== 'string') return t('scard.error.unknown')
  return CARD_ERROR_CODES.includes(code) ? t(`scard.error.${code}`) : t('scard.error.other')
}

/**
 * 卡片的动作（宿主的 /act）。
 * @param {object} app 入口准备的上下文。
 * @param {{sessionId: string, cardId: string, verb: 'start' | 'here' | 'dismiss', options?: object, expectedCurrent?: object, text?: string, remember?: 'always-new' | 'always-here'}} body 请求体。
 * @returns {Promise<{reason?: string, changed?: boolean, notSaved?: boolean}>} reason 是没做成时给人看的原因；notSaved 是「总是……」的设置没存上。
 */
async function sessionCardAct(app, body) {
  const t = app.t
  try {
    const response = await fetch('api/dsh-workbench.session-cards.act', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const result = await response.json()
    if (result?.ok) return { notSaved: result.notSaved === true }
    const code = result?.error?.code
    if (code === 'invalid-options') return { reason: t('scard.error.invalid-options', { field: t(`scard.field.${result.error.field ?? 'workspace'}`) }) }
    if (code === 'target-changed') return { reason: t('scard.error.target-changed'), changed: true }
    if (code === 'ask-not-inheritable') {
      const reason = ASK_REASONS.includes(result.error.reason) ? result.error.reason : 'options'
      return { reason: t('ask.error.notInheritable', { reason: t(`ask.reason.${reason}`) }) }
    }
    if (code === 'start-failed' && typeof result.error.worktree === 'string') return { reason: t('scard.error.worktreeLeft', { path: result.error.worktree }) }
    return { reason: cardErrorText(t, code) }
  } catch {
    return { reason: t('scard.error.unknown') }
  }
}

/** 选「完全权限」时的确认（照官方权限选择器的确认框）。 */
function FullAccessConfirm({ app, onCancel, onConfirm }) {
  const t = app.t
  const [acknowledged, setAcknowledged] = useState(false)
  return h(ui.Modal, { open: true, onClose: onCancel, title: t('scard.confirm.title'), closeLabel: t('scard.confirm.cancel'), className: 'dwb-scard-confirm' },
    h('div', { className: 'dwb-scard-confirm-body' },
      h('p', null, t('scard.confirm.description')),
      h(ui.Checkbox, { checked: acknowledged, label: t('scard.confirm.acknowledge'), onChange: () => setAcknowledged(current => !current) }),
      h('div', { className: 'dwb-scard-confirm-btns' },
        h(ui.Button, { variant: 'ghost', className: 'dwb-scard-btn', 'data-tone': 'secondary', onClick: onCancel }, t('scard.confirm.cancel')),
        h(ui.Button, { variant: 'primary', className: 'dwb-scard-btn', disabled: !acknowledged, onClick: onConfirm }, t('scard.confirm.enable')))))
}

/** 展开后的选项。改成完全权限要先确认：交给卡片弹确认框（onFullAccess），确认过的直接改。 */
function SessionCardOptions({ app, context, options, onChange, onFullAccess, acknowledged, disabled }) {
  const t = app.t
  const choices = context.choices
  const names = cardNamesOf(app, context)
  const model = choices.models.find(item => item.provider === options.model?.provider && item.model === options.model?.model)
  const modelId = item => `${item.provider}/${item.model}`
  const clearOption = (value, label, patch) => h('div', { className: 'dwb-select-field' },
    h('span', null, value),
    h(ui.Button, { variant: 'outline', size: 'sm', disabled, onClick: () => onChange(patch) }, t(label)))
  return h('div', { className: 'dwb-scard-opts' },
    h(WorkbenchSelect, {
      label: t('scard.workspace'), value: options.workspaceId, disabled,
      options: choices.workspaces.map(item => ({ id: item.id, label: names.workspace(item.id) })),
      onChange: id => onChange({ workspaceId: id }),
    }),
    choices.worktree ? h('div', { className: 'dwb-select-field' },
      h('span', null, t('scard.worktree')),
      h(ui.SegmentedControl, {
        label: t('scard.worktree'), value: options.worktree ? 'new' : 'none', disabled,
        options: [{ value: 'none', label: t('scard.worktree.none') }, { value: 'new', label: t('scard.worktree.new') }],
        onChange: next => onChange({ worktree: next === 'new' }),
      })) : options.worktree ? clearOption(t('scard.worktree.new'), 'scard.worktree.none', { worktree: false }) : null,
    h(WorkbenchSelect, {
      label: t('scard.preset'), value: options.agentPreset, disabled,
      options: choices.presets.map(item => ({ id: item.id, label: names.preset(item.id) })),
      onChange: id => onChange({ agentPreset: id }),
    }),
    h(WorkbenchSelect, {
      label: t('scard.model'), value: options.model === undefined ? undefined : modelId(options.model), disabled,
      options: choices.models.map(item => ({ id: modelId(item), label: names.modelLabel(item) })),
      onChange: (id) => {
        const next = choices.models.find(item => modelId(item) === id)
        if (next !== undefined) onChange({ model: { provider: next.provider, model: next.model }, reasoningEffort: fitEffort(options.reasoningEffort, next) })
      },
    }),
    (model?.efforts?.length ?? 0) > 0 ? h(WorkbenchSelect, {
      label: t('scard.effort'), value: options.reasoningEffort, disabled,
      options: model.efforts.map(item => ({ id: item.id, label: item.name ?? item.id })),
      onChange: id => onChange({ reasoningEffort: id }),
    }) : model && options.reasoningEffort != null
      ? clearOption(names.effort(options.model, options.reasoningEffort), 'scard.effort.clear', { reasoningEffort: undefined }) : null,
    choices.permissions.length > 0 ? h(WorkbenchSelect, {
      label: t('scard.permission'), value: options.permission, disabled,
      options: choices.permissions.map(item => ({ id: item.value, label: names.permission(item.value) })),
      onChange: (value) => {
        if (value === FULL_ACCESS && options.permission !== FULL_ACCESS && !acknowledged) onFullAccess()
        else onChange({ permission: value })
      },
    }) : options.permission != null
      ? clearOption(names.permission(options.permission), 'scard.permission.clear', { permission: undefined }) : null)
}

/** 一张卡（卡片 A 和卡片 B 都是它，差别见文件开头）。 */
function SessionCard({ app, card, sessionId, latestTurn, useSessionStatus, useSessions, useProjection }) {
  const t = app.t
  const ask = card.kind === 'ask'
  const pending = card.state === 'pending'
  // 键只给最新一轮的待处理卡。
  const offered = pending && card.turn === latestTurn
  const [context, setContext] = useState(undefined)
  const [loadError, setLoadError] = useState(undefined)
  const [readAttempt, setReadAttempt] = useState(0)
  const [edits, setEdits] = useState({})
  const [optionsOpen, setOptionsOpen] = useState(false)
  // 正在做的动作：'start'、'here' 或 'dismiss'；没在做是 undefined。对应的那个按钮转圈。
  const [busy, setBusy] = useState(undefined)
  const idle = busy === undefined
  const [failure, setFailure] = useState(undefined)
  const [note, setNote] = useState(undefined)
  // 上一次点的动作（按钮、Esc、⌘↵ 或菜单里的一项）；失败后「重试」重做它。
  const [last, setLast] = useState(undefined)
  // 完全权限的确认框开着：why 是 'select'（在选项里改成完全权限）或 'start'（点「新建会话」、按 ⌘↵）。
  const [confirming, setConfirming] = useState(undefined)
  // 这张卡已经确认过完全权限（改回别的权限就作废）。
  const [acknowledged, setAcknowledged] = useState(false)
  const live = useRef(true)
  useEffect(() => () => { live.current = false }, [])
  const selection = useProjection?.('modelSelection')?.next
  const inherits = ask && Object.keys(edits).length === 0
  const parentModel = pending && ask ? selection : undefined
  const childStatus = useSessionStatus(map => (card.childId === undefined ? undefined : map.get(card.childId)))
  const child = useSessions?.(list => card.childId === undefined ? undefined : list.byId?.[card.childId])
  useEffect(() => {
    if (card.childId !== undefined) return linksWatchOutcomes(app.ctx.sessions, () => [card])
  }, [app.ctx.sessions, card.childId])
  // 待处理的卡要算默认选项，开始以后的卡要把用到的选项写成名字；其余两种不用读。
  const needsContext = pending || card.state === 'started'
  useEffect(() => {
    if (!needsContext) return undefined
    let reading = true
    if (pending && ask) {
      // 父会话换模型后，不能用上一次的选项或确认继续新建。
      setContext(undefined)
      setConfirming(undefined)
    }
    loadCardContext(app, sessionId, (pending && ask) || readAttempt > 0).then(value => {
      if (reading) { setContext(value); setLoadError(undefined) }
    }, error => {
      if (reading) setLoadError(cardErrorText(app.t, error?.code))
    })
    return () => { reading = false }
  }, [sessionId, needsContext, readAttempt, parentModel?.provider, parentModel?.model, parentModel?.reasoningEffort])
  const defaults = context === undefined ? undefined
    : cardDefaults({ proposed: card.options, current: context.current, lastModel: ask ? undefined : context.lastModel ?? undefined, choices: context.choices })
  const options = defaults === undefined ? undefined : { ...defaults, ...edits }
  const act = async (verb, remember) => {
    setLast({ verb, remember })
    setBusy(verb)
    setFailure(undefined)
    setNote(undefined)
    const result = await sessionCardAct(app, {
      sessionId, cardId: card.id, verb,
      // 沿用设置时只传核对依据，不能把旧摘要当作用户改选的选项。
      ...(verb === 'start' ? (inherits ? { expectedCurrent: context.current } : { options }) : {}),
      ...(verb === 'here' ? { text: t('scard.hereMessage', { title: card.title }) } : {}),
      ...(remember === undefined ? {} : { remember }),
    })
    if (verb === 'start' && result.reason === undefined) {
      cardContexts.delete(sessionId)
      // 新开的会话进了父子记录：关联会话分栏和侧边栏马上更新。
      linksRequestReload()
    }
    if (!live.current) return
    setBusy(undefined)
    if (result.changed) {
      setContext(undefined)
      setReadAttempt(n => n + 1)
    }
    if (result.reason !== undefined) setFailure(result.reason)
    else if (result.notSaved) setNote(t('ask.notSaved'))
  }
  /**
   * 点「新建会话」或按 ⌘↵：要用完全权限而当前会话不是、这张卡又没确认过时，先弹确认。卡片等待时当前会话的
   * 权限可能在官方的权限菜单里改过，所以按重读到的权限判断；读不到就不开始，写明原因。
   */
  const requestStart = async (remember) => {
    if (!idle || options === undefined) return
    setLast({ verb: 'start', remember })
    setBusy('start')
    setFailure(undefined)
    let permission
    try {
      const fresh = await loadCardContext(app, sessionId, true)
      if (!live.current) return
      setContext(fresh)
      setLoadError(undefined)
      if (inherits) {
        if (!sameSessionSettings(context.current, fresh.current)) {
          setFailure(t('scard.error.target-changed'))
          return
        }
      } else {
        // 保留卡片展示过的选择，目录变动不能替用户改选。
        setEdits(options)
      }
      validateStartOptions(options, fresh.choices)
      permission = fresh.current?.permission
    } catch (error) {
      if (error?.code === 'invalid-options') {
        setOptionsOpen(true)
        if (error.field !== 'workspace' && error.field !== 'preset') {
          setFailure(t('scard.error.invalid-options', { field: t(`scard.field.${error.field}`) }))
        }
      } else setFailure(cardErrorText(t, error?.code))
      return
    } finally {
      setBusy(undefined)
    }
    if (!acknowledged && needsFullAccessConfirm(options.permission, permission)) setConfirming({ why: 'start', remember })
    else void act('start', remember)
  }
  const confirmFullAccess = () => {
    const { why, remember } = confirming
    setConfirming(undefined)
    setAcknowledged(true)
    if (why === 'select') setEdits({ ...options, permission: FULL_ACCESS })
    else void act('start', remember)
  }
  const editOptions = (patch) => {
    if (Object.hasOwn(patch, 'permission') && patch.permission !== FULL_ACCESS) setAcknowledged(false)
    setEdits({ ...options, ...patch })
  }
  /** 「不再询问」菜单（卡片 A）。 */
  const pickMenu = (id) => {
    if (id === 'always-new') { void requestStart(id); return }
    if (id === 'always-here') { void act('here', id); return }
    setLast({ verb: 'settings' })
    setFailure(undefined)
    void openWorkbenchSettings(app).then(opened => { if (!opened) setFailure(t('ask.settingsUnavailable')) })
  }
  const retryLast = () => {
    if (last?.verb === 'start') void requestStart(last.remember)
    else if (last?.verb === 'settings') pickMenu('settings')
    else if (last !== undefined) void act(last.verb, last.remember)
  }
  useAskEsc(sessionId, ask && offered, () => { if (idle) void act('here') })
  const escShown = usePageFocus(ask && offered)
  const names = cardNamesOf(app, context, ask)
  const waiting = pending && options === undefined
  const missing = pending && options && unavailableCardTarget(options, context.choices)
  const question = h(ChoiceQuestion, {
    app,
    sessionId,
    stepKey: `card:${card.id}`,
    stepKind: 'card',
    stepOrder: card.order,
    stepOptions: { options, inherits },
    label: card.title,
    layout: 'buttons',
    options: [{ label: t('ask.new') }, { label: t('scard.here') }],
    answer: card.state === 'started' ? 0 : card.state === 'here' ? 1 : ['dismissed', 'withdrawn', 'expired'].includes(card.state) ? null : undefined,
    sending: busy === 'start' ? 0 : busy === 'here' ? 1 : undefined,
    live: pending,
    offer: card.turn === latestTurn,
    disabled: !idle || (waiting && !ask && loadError === undefined),
    disabledOptions: waiting ? [0] : [],
    hints: [undefined, escShown && idle ? escKeys(app.ctx.shortcuts) : undefined],
    afterFirst: h('button', {
      key: 'options', type: 'button', className: 'dwb-ch-btn dwb-scard-toggle', 'aria-expanded': optionsOpen,
      disabled: options === undefined || !idle, onClick: () => setOptionsOpen(!optionsOpen),
    },
    h('span', null, t('scard.options')),
    h(optionsOpen ? ui.IconChevronUpOutlineRegular : ui.IconChevronDownOutlineRegular, { size: 14 })),
    onAnswer: index => { void (index === 0 ? requestStart() : act('here')) },
  })
  const noteLine = note === undefined ? null : h('p', { className: 'dwb-wrapup-note', role: 'status' }, note)
  if (!pending) {
    const started = card.state === 'started'
    const state = started ? startedStateOf(childStatus, card.report, child) : undefined
    const summary = started && context !== undefined && card.started !== undefined ? cardSummaryOf(card.started, names) : ''
    return h(ChoiceCard, {
      label: t('scard.head'), className: 'dwb-scard', testId: 'dwb-session-card', 'data-state': card.state,
      icon: 'IconNewChatOutlineRegular', title: card.title,
      desc: started
        ? h('p', { className: 'dwb-ch-desc' },
          h('span', { className: 'dwb-scard-state', 'data-state': state },
            h('span', { className: 'dwb-scard-dot', 'aria-hidden': true }, h(ui.StateDot, { state: dotOf(state) })),
            t(`scard.state.${state}`)),
          summary === '' ? null : h('span', { className: 'dwb-scard-summary' }, summary))
        : ['dismissed', 'withdrawn', 'expired'].includes(card.state)
          ? h('p', { className: 'dwb-ch-desc dwb-scard-note' }, t(`scard.${card.state}Note`))
          : null,
      trailing: started && card.childId !== undefined
        ? h(ui.Button, { variant: 'ghost', className: 'dwb-wrapup-close', 'aria-label': t('scard.open'), title: t('scard.open'), onClick: () => app.ctx.uiWorkspace.openSession(card.childId) },
          h(ui.IconRightUpOutlineRegular, { size: 16 }))
        : null,
    },
    h('div', { className: 'dwb-ch-body' },
      started && card.reportDelayed === true ? h('p', { className: 'dwb-scard-report', role: 'status' }, t('scard.reportDelayed')) : null,
      started && card.report?.last ? h('p', { className: 'dwb-scard-report' }, t('scard.lastLine', { text: card.report.last })) : null,
      question,
      noteLine))
  }
  return h(ChoiceCard, {
    focus: true, label: t(ask ? 'ask.question' : 'scard.head'), testId: ask ? 'dwb-ask-card' : 'dwb-session-card', 'data-state': 'pending',
    icon: 'IconNewChatOutlineRegular', title: card.title, desc: h(ChoiceDesc, { app, text: card.brief }),
    trailing: ask
      ? h(AskMenu, { app, disabled: !idle, startDisabled: waiting, onPick: pickMenu })
      : h(ui.Button, { variant: 'ghost', className: 'dwb-wrapup-close', 'aria-label': t('scard.close'), disabled: !idle, onClick: () => { void act('dismiss') } },
        h(ui.IconCloseOutlineRegular, { size: 16 })),
  },
  h('div', { className: 'dwb-ch-inset' },
    question,
    options !== undefined
      ? optionsOpen
        ? h(SessionCardOptions, { app, context, options, acknowledged, disabled: !idle, onChange: editOptions, onFullAccess: () => setConfirming({ why: 'select' }) })
        : h('p', { className: 'dwb-scard-summary' }, cardSummaryOf(options, names))
      : ask && loadError === undefined ? null : h('p', { className: 'dwb-scard-summary' }, loadError === undefined ? t('scard.loading') : t('scard.loadFailed', { reason: loadError })),
    loadError !== undefined && options === undefined ? h('button', {
      type: 'button', className: 'dwb-ch-link', disabled: !idle,
      onClick: () => { setLoadError(undefined); setReadAttempt(n => n + 1) },
    }, t('choice.retry')) : null,
    missing && !failure ? h('p', { className: 'dwb-ch-line', 'data-tone': 'error', role: 'alert' },
      t('scard.error.invalid-options', { field: t(`scard.field.${missing}`) })) : null,
    failure === undefined ? null : h(ChoiceFailure, { app, text: ask ? failure : t('scard.failed', { reason: failure }), onRetry: retryLast }),
    noteLine),
  confirming !== undefined ? h(FullAccessConfirm, { app, onCancel: () => setConfirming(undefined), onConfirm: confirmFullAccess }) : null)
}

/**
 * 几项提议里先露出哪一项：第一张还没处理或已经开了会话的；都处理完了是第一张。纯函数。
 * @param {Array<{state: string}>} cards 这一轮的卡，按提议的先后。
 * @returns {object | undefined} 露出的那一张。
 */
export function leadCardOf(cards) {
  return cards.find(card => card.state === 'pending' || card.state === 'started') ?? cards[0]
}

/** 这一轮末尾的卡片：只露出一张，其余收在「另有 N 项新会话提议」后面。 */
function SessionCards(props) {
  const { app, turn, useProjection, sessionId, useSessionStatus, useSessions } = props
  const [open, setOpen] = useState(false)
  const view = useProjection('workbenchSessionCards')
  const number = typeof turn?.turn === 'number' ? turn.turn : undefined
  // 卡片 A 按设置在当前会话处理的不出卡（askCardShown，session-ask.js）。
  const cards = view === undefined || view === null || number === undefined ? [] : view.cards.filter(card => card.turn === number && askCardShown(card))
  if (cards.length === 0) return null
  const rest = cards.length - 1
  const shown = open ? cards : [leadCardOf(cards)]
  return h('div', { className: 'dwb-scards', 'data-turn-card': '', 'data-stack': rest > 0 ? '' : undefined },
    shown.map(card => h(SessionCard, { key: card.id, app, card, sessionId, latestTurn: view.lastTurn, useSessionStatus, useSessions, useProjection })),
    rest > 0
      ? h('button', { key: 'rest', type: 'button', className: 'dwb-scards-rest', 'aria-expanded': open, onClick: () => { setOpen(!open) } },
        h('span', null, open ? app.t('choice.collapse') : app.t('scard.rest', { n: rest })),
        h(open ? ui.IconChevronUpOutlineRegular : ui.IconChevronDownOutlineRegular, { size: 14 }))
      : null)
}

/**
 * 工具行标题的键。DSH 给工具行三个阶段（rc.3 dsh-client-ui-tool 的 ToolCallViewProps）：preparing 参数
 * 还没写完；start 已经发出、在等结果，参数里 ask 为 true 就是卡片 A 正在问；result 只看结果里的卡是不是
 * 卡片 A。被拒、出错，或者选了新建会话却退回出卡（结果是卡片 B 的卡）的，写卡片 B 的「提议新会话」。结果标成
 * 出错的先算出错：包在工具外面的插件可以把成功改成错误、meta 留着成功的样子（rc.3 dsh-tools 的 pipeline.ts）。
 * @param {string} phase 工具行的阶段。
 * @param {{argsRaw?: string, meta?: unknown} | undefined} block 这一阶段的节点。
 * @returns {string} 文字的键。
 */
function sessionCardRowKey(phase, block) {
  if (phase === 'result') return block?.isError !== true && block?.meta?.ok === true && block.meta.card?.kind === 'ask' ? `ask.row.${askRowStateOf(block.meta)}` : 'scard.toolRow'
  if (phase !== 'start') return 'scard.toolRow'
  try {
    return JSON.parse(block?.argsRaw ?? '')?.ask === true ? 'ask.row.asking' : 'scard.toolRow'
  } catch {
    return 'scard.toolRow'
  }
}

/**
 * propose_session 的工具调用行：收成一行，摘要是题目。标题：卡片 B 是「提议新会话」；卡片 A 写
 * 「询问是否另开会话」「已新建会话」「已选择在当前会话处理」。
 */
function SessionCardToolRow(props) {
  const { app, phase, block } = props
  const title = phase === 'preparing' ? undefined : block?.args?.text('title')
  return h(ui.DisclosureRow, {
    icon: h(ui.IconNewChatOutlineRegular, { size: 14 }),
    title: app.t(sessionCardRowKey(phase, block)),
    open: false,
    expandable: false,
    onToggle: () => {},
    collapsedContent: toolRowSummary(title),
  })
}

/**
 * 卡片的样式。外壳、按钮和选项行在 choice.js，「关闭」和「查看会话」沿用收尾卡的 .dwb-wrapup-close（style.js）；
 * 这里管几项提议叠在一起时的外框、状态和摘要，以及展开的选项。
 */
const SESSION_CARDS_CSS = `
.dwb-scards{min-width:0}
.dwb-scards[data-stack]{overflow:hidden;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-card-fill)}
.dwb-scards[data-stack]:has(>.dwb-ch-card[data-focus]){border-color:var(--dsw-alias-border-l4)}
.dwb-scards[data-stack]>.dwb-ch-card{border:0;border-radius:0;background:none}
.dwb-scards[data-stack]>.dwb-ch-card+.dwb-ch-card{border-top:.5px solid var(--dsw-alias-border-l2)}
.dwb-scards-rest{display:flex;align-items:center;gap:4px;width:100%;margin:0;padding:10px 14px;border:0;border-top:.5px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;line-height:18px;text-align:left;cursor:pointer}
.dwb-scards-rest:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dwb-scards-rest:focus-visible{outline:none;box-shadow:inset 0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}
.dwb-scard-state{display:inline-flex;align-items:center;gap:6px;margin-inline-end:8px}
.dwb-scard-dot{display:inline-grid;place-items:center;width:12px;height:12px}
.dwb-scard-dot>*{width:12px;height:12px}
.dwb-scard-summary{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}
.dwb-scard-report{margin:0;padding:4px 10px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.dwb-scard-opts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr));gap:8px 12px;min-width:0}
.dwb-scard-opts .dwb-select-field{grid-template-columns:minmax(0,1fr);align-content:start;gap:4px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dwb-scard-opts .dwb-select-trigger{min-height:30px;padding:0 10px;font-size:12px}
.dwb-scard-btn{max-width:100%}
.dwb-scard-btn[data-tone=secondary]{background:transparent;box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l3)}
.dwb-scard-btn[data-tone=secondary]:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dwb-scard-confirm-body{display:grid;gap:14px;font-size:14px;line-height:22px;color:var(--dsw-alias-label-secondary)}
.dwb-scard-confirm-body>p{margin:0}
.dwb-scard-confirm-btns{display:flex;gap:8px;justify-content:flex-end}
`

/**
 * 挂卡片、工具行和 ⌘↵；返回撤销函数（这一行在插件页里关掉时，入口用它撤掉这些界面）。
 * @param {object} app 入口准备的上下文。
 * @returns {() => void} 撤销函数。
 */
function applySessionCards(app) {
  const { ctx } = app
  const disposers = [
    mountModuleStyle('dsh-workbench-session-cards', SESSION_CARDS_CSS),
    mountNextStepKeys(app),
    mountChoiceStyle(),
    ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register(
      { name: 'conversation.chat.turnTail', id: 'dsh-workbench-session-cards', order: 30 },
      (props) => h(SessionCards, { app, ...props }))),
    ctx.slots.inject('tool.call.toolview', () => ctx.slots.register(
      { name: 'tool.call.toolview', key: 'propose_session' },
      (props) => h(SessionCardToolRow, { app, ...props }))),
    applySessionAsk(app),
    // 关联会话：会话面板分栏、「来自」行、侧边栏标记和缩进，用这一行的父子记录。
    applySessionLinks(app),
  ]
  return () => {
    cardContexts.clear()
    for (const dispose of disposers.reverse()) dispose()
  }
}

defineFeature('session-cards', { inject: [...SESSION_CARDS_INJECT, ...SESSION_LINKS_INJECT], zh: { ...SESSION_CARDS_ZH, ...SESSION_LINKS_ZH }, en: { ...SESSION_CARDS_EN, ...SESSION_LINKS_EN }, mount: applySessionCards })
