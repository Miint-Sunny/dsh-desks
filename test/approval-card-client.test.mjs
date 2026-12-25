/** 在替身 React 里验证单张审批卡。读卡失败仍可逐次应答，登记失败时不应答。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadClient, textOf } from './react-harness.mjs'

const CLIENT = new URL('../lib/client.js', import.meta.url)
const IDS = { sessionId: 's1', callId: 'c1' }
const OFFICIAL_APPROVAL_CHILDREN = { 'conversation.approval.detail': { kind: 'single', scope: 'session' } }

/** 一张宿主认得出的卡片，按需改字段。 */
function cardData(patch = {}) {
  return {
    ...IDS, approvalId: 'a1', toolName: 'bash', otherPending: 0, maxNoteChars: 2000,
    title: 'Run git push',
    command: 'git push origin main', sandboxPermissions: null, files: [], guard: null,
    level: 'off', explanation: null, intentRegistered: false, intentSeq: 0,
    sessionAllow: { eligible: true, reason: null, scope: { toolName: 'bash', cwd: '/w', sandboxMode: 'workspace-write', sandboxPermissions: null, policyKey: 'k', target: { kind: 'subcommand', prefix: ['git', 'push'] } } },
    ...patch,
  }
}

/** 节点在不在某个类名的元素里面（沿 parent 往上找）。 */
function inside(node, className) {
  for (let at = node.parent; at; at = at.parent) if (at.props?.className === className) return true
  return false
}

/** 树里按出现顺序排的宿主节点。 */
function order(react) {
  return react.all(() => true)
}

const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })

const started = (callId, name, args, subCalls = []) => ({ phase: 'start', callId, name, argsRaw: JSON.stringify(args), subCalls })
const chatNode = root => ({ kind: 'tool-call', data: { root } })

