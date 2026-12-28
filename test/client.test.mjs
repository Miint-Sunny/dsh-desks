import { test } from 'node:test'
import assert from 'node:assert/strict'
import { closedWrapUpTurns, rememberClosedWrapUp, wrapUpViewOf } from '../src/client/wrapup.js'
import { reconcileFeatures } from '../src/client/features.js'
import { admitUnknownPresets, defaultConfig, notificationsBetween } from '../src/client/notify.js'
import { loadClient } from './react-harness.mjs'

test('英文计数按每个数值分别选单复数，切回中文时仍用原句', () => {
  const client = loadClient(new URL('../lib/client.js', import.meta.url))
  const dictionaries = new Map()
  let language = 'en', t
  const ctx = {
    effect: run => run(), on() {}, remote: { $on() {} },
    locale: {
      register: (name, messages) => dictionaries.set(name, messages),
      bind: name => (key, params) => dictionaries.get(name)[language][key].replace(/\{(\w+)\}/g, (_, field) => params[field]),
    },
  }
  client.set('mountStyle', () => {})
  client.set('createFeatureStore', () => ({ has: id => id === 'review', subscribe: fn => fn(), load() {} }))
  client.get('FEATURE_UI').review = app => { t = app.t }
  client.get('applyClient')(ctx)
  const models = client.get('registerClientCopy')(ctx, 'models', {
    zh: { ...client.get('MODEL_SETTINGS_ZH') }, en: { ...client.get('MODEL_SETTINGS_EN') },
  })
  for (const n of [0, 1, 2, '1']) {
    const one = Number(n) === 1
    assert.match(t('review.footerComments', { n }), one ? /\bcomment\b/ : /\bcomments\b/)
    assert.match(t('rp.commits.count', { count: n }), one ? /\bcommit\b/ : /\bcommits\b/)
    assert.match(t('rp.conflicts', { n }), one ? /\bfile has\b/ : /\bfiles have\b/)
    assert.match(t('organize.page.manageCount', { n }), one ? /\bsession\b/ : /\bsessions\b/)
    assert.match(models('metaModels', { count: n }), one ? /\bmodel\b/ : /\bmodels\b/)
  }
  assert.match(models('capGroupMeta', { models: 1, changes: 2 }), /1 model\b.*2 differences\b/)
  assert.match(models('fixedModelsCount', { count: 1 }), /1 model\b.*\bis missing\b/)
  assert.match(t('checkpoints.result.partial', { n: 2, skipped: 1 }), /2 files\b.*1 item was\b/)
  assert.match(t('pages.inline', { scripts: 1, styles: 0, images: 1 }), /1 script\b.*0 stylesheets\b.*1 image\b/)
  assert.match(t('pages.tab.undoBar', { title: '1 versions', n: 1 }), /1 versions\b.*1 version\b/)
  language = 'zh'
  assert.equal(t('review.footerComments', { n: 1 }), client.get('REVIEW_PANEL_ZH')['review.footerComments'].replace('{n}', '1'))
})

// ---------- 本轮总结卡片：按轮次找条目、决定这张卡片还能不能回答 ----------

/** turnTail 传进来的 TurnLocation 形状（轮次号在 .turn）。 */
const location = (turn) => ({ turn, start: undefined, end: undefined, status: 'closed', steps: [], data: {} })

/** 一个投影状态。 */
const stateOf = (entries, buttonsLive) => ({ entries, buttonsLive })

test('wrapUpViewOf: finds the entry by the turn number inside the TurnLocation object', () => {
  const state = stateOf([{ turn: 3, recap: '总结三' }, { turn: 5, recap: '总结五' }], true)
  assert.deepEqual(wrapUpViewOf(state, location(3)), { entry: state.entries[0], live: false })
  assert.deepEqual(wrapUpViewOf(state, location(5)), { entry: state.entries[1], live: true })
  assert.equal(wrapUpViewOf(state, location(4)), undefined)
})

