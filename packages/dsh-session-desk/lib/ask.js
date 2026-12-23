/**
 * dsh-workbench/ask 行的宿主端：模型中途提问（ask_user_question）的记录。
 *
 * 这一行在宿主只做一件事：登记 workbenchAsk 投影，把每次提问的问题和回答状态按会话记录折叠出来
 * （参数解析、折叠和存档校验在 ask-state.js，纯函数，测试直接跑它）。卡片画在对话末尾、输入框不再
 * 被提问面板接管，都在网页端 src/client/ask.js。
 */
import { registerFeature } from './features.js'
import { askFold, askInit, parseAskState } from './ask-state.js'

export const name = '@miint-sunny/dsh-workbench/ask'
export const inject = ['sessionProjections']

/**
 * 注册 ask 行：功能登记、workbenchAsk 投影。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文。
 */
export function apply(ctx) {
  ctx.effect(() => registerFeature('ask'), '@miint-sunny/dsh-workbench/ask: feature registration')
  ctx.sessionProjections.register({
    key: 'workbenchAsk',
    stateSchema: { parse: parseAskState },
    init: () => askInit(),
    apply: askFold,
    wire: { viewSchema: { parse: parseAskState }, view: (state) => state },
    stateVersion: 1,
  })
}