/** 挂一张卡：fetch 按路径回答；pending 是官方待审批对象的替身。 */
async function mountCard(route, globals = {}, requestFields = {}) {
  const calls = []
  const chatNodes = globals.chatNodes ?? [chatNode(started(IDS.callId, 'bash', { command: 'git push origin main' }))]
  const chatRequestFields = new Set(['chatNodes', 'renderSlot', 'shortWait'])
  const clientGlobals = Object.fromEntries(Object.entries(globals).filter(([key]) => !chatRequestFields.has(key)))
  const client = loadClient(CLIENT, {
    ...clientGlobals,
    // 页面的 fetch 不一定响应中止，超时要靠计时器。核对超时的用例用 shortWait 把上限缩到 20 毫秒，
    // 其余保留原来的上限，否则电脑繁忙时会先超时。
    setTimeout: (fn, ms) => globals.shortWait ? setTimeout(fn, Math.min(ms, 20)) : setTimeout(fn, ms).unref(),
    fetch: async (url, init = {}) => {
      const path = String(url).replace(/^\/api\/dsh-workbench\.approval-rules\./, '').replace(/\?.*$/, '')
      calls.push({ path, body: init.body === undefined ? undefined : JSON.parse(init.body) })
      return route(path, init)
    },
  })
  const { react } = client
  const zh = client.get('APCARD_ZH')
  const t = (key, params = {}) => (zh[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => params[name])
  const answers = []
  const pending = {
    kind: 'approval', key: 'approval:1', toolName: 'bash', reason: 'Run git push', ...IDS, answerable: true,
    ...requestFields,
    answer: async outcome => { calls.push({ path: 'answer', outcome }); answers.push(outcome); pending.answerable = false },
  }
  const chatRequest = client.get('apChatRequest')({
    nodes: new Map(chatNodes.map((node, index) => [String(index), node])),
  }, pending.callId, pending.toolName)
  let current = pending
  const official = []
  const detailSlots = []
  const props = {
    matched: pending,
    app: { t, ctx: { locale: {}, uiSession: { pendingInteractions: { getSnapshot: () => new Map([[IDS.sessionId, current]]) } } } },
    officialT: (key, params) => 'official.' + key + (params ? JSON.stringify(params) : ''),
    renderFactorySlot: (name, input) => {
      official.push({ name, input })
      return name === 'conversation.approval.card' ? react.React.createElement('official-card', input) : null
    },
    renderSlot: (name, input) => {
      detailSlots.push({ name, input })
      const children = OFFICIAL_APPROVAL_CHILDREN
      if (children?.[name]?.kind !== 'single' || name !== 'conversation.approval.detail') return null
      const root = chatNodes.find(node => node.data.root.callId === input.callId)?.data.root
      const command = root?.phase === 'start' && JSON.parse(root.argsRaw).command
      return command ? react.React.createElement('official-detail', input, command) : null
    },
    ...(Object.hasOwn(globals, 'renderSlot') ? { renderSlot: globals.renderSlot } : {}),
    chatRequest,
  }
  const element = react.React.createElement(client.get('ApprovalTakeoverBody'), props)
  react.mount(element)
  await react.settle()
  /** 卡片卸载再挂载（切到别的会话再回来）：同一个官方待审批对象，组件状态全部重来。 */
  const remount = async () => { react.unmount(); await react.settle(); react.mount(element); await react.settle() }
  const button = label => react.one(node => node.type === 'ui.Button' && textOf(node) === label, label)
  return { client, react, t, calls, answers, pending, official, detailSlots, button, remount, replace: next => { current = next } }
}

test('读卡接口返回 500：工作台卡保持原位，沿用官方标题、详情和逐次应答', async () => {
  const card = await mountCard(() => json({ error: { code: 'write-failed' } }, 500))
  assert.equal(card.react.all(node => node.props?.className === 'dwb-ap-card').length, 1)
  assert.equal(card.react.all(node => node.type === 'official-card').length, 0)
  assert.equal(card.detailSlots.at(-1).name, 'conversation.approval.detail')
  assert.equal(card.react.all(node => node.type === 'ui.Button').length, 3, '中间的隐藏占位仍保留布局')
  assert.equal(textOf(card.react.one(node => node.props?.className === 'dwb-ap-title')), 'Run git push')
  assert.equal(textOf(card.react.one(node => node.props?.className === 'dwb-ap-official-detail')), 'git push origin main')
  assert.equal(textOf(card.react.one(node => node.props?.className === 'dwb-ap-command-fallback')), 'git push origin main')
  assert.match(card.client.get('AP_CARD_STYLE'), /\.dwb-ap-cmd:has\(\.dwb-ap-official-detail:not\(:empty\)\) \.dwb-ap-command-fallback\{display:none\}/)
  await card.react.fire(card.button('official.allowOnce'), 'onClick')
  assert.deepEqual(card.answers, ['allowed-once'])
  assert.equal(card.react.all(node => node.props?.className === 'dwb-ap-card').length, 1)
})

test('读卡期间先画单张工作台卡，Muse 类 409 到达后仍留在原卡逐次应答', async () => {
  const result = Promise.withResolvers()
  const card = await mountCard(path => path === 'card' ? result.promise : json({ error: { code: 'request-ended' } }, 409))
  assert.equal(card.react.all(node => node.props?.className === 'dwb-ap-card').length, 1)
  assert.equal(card.react.all(node => node.type === 'official-card').length, 0)
  const actions = card.react.one(node => node.props?.className === 'dwb-ap-actions')
  assert.equal(card.react.all(node => node.props?.className === 'dwb-ap-session dwb-ap-session-placeholder').length, 1)
  assert.equal(card.react.all(node => node.type === 'ui.Button').length, 3)

  result.resolve(json({ error: { code: 'request-ended' } }, 409))
  await card.react.settle()

  assert.equal(card.react.all(node => node.type === 'official-card').length, 0)
  assert.equal(card.react.one(node => node.props?.className === 'dwb-ap-actions'), actions)
  assert.deepEqual(card.react.all(node => node.type === 'ui.Button').map(node => textOf(node)), [
    'official.reject', card.t('apcard.allowSession'), 'official.allowOnce',
  ])
  assert.equal(card.react.all(node => node.props?.className?.includes('dwb-ap-session-placeholder')).length, 1)
})

test('读卡成功后可接管，并渲染官方审批详情槽', async () => {
  const card = await mountCard(() => json(cardData()))
  assert.equal(card.react.all(node => node.props?.className === 'dwb-ap-card').length, 1)
  assert.deepEqual(card.detailSlots.at(-1), { name: 'conversation.approval.detail', input: { callId: 'c1' } })
  assert.equal(card.react.all(node => node.props?.className === 'dwb-ap-official-detail').length, 1)
  assert.equal(card.react.all(node => node.props?.className === 'dwb-ap-command-fallback').length, 1)
  assert.equal(card.official.some(item => item.name === 'conversation.approval.detail'), false, '普通 slot 不经 factory 渲染')
})

test('同一命令区分工作目录，官方详情显示时仍能核对原始目录和实际目录', async () => {
  for (const dir of ['ui', 'api']) {
    const data = cardData({ workdir: dir })
    data.sessionAllow.scope.cwd = '/work/' + dir
    const card = await mountCard(() => json(data))
    const box = card.react.one(n => n.props.className === 'dwb-ap-cmd')
    assert.match(textOf(box), /git push origin main/)
    const paths = card.react.all(n => n.type === 'code' && inside(n, 'dwb-ap-cmd'))
    assert.deepEqual(paths.map(textOf), [dir, '/work/' + dir])
    assert.ok(paths.every(n => !inside(n, 'dwb-ap-command-fallback')))
  }
  const card = await mountCard(() => json(cardData()))
  assert.match(textOf(card.react.one(n => n.props.className === 'dwb-ap-cmd')), /工作目录.*\/w/)
})

test('无法授予会话许可时，审批卡仍显示相对工作目录和实际目录', async () => {
  for (const [toolName, reason] of [['bash', 'elevated-command'], ['pwsh', 'unsupported-call'], ['bash', 'review-denied']]) {
    const data = cardData({
      toolName, command: 'npm test', workdir: 'src', resolvedWorkdir: '/work/src',
      sessionAllow: { eligible: false, reason, scope: null },
    })
    const card = await mountCard(() => json(data), { chatNodes: [] }, { toolName })
    assert.deepEqual(card.react.all(n => n.props.className === 'dwb-ap-workdir').map(textOf),
      ['工作目录 src', '实际目录 /work/src'])
  }
})

test('读卡期间、读取失败和逐次应答的审批卡保留本次命令明确指定的目录', async () => {
  for (const toolName of ['bash', 'pwsh']) {
    const workdir = 'build path/' + 'x'.repeat(120)
    const request = started(IDS.callId, toolName, { command: 'npm test', workdir })
    const chatNodes = [chatNode(started('root', 'run_code', { code: 'example', workdir: 'outer' }, [request]))]
    const delayed = Promise.withResolvers()
    const card = await mountCard(() => delayed.promise, { chatNodes, renderSlot: null }, { toolName })
    const text = () => textOf(card.react.one(n => n.props.className === 'dwb-ap-cmd'))
    assert.ok(text().includes(workdir))
    assert.ok(!text().includes('outer'))
    delayed.resolve(json({}, 409))
    await card.react.settle()
    assert.ok(text().includes(workdir))
    const boundary = card.client.get('apBoundaryCard')
    card.react.mount(boundary({ app: { t: card.t }, chatRequest: { command: 'npm test', workdir } }, card.pending, card.t))
    await card.react.settle()
    assert.ok(text().includes(workdir))
    const once = await mountCard(() => json(cardData({
      toolName, workdir, sessionAllow: { eligible: false, reason: 'review-denied', scope: null },
    })), { chatNodes: [] }, { toolName })
    assert.ok(textOf(once.react.one(n => n.props.className === 'dwb-ap-cmd')).includes(workdir))
  }
})

test('审批 composer 不重复声明 approval.detail 子 slot，由宿主链提供 renderSlot', () => {
  const client = loadClient(CLIENT)
  const registrations = []
  const ctx = {
    slots: {
      spec: () => ({ kind: 'chain' }),
      inject(name, mount) { return mount() },
      register(entry, component) { registrations.push({ entry, component }); return () => {} },
    },
    locale: { bind: namespace => key => namespace + '.' + key },
  }
  client.get('applyApprovalCard')({ ctx, t: key => key })
  const composer = registrations.find(item => item.entry.name === 'conversation.composer')
  assert.equal(composer.entry.children, undefined)
  assert.equal(typeof composer.component, 'function')
})

test('composer 未提供详情 slot 时，按官方 callId 从聊天节点显示请求原始命令', async () => {
  const command = 'git status --short --branch'
  const card = await mountCard(() => new Promise(() => {}), {
    renderSlot: null,
    chatNodes: [chatNode(started(IDS.callId, 'bash', { command }))],
  })
  assert.equal(card.detailSlots.length, 0)
  assert.equal(textOf(card.react.one(node => node.props?.className === 'dwb-ap-command-fallback')), command)
  assert.equal(card.react.one(node => node.props?.['data-read-state'] !== undefined).props['data-read-state'], 'loading')
})

test('composer 未提供详情 slot 时，按官方 callId 从聊天节点显示文件目标', async () => {
  const path = '/workspace/src/approval-target.js'
  const card = await mountCard(() => json({ error: { code: 'write-failed' } }, 500), {
    renderSlot: null,
    chatNodes: [chatNode(started(IDS.callId, 'edit', { file_path: path }))],
  }, { toolName: 'edit' })
  assert.equal(card.detailSlots.length, 0)
  assert.equal(textOf(card.react.one(node => node.props?.className === 'dwb-ap-files')), path)
  assert.equal(card.react.one(node => node.props?.['data-read-state'] !== undefined).props['data-read-state'], 'fallback')
})

for (const [state, route] of [
  ['loading', path => path === 'card' ? new Promise(() => {}) : json({})],
  ['fallback', path => path === 'card' ? json({ error: { code: 'write-failed' } }, 500) : json({})],
  ['409', path => path === 'card' ? json({ error: { code: 'request-ended' } }, 409) : json({})],
]) {
  test(`${state} 状态：按子调用编号显示 PTC 内层命令，避开父级和同批的其他命令`, async () => {
    const command = 'pnpm --silent test --filter package-a'
    const callId = 'c1:ptc:2'
    const root = started('c1', 'run_code', { code: 'parent' }, [
      started('c1:ptc:1', 'bash', { command: 'other' }),
      started(callId, 'bash', { command }),
    ])
    const card = await mountCard(route, { chatNodes: [chatNode(root)] }, { callId })
    const rendered = card.react.all(node => node.props?.className === 'dwb-ap-command-fallback')
    assert.equal(rendered.length, 1)
    assert.equal(textOf(rendered[0]), command)
    assert.equal(card.react.one(node => node.props?.['data-read-state'] !== undefined).props['data-read-state'],
      state === '409' ? 'fallback' : state)
  })
}

test('审批可展示申请放宽权限的程序和内层补丁目标，忽略已完成调用', async () => {
  const code = 'await tools.read({file_path:"example.txt"})'
  const root = started('c1', 'run_code', { code }, [
    { kind: 'tool-result', callId: 'old', name: 'bash', call: { argsRaw: '{"command":"old"}' }, subCalls: [] },
    started('sub', 'apply_patch', { input: '*** Begin Patch\n  *** Add File: src/a\n+1\n*** End Patch' }),
  ])
  const globals = { chatNodes: [chatNode(root)] }
  const failed = () => json({}, 409)
  const program = await mountCard(failed, globals, { toolName: 'run_code' })
  assert.equal(textOf(program.react.one(n => n.props.className === 'dwb-ap-command-fallback')), code)
  const patch = await mountCard(failed, globals, { toolName: 'apply_patch', callId: 'sub' })
  assert.match(textOf(patch.react.one(n => n.props.className === 'dwb-ap-files')), /src\/a/)
  const lookup = program.client.get('apChatRequest')
  const snapshot = { nodes: new Map([['root', chatNode(root)]]) }
  assert.equal(lookup(snapshot, 'old', 'bash'), null)
  assert.equal(lookup(snapshot, 'sub', 'bash'), null)
})

test('自动审查的拒绝理由保留在标题，模型描述另列', async () => {
  const title = { zh: '自动审查已拒绝：目标不明确', en: 'Review denied: unclear target' }
  const card = await mountCard(() => json(cardData({
    title, level: 'brief', explanation: { description: '查看项目状态', reason: '核对当前修改' },
    sessionAllow: { eligible: false, reason: 'review-denied', scope: null },
  })), {}, { displayReason: title })
  assert.equal(textOf(card.react.one(n => n.props.className === 'dwb-ap-title')), title.en)
  const content = textOf(card.react.one(n => n.props.className === 'dwb-ap-explain'))
  assert.match(content, /查看项目状态/)
  assert.match(content, /核对当前修改/)
})

test('命令和文件列表溢出时使用卡片总内容区滚动，不单独截断命令或文件', async () => {
  const card = await mountCard(() => json(cardData({
    command: 'git status --short --branch ' + Array.from({ length: 16 }, (_, index) => `src/components/very-long-generated-file-name-${index}.tsx`).join(' '),
    files: Array.from({ length: 12 }, (_, index) => ({
      path: `src/components/very-long-generated-file-name-${index}.tsx`, operation: 'read', added: null, removed: null,
    })),
  })))
  const css = card.client.get('AP_CARD_STYLE')
  const rule = name => new RegExp('\\.' + name + '\\{[^}]*\\}').exec(css)?.[0] ?? ''
  assert.match(rule('dwb-ap-card'), /max-height:60vh/)
  assert.match(rule('dwb-ap-body'), /overflow-y:auto/)
  assert.doesNotMatch(rule('dwb-ap-cmd'), /max-height:/)
  assert.doesNotMatch(rule('dwb-ap-files'), /max-height:/)
})

test('读卡期间到数据后保留同一卡片和三按钮位置，不能会话内允许时只隐藏中间按钮', async () => {
  const result = Promise.withResolvers()
  const card = await mountCard(path => path === 'card' ? result.promise : json({ registered: true }))
  const frame = card.react.one(node => node.props?.className === 'dwb-ap-card')
  const actions = card.react.one(node => node.props?.className === 'dwb-ap-actions')
  const buttons = card.react.all(node => node.type === 'ui.Button')
  assert.equal(buttons.length, 3)
  assert.equal(card.react.all(node => node.props?.className === 'dwb-ap-session dwb-ap-session-placeholder').length, 1)

  result.resolve(json(cardData()))
  await card.react.settle()

  assert.equal(card.react.one(node => node.props?.className === 'dwb-ap-card'), frame)
  assert.equal(card.react.one(node => node.props?.className === 'dwb-ap-actions'), actions)
  assert.deepEqual(card.react.all(node => node.type === 'ui.Button').map(node => node.props?.className), [
    'dwb-ap-reject', 'dwb-ap-session', 'dwb-ap-allow-once',
  ])
  assert.equal(card.react.all(node => node.props?.className === 'dwb-ap-note').length, 1)
})

for (const [handler, targetName] of [
  ['onFocusCapture', 'supplementary-note'],
  ['onPointerOverCapture', 'approval-action'],
  ['onPointerDownCapture', 'approval-action'],
]) {
  test(`工作台卡切换完成后${handler}不再换卡，已输入的说明保留`, async () => {
    const card = await mountCard(() => json(cardData()))
    const input = card.react.one(node => node.type === 'input')
    card.react.fire(input, 'onChange', { target: { value: '请等我检查完差异' } })
    await card.react.settle()
    const stage = card.react.all(node => node.props?.['data-dwb-approval-stage'] !== undefined)[0]
      ?? card.react.one(node => node.props?.className === 'dwb-ap-root')
    const target = targetName === 'supplementary-note' ? input : card.button('official.allowOnce')
    const eventTarget = {
      closest: selector => selector.includes(targetName === 'supplementary-note' ? 'input' : 'button') ? {} : null,
    }
    assert.equal(stage.props.onFocusCapture, undefined)
    assert.equal(stage.props.onPointerOverCapture, undefined)
    assert.equal(stage.props.onPointerDownCapture, undefined)
    try { card.react.fire(target, handler, { target: eventTarget }) } catch (error) {
      assert.match(error.message, /没有/)
    }
    await card.react.settle()
    assert.equal(card.react.all(node => node.props?.className === 'dwb-ap-card').length, 1)
    assert.equal(card.react.all(node => node.type === 'official-card').length, 0)
    assert.equal(card.react.one(node => node.type === 'input').props.value, '请等我检查完差异')
  })
}

test('读卡接口一直不返回（不响应中止）：保留工作台卡逐次操作', async () => {
  const card = await mountCard(() => new Promise(() => {}), { shortWait: true })
  assert.equal(card.react.all(node => node.props?.className === 'dwb-ap-card').length, 1)
  await new Promise(resolve => setTimeout(resolve, 60))
  await card.react.settle()
  assert.equal(card.react.all(node => node.props?.className === 'dwb-ap-card').length, 1)
  assert.deepEqual(card.react.all(node => node.type === 'ui.Button').map(node => textOf(node)), [
    'official.reject', card.t('apcard.allowSession'), 'official.allowOnce',
  ])
})

test('登记意图一直不返回：到上限后写明未应答，按钮恢复', async () => {
  const card = await mountCard(path => path === 'card' ? json(cardData()) : new Promise(() => {}), { shortWait: true })
  card.react.fire(card.button(card.t('apcard.allowSession')), 'onClick')
  await new Promise(resolve => setTimeout(resolve, 60))
  await card.react.settle()
  assert.deepEqual(card.answers, [])
  assert.equal(textOf(card.react.one(node => node.props?.role === 'alert')), card.t('apcard.fail.session'))
  assert.equal(card.button('official.allowOnce').props.disabled, false)
})

test('字段认不出或编号对不上：保留工作台卡，仍可逐次应答', async () => {
  for (const bad of [cardData({ sessionAllow: { eligible: true, reason: null, scope: null } }), cardData({ callId: 'other' }), cardData({ files: [{ path: 'a', operation: 'chmod', added: null, removed: null }] }), { nope: 1 }]) {
    const card = await mountCard(() => json(bad))
    assert.equal(card.react.all(node => node.props?.className === 'dwb-ap-card').length, 1, JSON.stringify(bad).slice(0, 60))
    assert.equal(card.react.all(node => node.type === 'official-card').length, 0)
    card.react.fire(card.button('official.allowOnce'), 'onClick')
    await card.react.settle()
    assert.deepEqual(card.answers, ['allowed-once'])
  }
})

test('三个按钮；当前会话内允许先登记意图，核对后才应答', async () => {
  const card = await mountCard(path => path === 'card' ? json(cardData()) : json({ registered: true }))
  assert.equal(card.react.all(node => node.type === 'official-card').length, 0)
  assert.equal(card.detailSlots.some(item => item.name === 'conversation.approval.detail'), true)
  const labels = card.react.all(node => node.type === 'ui.Button').map(textOf)
  assert.deepEqual(labels, ['official.reject', card.t('apcard.allowSession'), 'official.allowOnce'])
  card.react.fire(card.button(card.t('apcard.allowSession')), 'onClick')
  await card.react.settle()
  assert.deepEqual(card.calls.slice(1).map(c => c.path), ['intent', 'answer'])
  assert.deepEqual(card.calls[1].body, { sessionId: 's1', callId: 'c1', approvalId: 'a1', intentSeq: 1, allowSession: true, note: '' })
  assert.equal(card.calls[2].outcome, 'allowed-once')
})

test('未填写的允许一次直接走官方应答，不登记', async () => {
  const card = await mountCard(path => path === 'card' ? json(cardData()) : json({ registered: true }))
  card.react.fire(card.button('official.allowOnce'), 'onClick')
  await card.react.settle()
  assert.deepEqual(card.calls.slice(1).map(c => c.path), ['answer'])
})

test('填写补充说明后拒绝：先登记原文，再应答 rejected', async () => {
  const card = await mountCard(path => path === 'card' ? json(cardData()) : json({ registered: true }))
  card.react.fire(card.react.one(node => node.type === 'input'), 'onChange', { target: { value: '  先别推送\n' } })
  await card.react.settle()
  card.react.fire(card.button('official.reject'), 'onClick')
  await card.react.settle()
  assert.deepEqual(card.calls.slice(1).map(c => c.path), ['intent', 'answer'])
  assert.equal(card.calls[1].body.note, '  先别推送\n')
  assert.equal(card.calls[1].body.allowSession, false)
  assert.deepEqual(card.answers, ['rejected'])
})

test('登记失败：不应答，写明原因，按钮恢复；再选允许一次时用空登记覆盖', async () => {
  let fail = true
  const card = await mountCard(path => path === 'card' ? json(cardData())
    : fail ? json({ error: { code: 'source-changed' } }, 409) : json({ registered: true }))
  card.react.fire(card.button(card.t('apcard.allowSession')), 'onClick')
  await card.react.settle()
  assert.deepEqual(card.answers, [])
  assert.equal(textOf(card.react.one(node => node.props?.role === 'alert')), card.t('apcard.fail.session'))
  assert.equal(card.button('official.allowOnce').props.disabled, false)
  fail = false
  card.react.fire(card.button('official.allowOnce'), 'onClick')
  await card.react.settle()
  const intents = card.calls.filter(c => c.path === 'intent')
  assert.deepEqual(intents.at(-1).body, { sessionId: 's1', callId: 'c1', approvalId: 'a1', intentSeq: 2, allowSession: false, note: '' })
  assert.deepEqual(card.answers, ['allowed-once'])
})

test('登记成功后官方待审批对象换了：不应答', async () => {
  const card = await mountCard(path => path === 'card' ? json(cardData()) : json({ registered: true }))
  card.replace({ ...card.pending, key: 'approval:2' })
  card.react.fire(card.button(card.t('apcard.allowSession')), 'onClick')
  await card.react.settle()
  assert.deepEqual(card.answers, [])
  assert.equal(textOf(card.react.one(node => node.props?.role === 'alert')), card.t('apcard.fail.changed'))
})

test('不能会话内允许时隐藏中间按钮但保留固定槽位；受限原因写明只能逐次处理', async () => {
  for (const [reason, key] of [
    ['protected-target', 'apcard.only.protected-target'],
    ['destructive', 'apcard.only.destructive'],
    ['elevated-command', 'apcard.only.elevated-command'],
    ['review-denied', 'apcard.only.review-denied'],
    ['unverified-path', null],
  ]) {
    const card = await mountCard(() => json(cardData({ sessionAllow: { eligible: false, reason, scope: null } })))
    assert.equal(card.react.all(node => node.type === 'ui.Button').length, 3)
    assert.equal(card.react.all(node => node.props?.className?.includes('dwb-ap-session-placeholder')).length, 1)
    const scope = card.react.all(node => node.props?.className === 'dwb-ap-scope')
    assert.equal(scope.length === 1 ? textOf(scope[0]) : null, key && card.t(key))
  }
})

test('另有等待的审批时状态条写数量', async () => {
  const card = await mountCard(() => json(cardData({ otherPending: 2 })))
  assert.equal(textOf(card.react.one(node => node.props?.className === 'dwb-ap-more')), card.t('apcard.more', { n: '2' }))
})

test('审批标题只去掉权限提示后紧跟的原因标签，保留旧说明的其余三行', async () => {
  for (const [prefix, label, facts] of [
    ['danger-full-access 权限：', '原因：', '改动范围：b\n能否撤销：c\n拒绝以后：d'],
    ['danger-full-access permissions: ', 'Reason: ', 'Changes: b\r\nUndo: c\r\nIf rejected: d'],
  ]) {
    const body = 'a\n' + facts
    const reason = prefix + label + body
    for (const reply of [() => json(cardData({ title: reason })), () => json({}, 500)]) {
      const card = await mountCard(reply, {}, { reason })
      assert.equal(textOf(card.react.one(node => node.props?.className === 'dwb-ap-title')), prefix + body)
      assert.equal(card.pending.reason, reason)
    }
  }
})

test('可在会话内允许时，说明指明按钮，并列出可选参数', () => {
  const client = loadClient(CLIENT)
  const { react } = client
  for (const dict of [client.get('APCARD_ZH'), client.get('APCARD_EN')]) {
    const t = (key, params = {}) => dict[key].replace(/\{(\w+)\}/g, (_, field) => params[field])
    for (const target of [
      { kind: 'subcommand', prefix: ['gh', 'pr', 'list'], safeArgs: [] },
      { kind: 'subcommand', prefix: ['git', 'status'], safeArgs: ['--short', '--branch'] },
      { kind: 'subcommand', prefix: ['pnpm', 'run', 'build'], safeArgs: [] },
      { kind: 'exact', command: 'python3 x.py' },
      { kind: 'files', paths: ['/w/a.txt'] },
      { kind: 'files', paths: ['/w/a.txt', '/w/b.txt'] },
    ]) {
      const line = client.get('approvalScopeLine')({ sessionAllow: { eligible: true, scope: { target } } })
      react.mount(react.React.createElement('p', null, client.get('apScopeText')(t, line)))
      const text = textOf(react.one(node => node.type === 'p'))
      assert.ok(text.includes(t('apcard.allowSession')), text)
      if (target.safeArgs?.length) {
        const code = react.all(node => node.type === 'code').map(textOf)
        assert.deepEqual(code, [target.prefix.join(' '), ...target.safeArgs])
      }
      if (target.prefix?.[1] === 'run') assert.match(text, /脚本内容|script contents/i)
      if (target.kind === 'exact' || target.prefix?.[0] === 'gh') assert.match(text, /完全相同|exact/i)
    }
  }
})

test('范围文字和说明行', async () => {
  const { client } = await mountCard(() => json(cardData()))
  const scopeLine = client.get('approvalScopeLine'), explain = client.get('approvalExplainLines')
  const allow = target => ({ sessionAllow: { eligible: true, reason: null, scope: { target } } })
  assert.deepEqual(scopeLine(allow({ kind: 'subcommand', prefix: ['pnpm', 'run', 'test'], safeArgs: [] })), {
    key: 'apcard.scope.script', prefix: 'pnpm run test',
  })
  assert.deepEqual(scopeLine(allow({ kind: 'subcommand', prefix: ['git', 'status'], safeArgs: ['--short', '--branch'] })), {
    key: 'apcard.scope.safe', prefix: 'git status', args: ['--short', '--branch'],
  })
  assert.deepEqual(scopeLine(allow({ kind: 'subcommand', prefix: ['npm', 'run', 'build'], safeArgs: [] })), {
    key: 'apcard.scope.script', prefix: 'npm run build',
  })
  for (const dict of [client.get('APCARD_ZH'), client.get('APCARD_EN')]) {
    assert.match(dict['apcard.only.elevated-command'], /\bgh\b/)
  }
  assert.deepEqual(scopeLine(allow({ kind: 'exact', command: 'python3 x.py' })), { key: 'apcard.scope.exact' })
  assert.deepEqual(scopeLine(allow({ kind: 'files', paths: ['/w/src/a.js'], operations: ['edit'] })), { key: 'apcard.scope.file', name: 'a.js' })
  assert.deepEqual(scopeLine(allow({ kind: 'files', paths: ['/w/a', '/w/b'], operations: ['edit', 'add'] })), { key: 'apcard.scope.files', n: 2 })
  const base = { guard: null, title: '上传修改', explanation: { description: '上传修改', reason: '要合并', changes: '远端分支', undo: '可以', ifRejected: undefined } }
  assert.deepEqual(explain({ ...base, level: 'off' }), { titleFromModel: false, reason: null, facts: [], byModel: false })
  assert.deepEqual(explain({ ...base, level: 'brief' }), { titleFromModel: true, reason: '要合并', facts: [], byModel: true })
  // 命令没有 description 时标题退回官方取值，里面已有模型写的理由，不再重复一遍。
  const untitled = { ...base, level: 'detailed', title: { en: 'Allow: 要合并', zh: '允许：要合并' }, explanation: { ...base.explanation, description: null } }
  assert.deepEqual(explain(untitled), { titleFromModel: false, reason: null, facts: [], byModel: true })
  assert.equal(explain({ ...untitled, title: '工具请求执行' }).reason, '要合并')
  assert.deepEqual(explain({ ...base, level: 'detailed' }).facts, [['changes', '远端分支'], ['undo', '可以']])
  const guarded = explain({ ...base, level: 'brief', guard: { kind: 'dsh-data' }, title: '官方标题', explanation: { description: '上传修改', reason: null } })
  assert.deepEqual(guarded, { titleFromModel: false, reason: null, facts: [], byModel: false })
})

test('按键：Enter 允许一次，Shift+Enter 不被审批卡拦截，Esc 拒绝；输入框和选字时不应答', async () => {
  const { client } = await mountCard(() => json(cardData()))
  const choice = client.get('approvalKeyChoice')
  assert.equal(choice({ key: 'Enter' }), 'once')
  assert.equal(choice({ key: 'Enter', shiftKey: true }), null)
  assert.equal(choice({ key: 'Escape' }), 'reject')
  for (const key of ['Enter', 'Escape']) assert.equal(choice({ key, inField: true }), null)
  assert.equal(choice({ key: 'Enter', onButton: true }), null)
  assert.equal(choice({ key: 'Enter', metaKey: true }), null)
  assert.equal(choice({ key: 'Enter', composing: true }), 'ignore')
  assert.equal(choice({ key: 'Enter', keyCode: 229 }), 'ignore')
  assert.equal(choice({ key: 'Enter', repeat: true }), 'ignore')
})

test('审批规则页：会话内允许当前会话在前，不能转存的按范围给原因', async () => {
  const { client } = await mountCard(() => json(cardData()))
  const rows = client.get('approvalSessionRows'), issue = client.get('approvalPromoteIssue')
  const sorted = rows([{ sessionId: 'b', createdAt: 3 }, { sessionId: 'a', createdAt: 1 }, { sessionId: 'a', createdAt: 2 }], 'a')
  assert.deepEqual(sorted.map(r => [r.sessionId, r.createdAt]), [['a', 2], ['a', 1], ['b', 3]])
  assert.equal(issue({ proposal: {}, promotionIssue: null, scope: {} }), null)
  assert.equal(issue({ proposal: null, promotionIssue: 'unsupported-call', scope: { target: { kind: 'files' } } }), 'files')
  assert.equal(issue({ proposal: null, promotionIssue: 'unsupported-call', scope: { sandboxPermissions: 'danger-full-access', target: { kind: 'exact' } } }), 'sandbox')
  assert.equal(issue({ proposal: null, promotionIssue: 'session-inactive', scope: { sandboxPermissions: null, target: { kind: 'subcommand' } } }), 'session-inactive')
})

test('说明打开后由工作台写出请求的权限：在命令之前；关闭档、未放宽、认不出的值各有规矩', async () => {
  const brief = { level: 'brief', title: '查看修改', sandboxPermissions: 'danger-full-access', explanation: { description: '查看修改', reason: '要确认分支' } }
  const card = await mountCard(() => json(cardData(brief)))
  const perm = card.react.one(node => node.props?.className === 'dwb-ap-perm', '权限行')
  assert.ok(textOf(perm).includes(card.t('apcard.perm.danger-full-access')))
  const nodes = order(card.react)
  assert.ok(nodes.indexOf(perm) < nodes.indexOf(card.react.one(node => node.props?.className === 'dwb-ap-cmd')), '权限行在命令之前')
  const odd = await mountCard(() => json(cardData({ ...brief, sandboxPermissions: 'lab-special-mode' })))
  assert.ok(textOf(odd.react.one(node => node.props?.className === 'dwb-ap-perm')).includes('lab-special-mode'))
  const off = await mountCard(() => json(cardData({ sandboxPermissions: 'danger-full-access' })))
  assert.equal(off.react.all(node => node.props?.className === 'dwb-ap-perm').length, 0)
  const same = await mountCard(() => json(cardData({ ...brief, sandboxPermissions: 'workspace-write' })))
  assert.equal(same.react.all(node => node.props?.className === 'dwb-ap-perm').length, 0, '和当前模式相同时不算放宽')
  const none = await mountCard(() => json(cardData({ ...brief, sandboxPermissions: null })))
  assert.equal(none.react.all(node => node.props?.className === 'dwb-ap-perm').length, 0)
})

test('模型说明限高滚动；内容区按内容长高、超视口比例后才滚动，按钮槽固定在卡片底部', async () => {
  const detailed = { level: 'detailed', title: '查看修改', sandboxPermissions: 'danger-full-access',
    explanation: { description: '查看修改', reason: '很长的原因。'.repeat(80), changes: '只读', undo: '不涉及', ifRejected: '改用其他方式' } }
  const card = await mountCard(() => json(cardData(detailed)))
  const find = className => card.react.one(node => node.props?.className === className, className)
  const box = 'dwb-ap-explain'
  assert.ok(inside(find('dwb-ap-reason'), box))
  assert.ok(inside(find('dwb-ap-facts'), box))
  for (const name of ['dwb-ap-perm', 'dwb-ap-cmd']) assert.equal(inside(find(name), box), false, name)
  assert.equal(inside(find('dwb-ap-note'), 'dwb-ap-body'), true)
  const style = card.client.get('AP_CARD_STYLE')
  const rule = name => new RegExp('\\.' + name + '\\{[^}]*\\}').exec(style)?.[0] ?? ''
  assert.doesNotMatch(rule(box), /max-height:|overflow-y:auto/)
  assert.match(rule('dwb-ap-cmd'), /white-space:pre-wrap/)
  assert.doesNotMatch(rule('dwb-ap-cmd'), /max-height:|overflow-y:auto/)
  assert.doesNotMatch(rule('dwb-ap-files'), /max-height:|overflow-y:auto/)
  assert.match(rule('dwb-ap-body'), /max-height:calc\(60vh - 108px\)/)
  assert.match(rule('dwb-ap-body'), /overflow-y:auto/)
  assert.match(rule('dwb-ap-card'), /max-height:60vh/)
  assert.doesNotMatch(rule('dwb-ap-card'), /(?:^|;)height:\d/)
  assert.match(style, /\.dwb-ap-actions\[data-centered\]\{[^}]*grid-template-columns:minmax\(0,1fr\) max-content minmax\(0,1fr\)/)
  assert.match(rule('dwb-ap-actions'), /display:flex;[^}]*flex-wrap:wrap/)
  assert.match(style, /\.dwb-ap-actions>button\{[^}]*flex:none;[^}]*white-space:nowrap/)
})

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