test('wrapUpViewOf: only the latest turn can still be answered, and only while the buttons are live', () => {
  const latest = { turn: 5, recap: '总结五', ask: '继续吗？', actions: ['继续'] }
  const state = stateOf([{ turn: 3, recap: '总结三' }, latest], true)
  assert.equal(wrapUpViewOf(state, location(5)).live, true)
  // 下一轮开始后（buttonsLive 收起）：旧轮次的总结还在，卡片不再等回答
  assert.equal(wrapUpViewOf(stateOf(state.entries, false), location(5)).live, false)
  // 再来一轮新的收尾：旧的也不是最新了
  const later = stateOf([...state.entries, { turn: 6, recap: '总结六' }], true)
  assert.equal(wrapUpViewOf(later, location(5)).live, false)
  assert.equal(wrapUpViewOf(later, location(6)).live, true)
})

test('wrapUpViewOf: a closed turn is no longer live; closing other turns leaves this one alone', () => {
  const latest = { turn: 5, recap: '总结五', ask: '继续吗？', actions: ['继续', '先不'] }
  const state = stateOf([{ turn: 3, recap: '总结三' }, latest], true)
  assert.equal(wrapUpViewOf(state, location(5), [5]).live, false)
  // 关的是别的轮次：这一轮照旧
  assert.equal(wrapUpViewOf(state, location(5), [3]).live, true)
  assert.equal(wrapUpViewOf(state, location(5), []).live, true)
  assert.equal(wrapUpViewOf(state, location(5), undefined).live, true)
})

test('closed wrap-up turns: remembered per session, several turns each; old single-number entries and broken storage still read', () => {
  const KEY = 'dsh-workbench.wrapup.closed'
  const store = new Map()
  const storage = () => ({ getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v) } })
  assert.deepEqual(closedWrapUpTurns('s1', storage), [])
  rememberClosedWrapUp('s1', 7, storage)
  assert.deepEqual(closedWrapUpTurns('s1', storage), [7])
  rememberClosedWrapUp('s1', 7, storage)
  rememberClosedWrapUp('s1', 9, storage)
  assert.deepEqual(closedWrapUpTurns('s1', storage), [7, 9])
  assert.deepEqual(closedWrapUpTurns('s2', storage), [])
  // 每个会话只留最近 50 轮。
  for (let turn = 1; turn <= 60; turn++) rememberClosedWrapUp('s1', turn, storage)
  const kept = closedWrapUpTurns('s1', storage)
  assert.equal(kept.length, 50)
  assert.deepEqual([kept[0], kept[49]], [11, 60])
  // 旧版每个会话只记一个数字；坏的条目丢掉。
  store.set(KEY, JSON.stringify({ s1: 4, s2: 'x', s3: [1, 'a', 2.5, 3], s4: null }))
  assert.deepEqual(closedWrapUpTurns('s1', storage), [4])
  assert.deepEqual(closedWrapUpTurns('s2', storage), [])
  assert.deepEqual(closedWrapUpTurns('s3', storage), [1, 3])
  assert.deepEqual(closedWrapUpTurns('s4', storage), [])
  store.set(KEY, 'not-json{')
  assert.deepEqual(closedWrapUpTurns('s1', storage), [])
  const blocked = () => { throw new Error('SecurityError') }
  assert.doesNotThrow(() => rememberClosedWrapUp('s1', 8, blocked))
  assert.deepEqual(closedWrapUpTurns('s1', blocked), [])
})

test('wrapUpViewOf: absent state or malformed location yields undefined', () => {
  const state = stateOf([{ turn: 3, recap: '总结三' }], true)
  assert.equal(wrapUpViewOf(undefined, location(3)), undefined)
  assert.equal(wrapUpViewOf(null, location(3)), undefined)
  assert.equal(wrapUpViewOf(state, undefined), undefined)
  assert.equal(wrapUpViewOf(state, {}), undefined)
  assert.equal(wrapUpViewOf(state, { turn: '3' }), undefined)
})

// ---------- 挂载对齐：清单少了就撤、又出现就重挂 ----------

