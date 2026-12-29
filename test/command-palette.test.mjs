import { test } from 'node:test'
import assert from 'node:assert/strict'
import { paletteItems, paletteFilter, createPaletteController } from '../src/client/command-palette-model.js'
import { createWindow, loadClient } from './react-harness.mjs'

const sessions = [
  { id: 'a', displayTitle: '当前项目', cwd: '/work/a', origin: 'user' },
  { id: 'b', displayTitle: '已归档', origin: 'user' },
  { id: 'child', displayTitle: '子智能体', origin: 'subagent' },
  { id: 'side', displayTitle: '侧边对话', origin: 'side' },
]
const commands = [{ name: 'model', label: '模型' }, { name: 'compact' }, { name: 'push' }, { name: 'delete' }, { name: 'unreviewed-plugin-command' }]

test('目录包含全部当前命令与未归档普通会话，搜索也匹配英文命令', () => {
  const rows = paletteItems({ commands, sessions, archivedIds: new Set(['b']), actions: [{ id: 'sessions', label: '会话' }] })
  assert.deepEqual(rows.map(x => x.id), ['command:model', 'command:compact', 'command:push', 'command:delete', 'command:unreviewed-plugin-command', 'session:a', 'action:sessions'])
  assert.deepEqual(paletteFilter(rows, ' MODEL ', 'command').map(x => x.id), ['command:model'])
  assert.deepEqual(paletteFilter(rows, '当前', 'session').map(x => x.id), ['session:a'])
  assert.deepEqual(paletteFilter(rows, 'work/a', 'session').map(x => x.id), ['session:a'])
})

function harness() {
  let target = 'a', running = false, inputState = { draft: '', attachmentIds: [], occurrences: [], draftRev: 1, phase: 'plain' }
  const inserted = [], opened = [], calls = [], refused = []; let submissions = 0
  let load = async () => commands, focus = (_target, input) => { input.focus(); return true }
  const binding = { id: 'a' }
  const deps = {
    target: () => target === undefined ? undefined : { id: target, binding, running },
    entries: () => ({ sessions, archivedIds: new Set(['b']), actions: [] }),
    commands: (who, signal) => { calls.push(who.id); return load(who, signal) },
    input: () => ({ state: { getSnapshot: () => inputState }, actions: {
      submit: () => { submissions++ },
      setDraft: text => { inserted.push(text) },
      captureInsertion: () => ({ draftRev: inputState.draftRev }),
      insertText: (text, span) => { if (span.draftRev !== inputState.draftRev) return false; inserted.push(text); return true },
    }, focus: () => {} }),
    openSession: id => opened.push(id), openAction: () => {}, focusInput: (...args) => focus(...args), refused: (input, reason) => refused.push(reason),
  }
  return { controller: createPaletteController(deps), inserted, opened, calls, refused, submissions: () => submissions,
    focus: value => { focus = value }, target: value => { target = value }, running: value => { running = value }, state: value => { inputState = { ...inputState, ...value } }, load: value => { load = value } }
}

test('会话在选择期间开始运行时不插入命令', async () => {
  const h = harness(); await h.controller.open(); h.running(true); await h.controller.choose('command:compact')
  assert.deepEqual(h.inserted, []); assert.equal(h.controller.getSnapshot().notice, 'running')
})

test('选择命令只插入草稿，不执行；选择会话委托官方打开', async () => {
  const h = harness(); await h.controller.open()
  await h.controller.choose('command:model')
  assert.deepEqual(h.inserted, ['/model']); assert.equal(h.controller.getSnapshot().open, false)
  await h.controller.open(); await h.controller.choose('session:a'); assert.deepEqual(h.opened, ['a'])
})

test('文字、附件、引用或被占用的输入框均保留原内容', async () => {
  for (const patch of [{ draft: ' ' }, { attachmentIds: ['image-1'] }, { occurrences: [{}] }]) {
    const h = harness(); h.state(patch); await h.controller.open(); await h.controller.choose('command:model')
    assert.deepEqual(h.inserted, []); assert.equal(h.controller.getSnapshot().notice, 'draft')
  }
  const h = harness(); h.state({ phase: 'claimed' }); await h.controller.open(); await h.controller.choose('command:model')
  assert.deepEqual(h.inserted, []); assert.equal(h.controller.getSnapshot().notice, 'composerBusy')
})

test('恢复焦点期间会话开始运行或输入框状态变化时按原因拒绝', async () => {
  for (const [change, reason] of [[h => h.running(true), 'running'], [h => h.state({ phase: 'claimed' }), 'composerBusy'], [h => h.state({ draft: 'x' }), 'draft']]) {
    const h = harness(); await h.controller.open(); let resume
    h.focus(() => new Promise(resolve => { resume = resolve }))
    const selection = h.controller.choose('command:model'); await new Promise(resolve => setImmediate(resolve))
    change(h); resume(true); await selection
    assert.deepEqual(h.inserted, [])
    assert.deepEqual(h.refused, [reason])
  }
})

