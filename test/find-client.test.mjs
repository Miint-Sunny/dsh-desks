/**
 * 会话里查找的客户端测试：四个纯函数（文字段收集、匹配、保持当前处、回绕下标）、查找条
 * 位置、快捷键的会话判定，加 applyFind 的注册和撤销。渲染、高亮和真实 ⌘F 由 Claude 装进
 * 桌面端时看（这台机器跑不了模型对话）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyFind, collectSegments, createFindBarStore, findBar, findMatches, findResolveSession, placeFindBar, pickCurrent, stepIndex,
} from '../src/client/find.js'

// ---------- 假节点树（只用 nodeType、nodeValue、childNodes、getAttribute） ----------

/** 文字节点。 */
const text = value => ({ nodeType: 3, nodeValue: value })

/** 元素节点。 */
function el(tag, attrs = {}, children = []) {
  return {
    nodeType: 1,
    tagName: tag,
    childNodes: children,
    getAttribute(name) { return Object.hasOwn(attrs, name) ? attrs[name] : null },
  }
}

// ---------- collectSegments ----------

test('collectSegments：深度优先收集文字节点，空文字不收', () => {
  const root = el('div', {}, [text('你好'), el('p', {}, [text('a'), text('b')]), text('尾')])
  const segments = collectSegments(root)
  assert.deepEqual(segments.map(segment => segment.text), ['你好', 'a', 'b', '尾'])
  assert.deepEqual(segments.map(segment => segment.node.nodeValue), ['你好', 'a', 'b', '尾'])
  assert.deepEqual(segments.map(segment => segment.hiddenUntilFound), [null, null, null, null])
  // 空文字节点不收（匹配不了非空查询，白占段下标）。
  assert.deepEqual(collectSegments(el('div', {}, [text(''), text('x')])).map(segment => segment.text), ['x'])
})

test('collectSegments：跳过 script、style、textarea、input、查找条和输入区的子树', () => {
  const root = el('div', {}, [
    el('script', {}, [text('var x')]),
    el('style', {}, [text('color:red')]),
    el('textarea', {}, [text('草稿')]),
    el('input', { value: '输入' }, []),
    el('div', { 'data-dwb-find-bar': '' }, [text('查找条')]),
    el('div', { 'data-conversation-region': 'composer' }, [el('p', {}, [text('输入区')])]),
    el('p', {}, [text('正文')]),
  ])
  assert.deepEqual(collectSegments(root).map(segment => segment.text), ['正文'])
  // 大小写不同的标签名一样跳过（SVG 里的小写 style 等）。
  assert.deepEqual(collectSegments(el('div', {}, [el('Style', {}, [text('x')]), text('y')])).map(s => s.text), ['y'])
})

test('collectSegments：隐藏子树跳过，hidden="until-found" 的子树收进并记下祖先', () => {
  const root = el('div', {}, [
    el('p', { hidden: '' }, [text('藏')]),
    el('p', { hidden: 'hidden' }, [text('也藏')]),
    el('p', { hidden: 'until-found' }, [text('折叠行'), el('span', {}, [text('里面')])]),
    el('p', { 'aria-hidden': 'true' }, [text('读屏藏')]),
    el('p', { 'aria-hidden': 'false' }, [text('读屏没藏')]),
    text('外面'),
  ])
  const segments = collectSegments(root)
  assert.deepEqual(segments.map(segment => segment.text), ['折叠行', '里面', '读屏没藏', '外面'])
  assert.equal(segments[0].hiddenUntilFound, segments[1].hiddenUntilFound) // 同一个折叠祖先
  assert.equal(segments[1].hiddenUntilFound.tagName, 'p')
  assert.equal(segments[2].hiddenUntilFound, null)
})

test('collectSegments：嵌套的 until-found 记最近的那个祖先', () => {
  const inner = el('span', { hidden: 'until-found' }, [text('里')])
  const outer = el('div', { hidden: 'until-found' }, [inner, text('外层')])
  const segments = collectSegments(el('main', {}, [outer]))
  assert.equal(segments[0].hiddenUntilFound, inner)
  assert.equal(segments[1].hiddenUntilFound, outer)
})

// ---------- findMatches ----------

