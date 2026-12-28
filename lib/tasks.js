/**
 * 多步任务用 todo_write，只有需要用户决定时才建议用 wrap_up。
 * 收尾投影从原生工具和 PTC 的日志恢复，兼容早期成果列表和按钮回执。
 * 子智能体通过回复向父会话交付结果，不能使用收尾工具。侧边对话沿用主会话的工具清单。
 * 网页端按 todo/write 记录各轮清单，分页截断时用 todos 投影补当前轮。
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { hideUnavailablePtcBindingPrompts } from './preset-prompt-tools.js'
import { presetLocale } from './preset-locale.js'
import { subagentSession } from './session-scope.js'
import { MAX_ACTION_CHARS, MAX_ACTIONS, MAX_ASK_CHARS, RECAP_TARGET_CHARS, parseWrapUpState, wrapUpArgsOf, wrapUpFold, wrapUpInit, wrapUpView } from './wrapup-state.js'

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
 * 注册 tasks 行：wrap_up 工具、workbenchWrapUp 投影、提示词段。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文。
 */
export function apply(ctx) {
  const topLevel = agent => !subagentSession(agent?.session.header)
  const tools = new AgentToolRegistry()
  const setAgentTools = ({ agent }) => tools.set(agent, topLevel(agent) ? ['wrap_up'] : [])

  ctx.sessionProjections.register({
    key: 'workbenchWrapUp',
    stateSchema: { parse: parseWrapUpState },
    init: () => wrapUpInit(),
    apply: wrapUpFold,
    wire: { viewSchema: { parse: parseWrapUpState }, view: wrapUpView, summary: false },
    // 重放日志，按调用结果还原原生和 PTC 收尾以及旧版按钮点选。
    stateVersion: 5,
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
      title: presetLocale(ctx) === 'en' ? 'Turn summary' : '本轮总结',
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