test('reconcileFeatures: mounting follows the list; a dropped row is disposed, a returning row remounts', () => {
  const calls = []
  const seen = []
  const ui = {
    tasks: (app) => { seen.push(app); calls.push('tasks:mount'); return () => calls.push('tasks:dispose') },
    notify: () => { calls.push('notify:mount'); return () => calls.push('notify:dispose') },
  }
  const marker = {}
  const mounted = new Map()
  const has = new Set(['tasks', 'notify'])
  reconcileFeatures(mounted, id => has.has(id), ui, marker)
  assert.deepEqual(calls, ['tasks:mount', 'notify:mount'])
  assert.deepEqual(seen, [marker])
  // 清单从「tasks、notify」变成「notify」：tasks 的撤销函数被调用
  has.delete('tasks')
  reconcileFeatures(mounted, id => has.has(id), ui, marker)
  assert.deepEqual(calls, ['tasks:mount', 'notify:mount', 'tasks:dispose'])
  assert.deepEqual([...mounted.keys()], ['notify'])
  // 撤了又出现：重挂；开着的不重复挂
  has.add('tasks')
  reconcileFeatures(mounted, id => has.has(id), ui, marker)
  assert.deepEqual(calls, ['tasks:mount', 'notify:mount', 'tasks:dispose', 'tasks:mount'])
  reconcileFeatures(mounted, id => has.has(id), ui, marker)
  assert.equal(calls.length, 4)
})

test('reconcileFeatures: a row that throws leaves the rows after it working', (t) => {
  const logged = t.mock.method(console, 'error', () => {})
  const calls = []
  const ui = {
    attention: () => { calls.push('attention:mount'); throw new Error('Reserved shortcut default') },
    palette: () => { calls.push('palette:mount'); return () => { calls.push('palette:dispose'); throw new Error('dispose failed') } },
    usage: () => { calls.push('usage:mount'); return () => calls.push('usage:dispose') },
  }
  const mounted = new Map()
  const has = new Set(Object.keys(ui))
  reconcileFeatures(mounted, id => has.has(id), ui, {})
  assert.deepEqual(calls, ['attention:mount', 'palette:mount', 'usage:mount'])
  assert.equal(logged.mock.callCount(), 1)
  // 清单没变：挂载失败的行不重复执行
  reconcileFeatures(mounted, id => has.has(id), ui, {})
  assert.equal(calls.length, 3)
  // 撤销抛错也不挡后面的行；失败的行关掉再打开会再试一次
  has.clear()
  reconcileFeatures(mounted, id => has.has(id), ui, {})
  assert.deepEqual(calls.slice(3), ['palette:dispose', 'usage:dispose'])
  assert.deepEqual([...mounted.keys()], [])
  has.add('attention')
  reconcileFeatures(mounted, id => has.has(id), ui, {})
  assert.equal(calls.at(-1), 'attention:mount')
})

// ---------- 通知：预设未知的先补齐再决定 ----------

/** 全开的配置（按需覆盖）。 */
function configOf(overrides = {}) {
  const config = defaultConfig()
  return { ...config, ...overrides }
}

test('admitUnknownPresets: unknown preset refreshed to an excluded one is dropped', async () => {
  const config = configOf({ excludedPresets: ['whale'] })
  const listSnapshot = new Map() // 列表快照里没有 projectionValues
  const deps = {
    presetOf: (sessionId) => listSnapshot.get(sessionId),
    refreshPresetOf: async (sessionId) => {
      // refreshProjections 之后快照里有了
      listSnapshot.set(sessionId, 'whale')
      return listSnapshot.get(sessionId)
    },
    onUnknownPreset: () => { throw new Error('不该记日志') },
  }
  const admitted = await admitUnknownPresets([{ sessionId: 's1', event: 'completed' }], config, deps)
  assert.deepEqual(admitted, [])
})

test('admitUnknownPresets: refreshed to a non-excluded preset is admitted; still unknown is admitted with a log line', async () => {
  const config = configOf({ excludedPresets: ['whale'] })
  const logged = []
  const deps = {
    presetOf: () => undefined,
    refreshPresetOf: async (sessionId) => (sessionId === 's1' ? 'standard' : undefined),
    onUnknownPreset: (sessionId) => logged.push(sessionId),
  }
  const admitted = await admitUnknownPresets([
    { sessionId: 's1', event: 'completed' },
    { sessionId: 's2', event: 'completed' },
  ], config, deps)
  assert.deepEqual(admitted, [{ sessionId: 's1', event: 'completed' }, { sessionId: 's2', event: 'completed' }])
  assert.deepEqual(logged, ['s2'])
})

