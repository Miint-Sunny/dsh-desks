/** 反向应用引擎：把 DSH workspace-changes 给出的改动处（hunk）从文件现在的行上倒着抹掉，恢复成这一轮开始前的样子；撤销「回退这一处」时按同一套办法正向应用回去。内容对不上就拒绝，不做模糊合并；行内容完全一致、只是位置挪了（这一轮之后上面加过行）的，按挪到的位置应用。 */

/** 统一差异格式的行首：加号是加的行，减号是删的行，其余（空格）是上下文。 */
const ADDED_LINE = /^\+/
const REMOVED_LINE = /^-/

/**
 * 取一个改动处的两侧：前缀 `-` 和空格是这一轮开始前的行，前缀 `+` 和空格是这一轮结束时的行。
 * @param {{ lines: string[] }} hunk 统一差异的改动处，每行带前缀。
 * @returns {{ oldSide: string[], newSide: string[] }} 两侧的行，按出现顺序。
 */
export function hunkSides(hunk) {
  const oldSide = []
  const newSide = []
  for (const line of hunk.lines) {
    const text = line.slice(1)
    if (REMOVED_LINE.test(line)) oldSide.push(text)
    else if (ADDED_LINE.test(line)) newSide.push(text)
    else {
      oldSide.push(text)
      newSide.push(text)
    }
  }
  return { oldSide, newSide }
}

/**
 * 在行数组里找一侧的行出现的位置：先看记录的位置（`hint`，0 起），再按偏移一上一下往外找，内容要逐行完全一致。
 * @param {string[]} current 当前的行。
 * @param {string[]} side 要找的行。
 * @param {number} hint 记录的位置（0 起）。
 * @returns {number | undefined} 找到的 0 起位置；找不到就是 undefined。
 */
function locateSide(current, side, hint, hunk) {
  const matches = at => at >= 0 && at + side.length <= current.length
    && side.every((line, i) => current[at + i] === line)
  if (matches(hint)) return hint
  // 文件边界也能锚定原改动。两侧仍在原位时，不能用别处相同的正文绕过冲突。
  const start = hunk.lines[0]?.startsWith(' ') ? current[hint] === side[0] : hint === 0
  const end = hunk.lines.at(-1)?.startsWith(' ') ? current[hint + side.length - 1] === side.at(-1) : hint + side.length === current.length
  if (start && end) return undefined
  // 整段发生位移时只接受唯一的完整匹配。
  let found
  for (let at = 0; at <= current.length - side.length; at++) {
    if (current[at] !== side[0] || !matches(at)) continue
    if (found !== undefined) return undefined
    found = at
  }
  return found
}

// 逐块替换按数组拼接，避免把长文件的每一行展开为一个调用参数。
function replaceSide(lines, hunk, from, to, hint) {
  const at = from.length ? locateSide(lines, from, hint, hunk) : lines.length === 0 ? 0 : undefined
  if (at === undefined) return { ok: false, mismatch: true }
  return { ok: true, lines: lines.slice(0, at).concat(to, lines.slice(at + from.length)), at }
}

/**
 * 反向应用一个改动处，得到新的行数组。回退「这一处」用它。
 * @param {string[]} currentLines 文件现在的行。
 * @param {{ newStart: number, lines: string[] }} hunk 改动处。
 * @returns {{ ok: true, lines: string[], at: number } | { ok: false, mismatch: true }} 成功时的行数组和应用位置（0 起，存进回退记录，撤销时当定位线索）；对不上时 mismatch。
 */
export function reverseHunk(currentLines, hunk) {
  const { oldSide, newSide } = hunkSides(hunk)
  return replaceSide(currentLines, hunk, newSide, oldSide, hunk.newStart - 1)
}

/**
 * 正向应用一个改动处，撤销「回退这一处」用它：把回退时写回去的行换回这一轮结束时的行。
 * @param {string[]} currentLines 文件现在的行。
 * @param {{ oldStart: number, lines: string[] }} hunk 改动处。
 * @param {number} [hint] 回退时应用到的位置（0 起）；缺省用改动处记的开始前行号。
 * @returns {{ ok: true, lines: string[] } | { ok: false, mismatch: true }} 成功时的行数组；回退时写回去的行找不到时 mismatch。
 */
export function forwardHunk(currentLines, hunk, hint = hunk.oldStart - 1) {
  const { oldSide, newSide } = hunkSides(hunk)
  const result = replaceSide(currentLines, hunk, oldSide, newSide, hint)
  return result.ok ? { ok: true, lines: result.lines } : result
}

/**
 * 反向应用全部改动处，回退「整个文件」时用。始终按原文定位，按顺序拼接结果。任何一处对不上就整体失败。
 * @param {string[]} currentLines 文件现在的行。
 * @param {{ newStart: number, lines: string[] }[]} hunks 按文件顺序的改动处。
 * @returns {{ ok: true, lines: string[] } | { ok: false, mismatch: true }} 成功时的行数组；对不上时 mismatch。
 */
export function reverseHunks(currentLines, hunks) {
  const lines = []
  let end = 0
  for (const hunk of hunks) {
    const { oldSide, newSide } = hunkSides(hunk)
    const at = newSide.length ? locateSide(currentLines, newSide, hunk.newStart - 1, hunk)
      : currentLines.length === 0 && hunks.length === 1 ? 0 : undefined
    if (at === undefined || at < end) return { ok: false, mismatch: true }
    for (let i = end; i < at; i++) lines.push(currentLines[i])
    for (const line of oldSide) lines.push(line)
    end = at + newSide.length
  }
  for (let i = end; i < currentLines.length; i++) lines.push(currentLines[i])
  return { ok: true, lines }
}
