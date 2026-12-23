/**
 * 审批卡（feat#364）：在 conversation.composer 链上以优先级 0 接管官方的工具审批（官方在 1，电脑操控授权在 -1 先走）。
 * 卡片的边框、状态条、标题、按钮照官方 ApprovalCard，另加“当前会话内允许”、补充说明一行、等待数量和审批说明。
 *
 * 每条审批从请求出现起只画一张工作台卡。官方标题和请求对应的命令或文件目标先出现；数据到达后在固定内容区
 * 补充说明、范围和按钮资格，底部按钮槽的位置保持不变。官方详情 slot 可用时优先显示，读卡失败、超时或 409 时仍可逐次应答。
 * 没有 callId 的请求不接管。
 *
 * 应答照宿主回报的接入顺序：选会话内允许、填了补充说明、或这张卡登记过意图时，先 POST intent，成功后核对
 * 官方待审批对象仍是这一个且还能应答，再用它的 answer 应答；登记失败只在卡片上写明，不替用户改选。
 * 其余情况直接走官方应答。正式决定由官方产生，宿主只在官方结果和登记一致时保存会话内允许。
 *
 * 顶层名字都带 ap 前缀：客户端各模块拼进同一个作用域。
 */
import { mountModuleStyle } from './style.js'
import { approvalCardOf, approvalExplainLines, approvalIntentBody, approvalIntentFailure, approvalKeyChoice, approvalNeedsIntent, approvalPermissionLine, approvalScopeLine } from './approval-card-model.js'

const AP_CARD_STYLE_ID = 'dsh-workbench-approval-card'
/** 读卡接口的等待上限；超过后继续显示工作台卡的逐次应答内容。 */
const AP_CARD_READ_TIMEOUT_MS = 5000
/** 登记意图的等待上限；超过就按登记失败处理，按钮恢复可用。 */
const AP_CARD_INTENT_TIMEOUT_MS = 10000

