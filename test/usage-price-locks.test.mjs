import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { parseUsageConfig, priceRows } from '../lib/usage-config.js'
import { equivalentApiCost } from './helpers/api-cost.mjs'
import { DIGEST_VERSION, digestSession } from '../lib/usage-digest.js'
import { fixture } from './fixtures/usage/events.mjs'
import { createCapabilitiesStore } from '../lib/model-settings/capabilities-store.js'
import { applyUsageRoutes } from '../lib/usage.js'

const locks = await import('../lib/usage-prices-store.js').catch(error => {
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error
  return {}
})
const date = Date.parse('2026-12-17T10:00:00Z')
const config = parseUsageConfig({ prices: [], timeZone: 'UTC' })
const row = (model = 'history-model', at = date) => ({ m: model, p: 'custom', t: at, input: 1e6, rd: 0, wr: 0, out: 0 })
const data = (rate, model = 'history-model') => ({
  generated: '2026-12-01', source: 'bundled',
  modelsDev: { source: 'https://models.dev/api.json', models: rate === undefined ? {} : { [model]: { contextWindow: 1000, price: { cur: 'USD', rates: [rate, rate / 10, rate * 4], from: 'maker' } } } },
  openRouter: { source: 'https://openrouter.ai/api/v1/models', models: {} },
  endpoints: { source: 'https://models.dev/api.json', narrowed: {} },
})
const directory = t => {
  const dir = mkdtempSync(join(tmpdir(), 'usage-prices-'))
  t.after(() => execFileSync('/usr/bin/trash', [dir]))
  return dir
}
const costs = (rows, prepared, settings = config) => priceRows(rows, settings, prepared).rows.map(item => item.c)

function saveDigest(dir, rows) {
  const digest = { ...digestSession(fixture()), deleted: false }
  digest.rows = rows.map(item => ({ ...digest.rows[0], ...item, s: digest.session.s }))
  mkdirSync(join(dir, 'usage'), { recursive: true })
  const name = createHash('sha256').update(digest.session.s).digest('hex')
  writeFileSync(join(dir, 'usage', `${name}.json`), JSON.stringify({ version: DIGEST_VERSION, key: name, digest }))
  return digest
}

test('已展示的同日原始模型费用在改价、重启和自动刷新关闭后保持固定', async t => {
  const dir = directory(t), rows = [row()]
  const first = locks.lockUsagePrices(dir, rows, data(2))
  assert.deepEqual(costs(rows, first), [2])
  const next = locks.lockUsagePrices(dir, rows, data(5))
  assert.deepEqual(costs(rows, next), [2])
  assert.deepEqual(equivalentApiCost(rows, { config, capabilities: next }).totals, { USD: 2 })
  const restarted = locks.lockUsagePrices(dir, rows, { ...data(8), generated: '2027-01-01' })
  assert.deepEqual(costs(rows, restarted), [2])
  const disabled = createCapabilitiesStore({ dir, bundled: { ...data(9), generated: '2027-02-01' }, config: { capabilitiesRefreshDays: 0 } })
  t.after(() => disabled.dispose())
  assert.deepEqual(costs(rows, locks.lockUsagePrices(dir, rows, await disabled.maybeRefresh())), [2])
  assert.deepEqual(restarted.priceHistoryMissingDates, ['2026-12-17'])
  assert.equal(JSON.parse(readFileSync(join(dir, locks.USAGE_PRICES_FILE))).version, 2)
})

test('新收录日期版或变体不会改写同一原始ID已经显示的旧金额', t => {
  const dir = directory(t), rows = [row('vendor/history-model-20261201')]
  const first = locks.lockUsagePrices(dir, rows, data(1))
  assert.deepEqual(costs(rows, first), [1])
  const updated = data(2)
  updated.modelsDev.models['history-model-20261201'] = data(3).modelsDev.models['history-model']
  const next = locks.lockUsagePrices(dir, rows, updated)
  assert.deepEqual(costs(rows, next), [1])
  assert.deepEqual(equivalentApiCost(rows, { prices: [], capabilities: next, explicitPrices: true }).totals, { USD: 1 })
  assert.deepEqual(costs([row('history-model-20261201')], locks.lockUsagePrices(dir, [row('history-model-20261201')], updated)), [3])
})

