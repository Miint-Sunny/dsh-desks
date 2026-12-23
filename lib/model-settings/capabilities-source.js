/**
 * 能力与原厂价格数据的单一共享实现（feat#301、feat#338）：
 * 抓取（models.dev 与 OpenRouter）、归一、原厂标价提取、合并、按提供商地址收窄与结构校验都在这里；
 * 开发时的生成脚本（scripts/model-capabilities.mjs）和运行时的按需现抓模块（capabilities-store.js）都调这一份，不留两份实现。
 * 宿主与脚本用，不打进浏览器包 lib/client.js。
 */
import { isPlainObject } from '../data-dir.js'
import { capabilityKey } from '../model-key.js'
import { endpointKey, generalCapabilities } from './capabilities.js'

/** 两个固定来源：models.dev 有各家原厂平台、编程套餐和 OpenCode；OpenRouter 补 models.dev 没有的模型。 */
export const CAPABILITY_SOURCES = Object.freeze({
  modelsDev: 'https://models.dev/api.json',
  openRouter: 'https://openrouter.ai/api/v1/models',
})

const DEFAULT_ALLOWED_URLS = new Set(Object.values(CAPABILITY_SOURCES))

/** 按需现抓的默认限制（可在 model-settings 行配置中覆盖）。 */
export const DEFAULT_CAPABILITY_FETCH_CONFIG = Object.freeze({
  timeoutMs: 20_000,
  maxBytes: 16 * 1024 * 1024,
  minModels: 1,
})

/**
 * 取 models.dev 的哪些提供商，分三组：各家原厂的平台、编程套餐、OpenCode。同一个模型（capabilityKey 相同）在几家都有时，前面的组为准，同一组里排在前面的为准。
 * 阿里云百炼、火山方舟、腾讯这类原厂平台也托管别家的模型；别家自己的平台排在前面，别家列了的以别家为准。
 * 不取只做托管的（liquid、isoquant 等）、汇总转售的（vercel、kilo 等；OpenRouter 由 openRouterCapabilities 从它自己的接口取）和模型 ID 写法不同的云平台（amazon-bedrock、azure、google-vertex）。
 */
export const TRACKED_PROVIDERS = [
  [
    // 国内
    'minimax-cn', 'minimax', 'zhipuai', 'zai', 'deepseek', 'moonshotai-cn', 'moonshotai', 'xiaomi', 'volcengine', 'byteplus', 'alibaba-cn', 'alibaba',
    'stepfun', 'stepfun-ai', 'tencent-tokenhub', 'sensenova', 'bailing', 'longcat',
    // 国外
    'openai', 'anthropic', 'google', 'xai', 'mistral', 'meta', 'cohere', 'perplexity', 'inception', 'upstage', 'nova',
  ],
  [
    'minimax-cn-coding-plan', 'minimax-coding-plan', 'zhipuai-coding-plan', 'zai-coding-plan', 'kimi-code-plan-cn', 'kimi-code-plan-global',
    'volcengine-coding-plan', 'stepfun-step-plan', 'stepfun-ai-step-plan', 'alibaba-coding-plan-cn', 'alibaba-token-plan-cn', 'tencent-token-plan', 'xiaomi-token-plan-cn',
  ],
  ['opencode-go', 'opencode'],
]

/**
 * 原厂自己的平台：models.dev 的提供商 → 原厂（canonical_model_id 的前缀）。按 TRACKED_PROVIDERS 第一组的顺序取，同一家的国内平台排在国际平台前面，所以国产模型取国内标价。
 * 托管、转售别家模型的平台（阿里云百炼上的 DeepSeek、OpenCode、OpenRouter）的价格不取。
 */
export const MAKER_PLATFORMS = Object.freeze({
  'minimax-cn': 'minimax', minimax: 'minimax',
  zhipuai: 'zhipuai', zai: 'zhipuai',
  deepseek: 'deepseek',
  'moonshotai-cn': 'moonshotai', moonshotai: 'moonshotai',
  xiaomi: 'xiaomi',
  volcengine: 'bytedance-seed', byteplus: 'bytedance-seed',
  'alibaba-cn': 'alibaba', alibaba: 'alibaba',
  stepfun: 'stepfun', 'stepfun-ai': 'stepfun',
  'tencent-tokenhub': 'tencent',
  sensenova: 'sensenova',
  bailing: 'inclusionai',
  longcat: 'meituan',
  openai: 'openai', anthropic: 'anthropic', google: 'google', xai: 'xai', mistral: 'mistral', meta: 'meta',
  cohere: 'cohere', perplexity: 'perplexity', inception: 'inception', upstage: 'upstage', nova: 'amazon',
})

