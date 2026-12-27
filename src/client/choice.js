/**
 * 收尾和新会话提议共用单选行，点击或按推荐快捷键后把下标交给宿主发送。
 * 中途提问由 DSH 面板回答，历史记录复用卡片外壳。
 */
import { choiceMoreOf, choicePhaseOf, choiceRowsOf } from './choice-model.js'
import { NextStepKeys, useIsNextStep, useOfferNextStep } from './next-step.js'
import { mountModuleStyle } from './style.js'

export const CHOICE_ZH = {
  'choice.more': '其余 {n} 项',
  'choice.none': '{n} 个选项，没有选',
  'choice.sendFailed': '发送失败：{reason}',
  'choice.retry': '重试',
  'choice.choosePane': '无法确定要使用哪个窗格的选项，请直接点击该窗格中的按钮',
  'choice.expand': '展开',
  'choice.collapse': '收起',
}

export const CHOICE_EN = {
  'choice.more': '{n} more',
  'choice.none': '{n} options, none chosen',
  'choice.sendFailed': 'Send failed: {reason}',
  'choice.retry': 'Retry',
  'choice.choosePane': 'Select the button in the pane you want to use.',
  'choice.expand': 'Show more',
  'choice.collapse': 'Show less',
}

/** DSH 0.4 的轮次末尾整块不能选择文字，卡片自己写明可以选择。 */
const CHOICE_CSS = `
.dwb-ch-card{box-sizing:border-box;container-type:inline-size;min-width:0;overflow:hidden;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-card-fill);color:var(--dsw-alias-label-primary);-webkit-user-select:text;user-select:text}
.dwb-ch-card[data-focus]{border-color:var(--dsw-alias-border-l4)}
.dwb-ch-card *{box-sizing:border-box}
.dwb-ch-head{display:flex;align-items:flex-start;gap:10px;min-width:0;padding:10px}
/* ui-guard: radius DSH 的文件卡里，40 像素图标底框固定是 10 像素（官方 docs/ui-radius.zh.md 写明的特例） */
.dwb-ch-tile{display:grid;flex:none;place-items:center;width:40px;height:40px;border:.5px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-card-tile-fill);color:var(--dsw-alias-label-secondary)}
.dwb-ch-titles{display:grid;flex:1 1 auto;align-content:center;justify-items:start;gap:2px;min-width:0;min-height:40px}
.dwb-ch-title{margin:0;font-size:13px;font-weight:500;line-height:20px;white-space:pre-wrap;overflow-wrap:anywhere}
.dwb-ch-desc{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;overflow-wrap:anywhere}
.dwb-ch-desc[data-clamp]{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.dwb-ch-expand{padding:0;border:0;background:none;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}
.dwb-ch-expand:hover{color:var(--dsw-alias-label-secondary)}
.dwb-ch-body{display:grid;gap:2px;min-width:0;padding:6px;border-top:.5px solid var(--dsw-alias-border-l2)}
.dwb-ch-inset{display:grid;gap:8px;min-width:0;padding:0 10px 10px 60px}
@container (max-width:380px){.dwb-ch-inset{padding-left:10px}}
.dwb-ch-btn{display:inline-flex;align-items:center;gap:4px;height:28px;padding:4px 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-button-floating-fill);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;white-space:nowrap;cursor:pointer}
.dwb-ch-btn:not(:disabled):hover{background:var(--dsw-alias-button-floating-hover)}
.dwb-ch-btn:disabled{color:var(--dsw-alias-label-caption);cursor:default}
.dwb-ch-q{display:grid;gap:6px;min-width:0}
.dwb-ch-q-head{display:flex;align-items:baseline;gap:8px}
.dwb-ch-tag{flex:none;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dwb-ch-ask{margin:0;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary);white-space:pre-wrap;overflow-wrap:anywhere}
.dwb-ch-q[data-done] .dwb-ch-ask{color:var(--dsw-alias-label-secondary)}
.dwb-ch-opts,.dwb-ch-rest{display:grid;gap:2px}
.dwb-ch-rest[hidden]{display:none}
.dwb-ch-opt{display:flex;align-items:center;gap:10px;width:100%;min-height:36px;padding:8px 10px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer}
.dwb-ch-opts[data-layout=buttons]{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.dwb-ch-opts[data-layout=buttons] .dwb-ch-opt{width:auto;max-width:100%;min-height:28px;padding:4px 10px;border:.5px solid transparent;border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.dwb-ch-opts[data-layout=buttons] .dwb-ch-opt:first-child{border-color:var(--dsw-alias-border-l3);background:var(--dsw-alias-button-floating-fill);color:var(--dsw-alias-label-primary)}
.dwb-ch-opts[data-layout=buttons] .dwb-ch-opt:first-child:not(:disabled):hover{background:var(--dsw-alias-button-floating-hover)}
.dwb-ch-opts[data-layout=buttons] .dwb-ch-opt[data-state=muted]{color:var(--dsw-alias-label-caption)}
.dwb-ch-opt:focus-visible,.dwb-ch-more:focus-visible,.dwb-ch-link:focus-visible,.dwb-ch-btn:focus-visible,.dwb-ch-expand:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.dwb-ch-opt-body{display:grid;flex:1 1 auto;min-width:0;gap:2px}
.dwb-ch-opt-label,.dwb-ch-opt-detail{overflow-wrap:anywhere}
.dwb-ch-opt-detail{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dwb-ch-opt-end{display:flex;flex:none;align-items:center;gap:6px;color:var(--dsw-alias-label-tertiary);font-size:12px}
.dwb-ch-opt-end[aria-hidden=true]{visibility:hidden}
.dwb-ch-opts .dwb-ch-opt:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover)}
.dwb-ch-opts .dwb-ch-opt[data-emph],.dwb-ch-opts .dwb-ch-opt[data-emph]:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover)}
.dwb-ch-opt:disabled{cursor:default}
.dwb-ch-q[data-done] .dwb-ch-opt[data-state=chosen]{color:var(--dsw-alias-label-secondary)}
.dwb-ch-opt[data-state=muted]{color:var(--dsw-alias-label-caption)}
.dwb-ch-opt[data-state=muted] .dwb-ch-opt-detail{color:var(--dsw-alias-label-caption)}
.dwb-ch-more{display:inline-flex;align-items:center;gap:4px;justify-self:start;height:28px;padding:0 10px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}
.dwb-ch-more:hover{color:var(--dsw-alias-label-secondary)}
.dwb-ch-keys{font-size:12px;color:inherit;font-variant-numeric:tabular-nums}
.dwb-ch-note{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.dwb-ch-line{margin:0;display:flex;align-items:center;gap:6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dwb-ch-line[data-tone=error]{color:var(--dsw-alias-state-error-primary)}
.dwb-ch-link{border:0;background:none;padding:0;font:inherit;color:var(--dsw-alias-label-primary);text-decoration:underline;text-underline-offset:2px;cursor:pointer}
.dwb-ch-line .dwb-ch-link{flex:none;white-space:nowrap}
.dwb-ch-spin{display:inline-flex;animation:dwb-ch-spin 1s linear infinite}
@keyframes dwb-ch-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.dwb-ch-spin{animation:none}}
`

