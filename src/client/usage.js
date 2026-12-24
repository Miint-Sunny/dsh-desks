/**
 * 用量主页：主区页面和侧边栏底部的速览卡片。结构照 GitHub 个人主页，左栏是累计和额度，右栏依次是
 * 图（usage-chart-view.js）、监控、会话、提供方、费用和上下文、分布、每月用量。数据来自宿主的
 * /api/dsh-workbench.usage.*，只在打开页面、切换范围和点刷新时读，不轮询。
 * 入口是侧边栏底部的速览卡片（UsageCard），同样不轮询。
 * 余额和额度读 dsh-workbench/quota 这一行的接口，关闭时隐藏，读取失败时保留上次结果及其日期。
 */
import { USAGE_EN, USAGE_ZH } from './usage-copy.js'
import { PACKAGE_NAME } from './package.js'
import { usageTokens, usageMoney, usagePercent, usageCount, usageZ, usageMonthDay, usageLocalMonthDay, usagePValue, usageProviderName, usageVitalOrder, usageVerdict, usageVitalTone, usageGapLabel, usageCacheLifeMinutes, usageResetTime, usageCompParts, usageRateLimitUpstream, usageCountList, usageBalanceBlock, usageBalanceText, usageApiMoney, usageMoneyText, usageCostText, usageCostZ, usageMonitorSeries, usageMissLevers, usageMoneyCompare, usageApiCostGroups, usageRmbToday, usageRmbSet, usageCardShouldRead, usageSessionFinished, usageCardToday, usageCardPlans, usageCardEscapeAction, USAGE_CARD_MIN_GAP_MS } from './usage-model.js'
import { usageSameDay, usageSnapshotTime, usageQuotaPercent, usageChargeText } from './usage-model.js'
import { UsageCharts, UsageSegment, UsageRangeTabs, usageCardTyping, usageStoredRange, usageStoreRange } from './usage-chart-view.js'
import { usageRangeSummary } from './usage-charts.js'
import { USAGE_CSS } from './usage-style.js'
import { USAGE_PALETTE_SLOT, defineFeature } from './features.js'
import { mountModuleStyle } from './style.js'
import { moneyToCny } from '../../lib/usage-money.js'
import { routeTitle, quotaTitle } from '../../lib/provider-catalog.js'

/** 本功能要用的 DSH 服务：打开会话和页面，看会话什么时候结束。 */
export const USAGE_INJECT = ['uiWorkspace', 'uiSession', 'layout']

const USAGE_PANEL_ID = 'dsh-workbench-usage'
const USAGE_CARD_ID = 'dsh-workbench-usage-card'
const USAGE_CARD_PINNED_KEY = 'dsh-workbench.usage.card.expanded'
const USAGE_OVERVIEW_PATH = 'api/dsh-workbench.usage.overview'
const USAGE_COST_PATH = 'api/dsh-workbench.usage.cost'
const USAGE_QUOTA_PATH = 'api/dsh-workbench.quota.overview'
const USAGE_QUOTA_HOT_PERCENT = 75
/** 卡片上一行的悬停提示多久出现，和侧边栏收起时图标上的提示一样。 */
const USAGE_CARD_TIP_DELAY_MS = 500
const USAGE_QUOTA_LABELS = { '5h': 'usage.quota.5h', week: 'usage.quota.week', month: 'usage.quota.month' }
const USAGE_VITAL_FORMAT = {
  token: usageTokens,
  req: usageCount,
  hit: value => `${value.toFixed(1)}%`,
  ttft: value => `${value.toFixed(1)} s`,
  tps: value => `${Math.round(value)} tok/s`,
  ctx: usageTokens,
  retry: value => String(Math.round(value * 10) / 10),
}

let usageCtx
let usageStore
let usageT
let usageCardSink = null

/** 目录里的提供商名和 M Plan 名称按哪种语言取：跟着词典。渲染时读，切换语言后重画就换。 */
function usageLang() {
  return usageT('usage.catalogLang') === 'en' ? 'en' : 'zh'
}

/**
 * 概览的 `providerNames` 按界面语言取：宿主照中文目录查的名字，英文界面里目录线路换成英文名，自定义提供商的显示名称原样。
 * @param {Record<string, string>} [names] Provider ID → 名字。
 * @returns {Record<string, string>} Provider ID → 名字。
 */
function usageProviderNames(names = {}) {
  const lang = usageLang()
  if (lang === 'zh') return names
  return Object.fromEntries(Object.entries(names).map(([id, name]) => [id, routeTitle(id, lang) ?? name]))
}

/**
 * 余额与额度一行的名字按界面语言取。
 * @param {string} id 接口里的提供方 id。
 * @param {string} name 这一行的名字（可能带套餐名）。
 * @returns {string} 名字。
 */
function usageQuotaName(id, name) {
  return quotaTitle(id, name, usageLang())
}

/**
 * 读一个 JSON 接口。
 * @param {string} path 相对文档的路径。
 * @returns {Promise<any>} 解析后的响应；状态不是 2xx 时抛错。
 */