/** 推理档位的值到 DSH 档位：none 是关思考。models.dev 的 effort 档位和 OpenRouter 的 supported_efforts 用同一套值。 */
const LEVELS = { none: 'off', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }
const DSH_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
const VALID_CURRENCIES = new Set(['USD', 'CNY'])
const VALID_PRICE_KEYS = new Set(['cur', 'rates', 'tiers', 'from', 'source', 'freeUntil'])

const positive = value => Number.isSafeInteger(value) && value > 0
const validRate = value => typeof value === 'number' && Number.isFinite(value) && value >= 0
const validPriceTuple = value => Array.isArray(value) && (value.length === 3 || value.length === 4) && value.every(validRate)
export const validIsoDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
  && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value

/** 某家的窗口不到原模型的这个比例才算收窄（endpointNarrowings）。 */
const NARROWER_WINDOW = 0.9

/** 输入类型只留文本和图片，按文本、图片的顺序；没有文本时 undefined。 */
function inputTypes(list) {
  const types = ['text', 'image'].filter(type => Array.isArray(list) && list.includes(type))
  return types.includes('text') ? types : undefined
}

/** 档位值换成 DSH 档位；只有关思考（none）或一个都认不出时 undefined。 */
function effortLevels(values) {
  if (values.some(value => typeof value !== 'string')) throw makeError('invalid reasoning effort', 'validation')
  const efforts = Object.fromEntries(values.filter(value => Object.hasOwn(LEVELS, value)).map(value => [LEVELS[value], value]))
  return Object.keys(efforts).some(level => level !== 'off') ? efforts : undefined
}

/** 去掉值为 undefined 的字段；一项都没有时 undefined。 */
function present(fields) {
  const out = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
  return Object.keys(out).length === 0 ? undefined : out
}

/**
 * 一个 models.dev 模型换成能力字段。推理档位只取 effort 一种：只能开关（toggle）、按 token 预算（budget_tokens）的不给档位。
 * @param {object} model models.dev 的模型。
 * @returns {{contextWindow?: number, maxTokens?: number, input?: string[], reasoningEfforts?: Record<string, string>} | undefined} 能力；一项都没有时 undefined。
 */
export function normalizeModel(model) {
  if (!isPlainObject(model)) return undefined
  const effort = (Array.isArray(model.reasoning_options) ? model.reasoning_options : []).find(option => option?.type === 'effort')
  return present({
    contextWindow: positive(model.limit?.context) ? model.limit.context : undefined,
    maxTokens: positive(model.limit?.output) ? model.limit.output : undefined,
    input: inputTypes(model.modalities?.input),
    reasoningEfforts: model.reasoning === true && Array.isArray(effort?.values) ? effortLevels(effort.values) : undefined,
  })
}

/**
 * OpenRouter 接口（/api/v1/models）的一个模型换成能力字段：窗口取 context_length，最大输出取 top_provider.max_completion_tokens，推理档位取 reasoning.supported_efforts（none 是关思考）。
 * @param {object} model OpenRouter 的模型。
 * @returns {{contextWindow?: number, maxTokens?: number, input?: string[], reasoningEfforts?: Record<string, string>} | undefined} 能力；一项都没有时 undefined。
 */
export function normalizeOpenRouterModel(model) {
  if (!isPlainObject(model)) return undefined
  const efforts = model.reasoning?.supported_efforts
  return present({
    contextWindow: positive(model.context_length) ? model.context_length : undefined,
    maxTokens: positive(model.top_provider?.max_completion_tokens) ? model.top_provider.max_completion_tokens : undefined,
    input: inputTypes(model.architecture?.input_modalities),
    reasoningEfforts: Array.isArray(efforts) ? effortLevels(efforts) : undefined,
  })
}

/**
 * 按顺序取模型，键是 capabilityKey（和查表用的一样），同一个键先取到的为准。
 * 冒号后是路由标记（:free、:extended），查表时会去掉再查，所以带冒号的不单独存：排在所有不带冒号的后面，按去掉冒号后的键补空缺（OpenRouter 只列了 baidu/ernie-5.5-flash-preview:free 一条）。
 * @param {object[]} models 模型，先取的在前。
 * @param {(model: object) => object | undefined} normalize 换成能力字段。
 * @param {Record<string, object>} [skip] 这些键已经有了，不取。
 * @returns {Record<string, object>} 按键排序的能力。
 */
function collect(models, normalize, skip = {}) {
  const result = {}
  const keyed = models.filter(model => typeof model?.id === 'string').map(model => ({ model, key: capabilityKey(model.id) }))
  for (const { model, key: full } of [...keyed.filter(item => !item.key.includes(':')), ...keyed.filter(item => item.key.includes(':'))]) {
    const key = full.replace(/:.*$/, '')
    if (key === '' || Object.hasOwn(result, key) || Object.hasOwn(skip, key)) continue
    const fields = normalize(model)
    if (fields !== undefined) result[key] = fields
  }
  return Object.fromEntries(Object.keys(result).sort().map(key => [key, result[key]]))
}

