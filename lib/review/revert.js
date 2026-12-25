/** 按轮末行号一次拼出所有选中改动的回退结果。调用方先核对轮末全文。 */
import { linesToText, textToLines, uniformHunks, uniformText } from './lines.js'

export function reverseHunks(text, hunks) {
  const source = uniformText(text)
  const patch = uniformHunks(hunks)
  if (!source || !patch) return { code: 'mixed-endings' }
  const lines = textToLines(source.text)
  const output = []
  let cursor = 0
  for (const hunk of patch.hunks) {
    const start = hunk.newStart - 1
    if (!Number.isSafeInteger(start) || start < cursor || start > lines.length) return
    while (cursor < start) output.push(lines[cursor++])
    for (const line of hunk.lines) {
      const value = line.slice(1)
      if (line[0] !== '-' && lines[cursor++] !== value) return
      if (line[0] !== '+') output.push(value)
    }
  }
  while (cursor < lines.length) output.push(lines[cursor++])
  return { text: linesToText(output, source.ending ?? patch.ending) }
}