async function usageFetchJson(path) {
  const response = await fetch(path, { credentials: 'same-origin' })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

/**
 * 读左栏「余额与额度」的数据。这一行关着时不发请求。
 * @param {boolean} refresh 是否绕过宿主的缓存（点刷新时）。
 * @param {() => boolean} [needsSpend] 主页还在等这次查询时才读本机估算。卡片不显示差额。
 * @returns {Promise<object | null>} 未启用或没有配置时返回 null，接口失败单独标记。
 */
async function usageFetchBalance(refresh, needsSpend) {
  if (!usageStore.has('quota')) return null
  let quota
  try {
    quota = await usageFetchJson(`${USAGE_QUOTA_PATH}${refresh ? '?refresh=1' : ''}`)
  } catch {
    return { failed: true }
  }
  let local = null
  if (quota.spend != null && needsSpend?.()) {
    try {
      local = await usageFetchJson(`${USAGE_COST_PATH}?providers=deepseek-official&since=${quota.spend.since}`)
    } catch {
      // 本机估算读不到：只少差额那几行，余额和额度照常显示。
    }
  }
  return usageBalanceBlock(quota, local)
}

/** 额度行或提供商配置变化时先作废旧查询，窗口隐藏期间只记下待查状态。 */
function watchUsageQuota(clear, read) {
  const store = usageStore
  let enabled = store.has('quota')
  const resume = () => {
    document.removeEventListener('visibilitychange', resume)
    if (!enabled || store !== usageStore) return
    if (document.visibilityState === 'hidden') document.addEventListener('visibilitychange', resume)
    else read()
  }
  const reset = () => {
    clear()
    resume()
  }
  const offQuota = store.subscribe(() => {
    const next = store.has('quota')
    if (next === enabled) return
    enabled = next
    reset()
  })
  const offProviders = usageCtx.remote?.$on?.('settings/document-updated', ns => {
    if (enabled && ns === 'llm-pi-ai') reset()
  })
  resume()
  return () => {
    offQuota()
    offProviders?.()
    document.removeEventListener('visibilitychange', resume)
  }
}

/** 接口整体失败只算一次，无法推断本次失败的套餐数。 */
function usageNextBalance(previous, result) {
  if (!result?.failed) return result
  // 只保留随旧读数一同返回的故障。只有错误、没有读数的套餐不能代表此次查询结果。
  const problems = previous?.problems?.filter(problem => problem.stale) ?? []
  return { balances: [], gap: null, plans: [], ...previous, problems, failed: true }
}

function usageQuotaError(block) {
  const needsQueryTime = block.readings?.some(item => item.queriedAt == null)
  return needsQueryTime && block.queriedAt != null ? usageT('usage.quota.previous', { time: usageSnapshotTime(block.queriedAt) })
    : usageT('usage.quota.unavailable')
}

function usageCachedReadings(block) {
  if (!block.failed) return []
  return (block.readings ?? []).filter(item => item.queriedAt != null).map(item => ({
    id: item.id,
    label: usageT('usage.quota.reading', { name: usageQuotaName(item.id, item.name), time: usageSnapshotTime(item.queriedAt) }),
  }))
}

/**
 * 构成条和色块的第几段用什么颜色：第一段蓝色，其余用灰。
 * @param {number} index 第几段。
 * @returns {string} CSS 颜色。
 */
function usageMarkColor(index) {
  return index === 0 ? 'var(--dwb-us-accent)' : `var(--dwb-us-g${Math.min(index, 6)})`
}

function UsageStack({ parts, label, empty = false }) {
  // 从第七种颜色开始本就相同，合并这些长尾段，明细清单及读屏名称仍保留全部条目。
  const segments = []
  for (const [index, part] of parts.entries()) {
    if (!(part.v > 0)) continue
    if (index > 6 && segments.at(-1)?.index >= 6) segments.at(-1).v += part.v
    else segments.push({ ...part, index })
  }
  return h('span', { className: `dwb-us-stack${empty ? ' dwb-us-stack-empty' : ''}`, role: 'img', 'aria-label': label },
    empty ? null : segments.map(part => h('i', {
      key: part.key,
      style: { flex: `${part.v} 1 0`, background: usageMarkColor(part.index) },
    })))
}

function UsageSwatch({ index }) {
  return h('i', { className: 'dwb-us-sw', style: { background: usageMarkColor(index) } })
}

/**
 * 每天一根的小柱：没有数据的日子留空，最后一根是今天。
 */
function UsageBars({ values, width = 112, height = 18, last = 'var(--dwb-us-last)', median = null, stretch = false }) {
  const numbers = values.filter(value => value != null)
  const max = Math.max(...numbers, median ?? 0, 1e-9)
  const step = width / values.length
  const bar = Math.max(1.5, step - 1.5)
  const medianY = median != null && median > 0 ? height - median / max * (height - 1) : null
  return h('svg', { className: 'bars', width, height, viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: stretch ? 'none' : undefined, 'aria-hidden': true },
    values.map((value, index) => {
      if (value == null || value === 0) return null
      const barHeight = Math.max(1.5, value / max * (height - 1))
      return h('rect', {
        key: index,
        x: (index * step).toFixed(1),
        y: (height - barHeight).toFixed(1),
        width: bar.toFixed(1),
        height: barHeight.toFixed(1),
        rx: 0.5,
        style: { fill: index === values.length - 1 ? last : 'var(--dwb-us-bar)' },
      })
    }),
    medianY === null ? null : h('line', { x1: 0, x2: width, y1: medianY.toFixed(1), y2: medianY.toFixed(1), stroke: 'var(--dwb-us-g2)', strokeWidth: 1, strokeDasharray: '2 2' }))
}

/**
 * 用「 · 」隔开的说明行：每一项整体不拆开，只在分隔号处换行；单项比一行还长时用省略号截断，不撑出横向滚动条。
 * 用量页上所有这类行都用它写，不逐行打补丁。
 * @param {{text: string}} props 带「 · 」的一行文字。
 * @returns {object} 一串行内块，项和项之间是「 · 」。
 */
function UsageDotted({ text }) {
  const items = String(text).split(' · ')
  return h(Fragment, null, items.flatMap((item, index) => [
    index === 0 ? null : ' · ',
    h('span', { key: index, className: 'dwb-us-item' }, item),
  ]))
}

function UsageStat({ value, label }) {
  return h('div', null, h('b', null, value), h('span', null, label))
}

function UsageQuotaRow({ item }) {
  const t = usageT
  // 百分比读不出来（接口状态正常但这个窗口没解析出数）是未知，不是 0%：写破折号，不画条。
  const known = typeof item.percent === 'number'
  const percent = known ? item.percent : 0
  const hot = known && percent >= USAGE_QUOTA_HOT_PERCENT
  const labelKey = USAGE_QUOTA_LABELS[item.key]
  return h('div', { className: 'dwb-us-q' },
    h('span', { className: 'dwb-us-tr' }, labelKey === undefined ? (item.name ?? item.key) : t(labelKey)),
    h('span', { className: 'dwb-us-qb' }, known ? h('i', { style: { width: `${Math.max(percent, 0.5).toFixed(1)}%`, background: hot ? 'var(--dwb-us-warn)' : 'var(--dwb-us-g1)' } }) : null),
    h('span', { className: `dwb-us-qv${hot ? ' hi' : ''}` }, known ? usageQuotaPercent(percent) : '—'),
    h('span', { className: 'dwb-us-n' }, usageResetTime(item.resetsAt)))
}

/** 左栏最下面的「余额与额度」：全是 0% 的套餐只写一行「未使用」，不画空条；读取失败的套餐是一行带错误色圆点的「读取失败」和原因，套餐名用正文颜色。 */
function UsageBalance({ block }) {
  const t = usageT
  // 只有每个窗口都明确是 0% 才算没用过；有读不出来的窗口时照常列出各行。
  const idle = plan => plan.windows.every(item => item.percent === 0)
  return h('section', null,
    h('h5', null, t('usage.balance.title')),
    block.failed ? h('p', { role: 'status' }, usageQuotaError(block)) : null,
    block.balances.map((balance, index) => h('div', { className: 'dwb-us-kv', key: balance.currency },
      h('span', null, index === 0 ? t('usage.balance.deepseek') : null),
      h('b', null, usageBalanceText(balance)))),
    block.gap === null ? null : h(Fragment, null,
      h('div', { className: 'dwb-us-kv' },
        h('span', null, t('usage.balance.since', { day: usageLocalMonthDay(block.gap.since) })),
        h('b', null, usageMoney(block.gap.spend))),
      h('div', { className: 'dwb-us-kv' }, h('span', null, t('usage.balance.local')), h('b', null, usageMoney(block.gap.local))),
      usageMoney(block.gap.other) === usageMoney(0) ? null : h('div', { className: 'dwb-us-kv' }, h('span', null, t('usage.balance.other')), h('b', null, usageMoney(block.gap.other)))),
    block.plans.map(plan => (idle(plan)
      ? h('div', { className: 'dwb-us-kv', key: plan.id }, h('span', { className: 'dwb-us-tr' }, usageQuotaName(plan.id, plan.name)), h('b', null, t('usage.quota.idle')))
      : h(Fragment, { key: plan.id },
        h('div', { className: 'dwb-us-qh' }, usageQuotaName(plan.id, plan.name)),
        plan.windows.map(item => h(UsageQuotaRow, { key: item.key, item }))))),
    usageCachedReadings(block).map(item => h('p', { className: 'dwb-us-cap dwb-us-reading', key: item.id }, item.label)),
    block.problems.map(problem => h('div', { className: 'dwb-us-kv dwb-us-problem', key: problem.id },
      h('i', { className: 'dwb-us-dot', style: { background: 'var(--dwb-us-serious)' } }),
      h('span', { className: 'dwb-us-tr' }, usageQuotaName(problem.id, problem.name)),
      h('b', null, t(problem.stale ? 'usage.quota.failedStale' : 'usage.quota.failed', { state: t(`usage.quota.state.${problem.state}`), time: usageSnapshotTime(problem.queriedAt) })))))
}

/**
 * 左侧汇总：大数、构成条和六个计数跟着所选范围走，「全部」是累计。窄布局时范围标签放在最上面。
 * 这个范围里没有用量时四个比例写破折号，构成条是空的。
 */
function UsageHead({ data, range, rate }) {
  const t = usageT
  const summary = usageRangeSummary(data, range)
  const flow = [
    { key: 'read', v: summary.rd, name: t('usage.flow.read') },
    { key: 'write', v: summary.wr, name: t('usage.flow.cacheWrite') },
    { key: 'input', v: summary.input, name: t('usage.flow.input') },
    { key: 'output', v: summary.out, name: t('usage.flow.output') },
  ]
  const flowTotal = summary.tokens
  const share = part => usagePercent(flowTotal === 0 ? null : part.v / flowTotal)
  // 金额各币种自己的数；有汇率时折成人民币，标题里写明汇率和参考汇率的日子。
  const missing = summary.priceMissing ?? []
  const cost = Object.keys(summary.money).length ? usageMoneyText(summary.money, rate) : missing.length ? t('usage.details.noPrice') : '—'
  const unpriced = missing.length > 0 ? t('usage.hero.unpriced', { n: missing.length }) : ''
  const caption = range === 'all'
    ? t('usage.hero.total', { day: data.life.first, cost })
    : t('usage.hero.range', { title: t(`usage.chart.title.${range}`), cost })
  return h('div', { className: 'dwb-us-head' },
    h('div', null,
      h('div', { className: 'dwb-us-hero' }, usageTokens(summary.tokens), ' ', h('span', null, t(summary.tokens === 1 ? 'usage.hero.singleUnit' : 'usage.hero.unit'))),
      h('div', { className: 'dwb-us-cap' }, h(UsageDotted, { text: caption }), unpriced && ' ', unpriced && h('span', { className: 'dwb-us-exclusion' }, unpriced))),
    h(UsageStack, { parts: flow, empty: flowTotal === 0, label: flow.map(part => `${part.name} ${share(part)}`).join(t('usage.list.parts')) }),
    h('div', { className: 'dwb-us-legend' }, flow.map((part, index) => h('span', { key: part.key }, h(UsageSwatch, { index }), `${part.name} ${share(part)}`))),
    h('div', { className: 'dwb-us-grid3' },
      h(UsageStat, { value: usageCount(summary.sessions), label: t('usage.stat.sessions') }),
      h(UsageStat, { value: usageCount(summary.turns), label: t('usage.stat.turns') }),
      h(UsageStat, { value: usageCount(summary.req), label: t('usage.stat.requests') }),
      h(UsageStat, { value: usageCount(summary.tools), label: t('usage.stat.tools') }),
      h(UsageStat, { value: usageCount(summary.comp), label: t('usage.stat.compactions') }),
      h(UsageStat, { value: usageCount(summary.retries), label: t('usage.stat.retries') })))
}

/** 接口已按 Token 降序排列。其余项先合计原值再格式化，构成条和清单共用同一组。 */
function UsageShareList({ items, models = false }) {
  const t = usageT
  const rows = items.slice(0, 5).map((item, key) => ({ ...item, key, name: item.n ?? t('usage.models.unknown') }))
  if (items.length > rows.length) {
    const rest = items.slice(rows.length)
    rows.push({
      key: 'others',
      name: t('usage.others', { n: usageCount(rest.length) }),
      v: rest.reduce((sum, item) => sum + item.v, 0),
      p: rest.reduce((sum, item) => sum + item.p, 0),
    })
  }
  return h('section', null,
    h('h5', null, t(models ? 'usage.models' : 'usage.workspaces'), ' ', h('span', null, items.length)),
    models ? h(UsageStack, {
      parts: rows,
      label: rows.map(item => `${item.name} ${usagePercent(item.p)}`).join(' · '),
    }) : null,
    rows.map((item, index) => h('div', { className: models && item.key !== 'others' ? 'dwb-us-kv dwb-us-mono' : 'dwb-us-kv', key: item.key },
      models ? h(UsageSwatch, { index }) : null,
      h('span', { className: 'dwb-us-tr' }, item.name),
      h('b', null, usagePercent(item.p)))))
}

function UsageSide({ data, balance, range, rate }) {
  const t = usageT
  const { models, workspaces } = range === 'all' ? data : data.ranges[range]
  return h('aside', { className: 'dwb-us-side' },
    h(UsageHead, { data, range, rate }),
    models.length === 0 && workspaces.length === 0
      ? h('p', { className: 'dwb-us-cap' }, t('usage.range.empty'))
      : h(Fragment, null,
        h(UsageShareList, { items: models, models: true }),
        h(UsageShareList, { items: workspaces })),
    data.toolTab.length === 0 ? null : h('section', { className: 'dwb-us-tools' },
      h('h5', null, t('usage.tools'), ' ', h('span', null, data.toolN), ' ', h('span', null, t('usage.tools.note', { days: data.windowN }))),
      h('div', { className: 'dwb-us-tg th' },
        h('span', null),
        h('span', null, t('usage.tools.calls')),
        h('span', null, t('usage.tools.errors')),
        h('span', null, t('usage.tools.tokens'))),
      data.toolTab.map(tool => h('div', { className: 'dwb-us-tg', key: tool.name },
        h('span', { className: 'dwb-us-tr dwb-us-mono' }, tool.name),
        h('span', null, tool.calls),
        h('span', null, tool.calls > 0 ? tool.err : '—'),
        h('b', null, usageTokens(tool.tok)))),
      ),
    h(UsageProviderCost, { data, rate }),
    h(UsageContextCache, { data, rate }),
    balance === null ? null : h(UsageBalance, { block: balance }))
}

/**
 * 反常行下面那句说明。
 * @param {{key: string}} vital 这一行的指标。
 * @param {object} info 接口的 `todayInfo`。
 * @returns {string | null} 说明；这个指标没有可说的具体原因时是 null。
 */
function usageVitalNote(vital, info) {
  const t = usageT
  if (vital.key === 'retry') {
    const why = usageCountList(info.why)
    const unfinished = info.errorTurns + info.abortedTurns
    return why === '' ? null : t('usage.vital.note.retry', { why, n: unfinished })
  }
  if (vital.key === 'ttft') {
    return info.ttft90 == null ? null : t('usage.vital.note.ttft', { n: info.ttftN, p90: info.ttft90.toFixed(1) })
  }
  if (vital.key === 'token') {
    return info.topTitle?.title == null ? null : t('usage.vital.note.token', { share: usagePercent(info.topTitle.share, 0), title: info.topTitle.title })
  }
  return null
}

function UsageMonitorRow({ vital, data, rate }) {
  const t = usageT
  const color = vital.key === 'retry' ? 'var(--dwb-us-serious)' : 'var(--dwb-us-warn)'
  const format = USAGE_VITAL_FORMAT[vital.key]
  const note = vital.anomaly ? usageVitalNote(vital, data.todayInfo) : null
  // 金额那一项各币种自己的数（有汇率时是人民币的一个数）；柱子没有汇率时每个币种一条并排。
  const cost = vital.key === 'c'
  // 有汇率时宿主给的是人民币的一个数；美元折算来的带「≈」。
  const converted = cost && rate != null ? vital.converted : null
  const series = usageMonitorSeries(vital.key, data.series[vital.key], vital, rate)
  const currencies = cost && rate == null ? Object.keys(vital.by ?? {}).sort(usageMoneyCompare) : []
  const readings = field => {
    if (field === 'x' && vital.observed === false) {
      const missing = data.todayInfo.priceMissing?.length ? t('usage.details.noPrice') : '—'
      return currencies.length < 2 ? missing : currencies.map(cur => h('span', { key: cur, className: 'dwb-us-currency' }, missing))
    }
    if (currencies.length === 0) {
      const approx = converted?.[field] === true
      return field === 'z' ? usageCostZ(vital) : usageCostText(vital[field], approx)
    }
    return currencies.map(cur => {
      const value = vital.by[cur][field] ?? vital[field]?.[cur]
      const text = field === 'z' ? usageCostZ({ by: { [cur]: { z: value } } }) : usageApiMoney(value, cur)
      return h('span', { key: cur, className: 'dwb-us-currency' }, text)
    })
  }
  return h('div', { className: `dwb-us-mr dwb-us-t-${usageVitalTone(vital.z)}${vital.anomaly ? ' hot' : ''}` },
    h('span', { className: 'ml' },
      vital.anomaly ? h('i', { className: 'dwb-us-dot', style: { background: color } }) : null,
      t(`usage.vital.${vital.key}`)),
    h('span', { className: 'dwb-us-n' }, cost ? readings('x') : vital.x == null ? '—' : format(vital.x)),
    h('span', { className: 'dwb-us-n m' }, cost ? readings('m') : vital.m == null ? '—' : format(vital.m)),
    h('span', { className: 'dwb-us-n z' }, cost ? readings('z') : usageZ(vital.z)),
    h('span', { className: 'sp' }, series.map(group => h('span', { key: group.key, className: 'dwb-us-ms' },
      series.length > 1 ? h('i', { className: 'dwb-us-mc', 'aria-hidden': 'true' }, group.key.slice(2) === 'USD' ? '$' : '¥') : null,
      h(UsageBars, { values: group.values, width: 240, stretch: true, median: group.median, last: vital.anomaly ? color : undefined })))),
    note === null ? null : h('p', null, note))
}

function UsageLever({ data, rate }) {
  const t = usageT
  // 金额各币种自己的数：没有汇率时每个币种一句，有汇率时折成人民币一句。
  const levers = usageMissLevers(data, rate)
  if (levers.length === 0) return null
  const approx = rate != null && data.missXMoney?.USD > 0 ? '≈ ' : ''
  const text = levers.map((lever) => {
    const values = { days: data.windowN, share: usagePercent(lever.share, 0), cost: `${approx}${usageApiMoney(lever.cost, lever.cur)}`, top: `${approx}${usageApiMoney(lever.top, lever.cur)}`, cur: t(`usage.cur.${lever.cur}`) }
    return lever.kind === 'wake'
      ? t(rate == null ? 'usage.lever.wakeIn' : 'usage.lever.wake', values)
      : t(rate == null ? 'usage.lever.reasonIn' : 'usage.lever.reason', { ...values, reason: t(`usage.miss.${lever.reason}`) })
  }).join(' ')
  return h('div', { className: 'dwb-us-lever' },
    h('i', { className: 'dwb-us-dot', style: { background: 'var(--dwb-us-accent)' } }),
    h('span', null, text))
}

/** 读不了的会话、读取失败的额度：当作异常，在监控表里各占一行（有才出现），只写个数；详细的原因在「余额与额度」里。 */
function UsageFailureRow({ label, n }) {
  return h('div', { className: 'dwb-us-mr hot' },
    h('span', { className: 'ml' }, h('i', { className: 'dwb-us-dot', style: { background: 'var(--dwb-us-serious)' } }), label),
    h('span', { className: 'dwb-us-n' }, usageCount(n)),
    // 没有历史数据可算中位数和 z：都写破折号。
    h('span', { className: 'dwb-us-n m' }, '—'),
    h('span', { className: 'dwb-us-n z' }, '—'),
    h('span', { className: 'sp' }))
}

function UsageFailures({ unreadable, balance }) {
  const t = usageT
  return h(Fragment, null,
    unreadable > 0 ? h(UsageFailureRow, { label: t('usage.vital.unreadable'), n: unreadable }) : null,
    balance?.failed ? h(UsageFailureRow, { label: t('usage.quota.unavailable'), n: 1 })
      : balance?.problems?.length > 0 ? h(UsageFailureRow, { label: t('usage.vital.quotaFailed'), n: balance.problems.length }) : null)
}

function UsageMonitor({ data, sectionRef, rate, unreadable = 0, balance }) {
  const t = usageT
  return h('section', { className: 'dwb-us-sec', ref: sectionRef },
    h('header', { className: 'dwb-us-sh' }, h('h5', null, t('usage.monitor.title'))),
    h('div', { className: 'dwb-us-tb' },
      h('div', { className: 'dwb-us-mr dwb-us-mh' },
        h('span', { className: 'ml' }),
        h('span', { className: 'dwb-us-n' }, t('usage.monitor.today')),
        h('span', { className: 'dwb-us-n m' }, t('usage.monitor.median')),
        h('span', { className: 'dwb-us-n z' }, t('usage.monitor.z')),
        h('span', { className: 'sp' }, t('usage.monitor.series', { days: data.windowN }))),
      h(UsageFailures, { unreadable, balance }),
      usageVitalOrder(data.vitals).map(vital => h(UsageMonitorRow, { key: vital.key, vital, data, rate })),
      h(UsageLever, { data, rate })))
}

function UsageSessionCard({ session, rate }) {
  const t = usageT
  const name = session.deleted ? t('usage.sessions.deleted') : (session.title ?? t('usage.sessions.untitled'))
  const location = /^session-|^[0-9a-f]{8}-/.test(session.id) ? session.ws : `${session.id} · ${session.ws}`
  const parts = usageCompParts(session.comp)
  const partsTotal = parts.reduce((sum, part) => sum + part.v, 0) || 1
  const open = () => { usageCtx.uiWorkspace?.openSession(session.id) }
  const action = session.deleted ? {} : {
    type: 'button',
    'aria-label': [t('usage.sessions.open', { name }), session.ws, usageTokens(session.tokens) + ' Token', session.id].filter(Boolean).join(' · '),
    onClick: open,
  }
  return h(session.deleted ? 'article' : 'button', { className: 'dwb-us-card', ...action },
    h('span', { className: 'dwb-us-ct' }, h('b', { className: 'dwb-us-tr' }, name), h('strong', null, usageTokens(session.tokens))),
    h('span', { className: 'dwb-us-cs' },
      h('span', { className: 'dwb-us-tr' }, location),
      h('span', null, h(UsageDotted, { text: `${usagePercent(session.share)} · ${usageChargeText(t, session, rate)}` }))),
    h(UsageStack, { parts, label: parts.map(part => `${t(`usage.comp.${part.key}`)} ${usagePercent(part.v / partsTotal)}`).join(t('usage.list.parts')) }),
    h('span', { className: 'dwb-us-cm' },
      h('span', null, t('usage.sessions.requests', { n: session.req })),
      h('span', null, t('usage.sessions.turns', { n: session.turns })),
      h('span', null, t('usage.sessions.hit', { value: usagePercent(session.hit, 0) }))),
    h(UsageBars, { values: session.spark, width: 228, height: 18, stretch: true }))
}

function UsageSessions({ data, rate }) {
  const t = usageT
  // 会话集中度：有汇率时是人民币的一个数，没有时各币种自己的（带币种符号）。
  const gini = data.gini.cny != null ? data.gini.cny.toFixed(2) : Object.entries(data.gini.by).sort(([a], [b]) => usageMoneyCompare(a, b)).map(([cur, value]) => `${cur === 'USD' ? '$' : '¥'}${value.toFixed(2)}`).join(' · ')
  if (data.topSes.length === 0) return null
  return h('section', { className: 'dwb-us-sec' },
    h('header', { className: 'dwb-us-sh' },
      h('h5', null, t('usage.sessions.title')),
      h('span', { className: 'dwb-us-cap' }, t('usage.sessions.note', { days: data.windowN, n: data.sesN, gini: gini || '—' }))),
    h('div', { className: 'dwb-us-cards' }, data.topSes.map(session => h(UsageSessionCard, { key: session.id, session, rate }))))
}

function UsageProviderRow({ status, names, days }) {
  const t = usageT
  const name = usageProviderName(status.p, undefined, names)
  // 长窗口按相邻日期分段。图上取最严重的状态，名称保留每次故障的日期和类别。
  const ticks = status.ticks
  const step = Math.ceil(ticks.length / 31)
  const periods = []
  const descriptions = [t('usage.providers.aria', { name, days })]
  for (let i = 0; i < ticks.length; i += step) {
    const group = ticks.slice(i, i + step)
    const state = group.some(tick => tick.bad) ? 'bad' : group.some(tick => tick.f) ? 'warn' : group.some(tick => tick.n) ? 'ok' : 'off'
    const from = group[0].d, to = group.at(-1).d
    periods.push(h('i', { key: from, className: `dwb-us-${state}` }))
    descriptions.push(`${from === to ? from : from + ' – ' + to} ${t(`usage.providers.${state}`)}`)
    for (const tick of group) {
      if (tick.f && (step > 1 || tick.bad)) descriptions.push(`${tick.d} ${t('usage.providers.warn')}`)
      if (tick.bad && step > 1) descriptions.push(`${tick.d} ${t('usage.providers.bad')}`)
    }
  }
  const whyList = usageCountList(status.limitWhy)
  return h('div', { className: 'dwb-us-pr' },
    h('div', { className: 'dwb-us-pn' },
      h('b', { className: 'dwb-us-tr' }, name),
      h('span', null, t('usage.providers.requests', { n: usageCount(status.req) }))),
    h('div', { className: 'dwb-us-ticks', role: 'img', 'aria-label': descriptions.join(' · ') }, periods),
    h('div', { className: 'dwb-us-ps' },
      h('span', null, h('b', null, usagePercent(status.ok)), ' ', t('usage.providers.okRate')),
      h('span', null, h('b', null, status.ttft == null ? '—' : `${status.ttft.toFixed(2)} s`), ' ', t('usage.providers.ttft')),
      h('span', null, h('b', null, status.tps == null ? '—' : Math.round(status.tps)), ' tok/s')),
    status.fails > 0 || status.errorTurns > 0 ? h('p', { className: 'dwb-us-pd' },
      status.fails ? h('code', null, usageCountList(status.codes), ' ') : null,
      status.turnsAll ? t('usage.providers.failedTurns', { failed: status.errorTurns, total: status.turnsAll }) : null) : null,
    usageRateLimitUpstream(status) ? h('p', { className: 'dwb-us-pd' }, t('usage.providers.upstream'), h('code', null, whyList)) : null)
}

function UsageProviders({ data }) {
  const t = usageT
  if (data.status.length === 0) return null
  return h('section', { className: 'dwb-us-sec' },
    h('header', { className: 'dwb-us-sh' },
      h('h5', null, t('usage.providers.title'), ' ', h('span', { className: 'dwb-us-cap' }, t('usage.providers.range', { days: data.windowN }),
        data.windowN > 31 ? ' · ' + t('usage.providers.period', { days: Math.ceil(data.windowN / 31) }) : null)),
      h('span', { className: 'dwb-us-cap' }, t('usage.providers.basis')),
      h('span', { className: 'dwb-us-lg2' }, ['ok', 'warn', 'bad', 'off'].map(state => h('span', { key: state },
        h('i', { className: `dwb-us-k dwb-us-${state}` }),
        t(`usage.providers.${state}`))))),
    // 各行共用一套列（名称、状态条、成功率、首 Token 延迟、tok/s）：列宽按所有行里最宽的内容定，状态条吃剩下的，数字和单位不截断。
    h('div', { className: 'dwb-us-pv' }, data.status.map(status => h(UsageProviderRow, { key: status.p, status, names: usageProviderNames(data.providerNames), days: data.windowN }))))
}

function UsageMissPanel({ data, rate }) {
  const t = usageT
  const wake = data.wakeInfo
  return h('div', { className: 'dwb-us-pan dwb-us-pg-miss' },
    // 金额各币种自己的数；有汇率时折成人民币。
    h('h6', null, t('usage.miss.title'), ' ', h('b', null, usageMoneyText(data.missXMoney, rate))),
    data.missBy.map((row, index) => h('div', { className: `dwb-us-rw${index === 0 ? ' lead' : ''}`, key: row.why },
      h('span', { className: 'dwb-us-tr' }, t(`usage.miss.${row.why}`)),
      h('span', { className: 'dwb-us-n' }, t('usage.miss.count', { n: row.n })),
      h('span', { className: 'dwb-us-n' }, usageMoneyText(row.money, rate)))),
    wake.n > 0 ? h('p', { className: 'dwb-us-cap' }, t('usage.miss.wake', {
      n: wake.n,
      miss: wake.hit0,
      avg: wake.avgMoney == null ? '—' : usageMoneyText(wake.avgMoney, rate, 3),
      warm: data.warmInfo.avgMoney == null ? '—' : usageMoneyText(data.warmInfo.avgMoney, rate, 4),
    })) : null)
}

/** 「按请求间隔的缓存命中」里的一行：命中率中位数的条、百分比和样本量。中位数高于 50% 的条用灰，其余用蓝。 */
function UsageHitRow({ label, hit, added = false }) {
  return h('div', { className: added ? 'dwb-us-gb added' : 'dwb-us-gb' },
    h('span', { className: 'dwb-us-tr' }, label),
    h('span', { className: 'dwb-us-gt' }, h('i', { style: {
      width: `${hit.p50 == null ? 0 : Math.max(hit.p50, 0.6).toFixed(1)}%`,
      background: hit.p50 > 50 ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-chart-messages)',
    } })),
    h('span', { className: 'dwb-us-n' }, hit.p50 == null ? '—' : `${hit.p50.toFixed(0)}%`),
    h('span', { className: 'dwb-us-n dwb-us-cap' }, `n = ${hit.n}`))
}

