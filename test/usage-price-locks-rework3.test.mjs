import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseUsageConfig, priceRows } from '../lib/usage-config.js'
import { equivalentApiCost } from '../lib/usage-api-cost.js'
import { initializeUsagePrices, lockUsagePrices, readUsagePriceState, USAGE_PRICES_FILE } from '../lib/usage-prices-store.js'
import { DIGEST_VERSION, digestSession } from '../lib/usage-digest.js'
import { fixture } from './fixtures/usage/events.mjs'

const row = (model, date, hour = '02') => ({ m: model, p: 'custom', t: Date.parse(`${date}T${hour}:00:00Z`), input: 1e6, rd: 0, wr: 0, out: 0 })
const price = rate => ({ cur: 'USD', rates: [rate, rate / 10, rate * 4], from: 'maker' })
const capability = (models = {}) => ({ generated: '2026-12-01', source: 'live', modelsDev: { source: 'https://models.dev/api.json', models }, openRouter: { source: 'https://openrouter.ai/api/v1/models', models: {} }, endpoints: { source: 'https://models.dev/api.json', narrowed: {} } })
const settings = prices => parseUsageConfig(prices === undefined ? {} : { prices })
const rule = rate => ({ pattern: '^model$', cur: 'CNY', off: [rate, 0, 0] })
const directory = t => {
  const dir = mkdtempSync(join(tmpdir(), 'rework3-price-'))
  t.after(() => execFileSync('/usr/bin/trash', [dir]))
  return dir
}
function saveDigest(dir, rows) {
  const digest = { ...digestSession(fixture()), deleted: false }
  digest.rows = rows.map(item => ({ ...digest.rows[0], ...item, s: digest.session.s }))
  const key = createHash('sha256').update(digest.session.s).digest('hex')
  mkdirSync(join(dir, 'usage'), { recursive: true })
  writeFileSync(join(dir, 'usage', `${key}.json`), JSON.stringify({ version: DIGEST_VERSION, key, digest }))
}
function checkCosts(rows, config, active, amounts, currency = 'USD') {
  const calculated = priceRows(rows, config, active).rows
  assert.deepEqual(calculated.map(item => item.c), amounts)
  assert.deepEqual(calculated.map(item => item.cur), amounts.map(() => currency))
  const totals = equivalentApiCost(rows, { config, capabilities: active }).totals
  assert.ok(Math.abs(totals[currency] - amounts.reduce((total, amount) => total + amount, 0)) < 1e-9)
  assert.deepEqual(Object.keys(totals), [currency])
}

test('阻塞1 默认配置迁移 DeepSeek 两个模型的峰谷两笔，两条费用出口均保留人民币', async t => {
  const dir = directory(t)
  const config = settings()
  const rows = ['deepseek-v4-pro', 'deepseek-v4-flash'].flatMap(id => [row(id, '2026-12-17'), row(id, '2026-12-17', '14')])
  const old = capability(Object.fromEntries(['deepseek-v4-pro', 'deepseek-v4-flash'].map(id => [id, { price: price(2) }])))
  saveDigest(dir, rows)
  writeFileSync(join(dir, 'model-capabilities.json'), JSON.stringify(old))
  await initializeUsagePrices(dir, capability())
  const active = lockUsagePrices(dir, rows, capability())
  checkCosts(rows, config, active, [9, 4.5, 2, 1], 'CNY')
  const state = readUsagePriceState(dir)
  for (const id of ['deepseek-v4-pro', 'deepseek-v4-flash']) {
    assert.equal(state.prices[`2026-12-17\u0000${id}`].cur, 'USD')
    assert.equal(state.prices[`2026-12-17\u0000${id}`].peak, undefined)
  }
})

test('第一次升级从缓存活动能力表补锁已存量用量', async t => {
  const dir = directory(t), rows = [row('model', '2026-12-01')]
  saveDigest(dir, rows)
  writeFileSync(join(dir, 'model-capabilities.json'), JSON.stringify({
    ...capability({ alpha: { price: price(2) } }),
    refreshedAt: '2026-12-19T00:00:00.000Z',
  }))
  const bundled = capability({ model: { price: price(5) } })
  await initializeUsagePrices(dir, bundled)
  checkCosts(rows, settings(), lockUsagePrices(dir, rows, bundled), [5])
  const saved = readUsagePriceState(dir).prices['2026-12-01\u0000model']
  assert.deepEqual({ cur: saved.cur, rates: saved.rates, from: saved.from }, price(5))
  checkCosts(rows, settings(), lockUsagePrices(dir, rows, capability({ model: { price: price(9) } })), [5])
})

test('第一次升级没有能力缓存时按随包表给存量用量补锁', async t => {
  const dir = directory(t), rows = [row('model', '2026-12-01')]
  saveDigest(dir, rows)
  const bundled = capability({ model: { price: price(5) } })
  await initializeUsagePrices(dir, bundled)
  checkCosts(rows, settings(), lockUsagePrices(dir, rows, bundled), [5])
})

