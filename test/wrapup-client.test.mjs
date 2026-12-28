/**
 * 本轮总结卡片的网页部分：在构建好的 lib/client.js 里挂这一轮末尾的本轮总结卡片，投影给状态，发消息和
 * 打开文件用替身。没有问题时列成果；有问题时待回答是重点，回答以后保留选项，直接发消息时仍收起。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseWrapUpState, wrapUpFold, wrapUpInit } from '../lib/wrapup-state.js'
import { createMemoryStorage, loadClient, textOf } from './react-harness.mjs'

const CLIENT = new URL('../lib/client.js', import.meta.url)

/** 词典替身：带参数时把参数接在键后面。 */
const t = (key, params) => (params === undefined ? key : `${key}:${Object.values(params).join(',')}`)

test('用语：本轮总结卡片标题和工具行使用同一个名称「本轮总结」', () => {
  const client = loadClient(CLIENT)
  for (const [dict, name] of [['WRAPUP_ZH', '本轮总结'], ['WRAPUP_EN', 'Turn summary']]) {
    assert.equal(client.get(dict)['wrap.summary'], name)
    assert.equal(client.get(dict)['wrap.toolRow'], name)
  }
})

/** 节点带不带某个类名。 */
const has = (node, name) => typeof node?.props?.className === 'string' && node.props.className.split(' ').includes(name)

/** 在一棵子树里找节点。 */
function findAll(root, predicate) {
  const found = []
  const walk = (node) => {
    if (node === null || node === undefined || typeof node === 'string') return
    if (predicate(node)) found.push(node)
    for (const child of node.children ?? []) walk(child)
  }
  walk(root)
  return found
}
const find = (root, predicate) => findAll(root, predicate)[0]

const card = {
  turn: 3,
  recap: '2.4.0 的发布材料都准备好了。',
  ask: '现在发布吗？',
  actions: [{ label: '现在发', detail: '合并后建正式版' }, { label: '只发预览版', detail: '正式版留到下周' }, { label: '先不发' }],
}
const live = entries => ({ entries, buttonsLive: true })

/**
 * 挂第 3 轮的本轮总结卡片。sent 记下发出去的消息，opened 记下请 DSH 打开的路径；prompt 和 open 可以换成
 * 慢的、会失败的替身。
 */
async function mount(t0, { state = live([card]), storage = createMemoryStorage(), prompt = async () => ({ ok: true }), open = async () => ({ ok: true }) } = {}) {
  const sent = []
  const opened = []
  const messages = []
  // HTTP 的工作台只有 getRandomValues，和 DSH 一样也应能发送。
  const client = loadClient(CLIENT, { globalThis: { localStorage: storage }, crypto: { getRandomValues: array => crypto.getRandomValues(array) } })
  const { react } = client
  const app = {
    t,
    ctx: {
      sessions: { binding: id => (id === 's1' ? { session: { prompt: async (content, mode, signal, requestId) => {
        sent.push({ text: content[0].text, mode })
        messages.push({ type: 'user/message', data: { source: { kind: 'user', rpcId: requestId }, content } })
        return prompt()
      } } } : undefined) },
      remote: { desktopFiles: { open: async request => { opened.push(request); return open(request) } } },
      shortcuts: { describeBinding: () => ({ keys: ['⌘', '↵'] }) },
    },
  }
  const view = next => react.React.createElement(client.get('WrapUpBox'), { app, turn: { turn: 3 }, sessionId: 's1', useProjection: () => next })
  react.mount(view(state))
  t0.after(() => react.unmount())
  await react.settle()
  const boxes = () => react.all(node => node.props?.['data-testid'] === 'dwb-wrapup-box')
  const box = () => react.one(node => node.props?.['data-testid'] === 'dwb-wrapup-box', '本轮总结卡片')
  const question = () => find(box(), node => node.props?.['data-testid'] === 'dwb-ch-question')
  const rows = () => react.all(node => has(node, 'dwb-ch-opt'))
  const opts = () => find(box(), node => has(node, 'dwb-ch-opts'))
  const rest = () => find(box(), node => has(node, 'dwb-ch-rest'))
  const more = () => find(box(), node => has(node, 'dwb-ch-more'))
  const close = () => find(box(), node => node.type === 'ui.Button' && has(node, 'dwb-wrapup-close'))
  const alerts = () => react.all(node => node.props?.role === 'alert')
  const results = () => react.all(node => has(node, 'dwb-wrapup-res'))
  const labelOf = row => textOf(find(row, node => has(node, 'dwb-ch-opt-label')))
  const endOf = (row) => {
    const first = find(row, node => has(node, 'dwb-ch-opt-end'))?.children.find(child => typeof child !== 'string')
    return first === undefined ? undefined : has(first, 'dwb-ch-spin') ? 'spin' : first.type
  }
  /** [文字, 状态, 强调, 停用, 勾选] */
  const shape = row => [labelOf(row), row.props['data-state'] ?? 'idle', row.props['data-emph'] !== undefined, row.props.disabled === true, row.props['data-checked'] !== undefined]
  const input = () => find(box(), node => node.type === 'input')
  const send = () => find(box(), node => node.props?.['aria-label'] === 'wrap.send')
  const type = async value => {
    react.fire(input(), 'onChange', { target: { value } })
    await react.settle()
  }
  return { client, react, app, view, sent, messages, input, send, type, opened, storage, boxes, box, question, rows, opts, rest, more, close, alerts, results, labelOf, endOf, shape }
}