function UsageGapsPanel({ data }) {
  const t = usageT
  const life = usageCacheLifeMinutes(data.gaps)
  const gapText = (gap) => {
    const label = usageGapLabel(gap)
    const unit = t(`usage.gaps.${label.unit}`)
    if (label.kind === 'range') return t('usage.gaps.range', { a: label.a, b: label.b, unit })
    return t(`usage.gaps.${label.kind}`, { value: `${label.a} ${unit}` })
  }
  // 近 N 天没有添加过工具时，分隔线和这一行都不画。
  const afterTools = data.afterTools?.n > 0 ? data.afterTools : null
  return h('div', { className: 'dwb-us-pan dwb-us-pg-gaps' },
    h('h6', null, t('usage.gaps.title'), h('span', null, t('usage.gaps.tag'))),
    data.gaps.map(gap => h(UsageHitRow, { key: gap.fromSeconds, label: gapText(gap), hit: gap })),
    afterTools === null ? null : h(Fragment, null,
      h('div', { className: 'dwb-us-div' }),
      h(UsageHitRow, { label: t('usage.gaps.afterTools'), hit: afterTools, added: true })),
    life === null ? null : h('p', { className: 'dwb-us-cap' }, t('usage.gaps.life', { minutes: life })))
}

function UsageCompPanel({ data }) {
  const t = usageT
  const parts = usageCompParts(data.compT)
  const total = parts.reduce((sum, part) => sum + part.v, 0) || 1
  const nameOf = key => t(`usage.comp.${key}`)
  return h('div', { className: 'dwb-us-pan dwb-us-pg-comp' },
    h('h6', null, t('usage.comp.title'), h('span', null, t('usage.comp.tag'))),
    h(UsageStack, { parts, label: parts.map(part => `${nameOf(part.key)} ${usagePercent(part.v / total)}`).join(t('usage.list.parts')) }),
    parts.map((part, index) => h('div', { className: `dwb-us-rw${index === 0 ? ' lead' : ''}`, key: part.key },
      h(UsageSwatch, { index }),
      h('span', { className: 'dwb-us-tr' }, nameOf(part.key)),
      h('span', { className: 'dwb-us-n' }, usagePercent(part.v / total)))))
}

