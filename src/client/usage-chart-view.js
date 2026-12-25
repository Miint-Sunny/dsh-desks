/**
 * 用量页最上面的图：第一张（六个范围，热力图或柱状图）、第二张（详情）和每张图下面的数字。
 * 范围由页面持有（左侧汇总跟着它），存在这台机器上；详情开关同样存着，指标和选中在 UsageCharts 里不存。计算在 usage-charts.js。
 * 7 天和热力图的详情按选中日显示。今日、24 小时直接在当前图下显示选中小时的数字。
 */
import { usageTokens, usageApiMoney, usageChargeText, usageMoneyCompare, usageCount, usagePercent, usageMonthDay, usageHeatLevel } from './usage-model.js'
import { USAGE_RANGES, USAGE_DEFAULT_RANGE, usageIsSmallRange, usageHasHours, usageHeatGridOf, usageHeatTracks, usageHeatCuts, usageHeatMove, usageRangeStats, usageBarMove, usageBarView, usageBarAxis, usageBarGeometry, usageSigned, usageViewStats, usageHourStats, usagePickStats, usageUseValue, usageSumUse } from './usage-charts.js'

const USAGE_RANGE_KEY = 'dsh-workbench.usage.range'
const USAGE_DETAILS_KEY = 'dsh-workbench.usage.details'
/**
 * 图的指标：token、估算费用、模型请求。金额各是各币种的数，所以估算费用没有汇率时每个有的币种一项（`c:USD`，名字写币种），
 * 有汇率时合成一项（`c`，页面按汇率折）。
 * @param {Record<string, number>} money 累计的金额（各币种）。
 * @param {number | null | undefined} [rate] 汇率。
 * @param {Function} t 翻译函数。
 * @returns {Array<[string, string]>} 指标和写好的名字。
 */
export function usageChartMetrics(money, rate, t) {
  return [
    ['tokens', t('usage.metric.tokens')],
    ...(rate != null ? [['c', t('usage.metric.cost')]] : Object.keys(money ?? {}).sort(usageMoneyCompare).map(cur => [`c:${cur}`, t('usage.metric.costIn', { cur: t(`usage.cur.${cur}`) })])),
    ['n', t('usage.metric.requests')],
  ]
}
const USAGE_HEAT_KEYS_ID = 'dwb-us-heat-keys'

function usageChartRead(key) {
  try {
    return window.localStorage.getItem(key)
  } catch {
    // 存储被禁用时（隐私模式）localStorage 会抛错，用默认值。
    return null
  }
}

function usageChartWrite(key, value) {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // 存储被禁用时这次照样能切，只是下次不记得。
  }
}

/** @returns {string} 上次选的范围；没存过或存的值不认识时是默认范围。 */
export function usageStoredRange() {
  const stored = usageChartRead(USAGE_RANGE_KEY)
  return USAGE_RANGES.includes(stored) ? stored : USAGE_DEFAULT_RANGE
}

/** @param {string} range 要记住的范围。 */
export function usageStoreRange(range) {
  usageChartWrite(USAGE_RANGE_KEY, range)
}

/**
 * 页面顶部的范围标签，汇总与图表共用。
 * @param {{t: Function, id: string, value: string, onChange: (range: string) => void, className?: string}} props 当前范围和选择回调。
 * @returns {object} 分段标签。
 */
export function UsageRangeTabs({ t, id, value, onChange, className }) {
  return h(UsageSegment, {
    id,
    panelId: 'dwb-us-chart-panel',
    className,
    label: t('usage.range.label'),
    value,
    onChange,
    options: USAGE_RANGES.map(range => ({ value: range, label: t(`usage.range.${range}`) })),
  })
}

/**
 * 按键的目标是不是在打字。
 * @param {EventTarget | null} target 事件目标。
 * @returns {boolean} 焦点在输入框里时是真。
 */
export function usageCardTyping(target) {
  return target instanceof Element && target.closest('input,textarea,[contenteditable="true"]') !== null
}

/**
 * DSH 的分段标签，字号和高度压到数据页的密度（样式在 .dwb-us-seg）。
 * `value` 不在选项里时一个都不选中，这时加 `dwb-us-seg-none` 把滑块藏起来。
 */