/** 照官方 ApprovalPanel.module.css 的取值；类名用 dwb-ap- 前缀。 */
const AP_CARD_STYLE = `
.dwb-ap-root{display:flex;flex-direction:column;align-items:center;padding:8px calc(var(--dsh-composer-side-clearance, 0px) + 16px) 12px}
.dwb-ap-card{container-type:inline-size;display:flex;flex-direction:column;max-height:60vh;overflow:hidden;width:100%;max-width:var(--dsh-chat-content-width);border:1px solid var(--dsw-alias-state-warn-secondary);border-radius:var(--dsw-radius-xl);background:var(--dsw-specific-input-major);box-shadow:var(--dsw-shadow-lv2);box-sizing:border-box;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2)}
.dwb-ap-card *{box-sizing:border-box;min-width:0}
.dwb-ap-strip{display:flex;flex:none;align-items:center;gap:8px;min-height:38px;padding:10px 16px;background:var(--dsw-alias-state-warn-tertiary);color:var(--dsw-alias-state-warn-primary);font-size:13px;line-height:18px}
.dwb-ap-more{margin-left:auto;font-variant-numeric:tabular-nums}
.dwb-ap-body{display:flex;flex:0 1 auto;min-height:0;max-height:calc(60vh - 108px);flex-direction:column;gap:6px;overflow-y:auto;padding:12px 16px 0;overscroll-behavior:contain}
.dwb-ap-explain{display:flex;flex-direction:column;gap:6px;flex:none}
.dwb-ap-perm{margin:0;color:var(--dsw-alias-state-warn-primary);font-size:13px;line-height:20px;overflow-wrap:anywhere}
.dwb-ap-title{color:var(--dsw-alias-label-primary);font-size:15px;font-weight:500;line-height:24px;overflow-wrap:anywhere;white-space:pre-wrap}
.dwb-ap-reason{margin:0;color:var(--dsw-alias-label-secondary);font-size:14px;line-height:22px;overflow-wrap:anywhere;white-space:pre-wrap}
.dwb-ap-facts{display:grid;grid-template-columns:auto minmax(0,1fr);gap:6px 12px;margin:4px 0 2px;font-size:13px;line-height:20px}
.dwb-ap-facts dt{color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.dwb-ap-facts dd{margin:0;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;white-space:pre-wrap}
.dwb-ap-cmd{flex:none;color:var(--dsw-alias-label-tertiary);font-family:var(--ds-font-family-code);font-size:13px;line-height:20px;word-break:break-all;white-space:pre-wrap;direction:ltr;unicode-bidi:isolate}
.dwb-ap-command-fallback{display:block;direction:ltr;unicode-bidi:isolate}
.dwb-ap-cmd:has(.dwb-ap-official-detail:not(:empty)) .dwb-ap-command-fallback{display:none}
.dwb-ap-files{flex:none;list-style:none;margin:0;padding:0;display:grid;gap:2px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary)}
.dwb-ap-files li{display:flex;flex-wrap:wrap;gap:0 8px}
.dwb-ap-files code{font-family:var(--ds-font-family-code);word-break:break-all;color:var(--dsw-alias-label-secondary)}
.dwb-ap-files .dwb-ap-count{font-variant-numeric:tabular-nums}
.dwb-ap-cmd-more{margin:-2px 0 0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.dwb-ap-by{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.dwb-ap-note{display:flex;flex:none;align-items:flex-start;gap:8px;margin:8px 8px 0;min-height:40px;padding:8px 12px 8px 8px;border:.5px solid transparent;border-radius:var(--dsw-radius-md)}
.dwb-ap-note[data-filled=true],.dwb-ap-note:focus-within{background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-border-l2)}
.dwb-ap-note-icon{display:grid;flex:0 0 20px;place-items:center;width:20px;height:20px;margin-top:2px;border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary)}
.dwb-ap-note input{flex:1;min-width:0;padding:0;border:0;outline:0;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:24px}
.dwb-ap-note input::placeholder{color:var(--dsw-alias-label-caption)}
.dwb-ap-error{margin:8px 16px 0;color:var(--dsw-alias-state-error-primary);font-size:13px;line-height:20px;overflow-wrap:anywhere}
.dwb-ap-row{display:grid;flex:none;grid-template-columns:minmax(0,1fr);align-items:center;gap:8px;min-height:68px;padding:8px 16px}
.dwb-ap-scope{margin:0;color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:20px;overflow-wrap:anywhere}
.dwb-ap-scope code{font-family:var(--ds-font-family-code);color:var(--dsw-alias-label-secondary)}
.dwb-ap-arg{display:inline-block;max-width:100%}
.dwb-ap-actions{display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:8px;width:100%}
.dwb-ap-actions>button{flex:none;white-space:nowrap;width:max-content}
.dwb-ap-actions[data-centered]{display:grid;grid-template-columns:minmax(0,1fr) max-content minmax(0,1fr)}
.dwb-ap-reject{justify-self:end}
.dwb-ap-session{justify-self:center}
.dwb-ap-session-placeholder{visibility:hidden;pointer-events:none}
.dwb-ap-allow-once{justify-self:start}
.dwb-ap-reject{font-variant-numeric:tabular-nums}
@media (hover:hover){.dwb-ap-reject:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary);--dsh-button-outline-color:transparent}}
@container (max-width:320px){.dwb-ap-row{padding-inline:4px}.dwb-ap-actions{column-gap:2px}.dwb-ap-actions .dwb-ap-reject,.dwb-ap-actions .dwb-ap-session,.dwb-ap-actions .dwb-ap-allow-once{padding-inline:4px;font-size:11px}}
`

/** 两侧都留得下较宽的按钮时，保持会话许可按钮居中。空间不足时按按钮原宽排版、换行。 */
function ApprovalActions({ children }) {
  const ref = useRef(null)
  React.useLayoutEffect(() => {
    if (!window.ResizeObserver) return
    const row = ref.current
    const buttons = [...row.children]
    const align = () => {
      const [left, middle, right] = buttons.map(button => button.getBoundingClientRect().width)
      const gap = parseFloat(getComputedStyle(row).columnGap)
      row.toggleAttribute('data-centered', middle + 2 * (Math.max(left, right) + gap) <= row.getBoundingClientRect().width)
    }
    align()
    const observer = new ResizeObserver(align)
    observer.observe(row)
    for (const button of buttons) observer.observe(button)
    return () => observer.disconnect()
  }, [])
  return h('div', { className: 'dwb-ap-actions', ref }, children)
}