function usageRateText(t, record, today = record.day) {
  const day = record.date.slice(0, 4) === today?.slice(0, 4) ? usageMonthDay(record.date) : record.date
  return t('usage.pcost.rate', { rate: String(record.rate), day })
}

/**
 * 左栏「按提供方的费用」：每个提供方一行（名称和估算费用），下面一行写模型请求和 Token，它的模型缩进列在下面；没有价格的模型费用格写「未计价」。
 * 全页只用人民币：按这次概览带回的汇率记录折算，汇率和日期写在标题旁；没有可用记录时分币种显示。
 */
function UsageProviderCost({ data, rate }) {
  const t = usageT
  const groups = usageApiCostGroups(data.apiCost, data.today)
  const record = data.rmb ?? null
  const rateText = record == null ? '' : usageRateText(t, record, data.today)
  if (groups.length === 0) return rateText && data.life.money?.USD > 0
    ? h('div', { className: 'dwb-us-cap' }, rateText) : null
  const money = (value, cur) => usageMoneyText({ [cur]: value }, rate)
  // 模型一行：名称和费用，下面小字写这个模型的模型请求和 Token。
  const modelRow = (key, item, cost) => h(Fragment, { key },
    h('div', { className: 'dwb-us-kv dwb-us-pc-m' }, h('span', { className: 'dwb-us-tr dwb-us-mono' }, item.model ?? t('usage.models.unknown')), h('b', null, cost)),
    h('div', { className: 'dwb-us-cap dwb-us-pc-m dwb-us-pc-v' }, h(UsageDotted, { text: t('usage.pcost.volume', { requests: usageCount(item.mainRequests), tokens: usageTokens(item.tokens.total) }) })))
  return h('section', null,
    h('h5', null,
      t('usage.pcost.title'), ' ',
      h('span', null, h(UsageDotted, { text: t('usage.pcost.range', { days: data.windowN }) + (record === null ? '' : ` · ${rateText}`) }))),
    groups.map((group) => {
      const key = group.provider ?? ''
      const name = usageProviderName(group.provider, t('usage.models.unknown'), usageProviderNames(data.providerNames))
      return h('div', { className: 'dwb-us-pc', key },
        h('div', { className: 'dwb-us-kv dwb-us-pc-h' },
          h('span', { className: 'dwb-us-tr' }, name),
          h('b', null, usageChargeText(t, group, rate))),
        h('div', { className: 'dwb-us-cap' }, h(UsageDotted, { text: t('usage.pcost.volume', { requests: usageCount(group.requests), tokens: usageTokens(group.tokens) }) })),
        group.models.map(item => modelRow(`${item.model}-${item.cur}`, item, money(item.cost, item.cur))),
        group.unpriced.map(item => modelRow(`u-${JSON.stringify(item.model)}`, item, t('usage.details.noPrice'))),
        group.free.map(note => h('div', { className: 'dwb-us-cap', key: note.model }, t('usage.apiCost.free', { model: note.model, until: usageMonthDay(note.freeUntil) }))))
    }))
}

/** 左栏「上下文与缓存」：上下文构成、按请求间隔的缓存命中、缓存未命中的额外费用，三块的数据都是近 N 天。 */
function UsageContextCache({ data, rate }) {
  const t = usageT
  return h('section', null,
    h('h5', null, t('usage.ctxcache.title'), ' ', h('span', null, t('usage.ctxcache.range', { days: data.windowN }))),
    h('div', { className: 'dwb-us-cap' }, h(UsageDotted, { text: t('usage.ctxcache.summary', { n: usageCount(data.T.main), hit: usagePercent(data.T.hit), saved: usageMoneyText(data.T.savedMoney, rate) }) })),
    h(UsageCompPanel, { data }),
    h(UsageGapsPanel, { data }),
    h(UsageMissPanel, { data, rate }))
}

