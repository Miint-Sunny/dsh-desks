/**
 * 选择卡片模块的网页部分（feat#335）：在构建好的 lib/client.js 里单独挂 ChoiceQuestion（不装收尾框），
 * 核选项行的几种状态、「其余 N 项」收起、多选方框、⌘↵ 推荐项的登记，以及这一份样式。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadClient, textOf } from './react-harness.mjs'

const CLIENT = new URL('../lib/client.js', import.meta.url)

/** 词典替身：带参数时把参数接在键后面。 */
const t = (key, params) => (params === undefined ? key : `${key}:${Object.values(params).join(',')}`)

const options = [
  { label: 'Word（.docx）', detail: '评审要在上面批注' },
  { label: 'PDF', detail: '只读，排版固定' },
  { label: '两种都要' },
]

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

/** 挂一个问题；answers 记下交上来的选择，view(patch) 换属性。 */
async function mount(t0, props = {}) {
  const answers = []
  const client = loadClient(CLIENT)
  const { react } = client
  const app = { t, ctx: { shortcuts: { describeBinding: () => ({ keys: ['⌘', '↵'] }) } } }
  const view = patch => react.React.createElement(client.get('ChoiceQuestion'), {
    app, sessionId: 's1', stepKey: 'q:1', stepKind: 'card', ask: '报告用哪种格式交？', options,
    onAnswer: value => { answers.push(value) }, ...props, ...patch,
  })
  react.mount(view({}))
  t0.after(() => react.unmount())
  await react.settle()
  const question = () => react.one(node => node.props?.['data-testid'] === 'dwb-ch-question', '问题')
  const rows = () => react.all(node => has(node, 'dwb-ch-opt'))
  const opts = () => find(question(), node => has(node, 'dwb-ch-opts'))
  const rest = () => find(question(), node => has(node, 'dwb-ch-rest'))
  const more = () => find(question(), node => has(node, 'dwb-ch-more'))
  const submit = () => find(question(), node => node.type === 'ui.Button' && has(node, 'dwb-ch-submit'))
  const labelOf = row => textOf(find(row, node => has(node, 'dwb-ch-opt-label')))
  /** 行尾是什么：转圈、某个 DSH 组件（图标或键位），或者没有。 */
  const endOf = (row) => {
    const first = find(row, node => has(node, 'dwb-ch-opt-end'))?.children.find(child => typeof child !== 'string')
    return first === undefined ? undefined : has(first, 'dwb-ch-spin') ? 'spin' : first.type
  }
  /** [文字, 状态, 强调, 停用, 勾选] */
  const shape = row => [labelOf(row), row.props['data-state'] ?? 'idle', row.props['data-emph'] !== undefined, row.props.disabled === true, row.props['data-checked'] !== undefined]
  return { client, react, answers, view, question, rows, opts, rest, more, submit, labelOf, endOf, shape }
}

test('单选待回答：第一行是推荐项并标出 ⌘↵，点哪行交哪行的下标和文字；⌘↵ 交第一行', async (t0) => {
  const { react, answers, rows, client, endOf, shape } = await mount(t0)
  assert.deepEqual(rows().map(shape), [
    ['Word（.docx）', 'idle', true, false, false],
    ['PDF', 'idle', false, false, false],
    ['两种都要', 'idle', false, false, false],
  ])
  assert.equal(endOf(rows()[0]), 'ui.ShortcutKeys')
  assert.equal(endOf(rows()[1]), undefined)
  assert.deepEqual(rows().map(row => [row.props.role, row.props['aria-checked']]), [['radio', false], ['radio', false], ['radio', false]])
  assert.equal(client.get('nextStepOf')('s1'), 'q:1')
  react.fire(rows()[1], 'onClick')
  await react.settle()
  assert.deepEqual(answers, [{ indexes: [1], labels: ['PDF'] }])
  assert.equal(client.get('runNextStep')('s1'), true)
  assert.deepEqual(answers[1], { indexes: [0], labels: ['Word（.docx）'] })
})