/**
 * models.dev 那一段：按 TRACKED_PROVIDERS 一组一组取，组内先取没标 deprecated 的，再用标了的补空缺。
 * 原厂下架了的模型仍按原厂的数据，不让后面组里还在卖、但限了窗口的（OpenCode Zen 的 qwen3.5-plus 是 262144，阿里云是 1000000）占先。
 * @param {object} api models.dev 的 api.json。
 * @param {ReadonlyArray<readonly string[]>} [groups] 取哪些提供商，分组。
 * @returns {Record<string, object>} 按键排序的能力。
 */
export function modelsDevCapabilities(api, groups = TRACKED_PROVIDERS) {
  const models = groups.flatMap(providers => [false, true].flatMap(deprecated => providers.flatMap(provider =>
    Object.values(api?.[provider]?.models ?? {}).filter(model => (model?.status === 'deprecated') === deprecated))))
  return collect(models, normalizeModel)
}

/**
 * models.dev 的一档价格换成 [输入, 缓存读取, 输出, 缓存写入]：没有缓存读取价的按输入价算，缓存写入只在单独标了正数价时放第四位（没有时按输入价算）。
 * @param {object} cost models.dev 的 cost 或 tiers 里的一项。
 * @returns {number[] | undefined} 美元 / 百万 token；输入或输出价缺了时 undefined。
 */
export function priceTuple(cost) {
  if (!validRate(cost?.input) || !validRate(cost?.output)) return undefined
  const tuple = [cost.input, validRate(cost.cache_read) ? cost.cache_read : cost.input, cost.output]
  if (validRate(cost.cache_write) && cost.cache_write > 0) tuple.push(cost.cache_write)
  return tuple
}

/**
 * 一个模型的原厂官方价：基础价和按上下文长度的档位（tiers：[起点, 价格]，按起点从小到大）。只认 type 为 context 的档位。
 * @param {object} model models.dev 的模型。
 * @param {string} provider 提供商 ID。
 * @returns {{cur: 'USD', rates: number[], tiers?: Array<[number, number[]]>, from: string} | undefined} 价格；没有标价时 undefined。
 */
export function officialPrice(model, provider) {
  const rates = priceTuple(model?.cost)
  if (rates === undefined) return undefined
  const rawTiers = (Array.isArray(model.cost.tiers) ? model.cost.tiers : [])
    .filter(item => item?.tier?.type === 'context' && positive(item.tier.size))
    .map(item => [item.tier.size, priceTuple(item)])
    .filter(([, tuple]) => tuple !== undefined)
    .sort((a, b) => a[0] - b[0])
  const tiers = []
  for (const tier of rawTiers) {
    if (tiers.length === 0 || tier[0] > tiers[tiers.length - 1][0]) tiers.push(tier)
  }
  return tiers.length === 0 ? { cur: 'USD', rates, from: provider } : { cur: 'USD', rates, tiers, from: provider }
}

/**
 * 原厂官方价目表：按 MAKER_PLATFORMS 的顺序（TRACKED_PROVIDERS 第一组里有的）一家一家取，只取这家原厂自己的模型；同一个键（capabilityKey）先取到的为准，先取没标 deprecated 的。
 * @param {object} api models.dev 的 api.json。
 * @param {ReadonlyArray<readonly string[]>} [groups] 取哪些提供商，分组；原厂价只看第一组里列入 MAKER_PLATFORMS 的平台。
 * @returns {Record<string, {cur: 'USD', rates: number[], tiers?: Array<[number, number[]]>, from: string}>} 按键排序的原厂价格。
 */
export function officialPrices(api, groups = TRACKED_PROVIDERS) {
  const providers = (groups[0] ?? []).filter(provider => Object.hasOwn(MAKER_PLATFORMS, provider))
  const result = {}
  for (const deprecated of [false, true]) {
    for (const provider of providers) {
      for (const model of Object.values(api?.[provider]?.models ?? {})) {
        if (typeof model?.id !== 'string' || (model.status === 'deprecated') !== deprecated) continue
        const canonical = typeof model.canonical_model_id === 'string' ? model.canonical_model_id.split('/')[0] : MAKER_PLATFORMS[provider]
        if (canonical !== MAKER_PLATFORMS[provider]) continue
        const key = capabilityKey(model.id)
        if (key === '' || key.includes(':') || Object.hasOwn(result, key)) continue
        const price = officialPrice(model, provider)
        if (price !== undefined) result[key] = price
      }
    }
  }
  return Object.fromEntries(Object.keys(result).sort().map(key => [key, result[key]]))
}

