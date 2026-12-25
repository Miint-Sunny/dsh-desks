/**
 * 审批卡的纯函数：认读宿主 approval-rules.card 的返回、算范围文字和说明行、判断按键、拼登记意图的请求体，
 * 以及“审批规则”页里会话内允许的排序和不能转存的原因。字段认不出就返回 null，调用方保留逐次应答。
 * 顶层名字都带 approval 前缀：客户端各模块拼进同一个作用域。
 */

const APPROVAL_FILE_OPERATIONS = new Set(['read', 'write', 'add', 'edit', 'delete', 'move'])
const APPROVAL_GUARD_KINDS = new Set(['dsh-data', 'workspace-root', 'unverified', 'protected'])
const APPROVAL_LEVELS = new Set(['off', 'brief', 'detailed'])

const approvalIsText = value => typeof value === 'string'
const approvalIsTextOrNull = value => value === null || typeof value === 'string'
const approvalIsCount = value => Number.isSafeInteger(value) && value >= 0
const approvalIsObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)

/** 官方的语言字典（`{ en, zh, … }`，值都是字符串，至少有 en）。 */
function approvalIsLocalized(value) {
  return approvalIsObject(value) && approvalIsText(value.en) && Object.values(value).every(approvalIsText)
}

/**
 * 会话内允许的范围（宿主 Scope.target）。
 * @param {unknown} target 宿主给的 target。
 * @returns {boolean} 三种形状之一且字段齐全。
 */
export function approvalTargetKnown(target) {
  if (!approvalIsObject(target)) return false
  if (target.kind === 'subcommand') {
    return Array.isArray(target.prefix) && target.prefix.length > 0 && target.prefix.every(part => approvalIsText(part) && part !== '') &&
      (target.safeArgs === undefined || (Array.isArray(target.safeArgs) &&
        target.safeArgs.every(approvalIsText) && new Set(target.safeArgs).size === target.safeArgs.length))
  }
  if (target.kind === 'exact') return approvalIsText(target.command) && target.command !== ''
  if (target.kind === 'files') {
    return Array.isArray(target.paths) && target.paths.length > 0 && target.paths.every(approvalIsText) &&
      Array.isArray(target.operations) && target.operations.length === target.paths.length
  }
  return false
}

function approvalFileKnown(file) {
  return approvalIsObject(file) && approvalIsText(file.path) && APPROVAL_FILE_OPERATIONS.has(file.operation) &&
    (file.added === null || approvalIsCount(file.added)) && (file.removed === null || approvalIsCount(file.removed)) &&
    (file.perMatch === undefined || typeof file.perMatch === 'boolean')
}

function approvalExplanationKnown(value) {
  if (value === null) return true
  if (!approvalIsObject(value) || !approvalIsTextOrNull(value.description) || !approvalIsTextOrNull(value.reason)) return false
  return ['changes', 'undo', 'ifRejected'].every(key => value[key] === undefined || approvalIsText(value[key]))
}

/**
 * 认读 GET approval-rules.card 的返回。只认宿主接口清单里的字段；多出的字段不看，缺的或类型不对就整张不认。
 * @param {unknown} data 响应体。
 * @param {{ sessionId: string, callId: string }} ids 这张卡所属的会话和调用；宿主回的编号对不上也不认。
 * @returns {object | null} 原样的卡片数据；认不出时 null。
 */
export function approvalCardOf(data, ids) {
  if (!approvalIsObject(data)) return null
  if (data.sessionId !== ids.sessionId || data.callId !== ids.callId) return null
  if (!approvalIsText(data.approvalId) || data.approvalId === '' || !approvalIsText(data.toolName)) return null
  if (!approvalIsCount(data.otherPending) || !Number.isSafeInteger(data.maxNoteChars) || data.maxNoteChars <= 0) return null
  if (!(data.title === null || approvalIsText(data.title) || approvalIsLocalized(data.title))) return null
  if (!approvalIsTextOrNull(data.command) || !Array.isArray(data.files) || !data.files.every(approvalFileKnown)) return null
  if (data.workdir !== undefined && !approvalIsTextOrNull(data.workdir)) return null
  if (data.resolvedWorkdir !== undefined && !approvalIsTextOrNull(data.resolvedWorkdir)) return null
  if (!(data.guard === null || (approvalIsObject(data.guard) && APPROVAL_GUARD_KINDS.has(data.guard.kind)))) return null
  if (!APPROVAL_LEVELS.has(data.level)) return null
  if (typeof data.intentRegistered !== 'boolean' || !approvalIsCount(data.intentSeq)) return null
  if (!approvalExplanationKnown(data.explanation)) return null
  const allow = data.sessionAllow
  if (!approvalIsObject(allow) || typeof allow.eligible !== 'boolean' || !approvalIsTextOrNull(allow.reason)) return null
  if (allow.eligible && !(approvalIsObject(allow.scope) && approvalTargetKnown(allow.scope.target))) return null
  if (allow.scope?.cwd !== undefined && !approvalIsText(allow.scope.cwd)) return null
  return data
}