export function UsageSegment({ id, label, value, onChange, options, panelId, className = '' }) {
  const none = options.every(option => option.value !== value)
  return h(ui.SegmentedTabs, {
    className: `dwb-us-seg ${className}${none ? ' dwb-us-seg-none' : ''}`,
    size: 'sm',
    label,
    value,
    onChange,
    items: options.map(option => ({ ...option, id: `${id}-${option.value}`, panelId })),
  })
}

const usageChartIsCost = metric => metric === 'c' || metric.startsWith('c:')

function usageMetricText(t, value, metric, converted = false) {
  if (value == null) return '—'
  if (metric === 'tokens') return t('usage.chart.totalTokens', { value: usageTokens(value) })
  if (metric === 'n') return t('usage.chart.totalRequests', { value: value.toLocaleString('en-US') })
  const currency = metric === 'c' ? 'CNY' : metric.slice(2)
  return (metric === 'c' && converted ? '≈ ' : '') + usageApiMoney(value, currency)
}

function usageChartTotal(t, use, metric, rate) {
  if (usageChartIsCost(metric)) return usageChartMoney(t, use, metric, rate)
  return usageMetricText(t, usageUseValue(use, metric, rate), metric)
}

function usageChartMoney(t, use, metric, rate) {
  return usageChargeText(t, use, rate, metric.startsWith('c:') ? metric.slice(2) : null)
}

function usageChartTick(value, metric) {
  if (usageChartIsCost(metric)) {
    const currency = metric === 'c' ? 'CNY' : metric.slice(2)
    const digits = value > 0 ? Math.max(2, 1 - Math.floor(Math.log10(value))) : 2
    // 极小的单价仍要区分顶格、半高和零，同时限制轴宽与 Intl 的小数位数。
    if (digits > 8) return (currency === 'USD' ? '$' : '¥') + value.toExponential(2)
    return usageApiMoney(value, currency, digits)
  }
  return metric === 'tokens' && value >= 1000 ? usageTokens(value) : String(value)
}

function usageChartAria(t, label, use, metric, rate) {
  return t('usage.chart.cell', { label, tokens: usageTokens(use.tokens), cost: usageChartMoney(t, use, metric, rate), n: usageCount(use.n) })
}

const usageClockLabel = (t, slot) => {
  const hour = String(slot.hour).padStart(2, '0')
  const time = slot.minute ? `${hour}:${String(slot.minute).padStart(2, '0')}` : t('usage.chart.hour', { hour })
  return time + (slot.offset ? ` UTC${slot.offset}` : '')
}
const usageHourLabel = (t, slot) => `${slot.day} ${usageClockLabel(t, slot)}`
/** 「数值 · 日期」：窄的时候在点后面换行，日期不断开。 */
const usageValueAt = (value, at) => h(Fragment, null, `${value} · `, h('i', null, at))
const usagePeakHour = (t, peak, metric, rate, withDate = false) => (peak === null ? '—' : usageValueAt(usageChartTotal(t, peak.use, metric, rate), withDate ? usageHourLabel(t, peak) : usageClockLabel(t, peak)))

export function usageRangeFacts(t, data, stats, metric) {
  return [
    [t('usage.life.active'), stats.activeDays],
    [t('usage.life.streak'), t('usage.life.days', { n: stats.streak })],
    [t('usage.life.longest'), t('usage.life.days', { n: stats.longest })],
    [t('usage.life.median'), usageMetricText(t, stats.median, metric, stats.converted)],
    [t('usage.life.peak'), stats.peakDay === null ? '—' : usageValueAt(usageChartTotal(t, data.year[stats.peakDay], metric, data.rmb?.rate), stats.peakDay)],
    [t('usage.life.busy'), stats.busyWd == null ? '—' : t('usage.life.busyAt', { weekday: t(`usage.weekday.${stats.busyWd}`), hour: String(stats.busyHour).padStart(2, '0') })],
  ]
}

/**
 * 柱状图下面没有选中时的数字。
 * @param {Function} t 翻译函数。
 * @param {object} view `usageBarView` 的结果。
 * @returns {Array<[string, any]>} 名称和值。
 */