for (const [label, choice, outcome] of [['允许一次', 'official.allowOnce', 'allowed-once'], ['拒绝', 'official.reject', 'rejected']]) {
  test(`登记超时、卡片卸载再挂载后选“${label}”：先用更大的序号登记 allowSession: false 成功，才应答`, async () => {
    let intents = 0
    const card = await mountCard(path => path === 'card' ? json(cardData())
      : ++intents === 1 ? new Promise(() => {}) : json({ registered: true }), { shortWait: true })
    card.react.fire(card.button(card.t('apcard.allowSession')), 'onClick')
    await wait(60)
    await card.react.settle()
    assert.deepEqual(card.answers, [])
    await card.remount()
    card.react.fire(card.button(choice), 'onClick')
    await card.react.settle()
    const sent = card.calls.filter(c => c.path === 'intent').map(c => c.body)
    assert.deepEqual(sent.map(b => [b.intentSeq, b.allowSession]), [[1, true], [2, false]])
    assert.deepEqual(card.calls.slice(-2).map(c => c.path), ['intent', 'answer'])
    assert.deepEqual(card.answers, [outcome])
  })
}

test('读卡显示宿主已有登记：没有说明的允许一次也先用更大的序号覆盖', async () => {
  const card = await mountCard(path => path === 'card' ? json(cardData({ intentRegistered: true, intentSeq: 3 })) : json({ registered: true }))
  card.react.fire(card.button('official.allowOnce'), 'onClick')
  await card.react.settle()
  assert.deepEqual(card.calls.slice(1).map(c => [c.path, c.body?.intentSeq, c.body?.allowSession]), [['intent', 4, false], ['answer', undefined, undefined]])
})

