/** 行归一：和 DSH「第 N 轮改动」的行比较（workspace-changes 的 compare）同一套规则。回退前的核对和回退后的写回都按它来，两侧才对得上。 */

/** 换行必须能往返转换。保留末行原状，无换行的文件不指定写回格式。 */
export function uniformText(text = '') {
  if (!text.includes('\r')) return { text, ending: text.includes('\n') ? '\n' : undefined }
  const normalized = text.replaceAll('\r\n', '\n')
  if (normalized.includes('\r') || normalized.replaceAll('\n', '\r\n') !== text) return
  return { text: normalized, ending: '\r\n' }
}

/** DSH 已按 LF 拆行。核对全部改动块，只在比较副本中去掉 CR，摘要和撤销记录仍用原文。 */
export function uniformHunks(hunks) {
  let ending
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      const next = line.endsWith('\r') ? '\r\n' : '\n'
      if (ending && ending !== next) return
      if (/\r(?!$)|\n/.test(line)) return
      ending = next
    }
  }
  return { ending, hunks: ending === '\r\n'
    ? hunks.map(hunk => ({ ...hunk, lines: hunk.lines.map(line => line.slice(0, -1)) }))
    : hunks }
}

/**
 * 文本按行拆开。和 DSH 的比较一样：最后一行没有换行也当成有；空文本是 0 行，不是一个空行。
 * @param {string} text 文件的完整内容。
 * @returns {string[]} 行数组，行内不含换行符。
 */
export function textToLines(text) {
  const terminated = text === '' || text.endsWith('\n') ? text : `${text}\n`
  return terminated === '' ? [] : terminated.slice(0, -1).split('\n')
}

/**
 * 行数组拼回文件内容：最后一行总带换行，和比较侧的归一对齐。回退写回的文件以此为准，原文件末行缺换行时会补上。
 * @param {string[]} lines 行数组。
 * @param {string} [ending] 工作区的换行符。
 * @returns {string} 文件内容；0 行是空字符串。
 */
export function linesToText(lines, ending = '\n') {
  return lines.length === 0 ? '' : lines.join(ending) + ending
}
