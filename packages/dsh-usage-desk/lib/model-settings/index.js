/**
 * dsh-workbench/model-settings 行的宿主端：注册「检查连接」「获取可用模型」（目录里的提供商）、
 * 「目录协议」「设为默认模型」以及能力数据读取与按需现抓接口（routes.js）。页面在网页端（src/client/model-settings/），
 * 停用的线路按 profile 存到工作台数据目录，生效设置和凭据走 DSH 自己的接口。OpenCode 目录外模型要的会话 ID 请求头在另一行 @miint-sunny/dsh-workbench/opencode-session
 * （opencode-session.js），和页面分开开关。
 */
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'
import { assertNoLegacyPlugin } from '../legacy-plugins.js'
import { DEFAULT_MODEL_SETTINGS_CONFIG, parseModelSettingsConfig } from './capabilities-store.js'
import { registerRoutes } from './routes.js'

export const name = '@miint-sunny/dsh-workbench/model-settings'
export { DEFAULT_MODEL_SETTINGS_CONFIG, parseModelSettingsConfig }

/** Cordis 消费的同步 Standard Schema 行配置：控制能力数据自动刷新、请求限制和上游异常阈值。 */
export const Config = {
  '~standard': {
    version: 1,
    vendor: 'dsh-workbench',
    validate(input = {}) {
      try {
        return { value: parseModelSettingsConfig(input) }
      } catch (error) {
        return { issues: [{ message: error instanceof Error ? error.message : String(error) }] }
      }
    },
  },
}

/**
 * 注册 model-settings 行；启动时不发起任何网络请求。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文。
 * @param {{ capabilitiesRefreshDays?: number, capabilitiesTimeoutMs?: number, capabilitiesMaxBytes?: number, capabilitiesMinModels?: number, capabilitiesMaxModelDropPercent?: number, capabilitiesMaxPriceRatio?: number, capabilitiesMaxContextRatio?: number }} [config] 行配置。
 */
export function apply(ctx, config) {
  const parsed = parseModelSettingsConfig(config)
  assertNoLegacyPlugin('model-settings')
  registerRoutes(ctx, { createUserMessage, BlockAssembler }, { config: parsed })
}