test('未计价可后补，后补后固定，用户配置覆盖可随配置改变重算', t => {
  const dir = directory(t), rows = [row()]
  assert.deepEqual(priceRows(rows, config, locks.lockUsagePrices(dir, rows, data())).priceMissing, ['history-model'])
  assert.deepEqual(costs(rows, locks.lockUsagePrices(dir, rows, data(4))), [4])
  const prepared = locks.lockUsagePrices(dir, rows, data(9))
  assert.deepEqual(costs(rows, prepared), [4])
  for (const rate of [7, 11]) {
    const custom = parseUsageConfig({ prices: [{ pattern: '^history-model$', cur: 'CNY', off: [rate, 0, 0] }] })
    assert.deepEqual(costs(rows, prepared, custom), [rate])
    assert.deepEqual(equivalentApiCost(rows, { config: custom, capabilities: prepared, explicitPrices: true }).totals, { CNY: rate })
  }
  const withoutCustomPrice = parseUsageConfig({})
  assert.deepEqual(costs(rows, prepared, withoutCustomPrice), [4], '移除显式价格规则后回到已锁定的官方价格')
  const record = locks.readUsagePriceState(dir).prices['2026-12-17\u0000history-model']
  assert.deepEqual(record.rates, [4, 0.4, 16])
  assert.notEqual(record.from, 'config')
})

test('默认规则和峰谷配置每次现套，原厂锁独立保存', t => {
  const dir = directory(t), rows = [row('deepseek-v4-flash')]
  const defaults = parseUsageConfig({ timeZone: 'UTC' })
  const initial = locks.lockUsagePrices(dir, rows, data(3, 'deepseek-v4-flash'), defaults)
  assert.deepEqual(costs(rows, initial, defaults), [1])
  const changedPeak = parseUsageConfig({ peak: { timeZone: 'UTC', weekdays: [0, 1, 2, 3, 4, 5, 6], hours: [[0, 24]], extraHolidays: [] } })
  assert.deepEqual(costs(rows, initial, changedPeak), [2])
  const configured = parseUsageConfig({ prices: [{ pattern: 'deepseek.*flash', cur: 'CNY', off: [7, .7, 28] }] })
  assert.deepEqual(costs(rows, initial, configured), [7])
  assert.deepEqual(equivalentApiCost(rows, { config: configured, capabilities: initial }).totals, { CNY: 7 })
  assert.equal(locks.readUsagePriceState(dir).prices['2026-12-17\u0000deepseek-v4-flash'].cur, 'USD')
})

test('没有历史字段的旧格式缓存升级前为摘要补上原单价，后来请求按新价固定', async t => {
  const dir = directory(t), rows = [row()]
  const previous = { ...data(2), source: 'live', refreshedAt: '2026-12-19T00:00:00.000Z' }
  saveDigest(dir, rows)
  writeFileSync(join(dir, 'model-capabilities.json'), JSON.stringify(previous))
  await locks.initializeUsagePrices(dir, { ...data(5), generated: '2026-12-18' })
  const todayRows = [...rows, row('history-model', date + 86400e3)]
  assert.deepEqual(costs(todayRows, locks.lockUsagePrices(dir, todayRows, data(5))), [2, 5])
})

test('迁移按升级前的基础键查价，带前缀与日期的请求分别存原始 ID', async t => {
  const dir = directory(t), ids = ['vendor/history-model', 'history-model-20261201', 'history-model']
  const rows = ids.map(id => row(id))
  saveDigest(dir, rows)
  writeFileSync(join(dir, 'model-capabilities.json'), JSON.stringify({ ...data(2), source: 'live', refreshedAt: '2026-12-19T00:00:00.000Z' }))
  await locks.initializeUsagePrices(dir, { ...data(5), generated: '2026-12-18' })
  const active = locks.lockUsagePrices(dir, rows, data(5))
  assert.deepEqual(costs(rows, active), [2, 2, 2])
  assert.deepEqual(equivalentApiCost(rows, { config, capabilities: active }).totals, { USD: 6 })
  assert.equal(Object.keys(locks.readUsagePriceState(dir).prices).length, 3)
})

