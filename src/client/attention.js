import { createAttentionStore, attentionNext, attentionNextNotice } from './attention-model.js'
import { registerOrganizeFilter } from './organize.js'
import { mainViewSessionId, defineFeature } from './features.js'

const ATTENTION_INJECT = ['connection', 'workspaces', 'shortcuts', 'uiWorkspace', 'conversation']
const ATTENTION_ZH = {
  'attention.syncing': '连接已恢复，部分旧请求的状态尚待确认。可重新加载页面重新读取。', 'attention.unknown': '状态未知', 'attention.unknownCount': '待确认', 'attention.reload': '重新加载页面',
  'attention.nextShortcut': '下一个待处理的会话',
  'attention.empty': '当前没有需要处理的会话。', 'attention.noMatch': '无匹配会话',
  'attention.loading': '正在读取…', 'attention.offline': '连接已中断，显示上次收到的状态。重新连接后才能打开会话。',
  'attention.child': '子智能体请求', 'attention.timeHint': '收到时间只表示本次连接首次看到请求的时刻；连接前已存在的请求不显示时间。',
  'attention.unavailable': '请求已解除或连接不可用，请查看最新列表。',
}
const ATTENTION_EN = {
  'attention.syncing': 'Connected. Some previous requests are not confirmed yet. Reload the page to read them again.', 'attention.unknown': 'Unknown status', 'attention.unknownCount': 'Unconfirmed', 'attention.reload': 'Reload page',
  'attention.nextShortcut': 'Next session needing your action',
  'attention.empty': 'No sessions need your action.', 'attention.noMatch': 'No matching sessions',
  'attention.loading': 'Reading…', 'attention.offline': 'Disconnected. Showing the last received state. Reconnect to open sessions.',
  'attention.child': 'Subagent request', 'attention.timeHint': 'Received at is when this connection first observed the request. Requests already pending on connection have no timestamp.',
  'attention.unavailable': 'The request was resolved or the connection is unavailable. Check the latest list.',
}

/** Subscribe to official stores only; no polling, log reads, new tools or answering capability. */
export function applyAttention(app) {
  const { ctx, t } = app
  let observedGeneration = ctx.connection.generation.getSnapshot(), listGeneration = observedGeneration, active = true
  const store = createAttentionStore(() => ({
    connected: ctx.connection.state.getSnapshot() === 'connected', generation: ctx.connection.generation.getSnapshot(),
    ready: listGeneration === ctx.connection.generation.getSnapshot() && ctx.sessions.list.getSnapshot().phase === 'ready' && ctx.workspaces.list.getSnapshot().phase === 'ready',
    list: ctx.sessions.list.getSnapshot(), statuses: ctx.uiSession.sessionStatus.getSnapshot(),
    archivedIds: ctx.workspaces.list.getSnapshot().archivedSessionIds, addressFor: id => ctx.sessions.subagentAddress(id),
  }))
  let activeFilter = { kind: 'all', query: '' }
  const inform = key => {
    const id = mainViewSessionId(ctx.sessions.list.getSnapshot().byId), binding = id && ctx.sessions.binding(id)
    if (binding) ctx.conversation.input.for(binding.ctx).notify('info', t(key))
  }
  const open = id => {
    const key = store.getSnapshot().rows.find(row => row.id === id)?.key
    store.update()
    const { phase, rows } = store.getSnapshot()
    if (['ready', 'syncing'].includes(phase) && rows.some(row => row.id === id && row.key === key && !row.unconfirmed)) ctx.uiWorkspace.openSession(id)
    else inform('attention.unavailable')
  }
  const next = () => {
    store.update()
    const id = attentionNext(store.getSnapshot(), mainViewSessionId(ctx.sessions.list.getSnapshot().byId), { ...activeFilter, childTitle: t('attention.child') })
    if (id) open(id); else inform(attentionNextNotice(store.getSnapshot()))
  }
  const disposers = [() => { active = false }]
  const update = () => {
    const generation = ctx.connection.generation.getSnapshot()
    if (generation && generation !== observedGeneration) {
      observedGeneration = generation; listGeneration = undefined
      // The list baseline is reusable, but it does not certify pending-domain completeness.
      void ctx.sessions.refresh().then(() => { if (active && ctx.connection.generation.getSnapshot() === generation) { listGeneration = generation; store.update() } }).catch(() => { /* Keep loading when the official baseline read failed. */ })
    }
    store.update()
  }
  for (const source of [ctx.sessions.list, ctx.workspaces.list, ctx.uiSession.sessionStatus, ctx.connection.state, ctx.connection.generation]) {
    disposers.push(ctx.effect(() => source.subscribe(update), '@miint-sunny/dsh-workbench/attention: official state'))
  }
  store.update()
  disposers.push(registerOrganizeFilter({
    id: 'attention',
    store,
    get childTitle() { return t('attention.child') },
    setOrganizerFilter: ({ active, query }) => { activeFilter = { kind: 'all', query: active ? query : '' } },
  }))
  disposers.push(ctx.effect(() => ctx.shortcuts.register({ id: 'dsh-workbench.attention.next', label: () => t('attention.nextShortcut'), aliases: [],
    // 官方注册时把全部平台的默认键都查一遍，查不过就抛错，所以只声明桌面端的这两个。
    // ⌥⌘A 留给归档，这里用 ⇧⌘J（Windows 上 Ctrl+Shift+J）。
    defaults: {
      'desktop:macos': { code: 'KeyJ', modifiers: ['primary', 'shift'] },
      'desktop:windows': { code: 'KeyJ', modifiers: ['primary', 'shift'] },
    }, regions: ['page', 'editable'], modals: [],
    resolve: context => context.modal != null && context.modal !== 'sidebar' ? { status: 'pass' } : { status: 'handled', run: next },
  }), '@miint-sunny/dsh-workbench/attention: shortcut'))
  return () => { for (const dispose of disposers.reverse()) dispose() }
}

defineFeature('attention', { inject: ATTENTION_INJECT, zh: ATTENTION_ZH, en: ATTENTION_EN, mount: applyAttention })