/** 各官方待审批对象的读卡状态：pending → { status: 'loading' | 'ready' | 'fallback', card?, promise? }。 */
const apCardStates = new WeakMap()
/**
 * 各条审批请求的登记状态：`会话\0调用\0审批编号` → { registered, seq }。放在模块级，卡片卸载再挂载（切换会话）
 * 也不丢；读卡时和宿主的 intentRegistered、intentSeq 合并（取或、取大），迟到的读卡结果不会把它调低。
 * 应答以后删除。页面刷新后靠宿主的读卡结果。
 */
const apIntents = new Map()
/** 最近一次退回官方卡片的原因代码，排查用。 */
let apLastFallback = null
let apBoundaryClass = null

/**
 * 给请求加等待上限。页面里的 fetch 不一定响应 AbortSignal，所以另用计时器结束等待，同时尽量中止请求。
 * @param {(signal: AbortSignal) => Promise<T>} run 发请求。
 * @param {number} ms 上限。
 * @param {string} code 超时时错误的 code。
 * @returns {Promise<T>} 请求的结果。
 * @template T
 */
function apWithTimeout(run, ms, code) {
  const abort = new AbortController()
  let timer
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(code)
      error.code = code
      reject(error)
      abort.abort()
    }, ms)
  })
  return Promise.race([run(abort.signal), expired]).finally(() => clearTimeout(timer))
}

/**
 * 读一张卡。超时、非 200、字段认不出都算失败。
 * @param {{ sessionId: string, callId: string }} ids 会话和调用编号。
 * @returns {Promise<object>} approvalCardOf 认过的卡片。
 */
function apReadCard(ids) {
  return apWithTimeout(async signal => {
    const response = await fetch('/api/dsh-workbench.approval-rules.card?' + new URLSearchParams(ids), { signal })
    if (!response.ok) throw new Error('card-' + response.status)
    const card = approvalCardOf(await response.json(), ids)
    if (card === null) throw new Error('card-shape')
    return card
  }, AP_CARD_READ_TIMEOUT_MS, 'card-timeout')
}

/**
 * 登记补充说明和会话内允许的意图。
 * @param {object} body approvalIntentBody 拼好的请求体。
 * @returns {Promise<void>} 宿主回 registered: true 才算成功；失败时 error.code 是宿主的错误代码。
 */
function apPostIntent(body) {
  return apWithTimeout(async signal => {
    const response = await fetch('/api/dsh-workbench.approval-rules.intent', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
    })
    let value = null
    try { value = await response.json() } catch { value = null }
    if (!response.ok || value?.registered !== true) {
      const error = new Error('intent')
      error.code = value?.error?.code
      throw error
    }
  }, AP_CARD_INTENT_TIMEOUT_MS, 'intent-timeout')
}

/**
 * 这张卡的读卡状态；第一次问到时开始读，读完通知 onChange。
 * @param {object} pending 官方待审批对象。
 * @param {() => void} onChange 状态变了时调用。
 * @returns {{ status: string, card?: object }} 当前状态。
 */
function apCardState(pending, onChange) {
  let state = apCardStates.get(pending)
  if (state === undefined) {
    state = { status: 'loading' }
    apCardStates.set(pending, state)
    state.promise = apReadCard({ sessionId: pending.sessionId, callId: pending.callId }).then(card => {
      apCardStates.set(pending, { status: 'ready', card })
    }, error => {
      apLastFallback = error?.message ?? 'card-read'
      apCardStates.set(pending, { status: 'fallback' })
    })
  }
  if (state.status === 'loading') void state.promise.then(onChange)
  return state
}

