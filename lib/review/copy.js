/**
 * 改动审阅的回退指代和发给模型的评论消息。消息会出现在对话里，所以跟着界面语言走（locale 缺省中文）。行区间和指代的三个中文说法只写进回退记录；界面按记录里的行区间从词典取字，只有没记行区间的记录原样显示它。
 */

/**
 * 所见改动块的摘要，用来发现预览以后的变化。轮次比较超时会改为全文差异，块下标相同也要核对比较方式、行号和正文。
 * 从局域网的 http 地址打开的网页没有 Web Crypto，所以自己算一个 64 位的普通摘要，不用来防篡改。
 */
export function reviewHunkDigest({ coarse, hunks }, index) {
  const hunk = hunks[index]
  if (!hunk) return undefined
  const { oldStart, oldLines, newStart, newLines, lines } = hunk
  const text = JSON.stringify([coarse === true, oldStart, oldLines, newStart, newLines, lines])
  let high = 0xdeadbeef, low = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    high = Math.imul(high ^ code, 2654435761)
    low = Math.imul(low ^ code, 1597334677)
  }
  high = Math.imul(high ^ (high >>> 16), 2246822507) ^ Math.imul(low ^ (low >>> 13), 3266489909)
  low = Math.imul(low ^ (low >>> 16), 2246822507) ^ Math.imul(high ^ (high >>> 13), 3266489909)
  return [high, low].map(part => (part >>> 0).toString(16).padStart(8, '0')).join('')
}

const reviewCommentHeader = (scope, count) => `Revise ${scope} according to the ${count === 1 ? 'comment' : 'comments'} below:`

/** 评论消息的句子。评论原文、路径和行内容原样插进去。 */
const MESSAGE_COPY = {
  zh: {
    turnHeader: turn => `请按下面的评论修改第 ${turn} 轮的改动：`,
    scopeHeader: scope => `请按下面的评论修改${scope}：`,
    line: line => `第 ${line} 行`,
    oldLine: line => `旧文件第 ${line} 行`,
    detached: where => `${where}（变更前的位置）`,
    reverted: (display, what) => `我已经回退了 ${display} ${what}。`,
    revertedList: '我已经回退了以下改动：',
    undone: (display, what) => `我撤销了对 ${display} ${what}的回退。`,
    undoneList: '我撤销了对以下改动的回退，文件已经变回这一轮结束时的样子：',
    item: (display, what) => `${display} ${what}`,
    scopes: { unstaged: '未暂存的改动', staged: '已暂存的改动', uncommitted: '未提交的改动' },
    branch: name => `分支 ${name}`,
    commit: (where, commits) => `${where} 上提交 ${commits} 的改动`,
    commits: (where, commits) => `${where} 上提交 ${commits} 的改动`,
    base: (where, base) => `${where} 相对 ${base} 的改动`,
    baseWorktree: (where, base) => `${where} 相对 ${base} 的改动（含未提交的修改）`,
  },
  en: {
    turnHeader: (turn, count) => reviewCommentHeader(`the changes from turn ${turn}`, count),
    scopeHeader: reviewCommentHeader,
    line: line => `line ${line}`,
    oldLine: line => `line ${line} of the original file`,
    detached: where => `${where} (location before the changes)`,
    reverted: (display, what) => `I rolled back ${display} (${what}).`,
    revertedList: 'I rolled back these changes:',
    undone: (display, what) => `I undid the rollback of ${display} (${what}).`,
    undoneList: 'I undid the rollback of these changes, so the files are back to how they were at the end of this turn:',
    item: (display, what) => `${display} (${what})`,
    scopes: { unstaged: 'the unstaged changes', staged: 'the staged changes', uncommitted: 'the uncommitted changes' },
    branch: name => `branch ${name}`,
    commit: (where, commits) => `the changes in commit ${commits} on ${where}`,
    commits: (where, commits) => `the changes in commits ${commits} on ${where}`,
    base: (where, base) => `the changes on ${where} compared with ${base}`,
    baseWorktree: (where, base) => `the changes on ${where} compared with ${base} (including uncommitted changes)`,
  },
}

/**
 * 某种语言的评论消息句子。
 * @param {'zh' | 'en'} [locale] 界面语言。
 * @returns {typeof MESSAGE_COPY.zh} 句子。
 */
export function reviewMessageCopy(locale = 'zh') {
  return MESSAGE_COPY[locale]
}

/**
 * 行区间的写法：一行是「第 42 行」，多行是「第 3–7 行」（用长破折号）。
 * @param {{ start: number, end: number }} range 1 起、含两端的行区间。
 * @returns {string} 行区间的文字。
 */