test('日价新格式只包含原厂费率，不持久化用户价格和峰谷规则', async t => {
  const dir = directory(t), rows = [row()]
  const userConfig = parseUsageConfig({
    timeZone: 'UTC', prices: [{ pattern: '^history-model$', cur: 'CNY', off: [7, 0.7, 28], peak: true, on: [14, 1.4, 56] }],
    peak: { timeZone: 'UTC', weekdays: [0, 1, 2, 3, 4, 5, 6], hours: [[0, 24]], extraHolidays: [] },
  })
  saveDigest(dir, rows)
  await locks.beforeAdoptUsagePrices(dir, data(2))
  const saved = locks.readUsagePriceState(dir).prices['2026-12-17\u0000history-model']
  const original = data(2).modelsDev.models['history-model'].price
  assert.deepEqual({ cur: saved.cur, rates: saved.rates, from: saved.from }, { cur: original.cur, rates: original.rates, from: original.from })
  const active = locks.lockUsagePrices(dir, rows, data(9))
  assert.deepEqual(costs(rows, active, userConfig), [14])
  assert.deepEqual(costs(rows, active), [2])
})

test('采用新能力表前给已有摘要补锁，暂定值的真实报价消失也不改变旧金额', async t => {
  const dir = directory(t), rows = [row('gpt-6.3-astra')]
  saveDigest(dir, rows)
  await locks.beforeAdoptUsagePrices(dir, data(6, 'gpt-6.3-astra'))
  const held = locks.lockUsagePrices(dir, rows, data())
  assert.deepEqual(costs(rows, held), [6])
})

test('独立历史文件坏时按当前价估算并报告缺失，保留原始坏文件', async t => {
  const dir = directory(t), rows = [row()]
  const original = '{"version":1,"prices":broken}'
  writeFileSync(join(dir, 'usage-prices.json'), original)
  const prepared = locks.lockUsagePrices(dir, rows, data(5))
  assert.equal(prepared.priceHistoryMissing, true)
  assert.deepEqual(costs(rows, prepared), [5])
  await locks.beforeAdoptUsagePrices(dir, data(9))
  assert.equal(readFileSync(join(dir, 'usage-prices.json'), 'utf8'), original)
})

test('概览与费用路由在返回金额前保存每日价，损坏历史标志随概览返回', async t => {
  const dir = directory(t), rows = [row()]
  const digest = saveDigest(dir, rows)
  let capabilities = data(2)
  const registrations = []
  const scope = { connection: { fetch: { register(route) { registrations.push(route); return () => {} } } } }
  const dispose = applyUsageRoutes(scope, {
    dir, getConfig: () => config, getCapabilities: () => capabilities, now: () => date,
    store: { refresh: async () => [digest], unreadable: () => 0 },
  })
  t.after(dispose)
  const call = async (kind, query = '') => {
    const route = registrations.find(item => item.path.endsWith(`.${kind}`))
    const response = await route.fetch(new Request(`http://local${route.path}${query}`))
    assert.equal(response.status, 200)
    return response.json()
  }
  const first = await call('overview')
  assert.deepEqual(first.life.money, { USD: 2 })
  capabilities = data(5)
  assert.deepEqual((await call('overview')).life.money, { USD: 2 })
  assert.deepEqual((await call('cost', '?providers=custom&since=0')).money, { USD: 2 })
  writeFileSync(join(dir, locks.USAGE_PRICES_FILE), '{}')
  const broken = await call('overview')
  assert.equal(broken.priceHistoryMissing, true)
  assert.deepEqual(broken.life.money, { USD: 5 })
  assert.equal(readFileSync(join(dir, locks.USAGE_PRICES_FILE), 'utf8'), '{}')
})

test('一次锁价中，没有目录价格的模型只查一次能力表', t => {
  const dir = directory(t), prepared = data(), reads = []
  prepared.modelsDev.models = new Proxy({}, { getOwnPropertyDescriptor(target, key) { reads.push(key); return undefined }, get(target, key) { reads.push(key); return undefined } })
  const days = Array.from({ length: 30 }, (_, i) => row('no-price-model', date - i * 86400e3))
  locks.lockUsagePrices(dir, days.slice(0, 1), prepared)
  const once = reads.length
  assert.ok(once > 0)
  reads.length = 0
  locks.lockUsagePrices(dir, [...days, ...days, ...days], prepared)
  assert.equal(reads.length, once)
  const saved = locks.readUsagePriceState(dir).prices
  assert.equal(Object.keys(saved).length, 30)
  assert.ok(Object.values(saved).every(price => price === null))
})
