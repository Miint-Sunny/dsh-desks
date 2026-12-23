/**
 * 目录外模型的能力数据（feat#290）：「获取可用模型」添加只有提供商公布、安装包目录里没有的模型时，预填上下文窗口、输入类型和推理档位；最大输出只查不预填，原因见 withKnownCapabilities。
 * 两层：CURATED_CAPABILITIES 按各家官方文档整理，核对过的条目冲突时为准；标 provisional 的暂定条目在生成表收录同一模型时让位。GENERATED_CAPABILITIES 由 `scripts/model-capabilities.mjs update` 从 models.dev（各家原厂平台、编程套餐、OpenCode）和 OpenRouter 的模型列表生成，补其余模型和官方文档没写的字段。
 * 按模型 ID 查，不分大小写，忽略「厂商/」前缀，所以同一个模型经别的提供商（如 OpenCode Go 的 `minimax-m4`）也用同一条；带上提供商的 API 地址时，再按这家在 models.dev 里的写法收窄（不识图、窗口更小）。
 * 推理档位只放能直接发出的值：只能开关、按 token 预算的模型不预填档位；能关思考但没有明确「关」的参数值时不放 off。官方文档那一层的 reasoningEfforts 写 null 表示不预填档位（models.dev 有也不用）。
 * 网页端与宿主共用这一份：构建时拼进 lib/client.js（scripts/build-client.mjs 的 ORDER），宿主用量统计也通过 officialPriceFor 读取原厂官方 API 标价；「设置」小包带全部 `lib/model-settings/`，「用量」小包只共用能力与价格数据及单缓存四个文件（test/build-packs.test.mjs）。
 */
import { canonicalVersion, capabilityKey, capabilityKeys } from '../model-key.js'
import { GENERATED_CAPABILITIES } from './capabilities-generated.js'