/**
 * OpenRouter 那一段：只取 models.dev 那一段没有的键。
 * @param {object} list OpenRouter 接口的回答（{ data: [...] }）。
 * @param {Record<string, object>} modelsDev models.dev 那一段。
 * @returns {Record<string, object>} 按键排序的能力。
 */
export function openRouterCapabilities(list, modelsDev) {
  return collect(Array.isArray(list?.data) ? list.data : [], normalizeOpenRouterModel, modelsDev)
}

/**
 * 按地址记的收窄：models.dev 里每一家写了 http(s) 地址的提供商，对某个模型的写法比不分提供商的能力窄的地方——原模型能识图、这家只收文本；这家的窗口小一成以上。
 * 窗口差不到一成的（1000000 和 1048576 这种写法差别）不记：比自动压缩在窗口下面留的余量还小。
 * 只记收窄：多报能识图，图片先写进会话、提供商再拒收，这个会话就一直重发同一个不会成功的请求（dsh-llm-pi-ai 的 DEFAULT_INPUT 注释）；多报窗口，自动压缩来不及。
 * 推理档位不记：各家写的档位多半只是同一套参数的不同写法。几家地址的比较键相同（MiniMax 国内线和它的套餐）时合在一起，取更窄的。
 * @param {object} api models.dev 的 api.json。
 * @param {(id: string) => object | undefined} general 不分提供商的能力，用这一版新生成的两段查（generalCapabilities）。
 * @returns {Record<string, Record<string, {input?: string[], contextWindow?: number}>>} 地址比较键（endpointKey）→ 模型键 → 收窄的字段，两层都按键排序。
 */
export function endpointNarrowings(api, general) {
  const result = {}
  for (const provider of Object.values(api ?? {})) {
    const endpoint = endpointKey(provider?.api)
    if (endpoint === undefined) continue
    for (const model of Object.values(provider.models ?? {})) {
      if (typeof model?.id !== 'string') continue
      const key = capabilityKey(model.id)
      const known = key.includes(':') ? undefined : general(model.id)
      const own = known === undefined ? undefined : normalizeModel(model)
      if (own === undefined) continue
      const input = own.input !== undefined && known.input?.includes('image') && !own.input.includes('image') ? own.input : undefined
      const contextWindow = own.contextWindow !== undefined && known.contextWindow !== undefined && own.contextWindow < known.contextWindow * NARROWER_WINDOW ? own.contextWindow : undefined
      if (input === undefined && contextWindow === undefined) continue
      const byModel = result[endpoint] ??= {}
      const before = byModel[key] ?? {}
      const windows = [before.contextWindow, contextWindow].filter(value => value !== undefined)
      byModel[key] = present({ input: before.input ?? input, contextWindow: windows.length === 0 ? undefined : Math.min(...windows) })
    }
  }
  const sorted = object => Object.fromEntries(Object.keys(object).sort().map(key => [key, object[key]]))
  return Object.fromEntries(Object.keys(result).sort().map(endpoint => [endpoint, sorted(result[endpoint])]))
}

/**
 * 两版之间的差别。
 * @param {Record<string, object>} before 上一版。
 * @param {Record<string, object>} after 这一版。
 * @returns {{added: string[], removed: string[], changed: Array<{key: string, fields: string[]}>}} 新增、去掉和字段变了的模型。
 */
export function diffCapabilities(before, after) {
  const fields = (a = {}, b = {}) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(field => JSON.stringify(a[field]) !== JSON.stringify(b[field])).sort()
  return {
    added: Object.keys(after).filter(key => !(key in before)),
    removed: Object.keys(before).filter(key => !(key in after)),
    changed: Object.keys(after).filter(key => key in before).map(key => ({ key, fields: fields(before[key], after[key]) })).filter(item => item.fields.length > 0),
  }
}

function priceComparable(price) {
  if (!isPlainObject(price)) return price
  return { cur: price.cur, rates: price.rates, ...(price.tiers === undefined ? {} : { tiers: price.tiers }) }
}

/**
 * 官方文档那一层和生成的数据说法不一样的字段（以官方文档为准，列出来提醒核对）。官方文档那一层写 null 的字段是有意不预填，合并时不取生成的值，不比。
 * @param {Record<string, object>} models 这一版，两段合在一起。
 * @param {ReadonlyArray<object>} curated CURATED_CAPABILITIES。
 * @returns {Array<{key: string, field: string, curated: unknown, generated: unknown}>} 不一样的字段。
 */
