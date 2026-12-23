/** 暂定能力与价格只在来源尚未收录时兜底，已核对的官方条目保持优先。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { CURATED_CAPABILITIES, generalCapabilities, officialPriceFor } from '../lib/model-settings/capabilities.js'

const BUNDLED = {
  modelsDev: { source: 'https://models.dev/api.json', models: {} },
  openRouter: { source: 'https://openrouter.ai/api/v1/models', models: {} },
}

test('暂定能力与价格遇到生成表同键时让位，已核对的官方值继续优先', () => {
  const price = { cur: 'USD', rates: [1, 0.1, 2], from: 'openai' }
  const dataset = {
    ...BUNDLED,
    modelsDev: { ...BUNDLED.modelsDev, models: {
      'gpt-6.3-astra': { contextWindow: 2000000, input: ['text'], price },
      'kimi-k3.1-pro-prime': { contextWindow: 256000, input: ['text'], reasoningEfforts: { medium: 'medium' } },
      'deepseek-v4-pro': { contextWindow: 64, input: ['text', 'image'] },
    } },
  }
  const generated = generalCapabilities('gpt-6.3-astra', dataset)
  assert.equal(generated.contextWindow, 2000000)
  assert.deepEqual(generated.input, ['text'])
  assert.equal(generated.reasoningEfforts, undefined)
  assert.equal(generated.provisional, undefined)
  assert.deepEqual(officialPriceFor('gpt-6.3-astra', dataset).rates, price.rates)
  assert.equal(officialPriceFor('gpt-6.3-astra', { ...dataset, modelsDev: { ...dataset.modelsDev, models: { 'gpt-6.3-astra': { contextWindow: 2000000 } } } }), undefined)
  assert.equal(generalCapabilities('kimi-k3.1-pro-prime', dataset).contextWindow, 256000)
  assert.equal(generalCapabilities('deepseek-v4-pro', dataset).contextWindow, 1000000)
  assert.deepEqual(generalCapabilities('deepseek-v4-pro', dataset).input, ['text'])
  assert.equal(generalCapabilities('gpt-6.3-astra', BUNDLED).contextWindow, 1050000)
  assert.deepEqual(CURATED_CAPABILITIES.filter(entry => entry.provisional).flatMap(entry => entry.ids).sort(), ['gpt-6.3-astra', 'kimi-k3.1-pro-prime'])
})
