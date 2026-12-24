/** “审批规则”页：审批说明的程度、当前会话内的允许、已保存的审批规则；审批卡本身在 approval-card.js。 */
import { RULES_EN, RULES_ZH } from './approval-rules-copy.js'
import { APCARD_EN, APCARD_ZH } from './approval-card-copy.js'
import { defineFeature } from './features.js'
import { PACKAGE_NAME } from './package.js'
import { mountModuleStyle } from './style.js'
import { approvalCommandScope, approvalPromoteIssue, approvalSessionRows } from './approval-card-model.js'
import { apScopeText } from './approval-card.js'
const RULES_INJECT = ['uiSession', 'contextMenus', 'sidebarRight'],
  RULES_PAGE = 'dsh-workbench-approval-rules',
  RULES_KIND = 'wbrules'
const RULES_STYLE = `
.dwb-rules,.dwb-rules-dialog{color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5}.dwb-rules{height:100%;overflow:auto;padding:16px;box-sizing:border-box;container:rules/inline-size}.dwb-rules *,.dwb-rules-dialog *{box-sizing:border-box;min-width:0}.dwb-rules h2,.dwb-rules h3,.dwb-rules-dialog h3,.dwb-rules p,.dwb-rules-dialog p{margin:0}.dwb-rules h2,.dwb-rules h3,.dwb-rules-dialog h3{font-size:14px;font-weight:500}:where(.dwb-rules) button,:where(.dwb-rules) input:not([type=checkbox]),:where(.dwb-rules-dialog) button{font:inherit;color:inherit;background:var(--dsw-alias-settings-card-fill);border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);padding:4px 8px;min-height:28px}:where(.dwb-rules) button,:where(.dwb-rules-dialog) button{cursor:pointer}:where(.dwb-rules) button:disabled,:where(.dwb-rules-dialog) button:disabled{opacity:.5;cursor:default}.dwb-rules :focus-visible,.dwb-rules-dialog :focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}.dwb-rules-head{display:flex;align-items:center;gap:8px;margin-bottom:12px}.dwb-rules-head h2{flex:1}.dwb-rules-note{font-size:12px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;margin-block:10px!important}.dwb-rules-search{width:100%;margin:14px 0}.dwb-rules-row{padding:12px 0;border-bottom:.5px solid var(--dsw-alias-border-l2);overflow-wrap:anywhere;cursor:context-menu}.dwb-rules-row[data-enabled=false]{color:var(--dsw-alias-label-secondary)}.dwb-rules-row header{display:flex;align-items:start;gap:12px;justify-content:space-between}.dwb-rules-row code,.dwb-rules-dialog pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px;font-family:var(--ds-font-family-code)}
.dwb-rules-section{display:grid;gap:4px;padding-bottom:16px;margin-bottom:16px;border-bottom:.5px solid var(--dsw-alias-border-l2)}.dwb-rules-explain{grid-template-columns:minmax(0,1fr) auto;align-items:center;column-gap:16px}.dwb-rules-explain .dwb-rules-note{margin-block:2px 0!important}.dwb-rules-explain>[role=status]{grid-column:1/-1}.dwb-rules-allow{cursor:default}.dwb-rules-allow:last-of-type{border-bottom:0;padding-bottom:0}.dwb-rules-allow .dwb-rules-note{margin-block:4px 0!important}.dwb-rules-allow-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:6px;flex:none}.dwb-rules-saved{margin-bottom:2px!important}
@container rules (max-width:420px){.dwb-rules-explain{grid-template-columns:1fr}.dwb-rules-row header{flex-wrap:wrap}}
.dwb-rules-dialog{display:grid;gap:8px;color:inherit;background:var(--dsw-alias-settings-card-fill);border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-xl);padding:18px;width:min(620px,calc(100vw - 24px));max-height:calc(100dvh - 24px);overflow:auto}.dwb-rules-dialog:not([open]){display:none}.dwb-rules-dialog::backdrop{background:var(--dsw-alias-bg-mask-1)}.dwb-rules-dialog pre{margin:0;max-height:160px;overflow:auto}.dwb-rules-dialog dl{display:grid;grid-template-columns:100px minmax(0,1fr);gap:8px;margin-block:8px}.dwb-rules-dialog dt{color:var(--dsw-alias-label-secondary)}.dwb-rules-dialog dd{margin:0;overflow-wrap:anywhere;white-space:pre-wrap}.dwb-rules-actions{display:flex;justify-content:end;gap:8px;margin-top:8px;flex-wrap:wrap}.dwb-rules-dialog fieldset{border:0;padding:0;margin:4px 0}.dwb-rules-dialog label{display:flex;align-items:center;gap:8px;min-height:32px}
@media(max-width:500px){.dwb-rules-dialog dl{grid-template-columns:1fr;gap:4px}.dwb-rules-dialog dd{margin-bottom:8px}:where(.dwb-rules) input:not([type=checkbox]){font-size:16px}}
`
async function rulesRequest(action, body = {}, signal, method) {
  const get = method === undefined ? ['list', 'sessions'].includes(action) : method === 'GET'
  const query = get ? new URLSearchParams(Object.entries(body).filter(([, value]) => value !== undefined)) : null
  const response = await fetch(
    '/api/dsh-workbench.approval-rules.' + action + (query?.size ? '?' + query : ''),
    {
      method: get ? 'GET' : 'POST',
      ...(get
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      signal,
    },
  )
  const value = await response.json()
  if (!response.ok) throw new Error(value.error?.code ?? 'write-failed')
  return value
}
function rulesError(t, code) {
  return t(Object.hasOwn(RULES_ZH, 'rules.' + code) ? 'rules.' + code : 'rules.fail')
}
/** “审批说明”三档。保存时带上当前界面语言，宿主按它规定详细说明的行首。 */
function ApprovalExplainSetting({ app }) {
  const { ctx, t } = app
  const [level, setLevel] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const abort = new AbortController()
    void rulesRequest('explanation', {}, abort.signal, 'GET')
      .then(value => { if (!abort.signal.aborted) setLevel(value.level) })
      .catch(e => { if (!abort.signal.aborted) setError(rulesError(t, e.message)) })
    return () => abort.abort()
  }, [])
  const change = async next => {
    const before = level
    setLevel(next)
    setBusy(true)
    setError('')
    try {
      const locale = String(ctx.locale?.getSnapshot?.()?.active ?? '').startsWith('zh') ? 'zh' : 'en'
      setLevel((await rulesRequest('explanation', { level: next, locale }, undefined, 'POST')).level)
    } catch (e) {
      setLevel(before)
      setError(rulesError(t, e.message))
    } finally { setBusy(false) }
  }
  return h('section', { className: 'dwb-rules-section dwb-rules-explain' },
    h('div', { className: 'dwb-rules-explain-text' },
      h('h3', null, t('rules.explain.title')),
      h('p', { className: 'dwb-rules-note' }, t('rules.explain.description'))),
    level === null && !error ? h('p', { role: 'status', className: 'dwb-rules-note' }, t('rules.loadingList')) : null,
    level === null ? null : h(ui.SegmentedControl, {
      label: t('rules.explain.title'), value: level, disabled: busy,
      options: ['off', 'brief', 'detailed'].map(value => ({ value, label: t('rules.explain.' + value) })),
      onChange: value => { void change(value) },
    }),
    error ? h('p', { role: 'status', className: 'dwb-rules-note' }, error) : null)
}
/** 不能存为审批规则的几类，按固定顺序列一次；规则的其他原因归为“其他”。 */
function rulesPromoteIssueNote(t, rows) {
  const kinds = new Set(rows.map(approvalPromoteIssue).filter(issue => issue !== null)
    .map(issue => ['files', 'sandbox', 'session-inactive'].includes(issue) ? issue : 'other'))
  const list = ['files', 'sandbox', 'session-inactive', 'other'].filter(kind => kinds.has(kind))
  if (list.length === 0) return null
  return t('rules.promoteIssue.lead', { list: list.map(kind => t('rules.promoteIssue.' + kind)).join(t('rules.promoteIssue.separator')) })
}
/** 会话内允许的一条：范围用等宽字写出来。 */
function rulesSessionScope(t, scope) {
  const target = scope.target
  if (target.kind === 'subcommand' || target.kind === 'exact') {
    const { kind, ...params } = approvalCommandScope(target)
    return apScopeText(t, { key: 'rules.session.' + kind, ...params })
  }
  return h(Fragment, null,
    target.paths.length > 1 ? t('rules.session.files', { n: String(target.paths.length) }) : null,
    ...target.paths.map((path, i) => h('span', { key: i, style: { display: 'block' } },
      t('apcard.op.' + target.operations[i]), ' ', h('code', null, path))))
}
/** 把一条会话内允许存成审批规则：确认参数后走宿主 promote，校验和建规则时一样。 */
function RulesPromoteDialog({ app, entry, revision, ruleRevision, onClose, onSaved }) {
  const t = app.t
  const proposal = entry.proposal
  const [options, setOptions] = useState(proposal.pattern.required)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const dialog = useRef(null)
  useEffect(() => {
    dialog.current?.showModal?.()
    return () => { if (dialog.current?.open) dialog.current.close() }
  }, [])
  const save = async () => {
    setBusy(true)
    setError('')
    try {
      await rulesRequest('promote', { sessionId: entry.sessionId, id: entry.id, revision, ruleRevision, options })
      onSaved()
    } catch (e) {
      setError(rulesError(t, e.message))
      setBusy(false)
    }
  }
  return h('dialog', {
    ref: dialog, className: 'dwb-rules-dialog', 'aria-label': t('rules.promote.title'),
    onKeyDown: e => e.stopPropagation(),
    onCancel: e => { e.preventDefault(); onClose() },
  },
  h('h3', null, t('rules.promote.title')),
  h('pre', null, proposal.command),
  h('dl', null,
    h('dt', null, t('rules.cwd')), h('dd', null, h('code', null, entry.scope.cwd)),
    h('dt', null, t('rules.sandbox')), h('dd', null, t('rules.mode.' + entry.scope.sandboxMode)),
    h('dt', null, t('rules.fixed')), h('dd', null, proposal.pattern.fixed.join(' '))),
  h('fieldset', null,
    h('legend', null, t('rules.optional')),
    proposal.pattern.offered.length
      ? proposal.pattern.offered.map(value => h(ui.Checkbox, {
        key: value, label: value, checked: options.includes(value),
        disabled: busy || proposal.pattern.required.includes(value),
        onChange: checked => setOptions(old => checked ? [...old, value] : old.filter(v => v !== value)),
      }))
      : h('p', null, t('rules.noOptional'))),
  h('p', { className: 'dwb-rules-note' }, t('rules.scope')),
  error ? h('p', { role: 'status' }, error) : null,
  h('div', { className: 'dwb-rules-actions' },
    h('button', { type: 'button', onClick: onClose }, t('rules.cancel')),
    h('button', { type: 'button', disabled: busy, onClick: () => { void save() } }, t('rules.promote.confirm'))))
}
/** 会话内允许的列表：当前会话排最前；能删除，能存为审批规则的给按钮，不能的写原因。 */
function ApprovalSessionAllows({ app, revision: outer, onPromoted }) {
  const { ctx, t } = app
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [promoting, setPromoting] = useState(null)
  const [revision, reload] = useState(0)
  useEffect(() => {
    const abort = new AbortController()
    setError('')
    void rulesRequest('sessions', {}, abort.signal)
      .then(value => { if (!abort.signal.aborted) setData({ ...value, outer }) })
      .catch(e => { if (!abort.signal.aborted) setError(rulesError(t, e.message)) })
    return () => abort.abort()
  }, [revision, outer])
  const list = ctx.sessions?.list?.getSnapshot?.()
  const currentId = mainViewSessionId(list?.byId)
  const forget = async entry => {
    setBusy(true)
    setError('')
    try {
      await rulesRequest('forget', { sessionId: entry.sessionId, id: entry.id, revision: data.revision })
    } catch (e) {
      setError(rulesError(t, e.message))
    } finally {
      setBusy(false)
      reload(n => n + 1)
    }
  }
  const rows = data ? approvalSessionRows(data.entries, currentId) : []
  const issueNote = rulesPromoteIssueNote(t, rows)
  return h('section', { className: 'dwb-rules-section' },
    h('h3', null, t('rules.session.title')),
    issueNote === null ? null : h('p', { className: 'dwb-rules-note dwb-rules-issues' }, issueNote),
    error ? h('p', { role: 'status', className: 'dwb-rules-note' }, error) : null,
    !data ? (error ? null : h('p', { role: 'status', className: 'dwb-rules-note' }, t('rules.loadingList')))
      : rows.length === 0 ? h('p', { className: 'dwb-rules-note' }, t('rules.session.empty'))
        : rows.map(entry => {
          const issue = approvalPromoteIssue(entry)
          const title = entry.sessionId === currentId ? t('rules.session.current')
            : list?.byId?.[entry.sessionId]?.displayTitle || entry.sessionId
          return h('article', { key: entry.sessionId + '/' + entry.id, className: 'dwb-rules-row dwb-rules-allow' },
            h('header', null,
              h('span', { className: 'dwb-rules-allow-scope' }, rulesSessionScope(t, entry.scope)),
              h('span', { className: 'dwb-rules-allow-actions' },
                issue === null ? h('button', { type: 'button', disabled: busy || data.outer !== outer, onClick: () => {
                  // 只确认打开对话框时看见的许可和规则版本，刷新后也不替换。
                  setPromoting({ entry, revision: data.revision, ruleRevision: data.ruleRevision })
                } }, t('rules.promote.open')) : null,
                h('button', { type: 'button', disabled: busy, onClick: () => { void forget(entry) } }, t('rules.session.forget')))),
            entry.scope.cwd ? h('p', { className: 'dwb-rules-note' },
              h('code', null, entry.scope.cwd), ' · ', t('rules.mode.' + entry.scope.sandboxMode)) : null,
            h('p', { className: 'dwb-rules-note' }, [entry.scope.toolName, title, t('rules.session.allowedAt', { time: workbenchClock(entry.createdAt, app.clock) })].join(' · ')))
        }),
    promoting ? h(RulesPromoteDialog, {
      app, ...promoting,
      onClose: () => setPromoting(null),
      onSaved: () => { setPromoting(null); onPromoted() },
    }) : null)
}
function ApprovalRulesPanel({ app, close }) {
  const { ctx, t } = app,
    [data, setData] = useState(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [query, setQuery] = useState(''),
    [revision, reload] = useState(0),
    [changes, refreshSessions] = useState(0)
  const reading = useRef(null)
  // 同一页会同时挂多份（插件页的配置页和设置页），菜单登记和打开菜单按份区分。
  const owner = RULES_PAGE + '-' + React.useId()
  useEffect(() => {
    const abort = new AbortController()
    reading.current = abort
    setError('')
    void rulesRequest('list', {}, abort.signal)
      .then((value) => {
        if (!abort.signal.aborted) setData(value)
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(rulesError(t, e.message))
      })
    return () => abort.abort()
  }, [revision])
  const change = async (id, action) => {
    reading.current?.abort()
    setBusy(true)
    setError('')
    try {
      setData(await rulesRequest('change', { id, action, revision: data.revision }))
      refreshSessions(n => n + 1)
    } catch (e) {
      setError(rulesError(t, e.message))
    } finally {
      setBusy(false)
    }
  }
  useEffect(
    () =>
      ctx.contextMenus.register({
        id: owner,
        target: 'workbench-approval-rule',
        order: 100,
        resolve: (target) => {
          if (target.owner !== owner) return []
          const { id } = target
          const rule = data?.rules.find((r) => r.id === id)
          return rule
            ? [
                {
                  id: 'toggle',
                  label: t(rule.enabled ? 'rules.disable' : 'rules.enable'),
                  icon: { key: rule.enabled ? 'dwb-rules-disable' : 'dwb-rules-enable' },
                  disabled: busy,
                  run: () => change(id, rule.enabled ? 'disable' : 'enable'),
                },
                {
                  id: 'remove',
                  label: t('rules.remove'),
                  icon: { key: 'dwb-rules-remove' },
                  disabled: busy,
                  run: () => change(id, 'remove'),
                },
              ]
            : []
        },
      }),
    [data, busy, owner],
  )
  const menu = (event, id) => {
    if (
      event.type === 'keydown' &&
      event.key !== 'ContextMenu' &&
      !(event.shiftKey && event.key === 'F10')
    )
      return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.focus({ preventScroll: true })
    const r = event.currentTarget.getBoundingClientRect()
    ctx.contextMenus.open(
      { kind: 'workbench-approval-rule', value: { id, owner } },
      {
        x: event.type === 'keydown' ? r.left : event.clientX,
        y: event.type === 'keydown' ? r.bottom : event.clientY,
      },
    )
  }
  const rows =
    data?.rules.filter((r) =>
      [r.projectPath, r.cwd, r.executable, ...r.pattern.fixed, ...r.pattern.optional]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
    ) ?? []
  return h(
    'div',
    { className: 'dwb-rules' },
    h(
      'header',
      { className: 'dwb-rules-head' },
      h(ui.IconShieldOutlineRegular, { size: 16 }),
      h('h2', null, t('rules.title')),
      h('button', { disabled: busy, onClick: () => reload((n) => n + 1) }, t('rules.refresh')),
    ),
    h(ApprovalExplainSetting, { app }),
    h(ApprovalSessionAllows, { app, revision: revision + changes, onPromoted: () => reload((n) => n + 1) }),
    h('h3', { className: 'dwb-rules-saved' }, t('rules.saved')),
    h('p', { className: 'dwb-rules-note' }, t('rules.limit')),
    error || data?.error ? h('p', { role: 'status' }, error || rulesError(t, data.error)) : null,
    data?.lastIssue ? h('p', { role: 'status' }, rulesError(t, data.lastIssue)) : null,
    h('input', {
      className: 'dwb-rules-search',
      type: 'search',
      value: query,
      onChange: (e) => setQuery(e.target.value),
      placeholder: t('rules.search'),
      'aria-label': t('rules.search'),
    }),
    !data
      ? h('p', { role: 'status' }, t('rules.loadingList'))
      : h(
          Fragment,
          null,
          h('p', { className: 'dwb-rules-note' }, t('rules.matches', { n: data.matches })),
          rows.length
            ? rows.map((r) =>
                h(
                  'article',
                  {
                    key: r.id,
                    className: 'dwb-rules-row',
                    tabIndex: 0,
                    'data-enabled': r.enabled,
                    onContextMenu: (e) => menu(e, r.id),
                    onKeyDown: (e) => menu(e, r.id),
                  },
                  h(
                    'header',
                    null,
                    h('code', null, [r.executable, ...r.pattern.fixed].join(' ')),
                    h('span', null, t(r.enabled ? 'rules.enabled' : 'rules.disabled')),
                  ),
                  h('p', { className: 'dwb-rules-note' }, r.projectPath),
                  h(
                    'p',
                    { className: 'dwb-rules-note' },
                    t('rules.sandbox') + ' · ' + t('rules.mode.' + r.sandboxMode),
                  ),
                  h('p', { className: 'dwb-rules-note' }, t('rules.cwd') + ' · ' + r.cwd),
                  h(
                    'p',
                    { className: 'dwb-rules-note' },
                    r.pattern.optional.length
                      ? t('rules.optional') + ' · ' + r.pattern.optional.join(' ')
                      : t('rules.noOptional'),
                  ),
                ),
              )
            : h('p', null, t(query ? 'rules.noMatch' : 'rules.empty')),
        ),
  )
}
function applyApprovalRules(app) {
  const { ctx, t } = app,
    disposers = [],
    keep = (d) => disposers.push(d)
  keep(mountModuleStyle(RULES_PAGE, RULES_STYLE))
  keep(applyApprovalCard(app))
  keep(
    ctx.slots.inject('settings.section', () =>
      ctx.slots.register(
        {
          name: 'settings.section',
          id: RULES_PAGE,
          order: 40,
          label: () => t('rules.title'),
          locale: PACKAGE_NAME,
        },
        (props) => h(ApprovalRulesPanel, { ...props, app }),
      ),
    ),
  )
  keep(
    ctx.slots.inject('settings.section.icon', () =>
      ctx.slots.register({ name: 'settings.section.icon', id: RULES_PAGE }, (props) =>
        h(ui.IconShieldOutlineRegular, props),
      ),
    ),
  )
  keep(
    ctx.slots.inject('contextMenu.icon', function* () {
      yield ctx.slots.register({ name: 'contextMenu.icon', key: 'dwb-rules-enable' }, (props) =>
        h(ui.IconCheckOutlineRegular, props),
      )
      yield ctx.slots.register({ name: 'contextMenu.icon', key: 'dwb-rules-disable' }, (props) =>
        h(ui.IconCloseOutlineRegular, props),
      )
      yield ctx.slots.register({ name: 'contextMenu.icon', key: 'dwb-rules-remove' }, (props) =>
        h(ui.IconTrashOutlineRegular, props),
      )
    }),
  )
  keep(
    ctx.sidebarRightTabs.register({
      id: RULES_PAGE,
      kind: RULES_KIND,
      title: () => t('rules.title'),
      guide: [
        {
          id: 'approval-rules',
          order: 59,
          title: () => t('rules.title'),
          description: () => t('rules.guide'),
          icon: (props) => h(ui.IconShieldOutlineRegular, props),
        },
      ],
    }),
  )
  keep(
    ctx.slots.inject('sidebar.right.pane.tab', () =>
      ctx.slots.register(
        { name: 'sidebar.right.pane.tab', key: RULES_PAGE, locale: PACKAGE_NAME },
        (props) => h(ApprovalRulesPanel, { ...props, app }),
      ),
    ),
  )
  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}

defineFeature('approval-rules', { inject: RULES_INJECT, zh: { ...RULES_ZH, ...APCARD_ZH }, en: { ...RULES_EN, ...APCARD_EN }, mount: applyApprovalRules })