/**
 * 路径的最后一段，用于范围文字里的文件名。
 * @param {string} path 路径。
 * @returns {string} 文件名；路径以分隔符结尾时取前一段。
 */
export function approvalFileName(path) {
  const trimmed = path.replace(/[/\\]+$/, '')
  return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1) || path
}

/** 审批卡和规则页用同一份命令范围。只有宿主明确列出的参数可以增减。 */
export function approvalCommandScope(target) {
  if (target.kind === 'exact') return { kind: 'exact', prefix: target.command }
  const prefix = target.prefix.join(' ')
  if (target.safeArgs?.length) return { kind: 'safe', prefix, args: target.safeArgs }
  const script = ['npm', 'pnpm', 'yarn'].includes(target.prefix[0]) && ['test', 'run'].includes(target.prefix[1])
  return { kind: script ? 'script' : 'exact', prefix }
}

/**
 * 范围文字要写什么（不含措辞）。
 * @param {object} card approvalCardOf 认过的卡片。
 * @returns {{ key: string, prefix?: string, args?: string[], name?: string, n?: number } | null} 词典键和要填的值；不写字时 null。
 */
export function approvalScopeLine(card) {
  const { eligible, reason, scope } = card.sessionAllow
  if (!eligible) {
    return ['protected-target', 'destructive', 'elevated-command', 'review-denied'].includes(reason)
      ? { key: 'apcard.only.' + reason } : null
  }
  const target = scope.target
  if (target.kind !== 'files') {
    const { kind, ...params } = approvalCommandScope(target)
    return kind === 'exact' ? { key: 'apcard.scope.exact' } : { key: 'apcard.scope.' + kind, ...params }
  }
  return target.paths.length === 1
    ? { key: 'apcard.scope.file', name: approvalFileName(target.paths[0]) }
    : { key: 'apcard.scope.files', n: target.paths.length }
}

/**
 * 卡片正文里说明的部分。关闭时什么都不加；简短加原因一行；详细再加三行事实，缺了的不占位。
 * @param {object} card approvalCardOf 认过的卡片。
 * @returns {{ titleFromModel: boolean, description?: string, reason: string | null, facts: Array<[string, string]>, byModel: boolean }}
 *   titleFromModel 表示标题取的是模型写的 description；byModel 表示卡片上出现了模型写的文字。
 */
export function approvalExplainLines(card) {
  const explanation = card.level === 'off' ? null : card.explanation
  if (explanation === null) return { titleFromModel: false, reason: null, facts: [], byModel: false }
  const filled = value => approvalIsText(value) && value.trim() !== ''
  const denied = card.sessionAllow?.reason === 'review-denied'
  const titleFromModel = !denied && card.guard === null && filled(explanation.description) && card.title === explanation.description
  const reason = filled(explanation.reason) ? explanation.reason : null
  // 标题退回官方取值时，里面已经带着模型写的全部理由，不再重复。
  const titles = approvalIsObject(card.title) ? Object.values(card.title) : [card.title]
  if (!denied && !titleFromModel && card.guard === null && reason !== null && titles.some(text => approvalIsText(text) && text.includes(reason)))
    return { titleFromModel, reason: null, facts: [], byModel: true }
  const facts = card.level === 'detailed'
    ? ['changes', 'undo', 'ifRejected'].filter(key => filled(explanation[key])).map(key => [key, explanation[key]])
    : []
  if (denied && filled(explanation.description)) {
    return { titleFromModel, description: explanation.description, reason, facts, byModel: true }
  }
  return { titleFromModel, reason, facts, byModel: titleFromModel || reason !== null || facts.length > 0 }
}

const APPROVAL_PERMISSION_MODES = new Set(['read-only', 'workspace-write', 'danger-full-access'])

/**
 * 说明打开时由工作台写的“请求的权限”。说明会替换官方标题，官方标题里写着的权限就看不到了，所以另写一行。
 * 关闭档、没有请求权限、请求的和当前模式相同（没有放宽）时不写；认不出的值写原文。
 * @param {object} card approvalCardOf 认过的卡片。
 * @returns {{ key: string } | { raw: string } | null} 档位名的词典键，或原文；不写时 null。
 */
