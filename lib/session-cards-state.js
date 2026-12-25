/**
 * 新会话卡片的纯函数：propose_session 的参数
 * 校验、一轮三张和不重复的规矩、用户原话的核对、开始时的默认选项、workbenchSessionCards
 * 投影的折叠。不 import 任何 @deepseek-ai 包，`node --test` 直接可跑；网页端也拼进同一份，
 * 默认选项的算法两边一致。
 *
 * 投影从日志还原原生调用和 PTC 子调用（结果的 meta
 * 带着宿主核对、解析过的卡片）、工作台的插件记录 plugin:dsh-workbench/session-card（开始、
 * 在当前会话处理、关闭、撤回、过期）、来源是 workbench-session-report 的回报消息和本会话最近一轮的起止事件。
 */

/** 模型提议新会话的工具。 */
export const PROPOSE_TOOL = 'propose_session'
/** 卡片决定（开始、在当前会话处理、关闭）的插件记录类型。 */
export const CARD_RECORD = 'plugin:dsh-workbench/session-card'
/** 新会话回报父会话时消息的来源种类。 */
export const REPORT_SOURCE = 'workbench-session-report'
/** 题目的长度上限（字符）。 */
export const MAX_TITLE_CHARS = 80
/** 说明的长度上限（字符）：说明就是新会话的第一条消息。 */
export const MAX_BRIEF_CHARS = 4000
/** 每个选项文字的长度上限。 */
export const MAX_OPTION_CHARS = 200
/** 用户原话摘录的长度上限。 */
export const MAX_QUOTE_CHARS = 200
/** 一轮最多几张卡。 */
export const MAX_CARDS_PER_TURN = 3
/** 投影里最多留几张卡。 */
export const MAX_CARDS = 50
/** 这一轮用户的话最多留多少字（核对原话用）。 */
export const MAX_TURN_TEXT = 4000
/** 回报里「最后一句」最多多少字。 */
export const MAX_REPORT_LAST = 300

/** 模型可以在提议时定的选项。 */
const OPTION_KEYS = ['workspace', 'worktree', 'agentPreset', 'model', 'reasoningEffort', 'permission']
/** 卡片的几种状态。 */
const CARD_STATES = ['pending', 'started', 'here', 'dismissed', 'withdrawn', 'expired']
/** 插件记录里的动作。 */
const RECORD_ACTIONS = { start: 'started', here: 'here', dismiss: 'dismissed', withdraw: 'withdrawn', expire: 'expired' }
/** 结束结果能由子会话日志确认，等待类回报只表示当时的交互。 */
export const CARD_TURN_OUTCOMES = ['done', 'error', 'stopped', 'interrupted']
const REPORT_STATES = [...CARD_TURN_OUTCOMES, 'waiting', 'approval', 'plan']

/** 只有正常结束算完成。用户主动停止单列，宿主退出、异常中断和其他未完成的结束原因都算中断。 */
export function cardTurnOutcome(reason) {
  if (reason?.kind === 'completed') return 'done'
  if (reason?.kind === 'error') return 'error'
  if (reason?.kind === 'aborted' && reason.reason?.kind === 'user') return 'stopped'
  return 'interrupted'
}

/** 一个字符串参数的规范化：去空白、不许空、不许超长。 */
function textOf(value, name, max) {
  if (value === undefined || value === null) throw new Error(`propose_session ${name} is required`)
  if (typeof value !== 'string') throw new Error(`propose_session ${name} must be a string`)
  const text = value.trim()
  if (text === '') throw new Error(`propose_session ${name} must not be blank`)
  if (text.length > max) throw new Error(`propose_session ${name} must be at most ${max} characters`)
  return text
}

/** 选项的规范化：只认 OPTION_KEYS；null 当没给。 */
function optionsOf(raw) {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('propose_session options must be an object')
  const options = {}
  for (const [key, value] of Object.entries(raw)) {
    if (!OPTION_KEYS.includes(key)) throw new Error(`propose_session options.${key} is not an option; use ${OPTION_KEYS.join(', ')}`)
    if (value === undefined || value === null) continue
    if (key === 'worktree') {
      if (typeof value !== 'boolean') throw new Error('propose_session options.worktree must be true or false')
      options.worktree = value
    } else {
      options[key] = textOf(value, `options.${key}`, MAX_OPTION_CHARS)
    }
  }
  return options
}

/**
 * 校验并规范化 propose_session 的参数（JSON Schema 之外的约束）。
 * @param {unknown} raw 模型给的参数。
 * @returns {{title: string, brief: string, options: object, userQuote?: string, ask?: true}} 规范化后的参数。
 * @throws {Error} 参数不合法时，消息给模型看。
 */
export function proposalArgsOf(raw) {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('propose_session requires an object')
  if (raw.ask !== undefined && raw.ask !== null && typeof raw.ask !== 'boolean') {
    throw new Error('propose_session ask must be true or false')
  }
  const title = textOf(raw.title, 'title', MAX_TITLE_CHARS)
  const brief = textOf(raw.brief, 'brief', MAX_BRIEF_CHARS)
  if (raw.ask === true) {
    if ((raw.options !== undefined && raw.options !== null) || (raw.userQuote !== undefined && raw.userQuote !== null)) {
      const error = new Error('With ask, leave out options and userQuote: the new session uses this session\'s settings. When the user asked for a separate session in their own words, do not ask; start it with userQuote.')
      error.code = 'ask-args'
      throw error
    }
    return { title, brief, options: {}, ask: true }
  }
  const options = optionsOf(raw.options)
  if (raw.userQuote === undefined || raw.userQuote === null) return { title, brief, options }
  return { title, brief, options, userQuote: textOf(raw.userQuote, 'userQuote', MAX_QUOTE_CHARS) }
}