test('迟到的旧回包不触发应答', async () => {
  const first = Promise.withResolvers()
  let intents = 0
  const card = await mountCard(path => path === 'card' ? json(cardData())
    : ++intents === 1 ? first.promise : json({ error: { code: 'request-changed' } }, 409), { shortWait: true })
  card.react.fire(card.button(card.t('apcard.allowSession')), 'onClick')
  await card.react.settle()
  await card.remount()
  card.react.fire(card.button('official.reject'), 'onClick')
  await card.react.settle()
  first.resolve(json({ registered: true }))
  await card.react.settle()
  await wait(60)
  await card.react.settle()
  assert.deepEqual(card.answers, [])
})

test('命令框本身不截断，按审批正文的可见范围显示提示，滚动或改变宽度时重新判断', async () => {
  const observers = []
  class FakeResizeObserver { constructor(fn) { this.fn = fn; observers.push(this) } observe() {} disconnect() {} }
  const card = await mountCard(() => json(cardData()), { ResizeObserver: FakeResizeObserver })
  const body = card.react.one(n => n.props.className === 'dwb-ap-body')
  const box = card.react.one(n => n.props.className === 'dwb-ap-cmd')
  const hint = () => card.react.all(node => node.props?.className === 'dwb-ap-cmd-more')
  assert.equal(hint().length, 0)
  body.getBoundingClientRect = () => ({ top: 50, bottom: 150 })
  box.getBoundingClientRect = () => ({ top: 100, bottom: 170 })
  observers.at(-1).fn()
  await card.react.settle()
  assert.equal(hint().length, 1)
  assert.equal(inside(hint()[0], 'dwb-ap-body'), false)
  box.getBoundingClientRect = () => ({ top: 70, bottom: 140 })
  card.react.fire(body, 'onScroll')
  await card.react.settle()
  assert.equal(hint().length, 0)
  box.getBoundingClientRect = () => ({ top: 20, bottom: 90 })
  card.react.fire(body, 'onScroll')
  await card.react.settle()
  assert.equal(hint().length, 1)
})