test('待回答：整张卡片是重点，推荐项带强调并标出 ⌘↵；点推荐项发出去，发送中转圈，回答后选中的那项打勾，其他项变灰', async (t0) => {
  let release
  const prompt = () => new Promise(resolve => { release = resolve })
  const { react, sent, box, rows, opts, rest, more, close, view, endOf, shape, client } = await mount(t0, { prompt })
  assert.equal(box().props['data-focus'], '')
  assert.equal(box().props['aria-label'], 'wrap.summary')
  assert.deepEqual(rows().map(shape), [
    ['现在发', 'idle', true, false, false],
    ['只发预览版', 'idle', false, false, false],
    ['先不发', 'idle', false, false, false],
  ])
  assert.equal(endOf(rows()[0]), 'ui.ShortcutKeys')
  assert.notEqual(close(), undefined)
  assert.equal(client.get('nextStepOf')('s1'), 'wrap:3')

  react.fire(rows()[0], 'onClick')
  await react.settle()
  assert.deepEqual(sent, [{ text: '> 现在发布吗？\n\n现在发', mode: 'queue' }])
  assert.equal(box().props['data-focus'], '')
  assert.deepEqual(rows().map(shape), [
    ['现在发', 'idle', true, true, false],
    ['只发预览版', 'muted', false, true, false],
    ['先不发', 'muted', false, true, false],
  ])
  assert.equal(endOf(rows()[0]), 'spin')
  assert.equal(client.get('nextStepOf')('s1'), undefined, '发送中 ⌘↵ 不再执行')

  release({ ok: true })
  await react.settle()
  // 投影还没跟上：先按刚发出去的那一项显示。
  assert.deepEqual(opts().children.map(shape), [['现在发', 'chosen', false, true, false], ['只发预览版', 'muted', false, true, false], ['先不发', 'muted', false, true, false]])
  react.update(view({ entries: [{ ...card, answer: 0 }], buttonsLive: false }))
  await react.settle()
  assert.equal(box().props['data-focus'], undefined)
  assert.deepEqual(opts().children.map(shape), [['现在发', 'chosen', false, true, false], ['只发预览版', 'muted', false, true, false], ['先不发', 'muted', false, true, false]])
  assert.equal(endOf(opts().children[0]), 'ui.IconCheckOutlineRegular')
  assert.equal(rest(), undefined)
  assert.equal(more(), undefined)
  assert.equal(close(), undefined)
  assert.equal(client.get('nextStepOf')('s1'), undefined)
})

