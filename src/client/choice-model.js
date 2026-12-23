/**
 * 选择卡片的纯函数（feat#335）：选项规范化、卡片现在是什么状态、每一行的样子、「其余 N 项」开关。
 * 不碰 DOM、不 import 别的模块，`node --test` 直接可跑；界面在 choice.js。
 *
 * 卡片的状态（choicePhaseOf）：
 * - pending 待回答：还没有人回答，这张卡片现在还能回答。
 * - sending 发送中：刚点的那一项（或几项）正在发出去，样子仍是重点。
 * - answered 已选：会话记录里，卡片后面那条用户消息等于某个选项。
 * - none 没选：回答了但说的不是任何一个选项、点了关闭、或者卡片已经不活动了。
 *
 * 还没提交的勾选（picked）：多选是方框打勾；先选后交的单选是 picked（选中的那行），没选时第一项才是推荐项。
 */

/**
 * 规范化选项：文字、`{label, detail}`，以及 DSH 提问的 `{label, description}` 都成 `{label, detail?}`。
 * 没有文字的选项丢掉。
 * @param {Array<string | {label?: unknown, detail?: unknown, description?: unknown}> | undefined} options 宿主给的选项。
 * @returns {Array<{label: string, detail?: string}>} 规范化后的选项。
 */
export function choiceOptionsOf(options) {
  if (!Array.isArray(options)) return []
  const list = []
  for (const option of options) {
    if (typeof option === 'string') {
      if (option.trim() !== '') list.push({ label: option })
      continue
    }
    if (typeof option !== 'object' || option === null) continue
    if (typeof option.label !== 'string' || option.label.trim() === '') continue
    const detail = typeof option.detail === 'string' ? option.detail
      : typeof option.description === 'string' ? option.description
        : undefined
    list.push(detail === undefined || detail.trim() === '' ? { label: option.label } : { label: option.label, detail })
  }
  return list
}

/**
 * 这张卡片现在是什么状态。
 * @param {{answer?: number | number[] | null, sending?: number | number[], live?: boolean}} [input]
 *   answer：undefined 还没回答；null 回答了但没选；数字（或数组）是选中的下标。sending：正在发出去的那一项（或几项）的下标。
 *   live：这张卡片现在还能不能回答（宿主说了算：是不是最新一轮、是不是还等着、有没有被关掉）。
 * @returns {'pending' | 'sending' | 'answered' | 'none'} 状态。
 */
export function choicePhaseOf({ answer, sending, live = true } = {}) {
  const inFlight = sending !== undefined && sending !== null && sending !== false && !(Array.isArray(sending) && sending.length === 0)
  if (inFlight) return 'sending'
  if (answer === undefined) return live ? 'pending' : 'none'
  if (answer === null) return 'none'
  if (Array.isArray(answer) && answer.length === 0) return 'none'
  return 'answered'
}

/** 下标列表：数字成一个元素的数组，数组里只留整数。 */
function indexesOf(value) {
  if (Number.isInteger(value)) return [value]
  return Array.isArray(value) ? value.filter(Number.isInteger) : []
}

/**
 * 每一行现在长什么样。
 * @param {Array<string | {label: string, detail?: string}>} options 选项。
 * @param {{answer?: number | number[] | null, sending?: number | number[], live?: boolean, multi?: boolean, picked?: number[], disabled?: boolean}} [state]
 *   同 choicePhaseOf；multi 是多选（方框）；picked 是还没提交、已经选上的下标（多选打勾，单选是 picked）；
 *   disabled 是宿主不让点（选项还没读出来、正在忙别的）：待回答的行照样是待回答的样子，只是点不了。
 * @returns {Array<{index: number, label: string, detail: string | undefined, state: 'idle' | 'emph' | 'picked' | 'sending' | 'chosen' | 'muted', rest: boolean, disabled: boolean, checked: boolean}>}
 *   state：idle 普通、emph 推荐项、picked 选了还没交、sending 正在发出去、chosen 选中的、muted 变灰的；
 *   rest：收在「其余 N 项」后面；checked：多选的方框打没打勾。
 */
export function choiceRowsOf(options, { answer, sending, live = true, multi = false, picked = [], disabled = false } = {}) {
  const phase = choicePhaseOf({ answer, sending, live })
  const chosen = new Set(phase === 'pending' ? [] : indexesOf(phase === 'sending' ? sending : answer))
  const marks = new Set(Array.isArray(picked) ? picked : [])
  return choiceOptionsOf(options).map((option, index) => {
    const hit = chosen.has(index)
    let state = 'idle'
    if (phase === 'pending') {
      // 单选：选了还没交就是 picked（第一项不再是推荐项）；没选时第一项是推荐项。
      if (!multi) state = marks.size > 0 ? (marks.has(index) ? 'picked' : 'idle') : index === 0 ? 'emph' : 'idle'
    }
    else if (phase === 'sending') state = multi ? 'idle' : hit ? 'sending' : 'muted'
    else if (phase === 'answered') state = hit ? 'chosen' : 'muted'
    else state = 'muted'
    return {
      index,
      label: option.label,
      detail: option.detail,
      state,
      rest: phase === 'none' || (phase === 'answered' && !hit),
      disabled: phase !== 'pending' || disabled,
      checked: multi && (phase === 'pending' ? picked.includes(index) : hit),
    }
  })
}

/**
 * 「其余 N 项」开关：有收起来的行才给。选了的卡片写没选的条数；都没选写全部条数。
 * @param {Array<{state: string, rest: boolean}>} rows choiceRowsOf 的结果。
 * @returns {{key: 'choice.more' | 'choice.none', count: number} | undefined} 词典键和条数；没有可收起的行时 undefined。
 */
export function choiceMoreOf(rows) {
  const count = rows.filter(row => row.rest).length
  if (count === 0) return undefined
  return { key: rows.some(row => row.state === 'chosen') ? 'choice.more' : 'choice.none', count }
}

/**
 * 这次交上去的是哪些选项的文字，按点选的先后。
 * @param {Array<string | {label: string}>} options 选项。
 * @param {number[]} indexes 点选的下标。
 * @returns {string[]} 选项文字；越界的下标丢掉。
 */
export function choiceLabelsOf(options, indexes) {
  const list = choiceOptionsOf(options)
  return indexes.filter(index => index >= 0 && index < list.length).map(index => list[index].label)
}
