import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadClient, textOf } from './react-harness.mjs'

const CLIENT = new URL('../lib/client.js', import.meta.url)
const OLD = {
  generated: '2026-12-10', source: 'bundled',
  modelsDev: { source: 'https://models.dev/api.json', models: {} },
  openRouter: { source: 'https://openrouter.ai/api/v1/models', models: {} },
  endpoints: { source: 'https://models.dev/api.json', narrowed: {} },
}
const FRESH = {
  ...OLD, generated: '2026-12-18T08:30:00.000Z', source: 'live',
  modelsDev: { ...OLD.modelsDev, models: {
    'relay-chat': { contextWindow: 1000000, maxTokens: 9999, input: ['text', 'image'], reasoningEfforts: { low: 'low' } },
  } },
}

test('入口随能力数据计算3处出入并显示数据日期，直到确认才应用且保留最大输出', async t => {
  const client = loadClient(CLIENT)
  const react = client.react
  t.after(() => react.unmount())
  const rows = [{ id: 'relay-chat', contextWindow: 128000, input: ['text'], maxTokens: 37 }]
  let applied = 0
  let updated
  const app = {
    t: (key, params = {}) => `${key}${Object.keys(params).length ? JSON.stringify(params) : ''}`,
    store: { setCapabilities() {} },
    ops: { refreshCapabilities: async () => ({ ok: true, data: FRESH }) },
  }
  const props = {
    app, capabilities: FRESH, comparisonKey: rows,
    targets: () => ({ list: [{ provider: 'relay', name: 'Relay', meta: { name: 'Relay', color: '#666666' }, rows }], unreadable: [] }),
    onApply: plan => { applied++; updated = client.get('applyCapabilityChanges')(rows, plan.groups[0].changes); return updated },
  }
  react.mount(react.React.createElement(client.get('CapabilitiesUpdate'), props))
  await react.settle()
  const count = () => react.all(node => node.props.className === 'dms-cap-count')
  assert.equal(count().length, 1)
  assert.match(textOf(count()[0]), /3/)
  const dates = react.all(node => node.props.className === 'dms-cap-date')
  assert.equal(dates.length, 1)
  assert.match(textOf(dates[0]), /12-18/)
  assert.equal(applied, 0)
  assert.deepEqual(rows, [{ id: 'relay-chat', contextWindow: 128000, input: ['text'], maxTokens: 37 }])
  react.fire(react.one(node => node.type === 'ui.Button' && node.props.onClick && textOf(node).startsWith('capUpdate')), 'onClick')
  await react.settle()
  assert.equal(applied, 0)
  const modal = react.one(node => node.type === 'ui.Modal')
  const apply = modal.props.footer.props.children.at(-1)
  await apply.props.onClick()
  await react.settle()
  assert.equal(applied, 1)
  assert.equal(updated[0].contextWindow, 1000000)
  assert.equal(updated[0].maxTokens, 37)
  assert.equal(rows[0].maxTokens, 37)
})