test('多选：没有推荐项；点行勾上方框，「提交」交出勾中的几项；没勾时不能提交、⌘↵ 不登记', async (t0) => {
  const { react, answers, rows, submit, client, shape } = await mount(t0, { multi: true })
  assert.deepEqual(rows().map(shape), [
    ['Word（.docx）', 'idle', false, false, false],
    ['PDF', 'idle', false, false, false],
    ['两种都要', 'idle', false, false, false],
  ])
  assert.deepEqual(rows().map(row => [row.props.role, row.props['aria-checked']]), [['checkbox', false], ['checkbox', false], ['checkbox', false]])
  assert.equal(submit().props.disabled, true)
  assert.equal(client.get('nextStepOf')('s1'), undefined)
  react.fire(rows()[2], 'onClick')
  await react.settle()
  react.fire(rows()[0], 'onClick')
  await react.settle()
  assert.deepEqual(rows().map(row => [row.props['data-checked'] !== undefined, row.props['aria-checked']]), [[true, true], [false, false], [true, true]])
  assert.equal(find(rows()[0], node => has(node, 'dwb-ch-box') && find(node, child => child.type === 'ui.IconCheckOutlineRegular') !== undefined) !== undefined, true)
  assert.equal(submit().props.disabled, false)
  assert.equal(client.get('nextStepOf')('s1'), 'q:1')
  react.fire(rows()[2], 'onClick')
  await react.settle()
  assert.deepEqual(rows().map(row => row.props['data-checked'] !== undefined), [true, false, false])
  react.fire(submit(), 'onClick')
  await react.settle()
  assert.deepEqual(answers, [{ indexes: [0], labels: ['Word（.docx）'] }])
  react.fire(rows()[2], 'onClick')
  await react.settle()
  assert.equal(client.get('runNextStep')('s1'), true)
  assert.deepEqual(answers[1], { indexes: [0, 2], labels: ['Word（.docx）', '两种都要'] })
})

test('不登记 ⌘↵（offer: false）：行照样能点，只是不登记推荐项、推荐项上也不标键位', async (t0) => {
  const { react, answers, rows, client, endOf } = await mount(t0, { offer: false })
  assert.equal(client.get('nextStepOf')('s1'), undefined)
  assert.equal(endOf(rows()[0]), undefined)
  assert.deepEqual(rows().map(row => row.props.disabled), [false, false, false])
  react.fire(rows()[1], 'onClick')
  await react.settle()
  assert.deepEqual(answers, [{ indexes: [1], labels: ['PDF'] }])
  assert.equal(client.get('runNextStep')('s1'), false)
})

test('回答以后：只留选中的那项和勾，其余收在「其余 N 项」后面，点开是灰的，再点收起', async (t0) => {
  const { react, opts, rest, more, view, endOf, shape, question, client } = await mount(t0)
  react.update(view({ answer: 0 }))
  await react.settle()
  assert.equal(question().props['data-done'], '')
  assert.deepEqual(opts().children.map(shape), [['Word（.docx）', 'chosen', false, true, false]])
  assert.deepEqual(rest().children.map(shape), [['PDF', 'muted', false, true, false], ['两种都要', 'muted', false, true, false]])
  assert.equal(endOf(opts().children[0]), 'ui.IconCheckOutlineRegular')
  assert.equal(rest().props.hidden, true)
  assert.equal(textOf(more()), 'choice.more:2')
  assert.equal(more().props['aria-expanded'], false)
  assert.equal(find(more(), node => node.type === 'ui.IconChevronRightOutlineRegular') !== undefined, true)
  react.fire(more(), 'onClick')
  await react.settle()
  assert.equal(rest().props.hidden, false)
  assert.equal(more().props['aria-expanded'], true)
  assert.equal(find(more(), node => node.type === 'ui.IconChevronDownOutlineRegular') !== undefined, true)
  react.fire(more(), 'onClick')
  await react.settle()
  assert.equal(rest().props.hidden, true)
  assert.equal(find(more(), node => node.type === 'ui.IconChevronRightOutlineRegular') !== undefined, true)
  assert.equal(client.get('nextStepOf')('s1'), undefined)
})