export function usageViewFacts(t, view) {
  const stats = usageViewStats(view)
  const { metric, rate } = view
  if (!stats.lines) {
    return [
      [t('usage.life.active'), stats.activeDays],
      [t('usage.chart.activeHours'), stats.activeHours],
      [t('usage.chart.medianHour'), usageMetricText(t, stats.medianHour, metric, stats.cost.USD > 0)],
      [t('usage.chart.peakHour'), usagePeakHour(t, stats.peak, metric, rate, true)],
    ]
  }
  return [
    [t('usage.chart.vsMedian'), usageSigned(stats.vsMedian)],
    [t('usage.chart.activeHours'), stats.activeHours],
    [t('usage.chart.peakHour'), usagePeakHour(t, stats.peak, metric, rate)],
  ]
}

/** 选中一个小时时多一项缓存命中；没有请求的小时不写。 */
const usageHitFact = (t, hit) => (hit === null ? [] : [[t('usage.chart.hit'), usagePercent(hit, 0)]])

function usageHourFacts(t, view, index) {
  const stats = usageHourStats(view, index)
  const cumulative = usageChartIsCost(view.metric)
    ? usageChartMoney(t, usageSumUse(view.slots.slice(0, index + 1).map(slot => slot.use)), view.metric, view.rate)
    : usageMetricText(t, stats.cum, view.metric)
  return [
    [t('usage.metric.tokens'), usageTokens(stats.tokens)],
    [t('usage.metric.cost'), usageChartMoney(t, view.slots[index].use, view.metric, view.rate)],
    [t('usage.metric.requests'), usageCount(stats.requests)],
    ...(stats.cum === null ? [] : [[t('usage.chart.cumulative'), cumulative]]),
    [t('usage.chart.shareOfWindow'), usagePercent(stats.share, 0)],
    ...usageHitFact(t, stats.hit),
  ]
}

function usagePickFacts(t, data, pick, range, metric, rate) {
  const stats = usagePickStats(data, pick, range, metric, rate)
  const common = [
    [t('usage.metric.tokens'), usageTokens(stats.tokens)],
    [t('usage.metric.cost'), usageChartMoney(t, pick.use, metric, rate)],
    [t('usage.metric.requests'), usageCount(stats.requests)],
  ]
  if (stats.whole) {
    return [
      ...common,
      [t('usage.chart.activeHours'), stats.activeHours ?? '—'],
      [t('usage.chart.peakHour'), usagePeakHour(t, stats.peak, metric, rate)],
      [t('usage.chart.vsActiveMedian'), usageSigned(stats.vsActiveMedian)],
    ]
  }
  return [
    ...common,
    [t('usage.chart.shareOfDay'), usagePercent(stats.shareOfDay, 0)],
    [t('usage.chart.dayTotal'), usageChartIsCost(metric) ? usageChartMoney(t, data.year[pick.day], metric, rate) : usageMetricText(t, stats.dayTotal, metric)],
    [t('usage.chart.dayVsMedian'), usageSigned(stats.dayVsMedian)],
    ...usageHitFact(t, stats.hit),
  ]
}

/** `fit` 为真时列数跟着项数走（3 项三列、4 项四列，窄的时候 4 项两列），不留空格。 */
function UsageFacts({ label, items, fit = false }) {
  return h('div', { className: 'dwb-us-facts', 'aria-live': 'polite' },
    label ? h('div', { className: 'dwb-us-factlabel' }, label) : null,
    h('div', { className: 'dwb-us-hstats', 'data-fit': fit ? items.length : undefined }, items.map(([name, value]) => h('div', { key: name }, h('span', null, name), h('b', null, value)))))
}

/**
 * 标尺按实际字宽从右向左排，避免月初或横滚后只显示半个标签。
 * visibility 保留位置，回滚时可重新测量。截图脚本在同一份 DOM 上也调用此函数。
 * @param {Iterable<HTMLElement>} scrollers 热力图滚动容器。
 */
