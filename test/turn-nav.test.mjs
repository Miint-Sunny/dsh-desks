/**
 * 轮次导航（dsh-workbench/turn-nav）：加载时查 DSH 的样式，打开对话时查轮次导航的结构，
 * 以及这一行生没生效的状态。
 */
import { loadClient } from './react-harness.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  turnNavStyleMatches, turnNavCheck, createTurnNavStatus, TURN_NAV_SELECTOR, TURN_NAV_DSH_STYLE, TURN_NAV_DSH_STYLE_PATH,
  TURN_NAV_GROW, turnNavPreviewPlaceMatches, TURN_NAV_PREVIEW_CENTER, turnNavNear, turnNavGeometry, turnNavIndexAt, turnNavCount, turnNavReveal, turnNavKeyTarget, turnNavTurnMatcher,
  TURN_NAV_BOOKMARK_KEY, turnNavBookmarksFrom, turnNavToggleBookmark, createTurnNavBookmarks, turnNavBookmarkCss,
} from '../src/client/turn-nav-model.js'

/** DSH 0.3.0 left-gutter rail and width-based visibility rules. */
const DSH_STYLE = '.slot{width:max(0px,calc((100% - var(--dsh-chat-content-width,100%))/2));container-type:inline-size}'
  + '.frame{left:12px;width:28px}'
  + '@container (width < 48px){.frame{display:none}}'
  + '@container (width < 74px){.frame:is([data-conversation-variant=main]){display:none}}'

test('the host selector narrows to the rail inside the transcript and avoids the header breadcrumb', () => {
  assert.equal(TURN_NAV_SELECTOR, '[data-slot="main.conversation"] [data-conversation-scroll] nav[aria-label]')
  const matchesRail = selector => selector === TURN_NAV_SELECTOR
  const breadcrumb = { selector: '[data-slot="main.conversation"] nav[aria-label]' }
  const rail = { selector: '[data-slot="main.conversation"] [data-conversation-scroll] nav[aria-label]' }
  assert.equal(matchesRail(breadcrumb.selector), false)
  assert.equal(matchesRail(rail.selector), true)
  assert.equal(TURN_NAV_DSH_STYLE, '@deepseek-ai/dsh-client-ui-chat')
  assert.equal(TURN_NAV_DSH_STYLE_PATH, 'src/client/chat/TurnNavigator.module.css')
})

test('DSH left-gutter rail is a width container with its own narrow-layout visibility gates', () => {
  assert.equal(turnNavStyleMatches(DSH_STYLE), true)
  assert.equal(turnNavStyleMatches(DSH_STYLE.replace('container-type:inline-size', '')), false)
  assert.equal(turnNavStyleMatches(DSH_STYLE.replace('left:12px', 'right:12px')), false)
  assert.equal(turnNavStyleMatches(DSH_STYLE.replace('@container (width < 74px){.frame:is([data-conversation-variant=main]){display:none}}', '')), false)
  assert.equal(turnNavStyleMatches(null), false)
})

test('DSH preview placement guard stays tied to the shared center variable and clamped 100px height', () => {
  const preview = '.preview{position:absolute;top:clamp(0px,calc(var(--turn-preview-center) - var(--turn-preview-height) / 2),calc(100% - var(--turn-preview-height)));max-height:var(--turn-preview-height);transition:top 140ms cubic-bezier(.2,.8,.2,1)}'
  assert.equal(TURN_NAV_PREVIEW_CENTER, '--turn-preview-center')
  assert.equal(turnNavPreviewPlaceMatches(preview), true)
  assert.equal(turnNavPreviewPlaceMatches(preview.replaceAll('--turn-preview-center', '--turn-preview-middle')), false)
  assert.equal(turnNavPreviewPlaceMatches(preview.replace('top:clamp(', 'translate:clamp(')), false)
  assert.equal(turnNavPreviewPlaceMatches(null), false)
})