export function curatedConflicts(models, curated) {
  const conflicts = []
  for (const entry of curated) {
    if (entry.provisional) continue
    const keys = [...(entry.ids ?? []).map(capabilityKey), ...Object.keys(models).filter(key => entry.prefixes?.some(prefix => key.startsWith(capabilityKey(prefix))))]
    for (const key of keys) {
      const generated = models[key]
      if (generated === undefined) continue
      for (const field of ['contextWindow', 'maxTokens', 'input', 'reasoningEfforts']) {
        if (entry[field] !== undefined && entry[field] !== null && generated[field] !== undefined && JSON.stringify(entry[field]) !== JSON.stringify(generated[field])) {
          conflicts.push({ key, field, curated: entry[field], generated: generated[field] })
        }
      }
      if (entry.price !== undefined && entry.price !== null && generated.price !== undefined) {
        const left = priceComparable(entry.price), right = priceComparable(generated.price)
        if (JSON.stringify(left) !== JSON.stringify(right)) {
          conflicts.push({ key, field: 'price', curated: left, generated: right })
        }
      }
    }
  }
  return conflicts
}

function makeError(message, code) {
  const error = new Error(message)
  error.code = code
  return error
}

/**
 * 把 models.dev 和 OpenRouter 两份原始 JSON 校验、归一、合并并计算按提供商地址的收窄。
 * 任一来源不是合法对象或未包含有效模型时抛错（code: 'validation'）。
 * @param {unknown} modelsDevApi models.dev 的 JSON 对象。
 * @param {unknown} openRouterList OpenRouter 的 JSON 对象（{ data: [...] }）。
 * @param {{ generated: string, sources?: { modelsDev: string, openRouter: string }, groups?: ReadonlyArray<readonly string[]>, minModels?: number }} options
 * @returns {{ generated: string, modelsDev: { source: string, models: Record<string, object> }, openRouter: { source: string, models: Record<string, object> }, endpoints: { source: string, narrowed: Record<string, Record<string, object>> }, sourceCounts: { modelsDev: number, openRouter: number }, sourceSnapshots: object }}
 */
export function buildCapabilityData(modelsDevApi, openRouterList, {
  generated,
  sources = CAPABILITY_SOURCES,
  groups = TRACKED_PROVIDERS,
  minModels = DEFAULT_CAPABILITY_FETCH_CONFIG.minModels,
} = {}) {
  if (!isPlainObject(modelsDevApi)) throw makeError('models.dev response must be a JSON object', 'validation')
  if (!isPlainObject(openRouterList)) throw makeError('OpenRouter response must be a JSON object', 'validation')
  const rawModelsDev = modelsDevCapabilities(modelsDevApi, groups)
  const prices = officialPrices(modelsDevApi, groups)
  const modelsDev = Object.fromEntries(
    [...new Set([...Object.keys(rawModelsDev), ...Object.keys(prices)])]
      .sort()
      .map(key => {
        const cap = rawModelsDev[key]
        const price = prices[key]
        return [key, price === undefined ? cap : { ...(cap ?? {}), price }]
      }),
  )
  const sourceCounts = {
    modelsDev: Object.keys(modelsDev).length,
    openRouter: Object.keys(openRouterCapabilities(openRouterList, {})).length,
  }
  const modelsDevCount = Object.keys(modelsDev).length
  if (modelsDevCount === 0) {
    throw makeError('models.dev response contained no tracked models', 'validation')
  }
  if (modelsDevCount < minModels) {
    throw makeError(`models.dev response contained only ${modelsDevCount} tracked ${modelsDevCount === 1 ? 'model' : 'models'} (minimum ${minModels})`, 'validation')
  }
  const openRouterItems = Array.isArray(openRouterList.data) ? openRouterList.data : undefined
  if (openRouterItems === undefined || openRouterItems.length === 0) {
    throw makeError('OpenRouter response contained no models list', 'validation')
  }
  const hasUsableOpenRouterModel = openRouterItems.some(item => typeof item?.id === 'string' && capabilityKey(item.id).replace(/:.*$/, '').trim() !== '' && normalizeOpenRouterModel(item) !== undefined)
  if (!hasUsableOpenRouterModel) {
    throw makeError('OpenRouter response contained no valid model entries', 'validation')
  }
  const sourceSnapshots = {
    modelsDev: {
      source: sources.modelsDev, generated, count: sourceCounts.modelsDev, models: modelsDev, narrowed: {},
    },
    openRouter: {
      source: sources.openRouter, generated, count: sourceCounts.openRouter, models: openRouterCapabilities(openRouterList, {}),
    },
  }
  const data = mergeCapabilitySources(sourceSnapshots, generated)
  sourceSnapshots.modelsDev.narrowed = endpointNarrowings(modelsDevApi, id => generalCapabilities(id, data))
  data.endpoints.narrowed = sourceSnapshots.modelsDev.narrowed
  return data
}