test('没选（另写了回复、点了关闭、或者卡片已经不活动了）：只留一行「N 个选项，没有选」，点开是全部灰掉的选项', async (t0) => {
  for (const patch of [{ answer: null }, { live: false }, { answer: [] }]) {
    const { react, opts, rest, more, view, shape } = await mount(t0)
    react.update(view(patch))
    await react.settle()
    assert.equal(opts().children.length, 0)
    assert.deepEqual(rest().children.map(shape), [
      ['Word（.docx）', 'muted', false, true, false],
      ['PDF', 'muted', false, true, false],
      ['两种都要', 'muted', false, true, false],
    ])
    assert.equal(textOf(more()), 'choice.none:3')
    assert.equal(rest().props.hidden, true)
    react.fire(more(), 'onClick')
    await react.settle()
    assert.equal(rest().props.hidden, false)
  }
})

test('发送中：选中的那行转圈，其余变灰，都不能再点，也不收起', async (t0) => {
  const { react, opts, more, view, shape, endOf } = await mount(t0)
  react.update(view({ sending: 1 }))
  await react.settle()
  assert.deepEqual(opts().children.map(shape), [
    ['Word（.docx）', 'muted', false, true, false],
    ['PDF', 'idle', true, true, false],
    ['两种都要', 'muted', false, true, false],
  ])
  assert.equal(endOf(opts().children[1]), 'spin')
  assert.equal(endOf(opts().children[0]), undefined)
  assert.equal(more(), undefined)
})

test('多选回答以后：选中的几项都留着（方框打勾），其余收起；发送中「提交」停用', async (t0) => {
  const { react, opts, rest, more, submit, view, shape, endOf } = await mount(t0, { multi: true })
  react.update(view({ sending: [0, 2] }))
  await react.settle()
  assert.deepEqual(opts().children.map(shape), [
    ['Word（.docx）', 'idle', false, true, true],
    ['PDF', 'idle', false, true, false],
    ['两种都要', 'idle', false, true, true],
  ])
  assert.equal(submit().props.disabled, true)
  assert.equal(rest(), undefined)
  react.update(view({ answer: [0, 2] }))
  await react.settle()
  assert.deepEqual(opts().children.map(shape), [['Word（.docx）', 'chosen', false, true, true], ['两种都要', 'chosen', false, true, true]])
  assert.deepEqual(rest().children.map(shape), [['PDF', 'muted', false, true, false]])
  assert.equal(endOf(opts().children[0]), undefined)
  assert.equal(find(opts().children[0], node => node.type === 'ui.IconCheckOutlineRegular') !== undefined, true)
  assert.equal(textOf(more()), 'choice.more:1')
  assert.equal(submit(), undefined)
})

test('题目的短标题和宿主给的键位提示', async (t0) => {
  const { rows, question, endOf } = await mount(t0, { tag: '格式', hints: [undefined, ['Esc']] })
  assert.equal(textOf(find(question(), node => has(node, 'dwb-ch-tag'))), '格式')
  assert.equal(textOf(find(question(), node => has(node, 'dwb-ch-ask'))), '报告用哪种格式交？')
  assert.equal(endOf(rows()[0]), 'ui.ShortcutKeys')
  assert.equal(endOf(rows()[1]), 'ui.ShortcutKeys')
  assert.equal(find(rows()[1], node => node.type === 'ui.ShortcutKeys').props.keys[0], 'Esc')
})

test('没有题目时不画题目标题行，选项组用宿主给的名字；有题目时名字就是题目', async (t0) => {
  const titled = await mount(t0)
  assert.equal(textOf(find(titled.question(), node => has(node, 'dwb-ch-ask'))), '报告用哪种格式交？')
  assert.equal(titled.opts().props['aria-label'], '报告用哪种格式交？')
  const bare = await mount(t0, { ask: undefined, label: '整理发布说明' })
  assert.equal(find(bare.question(), node => has(node, 'dwb-ch-ask')), undefined)
  assert.equal(bare.opts().props['aria-label'], '整理发布说明')
  assert.deepEqual(bare.rows().map(row => row.props.disabled), [false, false, false])
})