/** 这一份样式挂了几处（各宿主各挂一次），撤掉最后一处才移除。 */
let choiceStyleMounts = 0
let removeChoiceStyle

/**
 * 挂上选择卡片的样式；返回撤销函数（重复调用无害）。
 * @returns {() => void} 撤销函数。
 */
export function mountChoiceStyle() {
  if (choiceStyleMounts === 0) removeChoiceStyle = mountModuleStyle('dsh-workbench-choice', CHOICE_CSS)
  choiceStyleMounts += 1
  let released = false
  return () => {
    if (released) return
    released = true
    choiceStyleMounts -= 1
    if (choiceStyleMounts === 0) {
      removeChoiceStyle?.()
      removeChoiceStyle = undefined
    }
  }
}

/**
 * 卡片的外壳，和 DSH 的文件卡同一个样子；给了 icon 就画出顶上一行：图标底框、标题、说明和右边的控件。
 * @param {{focus?: boolean, label?: string, className?: string, testId?: string, rootRef?: {current: unknown}, icon?: string, title?: string, desc?: unknown, trailing?: unknown, children?: unknown}} props
 *   focus：是不是在等用户决定（描边加深一档）；label：读屏念的名字；className：宿主自己的类名；testId：测试用的标记；
 *   rootRef：宿主要拿到卡片的元素时给的 ref（焦点是不是在卡片里要靠它）；icon：DSH 图标的名字；
 *   title、desc、trailing：顶上一行的标题、说明和右边的控件；其余属性（如 data-state）原样带到 section 上。
 */
export function ChoiceCard({ focus = false, label, className, testId, rootRef, icon, title, desc, trailing, children, ...rest }) {
  return h('section', {
    ...rest,
    ref: rootRef,
    className: className === undefined ? 'dwb-ch-card' : `dwb-ch-card ${className}`,
    'data-focus': focus ? '' : undefined,
    'data-testid': testId,
    'aria-label': label,
  },
  icon === undefined ? null : h('div', { className: 'dwb-ch-head' },
    h('span', { className: 'dwb-ch-tile', 'aria-hidden': true }, h(ui[icon], { size: 20 })),
    h('div', { className: 'dwb-ch-titles' },
      h('p', { className: 'dwb-ch-title' }, title),
      desc),
    trailing),
  children)
}