/** 两个已判定可采用的原始来源合并去重，原始来源快照仍保留完整模型。 */
export function mergeCapabilitySources(sourceSnapshots, generated) {
  const modelsDev = structuredClone(sourceSnapshots.modelsDev.models)
  const openRouter = {}
  for (const [key, fields] of Object.entries(sourceSnapshots.openRouter.models)) {
    const existing = modelsDev[key]
    if (existing === undefined) openRouter[key] = structuredClone(fields)
    else if (!['contextWindow', 'maxTokens', 'input', 'reasoningEfforts'].some(field => existing[field] !== undefined)) {
      modelsDev[key] = { ...existing, ...structuredClone(fields), supplemented: true }
    }
  }
  return {
    generated,
    modelsDev: { source: sourceSnapshots.modelsDev.source, models: modelsDev },
    openRouter: { source: sourceSnapshots.openRouter.source, models: openRouter },
    endpoints: { source: sourceSnapshots.modelsDev.source, narrowed: structuredClone(sourceSnapshots.modelsDev.narrowed ?? {}) },
    sourceCounts: { modelsDev: sourceSnapshots.modelsDev.count, openRouter: sourceSnapshots.openRouter.count },
    sourceSnapshots,
  }
}

function validPriceEntry(value) {
  if (!isPlainObject(value)) return false
  for (const key of Object.keys(value)) {
    if (!VALID_PRICE_KEYS.has(key)) return false
  }
  if (!VALID_CURRENCIES.has(value.cur)) return false
  if (!validPriceTuple(value.rates)) return false
  if (typeof value.from !== 'string' || value.from.length === 0) return false
  if (value.source !== undefined && (typeof value.source !== 'string' || value.source.length === 0)) return false
  if (value.freeUntil !== undefined && !validIsoDate(value.freeUntil)) return false
  if (value.tiers !== undefined) {
    if (!Array.isArray(value.tiers) || value.tiers.length === 0) return false
    let prev = 0
    for (const tier of value.tiers) {
      if (!Array.isArray(tier) || tier.length !== 2) return false
      const [size, tuple] = tier
      if (!positive(size) || size <= prev || !validPriceTuple(tuple)) return false
      prev = size
    }
  }
  return true
}

function validModelEntry(entry) {
  if (!isPlainObject(entry)) return false
  for (const [key, value] of Object.entries(entry)) {
    if (key === 'contextWindow' || key === 'maxTokens') {
      if (!positive(value)) return false
    } else if (key === 'input') {
      if (!Array.isArray(value) || !value.includes('text') || !value.every(item => item === 'text' || item === 'image')) return false
    } else if (key === 'reasoningEfforts') {
      if (!isPlainObject(value)) return false
      const entries = Object.entries(value)
      if (entries.length === 0 || !entries.some(([level]) => level !== 'off')) return false
      if (!entries.every(([level, wire]) => DSH_LEVELS.has(level) && typeof wire === 'string' && wire.length > 0)) return false
    } else if (key === 'supplemented') {
      if (value !== true || !entry.price || Object.keys(entry).length < 3) return false
    } else if (key === 'price') {
      if (!validPriceEntry(value)) return false
    } else {
      return false
    }
  }
  return Object.keys(entry).length > 0
}

function validNarrowedEntry(entry) {
  if (!isPlainObject(entry)) return false
  for (const [key, value] of Object.entries(entry)) {
    if (key === 'input') {
      if (!Array.isArray(value) || value.length !== 1 || value[0] !== 'text') return false
    } else if (key === 'contextWindow') {
      if (!positive(value)) return false
    } else {
      return false
    }
  }
  return Object.keys(entry).length > 0
}

/**
 * 严格校验一份已落盘或待使用的能力数据集（防损坏缓存或不完整 JSON）。
 * @param {unknown} raw 原始对象。
 * @returns {boolean} 形状合法时 true。
 */