test('宿主不让点：待回答的行停用，⌘↵ 不登记；恢复以后照常', async (t0) => {
  const { react, rows, view, client } = await mount(t0, { disabled: true })
  assert.deepEqual(rows().map(row => row.props.disabled), [true, true, true])
  assert.equal(client.get('nextStepOf')('s1'), undefined)
  react.update(view({ disabled: false }))
  await react.settle()
  assert.deepEqual(rows().map(row => row.props.disabled), [false, false, false])
  assert.equal(client.get('nextStepOf')('s1'), 'q:1')
})

test('卡片外壳：宿主给的其余属性原样带上；失败一行可以写宿主自己的话', async (t0) => {
  const client = loadClient(CLIENT)
  const { react } = client
  const retried = []
  const app = { t }
  react.mount(react.React.createElement(client.get('ChoiceCard'), { focus: true, label: '新会话', className: 'dwb-scard', testId: 'card', 'data-state': 'pending' },
    react.React.createElement(client.get('ChoiceFailure'), { app, reason: '会话正在运行', text: '操作未完成：消息没有发出。', onRetry: () => { retried.push(1) } })))
  t0.after(() => react.unmount())
  await react.settle()
  const card = react.one(node => node.props?.['data-testid'] === 'card')
  assert.equal(card.props.className, 'dwb-ch-card dwb-scard')
  assert.equal(card.props['data-state'], 'pending')
  const line = find(card, node => has(node, 'dwb-ch-line'))
  assert.equal(textOf(line), '操作未完成：消息没有发出。choice.retry')
  react.fire(find(line, node => has(node, 'dwb-ch-link')), 'onClick')
  assert.deepEqual(retried, [1])
})

test('卡片外壳：待回答时是重点，回答以后不是；失败一行写原因和「重试」', async (t0) => {
  const client = loadClient(CLIENT)
  const { react } = client
  const retried = []
  const app = { t }
  const view = focus => react.React.createElement(client.get('ChoiceCard'), { focus, label: '提问', testId: 'card' },
    react.React.createElement(client.get('ChoiceFailure'), { app, reason: '会话正在运行', onRetry: () => { retried.push(1) } }))
  react.mount(view(true))
  t0.after(() => react.unmount())
  await react.settle()
  const card = react.one(node => node.props?.['data-testid'] === 'card')
  assert.equal(card.type, 'section')
  assert.equal(card.props.className, 'dwb-ch-card')
  assert.equal(card.props['data-focus'], '')
  assert.equal(card.props['aria-label'], '提问')
  const line = find(card, node => has(node, 'dwb-ch-line'))
  assert.equal(line.props.role, 'alert')
  assert.equal(line.props['data-tone'], 'error')
  assert.equal(textOf(line), 'choice.sendFailed:会话正在运行choice.retry')
  react.fire(find(line, node => has(node, 'dwb-ch-link')), 'onClick')
  assert.deepEqual(retried, [1])
  react.update(view(false))
  await react.settle()
  assert.equal(card.props['data-focus'], undefined)
})

test('一组问题共用一个「提交」（submit: false）：不画自己的「提交」、不登记 ⌘↵；勾选由宿主管（picked + onPick）', async (t0) => {
  const picks = []
  const { react, answers, rows, submit, client, view } = await mount(t0, { multi: true, submit: false, picked: [0], onPick: index => picks.push(index) })
  assert.equal(submit(), undefined)
  assert.equal(client.get('nextStepOf')('s1'), undefined)
  assert.deepEqual(rows().map(row => [row.props['data-checked'] !== undefined, row.props['aria-checked']]), [[true, true], [false, false], [false, false]])
  react.fire(rows()[1], 'onClick')
  await react.settle()
  assert.deepEqual(picks, [1], '点了只把下标交给宿主')
  assert.deepEqual(answers, [])
  assert.deepEqual(rows().map(row => row.props['data-checked'] !== undefined), [true, false, false], '勾选跟着宿主给的 picked 走')
  react.update(view({ picked: [1, 2] }))
  await react.settle()
  assert.deepEqual(rows().map(row => row.props['data-checked'] !== undefined), [false, true, true])
  assert.equal(submit(), undefined)
  assert.equal(client.get('runNextStep')('s1'), false)
})

