/**
 * dsh-workbench/tasks 行的宿主端：任务清单和收尾框（计划第 2 项）。
 *
 * - `wrap_up` 工具：有事要用户决定时，模型用它写一个问题和 1–4 个选项，带一两句背景。没有要决定的事就不调用，
 *   总结写在正文里（feat#365：每轮末尾的卡片有内容才出现）。交付的文件用官方的 present，
 *   工具不再收成果列表；旧会话里的成果照样读得出来、显示得出来。
 *   参数校验和投影折叠在同目录 wrapup-state.js（纯函数，测试直接跑它）；回答状态按会话记录判断，在 choice-answer.js。
 * - 任务清单的数据还是官方 todo_write 的 todos 投影，这一行只换显示（网页端）。
 * - 提示词：告诉模型多步任务用 todo_write、有事要决定时调 wrap_up；只在这个会话真能调 wrap_up 时出现，
 *   能用 present 时再加一句交付文件用它。
 *   采用完整系统提示词（complete: true）的预设不会接收全局提示词段。
 * - wrap_up 和提示词不给子智能体；侧边对话和主对话一样有（session-scope.js 写了为什么）。子智能体最后一条非空回复就是交给父会话的结果，
 *   照「总结只写进 wrap_up」做会把结果写进工具参数，父会话拿不到（fix#245）。
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { registerFeature } from './features.js'
import { hideUnavailablePtcBindingPrompts } from './preset-prompt-tools.js'
import { presetLocale } from './preset-locale.js'
import { subagentSession } from './session-scope.js'
import { MAX_ACTION_CHARS, MAX_ACTIONS, MAX_ASK_CHARS, RECAP_TARGET_CHARS, parseWrapUpState, wrapUpArgsOf, wrapUpFold, wrapUpInit } from './wrapup-state.js'

export const name = '@miint-sunny/dsh-workbench/tasks'
export const inject = ['agents', 'tools', 'sessionProjections', 'systemPrompt']

/** wrap_up 工具给模型的说明。 */
const WRAP_UP_DESCRIPTION =
  '只在交回工作、并且有事要用户决定时调用：在这一轮末尾显示一个问题和选项。没有要决定的事就不要调用。用户点选项或输入其他答案时，消息会引用 ask 的问题原文，空一行后是用户的回答。'

/** 提示词段：多步任务用任务清单；总结写在正文里，有事要决定时才收尾，recap 不重复正文（桌面端实测：模型把 recap 又写进了正文）。 */
const PROMPT_TEXT =
  '多步任务先用 todo_write 列出任务清单，每完成一项就更新它。交回工作时，在正文里用两三句说清做了什么、结果如何。只有需要用户决定时才调用 wrap_up：用它的 ask 和 actions 写成一个问题加选项，不要把问题埋在正文里；recap 只写做这个决定需要知道的一两句，不重复正文。没有要用户决定的事就不要调用。'

/** 能用 present 时加的一句：交付的文件由 DSH 的文件卡显示，不在正文或别处再列一遍。 */
const PRESENT_TEXT = '交付给用户的文件用 present 列出，不要在正文里再列一遍。'

/**
 * 注册 tasks 行：功能登记、wrap_up 工具、workbenchWrapUp 投影、提示词段。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文。
 */
export function apply(ctx) {
  ctx.effect(() => registerFeature('tasks'), '@miint-sunny/dsh-workbench/tasks: feature registration')
  const topLevel = agent => !subagentSession(agent?.session.header)
  const tools = new AgentToolRegistry()
  const setAgentTools = ({ agent }) => tools.set(agent, topLevel(agent) ? ['wrap_up'] : [])

  ctx.sessionProjections.register({
    key: 'workbenchWrapUp',
    stateSchema: { parse: parseWrapUpState },
    init: () => wrapUpInit(),
    apply: wrapUpFold,
    wire: { viewSchema: { parse: parseWrapUpState }, view: (state) => state },
    // 4：重放日志，纠正版本 3 回执缺少 rpcId 时按同名文字误判的点选。
    stateVersion: 4,
  })

  tools.register(defineTool({
    name: 'wrap_up',
    description: WRAP_UP_DESCRIPTION,
    parameters: {
      recap: {
        type: 'string',
        required: true,
        description: `做这个决定需要知道的一两句，不重复正文；不超过 ${RECAP_TARGET_CHARS} 字。`,
      },
      ask: {
        type: 'string',
        description: `要用户决定的问题，一句话；不超过 ${MAX_ASK_CHARS} 字。给了 actions 就必填。`,
      },
      actions: {
        type: 'array',
        items: {
          oneOf: [
            { type: 'string' },
            {
              type: 'object',
              additionalProperties: false,
              properties: {
                label: { type: 'string', required: true },
                detail: { type: 'string' },
              },
            },
          ],
        },
        description: `问题的选项，1–${MAX_ACTIONS} 个，第一个是你推荐的；每项写文字，或 {label, detail}（detail 是一行说明）；label 不超过 ${MAX_ACTION_CHARS} 字。只在给了 ask 时使用。`,
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { ok: { type: 'boolean', required: true } },
      },
      render: (args) => [{
        type: 'text',
        text: Array.isArray(args?.actions) && args.actions.length > 0
          ? '已显示总结和选项，用户也可以输入其他答案。'
          : '已显示总结。',
      }],
    },
    execute(args) {
      wrapUpArgsOf(args)
      return Promise.resolve({ ok: true })
    },
    presentCall: (args) => ({
      card: 'generic',
      title: presetLocale(ctx) === 'en' ? 'Wrap-up' : '收尾',
      kind: 'other',
      rawInput: typeof args?.recap === 'string' ? args.recap : '',
    }),
  }))

  ctx.effect(() => ctx.tools.include(tools), 'workbench tasks tools')
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'workbench:tasks',
    order: 2950,
    interpolate: false,
    text: ({ scope, toolStep }) => {
      if (!scope || !tools.getAll(scope).some(tool => tool.name === 'wrap_up')) return ''
      const visible = new Set(ctx.tools.getAll(scope).map(tool => tool.name))
      const prompt = visible.has('present') ? PROMPT_TEXT + PRESENT_TEXT : PROMPT_TEXT
      if (toolStep?.agent === scope) {
        if (toolStep.declarations.some(tool => tool.name === 'run_code')) {
          return visible.has('run_code') ? prompt : ''
        }
        return toolStep.declarations.some(tool => tool.name === 'wrap_up') && visible.has('wrap_up')
          ? prompt : ''
      }
      return visible.has('wrap_up') ? prompt : ''
    },
  }), 'workbench tasks prompt')
  ctx.on('system-prompt/assemble', async (assembly, context, next) =>
    hideUnavailablePtcBindingPrompts(await next(), context, { 'workbench:tasks': ['wrap_up'] }))
  for (const agent of ctx.agents.list()) setAgentTools({ agent })
  ctx.on('agent/created', setAgentTools)
}