function UsageDistribution({ data, rate }) {
  const t = usageT
  const seconds = value => (value >= 100 ? `${usageCount(value)} s` : `${value.toFixed(2)} s`)
  const compare = Object.fromEntries(data.cmp.map(row => [row.label, row]))
  // 每轮费用：有汇率时是人民币的一行，没有时各币种自己一行（前 7 天、近 7 天也各比各的）。
  const turnCost = compare['turn-cost']
  // 折过美元的人民币数带「≈」（参考汇率是约数）；全是人民币的就是准数。
  const converted = rate != null && 'USD' in (data.quant.cost.by ?? {})
  const rmbMoney = value => `${converted ? '≈ ' : ''}${usageMoney(value, 3)}`
  const costRows = rate != null
    ? [['cost', t('usage.dist.cost'), data.quant.cost.cny, rmbMoney, turnCost]]
    : Object.keys({ ...data.quant.cost.by, ...turnCost?.by }).sort(usageMoneyCompare).map(cur => [`cost:${cur}`, t('usage.dist.costIn', { cur: t(`usage.cur.${cur}`) }), data.quant.cost.by[cur], value => usageApiMoney(value, cur, 3), turnCost?.by?.[cur]])
  const rows = [
    ['ctx', t('usage.dist.ctx'), data.quant.ctx, usageTokens, compare.context],
    ['out', t('usage.dist.out'), data.quant.out, usageCount],
    ['ttft', t('usage.dist.ttft'), data.quant.ttft, seconds, compare.ttft],
    ['tps', t('usage.dist.tps'), data.quant.tps, usageCount, compare.tps],
    ...costRows,
    ['steps', t('usage.dist.steps'), data.quant.steps, value => String(Math.round(value))],
  ]
  return h('section', { className: 'dwb-us-sec' },
    h('header', { className: 'dwb-us-sh' },
      h('h5', null, t('usage.dist.title')),
      h('span', { className: 'dwb-us-cap' }, t('usage.dist.note', { days: data.windowN }))),
    h('div', { className: 'dwb-us-scroll' },
      h('table', { className: 'dwb-us-tbl' },
        h('thead', null, h('tr', null,
          h('th', { className: 'tl' }),
          h('th', null, 'n'),
          h('th', null, 'p50'),
          h('th', null, 'p90'),
          h('th', null, 'p99'),
          h('th', null, t('usage.dist.max')),
          h('th', null, t('usage.dist.before')),
          h('th', null, t('usage.dist.recent')),
          h('th', null, 'p'))),
        h('tbody', null, rows.map(([key, label, stats, format, row]) => {
          const value = stat => (stats?.[stat] == null ? '—' : format(stats[stat]))
          const significant = row?.p != null && row.p < 0.05
          return h('tr', { key },
            h('td', { className: 'tl' }, label),
            h('td', null, stats == null ? '—' : usageCount(stats.n)),
            h('td', { className: 'hi' }, value('p50')),
            h('td', null, value('p90')),
            h('td', null, value('p99')),
            h('td', null, value('max')),
            h('td', null, row === undefined || row?.a == null ? '' : format(row.a)),
            h('td', null, row === undefined || row?.b == null ? '' : format(row.b)),
            h('td', { className: significant ? 'hi' : undefined }, usagePValue(row?.p)))
        })))))
}

function UsageMonths({ data, rate }) {
  const t = usageT
  if (data.months.length === 0) return null
  const max = Math.max(...data.months.flatMap(month => month.ws.map(workspace => workspace.tokens)), 1)
  return h('section', { className: 'dwb-us-sec' },
    h('header', { className: 'dwb-us-sh' }, h('h5', null, t('usage.months.title'))),
    h('div', { className: 'dwb-us-months' }, data.months.map((month) => {
      const events = [
        month.peak == null ? null : t('usage.months.peak', { day: usageMonthDay(month.peak), tokens: usageTokens(month.peakT) }),
        ...month.newModels.map(model => t('usage.months.newModel', { name: model.n, day: usageMonthDay(model.d) })),
        month.comp > 0 ? t('usage.months.compactions', { n: month.comp }) : null,
        month.retries > 0 ? t('usage.months.retries', { n: month.retries }) : null,
      ].filter(text => text !== null)
      return h('div', { className: 'dwb-us-mo', key: month.m },
        h('div', { className: 'dwb-us-mh2' },
          h('b', null, t('usage.months.label', { year: month.m.slice(0, 4), month: Number(month.m.slice(5)) })),
          h('span', { className: 'dwb-us-cap' }, h(UsageDotted, { text: t('usage.months.summary', {
            tokens: usageTokens(month.tokens),
            cost: usageChargeText(t, month, rate),
            requests: usageCount(month.req),
            sessions: month.ses,
            days: month.days,
          }) }))),
        month.ws.map(workspace => h('div', { className: 'dwb-us-mw', key: workspace.n ?? 'unknown-workspace' },
          h('span', { className: 'dwb-us-tr' }, workspace.n ?? t('usage.models.unknown')),
          h('span', { className: 'dwb-us-mb' }, h('i', { style: { width: `${Math.max(workspace.tokens / max * 100, 0.6).toFixed(1)}%` } })),
          h('span', { className: 'dwb-us-n' }, usageTokens(workspace.tokens)),
          h('span', { className: 'dwb-us-n dwb-us-cap' }, t('usage.months.requests', { n: usageCount(workspace.req) })))),
        h('div', { className: 'dwb-us-mev' }, events.map(text => h('span', { key: text }, h(UsageDotted, { text })))))
    })))
}

const usageIsPageActive = () => usageCtx.layout.panelInfo.getSnapshot().activePanelId === USAGE_PANEL_ID

/** 完整明细共用表格；筛选、排序和展开只处理已经取得的数据。 */
function UsageDetailTable({ data, view, rate, scope }) {
  const t = usageT
  const [search, setSearch] = useState(''), [sort, setSort] = useState(null), [selected, setSelected] = useState(null)
  const [page, setPage] = useState(0)
  const trigger = useRef(null)
  // 数据真正切换后再复位页码和展开行。读取失败时仍停在原组原页。
  React.useLayoutEffect(() => {
    setPage(0)
    setSelected(null)
    trigger.current = null
  }, [scope])
  const tools = view === 'tools'
  const list = data.breakdown?.[view] ?? []
  const nameOf = row => row.deleted ? t('usage.sessions.deleted') : view === 'providers' ? usageProviderName(row.name, t('usage.models.unknown'), usageProviderNames(data.providerNames)) : row.name ?? t(view === 'sessions' ? 'usage.sessions.untitled' : 'usage.models.unknown')
  const seconds = value => value == null ? '—' : `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })} s`
  const columns = tools ? [
    ['calls', 'usage.details.calls', usageCount], ['errors', 'usage.details.errors', usageCount], ['errorRate', 'usage.details.errorRate', usagePercent], ['tokens', 'usage.details.tokens', usageTokens], ['duration.p50', t('usage.details.durationPercentile', { p: 'p50' }), seconds], ['duration.p90', t('usage.details.durationPercentile', { p: 'p90' }), seconds], ['duration.p99', t('usage.details.durationPercentile', { p: 'p99' }), seconds],
  ] : [
    ['req', 'usage.details.requests', usageCount], ['tokens', 'usage.details.tokens', usageTokens], ['money', 'usage.details.cost', value => usageMoneyText(value, rate)], ['hit', 'usage.details.hit', usagePercent], ['ttft.p50', t('usage.details.ttftPercentile', { p: 'p50' }), seconds], ['ttft.p90', t('usage.details.ttftPercentile', { p: 'p90' }), seconds], ...(view === 'providers' ? [['retries', 'usage.details.retries', usageCount], ['errors', 'usage.details.errors', usageCount]] : []),
  ]
  columns.push(['z', t('usage.details.z', { days: data.baselineDays }), usageZ])
  const value = (row, key) => key.split('.').reduce((v, k) => v?.[k], row)
  const query = search.trim().toLocaleLowerCase()
  const rows = list.filter(row => `${nameOf(row)} ${row.name ?? ''} ${row.ws ?? ''} ${row.preset ?? ''}`.toLocaleLowerCase().includes(query))
  // 金额各币种自己的数：没有汇率时不同币种的数没法比大小，这一列不能排；有汇率时按人民币排。
  const sortable = key => key !== 'money' || rate != null
  // 正按费用排着时汇率没了（表开着的时候过了日子再刷新）：这一列不能排了，排序就停下、清掉，不按只剩人民币的数悄悄排；和图那边指标不在了回到 token 一样，汇率回来也不自己回来。
  const activeSort = sortable(sort) ? sort : null
  useEffect(() => { if (sort !== null && activeSort === null) setSort(null) }, [sort, activeSort])
  const sortValue = (row, key) => (key === 'money' ? (Object.keys(row.money ?? {}).length ? moneyToCny(row.money, rate) : null) : value(row, key))
  if (activeSort) rows.sort((a, b) => (sortValue(b, activeSort) ?? -Infinity) - (sortValue(a, activeSort) ?? -Infinity))
  // 展开的是哪一行按行的标识记（会话是 id，其余维度的 name 就是分组键）：刷新后行换成新对象照样展开，那一行没了才收起。
  const rowKey = row => row.id ?? row.name
  const pageSize = 50
  const pages = Math.ceil(rows.length / pageSize)
  const current = Math.max(0, Math.min(page, pages - 1))
  const visibleRows = rows.slice(current * pageSize, (current + 1) * pageSize)
  const selectedRow = selected === null ? undefined : visibleRows.find(row => rowKey(row) === selected.key)
  useEffect(() => {
    if (selected !== null && !selectedRow) {
      trigger.current = null
      setSelected(null)
    }
  }, [selected, selectedRow])
  const close = () => { setSelected(null); trigger.current?.focus() }
  const changePage = next => { setSelected(null); setPage(next) }
  return h('section', { className: 'dwb-us-details', onKeyDown: event => { if (event.key === 'Escape' && selectedRow) { event.stopPropagation(); close() } } },
    h('div', { className: 'dwb-us-detail-controls' },
      h('span', { className: 'dwb-us-cap', role: 'status' }, t('usage.details.summary', { days: data.windowN, n: rows.length })),
      pages > 1 ? h('div', { className: 'dwb-us-pagination' },
        h('button', { type: 'button', disabled: current === 0, onClick: () => changePage(current - 1) }, t('usage.details.previous')),
        h('span', { role: 'status' }, `${current + 1} / ${pages}`),
        h('button', { type: 'button', disabled: current + 1 === pages, onClick: () => changePage(current + 1) }, t('usage.details.next'))) : null,
      h('input', { type: 'search', value: search, 'aria-label': t('usage.details.search'), placeholder: t('usage.details.search'), onChange: event => { setSearch(event.target.value); setPage(0) } })),
    rows.length === 0 ? h('p', { role: 'status' }, query && list.length ? t('usage.details.empty') : t('usage.details.noRecords', { days: data.windowN })) : h('div', { className: 'dwb-us-tablewrap', tabIndex: 0, role: 'region', 'aria-label': t(`usage.tabs.${view}`) },
      h('table', { className: 'dwb-us-detail-table' },
        h('thead', null, h('tr', null, h('th', null, t('usage.details.name')), ...columns.map(([key, label]) => h('th', { key, 'aria-sort': sortable(key) ? (activeSort === key ? 'descending' : 'none') : undefined },
          sortable(key) ? h('button', { type: 'button', onClick: () => { setSort(sort === key ? null : key); setPage(0) } }, label.startsWith('usage.') ? t(label) : label, activeSort === key ? h(ui.IconChevronDownOutlineRegular) : null) : (label.startsWith('usage.') ? t(label) : label))))),
        h('tbody', null, visibleRows.map((row, index) => {
          const expanded = selectedRow === row
          return h(Fragment, { key: rowKey(row) ?? index },
            h('tr', { className: row.anomaly ? 'hot' : undefined },
              h('td', null, h('button', {
                type: 'button', className: 'dwb-us-detail-name', 'aria-expanded': expanded,
                onClick: event => { trigger.current = event.currentTarget; setSelected(expanded ? null : { key: rowKey(row) }) },
              }, h(expanded ? ui.IconChevronUpOutlineRegular : ui.IconChevronDownOutlineRegular), h('span', null, nameOf(row))),
              row.ws ? h('small', null, row.ws) : null,
              row.anomaly ? h('small', { className: 'dwb-us-detail-alert' }, t('usage.details.abnormalBaseline', { value: usageTokens(row.todayTokens), median: usageTokens(row.median) })) : null),
              ...columns.map(([key, , format]) => h('td', { key }, key === 'money' ? usageChargeText(t, row, rate) : format(value(row, key))))),
            expanded ? h('tr', null, h('td', { className: 'dwb-us-inline', colSpan: columns.length + 1 },
              h(UsageDetailExpansion, { selectedRow, tools, nameOf, seconds, close }))) : null)
        })))))
}