test('findMatches：不分大小写的子串，一段里多处不重叠，多段按文档顺序', () => {
  const segments = [
    { node: text('登录页的校验'), text: '登录页的校验' },
    { node: text('校验（Validation）函数在 useFieldValidation.ts'), text: '校验（Validation）函数在 useFieldValidation.ts' },
    { node: text('提交时整体校验'), text: '提交时整体校验' },
  ]
  const { matches, capped } = findMatches(segments, '校验')
  assert.equal(capped, false)
  assert.deepEqual(matches.map(match => [match.segmentIndex, match.start, match.end]), [
    [0, 4, 6], [1, 0, 2], [2, 5, 7],
  ])
  assert.deepEqual(matches.map(match => match.node), segments.map(segment => segment.node))
  // 一段里两处：不重叠地从左到右。
  const twice = findMatches([{ node: text('aa'), text: 'aa' }], 'a')
  assert.deepEqual(twice.matches.map(match => [match.start, match.end]), [[0, 1], [1, 2]])
  // 英文不分大小写。
  assert.equal(findMatches([{ node: text('x'), text: 'UseFieldValidation' }], 'FIELDVAL').matches.length, 1)
})

test('findMatches：中文、空查询、空段', () => {
  const segments = [{ node: text('x'), text: '把登录页的表单校验改成边输入边提示' }]
  assert.deepEqual(findMatches(segments, '校验').matches.map(match => [match.start, match.end]), [[7, 9]])
  assert.deepEqual(findMatches(segments, ''), { matches: [], capped: false })
  assert.deepEqual(findMatches([], 'x'), { matches: [], capped: false })
  assert.deepEqual(findMatches(undefined, 'x'), { matches: [], capped: false })
  assert.deepEqual(findMatches([{ node: text(''), text: '' }], 'x').matches, [])
})

test('findMatches：匹配不跨文字节点', () => {
  // 一个词被样式拆成两个节点：搜不到（README 写明的限制）。
  const split = [{ node: text('a'), text: '校' }, { node: text('b'), text: '验' }]
  assert.equal(findMatches(split, '校验').matches.length, 0)
  assert.equal(findMatches(split, '校').matches.length, 1)
})

test('findMatches：toLowerCase 会改长度的字符（İ）不把下标弄错', () => {
  // İ（U+0130）小写成 i 加组合附点两个码位：整串 toLowerCase 会让匹配下标对不回原文。
  const segment = { node: text('n1'), text: 'İstanbul' }
  const { matches } = findMatches([segment], 'İstanbul')
  assert.deepEqual(matches.map(match => [match.start, match.end]), [[0, 8]])
  // 小写形式（带组合附点）也命中同一个原文区间。
  assert.deepEqual(findMatches([segment], 'i̇stanbul').matches.map(match => [match.start, match.end]), [[0, 8]])
  // İ 不等于 i：不带附点的查询不该命中。
  assert.equal(findMatches([segment], 'istanbul').matches.length, 0)
  // 前面有普通字符时下标照样对：高亮区间落在原文 [1, 9)。
  const mixed = { node: text('n2'), text: 'aİb' }
  assert.deepEqual(findMatches([mixed], 'İb').matches.map(match => [match.start, match.end]), [[1, 3]])
})

test('findMatches：总数封顶 5000 并标 capped', () => {
  const segment = { node: text('cap'), text: 'a'.repeat(6000) } // 6000 处「a」
  const { matches, capped } = findMatches([segment], 'a')
  assert.equal(matches.length, 5000)
  assert.equal(capped, true)
  const under = findMatches([segment], 'aa')
  assert.equal(under.capped, false)
  assert.equal(under.matches.length, 3000)
})

/** 改前的逐字符折叠和查找，用作对照的基准实现。 */
function oldFindFold(text) {
  let folded = ''
  const map = []
  let at = 0
  for (const point of text) {
    const lower = point.toLowerCase()
    folded += lower
    for (let i = 0; i < lower.length; i++) map.push(at + Math.min(i, point.length - 1))
    at += point.length
  }
  return { folded, map }
}
function oldFindMatches(segments, query) {
  if (!Array.isArray(segments) || typeof query !== 'string' || query === '') return { matches: [], capped: false }
  const needle = oldFindFold(query).folded
  const matches = []
  let capped = false
  for (let segmentIndex = 0; segmentIndex < segments.length && !capped; segmentIndex += 1) {
    const segment = segments[segmentIndex]
    if (!segment || typeof segment.text !== 'string' || segment.text === '') continue
    const { folded, map } = oldFindFold(segment.text)
    let at = folded.indexOf(needle)
    while (at !== -1) {
      matches.push({ segmentIndex, start: map[at], end: map[at + needle.length - 1] + 1, node: segment.node })
      if (matches.length >= 5000) {
        capped = true
        break
      }
      at = folded.indexOf(needle, at + needle.length)
    }
  }
  return { matches, capped }
}