export function approvalPermissionLine(card) {
  const requested = card.sandboxPermissions
  if (card.level === 'off' || typeof requested !== 'string' || requested === '') return null
  if (requested === card.sessionAllow.scope?.sandboxMode) return null
  return APPROVAL_PERMISSION_MODES.has(requested) ? { key: 'apcard.perm.' + requested } : { raw: requested }
}

/**
 * 卡片上的按键对应哪个选择。照官方审批卡：焦点在输入框、按钮上的 Enter、带 Ctrl/⌘/⌥ 的组合、按住重复、输入法正在选字都不算。
 * Shift+Enter 不归审批卡处理，保留输入框的换行行为。
 * @param {{ key: string, shiftKey?: boolean, ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean, repeat?: boolean,
 *   composing?: boolean, keyCode?: number, inField?: boolean, onButton?: boolean }} key 按键和焦点所在。
 * @returns {'once' | 'reject' | 'ignore' | null} null 表示不归卡片处理（不拦截）；ignore 表示归卡片但这次不应答。
 */
export function approvalKeyChoice(key) {
  if (key.inField) return null
  if (key.key !== 'Enter' && key.key !== 'Escape') return null
  if (key.key === 'Enter' && key.onButton) return null
  if (key.ctrlKey || key.metaKey || key.altKey) return null
  if (key.shiftKey) return null
  if (key.repeat || key.composing || key.keyCode === 229) return 'ignore'
  if (key.key === 'Escape') return 'reject'
  return 'once'
}

/**
 * 应答前要不要先登记意图：选了会话内允许、填了补充说明，或者这张卡登记过（要用 false 加空串覆盖）。
 * @param {{ choice: 'once' | 'session' | 'reject', note: string, registered: boolean }} input 选择、补充说明和是否登记过。
 * @returns {boolean} 要先调 intent。
 */
export function approvalNeedsIntent({ choice, note, registered }) {
  return choice === 'session' || note.trim() !== '' || registered
}

/**
 * POST approval-rules.intent 的请求体。补充说明只有空白时按没填写，发空串；有正文时原样发。
 * @param {object} card approvalCardOf 认过的卡片。
 * @param {'once' | 'session' | 'reject'} choice 选择。
 * @param {string} note 补充说明原文。
 * @param {number} intentSeq 这次登记的序号，比这条请求发出过的和宿主见过的都大。
 * @returns {{ sessionId: string, callId: string, approvalId: string, intentSeq: number, allowSession: boolean, note: string }} 请求体。
 */
export function approvalIntentBody(card, choice, note, intentSeq) {
  return {
    sessionId: card.sessionId, callId: card.callId, approvalId: card.approvalId, intentSeq,
    allowSession: choice === 'session', note: note.trim() === '' ? '' : note,
  }
}

/**
 * 登记失败时卡片上写哪句。
 * @param {'once' | 'session' | 'reject'} choice 选择。
 * @param {string | undefined} code 宿主的错误代码。
 * @returns {string} 词典键。
 */
export function approvalIntentFailure(choice, code) {
  if (code === 'note-limit') return 'apcard.fail.noteLimit'
  if (code === 'request-ended' || code === 'request-changed') return 'apcard.fail.changed'
  return choice === 'session' ? 'apcard.fail.session' : 'apcard.fail.note'
}

/**
 * “审批规则”页的会话内允许：当前会话排最前，同一会话里新的在前。
 * @param {Array<{ sessionId: string, createdAt: number }>} entries 宿主 sessions 列表的 entries。
 * @param {string | undefined} currentId 当前打开的会话。
 * @returns {Array<object>} 排好的新数组。
 */
export function approvalSessionRows(entries, currentId) {
  return [...entries].sort((a, b) => {
    const ac = a.sessionId === currentId, bc = b.sessionId === currentId
    if (ac !== bc) return ac ? -1 : 1
    return b.createdAt - a.createdAt
  })
}

/**
 * 一条会话内允许不能存为审批规则的原因。宿主的 promotionIssue 对文件操作和放宽沙箱权限都给 unsupported-call，
 * 这里按范围分开写，用户看得懂为什么。
 * @param {{ proposal: object | null, promotionIssue: string | null, scope: object }} entry 会话内允许的一条。
 * @returns {string | null} 原因代码；能存时 null。
 */
export function approvalPromoteIssue(entry) {
  if (entry.proposal) return null
  if (entry.scope?.target?.kind === 'files') return 'files'
  if (entry.scope?.sandboxPermissions != null) return 'sandbox'
  return entry.promotionIssue ?? 'unsupported-call'
}