function UsageDetailExpansion({ selectedRow, tools, nameOf, seconds, close }) {
  const t = usageT
  const distributions = tools ? [['result', selectedRow.result, usageTokens], ['duration', selectedRow.duration, seconds]] : [['ttft', selectedRow.ttft, seconds], ['tps', selectedRow.tps, value => value == null ? '—' : usageCount(value)], ['context', selectedRow.context, usageTokens], ['output', selectedRow.output, usageTokens]]
  return h('section', { className: 'dwb-us-detail-expanded' },
      h('header', null, h('h5', null, nameOf(selectedRow)), h('button', { type: 'button', 'aria-label': t('usage.details.close'), onClick: close }, h(ui.IconCloseOutlineRegular))),
      h('p', { className: 'dwb-us-cap' }, t('usage.details.today', { value: usageTokens(selectedRow.todayTokens), median: usageTokens(selectedRow.median), days: selectedRow.baselineN })),
      h('div', { className: 'dwb-us-tablewrap' }, h('table', { className: 'dwb-us-detail-table' },
        h('thead', null, h('tr', null, h('th', null, t('usage.details.distribution')), h('th', null, t('usage.details.samples')), ...['p50', 'p90', 'p99'].map(x => h('th', { key: x }, x)))),
        h('tbody', null, distributions.map(([key, stats, format]) => h('tr', { key }, h('td', null, t(`usage.details.${key}`)), h('td', null, stats?.n ?? '—'), ...['p50', 'p90', 'p99'].map(x => h('td', { key: x }, stats?.[x] == null ? '—' : format(stats[x])))))))),
      selectedRow.reasons && Object.keys(selectedRow.reasons).length ? h('p', { className: 'dwb-us-cap' }, Object.entries(selectedRow.reasons).map(([code, n]) => `${code}: ${n}`).join(' · ')) : null)
}

/** 金额和汇率提示都要与当前概览一致。 */
function sameUsageRate(a, b) {
  return a?.rate === b?.rate && a?.day === b?.day && a?.date === b?.date
}

/**
 * 页面入口。数字按范围分别存着，切回看过的范围不再读接口；刷新时扔掉别的范围，只重读当前的。
 */
function UsagePage() {
  const t = usageT
  const [scope, setScope] = useState('all')
  const [view, setView] = useState('overview')
  const [range, setRange] = useState(usageStoredRange)
  // 全页只用人民币：每次读概览都带 rmb=1，宿主自动查询并缓存汇率，无可用记录时分币种显示。
  const clearPick = useRef(null)
  const [byScope, setByScope] = useState({})
  const [loading, setLoading] = useState(true)
  const [failedScope, setFailedScope] = useState(null)
  const [balance, setBalance] = useState(null)
  const shown = useRef(undefined)
  const ticket = useRef(0)
  const alive = useRef(true)
  const monitorRef = useRef(null), jumpToMonitor = useRef(false)
  useEffect(() => {
    if (view === 'overview' && jumpToMonitor.current) { jumpToMonitor.current = false; monitorRef.current?.scrollIntoView({ block: 'start' }) }
  }, [view])
  const load = useCallback(async (target) => {
    const mine = ++ticket.current
    setScope(target)
    setLoading(true)
    setFailedScope(null)
    try {
      const data = await usageFetchJson(`${USAGE_OVERVIEW_PATH}?group=${target}&rmb=1`)
      // 过期响应直接丢弃，避免覆盖较新的汇率缓存或侧栏卡片数据。
      if (!alive.current || mine !== ticket.current) return
      // 以实际计价的概览为准。汇率请求本身成功还不能更新侧栏共用的记录。
      const previousRate = usageRmbToday()
      const changedRate = !sameUsageRate(previousRate, data.rmb)
      if (changedRate || previousRate?.fetchedAt !== data.rmb?.fetchedAt) usageRmbSet(data.rmb ?? null)
      if (target === 'all') usageCardSink?.(data)
      else if (changedRate) usageCardSink?.(null)
      setByScope(current => {
        const compatible = Object.entries(current).filter(([, item]) => item.today === data.today && item.todayStart === data.todayStart && sameUsageRate(item.rmb, data.rmb))
        return { ...Object.fromEntries(compatible), [target]: data }
      })
      setLoading(false)
    } catch {
      // 读失败时留着已有的数字，页面上给出重试。
      if (alive.current && mine === ticket.current) {
        setLoading(false)
        setFailedScope(target)
        const previous = shown.current?.scope ?? target
        setScope(previous)
      }
    }
  }, [])
  const balanceTicket = useRef(0)
  const loadBalance = useCallback(async (fresh) => {
    const mine = ++balanceTicket.current
    const current = () => alive.current && mine === balanceTicket.current
    const block = await usageFetchBalance(fresh, current)
    if (current()) setBalance(previous => usageNextBalance(previous, block))
  }, [])
  useEffect(() => {
    alive.current = true
    if (usageStore?.has('model-settings')) {
      void fetch('api/dsh-workbench.model-capabilities/open', { method: 'POST', credentials: 'same-origin' }).catch(() => {})
    }
    void load('all')
    const off = watchUsageQuota(() => {
      balanceTicket.current++
      setBalance(null)
    }, () => { void loadBalance(false) })
    return () => { alive.current = false; off() }
  }, [load, loadBalance])
  const choose = (next) => {
    setScope(next)
    if (!Object.hasOwn(byScope, next) || !usageSameDay(byScope[next], Date.now())) {
      setByScope(current => Object.fromEntries(Object.entries(current).filter(([key]) => key !== next)))
      void load(next)
    }
    else {
      ticket.current++
      setLoading(false)
      setFailedScope(null)
    }
  }
  const chooseRange = (next) => {
    clearPick.current?.()
    setRange(next)
    usageStoreRange(next)
  }
  const refresh = () => {
    setByScope(current => (!Object.hasOwn(current, scope) ? {} : { [scope]: current[scope] }))
    void load(scope)
    void loadBalance(true)
  }
  if (Object.hasOwn(byScope, scope)) shown.current = { scope, data: byScope[scope] }
  const data = shown.current?.data
  const displayedScope = shown.current?.scope
  // 页面上各处的金额按这次概览带回的汇率记录折算（没有就分币种）。
  const rate = data?.rmb?.rate ?? null
  if (data === undefined) {
    return h('div', { className: 'dwb-us-page' },
      h('div', { className: 'dwb-us-pg' },
        h('div', { className: 'dwb-us-top' }, h('h4', null, t('usage.title'))),
        failedScope !== null
          ? h('div', { className: 'dwb-us-state' },
            h('span', null, t('usage.error')),
            h(ui.Button, { variant: 'outline', size: 'sm', onClick: () => { void load(failedScope) } }, t('usage.retry')))
          : h('div', { className: 'dwb-us-state' }, t('usage.loading'))))
  }
  const unreadable = data.unreadable ?? 0
  const base = usageVerdict(data.vitals)
  // 读不了的会话算一项异常（监控表里有一行「会话读取失败」）；额度读取失败的套餐每个一项（监控表里有一行「额度读取失败」）。
  // 画红点的套餐（读取失败，含显示旧数据的）每个算一项异常。
  const quotaFailed = balance?.failed ? 1 : balance?.problems?.length ?? 0
  const verdict = unreadable > 0 || quotaFailed > 0 ? { ...base, bad: base.bad + (unreadable > 0 ? 1 : 0) + quotaFailed, serious: true } : base
  const scopes = data.groupsAvailable.filter(group => group.id === 'all' || group.sessions > 0)
  const empty = !(data.life.hasRecords ?? (data.life.tokens || data.life.tools || data.life.req || data.life.retries || data.life.comp))
  return h('div', { className: 'dwb-us-page' },
    h('div', { className: 'dwb-us-pg' },
      h('div', { className: 'dwb-us-top' },
        h('h4', null, t('usage.title')),
        h('span', { className: 'dwb-us-grow' }),
        empty && unreadable === 0 && quotaFailed === 0 ? null : h('button', {
          type: 'button',
          className: 'dwb-us-verdict',
          onClick: () => { if (view === 'overview') monitorRef.current?.scrollIntoView({ block: 'start' }); else { jumpToMonitor.current = true; setView('overview') } },
        },
        verdict.bad > 0 ? h(Fragment, null,
          h('i', { className: 'dwb-us-dot', style: { background: verdict.serious ? 'var(--dwb-us-serious)' : 'var(--dwb-us-warn)' } }),
          h('b', null, t('usage.verdict.bad', { n: verdict.bad })),
          verdict.ok ? ' · ' : null) : null,
        verdict.ok ? t('usage.verdict.ok', { n: verdict.ok }) : verdict.bad ? null : t('usage.verdict.insufficient')),
        scopes.length > 2 ? h(UsageSegment, {
          id: 'dwb-us-scope',
          panelId: 'dwb-us-body',
          label: t('usage.scope'),
          value: displayedScope,
          onChange: choose,
          options: scopes.map(group => ({ value: group.id, label: ['all', 'whale', 'other'].includes(group.id) ? t(`usage.scope.${group.id}`) : group.id })),
        }) : null,
        h('button', { type: 'button', className: 'dwb-us-refresh', 'aria-label': t('usage.refresh'), disabled: loading, onClick: refresh },
          h(ui.IconRefreshOutlineRegular, null),
          h('span', null, loading ? t('usage.loading') : data.nowHm))),
      h('div', { className: 'dwb-us-views-scroll' }, h(UsageSegment, { id: 'dwb-us-views', panelId: 'dwb-us-view-body', label: t('usage.tabs'), value: view, onChange: setView, options: ['overview', 'sessions', 'models', 'tools', 'providers'].map(value => ({ value, label: t(`usage.tabs.${value}`) })) })),
      view === 'overview' && !empty ? h('div', { className: 'dwb-us-rangebar' },
        h(UsageRangeTabs, { t, id: 'dwb-us-range', value: range, onChange: chooseRange, className: 'dwb-us-seg-range' }),
        null) : null,
      failedScope !== null ? h('div', { className: 'dwb-us-cap' },
        t('usage.error'), ' ',
        h(ui.Button, { variant: 'outline', size: 'sm', onClick: () => { void load(failedScope) } }, t('usage.retry'))) : null,
      h('div', { id: 'dwb-us-body', ...(scopes.length > 2 ? { role: 'tabpanel', 'aria-labelledby': `dwb-us-scope-${displayedScope}` } : {}) },
      h('div', { id: 'dwb-us-view-body', role: 'tabpanel', 'aria-labelledby': `dwb-us-views-${view}` },
        view !== 'overview' ? h(UsageDetailTable, { key: view, data, view, rate, scope: displayedScope }) : empty
          ? h(Fragment, null,
            h('div', { className: 'dwb-us-state' }, h('b', null, t('usage.empty.title'))),
            balance === null ? null : h(UsageBalance, { block: balance }),
            // 全部会话都读不了时没有别的数据，监控里仍要有「会话读取失败」这一行。
            unreadable > 0 || quotaFailed > 0 ? h('section', { className: 'dwb-us-sec', ref: monitorRef },
              h('header', { className: 'dwb-us-sh' }, h('h5', null, t('usage.monitor.title'))),
              h('div', { className: 'dwb-us-tb' },
                h(UsageFailures, { unreadable, balance }))) : null)
          : h('div', { className: 'dwb-us-cols' },
          h(UsageSide, { data, balance, range, rate }),
          h('main', { className: 'dwb-us-main' },
            h(UsageCharts, { data, t, range, clearRef: clearPick, isPageActive: usageIsPageActive }),
            h(UsageMonitor, { data, sectionRef: monitorRef, rate, unreadable, balance }),
            h(UsageSessions, { data, rate }),
            h(UsageProviders, { data }),
            h(UsageDistribution, { data, rate }),
            h(UsageMonths, { data, rate })))))))
}

