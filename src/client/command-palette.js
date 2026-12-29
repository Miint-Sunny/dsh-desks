import { paletteSessionRows, paletteGroups, paletteDefaultSelection, paletteShortcutEnabled, paletteHasMainSession, createPaletteController } from './command-palette-model.js'
import { PALETTE_FILTERS, paletteCapacity, paletteFilter, paletteKeyCapture, paletteSearchableCommands, paletteShortcutInvocation, paletteShortcutItems } from './command-palette-model.js'
import { USAGE_PALETTE_SLOT, sessionStatusKey, defineFeature } from './features.js'
import { mountModuleStyle } from './style.js'

const PALETTE_INJECT = [
  'shortcuts',
  'commandUi',
  'conversation',
  'workspaces',
  'layout',
  'uiWorkspace',
  'sidebarRight',
  'sidebarRightTabs',
]
const PALETTE_ZH = {
  'palette.title': '命令面板',
  'palette.search': '搜索',
  'palette.placeholder': '搜索会话、操作和命令',
  'palette.close': '关闭',
  'palette.all': '全部',
  'palette.command': '命令',
  'palette.session': '会话',
  'palette.action': '操作',
  'palette.interface': '界面',
  'palette.recent': '最近更新',
  'palette.right': '右侧栏',
  'palette.panel': '侧边栏',
  'palette.loading': '正在读取…',
  'palette.error': '命令读取失败，可以重试；其他组仍可使用。',
  'palette.retry': '重试',
  'palette.empty': '无匹配结果',
  'palette.clear': '清除搜索',
  'palette.draft': '输入框中有草稿、附件或引用，请发送或清除后再选择命令。',
  'palette.composerBusy': '输入框正在处理其他操作，请完成后再选择命令。',
  'palette.target': '当前会话已变化，请重新选择。',
  'palette.unavailable': '此入口已不可用，请重新选择。',
  'palette.running': '会话进行中，请在结束后添加命令。',
  'palette.more': '显示全部 {n} 项',
  'palette.select': '选择',
  'palette.open': '打开',
  'palette.execute': '执行',
  'palette.compose': '新建会话',
  'palette.insert': '添加到输入框',
  'palette.openRight': '在右侧栏打开',
  'palette.noSession': '打开会话后才能使用右侧栏和命令。',
  'palette.shortcut': '快捷键',
  'palette.shortcutSearch': '搜索快捷键',
  'palette.shortcutPress': '按下快捷键',
  'palette.shortcutByKeys': '按键搜索',
  'palette.shortcutExit': '退出按键搜索',
  'palette.shortcutEdit': '编辑快捷键',
  'palette.shortcutUnbound': '暂无快捷键',
  'palette.shortcutEmpty': '没有命令使用此组合',
  'palette.shortcutUnavailable': '无法执行此快捷键命令。',
  'palette.shortcutFixed': '请在对应界面按下此快捷键。',
  'palette.shortcutCaptureFailed': '无法读取此组合，请重新按下。',
  'palette.shortcutRecordingFailed': '无法按键搜索，请重试。',
}
const PALETTE_EN = {
  'palette.title': 'Command palette',
  'palette.search': 'Search',
  'palette.placeholder': 'Search sessions, actions, and commands',
  'palette.close': 'Close',
  'palette.all': 'All',
  'palette.command': 'Commands',
  'palette.session': 'Sessions',
  'palette.action': 'Actions',
  'palette.interface': 'Interface',
  'palette.recent': 'Recently updated',
  'palette.right': 'Right sidebar',
  'palette.panel': 'Sidebar',
  'palette.loading': 'Reading…',
  'palette.error': 'Commands could not be loaded. Retry, or use the other groups.',
  'palette.retry': 'Retry',
  'palette.empty': 'No matching results',
  'palette.clear': 'Clear search',
  'palette.draft':
    'The composer has a draft, attachments or references. Send or clear them before choosing a command.',
  'palette.composerBusy': 'The composer is handling another action. Finish it before choosing a command.',
  'palette.target': 'The current session changed. Select an item again.',
  'palette.unavailable': 'This entry is no longer available. Select another item.',
  'palette.running': 'The session is running. Wait for it to finish before adding a command.',
  'palette.more': 'Show all {n} items',
  'palette.select': 'Select',
  'palette.open': 'Open',
  'palette.execute': 'Execute',
  'palette.compose': 'New session',
  'palette.insert': 'Add to composer',
  'palette.openRight': 'Open in right sidebar',
  'palette.noSession': 'Open a session to use its right sidebar and commands.',
  'palette.shortcut': 'Shortcuts',
  'palette.shortcutSearch': 'Search shortcuts',
  'palette.shortcutPress': 'Press a shortcut',
  'palette.shortcutByKeys': 'Search by keystrokes',
  'palette.shortcutExit': 'Exit keystroke search',
  'palette.shortcutEdit': 'Edit shortcuts',
  'palette.shortcutUnbound': 'No shortcut',
  'palette.shortcutEmpty': 'No command uses this combination',
  'palette.shortcutUnavailable': 'This shortcut command could not be run.',
  'palette.shortcutFixed': 'Press this shortcut in its original view.',
  'palette.shortcutCaptureFailed': 'Could not read this combination. Press it again.',
  'palette.shortcutRecordingFailed': 'Could not listen for shortcuts. Try again.',
}
const PALETTE_RIGHT_ICONS = {
  files: 'IconFolderOpenOutlineRegular', git: 'IconBranchOutlineRegular', browser: 'IconGlobeOutlineRegular', terminal: 'IconCodeOutlineRegular',
  subagent: 'IconChecklistOutlineRegular', sidechat: 'IconQueueOutlineRegular',
  wbcontext: 'IconContextInjectionOutlineRegular', 'session-inspector-log': 'IconDataOutlineRegular',
  wbmcp: 'IconCordisPluginOutlineRegular', wbrules: 'IconShieldOutlineRegular',
}
const PALETTE_PANEL_ICONS = {
  'dsh-one-whale/main': 'FishLogo',
  plugins: 'IconCordisPluginOutlineRegular',
  schedules: 'IconClockOutlineRegular',
  'dsh-workbench-organize': 'IconFlatListOutlineRegular',
  'dsh-workbench-pages': 'IconGlobeOutlineRegular',
  'dsh-workbench-usage': 'IconDataOutlineRegular',
}