test('单选先选后交（picked + onPick）：选中的那行是 picked 并报读屏已选，没有推荐项；点了只交下标', async (t0) => {
  const picks = []
  const { react, answers, rows, client, shape } = await mount(t0, { submit: false, picked: [1], onPick: index => picks.push(index) })
  assert.deepEqual(rows().map(shape), [
    ['Word（.docx）', 'idle', false, false, false],
    ['PDF', 'picked', false, false, false],
    ['两种都要', 'idle', false, false, false],
  ])
  assert.deepEqual(rows().map(row => [row.props.role, row.props['aria-checked']]), [['radio', false], ['radio', true], ['radio', false]])
  assert.equal(client.get('nextStepOf')('s1'), undefined)
  react.fire(rows()[2], 'onClick')
  await react.settle()
  assert.deepEqual(picks, [2])
  assert.deepEqual(answers, [])
})

test('一组问题最后的「提交」（ChoiceSubmit）：没选时停用、不标键位；能交时标 ⌘↵，点了交回；发送中转圈', async (t0) => {
  const client = loadClient(CLIENT)
  const { react } = client
  const app = { t, ctx: { shortcuts: { describeBinding: () => ({ keys: ['⌘', '↵'] }) } } }
  const clicked = []
  const view = patch => react.React.createElement(client.get('ChoiceSubmit'), { app, onSubmit: () => clicked.push(1), ...patch })
  const submit = () => react.one(node => has(node, 'dwb-ch-submit'), '提交')
  const tail = () => submit().children.at(-1)
  react.mount(view({ disabled: true }))
  t0.after(() => react.unmount())
  await react.settle()
  assert.equal(submit().type, 'ui.Button')
  assert.equal(submit().props.variant, 'primary')
  assert.equal(submit().props.disabled, true)
  assert.equal(textOf(submit().children[0]), 'choice.submit')
  assert.equal(submit().children.length, 1, '停用时不画键位也不转圈')
  react.update(view({ keys: true }))
  await react.settle()
  assert.equal(tail().type, 'ui.ShortcutKeys')
  assert.equal(tail().props.className, 'dwb-ch-keys')
  react.fire(submit(), 'onClick')
  assert.deepEqual(clicked, [1])
  react.update(view({ sending: true }))
  await react.settle()
  assert.equal(has(tail(), 'dwb-ch-spin'), true)
  assert.equal(find(tail(), node => node.type === 'ui.IconLoadingOutlineRegular') !== undefined, true)
})

test('题目下面附加的一行（note）：宿主给的内容原样画在问题最后；不给就不画', async (t0) => {
  const { question } = await mount(t0, { note: '回答：都用 PDF' })
  const note = find(question(), node => has(node, 'dwb-ch-note'))
  assert.equal(note.type, 'p')
  assert.equal(textOf(note), '回答：都用 PDF')
  assert.equal(question().children.at(-1), note)
  const bare = await mount(t0)
  assert.equal(find(bare.question(), node => has(node, 'dwb-ch-note')), undefined)
})

test('卡片外壳：rootRef 拿到卡片的元素', async (t0) => {
  const client = loadClient(CLIENT)
  const { react } = client
  const rootRef = { current: null }
  react.mount(react.React.createElement(client.get('ChoiceCard'), { rootRef, label: '提问' }))
  t0.after(() => react.unmount())
  await react.settle()
  const card = react.one(node => node.type === 'section')
  assert.equal(card.props.ref, rootRef)
  assert.equal(rootRef.current, card)
})