test('findMatches：批量小写快路径与改前逐字符折叠结果一致（≥ 2000 组随机文字）', () => {
  const pool = [
    'İ', 'I', 'i', 'ß', 'ẞ', 'SS', 'ς', 'Σ', 'σ', 'Ａ', 'ｂ', '😀', '👩‍👩‍👧‍👦', '\u0301', '\u0307',
    '校', '验', '会', '话', 'ひ', 'ら', 'が', 'な', 'カ', '漢', '字', 'a', 'B', 'z', '0', ' ', '-', '한', '글', 'é', 'É',
  ]
  let seed = 0x9E3779B9
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed
  }
  const pick = () => pool[next() % pool.length]
  const makeText = () => {
    const parts = []
    const length = 1 + (next() % 9)
    for (let i = 0; i < length; i += 1) parts.push(pick())
    return parts.join('')
  }
  for (let round = 0; round < 2400; round += 1) {
    const count = 1 + (next() % 4)
    const segments = []
    for (let i = 0; i < count; i += 1) {
      const value = makeText()
      segments.push({ node: text(`r${round}-${i}`), text: value })
    }
    const query = round % 5 === 0 ? pick() + pick() : makeText()
    const expected = oldFindMatches(segments, query)
    const actual = findMatches(segments, query)
    assert.deepEqual(actual, expected, `第 ${round} 组：query=${JSON.stringify(query)} segments=${JSON.stringify(segments.map(s => s.text))}`)
  }
})

test('findMatches：上下文相关的词尾 ς 保持逐字符折叠的判定', () => {
  // 整串小写会把词尾 Σ 折成 ς，逐字符折叠折成 σ。
  assert.equal('ΟΣ'.toLowerCase(), 'ος')
  const segment = { node: text('g'), text: 'ΟΣ' }
  assert.deepEqual(findMatches([segment], 'σ').matches.map(match => [match.start, match.end]), [[1, 2]])
  assert.equal(findMatches([segment], 'ς').matches.length, 0)
  assert.equal(findMatches([{ node: text('s'), text: 'ς' }], 'ς').matches.length, 1)
})

// ---------- pickCurrent ----------

/** 造一个匹配。 */
const match = (segmentIndex, start, node) => ({ segmentIndex, start, end: start + 1, node })

test('pickCurrent：同一节点同一偏移还在就取它', () => {
  const node = text('keep')
  const next = [match(0, 0, {}), match(1, 5, node), match(2, 0, {})]
  assert.equal(pickCurrent(match(1, 5, node), next), next[1])
})

test('pickCurrent：同一节点偏移变了取该节点里最近的', () => {
  const node = text('shift')
  const next = [match(0, 0, node), match(0, 7, node), match(3, 100, {})]
  assert.equal(pickCurrent(match(0, 6, node), next), next[1])
})

test('pickCurrent：节点没了取文档顺序里最近的，段下标主导、段内偏移分先后', () => {
  const gone = text('gone')
  const near = match(3, 40, {})
  const next = [match(0, 0, {}), near, match(6, 0, {})]
  // 离段 4 最近的是段 3：段内偏移差 30 不敌段 6 那两段的差距。
  assert.equal(pickCurrent(match(4, 10, gone), next), near)
  const closer = [match(0, 0, {}), match(3, 8, {}), match(3, 44, {})]
  assert.equal(pickCurrent(match(4, 10, gone), closer), closer[1]) // 同段里偏移 8 比 44 近
})

test('pickCurrent：没有匹配给 undefined，没有上一处取第一处', () => {
  const first = match(0, 0, {})
  assert.equal(pickCurrent(match(0, 0, {}), []), undefined)
  assert.equal(pickCurrent(undefined, [first]), first)
  assert.equal(pickCurrent(null, [first]), first)
})

// ---------- stepIndex ----------