test('关闭后迟到的目录不会重开；当前会话变化后不能写入旧目标', async () => {
  const h = harness(); let finish; h.load(() => new Promise(resolve => { finish = resolve }))
  const pending = h.controller.open(); h.controller.close(); finish(commands); await pending
  assert.equal(h.controller.getSnapshot().open, false); assert.deepEqual(h.controller.getSnapshot().items, [])
  h.load(async () => commands); await h.controller.open(); h.target('other'); await h.controller.choose('command:model')
  assert.deepEqual(h.inserted, []); assert.equal(h.controller.getSnapshot().notice, 'target')
})

test('重新验证命令期间新增的草稿和撤回的命令都不能被覆盖', async () => {
  const h = harness(); await h.controller.open(); let finish
  h.load(() => new Promise(resolve => { finish = resolve })); const pending = h.controller.choose('command:model')
  h.state({ draft: '后来输入的文字', draftRev: 2 }); finish(commands); await pending
  assert.deepEqual(h.inserted, [])
  h.state({ draft: '' }); h.load(async () => []); await h.controller.choose('command:model')
  assert.deepEqual(h.inserted, []); assert.equal(h.controller.getSnapshot().notice, 'unavailable')
})

test('无当前保留会话不读取命令目录；目录失败时仍可打开会话', async () => {
  const h = harness(); h.target(undefined); await h.controller.open(); assert.deepEqual(h.calls, [])
  assert.ok(h.controller.getSnapshot().items.some(x => x.id === 'session:a'))
  h.target('a'); h.load(async () => { throw new Error('offline') }); await h.controller.open()
  assert.equal(h.controller.getSnapshot().error, true); await h.controller.choose('session:a'); assert.deepEqual(h.opened, ['a'])
})

test('冷会话仅被筛选，不为搜索触发目录加载', async () => {
  const h = harness(); await h.controller.open(); const before = h.calls.length
  const rows = paletteItems({ commands: [], sessions: Array.from({ length: 1000 }, (_, i) => ({ id: String(i), displayTitle: `project ${i}` })), actions: [] })
  assert.equal(paletteFilter(rows, 'project 99', 'session').length, 11)
  assert.equal(h.calls.length, before)
})

test('面板未打开或关闭后，列表变化不触发命令读取', async () => {
  const h = harness()
  for (let i = 0; i < 100; i++) h.controller.refresh()
  assert.deepEqual(h.calls, [])
  await h.controller.open(); h.controller.close()
  for (let i = 0; i < 100; i++) h.controller.refresh()
  assert.deepEqual(h.calls, ['a'])
})

test('弹窗关闭并恢复输入焦点前不写入，期间的新草稿保留', async () => {
  const h = harness(); await h.controller.open(); let resume
  h.focus(() => new Promise(resolve => { resume = resolve }))
  const selection = h.controller.choose('command:model'); await new Promise(resolve => setImmediate(resolve))
  try { assert.deepEqual(h.inserted, []); h.state({ draft: '期间写入' }) } finally { resume(true) }
  await selection; assert.deepEqual(h.inserted, [])
})

test('名单以外的命令只填草稿，用户确认前不执行', async () => {
  const h=harness(); await h.controller.open(); await h.controller.choose('command:unreviewed-plugin-command');
  assert.deepEqual(h.inserted,['/unreviewed-plugin-command']);assert.equal(h.submissions(),0);
})

test('侧边对话通过创建命令分支，普通右侧栏项目仍按页面打开', async () => {
  const target = { id: 'a', binding: {} }, calls = []
  const controller = createPaletteController({
    target: () => target, commands: async () => [],
    entries: () => ({ rightEntries: [
      { providerId: 'chat', id: 'new', kind: 'sidechat', label: '侧边对话', commandId: 'sidechat.new' },
      { providerId: 'native', id: 'open', kind: 'files', label: '文件' },
    ] }),
    shortcutInvocation: id => ({ run: () => calls.push(['invoke', id]) }),
    openRight: kind => calls.push(['open', kind]),
  })
  await controller.open()
  await controller.choose('right:chat:new')
  await controller.open()
  await controller.choose('right:native:open')
  assert.deepEqual(calls, [['invoke', 'sidechat.new'], ['open', 'files']])
})


