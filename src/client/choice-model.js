/** 收尾和新会话提议的单选状态。提问记录只复用选项文字的规范化。 */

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

/** 发送中优先显示本次选择，旧卡片没有答案时按未选处理。 */
export function choicePhaseOf({ answer, sending, live = true } = {}) {
  if (Number.isInteger(sending)) return 'sending'
  if (answer === undefined) return live ? 'pending' : 'none'
  return answer === null ? 'none' : 'answered'
}

/** 首项是推荐项。回答后收起其余选项，未选择时全部收起。 */
export function choiceRowsOf(options, { answer, sending, live = true, disabled = false } = {}) {
  const phase = choicePhaseOf({ answer, sending, live })
  return choiceOptionsOf(options).map((option, index) => {
    const hit = index === (phase === 'sending' ? sending : answer)
    let state = 'muted'
    if (phase === 'pending') state = index === 0 ? 'emph' : 'idle'
    else if (hit) state = phase === 'sending' ? 'sending' : 'chosen'
    return {
      index,
      label: option.label,
      detail: option.detail,
      state,
      rest: phase === 'none' || (phase === 'answered' && !hit),
      disabled: phase !== 'pending' || disabled,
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