/** 官方词典里的文字；语言字典按当前界面语言取，缺项用 en。 */
function apResolveText(app, value) {
  if (typeof value === 'string') return value
  const resolve = app.ctx.locale?.resolveText
  if (typeof resolve === 'function') return resolve.call(app.ctx.locale, value)
  const active = String(app.ctx.locale?.getSnapshot?.()?.active ?? 'en').slice(0, 2)
  return value[active] ?? value.en
}

/** DSH 已在权限提示后加了冒号。只在显示首行时省去紧跟的原因标签，四行说明仍用原文解析。 */
function apPermissionTitle(title) {
  return title.replace(/^([^\r\n]*?(?:权限：|permissions: ))(?:原因：|Reason:)[ \t]*(?=\S)/, '$1')
}

function apRequestArgs(pending) {
  const raw = pending.toolArgs ?? pending.arguments ?? pending.rawInput
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : undefined
    } catch {
      return undefined
    }
  }
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : undefined
}

function apRequestCommand(pending) {
  const args = apRequestArgs(pending)
  for (const value of [pending.commandLine, pending.command, args?.command, args?.cmd, args?.CommandLine, args?.text]) {
    if (typeof value === 'string' && value.trim() !== '') return value
  }
  const argv = args?.argv
  return Array.isArray(argv) && argv.length > 0 && argv.every(value => typeof value === 'string')
    ? JSON.stringify(argv) : null
}

function apRequestFiles(pending) {
  const args = apRequestArgs(pending)
  const candidates = [
    ...(Array.isArray(pending.files) ? pending.files : []),
    ...(Array.isArray(args?.files) ? args.files : []),
    args?.file_path, args?.path, args?.target_file, args?.TargetFile, args?.AbsolutePath,
  ]
  return [...new Set(candidates.map(value => {
    if (typeof value === 'string') return value
    if (typeof value?.path === 'string') return value.path
    if (typeof value?.file_path === 'string') return value.file_path
    return null
  }).filter(value => typeof value === 'string' && value.trim() !== ''))]
}

/** 自定义 composer 没有官方详情 slot 的子槽权限时，按相同 callId 找原始工具请求。 */
function apChatRequest(snapshot, callId) {
  if (typeof callId !== 'string' || typeof snapshot?.nodes?.values !== 'function') return null
  for (const node of snapshot.nodes.values()) {
    const call = node.kind === 'tool-call' ? node.data?.root : undefined
    if (call === undefined || call === null || typeof call !== 'object' || call.callId !== callId || 'kind' in call) continue
    if (typeof call.argsRaw !== 'string') continue
    try {
      const args = JSON.parse(call.argsRaw)
      if (typeof args !== 'object' || args === null || Array.isArray(args)) continue
      const command = apRequestCommand({ toolArgs: args })
      const files = apRequestFiles({ files: args.files, toolArgs: args })
      if (command !== null || files.length > 0) return { command, files }
    } catch {
      continue
    }
  }
  return null
}

function apFileList(t, files) {
  if (files.length === 0) return null
  return h('ul', { className: 'dwb-ap-files', 'aria-label': t('apcard.files') },
    files.map((path, index) => h('li', { key: index }, h('code', null, path))))
}

function apRequestFileList(t, pending) {
  return apFileList(t, apRequestFiles(pending))
}