test('stepIndex：下一处上一处都回绕，没有匹配给 0', () => {
  assert.equal(stepIndex(0, 3, 1), 1)
  assert.equal(stepIndex(2, 3, 1), 0) // 末尾绕回头
  assert.equal(stepIndex(0, 3, -1), 2) // 开头绕到尾
  assert.equal(stepIndex(1, 3, -1), 0)
  assert.equal(stepIndex(0, 0, 1), 0)
  assert.equal(stepIndex(5, 3, 1), 0) // 下标越界也能给回一个合法值
})

// ---------- placeFindBar ----------

/** 一个矩形。 */
const rect = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height, width, height })

test('placeFindBar：贴对话容器右上角，宽度不超过容器宽减 24', () => {
  // 主对话区（左 200、宽 600，右边到 800）：条离视口右边 1440-800+18。
  assert.deepEqual(placeFindBar(rect(200, 100, 600, 800), 1440), { right: 658, top: 110, maxWidth: 380 })
  // 右侧栏嵌入的窄窗格（约 400 宽）：条收窄到 376，右边到 1400。
  assert.deepEqual(placeFindBar(rect(1000, 60, 400, 700), 1440), { right: 58, top: 70, maxWidth: 376 })
  // 容器贴着视口边上（右边到 1930，超出视口）：right 不小于 4。
  const edge = placeFindBar(rect(1430, 50, 500, 700), 1440)
  assert.equal(edge.right, 4)
  // 极窄的容器（宽 100）：保底 120，输入框收缩。
  assert.equal(placeFindBar(rect(0, 0, 100, 700), 1440).maxWidth, 120)
})

// ---------- findResolveSession ----------

/** 造一个带 closest 的假焦点元素。 */
function targetOf(closest) {
  return { closest: name => closest[name] ?? null }
}

test('findResolveSession：焦点在会话里查那个会话；在查找条里算当前开着的', () => {
  const host = { getAttribute: name => (name === 'data-conversation-session' ? 'embedded-1' : null) }
  const target = targetOf({ '[data-conversation-session]': host })
  assert.equal(findResolveSession(target, {}, undefined), 'embedded-1')
  // 焦点在查找条自己（portal 在 body 上，不在任何会话里）：算当前开着查找条的那个。
  const inBar = targetOf({ '[data-dwb-find-bar]': {} })
  assert.equal(findResolveSession(inBar, {}, 'open-1'), 'open-1')
  assert.equal(findResolveSession(inBar, {}, undefined), undefined)
})

test('findResolveSession：找不到焦点会话回退主对话区的会话；都没有给 undefined（pass）', () => {
  const byId = {
    a: { id: 'a', retainedBy: {} },
    b: { id: 'b', retainedBy: { mainView: 2 } },
  }
  assert.equal(findResolveSession(targetOf({}), byId, undefined), 'b')
  assert.equal(findResolveSession(null, byId, undefined), 'b')
  assert.equal(findResolveSession(targetOf({}), {}, undefined), undefined)
  assert.equal(findResolveSession(targetOf({}), null, undefined), undefined)
})

// ---------- 小 store ----------

test('createFindBarStore：开、换会话重置查询、再开聚焦令牌、关、改查询', () => {
  const store = createFindBarStore()
  const seen = []
  store.subscribe(() => { seen.push({ ...store.getSnapshot() }) })
  store.open('s1')
  assert.deepEqual(store.getSnapshot(), { sessionId: 's1', query: '', focus: 1 })
  store.setQuery('校验')
  store.open('s1') // 已开着：不动查询，只发聚焦令牌
  assert.deepEqual(store.getSnapshot(), { sessionId: 's1', query: '校验', focus: 2 })
  store.open('s2') // 换会话：查询重置
  assert.deepEqual(store.getSnapshot(), { sessionId: 's2', query: '', focus: 3 })
  store.close()
  assert.deepEqual(store.getSnapshot(), { sessionId: undefined, query: '', focus: 3 })
  store.close() // 关着再关不动
  store.setQuery('') // 查询没变不动
  store.open('') // 空 id 不理
  assert.equal(seen.length, 5) // 开、改查询、再开（聚焦）、换会话、关，五次通知
  store.setQuery('x') // 关着也能改查询（不影响：开的时候会重置）
  store.reset()
  assert.deepEqual(store.getSnapshot(), { sessionId: undefined, query: '', focus: 0 })
})

// ---------- applyFind：注册和撤销 ----------