/** 卡片常驻的记录在这台机器上，读不到时不常驻。 */
function usageCardLoadPinned() {
  try {
    return window.localStorage.getItem(USAGE_CARD_PINNED_KEY) === '1'
  } catch {
    // 存储被禁用时（隐私模式）localStorage 会抛错，不常驻是默认样子。
    return false
  }
}

function usageCardSavePinned(pinned) {
  try {
    window.localStorage.setItem(USAGE_CARD_PINNED_KEY, pinned ? '1' : '0')
  } catch {
    // 存储被禁用时这次会话里照样能常驻，只是下次不记得。
  }
}

/**
 * 展开后那几行的文字和数字。每行只写一个短的值、不换行；细节放进 tip，悬停时显示，也进卡片的无障碍名称。
 * @param {{today: object | null, extra: {block: object | null} | null, period: {peak: boolean, until: number | null} | undefined, queried: string | undefined}} facts 卡片的数据。
 * @returns {Array<{key: string, label: string, value?: string, parts?: Array<{text: string, tone?: string}>, tone?: string, gap?: boolean, tip?: string}>} 每行一个对象；parts 是额度的两个百分比，各自带颜色。
 */
function usageCardRows({ today, extra, period, queried }) {
  const t = usageT
  const rows = []
  // 金额各币种自己的数；概览有汇率时折成人民币，提示里写明汇率和参考汇率的日子。
  const rate = today?.rmb?.rate ?? null
  if (today !== null) {
    if (today.bad > 0) {
      const names = today.anomalies.map(key => t(`usage.vital.${key}`)).join(t('usage.list.items'))
      rows.push({ key: 'bad', label: t('usage.card.deviations', { n: today.bad }), tone: 'warn', tip: today.baselineDays === null ? names : t('usage.card.badTip', { names, days: today.baselineDays }) })
    }
    rows.push({ key: 'requests', label: t('usage.card.requests'), value: usageCount(today.requests) })
    rows.push({ key: 'hit', label: t('usage.vital.hit'), value: today.hit === null ? '—' : `${Math.round(today.hit)}%` })
    // 卡片的一行只放金额，提示列出所有未计价模型。
    const money = typeof today.cost === 'number' ? { CNY: today.cost } : today.cost ?? {}
    const priced = (today.pricedRequests ?? Object.keys(money).length) > 0
    const unpriced = (today.unpricedRequests ?? today.priceMissing.length) > 0
    const tip = [
      unpriced ? t('usage.card.priceMissingTip', { models: today.priceMissing.map(model => model ?? t('usage.models.unknown')).join(t('usage.list.items')) }) : null,
      today.rmb ? usageRateText(t, today.rmb, today.day) : null,
    ].filter(text => text !== null).join('\n')
    rows.push({
      key: 'cost', label: t('usage.card.cost'),
      value: priced ? usageMoneyText(money, rate) : unpriced ? t('usage.details.noPrice') : '—',
      ...(tip === '' ? {} : { tip }),
    })
  }
  const block = extra?.block ?? null
  if (block !== null) {
    let gap = true
    const add = row => { rows.push({ ...row, gap }); gap = false }
    if (block.failed) add({ key: 'quota-error', label: usageQuotaError(block), tip: usageQuotaError(block) })
    block.balances.forEach((balance, index) => {
      add({ key: `balance-${balance.currency}`, label: index === 0 ? t('usage.balance.deepseek') : balance.currency, value: usageBalanceText(balance) })
    })
    const official = today?.official
    if (block.balances.length && (official?.pricedRequests || official?.unpricedRequests)) {
      add({ key: 'official', label: t('usage.card.official'), value: usageChargeText(t, official, rate) })
    }
    if (block.balances.length > 0 && period?.until > Date.now()) {
      const time = usageResetTime(new Date(period.until).toISOString())
      add({ key: 'peak', label: t(period.peak ? 'usage.card.peak' : 'usage.card.offPeak', { time }) })
    }
    const plans = usageCardPlans(block.plans)
    if (plans.length > 0) {
      rows.push({ key: 'quota', label: t('usage.card.quota'), value: `${t('usage.quota.5h')} · ${t('usage.quota.week')}`, tone: 'legend', gap: true })
      gap = false
    }
    for (const plan of plans) add(usageCardPlanRow(plan))
    for (const { id, label } of usageCachedReadings(block)) {
      if (id === 'deepseek-official' || plans.some(plan => plan.id === id)) add({ key: `reading-${id}`, label, tip: label })
    }
    for (const problem of block.problems) {
      const label = t(problem.stale ? 'usage.card.stale' : 'usage.card.problem', { name: usageQuotaName(problem.id, problem.name), state: t(`usage.quota.state.${problem.state}`), time: usageSnapshotTime(problem.queriedAt) })
      // 一行放不下时末尾是省略号，整句在提示里。
      add({ key: `problem-${problem.id}`, label, tip: label })
    }
  }
  if (queried !== undefined) rows.push({ key: 'queried', label: t('usage.balance.queried', { time: queried }), gap: true })
  return rows
}

/**
 * 额度的一行：两个百分比依次是 5 小时和本周（没有的窗口写「—」），到 75% 橙色、到 100% 红色；提示写全名和每个窗口的百分比（到 100% 写「已用尽」）、重置时间。
 * @param {{id: string, name: string, h5?: {percent: number, resetsAt?: string}, week?: {percent: number, resetsAt?: string}}} plan usageCardPlans 的一项。
 * @returns {{key: string, label: string, parts: Array<{text: string, tone?: string}>, tip: string}} 这一行。
 */
function usageCardPlanRow(plan) {
  const t = usageT
  const part = item => (item === undefined ? { text: '—' }
    : { text: usageQuotaPercent(item.percent), ...(item.percent >= 100 ? { tone: 'serious' } : item.percent >= USAGE_QUOTA_HOT_PERCENT ? { tone: 'warn' } : {}) })
  const line = (key, item) => {
    if (item === undefined) return []
    const full = item.percent >= 100, time = usageResetTime(item.resetsAt)
    const copy = full ? (time ? 'usage.card.windowFull' : 'usage.card.windowFullNoReset') : (time ? 'usage.card.window' : 'usage.card.windowNoReset')
    return [t(copy, { window: t(USAGE_QUOTA_LABELS[key]), percent: usageQuotaPercent(item.percent), time })]
  }
  const name = usageQuotaName(plan.id, plan.name)
  return { key: `plan-${plan.id}`, label: name, parts: [part(plan.h5), part(plan.week)], tip: [name, ...line('5h', plan.h5), ...line('week', plan.week)].join('\n') }
}

/**
 * 卡片展开后的一行。有 tip 时用 DSH 的 ui.Tooltip 悬停显示：细节只用提示，不用卡片，也没有可点的东西。
 * @param {{row: {label: string, value?: string, parts?: Array<{text: string, tone?: string}>, tone?: string, gap?: boolean, tip?: string}}} props usageCardRows 的一行。
 * @returns {object} 这一行。
 */