test('回答状态按会话记录来：往上翻旧轮次、刷新以后都保留选项和勾；另写回复就是没选', async (t0) => {
  const answered = await mount(t0, { state: { entries: [{ ...card, answer: 1 }], buttonsLive: false } })
  assert.equal(answered.box().props['data-focus'], undefined)
  assert.deepEqual(answered.opts().children.map(answered.shape), [['现在发', 'muted', false, true, false], ['只发预览版', 'chosen', false, true, false], ['先不发', 'muted', false, true, false]])
  assert.equal(answered.more(), undefined)
  assert.equal(answered.input(), undefined)

  for (const state of [{ entries: [{ ...card, answer: null }], buttonsLive: false }, { entries: [card], buttonsLive: false }]) {
    const none = await mount(t0, { state })
    assert.equal(none.input(), undefined)
    assert.equal(none.box().props['data-focus'], undefined)
    assert.equal(none.opts().children.length, 0)
    assert.equal(textOf(none.more()), 'choice.none:3')
    assert.equal(none.rest().props.hidden, true)
    none.react.fire(none.more(), 'onClick')
    await none.react.settle()
    assert.equal(none.rest().props.hidden, false)
    assert.deepEqual(none.rest().children.map(none.shape), [
      ['现在发', 'muted', false, true, false],
      ['只发预览版', 'muted', false, true, false],
      ['先不发', 'muted', false, true, false],
    ])
  }
})

test('发送失败：回到待回答，卡片里多一行原因和「重试」，重试重发上一次点的那一句', async (t0) => {
  let calls = 0
  const prompt = async () => { calls += 1; return calls === 1 ? { ok: false, error: { message: '会话正在运行' } } : { ok: true } }
  const { react, sent, box, rows, opts, alerts, shape } = await mount(t0, { prompt })
  react.fire(rows()[1], 'onClick')
  await react.settle()
  assert.equal(box().props['data-focus'], '')
  assert.deepEqual(rows().map(shape), [
    ['现在发', 'idle', true, false, false],
    ['只发预览版', 'idle', false, false, false],
    ['先不发', 'idle', false, false, false],
  ])
  assert.deepEqual(alerts().map(textOf), ['choice.sendFailed:会话正在运行choice.retry'])
  assert.deepEqual(sent, [{ text: '> 现在发布吗？\n\n只发预览版', mode: 'queue' }])
  react.fire(find(alerts()[0], node => has(node, 'dwb-ch-link')), 'onClick')
  await react.settle()
  assert.deepEqual(sent, [{ text: '> 现在发布吗？\n\n只发预览版', mode: 'queue' }, { text: '> 现在发布吗？\n\n只发预览版', mode: 'queue' }])
  assert.deepEqual(alerts(), [])
  assert.deepEqual(opts().children.map(shape).map(row => row[1]), ['muted', 'chosen', 'muted'])
})

test('关闭：记在这个浏览器里，变成没选；刷新以后照样', async (t0) => {
  const storage = createMemoryStorage()
  const first = await mount(t0, { storage })
  assert.notEqual(first.close(), undefined)
  assert.equal(first.close().props['aria-label'], 'wrap.close')
  first.react.fire(first.close(), 'onClick')
  await first.react.settle()
  assert.equal(first.box().props['data-focus'], undefined)
  assert.equal(first.close(), undefined)
  assert.equal(first.opts().children.length, 0)
  assert.equal(textOf(first.more()), 'choice.none:3')
  assert.deepEqual(JSON.parse(storage.getItem('dsh-workbench.wrapup.closed')), { s1: [3] })

  const again = await mount(t0, { storage })
  assert.equal(again.box().props['data-focus'], undefined)
  assert.equal(textOf(again.more()), 'choice.none:3')
})