/**
 * 造一个假的客户端上下文：effect 立刻执行并记下撤销函数，注册处都记账。
 * @param {Record<string, object>} byId 会话列表快照里的 byId（快捷键回退主对话区时读）。
 * @returns {{ctx: object, log: object}} 假上下文和记账。
 */
function fakeCtx(byId = {}) {
  const log = { shortcuts: [], slotNames: [], slotDefs: [], disposers: 0 }
  const ctx = {
    effect(fn) { const dispose = fn(); return () => { log.disposers += 1; dispose() } },
    shortcuts: {
      register(def) { log.shortcuts.push(def); return () => { log.shortcuts.pop() } },
      observeFixedInput(listener) { log.fixed = listener; return () => { log.fixed = undefined } },
      catalog: { getSnapshot: () => log.catalog ?? [] },
    },
    slots: {
      inject(name, factory) { log.slotNames.push(name); return factory() },
      register(def) { log.slotDefs.push(def); return () => {} },
    },
    sessions: { list: { getSnapshot: () => ({ byId }) } },
  }
  return { ctx, log }
}

test('applyFind：注册 ⌘F 快捷键和停靠条条目，撤销函数全撤', () => {
  const { ctx, log } = fakeCtx()
  const dispose = applyFind({ ctx, store: {}, t: key => key })
  try {
    assert.deepEqual(log.slotNames, ['conversation.input.dock'])
    const dock = log.slotDefs[0]
    assert.equal(dock.name, 'conversation.input.dock')
    assert.equal(dock.id, 'dsh-workbench-find')
    // 快捷键：id、三个桌面端的默认键位（网页端不接受 Mod+F，不声明 web 默认）。
    assert.equal(log.shortcuts.length, 1)
    const shortcut = log.shortcuts[0]
    assert.equal(shortcut.id, 'dsh-workbench.find')
    assert.equal(shortcut.label(), 'find.shortcut')
    assert.deepEqual(shortcut.aliases, [])
    assert.deepEqual(shortcut.defaults, {
      'desktop:macos': { code: 'KeyF', modifiers: ['primary'] },
      'desktop:windows': { code: 'KeyF', modifiers: ['primary'] },
      'desktop:linux': { code: 'KeyF', modifiers: ['primary'] },
    })
  } finally {
    dispose()
  }
  assert.equal(log.shortcuts.length, 0)
  assert.equal(log.fixed, undefined)
  assert.equal(log.disposers, 3) // 快捷键、按键监听和停靠条条目三个 effect（样式不走 effect，也在同一批撤销里）
})

test('applyFind 的 resolve：焦点会话、主对话区回退、没有对话三种情况', async () => {
  const byId = { main: { id: 'main', retainedBy: { mainView: 1 } } }
  const { ctx, log } = fakeCtx(byId)
  const dispose = applyFind({ ctx, store: {}, t: key => key })
  try {
    const { resolve } = log.shortcuts[0]
    // 焦点在一个嵌入的会话里：handled，run 打开那个会话的查找条。
    const host = { getAttribute: name => (name === 'data-conversation-session' ? 'embedded-1' : null) }
    const inConversation = resolve({ target: targetOf({ '[data-conversation-session]': host }) })
    assert.equal(inConversation.status, 'handled')
    assert.equal(typeof inConversation.run, 'function')
    inConversation.run()
    assert.equal(findBar.getSnapshot().sessionId, 'embedded-1')
    // 焦点不在任何会话里：回退主对话区的会话。
    const fallback = resolve({ target: targetOf({}) })
    assert.equal(fallback.status, 'handled')
    fallback.run()
    assert.equal(findBar.getSnapshot().sessionId, 'main')
    assert.equal(findBar.getSnapshot().query, '') // 换会话重置查询
    // 页面里没有对话（面板页）：主对话区也没有会话时 pass。
    ctx.sessions.list.getSnapshot = () => ({ byId: {} })
    assert.deepEqual(resolve({ target: null }), { status: 'pass' })
  } finally {
    dispose()
  }
})