export function isValidCapabilityDataset(raw) {
  if (!isPlainObject(raw)) return false
  if (typeof raw.generated !== 'string' || !Number.isFinite(Date.parse(raw.generated))) return false
  if (raw.refreshedAt !== undefined && (typeof raw.refreshedAt !== 'string' || !Number.isFinite(Date.parse(raw.refreshedAt)))) return false
  for (const name of ['modelsDev', 'openRouter']) {
    const section = raw[name]
    if (!isPlainObject(section) || typeof section.source !== 'string' || section.source.length === 0 || !isPlainObject(section.models)) return false
    for (const entry of Object.values(section.models)) {
      if (!validModelEntry(entry)) return false
    }
  }
  if (Object.keys(raw.modelsDev.models).length === 0) return false
  const endpoints = raw.endpoints
  if (!isPlainObject(endpoints) || typeof endpoints.source !== 'string' || endpoints.source.length === 0 || !isPlainObject(endpoints.narrowed)) return false
  for (const byModel of Object.values(endpoints.narrowed)) {
    if (!isPlainObject(byModel)) return false
    for (const entry of Object.values(byModel)) {
      if (!validNarrowedEntry(entry)) return false
    }
  }
  if (raw.sourceSnapshots !== undefined) {
    if (!isPlainObject(raw.sourceSnapshots)) return false
    for (const name of ['modelsDev', 'openRouter']) {
      const snapshot = raw.sourceSnapshots[name]
      if (!isPlainObject(snapshot) || !isPlainObject(snapshot.models)
        || typeof snapshot.source !== 'string' || !Number.isFinite(Date.parse(snapshot.generated))
        || !Number.isSafeInteger(snapshot.count) || snapshot.count < 0
        || !Object.values(snapshot.models).every(validModelEntry)) return false
      if (name === 'modelsDev' && (!isPlainObject(snapshot.narrowed)
        || Object.values(snapshot.narrowed).some(models => !isPlainObject(models) || !Object.values(models).every(validNarrowedEntry)))) return false
    }
  }
  if (raw.pendingFields !== undefined) {
    if (!isPlainObject(raw.pendingFields)) return false
    for (const [path, value] of Object.entries(raw.pendingFields)) {
      let parts
      try { parts = JSON.parse(path) } catch { return false }
      if (!Array.isArray(parts) || !['modelsDev', 'openRouter'].includes(parts[0]) || !parts.every(part => typeof part === 'string')) return false
      if (parts.length === 3 && parts[2] === 'contextWindow' && positive(value)) continue
      if (parts.length === 3 && parts[2] === 'price' && validPriceEntry(value)) continue
      if (parts.length !== 4 || parts[0] !== 'modelsDev' || parts[3] !== 'contextWindow'
        || !isPlainObject(value) || !positive(value.window) || (value.restriction !== null && !positive(value.restriction))) return false
    }
  }
  return true
}

/**
 * 带地址白名单、超时、响应体大小上限与 JSON 根对象校验的拉取函数。
 * 默认白名单只有 CAPABILITY_SOURCES 中的两个固定地址，拒绝任意其他地址。
 * @param {string} url 要抓取的地址。
 * @param {{ timeoutMs?: number, maxBytes?: number, fetchImpl?: typeof fetch, signal?: AbortSignal, allowedUrls?: ReadonlySet<string>, userAgent?: string, label?: string }} [options]
 * @returns {Promise<Record<string, unknown>>} 解析后的 JSON 根对象。
 */
export async function fetchJsonBounded(url, {
  timeoutMs = DEFAULT_CAPABILITY_FETCH_CONFIG.timeoutMs,
  maxBytes = DEFAULT_CAPABILITY_FETCH_CONFIG.maxBytes,
  fetchImpl = globalThis.fetch,
  signal,
  allowedUrls = DEFAULT_ALLOWED_URLS,
  userAgent = 'dsh-workbench-model-capabilities',
  label,
} = {}) {
  if (typeof url !== 'string' || !allowedUrls.has(url)) {
    throw makeError(`disallowed capability source URL: ${String(url)}`, 'disallowed')
  }
  let parsedUrl
  try {
    parsedUrl = new URL(url)
  } catch {
    throw makeError(`invalid capability source URL: ${url}`, 'disallowed')
  }
  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
    throw makeError(`unsupported protocol for capability source URL: ${url}`, 'disallowed')
  }
  const sourceLabel = label ?? parsedUrl.hostname
  const controller = new AbortController()
  let timedOut = false
  const onCallerAbort = () => controller.abort(signal?.reason)
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason)
    else signal.addEventListener('abort', onCallerAbort, { once: true })
  }
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  timer.unref?.()

  try {
    let response
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers: { accept: 'application/json', 'user-agent': userAgent },
        redirect: 'error',
        signal: controller.signal,
      })
    } catch (error) {
      if (timedOut) throw makeError(`${sourceLabel} request timed out after ${timeoutMs}ms`, 'timeout')
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : ''
      const detail = error instanceof Error ? error.message : String(error)
      const combined = cause && !detail.includes(cause) ? `${detail} (${cause})` : detail
      const code = /redirect/i.test(combined) ? 'disallowed' : 'network'
      throw makeError(`${sourceLabel} fetch failed: ${combined}`, code)
    }

    if (response.redirected === true || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel?.().catch(() => {})
      throw makeError(`${sourceLabel} redirect is not allowed`, 'disallowed')
    }
    if (typeof response.url === 'string' && response.url !== '' && !allowedUrls.has(response.url)) {
      await response.body?.cancel?.().catch(() => {})
      throw makeError(`disallowed capability response URL: ${response.url}`, 'disallowed')
    }

    if (!response.ok) {
      await response.body?.cancel?.().catch(() => {})
      throw makeError(`${sourceLabel} returned HTTP ${response.status}`, 'http')
    }

    const contentLength = response.headers?.get?.('content-length')
    if (contentLength !== null && contentLength !== undefined && /^\d+$/.test(contentLength.trim()) && Number(contentLength) > maxBytes) {
      await response.body?.cancel?.().catch(() => {})
      throw makeError(`${sourceLabel} response exceeds size limit (${maxBytes} bytes)`, 'size')
    }

    let rawText
    try {
      if (response.body && typeof response.body.getReader === 'function') {
        const reader = response.body.getReader()
        const chunks = []
        let total = 0
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            const chunk = value instanceof Uint8Array ? value : new Uint8Array(value)
            total += chunk.byteLength
            if (total > maxBytes) {
              await reader.cancel().catch(() => {})
              controller.abort()
              throw makeError(`${sourceLabel} response exceeds size limit (${maxBytes} bytes)`, 'size')
            }
            chunks.push(chunk)
          }
        } finally {
          reader.releaseLock?.()
        }
        rawText = Buffer.concat(chunks, total).toString('utf8')
      } else {
        const buffer = Buffer.from(await response.arrayBuffer())
        if (buffer.byteLength > maxBytes) {
          throw makeError(`${sourceLabel} response exceeds size limit (${maxBytes} bytes)`, 'size')
        }
        rawText = buffer.toString('utf8')
      }
    } catch (error) {
      if (error?.code === 'size') throw error
      if (timedOut) throw makeError(`${sourceLabel} request timed out after ${timeoutMs}ms`, 'timeout')
      throw makeError(`${sourceLabel} stream read failed: ${error instanceof Error ? error.message : String(error)}`, 'network')
    }

    let parsed
    try {
      parsed = JSON.parse(rawText)
    } catch (error) {
      throw makeError(`${sourceLabel} returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`, 'json')
    }
    if (!isPlainObject(parsed)) {
      throw makeError(`${sourceLabel} JSON root must be an object`, 'json')
    }
    return parsed
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onCallerAbort)
  }
}