test('成果：文件、文件夹整行能点（DSH 打开工作区路径的方式），网页是外部链接，其余不能点；图标按种类', async (t0) => {
  const results = [
    { kind: 'file', title: '报告终稿.docx', detail: '报告文件夹 · 24 页', location: '/tmp/报告终稿.docx' },
    { kind: 'folder', title: '分镜图', detail: '报告文件夹里 · 12 张', location: '/tmp/分镜图' },
    { kind: 'web', title: '预览', location: 'https://example.com/p' },
    { kind: 'branch', title: 'mcode-feat335', detail: '已推送' },
    { kind: 'passed', title: '独立评审', detail: '6 处数字补了出处' },
    { kind: 'note', title: '子代理中断的原因' },
  ]
  const { react, opened, box, results: resultRows } = await mount(t0, { state: live([{ turn: 3, recap: '都写完了。', results }]) })
  const rows = resultRows()
  assert.equal(box().props['data-focus'], undefined, '没有要问的：不填色')
  assert.equal(react.all(node => has(node, 'dwb-ch-opt')).length, 0)
  assert.deepEqual(rows.map(row => [row.type, row.props['data-open'] !== undefined]), [['button', true], ['button', true], ['a', true], ['div', false], ['div', false], ['div', false]])
  const iconOf = row => find(row, node => has(node, 'dwb-wrapup-res-ico')).children[0].type
  assert.deepEqual(rows.map(iconOf), ['ui.IconPaperclipOutlineRegular', 'ui.IconFolderOpenOutlineRegular', 'ui.IconGlobeOutlineRegular', 'ui.IconBranchOutlineRegular', 'ui.IconCheckCircleOutlineRegular', 'ui.IconInfoOutlineRegular'])
  assert.equal(textOf(find(rows[0], node => has(node, 'dwb-wrapup-res-title'))), '报告终稿.docx')
  assert.equal(textOf(find(rows[0], node => has(node, 'dwb-wrapup-res-detail'))), '报告文件夹 · 24 页')
  assert.equal(find(rows[0], node => node.type === 'ui.IconRightUpOutlineRegular') !== undefined, true)
  assert.equal(find(rows[3], node => node.type === 'ui.IconRightUpOutlineRegular'), undefined)
  assert.deepEqual([rows[2].props.href, rows[2].props.target, rows[2].props.rel], ['https://example.com/p', '_blank', 'noreferrer noopener'])
  react.fire(rows[0], 'onClick')
  await react.settle()
  react.fire(rows[1], 'onClick')
  await react.settle()
  assert.deepEqual(opened, [{ path: '/tmp/报告终稿.docx' }, { path: '/tmp/分镜图' }])
})

test('成果打不开：在卡片里写一行原因，再点一次重试', async (t0) => {
  let calls = 0
  const open = async () => { calls += 1; if (calls === 1) throw new Error('没有权限'); return { ok: true } }
  const { react, alerts, results } = await mount(t0, { state: live([{ turn: 3, recap: 'r', results: [{ kind: 'file', title: '报告', location: '/tmp/报告.docx' }] }]), open })
  const rows = results()
  react.fire(rows[0], 'onClick')
  await react.settle()
  assert.deepEqual(alerts().map(textOf), ['wrap.openFailed:没有权限'])
  react.fire(rows[0], 'onClick')
  await react.settle()
  assert.deepEqual(alerts(), [])
})

test('成果和问题同时给：成果排在问题上面；只有总结时照旧只有总结', async (t0) => {
  const both = await mount(t0, { state: live([{ ...card, results: [{ kind: 'passed', title: '独立评审' }] }]) })
  assert.deepEqual(both.box().children.map(node => node.props.className), ['dwb-ch-head', 'dwb-ch-body'])
  const kinds = both.box().children[1].children.map(node => node.props.className)
  assert.ok(kinds.indexOf('dwb-wrapup-results') >= 0 && kinds.indexOf('dwb-wrapup-results') < kinds.indexOf('dwb-ch-q'), kinds.join(' | '))
  assert.equal(both.box().props['data-focus'], '')

  const plain = await mount(t0, { state: live([{ turn: 3, recap: '查过了，两台的插件版本一致。' }]) })
  assert.equal(textOf(find(plain.box(), node => has(node, 'dwb-ch-title'))), 'wrap.summary', '没有问题时标题是「本轮总结」')
  assert.equal(textOf(find(plain.box(), node => has(node, 'dwb-ch-desc'))), '查过了，两台的插件版本一致。')
  assert.equal(plain.box().children.length, 1)
  assert.equal(plain.box().props['data-focus'], undefined)
  assert.equal(plain.close(), undefined)

  const none = await mount(t0, { state: { entries: [], buttonsLive: false } })
  assert.deepEqual(none.boxes(), [])
  const missing = await mount(t0, { state: null })
  assert.deepEqual(missing.boxes(), [])
})