test('阻塞2 旧表仅基础键，带前缀和日期 ID 在升级前迁移，原始请求各自锁价', async t => {
  const dir = directory(t), config = settings([])
  const ids = ['vendor/history-model', 'history-model-20261201', 'history-model']
  const rows = ids.map(id => row(id, '2026-12-01'))
  saveDigest(dir, rows)
  writeFileSync(join(dir, 'model-capabilities.json'), JSON.stringify({
    ...capability({ 'history-model': { price: price(2) } }),
    refreshedAt: '2026-12-19T00:00:00.000Z',
  }))
  const upgraded = { ...capability({ 'history-model': { price: price(5) } }), generated: '2026-12-18' }
  await initializeUsagePrices(dir, upgraded)
  checkCosts(rows, config, lockUsagePrices(dir, rows, upgraded), [2, 2, 2])
  const later = rows.map(item => ({ ...item, t: item.t + 86400e3 }))
  checkCosts(later, config, lockUsagePrices(dir, later, upgraded), [5, 5, 5])
  assert.equal(Object.keys(readUsagePriceState(dir).prices).length, 6)
})

test('阻塞3 先以配置价补存，再修改、删单条、清空、移除属性并刷新，原厂基价独立固定', t => {
  const dir = directory(t), rows = [row('model', '2026-12-05')]
  const caps = capability({ model: { price: price(2) } })
  lockUsagePrices(dir, rows, caps)
  assert.deepEqual(readUsagePriceState(dir).prices['2026-12-05\u0000model'].rates, [2, .2, 8])
  const updated = capability({ model: { price: price(4) } })
  const otherRule = { pattern: '^other$', cur: 'CNY', off: [20, 0, 0] }
  for (const [config, amount, currency] of [
    [settings([rule(7), otherRule]), 7, 'CNY'],
    [settings([rule(11), otherRule]), 11, 'CNY'],
    [settings([otherRule]), 2, 'USD'],
    [settings([]), 2, 'USD'],
    [settings(), 2, 'USD'],
  ]) checkCosts(rows, config, lockUsagePrices(dir, rows, updated), [amount], currency)
  assert.equal(readUsagePriceState(dir).prices['2026-12-05\u0000model'].cur, 'USD')
})

test('显式价格表未命中时仍按默认 DeepSeek 规则，清空或移除后相同', t => {
  const dir = directory(t), rows = [row('deepseek-v4-flash', '2026-12-17')]
  for (const config of [settings([rule(7)]), settings([]), settings()]) {
    checkCosts(rows, config, lockUsagePrices(dir, rows, capability()), [2], 'CNY')
  }
})

test('版本或外层结构不认识时按当前价估算并保留原文件', t => {
  const rows = [row('model', '2026-12-01')]
  const files = [
    { version: 99, prices: { '2026-12-01\u0000model': price(2) } },
    { version: 3, prices: { '2026-12-01\u0000model': price(2) } },
    { version: 2, prices: { '2026-12-01\u0000model': price(2) }, legacy: true },
  ]
  for (const contents of files) {
    const dir = directory(t), original = JSON.stringify(contents)
    writeFileSync(join(dir, USAGE_PRICES_FILE), original)
    const active = lockUsagePrices(dir, rows, capability({ model: { price: price(5) } }))
    checkCosts(rows, settings(), active, [5])
    assert.deepEqual(active.priceHistoryMissingDates, ['2026-12-01'])
    assert.equal(readFileSync(join(dir, USAGE_PRICES_FILE), 'utf8'), original)
  }
})

test('未计价标记以后可补，补上后新增精确日期变体与改价均不影响旧日原始 ID', t => {
  const dir = directory(t), config = settings(), rows = [row('vendor/history-model-20261201', '2026-12-01')]
  const empty = lockUsagePrices(dir, rows, capability())
  assert.deepEqual(priceRows(rows, config, empty).priceMissing, [rows[0].m])
  assert.equal(readUsagePriceState(dir).prices['2026-12-01\u0000vendor/history-model-20261201'], null)
  const known = capability({ 'history-model': { price: price(2) } })
  checkCosts(rows, config, lockUsagePrices(dir, rows, known), [2])
  const changed = capability({ 'history-model': { price: price(4) }, 'history-model-20261201': { price: price(9) } })
  checkCosts(rows, config, lockUsagePrices(dir, rows, changed), [2])
})

