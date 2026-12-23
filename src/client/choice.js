/**
 * 选择卡片（feat#335）：选项行、待回答和回答后的几种状态、「其余 N 项」收起、多选方框、⌘↵ 推荐项的登记。
 * 纯函数在 choice-model.js。收尾框（wrapup.js）、新会话卡片（session-cards.js、session-ask.js）和中途提问
 * 只用这里导出的组件和函数，不引它的内部；它不依赖收尾框，单独也能用。
 *
 * 分工：宿主自己管「发出去」这件事（发消息或调宿主接口、失败的原因、会话记录里的回答），把
 * answer、sending、live 交给 ChoiceQuestion；用户点了选项，ChoiceQuestion 通过 onAnswer 交回
 * { indexes, labels }（单选是一项，多选是勾上的几项），发送失败时宿主再把 failure 交给 ChoiceFailure。
 *
 * 一张卡里只有一个问题时（收尾框、新会话卡片）：ChoiceQuestion 自己记勾选，点了就交回。
 * 一张卡里有几个问题、最后共用一个「提交」时（中途提问）：宿主自己记勾选（picked + onPick），每个问题
 * 传 submit: false 不画自己的「提交」，最后放一个 ChoiceSubmit。
 *
 * 外壳照 DSH 的文件卡（docs/ui-radius.zh.md「代码块、diff 与预览卡片」：改动文件、交付文件、计划、自动化
 * 任务共用一套）：圆角 --dsw-radius-lg、0.5 像素描边、底色 --dsw-alias-card-fill，左边 40 像素图标底框，
 * 标题 13 像素。每轮末尾的卡片因此和官方的是同一个样子（feat#365）。等用户决定的
 * 卡片只把描边加深一档，不换底色。样式类名前缀 dwb-ch-。
 */
import { choiceLabelsOf, choiceMoreOf, choiceOptionsOf, choicePhaseOf, choiceRowsOf } from './choice-model.js'
import { NextStepKeys, useIsNextStep, useOfferNextStep } from './next-step.js'
import { mountModuleStyle } from './style.js'

const CHOICE_ZH = {
  'choice.more': '其余 {n} 项',
  'choice.none': '{n} 个选项，没有选',
  'choice.submit': '提交',
  'choice.sendFailed': '发送失败：{reason}',
  'choice.retry': '重试',
  'choice.expand': '展开',
  'choice.collapse': '收起',
}

const CHOICE_EN = {
  'choice.more': '{n} more',
  'choice.none': '{n} options, none chosen',
  'choice.submit': 'Submit',
  'choice.sendFailed': 'Send failed: {reason}',
  'choice.retry': 'Retry',
  'choice.expand': 'Show more',
  'choice.collapse': 'Show less',
}