test('失败后投影已过期，旧重试回调也无法排队', async t0 => {
  const { react, rows, alerts, view, sent } = await mount(t0, { prompt: async () => ({ ok: false, error: { message: 'offline' } }) })
  react.fire(rows()[1], 'onClick')
  await react.settle()
  const retry = find(alerts()[0], n => has(n, 'dwb-ch-link')).props.onClick
  react.update(view({ entries: [{ ...card, answer: null }], buttonsLive: false }))
  await react.settle()
  retry()
  await react.settle()
  assert.equal(sent.length, 1)
  assert.deepEqual(alerts(), [])
})

for (const phase of ['失败后替换', '晚到失败', '晚到成功', '同文案新调用']) {
  test('本轮总结卡片同轮替换隔离发送和重试 ' + phase, async t0 => {
    const pending = Promise.withResolvers()
    const { react, view, sent, rows, alerts } = await mount(t0, {
      state: live([{ ...card, callId: 'first' }]), prompt: () => pending.promise,
    })
    react.fire(rows()[1], 'onClick')
    await react.settle()
    const failed = { ok: false, error: { message: 'offline' } }
    if (phase === '失败后替换' || phase === '同文案新调用') {
      pending.resolve(failed)
      await react.settle()
      assert.equal(alerts().length, 1)
    }
    const actions = phase === '同文案新调用' ? card.actions : [{ label: '新的 A' }, { label: '新的 B' }]
    react.update(view(live([{ ...card, actions, callId: 'second' }])))
    await react.settle()
    pending.resolve(phase === '晚到成功' ? { ok: true } : failed)
    await react.settle()
    for (const alert of alerts()) react.fire(find(alert, n => has(n, 'dwb-ch-link')), 'onClick')
    await react.settle()
    assert.equal(sent.length, 1)
    assert.deepEqual(alerts(), [])
    assert.equal(rows()[0].props.disabled, false)
    react.fire(rows()[0], 'onClick')
    await react.settle()
    assert.equal(sent.at(-1).text, '> 现在发布吗？\n\n' + actions[0].label)
  })
}

/** 按 DSH 的顺序重放新一轮开始和实际发出的消息，再经过存档读取。 */
function replay(entry, message) {
  const call = { type: 'tool/call', data: { name: 'wrap_up', turn: entry.turn, callId: entry.callId, arguments: JSON.stringify(entry) } }
  const log = [call, { type: 'turn/start', data: { turn: entry.turn + 1 } }, message]
  const state = JSON.parse(JSON.stringify(log)).reduce(wrapUpFold, wrapUpInit())
  return parseWrapUpState(JSON.parse(JSON.stringify(state)))
}