test('固定随机种子覆盖48天、改价、升级和改配置，每一步两条费用出口都保留未改规则的日金额', async t => {
  const dir = directory(t), rows = [], expected = []
  let seed = 378, rate = 1
  for (let index = 0; index < 48; index++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    if (index % 7 === 0) rate = 1 + seed % 13
    const date = new Date(Date.parse('2026-10-01T02:00:00Z') + index * 86400e3).toISOString().slice(0, 10)
    const id = index % 3 === 0 ? 'model' : index % 3 === 1 ? 'vendor/history-model' : 'history-model-20261201'
    const entry = { ...row(id, date), input: (1 + seed % 5) * 1e6 }
    rows.push(entry)
    expected.push(entry.input / 1e6 * rate)
    const caps = { ...capability({ model: { price: price(rate) }, 'history-model': { price: price(rate) } }), generated: `2027-01-${String(index % 28 + 1).padStart(2, '0')}` }
    const config = index % 4 === 0 ? settings([rule(17)]) : settings()
    await initializeUsagePrices(dir, caps)
    const active = lockUsagePrices(dir, rows, caps)
    const output = priceRows(rows, config, active).rows
    for (let earlier = 0; earlier <= index; earlier++) {
      const custom = index % 4 === 0 && rows[earlier].m === 'model'
      const amount = custom ? rows[earlier].input / 1e6 * 17 : expected[earlier]
      assert.equal(output[earlier].c, amount, `第 ${index + 1} 轮，第 ${earlier + 1} 天`)
      checkCosts([rows[earlier]], config, active, [amount], custom ? 'CNY' : 'USD')
    }
  }
})

test('返工4 256个随机组从全新日价格式或没有日价文件升级，两条费用出口均稳定', t => {
  const root = directory(t), config = settings([])
  for (let group = 0; group < 256; group++) {
    const dir = join(root, 'random-' + group)
    let seed = 3784000 + group
    const random = maximum => {
      seed ^= seed << 13
      seed ^= seed >>> 17
      seed ^= seed << 5
      return Math.floor((seed >>> 0) / 0x100000000 * maximum)
    }
    let rate = 1 + random(15)
    const allRows = []
    const expected = []
    const capabilityAt = value => capability({ 'history-model': { price: price(value) } })
    for (let index = 0; index < 40; index++) {
      const date = new Date(Date.parse('2026-10-01T02:00:00Z') + index * 86400e3).toISOString().slice(0, 10)
      const model = index % 3 === 0 ? 'history-model' : index % 3 === 1 ? 'vendor/history-model' : 'history-model-20261201'
      allRows.push({ ...row(model, date), input: (1 + random(4)) * 1e6 })
    }

    if (group % 2 === 0) {
      const active = lockUsagePrices(dir, allRows, capabilityAt(rate))
      expected.push(...allRows.map(request => request.input / 1e6 * rate))
      checkCosts(allRows, config, active, expected)
      for (let index = 0; index < 40; index++) {
        rate = 1 + random(25)
        checkCosts(allRows, config, lockUsagePrices(dir, allRows, capabilityAt(rate)), expected)
      }
    } else {
      lockUsagePrices(dir, [], capabilityAt(rate))
      for (let index = 0; index < 40; index++) {
        rate = 1 + random(25)
        const request = allRows[index]
        expected.push(request.input / 1e6 * rate)
        const active = lockUsagePrices(dir, [request], capabilityAt(rate))
        checkCosts(allRows.slice(0, index + 1), config, active, expected)
      }
    }
  }
})

test('部分坏锁保留可读条目，仅估算缺失日期，不覆盖原文件', t => {
  const dir = directory(t), rows = [row('model', '2026-12-01'), row('model', '2026-12-02'), row('model', '2026-12-03')]
  const raw = JSON.stringify({ version: 2, prices: { '2026-12-01\u0000model': price(2), '2026-12-02\u0000model': { cur: 'USD', rates: [], from: 'maker' } } })
  writeFileSync(join(dir, USAGE_PRICES_FILE), raw)
  const active = lockUsagePrices(dir, rows, capability({ model: { price: price(5) } }), settings())
  checkCosts(rows, settings(), active, [2, 5, 5])
  assert.deepEqual(active.priceHistoryMissingDates, ['2026-12-02', '2026-12-03'])
  assert.equal(readFileSync(join(dir, USAGE_PRICES_FILE), 'utf8'), raw)
})

test('锁价文件缺失时按当前价估算，具体日期持久化且下次读取不误当损坏', t => {
  const dir = directory(t), rows = [row('model', '2026-12-01'), row('model', '2026-12-03')]
  const active = lockUsagePrices(dir, rows, capability({ model: { price: price(2) } }), settings())
  checkCosts(rows, settings(), active, [2, 2])
  assert.deepEqual(active.priceHistoryMissingDates, ['2026-12-01', '2026-12-03'])
  const state = readUsagePriceState(dir)
  assert.deepEqual(state.estimatedDates, ['2026-12-01', '2026-12-03'])
  assert.deepEqual(state.corruptDates, [])
})