test('rail compatibility fails closed when its sizing or visibility gates move to viewport media queries', () => {
  assert.equal(turnNavStyleMatches(DSH_STYLE), true)
  assert.equal(turnNavStyleMatches(DSH_STYLE.replace('container-type:inline-size', '')), false, '槽不再是宽度容器')
  assert.equal(turnNavStyleMatches(DSH_STYLE.replace('@container (width < 48px)', '@media (width < 48px)')), false, '改成按窗口宽度藏')
  assert.equal(turnNavStyleMatches(null), false, '样式表不在了')
})

/** 在 DSH 对话页上读到的事实：主区会话、对话页、看得见的轮数、那条 nav。 */
const seen = (patch = {}) => ({
  main: true, scroll: true, flow: true, turns: 25, label: '轮次导航',
  nav: { label: '轮次导航', container: 'inline-size', matches: true },
  ...patch,
})

test('对话页的轮次导航结构对得上：生效', () => {
  assert.deepEqual(turnNavCheck(seen()), { state: 'ok' })
})

test('对话页有两轮以上却找不到轮次导航，或者它变了样：没生效，说出是哪一处', () => {
  assert.deepEqual(turnNavCheck(seen({ nav: null })), { state: 'mismatch', reason: 'nav' })
  assert.deepEqual(turnNavCheck(seen({ nav: { label: 'chat.turnNavigation.label', container: 'inline-size', matches: true } })), { state: 'mismatch', reason: 'nav' }, '名字对不上 DSH 的词典')
  assert.deepEqual(turnNavCheck(seen({ nav: { label: '轮次导航', container: 'inline-size', matches: false } })), { state: 'mismatch', reason: 'nav' }, '样式选择器选不中它')
  assert.deepEqual(turnNavCheck(seen({ nav: { label: '轮次导航', container: 'normal', matches: true } })), { state: 'mismatch', reason: 'container' })
  assert.deepEqual(turnNavCheck(seen({ main: false })), { state: 'mismatch', reason: 'slot' }, '主区的会话不在 main.conversation 插槽里')
  assert.deepEqual(turnNavCheck(seen({ scroll: false })), { state: 'mismatch', reason: 'slot' })
})

test('看不出来的时候不下结论：别的页、还不到两轮', () => {
  assert.deepEqual(turnNavCheck(seen({ flow: false, nav: null })), { state: 'none' }, '气泡页、轨迹页这些不是对话页')
  assert.deepEqual(turnNavCheck(seen({ turns: 1, nav: null })), { state: 'none' })
  assert.deepEqual(turnNavCheck(seen({ turns: 0, nav: null })), { state: 'none' })
})

test('生效状态：只有结论变了才通知；看不出来的结果不改状态', () => {
  const status = createTurnNavStatus()
  const heard = []
  status.subscribe(() => heard.push(status.getSnapshot()))
  assert.deepEqual(status.getSnapshot(), { state: 'waiting' })
  status.report({ state: 'none' })
  assert.deepEqual(heard, [])
  status.report({ state: 'ok' })
  status.report({ state: 'ok' })
  assert.deepEqual(heard, [{ state: 'ok' }])
  status.report({ state: 'mismatch', reason: 'nav' })
  status.report({ state: 'mismatch', reason: 'nav' })
  assert.deepEqual(heard, [{ state: 'ok' }, { state: 'mismatch', reason: 'nav' }])
  status.reset()
  assert.deepEqual(status.getSnapshot(), { state: 'waiting' })
})

// ---------- 第二步：放大、拖动、键盘 ----------

test('指着的那根放大，上下三根跟着：只给距离 0 到 3 的刻度标档位', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9].map(index => turnNavNear(index, 5)), [undefined, 3, 2, 1, 0, 1, 2, 3, undefined])
  assert.deepEqual([0, 1, 2, 3, 4].map(index => turnNavNear(index, 0)), [0, 1, 2, 3, undefined])
  assert.equal(turnNavNear(5, -1), undefined, '没有指着的刻度')
  assert.deepEqual(TURN_NAV_GROW, [1.3, 1.1, 0.9, 0.7], 'DSH 20 像素的刻度上 26、22、18、14')
})

