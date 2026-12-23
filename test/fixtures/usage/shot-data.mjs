/** 截图专用的离线会话摘要。先选用量和价格，再由实际的统计函数生成每个分组的完整响应。 */
import assert from 'node:assert/strict'
import { parseUsageConfig } from '../../../lib/usage-config.js'
import { buildOverview } from '../../../lib/usage-overview.js'

export const LONG_CN_PROVIDER = '星尘智能云端推理服务（中国大陆华东区域多节点聚合入口）'
export const LONG_EN_PROVIDER = 'A Very Long English Provider Name For The Left Column Testing'
export const LONG_ID = 'EnterpriseCloudInferenceEnterprisePlanSoutheastAsiaDedicatedRegionalEndpointsInternationalAnnualCommitmentAcceleratedPriorityCapacity'
const LONG_SLUG = 'deepseek-v4-1-flash-1017-uncensored-extremely-long-model-identifier-without-spaces'
const LONG_CN_MODEL = '深度求索视觉语言多模态理解模型测试版本'
const LONG_WS = 'a-very-long-workspace-name-for-the-left-column-without-any-spaces-at-all'
const LONG_TOOL = 'mcp__shared__a_very_long_tool_name_for_checking_overflow_in_tables'
const LONG_SESSION = '这是一个用于检查溢出的超长会话标题文本不应该把布局撑破需要完整显示出来'
const DAY = 86400e3
const MIDNIGHT = Date.parse('2026-05-20T00:00:00+08:00')
const NOW = MIDNIGHT + 10 * 60e3
const RMB = { rate: 6.706, date: '2026-05-19', day: '2026-05-20', fetchedAt: new Date(NOW).toISOString() }
const providers = Array.from({ length: 23 }, (_, i) => `provider-${i}`)
const providerNames = Object.fromEntries(providers.map((id, i) => [id, [LONG_CN_PROVIDER, LONG_EN_PROVIDER, LONG_ID][i] ?? `Provider ${i}`]))
const models = Array.from({ length: 56 }, (_, i) => [LONG_ID, LONG_SLUG, LONG_CN_MODEL, 'Local accelerated reasoning preview'][i] ?? `model-${i}`)
// 让两张清单都能看到前五项和可读的剩余占比，其中一个分组只有四个工作区。
const workspaces = [LONG_WS, '短工作区', LONG_CN_MODEL, LONG_EN_PROVIDER, 'docs', 'sdk', 'portal', 'api', 'mobile', 'editor', 'cli', 'shared']

function summary(index) {
  const s = `session-${index}`
  return {
    session: {
      s, preset: index % 3 === 0 ? 'whale' : 'standard',
      title: [LONG_ID, 'Review "client & server" changes', LONG_SESSION][index] ?? (index % 13 === 4 ? null : `会话 ${index + 1}`),
      ws: workspaces[index % workspaces.length],
    },
    deleted: index === 119, rows: [], tools: [], retryLog: [], turnEnds: [],
  }
}

function request(digest, i, t, input, rd, out, extra = {}) {
  const row = {
    s: digest.session.s, m: models[i], p: providers[i % providers.length], t,
    turn: digest.rows.length + 1, kind: 'main', input, rd, out, wr: 0, prompt: input + rd, hit: input + rd ? rd / (input + rd) : null,
    comp: { sys: 2, tools: 3, inject: 1, msg: 6, reas: 0, res: 4, comp: 0 },
    gap: i % 2 ? 5400e3 : 1600e3, ttft: 800 + i * 90, dec: 3000, retries: 0, ...extra,
  }
  digest.rows.push(row)
  return row
}