/**
 * 按需从 models.dev 和 OpenRouter 现抓最新能力数据并完成校验、归一、合并和收窄。
 * 任一来源失败都会立即中止另一个请求并抛错。
 * @param {{ timeoutMs?: number, maxBytes?: number, minModels?: number, sources?: { modelsDev: string, openRouter: string }, fetchImpl?: typeof fetch, signal?: AbortSignal, now?: () => number, userAgent?: string }} [options]
 * @returns {Promise<{ generated: string, source: 'live', modelsDev: { source: string, models: Record<string, object> }, openRouter: { source: string, models: Record<string, object> }, endpoints: { source: string, narrowed: Record<string, Record<string, object>> } }>}
 */
export async function fetchLiveCapabilities({
  timeoutMs = DEFAULT_CAPABILITY_FETCH_CONFIG.timeoutMs,
  maxBytes = DEFAULT_CAPABILITY_FETCH_CONFIG.maxBytes,
  minModels = DEFAULT_CAPABILITY_FETCH_CONFIG.minModels,
  sources,
  fetchImpl = globalThis.fetch,
  signal,
  now = () => Date.now(),
  userAgent = 'dsh-workbench-model-capabilities',
} = {}) {
  const targets = sources ?? CAPABILITY_SOURCES
  const allowedUrls = sources === undefined
    ? DEFAULT_ALLOWED_URLS
    : new Set([targets.modelsDev, targets.openRouter])
  const shared = new AbortController()
  const onCallerAbort = () => shared.abort(signal?.reason)
  if (signal) {
    if (signal.aborted) shared.abort(signal.reason)
    else signal.addEventListener('abort', onCallerAbort, { once: true })
  }
  try {
    const common = { timeoutMs, maxBytes, fetchImpl, signal: shared.signal, allowedUrls, userAgent }
    let firstError
    const onFail = (error) => {
      if (firstError === undefined) firstError = error
      shared.abort()
      throw error
    }
    const [mdResult, orResult] = await Promise.allSettled([
      fetchJsonBounded(targets.modelsDev, { ...common, label: 'models.dev' }).catch(onFail),
      fetchJsonBounded(targets.openRouter, { ...common, label: 'OpenRouter' }).catch(onFail),
    ])
    if (firstError !== undefined) throw firstError
    const modelsDevApi = mdResult.value
    const openRouterList = orResult.value
    const generated = new Date(now()).toISOString()
    const dataset = buildCapabilityData(modelsDevApi, openRouterList, {
      generated,
      sources: CAPABILITY_SOURCES,
      minModels,
    })
    return {
      generated: dataset.generated,
      source: 'live',
      modelsDev: dataset.modelsDev,
      openRouter: dataset.openRouter,
      endpoints: dataset.endpoints,
      sourceSnapshots: dataset.sourceSnapshots,
      sourceCounts: dataset.sourceCounts,
    }
  } finally {
    signal?.removeEventListener('abort', onCallerAbort)
  }
}