const CHOICE_CSS = `
.dwb-ch-card{box-sizing:border-box;container-type:inline-size;min-width:0;overflow:hidden;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-card-fill);color:var(--dsw-alias-label-primary)}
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
.dwb-ch-opts .dwb-ch-opt:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover)}
.dwb-ch-opts .dwb-ch-opt[data-emph],.dwb-ch-opts .dwb-ch-opt[data-emph]:not(:disabled):hover,.dwb-ch-opts .dwb-ch-opt[data-state=picked],.dwb-ch-opts .dwb-ch-opt[data-state=picked]:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover)}
.dwb-ch-opt:disabled{cursor:default}
.dwb-ch-q[data-done] .dwb-ch-opt[data-state=chosen]{color:var(--dsw-alias-label-secondary)}
.dwb-ch-opt[data-state=muted]{color:var(--dsw-alias-label-caption)}
.dwb-ch-opt[data-state=muted] .dwb-ch-opt-detail{color:var(--dsw-alias-label-caption)}
.dwb-ch-more{display:inline-flex;align-items:center;gap:4px;justify-self:start;height:28px;padding:0 10px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}
.dwb-ch-more:hover{color:var(--dsw-alias-label-secondary)}
.dwb-ch-keys{font-size:12px;color:inherit;font-variant-numeric:tabular-nums}
.dwb-ch-box{display:grid;flex:none;place-items:center;width:16px;height:16px;border-radius:var(--dsw-radius-xs);box-shadow:inset 0 0 0 1.5px var(--dsw-alias-border-l4);color:var(--dsw-alias-label-primary-foreground)}
.dwb-ch-opt[data-checked] .dwb-ch-box{background:var(--dsw-alias-label-primary);box-shadow:none}
.dwb-ch-opt[data-state=muted][data-checked] .dwb-ch-box{background:var(--dsw-alias-label-caption);box-shadow:none}
.dwb-ch-actions{display:flex;align-items:center;gap:8px}
.dwb-ch-submit>span{display:inline-flex;align-items:center;gap:6px}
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
function optionEnd(app, row, { multi, phase, isNext, hint }) {
  if (phase === 'sending' && row.state === 'sending') return h('span', { className: 'dwb-ch-spin' }, h(ui.IconLoadingOutlineRegular, { size: 16 }))
  if (phase === 'answered' && row.state === 'chosen' && !multi) return h(ui.IconCheckOutlineRegular, { size: 16 })
  if (phase === 'pending' && row.state === 'emph' && isNext) return h(NextStepKeys, { app, className: 'dwb-ch-keys' })
  if (phase === 'pending' && hint !== undefined) return h(ui.ShortcutKeys, { keys: hint, className: 'dwb-ch-keys' })
  return undefined
}

/** 一行选项。 */
function ChoiceOption({ app, row, multi, phase, isNext, hint, button = false, onChoose }) {
  const end = optionEnd(app, row, { multi, phase, isNext, hint })
  return h('button', {
    type: 'button',
    className: 'dwb-ch-opt',
    'data-state': row.state === 'chosen' || row.state === 'muted' || row.state === 'picked' ? row.state : undefined,
    'data-emph': row.state === 'emph' || row.state === 'sending' ? '' : undefined,
    'data-checked': row.checked ? '' : undefined,
    role: button ? undefined : multi ? 'checkbox' : 'radio',
    'aria-checked': button ? undefined : multi ? row.checked : row.state === 'chosen' || row.state === 'picked',
    disabled: row.disabled,
    onClick: () => { onChoose(row.index) },
  },
  multi ? h('span', { className: 'dwb-ch-box', 'aria-hidden': 'true' }, row.checked ? h(ui.IconCheckOutlineRegular, { size: 12 }) : null) : null,
  h('span', { className: 'dwb-ch-opt-body' },
    h('span', { className: 'dwb-ch-opt-label' }, row.label),
    row.detail === undefined ? null : h('span', { className: 'dwb-ch-opt-detail' }, row.detail)),
  end === undefined ? null : h('span', { className: 'dwb-ch-opt-end' }, end))
}

/**
 * 一个问题和它的选项。
 * @param {object} props
 * @param {object} props.app 入口上下文（app.t、app.ctx.shortcuts）。
 * @param {string} props.sessionId 会话；⌘↵ 按会话登记推荐项，没有就不登记。
 * @param {string} props.stepKey 推荐项的 key，同一会话里唯一（⌘↵ 靠它认出要执行的那一个）。
 * @param {'wrapup' | 'card'} [props.stepKind] 推荐项的种类（收尾框优先于卡片）。
 * @param {number} [props.stepOrder] 同类里谁优先，数字小的先。
 * @param {string} [props.tag] 题目的短标题（中途提问用）。
 * @param {string} [props.ask] 问题；不给就不画题目标题行（已处理的卡片只列选项）。
 * @param {string} [props.label] 没有题目时，选项组读屏念的名字。
 * @param {Array<string | {label: string, detail?: string}>} props.options 选项，第一个是推荐项。
 * @param {boolean} [props.multi] 多选（方框，最后「提交」）。
 * @param {number | number[] | null} [props.answer] 会话记录里的回答：undefined 还没回答，null 没选，数字（或数组）是选中的下标。
 * @param {number | number[]} [props.sending] 正在发出去的那一项（或几项）的下标。
 * @param {boolean} [props.live] 这张卡片现在还能不能回答；不能时按没选显示。
 * @param {boolean} [props.disabled] 宿主不让点（比如正在忙别的）。
 * @param {boolean} [props.offer] 要不要登记成 ⌘↵ 的推荐项（默认登记；旧一轮的卡片不登记，行照样能点）。
 * @param {boolean} [props.submit] 要不要自己画「提交」并登记 ⌘↵（默认要；一组问题共用一个「提交」时传 false）。
 * @param {Array<string[] | undefined>} [props.hints] 每一行行尾的键位提示（如新会话卡片的 Esc）。
 * @param {boolean} [props.keepOptions] 已选后仍列出所有选项，没选时照常收起。
 * @param {'rows' | 'buttons'} [props.layout] 待回答时选项怎么排：一行一项（默认），或者一排按钮（新会话提议）；
 *   回答以后都是一行一项。
 * @param {unknown} [props.afterFirst] 一排按钮时，紧跟在第一个按钮后面的控件（「选项」）。
 * @param {unknown} [props.children] 选项组下方的附加控件。
 * @param {unknown} [props.note] 题目下面附加的一行（宿主自己给的内容，比如另写的回答）。
 * @param {number[]} [props.picked] 还没提交、已经选上的下标（和 onPick 一起给：勾选由宿主管）。
 * @param {(index: number) => void} [props.onPick] 给了它，点了行就只把下标交给宿主，不自己记也不交答案。
 * @param {(choice: {indexes: number[], labels: string[]}) => void} [props.onAnswer] 用户点了选项（多选是提交）；勾选由宿主管时不需要。
 */
export function ChoiceQuestion(props) {
  const { app, sessionId, stepKey, stepKind = 'card', stepOrder = 0, tag, ask, label, options, multi = false, answer, sending, live = true, disabled = false, offer = true, submit: ownSubmit = true, hints, note, picked: pickedProp, onPick, onAnswer } = props
  const [ownPicked, setOwnPicked] = useState([])
  // 勾选由宿主管（picked + onPick）时以宿主给的为准，否则自己记（多选）。
  const controlled = typeof onPick === 'function'
  const picked = controlled ? (Array.isArray(pickedProp) ? pickedProp : []) : ownPicked
  const [expanded, setExpanded] = useState(false)
  const list = choiceOptionsOf(options)
  const phase = choicePhaseOf({ answer, sending, live })
  const rows = choiceRowsOf(list, { answer, sending, live, multi, picked, disabled })
    .map(row => props.disabledOptions?.includes(row.index) ? { ...row, disabled: true } : row)
  const keep = props.keepOptions && phase === 'answered'
  const more = keep ? undefined : choiceMoreOf(rows)
  const shown = keep ? rows : rows.filter(row => !row.rest)
  const rest = keep ? [] : rows.filter(row => row.rest)
  // 换了一张卡片、或者它又回到待回答：收起自己记的勾和「其余 N 项」。
  useEffect(() => {
    setOwnPicked(current => (current.length === 0 ? current : []))
    setExpanded(false)
  }, [stepKey, phase])
  const open = phase === 'pending' && !disabled
  const choose = (index) => {
    if (!open || index < 0 || index >= list.length || props.disabledOptions?.includes(index)) return
    if (controlled) {
      onPick(index)
      return
    }
    if (!multi) {
      onAnswer({ indexes: [index], labels: choiceLabelsOf(list, [index]) })
      return
    }
    setOwnPicked(current => (current.includes(index) ? current.filter(item => item !== index) : [...current, index]))
  }
  const submit = () => {
    if (!open || picked.length === 0) return
    onAnswer({ indexes: [...picked], labels: choiceLabelsOf(list, picked) })
  }
  // ⌘↵：单选执行推荐项（第一个），多选提交已勾的几项；共用一个「提交」时不登记。
  const offered = open && offer && ownSubmit && (multi ? picked.length > 0 : list.length > 0 && !props.disabledOptions?.includes(0))
  useOfferNextStep(sessionId, stepKey, offered ? { kind: stepKind, order: stepOrder, run: multi ? submit : () => { choose(0) } } : undefined)
  const isNext = useIsNextStep(sessionId, stepKey)
  const buttons = props.layout === 'buttons' && (phase === 'pending' || phase === 'sending')
  const option = row => h(ChoiceOption, { key: `${row.index}`, app, row, multi, phase, isNext, hint: hints?.[row.index], button: buttons, onChoose: choose })
  return h('div', { className: 'dwb-ch-q', 'data-testid': 'dwb-ch-question', 'data-done': phase === 'answered' || phase === 'none' ? '' : undefined },
    ask === undefined && tag === undefined ? null : h('div', { className: 'dwb-ch-q-head' },
      tag === undefined ? null : h('span', { className: 'dwb-ch-tag' }, tag),
      ask === undefined ? null : h('p', { className: 'dwb-ch-ask' }, ask)),
    h('div', { className: 'dwb-ch-opts', 'data-layout': buttons ? 'buttons' : undefined, role: multi || buttons ? 'group' : 'radiogroup', 'aria-label': ask === undefined || ask === '' ? label : ask },
      buttons ? [option(shown[0]), props.afterFirst, ...shown.slice(1).map(option)] : shown.map(option)),
    props.children,
    more === undefined ? null : h('button', {
      type: 'button',
      className: 'dwb-ch-more',
      'aria-expanded': expanded,
      onClick: () => { setExpanded(current => !current) },
    },
    h('span', null, app.t(more.key, { n: more.count })),
    h(expanded ? ui.IconChevronDownOutlineRegular : ui.IconChevronRightOutlineRegular, { size: 14 })),
    rest.length === 0 ? null : h('div', { className: 'dwb-ch-rest', hidden: !expanded }, rest.map(option)),
    note === undefined ? null : h('p', { className: 'dwb-ch-note' }, note),
    ownSubmit && multi && (phase === 'pending' || phase === 'sending')
      ? h(ChoiceSubmit, { app, disabled: !open || picked.length === 0, sending: phase === 'sending', keys: isNext, onSubmit: submit })
      : null)
}

/**
 * 「提交」：一组问题最后的那一个，或者多选问题自己的那一个。
 * @param {{app: object, disabled?: boolean, sending?: boolean, keys?: boolean, onSubmit: () => void}} props
 *   app.t 给出文字；disabled：现在不能交（没选、宿主不让点）；sending：正在发出去（转圈）；
 *   keys：⌘↵ 现在会不会执行它（会才标出键位）。
 */
export function ChoiceSubmit({ app, disabled = false, sending = false, keys = false, onSubmit }) {
  return h('div', { className: 'dwb-ch-actions' },
    h(ui.Button, { variant: 'primary', className: 'dwb-ch-submit', disabled, onClick: onSubmit },
      h('span', null, app.t('choice.submit')),
      sending ? h('span', { className: 'dwb-ch-spin' }, h(ui.IconLoadingOutlineRegular, { size: 14 }))
        : keys ? h(NextStepKeys, { app, className: 'dwb-ch-keys' }) : null))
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
