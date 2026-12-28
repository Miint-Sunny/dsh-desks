/**
 * dsh-workbench/session-title 行（插件页叫「会话标题」）的宿主端：保留官方首条起名，并登记
 * 轮末的补救和重算、`/retitle`（session-title-provider.js）。这里 import DSH 的五个包，把用到的构造传给提供方模块；
 * 侧栏会话菜单的「重新生成标题」在网页端（src/client/session-title.js）。
 */
import z from '@deepseek-ai/schemastery'
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'
import { deadline } from '@deepseek-ai/dsh-timeout'
import { SessionTitleProviderId, normalizeSessionTitle } from '@deepseek-ai/dsh-session-title'
// 整个命名空间引入：bindSessionTitleModel 从 0.4 才有，按名字引入会让这一行在 0.3 上加载失败。
import * as titleLlm from '@deepseek-ai/dsh-session-title-llm'
import { assertNoLegacyPlugin } from './legacy-plugins.js'
import { DEFAULTS, registerSessionTitle } from './session-title-provider.js'

export const name = '@miint-sunny/dsh-workbench/session-title'
export const inject = ['sessionTitle', 'sessions', 'llm']

const positive = () => z.number().step(1).min(1)

/** 配置表单里各项的说明；DSH 按界面语言取 zh 或 en。 */
const text = (zh, en) => ({ zh, en })

/** 这一行的配置；补丁里不写，用 DEFAULTS 的默认值。 */
export const Config = z.object({
  tailMessages: positive().default(DEFAULTS.tailMessages).description(text(
    '生成标题时读取的最近消息条数（用户和助手的消息都计入），另加首条用户消息',
    'Number of recent messages (yours and the assistant’s) used for the title, along with your first message')),
  refreshEveryPrompts: z.number().step(1).min(0).default(DEFAULTS.refreshEveryPrompts).description(text(
    '按新增的用户文字消息数，在一轮结束时自动更新自动生成的标题；手动修改的标题和子智能体会话不自动更新；0 表示关闭（仍可用 /retitle 或菜单“重新生成标题”手动生成）',
    'Refresh automatically generated titles at the end of a turn after this many new user text messages; manually edited titles and subagent sessions are not updated automatically; 0 turns this off (you can still use /retitle or Regenerate title in the menu)')),
  headMaxChars: positive().default(DEFAULTS.headMaxChars).description(text(
    '首条用户消息最多保留的字符数',
    'Maximum characters kept from your first message')),
  messageMaxChars: positive().default(DEFAULTS.messageMaxChars).description(text(
    '最近对话里每条消息最多保留的字符数',
    'Maximum characters kept from each recent message')),
  maxInputChars: positive().default(DEFAULTS.maxInputChars).description(text(
    '一次请求里对话内容的总字符上限；超出时先舍弃中间的旧消息',
    'Maximum conversation characters per request; older messages in the middle are dropped first')),
  targetWords: positive().default(DEFAULTS.targetWords).description(text(
    '非中日韩语言标题的目标词数',
    'Target word count for titles in languages other than Chinese, Japanese and Korean')),
  targetCjkCharacters: positive().default(DEFAULTS.targetCjkCharacters).description(text(
    '中日韩语言标题的目标字数',
    'Target character count for Chinese, Japanese and Korean titles')),
  maxOutputTokens: positive().default(DEFAULTS.maxOutputTokens).description(text(
    '标题请求的输出 Token 上限，包括模型的推理用量',
    'Output token limit for a title request, including the model’s reasoning tokens')),
  titleEfforts: z.array(z.string()).default([...DEFAULTS.titleEfforts]).description(text(
    '未单独指定标题请求的推理等级时使用：按顺序取模型支持的第一个等级；DSH 0.4 为会话标题显式指定了等级时优先使用该等级；都不支持时使用模型默认等级',
    'Preferred reasoning efforts for title requests: the first level the model supports in the list when no effort is explicitly selected for session titles; DSH 0.4’s explicit choice takes priority; otherwise the model default')),
  timeoutMs: positive().max(600000).default(DEFAULTS.timeoutMs).description(text(
    '单次标题请求超时（毫秒）',
    'Timeout for one title request (milliseconds)')),
  provider: z.string().description(text(
    '可选：固定标题请求用的模型提供商，须与 model 同时设置；不设时，DSH 0.4 及以上使用为“会话标题”选择的辅助模型，较早的版本使用会话当前模型',
    'Optional model provider for title requests; set together with model. By default, DSH 0.4 and later use the auxiliary model chosen for session titles, and earlier versions use the session’s current model')),
  model: z.string().description(text(
    '可选：固定标题请求用的模型 ID，须与 provider 同时设置',
    'Optional model ID for title requests; set together with provider')),
})

/**
 * 注册 session-title 行。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文（已注入 sessionTitle、sessions、llm）。
 * @param {object} config Loader 校验过的配置。
 */
export function apply(ctx, config) {
  assertNoLegacyPlugin('session-title')
  registerSessionTitle(ctx, config, {
    BlockAssembler, createUserMessage, deadline, SessionTitleProviderId, normalizeSessionTitle,
    // 和官方的首条起名共用一项模型设置；配置里固定了模型时不用。
    titleModel: config.provider ? undefined : titleLlm.bindSessionTitleModel?.(ctx),
  })
}
