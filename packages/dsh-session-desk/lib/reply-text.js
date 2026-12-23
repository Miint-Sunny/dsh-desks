/**
 * 回复发出去的消息文字：引用的每一行前面加 `> `，空一行，再是回复。和官方输入框提交引用时的写法一样。
 * @param {string} quote 选中的文字。
 * @param {string} body 回复。
 * @returns {string} 消息文字。
 */
export function replyMessageText(quote, body) {
  const quoted = quote.replace(/\r\n?/g, '\n').split('\n').map(line => `> ${line}`).join('\n')
  return `${quoted}\n\n${body.trim()}`
}

/**
 * DSH 把 prompt 的 requestId 原样记到 user/message 的 source.rpcId。只在这里区分入口，
 * 消息正文仍是普通引用。带上轮次和调用，避免同一轮换题时把旧回答记到新卡片上。
 * @param {{turn: number, callId?: string}} entry 收尾条目。
 * @param {boolean} other 是不是自己填的答案。
 * @returns {string} 请求标识前缀，发送时再加随机标识。
 */
export function wrapUpReplyPrefix(entry, other) {
  return `wbwrap:${entry.turn}:${entry.callId ?? ''}:${other ? 'other' : 'pick'}:`
}