test('从画出来的刻度量出间距和起点；间距不一致就不量', () => {
  assert.deepEqual(turnNavGeometry([{ index: 12, top: 121 }, { index: 13, top: 131 }, { index: 20, top: 201 }]), { pitch: 10, inset: 1 })
  assert.equal(turnNavGeometry([{ index: 3, top: 31 }]), undefined, '只有一根')
  assert.equal(turnNavGeometry([{ index: 3, top: 31 }, { index: 4, top: 41 }, { index: 5, top: 57 }]), undefined, '不是等间距')
})

test('拖动时按指针的高度算第几根，超出两头就停在第一根、最后一根', () => {
  const geometry = { pitch: 10, inset: 1 }
  assert.equal(turnNavIndexAt(1, geometry, 40), 0)
  assert.equal(turnNavIndexAt(10.9, geometry, 40), 0)
  assert.equal(turnNavIndexAt(11, geometry, 40), 1)
  assert.equal(turnNavIndexAt(-300, geometry, 40), 0)
  assert.equal(turnNavIndexAt(9000, geometry, 40), 39)
  assert.equal(turnNavCount(402, geometry), 40, 'DSH 的轨道高 = 两头各 1 加 40 根乘 10')
})

test('刻度移进轨道里不淡出的那一段：已经在里面就不动，挪得最少', () => {
  const geometry = { pitch: 10, inset: 1 }
  const view = { scrollTop: 100, height: 200, total: 3002 }
  assert.equal(turnNavReveal(15, view, geometry), undefined, '中心 156 在 124 到 276 之间')
  assert.equal(turnNavReveal(5, view, geometry), 56 - 24, '上面淡出带里：中心 56 放到离顶 24')
  assert.equal(turnNavReveal(40, view, geometry), 406 - 200 + 24, '下面淡出带外：中心 406 放到离底 24')
  assert.equal(turnNavReveal(0, { scrollTop: 0, height: 200, total: 3002 }, geometry), undefined)
  assert.equal(turnNavReveal(299, view, geometry), 2802, '不滚过头')
})

test('上下方向键挪一根，Home、End 到两头，PageUp、PageDown 挪十根，不出界', () => {
  assert.equal(turnNavKeyTarget('ArrowUp', 5, 40), 4)
  assert.equal(turnNavKeyTarget('ArrowDown', 5, 40), 6)
  assert.equal(turnNavKeyTarget('ArrowUp', 0, 40), 0)
  assert.equal(turnNavKeyTarget('ArrowDown', 39, 40), 39)
  assert.equal(turnNavKeyTarget('Home', 5, 40), 0)
  assert.equal(turnNavKeyTarget('End', 5, 40), 39)
  assert.equal(turnNavKeyTarget('PageUp', 5, 40), 0)
  assert.equal(turnNavKeyTarget('PageDown', 5, 40), 15)
  assert.equal(turnNavKeyTarget('Enter', 5, 40), undefined, '回车留给 DSH 自己跳')
  assert.equal(turnNavKeyTarget('a', 5, 40), undefined)
})

test('照 DSH 词典的刻度名字取出轮次号：「跳转到第 N 轮」认已加载的，「加载并跳转到第 N 轮」认没加载的', () => {
  const loaded = turnNavTurnMatcher('跳转到第 \u0000 轮', '\u0000')
  const unloaded = turnNavTurnMatcher('加载并跳转到第 \u0000 轮', '\u0000')
  assert.equal(loaded('跳转到第 12 轮'), 12)
  assert.equal(loaded('加载并跳转到第 12 轮'), undefined)
  assert.equal(unloaded('加载并跳转到第 12 轮'), 12)
  assert.equal(unloaded('跳转到第 12 轮'), undefined)
  assert.equal(loaded('跳转到第 轮'), undefined)
  const english = turnNavTurnMatcher('Jump to turn \u0000', '\u0000')
  assert.equal(english('Jump to turn 7'), 7)
  assert.equal(english('Load and jump to turn 7'), undefined)
  assert.equal(turnNavTurnMatcher('chat.turnNavigation.jump', '\u0000')('跳转到第 12 轮'), undefined, '词条没了：认不出，拖动时就不跳，也加不了书签')
})

