import test from 'node:test'
import assert from 'node:assert/strict'
import { loadClient, textOf } from './react-harness.mjs'

const CLIENT = new URL('../lib/client.js', import.meta.url)
const questionWords = key => 'q.' + key
const labels = {
  'ask.card.label': '问题卡片',
  'ask.status.waitingAnswer': '等待回答',
  'ask.status.continued': '模型已继续，仍等待回答',
  'ask.status.failed': '没有收到回答',
  'ask.answer.skipped': '没有选择',
  'ask.answer.separator': '、',
}
const appText = key => labels[key] ?? key
const baseQuestion = {
  id: 'q1',
  question: '报告用哪种格式交？',
  options: [{ label: 'Word（.docx）' }, { label: 'PDF', description: '排版不会跑' }],
}
const secondQuestion = {
  id: 'q2',
  question: '附录带哪些？',
  options: [{ label: '数据表' }, { label: '会议记录' }],
  multiSelect: true,
}

function pendingQuestion(question, { callId = 'pending-1' } = {}) {
  return {
    kind: 'question',
    questions: [question],
    callId,
    snapshot: () => ({ state: 'open', channel: 'waterfall', closed: false }),
    subscribe: () => () => {},
    answer: async () => {},
    dismiss: async () => {},
    holdFocus() {},
    releaseFocus() {},
    engage() {},
    takeTime() {},
  }
}

function officialEntry(client, owner, priority, select, locale) {
  return {
    name: 'conversation.composer',
    owner,
    priority,
    ...(locale === undefined ? {} : { locale }),
    select,
    children: locale === 'question' ? {
      'conversation.plan-review.actions': { kind: 'list', scope: 'session' },
    } : undefined,
    component: () => client.react.React.createElement('div', { 'data-official-renderer': owner }),
  }
}

function officialEntries(client) {
  const genericQuestion = officialEntry(
    client,
    '官方提问面板',
    0,
    ({ pendingInteraction }) => pendingInteraction?.kind === 'question' &&
      !['cua-app-access', 'cua-system-input', 'cua-first-use'].includes(pendingInteraction.questions?.[0]?.id)
      ? pendingInteraction : null,
    'question',
  )
  const cuaApproval = officialEntry(
    client,
    '自动电脑操作授权',
    -1,
    ({ pendingInteraction }) => pendingInteraction?.kind === 'question' &&
      ['cua-app-access', 'cua-system-input'].includes(pendingInteraction.questions?.[0]?.id) &&
      pendingInteraction.questions[0].intent?.kind === 'approval'
      ? pendingInteraction : null,
  )
  const cuaFirstUse = officialEntry(
    client,
    '自动电脑操作首次提示',
    -1,
    ({ pendingInteraction }) => pendingInteraction?.kind === 'question' &&
      pendingInteraction.questions?.[0]?.id === 'cua-first-use' &&
      typeof pendingInteraction.questions[0].detail === 'string'
      ? pendingInteraction : null,
  )
  return [genericQuestion, cuaApproval, cuaFirstUse]
}

class FakeShell {
  submit() {}
}