function records(dataset) {
  if (dataset === 'allfail') return []
  if (dataset === 'missing') {
    // 第一天，只有一个分组、一个时段。ID、会话名、工作区、延迟和输出都可能缺失。
    const d = summary(0)
    d.session = { s: d.session.s, preset: 'whale', title: null, ws: null }
    request(d, 0, NOW, 9, 0, 0, { m: null, p: null, ttft: null, dec: null })
    return [d]
  }
  const idle = dataset === 'zero' ? 10 : 0
  const single = dataset === 'usdonly' || dataset === 'cnyonly'
  const daysAgo = (back, minutes) => MIDNIGHT - (back + idle) * DAY + minutes * 60000
  const digests = Array.from({ length: 120 }, (_, index) => summary(index))
  // 近 30 天每个会话都参与统计。多次使用同一模型只进一家，避免分项笛卡尔积撑高页面。
  for (const [index, digest] of digests.entries()) {
    const back = index % 18 + 1
    const time = daysAgo(back, (index % 22 + 1) * 60)
    const row = request(digest, index % models.length, time, 5600 + index, 172000, 1500)
    digest.turnEnds.push({ s: row.s, p: row.p, t: time + 1000, kind: index === 1 ? 'error' : 'ok' })
    if (index % 27 === 2) digest.retryLog.push({ s: row.s, p: row.p, t: time - 9000, code: 'RATE_LIMIT', why: 'overloaded' })
  }
  // 跨月历史、整点前后、零命中及满命中。无汇率时两币种的今日、基线和偏离都能单独比较。
  for (let back = 69; back >= 0; back--) {
    for (const i of [0, 1]) {
      const input = back ? (dataset === 'norate' ? 8_000_000_000 : 400000) + (back % 7) * 5000 : i === 0 ? 9_999_999_000 : 8_888_888_000
      request(digests[i], i, daysAgo(back, 2 + i), input, 0, 0, { ttft: back ? 1000 + back % 7 : 18000 })
      if (back) request(digests[i], i, daysAgo(back, 23 * 60), 0, 50000, 1024)
    }
  }
  if (!single) {
    request(digests[0], 55, daysAgo(0, 4), 12345, 0, 0, { kind: 'attempt' })
    request(digests[1], 1, daysAgo(0, 5), 9991, 0, 0, { kind: 'compaction', turn: null, m: null })
  }
  for (const d of digests.slice(0, 2)) d.turnEnds.push({ s: d.session.s, p: 'idle-provider', kind: 'error', t: daysAgo(0, 7) })
  for (let i = 1; i < 30; i++) {
    const d = digests[i]
    d.tools.push({ s: d.session.s, name: [null, LONG_CN_MODEL, LONG_EN_PROVIDER][i] ?? `tool_${i}`, t: daysAgo(1, i), tok: i * 1000, ms: 500, err: false })
  }
  // 从逐条事件得到 B1 的 123456 次调用、789 次失败和 9876543210 Token，以及 A39 的六位数月请求量。
  const calls = 123456
  const tokens = 9_876_543_210
  for (let i = 0; i < calls; i++) {
    const d = digests[i % 3 === 0 ? 0 : 5]
    const t = daysAgo(i % 16 + 1, i % 1380 + 60)
    d.tools.push({ s: d.session.s, name: LONG_TOOL, t, tok: Math.floor(tokens / calls) + Number(i < tokens % calls), ms: 1200, err: i < 789 })
    if (dataset === 'worst') request(d, 0, t, 24, 72, 1, { turn: 1000 + Math.floor(i / 24), ttft: null, dec: null, gap: null, comp: null })
  }
  return digests
}

const total = (rows, get) => rows.reduce((value, row) => value + get(row), 0)
function checkData(data) {
  const { apiCost, T, rmb } = data
  assert.equal(apiCost.mainRequests, T.main)
  assert.equal(apiCost.requests, T.n)
  assert.equal(apiCost.requests, apiCost.pricedRequests + apiCost.unpricedRequests)
  const volume = T.input + T.rd + T.wr + T.out
  for (const [parent, children] of [
    [{ ...apiCost, tokens: { total: volume } }, apiCost.providers],
    ...apiCost.providers.map(group => [group, [...group.models, ...group.unpriced]]),
  ]) {
    for (const field of ['requests', 'mainRequests']) assert.equal(parent[field], total(children, item => item[field]))
    assert.equal(parent.tokens.total, total(children, item => item.tokens.total))
    for (const cur of ['USD', 'CNY']) {
      const sum = total(children, item => item.totals?.[cur] ?? (item.cur === cur ? item.cost : 0))
      assert.ok(Math.abs((parent.totals[cur] ?? 0) - sum) < 1e-4)
    }
  }
  for (const group of ['providers', 'sessions', 'models']) {
    assert.equal(total(data.breakdown[group], item => item.req), T.main)
    assert.equal(total(data.breakdown[group], item => item.tokens), volume)
  }
  for (const tool of data.toolTab) {
    const item = data.breakdown.tools.find(row => row.name === tool.name)
    assert.deepEqual([tool.calls, tool.err, tool.tok], [item.calls, item.errors, item.tokens])
  }
  const monitor = data.vitals.find(item => item.key === 'c')
  for (const value of [monitor.x, monitor.m]) if (value != null) assert.equal(typeof value, rmb ? 'number' : 'object')
  assert.equal(data.quant.cost.cny !== undefined, rmb != null)
  for (const cur of ['CNY', 'USD']) assert.ok(Math.abs((apiCost.totals[cur] ?? 0) - (T.money[cur] ?? 0)) < 1e-4)
}

const cache = new Map()
export function getData(dataset, group = 'all') {
  const key = `${dataset}/${group}`
  if (cache.has(key)) return cache.get(key)
  const single = dataset === 'usdonly' ? 'USD' : dataset === 'cnyonly' ? 'CNY' : null
  const prices = models.slice(0, single ? models.length : -2).map((name, i) => ({
    pattern: `^${name}$`, cur: single ?? (i % 2 === 0 ? 'CNY' : 'USD'), off: [10, 1, 20],
  }))
  const rmb = single || dataset === 'norate' ? null : RMB
  const config = parseUsageConfig({ timeZone: 'Asia/Shanghai', prices, recentDays: dataset === 'cnyonly' ? 365 : 30 })
  const data = buildOverview(records(dataset), config, { now: NOW, rmb, group })
  data.providerNames = providerNames
  data.unreadable = dataset === 'allfail' ? 7 : dataset === 'worst' ? 2 : 0
  checkData(data)
  cache.set(key, data)
  return data
}