/** 五档全开、不能关思考：MiniMax M4、M3.1-Flash。 */
const CAPABILITY_FIVE_LEVELS = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }
/** low、high、max 三档：智谱 glm-5.3 起、DeepSeek V4 系列、Kimi K3 系列。 */
const CAPABILITY_THREE_LEVELS = { low: 'low', high: 'high', max: 'max' }
/** 六档（minimal 到 max），不能关思考（传 none 返回 400）：Meta Muse Ember、Muse Wonder、Muse Spark 1.3 标准版。 */
const CAPABILITY_MUSE_SIX_LEVELS = { minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }
/** 五档（minimal 到 xhigh），不能关思考且不支持 max：Meta Muse Spark 1.3 Contributor、1.2（含 Contributor）、1.1。 */
const CAPABILITY_MUSE_FIVE_LEVELS = { minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' }
/** 四档（low 到 xhigh）：Meta 开源权重 Muse Spark Open、Muse Glimmer。 */
const CAPABILITY_MUSE_OPEN_LEVELS = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' }

/**
 * 按官方文档整理的条目，早期对照表见 docs/research/model-settings-04-推理参数官方文档对照.md（每条均带官方出处链接 source 和核对日期 checked）。
 * ids 是完整的模型 ID；prefixes 用于带日期后缀的 ID（火山方舟的 doubao-seed-2-1-pro-260915）。只写文档明确写了的字段，其余由生成的那一层补。
 * price（可选）为原厂官方 API 标价：{ cur: 'USD' | 'CNY', rates: [输入, 缓存读取, 输出, 缓存写入?], tiers?: [[起点, rates]], from, source, checked, freeUntil? }；免费期模型按正式版标价并用 freeUntil 标免费期截止日。
 * @type {ReadonlyArray<{ids?: string[], prefixes?: string[], contextWindow?: number, maxTokens?: number, input?: string[], reasoningEfforts?: Record<string, string> | null, price?: {cur: 'USD' | 'CNY', rates: number[], tiers?: Array<[number, number[]]>, from: string, source: string, checked: string, freeUntil?: string} | null, source: string, checked: string}>}
 */
export const CURATED_CAPABILITIES = [
  { ids: ['MiniMax-M4', 'MiniMax-M3.1-Flash'], contextWindow: 1000000, input: ['text', 'image'], reasoningEfforts: CAPABILITY_FIVE_LEVELS, source: 'https://platform.minimax.cn/docs/api-reference/text-openai-api.md', checked: '2026-12-05' },
  { ids: ['glm-5.4', 'glm-5.3-flash', 'glm-5.3-flashx'], contextWindow: 1000000, maxTokens: 131072, input: ['text', 'image'], reasoningEfforts: CAPABILITY_THREE_LEVELS, source: 'https://docs.bigmodel.cn/cn/guide/capabilities/thinking', checked: '2026-12-05' },
  { ids: ['glm-5.3'], contextWindow: 1000000, maxTokens: 131072, reasoningEfforts: CAPABILITY_THREE_LEVELS, source: 'https://docs.bigmodel.cn/cn/guide/capabilities/thinking', checked: '2026-12-05' },
  // none 关思考；minimal 也关，不单列。
  { ids: ['glm-5.2'], contextWindow: 1000000, maxTokens: 131072, reasoningEfforts: { off: 'none', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }, source: 'https://docs.bigmodel.cn/cn/guide/capabilities/thinking', checked: '2026-12-05' },
  { ids: ['glm-5.1', 'glm-5', 'glm-5-turbo', 'glm-4.6', 'glm-4.7'], contextWindow: 200000, maxTokens: 131072, source: 'https://docs.bigmodel.cn/cn/guide/start/model-overview', checked: '2026-12-05' },
  // 关思考要用 thinking.type，不是档位值，所以不放 off。官方写「384K」，按 384000 算，宁可小一点。models.dev 未收录 deepseek-v4.1-flash 的标价，这里按官方英文价目补齐（与 models.dev 中 deepseek-flash / deepseek-v4-flash 同口径；用量统计仍优先命中 usage.json 默认的 DeepSeek 人民币高峰/闲时正则）。
  { ids: ['deepseek-v4.1-flash', 'deepseek-flash', 'deepseek-v4-flash'], contextWindow: 1000000, maxTokens: 384000, input: ['text', 'image'], reasoningEfforts: CAPABILITY_THREE_LEVELS, price: { cur: 'USD', rates: [0.15, 0.003, 0.6], from: 'deepseek', source: 'https://api-docs.deepseek.com/quick_start/pricing', checked: '2026-12-10' }, source: 'https://api-docs.deepseek.com/zh-cn/guides/thinking_mode', checked: '2026-12-05' },
  { ids: ['deepseek-v4-pro'], contextWindow: 1000000, maxTokens: 384000, input: ['text'], reasoningEfforts: CAPABILITY_THREE_LEVELS, source: 'https://api-docs.deepseek.com/zh-cn/guides/thinking_mode', checked: '2026-12-05' },
  { ids: ['kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k3'], contextWindow: 1000000, input: ['text', 'image'], reasoningEfforts: CAPABILITY_THREE_LEVELS, source: 'https://platform.kimi.com/docs/guide/use-kimi-k3-model', checked: '2026-12-05' },
  // 官方文档未列 kimi-k3.1-pro-prime，暂按同系列 K3 记录；生成表收录时采用生成表。
  { ids: ['kimi-k3.1-pro-prime'], provisional: true, contextWindow: 1000000, input: ['text', 'image'], reasoningEfforts: CAPABILITY_THREE_LEVELS, source: 'https://platform.kimi.com/docs/guide/use-kimi-k3-model', checked: '2026-12-05' },
  // Kimi Coding Plan 模型别名（models.dev kimi-code-plan-cn 标明 canonical_model_id 分别对应月之暗面国内平台的 kimi-k3 / kimi-k3.1-pro / kimi-k3.1-pro-highspeed / kimi-k2.7-code-highspeed，按官方人民币原价记录，能力仍由生成层保留 k3-256k 等各自窗口）。
  { ids: ['k3', 'k3-256k'], price: { cur: 'CNY', rates: [20, 2, 100, 20], from: 'moonshotai-cn', source: 'https://platform.kimi.com/docs/pricing/chat', checked: '2026-12-10' }, source: 'https://platform.kimi.com/docs/pricing/chat', checked: '2026-12-10' },
  { ids: ['k3.1-pro'], price: { cur: 'CNY', rates: [13, 1.3, 68, 13], from: 'moonshotai-cn', source: 'https://platform.kimi.com/docs/pricing/chat', checked: '2026-12-10' }, source: 'https://platform.kimi.com/docs/pricing/chat', checked: '2026-12-10' },
  { ids: ['k3.1-pro-highspeed'], price: { cur: 'CNY', rates: [26, 1.3, 136, 26], from: 'moonshotai-cn', source: 'https://platform.kimi.com/docs/pricing/chat', checked: '2026-12-10' }, source: 'https://platform.kimi.com/docs/pricing/chat', checked: '2026-12-10' },
  { ids: ['kimi-for-coding-highspeed'], price: { cur: 'CNY', rates: [13, 2.6, 54], from: 'moonshotai-cn', source: 'https://platform.kimi.com/docs/pricing/chat', checked: '2026-12-10' }, source: 'https://platform.kimi.com/docs/pricing/chat', checked: '2026-12-10' },
  // minimal 关思考，none 当 minimal，xhigh、max 当 high，所以只放这四档。
  { prefixes: ['doubao-seed-2-1-', 'doubao-seed-2-0-', 'doubao-seed-evolving'], reasoningEfforts: { off: 'minimal', low: 'low', medium: 'medium', high: 'high' }, source: 'https://docs.volcengine.com/docs/82379/1449737', checked: '2026-12-05' },
  // 千问按 enable_thinking 和 thinking_budget 控制思考，要 compat.thinkingFormat: qwen 才能按档位发；模型行不写 compat，所以不预填档位。
  { prefixes: ['qwen'], reasoningEfforts: null, source: 'https://help.aliyun.com/zh/model-studio/deep-thinking', checked: '2026-12-05' },
  // 阿里云百炼北京区 qwen3.8-27b 官方人民币价（¥3 输入 / ¥0.6 隐式缓存读取 20% / ¥12 输出 / ¥3.75 显式缓存创建 125%，models.dev alibaba-cn 尚未收录）。
  { ids: ['qwen3.8-27b'], price: { cur: 'CNY', rates: [3, 0.6, 12, 3.75], from: 'alibaba-cn', source: 'https://help.aliyun.com/zh/model-studio/model-pricing', checked: '2026-12-10' }, source: 'https://help.aliyun.com/zh/model-studio/model-pricing', checked: '2026-12-10' },
  // Meta Muse Ember（2026-12-10 核对）：1,048,576 上下文、524,288 最大输出、支持图文音视频与 PDF、minimal 到 max 六档（传 none 返回 400）。
  // Ember 1.1 官方免费期为 2026-12-08 至 2026-12-15 23:59 PT，之后按 $0.07 / $0.002 / $0.35 计费（无长上下文分档）；OpenCode Zen 单独列出的 muse-ember-1.1-free 不覆盖其生成表中的 270,000 最大输出。
  { ids: ['muse-ember-1.1'], contextWindow: 1048576, maxTokens: 524288, input: ['text', 'image'], reasoningEfforts: CAPABILITY_MUSE_SIX_LEVELS, price: { cur: 'USD', rates: [0.07, 0.002, 0.35], from: 'meta', source: 'https://dev.meta.ai/docs/pricing-rate-limits', checked: '2026-12-10', freeUntil: '2026-12-15' }, source: 'https://dev.meta.ai/docs/muse-ember', checked: '2026-12-10' },
  { ids: ['muse-ember-1.1-free'], contextWindow: 1048576, input: ['text', 'image'], reasoningEfforts: CAPABILITY_MUSE_SIX_LEVELS, price: { cur: 'USD', rates: [0.07, 0.002, 0.35], from: 'meta', source: 'https://dev.meta.ai/docs/pricing-rate-limits', checked: '2026-12-10', freeUntil: '2026-12-15' }, source: 'https://dev.meta.ai/docs/muse-ember', checked: '2026-12-10' },
  // Ember 1.0（及 OpenRouter 上指向 1.0 的裸别名 muse-ember）：200K 以内 $0.10 / $0.004 / $0.50，超过 200K $0.30 / $0.012 / $1.50。
  { ids: ['muse-ember-1.0', 'muse-ember'], contextWindow: 1048576, maxTokens: 524288, input: ['text', 'image'], reasoningEfforts: CAPABILITY_MUSE_SIX_LEVELS, price: { cur: 'USD', rates: [0.1, 0.004, 0.5], tiers: [[200000, [0.3, 0.012, 1.5]]], from: 'meta', source: 'https://dev.meta.ai/docs/pricing-rate-limits', checked: '2026-12-10' }, source: 'https://dev.meta.ai/docs/muse-ember', checked: '2026-12-10' },
  // Meta Muse Wonder（2026-12-10 核对）：1,048,576 上下文、支持图文音视频与 PDF、minimal 到 max 六档（传 none 返回 400）；官方文档未写最大输出，由生成层补。
  { ids: ['muse-wonder-1.0', 'muse-wonder'], contextWindow: 1048576, input: ['text', 'image'], reasoningEfforts: CAPABILITY_MUSE_SIX_LEVELS, price: { cur: 'USD', rates: [4, 0.2, 20], from: 'meta', source: 'https://dev.meta.ai/docs/pricing-rate-limits', checked: '2026-12-10' }, source: 'https://dev.meta.ai/docs/muse-wonder', checked: '2026-12-10' },
  // Meta Muse Spark（2026-12-10 核对）：全系 1,048,576 上下文、支持图文音视频与 PDF、传 none 返回 400；官方文档明确仅标准版 muse-spark-1.3 支持 max，muse-spark-1.3-contributor 与 1.2/1.1 仅到 xhigh。
  { ids: ['muse-spark-1.3'], contextWindow: 1048576, input: ['text', 'image'], reasoningEfforts: CAPABILITY_MUSE_SIX_LEVELS, source: 'https://dev.meta.ai/docs/muse-spark', checked: '2026-12-10' },
  { ids: ['muse-spark-1.3-contributor', 'muse-spark-1.3-contributor-free', 'muse-spark-1.2', 'muse-spark-1.2-contributor', 'muse-spark-1.2-contributor-free', 'muse-spark-1.1'], contextWindow: 1048576, input: ['text', 'image'], reasoningEfforts: CAPABILITY_MUSE_FIVE_LEVELS, source: 'https://dev.meta.ai/docs/reasoning', checked: '2026-12-10' },
  // Meta 开源权重 Muse 模型（2026-12-10 核对）：Spark Open 1,048,576 上下文、Glimmer 30B 默认 128K（131,072），均支持图文输入与 low/medium/high/xhigh 四档；Meta Model API 不售卖，无官方原厂价。
  { ids: ['muse-spark-open'], contextWindow: 1048576, input: ['text', 'image'], reasoningEfforts: CAPABILITY_MUSE_OPEN_LEVELS, source: 'https://dev.meta.ai/docs/muse-spark-open/settings', checked: '2026-12-10' },
  { ids: ['muse-glimmer-30b', 'muse-glimmer'], contextWindow: 131072, input: ['text', 'image'], reasoningEfforts: CAPABILITY_MUSE_OPEN_LEVELS, source: 'https://dev.meta.ai/docs/muse-glimmer/prompting', checked: '2026-12-10' },
  // Subquadratic SubQ Savant 1.4（2026-12-10 核对）：官方免费期到 2026-12-13，正式版标价 $0.10 输入 / $0.01 缓存读取 / $0.50 输出。
  { ids: ['subq-savant-1.4', 'subq-savant-1.4-free'], price: { cur: 'USD', rates: [0.1, 0.01, 0.5], from: 'subquadratic', source: 'https://subq.ai/', checked: '2026-12-10', freeUntil: '2026-12-13' }, source: 'https://subq.ai/', checked: '2026-12-10' },
  // OpenAI 官方文档核对（2026-12-10）：models.dev 未收录这三个官方 ID；gpt-6-cyber 与 gpt-5.6-cyber 缓存写入按官方 30m write（1.25x，同 models.dev OpenAI 惯例）。gpt-5.6-cyber 最大输入 272K，无长上下文分档。
  { ids: ['gpt-6-cyber'], contextWindow: 1050000, maxTokens: 128000, input: ['text', 'image'], price: { cur: 'USD', rates: [20, 2, 100, 25], tiers: [[272000, [40, 4, 150, 50]]], from: 'openai', source: 'https://developers.openai.com/api/docs/models/gpt-6-cyber', checked: '2026-12-10' }, source: 'https://developers.openai.com/api/docs/models/gpt-6-cyber', checked: '2026-12-10' },
  // 生成层尚未收录，暂按 gpt-6.2-astra 的值记录；生成层收录后可删。
  { ids: ['gpt-6.3-astra'], provisional: true, contextWindow: 1050000, maxTokens: 128000, input: ['text', 'image'], reasoningEfforts: CAPABILITY_FIVE_LEVELS, price: { cur: 'USD', rates: [8, 0.4, 40, 10], tiers: [[272000, [16, 0.8, 60, 20]]], from: 'openai', source: 'https://developers.openai.com/api/docs/models/gpt-6.3-astra', checked: '2026-12-12' }, source: 'https://developers.openai.com/api/docs/models/gpt-6.3-astra', checked: '2026-12-12' },
  { ids: ['gpt-5.6-cyber'], price: { cur: 'USD', rates: [12.5, 1.25, 75, 15.625], from: 'openai', source: 'https://developers.openai.com/api/docs/models/gpt-5.6-cyber', checked: '2026-12-10' }, source: 'https://developers.openai.com/api/docs/models/gpt-5.6-cyber', checked: '2026-12-10' },
  { ids: ['chat-latest'], contextWindow: 400000, maxTokens: 128000, input: ['text', 'image'], price: { cur: 'USD', rates: [5, 0.5, 30], from: 'openai', source: 'https://developers.openai.com/api/docs/models/chat-latest', checked: '2026-12-10' }, source: 'https://developers.openai.com/api/docs/models/chat-latest', checked: '2026-12-10' },
  // Venice 官方文档核对（2026-12-10）：DSH 本机实际在用的无审查变体，models.dev 跟踪名单不含 Venice。
  { ids: ['deepseek-v4-1-flash-1017-uncensored'], contextWindow: 1000000, maxTokens: 131072, input: ['text', 'image'], reasoningEfforts: { off: 'none', low: 'low', high: 'high', max: 'max' }, price: { cur: 'USD', rates: [0.33, 0.00825, 1.32], from: 'venice', source: 'https://docs.venice.ai/pricing.md', checked: '2026-12-10' }, source: 'https://docs.venice.ai/models/deepseek-v4-1-flash-1017-uncensored', checked: '2026-12-10' },
  { ids: ['deepseek-v4-1-flash-uncensored'], contextWindow: 1000000, maxTokens: 131072, input: ['text', 'image'], reasoningEfforts: { off: 'none', low: 'low', high: 'high', max: 'max' }, price: { cur: 'USD', rates: [0.33, 0.00825, 1.32], from: 'venice', source: 'https://docs.venice.ai/pricing.md', checked: '2026-12-10' }, source: 'https://docs.venice.ai/models/deepseek-v4-1-flash-uncensored', checked: '2026-12-10' },
  { ids: ['glm-5-3-flash-uncensored'], contextWindow: 1048576, maxTokens: 131072, input: ['text', 'image'], reasoningEfforts: CAPABILITY_THREE_LEVELS, price: { cur: 'USD', rates: [0.165, 0.033, 0.55], from: 'venice', source: 'https://docs.venice.ai/pricing.md', checked: '2026-12-10' }, source: 'https://docs.venice.ai/models/glm-5-3-flash-uncensored', checked: '2026-12-10' },
]

/**
 * 提供商地址的比较键：主机名小写，路径各段小写，去掉版本段（v1、v4、v1beta）、协议段（openai、anthropic）和空段。
 * DSH 的 opencode.ai/inference/go/v1 和 models.dev 的 opencode.ai/inference/go/openai/v1 都是 opencode.ai/inference/go；api.minimax.cn/anthropic 和 api.minimax.cn/anthropic/v1 都是 api.minimax.cn。
 * @param {string | undefined} url 提供商的 API 地址。
 * @returns {string | undefined} 比较键；不是 http(s) 地址时 undefined。
 */
export function endpointKey(url) {
  const text = typeof url === 'string' ? url.trim() : ''
  if (!URL.canParse(text)) return undefined
  const parsed = new URL(text)
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined
  const segments = parsed.pathname.toLowerCase().split('/').filter(segment => segment !== '' && segment !== 'openai' && segment !== 'anthropic' && !/^v\d+[a-z\d]*$/.test(segment))
  return [parsed.host.toLowerCase(), ...segments].join('/')
}

/**
 * 一个模型不分提供商的能力与原厂官方价：官方文档那一层的字段优先，没写的用生成的那一层（models.dev 那一段有的不看 OpenRouter 那一段）。按 capabilityKeys 的顺序查，先查到的键为准，所以中转站的变体（glm-5.3-abliterated:nitro）用原模型的能力和原厂价；变体条目自己写了能力但没单列原厂价时，price 继续沿 capabilityKeys 向原模型回退。
 * @param {string} id 模型 ID。
 * @param {{modelsDev?: {source?: string, models?: Record<string, object>}, openRouter?: {source?: string, models?: Record<string, object>}}} [generated] 生成的那一层；生成脚本传这一版新生成的。
 * @returns {{contextWindow?: number, maxTokens?: number, input?: string[], reasoningEfforts?: Record<string, string>, price?: {cur: 'USD' | 'CNY', rates: number[], tiers?: Array<[number, number[]]>, from: string, source?: string, freeUntil?: string}, sources: string[]} | undefined} 能力、原厂价和用到的来源；两层都没有时 undefined。
 */
export function generalCapabilities(id, generated = GENERATED_CAPABILITIES) {
  const dataset = generated ?? GENERATED_CAPABILITIES
  const keys = capabilityKeys(id)
  for (let i = 0; i < keys.length; i++) {
    const found = capabilitiesOfKey(keys[i], dataset, i + 1 < keys.length)
    if (found !== undefined) {
      if (found.price === undefined && capCuratedPrice(keys[i], dataset) !== null) {
        for (let j = i + 1; j < keys.length; j++) {
          const fallbackPrice = capPriceOfKey(keys[j], dataset)
          if (fallbackPrice === null) break
          if (fallbackPrice !== undefined) {
            found.price = fallbackPrice
            break
          }
        }
      }
      return found
    }
  }
  return undefined
}

/** 命中某个键的手写官方条目：精确 ids 命中排在 prefixes 前缀命中前面，逐字段合并（如 qwen3.8-27b 既带官方人民币价，又继承 qwen 前缀的 reasoningEfforts: null）。 */
function capCuratedMatches(key, generated) {
  const generatedHasKey = [generated?.modelsDev, generated?.openRouter].some(section => typeof section?.models === 'object' && section.models !== null && Object.hasOwn(section.models, key))
  const eligible = CURATED_CAPABILITIES.filter(entry => !entry.provisional || !generatedHasKey)
  const exact = eligible.filter(entry => entry.ids?.some(item => capabilityKey(item) === key))
  const prefixed = eligible.filter(entry => entry.prefixes?.some(prefix => key.startsWith(canonicalVersion(prefix))))
  return [...exact, ...prefixed]
}

function capCuratedPrice(key, generated) {
  for (const entry of capCuratedMatches(key, generated)) {
    if (entry.price === null) return null
    if (entry.price !== undefined) return capClonePrice(entry.price, entry.source)
  }
  return undefined
}

function capClonePrice(price, fallbackSource) {
  if (typeof price !== 'object' || price === null) return undefined
  const { checked: _checked, source, rates, tiers, ...rest } = price
  const resolvedSource = source ?? fallbackSource
  return {
    ...rest,
    rates: Array.isArray(rates) ? [...rates] : rates,
    ...(Array.isArray(tiers) ? { tiers: tiers.map(([size, tuple]) => [size, [...tuple]]) } : {}),
    ...(resolvedSource ? { source: resolvedSource } : {}),
  }
}

function capPriceOfKey(key, dataset) {
  const curatedPrice = capCuratedPrice(key, dataset)
  if (curatedPrice !== undefined) return curatedPrice
  const modelsDev = dataset?.modelsDev
  if (modelsDev && typeof modelsDev.models === 'object' && modelsDev.models !== null && Object.hasOwn(modelsDev.models, key) && modelsDev.models[key]?.price !== undefined) {
    return capClonePrice(modelsDev.models[key].price, modelsDev.source)
  }
  return undefined
}

/**
 * 查一个模型的原厂官方 API 标价：先看官方文档核对层（CURATED_CAPABILITIES），再看能力数据的 modelsDev 段；按 capabilityKeys 顺序查，变体沿原模型回退。
 * @param {string | null | undefined} id 模型 ID。
 * @param {object} [data] 能力数据（实时缓存或随包的 GENERATED_CAPABILITIES）。
 * @returns {{cur: 'USD' | 'CNY', rates: number[], tiers?: Array<[number, number[]]>, from: string, source?: string, freeUntil?: string} | undefined} 原厂价克隆副本；无公开价时 undefined。
 */
export function officialPriceFor(id, data = GENERATED_CAPABILITIES) {
  if (typeof id !== 'string' || id.trim() === '') return undefined
  const dataset = data ?? GENERATED_CAPABILITIES
  for (const key of capabilityKeys(id)) {
    const price = capPriceOfKey(key, dataset)
    if (price === null) return undefined
    if (price !== undefined) return price
  }
  return undefined
}

/** 一个查表键的能力，规则同 generalCapabilities；两层都没有时 undefined。 */
function capabilitiesOfKey(key, generated, hasFallback) {
  const matches = capCuratedMatches(key, generated)
  // 键来自提供商的模型列表，用 Object.hasOwn 免得 constructor 这类键查到原型上的东西。
  const section = [generated?.modelsDev, generated?.openRouter].find(part => part && typeof part.models === 'object' && part.models !== null && Object.hasOwn(part.models, key))
  const found = section?.models[key]
  // 前缀只约束系列的通用字段，不能阻止带路由后缀的变体继续查具体型号。
  if (found === undefined && (matches.length === 0 || (hasFallback && !matches.some(entry => entry.ids)))) return undefined
  const { price: foundPrice, supplemented, ...foundFields } = found ?? {}
  const curatedFields = {}
  let curatedPrice
  for (const entry of [...matches].reverse()) {
    const { ids: _ids, prefixes: _prefixes, source: _source, checked: _checked, provisional: _provisional, price, ...fields } = entry
    Object.assign(curatedFields, fields)
    if (price !== undefined) curatedPrice = price === null ? null : capClonePrice(price, entry.source)
  }
  const resolvedPrice = curatedPrice === null
    ? undefined
    : curatedPrice !== undefined
      ? curatedPrice
      : foundPrice !== undefined
        ? capClonePrice(foundPrice, section?.source)
        : undefined
  const sources = [...new Set([...matches.map(entry => entry.source), ...(section?.source ? [section.source] : []), ...(supplemented && generated.openRouter?.source ? [generated.openRouter.source] : [])])]
  const merged = { ...foundFields, ...curatedFields, ...(resolvedPrice !== undefined ? { price: resolvedPrice } : {}), sources }
  if (merged.reasoningEfforts === null) delete merged.reasoningEfforts
  return merged
}

/**
 * 一个模型经某家提供商用时已知的能力：先按 generalCapabilities 查，再按这家的写法收窄（data.endpoints）：原模型能识图、这家只收文本的去掉图片，这家窗口更小的用这家的。
 * 没给地址、或地址的比较键（endpointKey）对不上 models.dev 记的任何一家时不收窄；这家对这个模型的写法按 capabilityKeys 的顺序查，所以这家收窄了原模型，它的变体也收窄。
 * 已核对官方文档的条目盖在传入数据之上，暂定条目按 generalCapabilities 的让位规则处理。
 * @param {string} id 模型 ID。
 * @param {string} [endpoint] 提供商的 API 地址。
 * @param {{modelsDev?: {source?: string, models?: Record<string, object>}, openRouter?: {source?: string, models?: Record<string, object>}, endpoints?: {source?: string, narrowed?: Record<string, Record<string, object>>}}} [data] 能力数据（接口返回的最新数据或随包的 GENERATED_CAPABILITIES）。
 * @returns {{contextWindow?: number, maxTokens?: number, input?: string[], reasoningEfforts?: Record<string, string>, sources: string[]} | undefined} 能力和用到的来源；两层都没有时 undefined。
 */
function endpointRestrictions(map, key) {
  if (Object.hasOwn(map, key)) return map[key]
  const parts = key.split(/([./])/)
  for (const template of Object.keys(map)) {
    if (!template.includes('$')) continue
    const fields = template.split(/([./])/)
    if (parts.length === fields.length && fields.every((field, i) => field === parts[i] ||
      (/^\$(?:\{[a-z0-9_]+\}|%7b[a-z0-9_]+%7d)$/i.test(field) && /^[a-z0-9_-]+$/i.test(parts[i])))) return map[template]
  }
}

export function knownCapabilities(id, endpoint, data = GENERATED_CAPABILITIES) {
  const dataset = data ?? GENERATED_CAPABILITIES
  const general = generalCapabilities(id, dataset)
  const key = endpointKey(endpoint)
  const narrowedMap = dataset.endpoints?.narrowed
  const byModel = general === undefined || key === undefined || typeof narrowedMap !== 'object' || narrowedMap === null ? undefined : endpointRestrictions(narrowedMap, key)
  const modelKey = byModel === undefined ? undefined : capabilityKeys(id).find(item => Object.hasOwn(byModel, item))
  if (modelKey === undefined) return general
  const narrowed = byModel[modelKey]
  return {
    ...general,
    ...(narrowed.input === undefined ? {} : { input: [...narrowed.input] }),
    ...(narrowed.contextWindow === undefined ? {} : { contextWindow: Math.min(narrowed.contextWindow, general.contextWindow ?? narrowed.contextWindow) }),
    sources: [...new Set([...general.sources, ...(dataset.endpoints?.source ? [dataset.endpoints.source] : [])])],
  }
}

/**
 * 给一行补上已知的能力（knownCapabilities，按这家提供商的地址收窄），只补这一行没有的字段。推理档位只补 pi-ai 家族的行（DeepSeek 自己的适配器没有 reasoningEfforts）。
 * 最大输出不补：DSH 把模型行里写的 maxTokens 当作这一行每次请求的输出上限（没点名 maxTokens 的请求都带上），官方自动压缩也按它预留输出。
 * 能力表里的上限是模型的最大输出，照写进去，输出上限接近窗口的模型（Kimi K3 等）切换模型时报错，自动压缩也失效。提供商的列表自己公布的输出上限同样不写入：调用方 adoptCandidate 不采纳候选的 maxTokens（fix#332），只有用户在编辑器里自己填的值会留下。
 * @param {Record<string, unknown>} row 模型行。
 * @param {'pi-ai' | 'deepseek'} family 适配器家族。
 * @param {string} inputKey 这个家族写输入类型的字段名（models.js 的 inputField）。
 * @param {string} [endpoint] 提供商的 API 地址。
 * @param {object} [data] 能力数据，省略时用随包的 GENERATED_CAPABILITIES。
 * @returns {Record<string, unknown>} 补过的行；没有已知能力时就是原来的行。
 */
function capInputKey(family, inputKey) {
  if (inputKey === 'input' || inputKey === 'inputModalities') return inputKey
  return family === 'deepseek' ? 'inputModalities' : 'input'
}

export function withKnownCapabilities(row, family, inputKey, endpoint, data = GENERATED_CAPABILITIES) {
  const known = typeof row.id === 'string' ? knownCapabilities(row.id, endpoint, data) : undefined
  if (known === undefined) return row
  const resolvedInputKey = capInputKey(family, inputKey)
  return {
    ...row,
    ...(row.contextWindow === undefined && known.contextWindow !== undefined ? { contextWindow: known.contextWindow } : {}),
    ...(row[resolvedInputKey] === undefined && known.input !== undefined ? { [resolvedInputKey]: [...known.input] } : {}),
    ...(family === 'pi-ai' && row.reasoningEfforts === undefined && known.reasoningEfforts !== undefined ? { reasoningEfforts: { ...known.reasoningEfforts } } : {}),
  }
}

function capSameInput(current, target) {
  if (!Array.isArray(current) || !Array.isArray(target) || current.length !== target.length) return false
  const left = [...current].sort()
  const right = [...target].sort()
  return left.every((item, index) => item === right[index])
}

function capSameEfforts(current, target) {
  if (typeof current !== 'object' || current === null || Array.isArray(current)) return false
  const leftKeys = Object.keys(current).sort()
  const rightKeys = Object.keys(target).sort()
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every((key, index) => key === rightKeys[index] && current[key] === target[key])
}

function capCloneValue(value) {
  if (Array.isArray(value)) return [...value]
  if (typeof value === 'object' && value !== null) return { ...value }
  return value
}

/**
 * 算一家提供商的模型行按能力数据更新时的改动清单（纯函数，不改原行）。
 * 只比对三种字段：上下文窗口（contextWindow）、输入类型（pi-ai 为 input，deepseek 为 inputModalities）、
 * 推理档位（reasoningEfforts，仅 pi-ai 家族）；maxTokens 永远不出现（options.inputKey 仅接受 'input' | 'inputModalities'，其余值回退按 family 推导）。
 * 能力数据缺失的字段不改、不清空；已经一致的字段不出改动；查不到能力数据的模型单独列在 unknown 中。
 * @param {readonly Record<string, unknown>[]} rows 模型行。
 * @param {object} [data] 能力数据（GET/POST 接口返回的对象，省略时用随包的 GENERATED_CAPABILITIES）。
 * @param {{ provider?: string, endpoint?: string, family?: 'pi-ai' | 'deepseek', inputKey?: 'input' | 'inputModalities' }} [options]
 * @returns {{ changes: Array<{ provider: string, model: string, field: 'contextWindow' | 'input' | 'inputModalities' | 'reasoningEfforts', from: unknown, to: unknown }>, unknown: Array<{ provider: string, model: string }> }}
 */
export function diffModelCapabilities(rows, data = GENERATED_CAPABILITIES, options = {}) {
  const dataset = data ?? GENERATED_CAPABILITIES
  const provider = typeof options?.provider === 'string' ? options.provider : ''
  const family = options?.family === 'deepseek' ? 'deepseek' : 'pi-ai'
  const inputKey = capInputKey(family, options?.inputKey)
  const endpoint = options?.endpoint
  const changes = []
  const unknown = []
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object' || typeof row.id !== 'string' || row.id.trim() === '') continue
    const known = knownCapabilities(row.id, endpoint, dataset)
    if (!known || (known.contextWindow === undefined && known.input === undefined && (family !== 'pi-ai' || known.reasoningEfforts === undefined))) {
      unknown.push({ provider, model: row.id })
      continue
    }
    if (known.contextWindow !== undefined && row.contextWindow !== known.contextWindow) {
      changes.push({ provider, model: row.id, field: 'contextWindow', from: row.contextWindow, to: known.contextWindow })
    }
    if (known.input !== undefined && !capSameInput(row[inputKey], known.input)) {
      changes.push({ provider, model: row.id, field: inputKey, from: capCloneValue(row[inputKey]), to: [...known.input] })
    }
    if (family === 'pi-ai' && known.reasoningEfforts !== undefined && !capSameEfforts(row.reasoningEfforts, known.reasoningEfforts)) {
      changes.push({ provider, model: row.id, field: 'reasoningEfforts', from: capCloneValue(row.reasoningEfforts), to: { ...known.reasoningEfforts } })
    }
  }
  return { changes, unknown }
}