/** propose_session 的撤回动作只接收卡片题目，按题目键定位当前会话提出的卡片。 */
export function withdrawArgsOf(raw) {
  if (!isRecord(raw)) throw new Error('propose_session withdraw requires an object')
  return { title: textOf(raw.title, 'title', MAX_TITLE_CHARS) }
}

/**
 * 判断「同一件事」用的题目键：全半角、大小写、空白和句末标点不算差别。
 * @param {string} title 题目。
 * @returns {string} 键。
 */
export function titleKey(title) {
  return String(title).normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ')
    .replace(/[\s。.!！?？…]+$/u, '').trim()
}

/**
 * 宿主在出卡前查的规矩：新会话不能提卡；卡片 A 一轮最多问一次；一轮最多三张；同一件事不管上一张怎样了都不再提。
 * @param {{cards: Array<{turn: number, title: string, state: string, kind?: string}>, turn: number, title: string, isChild: boolean, ask?: boolean, accepted?: Array<{turn: number, key: string, ask?: boolean}>}} input
 *   投影里的卡、这一轮的轮次、新卡的题目、调用的会话是不是从卡片开出来的、是不是卡片 A，以及已经放行、日志里还没有的卡。
 * @returns {{ok: true} | {ok: false, code: 'child'|'ask-limit'|'limit'|'duplicate', state?: string}} 结论。
 */
export function checkProposal({ cards, turn, title, isChild, ask = false, accepted = [] }) {
  if (isChild) return { ok: false, code: 'child' }
  if (ask && (cards.some(card => card.turn === turn && card.kind === 'ask') || accepted.some(item => item.turn === turn && item.ask === true))) {
    return { ok: false, code: 'ask-limit' }
  }
  const inTurn = cards.filter(card => card.turn === turn).length + accepted.filter(item => item.turn === turn).length
  if (inTurn >= MAX_CARDS_PER_TURN) return { ok: false, code: 'limit' }
  const key = titleKey(title)
  const same = cards.find(card => titleKey(card.title) === key)
  if (same !== undefined) return { ok: false, code: 'duplicate', state: same.state }
  if (accepted.some(item => item.key === key)) return { ok: false, code: 'duplicate', state: 'pending' }
  return { ok: true }
}

/** 中日文字和全角标点（它们旁边的空白不算差别）。 */
const CJK = '\\u2e80-\\u9fff\\u3000-\\u303f\\uff00-\\uffef'

/** 比较原话用：全半角、大小写统一，空白折成一个空格，中文旁边的空白去掉。 */
function squash(text) {
  return String(text ?? '').normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()
    .replace(new RegExp(` (?=[${CJK}])|(?<=[${CJK}]) `, 'gu'), '')
}

/**
 * 要求另开会话的说法：要有动作，也要有会话。中文是「另开／新开／新建／单独开／再开……（一个）
 * 会话」「开（一）个新的／单独的会话」；英文是 open/start/create… 加 new/separate… session。
 * 只提到「会话」或 session 这个词的不算。
 */