// ---------- 书签 ----------

/** 一个够用的 localStorage：能读能写，也能模拟被禁用。 */
const memoryStorage = () => {
  const map = new Map()
  return { get length() { return map.size }, key: index => [...map.keys()][index], removeItem: key => map.delete(key), getItem: key => map.get(key) ?? null, setItem: (key, value) => { map.set(key, String(value)) } }
}

test('书签按会话记轮次号；坏的、不认识的内容读成没有书签', () => {
  assert.deepEqual(turnNavBookmarksFrom(JSON.stringify({ s1: [3, 12], s2: [7] })), { s1: [3, 12], s2: [7] })
  assert.deepEqual(turnNavBookmarksFrom(null), {})
  assert.deepEqual(turnNavBookmarksFrom('{broken'), {})
  assert.deepEqual(turnNavBookmarksFrom(JSON.stringify([1, 2])), {}, '不是按会话记的')
  assert.deepEqual(turnNavBookmarksFrom(JSON.stringify({ s1: [3, 'x', -1, 2.5, 3], s2: 'no', s3: [] })), { s1: [3] }, '只留正整数，去重，空的不留')
})

test('加书签、去书签：同一轮再切一次就去掉，会话没有书签了就不留空的', () => {
  const one = turnNavToggleBookmark({}, 's1', 12)
  assert.deepEqual(one, { s1: [12] })
  const two = turnNavToggleBookmark(one, 's1', 3)
  assert.deepEqual(two, { s1: [3, 12] })
  assert.deepEqual(turnNavToggleBookmark(two, 's2', 12), { s1: [3, 12], s2: [12] }, '各会话各记各的')
  assert.deepEqual(turnNavToggleBookmark(two, 's1', 12), { s1: [3] })
  assert.deepEqual(turnNavToggleBookmark({ s1: [3] }, 's1', 3), {})
  assert.deepEqual(one, { s1: [12] }, '不改原来的')
})

test('书签存进浏览器本地；存储不可用时只在这个页面里记着', () => {
  const storage = memoryStorage()
  const bookmarks = createTurnNavBookmarks(() => storage)
  let heard = 0
  bookmarks.subscribe(() => { heard += 1 })
  bookmarks.toggle('s1', 12)
  assert.equal(bookmarks.has('s1', 12), true)
  assert.equal(heard, 1)
  assert.deepEqual(createTurnNavBookmarks(() => storage).getSnapshot(), { s1: [12] })
  assert.equal(createTurnNavBookmarks(() => storage).has('s1', 12), true, '另一个窗口读到同一份')
  bookmarks.toggle('s1', 12)
  storage.setItem(TURN_NAV_BOOKMARK_KEY, JSON.stringify({ s1: [5] }))
  bookmarks.reload()
  assert.deepEqual(bookmarks.getSnapshot(), { s1: [5] })
  bookmarks.toggle('s1', 5)
  assert.deepEqual(createTurnNavBookmarks(() => storage).getSnapshot(), {})
  const blocked = createTurnNavBookmarks(() => { throw new Error('storage disabled') })
  assert.deepEqual(blocked.getSnapshot(), {})
  blocked.toggle('s1', 2)
  assert.equal(blocked.has('s1', 2), true)
})