function UsageCardRow({ row }) {
  const value = row.parts !== undefined
    ? h('b', null, row.parts.flatMap((part, index) => [...(index > 0 ? [' · '] : []), h('span', { key: index, 'data-tone': part.tone }, part.text)]))
    : row.value === undefined ? null : h('b', null, row.value)
  const line = h('div', {
    className: 'dwb-us-glance-row',
    'data-tone': row.tone,
    'data-gap': row.gap ? 'true' : undefined,
  }, h('span', null, row.label), value)
  return row.tip === undefined ? line : h(ui.Tooltip, { label: row.tip, delayMs: USAGE_CARD_TIP_DELAY_MS }, line)
}

/**
 * 侧边栏底部的速览卡片，也是用量主页唯一的入口。默认一行今日用量；鼠标停上去展开，移开收回；右边的按钮让它常驻，
 * 再点一下、按 Esc 收回，收回后鼠标移开之前不再因为悬停展开。点卡片打开用量主页，已经打开时回到会话。
 * 没有定时器：挂载、窗口回到前台、有会话结束、展开时才考虑读，判断见 usageCardShouldRead。悬停展开的延迟也由 CSS 动画做，
 * 动画开始（鼠标真的停住了）才读。余额只在展开时读，宿主有 5 分钟缓存。
 * @param {{wide: boolean}} props 侧边栏是不是展开状态；收成图标栏时只留一个图标入口，不读数据。
 * @returns {object} 卡片。
 */
function UsageCard({ wide }) {
  const t = usageT
  const [pinned, setPinned] = useState(usageCardLoadPinned)
  const [hover, setHover] = useState(false)
  const [quiet, setQuiet] = useState(false)
  const [overview, setOverview] = useState(null)
  const [extra, setExtra] = useState(null)
  const subscribePanel = useCallback(listener => usageCtx.layout.panelInfo.subscribe(listener), [])
  const active = React.useSyncExternalStore(subscribePanel, () => usageCtx.layout.panelInfo.getSnapshot().activePanelId === USAGE_PANEL_ID)
  const open = pinned || (hover && !quiet)
  const sync = useRef({ readAt: null, attemptedAt: null, extraAt: null, extraRevision: 0, revision: 0, dirty: false, busy: false, open, hover: false, alive: false })
  sync.current.open = open
  const readExtra = useCallback(async (force) => {
    const state = sync.current
    if (!usageStore.has('quota') || document.visibilityState === 'hidden') return
    const now = Date.now()
    if (!force && state.extraAt !== null && now - state.extraAt < USAGE_CARD_MIN_GAP_MS) return
    state.extraAt = now
    const revision = ++state.extraRevision
    const block = await usageFetchBalance(false)
    if (state.alive && revision === state.extraRevision) setExtra(previous => ({ block: usageNextBalance(previous?.block, block) }))
  }, [])
  const read = useCallback(async () => {
    const state = sync.current
    if (state.busy) return
    const revision = ++state.revision
    state.attemptedAt = Date.now()
    state.busy = true
    if (state.open && state.alive) void readExtra(true)
    state.dirty = false
    try {
      const data = await usageFetchJson(`${USAGE_OVERVIEW_PATH}?group=all&rmb=1`)
      if (state.alive && state.revision === revision) {
        state.readAt = Date.now()
        state.snapshot = data
        setOverview(data)
      }
    } catch {
      // 读失败时留着上次的数字，窗口下次回到前台再读。
      if (state.revision === revision) state.dirty = true
    }
    if (state.revision === revision) state.busy = false
  }, [readExtra])
  const consider = useCallback((manual) => {
    const state = sync.current
    const focused = document.visibilityState === 'visible' && document.hasFocus()
    if (usageCardShouldRead({ ...state, focused, manual: manual === true, now: Date.now() })) void read()
  }, [read])
  const collapse = useCallback(() => {
    usageCardSavePinned(false)
    setPinned(false)
    setQuiet(sync.current.hover)
  }, [])
  useEffect(() => {
    const state = sync.current
    if (!wide) {
      // 图标栏不订阅会话和提供商，恢复宽栏时按间隔补读。
      state.dirty = true
      state.extraAt = null
      setExtra(null)
      return
    }
    state.alive = true
    const status = usageCtx.uiSession.sessionStatus
    let before = status.getSnapshot()
    const offStatus = status.subscribe(() => {
      const after = status.getSnapshot()
      const finished = usageSessionFinished(before, after)
      before = after
      if (finished) {
        state.dirty = true
        consider()
      }
    })
    const onKey = event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const action = usageCardEscapeAction({
        open: state.open,
        pageActive: usageIsPageActive(),
        hovering: state.hover,
        typing: usageCardTyping(event.target),
        blocked: document.querySelector('[role="dialog"],[role="menu"],[role="listbox"]') !== null,
      })
      if (action === 'collapse') collapse()
      else if (action === 'close-page') usageCtx.layout.selectPanel(null)
    }
    window.addEventListener('focus', consider)
    document.addEventListener('visibilitychange', consider)
    document.addEventListener('keydown', onKey)
    usageCardSink = data => {
      state.revision++
      state.busy = false
      if (data === null) {
        // 分组里改变了折算方式，不能把这个分组的数字当作全量数据。
        state.readAt = null
        state.snapshot = null
        state.dirty = true
        setOverview(null)
        if (document.visibilityState === 'visible' && document.hasFocus()) void read()
        return
      }
      state.readAt = Date.now()
      state.snapshot = data
      state.dirty = false
      setOverview(data)
      if (state.open) void readExtra(true)
    }
    consider()
    const offQuota = watchUsageQuota(() => {
      state.extraRevision++
      state.extraAt = null
      setExtra(null)
    }, () => { if (state.open) void readExtra(false) })
    return () => {
      state.alive = false
      state.extraRevision++
      state.revision++
      state.busy = false
      usageCardSink = null
      offStatus()
      offQuota()
      window.removeEventListener('focus', consider)
      document.removeEventListener('visibilitychange', consider)
      document.removeEventListener('keydown', onKey)
    }
  }, [wide, consider, read, readExtra, collapse])
  const go = () => { usageCtx.layout.selectPanel(active ? null : USAGE_PANEL_ID) }
  const action = t(active ? 'usage.card.back' : 'usage.card.open')
  if (!wide) {
    return h(ui.Tooltip, { label: action, delayMs: 500 },
      h('button', {
        type: 'button',
        className: 'dwb-us-glance-rail',
        'aria-label': action,
        'aria-current': active ? 'page' : undefined,
        onClick: go,
      }, h(ui.IconDataOutlineRegular, null)))
  }
  const reveal = () => {
    consider(true)
    void readExtra(false)
  }
  const toggle = () => {
    if (pinned) {
      collapse()
      return
    }
    usageCardSavePinned(true)
    setPinned(true)
    setQuiet(false)
    reveal()
  }
  const today = overview === null ? null : usageCardToday(overview)
  const value = today === null ? '—' : t('usage.chart.totalTokens', { value: usageTokens(today.tokens) })
  const rows = open ? usageCardRows({ today, extra, period: overview?.period, queried: overview?.nowHm }) : []
  const spoken = [action, t('usage.card.today'), value, ...rows.map(row => [row.label, row.value ?? row.parts?.map(part => part.text).join(' · '), row.tip].filter(Boolean).join(' '))]
  return h('div', {
    className: 'dwb-us-glance',
    onMouseEnter: () => {
      sync.current.hover = true
      setHover(true)
    },
    onMouseLeave: () => {
      sync.current.hover = false
      setHover(false)
      setQuiet(false)
    },
  },
  h('button', {
    type: 'button',
    className: 'dwb-us-glance-main',
    'aria-label': spoken.join(t('usage.list.parts')),
    'aria-current': active ? 'page' : undefined,
    onClick: go,
  },
  h('div', { className: 'dwb-us-glance-head' },
    h(ui.IconDataOutlineRegular, null),
    h('span', null, t('usage.card.today')),
    today !== null && today.bad > 0 ? h('i', { className: 'dwb-us-dot', style: { background: today.serious ? 'var(--dwb-us-serious)' : 'var(--dwb-us-warn)' } }) : null,
    h('b', null, value)),
  open ? h('div', {
    className: 'dwb-us-glance-body',
    'data-reveal': pinned ? undefined : 'true',
    onAnimationStart: reveal,
  }, rows.map(row => h(UsageCardRow, { key: row.key, row }))) : null),
  h('button', {
    type: 'button',
    className: 'dwb-us-glance-toggle',
    'aria-label': t(pinned ? 'usage.card.collapse' : 'usage.card.expand'),
    'aria-expanded': open,
    'aria-pressed': pinned,
    onClick: toggle,
  }, h(pinned ? ui.IconChevronDownOutlineRegular : ui.IconChevronUpOutlineRegular, null)))
}

/**
 * 挂载用量主页（插件页里这一行开着时调用）：侧边栏卡片和主区页面。
 * @param {{ctx: object, store: object, t: Function}} app 入口上下文。
 * @returns {() => void} 撤销函数，这一行关掉时撤掉全部。
 */
export function applyUsage(app) {
  const { ctx } = app
  usageCtx = ctx
  usageStore = app.store
  usageT = app.t
  const disposers = [mountModuleStyle('dsh-workbench-usage', USAGE_CSS)]
  disposers.push(ctx.effect(() => ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action',
    id: USAGE_CARD_ID,
    locale: PACKAGE_NAME,
  }, UsageCard)), '@miint-sunny/dsh-workbench/usage: sidebar card'))
  disposers.push(ctx.effect(() => ctx.slots.inject('main', function* () {
    yield ctx.slots.register({
      name: 'main',
      key: USAGE_PANEL_ID,
      locale: PACKAGE_NAME,
      children: { [USAGE_PALETTE_SLOT]: { kind: 'list', scope: 'root' } },
    }, UsagePage)
    yield ctx.slots.register({
      name: USAGE_PALETTE_SLOT,
      id: USAGE_PANEL_ID,
      label: () => app.t('usage.paletteLabel'),
    }, () => null)
  }), '@miint-sunny/dsh-workbench/usage: page'))
  return () => {
    for (const dispose of disposers.splice(0).reverse()) dispose()
    usageCtx = undefined
    usageStore = undefined
    usageT = undefined
  }
}

defineFeature('usage', { inject: USAGE_INJECT, zh: USAGE_ZH, en: USAGE_EN, mount: applyUsage })
