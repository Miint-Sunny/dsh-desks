/**
 * workbenchAsk 按调用号记录提问和回答。交互由 DSH 负责，网页端只补充对话中缺少的记录。
 */
import { askFold, askInit, parseAskState } from './ask-state.js'

export const name = '@miint-sunny/dsh-workbench/ask'
export const inject = ['sessionProjections']

/**
 * 注册 ask 行：workbenchAsk 投影。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文。
 */
export function apply(ctx) {
  ctx.sessionProjections.register({
    key: 'workbenchAsk',
    stateSchema: { parse: parseAskState },
    init: () => askInit(),
    apply: askFold,
    wire: { viewSchema: { parse: parseAskState }, view: (state) => state, summary: false },
    stateVersion: 1,
  })
}