test('书签的样式只给加了书签的轮次写规则，按刻度名字选，会话 id 和名字里的引号、反斜杠都转义', () => {
  const labels = { loaded: turn => `跳转到第 ${turn} 轮`, unloaded: turn => `加载并跳转到第 ${turn} 轮` }
  assert.equal(turnNavBookmarkCss({}, labels), '')
  const css = turnNavBookmarkCss({ 's"1': [12] }, labels)
  assert.match(css, /\[data-conversation-session="s\\"1"\]/)
  assert.match(css, /\[data-conversation-session="s\\"1"\] \[data-conversation-scroll\]/)
  assert.doesNotMatch(css, /\[data-conversation-scroll\] \[data-conversation-session=/)
  assert.match(css, /button\[aria-label="跳转到第 12 轮"\]/)
  assert.match(css, /button\[aria-label="加载并跳转到第 12 轮"\]/)
  assert.doesNotMatch(css, /第 3 轮/)
  assert.match(css, /top:50%;left:min\(calc\(20px \* var\(--dwb-len/)
  assert.doesNotMatch(css, /right:min\(calc\(20px \* var\(--dwb-len/)
  const odd = turnNavBookmarkCss({ s1: [1] }, { loaded: () => 'a"b\\c', unloaded: () => 'x' })
  assert.match(odd, /aria-label="a\\"b\\\\c"/)
})

test('两个窗口在存储事件到达前互不覆盖各自的书签', async () => {
  const storage = memoryStorage()
  const first = createTurnNavBookmarks(() => storage)
  const second = createTurnNavBookmarks(() => storage)
  await Promise.all([first.toggle('s1', 2), second.toggle('s2', 1)])
  await Promise.all([first.toggle('s1', 4), second.toggle('s1', 5)])
  first.reload()
  second.reload()
  assert.deepEqual(first.getSnapshot(), { s1: [2, 4, 5], s2: [1] })
  assert.deepEqual(second.getSnapshot(), first.getSnapshot())
})

test('拖到未画出的刻度后松手，下一帧画出时只跳一次', () => {
  const frames = [], jumps = [], handlers = {}
  class Mark {
    constructor(index) { this.index = index }
    closest() { return this }
    getAttribute(name) { return name === 'data-index' ? String(this.index) : 'loaded' }
    getBoundingClientRect() { return { top: this.index * 10 } }
    setAttribute() {}
    removeAttribute() {}
    focus() {}
    click() { jumps.push(this.index) }
  }
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { Element: Mark, requestAnimationFrame: fn => frames.push(fn) })
  const drawn = [new Mark(0), new Mark(1)]
  const marks = {
    querySelectorAll: () => drawn,
    querySelector: selector => drawn.find(mark => selector.includes('"' + mark.index + '"')) ?? null,
    getBoundingClientRect: () => ({ top: 0, height: 200 }),
  }
  const nav = {
    firstElementChild: { firstElementChild: marks, scrollTop: 0, clientHeight: 40 },
    closest: () => null, querySelector: () => null, setPointerCapture() {}, removeAttribute() {},
    addEventListener(name, fn) { handlers[name] = fn }, removeEventListener() {},
  }
  const controller = client.get('turnNavAttach')(nav, { loaded: () => true })
  const event = { button: 0, pointerId: 1, target: drawn[0] }
  handlers.pointerdown(event)
  handlers.pointermove({ ...event, clientY: 55 })
  handlers.pointerup(event)
  drawn.push(new Mark(5))
  for (const fn of frames) fn()
  assert.deepEqual(jumps, [5])
  controller.detach()
})

test('悬停预览收起用过的 Escape 不交给卡片，仍保留宿主默认行为', () => {
  const client = loadClient(new URL('../lib/client.js', import.meta.url))
  const nav = { closest: () => null, querySelector: () => ({ id: 'tip' }), querySelectorAll: () => [],
    setAttribute() {}, removeAttribute() {}, addEventListener() {}, removeEventListener() {} }
  const controller = client.get('turnNavAttach')(nav, {})
  const event = { key: 'Escape', defaultPrevented: false }
  controller.escape(event)
  assert.equal(client.get('askEscOf')(event), false)
  assert.equal(event.defaultPrevented, false)
  const next = { key: 'Escape' }
  controller.escape(next)
  assert.equal(client.get('askEscOf')(next), true)
  controller.detach()
})

function keyboardRail() {
  const frames = [], handlers = {}, toggles = [], focused = []
  class Mark {
    constructor(index) { this.index = index }
    closest() { return this }
    getAttribute() { return String(this.index) }
    getBoundingClientRect() { return { top: this.index * 10 } }
    focus() { focused.push(this.index) }
    removeAttribute() {}
  }
  const drawn = [new Mark(0), new Mark(1)]
  const document = { activeElement: drawn[0] }
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { Element: Mark, document, requestAnimationFrame: fn => frames.push(fn) })
  const marks = { querySelectorAll: () => drawn,
    querySelector: selector => drawn.find(m => selector.includes('"' + m.index + '"')) ?? null,
    getBoundingClientRect: () => ({ top: 0, height: 200 }) }
  const nav = { firstElementChild: { firstElementChild: marks, scrollTop: 0, clientHeight: 40 },
    closest: () => ({ getAttribute: () => 's' }), querySelector: () => null, removeAttribute() {},
    addEventListener(name, fn) { handlers[name] = fn }, removeEventListener() {} }
  const controller = client.get('turnNavAttach')(nav, { turnOf: () => 1, bookmarks: { toggle: (...args) => toggles.push(args) } })
  return { toggles, focused, controller, document,
    key: (key, repeat = false) => handlers.keydown({ key, repeat, target: drawn[0], preventDefault() {} }),
    paint() { drawn.push(new Mark(19)); for (const fn of frames) fn() } }
}

test('按住 B 只切换一次书签', () => {
  const rail = keyboardRail()
  rail.key('b')
  rail.key('b', true)
  assert.deepEqual(rail.toggles, [['s', 1]])
  rail.key('B')
  assert.equal(rail.toggles.length, 2)
  rail.controller.detach()
})

test('撤挂、切焦点和下一次导航使待绘制的 End 失效', () => {
  for (const reason of ['detach', 'input', 'next', 'live']) {
    const rail = keyboardRail()
    rail.key('End')
    if (reason === 'detach') rail.controller.detach()
    if (reason === 'input') rail.document.activeElement = {}
    if (reason === 'next') rail.key('Home')
    rail.paint()
    assert.equal(rail.focused.includes(19), reason === 'live', reason)
    if (reason !== 'detach') rail.controller.detach()
  }
})

test('切换语言后原轨道按新名称识别书签，重画样式并在撤挂时停止订阅', () => {
  const listeners = {}, handlers = {}
  let language = 'zh', sheet, changed
  class Element {}
  const document = {
    addEventListener: (key, fn) => { listeners[key] = fn }, removeEventListener() {},
    createElement: () => ({ dataset: {}, remove() {} }), head: { appendChild: node => { sheet = node } },
  }
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { document, Element, getComputedStyle: () => ({ containerType: 'inline-size' }) })
  const clock = (key, options) => language + key + (key.endsWith('.label') ? '' : options.turn)
  const ctx = {
    locale: { subscribe: fn => { changed = fn; return () => { changed = undefined } } },
    slots: { inject: () => () => {} }, contextMenus: { register: () => () => {} },
  }
  const nav = Object.assign(new Element(), {
    isConnected: true, getAttribute: () => clock('chat.turnNavigation.label'), matches: () => true,
    closest: s => s === TURN_NAV_SELECTOR ? nav : s.includes('slot') ? main : s.includes('session') ? { getAttribute: () => 's' } : null,
    addEventListener: (key, fn) => { handlers[key] = fn }, removeEventListener() {}, removeAttribute() {},
  })
  const main = { querySelectorAll: () => [nav], querySelector: () => ({ querySelector: () => ({ querySelectorAll: () => [] }) }) }
  const off = client.get('turnNavWire')({ ctx, t: k => k, clock })
  listeners.pointerover({ target: nav })
  const mark = Object.assign(new Element(), { closest: () => mark, getAttribute: () => clock('chat.turnNavigation.jump', { turn: '2' }) })
  const toggle = () => handlers.keydown({ key: 'b', target: mark, preventDefault() {} })
  toggle()
  assert.match(sheet.textContent, /zhchat.turnNavigation.jump2/)
  language = 'en'
  changed?.()
  assert.match(sheet.textContent, /enchat.turnNavigation.jumpLoad2/)
  toggle()
  assert.equal(client.get('turnNavBookmarks').has('s', 2), false)
  off()
  assert.equal(changed, undefined)
})