async function findDock(t, loadThrough, value = 'word', sessionState = { hasMore: true }) {
  const { loadClient } = await import('./react-harness.mjs')
  const frames = [], timers = [], opened = []
  const hidden = el('div', { hidden: 'until-found' }, [text(value)])
  hidden.dispatchEvent = e => opened.push(e.type)
  const root = el('div', {}, [hidden])
  const client = loadClient(new URL('../lib/client.js', import.meta.url), {
    document: { body: {} }, requestAnimationFrame: fn => frames.push(fn),
    setTimeout: fn => timers.push(fn), clearTimeout() {},
  })
  const { react } = client
  const store = client.get('findBar')
  store.open('A')
  store.setQuery('word')
  const app = { t: k => k, ctx: { sessions: { binding: () => ({ session: { loadThrough, getSnapshot: () => sessionState } }) } } }
  react.mount(react.React.createElement(client.get('FindDock'), { app, sessionId: 'A', useSession: select => select(sessionState) }))
  t.after(() => react.unmount())
  await react.settle()
  const attach = () => { react.one(n => n.props['data-dwb-find-anchor'] === '').closest = () => root }
  const flush = () => { attach(); timers.splice(0).forEach(fn => fn()); for (let i = 0; i < 20 && frames.length; i++) frames.shift()() }
  return { react, store, opened, flush, frames, hidden, Dock: client.get('FindDock') }
}

test('未能展开的匹配每次导航只尝试一次', async t => {
  const d = await findDock(t)
  d.flush()
  assert.deepEqual(d.opened, ['beforematch'])
  assert.equal(d.frames.length, 0)
})

test('加载完成后已切换会话时不在旧对话重画', async t => {
  const load = Promise.withResolvers()
  const d = await findDock(t, () => load.promise)
  d.flush()
  d.react.fire(d.react.one(n => n.props.className === 'dwb-linklike'), 'onClick')
  d.store.open('B')
  d.store.setQuery('word')
  await d.react.settle()
  load.resolve()
  await d.react.settle()
  d.flush()
  assert.deepEqual(d.opened, ['beforematch'])
})

test('查找输入组词时回车和 Esc 留给输入法', async t => {
  const d = await findDock(t)
  const input = d.react.one(n => n.type === 'input')
  for (const key of ['Enter', 'Escape']) {
    const event = d.react.fire(input, 'onKeyDown', { key, nativeEvent: { isComposing: true } })
    assert.equal(event.defaultPrevented, false)
  }
  assert.equal(d.store.getSnapshot().sessionId, 'A')
})

test('换词后当即跳转不使用旧匹配', async t => {
  const d = await findDock(t)
  d.flush()
  d.store.setQuery('absent')
  d.react.fire(d.react.one(n => n.type === 'input'), 'onKeyDown', { key: 'Enter' })
  assert.deepEqual(d.opened, ['beforematch'])
})

test('补充平面大小写和展开小写保持 UTF-16 原文范围', () => {
  const segments = [{ text: 'İ𐐀Z' }]
  const spans = word => findMatches(segments, word).matches.map(m => [m.start, m.end])
  assert.deepEqual(spans('𐐨'), [[1, 3]])
  assert.deepEqual(spans('i\u0307𐐨z'), [[0, 4]])
})

test('DSH 的代码查看器占用 ⌘F 时，焦点不在代码里仍打开会话内查找', () => {
  const { ctx, log } = fakeCtx({ main: { id: 'main', retainedBy: { mainView: 1 } } })
  const dispose = applyFind({ ctx, t: k => k })
  const row = (extra = {}) => [{ id: 'dsh-workbench.find', binding: { code: 'KeyF', modifiers: ['meta'] }, conflicts: ['codeViewer.find'], ...extra }]
  const plain = targetOf({})
  /** 按一次键，返回有没有接管、查找条有没有打开。 */
  const press = ({ gesture = {}, target = plain, modal = null, region = 'page' } = {}) => {
    let consumed = false
    findBar.reset()
    log.fixed({ type: 'keydown', context: { target, modal, region }, consume: () => { consumed = true },
      gesture: { code: 'KeyF', control: false, alt: false, shift: false, meta: true, repeat: false, composing: false, defaultPrevented: false, ...gesture } })
    return [consumed, findBar.getSnapshot().sessionId]
  }
  try {
    log.catalog = row()
    assert.deepEqual(press(), [true, 'main'])
    // 长按只拦下，不反复打开。
    assert.deepEqual(press({ gesture: { repeat: true } }), [true, undefined])
    const ignored = [false, undefined]
    assert.deepEqual(press({ target: targetOf({ '.cm-editor': {} }) }), ignored)
    assert.deepEqual(press({ gesture: { shift: true } }), ignored)
    assert.deepEqual(press({ gesture: { composing: true } }), ignored)
    assert.deepEqual(press({ gesture: { defaultPrevented: true } }), ignored)
    assert.deepEqual(press({ modal: 'other' }), ignored)
    assert.deepEqual(press({ region: 'terminal' }), ignored)
    log.fixed({ type: 'reset' })
    // 没有冲突（0.3，或用户自己改过快捷键）时由 DSH 分派，这里不重复处理。
    log.catalog = row({ conflicts: [] })
    assert.deepEqual(press(), ignored)
    log.catalog = row({ binding: null, conflicts: [] })
    assert.deepEqual(press(), ignored)
  } finally { dispose(); findBar.reset() }
})

