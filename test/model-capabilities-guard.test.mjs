/** 上游过滤先逐来源保留原始快照，再合并去重。异常字段连续两次一致才采用。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { guardCapabilityUpdate } from '../lib/model-settings/capabilities-guard.js'
import { buildCapabilityData } from '../lib/model-settings/capabilities-source.js'
import { knownCapabilities, officialPriceFor, endpointKey } from '../lib/model-settings/capabilities.js'

const LIMITS = { capabilitiesMaxModelDropPercent: 30, capabilitiesMaxPriceRatio: 10, capabilitiesMaxContextRatio: 4 }
const model = (id, context = 100000, value = 1) => ({
  id, limit: { context }, modalities: { input: ['text', 'image'] },
  cost: { input: value, output: value * 2, cache_read: value / 10 },
})

function dataset(mdIds, orIds, { day = '2026-12-01', context = 100000, value = 1 } = {}) {
  return buildCapabilityData({
    openai: { api: 'https://api.openai.com/v1', models: Object.fromEntries(mdIds.map(id => [id, model(id, context, value)])) },
  }, { data: orIds.map(id => ({ id, context_length: 100000, architecture: { input_modalities: ['text', 'image'] } })) }, { generated: day })
}

const guard = (before, after, limits = LIMITS) => guardCapabilityUpdate(before, after, limits).data

test('审查11 首刷采用随包基线，各来源严格不到70%才整份保留', () => {
  const previous = dataset(Array.from({ length: 10 }, (_, i) => `md-${i}`), Array.from({ length: 10 }, (_, i) => `or-${i}`))
  const boundary = guard(previous, dataset(Array.from({ length: 7 }, (_, i) => `md-${i}`), Array.from({ length: 7 }, (_, i) => `or-${i}`), { day: '2026-12-02', context: 120000 }))
  assert.equal(boundary.incompleteRefresh, undefined)
  assert.equal(boundary.modelsDev.models['md-0'].contextWindow, 120000)
  const incoming = dataset(['md-0'], ['or-0'], { day: '2026-12-03', context: 1000000, value: 100 })
  const held = guard(previous, incoming)
  assert.equal(held.incompleteRefresh, true)
  assert.equal(held.generated, previous.generated)
  assert.deepEqual(held.modelsDev.models, previous.modelsDev.models)
  assert.deepEqual(held.openRouter.models, previous.openRouter.models)
})

test('审查12 models.dev拒收前保留OpenRouter原始快照，跨源去重不丢p', () => {
  const previous = dataset(['md-a', 'md-b', 'md-c'], ['p', 'q', 'r'])
  const next = dataset(['p'], ['p', 'q', 'r'], { day: '2026-12-02' })
  const held = guard(previous, next)
  assert.equal(held.incompleteRefresh, true)
  for (const id of ['p', 'q', 'r']) assert.ok(knownCapabilities(id, undefined, held), id)
  assert.ok(held.sourceSnapshots.openRouter.models.p)
  assert.equal(held.sourceCounts.openRouter, 3)
})

test('审查第三处变异 只有OpenRouter大跌时保留该源且models.dev正常更新', () => {
  const previous = dataset(['md-a', 'md-b', 'md-c'], ['p', 'q', 'r'])
  const next = dataset(['md-a', 'md-b', 'md-c', 'md-new'], ['x'], { day: '2026-12-02', context: 130000 })
  const held = guard(previous, next)
  assert.equal(held.incompleteRefresh, true)
  assert.equal(held.modelsDev.models['md-a'].contextWindow, 130000)
  for (const id of ['p', 'q', 'r']) assert.ok(held.openRouter.models[id], id)
  assert.equal(held.openRouter.models.x, undefined)
})

test('单字段到达倍率边界先保留旧值，下一次成功还相同采用，重启可序列化恢复', () => {
  const previous = dataset(['alpha', 'beta', 'gamma'], ['router'])
  const incoming = dataset(['alpha', 'beta', 'gamma'], ['router'], { day: '2026-12-02', context: 400000, value: 10 })
  const first = guard(previous, incoming)
  assert.equal(first.modelsDev.models.alpha.contextWindow, 100000)
  assert.deepEqual(first.modelsDev.models.alpha.price, previous.modelsDev.models.alpha.price)
  const second = guard(JSON.parse(JSON.stringify(first)), { ...incoming, generated: '2026-12-03' })
  assert.equal(second.modelsDev.models.alpha.contextWindow, 400000)
  assert.equal(second.modelsDev.models.alpha.price.rates[0], 10)
  assert.equal(second.incompleteRefresh, undefined)
})

test('审查11 中间一轮缺报价格保持旧价，后续百倍报价仍须两次确认', () => {
  const previous = dataset(['alpha', 'beta', 'gamma'], ['router'])
  const noPrice = dataset(['alpha', 'beta', 'gamma'], ['router'], { day: '2026-12-02' })
  delete noPrice.modelsDev.models.alpha.price
  if (noPrice.sourceSnapshots) delete noPrice.sourceSnapshots.modelsDev.models.alpha.price
  const kept = guard(previous, noPrice)
  assert.equal(officialPriceFor('alpha', kept).rates[0], 1)
  const hundred = dataset(['alpha', 'beta', 'gamma'], ['router'], { day: '2026-12-03', value: 100 })
  assert.equal(officialPriceFor('alpha', guard(kept, hundred)).rates[0], 1)
})

test('审查13 文本限制保留但窗口限制移除时按实际窗口比较，两次相同后只移除窗口', () => {
  const previous = dataset(['alpha', 'beta', 'gamma'], ['router'])
  const endpoint = endpointKey('https://relay.example/v1')
  previous.endpoints.narrowed = { [endpoint]: { alpha: { input: ['text'], contextWindow: 20000 } } }
  if (previous.sourceSnapshots) previous.sourceSnapshots.modelsDev.narrowed = structuredClone(previous.endpoints.narrowed)
  const incoming = dataset(['alpha', 'beta', 'gamma'], ['router'], { day: '2026-12-02' })
  incoming.endpoints.narrowed = { [endpoint]: { alpha: { input: ['text'] } } }
  if (incoming.sourceSnapshots) incoming.sourceSnapshots.modelsDev.narrowed = structuredClone(incoming.endpoints.narrowed)
  const first = guard(previous, incoming)
  assert.equal(knownCapabilities('alpha', 'https://relay.example/v1', first).contextWindow, 20000)
  const second = guard(first, incoming)
  assert.equal(second.endpoints.narrowed[endpoint].alpha.contextWindow, undefined)
  assert.deepEqual(second.endpoints.narrowed[endpoint].alpha.input, ['text'])
})

test('审查7 模型消失保留最后全部真实数据，暂定值不会重新覆盖真实价', () => {
  const previous = dataset(['gpt-6.3-astra', 'beta', 'gamma', 'delta'], ['router'], { value: 6 })
  previous.modelsDev.models['gpt-6.3-astra'] = { ...previous.modelsDev.models['gpt-6.3-astra'], price: { cur: 'USD', rates: [6, 0.6, 12], from: 'openai' } }
  previous.sourceSnapshots.modelsDev.models['gpt-6.3-astra'] = structuredClone(previous.modelsDev.models['gpt-6.3-astra'])
  const incoming = dataset(['beta', 'gamma', 'delta'], ['router'], { day: '2026-12-02' })
  const held = guard(previous, incoming)
  assert.deepEqual(held.modelsDev.models['gpt-6.3-astra'], previous.modelsDev.models['gpt-6.3-astra'])
  assert.equal(officialPriceFor('gpt-6.3-astra', held).rates[0], 6)
})

test('过滤不改变输入，原始来源与合并输出分别保存，阈值0允许持平', () => {
  const previous = dataset(['alpha'], ['alpha', 'router'])
  const incoming = dataset(['alpha'], ['alpha', 'router'], { day: '2026-12-02' })
  const frozen = JSON.stringify([previous, incoming])
  const result = guard(previous, incoming, { ...LIMITS, capabilitiesMaxModelDropPercent: 0 })
  assert.equal(result.incompleteRefresh, undefined)
  assert.equal(result.openRouter.models.alpha, undefined)
  assert.ok(result.sourceSnapshots.openRouter.models.alpha)
  assert.equal(JSON.stringify([previous, incoming]), frozen)
})