test('admitUnknownPresets: known presets pass through without a refresh', async () => {
  const config = configOf({ excludedPresets: ['whale'] })
  let refreshed = 0
  const deps = {
    presetOf: () => 'standard',
    refreshPresetOf: async () => { refreshed += 1; return 'standard' },
    onUnknownPreset: () => {},
  }
  const admitted = await admitUnknownPresets([{ sessionId: 's1', event: 'completed' }], config, deps)
  assert.deepEqual(admitted, [{ sessionId: 's1', event: 'completed' }])
  assert.equal(refreshed, 0)
})

// 两个函数合起来的整条路：列表里没有投影值 → 补齐成 whale → 不发
test('notificationsBetween + admitUnknownPresets together: a session with no cached projection is silenced after refresh', async () => {
  const config = configOf({ excludedPresets: ['whale'] })
  const before = new Map([['s1', { running: true, pendingInteraction: undefined, completionUnread: false }]])
  const after = new Map([['s1', { running: false, pendingInteraction: undefined, completionUnread: true }]])
  const listSnapshot = new Map()
  const presetOf = (sessionId) => listSnapshot.get(sessionId)
  const candidates = notificationsBetween(before, after, config, false, presetOf)
  assert.deepEqual(candidates, [{ sessionId: 's1', event: 'completed' }])
  const admitted = await admitUnknownPresets(candidates, config, {
    presetOf,
    refreshPresetOf: async (sessionId) => { listSnapshot.set(sessionId, 'whale'); return 'whale' },
    onUnknownPreset: () => {},
  })
  assert.deepEqual(admitted, [])
})

// ---- 功能清单读取（src/client/features.js 的 createFeatureStore）：只有 200 和 404 更新清单 ----

import { createFeatureStore } from '../src/client/features.js'

/** 临时把全局 fetch 换成假实现，返回还原函数。 */
function stubFetch(handler) {
  const original = globalThis.fetch
  globalThis.fetch = handler
  return () => { globalThis.fetch = original }
}

test('feature store: 200 更新清单并通知订阅者；内容没变不重复通知', async () => {
  const restore = stubFetch(async () => new Response(JSON.stringify({ features: [{ id: 'tasks' }, { id: 'review' }] }), { status: 200 }))
  try {
    const store = createFeatureStore()
    let notified = 0
    store.subscribe(() => { notified += 1 })
    await store.load()
    assert.equal(store.has('tasks'), true)
    assert.equal(store.has('review'), true)
    assert.equal(store.has('notify'), false)
    assert.equal(notified, 1)
    await store.load()
    assert.equal(notified, 1)
  } finally {
    restore()
  }
})

test('feature store: 404（根行关了）按全关处理', async () => {
  const restore = stubFetch(async () => new Response('not found', { status: 404 }))
  try {
    const store = createFeatureStore()
    await store.load()
    assert.equal(store.has('tasks'), false)
  } finally {
    restore()
  }
})

test('feature store: 网络错误、5xx、格式不对的 200 都保留上一次的清单', async () => {
  let answer = () => new Response(JSON.stringify({ features: [{ id: 'tasks' }] }), { status: 200 })
  const restore = stubFetch(async () => answer())
  try {
    const store = createFeatureStore()
    await store.load()
    assert.equal(store.has('tasks'), true)
    // 网络错误：保留。
    answer = () => { throw new TypeError('fetch failed') }
    await store.load()
    assert.equal(store.has('tasks'), true)
    // 5xx：保留。
    answer = () => new Response('boom', { status: 502 })
    await store.load()
    assert.equal(store.has('tasks'), true)
    // 格式不对的 200：保留。
    answer = () => new Response('{"features": "nope"}', { status: 200 })
    await store.load()
    assert.equal(store.has('tasks'), true)
    // 恢复以后照样更新。
    answer = () => new Response(JSON.stringify({ features: [{ id: 'notify' }] }), { status: 200 })
    await store.load()
    assert.equal(store.has('tasks'), false)
    assert.equal(store.has('notify'), true)
  } finally {
    restore()
  }
})