/**
 * 卡片标题下面的说明：超过三行收起，带「展开」「收起」。
 * @param {{app: object, text: string}} props app.t 给出文字；text 是说明全文。
 */
export function ChoiceDesc({ app, text }) {
  const ref = useRef(null)
  const [open, setOpen] = useState(false)
  const [overflows, setOverflows] = useState(false)
  useEffect(() => {
    const node = ref.current
    if (node === null || open) return undefined
    const measure = () => { setOverflows(node.scrollHeight > node.clientHeight + 1) }
    measure()
    // 中间栏变窄（打开右侧栏、缩窗口）以后说明可能就超过三行了，要跟着宽度重新量。
    if (typeof ResizeObserver !== 'function') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => { observer.disconnect() }
  }, [text, open])
  return h(Fragment, null,
    h('p', { ref, className: 'dwb-ch-desc', 'data-clamp': open ? undefined : '' }, text),
    overflows || open ? h('button', { type: 'button', className: 'dwb-ch-expand', 'aria-expanded': open, onClick: () => setOpen(!open) }, app.t(open ? 'choice.collapse' : 'choice.expand')) : null)
}

/** 行尾放什么：发送中的转圈、选中的勾、⌘↵ 键位，或者宿主给的键位提示。 */
function optionEnd(app, row, { phase, isNext, hint }) {
  if (phase === 'sending' && row.state === 'sending') return h('span', { className: 'dwb-ch-spin' }, h(ui.IconLoadingOutlineRegular, { size: 16 }))
  if (phase === 'answered' && row.state === 'chosen') return h(ui.IconCheckOutlineRegular, { size: 16 })
  if (phase === 'pending' && row.state === 'emph' && isNext) return h(NextStepKeys, { app, className: 'dwb-ch-keys' })
  if (phase === 'pending' && hint !== undefined) return h(ui.ShortcutKeys, { keys: hint, className: 'dwb-ch-keys' })
  return undefined
}

/** 一行选项。 */
function ChoiceOption({ app, row, phase, isNext, hint, button = false, reserveKeys, onChoose }) {
  // 按下鼠标时焦点会先换到这个窗格。给键位留出宽度，避免松开时按钮已经移走。
  const reserved = reserveKeys && row.index === 0 && !isNext
  const end = optionEnd(app, row, { phase, isNext: isNext || reserved, hint })
  return h('button', {
    type: 'button',
    className: 'dwb-ch-opt',
    'data-state': row.state === 'chosen' || row.state === 'muted' ? row.state : undefined,
    'data-emph': row.state === 'emph' || row.state === 'sending' ? '' : undefined,
    role: button ? undefined : 'radio',
    'aria-checked': button ? undefined : row.state === 'chosen',
    disabled: row.disabled,
    onClick: () => { onChoose(row.index) },
  },
  h('span', { className: 'dwb-ch-opt-body' },
    h('span', { className: 'dwb-ch-opt-label' }, row.label),
    row.detail === undefined ? null : h('span', { className: 'dwb-ch-opt-detail' }, row.detail)),
  end === undefined ? null : h('span', { className: 'dwb-ch-opt-end', 'aria-hidden': reserved || undefined }, end))
}

/**
 * 一个问题和它的选项。
 * @param {object} props
 * @param {object} props.app 入口上下文（app.t、app.ctx.shortcuts）。
 * @param {string} props.sessionId 会话；⌘↵ 按会话登记推荐项，没有就不登记。
 * @param {string} props.stepKey 推荐项的 key，同一会话里唯一（⌘↵ 靠它认出要执行的那一个）。
 * @param {'wrapup' | 'card'} [props.stepKind] 推荐项的种类（收尾框优先于卡片）。
 * @param {number} [props.stepOrder] 同类里谁优先，数字小的先。
 * @param {string} [props.tag] 题目的短标题。
 * @param {string} [props.ask] 问题；不给就不画题目标题行（已处理的卡片只列选项）。
 * @param {string} [props.label] 没有题目时，选项组读屏念的名字。
 * @param {Array<string | {label: string, detail?: string}>} props.options 选项，第一个是推荐项。
 * @param {number | null} [props.answer] 已选项的下标，null 表示未选，省略表示待回答。
 * @param {number} [props.sending] 发送中选项的下标。
 * @param {(index: number) => void} props.onAnswer 提交选择。
 * @param {boolean} [props.live] 这张卡片现在还能不能回答；不能时按没选显示。
 * @param {boolean} [props.disabled] 宿主不让点（比如正在忙别的）。
 * @param {boolean} [props.offer] 要不要登记成 ⌘↵ 的推荐项（默认登记；旧一轮的卡片不登记，行照样能点）。
 * @param {Array<string[] | undefined>} [props.hints] 每一行行尾的键位提示（如新会话卡片的 Esc）。
 * @param {boolean} [props.keepOptions] 已选后仍列出所有选项，没选时照常收起。
 * @param {'rows' | 'buttons'} [props.layout] 待回答时选项怎么排：一行一项（默认），或者一排按钮（新会话提议）；
 *   回答以后都是一行一项。
 * @param {unknown} [props.afterFirst] 一排按钮时，紧跟在第一个按钮后面的控件（「选项」）。
 * @param {unknown} [props.children] 选项组下方的附加控件。
 * @param {unknown} [props.note] 题目下面附加的一行（宿主自己给的内容，比如另写的回答）。
 */