test('终端、弹窗和插件页不把查找转给保留的主会话', () => {
  const { ctx, log } = fakeCtx({ main: { id: 'main', retainedBy: { mainView: 1 } } })
  const dispose = applyFind({ ctx, t: k => k })
  try {
    for (const context of [{ region: 'terminal' }, { modal: 'other' }]) assert.equal(log.shortcuts[0].resolve(context).status, 'pass')
    ctx.layout = { panelInfo: { getSnapshot: () => ({ activePanelId: 'plugins' }) } }
    assert.equal(log.shortcuts[0].resolve({}).status, 'pass')
  } finally { dispose() }
})

test('主区和右侧栏打开同一会话时只在聚焦的窗格查找', async t => {
  const { loadClient } = await import('./react-harness.mjs')
  const { ctx, log } = fakeCtx({ A: { id: 'A', retainedBy: { mainView: 1 } } })
  const client = loadClient(new URL('../lib/client.js', import.meta.url), {
    document: { body: {}, createElement: () => ({ dataset: {}, remove() {} }), head: { appendChild() {} } },
  })
  const app = { ctx, t: k => k }
  const dispose = client.get('applyFind')(app)
  const { react } = client
  t.after(() => { react.unmount(); dispose() })
  const dock = key => react.React.createElement(client.get('FindDock'), { app, key, sessionId: 'A', useSession: f => f({}) })
  react.mount(react.React.createElement(react.React.Fragment, null, dock('main'), dock('sidebar')))
  const anchors = react.all(n => n.props['data-dwb-find-anchor'] !== undefined)
  for (const index of [1, 0]) {
    const target = targetOf({ '[data-conversation-session]': {
      getAttribute: () => 'A', querySelector: () => ({ getAttribute: k => anchors[index].props[k] }),
    } })
    log.shortcuts[0].resolve({ target }).run()
    await react.settle()
    const bar = react.one(n => n.props.role === 'search')
    assert.equal(bar.props['data-dwb-find-owner'], anchors[index].props['data-dwb-find-owner'])
  }
})

test('查找关闭后释放文字节点和匹配数组', async t => {
  const d = await findDock(t, undefined, 'word '.repeat(5000))
  d.flush()
  const sizes = () => d.react.instancesOf(d.Dock)[0].hooks.filter(h => Array.isArray(h.current)).map(h => h.current.length)
  assert.ok(sizes().includes(5000))
  d.store.close()
  await d.react.settle()
  assert.deepEqual(sizes(), [0, 0])
})

test('加载全部正常返回但历史快照仍报错时显示重试提示', async t => {
  const state = { hasMore: true, historyLoadStatus: 'idle' }
  const d = await findDock(t, async () => { state.historyLoadStatus = 'error' }, 'word', state)
  d.react.fire(d.react.one(n => n.props.className === 'dwb-linklike'), 'onClick')
  await d.react.settle()
  assert.equal(d.react.one(n => n.props.role === 'alert').children[0], 'find.failed')
})