function composerHost() {
  const composer = []
  const nodes = []
  const definitions = []
  const injections = []
  const listeners = new Set()
  const shell = new FakeShell()
  const ctx = {
    slots: {
      inject(name, mount) {
        const dispose = mount()
        const record = { name, dispose }
        injections.push(record)
        return () => {
          const at = injections.indexOf(record)
          if (at >= 0) injections.splice(at, 1)
          dispose?.()
        }
      },
      register(entry, component) {
        const record = { entry, component }
        const list = entry.name === 'conversation.composer' ? composer : entry.name === 'conversation.chat.node' ? nodes : undefined
        list?.push(record)
        return () => {
          if (list === undefined) return
          const at = list.indexOf(record)
          if (at >= 0) list.splice(at, 1)
        }
      },
      entriesOfSlot(name) {
        return name === 'conversation.composer' ? composer.map(record => record.entry) : []
      },
      spec: () => ({ kind: 'chain' }),
      subscribe(name, listener) {
        if (name !== 'conversation.composer') return () => {}
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
    uiConversation: {
      events: {
        register(definition) {
          definitions.push(definition)
          return () => {
            const at = definitions.indexOf(definition)
            if (at >= 0) definitions.splice(at, 1)
          }
        },
      },
    },
    conversation: { input: { for: () => shell } },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    sessions: {
      binding: () => ({
        ctx: {},
        session: { projections: { faceOf: () => ({ getSnapshot: () => ({ entries: [] }), subscribe: () => () => {} }) } },
      }),
    },
    locale: { bind: namespace => namespace === 'question' ? questionWords : appText },
  }
  ctx.get = name => name === 'conversation' ? ctx.conversation : name === 'uiConversation' ? ctx.uiConversation : undefined

  return {
    ctx,
    shell,
    composer,
    nodes,
    definitions,
    addOfficial(entries) {
      for (const entry of entries) composer.push({ entry, component: entry.component })
      for (const listener of [...listeners]) listener()
    },
    resolve(pendingInteraction) {
      const ordered = [...composer].sort((left, right) => (left.entry.priority ?? 0) - (right.entry.priority ?? 0))
      for (const registration of ordered) {
        const matched = registration.entry.select?.({ pendingInteraction })
        if (matched !== null && matched !== undefined) {
          return {
            owner: registration.entry.owner ?? '工作台提问卡',
            registration,
            matched,
          }
        }
      }
      return undefined
    },
  }
}

function loadOrder(order) {
  const client = loadClient(CLIENT)
  const host = composerHost()
  const official = officialEntries(client)
  let dispose
  if (order === 'official-first') {
    host.addOfficial(official)
    dispose = client.get('applyAsk')({ ctx: host.ctx, t: appText })
  } else {
    dispose = client.get('applyAsk')({ ctx: host.ctx, t: appText })
    host.addOfficial(official)
  }
  return { client, host, dispose, order }
}

const rendererCases = [
  ['官方提问', pendingQuestion({ ...baseQuestion, id: 'normal-question' }), '官方提问面板'],
  ['自动电脑操作授权', pendingQuestion({
    id: 'cua-app-access', question: '允许操作「备忘录」吗？', intent: { kind: 'approval' },
  }), '自动电脑操作授权'],
  ['自动电脑操作首次提示', pendingQuestion({
    id: 'cua-first-use', question: 'New feature: computer use', detail: '首次使用提示',
  }), '自动电脑操作首次提示'],
  ['Muse 权限请求（无 detail）', pendingQuestion({
    id: 'muse-permission', question: '允许 Muse 运行命令吗？',
  }), '官方提问面板'],
  ['Muse 权限请求（有 detail）', pendingQuestion({
    id: 'muse-permission', question: '允许 Muse 运行命令吗？', detail: '需要运行构建命令。',
  }), '官方提问面板'],
]

for (const order of ['official-first', 'workbench-first']) {
  test(order + ' 加载时，问题和权限都由 DSH 官方面板显示', t => {
    const { client, host, dispose } = loadOrder(order)
    t.after(dispose)
    for (const [label, pending, expectedOwner] of rendererCases) {
      const winner = host.resolve(pending)
      assert.equal(winner?.owner, expectedOwner, label)
    }
    assert.equal(host.composer.some(record => record.entry.owner === undefined && record.entry.priority === -1), false)
    assert.equal(host.nodes.length, 1, '保留一份对话记录节点')
    assert.equal(host.definitions.length, 1, '注册一次提问事件定义')
    assert.equal(Object.hasOwn(host.shell, 'submit'), false, '输入框提交方法仍由 DSH 持有')
    assert.equal(client.get('askDefinition').target, 'chat')
  })
}

function askNode(client, react, entries, chatSnapshot = undefined) {
  return react.React.createElement(client.get('AskNodeView'), {
    app: { t: appText, ctx: {} },
    q: questionWords,
    node: { data: { callId: 'c1' } },
    sessionId: 's1',
    useProjection: face => face === 'workbenchAsk' ? { entries } : undefined,
    useChat: selector => selector(chatSnapshot),
  })
}

function recordEntry(state, answers) {
  return {
    callId: 'c1',
    questions: [baseQuestion, secondQuestion],
    state,
    ...(answers === undefined ? {} : { answers }),
  }
}

test('等待回答时对话记录只显示一行状态，没有问题选项或回答按钮', () => {
  const client = loadClient(CLIENT)
  const { react } = client
  react.mount(askNode(client, react, [recordEntry('open')]))
  const status = react.one(node => node.props?.className === 'dwb-ask-status')
  assert.equal(textOf(status), '等待回答')
  assert.equal(react.all(node => node.type === 'button').length, 0)
  assert.equal(react.all(node => node.props?.className === 'dwb-ask-question').length, 0)
})

test('回答后没有官方问答记录时，工作台卡显示问题和选择结果', () => {
  const client = loadClient(CLIENT)
  const { react } = client
  const answered = recordEntry('answered', [
    { id: 'q1', selected: ['PDF'] },
    { id: 'q2', selected: ['数据表'], custom: '再加一张图' },
  ])
  react.mount(askNode(client, react, [answered, answered]))
  const cards = react.all(node => node.props?.className?.includes('dwb-ask-card'))
  assert.equal(cards.length, 1)
  assert.equal(textOf(cards[0]).includes(baseQuestion.question), true)
  assert.equal(textOf(cards[0]).includes('PDF'), true)
  assert.equal(textOf(cards[0]).includes(secondQuestion.question), true)
  assert.equal(textOf(cards[0]).includes('数据表'), true)
  assert.equal(textOf(cards[0]).includes('再加一张图'), true)
})

test('DSH 已在同一轮生成 question-reply 节点时隐藏重复卡片，仍只显示一组问答', () => {
  const client = loadClient(CLIENT)
  const { react } = client
  const answered = recordEntry('answered', [
    { id: 'q1', selected: ['PDF'] },
    { id: 'q2', selected: ['数据表'], custom: '再加一张图' },
  ])
  const snapshot = {
    locations: { getTurn: turn => turn === 3 ? ['call', 'ask', 'reply'] : [] },
    nodes: new Map([
      ['call', { kind: 'tool-call', seq: 12, location: { kind: 'step', turn: { turn: 3 } } }],
      ['ask', { kind: 'dsh-workbench-ask', data: { callId: 'c1' } }],
      ['reply', {
        kind: 'question-reply',
        seq: 14,
        data: {
          callId: 'c1',
          outcome: 'answered',
          questions: [baseQuestion, secondQuestion].map(({ id, question }) => ({ id, question })),
          answers: [
            { id: 'q1', selected: ['PDF'] },
            { id: 'q2', selected: ['数据表'], custom: '再加一张图' },
          ],
        },
      }],
    ]),
  }
  const node = {
    data: { callId: 'c1' },
    anchorSeq: 12.1,
    location: { kind: 'step', turn: { turn: 3 } },
  }
  const element = react.React.createElement(client.get('AskNodeView'), {
    app: { t: appText, ctx: { locale: { bind: () => questionWords } } },
    node,
    sessionId: 's1',
    useProjection: () => ({ entries: [answered] }),
    useChat: selector => selector(snapshot),
  })
  react.mount(element)
  assert.equal(react.all(item => item.props?.className?.includes('dwb-ask-card')).length, 0)
})

test('记录节点在提问调用之后并留在对话轮次中', () => {
  const definition = loadClient(CLIENT).get('askDefinition')
  const event = {
    type: 'tool/call',
    seq: 42,
    data: { name: 'ask_user_question', callId: 'c1', arguments: JSON.stringify({ questions: [baseQuestion] }) },
  }
  const start = { role: 'start', event, location: { kind: 'step', turn: { turn: 3, status: 'open' }, step: { step: 2 } } }
  const context = {
    key: 'ask-record',
    id: 'c1',
    start,
    state: { data: { callId: 'c1' } },
  }
  const node = definition.buildViewNode(context)
  assert.equal(node.target, 'chat')
  assert.equal(node.anchorSeq, 42.1)
  assert.equal(node.groupTree, 'turn')
  assert.equal(node.visibility, 'visible')
})

test('Muse 无 detail 权限请求不接管输入框提交', () => {
  const { client, host, dispose } = loadOrder('workbench-first')
  const pending = pendingQuestion({ id: 'muse-permission', question: '允许 Muse 运行命令吗？' })
  const winner = host.resolve(pending)
  assert.equal(winner?.owner, '官方提问面板')
  assert.equal(host.composer.some(record => record.entry.owner === undefined), false, 'Workbench 没有登记 composer seat')
  assert.equal(Object.hasOwn(host.shell, 'submit'), false)
  dispose()
})

test('历史提问已被投影淘汰时不显示等待，只有官方仍可回答的提问才显示继续等待', () => {
  const client = loadClient(CLIENT)
  const { react } = client
  const view = (entries, active) => react.React.createElement(client.get('AskNodeView'), {
    app: { t: appText }, node: { data: { callId: 'c1' } },
    useProjection: key => key === 'workbenchAsk' ? { entries } : { active },
  })
  const statuses = () => react.all(node => node.props?.className === 'dwb-ask-status').map(textOf)
  react.mount(view(Array.from({ length: 50 }, (_, i) => ({ ...recordEntry('open'), callId: 'c' + (i + 2) })), []))
  assert.deepEqual(statuses(), [])
  react.update(view([recordEntry('continued')], []))
  assert.deepEqual(statuses(), ['没有收到回答'])
  react.update(view([recordEntry('continued')], [{ callId: 'c1', state: 'continued' }]))
  assert.deepEqual(statuses(), ['模型已继续，仍等待回答'])
  react.unmount()
})