test('命令面板：搜索区聚焦有边框，列表的选项在 listbox 里，分组标题不是标题元素且空状态按钮在外面', async t => {
  const { textOf } = await import('./react-harness.mjs')
  const items = paletteItems({
    commands: [{ name: 'model' }, { name: 'compact' }],
    sessions: [],
    actions: [{ id: 'session.new', label: '新建会话' }, { id: 'sidebar.left.toggle', label: '展开 / 收起左侧栏' }],
  })
  const snapshot = {
    open: true, kind: 'all', recording: false, captured: undefined, held: undefined, loading: false, error: false,
    notice: undefined, noticeDetail: undefined, hasSession: true, fixed: [], shortcuts: [], items,
  }
  const mountDialog = async (data) => {
    const window = createWindow()
    window.innerHeight = 800
    const client = loadClient(new URL('../lib/client.js', import.meta.url), { window })
    const { react } = client
    const controller = {
      getSnapshot: () => data, subscribe: () => () => {}, close: () => {}, setKind: () => {}, choose: async () => {},
      compose: () => {}, setRecording: () => {},
    }
    const app = { t: (key, params) => (params === undefined ? key : `${key} ${JSON.stringify(params)}`), ctx: { locale: { getSnapshot: () => ({ active: 'zh' }) } } }
    react.mount(react.React.createElement(client.get('PaletteDialog'), { controller, app }))
    t.after(() => react.unmount())
    await react.settle()
    return { client, react }
  }
  const inside = (node, ancestor) => {
    for (let at = node; at; at = at.parent) if (at === ancestor) return true
    return false
  }
  const { client, react } = await mountDialog(snapshot)
  const results = react.one(node => node.props.id === 'dwb-cmd-results')
  assert.equal(results.props.role, 'tabpanel')
  const listbox = react.one(node => node.props.role === 'listbox')
  assert.equal(listbox.parent, results)
  assert.equal(listbox.props.id, 'dwb-cmd-listbox')
  const input = react.one(node => node.props['aria-controls'] !== undefined, '搜索输入框')
  assert.equal(input.props['aria-controls'], listbox.props.id, '输入框指向内层 listbox')
  assert.notEqual(input.props['aria-controls'], results.props.id, '不再指向外层标签页面板')
  const tabs = react.one(node => node.type === 'ui.SegmentedTabs')
  assert.ok(tabs.props.items.every(item => item.panelId === 'dwb-cmd-results'), '标签页仍指向外层')
  assert.ok(react.all(node => node.props.role === 'group').every(node => node.parent === listbox), '分组在 listbox 里')
  assert.ok(react.all(node => node.props.role === 'option').every(node => inside(node, listbox)), '选项在 listbox 里')
  assert.equal(react.all(node => node.type === 'h3').length, 0, 'listbox 里不再嵌套标题元素')
  assert.ok(react.all(node => node.props.className === 'dwb-cmd-group-title').every(node => node.type === 'div'))
  const css = client.get('PALETTE_CSS')
  assert.doesNotMatch(css, /\.dwb-cmd-entry:focus-within/, '命令面板打开时不常亮外框')
  assert.match(css, /\.dwb-cmd-more:focus-visible[^}]*--dsw-focus-ring-color/)
  // 没有匹配：清除按钮在 listbox 外，不在选项列表里。
  const empty = await mountDialog({ ...snapshot, items: [] })
  const emptyListbox = empty.react.one(node => node.props.role === 'listbox')
  const clear = empty.react.one(node => node.type === 'ui.Button' && textOf(node) === 'palette.clear')
  assert.equal(inside(clear, emptyListbox), false, '清除搜索按钮不在 listbox 里')
})

test('命令面板：“显示全部”能用方向键选中，回车展开后选中项停在原位置', async t => {
  const window = createWindow()
  window.innerHeight = 720
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { window })
  const { react } = client
  const items = paletteItems({
    commands: Array.from({ length: 20 }, (_, i) => ({ name: 'test' + i })),
    actions: Array.from({ length: 20 }, (_, i) => ({ id: 'test' + i, label: 'test' + i })),
  })
  const snapshot = { open: true, kind: 'all', recording: false, loading: false, hasSession: true, fixed: [], shortcuts: [], items }
  const chosen = []
  const controller = {
    getSnapshot: () => snapshot, subscribe: () => () => {}, close: () => {}, setKind: () => {},
    choose: async id => { chosen.push(id) }, compose: () => {}, setRecording: () => {},
  }
  const app = { t: key => key, ctx: { locale: { getSnapshot: () => ({ active: 'zh' }) } } }
  react.mount(react.React.createElement(client.get('PaletteDialog'), { controller, app }))
  t.after(() => react.unmount())
  await react.settle()
  const input = () => react.one(node => node.props.role === 'combobox')
  const fire = async (node, handler, init) => { react.fire(node, handler, init); await react.settle() }
  await fire(input(), 'onChange', { target: { value: 'test' } })
  const options = () => react.all(node => node.props.role === 'option')
  const active = () => react.one(node => node.props.id === input().props['aria-activedescendant'])
  const more = () => react.all(node => node.props.className === 'dwb-cmd-more')
  const total = more().length
  assert.equal(total, 2)
  const before = options()
  const at = before.indexOf(more()[0])
  assert.ok(at > 0, '“显示全部”是选项之一')
  for (let i = 0; i < at; i++) await fire(input(), 'onKeyDown', { key: 'ArrowDown' })
  assert.equal(active(), more()[0])
  assert.equal(active().props['aria-selected'], true)
  const lastShown = before[at - 1].props['data-dwb-cmd-id']
  await fire(input(), 'onKeyDown', { key: 'Enter' })
  assert.equal(more().length, total - 1)
  assert.deepEqual(chosen, [])
  const ids = options().map(node => node.props['data-dwb-cmd-id'])
  assert.equal(ids.indexOf(active().props['data-dwb-cmd-id']), ids.indexOf(lastShown) + 1, '选中第一个新出现的结果')
  assert.match(client.get('PALETTE_CSS'), /\.dwb-cmd-more\[aria-selected="true"\]/)
})