export function ChoiceQuestion(props) {
  const { app, sessionId, stepKey, stepKind = 'card', stepOrder = 0, tag, ask, label, options, answer, sending, live = true, disabled = false, offer = true, hints, note, onAnswer } = props
  const [expanded, setExpanded] = useState(false)
  const phase = choicePhaseOf({ answer, sending, live })
  const rows = choiceRowsOf(options, { answer, sending, live, disabled })
    .map(row => props.disabledOptions?.includes(row.index) ? { ...row, disabled: true } : row)
  const keep = props.keepOptions && phase === 'answered'
  const more = keep ? undefined : choiceMoreOf(rows)
  const shown = keep ? rows : rows.filter(row => !row.rest)
  const rest = keep ? [] : rows.filter(row => row.rest)
  useEffect(() => { setExpanded(false) }, [stepKey, phase])
  const root = useRef(null)
  const [ambiguous, setAmbiguous] = useState(false)
  const choose = index => {
    setAmbiguous(false)
    if (rows[index]?.disabled === false) onAnswer(index)
  }
  const offered = offer && rows[0]?.disabled === false
  useOfferNextStep(sessionId, stepKey, offered ? {
    kind: stepKind, order: stepOrder, root, selection: JSON.stringify(props.stepOptions ?? options[0]),
    run: () => choose(0), ambiguous: () => setAmbiguous(true),
  } : undefined)
  const isNext = useIsNextStep(sessionId, stepKey, root)
  useEffect(() => { if (isNext !== null || !offered) setAmbiguous(false) }, [isNext, offered])
  const buttons = props.layout === 'buttons' && (phase === 'pending' || phase === 'sending')
  const option = row => h(ChoiceOption, { key: `${row.index}`, app, row, phase, isNext, hint: hints?.[row.index], button: buttons, reserveKeys: buttons && offer && phase === 'pending', onChoose: choose })
  return h('div', { ref: root, className: 'dwb-ch-q', 'data-testid': 'dwb-ch-question', 'data-done': phase === 'answered' || phase === 'none' ? '' : undefined },
    ask === undefined && tag === undefined ? null : h('div', { className: 'dwb-ch-q-head' },
      tag === undefined ? null : h('span', { className: 'dwb-ch-tag' }, tag),
      ask === undefined ? null : h('p', { className: 'dwb-ch-ask' }, ask)),
    h('div', { className: 'dwb-ch-opts', 'data-layout': buttons ? 'buttons' : undefined, role: buttons ? 'group' : 'radiogroup', 'aria-label': ask === undefined || ask === '' ? label : ask },
      buttons ? [option(shown[0]), props.afterFirst, ...shown.slice(1).map(option)] : shown.map(option)),
    props.children,
    ambiguous && offered ? h('p', { className: 'dwb-ch-line', role: 'alert' }, app.t('choice.choosePane')) : null,
    more === undefined ? null : h('button', {
      type: 'button',
      className: 'dwb-ch-more',
      'aria-expanded': expanded,
      onClick: () => { setExpanded(current => !current) },
    },
    h('span', null, app.t(more.key, { n: more.count })),
    h(expanded ? ui.IconChevronDownOutlineRegular : ui.IconChevronRightOutlineRegular, { size: 14 })),
    rest.length === 0 ? null : h('div', { className: 'dwb-ch-rest', hidden: !expanded }, rest.map(option)),
    note === undefined ? null : h('p', { className: 'dwb-ch-note' }, note))
}

/**
 * 发送失败的一行：原因和「重试」。
 * @param {{app: object, reason?: string, text?: string, onRetry: () => void}} props
 *   app.t 给出文字；text 是宿主自己的一句话（原因已经写在里面），没有就用 choice.sendFailed 加上 reason；
 *   onRetry 重发上一次的选择。
 */
export function ChoiceFailure({ app, reason, text, onRetry }) {
  return h('p', { className: 'dwb-ch-line', 'data-tone': 'error', role: 'alert' },
    h('span', null, typeof text === 'string' ? text : app.t('choice.sendFailed', { reason })),
    h('button', { type: 'button', className: 'dwb-ch-link', onClick: onRetry }, app.t('choice.retry')))
}