export function usageFitMonths(scrollers) {
  for (const root of scrollers) {
    const axis = root.querySelector('.dwb-us-axbg')
    if (!axis) continue
    const left = axis.getBoundingClientRect().right
    const edge = root.getBoundingClientRect().right
    const changes = []
    for (const [selector, gap] of [['.dwb-us-month b', 4], ['.dwb-us-dn', 1]]) {
      let right = edge + 0.5
      for (const node of [...root.querySelectorAll(selector)].reverse()) {
        const rect = node.getBoundingClientRect()
        if (rect.width === 0) continue
        const fits = rect.left >= left && rect.right <= right
        if (fits) right = rect.left - gap
        const visibility = fits ? '' : 'hidden'
        if (node.style.visibility !== visibility) changes.push([node, visibility])
      }
    }
    for (const [node, visibility] of changes) node.style.visibility = visibility
  }
}

/**
 * 热力图。方格是正方形，放不下时往左滚动，打开时停在最右边，选中格子不改变滚动位置。`fitAll` 时按列数缩放，尽量一屏放下。
 * 键盘只有一个停靠点（默认是最后一格，也就是现在），方向键在格子之间走。
 */
function UsageHeatMap({ t, grid, metric, rate, selected, onPick, ariaLabel, fitAll }) {
  const scroller = useRef(null)
  // 切换范围会重新挂载热力图。同一范围内刷新数据时，记住用户是否已往左滚动。
  const followToday = useRef(true)
  const [focus, setFocus] = useState(null)
  React.useLayoutEffect(() => {
    const root = scroller.current
    let end
    const align = () => {
      end = root.scrollWidth - root.clientWidth
      if (followToday.current) root.scrollLeft = end
      usageFitMonths([root])
    }
    align()
    if (typeof ResizeObserver === 'undefined') return undefined
    const scroll = () => {
      // 侧栏收起时，上一帧的滚动事件可能晚于下一次布局，不能用新的宽度判断它。
      if (root.scrollWidth - root.clientWidth !== end) return
      followToday.current = end - root.scrollLeft <= 1
      usageFitMonths([root])
    }
    const resize = new ResizeObserver(align)
    resize.observe(root)
    root.addEventListener('scroll', scroll, { passive: true })
    return () => {
      resize.disconnect()
      root.removeEventListener('scroll', scroll)
    }
  }, [grid, t])
  const { template, lineOf } = useMemo(() => usageHeatTracks(grid), [grid])
  const cuts = useMemo(() => usageHeatCuts(grid.cells.map(cell => usageUseValue(cell.use, metric, rate))), [grid, metric, rate])
  const head = grid.kind === 'days' ? 2 : 1
  const allRows = `1 / span ${grid.rows + head}`
  const tabStop = grid.cells[focus] === undefined ? grid.cells.length - 1 : focus
  const monthNames = t('usage.heat.months').split(',')
  const cellLabel = cell => (cell.size === 24 ? cell.day : `${cell.day} ${t('usage.chart.hours', { from: cell.from, to: cell.from + cell.size })}`)
  const onClick = (event) => {
    const button = event.target.closest('[data-index]')
    if (button === null) return
    const index = Number(button.dataset.index)
    setFocus(index)
    onPick(grid.cells[index], index, cellLabel(grid.cells[index]))
  }
  const onKeyDown = (event) => {
    const index = Number(event.target.dataset?.index)
    if (Number.isNaN(index)) return
    const next = usageHeatMove(grid.cells, index, event.key)
    if (next === null) return
    event.preventDefault()
    setFocus(next)
    event.currentTarget.querySelector(`[data-index="${next}"]`)?.focus()
  }
  // 纵轴 38px，每条分隔列 3px 加一个 2px 间隔。显示最近 30 天时给前面的历史留出滚动空间。
  const visibleColumns = fitAll ? grid.cols : 30
  const rules = grid.rules.filter(col => col > grid.cols - visibleColumns).length
  const cellSize = `clamp(8px,calc((100cqw - ${38 + rules * 5}px) / ${visibleColumns} - 2px),22px)`
  return h(Fragment, null,
    h('p', { id: USAGE_HEAT_KEYS_ID, hidden: true }, t('usage.heat.keyboard')),
    h('div', { className: `dwb-us-hscroll ${grid.kind}`, ref: scroller },
      h('div', {
        className: 'dwb-us-hgrid',
        role: 'group',
        'aria-label': ariaLabel,
        'aria-describedby': USAGE_HEAT_KEYS_ID,
        style: { '--cell': cellSize, gridTemplateColumns: template, gridTemplateRows: `18px ${head === 2 ? '16px ' : ''}repeat(${grid.rows},var(--cell))` },
        onClick,
        onKeyDown,
      },
      h('i', { className: 'dwb-us-axbg', style: { gridColumn: 1, gridRow: allRows } }),
      grid.rules.map(col => h('i', { key: col, className: 'dwb-us-rule', style: { gridColumn: lineOf[col] - 1, gridRow: allRows } })),
      grid.months.map((span, index) => h('span', {
        key: span.from,
        className: `dwb-us-month${span.to === grid.cols - 1 && span.to - span.from < 3 ? ' end' : ''}`,
        style: { gridColumn: `${lineOf[span.from]} / ${lineOf[span.to] + 1}`, gridRow: 1 },
      }, h('b', null, index > 0 && grid.months[index - 1].year !== span.year ? span.year : monthNames[span.month - 1]))),
      grid.kind === 'days' ? grid.dayLabels.map(day => h('span', {
        key: day.col,
        className: `dwb-us-dn${day.minor ? ' minor' : ''}${day.today ? ' today' : ''}`,
        style: { gridColumn: lineOf[day.col], gridRow: 2 },
      }, day.date)) : null,
      grid.rowLabels.map(row => h('span', {
        key: row.row,
        className: 'dwb-us-yl',
        style: { gridColumn: 1, gridRow: `${row.row + head + 1} / span ${row.span}` },
      }, grid.kind === 'days' ? t('usage.chart.hour', { hour: row.hour }) : t(`usage.weekday.${row.weekday}`))),
      grid.cells.map((cell, index) => h('button', {
        key: index,
        type: 'button',
        className: `dwb-us-cell dwb-us-l${usageHeatLevel(usageUseValue(cell.use, metric, rate), cuts)}${cell.now ? ' now' : ''}${selected === index ? ' sel' : ''}`,
        'data-index': index,
        tabIndex: index === tabStop ? 0 : -1,
        'aria-pressed': selected === index,
        'aria-label': usageChartAria(t, cellLabel(cell), cell.use, metric, rate),
        style: { gridColumn: lineOf[cell.col], gridRow: cell.row + head + 1 },
      })))),
    h('div', { className: 'dwb-us-hfoot' },
      h('span', { className: 'dwb-us-hl' },
        t('usage.heat.less'), ' ',
        [0, 1, 2, 3, 4].map(level => h('i', { key: level, style: { background: `var(--dwb-us-h${level})` } })),
        ' ', t('usage.heat.more'))))
}