test('feature store: 在途的读取还没返回时，要求新版本的读取再发一次；先发的旧回答不盖掉新的', async () => {
  const pending = []
  const calls = []
  const restore = stubFetch(() => { calls.push(1); return new Promise((resolve, reject) => pending.push({ resolve, reject })) })
  try {
    const list = id => new Response(JSON.stringify({ features: [{ id }] }), { status: 200 })
    for (const stale of ['旧请求失败', '旧请求成功但拿到的是变化前的清单']) {
      pending.length = 0; calls.length = 0
      const store = createFeatureStore()
      const first = store.load(), second = store.load({ fresh: true })
      assert.equal(calls.length, 2, '要求新版本的读取不并入在途的那一次')
      pending[1].resolve(list('notify'))
      await second
      assert.equal(store.has('notify'), true)
      if (stale === '旧请求失败') pending[0].reject(new TypeError('fetch failed'))
      else pending[0].resolve(list('tasks'))
      await first
      assert.equal(store.has('notify'), true, `${stale}：不盖掉新的清单`)
      assert.equal(store.has('tasks'), false, stale)
    }
    // 普通读取照旧并入在途的那一次；两次重叠时先结束的那一次不清掉后一次的在途标记。
    pending.length = 0; calls.length = 0
    const store = createFeatureStore()
    const first = store.load(), second = store.load({ fresh: true })
    pending[0].resolve(list('tasks'))
    await first
    const joined = store.load()
    assert.equal(calls.length, 2, '第三次读取并入还没回来的那一次')
    pending[1].resolve(list('notify'))
    await Promise.all([second, joined])
    assert.equal(store.has('notify'), true)
    const after = store.load()
    assert.equal(calls.length, 3, '都结束后下一次读取照常再发')
    pending[2].resolve(list('notify'))
    await after
  } finally {
    restore()
  }
})

test('重连后的请求失败仍保留现有清单，不再接收断线前的迟到清单', async () => {
  const pending = []
  const restore = stubFetch(() => new Promise(resolve => pending.push(resolve)))
  try {
    const store = createFeatureStore()
    const initial = store.load()
    pending[0](Response.json({ features: [{ id: 'notify' }] }))
    await initial
    const old = store.load()
    const fresh = store.load({ fresh: true })
    pending[2](new Response(null, { status: 503 }))
    await fresh
    pending[1](new Response(null, { status: 404 }))
    await old
    assert.equal(store.has('notify'), true)
  } finally { restore() }
})

test('清单条目损坏保留前一版，真正空表照常清空', async () => {
  const lists = [[{ id: 'tasks' }], [null, { id: 0 }], [{ id: 'new' }, {}], []]
  const restore = stubFetch(async () => Response.json({ features: lists.shift() }))
  try {
    const store = createFeatureStore()
    for (const expected of [true, true, true, false]) {
      await store.load()
      assert.equal(store.has('tasks'), expected)
    }
  } finally { restore() }
})

test('卸载抛错也按逆序清完其余项且不重复清理', async () => {
  const { mountSequence } = await import('../src/client/features.js')
  const calls = []
  const close = mountSequence({}, ...[1, 2, 3].map(i => () => () => {
    calls.push(i)
    if (i === 2) throw new Error('cleanup')
  }))
  assert.throws(close, /cleanup/)
  assert.deepEqual(calls, [3, 2, 1])
  close()
  assert.equal(calls.length, 3)
})

test('等待前一个会话的预设时，后一个会话刚补齐的排除项也生效', async () => {
  const known = new Map()
  const candidates = ['a', 'b'].map(sessionId => ({ sessionId, event: 'completed' }))
  const batch = await admitUnknownPresets(candidates, configOf({ excludedPresets: ['skip'] }), {
    presetOf: id => known.get(id),
    refreshPresetOf: async () => { known.set('b', 'skip'); return 'standard' },
    onUnknownPreset: assert.fail,
  })
  assert.deepEqual(batch, [candidates[0]])
})
