/** dsh-session-desk 的浏览器端：由 scripts/build-packs.mjs 从 src/client 生成，不要手改。 */
window.__ModuleLoader__.load({
  id: 'dsh-session-desk',
  factory: require => {
  'use strict'
  const React = require('react')
  const ReactDOM = require('react-dom')
  const ui = require('@deepseek-ai/dsh-client-ui-primitives')
  const { createElement: h, Fragment, useState, useEffect, useMemo, useRef, useCallback, useSyncExternalStore } = React
  // ---- src/client/package.js ----
  /** 网页端用到的包名。整包用这里的值；四个台打包时，scripts/build-packs.mjs 把 PACKAGE_NAME 换成各自的包名。 */

  /** 本包的包名：词典的命名空间，也是 DSH 登记插槽时记下的模块名。 */
  const PACKAGE_NAME = 'dsh-session-desk'

  /** 包名的最后一段，用在接口路径和 style 标记里。 */
  const PACKAGE_ID = PACKAGE_NAME.split('/').at(-1)

  /** 可能装着某一行的包：本包和合集。装合集时四个台是它的依赖，插件页只列合集。 */
  const ROW_PACKAGES = [PACKAGE_NAME, 'dsh-desks']

  /**
   * 登记一行在插件页上的配置页。插件页按装上的包名加行 id 找，所以每个可能装着它的包名各登记一次。
   * @param {object} ctx 客户端上下文。
   * @param {string} row 行 id，不带 dsh-workbench- 前缀。
   * @param {Function} component 配置页组件。
   * @returns {(() => void)[]} 每次登记的撤销函数。
   */
  function registerRowConfig(ctx, row, component) {
    return ROW_PACKAGES.map(name => ctx.slots.inject('plugins.row.config', () => ctx.slots.register(
      { name: 'plugins.row.config', key: `${name}#dsh-workbench-${row}`, locale: PACKAGE_NAME }, component)))
  }

  // ---- src/client/features.js ----
  /** 网页端怎么知道哪些行开着：问根行的 /api/dsh-workbench.features。只有 200（按回答更新）和 404（根行关了，按全关处理）会更新清单；网络错误、5xx、格式不对的答案都保留上一次的清单——窗口重新获得焦点等时机都会重读，偶发一次失败不该把各功能的界面撤掉、让官方界面跳回来。 */

  /** 功能清单接口的文档相对路径（和 DSH 网页端同源，带登录 cookie）。 */
  const FEATURES_PATH = `api/${PACKAGE_ID}.features`

  /** 用量主页挂载时发布给命令面板的入口。整包和小包共用这个槽位名。 */
  const USAGE_PALETTE_SLOT = 'dsh-workbench.usage.palette'

  /**
   * 发一条用户消息到会话（'queue'：会话运行中就排在这一轮后面）。收尾框的按钮和审阅页的「发送消息」共用。
   * @param {{ctx: object, t: Function}} app 入口上下文。
   * @param {string} sessionId 会话 id。
   * @param {string} text 消息文字。
   * @param {string} disconnectedKey 连接断开时用的词典键（各功能自己的「和 DSH 的连接已断开」）。
   * @param {string} [requestId] 需要从会话日志识别发送来源时提供，否则由 DSH 生成。
   * @returns {Promise<string | undefined>} 失败原因；成功时 undefined。
   */
  async function sendUserMessage(app, sessionId, text, disconnectedKey, requestId) {
    const session = app.ctx.sessions?.binding(sessionId)?.session
    if (session === undefined) return app.t(disconnectedKey)
    try {
      const result = await session.prompt([{ type: 'text', text }], 'queue', undefined, requestId)
      return result.ok ? undefined : (result.error?.message ?? app.t(disconnectedKey))
    } catch (error) {
      return error instanceof Error ? error.message : app.t(disconnectedKey)
    }
  }

  /**
   * 网页所在的操作系统，用 DSH 快捷键的平台名。网页端的平台判断都调它，不另写（test/platform.test.mjs 拦着）。
   * 读浏览器报的平台：DSH 桌面端在页面上标的 data-platform 和它一致，网页端没有那个标记。
   * @param {string} [platform] 浏览器报的平台，比如 MacIntel、Win32；不给时读 navigator.platform，测试里直接传。
   * @returns {'macos' | 'windows' | 'linux'} Mac、Windows 以外都算 linux。
   */
  function clientPlatform(platform = navigator.platform) {
    if (/Mac/.test(platform)) return 'macos'
    if (/Win/.test(platform)) return 'windows'
    return 'linux'
  }

  /**
   * path 在 root 之下时，给出它相对 root 的各段。`\` 和 `/` 都算分隔符，末尾的分隔符不算一段，所以 `C:\` 和 `/` 这样的根也能比。
   * 两边都是 Windows 写法（盘符或 UNC）时按 Windows 的规矩不分大小写比较，其余逐字比较。只比字符串，不解析 `.`、`..` 和符号链接。
   * 文件预览的「发布为页面」和检查点弹窗的子目录说明共用。
   * @param {string} root 上层目录。
   * @param {string} path 要判断的路径。
   * @returns {string[] | undefined} 相对 root 的各段，path 就是 root 时是空数组；不在 root 之下时 undefined。
   */
  function workbenchPathBelow(root, path) {
    const windows = value => /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/])/i.test(value)
    const fold = windows(root) && windows(path)
    const split = (value) => {
      const parts = value.split(/[\\/]/)
      while (parts.length > 1 && parts.at(-1) === '') parts.pop()
      return parts
    }
    const base = split(root)
    const parts = split(path)
    if (parts.length < base.length) return undefined
    for (let at = 0; at < base.length; at += 1) {
      if (fold ? parts[at].toLowerCase() !== base[at].toLowerCase() : parts[at] !== base[at]) return undefined
    }
    return parts.slice(base.length)
  }

  /**
   * 工作区目录的显示名（目录路径的最后一段，`/` 和 `\` 都算分隔；照 DSH workspaceTitleOf）。
   * @param {string | undefined} cwd 会话工作区目录。
   * @returns {string} 最后一段；没有目录时空串。
   */
  function sessionWorkspaceName(cwd) {
    if (typeof cwd !== 'string' || cwd === '') return ''
    const trimmed = cwd.replace(/[/\\]+$/, '')
    const at = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
    return trimmed.slice(at + 1)
  }

  /**
   * 当前在主对话区打开的会话（DSH ui-workspace 的 mainSessionId 同一个判据：列表条目的
   * retainedBy.mainView 引用计数大于 0）。
   * @param {Record<string, {id: string, retainedBy?: {mainView?: number}}>} byId 会话列表快照的 byId。
   * @returns {string | undefined} 会话 id；没有时 undefined。
   */
  function mainViewSessionId(byId) {
    if (typeof byId !== 'object' || byId === null) return undefined
    for (const [key, entry] of Object.entries(byId)) {
      if (entry && (entry.retainedBy?.mainView ?? 0) > 0) return entry.id ?? key
    }
    return undefined
  }

  /**
   * 列给用户选的会话（会话整理的「会话」页）：去掉 currentId 那个（给了时）、
   * 子智能体（origin === 'subagent'）、侧边对话（origin === 'side'，官方也不列进左侧栏）、已归档的和空白的，按最近活动从新到旧（updatedAt 相同按 id，
   * 照 DSH orderByRecency）；query 非空时按标题和工作区目录名过滤，不分大小写。
   * @param {{byId: Record<string, object>}} list 会话列表快照（ctx.sessions.list.getSnapshot()）。
   * @param {{currentId?: string, query?: string, archivedIds?: ReadonlySet<string> | readonly string[]}} options 不列的当前会话、搜索词和已归档集合。
   * @returns {object[]} 会话条目。
   */
  function listedSessions(list, { currentId, query, archivedIds } = {}) {
    if (typeof list !== 'object' || list === null) return []
    const archived = archivedIds instanceof Set ? archivedIds : new Set(archivedIds ?? [])
    const needle = typeof query === 'string' && query.trim() !== '' ? query.trim().toLowerCase() : ''
    const entries = Object.values(list.byId ?? {}).filter(entry => {
      if (!entry || typeof entry !== 'object') return false
      if (currentId !== undefined && entry.id === currentId) return false
      if (entry.origin === 'subagent' || entry.origin === 'side') return false
      if (entry.blank === true) return false
      if (archived.has(entry.id)) return false
      if (needle === '') return true
      const title = typeof entry.displayTitle === 'string' ? entry.displayTitle.toLowerCase() : ''
      return title.includes(needle) || sessionWorkspaceName(entry.cwd).toLowerCase().includes(needle)
    })
    return entries.sort((a, b) => (a.updatedAt !== b.updatedAt ? b.updatedAt - a.updatedAt : (a.id < b.id ? -1 : 1)))
  }

  /**
   * 会话一行右侧的状态词键。只用 DSH 的词（进行中、等待审批、等待回答、计划待审）；等待类
   * 优先于进行中，已完成不写。纯函数，词由调用方过词典（词条在 copy.js）。
   * @param {{running?: boolean}} entry 会话列表条目（running 是 status 没有时的后备）。
   * @param {{running?: boolean, pendingInteraction?: {kind?: string}} | undefined} sessionStatus ctx.uiSession.sessionStatus 里这个会话的状态。
   * @returns {'session.status.approval' | 'session.status.planReview' | 'session.status.question' | 'session.status.running' | undefined} 词典键；没有要写的状态时 undefined。
   */
  function sessionStatusKey(entry, sessionStatus) {
    const kind = sessionStatus?.pendingInteraction?.kind
    if (kind === 'approval') return 'session.status.approval'
    if (kind === 'plan-review') return 'session.status.planReview'
    if (kind === 'question') return 'session.status.question'
    if (sessionStatus?.running ?? entry?.running) return 'session.status.running'
    return undefined
  }

  /**
   * 方向键、Home、End 是否由本插件处理。已处理过的事件、输入法组合输入和带修饰键的组合留给宿主、系统和输入法。
   * @param {object} event 键盘事件。
   * @returns {boolean} 是不带修饰键的普通按键时为 true。
   */
  function isPlainKey(event) {
    return !(event.defaultPrevented || event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229
      || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
  }

  /** 两个 id 集合是否相同（顺序无关）。 */
  function sameIds(left, right) {
    if (left.size !== right.size) return false
    for (const id of left) if (!right.has(id)) return false
    return true
  }

  /**
   * 建一个功能开关的读取器。load 读一次并通知订阅者；内容没变不通知。
   * @returns {{load: (options?: {fresh?: boolean}) => Promise<void>, has: (id: string) => boolean, subscribe: (listener: () => void) => () => void}} 读取器。
   */
  function createFeatureStore() {
    let ids = new Set()
    const listeners = new Set()
    // 重连后只接受最新请求。新请求失败时保留原清单，不应用断线前的回答。
    let inFlight, requested = 0
    const changed = () => { for (const listener of listeners) listener() }
    /**
     * 读一次清单。
     * @param {{fresh?: boolean}} [options] fresh 为 true 是重连、插件清单变化这类要求拿到新版本的读取：不并入在途的那一次
     *   （它拿到的可能是变化前的清单，也可能失败）。其余读取并入在途的那一次。
     */
    const load = ({ fresh = false } = {}) => {
      if (inFlight !== undefined && !fresh) return inFlight
      const mine = ++requested
      const pending = (async () => {
        let next
        try {
          const response = await fetch(FEATURES_PATH, { credentials: 'same-origin' })
          if (response.status === 404) {
            // 根行被关了，路由不在：按全关处理。
            next = new Set()
          } else if (response.ok) {
            const body = await response.json()
            if (typeof body !== 'object' || body === null || !Array.isArray(body.features)) return
            if (body.features.some(item => typeof item?.id !== 'string' || !item.id.trim())) return
            next = new Set(body.features.map(item => item.id))
          } else {
            // 5xx 等别的状态：保留上一次的清单。
            return
          }
        } catch {
          // 网络错误：保留上一次的清单。
          return
        }
        if (mine !== requested) return
        if (sameIds(ids, next)) return
        ids = next
        changed()
      })()
      inFlight = pending
      // 重叠的读取里先结束的那一次不清掉后一次的在途标记。
      const settled = () => { if (inFlight === pending) inFlight = undefined }
      pending.then(settled, settled)
      return pending
    }
    return {
      load,
      has: (id) => ids.has(id),
      subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    }
  }

  /**
   * 窗口回到前台（focus 或 visibilityState === 'visible'）时触发一次刷新，合并同一次切换中连续派发的双事件，
   * 且隐藏时不触发。返回注销函数。
   * @param {() => void} reload 刷新回调。
   * @param {number} [minGapMs] 连续事件的去重窗口（毫秒），默认 500。
   * @returns {() => void} 注销函数。
   */
  function mountWindowFocusReload(reload, minGapMs = 500) {
    if (typeof window === 'undefined' || typeof document === 'undefined') return () => {}
    let lastAt = -Infinity
    const trigger = () => {
      if (document.visibilityState === 'hidden') return
      const now = Date.now()
      if (now - lastAt < minGapMs) return
      lastAt = now
      reload()
    }
    const reset = () => { lastAt = -Infinity }
    const onVisible = () => {
      if (document.visibilityState === 'hidden') reset()
      else if (document.visibilityState === 'visible') trigger()
    }
    window.addEventListener('blur', reset)
    window.addEventListener('focus', trigger)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('blur', reset)
      window.removeEventListener('focus', trigger)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }

  /**
   * 顺序执行一组挂载函数（每个返回撤销函数）；其中任一步同步抛错时，逆序撤销前面已经成功的步骤，
   * 再把原错抛回给调用方（如 reconcileFeatures），避免残留样式、事件定义或插槽。
   * @param {object} app 传给每个挂载函数的入口上下文。
   * @param {...((app: object) => () => void)} mounts 按顺序执行的挂载函数。
   * @returns {() => void} 逆序撤销所有步骤的函数。
   */
  function mountSequence(app, ...mounts) {
    const disposers = []
    try {
      for (const mount of mounts) disposers.push(mount(app))
    } catch (error) {
      while (disposers.length > 0) {
        try { disposers.pop()?.() } catch { /* 回滚清理失败不掩盖原始挂载错误 */ }
      }
      throw error
    }
    return () => disposeFeatures(disposers)
  }

  function disposeFeatures(disposers) {
    let failure
    while (disposers.length > 0) {
      try { disposers.pop()?.() } catch (error) { failure ??= error }
    }
    if (failure) throw failure
  }

  /**
   * 把已挂的界面对齐当前清单：新出现的行挂上（apply 返回撤销函数），消失的行撤掉，
   * 撤掉又出现的重挂。一行抛错只影响它自己：记到控制台，排在后面的行照常处理。挂载抛错的行
   * 记成已挂（撤销是空操作），清单不变时不重试，免得同一段副作用反复执行。不碰 ctx。
   * @param {Map<string, () => void>} mounted 已挂的行：id → 撤销函数（调用方持有，会被增删）。
   * @param {(id: string) => boolean} has 某行现在开没开。
   * @param {Record<string, (app: object) => () => void>} ui 各行的挂载函数。
   * @param {object} app 传给挂载函数的入口上下文。
   * @returns {void}
   */
  function reconcileFeatures(mounted, has, ui, app) {
    for (const [id, apply] of Object.entries(ui)) {
      if (has(id)) {
        if (mounted.has(id)) continue
        try {
          mounted.set(id, apply(app))
        } catch (error) {
          console.error(`dsh-workbench: ${id} failed to mount`, error)
          mounted.set(id, () => {})
        }
      } else if (mounted.has(id)) {
        const dispose = mounted.get(id)
        mounted.delete(id)
        try {
          dispose()
        } catch (error) {
          console.error(`dsh-workbench: ${id} failed to unmount`, error)
        }
      }
    }
  }

  /** 各功能行的挂载函数，按登记顺序挂上：行 id → 挂载函数。 */
  const FEATURE_UI = {}
  /** 各功能要的 DSH 服务和中英文词典，登记时并进来，由入口（main.js）一次注入和注册。 */
  const FEATURE_INJECT = new Set()
  const FEATURE_COPY = { zh: {}, en: {} }

  /**
   * 登记一个功能行的网页部分，写在这个功能最后一个模块的末尾。
   * @param {string} id 行 id，不带 dsh-workbench- 前缀。
   * @param {{ mount: (app: object) => () => void, inject?: string[], zh?: Record<string, string>, en?: Record<string, string> }} feature
   *   挂载函数（返回撤销函数）、要的 DSH 服务、词典。
   */
  function defineFeature(id, { mount, inject = [], zh = {}, en = {} }) {
    FEATURE_UI[id] = mount
    for (const service of inject) FEATURE_INJECT.add(service)
    Object.assign(FEATURE_COPY.zh, zh)
    Object.assign(FEATURE_COPY.en, en)
  }

  /** 仅协调工作台内部的 Esc 处理，保留宿主停止快捷键。 */
  const dismissedPreviewEvents = new WeakSet()

  // ---- src/client/style.js ----
  /** dsh-workbench 网页端的样式。颜色用 DSH 的 --dsw-alias-* 变量（跟随深浅色），任务条的位置和宽度照官方 TodoPanel 的算法。 */

  const CSS = `
  .dwb-select-field{display:grid;gap:6px;min-width:0}
  .dwb-select-field>span:last-child{display:block;min-width:0}
  .dwb-select-trigger{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;min-height:36px;padding:0 14px;border:0;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font:inherit;cursor:pointer}
  .dwb-select-trigger>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .dwb-select-trigger>svg{flex:none}
  .dwb-select-trigger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-select-trigger:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}

  .dwb-row-sep{flex:none;width:2px;height:2px;margin:0 8px;border-radius:50%;background:var(--dsw-alias-label-caption)}
  .dwb-row-summary{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--dsh-content-font-size-secondary,13px);line-height:calc(24px + var(--dsh-content-font-delta,0px))}
  .dwb-row-summary[data-error]{color:var(--dsw-alias-state-error-primary)}
  .dwb-row-suffix{flex:none;display:inline-flex;align-items:center;margin-left:8px}

  .dwb-wrapup-close{flex:none;margin:-3px -3px -3px 0}
  .dwb-wrapup-other{display:grid;grid-template-columns:minmax(0,1fr);align-items:center;min-width:0;border-radius:var(--dsw-radius-md);font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}
  .dwb-wrapup-other input{grid-area:1/1;min-width:0;width:100%;height:36px;padding:0;padding-inline:10px 42px;border:0;outline:0;background:transparent;color:inherit;font:inherit}
  .dwb-wrapup-other input::placeholder{color:var(--dsw-alias-label-secondary)}
  .dwb-wrapup-other button{grid-area:1/1;justify-self:end;margin-inline-end:4px;display:grid;place-items:center;width:28px;height:28px;padding:0;border:0;border-radius:var(--dsw-radius-sm);color:inherit;background:transparent;cursor:pointer}
  .dwb-wrapup-other button:disabled{color:var(--dsw-alias-label-tertiary);cursor:default;pointer-events:none}
  .dwb-wrapup-other:focus-within{background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-wrapup-other:has(input:focus),.dwb-wrapup-other button:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
  @media (hover:hover){.dwb-wrapup-other:hover,.dwb-wrapup-other button:enabled:hover{background:var(--dsw-alias-interactive-bg-hover)}}
  .dwb-wrapup-results{list-style:none;margin:0;padding:0;display:grid;gap:2px}
  .dwb-wrapup-res{display:flex;align-items:center;gap:8px;width:100%;min-height:28px;padding:2px 10px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;text-align:left}
  .dwb-wrapup-res-ico{display:grid;flex:none;place-items:center;width:16px;height:16px;color:var(--dsw-alias-label-tertiary)}
  .dwb-wrapup-res-title{flex:0 1 auto;min-width:0;overflow-wrap:anywhere}
  .dwb-wrapup-res-detail{flex:1 1 0;min-width:0;overflow-wrap:anywhere;color:var(--dsw-alias-label-tertiary)}
  .dwb-wrapup-res-go{display:grid;flex:none;place-items:center;width:16px;height:16px;color:var(--dsw-alias-label-caption)}
  .dwb-wrapup-res[data-open]{cursor:pointer;text-decoration:none}
  .dwb-wrapup-res[data-open]:hover{background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-wrapup-res[data-open]:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
  .dwb-next-keys{margin-left:6px;flex:none;color:inherit;opacity:.55}
  .dwb-wrapup-note{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);display:flex;gap:6px;align-items:center}
  .dwb-wrapup-note[data-tone=error]{color:var(--dsw-alias-state-error-primary)}
  .dwb-linklike{color:var(--dsw-alias-link);cursor:pointer;background:none;border:none;padding:0;font:inherit}
  .dwb-linklike:disabled{opacity:.4;cursor:default}
  .dwb-notify-page{display:grid;gap:14px;padding:18px 24px 22px}
  .dwb-notify-group{display:grid;gap:8px;justify-items:start}
  .dwb-notify-group>h4{margin:0;font-size:14px;font-weight:500;color:var(--dsw-alias-label-primary);justify-self:stretch}
  .dwb-notify-hint{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);margin:0;justify-self:stretch;display:grid;gap:2px}
  .dwb-notify-info{background:var(--dsw-alias-interactive-bg-hover);border-radius:var(--dsw-radius-lg);padding:10px 12px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
  `

  /** 把样式挂到文档上；返回移除函数。 */
  function mountStyle(ctx) {
    ctx.effect(() => {
      const style = document.createElement('style')
      style.dataset.plugin = PACKAGE_ID + '-shared'
      style.textContent = CSS
      document.head.appendChild(style)
      return () => { style.remove() }
    }, 'dsh-workbench: styles')
  }

  /**
   * 把一个功能行的样式挂到文档上，各功能行挂载时用；没有 document 的环境（node 里的测试）什么也不做。
   * @param {string} plugin style 元素的 data-plugin，例如 dsh-workbench-turn-nav。
   * @param {string} css 样式文字。
   * @returns {() => void} 移除函数。
   */
  function mountModuleStyle(plugin, css) {
    if (typeof document === 'undefined') return () => {}
    const style = document.createElement('style')
    style.dataset.plugin = plugin
    style.textContent = css
    document.head.appendChild(style)
    return () => { style.remove() }
  }

  // ---- src/client/copy.js ----
  /** 几个功能共用的界面文字：设置表单和会话状态。状态词照 DSH 的词典；各功能自己的文字写在各自的模块里。 */
  const SHARED_ZH = {
    'form.save': '保存',
    'form.saving': '正在保存…',
    'form.saveFailed': '保存失败：{message}',
    'form.readOnly': '本部署的设置为只读。',
    'session.status.running': '进行中',
    'session.status.approval': '等待审批',
    'session.status.planReview': '计划待审',
    'session.status.question': '等待回答',
  }

  const SHARED_EN = {
    'form.save': 'Save',
    'form.saving': 'Saving…',
    'form.saveFailed': 'Save failed: {message}',
    'form.readOnly': 'This deployment stores settings read-only.',
    'session.status.running': 'Running',
    'session.status.approval': 'Waiting for approval',
    'session.status.planReview': 'Plan awaiting review',
    'session.status.question': 'Waiting for answer',
  }

  // 占位符后面的数量词组。动词和代词要跟着数量一起变，长词组优先。
  const CLIENT_SINGULAR = {
    days: 'day', 'active days': 'active day', 'baseline days': 'baseline day', 'metric deviations': 'metric deviation',
    items: 'item', tokens: 'token', requests: 'request', sessions: 'session', turns: 'turn', times: 'time',
    'unpriced models': 'unpriced model', 'heartbeat wake-ups': 'heartbeat wake-up', metrics: 'metric',
    anomalies: 'anomaly', compactions: 'compaction', retries: 'retry', minutes: 'minute', hours: 'hour',
    comments: 'comment', files: 'file', 'more files': 'more file', commits: 'commit', 'commits are': 'commit is',
    'files have': 'file has', 'files are': 'file is', 'items were': 'item was', options: 'option',
    'sessions to their': 'session to its', 'local resources': 'local resource', 'more approvals': 'more approval',
    lines: 'line', characters: 'character', bytes: 'byte', versions: 'version', scripts: 'script',
    stylesheets: 'stylesheet', images: 'image', tools: 'tool', entries: 'entry',
    'show exceptions': 'show exception', 'exact tool names': 'exact tool name',
    'new-tool calls': 'new-tool call', 'in-flight correlations': 'in-flight correlation',
    'items cannot be reliably estimated and were': 'item cannot be reliably estimated and was',
    models: 'model', 'App models': 'App model', 'models in the built-in catalog are': 'model in the built-in catalog is',
    differences: 'difference', changes: 'change', 'field changes': 'field change', 'custom values': 'custom value',
    'comparable days': 'comparable day',
  }
  // 只认数量字段，例如 “{protocol} requests” 里的协议名不作数量处理。
  const CLIENT_COUNT_FIELDS = 'n|N|count|t|skipped|calls|pending|bytes|scripts|styles|images|models|changes|days|minutes|tokens|requests|sessions|value|median'
  const CLIENT_COUNT = new RegExp(`\\{(${CLIENT_COUNT_FIELDS})\\} (${Object.keys(CLIENT_SINGULAR).sort((a, b) => b.length - a.length).join('|')})\\b`, 'g')
  const CLIENT_PLURALS = new Intl.PluralRules('en')

  /**
   * DSH 只替换占位符。给词典补上各个数量独立选择的单数形式，中文在同一键上复用原句。
   * 只改模板，避免误改标题、模型名等参数。返回包装 DSH 词典函数的函数。
   */
  function clientCountForms({ zh, en }) {
    const counts = new Map()
    for (const [key, template] of Object.entries(en)) {
      const forms = [key], fields = []
      for (const [phrase, field, plural] of template.matchAll(CLIENT_COUNT)) {
        fields.push(field)
        for (const form of forms.slice()) {
          const single = form + '.one-' + field
          zh[single] = zh[key]
          en[single] = en[form].replace(phrase, `{${field}} ${CLIENT_SINGULAR[plural]}`)
          forms.push(single)
        }
      }
      if (fields.length) counts.set(key, fields)
    }
    return translate => (key, values) => {
      let form = key
      for (const field of counts.get(key) ?? []) {
        if (CLIENT_PLURALS.select(Number(values?.[field])) === 'one') form += '.one-' + field
      }
      return translate(form, values)
    }
  }

  function registerClientCopy(ctx, namespace, messages, label) {
    const bind = clientCountForms(messages)
    ctx.effect(() => ctx.locale.register(namespace, messages), label)
    return bind(ctx.locale.bind(namespace))
  }

  /**
   * 设置页 ui.SettingsForm 的 labels：保存、保存中、保存失败、只读四条各页共用（form.*），「设置暂不可用」各页自己给。
   * @param {Function} t 词典函数（app.t）。
   * @param {string | undefined} failed 保存失败的原因；没失败时 undefined。
   * @param {string} unavailableKey 这一页「设置暂不可用」的词典键。
   * @returns {{save: string, saving: string, saveFailed: string, readOnly: string, unavailable: string}} labels。
   */
  function settingsFormLabels(t, failed, unavailableKey) {
    return {
      save: t('form.save'), saving: t('form.saving'),
      saveFailed: failed === undefined ? '' : t('form.saveFailed', { message: failed }),
      readOnly: t('form.readOnly'), unavailable: t(unavailableKey),
    }
  }

  // ---- src/client/controls.js ----
  /** 设置页同款下拉菜单，选择后恢复触发按钮焦点。触发按钮的读屏名称是设置名加当前选的值。 */
  function WorkbenchSelect({ label, value, options, onChange, disabled = false }) {
    const [open, setOpen] = useState(false)
    const id = React.useId()
    const valueId = `${id}-value`
    return h(
      'div',
      { className: 'dwb-select-field' },
      h('span', { id }, label),
      h(ui.Menu, {
        open: open && !disabled,
        onClose: () => setOpen(false),
        items: options,
        selectedId: value,
        onSelect: (next) => {
          onChange(next)
          setOpen(false)
        },
        portal: true,
        autoFocus: true,
        minWidthFromAnchor: true,
        anchor: h(
          'button',
          {
            type: 'button',
            className: 'dwb-select-trigger',
            'aria-labelledby': `${id} ${valueId}`,
            'aria-haspopup': 'menu',
            'aria-expanded': open && !disabled,
            disabled,
            onClick: () => setOpen((current) => !current),
          },
          h('span', { id: valueId }, options.find((option) => option.id === value)?.label ?? value),
          h(ui.IconChevronDownOutlineRegular, { size: 16 }),
        ),
      }),
    )
  }

  /** 复用对话日期模板；记录列表保留月日，时间与对话一样使用 24 小时制。 */
  function workbenchClock(time, t, now = Date.now()) {
    const date = new Date(time)
    const params = { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate() }
    const day = t(
      date.getFullYear() === new Date(now).getFullYear() ? 'clock.md' : 'clock.ymd',
      params,
    )
    const clock = [date.getHours(), date.getMinutes()]
      .map((value) => String(value).padStart(2, '0'))
      .join(':')
    return `${day} ${clock}`
  }

  /** 使用官方折叠行；Escape 收起当前区块并把焦点放回标题。 */
  function WorkbenchDisclosure({ title, children, ...props }) {
    const [open, setOpen] = useState(false)
    const root = useRef(null)
    return h(
      'div',
      {
        ref: root,
        onKeyDown: (event) => {
          if (event.key !== 'Escape' || !open) return
          event.stopPropagation()
          setOpen(false)
          root.current?.querySelector('[data-disclosure-row]')?.focus()
        },
      },
      h(
        ui.DisclosureRow,
        {
          ...props,
          title,
          icon: h(ui.IconChevronRightOutlineRegular, { size: 14 }),
          open,
          expandable: true,
          expandOnRowClick: true,
          onToggle: () => setOpen((current) => !current),
        },
        children,
      ),
    )
  }

  /**
   * 工具行折叠时标题后面的部分，照 DSH 自己的工具行（rc.3 的 ToolRow、TeamCommandRow）：先一个读屏不念的
   * 分隔点，再接摘要，摘要过长时省略号截断。摘要为空时整段不出，标题后面也不留分隔点。
   * @param {unknown} summary 摘要：文字或元素。
   * @param {{error?: boolean, suffix?: unknown}} [options] error 为真时摘要用出错的颜色；suffix 是摘要后面
   *   不参与截断的元素（例如「打开」按钮）。
   * @returns {unknown} 交给 ui.DisclosureRow 的 collapsedContent；摘要为空时是 undefined。
   */
  function toolRowSummary(summary, { error = false, suffix } = {}) {
    if (summary === undefined || summary === null || summary === '') return undefined
    return h(Fragment, null,
      h('span', { className: 'dwb-row-sep', 'data-shimmer-decoration': true, 'aria-hidden': true }),
      h('span', { className: 'dwb-row-summary', 'data-error': error ? '' : undefined }, summary),
      suffix === undefined ? null : h('span', { className: 'dwb-row-suffix' }, suffix))
  }

  // ---- src/client/attention-model.js ----

  /** Project only the interaction currently selected by the official Session status owner. */
  function createAttentionStore(read, now = Date.now) {
    let snapshot = { phase: 'loading', rows: [] }, tracked = new Map(), generation, established = false, suspended = false, order = 0
    let unconfirmed = new Map()
    const listeners = new Set()
    const publish = (phase, rows) => {
      const keys = ['id', 'key', 'kind', 'title', 'cwd', 'child', 'parentId', 'receivedAt', 'unconfirmed']
      if (phase === snapshot.phase && rows.length === snapshot.rows.length
        && rows.every((row, i) => keys.every(key => row[key] === snapshot.rows[i][key]))) return
      snapshot = { phase, rows }
      for (const listener of listeners) listener()
    }
    return {
      getSnapshot: () => snapshot,
      subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) },
      update: () => {
        const value = read()
        const connected = value.connected && value.generation !== undefined
        if (!connected || !value.ready) {
          if (established && !suspended) unconfirmed = new Map(snapshot.rows.map(row => [row.id, row]))
          suspended = true
          publish(!connected && established ? 'offline' : 'loading', snapshot.rows)
          return
        }
        const baseline = !established || suspended || generation !== value.generation
        if (baseline) { if (established && !suspended) unconfirmed = new Map(snapshot.rows.map(row => [row.id, row])); tracked = new Map(); order = 0 }
        const synchronizing = baseline || unconfirmed.size > 0
        const archived = new Set(value.archivedIds), next = new Map(), rows = []
        const ids = new Set([...value.list.ids, ...value.statuses.keys()])
        for (const id of ids) {
          const pending = value.statuses.get(id)?.pendingInteraction
          if (!pending || !['approval', 'question', 'plan-review'].includes(pending.kind) || archived.has(id)) continue
          const entry = value.list.byId[id]
          const address = !entry || entry.origin === 'subagent' ? value.addressFor(id) : undefined
          const parentId = address?.parentSessionId ?? (entry?.origin === 'subagent' ? entry.parentSessionId : undefined)
          const parent = parentId === undefined ? undefined : value.list.byId[parentId]
          if (!entry && !parent || parentId !== undefined && archived.has(parentId)) continue
          const previous = tracked.get(id)
          const observation = previous?.key === pending.key ? previous : { key: pending.key, order: order++, receivedAt: synchronizing ? null : now() }
          unconfirmed.delete(id)
          next.set(id, observation)
          rows.push({ id, key: pending.key, kind: pending.kind, title: entry?.displayTitle ?? null,
            cwd: entry?.cwd ?? parent?.cwd ?? '', child: entry?.origin === 'subagent' || address !== undefined,
            parentId, receivedAt: observation.receivedAt, order: observation.order })
        }
        rows.sort((left, right) => left.order - right.order)
        tracked = next; generation = value.generation; established = true; suspended = false
        for (const [id, old] of unconfirmed) {
          if (archived.has(id) || old.parentId && archived.has(old.parentId) || !value.list.byId[id] && !(old.parentId && value.list.byId[old.parentId])) unconfirmed.delete(id)
        }
        publish(unconfirmed.size ? 'syncing' : 'ready', [...rows, ...[...unconfirmed.values()].map(row => ({ ...row, unconfirmed: true }))])
      },
    }
  }

  /** Filter without changing the official interaction order or unread marks. */
  function attentionFilter(rows, { kind = 'all', query = '', childTitle = 'Subagent request' } = {}) {
    const needle = query.trim().toLowerCase()
    return rows.filter(row => (kind === 'all' || kind === row.kind)
      && organizeSearchMatch(row.title ?? (row.child ? childTitle : ''), row.cwd, needle))
  }

  /** Choose the next still-pending visible Session; unknown or disconnected state cannot navigate. */
  function attentionNext(snapshot, currentId, filter) {
    if (snapshot.phase !== 'ready' && snapshot.phase !== 'syncing') return undefined
    const rows = attentionFilter(snapshot.rows, filter).filter(row => !row.unconfirmed)
    return rows[(rows.findIndex(row => row.id === currentId) + 1) % rows.length]?.id
  }

  /** Dictionary key for why attentionNext found nothing; a state that is not ready never claims the list is empty. */
  function attentionNextNotice(snapshot) {
    if (snapshot.phase !== 'ready') return 'attention.unavailable'
    return snapshot.rows.length ? 'attention.noMatch' : 'attention.empty'
  }

  // ---- src/client/attention.js ----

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
  function applyAttention(app) {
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

  // ---- src/client/command-palette-model.js ----

  /** 只缓存显示所需的字段。目录快照改变时，未变化的行仍可沿用检索文本和渲染结果。 */
  function paletteSessionRows(sessions, archivedIds, statusOf = row => row.status, previous = new Map()) {
    const archived = new Set(archivedIds)
    const rows = []
    for (const row of sessions) {
      if (row.origin === 'subagent' || row.origin === 'side' || row.blank || archived.has(row.id)) continue
      const cached = previous.get(row.id)
      const status = statusOf(row), updatedAt = row.updatedAt ?? 0, search = row.cwd ?? ''
      rows.push(cached && cached.status === status && cached.updatedAt === updatedAt && cached.label === row.displayTitle && cached.search === search
        ? cached
        : { id: 'session:' + row.id, kind: 'session', name: row.id, label: row.displayTitle,
          updatedAt, status, detail: sessionWorkspaceName(search), search })
    }
    return rows
  }

  /** Build a directory without retaining or opening any session. */
  function paletteItems({
    commands = [],
    sessions = [],
    archivedIds = [],
    sessionRows,
    actions = [],
    rightEntries = [],
    panels = [],
    hasSession = true,
  }) {
    return [
      ...(hasSession ? commands : []).map((row) => ({
        id: `command:${row.name}`,
        kind: 'command',
        name: row.name,
        label: row.label ?? `/${row.name}`,
        detail: row.description ?? '',
      })),
      ...(sessionRows ?? paletteSessionRows(sessions, archivedIds)),
      ...actions
        .filter((row) => hasSession || !row.requiresSession)
        .map((row) => ({
          ...row,
          id: `action:${row.id}`,
          name: row.id,
          kind: 'action',
          detail: row.detail ?? '',
        })),
      ...(hasSession ? rightEntries : []).map((row) => ({
        ...row,
        id: `right:${row.providerId}:${row.id}`,
        kind: 'right',
        name: row.kind,
        detail: row.detail ?? '',
      })),
      ...panels.map((row) => ({
        ...row,
        id: `panel:${row.id}`,
        kind: 'panel',
        name: row.id,
        detail: row.detail ?? '',
      })),
    ]
  }

  const PALETTE_GROUP_ORDER = ['session', 'action', 'right', 'panel', 'command']
  const PALETTE_FILTERS = ['all', 'session', 'action', 'interface', 'command', 'shortcut']

  /**
   * The shortcut tab lists every command, then the read-only fixed keys. Held modifiers narrow to the rows
   * that use them; a pressed combination narrows to its matches.
   */
  function paletteShortcutItems(catalog, fixed, captured, held) {
    const rows = [
      ...catalog.map((shortcut) => ({ shortcut, fixed: false })),
      ...fixed.map((shortcut) => ({ shortcut, fixed: true })),
    ]
    if (held) return rows.filter(({ shortcut }) => held.every((key) => shortcut.keys?.includes(key))).map(paletteShortcutRow)
    if (!captured) return rows.map(paletteShortcutRow)
    const conflicts = new Set(captured.conflicts)
    return rows.filter(({ shortcut }) => conflicts.has(shortcut.id)).map(paletteShortcutRow)
  }

  /** Commands a text search in the overview can also run: those not already listed as an action or a sidebar entry. */
  function paletteSearchableCommands(catalog, items) {
    const listed = new Set(items.flatMap((row) => (row.shortcut ? [row.shortcut.id] : [])))
    return catalog.filter((row) => !listed.has(row.id)).map((shortcut) => paletteShortcutRow({ shortcut, fixed: false }))
  }

  function paletteShortcutRow({ shortcut, fixed }) {
    return { id: `shortcut:${shortcut.id}`, name: shortcut.id, label: shortcut.label,
      kind: 'shortcut', detail: '', shortcut, fixed }
  }

  /**
   * What a key means while the shortcut tab listens for keys. Tab, Enter and the arrows still move through the
   * list and Esc stops listening. Every other key is a query, and a modifier on its own reports what is held.
   */
  function paletteKeyCapture(event) {
    const { key, code, ctrlKey, altKey, shiftKey, metaKey } = event
    if (event.isComposing || event.keyCode === 229 || !code || key === 'AltGraph' || key === 'Process') return { type: 'pass' }
    const modifiers = [ctrlKey && 'control', altKey && 'alt', shiftKey && 'shift', metaKey && 'meta'].filter(Boolean)
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(key) || /^(Control|Alt|Shift|Meta)(Left|Right)$/u.test(code)) {
      return { type: 'modifier', modifiers }
    }
    if (!ctrlKey && !altKey && !metaKey) {
      if (key === 'Escape') return { type: 'exit' }
      if (key === 'Tab' || !shiftKey && ['Enter', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(key)) {
        return { type: 'pass' }
      }
    }
    return { type: 'binding', binding: { code, modifiers } }
  }

  /** DSH 0.2.2-rc.1 exposes native menu invocation on the registry. */
  function paletteShortcutInvocation(shortcuts, id, context) {
    const registry = shortcuts.registry
    const owner = typeof shortcuts.invoke === 'function' ? shortcuts : registry
    const command = registry?.commands?.get?.(id)
    if (typeof owner?.invoke !== 'function' || owner === registry && !command) return {}
    if (command) {
      if (context.modal !== null && !command.modals.includes(context.modal)) return {}
      const resolution = command.resolve({ ...context, source: 'menu' })
      if (resolution.status !== 'handled') {
        return { reason: /^[a-z-]+$/u.test(resolution.reason ?? '') ? undefined : resolution.reason }
      }
    }
    return { run: () => owner.invoke(id, context) }
  }

  /** The official shortcut window searches aliases and the key combination; rows here match the same way. */
  function paletteShortcutNames(shortcut) {
    if (!shortcut) return []
    const keys = (shortcut.keys ?? []).filter((key) => key !== '+')
    const aria = shortcut.aria?.replace('Meta', 'Cmd')
    return [
      ...(shortcut.aliases ?? []),
      ...(keys.length ? [keys.join('+'), keys.join('')] : []),
      ...(aria ? [aria, aria.replaceAll('+', '')] : []),
    ]
  }

  const paletteSearchIndex = new WeakMap()

  function paletteSearchText(row) {
    let found = paletteSearchIndex.get(row)
    if (!found) {
      const names = [row.label, ...(row.kind === 'command' ? [row.name] : []), ...paletteShortcutNames(row.shortcut)]
        .map(value => value.toLocaleLowerCase())
      found = {
        names, words: names.flatMap(name => name.split(/[\s/\\._:+-]+/)),
        detail: (row.detail + ' ' + (row.search ?? '')).toLocaleLowerCase(),
      }
      paletteSearchIndex.set(row, found)
    }
    return found
  }

  /** Rank names before words, substrings, and explanatory text. */
  function paletteMatchRank(row, needle) {
    const { names, words, detail } = paletteSearchText(row)
    if (names.some(name => name.startsWith(needle))) return 0
    if (words.some(word => word.startsWith(needle))) return 1
    if (names.some(name => name.includes(needle))) return 2
    return detail.includes(needle) ? 3 : Infinity
  }

  /** Filter and rank the already loaded directory; a slash always narrows to commands. */
  function paletteFilter(items, query, kind = 'all') {
    const slash = kind !== 'shortcut' && query.trimStart().startsWith('/')
    const needle = (slash ? query.trimStart().slice(1) : query).trim().toLocaleLowerCase()
    const accepted = slash ? 'command' : kind
    return items
      .filter(
        (row) =>
          (accepted === 'all' && (needle !== '' || row.kind !== 'shortcut')) ||
          row.kind === accepted ||
          (accepted === 'interface' && ['right', 'panel'].includes(row.kind)),
      )
      .map((row, index) => ({ row, index, rank: needle ? paletteMatchRank(row, needle) : 0 }))
      .filter((match) => Number.isFinite(match.rank))
      .sort(
        (a, b) =>
          (kind === 'shortcut' ? Boolean(b.row.shortcut.keys?.length) - Boolean(a.row.shortcut.keys?.length) : 0) ||
          a.rank - b.rank ||
          (a.row.kind === 'session' && b.row.kind === 'session'
            ? b.row.updatedAt - a.row.updatedAt
            : 0) ||
          (!needle
            ? PALETTE_GROUP_ORDER.indexOf(a.row.kind) - PALETTE_GROUP_ORDER.indexOf(b.row.kind)
            : 0) ||
          a.index - b.index,
      )
      .map((match) => match.row)
  }

  const PALETTE_GROUP_LIMIT = 5
  const PALETTE_ROW_HEIGHT = 34
  const PALETTE_LIST_PADDING = 12
  const PALETTE_LIST_MAX_HEIGHT = 430
  const PALETTE_LIST_VIEWPORT_SHARE = 0.52

  /** Rows that fit the result list at this window height. Matches `.dwb-cmd-results`. */
  function paletteCapacity(windowHeight) {
    const height = Math.min(windowHeight * PALETTE_LIST_VIEWPORT_SHARE, PALETTE_LIST_MAX_HEIGHT)
    return Math.floor((height - PALETTE_LIST_PADDING) / PALETTE_ROW_HEIGHT)
  }

  /** Give unused rows to the first groups that still hide some. A title or a more button costs one row. */
  function fillPaletteGroups(groups, capacity) {
    const cost = (group) => 1 + group.items.length + (group.items.length < group.rows.length ? 1 : 0)
    let spare = capacity - groups.reduce((sum, group) => sum + cost(group), 0)
    for (const group of groups) {
      if (spare <= 0) return
      const hidden = group.rows.length - group.items.length
      if (hidden === 0) continue
      const added = Math.min(spare, hidden)
      group.items = group.rows.slice(0, group.items.length + added)
      spare += added === hidden ? 1 - added : -added
    }
  }

  /**
   * Exact leading names break ties between groups; each group retains its own ranking and expansion.
   * Only the overview limits groups; a filter or a slash query shows one kind, so every match is listed.
   */
  function paletteGroups(items, query, kind = 'all', expanded = new Set(), capacity = 0) {
    const groups = new Map()
    const overview = kind === 'all' && !query.trimStart().startsWith('/')
    for (const row of paletteFilter(items, query, kind)) {
      if (!groups.has(row.kind)) groups.set(row.kind, { id: row.kind, rows: [], items: [], total: 0 })
      const group = groups.get(row.kind)
      group.total++
      group.rows.push(row)
      if (!overview || expanded.has(row.kind) || group.items.length < PALETTE_GROUP_LIMIT) group.items.push(row)
    }
    const result = [...groups.values()]
    const needle = query.trim().replace(/^\//, '').toLocaleLowerCase()
    if (needle) {
      result.sort((a, b) =>
        paletteMatchRank(a.items[0], needle) - paletteMatchRank(b.items[0], needle)
        || Number(paletteSearchText(b.items[0]).names.includes(needle))
          - Number(paletteSearchText(a.items[0]).names.includes(needle)))
    }
    fillPaletteGroups(result, result.length === 1 ? Infinity : capacity)
    return result.map(({ rows: _rows, ...group }) => group)
  }

  /** Opening an unfiltered palette selects New session without waiting for command discovery. */
  function paletteDefaultSelection(groups, query, kind) {
    const rows = groups.flatMap((group) => group.items)
    if (
      !query.trim() &&
      ['all', 'action'].includes(kind) &&
      rows.some((row) => row.id === 'action:session.new')
    )
      return 'action:session.new'
    return rows[0]?.id
  }

  /** Own one open directory generation and its optional native recording session. */
  function createPaletteController(deps) {
    let state = {
      open: false,
      items: [],
      shortcuts: [],
      fixed: [],
      kind: 'all',
      recording: false,
      captured: undefined,
      held: undefined,
      loading: false,
      error: false,
      notice: undefined,
      noticeDetail: undefined,
      hasSession: false,
    }
    let generation = 0,
      request,
      target,
      commands = [],
      stopWatching,
      stopFixed
    let recordingQueue = Promise.resolve(), recordingRevision = 0
    const listeners = new Set()
    const publish = (patch) => {
      state = { ...state, ...('notice' in patch ? { noticeDetail: undefined } : {}), ...patch }
      for (const listener of listeners) listener()
    }
    const sameTarget = () => {
      const current = deps.target()
      return current?.id === target?.id && current?.binding === target?.binding
    }
    const entries = () => {
      const { shortcuts = [], ...source } = deps.entries()
      return { shortcuts, items: paletteItems({ ...source, commands, hasSession: target !== undefined }) }
    }
    const captureBinding = (input) => {
      if (!state.recording) return
      try {
        const { keys, conflicts } = deps.describeBinding(input)
        publish({ captured: { input, keys, conflicts }, held: undefined, notice: undefined })
      } catch {
        publish({ notice: 'shortcutCaptureFailed' })
      }
    }
    /** Keys come from the official formatter: it labels the modifiers of any binding, so the letter is dropped. */
    const holdModifiers = (modifiers) => {
      if (!state.recording || !modifiers.length && !state.held) return
      try {
        publish({ held: modifiers.length ? deps.describeBinding({ code: 'KeyA', modifiers }).keys.slice(0, -1) : undefined })
      } catch {
        publish({ held: undefined })
      }
    }
    const setRecording = (value) => {
      if (value === state.recording || value && (!state.open || state.kind !== 'shortcut')) return
      const stamp = ++recordingRevision
      recordingQueue = recordingQueue.then(() => deps.recording(value)).catch((error) => {
        deps.recordingError?.(error)
        if (stamp !== recordingRevision || !state.open) return
        if (value) setRecording(false)
        publish({ notice: 'shortcutRecordingFailed' })
      })
      publish({ recording: value, captured: undefined, held: undefined, notice: undefined })
    }
    const watchFixedShortcuts = (active) => {
      stopFixed?.()
      stopFixed = active ? deps.watchFixedShortcuts?.(() => {
        publish({ fixed: deps.fixedShortcuts?.() ?? [] })
        if (state.captured) captureBinding(state.captured.input)
      }) : undefined
      publish({ fixed: active ? deps.fixedShortcuts?.() ?? [] : [] })
    }
    const close = () => {
      generation++
      request?.abort()
      stopWatching?.()
      stopWatching = undefined
      commands = []
      setRecording(false)
      watchFixedShortcuts(false)
      publish({ open: false, items: [], shortcuts: [], loading: false, error: false, notice: undefined })
    }
    const open = async () => {
      request?.abort()
      request = new AbortController()
      const signal = request.signal,
        stamp = ++generation
      target = deps.target()
      commands = []
      publish({
        open: true,
        ...entries(),
        kind: state.open ? state.kind : 'all',
        loading: target !== undefined,
        error: false,
        notice: undefined,
        hasSession: target !== undefined,
      })
      if (!stopWatching && deps.watch)
        stopWatching = deps.watch(
          () => controller.refresh(),
          () => {
            void open()
          },
          close,
        )
      if (target === undefined) return
      try {
        const result = await deps.commands(target, signal)
        if (stamp !== generation || signal.aborted || !sameTarget()) return
        commands = result
        publish({ items: [...paletteItems({ commands }), ...state.items], loading: false })
      } catch {
        if (stamp === generation && !signal.aborted) publish({ loading: false, error: true })
      }
    }
    const controller = {
      getSnapshot: () => state,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      open,
      close,
      toggle: () => (state.open ? close() : open()),
      setKind: (kind) => {
        if (kind === state.kind) return
        setRecording(false)
        publish({ kind, notice: undefined })
        watchFixedShortcuts(kind === 'shortcut')
      },
      setRecording,
      captureBinding,
      holdModifiers,
      compose: (text) => {
        if (!state.open || !text.trim()) return
        close()
        deps.startSession(text)
      },
      refresh: () => {
        if (!state.open) return
        if (!sameTarget()) {
          void open()
          return
        }
        const next = entries()
        const input = next.shortcuts !== state.shortcuts ? state.captured?.input : undefined
        publish(next)
        if (input) captureBinding(input)
      },
      choose: async (id) => {
        if (!state.open) return
        const index = entries()
        const rows = state.kind === 'shortcut'
          ? paletteShortcutItems(index.shortcuts, state.fixed)
          : [...index.items, ...paletteSearchableCommands(index.shortcuts, index.items)]
        const row = rows.find((item) => item.id === id)
        if (row === undefined) {
          publish({ notice: 'unavailable' })
          return
        }
        const sideChat = row.kind === 'right' && row.name === 'sidechat'
        if (sideChat && (!sameTarget() || !target)) {
          publish({ notice: 'target' })
          return
        }
        if (row.kind === 'shortcut' || sideChat) {
          if (row.fixed) {
            publish({ notice: 'shortcutFixed' })
            return
          }
          let stamp = generation
          try {
            const invocation = deps.shortcutInvocation(sideChat ? 'sidechat.new' : row.name)
            if (!invocation.run) {
              publish({ notice: 'shortcutUnavailable', noticeDetail: invocation.reason })
              return
            }
            close()
            stamp = generation
            // Closing hands focus back to where the palette opened from. Wait for that, or a command that focuses its own field loses it.
            await deps.afterClose?.()
            if (stamp !== generation || (sideChat && !sameTarget())) return
            if (await invocation.run() === false) throw new Error('shortcut not invoked')
          } catch {
            if (stamp !== generation) return
            if (!state.open) {
              void open()
              controller.setKind('shortcut')
            }
            publish({ notice: 'shortcutUnavailable' })
          }
          return
        }
        if (row.kind === 'session') {
          close()
          deps.openSession(row.name)
          return
        }
        if (row.kind === 'action') {
          if (row.requiresSession && (!sameTarget() || target === undefined)) {
            publish({ notice: 'target' })
            return
          }
          close()
          deps.openAction(row.name)
          return
        }
        if (row.kind === 'panel') {
          close()
          deps.openPanel(row.name)
          return
        }
        if (row.kind === 'right') {
          if (!sameTarget() || target === undefined) {
            publish({ notice: 'target' })
            return
          }
          close()
          deps.openRight(row.name)
          return
        }
        if (!sameTarget() || target === undefined) {
          publish({ notice: 'target' })
          return
        }
        if (state.loading) return
        const stamp = generation,
          selected = target,
          signal = request.signal
        publish({ loading: true, notice: undefined })
        try {
          const available = await deps.commands(selected, signal)
          if (stamp !== generation || signal.aborted) return
          if (!sameTarget()) {
            publish({ loading: false, notice: 'target' })
            return
          }
          if (deps.target().running) {
            publish({ loading: false, notice: 'running' })
            return
          }
          if (!available.some((item) => item.name === row.name)) {
            publish({ loading: false, notice: 'unavailable' })
            return
          }
          const input = deps.input(selected),
            snapshot = input.state.getSnapshot()
          if (snapshot.phase !== 'plain') {
            publish({ loading: false, notice: 'composerBusy' })
            return
          }
          if (
            snapshot.draft !== '' ||
            snapshot.attachmentIds.length ||
            snapshot.occurrences.length
          ) {
            publish({ loading: false, notice: 'draft' })
            return
          }
          close()
          const closedGeneration = generation
          if (
            !(await deps.focusInput(selected, input)) ||
            generation !== closedGeneration ||
            !sameTarget()
          )
            return
          const fresh = input.state.getSnapshot()
          const refused = deps.target().running ? 'running'
            : fresh.phase !== 'plain' ? 'composerBusy'
              : fresh.draft !== '' || fresh.attachmentIds.length || fresh.occurrences.length ? 'draft'
                : undefined
          if (refused !== undefined) {
            deps.refused(input, refused)
            return
          }
          // Focus restoration must finish before setting the draft, or it restores the old caret at zero.
          input.actions.setDraft(`/${row.name}`)
        } catch {
          if (stamp === generation && !signal.aborted) publish({ loading: false, error: true })
        }
      },
    }
    return controller
  }

  /** Terminal input and unrelated modals keep their keys even when Desktop dispatch bypasses region filtering. */
  function paletteShortcutEnabled({ region, modal, ownDialog }, open, recording = false) {
    return !recording && region !== 'terminal' && (modal == null || modal === 'sidebar' || (open && ownDialog))
  }

  /** A persisted blank draft is not an opened conversation, even while the composer retains it. */
  function paletteHasMainSession(entry) {
    return entry !== undefined && entry.blank !== true && entry.retainedBy?.mainView > 0
  }

  // ---- src/client/command-palette.js ----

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
  function applyCommandPalette(app) {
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

  // ---- src/client/todo-list.js ----
  /**
   * 对话末尾任务清单。
   *
   * 状态来源：对齐 DSH 原生 `todos` 投影，直接由已提交的 `todo/write` 事件驱动（顶层调用、
   * PTC `run_code` 子调用、分叉切在 `todo/write` 与错误 `tool/result` 之间都不会丢清单）；
   * 分页截断窗口若在 `todo/write` 之后才开始，运行中与最新已结束轮回退读 `useProjection('todos')`，
   * 向前补页 `prepend` 载入历史后自动切回事件快照。
   *
   * 运行中：通过 `ctx.uiConversation.events.register` 登记会话级节点
   * （`dsh-workbench-todo:session`，`target: 'chat'`，`groupTree: 'turn'`，`anchorSeq = 1e15 + turn`），
   * 只列任务，不加标题和计数。圆形图标区分三态：做完是灰色实心圆加勾（`done`），
   * 正在做是转圈的圆（`now`），没做是空心圆（`todo`）。超过 8 项在容器内滚动（216px = 8×20 + 7×8），
   * 正在做的一项自动滚入视野。
   *
   * 轮次结束：把会话节点切为 `visibility: 'hidden'`（保留同一 key 避免撤回报错，
   * 并释放 turn 末尾位置，不干扰官方 `TurnTailNodeView.lastContent` 的分支按钮和常驻操作排），
   * 同时把各轮已提交清单留在 `data.byTurn`；`conversation.chat.turnTail`（`id: 'dsh-workbench-todo-tail'`，
   * `order: -10`，紧跟在回答下面、排在官方文件卡和别的卡片之前）通过 `useChat` 读取对应轮次收成一行，点开展开完整清单。
   *
   * 输入框上方（`conversation.input.dock`）：复用官方 `todo` 行的公开登记和会话作用域；仅当本会话有
   * 工作台任务清单时盖住同 ID 行。其他会话将原组件和注入原样呈现，不影响排队消息等抽屉项。
   */

  /** 本模块需要的 DSH 服务（并进 main.js 的 INJECT，去重）。 */
  const TODO_LIST_INJECT = ['uiConversation']

  /** 本模块的中文文案，用词遵循 DSH 任务词典（`todo.*`）。 */
  const TODO_LIST_ZH = {
    'todoList.title': '任务',
    'todoList.status.completed': '已完成',
    'todoList.status.inProgress': '进行中',
    'todoList.status.pending': '待处理',
    'todoList.tailDone': '已完成 {done}/{total}',
    'todoList.tailStopped': '已完成 {done}/{total} · 停在 {current}',
  }

  /** 本模块的英文文案，键与 TODO_LIST_ZH 一一对应，用词遵循 DSH 英文词典。 */
  const TODO_LIST_EN = {
    'todoList.title': 'To-dos',
    'todoList.status.completed': 'Completed',
    'todoList.status.inProgress': 'In progress',
    'todoList.status.pending': 'Pending',
    'todoList.tailDone': 'Completed {done}/{total}',
    'todoList.tailStopped': 'Completed {done}/{total} · Stopped at {current}',
  }

  /**
   * 独立样式（前缀 `.dwb-tl-`）：颜色全用 DSH `--dsw-alias-*` / `--dsw-radius-*` 变量。
   * 外框和每轮末尾的其他卡片一样，照 DSH 文件卡的圆角、描边和底色（DESIGN.md「每轮末尾的卡片」）；
   * 第一条：节点没有内容时整行不显示，DSH 0.4 不再自动去掉空行的间距。DSH 0.4 的轮次末尾整块不能选择文字，卡片自己写明可以选择。
   * 列表最大高度 216px（8 行 × 20px + 7 个 × 8px 间距），恰好 8 项不滚动，第 9 项起内部滚动。
   */
  const TODO_LIST_CSS = `
  [data-chat-flow-kind=dsh-workbench-todo]:has(>[data-slot="conversation.chat.node"]:empty){display:none}
  .dwb-tl-card{box-sizing:border-box;display:grid;gap:0;padding:10px 16px;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-card-fill);min-width:0;-webkit-user-select:text;user-select:text}
  .dwb-tl-list{list-style:none;margin:0;padding:0;display:grid;gap:8px;max-height:216px;overflow-y:auto;scrollbar-width:thin;scrollbar-color:var(--dsw-alias-label-dimmed) transparent;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2)}
  .dwb-tl-line+.dwb-tl-list{margin-top:8px}
  .dwb-tl-item{display:flex;align-items:center;gap:10px;min-width:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
  .dwb-tl-item[data-status=completed]{color:var(--dsw-alias-label-caption)}
  .dwb-tl-item[data-status=in_progress]{color:var(--dsw-alias-label-primary)}
  .dwb-tl-text{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
  .dwb-tl-glyph{box-sizing:border-box;display:grid;flex:none;place-items:center;width:16px;height:16px;border-radius:50%;corner-shape:round}
  .dwb-tl-glyph svg{width:11px;height:11px}
  .dwb-tl-glyph[data-state=done]{background:var(--dsw-alias-label-caption);color:var(--dsw-alias-bg-base)}
  .dwb-tl-glyph[data-state=now]{border:1.5px solid var(--dsw-alias-label-dimmed);border-top-color:var(--dsw-alias-label-primary);animation:dwb-tl-spin 1s linear infinite}
  .dwb-tl-card[data-ended] .dwb-tl-glyph[data-state=now]{animation:none}
  .dwb-tl-glyph[data-state=todo]{border:1.5px solid var(--dsw-alias-label-dimmed)}
  .dwb-tl-line{display:flex;align-items:center;gap:10px;width:100%;min-height:0;height:24px;padding:0;border:0;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer}
  .dwb-tl-line:hover{color:var(--dsw-alias-label-secondary)}
  .dwb-tl-line:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px;border-radius:var(--dsw-radius-xs)}
  .dwb-tl-line-text{flex:1 1 auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-variant-numeric:tabular-nums}
  .dwb-tl-chev{display:grid;flex:none;place-items:center;width:16px;height:16px;color:var(--dsw-alias-label-tertiary)}
  .dwb-tl-chev svg{width:14px;height:14px}
  @keyframes dwb-tl-spin{to{transform:rotate(360deg)}}
  @media (prefers-reduced-motion:reduce){.dwb-tl-glyph[data-state=now]{animation:none}}
  `

  /** 自定义对话节点的种类。 */
  const TODO_NODE_KIND = 'dsh-workbench-todo'
  /** 会话级节点 key（对齐 DSH `conversationContextKey(kind, id) = \`${kind.length}:${kind}${id}\``）。 */
  const TODO_SESSION_KEY = `${TODO_NODE_KIND.length}:${TODO_NODE_KIND}session`
  /** 轮次结束后的清单摘要在 conversation.chat.turnTail 里的条目 id。 */
  const TODO_TAIL_SLOT_ID = 'dsh-workbench-todo-tail'
  /** 运行中节点锚点基准：大于本轮所有真实/暂态事件 seq，保证始终排在轮次末尾且流式块到来时不重排。 */
  const TODO_LIVE_ANCHOR_BASE = 1e15
  /** 轮次结束后已物化隐藏节点的 seq 偏移（贴在 turn/end 之后、官方 turn-tail 0.1 之前）。 */
  const TODO_ENDED_SEQ_OFFSET = 0.05

  const TODO_VALID_STATUSES = new Set(['pending', 'in_progress', 'completed'])
  const TODO_TURN_EVENTS = new Set([
    'turn/start',
    'turn/end',
    'step/start',
    'tool/call',
    'assistant/message',
  ])

  /**
   * 校验并规范化任务数组（规则与官方 `dsh-tool-todo` 一致，允许空数组 `[]` 表示清空）。纯函数。
   * @param {unknown} raw `todo/write` 或 `todos` 投影里的任务数组。
   * @returns {ReadonlyArray<{content: string, status: 'pending' | 'in_progress' | 'completed'}> | undefined} 合法任务数组；不合法时 undefined。
   */
  function normalizeTodoList(raw) {
    if (!Array.isArray(raw)) return undefined
    const seen = new Set()
    const items = []
    for (const item of raw) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) return undefined
      if (typeof item.content !== 'string' || !TODO_VALID_STATUSES.has(item.status)) return undefined
      const content = item.content.trim()
      if (content === '' || seen.has(content)) return undefined
      seen.add(content)
      items.push({ content, status: item.status })
    }
    return items
  }

  /**
   * 把任务状态映射成圆形图标的 `data-state` 值（`done` / `now` / `todo`）。纯函数。
   * @param {string} status 任务状态。
   * @returns {'done' | 'now' | 'todo'} 圆形图标状态。
   */
  function todoItemGlyphState(status) {
    if (status === 'completed') return 'done'
    if (status === 'in_progress') return 'now'
    return 'todo'
  }

  /** 任务状态对应的可读文案（DSH 词典用语）。 */
  function todoItemStatusLabel(status, t) {
    if (status === 'completed') return t('todoList.status.completed')
    if (status === 'in_progress') return t('todoList.status.inProgress')
    return t('todoList.status.pending')
  }

  /** 从事件载荷读取合法的轮次号（非负安全整数）。 */
  function todoEventTurn(event) {
    const turn = event?.data?.turn
    return typeof turn === 'number' && Number.isSafeInteger(turn) && turn >= 0 ? turn : undefined
  }

  /**
   * 筛选会话级任务清单关心的事件：直接认 `todo/write` 与轮次边界/归属事件（均以 `role: 'start'`
   * 汇入同一 `session` 上下文，确保任意截断窗口和向前补页 `prepend` 都能重放），
   * 拒绝非 `append` 的 `tool/result`、非法轮次号和高频 `assistant/live-chunk`。纯函数。
   * @param {object} event 会话流事件。
   * @returns {{id: 'session', role: 'start'} | null} 匹配结果或 null。
   */
  function matchTodoEvent(event) {
    if (event === null || event === undefined || typeof event !== 'object') return null
    if (event.type === 'todo/write') return { id: 'session', role: 'start' }
    const turn = todoEventTurn(event)
    if (turn === undefined) return null
    if (TODO_TURN_EVENTS.has(event.type)) return { id: 'session', role: 'start' }
    if (event.type === 'tool/result' && (event.surfaceOp === undefined || event.surfaceOp === 'append')) {
      return { id: 'session', role: 'start' }
    }
    return null
  }

  /** 从匹配事件提取轮次位置；step 位置提升成 turn 位置并尽量复用原对象引用。 */
  function todoTurnLocationOf(match, previous) {
    const loc = match.location
    if (loc === undefined) return previous
    if (loc.kind === 'turn') {
      return previous?.kind === 'turn' && previous.turn === loc.turn ? previous : loc
    }
    if (loc.kind === 'step') {
      return previous?.kind === 'turn' && previous.turn === loc.turn ? previous : { kind: 'turn', turn: loc.turn }
    }
    return previous
  }

  /** 读匹配事件归属的轮次号（优先 `location.turn.turn`，缺省再读 `event.data.turn`）。 */
  function todoMatchTurn(match) {
    const loc = match.location
    if (loc?.kind === 'turn' || loc?.kind === 'step') return loc.turn.turn
    return todoEventTurn(match.event)
  }

  /** 会话级任务状态初始值。 */
  function todoInitialState() {
    return {
      turns: new Map(),
      byTurn: {},
      activeTurn: undefined,
      pendingLeadingTodos: undefined,
      lastTurnLocation: undefined,
      latestEndSeq: undefined,
      latestSeq: 0,
    }
  }

  /** 把一条匹配事件折叠进会话级任务状态。 */
  function todoFoldMatch(state, match) {
    const event = match.event
    const seq = typeof event.seq === 'number' ? event.seq : state.latestSeq
    const latestSeq = Math.max(state.latestSeq, seq)

    if (event.type === 'todo/write') {
      const todos = normalizeTodoList(event.data?.todos)
      if (todos === undefined) return latestSeq === state.latestSeq ? state : { ...state, latestSeq }
      const turn = todoMatchTurn(match) ?? state.activeTurn
      if (turn === undefined) {
        return { ...state, pendingLeadingTodos: todos, latestSeq }
      }
      const prev = state.turns.get(turn)
      const location = todoTurnLocationOf(match, prev?.location)
      const ended = prev?.ended ?? false
      const nextEntry = {
        turn,
        hasStart: prev?.hasStart ?? false,
        hasTodoWrite: true,
        todos,
        ended,
        endSeq: prev?.endSeq,
        location,
      }
      const turns = new Map(state.turns)
      turns.set(turn, nextEntry)
      const byTurn = { ...state.byTurn, [turn]: { turn, todos, ended } }
      return {
        ...state,
        turns,
        byTurn,
        activeTurn: ended ? state.activeTurn : turn,
        lastTurnLocation: location ?? state.lastTurnLocation,
        latestSeq,
      }
    }

    const turn = todoMatchTurn(match)
    if (turn === undefined) return latestSeq === state.latestSeq ? state : { ...state, latestSeq }
    const prev = state.turns.get(turn)
    const location = todoTurnLocationOf(match, prev?.location)
    const lastTurnLocation = location ?? state.lastTurnLocation

    if (event.type === 'turn/start') {
      const nextEntry = {
        turn,
        hasStart: true,
        hasTodoWrite: false,
        todos: null,
        ended: false,
        endSeq: undefined,
        location,
      }
      const turns = new Map(state.turns)
      turns.set(turn, nextEntry)
      let byTurn = state.byTurn
      if (Object.hasOwn(byTurn, turn)) {
        byTurn = { ...byTurn }
        delete byTurn[turn]
      }
      return {
        ...state,
        turns,
        byTurn,
        activeTurn: turn,
        pendingLeadingTodos: undefined,
        lastTurnLocation,
        latestSeq,
      }
    }

    if (event.type === 'turn/end') {
      const bindLeading = state.pendingLeadingTodos !== undefined && !(prev?.hasStart) && !(prev?.hasTodoWrite)
      const hasTodoWrite = bindLeading || (prev?.hasTodoWrite ?? false)
      const todos = bindLeading ? state.pendingLeadingTodos : (prev?.todos ?? null)
      const nextEntry = {
        turn,
        hasStart: prev?.hasStart ?? false,
        hasTodoWrite,
        todos,
        ended: true,
        endSeq: seq,
        location,
      }
      const turns = new Map(state.turns)
      turns.set(turn, nextEntry)
      const byTurn = hasTodoWrite
        ? { ...state.byTurn, [turn]: { turn, todos, ended: true } }
        : state.byTurn
      const latestEndSeq = state.latestEndSeq === undefined ? seq : Math.max(state.latestEndSeq, seq)
      return {
        ...state,
        turns,
        byTurn,
        activeTurn: state.activeTurn === turn ? undefined : state.activeTurn,
        pendingLeadingTodos: bindLeading ? undefined : state.pendingLeadingTodos,
        lastTurnLocation,
        latestEndSeq,
        latestSeq,
      }
    }

    // 其余带轮次号的事件：若窗口首条是无轮次信息的 todo/write，在这里归属到首个无 turn/start 的截断轮次。
    if (state.pendingLeadingTodos !== undefined && !(prev?.hasStart) && !(prev?.hasTodoWrite)) {
      const ended = prev?.ended ?? false
      const todos = state.pendingLeadingTodos
      const nextEntry = {
        turn,
        hasStart: false,
        hasTodoWrite: true,
        todos,
        ended,
        endSeq: prev?.endSeq,
        location,
      }
      const turns = new Map(state.turns)
      turns.set(turn, nextEntry)
      const byTurn = { ...state.byTurn, [turn]: { turn, todos, ended } }
      return {
        ...state,
        turns,
        byTurn,
        activeTurn: ended ? state.activeTurn : turn,
        pendingLeadingTodos: undefined,
        lastTurnLocation,
        latestSeq,
      }
    }

    if (prev === undefined) {
      const nextEntry = {
        turn,
        hasStart: false,
        hasTodoWrite: false,
        todos: null,
        ended: false,
        endSeq: undefined,
        location,
      }
      const turns = new Map(state.turns)
      turns.set(turn, nextEntry)
      return {
        ...state,
        turns,
        activeTurn: turn,
        lastTurnLocation,
        latestSeq,
      }
    }

    const nextActive = prev.ended ? state.activeTurn : turn
    if (location === prev.location && nextActive === state.activeTurn && lastTurnLocation === state.lastTurnLocation) {
      return latestSeq === state.latestSeq ? state : { ...state, latestSeq }
    }
    const turns = new Map(state.turns)
    turns.set(turn, { ...prev, location })
    return {
      ...state,
      turns,
      activeTurn: nextActive,
      lastTurnLocation,
      latestSeq,
    }
  }

  /** 比较两个运行中 live 载荷是否等价，用于避免无关事件触发视图节点重创。 */
  function sameTodoLive(left, right) {
    if (left === right) return true
    if (!left || !right) return false
    return left.turn === right.turn
      && left.todos === right.todos
      && left.allowProjectionFallback === right.allowProjectionFallback
  }

  /**
   * 登记到 `ctx.uiConversation.events.register` 的事件定义：
   * 会话级单实例（`id: 'session'`），由 `todo/write` 驱动，维护运行中活节点和 `byTurn` 历史快照。
   */
  const todoListDefinition = {
    kind: TODO_NODE_KIND,
    target: 'chat',
    match: {
      'todo/write': matchTodoEvent,
      'turn/start': matchTodoEvent,
      'turn/end': matchTodoEvent,
      'step/start': matchTodoEvent,
      'tool/call': matchTodoEvent,
      'tool/result': matchTodoEvent,
      'assistant/message': matchTodoEvent,
    },
    start: (_context, match) => todoFoldMatch(todoInitialState(), match),
    update: (context, match) => todoFoldMatch(context.state, match),
    publication: (match) => (
      match.event.type === 'todo/write' || match.event.type === 'turn/end' || match.event.type === 'turn/start'
        ? 'immediate'
        : 'none'
    ),
    buildViewNode: (context) => {
      const current = context.current?.get?.('chat') ?? null
      const state = context.state
      if (state === undefined) return current

      const active = state.activeTurn !== undefined ? state.turns.get(state.activeTurn) : undefined
      let live = null
      let liveLocation
      if (active !== undefined && !active.ended && active.location !== undefined) {
        if (active.hasTodoWrite) {
          if (active.todos !== null && active.todos.length > 0) {
            live = { turn: active.turn, todos: active.todos, allowProjectionFallback: false }
            liveLocation = active.location
          }
        } else if (!active.hasStart) {
          live = { turn: active.turn, todos: null, allowProjectionFallback: true }
          liveLocation = active.location
        }
      }

      const hasByTurn = Object.keys(state.byTurn).length > 0
      if (live === null) {
        if (!hasByTurn && current === null) return null
        const hiddenAnchor = state.latestEndSeq !== undefined
          ? state.latestEndSeq + TODO_ENDED_SEQ_OFFSET
          : (current?.anchorSeq ?? state.latestSeq + TODO_ENDED_SEQ_OFFSET)
        const hiddenLocation = state.lastTurnLocation ?? current?.location ?? { kind: 'session' }
        const hiddenGroupTree = hiddenLocation.kind === 'session' ? undefined : 'turn'
        if (current !== null
          && current.visibility === 'hidden'
          && current.anchorSeq === hiddenAnchor
          && current.location === hiddenLocation
          && current.groupTree === hiddenGroupTree
          && current.data?.live === null
          && current.data?.byTurn === state.byTurn) {
          return current
        }
        return {
          key: context.key,
          kind: TODO_NODE_KIND,
          id: context.id,
          target: 'chat',
          anchorSeq: hiddenAnchor,
          location: hiddenLocation,
          ...(hiddenGroupTree === undefined ? {} : { groupTree: hiddenGroupTree }),
          visibility: 'hidden',
          data: {
            live: null,
            byTurn: state.byTurn,
          },
        }
      }

      const anchorSeq = TODO_LIVE_ANCHOR_BASE + live.turn
      if (current !== null
        && current.visibility === 'visible'
        && current.anchorSeq === anchorSeq
        && current.location === liveLocation
        && current.groupTree === 'turn'
        && sameTodoLive(current.data?.live, live)
        && current.data?.byTurn === state.byTurn) {
        return current
      }
      return {
        key: context.key,
        kind: TODO_NODE_KIND,
        id: context.id,
        target: 'chat',
        anchorSeq,
        location: liveLocation,
        groupTree: 'turn',
        visibility: 'visible',
        data: {
          live,
          byTurn: state.byTurn,
        },
      }
    },
  }

  /**
   * 计算轮次结束一行摘要文案和完成标记（图 12、图 13）。纯函数。
   * @param {ReadonlyArray<{content: string, status: string}>} todos 任务列表。
   * @param {(key: string, params?: Record<string, unknown>) => string} t 文案函数。
   * @returns {{allDone: boolean, label: string}} 是否全完成和摘要文案。
   */
  function todoTailSummary(todos, t) {
    const total = todos.length
    const done = todos.filter(item => item.status === 'completed').length
    if (total > 0 && done === total) {
      return { allDone: true, label: t('todoList.tailDone', { done, total }) }
    }
    const stopped = todos.find(item => item.status === 'in_progress')
      ?? todos.find(item => item.status === 'pending')
    const label = stopped === undefined
      ? t('todoList.tailDone', { done, total })
      : t('todoList.tailStopped', { done, total, current: stopped.content })
    return { allDone: false, label }
  }

  /** 三态圆形图标：done 实心灰圆加勾、now 转圈、todo 空心圆；条目里暴露状态无障碍名，摘要行里作为装饰隐藏。 */
  function TodoGlyph({ state, label }) {
    const a11y = label ? { role: 'img', 'aria-label': label, title: label } : { 'aria-hidden': true }
    return h('span', {
      className: 'dwb-tl-glyph',
      'data-state': state,
      ...a11y,
    }, state === 'done' ? h(ui.IconCheckOutlineRegular, { size: 11, 'aria-hidden': true }) : null)
  }

  /** 任务项列表（运行中与结束展开共用）；超过 8 项在容器内滚动，`scrollCurrent` 为真时把进行中项滚入视野。 */
  function TodoItemsList({ todos, t, scrollCurrent }) {
    const listRef = useRef(null)
    const activeIndex = todos.findIndex(item => item.status === 'in_progress')
    useEffect(() => {
      if (!scrollCurrent || activeIndex < 0) return
      const list = listRef.current
      if (!list) return
      const current = list.querySelector?.('[data-current]')
      if (!current) return
      const offset = current.offsetParent === list ? current.offsetTop : current.offsetTop - list.offsetTop
      list.scrollTop = Math.max(0, offset - 26)
    }, [scrollCurrent, activeIndex, todos])
    return h('ul', { className: 'dwb-tl-list', ref: listRef },
      todos.map(item => h('li', {
        key: item.content,
        className: 'dwb-tl-item',
        'data-status': item.status,
        'data-current': item.status === 'in_progress' ? '' : undefined,
        title: item.content,
      },
      h(TodoGlyph, {
        state: todoItemGlyphState(item.status),
        label: todoItemStatusLabel(item.status, t),
      }),
      h('span', { className: 'dwb-tl-text' }, item.content))))
  }

  /** 运行中对话末尾的活任务清单卡片（图 11）：只列任务，不加标题和计数；截断窗口无 todo/write 时读原生 todos 投影基线。 */
  function TodoLiveNodeView({ app, node, useProjection }) {
    const live = node?.data?.live
    const projected = typeof useProjection === 'function' ? useProjection('todos') : undefined
    const todos = live
      ? (live.todos ?? (live.allowProjectionFallback ? normalizeTodoList(projected) : undefined))
      : undefined
    if (!Array.isArray(todos) || todos.length === 0) return null
    return h('section', {
      className: 'dwb-tl-card',
      'data-testid': 'dwb-todo-live',
      'data-turn': String(live.turn),
      'aria-label': app.t('todoList.title'),
    }, h(TodoItemsList, { todos, t: app.t, scrollCurrent: true }))
  }

  /** 从 ChatSnapshot 读取本模块的会话级节点：优先按 DSH key O(1) 查找，兜底按 kind 扫描以防上游改 key 格式。 */
  function findTodoSessionNode(snapshot) {
    const nodes = snapshot?.nodes
    if (!nodes) return undefined
    const direct = nodes.get?.(TODO_SESSION_KEY)
    if (direct !== undefined) return direct
    const all = nodes.values?.()
    return Array.isArray(all) ? all.find(item => item?.kind === TODO_NODE_KIND) : undefined
  }

  /** Only a Workbench-owned list in this Session may cover the shared todo dock. */
  function todoDockHasWorkbenchList(node, projected) {
    const live = node?.data?.live
    if (Array.isArray(live?.todos) && live.todos.length > 0) return true
    // 清单结束以后只在官方投影里还留着它时接着盖住，免得同一份清单显示两遍；投影清空就让出位置。
    if ((normalizeTodoList(projected)?.length ?? 0) === 0) return false
    if (live?.allowProjectionFallback === true) return true
    return Object.values(node?.data?.byTurn ?? {}).some(record => Array.isArray(record?.todos) && record.todos.length > 0)
  }

  /** Keep the winning todo provider for every Session unless a Workbench list exists there. */
  function TodoDockWithOriginal({ Original, ...props }) {
    const node = typeof props.useChat === 'function' ? props.useChat(findTodoSessionNode) : undefined
    const projected = typeof props.useProjection === 'function' ? props.useProjection('todos') : undefined
    if (todoDockHasWorkbenchList(node, projected)) return null
    return h(Original, props)
  }

  /** Shadow the current public `todo` entry and give the next provider back on slot changes or unload. */
  function shadowTodoDock(ctx) {
    const name = 'conversation.input.dock'
    let original
    let disposeShadow
    const reconcile = () => {
      const next = ctx.slots.entries(name).find(entry =>
        entry.options.id === 'todo' && entry.module !== PACKAGE_NAME)
      if (next === original) return
      const releasePrevious = disposeShadow
      disposeShadow = undefined
      original = next
      releasePrevious?.()
      if (original === undefined) return
      const provider = original
      disposeShadow = ctx.slots.register({
        ...original.options,
        name,
        priority: -1,
        ...(original.locale === undefined ? {} : { locale: original.locale }),
        ...(original.inject === undefined ? {} : { inject: original.inject }),
        ...(original.store === undefined ? {} : { store: original.store }),
      }, props => h(TodoDockWithOriginal, { ...props, Original: provider.component }))
    }
    return ctx.slots.inject(name, () => {
      const unsubscribe = ctx.slots.subscribe(name, reconcile)
      reconcile()
      return () => {
        unsubscribe()
        const release = disposeShadow
        disposeShadow = undefined
        original = undefined
        release?.()
      }
    })
  }

  /** 轮次结束收成一行（图 12、图 13），紧跟在回答下面，点开展开完整清单。 */
  function TodoTurnTail({ app, turn, useChat, useProjection }) {
    const turnNumber = typeof turn?.turn === 'number' ? turn.turn : undefined
    const record = typeof useChat === 'function'
      ? useChat(snapshot => (turnNumber === undefined ? undefined : findTodoSessionNode(snapshot)?.data?.byTurn?.[turnNumber]))
      : undefined
    const isLatestTurn = typeof useChat === 'function'
      ? useChat(snapshot => (turnNumber !== undefined && snapshot?.timeline?.turnOrder?.at?.(-1) === turnNumber))
      : false
    const projected = typeof useProjection === 'function' ? useProjection('todos') : undefined
    const [expanded, setExpanded] = useState(false)

    let todos
    if (record !== undefined) {
      todos = record.ended ? record.todos : undefined
    } else if (turnNumber !== undefined && turn?.end !== undefined && turn?.start === undefined && isLatestTurn) {
      todos = normalizeTodoList(projected)
    }
    if (!Array.isArray(todos) || todos.length === 0) return null

    const summary = todoTailSummary(todos, app.t)
    return h('section', {
      className: 'dwb-tl-card',
      'data-testid': 'dwb-todo-tail',
      'data-turn-card': '',
      'data-turn': String(turnNumber),
      'data-ended': '',
      'aria-label': app.t('todoList.title'),
    },
    h('button', {
      type: 'button',
      className: 'dwb-tl-line',
      'aria-expanded': expanded,
      onClick: () => setExpanded(v => !v),
    },
    h(TodoGlyph, { state: summary.allDone ? 'done' : 'todo' }),
    h('span', { className: 'dwb-tl-line-text' }, summary.label),
    h('span', { className: 'dwb-tl-chev', 'aria-hidden': true },
      h(expanded ? ui.IconChevronDownOutlineRegular : ui.IconChevronRightOutlineRegular, { size: 14 }))),
    expanded ? h(TodoItemsList, { todos, t: app.t, scrollCurrent: false }) : null)
  }

  /**
   * 挂载对话末尾任务清单模块；任一步同步抛错时逆序回滚已获取的资源，返回撤销函数。
   * 独立于收尾框，只登记本模块的样式、事件定义、chat.node、turnTail 和条件性盖住官方 todo dock 的公开影子。
   * @param {object} app 客户端入口上下文（`{ ctx, t }`）。
   * @returns {() => void} 撤销函数。
   */
  function applyTodoList(app) {
    const { ctx } = app
    const disposers = []
    const rollback = () => {
      while (disposers.length > 0) {
        try { disposers.pop()?.() } catch { /* 回滚清理失败不掩盖原始挂载错误 */ }
      }
    }
    try {
      disposers.push(mountModuleStyle('dsh-workbench-todo-list', TODO_LIST_CSS))
      disposers.push(ctx.uiConversation.events.register(todoListDefinition))
      disposers.push(ctx.slots.inject('conversation.chat.node', () => ctx.slots.register(
        { name: 'conversation.chat.node', key: TODO_NODE_KIND, locale: PACKAGE_NAME },
        (props) => h(TodoLiveNodeView, { ...props, app }))))
      disposers.push(ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register(
        { name: 'conversation.chat.turnTail', id: TODO_TAIL_SLOT_ID, order: -10 },
        (props) => h(TodoTurnTail, { ...props, app }))))
      disposers.push(shadowTodoDock(ctx))
    } catch (error) {
      rollback()
      throw error
    }
    return () => {
      while (disposers.length > 0) disposers.pop()?.()
    }
  }

  // ---- src/client/next-step.js ----
  /**
   * 推荐的下一步和 ⌘↵（收尾框、新会话卡片共用）。收尾框和新会话卡片把推荐项
   * （选项行、按钮）登记成所在会话「推荐的下一步」（选择卡片模块 choice.js 用这里的 useOfferNextStep）；
   * ⌘↵（Ctrl+↵）执行其中一个，只有会被执行的那一项标出键位。
   *
   * DSH 里 ⌘↵ 原来的用途（App 0.2.2-rc.3 源码核实，ui-conversation 的 keymap 和
   * view-binding）：输入框里是「加速回车」——空闲时和回车一样发送草稿；运行中用和回车
   * 互补的方式（排队↔插话）发送；运行中草稿是空的，把排队的消息插进这一轮。快捷键登记
   * 里它是固定按键 fixed.complementary；⌥⌘↵ 另有用途（右侧栏窗格全屏）。所以：
   * - 会话运行中不执行（收尾框的按钮这时本来就收起了，⌘↵ 留给 DSH 的排队／插话）；
   * - 会话有待处理的交互（等待回答、审批、计划审阅，rc.3 的 uiSession.sessionStatus 里的
   *   pendingInteraction）时不执行，输入框这时归审阅面板；
   * - 焦点不在任何输入框里，或者在这个会话的输入框里且输入框是空的（没有文字、附件、引用），
   *   才执行推荐项；输入框里有内容就照常发送；
   * - 别的输入框（编辑重发、评论框、查找条、任何 contenteditable，含 plaintext-only）、终端、
   *   弹窗里一概不管；页面上开着菜单、候选列表或弹层（输入框的「+」候选、下拉菜单、右键菜单、
   *   锚在按钮上的面板，工作台自己的视口尺寸面板等）时也不管，按键留给它们；
   * - 收尾框有按钮时执行它的推荐项，没有就执行最新一轮第一张待处理的新会话卡片的「新建会话」。
   * 监听挂在 window 的捕获阶段：要在输入框（Lexical）处理回车之前看草稿是不是空的——
   * 它发送以后草稿就清空了，冒泡阶段分不出来。执行时拦下这个按键，输入框不再收到。
   */

  /** 能编辑的元素（照 DSH 快捷键分区的判据，加上 plaintext-only；元素的 isContentEditable 也算）。 */
  const EDITABLE = 'input, textarea, select, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]'

  /**
   * 开着时 ⌘↵ 留给它们的菜单、候选列表和弹层（rc.3 核对）：DSH 的下拉菜单、右键菜单（role=menu，
   * ui.modalSelector 也算它）；输入框的「+」候选、命令参数候选、时间选择（role=listbox，不在
   * ui.modalSelector 里）；锚在按钮上的面板（role=dialog 而不 aria-modal，比如上下文
   * 用量、子智能体树、审批的风险说明）；DSH 菜单的外层（data-menu-material），命令参数菜单正在读取或读取失败、
   * 只有提示和「重试」按钮时靠它认出；工作台自己的弹层：视口尺寸面板、重新运行的编辑框、回复卡片。
   */
  const OPEN_OVERLAYS = '[role="menu"], [role="listbox"], [role="dialog"], [data-menu-material], .dwb-bv-menu, .dwb-rr-pop, .dwb-reply-surface'

  /**
   * 这次按键是不是 ⌘↵／Ctrl+↵。DSH 输入框把 Ctrl 和 ⌘ 都当加速键，这里跟它一样；多按了
   * ⇧、⌥ 或两个一起按的不算（⌥⌘↵ 是窗格全屏），按住不放的重复和输入法组字也不算。纯函数。
   * @param {{code: string, metaKey: boolean, ctrlKey: boolean, altKey: boolean, shiftKey: boolean, repeat: boolean, isComposing: boolean} | undefined} event 键盘事件。
   * @returns {boolean} 是不是。
   */
  function isNextStepChord(event) {
    if (event === undefined || event === null) return false
    if (event.code !== 'Enter' && event.code !== 'NumpadEnter') return false
    if (event.metaKey === event.ctrlKey) return false
    if (event.altKey || event.shiftKey || event.repeat || event.isComposing) return false
    return true
  }

  /**
   * ⌘↵ 该不该执行推荐的下一步。纯函数，规则见文件头。
   * @param {{chord: boolean, focus: 'page'|'composer-empty'|'composer-filled'|'editable'|'terminal', modal: string|null|undefined, overlay?: boolean, pending?: boolean, running: boolean, hasTarget: boolean}} input
   *   按键和焦点、最上面一层弹窗、有没有开着的菜单／候选列表／弹层、会话有没有待处理的交互、是否在运行、有没有推荐项。
   * @returns {boolean} 执行就是 true。
   */
  function shouldRunNextStep({ chord, focus, modal, overlay = false, pending = false, running, hasTarget }) {
    if (!chord || !hasTarget || running || pending || overlay) return false
    // DSH 把焦点在侧边栏也记成 modal 'sidebar'，那不是弹窗。
    if (modal !== null && modal !== undefined && modal !== 'sidebar') return false
    return focus === 'page' || focus === 'composer-empty'
  }

  /**
   * 焦点在哪儿。会话由同一个元素往上找，所以找到的输入框就是这个会话的。
   * @param {{closest(selector: string): unknown, isContentEditable?: boolean} | null | undefined} element 按键时的焦点元素。
   * @param {() => boolean} composerEmpty 只在焦点是输入框时才问：这个会话的输入框是不是空的。
   * @returns {'page'|'composer-empty'|'composer-filled'|'editable'|'terminal'} 焦点的种类。
   */
  function focusKindOf(element, composerEmpty) {
    if (element === null || element === undefined || typeof element.closest !== 'function') return 'page'
    if (element.closest('.xterm')) return 'terminal'
    if (!element.closest(EDITABLE) && element.isContentEditable !== true) return 'page'
    if (element.closest('[data-input-scroll]')) return composerEmpty() ? 'composer-empty' : 'composer-filled'
    return 'editable'
  }

  /**
   * 输入框是不是空的：普通状态（不在发送、不在跑命令），没有文字、附件和引用。只有空格也算有字。
   * @param {{phase: string, draft: string, attachmentIds: unknown[], occurrences: unknown[]} | undefined} snapshot DSH 输入框的状态。
   * @returns {boolean} 是空的。
   */
  function composerIsEmpty(snapshot) {
    if (snapshot === undefined || snapshot === null) return false
    return snapshot.phase === 'plain' && snapshot.draft === ''
      && (snapshot.attachmentIds?.length ?? 0) === 0 && (snapshot.occurrences?.length ?? 0) === 0
  }

  /**
   * 一个会话里登记的推荐项里挑一个：收尾框优先，其次 order 最小的新会话卡片。纯函数。
   * @param {Array<{key: string, kind: 'wrapup'|'card', order: number}>} candidates 登记的推荐项。
   * @returns {string | undefined} 选中的 key；没有就是 undefined。
   */
  function pickNextStep(candidates) {
    let best
    for (const candidate of candidates) {
      if (best === undefined) { best = candidate; continue }
      const rank = item => (item.kind === 'wrapup' ? 0 : 1)
      if (rank(candidate) < rank(best) || (rank(candidate) === rank(best) && candidate.order < best.order)) best = candidate
    }
    return best?.key
  }

  /**
   * 各会话登记的推荐项：sessionId → Map(key → [{ key, kind, order, run }])。同一会话可能同时开着几份
   * （复制出来的侧栏标签），同一个推荐项每份各登记一条，按登记的先后排；关掉一份只撤它自己那条。
   */
  const nextSteps = new Map()
  /** 推荐项变了要通知的组件。 */
  const nextStepWatchers = new Set()

  /** 通知所有在看推荐项的组件。 */
  function announceNextSteps() {
    for (const watcher of [...nextStepWatchers]) watcher()
  }

  /**
   * 登记一个推荐项；返回撤销函数（按钮不能点了、组件卸载时调用）。
   * @param {string} sessionId 会话。
   * @param {string} key 推荐项的 key，同一会话里唯一。
   * @param {{kind: 'wrapup'|'card', order: number, run: () => void}} step 推荐项。
   * @returns {() => void} 撤销函数。
   */
  function offerNextStep(sessionId, key, step) {
    let entries = nextSteps.get(sessionId)
    if (entries === undefined) { entries = new Map(); nextSteps.set(sessionId, entries) }
    const entry = { key, ...step }
    entries.set(key, [...entries.get(key) ?? [], entry])
    announceNextSteps()
    return () => {
      const current = nextSteps.get(sessionId)
      const list = current?.get(key)
      if (list === undefined || !list.includes(entry)) return
      const rest = list.filter(item => item !== entry)
      if (rest.length > 0) current.set(key, rest)
      else current.delete(key)
      if (current.size === 0) nextSteps.delete(sessionId)
      announceNextSteps()
    }
  }

  function conversationOf(node) {
    return node?.closest?.('[data-conversation-session]') ?? undefined
  }

  /** 先在焦点所在的对话容器内选推荐项，避免其他窗格的收尾框或卡片抢走快捷键。 */
  function recommendedSteps(sessionId, pane) {
    const entries = nextSteps.get(sessionId)
    if (!entries) return []
    const groups = new Map()
    for (const list of entries.values()) {
      for (const item of list) {
        const owner = conversationOf(item.root?.current)
        if (!groups.has(owner)) groups.set(owner, [])
        groups.get(owner).push(item)
      }
    }
    // 焦点不在对话中时，先算出每个窗格的推荐项，再核对它们是否相同。
    const hasOwners = [...groups.keys()].some(Boolean)
    const panes = pane && hasOwners ? [groups.get(pane) ?? []] : [...groups.values()]
    return panes.flatMap(candidates => {
      const key = pickNextStep(candidates)
      return candidates.filter(item => item.key === key)
    })
  }

  function nextStepOf(sessionId, pane) {
    return recommendedSteps(sessionId, pane)[0]?.key
  }

  function runNextStep(sessionId, pane) {
    const entries = recommendedSteps(sessionId, pane)
    const first = entries[0]
    if (!first) return false
    const choice = first.selection?.()
    if (entries.length > 1 && (choice === undefined || entries.some(item => item.key !== first.key || item.selection?.() !== choice))) {
      for (const item of entries) item.ambiguous?.()
      return false
    }
    first.run()
    return true
  }

  /** 每份组件单独登记，按键时再读它所在的窗格和最新的选择。 */
  function useOfferNextStep(sessionId, key, step) {
    const ref = useRef(undefined)
    ref.current = step
    const { kind, order, root } = step ?? {}
    useEffect(() => {
      if (kind === undefined || sessionId === undefined) return undefined
      return offerNextStep(sessionId, key, {
        kind, order, root, selection: () => ref.current?.selection,
        run: () => ref.current?.run(),
        ambiguous: () => ref.current?.ambiguous(),
      })
    }, [sessionId, key, kind, order, root])
  }

  /** 只在快捷键能确定选中的那一份上显示键位。多份候选时返回 null，保留手动选择提示。 */
  function useIsNextStep(sessionId, key, root) {
    const [current, setCurrent] = useState(false)
    useEffect(() => {
      const update = () => {
        const pane = typeof document === 'undefined' ? undefined : conversationOf(document.activeElement)
        const steps = recommendedSteps(sessionId, pane)
        setCurrent(steps.length > 1 ? null : steps[0]?.key === key && steps[0]?.root === root)
      }
      update()
      nextStepWatchers.add(update)
      return () => { nextStepWatchers.delete(update) }
    }, [sessionId, key, root])
    return current
  }

  /** ⌘↵ 在这台设备上的写法（DSH 的 describeBinding）；拿不到就按苹果的写。 */
  function nextStepKeys(shortcuts) {
    try {
      const keys = shortcuts?.describeBinding?.({ code: 'Enter', modifiers: ['primary'] })?.keys
      if (Array.isArray(keys) && keys.length > 0) return keys
    } catch {
      // 拿不到就用下面的默认写法。
    }
    return ['⌘', '↵']
  }

  /** 推荐项里的键位标识（DSH 的 ShortcutKeys）；className 跟着所在的行换。 */
  function NextStepKeys({ app, className = 'dwb-next-keys' }) {
    return h(ui.ShortcutKeys, { keys: nextStepKeys(app.ctx.shortcuts), className })
  }

  /** 主对话区的会话（面板页没有对话时没有）。 */
  function mainViewSession(ctx) {
    if (ctx.layout?.panelInfo?.getSnapshot?.()?.activePanelId != null) return undefined
    return ctx.uiSession?.adapter?.current?.getSnapshot?.()?.key
  }

  /** 按键时的焦点元素：事件路径上的第一个元素，没有就用 activeElement。 */
  function keyTargetOf(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : []
    return path.find(node => node instanceof Element) ?? document.activeElement
  }

  /** 最上面一层弹窗的名字（照 DSH 快捷键的做法）；没有弹窗是 null。 */
  function topModal() {
    const dialogs = document.querySelectorAll(ui.modalSelector)
    const top = dialogs[dialogs.length - 1]
    return top === undefined ? null : top.dataset?.shortcutModal ?? 'other'
  }

  /**
   * 页面上有没有开着、看得见的菜单、候选列表或弹层（OPEN_OVERLAYS）。要把 `visibility: hidden` 算作看不见：
   * rc.3 在窄窗口里把左侧导航做成 role="dialog" 的抽屉，收起时就是这样留在 DOM 里，不带这个选项的
   * checkVisibility 会把它当成开着。
   */
  function overlayOpen() {
    return [...document.querySelectorAll(OPEN_OVERLAYS)].some(node => typeof node.checkVisibility !== 'function'
      || node.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true }))
  }

  /** 这个会话有没有待处理的交互（等待回答、审批、计划审阅）。 */
  function pendingInteractionOf(ctx, sessionId) {
    try {
      const pending = ctx.uiSession?.sessionStatus?.getSnapshot?.()?.get?.(sessionId)?.pendingInteraction
      return pending !== undefined && pending !== null
    } catch {
      return false
    }
  }

  /** 装上 ⌘↵ 的监听和快捷键表里的一行；返回撤销函数。 */
  function installNextStepKeys(app) {
    const { ctx, t } = app
    const disposers = []
    if (typeof ctx.shortcuts?.registerFixed === 'function') {
      try {
        // 固定按键只是在 DSH 和命令面板的快捷键表里列出来，按键由下面的监听处理。
        disposers.push(ctx.shortcuts.registerFixed({
          id: 'dsh-workbench.next-step',
          label: () => t('next.shortcut'),
          keys: nextStepKeys(ctx.shortcuts),
          bindings: [{ code: 'Enter', modifiers: ['meta'] }, { code: 'Enter', modifiers: ['control'] }],
          group: 'input',
        }))
      } catch (error) {
        ctx.logger?.warn?.(`dsh-workbench: next-step shortcut row: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const onKeyDown = (event) => {
      if (!isNextStepChord(event)) return
      const element = keyTargetOf(event)
      const pane = conversationOf(element)
      const sessionId = pane?.getAttribute('data-conversation-session') ?? mainViewSession(ctx)
      const key = nextStepOf(sessionId, pane)
      if (key === undefined) return
      const binding = ctx.sessions?.binding(sessionId)
      const running = binding?.session?.getSnapshot?.()?.running === true
      const focus = focusKindOf(element, () => {
        try {
          return composerIsEmpty(ctx.conversation?.input?.for(binding.ctx)?.state?.getSnapshot())
        } catch {
          return false
        }
      })
      const pending = pendingInteractionOf(ctx, sessionId)
      if (!shouldRunNextStep({ chord: true, focus, modal: topModal(), overlay: overlayOpen(), pending, running, hasTarget: true })) return
      event.preventDefault()
      event.stopPropagation()
      runNextStep(sessionId, pane)
    }
    for (const type of ['focusin', 'focusout']) {
      window.addEventListener(type, announceNextSteps, true)
      disposers.push(() => window.removeEventListener(type, announceNextSteps, true))
    }
    window.addEventListener('keydown', onKeyDown, true)
    disposers.push(() => { window.removeEventListener('keydown', onKeyDown, true) })
    return () => { for (const dispose of disposers.reverse()) dispose() }
  }

  /** 收尾框和新会话卡片两行都可能开着：监听只装一份，最后一个撤走时才拆。 */
  let nextStepMounts = 0
  let nextStepUnmount

  /**
   * 挂上 ⌘↵（引用计数）。各行挂载时调用，返回自己的撤销函数。
   * @param {object} app 入口准备的上下文。
   * @returns {() => void} 撤销函数（重复调用无害）。
   */
  function mountNextStepKeys(app) {
    nextStepMounts += 1
    if (nextStepMounts === 1) nextStepUnmount = installNextStepKeys(app)
    let released = false
    return () => {
      if (released) return
      released = true
      nextStepMounts -= 1
      if (nextStepMounts === 0) {
        nextStepUnmount?.()
        nextStepUnmount = undefined
      }
    }
  }

  // ---- src/client/choice-model.js ----
  /** 收尾和新会话提议的单选状态。提问记录只复用选项文字的规范化。 */

  /**
   * 规范化选项：文字、`{label, detail}`，以及 DSH 提问的 `{label, description}` 都成 `{label, detail?}`。
   * 没有文字的选项丢掉。
   * @param {Array<string | {label?: unknown, detail?: unknown, description?: unknown}> | undefined} options 宿主给的选项。
   * @returns {Array<{label: string, detail?: string}>} 规范化后的选项。
   */
  function choiceOptionsOf(options) {
    if (!Array.isArray(options)) return []
    const list = []
    for (const option of options) {
      if (typeof option === 'string') {
        if (option.trim() !== '') list.push({ label: option })
        continue
      }
      if (typeof option !== 'object' || option === null) continue
      if (typeof option.label !== 'string' || option.label.trim() === '') continue
      const detail = typeof option.detail === 'string' ? option.detail
        : typeof option.description === 'string' ? option.description
          : undefined
      list.push(detail === undefined || detail.trim() === '' ? { label: option.label } : { label: option.label, detail })
    }
    return list
  }

  /** 发送中优先显示本次选择，旧卡片没有答案时按未选处理。 */
  function choicePhaseOf({ answer, sending, live = true } = {}) {
    if (Number.isInteger(sending)) return 'sending'
    if (answer === undefined) return live ? 'pending' : 'none'
    return answer === null ? 'none' : 'answered'
  }

  /** 首项是推荐项。回答后收起其余选项，未选择时全部收起。 */
  function choiceRowsOf(options, { answer, sending, live = true, disabled = false } = {}) {
    const phase = choicePhaseOf({ answer, sending, live })
    return choiceOptionsOf(options).map((option, index) => {
      const hit = index === (phase === 'sending' ? sending : answer)
      let state = 'muted'
      if (phase === 'pending') state = index === 0 ? 'emph' : 'idle'
      else if (hit) state = phase === 'sending' ? 'sending' : 'chosen'
      return {
        index,
        label: option.label,
        detail: option.detail,
        state,
        rest: phase === 'none' || (phase === 'answered' && !hit),
        disabled: phase !== 'pending' || disabled,
      }
    })
  }

  /**
   * 「其余 N 项」开关：有收起来的行才给。选了的卡片写没选的条数；都没选写全部条数。
   * @param {Array<{state: string, rest: boolean}>} rows choiceRowsOf 的结果。
   * @returns {{key: 'choice.more' | 'choice.none', count: number} | undefined} 词典键和条数；没有可收起的行时 undefined。
   */
  function choiceMoreOf(rows) {
    const count = rows.filter(row => row.rest).length
    if (count === 0) return undefined
    return { key: rows.some(row => row.state === 'chosen') ? 'choice.more' : 'choice.none', count }
  }

  // ---- src/client/choice.js ----
  /**
   * 收尾和新会话提议共用单选行，点击或按推荐快捷键后把下标交给宿主发送。
   * 中途提问由 DSH 面板回答，历史记录复用卡片外壳。
   */

  const CHOICE_ZH = {
    'choice.more': '其余 {n} 项',
    'choice.none': '{n} 个选项，没有选',
    'choice.sendFailed': '发送失败：{reason}',
    'choice.retry': '重试',
    'choice.choosePane': '无法确定要使用哪个窗格的选项，请直接点击该窗格中的按钮',
    'choice.expand': '展开',
    'choice.collapse': '收起',
  }

  const CHOICE_EN = {
    'choice.more': '{n} more',
    'choice.none': '{n} options, none chosen',
    'choice.sendFailed': 'Send failed: {reason}',
    'choice.retry': 'Retry',
    'choice.choosePane': 'Select the button in the pane you want to use.',
    'choice.expand': 'Show more',
    'choice.collapse': 'Show less',
  }

  /** DSH 0.4 的轮次末尾整块不能选择文字，卡片自己写明可以选择。 */
  const CHOICE_CSS = `
  .dwb-ch-card{box-sizing:border-box;container-type:inline-size;min-width:0;overflow:hidden;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-card-fill);color:var(--dsw-alias-label-primary);-webkit-user-select:text;user-select:text}
  .dwb-ch-card[data-focus]{border-color:var(--dsw-alias-border-l4)}
  .dwb-ch-card *{box-sizing:border-box}
  .dwb-ch-head{display:flex;align-items:flex-start;gap:10px;min-width:0;padding:10px}
  /* ui-guard: radius DSH 的文件卡里，40 像素图标底框固定是 10 像素（官方 docs/ui-radius.zh.md 写明的特例） */
  .dwb-ch-tile{display:grid;flex:none;place-items:center;width:40px;height:40px;border:.5px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-card-tile-fill);color:var(--dsw-alias-label-secondary)}
  .dwb-ch-titles{display:grid;flex:1 1 auto;align-content:center;justify-items:start;gap:2px;min-width:0;min-height:40px}
  .dwb-ch-title{margin:0;font-size:13px;font-weight:500;line-height:20px;white-space:pre-wrap;overflow-wrap:anywhere}
  .dwb-ch-desc{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;overflow-wrap:anywhere}
  .dwb-ch-desc[data-clamp]{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
  .dwb-ch-expand{padding:0;border:0;background:none;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}
  .dwb-ch-expand:hover{color:var(--dsw-alias-label-secondary)}
  .dwb-ch-body{display:grid;gap:2px;min-width:0;padding:6px;border-top:.5px solid var(--dsw-alias-border-l2)}
  .dwb-ch-inset{display:grid;gap:8px;min-width:0;padding:0 10px 10px 60px}
  @container (max-width:380px){.dwb-ch-inset{padding-left:10px}}
  .dwb-ch-btn{display:inline-flex;align-items:center;gap:4px;height:28px;padding:4px 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-button-floating-fill);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;white-space:nowrap;cursor:pointer}
  .dwb-ch-btn:not(:disabled):hover{background:var(--dsw-alias-button-floating-hover)}
  .dwb-ch-btn:disabled{color:var(--dsw-alias-label-caption);cursor:default}
  .dwb-ch-q{display:grid;gap:6px;min-width:0}
  .dwb-ch-q-head{display:flex;align-items:baseline;gap:8px}
  .dwb-ch-tag{flex:none;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
  .dwb-ch-ask{margin:0;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary);white-space:pre-wrap;overflow-wrap:anywhere}
  .dwb-ch-q[data-done] .dwb-ch-ask{color:var(--dsw-alias-label-secondary)}
  .dwb-ch-opts,.dwb-ch-rest{display:grid;gap:2px}
  .dwb-ch-rest[hidden]{display:none}
  .dwb-ch-opt{display:flex;align-items:center;gap:10px;width:100%;min-height:36px;padding:8px 10px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer}
  .dwb-ch-opts[data-layout=buttons]{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
  .dwb-ch-opts[data-layout=buttons] .dwb-ch-opt{width:auto;max-width:100%;min-height:28px;padding:4px 10px;border:.5px solid transparent;border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
  .dwb-ch-opts[data-layout=buttons] .dwb-ch-opt:first-child{border-color:var(--dsw-alias-border-l3);background:var(--dsw-alias-button-floating-fill);color:var(--dsw-alias-label-primary)}
  .dwb-ch-opts[data-layout=buttons] .dwb-ch-opt:first-child:not(:disabled):hover{background:var(--dsw-alias-button-floating-hover)}
  .dwb-ch-opts[data-layout=buttons] .dwb-ch-opt[data-state=muted]{color:var(--dsw-alias-label-caption)}
  .dwb-ch-opt:focus-visible,.dwb-ch-more:focus-visible,.dwb-ch-link:focus-visible,.dwb-ch-btn:focus-visible,.dwb-ch-expand:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
  .dwb-ch-opt-body{display:grid;flex:1 1 auto;min-width:0;gap:2px}
  .dwb-ch-opt-label,.dwb-ch-opt-detail{overflow-wrap:anywhere}
  .dwb-ch-opt-detail{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
  .dwb-ch-opt-end{display:flex;flex:none;align-items:center;gap:6px;color:var(--dsw-alias-label-tertiary);font-size:12px}
  .dwb-ch-opt-end[aria-hidden=true]{visibility:hidden}
  .dwb-ch-opts .dwb-ch-opt:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-ch-opts .dwb-ch-opt[data-emph],.dwb-ch-opts .dwb-ch-opt[data-emph]:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-ch-opt:disabled{cursor:default}
  .dwb-ch-q[data-done] .dwb-ch-opt[data-state=chosen]{color:var(--dsw-alias-label-secondary)}
  .dwb-ch-opt[data-state=muted]{color:var(--dsw-alias-label-caption)}
  .dwb-ch-opt[data-state=muted] .dwb-ch-opt-detail{color:var(--dsw-alias-label-caption)}
  .dwb-ch-more{display:inline-flex;align-items:center;gap:4px;justify-self:start;height:28px;padding:0 10px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}
  .dwb-ch-more:hover{color:var(--dsw-alias-label-secondary)}
  .dwb-ch-keys{font-size:12px;color:inherit;font-variant-numeric:tabular-nums}
  .dwb-ch-note{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
  .dwb-ch-line{margin:0;display:flex;align-items:center;gap:6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
  .dwb-ch-line[data-tone=error]{color:var(--dsw-alias-state-error-primary)}
  .dwb-ch-link{border:0;background:none;padding:0;font:inherit;color:var(--dsw-alias-label-primary);text-decoration:underline;text-underline-offset:2px;cursor:pointer}
  .dwb-ch-line .dwb-ch-link{flex:none;white-space:nowrap}
  .dwb-ch-spin{display:inline-flex;animation:dwb-ch-spin 1s linear infinite}
  @keyframes dwb-ch-spin{to{transform:rotate(360deg)}}
  @media (prefers-reduced-motion:reduce){.dwb-ch-spin{animation:none}}
  `

  /** 这一份样式挂了几处（各宿主各挂一次），撤掉最后一处才移除。 */
  let choiceStyleMounts = 0
  let removeChoiceStyle

  /**
   * 挂上选择卡片的样式；返回撤销函数（重复调用无害）。
   * @returns {() => void} 撤销函数。
   */
  function mountChoiceStyle() {
    if (choiceStyleMounts === 0) removeChoiceStyle = mountModuleStyle('dsh-workbench-choice', CHOICE_CSS)
    choiceStyleMounts += 1
    let released = false
    return () => {
      if (released) return
      released = true
      choiceStyleMounts -= 1
      if (choiceStyleMounts === 0) {
        removeChoiceStyle?.()
        removeChoiceStyle = undefined
      }
    }
  }

  /**
   * 卡片的外壳，和 DSH 的文件卡同一个样子；给了 icon 就画出顶上一行：图标底框、标题、说明和右边的控件。
   * @param {{focus?: boolean, label?: string, className?: string, testId?: string, rootRef?: {current: unknown}, icon?: string, title?: string, desc?: unknown, trailing?: unknown, children?: unknown}} props
   *   focus：是不是在等用户决定（描边加深一档）；label：读屏念的名字；className：宿主自己的类名；testId：测试用的标记；
   *   rootRef：宿主要拿到卡片的元素时给的 ref（焦点是不是在卡片里要靠它）；icon：DSH 图标的名字；
   *   title、desc、trailing：顶上一行的标题、说明和右边的控件；其余属性（如 data-state）原样带到 section 上。
   */
  function ChoiceCard({ focus = false, label, className, testId, rootRef, icon, title, desc, trailing, children, ...rest }) {
    return h('section', {
      ...rest,
      ref: rootRef,
      className: className === undefined ? 'dwb-ch-card' : `dwb-ch-card ${className}`,
      'data-focus': focus ? '' : undefined,
      'data-testid': testId,
      'aria-label': label,
    },
    icon === undefined ? null : h('div', { className: 'dwb-ch-head' },
      h('span', { className: 'dwb-ch-tile', 'aria-hidden': true }, h(ui[icon], { size: 20 })),
      h('div', { className: 'dwb-ch-titles' },
        h('p', { className: 'dwb-ch-title' }, title),
        desc),
      trailing),
    children)
  }

  /**
   * 卡片标题下面的说明：超过三行收起，带「展开」「收起」。
   * @param {{app: object, text: string}} props app.t 给出文字；text 是说明全文。
   */
  function ChoiceDesc({ app, text }) {
    const ref = useRef(null)
    const [open, setOpen] = useState(false)
    const [overflows, setOverflows] = useState(false)
    useEffect(() => {
      const node = ref.current
      if (node === null || open) return undefined
      const measure = () => { setOverflows(node.scrollHeight > node.clientHeight + 1) }
      measure()
      // 中间栏变窄（打开右侧栏、缩窗口）以后说明可能就超过三行了，要跟着宽度重新量。
      if (typeof ResizeObserver !== 'function') return undefined
      const observer = new ResizeObserver(measure)
      observer.observe(node)
      return () => { observer.disconnect() }
    }, [text, open])
    return h(Fragment, null,
      h('p', { ref, className: 'dwb-ch-desc', 'data-clamp': open ? undefined : '' }, text),
      overflows || open ? h('button', { type: 'button', className: 'dwb-ch-expand', 'aria-expanded': open, onClick: () => setOpen(!open) }, app.t(open ? 'choice.collapse' : 'choice.expand')) : null)
  }

  /** 行尾放什么：发送中的转圈、选中的勾、⌘↵ 键位，或者宿主给的键位提示。 */
  function optionEnd(app, row, { phase, isNext, hint }) {
    if (phase === 'sending' && row.state === 'sending') return h('span', { className: 'dwb-ch-spin' }, h(ui.IconLoadingOutlineRegular, { size: 16 }))
    if (phase === 'answered' && row.state === 'chosen') return h(ui.IconCheckOutlineRegular, { size: 16 })
    if (phase === 'pending' && row.state === 'emph' && isNext) return h(NextStepKeys, { app, className: 'dwb-ch-keys' })
    if (phase === 'pending' && hint !== undefined) return h(ui.ShortcutKeys, { keys: hint, className: 'dwb-ch-keys' })
    return undefined
  }

  /** 一行选项。 */
  function ChoiceOption({ app, row, phase, isNext, hint, button = false, reserveKeys, onChoose }) {
    // 按下鼠标时焦点会先换到这个窗格。给键位留出宽度，避免松开时按钮已经移走。
    const reserved = reserveKeys && row.index === 0 && !isNext
    const end = optionEnd(app, row, { phase, isNext: isNext || reserved, hint })
    return h('button', {
      type: 'button',
      className: 'dwb-ch-opt',
      'data-state': row.state === 'chosen' || row.state === 'muted' ? row.state : undefined,
      'data-emph': row.state === 'emph' || row.state === 'sending' ? '' : undefined,
      role: button ? undefined : 'radio',
      'aria-checked': button ? undefined : row.state === 'chosen',
      disabled: row.disabled,
      onClick: () => { onChoose(row.index) },
    },
    h('span', { className: 'dwb-ch-opt-body' },
      h('span', { className: 'dwb-ch-opt-label' }, row.label),
      row.detail === undefined ? null : h('span', { className: 'dwb-ch-opt-detail' }, row.detail)),
    end === undefined ? null : h('span', { className: 'dwb-ch-opt-end', 'aria-hidden': reserved || undefined }, end))
  }

  /**
   * 一个问题和它的选项。
   * @param {object} props
   * @param {object} props.app 入口上下文（app.t、app.ctx.shortcuts）。
   * @param {string} props.sessionId 会话；⌘↵ 按会话登记推荐项，没有就不登记。
   * @param {string} props.stepKey 推荐项的 key，同一会话里唯一（⌘↵ 靠它认出要执行的那一个）。
   * @param {'wrapup' | 'card'} [props.stepKind] 推荐项的种类（收尾框优先于卡片）。
   * @param {number} [props.stepOrder] 同类里谁优先，数字小的先。
   * @param {string} [props.tag] 题目的短标题。
   * @param {string} [props.ask] 问题；不给就不画题目标题行（已处理的卡片只列选项）。
   * @param {string} [props.label] 没有题目时，选项组读屏念的名字。
   * @param {Array<string | {label: string, detail?: string}>} props.options 选项，第一个是推荐项。
   * @param {number | null} [props.answer] 已选项的下标，null 表示未选，省略表示待回答。
   * @param {number} [props.sending] 发送中选项的下标。
   * @param {(index: number) => void} props.onAnswer 提交选择。
   * @param {boolean} [props.live] 这张卡片现在还能不能回答；不能时按没选显示。
   * @param {boolean} [props.disabled] 宿主不让点（比如正在忙别的）。
   * @param {boolean} [props.offer] 要不要登记成 ⌘↵ 的推荐项（默认登记；旧一轮的卡片不登记，行照样能点）。
   * @param {Array<string[] | undefined>} [props.hints] 每一行行尾的键位提示（如新会话卡片的 Esc）。
   * @param {boolean} [props.keepOptions] 已选后仍列出所有选项，没选时照常收起。
   * @param {'rows' | 'buttons'} [props.layout] 待回答时选项怎么排：一行一项（默认），或者一排按钮（新会话提议）；
   *   回答以后都是一行一项。
   * @param {unknown} [props.afterFirst] 一排按钮时，紧跟在第一个按钮后面的控件（「选项」）。
   * @param {unknown} [props.children] 选项组下方的附加控件。
   * @param {unknown} [props.note] 题目下面附加的一行（宿主自己给的内容，比如另写的回答）。
   */
  function ChoiceQuestion(props) {
    const { app, sessionId, stepKey, stepKind = 'card', stepOrder = 0, tag, ask, label, options, answer, sending, live = true, disabled = false, offer = true, hints, note, onAnswer } = props
    const [expanded, setExpanded] = useState(false)
    const phase = choicePhaseOf({ answer, sending, live })
    const rows = choiceRowsOf(options, { answer, sending, live, disabled })
      .map(row => props.disabledOptions?.includes(row.index) ? { ...row, disabled: true } : row)
    const keep = props.keepOptions && phase === 'answered'
    const more = keep ? undefined : choiceMoreOf(rows)
    const shown = keep ? rows : rows.filter(row => !row.rest)
    const rest = keep ? [] : rows.filter(row => row.rest)
    useEffect(() => { setExpanded(false) }, [stepKey, phase])
    const root = useRef(null)
    const [ambiguous, setAmbiguous] = useState(false)
    const choose = index => {
      setAmbiguous(false)
      if (rows[index]?.disabled === false) onAnswer(index)
    }
    const offered = offer && rows[0]?.disabled === false
    useOfferNextStep(sessionId, stepKey, offered ? {
      kind: stepKind, order: stepOrder, root, selection: JSON.stringify(props.stepOptions ?? options[0]),
      run: () => choose(0), ambiguous: () => setAmbiguous(true),
    } : undefined)
    const isNext = useIsNextStep(sessionId, stepKey, root)
    useEffect(() => { if (isNext !== null || !offered) setAmbiguous(false) }, [isNext, offered])
    const buttons = props.layout === 'buttons' && (phase === 'pending' || phase === 'sending')
    const option = row => h(ChoiceOption, { key: `${row.index}`, app, row, phase, isNext, hint: hints?.[row.index], button: buttons, reserveKeys: buttons && offer && phase === 'pending', onChoose: choose })
    return h('div', { ref: root, className: 'dwb-ch-q', 'data-testid': 'dwb-ch-question', 'data-done': phase === 'answered' || phase === 'none' ? '' : undefined },
      ask === undefined && tag === undefined ? null : h('div', { className: 'dwb-ch-q-head' },
        tag === undefined ? null : h('span', { className: 'dwb-ch-tag' }, tag),
        ask === undefined ? null : h('p', { className: 'dwb-ch-ask' }, ask)),
      h('div', { className: 'dwb-ch-opts', 'data-layout': buttons ? 'buttons' : undefined, role: buttons ? 'group' : 'radiogroup', 'aria-label': ask === undefined || ask === '' ? label : ask },
        buttons ? [option(shown[0]), props.afterFirst, ...shown.slice(1).map(option)] : shown.map(option)),
      props.children,
      ambiguous && offered ? h('p', { className: 'dwb-ch-line', role: 'alert' }, app.t('choice.choosePane')) : null,
      more === undefined ? null : h('button', {
        type: 'button',
        className: 'dwb-ch-more',
        'aria-expanded': expanded,
        onClick: () => { setExpanded(current => !current) },
      },
      h('span', null, app.t(more.key, { n: more.count })),
      h(expanded ? ui.IconChevronDownOutlineRegular : ui.IconChevronRightOutlineRegular, { size: 14 })),
      rest.length === 0 ? null : h('div', { className: 'dwb-ch-rest', hidden: !expanded }, rest.map(option)),
      note === undefined ? null : h('p', { className: 'dwb-ch-note' }, note))
  }

  /**
   * 发送失败的一行：原因和「重试」。
   * @param {{app: object, reason?: string, text?: string, onRetry: () => void}} props
   *   app.t 给出文字；text 是宿主自己的一句话（原因已经写在里面），没有就用 choice.sendFailed 加上 reason；
   *   onRetry 重发上一次的选择。
   */
  function ChoiceFailure({ app, reason, text, onRetry }) {
    return h('p', { className: 'dwb-ch-line', 'data-tone': 'error', role: 'alert' },
      h('span', null, typeof text === 'string' ? text : app.t('choice.sendFailed', { reason })),
      h('button', { type: 'button', className: 'dwb-ch-link', onClick: onRetry }, app.t('choice.retry')))
  }

  // ---- src/client/wrapup.js ----
  /**
   * 收尾框（dsh-workbench/tasks 的网页部分）：画在轮次末尾（conversation.chat.turnTail）其他卡片的最后，
   * 离输入框最近。投影 workbenchWrapUp 给出每一轮的总结、问题和「最新一次还没被回答」。
   *
   * 样子和每轮末尾的其他卡片一样：有问题时标题是问题、说明是总结，下面是选项。
   * 提示词只让模型在有事要用户决定时才收尾；没有问题的多半是旧会话的记录，照旧显示总结和当时列的成果：
   * - 成果里文件、文件夹用 DSH 打开工作区路径的方式（ctx.remote.desktopFiles.open），网页是外部链接
   *   （浏览器打开），其余种类（分支、通过、说明）不能点。
   * - 有问题和选项时，既能点选也能自己填。两种回答都引用问题原文、共用发送和重试。
   * - 回答以后保留各项，选中的打勾，其余变灰。直接发消息只留「N 个选项，没有选」。
   *   回答状态按会话记录判断（lib/choice-answer.js），刷新、往上翻旧轮次都一样。点了关闭不在会话记录里，
   *   由这个浏览器自己记（localStorage），记成没选。
   */

  const WRAPUP_ZH = {
    'wrap.summary': '本轮总结',
    'wrap.disconnected': '和 DSH 的连接已断开',
    'wrap.openFailed': '打开失败：{reason}',
    'wrap.openFailed.unknown': '未知原因',
    'wrap.toolRow': '本轮总结',
    'wrap.close': '关闭',
    'wrap.other': '输入其他答案',
    'wrap.send': '发送消息',
    'next.shortcut': '执行推荐的下一步（输入框为空时）',
  }
  const WRAPUP_EN = {
    'wrap.summary': 'Turn summary',
    'wrap.disconnected': 'the connection to DSH is down',
    'wrap.openFailed': 'Open failed: {reason}',
    'wrap.openFailed.unknown': 'unknown reason',
    'wrap.toolRow': 'Turn summary',
    'wrap.close': 'Close',
    'wrap.other': 'Enter another answer',
    'wrap.send': 'Send message',
    'next.shortcut': 'Run the recommended next step (when the composer is empty)',
  }

  /** 浏览器本地记下各会话关掉了哪几轮的收尾框（只是这台浏览器的偏好，存不了也不影响使用）。 */
  const WRAPUP_CLOSED_STORAGE = 'dsh-workbench.wrapup.closed'
  /** 最多记多少个会话，多了丢最早记下的。 */
  const WRAPUP_CLOSED_LIMIT = 200
  /** 每个会话最多记多少轮，多了丢最早的。 */
  const WRAPUP_CLOSED_TURNS = 50

  /**
   * 按轮次位置找这一轮的收尾条目，并决定这张卡片现在还能不能回答。纯函数。
   * @param {{entries: Array<{turn: number, recap: string, ask?: string, actions?: Array<{label: string, detail?: string}>, results?: Array<object>, answer?: number | {other: string} | null}>, buttonsLive: boolean} | null | undefined} state 投影状态。
   * @param {{turn: number} | undefined} location turnTail 传进来的 TurnLocation；轮次号在 .turn。
   * @param {number[] | undefined} closedTurns 这个会话关掉的收尾框在第几轮。
   * @returns {{entry: object, live: boolean} | undefined} 条目和还能不能回答；这一轮没有收尾时 undefined。
   */
  function wrapUpViewOf(state, location, closedTurns) {
    if (state === null || state === undefined) return undefined
    const number = typeof location?.turn === 'number' ? location.turn : undefined
    if (number === undefined) return undefined
    const entry = state.entries.find(item => item.turn === number)
    if (entry === undefined) return undefined
    const isLatest = state.entries[state.entries.length - 1] === entry
    return { entry, live: isLatest && state.buttonsLive && !(Array.isArray(closedTurns) && closedTurns.includes(number)) }
  }

  /** 读浏览器本地记下的「关掉的收尾框」；坏的、读不到的都当没有。 */
  function readClosedWrapUps(storage) {
    const value = JSON.parse(storage().getItem(WRAPUP_CLOSED_STORAGE) ?? '{}')
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {}
  }

  /** 存的值里是哪些轮次：旧版每个会话只记一个数字，数组里只留整数，去重、按轮次排好。 */
  function turnsOf(value) {
    const list = Number.isInteger(value) ? [value] : Array.isArray(value) ? value.filter(Number.isInteger) : []
    return [...new Set(list)].sort((left, right) => left - right)
  }

  /**
   * 这个会话关掉了哪几轮的收尾框。
   * @param {string} sessionId 会话。
   * @param {() => Storage} storage 浏览器存储（测试换成假的）。
   * @returns {number[]} 轮次，从早到晚；没关过或读不到时是空数组。
   */
  function closedWrapUpTurns(sessionId, storage = () => globalThis.localStorage) {
    try {
      return turnsOf(readClosedWrapUps(storage)[sessionId])
    } catch {
      return []
    }
  }

  /**
   * 记下这个会话关掉了第几轮的收尾框；存不了就算了（这个窗口里照样收起，只是刷新后会再出现）。
   * @param {string} sessionId 会话。
   * @param {number} turn 轮次。
   * @param {() => Storage} storage 浏览器存储（测试换成假的）。
   */
  function rememberClosedWrapUp(sessionId, turn, storage = () => globalThis.localStorage) {
    try {
      let all
      try {
        all = readClosedWrapUps(storage)
      } catch {
        all = {}
      }
      const turns = turnsOf(all[sessionId]).filter(item => item !== turn)
      if (turns.length >= WRAPUP_CLOSED_TURNS) turns.splice(0, turns.length - WRAPUP_CLOSED_TURNS + 1)
      turns.push(turn)
      delete all[sessionId]
      all[sessionId] = turns
      const ids = Object.keys(all)
      for (const id of ids.slice(0, Math.max(0, ids.length - WRAPUP_CLOSED_LIMIT))) delete all[id]
      storage().setItem(WRAPUP_CLOSED_STORAGE, JSON.stringify(all))
    } catch {
      // 存不了：调用方照样在这个窗口里收起。
    }
  }

  /** 成果的图标（都是 DSH 的图标）：文件、文件夹、网页、分支、通过、说明。 */
  const RESULT_ICONS = {
    file: 'IconPaperclipOutlineRegular',
    folder: 'IconFolderOpenOutlineRegular',
    web: 'IconGlobeOutlineRegular',
    branch: 'IconBranchOutlineRegular',
    passed: 'IconCheckCircleOutlineRegular',
    note: 'IconInfoOutlineRegular',
  }

  /**
   * 一项成果。文件、文件夹整行是按钮（点了请 DSH 打开），网页整行是外部链接，其余只是文字。
   * @param {{app: object, result: {kind: string, title: string, detail?: string, location?: string}, onOpen: (result: object) => void}} props
   */
  function ResultRow({ app, result, onOpen }) {
    const web = result.kind === 'web' && /^https?:\/\//i.test(result.location ?? '')
    const path = (result.kind === 'file' || result.kind === 'folder') && typeof result.location === 'string' && result.location !== ''
    const body = [
      h('span', { className: 'dwb-wrapup-res-ico' }, h(ui[RESULT_ICONS[result.kind]] ?? ui.IconInfoOutlineRegular, { size: 16 })),
      h('span', { className: 'dwb-wrapup-res-title' }, result.title),
      result.detail === undefined ? null : h('span', { className: 'dwb-wrapup-res-detail' }, result.detail),
      web || path ? h('span', { className: 'dwb-wrapup-res-go' }, h(ui.IconRightUpOutlineRegular, { size: 14 })) : null,
    ]
    if (web) {
      return h('li', null, h('a', { className: 'dwb-wrapup-res', 'data-open': '', href: result.location, target: '_blank', rel: 'noreferrer noopener' }, body))
    }
    if (path) {
      return h('li', null, h('button', { type: 'button', className: 'dwb-wrapup-res', 'data-open': '', onClick: () => { onOpen(result) } }, body))
    }
    return h('li', null, h('div', { className: 'dwb-wrapup-res' }, body))
  }

  /** 轮次末尾的收尾框。 */
  function WrapUpBox(props) {
    const { app, turn, useProjection, sessionId } = props
    const turnNumber = turn.turn
    const [closedTurns, setClosedTurns] = useState(() => closedWrapUpTurns(sessionId))
    const view = wrapUpViewOf(useProjection('workbenchWrapUp'), turn, closedTurns)
    useEffect(() => { setClosedTurns(closedWrapUpTurns(sessionId)) }, [sessionId, turnNumber])
    if (!view) return null
    // 同一轮的后一次工具调用可以替换卡片。旧投影没有 callId，仍要比较文案和选项。
    const key = JSON.stringify([sessionId, turnNumber, view.live, view.entry])
    return [h(WrapUpEntry, { key, app, sessionId, turnNumber, view, setClosedTurns })]
  }

  /** 选项下的单行回答。草稿跟这次提问一起存在，发送失败时仍能修改。 */
  function WrapUpOther({ app, sending, busy, onAnswer }) {
    const [draft, setDraft] = useState('')
    const composing = useRef(false)
    const label = app.t('wrap.other')
    const other = draft.trim()
    const submit = () => {
      if (other && !busy && !composing.current) onAnswer({ other })
    }
    const keyDown = event => {
      if (/^[0-9]$/.test(event.key)) event.stopPropagation()
      if (event.key !== 'Enter') return
      event.stopPropagation()
      if (composing.current || event.nativeEvent?.isComposing || event.isComposing || event.keyCode === 229 || event.nativeEvent?.keyCode === 229) return
      event.preventDefault()
      if (!event.repeat) submit()
    }
    return h('div', { className: 'dwb-wrapup-other' },
      h('input', {
        type: 'text', value: draft, placeholder: label, 'aria-label': label, enterKeyHint: 'send',
        disabled: busy,
        onChange: event => setDraft(event.target.value),
        onCompositionStart: () => { composing.current = true },
        onCompositionEnd: () => { composing.current = false },
        onKeyDown: keyDown,
      }),
      h('button', { type: 'button', disabled: busy || !other, 'aria-label': app.t('wrap.send'), onClick: submit },
        sending ? h('span', { className: 'dwb-ch-spin' }, h(ui.IconLoadingOutlineRegular, { size: 16 }))
          : h(other ? ui.IconSendOutlineRegular : ui.IconEditOutlineRegular, { size: 16 })))
  }

  /** 每次有效调用拥有自己的发送、确认及重试状态。 */
  function WrapUpEntry({ app, sessionId, turnNumber, view, setClosedTurns }) {
    const { entry } = view
    const [sending, setSending] = useState(undefined)
    const [sent, setSent] = useState(undefined)
    const [failure, setFailure] = useState(undefined)
    const [openFailure, setOpenFailure] = useState(undefined)
    const current = useRef(true)
    const pending = useRef(false)
    useEffect(() => {
      current.current = true
      return () => { current.current = false }
    }, [])
    const recorded = entry.answer === undefined ? sent : entry.answer
    // 自填只在回答后占最后一行，不计入待选项数，也不参与快捷键。
    const otherIndex = entry.actions?.length
    const answer = recorded?.other ? otherIndex : recorded
    const phase = choicePhaseOf({ answer, sending, live: view.live && entry.actions !== undefined })
    const choose = async choice => {
      if (!current.current || pending.current || phase !== 'pending') return
      const other = !Number.isInteger(choice)
      const text = other ? choice.other : entry.actions[choice].label
      if (!text.trim()) return
      // 与 DSH 一样使用 getRandomValues，普通 HTTP 页面也可用。
      const requestId = wrapUpReplyPrefix(entry, other) + crypto.getRandomValues(new Uint32Array(4)).join('-')
      pending.current = true
      setSending(other ? otherIndex : choice)
      setFailure(undefined)
      const reason = await sendUserMessage(app, sessionId, replyMessageText(entry.ask, text), 'wrap.disconnected', requestId)
      if (!current.current) return
      pending.current = false
      setSending(undefined)
      if (reason === undefined) {
        current.current = false
        setSent(choice)
      } else setFailure({ reason, choice })
    }
    const open = async (result) => {
      setOpenFailure(undefined)
      try {
        const reply = await app.ctx.remote.desktopFiles.open({ path: result.location })
        // 宿主接口的回答：ok 不是 true 就是没打开，原因取 error.message，没有就取 error.code。
        if (reply !== null && typeof reply === 'object' && reply.ok !== true) {
          const error = typeof reply.error === 'object' && reply.error !== null ? reply.error : {}
          setOpenFailure(typeof error.message === 'string' ? error.message : typeof error.code === 'string' ? error.code : app.t('wrap.openFailed.unknown'))
        }
      } catch (error) {
        setOpenFailure(error instanceof Error ? error.message : String(error))
      }
    }
    const close = () => {
      current.current = false
      rememberClosedWrapUp(sessionId, turnNumber)
      setClosedTurns(current => (current.includes(turnNumber) ? current : [...current, turnNumber]))
    }
    const failed = phase === 'pending' && failure !== undefined
    const lines = entry.results !== undefined || entry.actions !== undefined || failed || openFailure !== undefined
    return h(ChoiceCard, {
      focus: phase === 'pending' || phase === 'sending',
      label: app.t('wrap.summary'),
      className: 'dwb-wrapup',
      testId: 'dwb-wrapup-box',
      // DSH 0.4 用这个标记把轮次末尾的卡片排成同一种间距。
      'data-turn-card': '',
      icon: entry.ask === undefined ? 'IconChecklistOutlineRegular' : 'IconQuestionOutlineRegular',
      title: entry.ask ?? app.t('wrap.summary'),
      desc: h(ChoiceDesc, { app, text: entry.recap }),
      trailing: phase === 'pending'
        ? h(ui.Button, { variant: 'ghost', className: 'dwb-wrapup-close', 'aria-label': app.t('wrap.close'), onClick: close },
          h(ui.IconCloseOutlineRegular, { size: 16 }))
        : null,
    },
    !lines ? null : h('div', { className: 'dwb-ch-body' },
    entry.results === undefined ? null : h('ul', { className: 'dwb-wrapup-results' },
      entry.results.map((result, at) => h(ResultRow, { key: `${at}`, app, result, onOpen: open }))),
    entry.actions === undefined ? null : h(ChoiceQuestion, {
      app,
      sessionId,
      stepKey: `wrap:${turnNumber}`,
      stepKind: 'wrapup',
      stepOrder: 0,
      label: entry.ask,
      options: recorded?.other ? [...entry.actions, { label: recorded.other }] : entry.actions,
      answer,
      keepOptions: true,
      sending,
      live: view.live,
      onAnswer: index => { void choose(index) },
    }, phase === 'pending' || phase === 'sending'
      ? h(WrapUpOther, { app, busy: phase === 'sending', sending: sending === otherIndex, onAnswer: choose })
      : null),
    !failed ? null : h(ChoiceFailure, { app, reason: failure.reason, onRetry: () => { void choose(failure.choice) } }),
    openFailure === undefined ? null : h('p', { className: 'dwb-wrapup-note', 'data-tone': 'error', role: 'alert' }, app.t('wrap.openFailed', { reason: openFailure }))))
  }

  /** wrap_up 工具调用的折叠行：收成一行，标题「本轮总结」，摘要取总结的第一行。 */
  function WrapUpToolRow(props) {
    const { app, phase, block } = props
    const recap = phase === 'preparing' ? undefined : block?.args?.text('recap')
    return h(ui.DisclosureRow, {
      icon: h(ui.IconChecklistOutlineRegular, { size: 14 }),
      title: app.t('wrap.toolRow'),
      open: false,
      expandable: false,
      onToggle: () => {},
      collapsedContent: toolRowSummary(recap === undefined ? undefined : firstLine(recap)),
    })
  }

  /** 总结的第一行（工具行摘要用），超长截断。 */
  function firstLine(text) {
    const line = text.trim().split('\n')[0] ?? ''
    return line.length > 60 ? `${line.slice(0, 60)}…` : line
  }

  /**
   * 挂收尾框、工具行和 ⌘↵；返回撤销函数（那一行在插件页里关掉时，入口用它撤掉这些界面）。
   * @param {object} app 入口准备的上下文。
   * @returns {() => void} 撤销函数。
   */
  function applyWrapUp(app) {
    const { ctx } = app
    const disposers = [
      mountNextStepKeys(app),
      mountChoiceStyle(),
      ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register(
        { name: 'conversation.chat.turnTail', id: 'dsh-workbench-wrapup', order: 80 },
        (props) => h(WrapUpBox, { app, ...props }))),
      ctx.slots.inject('tool.call.toolview', () => ctx.slots.register(
        { name: 'tool.call.toolview', key: 'wrap_up' },
        (props) => h(WrapUpToolRow, { app, ...props }))),
    ]
    return () => { for (const dispose of disposers.reverse()) dispose() }
  }

  defineFeature('tasks', {
    inject: TODO_LIST_INJECT,
    zh: { ...TODO_LIST_ZH, ...CHOICE_ZH, ...WRAPUP_ZH }, en: { ...TODO_LIST_EN, ...CHOICE_EN, ...WRAPUP_EN },
    mount: app => mountSequence(app, applyTodoList, applyWrapUp),
  })

  // ---- lib/notify-defaults.js ----
  /**
   * 系统通知（dsh-workbench/notify）宿主与客户端共用的默认配置。
   * 无 Node 依赖，宿主直接 import，客户端由 scripts/build-client.mjs 拼进 lib/client.js。
   */

  /** 通知哪几种事件的键（完成、等待审批、等待回答、计划待审）。 */
  const NOTIFY_EVENT_KEYS = ['completed', 'approval', 'question', 'planReview']

  /** 默认不通知的预设 ID。 */
  const DEFAULT_EXCLUDED_PRESETS = ['whale', 'whale-dream']

  /** 默认配置：四种事件都通知、排除配置列出的预设、前台不发、通知不写回复内容。 */
  function defaultNotifyConfig() {
    return {
      events: { completed: true, approval: true, question: true, planReview: true },
      excludedPresets: [...DEFAULT_EXCLUDED_PRESETS],
      notifyForeground: false,
      showFirstLine: false,
    }
  }

  // ---- src/client/notify.js ----
  /**
   * 系统通知（dsh-workbench/notify 的网页部分）。
   *
   * 订阅 ctx.uiSession.sessionStatus 的 running 和 pendingInteraction：
   * 会话完成、出错、等待审批、等待回答、计划待审，而 DSH 不在前台时，发系统通知（网页的
   * Notification）。标题是会话名，正文默认只写状态。同一会话连续变化只留
   * 最新一条（新的通知出来前先关掉旧的）。点通知回到 DSH 并打开那个会话。
   *
   * 会话列表快照里可能还没有 agentPreset，所以
   * 要发通知又不知道预设时，先 refreshProjections 补齐再决定；还读不到就照常发，同时记
   * 一条日志（notificationsBetween 保持纯函数，补齐在 admitUnknownPresets）。
   *
   * 配置存宿主（/api/dsh-workbench.notify.config，文件在 $DSH_HOME/dsh-workbench/notify.json）：
   * 通知哪几种事件、不通知哪些预设的会话（默认排除指定预设）、DSH 在前台时也通知、
   * 通知里显示回复的第一句。配置页挂在插件页这一行的「配置」上（plugins.row.config）。
   */

  const NOTIFY_ZH = {
    'notify.state.completed': '已完成',
    'notify.state.error': '运行出错',
    'notify.state.ended': '已结束',
    'notify.state.approval': '等待审批',
    'notify.state.question': '等待回答',
    'notify.state.planReview': '计划待审',
    'notify.stateLine': '{state}：{line}',
    'notify.page.summary': 'DSH 不在前台时发送 macOS 通知；点击通知打开对应会话。',
    'notify.page.summaryWindows': 'DSH 不在前台时发送系统通知；点击通知打开对应会话。',
    'notify.page.events': '会话进入这些状态时通知',
    'notify.page.event.completed': '完成或出错',
    'notify.page.event.approval': '等待审批',
    'notify.page.event.question': '等待回答',
    'notify.page.event.planReview': '计划待审',
    'notify.page.presets': '不通知这些预设的会话',
    'notify.page.other': '其他',
    'notify.page.notifyForeground': 'DSH 在前台时也发送通知',
    'notify.page.showFirstLine': '在通知里显示回复的第一句',
    'notify.page.showFirstLineHint': 'macOS 通知中心会保留通知里的文字。',
    'notify.page.showFirstLineHintWindows': 'Windows 通知中心会保留通知里的文字。',
    'notify.page.permissionInfo': '首次发送通知时，macOS 会请求通知权限；可在“系统设置 → 通知 → DeepSeek Harness”中修改。',
    'notify.page.permissionInfoWindows': '可在“设置 → 系统 → 通知”中修改通知权限；DeepSeek Harness 发出第一条通知后才会出现在列表中。开启“请勿打扰”时，通知只进入通知中心，不弹出。',
    'notify.page.retry': '重试',
    'notify.form.unavailable': '通知设置暂不可用',
  }
  const NOTIFY_EN = {
    'notify.state.completed': 'Completed',
    'notify.state.error': 'Turn failed',
    'notify.state.ended': 'Ended',
    'notify.state.approval': 'Waiting for approval',
    'notify.state.question': 'Waiting for an answer',
    'notify.state.planReview': 'Plan review',
    'notify.stateLine': '{state}: {line}',
    'notify.page.summary': 'Sends macOS notifications while DSH is not in the foreground. Clicking a notification opens its session.',
    'notify.page.summaryWindows': 'Sends system notifications while DSH is not in the foreground. Clicking a notification opens its session.',
    'notify.page.events': 'Notify when a session enters these states',
    'notify.page.event.completed': 'Completed or failed',
    'notify.page.event.approval': 'Waiting for approval',
    'notify.page.event.question': 'Waiting for an answer',
    'notify.page.event.planReview': 'Plan review',
    'notify.page.presets': 'Skip sessions on these agent presets',
    'notify.page.other': 'Other',
    'notify.page.notifyForeground': 'Also notify while DSH is in the foreground',
    'notify.page.showFirstLine': 'Show the first line of the reply in the notification',
    'notify.page.showFirstLineHint': 'macOS Notification Center keeps the text of notifications.',
    'notify.page.showFirstLineHintWindows': 'Windows keeps the text of notifications in notification center.',
    'notify.page.permissionInfo': 'macOS asks for notification permission the first time. Change it in System Settings → Notifications → DeepSeek Harness.',
    'notify.page.permissionInfoWindows': 'Change notification permission in Settings → System → Notifications. DeepSeek Harness is listed there only after it sends its first notification. With Do not disturb on, notifications go to notification center without popping up.',
    'notify.page.retry': 'Retry',
    'notify.form.unavailable': 'Notification settings are unavailable',
  }

  /** 事件键 → 词条键（完成、等待审批、等待回答、计划待审）。 */
  const EVENT_KIND = { approval: 'approval', question: 'question', 'plan-review': 'planReview' }

  /** 客户端起手的默认配置（与宿主共用 defaultNotifyConfig）。 */
  function defaultConfig() {
    return defaultNotifyConfig()
  }

  /**
   * 两个 sessionStatus 快照之间该发哪些通知。纯函数：前台判断、预设和标题的查表都由
   * 调用方注入，测试里好造。
   * @param {Map|null} prev 上一个快照（null 表示刚起步，不触发）。
   * @param {Map} next 当前快照（sessionId → {running, pendingInteraction}）。
   * @param {object} config 当前配置。
   * @param {boolean} frontmost DSH 是否在前台。
   * @param {(sessionId: string) => string | undefined} presetOf 会话 → 已知的预设 id。
   * @returns {{sessionId: string, event: string}[]} 该发的通知。
   */
  function notificationsBetween(prev, next, config, frontmost, presetOf) {
    if (prev === null) return []
    if (frontmost && !config.notifyForeground) return []
    const batch = []
    for (const [sessionId, status] of next) {
      const before = prev.get(sessionId)
      const event = eventEdgeOf(before, status)
      if (event === undefined) continue
      if (!config.events[event]) continue
      const preset = presetOf(sessionId)
      if (preset !== undefined && config.excludedPresets.includes(preset)) continue
      batch.push({ sessionId, event })
    }
    return batch
  }

  /** 一个会话这次变化落在哪种事件上（一次变化只报一种，等待类的变化优先于完成）。 */
  function eventEdgeOf(before, status) {
    const interaction = status?.pendingInteraction
    if (interaction !== undefined) {
      const kind = EVENT_KIND[interaction.kind]
      if (kind !== undefined && before?.pendingInteraction?.key !== interaction.key) return kind
      return undefined
    }
    if (before?.running === true && status?.running === false) return 'completed'
    return undefined
  }

  /**
   * 候选里预设未知的先补齐再决定去留。等待期间其他候选也可能刚好读到预设。
   * @param {{sessionId: string, event: string}[]} candidates 候选通知。
   * @param {object} config 当前配置。
   * @param {{presetOf: (sessionId: string) => string | undefined, refreshPresetOf: (sessionId: string) => Promise<string | undefined>, onUnknownPreset: (sessionId: string) => void}} deps 查表、补齐和日志。
   * @returns {Promise<{sessionId: string, event: string}[]>} 去留之后的候选。
   */
  async function admitUnknownPresets(candidates, config, deps) {
    const admitted = []
    for (const item of candidates) {
      const refreshed = deps.presetOf(item.sessionId) ?? await deps.refreshPresetOf(item.sessionId)
      if (refreshed !== undefined && config.excludedPresets.includes(refreshed)) continue
      if (refreshed === undefined) deps.onUnknownPreset(item.sessionId)
      admitted.push(item)
    }
    return admitted
  }

  /** 通知配置的读取器：宿主是真身，这里只是缓存；配置页保存成功后用宿主回答里的配置调 set，正在跑的监听下一次就用新的。 */
  function createNotifyConfig(app) {
    let config
    let revision = 0
    const load = async () => {
      const mine = ++revision
      try {
        const response = await fetch('api/dsh-workbench.notify.config', { credentials: 'same-origin' })
        if (!response.ok) return
        const body = await response.json()
        if (!Array.isArray(body?.excludedPresets) || !body.excludedPresets.every(id => typeof id === 'string' && id.trim())
          || typeof body.notifyForeground !== 'boolean' || typeof body.showFirstLine !== 'boolean'
          || NOTIFY_EVENT_KEYS.some(key => typeof body.events?.[key] !== 'boolean')) return
        if (mine !== revision) return
        config = adoptConfig(body, config ?? defaultConfig())
        return config
      } catch {
        // 监听器保留已有快照，编辑页必须重新取得有效配置。
      }
    }
    return { load, get: () => config, set: next => { revision++; config = next } }
  }

  /** 从接口回答里挑认识的字段；不认识的忽略，缺的保持原值。 */
  function adoptConfig(body, fallback) {
    if (typeof body !== 'object' || body === null) return fallback
    const events = { ...fallback.events }
    for (const key of Object.keys(events)) {
      if (typeof body.events?.[key] === 'boolean') events[key] = body.events[key]
    }
    const excludedPresets = Array.isArray(body.excludedPresets)
      ? body.excludedPresets.filter(preset => typeof preset === 'string' && preset !== '')
      : fallback.excludedPresets
    return {
      events,
      excludedPresets,
      notifyForeground: body.notifyForeground === true,
      showFirstLine: body.showFirstLine === true,
    }
  }

  /** DSH 在不在前台（别的程序在最前时页面没有焦点）。 */
  function isFrontmost() {
    return document.hasFocus()
  }

  /** 发通知；同一会话只留最新一条。点通知回到 DSH 并打开那个会话。 */
  function createNotifier(app) {
    const live = new Map()
    return {
      show(sessionId, title, body) {
        if (typeof Notification === 'undefined' || Notification.permission === 'denied') return
        live.get(sessionId)?.close()
        const notification = new Notification(title, { body })
        notification.onclick = () => {
          try { window.focus() } catch { /* 拒绝聚焦就算了：打开会话仍会执行 */ }
          app.ctx.get('uiWorkspace')?.openSession(sessionId)
        }
        live.set(sessionId, notification)
        notification.onclose = () => { if (live.get(sessionId) === notification) live.delete(sessionId) }
      },
    }
  }

  /** running 变为 false 只表示本轮结束。只在最后一个 turn/start 之后查找同一轮的结果和可选的回复预览。 */
  async function turnNotification(app, sessionId, showFirstLine) {
    let reference
    try {
      reference = app.ctx.sessions.retain(sessionId, { source: 'workbenchNotify' })
      await reference.ready
      const entries = reference.binding.eventSource.getSnapshot().entries
      const start = entries.findLastIndex(entry => entry.event.type === 'turn/start')
      const turn = entries[start]?.event.data?.turn
      if (!Number.isSafeInteger(turn) || turn < 1) return { state: 'ended' }
      let state = 'ended', line
      for (let at = entries.length - 1; at > start; at--) {
        const { type, event } = entries[at]
        if (type !== 'event' || event.data?.turn !== turn) continue
        if (event.type === 'turn/end') {
          // 列表可能比会话窗口先收到新消息。两个时间都来自宿主的会话记录。
          const lastPromptAt = app.ctx.sessions.list.getSnapshot().byId[sessionId]?.projectionValues?.sessionListMetadata?.lastPromptAt
          if (event.time < lastPromptAt) return { state: 'ended' }
          const outcome = cardTurnOutcome(event.data.reason)
          if (outcome === 'stopped') return { state: 'stopped' }
          if (outcome === 'done') state = 'completed'
          if (outcome === 'error') state = 'error'
          if (!showFirstLine) break
        }
        if (showFirstLine && !line && event.type === 'assistant/message') {
          const first = blocksText(event.data.message?.content).trim().split('\n')[0]
          line = first.length > 60 ? `${first.slice(0, 60)}…` : first
        }
      }
      return { state, line }
    } catch {
      return { state: 'ended' }
    } finally {
      reference?.release()
    }
  }

  /** 从消息的内容块里拼文字。 */
  function blocksText(content) {
    if (!Array.isArray(content)) return ''
    return content.map(block => (block?.type === 'text' && typeof block.text === 'string' ? block.text : '')).join('')
  }

  /** 会话用的预设（列表行里带着投影值；没有就 undefined，由 admitUnknownPresets 补齐）。 */
  function presetReader(app) {
    const read = (sessionId) => {
      const summary = app.ctx.sessions?.list.getSnapshot().byId[sessionId]
      const preset = summary?.projectionValues?.agentPreset
      return typeof preset === 'string' ? preset : undefined
    }
    const refresh = async (sessionId) => {
      try {
        await app.ctx.sessions?.refreshProjections(sessionId)
      } catch {
        return undefined
      }
      return read(sessionId)
    }
    return { read, refresh }
  }

  /**
   * 订阅会话状态，按状态转换发通知；返回停订函数。
   * @param {object} app 入口上下文。
   * @param {object} configStore 配置读取器。
   * @returns {() => void} 停订函数。
   */
  function startWatcher(app, configStore) {
    const notifier = createNotifier(app)
    const presets = presetReader(app)
    // 客户端守卫的 ctx 不暴露 logger，日志直接进网页控制台。
    const log = console
    let prev = app.ctx.uiSession.sessionStatus.getSnapshot()
    const pending = new Map()
    const onStatus = () => {
      const next = app.ctx.uiSession.sessionStatus.getSnapshot()
      const config = configStore.get()
      const candidates = config ? notificationsBetween(prev, next, config, isFrontmost(), presets.read) : []
      for (const id of pending.keys()) {
        const status = next.get(id)
        if (!status || status.running !== prev?.get(id)?.running || status.pendingInteraction?.key !== prev?.get(id)?.pendingInteraction?.key
          || status.pendingInteraction?.kind !== prev?.get(id)?.pendingInteraction?.kind) pending.delete(id)
      }
      for (const item of candidates) pending.set(item.sessionId, item)
      prev = next
      if (!candidates.length) return
      void admitUnknownPresets(candidates, config, {
        presetOf: presets.read,
        refreshPresetOf: presets.refresh,
        onUnknownPreset: (sessionId) => { log.warn(`dsh-workbench/notify: 未读取到会话 ${sessionId} 的预设，仍发送通知`) },
      }).then((batch) => {
        for (const item of batch) {
          const { sessionId, event } = item
          if (pending.get(sessionId) !== item) continue
          const show = ({ state = event, line } = {}) => {
            if (pending.get(sessionId) !== item) return
            pending.delete(sessionId)
            if (state === 'stopped') return
            const current = configStore.get()
            if (!current?.events[event] || (isFrontmost() && !current.notifyForeground)
              || current.excludedPresets.includes(presets.read(sessionId))) return
            const title = app.ctx.sessions?.list.getSnapshot().byId[sessionId]?.displayTitle ?? sessionId
            const label = app.t(`notify.state.${state}`)
            notifier.show(sessionId, title, current.showFirstLine && line ? app.t('notify.stateLine', { state: label, line }) : label)
          }
          if (event === 'completed') {
            void turnNotification(app, sessionId, configStore.get().showFirstLine).then(show)
          } else {
            show()
          }
        }
      }).catch(error => { log.warn(`dsh-workbench/notify: 决定通知时出错：${error instanceof Error ? error.message : String(error)}`) })
    }
    const dispose = app.ctx.effect(() => app.ctx.uiSession.sessionStatus.subscribe(onStatus), '@miint-sunny/dsh-workbench/notify: session status watcher')
    return () => { pending.clear(); dispose() }
  }

  // ---------- 配置页（插件页 → 工作台 → 系统通知 → 配置） ----------

  /**
   * 配置页里写到操作系统的三句（概要、第一句的说明、权限说明）用哪组词条。插件页这一行的概要也用这组的 summary。
   * @param {'macos' | 'windows' | 'linux'} platform clientPlatform() 的结果。
   * @returns {{summary: string, showFirstLineHint: string, permissionInfo: string}} 词条键；Windows 以外的平台照 macOS 的原句。
   */
  function notifyPageCopy(platform) {
    return platform === 'windows'
      ? { summary: 'notify.page.summaryWindows', showFirstLineHint: 'notify.page.showFirstLineHintWindows', permissionInfo: 'notify.page.permissionInfoWindows' }
      : { summary: 'notify.page.summary', showFirstLineHint: 'notify.page.showFirstLineHint', permissionInfo: 'notify.page.permissionInfo' }
  }

  /** 配置页。 */
  function NotifyConfigPage(props) {
    const { app } = props
    const [loaded, setLoaded] = useState(undefined)
    const [draft, setDraft] = useState(undefined)
    const [presets, setPresets] = useState([])
    const [saving, setSaving] = useState(false)
    const [failed, setFailed] = useState(undefined)
    const [attempt, retry] = useState(0)
    const [unavailable, setUnavailable] = useState(false)
    useEffect(() => {
      let live = true
      void (async () => {
        const config = await app.notifyConfig.load()
        if (!live) return
        if (!config) { setUnavailable(true); return }
        setLoaded(config)
        setDraft(config)
        const roster = await app.ctx.remote.agentPresets?.list?.()
        if (live && roster?.ok) setPresets(roster.value.presets)
      })()
      return () => { live = false }
    }, [attempt])
    const t = app.t
    if (unavailable) return h('div', { role: 'alert' }, t('notify.form.unavailable'),
      h(ui.Button, { size: 'sm', onClick: () => { setUnavailable(false); retry(n => n + 1) } }, t('notify.page.retry')))
    if (draft === undefined) return null
    const copy = notifyPageCopy(clientPlatform())
    const dirty = JSON.stringify(draft) !== JSON.stringify(loaded)
    const toggleEvent = (key) => setDraft(current => ({ ...current, events: { ...current.events, [key]: !current.events[key] } }))
    const togglePreset = (id) => setDraft(current => ({
      ...current,
      excludedPresets: current.excludedPresets.includes(id)
        ? current.excludedPresets.filter(preset => preset !== id)
        : [...current.excludedPresets, id],
    }))
    const toggleFlag = (key) => setDraft(current => ({ ...current, [key]: !current[key] }))
    const save = async () => {
      setSaving(true)
      try {
        const response = await fetch('api/dsh-workbench.notify.config', {
          method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(draft),
        })
        const body = await response.json().catch(() => undefined)
        if (!response.ok || body?.ok !== true) throw new Error(body?.message ?? `HTTP ${response.status}`)
        const config = adoptConfig(body.config, draft)
        app.notifyConfig.set(config)
        setLoaded(config)
        setDraft(config)
        setFailed(undefined)
      } catch (error) {
        setFailed(error instanceof Error ? error.message : String(error))
      } finally {
        setSaving(false)
      }
    }
    const eventRows = [['completed', 'notify.page.event.completed'], ['approval', 'notify.page.event.approval'], ['question', 'notify.page.event.question'], ['planReview', 'notify.page.event.planReview']]
    return h('div', { className: 'dwb-notify-page' },
      h('p', { className: 'dwb-notify-hint' }, t(copy.summary)),
      h('div', { className: 'dwb-notify-group' },
        h('h4', null, t('notify.page.events')),
        ...eventRows.map(([key, label]) => h(ui.Checkbox, {
          key, checked: draft.events[key], label: t(label), onChange: () => { toggleEvent(key); setFailed(undefined) },
        }))),
      h('div', { className: 'dwb-notify-group' },
        h('h4', null, t('notify.page.presets')),
        ...presets.map(preset => h(ui.Checkbox, {
          key: preset.id,
          checked: draft.excludedPresets.includes(preset.id),
          label: preset.name ?? preset.id,
          onChange: () => { togglePreset(preset.id); setFailed(undefined) },
        }))),
      h('div', { className: 'dwb-notify-group' },
        h('h4', null, t('notify.page.other')),
        h(ui.Checkbox, { checked: draft.notifyForeground, label: t('notify.page.notifyForeground'), onChange: () => { toggleFlag('notifyForeground'); setFailed(undefined) } }),
        h('div', null,
          h(ui.Checkbox, { checked: draft.showFirstLine, label: t('notify.page.showFirstLine'), onChange: () => { toggleFlag('showFirstLine'); setFailed(undefined) } }),
          h('p', { className: 'dwb-notify-hint' }, t(copy.showFirstLineHint)))),
      h('div', { className: 'dwb-notify-info' }, t(copy.permissionInfo)),
      h(ui.SettingsForm, {
        labels: settingsFormLabels(t, failed, 'notify.form.unavailable'),
        state: { available: true, writable: true, dirty, invalid: false, saving, failed: failed !== undefined },
        onSave: () => { void save() },
        onDiscard: () => { setDraft(loaded); setFailed(undefined) },
      }))
  }

  /** plugins.row.config 的条目：summary 一句话，page 是配置页。 */
  function NotifyConfigEntry(props) {
    const { app, view } = props
    return view === 'summary' ? app.t(notifyPageCopy(clientPlatform()).summary) : h(NotifyConfigPage, { app })
  }

  /**
   * 挂通知功能：会话状态订阅 + 配置页；返回撤销函数（那一行关掉时入口调用）。
   * @param {object} app 入口准备的上下文。
   * @returns {() => void} 撤销函数。
   */
  function applyNotify(app) {
    const { ctx } = app
    app.notifyConfig = createNotifyConfig(app)
    const stopWatcher = startWatcher(app, app.notifyConfig)
    const reload = () => { void app.notifyConfig.load() }
    const offReset = ctx.on('connection/reset', reload)
    reload()
    const disposers = registerRowConfig(ctx, 'notify', (props) => h(NotifyConfigEntry, { app, ...props }))
    return () => {
      for (const dispose of disposers) dispose()
      offReset()
      stopWatcher()
    }
  }

  defineFeature('notify', { zh: NOTIFY_ZH, en: NOTIFY_EN, mount: applyNotify })

  // ---- lib/rerun-defaults.js ----
  /**
   * 重新生成和编辑重发（dsh-workbench/rerun）宿主与客户端共用的默认配置。
   * 无 Node 依赖，宿主直接 import，客户端由 scripts/build-client.mjs 拼进 lib/client.js。
   */

  /** 默认配置：分叉后不归档原会话（归档了也只在左栏恢复，先默认保守）。 */
  function defaultRerunConfig() {
    return { archiveOriginal: false }
  }

  // ---- src/client/rerun.js ----
  /**
   * 重新生成和编辑重发（dsh-workbench/rerun 的网页部分）。往 conversation.chat.assistant-actions 注册一个条目（order 20，官方
   * 点赞点踩是 10，「在新对话中分支」是内置按钮在插槽条目后面）：回答下方的图标排多
   * 「重新生成」「编辑消息」两个按钮，都是从这一轮提问之前分叉出新会话再发，主对话区
   * 切过去，原会话保持原样。
   *
   * 分叉点取 turn.start.seq - 1：始终是一个真实事件（第一轮开始之前也有权限、沙箱等
   * 事件，所以第一轮也能重新生成；已装的第三方「编辑并重发」取提问事件的 seq - 1，
   * 子会话末尾会多一个空轮次头，不照搬）。日志里提问先以 agent/inbox/spliced 入队，紧接着
   * 才是 turn/start，所以这个分叉点正好是那条入队事件，子会话带着这条还没被领走的原提问，
   * 不处理会把同一问跑两遍。重发前先把继承来的排队消息删掉
   * （clearInheritedQueue）。
   *
   * 中途插过话的轮次（聊天节点里 kind 是 'steering'，见 ui-chat 的 conversation-nodes/
   * message.ts：提问是 'user'，插话是 'steering'，注入的上下文是 'context'）重发会悄悄
   * 丢掉插话，置灰并写原因。提问带图片、文件、@ 引用或技能的，重发文字带不上它们：「重新生成」改为分叉后
   * 由宿主端把分叉出的会话继承的那条排队消息原样再投递一次（forkAndReplay，宿主路由在 lib/rerun-state.js），
   * 图片、文件、引用和技能都在那条消息里；「编辑消息」仍置灰（改了文字就不是原样）。
   *
   * prompt 一被接受就返回 ok；模型那边出错不会让 prompt 返回不 ok，而是子会话里出现一
   * 个失败的轮次，那不算发送失败。
   */

  /** 本功能要的 DSH 服务（并进 main.js 的 INJECT，去重）。 */
  const RERUN_INJECT = ['uiWorkspace']

  /** 本功能的中文界面文字；键以 `rerun.` 开头。 */
  const RERUN_ZH = {
    'rerun.action.regenerate': '重新生成',
    'rerun.action.edit': '编辑消息',
    'rerun.regenerate': '重新生成：分叉出新会话并重发此消息',
    'rerun.edit': '编辑消息：编辑后在分叉出的新会话中重发',
    'rerun.working': '正在分叉…',
    'rerun.reason.running': '会话进行中，结束后才能重发',
    'rerun.reason.attachments': '这一轮的消息包含图片、文件、@ 引用或技能，只能重新生成，不能编辑',
    'rerun.reason.steered': '这一轮中途插入过消息，无法重发',
    'rerun.reason.noFork': '当前会话不支持分叉，无法重发',
    'rerun.forkFailed': '分叉失败：{reason}',
    'rerun.retry': '重试',
    'rerun.pendingReplay': '带附件的消息未发送。',
    'rerun.notice.draftKept': '消息未发送，已保留当前草稿。',
    'rerun.unsent': '未发送的原文',
    'rerun.dismiss': '关闭',
    'rerun.notice.sendFailed': '消息未发送：{reason}。原文已恢复到输入框。',
    'rerun.notice.replayFailed': '重新生成失败：{reason}',
    'rerun.queueTimeout': '排队消息加载超时，请核对新会话中的队列后重试。',
    'rerun.replay.notLoaded': '分叉出的会话未加载',
    'rerun.replay.notIdle': '分叉出的会话进行中',
    'rerun.replay.notQueued': '排队消息里没有原消息',
    'rerun.replay.queueChanged': '无法确认原消息，请检查新会话中的排队消息',
    'rerun.childCreated': '已创建新会话，未发送消息。重试时将使用该会话。',
    'rerun.notice.forked': '已从“{title}”第 {turn} 轮之前分叉，原会话保留。',
    'rerun.notice.forkedNoTitle': '已从第 {turn} 轮之前分叉，原会话保留。',
    'rerun.disconnected': '和 DSH 的连接已断开',
    'rerun.editor.label': '编辑消息',
    'rerun.editor.hint': '从此消息之前分叉出新会话并在其中发送；原会话保留。',
    'rerun.editor.cancel': '取消',
    'rerun.editor.send': '发送消息',
    'rerun.page.summary': '“重新生成”和“编辑消息”均分叉出新会话。',
    'rerun.page.after': '分叉会话',
    'rerun.page.archive': '分叉后归档原会话',
    'rerun.page.archiveHint': '重新生成或编辑重发成功后归档原会话；可在侧边栏取消归档。',
    'rerun.form.unavailable': '重新生成设置暂不可用',
  }

  /** 本功能的英文界面文字，键和 RERUN_ZH 一一对应。 */
  const RERUN_EN = {
    'rerun.action.regenerate': 'Regenerate',
    'rerun.action.edit': 'Edit message',
    'rerun.regenerate': 'Regenerate: fork a new session and resend this message',
    'rerun.edit': 'Edit message: resend in the forked session after editing',
    'rerun.working': 'Forking…',
    'rerun.reason.running': 'The session is running. Resend after it finishes.',
    'rerun.reason.attachments': "This turn's message has images, files, @ references or skills, so it can be regenerated but not edited",
    'rerun.reason.steered': 'This turn has messages sent mid-turn, so it cannot be resent',
    'rerun.reason.noFork': 'This session does not support forking, so it cannot be resent',
    'rerun.forkFailed': 'Fork failed: {reason}',
    'rerun.retry': 'Retry',
    'rerun.pendingReplay': 'The message with attachments was not sent.',
    'rerun.notice.draftKept': 'Message not sent. Your current draft is unchanged.',
    'rerun.unsent': 'Unsent message',
    'rerun.dismiss': 'Close',
    'rerun.notice.sendFailed': 'The message was not sent: {reason}. The original text was restored to the input box.',
    'rerun.notice.replayFailed': 'Regenerate failed: {reason}',
    'rerun.queueTimeout': 'The queue timed out. Check the new session’s queue before retrying.',
    'rerun.replay.notLoaded': 'the forked session is not loaded',
    'rerun.replay.notIdle': 'the forked session is running',
    'rerun.replay.notQueued': 'the original message is not among the queued messages',
    'rerun.replay.queueChanged': 'Check the queue in the new session. The original message could not be verified.',
    'rerun.childCreated': 'The new session was created. The message was not sent. Retrying will use that session.',
    'rerun.notice.forked': 'Forked from before turn {turn} of "{title}". The original session is kept.',
    'rerun.notice.forkedNoTitle': 'Forked from before turn {turn}. The original session is kept.',
    'rerun.disconnected': 'the connection to DSH is down',
    'rerun.editor.label': 'Edit message',
    'rerun.editor.hint': 'Forks a new session from before this message and sends there; the original session is kept.',
    'rerun.editor.cancel': 'Cancel',
    'rerun.editor.send': 'Send message',
    'rerun.page.summary': 'Regenerate and Edit message both fork a new session.',
    'rerun.page.after': 'Fork session',
    'rerun.page.archive': 'Archive the original session after forking',
    'rerun.page.archiveHint': 'Archives the original session after a successful regenerate or edit-and-resend; it can be unarchived from the sidebar.',
    'rerun.form.unavailable': 'Regenerate settings are unavailable',
  }

  // ---------- 纯函数：找这一轮和它的提问 ----------

  /**
   * 从内容块里拼提问文字：全部是 text 块才是纯文本提问；有别的块（图片、文件等）重发
   * 带不上，返回 undefined。
   * @param {unknown} content 聊天节点 data.content（ContentBlock[]）。
   * @returns {string | undefined} 拼好的文字；不是纯文本时 undefined。
   */
  function rerunTextOf(content) {
    if (!Array.isArray(content)) return undefined
    let text = ''
    for (const block of content) {
      if (block?.type !== 'text' || typeof block.text !== 'string') return undefined
      text += block.text
    }
    return text
  }

  /**
   * 这一轮里人写的消息节点（提问 kind 'user'、中途插话 kind 'steering'；注入的上下文是
   * 'context'，不算）。按节点在轮次里的顺序。
   * @param {object} snapshot useChat 的 ChatSnapshot。
   * @param {number} turnNumber 轮次号。
   * @returns {{kind: string, data: object}[]} 人写的消息节点。
   */
  function rerunHumanInputsOf(snapshot, turnNumber) {
    const keys = snapshot.locations?.getTurn?.(turnNumber)
    if (!Array.isArray(keys)) return []
    const humans = []
    for (const key of keys) {
      const node = snapshot.nodes?.get?.(key)
      if (node?.kind === 'user' || node?.kind === 'steering') humans.push({ kind: node.kind, data: node.data })
    }
    return humans
  }

  /**
   * 找一条已完成的助手消息属于哪一轮、这一轮的提问是什么、从哪里分叉。官方「分支」就
   * 用 turn-tail 的 closing.finalNode.messageId 找轮次（ui-chat/src/client/apply.ts）。
   * 纯函数。
   * @param {object | null | undefined} snapshot useChat 的 ChatSnapshot。
   * @param {string} messageId 这一条助手消息的 id。
   * @returns {{ok: true, turn: object, forkAtSeq: number, text: string | undefined, replay: boolean} | {ok: false, reason: 'notFound' | 'steered'}} 结果；notFound 时不渲染按钮。
   *   提问带图片、文件、@ 引用或技能时 replay 为 true、text 为 undefined：只能原样重放，不能编辑。
   */
  const RERUN_TURN_INDEX = new WeakMap()

  /** 按 turns Map 懒建 messageId → turn 索引，流式每帧查找从 O(T²) 降为 O(T)。 */
  function rerunTurnByMessage(turns, messageId) {
    let cached = RERUN_TURN_INDEX.get(turns)
    if (cached === undefined || cached.size !== turns.size) {
      const byMessage = new Map()
      for (const candidate of turns.values()) {
        const id = candidate?.data?.get?.('turn-tail')?.closing?.finalNode?.messageId
        if (typeof id === 'string' && id !== '' && !byMessage.has(id)) byMessage.set(id, candidate)
      }
      cached = { size: turns.size, byMessage }
      RERUN_TURN_INDEX.set(turns, cached)
    }
    return cached.byMessage.get(messageId)
  }

  function rerunTarget(snapshot, messageId) {
    const miss = reason => ({ ok: false, reason })
    if (typeof messageId !== 'string' || messageId === '') return miss('notFound')
    const turns = snapshot?.timeline?.turns
    if (!(turns instanceof Map)) return miss('notFound')
    const turn = rerunTurnByMessage(turns, messageId)
    if (turn === undefined) return miss('notFound')
    const startSeq = turn.start?.seq
    if (!Number.isSafeInteger(startSeq)) return miss('notFound')
    const forkAtSeq = startSeq - 1
    if (forkAtSeq < 0) return miss('notFound')
    const humans = rerunHumanInputsOf(snapshot, turn.turn)
    const questions = humans.filter(node => node.kind === 'user')
    if (questions.length === 0) return miss('notFound')
    if (questions.length > 1 || humans.some(node => node.kind === 'steering')) return miss('steered')
    const question = questions[0].data
    const text = rerunTextOf(question.content)
    if (text === undefined || (question.referenceLabels?.length ?? 0) > 0 || (question.skillNames?.length ?? 0) > 0) {
      return { ok: true, turn, forkAtSeq, text: undefined, replay: true, messageId: question.messageId }
    }
    if (text.trim() === '') return miss('notFound')
    return { ok: true, turn, forkAtSeq, text, replay: false }
  }

  /**
   * useChat 的比较函数：只比会变的字段，快照重发布不触发重渲染。
   * @param {object} a 上一次 rerunTarget 的结果。
   * @param {object} b 这一次的结果。
   * @returns {boolean} 相同是 true。
   */
  function rerunSameTarget(a, b) {
    if (a === b) return true
    if (a?.ok !== b?.ok) return false
    if (a.ok === false) return a.reason === b.reason
    return (a.forkAtSeq === b.forkAtSeq && a.text === b.text && a.replay === b.replay && a.messageId === b.messageId)
      && (a.turn === b.turn
        || (a.turn?.turn === b.turn?.turn && a.turn?.start?.seq === b.turn?.start?.seq))
  }

  /**
   * 把快照查出来的目标和会话状态（useSession、useAccess 读的）合起来，决定这一轮能不能
   * 重发。轮次本身的原因（插过话）先于环境原因（分叉权限、运行中）：等会话结束
   * 也救不了前一种，悬停提示要写救不了的那一个。纯函数。
   * @param {object} target rerunTarget 的结果。
   * @param {{running: boolean, forkAllowed: boolean}} session 会话状态。
   * @returns {{ok: true, turn: object, forkAtSeq: number, text: string | undefined, replay: boolean} | {ok: false, reason: string}} 合并后的结果。
   */
  function mergeRerunAvailability(target, { running, forkAllowed }) {
    if (target.ok === false) return target
    if (forkAllowed === false) return { ok: false, reason: 'noFork' }
    if (running === true) return { ok: false, reason: 'running' }
    return target
  }

  // ---------- 分叉再发送 ----------

  /** 等子会话的 inbox 投影载入的最长毫秒数；载入前它读出来是 undefined。分叉后不重发的功能（回到某条消息之前）也用它，所以导出。 */
  const INBOX_WAIT_MS = 3000

  /**
   * 读子会话「下一轮」队列里排着的消息。inbox 投影还没载入（读出 undefined）时等它第一次
   * 有值，超过 waitMs 还没有就报错，保留子会话和原消息。
   * @param {object} session 子会话的 ISession。
   * @param {number} waitMs 最长等待毫秒数。
   * @returns {Promise<{id: string, source: {kind: string}}[]>} 排着的消息。
   */
  function readNextTurnQueue(session, waitMs, t) {
    const face = session.projections.faceOf('inbox')
    const read = () => face.getSnapshot()?.['next-turn']
    const now = read()
    if (now !== undefined) return Promise.resolve(now)
    return new Promise((resolve, reject) => {
      let unsubscribe, settled = false
      const finish = (done, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        done(value)
        unsubscribe?.()
      }
      const timer = setTimeout(() => {
        finish(reject, Object.assign(new Error(t('rerun.queueTimeout')), { code: 'queue-timeout' }))
      }, waitMs)
      try {
        unsubscribe = face.subscribe(() => {
          try {
            const rows = read()
            if (rows !== undefined) finish(resolve, rows)
          } catch (error) { finish(reject, error) }
        })
        if (settled) unsubscribe?.()
      } catch (error) { finish(reject, error) }
    })
  }

  /**
   * 删掉子会话从源会话继承来的、来源是用户的排队消息。分叉点 turn.start.seq - 1 是这一轮提问
   * 入队的 agent/inbox/spliced 事件（日志里提问先入队，下一个事件才是 turn/start），子会话因此
   * 带着这条还没被领走的原提问；不删的话，重发的那条之外原提问还会再跑一轮（编辑重发还会先
   * 把没改的原文跑一遍）。别的来源的排队消息（系统注入）留着。
   * @param {object} session 子会话的 ISession。
   * @param {number} waitMs 等 inbox 投影载入的最长毫秒数。
   * @returns {Promise<void>} 删完时。
   * @throws {Error} 宿主不让删时（带宿主给的原因）；调用方当作提问没发出去。
   */
  async function clearInheritedQueue(session, waitMs, t) {
    for (const row of await readNextTurnQueue(session, waitMs, t)) {
      if (row.source?.kind !== 'user') continue
      const result = await session.updateQueue(row.id, { kind: 'remove' })
      if (result?.ok !== true) {
        const error = new Error(result?.error?.message ?? 'session/queue-remove-failed')
        if (result?.ok === false) error.code = 'queue-remove-refused'
        throw error
      }
    }
  }

  // 即使工作区关联或改名失败，DSH 也能报告已创建的副本。重试时沿用这个 ID。
  function rerunChild(deps, request) {
    return request.childId ?? deps.fork({
      sessionId: request.sessionId, atSeq: request.atSeq, increaseTitle: true,
      ...(request.onCreated ? { onCreated: request.onCreated } : {}),
    })
  }

  /**
   * 分叉出新会话、切过去、把提问发出去。依赖全部注入，测试用假的。分叉失败抛出（调用方
   * 写在图标排下面）；发送失败不抛：子会话已经建好并切过去了，不回头删，原文放回子会话
   * 的输入框并在那里提示。
   * @param {object} deps 依赖：fork、using、openSession、archiveSession、inputFor、titleOf、t、warn；可选 inboxWaitMs（等 inbox 投影的最长毫秒数）。
   * @param {{sessionId: string, atSeq: number, turn: number, text: string, archiveOriginal: boolean}} request 坐标和要发的文字（turn 是轮次号，提示文字里用）。
   * @returns {Promise<{outcome: 'sent' | 'send-failed', childId: string}>} 发送的结局。
   * @throws {Error} 分叉失败（fork 或持有子会话失败）时。
   */
  async function forkAndResend(deps, request) {
    const text = String(request.text ?? '')
    if (text.trim() === '') throw new Error('rerun text must not be empty')
    const childId = await rerunChild(deps, request)
    return deps.using(childId, { source: 'workbenchRerun' }, async reference => {
      await reference.ready
      deps.openSession(childId)
      let result
      try {
        await clearInheritedQueue(reference.binding.session, deps.inboxWaitMs ?? INBOX_WAIT_MS, deps.t)
        result = await reference.binding.session.prompt([{ type: 'text', text }], 'queue')
      } catch (error) {
        result = { ok: false, error: { message: error instanceof Error ? error.message : String(error) } }
      }
      const input = deps.inputFor(reference.binding.ctx)
      if (result.ok !== true) {
        const reason = result.error?.message ?? deps.t('rerun.disconnected')
        try {
          if (composerIsEmpty(input?.state?.getSnapshot?.())) {
            input.setDraft(text)
            input.notify('error', deps.t('rerun.notice.sendFailed', { reason }))
          } else {
            deps.keepUnsent?.(childId, text)
            input?.notify('error', deps.t('rerun.notice.draftKept'))
          }
        } catch (error) {
          // 输入框放不回去（conversation 服务没装上之类）：子会话已经打开，没有别的界面可用。
          deps.warn?.(`dsh-workbench/rerun: 把原文放回输入框失败：${error instanceof Error ? error.message : String(error)}`)
        }
        return { outcome: 'send-failed', childId }
      }
      await announceFork(deps, request, input)
      return { outcome: 'sent', childId }
    })
  }

  /**
   * 提问发出去（或重放）以后的收尾：在子会话的输入框上提示是从哪一轮之前分叉的，按设置归档原会话。
   * @param {object} deps forkAndResend 的依赖。
   * @param {{sessionId: string, turn: number, archiveOriginal: boolean}} request 原会话和轮次号。
   * @param {object | undefined} input 子会话的输入框服务。
   * @returns {Promise<void>} 收尾完时；提示或归档失败只记日志。
   */
  async function announceFork(deps, request, input) {
    const title = deps.titleOf?.(request.sessionId)
    const params = { turn: String(request.turn) }
    const notice = typeof title === 'string' && title !== ''
      ? deps.t('rerun.notice.forked', { ...params, title })
      : deps.t('rerun.notice.forkedNoTitle', params)
    try {
      input?.notify('info', notice)
    } catch (error) {
      // 提示发不出去不影响结果：会话已经切过去、提问已经重发。
      deps.warn?.(`dsh-workbench/rerun: 显示分叉提示失败：${error instanceof Error ? error.message : String(error)}`)
    }
    if (request.archiveOriginal) {
      try {
        await deps.archiveSession(request.sessionId)
      } catch (error) {
        // 归档失败只记日志：提问已经重发，原会话留着也一样。
        deps.warn?.(`dsh-workbench/rerun: 归档原会话失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  /** 宿主重放能报的原因（lib/rerun-state.js 的 replayQueuedMessage），各有界面文字 rerun.replay.*。 */
  const REPLAY_REASONS = new Set(['notLoaded', 'notIdle', 'notQueued', 'queueChanged'])

  /**
   * 分叉出新会话、切过去，请宿主把它继承的那条排队消息原样再投递一次（提问带图片、文件、@ 引用或技能的轮次用）。
   * 分叉点和 forkAndResend 一样，子会话带着还没被领走的原提问；这里不删它也不重发文字，图片、文件、引用和技能都在那条消息里。
   * 依赖全部注入，测试用假的。分叉失败抛出；重放失败不抛：子会话已经建好并切过去了，在它的输入框上写原因。
   * @param {object} deps forkAndResend 的依赖，另加 replay（POST /api/dsh-workbench.rerun.replay，回答 {ok} 或 {ok: false, reason}）。
   * @param {{sessionId: string, atSeq: number, turn: number, archiveOriginal: boolean}} request 坐标（turn 是轮次号，提示文字里用）。
   * @returns {Promise<{outcome: 'sent' | 'replay-failed', childId: string}>} 结局。
   * @throws {Error} 分叉失败（fork 或持有子会话失败）时。
   */
  async function forkAndReplay(deps, request) {
    const childId = request.retry?.sessionId ?? await rerunChild(deps, request)
    return deps.using(childId, { source: 'workbenchRerun' }, async reference => {
      await reference.ready
      deps.openSession(childId)
      let result, replay = request.retry
      try {
        if (!replay) {
          const rows = await readNextTurnQueue(reference.binding.session, deps.inboxWaitMs ?? INBOX_WAIT_MS, deps.t)
          const users = rows.filter(row => row.source?.kind === 'user')
          const original = users.find(row => request.messageId === undefined ? users.length === 1 : row.id === request.messageId)
          if (original) replay = { sessionId: childId, messageId: original.id }
        }
        result = replay ? await deps.replay(replay) : { ok: false, reason: 'notQueued' }
      } catch (error) {
        result = { ok: false, message: error instanceof Error ? error.message : String(error) }
      }
      const input = deps.inputFor(reference.binding.ctx)
      if (result?.ok !== true) {
        if (replay && typeof result?.retryId === 'string') {
          deps.keepReplay?.(childId, { ...request, retry: { ...replay, retryId: result.retryId } })
        } else if (request.retry && result?.reason !== 'notIdle' && result?.reason !== 'notLoaded') {
          deps.keepReplay?.(childId, undefined)
        }
        const reason = REPLAY_REASONS.has(result?.reason) ? deps.t(`rerun.replay.${result.reason}`) : (result?.message ?? deps.t('rerun.disconnected'))
        try {
          input?.notify('error', deps.t('rerun.notice.replayFailed', { reason }))
        } catch (error) {
          // 输入框提示不了（conversation 服务没装上之类）：子会话已经打开，没有别的界面可用。
          deps.warn?.(`dsh-workbench/rerun: 无法显示重放失败的提示：${error instanceof Error ? error.message : String(error)}`)
        }
        return { outcome: 'replay-failed', childId }
      }
      if (request.retry) deps.keepReplay?.(childId, undefined)
      await announceFork(deps, request, input)
      return { outcome: 'sent', childId }
    })
  }

  /** 从入口上下文拼 forkAndResend 的依赖（测试注入假的）；检查点的 checkpointsForkSession 也用它。 */
  function rerunDepsOf(app) {
    const { ctx } = app
    return {
      fork: request => ctx.sessions.fork(request),
      using: (id, options, operation) => ctx.sessions.using(id, options, operation),
      openSession: childId => { ctx.uiWorkspace?.openSession(childId) },
      archiveSession: id => ctx.uiWorkspace?.archiveSession(id),
      keepReplay: (id, request) => app.keepRerunReplay?.(id, request),
      keepUnsent: (id, text) => app.keepRerunText?.(id, text),
      inputFor: actx => ctx.get('conversation')?.input?.for(actx),
      titleOf: id => ctx.sessions?.list?.getSnapshot?.().byId[id]?.displayTitle,
      t: app.t,
      warn: message => { console.warn(message) },
      replay: async request => {
        const response = await fetch('api/dsh-workbench.rerun.replay', {
          method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request),
        })
        return response.json()
      },
    }
  }

  // ---------- 行配置（宿主是真身，这里缓存） ----------

  /** 行配置的读取器：宿主是真身，这里只是缓存；每次重发前 load 一次。 */
  function createRerunConfig() {
    let config = defaultRerunConfig(), revision = 0, confirmed = 0
    const read = async () => {
      const mine = ++revision
      try {
        const response = await fetch('api/dsh-workbench.rerun.config', { credentials: 'same-origin' })
        if (response.ok) {
          const body = await response.json()
          // 只有后来的保存或有效读取才确认了新值。后读仍在途或已失败时不能沿用旧的开启缓存。
          if (mine !== revision) return confirmed === revision ? config : undefined
          if (typeof body?.archiveOriginal === 'boolean') {
            config = { archiveOriginal: body.archiveOriginal }
            confirmed = mine
            return config
          }
        }
      } catch {
        // 读不到就按默认值重发（开关只管归档，不该拦着重发）。
      }
      if (mine === revision) config = defaultRerunConfig()
      return undefined
    }
    const load = async () => await read() ?? defaultRerunConfig()
    return { load, read, get: () => config, set: next => { confirmed = ++revision; config = next } }
  }

  // ---------- 界面 ----------

  /** 浮层和图标排之间留的空隙、浮层和对话容器边之间留的边距。 */
  const RERUN_POPOVER_GAP = 8
  const RERUN_POPOVER_INSET = 12

  /**
   * 算编辑框／错误行浮层的位置：按对话容器定位，不被输入框盖住、不超出对话栏。纯函数。
   * 宽度 min(560, 容器宽 - 24)；水平夹在容器内；容器里图标排上方放得下就放上方，放不下
   * 才放下方；最大高度不超过那一侧的可用空间（再被视口高度压一道）。
   * @param {{left: number, top: number, bottom: number}} anchorRect 图标排的矩形。
   * @param {{left: number, top: number, bottom: number, width: number}} containerRect 对话容器（`[data-conversation-session]`）的矩形。
   * @param {{height: number}} viewport 视口。
   * @param {{height: number}} size 浮层量出来的自然高度。
   * @returns {{left: number, top: number, width: number, maxHeight: number, placement: 'above' | 'below'}} 位置。
   */
  function placeRerunPopover(anchorRect, containerRect, viewport, size) {
    const inset = Math.min(RERUN_POPOVER_INSET * 2, containerRect.width)
    const width = Math.min(560, containerRect.width - inset)
    const minLeft = containerRect.left + RERUN_POPOVER_INSET
    const maxLeft = containerRect.left + containerRect.width - RERUN_POPOVER_INSET - width
    const left = Math.min(Math.max(anchorRect.left, minLeft), Math.max(minLeft, maxLeft))
    const roomAbove = anchorRect.top - containerRect.top - RERUN_POPOVER_GAP
    const roomBelow = containerRect.bottom - anchorRect.bottom - RERUN_POPOVER_GAP
    const fitsAbove = size.height <= roomAbove
    const maxHeight = Math.max(0, Math.min(fitsAbove ? roomAbove : roomBelow, viewport.height - 24))
    const top = fitsAbove
      ? anchorRect.top - RERUN_POPOVER_GAP - Math.min(size.height, maxHeight)
      : anchorRect.bottom + RERUN_POPOVER_GAP
    return {
      left: Math.round(left), top: Math.round(top), width: Math.round(width),
      maxHeight: Math.round(maxHeight), placement: fitsAbove ? 'above' : 'below',
    }
  }

  /** 两个位置结果是否相同（setPlace 的收敛判断，避免每次渲染都触发重渲染）。 */
  function rerunSamePlace(a, b) {
    return a !== undefined && b !== undefined
      && a.left === b.left && a.top === b.top && a.width === b.width
      && a.maxHeight === b.maxHeight && a.placement === b.placement
  }

  /** 图标排条目：两个按钮，编辑框和错误行是按对话容器定位的 fixed 浮层。 */
  function RerunActions(props) {
    const { app, sessionId, messageId, useChat, useSession, useAccess } = props
    const t = app.t
    const target = useChat(snapshot => rerunTarget(snapshot, messageId), rerunSameTarget)
    const running = useSession(session => session.running === true || session.removed === true)
    const forkAllowed = useAccess('session/fork')
    const view = mergeRerunAvailability(target, { running, forkAllowed })
    const [editing, setEditing] = useState(false)
    const [draft, setDraft] = useState('')
    const [busy, setBusy] = useState(false)
    const [failure, setFailure] = useState(undefined)
    const [lastText, setLastText] = useState(undefined)
    const child = useRef()
    const [place, setPlace] = useState(undefined)
    const anchorRef = useRef(null)
    const popRef = useRef(null)
    const hidden = !view.ok && view.reason === 'notFound'
    const open = !hidden && (editing || failure !== undefined)
    /** 按图标排和对话容器的当前矩形重算浮层位置；找不到容器就按视口当容器。 */
    const remeasure = useCallback(() => {
      const anchor = anchorRef.current
      const pop = popRef.current
      if (anchor === null || pop === null) return
      const host = anchor.closest('[data-conversation-session]')
      const container = host ?? document.documentElement
      const next = placeRerunPopover(
        anchor.getBoundingClientRect(),
        container.getBoundingClientRect(),
        { height: window.innerHeight },
        { height: pop.offsetHeight },
      )
      setPlace(prev => (rerunSamePlace(prev, next) ? prev : next))
    }, [])
    React.useLayoutEffect(() => {
      if (!open) {
        setPlace(undefined)
        return undefined
      }
      remeasure()
      // 窗口缩放、对话区滚动（scroll 不冒泡，用捕获在 window 上听）都重算位置。
      window.addEventListener('resize', remeasure)
      window.addEventListener('scroll', remeasure, true)
      return () => {
        window.removeEventListener('resize', remeasure)
        window.removeEventListener('scroll', remeasure, true)
      }
    }, [open, remeasure])
    // 打开着的时候每次渲染都重摆（打字把浮层撑高、错误行出现这类变化）。
    React.useLayoutEffect(() => {
      if (open) remeasure()
    })
    if (hidden) return null
    const blocked = !view.ok
    const disabled = blocked || busy
    const blockedText = blocked ? t(`rerun.reason.${view.reason}`) : undefined
    // 带附件的轮次只能原样重新生成：编辑消息置灰，提示写原因。
    const editBlocked = blocked || view.replay === true
    const editBlockedText = blocked ? blockedText : t('rerun.reason.attachments')
    const run = async text => {
      if (disabled) return
      setBusy(true)
      setFailure(undefined)
      setLastText(text)
      try {
        const config = await app.rerunConfig.load()
        const request = {
          sessionId, atSeq: view.forkAtSeq, turn: view.turn.turn, archiveOriginal: config.archiveOriginal === true,
          messageId: view.messageId, childId: child.current, onCreated: id => { child.current = id },
        }
        // 提问带附件的轮次没有可重发的文字（view.text 是 undefined），原样重放继承的排队消息。
        if (text === undefined) await forkAndReplay(rerunDepsOf(app), request)
        else await forkAndResend(rerunDepsOf(app), { ...request, text })
        child.current = undefined
      } catch (error) {
        setFailure(error instanceof Error ? error.message : String(error))
      } finally {
        setBusy(false)
      }
    }
    const startEdit = () => {
      setDraft(view.text)
      setEditing(true)
    }
    const cancelEdit = () => {
      if (busy) return
      setEditing(false)
    }
    const canSend = !disabled && draft.trim() !== ''
    const icon = name => busy
      ? h(ui.IconLoadingOutlineRegular, { size: 14 })
      : h(name, { size: 14 })
    return h('span', { className: 'dwb-rr', ref: anchorRef },
      h(ui.Tooltip, { label: busy ? t('rerun.working') : (blocked ? blockedText : t('rerun.regenerate')), side: 'bottom' },
        h('button', {
          type: 'button', className: 'dwb-rr-act', 'aria-label': t('rerun.action.regenerate'),
          'aria-disabled': disabled || undefined, 'aria-busy': busy || undefined,
          'data-unavailable': blocked || undefined, onClick: blocked ? undefined : () => { void run(view.text) },
        }, icon(ui.IconRefreshOutlineRegular))),
      h(ui.Tooltip, { label: busy ? t('rerun.working') : (editBlocked ? editBlockedText : t('rerun.edit')), side: 'bottom' },
        h('button', {
          type: 'button', className: 'dwb-rr-act', 'aria-label': t('rerun.action.edit'),
          'aria-disabled': disabled || editBlocked || undefined, 'aria-expanded': editing || undefined,
          'data-unavailable': editBlocked || undefined, onClick: editBlocked ? undefined : startEdit,
        }, icon(ui.IconEditOutlineRegular))),
      open ? h('span', {
        className: 'dwb-rr-pop', ref: popRef, role: 'group', 'aria-label': t('rerun.editor.label'),
        style: {
          left: place === undefined ? undefined : place.left,
          top: place === undefined ? undefined : place.top,
          width: place === undefined ? undefined : place.width,
          maxHeight: place === undefined ? undefined : place.maxHeight,
          visibility: place === undefined ? 'hidden' : 'visible',
        },
      },
        editing ? h('div', { className: 'dwb-rr-editor', 'data-testid': 'dwb-rerun-editor' },
          h('div', { className: 'dwb-rr-lab' }, t('rerun.editor.label')),
          h('textarea', {
            className: 'dwb-rr-ta', value: draft, autoFocus: true, readOnly: busy,
            'aria-label': t('rerun.editor.label'),
            onFocus: event => { event.target.setSelectionRange(event.target.value.length, event.target.value.length) },
            onChange: event => { setDraft(event.target.value) },
            onKeyDown: event => {
              if (event.key === 'Escape') {
                event.preventDefault()
                cancelEdit()
              } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault()
                if (canSend) void run(draft)
              }
            },
          }),
          h('div', { className: 'dwb-rr-editor-row' },
            h('span', { className: 'dwb-rr-hint' }, t('rerun.editor.hint')),
            h(ui.Button, { variant: 'ghost', size: 'sm', disabled: busy, onClick: cancelEdit }, t('rerun.editor.cancel')),
            h(ui.Button, {
              variant: 'primary', size: 'sm', disabled: !canSend, onClick: () => { void run(draft) },
            }, busy ? t('rerun.working') : t('rerun.editor.send')))) : null,
        failure !== undefined ? h('div', { className: 'dwb-rr-error', role: 'alert' },
          h(ui.IconWarningOutlineRegular, { size: 14 }),
          h('span', null, child.current ? t('rerun.childCreated') : t('rerun.forkFailed', { reason: failure })),
          h(ui.Button, {
            variant: 'outline', size: 'sm', disabled: busy,
            onClick: () => { void run(editing ? draft : lastText) },
          }, t('rerun.retry'))) : null) : null)
  }

  // ---------- 行配置页（插件页 → 工作台 → 重新生成和编辑重发 → 配置） ----------

  /** 行配置页：一个「分叉后归档原会话」开关。 */
  function RerunConfigPage(props) {
    const { app } = props
    const [loaded, setLoaded] = useState(undefined)
    const [draft, setDraft] = useState(undefined)
    const [saving, setSaving] = useState(false)
    const [failed, setFailed] = useState(undefined)
    const [attempt, retry] = useState(0)
    useEffect(() => {
      let live = true
      void app.rerunConfig.read().then(config => {
        if (!live) return
        setLoaded(config ?? null)
        setDraft(config)
      })
      return () => { live = false }
    }, [attempt])
    const t = app.t
    if (loaded === null) return h('div', { role: 'alert' }, t('rerun.form.unavailable'),
      h(ui.Button, { size: 'sm', onClick: () => { setLoaded(undefined); retry(n => n + 1) } }, t('rerun.retry')))
    if (draft === undefined) return null
    const dirty = JSON.stringify(draft) !== JSON.stringify(loaded)
    const toggle = () => { setDraft(current => ({ archiveOriginal: !current.archiveOriginal })); setFailed(undefined) }
    const save = async () => {
      setSaving(true)
      try {
        const response = await fetch('api/dsh-workbench.rerun.config', {
          method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(draft),
        })
        const body = await response.json().catch(() => undefined)
        if (!response.ok || body?.ok !== true) throw new Error(body?.message ?? `HTTP ${response.status}`)
        const config = typeof body.config?.archiveOriginal === 'boolean' ? { archiveOriginal: body.config.archiveOriginal } : draft
        app.rerunConfig.set(config)
        setLoaded(config)
        setDraft(config)
        setFailed(undefined)
      } catch (error) {
        setFailed(error instanceof Error ? error.message : String(error))
      } finally {
        setSaving(false)
      }
    }
    return h('div', { className: 'dwb-notify-page' },
      h('p', { className: 'dwb-notify-hint' }, t('rerun.page.summary')),
      h('div', { className: 'dwb-notify-group' },
        h('h4', null, t('rerun.page.after')),
        h('div', null,
          h(ui.Checkbox, { checked: draft.archiveOriginal, label: t('rerun.page.archive'), onChange: toggle }),
          h('p', { className: 'dwb-notify-hint' }, t('rerun.page.archiveHint')))),
      h(ui.SettingsForm, {
        labels: settingsFormLabels(t, failed, 'rerun.form.unavailable'),
        state: { available: true, writable: true, dirty, invalid: false, saving, failed: failed !== undefined },
        onSave: () => { void save() },
        onDiscard: () => { setDraft(loaded); setFailed(undefined) },
      }))
  }

  /** plugins.row.config 的条目：summary 一句话，page 是配置页。 */
  function RerunConfigEntry(props) {
    const { app, view } = props
    return view === 'summary' ? app.t('rerun.page.summary') : h(RerunConfigPage, { app })
  }

  // ---------- 挂载 ----------

  /** 重新生成和检查点共用官方的 MessageIconActions。两项都停用时，恢复官方的图标和时间间距。 */
  const ICON_ROW_CSS = `
  div[data-clock]{--dwb-icon-gap:2px;gap:var(--dwb-icon-gap)}
  div[data-clock='end'] > span:last-child{margin-left:4px;gap:6px}
  `

  function mountIconRowStyle(app) {
    const style = app.iconRowStyle ??= { users: 0, remove: mountModuleStyle('dsh-workbench-icon-row', ICON_ROW_CSS) }
    style.users++
    return () => {
      if (--style.users === 0) {
        delete app.iconRowStyle
        style.remove()
      }
    }
  }

  /** 按钮和图标沿用 DSH 的尺寸，按钮间距与同一行的其他图标一致。 */
  const RERUN_CSS = `
  .dwb-rr{display:inline-flex;gap:var(--dwb-icon-gap, 8px);align-items:center}
  .dwb-rr-act{display:inline-flex;align-items:center;justify-content:center;width:calc(28px + var(--dsh-content-font-delta, 0px));height:calc(28px + var(--dsh-content-font-delta, 0px));padding:6px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer}
  .dwb-rr-act svg{width:calc(17px + var(--dsh-content-font-delta, 0px));height:calc(17px + var(--dsh-content-font-delta, 0px))}
  .dwb-rr-act:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
  .dwb-rr-act[aria-disabled=true]{cursor:default;opacity:.4}
  .dwb-rr-act[aria-disabled=true]:hover{background:transparent;color:var(--dsw-alias-label-tertiary)}
  .dwb-rr-pop{position:fixed;z-index:40;display:flex;flex-direction:column;gap:8px;width:480px;box-sizing:border-box}
  .dwb-rr-editor{box-sizing:border-box;border:0;border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-bg-layer-2);--dsw-elevation-stroke-color:var(--dsw-alias-border-l4);box-shadow:var(--dsw-elevation-prominent);padding:12px;display:flex;flex-direction:column;gap:10px;min-height:0;max-height:100%;overflow:hidden}
  .dwb-rr-lab{flex:none;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
  .dwb-rr-ta{box-sizing:border-box;width:100%;flex:1 1 auto;min-height:48px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);padding:8px 10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px;resize:none;overflow-y:auto}
  .dwb-rr-ta:focus{outline:none;border-color:var(--dsw-alias-state-business-primary)}
  .dwb-rr-editor-row{flex:none;display:flex;gap:8px;align-items:center}
  .dwb-rr-editor-row>button{flex:none;white-space:nowrap}
  .dwb-rr-hint{flex:1 1 auto;min-width:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
  .dwb-rr-error{display:flex;gap:8px;align-items:center;padding:8px 12px;border-radius:var(--dsw-radius-lg);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent);color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px}
  .dwb-rr-error>span{flex:1 1 auto}
  .dwb-rr-error>.dwb-rr-ta{flex:1 1 0;min-width:0}
  .dwb-rr-error>.dwb-rr-ta+button{flex:none;white-space:nowrap}
  `

  /**
   * 挂载本功能的界面：图标排条目、行配置页、样式；返回撤销函数（这一行关掉时调用）。
   * @param {{ctx: object, store: object, t: Function}} app 入口上下文。
   * @returns {() => void} 撤销函数。
   */
  function applyRerun(app) {
    const { ctx } = app
    app.rerunConfig = createRerunConfig()
    const unsent = new Map(), replays = new Map(), retrying = new Set(), listeners = new Set()
    app.keepRerunReplay = (id, request) => {
      if (request) replays.set(id, request)
      else replays.delete(id)
      for (const fn of listeners) fn()
    }
    app.keepRerunText = (id, text) => {
      if (text === undefined) unsent.delete(id)
      else unsent.set(id, text)
      for (const fn of listeners) fn()
    }
    const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn) }
    function Recovery({ sessionId }) {
      const text = React.useSyncExternalStore(subscribe, () => unsent.get(sessionId))
      const replay = React.useSyncExternalStore(subscribe, () => replays.get(sessionId))
      const [busy, setBusy] = useState(false)
      const [failure, setFailure] = useState()
      const retry = async () => {
        if (!replay || replays.get(sessionId) !== replay || retrying.has(sessionId)) return
        retrying.add(sessionId)
        setBusy(true)
        setFailure(undefined)
        try {
          const archiveOriginal = replay.archiveOriginal && (await app.rerunConfig.load()).archiveOriginal
          if (replays.get(sessionId) === replay) await forkAndReplay(rerunDepsOf(app), { ...replay, archiveOriginal })
        } catch (error) {
          setFailure(app.t('rerun.notice.replayFailed', { reason: error instanceof Error ? error.message : String(error) }))
        } finally {
          retrying.delete(sessionId)
          setBusy(false)
        }
      }
      if (replay) return h('div', { className: 'dwb-rr-error', role: 'alert' },
        h('span', null, failure ?? app.t('rerun.pendingReplay')),
        h(ui.Button, { size: 'sm', disabled: busy, onClick: retry }, app.t('rerun.retry')),
        h(ui.Button, { size: 'sm', disabled: busy, onClick: () => app.keepRerunReplay(sessionId, undefined) }, app.t('rerun.dismiss')))
      if (!text) return null
      return h('div', { className: 'dwb-rr-error' },
        h('textarea', { className: 'dwb-rr-ta', readOnly: true, value: text, rows: 2,
          'aria-label': app.t('rerun.unsent'), onFocus: event => event.target.select() }),
        h(ui.Button, { size: 'sm', onClick: () => app.keepRerunText(sessionId, undefined) }, app.t('rerun.dismiss')))
    }
    const disposeStyle = mountModuleStyle('dsh-workbench-rerun', RERUN_CSS)
    const disposers = [
      ctx.slots.inject('conversation.input.dock', () => ctx.slots.register(
        { name: 'conversation.input.dock', id: 'dsh-workbench-rerun-unsent', order: 102 }, Recovery)),
      ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register(
        { name: 'conversation.chat.assistant-actions', id: 'dsh-workbench-rerun', order: 20, locale: PACKAGE_NAME },
        (props) => h(RerunActions, { app, ...props }))),
      ...registerRowConfig(ctx, 'rerun', (props) => h(RerunConfigEntry, { app, ...props })),
    ]
    return () => {
      for (const dispose of disposers) dispose()
      delete app.keepRerunReplay
      replays.clear()
      delete app.keepRerunText
      unsent.clear()
      disposeStyle()
    }
  }

  defineFeature('rerun', { inject: RERUN_INJECT, zh: RERUN_ZH, en: RERUN_EN, mount: app => mountSequence(app, mountIconRowStyle, applyRerun) })

  // ---- lib/reply-text.js ----
  /**
   * 回复发出去的消息文字：引用的每一行前面加 `> `，空一行，再是回复。和官方输入框提交引用时的写法一样。
   * @param {string} quote 选中的文字。
   * @param {string} body 回复。
   * @returns {string} 消息文字。
   */
  function replyMessageText(quote, body) {
    const quoted = quote.replace(/\r\n?/g, '\n').split('\n').map(line => `> ${line}`).join('\n')
    return `${quoted}\n\n${body.trim()}`
  }

  /**
   * DSH 把 prompt 的 requestId 原样记到 user/message 的 source.rpcId。只在这里区分入口，
   * 消息正文仍是普通引用。带上轮次和调用，避免同一轮换题时把旧回答记到新卡片上。
   * @param {{turn: number, callId?: string}} entry 收尾条目。
   * @param {boolean} other 是不是自己填的答案。
   * @returns {string} 请求标识前缀，发送时再加随机标识。
   */
  function wrapUpReplyPrefix(entry, other) {
    return `wbwrap:${entry.turn}:${entry.callId ?? ''}:${other ? 'other' : 'pick'}:`
  }

  // ---- src/client/reply.js ----
  /**
   * 选中文字回复。选中回答里的文字，官方「引用文本」旁边多一个「回复」；
   * 点了出回复框，Enter 把引用和回复一起添加到输入框，可以攒好几段再发；⌘Enter 直接发这一段，不动输入框里的草稿。
   * 计划待审时回复等于要求修改，输入框被审阅面板占着：「添加到输入框」不显示，回车也不做添加，只留「发送回复」。
   * 消息使用普通 Markdown 引用；已发引用显示为灰色竖线块，关闭本行恢复官方展示。
   *
   * 回复动作挂到官方 `conversation.chat.selection-actions` 子插槽，留在 DSH 管理的选区胶囊里；只隐藏该胶囊里的官方「引用文本」按钮。
   * 官方的判断（哪些选区能用、哪些会话能用）、Esc 和点别处收起由 DSH 管理。回复卡片和菜单整体按会话可见范围定位，
   * 随尺寸、滚动和缩放更新；焦点进入回复框后用 CSS Highlight 保留选区。界面卸载时移除覆盖与监听。
   */

  /** 本功能的中文界面文字。 */
  const REPLY_ZH = {
    'reply.action': '回复',
    'reply.quote': '引用文本',
    'reply.placeholder': '写下回复',
    'reply.add': '添加到输入框',
    'reply.send': '发送回复',
    'reply.addFailed': '输入框暂时无法添加引用，请稍后重试',
    'reply.disconnected': '和 DSH 的连接已断开',
    'reply.sending': '发送中…',
    'reply.textFailed': '回复暂时无法添加到输入框，请稍后重试',
    'reply.reviewChanged': '原计划已结束或已更换，请检查排队中的回复。',
    'reply.reviewQueued': '回复已排队，模型尚未收到。请重新发送，或点击“要求修改”发送。',
    'reply.reviewBlocked': '当前无法用回复要求修改此计划，回复未发送。',
  }

  /** 本功能的英文界面文字，键和 REPLY_ZH 一一对应。 */
  const REPLY_EN = {
    'reply.action': 'Reply',
    'reply.quote': 'Quote text',
    'reply.placeholder': 'Write a reply',
    'reply.add': 'Add to input',
    'reply.send': 'Send reply',
    'reply.addFailed': 'The input cannot accept a reference right now. Try again shortly.',
    'reply.disconnected': 'The connection to DSH is lost',
    'reply.sending': 'Sending…',
    'reply.textFailed': 'The reply could not be added to the input. Try again.',
    'reply.reviewChanged': 'The original review ended or changed. Check your queued reply.',
    'reply.reviewQueued': 'Reply queued, but the model has not received it. Send again or choose “Request changes” to deliver it.',
    'reply.reviewBlocked': 'This plan cannot accept a reply as a change request right now. The reply was not sent.',
  }

  const REPLY_HIGHLIGHT = 'dwb-reply'
  const REPLY_CSS = `
  .dwb-reply-action{all:unset;padding:3px 10px;border-radius:var(--dsw-radius-sm);font:var(--dsw-font-xs-13);color:var(--dsw-alias-label-primary);white-space:nowrap;cursor:pointer}
  .dwb-reply-action:not([data-reply-quote]){margin-inline-start:2px}
  .dwb-reply-action[data-reply-quote]{margin-inline:2px}
  .dwb-reply-action:focus-visible{background:var(--dsw-alias-button-floating-hover)}
  [data-selection-action-bar]>button:first-child{display:none}
  .dwb-reply-surface{position:fixed;z-index:20;width:404px;box-sizing:border-box;overflow:visible;overscroll-behavior:contain;padding:12px}
  .dwb-reply-card{position:relative;box-sizing:border-box;width:100%;max-width:100%;padding:10px 8px 8px 12px;border:0;border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-2);--dsw-elevation-stroke-color:var(--dsw-alias-border-l4);box-shadow:var(--dsw-elevation-prominent);color:var(--dsw-alias-label-primary);font-size:14px;line-height:1.6}
  .dwb-reply-quote{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;margin:0 4px 6px 0;padding-left:8px;border-left:2px solid var(--dsw-alias-label-caption);font-size:13px;line-height:1.5;color:var(--dsw-alias-label-secondary);white-space:pre-wrap}
  .dwb-reply-row{display:flex;align-items:flex-end;gap:8px}
  .dwb-reply-input{all:unset;flex:1 1 auto;min-width:0;min-height:22px;max-height:132px;field-sizing:content;overflow:auto;overscroll-behavior:contain;white-space:pre-wrap;padding-bottom:3px}
  .dwb-reply-input::placeholder{color:var(--dsw-alias-label-tertiary)}
  .dwb-reply-icon{all:unset;display:grid;place-items:center;flex:0 0 auto;width:28px;height:28px;border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-secondary);cursor:pointer}
  .dwb-reply-icon svg{width:16px;height:16px}
  .dwb-reply-icon:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
  .dwb-reply-menu{width:max-content;max-width:100%;margin:0 8px 4px auto;display:grid;gap:1px;padding:4px;border:0;border-radius:var(--dsw-radius-lg);background:var(--dsw-menu-surface-fill);backdrop-filter:var(--dsw-menu-backdrop-filter);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent)}
  .dwb-reply-menu button{all:unset;display:flex;justify-content:space-between;gap:20px;padding:2px 8px;border-radius:var(--dsw-radius-md);font-size:13px;line-height:20px;white-space:nowrap;cursor:pointer}
  .dwb-reply-menu kbd{font:inherit;color:var(--dsw-alias-label-tertiary)}
  .dwb-reply-menu button:focus-visible{background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-reply-error{margin:6px 4px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
  @media (hover:hover){.dwb-reply-action:hover,.dwb-reply-menu button:hover,.dwb-reply-icon:hover{background:var(--dsw-alias-button-floating-hover)}}
  .dwb-reply-icon:disabled,.dwb-reply-menu button:disabled{opacity:.5;cursor:default}
  .dwb-reply-action:focus-visible,.dwb-reply-menu button:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
  .dwb-reply-sent-quote{display:block;white-space:pre-wrap;overflow-wrap:anywhere;margin:6px 0;padding-inline-start:10px;border-inline-start:2px solid var(--dsw-alias-label-caption);color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.5}
  ::highlight(dwb-reply){background-color:var(--dsw-alias-bg-document-selection)}
  @media(max-width:600px){.dwb-reply-input{font-size:16px}}
  `

  let replyApp

  /**
   * 回复框里按键的含义。输入法组词时的 Enter 不算；Shift+Enter 留给换行。计划待审时输入框被
   * 审阅面板占着，回车不做添加（添加了也看不见），⌘Enter 的发送保留。
   * @param {{key: string, metaKey?: boolean, ctrlKey?: boolean, shiftKey?: boolean, isComposing?: boolean, keyCode?: number}} event 按键。
   * @param {{reviewing?: boolean}} [state] 这个会话是不是正在等计划审阅。
   * @returns {'add' | 'send' | null} 添加到输入框、发送，或者不管。
   */
  function replyKeyAction({ key, metaKey, ctrlKey, shiftKey, isComposing, keyCode }, { reviewing = false } = {}) {
    if (key !== 'Enter' || isComposing === true || keyCode === 229 || shiftKey === true) return null
    if (metaKey === true || ctrlKey === true) return 'send'
    return reviewing ? null : 'add'
  }

  /**
   * 回复框的菜单给哪几项。待审时「添加到输入框」看不见也不该做，只剩「发送回复」。
   * @param {boolean} [reviewing] 这个会话是不是正在等计划审阅。
   * @returns {{add: boolean, send: boolean}} add 要不要显示「添加到输入框」；send 要不要显示「发送回复」。
   */
  function replyMenuOf(reviewing = false) {
    return { add: !reviewing, send: true }
  }

  /**
   * 菜单里「发送回复」旁边标的键。replyKeyAction 两种修饰键都认，这里只标这个平台习惯的那个。
   * @param {'macos' | 'windows' | 'linux'} platform clientPlatform() 的结果。
   * @returns {string} Mac 上是 ⌘ ⏎，其余平台是 Ctrl ⏎。
   */
  function replySendKey(platform) {
    return platform === 'macos' ? '⌘ ⏎' : 'Ctrl ⏎'
  }

  /** 空白越界可收回到原消息，真实的跨来源内容保持不变。@param {object} facts 选区来源与越界片段的可见内容。@returns {boolean} 是否收拢。 */
  function shouldClampReplySelection({ startsInSource, endsInSource, gapText }) {
    return startsInSource && !endsInSource && !/[^\s\u200b\ufeff]/u.test(gapText)
  }

  /**
   * 这个会话等待中的计划审阅。sessionStatus 里的 pendingInteraction 就是官方待审面板自己用的对象（kind、dismissal、dismiss），只属于这个会话，分屏里别的会话的审阅碰不到。
   * @param {{pendingInteraction?: {kind?: string}} | undefined} status ctx.uiSession.sessionStatus 里这个会话的状态。
   * @returns {object | undefined} 计划审阅；不在审阅（或者在等审批、普通提问）时 undefined。
   */
  function pendingPlanReview(status) {
    const pending = status?.pendingInteraction
    return pending?.kind === 'plan-review' ? pending : undefined
  }

  /**
   * 发送回复。不是待审：只排队，和以前一样。待审：先把回复排队（不打扰等待中的 exit_plan_mode），再调官方「要求修改」按钮调的同一个 dismiss——取消时排队的消息和取消说明合成同一条 user 消息送达；反过来模型会先收到光秃秃的取消说明。排队后没取消成功时消息看着已发出、模型其实没收到，所以单独报 queued，再发只重试取消。
   * @param {object} request 发送参数。
   * @param {{dismissal: string, dismiss: () => Promise<void>} | undefined} request.review 等待中的计划审阅，见 pendingPlanReview。
   * @param {boolean} request.alreadyQueued 这条回复上一次已经排上队了。
   * @param {() => Promise<string | undefined>} request.queue 排队这条回复；失败时返回原因。
   * @returns {Promise<{state: 'sent'} | {state: 'unsent', reason: string} | {state: 'queued'} | {state: 'blocked'} | {state: 'changed'}>} sent 发出了；unsent 没发出，没有排队；queued 排上队了但模型没收到；blocked 这个审阅取消不了，什么都没做。
   */
  async function sendReply({ review, alreadyQueued, queuedFor, sessionId, queue }) {
    if (alreadyQueued && queuedFor && (queuedFor.sessionId !== sessionId || !review
      || (queuedFor.key != null ? review.key !== queuedFor.key : review !== queuedFor.review))) return { state: 'changed' }
    // dismissal 'hide' 的面板关掉只是收起，等待还在：排了队也送不到模型，所以一步都不做。
    if (review !== undefined && review.dismissal !== 'cancel') return { state: 'blocked' }
    if (!alreadyQueued) {
      const failed = await queue()
      if (failed !== undefined) return { state: 'unsent', reason: failed }
    }
    if (review === undefined) return { state: 'sent' }
    try {
      await review.dismiss()
    } catch {
      return { state: 'queued' }
    }
    return { state: 'sent' }
  }

  function replyVisibleGapText(range) {
    const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT)
    let text = ''
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!range.intersectsNode(node)) continue
      let visible = true
      for (let e = node.parentElement; e; e = e.parentElement) {
        const style = getComputedStyle(e)
        if (e.hidden || e.inert || style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') { visible = false; break }
      }
      if (visible) text += node.textContent.slice(node === range.startContainer ? range.startOffset : 0, node === range.endContainer ? range.endOffset : node.length)
    }
    return text
  }

  function clampReplySelection() {
    const selection = document.getSelection()
    if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return
    const range = selection.getRangeAt(0)
    const element = range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer : range.startContainer.parentElement
    const source = element?.closest('[data-text-interaction-source]')
    if (!source?.closest('[data-slot="conversation.chat.node"]') || source.contains(range.endContainer)) return
    const walker = document.createTreeWalker(source, NodeFilter.SHOW_TEXT)
    let last
    for (let text = walker.nextNode(); text; text = walker.nextNode()) last = text
    if (!last) return
    const gap = document.createRange()
    gap.setStart(last, last.length)
    gap.setEnd(range.endContainer, range.endOffset)
    if (!shouldClampReplySelection({ startsInSource: true, endsInSource: false, gapText: replyVisibleGapText(gap) })) return
    const backward = selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset
    if (backward) selection.setBaseAndExtent(last, last.length, range.startContainer, range.startOffset)
    else selection.setBaseAndExtent(range.startContainer, range.startOffset, last, last.length)
  }

  /** 将卡片与菜单作为一个整体放在可见会话范围内。@param {object} anchor 选区矩形。@param {object} size 浮层尺寸。@param {object} bounds 可见区域。@returns {object} 固定定位与尺寸上限。 */
  function placeReplySurface(anchor, size, bounds) {
    const width = Math.max(0, Math.min(size.width, bounds.right - bounds.left - 16))
    const maxHeight = Math.max(0, bounds.bottom - bounds.top - 16)
    const height = Math.min(size.height, maxHeight)
    const above = anchor.top - height - 8
    const preferred = above >= bounds.top + 8 ? above : anchor.bottom + 8
    return { width, maxHeight, left: Math.max(bounds.left + 8, Math.min((anchor.left + anchor.right - width) / 2, bounds.right - width - 8)), top: Math.max(bounds.top + 8, Math.min(preferred, bounds.bottom - height - 8)) }
  }

  /** 添加引用与回复；引用已接受而文字未接受时，重试只插入文字。@param {object} actions DSH 输入框动作。@param {string} quote 引用。@param {string} body 回复。@param {boolean} quoteInserted 是否已插入引用。@returns {object} 接受状态。 */
  function addReplyToInput(actions, quote, body, quoteInserted = false) {
    if (!body.trim()) return { ok: false, quoteInserted }
    if (!quoteInserted && !actions.insertQuote(quote)) return { ok: false, quoteInserted: false }
    return { ok: actions.insertText(`${body.trim()}\n`, actions.captureInsertion()), quoteInserted: true }
  }

  function replyHoldHighlight(range) {
    if (range && window.CSS?.highlights && window.Highlight) window.CSS.highlights.set(REPLY_HIGHLIGHT, new window.Highlight(range))
  }

  function replyBounds(range) {
    const bounds = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
    for (let e = range.startContainer.parentElement; e && e !== document.body; e = e.parentElement) {
      const style = getComputedStyle(e), r = e.getBoundingClientRect()
      if (/hidden|auto|scroll|clip/.test(style.overflowY) && r.height) { bounds.top = Math.max(bounds.top, r.top); bounds.bottom = Math.min(bounds.bottom, r.bottom) }
      if (/hidden|auto|scroll|clip/.test(style.overflowX) && r.width) { bounds.left = Math.max(bounds.left, r.left); bounds.right = Math.min(bounds.right, r.right) }
    }
    return bounds
  }

  function replyReleaseHighlight() {
    window.CSS?.highlights?.delete(REPLY_HIGHLIGHT)
  }

  /**
   * 这个会话里能不能回复：会话还在，并且是主会话或可以续写的子智能体会话。照 0.2.2-rc.2 官方引用按钮
   * （dsh-message-quotes 的 QuoteSelection）的判断；rc.2 的会话快照里 subagent 只有 address。
   * @param {{removed: boolean, subagent: {address: {mode: 'one-shot' | 'continuable' | 'unknown'}} | null}} session DSH 的会话快照。
   * @returns {boolean} 能回复时 true。
   */
  function replyEnabled(session) {
    return !session.removed && (session.subagent === null || session.subagent.address.mode === 'continuable')
  }

  /**
   * 选区上的次级动作：保留 DSH 的 QuoteSelectionAction 外壳，把其默认引用按钮藏在原位，并在官方子插槽内提供原有工作台动作。
   * @param {object} props 选区插槽的回调、inputActions、useSession、useSessionStatus 与 sessionId。
   * @returns {object | null} 浮层内容。
   */
  function ReplySelection({ dismiss, readText, clearSelection, inputActions, useSession, useSessionStatus, useInput, sessionId }) {
    const app = replyApp
    const { t } = app
    const enabled = useSession(replyEnabled)
    const plain = useInput(input => input.phase === 'plain')
    // 待审时回复等于要求修改，输入框被审阅面板占着：添加项不显示、回车不做添加，只留「发送回复」。
    const reviewing = useSessionStatus(map => map.get(sessionId)?.pendingInteraction?.kind === 'plan-review')
    const menu = replyMenuOf(reviewing)
    const [quote, setQuote] = useState(null)
    const [draft, setDraft] = useState('')
    const [error, setError] = useState(null)
    const sending = useRef(false)
    const [busy, setBusy] = useState(false)
    // 这条回复已经排上队、只差取消等待：文字不能再改，也不能再加进输入框，不然模型会收到两份。
    const [queuedFor, setQueued] = useState()
    const queued = queuedFor !== undefined
    const alive = useRef(true), range = useRef(null), surface = useRef(null), inserted = useRef(false), composing = useRef(false)
    useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
    React.useLayoutEffect(() => {
      if (quote === null || !surface.current || !range.current) return
      const element = surface.current
      const place = () => {
        if (!range.current.startContainer.isConnected) { dismiss(); return }
        const bounds = replyBounds(range.current)
        element.style.width = `${Math.min(404, Math.max(0, bounds.right - bounds.left - 16))}px`
        const result = placeReplySurface(range.current.getBoundingClientRect(), element.getBoundingClientRect(), bounds)
        Object.assign(element.style, { left: `${result.left}px`, top: `${result.top}px`, maxHeight: `${result.maxHeight}px` })
        element.style.overflowY = element.scrollHeight > result.maxHeight ? 'auto' : 'visible'
      }
      const observer = new ResizeObserver(place)
      observer.observe(element); window.addEventListener('resize', place); document.addEventListener('scroll', place, true)
      place()
      return () => { observer.disconnect(); window.removeEventListener('resize', place); document.removeEventListener('scroll', place, true) }
    }, [quote, dismiss])
    useEffect(() => {
      if (!enabled) dismiss()
    }, [enabled, dismiss])
    useEffect(() => replyReleaseHighlight, [])
    if (!enabled) return null
    const finish = () => {
      clearSelection()
      dismiss()
    }
    if (quote === null) {
      const quoteOnly = () => {
        const text = readText()
        if (text === null) {
          dismiss()
          return
        }
        if (inputActions.insertQuote(text)) finish()
      }
      const startReply = () => {
        const text = readText()
        if (text === null) {
          dismiss()
          return
        }
        const selection = document.getSelection()
        range.current = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null
        replyHoldHighlight(range.current)
        setQuote(text)
      }
      return h(Fragment, null,
        h('button', { type: 'button', className: 'dwb-reply-action', onPointerDown: event => { event.preventDefault() }, onClick: startReply }, t('reply.action')),
        h('button', { type: 'button', className: 'dwb-reply-action', 'data-reply-quote': '', onPointerDown: event => { event.preventDefault() }, onClick: quoteOnly }, t('reply.quote')))
    }
    const add = () => {
      if (busy || queued || reviewing || !draft.trim()) return
      // 移动焦点会让 DSH 收起选区。先确认输入框能接受引用，保留尚未添加的回复。
      if (!plain) { setError(t('reply.addFailed')); return }
      if (!inserted.current) {
        const editor = range.current?.startContainer.parentElement?.closest('[data-conversation-scroll]')?.querySelector('[data-composer-seat] [contenteditable="true"]')
        if (!editor) { setError(t('reply.addFailed')); return }
        editor.focus({ preventScroll: true })
        const tail = document.createRange()
        tail.selectNodeContents(editor); tail.collapse(false)
        const selection = document.getSelection()
        selection.removeAllRanges(); selection.addRange(tail)
        document.dispatchEvent(new Event('selectionchange'))
      }
      const result = addReplyToInput(inputActions, quote, draft, inserted.current)
      inserted.current = result.quoteInserted
      if (result.ok) dismiss()
      else setError(t(result.quoteInserted ? 'reply.textFailed' : 'reply.addFailed'))
    }
    const send = async () => {
      if (draft.trim() === '' || sending.current) return
      sending.current = true
      setBusy(true)
      const review = pendingPlanReview(app.ctx.uiSession.sessionStatus.getSnapshot().get(sessionId))
      const result = await sendReply({
        review, sessionId, queuedFor,
        alreadyQueued: queued,
        queue: () => sendUserMessage(app, sessionId, replyMessageText(quote, draft), 'reply.disconnected'),
      })
      if (!alive.current) return
      sending.current = false
      setBusy(false)
      if (result.state === 'sent') finish()
      else if (result.state === 'unsent') setError(result.reason)
      else if (result.state === 'blocked') setError(t('reply.reviewBlocked'))
      else {
        if (result.state === 'changed') { setError(t('reply.reviewChanged')); return }
        setQueued({ sessionId, key: review?.key, review })
        setError(t('reply.reviewQueued'))
      }
    }
    const onKeyDown = (event) => {
      const action = replyKeyAction({ key: event.key, metaKey: event.metaKey, ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing || composing.current, keyCode: event.keyCode }, { reviewing })
      if (action === null) return
      event.preventDefault()
      if (action === 'add') add()
      else void send()
    }
    const keepFocus = event => { event.preventDefault() }
    const sendKey = replySendKey(clientPlatform())
    return h('div', { ref: surface, className: 'dwb-reply-surface', 'aria-busy': busy },
      draft.trim() === '' ? null : h('div', { className: 'dwb-reply-menu', onPointerDown: keepFocus },
        menu.add ? h('button', { type: 'button', disabled: busy || queued, onClick: add }, h('span', null, t('reply.add')), h('kbd', null, '⏎')) : null,
        h('button', { type: 'button', disabled: busy, onClick: () => { void send() } }, h('span', null, t('reply.send')), h('kbd', null, sendKey))),
      h('div', { className: 'dwb-reply-card' },
      h('p', { className: 'dwb-reply-quote' }, quote),
      h('div', { className: 'dwb-reply-row' },
        h('textarea', {
          className: 'dwb-reply-input',
          rows: 1,
          disabled: busy || queued,
          onCompositionStart: () => { composing.current = true },
          onCompositionEnd: () => { composing.current = false },
          autoFocus: true,
          value: draft,
          placeholder: t('reply.placeholder'),
          'aria-label': t('reply.action'),
          onChange: (event) => {
            setDraft(event.target.value)
            setError(null)
          },
          onKeyDown,
        }),
        menu.add
          ? h('button', { type: 'button', className: 'dwb-reply-icon', disabled: busy || queued || !draft.trim(), 'aria-label': t('reply.add'), onPointerDown: keepFocus, onClick: add },
            h(ui.IconNewChatOutlineRegular, null))
          : null),
      h('span', { role: 'status' }, busy ? t('reply.sending') : ''),
      error === null ? null : h('p', { className: 'dwb-reply-error', role: 'alert' }, error)))
  }

  /**
   * 挂载这一行（插件页里开着时调用）。
   * @param {{ctx: object, t: Function}} app 入口上下文。
   * @returns {() => void} 撤销函数；撤销后官方的「引用文本」按钮回来。
   */
  function applyReply(app) {
    const { ctx } = app
    replyApp = app
    const removeStyle = mountModuleStyle('dsh-workbench-reply', REPLY_CSS)
    window.addEventListener('pointerup', clampReplySelection, true)
    const dispose = ctx.effect(() => ctx.slots.inject('conversation.chat.selection-actions', () => ctx.slots.register({
      name: 'conversation.chat.selection-actions',
      id: 'dsh-workbench-reply',
      order: -100,
      locale: PACKAGE_NAME,
    }, ReplySelection)), '@miint-sunny/dsh-workbench/reply: selection action')
    const disposeQuote = ctx.effect(() => ctx.slots.inject('conversation.user.text.node', () => ctx.slots.register({ name: 'conversation.user.text.node', key: 'quote', priority: -1 }, ({ node }) => h('span', { className: 'dwb-reply-sent-quote' }, node.data.text))), '@miint-sunny/dsh-workbench/reply: sent quote')
    return () => {
      disposeQuote()
      dispose()
      window.removeEventListener('pointerup', clampReplySelection, true)
      removeStyle()
      replyReleaseHighlight()
      replyApp = undefined
    }
  }

  defineFeature('reply', { zh: REPLY_ZH, en: REPLY_EN, mount: applyReply })

  // ---- src/client/find.js ----
  /**
   * 会话里查找（dsh-workbench/find 的网页部分）。
   * ⌘F（Windows 上 Ctrl+F）给焦点所在的会话打开查找条：搜当前会话对话区里已经显示的文字，
   * 全部匹配淡黄高亮、当前处深黄，回车下一处、⇧回车上一处、Esc 关掉。主对话区和右侧栏嵌入
   * 的会话各挂一份查找条，焦点在哪个会话里就查哪个。
   *
   * 快捷键只声明 desktop:* 的默认键位：DSH 的网页端不接受 Mod+F（dsh-client-shortcuts 的
   * isWebBindingAllowed 只放行少数组合），注册带 web 默认会直接抛错。焦点在哪个会话里照官方
   * 停止快捷键的判据（ui-conversation 的 stop-shortcut）：从触发时的焦点元素往上找
   * [data-conversation-session]；找不到就用主对话区的会话（列表条目的 retainedBy.mainView）。
   *
   * 搜索只遍历 DOM 文字节点（collectSegments），用 CSS Custom Highlight API 高亮
   * （::highlight，不改对话的 DOM）；匹配落在折叠行（hidden="until-found"）里时先派发合成
   * 的 beforematch 事件展开（DSH 的 searchable-hidden 监听它，展开不卸载子树），下一帧重搜
   * 保持位置再滚动。折叠的思考和工具正文没挂载，搜不到。
   *
   * 每个功能行一个模块，由 scripts/build-client.mjs 按顺序拼进 lib/client.js：模块之间共用
   * 同一个作用域，所以本模块的顶层名字都带 Find/find/FIND 标记，不能和别的模块重名。
   */

  /** 本功能要的 DSH 服务（并进 main.js 的 INJECT，去重）；shortcuts 在 0.2.2-rc.1 上验证过存在。 */
  const FIND_INJECT = ['shortcuts', 'layout']

  /** 本功能的中文界面文字；键以 `find.` 开头；无结果、关闭、正在加载…照 DSH 的词典。 */
  const FIND_ZH = {
    'find.shortcut': '会话内查找',
    'find.label': '会话内查找',
    'find.count': '{current}/{total}',
    'find.countCapped': '{current}/{total}+',
    'find.none': '无结果',
    'find.prev': '上一处',
    'find.next': '下一处',
    'find.close': '关闭',
    'find.older': '更早的轮次未加载，不在搜索范围内',
    'find.loadAll': '加载全部',
    'find.failed': '无法加载更早的轮次，请重试。',
    'find.loading': '正在加载…',
  }

  /** 本功能的英文界面文字，键和 FIND_ZH 一一对应。 */
  const FIND_EN = {
    'find.shortcut': 'Find in conversation',
    'find.label': 'Find in conversation',
    'find.count': '{current}/{total}',
    'find.countCapped': '{current}/{total}+',
    'find.none': 'No results',
    'find.prev': 'Previous match',
    'find.next': 'Next match',
    'find.close': 'Close',
    'find.older': 'Earlier turns are not loaded and are not searched',
    'find.loadAll': 'Load all',
    'find.failed': 'Could not load earlier turns. Try again.',
    'find.loading': 'Loading…',
  }

  /** 全部匹配的高亮名（::highlight(dwb-find)）。 */
  const FIND_HIGHLIGHT_ALL = 'dwb-find'

  /** 当前处的高亮名（::highlight(dwb-find-current)）。 */
  const FIND_HIGHLIGHT_CURRENT = 'dwb-find-current'

  /** 匹配总数封顶（findMatches 超过后停止并标 capped）。 */
  const FIND_MATCH_CAP = 5000

  /** 输入后重搜的防抖毫秒数。 */
  const FIND_INPUT_DEBOUNCE_MS = 120

  /** 对话区内容变化后重搜的防抖毫秒数。 */
  const FIND_MUTATION_DEBOUNCE_MS = 150

  /** 查找条贴着对话容器右上角的边距。 */
  const FIND_BAR_RIGHT = 18
  const FIND_BAR_TOP = 10

  // ---------- 纯函数（测试直接 import；遍历 DOM 的只用 nodeType、nodeValue、childNodes、getAttribute） ----------

  /** collectSegments 整棵跳过的元素标签（输入框控件里的字不属于对话正文）。 */
  const FIND_SKIPPED_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'INPUT'])

  /**
   * 深度优先收集 root 里的文字节点。跳过 script、style、textarea、input、查找条自己
   * （[data-dwb-find-bar]）和输入区（[data-conversation-region="composer"]）的子树；跳过
   * 隐藏（hidden，hidden="until-found" 除外）和 aria-hidden="true" 的子树；落在
   * hidden="until-found" 祖先里的文字记下那个祖先（跳过去之前要先展开它）。
   * @param {{nodeType: number, nodeValue?: string, childNodes?: object[], tagName?: string, getAttribute?: Function}} root 搜索根（元素或文字节点，测试用假节点树）。
   * @returns {{node: object, text: string, hiddenUntilFound: object | null}[]} 文档顺序的文字段；空文字节点不收。
   */
  function collectSegments(root) {
    const segments = []
    const walk = (node, untilFound) => {
      if (node === null || node === undefined) return
      if (node.nodeType === 3) {
        const text = typeof node.nodeValue === 'string' ? node.nodeValue : ''
        if (text !== '') segments.push({ node, text, hiddenUntilFound: untilFound })
        return
      }
      if (node.nodeType !== 1) return
      const tag = typeof node.tagName === 'string' ? node.tagName.toUpperCase() : ''
      if (FIND_SKIPPED_TAGS.has(tag)) return
      if (typeof node.getAttribute !== 'function') return
      if (node.getAttribute('data-dwb-find-bar') !== null) return
      if (node.getAttribute('data-conversation-region') === 'composer') return
      const hidden = node.getAttribute('hidden')
      if (hidden !== null && hidden !== 'until-found') return
      if (node.getAttribute('aria-hidden') === 'true') return
      const next = hidden === 'until-found' ? node : untilFound
      for (const child of node.childNodes ?? []) walk(child, next)
    }
    walk(root, null)
    return segments
  }

  /**
   * 一个字符一个字符地小写，记下折叠串里每个位置对应的原串下标：toLowerCase 会把个别字符
   * 折成多个字符（如 İ 折成 i 加组合附点），整串折叠会让匹配下标对不回原文，高亮就挂错地方。
   * @param {string} text 原文。
   * @returns {{folded: string, map: number[]}} 折叠串和折叠位 → 原文下标。
   */
  function findFold(text) {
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

  /**
   * 不分大小写的子串匹配。匹配不跨文字节点（一个词被样式拆成两个节点时搜不到，README 写明）；
   * 每段从左到右取不重叠的匹配；总数到 FIND_MATCH_CAP 停止并标 capped。匹配按文档顺序排列，
   * 带着所在文字节点（pickCurrent 用节点认「原来那一处」）。
   * @param {{node: object, text: string}[]} segments collectSegments 的结果。
   * @param {string} query 查询词。
   * @returns {{matches: {segmentIndex: number, start: number, end: number, node: object}[], capped: boolean}} 匹配和是否封顶；空查询给空匹配。
   */
  function findMatches(segments, query) {
    if (!Array.isArray(segments) || typeof query !== 'string' || query === '') return { matches: [], capped: false }
    const needle = findFold(query).folded
    // 整串 toLowerCase 与逐字符折叠一致、且不含词尾 ς 时，段的 lowercase 长度不变就能直接用偏移量；
    // 长度会变（如 İ）或出现上下文规则造成的词尾 ς 时退回逐字符折叠。
    const loweredQuery = query.toLowerCase()
    const bulk = loweredQuery === needle && !loweredQuery.includes('\u03C2')
    const matches = []
    let capped = false
    for (let segmentIndex = 0; segmentIndex < segments.length && !capped; segmentIndex += 1) {
      const segment = segments[segmentIndex]
      if (!segment || typeof segment.text !== 'string' || segment.text === '') continue
      const lowered = bulk ? segment.text.toLowerCase() : undefined
      if (lowered !== undefined && lowered.length === segment.text.length && !lowered.includes('\u03C2')) {
        let at = lowered.indexOf(needle)
        while (at !== -1) {
          matches.push({ segmentIndex, start: at, end: at + needle.length, node: segment.node })
          if (matches.length >= FIND_MATCH_CAP) {
            capped = true
            break
          }
          at = lowered.indexOf(needle, at + needle.length)
        }
        continue
      }
      const { folded, map } = findFold(segment.text)
      let at = folded.indexOf(needle)
      while (at !== -1) {
        matches.push({ segmentIndex, start: map[at], end: map[at + needle.length - 1] + 1, node: segment.node })
        if (matches.length >= FIND_MATCH_CAP) {
          capped = true
          break
        }
        at = folded.indexOf(needle, at + needle.length)
      }
    }
    return { matches, capped }
  }

  /**
   * 内容变了（流式输出、展开折叠）重新搜索后，让当前处落在原来那一处附近：同一文字节点同一
   * 偏移的匹配还在就取它；节点还在但偏移变了就取该节点里偏移最近的；节点没了就按文档顺序的
   * 位置（段下标为主、段内偏移为辅）取最近的——matches 本来就按文档顺序排。都没有时取第一处。
   * @param {{segmentIndex: number, start: number, node: object} | null | undefined} prevMatch 上一次的当前处。
   * @param {{segmentIndex: number, start: number, node: object}[]} nextMatches 重搜后的匹配。
   * @returns {object | undefined} 应该作为当前处的匹配；nextMatches 为空时 undefined。
   */
  function pickCurrent(prevMatch, nextMatches) {
    if (!Array.isArray(nextMatches) || nextMatches.length === 0) return undefined
    if (prevMatch === null || prevMatch === undefined) return nextMatches[0]
    for (const match of nextMatches) {
      if (match.node === prevMatch.node && match.start === prevMatch.start) return match
    }
    let inNode
    for (const match of nextMatches) {
      if (match.node !== prevMatch.node) continue
      if (inNode === undefined || Math.abs(match.start - prevMatch.start) < Math.abs(inNode.start - prevMatch.start)) inNode = match
    }
    if (inNode !== undefined) return inNode
    let nearest = nextMatches[0]
    let best = Number.POSITIVE_INFINITY
    for (const match of nextMatches) {
      // 段下标乘一个大数让它主导：段内偏移再大也不该压过一段的差距。
      const distance = Math.abs(match.segmentIndex - prevMatch.segmentIndex) * 1e9
        + Math.abs(match.start - prevMatch.start)
      if (distance < best) {
        best = distance
        nearest = match
      }
    }
    return nearest
  }

  /**
   * 跳到下一处／上一处的下标，回绕。
   * @param {number} index 当前下标。
   * @param {number} total 匹配总数。
   * @param {number} direction 方向：正数下一处，负数上一处。
   * @returns {number} 下一个下标；没有匹配时 0。
   */
  function stepIndex(index, total, direction) {
    if (!Number.isFinite(total) || total <= 0) return 0
    const base = Number.isFinite(index) ? Math.trunc(index) : 0
    const dir = direction >= 0 ? 1 : -1
    return ((base + dir) % total + total) % total
  }

  /**
   * 算查找条的位置：贴着对话容器（[data-conversation-session]）的右上角，宽度不超过容器宽
   * 减 24（容器很窄时缩短输入框），最少留 120 保证还能用。
   * @param {{right: number, top: number, width: number}} containerRect 对话容器的矩形。
   * @param {number} viewportWidth 视口宽。
   * @returns {{right: number, top: number, maxWidth: number}} fixed 定位用的 right/top 和最大宽度。
   */
  function placeFindBar(containerRect, viewportWidth) {
    return {
      right: Math.round(Math.max(4, viewportWidth - containerRect.right + FIND_BAR_RIGHT)),
      top: Math.round(Math.max(4, containerRect.top + FIND_BAR_TOP)),
      maxWidth: Math.round(Math.max(120, Math.min(380, containerRect.width - 24))),
    }
  }

  /**
   * ⌘F 该查哪个会话：焦点在查找条里（portal 挂在 body 上、不在任何会话里）算当前开着查找条
   * 的那个；否则从焦点元素往上找 [data-conversation-session]；找不到用主对话区的会话
   * （列表条目的 retainedBy.mainView 计数大于 0）；都没有（面板页这类没有对话的地方）返回
   * undefined，快捷键放行为 pass。
   * @param {object | null | undefined} target 触发快捷键时的焦点元素。
   * @param {Record<string, {id: string, retainedBy?: {mainView?: number}}>} byId 会话列表快照的 byId。
   * @param {string | undefined} openSessionId 当前开着查找条的会话。
   * @returns {string | undefined} 会话 id；查不了时 undefined。
   */
  function findResolveSession(target, byId, openSessionId) {
    const closest = name => (target && typeof target.closest === 'function' ? target.closest(name) : null)
    if (closest('[data-dwb-find-bar]') !== null && openSessionId !== undefined) return openSessionId
    const host = closest('[data-conversation-session]')
    const id = host === null || host === undefined ? undefined : host.getAttribute?.('data-conversation-session')
    if (typeof id === 'string' && id !== '') return id
    return mainViewSessionId(byId)
  }

  // ---------- 打开状态的小 store ----------

  /**
   * 「当前打开查找条的会话」的小 store：哪个会话开着查找条、查询词、聚焦令牌（再按 ⌘F 时
   * 已开着的查找条聚焦输入框并全选）。纯对象，不碰 DOM。
   * @returns {{getSnapshot: () => {sessionId: string | undefined, query: string, focus: number}, subscribe: (listener: Function) => () => void, open: (sessionId: string) => void, close: () => void, setQuery: (query: string) => void, reset: () => void}} store。
   */
  function createFindBarStore() {
    let state = { sessionId: undefined, query: '', focus: 0 }
    const listeners = new Set()
    const set = patch => {
      state = { ...state, ...patch }
      if (!state.sessionId || state.owner === undefined) delete state.owner
      for (const listener of listeners) listener()
    }
    return {
      getSnapshot: () => state,
      subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      open(sessionId, owner) {
        if (typeof sessionId !== 'string' || sessionId === '') return
        if (state.sessionId === sessionId && state.owner === owner) set({ focus: state.focus + 1 })
        else set({ sessionId, owner, query: '', focus: state.focus + 1 })
      },
      close() {
        if (state.sessionId === undefined) return
        set({ sessionId: undefined, query: '' })
      },
      setQuery(query) {
        if (typeof query !== 'string' || query === state.query) return
        set({ query })
      },
      reset() {
        set({ sessionId: undefined, query: '', focus: 0 })
      },
    }
  }

  /** 模块里那一份 store（快捷键的 run 和各会话的查找条共用）。 */
  const findBar = createFindBarStore()

  // ---------- 高亮和滚动（DOM 胶水，装进桌面端由 Claude 实测） ----------

  /**
   * 浏览器自带的 CSS 对象。bundle 里各模块共用一个作用域，style.js 的顶层 `const CSS`（样式字符串）
   * 会盖住全局的 CSS，所以从 window 上取；没有 window（测试）时 undefined。
   * @returns {{highlights?: Map<string, unknown>} | undefined} 全局 CSS 对象。
   */
  function findCssApi() {
    return typeof window === 'undefined' ? undefined : window.CSS
  }

  /**
   * 把匹配挂成两个 CSS 自定义高亮：全部匹配淡黄、当前处深黄。高亮 API 不可用时静默跳过，
   * 查找和跳转不受影响。
   * @param {{node: object, text: string}[]} segments 文字段。
   * @param {{segmentIndex: number, start: number, end: number}[]} matches 匹配。
   * @param {number} currentIndex 当前处的下标。
   * @returns {void}
   */
  function findApplyHighlights(segments, matches, currentIndex) {
    const css = findCssApi()
    if (typeof document === 'undefined' || typeof Highlight === 'undefined' || css === undefined || !css.highlights) return
    const rangesOf = list => {
      const ranges = []
      for (const match of list) {
        const segment = segments[match.segmentIndex]
        if (segment === undefined) continue
        const range = document.createRange()
        try {
          range.setStart(segment.node, match.start)
          range.setEnd(segment.node, match.end)
        } catch {
          // 段的内容在搜索和挂高亮之间变了、偏移越界：这一处跳过，别的照挂。
          continue
        }
        ranges.push(range)
      }
      return ranges
    }
    const current = matches[currentIndex]
    try {
      css.highlights.set(FIND_HIGHLIGHT_ALL, new Highlight(...rangesOf(matches)))
      css.highlights.set(FIND_HIGHLIGHT_CURRENT, new Highlight(...rangesOf(current === undefined ? [] : [current])))
    } catch {
      // 高亮 API 在这个环境里挂不上（数量超限之类）：查找和跳转照常。
    }
  }

  /** 清掉本功能的两个高亮（关闭、卸载、换会话时调用）。 */
  function findClearHighlights() {
    const css = findCssApi()
    if (css === undefined || !css.highlights) return
    try {
      css.highlights.delete(FIND_HIGHLIGHT_ALL)
      css.highlights.delete(FIND_HIGHLIGHT_CURRENT)
    } catch {
      // CSS.highlights 只在极端环境里不可用；没有高亮可清。
    }
  }

  // ---------- 查找条 ----------

  /**
   * 查找条的条目。conversation.input.dock 是会话作用域的（主对话区和右侧栏嵌入的会话里各挂
   * 一份），每个对话各有一个实例，只有 store 里开着的会话等于自己的 sessionId 时才渲染查找条。
   * 查找条 fixed 定位、portal 到 document.body（停靠的输入区自带包含块，fixed 的后代会被它
   * 含住，slot-catalog 在这一条上写明要 portal），按这个会话的 [data-conversation-session]
   * 容器矩形贴右上角。
   * @param {{app: object, sessionId: string, useSession: Function}} props 会话作用域插槽属性加入口上下文。
   * @returns {unknown} React 节点。
   */
  function FindDock(props) {
    const { app, sessionId, useSession } = props
    const t = app.t
    const state = React.useSyncExternalStore(findBar.subscribe, findBar.getSnapshot)
    const owner = React.useId()
    const open = state.sessionId === sessionId && (state.owner === undefined || state.owner === owner)
    const hasMore = useSession(value => value.hasMore === true)
    const loadingOlder = useSession(value => value.loadingOlder === true)
    const anchorRef = useRef(null)
    const inputRef = useRef(null)
    const returnFocusRef = useRef(undefined)
    const wasOpen = useRef(false)
    const [view, setView] = useState({ total: 0, capped: false })
    const [index, setIndex] = useState(0)
    const [place, setPlace] = useState(undefined)
    const [loadingAll, setLoadingAll] = useState(false)
    const [loadFailed, setLoadFailed] = useState(false)
    const lifetime = useRef(0)
    useEffect(() => {
      setLoadingAll(false)
      setLoadFailed(false)
      return () => {
        lifetime.current++
        segmentsRef.current = []
        matchesRef.current = []
        searched.current = null
        if (open && findBar.getSnapshot().owner === owner) findBar.close()
      }
    }, [sessionId, open])
    const searched = useRef(null)
    const segmentsRef = useRef([])
    const matchesRef = useRef([])
    const indexRef = useRef(0)
    const recomputeRef = useRef(() => {})

    /** 这个会话的搜索根：从停靠条往上找对话区（[data-conversation-region="chat"]，输入区在它里面、被 collectSegments 跳过）。 */
    const chatEl = () => anchorRef.current?.closest?.('[data-conversation-region="chat"]') ?? null

    /** 滚到一处匹配：按 Range 的矩形算进滚动容器的居中偏移；落在折叠行里先派发 beforematch 展开，下一帧重搜（保持位置）再滚。 */
    const jumpToMatch = useCallback((segments, match) => {
      const segment = segments[match.segmentIndex]
      if (segment === undefined) return
      if (segment.hiddenUntilFound !== null && segment.hiddenUntilFound !== undefined) {
        // DSH 的 searchable-hidden 监听 beforematch 展开折叠行（展开不卸载子树，文字节点还在）。
        const current = lifetime.current
        segment.hiddenUntilFound.dispatchEvent(new Event('beforematch', { cancelable: true }))
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (current === lifetime.current && segment.hiddenUntilFound.getAttribute('hidden') !== 'until-found')
            recomputeRef.current({ keepCurrent: true, scroll: true })
        }))
        return
      }
      const chat = chatEl()
      if (chat === null) return
      const scroller = chat.querySelector('[data-conversation-scroll]') ?? chat
      const range = document.createRange()
      try {
        range.setStart(segment.node, match.start)
        range.setEnd(segment.node, match.end)
      } catch {
        // 搜索和滚动之间内容变了：这一处滚不了，等变更观察器触发重搜。
        return
      }
      const rect = range.getBoundingClientRect()
      const scrollerRect = scroller.getBoundingClientRect()
      scroller.scrollTop += rect.top + rect.height / 2 - scrollerRect.top - scrollerRect.height / 2
    }, [])

    /** 搜一遍并更新高亮、计数和当前处；keepCurrent 时用 pickCurrent 落在原来那一处附近，scroll 时滚到当前处。 */
    const recompute = useCallback(({ keepCurrent = false, scroll = false } = {}) => {
      if (findBar.getSnapshot().sessionId !== sessionId) return
      const chat = chatEl()
      if (chat === null) return
      const segments = collectSegments(chat)
      searched.current = findBar.getSnapshot()
      const { matches, capped } = findMatches(segments, searched.current.query)
      const previous = keepCurrent ? matchesRef.current[indexRef.current] : undefined
      const kept = previous === undefined ? undefined : pickCurrent(previous, matches)
      const nextIndex = kept === undefined ? 0 : Math.max(0, matches.indexOf(kept))
      segmentsRef.current = segments
      matchesRef.current = matches
      indexRef.current = nextIndex
      setIndex(nextIndex)
      setView({ total: matches.length, capped })
      findApplyHighlights(segments, matches, nextIndex)
      if (scroll && matches[nextIndex] !== undefined) jumpToMatch(segments, matches[nextIndex])
    }, [jumpToMatch, sessionId])
    useEffect(() => { recomputeRef.current = recompute })

    /** 跳到下标 at 的匹配（goTo 收到的都是算好的下标，这里只夹界）。 */
    const goTo = at => {
      const matches = matchesRef.current
      if (matches.length === 0) return
      const next = Math.max(0, Math.min(matches.length - 1, at))
      indexRef.current = next
      setIndex(next)
      findApplyHighlights(segmentsRef.current, matches, next)
      jumpToMatch(segmentsRef.current, matches[next])
    }
    const step = direction => {
      if (searched.current !== findBar.getSnapshot()) {
        recompute()
        goTo(direction < 0 ? matchesRef.current.length - 1 : 0)
      } else goTo(stepIndex(indexRef.current, matchesRef.current.length, direction))
    }
    const closeBar = () => {
      findBar.close()
      const target = returnFocusRef.current
      returnFocusRef.current = undefined
      if (typeof target?.focus !== 'function' || target.isConnected === false) return
      if (target.isConnected === undefined && typeof document !== 'undefined' && typeof document.contains === 'function' && !document.contains(target)) return
      target.focus({ preventScroll: true })
    }
    const changeQuery = value => { findBar.setQuery(value) }
    const loadAll = async () => {
      if (loadingAll || loadingOlder) return
      const current = lifetime.current
      setLoadFailed(false)
      setLoadingAll(true)
      try {
        const session = app.ctx.sessions?.binding?.(sessionId)?.session
        await session.loadThrough(0)
        if (current !== lifetime.current) return
        const latest = session.getSnapshot()
        // DSH 将分页异常写入快照，之前成功的分页仍然可搜。
        if (latest.historyLoadStatus === 'error' || latest.hasMore) setLoadFailed(true)
        requestAnimationFrame(() => {
          if (current === lifetime.current) recomputeRef.current({ keepCurrent: true, scroll: true })
        })
      } catch {
        if (current === lifetime.current) setLoadFailed(true)
      } finally {
        if (current === lifetime.current) setLoadingAll(false)
      }
    }

    // 打开着或查询词变了：防抖 120 毫秒重搜，滚到第一处（改查询时）。
    useEffect(() => {
      if (!open) return undefined
      const timer = setTimeout(() => {
        if (searched.current !== findBar.getSnapshot()) recomputeRef.current({ scroll: true })
      }, FIND_INPUT_DEBOUNCE_MS)
      return () => { clearTimeout(timer) }
    }, [open, state.query])

    // 开着时观察对话区：流式输出、展开折叠（防抖 150 毫秒）重搜，保持当前处；关闭、卸载时清高亮。
    useEffect(() => {
      if (!open) return undefined
      const chat = chatEl()
      if (chat === null) return undefined
      let timer
      const observer = new MutationObserver(() => {
        clearTimeout(timer)
        timer = setTimeout(() => recomputeRef.current({ keepCurrent: true }), FIND_MUTATION_DEBOUNCE_MS)
      })
      observer.observe(chat, { childList: true, subtree: true, characterData: true })
      return () => {
        observer.disconnect()
        clearTimeout(timer)
        findClearHighlights()
      }
    }, [open])

    // 记下打开查找条前焦点在哪，关闭时还回去。
    useEffect(() => {
      if (open && !wasOpen.current) {
        const active = typeof document !== 'undefined' ? document.activeElement : undefined
        returnFocusRef.current = active && typeof active.focus === 'function' ? active : undefined
      }
      wasOpen.current = open
    }, [open])

    // 打开或再按 ⌘F：聚焦输入框并全选。查找条量好位置前是隐藏的，隐藏的元素拿不到焦点，所以等 place 有值。
    const placed = place !== undefined
    useEffect(() => {
      if (!open || !placed) return
      inputRef.current?.focus()
      inputRef.current?.select()
    }, [open, state.focus, placed])

    // 按对话容器矩形摆查找条；窗口缩放、滚动（捕获，滚动不冒泡）时重摆。
    useEffect(() => {
      if (!open) return undefined
      const remeasure = () => {
        const host = anchorRef.current?.closest?.('[data-conversation-session]')
        if (host === null || host === undefined) return
        const next = placeFindBar(host.getBoundingClientRect(), window.innerWidth)
        setPlace(prev => (prev !== undefined && prev.right === next.right && prev.top === next.top && prev.maxWidth === next.maxWidth ? prev : next))
      }
      remeasure()
      window.addEventListener('resize', remeasure)
      window.addEventListener('scroll', remeasure, true)
      return () => {
        window.removeEventListener('resize', remeasure)
        window.removeEventListener('scroll', remeasure, true)
      }
    }, [open])

    const query = open ? state.query : ''
    const count = query === ''
      ? ''
      : view.total === 0
        ? t('find.none')
        : t(view.capped ? 'find.countCapped' : 'find.count', { current: String(index + 1), total: String(view.total) })
    return h(Fragment, null,
      // 停靠条里的锚点：不占版面，只为从这里找到这个会话的对话容器和对话区。
      h('span', { ref: anchorRef, 'aria-hidden': true, style: { display: 'none' }, 'data-dwb-find-anchor': '', 'data-dwb-find-owner': owner }),
      open && typeof document !== 'undefined' ? ReactDOM.createPortal(h('div', {
        className: 'dwb-find', 'data-dwb-find-bar': '', 'data-dwb-find-owner': owner, role: 'search', 'aria-label': t('find.label'),
        onKeyDown: (event) => {
          if (event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229) return
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation?.()
          closeBar()
        },
        style: {
          right: place === undefined ? undefined : place.right,
          top: place === undefined ? undefined : place.top,
          maxWidth: place === undefined ? undefined : place.maxWidth,
          visibility: place === undefined ? 'hidden' : 'visible',
        },
      },
      h('div', { className: 'dwb-find-bar' },
        h(ui.IconSearchOutlineRegular, { size: 14, className: 'dwb-find-lead' }),
        h('input', {
          // 不用 autoFocus：它在副作用之前取得焦点，记下的“打开前的焦点”就成了输入框自己。
          ref: inputRef, type: 'text', value: query,
          'aria-label': t('find.label'), spellCheck: false,
          onChange: event => { changeQuery(event.target.value) },
          onKeyDown: event => {
            if (event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229) return
            if (event.key === 'Enter') {
              event.preventDefault()
              step(event.shiftKey ? -1 : 1)
            }
          },
        }),
        count === '' ? null : h('span', {
          className: 'dwb-find-count', 'data-tone': view.total === 0 ? 'none' : undefined,
          'aria-live': 'polite',
        }, count),
        h('button', {
          type: 'button', className: 'dwb-find-btn', 'aria-label': t('find.prev'),
          disabled: view.total === 0, onClick: () => { step(-1) },
        }, h(ui.IconChevronUpOutlineRegular, { size: 14 })),
        h('button', {
          type: 'button', className: 'dwb-find-btn', 'aria-label': t('find.next'),
          disabled: view.total === 0, onClick: () => { step(1) },
        }, h(ui.IconChevronDownOutlineRegular, { size: 14 })),
        h('button', {
          type: 'button', className: 'dwb-find-btn', 'aria-label': t('find.close'),
          onClick: closeBar,
        }, h(ui.IconCloseOutlineRegular, { size: 14 }))),
      hasMore ? h('div', { className: 'dwb-find-note' },
        h('span', { role: loadFailed ? 'alert' : undefined }, t(loadFailed ? 'find.failed' : 'find.older')),
        loadingAll || loadingOlder
          ? h('span', { className: 'dwb-find-loading' }, t('find.loading'))
          : h('button', { type: 'button', className: 'dwb-linklike', onClick: () => { void loadAll() } }, t('find.loadAll'))) : null),
      document.body) : null)
  }

  // ---------- 样式 ----------

  /** 本功能自己的样式（style.js 是共用文件，别的分支同时在改，不往里加）。 */
  const FIND_CSS = `
  .dwb-find{position:fixed;z-index:50;display:flex;flex-direction:column;align-items:flex-end;gap:6px;box-sizing:border-box}
  .dwb-find-bar{display:flex;align-items:center;gap:6px;height:38px;box-sizing:border-box;padding:0 8px 0 12px;border:0;border-radius:var(--dsw-radius-lg);background:var(--dsw-menu-surface-fill);backdrop-filter:var(--dsw-menu-backdrop-filter);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent);font-size:13px}
  .dwb-find-lead{flex:none;color:var(--dsw-alias-label-tertiary)}
  .dwb-find-bar input{flex:1 1 auto;min-width:60px;width:190px;border:none;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;outline:none}
  .dwb-find-btn:focus-visible,.dwb-find-note .dwb-linklike:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
  .dwb-find-count{flex:none;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;min-width:44px;text-align:right;white-space:nowrap}
  .dwb-find-count[data-tone=none]{color:var(--dsw-alias-state-error-primary)}
  .dwb-find-btn{display:inline-grid;place-items:center;flex:none;width:28px;height:28px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;padding:0}
  .dwb-find-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
  .dwb-find-btn:disabled{opacity:.4;cursor:default}
  .dwb-find-btn:disabled:hover{background:transparent;color:var(--dsw-alias-label-tertiary)}
  .dwb-find-note{display:flex;gap:8px;align-items:center;max-width:100%;box-sizing:border-box;padding:5px 10px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);border:0;border-radius:var(--dsw-radius-lg);background:var(--dsw-menu-surface-fill);backdrop-filter:var(--dsw-menu-backdrop-filter);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent)}
  .dwb-find-note>span:first-child{flex:1 1 auto;min-width:0}
  .dwb-find-loading{flex:none;color:var(--dsw-alias-label-secondary)}
  .dwb-find-note .dwb-linklike{flex:none;font-size:12px}
  ::highlight(dwb-find){background-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 30%,transparent)}
  ::highlight(dwb-find-current){background-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 75%,transparent);color:var(--dsw-static-neutral-900)}
  `

  // ---------- 挂载 ----------

  const FIND_COMMAND = 'dsh-workbench.find'
  /** DSH 0.4.0 起代码查看器固定占用的“在文件中查找”，与本功能的默认键相同。 */
  const FIND_FIXED_BY_DSH = 'codeViewer.find'

  /** 按下的键是否正好是这组快捷键。 */
  const findGestureIs = (binding, gesture) => binding?.code === gesture.code && binding.secondCode === undefined
    && ['control', 'alt', 'shift', 'meta'].every(key => gesture[key] === binding.modifiers.includes(key))

  /**
   * 挂载本功能的界面：⌘F 快捷键和各会话的查找条；返回撤销函数（这一行关掉时调用，撤掉全部
   * 注册并清掉打开状态）。
   * @param {{ctx: object, store: object, t: Function}} app 入口上下文。
   * @returns {() => void} 撤销函数。
   */
  function applyFind(app) {
    const { ctx } = app
    const t = app.t
    const disposers = [mountModuleStyle('dsh-workbench-find', FIND_CSS)]
    const keep = dispose => { disposers.push(dispose) }
    const resolve = context => {
      if (context?.region === 'terminal' || (context?.modal != null && context.modal !== 'sidebar')
        || ctx.layout?.panelInfo.getSnapshot().activePanelId != null) return { status: 'pass' }
      const sessionId = findResolveSession(
        context?.target, ctx.sessions?.list?.getSnapshot?.()?.byId, findBar.getSnapshot().sessionId,
      )
      if (sessionId === undefined) return { status: 'pass' }
      const target = context?.target
      const bar = target?.closest?.('[data-dwb-find-bar]')
      const host = target?.closest?.('[data-conversation-session]')
        ?? (typeof document !== 'undefined' ? document.querySelector?.('[data-conversation-variant="main"]') : null)
      const anchor = bar ?? host?.querySelector?.('[data-dwb-find-anchor]')
      const owner = anchor?.getAttribute('data-dwb-find-owner') ?? undefined
      if (typeof document !== 'undefined' && !owner) return { status: 'pass' }
      return { status: 'handled', run: () => { findBar.open(sessionId, owner) } }
    }
    keep(ctx.effect(() => ctx.shortcuts.register({
      // 只声明 desktop:* 的默认键位：网页端不接受 Mod+F，注册 web 默认会抛错（dsh-client-shortcuts）。
      id: FIND_COMMAND,
      label: () => t('find.shortcut'),
      aliases: [],
      defaults: {
        'desktop:macos': { code: 'KeyF', modifiers: ['primary'] },
        'desktop:windows': { code: 'KeyF', modifiers: ['primary'] },
        'desktop:linux': { code: 'KeyF', modifiers: ['primary'] },
      },
      regions: ['page', 'editable'],
      modals: ['sidebar'],
      resolve,
    }), '@miint-sunny/dsh-workbench/find: shortcut'))
    // 固定快捷键优先于插件的默认键：DSH 0.4.0 把本功能判为冲突，按下没有反应。焦点在代码查看器里时仍归它，其他位置由这里打开。
    // 只在与它冲突时接管；用户改过或清除了本功能的快捷键时，照用户的设置。
    keep(ctx.effect(() => ctx.shortcuts.observeFixedInput(input => {
      if (input.type !== 'keydown' || input.gesture.composing || input.gesture.defaultPrevented) return
      const row = ctx.shortcuts.catalog.getSnapshot().find(entry => entry.id === FIND_COMMAND)
      if (!row?.conflicts.includes(FIND_FIXED_BY_DSH) || !findGestureIs(row.binding, input.gesture)) return
      if (input.context.target?.closest?.('.cm-editor')) return
      const resolution = resolve(input.context)
      if (resolution.status !== 'handled') return
      input.consume()
      if (!input.gesture.repeat) resolution.run()
    }), '@miint-sunny/dsh-workbench/find: shortcut beside the code viewer'))
    keep(ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register(
      { name: 'conversation.input.dock', id: 'dsh-workbench-find', order: 100, locale: PACKAGE_NAME },
      props => h(FindDock, { ...props, app }))), '@miint-sunny/dsh-workbench/find: dock entry'))
    return () => {
      for (const dispose of disposers.splice(0).reverse()) dispose()
      findBar.reset()
    }
  }

  defineFeature('find', { inject: FIND_INJECT, zh: FIND_ZH, en: FIND_EN, mount: applyFind })

  // ---- lib/organize-defaults.js ----
  /**
   * 会话整理（dsh-workbench/organize）宿主与客户端共用的标签常量与默认状态。
   * 无 Node 依赖，宿主直接 import，客户端由 scripts/build-client.mjs 拼进 lib/client.js。
   */

  /** 标签 id，顺序也是「会话」页里的显示顺序（红、橙、黄、绿、蓝、紫）。 */
  const ORGANIZE_LABEL_IDS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple']

  /** 标签的默认中文名。 */
  const ORGANIZE_DEFAULT_NAMES = {
    red: '红色', orange: '橙色', yellow: '黄色', green: '绿色', blue: '蓝色', purple: '紫色',
  }

  /** 默认状态：六个默认名字的标签，没有分配、没有未读。 */
  function defaultOrganizeState() {
    return {
      version: 1,
      labels: ORGANIZE_LABEL_IDS.map(id => ({ id, name: ORGANIZE_DEFAULT_NAMES[id] })),
      assignments: {},
      unread: [],
    }
  }

  // ---- src/client/organize-unread.js ----
  function createOrganizeStatusStore(fetchJson = async (path) => {
    const response = await fetch(path, { credentials: 'same-origin' })
    return { status: response.status, body: await response.json().catch(() => undefined) }
  }) {
    let snapshot = { available: false, sessions: {} }
    const listeners = new Set()
    let inFlight
    let followUp = false
    let refreshTimer
    let requested = 0
    const publish = next => {
      snapshot = next
      for (const listener of listeners) listener()
    }
    const cancelRefresh = () => {
      if (refreshTimer !== undefined) clearTimeout(refreshTimer)
      refreshTimer = undefined
      followUp = false
    }
    const store = {
      getSnapshot: () => snapshot,
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
      scheduleRefresh() {
        // 结束前后的快照可能相同。收到通知就记下补读，计时器到期只负责尝试发出请求。
        if (followUp) return
        followUp = true
        refreshTimer = setTimeout(() => {
          refreshTimer = undefined
          void store.load()
        }, 250)
      },
      cancelRefresh,
      load({ fresh = false, followUp: needsFollowUp = false } = {}) {
        if (inFlight !== undefined && !fresh) {
          if (needsFollowUp) followUp = true
          return inFlight
        }
        // 并入在途请求时不能清掉补读。只有真正发起的请求（包括重连）才覆盖它。
        cancelRefresh()
        const mine = ++requested
        inFlight = (async () => {
          try {
            const { body } = await fetchJson('api/dsh-workbench.session-status')
            if (mine !== requested) return
            if (body?.ok === true && body.state?.sessions && typeof body.state.sessions === 'object') {
              publish({ available: true, sessions: body.state.sessions })
            } else {
              publish({ available: false, sessions: {} })
            }
          } catch {
            if (mine !== requested) return
            publish({ available: false, sessions: {} })
          } finally {
            if (mine === requested) {
              inFlight = undefined
              if (followUp && refreshTimer === undefined) void store.load()
            }
          }
        })()
        return inFlight
      },
    }
    return store
  }

  // ---- src/client/organize.js ----
  /**
   * 会话整理（dsh-workbench/organize 的网页部分）：
   * 给会话打颜色标签、标为未读，侧边栏多一个「会话」页（按日期或标签分组、筛选、批量打
   * 标签、改标签名字）。数据存宿主（organize.json，路由 /api/dsh-workbench.organize），
   * 这里是缓存加订阅：写走 POST 用回答更新；窗口重新获得焦点、连接重置时重读一次。
   *
   * 会话行菜单用 0.2.2 的 ctx.contextMenus（旧的 sidebar.workspaces.session.menu.item
   * 槽只兼容渲染、不再按 order 插位，不用），order 320 排在官方「分叉」（300）后面、
   * 「复制 Session ID」（450）前面。contextMenus 的动作没有「当前项打勾」的字段，当前
   * 标签的点旁带组件库的勾（放在图标元数据 icon.current 里，图标组件读它）。行首状态点
   * 挂 sidebar.session.row.leading：DSH 在官方状态点存在时自己画状态点，不渲染这个插槽。
   * 工作台只在官方行首空闲时补待决定、未完成或中断点，官方未读保持绿点，标签名同时
   * 写在悬停卡片（sidebar.session.row.hover）里。
   *
   * 未读状态由官方 uiSession.sessionStatus 提供，宿主负责存盘和恢复。本模块只读取这份
   * 官方状态来画行首、筛选和卡片，不在列表更新时写未读。
   *
   * 每个功能行一个模块，由 scripts/build-client.mjs 按顺序拼进 lib/client.js：模块之间
   * 共用同一个作用域，所以本模块的顶层名字都带 Organize/ORGANIZE 标记，不能和别的模块
   * 重名（test/client-bundle.test.mjs 查这一条）。
   */

  /** 本功能要的 DSH 服务（并进 main.js 的 INJECT，去重）；名字都在 0.2.2-rc.1 上验证过存在。 */
  const ORGANIZE_INJECT = ['contextMenus', 'layout', 'uiWorkspace', 'shortcuts', 'workspaces', 'remoteAccess', 'conversation']

  /** 本功能的中文界面文字；键以 `organize.` 开头。有 DSH 叫法的照 DSH 写（搜索会话、
   * 未分组、取消全选、无匹配会话、取消筛选、全选、完成、全部），DSH 没有的
   * 写进仓库根目录 ui-guard.json 的 allow.terms 并写原因。状态词在 copy.js（session.status.*），和命令面板共用。 */
  const ORGANIZE_ZH = {
    'organize.panel': '会话',
    'organize.page.search': '搜索会话',
    'organize.page.byDate': '按日期',
    'organize.page.byLabel': '按标签',
    'organize.page.chipAll': '全部',
    'organize.none': '未分组',
    'organize.unread': '未读',
    'organize.status.waiting': '待处理',
    'organize.status.decision': '待决定',
    'organize.status.proposal': '提议新会话：{title}',
    'organize.status.interrupted': '中断',
    'organize.status.incomplete': '未完成',
    'organize.status.incompleteFallback': '任务清单有未完成的项',
    'organize.status.officialError': '运行出错',
    'organize.interrupted.manualStop': '已停止',
    'organize.interrupted.parentCancel': '父会话已停止本轮',
    'organize.interrupted.hookRejected': '执行钩子拒绝了本轮',
    'organize.interrupted.unknownCancel': '取消原因不明',
    'organize.interrupted.hostExit': 'DSH 在本轮完成前退出',
    'organize.interrupted.error': '运行出错：{detail}',
    'organize.status.lastStep': '最后一步：{step}',
    'organize.status.remaining': '另有 {n} 项未完成',
    'organize.selectAll': '全选',
    'organize.page.manage': '管理标签',
    'organize.page.manageDone': '完成',
    'organize.page.manageHint': '仅可修改名称，颜色固定。',
    'organize.page.manageCount': '{n} 个会话',
    'organize.page.nameEmpty': '名称不能为空',
    'organize.page.nameDup': '名称不能重复',
    'organize.page.nameTooLong': '名称最长 20 个字符',
    'organize.page.selected': '已选 {n} 个',
    'organize.page.setLabel': '设置标签',
    'organize.page.clearLabel': '清除标签',
    'organize.page.clearSelection': '取消全选',
    'organize.page.nameChanged': '标签已在别处改名。已保留输入，请核对后再编辑。',
    'organize.page.writeFailed': '保存失败：{message}',
    'organize.page.retry': '重试',
    'organize.page.empty': '无匹配会话',
    'organize.page.clearFilter': '取消筛选',
    'organize.page.corrupt': '标签数据读取失败：organize.json 不是有效的 JSON。会话列表不受影响，暂不显示标签。',
    'organize.page.loadFailed': '读取失败：{message}。会话列表不受影响，暂不显示标签。',
    'organize.page.group.today': '今天',
    'organize.page.group.yesterday': '昨天',
    'organize.page.group.thisWeek': '本周',
    'organize.page.group.earlier': '更早',
    'organize.menu.setLabel': '设置标签',
    'organize.menu.clearLabel': '清除标签',
    'organize.shortcut.unread': '切换已读/未读',
    'organize.hover.label': '标签：{name}',
    'organize.time.yesterday': '昨天',
    'organize.time.date': '{month} 月 {day} 日',
    'organize.label.red': '红色',
    'organize.label.orange': '橙色',
    'organize.label.yellow': '黄色',
    'organize.label.green': '绿色',
    'organize.label.blue': '蓝色',
    'organize.label.purple': '紫色',
    'organize.error.unread': '未能切换已读状态，请稍后重试',
    'organize.error.storage': '无法读取或保存整理设置。',
    'organize.error.batch': '一次最多设置 200 个会话。',
    'organize.error.sessions': '整理记录的会话数超过上限（5000 个）。',
    'organize.error.request': '请求被拒绝（{code}）。',
  }

  /** 本功能的英文界面文字，键和 ORGANIZE_ZH 一一对应。 */
  const ORGANIZE_EN = {
    'organize.panel': 'Sessions',
    'organize.page.search': 'Search sessions',
    'organize.page.byDate': 'By date',
    'organize.page.byLabel': 'By label',
    'organize.page.chipAll': 'All',
    'organize.none': 'Ungrouped',
    'organize.unread': 'Unread',
    'organize.status.waiting': 'Needs action',
    'organize.status.decision': 'Needs decision',
    'organize.status.proposal': 'Proposed a new session: {title}',
    'organize.status.interrupted': 'Interrupted',
    'organize.status.incomplete': 'Incomplete',
    'organize.status.incompleteFallback': 'The task list has unfinished items',
    'organize.status.officialError': 'Run error',
    'organize.interrupted.manualStop': 'Stopped',
    'organize.interrupted.parentCancel': 'Parent session stopped this turn',
    'organize.interrupted.hookRejected': 'Execution hook rejected this turn',
    'organize.interrupted.unknownCancel': 'Cancellation reason unavailable',
    'organize.interrupted.hostExit': 'DSH exited before this turn completed',
    'organize.interrupted.error': 'Run failed: {detail}',
    'organize.status.lastStep': 'Last step: {step}',
    'organize.status.remaining': '{n} more incomplete',
    'organize.selectAll': 'Select all',
    'organize.page.manage': 'Manage labels',
    'organize.page.manageDone': 'Done',
    'organize.page.manageHint': 'Only names can be changed; colors are fixed.',
    'organize.page.manageCount': '{n} sessions',
    'organize.page.nameEmpty': 'The name cannot be empty',
    'organize.page.nameDup': 'The name must be unique',
    'organize.page.nameTooLong': 'Names are at most 20 characters',
    'organize.page.selected': '{n} selected',
    'organize.page.setLabel': 'Set label',
    'organize.page.clearLabel': 'Clear label',
    'organize.page.clearSelection': 'Deselect all',
    'organize.page.nameChanged': 'This label was renamed elsewhere. Your text is here. Check the name before editing again.',
    'organize.page.writeFailed': 'Save failed: {message}',
    'organize.page.retry': 'Retry',
    'organize.page.empty': 'No matching sessions',
    'organize.page.clearFilter': 'Clear filter',
    'organize.page.corrupt': 'Label data could not be read: organize.json is not valid JSON. The session list is not affected; labels are hidden.',
    'organize.page.loadFailed': 'Could not read: {message}. The session list is not affected; labels are hidden.',
    'organize.page.group.today': 'Today',
    'organize.page.group.yesterday': 'Yesterday',
    'organize.page.group.thisWeek': 'This week',
    'organize.page.group.earlier': 'Earlier',
    'organize.menu.setLabel': 'Set label',
    'organize.menu.clearLabel': 'Clear label',
    'organize.shortcut.unread': 'Toggle read/unread',
    'organize.hover.label': 'Label: {name}',
    'organize.time.yesterday': 'Yesterday',
    'organize.time.date': '{month}/{day}',
    'organize.label.red': 'Red',
    'organize.label.orange': 'Orange',
    'organize.label.yellow': 'Yellow',
    'organize.label.green': 'Green',
    'organize.label.blue': 'Blue',
    'organize.label.purple': 'Purple',
    'organize.error.unread': 'Could not change the read status. Try again later.',
    'organize.error.storage': 'Could not read or save organizer settings.',
    'organize.error.batch': 'You can update up to 200 sessions at a time.',
    'organize.error.sessions': 'The organizer can track up to 5000 sessions.',
    'organize.error.request': 'The request was rejected ({code}).',
  }

  /** 宿主的失败码 → 词条键；改名的几个失败码另有自己的词条（organize.page.name*）。 */
  const ORGANIZE_ERROR_KEYS = {
    'storage-failed': 'organize.error.storage',
    'sessionIds.tooMany': 'organize.error.batch',
    'sessions.tooMany': 'organize.error.sessions',
  }

  /** 保存失败的原因：有失败码的按界面语言取词条，没有的（断线、HTTP 状态码）显示原文。 */
  function organizeFailureText(t, result) {
    if (result?.code === undefined) return result?.message ?? ''
    if (Object.hasOwn(ORGANIZE_ERROR_KEYS, result.code)) return t(ORGANIZE_ERROR_KEYS[result.code])
    return t('organize.error.request', { code: result.code })
  }

  /**
   * 标签显示出来的名字：名字还是默认中文名时按界面语言取，用户改过的照原样。状态文件里存的内容不变。
   * @param {(key: string) => string} t 词典。
   * @param {{id: string, name: string}} label 状态里的标签。
   * @returns {string} 显示的名字。
   */
  function organizeLabelText(t, label) {
    return label.name === ORGANIZE_DEFAULT_NAMES[label.id] ? t(`organize.label.${label.id}`) : label.name
  }

  /** 标签点和官方未读点的颜色。 */
  const ORGANIZE_LABEL_COLORS = {
    red: '#e5484d', orange: '#f5822a', yellow: '#e5b800', green: '#30a46c', blue: '#3b82f6', purple: '#8e4ec6',
  }

  /** 侧边栏面板的 id，也是 `main` 页面的 key。 */
  const ORGANIZE_PANEL_ID = 'dsh-workbench-organize'

  /** Optional session state can augment an existing organizer filter while its feature is enabled. */
  let organizeExtraFilters = []
  const organizeFilterListeners = new Set()
  const organizeFilterSource = {
    getSnapshot: () => organizeExtraFilters,
    subscribe: listener => { organizeFilterListeners.add(listener); return () => organizeFilterListeners.delete(listener) },
  }
  function registerOrganizeFilter(filter) {
    if (organizeExtraFilters.some(item => item.id === filter.id)) throw new Error(`Duplicate session filter: ${filter.id}`)
    const notify = () => {
      organizeExtraFilters = [...organizeExtraFilters]
      for (const listener of organizeFilterListeners) listener()
    }
    const unsubscribe = filter.store?.subscribe?.(notify)
    organizeExtraFilters = [...organizeExtraFilters, filter]
    notify()
    return () => {
      unsubscribe?.()
      organizeExtraFilters = organizeExtraFilters.filter(item => item !== filter)
      notify()
    }
  }

  // ---------- 纯函数（测试直接 import） ----------

  /** 客户端起手的默认状态（真正的状态从宿主读；与宿主共用 defaultOrganizeState）。 */
  function organizeDefaultClientState() {
    return defaultOrganizeState()
  }

  /** 接口回答的状态能不能用（最低限度的形状检查，防版本错位时整页崩掉）。 */
  function organizeStateOk(value) {
    return typeof value === 'object' && value !== null
      && Array.isArray(value.labels) && value.labels.length === ORGANIZE_LABEL_IDS.length
      && typeof value.assignments === 'object' && value.assignments !== null
      && Array.isArray(value.unread)
  }

  // 在下一次宿主补读到达前，只展示与当前轮次和提议投影仍相符的状态。
  function organizeCurrentStatus(status, official, entry, list) {
    if (!status || (official?.running ?? entry?.running)) return undefined
    if (!status.proposalId) return status
    const cards = list?.projectionsBySession?.[entry?.id]?.values?.workbenchSessionCards?.cards
    const card = cards?.find(item => item.id === status.proposalId)
    if (!card || card.state === 'pending') return status
    const { waiting, ...rest } = status
    return rest
  }

  /**
   * 会话条目并上标签和未读（之后分组、筛选、画点都只看行对象）。
   * @param {object[]} entries listedSessions 的结果。
   * @param {{assignments?: Record<string, string>, unread?: string[]}} state organize 状态。
   * @returns {{id: string, labelId: string | null, unread: boolean}[]} 行对象。
   */
  function organizeRows(entries, state, officialStatus, statusState, sessionList) {
    const assignments = state?.assignments ?? {}
    return entries.map(entry => {
      const official = officialStatus?.get?.(entry.id)
      const status = organizeCurrentStatus(statusState?.[entry.id], official, entry, sessionList) ?? {}
      const children = sessionList?.projectionsBySession?.[entry.id]?.values?.subagentCatalog
      const panelDotKind = organizePanelDotKind(status, official, entry, children, officialStatus, false, entry.blank === true, sessionList?.byId)
      const runningChild = organizeRunningFlags(official, entry, children, officialStatus, sessionList?.byId).child
      return { ...entry, labelId: assignments[entry.id] ?? null,
        unread: official?.completionUnread === true,
        panelDotKind, runningChild, officialError: official?.completionFailed === true,
        waiting: panelDotKind === 'warning',
        interrupted: panelDotKind === 'error',
        status,
      }
    })
  }

  /**
   * 筛选 chip 的选择。
   * @typedef {{kind: 'all' | 'unread' | 'none'} | {kind: 'label', labelId: string}} OrganizeFilter
   */

  function organizeSearchMatch(title, cwd, needle) {
    return !needle || (title ?? '').toLowerCase().includes(needle) || sessionWorkspaceName(cwd).toLowerCase().includes(needle)
  }

  /**
   * 搜索词加 chip 之后的可见行。搜索先筛（chip 上的数量按搜索后的集合算），chip 再筛。
   * @param {object[]} rows organizeRows 的结果。
   * @param {{query?: string, filter?: OrganizeFilter, attentionIds?: Set<string>}} options 搜索词、chip 选择和 attention 会话 ID。
   * @returns {object[]} 可见行。
   */
  function organizeVisible(rows, { query, filter = { kind: 'all' }, attentionIds = new Set() } = {}) {
    const needle = typeof query === 'string' && query.trim() !== '' ? query.trim().toLowerCase() : ''
    return rows.filter(row => {
      if (!organizeSearchMatch(row.displayTitle, row.cwd, needle)) return false
      if (filter.kind === 'label') return row.labelId === filter.labelId
      if (filter.kind === 'unread') return row.unread === true
      if (filter.kind === 'waiting') return row.waiting === true || attentionIds.has(row.id)
      if (filter.kind === 'interrupted') return row.interrupted === true
      if (filter.kind === 'none') return row.labelId === null
      return true
    })
  }

  /** Merge official pending states into organizer rows and add child sessions to the waiting view. */
  function organizeAttentionRows(rows, attentionRows, { childTitle = 'Subagent request', unavailable = false } = {}) {
    const attentionById = new Map(attentionRows.map(row => [row.id, row]))
    const known = new Set(rows.map(row => row.id))
    const annotated = rows.map(entry => {
      const pending = attentionById.get(entry.id)
      return pending ? {
        ...entry,
        attentionPending: true,
        attentionKind: pending.kind,
        attentionReceivedAt: pending.receivedAt,
        attentionUnconfirmed: pending.unconfirmed === true,
        attentionUnavailable: unavailable || pending.unconfirmed === true,
      } : entry
    })
    const children = attentionRows.filter(row => row.child && !known.has(row.id)).map(row => ({
      id: row.id,
      child: true,
      displayTitle: row.title ?? childTitle,
      cwd: row.cwd,
      updatedAt: row.receivedAt ?? 0,
      labelId: null,
      unread: false,
      panelDotKind: 'warning',
      runningChild: false,
      officialError: false,
      waiting: true,
      interrupted: false,
      status: {},
      attentionPending: true,
      attentionKind: row.kind,
      attentionReceivedAt: row.receivedAt,
      attentionUnconfirmed: row.unconfirmed === true,
      attentionUnavailable: unavailable || row.unconfirmed === true,
    }))
    return [...annotated, ...children]
  }

  /** Count each pending session once, including attention sessions that have no yellow organizer marker. */
  function organizeWaitingCount(rows, attentionIds = new Set()) {
    const rowIds = new Set(rows.map(row => row.id))
    const ids = new Set(rows.filter(row => row.waiting === true).map(row => row.id))
    for (const id of attentionIds) if (rowIds.has(id)) ids.add(id)
    return ids.size
  }

  /**
   * 各 chip 的数量（按搜索词筛过、chip 没筛的集合算）：全部、各标签、未读、无标签。
   * @param {object[]} rows organizeRows 的结果。
   * @returns {Record<string, number>} 数量表，键是 'all'、六个标签 id、'unread'、'none'。
   */
  function organizeCounts(rows) {
    const counts = { all: rows.length, unread: 0, none: 0 }
    Object.defineProperties(counts, {
      waiting: { value: 0, writable: true, enumerable: false },
      interrupted: { value: 0, writable: true, enumerable: false },
    })
    for (const id of ORGANIZE_LABEL_IDS) counts[id] = 0
    for (const row of rows) {
      if (row.unread) counts.unread += 1
      if (row.waiting) counts.waiting += 1
      if (row.interrupted) counts.interrupted += 1
      if (row.labelId === null) counts.none += 1
      else if (counts[row.labelId] !== undefined) counts[row.labelId] += 1
    }
    return counts
  }

  /**
   * 按日期分组（本地时区）：今天、昨天、本周（周一起）、更早。四个组都返回，空的由
   * 页面跳过；组内保持输入顺序（调用方已按从新到旧排）。
   * @param {object[]} entries 会话条目。
   * @param {number} now 当前时间（毫秒）。
   * @returns {{key: 'today' | 'yesterday' | 'thisWeek' | 'earlier', entries: object[]}[]} 四个组。
   */
  function groupByDate(entries, now) {
    const groups = { today: [], yesterday: [], thisWeek: [], earlier: [] }
    const today = new Date(now)
    today.setHours(0, 0, 0, 0)
    const yesterday = new Date(today)
    yesterday.setDate(yesterday.getDate() - 1)
    const week = new Date(today)
    week.setDate(week.getDate() - ((week.getDay() + 6) % 7))
    const startOfToday = today.getTime()
    const startOfYesterday = yesterday.getTime()
    const startOfWeek = week.getTime()
    for (const entry of entries) {
      const at = typeof entry.updatedAt === 'number' ? entry.updatedAt : Number(entry.updatedAt)
      if (at >= startOfToday) groups.today.push(entry)
      else if (at >= startOfYesterday) groups.yesterday.push(entry)
      else if (at >= startOfWeek) groups.thisWeek.push(entry)
      else groups.earlier.push(entry)
    }
    return [
      { key: 'today', entries: groups.today },
      { key: 'yesterday', entries: groups.yesterday },
      { key: 'thisWeek', entries: groups.thisWeek },
      { key: 'earlier', entries: groups.earlier },
    ]
  }

  /**
   * 按标签分组：每个标签一组（labels 的顺序），没标签的最后一组。
   * @param {object[]} entries 会话条目（带 labelId 的行对象，或自己带 labelId 字段的对象）。
   * @param {{id: string}[]} labels 状态里的标签。
   * @returns {{key: string | null, entries: object[]}[]} 各组。
   */
  function groupByLabel(entries, labels) {
    const groups = [...(labels ?? []).map(label => ({ key: label.id, entries: [] })), { key: null, entries: [] }]
    const byKey = new Map(groups.map(group => [group.key, group]))
    for (const entry of entries) {
      const group = byKey.get(entry.labelId ?? null)
      if (group !== undefined) group.entries.push(entry)
    }
    return groups
  }

  /**
   * 行尾时间的各部分：今天写 HH:mm，昨天写「昨天」，更早写「M 月 D 日」（文字由页面过词典）。
   * @param {number} updatedAt 会话的最近活动时间（毫秒）。
   * @param {number} now 当前时间（毫秒）。
   * @returns {{kind: 'today', hh: string, mm: string} | {kind: 'yesterday'} | {kind: 'date', month: number, day: number}} 时间各部分。
   */
  function organizeTimeParts(updatedAt, now) {
    const at = new Date(updatedAt)
    const current = new Date(now)
    const sameDay = at.getFullYear() === current.getFullYear() && at.getMonth() === current.getMonth() && at.getDate() === current.getDate()
    if (sameDay) {
      return { kind: 'today', hh: String(at.getHours()).padStart(2, '0'), mm: String(at.getMinutes()).padStart(2, '0') }
    }
    const yesterday = new Date(current)
    yesterday.setDate(yesterday.getDate() - 1)
    if (at.getFullYear() === yesterday.getFullYear() && at.getMonth() === yesterday.getMonth() && at.getDate() === yesterday.getDate()) {
      return { kind: 'yesterday' }
    }
    return { kind: 'date', month: at.getMonth() + 1, day: at.getDate() }
  }

  /**
   * 改标签名字的本地预检（宿主还会再校验一遍）：返回失败码或 undefined。
   * @param {unknown} name 输入的名字。
   * @param {{id: string, name: string}[]} labels 状态里的标签。
   * @param {string} labelId 正在改的标签。
   * @returns {'organize.page.nameEmpty' | 'organize.page.nameDup' | 'organize.page.nameTooLong' | undefined} 词典键。
   */
  function organizeRenameProblem(name, labels, labelId) {
    if (typeof name !== 'string') return 'organize.page.nameEmpty'
    const trimmed = name.trim()
    if (trimmed === '') return 'organize.page.nameEmpty'
    if (trimmed.length > 20) return 'organize.page.nameTooLong'
    const clash = (labels ?? []).some(label => label.id !== labelId && label.name === trimmed)
    return clash ? 'organize.page.nameDup' : undefined
  }

  /**
   * 会话行菜单的动作（纯函数，resolve 只管取状态和调它）：「设置标签」（六个颜色的子菜单
   * 加「清除标签」，当前的标签点旁带组件库的勾、没标签时置灰）。官方的未读动作由官方菜单
   * 提供，工作台不再注册第二项。
   * @param {{labels: {id: string, name: string}[], assignments: Record<string, string>}} state organize 标签状态。
   * @param {(key: string, params?: object) => string} t 词典。
   * @param {string} sessionId 会话 id。
   * @param {(op: object) => void} apply 往宿主发一个写操作。
   * @returns {object[]} contextMenus 的动作数组。
   */
  function organizeMenuActions(state, t, sessionId, apply) {
    const current = state.assignments[sessionId] ?? null
    const children = state.labels.map(label => ({
      id: `label-${label.id}`,
      label: organizeLabelText(t, label),
      icon: { key: `dsh-workbench.label.${label.id}`, ...(label.id === current ? { current: true } : {}) },
      run: () => { if (label.id !== current) return apply({ op: 'setLabel', sessionIds: [sessionId], labelId: label.id }) },
    }))
    children.push({
      id: 'clear-label',
      label: t('organize.menu.clearLabel'),
      icon: { key: 'dsh-workbench.organize.clear' },
      separatorBefore: true,
      ...(current === null ? { disabled: true } : {}),
      run: () => apply({ op: 'setLabel', sessionIds: [sessionId], labelId: null }),
    })
    return [{
      id: 'set-label',
      label: t('organize.menu.setLabel'),
      icon: { key: 'dsh-workbench.organize.labels' },
      children,
    }]
  }

  // ---------- 数据层 ----------

  /** 默认的接口调用（测试注入假的替换）。 */
  async function organizeFetchJson(path, init) {
    const response = await fetch(path, { credentials: 'same-origin', ...init })
    const body = await response.json().catch(() => undefined)
    return { status: response.status, body }
  }

  /**
   * 客户端的数据层：宿主是真身，这里是缓存加订阅。写走 POST、用回答里的新状态更新；
   * 读失败保留上一份状态并带 error（'corrupt' 或 { message }）。快照身份稳定：状态和
   * 错误都没变就不换对象，订阅者不被多叫。
   * @param {(path: string, init?: object) => Promise<{status: number, body: unknown}>} [fetchJson] 接口调用（测试注入）。
   * @returns {{getSnapshot: () => {state: object, error: unknown}, subscribe: (fn: () => void) => () => void, load: (options?: {fresh?: boolean}) => Promise<void>, apply: (op: object) => Promise<{ok: boolean, code?: string, message?: string}>}} 可观察的存储。
   */
  function createOrganizeStore(fetchJson = organizeFetchJson) {
    let state = organizeDefaultClientState()
    let error = undefined
    let snapshot = { state, error }
    // 重连发出新请求或写入成功后，先前的读取都失效。
    let inFlight, writing, requested = 0
    const listeners = new Set()
    const publish = () => {
      const next = { state, error }
      if (next.state === snapshot.state && Object.is(next.error, snapshot.error)) return
      snapshot = next
      for (const listener of listeners) listener()
    }
    return {
      getSnapshot: () => snapshot,
      subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      /**
       * 读一次状态。
       * @param {{fresh?: boolean}} [options] fresh 为 true 是重连这类要求拿到新版本的读取：不并入在途的那一次
       *   （它拿到的可能是变化前的状态，也可能失败）。其余读取并入在途的那一次。
       */
      load({ fresh = false } = {}) {
        if (inFlight !== undefined && !fresh) return inFlight
        const mine = ++requested
        const pending = (async () => {
          try {
            const { status, body } = await fetchJson('api/dsh-workbench.organize', { method: 'GET' })
            if (mine !== requested) return
            if (body?.ok === true && organizeStateOk(body.state)) {
              if (JSON.stringify(state) !== JSON.stringify(body.state)) state = body.state
              error = undefined
            } else if (body?.ok === false && body.reason === 'corrupt' && organizeStateOk(body.state)) {
              state = body.state
              error = 'corrupt'
            } else {
              error = { message: typeof body?.message === 'string' && body.message.trim() ? body.message : `HTTP ${status}` }
            }
          } catch (caught) {
            // 网络/断线：保留上一份状态，只换错误。
            if (mine !== requested) return
            error = { message: caught instanceof Error ? caught.message : String(caught) }
          }
          publish()
        })()
        inFlight = pending
        // 重叠的读取里先结束的那一次不清掉后一次的在途标记。
        const settled = () => { if (inFlight === pending) inFlight = undefined }
        pending.then(settled, settled)
        return pending
      },
      apply(op) {
        // 每次写返回完整状态。同一窗口按序发送，避免晚到的旧响应盖住新标签。
        const send = async () => {
          try {
            const { status, body } = await fetchJson('api/dsh-workbench.organize', {
              method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(op),
            })
            if (body?.ok === true && organizeStateOk(body.state)) {
              state = body.state
              error = undefined
              // 写之前发出的读取晚回来，也不能把写入结果盖掉。
              ++requested
              publish()
              return { ok: true }
            }
            return { ok: false, ...(body?.code === undefined ? {} : { code: body.code }), message: body?.message ?? `HTTP ${status}` }
          } catch (caught) {
            return { ok: false, message: caught instanceof Error ? caught.message : String(caught) }
          }
        }
        const next = writing ? writing.then(send, send) : send()
        writing = next
        const done = () => { if (writing === next) writing = undefined }
        next.then(done, done)
        return next
      },
    }
  }

  /**
   * 「当前会话切换已读/未读」这条快捷键的 resolve：沿用官方读状态动作的可用条件；
   * 接下以后按下时再读一次当前会话和官方未读状态（已标着就清掉，没标就标上）。
   * 单独成一个函数：注册处那个对象里同时有 label 和 run 会被 dsh-ui-guard 当成没带图标的菜单项。
   * @param {object} ctx 客户端上下文。
   * @param {object} officialStatus 官方 uiSession.sessionStatus。
   * @returns {(context: object) => {status: string, run?: () => void}} 快捷键的 resolve。
   */
  function organizeUnreadResolve(ctx, officialStatus, t) {
    return context => {
      if (context?.modal != null) return { status: 'pass' }
      if (ctx.layout?.panelInfo?.getSnapshot?.().activePanelId != null) return { status: 'pass' }
      const target = () => {
        const list = ctx.sessions.list.getSnapshot()
        const id = mainViewSessionId(list.byId)
        return id === undefined ? undefined : list.byId?.[id]
      }
      const entry = target()
      if (entry === undefined || entry.blank === true) return { status: 'pass' }
      if (ctx.workspaces?.list?.getSnapshot?.().archivedSessionIds?.includes(entry.id)) return { status: 'pass' }
      const allowed = ctx.remoteAccess?.source?.('session', entry.id, 'sessionStatus/mark')?.getSnapshot?.()
      if (ctx.remoteAccess?.source !== undefined && !allowed) return { status: 'pass' }
      if (officialStatus?.readingReady?.getSnapshot?.() !== true) return { status: 'pass' }
      return { status: 'handled', run: async () => {
        const current = target()
        if (current === undefined || current.id !== entry.id) return
        const response = await fetch('api/dsh-workbench.session-unread.toggle', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          credentials: 'same-origin', body: JSON.stringify({ sessionId: entry.id }),
        }).catch(() => undefined)
        if (!response?.ok) {
          const binding = ctx.sessions.binding(entry.id)
          if (binding) ctx.conversation.input.for(binding.ctx).notify('error', t('organize.error.unread'))
        }
      } }
    }
  }

  // ---------- 界面 ----------

  /** 入口上下文里的 DSH 客户端上下文、词典和数据层，applyOrganize 时记下（各处组件用）。 */
  let organizeCtx
  let organizeT
  let organizeStore
  let organizeStatusStore
  let organizeOfficialStatus

  /** 用模块级数据层订阅一份快照（行首圆点、悬停卡片、页面共用）。 */
  function organizeUseStore() {
    const [snapshot, setSnapshot] = useState(() => organizeStore.getSnapshot())
    useEffect(() => organizeStore.subscribe(() => setSnapshot(organizeStore.getSnapshot())), [])
    return snapshot
  }

  function organizeUseStatusStore() {
    const store = organizeStatusStore
    const [snapshot, setSnapshot] = useState(() => store?.getSnapshot?.() ?? { available: false, sessions: {} })
    useEffect(() => store?.subscribe?.(() => setSnapshot(store.getSnapshot())), [store])
    return snapshot
  }

  function organizeUseOfficialStatus() {
    const source = organizeOfficialStatus
    const [snapshot, setSnapshot] = useState(() => source?.getSnapshot?.() ?? new Map())
    useEffect(() => source?.subscribe?.(() => setSnapshot(source.getSnapshot())), [source])
    return snapshot
  }

  function organizeUseSessionList() {
    const source = organizeCtx?.sessions?.list
    const [snapshot, setSnapshot] = useState(() => source?.getSnapshot?.() ?? { byId: {}, projectionsBySession: {} })
    useEffect(() => source?.subscribe?.(() => setSnapshot(source.getSnapshot())), [source])
    return snapshot
  }

  function organizeUseWorkspaces() {
    const source = organizeCtx?.workspaces?.list
    const [snapshot, setSnapshot] = useState(() => source?.getSnapshot?.() ?? { archivedSessionIds: [] })
    useEffect(() => source?.subscribe?.(() => setSnapshot(source.getSnapshot())), [source])
    return snapshot
  }

  /** 状态里某个标签显示的名字（读不到时回退到默认名字）。 */
  function organizeLabelName(state, labelId) {
    const label = (state?.labels ?? []).find(item => item.id === labelId)
      ?? (Object.hasOwn(ORGANIZE_DEFAULT_NAMES, labelId) ? { id: labelId, name: ORGANIZE_DEFAULT_NAMES[labelId] } : undefined)
    return label === undefined ? labelId : organizeLabelText(organizeT, label)
  }

  /** 8 像素的实心圆点（行首、悬停卡片、菜单图标、页面行里共用）。 */
  function OrganizeDot({ color }) {
    return h('span', { className: 'dwb-og-dot', style: { background: color }, 'aria-hidden': 'true' })
  }

  /**
   * 行首圆点：有标签画标签色点，没有标签不画。
   * DSH 在行上有状态点时自己占这个格子、不渲染本插槽，标签点自动藏起来。
   * @param {{sessionId: string}} props 行首插槽属性。
   * @returns {unknown} React 节点。
   */
  function OrganizeStateDot({ kind }) {
    return h('span', { className: `dwb-og-row-dot dwb-og-row-dot-${kind}`, 'aria-hidden': 'true' })
  }

  function OrganizePanelDot({ kind, labelColor }) {
    if (kind === 'running') return h(ui.StateDot, { state: 'ongoing' })
    if (kind !== undefined) return h(OrganizeStateDot, { kind })
    if (labelColor === null) return null
    return h(OrganizeDot, { color: labelColor })
  }

  function OrganizeRowDot({ sessionId }) {
    const { state } = organizeUseStore()
    const statusSnapshot = organizeUseStatusStore()
    const officialSnapshot = organizeUseOfficialStatus()
    const sessions = organizeUseSessionList()
    const workspaces = organizeUseWorkspaces()
    const labelId = state.assignments[sessionId]
    const official = officialSnapshot?.get?.(sessionId)
    const entry = sessions.byId?.[sessionId]
    const children = sessions.projectionsBySession?.[sessionId]?.values?.subagentCatalog
    const archived = workspaces.archivedSessionIds?.includes(sessionId) === true
    const status = organizeCurrentStatus(statusSnapshot.sessions[sessionId], official, entry, sessions)
    const kind = organizeWorkbenchKind(status, official, entry, children, officialSnapshot, archived, entry?.blank === true, sessions.byId)
    if (kind !== undefined) return h('span', { className: 'dwb-og-state-lead' }, h(OrganizeStateDot, { kind }))
    if (labelId === undefined || archived || entry?.blank === true) return null
    return h('span', { className: 'dwb-og-lead' },
      h(OrganizeDot, { color: ORGANIZE_LABEL_COLORS[labelId] }))
  }

  /** Hidden row marker used to merge workbench state with an official green dot. */
  function OrganizeRowStateMarker({ sessionId }) {
    const statusSnapshot = organizeUseStatusStore()
    const officialSnapshot = organizeUseOfficialStatus()
    const sessions = organizeUseSessionList()
    const workspaces = organizeUseWorkspaces()
    const official = officialSnapshot?.get?.(sessionId)
    const entry = sessions.byId?.[sessionId]
    const children = sessions.projectionsBySession?.[sessionId]?.values?.subagentCatalog
    const archived = workspaces.archivedSessionIds?.includes(sessionId) === true
    const status = organizeCurrentStatus(statusSnapshot.sessions[sessionId], official, entry, sessions)
    const kind = organizeWorkbenchKind(status, official, entry, children, officialSnapshot, archived, entry?.blank === true, sessions.byId)
    if (kind === undefined) return null
    return h('span', { className: 'dwb-og-row-state', 'data-dwb-og-kind': kind, 'aria-hidden': 'true' })
  }

  function organizeWorkbenchOverride(status, officialKind) {
    if (officialKind !== undefined && officialKind !== 'unread') return undefined
    if (status?.interrupted !== undefined) return 'error'
    if (status?.waiting !== undefined || status?.incomplete !== undefined) return 'warning'
    return undefined
  }

  function organizeWorkbenchKind(status, official, entry, children, allOfficial, archived = false, blank = false, sessionById = {}) {
    if (archived || blank) return undefined
    const officialKind = organizeOfficialDotKind(official, entry, children, allOfficial, sessionById)
    return organizeWorkbenchOverride(status, officialKind)
  }

  function organizePanelDotKind(status, official, entry, children, allOfficial, archived = false, blank = false, sessionById = {}) {
    if (archived || blank) return undefined
    const officialKind = organizeOfficialDotKind(official, entry, children, allOfficial, sessionById)
    return organizeWorkbenchOverride(status, officialKind) ?? officialKind
  }

  function organizeOfficialDotKind(official, entry, children, allOfficial, sessionById) {
    if (['approval', 'plan-review', 'question'].includes(official?.pendingInteraction?.kind)) return 'warning'
    const running = organizeRunningFlags(official, entry, children, allOfficial, sessionById)
    if (running.primary || running.child) return 'running'
    if (official?.completionFailed === true && official?.completionUnread === true) return 'error'
    if (official?.completionUnread === true) return 'unread'
    return undefined
  }

  function organizeRunningFlags(official, entry, children, allOfficial, sessionById = {}) {
    const primary = (official?.running ?? entry?.running) === true
    const child = Array.isArray(children) && children.some(item => (allOfficial?.get(item.id)?.running ?? sessionById?.[item.id]?.running ?? item.running) === true)
    return { primary, child }
  }

  /**
   * 悬停卡片里的一两行：有标签写「标签：红色」（带圆点），没有标签不画。
   * @param {{sessionId: string}} props 悬停插槽属性。
   * @returns {unknown} React 节点。
   */
  function OrganizeRowHover({ sessionId }) {
    const { state } = organizeUseStore()
    const statusSnapshot = organizeUseStatusStore()
    const labelId = state.assignments[sessionId]
    const sessions = organizeUseSessionList()
    const official = organizeUseOfficialStatus()
    const status = organizeCurrentStatus(statusSnapshot.sessions[sessionId], official.get(sessionId), sessions.byId?.[sessionId], sessions)
    if (labelId === undefined && status === undefined) return null
    return h(Fragment, null,
      labelId === undefined ? null : h('div', { className: 'dwb-og-hover' },
        h(OrganizeDot, { color: ORGANIZE_LABEL_COLORS[labelId] }),
        h('span', null, organizeT('organize.hover.label', { name: organizeLabelName(state, labelId) }))),
      status === undefined ? null : h(OrganizeStatusBlocks, { status }))
  }

  function organizeInterruptionReason(reason) {
    const code = typeof reason === 'string' ? reason : reason?.code
    if (code === 'manual-stop') return organizeT('organize.interrupted.manualStop')
    if (code === 'parent-cancel') return organizeT('organize.interrupted.parentCancel')
    if (code === 'hook-rejected') return organizeT('organize.interrupted.hookRejected')
    if (code === 'host-exit') return organizeT('organize.interrupted.hostExit')
    if (code === 'error') return organizeT('organize.interrupted.error', { detail: reason?.raw ?? '' })
    return organizeT('organize.interrupted.unknownCancel')
  }

  function organizeWaitingDetail(waiting) {
    if (waiting?.kind === 'proposal') return organizeT('organize.status.proposal', { title: waiting.title ?? '' })
    return waiting?.question
  }

  function OrganizeStatusBlocks({ status }) {
    const blocks = []
    if (status.interrupted) blocks.push({ tone: 'error', name: organizeT('organize.status.interrupted'), detail: organizeInterruptionReason(status.interrupted.reason), extra: status.interrupted.lastStep === undefined ? undefined : organizeT('organize.status.lastStep', { step: status.interrupted.lastStep }) })
    if (status.waiting) blocks.push({ tone: 'warning', name: organizeT('organize.status.decision'), detail: organizeWaitingDetail(status.waiting), extra: status.waiting.options?.join(' · ') })
    if (status.incomplete) {
      const hasProgress = Number.isInteger(status.incomplete.completed) && Number.isInteger(status.incomplete.total)
      blocks.push({
        tone: 'warning', name: organizeT('organize.status.incomplete'),
        ...(hasProgress ? { progress: `${status.incomplete.completed}/${status.incomplete.total}` } : {}),
        detail: status.incomplete.next ?? organizeT('organize.status.incompleteFallback'),
        ...(Number.isInteger(status.incomplete.remaining) && status.incomplete.remaining > 0
          ? { extra: organizeT('organize.status.remaining', { n: String(status.incomplete.remaining) }) } : {}),
      })
    }
    if (blocks.length === 0) return null
    return h('div', { className: 'dwb-og-status-blocks' }, blocks.map((block, index) => h('div', { className: 'dwb-og-status-block', key: `${block.name}-${index}` },
      h('div', { className: 'dwb-og-status-head' }, h('span', { className: `dwb-og-state-dot dwb-og-state-dot-${block.tone}`, 'aria-hidden': 'true' }), h('span', null, block.name), block.progress === undefined ? null : h('span', { className: 'dwb-og-status-progress' }, block.progress)),
      block.detail === undefined ? null : h('div', { className: 'dwb-og-status-detail' }, block.detail),
      block.extra === undefined ? null : h('div', { className: 'dwb-og-status-extra' }, block.extra))))
  }

  /** 侧边栏「会话」面板按钮的图标：组件库的 IconFlatListOutlineRegular（一列会话）。 */
  function OrganizePanelIcon(props) {
    return h(ui.IconFlatListOutlineRegular, props)
  }

  /**
   * 会话行菜单里各标签的图标：标签色的圆点（颜色色板，不是图标库的图形）；当前标签在
   * 点旁加组件库的 IconCheckOutlineRegular（contextMenus 的动作没有「当前项」的字段）。
   * @param {{icon?: {current?: boolean}, color: string}} props 图标元数据和标签色。
   * @returns {unknown} React 节点。
   */
  function OrganizeMenuLabelIcon({ icon, color }) {
    return h('span', { className: 'dwb-og-micon' },
      h(OrganizeDot, { color }),
      icon?.current === true ? h(ui.IconCheckOutlineRegular, { size: 10 }) : null)
  }

  /**
   * 「会话」页。搜索、分组方式、筛选 chip、批量打标签、管理标签；点一行
   * （不点复选框）在主对话区打开这个会话。读取失败只影响标签，会话列表照常显示。
   * @param {object} props `main` 插槽属性（useSessions、useSessionStatus、useWorkspaces 等全局钩子）。
   * @returns {unknown} React 节点。
   */
  function OrganizePage({ useSessions, useSessionStatus, useWorkspaces }) {
    const t = organizeT
    const list = useSessions(value => value)
    const statuses = useSessionStatus(value => value)
    const archivedIds = useWorkspaces(value => value.archivedSessionIds)
    const snapshot = organizeUseStore()
    const statusSnapshot = organizeUseStatusStore()
    const state = snapshot.state
    const [query, setQuery] = useState('')
    const [by, setBy] = useState('date')
    const [filter, setFilter] = useState({ kind: 'all' })
    const [selection, setSelected] = useState(() => new Set())
    const [managing, setManaging] = useState(false)
    const [drafts, setDrafts] = useState(undefined)
    const [nameProblems, setNameProblems] = useState({})
    const [batchFailed, setBatchFailed] = useState(undefined)
    const [batchRetry, setBatchRetry] = useState(undefined)
    const [labelMenuOpen, setLabelMenuOpen] = useState(false)
    const [labelMenuFocus, setLabelMenuFocus] = useState(0)
    const labelButtonRef = useRef(null)
    const labelItemRefs = useRef([])
    const searchRef = useRef(null)
    const rowChecks = useRef(new Map())
    // 批量操作栏移除时浏览器不派发可用的 blur，所以事先记下焦点是否在栏里。
    const batchFocused = useRef(false)
    const batchReturn = useRef(undefined)
    useEffect(() => {
      if (!labelMenuOpen) return
      labelItemRefs.current[labelMenuFocus]?.focus?.()
    }, [labelMenuOpen, labelMenuFocus])
    const extraFilters = React.useSyncExternalStore(organizeFilterSource.subscribe, organizeFilterSource.getSnapshot)
    const attentionFilter = extraFilters.find(item => item.id === 'attention')
    const attentionSnapshot = attentionFilter?.store.getSnapshot()
    const attentionRows = attentionSnapshot?.rows ?? []
    const attentionIds = useMemo(() => new Set(attentionRows.map(row => row.id)), [attentionRows])
    useEffect(() => {
      if (!statusSnapshot.available && filter.kind === 'interrupted') setFilter({ kind: 'all' })
      if (!statusSnapshot.available && attentionFilter === undefined && filter.kind === 'waiting') setFilter({ kind: 'all' })
    }, [statusSnapshot.available, attentionFilter, filter.kind])
    useEffect(() => {
      attentionFilter?.setOrganizerFilter({ active: filter.kind === 'waiting', query })
      return () => attentionFilter?.setOrganizerFilter({ active: false, query: '' })
    }, [attentionFilter, filter.kind, query])
    const rows = useMemo(
      () => organizeRows(listedSessions(list, { archivedIds }), state, statuses, statusSnapshot.sessions, list),
      [list, archivedIds, state, statuses, statusSnapshot.sessions],
    )
    const searchableRows = useMemo(() => organizeVisible(rows, { query }), [rows, query])
    const rowsWithAttention = useMemo(() => organizeAttentionRows(rows, attentionRows, {
      childTitle: attentionFilter?.childTitle ?? 'Subagent request',
      unavailable: !['ready', 'syncing'].includes(attentionSnapshot?.phase),
    }), [rows, attentionRows, attentionFilter, attentionSnapshot?.phase])
    const searched = useMemo(() => organizeVisible(rowsWithAttention, { query }), [rowsWithAttention, query])
    const matchingAttentionIds = useMemo(
      () => new Set(searched.filter(row => attentionIds.has(row.id)).map(row => row.id)),
      [searched, attentionIds],
    )
    const visibleRows = filter.kind === 'waiting' ? searched : searchableRows
    const visible = useMemo(() => organizeVisible(visibleRows, { filter, attentionIds: matchingAttentionIds }), [visibleRows, filter, matchingAttentionIds])
    const selectable = useMemo(() => new Set(visible.filter(entry => !entry.child && !entry.attentionUnavailable).map(entry => entry.id)), [visible])
    const selected = useMemo(() => new Set([...selection].filter(id => selectable.has(id))), [selectable, selection])
    useEffect(() => {
      if (selected.size !== selection.size) {
        setSelected(selected)
        setBatchFailed(undefined)
      }
    }, [selected, selection])
    const counts = useMemo(() => {
      const next = organizeCounts(searchableRows)
      next.waiting = organizeWaitingCount(searched, matchingAttentionIds)
      return next
    }, [searchableRows, searched, matchingAttentionIds])
    const waitingCount = attentionSnapshot?.phase === 'syncing'
      ? t('attention.unknownCount')
      : attentionSnapshot?.phase !== 'ready' && attentionRows.length === 0 && !statusSnapshot.available
        ? '—'
        : counts.waiting
    const groups = useMemo(() => (
      by === 'label' ? groupByLabel(visible, state.labels) : groupByDate(visible, Date.now())
    ), [by, visible, state.labels])
    const orderedIds = groups.flatMap(group => group.entries).map(entry => entry.id).filter(id => selectable.has(id))
    useEffect(() => {
      if (labelMenuOpen && (selected.size === 0 || managing)) closeLabelMenu(false)
      const pending = batchReturn.current
      if (pending === undefined || selected.size > 0) return
      batchReturn.current = undefined
      if (!batchFocused.current) return
      batchFocused.current = false
      const id = orderedIds[Math.min(pending.index, orderedIds.length - 1)]
      ;(rowChecks.current.get(id) ?? searchRef.current)?.focus?.()
    })
    /** 批量操作栏可能随操作消失：记下这些会话中第一条所在的行，消失后焦点移到那一行。 */
    const keepBatchPlace = ids => { batchReturn.current = { index: Math.max(0, orderedIds.findIndex(id => ids.includes(id))) } }
    const openManage = () => {
      setDrafts({})
      setNameProblems({})
      setManaging(true)
    }
    const savingNames = useRef(new WeakMap())
    const [finishing, setFinishing] = useState(false)
    const saveName = async (labelId, draft) => {
      const name = draft.value
      const clear = () => setDrafts(current => current[labelId] === draft ? { ...current, [labelId]: undefined } : current)
      if (draft.base === name.trim()) {
        clear()
        setNameProblems(current => ({ ...current, [labelId]: undefined }))
        return true
      }
      // 和其他标签存着的名字、显示出来的名字都不能相同。
      const shown = state.labels.map(label => ({ id: label.id, name: organizeLabelText(t, label) }))
      const problem = organizeRenameProblem(name, [...state.labels, ...shown], labelId)
      setNameProblems(current => ({ ...current, [labelId]: problem }))
      if (problem !== undefined) return false
      // 输入的是当前语言下的默认名时存默认中文名，换语言后名字照常跟着走。
      const stored = name.trim() === t(`organize.label.${labelId}`) ? ORGANIZE_DEFAULT_NAMES[labelId] : name
      const result = await organizeStore.apply({ op: 'renameLabel', labelId, name: stored, expectedName: draft.stored })
      if (result.ok) clear()
      if (result.code === 'name.changed') {
        setNameProblems(current => ({ ...current, [labelId]: 'organize.page.nameChanged' }))
        await organizeStore.load({ fresh: true })
        return false
      }
      if (result.ok !== true) {
        const key = result.code === 'name.empty' ? 'organize.page.nameEmpty'
          : result.code === 'name.duplicate' ? 'organize.page.nameDup'
            : result.code === 'name.tooLong' ? 'organize.page.nameTooLong' : undefined
        setNameProblems(current => ({ ...current, [labelId]: key ?? { message: organizeFailureText(t, result) } }))
        if (key === undefined) console.warn(`dsh-workbench/organize: 改名失败：${result.code ?? result.message}`)
      }
      return result.ok
    }
    const rename = labelId => {
      const draft = drafts?.[labelId]
      if (!draft) return true
      const pending = savingNames.current.get(draft)
      if (pending) return pending
      const saving = saveName(labelId, draft).finally(() => savingNames.current.delete(draft))
      savingNames.current.set(draft, saving)
      return saving
    }
    const finishManage = async () => {
      setFinishing(true)
      const results = await Promise.all(ORGANIZE_LABEL_IDS.map(rename))
      setFinishing(false)
      if (results.every(Boolean)) setManaging(false)
    }
    const runBatch = async (op) => {
      if (!op.sessionIds.every(id => selectable.has(id))) return
      setBatchFailed(undefined)
      setBatchRetry(undefined)
      keepBatchPlace(op.sessionIds)
      const result = await organizeStore.apply(op)
      if (result.ok !== true) {
        batchReturn.current = undefined
        setBatchFailed(organizeFailureText(t, result))
        setBatchRetry(op)
      }
    }
    const toggle = (id) => {
      if (!selectable.has(id)) return
      batchReturn.current = undefined
      setSelected(current => {
        const next = new Set(current)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
    }
    const openSession = (id) => {
      organizeCtx.uiWorkspace?.openSession(id)
    }
    const openLabelMenu = (focusIndex = 0) => {
      setLabelMenuFocus(focusIndex)
      setLabelMenuOpen(true)
      // 菜单已经打开时两个状态可能都不变，聚焦效果不会重跑。
      labelItemRefs.current[focusIndex]?.focus?.()
    }
    const closeLabelMenu = (restoreFocus) => {
      setLabelMenuOpen(false)
      setLabelMenuFocus(0)
      if (restoreFocus) labelButtonRef.current?.focus?.()
    }
    const row = (entry) => {
      const labelId = entry.labelId
      const unread = entry.unread
      const statusKey = entry.attentionUnconfirmed || entry.attentionUnavailable
        ? undefined
        : sessionStatusKey(entry, statuses.get(entry.id) ?? { pendingInteraction: { kind: entry.attentionKind } })
      const statusTags = []
      if (entry.attentionUnconfirmed || entry.attentionUnavailable) statusTags.push(h('span', { key: 'attention-unknown', className: 'dwb-og-status', 'data-tone': 'pending' }, t('attention.unknown')))
      if (statusKey !== undefined) statusTags.push(h('span', { key: 'official', className: 'dwb-og-status', 'data-tone': statusKey === 'session.status.running' ? 'running' : 'pending' }, t(statusKey)))
      if (entry.runningChild && statusKey !== 'session.status.running') statusTags.push(h('span', { key: 'child-running', className: 'dwb-og-status', 'data-tone': 'running' }, t('session.status.running')))
      if (entry.officialError) statusTags.push(h('span', { key: 'official-error', className: 'dwb-og-status', 'data-tone': 'error' }, t('organize.status.officialError')))
      if (entry.status?.interrupted) statusTags.push(h('span', { key: 'interrupted', className: 'dwb-og-status', 'data-tone': 'error' }, t('organize.status.interrupted')))
      if (entry.status?.waiting) statusTags.push(h('span', { key: 'waiting', className: 'dwb-og-status', 'data-tone': 'pending' }, t('organize.status.decision')))
      if (entry.status?.incomplete) statusTags.push(h('span', { key: 'incomplete', className: 'dwb-og-status', 'data-tone': 'pending' }, t('organize.status.incomplete')))
      if (unread) statusTags.push(h('span', { key: 'unread', className: 'dwb-og-status', 'data-tone': 'unread' }, t('organize.unread')))
      const time = organizeTimeParts(entry.updatedAt, Date.now())
      const timeText = entry.attentionPending
        ? entry.attentionReceivedAt === null ? '—' : new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(entry.attentionReceivedAt)
        : time.kind === 'today' ? `${time.hh}:${time.mm}`
          : time.kind === 'yesterday' ? t('organize.time.yesterday')
            : t('organize.time.date', { month: String(time.month), day: String(time.day) })
      return h('div', {
        key: entry.id, className: 'dwb-og-row',
        onClick: () => { if (!entry.attentionUnavailable) openSession(entry.id) },
      },
      h('input', {
        type: 'checkbox', className: 'dwb-og-check', checked: selected.has(entry.id), disabled: !selectable.has(entry.id),
        'aria-label': entry.displayTitle,
        ref: node => { if (node) rowChecks.current.set(entry.id, node); else rowChecks.current.delete(entry.id) },
        onClick: (event) => { event.stopPropagation() },
        onChange: () => { toggle(entry.id); setBatchFailed(undefined) },
      }),
      h('span', { className: 'dwb-og-rowdot' },
        h(OrganizePanelDot, {
          kind: entry.panelDotKind,
          labelColor: labelId === null ? null : ORGANIZE_LABEL_COLORS[labelId],
        })),
      h('button', {
        type: 'button', className: 'dwb-og-title', disabled: entry.attentionUnavailable || undefined,
        onClick: (event) => { event.stopPropagation(); if (!entry.attentionUnavailable) openSession(entry.id) },
      }, entry.displayTitle),
      h('span', { className: 'dwb-og-ws' }, sessionWorkspaceName(entry.cwd)),
      h('span', { className: 'dwb-og-statuses' }, ...statusTags),
      h('span', { className: 'dwb-og-time' }, timeText))
    }
    const chip = (kind, labelId, labelNode, count, active) => h('button', {
      key: labelId ?? kind, type: 'button', className: 'dwb-og-chip' + (active ? ' on' : ''),
      'aria-pressed': active, onClick: () => { setFilter(kind === 'label' ? { kind, labelId } : { kind }) },
    }, labelNode, h('span', { className: 'dwb-og-chipn' }, String(count)))
    const labelChips = state.labels
      .filter(label => counts[label.id] > 0 || filter.kind === 'label' && filter.labelId === label.id)
      .map(label => chip('label', label.id, h(Fragment, null,
        h(OrganizeDot, { color: ORGANIZE_LABEL_COLORS[label.id] }),
        h('span', null, organizeLabelText(t, label))), counts[label.id], filter.kind === 'label' && filter.labelId === label.id))
    const groupTitle = (key) => key === null ? t('organize.none')
      : by === 'label' ? organizeLabelName(state, key)
      : t(`organize.page.group.${key === 'today' || key === 'yesterday' || key === 'thisWeek' || key === 'earlier' ? key : 'earlier'}`)
    const error = snapshot.error
    return h('div', { className: 'dwb-og-page' },
      h('div', { className: 'dwb-og-bar' },
        h('h4', null, t('organize.panel')),
        h('span', { className: 'dwb-og-grow' }),
        h('div', { className: 'dwb-og-search' },
          h(ui.IconSearchOutlineRegular, { size: 14 }),
          h('input', {
            ref: searchRef, type: 'text', value: query, placeholder: t('organize.page.search'), 'aria-label': t('organize.page.search'),
            onChange: (event) => { setQuery(event.target.value) },
          })),
        h('div', { className: 'dwb-og-seg', role: 'group', 'aria-label': t('organize.page.byDate') },
          h('button', { type: 'button', className: by === 'date' ? 'on' : '', 'aria-pressed': by === 'date', onClick: () => { setBy('date') } }, t('organize.page.byDate')),
          h('button', { type: 'button', className: by === 'label' ? 'on' : '', 'aria-pressed': by === 'label', onClick: () => { setBy('label') } }, t('organize.page.byLabel')))),
      managing ? h('div', { className: 'dwb-og-manage' },
        h('div', { className: 'dwb-og-bar' },
          h('h4', null, t('organize.page.manage')),
          h('span', { className: 'dwb-og-grow' }),
          h(ui.Button, { variant: 'primary', size: 'sm', disabled: finishing, onClick: finishManage }, t('organize.page.manageDone'))),
        h('div', { className: 'dwb-og-manage-rows' }, state.labels.map(label => h('div', { key: label.id, className: 'dwb-og-manage-row' },
          h(OrganizeDot, { color: ORGANIZE_LABEL_COLORS[label.id] }),
          h('input', {
            type: 'text', className: 'dwb-og-manage-input', value: drafts?.[label.id]?.value ?? organizeLabelText(t, label),
            'aria-label': organizeLabelText(t, label),
            onChange: event => {
              const value = event.target.value
              // base 是开始编辑时框里显示的名字，stored 是那时存着的名字（写入时核对别处有没有改过）。
              const latest = { base: organizeLabelText(t, label), stored: label.name }
              setDrafts(current => ({ ...current, [label.id]: { ...(nameProblems[label.id] === 'organize.page.nameChanged' ? latest : current[label.id] ?? latest), value } }))
              setNameProblems(current => ({ ...current, [label.id]: undefined }))
            },
            readOnly: finishing,
            'aria-invalid': nameProblems[label.id] !== undefined || undefined,
            'aria-describedby': nameProblems[label.id] === undefined ? undefined : 'dwb-og-problem-' + label.id,
            onBlur: () => { void rename(label.id) },
            onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); event.target.blur() } },
          }),
          h('span', { className: 'dwb-og-manage-count' }, t('organize.page.manageCount', { n: String(counts[label.id]) })),
          nameProblems[label.id] === undefined ? null
            : h('span', { className: 'dwb-og-manage-problem', id: 'dwb-og-problem-' + label.id, role: 'alert' }, typeof nameProblems[label.id] === 'string'
              ? t(nameProblems[label.id])
              : t('organize.page.writeFailed', nameProblems[label.id]))))),
        h('p', { className: 'dwb-og-hint' }, t('organize.page.manageHint'))) : null,
      !managing ? h('div', { className: 'dwb-og-bar' },
        chip('all', undefined, h('span', null, t('organize.page.chipAll')), counts.all, filter.kind === 'all'),
        ...labelChips,
        chip('unread', undefined, h('span', null, t('organize.unread')), counts.unread, filter.kind === 'unread'),
        statusSnapshot.available || attentionFilter ? chip('waiting', undefined, h('span', null, t('organize.status.waiting')), waitingCount, filter.kind === 'waiting') : null,
        statusSnapshot.available ? chip('interrupted', undefined, h('span', null, t('organize.status.interrupted')), counts.interrupted, filter.kind === 'interrupted') : null,
        chip('none', undefined, h('span', null, t('organize.none')), counts.none, filter.kind === 'none'),
        h('span', { className: 'dwb-og-grow' }),
        h(ui.Button, { variant: 'outline', size: 'sm', onClick: openManage }, t('organize.page.manage'))) : null,
      attentionFilter ? h(Fragment, null,
        h('p', { className: 'dwb-og-hint', role: 'status' }, filter.kind !== 'waiting' ? ''
          : attentionSnapshot?.phase === 'ready' ? t('attention.timeHint') : t(`attention.${attentionSnapshot?.phase ?? 'loading'}`)),
        attentionSnapshot?.phase === 'syncing' && filter.kind === 'waiting'
          ? h('button', { type: 'button', className: 'dwb-og-chip', onClick: () => { window.location.reload() } }, t('attention.reload'))
          : null) : null,
      selected.size > 0 && !managing ? h('div', {
        className: 'dwb-og-batch',
        onFocus: () => { batchFocused.current = true },
        onBlur: (event) => { if (!event.currentTarget.contains(event.relatedTarget)) batchFocused.current = false },
      },
        h('input', {
          type: 'checkbox', className: 'dwb-og-check', checked: selectable.size === selected.size,
          'aria-label': t('organize.selectAll'),
          onChange: (event) => {
            if (event.target.checked) batchReturn.current = undefined
            else keepBatchPlace([...selected])
            setSelected(event.target.checked ? new Set(selectable) : new Set())
          },
        }),
        h('span', null, t('organize.page.selected', { n: String(selected.size) })),
        h('span', { className: 'dwb-og-grow' }),
        h('span', { className: 'dwb-og-batch-labels' },
          h(ui.Button, {
            ref: labelButtonRef, variant: 'outline', size: 'sm', 'aria-haspopup': 'menu', 'aria-expanded': labelMenuOpen,
            // 收起菜单时不让按下鼠标先移走焦点，否则菜单失焦关闭后，随后的点击又把它打开。
            onMouseDown: (event) => { if (labelMenuOpen) event.preventDefault() },
            onClick: () => { if (labelMenuOpen) closeLabelMenu(true); else openLabelMenu(0) },
            onKeyDown: (event) => {
              if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && isPlainKey(event)) {
                event.preventDefault()
                openLabelMenu(event.key === 'ArrowUp' ? Math.max(0, state.labels.length - 1) : 0)
              } else if (event.key === 'Escape' && labelMenuOpen) {
                event.preventDefault()
                closeLabelMenu(true)
              }
            },
          },
            t('organize.page.setLabel'), h(ui.IconChevronDownOutlineRegular, { size: 12 })),
          labelMenuOpen ? h('div', {
            className: 'dwb-og-labelmenu', role: 'menu', 'aria-label': t('organize.page.setLabel'),
            onMouseDown: (event) => { event.preventDefault() },
            onBlur: (event) => {
              if (event.currentTarget.contains(event.relatedTarget)) return
              // 整个窗口失去焦点时焦点元素不变，菜单保持打开。
              if (typeof document !== 'undefined' && document.activeElement === event.target) return
              closeLabelMenu(false)
            },
            onKeyDown: (event) => {
              const count = state.labels.length
              if (count === 0) return
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                closeLabelMenu(true)
              } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') && isPlainKey(event)) {
                event.preventDefault()
                const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1
                  : (labelMenuFocus + (event.key === 'ArrowDown' ? 1 : -1) + count) % count
                setLabelMenuFocus(next)
              }
            },
          },
            state.labels.map((label, itemIndex) => h('button', {
              key: label.id, type: 'button', role: 'menuitem', className: 'dwb-og-labelmenu-item',
              tabIndex: itemIndex === labelMenuFocus ? 0 : -1,
              ref: node => { if (node) labelItemRefs.current[itemIndex] = node; else delete labelItemRefs.current[itemIndex] },
              onClick: () => {
                closeLabelMenu(true)
                void runBatch({ op: 'setLabel', sessionIds: [...selected], labelId: label.id })
              },
            }, h(OrganizeDot, { color: ORGANIZE_LABEL_COLORS[label.id] }), h('span', null, organizeLabelText(t, label))))) : null),
        h(ui.Button, {
          variant: 'outline', size: 'sm',
          onClick: () => { void runBatch({ op: 'setLabel', sessionIds: [...selected], labelId: null }) },
        }, t('organize.page.clearLabel')),
        h(ui.Button, { variant: 'ghost', size: 'sm', onClick: () => { keepBatchPlace([...selected]); setSelected(new Set()) } }, t('organize.page.clearSelection')),
        batchFailed === undefined || !batchRetry?.sessionIds.every(id => selected.has(id)) ? null : h('span', { className: 'dwb-og-batch-fail', role: 'alert' },
          t('organize.page.writeFailed', { message: batchFailed }),
          h(ui.Button, { variant: 'ghost', size: 'sm', onClick: () => { void runBatch(batchRetry) } }, t('organize.page.retry')))) : null,
      error !== undefined ? h('div', { className: 'dwb-og-error', role: 'alert' },
        h(ui.IconWarningOutlineRegular, { size: 14 }),
        h('span', null, error === 'corrupt' ? t('organize.page.corrupt') : t('organize.page.loadFailed', { message: error.message })),
        h(ui.Button, { variant: 'ghost', size: 'sm', onClick: () => { void organizeStore.load() } }, t('organize.page.retry'))) : null,
      !managing && visible.length === 0 ? h('div', { className: 'dwb-og-empty' },
        h('b', null, t('organize.page.empty')),
        h(ui.Button, { variant: 'outline', size: 'sm', onClick: () => { setQuery(''); setFilter({ kind: 'all' }) } }, t('organize.page.clearFilter'))) : null,
      !managing && visible.length > 0 ? h('div', { className: 'dwb-og-groups' }, groups
        .filter(group => group.entries.length > 0)
        .map(group => h('section', { key: String(group.key), className: 'dwb-og-group' },
          h('div', { className: 'dwb-og-gh' }, groupTitle(group.key),
            h('span', { className: 'dwb-og-ghn' }, String(group.entries.length))),
          ...group.entries.map(row)))) : null)
  }

  // ---------- 样式 ----------

  /** 本模块自己的样式（style.js 是共用文件，别的分支同时在改，不往里加）。 */
  const ORGANIZE_CSS = `
  .dwb-og-dot{display:inline-block;width:8px;height:8px;border-radius:50%;flex:0 0 auto}
  .dwb-og-micon{display:inline-flex;align-items:center;gap:1px}
  .dwb-og-lead{display:inline-flex;width:16px;height:20px;align-items:center;justify-content:center}
  .dwb-og-state-lead{display:inline-flex;width:16px;height:20px;align-items:center;justify-content:center}
  .dwb-og-row-state{display:none}
  .dwb-og-hover{display:flex;align-items:center;gap:6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
  .dwb-og-page{display:flex;flex-direction:column;gap:0;height:100%;min-height:0;box-sizing:border-box;padding:16px 20px calc(16px + var(--dsh-frame-leading-clearance, 0px));font-size:13px;color:var(--dsw-alias-label-primary);overflow-y:auto}
  .dwb-og-bar{display:flex;align-items:center;gap:8px;padding:4px 0;flex-wrap:wrap}
  .dwb-og-bar h4{margin:0;font-size:14px;font-weight:500}
  .dwb-og-grow{flex:1 1 auto}
  .dwb-og-search{display:flex;align-items:center;gap:6px;height:28px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-tertiary);min-width:200px}
  .dwb-og-search input{flex:1 1 auto;min-width:0;border:none;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;outline:none}
  .dwb-og-search input::placeholder{color:var(--dsw-alias-label-dimmed)}
  .dwb-og-seg{display:inline-flex;background:var(--dsw-alias-interactive-bg-hover);border-radius:var(--dsw-radius-sm)}
  .dwb-og-seg button{border:none;background:transparent;padding:4px 10px;font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer}
  .dwb-og-seg button.on{background:var(--dsw-alias-bg-layer-1);box-shadow:var(--dsw-elevation-soft);color:var(--dsw-alias-label-primary)}
  .dwb-og-chip{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 9px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer}
  .dwb-og-chip:hover{background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-og-chip.on{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-label-primary)}
  .dwb-og-chipn{color:var(--dsw-alias-label-tertiary)}
  .dwb-og-batch{display:flex;align-items:center;gap:8px;padding:6px 10px;margin:2px 0;border-radius:var(--dsw-radius-lg);border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2)}
  .dwb-og-batch-labels{position:relative;display:inline-flex}
  .dwb-og-labelmenu{position:absolute;top:calc(100% + 4px);left:0;z-index:30;display:grid;gap:2px;min-width:160px;padding:4px;border-radius:var(--dsw-radius-lg);background:var(--dsw-menu-surface-fill);backdrop-filter:var(--dsw-menu-backdrop-filter);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent);border:0}
  .dwb-og-labelmenu-item{display:flex;align-items:center;gap:8px;width:100%;padding:5px 8px;border:none;border-radius:var(--dsw-radius-md);background:transparent;font-size:13px;color:var(--dsw-alias-label-primary);text-align:left;cursor:pointer}
  .dwb-og-labelmenu-item:hover{background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-og-batch-fail{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-state-error-primary)}
  .dwb-og-error{display:flex;align-items:center;gap:8px;padding:8px 12px;border-radius:var(--dsw-radius-lg);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent);color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px}
  .dwb-og-error>span{flex:1 1 auto}
  .dwb-og-empty{display:grid;justify-items:center;gap:6px;padding:36px 12px;color:var(--dsw-alias-label-tertiary);text-align:center}
  .dwb-og-empty>b{font-size:14px;font-weight:500;color:var(--dsw-alias-label-secondary)}
  .dwb-og-groups{display:grid;grid-template-columns:auto auto minmax(0,1.4fr) minmax(0,.8fr) fit-content(32%) auto;gap:14px 8px;padding-top:6px;container:dwb-og-groups/inline-size}
  .dwb-og-group,.dwb-og-row{display:grid;grid-column:1/-1;grid-template-columns:subgrid}
  .dwb-og-gh{grid-column:1/-1;display:flex;align-items:baseline;gap:6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);padding:2px 0 4px}
  .dwb-og-ghn{color:var(--dsw-alias-label-dimmed)}
  .dwb-og-row{align-items:center;gap:8px;padding:6px 8px;border-radius:var(--dsw-radius-md);cursor:pointer}
  .dwb-og-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-og-rowdot{display:inline-flex;width:16px;justify-content:center}
  .dwb-og-check{margin:0;accent-color:var(--dsw-alias-brand-primary)}
  .dwb-og-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary);border:none;background:transparent;padding:0;font:inherit;text-align:left;min-width:0;cursor:pointer}
  .dwb-og-search:focus-within{border-color:var(--dsw-alias-state-business-primary)}
  .dwb-og-chip:focus-visible,.dwb-og-seg button:focus-visible,.dwb-og-title:focus-visible,.dwb-og-labelmenu-item:focus-visible,.dwb-og-manage-input:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
  .dwb-og-ws{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:var(--dsw-alias-label-tertiary)}
  .dwb-og-statuses{display:inline-flex;align-items:center;justify-content:flex-end;gap:6px;min-width:0;flex-wrap:wrap}
  .dwb-og-status{font-size:12px;line-height:16px;padding:1px 6px;border-radius:var(--dsw-radius-xs);border:.5px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
  .dwb-og-status[data-tone=pending]{color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 12%,transparent);border:none}
  .dwb-og-status[data-tone=running]{color:var(--dsw-alias-state-business-primary);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 10%,transparent);border:none}
  .dwb-og-status[data-tone=error]{color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent);border:none}
  .dwb-og-status[data-tone=unread]{color:var(--dsw-alias-state-success-primary);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 10%,transparent);border:none}
  .dwb-og-time{font-size:12px;color:var(--dsw-alias-label-tertiary);justify-self:end;font-variant-numeric:tabular-nums;white-space:nowrap}
  .dwb-og-row-dot{display:inline-block;width:10px;height:10px;border-radius:50%;color:var(--dsw-alias-state-business-primary)}
  .dwb-og-row-dot::after{content:'';display:block;width:6px;height:6px;margin:2px;border-radius:50%;background:currentColor}
  .dwb-og-row-dot-warning{color:var(--dsw-alias-state-warn-primary)}
  .dwb-og-row-dot-error{color:var(--dsw-alias-state-error-primary)}
  .dwb-og-row-dot-unread{color:var(--dsw-alias-state-success-primary)}
  [data-row-key^='session:']:has(.dwb-og-row-state[data-dwb-og-kind=warning]) > [class*='slot'] [data-state='done']{color:var(--dsw-alias-state-warn-primary)!important}
  [data-row-key^='session:']:has(.dwb-og-row-state[data-dwb-og-kind=error]) > [class*='slot'] [data-state='done']{color:var(--dsw-alias-state-error-primary)!important}
  [data-row-key^='session:']:has(.dwb-og-row-state[data-dwb-og-kind]) [data-session-schedule-mark]{display:none!important}
  .dwb-og-status-blocks{display:grid;gap:8px;margin-top:8px;padding-bottom:8px;border-bottom:.5px solid rgba(255,255,255,.12)}
  .dwb-og-status-block{display:grid;grid-template-columns:10px minmax(0,1fr) auto;column-gap:8px;row-gap:2px;align-items:center;font-size:12px;line-height:20px;color:rgb(255,255,255)}
  .dwb-og-status-head{display:contents}
  .dwb-og-state-dot{width:6px;height:6px;margin-inline-start:2px;border-radius:50%}
  .dwb-og-state-dot-warning{background:var(--dsw-alias-state-warn-primary)}
  .dwb-og-state-dot-error{background:var(--dsw-alias-state-error-primary)}
  .dwb-og-status-progress,.dwb-og-status-extra{color:rgb(173,178,184)}
  .dwb-og-status-detail{grid-column:2 / -1;color:rgb(207,211,214);font-size:12px;line-height:16px;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;white-space:normal;overflow-wrap:anywhere}
  .dwb-og-status-extra{grid-column:2 / -1;font-size:12px;line-height:16px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .dwb-og-manage{display:grid;gap:10px;padding:12px;border-radius:var(--dsw-radius-lg);border:.5px solid var(--dsw-alias-border-l3);margin-top:4px}
  .dwb-og-manage-rows{display:grid;gap:8px}
  .dwb-og-manage-row{display:grid;grid-template-columns:auto minmax(200px,320px) auto 1fr;align-items:center;gap:10px}
  .dwb-og-manage-input{height:28px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;outline:none}
  .dwb-og-manage-input:focus{border-color:var(--dsw-alias-state-business-primary)}
  .dwb-og-manage-count{font-size:12px;color:var(--dsw-alias-label-tertiary)}
  .dwb-og-manage-problem{font-size:12px;color:var(--dsw-alias-state-error-primary)}
  .dwb-og-hint{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
  /* 分段轨道不再用 overflow 裁切（否则选中滑块的阴影被裁掉）：首尾按钮贴边的那两角自己跟上轨道的圆角 */
  .dwb-og-seg button:first-child{border-top-left-radius:var(--dsw-radius-sm);border-bottom-left-radius:var(--dsw-radius-sm)}
  .dwb-og-seg button:last-child{border-top-right-radius:var(--dsw-radius-sm);border-bottom-right-radius:var(--dsw-radius-sm)}
  @container dwb-og-groups (max-width:400px){
    .dwb-og-group{display:block}
    .dwb-og-row{grid-template-columns:auto auto minmax(0,1fr) auto;align-items:start}
    .dwb-og-title{grid-column:3;grid-row:1;min-width:0}
    .dwb-og-ws{grid-column:3;grid-row:2;min-width:0}
    .dwb-og-statuses{grid-column:3 / -1;grid-row:3;justify-self:start;justify-content:flex-start}
    .dwb-og-time{grid-column:4;grid-row:1;justify-self:end}
  }
  `

  /** 窗口重新获得焦点时重读一次数据（另一个窗口可能改了）；返回移除函数。 */
  function mountOrganizeFocusReload(reload) {
    return mountWindowFocusReload(reload)
  }

  /**
   * 挂载本功能的界面（插件页里这一行开着时调用）：会话行菜单、行首圆点、悬停卡片、
   * 侧边栏「会话」页和官方阅读状态快捷键；返回撤销函数，这一行关掉时撤掉全部。
   * @param {{ctx: object, store: object, t: Function}} app 入口上下文。
   * @returns {() => void} 撤销函数。
   */
  function applyOrganize(app) {
    const { ctx } = app
    organizeCtx = ctx
    organizeT = app.t
    const store = createOrganizeStore()
    organizeStore = store
    const statusStore = createOrganizeStatusStore()
    organizeStatusStore = statusStore
    const officialStatus = ctx.uiSession?.sessionStatus
    organizeOfficialStatus = officialStatus
    // 窗口回到前台时并入在途的读取；连接重置要求拿到新版本，在途的那一次可能是断线前的。
    const reload = () => { void store.load(); void statusStore.load() }
    const refetch = () => { void store.load({ fresh: true }); void statusStore.load({ fresh: true }) }
    const disposers = [mountModuleStyle('dsh-workbench-organize', ORGANIZE_CSS)]
    const keep = (dispose) => { disposers.push(dispose) }
    keep(ctx.effect(() => ctx.contextMenus.register({
      id: 'dsh-workbench.organize',
      target: 'session',
      // 排在官方「分叉」（300）后面、「复制 Session ID」（450）前面；标签或语言变了重算。
      order: 320,
      observe: () => [store, ctx.locale],
      resolve: ({ sessionId }) => organizeMenuActions(
        store.getSnapshot().state, organizeT, sessionId,
        async op => {
          const result = await store.apply(op)
          if (!result.ok) throw new Error(organizeFailureText(app.t, result))
        },
      ),
    }), '@miint-sunny/dsh-workbench/organize: session menu'))
    keep(ctx.effect(() => ctx.slots.inject('contextMenu.icon', function* () {
      for (const id of ORGANIZE_LABEL_IDS) {
        yield ctx.slots.register(
          { name: 'contextMenu.icon', key: `dsh-workbench.label.${id}` },
          (props) => h(OrganizeMenuLabelIcon, { ...props, color: ORGANIZE_LABEL_COLORS[id] }))
      }
      // 图标组件在渲染时才取（ui 是拼进 bundle 后才有的全局，测试环境没有）。
      yield ctx.slots.register(
        { name: 'contextMenu.icon', key: 'dsh-workbench.organize.labels' },
        (props) => h(ui.IconChecklistOutlineRegular, props))
      yield ctx.slots.register(
        { name: 'contextMenu.icon', key: 'dsh-workbench.organize.clear' },
        (props) => h(ui.IconCloseOutlineRegular, props))
    }), '@miint-sunny/dsh-workbench/organize: menu icons'))
    keep(ctx.effect(() => ctx.slots.inject('sidebar.session.row.leading', () => ctx.slots.register(
      { name: 'sidebar.session.row.leading', id: 'dsh-workbench-organize', order: 50, locale: PACKAGE_NAME },
      OrganizeRowDot)), '@miint-sunny/dsh-workbench/organize: row dot'))
    keep(ctx.effect(() => ctx.slots.inject('sidebar.session.row.hover', () => ctx.slots.register(
      { name: 'sidebar.session.row.hover', id: 'dsh-workbench-organize', order: 50, locale: PACKAGE_NAME },
      OrganizeRowHover)), '@miint-sunny/dsh-workbench/organize: row hover'))
    keep(ctx.effect(() => ctx.slots.inject('sidebar.workspaces.session.row.action', () => ctx.slots.register(
      { name: 'sidebar.workspaces.session.row.action', id: 'dsh-workbench-organize-status', order: 50, locale: PACKAGE_NAME },
      OrganizeRowStateMarker)), '@miint-sunny/dsh-workbench/organize: row state marker'))
    keep(ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
      { name: 'sidebar.panellist', id: ORGANIZE_PANEL_ID, order: 20, locale: PACKAGE_NAME, label: () => organizeT('organize.panel') },
      OrganizePanelIcon)), '@miint-sunny/dsh-workbench/organize: panel button'))
    keep(ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register(
      { name: 'main', key: ORGANIZE_PANEL_ID, locale: PACKAGE_NAME },
      OrganizePage)), '@miint-sunny/dsh-workbench/organize: sessions page'))
    keep(ctx.effect(() => ctx.on('connection/reset', refetch), '@miint-sunny/dsh-workbench/organize: refetch on reconnect'))
    // 官方快照不可变。只比较影响补读的字段，避免每条通知都给整张表排序、序列化。
    const facts = () => ({
      list: ctx.sessions.list.getSnapshot(),
      statuses: officialStatus?.getSnapshot() ?? new Map(),
      archived: ctx.workspaces?.list?.getSnapshot?.().archivedSessionIds ?? [],
    })
    const running = (snapshot, id) => snapshot.list.byId?.[id]?.running || snapshot.statuses.get(id)?.running
    const cardsOf = (list, id) => list.projectionsBySession?.[id]?.values?.workbenchSessionCards?.cards
    const changed = (before, after) => {
      if (before.archived !== after.archived && (before.archived.length !== after.archived.length
        || after.archived.some((id, i) => id !== before.archived[i]))) return true
      if (before.list !== after.list) {
        const old = before.list.byId ?? {}, rows = after.list.byId ?? {}
        if (Object.keys(old).length !== Object.keys(rows).length) return true
        for (const id in rows) {
          if (!old[id] || old[id].blank !== rows[id].blank || (running(before, id) && !running(after, id))) return true
          const left = cardsOf(before.list, id), right = cardsOf(after.list, id)
          if (left !== right && (left?.length !== right?.length || left?.some((card, i) =>
            card.id !== right[i].id || card.state !== right[i].state))) return true
        }
      }
      if (before.statuses !== after.statuses) {
        if (before.statuses.size !== after.statuses.size) return true
        for (const [id, status] of after.statuses) {
          const old = before.statuses.get(id)
          if (!old || old.pendingInteraction?.kind !== status.pendingInteraction?.kind || old.completionFailed !== status.completionFailed
            || (running(before, id) && !running(after, id))) return true
        }
      }
      return false
    }
    let previous = facts()
    const scheduleStatusRefresh = () => {
      const current = facts()
      if (changed(previous, current)) statusStore.scheduleRefresh()
      previous = current
    }
    // 读取完成时也核对一次，覆盖快照已变、订阅通知尚未送达的情况。
    keep(statusStore.subscribe(scheduleStatusRefresh))
    keep(ctx.effect(() => ctx.sessions.list.subscribe(scheduleStatusRefresh), '@miint-sunny/dsh-workbench/organize: refresh status after session changes'))
    if (officialStatus !== undefined) {
      keep(ctx.effect(() => officialStatus.subscribe(scheduleStatusRefresh), '@miint-sunny/dsh-workbench/organize: refresh status after official changes'))
    }
    // 当前会话切换已读/未读（⌥⌘U），动作只调用官方读状态服务。
    keep(ctx.effect(() => ctx.shortcuts.register({
      id: 'dsh-workbench.session.unread',
      label: () => organizeT('organize.shortcut.unread'),
      aliases: [],
      // 官方注册时把全部平台的默认键都查一遍，查不过就抛错，所以只声明桌面端的这两个。
      defaults: {
        'desktop:macos': { code: 'KeyU', modifiers: ['primary', 'alt'] },
        'desktop:windows': { code: 'KeyU', modifiers: ['primary', 'alt'] },
      },
      regions: ['page', 'editable'], modals: [],
      resolve: organizeUnreadResolve(ctx, officialStatus, app.t),
    }), '@miint-sunny/dsh-workbench/organize: shortcut'))
    keep(mountOrganizeFocusReload(reload))
    reload()
    return () => {
      statusStore.cancelRefresh()
      for (const dispose of disposers.splice(0).reverse()) dispose()
      organizeStore = undefined
      organizeStatusStore = undefined
      organizeOfficialStatus = undefined
      organizeCtx = undefined
      organizeT = undefined
    }
  }

  defineFeature('organize', { inject: ORGANIZE_INJECT, zh: ORGANIZE_ZH, en: ORGANIZE_EN, mount: applyOrganize })

  // ---- src/client/checkpoints.js ----
  /**
   * 回到某条消息之前（dsh-workbench/checkpoints 的网页部分）。
   * 宿主端（lib/checkpoints*.js）在每个顶层轮次开始前存工作区检查点；这里只走它的路由
   * （/api/dsh-workbench.checkpoints.*）。
   *
   * 两个入口共用一个弹窗：回答下方的图标排（conversation.chat.assistant-actions，order 30，
   * 排在「重新生成」「编辑消息」的 20 后面）多一个时钟图标；没有最终回答的已结束轮次
   * （被停止、出错）图标排不出现，在轮次末尾（conversation.chat.turnTail）补一个小按钮。
   * DSH 只在轮次有最终回答而且带 messageId 时渲染图标排（ui-chat 的 TurnTailNodeView），
   * 小按钮按这个条件的补集出现，所以每个已结束的轮次正好有一个入口。
   *
   * 只恢复文件、只分叉会话，确认两者目录一致且轮内未切换时还可一起做。分叉点和「重新生成」
   * 一样取 turn.start.seq - 1，分叉后用 rerun.js 的 clearInheritedQueue 清掉继承来的排队
   * 消息，不重发，输入框留空。两样都做时先恢复，恢复成功才分叉。弹窗的状态机是纯函数
   * reduceDialog，要显示什么由纯函数 checkpointsDialogView 算，组件只按结果渲染。
   *
   * 每个功能行一个模块，由 scripts/build-client.mjs 按顺序拼进 lib/client.js：模块之间共用
   * 同一个作用域，所以本模块的顶层名字都带 Checkpoints/CHECKPOINTS 标记（test/client-bundle.test.mjs
   * 查这一条）。拼接时下面的 import 行被去掉，用的是同一个作用域里 rerun.js 的同名导出。
   * 图标和用语的规矩见 dsh-ui-guard 的 README。
   */

  /** 本功能要的 DSH 服务（并进 main.js 的 INJECT，去重；0.2.2-rc.1 的 app.asar 里核实过）。 */
  const CHECKPOINTS_INJECT = ['sessions', 'uiWorkspace', 'uiSession', 'remote.agentPresets']

  /** 本功能的中文界面文字；键以 `checkpoints.` 开头。 */
  const CHECKPOINTS_ZH = {
    'checkpoints.action': '回到这一轮开始前',
    'checkpoints.reason.running': '会话进行中，结束后才能回到这一轮开始前',
    'checkpoints.reason.noCheckpoint': '这一轮没有检查点',
    'checkpoints.configChanged': '此设置已在其他位置修改，请重新打开设置并核对。',
    'checkpoints.reason.expired': '这一轮的检查点已失效：仓库中的对应内容已被清理',
    'checkpoints.reason.full': '当前会话的检查点已达上限，新的轮次不再保存检查点',
    'checkpoints.reason.gitUnavailable': '未找到 Git，无法恢复此检查点中的文件',
    'checkpoints.reason.previewChanged': '文件已变化，请重新预览',
    'checkpoints.reason.busy': '正在处理另一个检查点，请稍后重试',
    'checkpoints.reason.undoStale': '无法核对此次恢复的撤销记录，不能撤销',
    'checkpoints.reason.disconnected': '和 DSH 的连接已断开',
    'checkpoints.reason.loading': '正在读取检查点…',
    'checkpoints.reason.noUndo': '没有可撤销的恢复',
    'checkpoints.reason.unavailable': '检查点暂不可用：{reason}',
    'checkpoints.reason.coverageInterrupted': '保存方式切换后，部分轮次缺少文件工具的改动记录。请从切换后的检查点恢复。',
    'checkpoints.reason.journalIncomplete': '检查点记录不完整，无法恢复这一轮的文件。请选择记录完整的轮次。',
    'checkpoints.reason.rootUnverified': '无法确认保存检查点时的工作目录，不能恢复文件',
    'checkpoints.reason.contentFilter': '仓库使用内容过滤器，无法从此检查点恢复文件。',
    'checkpoints.reason.forkOnly': '缺少可靠的目录记录，不能恢复文件。可以只分叉会话，文件保持不变。',
    'checkpoints.reason.forkDirectory': '无法在同一目录恢复文件并分叉会话，请重新预览后分别操作',
    'checkpoints.reason.currentUnverified': '无法确认当前工作目录，请重新打开会话后重试',
    'checkpoints.reason.directoryMismatch': '请先切回工作目录 {cwd}，再重试',
    'checkpoints.reason.directoryMissing': '无法访问原工作目录 {cwd}，请检查目录是否已移走或被替换',
    'checkpoints.reason.notInRepo': '工作目录 {cwd} 已不在 Git 仓库中',
    'checkpoints.reason.badRequest': '请求无效',
    'checkpoints.reason.badRequestDetail': '请求无效：{detail}',
    'checkpoints.subtitle': '第 {turn} 轮 · {question}',
    'checkpoints.subtitleTurn': '第 {turn} 轮',
    'checkpoints.option.files': '只恢复文件',
    'checkpoints.option.filesHint': '将工作区文件恢复到这一轮开始前的状态；对话不变。',
    'checkpoints.option.filesAt': '在 {cwd} 恢复文件，对话不变。',
    'checkpoints.option.repoAt': '恢复整个仓库 {cwd} 中的文件，对话不变。',
    'checkpoints.option.fork': '只分叉会话',
    'checkpoints.option.forkHint': '从此消息之前分叉，文件不变。新会话的工作目录尚未确认。',
    'checkpoints.option.forkAt': '从此消息之前分叉，新会话的工作目录为 {cwd}。文件不变。',
    'checkpoints.option.both': '恢复文件并分叉会话',
    'checkpoints.option.bothHint': '恢复文件，并在新会话中从这一轮之前继续。',
    'checkpoints.option.noFork': '当前会话不支持分叉',
    'checkpoints.button.files': '恢复文件',
    'checkpoints.button.fork': '分叉会话',
    'checkpoints.button.both': '恢复文件并分叉会话',
    'checkpoints.button.cancel': '取消',
    'checkpoints.button.retry': '重试',
    'checkpoints.button.undo': '撤销',
    'checkpoints.button.done': '完成',
    'checkpoints.close': '关闭',
    'checkpoints.working.restore': '正在恢复文件…',
    'checkpoints.working.fork': '正在分叉…',
    'checkpoints.working.undo': '正在撤销…',
    'checkpoints.loading': '正在计算将变更的文件…',
    'checkpoints.files.title': '共 {n} 个文件',
    'checkpoints.files.deletions': '将删除 {n} 个文件',
    'checkpoints.files.previous': '上一页',
    'checkpoints.files.next': '下一页',
    'checkpoints.files.page': '第 {page} 页，共 {pages} 页',
    'checkpoints.files.incomplete': '文件清单不完整，无法恢复。请重新加载插件后重试。',
    'checkpoints.tag.restore': '恢复',
    'checkpoints.tag.rename': '恢复原名和内容（现名为“{from}”）',
    'checkpoints.files.none': '本次恢复不会改动文件',
    'checkpoints.files.noneRecorded': '已记录的文件中没有需要恢复的改动',
    'checkpoints.tag.delete': '删除',
    'checkpoints.tag.binary': '恢复二进制文件',
    'checkpoints.tag.submodule': '子模块，不恢复',
    'checkpoints.tag.ignoredInside': '目录中有被忽略的文件，已跳过',
    'checkpoints.tag.ignoredNow': '已被 Git 忽略，不覆盖',
    'checkpoints.tag.ignoredBefore': '保存检查点时已被 Git 忽略，保留当前文件',
    'checkpoints.tag.unverifiedBytes': '无法核对原始编码和换行，跳过此文件',
    'checkpoints.tag.oversized': '无法恢复：文件超过 {mb} MB',
    'checkpoints.tag.oversizedNoLimit': '无法恢复：文件超过大小上限',
    'checkpoints.tag.unsafePath': '无法恢复：路径经过符号链接，或无法安全定位',
    'checkpoints.tag.changedAfter': '无法恢复：保存的文件副本缺失或损坏',
    'checkpoints.tag.skip': '不恢复',
    'checkpoints.issue.sparse': '此文件不在稀疏检出范围内，已跳过。',
    'checkpoints.issue.sparseBefore': '保存检查点时，Git 按 skip-worktree 标记跳过了此文件，未读取磁盘内容。',
    'checkpoints.issue.undoIgnored': 'Git 已忽略此文件。取消忽略后重试。',
    'checkpoints.issue.undoSparse': '请将文件纳入稀疏检出范围或取消 skip-worktree 标记后重试。',
    'checkpoints.issue.pathBlocked': '目标路径受阻，已跳过相关文件。请检查占用该路径的文件或目录。',
    'checkpoints.issue.unconfirmed': '旧记录无法确认此文件由文件工具新建，已保留。',
    'checkpoints.issue.missingOriginal': '缺少改动前的文件备份，已跳过。',
    'checkpoints.issue.pendingWrite': '无法核实文件工具是否已写入或删除此文件，已保留现状。',
    'checkpoints.issue.missingTurn': '此目录缺少中间轮次的检查点，无法核实原件，已保留现状。',
    'checkpoints.issue.nameUnverified': '无法核实磁盘上的文件名，已保留当前文件。',
    'checkpoints.issue.predates': '此文件在保存检查点前已存在，已保留。',
    'checkpoints.issue.ignoreUnverified': '无法核实保存检查点时的 Git 忽略规则，已保留此文件。',
    'checkpoints.issue.nestedRepo': '此文件属于另一个 Git 仓库或工作树，已跳过。',
    'checkpoints.issue.notAttempted': '操作已中断，此项尚未执行。',
    'checkpoints.issue.record': '{path} 已写入，但未能保存记录。{reason}',
    'checkpoints.issue.checkDisk': '请检查磁盘状态后重试。',
    'checkpoints.issue.space': '磁盘空间不足。请腾出空间后重试。',
    'checkpoints.issue.permission': '没有写入权限。请检查文件和所在目录的权限后重试。',
    'checkpoints.issue.busy': '文件被占用。请关闭正在使用它的程序后重试。',
    'checkpoints.issue.write': '写入失败。请检查文件和磁盘状态后重试。',
    'checkpoints.issue.preview': '文件在预览后有改动，已保留。请重新预览。',
    'checkpoints.issue.restore': '文件在恢复后有改动，已保留当前内容。',
    'checkpoints.undoTag.submodule': '子模块，不撤销',
    'checkpoints.undoTag.oversized': '无法撤销：文件超过 {mb} MB',
    'checkpoints.undoTag.oversizedNoLimit': '无法撤销：文件超过大小上限',
    'checkpoints.undoTag.unsafePath': '无法撤销：路径经过符号链接，或无法安全定位',
    'checkpoints.undoTag.skip': '不撤销',
    'checkpoints.note.scope': '范围为整个仓库 {repo}（当前会话目录位于 {dir}）。被 .gitignore 忽略的文件不受影响。',
    'checkpoints.note.scopeRepo': '范围为整个仓库 {repo}。被 .gitignore 忽略的文件不受影响。',
    'checkpoints.note.ignored': '被 .gitignore 忽略的文件不受影响。',
    'checkpoints.note.directory': '本轮切换过工作目录。此次使用在 {cwd} 保存的检查点。',
    'checkpoints.note.nongit': '此检查点仅记录文件工具修改的文件，不记录命令行所做的修改。',
    'checkpoints.note.uncovered': '以下文件夹中，检查点范围以外的改动不会恢复：{folders}',
    'checkpoints.note.gitignoreChanged': '检查点创建后仓库的 .gitignore 已修改，原先被忽略的文件将保留。',
    'checkpoints.note.lfsOrFilters': '仓库使用了改写文件内容的过滤器（如 Git LFS），恢复后的内容可能与检查点时不完全一致。',
    'checkpoints.footer': '恢复前将当前状态保存为检查点',
    'checkpoints.undoLine.today': '已于 {time} 恢复文件，',
    'checkpoints.undoLine.yesterday': '已于昨天 {time} 恢复文件，',
    'checkpoints.undoLine.date': '已于 {month} 月 {day} 日 {time} 恢复文件，',
    'checkpoints.result.restored': '已恢复 {n} 个文件。',
    'checkpoints.result.partial': '已恢复 {n} 个文件，{skipped} 项未恢复。',
    'checkpoints.result.undoHint': '已保存恢复前的状态。只能撤销最近一次恢复。保存新检查点后无法撤销，恢复后又有改动的文件将跳过。',
    'checkpoints.result.afterIncomplete': '恢复后的状态未能完整记录。只能撤销可核对的改动。',
    'checkpoints.result.skippedTitle': '未恢复的文件',
    'checkpoints.result.undone': '已撤销',
    'checkpoints.result.notUndoneTitle': '没有撤销的',
    'checkpoints.error.restore': '未恢复：{reason}。',
    'checkpoints.error.undo': '未撤销：{reason}。',
    'checkpoints.error.undoPartial': '已撤销 {n} 项，另有 {skipped} 项保留。',
    'checkpoints.error.undoBlocked': '未撤销，保留了 {skipped} 项。',
    'checkpoints.error.fork': '分叉失败：{reason}。',
    'checkpoints.error.preview': '无法计算将变更的文件：{reason}',
    'checkpoints.error.restoreInterrupted': '恢复中途失败：{detail}。',
    'checkpoints.error.restoreInterruptedModified': '恢复中途失败：{detail}。已修改：{paths}。',
    'checkpoints.error.undoInterrupted': '撤销中途失败：{detail}。',
    'checkpoints.error.undoInterruptedModified': '撤销中途失败：{detail}。已修改：{paths}。',
    'checkpoints.error.restoreInterruptedUnknown': '恢复中途失败：{detail}。部分文件可能已修改。',
    'checkpoints.error.undoInterruptedUnknown': '撤销中途失败：{detail}。部分文件可能已修改。',
    'checkpoints.error.undoPointUnsaved': '撤销状态无法保存：{detail}。再次撤销可能会被拒绝。',
    'checkpoints.error.untouched': '文件未发生变化',
    'checkpoints.cause.diskFull': '磁盘空间不足',
    'checkpoints.cause.permission': '没有读写权限（{target}）',
    'checkpoints.cause.fileBusy': '文件被占用（{target}）',
    'checkpoints.cause.system': '文件系统错误（{code}），详情见 DSH 日志',
    'checkpoints.cause.fileChanged': '文件已变化',
    'checkpoints.cause.fileSizeChanged': '读取期间文件大小发生变化（{target}）',
    'checkpoints.cause.backupIncomplete': '文件备份不完整',
    'checkpoints.cause.backupMissing': '文件副本缺失或损坏',
    'checkpoints.cause.nestedRepo': '路径属于另一个 Git 仓库',
    'checkpoints.cause.snapshotIncomplete': '无法确认快照完整，请检查工作区文件和目录的读取权限',
    'checkpoints.cause.gitIndex': '无法核对完整的 Git 索引',
    'checkpoints.cause.gitObject': 'Git 对象无效或与记录不符',
    'checkpoints.cause.gitFailed': '{command} 执行失败，详情见 DSH 日志',
    'checkpoints.cause.gitTimeout': '{command} 执行超时',
    'checkpoints.cause.configInvalid': '设置项“{field}”的值无效',
    'checkpoints.cause.unknown': '发生内部错误，详情见 DSH 日志',
    'checkpoints.listSeparator': '、',
    'checkpoints.notice.forked': '已从第 {turn} 轮之前分叉，原会话保留。',
    'checkpoints.notice.restoredForked': '已恢复 {n} 个文件，并从第 {turn} 轮之前分叉，原会话保留。',
    'checkpoints.notice.partialForked': '已恢复 {n} 个文件（{skipped} 项未恢复），并从第 {turn} 轮之前分叉，原会话保留。',
    'checkpoints.notice.missingOriginal': '因缺少改动前的备份，已跳过“{paths}”。',
    'checkpoints.notice.pendingWrite': '无法核实文件工具是否已写入或删除“{paths}”，已保留现状。',
    'checkpoints.notice.missingTurn': '此目录缺少中间轮次的检查点，无法核实“{paths}”的原件，已保留现状。',
    'checkpoints.notice.afterIncomplete': '{notice} 恢复后的状态未能完整记录。只能撤销可核对的改动。',
    'checkpoints.notice.queueTimeout': '已从第 {turn} 轮之前分叉。排队消息加载超时，请在发送前核对新会话的队列。',
    'checkpoints.notice.queueFailed': '已从第 {turn} 轮之前分叉。移除原消息失败（{reason}），请在发送前核对新会话的队列。',
    'checkpoints.notice.queueUnknown': '已从第 {turn} 轮之前分叉。无法确认排队消息的状态（{reason}），请在发送前核对新会话的队列。',
    'checkpoints.page.summary': '配置检查点的保留时长、存储上限和排除的会话。',
    'checkpoints.page.keepDays': '保留天数',
    'checkpoints.page.keepDaysHint': '会话的全部检查点和存储目录均超过保留天数未更新，或会话连续归档满此天数后，清理该会话的检查点。会话本身保留。',
    'checkpoints.page.maxStoreMB': '每个会话的检查点占用上限（MB）',
    'checkpoints.page.maxStoreMBHint': '达到上限后，新的轮次不再保存检查点。',
    'checkpoints.page.maxFileMB': '每个文件的检查点保存上限（MB）',
    'checkpoints.page.maxFileMBHint': '仅用于按文件保存的检查点（不在 Git 仓库中、仓库使用内容过滤器或未找到 Git）：超出上限的文件不保存内容，恢复时跳过。',
    'checkpoints.page.presets': '不为这些预设的会话保存检查点',
    'checkpoints.page.positiveInteger': '请输入大于 0 的整数',
    'checkpoints.form.unavailable': '检查点设置暂不可用',
    'checkpoints.configUnreadable': '无法读取检查点设置，已暂停按保留天数清理。请检查 checkpoints.json 的读取权限后重试。',
    'checkpoints.configMalformed': '检查点设置无效，已暂停按保留天数清理。请修复 checkpoints.json 后重试。',
  }

  /** 本功能的英文界面文字，键和 CHECKPOINTS_ZH 一一对应。 */
  const CHECKPOINTS_EN = {
    'checkpoints.action': 'Back to before this turn',
    'checkpoints.reason.running': 'The session is running. You can go back to before this turn after it finishes',
    'checkpoints.reason.noCheckpoint': 'This turn has no checkpoint',
    'checkpoints.configChanged': 'This setting changed elsewhere. Reopen settings and review the change.',
    'checkpoints.reason.expired': "This turn's checkpoint has expired: its contents were removed from the repository",
    'checkpoints.reason.full': "This session's checkpoints have reached the limit; new turns are not saved",
    'checkpoints.reason.gitUnavailable': 'Git was not found; files in this checkpoint cannot be restored',
    'checkpoints.reason.previewChanged': 'Files changed. Preview the changes again',
    'checkpoints.reason.busy': 'Another checkpoint is being processed. Try again later',
    'checkpoints.reason.undoStale': 'The undo record for this restore could not be verified',
    'checkpoints.reason.disconnected': 'The connection to DSH is down',
    'checkpoints.reason.loading': 'Reading checkpoints…',
    'checkpoints.reason.noUndo': 'There is no restore to undo',
    'checkpoints.reason.unavailable': 'Checkpoints are unavailable: {reason}',
    'checkpoints.reason.coverageInterrupted': 'File tool records are incomplete after a change in backup method. Choose a checkpoint after the change.',
    'checkpoints.reason.journalIncomplete': 'The checkpoint log is incomplete. Choose a turn with a complete record to restore files.',
    'checkpoints.reason.rootUnverified': 'Files cannot be restored because the checkpoint directory cannot be verified',
    'checkpoints.reason.contentFilter': 'Files cannot be restored from this checkpoint while the repository uses content filters.',
    'checkpoints.reason.forkOnly': 'The directory history is incomplete. Files cannot be restored. You can fork the session without changing files.',
    'checkpoints.reason.forkDirectory': 'Cannot restore files and fork the session in the same directory. Preview again and use the separate actions',
    'checkpoints.reason.currentUnverified': 'Cannot verify the current working directory. Reopen the session and try again',
    'checkpoints.reason.directoryMismatch': 'Switch back to the working directory {cwd} and try again',
    'checkpoints.reason.directoryMissing': 'Cannot access the original working directory {cwd}. Check whether it was moved or replaced',
    'checkpoints.reason.notInRepo': 'The working directory {cwd} is no longer in a Git repository',
    'checkpoints.reason.badRequest': 'The request is invalid',
    'checkpoints.reason.badRequestDetail': 'The request is invalid: {detail}',
    'checkpoints.subtitle': 'Turn {turn} · {question}',
    'checkpoints.subtitleTurn': 'Turn {turn}',
    'checkpoints.option.files': 'Restore files only',
    'checkpoints.option.filesHint': 'Restores workspace files to their state before this turn; the conversation is unchanged.',
    'checkpoints.option.filesAt': 'Restore files in {cwd} without changing the conversation.',
    'checkpoints.option.repoAt': 'Restore files across the entire repository at {cwd} without changing the conversation.',
    'checkpoints.option.fork': 'Fork session only',
    'checkpoints.option.forkHint': 'Fork from before this message without changing files. The new working directory is unconfirmed.',
    'checkpoints.option.forkAt': 'Fork from before this message in {cwd} without changing files.',
    'checkpoints.option.both': 'Restore files and fork session',
    'checkpoints.option.bothHint': 'Restores files and continues from before this turn in a new session.',
    'checkpoints.option.noFork': 'This session does not support forking',
    'checkpoints.button.files': 'Restore files',
    'checkpoints.button.fork': 'Fork session',
    'checkpoints.button.both': 'Restore and fork',
    'checkpoints.button.cancel': 'Cancel',
    'checkpoints.button.retry': 'Retry',
    'checkpoints.button.undo': 'Undo',
    'checkpoints.button.done': 'Done',
    'checkpoints.close': 'Close',
    'checkpoints.working.restore': 'Restoring files…',
    'checkpoints.working.fork': 'Forking…',
    'checkpoints.working.undo': 'Undoing…',
    'checkpoints.loading': 'Calculating files to change…',
    'checkpoints.files.title': 'Files ({n})',
    'checkpoints.files.deletions': 'Files to delete ({n})',
    'checkpoints.files.previous': 'Previous',
    'checkpoints.files.next': 'Next',
    'checkpoints.files.page': 'Page {page} of {pages}',
    'checkpoints.files.incomplete': 'Can’t restore files because the list is incomplete. Reload the plugin and retry.',
    'checkpoints.tag.restore': 'Restore',
    'checkpoints.tag.rename': 'Restore name and contents (currently “{from}”)',
    'checkpoints.files.none': 'This restore won’t change any files.',
    'checkpoints.files.noneRecorded': 'None of the recorded files need to be restored.',
    'checkpoints.tag.delete': 'Delete',
    'checkpoints.tag.binary': 'Restore binary file',
    'checkpoints.tag.submodule': 'Submodule, not restored',
    'checkpoints.tag.ignoredInside': 'Skipped because the folder contains ignored files',
    'checkpoints.tag.ignoredNow': 'Ignored by Git, not overwritten',
    'checkpoints.tag.ignoredBefore': 'Ignored by Git at checkpoint time. The current file will be kept.',
    'checkpoints.tag.unverifiedBytes': 'Skipped because the original encoding and line endings could not be verified.',
    'checkpoints.tag.oversized': 'Cannot restore: file exceeds {mb} MB',
    'checkpoints.tag.oversizedNoLimit': 'Cannot restore: file exceeds the size limit',
    'checkpoints.tag.unsafePath': 'Cannot restore: the path goes through a symbolic link or cannot be located safely',
    'checkpoints.tag.changedAfter': 'Cannot restore: the saved copy is missing or damaged',
    'checkpoints.tag.skip': 'Not restored',
    'checkpoints.issue.sparse': 'Skipped because this file is outside the sparse checkout.',
    'checkpoints.issue.sparseBefore': 'Git didn’t read this file from disk when saving the checkpoint because it was marked skip-worktree.',
    'checkpoints.issue.undoIgnored': 'Git ignores this file. Remove the ignore rule and retry.',
    'checkpoints.issue.undoSparse': 'Include the file in the sparse checkout or clear its skip-worktree flag, then retry.',
    'checkpoints.issue.pathBlocked': 'Skipped related files because the path is blocked. Check the files and folders at this path.',
    'checkpoints.issue.unconfirmed': 'Kept because the old record doesn’t confirm that a file tool created this file.',
    'checkpoints.issue.missingOriginal': 'Skipped because the original file wasn’t backed up.',
    'checkpoints.issue.pendingWrite': 'Kept unchanged because we couldn’t verify whether a file tool wrote or deleted this file.',
    'checkpoints.issue.missingTurn': 'Kept because this directory is missing a checkpoint for an earlier turn.',
    'checkpoints.issue.nameUnverified': 'Kept because we couldn’t verify the filename on disk.',
    'checkpoints.issue.predates': 'Kept because this file existed before the checkpoint was saved.',
    'checkpoints.issue.ignoreUnverified': 'Kept because we couldn’t verify the Git ignore rules in effect when the checkpoint was saved.',
    'checkpoints.issue.nestedRepo': 'Skipped because this file belongs to another Git repository or worktree.',
    'checkpoints.issue.notAttempted': 'The operation stopped. This item was not processed.',
    'checkpoints.issue.record': 'Changes to {path} were applied, but the result could not be recorded. {reason}',
    'checkpoints.issue.checkDisk': 'Check the disk and try again.',
    'checkpoints.issue.space': 'The disk is full. Free up space and try again.',
    'checkpoints.issue.permission': 'Write permission denied. Check file and folder permissions and try again.',
    'checkpoints.issue.busy': 'The file is in use. Close the app using it and try again.',
    'checkpoints.issue.write': 'Write failed. Check the file and disk and try again.',
    'checkpoints.issue.preview': 'The file changed after the preview. Your edits were kept. Preview again.',
    'checkpoints.issue.restore': 'The file changed after the restore. Your edits were kept.',
    'checkpoints.undoTag.submodule': 'Submodule, not undone',
    'checkpoints.undoTag.oversized': 'Cannot undo: file exceeds {mb} MB',
    'checkpoints.undoTag.oversizedNoLimit': 'Cannot undo: file exceeds the size limit',
    'checkpoints.undoTag.unsafePath': 'Cannot undo: the path goes through a symbolic link or cannot be located safely',
    'checkpoints.undoTag.skip': 'Not undone',
    'checkpoints.note.scope': "Scope: the whole repository {repo} (this session's directory is in {dir}). Files ignored by .gitignore are not affected.",
    'checkpoints.note.scopeRepo': 'Scope: the whole repository {repo}. Files ignored by .gitignore are not affected.',
    'checkpoints.note.ignored': 'Files ignored by .gitignore are not affected.',
    'checkpoints.note.directory': 'The working directory changed during this turn. This checkpoint was saved in {cwd}.',
    'checkpoints.note.nongit': 'This checkpoint covers changes made by file tools. Command-line changes are excluded.',
    'checkpoints.note.uncovered': 'Changes in these folders that are outside this checkpoint are not restored: {folders}',
    'checkpoints.note.gitignoreChanged': "The repository's .gitignore changed after the checkpoint; previously ignored files are kept.",
    'checkpoints.note.lfsOrFilters': 'The repository uses filters that rewrite file contents (such as Git LFS); restored contents may not exactly match the checkpoint.',
    'checkpoints.footer': 'The current state is saved as a checkpoint before restoring',
    'checkpoints.undoLine.today': 'Files restored at {time}. ',
    'checkpoints.undoLine.yesterday': 'Files restored yesterday at {time}. ',
    'checkpoints.undoLine.date': 'Files restored on {month}/{day} at {time}. ',
    'checkpoints.result.restored': 'Restored {n} files.',
    'checkpoints.result.partial': 'Restored {n} files; {skipped} items were not restored.',
    'checkpoints.result.undoHint': 'The pre-restore state was saved. You can undo only the latest restore, until a new checkpoint is saved. Files changed since the restore will be skipped.',
    'checkpoints.result.afterIncomplete': 'The restore record is incomplete. Only verified changes can be undone.',
    'checkpoints.result.skippedTitle': 'Files not restored',
    'checkpoints.result.undone': 'Undone',
    'checkpoints.result.notUndoneTitle': 'Not undone',
    'checkpoints.error.restore': 'Not restored: {reason}.',
    'checkpoints.error.undo': 'Not undone: {reason}.',
    'checkpoints.error.undoPartial': '{n} undone, {skipped} kept.',
    'checkpoints.error.undoBlocked': 'Nothing was undone. Kept {skipped} unchanged.',
    'checkpoints.error.fork': 'Fork failed: {reason}.',
    'checkpoints.error.preview': 'Could not calculate the files to change: {reason}',
    'checkpoints.error.restoreInterrupted': 'Restore failed partway through: {detail}.',
    'checkpoints.error.restoreInterruptedModified': 'Restore failed partway through: {detail}. Modified: {paths}.',
    'checkpoints.error.undoInterrupted': 'Undo failed partway through: {detail}.',
    'checkpoints.error.undoInterruptedModified': 'Undo failed partway through: {detail}. Modified: {paths}.',
    'checkpoints.error.restoreInterruptedUnknown': 'Restore failed partway through: {detail}. Some files may have been modified.',
    'checkpoints.error.undoInterruptedUnknown': 'Undo failed partway through: {detail}. Some files may have been modified.',
    'checkpoints.error.undoPointUnsaved': 'Undo state could not be saved: {detail}. Undoing again may be refused.',
    'checkpoints.error.untouched': 'Files are unchanged',
    'checkpoints.cause.diskFull': 'The disk is full',
    'checkpoints.cause.permission': 'Permission denied ({target})',
    'checkpoints.cause.fileBusy': 'The file is in use ({target})',
    'checkpoints.cause.system': 'File system error ({code}). See the DSH log for details',
    'checkpoints.cause.fileChanged': 'A file changed',
    'checkpoints.cause.fileSizeChanged': 'The file size changed while it was being read ({target})',
    'checkpoints.cause.backupIncomplete': 'The file backup is incomplete',
    'checkpoints.cause.backupMissing': 'A saved file copy is missing or damaged',
    'checkpoints.cause.nestedRepo': 'The path belongs to another Git repository',
    'checkpoints.cause.snapshotIncomplete': 'The snapshot may be incomplete. Check read permissions for the workspace files and folders',
    'checkpoints.cause.gitIndex': 'Unable to verify the full Git index',
    'checkpoints.cause.gitObject': 'A Git object is invalid or does not match its record',
    'checkpoints.cause.gitFailed': '{command} failed. See the DSH log for details',
    'checkpoints.cause.gitTimeout': '{command} timed out',
    'checkpoints.cause.configInvalid': 'The value of “{field}” is not valid',
    'checkpoints.cause.unknown': 'Unexpected error. See the DSH log for details',
    'checkpoints.listSeparator': ', ',
    'checkpoints.notice.forked': 'Forked from before turn {turn}. The original session is kept.',
    'checkpoints.notice.restoredForked': 'Restored {n} files and forked from before turn {turn}. The original session is kept.',
    'checkpoints.notice.partialForked': 'Restored {n} files ({skipped} items not restored) and forked from before turn {turn}. The original session is kept.',
    'checkpoints.notice.missingOriginal': 'Skipped {paths} because no original backup was available.',
    'checkpoints.notice.pendingWrite': 'Kept {paths} unchanged because we couldn’t verify whether a file tool wrote or deleted them.',
    'checkpoints.notice.missingTurn': 'Kept {paths} unchanged because this directory is missing a checkpoint for an earlier turn.',
    'checkpoints.notice.afterIncomplete': '{notice} The restore record is incomplete. Only verified changes can be undone.',
    'checkpoints.notice.queueTimeout': 'Forked from before turn {turn}. The queue timed out. Check the new session’s queue before sending.',
    'checkpoints.notice.queueFailed': 'Forked from before turn {turn}. Could not remove the original message ({reason}). Check the new session’s queue before sending.',
    'checkpoints.notice.queueUnknown': 'Forked from before turn {turn}. Queue status is unknown ({reason}). Check the new session’s queue before sending.',
    'checkpoints.page.summary': 'Configure checkpoint retention, storage limits and excluded sessions.',
    'checkpoints.page.keepDays': 'Days to keep',
    'checkpoints.page.keepDaysHint': 'Checkpoints are cleared when all checkpoints and their storage folder have remained unchanged for this many days, or when the session has been archived for this long. The session itself is kept.',
    'checkpoints.page.maxStoreMB': 'Checkpoint storage limit per session (MB)',
    'checkpoints.page.maxStoreMBHint': 'Once the limit is reached, new turns no longer save checkpoints.',
    'checkpoints.page.maxFileMB': 'Checkpoint storage limit per file (MB)',
    'checkpoints.page.maxFileMBHint': 'Applies to file-based checkpoints (outside a Git repository, with content filters, or without Git): oversized files are not saved and are skipped during restore.',
    'checkpoints.page.presets': 'Skip checkpoints for sessions on these agent presets',
    'checkpoints.page.positiveInteger': 'Enter a whole number greater than 0',
    'checkpoints.form.unavailable': 'Checkpoint settings are unavailable',
    'checkpoints.configUnreadable': 'Can’t read checkpoint settings. Age-based cleanup is paused. Check read access to checkpoints.json and retry.',
    'checkpoints.configMalformed': 'Invalid checkpoint settings. Age-based cleanup is paused. Correct checkpoints.json and retry.',
  }

  // ---------- 纯函数：找轮次 ----------

  /**
   * 从 TurnLocation 取检查点要的坐标：轮次号和这一轮 turn/start 事件的序号。
   * @param {object | undefined} turn ChatSnapshot 里的 TurnLocation（ui-conversation 的 timeline.turns 的值）。
   * @returns {{turn: number, seq: number | undefined} | undefined} 坐标；轮次号不是整数时 undefined。
   */
  function checkpointsTargetOf(turn) {
    if (!Number.isSafeInteger(turn?.turn)) return undefined
    const seq = turn.start?.seq
    return { turn: turn.turn, seq: Number.isSafeInteger(seq) ? seq : undefined }
  }

  /**
   * 一条助手消息属于哪一轮（照官方「分支」和 rerunTarget 的办法：turn-tail 的
   * closing.finalNode.messageId）。纯函数。
   * @param {object | null | undefined} snapshot useChat 的 ChatSnapshot。
   * @param {string} messageId 图标排条目收到的助手消息 id。
   * @returns {{turn: number, seq: number | undefined} | undefined} 这一轮的坐标；找不到时 undefined（不渲染图标）。
   */
  const CHECKPOINTS_TURN_INDEX = new WeakMap()

  /** 按 turns Map 懒建 messageId → turn 索引，流式每帧查找从 O(T²) 降为 O(T)。 */
  function checkpointsTurnByMessage(turns, messageId) {
    let cached = CHECKPOINTS_TURN_INDEX.get(turns)
    if (cached === undefined || cached.size !== turns.size) {
      const byMessage = new Map()
      for (const turn of turns.values()) {
        const id = turn?.data?.get?.('turn-tail')?.closing?.finalNode?.messageId
        if (typeof id === 'string' && id !== '' && !byMessage.has(id)) byMessage.set(id, turn)
      }
      cached = { size: turns.size, byMessage }
      CHECKPOINTS_TURN_INDEX.set(turns, cached)
    }
    return cached.byMessage.get(messageId)
  }

  function checkpointsTurnOf(snapshot, messageId) {
    if (typeof messageId !== 'string' || messageId === '') return undefined
    const turns = snapshot?.timeline?.turns
    if (!(turns instanceof Map)) return undefined
    const turn = checkpointsTurnByMessage(turns, messageId)
    return turn === undefined ? undefined : checkpointsTargetOf(turn)
  }

  /**
   * 轮次末尾的小按钮该不该出现：只对图标排不出现的已结束轮次（没有最终回答，或最终回答没有
   * messageId；DSH 的 TurnTailNodeView 在这两种情况下不渲染 assistant-actions）。纯函数。
   * @param {object | undefined} turn turnTail 条目收到的 TurnLocation。
   * @returns {{turn: number, seq: number | undefined} | undefined} 要出现时是这一轮的坐标，否则 undefined。
   */
  function checkpointsTailTarget(turn) {
    const tail = turn?.data?.get?.('turn-tail')
    if (tail === undefined || tail === null) return undefined
    const closing = tail.closing
    if (closing !== null && closing !== undefined && closing.finalNode?.messageId !== undefined) return undefined
    return checkpointsTargetOf(turn)
  }

  /**
   * 两个坐标是否相同（useChat 的比较函数，快照重发布时不触发重渲染）。
   * @param {{turn: number, seq?: number} | undefined} a 上一次的坐标。
   * @param {{turn: number, seq?: number} | undefined} b 这一次的坐标。
   * @returns {boolean} 相同是 true。
   */
  function checkpointsSameTarget(a, b) {
    if (a === b) return true
    return a !== undefined && b !== undefined && a.turn === b.turn && a.seq === b.seq
  }

  /**
   * 这一轮的提问文字：轮次里第一个 kind 'user' 的聊天节点里的文字块（图片、文件这类块略过）。
   * @param {object | null | undefined} snapshot useChat 的 ChatSnapshot。
   * @param {number} turnNumber 轮次号。
   * @returns {string} 提问文字；找不到时空串。
   */
  function checkpointsQuestionOf(snapshot, turnNumber) {
    const keys = snapshot?.locations?.getTurn?.(turnNumber)
    if (!Array.isArray(keys)) return ''
    for (const key of keys) {
      const node = snapshot.nodes?.get?.(key)
      if (node?.kind !== 'user') continue
      const content = Array.isArray(node.data?.content) ? node.data.content : []
      return content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join(' ')
    }
    return ''
  }

  /** 弹窗副标题里提问最多显示的字数（「这一轮提问的前 30 个字」）。 */
  const CHECKPOINTS_QUESTION_CHARS = 30

  /**
   * 弹窗的副标题：「第 N 轮 · 这一轮提问的前 30 个字」，没有提问文字时只写轮次。纯函数。
   * @param {number} turn 轮次号。
   * @param {string} question 提问文字。
   * @returns {{key: string, params: Record<string, string>}} 词条和参数。
   */
  function checkpointsSubtitle(turn, question) {
    const text = String(question ?? '').replace(/\s+/g, ' ').trim()
    if (text === '') return { key: 'checkpoints.subtitleTurn', params: { turn: String(turn) } }
    const chars = Array.from(text)
    const short = chars.length > CHECKPOINTS_QUESTION_CHARS ? `${chars.slice(0, CHECKPOINTS_QUESTION_CHARS).join('')}…` : text
    return { key: 'checkpoints.subtitle', params: { turn: String(turn), question: short } }
  }

  // ---------- 纯函数：能不能回到这一轮 ----------

  /** 最后一条检查点记录的轮次号（没有记录时 undefined）。 */
  function checkpointsLastTurn(entries) {
    let last
    for (const entry of entries) if (Number.isSafeInteger(entry?.turn) && (last === undefined || entry.turn > last)) last = entry.turn
    return last
  }

  /**
   * 这一轮能不能回到开始前。输入是 list 的回答（eligible、full、entries、undo）加会话状态和
   * 这一轮的坐标。轮次本身的原因先于环境原因（先「没有检查点」后「会话进行中」）：
   * 等会话结束也救不了前者，提示要写救不了的那一个。full 只影响没有记录的新轮次（轮次号
   * 大于最后一条记录，或一条记录都没有），原因写成 'full'；expired 是弹窗里 preview 核对出
   * 已失效的轮次。undo 不影响入口（撤销那一行在弹窗里）。纯函数。
   * @param {{entries?: object[], eligible?: boolean, full?: boolean, undo?: object | null, running?: boolean, turn: number, seq?: number, expired?: ReadonlySet<number>}} input list 的回答、会话是否在运行、轮次号、turn/start 的序号（给了就要和记录对上）、已失效的轮次。
   * @returns {{ok: true, entry: object} | {ok: false, reason: 'no-checkpoint' | 'full' | 'expired' | 'running'}} 结果。
   */
  function checkpointAvailability({ entries, eligible, full, running, turn, seq, expired }) {
    if (eligible !== true) return { ok: false, reason: 'no-checkpoint' }
    const list = Array.isArray(entries) ? entries : []
    const entry = list.find(item => item?.turn === turn)
    const seqMismatch = entry !== undefined && Number.isSafeInteger(seq) && entry.seq !== seq
    if (entry === undefined || seqMismatch) {
      const last = checkpointsLastTurn(list)
      if (full === true && (last === undefined || turn > last)) return { ok: false, reason: 'full' }
      return { ok: false, reason: 'no-checkpoint' }
    }
    // 失效的是当前目录的树。另一份检查点仍需允许切换目录后重新预览。
    if (expired?.has?.(turn) && !list.some(item => item !== entry && item?.turn === turn)) return { ok: false, reason: 'expired' }
    if (running === true) return { ok: false, reason: 'running' }
    return { ok: true, entry }
  }

  /**
   * 入口按钮的状态：数据层这个会话的快照加上这一轮的坐标。还没读到 list 时是 'loading'，
   * 读失败而且没有上一份时是失败原因（断线是 'disconnected'，别的是 'unavailable'；cause 是数据层
   * 记下的那次失败，提示里写它的原因）；读到了交给 checkpointAvailability（之后再读失败也照旧用上一份）。纯函数。
   * @param {{value?: object, error?: {reason: string, message: string, detail?: string}, expired?: ReadonlySet<number>} | undefined} listState createCheckpointsApi 的 peek 结果。
   * @param {{turn: number, seq?: number, running: boolean}} target 这一轮的坐标和会话是否在运行。
   * @returns {{ok: true, entry: object} | {ok: false, reason: string, cause?: object}} 结果。
   */
  function checkpointsEntryView(listState, { turn, seq, running }) {
    if (listState?.value === undefined) {
      if (listState?.error === undefined) return { ok: false, reason: 'loading' }
      const cause = listState.error
      return { ok: false, reason: cause.reason === 'disconnected' ? 'disconnected' : 'unavailable', cause }
    }
    return checkpointAvailability({ ...listState.value, running, turn, seq, expired: listState.expired })
  }

  /** 原因 → 词条键（not-eligible 和 no-checkpoint 同一句）。 */
  const CHECKPOINTS_REASON_KEYS = {
    'config-unreadable': 'checkpoints.configUnreadable',
    'config-malformed': 'checkpoints.configMalformed',
    running: 'checkpoints.reason.running',
    'no-checkpoint': 'checkpoints.reason.noCheckpoint',
    'not-eligible': 'checkpoints.reason.noCheckpoint',
    expired: 'checkpoints.reason.expired',
    full: 'checkpoints.reason.full',
    'git-unavailable': 'checkpoints.reason.gitUnavailable',
    'preview-incomplete': 'checkpoints.files.incomplete',
    'preview-changed': 'checkpoints.reason.previewChanged',
    'fork-directory': 'checkpoints.reason.forkDirectory',
    'coverage-interrupted': 'checkpoints.reason.coverageInterrupted',
    'journal-incomplete': 'checkpoints.reason.journalIncomplete',
    'root-unverified': 'checkpoints.reason.rootUnverified',
    'content-filter': 'checkpoints.reason.contentFilter',
    'current-unverified': 'checkpoints.reason.currentUnverified',
    busy: 'checkpoints.reason.busy',
    'undo-stale': 'checkpoints.reason.undoStale',
    disconnected: 'checkpoints.reason.disconnected',
    loading: 'checkpoints.reason.loading',
  }

  // 文件不能恢复时，仍可在权限允许的情况下单独分叉。
  const CHECKPOINTS_FORK_ONLY = new Set(['root-unverified', 'content-filter', 'journal-incomplete', 'coverage-interrupted'])

  /** 宿主在改文件之前就拒绝的原因：这几种失败时「文件没有改动」一定成立。 */
  const CHECKPOINTS_UNTOUCHED_REASONS = new Set(['running', 'busy', 'expired', 'no-checkpoint', 'not-eligible', 'git-unavailable', 'not-in-repo', 'root-unverified', 'current-unverified', 'directory-mismatch', 'directory-missing', 'bad-request', 'undo-stale', 'fork-directory'])

  /** 重试也没用的原因（检查点不在了、不存在）：弹窗里不给「重试」。 */
  const CHECKPOINTS_FINAL_REASONS = new Set(['expired', 'no-checkpoint', 'not-eligible', 'undo-stale', 'root-unverified'])

  /** 宿主的错误码 → 词条键；不认识的错误码按 unknown 写。 */
  const CHECKPOINTS_CAUSE_KEYS = {
    'disk-full': 'checkpoints.cause.diskFull',
    'permission-denied': 'checkpoints.cause.permission',
    'file-busy': 'checkpoints.cause.fileBusy',
    'system-error': 'checkpoints.cause.system',
    'file-changed': 'checkpoints.cause.fileChanged',
    'file-size-changed': 'checkpoints.cause.fileSizeChanged',
    'backup-incomplete': 'checkpoints.cause.backupIncomplete',
    'backup-missing': 'checkpoints.cause.backupMissing',
    'nested-repo': 'checkpoints.cause.nestedRepo',
    'snapshot-incomplete': 'checkpoints.cause.snapshotIncomplete',
    'git-index-unverified': 'checkpoints.cause.gitIndex',
    'git-object-invalid': 'checkpoints.cause.gitObject',
    'git-failed': 'checkpoints.cause.gitFailed',
    'git-timeout': 'checkpoints.cause.gitTimeout',
    'config-invalid': 'checkpoints.cause.configInvalid',
    unknown: 'checkpoints.cause.unknown',
  }

  /** 配置项 → 它在配置页上的名称；页面上没有的项按原名写。 */
  const CHECKPOINTS_FIELD_KEYS = {
    keepDays: 'checkpoints.page.keepDays',
    maxStoreMB: 'checkpoints.page.maxStoreMB',
    maxFileMB: 'checkpoints.page.maxFileMB',
    skipPresets: 'checkpoints.page.presets',
  }

  /**
   * 失败的原因：宿主给了错误码时是词条和参数；否则是网页端自己记下的原文 detail（HTTP 状态码、DSH 分叉接口的报错），
   * 去掉首尾空白和末尾的句号，句子由词条收尾；都没有时空串。
   */
  function checkpointsDetailOf(failure) {
    const code = failure?.errorCode
    if (typeof code !== 'string') return String(failure?.detail ?? '').trim().replace(/[。.]+$/u, '')
    const params = { ...failure.errorParams }
    if (Object.hasOwn(CHECKPOINTS_FIELD_KEYS, params.field)) params.field = { key: CHECKPOINTS_FIELD_KEYS[params.field] }
    return { key: Object.hasOwn(CHECKPOINTS_CAUSE_KEYS, code) ? CHECKPOINTS_CAUSE_KEYS[code] : CHECKPOINTS_CAUSE_KEYS.unknown, params }
  }

  /**
   * 一个失败原因怎么写，句子都由本功能的中英文词条按原因码、错误码和参数写，宿主写给日志的 message 不显示。
   * 有自己词条的原因给词条：not-in-repo 写出工作目录，bad-request 有具体原因时附在后面，'unavailable'
   * 写读不到检查点列表的原因（cause）。failed 和不认识的原因没有自己的词条：按错误码写原因
   * （checkpoints.cause.*），没有错误码时显示 detail，再没有时显示原因码；调用方把它套进所在步骤的词条
   * （「未恢复：」「分叉失败：」）。纯函数。
   * @param {{reason?: string, errorCode?: string, errorParams?: object, detail?: string, cwd?: string, cause?: object} | undefined} failure 失败（数据层的 { reason, message, … }，或入口的 'loading'、'disconnected'、'unavailable'）。
   * @returns {{key: string, params?: Record<string, unknown>} | {text: string}} 词条和参数，或者直接显示的原文。
   */
  function checkpointsReasonText(failure) {
    const reason = failure?.reason
    if (Object.hasOwn(CHECKPOINTS_REASON_KEYS, reason)) return { key: CHECKPOINTS_REASON_KEYS[reason] }
    if (reason === 'directory-mismatch' || reason === 'directory-missing') {
      const key = reason === 'directory-mismatch' ? 'checkpoints.reason.directoryMismatch' : 'checkpoints.reason.directoryMissing'
      return { key, params: { cwd: String(failure.cwd ?? '') } }
    }
    if (reason === 'not-in-repo') return { key: 'checkpoints.reason.notInRepo', params: { cwd: String(failure.cwd ?? '') } }
    if (reason === 'unavailable') return { key: 'checkpoints.reason.unavailable', params: { reason: checkpointsReasonText(failure.cause) } }
    const detail = checkpointsDetailOf(failure)
    if (reason === 'bad-request') return detail === '' ? { key: 'checkpoints.reason.badRequest' } : { key: 'checkpoints.reason.badRequestDetail', params: { detail } }
    if (typeof detail !== 'string') return detail
    return { text: detail === '' ? String(reason ?? '') : detail }
  }

  /**
   * 写回做到一半失败（宿主答 failed，带 operation、changed、错误码）时弹窗里的那一整行：哪一种写回
   * 中途失败、原因、已经改动的文件（changed 由 checkpointsSay 按词典的分隔符拼）；changed 是 null
   * （宿主不知道改了哪些）时写「部分文件可能已修改」。不套「未恢复：」：文件可能已经改了一部分。纯函数。
   * @param {{reason: string, operation: 'restore' | 'undo', changed: string[] | null, errorCode?: string, errorParams?: object, detail?: string}} failure 失败。
   * @returns {{key: string, params: Record<string, unknown>}} 词条和参数。
   */
  function checkpointsInterruptedLine(failure) {
    const detail = checkpointsDetailOf(failure) || failure.reason
    const undo = failure.operation === 'undo'
    if (failure.changed === null) return { key: undo ? 'checkpoints.error.undoInterruptedUnknown' : 'checkpoints.error.restoreInterruptedUnknown', params: { detail } }
    if (failure.changed.length === 0) return { key: undo ? 'checkpoints.error.undoInterrupted' : 'checkpoints.error.restoreInterrupted', params: { detail } }
    return {
      key: undo ? 'checkpoints.error.undoInterruptedModified' : 'checkpoints.error.restoreInterruptedModified',
      params: { detail, paths: failure.changed },
    }
  }

  // ---------- 纯函数：弹窗里的文字 ----------

  /**
   * 三种做法：标题、说明和要不要分叉、要不要恢复文件。纯函数，文字由调用方过词典。
   * @returns {{id: 'files' | 'fork' | 'both', label: string, hint: string, forks: boolean, restoresFiles: boolean}[]} 选项，按显示顺序。
   */
  function restoreOptions() {
    return [
      { id: 'files', label: 'checkpoints.option.files', hint: 'checkpoints.option.filesHint', forks: false, restoresFiles: true },
      { id: 'fork', label: 'checkpoints.option.fork', hint: 'checkpoints.option.forkHint', forks: true, restoresFiles: false },
      { id: 'both', label: 'checkpoints.option.both', hint: 'checkpoints.option.bothHint', forks: true, restoresFiles: true },
    ]
  }

  /**
   * 主按钮的文字（「恢复文件」「分叉会话」「恢复文件并分叉会话」）。纯函数。
   * @param {'files' | 'fork' | 'both'} option 选中的做法。
   * @returns {string} 词条键。
   */
  function restoreButtonLabel(option) {
    if (option === 'files') return 'checkpoints.button.files'
    if (option === 'fork') return 'checkpoints.button.fork'
    return 'checkpoints.button.both'
  }

  /** 逐项说明适用于恢复和撤销。 */
  const CHECKPOINTS_SKIP_TAGS = {
    'ignored-inside': 'checkpoints.tag.ignoredInside',
    'ignored-now': 'checkpoints.tag.ignoredNow',
    'ignored-before': 'checkpoints.tag.ignoredBefore',
    'unverified-bytes': 'checkpoints.tag.unverifiedBytes',
    'path-blocked': 'checkpoints.issue.pathBlocked',
    unconfirmed: 'checkpoints.issue.unconfirmed',
    'missing-original': 'checkpoints.issue.missingOriginal',
    'pending-write': 'checkpoints.issue.pendingWrite',
    'missing-turn': 'checkpoints.issue.missingTurn',
    'name-unverified': 'checkpoints.issue.nameUnverified',
    'predates-checkpoint': 'checkpoints.issue.predates',
    'ignore-unverified': 'checkpoints.issue.ignoreUnverified',
    'nested-repo': 'checkpoints.issue.nestedRepo',
    'not-attempted': 'checkpoints.issue.notAttempted',
    'disk-full': 'checkpoints.issue.space',
    'permission-denied': 'checkpoints.issue.permission',
    'file-busy': 'checkpoints.issue.busy',
    sparse: 'checkpoints.issue.sparse',
    'sparse-before': 'checkpoints.issue.sparseBefore',
    'write-failed': 'checkpoints.issue.write',
    'changed-since-preview': 'checkpoints.issue.preview',
    'changed-since-restore': 'checkpoints.issue.restore',
  }

  /** 行数：非负整数，别的当 0。 */
  function checkpointsCount(value) {
    return Number.isSafeInteger(value) && value > 0 ? value : 0
  }

  /**
   * 文件列表的一行：action 加 reason 变成行里的标签。delete 写「删除」；skip 写原因
   * （oversized 带上单个文件的上限，配置里读不到时写「大小限制」）；restore 写「恢复」，
   * 右边是「现在 → 检查点」的行数，二进制文件单独标明。纯函数。
   * @param {{path: string, action: string, added?: number, deleted?: number, binary?: boolean, reason?: string}} file preview 的 files 里的一条，或 restore、undo 结果 skipped 里的一条（当作 skip）。
   * @param {{maxFileMB?: number, undo?: boolean}} [options] 宿主配置里单个文件的上限（MB）；undo 为 true 时 skip 的原因照撤销的说法写（撤销没写回的那张列表）。
   * @returns {{path: string, tag?: {key: string, params?: Record<string, string>}, counts?: {added: number, deleted: number}}} 行。
   */
  function fileRowView(file, { maxFileMB, undo = false } = {}) {
    const path = String(file?.path ?? '')
    if (file?.action === 'delete') return { path, tag: { key: 'checkpoints.tag.delete' } }
    if (file?.action === 'restore') {
      if (file.from) return { path, tag: { key: 'checkpoints.tag.rename', params: { from: file.from } } }
      if (file.binary === true) return { path, tag: { key: 'checkpoints.tag.binary' } }
      return { path, tag: { key: 'checkpoints.tag.restore' }, counts: { added: checkpointsCount(file.added), deleted: checkpointsCount(file.deleted) } }
    }
    if (undo && file?.reason === 'ignored-now') return { path, tag: { key: 'checkpoints.issue.undoIgnored' } }
    if (undo && file?.reason === 'sparse') return { path, tag: { key: 'checkpoints.issue.undoSparse' } }
    if (Object.hasOwn(CHECKPOINTS_SKIP_TAGS, file?.reason)) return { path, tag: { key: CHECKPOINTS_SKIP_TAGS[file.reason] } }
    const tags = undo ? 'checkpoints.undoTag.' : 'checkpoints.tag.'
    if (file?.reason === 'oversized') {
      return Number.isFinite(maxFileMB) && maxFileMB > 0
        ? { path, tag: { key: tags + 'oversized', params: { mb: String(maxFileMB) } } }
        : { path, tag: { key: tags + 'oversizedNoLimit' } }
    }
    // 撤销不会产生 changed-after：撤销列表里没有它的词条。
    const reasons = { submodule: 'submodule', ...(undo ? {} : { 'changed-after': 'changedAfter' }), 'unsafe-path': 'unsafePath' }
    return { path, tag: { key: tags + (Object.hasOwn(reasons, file?.reason) ? reasons[file.reason] : 'skip') } }
  }

  // 清单包含跳过项。删除文件数与删去的文本行数分别统计。
  function summaryOf(preview) {
    const files = Array.isArray(preview?.files) ? preview.files : []
    let added = 0
    let deleted = 0
    let deletions = 0
    for (const file of files) {
      if (file?.action === 'delete') deletions++
      if (file?.action === 'skip' || file?.binary === true) continue
      added += checkpointsCount(file?.added)
      deleted += checkpointsCount(file?.deleted)
    }
    return { total: files.length, deletions, added, deleted }
  }

  /**
   * 路径最后一段（`/` 和 `\` 都算分隔；结尾的分隔符先去掉）。
   * @param {string} path 路径。
   * @returns {string} 最后一段。
   */
  function checkpointsBaseName(path) {
    const trimmed = String(path ?? '').replace(/[/\\]+$/, '')
    return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1)
  }

  /**
   * 会话目录相对仓库根的路径（`/` 分隔）；不在根之内或算不出时 undefined。Windows 路径不分大小写。
   * @param {string} root 仓库根。
   * @param {string | undefined} cwd 会话工作目录。
   * @returns {string | undefined} 相对路径。
   */
  function checkpointsRelativeDir(root, cwd) {
    if (typeof cwd !== 'string' || cwd === '' || typeof root !== 'string' || root === '') return undefined
    const rest = workbenchPathBelow(root, cwd)
    return rest === undefined || rest.length === 0 ? undefined : rest.join('/')
  }

  /**
   * 文件列表下面的说明句：git 仓库写范围（会话目录不是仓库根时带上仓库名和
   * 会话目录），不在 git 里写只记文件工具改过的文件；notes 里的 'gitignore-changed'、
   * 'lfs-or-filters' 各一句，不认识的忽略；uncovered 是会话能写、但不全在检查点范围内的文件夹。纯函数。
   * @param {{kind: string, root: string, cwdInside: boolean, notes?: string[], uncovered?: string[]}} preview preview 的回答。
   * @param {{cwd?: string}} [session] 会话列表条目的工作目录（算会话目录在仓库里的相对路径）。
   * @returns {{key: string, params?: Record<string, string>, tone: 'info' | 'warning'}[]} 说明句，按显示顺序。
   */
  function noteLines(preview, { cwd } = {}) {
    const notes = Array.isArray(preview?.notes) ? preview.notes : []
    const lines = []
    if (notes.includes('multiple-directories') && preview.cwd) {
      lines.push({ key: 'checkpoints.note.directory', params: { cwd: preview.cwd }, tone: 'info' })
    }
    if (preview?.kind === 'files' || notes.includes('nongit')) {
      lines.push({ key: 'checkpoints.note.nongit', tone: 'warning' })
    } else if (preview?.cwdInside === false) {
      const repo = checkpointsBaseName(preview.root)
      const dir = checkpointsRelativeDir(preview.root, preview.cwd ?? cwd)
      lines.push(dir === undefined
        ? { key: 'checkpoints.note.scopeRepo', params: { repo }, tone: 'info' }
        : { key: 'checkpoints.note.scope', params: { repo, dir }, tone: 'info' })
    } else {
      lines.push({ key: 'checkpoints.note.ignored', tone: 'info' })
    }
    if (preview?.uncovered?.length > 0) lines.push({ key: 'checkpoints.note.uncovered', params: { folders: preview.uncovered.join(' · ') }, tone: 'warning' })
    if (notes.includes('gitignore-changed')) lines.push({ key: 'checkpoints.note.gitignoreChanged', tone: 'info' })
    if (notes.includes('lfs-or-filters')) lines.push({ key: 'checkpoints.note.lfsOrFilters', tone: 'warning' })
    return lines
  }

  /** 两位数补零。 */
  function checkpointsPad(value) {
    return String(value).padStart(2, '0')
  }

  /** 两个本地时间是不是同一天。 */
  function checkpointsSameDay(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  }

  /**
   * 弹窗最上面的撤销那一行（「你在 21:07 恢复过一次，撤销」）：今天写时分，昨天写
   * 「昨天」，更早写月日（检查点默认留 14 天，撤销点可能是几天前的）。按本地时区。纯函数。
   * @param {{time: number, turn?: number} | null | undefined} undo list 的 undo。
   * @param {number} now 现在的毫秒时间戳（测试注入）。
   * @returns {{key: string, params: Record<string, string>} | undefined} 词条和参数；没有可撤销的恢复时 undefined。
   */
  function undoLine(undo, now) {
    if (undo === null || typeof undo !== 'object' || !Number.isFinite(undo.time)) return undefined
    const at = new Date(undo.time)
    const today = new Date(now)
    const time = `${checkpointsPad(at.getHours())}:${checkpointsPad(at.getMinutes())}`
    if (checkpointsSameDay(at, today)) return { key: 'checkpoints.undoLine.today', params: { time } }
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
    if (checkpointsSameDay(at, yesterday)) return { key: 'checkpoints.undoLine.yesterday', params: { time } }
    return { key: 'checkpoints.undoLine.date', params: { month: String(at.getMonth() + 1), day: String(at.getDate()), time } }
  }

  /**
   * 恢复或撤销结果的那一句。撤销成功只写「已撤销。」：撤销有没写回的项时宿主答失败，弹窗走失败视图。纯函数。
   * @param {{restored: number, skipped: object[]}} result restore、undo 的回答。
   * @param {'restore' | 'undo'} kind 哪一种结果。
   * @returns {{key: string, params: Record<string, string>}} 词条和参数。
   */
  function checkpointsResultLine(result, kind) {
    const n = String(checkpointsCount(result?.restored))
    const skipped = Array.isArray(result?.skipped) ? result.skipped.length : 0
    if (kind === 'undo') {
      if (!skipped) return { key: 'checkpoints.result.undone', params: {} }
      return n === '0'
        ? { key: 'checkpoints.error.undoBlocked', params: { skipped: String(skipped) } }
        : { key: 'checkpoints.error.undoPartial', params: { n, skipped: String(skipped) } }
    }
    return skipped === 0 ? { key: 'checkpoints.result.restored', params: { n } } : { key: 'checkpoints.result.partial', params: { n, skipped: String(skipped) } }
  }

  /**
   * 分叉成功后新会话输入框上方那一行提示。恢复后的状态没记全（afterIncomplete）时整句后面
   * 接上弹窗里同一句提示：分叉成功弹窗就关了，这是用户唯一看得到的地方。纯函数。
   * @param {number} turn 轮次号。
   * @param {{restored: number, skipped: object[], afterIncomplete?: true} | undefined} restored 先恢复了文件时的结果；只分叉时 undefined。
   * @returns {{key: string, params: Record<string, string | object>}} 词条和参数（checkpointsSay 读成句子）。
   */
  function checkpointsForkNotice(turn, restored) {
    const params = { turn: String(turn) }
    if (restored === undefined) return { key: 'checkpoints.notice.forked', params }
    const n = String(checkpointsCount(restored.restored))
    const skipped = Array.isArray(restored.skipped) ? restored.skipped.length : 0
    const notice = skipped === 0
      ? { key: 'checkpoints.notice.restoredForked', params: { ...params, n } }
      : { key: 'checkpoints.notice.partialForked', params: { ...params, n, skipped: String(skipped) } }
    return restored.afterIncomplete === true ? { key: 'checkpoints.notice.afterIncomplete', params: { notice } } : notice
  }

  // ---------- 纯函数：弹窗的状态机 ----------

  /** 弹窗关着的状态。 */
  const CHECKPOINTS_DIALOG_CLOSED = Object.freeze({ phase: 'closed' })

  /** 三种做法的 id。 */
  const CHECKPOINTS_CHOICES = ['files', 'fork', 'both']

  // 分叉只能继承轮次开始之前的事件。后续进入的工作树不在这个事件前缀里。
  function checkpointsCanCombine(preview) {
    return preview?.separateFork === false && typeof preview.cwd === 'string' && preview.cwd !== ''
      && preview.forkCwd === preview.cwd && !preview.notes?.includes('multiple-directories')
  }

  function checkpointsNeedsPreview(error) {
    return error?.step === 'restore' && (error.reason === 'preview-changed' || error.reason === 'fork-directory' || error.receiptError !== undefined || error.skipped?.length > 0)
  }

  /**
   * 弹窗现在用哪种布局：'open'（三个选项，正在算、算好了或算失败）、'done'（只恢复文件或撤销
   * 的结果）、'result'（恢复、分叉、撤销失败，和「两样都做」恢复完了正在分叉）。working 用
   * 进入时的布局，按钮换成正在做的样子。纯函数。
   * @param {object} state reduceDialog 的状态。
   * @returns {'open' | 'done' | 'result'} 布局。
   */
  function checkpointsLayoutOf(state) {
    const { phase } = state
    if (phase === 'working') return state.from === 'open' && state.restored !== undefined ? 'result' : state.from
    if (phase === 'loading' || phase === 'ready') return 'open'
    if (phase === 'error') return state.error?.step === 'preview' ? 'open' : 'result'
    return 'done'
  }

  /** 「只恢复文件」有没有东西可恢复（preview 列出了要写回或删除的文件）。 */
  function checkpointsPreviewChanges(preview) {
    if (Number.isSafeInteger(preview?.counts?.skip)) return preview.total > preview.counts.skip
    return preview?.files?.some(file => file.action !== 'skip') === true
  }

  /**
   * 在当前状态点主按钮要做什么。纯函数（reduceDialog 和组件共用，按钮可不可点由它决定）。
   * 正在算文件列表、算失败的时候只能「只分叉会话」（分叉不看文件）；「两样都做」恢复成功、
   * 分叉失败后重试只分叉（再恢复一次会顶掉恢复前存的撤销点）。
   * @param {object} state reduceDialog 的状态。
   * @returns {'restore' | 'fork' | 'both' | undefined} 要做的事；主按钮不可点时 undefined。
   */
  function checkpointsConfirmTask(state) {
    const choice = state?.choice
    if (CHECKPOINTS_FORK_ONLY.has(state?.error?.reason)) {
      return state.error.step !== 'undo' && state.forkAllowed ? 'fork' : undefined
    }
    if (choice === 'both' && !checkpointsCanCombine(state.preview)) return undefined
    switch (state?.phase) {
      case 'ready':
        if (choice === 'files') return checkpointsPreviewChanges(state.preview) ? 'restore' : undefined
        return choice === 'fork' || choice === 'both' ? choice : undefined
      case 'loading':
        return choice === 'fork' ? 'fork' : undefined
      case 'error': {
        const step = state.error?.step
        if (step === 'preview') return choice === 'fork' ? 'fork' : undefined
        if (step === 'restore') {
          if (checkpointsNeedsPreview(state.error)) return undefined
          return choice === 'files' ? 'restore' : choice === 'both' ? 'both' : undefined
        }
        if (step === 'fork') return 'fork'
        return undefined
      }
      default:
        return undefined
    }
  }

  /**
   * 现在能不能撤销：弹窗最上面那一行（打开着、还没开始做）、只恢复文件完成后的「撤销」、
   * 撤销失败后的「重试」。撤销那一行出不出现由组件按数据层里的 undo 决定。纯函数。
   * @param {object} state reduceDialog 的状态。
   * @returns {boolean} 能撤销是 true。
   */
  function checkpointsCanUndo(state) {
    const { phase } = state ?? {}
    if (phase === 'done') return state.restored?.undoId !== undefined && state.undone === undefined
    if (phase === 'loading' || phase === 'ready') return true
    return phase === 'error' && (state.error?.step === 'preview' || state.error?.step === 'undo' ||
      CHECKPOINTS_FORK_ONLY.has(state.error?.reason) || state.error?.undoId !== undefined)
  }

  /**
   * 失败留 reason 和 message（缺了补上），再带上宿主给的数据字段（checkpointsFailureData）：撤销做了
   * 一部分时的 restored、skipped（弹窗列出没有撤销的项），写回中途失败的 operation、changed，原因的错误码和参数，
   * 工作目录 cwd。
   */
  function checkpointsFailureOf(failure) {
    return {
      reason: typeof failure?.reason === 'string' && failure.reason !== '' ? failure.reason : 'failed',
      message: typeof failure?.message === 'string' ? failure.message : '',
      ...checkpointsFailureData(failure),
    }
  }

  /**
   * 弹窗的状态机。状态：closed、loading（正在算会变的文件）、ready、working、
   * done（只恢复文件的结果、撤销的结果）、error。异步结果（previewed、previewFailed、
   * succeeded、failed、undone）带打开时的 token，和当前的对不上就丢掉（关了又开时旧请求的
   * 回答）。working 时不响应关闭：宿主正在改文件，和 DSH 自己的弹窗一样等它做完。纯函数。
   * @param {object} state 当前状态（closed 用 CHECKPOINTS_DIALOG_CLOSED）。
   * @param {{type: string}} event 事件：open { token, target, forkAllowed }、previewed { token, preview }、
   *   previewFailed { token, failure }、choose { choice }、confirm、succeeded { token, step, result? }、
   *   failed { token, step, failure }、undo、undone { token, result }、close。
   * @returns {object} 新状态（没变时原样返回）。
   */
  function reduceDialog(state, event) {
    const phase = state?.phase ?? 'closed'
    switch (event?.type) {
      case 'open': {
        if (phase === 'working') return state
        const forkAllowed = event.forkAllowed === true
        const sameTarget = phase !== 'closed'
          && state.target?.sessionId === event.target?.sessionId && state.target?.turn === event.target?.turn
        const preferred = sameTarget ? state.choice : 'both'
        return { phase: 'loading', token: event.token, target: event.target, forkAllowed, choice: forkAllowed ? preferred : 'files' }
      }
      case 'previewed': {
        if (phase !== 'loading' || event.token !== state.token) return state
        const choice = state.choice === 'both' && !checkpointsCanCombine(event.preview) ? 'files' : state.choice
        return { ...state, choice, phase: 'ready', preview: event.preview }
      }
      case 'previewFailed':
        if (phase !== 'loading' || event.token !== state.token) return state
        return { ...state, phase: 'error', error: { step: 'preview', ...checkpointsFailureOf(event.failure) } }
      case 'choose': {
        if (!CHECKPOINTS_CHOICES.includes(event.choice) || event.choice === state?.choice) return state
        if (state.forkAllowed !== true && event.choice !== 'files') return state
        if (event.choice === 'both' && !checkpointsCanCombine(state.preview)) return state
        return checkpointsLayoutOf(state) === 'open' && phase !== 'working' ? { ...state, choice: event.choice } : state
      }
      case 'confirm': {
        const task = checkpointsConfirmTask(state)
        if (task === undefined) return state
        // 旧记录只允许分叉。即便失败后重试，也不能带回打开时默认的组合操作。
        return { ...state, choice: task === 'fork' ? 'fork' : state.choice, phase: 'working', task, from: checkpointsLayoutOf(state), error: undefined }
      }
      case 'succeeded':
        if (phase !== 'working' || event.token !== state.token) return state
        if (event.step === 'restore' && (state.task === 'restore' || state.task === 'both')) {
          return state.task === 'both' ? { ...state, restored: event.result } : { ...state, phase: 'done', restored: event.result }
        }
        if (event.step === 'fork' && (state.task === 'fork' || state.task === 'both')) return CHECKPOINTS_DIALOG_CLOSED
        return state
      case 'failed':
        if (phase !== 'working' || event.token !== state.token) return state
        return { ...state, ...(event.childId ? { childId: event.childId } : {}), phase: 'error', error: { step: event.step, ...checkpointsFailureOf(event.failure) } }
      case 'undo':
        if (!checkpointsCanUndo(state)) return state
        return { ...state, phase: 'working', task: 'undo', undoTarget: event.target, from: checkpointsLayoutOf(state), error: undefined }
      case 'undone':
        if (phase !== 'working' || state.task !== 'undo' || event.token !== state.token) return state
        // 旧宿主可能在成功响应里返回未撤销项。保留原撤销点的选择，不把跳过当成全部完成。
        if (event.result?.skipped?.length) {
          return { ...state, phase: 'error', error: { step: 'undo', reason: 'undo-incomplete', ...checkpointsFailureData(event.result) } }
        }
        return { ...state, phase: 'done', undone: event.result }
      case 'close':
        return phase === 'working' ? state : CHECKPOINTS_DIALOG_CLOSED
      default:
        return state
    }
  }

  /** 正在做某件事时主按钮上的字。 */
  function checkpointsBusyLabel(state) {
    if (state.task === 'undo') return 'checkpoints.working.undo'
    if (state.task === 'fork' || (state.task === 'both' && state.restored !== undefined)) return 'checkpoints.working.fork'
    return 'checkpoints.working.restore'
  }

  /**
   * 弹窗这一刻要显示什么（组件只照着渲染）：撤销那一行、三个选项、正文（正在算、文件列表、
   * 结果、错误、说明）、底部的说明和按钮。按钮的 action 是组件要做的动作：close、confirm、
   * undo、retryPreview（重新打开去算文件列表）。纯函数。
   * @param {object} state reduceDialog 的状态（不是 closed）。
   * @param {{undo?: object | null, now: number, cwd?: string, home?: string, maxFileMB?: number}} context 数据层里这个会话最新的 undo、现在的时间、会话目录、宿主家目录、单个文件的上限。
   * @returns {{undoLine?: object, options?: object[], body: object[], footerNote?: string, buttons: object[]}} 显示用的描述。
   */
  function checkpointsDialogView(state, { undo, now, cwd, home, maxFileMB } = {}) {
    const working = state.phase === 'working'
    const layout = checkpointsLayoutOf(state)
    const combined = checkpointsCanCombine(state.preview)
    const options = restoreOptions().filter(item => combined || item.id !== 'both')
    const option = options.find(item => item.id === state.choice) ?? options[0]
    const view = { undoLine: undefined, options: undefined, body: [], footerNote: undefined, buttons: [] }
    const button = (id, label, variant, action, disabled = false) => ({ id, label, variant, action, disabled })
    const skippedBlock = (skipped, kind) => ({
      kind: 'skipped', title: { key: kind === 'undo' ? 'checkpoints.result.notUndoneTitle' : 'checkpoints.result.skippedTitle' },
      rows: skipped.map(item => fileRowView({ path: item?.path, action: 'skip', reason: item?.reason }, { maxFileMB, undo: kind === 'undo' })),
    })
    const resultBody = (result, kind) => {
      const skipped = Array.isArray(result?.skipped) ? result.skipped : []
      const body = [{ kind: 'result', tone: 'success', text: checkpointsResultLine(result, kind) }]
      if (skipped.length > 0) body.push(skippedBlock(skipped, kind))
      if (kind === 'restore' && result?.afterIncomplete === true) body.push({ kind: 'note', tone: 'warning', text: { key: 'checkpoints.result.afterIncomplete' } })
      return body
    }

    if (CHECKPOINTS_FORK_ONLY.has(state.error?.reason) && state.error.step !== 'undo') {
      const unverified = state.error.reason === 'root-unverified'
      const line = !unverified && undoLine(undo, now)
      if (line) view.undoLine = { text: line, disabled: false, working: false }
      const text = unverified && state.forkAllowed ? { key: 'checkpoints.reason.forkOnly' } : checkpointsReasonText(state.error)
      view.body.push({ kind: 'result', tone: 'error', text })
      view.buttons.push(button('cancel', 'checkpoints.button.cancel', state.forkAllowed ? 'ghost' : 'primary', 'close'))
      if (state.forkAllowed) view.buttons.push(button('primary', 'checkpoints.button.fork', 'primary', 'confirm'))
      return view
    }

    if (layout === 'open') {
      const line = undoLine(undo, now)
      if (line !== undefined) view.undoLine = { text: line, disabled: working, working: working && state.task === 'undo' }
      view.options = options.map(item => {
        const noFork = item.forks && state.forkAllowed !== true
        let hint = noFork ? 'checkpoints.option.noFork' : item.hint
        let params
        if (item.id === 'fork' && !noFork && state.preview?.forkCwd) {
          hint = 'checkpoints.option.forkAt'
          const { forkCwd } = state.preview
          const relative = home && home !== '/' ? workbenchPathBelow(home, forkCwd) : undefined
          params = { cwd: relative === undefined ? forkCwd : ['~', ...relative].join('/') }
        } else if (item.id === 'files' && !combined && state.preview?.root) {
          hint = state.preview.kind === 'git' ? 'checkpoints.option.repoAt' : 'checkpoints.option.filesAt'
          params = { cwd: state.preview.root }
        }
        return {
          id: item.id, label: item.label, selected: item.id === state.choice, disabled: working || noFork,
          hint, params,
        }
      })
      if (option.restoresFiles) {
        if (state.phase === 'error') {
          // 有自己词条的原因单独成句；只有错误码或原文的（failed 之类）前面写「无法计算将变更的文件：」。
          const reason = checkpointsReasonText(state.error)
          const standalone = 'key' in reason && !reason.key.startsWith('checkpoints.cause.')
          view.body.push({ kind: 'result', tone: 'error', text: standalone ? reason : { key: 'checkpoints.error.preview', params: { reason } } })
        } else if (state.preview === undefined) {
          view.body.push({ kind: 'loading', text: { key: 'checkpoints.loading' } })
        } else {
          const summary = summaryOf(state.preview)
          const rows = state.preview.files.map(file => fileRowView(file, { maxFileMB }))
          view.body.push(summary.total === 0
            ? { kind: 'note', tone: 'info', text: { key: state.preview.kind === 'files' ? 'checkpoints.files.noneRecorded' : 'checkpoints.files.none' } }
            : { kind: 'files', summary, rows })
          for (const note of noteLines(state.preview, { cwd })) view.body.push({ kind: 'note', tone: note.tone, text: { key: note.key, params: note.params } })
          view.footerNote = 'checkpoints.footer'
        }
      }
      view.buttons.push(button('cancel', 'checkpoints.button.cancel', 'ghost', 'close', working))
      if (working) {
        view.buttons.push(button('primary', checkpointsBusyLabel(state), 'primary', 'confirm', true))
      } else if (state.phase === 'error' && option.restoresFiles && !CHECKPOINTS_FINAL_REASONS.has(state.error?.reason)) {
        view.buttons.push(button('retry', 'checkpoints.button.retry', 'primary', 'retryPreview'))
      } else {
        view.buttons.push(button('primary', restoreButtonLabel(option.id), 'primary', 'confirm', checkpointsConfirmTask(state) === undefined))
      }
      return view
    }

    if (layout === 'done') {
      if (state.undone !== undefined) {
        view.body = resultBody(state.undone, 'undo')
        view.buttons.push(button('done', 'checkpoints.button.done', 'primary', 'close'))
        return view
      }
      view.body = resultBody(state.restored, 'restore')
      if (state.restored?.undoId !== undefined) {
        view.body.push({ kind: 'note', tone: 'info', text: { key: 'checkpoints.result.undoHint' } })
        view.buttons.push(button('undo', working ? 'checkpoints.working.undo' : 'checkpoints.button.undo', 'ghost', 'undo', working))
      }
      view.buttons.push(button('done', 'checkpoints.button.done', 'primary', 'close', working))
      return view
    }

    // 'result'：恢复、分叉、撤销失败；「两样都做」恢复完了正在分叉（只在按钮上写「正在分叉…」）。已经恢复了的先写结果。
    if (state.restored !== undefined) view.body.push(...resultBody(state.restored, 'restore'))
    const closeLabel = state.restored === undefined ? 'checkpoints.button.cancel' : 'checkpoints.button.done'
    if (working) {
      view.buttons.push(button('cancel', closeLabel, 'ghost', 'close', true))
      view.buttons.push(button('primary', checkpointsBusyLabel(state), 'primary', 'confirm', true))
      return view
    }
    const step = state.error?.step
    const skipped = step === 'fork' ? undefined : state.error?.skipped
    const receipt = state.error?.receiptError
    if (skipped?.length || receipt) {
      if (skipped?.length) view.body.push({ kind: 'result', tone: 'error', text: checkpointsResultLine(state.error, step) })
      if (receipt) {
        const key = receipt.reason === 'write-failed' ? 'checkpoints.issue.checkDisk' : CHECKPOINTS_SKIP_TAGS[receipt.reason]
        const text = { key: 'checkpoints.issue.record', params: { path: receipt.path, reason: { key } } }
        view.body.push({ kind: 'result', tone: 'error', text })
      }
      if (skipped?.length) view.body.push(skippedBlock(skipped, step))
    } else if (step !== 'fork' && state.error?.operation !== undefined) {
      // 写回做到一半失败（宿主答 failed，带 operation、changed、错误码）：整行由 checkpointsInterruptedLine 写。
      // 改过（或可能改过）文件的恢复写「可撤销」（结果视图里没有撤销按钮）；撤销有「重试」；
      // 宿主确知一个都没改（changed 是空数组）时才写「文件没有改动」，不知道改了哪些（null）时不写。
      view.body.push({ kind: 'result', tone: 'error', text: checkpointsInterruptedLine(state.error) })
      const untouched = Array.isArray(state.error.changed) && state.error.changed.length === 0
      const note = untouched ? 'checkpoints.error.untouched' : state.error.operation === 'restore' ? 'checkpoints.result.undoHint' : undefined
      if (note !== undefined) view.body.push({ kind: 'note', tone: 'info', text: { key: note } })
    } else {
      const errorKey = step === 'undo' ? 'checkpoints.error.undo' : step === 'fork' ? 'checkpoints.error.fork' : 'checkpoints.error.restore'
      // 撤销时的 no-checkpoint 是「恢复前」检查点不在了（另一个窗口先撤销了），不是这一轮没有检查点。
      const reason = step === 'undo' && state.error?.reason === 'no-checkpoint' ? { key: 'checkpoints.reason.noUndo' } : checkpointsReasonText(state.error)
      view.body.push({ kind: 'result', tone: 'error', text: { key: errorKey, params: { reason } } })
      if (step !== 'fork' && CHECKPOINTS_UNTOUCHED_REASONS.has(state.error?.reason)) {
        view.body.push({ kind: 'note', tone: 'info', text: { key: 'checkpoints.error.untouched' } })
      }
    }
    if (step === 'undo' && !receipt && state.error?.undoPointError !== undefined) {
      // 宿主没能把撤销进度记进撤销点：再撤销时多半答「恢复后工作区已有改动」。
      view.body.push({ kind: 'note', tone: 'warning', text: { key: 'checkpoints.error.undoPointUnsaved', params: { detail: checkpointsDetailOf(state.error.undoPointError) } } })
    }
    if (step !== 'fork' && CHECKPOINTS_FINAL_REASONS.has(state.error?.reason)) {
      view.buttons.push(button('cancel', closeLabel, 'primary', 'close'))
      return view
    }
    view.buttons.push(button('cancel', closeLabel, 'ghost', 'close'))
    if (step === 'restore' && state.error.undoId) view.buttons.push(button('undo', 'checkpoints.button.undo', 'ghost', 'undo'))
    view.buttons.push(button('retry', 'checkpoints.button.retry', 'primary', step === 'undo' ? 'undo' : checkpointsNeedsPreview(state.error) ? 'retryPreview' : 'confirm'))
    return view
  }

  // ---------- 数据层 ----------

  /** list 的缓存时长（毫秒）：同一个会话 5 秒内不重读。 */
  const CHECKPOINTS_LIST_TTL_MS = 5000

  /** 路由前缀（和 DSH 网页端同源，带登录 cookie）。 */
  const CHECKPOINTS_ROUTE = 'api/dsh-workbench.checkpoints.'

  /** 异常的文字。 */
  function checkpointsErrorMessage(error) {
    return error instanceof Error ? error.message : String(error)
  }

  /** 是不是普通对象。 */
  function checkpointsIsObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
  }

  /** list 的回答里一条记录是否合格（宿主写坏了的跳过，不让整个会话读不出来）。 */
  function checkpointsEntryOk(entry) {
    return checkpointsIsObject(entry) && Number.isSafeInteger(entry.turn) && Number.isSafeInteger(entry.seq)
      && Number.isFinite(entry.time) && (entry.kind === 'git' || entry.kind === 'files')
  }

  function checkpointsUndoId(value) {
    return typeof value?.undoId === 'string' && value.undoId.length > 0 ? { undoId: value.undoId } : {}
  }

  /** 各路由成功回答的字段核对（wire 边界）：过了返回整理后的回答，不过返回 undefined。 */
  const CHECKPOINTS_ADOPT = {
    list(body) {
      if (typeof body.eligible !== 'boolean' || typeof body.full !== 'boolean' || !Array.isArray(body.entries)) return undefined
      const undo = checkpointsIsObject(body.undo) && Number.isFinite(body.undo.time) ? { time: body.undo.time, turn: body.undo.turn, ...checkpointsUndoId(body.undo) } : null
      return { ok: true, eligible: body.eligible, full: body.full, entries: body.entries.filter(checkpointsEntryOk), undo }
    },
    preview(body) {
      if (typeof body.root !== 'string' || typeof body.cwdInside !== 'boolean' || (body.kind !== 'git' && body.kind !== 'files')) return undefined
      if (!Array.isArray(body.files) || !Number.isSafeInteger(body.total) || typeof body.truncated !== 'boolean') return undefined
      const { files, manifest } = body
      const incomplete = { ok: false, reason: 'preview-incomplete' }
      if (body.truncated || body.total !== files.length || files.some(file =>
        !checkpointsIsObject(file) || !file.path || typeof file.path !== 'string' || !['delete', 'restore', 'skip'].includes(file.action))) return incomplete
      if (manifest !== undefined) {
        const changes = files.filter(file => file.action !== 'skip')
        if (!Array.isArray(manifest) || changes.length !== manifest.length || manifest.some((item, index) =>
          item?.path !== changes[index].path || !item.after || (item.after.kind === 'absent') !== (changes[index].action === 'delete'))) return incomplete
      }
      const notes = Array.isArray(body.notes) ? body.notes.filter(note => typeof note === 'string') : []
      const preview = { ok: true, root: body.root, cwdInside: body.cwdInside, kind: body.kind, files, total: body.total, truncated: body.truncated, notes }
      for (const key of ['version', 'cwd', 'forkCwd']) if (typeof body[key] === 'string') preview[key] = body[key]
      if (typeof body.separateFork === 'boolean') preview.separateFork = body.separateFork
      if (Array.isArray(body.uncovered)) preview.uncovered = body.uncovered.filter(folder => typeof folder === 'string')
      if (Array.isArray(body.manifest)) preview.manifest = body.manifest
      if (body.counts) preview.counts = body.counts
      return preview
    },
    restore(body) {
      if (!Number.isSafeInteger(body.restored) || !Array.isArray(body.skipped)) return undefined
      const adopted = { ok: true, ...checkpointsUndoId(body), restored: body.restored, skipped: body.skipped.filter(item => checkpointsIsObject(item) && typeof item.path === 'string') }
      return body.afterIncomplete === true ? { ...adopted, afterIncomplete: true } : adopted
    },
    config(body) {
      return checkpointsIsObject(body.config) ? { ok: true, config: body.config } : undefined
    },
  }

  /** 回答里的错误码和参数：errorCode 要是字符串，参数只留字符串和数字；不合格时答 {}。 */
  function checkpointsCauseData(source) {
    if (typeof source?.errorCode !== 'string') return {}
    const params = Object.entries(checkpointsIsObject(source.errorParams) ? source.errorParams : {})
      .filter(([, value]) => typeof value === 'string' || typeof value === 'number')
    return { errorCode: source.errorCode, ...(params.length === 0 ? {} : { errorParams: Object.fromEntries(params) }) }
  }

  /**
   * 失败回答里的数据字段：核过类型才留，类型不对的丢掉。errorCode、errorParams 是
   * 原因的错误码和参数，detail 是网页端记下的原文，cwd 是 not-in-repo 的工作目录；operation 是 'restore' 或 'undo' 时才和 changed 一起留，changed 是数组
   * 时只留字符串，不是数组（宿主答 null，不知道改了哪些）时为 null；撤销做了一部分时的 restored、skipped
   * 照 restore 的成功回答核；undoPointError 是撤销没做完时撤销进度没存上的错误码和参数。
   * @param {unknown} source 宿主的失败回答，或数据层整理过的失败。
   * @returns {{errorCode?: string, errorParams?: object, detail?: string, cwd?: string, undoPointError?: object, operation?: 'restore' | 'undo', changed?: string[] | null, restored?: number, skipped?: object[]}} 数据字段。
   */
  function checkpointsFailureData(source) {
    const data = {}
    if (!checkpointsIsObject(source)) return data
    Object.assign(data, checkpointsCauseData(source))
    if (typeof source.detail === 'string') data.detail = source.detail
    if (typeof source.cwd === 'string') data.cwd = source.cwd
    const undoPointError = checkpointsCauseData(source.undoPointError)
    if (undoPointError.errorCode !== undefined) data.undoPointError = undoPointError
    const receipt = source.receiptError
    if (typeof receipt?.path === 'string' && ['disk-full', 'permission-denied', 'file-busy', 'write-failed'].includes(receipt.reason)) {
      data.receiptError = { path: receipt.path, reason: receipt.reason }
    }
    if (source.operation === 'restore' || source.operation === 'undo') {
      data.operation = source.operation
      data.changed = Array.isArray(source.changed) ? source.changed.filter(path => typeof path === 'string') : null
    }
    const partial = CHECKPOINTS_ADOPT.restore(source)
    if (partial !== undefined) {
      data.restored = partial.restored
      data.skipped = partial.skipped
      if (partial.undoId) data.undoId = partial.undoId
    }
    return data
  }

  /**
   * 客户端的数据层：宿主是真身，这里是缓存加订阅。所有调用的失败统一成 { ok: false, reason,
   * message } 加回答里的数据字段（checkpointsFailureData）：fetch 抛错是
   * 'disconnected'，回答不是接口里的样子是 'failed'，HTTP 状态码同时记进 message 和 detail。
   * message 只供排查，界面上的句子由 checkpointsReasonText 写。list 每个会话缓存 5 秒；invalidate 作废（不清掉上一份，
   * 入口照旧显示），有入口挂着的会话马上重读，作废前发出的请求的回答丢掉（可能早于恢复）。
   * restore、undo 之后不论成败都作废那个会话（失败多半是另一个窗口先恢复或撤销了，undo
   * 那一行要跟着变）。preview 答 expired 时记下这一轮，入口跟着置灰。
   * @param {(input: string, init?: object) => Promise<{status: number, json: () => Promise<unknown>}>} fetchImpl fetch（测试注入假的）。
   * @param {{now?: () => number, ttlMs?: number}} [options] 时钟和缓存时长（测试注入）。
   * @returns {object} 数据层：list、peek、watch、subscribe、invalidate、preview、restore、undo、config.read/write/peek。
   */
  function createCheckpointsApi(fetchImpl, { now = () => Date.now(), ttlMs = CHECKPOINTS_LIST_TTL_MS } = {}) {
    /** 会话 id → 快照 { value?, error?, expired }：内容变了才换对象，订阅者按身份比较。 */
    const states = new Map()
    /** 会话 id → 上一次 list 的回答（成功或失败）和读到的时间。 */
    const answers = new Map()
    /** 会话 id → 在路上的 list 请求。 */
    const pending = new Map()
    /** 会话 id → 挂着的入口数。 */
    const watchers = new Map()
    const listeners = new Set()
    let configValue
    const setState = (sessionId, patch) => {
      const previous = states.get(sessionId) ?? { value: undefined, error: undefined, expired: new Set() }
      states.set(sessionId, { ...previous, ...patch })
      for (const listener of listeners) listener()
    }

    /** 发一个请求，回答统一成接口里的成功或失败。 */
    const call = async (route, method, body) => {
      let response
      try {
        response = await fetchImpl(CHECKPOINTS_ROUTE + route, {
          method,
          credentials: 'same-origin',
          ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        })
      } catch (error) {
        return { ok: false, reason: 'disconnected', message: checkpointsErrorMessage(error) }
      }
      let parsed
      try {
        parsed = await response.json()
      } catch {
        // 回答不是 JSON（路由不在时 DSH 的 404 页、登录过期的 401 这类）：按下面的 HTTP 状态码报。
        parsed = undefined
      }
      const status = `HTTP ${response.status}`
      if (checkpointsIsObject(parsed) && parsed.ok === false && typeof parsed.reason === 'string' && parsed.reason !== '') {
        const message = typeof parsed.message === 'string' && parsed.message !== '' ? parsed.message : status
        return { ok: false, reason: parsed.reason, message, ...checkpointsFailureData(parsed) }
      }
      if (checkpointsIsObject(parsed) && parsed.ok === true) {
        const name = route.split('?')[0]
        const adopted = CHECKPOINTS_ADOPT[name === 'undo' ? 'restore' : name](parsed)
        if (adopted !== undefined) return adopted
      }
      return { ok: false, reason: 'failed', message: status, detail: status }
    }

    const list = (sessionId) => {
      const answer = answers.get(sessionId)
      if (answer !== undefined && now() - answer.at < ttlMs) return Promise.resolve(answer.result)
      const inFlight = pending.get(sessionId)
      if (inFlight !== undefined) return inFlight
      const request = call(`list?sessionId=${encodeURIComponent(sessionId)}`, 'GET').then(result => {
        // 作废之后（pending 被换掉）才到的回答可能早于那次恢复，丢掉。
        if (pending.get(sessionId) !== request) return result
        pending.delete(sessionId)
        answers.set(sessionId, { at: now(), result })
        const previous = states.get(sessionId)
        if (result.ok) {
          const { ok, ...value } = result
          if (JSON.stringify(previous?.value) !== JSON.stringify(value) || previous?.error !== undefined) setState(sessionId, { value, error: undefined })
        } else {
          const error = checkpointsFailureOf(result)
          if (JSON.stringify(previous?.error) !== JSON.stringify(error)) setState(sessionId, { error })
        }
        return result
      })
      pending.set(sessionId, request)
      return request
    }

    const invalidate = (sessionId) => {
      const ids = sessionId === undefined ? [...new Set([...answers.keys(), ...pending.keys(), ...watchers.keys()])] : [sessionId]
      for (const id of ids) {
        answers.delete(id)
        pending.delete(id)
        if ((watchers.get(id) ?? 0) > 0) void list(id)
      }
    }

    const markExpired = (sessionId, turn, expired) => {
      const current = states.get(sessionId)?.expired ?? new Set()
      if (current.has(turn) === expired) return
      const next = new Set(current)
      if (expired) next.add(turn)
      else next.delete(turn)
      setState(sessionId, { expired: next })
    }

    return {
      list,
      invalidate,
      /** 这个会话现在的快照（没读过时 undefined）；内容没变时是同一个对象。 */
      peek: (sessionId) => states.get(sessionId),
      /** 有入口挂在这个会话上：缓存过期了就读一次；返回撤销函数。 */
      watch(sessionId) {
        watchers.set(sessionId, (watchers.get(sessionId) ?? 0) + 1)
        void list(sessionId)
        return () => {
          const count = (watchers.get(sessionId) ?? 1) - 1
          if (count > 0) watchers.set(sessionId, count)
          else watchers.delete(sessionId)
        }
      },
      subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      async preview(sessionId, turn) {
        const result = await call('preview', 'POST', { sessionId, turn })
        if (result.ok || result.reason === 'expired') markExpired(sessionId, turn, !result.ok)
        return result
      },
      async restore(sessionId, turn, version, cwd, manifest, fork) {
        const result = await call('restore', 'POST', { sessionId, turn, version, cwd, manifest, ...(fork ? { fork: true } : {}) })
        invalidate(sessionId)
        return result
      },
      async undo(sessionId, undoId) {
        const result = await call('undo', 'POST', { sessionId, undoId })
        invalidate(sessionId)
        return result
      },
      config: {
        async read() {
          const result = await call('config', 'GET')
          if (result.ok) configValue = result.config
          return result
        },
        async write(config, base) {
          const result = await call('config', 'POST', base ? { config, base } : config)
          if (result.ok) configValue = result.config
          return result
        },
        /** 上一次读到或写成的配置（没有时 undefined）。 */
        peek: () => configValue,
      },
    }
  }

  /**
   * sessionStatus 两个快照之间结束了运行的会话（running 由真变假，或从快照里消失）：它们
   * 刚结束一轮，list 要作废重读。纯函数。
   * @param {Map<string, {running?: boolean}> | null | undefined} prev 上一个快照。
   * @param {Map<string, {running?: boolean}>} next 当前快照。
   * @returns {string[]} 会话 id。
   */
  function checkpointsStoppedSessions(prev, next) {
    if (!(prev instanceof Map) || !(next instanceof Map)) return []
    const stopped = []
    for (const [sessionId, status] of prev) if (status?.running === true && next.get(sessionId)?.running !== true) stopped.push(sessionId)
    return stopped
  }

  /**
   * 看着会话状态，一轮结束就作废那个会话的 list；返回停止函数。
   * @param {{getSnapshot: () => Map<string, object>, subscribe: (listener: () => void) => () => void, onStopped: (sessionId: string) => void}} deps 会话状态（ctx.uiSession.sessionStatus）和回调。
   * @returns {() => void} 停止函数。
   */
  function startCheckpointsRunWatcher(deps) {
    let prev = deps.getSnapshot()
    return deps.subscribe(() => {
      const next = deps.getSnapshot()
      for (const sessionId of checkpointsStoppedSessions(prev, next)) deps.onStopped(sessionId)
      prev = next
    })
  }

  // ---------- 恢复、撤销和分叉 ----------

  /**
   * 分叉出新会话、切过去、清掉继承来的排队消息，不重发（输入框留空），在新会话的输入框上方
   * 提示。依赖全部注入，测试用假的。分叉失败（fork、持有子会话、等它就绪）抛出，
   * 调用方写在弹窗里；排队消息清不掉不抛：子会话已经打开，在它的输入框上方报错。
   * @param {object} deps 依赖：fork、using、openSession、inputFor、t、warn；可选 inboxWaitMs。
   * @param {{sessionId: string, atSeq: number, turn: number, childId?: string, onCreated?: (id: string) => void, restored?: {restored: number, skipped: object[], afterIncomplete?: true}}} request 源会话、分叉点、轮次号、重试时沿用的子会话、创建回调和恢复结果。
   * @returns {Promise<{outcome: 'forked' | 'queue-failed', childId: string}>} 结局。
   * @throws {Error} 分叉失败时。
   */
  async function checkpointsForkSession(deps, request) {
    let childId = request.childId
    if (childId === undefined) {
      // 子会话创建后，挂接工作区或更新标题仍可能失败。创建时就记下 ID 供重试。
      const onCreated = id => { childId = id; request.onCreated?.(id) }
      const created = await deps.fork({ sessionId: request.sessionId, atSeq: request.atSeq, increaseTitle: true, onCreated })
      if (childId === undefined) onCreated(created)
    }
    return deps.using(childId, { source: 'workbenchCheckpoints' }, async reference => {
      await reference.ready
      deps.openSession(childId)
      let outcome = 'forked'
      let level = 'info'
      const notices = [checkpointsForkNotice(request.turn, request.restored)]
      for (const [reason, key] of [
        ['missing-original', 'checkpoints.notice.missingOriginal'],
        ['pending-write', 'checkpoints.notice.pendingWrite'],
        ['missing-turn', 'checkpoints.notice.missingTurn'],
      ]) {
        const paths = request.restored?.skipped?.filter(item => item.reason === reason).map(item => item.path)
        if (paths?.length) notices.push({ key, params: { paths } })
      }
      try {
        await clearInheritedQueue(reference.binding.session, deps.inboxWaitMs ?? INBOX_WAIT_MS, deps.t)
      } catch (error) {
        outcome = 'queue-failed'
        level = 'error'
        if (request.restored === undefined) notices.length = 0
        notices.push(error?.code === 'queue-timeout'
          ? { key: 'checkpoints.notice.queueTimeout', params: { turn: String(request.turn) } }
          : { key: error?.code === 'queue-remove-refused' ? 'checkpoints.notice.queueFailed' : 'checkpoints.notice.queueUnknown',
              params: { turn: String(request.turn), reason: checkpointsErrorMessage(error) } })
      }
      try {
        deps.inputFor(reference.binding.ctx)?.notify(level, notices.map(notice => checkpointsSay(deps.t, notice)).join('\n'))
      } catch (error) {
        // 提示发不出去（conversation 服务没装上之类）不影响结果：会话已经分叉并切过去。
        deps.warn?.(`dsh-workbench/checkpoints: 显示分叉提示失败：${checkpointsErrorMessage(error)}`)
      }
      return { outcome, childId }
    })
  }

  /**
   * 点了主按钮或「撤销」之后的那串请求，结果按事件派发给 reduceDialog（组件卸载了派发也无害）。
   * 恢复失败不分叉；「两样都做」恢复成功后先派发 succeeded(restore) 再分叉；已经恢复过
   * （context.restored）时只分叉。
   * @param {'restore' | 'fork' | 'both' | 'undo'} task 要做的事（checkpointsConfirmTask 或 'undo'）。
   * @param {{token: number, sessionId: string, turn: number, atSeq: number, restored?: object}} context 弹窗的 token、坐标、分叉点、已经恢复过时的结果。
   * @param {{api: object, fork: object}} deps 数据层和 checkpointsForkSession 的依赖。
   * @param {(event: object) => void} dispatch 派发事件。
   * @returns {Promise<void>} 做完时。
   */
  async function runCheckpointsTask(task, context, deps, dispatch) {
    const { token, sessionId, turn } = context
    if (task === 'both' && !checkpointsCanCombine(context)) {
      dispatch({ type: 'failed', token, step: 'restore', failure: { reason: 'fork-directory' } })
      return
    }
    if (task === 'undo') {
      const result = await deps.api.undo(sessionId, context.restored?.undoId ?? context.undoId)
      dispatch(result.ok ? { type: 'undone', token, result } : { type: 'failed', token, step: 'undo', failure: result })
      return
    }
    let restored = context.restored
    if (task === 'restore' || (task === 'both' && restored === undefined)) {
      const result = await deps.api.restore(sessionId, turn, context.version, context.cwd, context.manifest, task === 'both')
      if (!result.ok) {
        dispatch({ type: 'failed', token, step: 'restore', failure: result })
        return
      }
      restored = { ...checkpointsUndoId(result), restored: result.restored, skipped: result.skipped, ...(result.afterIncomplete === true ? { afterIncomplete: true } : {}) }
      dispatch({ type: 'succeeded', token, step: 'restore', result: restored })
      if (task === 'restore') return
    }
    let childId = context.childId
    try {
      await checkpointsForkSession(deps.fork, { sessionId, atSeq: context.atSeq, turn, restored, childId, onCreated: id => { childId = id } })
    } catch (error) {
      // DSH 分叉接口抛出的原文：弹窗原样附在「分叉失败：」后面。
      const detail = checkpointsErrorMessage(error)
      dispatch({ type: 'failed', token, step: 'fork', ...(childId ? { childId } : {}), failure: { reason: 'failed', message: detail, detail } })
      return
    }
    dispatch({ type: 'succeeded', token, step: 'fork' })
  }

  // ---------- 行配置（宿主是真身） ----------

  /** 配置页里能改的数字（waitSeconds 不在页上，保存时原样带回去）。 */
  const CHECKPOINTS_NUMBER_FIELDS = ['keepDays', 'maxStoreMB', 'maxFileMB']

  /**
   * 配置 → 配置页的草稿（数字变成输入框里的文字；读到的配置里缺的数字是空串，保存前要填）。纯函数。
   * @param {object} config 宿主的配置。
   * @returns {{keepDays: string, maxStoreMB: string, maxFileMB: string, skipPresets: string[]}} 草稿。
   */
  function checkpointsConfigDraft(config) {
    const draft = { skipPresets: Array.isArray(config?.skipPresets) ? config.skipPresets.filter(item => typeof item === 'string') : [] }
    for (const field of CHECKPOINTS_NUMBER_FIELDS) draft[field] = Number.isFinite(config?.[field]) ? String(config[field]) : ''
    return draft
  }

  /**
   * 草稿 → 要 POST 的整份配置：数字要是正整数（不合格的列在 invalid 里，不能保存），别的字段
   * 照读到的原样带回去（POST 体是整份配置，宿主缺字段答 400）。纯函数。
   * @param {object} loaded 读到的配置。
   * @param {{keepDays: string, maxStoreMB: string, maxFileMB: string, skipPresets: string[]}} draft 草稿。
   * @returns {{config: object, invalid: string[]}} 整份配置和不合格的字段名。
   */
  function checkpointsConfigFromDraft(loaded, draft) {
    const config = { ...loaded, skipPresets: [...draft.skipPresets] }
    const invalid = []
    for (const field of CHECKPOINTS_NUMBER_FIELDS) {
      const text = String(draft[field] ?? '').trim()
      const value = /^\d+$/.test(text) ? Number(text) : Number.NaN
      if (Number.isSafeInteger(value) && value > 0) config[field] = value
      else invalid.push(field)
    }
    return { config, invalid }
  }

  /**
   * 配置页里勾上、取消一个预设。纯函数。
   * @param {string[]} presets 现在勾上的预设。
   * @param {string} id 点的预设。
   * @returns {string[]} 新的勾选。
   */
  function checkpointsTogglePreset(presets, id) {
    return presets.includes(id) ? presets.filter(item => item !== id) : [...presets, id]
  }

  // ---------- 界面 ----------

  /**
   * 把纯函数给的 { key, params } 或 { text } 过词典。参数可以是 { key } 或 { text }（先过词典），也可以是
   * 字符串数组（用词典的 checkpoints.listSeparator 连起来：中文「、」，英文「, 」）。
   * @param {(key: string, params?: Record<string, string>) => string} t 词典（DSH 的 locale.bind）。
   * @param {{key: string, params?: Record<string, unknown>} | {text: string} | undefined} view 纯函数给的文字。
   * @returns {string} 界面上的文字。
   */
  function checkpointsSay(t, view) {
    if (view === undefined) return ''
    if ('text' in view) return view.text
    const params = {}
    for (const [name, value] of Object.entries(view.params ?? {})) {
      if (Array.isArray(value)) params[name] = value.join(t('checkpoints.listSeparator'))
      else params[name] = typeof value === 'object' ? checkpointsSay(t, value) : value
    }
    return t(view.key, params)
  }

  /** 订阅数据层里一个会话的快照，并在挂着时让数据层读它的 list。 */
  function useCheckpointsList(api, sessionId) {
    const state = React.useSyncExternalStore(api.subscribe, () => api.peek(sessionId))
    useEffect(() => api.watch(sessionId), [api, sessionId])
    return state
  }

  /**
   * 一个入口：按钮（图标排里的图标，或轮次末尾的小按钮）加它的弹窗。弹窗状态在这个组件里，
   * 入口置灰也不卸载它；请求的结果按事件派发。分叉会切走主对话区，组件跟着卸载也无害
   * （那时只剩分叉这一步，提示发在新会话里）。
   * @param {object} props app、api、variant（'icon' | 'button'）、会话 id、这一轮的坐标和提问、会话是否在运行、能不能分叉、会话目录。
   * @returns {unknown} React 节点。
   */
  function CheckpointsEntry({ app, api, variant, sessionId, target, question, running, forkAllowed, cwd }) {
    const t = app.t
    const listState = useCheckpointsList(api, sessionId)
    const [dialog, dispatch] = React.useReducer(reduceDialog, CHECKPOINTS_DIALOG_CLOSED)
    const tokenRef = useRef(0)
    const availability = checkpointsEntryView(listState, { turn: target.turn, seq: target.seq, running })
    const blocked = !availability.ok
    const label = t('checkpoints.action')
    const forkSeq = target.seq ?? (availability.ok ? availability.entry.seq : undefined)
    const canFork = forkAllowed === true && Number.isSafeInteger(forkSeq) && forkSeq > 0
    const openDialog = () => {
      tokenRef.current += 1
      const token = tokenRef.current
      dispatch({ type: 'open', token, target: { sessionId, turn: target.turn }, forkAllowed: canFork })
      void api.list(sessionId)
      // 文件列表等配置一起到再画：不能恢复的大文件标签要写单个文件的上限（maxFileMB）。config.read 不抛错。
      const configReady = api.config.peek() === undefined ? api.config.read() : undefined
      void Promise.all([api.preview(sessionId, target.turn), configReady]).then(([result]) => {
        dispatch(result.ok ? { type: 'previewed', token, preview: result } : { type: 'previewFailed', token, failure: result })
      })
    }
    const start = (task, undoId) => {
      const { version, cwd, manifest, separateFork, forkCwd, notes } = dialog.preview ?? {}
      const context = { token: tokenRef.current, sessionId, turn: target.turn, atSeq: forkSeq - 1, restored: dialog.restored, childId: dialog.childId, version, cwd, manifest, separateFork, forkCwd, notes, undoId }
      void runCheckpointsTask(task, context, { api, fork: rerunDepsOf(app) }, dispatch)
    }
    const act = (action) => {
      if (action === 'close') {
        dispatch({ type: 'close' })
      } else if (action === 'retryPreview') {
        openDialog()
      } else if (action === 'undo') {
        if (reduceDialog(dialog, { type: 'undo' }) === dialog) return
        // 失败后列表会重读。连旧版无标识的选择也要保留，不能误撤销新点。
        const selected = dialog.undoTarget ?? { undoId: dialog.error?.undoId ?? listState?.value?.undo?.undoId }
        dispatch({ type: 'undo', target: selected })
        start('undo', selected.undoId)
      } else if (action === 'confirm') {
        const task = checkpointsConfirmTask(dialog)
        if (task === undefined) return
        dispatch({ type: 'confirm' })
        start(task)
      }
    }
    const hint = blocked ? availability : availability.entry
    const tooltip = hint.reason ? checkpointsSay(t, checkpointsReasonText(hint)) : label
    const onClick = blocked ? undefined : openDialog
    const icon = h(ui.IconClockOutlineRegular, { size: 14 })
    const trigger = variant === 'icon'
      ? h(ui.Tooltip, { label: tooltip, side: 'bottom' },
        h('button', {
          type: 'button', className: 'dwb-cp-act', 'aria-label': label,
          'aria-disabled': blocked || undefined, 'aria-haspopup': 'dialog', onClick,
        }, icon))
      : h(ui.Tooltip, { label: tooltip, side: 'bottom', disabled: !hint.reason },
        h(ui.Button, {
          variant: 'ghost', size: 'sm', className: 'dwb-cp-tailbtn', icon,
          'aria-disabled': blocked || undefined, 'aria-haspopup': 'dialog', onClick,
        }, label))
    return h(Fragment, null,
      trigger,
      dialog.phase === 'closed' ? null : h(CheckpointsDialog, {
        t, dialog, act, dispatch, subtitle: checkpointsSubtitle(target.turn, question),
        context: { undo: listState?.value?.undo ?? null, now: Date.now(), cwd, home: app.ctx.remote?.$host?.home, maxFileMB: api.config.peek()?.maxFileMB },
      }))
  }

  /** 弹窗：照 checkpointsDialogView 的描述渲染 ui.Modal（ui.Modal 自己 portal 到 body）。 */
  function CheckpointsDialog({ t, dialog, act, dispatch, subtitle, context }) {
    const view = checkpointsDialogView(dialog, context)
    const say = value => checkpointsSay(t, value)
    const footer = h('div', { className: 'dwb-cp-foot' },
      h('span', { className: 'dwb-cp-foot-note' }, view.footerNote === undefined ? null : t(view.footerNote)),
      ...view.buttons.map(item => h(ui.Button, {
        key: item.id, variant: item.variant === 'primary' ? 'primary' : 'outline', disabled: item.disabled,
        onClick: () => { act(item.action) },
      }, t(item.label))))
    return h(ui.Modal, {
      open: true, onClose: () => { act('close') }, closeLabel: t('checkpoints.close'),
      title: t('checkpoints.action'), description: say(subtitle), className: 'dwb-cp-modal', footer,
    },
    h('div', { className: 'dwb-cp-body' },
      view.undoLine === undefined ? null : h('div', { className: 'dwb-cp-undo' },
        h(ui.IconInfoOutlineRegular, { size: 14 }),
        h('span', null, say(view.undoLine.text)),
        h('button', {
          type: 'button', className: 'dwb-cp-link', disabled: view.undoLine.disabled, onClick: () => { act('undo') },
        }, t(view.undoLine.working ? 'checkpoints.working.undo' : 'checkpoints.button.undo'))),
      view.options === undefined ? null : h('div', { className: 'dwb-cp-options', role: 'radiogroup', 'aria-label': t('checkpoints.action') },
        view.options.map(option => h('label', {
          key: option.id, className: 'dwb-cp-opt', 'data-on': option.selected || undefined, 'data-disabled': option.disabled || undefined,
        },
        h('input', {
          type: 'radio', name: 'dwb-cp-choice', checked: option.selected, disabled: option.disabled,
          onChange: () => { dispatch({ type: 'choose', choice: option.id }) },
        }),
        h('span', { className: 'dwb-cp-opt-title' }, t(option.label)),
        h('span', { className: 'dwb-cp-opt-hint' }, t(option.hint, option.params))))),
      ...view.body.map((block, at) => h(CheckpointsBlock, { key: at, t, block }))))
  }

  const CHECKPOINTS_PAGE_SIZE = 50

  function CheckpointsBlock({ t, block }) {
    const [page, setPage] = useState(0)
    const say = value => checkpointsSay(t, value)
    const counts = ({ added, deleted }) => !added && !deleted ? null : h('span', { className: 'dwb-cp-counts' },
      h('span', { className: 'dwb-cp-add' }, `+${added}`),
      h('span', { className: 'dwb-cp-del' }, `−${deleted}`))
    if (block.kind === 'loading') {
      return h('div', { className: 'dwb-cp-line', role: 'status' }, h(ui.IconLoadingOutlineRegular, { size: 14 }), h('span', null, say(block.text)))
    }
    if (block.kind === 'files' || block.kind === 'skipped') {
      const { summary, rows } = block
      const title = summary ? t('checkpoints.files.title', { n: String(summary.total) }) : say(block.title)
      const pages = Math.ceil(rows.length / CHECKPOINTS_PAGE_SIZE)
      const current = Math.max(0, Math.min(page, pages - 1))
      const start = current * CHECKPOINTS_PAGE_SIZE
      const pageButton = (offset, label) => h(ui.Button, {
        size: 'sm', variant: 'ghost', disabled: current + offset < 0 || current + offset >= pages,
        onClick: () => setPage(current + offset),
      }, t(label))
      return h('div', { className: 'dwb-cp-files' },
        h('div', { className: 'dwb-cp-fh' },
          h('span', null, title),
          summary ? h('span', { className: 'dwb-cp-delete-total' }, t('checkpoints.files.deletions', { n: String(summary.deletions) })) : null,
          summary ? counts(summary) : null),
        h('ul', { key: start, className: 'dwb-cp-rows', tabIndex: 0, 'aria-label': title },
          rows.slice(start, start + CHECKPOINTS_PAGE_SIZE).map((row, at) => {
            const issue = !row.counts && row.tag.key !== 'checkpoints.tag.delete'
            return h('li', { key: at, className: 'dwb-cp-row', 'data-issue': issue || undefined },
              h(ui.FileTypeIcon, { path: row.path, size: 14 }),
              h('span', { className: 'dwb-cp-path' }, row.path),
              row.counts ? counts(row.counts) : null,
              h('span', { className: 'dwb-cp-tag' }, say(row.tag)))
          })),
        pages > 1 ? h('div', { className: 'dwb-cp-pages' },
          pageButton(-1, 'checkpoints.files.previous'),
          h('span', { role: 'status' }, t('checkpoints.files.page', { page: String(current + 1), pages: String(pages) })),
          pageButton(1, 'checkpoints.files.next')) : null)
    }
    if (block.kind === 'result') {
      return h('div', { className: 'dwb-cp-result', 'data-tone': block.tone, role: block.tone === 'error' ? 'alert' : 'status' },
        block.tone === 'error' ? h(ui.IconWarningOutlineRegular, { size: 16 }) : h(ui.IconCheckCircleOutlineRegular, { size: 16 }),
        h('span', null, say(block.text)))
    }
    return h('div', { className: 'dwb-cp-line', 'data-tone': block.tone },
      block.tone === 'warning' ? h(ui.IconWarningOutlineRegular, { size: 14 }) : h(ui.IconInfoOutlineRegular, { size: 14 }),
      h('span', null, say(block.text)))
  }

  /** 图标排条目：从 messageId 找这一轮，找不到不渲染。钩子都在提前返回之前调用。 */
  function CheckpointsAction(props) {
    const { app, api, sessionId, messageId, useChat, useSession, useAccess, useSessions } = props
    const target = useChat(snapshot => checkpointsTurnOf(snapshot, messageId), checkpointsSameTarget)
    const question = useChat(snapshot => (target === undefined ? '' : checkpointsQuestionOf(snapshot, target.turn)), Object.is)
    const running = useSession(session => session.running === true)
    const forkAllowed = useAccess('session/fork')
    const cwd = useSessions(state => state.byId[sessionId]?.cwd)
    const side = useSessions(state => state.byId[sessionId]?.origin === 'side')
    if (target === undefined || side) return null
    return h(CheckpointsEntry, { app, api, variant: 'icon', sessionId, target, question, running, forkAllowed, cwd })
  }

  /** 轮次末尾的小按钮：只给图标排不出现的已结束轮次；侧边对话不存检查点，不显示。钩子都在提前返回之前调用。 */
  function CheckpointsTail(props) {
    const { app, api, sessionId, turn, useChat, useSession, useAccess, useSessions } = props
    const target = checkpointsTailTarget(turn)
    const question = useChat(snapshot => (target === undefined ? '' : checkpointsQuestionOf(snapshot, target.turn)), Object.is)
    const running = useSession(session => session.running === true)
    const forkAllowed = useAccess('session/fork')
    const cwd = useSessions(state => state.byId[sessionId]?.cwd)
    const side = useSessions(state => state.byId[sessionId]?.origin === 'side')
    if (target === undefined || side) return null
    return h('div', { className: 'dwb-cp-tail' },
      h(CheckpointsEntry, { app, api, variant: 'button', sessionId, target, question, running, forkAllowed, cwd }))
  }

  /** 行配置页：保留天数、每个会话最多占用、每个文件最多保存（maxFileMB）、不保存这些预设的会话。 */
  function CheckpointsConfigPage({ app, api }) {
    const t = app.t
    const [loaded, setLoaded] = useState(undefined)
    const [draft, setDraft] = useState(undefined)
    const [presets, setPresets] = useState([])
    const [unavailable, setUnavailable] = useState(undefined)
    const [attempt, setAttempt] = useState(0)
    const [saving, setSaving] = useState(false)
    const [failed, setFailed] = useState(undefined)
    useEffect(() => {
      let live = true
      void (async () => {
        const result = await api.config.read()
        if (!live) return
        if (!result.ok) {
          setUnavailable(result.reason)
          return
        }
        setLoaded(result.config)
        setDraft(checkpointsConfigDraft(result.config))
        // 预设列表和系统通知的配置页同一个来源（智能体预设注册表）。
        const roster = await app.ctx.remote.agentPresets?.list?.()
        if (live && roster?.ok) setPresets(roster.value.presets)
      })()
      return () => { live = false }
    }, [attempt])
    const labels = settingsFormLabels(t, failed, 'checkpoints.form.unavailable')
    if (unavailable) {
      const key = CHECKPOINTS_REASON_KEYS[unavailable] ?? 'checkpoints.form.unavailable'
      return h('div', { className: 'dwb-notify-page' },
        h('p', { role: 'alert' }, t(key)),
        h(ui.Button, { size: 'sm', onClick: () => {
          setUnavailable(undefined)
          setAttempt(value => value + 1)
        } }, t('checkpoints.button.retry')))
    }
    if (draft === undefined) return null
    const { config, invalid } = checkpointsConfigFromDraft(loaded, draft)
    const dirty = JSON.stringify(config) !== JSON.stringify(loaded)
    const edit = patch => {
      setDraft(current => ({ ...current, ...patch }))
      setFailed(undefined)
    }
    const save = async () => {
      setSaving(true)
      const result = await api.config.write(config, loaded)
      setSaving(false)
      if (!result.ok) {
        setFailed(result.reason === 'config-changed' ? t('checkpoints.configChanged') : checkpointsSay(t, checkpointsReasonText(result)))
        return
      }
      setLoaded(result.config)
      setDraft(checkpointsConfigDraft(result.config))
      setFailed(undefined)
    }
    const numberField = (field, labelKey, hintKey) => h(ui.SettingsValueField, {
      id: `dwb-cp-${field}`, label: t(labelKey), hint: t(hintKey), numeric: true, text: draft[field],
      invalid: invalid.includes(field), invalidLabel: t('checkpoints.page.positiveInteger'), disabled: saving,
      onEdit: text => { edit({ [field]: text }) },
    })
    return h('div', { className: 'dwb-notify-page' },
      h('p', { className: 'dwb-notify-hint' }, t('checkpoints.page.summary')),
      h(ui.SettingsForm, {
        labels,
        state: { available: true, writable: true, dirty, invalid: invalid.length > 0, saving, failed: failed !== undefined },
        onSave: () => { void save() },
        onDiscard: () => {
          setDraft(checkpointsConfigDraft(loaded))
          setFailed(undefined)
        },
      },
      numberField('keepDays', 'checkpoints.page.keepDays', 'checkpoints.page.keepDaysHint'),
      numberField('maxStoreMB', 'checkpoints.page.maxStoreMB', 'checkpoints.page.maxStoreMBHint'),
      numberField('maxFileMB', 'checkpoints.page.maxFileMB', 'checkpoints.page.maxFileMBHint'),
      h('div', { className: 'dwb-notify-group' },
        h('h4', null, t('checkpoints.page.presets')),
        ...presets.map(preset => h(ui.Checkbox, {
          key: preset.id, checked: draft.skipPresets.includes(preset.id), label: preset.name ?? preset.id, disabled: saving,
          onChange: () => { edit({ skipPresets: checkpointsTogglePreset(draft.skipPresets, preset.id) }) },
        })))))
  }

  /** plugins.row.config 的条目：summary 一句话，page 是配置页。 */
  function CheckpointsConfigEntry(props) {
    const { app, api, view } = props
    return view === 'summary' ? app.t('checkpoints.page.summary') : h(CheckpointsConfigPage, { app, api })
  }

  // ---------- 挂载 ----------

  /** 本功能自己的样式（style.js 是共用文件，不往里加）。悬停只改底色，不让别的元素出现。 */
  const CHECKPOINTS_CSS = `
  .dwb-cp-act{display:inline-flex;align-items:center;justify-content:center;width:calc(28px + var(--dsh-content-font-delta, 0px));height:calc(28px + var(--dsh-content-font-delta, 0px));padding:6px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer}
  .dwb-cp-act svg{width:calc(17px + var(--dsh-content-font-delta, 0px));height:calc(17px + var(--dsh-content-font-delta, 0px))}
  .dwb-cp-act:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
  .dwb-cp-act[aria-disabled=true]{cursor:default;opacity:.4}
  .dwb-cp-act[aria-disabled=true]:hover{background:transparent;color:var(--dsw-alias-label-tertiary)}
  .dwb-cp-tail{display:flex;padding:2px 0}
  .dwb-cp-tailbtn[aria-disabled=true]{cursor:default;opacity:.45}
  .dwb-cp-modal{width:min(520px,calc(100vw - 32px));max-height:100%;container-type:inline-size}
  .dwb-cp-modal>:has(.dwb-cp-body){min-height:0;overflow-y:auto}
  .dwb-cp-body{display:flex;flex-direction:column;gap:10px;font-size:13px;line-height:20px}
  .dwb-cp-undo{display:flex;align-items:center;gap:6px;padding:8px 12px;border-radius:var(--dsw-radius-lg);background:transparent;box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l3);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
  .dwb-cp-undo:hover{background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-cp-undo svg{flex:none}
  .dwb-cp-link{border:none;padding:0;background:transparent;color:var(--dsw-alias-link);font:inherit;cursor:pointer}
  .dwb-cp-link:disabled{cursor:default;opacity:.6}
  .dwb-cp-options{display:flex;flex-direction:column;gap:6px}
  .dwb-cp-opt{display:grid;grid-template-columns:20px minmax(0,1fr);gap:1px 8px;padding:9px 12px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);cursor:pointer}
  .dwb-cp-opt[data-on]{border-color:var(--dsw-alias-state-business-primary)}
  .dwb-cp-opt[data-disabled]{cursor:default;opacity:.55}
  .dwb-cp-opt input{margin:4px 0 0;accent-color:var(--dsw-alias-brand-primary)}
  .dwb-cp-opt-title{font-size:13px;font-weight:500;line-height:22px;color:var(--dsw-alias-label-primary)}
  .dwb-cp-opt-hint{grid-column:2;overflow-wrap:anywhere;user-select:text;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
  .dwb-cp-files{border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);overflow:hidden}
  .dwb-cp-delete-total{color:var(--dsw-alias-label-primary);font-weight:500}
  .dwb-cp-fh{display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;padding:7px 12px;font-size:12px;color:var(--dsw-alias-label-tertiary);background:var(--dsw-alias-bg-layer-1)}
  .dwb-cp-rows{margin:0;padding:0;list-style:none;max-height:240px;overflow-y:auto}
  .dwb-cp-row{display:flex;align-items:center;gap:8px;padding:5px 12px;border-top:.5px solid var(--dsw-alias-border-l1)}
  .dwb-cp-row svg{flex:none}
  .dwb-cp-path{flex:1 1 auto;overflow-wrap:anywhere;white-space:pre-wrap;user-select:text;min-width:0;font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:12px}
  .dwb-cp-counts{display:flex;gap:6px;flex:none;font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:12px}
  .dwb-cp-add{color:var(--dsw-alias-state-success-primary)}
  .dwb-cp-del{color:var(--dsw-alias-state-error-primary)}
  .dwb-cp-tag{flex:none;font-size:12px;line-height:16px;padding:0 6px;border-radius:var(--dsw-radius-xs);border:.5px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-secondary);white-space:nowrap}
  .dwb-cp-row[data-issue]{display:grid;grid-template-columns:14px minmax(0,1fr);row-gap:2px;overflow-wrap:anywhere;user-select:text}
  .dwb-cp-row[data-issue] .dwb-cp-tag{grid-column:2;white-space:normal;line-height:1.5;border:0;padding:0}
  .dwb-cp-pages{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px;padding:6px 12px;font-size:12px;color:var(--dsw-alias-label-tertiary);border-top:.5px solid var(--dsw-alias-border-l1)}
  .dwb-cp-line{display:flex;align-items:flex-start;gap:8px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
  .dwb-cp-line svg{flex:none;margin-top:2px}
  .dwb-cp-line[data-tone=warning] svg{color:var(--dsw-alias-state-warn-primary)}
  .dwb-cp-result{display:flex;align-items:center;gap:8px;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary)}
  .dwb-cp-result svg{flex:none}
  .dwb-cp-result>span,.dwb-cp-line>span{min-width:0;overflow-wrap:anywhere;user-select:text}
  .dwb-cp-result[data-tone=success] svg{color:var(--dsw-alias-state-success-primary)}
  .dwb-cp-result[data-tone=error] svg{color:var(--dsw-alias-state-error-primary)}
  .dwb-cp-foot{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px;width:100%}
  .dwb-cp-foot-note{flex:1 1 0;min-width:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
  .dwb-cp-foot-note:empty{display:none}
  .dwb-cp-foot>button{flex:none;white-space:nowrap}
  @container (max-width:460px){.dwb-cp-foot-note{flex-basis:100%}}
  @container (max-width:285px){.dwb-cp-foot>button{padding-inline:8px}}
  `

  /** 窗口重新获得焦点时作废 list（另一个窗口可能恢复过）；返回移除函数（没有 window 的环境是 no-op）。 */
  function mountCheckpointsFocusReload(reload) {
    return mountWindowFocusReload(reload)
  }

  /**
   * 挂载本功能的界面（插件页里这一行开着时调用）：图标排条目、轮次末尾的小按钮、行配置页、
   * 样式，和数据层的作废时机（一轮结束、窗口重新获得焦点、连接重置）。
   * @param {{ctx: object, store: object, t: Function}} app 入口上下文。
   * @param {{fetch?: Function}} [options] 测试注入的 fetch。
   * @returns {() => void} 撤销函数：这一行关掉时调用，撤掉本功能注册的全部界面。
   */
  function applyCheckpoints(app, { fetch: fetchImpl = (...args) => globalThis.fetch(...args) } = {}) {
    const { ctx } = app
    const api = createCheckpointsApi(fetchImpl)
    const disposers = [mountModuleStyle('dsh-workbench-checkpoints', CHECKPOINTS_CSS)]
    const keep = (dispose) => { disposers.push(dispose) }
    keep(ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register(
      // 排在「重新生成」「编辑消息」（rerun，order 20）后面；官方点赞点踩是 10。
      { name: 'conversation.chat.assistant-actions', id: 'dsh-workbench-checkpoints', order: 30, locale: PACKAGE_NAME },
      (props) => h(CheckpointsAction, { app, api, ...props }))))
    keep(ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register(
      // 排在官方交付物、计划、日程、动作卡片（0、20）和收尾框（20）后面。
      { name: 'conversation.chat.turnTail', id: 'dsh-workbench-checkpoints', order: 90, locale: PACKAGE_NAME },
      (props) => h(CheckpointsTail, { app, api, ...props }))))
    for (const dispose of registerRowConfig(ctx, 'checkpoints', (props) => h(CheckpointsConfigEntry, { app, api, ...props }))) keep(dispose)
    keep(ctx.effect(() => ctx.on('connection/reset', () => { api.invalidate() }), '@miint-sunny/dsh-workbench/checkpoints: refetch on reconnect'))
    keep(mountCheckpointsFocusReload(() => { api.invalidate() }))
    keep(ctx.effect(() => startCheckpointsRunWatcher({
      getSnapshot: () => ctx.uiSession.sessionStatus.getSnapshot(),
      subscribe: (listener) => ctx.uiSession.sessionStatus.subscribe(listener),
      onStopped: (sessionId) => { api.invalidate(sessionId) },
    }), '@miint-sunny/dsh-workbench/checkpoints: refetch when a turn ends'))
    return () => {
      for (const dispose of disposers.splice(0).reverse()) dispose()
    }
  }

  defineFeature('checkpoints', { inject: CHECKPOINTS_INJECT, zh: CHECKPOINTS_ZH, en: CHECKPOINTS_EN, mount: app => mountSequence(app, mountIconRowStyle, applyCheckpoints) })

  // ---- src/client/turn-nav-model.js ----
  /** Turn navigation's semantic host selector and DSH stylesheet compatibility checks. */
  const TURN_NAV_MAIN = '[data-slot="main.conversation"]'
  const TURN_NAV_SCROLL = '[data-conversation-scroll]'
  const TURN_NAV_RAIL = 'nav[aria-label]'
  const TURN_NAV_SELECTOR = `${TURN_NAV_MAIN} ${TURN_NAV_SCROLL} ${TURN_NAV_RAIL}`
  const TURN_NAV_DSH_STYLE = '@deepseek-ai/dsh-client-ui-chat'
  const TURN_NAV_DSH_STYLE_PATH = 'src/client/chat/TurnNavigator.module.css'
  const TURN_NAV_PREVIEW_CENTER = '--turn-preview-center'

  /** DSH renders its rail in the left gutter and lets its width-container queries own visibility. */
  function turnNavStyleMatches(cssText) {
    if (typeof cssText !== 'string') return false
    const compact = cssText.replace(/\s+/g, '').toLowerCase()
    return compact.includes('container-type:inline-size') && compact.includes('left:12px')
      && /@container\(width<48px\)\{[^{}]*\{[^}]*display:none/.test(compact)
      && /@container\(width<74px\)\{[^{}]*\{[^}]*display:none/.test(compact)
  }

  /** DSH still centers preview placement on the live rail, so its edge guard can use that same center. */
  function turnNavPreviewPlaceMatches(cssText) {
    if (typeof cssText !== 'string') return false
    const compact = cssText.replace(/\s+/g, '').toLowerCase()
    const rule = compact.match(/[^{}]*\{[^{}]*\}/g)?.find(item => item.includes('preview{')
      && item.includes('top:clamp(0px,calc(var(--turn-preview-center)-var(--turn-preview-height)/2),calc(100%-var(--turn-preview-height)))')
      && item.includes('max-height:var(--turn-preview-height)') && item.includes('transition:top'))
    return rule !== undefined
  }

  /**
   * 打开对话时查轮次导航的结构。只查主区域里正在看的会话。
   * @param {{main: boolean, scroll: boolean, flow: boolean, turns: number, label: string, nav: {label: string, container: string, matches: boolean} | null}} seen
   *   页面上读到的：会话在不在 main.conversation 插槽里、找不找得到对话的滚动区（`data-conversation-scroll`）、这一页是不是对话页
   *   （有 `data-chat-flow`）、对话里看得见几轮（`data-chat-turn` 的不同值）、DSH 词典里轮次导航的名字、对话页里的 nav
   *   （aria-label、外层元素的 container-type、选不选得中）。
   * @returns {{state: 'ok'} | {state: 'mismatch', reason: 'slot' | 'nav' | 'container'} | {state: 'none'}} 对得上、对不上（哪一处）、
   *   看不出来（别的页、不到两轮）。
   */
  function turnNavCheck(seen) {
    if (!seen.main || !seen.scroll) return { state: 'mismatch', reason: 'slot' }
    if (!seen.flow) return { state: 'none' }
    const nav = seen.nav
    if (nav === null) return seen.turns >= 2 ? { state: 'mismatch', reason: 'nav' } : { state: 'none' }
    if (nav.label !== seen.label || !nav.matches) return { state: 'mismatch', reason: 'nav' }
    if (nav.container !== 'inline-size') return { state: 'mismatch', reason: 'container' }
    return { state: 'ok' }
  }

  /**
   * 这一行生没生效：'waiting' 还没查过，'ok' 对得上，'mismatch' 对不上（带哪一处）。看不出来的结果不改状态，结论没变不通知。
   * @returns {{getSnapshot: () => {state: string, reason?: string}, subscribe: (listener: () => void) => () => void, report: (result: {state: string, reason?: string}) => void, reset: () => void}} 状态。
   */
  function createTurnNavStatus() {
    const waiting = { state: 'waiting' }
    let current = waiting
    const listeners = new Set()
    const set = (next) => {
      if (next.state === current.state && next.reason === current.reason) return
      current = next
      for (const listener of listeners) listener()
    }
    return {
      getSnapshot: () => current,
      subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      report(result) {
        if (result.state === 'ok') set({ state: 'ok' })
        else if (result.state === 'mismatch') set({ state: 'mismatch', reason: result.reason })
      },
      reset() { set(waiting) },
    }
  }

  // ---------- 第二步：放大、拖动、键盘 ----------

  /** 指着的那根和上下三根的放大倍数（DSH 20 像素的刻度上 26、22、18、14）；DSH 平时 0.6，没加载的 0.4，当前那根 1。 */
  const TURN_NAV_GROW = [1.3, 1.1, 0.9, 0.7]

  /** 轨道能滚的一头淡出多高（DSH 的 FADE_PX）；刻度要挪进这一段以里才看得清。 */
  const TURN_NAV_FADE = 24

  /** PageUp、PageDown 一次挪几根。 */
  const TURN_NAV_PAGE = 10

  /**
   * 一根刻度离指着的那根有多远，只算放大的范围。
   * @param {number} index 刻度的序号（DSH 的 data-index）。
   * @param {number} point 指着的那根；没有时 -1。
   * @returns {number | undefined} 0 到 3；不放大时 undefined。
   */
  function turnNavNear(index, point) {
    if (point < 0) return undefined
    const distance = Math.abs(index - point)
    return distance < TURN_NAV_GROW.length ? distance : undefined
  }

  /**
   * 从画出来的刻度量出间距和第 0 根的位置。DSH 只画看得见的那些刻度，位置用 transform 摆，所以从量到的矩形算。
   * @param {{index: number, top: number}[]} marks 画出来的刻度：序号和离刻度容器顶部的距离（像素）。
   * @returns {{pitch: number, inset: number} | undefined} 间距和第 0 根离顶部的距离；少于两根或不是等间距时 undefined。
   */
  function turnNavGeometry(marks) {
    if (marks.length < 2) return undefined
    const [first, second] = marks
    if (second.index === first.index) return undefined
    const pitch = (second.top - first.top) / (second.index - first.index)
    if (!(pitch > 0)) return undefined
    const inset = first.top - first.index * pitch
    return marks.every(mark => Math.abs(inset + mark.index * pitch - mark.top) <= 0.5) ? { pitch, inset } : undefined
  }

  /**
   * 指针在刻度容器里的高度对着第几根；超出两头就是第一根、最后一根。
   * @param {number} y 指针离刻度容器顶部的距离（像素，可以是负数）。
   * @param {{pitch: number, inset: number}} geometry turnNavGeometry 的结果。
   * @param {number} count 刻度总数。
   * @returns {number} 序号。
   */
  function turnNavIndexAt(y, geometry, count) {
    return Math.max(0, Math.min(count - 1, Math.floor((y - geometry.inset) / geometry.pitch)))
  }

  /**
   * 刻度总数：DSH 的刻度容器高 = 两头各一个 inset 加上每根一个间距。
   * @param {number} height 刻度容器的高度（像素）。
   * @param {{pitch: number, inset: number}} geometry turnNavGeometry 的结果。
   * @returns {number} 刻度总数。
   */
  function turnNavCount(height, geometry) {
    return Math.max(0, Math.round((height - 2 * geometry.inset) / geometry.pitch))
  }

  /**
   * 把一根刻度挪进轨道里不淡出的那一段，挪得最少。
   * @param {number} index 刻度序号。
   * @param {{scrollTop: number, height: number, total: number}} view 轨道滚动区现在滚到哪、看得见多高、刻度容器多高。
   * @param {{pitch: number, inset: number}} geometry turnNavGeometry 的结果。
   * @returns {number | undefined} 要滚到的 scrollTop；已经在里面、或者滚不动时 undefined。
   */
  function turnNavReveal(index, view, geometry) {
    const center = geometry.inset + index * geometry.pitch + geometry.pitch / 2
    const { scrollTop, height, total } = view
    if (height <= 0 || (center >= scrollTop + TURN_NAV_FADE && center <= scrollTop + height - TURN_NAV_FADE)) return undefined
    const wanted = center < scrollTop + TURN_NAV_FADE ? center - TURN_NAV_FADE : center - height + TURN_NAV_FADE
    const target = Math.max(0, Math.min(Math.max(0, total - height), wanted))
    return target === scrollTop ? undefined : target
  }

  /**
   * 焦点在刻度上时按键挪到哪一根：上下方向键一根，Home、End 到两头，PageUp、PageDown 十根。
   * @param {string} key KeyboardEvent.key。
   * @param {number} index 现在聚焦的那根。
   * @param {number} count 刻度总数。
   * @returns {number | undefined} 要聚焦的那根；不是这几个键时 undefined（回车、空格留给 DSH 跳转）。
   */
  function turnNavKeyTarget(key, index, count) {
    const moves = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: count - 1, PageUp: index - TURN_NAV_PAGE, PageDown: index + TURN_NAV_PAGE }
    if (!Object.hasOwn(moves, key)) return undefined
    return Math.max(0, Math.min(count - 1, moves[key]))
  }

  /**
   * 按 DSH 词典的刻度名字取出轮次号（刻度的 aria-label）。拖动时用「跳转到第 N 轮」认出已加载的轮次，只有它们马上跳过去；
   * 没加载的（「加载并跳转到第 N 轮」）和认不出的只预览，松手才交给 DSH，免得拖一下就加载一串。书签也按这两个名字取轮次号。
   * @param {string} filled 词条填上占位符以后的文字，例如「跳转到第 \u0000 轮」。
   * @param {string} placeholder 填进去的占位符。
   * @returns {(label: string | null) => number | undefined} 取一根刻度的轮次号；名字不是这一类时 undefined，词条里没有占位符时一律 undefined。
   */
  function turnNavTurnMatcher(filled, placeholder) {
    const at = filled.indexOf(placeholder)
    if (at < 0) return () => undefined
    const head = filled.slice(0, at)
    const tail = filled.slice(at + placeholder.length)
    return (label) => {
      if (typeof label !== 'string' || label.length <= head.length + tail.length || !label.startsWith(head) || !label.endsWith(tail)) return undefined
      const digits = label.slice(head.length, label.length - tail.length)
      return /^\d+$/.test(digits) ? Number(digits) : undefined
    }
  }

  // ---------- 书签 ----------

  /**
   * 书签存在 localStorage 里的键，值是 `{ 会话 id: [轮次号] }`，只在这台电脑的这个浏览器里。
   */
  const TURN_NAV_BOOKMARK_KEY = 'dsh-workbench.turn-nav.bookmarks'

  // dsh-ui-guard: DSH 没有书签图标。照 DSH 图标的画法自己画（16×16、描边 1、圆角）；空心表示未添加书签，实心表示已添加书签。
  const turnNavBookmarkSvg = fill => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path d='M4.5 2.5H11.5C11.7761 2.5 12 2.72386 12 3V13.5L8 10.5L4 13.5V3C4 2.72386 4.22386 2.5 4.5 2.5Z' stroke='currentColor' stroke-width='1' stroke-linejoin='round' fill='${fill}'/></svg>`)}")`

  /** 卡片上没加书签时的图标（CSS 的 url()，用作遮罩）。 */
  const TURN_NAV_BOOKMARK_HOLLOW = turnNavBookmarkSvg('none')

  /** 卡片上加了书签时的图标（CSS 的 url()，用作遮罩）。 */
  const TURN_NAV_BOOKMARK_FILLED = turnNavBookmarkSvg('currentColor')

  /**
   * 读 localStorage 里的书签；不是 `{ 会话 id: [轮次号] }` 的内容（坏的 JSON、别的格式、没有）读成没有书签。
   * 只留正整数，去重、从小到大；没有书签的会话不留。
   * @param {string | null} saved localStorage 里的值。
   * @returns {Record<string, number[]>} 书签。
   */
  function turnNavBookmarksFrom(saved) {
    let value
    try {
      value = JSON.parse(saved)
    } catch {
      // 坏的 JSON 读成没有书签；下一次切换写进好的。
      return {}
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
    const bookmarks = {}
    for (const [session, turns] of Object.entries(value)) {
      if (!Array.isArray(turns)) continue
      const kept = [...new Set(turns.filter(turn => Number.isSafeInteger(turn) && turn > 0))].sort((a, b) => a - b)
      if (kept.length > 0) bookmarks[session] = kept
    }
    return bookmarks
  }

  /**
   * 切换一轮的书签：没加就加上，加了就去掉；会话没有书签了就不留这个会话。不改传进来的对象。
   * @param {Record<string, number[]>} bookmarks 现在的书签。
   * @param {string} session 会话 id。
   * @param {number} turn 轮次号。
   * @returns {Record<string, number[]>} 切换以后的书签。
   */
  function turnNavToggleBookmark(bookmarks, session, turn) {
    const turns = bookmarks[session] ?? []
    const next = turns.includes(turn) ? turns.filter(item => item !== turn) : [...turns, turn].sort((a, b) => a - b)
    const rest = { ...bookmarks }
    delete rest[session]
    return next.length === 0 ? rest : { ...rest, [session]: next }
  }

  /**
   * 这个浏览器里的书签：切换时写进 localStorage，别的窗口改了用 reload 读回来；存储不可用时只在这个页面里记着。
   * @param {() => Storage} storage 取 localStorage（可能抛错）。
   * @returns {{getSnapshot: () => Record<string, number[]>, subscribe: (listener: () => void) => () => void, has: (session: string, turn: number) => boolean, toggle: (session: string, turn: number) => void, reload: () => void}} 书签。
   */
  function createTurnNavBookmarks(storage) {
    const prefix = TURN_NAV_BOOKMARK_KEY + ':'
    const read = () => {
      try {
        const local = storage()
        const saved = turnNavBookmarksFrom(local.getItem(TURN_NAV_BOOKMARK_KEY))
        // 旧版整表只读。新版每轮独立存储，删除旧书签时以 0 覆盖。
        for (let i = 0; i < local.length; i++) {
          const key = local.key(i)
          if (!key?.startsWith(prefix)) continue
          const split = key.lastIndexOf(':')
          const session = key.slice(prefix.length, split)
          const turn = Number(key.slice(split + 1))
          if (!session || !Number.isSafeInteger(turn) || turn < 1) continue
          const turns = Object.hasOwn(saved, session) ? saved[session] : []
          const value = local.getItem(key)
          if (value === '1' && !turns.includes(turn)) {
            Object.defineProperty(saved, session, { value: [...turns, turn].sort((a, b) => a - b), writable: true, enumerable: true, configurable: true })
          } else if (value === '0' && turns.includes(turn)) {
            if (turns.length === 1) delete saved[session]
            else saved[session] = turns.filter(item => item !== turn)
          }
        }
        return saved
      } catch {
        // 存储不可用（隐私模式之类）：没有存下来的书签。
        return {}
      }
    }
    let bookmarks = read()
    const listeners = new Set()
    const publish = (next) => {
      if (JSON.stringify(next) === JSON.stringify(bookmarks)) return
      bookmarks = next
      for (const listener of listeners) listener()
    }
    return {
      getSnapshot: () => bookmarks,
      subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      has: (session, turn) => (bookmarks[session] ?? []).includes(turn),
      toggle(session, turn) {
        const next = turnNavToggleBookmark(bookmarks, session, turn)
        try {
          const local = storage()
          const key = prefix + session + ':' + turn
          const legacy = turnNavBookmarksFrom(local.getItem(TURN_NAV_BOOKMARK_KEY))
          const on = next[session]?.includes(turn) === true
          if (on === (legacy[session]?.includes(turn) === true)) local.removeItem(key)
          else local.setItem(key, on ? '1' : '0')
        } catch {
          // 存不下：这个页面里照样记着。
        }
        publish(next)
      },
      reload() { publish(read()) },
    }
  }

  /** CSS 属性选择器里的字符串：加双引号，里面的引号和反斜杠转义。 */
  const turnNavQuote = text => `"${String(text).replace(/["\\]/g, '\\$&')}"`

  /**
   * 书签的样式表：按会话和刻度的名字选中加了书签的那几根，不给 DSH 的节点加属性（DSH 只画看得见的刻度，节点会重建，样式表不怕重建）。
   * - 刻度平时用 `label-caption`，比别的刻度亮；指着、当前那一轮、预览对着的、键盘焦点所在的，颜色照原来的。长度不变。
   * - 尾端外 2 像素一个 2×2 的圆点，跟着刻度的长度和颜色走：平时的长度照 DSH（已加载 0.6、没加载 0.4、预览对着的 0.9、
   *   当前那一轮 1，写在 `:where()` 里不占优先级），放大的几档由 turn-nav.js 的静态样式给 `--dwb-len`、`--dwb-dot`。
   *   最长放大到 1.3 倍时轨道里放不下 2 像素的空隙，圆点贴着尾端。键盘焦点所在的那根不画圆点：DSH 用同一个伪元素画焦点框。
   * - 预览对着加了书签的那一轮时，卡片右上角的书签是实心的；空心的那个由 turn-nav.js 的静态样式画。
   * @param {Record<string, number[]>} bookmarks 书签。
   * @param {{loaded: (turn: number) => string, unloaded: (turn: number) => string}} labels DSH 词典里刻度的两种名字：「跳转到第 N 轮」「加载并跳转到第 N 轮」。
   * @returns {string} 样式；没有书签时空串。
   */
  function turnNavBookmarkCss(bookmarks, labels) {
    const marks = { loaded: [], unloaded: [] }
    const described = []
    for (const [session, turns] of Object.entries(bookmarks)) {
      const nav = `${TURN_NAV_MAIN} [data-conversation-session=${turnNavQuote(session)}] ${TURN_NAV_SCROLL} ${TURN_NAV_RAIL}`
      for (const turn of turns) {
        for (const kind of ['loaded', 'unloaded']) {
          const mark = `button[aria-label=${turnNavQuote(labels[kind](turn))}]`
          marks[kind].push(`${nav} ${mark}`)
          described.push(`${nav}:has(${mark}[aria-describedby])`)
        }
      }
    }
    const all = [...marks.loaded, ...marks.unloaded]
    if (all.length === 0) return ''
    const list = (selectors, suffix) => selectors.map(selector => selector + suffix).join(',')
    return [
      `:where(${list(marks.loaded, '')}){--dwb-len:.6}`,
      `:where(${list(marks.unloaded, '')}){--dwb-len:.4}`,
      `:where(${list(all, '[aria-describedby]')}){--dwb-len:.9;--dwb-dot:var(--dsw-alias-label-tertiary)}`,
      `:where(${list(all, '[aria-current="true"]')}){--dwb-len:1;--dwb-dot:var(--dsw-alias-label-primary)}`,
      `${list(all, ':not([aria-current="true"]):not([aria-describedby]):not(:focus-visible):not(:hover):not([data-dwb-near="0"])::before')}{background:var(--dsw-alias-label-caption)}`,
      `${list(all, ':not(:focus-visible)::after')}{content:"";position:absolute;top:50%;left:min(calc(20px * var(--dwb-len, .6) + 2px), 26px);width:2px;height:2px;border-radius:50%;background:var(--dwb-dot, var(--dsw-alias-label-caption));transform:translateY(-50%);transition:left .14s}`,
      `${list(described, ' > [role="tooltip"]::after')}{background:var(--dsw-alias-label-primary);-webkit-mask-image:${TURN_NAV_BOOKMARK_FILLED};mask-image:${TURN_NAV_BOOKMARK_FILLED}}`,
    ].join('\n')
  }

  // ---- src/client/turn-nav.js ----
  /**
   * 增强 DSH 自带的轮次导航。DSH 根据对话左侧的留白控制轨道是否显示，
   * 并负责绘制刻度和预览、加载历史轮次以及跳转。
   *
   * 在 DSH 的轮次轨道上增加以下操作：
   * - 指针在刻度上时，指着的那根最长最亮，上下三根依次变短；指针不在刻度上就不放大。样式按 `:hover` 和相邻的刻度算。
   *   拖动时指针被轨道捕获，刻度不再 `:hover`，改由控制器给拖到的那根和上下三根标 `data-dwb-near`。
   * - 预览能把指针移上去，点预览也跳；Esc 收起预览，指针或焦点到了别的刻度再出；上下方向键、Home、End、PageUp、PageDown 挪焦点。
   * - 按住刻度沿轨道拖，划过的已加载轮次马上跳过去（点 DSH 的刻度按钮），没加载的只预览、松手才加载；拖的时候按 Esc 回到按下前。
   *   已加载没加载照 DSH 词典的刻度名字认（turnNavTurnMatcher），认不出就都当没加载。
   * - 书签：在刻度上右键，DSH 的共享菜单里一项「添加书签」或「移除书签」；焦点在刻度上按 B 也切换；预览卡片右上角的书签
   *   （伪元素，空心没加、实心加了）点了也切换。加了书签的刻度更亮，尾端外一个小圆点。按会话和轮次号存在 localStorage
   *   （turn-nav-model.js 的 TURN_NAV_BOOKMARK_KEY）。不往 DSH 的节点里加东西：刻度和卡片上书签的样子都由按刻度名字生成的样式表画
   *   （turnNavBookmarkCss），点卡片上的书签按坐标判断，走「点卡片也跳」同一条路。
   * 控制器在指针第一次移进轨道、焦点第一次进轨道时接上，不观察整个对话。
   *
   * 自查：挂载时查 DSH 的轮次导航样式表，打开主区域的对话时查那条 nav 和插槽（turn-nav-model.js 的 turnNavCheck）。
   * 对不上就撤掉样式和控制器，什么都不做，并在插件页这一行的配置和控制台里说明没生效；之后再查到对得上就装回来。
   * 检查只在打开会话、会话加载完、一轮结束时各做一次。
   *
   * 每个功能行一个模块，由 scripts/build-client.mjs 按顺序拼进 lib/client.js：模块之间共用同一个作用域，
   * 所以本模块的顶层名字都带 turnNav/TurnNav/TURN_NAV 标记。
   */

  /** 本功能要的 DSH 服务（并进 main.js 的 INJECT，去重）：刻度上的右键菜单用共享菜单。 */
  const TURN_NAV_INJECT = ['contextMenus']

  /** 本功能的中文界面文字；键以 `turnNav.` 开头。「添加」「移除」照 DSH 的用词；书签用于保存轮次位置。 */
  const TURN_NAV_ZH = {
    'turnNav.status.waiting': '未检查：打开包含两轮以上的对话后检查。',
    'turnNav.status.ok': '已生效',
    'turnNav.status.mismatch': '未生效：{why}。此行当前不起作用，DSH 自带的轮次导航不受影响。',
    'turnNav.why.style': 'DSH 轮次导航的样式已变更',
    'turnNav.why.slot': '未找到主区域的对话',
    'turnNav.why.nav': '对话中未找到 DSH 的轮次导航',
    'turnNav.why.container': '轮次导航不再随对话宽度显示或隐藏',
    'turnNav.bookmark.add': '添加书签',
    'turnNav.bookmark.remove': '移除书签',
  }

  /** 本功能的英文界面文字，键和 TURN_NAV_ZH 一一对应。 */
  const TURN_NAV_EN = {
    'turnNav.status.waiting': 'Not checked: checked after a conversation with two or more turns is opened.',
    'turnNav.status.ok': 'In effect',
    'turnNav.status.mismatch': 'Not in effect: {why}. This row has no effect; DSH’s own turn navigation is not affected.',
    'turnNav.why.style': 'DSH’s turn navigation styles changed',
    'turnNav.why.slot': 'the conversation in the main area was not found',
    'turnNav.why.nav': 'DSH’s turn navigation was not found in the conversation',
    'turnNav.why.container': 'the turn navigation no longer follows the width',
    'turnNav.bookmark.add': 'Add bookmark',
    'turnNav.bookmark.remove': 'Remove bookmark',
  }

  /**
   * 离指着的那根 near 根远的刻度：指针下的（`:hover`）往前往后数，加上拖动时控制器标的 `data-dwb-near`。
   * @param {number} near 0 是指着的那根，1 到 3 是上下的邻居。
   * @returns {string[]} 选择器。
   */
  function turnNavNearSelectors(near) {
    const hover = 'button[data-index]:hover'
    const around = near === 0
      ? [`${TURN_NAV_SELECTOR} ${hover}`]
      : [`${TURN_NAV_SELECTOR} ${[hover, ...Array(near).fill('button')].join('+')}`, `${TURN_NAV_SELECTOR} button:has(+${[...Array(near - 1).fill('button'), hover].join('+')})`]
    return [...around, `${TURN_NAV_SELECTOR} button[data-dwb-near="${near}"]`]
  }

  /**
   * 卡片右上角书签图标的位置和大小（像素）。`gap` 是第一行字和图标之间的空隙，
   * `cardPadding` 是 DSH 卡片的右内边距，`slop` 是点击判断四周多算的一圈。
   */
  const TURN_NAV_ICON = Object.freeze({ top: 13, right: 11, size: 14, gap: 5, cardPadding: 12, slop: 5 })

  /**
   * 本功能只增强 DSH 自带的左侧轨道，不覆盖 DSH 按留白宽度显示/隐藏的规则。
   * 其余：拖的时候不选中文字；按 Esc 收起的预览藏起来；预览能移上去、点，露着时轨道和预览之间 10 像素的空隙算轨道；
   * 放大按离指着的那根多远取倍数，当前那一轮和键盘焦点所在的那根至少整根（DSH 原来就是整根）；指着的那根用最亮的颜色；
   * 放大的几档也给书签圆点用的 `--dwb-len`、`--dwb-dot`（书签样式表见 turnNavBookmarkCss）；卡片右上角画空心的书签，第一行给它让位置。
   */
  const TURN_NAV_CSS = `
  ${TURN_NAV_SELECTOR}{user-select:none;-webkit-user-select:none;touch-action:none}
  ${TURN_NAV_SELECTOR}[data-dwb-dismissed]>[role="tooltip"]{display:none}
  ${TURN_NAV_SELECTOR}>[role="tooltip"]{pointer-events:auto;cursor:pointer}
  ${TURN_NAV_SELECTOR}:not([data-dwb-dismissed]):has(>[role="tooltip"])::before{content:"";position:absolute;top:0;bottom:0;left:100%;right:auto;width:10px}
  ${TURN_NAV_SELECTOR} button[aria-current="true"],${TURN_NAV_SELECTOR} button:focus-visible{--dwb-floor:1}
  ${TURN_NAV_GROW.map((grow, near) => `${turnNavNearSelectors(near).join(',')}{--dwb-grow:${grow};--dwb-len:max(var(--dwb-floor,0),${grow})${near === 0 ? ';--dwb-dot:var(--dsw-alias-label-primary)' : ''}}`).join('\n')}
  ${TURN_NAV_GROW.flatMap((grow, near) => turnNavNearSelectors(near)).map(selector => `${selector}::before`).join(',')}{transform:translateY(-50%) scaleX(max(var(--dwb-floor,0),var(--dwb-grow)))}
  ${turnNavNearSelectors(0).map(selector => `${selector}:not(:focus-visible)::before`).join(',')}{background:var(--dsw-alias-label-primary)}
  ${TURN_NAV_SELECTOR}>[role="tooltip"]>:first-child{padding-right:${TURN_NAV_ICON.right + TURN_NAV_ICON.size + TURN_NAV_ICON.gap - TURN_NAV_ICON.cardPadding}px}
  ${TURN_NAV_SELECTOR}>[role="tooltip"]::after{content:"";position:absolute;top:${TURN_NAV_ICON.top}px;right:${TURN_NAV_ICON.right}px;width:${TURN_NAV_ICON.size}px;height:${TURN_NAV_ICON.size}px;background:var(--dsw-alias-label-tertiary);-webkit-mask:${TURN_NAV_BOOKMARK_HOLLOW} center/contain no-repeat;mask:${TURN_NAV_BOOKMARK_HOLLOW} center/contain no-repeat}
  @media (prefers-reduced-motion:reduce){${TURN_NAV_SELECTOR} button::after{transition:none}}
  `

  /** Restore the preview's edge guard only while DSH keeps its shared center variable and 100px max-height. */
  const TURN_NAV_PLACE_CSS = `${TURN_NAV_SELECTOR}>[role="tooltip"]{top:max(0px,calc(2 * var(${TURN_NAV_PREVIEW_CENTER}) - 100%));bottom:max(0px,calc(100% - 2 * var(${TURN_NAV_PREVIEW_CENTER})));align-self:center;transition-property:top,bottom}`

  /** 打开会话、加载完、一轮结束后等这么久再查：DSH 排好对话页、放好轮次导航以后。 */
  const TURN_NAV_SETTLE_MS = 1200

  /** 查到对不上时隔这么久再查一次，两次都对不上才算，免得刚打开时误报。 */
  const TURN_NAV_CONFIRM_MS = 1500

  /** 滚动轨道以后最多等几帧 DSH 画出要的那根刻度（DSH 只画看得见的刻度）。 */
  const TURN_NAV_RENDER_FRAMES = 6

  /** 这一行生没生效；插件页这一行的配置页读它。 */
  const turnNavStatus = createTurnNavStatus()

  /** 这个浏览器里的书签；各条轨道和书签样式表共用。 */
  const turnNavBookmarks = createTurnNavBookmarks(() => globalThis.localStorage)

  /** 已经在控制台说过的对不上的原因，一个原因只说一次。 */
  const turnNavWarned = new Set()

  /**
   * 记下一次检查的结论；新出现的对不上在控制台说一次。
   * @param {{state: string, reason?: string}} result turnNavCheck 的结果。
   * @returns {void}
   */
  function turnNavReport(result) {
    turnNavStatus.report(result)
    if (result.state !== 'mismatch' || turnNavWarned.has(result.reason)) return
    turnNavWarned.add(result.reason)
    console.warn(`dsh-workbench/turn-nav: not active (${result.reason}); DSH's turn navigation did not match, so this row does nothing.`)
  }

  /**
   * 从停靠条里的锚点读主区域这个会话的对话页（turnNavCheck 的输入）。
   * @param {Element} anchor 停靠条里本功能的锚点。
   * @param {string} label DSH 词典里轮次导航的名字。
   * @returns {object} turnNavCheck 要的 seen。
   */
  function turnNavSeen(anchor, label) {
    const main = anchor.closest('[data-slot="main.conversation"]')
    const scroll = main?.querySelector('[data-conversation-scroll]') ?? null
    const flow = scroll?.querySelector('[data-chat-flow]') ?? null
    const turns = flow === null ? 0 : new Set([...flow.querySelectorAll('[data-chat-turn]')].map(row => row.getAttribute('data-chat-turn'))).size
    const nav = main === null ? undefined : [...main.querySelectorAll('nav[aria-label]')].find(item => item.getAttribute('aria-label') === label)
    return {
      main: main !== null,
      scroll: scroll !== null,
      flow: flow !== null,
      turns,
      label,
      nav: nav === undefined ? null : {
        label: nav.getAttribute('aria-label'),
        container: getComputedStyle(nav.parentElement).containerType,
        matches: nav.matches(TURN_NAV_SELECTOR),
      },
    }
  }

  /**
   * 停靠条里的条目：不占版面，只在主区域正在看的会话里，打开、加载完、一轮结束后查一次轮次导航。
   * conversation.input.dock 是会话作用域的，右侧栏里的对话也会挂一份，那一份不查。
   * @param {{app: object, sessionId: string, useSession: Function}} props 会话作用域插槽属性加入口上下文。
   * @returns {unknown} React 节点。
   */
  function TurnNavDock(props) {
    const { app, sessionId, useSession } = props
    const anchorRef = useRef(null)
    const running = useSession(value => value.running === true)
    const openState = useSession(value => value.openState)
    useEffect(() => {
      const check = () => {
        const anchor = anchorRef.current
        if (anchor === null || mainViewSessionId(app.ctx.sessions?.list?.getSnapshot?.()?.byId) !== sessionId) return { state: 'none' }
        return turnNavCheck(turnNavSeen(anchor, app.clock('chat.turnNavigation.label')))
      }
      let timer = setTimeout(() => {
        const first = check()
        if (first.state !== 'mismatch') return turnNavReport(first)
        timer = setTimeout(() => turnNavReport(check()), TURN_NAV_CONFIRM_MS)
      }, TURN_NAV_SETTLE_MS)
      return () => { clearTimeout(timer) }
    }, [sessionId, running, openState])
    return h('span', { ref: anchorRef, 'aria-hidden': true, style: { display: 'none' }, 'data-dwb-turn-nav-anchor': '' })
  }

  // ---------- 轨道的控制器 ----------

  /**
   * 接管一条 DSH 的轨道：拖动、键盘、Esc、预览能移上去和点、书签。DSH 的刻度、预览和跳转都不动：跳转一律点 DSH 的刻度按钮。
   * @param {Element} nav DSH 的轮次导航（TURN_NAV_SELECTOR 选中的那条）。
   * @param {{loaded: (label: string | null) => boolean, turnOf: (label: string | null) => number | undefined, bookmarks: {toggle: (session: string, turn: number) => void}, openMenu: (value: {session: string, turn: number}, point: {x: number, y: number}) => void}} env
   *   怎么认出已加载的轮次、怎么从刻度名字取轮次号、书签、在哪里打开刻度的右键菜单。
   * @returns {{nav: Element, escape: (event: KeyboardEvent) => void, detach: () => void}} 控制器。
   */
  function turnNavAttach(nav, env) {
    const rail = nav.firstElementChild
    const marks = rail?.firstElementChild ?? null
    const conversation = nav.closest('[data-conversation-scroll]')
    /** 按 Esc 收起预览时它对着的那根；指针或焦点到了别的刻度再放开。-1 是没收。 */
    let dismissed = -1
    let navigation = 0
    /** 按住刻度：pointerId、现在拖到哪根、是否已跳到目标、按下时对话滚到哪、刻度的间距和总数。 */
    let drag = null
    let released = null
    /** 这次按下由 pointerup 处理了，紧跟着的指针点击不再交给 DSH。 */
    let pressed = false
    /** 正在替用户点 DSH 的刻度按钮，这次点击放行。 */
    let clicking = false

    const markOf = target => (target instanceof Element ? target.closest('button[data-index]') : null)
    const indexOf = button => Number(button.getAttribute('data-index'))
    const markAt = index => marks?.querySelector(`button[data-index="${index}"]`) ?? null
    const previewOf = () => nav.querySelector(':scope > [role="tooltip"]')
    /** DSH 的预览现在对着哪根（它给那根刻度加 aria-describedby）；没有预览时 -1。 */
    const describedIndex = () => {
      const preview = previewOf()
      const mark = preview === null ? undefined : [...nav.querySelectorAll('button[data-index]')].find(button => button.getAttribute('aria-describedby') === preview.id)
      return mark === undefined ? -1 : indexOf(mark)
    }
    /** 刻度的间距、起点和总数，从画出来的刻度量（turnNavGeometry）；量不出时 undefined。 */
    const measure = () => {
      if (marks === null) return undefined
      const top = marks.getBoundingClientRect().top
      const geometry = turnNavGeometry([...marks.querySelectorAll('button[data-index]')].map(button => ({ index: indexOf(button), top: button.getBoundingClientRect().top - top })))
      return geometry === undefined ? undefined : { geometry, count: turnNavCount(marks.getBoundingClientRect().height, geometry) }
    }
    /** 把一根刻度挪进轨道里不淡出的那一段（直接滚到，DSH 才会马上画出它）。 */
    const reveal = (index, sizes) => {
      if (rail === null || marks === null) return
      const target = turnNavReveal(index, { scrollTop: rail.scrollTop, height: rail.clientHeight, total: marks.getBoundingClientRect().height }, sizes.geometry)
      if (target !== undefined) rail.scrollTop = target
    }
    /** 等 DSH 画出第 index 根再做 fn；几帧都没画出来就算了。 */
    const whenDrawn = (index, fn, frames = TURN_NAV_RENDER_FRAMES) => {
      const button = markAt(index)
      if (button !== null) return fn(button)
      if (frames > 0) requestAnimationFrame(() => whenDrawn(index, fn, frames - 1))
    }
    /** 替用户点 DSH 的刻度按钮：已加载的直接跳过去，没加载的先加载再跳（DSH 的 onNavigate）。 */
    const jump = (button) => {
      clicking = true
      try {
        button.click()
      } finally {
        clicking = false
      }
    }
    /** 拖动时放大：拖到的那根和上下三根标档位；point 为 -1 时全部清掉。 */
    const paintNear = (point) => {
      if (marks === null) return
      for (const button of marks.querySelectorAll('button[data-index]')) {
        const near = turnNavNear(indexOf(button), point)
        if (near === undefined) button.removeAttribute('data-dwb-near')
        else if (button.getAttribute('data-dwb-near') !== String(near)) button.setAttribute('data-dwb-near', String(near))
      }
    }
    /** 按 Esc 收起的预览藏起来；dismissed 为 -1 时露出。 */
    const dismiss = (index) => {
      dismissed = index
      if (index >= 0) nav.setAttribute('data-dwb-dismissed', '')
      else nav.removeAttribute('data-dwb-dismissed')
    }
    /** 这根刻度是哪个会话的第几轮；轮次号取不出来（DSH 的词条变了）时 undefined。 */
    const bookmarkOf = (mark) => {
      const turn = env.turnOf(mark.getAttribute('aria-label'))
      const session = nav.closest('[data-conversation-session]')?.getAttribute('data-conversation-session')
      return turn !== undefined && session ? { session, turn } : undefined
    }
    /** 切换这根刻度那一轮的书签；取不出轮次时什么都不做。 */
    const toggleBookmark = (mark) => {
      const target = bookmarkOf(mark)
      if (target !== undefined) env.bookmarks.toggle(target.session, target.turn)
    }
    /** 点在卡片右上角的书签图标上（按 TURN_NAV_ICON 和卡片的位置算，图标是伪元素，没有自己的节点）。 */
    const onIcon = (preview, event) => {
      const box = preview.getBoundingClientRect()
      const right = box.right - TURN_NAV_ICON.right
      const top = box.top + TURN_NAV_ICON.top
      return event.clientX >= right - TURN_NAV_ICON.size - TURN_NAV_ICON.slop && event.clientX <= right + TURN_NAV_ICON.slop
        && event.clientY >= top - TURN_NAV_ICON.slop && event.clientY <= top + TURN_NAV_ICON.size + TURN_NAV_ICON.slop
    }
    /** 指针或焦点到了另一根刻度：按 Esc 收起的预览放开。 */
    const reach = (index) => {
      if (dismissed >= 0 && index !== dismissed) dismiss(-1)
    }

    /** 拖的时候：指针对着的那根放大、预览；已加载的马上跳过去。 */
    function scrub(event) {
      if (drag.sizes === undefined || marks === null) return
      const index = turnNavIndexAt(event.clientY - marks.getBoundingClientRect().top, drag.sizes.geometry, drag.sizes.count)
      if (index === drag.index) return
      const active = drag
      drag.jumped = false
      drag.index = index
      paintNear(index)
      reveal(index, drag.sizes)
      whenDrawn(index, (button) => {
        if (drag !== active || drag.index !== index || drag.jumped) return
        // 轨道滚动以后新画出来的刻度也要标档位。
        paintNear(index)
        // 焦点跟着走，DSH 的预览跟焦点；按下时焦点是指针给的，换过去也不显示键盘焦点框。
        button.focus({ preventScroll: true })
        if (env.loaded(button.getAttribute('aria-label'))) {
          drag.jumped = true
          jump(button)
        }
      })
    }
    /** 拖的时候按 Esc：对话回到按下前，预览收起，这次按下不再跳。 */
    function cancelDrag() {
      const { id, before, index } = drag
      drag = null
      if (conversation !== null) conversation.scrollTop = before
      if (nav.hasPointerCapture(id)) nav.releasePointerCapture(id)
      paintNear(-1)
      dismiss(index)
    }

    const listeners = {
      pointermove: (event) => {
        if (drag !== null) return scrub(event)
        if (previewOf()?.contains(event.target)) return
        const mark = markOf(event.target)
        if (mark !== null) reach(indexOf(mark))
      },
      mousedown: (event) => {
        // 在预览上按下不挪焦点：焦点一离开刻度，DSH 就把预览收了，点击就落空。
        if (previewOf()?.contains(event.target)) event.preventDefault()
      },
      pointerdown: (event) => {
        released = null
        pressed = false
        if (event.button !== 0 || previewOf()?.contains(event.target)) return
        const mark = markOf(event.target)
        if (mark === null) return
        // 不拦默认行为：按下照常把焦点给这根刻度，后面用脚本挪焦点才不会显示键盘焦点框。
        pressed = true
        drag = { id: event.pointerId, index: indexOf(mark), jumped: false, before: conversation?.scrollTop ?? 0, sizes: measure() }
        nav.setPointerCapture(event.pointerId)
        dismiss(-1)
        paintNear(drag.index)
      },
      pointerup: (event) => {
        if (drag === null || event.pointerId !== drag.id) return
        const final = drag
        released = final
        drag = null
        paintNear(-1)
        whenDrawn(final.index, button => {
          if (released !== final) return
          released = null
          button.focus({ preventScroll: true })
          if (!final.jumped) jump(button)
        })
      },
      lostpointercapture: () => {
        if (drag === null) return
        drag = null
        paintNear(-1)
      },
      click: (event) => {
        if (clicking) return
        const preview = previewOf()
        if (preview?.contains(event.target)) {
          event.stopPropagation()
          const target = [...nav.querySelectorAll('button[data-index]')].find(button => button.getAttribute('aria-describedby') === preview.id)
          if (target === undefined) return
          // 点在右上角的书签上就切换书签，不跳转；点别处跳过去。
          if (onIcon(preview, event)) toggleBookmark(target)
          else jump(target)
          return
        }
        // 指针点击已经在 pointerup 里处理了；键盘的回车、空格（detail 为 0）照常交给 DSH 跳转。
        if (pressed && event.detail > 0) {
          pressed = false
          event.stopPropagation()
        }
      },
      contextmenu: (event) => {
        const mark = markOf(event.target)
        const target = mark === null ? undefined : bookmarkOf(mark)
        if (target === undefined) return
        // 刻度上 DSH 没有自己的右键菜单（它只在对话流里接右键）；这里打开 DSH 的共享菜单，不出浏览器自带的那个。
        event.preventDefault()
        event.stopPropagation()
        const box = mark.getBoundingClientRect()
        const keyboard = event.clientX === 0 && event.clientY === 0
        env.openMenu(target, keyboard ? { x: box.left, y: box.bottom } : { x: event.clientX, y: event.clientY })
      },
      focusout: () => { navigation++ },
      focusin: (event) => {
        const mark = markOf(event.target)
        if (mark !== null) reach(indexOf(mark))
      },
      keydown: (event) => {
        const mark = markOf(event.target)
        if (mark === null) return
        if ((event.key === 'b' || event.key === 'B') && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing) {
          // 焦点在刻度上按 B 切换这一轮的书签。
          event.preventDefault()
          if (!event.repeat) toggleBookmark(mark)
          return
        }
        if (event.key === 'Escape') {
          if (drag !== null) cancelDrag()
          else if (dismissed < 0 && previewOf() !== null) dismiss(indexOf(mark))
          else return
          // 收起了东西才占用这次 Esc；DSH 的停止快捷键看到 defaultPrevented 就不算这一下。
          event.preventDefault()
          return
        }
        const sizes = measure()
        const index = sizes === undefined ? undefined : turnNavKeyTarget(event.key, indexOf(mark), sizes.count)
        if (index === undefined) return
        event.preventDefault()
        reveal(index, sizes)
        const mine = ++navigation
        whenDrawn(index, button => {
          if (mine === navigation && document.activeElement === mark) button.focus({ preventScroll: true })
        })
      },
    }
    const capture = new Set(['click'])
    for (const [type, listener] of Object.entries(listeners)) nav.addEventListener(type, listener, capture.has(type))

    return {
      nav,
      /** 焦点不在轨道上时按 Esc：拖着就回到按下前（占用这次 Esc），露着预览就收起（不占用，DSH 的停止照常）。 */
      escape(event) {
        if (drag !== null) {
          cancelDrag()
          event.preventDefault()
          return
        }
        if (dismissed < 0 && previewOf() !== null) {
          dismiss(Math.max(describedIndex(), 0))
          dismissedPreviewEvents.add(event)
        }
      },
      detach() {
        navigation++
        released = drag = null
        for (const [type, listener] of Object.entries(listeners)) nav.removeEventListener(type, listener, capture.has(type))
        nav.removeAttribute('data-dwb-dismissed')
        paintNear(-1)
      },
    }
  }

  /** 刻度右键菜单的目标类型，也是菜单项图标的键的前缀。 */
  const TURN_NAV_MENU = 'dsh-workbench-turn-nav-mark'

  // dsh-ui-guard: DSH 没有书签图标。照 DSH 图标的画法自己画（16×16、描边 1、圆角）；空心表示添加书签，实心表示移除书签。
  function TurnNavBookmarkIcon({ filled, size = 16, className }) {
    return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true, className },
      h('path', { d: 'M4.5 2.5H11.5C11.7761 2.5 12 2.72386 12 3V13.5L8 10.5L4 13.5V3C4 2.72386 4.22386 2.5 4.5 2.5Z', stroke: 'currentColor', strokeWidth: 1, strokeLinejoin: 'round', fill: filled ? 'currentColor' : 'none' }))
  }

  /**
   * 在整个文档上接轨道：指针或焦点第一次进到主区域的轮次导航时接上控制器；焦点不在轨道上时按 Esc，转给各条轨道。
   * 书签样式表跟着书签重新生成；别的窗口改了书签（storage 事件）就读回来。刻度的右键菜单注册在 DSH 的共享菜单里。
   * @param {{ctx: object, t: Function, clock: Function}} app 入口上下文（clock 是 DSH chat 的词典）。
   * @returns {() => void} 撤销函数：拆掉全部控制器、监听、右键菜单和书签样式表。
   */
  function turnNavWire(app) {
    const { ctx, t } = app
    const placeholder = '\u0000'
    const label = (key, turn) => String(app.clock(key, { turn: String(turn) }))
    let loadedTurn, unloadedTurn
    const env = {
      loaded: name => loadedTurn(name) !== undefined,
      turnOf: name => loadedTurn(name) ?? unloadedTurn(name),
      bookmarks: turnNavBookmarks,
      openMenu: (value, point) => { ctx.contextMenus.open({ kind: TURN_NAV_MENU, value }, point) },
    }
    const menus = [
      ctx.contextMenus.register({
        id: TURN_NAV_MENU, target: TURN_NAV_MENU, order: 100,
        resolve: ({ session, turn }) => {
          const has = turnNavBookmarks.has(session, turn)
          return [{
            id: has ? 'remove' : 'add',
            label: t(has ? 'turnNav.bookmark.remove' : 'turnNav.bookmark.add'),
            icon: { key: `${TURN_NAV_MENU}-${has ? 'remove' : 'add'}` },
            run: () => { turnNavBookmarks.toggle(session, turn) },
          }]
        },
      }),
      ...[['add', false], ['remove', true]].map(([name, filled]) => ctx.slots.inject('contextMenu.icon', () => ctx.slots.register(
        { name: 'contextMenu.icon', key: `${TURN_NAV_MENU}-${name}` },
        props => h(TurnNavBookmarkIcon, { ...props, filled })))),
    ]
    const labels = { loaded: turn => label('chat.turnNavigation.jump', turn), unloaded: turn => label('chat.turnNavigation.jumpLoad', turn) }
    let unsheet = () => {}
    const paintBookmarks = () => {
      unsheet()
      unsheet = mountModuleStyle('dsh-workbench-turn-nav-bookmarks', turnNavBookmarkCss(turnNavBookmarks.getSnapshot(), labels))
    }
    // 这一行关着的时候别的窗口可能改过书签，接上时先读一遍。
    turnNavBookmarks.reload()
    const refreshLabels = () => {
      loadedTurn = turnNavTurnMatcher(labels.loaded(placeholder), placeholder)
      unloadedTurn = turnNavTurnMatcher(labels.unloaded(placeholder), placeholder)
      paintBookmarks()
    }
    refreshLabels()
    const offLocale = ctx.locale.subscribe(refreshLabels)
    const unsubscribe = turnNavBookmarks.subscribe(paintBookmarks)
    const storage = (event) => { if (event.key === null || event.key === TURN_NAV_BOOKMARK_KEY || event.key?.startsWith(TURN_NAV_BOOKMARK_KEY + ':')) turnNavBookmarks.reload() }
    const attached = new Map()
    const live = () => {
      for (const [nav, controller] of attached) {
        if (nav.isConnected) continue
        controller.detach()
        attached.delete(nav)
      }
      return [...attached.values()]
    }
    const adopt = (event) => {
      const nav = event.target instanceof Element ? event.target.closest(TURN_NAV_SELECTOR) : null
      if (nav === null || attached.has(nav) || nav.getAttribute('aria-label') !== label('chat.turnNavigation.label')) return
      live()
      attached.set(nav, turnNavAttach(nav, env))
      // 会话打开时停在其他会话页面，停靠条里的检查看不出来，换到对话页也不会再查；第一次接上这条轨道时拿它再查一次。
      turnNavReport(turnNavCheck(turnNavSeen(nav, app.clock('chat.turnNavigation.label'))))
    }
    const escape = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      for (const controller of live()) if (!controller.nav.contains(document.activeElement)) controller.escape(event)
    }
    document.addEventListener('pointerover', adopt, true)
    document.addEventListener('focusin', adopt, true)
    document.addEventListener('keydown', escape)
    window.addEventListener('storage', storage)
    return () => {
      for (const dispose of menus) dispose()
      offLocale()
      unsubscribe()
      unsheet()
      document.removeEventListener('pointerover', adopt, true)
      document.removeEventListener('focusin', adopt, true)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('storage', storage)
      for (const controller of attached.values()) controller.detach()
      attached.clear()
    }
  }

  // ---------- 插件页这一行的配置 ----------

  /**
   * 生效状态的一句话。
   * @param {Function} t 词典。
   * @param {{state: string, reason?: string}} status 生效状态。
   * @returns {string} 插件页上显示的话。
   */
  function turnNavStatusText(t, status) {
    if (status.state === 'ok') return t('turnNav.status.ok')
    if (status.state === 'mismatch') return t('turnNav.status.mismatch', { why: t(`turnNav.why.${status.reason}`) })
    return t('turnNav.status.waiting')
  }

  /**
   * plugins.row.config 的条目：summary 和配置页都写这一行生没生效。
   * @param {{app: object, view: string}} props 插槽属性加入口上下文。
   * @returns {unknown} React 节点或文字。
   */
  function TurnNavConfigEntry(props) {
    const { app, view } = props
    const status = React.useSyncExternalStore(turnNavStatus.subscribe, turnNavStatus.getSnapshot)
    const line = turnNavStatusText(app.t, status)
    if (view === 'summary') return line
    return h('div', { className: 'dwb-notify-page' },
      h('p', { className: 'dwb-notify-hint', role: 'status' }, line))
  }

  // ---------- 挂载 ----------

  /**
   * 挂载本功能。插件页的配置页总是挂，好说明生没生效。DSH 的样式表对得上才挂停靠条里的检查；样式和轨道的控制器跟着检查的结论走：
   * 没查出对不上就挂着，查出对不上就撤掉，再查到对得上又装回来。卡片的定位只在 DSH 的卡片定位对得上时一起挂，对不上时控制台说一次，别的照常。返回撤销函数。
   * @param {{ctx: object, t: Function, clock: Function}} app 入口上下文。
   * @returns {() => void} 撤销函数。
   */
  function applyTurnNav(app) {
    const { ctx } = app
    turnNavStatus.reset()
    turnNavWarned.clear()
    const disposers = registerRowConfig(ctx, 'turn-nav', (props) => h(TurnNavConfigEntry, { app, ...props }))
    const dshStyle = typeof document === 'undefined' ? null : document.querySelector(`style[data-plugin="@deepseek-ai/dsh-client-ui-chat"][data-path="${TURN_NAV_DSH_STYLE_PATH}"]`)
    if (!turnNavStyleMatches(dshStyle?.textContent ?? null)) {
      turnNavReport({ state: 'mismatch', reason: 'style' })
    } else {
      const previewPlacementMatches = turnNavPreviewPlaceMatches(dshStyle.textContent)
      const css = previewPlacementMatches ? TURN_NAV_CSS + TURN_NAV_PLACE_CSS : TURN_NAV_CSS
      if (!previewPlacementMatches) console.warn(`dsh-workbench/turn-nav: DSH's turn preview no longer positions from ${TURN_NAV_PREVIEW_CENTER}; the preview keeps DSH's placement.`)
      disposers.push(ctx.slots.inject('conversation.input.dock', () => ctx.slots.register(
        { name: 'conversation.input.dock', id: 'dsh-workbench-turn-nav', order: 101, locale: PACKAGE_NAME },
        props => h(TurnNavDock, { ...props, app }))))
      /** 挂着的样式和控制器的撤销函数；没挂时 null。 */
      let active = null
      const follow = () => {
        const off = turnNavStatus.getSnapshot().state === 'mismatch'
        if (off && active !== null) {
          const dispose = active
          active = null
          dispose()
        } else if (!off && active === null) {
          const unstyle = mountModuleStyle('dsh-workbench-turn-nav', css)
          const unwire = turnNavWire(app)
          active = () => { unwire(); unstyle() }
        }
      }
      follow()
      disposers.push(turnNavStatus.subscribe(follow))
      disposers.push(() => {
        active?.()
        active = null
      })
    }
    return () => {
      for (const dispose of disposers.splice(0).reverse()) dispose()
    }
  }

  defineFeature('turn-nav', { inject: TURN_NAV_INJECT, zh: TURN_NAV_ZH, en: TURN_NAV_EN, mount: applyTurnNav })

  // ---- lib/session-cards-state.js ----
  /**
   * 新会话卡片的纯函数：propose_session 的参数
   * 校验、一轮三张和不重复的规矩、用户原话的核对、开始时的默认选项、workbenchSessionCards
   * 投影的折叠。不 import 任何 @deepseek-ai 包，`node --test` 直接可跑；网页端也拼进同一份，
   * 默认选项的算法两边一致。
   *
   * 投影从日志还原原生调用和 PTC 子调用（结果的 meta
   * 带着宿主核对、解析过的卡片）、工作台的插件记录 plugin:dsh-workbench/session-card（开始、
   * 在当前会话处理、关闭、撤回、过期）、来源是 workbench-session-report 的回报消息和本会话最近一轮的起止事件。
   */

  /** 模型提议新会话的工具。 */
  const PROPOSE_TOOL = 'propose_session'
  /** 卡片决定（开始、在当前会话处理、关闭）的插件记录类型。 */
  const CARD_RECORD = 'plugin:dsh-workbench/session-card'
  /** 新会话回报父会话时消息的来源种类。 */
  const REPORT_SOURCE = 'workbench-session-report'
  /** 题目的长度上限（字符）。 */
  const MAX_TITLE_CHARS = 80
  /** 说明的长度上限（字符）：说明就是新会话的第一条消息。 */
  const MAX_BRIEF_CHARS = 4000
  /** 每个选项文字的长度上限。 */
  const MAX_OPTION_CHARS = 200
  /** 用户原话摘录的长度上限。 */
  const MAX_QUOTE_CHARS = 200
  /** 一轮最多几张卡。 */
  const MAX_CARDS_PER_TURN = 3
  /** 投影里最多留几张卡。 */
  const MAX_CARDS = 50
  /** 这一轮用户的话最多留多少字（核对原话用）。 */
  const MAX_TURN_TEXT = 4000
  /** 回报里「最后一句」最多多少字。 */
  const MAX_REPORT_LAST = 300

  /** 模型可以在提议时定的选项。 */
  const OPTION_KEYS = ['workspace', 'worktree', 'agentPreset', 'model', 'reasoningEffort', 'permission']
  /** 卡片的几种状态。 */
  const CARD_STATES = ['pending', 'started', 'here', 'dismissed', 'withdrawn', 'expired']
  /** 插件记录里的动作。 */
  const RECORD_ACTIONS = { start: 'started', here: 'here', dismiss: 'dismissed', withdraw: 'withdrawn', expire: 'expired' }
  /** 结束结果能由子会话日志确认，等待类回报只表示当时的交互。 */
  const CARD_TURN_OUTCOMES = ['done', 'error', 'stopped', 'interrupted']
  const REPORT_STATES = [...CARD_TURN_OUTCOMES, 'waiting', 'approval', 'plan']

  /** 只有正常结束算完成。用户主动停止单列，宿主退出、异常中断和其他未完成的结束原因都算中断。 */
  function cardTurnOutcome(reason) {
    if (reason?.kind === 'completed') return 'done'
    if (reason?.kind === 'error') return 'error'
    if (reason?.kind === 'aborted' && reason.reason?.kind === 'user') return 'stopped'
    return 'interrupted'
  }

  /** 一个字符串参数的规范化：去空白、不许空、不许超长。 */
  function textOf(value, name, max) {
    if (value === undefined || value === null) throw new Error(`propose_session ${name} is required`)
    if (typeof value !== 'string') throw new Error(`propose_session ${name} must be a string`)
    const text = value.trim()
    if (text === '') throw new Error(`propose_session ${name} must not be blank`)
    if (text.length > max) throw new Error(`propose_session ${name} must be at most ${max} characters`)
    return text
  }

  /** 选项的规范化：只认 OPTION_KEYS；null 当没给。 */
  function optionsOf(raw) {
    if (raw === undefined || raw === null) return {}
    if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('propose_session options must be an object')
    const options = {}
    for (const [key, value] of Object.entries(raw)) {
      if (!OPTION_KEYS.includes(key)) throw new Error(`propose_session options.${key} is not an option; use ${OPTION_KEYS.join(', ')}`)
      if (value === undefined || value === null) continue
      if (key === 'worktree') {
        if (typeof value !== 'boolean') throw new Error('propose_session options.worktree must be true or false')
        options.worktree = value
      } else {
        options[key] = textOf(value, `options.${key}`, MAX_OPTION_CHARS)
      }
    }
    return options
  }

  /**
   * 校验并规范化 propose_session 的参数（JSON Schema 之外的约束）。
   * @param {unknown} raw 模型给的参数。
   * @returns {{title: string, brief: string, options: object, userQuote?: string, ask?: true}} 规范化后的参数。
   * @throws {Error} 参数不合法时，消息给模型看。
   */
  function proposalArgsOf(raw) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('propose_session requires an object')
    if (raw.ask !== undefined && raw.ask !== null && typeof raw.ask !== 'boolean') {
      throw new Error('propose_session ask must be true or false')
    }
    const title = textOf(raw.title, 'title', MAX_TITLE_CHARS)
    const brief = textOf(raw.brief, 'brief', MAX_BRIEF_CHARS)
    if (raw.ask === true) {
      if ((raw.options !== undefined && raw.options !== null) || (raw.userQuote !== undefined && raw.userQuote !== null)) {
        const error = new Error('With ask, leave out options and userQuote: the new session uses this session\'s settings. When the user asked for a separate session in their own words, do not ask; start it with userQuote.')
        error.code = 'ask-args'
        throw error
      }
      return { title, brief, options: {}, ask: true }
    }
    const options = optionsOf(raw.options)
    if (raw.userQuote === undefined || raw.userQuote === null) return { title, brief, options }
    return { title, brief, options, userQuote: textOf(raw.userQuote, 'userQuote', MAX_QUOTE_CHARS) }
  }

  /** propose_session 的撤回动作只接收卡片题目，按题目键定位当前会话提出的卡片。 */
  function withdrawArgsOf(raw) {
    if (!isRecord(raw)) throw new Error('propose_session withdraw requires an object')
    return { title: textOf(raw.title, 'title', MAX_TITLE_CHARS) }
  }

  /**
   * 判断「同一件事」用的题目键：全半角、大小写、空白和句末标点不算差别。
   * @param {string} title 题目。
   * @returns {string} 键。
   */
  function titleKey(title) {
    return String(title).normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ')
      .replace(/[\s。.!！?？…]+$/u, '').trim()
  }

  /**
   * 宿主在出卡前查的规矩：新会话不能提卡；卡片 A 一轮最多问一次；一轮最多三张；同一件事不管上一张怎样了都不再提。
   * @param {{cards: Array<{turn: number, title: string, state: string, kind?: string}>, turn: number, title: string, isChild: boolean, ask?: boolean, accepted?: Array<{turn: number, key: string, ask?: boolean}>}} input
   *   投影里的卡、这一轮的轮次、新卡的题目、调用的会话是不是从卡片开出来的、是不是卡片 A，以及已经放行、日志里还没有的卡。
   * @returns {{ok: true} | {ok: false, code: 'child'|'ask-limit'|'limit'|'duplicate', state?: string}} 结论。
   */
  function checkProposal({ cards, turn, title, isChild, ask = false, accepted = [] }) {
    if (isChild) return { ok: false, code: 'child' }
    if (ask && (cards.some(card => card.turn === turn && card.kind === 'ask') || accepted.some(item => item.turn === turn && item.ask === true))) {
      return { ok: false, code: 'ask-limit' }
    }
    const inTurn = cards.filter(card => card.turn === turn).length + accepted.filter(item => item.turn === turn).length
    if (inTurn >= MAX_CARDS_PER_TURN) return { ok: false, code: 'limit' }
    const key = titleKey(title)
    const same = cards.find(card => titleKey(card.title) === key)
    if (same !== undefined) return { ok: false, code: 'duplicate', state: same.state }
    if (accepted.some(item => item.key === key)) return { ok: false, code: 'duplicate', state: 'pending' }
    return { ok: true }
  }

  /** 中日文字和全角标点（它们旁边的空白不算差别）。 */
  const CJK = '\\u2e80-\\u9fff\\u3000-\\u303f\\uff00-\\uffef'

  /** 比较原话用：全半角、大小写统一，空白折成一个空格，中文旁边的空白去掉。 */
  function squash(text) {
    return String(text ?? '').normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()
      .replace(new RegExp(` (?=[${CJK}])|(?<=[${CJK}]) `, 'gu'), '')
  }

  /**
   * 要求另开会话的说法：要有动作，也要有会话。中文是「另开／新开／新建／单独开／再开……（一个）
   * 会话」「开（一）个新的／单独的会话」；英文是 open/start/create… 加 new/separate… session。
   * 只提到「会话」或 session 这个词的不算。
   */
  const ASK_FOR_SESSION = [
    /(?:另|新|单独|再|重新)(?:开|建|起)(?:一个|一|个)?(?:新的?|单独的?|独立的?)?会话/gu,
    /开(?:一个|一|个)?(?:新的?|单独的?|独立的?|另一个|另外一个)会话/gu,
    /\b(?:open|start|create|launch|begin|spin up|kick off)\s+(?:up\s+)?(?:(?:a|an|one)\s+)?(?:brand\s+)?(?:new|separate|fresh|different|dedicated|another)\s+session\b/gu,
  ]
  /** 否定、改口、暂缓或征求意见都可能出现在请求前后，按整条消息判断。 */
  const REFUSAL = /不(?:要|用|必|需要|想|准|许|该|应该|是|行|开|再|能|会|愿意|打算|考虑|允许)|先不|暂(?:时)?不|无需|没必要|(?<![特识区分级类])别|勿|禁止|算了|改主意|取消|在(?:这里|这儿|当前会话|本会话)|\b(?:(?:do|does|wo|ca|should|would|must|could|did|is|was)n['’]?t|cannot|no|not|never|without|instead of|rather than|unnecessary|nevermind|changed my mind|on second thought|stay here|keep (?:it|this) (?:here|in (?:this|the current) session)|cancel|stop)\b/u
  // 要求等待，或用户要自己同意、查看、收到通知后再开始的，一律出卡。看用户有没有把自己放进流程，不逐句列举。
  const DEFER = /等[我你待等一下会]|暂缓|暂停|稍后|稍等|晚点|以后再|再说|征得|征求|先(?:问|确认|看看|放)|[让诉问跟向经]我|给我(?:看|过)|我.{0,6}(?:同意|确认|许可|批准|允许|过目|点头)|(?:同意|确认|许可|批准|允许|过目|点头).{0,2}[后再才了]|\b(?:wait|hold (?:on|off)|pause|postpone|delay|later|until|(?:ask|confirm|check) first|(?:ask|tell|show|let|by|with) me|my (?:permission|approval|consent|confirmation|ok|okay|go-ahead|sign-?off|review)|(?:after|once|when|unless|if) i|after (?:confirmation|approval)|(?:get|ask for|need|with|without) (?:permission|approval|consent)|before you|i (?:approve|confirm|agree|ok|okay))\b/u
  const QUESTION = /\?|还是|或者|是否|可否|能否|可不可以|合适不合适|好不好|怎么(?:样|看)|如何(?:[。,;!.]|$)|[吗么呢](?:[。,;!.]|$)|你们?(?:觉得|建议|认为|看呢|的意见)|(?:征求|听听)你们?的?(?:意见|建议)|\b(?:or|whether|do you think|what (?:do|would) you|would you recommend|any suggestions|(?:should|shall|could|can|would) (?:we|you|i))\b/u
  /** 介绍按钮、说明或假设时，命令的字样只是被提及。 */
  const MENTION = /文案|字样|示例|例如|请问|怎么|如何|不确定|假如|假设|如果|说过|写着|我(?:会|打算|准备|自己)|说明(?:里|上|中)?(?:写|说)|\b(?:if|unless|how (?:to|do|can|would)|for example|i(?:['’]ll| will| am going to)|the phrase|instructions? (?:say|says|said)|button (?:labeled|labelled))\b/u
  const LABEL_AFTER_ASK = /^\s*(?:这(?:几个字|句话)|(?:是|指的是|作为).{0,32}(?:文案|标签|字样|名称)|(?:is|was)\s+(?:(?:the|a|an)\s+)?(?:label|phrase|text|wording)\b)/u
  /** 引号或代码里的文字可能是界面名称、文档或他人原话，改由用户在卡片上确认。 */
  const QUOTED_TEXT = /「[^」]*」|『[^』]*』|“[^”]*”|‘[^’]*’|«[^»]*»|"[^"]*"|\x60[^\x60]*\x60|(?<![\p{L}\p{N}])'[^']*'(?![\p{L}\p{N}])/gu

  /**
   * 核对本轮唯一一条用户消息。摘录必须包含明确的请求，不能只是提到会话。
   * @param {string} quote 模型摘录的原话。
   * @param {string|string[]} turnText 单条原话或投影保留的用户消息。
   * @returns {boolean} 核对通过。
   */
  function quoteFromUser(quote, turnText) {
    if (Array.isArray(turnText) && turnText.length !== 1) return false
    const text = squash(Array.isArray(turnText) ? turnText[0] : turnText)
    const words = squash(quote)
    if (!words || !text.includes(words)) return false
    // 引文不参与判断，保留原位置以核对摘录的范围。
    const plain = text.replace(QUOTED_TEXT, part => '…'.repeat(part.length))
    if (REFUSAL.test(plain) || DEFER.test(plain) || QUESTION.test(plain)) return false
    for (const pattern of ASK_FOR_SESSION) {
      for (const match of plain.matchAll(pattern)) {
        const index = match.index
        const end = index + match[0].length
        const from = text.lastIndexOf(words, index)
        if (from < 0 || from + words.length < end) continue
        const before = plain.slice(0, index)
        if (MENTION.test(before) || /觉得|建议|考虑|不$/u.test(before)) continue
        if (!LABEL_AFTER_ASK.test(plain.slice(end))) return true
      }
    }
    return false
  }

  /** 三种权限从低到高。 */
  const PERMISSION_ORDER = ['read-only', 'workspace-write', 'danger-full-access']

  /**
   * 权限的高低：仅可查看 < 工作区内修改 < 完全权限；custom、取不到的按仅可查看算。
   * @param {string | undefined} permission 权限的取值。
   * @returns {number} 越大越高。
   */
  function permissionRank(permission) {
    return Math.max(0, PERMISSION_ORDER.indexOf(permission))
  }

  /**
   * 不出卡、直接开会话还要满足的：工作区和当前会话相同，权限不高于当前会话（按当前会话实际的
   * 权限比，custom 或取不到的按仅可查看算）。模型、Agent 预设、推理等级、工作树不限。
   * @param {{workspaceId?: string, permission?: string}} chosen 要用的选项（cardDefaults 加核对以后）。
   * @param {{workspaceId?: string, permission?: string}} current 当前会话的选项（currentOf，不带回退）。
   * @param {(permission: string) => {sandbox: string, approval: string}} [resolvePermission] 宿主目录中的实际沙箱和审批规则。
   * @returns {'workspace' | 'permission' | undefined} 不能直接开的原因；能开是 undefined。
   */
  function directStartBlock(chosen, current, resolvePermission) {
    if (current.workspaceId === undefined || chosen.workspaceId !== current.workspaceId) return 'workspace'
    // 未知的父权限按只读比较；未知的目标（包括没有可设置的权限）必须留给用户确认。
    if (!PERMISSION_ORDER.includes(chosen.permission)) return 'permission'
    if (permissionRank(chosen.permission) > permissionRank(current.permission)) return 'permission'
    if (resolvePermission !== undefined) {
      try {
        const target = resolvePermission(chosen.permission)
        const source = PERMISSION_ORDER.includes(current.permission) ? resolvePermission(current.permission) : undefined
        if (!PERMISSION_ORDER.includes(target?.sandbox) || !['ask', 'never'].includes(target.approval)) return 'permission'
        const targetRank = permissionRank(target.sandbox)
        const sourceRank = permissionRank(source?.sandbox)
        if (targetRank > sourceRank) return 'permission'
        // rc.3 的 never 自动拒绝每个审批请求。改成 ask 以后原先被拒的请求可能获批。
        // 从官方完全权限降到真正的受限模式是约定的降级，其余交叉变化留给用户确认。
        if (target.approval === 'ask' && source?.approval !== 'ask') {
          const fromFullAccess = current.permission === 'danger-full-access' && source?.sandbox === 'danger-full-access' && source.approval === 'never'
          if (!fromFullAccess || chosen.permission !== target.sandbox || targetRank >= sourceRank) return 'permission'
        }
      } catch {
        return 'permission'
      }
    }
    return undefined
  }

  /**
   * 模型给的推理等级在这个模型上不能用时换成模型的默认等级；模型没有推理等级就不带。
   * @param {string | undefined} effort 想用的推理等级。
   * @param {{efforts?: Array<{id: string}>, defaultEffort?: string} | undefined} info 模型目录里的这一项；不知道是哪个模型时 undefined。
   * @returns {string | undefined} 能用的推理等级。
   */
  function fitEffort(effort, info) {
    if (info === undefined) return effort
    const efforts = (info.efforts ?? []).map(item => item.id)
    if (efforts.length === 0) return undefined
    return effort !== undefined && efforts.includes(effort) ? effort : info.defaultEffort ?? efforts[0]
  }

  /** 当前会话的权限是 custom、取不到或不在可选里时，依次换成这几种（绝不换成完全权限）。 */
  const FALLBACK_PERMISSIONS = ['workspace-write', 'read-only']
  /** 当前会话的 Agent 预设不在可选里时先换成它（标准模式），没有就换成第一项。 */
  const FALLBACK_PRESET = 'standard'

  /**
   * 开始时用的选项：模型在提议时定了的照它的（用户在对话里说过的，模型照用户说的定）；
   * 模型没定模型时，第一次用当前会话的模型，以后用上一次选的模型（它已不在模型目录里时用当前会话的）；
   * 其余没定的和当前会话一样。
   * 工作树默认不用。给了 choices 时，当前会话的权限（custom、取不到）、Agent 预设、工作区不在可选
   * 里的，换成可选的一项。提议明确指定的工作区和预设失效时保留原值。权限换成工作区内修改，没有就仅可查看，绝不换成
   * 完全权限；预设换成标准模式，没有就第一项；工作区换成当前会话所在的那个，没有就第一项。
   * @param {{proposed?: object, current?: object, lastModel?: {provider: string, model: string}, models?: Array<object>, choices?: object}} input
   *   模型定的选项（已解析成标准值）、当前会话的选项、上一次选的模型、模型目录（默认取 choices.models）、宿主现在能选的。
   * @returns {{workspaceId?: string, worktree: boolean, agentPreset?: string, model?: {provider: string, model: string}, reasoningEffort?: string, permission?: string}} 选项。
   */
  function cardDefaults({ proposed = {}, current = {}, lastModel, models = undefined, choices = undefined }) {
    const catalog = models ?? choices?.models ?? []
    /** 模型目录里的这一项；不在目录里（比如已被移除）是 undefined。 */
    const infoOf = model => model === undefined ? undefined : catalog.find(item => item.provider === model.provider && item.model === model.model)
    const model = proposed.model ?? (infoOf(lastModel) !== undefined ? lastModel : current.model)
    const info = infoOf(model)
    let workspaceId = proposed.workspaceId ?? current.workspaceId
    let agentPreset = proposed.agentPreset ?? current.agentPreset
    let permission = proposed.permission ?? current.permission
    if (choices !== undefined) {
      /** 依次取第一个可选的。 */
      const pick = (allowed, ...candidates) => candidates.find(value => value !== undefined && allowed.includes(value))
      const workspaces = choices.workspaces.map(item => item.id)
      workspaceId = proposed.workspaceId ?? pick(workspaces, current.workspaceId) ?? workspaces[0]
      const presets = choices.presets.map(item => item.id)
      agentPreset = proposed.agentPreset ?? pick(presets, current.agentPreset, FALLBACK_PRESET) ?? presets[0]
      const permissions = choices.permissions.map(item => item.value)
      permission = permissions.length === 0 ? undefined : pick(permissions, proposed.permission, current.permission, ...FALLBACK_PERMISSIONS)
    }
    return {
      workspaceId,
      worktree: proposed.worktree ?? false,
      agentPreset,
      model,
      reasoningEffort: fitEffort(proposed.reasoningEffort ?? current.reasoningEffort, info),
      permission,
    }
  }

  /** 询问卡沿用设置时，摘要与实际发送目标必须一致。同名模型还要核对提供商。 */
  function sameSessionSettings(left, right) {
    return left?.workspaceId === right?.workspaceId && left?.agentPreset === right?.agentPreset
      && left?.model?.provider === right?.model?.provider && left?.model?.model === right?.model?.model
      && left?.reasoningEffort === right?.reasoningEffort && left?.permission === right?.permission
  }

  /** 比较名字用：全半角、大小写、首尾空白不算差别。 */
  function foldName(text) {
    return String(text ?? '').normalize('NFKC').trim().toLowerCase()
  }

  /** 路径比较用：再去掉末尾的斜杠。 */
  function foldPath(text) {
    return foldName(text).replace(/[\\/]+$/u, '')
  }

  /** 路径的最后一段。 */
  function lastSegment(path) {
    return foldPath(path).split(/[\\/]/u).at(-1) ?? ''
  }

  /** 三种权限的官方叫法（DSH 权限选择器的中英文），模型照界面上的叫法说也认得。 */
  const PERMISSION_LABELS = {
    'read-only': ['仅可查看', 'read only'],
    'workspace-write': ['工作区内修改', 'workspace write'],
    'danger-full-access': ['完全权限', 'full access'],
  }

  /** 认不出时给模型的话：哪个选项、给了什么、能选什么。 */
  function unknownOption(name, value, allowed) {
    return new Error(`propose_session options.${name} "${value}" is not available; choose one of: ${allowed.join(', ')}`)
  }

  /**
   * 把模型在提议时给的选项解析成 DSH 用的标准值：工作区认 id、名字、路径和路径末段，预设认
   * id 和名字，模型认「提供方/模型」、模型 id 和显示名，推理等级认 id 和名字，权限认取值、名字
   * 和界面上的叫法。认不出就报错并列出能选的，模型据此改。
   * @param {object} options proposalArgsOf 规范化后的 options。
   * @param {{workspaces: Array<{id: string, title?: string, path?: string}>, presets: Array<{id: string, name?: string}>, models: Array<object>, permissions: Array<{value: string, name?: string}>, worktree: boolean}} choices 宿主现在能选的。
   * @returns {{workspaceId?: string, worktree?: boolean, agentPreset?: string, model?: {provider: string, model: string}, reasoningEffort?: string, permission?: string}} 标准值。
   * @throws {Error} 有认不出的选项时。
   */
  function resolveProposedOptions(options, choices) {
    const resolved = {}
    if (options.workspace !== undefined) {
      const want = foldPath(options.workspace)
      let hits = []
      for (const matches of [
        item => foldName(item.id) === want,
        item => item.path !== undefined && foldPath(item.path) === want,
        item => foldName(item.title) === want,
        item => item.path !== undefined && lastSegment(item.path) === want,
      ]) {
        hits = choices.workspaces.filter(matches)
        if (hits.length) break
      }
      if (hits.length !== 1) throw unknownOption('workspace', options.workspace, choices.workspaces.map(item => hits.length ? item.id : item.title || item.path || item.id))
      const [hit] = hits
      resolved.workspaceId = hit.id
    }
    if (options.worktree !== undefined) {
      if (options.worktree && !choices.worktree) throw new Error('propose_session options.worktree is not available: this DSH has no worktree support (the official change requests and worktrees bundle)')
      resolved.worktree = options.worktree
    }
    if (options.agentPreset !== undefined) {
      const want = foldName(options.agentPreset)
      const hit = choices.presets.find(item => foldName(item.id) === want || foldName(item.name) === want)
      if (hit === undefined) throw unknownOption('agentPreset', options.agentPreset, choices.presets.map(item => item.id))
      resolved.agentPreset = hit.id
    }
    let modelInfo
    if (options.model !== undefined) {
      const want = foldName(options.model)
      const fullName = item => `${item.provider}/${item.model}`
      let hits = choices.models.filter(item => foldName(fullName(item)) === want)
      if (!hits.length) hits = choices.models.filter(item => foldName(item.model) === want)
      if (!hits.length) hits = choices.models.filter(item => foldName(item.name) === want)
      if (hits.length !== 1) throw unknownOption('model', options.model, (hits.length ? hits : choices.models).map(fullName))
      modelInfo = hits[0]
      resolved.model = { provider: modelInfo.provider, model: modelInfo.model }
    }
    if (options.reasoningEffort !== undefined) {
      const efforts = modelInfo !== undefined ? modelInfo.efforts ?? []
        : [...new Map(choices.models.flatMap(item => item.efforts ?? []).map(item => [item.id, item])).values()]
      const want = foldName(options.reasoningEffort)
      const hit = efforts.find(item => foldName(item.id) === want || foldName(item.name) === want)
      if (hit === undefined) throw unknownOption('reasoningEffort', options.reasoningEffort, efforts.map(item => item.id))
      resolved.reasoningEffort = hit.id
    }
    if (options.permission !== undefined) {
      const want = foldName(options.permission)
      const hit = choices.permissions.find(item => foldName(item.value) === want || foldName(item.name) === want
        || (PERMISSION_LABELS[item.value] ?? []).some(label => foldName(label) === want))
      if (hit === undefined) throw unknownOption('permission', options.permission, choices.permissions.map(item => item.value))
      resolved.permission = hit.value
    }
    return resolved
  }

  function unavailableCardTarget(options, choices) {
    if (!choices.workspaces.some(item => item.id === options.workspaceId)) return 'workspace'
    if (!choices.presets.some(item => item.id === options.agentPreset)) return 'preset'
  }

  /** 开始时选项不对：带着是哪一项，网页按它报错。 */
  function invalidStart(field) {
    const error = new Error(`invalid ${field}`)
    error.code = 'invalid-options'
    error.field = field
    return error
  }

  /**
   * 开始时核对网页送来的选项：都还在、互相配得上（推理等级是这个模型有的；没有推理等级的模型不带）。
   * @param {unknown} options 网页送来的选项。
   * @param {object} choices 宿主现在能选的（同 resolveProposedOptions）。
   * @returns {{workspaceId: string, worktree: boolean, agentPreset: string, model: {provider: string, model: string}, reasoningEffort?: string, permission?: string}} 核对过的选项。
   * @throws {Error} 有一项不对时，error.field 说是哪一项。
   */
  function validateStartOptions(options, choices) {
    if (!isRecord(options)) throw invalidStart('options')
    const { workspaceId, worktree, agentPreset, model, reasoningEffort, permission } = options
    const missing = unavailableCardTarget(options, choices)
    if (missing) throw invalidStart(missing)
    if (typeof worktree !== 'boolean' || (worktree && !choices.worktree)) throw invalidStart('worktree')
    const info = isRecord(model) ? choices.models.find(item => item.provider === model.provider && item.model === model.model) : undefined
    if (info === undefined) throw invalidStart('model')
    const efforts = (info.efforts ?? []).map(item => item.id)
    if (efforts.length === 0 ? reasoningEffort !== undefined && reasoningEffort !== null : !efforts.includes(reasoningEffort)) throw invalidStart('effort')
    if (choices.permissions.length > 0 ? !choices.permissions.some(item => item.value === permission) : permission !== undefined && permission !== null) throw invalidStart('permission')
    return {
      workspaceId, worktree, agentPreset, model: { provider: info.provider, model: info.model },
      reasoningEffort: efforts.length === 0 ? undefined : reasoningEffort,
      permission: choices.permissions.length === 0 ? undefined : permission,
    }
  }

  /** 投影的空状态。turnText 是这一轮用户发的话（核对原话用，不发给网页）。 */
  function cardsInit() {
    return { lastTurn: 0, turnOutcome: null, turnText: [], turnSource: null, calls: {}, cards: [] }
  }

  /** 先排除引用和缩进代码再截长，避免丢掉行首标记后把它们当成用户原话。 */
  function unquotedUserText(content) {
    if (!Array.isArray(content)) return ''
    const text = content.filter(block => block?.type === 'text').map(block => block.text).join('\n')
    return text.split(/\r\n?|\n/u).filter(line => {
      // 只用归一化后的行判断，保留正文原样。全角 ＞ 会转成 >，其他相似符号（如 ›）不处理。
      const normalized = line.normalize('NFKC')
      return !/^(?: {4}| *\t)/u.test(normalized) && !normalized.trimStart().startsWith('>')
    }).join('\n')
  }

  /** 普通对象（不是数组、不是 null）。 */
  function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
  }

  /** 卡片 A 在 meta 和投影里带的 ask 记录校验。 */
  function isAskRecord(value) {
    if (!isRecord(value) || (value.choice !== 'new' && value.choice !== 'here')) return false
    // 按设置自动处理、记住这次的选择、使用自填文字是三种互斥的出处。
    const { choice, auto, remember, custom } = value
    if (auto !== undefined) {
      return remember === undefined && custom === undefined && (auto === 'setting' || (auto === 'no-answer' && choice === 'here'))
    }
    if (remember !== undefined) return custom === undefined && remember === (choice === 'new' ? 'always-new' : 'always-here')
    return custom === undefined || (choice === 'here' && typeof custom === 'string')
  }

  /** 卡片 A 选择另开时，日志和检查点都要记下实际子会话和启动选项。 */
  function hasAskStart(childId, options) {
    return typeof childId === 'string' && childId.trim() !== '' && isRecord(options)
  }

  /** 从 meta.card.ask 复制干净的字段；形状不对返回 undefined。 */
  function askMetaOf(value) {
    if (!isAskRecord(value)) return undefined
    return {
      choice: value.choice,
      ...(value.auto === undefined ? {} : { auto: value.auto }),
      ...(value.remember === undefined ? {} : { remember: value.remember }),
      ...(value.custom === undefined ? {} : { custom: value.custom }),
    }
  }

  /** 结果 meta 里的卡片；形状不对就当没有。 */
  function cardOfMeta(meta) {
    const card = isRecord(meta) && meta.ok === true ? meta.card : undefined
    if (!isRecord(card) || typeof card.title !== 'string' || typeof card.brief !== 'string') return undefined
    const options = isRecord(card.options) ? card.options : {}
    const started = isRecord(card.started) && typeof card.started.childId === 'string' ? card.started : undefined
    const createdAt = Number.isFinite(card.createdAt) ? card.createdAt : undefined
    if (card.kind === undefined) return card.ask === undefined ? { title: card.title, brief: card.brief, options, started, ...(createdAt === undefined ? {} : { createdAt }) } : undefined
    if (card.kind !== 'ask') return undefined
    if (card.ask === undefined) return card.started === undefined ? { title: card.title, brief: card.brief, options, kind: 'ask', ...(createdAt === undefined ? {} : { createdAt }) } : undefined
    const ask = askMetaOf(card.ask)
    if (ask === undefined) return undefined
    if (ask.choice === 'new' ? !hasAskStart(started?.childId, started?.options) : card.started !== undefined) return undefined
    return { title: card.title, brief: card.brief, options, kind: 'ask', ask, started, ...(createdAt === undefined ? {} : { createdAt }) }
  }

  /**
   * workbenchSessionCards 投影的折叠。认不出的事件、形状不对的记录都跳过（抛错会让这个
   * 会话以后每次读都失败）。
   * @param {object} state 当前状态。
   * @param {{type: string, data: any, ignorable?: boolean}} event 会话事件。
   * @returns {object} 新状态。
   */
  function cardsFold(state, event) {
    const data = event.data
    switch (event.type) {
      case 'turn/start':
        return typeof data?.turn === 'number' ? { ...state, lastTurn: data.turn, turnOutcome: 'open', turnText: [], turnSource: null } : state
      case 'turn/end':
        return data?.turn === state.lastTurn ? { ...state, turnOutcome: cardTurnOutcome(data.reason) } : state
      case 'user/message': {
        const source = data?.source
        const turnSource = state.turnSource === null
          ? (source?.kind === 'user' ? 'user' : 'automatic')
          : state.turnSource
        if (source?.kind === 'user') {
          // 本轮已有用户消息或由自动事件发起时，不再保留可供直接新建的原话。
          const text = state.turnSource === null && !state.turnText.length ? unquotedUserText(data.content) : ''
          return { ...state, turnSource, turnText: [text.length > MAX_TURN_TEXT ? '' : text] }
        }
        if (source?.kind !== REPORT_SOURCE) return { ...state, turnSource }
        const reports = Array.isArray(source.reports) ? source.reports : [source]
        const cards = state.cards.slice()
        for (const report of reports) {
          if (!isRecord(report) || !REPORT_STATES.includes(report.state) || typeof report.cardId !== 'string') continue
          const at = cards.findIndex(card => card.id === report.cardId)
          if (at < 0) continue
          const last = typeof report.last === 'string' ? report.last.slice(0, MAX_REPORT_LAST) : ''
          cards[at] = { ...cards[at], report: { state: report.state, last } }
          delete cards[at].reportDelayed
        }
        return { ...state, turnSource, cards }
      }
      case 'tool/call':
        if (data?.name !== PROPOSE_TOOL || typeof data.callId !== 'string') return state
        return { ...state, calls: { ...state.calls, [data.callId]: { turn: data.turn } } }
      case 'tool/ptc-dispatch':
      case 'tool/result': {
        // PTC 结果自己带工具名和子调用号，在所属轮次内提交。只还原元数据，不执行动作。
        const ptc = event.type === 'tool/ptc-dispatch'
        const message = ptc ? data : data?.message
        const callId = ptc ? data?.subCallId : message?.toolCallId ?? message?.source?.callId
        if (typeof callId !== 'string' || (ptc ? data.name !== PROPOSE_TOOL : !Object.hasOwn(state.calls, callId))) return state
        const turn = ptc ? state.lastTurn : state.calls[callId].turn
        const calls = ptc ? state.calls : { ...state.calls }
        if (!ptc) delete calls[callId]
        const meta = message.isError || data.error !== undefined ? undefined : cardOfMeta(data.meta)
        if (meta === undefined) return ptc ? state : { ...state, calls }
        const order = state.cards.filter(card => card.turn === turn).length
        const isAsk = meta.kind === 'ask'
        const card = {
          id: callId, turn, order, title: meta.title, brief: meta.brief, options: meta.options,
          ...(Number.isFinite(meta.createdAt) ? { createdAt: meta.createdAt } : Number.isFinite(event.time) ? { createdAt: event.time } : {}),
          ...(isAsk ? { kind: 'ask' } : {}),
          ...(meta.ask === undefined ? {} : { ask: meta.ask }),
          state: meta.started !== undefined ? 'started' : meta.ask !== undefined ? 'here' : 'pending',
          ...(meta.started === undefined ? {} : { childId: meta.started.childId, started: isRecord(meta.started.options) ? meta.started.options : {} }),
        }
        const cards = [...state.cards, card]
        if (cards.length > MAX_CARDS) cards.splice(0, cards.length - MAX_CARDS)
        return { ...state, calls, cards }
      }
      default: {
        if (event.type !== CARD_RECORD || event.ignorable !== true || !isRecord(data)) return state
        const at = state.cards.findIndex(card => card.id === data.cardId)
        if (at < 0) return state
        const target = state.cards[at]
        if (data.action === 'report-delayed' && target.state === 'started' && target.childId === data.childId) {
          const cards = state.cards.slice()
          cards[at] = { ...target, reportDelayed: true }
          return { ...state, cards }
        }
        if (target.state !== 'pending') return state
        if (target.kind === 'ask' && data.action !== 'withdraw' && data.action !== 'expire') {
          if (data.action === 'start') {
            if (!hasAskStart(data.childId, data.options)) return state
            if (data.remember !== undefined && data.remember !== 'always-new') return state
            const ask = data.remember === 'always-new' ? { choice: 'new', remember: 'always-new' } : { choice: 'new' }
            const cards = state.cards.slice()
            cards[at] = { ...target, state: 'started', childId: data.childId, started: data.options, ask }
            return { ...state, cards }
          }
          if (data.action !== 'here' || (data.remember !== undefined && data.remember !== 'always-here')) return state
          const ask = data.remember === 'always-here' ? { choice: 'here', remember: 'always-here' } : { choice: 'here' }
          const cards = state.cards.slice()
          cards[at] = { ...target, state: 'here', ask }
          return { ...state, cards }
        }
        // 只认 RECORD_ACTIONS 自己的键：toString 这类原型上的名字、['dismiss'] 这类数组都不算。
        const next = typeof data.action === 'string' && Object.hasOwn(RECORD_ACTIONS, data.action) ? RECORD_ACTIONS[data.action] : undefined
        if (next === undefined || (next === 'started' && typeof data.childId !== 'string')) return state
        const cards = state.cards.slice()
        cards[at] = next === 'started'
          ? { ...target, state: next, childId: data.childId, started: isRecord(data.options) ? data.options : {} }
          : { ...target, state: next }
        return { ...state, cards }
      }
    }
  }

  const DAY_MS = 24 * 60 * 60 * 1000

  /** 取出已经超过保留天数的待处理卡；没有创建时间的旧卡不猜过期。 */
  function expiredCardIds(state, { now = Date.now(), expiryDays } = {}) {
    if (!Number.isFinite(now) || !Number.isFinite(expiryDays) || expiryDays <= 0) return []
    const cutoff = now - expiryDays * DAY_MS
    return state.cards.filter(card => card.state === 'pending' && Number.isFinite(card.createdAt) && card.createdAt <= cutoff).map(card => card.id)
  }

  /** 网页只收轮次、结束结果和卡片。本轮用户的话和故障详情留在宿主。 */
  function cardsViewOf(state, options = {}) {
    const expired = new Set(expiredCardIds(state, options))
    const cards = expired.size === 0 ? state.cards : state.cards.map(card => expired.has(card.id) ? { ...card, state: 'expired' } : card)
    return { lastTurn: state.lastTurn, turnOutcome: state.turnOutcome ?? null, cards }
  }

  /** 旧记录里没有本轮结果时保留未知状态。 */
  function parseTurnOutcome(value) {
    if (value == null) return null
    if (value === 'open' || CARD_TURN_OUTCOMES.includes(value)) return value
    throw new Error('workbenchSessionCards turn outcome is malformed')
  }

  /** 校验一张卡的形状。 */
  function parseCard(card) {
    if (!isRecord(card) || typeof card.id !== 'string' || !Number.isInteger(card.turn) || !Number.isInteger(card.order)
      || typeof card.title !== 'string' || typeof card.brief !== 'string' || !isRecord(card.options) || !CARD_STATES.includes(card.state)) {
      throw new Error('workbenchSessionCards card is malformed')
    }
    if (card.createdAt !== undefined && !Number.isFinite(card.createdAt)) throw new Error('workbenchSessionCards card is malformed')
    if (card.kind === undefined && card.ask === undefined) return card
    if (card.kind === 'ask') {
      if (card.state === 'pending' && card.ask === undefined && card.childId === undefined && card.started === undefined) return card
      if (['withdrawn', 'expired'].includes(card.state) && card.ask === undefined && card.childId === undefined && card.started === undefined) return card
      if (isAskRecord(card.ask)) {
        if (card.ask.choice === 'new' && card.state === 'started' && hasAskStart(card.childId, card.started)) return card
        if (card.ask.choice === 'here' && card.state === 'here' && card.childId === undefined && card.started === undefined) return card
      }
    }
    throw new Error('workbenchSessionCards card is malformed')
  }

  /**
   * 校验持久化的投影状态（检查点文件里的 JSON 是文件边界）。
   * @param {unknown} value 存档里的值。
   * @returns {object} 状态。
   * @throws {Error} 形状不对时（检查点作废，从空状态重放）。
   */
  function parseCardsState(value) {
    if (!isRecord(value) || !Number.isInteger(value.lastTurn)
      || (typeof value.turnText !== 'string' && !(Array.isArray(value.turnText) && value.turnText.every(text => typeof text === 'string')))
      || (value.turnSource !== undefined && value.turnSource !== null && value.turnSource !== 'user' && value.turnSource !== 'automatic')
      || !isRecord(value.calls) || !Array.isArray(value.cards)) {
      throw new Error('workbenchSessionCards state is malformed')
    }
    return {
      lastTurn: value.lastTurn, turnOutcome: parseTurnOutcome(value.turnOutcome), turnSource: value.turnSource ?? null,
      // 旧检查点把多条消息拼在一起，无法确认边界，保留卡片供用户决定。
      turnText: Array.isArray(value.turnText) ? value.turnText : [],
      calls: value.calls, cards: value.cards.map(parseCard),
    }
  }

  /**
   * 校验发给网页的视图。
   * @param {unknown} value 视图。
   * @returns {{lastTurn: number, turnOutcome: string | null, cards: Array<object>}} 视图。
   */
  function parseCardsView(value) {
    if (!isRecord(value) || !Number.isInteger(value.lastTurn) || !Array.isArray(value.cards)) throw new Error('workbenchSessionCards view is malformed')
    return { lastTurn: value.lastTurn, turnOutcome: parseTurnOutcome(value.turnOutcome), cards: value.cards.map(parseCard) }
  }

  /** 「模型提议另开会话时」这项设置的三个值：询问（默认）、总是新建会话、总是在当前会话处理。 */
  const OWN_SESSION_MODES = ['ask', 'always-new', 'always-here']

  /** 默认设置：每次询问。 */
  function defaultOwnSessionPrefs() {
    return { ownSession: 'ask' }
  }

  /**
   * 校验这项设置：存档文件和网页送来的值都要过这一道。
   * @param {unknown} value 读到的值。
   * @returns {{ownSession: 'ask' | 'always-new' | 'always-here'}} 设置。
   * @throws {Error} ownSession 不是这三个值之一时。
   */
  function ownSessionPrefsOf(value) {
    if (!isRecord(value) || !OWN_SESSION_MODES.includes(value.ownSession)) {
      throw new Error(`ownSession must be one of ${OWN_SESSION_MODES.join(', ')}`)
    }
    return { ownSession: value.ownSession }
  }

  // ---- src/client/session-links-model.js ----
  /**
   * 关联会话的纯函数：宿主父子记录的解析和索引、会话面板「关联会话」清单每一行的状态和时间列、
   * 子会话「环境」分栏里的「来自」行、侧边栏缩进的相邻判断和样式、什么时候重读宿主的父子记录。
   * 不碰 DOM，node --test 直接可跑；界面在 session-links.js，父子记录在宿主的 session-cards.json。
   * 顶层名字都带 links 前缀：客户端各模块拼进同一个作用域，不能和别的模块重名。
   */

  /** 会话编号的样子（和宿主 session-cards.js 的 SESSION_ID 一致）；也保证能直接写进样式的属性选择器。 */
  const LINKS_SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/u

  /** 侧边栏子会话的缩进。 */
  const LINKS_INDENT_PX = 16

  /** 普通对象。 */
  function linksIsRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
  }

  /**
   * 读宿主 /api/dsh-workbench.session-cards.links 的回答（网络边界）：形状不对的单条记录丢掉。
   * @param {unknown} body 回答的 JSON。
   * @returns {Array<{childId: string, parentId: string, title: string, startedAt: number, state?: string, reportedAt?: number}> | undefined}
   *   父子记录；整份回答不对时 undefined（调用方保留上一次读到的）。
   */
  function linksParse(body) {
    if (!linksIsRecord(body) || body.ok !== true || !linksIsRecord(body.value) || !Array.isArray(body.value.links)) return undefined
    const links = []
    for (const item of body.value.links) {
      if (!linksIsRecord(item) || typeof item.childId !== 'string' || typeof item.parentId !== 'string'
        || !LINKS_SESSION_ID.test(item.childId) || !LINKS_SESSION_ID.test(item.parentId)
        || typeof item.title !== 'string' || !Number.isFinite(item.startedAt)) continue
      links.push({
        childId: item.childId, parentId: item.parentId, title: item.title, startedAt: item.startedAt,
        ...(typeof item.state === 'string' ? { state: item.state } : {}),
        ...(Number.isFinite(item.reportedAt) ? { reportedAt: item.reportedAt } : {}),
      })
    }
    return links
  }

  /**
   * 父子记录的两个索引。
   * @param {ReturnType<typeof linksParse>} links 父子记录。
   * @returns {{parentOf: Map<string, object>, childrenOf: Map<string, object[]>}} 子会话 → 记录；来源会话 → 它开出的记录（按开出时间）。
   */
  function linksIndex(links) {
    const parentOf = new Map()
    const childrenOf = new Map()
    for (const item of links ?? []) {
      parentOf.set(item.childId, item)
      const list = childrenOf.get(item.parentId)
      if (list === undefined) childrenOf.set(item.parentId, [item])
      else list.push(item)
    }
    return { parentOf, childrenOf }
  }

  /** 等待类交互对应的时间列简写（和官方侧边栏行尾同一个词）。 */
  const LINKS_PENDING_KEYS = { waiting: 'links.compact.answer', approval: 'links.compact.approval', plan: 'links.compact.plan' }

  /**
   * 卡片和关联清单共用。实时交互和运行状态优先。停下后用子会话自己的投影，父会话的回报可能
   * 还停在上一轮或上一次提问。只有已知空闲、但日志还有未闭合的一轮时，才把这一轮视为中断。
   */
  function linksChildState(status, entry, reported) {
    const kind = status?.pendingInteraction?.kind
    if (kind === 'question') return 'waiting'
    if (kind === 'approval') return 'approval'
    if (kind === 'plan-review') return 'plan'
    const running = status?.running ?? entry?.running
    if (running === true) return 'running'
    const outcome = entry?.projectionValues?.workbenchSessionCards?.turnOutcome
    if (outcome === 'open') return running === false ? 'interrupted' : 'running'
    if (CARD_TURN_OUTCOMES.includes(outcome)) return outcome
    if (CARD_TURN_OUTCOMES.includes(reported)) return reported
    if (running === false) return 'inactive'
    return ['waiting', 'approval', 'plan'].includes(reported) ? reported : 'running'
  }

  /** 会话现在的名字；没有时用卡片题目。 */
  function linksTitleOf(entry, fallback) {
    return typeof entry?.displayTitle === 'string' && entry.displayTitle.trim() !== '' ? entry.displayTitle : fallback
  }

  /**
   * 「关联会话」清单的行，状态词用官方活动条目的七种状态。等待回答、审批、计划审阅是「需要处理」，时间列写简写；
   * 进行中交给官方计时；中断用官方取消图标，行尾写明中断。已归档和找不到的会话
   * 留一行，不跳转，时间列写原因（排序由官方面板做：文字时间排在已结束的最后）。
   * @param {{children: object[], byId: Record<string, object>, statuses: Map<string, object> | undefined, archivedIds: string[] | Set<string>}} input
   *   这个会话开出的记录、会话列表、官方的会话状态、已归档的会话。
   * @returns {Array<{id: string, text: string, status: string, time?: number | null, timeKey?: string, kind: 'live' | 'archived' | 'missing'}>} 行。
   */
  function linksItemsOf({ children, byId, statuses, archivedIds }) {
    const archived = archivedIds instanceof Set ? archivedIds : new Set(archivedIds ?? [])
    return (children ?? []).map((item) => {
      const entry = byId?.[item.childId]
      const base = { id: item.childId, text: linksTitleOf(entry, item.title) }
      if (archived.has(item.childId)) return { ...base, kind: 'archived', status: 'inactive', timeKey: 'links.archived' }
      if (entry === undefined) return { ...base, kind: 'missing', status: 'inactive', timeKey: 'links.missing' }
      const state = linksChildState(statuses?.get(item.childId), entry, item.state)
      const pending = LINKS_PENDING_KEYS[state]
      if (pending !== undefined) return { ...base, kind: 'live', status: 'attention', timeKey: pending }
      if (state === 'running') return { ...base, kind: 'live', status: 'running', time: undefined }
      if (state === 'interrupted') return { ...base, kind: 'live', status: 'canceled', timeKey: 'scard.state.interrupted' }
      const stopped = state === 'error' ? 'failed' : state === 'stopped' ? 'canceled' : state
      const time = Number.isFinite(entry.updatedAt) ? entry.updatedAt : Number.isFinite(item.reportedAt) ? item.reportedAt : null
      return { ...base, kind: 'live', status: stopped, time }
    })
  }

  /**
   * 子会话「环境」分栏里的「来自」行。
   * @param {{sessionId: string, parentOf: Map<string, object>, byId: Record<string, object>, archivedIds: string[] | Set<string>}} input
   * @returns {{parentId: string, title: string | undefined, kind: 'live' | 'archived' | 'missing'} | undefined} 来源会话；不是子会话时 undefined。
   */
  function linksFromOf({ sessionId, parentOf, byId, archivedIds }) {
    const item = parentOf?.get(sessionId)
    if (item === undefined) return undefined
    const archived = archivedIds instanceof Set ? archivedIds : new Set(archivedIds ?? [])
    const entry = byId?.[item.parentId]
    const title = entry === undefined ? undefined : linksTitleOf(entry, item.parentId)
    const kind = archived.has(item.parentId) ? 'archived' : entry === undefined ? 'missing' : 'live'
    return { parentId: item.parentId, title, kind }
  }

  /**
   * 侧边栏里要缩进的子会话：一行是子会话，往上数紧挨着的会话行，跳过同一来源的子会话，碰到的第一行是它的来源会话。
   * 中间隔着分组标题、「更多」行或别的会话就不缩进（按「最近更新」排序时子会话离开来源会话，只留行尾标记）。
   * @param {string[]} rowKeys 官方侧边栏各行的 data-row-key，按页面顺序。
   * @param {Map<string, {parentId: string}>} parentOf 子会话 → 记录。
   * @returns {Set<string>} 要缩进的子会话编号。
   */
  function linksIndented(rowKeys, parentOf) {
    const indented = new Set()
    const sessionAt = index => (typeof rowKeys[index] === 'string' && rowKeys[index].startsWith('session:') ? rowKeys[index].slice('session:'.length) : undefined)
    for (let index = 0; index < rowKeys.length; index += 1) {
      const id = sessionAt(index)
      const parentId = id === undefined ? undefined : parentOf.get(id)?.parentId
      if (parentId === undefined) continue
      for (let back = index - 1; back >= 0; back -= 1) {
        const above = sessionAt(back)
        if (above === parentId) { indented.add(id); break }
        if (above === undefined || parentOf.get(above)?.parentId !== parentId) break
      }
    }
    return indented
  }

  /**
   * 缩进的样式：给官方会话行（data-row-key="session:<编号>"）的第一个子元素加起始外边距，行的底色仍占满整行。
   * 官方改了行属性时选择器不再命中，侧边栏退回不缩进。
   * @param {Set<string>} ids 要缩进的子会话。
   * @returns {string} 样式文本；没有要缩进的时是空串。
   */
  function linksIndentCss(ids) {
    return [...ids].filter(id => LINKS_SESSION_ID.test(id))
      .map(id => `[data-row-key="session:${id}"]>:first-child{margin-inline-start:${LINKS_INDENT_PX}px}`)
      .join('\n')
  }

  /**
   * 会话列表里有没有没见过的会话（可能是刚开出的子会话，要重读父子记录）。
   * @param {Set<string>} seen 上次读父子记录时已有的会话。
   * @param {Record<string, unknown>} byId 现在的会话列表。
   * @returns {boolean} 有没见过的。
   */
  function linksUnseen(seen, byId) {
    for (const id of Object.keys(byId ?? {})) if (!seen.has(id)) return true
    return false
  }

  /**
   * 有没有子会话从进行中停下（宿主的回报状态会变，要重读父子记录）。
   * @param {Map<string, {running?: boolean}> | undefined} previous 上一次的官方会话状态。
   * @param {Map<string, {running?: boolean}> | undefined} next 这一次的。
   * @param {Set<string>} childIds 子会话。
   * @returns {boolean} 有子会话停下。
   */
  function linksStopped(previous, next, childIds) {
    if (previous === undefined || next === undefined) return false
    for (const id of childIds) {
      if (previous.get(id)?.running === true && next.get(id)?.running !== true) return true
    }
    return false
  }

  // ---- src/client/session-links.js ----
  /**
   * 关联会话（dsh-workbench/session-cards 行的网页部分）：从新会话卡片开出的会话叫子会话，
   * 开它的叫来源会话。官方 0.3.0 的会话面板、会话岛、会话菜单、归档和右侧栏都直接用，这里只补三处：
   * 1. 会话面板的活动分栏「关联会话」（官方 sessionPanelActivities）：列这个会话开出的会话和状态，单击行在主视图
   *    打开，行尾在右侧栏打开（官方 subagentchat 标签），右键是官方会话菜单。面板负责排序、折叠和会话岛。
   * 2. 子会话「环境」分栏里的「来自」行（官方 conversation.session.panel.environment.row），单击回到来源会话。
   * 3. 侧边栏：子会话行尾一个「关联」图标（官方 sidebar.session.row.trailing）；子会话紧跟来源会话时缩进 16。
   *    缩进越过官方接口：只靠官方会话行的 data-row-key，写法全在 linksIndentCss 和 linksMountIndent 里；
   *    找不到这个属性时不缩进，只留行尾标记。子会话的右键菜单加「打开来源会话」；「在右侧栏打开」由会话快捷键行给所有会话加。
   * 父子记录来自宿主 /api/dsh-workbench.session-cards.links（只读）。不轮询：页面打开、连接重置、会话列表里
   * 出现没见过的会话、子会话从进行中停下时重读；状态和名字取官方的会话列表、会话状态和工作区快照。
   * 宿主读不到或官方服务不在时，分栏和「来自」行不出现，侧边栏照官方原样。
   * 顶层名字都带 links / LINKS 前缀：客户端各模块拼进同一个作用域，不能和别的模块重名。
   */

  /** 本功能要的 DSH 服务（并进 main.js 的 INJECT，去重）。会话面板的服务另用 ctx.inject 等，不在这里。 */
  const SESSION_LINKS_INJECT = ['workspaces', 'contextMenus', 'uiWorkspace', 'sidebarRight']

  /** 本功能的中文界面文字；键以 `links.` 开头。 */
  const SESSION_LINKS_ZH = {
    'links.title': '关联会话',
    'links.from': '来自：{title}',
    'links.fromUnknown': '来自：找不到会话',
    'links.fromAria': '回到来源会话“{name}”',
    'links.openSource': '打开来源会话',
    'links.openInSidebarAria': '在右侧栏打开“{name}”',
    'links.childMark': '由其他会话创建',
    'links.compact.answer': '待回答',
    'links.compact.approval': '待审批',
    'links.compact.plan': '计划待审',
    'links.archived': '已归档',
    'links.missing': '找不到会话',
    'links.archivedHint': '已归档的会话取消归档后才能打开。',
    'links.missingHint': '会话记录已不存在。',
  }

  /** 本功能的英文界面文字，键和 SESSION_LINKS_ZH 一一对应。 */
  const SESSION_LINKS_EN = {
    'links.title': 'Linked sessions',
    'links.from': 'From: {title}',
    'links.fromUnknown': 'From: session not found',
    'links.fromAria': 'Back to the source session “{name}”',
    'links.openSource': 'Open source session',
    'links.openInSidebarAria': 'Open “{name}” in the right sidebar',
    'links.childMark': 'Started from another session',
    'links.compact.answer': 'Answer',
    'links.compact.approval': 'Approval',
    'links.compact.plan': 'Plan review',
    'links.archived': 'Archived',
    'links.missing': 'Session not found',
    'links.archivedHint': 'Unarchive the session to open it.',
    'links.missingHint': 'The session record no longer exists.',
  }

  /** 会话面板里的活动 id，也是活动图标和行尾控件插槽的 key。 */
  const LINKS_ACTIVITY_ID = 'dsh-workbench.linked-sessions'

  /** 活动在面板里的排序：官方变更请求 100、子智能体 200、共享任务 250，排在子智能体后面。 */
  const LINKS_ACTIVITY_ORDER = 205

  /** 官方右侧栏会话标签的地址前缀（dsh-client-ui-subagent 的 sessionChatAddress）。 */
  const LINKS_CHAT_ADDRESS = 'dsh-resource://subagentchat/session/'

  /** 子会话菜单项排在官方「复制 Session ID」（450）前面。 */
  const LINKS_MENU_ORDER = 320

  /** 宿主的父子记录接口。 */
  const LINKS_PATH = 'api/dsh-workbench.session-cards.links'

  /** 列表里出现没见过的会话后，再读一次父子记录前等多久（宿主在建好会话后才写记录）。 */
  const LINKS_UNSEEN_RETRY_MS = 1500

  /** 子会话停下后等宿主写回报的时间（宿主判断停下要 400 毫秒）。 */
  const LINKS_SETTLE_MS = 600


  /**
   * 父子记录的读取器：getSnapshot 是 { links, parentOf, childrenOf }，宿主读失败时留着上一次的；
   * 同一时间只发一个请求，期间又要求重读的，结束后再读一次。
   * @returns {{getSnapshot: Function, subscribe: Function, onReload: Function, load: () => void, dispose: () => void}} 读取器。
   */
  function linksCreateStore() {
    let snapshot = { links: [], ...linksIndex([]) }
    const listeners = new Set()
    const reloadListeners = new Set()
    let inFlight = false
    let again = false
    let alive = true
    const load = () => {
      if (!alive) return
      if (inFlight) { again = true; return }
      inFlight = true
      void (async () => {
        try {
          const response = await fetch(LINKS_PATH, { cache: 'no-store' })
          const links = linksParse(await response.json())
          if (!alive || links === undefined) return
          if (JSON.stringify(links) !== JSON.stringify(snapshot.links)) {
            snapshot = { links, ...linksIndex(links) }
            for (const listener of [...listeners]) listener()
          }
          // 父子关系没变时，先前没读到的投影仍有机会在本次重读时补齐。
          for (const listener of [...reloadListeners]) listener()
        } catch {
          // 宿主没开这一行、连接断开或回答不是 JSON：留着上一次的记录，分栏和缩进照旧（第一次就失败时都不出现）。
        } finally {
          inFlight = false
          if (again) { again = false; load() }
        }
      })()
    }
    return {
      getSnapshot: () => snapshot,
      subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      onReload: (listener) => { reloadListeners.add(listener); return () => { reloadListeners.delete(listener) } },
      load,
      dispose: () => { alive = false; listeners.clear(); reloadListeners.clear() },
    }
  }

  /**
   * 请父子记录重读一次（新会话卡片「新建会话」成功后调用）；这一行没挂时什么都不做。
   * @returns {void}
   */
  function linksRequestReload() {
    linksStore?.load()
  }

  /**
   * 旧版缓存缺少结束原因，宿主退出时的缓存也可能还停在轮次中。按需向官方控制器读一次
   * 确切投影，不打开会话、不恢复 Agent。卡片和面板共用控制器的加载状态和在途请求。
   */
  function linksReadOutcome(sessions, entry, allowRetry = true) {
    if (!entry || entry.running || entry.blank || entry.formatStatus === 'migration-required') return
    if (typeof sessions?.refreshProjections !== 'function') return
    const outcome = entry.projectionValues?.workbenchSessionCards?.turnOutcome
    if (outcome != null && outcome !== 'open') return
    const read = sessions.list.getSnapshot().projectionsBySession?.[entry.id]
    if (read && read.state !== 'idle' && !(allowRetry && read.state === 'error')) return
    void sessions.refreshProjections(entry.id).catch(() => {
      // 读取失败时保留能确定的回报或空闲状态。
    })
  }

  /** 投影失败也会发布列表快照，不能据此立刻再试。只在挂载或重读父子关系时重试。 */
  function linksWatchOutcomes(sessions, children) {
    if (typeof sessions?.refreshProjections !== 'function') return () => {}
    const read = allowRetry => {
      const { byId } = sessions.list.getSnapshot()
      for (const { childId } of children() ?? []) linksReadOutcome(sessions, byId?.[childId], allowRetry)
    }
    const offList = sessions.list.subscribe(() => read(false))
    const offReload = linksStore?.onReload(() => read(true))
    read(true)
    return () => { offList(); offReload?.() }
  }

  /** 入口上下文和父子记录读取器，applySessionLinks 时记下（插槽组件用）。 */
  let linksApp
  let linksStore

  /** 订阅一个快照。官方的快照对象靠 this 取值，方法要带着对象调用，不能拆下来单传。 */
  function linksUse(source) {
    const bound = useMemo(() => ({
      subscribe: listener => source.subscribe(listener),
      getSnapshot: () => source.getSnapshot(),
    }), [source])
    return useSyncExternalStore(bound.subscribe, bound.getSnapshot)
  }

  /**
   * 在右侧栏打开一个会话（官方 subagentchat 标签；已开着时官方聚焦那个标签）。作为当前窗格里的一个标签打开，
   * 不另分窗格：右侧栏常在 300 宽，再分一格两边都放不下对话。
   */
  function linksOpenAside(sessionId) {
    linksApp.ctx.sidebarRight.openResource(LINKS_CHAT_ADDRESS + encodeURIComponent(sessionId), { kind: 'subagentchat' })
  }

  /**
   * 「关联会话」行尾：在右侧栏打开。已归档、找不到的行不放。
   * @param {{itemId: string, dismissOverlay: () => void}} props 官方给的行 id 和关浮层。
   * @returns {unknown} React 节点。
   */
  function LinksRowActions({ itemId, dismissOverlay }) {
    const { ctx, t } = linksApp
    const entry = linksUse(ctx.sessions.list).byId?.[itemId]
    const archived = (linksUse(ctx.workspaces.list).archivedSessionIds ?? []).includes(itemId)
    if (entry === undefined || archived) return null
    return h('button', {
      type: 'button',
      'aria-label': t('links.openInSidebarAria', { name: entry.displayTitle || itemId }),
      onClick: () => { linksOpenAside(itemId); dismissOverlay() },
    }, h(ui.IconChevronRightOutlineRegular, { size: 14 }))
  }

  /**
   * 子会话「环境」分栏里的「来自」行：照官方行的结构（data-session-panel-row、data-row-part），单击回到来源会话。
   * 来源会话已归档或找不到时整行置灰、不能点，行尾写原因。不是子会话时不画。
   * @param {{sessionId: string, dismissOverlay: () => void}} props 官方给的会话和关浮层。
   * @returns {unknown} React 节点。
   */
  function LinksFromRow({ sessionId, dismissOverlay }) {
    const { ctx, t } = linksApp
    const { parentOf } = linksUse(linksStore)
    const byId = linksUse(ctx.sessions.list).byId
    const archivedIds = linksUse(ctx.workspaces.list).archivedSessionIds
    const from = linksFromOf({ sessionId, parentOf, byId, archivedIds })
    if (from === undefined) return null
    const live = from.kind === 'live'
    const label = from.title === undefined ? t('links.fromUnknown') : t('links.from', { title: from.title })
    const parts = [
      h('span', { key: 'icon', 'data-row-part': 'icon' }, h(ui.IconLinkOutlineRegular, { size: 16 })),
      h('span', { key: 'content', 'data-row-part': 'content' }, label),
    ]
    return h('div', { 'data-session-panel-row': '', 'data-dwb-links-from': from.kind },
      live
        ? h('button', {
          type: 'button', 'data-row-part': 'body', 'aria-label': t('links.fromAria', { name: from.title }),
          onClick: () => { ctx.uiWorkspace.openSession(from.parentId); dismissOverlay() },
        }, parts)
        : h('span', { 'data-row-part': 'body' }, parts),
      h('span', { 'data-row-part': 'trailing' }, live
        ? h('span', { className: 'dwb-links-goto', 'aria-hidden': true }, h(ui.IconRightUpOutlineRegular, { size: 14 }))
        : t(from.kind === 'archived' ? 'links.archived' : 'links.missing')))
  }

  /**
   * 侧边栏子会话的行尾标记。每次画完都请缩进重算一次（行挪了位置时官方会重画这一行）。
   * @param {{sessionId: string}} props 官方给的会话。
   * @returns {unknown} React 节点。
   */
  function LinksRowMark({ sessionId }) {
    const { t } = linksApp
    const { parentOf } = linksUse(linksStore)
    const child = parentOf.has(sessionId)
    useEffect(() => { linksScheduleIndent?.() })
    useEffect(() => () => { linksScheduleIndent?.() }, [])
    if (!child) return null
    return h('span', { className: 'dwb-links-mark', role: 'img', 'aria-label': t('links.childMark') },
      h(ui.IconLinkOutlineRegular, { size: 12 }))
  }

  /** 请缩进在下一帧重算；applySessionLinks 时设好。 */
  let linksScheduleIndent

  /**
   * 侧边栏缩进（越过官方接口的唯一一处）：读官方会话行的 data-row-key 顺序，算出紧跟来源会话的子会话，
   * 写进一个样式元素。在父子记录、会话列表、工作区快照变化和行尾标记画完时重算，一帧最多一次。
   * @param {object} ctx 客户端上下文。
   * @returns {() => void} 撤销函数：移走样式元素，侧边栏回到官方原样。
   */
  function linksMountIndent(ctx) {
    if (typeof document === 'undefined') return () => {}
    const style = document.createElement('style')
    style.dataset.plugin = 'dsh-workbench-session-links-indent'
    document.head.appendChild(style)
    let frame
    const recompute = () => {
      frame = undefined
      const keys = [...document.querySelectorAll('[data-row-key]')].map(element => element.getAttribute('data-row-key'))
      const css = linksIndentCss(linksIndented(keys, linksStore.getSnapshot().parentOf))
      if (style.textContent !== css) style.textContent = css
    }
    const schedule = () => { if (frame === undefined) frame = requestAnimationFrame(recompute) }
    linksScheduleIndent = schedule
    const offs = [linksStore.subscribe(schedule), ctx.sessions.list.subscribe(schedule), ctx.workspaces.list.subscribe(schedule)]
    schedule()
    return () => {
      for (const off of offs) off()
      if (frame !== undefined) cancelAnimationFrame(frame)
      linksScheduleIndent = undefined
      style.remove()
    }
  }

  /**
   * 「关联会话」活动：某个会话开出的会话，按官方活动条目给出。快照只在父子记录、会话列表、会话状态、
   * 工作区或语言变了时重算。
   * @param {object} ctx 客户端上下文。
   * @param {Function} t 词典。
   * @returns {object} 官方 SessionPanelActivity。
   */
  function linksActivity(ctx, t) {
    return {
      id: LINKS_ACTIVITY_ID,
      order: LINKS_ACTIVITY_ORDER,
      title: () => t('links.title'),
      observe: (sessionId) => {
        const sources = [linksStore, ctx.sessions.list, ctx.uiSession.sessionStatus, ctx.workspaces.list, ctx.locale]
        let inputs = []
        let cached = []
        // 行的跳转函数按会话固定，官方面板比较条目时按函数身份比。
        const openers = new Map()
        const openerOf = (id) => {
          if (!openers.has(id)) openers.set(id, () => { ctx.uiWorkspace.openSession(id) })
          return openers.get(id)
        }
        return {
          getSnapshot: () => {
            const next = sources.map(source => source.getSnapshot())
            if (next.every((value, index) => value === inputs[index])) return cached
            inputs = next
            const [links, list, statuses, workspaces] = next
            const rows = linksItemsOf({ children: links.childrenOf.get(sessionId), byId: list.byId, statuses, archivedIds: workspaces.archivedSessionIds })
            cached = rows.map(row => ({
              id: row.id,
              status: row.status,
              text: row.text,
              time: row.timeKey === undefined ? row.time : t(row.timeKey),
              ...(row.status === 'canceled' ? { details: { statusText: t(row.timeKey ?? 'scard.state.stopped') } } : {}),
              ...(row.status === 'failed' ? { details: { statusText: t('scard.state.error') } } : {}),
              ...(row.kind === 'live' ? { action: { kind: 'goto', onClick: openerOf(row.id) } } : {}),
              ...(row.kind === 'missing' ? {} : { contextMenu: { kind: 'session', value: { sessionId: row.id, displayTitle: row.text } } }),
              ...(row.kind === 'archived' ? { details: { description: [t('links.archivedHint')] } } : {}),
              ...(row.kind === 'missing' ? { details: { description: [t('links.missingHint')] } } : {}),
            }))
            return cached
          },
          subscribe: (listener) => {
            const offs = sources.map(source => source.subscribe(listener))
            // 即便卡片在尚未加载的历史轮次里，面板也要能显示子会话的实际结果。
            offs.push(linksWatchOutcomes(ctx.sessions, () => linksStore.getSnapshot().childrenOf.get(sessionId)))
            return () => { for (const off of offs) off() }
          },
        }
      },
    }
  }

  /**
   * 重读父子记录的时机（不轮询）：会话列表里出现没见过的会话；子会话从进行中停下（等宿主写完回报再读）。
   * @param {object} ctx 客户端上下文。
   * @returns {() => void} 撤销函数。
   */
  function linksMountReload(ctx) {
    let seen = new Set(Object.keys(ctx.sessions.list.getSnapshot().byId ?? {}))
    let statuses = ctx.uiSession.sessionStatus.getSnapshot()
    let timer
    let unseenTimer
    const offList = ctx.sessions.list.subscribe(() => {
      const byId = ctx.sessions.list.getSnapshot().byId ?? {}
      if (!linksUnseen(seen, byId)) return
      seen = new Set(Object.keys(byId))
      linksStore.load()
      // 会话控制器建好会话后宿主才写父子记录：列表先看到新会话时，过一会儿再读一次。
      clearTimeout(unseenTimer)
      unseenTimer = setTimeout(() => { linksStore?.load() }, LINKS_UNSEEN_RETRY_MS)
    })
    const offStatus = ctx.uiSession.sessionStatus.subscribe(() => {
      const next = ctx.uiSession.sessionStatus.getSnapshot()
      const stopped = linksStopped(statuses, next, new Set(linksStore.getSnapshot().parentOf.keys()))
      statuses = next
      if (!stopped) return
      clearTimeout(timer)
      timer = setTimeout(() => { linksStore.load() }, LINKS_SETTLE_MS)
    })
    const offReset = ctx.on('connection/reset', () => { linksStore.load() })
    return () => {
      offList()
      offStatus()
      offReset?.()
      clearTimeout(timer)
      clearTimeout(unseenTimer)
    }
  }

  /** 本模块的样式：侧边栏行尾标记、「来自」行。 */
  const SESSION_LINKS_CSS = `
  .dwb-links-mark{display:inline-flex;align-items:center;flex:none;margin-inline-start:6px;color:var(--dsw-alias-label-tertiary)}
  [data-dwb-links-from] [data-row-part=content]{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  [data-dwb-links-from] [data-row-part=icon]{color:var(--dsw-alias-label-tertiary)}
  [data-dwb-links-from=archived],[data-dwb-links-from=missing]{color:var(--dsw-alias-label-tertiary)}
  [data-dwb-links-from] [data-row-part=trailing]{flex:none;font-size:12px;color:var(--dsw-alias-label-tertiary)}
  .dwb-links-goto{display:inline-flex;color:var(--dsw-alias-label-tertiary)}
  `

  /**
   * 挂关联会话的三处界面（新会话卡片这一行开着时调用）。
   * @param {{ctx: object, t: Function, store: {has: (id: string) => boolean}}} app 入口上下文。
   * @returns {() => void} 撤销函数。
   */
  function applySessionLinks(app) {
    const { ctx, t } = app
    linksApp = app
    linksStore = linksCreateStore()
    const disposers = [mountModuleStyle('dsh-workbench-session-links', SESSION_LINKS_CSS)]
    const keep = (dispose) => { disposers.push(dispose) }
    // 会话面板的服务可能不在（官方改版或关掉了会话面板）：那时不注册，分栏不出现，其余照常。
    const fiber = ctx.inject(['sessionPanelActivities'], (inner) => {
      inner.effect(() => inner.sessionPanelActivities.register(linksActivity(ctx, t)), '@miint-sunny/dsh-workbench/session-links: activity')
    })
    keep(() => { fiber.dispose() })
    keep(ctx.slots.inject('conversation.session.panel.activity.icon', () => ctx.slots.register(
      { name: 'conversation.session.panel.activity.icon', key: LINKS_ACTIVITY_ID },
      () => h(ui.IconNewChatOutlineRegular, { size: 16 }))))
    keep(ctx.slots.inject('conversation.session.panel.activity.item.actions', () => ctx.slots.register(
      { name: 'conversation.session.panel.activity.item.actions', key: LINKS_ACTIVITY_ID },
      LinksRowActions)))
    keep(ctx.slots.inject('conversation.session.panel.environment.row', () => ctx.slots.register(
      { name: 'conversation.session.panel.environment.row', id: 'dsh-workbench-session-from', order: 10 },
      LinksFromRow)))
    keep(ctx.slots.inject('sidebar.session.row.trailing', () => ctx.slots.register(
      { name: 'sidebar.session.row.trailing', id: 'dsh-workbench-session-links', order: 50 },
      LinksRowMark)))
    keep(ctx.slots.inject('contextMenu.icon', function* () {
      yield ctx.slots.register({ name: 'contextMenu.icon', key: 'dsh-workbench.links.source' }, (props) => h(ui.IconRightUpOutlineRegular, props))
    }))
    keep(ctx.effect(() => ctx.contextMenus.register({
      id: 'dsh-workbench.session-links',
      target: 'session',
      order: LINKS_MENU_ORDER,
      observe: () => [linksStore, ctx.sessions.list, ctx.workspaces.list, ctx.locale],
      resolve: ({ sessionId }) => {
        const link = linksStore.getSnapshot().parentOf.get(sessionId)
        if (link === undefined) return []
        const byId = ctx.sessions.list.getSnapshot().byId ?? {}
        const archived = ctx.workspaces.list.getSnapshot().archivedSessionIds ?? []
        const current = mainViewSessionId(byId)
        const items = []
        // 已经在来源会话里时不列「打开来源会话」（会话面板「关联会话」行的右键就是这种情况）。
        if (current !== link.parentId) {
          items.push({
            id: 'open-source', label: t('links.openSource'), icon: { key: 'dsh-workbench.links.source' },
            ...(byId[link.parentId] === undefined || archived.includes(link.parentId) ? { disabled: true } : {}),
            run: () => { ctx.uiWorkspace.openSession(link.parentId) },
          })
        }
        return items
      },
    }), '@miint-sunny/dsh-workbench/session-links: menu'))
    keep(linksMountIndent(ctx))
    keep(linksMountReload(ctx))
    linksStore.load()
    return () => {
      for (const dispose of disposers.splice(0).reverse()) dispose()
      linksStore.dispose()
      linksStore = undefined
      linksApp = undefined
    }
  }

  // ---- src/client/session-ask.js ----
  /**
   * 新会话询问卡：模型调 propose_session 并填
   * ask: true 时，宿主在这一轮末尾出一张待处理的卡片 A（投影 workbenchSessionCards 里 kind 是 ask），
   * 这一轮照常结束，输入框一直能用。卡片本身和卡片 B 是同一个组件（session-cards.js 的 SessionCard）；这里是
   * 只有卡片 A 才有的：「不再询问」菜单、Esc、工具行的状态，以及插件页那一行的设置。
   *
   * 菜单里是「总是新建会话」「总是在当前会话处理」和「设置」（打开插件页里装着本功能的包）；「总是……」带上 remember。
   *
   * Esc 只认最新一轮的待处理卡片 A：焦点在页面上（不在输入框和别的可编辑区域里）、没有弹窗菜单弹层、会话没在
   * 运行、没有待处理的交互。DSH 在会话运行时连按两下 Esc 停止这一轮（rc.3 dsh-client-ui-conversation 的
   * stop-shortcut.ts），焦点多半在输入框里；输入框里的 Esc 不算，这一轮刚好停下时，停止的那一下就不会替用户选
   * 「在当前会话处理」。按钮上的 Esc 也只在焦点在页面上时标出。Esc 挂在冒泡阶段，轮次预览、查找条这些上层收起了
   * 东西（defaultPrevented）的那一下不算。
   *
   * 处理后显示已开始或用户在卡上选择的结果。按设置留在当前会话及旧版自填回复不出卡。
   * 插件页那一行的设置（plugins.row.config）读写宿主的 /api/dsh-workbench.session-cards.prefs。
   */

  /** 设置的路由。 */
  const ASK_PREFS_PATH = 'api/dsh-workbench.session-cards.prefs'
  /** 新建会话带不过去时宿主给的原因（scard 的 notStartedReasons 同名）。 */
  const ASK_REASONS = ['options', 'workspace', 'permission']

  /**
   * 这张卡要不要挂在这一轮末尾：卡片 B 都挂；卡片 A 里，按设置处理的，以及上一版在通用界面里回答的
   * （没有人在卡片上选），在当前会话处理以后不出卡。纯函数。
   * @param {{kind?: string, state: string, ask?: {auto?: string, custom?: string}}} card 投影里的卡。
   * @returns {boolean} 挂不挂。
   */
  function askCardShown(card) {
    if (card.kind !== 'ask' || card.state !== 'here') return true
    return card.ask?.auto === undefined && card.ask?.custom === undefined
  }

  /**
   * 这次按键是不是卡片 A 的 Esc：带修饰键、按住不放的重复、输入法组字都不算。纯函数。
   * @param {{key?: string, metaKey?: boolean, ctrlKey?: boolean, altKey?: boolean, shiftKey?: boolean, repeat?: boolean, isComposing?: boolean} | undefined} event 键盘事件。
   * @returns {boolean} 是不是。
   */
  function askEscOf(event) {
    if (event?.key !== 'Escape' || dismissedPreviewEvents.has(event)) return false
    return !(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.repeat || event.isComposing)
  }

  /**
   * Esc 这一下要不要回答卡片 A（在当前会话处理）。规矩同 next-step.js 的 shouldRunNextStep，只是焦点只认页面：
   * 空的输入框也不算（见文件开头）。纯函数。
   * @param {{focus: string, modal: string | null | undefined, overlay?: boolean, running?: boolean, pending?: boolean}} input
   *   焦点（focusKindOf 的结果）、最上面一层弹窗、有没有开着的菜单／候选列表／弹层、会话在不在运行、有没有待处理的交互。
   * @returns {boolean} 要不要。
   */
  function askEscAnswers({ focus, modal, overlay = false, running = false, pending = false }) {
    if (overlay || running || pending) return false
    // DSH 把焦点在侧边栏也记成 modal 'sidebar'，那不是弹窗。
    if (modal !== null && modal !== undefined && modal !== 'sidebar') return false
    return focus === 'page'
  }

  /**
   * 焦点在不在页面上（focusKindOf 是 page）：按钮上的 Esc 只在这时标出。随 focusin、focusout 更新。
   * @param {boolean} enabled 这张卡接不接 Esc；不接时不装监听，返回 false。
   * @returns {boolean} 在页面上。
   */
  function usePageFocus(enabled) {
    // 网页测试的环境里可能没有 document，按焦点在页面上算。
    const read = () => focusKindOf(typeof document === 'undefined' ? null : document.activeElement, () => false) === 'page'
    const [page, setPage] = useState(() => enabled && read())
    useEffect(() => {
      if (!enabled) return undefined
      const update = () => { setPage(read()) }
      update()
      window.addEventListener('focusin', update)
      window.addEventListener('focusout', update)
      return () => {
        window.removeEventListener('focusin', update)
        window.removeEventListener('focusout', update)
      }
    }, [enabled])
    return enabled && page
  }

  /**
   * 工具行上写什么：还在问（运行中，或者卡片待处理）；开了会话；用户在卡片上选了在当前会话处理；按设置
   * 在当前会话处理；上一版里没有人选（没有界面能回答，或者用户在通用界面里自己打字回复）。纯函数。
   * @param {unknown} meta 工具结果的 meta（{ ok, card }）；还没有结果时 undefined。
   * @returns {'asking' | 'new' | 'here' | 'hereSetting' | 'hereOther'} 工具行的状态。
   */
  function askRowStateOf(meta) {
    const ask = meta?.ok === true ? meta.card?.ask : undefined
    if (ask?.choice === 'new' && typeof meta.card.started?.childId === 'string') return 'new'
    if (ask?.choice !== 'here') return 'asking'
    if (ask.auto === 'setting') return 'hereSetting'
    return ask.auto === undefined && ask.custom === undefined ? 'here' : 'hereOther'
  }

  /**
   * 各会话最新一轮的待处理卡片 A：sessionId → 选择函数，按挂上的先后排。同一会话可能同时开着几张（复制
   * 出来的侧栏标签），是同一张卡；Esc 交给最后挂上、还在的那张，关掉其中一张不影响别的。
   */
  const askCards = new Map()

  /** Esc 在这台设备上的写法（DSH 的 describeBinding）；拿不到就写 Esc。 */
  function escKeys(shortcuts) {
    try {
      const keys = shortcuts?.describeBinding?.({ code: 'Escape', modifiers: [] })?.keys
      if (Array.isArray(keys) && keys.length > 0) return keys
    } catch {
      // 拿不到就用下面的默认写法。
    }
    return ['Esc']
  }

  /**
   * 插件页只列 profile 直接装的包：装合集时四个台是它的依赖，不单独列出。先取启用着的，本包在前；
   * 读不到列表时按单装处理。
   */
  async function settingsPackage(app) {
    const [own] = ROW_PACKAGES
    try {
      const result = await app.ctx.get?.('remote.pluginManager')?.listBundles({ names: ROW_PACKAGES })
      if (!result?.ok) return own
      const installed = ROW_PACKAGES.map(name => result.value.find(bundle => bundle.name === name && bundle.installed)).filter(Boolean)
      return (installed.find(bundle => bundle.enabled) ?? installed[0])?.name ?? own
    } catch {
      // 插件管理的接口不可用（例如没有权限）时，和读到空列表一样处理。
      return own
    }
  }

  /** 打开插件页里装着本功能的包（「设置」）。打不开返回 false。 */
  async function openWorkbenchSettings(app) {
    const navigation = app.ctx.get?.('pluginNavigation')
    if (typeof navigation?.openBundle !== 'function') return false
    navigation.openBundle(await settingsPackage(app))
    return true
  }

  /**
   * 最新一轮的待处理卡片 A 接 Esc（installAskKeys）。
   * @param {string | undefined} sessionId 会话。
   * @param {boolean} offered 这张卡接不接。
   * @param {() => void} run 选「在当前会话处理」；每次都用最新的一份。
   */
  function useAskEsc(sessionId, offered, run) {
    const latest = useRef(run)
    latest.current = run
    useEffect(() => {
      if (!offered || sessionId === undefined) return undefined
      const answer = () => { latest.current() }
      askCards.set(sessionId, [...askCards.get(sessionId) ?? [], answer])
      return () => {
        const rest = (askCards.get(sessionId) ?? []).filter(item => item !== answer)
        if (rest.length === 0) askCards.delete(sessionId)
        else askCards.set(sessionId, rest)
      }
    }, [sessionId, offered])
  }

  /** 卡片 A 右上角的「不再询问」菜单；选了哪一项交给 onPick。 */
  function AskMenu({ app, disabled, startDisabled, onPick }) {
    const t = app.t
    const [menuOpen, setMenuOpen] = useState(false)
    const open = menuOpen && !disabled
    return h(ui.Menu, {
      open,
      onClose: () => setMenuOpen(false),
      items: [
        { id: 'always-new', label: t('ask.alwaysNew'), disabled: startDisabled },
        { id: 'always-here', label: t('ask.alwaysHere') },
        { id: 'settings', label: t('ask.settings'), separatorBefore: true },
      ],
      onSelect: (id) => { setMenuOpen(false); onPick(id) },
      align: 'start',
      portal: true,
      autoFocus: true,
      anchor: h('button', {
        type: 'button',
        className: 'dwb-ask-select',
        'aria-haspopup': 'menu',
        'aria-expanded': open,
        disabled,
        onClick: () => setMenuOpen(current => !current),
      },
      h('span', null, t('ask.dontAsk')),
      open ? h(ui.IconChevronUpOutlineRegular, { size: 14 }) : h(ui.IconChevronDownOutlineRegular, { size: 14 })),
    })
  }

  /** 装上 Esc 的监听（冒泡阶段，见文件开头）；返回撤销函数。 */
  function installAskKeys(app) {
    const { ctx } = app
    const onKeyDown = (event) => {
      if (!askEscOf(event) || event.defaultPrevented) return
      const element = keyTargetOf(event)
      const sessionId = element?.closest?.('[data-conversation-session]')?.getAttribute('data-conversation-session') ?? mainViewSession(ctx)
      const run = sessionId === undefined ? undefined : askCards.get(sessionId)?.at(-1)
      if (run === undefined) return
      const binding = ctx.sessions?.binding?.(sessionId)
      const focus = focusKindOf(element, () => {
        try {
          return composerIsEmpty(ctx.conversation?.input?.for(binding.ctx)?.state?.getSnapshot())
        } catch {
          return false
        }
      })
      const running = binding?.session?.getSnapshot?.()?.running === true
      if (!askEscAnswers({ focus, modal: topModal(), overlay: overlayOpen(), running, pending: pendingInteractionOf(ctx, sessionId) })) return
      event.preventDefault()
      event.stopPropagation()
      run()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }

  /** 读设置；读不到时抛错。 */
  async function loadAskPrefs() {
    const response = await fetch(ASK_PREFS_PATH, { credentials: 'same-origin', cache: 'no-store' })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return ownSessionPrefsOf(await response.json())
  }

  /** 存设置；存不进时抛错。 */
  async function saveAskPrefs(ownSession) {
    const response = await fetch(ASK_PREFS_PATH, {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ownSession }),
    })
    const body = await response.json().catch(() => undefined)
    if (!response.ok || body?.ok !== true) throw new Error(body?.message ?? `HTTP ${response.status}`)
    return ownSessionPrefsOf(body.config)
  }

  /** 插件页里这一行的设置：「模型提议另开会话时」，选了就存。 */
  function AskPrefsPage({ app }) {
    const t = app.t
    const [prefs, setPrefs] = useState(undefined)
    const [failure, setFailure] = useState(undefined)
    const [saving, setSaving] = useState(false)
    useEffect(() => {
      let live = true
      loadAskPrefs().then((value) => { if (live) setPrefs(value) }, () => { if (live) setFailure(t('ask.setting.loadFailed')) })
      return () => { live = false }
    }, [])
    if (prefs === undefined) return failure === undefined ? null : h('p', { className: 'dwb-wrapup-note', 'data-tone': 'error', role: 'alert' }, failure)
    const change = async (next) => {
      if (next === prefs.ownSession) return
      setSaving(true)
      setFailure(undefined)
      try {
        setPrefs(await saveAskPrefs(next))
      } catch {
        setFailure(t('ask.setting.saveFailed'))
      } finally {
        setSaving(false)
      }
    }
    return h('div', { className: 'dwb-ask-prefs' },
      h(WorkbenchSelect, {
        label: t('ask.setting.label'),
        value: prefs.ownSession,
        disabled: saving,
        options: OWN_SESSION_MODES.map(mode => ({ id: mode, label: t(`ask.setting.${mode}`) })),
        onChange: (next) => { void change(next) },
      }),
      failure === undefined ? null : h('p', { className: 'dwb-wrapup-note', 'data-tone': 'error', role: 'alert' }, failure))
  }

  /** 插件页这一行：收起时一句说明，展开时是设置。 */
  function AskPrefsEntry(props) {
    const { app, view } = props
    return view === 'summary' ? app.t('ask.setting.summary') : h(AskPrefsPage, { app })
  }

  /**
   * 卡片 A 的样式：卡片的外壳和按钮都在 choice.js 和 session-cards.js；这里只有「不再询问」的下拉
   * 按钮和插件页那一行的设置。
   */
  const SESSION_ASK_CSS = `
  .dwb-ask-select{display:inline-flex;flex:none;align-items:center;gap:6px;height:28px;padding:0 8px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;cursor:pointer}
  .dwb-ask-select>svg{display:block;flex:none}
  .dwb-ask-select:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-ask-select:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
  .dwb-ask-prefs{display:grid;gap:8px;min-width:0}
  `

  /**
   * 挂卡片 A：样式、Esc、插件页那一行的设置；返回撤销函数（session-cards 行关掉时调）。卡片本身由
   * SessionCards 挂在这一轮末尾。
   * @param {object} app 入口准备的上下文。
   * @returns {() => void} 撤销函数。
   */
  function applySessionAsk(app) {
    const { ctx } = app
    const disposers = [
      mountModuleStyle('dsh-workbench-session-ask', SESSION_ASK_CSS),
      mountChoiceStyle(),
      installAskKeys(app),
      ...registerRowConfig(ctx, 'session-cards', (props) => h(AskPrefsEntry, { app, ...props })),
    ]
    return () => {
      askCards.clear()
      for (const dispose of disposers.reverse()) dispose()
    }
  }

  // ---- src/client/session-cards.js ----
  /**
   * 新会话卡片（dsh-workbench/session-cards 的网页部分），样子和 DSH 文件卡相同：
   * 模型调 propose_session 后，这一轮末尾（conversation.chat.turnTail，收尾卡之前）出一张卡片。卡片 B 是提议；
   * 卡片 A（ask: true）问要不要另开会话。两种用同一个组件，只有这几处不同：
   * - 卡片 A 右上角是「不再询问」菜单，卡片 B 是「关闭」；卡片 A 还认 Esc（session-ask.js）。
   * - 卡片 A 没改过选项时，新会话原样沿用当前会话的设置，由宿主核对；改过就和卡片 B 一样按选的开。
   *
   * 待回答时顶上是题目和说明（超过三行收起），下面一排按钮：「新建会话」（推荐，标 ⌘↵，规则见
   * next-step.js）、「选项」、「在当前会话处理」；再下面是选项摘要，点「选项」展开工作区、工作树、Agent 预设、
   * 模型、推理等级、权限。选项默认值和宿主用同一个函数算（lib/session-cards-state.js 的 cardDefaults）：
   * 卡片 B 里模型定的照它的，没定模型时第一次用当前会话的、以后用上一次选的（它已不在模型目录里时用当前
   * 会话的），其余和当前会话一样（当前会话的权限、预设、工作区不在可选里时换成可选的一项）；卡片 A 都用
   * 当前会话的。要用完全权限而当前会话不是时，点「新建会话」或按 ⌘↵ 先照官方弹出确认，同一张卡确认过一次
   * 就不再问。
   *
   * 一轮有几项提议时只露出一项，其余收在「另有 N 项新会话提议」后面。
   *
   * 处理以后只留选中的那一行和勾，其余收在「其余 N 项」后面，关闭的写「N 个选项，没有选」。开始以后说明换成
   * 状态（进行中、等待回答……，取 DSH 的会话状态和子会话最近一轮的结果）和用到的选项，下面有最后一句，右上角
   * 换成「查看会话」。卡片和决定都在投影 workbenchSessionCards 里，动作走宿主的
   * /api/dsh-workbench.session-cards.act。
   */

  const SESSION_CARDS_INJECT = ['uiWorkspace', 'uiSession', 'remote.agentPresets']

  const SESSION_CARDS_ZH = {
    'scard.head': '新会话',
    'scard.close': '关闭',
    'scard.open': '查看会话',
    'scard.rest': '另有 {n} 项新会话提议',
    'scard.here': '在当前会话处理',
    'scard.options': '选项',
    'scard.workspace': '工作区',
    'scard.worktree': '工作树',
    'scard.worktree.none': '不使用工作树',
    'scard.worktree.new': '新建工作树',
    'scard.preset': 'Agent 预设',
    'scard.model': '模型',
    'scard.effort': '推理等级',
    'scard.effort.clear': '不指定推理等级',
    'scard.permission.clear': '不指定权限',
    'scard.permission': '权限',
    'scard.permission.read-only': '仅可查看',
    'scard.permission.workspace-write': '工作区内修改',
    'scard.permission.danger-full-access': '完全权限',
    'scard.loading': '正在加载选项…',
    'scard.loadFailed': '未能加载选项：{reason}',
    'scard.state.running': '进行中',
    'scard.state.waiting': '等待回答',
    'scard.state.approval': '等待审批',
    'scard.state.plan': '计划待审',
    'scard.state.done': '已完成',
    'scard.state.error': '运行出错',
    'scard.state.stopped': '已停止',
    'scard.state.interrupted': '已中断',
    'scard.state.inactive': '未运行',
    'scard.lastLine': '最后一句：{text}',
    'scard.hereMessage': '在当前会话处理：{title}',
    'scard.defaultWorkspace': '默认工作区',
    'scard.presetName.standard': '标准模式',
    'scard.presetName.ptc': 'PTC 模式',
    'scard.presetName.minimal': '极简模式',
    'scard.presetName.cordis': '创造模式',
    'scard.dismissedNote': '已关闭，未新建会话。',
    'scard.withdrawnNote': '已撤回，未新建会话。',
    'scard.reportDelayed': '回报尚未送达。请打开新会话查看进度。',
    'scard.expiredNote': '已过期，未新建会话。',
    'scard.failed': '操作未完成：{reason}',
    'scard.error.invalid-options': '选项“{field}”已不可用，请重新选择。',
    'scard.error.card-decided': '此卡片已处理。',
    'scard.error.target-changed': '当前会话的设置已更改。请核对选项后再新建会话。',
    'scard.error.busy': '这张卡片正在处理中。',
    'scard.error.card-not-found': '找不到这张卡片，请刷新后重试。',
    'scard.error.session-unavailable': '当前会话不可用。',
    'scard.error.send-failed': '消息未发送，请重试。',
    'scard.error.start-failed': '无法新建会话，请重试。',
    'scard.error.record-pending': '已处理，未能写入会话记录。再次选择同一操作可补写记录，不会重复处理。',
    'scard.error.worktreeLeft': '新建会话失败；新建的工作树未能删除，仍在 {path}。',
    'scard.error.unknown': '和 DSH 的连接出错',
    'scard.error.other': '请刷新后重试。',
    'scard.field.workspace': '工作区',
    'scard.field.worktree': '工作树',
    'scard.field.preset': 'Agent 预设',
    'scard.field.model': '模型',
    'scard.field.effort': '推理等级',
    'scard.field.permission': '权限',
    'scard.confirm.title': '确认启用完全权限？',
    'scard.confirm.description': '启用完全权限后，新会话将减少确认步骤，并且可以直接执行更多操作，包括敏感操作、文件修改或外部命令。仅建议在你信任后续任务时使用。',
    'scard.confirm.acknowledge': '我已了解风险，并愿意继续',
    'scard.confirm.cancel': '取消',
    'scard.confirm.enable': '启用完全权限',
    'scard.toolRow': '提议新会话',
    'ask.question': '是否在新会话中处理此任务？',
    'ask.new': '新建会话',
    'ask.dontAsk': '不再询问',
    'ask.alwaysNew': '始终新建会话',
    'ask.alwaysHere': '始终在当前会话处理',
    'ask.settings': '设置',
    'ask.notSaved': '“始终……”未保存，以后仍按原来的设置处理。',
    'ask.error.notInheritable': '未新建会话：新会话不能完全沿用当前会话的设置（{reason}）。可以在“选项”里更改。',
    'ask.reason.options': '有选项已不可用',
    'ask.reason.workspace': '工作区不一致',
    'ask.reason.permission': '权限不能原样沿用',
    'ask.settingsUnavailable': '无法打开插件页。请在“插件”页的“已安装插件”中打开本插件，修改“新会话提议”这一行。',
    'ask.row.asking': '询问是否另开会话',
    'ask.row.new': '已新建会话',
    'ask.row.here': '已选择在当前会话处理',
    'ask.row.hereSetting': '按设置在当前会话处理',
    'ask.row.hereOther': '在当前会话处理',
    'ask.setting.label': '模型提议另开会话时',
    'ask.setting.ask': '询问',
    'ask.setting.always-new': '始终新建会话',
    'ask.setting.always-here': '始终在当前会话处理',
    'ask.setting.summary': '模型提议另开会话时的处理方式：询问、始终新建会话或始终在当前会话处理。',
    'ask.setting.loadFailed': '未能读取设置。',
    'ask.setting.saveFailed': '设置未保存，请重试',
  }

  const SESSION_CARDS_EN = {
    'scard.head': 'New session',
    'scard.close': 'Close',
    'scard.open': 'Open session',
    'scard.rest': 'More proposed sessions: {n}',
    'scard.here': 'Handle in this session',
    'scard.options': 'Options',
    'scard.workspace': 'Workspace',
    'scard.worktree': 'Worktree',
    'scard.worktree.none': 'No worktree',
    'scard.worktree.new': 'New worktree',
    'scard.preset': 'Agent preset',
    'scard.model': 'Model',
    'scard.effort': 'Effort',
    'scard.effort.clear': 'Clear effort selection',
    'scard.permission.clear': 'Clear permission selection',
    'scard.permission': 'Permission',
    'scard.permission.read-only': 'Read Only',
    'scard.permission.workspace-write': 'Workspace Write',
    'scard.permission.danger-full-access': 'Full access',
    'scard.loading': 'Loading options…',
    'scard.loadFailed': 'Could not load options: {reason}',
    'scard.state.running': 'In progress',
    'scard.state.waiting': 'Waiting for answer',
    'scard.state.approval': 'Waiting for approval',
    'scard.state.plan': 'Plan review',
    'scard.state.done': 'Completed',
    'scard.state.error': 'Error',
    'scard.state.stopped': 'Stopped',
    'scard.state.interrupted': 'Interrupted',
    'scard.state.inactive': 'Inactive',
    'scard.lastLine': 'Last sentence: {text}',
    'scard.hereMessage': 'Handle it in this session: {title}',
    'scard.defaultWorkspace': 'Default workspace',
    'scard.presetName.standard': 'Standard mode',
    'scard.presetName.ptc': 'PTC mode',
    'scard.presetName.minimal': 'Minimal mode',
    'scard.presetName.cordis': 'Creator mode',
    'scard.dismissedNote': 'Closed; no session was started.',
    'scard.withdrawnNote': 'Withdrawn; no session was started.',
    'scard.reportDelayed': 'The report hasn’t arrived yet. Open the new session to check its progress.',
    'scard.expiredNote': 'Expired; no session was started.',
    'scard.failed': 'Not done: {reason}',
    'scard.error.invalid-options': 'The option "{field}" is no longer available. Choose again.',
    'scard.error.card-decided': 'This card has already been handled.',
    'scard.error.target-changed': 'The current session settings changed. Review the options before starting a new session.',
    'scard.error.busy': 'This card is being handled.',
    'scard.error.card-not-found': 'This card was not found. Refresh and try again.',
    'scard.error.session-unavailable': 'This session is unavailable.',
    'scard.error.send-failed': 'The message was not sent. Try again.',
    'scard.error.start-failed': 'Could not create a new session. Try again.',
    'scard.error.record-pending': 'It was handled, but the session record was not updated. Choose the same action again to record it; it will not run twice.',
    'scard.error.worktreeLeft': 'New session failed; the new worktree could not be removed and is still at {path}.',
    'scard.error.unknown': 'the connection to DSH failed',
    'scard.error.other': 'Refresh and try again.',
    'scard.field.workspace': 'Workspace',
    'scard.field.worktree': 'Worktree',
    'scard.field.preset': 'Agent preset',
    'scard.field.model': 'Model',
    'scard.field.effort': 'Effort',
    'scard.field.permission': 'Permission',
    'scard.confirm.title': 'Enable Full access?',
    'scard.confirm.description': 'Full access lets new sessions reduce confirmation steps and perform more actions directly, including sensitive operations, file changes, or external commands. Only use it when you trust subsequent tasks.',
    'scard.confirm.acknowledge': 'I understand the risks and want to continue',
    'scard.confirm.cancel': 'Cancel',
    'scard.confirm.enable': 'Enable Full access',
    'scard.toolRow': 'Propose a new session',
    'ask.question': 'Start this in its own session?',
    'ask.new': 'New session',
    'ask.dontAsk': "Don't ask again",
    'ask.alwaysNew': 'Always create a new session',
    'ask.alwaysHere': 'Always handle in this session',
    'ask.settings': 'Settings',
    'ask.notSaved': 'The "always" choice was not saved; later proposals follow your previous setting.',
    'ask.error.notInheritable': 'Not started: the new session cannot reuse this session\'s settings as they are ({reason}). Change them in Options.',
    'ask.reason.options': 'an option is no longer available',
    'ask.reason.workspace': 'the workspace does not match',
    'ask.reason.permission': 'the permission cannot be reused as it is',
    'ask.settingsUnavailable': 'Could not open the plugin page. In Plugins, open this plugin under Installed plugins and change the New session proposals row.',
    'ask.row.asking': 'Asking about a new session',
    'ask.row.new': 'Started a new session',
    'ask.row.here': 'Chose to handle it in this session',
    'ask.row.hereSetting': 'Handled in this session by your setting',
    'ask.row.hereOther': 'Handled in this session',
    'ask.setting.label': 'When the model offers a new session',
    'ask.setting.ask': 'Ask',
    'ask.setting.always-new': 'Always create a new session',
    'ask.setting.always-here': 'Always handle in this session',
    'ask.setting.summary': 'When the model offers a new session: ask, always create one, or always handle it in this session.',
    'ask.setting.loadFailed': 'Could not load the setting.',
    'ask.setting.saveFailed': 'The setting was not saved. Try again.',
  }

  /** DSH 内置的几个 Agent 预设（界面按 id 取名字）。 */
  const BUILTIN_PRESETS = ['standard', 'ptc', 'minimal', 'cordis']

  /** 完全权限的取值（官方选它时要确认）。 */
  const FULL_ACCESS = 'danger-full-access'

  /**
   * 点「新建会话」（或按 ⌘↵）前要不要先确认完全权限：要用的是完全权限，而当前会话不是。纯函数。
   * @param {string | undefined} permission 卡片要用的权限。
   * @param {string | undefined} currentPermission 当前会话的权限（custom、取不到时是 undefined）。
   * @returns {boolean} 要先确认。
   */
  function needsFullAccessConfirm(permission, currentPermission) {
    return permission === FULL_ACCESS && currentPermission !== FULL_ACCESS
  }

  /**
   * 卡片的回报来自父会话日志。子会话自己的结果可用时，按清单同一规则显示。
   * @param {{running?: boolean, pendingInteraction?: {kind?: string}} | undefined} status 新会话在 DSH 里的状态。
   * @param {{state: string} | undefined} report 宿主最近一次回报。
   * @param {object | undefined} entry 子会话的列表条目。
   * @returns {string} 状态。
   */
  function startedStateOf(status, report, entry) {
    return linksChildState(status, entry, report?.state)
  }

  /** 状态对应的 DSH 状态点。 */
  function dotOf(state) {
    if (state === 'running') return 'ongoing'
    if (state === 'done') return 'done'
    if (state === 'error') return 'error'
    if (state === 'stopped' || state === 'inactive') return 'idle'
    return 'warning'
  }

  /**
   * 卡片上一行的选项摘要：工作区 · 预设 · 模型 · 推理等级 X · 权限。纯函数。
   * @param {object} options 选项（cardDefaults 的形状）。
   * @param {object} names 各项的显示名查找函数。
   * @returns {string} 摘要。
   */
  function cardSummaryOf(options, names) {
    if (options === undefined) return ''
    return [
      names.workspace(options.workspaceId),
      options.worktree ? names.worktree() : undefined,
      names.preset(options.agentPreset),
      options.model === undefined ? undefined : names.model(options.model),
      options.reasoningEffort === undefined ? undefined : names.effort(options.model, options.reasoningEffort),
      options.permission === undefined ? undefined : names.permission(options.permission),
    ].filter(part => typeof part === 'string' && part !== '').join(' · ')
  }

  /** 各会话的选项资料（宿主的 context 路由）和预设名：sessionId → { at, promise }。 */
  const cardContexts = new Map()
  /** 资料多久重读一次。 */
  const CARD_CONTEXT_TTL = 15_000

  /** 读这个会话的选项资料（当前会话的选项、上一次选的模型、能选的）。宿主答错误时抛出的错误带宿主的 error.code。 */
  function loadCardContext(app, sessionId, fresh = false) {
    const now = Date.now()
    for (const [id, context] of cardContexts) {
      if (now - context.at >= CARD_CONTEXT_TTL) cardContexts.delete(id)
    }
    const cached = cardContexts.get(sessionId)
    if (!fresh && cached !== undefined) return cached.promise
    const promise = (async () => {
      const response = await fetch(`api/dsh-workbench.session-cards.context?sessionId=${encodeURIComponent(sessionId)}`, { cache: 'no-store' })
      const body = await response.json()
      if (!body?.ok) throw Object.assign(new Error(`session-cards context: HTTP ${response.status}`), { code: body?.error?.code ?? `http-${response.status}` })
      let presetNames = {}
      try {
        const roster = await app.ctx.remote.agentPresets?.list?.()
        if (roster?.ok) presetNames = Object.fromEntries(roster.value.presets.map(preset => [preset.id, preset.name ?? preset.id]))
      } catch {
        // 拿不到 DSH 的预设名就用宿主给的名字或 id。
      }
      return { ...body.value, presetNames }
    })()
    cardContexts.delete(sessionId)
    if (cardContexts.size >= 50) cardContexts.delete(cardContexts.keys().next().value)
    cardContexts.set(sessionId, { at: now, promise })
    promise.catch(() => { if (cardContexts.get(sessionId)?.promise === promise) cardContexts.delete(sessionId) })
    return promise
  }

  /**
   * 同名工作区各自能区分开的最短一段路径，写法照 DSH 0.4 的工作区选择器（ui-workspace 的 path-suffix.ts）。纯函数。
   * @param {Array<{id: string, path?: string}>} workspaces 列出的工作区。
   * @param {(workspace: object) => string} titleOf 界面上的名称。
   * @returns {Map<string, string>} 工作区 id 到路径片段；名称不重复的没有。
   */
  function workspacePathSuffixes(workspaces, titleOf) {
    const parts = path => (path ?? '').split(/[\\/]/u).filter(Boolean)
    const suffixes = new Map()
    for (const item of workspaces) {
      const own = parts(item.path)
      const peers = workspaces.filter(other => other !== item && titleOf(other) === titleOf(item)).map(other => parts(other.path))
      if (peers.length === 0 || own.length === 0) continue
      const tail = (list, count) => list.slice(-count).join(item.path.includes('\\') ? '\\' : '/')
      let count = 1
      while (count < own.length && peers.some(peer => tail(peer, count) === tail(own, count))) count++
      suffixes.set(item.id, tail(own, count))
    }
    return suffixes
  }

  /** 显示名查找：工作区、预设、模型、推理等级、权限。 */
  function cardNamesOf(app, context, showProvider = false) {
    const t = app.t
    const choices = context?.choices
    // DSH 的默认工作区存的名字是 default-workspace，界面上叫「默认工作区」（照 workspaceDisplayTitle）。
    const workspaceTitle = item => item?.title === 'default-workspace' ? t('scard.defaultWorkspace')
      : item?.title || (item?.path ?? '').split(/[\\/]/u).filter(Boolean).at(-1)
    const suffixes = workspacePathSuffixes(choices?.workspaces ?? [], workspaceTitle)
    const modelNames = new Map()
    for (const item of choices?.models ?? []) {
      const label = item.name ?? item.model
      modelNames.set(label, (modelNames.get(label) ?? 0) + 1)
    }
    const modelLabel = item => {
      const label = item.name ?? item.model
      return showProvider || modelNames.get(label) > 1 ? `${label} · ${item.providerName ?? item.provider}` : label
    }
    return {
      workspace: id => {
        const title = workspaceTitle(choices?.workspaces.find(item => item.id === id))
        return suffixes.has(id) ? `${title} · ${suffixes.get(id)}` : title || id
      },
      worktree: () => t('scard.worktree.new'),
      // 内置预设的名字由 DSH 界面按 id 查词典（照 presetDisplayText），这里一样；自定义预设用它自己的名字。
      preset: id => (BUILTIN_PRESETS.includes(id) ? t(`scard.presetName.${id}`) : context?.presetNames?.[id] ?? choices?.presets.find(item => item.id === id)?.name ?? id),
      model: model => modelLabel(choices?.models.find(item => item.provider === model.provider && item.model === model.model) ?? model),
      modelLabel,
      effort: (model, effort) => {
        const name = choices?.models.find(item => item.provider === model?.provider && item.model === model?.model)?.efforts?.find(item => item.id === effort)?.name ?? effort
        return `${t('scard.effort')} ${name}`
      },
      permission: value => {
        const known = ['read-only', 'workspace-write', FULL_ACCESS].includes(value)
        return known ? t(`scard.permission.${value}`) : choices?.permissions.find(item => item.value === value)?.name ?? value
      },
    }
  }

  /** 卡片有自己一句话的宿主错误码（scard.error.<码>）。 */
  const CARD_ERROR_CODES = ['card-decided', 'busy', 'card-not-found', 'session-unavailable', 'send-failed', 'start-failed', 'record-pending']

  /**
   * 宿主回答的错误码换成给人看的一句话，错误码本身不显示：认得的码用 scard.error.<码>，
   * 不认得的用通用的 scard.error.other，没有码（没连上 DSH、回答不是 JSON）用 scard.error.unknown。
   * 读选项失败和卡片动作失败共用。
   * @param {(key: string) => string} t 词典。
   * @param {unknown} code 宿主回答里的 error.code。
   * @returns {string} 原因。
   */
  function cardErrorText(t, code) {
    if (typeof code !== 'string') return t('scard.error.unknown')
    return CARD_ERROR_CODES.includes(code) ? t(`scard.error.${code}`) : t('scard.error.other')
  }

  /**
   * 卡片的动作（宿主的 /act）。
   * @param {object} app 入口准备的上下文。
   * @param {{sessionId: string, cardId: string, verb: 'start' | 'here' | 'dismiss', options?: object, expectedCurrent?: object, text?: string, remember?: 'always-new' | 'always-here'}} body 请求体。
   * @returns {Promise<{reason?: string, changed?: boolean, notSaved?: boolean}>} reason 是没做成时给人看的原因；notSaved 是「总是……」的设置没存上。
   */
  async function sessionCardAct(app, body) {
    const t = app.t
    try {
      const response = await fetch('api/dsh-workbench.session-cards.act', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const result = await response.json()
      if (result?.ok) return { notSaved: result.notSaved === true }
      const code = result?.error?.code
      if (code === 'invalid-options') return { reason: t('scard.error.invalid-options', { field: t(`scard.field.${result.error.field ?? 'workspace'}`) }) }
      if (code === 'target-changed') return { reason: t('scard.error.target-changed'), changed: true }
      if (code === 'ask-not-inheritable') {
        const reason = ASK_REASONS.includes(result.error.reason) ? result.error.reason : 'options'
        return { reason: t('ask.error.notInheritable', { reason: t(`ask.reason.${reason}`) }) }
      }
      if (code === 'start-failed' && typeof result.error.worktree === 'string') return { reason: t('scard.error.worktreeLeft', { path: result.error.worktree }) }
      return { reason: cardErrorText(t, code) }
    } catch {
      return { reason: t('scard.error.unknown') }
    }
  }

  /** 选「完全权限」时的确认（照官方权限选择器的确认框）。 */
  function FullAccessConfirm({ app, onCancel, onConfirm }) {
    const t = app.t
    const [acknowledged, setAcknowledged] = useState(false)
    return h(ui.Modal, { open: true, onClose: onCancel, title: t('scard.confirm.title'), closeLabel: t('scard.confirm.cancel'), className: 'dwb-scard-confirm' },
      h('div', { className: 'dwb-scard-confirm-body' },
        h('p', null, t('scard.confirm.description')),
        h(ui.Checkbox, { checked: acknowledged, label: t('scard.confirm.acknowledge'), onChange: () => setAcknowledged(current => !current) }),
        h('div', { className: 'dwb-scard-confirm-btns' },
          h(ui.Button, { variant: 'ghost', className: 'dwb-scard-btn', 'data-tone': 'secondary', onClick: onCancel }, t('scard.confirm.cancel')),
          h(ui.Button, { variant: 'primary', className: 'dwb-scard-btn', disabled: !acknowledged, onClick: onConfirm }, t('scard.confirm.enable')))))
  }

  /** 展开后的选项。改成完全权限要先确认：交给卡片弹确认框（onFullAccess），确认过的直接改。 */
  function SessionCardOptions({ app, context, options, onChange, onFullAccess, acknowledged, disabled }) {
    const t = app.t
    const choices = context.choices
    const names = cardNamesOf(app, context)
    const model = choices.models.find(item => item.provider === options.model?.provider && item.model === options.model?.model)
    const modelId = item => `${item.provider}/${item.model}`
    const clearOption = (value, label, patch) => h('div', { className: 'dwb-select-field' },
      h('span', null, value),
      h(ui.Button, { variant: 'outline', size: 'sm', disabled, onClick: () => onChange(patch) }, t(label)))
    return h('div', { className: 'dwb-scard-opts' },
      h(WorkbenchSelect, {
        label: t('scard.workspace'), value: options.workspaceId, disabled,
        options: choices.workspaces.map(item => ({ id: item.id, label: names.workspace(item.id) })),
        onChange: id => onChange({ workspaceId: id }),
      }),
      choices.worktree ? h('div', { className: 'dwb-select-field' },
        h('span', null, t('scard.worktree')),
        h(ui.SegmentedControl, {
          label: t('scard.worktree'), value: options.worktree ? 'new' : 'none', disabled,
          options: [{ value: 'none', label: t('scard.worktree.none') }, { value: 'new', label: t('scard.worktree.new') }],
          onChange: next => onChange({ worktree: next === 'new' }),
        })) : options.worktree ? clearOption(t('scard.worktree.new'), 'scard.worktree.none', { worktree: false }) : null,
      h(WorkbenchSelect, {
        label: t('scard.preset'), value: options.agentPreset, disabled,
        options: choices.presets.map(item => ({ id: item.id, label: names.preset(item.id) })),
        onChange: id => onChange({ agentPreset: id }),
      }),
      h(WorkbenchSelect, {
        label: t('scard.model'), value: options.model === undefined ? undefined : modelId(options.model), disabled,
        options: choices.models.map(item => ({ id: modelId(item), label: names.modelLabel(item) })),
        onChange: (id) => {
          const next = choices.models.find(item => modelId(item) === id)
          if (next !== undefined) onChange({ model: { provider: next.provider, model: next.model }, reasoningEffort: fitEffort(options.reasoningEffort, next) })
        },
      }),
      (model?.efforts?.length ?? 0) > 0 ? h(WorkbenchSelect, {
        label: t('scard.effort'), value: options.reasoningEffort, disabled,
        options: model.efforts.map(item => ({ id: item.id, label: item.name ?? item.id })),
        onChange: id => onChange({ reasoningEffort: id }),
      }) : model && options.reasoningEffort != null
        ? clearOption(names.effort(options.model, options.reasoningEffort), 'scard.effort.clear', { reasoningEffort: undefined }) : null,
      choices.permissions.length > 0 ? h(WorkbenchSelect, {
        label: t('scard.permission'), value: options.permission, disabled,
        options: choices.permissions.map(item => ({ id: item.value, label: names.permission(item.value) })),
        onChange: (value) => {
          if (value === FULL_ACCESS && options.permission !== FULL_ACCESS && !acknowledged) onFullAccess()
          else onChange({ permission: value })
        },
      }) : options.permission != null
        ? clearOption(names.permission(options.permission), 'scard.permission.clear', { permission: undefined }) : null)
  }

  /** 一张卡（卡片 A 和卡片 B 都是它，差别见文件开头）。 */
  function SessionCard({ app, card, sessionId, latestTurn, useSessionStatus, useSessions, useProjection }) {
    const t = app.t
    const ask = card.kind === 'ask'
    const pending = card.state === 'pending'
    // 键只给最新一轮的待处理卡。
    const offered = pending && card.turn === latestTurn
    const [context, setContext] = useState(undefined)
    const [loadError, setLoadError] = useState(undefined)
    const [readAttempt, setReadAttempt] = useState(0)
    const [edits, setEdits] = useState({})
    const [optionsOpen, setOptionsOpen] = useState(false)
    // 正在做的动作：'start'、'here' 或 'dismiss'；没在做是 undefined。对应的那个按钮转圈。
    const [busy, setBusy] = useState(undefined)
    const idle = busy === undefined
    const [failure, setFailure] = useState(undefined)
    const [note, setNote] = useState(undefined)
    // 上一次点的动作（按钮、Esc、⌘↵ 或菜单里的一项）；失败后「重试」重做它。
    const [last, setLast] = useState(undefined)
    // 完全权限的确认框开着：why 是 'select'（在选项里改成完全权限）或 'start'（点「新建会话」、按 ⌘↵）。
    const [confirming, setConfirming] = useState(undefined)
    // 这张卡已经确认过完全权限（改回别的权限就作废）。
    const [acknowledged, setAcknowledged] = useState(false)
    const live = useRef(true)
    useEffect(() => () => { live.current = false }, [])
    const selection = useProjection?.('modelSelection')?.next
    const inherits = ask && Object.keys(edits).length === 0
    const parentModel = pending && ask ? selection : undefined
    const childStatus = useSessionStatus(map => (card.childId === undefined ? undefined : map.get(card.childId)))
    const child = useSessions?.(list => card.childId === undefined ? undefined : list.byId?.[card.childId])
    useEffect(() => {
      if (card.childId !== undefined) return linksWatchOutcomes(app.ctx.sessions, () => [card])
    }, [app.ctx.sessions, card.childId])
    // 待处理的卡要算默认选项，开始以后的卡要把用到的选项写成名字；其余两种不用读。
    const needsContext = pending || card.state === 'started'
    useEffect(() => {
      if (!needsContext) return undefined
      let reading = true
      if (pending && ask) {
        // 父会话换模型后，不能用上一次的选项或确认继续新建。
        setContext(undefined)
        setConfirming(undefined)
      }
      loadCardContext(app, sessionId, (pending && ask) || readAttempt > 0).then(value => {
        if (reading) { setContext(value); setLoadError(undefined) }
      }, error => {
        if (reading) setLoadError(cardErrorText(app.t, error?.code))
      })
      return () => { reading = false }
    }, [sessionId, needsContext, readAttempt, parentModel?.provider, parentModel?.model, parentModel?.reasoningEffort])
    const defaults = context === undefined ? undefined
      : cardDefaults({ proposed: card.options, current: context.current, lastModel: ask ? undefined : context.lastModel ?? undefined, choices: context.choices })
    const options = defaults === undefined ? undefined : { ...defaults, ...edits }
    const act = async (verb, remember) => {
      setLast({ verb, remember })
      setBusy(verb)
      setFailure(undefined)
      setNote(undefined)
      const result = await sessionCardAct(app, {
        sessionId, cardId: card.id, verb,
        // 沿用设置时只传核对依据，不能把旧摘要当作用户改选的选项。
        ...(verb === 'start' ? (inherits ? { expectedCurrent: context.current } : { options }) : {}),
        ...(verb === 'here' ? { text: t('scard.hereMessage', { title: card.title }) } : {}),
        ...(remember === undefined ? {} : { remember }),
      })
      if (verb === 'start' && result.reason === undefined) {
        cardContexts.delete(sessionId)
        // 新开的会话进了父子记录：关联会话分栏和侧边栏马上更新。
        linksRequestReload()
      }
      if (!live.current) return
      setBusy(undefined)
      if (result.changed) {
        setContext(undefined)
        setReadAttempt(n => n + 1)
      }
      if (result.reason !== undefined) setFailure(result.reason)
      else if (result.notSaved) setNote(t('ask.notSaved'))
    }
    /**
     * 点「新建会话」或按 ⌘↵：要用完全权限而当前会话不是、这张卡又没确认过时，先弹确认。卡片等待时当前会话的
     * 权限可能在官方的权限菜单里改过，所以按重读到的权限判断；读不到就不开始，写明原因。
     */
    const requestStart = async (remember) => {
      if (!idle || options === undefined) return
      setLast({ verb: 'start', remember })
      setBusy('start')
      setFailure(undefined)
      let permission
      try {
        const fresh = await loadCardContext(app, sessionId, true)
        if (!live.current) return
        setContext(fresh)
        setLoadError(undefined)
        if (inherits) {
          if (!sameSessionSettings(context.current, fresh.current)) {
            setFailure(t('scard.error.target-changed'))
            return
          }
        } else {
          // 保留卡片展示过的选择，目录变动不能替用户改选。
          setEdits(options)
        }
        validateStartOptions(options, fresh.choices)
        permission = fresh.current?.permission
      } catch (error) {
        if (error?.code === 'invalid-options') {
          setOptionsOpen(true)
          if (error.field !== 'workspace' && error.field !== 'preset') {
            setFailure(t('scard.error.invalid-options', { field: t(`scard.field.${error.field}`) }))
          }
        } else setFailure(cardErrorText(t, error?.code))
        return
      } finally {
        setBusy(undefined)
      }
      if (!acknowledged && needsFullAccessConfirm(options.permission, permission)) setConfirming({ why: 'start', remember })
      else void act('start', remember)
    }
    const confirmFullAccess = () => {
      const { why, remember } = confirming
      setConfirming(undefined)
      setAcknowledged(true)
      if (why === 'select') setEdits({ ...options, permission: FULL_ACCESS })
      else void act('start', remember)
    }
    const editOptions = (patch) => {
      if (Object.hasOwn(patch, 'permission') && patch.permission !== FULL_ACCESS) setAcknowledged(false)
      setEdits({ ...options, ...patch })
    }
    /** 「不再询问」菜单（卡片 A）。 */
    const pickMenu = (id) => {
      if (id === 'always-new') { void requestStart(id); return }
      if (id === 'always-here') { void act('here', id); return }
      setLast({ verb: 'settings' })
      setFailure(undefined)
      void openWorkbenchSettings(app).then(opened => { if (!opened) setFailure(t('ask.settingsUnavailable')) })
    }
    const retryLast = () => {
      if (last?.verb === 'start') void requestStart(last.remember)
      else if (last?.verb === 'settings') pickMenu('settings')
      else if (last !== undefined) void act(last.verb, last.remember)
    }
    useAskEsc(sessionId, ask && offered, () => { if (idle) void act('here') })
    const escShown = usePageFocus(ask && offered)
    const names = cardNamesOf(app, context, ask)
    const waiting = pending && options === undefined
    const missing = pending && options && unavailableCardTarget(options, context.choices)
    const question = h(ChoiceQuestion, {
      app,
      sessionId,
      stepKey: `card:${card.id}`,
      stepKind: 'card',
      stepOrder: card.order,
      stepOptions: { options, inherits },
      label: card.title,
      layout: 'buttons',
      options: [{ label: t('ask.new') }, { label: t('scard.here') }],
      answer: card.state === 'started' ? 0 : card.state === 'here' ? 1 : ['dismissed', 'withdrawn', 'expired'].includes(card.state) ? null : undefined,
      sending: busy === 'start' ? 0 : busy === 'here' ? 1 : undefined,
      live: pending,
      offer: card.turn === latestTurn,
      disabled: !idle || (waiting && !ask && loadError === undefined),
      disabledOptions: waiting ? [0] : [],
      hints: [undefined, escShown && idle ? escKeys(app.ctx.shortcuts) : undefined],
      afterFirst: h('button', {
        key: 'options', type: 'button', className: 'dwb-ch-btn dwb-scard-toggle', 'aria-expanded': optionsOpen,
        disabled: options === undefined || !idle, onClick: () => setOptionsOpen(!optionsOpen),
      },
      h('span', null, t('scard.options')),
      h(optionsOpen ? ui.IconChevronUpOutlineRegular : ui.IconChevronDownOutlineRegular, { size: 14 })),
      onAnswer: index => { void (index === 0 ? requestStart() : act('here')) },
    })
    const noteLine = note === undefined ? null : h('p', { className: 'dwb-wrapup-note', role: 'status' }, note)
    if (!pending) {
      const started = card.state === 'started'
      const state = started ? startedStateOf(childStatus, card.report, child) : undefined
      const summary = started && context !== undefined && card.started !== undefined ? cardSummaryOf(card.started, names) : ''
      return h(ChoiceCard, {
        label: t('scard.head'), className: 'dwb-scard', testId: 'dwb-session-card', 'data-state': card.state,
        icon: 'IconNewChatOutlineRegular', title: card.title,
        desc: started
          ? h('p', { className: 'dwb-ch-desc' },
            h('span', { className: 'dwb-scard-state', 'data-state': state },
              h('span', { className: 'dwb-scard-dot', 'aria-hidden': true }, h(ui.StateDot, { state: dotOf(state) })),
              t(`scard.state.${state}`)),
            summary === '' ? null : h('span', { className: 'dwb-scard-summary' }, summary))
          : ['dismissed', 'withdrawn', 'expired'].includes(card.state)
            ? h('p', { className: 'dwb-ch-desc dwb-scard-note' }, t(`scard.${card.state}Note`))
            : null,
        trailing: started && card.childId !== undefined
          ? h(ui.Button, { variant: 'ghost', className: 'dwb-wrapup-close', 'aria-label': t('scard.open'), title: t('scard.open'), onClick: () => app.ctx.uiWorkspace.openSession(card.childId) },
            h(ui.IconRightUpOutlineRegular, { size: 16 }))
          : null,
      },
      h('div', { className: 'dwb-ch-body' },
        started && card.reportDelayed === true ? h('p', { className: 'dwb-scard-report', role: 'status' }, t('scard.reportDelayed')) : null,
        started && card.report?.last ? h('p', { className: 'dwb-scard-report' }, t('scard.lastLine', { text: card.report.last })) : null,
        question,
        noteLine))
    }
    return h(ChoiceCard, {
      focus: true, label: t(ask ? 'ask.question' : 'scard.head'), testId: ask ? 'dwb-ask-card' : 'dwb-session-card', 'data-state': 'pending',
      icon: 'IconNewChatOutlineRegular', title: card.title, desc: h(ChoiceDesc, { app, text: card.brief }),
      trailing: ask
        ? h(AskMenu, { app, disabled: !idle, startDisabled: waiting, onPick: pickMenu })
        : h(ui.Button, { variant: 'ghost', className: 'dwb-wrapup-close', 'aria-label': t('scard.close'), disabled: !idle, onClick: () => { void act('dismiss') } },
          h(ui.IconCloseOutlineRegular, { size: 16 })),
    },
    h('div', { className: 'dwb-ch-inset' },
      question,
      options !== undefined
        ? optionsOpen
          ? h(SessionCardOptions, { app, context, options, acknowledged, disabled: !idle, onChange: editOptions, onFullAccess: () => setConfirming({ why: 'select' }) })
          : h('p', { className: 'dwb-scard-summary' }, cardSummaryOf(options, names))
        : ask && loadError === undefined ? null : h('p', { className: 'dwb-scard-summary' }, loadError === undefined ? t('scard.loading') : t('scard.loadFailed', { reason: loadError })),
      loadError !== undefined && options === undefined ? h('button', {
        type: 'button', className: 'dwb-ch-link', disabled: !idle,
        onClick: () => { setLoadError(undefined); setReadAttempt(n => n + 1) },
      }, t('choice.retry')) : null,
      missing && !failure ? h('p', { className: 'dwb-ch-line', 'data-tone': 'error', role: 'alert' },
        t('scard.error.invalid-options', { field: t(`scard.field.${missing}`) })) : null,
      failure === undefined ? null : h(ChoiceFailure, { app, text: ask ? failure : t('scard.failed', { reason: failure }), onRetry: retryLast }),
      noteLine),
    confirming !== undefined ? h(FullAccessConfirm, { app, onCancel: () => setConfirming(undefined), onConfirm: confirmFullAccess }) : null)
  }

  /**
   * 几项提议里先露出哪一项：第一张还没处理或已经开了会话的；都处理完了是第一张。纯函数。
   * @param {Array<{state: string}>} cards 这一轮的卡，按提议的先后。
   * @returns {object | undefined} 露出的那一张。
   */
  function leadCardOf(cards) {
    return cards.find(card => card.state === 'pending' || card.state === 'started') ?? cards[0]
  }

  /** 这一轮末尾的卡片：只露出一张，其余收在「另有 N 项新会话提议」后面。 */
  function SessionCards(props) {
    const { app, turn, useProjection, sessionId, useSessionStatus, useSessions } = props
    const [open, setOpen] = useState(false)
    const view = useProjection('workbenchSessionCards')
    const number = typeof turn?.turn === 'number' ? turn.turn : undefined
    // 卡片 A 按设置在当前会话处理的不出卡（askCardShown，session-ask.js）。
    const cards = view === undefined || view === null || number === undefined ? [] : view.cards.filter(card => card.turn === number && askCardShown(card))
    if (cards.length === 0) return null
    const rest = cards.length - 1
    const shown = open ? cards : [leadCardOf(cards)]
    return h('div', { className: 'dwb-scards', 'data-turn-card': '', 'data-stack': rest > 0 ? '' : undefined },
      shown.map(card => h(SessionCard, { key: card.id, app, card, sessionId, latestTurn: view.lastTurn, useSessionStatus, useSessions, useProjection })),
      rest > 0
        ? h('button', { key: 'rest', type: 'button', className: 'dwb-scards-rest', 'aria-expanded': open, onClick: () => { setOpen(!open) } },
          h('span', null, open ? app.t('choice.collapse') : app.t('scard.rest', { n: rest })),
          h(open ? ui.IconChevronUpOutlineRegular : ui.IconChevronDownOutlineRegular, { size: 14 }))
        : null)
  }

  /**
   * 工具行标题的键。DSH 给工具行三个阶段（rc.3 dsh-client-ui-tool 的 ToolCallViewProps）：preparing 参数
   * 还没写完；start 已经发出、在等结果，参数里 ask 为 true 就是卡片 A 正在问；result 只看结果里的卡是不是
   * 卡片 A。被拒、出错，或者选了新建会话却退回出卡（结果是卡片 B 的卡）的，写卡片 B 的「提议新会话」。结果标成
   * 出错的先算出错：包在工具外面的插件可以把成功改成错误、meta 留着成功的样子（rc.3 dsh-tools 的 pipeline.ts）。
   * @param {string} phase 工具行的阶段。
   * @param {{argsRaw?: string, meta?: unknown} | undefined} block 这一阶段的节点。
   * @returns {string} 文字的键。
   */
  function sessionCardRowKey(phase, block) {
    if (phase === 'result') return block?.isError !== true && block?.meta?.ok === true && block.meta.card?.kind === 'ask' ? `ask.row.${askRowStateOf(block.meta)}` : 'scard.toolRow'
    if (phase !== 'start') return 'scard.toolRow'
    try {
      return JSON.parse(block?.argsRaw ?? '')?.ask === true ? 'ask.row.asking' : 'scard.toolRow'
    } catch {
      return 'scard.toolRow'
    }
  }

  /**
   * propose_session 的工具调用行：收成一行，摘要是题目。标题：卡片 B 是「提议新会话」；卡片 A 写
   * 「询问是否另开会话」「已新建会话」「已选择在当前会话处理」。
   */
  function SessionCardToolRow(props) {
    const { app, phase, block } = props
    const title = phase === 'preparing' ? undefined : block?.args?.text('title')
    return h(ui.DisclosureRow, {
      icon: h(ui.IconNewChatOutlineRegular, { size: 14 }),
      title: app.t(sessionCardRowKey(phase, block)),
      open: false,
      expandable: false,
      onToggle: () => {},
      collapsedContent: toolRowSummary(title),
    })
  }

  /**
   * 卡片的样式。外壳、按钮和选项行在 choice.js，「关闭」和「查看会话」沿用收尾卡的 .dwb-wrapup-close（style.js）；
   * 这里管几项提议叠在一起时的外框、状态和摘要，以及展开的选项。
   */
  const SESSION_CARDS_CSS = `
  .dwb-scards{min-width:0}
  .dwb-scards[data-stack]{overflow:hidden;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-card-fill)}
  .dwb-scards[data-stack]:has(>.dwb-ch-card[data-focus]){border-color:var(--dsw-alias-border-l4)}
  .dwb-scards[data-stack]>.dwb-ch-card{border:0;border-radius:0;background:none}
  .dwb-scards[data-stack]>.dwb-ch-card+.dwb-ch-card{border-top:.5px solid var(--dsw-alias-border-l2)}
  .dwb-scards-rest{display:flex;align-items:center;gap:4px;width:100%;margin:0;padding:10px 14px;border:0;border-top:.5px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;line-height:18px;text-align:left;cursor:pointer}
  .dwb-scards-rest:hover{background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-scards-rest:focus-visible{outline:none;box-shadow:inset 0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}
  .dwb-scard-state{display:inline-flex;align-items:center;gap:6px;margin-inline-end:8px}
  .dwb-scard-dot{display:inline-grid;place-items:center;width:12px;height:12px}
  .dwb-scard-dot>*{width:12px;height:12px}
  .dwb-scard-summary{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}
  .dwb-scard-report{margin:0;padding:4px 10px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
  .dwb-scard-opts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr));gap:8px 12px;min-width:0}
  .dwb-scard-opts .dwb-select-field{grid-template-columns:minmax(0,1fr);align-content:start;gap:4px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
  .dwb-scard-opts .dwb-select-trigger{min-height:30px;padding:0 10px;font-size:12px}
  .dwb-scard-btn{max-width:100%}
  .dwb-scard-btn[data-tone=secondary]{background:transparent;box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l3)}
  .dwb-scard-btn[data-tone=secondary]:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-scard-confirm-body{display:grid;gap:14px;font-size:14px;line-height:22px;color:var(--dsw-alias-label-secondary)}
  .dwb-scard-confirm-body>p{margin:0}
  .dwb-scard-confirm-btns{display:flex;gap:8px;justify-content:flex-end}
  `

  /**
   * 挂卡片、工具行和 ⌘↵；返回撤销函数（这一行在插件页里关掉时，入口用它撤掉这些界面）。
   * @param {object} app 入口准备的上下文。
   * @returns {() => void} 撤销函数。
   */
  function applySessionCards(app) {
    const { ctx } = app
    const disposers = [
      mountModuleStyle('dsh-workbench-session-cards', SESSION_CARDS_CSS),
      mountNextStepKeys(app),
      mountChoiceStyle(),
      ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register(
        { name: 'conversation.chat.turnTail', id: 'dsh-workbench-session-cards', order: 30 },
        (props) => h(SessionCards, { app, ...props }))),
      ctx.slots.inject('tool.call.toolview', () => ctx.slots.register(
        { name: 'tool.call.toolview', key: 'propose_session' },
        (props) => h(SessionCardToolRow, { app, ...props }))),
      applySessionAsk(app),
      // 关联会话：会话面板分栏、「来自」行、侧边栏标记和缩进，用这一行的父子记录。
      applySessionLinks(app),
    ]
    return () => {
      cardContexts.clear()
      for (const dispose of disposers.reverse()) dispose()
    }
  }

  defineFeature('session-cards', { inject: [...SESSION_CARDS_INJECT, ...SESSION_LINKS_INJECT], zh: { ...SESSION_CARDS_ZH, ...SESSION_LINKS_ZH }, en: { ...SESSION_CARDS_EN, ...SESSION_LINKS_EN }, mount: applySessionCards })

  // ---- src/client/session-title.js ----
  /**
   * 会话标题这一行的网页端：侧栏会话菜单里的「重新生成标题」，加在 DSH 的 ctx.contextMenus 上（target `session`，
   * order 250：DSH 的「重命名」200 和「分叉会话」300 之间）；行上的「⋯」和右键打开的是同一个菜单。
   * 点了经 DSH 的 remote.commands.execute 对打开菜单时的那个会话执行 `/retitle`，标题按首条和最近的对话重算；
   * 命令结果和手打的 `/retitle` 一样记在会话里。宿主拒绝、没有 `/retitle` 或命令报错时 reject，菜单显示 DSH 自己的失败提示。
   * 从独立插件 dsh-session-title-headtail 的 lib/client.js 搬来。
   */

  const SESSION_TITLE_ZH = {
    'sessionTitle.retitle': '重新生成标题',
  }
  const SESSION_TITLE_EN = {
    'sessionTitle.retitle': 'Regenerate title',
  }

  /** 「重新生成标题」要用的 DSH 服务，只给这一行的子 fiber。 */
  const SESSION_TITLE_INJECT = ['slots', 'contextMenus', 'remote', 'remote.commands']

  /** 菜单项和它的图标的键。 */
  const RETITLE_MENU_ID = 'dsh-workbench.session-title.retitle'
  const RETITLE_ICON_KEY = 'dsh-workbench.session-title.retitle'

  /**
   * 对一个会话执行 `/retitle`。
   * @param {(sessionId: string, line: string, attachments: unknown[]) => Promise<object>} execute DSH 的 remote.commands.execute。
   * @param {string} sessionId 打开菜单时的会话。
   * @returns {Promise<void>} 命令执行完后结束；宿主拒绝、不认识 `/retitle` 或命令报错时 reject。
   */
  async function runRetitle(execute, sessionId) {
    let result
    try {
      result = await execute(sessionId, '/retitle', [])
    } catch (error) {
      console.warn('[dsh-workbench/session-title] /retitle failed', error)
      throw error
    }
    if (!result.ok) {
      console.warn(`[dsh-workbench/session-title] /retitle refused: ${result.error.code}: ${result.error.message}`)
      throw new Error(`/retitle refused: ${result.error.code}`)
    }
    if (result.value === undefined) {
      console.warn('[dsh-workbench/session-title] /retitle is not registered on the host')
      throw new Error('/retitle is not registered on the host')
    }
    if (result.value.result.kind === 'error') {
      console.warn(`[dsh-workbench/session-title] /retitle: ${result.value.result.text}`)
      throw new Error(result.value.result.text)
    }
  }

  /**
   * 「会话标题」这一行的网页端挂载：在子 fiber 里注册菜单项的图标和菜单项。撤销时 dispose 子 fiber，两样一起撤。
   * @param {{ ctx: object, t: (key: string) => string }} app 工作台网页端的入口上下文。
   * @returns {() => void} 撤销函数。
   */
  function applySessionTitle(app) {
    const fiber = app.ctx.inject(SESSION_TITLE_INJECT, (inner) => {
      inner.slots.inject('contextMenu.icon', () => inner.slots.register({ name: 'contextMenu.icon', key: RETITLE_ICON_KEY }, ui.IconRefreshOutlineRegular))
      const execute = (sessionId, line, attachments) => inner.remote.commands.execute(sessionId, line, attachments)
      inner.effect(() => inner.contextMenus.register({
        id: RETITLE_MENU_ID,
        target: 'session',
        order: 250,
        observe: () => [app.ctx.locale],
        resolve: ({ sessionId }) => [{ id: 'retitle', label: app.t('sessionTitle.retitle'), icon: { key: RETITLE_ICON_KEY }, run: () => runRetitle(execute, sessionId) }],
      }), 'dsh-workbench/session-title: session menu')
    })
    return () => { fiber.dispose() }
  }

  defineFeature('session-title', { zh: SESSION_TITLE_ZH, en: SESSION_TITLE_EN, mount: applySessionTitle })

  // ---- src/client/session-keys-model.js ----
  /**
   * 会话快捷键的纯逻辑：侧边栏上一个／下一个和第几个会话。
   *
   * 每个功能行一个模块，由 scripts/build-client.mjs 按顺序拼进 lib/client.js。
   */

  /**
   * 侧边栏顺序里的上一个／下一个（到头绕回去）。当前会话不在列表里时：下一个取第一个，上一个取最后一个。
   * @param {string[]} ids 侧边栏从上到下的会话 id。
   * @param {string | undefined} currentId 当前会话 id。
   * @param {number} direction 1 下一个，-1 上一个。
   * @returns {string | undefined} 目标会话 id；列表为空返回 undefined。
   */
  function sidebarStepId(ids, currentId, direction) {
    if (!Array.isArray(ids) || ids.length === 0) return undefined
    const step = direction < 0 ? -1 : 1
    const at = ids.indexOf(currentId)
    if (at === -1) return step > 0 ? ids[0] : ids[ids.length - 1]
    return ids[(at + step + ids.length) % ids.length]
  }

  /**
   * 侧边栏顺序里的第 n 个（从 1 数起）。
   * @param {string[]} ids 侧边栏从上到下的会话 id。
   * @param {number} n 第几个，从 1 数起。
   * @returns {string | undefined} 目标会话 id；没有第 n 个返回 undefined。
   */
  function sidebarNthId(ids, n) {
    if (!Array.isArray(ids)) return undefined
    return Number.isInteger(n) && n >= 1 && n <= ids.length ? ids[n - 1] : undefined
  }

  // ---- src/client/session-keys.js ----
  /**
   * 会话快捷键（dsh-workbench/session-keys 的网页部分）。
   *
   * 全局快捷键：上一个／下一个会话（侧边栏顺序）、跳到侧边栏第 1–9 个会话、聚焦输入框。
   *    照 find.js、attention.js 的写法用 ctx.shortcuts.register，只声明桌面端的默认键。
   * 输入框里的 /btw：打开官方的侧边对话，和官方的 /side 是同一个；没装官方那个插件时不出现。
   *
   * 每个功能行一个模块，由 scripts/build-client.mjs 按顺序拼进 lib/client.js：模块之间共用同一个
   * 作用域，所以本模块的顶层名字都带 SessionKeys／SESSION_KEYS 标记，不能和别的模块重名。
   */

  /** 本功能要的 DSH 服务（并进 main.js 的 INJECT，去重）。 */
  const SESSION_KEYS_INJECT = ['shortcuts', 'contextMenus', 'uiWorkspace', 'conversation', 'sidebarRight', 'commandUi']
  /** 官方侧边对话插件（@deepseek-ai/dsh-client-ui-sidechat）登记的「新建侧边对话」。 */
  const SESSION_KEYS_SIDE_CHAT = 'sidechat.new'
  const SESSION_LINK_MENU_ID = 'dsh-workbench.session.open-right'

  /** 跳到第 1–9 个会话的默认键（⌘1…9，Windows 是 Ctrl+1…9）；只声明桌面端。 */
  const SESSION_KEYS_JUMP_DEFAULTS = {
    1: { 'desktop:macos': { code: 'Digit1', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit1', modifiers: ['primary'] } },
    2: { 'desktop:macos': { code: 'Digit2', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit2', modifiers: ['primary'] } },
    3: { 'desktop:macos': { code: 'Digit3', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit3', modifiers: ['primary'] } },
    4: { 'desktop:macos': { code: 'Digit4', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit4', modifiers: ['primary'] } },
    5: { 'desktop:macos': { code: 'Digit5', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit5', modifiers: ['primary'] } },
    6: { 'desktop:macos': { code: 'Digit6', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit6', modifiers: ['primary'] } },
    7: { 'desktop:macos': { code: 'Digit7', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit7', modifiers: ['primary'] } },
    8: { 'desktop:macos': { code: 'Digit8', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit8', modifiers: ['primary'] } },
    9: { 'desktop:macos': { code: 'Digit9', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit9', modifiers: ['primary'] } },
  }

  /** 本功能的中文界面文字；键以 `sessionKeys.` 开头，都是快捷键窗口里的名字。 */
  const SESSION_KEYS_ZH = {
    'sessionKeys.previous': '上一个会话',
    'sessionKeys.next': '下一个会话',
    'sessionKeys.jump': '跳到侧边栏第 {n} 个会话',
    'sessionKeys.focusInput': '聚焦输入框',
    'sessionKeys.openRight': '在右侧栏打开',
    'sessionKeys.sideChat': '侧边对话',
    'sessionKeys.sideSource': '请在主区域打开此会话后再创建侧边对话',
    'sessionKeys.sideChatHint': '从当前位置分叉，在右侧栏继续',
  }

  /** 本功能的英文界面文字，键和 SESSION_KEYS_ZH 一一对应。 */
  const SESSION_KEYS_EN = {
    'sessionKeys.previous': 'Previous session',
    'sessionKeys.next': 'Next session',
    'sessionKeys.jump': 'Go to session {n} in the sidebar',
    'sessionKeys.focusInput': 'Focus input',
    'sessionKeys.openRight': 'Open in right sidebar',
    'sessionKeys.sideChat': 'Side conversation',
    'sessionKeys.sideSource': 'Open this session in the main area to start a side conversation.',
    'sessionKeys.sideChatHint': 'Branch here and continue in the right sidebar',
  }

  // ---------- 侧边栏顺序 ----------

  /** 侧边栏从上到下的会话 id（折叠起来的分组在 DSH 里只有一个 overflow 行，那些会话不在 DOM 里）。 */
  function sessionKeysSidebarIds() {
    if (typeof document === 'undefined') return []
    const area = document.querySelector('[data-sidebar-list-area]')
    if (area === null) return []
    const ids = []
    for (const row of area.querySelectorAll('[data-row-key^="session:"]')) {
      const id = (row.getAttribute('data-row-key') ?? '').slice('session:'.length)
      if (id !== '' && !ids.includes(id)) ids.push(id)
    }
    return ids
  }

  // ---------- /btw ----------

  /**
   * 输入框里的 /btw：打开官方的侧边对话，和官方的 /side 是同一个。官方只把打开侧边对话交给它自己的命令和
   * 快捷键，这里执行它的快捷键命令，只在侧栏所属会话与命令来源一致时执行；没装官方插件时不出现。
   * @param {object} ctx 客户端上下文。
   * @param {(key: string) => string} t 词典。
   * @returns {object} commandUi 的命令。
   */
  function sideChatCommand(ctx, t) {
    return {
      name: 'btw',
      label: () => t('sessionKeys.sideChat'),
      description: () => t('sessionKeys.sideChatHint'),
      icon: ui.IconQueueOutlineRegular,
      available: () => ctx.shortcuts.catalog.getSnapshot().some(row => row.id === SESSION_KEYS_SIDE_CHAT),
      ui: {
        kind: 'action',
        run: ({ sessionId }) => {
          const target = document.activeElement
          if (ctx.sidebarRight.commandTarget(target)?.sessionId !== sessionId) {
            const binding = ctx.sessions.binding(sessionId)
            if (binding) ctx.conversation.input.for(binding.ctx).notify('error', t('sessionKeys.sideSource'))
            return
          }
          const owner = typeof ctx.shortcuts.invoke === 'function' ? ctx.shortcuts : ctx.shortcuts.registry
          owner?.invoke?.(SESSION_KEYS_SIDE_CHAT, { region: 'editable', modal: null, target })
        },
      },
    }
  }

  // ---------- 挂载 ----------

  /**
   * 挂载本功能（插件页里这一行开着时调用）：上一个／下一个会话、
   * 跳到第 1–9 个会话、聚焦输入框；返回撤销函数，这一行关掉时撤掉全部。
   * @param {{ctx: object, store: object, t: Function}} app 入口上下文。
   * @returns {() => void} 撤销函数。
   */
  function applySessionKeys(app) {
    const { ctx } = app
    const t = app.t
    const disposers = []
    const keep = dispose => { disposers.push(dispose) }

    keep(ctx.effect(() => ctx.contextMenus.register({
      id: SESSION_LINK_MENU_ID,
      target: 'session',
      order: 600,
      observe: () => [ctx.locale, ctx.sidebarRight.mounted],
      resolve: ({ sessionId }) => [{
        id: 'open-right',
        label: t('sessionKeys.openRight'),
        icon: { key: SESSION_LINK_MENU_ID },
        disabled: ctx.sidebarRight.mounted.getSnapshot() === undefined,
        run: () => {
          // 菜单打开后，承载右侧栏的主会话可能已经卸载。
          if (ctx.sidebarRight.mounted.getSnapshot() === undefined) return
          ctx.sidebarRight.openResource('dsh-resource://subagentchat/session/' + encodeURIComponent(sessionId), {
            kind: 'subagentchat', destination: 'sidebar',
          })
        },
      }],
    }), '@miint-sunny/dsh-workbench/session-keys: session menu'))
    keep(ctx.effect(() => ctx.slots.inject('contextMenu.icon', () => ctx.slots.register(
      { name: 'contextMenu.icon', key: SESSION_LINK_MENU_ID },
      props => h(ui.IconQueueOutlineRegular, props),
    )), '@miint-sunny/dsh-workbench/session-keys: session menu icon'))

    try {
      keep(ctx.effect(() => ctx.commandUi.register(sideChatCommand(ctx, t)), '@miint-sunny/dsh-workbench/session-keys: /btw'))
    } catch (error) {
      // 官方对重名的命令直接抛错：以后官方或别的插件自己登记了 /btw，就用它的，这里其余的快捷键照常。
      ctx.logger?.warn?.(`/btw is already registered: ${String(error)}`)
    }

    const currentId = () => mainViewSessionId(ctx.sessions.list.getSnapshot().byId)
    const modalOpen = context => context?.modal != null && context.modal !== 'sidebar'
    // 侧边栏里没有可去的会话（侧边栏收着、没有第 n 个）时不接这个键，让别的功能照常用它。
    const openSidebar = id => id === undefined ? { status: 'pass' } : { status: 'handled', run: () => { ctx.uiWorkspace.openSession(id) } }
    const step = direction => () => openSidebar(sidebarStepId(sessionKeysSidebarIds(), currentId(), direction))
    const jump = n => () => openSidebar(sidebarNthId(sessionKeysSidebarIds(), n))
    const focusInput = () => {
      const id = currentId()
      const binding = id === undefined ? undefined : ctx.sessions.binding(id)
      if (binding === undefined) return { status: 'pass' }
      return { status: 'handled', run: () => { ctx.conversation.input.for(binding.ctx).focus() } }
    }
    // 只声明桌面端的默认键：官方注册时会把全部平台的默认键都查一遍，查不过就抛错。
    const register = (id, label, defaults, resolve) => keep(ctx.effect(() => ctx.shortcuts.register({
      id, label, aliases: [], defaults, regions: ['page', 'editable'], modals: [],
      resolve: context => modalOpen(context) ? { status: 'pass' } : resolve(),
    }), `@miint-sunny/dsh-workbench/session-keys: ${id}`))
    register('dsh-workbench.session.previous', () => t('sessionKeys.previous'), {
      'desktop:macos': { code: 'BracketLeft', modifiers: ['primary', 'shift'] },
      'desktop:windows': { code: 'BracketLeft', modifiers: ['primary', 'shift'] },
    }, step(-1))
    register('dsh-workbench.session.next', () => t('sessionKeys.next'), {
      'desktop:macos': { code: 'BracketRight', modifiers: ['primary', 'shift'] },
      'desktop:windows': { code: 'BracketRight', modifiers: ['primary', 'shift'] },
    }, step(1))
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      register(`dsh-workbench.session.jump${n}`, () => t('sessionKeys.jump', { n }), SESSION_KEYS_JUMP_DEFAULTS[n], jump(n))
    }
    register('dsh-workbench.focus.input', () => t('sessionKeys.focusInput'), {
      'desktop:macos': { code: 'KeyH', modifiers: ['primary', 'shift'] },
      'desktop:windows': { code: 'KeyH', modifiers: ['primary', 'shift'] },
    }, focusInput)

    return () => {
      for (const dispose of disposers.splice(0).reverse()) dispose()
    }
  }

  defineFeature('session-keys', { inject: SESSION_KEYS_INJECT, zh: SESSION_KEYS_ZH, en: SESSION_KEYS_EN, mount: applySessionKeys })

  // ---- lib/ask-state.js ----
  /**
   * ask_user_question 的参数解析和 workbenchAsk 投影的折叠——纯函数，不 import 任何
   * @deepseek-ai 包，`node --test` 直接可跑（注册路径在 lib/ask.js）。客户端的节点定义
   * （src/client/ask.js）也用它判断哪一次调用出卡片，所以它同时登记在 scripts/build-client.mjs
   * 的 ORDER 里：顶层名字都带 ask 前缀，和别的模块不重名。
   *
   * DSH 自己的 userQuestions 投影只跟带倒计时的调用（dsh-user-questions/src/projection.ts），
   * 这里两种都跟：旧的阻塞式调用和带倒计时的调用。回答状态按会话记录判断，刷新、往上翻旧轮次都一样。
   */

  /** 工具名。 */
  const ASK_TOOL = 'ask_user_question'
  /** 投影里保留最近多少次提问（往上翻旧轮次还能看到）。 */
  const ASK_MAX_ENTRIES = 50
  /** 条目的几种状态：还在问；已继续（超时，或恢复时补的结果）；已回答；失败（出错、取消、读不出答案）。 */
  const ASK_STATES = ['open', 'continued', 'answered', 'failed']
  /** 会话恢复时补的合成工具结果（dsh-session 的 TOOL_OUTCOME_UNKNOWN）：这次调用没跑完。 */
  const ASK_OUTCOME_UNKNOWN = 'TOOL_OUTCOME_UNKNOWN'

  /** 是不是一个普通对象（不是数组、不是 null）。 */
  function askRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
  }

  /** 内容里第一段文字；没有文字返回 undefined。 */
  function askTextOf(content) {
    if (!Array.isArray(content)) return undefined
    const block = content.find(item => askRecord(item) && item.type === 'text')
    const text = block?.text
    return typeof text === 'string' ? text : undefined
  }

  /**
   * 一个问题规范化成 {id, question, header?, options?: [{label, description?}], multiSelect?}；
   * 类型不对、带计划审阅意图（intent.kind === 'plan-review'）的返回 null。
   * 工具参数里多选字段叫 multi_select，投影里存成 multiSelect。
   * @param {unknown} item 模型给的问题，或投影里存的问题。
   * @returns {object | null} 规范化后的问题。
   */
  function askQuestionOf(item) {
    if (!askRecord(item) || typeof item.id !== 'string' || typeof item.question !== 'string') return null
    if (askRecord(item.intent) && item.intent.kind === 'plan-review') return null
    if (item.header !== undefined && typeof item.header !== 'string') return null
    const multi = item.multi_select !== undefined ? item.multi_select : item.multiSelect
    if (multi !== undefined && typeof multi !== 'boolean') return null
    let options
    if (item.options !== undefined) {
      if (!Array.isArray(item.options)) return null
      options = []
      for (const option of item.options) {
        if (!askRecord(option) || typeof option.label !== 'string') return null
        if (option.description !== undefined && typeof option.description !== 'string') return null
        options.push(option.description === undefined ? { label: option.label } : { label: option.label, description: option.description })
      }
    }
    return {
      id: item.id,
      question: item.question,
      ...(item.header === undefined ? {} : { header: item.header }),
      ...(options === undefined ? {} : { options }),
      ...(multi === true ? { multiSelect: true } : {}),
    }
  }

  /**
   * 一批问题；空数组、id 重复、任何一个读不出的都返回 null。
   * @param {unknown} list 问题列表。
   * @returns {Array<object> | null} 规范化后的问题。
   */
  function askQuestionListOf(list) {
    if (!Array.isArray(list) || list.length === 0) return null
    const ids = new Set()
    const questions = []
    for (const item of list) {
      const question = askQuestionOf(item)
      if (question === null || ids.has(question.id)) return null
      ids.add(question.id)
      questions.push(question)
    }
    return questions
  }

  /**
   * 读出一次调用里的问题。参数可以是 tool/call 记下的 JSON 文本，也可以是 PTC 记下的对象。
   * 读不出问题、问题 id 重复、带计划审阅意图的调用不出卡片。
   * @param {unknown} raw 工具参数。
   * @returns {Array<object> | null} 规范化后的问题。
   */
  function askQuestionsOf(raw) {
    let parsed = raw
    if (typeof raw === 'string') {
      try {
        parsed = JSON.parse(raw)
      } catch {
        // 模型给的参数不是 JSON：这次调用会被工具拒绝，没有卡片。
        return null
      }
    }
    if (!askRecord(parsed)) return null
    return askQuestionListOf(parsed.questions)
  }

  /**
   * 这次事件是不是一次会出卡片的 ask_user_question 调用（tool/call 或 PTC 的子调用开始）。
   * 宿主折叠和客户端的节点定义共用它，两边对「哪些调用出卡片」的判断一致。
   * @param {{type?: unknown, data?: unknown} | null | undefined} event 会话事件。
   * @returns {{callId: string, questions: Array<object>} | null} 调用和它的问题。
   */
  function askCardCallOf(event) {
    if (!askRecord(event) || (event.type !== 'tool/call' && event.type !== 'tool/ptc-dispatch-start')) return null
    const data = event.data
    if (!askRecord(data) || data.name !== ASK_TOOL) return null
    const id = event.type === 'tool/call' ? data.callId : data.subCallId
    if (typeof id !== 'string' && typeof id !== 'number') return null
    const questions = askQuestionsOf(data.arguments)
    return questions === null ? null : { callId: String(id), questions }
  }

  /**
   * 一批答案 {id, selected: string[], custom?}；任何一项类型不对返回 null。
   * @param {unknown} list 答案列表。
   * @returns {Array<{id: string, selected: string[], custom?: string}> | null} 规范化后的答案。
   */
  function askAnswerListOf(list) {
    if (!Array.isArray(list)) return null
    const answers = []
    for (const item of list) {
      if (!askRecord(item) || typeof item.id !== 'string' || !Array.isArray(item.selected)) return null
      if (!item.selected.every(label => typeof label === 'string')) return null
      if (item.custom !== undefined && typeof item.custom !== 'string') return null
      answers.push({ id: item.id, selected: [...item.selected], ...(item.custom === undefined ? {} : { custom: item.custom }) })
    }
    return answers
  }

  /**
   * 读出记下来的答案批次（工具结果和迟到回复用的是同一种写法：{answers: [...]}）。
   * @param {unknown} content 消息的内容块。
   * @returns {Array<{id: string, selected: string[], custom?: string}> | null} 答案批次；读不出是 null。
   */
  function askAnswersOf(content) {
    return askAnswerListOf(askPayload(content)?.answers)
  }

  /** 同一段结果只读一次，再判断它是等待标记还是答案。 */
  function askPayload(content) {
    const text = askTextOf(content)
    if (text === undefined) return null
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      // 出错、取消这类结果文字不是 JSON，没有批次。
      return null
    }
    return askRecord(parsed) ? parsed : null
  }

  /** 投影的空状态。 */
  function askInit() {
    return { entries: [] }
  }

  /** 加一条（或把同一个 callId 的旧条目换到末尾），只留最近 ASK_MAX_ENTRIES 条。 */
  function askAppend(state, entry) {
    const entries = [...state.entries.filter(item => item.callId !== entry.callId), entry]
    if (entries.length > ASK_MAX_ENTRIES) entries.splice(0, entries.length - ASK_MAX_ENTRIES)
    return { entries }
  }

  /** 结算一条已经在投影里的调用；它不在投影里时原样交回状态。位置不变。 */
  function askSettle(state, callId, next, answers) {
    const at = state.entries.findIndex(entry => entry.callId === callId)
    if (at < 0) return state
    const entries = [...state.entries]
    entries[at] = { callId, questions: entries[at].questions, state: next, ...(next === 'answered' ? { answers } : {}) }
    return { entries }
  }

  /**
   * workbenchAsk 投影的折叠：ask_user_question 的调用记成一条还在问的条目；工具结果、PTC 子调用的结果
   * 和迟到的回复决定它变成已回答、已继续还是失败。工具结果和用户消息只认追加的那一份（surfaceOp 是
   * 'append'；替换件是给模型看的副本，原追加件仍在日志里）。
   * @param {{entries: Array<{callId: string, questions: Array<object>, state: string, answers?: Array<object>}>}} state 当前状态。
   * @param {{type?: unknown, data?: unknown, surfaceOp?: unknown}} event 会话事件。
   * @returns {{entries: Array<object>}} 新状态；事件无关时原样交回 state。
   */
  function askFold(state, event) {
    if (!askRecord(event) || typeof event.type !== 'string') return state
    const data = event.data
    switch (event.type) {
      case 'tool/call':
      case 'tool/ptc-dispatch-start': {
        const call = askCardCallOf(event)
        return call === null ? state : askAppend(state, { callId: call.callId, questions: call.questions, state: 'open' })
      }
      case 'tool/ptc-dispatch': {
        if (!askRecord(data) || data.name !== ASK_TOOL) return state
        if (typeof data.subCallId !== 'string' && typeof data.subCallId !== 'number') return state
        const callId = String(data.subCallId)
        if (data.isError === true) return askSettle(state, callId, 'failed')
        const payload = askPayload(data.content)
        if (payload?.pending === true) {
          if (state.entries.some(entry => entry.callId === callId)) return askSettle(state, callId, 'continued')
          // 没有开始事件的 PTC 子调用（DSH 的投影也是这样认的）：按待回答补一条。
          const questions = askQuestionsOf(data.arguments)
          return questions === null ? state : askAppend(state, { callId, questions, state: 'continued' })
        }
        const answers = askAnswerListOf(payload?.answers)
        return askSettle(state, callId, answers === null ? 'failed' : 'answered', answers ?? undefined)
      }
      case 'tool/result': {
        if (event.surfaceOp !== 'append' || !askRecord(data) || !askRecord(data.message)) return state
        const message = data.message
        const source = askRecord(message.source) ? message.source : undefined
        const callId = typeof message.toolCallId === 'string' ? message.toolCallId
          : typeof source?.callId === 'string' ? source.callId : undefined
        if (callId === undefined || !state.entries.some(entry => entry.callId === callId)) return state
        const error = askRecord(data.error) ? data.error : undefined
        const payload = askPayload(message.content)
        if (error?.code === ASK_OUTCOME_UNKNOWN || payload?.pending === true) return askSettle(state, callId, 'continued')
        const answers = error === undefined && message.isError !== true ? askAnswerListOf(payload?.answers) : null
        return askSettle(state, callId, answers === null ? 'failed' : 'answered', answers ?? undefined)
      }
      case 'user/message': {
        if (event.surfaceOp !== 'append' || !askRecord(data)) return state
        const source = data.source
        if (!askRecord(source) || source.kind !== 'user-question-reply' || typeof source.callId !== 'string') return state
        // 回复里读不出批次时按空批次记（DSH 的投影也是这样）。
        return askSettle(state, source.callId, 'answered', askAnswersOf(data.content) ?? [])
      }
      default:
        return state
    }
  }

  /**
   * 校验持久化的投影状态（检查点文件里的 JSON 是文件边界，要校验）。
   * @param {unknown} value 存档里的值。
   * @returns {{entries: Array<object>}} 规范化后的状态。
   * @throws {Error} 形状不对时（这一轮的检查点作废，从空状态重放）。
   */
  function parseAskState(value) {
    if (!askRecord(value)) throw new Error('workbenchAsk state must be an object')
    if (!Array.isArray(value.entries)) throw new Error('workbenchAsk state.entries must be an array')
    const entries = value.entries.map((entry) => {
      if (!askRecord(entry) || typeof entry.callId !== 'string' || entry.callId === '') {
        throw new Error('workbenchAsk entry.callId must be a non-empty string')
      }
      const questions = askQuestionListOf(entry.questions)
      if (questions === null) throw new Error('workbenchAsk entry.questions must be a readable question list')
      if (!ASK_STATES.includes(entry.state)) throw new Error('workbenchAsk entry.state must be open, continued, answered or failed')
      if (entry.state !== 'answered') {
        if (entry.answers !== undefined) throw new Error('workbenchAsk entry.answers belong to an answered entry only')
        return { callId: entry.callId, questions, state: entry.state }
      }
      const answers = askAnswerListOf(entry.answers)
      if (answers === null) throw new Error('workbenchAsk entry.answers must be an answer batch')
      return { callId: entry.callId, questions, state: entry.state, answers }
    })
    return { entries }
  }

  // ---- src/client/ask-model.js ----
  /** 中途提问记录卡的纯函数：读取会话投影里的问答状态，并把已选答案映射到可见选项。 */

  function askIsRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
  }

  /**
   * 对话里的提问记录：等待态和非答案终态都不带选项，回答后按投影里的答案显示。
   * @param {{callId: string, questions: Array<object>, state: string, answers?: Array<object>} | null | undefined} entry
   *   workbenchAsk 投影里的条目。
   * @returns {{callId: string, phase: 'pending' | 'none' | 'answered', continued: boolean, questions: Array<object>} | undefined}
   */
  function askCardViewOf(entry) {
    if (!askIsRecord(entry) || typeof entry.callId !== 'string' || !Array.isArray(entry.questions)) return undefined
    const answered = entry.state === 'answered'
    const recorded = answered && Array.isArray(entry.answers) ? entry.answers : []
    const phase = answered ? 'answered' : entry.state === 'open' ? 'pending' : 'none'
    return {
      callId: entry.callId,
      phase,
      continued: entry.state === 'continued',
      questions: entry.questions.filter(askIsRecord).map(question => ({
        ...question,
        answer: answered
          ? askQuestionAnswerOf(question, recorded.find(item => askIsRecord(item) && item.id === question.id))
          : undefined,
      })),
    }
  }

  /** 官方提问面板提交时去掉的推荐后缀（dsh-client-ui-user-questions 的 QuestionComposer，parseRecommendedLabel）。 */
  const ASK_RECOMMENDED = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i

  /**
   * 记录里的答案是哪个选项：先按全文找；找不到时去掉选项的推荐后缀再找（官方提交的是去掉后缀的文字）。
   * @param {Array<{label: string}>} options 问题的选项。
   * @param {string} label 记录里的文字。
   * @returns {number} 下标，没有对得上的是 -1。
   */
  function askOptionIndexOf(options, label) {
    const exact = options.findIndex(option => option.label === label)
    return exact >= 0 ? exact : options.findIndex(option => option.label.replace(ASK_RECOMMENDED, '') === label)
  }

  /**
   * 把投影里记录的答案换成显示用的选项下标；自定义答案和跳过题目也会保留。
   * @param {{options?: Array<{label: string}>}} question 投影中的问题。
   * @param {{selected: string[], custom?: string} | undefined} answer 投影中的答案。
   * @returns {{selected: number[], custom?: string} | undefined} 显示用答案。
   */
  function askQuestionAnswerOf(question, answer) {
    if (!askIsRecord(answer) || !Array.isArray(answer.selected)) return undefined
    const options = choiceOptionsOf(question?.options)
    const selected = []
    for (const label of answer.selected) {
      if (typeof label !== 'string') continue
      const index = askOptionIndexOf(options, label)
      if (index >= 0 && !selected.includes(index)) selected.push(index)
    }
    const custom = typeof answer.custom === 'string' ? answer.custom.trim() : ''
    return custom === '' ? { selected } : { selected, custom }
  }

  /**
   * DSH 的官方提问面板会生成 question-reply 节点。它已经是完整记录时隐藏重复的工作台卡片。
   * @param {object} snapshot DSH ChatSnapshot。
   * @param {object} node 当前提问调用节点。
   * @param {object} view askCardViewOf 的回答视图。
   * @param {(key: string) => string} translate question 命名空间的翻译函数。
   * @returns {boolean} 同一轮后续的 question-reply 节点已包含全部问答时为 true。
   */
  function askQuestionReplyPresentOf(snapshot, node, view) {
    if (!askIsRecord(snapshot) || !askIsRecord(node) || view?.phase !== 'answered') return false
    const location = node.location
    let turnNumber = location?.kind === 'turn' || location?.kind === 'step'
      ? location.turn?.turn : undefined
    const sourceSeq = Number.isSafeInteger(node.seq) ? node.seq : node.anchorSeq
    if (!Number.isFinite(sourceSeq)) return false
    if (!Number.isSafeInteger(turnNumber) && snapshot.timeline?.turns instanceof Map) {
      const candidates = [...snapshot.timeline.turns.values()].filter(turn =>
        Number.isSafeInteger(turn?.turn) && Number.isFinite(turn.start?.seq) && turn.start.seq <= sourceSeq &&
        (!Number.isFinite(turn.end?.seq) || sourceSeq <= turn.end.seq))
      if (candidates.length === 1) turnNumber = candidates[0].turn
    }
    if (!Number.isSafeInteger(turnNumber)) return false
    const keys = snapshot.locations?.getTurn?.(turnNumber)
    if (!Array.isArray(keys)) return false
    const sourceIndex = keys.findIndex(key => {
      const item = snapshot.nodes?.get?.(key)
      return item?.kind === 'dsh-workbench-ask' && item.data?.callId === view.callId
    })
    const replies = keys.flatMap((key, index) => {
      const item = snapshot.nodes?.get?.(key)
      const afterSource = sourceIndex >= 0 ? index > sourceIndex : item?.seq > sourceSeq
      return afterSource && askIsRecord(item) && item.kind === 'question-reply' &&
        item.data?.callId === view.callId && item.data?.outcome === 'answered' &&
        Array.isArray(item.data?.questions) && Array.isArray(item.data?.answers)
        ? [item] : []
    })
    return replies.some(reply => {
      const replyData = reply.data
      if (replyData.questions.length !== view.questions.length || replyData.answers.length !== view.questions.length) return false
      return view.questions.every(question => {
        const pairedQuestion = replyData.questions.find(item => item?.id === question.id)
        const answer = replyData.answers.find(item => item?.id === question.id)
        if (pairedQuestion?.question !== question.question || !Array.isArray(answer?.selected)) return false
        const options = choiceOptionsOf(question.options)
        const chosen = question.answer?.selected ?? []
        const custom = typeof question.answer?.custom === 'string' ? question.answer.custom : undefined
        const recordedCustom = typeof answer.custom === 'string' && answer.custom !== '' ? answer.custom : undefined
        return chosen.length === answer.selected.length && chosen.every((index, at) => index === askOptionIndexOf(options, answer.selected[at])) &&
          custom === recordedCustom
      })
    })
  }

  // ---- src/client/ask.js ----
  /** 中途提问记录：问题由 DSH 官方提问面板回答，工作台只在对话里保留问题和答案。 */

  /** 本功能的中文界面文字。 */
  const ASK_ZH = {
    'ask.row.summary': '提问在 DSH 官方面板中回答，对话中保留问题和答案。',
    'ask.status.on': '提问在 DSH 官方面板中回答，对话中保留问题和答案。',
    'ask.status.waitingAnswer': '等待回答',
    'ask.status.continued': '模型已继续，仍等待回答',
    'ask.status.failed': '未收到回答',
    'ask.answer.skipped': '未选择',
    'ask.answer.separator': '、',
    'ask.card.label': '提问记录',
  }

  /** 本功能的英文界面文字，键和 ASK_ZH 一一对应。 */
  const ASK_EN = {
    'ask.row.summary': 'Questions are answered in DSH’s panel; the conversation keeps the questions and answers.',
    'ask.status.on': 'Questions are answered in DSH’s panel; the conversation keeps the questions and answers.',
    'ask.status.waitingAnswer': 'Waiting for an answer',
    'ask.status.continued': 'The model continued and is still waiting for an answer',
    'ask.status.failed': 'No answer was received',
    'ask.answer.skipped': 'No option selected',
    'ask.answer.separator': ', ',
    'ask.card.label': 'Question history',
  }

  const ASK_CSS = `
  [data-chat-flow-kind=dsh-workbench-ask]:has(>[data-slot="conversation.chat.node"]:empty){display:none}
  .dwb-ask-card{margin:8px 0}
  .dwb-ask-question{margin:6px 0 0;font-size:13px;font-weight:500;line-height:20px;overflow-wrap:anywhere;white-space:pre-wrap}
  .dwb-ask-status{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
  .dwb-ask-row{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
  `

  /**
   * 提问工具调用在对话中留下一个记录节点，问题和答案从 workbenchAsk 投影读取。
   * 同一个 callId 只对应这一个节点。
   */
  const askDefinition = {
    kind: 'dsh-workbench-ask',
    target: 'chat',
    match: event => {
      const call = askCardCallOf(event)
      return call === null ? null : { id: call.callId, role: 'start' }
    },
    start: (context, match) => ({ seq: match.event.seq, callId: context.id, data: { callId: context.id } }),
    update: context => context.state,
    buildViewNode: context => {
      const start = context.start
      if (start === undefined) return null
      return {
        key: context.key,
        kind: 'dsh-workbench-ask',
        id: context.id,
        target: 'chat',
        anchorSeq: start.event.seq + 0.1,
        location: start.location ?? { kind: 'unresolved' },
        groupTree: 'turn',
        visibility: 'visible',
        data: context.state.data,
      }
    },
  }

  function askStatusLine(app, key) {
    return h('p', { className: 'dwb-ask-status', role: 'status' }, app.t(key))
  }

  function askAnswerText(question, app) {
    const options = choiceOptionsOf(question.options)
    const selected = (question.answer?.selected ?? [])
      .map(index => options[index]?.label)
      .filter(label => typeof label === 'string' && label !== '')
    const custom = question.answer?.custom?.trim()
    if (custom) selected.push(custom)
    return selected.length > 0 ? selected.join(app.t('ask.answer.separator')) : app.t('ask.answer.skipped')
  }

  function AskRecord({ app, view }) {
    if (view.phase === 'pending') return askStatusLine(app, 'ask.status.waitingAnswer')
    if (view.phase === 'none') {
      return askStatusLine(app, view.continued ? 'ask.status.continued' : 'ask.status.failed')
    }
    // 第一题是卡片的标题，答案是说明；还有别的题时接着往下写。
    return h(ChoiceCard, {
      className: 'dwb-ask-card',
      label: app.t('ask.card.label'),
      'data-call-id': view.callId,
      'data-phase': 'answered',
      icon: 'IconQuestionOutlineRegular',
      title: view.questions[0]?.question,
      desc: view.questions.map((question, at) => h(Fragment, { key: question.id },
        at === 0 ? null : h('p', { className: 'dwb-ask-question' }, question.question),
        h('p', { className: 'dwb-ch-desc dwb-ask-answer' }, askAnswerText(question, app)))),
    })
  }

  /** 对话节点按调用号读取投影；投影尚未到达时只显示等待状态。 */
  function AskNodeView({ app, node, useProjection, useChat }) {
    const callId = node?.data?.callId
    if (typeof callId !== 'string' || callId === '') return null
    const projection = typeof useProjection === 'function' ? useProjection('workbenchAsk') : undefined
    const questions = typeof useProjection === 'function' ? useProjection('userQuestions') : undefined
    const entries = Array.isArray(projection?.entries) ? projection.entries : []
    const entry = entries.find(item => item?.callId === callId)
    const view = askCardViewOf(entry)
    const duplicate = typeof useChat === 'function'
      ? useChat(snapshot => askQuestionReplyPresentOf(snapshot, node, view))
      : false
    if (view === undefined) return projection == null ? askStatusLine(app, 'ask.status.waitingAnswer') : null
    if (duplicate) return null
    // 阻塞式提问中断后也有未知结果，只有官方仍接受回答时才显示继续等待。
    if (view.continued && Array.isArray(questions?.active)
      && !questions.active.some(item => item.callId === callId)) return askStatusLine(app, 'ask.status.failed')
    return h(AskRecord, { app, view })
  }

  function AskRow({ app, view }) {
    const key = view === 'summary' ? 'ask.row.summary' : 'ask.status.on'
    return h('p', { className: 'dwb-ask-row' }, app.t(key))
  }

  /**
   * 挂提问记录功能：登记插件页说明、对话记录渲染器和事件定义。
   * 交互面板与输入框仍由 DSH 自己处理。
   */
  function applyAsk(app) {
    const { ctx } = app
    const uiConversation = ctx.uiConversation ?? ctx.get?.('uiConversation')
    const disposers = [mountModuleStyle('dsh-workbench-ask', ASK_CSS), mountChoiceStyle()]
    try {
      disposers.push(...registerRowConfig(ctx, 'ask', props => h(AskRow, { app, ...props })))
      disposers.push(ctx.slots.inject('conversation.chat.node', () => ctx.slots.register(
        { name: 'conversation.chat.node', key: 'dsh-workbench-ask', locale: PACKAGE_NAME },
        props => h(AskNodeView, { app, ...props }))))
      disposers.push(uiConversation.events.register(askDefinition))
    } catch (error) {
      for (const dispose of disposers.reverse()) dispose?.()
      throw error
    }
    return () => {
      for (const dispose of disposers.reverse()) dispose?.()
    }
  }

  defineFeature('ask', { zh: ASK_ZH, en: ASK_EN, mount: applyAsk })

  // ---- src/client/main.js ----
  /**
   * 客户端入口：读功能清单，按开着的行挂各功能的界面。插件页的行开关经 HMR 即时生效
   * （不用重启 DSH），所以清单变化时：少了哪一行就撤掉哪一行的界面（每个功能的挂载
   * 返回撤销函数），又出现就重新挂。重读清单的时机：页面加载、连接重置、窗口重新获得
   * 焦点（focus、visibilitychange）、插件管理的变更事件（plugin-manager/changed）。
   */

  /** 客户端要用的 DSH 服务：共用的这几个，加上各功能登记的（defineFeature），去重。 */
  const INJECT = [...new Set([
    'slots', 'locale', 'remote', 'sessions', 'uiSession',
    'remote.agentPresets', 'remote.models', 'remote.desktopFiles', 'uiSession.sessionStatus', 'sidebarRightTabs',
    ...FEATURE_INJECT,
  ])]

  /**
   * 客户端入口。
   * @param {object} ctx 客户端上下文。
   */
  function applyClient(ctx) {
    const t = registerClientCopy(ctx, PACKAGE_NAME, {
      zh: { ...SHARED_ZH, ...FEATURE_COPY.zh }, en: { ...SHARED_EN, ...FEATURE_COPY.en },
    }, 'dsh-workbench: dictionaries')
    mountStyle(ctx)
    const store = createFeatureStore()
    const app = { ctx, store, t, clock: ctx.locale.bind('chat') }
    // 窗口回到前台时并入在途的读取；连接重置、插件清单变化要求拿到新版本，在途的那一份可能是变化前的。
    const reload = () => { void store.load() }
    const refetch = () => { void store.load({ fresh: true }) }
    // 已挂的行：id → 撤销函数。清单少了就撤，撤了又出现就重挂（对齐逻辑见 features.js）。
    const mounted = new Map()
    let active = true
    const reconcile = () => {
      if (active) reconcileFeatures(mounted, id => store.has(id), FEATURE_UI, app)
    }
    ctx.effect(() => {
      const unsubscribe = store.subscribe(reconcile)
      return () => {
        active = false
        unsubscribe()
        const disposers = [...mounted.values()]
        mounted.clear()
        disposeFeatures(disposers)
      }
    }, 'dsh-workbench: feature lifecycle')
    ctx.effect(() => ctx.on('connection/reset', refetch), 'dsh-workbench: refetch features on reconnect')
    ctx.effect(() => ctx.remote.$on('plugin-manager/changed', refetch), 'dsh-workbench: refetch features on plugin changes')
    ctx.effect(() => mountWindowFocusReload(reload), 'dsh-workbench: refetch features on window focus')
    void store.load()
  }

  return { inject: INJECT, apply: applyClient }
  },
})