/**
 * 柱状图。柱子和累计线共用左轴，命中率走右轴，7 天没有累计线。
 * @param {{warn: boolean, today: string}} props 今天的 token 反常时线变成黄色。
 */
function UsageBarChart({ t, view, selected, lit, onBar, warn, today }) {
  const [focus, setFocus] = useState(null)
  const geometry = useMemo(() => usageBarGeometry(view), [view])
  const { medianPoint } = geometry
  const baseline = view.base?.[view.last]
  const axis = useMemo(() => usageBarAxis(view), [view])
  const count = view.slots.length
  const hasBars = geometry.heights.some(height => height > 0)
  const at = index => `${(index / count * 100).toFixed(3)}%`
  const tabStop = focus !== null && focus <= view.last ? focus : (selected ?? view.last)
  const lineColor = warn ? 'var(--dwb-us-warn)' : 'var(--dwb-us-accent)'
  const onClick = (event) => {
    const button = event.target.closest('[data-index]')
    if (button === null || button.disabled) return
    const index = Number(button.dataset.index)
    setFocus(index)
    onBar(view.slots[index], index)
  }
  const onKeyDown = (event) => {
    const index = Number(event.target.dataset?.index)
    if (Number.isNaN(index)) return
    const next = usageBarMove(view.last, index, event.key)
    if (next === null) return
    event.preventDefault()
    setFocus(next)
    event.currentTarget.querySelector(`[data-index="${next}"]`)?.focus()
  }
  return h(Fragment, null,
    h('div', { className: `dwb-us-rchart${view.hitAny ? ' hit' : ''}` },
      h('div', { className: 'dwb-us-ry', 'aria-hidden': true },
        view.empty ? null : h('span', null, usageChartTick(view.top, view.metric)),
        view.empty ? null : h('span', null, usageChartTick(view.top / 2, view.metric)),
        h('span', null, '0')),
      view.hitAny ? h('div', { className: 'dwb-us-ry dwb-us-ry2', 'aria-hidden': true },
        h('span', null, '100%'),
        h('span', null, '50%'),
        h('span', null, '0%')) : null,
      h('div', { className: 'dwb-us-rplot' },
        h('i', { className: 'dwb-us-gl', style: { top: 0 } }),
        h('i', { className: 'dwb-us-gl', style: { top: '50%' } }),
        h('i', { className: 'dwb-us-gl base', style: { top: '100%' } }),
        axis.seps.map(index => h('i', { key: index, className: 'dwb-us-ds', style: { left: at(index) } })),
        geometry.band === null ? null : h('svg', { className: 'dwb-us-rlay', viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': true }, h('path', { className: 'band', d: geometry.band })),
        h('div', {
          className: 'dwb-us-rbars',
          style: { '--n': count, '--g': count > 48 ? '1px' : '2px' },
          onClick,
          onKeyDown,
        }, view.slots.map((slot, index) => {
          const label = usageHourLabel(t, slot)
          return h('button', {
            key: index,
            type: 'button',
            className: `dwb-us-rcol${lit(slot) ? ' inbin' : ''}${selected === index ? ' sel' : ''}`,
            'data-index': index,
            disabled: slot.future,
            tabIndex: index === tabStop ? 0 : -1,
            'aria-pressed': selected === index,
            'aria-label': slot.future ? label : usageChartAria(t, label, slot.use, view.metric, view.rate),
          }, geometry.heights[index] > 0 ? h('i', { style: { height: `max(1px,${geometry.heights[index].toFixed(2)}%)` } }) : null)
        })),
        view.lines ? h('svg', { className: 'dwb-us-rlay', viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': true },
          geometry.median === null ? null : h('path', { className: 'med', d: geometry.median }),
          h('path', { className: 'cum', d: geometry.cum, style: { stroke: lineColor } })) : null,
        geometry.hit === null ? null : h('div', { className: 'dwb-us-hits', 'aria-hidden': true },
          geometry.hit.line == null ? null : h('svg', { className: 'dwb-us-rlay', viewBox: '0 0 100 100', preserveAspectRatio: 'none' }, h('path', { className: 'hitline', d: geometry.hit.line })),
          geometry.hit.dots.map(dot => h('i', { key: dot.index, className: 'dwb-us-hitdot', style: { left: `${dot.left.toFixed(3)}%`, top: `${dot.top.toFixed(2)}%` } }))),
        view.lines ? h('i', { className: 'dwb-us-rdot', style: { left: `${geometry.dot.left}%`, top: `${geometry.dot.top}%`, background: lineColor } }) : null,
        medianPoint ? h('span', {
          className: 'dwb-us-reference', role: 'img',
          'aria-label': [t('usage.chart.median'), usageMetricText(t, baseline.m, view.metric),
            t(medianPoint.interval ? 'usage.chart.band' : 'usage.life.days', { n: baseline.n })].join(' · '),
        },
        medianPoint.interval ? h('i', { style: { top: `${medianPoint.interval.top}%`, bottom: `${medianPoint.interval.bottom}%` } }) : null,
        h('b', { style: { top: `clamp(4px, ${medianPoint.top}%, 100% - 4px)` } })) : null),
      h('div', { className: 'dwb-us-rx', 'aria-hidden': true }, axis.labels.map((label, order) => h('span', {
        key: label.index,
        // 窄时优先保留日期，末端标签向内收时隐藏它前面过近的时刻。
        className: `${label.kind}${(view.kind === '7d' ? order % 4 === 2 : label.hour % 6 === 3) ? ' alt' : ''}${label.index >= count - 2 ? ' tail' : ''}`,
        style: { '--at': at(label.index) },
      }, label.kind === 'date' ? usageMonthDay(label.day) : usageClockLabel(t, view.slots[label.index]))))),
    view.lines || view.hitAny || hasBars ? h('div', { className: 'dwb-us-hfoot' },
      h('span', { className: 'dwb-us-lg' },
        view.lines ? h('span', null, h('i', { className: 'ln', style: { background: lineColor } }), t(view.end === today && (view.kind !== '24h' || view.base) ? 'usage.chart.today' : 'usage.chart.cumulative')) : null,
        geometry.median ? h('span', null, h('i', { className: 'ln dash' }), t('usage.chart.median'),
          geometry.band ? null : ` · ${t('usage.life.days', { n: baseline.n })}`) : null,
        geometry.band ? h('span', null, h('i', { className: 'ar' }), t('usage.chart.band', { n: baseline.n })) : null,
        hasBars ? h('span', null, h('i', { className: 'bar' }), t('usage.chart.perHour')) : null,
        view.hitAny ? h('span', null, h('i', { className: 'hitkey' }, h('b')), t('usage.chart.hit')) : null)) : null)
}

/**
 * 用量页最上面这一块。
 * @param {{data: object, t: Function, range: string, clearRef: {current: (() => void) | null}, isPageActive: () => boolean}} props `range` 是页面持有的范围；`clearRef` 由页面给，这里把清掉选中的函数放进去，页面换范围时在同一个事件里先调用它，所以新范围的第一次渲染没有旧的选中；`isPageActive` 判断用量页是不是当前页面，不是时 Esc 不归这里。
 * @returns {object} 一张或两张图。
 */
export function UsageCharts({ data, t, range, clearRef, isPageActive }) {
  const [metric, setMetric] = useState('tokens')
  // 金额指标跟随概览的汇率，原来选的金额指标不在了就回到 Token。
  const rate = data.rmb?.rate ?? null
  const metrics = useMemo(() => usageChartMetrics(data.life.money, rate, t), [data.life.money, rate, t])
  const [showDetails, setShowDetails] = useState(() => usageChartRead(USAGE_DETAILS_KEY) === '1')
  // 同一个下标在新快照中可能指向另一小时，甚至已经不存在。首次渲染就隔离旧选择。
  const [selection, setSelection] = useState(null)
  const selected = selection?.data === data && selection.range === range ? selection : null
  const pick = selected?.pick ?? null
  const bar = selected?.bar ?? null
  const clear = useCallback(() => setSelection(null), [])
  clearRef.current = clear
  useEffect(() => { clear() }, [data, clear])
  useEffect(() => { if (!metrics.some(([value]) => value === metric)) setMetric('tokens') }, [metrics, metric])
  const selecting = pick !== null || bar !== null
  useEffect(() => {
    if (!selecting) return undefined
    // 捕获阶段先拿到 Esc，取消选中后标记已处理，今日用量卡片的 Esc 就不再收卡片或关页面。
    const onKey = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || !isPageActive()) return
      if (usageCardTyping(event.target) || document.querySelector('[role="dialog"],[role="menu"],[role="listbox"]') !== null) return
      event.preventDefault()
      clear()
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [selecting, clear, isPageActive])

  const small = usageIsSmallRange(range)
  const singleWindow = range === 'today' || range === '24h'
  const details = showDetails && !singleWindow
  const detailDay = pick?.day ?? data.today
  const topView = useMemo(() => (small ? usageBarView(data, range, data.today, metric, rate) : null), [data, range, metric, small, rate])
  const grid = useMemo(() => (small ? null : usageHeatGridOf(data, range)), [data, range, small])
  const stats = useMemo(() => (small ? null : usageRangeStats(data, range, metric, rate)), [data, range, metric, small, rate])
  const detailView = useMemo(() => (details && usageHasHours(data, detailDay)
    ? usageBarView(data, 'day', detailDay, metric, rate)
    : null), [data, details, detailDay, metric, rate])

  const toggleDetails = () => {
    usageChartWrite(USAGE_DETAILS_KEY, details ? '0' : '1')
    setShowDetails(!details)
    if (bar !== null) setSelection({ data, range, pick })
  }
  const select = next => setSelection(pick?.source === next.source && pick.index === next.index ? null : { data, range, pick: next })
  const pickCell = (cell, index, label) => select({ source: 'cell', index, day: cell.day, from: cell.from, size: cell.size, use: cell.use, label })
  const pickBar = (slot, index) => select({ source: 'bar', index, day: slot.day, from: slot.hour, start: slot.start, size: 1, use: slot.use, label: usageHourLabel(t, slot) })

  const tokenAnomaly = data.vitals.find(vital => vital.key === 'token')?.anomaly === true
  const warnOf = view => tokenAnomaly && metric === 'tokens' && view.end === data.today && view.kind !== '24h'
  const title = range === 'all' ? t('usage.chart.title.all', { day: data.life.first }) : t(`usage.chart.title.${range}`)
  const pickHere = pick !== null && !details
  const lit = slot => pick !== null && pick.size < 24 && slot.day === pick.day && slot.hour >= pick.from && slot.hour < pick.from + pick.size && (pick.start == null || slot.start === pick.start)
  const pickFacts = () => singleWindow ? usageHourFacts(t, topView, pick.index) : usagePickFacts(t, data, pick, range, metric, rate)

  return h(Fragment, null,
    h('section', { className: 'dwb-us-sec dwb-us-chart', 'aria-label': title },
      h('div', { className: 'dwb-us-ctl' },
        h('span', { className: 'dwb-us-grow' }),
        h(UsageSegment, {
          id: 'dwb-us-chart-metric',
          panelId: 'dwb-us-chart-panel',
          label: t('usage.chart.metric'),
          value: metric,
          onChange: setMetric,
          options: metrics.map(([value, label]) => ({ value, label })),
        }),
        singleWindow ? null : h(ui.Button, { variant: 'outline', size: 'sm', className: 'dwb-us-chart-toggle', 'aria-expanded': details, 'aria-pressed': details, 'aria-controls': details ? 'dwb-us-detail-panel' : undefined, onClick: toggleDetails }, t('usage.chart.details'))),
      h('div', { className: 'dwb-us-chartbody', id: 'dwb-us-chart-panel', role: 'tabpanel', 'aria-labelledby': `dwb-us-range-${range}` },
        small
          ? h(UsageBarChart, { key: range, t, view: topView, selected: pick?.source === 'bar' ? pick.index : null, lit: () => false, onBar: pickBar, warn: warnOf(topView), today: data.today })
          : h(UsageHeatMap, { key: range, t, grid, metric, rate, selected: pick?.source === 'cell' ? pick.index : null, onPick: pickCell, ariaLabel: t('usage.chart.aria', { title, n: stats.activeDays }), fitAll: range === 'all' })),
      h(UsageFacts, pickHere
        ? { label: pick.label, items: pickFacts() }
        : { label: null, fit: true, items: small ? usageViewFacts(t, topView) : usageRangeFacts(t, data, stats, metric) })),
    details ? h('section', { className: 'dwb-us-sec dwb-us-chart' },
      h('header', { className: 'dwb-us-sh dwb-us-sh-inline' },
        h('h5', { id: 'dwb-us-detail-date' },
          detailDay === data.today ? t('usage.chart.title.today') : detailDay,
          ' ',
          h('span', null, usageChartTotal(t, data.year[detailDay] ?? detailView?.total ?? pick.use, metric, rate)))),
      h('div', { className: 'dwb-us-chartbody', id: 'dwb-us-detail-panel', role: 'group', 'aria-labelledby': 'dwb-us-detail-date' },
        detailView === null ? h('p', { className: 'dwb-us-cap' }, t('usage.chart.noHours')) : h(UsageBarChart, {
          key: detailDay,
          t,
          view: detailView,
          selected: bar,
          lit,
          onBar: (slot, index) => setSelection({ data, range, pick, bar: bar === index ? null : index }),
          warn: warnOf(detailView),
          today: data.today,
        })),
      detailView === null ? null : h(UsageFacts, detailView.slots[bar] != null
        ? { label: usageHourLabel(t, detailView.slots[bar]), items: usageHourFacts(t, detailView, bar) }
        : pick !== null
          ? { label: pick.label, items: pickFacts() }
          : { label: null, fit: true, items: usageViewFacts(t, detailView) })) : null)
}