function paletteIcon(row) {
  if (row.kind === 'command') return ui.IconChecklistOutlineRegular
  if (row.kind === 'session') return ui.IconQueueOutlineRegular
  if (row.kind === 'action')
    return row.name === 'session.new'
      ? ui.IconNewChatOutlineRegular
      : ui.IconPanelLeftOutlineRegular
  if (row.kind === 'shortcut') return ui.IconPlayOutlineRegular
  if (row.kind === 'right')
    return ui[PALETTE_RIGHT_ICONS[row.name]] ?? row.icon ?? ui.IconCordisPluginOutlineRegular
  return ui[PALETTE_PANEL_ICONS[row.name]] ?? ui.IconCordisPluginOutlineRegular
}

function paletteActionLabel(row, t) {
  if (row?.kind === 'more') return t('palette.execute')
  if (row?.kind === 'shortcut') return t('palette.execute')
  if (row?.kind === 'command') return t('palette.insert')
  if (row?.kind === 'right') return t('palette.openRight')
  if (row?.kind === 'action')
    return t(row.name === 'session.new' ? 'palette.compose' : 'palette.execute')
  return t('palette.open')
}

// dsh-ui-guard: DSH 没有键盘图标。线条照它的图标：16×16、1 px、currentColor。
const PaletteKeyboardIcon = () => h(
  'svg',
  { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1, strokeLinecap: 'round', 'aria-hidden': true },
  h('rect', { x: 1.5, y: 3.5, width: 13, height: 9, rx: 2 }),
  h('path', { d: 'M4.25 6.25h.01M6.75 6.25h.01M9.25 6.25h.01M11.75 6.25h.01M5.5 9.75h5' }),
)

function PaletteResultRow({ row, index, selected, shortcut, disabled, point, controller, t }) {
  const metadata = (row) => {
    if (row.kind === 'session') {
      if (row.status) return h('span', { className: 'dwb-cmd-meta dwb-cmd-waiting' }, t(row.status))
      const time = organizeTimeParts(row.updatedAt, Date.now())
      return h(
        'span',
        { className: 'dwb-cmd-meta' },
        time.kind === 'today'
          ? `${time.hh}:${time.mm}`
          : time.kind === 'yesterday'
            ? t('organize.time.yesterday')
            : t('organize.time.date', { month: time.month, day: time.day }),
      )
    }
    if (row.kind === 'command') return h('span', { className: 'dwb-cmd-meta' }, `/${row.name}`)
    if (row.shortcut?.keys?.length) {
      return h(ui.ShortcutKeys, { keys: row.shortcut.keys, className: 'dwb-cmd-meta' })
    }
    return row.kind === 'shortcut'
      ? h('span', { className: 'dwb-cmd-meta' }, t('palette.shortcutUnbound'))
      : null
  }
  return h(
    ui.Button,
    {
      id: `dwb-cmd-result-${index}`,
      variant: 'ghost',
      type: 'button',
      role: 'option',
      tabIndex: -1,
      'aria-selected': selected,
      'data-dwb-cmd-id': row.id,
      className: 'dwb-cmd-row',
      disabled,
      onMouseMove: () => {
        if (selected) return
        point(row.id)
      },
      onClick: () => controller.choose(row.id),
    },
    shortcut ? null : h(
      'span',
      { className: 'dwb-cmd-icon', 'aria-hidden': true },
      h(paletteIcon(row), { size: 16 }),
    ),
    h('span', { className: 'dwb-cmd-name' }, row.label),
    shortcut ? null : h('span', { className: 'dwb-cmd-detail' }, row.detail),
    metadata(row),
  )
}