/** 卡片组件自身渲染失败时的兜底卡；保留官方详情和请求自带的命令或文件信息。 */
function apBoundaryCard(props, pending, officialT) {
  const reason = pending.displayReason === undefined ? pending.reason : apResolveText(props.app, pending.displayReason)
  const detail = typeof props.renderSlot === 'function' && typeof pending.callId === 'string'
    ? props.renderSlot('conversation.approval.detail', { callId: pending.callId }) : null
  const command = apRequestCommand(pending) ?? props.chatRequest?.command ?? null
  const requestFiles = apRequestFiles(pending)
  const files = requestFiles.length > 0
    ? apFileList(props.app.t, requestFiles)
    : apFileList(props.app.t, props.chatRequest?.files ?? [])
  return h('div', { className: 'dwb-ap-root', 'data-approval-key': pending.key },
    h('div', { className: 'dwb-ap-card' },
      h('div', { className: 'dwb-ap-strip' }, h(ui.StateDot, { state: 'warning' }), officialT('waiting')),
      h('div', { className: 'dwb-ap-body', 'data-approval-scroll': '', tabIndex: 0, role: 'group', 'aria-label': officialT('detail.aria') },
        h('div', { className: 'dwb-ap-explain' }, h('div', { className: 'dwb-ap-title' },
          apPermissionTitle(reason ?? officialT('escalation', { toolName: pending.toolName })))),
        detail === null && command === null ? files : h('div', { className: 'dwb-ap-cmd' },
          detail === null ? null : h('span', { className: 'dwb-ap-official-detail' }, detail),
          command === null ? null : h('span', { className: 'dwb-ap-command-fallback' }, command))),
      h('div', { className: 'dwb-ap-row' },
        h(ApprovalActions, null,
          h(ui.Button, { variant: 'outline', className: 'dwb-ap-reject', onClick: () => pending.answer('rejected') }, officialT('reject')),
          h(ui.Button, { variant: 'outline', className: 'dwb-ap-session-placeholder', disabled: true, 'aria-hidden': true, tabIndex: -1 }, props.app.t('apcard.allowSession')),
          h(ui.Button, { variant: 'primary', className: 'dwb-ap-allow-once', onClick: () => pending.answer('allowed-once') }, officialT('allowOnce'))))))
}

/** 这张卡对应请求的登记状态，并和宿主的读卡结果合并。 */
function apIntentState(card) {
  const key = [card.sessionId, card.callId, card.approvalId].join('\u0000')
  let state = apIntents.get(key)
  if (state === undefined) {
    state = { key, registered: false, seq: 0 }
    apIntents.set(key, state)
  }
  state.registered ||= card.intentRegistered
  state.seq = Math.max(state.seq, card.intentSeq)
  return state
}

/** 官方待审批对象仍是这个会话当前的那一个，并且还能应答。 */
function apStillCurrent(app, pending) {
  if (!pending.answerable) return false
  const map = app.ctx.uiSession?.pendingInteractions?.getSnapshot?.()
  if (map instanceof Map) return map.get(pending.sessionId) === pending
  return app.ctx.uiSession?.sessionStatus?.getSnapshot?.()?.get?.(pending.sessionId)?.pendingInteraction === pending
}

/** 范围文字：命令前缀、安全参数和文件名用等宽字，其余照词典。 */
export function apScopeText(t, line) {
  const slots = ['prefix', 'args', 'name'].filter(slot => line[slot] !== undefined)
  const params = line.n === undefined ? {} : { n: String(line.n) }
  if (line.key.startsWith('apcard.scope.')) params.action = t('apcard.allowSession')
  const markers = slots.map((slot, index) => {
    const marker = `\u0000${index}\u0000`
    params[slot] = marker
    return { marker, value: line[slot] }
  })
  if (markers.length === 0) return t(line.key, Object.keys(params).length ? params : undefined)
  const message = t(line.key, params)
  const parts = []
  let cursor = 0
  for (const { marker, value } of markers) {
    const at = message.indexOf(marker, cursor)
    if (at < 0) continue
    parts.push(message.slice(cursor, at))
    if (Array.isArray(value)) {
      // 优先在参数之间换行，保留每个选项开头的连字符。
      value.forEach((arg, index) => {
        if (index) parts.push(', ')
        parts.push(h('code', { className: 'dwb-ap-arg' }, arg))
      })
    } else parts.push(h('code', null, value))
    cursor = at + marker.length
  }
  parts.push(message.slice(cursor))
  return h(Fragment, null, ...parts)
}