test('样式：各宿主挂的是同一份，撤掉最后一个才移除；外壳照 DSH 的文件卡，待回答只加深描边', () => {
  const appended = []
  const document = {
    createElement: tag => ({ tagName: tag, dataset: {}, textContent: '', removed: false, remove() { this.removed = true } }),
    head: { appendChild: node => { appended.push(node) } },
  }
  const client = loadClient(CLIENT, { document })
  const mountStyle = client.get('mountChoiceStyle')
  const first = mountStyle()
  const second = mountStyle()
  assert.equal(appended.length, 1)
  assert.equal(appended[0].dataset.plugin, 'dsh-workbench-choice')
  const css = appended[0].textContent
  assert.match(css, /\.dwb-ch-card\{[^}]*border:\.5px solid var\(--dsw-alias-border-l1\)[^}]*border-radius:var\(--dsw-radius-lg\)[^}]*background:var\(--dsw-alias-card-fill\)/)
  assert.match(css, /\.dwb-ch-card\[data-focus\]\{border-color:var\(--dsw-alias-border-l4\)\}/)
  assert.match(css, /\.dwb-ch-tile\{[^}]*width:40px;height:40px[^}]*border-radius:10px;background:var\(--dsw-alias-card-tile-fill\)/)
  assert.match(css, /--dsw-alias-interactive-bg-hover/)
  assert.match(css, /--dsw-alias-label-caption/)
  // 422 像素下原因很长时「重试」不折行：原因文字照常换行，按钮保持一行。
  assert.match(css, /\.dwb-ch-line \.dwb-ch-link\{[^}]*white-space:\s*nowrap/)
  assert.match(css, /\.dwb-ch-line \.dwb-ch-link\{[^}]*flex:\s*none/)
  first()
  assert.equal(appended[0].removed, false)
  second()
  assert.equal(appended[0].removed, true)
})

test('卡片外壳给了图标就画顶上一行：图标底框、标题、说明和右边的控件；没给就不画', async (t0) => {
  const client = loadClient(CLIENT)
  const { react } = client
  const { createElement } = react.React
  const view = props => createElement(client.get('ChoiceCard'), { label: '提问', testId: 'card', ...props }, createElement('p', { className: 'body' }, '正文'))
  react.mount(view({ icon: 'IconQuestionOutlineRegular', title: '先做哪一项？', desc: createElement(client.get('ChoiceDesc'), { app: { t }, text: '背景' }), trailing: createElement('button', { className: 'right' }, '关闭') }))
  t0.after(() => react.unmount())
  await react.settle()
  const card = react.one(node => node.props?.['data-testid'] === 'card')
  assert.deepEqual(card.children.map(node => node.props.className), ['dwb-ch-head', 'body'])
  assert.equal(textOf(find(card, node => has(node, 'dwb-ch-title'))), '先做哪一项？')
  assert.equal(textOf(find(card, node => has(node, 'dwb-ch-desc'))), '背景')
  assert.equal(textOf(find(card, node => has(node, 'right'))), '关闭')
  react.update(view({}))
  await react.settle()
  assert.deepEqual(react.one(node => node.props?.['data-testid'] === 'card').children.map(node => node.props.className), ['body'])
})

test('一排按钮（layout: buttons）：附加控件紧跟第一个按钮，不报读屏的单选；回答以后还是一行一项', async (t0) => {
  const client = loadClient(CLIENT)
  const { react } = client
  const { createElement } = react.React
  const view = answer => createElement(client.get('ChoiceQuestion'), {
    app: { t, ctx: {} }, sessionId: 's1', stepKey: 'k', label: '新会话', layout: 'buttons', options: ['新建会话', '在当前会话处理'], answer,
    afterFirst: createElement('button', { key: 'more', className: 'extra' }, '选项'), onAnswer() {},
  })
  react.mount(view(undefined))
  t0.after(() => react.unmount())
  await react.settle()
  const group = () => react.one(node => has(node, 'dwb-ch-opts'))
  assert.equal(group().props['data-layout'], 'buttons')
  assert.equal(group().props.role, 'group')
  assert.deepEqual(group().children.map(node => node.props.className), ['dwb-ch-opt', 'extra', 'dwb-ch-opt'])
  assert.deepEqual(group().children.filter(node => has(node, 'dwb-ch-opt')).map(node => node.props.role), [undefined, undefined])
  react.update(view(1))
  await react.settle()
  assert.equal(group().props['data-layout'], undefined)
  assert.equal(group().props.role, 'radiogroup')
  assert.equal(react.all(node => has(node, 'extra')).length, 0)
})