function PaletteDialog({ controller, app, editShortcuts }) {
  const t = app.t
  const snapshot = React.useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  const { kind, recording, captured, held } = snapshot
  const pressed = held ?? captured?.keys
  const shortcut = kind === 'shortcut'
  const loading = !shortcut && snapshot.loading
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(undefined),
    [expanded, setExpanded] = useState(new Set())
  const input = useRef(null),
    list = useRef(null),
    pointerMoved = useRef(false)
  const locale = app.ctx.locale.getSnapshot().active
  const ResultRow = useMemo(() => React.memo(PaletteResultRow), [])
  const point = useCallback(id => { pointerMoved.current = true; setSelected(id) }, [])
  const includeShortcuts = kind === 'all' && query.trim() !== '' && !query.trimStart().startsWith('/')
  const searchable = useMemo(() => includeShortcuts
    ? [...snapshot.items, ...paletteSearchableCommands(snapshot.shortcuts, snapshot.items)]
    : snapshot.items, [snapshot.items, snapshot.shortcuts, includeShortcuts])
  const effectiveKind = !shortcut && query.trimStart().startsWith('/') ? 'command' : kind
  const groups = useMemo(
    () => paletteGroups(
      shortcut
        ? paletteShortcutItems(snapshot.shortcuts, snapshot.fixed, captured, held)
        : searchable,
      query, kind, expanded, paletteCapacity(window.innerHeight),
    ),
    [searchable, snapshot.shortcuts, snapshot.fixed, shortcut, captured, held, query, kind, expanded],
  )
  const { rows, indices, defaultId } = useMemo(() => {
    // “显示全部”按钮在键盘导航里也算一项，排在所属分组末尾。
    const rows = groups.flatMap(group => group.total > group.items.length
      ? [...group.items, { id: `more:${group.id}`, kind: 'more', group }]
      : group.items)
    return { rows, indices: new Map(rows.map((row, index) => [row.id, index])), defaultId: paletteDefaultSelection(groups, query, kind) }
  }, [groups, query, kind])
  const activeId = indices.has(selected) ? selected : defaultId
  const active = rows[indices.get(activeId)]
  useEffect(() => {
    if (snapshot.open) {
      setQuery('')
      setSelected(undefined)
      setExpanded(new Set())
      input.current?.focus()
    }
  }, [snapshot.open])
  useEffect(() => {
    if (!recording) return
    const composition = ui.observeComposition(document)
    const capture = (event) => {
      if (!controller.getSnapshot().recording || composition.guards(event) || event.getModifierState('AltGraph')) return
      const result = paletteKeyCapture(event)
      if (result.type === 'pass') return
      event.preventDefault()
      event.stopPropagation()
      if (result.type === 'modifier') controller.holdModifiers(result.modifiers)
      else if (!event.repeat) {
        if (result.type === 'binding') controller.captureBinding(result.binding)
        else controller.setRecording(false)
        setSelected(undefined)
      }
    }
    const release = (event) => {
      const result = paletteKeyCapture(event)
      if (result.type === 'modifier') controller.holdModifiers(result.modifiers)
    }
    const blur = () => controller.holdModifiers([])
    window.addEventListener('keydown', capture, true)
    window.addEventListener('keyup', release, true)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', capture, true)
      window.removeEventListener('keyup', release, true)
      window.removeEventListener('blur', blur)
      composition.dispose()
    }
  }, [controller, recording])
  useEffect(() => {
    // 指针选中的行已经在眼前，只有键盘和搜索换行时才滚动。
    if (pointerMoved.current) pointerMoved.current = false
    else list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [activeId, groups.length])
  if (!snapshot.open) return null
  const changeQuery = (value) => {
    setQuery(value)
    setSelected(undefined)
    setExpanded(new Set())
  }
  const changeKind = (value) => {
    if (value !== kind && (shortcut || value === 'shortcut')) setQuery('')
    controller.setKind(value)
    setSelected(undefined)
    setExpanded(new Set())
    input.current?.focus()
  }
  const expand = (group) => {
    setExpanded((old) => new Set([...old, group.id]))
    input.current?.focus()
  }
  const choose = (row) => {
    void controller.choose(row.id)
  }
  const key = (event) => {
    if (event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const index = indices.get(activeId) ?? -1
      if (rows.length)
        setSelected(
          rows[(index + (event.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length].id,
        )
    } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && query === '' && !captured) {
      event.preventDefault()
      changeKind(
        PALETTE_FILTERS[
          (PALETTE_FILTERS.indexOf(kind) + (event.key === 'ArrowRight' ? 1 : PALETTE_FILTERS.length - 1)) %
            PALETTE_FILTERS.length
        ],
      )
    } else if (
      event.key === 'Enter' &&
      active &&
      !(active.kind === 'command' && loading)
    ) {
      event.preventDefault()
      if (active.kind === 'more') {
        // 展开会重新分配其他分组的行数，按 id 记下本组第一个新出现的结果。
        setSelected(paletteFilter(searchable, query, kind).filter(row => row.kind === active.group.id)[active.group.items.length].id)
        expand(active.group)
      } else choose(active)
    } else if (!shortcut && event.key === 'Tab' && !event.shiftKey && query.trim()) {
      event.preventDefault()
      controller.compose(query)
    }
  }
  const hint = (keys, label, className = '') =>
    h('span', { className: `dwb-cmd-hint ${className}` }, h(ui.ShortcutKeys, { keys }), label)
  return h(
    ui.Modal,
    {
      open: true,
      onClose: controller.close,
      title: t('palette.title'),
      closeLabel: t('palette.close'),
      headless: true,
      shortcutModal: 'other',
      className: 'dwb-cmd-modal',
    },
    h(
      'div',
      { className: shortcut ? 'dwb-cmd dwb-cmd-shortcut-mode' : 'dwb-cmd' },
      h(
        'div',
        { className: 'dwb-cmd-search' },
        h('div', { className: recording ? 'dwb-cmd-entry dwb-cmd-capturing' : 'dwb-cmd-entry' },
          h(ui.Input, {
            ref: input,
            className: 'dwb-cmd-input',
            icon: h(ui.IconSearchOutlineRegular, { size: 16 }),
            'aria-label': t(recording ? 'palette.shortcutPress' : shortcut ? 'palette.shortcutSearch' : 'palette.search'),
            placeholder: pressed ? '' : t(recording ? 'palette.shortcutPress' : shortcut ? 'palette.shortcutSearch' : 'palette.placeholder'),
            value: query,
            readOnly: recording,
            onChange: (event) => changeQuery(event.target.value),
            onKeyDown: key,
            role: 'combobox',
            'aria-expanded': true,
            'aria-controls': 'dwb-cmd-listbox',
            'aria-autocomplete': 'list',
            'aria-activedescendant': active ? `dwb-cmd-result-${indices.get(active.id)}` : undefined,
          }),
          pressed ? h('span', { className: 'dwb-cmd-captured-keys', role: 'status' },
            h(ui.ShortcutKeys, { keys: pressed })) : null,
        ),
        shortcut ? h(
          ui.Button,
          {
            variant: 'ghost',
            className: 'dwb-cmd-keys',
            'aria-label': t('palette.shortcutByKeys'),
            'aria-pressed': recording,
            onMouseDown: (event) => event.preventDefault(),
            onClick: () => {
              changeQuery('')
              controller.setRecording(!recording)
              input.current?.focus()
            },
          },
          h(PaletteKeyboardIcon),
        ) : null,
        h(
          ui.Button,
          {
            variant: 'ghost',
            className: 'dwb-cmd-close',
            'aria-label': t('palette.close'),
            onClick: controller.close,
          },
          h(ui.IconCloseOutlineRegular, { size: 16 }),
        ),
      ),
      h(
        'div',
        { className: 'dwb-cmd-filters' },
        h(ui.SegmentedTabs, {
          size: 'sm',
          label: t('palette.title'),
          value: effectiveKind,
          onChange: changeKind,
          items: PALETTE_FILTERS.map((value) => ({
            id: `dwb-cmd-filter-${value}`,
            panelId: 'dwb-cmd-results',
            value,
            label: t(`palette.${value}`),
          })),
        }),
      ),
      h(
        'div',
        { className: 'dwb-cmd-status', role: 'status' },
        loading ? t('palette.loading') : null,
      ),
      !shortcut && snapshot.error
        ? h(
            'p',
            { className: 'dwb-cmd-message', role: 'alert' },
            t('palette.error'),
            ' ',
            h(
              ui.Button,
              {
                variant: 'ghost',
                onClick: () => {
                  void controller.open()
                },
              },
              t('palette.retry'),
            ),
          )
        : null,
      snapshot.notice
        ? h('p', { className: 'dwb-cmd-message', role: 'alert' }, snapshot.noticeDetail ?? t(`palette.${snapshot.notice}`))
        : null,
      h(
        'div',
        {
          ref: list,
          id: 'dwb-cmd-results',
          className: 'dwb-cmd-results',
          role: 'tabpanel',
          'aria-label': t('palette.title'),
        },
        h(
          'div',
          { id: 'dwb-cmd-listbox', className: 'dwb-cmd-list', role: 'listbox', 'aria-label': t('palette.title') },
          groups.map((group) =>
            h(
              'section',
              { key: group.id, role: 'group', 'aria-label': shortcut ? t('palette.shortcut') : undefined,
                'aria-labelledby': shortcut ? undefined : `dwb-cmd-group-${group.id}` },
              shortcut ? null : h(
                'div',
                { id: `dwb-cmd-group-${group.id}`, className: 'dwb-cmd-group-title' },
                t(`palette.${group.id === 'session' && !query ? 'recent' : group.id}`),
                h('span', { className: 'dwb-cmd-count' }, group.total),
              ),
              group.items.map((row) =>
                h(ResultRow, {
                  key: row.id, row, index: indices.get(row.id), selected: activeId === row.id, shortcut,
                  disabled: row.kind === 'command' && loading, point, controller, t, locale,
                }),
              ),
              group.total > group.items.length
                ? h(
                    ui.Button,
                    {
                      variant: 'ghost',
                      id: `dwb-cmd-result-${indices.get(`more:${group.id}`)}`,
                      className: 'dwb-cmd-more',
                      role: 'option',
                      'aria-selected': activeId === `more:${group.id}`,
                      onClick: () => expand(group),
                    },
                    h(ui.IconChevronDownOutlineRegular, { size: 14 }),
                    t('palette.more', { n: group.total }),
                  )
                : null,
            ),
          ),
        ),
        !rows.length && !loading
          ? h(
              'div',
              { className: pressed ? 'dwb-cmd-empty dwb-cmd-key-empty' : 'dwb-cmd-empty', role: pressed ? 'status' : undefined },
              t('palette.empty'),
              pressed ? h('small', null, t('palette.shortcutEmpty')) : h(
                ui.Button,
                {
                  variant: 'ghost',
                  onClick: () => {
                    changeQuery('')
                    changeKind(shortcut ? 'shortcut' : 'all')
                  },
                },
                t('palette.clear'),
              ),
            )
          : null,
        !shortcut && !snapshot.hasSession
          ? h('p', { className: 'dwb-cmd-message' }, t('palette.noSession'))
          : null,
      ),
      h(
        'footer',
        { className: 'dwb-cmd-footer' },
        (!shortcut || rows.length > 1) ? h(
          'span',
          { className: 'dwb-cmd-hint dwb-cmd-optional' },
          h(ui.IconChevronUpOutlineRegular, { size: 12 }),
          h(ui.IconChevronDownOutlineRegular, { size: 12 }),
          t('palette.select'),
        ) : null,
        active ? hint(['Enter'], paletteActionLabel(active, t)) : null,
        !shortcut && query.trim() ? hint(['Tab'], t('palette.compose')) : null,
        hint(['Esc'], t(recording ? 'palette.shortcutExit' : 'palette.close')),
        shortcut && editShortcuts
          ? h(
              ui.Button,
              {
                variant: 'ghost',
                className: 'dwb-cmd-edit',
                onClick: () => editShortcuts(active?.kind === 'shortcut' && !active.fixed ? active.label : undefined),
              },
              t('palette.shortcutEdit'),
            )
          : null,
      ),
    ),
  )
}

const PALETTE_CSS = `
.dwb-cmd-modal[role="dialog"] {
  padding: 0;
  display: flex;
  width: min(640px, calc(100vw - 24px));
  max-width: calc(100vw - 24px);
  max-height: calc(100dvh - 24px);
  overflow: hidden;
}
.dwb-cmd {
  display: flex;
  flex-direction: column;
  min-height: 0;
  max-height: calc(100dvh - 24px);
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  line-height: 20px;
}
.dwb-cmd-search {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  height: 44px;
  padding: 0 14px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
}
.dwb-cmd-entry {
  position: relative;
  display: flex;
  flex: 1;
  min-width: 0;
}
.dwb-cmd-input {
  flex: 1;
  min-width: 0;
  border: 0 !important;
  border-radius: 0 !important;
  outline: none !important;
  box-shadow: none !important;
  background: transparent !important;
}
.dwb-cmd-captured-keys kbd {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-inline-size: 18px;
  height: 19px;
  padding-inline: 4px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-xs);
  font-size: 12px;
}
.dwb-cmd-input input {
  width: 100%;
  min-width: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  outline: none;
  box-shadow: none;
}
.dwb-cmd .dwb-cmd-input input::placeholder {
  color: var(--dsw-alias-label-secondary);
  opacity: 1;
}
.dwb-cmd-captured-keys {
  position: absolute;
  display: flex;
  align-items: center;
  inset-block: 0;
  inset-inline-start: 32px;
  pointer-events: none;
}
.dwb-cmd-input svg,
.dwb-cmd-icon svg,
.dwb-cmd-more svg,
.dwb-cmd-hint svg {
  display: block;
}
.dwb-cmd-edit {
  margin-inline-start: auto;
  height: 24px !important;
  min-height: 0 !important;
  padding: 0 6px !important;
  font-size: 12px !important;
  color: var(--dsw-alias-label-secondary) !important;
  white-space: nowrap;
}
.dwb-cmd-keys,
.dwb-cmd-close {
  flex: none;
  width: 24px;
  min-width: 24px !important;
  height: 24px !important;
  padding: 0 !important;
}
.dwb-cmd-keys[aria-pressed="true"] {
  background: var(--dsw-alias-button-ghost-active-fill) !important;
  box-shadow: inset 0 0 0 1px var(--dsw-alias-button-ghost-active-border);
}
.dwb-cmd-capturing input {
  caret-color: transparent;
}
.dwb-cmd-filters {
  flex: none;
  padding: 8px 14px 4px;
}
.dwb-cmd-status:empty {
  display: none;
}
.dwb-cmd-status,
.dwb-cmd-message {
  margin: 0;
  padding: 6px 14px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.dwb-cmd-message button {
  height: 22px !important;
  min-height: 22px !important;
  padding: 0 6px !important;
  font-size: 12px !important;
}
.dwb-cmd-results {
  padding: 4px 6px 8px;
  overflow: auto;
  height: min(52dvh, 430px);
  scroll-padding: 4px;
}
.dwb-cmd-group-title {
  font-size: 12px;
  font-weight: 400;
  color: var(--dsw-alias-label-tertiary);
  margin: 10px 8px 2px;
  line-height: 18px;
}
.dwb-cmd-list > section:first-child > .dwb-cmd-group-title {
  margin-top: 4px;
}
.dwb-cmd-count {
  margin-inline-start: 6px;
  font-variant-numeric: tabular-nums;
}
.dwb-cmd-row {
  content-visibility: auto;
  contain-intrinsic-block-size: 34px;
  display: flex !important;
  align-items: center;
  justify-content: flex-start !important;
  gap: 10px;
  width: 100%;
  height: 34px !important;
  min-height: 34px !important;
  padding: 0 8px !important;
  border: 0 !important;
  border-radius: var(--dsw-radius-md);
  background: transparent;
  color: inherit !important;
  font: inherit !important;
  text-align: start;
}
.dwb-cmd-row:hover {
  background: transparent !important;
}
.dwb-cmd-row:focus-visible,
.dwb-cmd-more:focus-visible,
.dwb-cmd-edit:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -2px;
}
.dwb-cmd-row[aria-selected="true"],
.dwb-cmd-row[aria-selected="true"]:hover,
.dwb-cmd-more[aria-selected="true"] {
  background: var(--dsw-alias-interactive-bg-hover) !important;
}
.dwb-cmd-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 0;
  flex: none;
  color: var(--dsw-alias-label-secondary);
}
.dwb-cmd-name {
  flex: none;
  max-width: 60%;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 20px;
}
.dwb-cmd-shortcut-mode .dwb-cmd-name {
  flex: 1;
  max-width: none;
}
.dwb-cmd-detail {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
  line-height: 20px;
  color: var(--dsw-alias-label-tertiary);
}
.dwb-cmd-meta {
  flex: none;
  margin-inline-start: auto;
  max-width: 40%;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
  line-height: 20px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}
.dwb-cmd-waiting {
  color: var(--dsw-alias-state-warn-primary);
}
.dwb-cmd-more {
  display: flex !important;
  justify-content: flex-start !important;
  align-items: center;
  gap: 10px;
  height: 30px !important;
  min-height: 30px !important;
  padding: 0 8px !important;
  color: var(--dsw-alias-label-tertiary) !important;
  font-size: 12px !important;
}
.dwb-cmd-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 32px 8px;
  color: var(--dsw-alias-label-secondary);
}
.dwb-cmd-key-empty {
  flex-direction: column;
  gap: 4px;
}
.dwb-cmd-key-empty small {
  font-size: 12px;
}
.dwb-cmd-footer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 14px;
  min-height: 34px;
  flex: none;
  padding: 4px 14px;
  box-sizing: border-box;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.dwb-cmd-hint {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}
@media (max-width: 480px) {
  .dwb-cmd-detail,
  .dwb-cmd-optional {
    display: none;
  }
  .dwb-cmd-name {
    flex: 1;
    max-width: none;
  }
  .dwb-cmd-filters {
    padding-inline: 8px;
  }
  .dwb-cmd-filters [role="tablist"] {
    display: flex;
    overflow-x: auto;
  }
  .dwb-cmd-filters [role="tablist"] > [aria-hidden="true"] {
    display: none;
  }
  .dwb-cmd-filters [role="tab"] {
    flex: 1 0 auto;
    min-inline-size: 0;
    padding-inline: 2px !important;
    font-size: 12px !important;
    white-space: nowrap;
  }
  .dwb-cmd-filters [role="tab"][aria-selected="true"] {
    background: var(--dsw-alias-bg-layer-1);
    box-shadow: var(--dsw-elevation-soft);
  }
  .dwb-cmd-search {
    padding-inline: 10px;
  }
  .dwb-cmd-input input {
    font-size: 16px;
  }
  .dwb-cmd-footer {
    gap: 8px;
    padding-inline: 10px;
  }
}
`

/** Mount the entry point; index feeds are subscribed only during an open palette. */
export function applyCommandPalette(app) {
  const { ctx, t } = app
  const shortcuts = ctx.shortcuts
  let focusFrame,
    resolveFocus,
    navigationFrame,
    shortcutTarget,
    preparingShortcut = false,
    active = true
  const shortcutContext = () => {
    const target = shortcutTarget?.isConnected ? shortcutTarget : document.body
    const modal = [...document.querySelectorAll(ui.modalSelector)].findLast(node => !node.matches('.dwb-cmd-modal'))
    return {
      target,
      region: target?.closest('.xterm') ? 'terminal'
        : target?.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]') ? 'editable' : 'page',
      modal: modal ? modal.dataset.shortcutModal ?? 'other' : null,
    }
  }
  const currentTarget = () => {
    if (ctx.layout.panelInfo.getSnapshot().activePanelId !== null) return undefined
    const id = ctx.uiSession.adapter.current.getSnapshot()?.key
    const entry = ctx.sessions.list.getSnapshot().byId[id]
    if (!paletteHasMainSession(entry)) return undefined
    const binding = id ? ctx.sessions.binding(id) : undefined
    if (
      !binding ||
      binding.session.getSnapshot().openState !== 'open' ||
      ctx.sessions.subagentAddress(id) !== undefined
    )
      return undefined
    return { id, binding, running: binding.session.getSnapshot().running }
  }
  const navigate = (action) => {
    cancelAnimationFrame(navigationFrame)
    navigationFrame = requestAnimationFrame(() => {
      if (active && !controller.getSnapshot().open) action()
    })
  }
  const startSession = (prompt) =>
    navigate(() =>
      prompt === undefined
        ? ctx.uiWorkspace.startSession()
        : ctx.uiWorkspace.startSession(undefined, { prompt, whenDraftExists: 'append' }),
    )
  const directories = new WeakMap()
  let directory
  const sessionRows = () => {
    const byId = ctx.sessions.list.getSnapshot().byId
    const archived = ctx.workspaces.list.getSnapshot().archivedSessionIds
    const statuses = ctx.uiSession.sessionStatus.getSnapshot()
    const cached = directories.get(byId)
    if (cached && cached.archived === archived && cached.statuses === statuses) directory = cached
    else {
      const previous = new Map((cached ?? directory)?.rows.map(row => [row.name, row]))
      const rows = paletteSessionRows(Object.values(byId), archived, row => sessionStatusKey(row, statuses.get(row.id)), previous)
      directory = { archived, statuses, rows }
      directories.set(byId, directory)
    }
    return directory.rows
  }
  const controller = createPaletteController({
    target: currentTarget,
    entries: () => {
      const catalog = shortcuts.catalog.getSnapshot()
      const shortcut = (id) => catalog.find((row) => row.id === id)
      return {
        shortcuts: catalog,
        sessionRows: sessionRows(),
        actions: ['session.new', 'sidebar.left.toggle', 'sidebar.right.toggle'].flatMap((id) => {
          const entry = shortcut(id)
          return entry
            ? [
                {
                  id,
                  label: entry.label,
                  shortcut: entry,
                  requiresSession: id === 'sidebar.right.toggle',
                },
              ]
            : []
        }),
        rightEntries: ctx.sidebarRightTabs
          .guide()
          .map((entry) => ({
            ...entry,
            label: entry.title(),
            detail: entry.description?.() ?? '',
            shortcut: shortcut(
              entry.commandId ?? (entry.kind === 'terminal' ? 'terminal.new' : undefined),
            ),
          })),
        panels: ['sidebar.panellist', USAGE_PALETTE_SLOT]
          .flatMap(name => ctx.slots.entriesOfSlot(name))
          .map(({ options }) => ({
            id: options.id,
            label: (typeof options.label === 'function' ? options.label() : options.label) ?? options.id,
          })),
      }
    },
    watch: (refresh, reload, close) => {
      const disposers = [
        ctx.sessions.list.subscribe(refresh),
        ctx.workspaces.list.subscribe(refresh),
        ctx.uiSession.adapter.current.subscribe(refresh),
        ctx.layout.panelInfo.subscribe(refresh),
        ctx.uiSession.sessionStatus.subscribe(refresh),
        ctx.sidebarRightTabs.subscribe(refresh),
        ctx.slots.subscribe('sidebar.panellist', refresh),
        ctx.slots.subscribe(USAGE_PALETTE_SLOT, refresh),
        shortcuts.catalog.subscribe(refresh),
        ctx.remote.$on('commands/change', reload),
        ctx.on('connection/reset', close),
      ]
      return () => {
        for (const dispose of disposers.reverse()) dispose()
        directory = undefined
      }
    },
    commands: (target, signal) =>
      ctx.commandUi.candidates(target.binding.session, { query: '', position: 'leading', signal }),
    recording: active => shortcuts.recording(active),
    recordingError: error => ctx.logger.warn(error),
    describeBinding: binding => shortcuts.describeBinding(binding),
    fixedShortcuts: () => shortcuts.fixedCatalog?.getSnapshot() ?? [],
    watchFixedShortcuts: refresh => shortcuts.fixedCatalog?.subscribe(refresh),
    afterClose: () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    shortcutInvocation: (id) => {
      // The official shortcuts window has its own command in the catalog.
      if (id === 'shortcuts.open' && referenceStore()?.actions?.open) return { run: () => editShortcuts() }
      // The palette's own row can be selected explicitly. Native input remains paused.
      preparingShortcut = true
      try {
        return paletteShortcutInvocation(shortcuts, id, shortcutContext())
      } finally {
        preparingShortcut = false
      }
    },
    input: (target) => ctx.conversation.input.for(target.binding.ctx),
    focusInput: (target, input) =>
      new Promise((resolve) => {
        resolveFocus?.(false)
        cancelAnimationFrame(focusFrame)
        resolveFocus = resolve
        focusFrame = requestAnimationFrame(() => {
          resolveFocus = undefined
          const current =
            !controller.getSnapshot().open && currentTarget()?.binding === target.binding
          if (current) input.focus()
          resolve(current)
        })
      }),
    refused: (input, reason) => input.notify('info', t(`palette.${reason}`)),
    openSession: (id) => {
      ctx.uiWorkspace.openSession(id)
    },
    openPanel: (id) => {
      ctx.layout.selectPanel(id)
    },
    openRight: (kind) => {
      ctx.sidebarRight.openTab(kind)
    },
    openAction: (id) => {
      if (id === 'session.new') startSession()
      else if (id === 'sidebar.left.toggle') ctx.layout.toggleSidebar()
      else if (id === 'sidebar.right.toggle') ctx.sidebarRight.toggleExpanded()
    },
    startSession,
  })
  /** The official window stays the place to change keys. It has no public entry, so reach its store through its overlay. */
  const referenceStore = () => ctx.slots.entriesOfSlot('shell.overlay')
    .find(({ options }) => options.id === 'shortcuts')?.store?.create?.()
  const editShortcuts = (label) => {
    const store = referenceStore()
    controller.close()
    store?.actions?.open?.()
    if (label) store?.actions?.search?.(label)
  }
  const removeStyle = mountModuleStyle('dsh-workbench-command-palette', PALETTE_CSS)
  const disposers = [
    () => {
      active = false
      cancelAnimationFrame(focusFrame)
      cancelAnimationFrame(navigationFrame)
      resolveFocus?.(false)
      controller.close()
      removeStyle()
    },
  ]
  const keep = (dispose) => disposers.push(dispose)
  keep(
    ctx.effect(
      () =>
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register({ name: 'shell.overlay', id: 'dsh-workbench-command-palette' }, () =>
            h(PaletteDialog, { controller, app, editShortcuts: referenceStore()?.actions?.open ? editShortcuts : undefined }),
          ),
        ),
      '@miint-sunny/dsh-workbench/command-palette: dialog',
    ),
  )
  keep(
    ctx.effect(
      () =>
        ctx.slots.inject('sidebar.panellist.actions', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist.actions', id: 'dsh-workbench-command-palette', order: 40 },
            ({ onDismiss }) =>
              h(
                ui.MenuItemButton,
                {
                  icon: h(ui.IconSearchOutlineRegular, { size: 16 }),
                  onSelect: () => {
                    onDismiss()
                    queueMicrotask(() => {
                      if (active) {
                        shortcutTarget = document.activeElement
                        void controller.open()
                      }
                    })
                  },
                },
                t('palette.title'),
              ),
          ),
        ),
      '@miint-sunny/dsh-workbench/command-palette: menu',
    ),
  )
  keep(
    ctx.effect(
      () =>
        shortcuts.register({
          id: 'dsh-workbench.command-palette',
          label: () => t('palette.title'),
          aliases: [],
          // Desktop session.search owns Cmd+K. Use a distinct default without modifying the official command table.
          defaults: {
            'desktop:macos': { code: 'KeyP', modifiers: ['primary', 'shift'] },
            'desktop:windows': { code: 'KeyP', modifiers: ['primary', 'shift'] },
          },
          regions: ['page', 'editable'],
          modals: ['sidebar', 'other'],
          resolve: (context) => {
            const { open, recording } = controller.getSnapshot()
            return paletteShortcutEnabled(
              {
                region: context.region,
                modal: context.modal,
                ownDialog: !!context.target?.closest?.('.dwb-cmd-modal'),
              },
              open,
              recording && !preparingShortcut,
            )
              ? {
                  status: 'handled',
                  run: () => {
                    if (!controller.getSnapshot().open) shortcutTarget = context.target
                    void controller.toggle()
                  },
                }
              : { status: 'pass' }
          },
        }),
      '@miint-sunny/dsh-workbench/command-palette: shortcut',
    ),
  )
  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}

defineFeature('command-palette', { inject: PALETTE_INJECT, zh: PALETTE_ZH, en: PALETTE_EN, mount: applyCommandPalette })