test('查找条：焦点在输入框、翻页和关闭按钮、加载全部上按 Esc 都关闭并把焦点还回去', async t => {
  const { loadClient } = await import('./react-harness.mjs')
  // 焦点随操作变化：查找条里的控件取得焦点后，activeElement 就是那个控件。
  const previous = { focused: 0, options: undefined, focus(options) { this.focused++; this.options = options; client.react.focused = null } }
  const client = loadClient(new URL('../lib/client.js', import.meta.url), {
    document: { body: {}, get activeElement() { return client.react.focused ?? previous } },
  })
  const { react } = client
  const store = client.get('findBar')
  const app = { t: k => k, ctx: { sessions: { binding: () => ({ session: { loadThrough: async () => {}, getSnapshot: () => ({ hasMore: true }) } }) } } }
  react.mount(react.React.createElement(client.get('FindDock'), { app, sessionId: 'A', useSession: select => select({ hasMore: true }) }))
  t.after(() => { react.unmount(); store.reset() })
  // 有对话容器才能量出位置；量好以前查找条是隐藏的，拿不到焦点。
  const host = { getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }), querySelector: () => null }
  react.one(node => node.props['data-dwb-find-anchor'] !== undefined).closest = selector => selector === '[data-conversation-session]' ? host : null
  store.open('A')
  await react.settle()
  const bar = () => react.one(node => node.props.role === 'search')
  const controls = () => [
    react.one(node => node.type === 'input', '输入框'),
    react.one(node => node.type === 'button' && node.props['aria-label'] === 'find.prev', '上一处'),
    react.one(node => node.type === 'button' && node.props['aria-label'] === 'find.next', '下一处'),
    react.one(node => node.type === 'button' && node.props['aria-label'] === 'find.close', '关闭'),
    react.one(node => node.type === 'button' && node.props.className === 'dwb-linklike', '加载全部'),
  ]
  for (let index = 0; index < 5; index++) {
    if (store.getSnapshot().sessionId === undefined) {
      store.open('A')
      await react.settle()
    }
    assert.equal(bar().props.role, 'search')
    assert.equal(react.focused, controls()[0], `第 ${index + 1} 次打开：焦点在输入框`)
    const control = controls()[index]
    control.focus()
    const before = previous.focused
    const event = react.fire(control, 'onKeyDown', { key: 'Escape' })
    await react.settle()
    assert.equal(event.defaultPrevented, true, `第 ${index + 1} 个控件：Esc 被拦下`)
    assert.equal(store.getSnapshot().sessionId, undefined, `第 ${index + 1} 个控件：查找条关闭`)
    assert.equal(previous.focused, before + 1, `第 ${index + 1} 个控件：焦点还给打开前的元素`)
    assert.deepEqual(previous.options, { preventScroll: true }, `第 ${index + 1} 个控件：归还焦点时不滚动对话`)
    assert.equal(react.all(node => node.props.role === 'search').length, 0)
  }
  const css = client.get('FIND_CSS')
  assert.doesNotMatch(css, /\.dwb-find-bar:focus-within/, '查找条打开时不常亮外框')
  assert.match(css, /\.dwb-find-btn:focus-visible[^}]*--dsw-focus-ring-color/)
})

test('查找条关闭时，打开前的元素已不在页面上就不归还焦点', async t => {
  const { loadClient } = await import('./react-harness.mjs')
  const previous = { isConnected: false, focused: 0, focus() { this.focused++ } }
  const client = loadClient(new URL('../lib/client.js', import.meta.url), {
    document: { body: {}, activeElement: previous, contains: () => false },
  })
  const { react } = client
  const store = client.get('findBar')
  store.open('A')
  store.setQuery('word')
  const app = { t: k => k, ctx: { sessions: { binding: () => ({ session: { loadThrough: async () => {}, getSnapshot: () => ({}) } }) } } }
  react.mount(react.React.createElement(client.get('FindDock'), { app, sessionId: 'A', useSession: select => select({ hasMore: false }) }))
  t.after(() => { react.unmount(); store.reset() })
  await react.settle()
  const input = react.one(node => node.type === 'input')
  react.fire(input, 'onKeyDown', { key: 'Escape' })
  await react.settle()
  assert.equal(store.getSnapshot().sessionId, undefined)
  assert.equal(previous.focused, 0, '原元素已不在页面上，不归还焦点')

  // 没有 isConnected 的替身按 document.contains 判断。
  const gone = { focused: 0, focus() { this.focused++ } }
  const client2 = loadClient(new URL('../lib/client.js', import.meta.url), {
    document: { body: {}, activeElement: gone, contains: target => target !== gone },
  })
  const store2 = client2.get('findBar')
  store2.open('A')
  client2.react.mount(client2.react.React.createElement(client2.get('FindDock'), { app, sessionId: 'A', useSession: select => select({ hasMore: false }) }))
  t.after(() => { client2.react.unmount(); store2.reset() })
  await client2.react.settle()
  client2.react.fire(client2.react.one(node => node.type === 'input'), 'onKeyDown', { key: 'Escape' })
  await client2.react.settle()
  assert.equal(gone.focused, 0, 'document.contains 报不在页面时不归还焦点')
})