const ASK_FOR_SESSION = [
  /(?:另|新|单独|再|重新)(?:开|建|起)(?:一个|一|个)?(?:新的?|单独的?|独立的?)?会话/gu,
  /开(?:一个|一|个)?(?:新的?|单独的?|独立的?|另一个|另外一个)会话/gu,
  /\b(?:open|start|create|launch|begin|spin up|kick off)\s+(?:up\s+)?(?:(?:a|an|one)\s+)?(?:brand\s+)?(?:new|separate|fresh|different|dedicated|another)\s+session\b/gu,
]
/** 否定、改口、暂缓或征求意见都可能出现在请求前后，按整条消息判断。 */
const REFUSAL = /不(?:要|用|必|需要|想|准|许|该|应该|是|行|开|再|能|会|愿意|打算|考虑|允许)|先不|暂(?:时)?不|无需|没必要|(?<![特识区分级类])别|勿|禁止|算了|改主意|取消|在(?:这里|这儿|当前会话|本会话)|\b(?:(?:do|does|wo|ca|should|would|must|could|did|is|was)n['’]?t|cannot|no|not|never|without|instead of|rather than|unnecessary|nevermind|changed my mind|on second thought|stay here|keep (?:it|this) (?:here|in (?:this|the current) session)|cancel|stop)\b/u
// 要求等待，或用户要自己同意、查看、收到通知后再开始的，一律出卡。看用户有没有把自己放进流程，不逐句列举。
const DEFER = /等[我你待等一下会]|暂缓|暂停|稍后|稍等|晚点|以后再|再说|征得|征求|先(?:问|确认|看看|放)|[让诉问跟向经]我|给我(?:看|过)|我.{0,6}(?:同意|确认|许可|批准|允许|过目|点头)|(?:同意|确认|许可|批准|允许|过目|点头).{0,2}[后再才了]|\b(?:wait|hold (?:on|off)|pause|postpone|delay|later|until|(?:ask|confirm|check) first|(?:ask|tell|show|let|by|with) me|my (?:permission|approval|consent|confirmation|ok|okay|go-ahead|sign-?off|review)|(?:after|once|when|unless|if) i|after (?:confirmation|approval)|(?:get|ask for|need|with|without) (?:permission|approval|consent)|before you|i (?:approve|confirm|agree|ok|okay))\b/u
const QUESTION = /\?|还是|或者|是否|可否|能否|可不可以|合适不合适|好不好|怎么(?:样|看)|如何(?:[。,;!.]|$)|[吗么呢](?:[。,;!.]|$)|你们?(?:觉得|建议|认为|看呢|的意见)|(?:征求|听听)你们?的?(?:意见|建议)|\b(?:or|whether|do you think|what (?:do|would) you|would you recommend|any suggestions|(?:should|shall|could|can|would) (?:we|you|i))\b/u
/** 介绍按钮、说明或假设时，命令的字样只是被提及。 */
const MENTION = /文案|字样|示例|例如|请问|怎么|如何|不确定|假如|假设|如果|说过|写着|我(?:会|打算|准备|自己)|说明(?:里|上|中)?(?:写|说)|\b(?:if|unless|how (?:to|do|can|would)|for example|i(?:['’]ll| will| am going to)|the phrase|instructions? (?:say|says|said)|button (?:labeled|labelled))\b/u
const LABEL_AFTER_ASK = /^\s*(?:这(?:几个字|句话)|(?:是|指的是|作为).{0,32}(?:文案|标签|字样|名称)|(?:is|was)\s+(?:(?:the|a|an)\s+)?(?:label|phrase|text|wording)\b)/u
/** 引号或代码里的文字可能是界面名称、文档或他人原话，改由用户在卡片上确认。 */
const QUOTED_TEXT = /「[^」]*」|『[^』]*』|“[^”]*”|‘[^’]*’|«[^»]*»|"[^"]*"|\x60[^\x60]*\x60|(?<![\p{L}\p{N}])'[^']*'(?![\p{L}\p{N}])/gu

/**
 * 核对本轮唯一一条用户消息。摘录必须包含明确的请求，不能只是提到会话。
 * @param {string} quote 模型摘录的原话。
 * @param {string|string[]} turnText 单条原话或投影保留的用户消息。
 * @returns {boolean} 核对通过。
 */
export function quoteFromUser(quote, turnText) {
  if (Array.isArray(turnText) && turnText.length !== 1) return false
  const text = squash(Array.isArray(turnText) ? turnText[0] : turnText)
  const words = squash(quote)
  if (!words || !text.includes(words)) return false
  // 引文不参与判断，保留原位置以核对摘录的范围。
  const plain = text.replace(QUOTED_TEXT, part => '…'.repeat(part.length))
  if (REFUSAL.test(plain) || DEFER.test(plain) || QUESTION.test(plain)) return false
  for (const pattern of ASK_FOR_SESSION) {
    for (const match of plain.matchAll(pattern)) {
      const index = match.index
      const end = index + match[0].length
      const from = text.lastIndexOf(words, index)
      if (from < 0 || from + words.length < end) continue
      const before = plain.slice(0, index)
      if (MENTION.test(before) || /觉得|建议|考虑|不$/u.test(before)) continue
      if (!LABEL_AFTER_ASK.test(plain.slice(end))) return true
    }
  }
  return false
}

/** 三种权限从低到高。 */
const PERMISSION_ORDER = ['read-only', 'workspace-write', 'danger-full-access']

/**
 * 权限的高低：仅可查看 < 工作区内修改 < 完全权限；custom、取不到的按仅可查看算。
 * @param {string | undefined} permission 权限的取值。
 * @returns {number} 越大越高。
 */
export function permissionRank(permission) {
  return Math.max(0, PERMISSION_ORDER.indexOf(permission))
}

/**
 * 不出卡、直接开会话还要满足的：工作区和当前会话相同，权限不高于当前会话（按当前会话实际的
 * 权限比，custom 或取不到的按仅可查看算）。模型、Agent 预设、推理等级、工作树不限。
 * @param {{workspaceId?: string, permission?: string}} chosen 要用的选项（cardDefaults 加核对以后）。
 * @param {{workspaceId?: string, permission?: string}} current 当前会话的选项（currentOf，不带回退）。
 * @param {(permission: string) => {sandbox: string, approval: string}} [resolvePermission] 宿主目录中的实际沙箱和审批规则。
 * @returns {'workspace' | 'permission' | undefined} 不能直接开的原因；能开是 undefined。
 */
export function directStartBlock(chosen, current, resolvePermission) {
  if (current.workspaceId === undefined || chosen.workspaceId !== current.workspaceId) return 'workspace'
  // 未知的父权限按只读比较；未知的目标（包括没有可设置的权限）必须留给用户确认。
  if (!PERMISSION_ORDER.includes(chosen.permission)) return 'permission'
  if (permissionRank(chosen.permission) > permissionRank(current.permission)) return 'permission'
  if (resolvePermission !== undefined) {
    try {
      const target = resolvePermission(chosen.permission)
      const source = PERMISSION_ORDER.includes(current.permission) ? resolvePermission(current.permission) : undefined
      if (!PERMISSION_ORDER.includes(target?.sandbox) || !['ask', 'never'].includes(target.approval)) return 'permission'
      const targetRank = permissionRank(target.sandbox)
      const sourceRank = permissionRank(source?.sandbox)
      if (targetRank > sourceRank) return 'permission'
      // rc.3 的 never 自动拒绝每个审批请求。改成 ask 以后原先被拒的请求可能获批。
      // 从官方完全权限降到真正的受限模式是约定的降级，其余交叉变化留给用户确认。
      if (target.approval === 'ask' && source?.approval !== 'ask') {
        const fromFullAccess = current.permission === 'danger-full-access' && source?.sandbox === 'danger-full-access' && source.approval === 'never'
        if (!fromFullAccess || chosen.permission !== target.sandbox || targetRank >= sourceRank) return 'permission'
      }
    } catch {
      return 'permission'
    }
  }
  return undefined
}

/**
 * 模型给的推理等级在这个模型上不能用时换成模型的默认等级；模型没有推理等级就不带。
 * @param {string | undefined} effort 想用的推理等级。
 * @param {{efforts?: Array<{id: string}>, defaultEffort?: string} | undefined} info 模型目录里的这一项；不知道是哪个模型时 undefined。
 * @returns {string | undefined} 能用的推理等级。
 */
export function fitEffort(effort, info) {
  if (info === undefined) return effort
  const efforts = (info.efforts ?? []).map(item => item.id)
  if (efforts.length === 0) return undefined
  return effort !== undefined && efforts.includes(effort) ? effort : info.defaultEffort ?? efforts[0]
}

/** 当前会话的权限是 custom、取不到或不在可选里时，依次换成这几种（绝不换成完全权限）。 */
const FALLBACK_PERMISSIONS = ['workspace-write', 'read-only']
/** 当前会话的 Agent 预设不在可选里时先换成它（标准模式），没有就换成第一项。 */
const FALLBACK_PRESET = 'standard'

/**
 * 开始时用的选项：模型在提议时定了的照它的（用户在对话里说过的，模型照用户说的定）；
 * 模型没定模型时，第一次用当前会话的模型，以后用上一次选的模型（它已不在模型目录里时用当前会话的）；
 * 其余没定的和当前会话一样。
 * 工作树默认不用。给了 choices 时，当前会话的权限（custom、取不到）、Agent 预设、工作区不在可选
 * 里的，换成可选的一项。提议明确指定的工作区和预设失效时保留原值。权限换成工作区内修改，没有就仅可查看，绝不换成
 * 完全权限；预设换成标准模式，没有就第一项；工作区换成当前会话所在的那个，没有就第一项。
 * @param {{proposed?: object, current?: object, lastModel?: {provider: string, model: string}, models?: Array<object>, choices?: object}} input
 *   模型定的选项（已解析成标准值）、当前会话的选项、上一次选的模型、模型目录（默认取 choices.models）、宿主现在能选的。
 * @returns {{workspaceId?: string, worktree: boolean, agentPreset?: string, model?: {provider: string, model: string}, reasoningEffort?: string, permission?: string}} 选项。
 */
export function cardDefaults({ proposed = {}, current = {}, lastModel, models = undefined, choices = undefined }) {
  const catalog = models ?? choices?.models ?? []
  /** 模型目录里的这一项；不在目录里（比如已被移除）是 undefined。 */
  const infoOf = model => model === undefined ? undefined : catalog.find(item => item.provider === model.provider && item.model === model.model)
  const model = proposed.model ?? (infoOf(lastModel) !== undefined ? lastModel : current.model)
  const info = infoOf(model)
  let workspaceId = proposed.workspaceId ?? current.workspaceId
  let agentPreset = proposed.agentPreset ?? current.agentPreset
  let permission = proposed.permission ?? current.permission
  if (choices !== undefined) {
    /** 依次取第一个可选的。 */
    const pick = (allowed, ...candidates) => candidates.find(value => value !== undefined && allowed.includes(value))
    const workspaces = choices.workspaces.map(item => item.id)
    workspaceId = proposed.workspaceId ?? pick(workspaces, current.workspaceId) ?? workspaces[0]
    const presets = choices.presets.map(item => item.id)
    agentPreset = proposed.agentPreset ?? pick(presets, current.agentPreset, FALLBACK_PRESET) ?? presets[0]
    const permissions = choices.permissions.map(item => item.value)
    permission = permissions.length === 0 ? undefined : pick(permissions, proposed.permission, current.permission, ...FALLBACK_PERMISSIONS)
  }
  return {
    workspaceId,
    worktree: proposed.worktree ?? false,
    agentPreset,
    model,
    reasoningEffort: fitEffort(proposed.reasoningEffort ?? current.reasoningEffort, info),
    permission,
  }
}

/** 询问卡沿用设置时，摘要与实际发送目标必须一致。同名模型还要核对提供商。 */
export function sameSessionSettings(left, right) {
  return left?.workspaceId === right?.workspaceId && left?.agentPreset === right?.agentPreset
    && left?.model?.provider === right?.model?.provider && left?.model?.model === right?.model?.model
    && left?.reasoningEffort === right?.reasoningEffort && left?.permission === right?.permission
}

/** 比较名字用：全半角、大小写、首尾空白不算差别。 */
function foldName(text) {
  return String(text ?? '').normalize('NFKC').trim().toLowerCase()
}

/** 路径比较用：再去掉末尾的斜杠。 */
function foldPath(text) {
  return foldName(text).replace(/[\\/]+$/u, '')
}

/** 路径的最后一段。 */
function lastSegment(path) {
  return foldPath(path).split(/[\\/]/u).at(-1) ?? ''
}

/** 三种权限的官方叫法（DSH 权限选择器的中英文），模型照界面上的叫法说也认得。 */
const PERMISSION_LABELS = {
  'read-only': ['仅可查看', 'read only'],
  'workspace-write': ['工作区内修改', 'workspace write'],
  'danger-full-access': ['完全权限', 'full access'],
}

/** 认不出时给模型的话：哪个选项、给了什么、能选什么。 */
function unknownOption(name, value, allowed) {
  return new Error(`propose_session options.${name} "${value}" is not available; choose one of: ${allowed.join(', ')}`)
}

/**
 * 把模型在提议时给的选项解析成 DSH 用的标准值：工作区认 id、名字、路径和路径末段，预设认
 * id 和名字，模型认「提供方/模型」、模型 id 和显示名，推理等级认 id 和名字，权限认取值、名字
 * 和界面上的叫法。认不出就报错并列出能选的，模型据此改。
 * @param {object} options proposalArgsOf 规范化后的 options。
 * @param {{workspaces: Array<{id: string, title?: string, path?: string}>, presets: Array<{id: string, name?: string}>, models: Array<object>, permissions: Array<{value: string, name?: string}>, worktree: boolean}} choices 宿主现在能选的。
 * @returns {{workspaceId?: string, worktree?: boolean, agentPreset?: string, model?: {provider: string, model: string}, reasoningEffort?: string, permission?: string}} 标准值。
 * @throws {Error} 有认不出的选项时。
 */
export function resolveProposedOptions(options, choices) {
  const resolved = {}
  if (options.workspace !== undefined) {
    const want = foldPath(options.workspace)
    let hits = []
    for (const matches of [
      item => foldName(item.id) === want,
      item => item.path !== undefined && foldPath(item.path) === want,
      item => foldName(item.title) === want,
      item => item.path !== undefined && lastSegment(item.path) === want,
    ]) {
      hits = choices.workspaces.filter(matches)
      if (hits.length) break
    }
    if (hits.length !== 1) throw unknownOption('workspace', options.workspace, choices.workspaces.map(item => hits.length ? item.id : item.title || item.path || item.id))
    const [hit] = hits
    resolved.workspaceId = hit.id
  }
  if (options.worktree !== undefined) {
    if (options.worktree && !choices.worktree) throw new Error('propose_session options.worktree is not available: this DSH has no worktree support (the official change requests and worktrees bundle)')
    resolved.worktree = options.worktree
  }
  if (options.agentPreset !== undefined) {
    const want = foldName(options.agentPreset)
    const hit = choices.presets.find(item => foldName(item.id) === want || foldName(item.name) === want)
    if (hit === undefined) throw unknownOption('agentPreset', options.agentPreset, choices.presets.map(item => item.id))
    resolved.agentPreset = hit.id
  }
  let modelInfo
  if (options.model !== undefined) {
    const want = foldName(options.model)
    const fullName = item => `${item.provider}/${item.model}`
    let hits = choices.models.filter(item => foldName(fullName(item)) === want)
    if (!hits.length) hits = choices.models.filter(item => foldName(item.model) === want)
    if (!hits.length) hits = choices.models.filter(item => foldName(item.name) === want)
    if (hits.length !== 1) throw unknownOption('model', options.model, (hits.length ? hits : choices.models).map(fullName))
    modelInfo = hits[0]
    resolved.model = { provider: modelInfo.provider, model: modelInfo.model }
  }
  if (options.reasoningEffort !== undefined) {
    const efforts = modelInfo !== undefined ? modelInfo.efforts ?? []
      : [...new Map(choices.models.flatMap(item => item.efforts ?? []).map(item => [item.id, item])).values()]
    const want = foldName(options.reasoningEffort)
    const hit = efforts.find(item => foldName(item.id) === want || foldName(item.name) === want)
    if (hit === undefined) throw unknownOption('reasoningEffort', options.reasoningEffort, efforts.map(item => item.id))
    resolved.reasoningEffort = hit.id
  }
  if (options.permission !== undefined) {
    const want = foldName(options.permission)
    const hit = choices.permissions.find(item => foldName(item.value) === want || foldName(item.name) === want
      || (PERMISSION_LABELS[item.value] ?? []).some(label => foldName(label) === want))
    if (hit === undefined) throw unknownOption('permission', options.permission, choices.permissions.map(item => item.value))
    resolved.permission = hit.value
  }
  return resolved
}

export function unavailableCardTarget(options, choices) {
  if (!choices.workspaces.some(item => item.id === options.workspaceId)) return 'workspace'
  if (!choices.presets.some(item => item.id === options.agentPreset)) return 'preset'
}

/** 开始时选项不对：带着是哪一项，网页按它报错。 */
function invalidStart(field) {
  const error = new Error(`invalid ${field}`)
  error.code = 'invalid-options'
  error.field = field
  return error
}

/**
 * 开始时核对网页送来的选项：都还在、互相配得上（推理等级是这个模型有的；没有推理等级的模型不带）。
 * @param {unknown} options 网页送来的选项。
 * @param {object} choices 宿主现在能选的（同 resolveProposedOptions）。
 * @returns {{workspaceId: string, worktree: boolean, agentPreset: string, model: {provider: string, model: string}, reasoningEffort?: string, permission?: string}} 核对过的选项。
 * @throws {Error} 有一项不对时，error.field 说是哪一项。
 */
export function validateStartOptions(options, choices) {
  if (!isRecord(options)) throw invalidStart('options')
  const { workspaceId, worktree, agentPreset, model, reasoningEffort, permission } = options
  const missing = unavailableCardTarget(options, choices)
  if (missing) throw invalidStart(missing)
  if (typeof worktree !== 'boolean' || (worktree && !choices.worktree)) throw invalidStart('worktree')
  const info = isRecord(model) ? choices.models.find(item => item.provider === model.provider && item.model === model.model) : undefined
  if (info === undefined) throw invalidStart('model')
  const efforts = (info.efforts ?? []).map(item => item.id)
  if (efforts.length === 0 ? reasoningEffort !== undefined && reasoningEffort !== null : !efforts.includes(reasoningEffort)) throw invalidStart('effort')
  if (choices.permissions.length > 0 ? !choices.permissions.some(item => item.value === permission) : permission !== undefined && permission !== null) throw invalidStart('permission')
  return {
    workspaceId, worktree, agentPreset, model: { provider: info.provider, model: info.model },
    reasoningEffort: efforts.length === 0 ? undefined : reasoningEffort,
    permission: choices.permissions.length === 0 ? undefined : permission,
  }
}

/** 投影的空状态。turnText 是这一轮用户发的话（核对原话用，不发给网页）。 */
export function cardsInit() {
  return { lastTurn: 0, turnOutcome: null, turnText: [], turnSource: null, calls: {}, cards: [] }
}

/** 先排除引用和缩进代码再截长，避免丢掉行首标记后把它们当成用户原话。 */
function unquotedUserText(content) {
  if (!Array.isArray(content)) return ''
  const text = content.filter(block => block?.type === 'text').map(block => block.text).join('\n')
  return text.split(/\r\n?|\n/u).filter(line => {
    // 只用归一化后的行判断，保留正文原样。全角 ＞ 会转成 >，其他相似符号（如 ›）不处理。
    const normalized = line.normalize('NFKC')
    return !/^(?: {4}| *\t)/u.test(normalized) && !normalized.trimStart().startsWith('>')
  }).join('\n')
}

/** 普通对象（不是数组、不是 null）。 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 卡片 A 在 meta 和投影里带的 ask 记录校验。 */
function isAskRecord(value) {
  if (!isRecord(value) || (value.choice !== 'new' && value.choice !== 'here')) return false
  // 按设置自动处理、记住这次的选择、使用自填文字是三种互斥的出处。
  const { choice, auto, remember, custom } = value
  if (auto !== undefined) {
    return remember === undefined && custom === undefined && (auto === 'setting' || (auto === 'no-answer' && choice === 'here'))
  }
  if (remember !== undefined) return custom === undefined && remember === (choice === 'new' ? 'always-new' : 'always-here')
  return custom === undefined || (choice === 'here' && typeof custom === 'string')
}

/** 卡片 A 选择另开时，日志和检查点都要记下实际子会话和启动选项。 */
function hasAskStart(childId, options) {
  return typeof childId === 'string' && childId.trim() !== '' && isRecord(options)
}

/** 从 meta.card.ask 复制干净的字段；形状不对返回 undefined。 */
function askMetaOf(value) {
  if (!isAskRecord(value)) return undefined
  return {
    choice: value.choice,
    ...(value.auto === undefined ? {} : { auto: value.auto }),
    ...(value.remember === undefined ? {} : { remember: value.remember }),
    ...(value.custom === undefined ? {} : { custom: value.custom }),
  }
}

/** 结果 meta 里的卡片；形状不对就当没有。 */
function cardOfMeta(meta) {
  const card = isRecord(meta) && meta.ok === true ? meta.card : undefined
  if (!isRecord(card) || typeof card.title !== 'string' || typeof card.brief !== 'string') return undefined
  const options = isRecord(card.options) ? card.options : {}
  const started = isRecord(card.started) && typeof card.started.childId === 'string' ? card.started : undefined
  const createdAt = Number.isFinite(card.createdAt) ? card.createdAt : undefined
  if (card.kind === undefined) return card.ask === undefined ? { title: card.title, brief: card.brief, options, started, ...(createdAt === undefined ? {} : { createdAt }) } : undefined
  if (card.kind !== 'ask') return undefined
  if (card.ask === undefined) return card.started === undefined ? { title: card.title, brief: card.brief, options, kind: 'ask', ...(createdAt === undefined ? {} : { createdAt }) } : undefined
  const ask = askMetaOf(card.ask)
  if (ask === undefined) return undefined
  if (ask.choice === 'new' ? !hasAskStart(started?.childId, started?.options) : card.started !== undefined) return undefined
  return { title: card.title, brief: card.brief, options, kind: 'ask', ask, started, ...(createdAt === undefined ? {} : { createdAt }) }
}

/**
 * workbenchSessionCards 投影的折叠。认不出的事件、形状不对的记录都跳过（抛错会让这个
 * 会话以后每次读都失败）。
 * @param {object} state 当前状态。
 * @param {{type: string, data: any, ignorable?: boolean}} event 会话事件。
 * @returns {object} 新状态。
 */
export function cardsFold(state, event) {
  const data = event.data
  switch (event.type) {
    case 'turn/start':
      return typeof data?.turn === 'number' ? { ...state, lastTurn: data.turn, turnOutcome: 'open', turnText: [], turnSource: null } : state
    case 'turn/end':
      return data?.turn === state.lastTurn ? { ...state, turnOutcome: cardTurnOutcome(data.reason) } : state
    case 'user/message': {
      const source = data?.source
      const turnSource = state.turnSource === null
        ? (source?.kind === 'user' ? 'user' : 'automatic')
        : state.turnSource
      if (source?.kind === 'user') {
        // 本轮已有用户消息或由自动事件发起时，不再保留可供直接新建的原话。
        const text = state.turnSource === null && !state.turnText.length ? unquotedUserText(data.content) : ''
        return { ...state, turnSource, turnText: [text.length > MAX_TURN_TEXT ? '' : text] }
      }
      if (source?.kind !== REPORT_SOURCE) return { ...state, turnSource }
      const reports = Array.isArray(source.reports) ? source.reports : [source]
      const cards = state.cards.slice()
      for (const report of reports) {
        if (!isRecord(report) || !REPORT_STATES.includes(report.state) || typeof report.cardId !== 'string') continue
        const at = cards.findIndex(card => card.id === report.cardId)
        if (at < 0) continue
        const last = typeof report.last === 'string' ? report.last.slice(0, MAX_REPORT_LAST) : ''
        cards[at] = { ...cards[at], report: { state: report.state, last } }
        delete cards[at].reportDelayed
      }
      return { ...state, turnSource, cards }
    }
    case 'tool/call':
      if (data?.name !== PROPOSE_TOOL || typeof data.callId !== 'string') return state
      return { ...state, calls: { ...state.calls, [data.callId]: { turn: data.turn } } }
    case 'tool/ptc-dispatch':
    case 'tool/result': {
      // PTC 结果自己带工具名和子调用号，在所属轮次内提交。只还原元数据，不执行动作。
      const ptc = event.type === 'tool/ptc-dispatch'
      const message = ptc ? data : data?.message
      const callId = ptc ? data?.subCallId : message?.toolCallId ?? message?.source?.callId
      if (typeof callId !== 'string' || (ptc ? data.name !== PROPOSE_TOOL : !Object.hasOwn(state.calls, callId))) return state
      const turn = ptc ? state.lastTurn : state.calls[callId].turn
      const calls = ptc ? state.calls : { ...state.calls }
      if (!ptc) delete calls[callId]
      const meta = message.isError || data.error !== undefined ? undefined : cardOfMeta(data.meta)
      if (meta === undefined) return ptc ? state : { ...state, calls }
      const order = state.cards.filter(card => card.turn === turn).length
      const isAsk = meta.kind === 'ask'
      const card = {
        id: callId, turn, order, title: meta.title, brief: meta.brief, options: meta.options,
        ...(Number.isFinite(meta.createdAt) ? { createdAt: meta.createdAt } : Number.isFinite(event.time) ? { createdAt: event.time } : {}),
        ...(isAsk ? { kind: 'ask' } : {}),
        ...(meta.ask === undefined ? {} : { ask: meta.ask }),
        state: meta.started !== undefined ? 'started' : meta.ask !== undefined ? 'here' : 'pending',
        ...(meta.started === undefined ? {} : { childId: meta.started.childId, started: isRecord(meta.started.options) ? meta.started.options : {} }),
      }
      const cards = [...state.cards, card]
      if (cards.length > MAX_CARDS) cards.splice(0, cards.length - MAX_CARDS)
      return { ...state, calls, cards }
    }
    default: {
      if (event.type !== CARD_RECORD || event.ignorable !== true || !isRecord(data)) return state
      const at = state.cards.findIndex(card => card.id === data.cardId)
      if (at < 0) return state
      const target = state.cards[at]
      if (data.action === 'report-delayed' && target.state === 'started' && target.childId === data.childId) {
        const cards = state.cards.slice()
        cards[at] = { ...target, reportDelayed: true }
        return { ...state, cards }
      }
      if (target.state !== 'pending') return state
      if (target.kind === 'ask' && data.action !== 'withdraw' && data.action !== 'expire') {
        if (data.action === 'start') {
          if (!hasAskStart(data.childId, data.options)) return state
          if (data.remember !== undefined && data.remember !== 'always-new') return state
          const ask = data.remember === 'always-new' ? { choice: 'new', remember: 'always-new' } : { choice: 'new' }
          const cards = state.cards.slice()
          cards[at] = { ...target, state: 'started', childId: data.childId, started: data.options, ask }
          return { ...state, cards }
        }
        if (data.action !== 'here' || (data.remember !== undefined && data.remember !== 'always-here')) return state
        const ask = data.remember === 'always-here' ? { choice: 'here', remember: 'always-here' } : { choice: 'here' }
        const cards = state.cards.slice()
        cards[at] = { ...target, state: 'here', ask }
        return { ...state, cards }
      }
      // 只认 RECORD_ACTIONS 自己的键：toString 这类原型上的名字、['dismiss'] 这类数组都不算。
      const next = typeof data.action === 'string' && Object.hasOwn(RECORD_ACTIONS, data.action) ? RECORD_ACTIONS[data.action] : undefined
      if (next === undefined || (next === 'started' && typeof data.childId !== 'string')) return state
      const cards = state.cards.slice()
      cards[at] = next === 'started'
        ? { ...target, state: next, childId: data.childId, started: isRecord(data.options) ? data.options : {} }
        : { ...target, state: next }
      return { ...state, cards }
    }
  }
}

const DAY_MS = 24 * 60 * 60 * 1000

/** 取出已经超过保留天数的待处理卡；没有创建时间的旧卡不猜过期。 */
export function expiredCardIds(state, { now = Date.now(), expiryDays } = {}) {
  if (!Number.isFinite(now) || !Number.isFinite(expiryDays) || expiryDays <= 0) return []
  const cutoff = now - expiryDays * DAY_MS
  return state.cards.filter(card => card.state === 'pending' && Number.isFinite(card.createdAt) && card.createdAt <= cutoff).map(card => card.id)
}

/** 网页只收轮次、结束结果和卡片。本轮用户的话和故障详情留在宿主。 */
export function cardsViewOf(state, options = {}) {
  const expired = new Set(expiredCardIds(state, options))
  const cards = expired.size === 0 ? state.cards : state.cards.map(card => expired.has(card.id) ? { ...card, state: 'expired' } : card)
  return { lastTurn: state.lastTurn, turnOutcome: state.turnOutcome ?? null, cards }
}

/** 旧记录里没有本轮结果时保留未知状态。 */
function parseTurnOutcome(value) {
  if (value == null) return null
  if (value === 'open' || CARD_TURN_OUTCOMES.includes(value)) return value
  throw new Error('workbenchSessionCards turn outcome is malformed')
}

/** 校验一张卡的形状。 */
function parseCard(card) {
  if (!isRecord(card) || typeof card.id !== 'string' || !Number.isInteger(card.turn) || !Number.isInteger(card.order)
    || typeof card.title !== 'string' || typeof card.brief !== 'string' || !isRecord(card.options) || !CARD_STATES.includes(card.state)) {
    throw new Error('workbenchSessionCards card is malformed')
  }
  if (card.createdAt !== undefined && !Number.isFinite(card.createdAt)) throw new Error('workbenchSessionCards card is malformed')
  if (card.kind === undefined && card.ask === undefined) return card
  if (card.kind === 'ask') {
    if (card.state === 'pending' && card.ask === undefined && card.childId === undefined && card.started === undefined) return card
    if (['withdrawn', 'expired'].includes(card.state) && card.ask === undefined && card.childId === undefined && card.started === undefined) return card
    if (isAskRecord(card.ask)) {
      if (card.ask.choice === 'new' && card.state === 'started' && hasAskStart(card.childId, card.started)) return card
      if (card.ask.choice === 'here' && card.state === 'here' && card.childId === undefined && card.started === undefined) return card
    }
  }
  throw new Error('workbenchSessionCards card is malformed')
}

/**
 * 校验持久化的投影状态（检查点文件里的 JSON 是文件边界）。
 * @param {unknown} value 存档里的值。
 * @returns {object} 状态。
 * @throws {Error} 形状不对时（检查点作废，从空状态重放）。
 */
export function parseCardsState(value) {
  if (!isRecord(value) || !Number.isInteger(value.lastTurn)
    || (typeof value.turnText !== 'string' && !(Array.isArray(value.turnText) && value.turnText.every(text => typeof text === 'string')))
    || (value.turnSource !== undefined && value.turnSource !== null && value.turnSource !== 'user' && value.turnSource !== 'automatic')
    || !isRecord(value.calls) || !Array.isArray(value.cards)) {
    throw new Error('workbenchSessionCards state is malformed')
  }
  return {
    lastTurn: value.lastTurn, turnOutcome: parseTurnOutcome(value.turnOutcome), turnSource: value.turnSource ?? null,
    // 旧检查点把多条消息拼在一起，无法确认边界，保留卡片供用户决定。
    turnText: Array.isArray(value.turnText) ? value.turnText : [],
    calls: value.calls, cards: value.cards.map(parseCard),
  }
}

/**
 * 校验发给网页的视图。
 * @param {unknown} value 视图。
 * @returns {{lastTurn: number, turnOutcome: string | null, cards: Array<object>}} 视图。
 */
export function parseCardsView(value) {
  if (!isRecord(value) || !Number.isInteger(value.lastTurn) || !Array.isArray(value.cards)) throw new Error('workbenchSessionCards view is malformed')
  return { lastTurn: value.lastTurn, turnOutcome: parseTurnOutcome(value.turnOutcome), cards: value.cards.map(parseCard) }
}

/** 「模型提议另开会话时」这项设置的三个值：询问（默认）、总是新建会话、总是在当前会话处理。 */
export const OWN_SESSION_MODES = ['ask', 'always-new', 'always-here']

/** 默认设置：每次询问。 */
export function defaultOwnSessionPrefs() {
  return { ownSession: 'ask' }
}

/**
 * 校验这项设置：存档文件和网页送来的值都要过这一道。
 * @param {unknown} value 读到的值。
 * @returns {{ownSession: 'ask' | 'always-new' | 'always-here'}} 设置。
 * @throws {Error} ownSession 不是这三个值之一时。
 */
export function ownSessionPrefsOf(value) {
  if (!isRecord(value) || !OWN_SESSION_MODES.includes(value.ownSession)) {
    throw new Error(`ownSession must be one of ${OWN_SESSION_MODES.join(', ')}`)
  }
  return { ownSession: value.ownSession }
}