export function rangeText(range) {
  return range.start === range.end ? `第 ${range.start} 行` : `第 ${range.start}–${range.end} 行`
}

/**
 * 一个改动处占的行区间，用来指给用户看。优先用这一轮结束时的行号（审阅页上右栏的行号）；结束时这里是空的（整段被删），用这一轮开始前的行号。
 * @param {{ oldStart: number, oldLines: number, newStart: number, newLines: number }} hunk 改动处。
 * @returns {{ start: number, end: number }} 1 起、含两端的行区间。
 */
export function hunkRange(hunk) {
  if (hunk.newLines > 0) return { start: hunk.newStart, end: hunk.newStart + hunk.newLines - 1 }
  return { start: hunk.oldStart, end: hunk.oldStart + hunk.oldLines - 1 }
}

/**
 * 回退记录和转告里指代一处回退的说法：整文件是「整个文件」，一处是「第 3–7 行这一处」。
 * @param {{ oldStart: number, oldLines: number, newStart: number, newLines: number } | null} hunk 改动处；null 表示整个文件。
 * @returns {string} 指代这处回退的文字。
 */
export function describeRevert(hunk) {
  if (hunk === null) return '整个文件'
  return `${rangeText(hunkRange(hunk))}这一处`
}

/** @param {{display: string, messagePath?: string, line: number, side?: string, detached?: boolean, snippet: string, text: string}[]} comments 要发送的评论。 @param {'zh' | 'en'} [locale] 界面语言。 */
export function reviewCommentEntries(comments, locale) {
  const copy = reviewMessageCopy(locale)
  const sorted = [...comments].sort((a, b) => (a.display < b.display ? -1 : a.display > b.display ? 1 : a.line - b.line))
  return sorted.map((comment, at) => {
    const where = (comment.side === 'old' ? copy.oldLine : copy.line)(comment.line)
    return [
      `${at + 1}. ${comment.messagePath ?? comment.display} ${comment.detached ? copy.detached(where) : where}`,
      `   > ${comment.snippet}`,
      ...comment.text.split('\n').map(line => `   ${line}`),
    ].join('\n')
  }).join('\n\n')
}

/**
 * 把攒下的评论和回退清单拼成一条用户消息。评论按文件和行号排好，带上那几行原文；回退过的地方列在最后，模型就知道文件已经变了。之前报给模型、后来又撤销了的回退也写一句，模型才知道文件又变回来了。
 * @param {object} input 消息的素材。
 * @param {'zh' | 'en'} [input.locale] 界面语言。
 * @param {number} input.turn 轮次号，用在开头。
 * @param {{ display: string, line: number, side?: string, snippet: string, text: string }[]} input.comments 评论：显示路径、行号、差异一侧、那行的原文、评论内容。
 * @param {{ display: string, description: string }[]} input.reverts 回退过的处：显示路径和指代说法。
 * @param {{ display: string, description: string }[]} [input.undoneReverts] 之前报给模型、后来又撤销了的回退。
 * @returns {string | undefined} 消息全文；评论、回退和撤销的回退都为空时是 undefined，调用方不该发。
 */
export function composeReviewMessage({ locale, turn, comments = [], reverts = [], undoneReverts = [] }) {
  const copy = reviewMessageCopy(locale)
  const listed = items => items.map((r, i) => `${i + 1}. ${copy.item(r.display, r.description)}`)
  const revertSentences = reverts.length === 0 ? []
    : reverts.length === 1
      ? [copy.reverted(reverts[0].display, reverts[0].description)]
      : [copy.revertedList, ...listed(reverts)]
  const undoSentences = undoneReverts.length === 0 ? []
    : undoneReverts.length === 1
      ? [copy.undone(undoneReverts[0].display, undoneReverts[0].description)]
      : [copy.undoneList, ...listed(undoneReverts)]
  // 回退清单和撤销说明各成一段，段间空一行；没有评论时直接从这两段里拼。
  const sections = [revertSentences, undoSentences].filter(section => section.length > 0)
  const tail = sections.flatMap((section, at) => (at === 0 ? section : ['', ...section]))
  if (comments.length === 0) {
    return tail.length === 0 ? undefined : tail.join('\n')
  }
  return [
    copy.turnHeader(turn, comments.length),
    '',
    reviewCommentEntries(comments, locale),
    ...(tail.length === 0 ? [] : ['', ...tail]),
  ].join('\n')
}
