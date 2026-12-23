/** 会话范围：子智能体、侧边对话和用户直接对话的会话，各项功能分别给谁。 */

/**
 * 是不是子智能体会话；普通分叉、rewind 和侧边对话都不算。
 *
 * 决定给模型哪些工具和说明时用它，不用 delegatedSession：侧边对话（官方 client-ui-sidechat）继承主对话的
 * 整段前缀，工具清单少一个，模型服务的前缀缓存就全部作废，在侧边问第一句要按全价重读主对话。
 * @param {{ origin?: string, delegationDepth?: number } | undefined} header 会话头；没有会话（例如不带会话查工具）时传 undefined，按顶层会话算。
 * @returns {boolean} 子智能体会话为 true。
 */
export function subagentSession(header) {
  return header?.origin === 'subagent' || (header?.delegationDepth ?? 0) > 0
}

/**
 * 是不是子智能体或侧边对话；普通分叉和 rewind 仍按普通会话处理。检查点只给顶层会话，用它判断。
 * @param {{ origin?: string, delegationDepth?: number } | undefined} header 会话头；没有会话时传 undefined，按顶层会话算。
 * @returns {boolean} 非顶层会话为 true。
 */
export function delegatedSession(header) {
  return header?.origin === 'side' || subagentSession(header)
}