test('其他答案：空白、数字、组字回车都不提交；回车引用完整问题，和选项共用发送锁', async t0 => {
  const pending = Promise.withResolvers()
  const entry = { ...card, callId: 'c3', ask: '文档也准备好了。\r\n现在发布吗？' }
  const { react, sent, messages, input, send, type, rows, client, view, shape, endOf } = await mount(t0, {
    state: live([entry]), prompt: () => pending.promise,
  })
  assert.equal(client.get('WRAPUP_ZH')[input().props.placeholder], '输入其他答案')
  assert.ok(client.get('WRAPUP_EN')[input().props.placeholder])
  assert.ok(client.get('WRAPUP_ZH')[send().props['aria-label']])
  assert.ok(client.get('WRAPUP_EN')[send().props['aria-label']])
  const key = init => react.fire(input(), 'onKeyDown', { key: 'Enter', ...init })
  await type('   ')
  key()
  assert.equal(send().props.disabled, true)
  await type('  12 点后再发  ')
  assert.equal(key({ key: '1' }).defaultPrevented, false)
  key({ nativeEvent: { isComposing: true } })
  key({ keyCode: 229 })
  react.fire(input(), 'onCompositionStart')
  key()
  react.fire(input(), 'onCompositionEnd')
  assert.deepEqual(sent, [])
  const again = send().props.onClick
  const click = rows()[0].props.onClick
  assert.equal(key().defaultPrevented, true)
  again()
  click()
  await react.settle()
  assert.deepEqual(sent, [{ text: '> 文档也准备好了。\n> 现在发布吗？\n\n12 点后再发', mode: 'queue' }])
  assert.equal(send().props.disabled, true)
  assert.ok(rows().every(row => row.props.disabled))
  assert.equal(client.get('nextStepOf')('s1'), undefined)
  pending.resolve({ ok: true })
  await react.settle()
  const checkAnswer = () => {
    assert.equal(input(), undefined)
    assert.deepEqual(rows().map(shape), [
      ['现在发', 'muted', false, true, false],
      ['只发预览版', 'muted', false, true, false],
      ['先不发', 'muted', false, true, false],
      ['12 点后再发', 'chosen', false, true, false],
    ])
    assert.equal(endOf(rows().at(-1)), 'ui.IconCheckOutlineRegular')
  }
  checkAnswer()
  react.update(view(replay(entry, messages[0])))
  await react.settle()
  checkAnswer()
})

test('自己填和点选项即使发出完全相同的引用和正文，重放后仍能区分；普通输入框不能冒充两者', async t0 => {
  const entry = { ...card, callId: 'c3' }
  for (const other of [true, false]) {
    const { react, sent, messages, type, send, rows, view, more, input } = await mount(t0, { state: live([entry]) })
    if (other) {
      await type('只发预览版')
      react.fire(send(), 'onClick')
    } else react.fire(rows()[1], 'onClick')
    await react.settle()
    assert.deepEqual(sent, [{ text: '> 现在发布吗？\n\n只发预览版', mode: 'queue' }])
    const message = messages[0]
    react.update(view(replay(entry, message)))
    await react.settle()
    assert.equal(rows().findIndex(row => row.props['aria-checked']), other ? 3 : 1)
    assert.equal(input(), undefined)
    for (const text of ['只发预览版', sent[0].text, '先看一遍']) {
      const ordinary = { type: 'user/message', data: { source: { kind: 'user', rpcId: 'ordinary' }, content: [{ type: 'text', text }] } }
      react.update(view(replay(entry, ordinary)))
      await react.settle()
      assert.equal(textOf(more()), 'choice.none:3')
      assert.equal(input(), undefined)
    }
    assert.equal(replay({ ...entry, ask: '改了问题？' }, message).entries[0].answer, null)
    assert.equal(replay({ ...entry, callId: 'replacement' }, message).entries[0].answer, null)
  }
})

test('发送失败后保留其他答案，重试仍只发一次；关闭、换题、没有选项时不留输入框或旧草稿', async t0 => {
  let fail = true
  const { react, sent, input, type, send, alerts, view, close } = await mount(t0, { prompt: async () => ({ ok: !fail }) })
  await type('再等等')
  react.fire(send(), 'onClick')
  await react.settle()
  assert.equal(input().props.value, '再等等')
  fail = false
  react.fire(find(alerts()[0], node => has(node, 'dwb-ch-link')), 'onClick')
  await react.settle()
  assert.deepEqual(sent.map(item => item.text), ['> 现在发布吗？\n\n再等等', '> 现在发布吗？\n\n再等等'])
  assert.equal(input(), undefined)
  react.update(view(live([{ ...card, callId: 'next' }])))
  await react.settle()
  assert.equal(input().props.value, '')
  react.fire(close(), 'onClick')
  await react.settle()
  assert.equal(input(), undefined)
  const plain = await mount(t0, { state: live([{ turn: 3, recap: '总结', ask: '问题' }]) })
  assert.equal(plain.input(), undefined)
})