/** 文件清单的一行：操作、路径、增删行数（未知的不写）。 */
function apFileRow(t, file, index) {
  const parts = [
    file.added === null ? null : t('apcard.added', { n: String(file.added) }),
    file.removed === null ? null : t('apcard.removed', { n: String(file.removed) }),
  ].filter(Boolean)
  const counts = parts.length === 0 ? null : parts.join(t('apcard.countSeparator'))
  return h('li', { key: index },
    h('span', null, t('apcard.op.' + file.operation)),
    h('code', null, file.path),
    counts === null ? null : h('span', { className: 'dwb-ap-count' }, (file.perMatch ? t('apcard.perMatch') + t('apcard.countSeparator') : '') + counts))
}

/**
 * 接管后的审批卡。
 * @param {{ app: object, pending: object, card: object, officialT: Function }} props 工作台上下文、官方待审批对象、卡片数据、官方词典。
 * @returns {*} 卡片。
 */
function ApprovalCardView({ app, pending, card, officialT, renderSlot, readState, chatRequest }) {
  const t = app.t
  const ready = card !== undefined && card !== null
  const officialTitle = pending.displayReason === undefined ? pending.reason : apResolveText(app, pending.displayReason)
  const requestCommand = apRequestCommand(pending)
    ?? chatRequest?.command
    ?? (ready && typeof card.command === 'string' && card.command.length > 0 ? card.command : null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const active = useRef(true)
  const composing = useRef(false)
  const compositionEnded = useRef(false)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const canSession = ready && card.sessionAllow.eligible === true
  // 命令和文件完整展开；内容过长时由卡片正文整体滚动。
  const commandBox = useRef(null)
  const [commandClipped, setCommandClipped] = useState(false)
  useEffect(() => {
    const node = commandBox.current
    if (!node) { setCommandClipped(false); return }
    const check = () => setCommandClipped(node.scrollHeight > node.clientHeight + 1)
    check()
    if (typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(check)
    observer.observe(node)
    return () => observer.disconnect()
  }, [requestCommand])
  const choose = async choice => {
    if (lock.current || !pending.answerable || (choice === 'session' && !canSession)) return
    lock.current = true
    setBusy(true)
    setError('')
    const outcome = choice === 'reject' ? 'rejected' : 'allowed-once'
    const intent = ready ? apIntentState(card) : { key: undefined, registered: false, seq: 0 }
    let failure = 'apcard.fail.answer', params
    try {
      if (approvalNeedsIntent({ choice, note, registered: intent.registered })) {
        // 发送前就占用序号、记下登记过：超时、失败、卸载都不回退，之后的选择都要用更大的序号覆盖。
        const seq = intent.seq + 1
        intent.seq = seq
        intent.registered = true
        try {
          await apPostIntent(approvalIntentBody(card, choice, note, seq))
        } catch (e) {
          if (intent.seq !== seq) return
          failure = approvalIntentFailure(choice, e.code)
          if (e.code === 'note-limit') params = { n: String(card.maxNoteChars) }
          throw e
        }
        // 期间有了更新的选择（卡片重新挂载后又选了一次），这次的回包作废，不应答。
        if (intent.seq !== seq) return
        if (!apStillCurrent(app, pending)) {
          failure = 'apcard.fail.changed'
          throw new Error('changed')
        }
      }
      await pending.answer(outcome)
      apIntents.delete(intent.key)
    } catch {
      if (!active.current) return
      setError(t(failure, params))
      if (pending.answerable) {
        lock.current = false
        setBusy(false)
      }
    }
  }
  const keydown = event => {
    if (event.defaultPrevented || !event.currentTarget.contains(document.activeElement)) return
    const target = event.target
    const choice = approvalKeyChoice({
      key: event.key, shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey,
      repeat: event.repeat, keyCode: event.keyCode,
      composing: composing.current || compositionEnded.current || event.nativeEvent?.isComposing === true,
      inField: target.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable=""]') != null,
      onButton: target.closest?.('button, a[href], [role="button"]') != null,
    })
    if (choice === null) return
    event.preventDefault()
    event.stopPropagation()
    if (choice !== 'ignore') void choose(choice)
  }
  const title = !ready || card.title === null
    ? officialTitle ?? officialT('escalation', { toolName: pending.toolName })
    : apResolveText(app, card.title)
  const explain = ready
    ? approvalExplainLines(card)
    : { titleFromModel: false, reason: null, facts: [], byModel: false }
  const scope = ready ? approvalScopeLine(card) : null
  const permission = ready ? approvalPermissionLine(card) : null
  const officialDetail = typeof renderSlot === 'function' && typeof pending.callId === 'string'
    ? renderSlot('conversation.approval.detail', { callId: pending.callId })
    : null
  const requestFiles = ready && card.files.length > 0
    ? h('ul', { className: 'dwb-ap-files', 'aria-label': t('apcard.files') },
      card.files.map((file, index) => apFileRow(t, file, index)))
    : apRequestFiles(pending).length > 0
      ? apRequestFileList(t, pending)
      : apFileList(t, chatRequest?.files ?? [])
  const commandDetail = requestCommand !== null || officialDetail !== null
    ? h(Fragment, null,
      officialDetail === null ? null : h('span', { className: 'dwb-ap-official-detail' }, officialDetail),
      requestCommand === null ? null : h('span', { className: 'dwb-ap-command-fallback' }, requestCommand),
      requestFiles)
    : requestFiles
  const otherPending = ready ? card.otherPending : 0
  return h('div', {
    className: 'dwb-ap-root', 'data-approval-key': pending.key, 'data-read-state': readState, 'aria-busy': busy, onKeyDown: keydown,
    onKeyUpCapture: () => { compositionEnded.current = false },
    onCompositionStartCapture: () => { composing.current = true },
    onCompositionEndCapture: () => { composing.current = false; compositionEnded.current = true },
  },
  h('div', { className: 'dwb-ap-card' },
    h('div', { className: 'dwb-ap-strip' },
      h(ui.StateDot, { state: busy ? 'ongoing' : 'warning' }),
      officialT('waiting'),
      otherPending > 0 ? h('span', { className: 'dwb-ap-more' }, t('apcard.more', { n: String(otherPending) })) : null),
    h('div', { className: 'dwb-ap-body', 'data-approval-scroll': '', tabIndex: 0, role: 'group', 'aria-label': officialT('detail.aria') },
      h('div', { className: 'dwb-ap-explain' },
        h('div', { className: 'dwb-ap-title' }, explain.titleFromModel ? title : apPermissionTitle(title)),
        explain.reason === null ? null : h('p', { className: 'dwb-ap-reason' }, explain.reason),
        explain.facts.length === 0 ? null : h('dl', { className: 'dwb-ap-facts' },
          ...explain.facts.flatMap(([key, value]) => [
            h('dt', { key: key + '-k' }, t('apcard.fact.' + key)),
            h('dd', { key: key + '-v' }, value),
          ]))),
      permission === null ? null : h('p', { className: 'dwb-ap-perm' },
        t('apcard.perm', { mode: 'key' in permission ? t(permission.key) : permission.raw })),
      commandDetail !== null ? h('div', { className: 'dwb-ap-cmd', ref: commandBox }, commandDetail) : null,
      commandClipped ? h('p', { className: 'dwb-ap-cmd-more' }, t('apcard.cmdMore')) : null,
      explain.byModel ? h('p', { className: 'dwb-ap-by' }, t('apcard.byModel')) : null,
      ready ? h('label', { className: 'dwb-ap-note', 'data-filled': note.trim() !== '' },
        h('span', { className: 'dwb-ap-note-icon', 'aria-hidden': true }, h(ui.IconEditOutlineRegular, { size: 12 })),
        h('input', {
          type: 'text', value: note, maxLength: card.maxNoteChars, disabled: busy,
          placeholder: t('apcard.note.placeholder'), 'aria-label': t('apcard.note'),
          onChange: event => setNote(event.target.value),
        })) : null,
      error ? h('p', { className: 'dwb-ap-error', role: 'alert' }, error) : null,
      scope === null ? null : h('p', { className: 'dwb-ap-scope' }, apScopeText(t, scope))),
    h('div', { className: 'dwb-ap-row' },
      h(ApprovalActions, null,
        h(ui.Button, { variant: 'outline', className: 'dwb-ap-reject', disabled: busy, onClick: () => { void choose('reject') } }, officialT('reject')),
        canSession
          ? h(ui.Button, { variant: 'outline', className: 'dwb-ap-session', disabled: busy, onClick: () => { void choose('session') } }, t('apcard.allowSession'))
          : h(ui.Button, { variant: 'outline', className: 'dwb-ap-session dwb-ap-session-placeholder', disabled: true, 'aria-hidden': true, tabIndex: -1 }, t('apcard.allowSession')),
        h(ui.Button, { variant: 'primary', className: 'dwb-ap-allow-once', disabled: busy, onClick: () => { void choose('once') } }, officialT('allowOnce'))))))
}

/**
 * 读卡状态只填充内容；外层卡片和底部操作槽不随状态卸载。
 * @param {object} props 链条目属性加 app、officialT。
 * @returns {*} 卡片或 null。
 */
function ApprovalTakeoverBody(props) {
  const [, rerender] = useState(0)
  const state = apCardState(props.matched, () => rerender(count => count + 1))
  return h(ApprovalCardView, {
    app: props.app,
    pending: props.matched,
    card: state.status === 'ready' ? state.card : undefined,
    officialT: props.officialT,
    renderSlot: props.renderSlot,
    readState: state.status,
    chatRequest: props.chatRequest,
  })
}

/** 本模块渲染时抛错就画官方卡片。替身 React 没有类组件，类在挂载时才建。 */
function apBoundary() {
  apBoundaryClass ??= class ApprovalCardBoundary extends React.Component {
    constructor(props) {
      super(props)
      this.state = { failed: false }
    }
    static getDerivedStateFromError() { return { failed: true } }
    componentDidCatch(error) {
      apLastFallback = 'render:' + String(error?.message ?? error)
      console.warn('[dsh-workbench] 审批卡渲染失败，已改用 DSH 自带的审批卡片：', error)
    }
    render() { return this.state.failed ? this.props.fallback() : this.props.children }
  }
  return apBoundaryClass
}

/**
 * 链条目的组件：每条请求一个错误边界。
 * @param {object} props 链条目属性（matched 是官方待审批对象）加 app。
 * @returns {*} 卡片。
 */
function ApprovalTakeover(props) {
  const pending = props.matched
  const officialT = props.app.ctx.locale.bind('approval')
  const chatRequest = props.useChat(snapshot => apChatRequest(snapshot, pending.callId))
  const cardProps = { ...props, chatRequest }
  const Boundary = apBoundary()
  return h(Boundary, { key: pending.key, fallback: () => apBoundaryCard(cardProps, pending, officialT) },
    h(ApprovalTakeoverBody, { ...cardProps, officialT }))
}

/**
 * 链选择器：只接有 callId、能应答的官方工具审批。
 * @param {{ pendingInteraction?: object }} owner 链的属性。
 * @returns {object | null} 官方待审批对象；不接时 null。
 */
function apSelect({ pendingInteraction: pending }) {
  if (pending?.kind !== 'approval' || typeof pending.callId !== 'string' || pending.callId === '') return null
  if (typeof pending.answer !== 'function' || typeof pending.sessionId !== 'string') return null
  return pending
}

/**
 * 挂上审批卡的接管。链不是预期的结构或缺少语言服务时不接管。
 * @param {object} app 工作台客户端上下文。
 * @returns {() => void} 撤销。
 */
function applyApprovalCard(app) {
  const { ctx } = app
  const disposers = [mountModuleStyle(AP_CARD_STYLE_ID, AP_CARD_STYLE)]
  const chain = ctx.slots.spec?.('conversation.composer')
  if (chain !== undefined && chain?.kind !== 'chain') {
    apLastFallback = 'slot'
  } else if (typeof ctx.locale?.bind !== 'function') {
    apLastFallback = 'locale'
  } else {
    disposers.push(ctx.slots.inject('conversation.composer', () => ctx.slots.register(
      { name: 'conversation.composer', priority: 0, select: apSelect },
      props => h(ApprovalTakeover, { ...props, app }),
    )))
  }
  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}
