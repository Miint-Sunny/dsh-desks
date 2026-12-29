/** dsh-usage-desk 的浏览器端：由 scripts/build-packs.mjs 从 src/client 生成，不要手改。 */
window.__ModuleLoader__.load({
  id: 'dsh-usage-desk',
  factory: require => {
  'use strict'
  const React = require('react')
  const ReactDOM = require('react-dom')
  const ui = require('@deepseek-ai/dsh-client-ui-primitives')
  const { createElement: h, Fragment, useState, useEffect, useMemo, useRef, useCallback, useSyncExternalStore } = React
  // ---- src/client/package.js ----
  /** 网页端用到的包名。整包用这里的值；四个台打包时，scripts/build-packs.mjs 把 PACKAGE_NAME 换成各自的包名。 */

  /** 本包的包名：词典的命名空间，也是 DSH 登记插槽时记下的模块名。 */
  const PACKAGE_NAME = 'dsh-usage-desk'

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

  // ---- src/client/context-copy.js ----
  /** 上下文页和压缩设置的 locale；数据响应只含代码与数值。 */
  const CONTEXT_ZH = {
    'context.title': '上下文',
    'context.guide': '查看当前会话的上下文构成、最近请求和压缩记录',
    'context.refresh': '刷新',
    'context.loading': '正在读取会话记录…',
    'context.error': '无法读取上下文，请重试。',
    'context.retry': '重试',
    'context.empty': '暂无模型请求',
    'context.used': '已用',
    'context.res': '工具结果',
    'context.reas': '推理',
    'context.msg': '对话消息',
    'context.comp': '压缩摘要',
    'context.sub': '子智能体回报',
    'context.other': '其他上下文注入',
    'context.mcp': 'MCP 工具定义',
    'context.builtin': '内置工具定义',
    'context.sys': '系统提示词',
    'context.mem': '记忆文件',
    'context.skill': '技能',
    'context.rt': '运行时上下文',
    'context.since': '上次请求之后',
    'context.gap': '估算差额',
    'context.reserve': '输出预留',
    'context.headroom': '压缩余量',
    'context.free': '可用空间',
    'context.idle': '空闲自动压缩',
    'context.time': '空闲时长',
    'context.off': '已关闭',
    'context.rec': '推荐',
    'context.minutes': '{n} 分钟',
    'context.hours': '{n} 小时',
    'context.warm': '缓存未过期',
    'context.cold': '缓存可能已过期，费用约 {c}',
    'context.lifeRange': '缓存约 {a} 分钟内有效，{b} 分钟后基本过期',
    'context.lifeWarm': '缓存约 {a} 分钟内有效',
    'context.lifeAtLeast': '间隔 {a} 分钟以内，缓存可能仍有效',
    'context.lifeUnknown': '间隔较长的请求样本不足，无法判断缓存有效时间。',
    'context.lifeNote.hours-days': '提供商文档注明缓存保留数小时到数天。',
    'context.lifeHead': '本机 {n} 次请求：按请求间隔统计的缓存命中',
    'context.lifeBin': '{a}–{b} 分钟',
    'context.lifeBinUnder': '{b} 分钟内',
    'context.lifeBinOver': '{a} 分钟以上',
    'context.scopeLine': '仅对当前会话生效；新会话使用设置中的默认值。',
    'context.restoreDefault': '恢复默认',
    'context.capArmed': '蓝色部分可压缩 {r}，压缩后约 {a}。{at} 压缩，费用约 {c}。',
    'context.capArmedPlain': '蓝色部分可压缩 {r}，压缩后约 {a}。{at} 压缩。',
    'context.capArmedExpired': '{at} 压缩。届时缓存可能已过期，费用约 {c}。',
    'context.capArmedCold': '{at} 压缩。届时缓存可能已过期，费用约 {c}，为缓存有效时的 {x} 倍。',
    'context.capBelow': '上下文未达到 {t}，不压缩。',
    'context.capOff': '空闲自动压缩已关闭。',
    'context.capDone': '上下文压缩完成（{at}）：{b} → {a}。',
    'context.capRunning': '运行中，不压缩。',
    'context.capApproval': '等待审批，不压缩。',
    'context.capAnswer': '等待回答，不压缩。',
    'context.capPlan': '计划待审，不压缩。',
    'context.capJob': '后台任务或子智能体运行中，不计为空闲；下一轮结束后重新判断。',
    'context.capFailed': '上下文压缩失败（{why}，{at}）。不自动重试，下一轮结束后重新判断。',
    'context.whyRate': '429',
    'context.whyTimeout': '超时',
    'context.whyError': '其他错误',
    'context.capStale': '空闲已超过设定时长，缓存可能已过期，本次不压缩。',
    'context.capSmall': '可压缩部分仅 {r}，本次不压缩。',
    'context.capExcluded': '此预设未启用空闲自动压缩。',
    'context.capSub': '子智能体不自动压缩。',
    'context.capQueued': '已排队，前面的会话压缩完成后开始。',
    'context.capCancelled': '本次压缩已取消，下一轮结束后重新判断。',
    'context.capCooldown': '遇到限流，已暂停压缩；下一轮结束后重新判断。',
    'context.capTurnFailed': '上一轮未正常结束，不压缩；下一轮结束后重新判断。',
    'context.capInactive': '此会话未打开，暂不计时。打开后从上一轮结束时间起算。',
    'context.capNoWindow': '此模型未提供上下文窗口大小，不显示百分比和官方默认压缩线。',
    'context.capDivergent': '最近一次请求的估算值与实际值偏差较大，分类和节省量未校准。',
    'context.capMedia': '{n} 项非文本内容无法可靠估算，未计入分类估算。',
    'context.capBaseline': '本次输入显著高于此前 {days} 个有请求日期的中位数 {median}（z = {z}）。',
    'context.capBaselineBelow': '本次输入显著低于此前 {days} 个有请求日期的中位数 {median}（z = {z}）。',
    'context.compacting': '正在压缩…',
    'context.cancel': '取消',
    'context.resNote': '占已用 {p}，最大 3 条共 {t}',
    'context.toolsNote': '{n} 个未调用，{t}',
    'context.toolCount': '{n} 个工具',
    'context.calls': '调用 {n} 次',
    'context.never': '未调用',
    'context.shown': '显示 {n} / {t} 项',
    'context.catalog': '技能目录 {n} 项',
    'context.loaded': '已加载的技能',
    'context.recent': '最近请求',
    'context.recentNote': '最近 {n} 个请求 · 共 {t} 个',
    'context.records': '压缩记录',
    'context.kind.idle': '空闲',
    'context.kind.auto': '自动',
    'context.kind.manual': '手动',
    'context.recordFailed': '失败',
    'context.updated': '{at} 更新，下一轮结束后刷新',
    'context.runningFoot': '运行中，本轮结束时刷新',
    'compaction.title': '压缩',
    'compaction.loading': '正在读取设置…',
    'compaction.loadError': '无法读取压缩设置，请重试。',
    'compaction.saveError': '保存失败，请重试。',
    'compaction.corrupt': '设置文件已损坏，当前显示默认值；下次保存时旧文件将重命名为 compaction.json.bad。',
    'compaction.prompt': '压缩提示词',
    'compaction.promptNote': '仅对标准模式、代码模式、全开模式生效；单次补充说明使用 /compact <说明>。',
    'compaction.promptOfficial': '官方原文',
    'compaction.promptSeven': '保留七项',
    'compaction.promptSevenHint': '目标、计划、上一步、文件、决策、问题、下一步',
    'compaction.promptCustom': '自定义',
    'compaction.promptRestore': '恢复默认文字',
    'compaction.save': '保存',
    'compaction.saved': '已保存',
    'compaction.customEmpty': '自定义提示词不能为空。',
    'compaction.defaults': '新会话的默认值',
    'compaction.defaultsNote': '在上下文页修改的空闲自动压缩设置仅对该会话生效。',
  }
  const CONTEXT_EN = {
    'context.title': 'Context',
    'context.guide': "Inspect the current session's context composition, recent requests and compaction history",
    'context.refresh': 'Refresh',
    'context.loading': 'Reading session history…',
    'context.error': 'Could not read context. Try again.',
    'context.retry': 'Retry',
    'context.empty': 'No model requests yet',
    'context.used': 'used',
    'context.res': 'Tool results',
    'context.reas': 'Reasoning',
    'context.msg': 'Messages',
    'context.comp': 'Compaction summary',
    'context.sub': 'Subagent reports',
    'context.other': 'Other context injection',
    'context.mcp': 'MCP tool definitions',
    'context.builtin': 'Built-in tool definitions',
    'context.sys': 'System prompt',
    'context.mem': 'Memory files',
    'context.skill': 'Skills',
    'context.rt': 'Runtime context',
    'context.since': 'Since last request',
    'context.gap': 'Estimate gap',
    'context.reserve': 'Output reserve',
    'context.headroom': 'Compaction headroom',
    'context.free': 'Free space',
    'context.idle': 'Auto-compact when idle',
    'context.time': 'Idle time',
    'context.off': 'Off',
    'context.rec': 'Recommended',
    'context.minutes': '{n} min',
    'context.hours': '{n} hours',
    'context.warm': 'Cache still warm',
    'context.cold': 'Cache may have expired, about {c}',
    'context.lifeRange': 'Cache valid for about {a} min, mostly expired after {b} min',
    'context.lifeWarm': 'Cache valid for about {a} min',
    'context.lifeAtLeast': 'Cache may still be valid after gaps of up to {a} min',
    'context.lifeUnknown': 'Not enough long-gap samples to tell how long the cache lasts.',
    'context.lifeNote.hours-days': ' Provider docs state the cache is kept for hours to days.',
    'context.lifeHead': '{n} requests on this computer: cache hits by request gap',
    'context.lifeBin': '{a}–{b} min',
    'context.lifeBinUnder': 'Under {b} min',
    'context.lifeBinOver': 'Over {a} min',
    'context.scopeLine': 'Applies to this session only. New sessions use the default in Settings.',
    'context.restoreDefault': 'Reset to default',
    'context.capArmed': '{r} in blue can be compacted, about {a} after. Compacts at {at}, costing about {c}.',
    'context.capArmedPlain': '{r} in blue can be compacted, about {a} after. Compacts at {at}.',
    'context.capArmedExpired': 'Compacts at {at}. The cache may have expired by then. Estimated cost: {c}.',
    'context.capArmedCold': 'Compacts at {at}. The cache may have expired by then: about {c}, {x} times the cost with a valid cache.',
    'context.capBelow': 'Context is below {t}; no compaction.',
    'context.capOff': 'Auto-compact when idle is off.',
    'context.capDone': 'Context compacted ({at}): {b} to {a}.',
    'context.capRunning': 'Running; no compaction.',
    'context.capApproval': 'Waiting for approval; no compaction.',
    'context.capAnswer': 'Waiting for answer; no compaction.',
    'context.capPlan': 'Plan awaiting review; no compaction.',
    'context.capJob': 'A background job or subagent is running, so the session is not idle. Rechecked after the next turn.',
    'context.capFailed': 'Compaction failed ({why}, {at}). Not retried; rechecked after the next turn.',
    'context.whyRate': '429',
    'context.whyTimeout': 'timed out',
    'context.whyError': 'other error',
    'context.capStale': 'Idle past the set time; the cache may have expired, so no compaction this time.',
    'context.capSmall': 'Only {r} can be compacted; no compaction this time.',
    'context.capExcluded': 'Auto-compact when idle is not enabled for this preset.',
    'context.capSub': 'Subagents are not auto-compacted.',
    'context.capQueued': 'Queued; starts after earlier sessions finish compacting.',
    'context.capCancelled': 'This compaction was canceled. Rechecked after the next turn.',
    'context.capCooldown': 'Rate limited; compaction is paused. Rechecked after the next turn.',
    'context.capTurnFailed': 'The last turn did not end normally; no compaction. Rechecked after the next turn.',
    'context.capInactive': 'This session is not open, so it is not being timed. Once opened, idle time counts from the end of the last turn.',
    'context.capNoWindow': 'This model does not provide a context window size, so percentages and the official default line are hidden.',
    'context.capDivergent': 'The estimate for the latest request differs widely from the actual value; categories and savings are not calibrated.',
    'context.capMedia': 'Non-text items excluded from the estimates: {n}.',
    'context.capBaseline': 'This input is far above the median of {median} over the previous {days} days with requests (z = {z}).',
    'context.capBaselineBelow': 'This input is far below the median of {median} over the previous {days} days with requests (z = {z}).',
    'context.compacting': 'Compacting context…',
    'context.cancel': 'Cancel',
    'context.resNote': '{p} of used, largest 3 total {t}',
    'context.toolsNote': '{n} never called, {t}',
    'context.toolCount': '{n} tools',
    'context.calls': 'Called {n} times',
    'context.never': 'Never called',
    'context.shown': 'Showing {n} of {t}',
    'context.catalog': 'Skill catalog, {n} entries',
    'context.loaded': 'Loaded skills',
    'context.recent': 'Recent requests',
    'context.recentNote': 'Last {n} of {t} requests',
    'context.records': 'Compaction history',
    'context.kind.idle': 'Idle',
    'context.kind.auto': 'Auto',
    'context.kind.manual': 'Manual',
    'context.recordFailed': 'Failed',
    'context.updated': 'Updated {at}, refreshes after the next turn ends',
    'context.runningFoot': 'Running, refreshes when this turn ends',
    'compaction.title': 'Compaction',
    'compaction.loading': 'Reading settings…',
    'compaction.loadError': 'Could not read compaction settings. Try again.',
    'compaction.saveError': 'Could not save. Try again.',
    'compaction.corrupt': 'The settings file is damaged; defaults are shown. The next save renames the old file to compaction.json.bad.',
    'compaction.prompt': 'Compaction prompt',
    'compaction.promptNote': 'Applies only to the standard, coding and full presets. For a one-off addition, use /compact <text>.',
    'compaction.promptOfficial': 'Official',
    'compaction.promptSeven': 'Keep seven items',
    'compaction.promptSevenHint': 'Goal, plan, last step, files, decisions, pitfalls, next steps',
    'compaction.promptCustom': 'Custom',
    'compaction.promptRestore': 'Reset to default text',
    'compaction.save': 'Save',
    'compaction.saved': 'Saved',
    'compaction.customEmpty': 'The custom prompt cannot be empty.',
    'compaction.defaults': 'Defaults for new sessions',
    'compaction.defaultsNote': "Auto-compact settings changed on a session's Context page apply only to that session.",
  }

  // ---- src/client/context-model.js ----
  /** 闲时压缩阈值的通用档位，独立于模型是否提供输出上限。 */
  function idleThresholds({ min, step, max }) {
    const tiers = []
    for (let tier = min; tier <= max; tier += step) tiers.push(tier)
    return tiers
  }

  // ---- src/client/context.js ----
  /** 紧凑的上下文页：用量、按会话的压缩下拉、构成表；/context 与原生 guide 共享入口，兼容 better-sidebar。 */
  const CONTEXT_INJECT = ['sidebarRight', 'resources', 'commandUi', 'uiSession']
  const CONTEXT_TAB = 'dsh-workbench-context',
    CONTEXT_PROTOCOL = 'wbcontext',
    CONTEXT_PREFIX = 'dsh-resource://wbcontext/'
  const CONTEXT_STYLE = `
  .dwb-ctx {
    --ctx-line: var(--dsw-alias-border-l2);
    --ctx-muted: var(--dsw-alias-label-tertiary);
    --ctx-second: var(--dsw-alias-label-secondary);
    --ctx-res: var(--dsw-alias-bg-layer-2);
    --ctx-track: var(--dsw-alias-interactive-bg-hover);
    height: 100%;
    overflow: auto;
    color: var(--dsw-alias-label-primary);
    font-size: 13px;
    line-height: 1.5;
    font-variant-numeric: tabular-nums;
    padding: 12px 14px;
    box-sizing: border-box;
  }
  .dwb-ctx * {
    box-sizing: border-box;
    min-width: 0;
  }
  .dwb-ctx > * {
    max-width: 560px;
  }
  .dwb-ctx p,
  .dwb-ctx h3 {
    margin: 0;
  }
  .dwb-ctx-use {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    color: var(--ctx-second);
  }
  .dwb-ctx-use b {
    color: var(--dsw-alias-label-primary);
    font-weight: 500;
    font-size: 14px;
  }
  .dwb-ctx-use > span:last-child {
    color: var(--ctx-muted);
    white-space: nowrap;
  }
  .dwb-ctx-meter {
    position: relative;
    height: 5px;
    border-radius: var(--dsw-radius-xs);
    background: var(--ctx-track);
    margin: 8px 0;
    overflow: hidden;
  }
  .dwb-ctx-fill {
    position: absolute;
    inset: 0;
    display: flex;
    gap: 1px;
  }
  .dwb-ctx-meter i {
    display: block;
    height: 100%;
    min-width: 2px;
  }
  .dwb-ctx-meter .dwb-ctx-reserved {
    position: absolute;
    top: 0;
    bottom: 0;
    right: 0;
    background: var(--ctx-res);
  }
  .dwb-ctx-meter .dwb-ctx-tick {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 1px;
    background: var(--ctx-muted);
    z-index: 1;
  }
  .dwb-ctx .is-blue {
    background: var(--dsw-alias-chart-messages);
  }
  .dwb-ctx .is-g1 {
    background: var(--dsw-alias-chart-tools);
  }
  .dwb-ctx .is-g2 {
    background: var(--dsw-alias-chart-system);
  }
  .dwb-ctx .is-dim {
    background: var(--ctx-res);
    box-shadow: inset 0 0 0 1px var(--ctx-line);
  }
  .dwb-ctx .is-hollow {
    box-shadow: inset 0 0 0 1px var(--ctx-muted);
  }
  .dwb-ctx-pick {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 30px;
  }
  .dwb-ctx-pick > span:first-child {
    color: var(--ctx-second);
  }
  .dwb-ctx-trigger {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    padding: 0 4px 0 8px;
    font: inherit;
    border: 0;
    border-radius: var(--dsw-radius-sm);
    background: var(--dsw-alias-bg-module-platform);
    color: var(--dsw-alias-label-primary);
    white-space: nowrap;
    cursor: pointer;
  }
  .dwb-ctx-value {
    color: var(--ctx-second);
    white-space: nowrap;
  }
  .dwb-ctx-trigger:focus-visible,
  .dwb-ctx-row:focus-visible,
  .dwb-ctx-link:focus-visible,
  .dwb-ctx-icon:focus-visible,
  .dwb-ctx-state button:focus-visible {
    outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
    outline-offset: 2px;
  }
  .dwb-ctx-cap {
    margin-top: 4px !important;
    font-size: 12px;
    color: var(--ctx-muted);
    line-height: 1.5;
  }
  .dwb-ctx-cap.is-warn {
    color: var(--dsw-alias-state-warn-primary);
  }
  .dwb-ctx-link {
    min-height: 0;
    height: auto;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--dsw-alias-link);
    font: inherit;
    cursor: pointer;
  }
  .dwb-ctx-table {
    margin-top: 10px;
  }
  .dwb-ctx-row {
    display: grid;
    grid-template-columns: 14px minmax(0, 1fr) auto 46px;
    column-gap: 6px;
    align-items: center;
    width: 100%;
    min-height: 24px;
    padding: 0;
    border: 0;
    border-radius: var(--dsw-radius-sm);
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
  }
  button.dwb-ctx-row {
    cursor: pointer;
  }
  button.dwb-ctx-row:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
  .dwb-ctx-sw {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    display: block;
  }
  .dwb-ctx-name {
    display: flex;
    align-items: center;
    gap: 2px;
    overflow: hidden;
    color: var(--ctx-second);
  }
  .dwb-ctx-name > span:first-child {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dwb-ctx-chev {
    flex: none;
    color: var(--ctx-muted);
    display: inline-flex;
  }
  [aria-expanded='true'] > .dwb-ctx-name .dwb-ctx-chev,
  [aria-expanded='true'] > .dwb-ctx-chev {
    transform: rotate(90deg);
  }
  .dwb-ctx-num {
    text-align: right;
    white-space: nowrap;
  }
  .dwb-ctx-per {
    text-align: right;
    color: var(--ctx-muted);
    font-size: 12px;
  }
  .dwb-ctx-note {
    margin: 0 0 2px 20px !important;
    font-size: 12px;
    line-height: 1.4;
  }
  .dwb-ctx-tail {
    margin-top: 8px;
  }
  .dwb-ctx-tail .dwb-ctx-name {
    color: var(--ctx-muted);
  }
  .dwb-ctx-tail .dwb-ctx-num {
    color: var(--ctx-second);
  }
  .dwb-ctx-kids {
    margin: 0 0 4px 20px;
    display: grid;
  }
  .dwb-ctx-kid-head {
    margin: 2px 0 !important;
    font-size: 12px;
    color: var(--ctx-muted);
  }
  .dwb-ctx-kid {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 20px;
    font-size: 12px;
    color: var(--ctx-second);
  }
  .dwb-ctx-kid > span:first-child {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dwb-ctx-kid small {
    color: var(--ctx-muted);
    font-size: 12px;
    white-space: nowrap;
  }
  .dwb-ctx-kid .dwb-ctx-num {
    margin-left: auto;
    padding-right: 52px;
  }
  .dwb-ctx-life {
    display: flex;
    align-items: flex-start;
    gap: 4px;
    width: 100%;
    min-height: 20px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--ctx-muted);
    font: inherit;
    font-size: 12px;
    text-align: left;
    cursor: pointer;
  }
  .dwb-ctx-life .dwb-ctx-chev {
    margin-top: 3px;
  }
  .dwb-ctx-life + .dwb-ctx-kids .dwb-ctx-num {
    padding-right: 0;
  }
  .dwb-ctx-group {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    min-height: 24px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--ctx-second);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .dwb-ctx-group small {
    margin-left: auto;
    padding-right: 52px;
    color: var(--ctx-muted);
    font-size: 12px;
  }
  .dwb-ctx-spark {
    display: flex;
    align-items: flex-end;
    gap: 1px;
    height: 44px;
    margin: 4px 52px 4px 0;
  }
  .dwb-ctx-spark i {
    flex: 1;
    min-width: 1px;
    background: var(--dsw-alias-chart-messages);
  }
  .dwb-ctx-foot {
    margin-top: 10px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    color: var(--ctx-muted);
    font-size: 12px;
    line-height: 1.5;
  }
  .dwb-ctx-foot p {
    overflow-wrap: anywhere;
  }
  .dwb-ctx-icon {
    flex: none;
    width: 24px;
    height: 24px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: 0;
    border-radius: var(--dsw-radius-sm);
    background: transparent;
    color: var(--ctx-muted);
    cursor: pointer;
  }
  .dwb-ctx-icon:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
  .dwb-ctx-state {
    padding: 18px 0 8px;
    display: grid;
    gap: 6px;
    justify-items: start;
    color: var(--ctx-muted);
  }
  .dwb-ctx-state h3 {
    color: var(--dsw-alias-label-primary);
    font-size: 13px;
    font-weight: 500;
  }
  `
  // 设置和上下文页的压缩菜单都只在压缩行启用时出现。
  const COMPACTION_STYLE = `
  .dwb-ctx-opt {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .dwb-ctx-opt.is-dimmed > span:first-child {
    color: var(--dsw-alias-label-tertiary);
  }
  .dwb-ctx-opt small {
    color: var(--dsw-alias-label-tertiary);
    font-size: 12px;
    line-height: 1.35;
  }
  .dwb-ctx-pill {
    flex: none;
    font-size: 12px;
    line-height: 18px;
    padding: 0 6px;
    border: 0.5px solid var(--dsw-alias-border-l4);
    border-radius: var(--dsw-radius-sm);
    color: var(--dsw-alias-label-secondary);
  }
  .dwb-cs {
    padding: 16px;
    height: 100%;
    overflow: auto;
    box-sizing: border-box;
    color: var(--dsw-alias-label-primary);
    font-size: 13px;
    line-height: 1.5;
  }
  .dwb-cs-body {
    display: grid;
    gap: 24px;
    max-width: 640px;
  }
  .dwb-cs-head {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 16px;
  }
  .dwb-cs h2,
  .dwb-cs h3,
  .dwb-cs p {
    margin: 0;
  }
  .dwb-cs h2,
  .dwb-cs h3 {
    font-size: 14px;
    font-weight: 500;
  }
  .dwb-cs section {
    display: grid;
    gap: 10px;
  }
  .dwb-cs-note {
    color: var(--dsw-alias-label-secondary);
    font-size: 12px;
  }
  .dwb-cs-notice {
    color: var(--dsw-alias-state-warn-primary);
    font-size: 12px;
  }
  .dwb-cs textarea {
    width: 100%;
    min-height: 240px;
    resize: vertical;
    font: inherit;
    font-size: 12px;
    line-height: 1.5;
    color: var(--dsw-alias-label-primary);
    background: var(--dsw-alias-bg-layer-1);
    border: 0.5px solid var(--dsw-alias-border-l4);
    border-radius: var(--dsw-radius-sm);
    padding: 8px;
    box-sizing: border-box;
  }
  .dwb-cs-actions {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .dwb-cs-actions span {
    margin-left: auto;
    color: var(--dsw-alias-label-secondary);
    font-size: 12px;
  }
  `
  const CONTEXT_BLUE = ['res', 'reas', 'msg', 'comp', 'sub', 'other'],
    CONTEXT_TOOLS = ['mcp', 'builtin'],
    CONTEXT_FIXED = ['sys', 'mem', 'skill', 'rt']
  const contextTokens = (value) => {
    if (value === null || value === undefined) return '—'
    const n = Math.round(value)
    const scaled = (c) => (c >= 100 ? String(Math.round(c)) : String(Math.round(c * 10) / 10))
    if (Math.abs(n) < 1e3) return String(n)
    if (Math.abs(n) < 1e6) return `${scaled(n / 1e3)}K`
    return `${scaled(n / 1e6)}M`
  }
  const contextPercent = (value, window) => (window ? `${((value / window) * 100).toFixed(1)}%` : '')
  function contextMoney(value, cur) {
    const symbol = cur === 'USD' ? '$' : cur === 'CNY' ? '¥' : undefined
    if (symbol === undefined) return null
    return value < 0.005 ? `<${symbol}0.01` : symbol + (value < 10 ? value.toFixed(2) : value.toFixed(1))
  }
  const contextHourMinute = (time) => {
    const date = new Date(time)
    return [date.getHours(), date.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':')
  }
  /** 只解析本功能的会话资源；guide 页由所在会话决定。 */
  function contextAddressSession(address, fallback) {
    if (!address?.startsWith(CONTEXT_PREFIX)) return fallback
    try {
      const id = decodeURIComponent(address.slice(CONTEXT_PREFIX.length))
      return /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id) ? id : undefined
    } catch {
      return undefined
    }
  }
  /** 右对齐的小下拉，官方 ui.Menu。不能改时只显示值，不画箭头。 */
  function ContextSelect({ label, value, valueLabel, options, onChange, disabled = false }) {
    const [open, setOpen] = useState(false)
    const id = React.useId()
    if (disabled) return h('div', { className: 'dwb-ctx-pick' }, h('span', null, label), h('span', { className: 'dwb-ctx-value' }, valueLabel))
    return h(
      'div',
      { className: 'dwb-ctx-pick' },
      h('span', { id }, label),
      h(ui.Menu, {
        open,
        onClose: () => setOpen(false),
        items: options,
        selectedId: value,
        onSelect: (next) => {
          setOpen(false)
          onChange(next)
        },
        portal: true,
        autoFocus: true,
        align: 'end',
        anchor: h(
          'button',
          {
            type: 'button',
            className: 'dwb-ctx-trigger',
            'aria-labelledby': id,
            'aria-haspopup': 'menu',
            'aria-expanded': open,
            onClick: () => setOpen((current) => !current),
          },
          h('span', null, valueLabel),
          h(ui.IconChevronDownOutlineRegular, { size: 14 }),
        ),
      }),
    )
  }
  function contextOption(id, label, { hint, rec, dimmed, pc, t } = {}) {
    return {
      id,
      label: h(
        'span',
        { className: `dwb-ctx-opt${dimmed ? ' is-dimmed' : ''}` },
        h('span', null, label),
        pc ? h('small', null, pc) : null,
        rec ? h('span', { className: 'dwb-ctx-pill' }, t('context.rec')) : null,
        hint ? h('small', null, hint) : null,
      ),
    }
  }
  /** 可以点开的一块。Esc 收起。 */
  function ContextDisclosure({ button, children, startOpen = false }) {
    const [open, setOpen] = useState(startOpen)
    return h(
      Fragment,
      null,
      button({
        'aria-expanded': open,
        onClick: () => setOpen((value) => !value),
        onKeyDown: (event) => {
          if (event.key === 'Escape' && open) {
            event.stopPropagation()
            setOpen(false)
          }
        },
      }),
      open ? children : null,
    )
  }
  const contextChevron = () =>
    h(
      'span',
      { className: 'dwb-ctx-chev', 'aria-hidden': true },
      h(ui.IconChevronRightOutlineRegular, { size: 12 }),
    )
  function ContextRow({ swatch, label, value, window, note, kids }) {
    const cells = (extra) => [
      h('span', { className: `dwb-ctx-sw${swatch ? ` is-${swatch}` : ''}`, key: 's' }),
      h(
        'span',
        { className: 'dwb-ctx-name', key: 'n' },
        h('span', null, label),
        extra ? contextChevron() : null,
      ),
      h('span', { className: 'dwb-ctx-num', key: 'v' }, contextTokens(value)),
      h('span', { className: 'dwb-ctx-per', key: 'p' }, window ? contextPercent(value, window) : '—'),
    ]
    const noteLine = note ? h('p', { className: 'dwb-ctx-note' }, note) : null
    if (!kids) return h(Fragment, null, h('div', { className: 'dwb-ctx-row' }, ...cells(false)), noteLine)
    return h(
      ContextDisclosure,
      {
        button: (props) =>
          h(
            Fragment,
            null,
            h('button', { type: 'button', className: 'dwb-ctx-row', ...props }, ...cells(true)),
            noteLine,
          ),
      },
      h('div', { className: 'dwb-ctx-kids' }, kids),
    )
  }
  const contextKid = (label, value, small) =>
    h(
      'div',
      { className: 'dwb-ctx-kid', key: label },
      h('span', null, label),
      small ? h('small', null, small) : null,
      value === undefined ? null : h('span', { className: 'dwb-ctx-num' }, value),
    )
  function contextExpansion(key, data, t) {
    const calls = (n) => (n === 0 ? t('context.never') : t('context.calls', { n }))
    // 子行是原始估算，按这一行的比例换算，加起来才和这一行对得上。
    const scaled = (n) => contextTokens(Math.round(n * data.display.ratio))
    if (key === 'res' && data.results.rows.length)
      return [
        h('p', { className: 'dwb-ctx-kid-head', key: 'h' }, t('context.shown', { n: data.results.rows.length, t: data.results.total })),
        ...data.results.rows.map((row) => h('div', { className: 'dwb-ctx-kid', key: row.seq }, h('span', null, row.tool ?? '—'), h('span', { className: 'dwb-ctx-num' }, scaled(row.tokens)))),
      ]
    if (key === 'mcp' && data.groups.mcp.length)
      return data.groups.mcp.map((group) =>
        h(
          ContextDisclosure,
          {
            key: group.server,
            button: (props) =>
              h(
                'button',
                { type: 'button', className: 'dwb-ctx-group', ...props },
                contextChevron(),
                h('span', null, group.server),
                h('small', null, `${t('context.toolCount', { n: group.tools })} · ${scaled(group.tokens)}`),
              ),
          },
          h(
            'div',
            { className: 'dwb-ctx-kids' },
            group.rows.map((row) => contextKid(row.name.split('__').slice(2).join('__') || row.name, scaled(row.tokens), calls(row.calls))),
          ),
        ),
      )
    if (key === 'builtin' && data.groups.builtin.length)
      return data.groups.builtin.map((row) => contextKid(row.name, scaled(row.tokens), calls(row.calls)))
    if (key === 'skill' && (data.groups.skills.catalog || data.groups.skills.loaded.length))
      return [
        h('p', { className: 'dwb-ctx-kid-head', key: 'h' }, t('context.catalog', { n: data.groups.skills.catalog })),
        ...(data.groups.skills.loaded.length ? [h('p', { className: 'dwb-ctx-kid-head', key: 'l' }, t('context.loaded')), ...data.groups.skills.loaded.map((name) => contextKid(name))] : []),
      ]
    if (key === 'mem' && data.groups.memory.length)
      return data.groups.memory.map((path) => contextKid(path.split(/[\\/]/).slice(-2).join('/')))
    return null
  }
  function contextCaption({ comp, data, reducible, after, cost, status, t, onCancel }) {
    const lines = []
    const add = (text, warn, action) =>
      lines.push(
        h(
          'p',
          { className: `dwb-ctx-cap${warn ? ' is-warn' : ''}`, key: lines.length },
          text,
          action ? ' ' : null,
          action ? h('button', { type: 'button', className: 'dwb-ctx-link', onClick: action.run }, action.label) : null,
        ),
      )
    const runtime = comp?.runtime
    const settings = comp?.settings
    if (comp) {
      const state = runtime?.state
      const inactive = comp.live === false
      if (status?.pendingInteraction?.kind === 'approval') add(t('context.capApproval'))
      else if (status?.pendingInteraction?.kind === 'question') add(t('context.capAnswer'))
      else if (status?.pendingInteraction?.kind === 'plan-review') add(t('context.capPlan'))
      else if (state === 'running' || status?.running) add(t('context.capRunning'))
      else if (state === 'compacting') add(t('context.compacting'), false, { label: t('context.cancel'), run: onCancel })
      else if (state === 'queued') add(t('context.capQueued'))
      else if (state === 'armed') {
        const at = contextHourMinute(runtime.dueAt)
        const minutes = settings.idleMinutes
        if (cost && comp.life?.goneAfter != null && minutes >= comp.life.goneAfter) {
          const x = cost.warm > 0 ? Math.round(cost.cold / cost.warm * 10) / 10 : 0
          add(t(x > 1 ? 'context.capArmedCold' : 'context.capArmedExpired', { at, c: contextMoney(cost.cold, cost.cur), x }), true)
        }
        else if (cost) add(t('context.capArmed', { r: contextTokens(reducible), a: contextTokens(after), at, c: contextMoney(cost.warm, cost.cur) }))
        else add(t('context.capArmedPlain', { r: contextTokens(reducible), a: contextTokens(after), at }))
      } else if (state === 'done') add(t('context.capDone', { at: contextHourMinute(runtime.at), b: contextTokens(runtime.before), a: contextTokens(runtime.after) }))
      else if (state === 'failed') add(t('context.capFailed', { why: t(runtime.code === 'rate' ? 'context.whyRate' : runtime.code === 'timeout' ? 'context.whyTimeout' : 'context.whyError'), at: contextHourMinute(runtime.at) }), true)
      else if (state === 'stale') add(t('context.capStale'))
      else if (state === 'cancelled') add(t('context.capCancelled'))
      else if (state === 'cooldown') add(t('context.capCooldown'))
      else if (state === 'turn-failed') add(t('context.capTurnFailed'))
      else if (state === 'activity') add(t('context.capJob'))
      else if (state === 'small') add(t('context.capSmall', { r: contextTokens(reducible) }))
      else if (state === 'below') add(t('context.capBelow', { t: contextTokens(settings.idle) }))
      else if (state === 'excluded' || comp.excluded) add(t('context.capExcluded'))
      else if (state === 'subagent' || comp.subagent) add(t('context.capSub'))
      else if (inactive && settings.idle !== null) add(t('context.capInactive'))
      else add(t('context.capOff'))
    }
    if (data.pressure.window == null) add(t('context.capNoWindow'))
    if (data.lastRequest?.calibration === 'divergent') add(t('context.capDivergent'))
    if (data.current.unknownMedia) add(t('context.capMedia', { n: data.current.unknownMedia }))
    if (data.baseline.available && data.baseline.anomaly) {
      const key = data.lastRequest.actual < data.baseline.median ? 'context.capBaselineBelow' : 'context.capBaseline'
      add(t(key, { days: data.baseline.days, median: contextTokens(data.baseline.median), z: data.baseline.z == null ? '—' : data.baseline.z.toFixed(1) }), true)
    }
    return lines
  }
  function watchContextVisibility(listener) {
    document.addEventListener('visibilitychange', listener)
    return () => document.removeEventListener('visibilitychange', listener)
  }
  function ContextPanel({ sessionId, useTabInfo, app }) {
    const { tab } = useTabInfo(),
      t = app.t
    const addressed = contextAddressSession(tab.contentId, sessionId)
    const foreground = useSyncExternalStore(watchContextVisibility, () => document.visibilityState !== 'hidden')
    const visible = foreground && tab.visible !== false
    const compactionEnabled = useSyncExternalStore(app.store.subscribe, () => app.store.has('compaction'))
    const [snapshot, setData] = useState(null),
      [compState, setComp] = useState(null),
      [error, setError] = useState(false),
      [loading, setLoading] = useState(true),
      [revision, refresh] = useState(0),
      [readAt, setReadAt] = useState(null),
      [status, setStatus] = useState(null),
      [saveFailed, setSaveFailed] = useState(false)
    const compTicket = useRef(0)
    const comp = compactionEnabled && compState?.id === addressed ? compState.value : null
    const data = snapshot?.sessionId === addressed ? snapshot : null
    const provider = data?.provider ?? data?.lastRequest?.provider
    const query = useCallback(
      (id, route) => `/api/dsh-workbench.compaction?sessionId=${encodeURIComponent(id)}${route ? `&provider=${encodeURIComponent(route)}` : ''}`,
      [],
    )
    useEffect(() => {
      if (!visible) { setLoading(true); return }
      if (!addressed) {
        setError(true)
        setLoading(false)
        return
      }
      const controller = new AbortController()
      setLoading(true)
      setError(false)
      let current = true
      fetch(`/api/dsh-workbench.context?sessionId=${encodeURIComponent(addressed)}`, { signal: controller.signal })
        .then(async (r) => {
          if (!r.ok) throw new Error('context read')
          return r.json()
        })
        .then((value) => {
          if (!current) return
          setData(value)
          setReadAt(Date.now())
        })
        .catch(() => {
          if (current && !controller.signal.aborted) setError(true)
        })
        .finally(() => {
          if (current) setLoading(false)
        })
      return () => {
        current = false
        controller.abort()
      }
    }, [addressed, revision, visible])
    // 压缩行可以单独启停。切换时只更新压缩控件，不重读会话。
    useEffect(() => {
      const read = ++compTicket.current
      if (!compactionEnabled) {
        setComp(null)
        setSaveFailed(false)
        return
      }
      if (!visible || !data || loading || error) return
      const controller = new AbortController()
      fetch(query(addressed, provider), { signal: controller.signal })
        .then(response => response.ok ? response.json() : null)
        .then(value => {
          if (!controller.signal.aborted && read === compTicket.current) setComp({ id: addressed, value })
        })
        .catch(() => {
          if (!controller.signal.aborted && read === compTicket.current) setError(true)
        })
      return () => controller.abort()
    }, [compactionEnabled, visible, data, loading, error, addressed, provider, query])
    // 这个会话从运行变空闲时刷新一次。不轮询。
    useEffect(() => {
      const source = app.ctx.uiSession?.sessionStatus
      if (!source || !addressed) return
      let running = source.getSnapshot().get(addressed)?.running === true
      setStatus(source.getSnapshot().get(addressed) ?? null)
      return source.subscribe(() => {
        const next = source.getSnapshot().get(addressed) ?? null
        setStatus(next)
        const nextRunning = next?.running === true
        if (running && !nextRunning) refresh((x) => x + 1)
        running = nextRunning
      })
    }, [addressed, app])
    // 等着压或正在压时，只在这两种状态下接着读：到点读，压的时候隔 2 秒读，结束或读失败就停。
    // 依赖 comp 本身：每读回一次都是新对象，状态没变也会按它再安排下一次。
    const runtimeState = comp?.runtime?.state
    const dueAt = comp?.runtime?.dueAt
    useEffect(() => {
      if (!visible || !addressed) return
      const waiting = runtimeState === 'compacting' || runtimeState === 'queued'
      if (!waiting && runtimeState !== 'armed') return
      let live = true
      const delay = waiting ? 2000 : Math.max(1000, dueAt - Date.now() + 1000)
      const timer = setTimeout(async () => {
        const read = compTicket.current
        const response = await fetch(query(addressed, provider)).catch(() => null)
        if (!live || !response?.ok) return
        const next = await response.json()
        if (!live || read !== compTicket.current) return
        setComp({ id: addressed, value: next })
        if (next.runtime?.state === 'done') refresh((x) => x + 1)
      }, delay)
      return () => {
        live = false
        clearTimeout(timer)
      }
    }, [comp, addressed, provider, visible, query])
    const post = async (body) => {
      const mine = ++compTicket.current
      const response = await fetch('/api/dsh-workbench.compaction', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: addressed, ...(provider ? { provider } : {}), ...body }),
      }).catch(() => null)
      const value = response?.ok ? await response.json().catch(() => null) : null
      if (mine !== compTicket.current) return
      setSaveFailed(!value)
      if (value) setComp({ id: addressed, value })
    }
    const foot = (route) =>
      h(
        'footer',
        { className: 'dwb-ctx-foot' },
        h(
          'div',
          null,
          route ? h('p', null, route) : null,
          h('p', null, status?.running ? t('context.runningFoot') : readAt ? t('context.updated', { at: contextHourMinute(readAt) }) : ''),
        ),
        h(
          'button',
          { type: 'button', className: 'dwb-ctx-icon', 'aria-label': t('context.refresh'), disabled: loading, onClick: () => refresh((x) => x + 1) },
          h(ui.IconRefreshOutlineRegular, { size: 14 }),
        ),
      )
    let body
    if (error)
      body = h(
        'div',
        { className: 'dwb-ctx-state', role: 'alert' },
        h('p', null, t('context.error')),
        h(ui.Button, { variant: 'secondary', onClick: () => refresh((x) => x + 1) }, t('context.retry')),
      )
    else if (!data) body = h('p', { role: 'status' }, t('context.loading'))
    else {
      const window = data.pressure.window
      const used = data.pressure.used ?? 0
      const parts = data.display.parts
      const allowed = comp ? comp.allowed ?? comp.presets.includes(data.preset ?? comp.defaultPreset) : false
      const subagent = comp ? (comp.root === null ? data.origin === 'subagent' : !comp.root) : false
      const compView = comp ? { ...comp, excluded: !allowed && !subagent, subagent } : null
      // 输出预留和余量由宿主按官方公式算好。会话没有加载或停用闲时压缩时，用按默认策略算的一份，不画压缩线。
      const line = comp?.official?.official ?? null
      const { reserve, headroom, quote = 0 } = comp?.official ?? data.threshold
      const settings = comp?.settings
      const reducible = data.display.reducible
      // 摘要按 2000 个 Token 估算；DSH 0.4 另外留下最近的对话原文，不超过现有的对话文字和官方上限。
      const after = Math.max(0, used - reducible) + 2000 + Math.min(quote, parts.msg)
      const cost = comp?.estimate === undefined ? data.estimate : comp.estimate
      const blue = CONTEXT_BLUE.reduce((n, k) => n + parts[k], 0) + data.display.since
      const g1 = CONTEXT_TOOLS.reduce((n, k) => n + parts[k], 0)
      const g2 = CONTEXT_FIXED.reduce((n, k) => n + parts[k], 0)
      const width = (value) => `${window ? ((value / window) * 100).toFixed(2) : 0}%`
      const meter = window
        ? h(
            'div',
            { className: 'dwb-ctx-meter', 'aria-hidden': true },
            line !== null ? h('span', { className: 'dwb-ctx-reserved', style: { left: width(line) } }) : null,
            settings?.idle ? h('span', { className: 'dwb-ctx-tick', style: { left: width(settings.idle) } }) : null,
            h(
              'span',
              { className: 'dwb-ctx-fill' },
              blue > 0 ? h('i', { className: 'is-blue', style: { width: width(blue) } }) : null,
              g1 > 0 ? h('i', { className: 'is-g1', style: { width: width(g1) } }) : null,
              g2 > 0 ? h('i', { className: 'is-g2', style: { width: width(g2) } }) : null,
            ),
          )
        : null
      const pickers = (() => {
        if (!comp || subagent) return null
        const disabled = !allowed
        const tiers = idleThresholds({ min: comp.tiers.min, step: comp.tiers.step, max: window ? Math.min(700_000, window) : 700_000 })
        const idleOptions = [
          contextOption('off', t('context.off'), { t }),
          ...tiers.map((tier) => contextOption(String(tier), contextTokens(tier), { t, rec: tier === 300_000, pc: window ? `${Math.round((tier / window) * 100)}%` : undefined })),
        ]
        const life = comp.life
        const timeHint = (minutes) => {
          if (!life?.known) return {}
          if (life.goneAfter !== null && minutes >= life.goneAfter) return { dimmed: true, hint: cost ? t('context.cold', { c: contextMoney(cost.cold, cost.cur) }) : undefined }
          if (life.warmAtLeast !== null && minutes <= life.warmAtLeast) return { hint: t('context.warm') }
          return {}
        }
        const minutesLabel = (minutes) => (minutes < 60 ? t('context.minutes', { n: minutes }) : t('context.hours', { n: minutes / 60 }))
        const timeOptions = comp.idleMinutes.map((minutes) => contextOption(String(minutes), minutesLabel(minutes), { t, rec: minutes === 30, ...timeHint(minutes) }))
        const set = (key) => (next) => post({ set: { [key]: next === 'off' ? null : Number(next) } })
        const lifeLine = (() => {
          if (settings.idle === null) return null
          const note = comp.note ? t(`context.lifeNote.${comp.note}`) : ''
          if (!life?.known) return h('p', { className: 'dwb-ctx-cap' }, `${t('context.lifeUnknown')}${note}`)
          const text =
            life.warmUntil !== null && life.goneAfter !== null
              ? t('context.lifeRange', { a: life.warmUntil, b: life.goneAfter })
              : life.warmUntil !== null
                ? t('context.lifeWarm', { a: life.warmUntil })
                : t('context.lifeAtLeast', { a: life.warmAtLeast })
          return h(
            ContextDisclosure,
            {
              button: (props) =>
                h('button', { type: 'button', className: 'dwb-ctx-life', ...props }, contextChevron(), h('span', null, text)),
            },
            h(
              'div',
              { className: 'dwb-ctx-kids' },
              h('p', { className: 'dwb-ctx-kid-head' }, t('context.lifeHead', { n: life.n.toLocaleString() })),
              life.bins.map((bin) =>
                contextKid(
                  bin.from === 0 ? t('context.lifeBinUnder', { b: bin.to }) : bin.to === null ? t('context.lifeBinOver', { a: bin.from }) : t('context.lifeBin', { a: bin.from, b: bin.to }),
                  `${bin.hit} / ${bin.n}`,
                ),
              ),
            ),
          )
        })()
        return h(
          Fragment,
          null,
          h(ContextSelect, {
            label: t('context.idle'),
            value: settings.idle === null ? 'off' : String(settings.idle),
            valueLabel: settings.idle === null ? t('context.off') : contextTokens(settings.idle),
            options: idleOptions,
            onChange: set('idle'),
            disabled,
          }),
          settings.idle === null
            ? null
            : h(ContextSelect, {
                label: t('context.time'),
                value: String(settings.idleMinutes),
                valueLabel: minutesLabel(settings.idleMinutes),
                options: timeOptions,
                onChange: set('idleMinutes'),
                disabled,
              }),
          lifeLine,
          settings.overridden
            ? h(
                'p',
                { className: 'dwb-ctx-cap' },
                t('context.scopeLine'),
                ' ',
                h('button', { type: 'button', className: 'dwb-ctx-link', onClick: () => post({ reset: true }) }, t('context.restoreDefault')),
              )
            : null,
        )
      })()
      const captions = contextCaption({ comp: compView, data, reducible, after, cost, status, t, onCancel: () => post({ cancel: true }) })
      const rows = Object.entries(parts)
        .filter(([, value]) => value > 0.5)
        .sort((a, b) => b[1] - a[1])
      const swatchOf = (key) => (CONTEXT_BLUE.includes(key) ? 'blue' : CONTEXT_TOOLS.includes(key) ? 'g1' : 'g2')
      const noteOf = (key) => {
        if (key === 'res' && data.findings.resultsPriority) {
          const top = data.results.rows.slice(0, 3).reduce((n, row) => n + row.tokens, 0)
          return t('context.resNote', { p: `${Math.round((parts.res / Math.max(1, used)) * 100)}%`, t: contextTokens(Math.round(top * data.display.ratio)) })
        }
        if ((key === 'mcp' || (key === 'builtin' && !parts.mcp)) && data.findings.toolsPriority && data.display.unused[key].n > 0)
          return t('context.toolsNote', { n: data.display.unused[key].n, t: contextTokens(data.display.unused[key].tokens) })
        return null
      }
      const free = window ? Math.max(0, window - used - (reserve ?? 0) - (headroom ?? 0)) : null
      const maxHistory = Math.max(1, ...data.history.map((x) => x.input))
      const table = h(
        'div',
        { className: 'dwb-ctx-table' },
        rows.map(([key, value]) =>
          h(ContextRow, { key, swatch: swatchOf(key), label: t(`context.${key}`), value, window, note: noteOf(key), kids: contextExpansion(key, data, t) }),
        ),
        data.display.since > 0 ? h(ContextRow, { key: 'since', swatch: 'blue', label: t('context.since'), value: data.display.since, window }) : null,
        data.display.gap !== null ? h(ContextRow, { key: 'gap', swatch: 'hollow', label: t('context.gap'), value: data.display.gap, window }) : null,
        window
          ? h(
              'div',
              { className: 'dwb-ctx-tail' },
              reserve ? h(ContextRow, { swatch: 'dim', label: t('context.reserve'), value: reserve, window }) : null,
              headroom ? h(ContextRow, { swatch: 'dim', label: t('context.headroom'), value: headroom, window }) : null,
              h(ContextRow, { label: t('context.free'), value: free, window }),
            )
          : null,
      )
      const empty = !data.lastRequest && data.current.raw === 0
      body = h(
        Fragment,
        null,
        h(
          'div',
          { className: 'dwb-ctx-use' },
          data.pressure.percent === null ? h('b', null, `~${contextTokens(used)}`) : h('span', null, h('b', null, `${data.pressure.percent}%`), ` ${t('context.used')}`),
          window ? h('span', null, `~${contextTokens(used)} / ${contextTokens(window)}`) : null,
        ),
        meter,
        pickers,
        comp && saveFailed ? h('p', { className: 'dwb-ctx-cap is-warn', role: 'alert' }, t('compaction.saveError')) : null,
        captions,
        empty
          ? h('div', { className: 'dwb-ctx-state' }, h('h3', null, t('context.empty')))
          : table,
        data.history.length
          ? h(
              ContextDisclosure,
              {
                button: (props) =>
                  h('button', { type: 'button', className: 'dwb-ctx-group', ...props }, contextChevron(), h('span', null, t('context.recent')), h('small', null, data.history.length)),
              },
              h(
                'div',
                { className: 'dwb-ctx-kids' },
                h('p', { className: 'dwb-ctx-kid-head' }, t('context.recentNote', { n: data.history.length, t: data.historyTotal })),
                h('div', { className: 'dwb-ctx-spark', 'aria-hidden': true }, data.history.map((x) => h('i', { key: x.seq, style: { height: `${(x.input / maxHistory) * 100}%` } }))),
              ),
            )
          : null,
        data.records.length
          ? h(
              ContextDisclosure,
              {
                button: (props) =>
                  h('button', { type: 'button', className: 'dwb-ctx-group', ...props }, contextChevron(), h('span', null, t('context.records')), h('small', null, data.records.length)),
              },
              h(
                'div',
                { className: 'dwb-ctx-kids' },
                data.records.map((record, i) =>
                  h(
                    'div',
                    { className: 'dwb-ctx-kid', key: i },
                    h('span', null, workbenchClock(record.at, app.clock)),
                    h('small', null, record.ok ? t(`context.kind.${record.kind}`) : `${t(`context.kind.${record.kind}`)} · ${t('context.recordFailed')}`),
                    h('span', { className: 'dwb-ctx-num' }, [record.before != null && record.after != null ? `${contextTokens(record.before)} → ${contextTokens(record.after)}` : null, record.cost != null ? contextMoney(record.cost, record.cur) : null].filter(Boolean).join(' · ') || '—'),
                  ),
                ),
              ),
            )
          : null,
        foot([data.provider, data.model].filter(Boolean).join(' / ')),
      )
    }
    return h('div', { className: 'dwb-ctx', 'aria-busy': loading }, body)
  }
  /** 设置里的「压缩」：压缩提示词（默认官方原文，可以改全文）和新会话的默认。 */
  function CompactionSettings({ app }) {
    const t = app.t
    const [data, setData] = useState(null),
      [error, setError] = useState(null),
      [draft, setDraft] = useState(''),
      [editCustom, setEditCustom] = useState(false),
      [saved, setSaved] = useState(false),
      [revision, reload] = useState(0)
    const ticket = useRef(0)
    const locale = t('compaction.title') === 'Compaction' ? 'en' : 'zh'
    useEffect(() => {
      const controller = new AbortController()
      const read = ++ticket.current
      fetch('/api/dsh-workbench.compaction.settings', { signal: controller.signal })
        .then((r) => {
          if (!r.ok) throw new Error('read')
          return r.json()
        })
        .then((value) => {
          if (controller.signal.aborted || read !== ticket.current) return
          setData(value)
          setDraft(value.prompt.custom || value.seven[locale])
          setError(null)
        })
        .catch(() => {
          if (!controller.signal.aborted) setError(t('compaction.loadError'))
        })
      return () => controller.abort()
    }, [revision, locale, t])
    const save = async (body) => {
      const mine = ++ticket.current
      setSaved(false)
      const response = await fetch('/api/dsh-workbench.compaction.settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
      const value = response?.ok ? await response.json().catch(() => null) : null
      if (mine !== ticket.current) return false
      if (!value) {
        setError(t('compaction.saveError'))
        return false
      }
      setData(value)
      setError(null)
      return true
    }
    const head = h('header', { className: 'dwb-cs-head' }, h(ui.IconCompactOutlineRegular, { size: 16 }), h('h2', null, t('compaction.title')))
    if (!data)
      return h(
        'div',
        { className: 'dwb-cs' },
        head,
        error
          ? h('div', { role: 'alert' }, h('p', { className: 'dwb-cs-notice' }, error), h(ui.Button, { variant: 'secondary', onClick: () => reload((x) => x + 1) }, t('context.retry')))
          : h('p', { role: 'status' }, t('compaction.loading')),
      )
    const selection = editCustom ? 'custom' : data.prompt.selection
    const tiers = idleThresholds({ min: data.tiers.min, step: data.tiers.step, max: 700_000 })
    const tierOptions = (rec) => tiers.map((tier) => contextOption(String(tier), contextTokens(tier), { t, rec: tier === rec }))
    const minutesLabel = (minutes) => (minutes < 60 ? t('context.minutes', { n: minutes }) : t('context.hours', { n: minutes / 60 }))
    const trimmed = draft.trim()
    const dirty = draft !== data.prompt.custom || selection !== data.prompt.selection
    const defaults = data.defaults
    const setDefault = (key) => (next) => save({ defaults: { [key]: next === 'off' ? null : Number(next) } })
    return h(
      'div',
      { className: 'dwb-cs' },
      head,
      h(
        'div',
        { className: 'dwb-cs-body' },
        data.reason === 'corrupt' ? h('p', { className: 'dwb-cs-notice', role: 'status' }, t('compaction.corrupt')) : null,
        error ? h('p', { className: 'dwb-cs-notice', role: 'alert' }, error) : null,
        h(
          'section',
          null,
          h(WorkbenchSelect, {
            label: t('compaction.prompt'),
            value: selection,
            options: [
              { id: 'official', label: t('compaction.promptOfficial') },
              contextOption('seven', t('compaction.promptSeven'), { t, hint: t('compaction.promptSevenHint') }),
              { id: 'custom', label: t('compaction.promptCustom') },
            ],
            onChange: (next) => {
              setSaved(false)
              setEditCustom(next === 'custom')
              if (next === 'custom' && !data.prompt.custom.trim()) return
              void save({ prompt: { selection: next, locale } })
            },
          }),
          h('p', { className: 'dwb-cs-note' }, t('compaction.promptNote')),
          selection === 'custom'
            ? h(
                Fragment,
                null,
                h('textarea', {
                  'aria-label': t('compaction.prompt'),
                  value: draft,
                  onChange: (event) => {
                    setDraft(event.target.value)
                    setSaved(false)
                  },
                }),
                h(
                  'div',
                  { className: 'dwb-cs-actions' },
                  h(
                    ui.Button,
                    {
                      variant: 'secondary',
                      disabled: !dirty || trimmed === '',
                      onClick: async () => {
                        if (await save({ prompt: { selection: 'custom', custom: draft, locale } })) setSaved(true)
                      },
                    },
                    t('compaction.save'),
                  ),
                  h(
                    ui.Button,
                    {
                      variant: 'ghost',
                      onClick: () => {
                        setDraft(data.seven[locale])
                        setSaved(false)
                      },
                    },
                    t('compaction.promptRestore'),
                  ),
                  trimmed === '' ? h('span', null, t('compaction.customEmpty')) : saved && !dirty ? h('span', { role: 'status' }, t('compaction.saved')) : null,
                ),
              )
            : null,
        ),
        h(
          'section',
          null,
          h('h3', null, t('compaction.defaults')),
          h('p', { className: 'dwb-cs-note' }, t('compaction.defaultsNote')),
          h(WorkbenchSelect, { label: t('context.idle'), value: defaults.idle === null ? 'off' : String(defaults.idle), options: [{ id: 'off', label: t('context.off') }, ...tierOptions(300_000)], onChange: setDefault('idle') }),
          h(WorkbenchSelect, {
            label: t('context.time'),
            value: String(defaults.idleMinutes),
            options: data.idleMinutes.map((minutes) => contextOption(String(minutes), minutesLabel(minutes), { t, rec: minutes === 30 })),
            onChange: setDefault('idleMinutes'),
          }),
        ),
      ),
    )
  }
  /** 这一行（dsh-workbench-compaction）开着时才有的设置页。 */
  function applyCompactionSettings(app) {
    const { ctx, t } = app,
      disposers = [],
      keep = (d) => disposers.push(d)
    keep(mountModuleStyle('dsh-workbench-compaction', COMPACTION_STYLE))
    keep(
      ctx.slots.inject('settings.section', () =>
        ctx.slots.register(
          { name: 'settings.section', id: 'dsh-workbench-compaction', order: 25, label: () => t('compaction.title'), locale: PACKAGE_NAME },
          (props) => h(CompactionSettings, { ...props, app }),
        ),
      ),
    )
    keep(
      ctx.slots.inject('settings.section.icon', () =>
        ctx.slots.register({ name: 'settings.section.icon', id: 'dsh-workbench-compaction' }, (props) => h(ui.IconCompactOutlineRegular, props)),
      ),
    )
    return () => {
      for (const dispose of disposers.reverse()) dispose()
    }
  }
  function applyContext(app) {
    const { ctx, t } = app,
      disposers = [],
      keep = (d) => disposers.push(d)
    keep(mountModuleStyle('dsh-workbench-context', CONTEXT_STYLE))
    keep(
      ctx.effect(
        () =>
          ctx.resources.register({
            protocol: CONTEXT_PROTOCOL,
            async *open(address, { signal }) {
              if (!contextAddressSession(address)) throw new Error('Invalid context address')
              yield { ok: true, value: { address } }
              if (!signal.aborted)
                await new Promise((resolve) =>
                  signal.addEventListener('abort', resolve, { once: true }),
                )
            },
          }),
        'workbench context resource',
      ),
    )
    keep(
      ctx.effect(
        () =>
          ctx.sidebarRightTabs.register({
            id: CONTEXT_TAB,
            kind: CONTEXT_PROTOCOL,
            patterns: [CONTEXT_PREFIX + '**'],
            priority: 'extension',
            title: () => t('context.title'),
            guide: [
              {
                id: 'context',
                order: 55,
                title: () => t('context.title'),
                description: () => t('context.guide'),
                icon: (props) => h(ui.IconContextInjectionOutlineRegular, props),
              },
            ],
          }),
        'workbench context tab',
      ),
    )
    keep(
      ctx.effect(
        () =>
          ctx.slots.inject('sidebar.right.pane.tab', () =>
            ctx.slots.register(
              { name: 'sidebar.right.pane.tab', key: CONTEXT_TAB, locale: PACKAGE_NAME },
              (props) => h(ContextPanel, { ...props, app }),
            ),
          ),
        'workbench context pane',
      ),
    )
    keep(
      ctx.commandUi.register({
        name: 'context',
        label: () => t('context.title'),
        description: () => t('context.guide'),
        available: () => true,
        ui: {
          kind: 'action',
          run: (session) =>
            ctx.sidebarRight.openResource(CONTEXT_PREFIX + encodeURIComponent(session.sessionId)),
        },
      }),
    )
    return () => {
      for (const dispose of disposers.reverse()) dispose()
    }
  }

  defineFeature('context', { inject: CONTEXT_INJECT, zh: CONTEXT_ZH, en: CONTEXT_EN, mount: applyContext })
  defineFeature('compaction', { mount: applyCompactionSettings })

  // ---- lib/model-key.js ----
  /**
   * 模型 ID 的查表键：能力数据（lib/model-settings/capabilities.js）和用量价目（lib/usage-config.js 查官方价目表）用同一套规则，
   * 同一个模型经别的提供商、带「厂商/」前缀、版本号写成连字符或带中转站标记时都查到同一条。
   * 网页端和宿主端共用：构建时拼进 lib/client.js（scripts/client-bundle.mjs 的 CLIENT_ORDER），「设置」和「用量」两个小包都带这个文件。
   */

  /** 小写，去掉「厂商/」前缀。 */
  const withoutVendor = id => id.toLowerCase().replace(/^[^/]+\//, '')

  /** 版本号里两段一两位数字之间的连字符写成点：claude-sonnet-5-5 和 claude-sonnet-5.5 是同一个键；gpt-4-1106、kimi-k2-0905 和日期（2024-08-06 的 08-06）不动。 */
  const canonicalVersion = key => key.replace(/(?<![\w.])(?<!\d{4}-)(\d{1,2})-(?=\d{1,2}(?!\w))/g, '$1.')

  /**
   * 查表用的模型 ID：小写，去掉「厂商/」前缀，版本号的点和连字符统一（canonicalVersion）。生成数据（lib/model-settings/capabilities-source.js、scripts/model-capabilities.mjs）和查表用同一个。
   * @param {string} id 模型 ID。
   * @returns {string} 查表用的键。
   */
  function capabilityKey(id) {
    return canonicalVersion(withoutVendor(id))
  }

  /**
   * 中转站给同一个模型加的标记：连字符后的这几种从末尾逐个去掉，按原模型查（z-ai/glm-5.3-abliterated、gemini-3.5-flash-search、muse-spark-1.3-contributor-free）。
   * 只在这个变体自己查不到时才退回原模型：提供商自己列了变体的按变体自己的条目（OpenCode Zen 的 deepseek-v4.1-flash-free 窗口限到 200000，原模型是 1000000）。
   * -flash、-lite、-highspeed、-pro 这些是另一个模型，不放进来。
   */
  const CAPABILITY_NEUTRAL_TAGS = ['abliterated', 'free', 'search', 'contributor']

  /** 末尾的日期快照：8 位、6 位数字或 YYYY-MM-DD（claude-sonnet-5-5-20261101、glm-5-2-260617、gpt-4o-2024-08-06）。4 位的 -2507、-0905 常是另一个发布版本，不算。 */
  const SNAPSHOT_DATE = '\\d{8}|\\d{6}|\\d{4}-\\d{2}-\\d{2}'

  /**
   * 查表时依次试的键：完整的 ID，去掉冒号后的路由标记（:nitro、:floor、:batch 等），再逐个去掉末尾中转站加的标记（CAPABILITY_NEUTRAL_TAGS）和日期快照；
   * 每个都按 capabilityKey 的规则统一。例如 z-ai/glm-5.3-flash-abliterated:nitro 依次是 glm-5.3-flash-abliterated:nitro、glm-5.3-flash-abliterated、glm-5.3-flash，不会到 glm-5.3。
   * @param {string} id 模型 ID。
   * @returns {string[]} 查表用的键，先试的在前。
   */
  function capabilityKeys(id) {
    const raw = withoutVendor(id)
    const keys = [raw]
    let key = raw.replace(/:[^:]+$/, '')
    if (key !== raw && key !== '') keys.push(key)
    const tail = new RegExp(`-(?:${CAPABILITY_NEUTRAL_TAGS.join('|')}|${SNAPSHOT_DATE})$`)
    while (tail.test(key)) {
      key = key.replace(tail, '')
      keys.push(key)
    }
    return [...new Set(keys.map(canonicalVersion))]
  }

  // ---- lib/model-settings/capabilities-generated.js ----
  /** 由 scripts/model-capabilities.mjs 从 models.dev 和 OpenRouter 生成（2026-12-10），请勿手动修改；按官方文档核对的能力与价格写在 capabilities.js 的 CURATED_CAPABILITIES。price 只取原厂自己平台的标价（cur 币种、rates 为 [输入, 缓存读取, 输出, 缓存写入?] 每百万 token、tiers 为长上下文档位 [起点, rates]、from 为取价提供商）。 */
  const GENERATED_CAPABILITIES = {
    generated: "2026-12-10",
    modelsDev: {
      source: "https://models.dev/api.json",
      models: {
        "amazon-ergo-1.0": {"contextWindow":1048576,"maxTokens":131072,"input":["text"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"}},
        "beam-contributor": {"contextWindow":1048576,"maxTokens":131072,"input":["text"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"}},
        "beam-free": {"contextWindow":1048576,"maxTokens":131072,"input":["text"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"}},
        "big-pickle": {"contextWindow":200000,"maxTokens":32000,"input":["text"]},
        "c4ai-aya-expanse-32b": {"contextWindow":128000,"maxTokens":4000,"input":["text"],"price":{"cur":"USD","rates":[0.5,0.5,1.5],"from":"cohere"}},
        "c4ai-aya-vision-32b": {"contextWindow":16000,"maxTokens":4000,"input":["text","image"]},
        "cat-jam-free": {"contextWindow":1048576,"maxTokens":131072,"input":["text"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"}},
        "claude-3.5-haiku": {"contextWindow":200000,"maxTokens":8192,"input":["text","image"]},
        "claude-fable-5": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[10,1,50,12.5],"from":"anthropic"}},
        "claude-fable-5.1": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[10,0.25,50,12.5],"from":"anthropic"}},
        "claude-fable-5.2": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[8,0.2,40,10],"from":"anthropic"}},
        "claude-haiku-4.5": {"contextWindow":200000,"maxTokens":64000,"input":["text","image"],"price":{"cur":"USD","rates":[1,0.1,5,1.25],"from":"anthropic"}},
        "claude-haiku-4.5-20251001": {"contextWindow":200000,"maxTokens":64000,"input":["text","image"],"price":{"cur":"USD","rates":[1,0.1,5,1.25],"from":"anthropic"}},
        "claude-haiku-5.5": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[0.1,0.01,0.5,0.125],"tiers":[[100000,[0.5,0.05,2.5,0.625]]],"from":"anthropic"}},
        "claude-opus-4.1": {"contextWindow":200000,"maxTokens":32000,"input":["text","image"]},
        "claude-opus-4.5": {"contextWindow":200000,"maxTokens":64000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[5,0.5,25,6.25],"from":"anthropic"}},
        "claude-opus-4.5-20251101": {"contextWindow":200000,"maxTokens":64000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[5,0.5,25,6.25],"from":"anthropic"}},
        "claude-opus-4.6": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","max":"max"},"price":{"cur":"USD","rates":[5,0.5,25,6.25],"from":"anthropic"}},
        "claude-opus-4.7": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[5,0.5,25,6.25],"from":"anthropic"}},
        "claude-opus-4.8": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[5,0.5,25,6.25],"from":"anthropic"}},
        "claude-opus-5": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[5,0.5,25,6.25],"from":"anthropic"}},
        "claude-opus-5.5": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[4,0.2,20,5],"from":"anthropic"}},
        "claude-sonnet-4": {"contextWindow":1000000,"maxTokens":64000,"input":["text","image"]},
        "claude-sonnet-4.5": {"contextWindow":1000000,"maxTokens":64000,"input":["text","image"]},
        "claude-sonnet-4.6": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","max":"max"},"price":{"cur":"USD","rates":[3,0.3,15,3.75],"from":"anthropic"}},
        "claude-sonnet-5": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[2,0.2,10,2.5],"from":"anthropic"}},
        "claude-sonnet-5.5": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[2,0.1,10,2.5],"from":"anthropic"}},
        "codestral-2508": {"contextWindow":256000,"maxTokens":8192,"input":["text"],"price":{"cur":"USD","rates":[0.3,0.03,0.9],"from":"mistral"}},
        "codestral-latest": {"contextWindow":256000,"maxTokens":4096,"input":["text"],"price":{"cur":"USD","rates":[0.3,0.03,0.9],"from":"mistral"}},
        "command-a-03-2025": {"contextWindow":256000,"maxTokens":8000,"input":["text"],"price":{"cur":"USD","rates":[2.5,2.5,10],"from":"cohere"}},
        "command-a-plus-05-2026": {"contextWindow":128000,"maxTokens":64000,"input":["text","image"],"price":{"cur":"USD","rates":[0,0,0],"from":"cohere"}},
        "command-a-reasoning-08-2025": {"contextWindow":256000,"maxTokens":32000,"input":["text"],"price":{"cur":"USD","rates":[2.5,2.5,10],"from":"cohere"}},
        "command-a-translate-08-2025": {"contextWindow":8000,"maxTokens":8000,"input":["text"],"price":{"cur":"USD","rates":[2.5,2.5,10],"from":"cohere"}},
        "command-a-vision-07-2025": {"contextWindow":128000,"maxTokens":8000,"input":["text","image"],"price":{"cur":"USD","rates":[2.5,2.5,10],"from":"cohere"}},
        "command-r-08-2024": {"contextWindow":128000,"maxTokens":4000,"input":["text"],"price":{"cur":"USD","rates":[0.15,0.15,0.6],"from":"cohere"}},
        "command-r-plus-08-2024": {"contextWindow":128000,"maxTokens":4000,"input":["text"],"price":{"cur":"USD","rates":[2.5,2.5,10],"from":"cohere"}},
        "command-r7b-12-2024": {"contextWindow":128000,"maxTokens":4000,"input":["text"],"price":{"cur":"USD","rates":[0.0375,0.0375,0.15],"from":"cohere"}},
        "command-r7b-arabic-02-2025": {"contextWindow":128000,"maxTokens":4000,"input":["text"],"price":{"cur":"USD","rates":[0.0375,0.0375,0.15],"from":"cohere"}},
        "crouton-alpha-free": {"contextWindow":1048576,"maxTokens":270000,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"}},
        "deep-research-max-preview-04-2026": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"price":{"cur":"USD","rates":[2,0.2,12],"tiers":[[200000,[4,0.4,18]]],"from":"google"}},
        "deep-research-preview-04-2026": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"price":{"cur":"USD","rates":[2,0.2,12],"tiers":[[200000,[4,0.4,18]]],"from":"google"}},
        "deepseek-flash": {"contextWindow":1048576,"maxTokens":393216,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"},"price":{"cur":"USD","rates":[0.15,0.003,0.6],"from":"deepseek"}},
        "deepseek-r1-0528": {"contextWindow":163840,"maxTokens":32768,"input":["text"]},
        "deepseek-v3-0324": {"contextWindow":163840,"maxTokens":163840,"input":["text"]},
        "deepseek-v3.1-terminus": {"contextWindow":163840,"maxTokens":65536,"input":["text"]},
        "deepseek-v3.2": {"contextWindow":163840,"maxTokens":65536,"input":["text"]},
        "deepseek-v4-1-flash-1017": {"contextWindow":1048576,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","high":"high","max":"max"}},
        "deepseek-v4-1-flash-260910": {"contextWindow":1048576,"maxTokens":393216,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","high":"high","max":"max"}},
        "deepseek-v4-1-flash-261017": {"contextWindow":1048576,"maxTokens":393216,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","high":"high","max":"max"}},
        "deepseek-v4-1-flash-economy-261017": {"contextWindow":1048576,"maxTokens":393216,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","high":"high","max":"max"}},
        "deepseek-v4-flash": {"contextWindow":1000000,"maxTokens":65536,"input":["text"],"reasoningEfforts":{"off":"none","high":"high"},"price":{"cur":"USD","rates":[0.15,0.003,0.6],"from":"deepseek"}},
        "deepseek-v4-flash-0731": {"contextWindow":1000000,"maxTokens":384000,"input":["text"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "deepseek-v4-flash-260425": {"contextWindow":1000000,"maxTokens":384000,"input":["text"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "deepseek-v4-flash-free": {"contextWindow":200000,"maxTokens":128000,"input":["text"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "deepseek-v4-flash-ga-260731": {"contextWindow":1048576,"maxTokens":393216,"input":["text"],"reasoningEfforts":{"off":"none","low":"low","high":"high","max":"max"}},
        "deepseek-v4-flash-vision-exp": {"contextWindow":1048576,"maxTokens":393216,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"},"price":{"cur":"USD","rates":[0.15,0.003,0.6],"from":"deepseek"}},
        "deepseek-v4-pro": {"contextWindow":1048576,"maxTokens":393216,"input":["text"],"reasoningEfforts":{"low":"low","high":"high","max":"max"},"price":{"cur":"USD","rates":[0.66,0.022,1.98],"from":"deepseek"}},
        "deepseek-v4-pro-0813": {"contextWindow":1048576,"maxTokens":393216,"input":["text"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "deepseek-v4-pro-260425": {"contextWindow":1000000,"maxTokens":384000,"input":["text"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "deepseek-v4-pro-ga-260813": {"contextWindow":1048576,"maxTokens":393216,"input":["text"],"reasoningEfforts":{"off":"none","low":"low","high":"high","max":"max"}},
        "deepseek-v4.1-flash": {"contextWindow":1000000,"maxTokens":384000,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "deepseek-v4.1-flash-1017": {"contextWindow":1000000,"maxTokens":384000,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "deepseek-v4.1-flash-economy": {"contextWindow":1048576,"maxTokens":393216,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "deepseek-v4.1-flash-free": {"contextWindow":200000,"maxTokens":32000,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "deepseek-v4.1-flash-ultra-fast": {"contextWindow":1000000,"maxTokens":384000,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "dola-seed-2.1-turbo-260628": {"contextWindow":262144,"maxTokens":262144,"input":["text","image"],"reasoningEfforts":{"off":"none","minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[0.5,0.1,2.5],"from":"byteplus"}},
        "doubao-seed-2.0-lite-260428": {"contextWindow":262144,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.08906,0.01781,0.53436],"tiers":[[32768,[0.13359,0.02672,0.80154]],[131072,[0.26718,0.05344,1.60308]]],"from":"volcengine"}},
        "doubao-seed-2.0-mini": {"contextWindow":262144,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","high":"high"}},
        "doubao-seed-2.0-mini-260428": {"contextWindow":262144,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.02969,0.00594,0.29687],"tiers":[[32768,[0.05937,0.01187,0.59374]],[131072,[0.11875,0.02375,1.18747]]],"from":"volcengine"}},
        "doubao-seed-2.0-pro-260215": {"contextWindow":262144,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.47499,0.095,2.37494],"tiers":[[32768,[0.71248,0.1425,3.56241]],[131072,[1.42496,0.28499,7.12482]]],"from":"volcengine"}},
        "doubao-seed-2.1-lite": {"contextWindow":1048576,"maxTokens":262144,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","high":"high"}},
        "doubao-seed-2.1-lite-260915": {"contextWindow":1048576,"maxTokens":262144,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.11977,0.02395,0.40423],"from":"volcengine"}},
        "doubao-seed-2.1-pro": {"contextWindow":1048576,"maxTokens":262144,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","high":"high"}},
        "doubao-seed-2.1-pro-260628": {"contextWindow":262144,"maxTokens":262144,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.8906,0.17812,4.45301],"from":"volcengine"}},
        "doubao-seed-2.1-pro-260915": {"contextWindow":1048576,"maxTokens":262144,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.8983,0.17966,4.49149],"from":"volcengine"}},
        "doubao-seed-2.1-turbo-260628": {"contextWindow":262144,"maxTokens":262144,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.4453,0.08906,2.22651],"from":"volcengine"}},
        "doubao-seed-character-260628": {"contextWindow":131072,"maxTokens":32768,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.11875,0.02375,0.29687],"tiers":[[32768,[0.17812,0.02375,0.8906]]],"from":"volcengine"}},
        "doubao-seed-evolving": {"contextWindow":1048576,"maxTokens":262144,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.8906,0.17812,4.45301],"from":"volcengine"}},
        "doubao-seed-translation-250915": {"contextWindow":4000,"maxTokens":3000,"input":["text"],"price":{"cur":"USD","rates":[0.17989,0.17989,0.53966],"from":"volcengine"}},
        "exo-free": {"contextWindow":1048576,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"high":"high"}},
        "fledge-alpha-free": {"contextWindow":1048576,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "flint-40b-free": {"contextWindow":262144,"maxTokens":65536,"input":["text"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"}},
        "flint-v1.1-free": {"contextWindow":262144,"maxTokens":262144,"input":["text"]},
        "gemini-2.5-flash": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"price":{"cur":"USD","rates":[0.3,0.03,2.5],"from":"google"}},
        "gemini-2.5-flash-image": {"contextWindow":65536,"maxTokens":32768,"input":["text","image"],"price":{"cur":"USD","rates":[0.3,0.3,2.5],"from":"google"}},
        "gemini-2.5-flash-lite": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"price":{"cur":"USD","rates":[0.1,0.01,0.4],"from":"google"}},
        "gemini-2.5-flash-preview-tts": {"contextWindow":8192,"maxTokens":16384,"input":["text"],"price":{"cur":"USD","rates":[0.5,0.5,10],"from":"google"}},
        "gemini-2.5-pro": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"price":{"cur":"USD","rates":[0.75,0.075,3.75],"from":"google"}},
        "gemini-2.5-pro-preview-tts": {"contextWindow":8192,"maxTokens":16384,"input":["text"],"price":{"cur":"USD","rates":[1,1,20],"from":"google"}},
        "gemini-3-flash": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high"}},
        "gemini-3-flash-preview": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.5,0.05,3],"from":"google"}},
        "gemini-3-pro": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high"}},
        "gemini-3-pro-image": {"contextWindow":65536,"maxTokens":32768,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high"},"price":{"cur":"USD","rates":[2,2,12],"from":"google"}},
        "gemini-3.1-flash-image": {"contextWindow":131072,"maxTokens":32768,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","high":"high"},"price":{"cur":"USD","rates":[0.5,0.5,3],"from":"google"}},
        "gemini-3.1-flash-lite": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.25,0.025,1.5],"from":"google"}},
        "gemini-3.1-flash-lite-image": {"contextWindow":65536,"maxTokens":4096,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","high":"high"},"price":{"cur":"USD","rates":[0.25,0.25,1.5],"from":"google"}},
        "gemini-3.1-flash-live-preview": {"contextWindow":131072,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.75,0.75,4.5],"from":"google"}},
        "gemini-3.1-flash-tts-preview": {"contextWindow":8192,"maxTokens":16384,"input":["text"],"price":{"cur":"USD","rates":[1,1,20],"from":"google"}},
        "gemini-3.1-pro": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"}},
        "gemini-3.1-pro-preview": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[2,0.2,12],"tiers":[[200000,[4,0.4,18]]],"from":"google"}},
        "gemini-3.1-pro-preview-customtools": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[2,0.2,12],"tiers":[[200000,[4,0.4,18]]],"from":"google"}},
        "gemini-3.5-flash": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[1.5,0.15,9],"from":"google"}},
        "gemini-3.5-flash-lite": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.3,0.03,2.5],"from":"google"}},
        "gemini-3.5-live-translate-preview": {"contextWindow":16384,"maxTokens":16384,"price":{"cur":"USD","rates":[3.5,3.5,21],"from":"google"}},
        "gemini-3.6-flash": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.75,0.075,3.75],"from":"google"}},
        "gemini-3.7-flash": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.75,0.075,3.75],"from":"google"}},
        "gemini-3.8-flash": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.75,0.075,3.75],"from":"google"}},
        "gemini-4-argon": {"contextWindow":1048576,"maxTokens":32768,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[4,0.2,20],"from":"google"}},
        "gemini-4-argon-contributor": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"}},
        "gemini-4-carbon": {"contextWindow":1048576,"maxTokens":32768,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[4,0.2,20],"from":"google"}},
        "gemini-4-hydrogen": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh"},"price":{"cur":"USD","rates":[1.5,0.075,7.5],"from":"google"}},
        "gemini-4-neon": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh"},"price":{"cur":"USD","rates":[3,0.15,15],"from":"google"}},
        "gemini-embedding-001": {"contextWindow":2048,"maxTokens":1,"input":["text"],"price":{"cur":"USD","rates":[0.15,0.15,0],"from":"google"}},
        "gemini-embedding-2": {"contextWindow":8192,"maxTokens":1,"input":["text","image"],"price":{"cur":"USD","rates":[0.2,0.2,0],"from":"google"}},
        "gemini-flash-latest": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.75,0.075,3.75],"from":"google"}},
        "gemini-flash-lite-latest": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.3,0.03,2.5],"from":"google"}},
        "gemini-pro-latest": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[2,0.2,12],"tiers":[[200000,[4,0.4,18]]],"from":"google"}},
        "gemma-4-26b-a4b-it": {"contextWindow":262144,"maxTokens":32768,"input":["text","image"],"price":{"cur":"USD","rates":[0,0,0],"from":"google"}},
        "gemma-4-31b-it": {"contextWindow":262144,"maxTokens":32768,"input":["text","image"],"price":{"cur":"USD","rates":[0,0,0],"from":"google"}},
        "glm-4-32b-0414-128k": {"contextWindow":128000,"maxTokens":16384,"input":["text"],"price":{"cur":"USD","rates":[0.1,0.1,0.1],"from":"zai"}},
        "glm-4.5": {"contextWindow":131072,"maxTokens":98304,"input":["text"],"price":{"cur":"USD","rates":[0.6,0.11,2.2],"from":"zhipuai"}},
        "glm-4.5-air": {"contextWindow":131072,"maxTokens":98304,"input":["text"],"price":{"cur":"USD","rates":[0.11952,0.0239,0.89637],"tiers":[[32000,[0.17927,0.03585,1.19516]]],"from":"zhipuai"}},
        "glm-4.5-flash": {"contextWindow":131072,"maxTokens":98304,"input":["text"],"price":{"cur":"USD","rates":[0,0,0],"from":"zhipuai"}},
        "glm-4.5v": {"contextWindow":64000,"maxTokens":16384,"input":["text","image"],"price":{"cur":"USD","rates":[0.29879,0.05976,0.89637],"tiers":[[32000,[0.59758,0.11952,1.79274]]],"from":"zhipuai"}},
        "glm-4.6": {"contextWindow":202752,"maxTokens":131072,"input":["text"],"price":{"cur":"USD","rates":[0.6,0.11,2.2],"from":"zhipuai"}},
        "glm-4.6v": {"contextWindow":131072,"maxTokens":32768,"input":["text","image"],"price":{"cur":"USD","rates":[0.1494,0.02988,0.44819],"tiers":[[32000,[0.29879,0.05976,0.89637]]],"from":"zhipuai"}},
        "glm-4.6v-flash": {"contextWindow":131072,"maxTokens":32768,"input":["text","image"],"price":{"cur":"USD","rates":[0,0,0],"from":"zhipuai"}},
        "glm-4.7": {"contextWindow":202752,"maxTokens":131072,"input":["text"],"price":{"cur":"USD","rates":[0.44819,0.08964,2.09153],"tiers":[[32000,[0.59758,0.11952,2.39032]]],"from":"zhipuai"}},
        "glm-4.7-flash": {"contextWindow":202752,"maxTokens":131072,"input":["text"],"price":{"cur":"USD","rates":[0,0,0],"from":"zhipuai"}},
        "glm-4.7-flashx": {"contextWindow":202752,"maxTokens":131072,"input":["text"],"price":{"cur":"USD","rates":[0.0747,0.01494,0.44819],"from":"zhipuai"}},
        "glm-4.7-free": {"contextWindow":202752,"maxTokens":131072,"input":["text"]},
        "glm-5": {"contextWindow":202752,"maxTokens":131072,"input":["text"],"price":{"cur":"USD","rates":[0.59758,0.1494,2.68911],"tiers":[[32000,[0.89637,0.22409,3.28669]]],"from":"zhipuai"}},
        "glm-5-free": {"contextWindow":202752,"maxTokens":131072,"input":["text"]},
        "glm-5-turbo": {"contextWindow":202752,"maxTokens":131072,"input":["text"],"price":{"cur":"USD","rates":[1.2,0.24,4],"from":"zai"}},
        "glm-5.1": {"contextWindow":202752,"maxTokens":131072,"input":["text"],"price":{"cur":"USD","rates":[0.89637,0.19421,3.58548],"tiers":[[32000,[1.19516,0.29879,4.18306]]],"from":"zhipuai"}},
        "glm-5.2": {"contextWindow":1000000,"maxTokens":131072,"input":["text"],"reasoningEfforts":{"high":"high","max":"max"},"price":{"cur":"USD","rates":[1.19516,0.29879,4.18306],"from":"zhipuai"}},
        "glm-5.2-260617": {"contextWindow":1048576,"maxTokens":131072,"input":["text"],"reasoningEfforts":{"off":"none","high":"high","max":"max"}},
        "glm-5.2-highspeed": {"contextWindow":1000000,"maxTokens":131072,"input":["text"],"reasoningEfforts":{"high":"high","max":"max"}},
        "glm-5.3": {"contextWindow":1000000,"maxTokens":131072,"input":["text"],"reasoningEfforts":{"low":"low","high":"high","max":"max"},"price":{"cur":"USD","rates":[1.19516,0.29879,4.18306],"from":"zhipuai"}},
        "glm-5.3-flash": {"contextWindow":1000000,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"},"price":{"cur":"USD","rates":[0.11952,0.03436,0.41831],"from":"zhipuai"}},
        "glm-5.3-flash-260828": {"contextWindow":1048576,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "glm-5.3-flash-free": {"contextWindow":200000,"maxTokens":32000,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "glm-5.3-flashx": {"contextWindow":1000000,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"},"price":{"cur":"USD","rates":[0.29879,0.08516,1.04577],"from":"zhipuai"}},
        "glm-5.3-flashx-legal": {"contextWindow":1000000,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"},"price":{"cur":"USD","rates":[0.29943,0.08534,1.04801],"from":"zhipuai"}},
        "glm-5.3-highspeed": {"contextWindow":1000000,"maxTokens":131072,"input":["text"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "glm-5.3-prime": {"contextWindow":1000000,"maxTokens":131072,"input":["text"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "glm-5.4": {"contextWindow":1000000,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"},"price":{"cur":"USD","rates":[1.19516,0.29879,4.18306],"from":"zhipuai"}},
        "glm-5.4-261123": {"contextWindow":1048576,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "glm-5v-turbo": {"contextWindow":202752,"maxTokens":131072,"input":["text","image"],"price":{"cur":"USD","rates":[0.74698,0.17927,3.28669],"tiers":[[32000,[1.04577,0.26891,3.88427]]],"from":"zhipuai"}},
        "gpt-4.1": {"contextWindow":1047576,"maxTokens":32768,"input":["text","image"],"price":{"cur":"USD","rates":[2,0.5,8],"from":"openai"}},
        "gpt-4.1-mini": {"contextWindow":1047576,"maxTokens":32768,"input":["text","image"],"price":{"cur":"USD","rates":[0.4,0.1,1.6],"from":"openai"}},
        "gpt-4o": {"contextWindow":128000,"maxTokens":16384,"input":["text","image"],"price":{"cur":"USD","rates":[2.5,1.25,10],"from":"openai"}},
        "gpt-4o-2024-08-06": {"contextWindow":128000,"maxTokens":16384,"input":["text","image"],"price":{"cur":"USD","rates":[2.5,1.25,10],"from":"openai"}},
        "gpt-4o-2024-11-20": {"contextWindow":128000,"maxTokens":16384,"input":["text","image"],"price":{"cur":"USD","rates":[2.5,1.25,10],"from":"openai"}},
        "gpt-4o-mini": {"contextWindow":128000,"maxTokens":16384,"input":["text","image"],"price":{"cur":"USD","rates":[0.15,0.075,0.6],"from":"openai"}},
        "gpt-5": {"contextWindow":400000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[1.25,0.125,10],"from":"openai"}},
        "gpt-5-codex": {"contextWindow":400000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"}},
        "gpt-5-mini": {"contextWindow":400000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.25,0.025,2],"from":"openai"}},
        "gpt-5-nano": {"contextWindow":400000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.05,0.005,0.4],"from":"openai"}},
        "gpt-5-pro": {"contextWindow":400000,"maxTokens":272000,"input":["text","image"],"reasoningEfforts":{"high":"high"},"price":{"cur":"USD","rates":[15,15,120],"from":"openai"}},
        "gpt-5.1": {"contextWindow":400000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[1.25,0.125,10],"from":"openai"}},
        "gpt-5.1-codex": {"contextWindow":400000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"}},
        "gpt-5.1-codex-max": {"contextWindow":400000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh"}},
        "gpt-5.1-codex-mini": {"contextWindow":400000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"}},
        "gpt-5.2": {"contextWindow":400000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high","xhigh":"xhigh"},"price":{"cur":"USD","rates":[1.75,0.175,14],"from":"openai"}},
        "gpt-5.2-codex": {"contextWindow":400000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh"}},
        "gpt-5.2-pro": {"contextWindow":400000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"medium":"medium","high":"high","xhigh":"xhigh"},"price":{"cur":"USD","rates":[21,21,168],"from":"openai"}},
        "gpt-5.3-codex": {"contextWindow":400000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high","xhigh":"xhigh"},"price":{"cur":"USD","rates":[1.75,0.175,14],"from":"openai"}},
        "gpt-5.3-codex-spark": {"contextWindow":128000,"maxTokens":128000,"input":["text"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh"}},
        "gpt-5.4": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high","xhigh":"xhigh"},"price":{"cur":"USD","rates":[2.5,0.25,15],"tiers":[[272000,[5,0.5,22.5]]],"from":"openai"}},
        "gpt-5.4-mini": {"contextWindow":400000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high","xhigh":"xhigh"},"price":{"cur":"USD","rates":[0.75,0.075,4.5],"from":"openai"}},
        "gpt-5.4-nano": {"contextWindow":400000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high","xhigh":"xhigh"},"price":{"cur":"USD","rates":[0.2,0.02,1.25],"from":"openai"}},
        "gpt-5.4-pro": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"medium":"medium","high":"high","xhigh":"xhigh"},"price":{"cur":"USD","rates":[30,30,180],"tiers":[[272000,[60,60,270]]],"from":"openai"}},
        "gpt-5.5": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high","xhigh":"xhigh"},"price":{"cur":"USD","rates":[5,0.5,30],"tiers":[[272000,[10,1,45]]],"from":"openai"}},
        "gpt-5.5-pro": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"medium":"medium","high":"high","xhigh":"xhigh"},"price":{"cur":"USD","rates":[30,30,180],"tiers":[[272000,[60,60,270]]],"from":"openai"}},
        "gpt-5.6": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[5,0.5,30,6.25],"tiers":[[272000,[10,1,45,12.5]]],"from":"openai"}},
        "gpt-5.6-luna": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[0.2,0.02,1.2,0.25],"tiers":[[272000,[0.4,0.04,1.8,0.5]]],"from":"openai"}},
        "gpt-5.6-sol": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[5,0.5,30,6.25],"tiers":[[272000,[10,1,45,12.5]]],"from":"openai"}},
        "gpt-5.6-terra": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[2,0.2,12,2.5],"tiers":[[272000,[4,0.4,18,5]]],"from":"openai"}},
        "gpt-6-astra": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[10,1,50,12.5],"tiers":[[272000,[20,2,75,25]]],"from":"openai"}},
        "gpt-6-astra-healthcare": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[10,1,50],"tiers":[[272000,[20,2,75]]],"from":"openai"}},
        "gpt-6-luna": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[0.1,0.01,0.5,0.125],"tiers":[[272000,[0.2,0.02,0.75,0.25]]],"from":"openai"}},
        "gpt-6-sol": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[2,0.2,10,2.5],"tiers":[[272000,[4,0.4,15,5]]],"from":"openai"}},
        "gpt-6.1-sol": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[2,0.1,10,2.5],"tiers":[[272000,[4,0.2,15,5]]],"from":"openai"}},
        "gpt-6.1-sol-healthcare": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[2,0.1,10],"tiers":[[272000,[4,0.2,15]]],"from":"openai"}},
        "gpt-6.1-terra": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[1,0.05,5,1.25],"tiers":[[272000,[2,0.1,7.5,2.5]]],"from":"openai"}},
        "gpt-6.2-astra": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[8,0.4,40,10],"tiers":[[272000,[16,0.8,60,20]]],"from":"openai"}},
        "gpt-6.2-astra-healthcare": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[8,0.4,40,10],"tiers":[[272000,[16,0.8,60,20]]],"from":"openai"}},
        "gpt-6.2-sol": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[2,0.1,10,2.5],"tiers":[[272000,[4,0.2,15,5]]],"from":"openai"}},
        "gpt-6.2-sol-healthcare": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[2,0.1,10,2.5],"tiers":[[272000,[4,0.2,15,5]]],"from":"openai"}},
        "gpt-daybreak-blue-latest": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[5,0.5,30,6.25],"tiers":[[272000,[10,1,45,12.5]]],"from":"openai"}},
        "gpt-daybreak-red-latest": {"contextWindow":400000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[12.5,1.25,75,15.625],"from":"openai"}},
        "gpt-image-2": {"input":["text","image"]},
        "grok-4.20-0309-non-reasoning": {"contextWindow":1000000,"maxTokens":30000,"input":["text","image"],"price":{"cur":"USD","rates":[1.25,0.2,2.5],"tiers":[[200000,[2.5,0.4,5]]],"from":"xai"}},
        "grok-4.20-0309-reasoning": {"contextWindow":1000000,"maxTokens":30000,"input":["text","image"],"price":{"cur":"USD","rates":[1.25,0.2,2.5],"tiers":[[200000,[2.5,0.4,5]]],"from":"xai"}},
        "grok-4.20-multi-agent-0309": {"contextWindow":1000000,"maxTokens":30000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh"},"price":{"cur":"USD","rates":[1.25,0.2,2.5],"tiers":[[200000,[2.5,0.4,5]]],"from":"xai"}},
        "grok-4.3": {"contextWindow":1000000,"maxTokens":30000,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high","xhigh":"xhigh"},"price":{"cur":"USD","rates":[1.25,0.2,2.5],"tiers":[[200000,[2.5,0.4,5]]],"from":"xai"}},
        "grok-4.5": {"contextWindow":500000,"maxTokens":500000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh"},"price":{"cur":"USD","rates":[2,0.3,6],"tiers":[[200000,[4,0.6,12]]],"from":"xai"}},
        "grok-4.6": {"contextWindow":500000,"maxTokens":500000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh"},"price":{"cur":"USD","rates":[2,0.5,6],"tiers":[[200000,[4,1,12]]],"from":"xai"}},
        "grok-4.7": {"contextWindow":500000,"maxTokens":500000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh"},"price":{"cur":"USD","rates":[2,0.5,6],"tiers":[[200000,[4,1,12]]],"from":"xai"}},
        "grok-build-0.1": {"contextWindow":256000,"maxTokens":256000,"input":["text","image"]},
        "grok-code": {"contextWindow":256000,"maxTokens":256000,"input":["text"]},
        "grok-imagine-image": {"contextWindow":16000,"input":["text","image"]},
        "grok-imagine-video": {"contextWindow":1024,"input":["text","image"]},
        "grok-imagine-video-1.5": {"contextWindow":1024,"input":["text","image"]},
        "grok-imagine-video-1.5-lite": {"contextWindow":1024,"input":["text","image"]},
        "happyhorse-1.1-i2v": {"input":["text","image"]},
        "happyhorse-1.1-r2v": {"input":["text","image"]},
        "happyhorse-1.1-t2v": {"input":["text"]},
        "hungerg-free": {"contextWindow":1000000,"maxTokens":65536,"input":["text","image"]},
        "hy-mt3-lite": {"contextWindow":8192,"maxTokens":4096,"input":["text"],"price":{"cur":"USD","rates":[0.044,0.044,0.177],"from":"tencent-tokenhub"}},
        "hy-mt3-plus": {"contextWindow":8192,"maxTokens":4096,"input":["text"],"price":{"cur":"USD","rates":[0.074,0.074,0.295],"from":"tencent-tokenhub"}},
        "hy-mt3-pro": {"contextWindow":8192,"maxTokens":4096,"input":["text"],"price":{"cur":"USD","rates":[0.074,0.074,0.295],"from":"tencent-tokenhub"}},
        "hy3": {"contextWindow":256000,"maxTokens":128000,"input":["text"],"reasoningEfforts":{"off":"none","low":"low","high":"high"},"price":{"cur":"USD","rates":[0.132,0.033,0.528],"from":"tencent-tokenhub"}},
        "hy3-202608": {"contextWindow":256000,"maxTokens":128000,"input":["text"],"reasoningEfforts":{"off":"none","low":"low","high":"high"}},
        "hy3-free": {"contextWindow":190000,"maxTokens":64000,"input":["text"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"}},
        "hy3-preview-free": {"contextWindow":256000,"maxTokens":64000,"input":["text"]},
        "hy4": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"off":"none","high":"high"},"price":{"cur":"USD","rates":[0.834,0.042,2.501],"from":"tencent-tokenhub"}},
        "hy4-flash": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"off":"none","high":"high"},"price":{"cur":"USD","rates":[0.07,0.003,0.281],"from":"tencent-tokenhub"}},
        "hy4-flash-free": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"off":"none","high":"high"}},
        "hy4-preview": {"contextWindow":1048576,"maxTokens":65536,"input":["text"],"reasoningEfforts":{"off":"none","high":"high"},"price":{"cur":"USD","rates":[0.834,0.042,2.501],"from":"tencent-tokenhub"}},
        "iceman-contributor-free": {"contextWindow":262144,"maxTokens":131072,"input":["text"]},
        "iceman-free": {"contextWindow":262144,"maxTokens":131072,"input":["text"]},
        "inkling-2-small-free": {"contextWindow":1048576,"maxTokens":262144,"input":["text","image"],"reasoningEfforts":{"off":"none","minimal":"minimal","low":"low","medium":"medium","high":"high","max":"max"}},
        "k3": {"contextWindow":1048576,"maxTokens":1048576,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","high":"high","max":"max"}},
        "k3-256k": {"contextWindow":262144,"maxTokens":262144,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","high":"high","max":"max"}},
        "k3.1-pro": {"contextWindow":1048576,"maxTokens":1048576,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "k3.1-pro-highspeed": {"contextWindow":1048576,"maxTokens":1048576,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "kimi-for-coding": {"contextWindow":1048576,"maxTokens":32768,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","high":"high","max":"max"}},
        "kimi-for-coding-highspeed": {"contextWindow":262144,"maxTokens":32768,"input":["text","image"]},
        "kimi-k2": {"contextWindow":262144,"maxTokens":262144,"input":["text"]},
        "kimi-k2-thinking": {"contextWindow":262144,"maxTokens":262144,"input":["text"]},
        "kimi-k2.5": {"contextWindow":262144,"maxTokens":98304,"input":["text","image"]},
        "kimi-k2.5-free": {"contextWindow":262144,"maxTokens":262144,"input":["text","image"]},
        "kimi-k2.6": {"contextWindow":262144,"maxTokens":16384,"input":["text","image"],"price":{"cur":"USD","rates":[0.9711,0.1643,4.0337],"from":"moonshotai-cn"}},
        "kimi-k2.7-code": {"contextWindow":262144,"maxTokens":262144,"input":["text","image"],"price":{"cur":"USD","rates":[0.9711,0.1942,4.0337],"from":"moonshotai-cn"}},
        "kimi-k2.7-code-highspeed": {"contextWindow":262144,"maxTokens":262144,"input":["text","image"],"price":{"cur":"USD","rates":[1.9421,0.3884,8.0673],"from":"moonshotai-cn"}},
        "kimi-k2.8-preview": {"contextWindow":1048576,"maxTokens":1048576,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","high":"high","max":"max"}},
        "kimi-k3": {"contextWindow":1048576,"maxTokens":1048576,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"},"price":{"cur":"USD","rates":[2.9879,0.2988,14.9395,2.9879],"from":"moonshotai-cn"}},
        "kimi-k3-1-pro-261024": {"contextWindow":1048576,"maxTokens":1048576,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "kimi-k3.1-pro": {"contextWindow":1048576,"maxTokens":1048576,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"},"price":{"cur":"USD","rates":[1.9437,0.1944,10.1671,1.9437],"from":"moonshotai-cn"}},
        "kimi-k3.1-pro-highspeed": {"contextWindow":1048576,"maxTokens":1048576,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"},"price":{"cur":"USD","rates":[3.8874,0.1944,20.3342,3.8874],"from":"moonshotai-cn"}},
        "kimi-k3.1-pro-prime": {"contextWindow":1048576,"maxTokens":1048576,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","max":"max"}},
        "laguna-s-2.1-free": {"contextWindow":256000,"maxTokens":32000,"input":["text"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"}},
        "ling-2.6-flash-free": {"contextWindow":262100,"maxTokens":32800,"input":["text"]},
        "ling-3.0-flash": {"contextWindow":262144,"maxTokens":32768,"input":["text"],"price":{"cur":"USD","rates":[0.075,0.015,0.224],"from":"bailing"}},
        "ling-3.0-flash-fin-free": {"contextWindow":262144,"maxTokens":32768,"input":["text"]},
        "ling-3.0-flash-free": {"contextWindow":262144,"maxTokens":32768,"input":["text"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"}},
        "ling-3.0-flash-vl": {"contextWindow":262144,"maxTokens":32768,"input":["text","image"],"price":{"cur":"USD","rates":[0.075,0.015,0.224],"from":"bailing"}},
        "ling-3.0-tiny": {"contextWindow":131072,"maxTokens":32768,"input":["text"]},
        "ling-3.0-tiny-free": {"contextWindow":262144,"maxTokens":32768,"input":["text"]},
        "ling-3.1-flash": {"contextWindow":1048576,"maxTokens":262144,"input":["text"],"price":{"cur":"USD","rates":[0.3,0.06,0.9],"from":"bailing"}},
        "ling-3.1-flash-free": {"contextWindow":262144,"maxTokens":32768,"input":["text"]},
        "ling-3.2-flash": {"contextWindow":1000000,"maxTokens":32768,"input":["text","image"]},
        "ll-alpha-free": {"contextWindow":262144,"maxTokens":65536,"input":["text"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"}},
        "longcat-2.0": {"contextWindow":1048576,"maxTokens":131072,"input":["text"],"price":{"cur":"USD","rates":[0.3,0.006,1.2],"from":"longcat"}},
        "longcat-2.0-free": {"contextWindow":1000000,"maxTokens":131072,"input":["text"]},
        "longcat-2.5": {"contextWindow":1048576,"maxTokens":262144,"input":["text","image"],"price":{"cur":"USD","rates":[0.3,0.006,1.2],"from":"longcat"}},
        "longcat-2.5-free": {"contextWindow":1000000,"maxTokens":262144,"input":["text","image"]},
        "longcat-2.5-preview-free": {"contextWindow":1000000,"maxTokens":131072,"input":["text","image"]},
        "lyria-3-clip-preview": {"contextWindow":131072,"maxTokens":65536,"input":["text","image"]},
        "lyria-3-pro-preview": {"contextWindow":131072,"maxTokens":65536,"input":["text","image"]},
        "macaron-v1-tall": {"contextWindow":262144,"maxTokens":65536,"input":["text"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"}},
        "macaron-v1.1-coding-venti": {"contextWindow":1048576,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"}},
        "macaron-v1.1-venti": {"contextWindow":1048576,"maxTokens":131072,"input":["text"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"}},
        "macaron-v1.1-venti-pro": {"contextWindow":1048576,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"}},
        "magistral-medium-latest": {"contextWindow":262144,"maxTokens":262144,"input":["text","image"],"reasoningEfforts":{"off":"none","high":"high"},"price":{"cur":"USD","rates":[1.5,0.15,7.5],"from":"mistral"}},
        "mercury-2": {"contextWindow":128000,"maxTokens":50000,"input":["text"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.25,0.025,0.75],"from":"inception"}},
        "mercury-2.5": {"contextWindow":260000,"maxTokens":65536,"input":["text"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.2,0.02,0.75],"from":"inception"}},
        "mercury-3": {"contextWindow":1000000,"maxTokens":131072,"input":["text"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.1,0.01,0.35],"from":"inception"}},
        "mercury-edit-2": {"contextWindow":32000,"maxTokens":8192,"input":["text"],"price":{"cur":"USD","rates":[0.25,0.025,0.75],"from":"inception"}},
        "mimo-v2-flash-free": {"contextWindow":262144,"maxTokens":65536,"input":["text"]},
        "mimo-v2-omni-free": {"contextWindow":262144,"maxTokens":64000,"input":["text","image"]},
        "mimo-v2-pro-free": {"contextWindow":1048576,"maxTokens":64000,"input":["text"]},
        "mimo-v2.5": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"]},
        "mimo-v2.5-free": {"contextWindow":200000,"maxTokens":32000,"input":["text","image"]},
        "mimo-v2.5-pro": {"contextWindow":1048576,"maxTokens":131072,"input":["text"]},
        "mimo-v2.6-flash": {"contextWindow":1048576,"maxTokens":131072,"input":["text","image"],"price":{"cur":"USD","rates":[0.14,0.0028,0.28],"from":"xiaomi"}},
        "mimo-v2.6-flash-free": {"contextWindow":200000,"maxTokens":32000,"input":["text","image"]},
        "mimo-v2.6-pro": {"contextWindow":1048576,"maxTokens":131072,"input":["text","image"],"price":{"cur":"USD","rates":[0.435,0.0036,0.87],"from":"xiaomi"}},
        "mimo-v2.6-pro-ultraspeed": {"contextWindow":1048576,"maxTokens":131072,"input":["text","image"],"price":{"cur":"USD","rates":[4.35,0.036,8.7],"from":"xiaomi"}},
        "minimax-m-3.0": {"contextWindow":1048576,"maxTokens":524288,"input":["text","image"]},
        "minimax-m2": {"contextWindow":204800,"maxTokens":131072,"input":["text"],"price":{"cur":"USD","rates":[0.3137,0.0314,1.2549,0.3922],"from":"minimax-cn"}},
        "minimax-m2.1": {"contextWindow":204800,"maxTokens":131072,"input":["text"],"price":{"cur":"USD","rates":[0.3137,0.0314,1.2549,0.3922],"from":"minimax-cn"}},
        "minimax-m2.1-free": {"contextWindow":204800,"maxTokens":131072,"input":["text"]},
        "minimax-m2.5": {"contextWindow":204800,"maxTokens":131072,"input":["text"],"price":{"cur":"USD","rates":[0.3137,0.0314,1.2549,0.3922],"from":"minimax-cn"}},
        "minimax-m2.5-free": {"contextWindow":204800,"maxTokens":131072,"input":["text"]},
        "minimax-m2.5-highspeed": {"contextWindow":204800,"maxTokens":131072,"input":["text"],"price":{"cur":"USD","rates":[0.6275,0.0314,2.5098,0.3922],"from":"minimax-cn"}},
        "minimax-m2.7": {"contextWindow":204800,"maxTokens":131072,"input":["text"],"price":{"cur":"USD","rates":[0.3137,0.0627,1.2549,0.3922],"from":"minimax-cn"}},
        "minimax-m2.7-highspeed": {"contextWindow":204800,"maxTokens":131072,"input":["text"],"price":{"cur":"USD","rates":[0.6275,0.0627,2.5098,0.3922],"from":"minimax-cn"}},
        "minimax-m3": {"contextWindow":1000000,"maxTokens":524288,"input":["text","image"],"price":{"cur":"USD","rates":[0.3137,0.0627,1.2549],"tiers":[[512000,[0.6275,0.1255,2.5098]]],"from":"minimax-cn"}},
        "minimax-m3-free": {"contextWindow":200000,"maxTokens":32000,"input":["text","image"]},
        "minimax-m3.1-flash": {"contextWindow":1000000,"maxTokens":524288,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[0.1494,0.0149,0.5976],"from":"minimax-cn"}},
        "minimax-m3.1-flash-free": {"contextWindow":1000000,"maxTokens":524288,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"}},
        "minimax-m3.1-flash-preview": {"contextWindow":1000000,"maxTokens":524288,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"}},
        "minimax-m4": {"contextWindow":1000000,"maxTokens":262144,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[0.7491,0.0449,2.9963],"from":"minimax-cn"}},
        "ministral-14b-2512": {"contextWindow":262144,"maxTokens":262144,"input":["text","image"],"price":{"cur":"USD","rates":[0.2,0.02,0.2],"from":"mistral"}},
        "ministral-14b-latest": {"contextWindow":262144,"maxTokens":262144,"input":["text","image"],"price":{"cur":"USD","rates":[0.2,0.02,0.2],"from":"mistral"}},
        "ministral-3b-2512": {"contextWindow":131072,"maxTokens":131072,"input":["text","image"],"price":{"cur":"USD","rates":[0.1,0.01,0.1],"from":"mistral"}},
        "ministral-3b-latest": {"contextWindow":131072,"maxTokens":131072,"input":["text","image"],"price":{"cur":"USD","rates":[0.1,0.01,0.1],"from":"mistral"}},
        "ministral-8b-2512": {"contextWindow":262144,"maxTokens":262144,"input":["text","image"],"price":{"cur":"USD","rates":[0.15,0.015,0.15],"from":"mistral"}},
        "ministral-8b-latest": {"contextWindow":262144,"maxTokens":262144,"input":["text","image"],"price":{"cur":"USD","rates":[0.15,0.015,0.15],"from":"mistral"}},
        "mistral-embed": {"contextWindow":8000,"maxTokens":3072,"input":["text"],"price":{"cur":"USD","rates":[0.1,0.01,0],"from":"mistral"}},
        "mistral-large-2512": {"contextWindow":262144,"maxTokens":262144,"input":["text","image"],"price":{"cur":"USD","rates":[0.5,0.05,1.5],"from":"mistral"}},
        "mistral-large-4": {"contextWindow":1048576,"maxTokens":262144,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.7,0.07,2.1],"from":"mistral"}},
        "mistral-large-latest": {"contextWindow":1048576,"maxTokens":262144,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.7,0.07,2.1],"from":"mistral"}},
        "mistral-medium-2604": {"contextWindow":262144,"maxTokens":262144,"input":["text","image"],"reasoningEfforts":{"off":"none","high":"high"},"price":{"cur":"USD","rates":[1.5,0.15,7.5],"from":"mistral"}},
        "mistral-medium-latest": {"contextWindow":262144,"maxTokens":262144,"input":["text","image"],"reasoningEfforts":{"off":"none","high":"high"},"price":{"cur":"USD","rates":[1.5,0.15,7.5],"from":"mistral"}},
        "mistral-small-2603": {"contextWindow":262144,"maxTokens":256000,"input":["text","image"],"reasoningEfforts":{"off":"none","high":"high"},"price":{"cur":"USD","rates":[0.15,0.015,0.6],"from":"mistral"}},
        "mistral-small-latest": {"contextWindow":262144,"maxTokens":256000,"input":["text","image"],"reasoningEfforts":{"off":"none","high":"high"},"price":{"cur":"USD","rates":[0.15,0.015,0.6],"from":"mistral"}},
        "muse-ember-1.0": {"contextWindow":1048576,"maxTokens":524288,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[0.1,0.004,0.5],"tiers":[[200000,[0.3,0.012,1.5]]],"from":"meta"}},
        "muse-ember-1.1": {"contextWindow":1048576,"maxTokens":524288,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[0.07,0.002,0.35],"from":"meta"}},
        "muse-ember-1.1-free": {"contextWindow":1048576,"maxTokens":270000,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"}},
        "muse-spark-1.1": {"contextWindow":1048576,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh"},"price":{"cur":"USD","rates":[1.25,0.15,4.25],"from":"meta"}},
        "muse-spark-1.2": {"contextWindow":1048576,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh"},"price":{"cur":"USD","rates":[1.25,0.15,4.25],"from":"meta"}},
        "muse-spark-1.2-contributor": {"contextWindow":1048576,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh"},"price":{"cur":"USD","rates":[0.1,0.002,0.2],"from":"meta"}},
        "muse-spark-1.2-contributor-free": {"contextWindow":1048576,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh"}},
        "muse-spark-1.3": {"contextWindow":1048576,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[1.25,0.15,4.25],"from":"meta"}},
        "muse-spark-1.3-contributor": {"contextWindow":1048576,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh"},"price":{"cur":"USD","rates":[0.1,0.002,0.2],"from":"meta"}},
        "muse-spark-1.3-contributor-free": {"contextWindow":1048576,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh"}},
        "muse-wonder-1.0": {"contextWindow":1048576,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[4,0.2,20],"from":"meta"}},
        "nemotron-3-super-free": {"contextWindow":204800,"maxTokens":128000,"input":["text"]},
        "nemotron-3-ultra-free": {"contextWindow":1000000,"maxTokens":128000,"input":["text"]},
        "nemotron-3.5-lightning-free": {"contextWindow":262144,"maxTokens":262144,"input":["text"]},
        "nemotron-3.5-super-vl-free": {"contextWindow":1048576,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"off":"none","minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh"}},
        "north-mini-code-1.0": {"contextWindow":256000,"maxTokens":64000,"input":["text"],"reasoningEfforts":{"off":"none","high":"high"},"price":{"cur":"USD","rates":[0,0,0],"from":"cohere"}},
        "north-mini-code-free": {"contextWindow":256000,"maxTokens":64000,"input":["text"],"reasoningEfforts":{"off":"none","high":"high"}},
        "north-small-translate-09-2026": {"contextWindow":32768,"maxTokens":16000,"input":["text"],"price":{"cur":"USD","rates":[0,0,0],"from":"cohere"}},
        "north-small-translate-1.0": {"contextWindow":32768,"maxTokens":16000,"input":["text"],"price":{"cur":"USD","rates":[0,0,0],"from":"cohere"}},
        "nova-2-lite-v1": {"contextWindow":1000000,"maxTokens":64000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0,0,0],"from":"nova"}},
        "nova-2-pro-v1": {"contextWindow":1000000,"maxTokens":64000,"input":["text","image"],"price":{"cur":"USD","rates":[0,0,0],"from":"nova"}},
        "o3": {"contextWindow":200000,"maxTokens":100000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[2,0.5,8],"from":"openai"}},
        "o3-pro": {"contextWindow":200000,"maxTokens":100000,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[20,20,80],"from":"openai"}},
        "pulse-alpha-free": {"contextWindow":1048576,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "qwen-deep-research": {"contextWindow":1000000,"maxTokens":32768,"input":["text"],"price":{"cur":"USD","rates":[7.742,7.742,23.367],"from":"alibaba-cn"}},
        "qwen-doc-turbo": {"contextWindow":131072,"maxTokens":8192,"input":["text"],"price":{"cur":"USD","rates":[0.087,0.087,0.144],"from":"alibaba-cn"}},
        "qwen-flash": {"contextWindow":1000000,"maxTokens":32768,"input":["text"],"price":{"cur":"USD","rates":[0.022,0.0044,0.216,0.0275],"tiers":[[128000,[0.087,0.0174,0.861,0.10875]],[256000,[0.173,0.0346,1.721,0.21625]]],"from":"alibaba-cn"}},
        "qwen-flash-character": {"contextWindow":32768,"maxTokens":32768,"input":["text"],"price":{"cur":"USD","rates":[0.05,0.01,0.4],"from":"alibaba"}},
        "qwen-image-2.0": {"contextWindow":8192,"input":["text","image"]},
        "qwen-image-2.0-pro": {"contextWindow":8192,"input":["text","image"]},
        "qwen-long": {"contextWindow":10000000,"maxTokens":8192,"input":["text"],"price":{"cur":"USD","rates":[0.072,0.072,0.287],"from":"alibaba-cn"}},
        "qwen-max": {"contextWindow":32768,"maxTokens":8192,"input":["text"],"price":{"cur":"USD","rates":[0.345,0.345,1.377],"from":"alibaba-cn"}},
        "qwen-mt-flash": {"contextWindow":16384,"maxTokens":8192,"input":["text"],"price":{"cur":"USD","rates":[0.16,0.16,0.49],"from":"alibaba"}},
        "qwen-mt-lite": {"contextWindow":16384,"maxTokens":8192,"input":["text"],"price":{"cur":"USD","rates":[0.12,0.12,0.36],"from":"alibaba"}},
        "qwen-mt-plus": {"contextWindow":16384,"maxTokens":8192,"input":["text"],"price":{"cur":"USD","rates":[0.259,0.259,0.775],"from":"alibaba-cn"}},
        "qwen-plus": {"contextWindow":1000000,"maxTokens":32768,"input":["text"],"price":{"cur":"USD","rates":[0.115,0.023,0.287,0.144],"tiers":[[128000,[0.345,0.069,2.868,0.43125]],[256000,[0.689,0.1378,6.881,0.86125]]],"from":"alibaba-cn"}},
        "qwen-plus-character": {"contextWindow":32768,"maxTokens":4096,"input":["text"],"price":{"cur":"USD","rates":[0.115,0.115,0.287],"from":"alibaba-cn"}},
        "qwen-plus-character-ja": {"contextWindow":8192,"maxTokens":512,"input":["text"],"price":{"cur":"USD","rates":[0.5,0.1,1.4],"from":"alibaba"}},
        "qwen-vl-ocr": {"contextWindow":34096,"maxTokens":4096,"input":["text","image"],"price":{"cur":"USD","rates":[0.043,0.043,0.072],"from":"alibaba-cn"}},
        "qwen3-asr-flash": {"contextWindow":53248,"maxTokens":4096},
        "qwen3-coder": {"contextWindow":262144,"maxTokens":65536,"input":["text"]},
        "qwen3-coder-flash": {"contextWindow":1000000,"maxTokens":65536,"input":["text"],"price":{"cur":"USD","rates":[0.144,0.0288,0.574,0.18],"tiers":[[32000,[0.216,0.0432,0.861,0.27]],[128000,[0.359,0.0718,1.434,0.44875]],[256000,[0.717,0.1434,3.584,0.89625]]],"from":"alibaba-cn"}},
        "qwen3-omni-flash": {"contextWindow":65536,"maxTokens":16384,"input":["text","image"],"price":{"cur":"USD","rates":[0.258,0.258,0.989],"from":"alibaba-cn"}},
        "qwen3-vl-30b-a3b": {"contextWindow":131072,"maxTokens":32768,"input":["text","image"],"price":{"cur":"USD","rates":[0.2,0.2,0.8],"from":"alibaba"}},
        "qwen3-vl-plus": {"contextWindow":262144,"maxTokens":32768,"input":["text","image"],"price":{"cur":"USD","rates":[0.143353,0.028671,1.433525,0.179191],"tiers":[[32000,[0.215,0.043,2.15,0.26875]],[128000,[0.43,0.086,4.301,0.5375]]],"from":"alibaba-cn"}},
        "qwen3.5-122b-a10b": {"contextWindow":262144,"maxTokens":65536,"input":["text","image"],"price":{"cur":"USD","rates":[0.119773,0.119773,0.958184],"tiers":[[128000,[0.299433,0.299433,2.395461]]],"from":"alibaba-cn"}},
        "qwen3.5-27b": {"contextWindow":262144,"maxTokens":65536,"input":["text","image"],"price":{"cur":"USD","rates":[0.08983,0.08983,0.718638],"tiers":[[128000,[0.269489,0.269489,2.155915]]],"from":"alibaba-cn"}},
        "qwen3.5-35b-a3b": {"contextWindow":262144,"maxTokens":65536,"input":["text","image"],"price":{"cur":"USD","rates":[0.059887,0.059887,0.479092],"tiers":[[128000,[0.239546,0.239546,1.916369]]],"from":"alibaba-cn"}},
        "qwen3.5-397b-a17b": {"contextWindow":262144,"maxTokens":65536,"input":["text","image"],"price":{"cur":"USD","rates":[0.172,0.172,1.032],"tiers":[[128000,[0.43,0.43,2.58]]],"from":"alibaba-cn"}},
        "qwen3.5-flash": {"contextWindow":1000000,"maxTokens":65536,"input":["text","image"],"price":{"cur":"USD","rates":[0.029,0.029,0.287],"tiers":[[128000,[0.115,0.115,1.147]],[256000,[0.172,0.172,1.72]]],"from":"alibaba-cn"}},
        "qwen3.5-omni-flash": {"contextWindow":262144,"maxTokens":65536,"input":["text","image"],"price":{"cur":"USD","rates":[0.32931,0.32931,1.99083],"from":"alibaba-cn"}},
        "qwen3.5-omni-plus": {"contextWindow":262144,"maxTokens":65536,"input":["text","image"],"price":{"cur":"USD","rates":[1.047805,1.047805,5.987459],"from":"alibaba-cn"}},
        "qwen3.5-plus": {"contextWindow":1000000,"maxTokens":65536,"input":["text","image"],"price":{"cur":"USD","rates":[0.115,0.115,0.688],"tiers":[[128000,[0.287,0.287,1.72]],[256000,[0.573,0.573,3.44]]],"from":"alibaba-cn"}},
        "qwen3.6-27b": {"contextWindow":262144,"maxTokens":65536,"input":["text","image"],"price":{"cur":"USD","rates":[0.449149,0.449149,2.694894],"from":"alibaba-cn"}},
        "qwen3.6-35b-a3b": {"contextWindow":262144,"maxTokens":65536,"input":["text","image"],"price":{"cur":"USD","rates":[0.269489,0.269489,1.616936],"from":"alibaba-cn"}},
        "qwen3.6-flash": {"contextWindow":1000000,"maxTokens":65536,"input":["text","image"],"price":{"cur":"USD","rates":[0.165,0.0165,0.99,0.20625],"tiers":[[256000,[0.66,0.066,3.961,0.825]]],"from":"alibaba-cn"}},
        "qwen3.6-plus": {"contextWindow":1000000,"maxTokens":65536,"input":["text","image"],"price":{"cur":"USD","rates":[0.276,0.0276,1.651,0.345],"tiers":[[256000,[1.101,0.1101,6.602,1.37625]]],"from":"alibaba-cn"}},
        "qwen3.6-plus-free": {"contextWindow":262144,"maxTokens":65536,"input":["text","image"]},
        "qwen3.7-flash": {"contextWindow":1000000,"maxTokens":131072,"input":["text","image"],"price":{"cur":"USD","rates":[0.02962,0.005924,0.1185,0.03703],"tiers":[[32000,[0.08887,0.017774,0.35549,0.11109]],[256000,[0.17774,0.035548,0.71098,0.22218]]],"from":"alibaba-cn"}},
        "qwen3.7-max": {"contextWindow":1000000,"maxTokens":131072,"input":["text"],"price":{"cur":"USD","rates":[1.65,0.33,4.951,2.0625],"from":"alibaba-cn"}},
        "qwen3.7-plus": {"contextWindow":1000000,"maxTokens":131072,"input":["text","image"],"price":{"cur":"USD","rates":[0.2208,0.04416,0.8808,0.276],"tiers":[[256000,[0.6608,0.13216,2.6408,0.826]]],"from":"alibaba-cn"}},
        "qwen3.8-flash": {"contextWindow":1000000,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","xhigh":"xhigh"},"price":{"cur":"USD","rates":[0.11875,0.014844,0.40073,0.185547],"from":"alibaba-cn"}},
        "qwen3.8-max": {"contextWindow":1000000,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","xhigh":"xhigh"},"price":{"cur":"USD","rates":[1.77744,0.22218,5.33231,2.22179],"from":"alibaba-cn"}},
        "qwen3.8-omni-flash": {"contextWindow":1000000,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","xhigh":"xhigh"},"price":{"cur":"USD","rates":[0.113,0.014,0.382],"from":"alibaba-cn"}},
        "qwen4-35b-a3b": {"contextWindow":1000000,"maxTokens":262144,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","high":"high","xhigh":"xhigh"},"price":{"cur":"USD","rates":[0.059939,0.002997,0.359633,0.074923],"from":"alibaba-cn"}},
        "qwen4-max": {"contextWindow":1000000,"maxTokens":262144,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","high":"high","xhigh":"xhigh"},"price":{"cur":"USD","rates":[1.497163,0.074858,4.491489,1.871454],"from":"alibaba-cn"}},
        "qwen4-max-free": {"contextWindow":1000000,"maxTokens":262144,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","xhigh":"xhigh"}},
        "ring-2.6-1t-free": {"contextWindow":262000,"maxTokens":66000,"input":["text"]},
        "seaglass-alpha-free": {"contextWindow":1048576,"maxTokens":131072,"input":["text"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"}},
        "seed-2.0-code-preview-260328": {"contextWindow":262144,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"off":"none","minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[0.5,0.1,3],"tiers":[[128000,[1,0.2,6]]],"from":"byteplus"}},
        "seed-2.0-lite-260428": {"contextWindow":262144,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"off":"none","minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[0.25,0.05,2],"tiers":[[128000,[0.5,0.1,4]]],"from":"byteplus"}},
        "seed-2.0-mini-260428": {"contextWindow":262144,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"off":"none","minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[0.1,0.02,0.4],"tiers":[[128000,[0.2,0.04,0.8]]],"from":"byteplus"}},
        "seed-2.0-pro-260328": {"contextWindow":262144,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"off":"none","minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[0.5,0.1,3],"tiers":[[128000,[1,0.2,6]]],"from":"byteplus"}},
        "sensenova-6.8-flash-lite": {"contextWindow":262144,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"off":"none","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0,0,0],"from":"sensenova"}},
        "solar-mini-4.5": {"contextWindow":524288,"maxTokens":131072,"input":["text"],"reasoningEfforts":{"off":"none","minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[0.1,0.01,0.4],"from":"upstage"}},
        "solar-mini4": {"contextWindow":524288,"maxTokens":131072,"input":["text"],"reasoningEfforts":{"off":"none","minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[0.1,0.01,0.4],"from":"upstage"}},
        "solar-pro4": {"contextWindow":524288,"maxTokens":131072,"input":["text"],"reasoningEfforts":{"off":"none","minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"},"price":{"cur":"USD","rates":[0.3,0.06,1.2],"from":"upstage"}},
        "sonar": {"contextWindow":128000,"maxTokens":4096,"input":["text"],"price":{"cur":"USD","rates":[1,1,1],"from":"perplexity"}},
        "sonar-deep-research": {"contextWindow":128000,"maxTokens":32768,"input":["text"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[2,2,8],"from":"perplexity"}},
        "sonar-pro": {"contextWindow":200000,"maxTokens":8192,"input":["text","image"],"price":{"cur":"USD","rates":[3,3,15],"from":"perplexity"}},
        "sonar-reasoning-pro": {"contextWindow":128000,"maxTokens":4096,"input":["text","image"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[2,2,8],"from":"perplexity"}},
        "space-bunny": {"contextWindow":1048576,"maxTokens":524288,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"}},
        "space-bunny-free": {"contextWindow":1048576,"maxTokens":524288,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"}},
        "step-1o-turbo-vision": {"contextWindow":32768,"maxTokens":32768,"input":["text","image"],"price":{"cur":"USD","rates":[0.37429,0.074858,1.1977],"from":"stepfun"}},
        "step-3.5-flash": {"contextWindow":256000,"maxTokens":256000,"input":["text"],"reasoningEfforts":{"low":"low","high":"high"},"price":{"cur":"USD","rates":[0.10461,0.02092,0.31384],"from":"stepfun"}},
        "step-3.5-flash-2603": {"contextWindow":256000,"maxTokens":256000,"input":["text"],"reasoningEfforts":{"low":"low","high":"high"},"price":{"cur":"USD","rates":[0.10461,0.02092,0.31384],"from":"stepfun"}},
        "step-3.7-flash": {"contextWindow":262144,"maxTokens":262144,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[0.20175,0.04035,1.21052],"from":"stepfun"}},
        "step-5": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[1.05043,0.10504,3.00124],"from":"stepfun"}},
        "step-5-preview": {"contextWindow":1000000,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"},"price":{"cur":"USD","rates":[1.04613,0.10461,2.98895],"from":"stepfun"}},
        "step-5-preview-free": {"contextWindow":1000000,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"low":"low","medium":"medium","high":"high"}},
        "step-router-v1": {"contextWindow":256000,"maxTokens":65536,"input":["text"]},
        "step-tts-2": {"input":["text"]},
        "stepaudio-2.5-chat": {"input":["text"],"price":{"cur":"USD","rates":[1.9463,0.44915,4.7909],"from":"stepfun"}},
        "stepaudio-2.5-tts": {"input":["text"]},
        "subq-savant-1.4-free": {"contextWindow":4194304,"maxTokens":4194304,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "text-embedding-3-large": {"contextWindow":8191,"maxTokens":3072,"input":["text"],"price":{"cur":"USD","rates":[0.13,0.13,0],"from":"openai"}},
        "text-embedding-3-small": {"contextWindow":8191,"maxTokens":1536,"input":["text"],"price":{"cur":"USD","rates":[0.02,0.02,0],"from":"openai"}},
        "text-embedding-ada-002": {"contextWindow":8192,"maxTokens":1536,"input":["text"],"price":{"cur":"USD","rates":[0.1,0.1,0],"from":"openai"}},
        "tidepool-alpha-free": {"contextWindow":1048576,"maxTokens":131072,"input":["text"],"reasoningEfforts":{"minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":"max"}},
        "tinsel-alpha-free": {"contextWindow":1048576,"maxTokens":524288,"input":["text","image"],"reasoningEfforts":{"max":"max"}},
        "tiny-aya-earth": {"contextWindow":8000,"maxTokens":8000,"input":["text"]},
        "tiny-aya-fire": {"contextWindow":8000,"maxTokens":8000,"input":["text"]},
        "tiny-aya-global": {"contextWindow":8000,"maxTokens":8000,"input":["text"]},
        "tiny-aya-water": {"contextWindow":8000,"maxTokens":8000,"input":["text"]},
        "tongyi-intent-detect-v3": {"contextWindow":8192,"maxTokens":1024,"input":["text"],"price":{"cur":"USD","rates":[0.058,0.058,0.144],"from":"alibaba-cn"}},
        "trinity-large-preview-free": {"contextWindow":131072,"maxTokens":131072,"input":["text"]},
        "voxtral-mini-tts-latest": {"input":["text"]},
        "voxtral-small-2507": {"contextWindow":32768,"maxTokens":32000,"input":["text"],"price":{"cur":"USD","rates":[0.1,0.1,0.3],"from":"mistral"}},
        "voxtral-small-latest": {"contextWindow":32768,"maxTokens":32000,"input":["text"],"price":{"cur":"USD","rates":[0.1,0.1,0.3],"from":"mistral"}},
        "wan2.7-image": {"contextWindow":8192,"input":["text","image"]},
        "wan2.7-image-pro": {"contextWindow":8192,"input":["text","image"]},
        "x-preview-f-free": {"contextWindow":1000000,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "zai-glm-5.3": {"contextWindow":1048576,"maxTokens":131072,"input":["text"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "zai-glm-5.3-flash": {"contextWindow":1048576,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
        "zai-glm-5.4": {"contextWindow":1048576,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"low":"low","high":"high","max":"max"}},
      },
    },
    openRouter: {
      source: "https://openrouter.ai/api/v1/models",
      models: {
        "aion-2.0": {"contextWindow":131072,"maxTokens":32768,"input":["text"]},
        "aion-3.0": {"contextWindow":131072,"maxTokens":32768,"input":["text"]},
        "aion-3.0-mini": {"contextWindow":131072,"maxTokens":32768,"input":["text"]},
        "aion-3.5": {"contextWindow":262144,"maxTokens":32768,"input":["text"],"reasoningEfforts":{"max":"max","high":"high","low":"low"}},
        "aion-3.5-mini": {"contextWindow":262144,"maxTokens":32768,"input":["text"],"reasoningEfforts":{"max":"max","high":"high","low":"low"}},
        "aion-rp-llama-3.1-8b": {"contextWindow":32768,"maxTokens":29491,"input":["text"]},
        "auto": {"contextWindow":2000000,"input":["text","image"]},
        "auto-beta": {"contextWindow":2000000,"maxTokens":128000,"input":["text","image"]},
        "auto-code": {"contextWindow":2000000,"maxTokens":128000,"input":["text","image"]},
        "beam-1.0-501b-a23b": {"contextWindow":1048576,"maxTokens":943718,"input":["text"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low"}},
        "bodybuilder": {"contextWindow":128000,"input":["text"]},
        "claude-fable-latest": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low"}},
        "claude-haiku-latest": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low","off":"none"}},
        "claude-mythos-5": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low"}},
        "claude-mythos-5.1": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low"}},
        "claude-mythos-5.2": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low"}},
        "claude-opus-latest": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low"}},
        "claude-sonnet-latest": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low"}},
        "command-a": {"contextWindow":256000,"maxTokens":8192,"input":["text"]},
        "command-a-plus": {"contextWindow":192000,"maxTokens":64000,"input":["text","image"]},
        "cydonia-24b-v4.1": {"contextWindow":131072,"maxTokens":117964,"input":["text"]},
        "daisyrose-27b": {"contextWindow":262144,"maxTokens":235929,"input":["text","image"],"reasoningEfforts":{"xhigh":"xhigh","medium":"medium","low":"low","off":"none"}},
        "deepseek-chat": {"contextWindow":163840,"maxTokens":16384,"input":["text"]},
        "deepseek-chat-v3-0324": {"contextWindow":163840,"maxTokens":147456,"input":["text"]},
        "deepseek-chat-v3.1": {"contextWindow":163840,"maxTokens":147456,"input":["text"]},
        "deepseek-flash-latest": {"contextWindow":1048576,"maxTokens":384000,"input":["text","image"],"reasoningEfforts":{"max":"max","high":"high","low":"low","off":"none"}},
        "deepseek-pro-latest": {"contextWindow":1048576,"maxTokens":393216,"input":["text"],"reasoningEfforts":{"max":"max","high":"high","low":"low","off":"none"}},
        "deepseek-r1t2-chimera": {"contextWindow":131072,"maxTokens":32768,"input":["text"]},
        "deepseek-v3.2-exp": {"contextWindow":163840,"maxTokens":147456,"input":["text"]},
        "deepseek-v4-flash-latest": {"contextWindow":1048576,"maxTokens":943718,"input":["text"],"reasoningEfforts":{"max":"max","high":"high","low":"low","off":"none"}},
        "dolphin-mistral-24b-venice-edition": {"contextWindow":128000,"maxTokens":8192,"input":["text"]},
        "ember-1": {"contextWindow":1048576,"maxTokens":943718,"input":["text","image"],"reasoningEfforts":{"max":"max","high":"high","low":"low","off":"none"}},
        "ergo-1.0": {"contextWindow":1048576,"maxTokens":131072,"input":["text"]},
        "ernie-5.5-flash-preview": {"contextWindow":1024000,"maxTokens":921600,"input":["text"],"reasoningEfforts":{"high":"high","medium":"medium","low":"low","off":"none"}},
        "ernie-light-dt-1.0-intl": {"contextWindow":1024000,"maxTokens":131072,"input":["text"],"reasoningEfforts":{"max":"max","high":"high","low":"low","off":"none"}},
        "extract": {"contextWindow":1000000,"maxTokens":900000,"input":["text","image"]},
        "flint-latest": {"contextWindow":262144,"maxTokens":235929,"input":["text"]},
        "flint-v1.1": {"contextWindow":262144,"maxTokens":235929,"input":["text"]},
        "free": {"contextWindow":200000,"input":["text","image"]},
        "fugu-max": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high"}},
        "fugu-ultra": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high"}},
        "fugu-ultra-v2": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high"}},
        "fusion": {"contextWindow":1000000,"input":["text"]},
        "gemini-2.5-pro-preview": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"]},
        "gemini-3-pro-image-preview": {"contextWindow":65536,"maxTokens":32768,"input":["text","image"]},
        "gemini-3.1-flash-image-preview": {"contextWindow":65536,"maxTokens":58982,"input":["text","image"],"reasoningEfforts":{"high":"high","minimal":"minimal","off":"none"}},
        "gemini-3.1-flash-lite-preview": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"high":"high","medium":"medium","low":"low","minimal":"minimal","off":"none"}},
        "gemini-carbon-latest": {"contextWindow":1048576,"maxTokens":943718,"input":["text","image"],"reasoningEfforts":{"high":"high","medium":"medium","low":"low"}},
        "gemini-hydrogen-latest": {"contextWindow":1048576,"maxTokens":943718,"input":["text","image"],"reasoningEfforts":{"xhigh":"xhigh","high":"high","medium":"medium","low":"low"}},
        "gemini-nano-banana-2.1": {"contextWindow":65536,"maxTokens":58982,"input":["text","image"],"reasoningEfforts":{"high":"high","minimal":"minimal","off":"none"}},
        "gemini-nano-banana-3": {"contextWindow":131072,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"high":"high","minimal":"minimal","off":"none"}},
        "gemini-neon-latest": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"xhigh":"xhigh","high":"high","medium":"medium","low":"low"}},
        "gemini-omni-1.1-flash": {"contextWindow":131072,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"high":"high","low":"low"}},
        "gemini-omni-1.2-flash": {"contextWindow":131072,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"high":"high","low":"low"}},
        "gemma-2-27b-it": {"contextWindow":8192,"maxTokens":2048,"input":["text"]},
        "gemma-3-12b-it": {"contextWindow":131072,"maxTokens":16384,"input":["text","image"]},
        "gemma-3-27b-it": {"contextWindow":131072,"maxTokens":16384,"input":["text","image"]},
        "gemma-3-4b-it": {"contextWindow":131072,"maxTokens":16384,"input":["text","image"]},
        "glimpse": {"contextWindow":262144,"maxTokens":256000,"input":["text","image"]},
        "glm-flash-latest": {"contextWindow":1048576,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"max":"max","high":"high","low":"low"}},
        "glm-latest": {"contextWindow":1048576,"maxTokens":943718,"input":["text","image"],"reasoningEfforts":{"max":"max","high":"high","low":"low"}},
        "gpt-4.1-nano": {"contextWindow":1047576,"maxTokens":942818,"input":["text","image"]},
        "gpt-4o-2024-05-13": {"contextWindow":128000,"maxTokens":4096,"input":["text","image"]},
        "gpt-4o-mini-2024-07-18": {"contextWindow":128000,"maxTokens":16384,"input":["text","image"]},
        "gpt-5-image": {"contextWindow":400000,"maxTokens":128000,"input":["text","image"]},
        "gpt-5.2-chat": {"contextWindow":128000,"maxTokens":32000,"input":["text","image"]},
        "gpt-5.4-image-2": {"contextWindow":272000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"xhigh":"xhigh","high":"high","medium":"medium","low":"low","off":"none"}},
        "gpt-5.6-cyber": {"contextWindow":400000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low","off":"none"}},
        "gpt-5.6-luna-pro": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low","off":"none"}},
        "gpt-5.6-sol-pro": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low","off":"none"}},
        "gpt-5.6-terra-pro": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low","off":"none"}},
        "gpt-6-astra-pro": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low"}},
        "gpt-6-luna-pro": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low","off":"none"}},
        "gpt-6-sol-pro": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low","off":"none"}},
        "gpt-6.1-sol-pro": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low"}},
        "gpt-6.1-terra-pro": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low"}},
        "gpt-6.2-astra-pro": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low"}},
        "gpt-6.2-sol-pro": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low"}},
        "gpt-astra-latest": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low"}},
        "gpt-audio": {"contextWindow":128000,"maxTokens":16384,"input":["text"]},
        "gpt-audio-mini": {"contextWindow":128000,"maxTokens":16384,"input":["text"]},
        "gpt-chat-latest": {"contextWindow":400000,"maxTokens":128000,"input":["text","image"]},
        "gpt-luna-latest": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low","off":"none"}},
        "gpt-mini-latest": {"contextWindow":400000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"xhigh":"xhigh","high":"high","medium":"medium","low":"low","off":"none"}},
        "gpt-oss-120b": {"contextWindow":131072,"maxTokens":117964,"input":["text"],"reasoningEfforts":{"high":"high","medium":"medium","low":"low"}},
        "gpt-oss-20b": {"contextWindow":131072,"maxTokens":117964,"input":["text"],"reasoningEfforts":{"high":"high","medium":"medium","low":"low"}},
        "gpt-oss-safeguard-20b": {"contextWindow":131072,"maxTokens":65536,"input":["text"]},
        "gpt-sol-latest": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low"}},
        "gpt-terra-latest": {"contextWindow":1050000,"maxTokens":128000,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low","off":"none"}},
        "granite-4.2-8b": {"contextWindow":131072,"maxTokens":117964,"input":["text"],"reasoningEfforts":{"high":"high","low":"low","off":"none"}},
        "grok-4.20": {"contextWindow":2000000,"maxTokens":1800000,"input":["text","image"]},
        "grok-4.20-multi-agent": {"contextWindow":2000000,"maxTokens":1800000,"input":["text","image"],"reasoningEfforts":{"xhigh":"xhigh","high":"high","medium":"medium","low":"low"}},
        "grok-latest": {"contextWindow":500000,"maxTokens":450000,"input":["text","image"],"reasoningEfforts":{"xhigh":"xhigh","high":"high","medium":"medium","low":"low"}},
        "hermes-4-405b": {"contextWindow":131072,"maxTokens":117964,"input":["text"]},
        "hy-mt2-1.8b": {"contextWindow":8192,"maxTokens":4096,"input":["text"]},
        "hy-mt2-30b-a3b": {"contextWindow":8192,"maxTokens":4096,"input":["text"]},
        "hy-mt2-7b": {"contextWindow":8192,"maxTokens":4096,"input":["text"]},
        "inkling": {"contextWindow":1048576,"maxTokens":471859,"input":["text","image"],"reasoningEfforts":{"max":"max","high":"high","medium":"medium","low":"low","minimal":"minimal","off":"none"}},
        "inkling-2-mini": {"contextWindow":1048576,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"max":"max","high":"high","medium":"medium","low":"low","minimal":"minimal","off":"none"}},
        "inkling-2-small": {"contextWindow":1048576,"maxTokens":943718,"input":["text","image"],"reasoningEfforts":{"max":"max","high":"high","medium":"medium","low":"low","minimal":"minimal"}},
        "inkling-small": {"contextWindow":524288,"maxTokens":262144,"input":["text","image"],"reasoningEfforts":{"max":"max","high":"high","medium":"medium","low":"low","minimal":"minimal","off":"none"}},
        "jev-router": {"contextWindow":1000000,"maxTokens":128000,"input":["text","image"]},
        "kimi-latest": {"contextWindow":1048576,"maxTokens":943718,"input":["text","image"],"reasoningEfforts":{"max":"max","high":"high","low":"low","off":"none"}},
        "kimi-pro-latest": {"contextWindow":1048576,"maxTokens":943718,"input":["text","image"],"reasoningEfforts":{"max":"max","high":"high","low":"low","off":"none"}},
        "l3-lunaris-8b": {"contextWindow":8192,"maxTokens":7372,"input":["text"]},
        "lfm-2.5-24b-a2b": {"contextWindow":128000,"maxTokens":8192,"input":["text"]},
        "lfm-3.1.7b": {"contextWindow":262144,"maxTokens":8192,"input":["text"]},
        "ling-3.2-air": {"contextWindow":262144,"maxTokens":32768,"input":["text","image"]},
        "lingsante-3.1-air-vl": {"contextWindow":131072,"maxTokens":32768,"input":["text","image"]},
        "llama-3.1-70b-instruct": {"contextWindow":131072,"maxTokens":8192,"input":["text"]},
        "llama-3.1-8b-instruct": {"contextWindow":131072,"maxTokens":117964,"input":["text"]},
        "llama-3.2-3b-instruct": {"contextWindow":131072,"maxTokens":117964,"input":["text"]},
        "llama-3.3-70b-instruct": {"contextWindow":131072,"maxTokens":32768,"input":["text"]},
        "llama-4-maverick": {"contextWindow":524288,"maxTokens":32768,"input":["text","image"]},
        "llama-4-scout": {"contextWindow":1310720,"maxTokens":16384,"input":["text","image"]},
        "llama-guard-4-12b": {"contextWindow":163840,"maxTokens":16384,"input":["text","image"]},
        "midm-k-3.0-pro": {"contextWindow":261795,"maxTokens":235615,"input":["text"]},
        "mimo-v2.6-flash-mopd": {"contextWindow":1048576,"maxTokens":32768,"input":["text","image"]},
        "mistral-large-4.0": {"contextWindow":1048576,"maxTokens":262144,"input":["text","image"],"reasoningEfforts":{"high":"high","off":"none"}},
        "mistral-medium-3.5": {"contextWindow":262144,"maxTokens":209715,"input":["text","image"],"reasoningEfforts":{"high":"high","off":"none"}},
        "mistral-nemo": {"contextWindow":131072,"maxTokens":16384,"input":["text"]},
        "mistral-small-24b-instruct-2501": {"contextWindow":32768,"maxTokens":16384,"input":["text"]},
        "mistral-small-3.1-24b-instruct": {"contextWindow":128000,"maxTokens":102400,"input":["text","image"]},
        "mistral-small-3.2-24b-instruct": {"contextWindow":131072,"maxTokens":16384,"input":["text","image"]},
        "morph-v3-fast": {"contextWindow":262144,"maxTokens":131072,"input":["text"]},
        "morph-v3-large": {"contextWindow":262144,"maxTokens":131072,"input":["text"]},
        "motif-3": {"contextWindow":262144,"maxTokens":235929,"input":["text"]},
        "muse-ember": {"contextWindow":1048576,"maxTokens":943718,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low","minimal":"minimal"}},
        "muse-glimmer-30b": {"contextWindow":131072,"maxTokens":16384,"input":["text","image"],"reasoningEfforts":{"xhigh":"xhigh","high":"high","medium":"medium","low":"low"}},
        "muse-spark-open": {"contextWindow":1048576,"maxTokens":943718,"input":["text","image"],"reasoningEfforts":{"xhigh":"xhigh","high":"high","medium":"medium","low":"low"}},
        "muse-wonder": {"contextWindow":1048576,"maxTokens":943718,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low","minimal":"minimal"}},
        "mythomax-l2-13b": {"contextWindow":4096,"maxTokens":3686,"input":["text"]},
        "nemotron-3-nano-30b-a3b": {"contextWindow":262144,"maxTokens":235929,"input":["text"]},
        "nemotron-3-nano-omni-30b-a3b-reasoning": {"contextWindow":256000,"maxTokens":65536,"input":["text","image"]},
        "nemotron-3-super-120b-a12b": {"contextWindow":262144,"maxTokens":16384,"input":["text"],"reasoningEfforts":{"medium":"medium","low":"low","off":"none"}},
        "nemotron-3-ultra-550b-a55b": {"contextWindow":262144,"maxTokens":235929,"input":["text"],"reasoningEfforts":{"high":"high","medium":"medium","off":"none"}},
        "nemotron-3.5-lightning": {"contextWindow":1048576,"maxTokens":235929,"input":["text"]},
        "nemotron-3.5-super-vl": {"contextWindow":1048576,"maxTokens":943718,"input":["text","image"]},
        "nova-lite-v1": {"contextWindow":300000,"maxTokens":5120,"input":["text","image"]},
        "nova-micro-v1": {"contextWindow":128000,"maxTokens":5120,"input":["text"]},
        "nova-pro-v1": {"contextWindow":300000,"maxTokens":5120,"input":["text","image"]},
        "palmyra-x5": {"contextWindow":1040000,"maxTokens":8192,"input":["text"]},
        "pareto-code": {"contextWindow":2000000,"input":["text"]},
        "pareto-latest": {"contextWindow":262144,"input":["text","image"]},
        "particle-1": {"contextWindow":1048576,"maxTokens":943718,"input":["text","image"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low","minimal":"minimal","off":"none"}},
        "perceptron-mk1": {"contextWindow":32768,"maxTokens":8192,"input":["text","image"]},
        "perceptron-mk1.5": {"contextWindow":36864,"maxTokens":8192,"input":["text","image"],"reasoningEfforts":{"high":"high","medium":"medium","low":"low","minimal":"minimal","off":"none"}},
        "phi-4": {"contextWindow":16384,"maxTokens":14745,"input":["text"]},
        "pixtral-large-2502": {"contextWindow":128000,"maxTokens":102400,"input":["text","image"]},
        "qwen-2.5-72b-instruct": {"contextWindow":32768,"maxTokens":16384,"input":["text"]},
        "qwen-2.5-coder-32b-instruct": {"contextWindow":32768,"maxTokens":29491,"input":["text"]},
        "qwen2.5-vl-72b-instruct": {"contextWindow":128000,"maxTokens":115200,"input":["text","image"]},
        "qwen3-14b": {"contextWindow":40960,"maxTokens":16384,"input":["text"]},
        "qwen3-235b-a22b-2507": {"contextWindow":262144,"maxTokens":16384,"input":["text"]},
        "qwen3-30b-a3b": {"contextWindow":40960,"maxTokens":16384,"input":["text"]},
        "qwen3-30b-a3b-instruct-2507": {"contextWindow":262144,"maxTokens":235929,"input":["text"]},
        "qwen3-32b": {"contextWindow":131072,"maxTokens":16384,"input":["text"]},
        "qwen3-coder-30b-a3b-instruct": {"contextWindow":262144,"maxTokens":235929,"input":["text"]},
        "qwen3-coder-next": {"contextWindow":262144,"maxTokens":235929,"input":["text"]},
        "qwen3-next-80b-a3b-instruct": {"contextWindow":262144,"maxTokens":235929,"input":["text"]},
        "qwen3-vl-235b-a22b-instruct": {"contextWindow":262144,"maxTokens":32768,"input":["text","image"]},
        "qwen3-vl-30b-a3b-instruct": {"contextWindow":262144,"maxTokens":16384,"input":["text","image"]},
        "qwen3-vl-8b-instruct": {"contextWindow":262144,"maxTokens":235929,"input":["text","image"]},
        "qwen3.5-9b": {"contextWindow":262144,"maxTokens":40960,"input":["text","image"]},
        "qwen3.5-flash-02.23": {"contextWindow":1000000,"maxTokens":65536,"input":["text","image"]},
        "qwen3.5-plus-02.15": {"contextWindow":1000000,"maxTokens":65536,"input":["text","image"]},
        "qwen3.5-plus-20260420": {"contextWindow":1000000,"maxTokens":65536,"input":["text","image"]},
        "qwen3.8-2.4t-a95b": {"contextWindow":1000000,"maxTokens":900000,"input":["text"],"reasoningEfforts":{"xhigh":"xhigh","medium":"medium","low":"low"}},
        "qwen3.8-27b": {"contextWindow":1024000,"maxTokens":235929,"input":["text","image"],"reasoningEfforts":{"xhigh":"xhigh","medium":"medium","low":"low","off":"none"}},
        "qwen3.8-max-0902": {"contextWindow":1000000,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"xhigh":"xhigh","high":"high","medium":"medium","low":"low","minimal":"minimal"}},
        "qwen3.8-max-prime": {"contextWindow":1000000,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"xhigh":"xhigh","high":"high","medium":"medium","low":"low","minimal":"minimal"}},
        "reka-edge": {"contextWindow":16384,"maxTokens":14745,"input":["text","image"]},
        "reka-flash-3": {"contextWindow":65536,"maxTokens":58982,"input":["text"]},
        "relace-apply-3": {"contextWindow":256000,"maxTokens":128000,"input":["text"]},
        "relace-search": {"contextWindow":256000,"maxTokens":128000,"input":["text"]},
        "ripple-65b-preview": {"contextWindow":131072,"maxTokens":117964,"input":["text"]},
        "sakana-namazu": {"contextWindow":262144,"maxTokens":65536,"input":["text","image"],"reasoningEfforts":{"high":"high","off":"none"}},
        "schematron-v2-small": {"contextWindow":128000,"maxTokens":8192,"input":["text"]},
        "schematron-v2-turbo": {"contextWindow":128000,"maxTokens":8192,"input":["text"]},
        "seed-2.0-lite": {"contextWindow":262144,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"high":"high","medium":"medium","low":"low","minimal":"minimal","off":"none"}},
        "seed-2.0-mini": {"contextWindow":262144,"maxTokens":131072,"input":["text","image"],"reasoningEfforts":{"high":"high","medium":"medium","low":"low","minimal":"minimal","off":"none"}},
        "seed-2.1-turbo": {"contextWindow":262144,"maxTokens":235929,"input":["text","image"]},
        "skyfall-36b-v2": {"contextWindow":32768,"maxTokens":29491,"input":["text"]},
        "solar-pro-4-contributor": {"contextWindow":524288,"maxTokens":131072,"input":["text"],"reasoningEfforts":{"max":"max","xhigh":"xhigh","high":"high","medium":"medium","low":"low","minimal":"minimal","off":"none"}},
        "sonar-pro-search": {"contextWindow":200000,"maxTokens":8000,"input":["text","image"]},
        "summarize": {"contextWindow":1000000,"maxTokens":4000,"input":["text","image"]},
        "switchyard": {"contextWindow":1000000,"input":["text"]},
        "ternary-bonsai-2-27b": {"contextWindow":262144,"maxTokens":32768,"input":["text","image"],"reasoningEfforts":{"xhigh":"xhigh","medium":"medium","off":"none"}},
        "ternary-bonsai-2-9b": {"contextWindow":262144,"maxTokens":65536,"input":["text","image"]},
        "toolcall": {"contextWindow":1000000,"maxTokens":900000,"input":["text"]},
        "ui-tars-1.5-7b": {"contextWindow":128000,"maxTokens":2048,"input":["text","image"]},
        "unslopnemo-12b": {"contextWindow":1024000,"maxTokens":819200,"input":["text"]},
        "voxtral-small-24b-2507": {"contextWindow":32768,"maxTokens":26214,"input":["text"]},
      },
    },
    endpoints: {
      source: "https://models.dev/api.json",
      narrowed: {
        "${snowflake_account}.snowflakecomputing.com/api/cortex": {
          "claude-sonnet-4.5": {"contextWindow":200000},
        },
        "agentrouter.org": {
          "deepseek-v4-flash": {"input":["text"]},
        },
        "ai-gateway.helicone.ai": {
          "claude-sonnet-4": {"contextWindow":200000},
          "claude-sonnet-4.5-20250929": {"contextWindow":200000},
          "deepseek-v3.1-terminus": {"contextWindow":128000},
          "gpt-5-codex": {"input":["text"]},
          "gpt-5-pro": {"input":["text"],"contextWindow":128000},
          "llama-3.1-8b-instruct": {"contextWindow":16384},
          "llama-4-maverick": {"contextWindow":131072},
          "llama-4-scout": {"contextWindow":131072},
          "sonar-pro": {"input":["text"]},
          "sonar-reasoning-pro": {"input":["text"]},
        },
        "ai.zenifra.com": {
          "kimi-k2.5": {"contextWindow":229376},
          "kimi-k2.7-code": {"contextWindow":229376},
        },
        "aistupidlevel.info": {
          "auto": {"input":["text"],"contextWindow":262144},
        },
        "aki.io": {
          "qwen3.8-27b": {"input":["text"],"contextWindow":262144},
        },
        "api-gateway.merge.dev/ai-sdk": {
          "claude-sonnet-4.5-20250929": {"contextWindow":200000},
          "deepseek-r1-0528": {"contextWindow":65536},
          "deepseek-v3.2": {"contextWindow":128000},
          "deepseek-v4-flash": {"input":["text"]},
          "gemini-2.5-flash-image": {"contextWindow":32768},
          "gemini-3.1-flash-image": {"contextWindow":32768},
          "gemini-embedding-2": {"input":["text"]},
          "gemma-3-27b-it": {"input":["text"]},
          "gemma-4-26b-a4b-it": {"input":["text"]},
          "gemma-4-31b-it": {"input":["text"]},
          "gpt-oss-safeguard-20b": {"contextWindow":4096},
          "inkling": {"input":["text"]},
          "kimi-k2.5": {"input":["text"],"contextWindow":131072},
          "magistral-medium-latest": {"input":["text"],"contextWindow":128000},
          "mistral-large-latest": {"contextWindow":262144},
          "qwen3-next-80b-a3b-instruct": {"contextWindow":131072},
          "qwen3-vl-235b-a22b-instruct": {"contextWindow":131072},
          "qwen3-vl-30b-a3b-instruct": {"contextWindow":131072},
          "qwen3-vl-8b-instruct": {"input":["text"]},
          "qwen3.5-122b-a10b": {"input":["text"],"contextWindow":131072},
          "qwen3.5-27b": {"input":["text"],"contextWindow":131072},
          "qwen3.5-35b-a3b": {"input":["text"],"contextWindow":131072},
          "qwen3.5-397b-a17b": {"input":["text"],"contextWindow":131072},
          "qwen3.5-flash": {"input":["text"]},
          "qwen3.5-plus": {"input":["text"]},
          "qwen3.6-35b-a3b": {"input":["text"]},
          "qwen3.6-flash": {"input":["text"]},
          "qwen3.6-plus": {"input":["text"]},
          "qwen3.8-2.4t-a95b": {"contextWindow":262144},
          "qwen3.8-27b": {"contextWindow":262144},
          "qwen3.8-flash": {"input":["text"]},
        },
        "api-sherlock.cloudferro.com": {
          "glm-5.3": {"contextWindow":262144},
          "llama-3.3-70b-instruct": {"contextWindow":70000},
        },
        "api.302.ai": {
          "claude-sonnet-4.5-20250929": {"contextWindow":200000},
          "deepseek-v3.2": {"contextWindow":128000},
          "gemini-3-pro-image-preview": {"contextWindow":32768},
          "ministral-14b-2512": {"contextWindow":128000},
          "mistral-large-2512": {"contextWindow":128000},
        },
        "api.abliteratedllm.dev": {
          "minimax-m3": {"contextWindow":512000},
          "qwen3.8-2.4t-a95b": {"contextWindow":262144},
          "qwen3.8-max": {"contextWindow":262144},
        },
        "api.aiand.com": {
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.aimlapi.com": {
          "claude-sonnet-4.5": {"contextWindow":200000},
          "claude-sonnet-4.6": {"contextWindow":200000},
          "deepseek-chat-v3-0324": {"contextWindow":128000},
          "deepseek-v4-flash": {"input":["text"]},
          "morph-v3-fast": {"contextWindow":81920},
          "qwen-plus": {"contextWindow":131000},
          "qwen3-next-80b-a3b-instruct": {"contextWindow":129024},
          "qwen3.8-2.4t-a95b": {"contextWindow":262144},
          "qwen3.8-27b": {"contextWindow":262144},
          "unslopnemo-12b": {"contextWindow":32768},
        },
        "api.aipowergrid.io": {
          "gpt-oss-120b": {"contextWindow":40000},
        },
        "api.ambient.xyz": {
          "deepseek-v4.1-flash-1017": {"input":["text"]},
          "minimax-m3": {"input":["text"],"contextWindow":131072},
          "qwen3-30b-a3b-instruct-2507": {"contextWindow":131072},
          "qwen3.6-27b": {"input":["text"],"contextWindow":32768},
          "qwen3.8-27b": {"contextWindow":32768},
        },
        "api.anyapi.ai": {
          "claude-sonnet-4.5": {"contextWindow":200000},
          "deepseek-v4-flash": {"input":["text"]},
        },
        "api.arcee.ai/api": {
          "deepseek-v4-pro": {"contextWindow":512000},
          "glm-5.2": {"contextWindow":262144},
          "inkling-small": {"input":["text"],"contextWindow":262144},
          "kimi-k3": {"input":["text"]},
        },
        "api.auriko.ai": {
          "deepseek-v4-flash": {"input":["text"]},
        },
        "api.berget.ai": {
          "gemma-4-31b-it": {"contextWindow":128000},
          "kimi-k3.1-pro": {"contextWindow":327680},
        },
        "api.cedarllm.com": {
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.cheapest-token.com": {
          "glm-5.3-flash": {"input":["text"]},
          "grok-4.6": {"contextWindow":200000},
        },
        "api.cline.bot/api": {
          "deepseek-v4-flash": {"input":["text"]},
        },
        "api.cloudcode.one": {
          "deepseek-v4.1-flash": {"input":["text"]},
        },
        "api.commandcode.ai/provider": {
          "deepseek-v4-flash": {"input":["text"]},
          "gpt-5.4": {"contextWindow":400000},
          "gpt-5.5": {"contextWindow":400000},
          "inkling": {"contextWindow":256000},
          "ling-3.1-flash": {"contextWindow":262144},
          "mistral-large-4": {"contextWindow":524288},
          "nemotron-3.5-super-vl": {"contextWindow":262144},
          "qwen3.6-plus": {"contextWindow":200000},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.concentrate.ai": {
          "claude-sonnet-4.5": {"contextWindow":200000},
          "ling-3.1-flash": {"contextWindow":262144},
          "ling-3.2-flash": {"contextWindow":262144},
          "mistral-large-4": {"contextWindow":470000},
          "nemotron-3.5-super-vl": {"contextWindow":262144},
          "qwen3.8-2.4t-a95b": {"contextWindow":262144},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.cortecs.ai": {
          "qwen2.5-vl-72b-instruct": {"contextWindow":32000},
          "qwen3-32b": {"contextWindow":16384},
          "qwen3.5-397b-a17b": {"input":["text"]},
          "qwen3.8-2.4t-a95b": {"contextWindow":262144},
        },
        "api.doubleword.ai": {
          "muse-glimmer-30b": {"input":["text"]},
          "muse-spark-open": {"input":["text"]},
        },
        "api.edenai.run": {
          "deepseek-chat": {"contextWindow":131072},
          "deepseek-v4-flash": {"input":["text"]},
          "gemini-2.5-flash-image": {"contextWindow":32768},
          "gpt-5.1-codex": {"contextWindow":272000},
          "gpt-5.1-codex-max": {"contextWindow":272000},
          "gpt-5.1-codex-mini": {"contextWindow":272000},
          "gpt-5.2-codex": {"contextWindow":272000},
          "gpt-6-astra-healthcare": {"contextWindow":922000},
          "gpt-6.1-sol-healthcare": {"contextWindow":922000},
          "gpt-6.2-astra-healthcare": {"contextWindow":922000},
          "gpt-6.2-sol-healthcare": {"contextWindow":922000},
          "inkling": {"contextWindow":524288},
          "qwen-mt-plus": {"contextWindow":4096},
        },
        "api.empiriolabs.ai": {
          "qwen4-35b-a3b": {"contextWindow":131072},
          "seed-2.0-lite": {"contextWindow":229096},
          "seed-2.0-mini": {"contextWindow":229156},
          "seed-2.1-turbo": {"contextWindow":229093},
        },
        "api.engy.ai": {
          "glm-5.2": {"contextWindow":262144},
          "glm-5.3": {"contextWindow":327680},
          "glm-5.3-flash": {"input":["text"],"contextWindow":327680},
          "qwen3.6-35b-a3b": {"input":["text"],"contextWindow":208192},
          "qwen3.8-27b": {"input":["text"]},
        },
        "api.entrim.ai": {
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.eu.munito.ai/inference": {
          "deepseek-v4-flash": {"input":["text"]},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.fortytwo.network": {
          "nemotron-3.5-super-vl": {"contextWindow":262144},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.githubcopilot.com": {
          "claude-opus-4.8": {"contextWindow":200000},
          "claude-sonnet-4.6": {"contextWindow":200000},
        },
        "api.gmi-serving.com": {
          "claude-opus-4.6": {"contextWindow":409600},
          "claude-opus-4.7": {"contextWindow":409600},
          "claude-sonnet-4.6": {"contextWindow":409600},
          "deepseek-v4-flash": {"input":["text"]},
          "kimi-k2.6": {"input":["text"],"contextWindow":65536},
          "kimi-k2.7-code-highspeed": {"input":["text"]},
          "qwen3.8-max": {"contextWindow":262144},
        },
        "api.greenpt.ai": {
          "gemma-3-27b-it": {"contextWindow":40000},
          "llama-3.3-70b-instruct": {"contextWindow":100000},
          "qwen3-coder-30b-a3b-instruct": {"contextWindow":128000},
        },
        "api.hpc-ai.com/inference": {
          "deepseek-v4-flash": {"input":["text"]},
        },
        "api.impossibl.com": {
          "claude-sonnet-4.5": {"contextWindow":200000},
          "deepseek-v4-flash": {"input":["text"]},
          "inkling": {"contextWindow":65536},
        },
        "api.inceptron.io": {
          "glm-5.3-flash": {"input":["text"]},
        },
        "api.inference.boundless.network": {
          "claude-fable-5.1": {"input":["text"],"contextWindow":262144},
          "claude-opus-5": {"input":["text"],"contextWindow":262144},
          "gpt-5.6-luna": {"input":["text"],"contextWindow":262144},
          "gpt-5.6-sol": {"input":["text"],"contextWindow":262144},
        },
        "api.inference.crusoecloud.com": {
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.inference.net": {
          "llama-3.2-3b-instruct": {"contextWindow":16000},
        },
        "api.inference.wandb.ai": {
          "deepseek-v4-flash-0731": {"contextWindow":262144},
          "minimax-m3": {"contextWindow":262144},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.inferenceapis.com": {
          "deepseek-v4-flash": {"input":["text"]},
          "minimax-m3": {"contextWindow":524288},
        },
        "api.inferris.ai": {
          "glm-5.3": {"contextWindow":131072},
          "glm-5.3-flash": {"input":["text"]},
          "kimi-k3": {"input":["text"],"contextWindow":262144},
          "kimi-k3.1-pro": {"input":["text"]},
        },
        "api.infomaniak.com/2/ai/$%7binfomaniak_product_id%7d": {
          "gemma-4-31b-it": {"input":["text"],"contextWindow":100000},
        },
        "api.intelligence.io.solutions/api": {
          "deepseek-r1-0528": {"contextWindow":128000},
          "gpt-oss-20b": {"contextWindow":64000},
          "kimi-k2-thinking": {"contextWindow":32768},
        },
        "api.iteracompute.com": {
          "deepseek-v4.1-flash": {"input":["text"]},
          "kimi-k2.7-code": {"input":["text"]},
        },
        "api.jalapeno-cloud.ai": {
          "deepseek-v4-flash": {"input":["text"]},
          "hy3": {"contextWindow":202752},
          "minimax-m3": {"contextWindow":524288},
          "qwen3-next-80b-a3b-instruct": {"contextWindow":129024},
          "qwen3-vl-235b-a22b-instruct": {"contextWindow":129024},
        },
        "api.jiekou.ai": {
          "claude-sonnet-4.5-20250929": {"contextWindow":200000},
          "qwen3-next-80b-a3b-instruct": {"contextWindow":65536},
        },
        "api.keln.ai": {
          "minimax-m3.1-flash": {"input":["text"]},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.kilo.ai/api/gateway": {
          "deepseek-v3.2": {"contextWindow":131072},
          "deepseek-v4-flash": {"input":["text"]},
          "free": {"input":["text"]},
          "gemini-2.5-flash-image": {"contextWindow":32768},
          "gemma-4-31b-it": {"contextWindow":65536},
          "glm-4.7-flash": {"contextWindow":131072},
          "inkling": {"contextWindow":524288},
          "kimi-k2": {"contextWindow":131072},
          "kimi-k3.1-pro": {"contextWindow":770000},
          "ling-3.0-flash-vl": {"contextWindow":131072},
          "ling-3.2-flash": {"contextWindow":262144},
          "llama-4-scout": {"contextWindow":327680},
          "minimax-m2.5": {"contextWindow":65536},
          "minimax-m3": {"contextWindow":524288},
          "nemotron-3.5-lightning": {"contextWindow":262144},
          "pareto-code": {"contextWindow":200000},
          "qwen3-32b": {"contextWindow":40960},
          "qwen3-vl-235b-a22b-instruct": {"contextWindow":131072},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.kitani.ai": {
          "llama-3.1-8b-instruct": {"contextWindow":8192},
          "ministral-8b-2512": {"input":["text"],"contextWindow":8192},
        },
        "api.klavo.ru": {
          "qwen3.6-35b-a3b": {"input":["text"],"contextWindow":208192},
        },
        "api.koscompute.com": {
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.kunavo.com": {
          "gpt-6.1-sol": {"input":["text"]},
          "gpt-6.1-terra": {"input":["text"]},
          "gpt-6.2-astra": {"input":["text"]},
          "gpt-6.2-sol": {"input":["text"]},
        },
        "api.llmgateway.io": {
          "auto": {"contextWindow":128000},
          "claude-sonnet-4.5": {"contextWindow":200000},
          "claude-sonnet-4.5-20250929": {"contextWindow":200000},
          "deepseek-v4-flash": {"input":["text"]},
          "deepseek-v4.1-flash": {"input":["text"]},
          "deepseek-v4.1-flash-1017": {"input":["text"],"contextWindow":262144},
          "gemma-4-26b-a4b-it": {"input":["text"]},
          "gemma-4-31b-it": {"input":["text"]},
          "glm-5.2": {"contextWindow":200000},
          "glm-5.3": {"contextWindow":262144},
          "gpt-5-nano": {"input":["text"]},
          "gpt-5.4": {"contextWindow":921600},
          "gpt-5.5": {"contextWindow":921600},
          "gpt-5.6-luna": {"contextWindow":921600},
          "gpt-5.6-sol": {"contextWindow":921600},
          "gpt-5.6-terra": {"contextWindow":921600},
          "gpt-6-astra": {"contextWindow":921600},
          "gpt-6-luna": {"contextWindow":921600},
          "gpt-6-sol": {"contextWindow":921600},
          "gpt-6.1-sol": {"contextWindow":921600},
          "gpt-6.1-terra": {"contextWindow":921600},
          "gpt-6.2-astra": {"contextWindow":921600},
          "gpt-6.2-sol": {"contextWindow":921600},
          "grok-4.3": {"input":["text"],"contextWindow":200000},
          "hy4-flash": {"contextWindow":524288},
          "kimi-k2": {"contextWindow":131072},
          "kimi-k3.1-pro-abliterated": {"input":["text"]},
          "ling-3.0-flash-vl": {"contextWindow":131072},
          "minimax-m3": {"contextWindow":524288},
          "qwen3-14b": {"contextWindow":16384},
          "qwen3-30b-a3b": {"contextWindow":8192},
          "qwen3-32b": {"contextWindow":32768},
          "qwen3-vl-30b-a3b-instruct": {"contextWindow":131072},
          "qwen3.6-27b": {"input":["text"],"contextWindow":16384},
          "qwen3.8-27b": {"input":["text"],"contextWindow":262000},
          "qwen3.8-flash": {"input":["text"]},
          "qwen4-35b-a3b": {"input":["text"]},
        },
        "api.lyceum.technology": {
          "qwen3.8-2.4t-a95b": {"contextWindow":262144},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.modelarts-maas.com": {
          "deepseek-v4-flash": {"input":["text"]},
        },
        "api.modeloracle.com/api": {
          "auto": {"contextWindow":1000000},
        },
        "api.modular.com": {
          "qwen3.8-27b": {"contextWindow":262134},
        },
        "api.moneo.one": {
          "gpt-5.6-luna": {"contextWindow":128000},
        },
        "api.morphllm.com": {
          "auto": {"input":["text"],"contextWindow":32000},
        },
        "api.munito.ai/inference": {
          "deepseek-v4-flash": {"input":["text"]},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.novita.ai": {
          "llama-3.1-8b-instruct": {"contextWindow":16384},
          "qwen3-vl-30b-a3b-instruct": {"contextWindow":131072},
        },
        "api.ofox.ai": {
          "glm-5.4": {"input":["text"]},
          "gpt-5-mini": {"contextWindow":256000},
        },
        "api.openai-compat.model-serving.eu01.onstackit.cloud": {
          "qwen3.6-27b": {"input":["text"]},
        },
        "api.opper.ai/compat": {
          "deepseek-v4-flash": {"input":["text"]},
          "glm-5.3-flash": {"input":["text"]},
          "gpt-5.3-codex": {"input":["text"]},
          "kimi-k3": {"input":["text"]},
          "qwen3.8-2.4t-a95b": {"contextWindow":262144},
          "qwen3.8-27b": {"input":["text"],"contextWindow":262144},
          "sonar-pro": {"input":["text"]},
          "sonar-reasoning-pro": {"input":["text"]},
        },
        "api.orcarouter.ai": {
          "auto": {"contextWindow":128000},
          "deepseek-v4-flash": {"input":["text"]},
          "free": {"input":["text"],"contextWindow":65536},
          "qwen3-vl-235b-a22b-instruct": {"contextWindow":131072},
          "qwen3-vl-8b-instruct": {"contextWindow":131072},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.pendra.ai/api": {
          "deepseek-v4-flash": {"input":["text"]},
        },
        "api.perplexity.ai": {
          "claude-opus-4.6": {"contextWindow":200000},
          "claude-sonnet-4.5": {"contextWindow":200000},
          "claude-sonnet-4.6": {"contextWindow":200000},
          "grok-4.20-multi-agent": {"contextWindow":1000000},
        },
        "api.pinference.ai/api": {
          "deepseek-v4-flash": {"input":["text"]},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.poe.com": {
          "deepseek-v3.2": {"contextWindow":128000},
          "gpt-4o-mini-search": {"input":["text"]},
          "gpt-4o-search": {"input":["text"]},
          "gpt-5.1-codex-mini": {"input":["text"]},
          "gpt-5.5": {"contextWindow":400000},
          "gpt-5.5-pro": {"contextWindow":400000},
          "grok-4.20-multi-agent": {"contextWindow":128000},
          "kimi-k2.5": {"contextWindow":128000},
        },
        "api.primalabs.ai": {
          "glm-5.3-flash": {"contextWindow":262144},
          "mimo-v2.6-pro": {"input":["text"]},
        },
        "api.privatedeskai.com": {
          "deepseek-v4-flash-0731": {"contextWindow":400000},
        },
        "api.prod.adaptionlabs.ai/api": {
          "deepseek-v4-flash": {"input":["text"]},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.qhaigc.net": {
          "gpt-5-mini": {"contextWindow":200000},
        },
        "api.qnaigc.com": {
          "deepseek-v3.2-251201": {"contextWindow":128000},
          "kimi-k2": {"contextWindow":128000},
          "qwen3-30b-a3b-instruct-2507": {"contextWindow":128000},
          "qwen3-32b": {"contextWindow":40000},
          "qwen3-next-80b-a3b-instruct": {"contextWindow":131072},
        },
        "api.refuseless.com": {
          "deepseek-v4.1-flash-abliterated": {"input":["text"]},
          "minimax-m3.1-flash": {"input":["text"]},
        },
        "api.regolo.ai": {
          "qwen3.8-27b": {"contextWindow":120000},
        },
        "api.routing.run": {
          "kimi-k2.7-code": {"contextWindow":200000},
        },
        "api.runcrate.ai": {
          "qwen3.8-flash": {"input":["text"]},
        },
        "api.runinfra.ai": {
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.sambanova.ai": {
          "gemma-4-31b-it": {"contextWindow":131072},
        },
        "api.sandbase.ai": {
          "deepseek-v4-flash": {"input":["text"]},
        },
        "api.saygm.com": {
          "qwen3.6-35b-a3b": {"input":["text"]},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.scaleway.ai": {
          "deepseek-v4-flash-0731": {"contextWindow":256000},
          "deepseek-v4.1-flash-1017": {"contextWindow":256000},
          "glm-5.2": {"contextWindow":256000},
          "glm-5.3": {"contextWindow":256000},
          "llama-3.3-70b-instruct": {"contextWindow":100000},
          "qwen3.6-35b-a3b": {"contextWindow":128000},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.scnet.cn/api/llm": {
          "deepseek-v4-flash": {"input":["text"]},
          "deepseek-v4.1-flash": {"input":["text"]},
          "kimi-k2.7-code": {"input":["text"]},
          "kimi-k3": {"input":["text"]},
          "minimax-m3": {"input":["text"]},
        },
        "api.scx.ai": {
          "deepseek-v4-flash": {"input":["text"]},
        },
        "api.siliconflow.cn": {
          "deepseek-v4-flash": {"input":["text"]},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.siliconflow.com": {
          "deepseek-v4-flash": {"input":["text"]},
          "qwen3.5-397b-a17b": {"input":["text"]},
        },
        "api.sparrowcodes.com": {
          "auto": {"contextWindow":262144},
          "deepseek-v4.1-flash": {"input":["text"]},
          "gpt-6-astra": {"input":["text"]},
          "gpt-6-luna": {"input":["text"]},
          "gpt-6.1-sol": {"input":["text"]},
          "gpt-6.1-terra": {"input":["text"]},
          "mimo-v2.6-flash": {"input":["text"]},
          "qwen3.7-flash": {"input":["text"]},
          "qwen3.7-plus": {"input":["text"]},
        },
        "api.stdcmpt.com": {
          "deepseek-v4-flash": {"input":["text"]},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.steadyrouter.com": {
          "deepseek-v4-flash": {"input":["text"]},
        },
        "api.synthetic.new": {
          "deepseek-v4.1-flash-1017": {"contextWindow":524288},
          "glm-5.3": {"contextWindow":524288},
          "glm-5.3-flash": {"contextWindow":524288},
          "kimi-k3.1-pro": {"contextWindow":524288},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.teamorouter.com": {
          "deepseek-v4-flash": {"input":["text"]},
        },
        "api.tensorx.ai": {
          "qwen3-235b-a22b-2507": {"contextWindow":131000},
          "qwen3.8-2.4t-a95b": {"contextWindow":262144},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.thegrid.ai": {
          "glm-latest": {"input":["text"]},
        },
        "api.tokenfactory.nebius.com": {
          "gemma-3-27b-it": {"contextWindow":110000},
          "glm-5.4": {"input":["text"]},
          "minimax-m3": {"input":["text"]},
        },
        "api.tokengo.com": {
          "deepseek-v3.2": {"contextWindow":128000},
          "deepseek-v4-flash": {"input":["text"]},
        },
        "api.tokenify.dev": {
          "deepseek-v4-flash": {"input":["text"]},
        },
        "api.tokenlab.amd.com": {
          "deepseek-v4-flash": {"input":["text"]},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.tokenwatt.io": {
          "qwen3.8-27b": {"input":["text"],"contextWindow":262144},
        },
        "api.trustedrouter.com": {
          "auto": {"contextWindow":1000000},
        },
        "api.trustedtokens.eu": {
          "glm-5.3": {"contextWindow":230000},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.unorouter.com": {
          "deepseek-v4-flash": {"input":["text"]},
        },
        "api.unrestricted.sh": {
          "glm-5.3-flash-uncensored": {"input":["text"]},
        },
        "api.vivgrid.com": {
          "deepseek-v4-flash": {"input":["text"]},
        },
        "api.vultrinference.com": {
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "api.watt-cloud.com": {
          "deepseek-v4-flash": {"input":["text"]},
          "minimax-m3": {"contextWindow":524288},
        },
        "api.zerogpu.ai": {
          "deepseek-v4.1-flash": {"input":["text"]},
          "gpt-5.6-luna": {"contextWindow":272000},
        },
        "app.frogbot.ai/api": {
          "claude-opus-4.6": {"contextWindow":200000},
          "claude-opus-4.7": {"contextWindow":200000},
          "claude-sonnet-4.6": {"contextWindow":200000},
          "deepseek-v4-pro": {"contextWindow":128000},
          "gpt-5.5": {"contextWindow":272000},
          "minimax-m3": {"input":["text"],"contextWindow":512000},
        },
        "ark.cn-beijing.volces.com/api/coding": {
          "deepseek-v4-flash": {"input":["text"]},
        },
        "cloud-api.near.ai": {
          "claude-opus-4.6": {"contextWindow":200000},
          "deepseek-v3.2": {"contextWindow":128000},
          "deepseek-v4.1-flash-1017": {"input":["text"]},
          "deepseek-v4.1-flash-1017-abliterated": {"input":["text"]},
          "grok-4.6": {"input":["text"]},
          "kimi-k2.6": {"input":["text"]},
          "kimi-k3": {"input":["text"]},
          "qwen3-vl-30b-a3b-instruct": {"contextWindow":16384},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "console.tenstorrent.com": {
          "glm-5.3-flash": {"contextWindow":262000},
          "minimax-m3.1-flash": {"input":["text"]},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "developer.amd.com.cn/radeon/api": {
          "deepseek-v4-flash": {"input":["text"]},
          "glm-5.3-flash": {"input":["text"],"contextWindow":262144},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "gate.joingonka.ai": {
          "deepseek-v4-flash-0731": {"contextWindow":380000},
          "glm-5.3-flash": {"input":["text"],"contextWindow":390000},
          "minimax-m2.7": {"contextWindow":180000},
        },
        "gateway.dothoosh.com": {
          "claude-fable-5.1": {"input":["text"]},
          "claude-haiku-5.5": {"input":["text"]},
          "claude-opus-5.5": {"input":["text"]},
          "claude-sonnet-5.5": {"input":["text"]},
          "deepseek-flash": {"input":["text"]},
          "gemini-3.5-flash-lite": {"input":["text"]},
          "gemini-3.8-flash": {"input":["text"]},
          "gemini-4-argon": {"input":["text"]},
          "gpt-6-astra": {"input":["text"]},
          "gpt-6-luna": {"input":["text"]},
          "gpt-6.1-sol": {"input":["text"]},
          "kimi-k2.6": {"input":["text"]},
          "kimi-k2.7-code": {"input":["text"]},
          "kimi-k3": {"input":["text"]},
          "kimi-k3.1-pro": {"input":["text"]},
        },
        "gateway.inference.coop": {
          "glm-5.3-flash": {"input":["text"]},
        },
        "go.fastrouter.ai/api": {
          "gpt-6-luna": {"contextWindow":400000},
          "gpt-6-sol": {"contextWindow":400000},
        },
        "hyper.charm.land": {
          "gemma-4-26b-a4b-it": {"input":["text"]},
          "minimax-m3": {"contextWindow":512000},
        },
        "inference.do-ai.run": {
          "glm-5.2": {"contextWindow":262144},
          "glm-5.3-flash": {"input":["text"]},
          "llama-4-maverick": {"contextWindow":128000},
          "mimo-v2.5-pro": {"contextWindow":262144},
          "minimax-m2.5": {"contextWindow":65536},
          "qwen3.5-397b-a17b": {"contextWindow":131072},
        },
        "inference.phala.com": {
          "qwen3-vl-30b-a3b-instruct": {"contextWindow":128000},
        },
        "inference.runanywhere.ai": {
          "deepseek-v4.1-flash-1017": {"input":["text"]},
          "glm-5.3-flash": {"input":["text"]},
          "minimax-m3": {"input":["text"],"contextWindow":524287},
        },
        "inference.tinfoil.sh": {
          "inkling-2-small": {"contextWindow":524288},
        },
        "integrate.api.nvidia.com": {
          "minimax-m3.1-flash": {"contextWindow":262144},
        },
        "jzstoken.com/api": {
          "deepseek-v4-flash": {"input":["text"]},
          "deepseek-v4.1-flash-1017": {"input":["text"]},
        },
        "kenari.id": {
          "deepseek-v4-flash": {"input":["text"]},
          "glm-5.4": {"input":["text"]},
          "gpt-6.2-sol": {"contextWindow":920000},
        },
        "llm.kimchi.dev": {
          "kimi-k3": {"contextWindow":262144},
        },
        "llm.scalefrequency.com": {
          "gemma-4-26b-a4b-it": {"input":["text"],"contextWindow":32768},
        },
        "llm.stoney-cloud.com": {
          "deepseek-v4-flash-0731": {"contextWindow":524288},
          "gemma-4-31b-it": {"contextWindow":163840},
          "glm-5.3-flash": {"contextWindow":262144},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "llm.submodel.ai": {
          "deepseek-r1-0528": {"contextWindow":75000},
          "deepseek-v3-0324": {"contextWindow":75000},
        },
        "llmtr.com": {
          "inkling": {"contextWindow":262144},
          "inkling-small": {"contextWindow":262144},
        },
        "localhost:8080": {
          "glm-latest": {"input":["text"]},
        },
        "maas-api.ebcloud.com": {
          "deepseek-v4-flash": {"input":["text"]},
          "kimi-k2.6": {"input":["text"]},
        },
        "microquickjs.com": {
          "kimi-k3": {"contextWindow":262144},
        },
        "moark.com": {
          "deepseek-v4-flash": {"input":["text"]},
        },
        "model.graphn.ai": {
          "glm-5.3": {"contextWindow":250000},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "model.inferx.net/endpoints": {
          "deepseek-v4-flash": {"input":["text"]},
        },
        "modelishub.com": {
          "deepseek-v4-flash": {"input":["text"]},
        },
        "models.mixlayer.ai": {
          "qwen3.5-122b-a10b": {"input":["text"]},
          "qwen3.5-27b": {"input":["text"]},
          "qwen3.5-35b-a3b": {"input":["text"]},
          "qwen3.5-397b-a17b": {"input":["text"]},
          "qwen3.5-9b": {"input":["text"]},
        },
        "models.think.evroc.com": {
          "glm-5.2": {"contextWindow":524288},
          "gpt-oss-120b": {"contextWindow":65536},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "nano-gpt.com/api": {
          "claude-sonnet-4.5": {"contextWindow":200000},
          "deepseek-chat": {"contextWindow":128000},
          "deepseek-v3-0324": {"contextWindow":128000},
          "deepseek-v3.1-terminus": {"contextWindow":128000},
          "deepseek-v3.2": {"contextWindow":128000},
          "deepseek-v4-flash": {"input":["text"]},
          "deepseek-v4.1-flash-1017-abliterated": {"input":["text"]},
          "deepseek-v4.1-flash-abliterated": {"input":["text"],"contextWindow":262144},
          "doubao-seed-2.0-pro-260215": {"input":["text"]},
          "gemma-3-12b-it": {"input":["text"]},
          "gemma-3-27b-it": {"input":["text"]},
          "gemma-3-4b-it": {"input":["text"]},
          "gemma-4-31b-it": {"input":["text"]},
          "glm-5.3-abliterated": {"contextWindow":262144},
          "glm-5.3-flash-abliterated": {"input":["text"],"contextWindow":262144},
          "glm-latest": {"input":["text"]},
          "gpt-5.1-2025-11-13": {"input":["text"]},
          "gpt-6.2-astra": {"contextWindow":922000},
          "gpt-6.2-astra-pro": {"contextWindow":922000},
          "gpt-6.2-sol": {"contextWindow":922000},
          "gpt-6.2-sol-pro": {"contextWindow":922000},
          "inkling-2-small": {"contextWindow":524288},
          "kimi-k3.1-pro": {"contextWindow":262144},
          "kimi-k3.1-pro-abliterated": {"input":["text"]},
          "ling-3.1-flash": {"contextWindow":262144},
          "llama-3.3-70b-instruct-abliterated": {"contextWindow":32768},
          "llama-4-scout": {"contextWindow":328000},
          "minimax-m3": {"contextWindow":512000},
          "ministral-14b-2512": {"input":["text"]},
          "ministral-3b-2512": {"input":["text"]},
          "ministral-8b-2512": {"input":["text"]},
          "mistral-large-4": {"contextWindow":524288},
          "mistral-small-3.2-24b-instruct": {"input":["text"]},
          "nemotron-3.5-lightning": {"contextWindow":262144},
          "nemotron-3.5-super-vl": {"contextWindow":262144},
          "nova-2-lite-v1": {"input":["text"]},
          "nova-lite-v1": {"input":["text"]},
          "nova-pro-v1": {"input":["text"]},
          "o3": {"input":["text"]},
          "qwen2.5-vl-72b-instruct": {"contextWindow":32000},
          "qwen3-32b": {"contextWindow":41000},
          "qwen3-coder-30b-a3b-instruct": {"contextWindow":128000},
          "qwen3-coder-flash": {"contextWindow":128000},
          "qwen3-vl-235b-a22b-instruct": {"contextWindow":131072},
          "qwen3.5-122b-a10b": {"input":["text"],"contextWindow":131072},
          "qwen3.5-omni-flash": {"contextWindow":49152},
          "qwen3.6-35b-a3b": {"input":["text"]},
          "qwen3.8-27b": {"contextWindow":262144},
          "qwen4-35b-a3b": {"input":["text"]},
          "ripple-65b-preview": {"contextWindow":16384},
          "ternary-bonsai-2-9b": {"input":["text"]},
        },
        "nokeep.ai": {
          "glm-5.3-flash-uncensored": {"input":["text"],"contextWindow":128000},
        },
        "oai.endpoints.kepler.ai.cloud.ovh.net": {
          "qwen2.5-vl-72b-instruct": {"contextWindow":32768},
          "qwen3-vl-30b-a3b": {"contextWindow":32768},
          "qwen3.6-35b-a3b": {"input":["text"]},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "obscurify.ai": {
          "deepseek-v4-flash": {"input":["text"]},
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "ollama.com": {
          "minimax-m3": {"contextWindow":512000},
        },
        "openai.blueclaw.network": {
          "qwen3.8-27b": {"input":["text"],"contextWindow":131072},
        },
        "opencode.ai/inference": {
          "deepseek-v4-flash": {"input":["text"]},
          "minimax-m3": {"contextWindow":512000},
          "mistral-large-4": {"contextWindow":524288},
          "qwen3.5-plus": {"contextWindow":262144},
          "qwen3.6-plus": {"contextWindow":262144},
          "qwen3.8-max": {"contextWindow":262144},
        },
        "openrouter.ai/api": {
          "deepseek-v4-flash": {"input":["text"]},
          "gemini-2.5-flash-image": {"contextWindow":32768},
          "glm-4.7-flash": {"contextWindow":131072},
          "ling-3.0-flash-vl": {"contextWindow":131072},
          "llama-4-scout": {"contextWindow":327680},
          "minimax-m2.5": {"contextWindow":65536},
        },
        "paraloncloud.com": {
          "qwen3.8-27b": {"contextWindow":131072},
        },
        "pass.wafer.ai": {
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "routellm.abacus.ai": {
          "gpt-5.4": {"contextWindow":400000},
          "inkling": {"contextWindow":262144},
        },
        "router.huggingface.co": {
          "deepseek-v3-0324": {"contextWindow":131072},
          "deepseek-v4-flash": {"input":["text"]},
          "glm-4.7-flash": {"contextWindow":131072},
          "ling-3.0-flash": {"contextWindow":131072},
          "ling-3.0-flash-vl": {"contextWindow":131072},
          "mimo-v2.6-flash-mopd": {"input":["text"]},
          "minimax-m2.5": {"contextWindow":65536},
          "qwen3-32b": {"contextWindow":40960},
        },
        "router.inference.ai.exchange": {
          "qwen3.8-27b": {"contextWindow":262144},
        },
        "router.requesty.ai": {
          "deepseek-v4-flash": {"input":["text"]},
          "inkling": {"contextWindow":65536},
          "mimo-v2.5": {"contextWindow":262144},
          "minimax-m3": {"contextWindow":512000},
          "mistral-large-4": {"contextWindow":524288},
          "mistral-medium-latest": {"contextWindow":131072},
          "nemotron-3-nano-omni-30b-a3b-reasoning": {"contextWindow":131072},
          "qwen3.8-2.4t-a95b": {"contextWindow":262144},
          "qwen4-max": {"contextWindow":262144},
        },
        "router.sokkan.ch": {
          "qwen3.8-27b": {"contextWindow":131072},
        },
        "tinker.thinkingmachines.dev/services/tinker-prod/api": {
          "gpt-oss-120b": {"contextWindow":32768},
          "gpt-oss-20b": {"contextWindow":32768},
          "inkling": {"contextWindow":65536},
          "inkling-small": {"contextWindow":65536},
          "kimi-k2.6": {"input":["text"],"contextWindow":32768},
          "qwen3.5-397b-a17b": {"input":["text"],"contextWindow":65536},
          "qwen3.5-9b": {"input":["text"],"contextWindow":65536},
          "qwen3.6-35b-a3b": {"input":["text"],"contextWindow":65536},
          "qwen3.8-27b": {"input":["text"],"contextWindow":65536},
          "qwen4-35b-a3b": {"input":["text"],"contextWindow":65536},
        },
        "token.sensenova.cn": {
          "deepseek-v4-flash": {"input":["text"]},
        },
        "tokenharbor.ai": {
          "deepseek-r1-0528": {"contextWindow":128000},
          "deepseek-v3.2": {"contextWindow":128000},
          "deepseek-v4-flash": {"input":["text"]},
          "glm-5.3": {"contextWindow":200000},
          "ling-3.1-flash": {"contextWindow":262144},
          "mistral-large-2512": {"input":["text"]},
        },
        "uncensuredai.com": {
          "deepseek-v4.1-flash-abliterated": {"input":["text"]},
        },
        "www.xpersona.co": {
          "claude-opus-4.8": {"contextWindow":200000},
          "claude-sonnet-4.6": {"contextWindow":200000},
          "gpt-5.4-mini": {"contextWindow":272000},
          "gpt-5.6": {"contextWindow":372000},
          "gpt-5.6-sol": {"contextWindow":372000},
          "gpt-5.6-terra": {"contextWindow":372000},
        },
        "zenmux.ai/api": {
          "deepseek-v3.2": {"contextWindow":128000},
          "deepseek-v4-flash": {"input":["text"]},
        },
        "zro.moonmath.ai": {
          "glm-5.3-flash": {"input":["text"]},
        },
      },
    },
  }

  // ---- lib/model-settings/capabilities.js ----
  /**
   * 目录外模型的能力数据：「获取可用模型」添加只有提供商公布、安装包目录里没有的模型时，预填上下文窗口、输入类型和推理档位；最大输出只查不预填，原因见 withKnownCapabilities。
   * 两层：CURATED_CAPABILITIES 按各家官方文档整理，核对过的条目冲突时为准；标 provisional 的暂定条目在生成表收录同一模型时让位。GENERATED_CAPABILITIES 由 `scripts/model-capabilities.mjs update` 从 models.dev（各家原厂平台、编程套餐、OpenCode）和 OpenRouter 的模型列表生成，补其余模型和官方文档没写的字段。
   * 按模型 ID 查，不分大小写，忽略「厂商/」前缀，所以同一个模型经别的提供商（如 OpenCode Go 的 `minimax-m4`）也用同一条；带上提供商的 API 地址时，再按这家在 models.dev 里的写法收窄（不识图、窗口更小）。
   * 推理档位只放能直接发出的值：只能开关、按 token 预算的模型不预填档位；能关思考但没有明确「关」的参数值时不放 off。官方文档那一层的 reasoningEfforts 写 null 表示不预填档位（models.dev 有也不用）。
   * 网页端与宿主共用这一份：构建时拼进 lib/client.js（scripts/client-bundle.mjs 的 CLIENT_ORDER），宿主用量统计也通过 officialPriceFor 读取原厂官方 API 标价；「设置」小包带全部 `lib/model-settings/`，「用量」小包只共用能力与价格数据及单缓存四个文件（test/build-packs.test.mjs）。
   */

  /** 五档全开、不能关思考：MiniMax M4、M3.1-Flash。 */
  const CAPABILITY_FIVE_LEVELS = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }
  /** low、high、max 三档：智谱 glm-5.3 起、DeepSeek V4 系列、Kimi K3 系列。 */
  const CAPABILITY_THREE_LEVELS = { low: 'low', high: 'high', max: 'max' }
  /** 六档（minimal 到 max），不能关思考（传 none 返回 400）：Meta Muse Ember、Muse Wonder、Muse Spark 1.3 标准版。 */
  const CAPABILITY_MUSE_SIX_LEVELS = { minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }
  /** 五档（minimal 到 xhigh），不能关思考且不支持 max：Meta Muse Spark 1.3 Contributor、1.2（含 Contributor）、1.1。 */
  const CAPABILITY_MUSE_FIVE_LEVELS = { minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' }
  /** 四档（low 到 xhigh）：Meta 开源权重 Muse Spark Open、Muse Glimmer。 */
  const CAPABILITY_MUSE_OPEN_LEVELS = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' }

  /**
   * 按官方文档整理的条目，每条都带官方出处链接 source 和核对日期 checked。
   * ids 是完整的模型 ID；prefixes 用于带日期后缀的 ID（火山方舟的 doubao-seed-2-1-pro-260915）。只写文档明确写了的字段，其余由生成的那一层补。
   * price（可选）为原厂官方 API 标价：{ cur: 'USD' | 'CNY', rates: [输入, 缓存读取, 输出, 缓存写入?], tiers?: [[起点, rates]], from, source, checked, freeUntil? }；免费期模型按正式版标价并用 freeUntil 标免费期截止日。
   * @type {ReadonlyArray<{ids?: string[], prefixes?: string[], contextWindow?: number, maxTokens?: number, input?: string[], reasoningEfforts?: Record<string, string> | null, price?: {cur: 'USD' | 'CNY', rates: number[], tiers?: Array<[number, number[]]>, from: string, source: string, checked: string, freeUntil?: string} | null, source: string, checked: string}>}
   */
  const CURATED_CAPABILITIES = [
    { ids: ['MiniMax-M4', 'MiniMax-M3.1-Flash'], contextWindow: 1000000, input: ['text', 'image'], reasoningEfforts: CAPABILITY_FIVE_LEVELS, source: 'https://platform.minimax.cn/docs/api-reference/text-openai-api.md', checked: '2026-12-05' },
    { ids: ['glm-5.4', 'glm-5.3-flash', 'glm-5.3-flashx'], contextWindow: 1000000, maxTokens: 131072, input: ['text', 'image'], reasoningEfforts: CAPABILITY_THREE_LEVELS, source: 'https://docs.bigmodel.cn/cn/guide/capabilities/thinking', checked: '2026-12-05' },
    { ids: ['glm-5.3'], contextWindow: 1000000, maxTokens: 131072, reasoningEfforts: CAPABILITY_THREE_LEVELS, source: 'https://docs.bigmodel.cn/cn/guide/capabilities/thinking', checked: '2026-12-05' },
    // none 关思考；minimal 也关，不单列。
    { ids: ['glm-5.2'], contextWindow: 1000000, maxTokens: 131072, reasoningEfforts: { off: 'none', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }, source: 'https://docs.bigmodel.cn/cn/guide/capabilities/thinking', checked: '2026-12-05' },
    { ids: ['glm-5.1', 'glm-5', 'glm-5-turbo', 'glm-4.6', 'glm-4.7'], contextWindow: 200000, maxTokens: 131072, source: 'https://docs.bigmodel.cn/cn/guide/start/model-overview', checked: '2026-12-05' },
    // 关思考要用 thinking.type，不是档位值，所以不放 off。官方写「384K」，按 384000 算，宁可小一点。models.dev 未收录 deepseek-v4.1-flash 的标价，这里按官方英文价目补齐（与 models.dev 中 deepseek-flash / deepseek-v4-flash 同口径；用量统计仍优先命中 usage.json 默认的 DeepSeek 人民币高峰/闲时正则）。
    { ids: ['deepseek-v4.1-flash', 'deepseek-flash', 'deepseek-v4-flash'], contextWindow: 1000000, maxTokens: 384000, input: ['text', 'image'], reasoningEfforts: CAPABILITY_THREE_LEVELS, price: { cur: 'USD', rates: [0.15, 0.003, 0.6], from: 'deepseek', source: 'https://api-docs.deepseek.com/quick_start/pricing', checked: '2026-12-10' }, source: 'https://api-docs.deepseek.com/zh-cn/guides/thinking_mode', checked: '2026-12-05' },
    { ids: ['deepseek-v4-pro'], contextWindow: 1000000, maxTokens: 384000, input: ['text'], reasoningEfforts: CAPABILITY_THREE_LEVELS, source: 'https://api-docs.deepseek.com/zh-cn/guides/thinking_mode', checked: '2026-12-05' },
    { ids: ['kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k3'], contextWindow: 1000000, input: ['text', 'image'], reasoningEfforts: CAPABILITY_THREE_LEVELS, source: 'https://platform.kimi.com/docs/guide/use-kimi-k3-model', checked: '2026-12-05' },
    // 官方文档未列 kimi-k3.1-pro-prime，暂按同系列 K3 记录；生成表收录时采用生成表。
    { ids: ['kimi-k3.1-pro-prime'], provisional: true, contextWindow: 1000000, input: ['text', 'image'], reasoningEfforts: CAPABILITY_THREE_LEVELS, source: 'https://platform.kimi.com/docs/guide/use-kimi-k3-model', checked: '2026-12-05' },
    // Kimi Coding Plan 模型别名（models.dev kimi-code-plan-cn 标明 canonical_model_id 分别对应月之暗面国内平台的 kimi-k3 / kimi-k3.1-pro / kimi-k3.1-pro-highspeed / kimi-k2.7-code-highspeed，按官方人民币原价记录，能力仍由生成层保留 k3-256k 等各自窗口）。
    { ids: ['k3', 'k3-256k'], price: { cur: 'CNY', rates: [20, 2, 100, 20], from: 'moonshotai-cn', source: 'https://platform.kimi.com/docs/pricing/chat', checked: '2026-12-10' }, source: 'https://platform.kimi.com/docs/pricing/chat', checked: '2026-12-10' },
    { ids: ['k3.1-pro'], price: { cur: 'CNY', rates: [13, 1.3, 68, 13], from: 'moonshotai-cn', source: 'https://platform.kimi.com/docs/pricing/chat', checked: '2026-12-10' }, source: 'https://platform.kimi.com/docs/pricing/chat', checked: '2026-12-10' },
    { ids: ['k3.1-pro-highspeed'], price: { cur: 'CNY', rates: [26, 1.3, 136, 26], from: 'moonshotai-cn', source: 'https://platform.kimi.com/docs/pricing/chat', checked: '2026-12-10' }, source: 'https://platform.kimi.com/docs/pricing/chat', checked: '2026-12-10' },
    { ids: ['kimi-for-coding-highspeed'], price: { cur: 'CNY', rates: [13, 2.6, 54], from: 'moonshotai-cn', source: 'https://platform.kimi.com/docs/pricing/chat', checked: '2026-12-10' }, source: 'https://platform.kimi.com/docs/pricing/chat', checked: '2026-12-10' },
    // minimal 关思考，none 当 minimal，xhigh、max 当 high，所以只放这四档。
    { prefixes: ['doubao-seed-2-1-', 'doubao-seed-2-0-', 'doubao-seed-evolving'], reasoningEfforts: { off: 'minimal', low: 'low', medium: 'medium', high: 'high' }, source: 'https://docs.volcengine.com/docs/82379/1449737', checked: '2026-12-05' },
    // 千问按 enable_thinking 和 thinking_budget 控制思考，要 compat.thinkingFormat: qwen 才能按档位发；模型行不写 compat，所以不预填档位。
    { prefixes: ['qwen'], reasoningEfforts: null, source: 'https://help.aliyun.com/zh/model-studio/deep-thinking', checked: '2026-12-05' },
    // 阿里云百炼北京区 qwen3.8-27b 官方人民币价（¥3 输入 / ¥0.6 隐式缓存读取 20% / ¥12 输出 / ¥3.75 显式缓存创建 125%，models.dev alibaba-cn 尚未收录）。
    { ids: ['qwen3.8-27b'], price: { cur: 'CNY', rates: [3, 0.6, 12, 3.75], from: 'alibaba-cn', source: 'https://help.aliyun.com/zh/model-studio/model-pricing', checked: '2026-12-10' }, source: 'https://help.aliyun.com/zh/model-studio/model-pricing', checked: '2026-12-10' },
    // Meta Muse Ember（2026-12-10 核对）：1,048,576 上下文、524,288 最大输出、支持图文音视频与 PDF、minimal 到 max 六档（传 none 返回 400）。
    // Ember 1.1 官方免费期为 2026-12-08 至 2026-12-15 23:59 PT，之后按 $0.07 / $0.002 / $0.35 计费（无长上下文分档）；OpenCode Zen 单独列出的 muse-ember-1.1-free 不覆盖其生成表中的 270,000 最大输出。
    { ids: ['muse-ember-1.1'], contextWindow: 1048576, maxTokens: 524288, input: ['text', 'image'], reasoningEfforts: CAPABILITY_MUSE_SIX_LEVELS, price: { cur: 'USD', rates: [0.07, 0.002, 0.35], from: 'meta', source: 'https://dev.meta.ai/docs/pricing-rate-limits', checked: '2026-12-10', freeUntil: '2026-12-15' }, source: 'https://dev.meta.ai/docs/muse-ember', checked: '2026-12-10' },
    { ids: ['muse-ember-1.1-free'], contextWindow: 1048576, input: ['text', 'image'], reasoningEfforts: CAPABILITY_MUSE_SIX_LEVELS, price: { cur: 'USD', rates: [0.07, 0.002, 0.35], from: 'meta', source: 'https://dev.meta.ai/docs/pricing-rate-limits', checked: '2026-12-10', freeUntil: '2026-12-15' }, source: 'https://dev.meta.ai/docs/muse-ember', checked: '2026-12-10' },
    // Ember 1.0（及 OpenRouter 上指向 1.0 的裸别名 muse-ember）：200K 以内 $0.10 / $0.004 / $0.50，超过 200K $0.30 / $0.012 / $1.50。
    { ids: ['muse-ember-1.0', 'muse-ember'], contextWindow: 1048576, maxTokens: 524288, input: ['text', 'image'], reasoningEfforts: CAPABILITY_MUSE_SIX_LEVELS, price: { cur: 'USD', rates: [0.1, 0.004, 0.5], tiers: [[200000, [0.3, 0.012, 1.5]]], from: 'meta', source: 'https://dev.meta.ai/docs/pricing-rate-limits', checked: '2026-12-10' }, source: 'https://dev.meta.ai/docs/muse-ember', checked: '2026-12-10' },
    // Meta Muse Wonder（2026-12-10 核对）：1,048,576 上下文、支持图文音视频与 PDF、minimal 到 max 六档（传 none 返回 400）；官方文档未写最大输出，由生成层补。
    { ids: ['muse-wonder-1.0', 'muse-wonder'], contextWindow: 1048576, input: ['text', 'image'], reasoningEfforts: CAPABILITY_MUSE_SIX_LEVELS, price: { cur: 'USD', rates: [4, 0.2, 20], from: 'meta', source: 'https://dev.meta.ai/docs/pricing-rate-limits', checked: '2026-12-10' }, source: 'https://dev.meta.ai/docs/muse-wonder', checked: '2026-12-10' },
    // Meta Muse Spark（2026-12-10 核对）：全系 1,048,576 上下文、支持图文音视频与 PDF、传 none 返回 400；官方文档明确仅标准版 muse-spark-1.3 支持 max，muse-spark-1.3-contributor 与 1.2/1.1 仅到 xhigh。
    { ids: ['muse-spark-1.3'], contextWindow: 1048576, input: ['text', 'image'], reasoningEfforts: CAPABILITY_MUSE_SIX_LEVELS, source: 'https://dev.meta.ai/docs/muse-spark', checked: '2026-12-10' },
    { ids: ['muse-spark-1.3-contributor', 'muse-spark-1.3-contributor-free', 'muse-spark-1.2', 'muse-spark-1.2-contributor', 'muse-spark-1.2-contributor-free', 'muse-spark-1.1'], contextWindow: 1048576, input: ['text', 'image'], reasoningEfforts: CAPABILITY_MUSE_FIVE_LEVELS, source: 'https://dev.meta.ai/docs/reasoning', checked: '2026-12-10' },
    // Meta 开源权重 Muse 模型（2026-12-10 核对）：Spark Open 1,048,576 上下文、Glimmer 30B 默认 128K（131,072），均支持图文输入与 low/medium/high/xhigh 四档；Meta Model API 不售卖，无官方原厂价。
    { ids: ['muse-spark-open'], contextWindow: 1048576, input: ['text', 'image'], reasoningEfforts: CAPABILITY_MUSE_OPEN_LEVELS, source: 'https://dev.meta.ai/docs/muse-spark-open/settings', checked: '2026-12-10' },
    { ids: ['muse-glimmer-30b', 'muse-glimmer'], contextWindow: 131072, input: ['text', 'image'], reasoningEfforts: CAPABILITY_MUSE_OPEN_LEVELS, source: 'https://dev.meta.ai/docs/muse-glimmer/prompting', checked: '2026-12-10' },
    // Subquadratic SubQ Savant 1.4（2026-12-10 核对）：官方免费期到 2026-12-13，正式版标价 $0.10 输入 / $0.01 缓存读取 / $0.50 输出。
    { ids: ['subq-savant-1.4', 'subq-savant-1.4-free'], price: { cur: 'USD', rates: [0.1, 0.01, 0.5], from: 'subquadratic', source: 'https://subq.ai/', checked: '2026-12-10', freeUntil: '2026-12-13' }, source: 'https://subq.ai/', checked: '2026-12-10' },
    // OpenAI 官方文档核对（2026-12-10）：models.dev 未收录这三个官方 ID；gpt-6-cyber 与 gpt-5.6-cyber 缓存写入按官方 30m write（1.25x，同 models.dev OpenAI 惯例）。gpt-5.6-cyber 最大输入 272K，无长上下文分档。
    { ids: ['gpt-6-cyber'], contextWindow: 1050000, maxTokens: 128000, input: ['text', 'image'], price: { cur: 'USD', rates: [20, 2, 100, 25], tiers: [[272000, [40, 4, 150, 50]]], from: 'openai', source: 'https://developers.openai.com/api/docs/models/gpt-6-cyber', checked: '2026-12-10' }, source: 'https://developers.openai.com/api/docs/models/gpt-6-cyber', checked: '2026-12-10' },
    // 生成层尚未收录，暂按 gpt-6.2-astra 的值记录；生成层收录后可删。
    { ids: ['gpt-6.3-astra'], provisional: true, contextWindow: 1050000, maxTokens: 128000, input: ['text', 'image'], reasoningEfforts: CAPABILITY_FIVE_LEVELS, price: { cur: 'USD', rates: [8, 0.4, 40, 10], tiers: [[272000, [16, 0.8, 60, 20]]], from: 'openai', source: 'https://developers.openai.com/api/docs/models/gpt-6.3-astra', checked: '2026-12-12' }, source: 'https://developers.openai.com/api/docs/models/gpt-6.3-astra', checked: '2026-12-12' },
    { ids: ['gpt-5.6-cyber'], price: { cur: 'USD', rates: [12.5, 1.25, 75, 15.625], from: 'openai', source: 'https://developers.openai.com/api/docs/models/gpt-5.6-cyber', checked: '2026-12-10' }, source: 'https://developers.openai.com/api/docs/models/gpt-5.6-cyber', checked: '2026-12-10' },
    { ids: ['chat-latest'], contextWindow: 400000, maxTokens: 128000, input: ['text', 'image'], price: { cur: 'USD', rates: [5, 0.5, 30], from: 'openai', source: 'https://developers.openai.com/api/docs/models/chat-latest', checked: '2026-12-10' }, source: 'https://developers.openai.com/api/docs/models/chat-latest', checked: '2026-12-10' },
    // Venice 官方文档核对（2026-12-10）：无审查变体，models.dev 跟踪名单不含 Venice。
    { ids: ['deepseek-v4-1-flash-1017-uncensored'], contextWindow: 1000000, maxTokens: 131072, input: ['text', 'image'], reasoningEfforts: { off: 'none', low: 'low', high: 'high', max: 'max' }, price: { cur: 'USD', rates: [0.33, 0.00825, 1.32], from: 'venice', source: 'https://docs.venice.ai/pricing.md', checked: '2026-12-10' }, source: 'https://docs.venice.ai/models/deepseek-v4-1-flash-1017-uncensored', checked: '2026-12-10' },
    { ids: ['deepseek-v4-1-flash-uncensored'], contextWindow: 1000000, maxTokens: 131072, input: ['text', 'image'], reasoningEfforts: { off: 'none', low: 'low', high: 'high', max: 'max' }, price: { cur: 'USD', rates: [0.33, 0.00825, 1.32], from: 'venice', source: 'https://docs.venice.ai/pricing.md', checked: '2026-12-10' }, source: 'https://docs.venice.ai/models/deepseek-v4-1-flash-uncensored', checked: '2026-12-10' },
    { ids: ['glm-5-3-flash-uncensored'], contextWindow: 1048576, maxTokens: 131072, input: ['text', 'image'], reasoningEfforts: CAPABILITY_THREE_LEVELS, price: { cur: 'USD', rates: [0.165, 0.033, 0.55], from: 'venice', source: 'https://docs.venice.ai/pricing.md', checked: '2026-12-10' }, source: 'https://docs.venice.ai/models/glm-5-3-flash-uncensored', checked: '2026-12-10' },
  ]

  /**
   * 提供商地址的比较键：主机名小写，路径各段小写，去掉版本段（v1、v4、v1beta）、协议段（openai、anthropic）和空段。
   * DSH 的 opencode.ai/inference/go/v1 和 models.dev 的 opencode.ai/inference/go/openai/v1 都是 opencode.ai/inference/go；api.minimax.cn/anthropic 和 api.minimax.cn/anthropic/v1 都是 api.minimax.cn。
   * @param {string | undefined} url 提供商的 API 地址。
   * @returns {string | undefined} 比较键；不是 http(s) 地址时 undefined。
   */
  function endpointKey(url) {
    const text = typeof url === 'string' ? url.trim() : ''
    if (!URL.canParse(text)) return undefined
    const parsed = new URL(text)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined
    const segments = parsed.pathname.toLowerCase().split('/').filter(segment => segment !== '' && segment !== 'openai' && segment !== 'anthropic' && !/^v\d+[a-z\d]*$/.test(segment))
    return [parsed.host.toLowerCase(), ...segments].join('/')
  }

  /**
   * 一个模型不分提供商的能力与原厂官方价：官方文档那一层的字段优先，没写的用生成的那一层（models.dev 那一段有的不看 OpenRouter 那一段）。按 capabilityKeys 的顺序查，先查到的键为准，所以中转站的变体（glm-5.3-abliterated:nitro）用原模型的能力和原厂价；变体条目自己写了能力但没单列原厂价时，price 继续沿 capabilityKeys 向原模型回退。
   * @param {string} id 模型 ID。
   * @param {{modelsDev?: {source?: string, models?: Record<string, object>}, openRouter?: {source?: string, models?: Record<string, object>}}} [generated] 生成的那一层；生成脚本传这一版新生成的。
   * @returns {{contextWindow?: number, maxTokens?: number, input?: string[], reasoningEfforts?: Record<string, string>, price?: {cur: 'USD' | 'CNY', rates: number[], tiers?: Array<[number, number[]]>, from: string, source?: string, freeUntil?: string}, sources: string[]} | undefined} 能力、原厂价和用到的来源；两层都没有时 undefined。
   */
  function generalCapabilities(id, generated = GENERATED_CAPABILITIES) {
    const dataset = generated ?? GENERATED_CAPABILITIES
    const keys = capabilityKeys(id)
    for (let i = 0; i < keys.length; i++) {
      const found = capabilitiesOfKey(keys[i], dataset, i + 1 < keys.length)
      if (found !== undefined) {
        if (found.price === undefined && capCuratedPrice(keys[i], dataset) !== null) {
          for (let j = i + 1; j < keys.length; j++) {
            const fallbackPrice = capPriceOfKey(keys[j], dataset)
            if (fallbackPrice === null) break
            if (fallbackPrice !== undefined) {
              found.price = fallbackPrice
              break
            }
          }
        }
        return found
      }
    }
    return undefined
  }

  /** 命中某个键的手写官方条目：精确 ids 命中排在 prefixes 前缀命中前面，逐字段合并（如 qwen3.8-27b 既带官方人民币价，又继承 qwen 前缀的 reasoningEfforts: null）。 */
  function capCuratedMatches(key, generated) {
    const generatedHasKey = [generated?.modelsDev, generated?.openRouter].some(section => typeof section?.models === 'object' && section.models !== null && Object.hasOwn(section.models, key))
    const eligible = CURATED_CAPABILITIES.filter(entry => !entry.provisional || !generatedHasKey)
    const exact = eligible.filter(entry => entry.ids?.some(item => capabilityKey(item) === key))
    const prefixed = eligible.filter(entry => entry.prefixes?.some(prefix => key.startsWith(canonicalVersion(prefix))))
    return [...exact, ...prefixed]
  }

  function capCuratedPrice(key, generated) {
    for (const entry of capCuratedMatches(key, generated)) {
      if (entry.price === null) return null
      if (entry.price !== undefined) return capClonePrice(entry.price, entry.source)
    }
    return undefined
  }

  function capClonePrice(price, fallbackSource) {
    if (typeof price !== 'object' || price === null) return undefined
    const { checked: _checked, source, rates, tiers, ...rest } = price
    const resolvedSource = source ?? fallbackSource
    return {
      ...rest,
      rates: Array.isArray(rates) ? [...rates] : rates,
      ...(Array.isArray(tiers) ? { tiers: tiers.map(([size, tuple]) => [size, [...tuple]]) } : {}),
      ...(resolvedSource ? { source: resolvedSource } : {}),
    }
  }

  function capPriceOfKey(key, dataset) {
    const curatedPrice = capCuratedPrice(key, dataset)
    if (curatedPrice !== undefined) return curatedPrice
    const modelsDev = dataset?.modelsDev
    if (modelsDev && typeof modelsDev.models === 'object' && modelsDev.models !== null && Object.hasOwn(modelsDev.models, key) && modelsDev.models[key]?.price !== undefined) {
      return capClonePrice(modelsDev.models[key].price, modelsDev.source)
    }
    return undefined
  }

  /**
   * 查一个模型的原厂官方 API 标价：先看官方文档核对层（CURATED_CAPABILITIES），再看能力数据的 modelsDev 段；按 capabilityKeys 顺序查，变体沿原模型回退。
   * @param {string | null | undefined} id 模型 ID。
   * @param {object} [data] 能力数据（实时缓存或随包的 GENERATED_CAPABILITIES）。
   * @returns {{cur: 'USD' | 'CNY', rates: number[], tiers?: Array<[number, number[]]>, from: string, source?: string, freeUntil?: string} | undefined} 原厂价克隆副本；无公开价时 undefined。
   */
  function officialPriceFor(id, data = GENERATED_CAPABILITIES) {
    if (typeof id !== 'string' || id.trim() === '') return undefined
    const dataset = data ?? GENERATED_CAPABILITIES
    for (const key of capabilityKeys(id)) {
      const price = capPriceOfKey(key, dataset)
      if (price === null) return undefined
      if (price !== undefined) return price
    }
    return undefined
  }

  /** 一个查表键的能力，规则同 generalCapabilities；两层都没有时 undefined。 */
  function capabilitiesOfKey(key, generated, hasFallback) {
    const matches = capCuratedMatches(key, generated)
    // 键来自提供商的模型列表，用 Object.hasOwn 免得 constructor 这类键查到原型上的东西。
    const section = [generated?.modelsDev, generated?.openRouter].find(part => part && typeof part.models === 'object' && part.models !== null && Object.hasOwn(part.models, key))
    const found = section?.models[key]
    // 前缀只约束系列的通用字段，不能阻止带路由后缀的变体继续查具体型号。
    if (found === undefined && (matches.length === 0 || (hasFallback && !matches.some(entry => entry.ids)))) return undefined
    const { price: foundPrice, supplemented, ...foundFields } = found ?? {}
    const curatedFields = {}
    let curatedPrice
    for (const entry of [...matches].reverse()) {
      const { ids: _ids, prefixes: _prefixes, source: _source, checked: _checked, provisional: _provisional, price, ...fields } = entry
      Object.assign(curatedFields, fields)
      if (price !== undefined) curatedPrice = price === null ? null : capClonePrice(price, entry.source)
    }
    const resolvedPrice = curatedPrice === null
      ? undefined
      : curatedPrice !== undefined
        ? curatedPrice
        : foundPrice !== undefined
          ? capClonePrice(foundPrice, section?.source)
          : undefined
    const sources = [...new Set([...matches.map(entry => entry.source), ...(section?.source ? [section.source] : []), ...(supplemented && generated.openRouter?.source ? [generated.openRouter.source] : [])])]
    const merged = { ...foundFields, ...curatedFields, ...(resolvedPrice !== undefined ? { price: resolvedPrice } : {}), sources }
    if (merged.reasoningEfforts === null) delete merged.reasoningEfforts
    return merged
  }

  /**
   * 一个模型经某家提供商用时已知的能力：先按 generalCapabilities 查，再按这家的写法收窄（data.endpoints）：原模型能识图、这家只收文本的去掉图片，这家窗口更小的用这家的。
   * 没给地址、或地址的比较键（endpointKey）对不上 models.dev 记的任何一家时不收窄；这家对这个模型的写法按 capabilityKeys 的顺序查，所以这家收窄了原模型，它的变体也收窄。
   * 已核对官方文档的条目盖在传入数据之上，暂定条目按 generalCapabilities 的让位规则处理。
   * @param {string} id 模型 ID。
   * @param {string} [endpoint] 提供商的 API 地址。
   * @param {{modelsDev?: {source?: string, models?: Record<string, object>}, openRouter?: {source?: string, models?: Record<string, object>}, endpoints?: {source?: string, narrowed?: Record<string, Record<string, object>>}}} [data] 能力数据（接口返回的最新数据或随包的 GENERATED_CAPABILITIES）。
   * @returns {{contextWindow?: number, maxTokens?: number, input?: string[], reasoningEfforts?: Record<string, string>, sources: string[]} | undefined} 能力和用到的来源；两层都没有时 undefined。
   */
  function endpointRestrictions(map, key) {
    if (Object.hasOwn(map, key)) return map[key]
    const parts = key.split(/([./])/)
    for (const template of Object.keys(map)) {
      if (!template.includes('$')) continue
      const fields = template.split(/([./])/)
      if (parts.length === fields.length && fields.every((field, i) => field === parts[i] ||
        (/^\$(?:\{[a-z0-9_]+\}|%7b[a-z0-9_]+%7d)$/i.test(field) && /^[a-z0-9_-]+$/i.test(parts[i])))) return map[template]
    }
  }

  function knownCapabilities(id, endpoint, data = GENERATED_CAPABILITIES) {
    const dataset = data ?? GENERATED_CAPABILITIES
    const general = generalCapabilities(id, dataset)
    const key = endpointKey(endpoint)
    const narrowedMap = dataset.endpoints?.narrowed
    const byModel = general === undefined || key === undefined || typeof narrowedMap !== 'object' || narrowedMap === null ? undefined : endpointRestrictions(narrowedMap, key)
    const modelKey = byModel === undefined ? undefined : capabilityKeys(id).find(item => Object.hasOwn(byModel, item))
    if (modelKey === undefined) return general
    const narrowed = byModel[modelKey]
    return {
      ...general,
      ...(narrowed.input === undefined ? {} : { input: [...narrowed.input] }),
      ...(narrowed.contextWindow === undefined ? {} : { contextWindow: Math.min(narrowed.contextWindow, general.contextWindow ?? narrowed.contextWindow) }),
      sources: [...new Set([...general.sources, ...(dataset.endpoints?.source ? [dataset.endpoints.source] : [])])],
    }
  }

  /**
   * 给一行补上已知的能力（knownCapabilities，按这家提供商的地址收窄），只补这一行没有的字段。推理档位只补 pi-ai 家族的行（DeepSeek 自己的适配器没有 reasoningEfforts）。
   * 最大输出不补：DSH 把模型行里写的 maxTokens 当作这一行每次请求的输出上限（没点名 maxTokens 的请求都带上），官方自动压缩也按它预留输出。
   * 能力表里的上限是模型的最大输出，照写进去，输出上限接近窗口的模型（Kimi K3 等）切换模型时报错，自动压缩也失效。提供商的列表自己公布的输出上限同样不写入：调用方 adoptCandidate 不采纳候选的 maxTokens，只有用户在编辑器里自己填的值会留下。
   * @param {Record<string, unknown>} row 模型行。
   * @param {'pi-ai' | 'deepseek'} family 适配器家族。
   * @param {string} inputKey 这个家族写输入类型的字段名（models.js 的 inputField）。
   * @param {string} [endpoint] 提供商的 API 地址。
   * @param {object} [data] 能力数据，省略时用随包的 GENERATED_CAPABILITIES。
   * @returns {Record<string, unknown>} 补过的行；没有已知能力时就是原来的行。
   */
  function capInputKey(family, inputKey) {
    if (inputKey === 'input' || inputKey === 'inputModalities') return inputKey
    return family === 'deepseek' ? 'inputModalities' : 'input'
  }

  function withKnownCapabilities(row, family, inputKey, endpoint, data = GENERATED_CAPABILITIES) {
    const known = typeof row.id === 'string' ? knownCapabilities(row.id, endpoint, data) : undefined
    if (known === undefined) return row
    const resolvedInputKey = capInputKey(family, inputKey)
    return {
      ...row,
      ...(row.contextWindow === undefined && known.contextWindow !== undefined ? { contextWindow: known.contextWindow } : {}),
      ...(row[resolvedInputKey] === undefined && known.input !== undefined ? { [resolvedInputKey]: [...known.input] } : {}),
      ...(family === 'pi-ai' && row.reasoningEfforts === undefined && known.reasoningEfforts !== undefined ? { reasoningEfforts: { ...known.reasoningEfforts } } : {}),
    }
  }

  function capSameInput(current, target) {
    if (!Array.isArray(current) || !Array.isArray(target) || current.length !== target.length) return false
    const left = [...current].sort()
    const right = [...target].sort()
    return left.every((item, index) => item === right[index])
  }

  function capSameEfforts(current, target) {
    if (typeof current !== 'object' || current === null || Array.isArray(current)) return false
    const leftKeys = Object.keys(current).sort()
    const rightKeys = Object.keys(target).sort()
    if (leftKeys.length !== rightKeys.length) return false
    return leftKeys.every((key, index) => key === rightKeys[index] && current[key] === target[key])
  }

  function capCloneValue(value) {
    if (Array.isArray(value)) return [...value]
    if (typeof value === 'object' && value !== null) return { ...value }
    return value
  }

  /**
   * 算一家提供商的模型行按能力数据更新时的改动清单（纯函数，不改原行）。
   * 只比对三种字段：上下文窗口（contextWindow）、输入类型（pi-ai 为 input，deepseek 为 inputModalities）、
   * 推理档位（reasoningEfforts，仅 pi-ai 家族）；maxTokens 永远不出现（options.inputKey 仅接受 'input' | 'inputModalities'，其余值回退按 family 推导）。
   * 能力数据缺失的字段不改、不清空；已经一致的字段不出改动；查不到能力数据的模型单独列在 unknown 中。
   * @param {readonly Record<string, unknown>[]} rows 模型行。
   * @param {object} [data] 能力数据（GET/POST 接口返回的对象，省略时用随包的 GENERATED_CAPABILITIES）。
   * @param {{ provider?: string, endpoint?: string, family?: 'pi-ai' | 'deepseek', inputKey?: 'input' | 'inputModalities' }} [options]
   * @returns {{ changes: Array<{ provider: string, model: string, field: 'contextWindow' | 'input' | 'inputModalities' | 'reasoningEfforts', from: unknown, to: unknown }>, unknown: Array<{ provider: string, model: string }> }}
   */
  function diffModelCapabilities(rows, data = GENERATED_CAPABILITIES, options = {}) {
    const dataset = data ?? GENERATED_CAPABILITIES
    const provider = typeof options?.provider === 'string' ? options.provider : ''
    const family = options?.family === 'deepseek' ? 'deepseek' : 'pi-ai'
    const inputKey = capInputKey(family, options?.inputKey)
    const endpoint = options?.endpoint
    const changes = []
    const unknown = []
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!row || typeof row !== 'object' || typeof row.id !== 'string' || row.id.trim() === '') continue
      const known = knownCapabilities(row.id, endpoint, dataset)
      if (!known || (known.contextWindow === undefined && known.input === undefined && (family !== 'pi-ai' || known.reasoningEfforts === undefined))) {
        unknown.push({ provider, model: row.id })
        continue
      }
      if (known.contextWindow !== undefined && row.contextWindow !== known.contextWindow) {
        changes.push({ provider, model: row.id, field: 'contextWindow', from: row.contextWindow, to: known.contextWindow })
      }
      if (known.input !== undefined && !capSameInput(row[inputKey], known.input)) {
        changes.push({ provider, model: row.id, field: inputKey, from: capCloneValue(row[inputKey]), to: [...known.input] })
      }
      if (family === 'pi-ai' && known.reasoningEfforts !== undefined && !capSameEfforts(row.reasoningEfforts, known.reasoningEfforts)) {
        changes.push({ provider, model: row.id, field: 'reasoningEfforts', from: capCloneValue(row.reasoningEfforts), to: { ...known.reasoningEfforts } })
      }
    }
    return { changes, unknown }
  }

  // ---- lib/usage-money.js ----
  /**
   * 分币种的金额：`{ CNY: 数, USD: 数 }`，没有的币种不出现。用量页的金额一律是所用价格自己币种的数，不折算；
   * 有可用汇率时，统计里另算一份人民币的。宿主和网页共用，都是纯函数。
   */

  /**
   * 往合计里加一笔，就地改。没计价的行（cur 为 null）不写进去，已计价的 0 保留币种。
   * @param {Record<string, number>} money 合计。
   * @param {string | null | undefined} cur 币种。
   * @param {number} amount 金额。
   * @param {Record<string, number>} [correction] 同一合计各次累加共用的浮点补偿量。
   * @returns {void}
   */
  function moneyAdd(money, cur, amount, correction) {
    if (!Number.isFinite(amount) || (cur !== 'CNY' && cur !== 'USD')) return
    const previous = money[cur] ?? 0
    const adjusted = amount - (correction?.[cur] ?? 0)
    const next = previous + adjusted
    if (correction) correction[cur] = (next - previous) - adjusted
    money[cur] = next
  }

  /** 比较样本统一取 14 位十进制有效数字，保留极小单价。原始金额及份额分母不取整。 */
  function moneySample(value) {
    return value == null ? null : Number(value.toPrecision(14))
  }

  /**
   * 一组行的分币种合计。
   * @param {object[]} rows 行，带 `cur`。
   * @param {(row: object) => number} amount 行上的金额（它自己币种的数）。
   * @returns {Record<string, number>} 币种 → 金额。
   */
  function moneyOf(rows, amount) {
    const money = {}
    for (const row of rows) moneyAdd(money, row.cur, amount(row))
    return money
  }

  /**
   * 几个合计加在一起。
   * @param {Iterable<Record<string, number>>} list 合计。
   * @returns {Record<string, number>} 币种 → 金额。
   */
  function moneySum(list) {
    const money = {}, correction = {}
    for (const item of list) for (const [cur, amount] of Object.entries(item ?? {})) moneyAdd(money, cur, amount, correction)
    return money
  }

  /**
   * 折成人民币：美元部分乘汇率，其余（人民币）照加。没有美元时就是人民币那部分。
   * @param {Record<string, number> | null | undefined} money 合计。
   * @param {number} rate 1 美元换多少人民币。
   * @returns {number} 人民币的数。
   */
  function moneyToCny(money, rate) {
    return Object.entries(money ?? {}).reduce((sum, [cur, amount]) => sum + (cur === 'USD' ? amount * rate : amount), 0)
  }

  /**
   * 排序用的一个数：有汇率时按人民币，没有时取各币种里占那个币种合计最大的比例（没有合计时按金额）。分币种的数本身没法直接比大小。
   * @param {Record<string, number>} money 这一项的合计。
   * @param {{ rate?: number, totals?: Record<string, number>}} [options] 汇率，或各币种的总计。
   * @returns {number} 用来排序的数。
   */
  function moneyRank(money, { rate, totals } = {}) {
    if (rate !== undefined) return moneyToCny(money, rate)
    return Math.max(0, ...Object.entries(money).map(([cur, amount]) => totals?.[cur] > 0 ? amount / totals[cur] : amount))
  }

  // ---- lib/usage-stats.js ----
  /** 用量统计的纯数值函数；缺少样本的统计量返回 null。 */

  const USAGE_BASELINE_MIN_DAYS = 5

  /** 按统计日回溯固定窗口。重试保留日历日，累计用量只比较当天有主请求的日期。 */
  function usageBaselineWindow(end, { baselineDays }, requestCount, first = '') {
    const calendar = Array.from({ length: baselineDays }, (_, i) => shiftDay(end, -i - 1))
      .filter(day => day >= (first ?? end))
    return { calendar, active: calendar.filter(day => requestCount(day) > 0) }
  }

  /** 同一天累计到各个本地小时末。费用只在取样时舍入，按币种保留明确的零价。 */
  function usageDailyCurve(hours, lastHour = 23) {
    let tokens = 0, n = 0
    const totals = {}, correction = {}
    return Array.from({ length: lastHour + 1 }, (_, hour) => {
      const use = hours?.[hour]
      if (use) {
        tokens += use.tokens
        n += use.n
        for (const [cur, amount] of Object.entries(use.money ?? {})) moneyAdd(totals, cur, amount, correction)
      }
      const money = {}
      for (const cur of Object.keys(totals)) money[cur] = moneySample(totals[cur])
      return { tokens, n, money }
    })
  }

  /** 监控、明细和图表按各自实际可比的天数判断，费用只计截至该时刻已有价格的日期。 */
  function usageBaselineReady(samples, { baselineMinDays = USAGE_BASELINE_MIN_DAYS }) {
    return samples.length >= baselineMinDays
  }

  const usageIsVolume = key => key === 'token' || key === 'req' || key === 'c'

  /** 监控和明细共用偏离判断。样本不足时保留样本量和描述统计，不给出 z 值。 */
  function usageDeviation(key, value, samples, config) {
    const median = quantile(samples, .5)
    const m = key === 'c' ? moneySample(median) : median
    const s = mad(samples, m)
    const enough = !usageIsVolume(key) || usageBaselineReady(samples, config)
    const z = enough ? robustZ(value, samples, m, s) : null
    const anomaly = z != null ? Math.abs(z) >= config.zThreshold : key === 'retry' && s === 0 && value > m
    return { m, s, n: samples.length, z, anomaly, ...(!enough && { baselineReady: false }) }
  }

  function usageSortedQuantile(sorted, p) {
    const i = (sorted.length - 1) * p
    return sorted[Math.floor(i)] + (sorted[Math.ceil(i)] - sorted[Math.floor(i)]) * (i - Math.floor(i))
  }

  /** 插值分位数。@param {number[]} values 样本。@param {number} p 分位点。@returns {number|null} 分位数。 */
  function quantile(values, p) {
    if (!values.length) return null
    return usageSortedQuantile([...values].sort((a, b) => a - b), p)
  }

  /** 同一组样本的几个分位数，只排序一次。@param {number[]} values 有限数。@param {number[]} points 分位点。@returns {Array<number|null>} 依次对应各分位点。 */
  function usageQuantiles(values, points) {
    if (!values.length) return points.map(() => null)
    // 定长数组排序不调用比较函数，样本多时快几倍。
    const sorted = values.length === 1 ? values : new Float64Array(values).sort()
    return points.map(p => usageSortedQuantile(sorted, p))
  }

  /** 正态一致性缩放的 MAD。可传入已经按费用精度归一的中位数。 */
  function mad(values, median = quantile(values, .5)) {
    if (!values.length) return null
    return quantile(values.map(x => Math.abs(x - median)), .5) * 1.4826
  }

  /** 鲁棒标准分。可复用监控展示的中位数和 MAD，MAD 为零且偏离时返回 null。 */
  function robustZ(value, baseline, m = quantile(baseline, .5), s = mad(baseline, m)) {
    if (value == null || !baseline.length) return null
    return s > 0 ? (value - m) / s : value === m ? 0 : null
  }

  /** 含并列和连续性修正的双尾 Mann–Whitney 正态近似。@param {number[]} a 第一组。@param {number[]} b 第二组。@returns {object|null} p 值与样本量，每组至少八个。 */
  function mannWhitney(a, b) {
    if (a.length < 8 || b.length < 8) return null
    const all = [...a.map(v => [v, 0]), ...b.map(v => [v, 1])].sort((x, y) => x[0] - y[0])
    let ranks = 0, tie = 0
    for (let i = 0; i < all.length;) {
      let j = i
      while (j + 1 < all.length && all[j + 1][0] === all[i][0]) j++
      for (let k = i; k <= j; k++) if (all[k][1] === 0) ranks += (i + j) / 2 + 1
      tie += (j - i + 1) ** 3 - (j - i + 1)
      i = j + 1
    }
    const n1 = a.length, n2 = b.length, n = n1 + n2
    const u = ranks - n1 * (n1 + 1) / 2, mean = n1 * n2 / 2
    const variance = n1 * n2 / 12 * (n + 1 - tie / (n * (n - 1)))
    const delta = Math.max(0, Math.abs(u - mean) - .5)
    if (variance <= 0 || delta === 0) return { p: 1, n1, n2 }
    const x = delta / Math.sqrt(variance * 2), t = 1 / (1 + .5 * x)
    const p = t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (.37409196 + t * (.09678418 + t * (-.18628806 + t * (.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-.82215223 + t * .17087277)))))))))
    return { p: Math.min(1, Math.max(0, p)), n1, n2 }
  }

  /** 非负样本的基尼系数。@param {number[]} values 样本。@returns {number} 空集或总量零为零。 */
  function gini(values) {
    const sorted = [...values].sort((a, b) => a - b)
    const total = sorted.reduce((a, x) => a + x, 0)
    return total ? sorted.reduce((a, x, i) => a + (2 * (i + 1) - sorted.length - 1) * x, 0) / (sorted.length * total) : 0
  }

  /** 日历日期加天数，不受夏令时影响。@param {string} day YYYY-MM-DD。@param {number} offset 天数。@returns {string} 日期。 */
  function shiftDay(day, offset) {
    return new Date(Date.parse(`${day}T00:00:00Z`) + offset * 86400e3).toISOString().slice(0, 10)
  }

  /** 活跃日期的当前和最长连续天数。@param {string[]} days 活跃日期。@param {string} today 当前日。@returns {object} 连续天数。 */
  function streaks(days, today) {
    const sorted = [...new Set(days)].filter(d => d <= today).sort(), set = new Set(sorted)
    let longest = 0, run = 0, prev = null, streak = 0
    for (const day of sorted) { run = prev && shiftDay(prev, 1) === day ? run + 1 : 1; longest = Math.max(longest, run); prev = day }
    for (let day = set.has(today) ? today : shiftDay(today, -1); set.has(day); day = shiftDay(day, -1)) streak++
    return { streak, longest }
  }

  // ---- src/client/usage-model.js ----
  /**
   * 用量主页的纯计算：数字格式、监控排序和结论、热力图的网格和分级、额度窗口、余额块。
   * 不碰 React 和 DOM，测试直接 import。文字一律不在这里拼，由 usage.js 经字典取。
   */

  const USAGE_Z_FORMAT = new Intl.NumberFormat('en-US', { signDisplay: 'always', minimumFractionDigits: 1, maximumFractionDigits: 1 })

  /** 上下文构成的各部分在接口里的键。 */
  const USAGE_COMP_KEYS = ['tools', 'res', 'reas', 'msg', 'inject', 'sys', 'comp']

  /**
   * token 数的缩写。
   * @param {number | null | undefined} value token 数。
   * @returns {string} 例如 55.68M、1.3k；没有值时是破折号。
   */
  function usageTokens(value) {
    if (value == null) return '—'
    if (value >= 1e6) return `${(value / 1e6).toFixed(2)}M`
    if (value >= 1e3) return `${(value / 1e3).toFixed(value >= 1e5 ? 0 : 1)}k`
    return String(Math.round(value))
  }

  /**
   * 人民币金额，带千分位。
   * @param {number | null | undefined} value 金额。
   * @param {number} [digits] 小数位，默认 2。
   * @returns {string} 例如 ¥15.16、¥2,123.43；没有值时是破折号。
   */
  function usageMoney(value, digits = 2) {
    return usageApiMoney(value, 'CNY', digits)
  }

  /**
   * 等价的 API 费用表里的一个金额：写它自己币种的符号（美元 $、人民币 ¥），带千分位。
   * 不到 0.01 的写四位小数（免得一串 0.00），不到 0.0001 的写「< $0.0001」。
   * @param {number | null | undefined} value 金额。
   * @param {'USD' | 'CNY'} cur 币种。
   * @param {number} [digits] 固定的小数位；不写时按上面说的定。
   * @returns {string} 例如 $189.47、¥2,179.01、$0.0032；没有值时是破折号。
   */
  function usageApiMoney(value, cur, digits) {
    // 小时和汇总的求和顺序可能不同。显示前统一消除浮点尾差，累计和占比仍用原值。
    const amount = moneySample(value)
    if (amount == null) return '—'
    const sign = cur === 'USD' ? '$' : cur === 'CNY' ? '¥' : `${cur} `
    const fixed = places => sign + amount.toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places })
    if (digits !== undefined && !(amount > 0 && amount < 10 ** -digits)) return fixed(digits)
    if (!(amount > 0)) return fixed(2)
    if (amount < 0.0001) return `< ${sign}0.0001`
    return fixed(amount < 0.01 ? 4 : 2)
  }

  /** 分币种的金额里先写美元、再写人民币，其余按字母序。 */
  const USAGE_MONEY_ORDER = ['USD', 'CNY']

  /**
   * 币种的先后：美元在前、人民币在后，其余按字母序。页面上凡是分币种并排写的（金额、监控的柱子、z、集中度）都用这个顺序。
   * @param {string} a 币种。
   * @param {string} b 币种。
   * @returns {number} 排序用的数。
   */
  const usageMoneyCompare = (a, b) => USAGE_MONEY_ORDER.indexOf(a) - USAGE_MONEY_ORDER.indexOf(b) || a.localeCompare(b)

  /**
   * 分币种的几个金额写成一行，用「 · 」隔开；合计为零时保留明确的币种。
   * @param {Record<string, number> | null | undefined} money 币种 → 金额。
   * @param {number} [digits] 固定的小数位（不写时每一位按 usageApiMoney 自己定）。
   * @returns {string} 例如 $302.88 · ¥3.27。
   */
  function usageMoneyList(money, digits) {
    const entries = Object.entries(money ?? {})
      .filter(([, amount]) => amount > 0)
      .sort(([a], [b]) => USAGE_MONEY_ORDER.indexOf(a) - USAGE_MONEY_ORDER.indexOf(b) || a.localeCompare(b))
      .map(([cur, amount]) => usageApiMoney(amount, cur, digits))
    return entries.length > 0 ? entries.join(' · ') : usageApiMoney(0, money?.CNY == null && money?.USD === 0 ? 'USD' : 'CNY', digits)
  }

  /**
   * 一个金额合计怎么写：用量页的金额都是各币种自己的数。没有汇率时分币种写（usageMoneyList）；
   * 概览有有效汇率时折成人民币，里面有美元的带「≈」（参考汇率是约数），只有人民币的就是人民币的数。
   * @param {Record<string, number> | null | undefined} money 币种 → 金额。
   * @param {number | null | undefined} rate 1 美元换多少人民币；没有时 null。
   * @param {number} [digits] 人民币的小数位，默认 2。
   * @returns {string} 例如 $302.88 · ¥3.27、≈ ¥2,020.68、¥3.27。
   */
  function usageMoneyText(money, rate, digits) {
    if (rate == null) return usageMoneyList(money, digits)
    const cny = moneyToCny(money ?? {}, rate)
    return money?.USD > 0 ? `≈ ${usageMoney(cny, digits)}` : usageMoney(cny, digits)
  }

  /**
   * 对有计价覆盖信息的合计使用同一套缺值和部分计价标注。
   * 币种键保留真实零价。指定单币种时只显示该币种的金额。
   */
  function usageChargeText(t, use, rate, currency = null) {
    const money = use?.money ?? use?.totals ?? {}
    const missing = use?.unpricedRequests > 0
    if (!(use?.pricedRequests ?? Object.keys(money).length)) return missing ? t('usage.details.noPrice') : '—'
    if (currency && money[currency] == null) return '—'
    // 小时图的显示金额已经按当前汇率分配，换汇标记仍看该小时实际的美元费用。
    const shown = use.displayMoney ?? money
    const amount = currency ? usageApiMoney(shown[currency], currency)
      : use.displayMoney && rate != null ? usageCostText(shown.CNY, money.USD > 0) : usageMoneyText(shown, rate)
    return missing ? t('usage.details.partial', { amount }) : amount
  }

  /**
   * 监控里「估算费用」这一项今天的数和中位数怎么写：有汇率时宿主给的是人民币的一个数，没有时是各币种的（`x`、`m` 是币种 → 金额）。
   * @param {number | Record<string, number> | null | undefined} value 这一项的 x 或 m。
   * @param {boolean} [approx] 这个数是从美元折算来的（带「≈」）。
   * @returns {string} 例如 ¥4.73、≈ ¥4.73、¥2.00 · $0.39；没有值时是破折号。
   */
  function usageCostText(value, approx = false) {
    if (value == null || (typeof value === 'object' && Object.keys(value).length === 0)) return '—'
    return typeof value === 'number' ? `${approx ? '≈ ' : ''}${usageMoney(value)}` : usageMoneyList(value)
  }

  /**
   * 监控里「估算费用」的 z：有汇率时是一个数；没有汇率时各币种自己的 z，带币种符号，只写算得出来的。
   * @param {{x?: number | Record<string, number> | null, z?: number | null, by?: Record<string, {z?: number | null}>}} vital 这一项。
   * @returns {string} 例如 +5.3、$ +5.3 · ¥0.0；都算不出来时是破折号。
   */
  function usageCostZ(vital) {
    if (typeof vital.x === 'number' || vital.by === undefined) return usageZ(vital.z)
    const parts = Object.entries(vital.by).sort(([a], [b]) => usageMoneyCompare(a, b)).filter(([, own]) => own.z != null).map(([cur, own]) => `${cur === 'USD' ? '$' : '¥'}${usageZ(own.z)}`)
    return parts.length === 0 ? '—' : parts.join(' · ')
  }

  /**
   * 监控一项的柱子：一般一项一条（30 天，最后一根是今天）。金额那一项没有汇率时每个币种一条并排（各是各的数，不画中位线）；
   * 有汇率时页面把各币种的数折成人民币画一条，中位线是宿主给的人民币中位数。
   * @param {string} key 监控项的名字。
   * @param {number[] | Record<string, number[]>} values 接口的 `series[key]`。
   * @param {{x?: number | Record<string, number> | null, m?: number | null, baselineReady?: boolean, by?: Record<string, {m?: number | null}>}} vital 这一项。
   * @param {number | null} [rate] 汇率。
   * @returns {Array<{key: string, values: number[], median: number | null}>} 每条柱子的数和中位线。
   */
  function usageMonitorSeries(key, values, vital, rate) {
    const median = vital.baselineReady === false ? null : vital.m ?? null
    if (key !== 'c') return [{ key, values, median }]
    if (typeof vital.x === 'number') {
      const length = Math.max(values.USD?.length ?? 0, values.CNY?.length ?? 0)
      const merged = Array.from({ length }, (_, i) => (values.CNY?.[i] ?? 0) + (values.USD?.[i] ?? 0) * rate)
      return [{ key, values: merged, median }]
    }
    return Object.keys(values).sort(usageMoneyCompare).map(cur => ({ key: `c:${cur}`, values: values[cur], median: null }))
  }

  /**
   * 监控下面那句「最大来源」：没有汇率时每个有额外费用的币种一句，各按自己币种的占比和最大的原因；
   * 有汇率时折成人民币说一句。心跳唤醒是「距上次请求超过 1 小时」里的一部分，所以它和其余原因比，不和包含它的那一项比；
   * 比其余原因都大时说心跳唤醒，否则说这个币种里最大的那个原因。
   * @param {{missXMoney: Record<string, number>, T: {money: Record<string, number>}, missBy: Array<{why: string, money: Record<string, number>}>, wakeInfo: {n: number, extraMoney: Record<string, number>}}} data 接口的总览。
   * @param {number | null} [rate] 汇率。
   * @returns {Array<{kind: 'wake' | 'reason', reason?: string, cur: string, share: number, cost: number, top: number}>} 每个币种（有汇率时只有人民币）一项，金额是这个币种的数；没有额外费用时是空数组。
   */
  function usageMissLevers({ missXMoney, T, missBy, wakeInfo }, rate = null) {
    const amount = rate == null ? (money, cur) => money?.[cur] ?? 0 : money => moneyToCny(money ?? {}, rate)
    return (rate == null ? Object.keys(missXMoney) : ['CNY']).flatMap((cur) => {
      const total = amount(T.money, cur), miss = amount(missXMoney, cur)
      if (!(miss > 0) || !(total > 0) || missBy.length === 0) return []
      const extra = wakeInfo.n > 0 ? amount(wakeInfo.extraMoney, cur) : 0
      const pick = missBy.reduce((best, row) => {
        const top = amount(row.money, cur) - (row.why === 'gap-over-1h' ? extra : 0)
        return top > best.top ? { kind: 'reason', reason: row.why, top } : best
      }, { kind: 'wake', top: extra })
      if (!(pick.top > 0)) return []
      return [{ ...pick, cur, share: miss / total, cost: miss }]
    })
  }

  /**
   * 每家提供商一行。未计价的请求单列，免费期只显示尚未过期的模型。
   * @param {object | undefined} apiCost 接口总览的 `apiCost`。
   * @param {string} today 接口给的今天（YYYY-MM-DD）。
   * @returns {Array<{provider: string | null, requests: number, tokens: number, totals: Record<string, number>, models: object[], unpriced: object[], free: object[]}>} 顺序同接口。
   */
  function usageApiCostGroups(apiCost, today) {
    return (apiCost?.providers ?? []).map(group => {
      const free = group.models.filter(item => item.freeUntil !== undefined && item.freeUntil >= today)
      return {
        provider: group.provider,
        requests: group.mainRequests,
        tokens: group.tokens.total,
        totals: group.totals,
        pricedRequests: group.models.reduce((n, item) => n + (item.requests ?? item.mainRequests ?? 0), 0),
        unpricedRequests: group.unpriced.reduce((n, item) => n + (item.requests ?? item.mainRequests ?? 0), 0),
        models: group.models,
        unpriced: group.unpriced,
        free,
      }
    })
  }

  /**
   * 比例转百分数。
   * @param {number | null | undefined} value 0–1 的比例。
   * @param {number} [digits] 小数位，默认 1。
   * @returns {string} 例如 85.0%；没有值时是破折号。
   */
  function usagePercent(value, digits = 1) {
    return value == null ? '—' : `${(value * 100).toFixed(digits)}%`
  }

  /**
   * 带千分位的整数。
   * @param {number} value 数。
   * @returns {string} 例如 1,349。
   */
  function usageCount(value) {
    return Math.round(value).toLocaleString('en-US')
  }

  /**
   * z 值的显示：带符号，一位小数。
   * @param {number | null | undefined} z z 值。
   * @returns {string} 例如 +5.3、-1.7；没有基线时是破折号。
   */
  function usageZ(z) {
    if (z == null) return '—'
    return USAGE_Z_FORMAT.format(z)
  }

  /**
   * 日期去掉年份。
   * @param {string} day `YYYY-MM-DD`。
   * @returns {string} `MM-DD`。
   */
  function usageMonthDay(day) {
    return day.slice(5)
  }

  /**
   * p 值的显示，照统计惯例省掉小数点前的 0。
   * @param {number | null | undefined} p p 值。
   * @returns {string} 例如 p < .001、p = .053；没有值时是空串。
   */
  function usagePValue(p) {
    if (p == null) return ''
    if (p < 0.001) return 'p < .001'
    return `p = ${p.toFixed(p < 0.1 ? 3 : 2).replace(/^0/, '')}`
  }

  /**
   * 毫秒时间在本机时区的月日。
   * @param {number} at 毫秒时间。
   * @returns {string} `MM-DD`。
   */
  function usageLocalMonthDay(at) {
    const date = new Date(at)
    return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  }

  /**
   * 提供方的显示名：概览的 `providerNames`（宿主按模型设置页同一个来源查好的）；查不到的原样写 ID。
   * @param {string} id 接口里的提供方 id。
   * @param {string} [fallback] id 缺失时使用的本地化名称。
   * @param {Record<string, string>} [names] 概览的 `providerNames`。
   * @returns {string} 显示名。
   */
  function usageProviderName(id, fallback, names = {}) {
    const name = id != null && Object.hasOwn(names, id) ? names[id] : null
    return typeof name === 'string' && name.trim() ? name : id || fallback
  }

  /**
   * 监控行的顺序：偏离基线最大的在最上面，没有基线的排最后；z 相同时保持接口给的顺序。
   * @param {Array<{z: number | null}>} vitals 接口的 `vitals`。
   * @returns {Array<{z: number | null}>} 排好序的新数组。
   */
  function usageVitalOrder(vitals) {
    const score = row => row.z == null ? -1 : Math.abs(row.z)
    return [...vitals].sort((a, b) => score(b) - score(a))
  }

  /**
   * 监控行的亮度档：偏离越大越亮。|z| ≥ 2 为 `strong`，1 ≤ |z| < 2 为 `mid`，|z| < 1 为 `low`，没有基线为 `none`。
   * @param {number | null | undefined} z 监控行的 z 值。
   * @returns {'strong' | 'mid' | 'low' | 'none'} 亮度档。
   */
  function usageVitalTone(z) {
    if (z == null) return 'none'
    const size = Math.abs(z)
    return size >= 2 ? 'strong' : size >= 1 ? 'mid' : 'low'
  }

  /**
   * 顶栏和侧边栏共用宿主的异常标记。累计用量没有 z 值时不计入正常。
   * @param {Array<{key: string, anomaly: boolean, z?: number | null}>} vitals 接口的 `vitals`。
   * @returns {{bad: number, ok: number, serious: boolean}} 异常数、正常数，以及重试是否异常（用橙色）。
   */
  function usageVerdict(vitals) {
    const bad = vitals.filter(vital => vital.anomaly)
    const present = value => value != null && (typeof value === 'number' || Object.keys(value).length > 0)
    const ok = vitals.filter(vital => !vital.anomaly && vital.observed !== false && vital.n > 0 &&
      present(vital.x) && present(vital.m) && (!usageIsVolume(vital.key) || vital.z != null)).length
    return { bad: bad.length, ok, serious: bad.some(vital => vital.key === 'retry') }
  }

  const usageQuantile = quantile

  /**
   * 一天落在第几级。
   * @param {number | undefined} value 当天的值。
   * @param {number[]} cuts `usageHeatCuts` 给的分级线。
   * @returns {number} 0–4；没有用量时是 -1。
   */
  function usageHeatLevel(value, cuts) {
    if (value === undefined || value <= 0) return -1
    return cuts.filter(cut => value > cut).length
  }

  /**
   * 请求间隔分桶的标签要素，文字由字典拼。
   * @param {{fromSeconds: number, toSeconds: number | null}} gap 接口的一个分桶。
   * @returns {{kind: 'under' | 'over' | 'range', a: number, b?: number, unit: 'minute' | 'hour'}} 例如 1–5 分钟是 range、1、5、minute。
   */
  function usageGapLabel({ fromSeconds, toSeconds }) {
    const hours = (fromSeconds >= 3600) || (fromSeconds === 0 && toSeconds >= 3600)
    const unit = hours ? 'hour' : 'minute'
    const scale = hours ? 3600 : 60
    if (fromSeconds === 0) return { kind: 'under', a: toSeconds / scale, unit }
    if (toSeconds === null) return { kind: 'over', a: fromSeconds / scale, unit }
    return { kind: 'range', a: fromSeconds / scale, b: toSeconds / scale, unit }
  }

  /**
   * 从命中率分桶推缓存有效期：命中率中位数还过半的最后一个分桶的上界。
   * @param {Array<{toSeconds: number | null, p50: number | null}>} gaps 接口的 `gaps`，按间隔从短到长。
   * @returns {number | null} 分钟数；没有这样的分桶，或者最长的分桶也命中时是 null。
   */
  function usageCacheLifeMinutes(gaps) {
    let last = null
    for (const gap of gaps) if (gap.p50 != null && gap.p50 > 50) last = gap
    return last === null || last.toSeconds === null ? null : Math.round(last.toSeconds / 60)
  }

  /**
   * 额度用掉的百分比的文字：不足 100 时向下取整，没用尽就不显示 100%（99.5 写 99%）；用尽以后照常四舍五入。
   * @param {number} percent 用掉的百分比。
   * @returns {string} 例如 99%。
   */
  function usageQuotaPercent(percent) {
    if (!Number.isFinite(percent)) return '—'
    return `${percent >= 100 ? Math.round(percent) : Math.max(0, Math.floor(percent))}%`
  }

  /**
   * 额度重置时间，按本机时区：今天只写时分，别的日子带月日。
   * @param {string | undefined} iso ISO 8601 时间。
   * @param {number} [now] 现在的毫秒数。
   * @returns {string} 例如 19:46、11-08 02:00；没有或解析不了时是空串。
   */
  function usageResetTime(iso, now = Date.now()) {
    if (!iso) return ''
    const at = new Date(iso)
    if (Number.isNaN(at.getTime())) return ''
    const pad = value => String(value).padStart(2, '0')
    const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`
    const today = new Date(now)
    const sameDay = at.getFullYear() === today.getFullYear() && at.getMonth() === today.getMonth() && at.getDate() === today.getDate()
    return sameDay ? time : `${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${time}`
  }

  /**
   * 上下文构成，从大到小。
   * @param {Record<string, number> | undefined} comp 接口的 `compT` 或会话的 `comp`。
   * @returns {Array<{key: string, v: number}>} 各部分。
   */
  function usageCompParts(comp) {
    return USAGE_COMP_KEYS
      .map(key => ({ key, v: comp?.[key] ?? 0 }))
      .sort((a, b) => b.v - a.v)
  }

  /**
   * RATE_LIMIT 是不是全部有上游的具体原因：只比较同一批限流重试里明确的上游错误。
   * @param {{codes: Record<string, number>, limitWhy?: Record<string, number>}} status 接口的一个提供方。
   * @returns {boolean} 是否全部来自上游。
   */
  function usageRateLimitUpstream({ codes, limitWhy }) {
    const limited = codes.RATE_LIMIT ?? 0
    return limited > 0 && (limitWhy?.overloaded ?? 0) + (limitWhy?.endpoint_unavailable ?? 0) === limited
  }

  /**
   * `{key: 次数}` 按次数从多到少排成一行的要素。
   * @param {Record<string, number> | undefined} counts 次数表。
   * @returns {string} 例如 overloaded 15 · TIMEOUT 2。
   */
  function usageCountList(counts) {
    return Object.entries(counts ?? {})
      .sort((a, b) => b[1] - a[1])
      .map(([key, n]) => `${key} ${n}`)
      .join(' · ')
  }

  /**
   * 左栏「余额与额度」用的数据：DeepSeek 余额（人民币在前，余额为 0 的币种不列，全是 0 时留第一种）、余额减少和本机估算的差额（两边都是 0 时不列；余额接口比本机估算慢时「其他地方」取 0）、各家的额度窗口、查询出问题的提供方。
   * @param {{queriedAt?: number, providers?: Array<{id: string, name: string, state: string, stale?: boolean, queriedAt?: number, balances?: Array<{currency: string, total: string}>, plan?: string, windows?: Array<{key: string, percent?: number, resetsAt?: string}>}>, spend?: {cny: number, since: number} | null}} quota 宿主 quota.overview 的响应。
   * @param {{money: Record<string, number>} | null} local 余额开始观察以来本机会话的估算费用（各币种自己的数；和余额比只用人民币那部分）。
   * @returns {{balances: Array<{currency: string, total: string}>, gap: {since: number, spend: number, local: number, other: number} | null, plans: Array<{id: string, name: string, windows: Array<object>}>, problems: Array<{id: string, name: string, state: string, stale: boolean, queriedAt?: number}>, readings: Array<{id: string, name: string, queriedAt?: number}>, queriedAt?: number} | null} 什么都没有时是 null，比如一家的密钥都没配。
   */
  function usageBalanceBlock(quota, local) {
    const providers = quota.providers ?? []
    const official = providers.find(provider => provider.id === 'deepseek-official')
    const sorted = [...(official?.balances ?? [])].sort((a, b) => Number(b.currency === 'CNY') - Number(a.currency === 'CNY'))
    const nonzero = sorted.filter(balance => Number(balance.total) !== 0)
    const balances = nonzero.length > 0 ? nonzero : sorted.slice(0, 1)
    const spend = quota.spend
    const localCny = local?.money?.CNY ?? 0
    const gap = spend == null || local === null || (spend.cny === 0 && localCny === 0)
      ? null
      : { since: spend.since, spend: spend.cny, local: local.money?.CNY ?? 0, other: Math.max(0, spend.cny - (local.money?.CNY ?? 0)) }
    const plans = providers
      .filter(provider => (provider.windows?.length ?? 0) > 0)
      .map(provider => ({
        id: provider.id,
        name: [provider.name, provider.plan].filter(Boolean).join(' '),
        windows: provider.windows,
      }))
    const problems = providers
      .filter(provider => provider.state !== 'ok')
      .map(provider => ({ id: provider.id, name: provider.name, state: provider.state, stale: provider.stale === true, queriedAt: provider.queriedAt }))
    if (balances.length === 0 && gap === null && plans.length === 0 && problems.length === 0) return null
    // 普通读取也可能命中几分钟前的缓存。失败套餐的观测时间在 problems 里，
    // 成功读数的时间也要保留，不能在接口整体失败时改用本次查询时间。
    const readings = providers
      .filter(provider => provider.state === 'ok' && (provider.windows?.length || provider.id === 'deepseek-official' && balances.length))
      .map(({ id, name, queriedAt }) => ({ id, name, queriedAt }))
    return { balances, gap, plans, problems, readings, queriedAt: quota.queriedAt }
  }

  /**
   * 余额的显示：人民币用符号，别的币种写代码。
   * @param {{currency: string, total: string}} balance 余额。
   * @returns {string} 例如 ¥120.50、USD 380.27。
   */
  function usageBalanceText({ currency, total }) {
    const value = Number(total)
    const amount = Number.isFinite(value) ? value.toFixed(2) : total
    return currency === 'CNY' ? `¥${amount}` : `${currency} ${amount}`
  }

  /**
   * 毫秒时间在本机时区的时分。
   * @param {number | undefined} at 毫秒时间。
   * @returns {string} `HH:mm`；没有值时是空串。
   */
  function usageLocalTime(at) {
    if (at === undefined) return ''
    const date = new Date(at)
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  }

  /** 旧快照同日显示时刻，跨日补日期，跨年保留年份。 */
  function usageSnapshotTime(at, now = Date.now()) {
    if (at == null || !Number.isFinite(new Date(at).getTime())) return '—'
    const date = usageLocalDay(at), today = usageLocalDay(now)
    const prefix = date === today ? '' : (date.slice(0, 4) === today.slice(0, 4) ? date.slice(5) : date) + ' '
    return prefix + usageLocalTime(at)
  }

  /** 侧边栏卡片两次自动读取之间的最短间隔。 */
  const USAGE_CARD_MIN_GAP_MS = 60_000

  /**
   * 侧边栏卡片现在要不要读一次。卡片没有定时器，只在事件发生时问这个函数：挂载、窗口回到前台、有会话结束、展开。
   * 第一次直接读。之后窗口不在前台时只记下变化，自动重试按上次尝试时间限频，首读失败后主动展开可立即重试。
   * @param {{readAt: number | null, attemptedAt?: number | null, snapshot?: object, dirty: boolean, focused: boolean, manual?: boolean, now: number}} state 上次读到和尝试的时间、概览、待更新状态、前台状态、是否主动展开和当前时间。
   * @returns {boolean} 要不要读。
   */
  function usageCardShouldRead({ readAt, attemptedAt = readAt, dirty, focused, manual, now, snapshot }) {
    if (attemptedAt === null) return true
    if (!focused) return false
    if (readAt === null) return manual === true || now - attemptedAt >= USAGE_CARD_MIN_GAP_MS
    if (attemptedAt <= readAt) {
      if (snapshot?.period?.until != null && now >= snapshot.period.until) return true
      if (snapshot?.todayStart != null ? !usageSameDay(snapshot, now) : usageLocalDay(readAt) !== usageLocalDay(now)) return true
    }
    return dirty && now - Math.max(readAt, attemptedAt) >= USAGE_CARD_MIN_GAP_MS
  }

  /** 概览的日界由宿主按统计时区提供，跨夏令时时一天不一定是 24 小时。 */
  function usageSameDay(snapshot, now) {
    return snapshot.todayStart == null || (now >= snapshot.todayStart && now < snapshot.tomorrowStart)
  }

  /**
   * 两次会话状态之间有没有会话结束。
   * @param {Map<string, {running?: boolean}>} before 之前的状态。
   * @param {Map<string, {running?: boolean}>} after 现在的状态。
   * @returns {boolean} 有会话从运行中变成不在运行时是 true。
   */
  function usageSessionFinished(before, after) {
    for (const [id, status] of after) {
      if (before.get(id)?.running === true && status?.running === false) return true
    }
    return false
  }

  /**
   * 侧边栏卡片的今日数字。
   * @param {{vitals: Array<{key: string, x?: number | Record<string, number> | null, anomaly?: boolean}>, rmb?: {rate: number, date: string, day: string} | null}} overview 宿主的概览。
   * @returns {{tokens: number, requests: number, cost: number | Record<string, number>, bad: number, serious: boolean}} 今天的 token、模型请求、分币种费用和偏离基线的项数；`rmb` 是这次概览用的汇率记录。
   */
  function usageCardToday(overview) {
    const value = key => overview.vitals.find(vital => vital.key === key)?.x ?? 0
    const verdict = usageVerdict(overview.vitals)
    const cost = overview.vitals.find(vital => vital.key === 'c')
    const summary = overview.ranges?.today
    return {
      tokens: value('token'), requests: value('req'), bad: verdict.bad, serious: verdict.serious,
      // 保留原币种和计价记录数，零价与缺价不通过金额大小来区分。
      cost: summary?.money ?? (cost?.observed === false ? null : cost?.x ?? {}),
      ...(summary ? { day: overview.today, pricedRequests: summary.pricedRequests, unpricedRequests: summary.unpricedRequests } : {}),
      rmb: overview.rmb ?? null,
      hit: overview.vitals.find(vital => vital.key === 'hit')?.x ?? null,
      anomalies: overview.vitals.filter(vital => vital.anomaly).map(vital => vital.key),
      priceMissing: overview.todayInfo?.priceMissing ?? [],
      ...(overview.todayInfo?.official ? { official: overview.todayInfo.official } : {}),
      baselineDays: overview.baselineDays ?? null,
    }
  }

  /**
   * 卡片上的额度：每家一行，写 5 小时和本周两个窗口。
   * 两个窗口都没有（只有本月）的那一家不上卡片，本月只在用量主页显示。
   * @param {Array<{id: string, name: string, windows: Array<{key: string, percent?: number, resetsAt?: string}>}>} plans usageBalanceBlock 的 plans。
   * @returns {Array<{id: string, name: string, h5?: {percent: number, resetsAt?: string}, week?: {percent: number, resetsAt?: string}}>} 每家一行；没有的窗口不给。
   */
  function usageCardPlans(plans) {
    return plans.flatMap((plan) => {
      const pick = (key) => {
        const item = plan.windows.find(window => window.key === key)
        return item === undefined ? undefined : { percent: item.percent, ...(item.resetsAt ? { resetsAt: item.resetsAt } : {}) }
      }
      const h5 = pick('5h'), week = pick('week')
      return h5 === undefined && week === undefined ? [] : [{ id: plan.id, name: plan.name, ...(h5 ? { h5 } : {}), ...(week ? { week } : {}) }]
    })
  }

  /**
   * 按 Esc 时卡片做什么。对话框和菜单优先；焦点在输入框里时 Esc 归输入框，除非鼠标正停在卡片上。
   * @param {{open: boolean, pageActive: boolean, hovering: boolean, typing: boolean, blocked: boolean}} state 卡片展开没有、用量主页开着没有、鼠标在不在卡片上、焦点在不在输入框里、有没有对话框或菜单。
   * @returns {'collapse' | 'close-page' | null} 收起卡片、回到会话，或者不管。
   */
  function usageCardEscapeAction({ open, pageActive, hovering, typing, blocked }) {
    if (blocked) return null
    if (typing && !hovering) return null
    if (open) return 'collapse'
    return pageActive ? 'close-page' : null
  }

  const USAGE_RMB_KEY = 'dsh-workbench.usage.rmb'
  let usageRmbRecord = null

  /** 本机日历日 `YYYY-MM-DD`。@param {number} at 毫秒时间。@returns {string} 日期。 */
  function usageLocalDay(at) {
    const date = new Date(at)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  }

  /** 一条汇率记录（宿主 usage-rate 的结果）像不像样。@param {unknown} record 记录。@returns {boolean} 像样时 true。 */
  function usageRmbValid(record) {
    return record !== null && typeof record === 'object' && Number.isFinite(record.rate) && record.rate > 0 && typeof record.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(record.date) && typeof record.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(record.day)
  }

  /**
   * 本机当天取得的汇率记录，记在这台机器上，用量主页和侧边栏卡片共用一份。
   * 过了那一天（按本机日历日）就不算数，页面重新读概览时宿主也会说没有当天的缓存。
   * @param {number} [now] 毫秒时间。
   * @returns {{rate: number, date: string, day: string, fetchedAt?: string} | null} 当天的记录；没有或过了日子时 null。
   */
  function usageRmbToday(now = Date.now()) {
    return usageRmbRecord !== null && usageRmbRecord.day === usageLocalDay(now) ? usageRmbRecord : null
  }

  function usageRmbLoad() {
    try {
      const text = window.localStorage.getItem(USAGE_RMB_KEY)
      const record = text === null ? null : JSON.parse(text)
      if (usageRmbValid(record)) usageRmbRecord = record
      else if (text !== null) window.localStorage.removeItem(USAGE_RMB_KEY)
    } catch {
      // 存储被禁用或内容坏了：忽略本机记录。
    }
  }

  /**
   * 记下或清掉本机的汇率记录。
   * @param {{rate: number, date: string, day: string, fetchedAt?: string} | null} record 记录；null 是清掉。
   * @returns {void}
   */
  function usageRmbSet(record) {
    usageRmbRecord = record
    try {
      if (record === null) window.localStorage.removeItem(USAGE_RMB_KEY)
      else window.localStorage.setItem(USAGE_RMB_KEY, JSON.stringify(record))
    } catch {
      // 存储被禁用时这次会话里照样能用，只是下次不记得。
    }
  }

  usageRmbLoad()

  // ---- src/client/usage-charts.js ----
  /**
   * 用量页的图：范围、格子、柱子和图下面的数字。都是纯函数，不碰 DOM，界面在 usage.js。
   * 时间从左往右。图和统计使用同一指标，连续天数来自全部历史。
   */

  const USAGE_CHART_DAY_MS = 86400000
  const USAGE_SEGMENT_DAYS = 30
  const USAGE_MAX_SEGMENTS = 6
  const USAGE_NO_USE = Object.freeze({ tokens: 0, money: Object.freeze({}), n: 0 })
  const USAGE_SIGNED_FORMAT = new Intl.NumberFormat('en-US', { style: 'percent', signDisplay: 'always', maximumFractionDigits: 0 })

  /** 今日、24 小时、7 天用柱状图，其余用热力图。 */
  const USAGE_SMALL_RANGES = ['today', '24h', '7d']
  const USAGE_RANGES = [...USAGE_SMALL_RANGES, '30', '365', 'all']
  const USAGE_DEFAULT_RANGE = '30'

  /** @param {string} range 范围。@returns {boolean} 是不是柱状图的范围。 */
  function usageIsSmallRange(range) {
    return USAGE_SMALL_RANGES.includes(range)
  }

  const usageNoon = day => Date.parse(`${day}T12:00:00Z`)
  const usageWeekdayOf = day => (new Date(usageNoon(day)).getUTCDay() + 6) % 7
  const usageDayUse = (data, day) => data.year[day] ?? USAGE_NO_USE
  const usageHourUse = (data, day, hour) => data.recentHours?.[day]?.[hour] ?? USAGE_NO_USE
  /**
   * 几个小时或日期合并成一格。主请求数与计价记录数独立，后者还包括压缩和重试尝试。
   */
  function usageSumUse(uses) {
    const total = { tokens: 0, money: moneySum(uses.map(use => use.money)), n: 0, pricedRequests: 0, unpricedRequests: 0 }
    if (uses.some(use => use.displayMoney)) total.displayMoney = moneySum(uses.map(use => use.displayMoney))
    for (const use of uses) {
      total.tokens += use.tokens
      total.n += use.n
      total.pricedRequests += use.pricedRequests ?? 0
      total.unpricedRequests += use.unpricedRequests ?? 0
    }
    return total
  }

  /** 以显示单位分配尾差，余数相同时较早的小时优先。只写显示副本。 */
  function usageDistributeMoney(items, cur, scale, units) {
    const parts = items.map(money => {
      const value = moneySample(money[cur] * scale)
      const whole = Math.floor(value)
      units -= whole
      return { money, whole, remainder: value - whole }
    })
    parts.sort((a, b) => b.remainder - a.remainder)
    parts.forEach(({ money, whole }, i) => { money[cur] = (whole + (i < units ? 1 : 0)) / scale })
  }

  /** 小时与累计共用显示金额，统计、柱高和占比始终读原始 money。 */
  function usageHourReadings(slots, total, rate) {
    const amounts = money => rate == null || !Object.keys(money).length ? { ...money } : { CNY: moneyToCny(money, rate) }
    const round = value => Math.round(moneySample(value))
    const shown = slots.map(slot => slot.future ? {} : amounts(slot.use.money ?? {}))
    for (const [cur, sum] of Object.entries(amounts(total))) {
      const cents = round(sum * 100)
      const charged = shown.filter(money => money[cur] > 0)
      if (charged.length < 2 || !Number.isSafeInteger(cents)) continue
      // 小于一分的读数占用多少分就先扣多少。小于万分之一的仍显示上界，不抹成零。
      const regular = [], small = []
      let smallSum = 0, tiny = 0
      for (const money of charged) {
        const amount = moneySample(money[cur])
        if (amount >= .01) regular.push(money)
        else if (amount >= .0001) { small.push(money); smallSum += amount }
        else tiny += amount
      }
      const reserved = round((smallSum + tiny) * 100)
      usageDistributeMoney(regular, cur, 100, cents - reserved)
      // 避免连续舍入跨过半分。例如 0.02496 先变成 0.0250 再取两位会多一分。
      let units = round(smallSum * 10000)
      if (sum >= .01) units += reserved - round(units / 100 + tiny * 100)
      else units = round(sum * 10000) - round(tiny * 10000)
      usageDistributeMoney(small, cur, 10000, units)
    }
    return slots.map((slot, i) => Object.keys(shown[i]).length
      ? { ...slot, use: { ...slot.use, displayMoney: shown[i] } }
      : slot)
  }

  /** 未能计价的小时可以留空柱，但不能把费用占比写成 0%。 */
  function usageHasMetric(use, metric) {
    if (metric === 'tokens' || metric === 'n') return true
    if (metric === 'c') return Object.keys(use.money ?? {}).length > 0
    return use.money?.[metric.slice(2)] != null
  }

  // 费用只在统计比较前取整，累计线和份额仍使用原始金额。
  const usageMetricSample = (value, metric) => metric === 'tokens' || metric === 'n' ? value : moneySample(value)

  /**
   * 一小时的缓存命中率：缓存读取 Token ÷ 提示 Token。
   * @param {{rd?: number, prompt?: number}} use 一小时的用量。
   * @returns {number | null} 0 到 1；这个小时没有请求（或旧数据没有这两个字段）时是 null。
   */
  function usageHitRate(use) {
    return use.prompt > 0 ? (use.rd ?? 0) / use.prompt : null
  }

  /**
   * 一小时（或一格）的用量在所选指标上的数。金额的指标 `c:USD`、`c:CNY` 是各币种自己的数；有汇率时 `c` 是页面折成人民币的数。
   * @param {{money?: Record<string, number>}} use 用量。
   * @param {string} metric 指标。
   * @param {number} [rate] 1 美元换多少人民币。
   * @returns {number} 这个指标上的数。
   */
  function usageUseValue(use, metric, rate) {
    if (metric === 'tokens' || metric === 'n') return use[metric]
    return metric === 'c' ? moneyToCny(use.money, rate) : (use.money?.[metric.slice(2)] ?? 0)
  }

  const usageShiftDay = shiftDay

  /**
   * 上面的轴：每个月占哪几列。只占一列的月放不下字，只留最后一个，靠右写。
   * @param {Array<string | null>} days 每一列的日期，不画的列是 null。
   * @param {number} minSpan 至少占几列才写。
   * @returns {Array<{from: number, to: number, month: number, end: boolean, year: string}>} 按列排。
   */
  function usageMonthSpans(days, minSpan) {
    const spans = []
    days.forEach((day, col) => {
      if (day === null) return
      const key = day.slice(0, 7)
      const last = spans.at(-1)
      if (last?.key === key) last.to = col
      else spans.push({ key, from: col, to: col, month: Number(day.slice(5, 7)) })
    })
    const wide = (span) => span.to - span.from + 1 >= minSpan
    return spans
      .filter((span, index) => wide(span) || index === spans.length - 1)
      .map(({ from, to, month, key }) => ({ from, to, month, year: key.slice(0, 4), end: to - from + 1 < minSpan }))
  }

  /**
   * 30 天的格子：一列一天，一格 3 小时，今天在最右边，更早的往左滚动，列数按 30 天一段取整。
   * 每月 1 号那一列前面一条分隔线，左边那一列是第一次使用之前（不画）时不画。第一次使用之前和还没到的时段不算格子。
   * @param {object} data 用量接口的回答。
   * @returns {object} 格子、分隔线和轴。
   */
  function usageHeatDayGrid(data) {
    const first = data.life.first ?? data.today
    const age = Math.round((usageNoon(data.today) - usageNoon(first)) / USAGE_CHART_DAY_MS) + 1
    const cols = Math.min(USAGE_MAX_SEGMENTS, Math.ceil(age / USAGE_SEGMENT_DAYS)) * USAGE_SEGMENT_DAYS
    const cells = []
    const rules = []
    const dayLabels = []
    const days = []
    for (let col = 0; col < cols; col += 1) {
      const day = usageShiftDay(data.today, col - cols + 1)
      const hidden = day < first
      days.push(hidden ? null : day)
      if (hidden) continue
      const date = Number(day.slice(8))
      if (date === 1 && col > 0 && days[col - 1] !== null) rules.push(col)
      dayLabels.push({ col, date, minor: !(date === 1 || date % 5 === 0), today: day === data.today })
      for (let row = 0; row < 8; row += 1) {
        const from = row * 3
        if (day === data.today && from > data.nowH) continue
        const use = usageSumUse([0, 1, 2].map(step => usageHourUse(data, day, from + step)))
        cells.push({ col, row, day, from, size: 3, use, now: day === data.today && data.nowH >= from && data.nowH < from + 3 })
      }
    }
    return { kind: 'days', cols, rows: 8, cells, rules, months: usageMonthSpans(days, 2), dayLabels, rowLabels: [0, 1, 2, 3].map(step => ({ row: step * 2, span: 2, hour: step * 6 })) }
  }

  /**
   * 1 年和全部的格子：一列一周，周一在最上面，一格一天。
   * @param {object} data 用量接口的回答。
   * @param {string} startDay 从哪天开始画。
   * @returns {object} 格子和轴。
   */
  function usageHeatWeekGrid(data, startDay) {
    const start = usageShiftDay(startDay, -usageWeekdayOf(startDay))
    const cols = Math.floor((usageNoon(data.today) - usageNoon(start)) / USAGE_CHART_DAY_MS / 7) + 1
    const cells = []
    const mondays = []
    for (let col = 0; col < cols; col += 1) {
      mondays.push(usageShiftDay(start, col * 7))
      for (let row = 0; row < 7; row += 1) {
        const day = usageShiftDay(start, col * 7 + row)
        if (day > data.today || day < startDay) continue
        cells.push({ col, row, day, from: 0, size: 24, use: usageDayUse(data, day), now: day === data.today })
      }
    }
    return { kind: 'weeks', cols, rows: 7, cells, rules: [], months: usageMonthSpans(mondays, 2), rowLabels: [0, 2, 4].map(row => ({ row, span: 2, weekday: row })) }
  }

  /**
   * 某个热力图范围的格子。
   * @param {object} data 用量接口的回答。
   * @param {'30' | '365' | 'all'} range 范围。
   * @returns {object} `usageHeatDayGrid` 或 `usageHeatWeekGrid` 的结果。
   */
  function usageHeatGridOf(data, range) {
    if (range === '30') return usageHeatDayGrid(data)
    return usageHeatWeekGrid(data, range === '365' ? usageShiftDay(data.today, -364) : (data.life.first ?? data.today))
  }

  /**
   * 分级线：有用量的值取 20、40、60、80 分位。
   * @param {number[]} values 画出来的所有格子在当前指标上的值。
   * @returns {number[]} 四条分级线；都没有用量时是空数组。
   */
  function usageHeatCuts(values) {
    const used = values.filter(value => value > 0)
    return used.length === 0 ? [] : [0.2, 0.4, 0.6, 0.8].map(p => usageQuantile(used, p))
  }

  /**
   * 热力图的列：第一列是纵轴，每条分隔线单占一列。
   * @param {{cols: number, rules: number[]}} grid 格子。
   * @returns {{template: string, lineOf: number[]}} `grid-template-columns` 的值和每一列的起始网格线。
   */
  function usageHeatTracks(grid) {
    const rules = new Set(grid.rules)
    const tracks = ['38px']
    const lineOf = []
    let line = 2
    for (let col = 0; col < grid.cols; col += 1) {
      if (rules.has(col)) {
        tracks.push('3px')
        line += 1
      }
      tracks.push('var(--cell)')
      lineOf.push(line)
      line += 1
    }
    return { template: tracks.join(' '), lineOf }
  }

  /**
   * 键盘在格子之间移动。
   * @param {Array<{col: number, row: number}>} cells 格子。
   * @param {number} index 现在在哪一格。
   * @param {string} key 按键。
   * @returns {number | null} 要去的格子；不处理这个键或那个位置没有格子时是 null。
   */
  function usageHeatMove(cells, index, key) {
    if (cells.length === 0) return null
    if (key === 'Home') return 0
    if (key === 'End') return cells.length - 1
    const offsets = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
    const offset = offsets[key]
    const here = cells[index]
    if (offset === undefined || here === undefined) return null
    const next = cells.findIndex(cell => cell.col === here.col + offset[0] && cell.row === here.row + offset[1])
    return next === -1 ? null : next
  }

  function usageRangeStart(data, range) {
    if (range === '30') return usageShiftDay(data.today, -29)
    if (range === '365') return usageShiftDay(data.today, -364)
    return data.life.first ?? data.today
  }

  /**
   * 范围里的日期，升序。活跃日按当前指标过滤。
   * @param {object} data 用量接口的回答。
   * @param {'30' | '365' | 'all'} range 范围。
   * @returns {string[]} 日期。
   */
  function usageRecordedDays(data, range) {
    const start = usageRangeStart(data, range)
    return Object.keys(data.year).filter(day => day >= start && day <= data.today).sort()
  }

  function usageRangeDays(data, range, metric = 'tokens', rate) {
    return usageRecordedDays(data, range).filter(day => usageUseValue(data.year[day], metric, rate) > 0)
  }

  /**
   * 左侧汇总在所选范围的数字：「全部」是累计，其余范围来自接口的 `ranges`，窗口和图一致。
   * @param {object} data 用量接口的回答。
   * @param {string} range 范围。
   * @returns {{tokens: number, money: Record<string, number>, input: number, rd: number, wr: number, out: number, req: number, turns: number, sessions: number, tools: number, comp: number, retries: number}} 汇总字段，同 `data.life` 里的同名字段。
   */
  function usageRangeSummary(data, range) {
    return range === 'all' ? data.life : data.ranges[range]
  }

  /**
   * 热力图下面的数字。「连续」两项从今天往回算，不随范围变。
   * @param {object} data 用量接口的回答。
   * @param {'30' | '365' | 'all'} range 范围。
   * @returns {object} 活跃天数、连续、中位数、单日最高和最活跃的时段。
   */
  function usageRangeStats(data, range, metric = 'tokens', rate) {
    const days = usageRangeDays(data, range, metric, rate)
    const valueOf = use => usageUseValue(use, metric, rate)
    const values = days.map(day => valueOf(data.year[day]))
    const peak = values.reduce((best, value, i) => best === -1 || value > values[best] ? i : best, -1)
    let busy = { wd: null, hour: null }
    let top = 0
    const totals = new Map()
    const addHour = (wd, hour, use) => {
      const key = wd * 24 + hour
      const sum = (totals.get(key) ?? 0) + valueOf(use)
      totals.set(key, sum)
      if (sum > top) { top = sum; busy = { wd, hour } }
    }
    if (range === 'all') {
      // 超过小时明细保留期的数据也参与统计。
      for (const use of data.life.byHour ?? []) addHour(use.wd, use.hour, use)
      if (!data.life.byHour && metric === 'tokens') busy = { wd: data.life.busyWd, hour: data.life.busyHour }
    } else {
      for (const day of days) {
        const wd = usageWeekdayOf(day)
        for (const [hour, use] of Object.entries(data.recentHours?.[day] ?? {})) {
          addHour(wd, Number(hour), use)
        }
      }
    }
    return {
      activeDays: days.length,
      streak: data.life.streak,
      longest: data.life.longest,
      median: days.length === 0 ? null : usageQuantile(values, 0.5),
      converted: metric === 'c' && days.some(day => data.year[day].money?.USD > 0),
      peakDay: days[peak] ?? null,
      peakValue: values[peak] ?? 0,
      busyWd: busy.wd,
      busyHour: busy.hour,
    }
  }

  /** 未存档的一天不能补出一组全零的柱子和基线。 */
  function usageHasHours(data, day) {
    if (day < (data.hoursSince ?? usageShiftDay(data.today, -365))) return false
    const use = data.year[day]
    return !(use?.tokens > 0 || use?.n > 0) || data.recentHours?.[day] != null || data.hourlyOverrides?.[day] != null
  }

  /** 夏令时切换日由宿主给出实际发生的整点。重复小时加上时区偏移，便于选中后区分。 */
  const USAGE_ZONE_FORMAT = new Intl.NumberFormat('en-US', { signDisplay: 'always', minimumIntegerDigits: 2 })
  function usageDistinguishHours(actual) {
    return actual.map((slot, i) => {
      if (!Number.isFinite(slot.start) || slot.hour !== actual[i - 1]?.hour && slot.hour !== actual[i + 1]?.hour) return slot
      const minutes = (usageNoon(slot.day) + (slot.hour - 12) * 36e5 - slot.start) / 6e4 + (slot.minute ?? 0)
      const offset = `${USAGE_ZONE_FORMAT.format(Math.trunc(minutes / 60))}:${String(Math.abs(minutes) % 60).padStart(2, '0')}`
      return { ...slot, offset }
    })
  }

  function usageDaySlots(data, day) {
    const actual = data.hourlyOverrides?.[day]
    if (actual) return usageDistinguishHours(actual)
    return Array.from({ length: 24 }, (_, hour) => ({
      day,
      hour,
      use: usageHourUse(data, day, hour),
      future: day === data.today && hour > data.nowH,
      now: day === data.today && hour === data.nowH,
    }))
  }

  /**
   * 柱状图的柱子。
   * @param {object} data 用量接口的回答。
   * @param {'today' | '24h' | '7d' | 'day'} kind 窗口。
   * @param {string} end 窗口结束那天。
   * @returns {Array<{day: string, hour: number, use: object, future: boolean, now: boolean}>} 一小时一根。
   */
  function usageBarSlots(data, kind, end) {
    if (kind === '24h') {
      const actual = end === data.today ? data.slots24 : data.history24?.[end]
      if (actual) return usageDistinguishHours(actual)
    }
    if (kind === '7d') {
      return Array.from({ length: 7 }, (_, i) => usageDaySlots(data, usageShiftDay(end, i - 6))).flat()
    }
    const slots = usageDaySlots(data, end)
    if (kind !== '24h') return slots
    const last = slots.findLastIndex(slot => !slot.future && slot.hour <= data.nowH)
    let elapsed = slots.slice(0, last + 1)
    for (let back = 1; elapsed.length < 24; back++) elapsed = usageDaySlots(data, usageShiftDay(end, -back)).concat(elapsed)
    return elapsed.slice(-24)
  }

  /**
   * 每个本地小时末与监控比较同一批日期。24 小时图从当日零点开始比较，避免把前一晚计入当日基线。
   * @param {object} data 用量接口的回答。
   * @param {'today' | '24h' | 'day'} kind 窗口。
   * @param {string} end 窗口结束那天。
   * @param {string} metric 指标（见 usageUseValue）。
   * @param {number} [rate] 汇率，金额折成人民币的指标要。
   * @returns {Array<{m: number|null, lo: number|null, hi: number|null, n: number}> | null} 截至当前时段可比天数不足时返回 null。
   */
  function usageBaseline(data, kind, end, metric, rate) {
    const target = usageBarSlots(data, kind, end)
    const { active } = usageBaselineWindow(end, data, day => data.year[day]?.n, data.life.first)
    const days = active.filter(day => data.recentHours?.[day] && usageHasHours(data, day))
    if (!usageBaselineReady(days, data)) return null
    const curves = days.map(day => usageDailyCurve(data.recentHours[day]))
    const points = target.map(({ day, hour }) => {
      const column = day !== end ? [] : curves.map(curve => curve[hour])
        .filter(use => usageHasMetric(use, metric))
        .map(use => usageMetricSample(usageUseValue(use, metric, rate), metric))
      if (!usageBaselineReady(column, data)) return { n: column.length, m: null, lo: null, hi: null }
      const quantile = p => usageMetricSample(usageQuantile(column, p), metric)
      return { n: column.length, m: quantile(.5), lo: quantile(.25), hi: quantile(.75) }
    })
    return points[target.findLastIndex(slot => !slot.future)]?.m == null ? null : points
  }

  /**
   * 高轴的最大值，取整到好读的数。
   * @param {number} value 实际的最大值。
   * @returns {number} 不小于它的整数倍。
   */
  function usageNiceMax(value) {
    if (!(value > 0)) return 1
    const unit = 10 ** Math.floor(Math.log10(value))
    // 次正规数下 10 的整数次幂可能下溢，至少给半高刻度保留一个非零单位。
    if (unit === 0) return 2 * Number.MIN_VALUE
    const step = [1, 1.5, 2, 3, 4, 5, 6, 8, 10].find(item => value <= item * unit * (1 + 1e-9)) ?? 10
    return step * unit
  }

  /**
   * 键盘在柱子之间移动。还没到的小时不能选。
   * @param {number} last 最后一根能选的柱子。
   * @param {number} index 现在在哪一根。
   * @param {string} key 按键。
   * @returns {number | null} 要去的柱子；不处理这个键或已经到头时是 null。
   */
  function usageBarMove(last, index, key) {
    if (key === 'Home') return 0
    if (key === 'End') return last
    if (key === 'ArrowLeft') return index > 0 ? index - 1 : null
    if (key === 'ArrowRight') return index < last ? index + 1 : null
    return null
  }

  /**
   * 柱状图要画的全部东西。7 天没有可靠的同期基线，只画柱子。
   * @param {object} data 用量接口的回答。
   * @param {'today' | '24h' | '7d' | 'day'} kind 窗口。
   * @param {string} end 窗口结束那天。
   * @param {string} metric 指标（见 usageUseValue）。
   * @param {number} [rate] 汇率，金额折成人民币的指标要。
   * @returns {object} 柱子、累计、基线、合计和高轴最大值。
   */
  function usageBarView(data, kind, end, metric, rate) {
    const slots = usageBarSlots(data, kind, end)
    const lines = kind !== '7d'
    const done = slots.filter(slot => !slot.future)
    const total = usageSumUse(done.map(slot => slot.use))
    const valueOf = use => usageUseValue(use, metric, rate)
    let run = 0
    const cum = slots.map((slot) => {
      if (slot.future) return null
      run += valueOf(slot.use)
      return run
    })
    const base = lines ? usageBaseline(data, kind, end, metric, rate) : null
    // 跨午夜时，柱子、选中小时的累计和占比仍覆盖整个窗口。与基线比较的曲线只取当日。
    const daily = kind === '24h' && base ? usageDailyCurve(data.recentHours?.[end]) : null
    const plotted = daily ? slots.map(slot => slot.day === end ? valueOf(daily[slot.hour]) : null) : cum
    const reading = daily ? daily[slots.at(-1).hour] : total
    const current = usageHasMetric(reading, metric) ? usageMetricSample(plotted[done.length - 1], metric) : null
    const peak = Math.max(
      0,
      ...done.map(slot => valueOf(slot.use)),
      ...(lines ? plotted.filter(value => value !== null) : []),
      ...(base === null ? [] : base.filter(point => point.m != null).map(point => point.hi)),
    )
    const hitAny = done.some(slot => usageHitRate(slot.use) !== null)
    return { kind, end, metric, rate, slots: usageHourReadings(slots, total.money, rate), lines, total, cum, plotted, current, base, hitAny, top: usageNiceMax(peak), empty: peak === 0, last: done.length - 1 }
  }

  /**
   * 柱状图的横轴：一天的窗口每 3 小时写一次，过零点和 7 天每天的开头写日期并画一条竖线。
   * @param {object} view `usageBarView` 的结果。
   * @returns {{seps: number[], labels: Array<{index: number, kind: 'date' | 'hour' | 'minor', day: string, hour: number}>}} 竖线和标签都按第几根柱子算位置；`minor` 窄的时候不显示。
   */
  function usageBarAxis(view) {
    const seps = []
    const labels = []
    view.slots.forEach(({ day, hour }, index) => {
      const previous = view.slots[index - 1]
      // 本地零点可能不存在，也可能出现两次。只给日期切换后的第一根柱子标日期。
      if (previous?.day === day && previous.hour === hour) return
      const startsDay = (view.kind === '7d' || view.kind === '24h')
        && (previous ? previous.day !== day : view.kind === '7d' || hour === 0)
      if (startsDay) {
        if (index > 0) seps.push(index)
        labels.push({ index, kind: 'date', day, hour })
      } else if (view.kind === '7d') {
        if (hour === 12) labels.push({ index, kind: 'minor', day, hour })
      } else if (hour % 3 === 0) {
        labels.push({ index, kind: 'hour', day, hour })
      }
    })
    return { seps, labels }
  }

  /**
   * 缓存命中的点和线，坐标系 0–100，点落在每小时柱子的正中，纵向 0–100 对应命中率 0–100%。每个有请求的小时一个点；只有相邻两个小时都有请求时才在两点之间连线，没有请求（或还没到）的小时什么都不画。
   * @returns {{dots: Array<{index: number, left: number, top: number}>, line: string | null} | null} 没有任何点时是 null。
   */
  function usageHitMarks(view) {
    const count = view.slots.length
    const dots = []
    const runs = []
    view.slots.forEach((slot, index) => {
      const rate = slot.future ? null : usageHitRate(slot.use)
      if (rate === null) return
      const dot = { index, left: (index + 0.5) / count * 100, top: 100 - rate * 100 }
      if (dots.at(-1)?.index === index - 1) runs.at(-1).push(dot)
      else runs.push([dot])
      dots.push(dot)
    })
    if (dots.length === 0) return null
    const linked = runs.filter(run => run.length > 1)
    const line = linked.length === 0 ? null : linked.map(run => run.map((dot, order) => `${order === 0 ? 'M' : 'L'}${dot.left.toFixed(3)} ${dot.top.toFixed(2)}`).join('')).join('')
    return { dots, line }
  }

  /**
   * 柱子的高度和线的路径，坐标系是 0–100。线的点落在这一小时结束的位置，所以从左下角的 0 出发。
   * @param {object} view `usageBarView` 的结果。
   * @returns {{heights: number[], hit: object|null, band: string|null, median: string|null, medianPoint: object|null, cum: string|null, dot: object|null}} 只有末小时有基线时用 medianPoint 表示该点及其分位区间。
   */
  function usageBarGeometry(view) {
    const count = view.slots.length
    const x = index => (index / count * 100).toFixed(3)
    const y = value => (100 - value / view.top * 100).toFixed(2)
    const heights = view.slots.map(slot => (slot.future ? 0 : usageUseValue(slot.use, view.metric, view.rate) / view.top * 100))
    const hit = usageHitMarks(view)
    if (!view.lines) return { heights, hit, band: null, median: null, medianPoint: null, cum: null, dot: null }
    // 缺样本的前缀不连到原点，分位带也从首个有效点开始闭合。
    const points = values => values.flatMap((value, index) => value == null ? [] : [`${x(index + 1)} ${y(value)}`])
    const line = values => (values[0] == null ? 'M' : 'M0 100L') + points(values).join('L')
    // 累计费用从首个有价小时起才有样本。只有末点时不补线，分位上下界重合时不画带。
    const valid = view.base?.filter(point => point.m != null) ?? []
    const base = valid.length > 1 ? view.base : null
    const spread = valid.some(point => y(point.hi) !== y(point.lo))
    const single = valid.length === 1 ? valid[0] : null
    return {
      heights,
      hit,
      band: base === null || !spread ? null : `${line(base.map(point => point.hi))}L${points(base.map(point => point.lo)).reverse().join('L')}${base[0].m != null ? 'L0 100' : ''}Z`,
      median: base === null ? null : line(base.map(point => point.m)),
      medianPoint: single && {
        top: y(single.m),
        interval: spread ? { top: y(single.hi), bottom: (single.lo / view.top * 100).toFixed(2) } : null,
      },
      cum: line(view.plotted),
      dot: { left: x(view.last + 1), top: y(view.plotted[view.last]) },
    }
  }

  function usagePeakSlot(slots, valueOf) {
    return slots.reduce((best, slot) => (best === null || valueOf(slot.use) > valueOf(best.use) ? slot : best), null)
  }

  /**
   * 带符号的百分比，比基线高带加号，低带减号。
   * @param {number | null | undefined} value 比例，0.12 是高 12%。
   * @returns {string} 比如 `+12%`；没有值时是破折号。
   */
  function usageSigned(value) {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—'
    return USAGE_SIGNED_FORMAT.format(value)
  }

  /**
   * 柱状图下面的数字，没有选中时。
   * @param {object} view `usageBarView` 的结果。
   * @returns {object} `lines` 为真时是累计和比中位数，否则是 7 天那一组。
   */
  function usageViewStats(view) {
    const valueOf = use => usageUseValue(use, view.metric, view.rate)
    const active = view.slots.filter(slot => !slot.future && valueOf(slot.use) > 0)
    const peak = usagePeakSlot(active, valueOf)
    const common = { tokens: view.total.tokens, cost: view.total.money, requests: view.total.n, activeHours: active.length, peak }
    if (!view.lines) {
      return {
        ...common,
        lines: false,
        activeDays: new Set(active.map(slot => slot.day)).size,
        medianHour: active.length === 0 ? null : usageQuantile(active.map(slot => valueOf(slot.use)), 0.5),
      }
    }
    const baseline = view.base?.[view.last]?.m
    const current = view.current
    return { ...common, lines: true, vsMedian: current != null && baseline > 0 ? current / baseline - 1 : null }
  }

  /**
   * 选中第二张图的一根柱子时的数字。
   * @param {object} view `usageBarView` 的结果。
   * @param {number} index 第几根。
   * @returns {object} 这一小时的用量、累计和占这一段的比例。
   */
  function usageHourStats(view, index) {
    const { use } = view.slots[index]
    const total = view.cum[view.last]
    return {
      tokens: use.tokens,
      cost: use.money,
      requests: use.n,
      cum: view.lines ? view.cum[index] : null,
      share: total > 0 && usageHasMetric(use, view.metric) ? usageUseValue(use, view.metric, view.rate) / total : null,
      hit: usageHitRate(use),
    }
  }

  /**
   * 选中一格或第一张图的一根柱子时的数字。
   * @param {object} data 用量接口的回答。
   * @param {{day: string, size: number, use: object}} pick 选中的是哪天、几小时、用量多少。
   * @param {string} range 第一张图的范围，用来算活跃日中位数。
   * @returns {object} `whole` 为真时选中的是一整天。
   */
  function usagePickStats(data, pick, range, metric = 'tokens', rate) {
    const common = { tokens: pick.use.tokens, cost: pick.use.money, requests: pick.use.n }
    const valueOf = use => usageUseValue(use, metric, rate)
    const day = usageDayUse(data, pick.day)
    const dayTotal = valueOf(day)
    const value = valueOf(pick.use)
    if (pick.size === 24) {
      const hours = usageDaySlots(data, pick.day).filter(slot => !slot.future && valueOf(slot.use) > 0)
      const active = usageRangeDays(data, range, metric, rate).map(d => valueOf(data.year[d]))
      const median = active.length === 0 ? null : usageQuantile(active, 0.5)
      return {
        ...common,
        whole: true,
        activeHours: usageHasHours(data, pick.day) ? hours.length : null,
        peak: usagePeakSlot(usageHourReadings(hours, day.money ?? {}, rate), valueOf),
        vsActiveMedian: value > 0 && median > 0 ? value / median - 1 : null,
      }
    }
    const base = usageBaseline(data, 'day', pick.day, metric, rate)
    const until = usageDaySlots(data, pick.day).findLastIndex(slot => !slot.future)
    const median = base?.[until]?.m
    return {
      ...common,
      whole: false,
      shareOfDay: dayTotal > 0 && usageHasMetric(pick.use, metric) ? value / dayTotal : null,
      dayTotal,
      dayTokens: day.tokens,
      hit: usageHitRate(pick.use),
      dayVsMedian: median > 0 && dayTotal > 0 ? usageMetricSample(dayTotal, metric) / median - 1 : null,
    }
  }

  // ---- src/client/usage-copy.js ----
  /** 用量主页的字典。宿主只给代码和数字，界面文字全在这里。 */

  const USAGE_ZH = {
    "usage.catalogLang": "zh",
    "usage.list.items": "、",
    "usage.list.parts": "，",
    "usage.details.abnormalBaseline": "异常 · 今日 {value} / 基线 {median}",
    "usage.details.ttftPercentile": "首 Token 延迟 {p}",
    "usage.details.durationPercentile": "时长 {p}",
    "usage.tabs": "用量",
    "usage.tabs.overview": "概览",
    "usage.tabs.sessions": "会话",
    "usage.tabs.models": "模型",
    "usage.tabs.tools": "工具",
    "usage.tabs.providers": "提供方",
    "usage.details.search": "搜索",
    "usage.details.summary": "近 {days} 天 · {n} 项",
    "usage.details.empty": "没有匹配的记录。清除搜索条件后重试。",
    "usage.details.name": "名称",
    "usage.details.tokens": "Token",
    "usage.details.requests": "模型请求",
    "usage.details.cost": "估算费用",
    "usage.details.hit": "缓存命中",
    "usage.details.ttft": "首 Token 延迟",
    "usage.details.z": "偏离基线（对比前 {days} 天）",
    "usage.details.noRecords": "近 {days} 天暂无记录。",
    "usage.details.previous": "上一页",
    "usage.details.next": "下一页",
    "usage.details.calls": "调用",
    "usage.details.errors": "失败",
    "usage.details.errorRate": "失败率",
    "usage.details.duration": "时长",
    "usage.details.retries": "重试",
    "usage.details.close": "关闭详情",
    "usage.details.distribution": "分布",
    "usage.details.context": "上下文",
    "usage.details.output": "输出",
    "usage.details.tps": "输出速度",
    "usage.details.result": "工具结果",
    "usage.details.samples": "样本量",
    "usage.details.noPrice": "未计价",
    "usage.details.partial": "{amount}（部分计价）",
    "usage.details.today": "今日 {value} Token · 基线中位数 {median} Token（{days} 天，累计到当前小时末）",
    'usage.heat.keyboard': '方向键移动；Home、End 跳到第一格、最后一格；Enter 或空格选中，再按一次或按 Esc 取消选中。',

    'usage.card.today': '今日用量',
    'usage.card.open': '打开用量主页',
    'usage.card.expand': '固定用量卡片',
    'usage.card.back': '返回会话',
    'usage.card.deviations': '{n} 项指标异常',
    'usage.verdict.insufficient': '暂无可比指标',
    'usage.quota.unavailable': '余额与额度读取失败',
    'usage.quota.previous': '余额与额度读取失败，上次查询于 {time}',
    'usage.quota.reading': '{name} · 显示 {time} 的数据',
    'usage.card.collapse': '收起用量卡片',
    'usage.card.requests': '模型请求',
    'usage.card.cost': '估算费用',
    'usage.card.official': 'DeepSeek 今日估算费用',
    'usage.card.peak': '高峰时段 · {time} 结束',
    'usage.card.offPeak': '空闲时段 · {time} 进入高峰',
    'usage.card.quota': '额度',
    'usage.card.badTip': '{names}\n偏离近 {days} 天基线',
    'usage.card.priceMissingTip': '未计价：{models}',
    'usage.card.window': '{window} {percent} · {time} 重置',
    'usage.card.windowNoReset': '{window} {percent}',
    'usage.card.windowFull': '{window} 已用尽 · {time} 重置',
    'usage.card.windowFullNoReset': '{window} 已用尽',
    'usage.card.problem': '{name}：{state}',
    'usage.card.stale': '{name}：{state} · 显示 {time} 的数据',
    'usage.title': '用量主页',
    'usage.paletteLabel': '用量主页',
    'usage.refresh': '刷新',
    'usage.scope': '统计范围',
    'usage.scope.all': '全部',
    'usage.scope.whale': '小鲸鱼',
    'usage.scope.other': '其他会话',
    'usage.verdict.bad': '{n} 项异常',
    'usage.verdict.ok': '{n} 项指标正常',
    'usage.loading': '正在加载…',
    'usage.error': '无法读取用量统计。',
    'usage.retry': '重试',
    'usage.empty.title': '暂无用量记录',
    'usage.hero.unit': 'Token',
    'usage.hero.singleUnit': 'Token',
    'usage.hero.total': '{day} 起累计 · 估算费用 {cost}',
    'usage.hero.range': '{title} · 估算费用 {cost}',
    // 按概览返回的汇率换算，无汇率时分币种展示。
    'usage.cur.USD': '美元',
    'usage.cur.CNY': '人民币',
    'usage.flow.read': '缓存读取',
    'usage.flow.cacheWrite': '缓存写入',
    'usage.flow.input': '未缓存输入',
    'usage.flow.output': '输出',
    'usage.stat.sessions': '会话',
    'usage.stat.turns': '轮次',
    'usage.stat.requests': '模型请求',
    'usage.stat.tools': '工具调用',
    'usage.stat.compactions': '压缩',
    'usage.stat.retries': '重试',
    'usage.quota.idle': '未使用',
    'usage.quota.failed': '读取失败：{state}',
    'usage.quota.failedStale': '读取失败：{state}，显示 {time} 的数据',
    'usage.hero.unpriced': '不含 {n} 个未计价模型',
    'usage.pcost.title': '按提供方的估算费用',
    'usage.pcost.range': '近 {days} 天',
    'usage.pcost.rate': '1 美元 ≈ {rate} 元 · {day} 中间价',
    'usage.pcost.volume': '{requests} 次模型请求 · {tokens} Token',
    'usage.ctxcache.title': '上下文与缓存',
    'usage.ctxcache.range': '近 {days} 天',
    'usage.ctxcache.summary': '{n} 次模型请求 · 缓存命中 {hit} · 缓存节省 {saved}',
    'usage.providers.range': '近 {days} 天',
    'usage.vital.unreadable': '无法读取的会话（所有范围）',
    'usage.vital.quotaFailed': '额度读取失败',
    'usage.balance.title': '余额与额度',
    'usage.balance.deepseek': 'DeepSeek 余额',
    'usage.balance.queried': '查询于 {time}',
    'usage.balance.since': '{day} 起余额减少',
    'usage.balance.local': '本机会话估算费用',
    'usage.balance.other': '其他地方',
    'usage.quota.5h': '5 小时',
    'usage.quota.week': '本周',
    'usage.quota.month': '本月',
    'usage.quota.state.auth-failed': '认证失败',
    'usage.quota.state.rate-limited': '请求过于频繁',
    'usage.quota.state.unreachable': '无法连接',
    'usage.quota.state.unexpected': '响应无法解析',
    'usage.models': '模型',
    'usage.models.unknown': '未知',
    'usage.workspaces': '工作区',
    'usage.others': '其余 {n} 个',
    'usage.tools': '工具',
    'usage.tools.calls': '调用',
    'usage.tools.errors': '失败',
    'usage.tools.tokens': 'Token',
    'usage.tools.note': '近 {days} 天',
    'usage.range.label': '范围',
    'usage.range.today': '今日',
    'usage.range.24h': '24 小时',
    'usage.range.7d': '7 天',
    'usage.range.30': '30 天',
    'usage.range.365': '1 年',
    'usage.range.all': '全部',
    'usage.chart.metric': '指标',
    'usage.chart.details': '详情',
    'usage.chart.title.today': '今日',
    'usage.chart.title.24h': '过去 24 小时',
    'usage.chart.title.7d': '过去 7 天',
    'usage.chart.title.30': '过去 30 天',
    'usage.chart.title.365': '过去一年',
    'usage.chart.title.all': '{day} 起',
    'usage.chart.totalTokens': '{value} Token',
    'usage.chart.totalRequests': '{value} 次模型请求',
    'usage.chart.aria': '{title} 的用量，共 {n} 个活跃日',
    'usage.chart.cell': '{label} · {tokens} Token · {cost} · {n} 次模型请求',
    'usage.chart.hour': '{hour} 时',
    'usage.chart.hours': '{from}–{to} 时',
    'usage.chart.cumulative': '累计',
    'usage.chart.today': '今日',
    'usage.chart.median': '中位数',
    'usage.chart.band': '{n} 个可比日 p25–p75',
    'usage.chart.perHour': '每小时',
    'usage.chart.hit': '缓存命中',
    'usage.chart.vsMedian': '比中位数',
    'usage.chart.activeHours': '活跃小时',
    'usage.chart.peakHour': '单小时最高',
    'usage.chart.medianHour': '每小时中位数',
    'usage.chart.shareOfDay': '占当天',
    'usage.chart.dayTotal': '当天累计',
    'usage.chart.dayVsMedian': '当天比中位数',
    'usage.chart.vsActiveMedian': '比活跃日中位数',
    'usage.chart.shareOfWindow': '占这一段',
    'usage.chart.noHours': '该日期仅保留当日合计',
    'usage.metric.tokens': 'Token',
    'usage.metric.cost': '估算费用',
    'usage.metric.costIn': '估算费用（{cur}）',
    'usage.metric.requests': '模型请求',
    'usage.heat.less': '少',
    'usage.heat.more': '多',
    'usage.heat.months': '1 月,2 月,3 月,4 月,5 月,6 月,7 月,8 月,9 月,10 月,11 月,12 月',
    'usage.life.active': '活跃天数',
    'usage.life.streak': '当前连续天数（全部历史）',
    'usage.life.longest': '历史最长连续',
    'usage.life.median': '活跃日中位数',
    'usage.life.peak': '单日最高',
    'usage.life.busy': '最活跃',
    'usage.life.days': '{n} 天',
    'usage.life.busyAt': '{weekday} {hour} 时',
    'usage.weekday.0': '周一',
    'usage.weekday.1': '周二',
    'usage.weekday.2': '周三',
    'usage.weekday.3': '周四',
    'usage.weekday.4': '周五',
    'usage.weekday.5': '周六',
    'usage.weekday.6': '周日',
    'usage.monitor.title': '监控',
    'usage.monitor.today': '今日',
    'usage.monitor.median': '中位数',
    'usage.monitor.z': 'z',
    'usage.monitor.series': '近 {days} 天',
    'usage.vital.token': 'Token',
    'usage.vital.c': '估算费用',
    'usage.vital.req': '模型请求',
    'usage.vital.hit': '缓存命中',
    'usage.vital.ttft': '首 Token 延迟',
    'usage.vital.tps': '输出速度',
    'usage.vital.ctx': '上下文',
    'usage.vital.retry': '重试',
    'usage.vital.note.retry': '{why}。今日共 {n} 轮未完成。',
    'usage.vital.note.ttft': 'n = {n}，p90 {p90} s。',
    'usage.vital.note.token': '{share} 来自标题为“{title}”的会话。',
    'usage.lever.wake': '缓存未命中的额外费用占近 {days} 天估算费用的 {share}（{cost}），最大来源：心跳唤醒（{top}）。',
    'usage.lever.reason': '缓存未命中增加的费用占近 {days} 天估算费用的 {share}（{cost}），最大来源：{reason}（{top}）。',
    'usage.lever.wakeIn': '缓存未命中增加的估算费用（{cur}）占近 {days} 天估算费用的 {share}（{cost}），最大来源：心跳唤醒（{top}）。',
    'usage.lever.reasonIn': '缓存未命中增加的估算费用（{cur}）占近 {days} 天估算费用的 {share}（{cost}），最大来源：{reason}（{top}）。',
    'usage.sessions.title': '用量最多的会话',
    'usage.sessions.note': '近 {days} 天共 {n} 个会话，Gini {gini}',
    'usage.sessions.deleted': '已删除',
    'usage.sessions.untitled': '未命名',
    'usage.sessions.requests': '{n} 次模型请求',
    'usage.sessions.turns': '{n} 轮',
    'usage.sessions.hit': '缓存命中 {value}',
    'usage.sessions.open': '打开会话“{name}”',
    'usage.providers.title': '提供方',
    'usage.providers.ok': '正常',
    'usage.providers.warn': '重试',
    'usage.providers.bad': '失败',
    'usage.providers.off': '无请求',
    'usage.providers.requests': '{n} 次模型请求',
    'usage.providers.okRate': '成功率',
    'usage.providers.ttft': '首 Token 延迟',
    'usage.providers.failedTurns': '失败轮次 {failed} / {total}',
    'usage.providers.upstream': 'RATE_LIMIT 均来自上游过载或不可用，并非额度用尽：',
    'usage.providers.aria': '{name} 近 {days} 天状态',
    'usage.providers.basis': '成功率为模型请求占请求与重试总数的比例',
    'usage.providers.period': '每格最多 {days} 天',
    'usage.range.empty': '所选时段暂无用量。',
    'usage.miss.title': '缓存未命中增加的估算费用',
    'usage.miss.gap-over-1h': '距上次请求超过 1 小时',
    'usage.miss.first-request': '会话第一次请求',
    'usage.miss.resume': '恢复后第一次请求',
    'usage.miss.system-changed': '系统提示词变更',
    'usage.miss.tools-changed': '工具或路由变更',
    'usage.miss.other': '其他',
    'usage.miss.count': '{n} 次',
    'usage.miss.wake': '心跳唤醒 {n} 次，缓存未命中 {miss} 次。平均每次 {avg}，缓存命中时 {warm}。',
    'usage.gaps.title': '按请求间隔的缓存命中',
    'usage.gaps.tag': '中位数',
    'usage.gaps.under': '< {value}',
    'usage.gaps.over': '≥ {value}',
    'usage.gaps.range': '{a}–{b} {unit}',
    'usage.gaps.minute': '分钟',
    'usage.gaps.hour': '小时',
    'usage.gaps.life': '缓存有效期约 {minutes} 分钟。',
    'usage.gaps.afterTools': '工具变更后的请求',
    'usage.comp.title': '上下文构成',
    'usage.comp.tag': '按每次请求累计',
    'usage.comp.tools': '工具定义',
    'usage.comp.res': '工具结果',
    'usage.comp.reas': '推理',
    'usage.comp.msg': '对话消息',
    'usage.comp.inject': '上下文注入',
    'usage.comp.sys': '系统提示词',
    'usage.comp.comp': '压缩摘要',
    'usage.apiCost.free': '{model} 免费期至 {until}，估算费用按正式版标价计算。',
    'usage.dist.title': '分布',
    'usage.dist.note': '近 {days} 天',
    'usage.dist.max': '最大',
    'usage.dist.before': '前 7 天',
    'usage.dist.recent': '近 7 天',
    'usage.dist.ctx': '上下文 Token',
    'usage.dist.out': '输出 Token',
    'usage.dist.ttft': '首 Token 延迟',
    'usage.dist.tps': '输出速度 tok/s',
    'usage.dist.cost': '每轮估算费用',
    'usage.dist.costIn': '每轮估算费用（{cur}）',
    'usage.dist.steps': '每轮步数',
    'usage.months.title': '每月用量',
    'usage.months.label': '{year} 年 {month} 月',
    'usage.months.summary': '{tokens} Token · 估算费用 {cost} · {requests} 次模型请求 · {sessions} 个会话 · {days} 个活跃日',
    'usage.months.requests': '{n} 次模型请求',
    'usage.months.peak': '单日最高 {day} · {tokens} Token',
    'usage.months.newModel': '首次使用 {name} · {day}',
    'usage.months.compactions': '压缩 {n} 次',
    'usage.months.retries': '重试 {n} 次',
  }

  const USAGE_EN = {
    "usage.catalogLang": "en",
    "usage.list.items": ", ",
    "usage.list.parts": ", ",
    "usage.details.abnormalBaseline": "Anomaly · Today {value} / baseline {median}",
    "usage.details.ttftPercentile": "First Token latency {p}",
    "usage.details.durationPercentile": "Duration {p}",
    "usage.tabs": "Usage views",
    "usage.tabs.overview": "Overview",
    "usage.tabs.sessions": "Sessions",
    "usage.tabs.models": "Models",
    "usage.tabs.tools": "Tools",
    "usage.tabs.providers": "Providers",
    "usage.details.search": "Search names",
    "usage.details.summary": "Last {days} days · {n} items",
    "usage.details.empty": "No matching records. Clear the search and try again.",
    "usage.details.name": "Name",
    "usage.details.tokens": "Tokens",
    "usage.details.requests": "Requests",
    "usage.details.cost": "Estimated cost",
    "usage.details.hit": "Cache hit",
    "usage.details.ttft": "Time to first Token",
    "usage.details.z": "Deviation from prior {days}-day baseline",
    "usage.details.noRecords": "No records in the last {days} days.",
    "usage.details.previous": "Previous page",
    "usage.details.next": "Next page",
    "usage.details.calls": "Calls",
    "usage.details.errors": "Failures",
    "usage.details.errorRate": "Failure rate",
    "usage.details.duration": "Duration",
    "usage.details.retries": "Retries",
    "usage.details.close": "Close details",
    "usage.details.distribution": "Distribution",
    "usage.details.context": "Context",
    "usage.details.output": "Output",
    "usage.details.tps": "Output speed",
    "usage.details.result": "Tool results",
    "usage.details.samples": "Samples",
    "usage.details.noPrice": "Unpriced",
    "usage.details.partial": "{amount} (partially priced)",
    "usage.details.today": "Today {value} tokens · Median through the end of the same hour {median} tokens · {days} baseline days",
    'usage.heat.keyboard': 'Use arrow keys to move, Home and End for the first and last cell, Enter or Space to select, and Enter or Esc again to clear.',

    'usage.card.today': 'Today',
    'usage.card.open': 'Open usage',
    'usage.card.expand': 'Pin the usage card',
    'usage.card.back': 'Return to session',
    'usage.card.deviations': '{n} metric deviations',
    'usage.verdict.insufficient': 'No comparable metrics',
    'usage.quota.unavailable': 'Balance and quota unavailable',
    'usage.quota.previous': 'Balance and quota unavailable. Last query at {time}.',
    'usage.quota.reading': '{name} · showing data from {time}',
    'usage.card.collapse': 'Collapse the usage card',
    'usage.card.requests': 'Model requests',
    'usage.card.cost': 'Estimated cost',
    'usage.card.official': 'DeepSeek estimated cost today',
    'usage.card.peak': 'Peak hours · ends {time}',
    'usage.card.offPeak': 'Off-peak · peak at {time}',
    'usage.card.quota': 'Quota',
    'usage.card.badTip': '{names}\nDeviate from the {days}-day baseline',
    'usage.card.priceMissingTip': 'Unpriced: {models}',
    'usage.card.window': '{window} {percent} · resets {time}',
    'usage.card.windowNoReset': '{window} {percent}',
    'usage.card.windowFull': '{window} exhausted · resets {time}',
    'usage.card.windowFullNoReset': '{window} exhausted',
    'usage.card.problem': '{name}: {state}',
    'usage.card.stale': '{name}: {state} · showing data from {time}',
    'usage.title': 'Usage',
    'usage.paletteLabel': 'Usage overview',
    'usage.refresh': 'Refresh',
    'usage.scope': 'Scope',
    'usage.scope.all': 'All',
    'usage.scope.whale': 'Whale',
    'usage.scope.other': 'Other sessions',
    'usage.verdict.bad': '{n} anomalies',
    'usage.verdict.ok': '{n} metrics in normal range',
    'usage.loading': 'Loading…',
    'usage.error': 'Unable to read usage statistics.',
    'usage.retry': 'Retry',
    'usage.empty.title': 'No usage yet',
    'usage.hero.unit': 'tokens',
    'usage.hero.singleUnit': 'token',
    'usage.hero.total': 'Since {day} · estimated cost {cost}',
    'usage.hero.range': '{title} · estimated cost {cost}',
    'usage.cur.USD': 'USD',
    'usage.cur.CNY': 'CNY',
    'usage.flow.read': 'Cache read',
    'usage.flow.cacheWrite': 'Cache write',
    'usage.flow.input': 'Uncached input',
    'usage.flow.output': 'Output',
    'usage.stat.sessions': 'Sessions',
    'usage.stat.turns': 'Turns',
    'usage.stat.requests': 'Requests',
    'usage.stat.tools': 'Tool calls',
    'usage.stat.compactions': 'Compactions',
    'usage.stat.retries': 'Retries',
    'usage.quota.idle': 'Unused',
    'usage.quota.failed': 'Read failed: {state}',
    'usage.quota.failedStale': 'Read failed · {state}. Showing data from {time}',
    'usage.hero.unpriced': '{n} unpriced models not included',
    'usage.pcost.title': 'Cost by provider',
    'usage.pcost.range': 'Last {days} days',
    'usage.pcost.rate': '1 USD ≈ {rate} CNY · {day} mid-rate',
    'usage.pcost.volume': '{requests} requests · {tokens} tokens',
    'usage.ctxcache.title': 'Context and cache',
    'usage.ctxcache.range': 'Last {days} days',
    'usage.ctxcache.summary': '{n} requests · cache hit {hit} · saved by cache {saved}',
    'usage.providers.range': 'Last {days} days',
    'usage.vital.unreadable': 'Sessions that could not be read (all scopes)',
    'usage.vital.quotaFailed': 'Quota read failures',
    'usage.balance.title': 'Balance and quota',
    'usage.balance.deepseek': 'DeepSeek balance',
    'usage.balance.queried': 'Checked at {time}',
    'usage.balance.since': 'Balance decrease since {day}',
    'usage.balance.local': 'Local sessions, estimated',
    'usage.balance.other': 'Elsewhere',
    'usage.quota.5h': '5 hours',
    'usage.quota.week': 'Week',
    'usage.quota.month': 'Month',
    'usage.quota.state.auth-failed': 'authentication failed',
    'usage.quota.state.rate-limited': 'too many requests',
    'usage.quota.state.unreachable': 'unreachable',
    'usage.quota.state.unexpected': 'unexpected response',
    'usage.models': 'Models',
    'usage.models.unknown': 'Unknown',
    'usage.workspaces': 'Workspaces',
    'usage.others': '{n} more',
    'usage.tools': 'Tools',
    'usage.tools.calls': 'Calls',
    'usage.tools.errors': 'Failed',
    'usage.tools.tokens': 'Tokens',
    'usage.tools.note': 'Last {days} days',
    'usage.range.label': 'Range',
    'usage.range.today': 'Today',
    'usage.range.24h': '24 hours',
    'usage.range.7d': '7 days',
    'usage.range.30': '30 days',
    'usage.range.365': '1 year',
    'usage.range.all': 'All',
    'usage.chart.metric': 'Metric',
    'usage.chart.details': 'Details',
    'usage.chart.title.today': 'Today',
    'usage.chart.title.24h': 'Past 24 hours',
    'usage.chart.title.7d': 'Past 7 days',
    'usage.chart.title.30': 'Past 30 days',
    'usage.chart.title.365': 'Past year',
    'usage.chart.title.all': 'Since {day}',
    'usage.chart.totalTokens': '{value} tokens',
    'usage.chart.totalRequests': '{value} requests',
    'usage.chart.aria': 'Usage, {title}: {n} active days',
    'usage.chart.cell': '{label} · {tokens} tokens · {cost} · {n} requests',
    'usage.chart.hour': '{hour}:00',
    'usage.chart.hours': '{from}:00–{to}:00',
    'usage.chart.cumulative': 'Total',
    'usage.chart.today': 'Today',
    'usage.chart.median': 'Median',
    'usage.chart.band': '{n} comparable days p25–p75',
    'usage.chart.perHour': 'Per hour',
    'usage.chart.hit': 'Cache hit',
    'usage.chart.vsMedian': 'vs. median',
    'usage.chart.activeHours': 'Active hours',
    'usage.chart.peakHour': 'Busiest hour',
    'usage.chart.medianHour': 'Median per hour',
    'usage.chart.shareOfDay': 'Share of day',
    'usage.chart.dayTotal': 'Day total',
    'usage.chart.dayVsMedian': 'Day vs. median',
    'usage.chart.vsActiveMedian': 'vs. active-day median',
    'usage.chart.shareOfWindow': 'Share of window',
    'usage.chart.noHours': 'Only the daily total is available for this date.',
    'usage.metric.tokens': 'Tokens',
    'usage.metric.cost': 'Estimated cost',
    'usage.metric.costIn': 'Est. cost ({cur})',
    'usage.metric.requests': 'Requests',
    'usage.heat.less': 'Less usage',
    'usage.heat.more': 'More usage',
    'usage.heat.months': 'Jan,Feb,Mar,Apr,May,Jun,Jul,Aug,Sep,Oct,Nov,Dec',
    'usage.life.active': 'Active days',
    'usage.life.streak': 'Current streak (all time)',
    'usage.life.longest': 'Longest streak (all time)',
    'usage.life.median': 'Active-day median',
    'usage.life.peak': 'Busiest day',
    'usage.life.busy': 'Busiest time',
    'usage.life.days': '{n} days',
    'usage.life.busyAt': '{weekday} {hour}:00',
    'usage.weekday.0': 'Mon',
    'usage.weekday.1': 'Tue',
    'usage.weekday.2': 'Wed',
    'usage.weekday.3': 'Thu',
    'usage.weekday.4': 'Fri',
    'usage.weekday.5': 'Sat',
    'usage.weekday.6': 'Sun',
    'usage.monitor.title': 'Monitor',
    'usage.monitor.today': 'Today',
    'usage.monitor.median': 'Median',
    'usage.monitor.z': 'z',
    'usage.monitor.series': 'Last {days} days',
    'usage.vital.token': 'Tokens',
    'usage.vital.c': 'Estimated cost',
    'usage.vital.req': 'Requests',
    'usage.vital.hit': 'Cache hit',
    'usage.vital.ttft': 'Time to first token',
    'usage.vital.tps': 'Output speed',
    'usage.vital.ctx': 'Context',
    'usage.vital.retry': 'Retries',
    'usage.vital.note.retry': '{why}. Unfinished turns today · {n}.',
    'usage.vital.note.ttft': 'n = {n}, p90 {p90} s.',
    'usage.vital.note.token': '{share} from the session titled "{title}".',
    'usage.lever.wake': 'Extra cost from cache misses is {share} of the {days}-day estimated cost ({cost}). The largest source is heartbeat wake-ups ({top}).',
    'usage.lever.reason': 'Extra cost from cache misses is {share} of the {days}-day estimated cost ({cost}). The largest source is {reason} ({top}).',
    'usage.lever.wakeIn': 'For {cur}, extra cost from cache misses is {share} of the {days}-day estimated cost ({cost}). The largest source is heartbeat wake-ups ({top}).',
    'usage.lever.reasonIn': 'For {cur}, extra cost from cache misses is {share} of the {days}-day estimated cost ({cost}). The largest source is {reason} ({top}).',
    'usage.sessions.title': 'Top sessions',
    'usage.sessions.note': '{n} sessions in the last {days} days, Gini {gini}',
    'usage.sessions.deleted': 'Deleted',
    'usage.sessions.untitled': 'Untitled',
    'usage.sessions.requests': '{n} requests',
    'usage.sessions.turns': '{n} turns',
    'usage.sessions.hit': 'Cache hit {value}',
    'usage.sessions.open': 'Open session "{name}"',
    'usage.providers.title': 'Providers',
    'usage.providers.ok': 'Normal',
    'usage.providers.warn': 'Retried',
    'usage.providers.bad': 'Failed',
    'usage.providers.off': 'No requests',
    'usage.providers.requests': '{n} requests',
    'usage.providers.okRate': 'success',
    'usage.providers.ttft': 'Time to first token',
    'usage.providers.failedTurns': 'Failed turns {failed} / {total}',
    'usage.providers.upstream': 'All RATE_LIMIT errors came from upstream overload or unavailability, not from quota:',
    'usage.providers.aria': 'Status of {name} over the last {days} days',
    'usage.providers.basis': 'Success rate counts requests as a share of requests and retries',
    'usage.providers.period': 'Up to {days} days per interval',
    'usage.range.empty': 'No usage in this period.',
    'usage.miss.title': 'Estimated cost added by cache misses',
    'usage.miss.gap-over-1h': 'More than 1 hour since last request',
    'usage.miss.first-request': 'First request of a session',
    'usage.miss.resume': 'First request after resuming',
    'usage.miss.system-changed': 'System prompt changed',
    'usage.miss.tools-changed': 'Tools or route changed',
    'usage.miss.other': 'Other',
    'usage.miss.count': '{n} times',
    'usage.miss.wake': '{n} heartbeat wake-ups, {miss} missed the cache. Average {avg} each, {warm} with a cache hit.',
    'usage.gaps.title': 'Cache hit by request gap',
    'usage.gaps.tag': 'median',
    'usage.gaps.under': '< {value}',
    'usage.gaps.over': '≥ {value}',
    'usage.gaps.range': '{a}–{b} {unit}',
    'usage.gaps.minute': 'min',
    'usage.gaps.hour': 'h',
    'usage.gaps.life': 'The cache lasts about {minutes} minutes.',
    'usage.gaps.afterTools': 'Model requests after tools changed',
    'usage.comp.title': 'Context composition',
    'usage.comp.tag': 'summed per request',
    'usage.comp.tools': 'Tool definitions',
    'usage.comp.res': 'Tool results',
    'usage.comp.reas': 'Reasoning',
    'usage.comp.msg': 'Messages',
    'usage.comp.inject': 'Context injection',
    'usage.comp.sys': 'System prompt',
    'usage.comp.comp': 'Compaction summary',
    'usage.apiCost.free': '{model} is free until {until} and priced at the regular rate.',
    'usage.dist.title': 'Distribution',
    'usage.dist.note': 'Last {days} days',
    'usage.dist.max': 'Max',
    'usage.dist.before': 'Previous 7 days',
    'usage.dist.recent': 'Latest 7 days',
    'usage.dist.ctx': 'Context tokens',
    'usage.dist.out': 'Output tokens',
    'usage.dist.ttft': 'Time to first token',
    'usage.dist.tps': 'Output speed tok/s',
    'usage.dist.cost': 'Estimated cost per turn',
    'usage.dist.costIn': 'Estimated cost per turn ({cur})',
    'usage.dist.steps': 'Steps per turn',
    'usage.months.title': 'Monthly usage',
    'usage.months.label': '{year}-{month}',
    'usage.months.summary': '{tokens} tokens · estimated cost {cost} · {requests} requests · {sessions} sessions · {days} active days',
    'usage.months.requests': '{n} requests',
    'usage.months.peak': 'Busiest day {day} · {tokens} tokens',
    'usage.months.newModel': 'First used {name} · {day}',
    'usage.months.compactions': '{n} compactions',
    'usage.months.retries': '{n} retries',
  }

  // ---- src/client/usage-style.js ----
  /**
   * 用量主页的样式。字号只用 28、14、13、12。颜色全走 DSH 的主题变量，明暗主题都对；
   * 蓝色表示多少，黄色和橙色表示反常，构成条只有第一段上色（规则见 DESIGN.md）。
   * 页面宽度跟内容区走，所以断点用容器查询，不看窗口宽度。
   */
  const USAGE_CSS = `
  .dwb-us-page{
    --dwb-us-t1:var(--dsw-alias-label-primary);--dwb-us-t2:var(--dsw-alias-label-secondary);--dwb-us-t3:var(--dsw-alias-label-tertiary);--dwb-us-cap:var(--dsw-alias-label-caption);
    --dwb-us-b1:var(--dsw-alias-border-l1);--dwb-us-b2:var(--dsw-alias-border-l2);
    --dwb-us-accent:var(--dsw-alias-chart-messages);--dwb-us-warn:var(--dsw-alias-state-warn-primary);--dwb-us-serious:var(--dsw-alias-state-error-primary);
    --dwb-us-g1:color-mix(in srgb,var(--dsw-alias-label-primary) 42%,transparent);--dwb-us-g2:color-mix(in srgb,var(--dsw-alias-label-primary) 30%,transparent);--dwb-us-g3:color-mix(in srgb,var(--dsw-alias-label-primary) 22%,transparent);--dwb-us-g4:color-mix(in srgb,var(--dsw-alias-label-primary) 16%,transparent);--dwb-us-g5:color-mix(in srgb,var(--dsw-alias-label-primary) 12%,transparent);--dwb-us-g6:color-mix(in srgb,var(--dsw-alias-label-primary) 9%,transparent);
    --dwb-us-bar:var(--dsw-alias-label-tertiary);--dwb-us-last:var(--dsw-alias-label-secondary);--dwb-us-empty:var(--dsw-alias-bg-layer-2);
    --dwb-us-h0:color-mix(in srgb,var(--dwb-us-accent) 28%,transparent);--dwb-us-h1:color-mix(in srgb,var(--dwb-us-accent) 46%,transparent);--dwb-us-h2:color-mix(in srgb,var(--dwb-us-accent) 64%,transparent);--dwb-us-h3:color-mix(in srgb,var(--dwb-us-accent) 82%,transparent);--dwb-us-h4:var(--dwb-us-accent);
    --dwb-us-mono:ui-monospace,"SF Mono",Menlo,monospace;
    height:100%;min-height:0;overflow:auto;scrollbar-gutter:stable;box-sizing:border-box;container:dwb-usage/inline-size;font-size:13px;line-height:20px;color:var(--dwb-us-t2);font-variant-numeric:tabular-nums;
  }
  .dwb-us-page *{box-sizing:border-box;min-width:0}
  .dwb-us-glance{--dwb-us-t1:var(--dsw-alias-label-primary);--dwb-us-t2:var(--dsw-alias-label-secondary);--dwb-us-t3:var(--dsw-alias-label-tertiary);--dwb-us-warn:var(--dsw-alias-state-warn-primary);--dwb-us-serious:var(--dsw-alias-state-error-primary);position:relative;flex:1 1 100%;min-width:0;font-size:14px;line-height:22px;color:var(--dwb-us-t1);font-variant-numeric:tabular-nums}
  .dwb-us-glance-main{all:unset;box-sizing:border-box;display:block;width:100%;min-height:36px;padding:7px 42px 7px calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset));border-inline:var(--dsh-sidebar-paint-inset) solid transparent;background-clip:padding-box;border-radius:var(--dsw-radius-md);cursor:pointer}
  .dwb-us-glance-main[aria-current=page]{background-color:var(--dsw-alias-interactive-bg-hover)}
  .dwb-us-glance-main:focus-visible,.dwb-us-glance-toggle:focus-visible,.dwb-us-glance-rail:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
  .dwb-us-glance-head{display:flex;align-items:center;gap:var(--dsh-sidebar-label-gap);min-width:0}
  .dwb-us-glance-head svg{width:16px;height:16px;flex:0 0 auto}
  .dwb-us-glance-head span{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .dwb-us-glance-head b{font-weight:500;white-space:nowrap}
  .dwb-us-glance-head .dwb-us-dot{margin-right:0}
  .dwb-us-glance-toggle{all:unset;position:absolute;top:4px;right:calc(var(--dsh-sidebar-paint-inset) + 4px);display:grid;place-items:center;width:28px;height:28px;border-radius:var(--dsw-radius-sm);color:var(--dwb-us-t2);cursor:pointer}
  .dwb-us-glance-toggle svg{width:16px;height:16px}
  .dwb-us-glance-toggle:hover{background-color:var(--dsw-alias-interactive-bg-hover)}
  .dwb-us-glance-body{display:grid;gap:1px;margin-top:6px;padding-left:22px;font-size:12px;line-height:18px;color:var(--dwb-us-t3)}
  .dwb-us-glance-body[data-reveal]{animation:dwb-us-glance-reveal 0s linear .12s backwards}
  @keyframes dwb-us-glance-reveal{from{height:0;margin-top:0;overflow:hidden;visibility:hidden}}
  .dwb-us-glance-row{display:flex;justify-content:space-between;gap:8px}
  .dwb-us-glance-row>span{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .dwb-us-glance-row b{flex:0 0 auto;font-weight:400;color:var(--dwb-us-t2);white-space:nowrap}
  .dwb-us-glance-row[data-tone=warn]{color:var(--dwb-us-t1)}
  .dwb-us-glance-row[data-tone=legend] b{color:var(--dwb-us-t3)}
  .dwb-us-glance-row b span[data-tone=warn]{color:var(--dwb-us-warn)}
  .dwb-us-glance-row b span[data-tone=serious]{color:var(--dwb-us-serious)}
  .dwb-us-glance-row[data-gap]{margin-top:5px}
  .dwb-us-glance-rail{all:unset;display:flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-primary);cursor:pointer}
  .dwb-us-glance-rail svg{width:18px;height:18px}
  .dwb-us-glance-rail[aria-current=page]{background-color:var(--dsw-alias-interactive-bg-hover)}
  @media (hover:hover){.dwb-us-glance-main:hover,.dwb-us-glance-rail:hover{background-color:var(--dsw-alias-interactive-bg-hover)}}
  .dwb-us-page p{margin:0}
  .dwb-us-pg{max-width:1280px;margin:0 auto;padding:14px 20px calc(26px + var(--dsh-frame-leading-clearance,0px));display:grid;gap:14px}
  .dwb-us-top{display:flex;align-items:center;gap:8px 10px;flex-wrap:wrap}
  .dwb-us-top h4{margin:0 6px 0 0;font-size:14px;font-weight:600;color:var(--dwb-us-t1)}
  .dwb-us-grow{flex:1 1 0}
  .dwb-us-verdict{all:unset;cursor:pointer;font-size:12px;line-height:18px;color:var(--dwb-us-t3);white-space:nowrap}
  .dwb-us-verdict b{font-weight:500;color:var(--dwb-us-t1)}
  .dwb-us-verdict:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px;border-radius:var(--dsw-radius-xs)}
  .dwb-us-refresh{all:unset;display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 6px;border-radius:var(--dsw-radius-sm);font-size:12px;color:var(--dwb-us-t3);cursor:pointer}
  .dwb-us-refresh svg{width:14px;height:14px;flex:0 0 auto}
  .dwb-us-refresh:hover{background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-us-refresh:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
  .dwb-us-refresh[disabled]{opacity:.6;cursor:default}
  .dwb-us-seg{width:fit-content;flex:0 0 auto}
  .dwb-us-seg[role=tablist]{display:inline-grid}
  .dwb-us-seg-none>[aria-hidden]{visibility:hidden}
  .dwb-us-page .dwb-us-seg[role=tablist] [role=tab]{height:22px;padding:0 8px;font-size:12px;line-height:18px;white-space:nowrap}
  .dwb-us-state{display:grid;gap:8px;justify-items:center;padding:64px 16px;text-align:center;color:var(--dwb-us-t3)}
  .dwb-us-state b{font-size:14px;font-weight:500;color:var(--dwb-us-t1)}
  .dwb-us-cols{display:grid;grid-template-columns:228px minmax(0,1fr);gap:24px;align-items:start}
  .dwb-us-main{display:grid;gap:24px}
  .dwb-us-sec{display:grid;gap:8px}
  .dwb-us-rangebar{display:flex;align-items:center;gap:8px;margin-top:2px;overflow-x:auto;max-width:100%}
  .dwb-us-problem{flex-wrap:wrap}
  .dwb-us-reading{overflow-wrap:anywhere}
  .dwb-us-problem .dwb-us-tr{color:var(--dwb-us-t1)}
  .dwb-us-kv.dwb-us-problem b{overflow-wrap:anywhere;flex:1 0 100%;padding-left:14px;white-space:normal;color:var(--dwb-us-t3)}
  .dwb-us-pc{display:grid;grid-template-columns:minmax(0,1fr);gap:1px;padding:3px 0}
  .dwb-us-exclusion{display:block;max-width:100%;overflow-wrap:anywhere}
  .dwb-us-item{display:inline-block;max-width:100%;vertical-align:bottom;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .dwb-us-pc-h .dwb-us-tr{color:var(--dwb-us-t1);font-weight:500}
  .dwb-us-pc-h b{color:var(--dwb-us-t1)}
  .dwb-us-pc-m{padding-left:10px;min-height:18px}
  .dwb-us-pc-v{min-height:0;line-height:16px;padding-bottom:2px}
  .dwb-us-side section .dwb-us-pan{margin-top:6px}
  .dwb-us-sh{display:flex;align-items:baseline;gap:4px 10px;flex-wrap:wrap}
  .dwb-us-sh h5{margin:0;font-size:14px;font-weight:500;color:var(--dwb-us-t1)}
  .dwb-us-sh h5 span{font-weight:400;color:var(--dwb-us-cap)}
  .dwb-us-sh>:last-child:not(h5):not(.dwb-us-cap){margin-left:auto;align-self:center}
  .dwb-us-sh.dwb-us-sh-inline{align-items:center}
  .dwb-us-sh.dwb-us-sh-inline>:last-child:not(h5){margin-left:0}
  .dwb-us-cap{font-size:12px;line-height:18px;color:var(--dwb-us-cap)}
  .dwb-us-tr{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .dwb-us-n{text-align:right;white-space:nowrap}
  .dwb-us-mono,.dwb-us-page code{font-family:var(--dwb-us-mono);font-size:12px}
  .dwb-us-sw{display:inline-block;flex:0 0 auto;width:8px;height:8px;border-radius:50%;margin-right:5px}
  .dwb-us-stack{display:flex;gap:1.5px;height:6px;border-radius:var(--dsw-radius-xs);overflow:hidden}
  .dwb-us-stack i{display:block}
  .dwb-us-stack-empty{background:var(--dsw-alias-bg-layer-2)}
  .dwb-us-dot{display:inline-block;flex:0 0 auto;width:7px;height:7px;border-radius:50%;margin-right:6px;vertical-align:1px}

  .dwb-us-side{display:grid;gap:10px}
  .dwb-us-head{display:grid;gap:10px}
  .dwb-us-hero{font-size:28px;line-height:34px;font-weight:600;color:var(--dwb-us-t1);letter-spacing:-.01em}
  .dwb-us-hero span{font-size:13px;font-weight:400;color:var(--dwb-us-t3);letter-spacing:0}
  .dwb-us-legend{display:flex;flex-wrap:wrap;gap:0 10px;font-size:12px;line-height:18px;color:var(--dwb-us-t3);margin-top:-4px}
  .dwb-us-grid3{display:grid;grid-template-columns:minmax(0,1fr) minmax(max-content,1fr) minmax(0,1fr);gap:6px 8px;padding-block:2px}
  .dwb-us-grid3 b{display:block;font-weight:500;color:var(--dwb-us-t1);font-size:13px;line-height:18px}
  .dwb-us-grid3 span{display:block;font-size:12px;line-height:16px;color:var(--dwb-us-cap)}
  .dwb-us-side section{display:grid;grid-template-columns:minmax(0,1fr);gap:2px;border-top:.5px solid var(--dwb-us-b1);padding-top:9px}
  .dwb-us-side h5{margin:0 0 3px;font-size:13px;font-weight:500;color:var(--dwb-us-t1)}
  .dwb-us-side h5 span{font-weight:400;color:var(--dwb-us-cap)}
  .dwb-us-side section .dwb-us-stack{margin-bottom:3px}
  .dwb-us-kv{display:flex;align-items:center;min-height:20px;font-size:12px;color:var(--dwb-us-t3);gap:6px}
  .dwb-us-kv>span:first-child,.dwb-us-kv .dwb-us-tr{flex:1 1 0}
  .dwb-us-kv b{flex:0 0 auto;font-weight:400;color:var(--dwb-us-t2);white-space:nowrap}
  /* 双币小计还可能带有部分计价说明，保留提供方名称和金额的共同右边线。 */
  .dwb-us-kv.dwb-us-pc-h b{max-width:calc(100% - 76px);white-space:normal;text-wrap:balance;text-align:end;word-break:keep-all}
  .dwb-us-qh{overflow-wrap:anywhere;font-size:12px;color:var(--dwb-us-t3);margin-top:4px}
  .dwb-us-q{display:grid;grid-template-columns:38px minmax(0,1fr) 30px 72px;gap:6px;align-items:center;font-size:12px;line-height:18px;color:var(--dwb-us-cap)}
  .dwb-us-qb{display:block;height:4px;border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-bg-layer-2);overflow:hidden}
  .dwb-us-qb i{display:block;height:100%}
  .dwb-us-qv{text-align:right;color:var(--dwb-us-t2)}
  .dwb-us-qv.hi{color:var(--dwb-us-t1);font-weight:500}
  .dwb-us-side section.dwb-us-tools{grid-template-columns:minmax(0,1fr) repeat(3,max-content);column-gap:6px}
  .dwb-us-tools h5{grid-column:1/-1}
  .dwb-us-tg{display:grid;grid-column:1/-1;grid-template-columns:subgrid;column-gap:6px;font-size:12px;line-height:19px;color:var(--dwb-us-t3);text-align:right}
  .dwb-us-tg>:first-child{text-align:left}
  .dwb-us-tg b{font-weight:400;color:var(--dwb-us-t2)}
  .dwb-us-tg.th{color:var(--dwb-us-cap)}

  .dwb-us-chart{container:dwb-us-chart/inline-size}
  .dwb-us-chartbody{display:grid;gap:8px}
  .dwb-us-ctl{display:flex;align-items:center;gap:6px 10px;flex-wrap:wrap}
  .dwb-us-page .dwb-us-chart-toggle{height:26px;flex:0 0 auto}
  .dwb-us-page .dwb-us-chart-toggle[aria-pressed=true]{background:var(--dsw-alias-button-ghost-active-fill);box-shadow:inset 0 0 0 1px var(--dsw-alias-button-ghost-active-border)}
  .dwb-us-hscroll{overflow-x:auto;padding-bottom:6px;container-type:inline-size;scrollbar-width:thin;scroll-padding-left:40px}
  .dwb-us-hscroll.days{scrollbar-width:none}
  .dwb-us-hgrid{display:inline-grid;gap:2px;align-items:stretch;vertical-align:top}
  .dwb-us-axbg{position:sticky;left:0;z-index:1;background:var(--dsw-alias-bg-base)}
  .dwb-us-rule{width:1px;justify-self:center;background:var(--dwb-us-b2)}
  .dwb-us-yl{position:sticky;left:0;z-index:2;align-self:start;font-size:12px;line-height:14px;color:var(--dwb-us-cap);white-space:nowrap}
  .dwb-us-month{align-self:center}
  .dwb-us-month b{display:inline-block;position:sticky;left:40px;font-weight:400;font-size:12px;line-height:16px;color:var(--dwb-us-t2);white-space:nowrap}
  .dwb-us-month.end{display:flex;justify-content:flex-end}
  .dwb-us-month.end b{position:static;flex:none}
  .dwb-us-dn{justify-self:center;width:max-content;font-size:12px;line-height:16px;color:var(--dwb-us-cap);white-space:nowrap}
  .dwb-us-dn.today{color:var(--dwb-us-t1)}
  .dwb-us-cell{all:unset;display:block;box-sizing:border-box;border-radius:var(--dsw-radius-xs);background:var(--dwb-us-empty);cursor:pointer}
  .dwb-us-cell.dwb-us-l0{background:var(--dwb-us-h0)}.dwb-us-cell.dwb-us-l1{background:var(--dwb-us-h1)}.dwb-us-cell.dwb-us-l2{background:var(--dwb-us-h2)}.dwb-us-cell.dwb-us-l3{background:var(--dwb-us-h3)}.dwb-us-cell.dwb-us-l4{background:var(--dwb-us-h4)}
  .dwb-us-cell.now{box-shadow:inset 0 0 0 1px var(--dwb-us-last)}
  .dwb-us-cell.sel{box-shadow:inset 0 0 0 1.5px var(--dwb-us-t1)}
  .dwb-us-cell:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
  .dwb-us-hfoot{display:flex;justify-content:flex-end;gap:4px 12px;flex-wrap:wrap;font-size:12px;line-height:18px;color:var(--dwb-us-cap);min-height:18px}
  .dwb-us-hl i{display:inline-block;width:10px;height:10px;border-radius:var(--dsw-radius-xs);margin-left:2px;vertical-align:-1px}
  .dwb-us-hl i:last-of-type{margin-right:3px}
  .dwb-us-facts{display:grid;gap:4px;border-top:.5px solid var(--dwb-us-b1);padding-top:8px}
  .dwb-us-factlabel{font-size:12px;line-height:16px;font-weight:500;color:var(--dwb-us-t2)}
  .dwb-us-hstats{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:6px 14px}
  .dwb-us-hstats span{display:block;font-size:12px;line-height:16px;color:var(--dwb-us-cap);text-wrap:balance}
  .dwb-us-hstats b{display:block;font-weight:500;color:var(--dwb-us-t1);font-size:13px;line-height:18px}
  .dwb-us-hstats b i{font-style:normal;white-space:nowrap}
  .dwb-us-hstats[data-fit="3"]{grid-template-columns:repeat(3,minmax(0,1fr))}
  .dwb-us-hstats[data-fit="4"]{grid-template-columns:repeat(4,minmax(0,1fr))}
  .dwb-us-rchart{display:grid;grid-template-columns:max-content minmax(0,1fr);column-gap:6px;padding-top:8px}
  /* 没有命中率右轴时，为累计线末端圆点的半径预留空间。 */
  .dwb-us-rchart:not(.hit){padding-inline-end:3px}
  .dwb-us-rchart.hit{grid-template-columns:max-content minmax(0,1fr) max-content}
  .dwb-us-rplot{position:relative;height:150px}
  .dwb-us-rchart.hit .dwb-us-rplot{grid-column:2;grid-row:1}
  .dwb-us-ry{display:grid;grid-template-rows:1fr 1fr 0;color:var(--dwb-us-cap)}
  .dwb-us-ry span{align-self:start;transform:translateY(-50%);font-size:12px;line-height:16px;white-space:nowrap}
  .dwb-us-ry span:last-child{grid-row:3}
  .dwb-us-ry2{grid-column:3;grid-row:1;color:var(--dwb-us-hit);margin-block:4px}
  .dwb-us-gl{position:absolute;left:0;right:0;height:0;border-top:.5px solid var(--dwb-us-b1)}
  .dwb-us-gl.base{border-top-color:var(--dwb-us-b2)}
  .dwb-us-ds{position:absolute;top:0;bottom:0;width:0;border-left:.5px solid var(--dwb-us-b2)}
  .dwb-us-rlay{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
  .dwb-us-rlay path{fill:none;vector-effect:non-scaling-stroke}
  .dwb-us-rlay .band{fill:var(--dsw-alias-interactive-bg-hover);stroke:none}
  .dwb-us-rlay .med{stroke:var(--dsw-alias-label-tertiary);stroke-width:1;stroke-dasharray:3 2}
  .dwb-us-rlay .hitline{stroke:var(--dwb-us-hit);stroke-width:1;stroke-linejoin:round}
  .dwb-us-hits{position:absolute;inset:4px 0;z-index:1;pointer-events:none}
  .dwb-us-hitdot{position:absolute;width:6px;height:6px;margin:-3px 0 0 -3px;border-radius:50%;background:var(--dwb-us-hit)}
  .dwb-us-rlay .cum{stroke-width:2;stroke-linejoin:round}
  .dwb-us-rdot{position:absolute;width:6px;height:6px;margin:-3px 0 0 -3px;border-radius:50%;pointer-events:none}
  .dwb-us-reference{position:absolute;inset:0 4px 0 auto;width:8px;z-index:2;pointer-events:none}
  .dwb-us-reference i{position:absolute;left:3px;width:2px;background:var(--dwb-us-t2)}
  .dwb-us-reference b{position:absolute;left:0;width:8px;height:8px;margin-top:-4px;border-radius:50%;background:var(--dwb-us-t1);border:1px solid var(--dsw-alias-bg-base)}
  .dwb-us-rbars{position:absolute;inset:0;display:grid;grid-template-columns:repeat(var(--n),1fr);column-gap:var(--g);align-items:end}
  .dwb-us-rcol{all:unset;box-sizing:border-box;display:flex;align-items:flex-end;height:100%;cursor:pointer}
  .dwb-us-rcol[disabled]{cursor:default}
  .dwb-us-rchart,.dwb-us-lg{--dwb-us-bar:var(--dsw-alias-chart-messages);--dwb-us-hit:var(--dsw-alias-state-success-primary)}
  .dwb-us-rcol i{display:block;width:100%;border-radius:var(--dsw-radius-xs) var(--dsw-radius-xs) 0 0;background:var(--dwb-us-bar)}
  .dwb-us-rcol.inbin i,.dwb-us-rbars .dwb-us-rcol.sel i{box-shadow:0 0 0 1px var(--dsw-alias-state-business-primary)}
  .dwb-us-rcol:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-1px}
  .dwb-us-rx{grid-column:2;position:relative;height:20px;container:dwb-us-axis/inline-size}
  .dwb-us-rx span{position:absolute;top:3px;left:min(var(--at),100% - 38px);font-size:12px;line-height:16px;color:var(--dwb-us-cap);white-space:nowrap}
  .dwb-us-rx span.date{color:var(--dwb-us-t2)}
  @container (max-width:560px){.dwb-us-dn.minor:not(.today){display:none}.dwb-us-dn.today{justify-self:end}}
  @container dwb-us-chart (max-width:800px){.dwb-us-hstats{grid-template-columns:repeat(3,minmax(0,1fr))}}
  @container dwb-us-chart (max-width:520px){.dwb-us-rbars{column-gap:0}.dwb-us-hstats[data-fit="4"]{grid-template-columns:repeat(2,minmax(0,1fr))}}
  @container dwb-us-chart (max-width:360px){.dwb-us-hstats,.dwb-us-hstats[data-fit="3"]{grid-template-columns:repeat(2,minmax(0,1fr))}}
  @container dwb-us-axis (max-width:560px){.dwb-us-rx span.minor,.dwb-us-rx span.hour:has(+ .tail){display:none}}
  @container dwb-us-axis (max-width:340px){.dwb-us-rx span.alt{display:none}}

  .dwb-us-currency{display:block}
  .dwb-us-tb{display:grid;grid-template-columns:minmax(0,1fr) repeat(3,max-content) minmax(102px,1.4fr);column-gap:8px}
  .dwb-us-mr{display:grid;grid-column:1/-1;grid-template-columns:subgrid;gap:0 8px;align-items:center;min-height:23px;border-top:.5px solid var(--dwb-us-b1);font-size:12px;line-height:18px;color:var(--dwb-us-t3)}
  .dwb-us-mr .ml{overflow-wrap:anywhere;color:var(--dwb-us-t3)}
  .dwb-us-mr .bars{width:100%;height:18px;display:block}
  /* 监控里金额那一项没有汇率时每个币种一条并排的柱子，左边一个币种符号。 */
  .dwb-us-ms{display:flex;align-items:center;gap:4px;min-width:0}
  .dwb-us-ms .bars{flex:1 1 auto;min-width:0}
  .dwb-us-mc{font-style:normal;font-size:10px;line-height:1;color:var(--dwb-us-t3);font-variant-numeric:tabular-nums;flex:none}
  .dwb-us-ms+.dwb-us-ms{margin-top:1px}
  .dwb-us-mh{min-height:20px;border-top:.5px solid var(--dwb-us-b2);color:var(--dwb-us-cap)}
  .dwb-us-mh .ml{color:var(--dwb-us-cap)}
  .dwb-us-mr.hot{padding:3px 0 5px}
  .dwb-us-mr.hot .ml{color:var(--dwb-us-t1);font-weight:500;font-size:13px}
  .dwb-us-mr.hot .dwb-us-n{color:var(--dwb-us-t1)}
  .dwb-us-mr.hot .dwb-us-n.m{color:var(--dwb-us-t3)}
  .dwb-us-mr.hot .dwb-us-n.z{font-weight:600}
  .dwb-us-mr.dwb-us-t-strong .ml,.dwb-us-mr.dwb-us-t-strong .dwb-us-n:not(.m){color:var(--dwb-us-t1)}
  .dwb-us-mr.dwb-us-t-mid .ml,.dwb-us-mr.dwb-us-t-mid .dwb-us-n:not(.m){color:var(--dwb-us-t2)}
  .dwb-us-mr.dwb-us-t-low .ml{color:var(--dwb-us-t2)}
  .dwb-us-mr p{overflow-wrap:anywhere;grid-column:1/-1;color:var(--dwb-us-t3);padding-left:13px}
  .dwb-us-lever{grid-column:1/-1;border-top:.5px solid var(--dwb-us-b2);padding:6px 0 2px;font-size:12px;line-height:18px;color:var(--dwb-us-t2);display:flex;align-items:baseline}
  .dwb-us-lever b{font-weight:500;color:var(--dwb-us-t1)}
  .dwb-us-lg{display:flex;flex-wrap:wrap;gap:0 9px;font-size:12px;line-height:18px;color:var(--dwb-us-t3)}
  .dwb-us-lg i{display:inline-block;margin-right:4px;vertical-align:3px}
  .dwb-us-lg .ln{width:12px;height:2px}
  .dwb-us-lg .hitkey{position:relative;width:14px;height:2px;background:var(--dwb-us-hit);vertical-align:3px}
  .dwb-us-lg .hitkey b{position:absolute;left:50%;top:50%;width:6px;height:6px;margin:-3px 0 0 -3px;border-radius:50%;background:var(--dwb-us-hit)}
  .dwb-us-lg .dash{background:repeating-linear-gradient(90deg,var(--dsw-alias-label-tertiary) 0 3px,transparent 3px 5px)}
  .dwb-us-lg .ar{width:12px;height:8px;background:var(--dsw-alias-interactive-bg-hover);vertical-align:0}
  .dwb-us-lg .bar{width:6px;height:10px;border-radius:var(--dsw-radius-xs) var(--dsw-radius-xs) 0 0;background:var(--dwb-us-bar);vertical-align:-1px}

  .dwb-us-cards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
  .dwb-us-card{box-sizing:border-box;background:none;text-align:start;font:inherit;color:inherit;grid-template-columns:minmax(0,1fr);border:.5px solid var(--dwb-us-b2);border-radius:var(--dsw-radius-lg);padding:8px 10px;display:grid;gap:4px}
  button.dwb-us-card{cursor:pointer}
  button.dwb-us-card:hover{background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-us-card:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
  .dwb-us-ct{display:flex;justify-content:space-between;gap:8px}
  .dwb-us-ct b{font-weight:500;color:var(--dwb-us-t1);flex:1 1 auto}
  .dwb-us-ct strong{font-weight:600;color:var(--dwb-us-t1);flex:0 0 auto}
  .dwb-us-cs{display:flex;justify-content:space-between;gap:8px;font-size:12px;line-height:18px;color:var(--dwb-us-cap)}
  .dwb-us-cs>span:last-child{flex:0 0 auto;max-width:100%;text-align:end}
  .dwb-us-cm{display:flex;flex-wrap:wrap;gap:0 8px;font-size:12px;line-height:18px;color:var(--dwb-us-t3)}
  .dwb-us-card svg{width:100%;height:18px;display:block}

  .dwb-us-lg2{display:flex;flex-wrap:wrap;gap:0 9px;font-size:12px;line-height:18px;color:var(--dwb-us-t3)}
  .dwb-us-k{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:4px}
  .dwb-us-ok{background:var(--dsw-alias-state-success-primary)}.dwb-us-warn{background:var(--dsw-alias-state-warn-primary)}.dwb-us-bad{background:var(--dwb-us-serious)}.dwb-us-off{background:var(--dsw-alias-label-secondary)}
  .dwb-us-pv{display:grid;grid-template-columns:112px minmax(0,1fr) repeat(3,max-content);column-gap:12px}
  .dwb-us-pr{display:grid;grid-column:1/-1;grid-template-columns:subgrid;gap:2px 12px;align-items:center;border-top:.5px solid var(--dwb-us-b1);padding:5px 0}
  .dwb-us-pn b{display:block;font-weight:500;color:var(--dwb-us-t1);line-height:18px}
  .dwb-us-pn span{display:block;font-size:12px;line-height:16px;color:var(--dwb-us-cap)}
  .dwb-us-ticks{display:flex;align-items:center;gap:2px;height:20px}
  .dwb-us-ticks .dwb-us-ok{height:70%}
  .dwb-us-ticks .dwb-us-off{height:25%}
  .dwb-us-ticks .dwb-us-warn,.dwb-us-k.dwb-us-warn{border-top:2px solid var(--dwb-us-t1)}
  .dwb-us-ticks .dwb-us-bad,.dwb-us-k.dwb-us-bad{border-block:2px solid var(--dwb-us-t1)}
  .dwb-us-ticks i{flex:1 1 0;height:100%;border-radius:var(--dsw-radius-xs)}
  .dwb-us-ps{display:contents;font-size:12px;line-height:18px;color:var(--dwb-us-cap)}
  .dwb-us-ps span{white-space:nowrap;font-size:12px;line-height:18px;color:var(--dwb-us-cap)}
  .dwb-us-ps b{font-weight:500;color:var(--dwb-us-t1)}
  .dwb-us-pd{grid-column:1/-1;font-size:12px;line-height:18px;color:var(--dwb-us-t3)}
  .dwb-us-pd code{color:var(--dwb-us-t2)}

  /* 这一块不留大块空白——左栏上下放两块，右栏一块占两行，表整行。 */
  .dwb-us-pan{display:grid;gap:2px;align-content:start}
  .dwb-us-pan h6{margin:0 0 3px;font-size:13px;line-height:20px;font-weight:500;color:var(--dwb-us-t1)}
  .dwb-us-pan h6 span{font-weight:400;font-size:12px;color:var(--dwb-us-cap);margin-left:8px}
  .dwb-us-pan h6 b{font-weight:500}
  .dwb-us-pan .dwb-us-stack{margin-bottom:3px}
  .dwb-us-pan .dwb-us-cap{margin-top:3px}
  .dwb-us-rw{display:flex;align-items:center;gap:6px;min-height:19px;font-size:12px;line-height:18px;color:var(--dwb-us-t3)}
  .dwb-us-rw .dwb-us-tr{flex:1 1 0}
  .dwb-us-rw .dwb-us-n{flex:0 0 auto;min-width:46px}
  .dwb-us-rw.lead{color:var(--dwb-us-t1)}
  .dwb-us-div{height:.5px;background:var(--dwb-us-b1);margin:3px 0}
  .dwb-us-gb{display:grid;grid-template-columns:72px minmax(0,1fr) 32px 48px;gap:6px;align-items:center;font-size:12px;line-height:18px;color:var(--dwb-us-t3)}
  .dwb-us-gb.added .dwb-us-tr{color:var(--dwb-us-t1)}
  .dwb-us-gt{display:block;height:6px;border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-bg-layer-2);overflow:hidden}
  .dwb-us-gt i{display:block;height:100%}

  /* 等价的 API 费用：占第四个面板的位置，整行宽。每一行都是同一套四列网格（提供商或模型、模型请求、Token、按官方 API 价），
     外层每家一行和展开的模型一行上下对齐；数字右对齐、等宽。行线照上面的表格（--dwb-us-b1、--dwb-us-b2），表头和合计行的底色照 DSH 统计页。 */

  .dwb-us-scroll{overflow-x:auto;max-width:100%;overscroll-behavior-x:contain;scrollbar-width:thin}
  .dwb-us-tbl{width:100%;border-collapse:collapse;font-size:12px;line-height:18px;color:var(--dwb-us-t3)}
  .dwb-us-tbl th{font-weight:400;color:var(--dwb-us-cap);text-align:right;padding:0 0 2px 8px;white-space:nowrap;background:var(--dsw-alias-bg-layer-1);border-bottom:.5px solid var(--dwb-us-b2)}
  .dwb-us-tbl td{text-align:right;padding:2px 0 2px 8px;border-top:.5px solid var(--dwb-us-b1);white-space:nowrap}
  .dwb-us-tbl .tl{text-align:left;padding-left:0}
  .dwb-us-tbl td.tl{white-space:normal;min-width:84px}
  .dwb-us-tbl th:last-child,.dwb-us-tbl td:last-child{padding-right:2px}
  .dwb-us-tbl .hi{color:var(--dwb-us-t1)}

  .dwb-us-months{border-left:1px solid var(--dwb-us-b2);padding-left:14px;display:grid;gap:14px}
  .dwb-us-mo{display:grid;grid-template-columns:180px minmax(0,1fr) max-content max-content;gap:2px 8px}
  .dwb-us-mh2,.dwb-us-mev{grid-column:1/-1}
  .dwb-us-mh2{display:flex;justify-content:space-between;gap:2px 12px;flex-wrap:wrap;align-items:baseline}
  .dwb-us-mh2 b{font-weight:500;color:var(--dwb-us-t1)}
  .dwb-us-mw{display:grid;grid-column:1/-1;grid-template-columns:subgrid;gap:8px;align-items:center;font-size:12px;line-height:18px;color:var(--dwb-us-t3)}
  .dwb-us-mb{display:block;height:6px}
  .dwb-us-mb i{display:block;height:100%;background:var(--dsw-alias-chart-messages);border-radius:var(--dsw-radius-xs)}
  .dwb-us-mev{display:flex;flex-wrap:wrap;gap:0 12px;font-size:12px;line-height:18px;color:var(--dwb-us-cap)}

  @container dwb-usage (max-width:860px){
    .dwb-us-cols{grid-template-columns:minmax(0,1fr);gap:20px}
    .dwb-us-side{display:contents}
    .dwb-us-head{order:0}
    .dwb-us-main{order:1}
    .dwb-us-side section{order:2}
  }
  @container dwb-usage (max-width:640px){
    .dwb-us-pg{padding:12px 12px calc(20px + var(--dsh-frame-leading-clearance,0px))}
    .dwb-us-cards{grid-template-columns:minmax(0,1fr)}
    .dwb-us-tb{grid-template-columns:minmax(0,1fr) repeat(3,max-content)}
    .dwb-us-mr .bars,.dwb-us-mr .sp{display:none}
    .dwb-us-pv{grid-template-columns:minmax(0,1fr)}
    .dwb-us-pr{grid-template-columns:minmax(0,1fr)}
    .dwb-us-ps{display:flex;flex-wrap:wrap;gap:0 12px}
    .dwb-us-ps span{white-space:normal}
    .dwb-us-mo{grid-template-columns:minmax(0,1fr) max-content max-content}
    .dwb-us-mw .dwb-us-mb{display:none}
    .dwb-us-sh>:last-child:not(h5):not(.dwb-us-cap){margin-left:0}
    .dwb-us-grow{display:none}
  }

  .dwb-us-details{display:grid;gap:14px;container:dwb-details/inline-size}
  .dwb-us-pagination{display:flex;align-items:center;gap:8px;font-size:12px}
  .dwb-us-pagination button{all:unset;cursor:pointer;min-height:24px;padding-inline:6px;border-radius:var(--dsw-radius-sm)}
  .dwb-us-pagination button:disabled{color:var(--dwb-us-cap);cursor:default}
  .dwb-us-pagination button:enabled:hover{background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-us-detail-controls{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
  .dwb-us-detail-controls input{background:var(--dsw-alias-bg-layer-1);color:var(--dwb-us-t1);border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);font:inherit;min-height:30px;padding:4px 8px;max-width:100%}
  .dwb-us-tablewrap{overflow:auto;overscroll-behavior:contain}
  .dwb-us-detail-table{width:100%;min-width:700px;border-collapse:collapse;font-size:13px;line-height:1.5}
  .dwb-us-detail-table th,.dwb-us-detail-table td{padding:8px 10px;text-align:end;border-bottom:.5px solid var(--dwb-us-b1);white-space:nowrap}
  .dwb-us-detail-table th:first-child,.dwb-us-detail-table td:first-child{text-align:start;white-space:normal;min-width:180px;max-width:280px;overflow-wrap:anywhere}
  .dwb-us-detail-table th{font-size:12px;font-weight:400;color:var(--dwb-us-t3)}
  .dwb-us-detail-table button,.dwb-us-detail-expanded header button{all:unset;cursor:pointer;display:inline-flex;align-items:center;gap:4px;min-height:24px}
  .dwb-us-detail-table svg,.dwb-us-detail-expanded svg{width:14px;height:14px;flex:none}
  .dwb-us-detail-table small{display:block;font-size:12px;color:var(--dwb-us-t3)}
  .dwb-us-detail-table tr.hot td{color:var(--dwb-us-t1);padding-block:12px}
  .dwb-us-detail-table .dwb-us-detail-alert{color:var(--dwb-us-t1)}
  .dwb-us-detail-alert::before{content:"";display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--dwb-us-warn);margin-inline-end:5px}
  .dwb-us-details th,.dwb-us-details small,.dwb-us-details .dwb-us-cap,.dwb-us-details input::placeholder{color:var(--dwb-us-t2)}
  .dwb-us-views-scroll{overflow-x:auto;max-width:100%;overscroll-behavior-x:contain;padding-block:2px}
  .dwb-us-detail-table td.dwb-us-inline:first-child{padding:0;white-space:normal;max-width:none}
  .dwb-us-detail-expanded{position:sticky;inset-inline-start:0;width:100cqi;padding:10px;display:grid;gap:8px;overflow-wrap:anywhere}
  .dwb-us-detail-table button.dwb-us-detail-name{max-width:100%;align-items:baseline;overflow-wrap:anywhere}
  .dwb-us-detail-table .dwb-us-detail-name svg{align-self:flex-start;margin-top:3px}
  .dwb-us-detail-expanded header{display:flex;justify-content:space-between;align-items:center;gap:8px}.dwb-us-detail-expanded h5{font-size:14px;margin:0;font-weight:500}
  .dwb-us-detail-expanded header button{flex:none;width:28px;height:28px;justify-content:center;border-radius:var(--dsw-radius-sm)}
  .dwb-us-details button:focus-visible,.dwb-us-details input:focus-visible,.dwb-us-tablewrap:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
  @container dwb-usage (max-width:600px){.dwb-us-detail-controls input{font-size:16px;width:100%}}
  `

  // ---- src/client/usage-chart-view.js ----
  /**
   * 用量页最上面的图：第一张（六个范围，热力图或柱状图）、第二张（详情）和每张图下面的数字。
   * 范围由页面持有（左侧汇总跟着它），存在这台机器上；详情开关同样存着，指标和选中在 UsageCharts 里不存。计算在 usage-charts.js。
   * 7 天和热力图的详情按选中日显示。今日、24 小时直接在当前图下显示选中小时的数字。
   */

  const USAGE_RANGE_KEY = 'dsh-workbench.usage.range'
  const USAGE_DETAILS_KEY = 'dsh-workbench.usage.details'
  /**
   * 图的指标：token、估算费用、模型请求。金额各是各币种的数，所以估算费用没有汇率时每个有的币种一项（`c:USD`，名字写币种），
   * 有汇率时合成一项（`c`，页面按汇率折）。
   * @param {Record<string, number>} money 累计的金额（各币种）。
   * @param {number | null | undefined} [rate] 汇率。
   * @param {Function} t 翻译函数。
   * @returns {Array<[string, string]>} 指标和写好的名字。
   */
  function usageChartMetrics(money, rate, t) {
    return [
      ['tokens', t('usage.metric.tokens')],
      ...(rate != null ? [['c', t('usage.metric.cost')]] : Object.keys(money ?? {}).sort(usageMoneyCompare).map(cur => [`c:${cur}`, t('usage.metric.costIn', { cur: t(`usage.cur.${cur}`) })])),
      ['n', t('usage.metric.requests')],
    ]
  }
  const USAGE_HEAT_KEYS_ID = 'dwb-us-heat-keys'

  function usageChartRead(key) {
    try {
      return window.localStorage.getItem(key)
    } catch {
      // 存储被禁用时（隐私模式）localStorage 会抛错，用默认值。
      return null
    }
  }

  function usageChartWrite(key, value) {
    try {
      window.localStorage.setItem(key, value)
    } catch {
      // 存储被禁用时这次照样能切，只是下次不记得。
    }
  }

  /** @returns {string} 上次选的范围；没存过或存的值不认识时是默认范围。 */
  function usageStoredRange() {
    const stored = usageChartRead(USAGE_RANGE_KEY)
    return USAGE_RANGES.includes(stored) ? stored : USAGE_DEFAULT_RANGE
  }

  /** @param {string} range 要记住的范围。 */
  function usageStoreRange(range) {
    usageChartWrite(USAGE_RANGE_KEY, range)
  }

  /**
   * 页面顶部的范围标签，汇总与图表共用。
   * @param {{t: Function, id: string, value: string, onChange: (range: string) => void, className?: string}} props 当前范围和选择回调。
   * @returns {object} 分段标签。
   */
  function UsageRangeTabs({ t, id, value, onChange, className }) {
    return h(UsageSegment, {
      id,
      panelId: 'dwb-us-chart-panel',
      className,
      label: t('usage.range.label'),
      value,
      onChange,
      options: USAGE_RANGES.map(range => ({ value: range, label: t(`usage.range.${range}`) })),
    })
  }

  /**
   * 按键的目标是不是在打字。
   * @param {EventTarget | null} target 事件目标。
   * @returns {boolean} 焦点在输入框里时是真。
   */
  function usageCardTyping(target) {
    return target instanceof Element && target.closest('input,textarea,[contenteditable="true"]') !== null
  }

  /**
   * DSH 的分段标签，字号和高度压到数据页的密度（样式在 .dwb-us-seg）。
   * `value` 不在选项里时一个都不选中，这时加 `dwb-us-seg-none` 把滑块藏起来。
   */
  function UsageSegment({ id, label, value, onChange, options, panelId, className = '' }) {
    const none = options.every(option => option.value !== value)
    return h(ui.SegmentedTabs, {
      className: `dwb-us-seg ${className}${none ? ' dwb-us-seg-none' : ''}`,
      size: 'sm',
      label,
      value,
      onChange,
      items: options.map(option => ({ ...option, id: `${id}-${option.value}`, panelId })),
    })
  }

  const usageChartIsCost = metric => metric === 'c' || metric.startsWith('c:')

  function usageMetricText(t, value, metric, converted = false) {
    if (value == null) return '—'
    if (metric === 'tokens') return t('usage.chart.totalTokens', { value: usageTokens(value) })
    if (metric === 'n') return t('usage.chart.totalRequests', { value: value.toLocaleString('en-US') })
    const currency = metric === 'c' ? 'CNY' : metric.slice(2)
    return (metric === 'c' && converted ? '≈ ' : '') + usageApiMoney(value, currency)
  }

  function usageChartTotal(t, use, metric, rate) {
    if (usageChartIsCost(metric)) return usageChartMoney(t, use, metric, rate)
    return usageMetricText(t, usageUseValue(use, metric, rate), metric)
  }

  function usageChartMoney(t, use, metric, rate) {
    return usageChargeText(t, use, rate, metric.startsWith('c:') ? metric.slice(2) : null)
  }

  function usageChartTick(value, metric) {
    if (usageChartIsCost(metric)) {
      const currency = metric === 'c' ? 'CNY' : metric.slice(2)
      const digits = value > 0 ? Math.max(2, 1 - Math.floor(Math.log10(value))) : 2
      // 极小的单价仍要区分顶格、半高和零，同时限制轴宽与 Intl 的小数位数。
      if (digits > 8) return (currency === 'USD' ? '$' : '¥') + value.toExponential(2)
      return usageApiMoney(value, currency, digits)
    }
    return metric === 'tokens' && value >= 1000 ? usageTokens(value) : String(value)
  }

  function usageChartAria(t, label, use, metric, rate) {
    return t('usage.chart.cell', { label, tokens: usageTokens(use.tokens), cost: usageChartMoney(t, use, metric, rate), n: usageCount(use.n) })
  }

  const usageClockLabel = (t, slot) => {
    const hour = String(slot.hour).padStart(2, '0')
    const time = slot.minute ? `${hour}:${String(slot.minute).padStart(2, '0')}` : t('usage.chart.hour', { hour })
    return time + (slot.offset ? ` UTC${slot.offset}` : '')
  }
  const usageHourLabel = (t, slot) => `${slot.day} ${usageClockLabel(t, slot)}`
  /** 「数值 · 日期」：窄的时候在点后面换行，日期不断开。 */
  const usageValueAt = (value, at) => h(Fragment, null, `${value} · `, h('i', null, at))
  const usagePeakHour = (t, peak, metric, rate, withDate = false) => (peak === null ? '—' : usageValueAt(usageChartTotal(t, peak.use, metric, rate), withDate ? usageHourLabel(t, peak) : usageClockLabel(t, peak)))

  function usageRangeFacts(t, data, stats, metric) {
    return [
      [t('usage.life.active'), stats.activeDays],
      [t('usage.life.streak'), t('usage.life.days', { n: stats.streak })],
      [t('usage.life.longest'), t('usage.life.days', { n: stats.longest })],
      [t('usage.life.median'), usageMetricText(t, stats.median, metric, stats.converted)],
      [t('usage.life.peak'), stats.peakDay === null ? '—' : usageValueAt(usageChartTotal(t, data.year[stats.peakDay], metric, data.rmb?.rate), stats.peakDay)],
      [t('usage.life.busy'), stats.busyWd == null ? '—' : t('usage.life.busyAt', { weekday: t(`usage.weekday.${stats.busyWd}`), hour: String(stats.busyHour).padStart(2, '0') })],
    ]
  }

  /**
   * 柱状图下面没有选中时的数字。
   * @param {Function} t 翻译函数。
   * @param {object} view `usageBarView` 的结果。
   * @returns {Array<[string, any]>} 名称和值。
   */
  function usageViewFacts(t, view) {
    const stats = usageViewStats(view)
    const { metric, rate } = view
    if (!stats.lines) {
      return [
        [t('usage.life.active'), stats.activeDays],
        [t('usage.chart.activeHours'), stats.activeHours],
        [t('usage.chart.medianHour'), usageMetricText(t, stats.medianHour, metric, stats.cost.USD > 0)],
        [t('usage.chart.peakHour'), usagePeakHour(t, stats.peak, metric, rate, true)],
      ]
    }
    return [
      [t('usage.chart.vsMedian'), usageSigned(stats.vsMedian)],
      [t('usage.chart.activeHours'), stats.activeHours],
      [t('usage.chart.peakHour'), usagePeakHour(t, stats.peak, metric, rate)],
    ]
  }

  /** 选中一个小时时多一项缓存命中；没有请求的小时不写。 */
  const usageHitFact = (t, hit) => (hit === null ? [] : [[t('usage.chart.hit'), usagePercent(hit, 0)]])

  function usageHourFacts(t, view, index) {
    const stats = usageHourStats(view, index)
    const cumulative = usageChartIsCost(view.metric)
      ? usageChartMoney(t, usageSumUse(view.slots.slice(0, index + 1).map(slot => slot.use)), view.metric, view.rate)
      : usageMetricText(t, stats.cum, view.metric)
    return [
      [t('usage.metric.tokens'), usageTokens(stats.tokens)],
      [t('usage.metric.cost'), usageChartMoney(t, view.slots[index].use, view.metric, view.rate)],
      [t('usage.metric.requests'), usageCount(stats.requests)],
      ...(stats.cum === null ? [] : [[t('usage.chart.cumulative'), cumulative]]),
      [t('usage.chart.shareOfWindow'), usagePercent(stats.share, 0)],
      ...usageHitFact(t, stats.hit),
    ]
  }

  function usagePickFacts(t, data, pick, range, metric, rate) {
    const stats = usagePickStats(data, pick, range, metric, rate)
    const common = [
      [t('usage.metric.tokens'), usageTokens(stats.tokens)],
      [t('usage.metric.cost'), usageChartMoney(t, pick.use, metric, rate)],
      [t('usage.metric.requests'), usageCount(stats.requests)],
    ]
    if (stats.whole) {
      return [
        ...common,
        [t('usage.chart.activeHours'), stats.activeHours ?? '—'],
        [t('usage.chart.peakHour'), usagePeakHour(t, stats.peak, metric, rate)],
        [t('usage.chart.vsActiveMedian'), usageSigned(stats.vsActiveMedian)],
      ]
    }
    return [
      ...common,
      [t('usage.chart.shareOfDay'), usagePercent(stats.shareOfDay, 0)],
      [t('usage.chart.dayTotal'), usageChartIsCost(metric) ? usageChartMoney(t, data.year[pick.day], metric, rate) : usageMetricText(t, stats.dayTotal, metric)],
      [t('usage.chart.dayVsMedian'), usageSigned(stats.dayVsMedian)],
      ...usageHitFact(t, stats.hit),
    ]
  }

  /** `fit` 为真时列数跟着项数走（3 项三列、4 项四列，窄的时候 4 项两列），不留空格。 */
  function UsageFacts({ label, items, fit = false }) {
    return h('div', { className: 'dwb-us-facts', 'aria-live': 'polite' },
      label ? h('div', { className: 'dwb-us-factlabel' }, label) : null,
      h('div', { className: 'dwb-us-hstats', 'data-fit': fit ? items.length : undefined }, items.map(([name, value]) => h('div', { key: name }, h('span', null, name), h('b', null, value)))))
  }

  /**
   * 标尺按实际字宽从右向左排，避免月初或横滚后只显示半个标签。
   * visibility 保留位置，回滚时可重新测量。截图脚本在同一份 DOM 上也调用此函数。
   * @param {Iterable<HTMLElement>} scrollers 热力图滚动容器。
   */
  function usageFitMonths(scrollers) {
    for (const root of scrollers) {
      const axis = root.querySelector('.dwb-us-axbg')
      if (!axis) continue
      const left = axis.getBoundingClientRect().right
      const edge = root.getBoundingClientRect().right
      const changes = []
      for (const [selector, gap] of [['.dwb-us-month b', 4], ['.dwb-us-dn', 1]]) {
        let right = edge + 0.5
        for (const node of [...root.querySelectorAll(selector)].reverse()) {
          const rect = node.getBoundingClientRect()
          if (rect.width === 0) continue
          const fits = rect.left >= left && rect.right <= right
          if (fits) right = rect.left - gap
          const visibility = fits ? '' : 'hidden'
          if (node.style.visibility !== visibility) changes.push([node, visibility])
        }
      }
      for (const [node, visibility] of changes) node.style.visibility = visibility
    }
  }

  /**
   * 热力图。方格是正方形，放不下时往左滚动，打开时停在最右边，选中格子不改变滚动位置。`fitAll` 时按列数缩放，尽量一屏放下。
   * 键盘只有一个停靠点（默认是最后一格，也就是现在），方向键在格子之间走。
   */
  function UsageHeatMap({ t, grid, metric, rate, selected, onPick, ariaLabel, fitAll }) {
    const scroller = useRef(null)
    // 切换范围会重新挂载热力图。同一范围内刷新数据时，记住用户是否已往左滚动。
    const followToday = useRef(true)
    const [focus, setFocus] = useState(null)
    React.useLayoutEffect(() => {
      const root = scroller.current
      let end
      const align = () => {
        end = root.scrollWidth - root.clientWidth
        if (followToday.current) root.scrollLeft = end
        usageFitMonths([root])
      }
      align()
      if (typeof ResizeObserver === 'undefined') return undefined
      const scroll = () => {
        // 侧栏收起时，上一帧的滚动事件可能晚于下一次布局，不能用新的宽度判断它。
        if (root.scrollWidth - root.clientWidth !== end) return
        followToday.current = end - root.scrollLeft <= 1
        usageFitMonths([root])
      }
      const resize = new ResizeObserver(align)
      resize.observe(root)
      root.addEventListener('scroll', scroll, { passive: true })
      return () => {
        resize.disconnect()
        root.removeEventListener('scroll', scroll)
      }
    }, [grid, t])
    const { template, lineOf } = useMemo(() => usageHeatTracks(grid), [grid])
    const cuts = useMemo(() => usageHeatCuts(grid.cells.map(cell => usageUseValue(cell.use, metric, rate))), [grid, metric, rate])
    const head = grid.kind === 'days' ? 2 : 1
    const allRows = `1 / span ${grid.rows + head}`
    const tabStop = grid.cells[focus] === undefined ? grid.cells.length - 1 : focus
    const monthNames = t('usage.heat.months').split(',')
    const cellLabel = cell => (cell.size === 24 ? cell.day : `${cell.day} ${t('usage.chart.hours', { from: cell.from, to: cell.from + cell.size })}`)
    const onClick = (event) => {
      const button = event.target.closest('[data-index]')
      if (button === null) return
      const index = Number(button.dataset.index)
      setFocus(index)
      onPick(grid.cells[index], index, cellLabel(grid.cells[index]))
    }
    const onKeyDown = (event) => {
      const index = Number(event.target.dataset?.index)
      if (Number.isNaN(index)) return
      const next = usageHeatMove(grid.cells, index, event.key)
      if (next === null) return
      event.preventDefault()
      setFocus(next)
      event.currentTarget.querySelector(`[data-index="${next}"]`)?.focus()
    }
    // 纵轴 38px，每条分隔列 3px 加一个 2px 间隔。显示最近 30 天时给前面的历史留出滚动空间。
    const visibleColumns = fitAll ? grid.cols : 30
    const rules = grid.rules.filter(col => col > grid.cols - visibleColumns).length
    const cellSize = `clamp(8px,calc((100cqw - ${38 + rules * 5}px) / ${visibleColumns} - 2px),22px)`
    return h(Fragment, null,
      h('p', { id: USAGE_HEAT_KEYS_ID, hidden: true }, t('usage.heat.keyboard')),
      h('div', { className: `dwb-us-hscroll ${grid.kind}`, ref: scroller },
        h('div', {
          className: 'dwb-us-hgrid',
          role: 'group',
          'aria-label': ariaLabel,
          'aria-describedby': USAGE_HEAT_KEYS_ID,
          style: { '--cell': cellSize, gridTemplateColumns: template, gridTemplateRows: `18px ${head === 2 ? '16px ' : ''}repeat(${grid.rows},var(--cell))` },
          onClick,
          onKeyDown,
        },
        h('i', { className: 'dwb-us-axbg', style: { gridColumn: 1, gridRow: allRows } }),
        grid.rules.map(col => h('i', { key: col, className: 'dwb-us-rule', style: { gridColumn: lineOf[col] - 1, gridRow: allRows } })),
        grid.months.map((span, index) => h('span', {
          key: span.from,
          className: `dwb-us-month${span.to === grid.cols - 1 && span.to - span.from < 3 ? ' end' : ''}`,
          style: { gridColumn: `${lineOf[span.from]} / ${lineOf[span.to] + 1}`, gridRow: 1 },
        }, h('b', null, index > 0 && grid.months[index - 1].year !== span.year ? span.year : monthNames[span.month - 1]))),
        grid.kind === 'days' ? grid.dayLabels.map(day => h('span', {
          key: day.col,
          className: `dwb-us-dn${day.minor ? ' minor' : ''}${day.today ? ' today' : ''}`,
          style: { gridColumn: lineOf[day.col], gridRow: 2 },
        }, day.date)) : null,
        grid.rowLabels.map(row => h('span', {
          key: row.row,
          className: 'dwb-us-yl',
          style: { gridColumn: 1, gridRow: `${row.row + head + 1} / span ${row.span}` },
        }, grid.kind === 'days' ? t('usage.chart.hour', { hour: row.hour }) : t(`usage.weekday.${row.weekday}`))),
        grid.cells.map((cell, index) => h('button', {
          key: index,
          type: 'button',
          className: `dwb-us-cell dwb-us-l${usageHeatLevel(usageUseValue(cell.use, metric, rate), cuts)}${cell.now ? ' now' : ''}${selected === index ? ' sel' : ''}`,
          'data-index': index,
          tabIndex: index === tabStop ? 0 : -1,
          'aria-pressed': selected === index,
          'aria-label': usageChartAria(t, cellLabel(cell), cell.use, metric, rate),
          style: { gridColumn: lineOf[cell.col], gridRow: cell.row + head + 1 },
        })))),
      h('div', { className: 'dwb-us-hfoot' },
        h('span', { className: 'dwb-us-hl' },
          t('usage.heat.less'), ' ',
          [0, 1, 2, 3, 4].map(level => h('i', { key: level, style: { background: `var(--dwb-us-h${level})` } })),
          ' ', t('usage.heat.more'))))
  }

  /**
   * 柱状图。柱子和累计线共用左轴，命中率走右轴，7 天没有累计线。
   * @param {{warn: boolean, today: string}} props 今天的 token 反常时线变成黄色。
   */
  function UsageBarChart({ t, view, selected, lit, onBar, warn, today }) {
    const [focus, setFocus] = useState(null)
    const geometry = useMemo(() => usageBarGeometry(view), [view])
    const { medianPoint } = geometry
    const baseline = view.base?.[view.last]
    const axis = useMemo(() => usageBarAxis(view), [view])
    const count = view.slots.length
    const hasBars = geometry.heights.some(height => height > 0)
    const at = index => `${(index / count * 100).toFixed(3)}%`
    const tabStop = focus !== null && focus <= view.last ? focus : (selected ?? view.last)
    const lineColor = warn ? 'var(--dwb-us-warn)' : 'var(--dwb-us-accent)'
    const onClick = (event) => {
      const button = event.target.closest('[data-index]')
      if (button === null || button.disabled) return
      const index = Number(button.dataset.index)
      setFocus(index)
      onBar(view.slots[index], index)
    }
    const onKeyDown = (event) => {
      const index = Number(event.target.dataset?.index)
      if (Number.isNaN(index)) return
      const next = usageBarMove(view.last, index, event.key)
      if (next === null) return
      event.preventDefault()
      setFocus(next)
      event.currentTarget.querySelector(`[data-index="${next}"]`)?.focus()
    }
    return h(Fragment, null,
      h('div', { className: `dwb-us-rchart${view.hitAny ? ' hit' : ''}` },
        h('div', { className: 'dwb-us-ry', 'aria-hidden': true },
          view.empty ? null : h('span', null, usageChartTick(view.top, view.metric)),
          view.empty ? null : h('span', null, usageChartTick(view.top / 2, view.metric)),
          h('span', null, '0')),
        view.hitAny ? h('div', { className: 'dwb-us-ry dwb-us-ry2', 'aria-hidden': true },
          h('span', null, '100%'),
          h('span', null, '50%'),
          h('span', null, '0%')) : null,
        h('div', { className: 'dwb-us-rplot' },
          h('i', { className: 'dwb-us-gl', style: { top: 0 } }),
          h('i', { className: 'dwb-us-gl', style: { top: '50%' } }),
          h('i', { className: 'dwb-us-gl base', style: { top: '100%' } }),
          axis.seps.map(index => h('i', { key: index, className: 'dwb-us-ds', style: { left: at(index) } })),
          geometry.band === null ? null : h('svg', { className: 'dwb-us-rlay', viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': true }, h('path', { className: 'band', d: geometry.band })),
          h('div', {
            className: 'dwb-us-rbars',
            style: { '--n': count, '--g': count > 48 ? '1px' : '2px' },
            onClick,
            onKeyDown,
          }, view.slots.map((slot, index) => {
            const label = usageHourLabel(t, slot)
            return h('button', {
              key: index,
              type: 'button',
              className: `dwb-us-rcol${lit(slot) ? ' inbin' : ''}${selected === index ? ' sel' : ''}`,
              'data-index': index,
              disabled: slot.future,
              tabIndex: index === tabStop ? 0 : -1,
              'aria-pressed': selected === index,
              'aria-label': slot.future ? label : usageChartAria(t, label, slot.use, view.metric, view.rate),
            }, geometry.heights[index] > 0 ? h('i', { style: { height: `max(1px,${geometry.heights[index].toFixed(2)}%)` } }) : null)
          })),
          view.lines ? h('svg', { className: 'dwb-us-rlay', viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': true },
            geometry.median === null ? null : h('path', { className: 'med', d: geometry.median }),
            h('path', { className: 'cum', d: geometry.cum, style: { stroke: lineColor } })) : null,
          geometry.hit === null ? null : h('div', { className: 'dwb-us-hits', 'aria-hidden': true },
            geometry.hit.line == null ? null : h('svg', { className: 'dwb-us-rlay', viewBox: '0 0 100 100', preserveAspectRatio: 'none' }, h('path', { className: 'hitline', d: geometry.hit.line })),
            geometry.hit.dots.map(dot => h('i', { key: dot.index, className: 'dwb-us-hitdot', style: { left: `${dot.left.toFixed(3)}%`, top: `${dot.top.toFixed(2)}%` } }))),
          view.lines ? h('i', { className: 'dwb-us-rdot', style: { left: `${geometry.dot.left}%`, top: `${geometry.dot.top}%`, background: lineColor } }) : null,
          medianPoint ? h('span', {
            className: 'dwb-us-reference', role: 'img',
            'aria-label': [t('usage.chart.median'), usageMetricText(t, baseline.m, view.metric),
              t(medianPoint.interval ? 'usage.chart.band' : 'usage.life.days', { n: baseline.n })].join(' · '),
          },
          medianPoint.interval ? h('i', { style: { top: `${medianPoint.interval.top}%`, bottom: `${medianPoint.interval.bottom}%` } }) : null,
          h('b', { style: { top: `clamp(4px, ${medianPoint.top}%, 100% - 4px)` } })) : null),
        h('div', { className: 'dwb-us-rx', 'aria-hidden': true }, axis.labels.map((label, order) => h('span', {
          key: label.index,
          // 窄时优先保留日期，末端标签向内收时隐藏它前面过近的时刻。
          className: `${label.kind}${(view.kind === '7d' ? order % 4 === 2 : label.hour % 6 === 3) ? ' alt' : ''}${label.index >= count - 2 ? ' tail' : ''}`,
          style: { '--at': at(label.index) },
        }, label.kind === 'date' ? usageMonthDay(label.day) : usageClockLabel(t, view.slots[label.index]))))),
      view.lines || view.hitAny || hasBars ? h('div', { className: 'dwb-us-hfoot' },
        h('span', { className: 'dwb-us-lg' },
          view.lines ? h('span', null, h('i', { className: 'ln', style: { background: lineColor } }), t(view.end === today && (view.kind !== '24h' || view.base) ? 'usage.chart.today' : 'usage.chart.cumulative')) : null,
          geometry.median ? h('span', null, h('i', { className: 'ln dash' }), t('usage.chart.median'),
            geometry.band ? null : ` · ${t('usage.life.days', { n: baseline.n })}`) : null,
          geometry.band ? h('span', null, h('i', { className: 'ar' }), t('usage.chart.band', { n: baseline.n })) : null,
          hasBars ? h('span', null, h('i', { className: 'bar' }), t('usage.chart.perHour')) : null,
          view.hitAny ? h('span', null, h('i', { className: 'hitkey' }, h('b')), t('usage.chart.hit')) : null)) : null)
  }

  /**
   * 用量页最上面这一块。
   * @param {{data: object, t: Function, range: string, clearRef: {current: (() => void) | null}, isPageActive: () => boolean}} props `range` 是页面持有的范围；`clearRef` 由页面给，这里把清掉选中的函数放进去，页面换范围时在同一个事件里先调用它，所以新范围的第一次渲染没有旧的选中；`isPageActive` 判断用量页是不是当前页面，不是时 Esc 不归这里。
   * @returns {object} 一张或两张图。
   */
  function UsageCharts({ data, t, range, clearRef, isPageActive }) {
    const [metric, setMetric] = useState('tokens')
    // 金额指标跟随概览的汇率，原来选的金额指标不在了就回到 Token。
    const rate = data.rmb?.rate ?? null
    const metrics = useMemo(() => usageChartMetrics(data.life.money, rate, t), [data.life.money, rate, t])
    const [showDetails, setShowDetails] = useState(() => usageChartRead(USAGE_DETAILS_KEY) === '1')
    // 同一个下标在新快照中可能指向另一小时，甚至已经不存在。首次渲染就隔离旧选择。
    const [selection, setSelection] = useState(null)
    const selected = selection?.data === data && selection.range === range ? selection : null
    const pick = selected?.pick ?? null
    const bar = selected?.bar ?? null
    const clear = useCallback(() => setSelection(null), [])
    clearRef.current = clear
    useEffect(() => { clear() }, [data, clear])
    useEffect(() => { if (!metrics.some(([value]) => value === metric)) setMetric('tokens') }, [metrics, metric])
    const selecting = pick !== null || bar !== null
    useEffect(() => {
      if (!selecting) return undefined
      // 捕获阶段先拿到 Esc，取消选中后标记已处理，今日用量卡片的 Esc 就不再收卡片或关页面。
      const onKey = (event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || !isPageActive()) return
        if (usageCardTyping(event.target) || document.querySelector('[role="dialog"],[role="menu"],[role="listbox"]') !== null) return
        event.preventDefault()
        clear()
      }
      document.addEventListener('keydown', onKey, true)
      return () => { document.removeEventListener('keydown', onKey, true) }
    }, [selecting, clear, isPageActive])

    const small = usageIsSmallRange(range)
    const singleWindow = range === 'today' || range === '24h'
    const details = showDetails && !singleWindow
    const detailDay = pick?.day ?? data.today
    const topView = useMemo(() => (small ? usageBarView(data, range, data.today, metric, rate) : null), [data, range, metric, small, rate])
    const grid = useMemo(() => (small ? null : usageHeatGridOf(data, range)), [data, range, small])
    const stats = useMemo(() => (small ? null : usageRangeStats(data, range, metric, rate)), [data, range, metric, small, rate])
    const detailView = useMemo(() => (details && usageHasHours(data, detailDay)
      ? usageBarView(data, 'day', detailDay, metric, rate)
      : null), [data, details, detailDay, metric, rate])

    const toggleDetails = () => {
      usageChartWrite(USAGE_DETAILS_KEY, details ? '0' : '1')
      setShowDetails(!details)
      if (bar !== null) setSelection({ data, range, pick })
    }
    const select = next => setSelection(pick?.source === next.source && pick.index === next.index ? null : { data, range, pick: next })
    const pickCell = (cell, index, label) => select({ source: 'cell', index, day: cell.day, from: cell.from, size: cell.size, use: cell.use, label })
    const pickBar = (slot, index) => select({ source: 'bar', index, day: slot.day, from: slot.hour, start: slot.start, size: 1, use: slot.use, label: usageHourLabel(t, slot) })

    const tokenAnomaly = data.vitals.find(vital => vital.key === 'token')?.anomaly === true
    const warnOf = view => tokenAnomaly && metric === 'tokens' && view.end === data.today && view.kind !== '24h'
    const title = range === 'all' ? t('usage.chart.title.all', { day: data.life.first }) : t(`usage.chart.title.${range}`)
    const pickHere = pick !== null && !details
    const lit = slot => pick !== null && pick.size < 24 && slot.day === pick.day && slot.hour >= pick.from && slot.hour < pick.from + pick.size && (pick.start == null || slot.start === pick.start)
    const pickFacts = () => singleWindow ? usageHourFacts(t, topView, pick.index) : usagePickFacts(t, data, pick, range, metric, rate)

    return h(Fragment, null,
      h('section', { className: 'dwb-us-sec dwb-us-chart', 'aria-label': title },
        h('div', { className: 'dwb-us-ctl' },
          h('span', { className: 'dwb-us-grow' }),
          h(UsageSegment, {
            id: 'dwb-us-chart-metric',
            panelId: 'dwb-us-chart-panel',
            label: t('usage.chart.metric'),
            value: metric,
            onChange: setMetric,
            options: metrics.map(([value, label]) => ({ value, label })),
          }),
          singleWindow ? null : h(ui.Button, { variant: 'outline', size: 'sm', className: 'dwb-us-chart-toggle', 'aria-expanded': details, 'aria-pressed': details, 'aria-controls': details ? 'dwb-us-detail-panel' : undefined, onClick: toggleDetails }, t('usage.chart.details'))),
        h('div', { className: 'dwb-us-chartbody', id: 'dwb-us-chart-panel', role: 'tabpanel', 'aria-labelledby': `dwb-us-range-${range}` },
          small
            ? h(UsageBarChart, { key: range, t, view: topView, selected: pick?.source === 'bar' ? pick.index : null, lit: () => false, onBar: pickBar, warn: warnOf(topView), today: data.today })
            : h(UsageHeatMap, { key: range, t, grid, metric, rate, selected: pick?.source === 'cell' ? pick.index : null, onPick: pickCell, ariaLabel: t('usage.chart.aria', { title, n: stats.activeDays }), fitAll: range === 'all' })),
        h(UsageFacts, pickHere
          ? { label: pick.label, items: pickFacts() }
          : { label: null, fit: true, items: small ? usageViewFacts(t, topView) : usageRangeFacts(t, data, stats, metric) })),
      details ? h('section', { className: 'dwb-us-sec dwb-us-chart' },
        h('header', { className: 'dwb-us-sh dwb-us-sh-inline' },
          h('h5', { id: 'dwb-us-detail-date' },
            detailDay === data.today ? t('usage.chart.title.today') : detailDay,
            ' ',
            h('span', null, usageChartTotal(t, data.year[detailDay] ?? detailView?.total ?? pick.use, metric, rate)))),
        h('div', { className: 'dwb-us-chartbody', id: 'dwb-us-detail-panel', role: 'group', 'aria-labelledby': 'dwb-us-detail-date' },
          detailView === null ? h('p', { className: 'dwb-us-cap' }, t('usage.chart.noHours')) : h(UsageBarChart, {
            key: detailDay,
            t,
            view: detailView,
            selected: bar,
            lit,
            onBar: (slot, index) => setSelection({ data, range, pick, bar: bar === index ? null : index }),
            warn: warnOf(detailView),
            today: data.today,
          })),
        detailView === null ? null : h(UsageFacts, detailView.slots[bar] != null
          ? { label: usageHourLabel(t, detailView.slots[bar]), items: usageHourFacts(t, detailView, bar) }
          : pick !== null
            ? { label: pick.label, items: pickFacts() }
            : { label: null, fit: true, items: usageViewFacts(t, detailView) })) : null)
  }

  // ---- src/client/usage.js ----
  /**
   * 用量主页：主区页面和侧边栏底部的速览卡片。结构照 GitHub 个人主页，左栏是累计和额度，右栏依次是
   * 图（usage-chart-view.js）、监控、会话、提供方、费用和上下文、分布、每月用量。数据来自宿主的
   * /api/dsh-workbench.usage.*，只在打开页面、切换范围和点刷新时读，不轮询。
   * 入口是侧边栏底部的速览卡片（UsageCard），同样不轮询。
   * 余额和额度读 dsh-workbench/quota 这一行的接口，关闭时隐藏，读取失败时保留上次结果及其日期。
   */

  /** 本功能要用的 DSH 服务：打开会话和页面，看会话什么时候结束。 */
  const USAGE_INJECT = ['uiWorkspace', 'uiSession', 'layout']

  const USAGE_PANEL_ID = 'dsh-workbench-usage'
  const USAGE_CARD_ID = 'dsh-workbench-usage-card'
  const USAGE_CARD_PINNED_KEY = 'dsh-workbench.usage.card.expanded'
  const USAGE_OVERVIEW_PATH = 'api/dsh-workbench.usage.overview'
  const USAGE_COST_PATH = 'api/dsh-workbench.usage.cost'
  const USAGE_QUOTA_PATH = 'api/dsh-workbench.quota.overview'
  const USAGE_QUOTA_HOT_PERCENT = 75
  /** 卡片上一行的悬停提示多久出现，和侧边栏收起时图标上的提示一样。 */
  const USAGE_CARD_TIP_DELAY_MS = 500
  const USAGE_QUOTA_LABELS = { '5h': 'usage.quota.5h', week: 'usage.quota.week', month: 'usage.quota.month' }
  const USAGE_VITAL_FORMAT = {
    token: usageTokens,
    req: usageCount,
    hit: value => `${value.toFixed(1)}%`,
    ttft: value => `${value.toFixed(1)} s`,
    tps: value => `${Math.round(value)} tok/s`,
    ctx: usageTokens,
    retry: value => String(Math.round(value * 10) / 10),
  }

  let usageCtx
  let usageStore
  let usageT
  let usageCardSink = null

  /** 目录里的提供商名和 M Plan 名称按哪种语言取：跟着词典。渲染时读，切换语言后重画就换。 */
  function usageLang() {
    return usageT('usage.catalogLang') === 'en' ? 'en' : 'zh'
  }

  /**
   * 概览的 `providerNames` 按界面语言取：宿主照中文目录查的名字，英文界面里目录线路换成英文名，自定义提供商的显示名称原样。
   * @param {Record<string, string>} [names] Provider ID → 名字。
   * @returns {Record<string, string>} Provider ID → 名字。
   */
  function usageProviderNames(names = {}) {
    const lang = usageLang()
    if (lang === 'zh') return names
    return Object.fromEntries(Object.entries(names).map(([id, name]) => [id, routeTitle(id, lang) ?? name]))
  }

  /**
   * 余额与额度一行的名字按界面语言取。
   * @param {string} id 接口里的提供方 id。
   * @param {string} name 这一行的名字（可能带套餐名）。
   * @returns {string} 名字。
   */
  function usageQuotaName(id, name) {
    return quotaTitle(id, name, usageLang())
  }

  /**
   * 读一个 JSON 接口。
   * @param {string} path 相对文档的路径。
   * @returns {Promise<any>} 解析后的响应；状态不是 2xx 时抛错。
   */
  async function usageFetchJson(path) {
    const response = await fetch(path, { credentials: 'same-origin' })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return response.json()
  }

  /**
   * 读左栏「余额与额度」的数据。这一行关着时不发请求。
   * @param {boolean} refresh 是否绕过宿主的缓存（点刷新时）。
   * @param {() => boolean} [needsSpend] 主页还在等这次查询时才读本机估算。卡片不显示差额。
   * @returns {Promise<object | null>} 未启用或没有配置时返回 null，接口失败单独标记。
   */
  async function usageFetchBalance(refresh, needsSpend) {
    if (!usageStore.has('quota')) return null
    let quota
    try {
      quota = await usageFetchJson(`${USAGE_QUOTA_PATH}${refresh ? '?refresh=1' : ''}`)
    } catch {
      return { failed: true }
    }
    let local = null
    if (quota.spend != null && needsSpend?.()) {
      try {
        local = await usageFetchJson(`${USAGE_COST_PATH}?providers=deepseek-official&since=${quota.spend.since}`)
      } catch {
        // 本机估算读不到：只少差额那几行，余额和额度照常显示。
      }
    }
    return usageBalanceBlock(quota, local)
  }

  /** 额度行或提供商配置变化时先作废旧查询，窗口隐藏期间只记下待查状态。 */
  function watchUsageQuota(clear, read) {
    const store = usageStore
    let enabled = store.has('quota')
    const resume = () => {
      document.removeEventListener('visibilitychange', resume)
      if (!enabled || store !== usageStore) return
      if (document.visibilityState === 'hidden') document.addEventListener('visibilitychange', resume)
      else read()
    }
    const reset = () => {
      clear()
      resume()
    }
    const offQuota = store.subscribe(() => {
      const next = store.has('quota')
      if (next === enabled) return
      enabled = next
      reset()
    })
    const offProviders = usageCtx.remote?.$on?.('settings/document-updated', ns => {
      if (enabled && ns === 'llm-pi-ai') reset()
    })
    resume()
    return () => {
      offQuota()
      offProviders?.()
      document.removeEventListener('visibilitychange', resume)
    }
  }

  /** 接口整体失败只算一次，无法推断本次失败的套餐数。 */
  function usageNextBalance(previous, result) {
    if (!result?.failed) return result
    // 只保留随旧读数一同返回的故障。只有错误、没有读数的套餐不能代表此次查询结果。
    const problems = previous?.problems?.filter(problem => problem.stale) ?? []
    return { balances: [], gap: null, plans: [], ...previous, problems, failed: true }
  }

  function usageQuotaError(block) {
    const needsQueryTime = block.readings?.some(item => item.queriedAt == null)
    return needsQueryTime && block.queriedAt != null ? usageT('usage.quota.previous', { time: usageSnapshotTime(block.queriedAt) })
      : usageT('usage.quota.unavailable')
  }

  function usageCachedReadings(block) {
    if (!block.failed) return []
    return (block.readings ?? []).filter(item => item.queriedAt != null).map(item => ({
      id: item.id,
      label: usageT('usage.quota.reading', { name: usageQuotaName(item.id, item.name), time: usageSnapshotTime(item.queriedAt) }),
    }))
  }

  /**
   * 构成条和色块的第几段用什么颜色：第一段蓝色，其余用灰。
   * @param {number} index 第几段。
   * @returns {string} CSS 颜色。
   */
  function usageMarkColor(index) {
    return index === 0 ? 'var(--dwb-us-accent)' : `var(--dwb-us-g${Math.min(index, 6)})`
  }

  function UsageStack({ parts, label, empty = false }) {
    // 从第七种颜色开始本就相同，合并这些长尾段，明细清单及读屏名称仍保留全部条目。
    const segments = []
    for (const [index, part] of parts.entries()) {
      if (!(part.v > 0)) continue
      if (index > 6 && segments.at(-1)?.index >= 6) segments.at(-1).v += part.v
      else segments.push({ ...part, index })
    }
    return h('span', { className: `dwb-us-stack${empty ? ' dwb-us-stack-empty' : ''}`, role: 'img', 'aria-label': label },
      empty ? null : segments.map(part => h('i', {
        key: part.key,
        style: { flex: `${part.v} 1 0`, background: usageMarkColor(part.index) },
      })))
  }

  function UsageSwatch({ index }) {
    return h('i', { className: 'dwb-us-sw', style: { background: usageMarkColor(index) } })
  }

  /**
   * 每天一根的小柱：没有数据的日子留空，最后一根是今天。
   */
  function UsageBars({ values, width = 112, height = 18, last = 'var(--dwb-us-last)', median = null, stretch = false }) {
    const numbers = values.filter(value => value != null)
    const max = Math.max(...numbers, median ?? 0, 1e-9)
    const step = width / values.length
    const bar = Math.max(1.5, step - 1.5)
    const medianY = median != null && median > 0 ? height - median / max * (height - 1) : null
    return h('svg', { className: 'bars', width, height, viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: stretch ? 'none' : undefined, 'aria-hidden': true },
      values.map((value, index) => {
        if (value == null || value === 0) return null
        const barHeight = Math.max(1.5, value / max * (height - 1))
        return h('rect', {
          key: index,
          x: (index * step).toFixed(1),
          y: (height - barHeight).toFixed(1),
          width: bar.toFixed(1),
          height: barHeight.toFixed(1),
          rx: 0.5,
          style: { fill: index === values.length - 1 ? last : 'var(--dwb-us-bar)' },
        })
      }),
      medianY === null ? null : h('line', { x1: 0, x2: width, y1: medianY.toFixed(1), y2: medianY.toFixed(1), stroke: 'var(--dwb-us-g2)', strokeWidth: 1, strokeDasharray: '2 2' }))
  }

  /**
   * 用「 · 」隔开的说明行：每一项整体不拆开，只在分隔号处换行；单项比一行还长时用省略号截断，不撑出横向滚动条。
   * 用量页上所有这类行都用它写，不逐行打补丁。
   * @param {{text: string}} props 带「 · 」的一行文字。
   * @returns {object} 一串行内块，项和项之间是「 · 」。
   */
  function UsageDotted({ text }) {
    const items = String(text).split(' · ')
    return h(Fragment, null, items.flatMap((item, index) => [
      index === 0 ? null : ' · ',
      h('span', { key: index, className: 'dwb-us-item' }, item),
    ]))
  }

  function UsageStat({ value, label }) {
    return h('div', null, h('b', null, value), h('span', null, label))
  }

  function UsageQuotaRow({ item }) {
    const t = usageT
    // 百分比读不出来（接口状态正常但这个窗口没解析出数）是未知，不是 0%：写破折号，不画条。
    const known = typeof item.percent === 'number'
    const percent = known ? item.percent : 0
    const hot = known && percent >= USAGE_QUOTA_HOT_PERCENT
    const labelKey = USAGE_QUOTA_LABELS[item.key]
    return h('div', { className: 'dwb-us-q' },
      h('span', { className: 'dwb-us-tr' }, labelKey === undefined ? (item.name ?? item.key) : t(labelKey)),
      h('span', { className: 'dwb-us-qb' }, known ? h('i', { style: { width: `${Math.max(percent, 0.5).toFixed(1)}%`, background: hot ? 'var(--dwb-us-warn)' : 'var(--dwb-us-g1)' } }) : null),
      h('span', { className: `dwb-us-qv${hot ? ' hi' : ''}` }, known ? usageQuotaPercent(percent) : '—'),
      h('span', { className: 'dwb-us-n' }, usageResetTime(item.resetsAt)))
  }

  /** 左栏最下面的「余额与额度」：全是 0% 的套餐只写一行「未使用」，不画空条；读取失败的套餐是一行带错误色圆点的「读取失败」和原因，套餐名用正文颜色。 */
  function UsageBalance({ block }) {
    const t = usageT
    // 只有每个窗口都明确是 0% 才算没用过；有读不出来的窗口时照常列出各行。
    const idle = plan => plan.windows.every(item => item.percent === 0)
    return h('section', null,
      h('h5', null, t('usage.balance.title')),
      block.failed ? h('p', { role: 'status' }, usageQuotaError(block)) : null,
      block.balances.map((balance, index) => h('div', { className: 'dwb-us-kv', key: balance.currency },
        h('span', null, index === 0 ? t('usage.balance.deepseek') : null),
        h('b', null, usageBalanceText(balance)))),
      block.gap === null ? null : h(Fragment, null,
        h('div', { className: 'dwb-us-kv' },
          h('span', null, t('usage.balance.since', { day: usageLocalMonthDay(block.gap.since) })),
          h('b', null, usageMoney(block.gap.spend))),
        h('div', { className: 'dwb-us-kv' }, h('span', null, t('usage.balance.local')), h('b', null, usageMoney(block.gap.local))),
        usageMoney(block.gap.other) === usageMoney(0) ? null : h('div', { className: 'dwb-us-kv' }, h('span', null, t('usage.balance.other')), h('b', null, usageMoney(block.gap.other)))),
      block.plans.map(plan => (idle(plan)
        ? h('div', { className: 'dwb-us-kv', key: plan.id }, h('span', { className: 'dwb-us-tr' }, usageQuotaName(plan.id, plan.name)), h('b', null, t('usage.quota.idle')))
        : h(Fragment, { key: plan.id },
          h('div', { className: 'dwb-us-qh' }, usageQuotaName(plan.id, plan.name)),
          plan.windows.map(item => h(UsageQuotaRow, { key: item.key, item }))))),
      usageCachedReadings(block).map(item => h('p', { className: 'dwb-us-cap dwb-us-reading', key: item.id }, item.label)),
      block.problems.map(problem => h('div', { className: 'dwb-us-kv dwb-us-problem', key: problem.id },
        h('i', { className: 'dwb-us-dot', style: { background: 'var(--dwb-us-serious)' } }),
        h('span', { className: 'dwb-us-tr' }, usageQuotaName(problem.id, problem.name)),
        h('b', null, t(problem.stale ? 'usage.quota.failedStale' : 'usage.quota.failed', { state: t(`usage.quota.state.${problem.state}`), time: usageSnapshotTime(problem.queriedAt) })))))
  }

  /**
   * 左侧汇总：大数、构成条和六个计数跟着所选范围走，「全部」是累计。窄布局时范围标签放在最上面。
   * 这个范围里没有用量时四个比例写破折号，构成条是空的。
   */
  function UsageHead({ data, range, rate }) {
    const t = usageT
    const summary = usageRangeSummary(data, range)
    const flow = [
      { key: 'read', v: summary.rd, name: t('usage.flow.read') },
      { key: 'write', v: summary.wr, name: t('usage.flow.cacheWrite') },
      { key: 'input', v: summary.input, name: t('usage.flow.input') },
      { key: 'output', v: summary.out, name: t('usage.flow.output') },
    ]
    const flowTotal = summary.tokens
    const share = part => usagePercent(flowTotal === 0 ? null : part.v / flowTotal)
    // 金额各币种自己的数；有汇率时折成人民币，标题里写明汇率和参考汇率的日子。
    const missing = summary.priceMissing ?? []
    const cost = Object.keys(summary.money).length ? usageMoneyText(summary.money, rate) : missing.length ? t('usage.details.noPrice') : '—'
    const unpriced = missing.length > 0 ? t('usage.hero.unpriced', { n: missing.length }) : ''
    const caption = range === 'all'
      ? t('usage.hero.total', { day: data.life.first, cost })
      : t('usage.hero.range', { title: t(`usage.chart.title.${range}`), cost })
    return h('div', { className: 'dwb-us-head' },
      h('div', null,
        h('div', { className: 'dwb-us-hero' }, usageTokens(summary.tokens), ' ', h('span', null, t(summary.tokens === 1 ? 'usage.hero.singleUnit' : 'usage.hero.unit'))),
        h('div', { className: 'dwb-us-cap' }, h(UsageDotted, { text: caption }), unpriced && ' ', unpriced && h('span', { className: 'dwb-us-exclusion' }, unpriced))),
      h(UsageStack, { parts: flow, empty: flowTotal === 0, label: flow.map(part => `${part.name} ${share(part)}`).join(t('usage.list.parts')) }),
      h('div', { className: 'dwb-us-legend' }, flow.map((part, index) => h('span', { key: part.key }, h(UsageSwatch, { index }), `${part.name} ${share(part)}`))),
      h('div', { className: 'dwb-us-grid3' },
        h(UsageStat, { value: usageCount(summary.sessions), label: t('usage.stat.sessions') }),
        h(UsageStat, { value: usageCount(summary.turns), label: t('usage.stat.turns') }),
        h(UsageStat, { value: usageCount(summary.req), label: t('usage.stat.requests') }),
        h(UsageStat, { value: usageCount(summary.tools), label: t('usage.stat.tools') }),
        h(UsageStat, { value: usageCount(summary.comp), label: t('usage.stat.compactions') }),
        h(UsageStat, { value: usageCount(summary.retries), label: t('usage.stat.retries') })))
  }

  /** 接口已按 Token 降序排列。其余项先合计原值再格式化，构成条和清单共用同一组。 */
  function UsageShareList({ items, models = false }) {
    const t = usageT
    const rows = items.slice(0, 5).map((item, key) => ({ ...item, key, name: item.n ?? t('usage.models.unknown') }))
    if (items.length > rows.length) {
      const rest = items.slice(rows.length)
      rows.push({
        key: 'others',
        name: t('usage.others', { n: usageCount(rest.length) }),
        v: rest.reduce((sum, item) => sum + item.v, 0),
        p: rest.reduce((sum, item) => sum + item.p, 0),
      })
    }
    return h('section', null,
      h('h5', null, t(models ? 'usage.models' : 'usage.workspaces'), ' ', h('span', null, items.length)),
      models ? h(UsageStack, {
        parts: rows,
        label: rows.map(item => `${item.name} ${usagePercent(item.p)}`).join(' · '),
      }) : null,
      rows.map((item, index) => h('div', { className: models && item.key !== 'others' ? 'dwb-us-kv dwb-us-mono' : 'dwb-us-kv', key: item.key },
        models ? h(UsageSwatch, { index }) : null,
        h('span', { className: 'dwb-us-tr' }, item.name),
        h('b', null, usagePercent(item.p)))))
  }

  function UsageSide({ data, balance, range, rate }) {
    const t = usageT
    const { models, workspaces } = range === 'all' ? data : data.ranges[range]
    return h('aside', { className: 'dwb-us-side' },
      h(UsageHead, { data, range, rate }),
      models.length === 0 && workspaces.length === 0
        ? h('p', { className: 'dwb-us-cap' }, t('usage.range.empty'))
        : h(Fragment, null,
          h(UsageShareList, { items: models, models: true }),
          h(UsageShareList, { items: workspaces })),
      data.toolTab.length === 0 ? null : h('section', { className: 'dwb-us-tools' },
        h('h5', null, t('usage.tools'), ' ', h('span', null, data.toolN), ' ', h('span', null, t('usage.tools.note', { days: data.windowN }))),
        h('div', { className: 'dwb-us-tg th' },
          h('span', null),
          h('span', null, t('usage.tools.calls')),
          h('span', null, t('usage.tools.errors')),
          h('span', null, t('usage.tools.tokens'))),
        data.toolTab.map(tool => h('div', { className: 'dwb-us-tg', key: tool.name },
          h('span', { className: 'dwb-us-tr dwb-us-mono' }, tool.name),
          h('span', null, tool.calls),
          h('span', null, tool.calls > 0 ? tool.err : '—'),
          h('b', null, usageTokens(tool.tok)))),
        ),
      h(UsageProviderCost, { data, rate }),
      h(UsageContextCache, { data, rate }),
      balance === null ? null : h(UsageBalance, { block: balance }))
  }

  /**
   * 反常行下面那句说明。
   * @param {{key: string}} vital 这一行的指标。
   * @param {object} info 接口的 `todayInfo`。
   * @returns {string | null} 说明；这个指标没有可说的具体原因时是 null。
   */
  function usageVitalNote(vital, info) {
    const t = usageT
    if (vital.key === 'retry') {
      const why = usageCountList(info.why)
      const unfinished = info.errorTurns + info.abortedTurns
      return why === '' ? null : t('usage.vital.note.retry', { why, n: unfinished })
    }
    if (vital.key === 'ttft') {
      return info.ttft90 == null ? null : t('usage.vital.note.ttft', { n: info.ttftN, p90: info.ttft90.toFixed(1) })
    }
    if (vital.key === 'token') {
      return info.topTitle?.title == null ? null : t('usage.vital.note.token', { share: usagePercent(info.topTitle.share, 0), title: info.topTitle.title })
    }
    return null
  }

  function UsageMonitorRow({ vital, data, rate }) {
    const t = usageT
    const color = vital.key === 'retry' ? 'var(--dwb-us-serious)' : 'var(--dwb-us-warn)'
    const format = USAGE_VITAL_FORMAT[vital.key]
    const note = vital.anomaly ? usageVitalNote(vital, data.todayInfo) : null
    // 金额那一项各币种自己的数（有汇率时是人民币的一个数）；柱子没有汇率时每个币种一条并排。
    const cost = vital.key === 'c'
    // 有汇率时宿主给的是人民币的一个数；美元折算来的带「≈」。
    const converted = cost && rate != null ? vital.converted : null
    const series = usageMonitorSeries(vital.key, data.series[vital.key], vital, rate)
    const currencies = cost && rate == null ? Object.keys(vital.by ?? {}).sort(usageMoneyCompare) : []
    const readings = field => {
      if (field === 'x' && vital.observed === false) {
        const missing = data.todayInfo.priceMissing?.length ? t('usage.details.noPrice') : '—'
        return currencies.length < 2 ? missing : currencies.map(cur => h('span', { key: cur, className: 'dwb-us-currency' }, missing))
      }
      if (currencies.length === 0) {
        const approx = converted?.[field] === true
        return field === 'z' ? usageCostZ(vital) : usageCostText(vital[field], approx)
      }
      return currencies.map(cur => {
        const value = vital.by[cur][field] ?? vital[field]?.[cur]
        const text = field === 'z' ? usageCostZ({ by: { [cur]: { z: value } } }) : usageApiMoney(value, cur)
        return h('span', { key: cur, className: 'dwb-us-currency' }, text)
      })
    }
    return h('div', { className: `dwb-us-mr dwb-us-t-${usageVitalTone(vital.z)}${vital.anomaly ? ' hot' : ''}` },
      h('span', { className: 'ml' },
        vital.anomaly ? h('i', { className: 'dwb-us-dot', style: { background: color } }) : null,
        t(`usage.vital.${vital.key}`)),
      h('span', { className: 'dwb-us-n' }, cost ? readings('x') : vital.x == null ? '—' : format(vital.x)),
      h('span', { className: 'dwb-us-n m' }, cost ? readings('m') : vital.m == null ? '—' : format(vital.m)),
      h('span', { className: 'dwb-us-n z' }, cost ? readings('z') : usageZ(vital.z)),
      h('span', { className: 'sp' }, series.map(group => h('span', { key: group.key, className: 'dwb-us-ms' },
        series.length > 1 ? h('i', { className: 'dwb-us-mc', 'aria-hidden': 'true' }, group.key.slice(2) === 'USD' ? '$' : '¥') : null,
        h(UsageBars, { values: group.values, width: 240, stretch: true, median: group.median, last: vital.anomaly ? color : undefined })))),
      note === null ? null : h('p', null, note))
  }

  function UsageLever({ data, rate }) {
    const t = usageT
    // 金额各币种自己的数：没有汇率时每个币种一句，有汇率时折成人民币一句。
    const levers = usageMissLevers(data, rate)
    if (levers.length === 0) return null
    const approx = rate != null && data.missXMoney?.USD > 0 ? '≈ ' : ''
    const text = levers.map((lever) => {
      const values = { days: data.windowN, share: usagePercent(lever.share, 0), cost: `${approx}${usageApiMoney(lever.cost, lever.cur)}`, top: `${approx}${usageApiMoney(lever.top, lever.cur)}`, cur: t(`usage.cur.${lever.cur}`) }
      return lever.kind === 'wake'
        ? t(rate == null ? 'usage.lever.wakeIn' : 'usage.lever.wake', values)
        : t(rate == null ? 'usage.lever.reasonIn' : 'usage.lever.reason', { ...values, reason: t(`usage.miss.${lever.reason}`) })
    }).join(' ')
    return h('div', { className: 'dwb-us-lever' },
      h('i', { className: 'dwb-us-dot', style: { background: 'var(--dwb-us-accent)' } }),
      h('span', null, text))
  }

  /** 读不了的会话、读取失败的额度：当作异常，在监控表里各占一行（有才出现），只写个数；详细的原因在「余额与额度」里。 */
  function UsageFailureRow({ label, n }) {
    return h('div', { className: 'dwb-us-mr hot' },
      h('span', { className: 'ml' }, h('i', { className: 'dwb-us-dot', style: { background: 'var(--dwb-us-serious)' } }), label),
      h('span', { className: 'dwb-us-n' }, usageCount(n)),
      // 没有历史数据可算中位数和 z：都写破折号。
      h('span', { className: 'dwb-us-n m' }, '—'),
      h('span', { className: 'dwb-us-n z' }, '—'),
      h('span', { className: 'sp' }))
  }

  function UsageFailures({ unreadable, balance }) {
    const t = usageT
    return h(Fragment, null,
      unreadable > 0 ? h(UsageFailureRow, { label: t('usage.vital.unreadable'), n: unreadable }) : null,
      balance?.failed ? h(UsageFailureRow, { label: t('usage.quota.unavailable'), n: 1 })
        : balance?.problems?.length > 0 ? h(UsageFailureRow, { label: t('usage.vital.quotaFailed'), n: balance.problems.length }) : null)
  }

  function UsageMonitor({ data, sectionRef, rate, unreadable = 0, balance }) {
    const t = usageT
    return h('section', { className: 'dwb-us-sec', ref: sectionRef },
      h('header', { className: 'dwb-us-sh' }, h('h5', null, t('usage.monitor.title'))),
      h('div', { className: 'dwb-us-tb' },
        h('div', { className: 'dwb-us-mr dwb-us-mh' },
          h('span', { className: 'ml' }),
          h('span', { className: 'dwb-us-n' }, t('usage.monitor.today')),
          h('span', { className: 'dwb-us-n m' }, t('usage.monitor.median')),
          h('span', { className: 'dwb-us-n z' }, t('usage.monitor.z')),
          h('span', { className: 'sp' }, t('usage.monitor.series', { days: data.windowN }))),
        h(UsageFailures, { unreadable, balance }),
        usageVitalOrder(data.vitals).map(vital => h(UsageMonitorRow, { key: vital.key, vital, data, rate })),
        h(UsageLever, { data, rate })))
  }

  function UsageSessionCard({ session, rate }) {
    const t = usageT
    const name = session.deleted ? t('usage.sessions.deleted') : (session.title ?? t('usage.sessions.untitled'))
    const location = /^session-|^[0-9a-f]{8}-/.test(session.id) ? session.ws : `${session.id} · ${session.ws}`
    const parts = usageCompParts(session.comp)
    const partsTotal = parts.reduce((sum, part) => sum + part.v, 0) || 1
    const open = () => { usageCtx.uiWorkspace?.openSession(session.id) }
    const action = session.deleted ? {} : {
      type: 'button',
      'aria-label': [t('usage.sessions.open', { name }), session.ws, usageTokens(session.tokens) + ' Token', session.id].filter(Boolean).join(' · '),
      onClick: open,
    }
    return h(session.deleted ? 'article' : 'button', { className: 'dwb-us-card', ...action },
      h('span', { className: 'dwb-us-ct' }, h('b', { className: 'dwb-us-tr' }, name), h('strong', null, usageTokens(session.tokens))),
      h('span', { className: 'dwb-us-cs' },
        h('span', { className: 'dwb-us-tr' }, location),
        h('span', null, h(UsageDotted, { text: `${usagePercent(session.share)} · ${usageChargeText(t, session, rate)}` }))),
      h(UsageStack, { parts, label: parts.map(part => `${t(`usage.comp.${part.key}`)} ${usagePercent(part.v / partsTotal)}`).join(t('usage.list.parts')) }),
      h('span', { className: 'dwb-us-cm' },
        h('span', null, t('usage.sessions.requests', { n: session.req })),
        h('span', null, t('usage.sessions.turns', { n: session.turns })),
        h('span', null, t('usage.sessions.hit', { value: usagePercent(session.hit, 0) }))),
      h(UsageBars, { values: session.spark, width: 228, height: 18, stretch: true }))
  }

  function UsageSessions({ data, rate }) {
    const t = usageT
    // 会话集中度：有汇率时是人民币的一个数，没有时各币种自己的（带币种符号）。
    const gini = data.gini.cny != null ? data.gini.cny.toFixed(2) : Object.entries(data.gini.by).sort(([a], [b]) => usageMoneyCompare(a, b)).map(([cur, value]) => `${cur === 'USD' ? '$' : '¥'}${value.toFixed(2)}`).join(' · ')
    if (data.topSes.length === 0) return null
    return h('section', { className: 'dwb-us-sec' },
      h('header', { className: 'dwb-us-sh' },
        h('h5', null, t('usage.sessions.title')),
        h('span', { className: 'dwb-us-cap' }, t('usage.sessions.note', { days: data.windowN, n: data.sesN, gini: gini || '—' }))),
      h('div', { className: 'dwb-us-cards' }, data.topSes.map(session => h(UsageSessionCard, { key: session.id, session, rate }))))
  }

  function UsageProviderRow({ status, names, days }) {
    const t = usageT
    const name = usageProviderName(status.p, undefined, names)
    // 长窗口按相邻日期分段。图上取最严重的状态，名称保留每次故障的日期和类别。
    const ticks = status.ticks
    const step = Math.ceil(ticks.length / 31)
    const periods = []
    const descriptions = [t('usage.providers.aria', { name, days })]
    for (let i = 0; i < ticks.length; i += step) {
      const group = ticks.slice(i, i + step)
      const state = group.some(tick => tick.bad) ? 'bad' : group.some(tick => tick.f) ? 'warn' : group.some(tick => tick.n) ? 'ok' : 'off'
      const from = group[0].d, to = group.at(-1).d
      periods.push(h('i', { key: from, className: `dwb-us-${state}` }))
      descriptions.push(`${from === to ? from : from + ' – ' + to} ${t(`usage.providers.${state}`)}`)
      for (const tick of group) {
        if (tick.f && (step > 1 || tick.bad)) descriptions.push(`${tick.d} ${t('usage.providers.warn')}`)
        if (tick.bad && step > 1) descriptions.push(`${tick.d} ${t('usage.providers.bad')}`)
      }
    }
    const whyList = usageCountList(status.limitWhy)
    return h('div', { className: 'dwb-us-pr' },
      h('div', { className: 'dwb-us-pn' },
        h('b', { className: 'dwb-us-tr' }, name),
        h('span', null, t('usage.providers.requests', { n: usageCount(status.req) }))),
      h('div', { className: 'dwb-us-ticks', role: 'img', 'aria-label': descriptions.join(' · ') }, periods),
      h('div', { className: 'dwb-us-ps' },
        h('span', null, h('b', null, usagePercent(status.ok)), ' ', t('usage.providers.okRate')),
        h('span', null, h('b', null, status.ttft == null ? '—' : `${status.ttft.toFixed(2)} s`), ' ', t('usage.providers.ttft')),
        h('span', null, h('b', null, status.tps == null ? '—' : Math.round(status.tps)), ' tok/s')),
      status.fails > 0 || status.errorTurns > 0 ? h('p', { className: 'dwb-us-pd' },
        status.fails ? h('code', null, usageCountList(status.codes), ' ') : null,
        status.turnsAll ? t('usage.providers.failedTurns', { failed: status.errorTurns, total: status.turnsAll }) : null) : null,
      usageRateLimitUpstream(status) ? h('p', { className: 'dwb-us-pd' }, t('usage.providers.upstream'), h('code', null, whyList)) : null)
  }

  function UsageProviders({ data }) {
    const t = usageT
    if (data.status.length === 0) return null
    return h('section', { className: 'dwb-us-sec' },
      h('header', { className: 'dwb-us-sh' },
        h('h5', null, t('usage.providers.title'), ' ', h('span', { className: 'dwb-us-cap' }, t('usage.providers.range', { days: data.windowN }),
          data.windowN > 31 ? ' · ' + t('usage.providers.period', { days: Math.ceil(data.windowN / 31) }) : null)),
        h('span', { className: 'dwb-us-cap' }, t('usage.providers.basis')),
        h('span', { className: 'dwb-us-lg2' }, ['ok', 'warn', 'bad', 'off'].map(state => h('span', { key: state },
          h('i', { className: `dwb-us-k dwb-us-${state}` }),
          t(`usage.providers.${state}`))))),
      // 各行共用一套列（名称、状态条、成功率、首 Token 延迟、tok/s）：列宽按所有行里最宽的内容定，状态条吃剩下的，数字和单位不截断。
      h('div', { className: 'dwb-us-pv' }, data.status.map(status => h(UsageProviderRow, { key: status.p, status, names: usageProviderNames(data.providerNames), days: data.windowN }))))
  }

  function UsageMissPanel({ data, rate }) {
    const t = usageT
    const wake = data.wakeInfo
    return h('div', { className: 'dwb-us-pan dwb-us-pg-miss' },
      // 金额各币种自己的数；有汇率时折成人民币。
      h('h6', null, t('usage.miss.title'), ' ', h('b', null, usageMoneyText(data.missXMoney, rate))),
      data.missBy.map((row, index) => h('div', { className: `dwb-us-rw${index === 0 ? ' lead' : ''}`, key: row.why },
        h('span', { className: 'dwb-us-tr' }, t(`usage.miss.${row.why}`)),
        h('span', { className: 'dwb-us-n' }, t('usage.miss.count', { n: row.n })),
        h('span', { className: 'dwb-us-n' }, usageMoneyText(row.money, rate)))),
      wake.n > 0 ? h('p', { className: 'dwb-us-cap' }, t('usage.miss.wake', {
        n: wake.n,
        miss: wake.hit0,
        avg: wake.avgMoney == null ? '—' : usageMoneyText(wake.avgMoney, rate, 3),
        warm: data.warmInfo.avgMoney == null ? '—' : usageMoneyText(data.warmInfo.avgMoney, rate, 4),
      })) : null)
  }

  /** 「按请求间隔的缓存命中」里的一行：命中率中位数的条、百分比和样本量。中位数高于 50% 的条用灰，其余用蓝。 */
  function UsageHitRow({ label, hit, added = false }) {
    return h('div', { className: added ? 'dwb-us-gb added' : 'dwb-us-gb' },
      h('span', { className: 'dwb-us-tr' }, label),
      h('span', { className: 'dwb-us-gt' }, h('i', { style: {
        width: `${hit.p50 == null ? 0 : Math.max(hit.p50, 0.6).toFixed(1)}%`,
        background: hit.p50 > 50 ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-chart-messages)',
      } })),
      h('span', { className: 'dwb-us-n' }, hit.p50 == null ? '—' : `${hit.p50.toFixed(0)}%`),
      h('span', { className: 'dwb-us-n dwb-us-cap' }, `n = ${hit.n}`))
  }

  function UsageGapsPanel({ data }) {
    const t = usageT
    const life = usageCacheLifeMinutes(data.gaps)
    const gapText = (gap) => {
      const label = usageGapLabel(gap)
      const unit = t(`usage.gaps.${label.unit}`)
      if (label.kind === 'range') return t('usage.gaps.range', { a: label.a, b: label.b, unit })
      return t(`usage.gaps.${label.kind}`, { value: `${label.a} ${unit}` })
    }
    // 近 N 天没有添加过工具时，分隔线和这一行都不画。
    const afterTools = data.afterTools?.n > 0 ? data.afterTools : null
    return h('div', { className: 'dwb-us-pan dwb-us-pg-gaps' },
      h('h6', null, t('usage.gaps.title'), h('span', null, t('usage.gaps.tag'))),
      data.gaps.map(gap => h(UsageHitRow, { key: gap.fromSeconds, label: gapText(gap), hit: gap })),
      afterTools === null ? null : h(Fragment, null,
        h('div', { className: 'dwb-us-div' }),
        h(UsageHitRow, { label: t('usage.gaps.afterTools'), hit: afterTools, added: true })),
      life === null ? null : h('p', { className: 'dwb-us-cap' }, t('usage.gaps.life', { minutes: life })))
  }

  function UsageCompPanel({ data }) {
    const t = usageT
    const parts = usageCompParts(data.compT)
    const total = parts.reduce((sum, part) => sum + part.v, 0) || 1
    const nameOf = key => t(`usage.comp.${key}`)
    return h('div', { className: 'dwb-us-pan dwb-us-pg-comp' },
      h('h6', null, t('usage.comp.title'), h('span', null, t('usage.comp.tag'))),
      h(UsageStack, { parts, label: parts.map(part => `${nameOf(part.key)} ${usagePercent(part.v / total)}`).join(t('usage.list.parts')) }),
      parts.map((part, index) => h('div', { className: `dwb-us-rw${index === 0 ? ' lead' : ''}`, key: part.key },
        h(UsageSwatch, { index }),
        h('span', { className: 'dwb-us-tr' }, nameOf(part.key)),
        h('span', { className: 'dwb-us-n' }, usagePercent(part.v / total)))))
  }

  function usageRateText(t, record, today = record.day) {
    const day = record.date.slice(0, 4) === today?.slice(0, 4) ? usageMonthDay(record.date) : record.date
    return t('usage.pcost.rate', { rate: String(record.rate), day })
  }

  /**
   * 左栏「按提供方的费用」：每个提供方一行（名称和估算费用），下面一行写模型请求和 Token，它的模型缩进列在下面；没有价格的模型费用格写「未计价」。
   * 全页只用人民币：按这次概览带回的汇率记录折算，汇率和日期写在标题旁；没有可用记录时分币种显示。
   */
  function UsageProviderCost({ data, rate }) {
    const t = usageT
    const groups = usageApiCostGroups(data.apiCost, data.today)
    const record = data.rmb ?? null
    const rateText = record == null ? '' : usageRateText(t, record, data.today)
    if (groups.length === 0) return rateText && data.life.money?.USD > 0
      ? h('div', { className: 'dwb-us-cap' }, rateText) : null
    const money = (value, cur) => usageMoneyText({ [cur]: value }, rate)
    // 模型一行：名称和费用，下面小字写这个模型的模型请求和 Token。
    const modelRow = (key, item, cost) => h(Fragment, { key },
      h('div', { className: 'dwb-us-kv dwb-us-pc-m' }, h('span', { className: 'dwb-us-tr dwb-us-mono' }, item.model ?? t('usage.models.unknown')), h('b', null, cost)),
      h('div', { className: 'dwb-us-cap dwb-us-pc-m dwb-us-pc-v' }, h(UsageDotted, { text: t('usage.pcost.volume', { requests: usageCount(item.mainRequests), tokens: usageTokens(item.tokens.total) }) })))
    return h('section', null,
      h('h5', null,
        t('usage.pcost.title'), ' ',
        h('span', null, h(UsageDotted, { text: t('usage.pcost.range', { days: data.windowN }) + (record === null ? '' : ` · ${rateText}`) }))),
      groups.map((group) => {
        const key = group.provider ?? ''
        const name = usageProviderName(group.provider, t('usage.models.unknown'), usageProviderNames(data.providerNames))
        return h('div', { className: 'dwb-us-pc', key },
          h('div', { className: 'dwb-us-kv dwb-us-pc-h' },
            h('span', { className: 'dwb-us-tr' }, name),
            h('b', null, usageChargeText(t, group, rate))),
          h('div', { className: 'dwb-us-cap' }, h(UsageDotted, { text: t('usage.pcost.volume', { requests: usageCount(group.requests), tokens: usageTokens(group.tokens) }) })),
          group.models.map(item => modelRow(`${item.model}-${item.cur}`, item, money(item.cost, item.cur))),
          group.unpriced.map(item => modelRow(`u-${JSON.stringify(item.model)}`, item, t('usage.details.noPrice'))),
          group.free.map(note => h('div', { className: 'dwb-us-cap', key: note.model }, t('usage.apiCost.free', { model: note.model, until: usageMonthDay(note.freeUntil) }))))
      }))
  }

  /** 左栏「上下文与缓存」：上下文构成、按请求间隔的缓存命中、缓存未命中的额外费用，三块的数据都是近 N 天。 */
  function UsageContextCache({ data, rate }) {
    const t = usageT
    return h('section', null,
      h('h5', null, t('usage.ctxcache.title'), ' ', h('span', null, t('usage.ctxcache.range', { days: data.windowN }))),
      h('div', { className: 'dwb-us-cap' }, h(UsageDotted, { text: t('usage.ctxcache.summary', { n: usageCount(data.T.main), hit: usagePercent(data.T.hit), saved: usageMoneyText(data.T.savedMoney, rate) }) })),
      h(UsageCompPanel, { data }),
      h(UsageGapsPanel, { data }),
      h(UsageMissPanel, { data, rate }))
  }

  function UsageDistribution({ data, rate }) {
    const t = usageT
    const seconds = value => (value >= 100 ? `${usageCount(value)} s` : `${value.toFixed(2)} s`)
    const compare = Object.fromEntries(data.cmp.map(row => [row.label, row]))
    // 每轮费用：有汇率时是人民币的一行，没有时各币种自己一行（前 7 天、近 7 天也各比各的）。
    const turnCost = compare['turn-cost']
    // 折过美元的人民币数带「≈」（参考汇率是约数）；全是人民币的就是准数。
    const converted = rate != null && 'USD' in (data.quant.cost.by ?? {})
    const rmbMoney = value => `${converted ? '≈ ' : ''}${usageMoney(value, 3)}`
    const costRows = rate != null
      ? [['cost', t('usage.dist.cost'), data.quant.cost.cny, rmbMoney, turnCost]]
      : Object.keys({ ...data.quant.cost.by, ...turnCost?.by }).sort(usageMoneyCompare).map(cur => [`cost:${cur}`, t('usage.dist.costIn', { cur: t(`usage.cur.${cur}`) }), data.quant.cost.by[cur], value => usageApiMoney(value, cur, 3), turnCost?.by?.[cur]])
    const rows = [
      ['ctx', t('usage.dist.ctx'), data.quant.ctx, usageTokens, compare.context],
      ['out', t('usage.dist.out'), data.quant.out, usageCount],
      ['ttft', t('usage.dist.ttft'), data.quant.ttft, seconds, compare.ttft],
      ['tps', t('usage.dist.tps'), data.quant.tps, usageCount, compare.tps],
      ...costRows,
      ['steps', t('usage.dist.steps'), data.quant.steps, value => String(Math.round(value))],
    ]
    return h('section', { className: 'dwb-us-sec' },
      h('header', { className: 'dwb-us-sh' },
        h('h5', null, t('usage.dist.title')),
        h('span', { className: 'dwb-us-cap' }, t('usage.dist.note', { days: data.windowN }))),
      h('div', { className: 'dwb-us-scroll' },
        h('table', { className: 'dwb-us-tbl' },
          h('thead', null, h('tr', null,
            h('th', { className: 'tl' }),
            h('th', null, 'n'),
            h('th', null, 'p50'),
            h('th', null, 'p90'),
            h('th', null, 'p99'),
            h('th', null, t('usage.dist.max')),
            h('th', null, t('usage.dist.before')),
            h('th', null, t('usage.dist.recent')),
            h('th', null, 'p'))),
          h('tbody', null, rows.map(([key, label, stats, format, row]) => {
            const value = stat => (stats?.[stat] == null ? '—' : format(stats[stat]))
            const significant = row?.p != null && row.p < 0.05
            return h('tr', { key },
              h('td', { className: 'tl' }, label),
              h('td', null, stats == null ? '—' : usageCount(stats.n)),
              h('td', { className: 'hi' }, value('p50')),
              h('td', null, value('p90')),
              h('td', null, value('p99')),
              h('td', null, value('max')),
              h('td', null, row === undefined || row?.a == null ? '' : format(row.a)),
              h('td', null, row === undefined || row?.b == null ? '' : format(row.b)),
              h('td', { className: significant ? 'hi' : undefined }, usagePValue(row?.p)))
          })))))
  }

  function UsageMonths({ data, rate }) {
    const t = usageT
    if (data.months.length === 0) return null
    const max = Math.max(...data.months.flatMap(month => month.ws.map(workspace => workspace.tokens)), 1)
    return h('section', { className: 'dwb-us-sec' },
      h('header', { className: 'dwb-us-sh' }, h('h5', null, t('usage.months.title'))),
      h('div', { className: 'dwb-us-months' }, data.months.map((month) => {
        const events = [
          month.peak == null ? null : t('usage.months.peak', { day: usageMonthDay(month.peak), tokens: usageTokens(month.peakT) }),
          ...month.newModels.map(model => t('usage.months.newModel', { name: model.n, day: usageMonthDay(model.d) })),
          month.comp > 0 ? t('usage.months.compactions', { n: month.comp }) : null,
          month.retries > 0 ? t('usage.months.retries', { n: month.retries }) : null,
        ].filter(text => text !== null)
        return h('div', { className: 'dwb-us-mo', key: month.m },
          h('div', { className: 'dwb-us-mh2' },
            h('b', null, t('usage.months.label', { year: month.m.slice(0, 4), month: Number(month.m.slice(5)) })),
            h('span', { className: 'dwb-us-cap' }, h(UsageDotted, { text: t('usage.months.summary', {
              tokens: usageTokens(month.tokens),
              cost: usageChargeText(t, month, rate),
              requests: usageCount(month.req),
              sessions: month.ses,
              days: month.days,
            }) }))),
          month.ws.map(workspace => h('div', { className: 'dwb-us-mw', key: workspace.n ?? 'unknown-workspace' },
            h('span', { className: 'dwb-us-tr' }, workspace.n ?? t('usage.models.unknown')),
            h('span', { className: 'dwb-us-mb' }, h('i', { style: { width: `${Math.max(workspace.tokens / max * 100, 0.6).toFixed(1)}%` } })),
            h('span', { className: 'dwb-us-n' }, usageTokens(workspace.tokens)),
            h('span', { className: 'dwb-us-n dwb-us-cap' }, t('usage.months.requests', { n: usageCount(workspace.req) })))),
          h('div', { className: 'dwb-us-mev' }, events.map(text => h('span', { key: text }, h(UsageDotted, { text })))))
      })))
  }

  const usageIsPageActive = () => usageCtx.layout.panelInfo.getSnapshot().activePanelId === USAGE_PANEL_ID

  /** 完整明细共用表格；筛选、排序和展开只处理已经取得的数据。 */
  function UsageDetailTable({ data, view, rate, scope }) {
    const t = usageT
    const [search, setSearch] = useState(''), [sort, setSort] = useState(null), [selected, setSelected] = useState(null)
    const [page, setPage] = useState(0)
    const trigger = useRef(null)
    // 数据真正切换后再复位页码和展开行。读取失败时仍停在原组原页。
    React.useLayoutEffect(() => {
      setPage(0)
      setSelected(null)
      trigger.current = null
    }, [scope])
    const tools = view === 'tools'
    const list = data.breakdown?.[view] ?? []
    const nameOf = row => row.deleted ? t('usage.sessions.deleted') : view === 'providers' ? usageProviderName(row.name, t('usage.models.unknown'), usageProviderNames(data.providerNames)) : row.name ?? t(view === 'sessions' ? 'usage.sessions.untitled' : 'usage.models.unknown')
    const seconds = value => value == null ? '—' : `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })} s`
    const columns = tools ? [
      ['calls', 'usage.details.calls', usageCount], ['errors', 'usage.details.errors', usageCount], ['errorRate', 'usage.details.errorRate', usagePercent], ['tokens', 'usage.details.tokens', usageTokens], ['duration.p50', t('usage.details.durationPercentile', { p: 'p50' }), seconds], ['duration.p90', t('usage.details.durationPercentile', { p: 'p90' }), seconds], ['duration.p99', t('usage.details.durationPercentile', { p: 'p99' }), seconds],
    ] : [
      ['req', 'usage.details.requests', usageCount], ['tokens', 'usage.details.tokens', usageTokens], ['money', 'usage.details.cost', value => usageMoneyText(value, rate)], ['hit', 'usage.details.hit', usagePercent], ['ttft.p50', t('usage.details.ttftPercentile', { p: 'p50' }), seconds], ['ttft.p90', t('usage.details.ttftPercentile', { p: 'p90' }), seconds], ...(view === 'providers' ? [['retries', 'usage.details.retries', usageCount], ['errors', 'usage.details.errors', usageCount]] : []),
    ]
    columns.push(['z', t('usage.details.z', { days: data.baselineDays }), usageZ])
    const value = (row, key) => key.split('.').reduce((v, k) => v?.[k], row)
    const query = search.trim().toLocaleLowerCase()
    const rows = list.filter(row => `${nameOf(row)} ${row.name ?? ''} ${row.ws ?? ''} ${row.preset ?? ''}`.toLocaleLowerCase().includes(query))
    // 金额各币种自己的数：没有汇率时不同币种的数没法比大小，这一列不能排；有汇率时按人民币排。
    const sortable = key => key !== 'money' || rate != null
    // 正按费用排着时汇率没了（表开着的时候过了日子再刷新）：这一列不能排了，排序就停下、清掉，不按只剩人民币的数悄悄排；和图那边指标不在了回到 token 一样，汇率回来也不自己回来。
    const activeSort = sortable(sort) ? sort : null
    useEffect(() => { if (sort !== null && activeSort === null) setSort(null) }, [sort, activeSort])
    const sortValue = (row, key) => (key === 'money' ? (Object.keys(row.money ?? {}).length ? moneyToCny(row.money, rate) : null) : value(row, key))
    if (activeSort) rows.sort((a, b) => (sortValue(b, activeSort) ?? -Infinity) - (sortValue(a, activeSort) ?? -Infinity))
    // 展开的是哪一行按行的标识记（会话是 id，其余维度的 name 就是分组键）：刷新后行换成新对象照样展开，那一行没了才收起。
    const rowKey = row => row.id ?? row.name
    const pageSize = 50
    const pages = Math.ceil(rows.length / pageSize)
    const current = Math.max(0, Math.min(page, pages - 1))
    const visibleRows = rows.slice(current * pageSize, (current + 1) * pageSize)
    const selectedRow = selected === null ? undefined : visibleRows.find(row => rowKey(row) === selected.key)
    useEffect(() => {
      if (selected !== null && !selectedRow) {
        trigger.current = null
        setSelected(null)
      }
    }, [selected, selectedRow])
    const close = () => { setSelected(null); trigger.current?.focus() }
    const changePage = next => { setSelected(null); setPage(next) }
    return h('section', { className: 'dwb-us-details', onKeyDown: event => { if (event.key === 'Escape' && selectedRow) { event.stopPropagation(); close() } } },
      h('div', { className: 'dwb-us-detail-controls' },
        h('span', { className: 'dwb-us-cap', role: 'status' }, t('usage.details.summary', { days: data.windowN, n: rows.length })),
        pages > 1 ? h('div', { className: 'dwb-us-pagination' },
          h('button', { type: 'button', disabled: current === 0, onClick: () => changePage(current - 1) }, t('usage.details.previous')),
          h('span', { role: 'status' }, `${current + 1} / ${pages}`),
          h('button', { type: 'button', disabled: current + 1 === pages, onClick: () => changePage(current + 1) }, t('usage.details.next'))) : null,
        h('input', { type: 'search', value: search, 'aria-label': t('usage.details.search'), placeholder: t('usage.details.search'), onChange: event => { setSearch(event.target.value); setPage(0) } })),
      rows.length === 0 ? h('p', { role: 'status' }, query && list.length ? t('usage.details.empty') : t('usage.details.noRecords', { days: data.windowN })) : h('div', { className: 'dwb-us-tablewrap', tabIndex: 0, role: 'region', 'aria-label': t(`usage.tabs.${view}`) },
        h('table', { className: 'dwb-us-detail-table' },
          h('thead', null, h('tr', null, h('th', null, t('usage.details.name')), ...columns.map(([key, label]) => h('th', { key, 'aria-sort': sortable(key) ? (activeSort === key ? 'descending' : 'none') : undefined },
            sortable(key) ? h('button', { type: 'button', onClick: () => { setSort(sort === key ? null : key); setPage(0) } }, label.startsWith('usage.') ? t(label) : label, activeSort === key ? h(ui.IconChevronDownOutlineRegular) : null) : (label.startsWith('usage.') ? t(label) : label))))),
          h('tbody', null, visibleRows.map((row, index) => {
            const expanded = selectedRow === row
            return h(Fragment, { key: rowKey(row) ?? index },
              h('tr', { className: row.anomaly ? 'hot' : undefined },
                h('td', null, h('button', {
                  type: 'button', className: 'dwb-us-detail-name', 'aria-expanded': expanded,
                  onClick: event => { trigger.current = event.currentTarget; setSelected(expanded ? null : { key: rowKey(row) }) },
                }, h(expanded ? ui.IconChevronUpOutlineRegular : ui.IconChevronDownOutlineRegular), h('span', null, nameOf(row))),
                row.ws ? h('small', null, row.ws) : null,
                row.anomaly ? h('small', { className: 'dwb-us-detail-alert' }, t('usage.details.abnormalBaseline', { value: usageTokens(row.todayTokens), median: usageTokens(row.median) })) : null),
                ...columns.map(([key, , format]) => h('td', { key }, key === 'money' ? usageChargeText(t, row, rate) : format(value(row, key))))),
              expanded ? h('tr', null, h('td', { className: 'dwb-us-inline', colSpan: columns.length + 1 },
                h(UsageDetailExpansion, { selectedRow, tools, nameOf, seconds, close }))) : null)
          })))))
  }

  function UsageDetailExpansion({ selectedRow, tools, nameOf, seconds, close }) {
    const t = usageT
    const distributions = tools ? [['result', selectedRow.result, usageTokens], ['duration', selectedRow.duration, seconds]] : [['ttft', selectedRow.ttft, seconds], ['tps', selectedRow.tps, value => value == null ? '—' : usageCount(value)], ['context', selectedRow.context, usageTokens], ['output', selectedRow.output, usageTokens]]
    return h('section', { className: 'dwb-us-detail-expanded' },
        h('header', null, h('h5', null, nameOf(selectedRow)), h('button', { type: 'button', 'aria-label': t('usage.details.close'), onClick: close }, h(ui.IconCloseOutlineRegular))),
        h('p', { className: 'dwb-us-cap' }, t('usage.details.today', { value: usageTokens(selectedRow.todayTokens), median: usageTokens(selectedRow.median), days: selectedRow.baselineN })),
        h('div', { className: 'dwb-us-tablewrap' }, h('table', { className: 'dwb-us-detail-table' },
          h('thead', null, h('tr', null, h('th', null, t('usage.details.distribution')), h('th', null, t('usage.details.samples')), ...['p50', 'p90', 'p99'].map(x => h('th', { key: x }, x)))),
          h('tbody', null, distributions.map(([key, stats, format]) => h('tr', { key }, h('td', null, t(`usage.details.${key}`)), h('td', null, stats?.n ?? '—'), ...['p50', 'p90', 'p99'].map(x => h('td', { key: x }, stats?.[x] == null ? '—' : format(stats[x])))))))),
        selectedRow.reasons && Object.keys(selectedRow.reasons).length ? h('p', { className: 'dwb-us-cap' }, Object.entries(selectedRow.reasons).map(([code, n]) => `${code}: ${n}`).join(' · ')) : null)
  }

  /** 金额和汇率提示都要与当前概览一致。 */
  function sameUsageRate(a, b) {
    return a?.rate === b?.rate && a?.day === b?.day && a?.date === b?.date
  }

  /**
   * 页面入口。数字按范围分别存着，切回看过的范围不再读接口；刷新时扔掉别的范围，只重读当前的。
   */
  function UsagePage() {
    const t = usageT
    const [scope, setScope] = useState('all')
    const [view, setView] = useState('overview')
    const [range, setRange] = useState(usageStoredRange)
    // 全页只用人民币：每次读概览都带 rmb=1，宿主自动查询并缓存汇率，无可用记录时分币种显示。
    const clearPick = useRef(null)
    const [byScope, setByScope] = useState({})
    const [loading, setLoading] = useState(true)
    const [failedScope, setFailedScope] = useState(null)
    const [balance, setBalance] = useState(null)
    const shown = useRef(undefined)
    const ticket = useRef(0)
    const alive = useRef(true)
    const monitorRef = useRef(null), jumpToMonitor = useRef(false)
    useEffect(() => {
      if (view === 'overview' && jumpToMonitor.current) { jumpToMonitor.current = false; monitorRef.current?.scrollIntoView({ block: 'start' }) }
    }, [view])
    const load = useCallback(async (target) => {
      const mine = ++ticket.current
      setScope(target)
      setLoading(true)
      setFailedScope(null)
      try {
        const data = await usageFetchJson(`${USAGE_OVERVIEW_PATH}?group=${target}&rmb=1`)
        // 过期响应直接丢弃，避免覆盖较新的汇率缓存或侧栏卡片数据。
        if (!alive.current || mine !== ticket.current) return
        // 以实际计价的概览为准。汇率请求本身成功还不能更新侧栏共用的记录。
        const previousRate = usageRmbToday()
        const changedRate = !sameUsageRate(previousRate, data.rmb)
        if (changedRate || previousRate?.fetchedAt !== data.rmb?.fetchedAt) usageRmbSet(data.rmb ?? null)
        if (target === 'all') usageCardSink?.(data)
        else if (changedRate) usageCardSink?.(null)
        setByScope(current => {
          const compatible = Object.entries(current).filter(([, item]) => item.today === data.today && item.todayStart === data.todayStart && sameUsageRate(item.rmb, data.rmb))
          return { ...Object.fromEntries(compatible), [target]: data }
        })
        setLoading(false)
      } catch {
        // 读失败时留着已有的数字，页面上给出重试。
        if (alive.current && mine === ticket.current) {
          setLoading(false)
          setFailedScope(target)
          const previous = shown.current?.scope ?? target
          setScope(previous)
        }
      }
    }, [])
    const balanceTicket = useRef(0)
    const loadBalance = useCallback(async (fresh) => {
      const mine = ++balanceTicket.current
      const current = () => alive.current && mine === balanceTicket.current
      const block = await usageFetchBalance(fresh, current)
      if (current()) setBalance(previous => usageNextBalance(previous, block))
    }, [])
    useEffect(() => {
      alive.current = true
      if (usageStore?.has('model-settings')) {
        void fetch('api/dsh-workbench.model-capabilities/open', { method: 'POST', credentials: 'same-origin' }).catch(() => {})
      }
      void load('all')
      const off = watchUsageQuota(() => {
        balanceTicket.current++
        setBalance(null)
      }, () => { void loadBalance(false) })
      return () => { alive.current = false; off() }
    }, [load, loadBalance])
    const choose = (next) => {
      setScope(next)
      if (!Object.hasOwn(byScope, next) || !usageSameDay(byScope[next], Date.now())) {
        setByScope(current => Object.fromEntries(Object.entries(current).filter(([key]) => key !== next)))
        void load(next)
      }
      else {
        ticket.current++
        setLoading(false)
        setFailedScope(null)
      }
    }
    const chooseRange = (next) => {
      clearPick.current?.()
      setRange(next)
      usageStoreRange(next)
    }
    const refresh = () => {
      setByScope(current => (!Object.hasOwn(current, scope) ? {} : { [scope]: current[scope] }))
      void load(scope)
      void loadBalance(true)
    }
    if (Object.hasOwn(byScope, scope)) shown.current = { scope, data: byScope[scope] }
    const data = shown.current?.data
    const displayedScope = shown.current?.scope
    // 页面上各处的金额按这次概览带回的汇率记录折算（没有就分币种）。
    const rate = data?.rmb?.rate ?? null
    if (data === undefined) {
      return h('div', { className: 'dwb-us-page' },
        h('div', { className: 'dwb-us-pg' },
          h('div', { className: 'dwb-us-top' }, h('h4', null, t('usage.title'))),
          failedScope !== null
            ? h('div', { className: 'dwb-us-state' },
              h('span', null, t('usage.error')),
              h(ui.Button, { variant: 'outline', size: 'sm', onClick: () => { void load(failedScope) } }, t('usage.retry')))
            : h('div', { className: 'dwb-us-state' }, t('usage.loading'))))
    }
    const unreadable = data.unreadable ?? 0
    const base = usageVerdict(data.vitals)
    // 读不了的会话算一项异常（监控表里有一行「会话读取失败」）；额度读取失败的套餐每个一项（监控表里有一行「额度读取失败」）。
    // 画红点的套餐（读取失败，含显示旧数据的）每个算一项异常。
    const quotaFailed = balance?.failed ? 1 : balance?.problems?.length ?? 0
    const verdict = unreadable > 0 || quotaFailed > 0 ? { ...base, bad: base.bad + (unreadable > 0 ? 1 : 0) + quotaFailed, serious: true } : base
    const scopes = data.groupsAvailable.filter(group => group.id === 'all' || group.sessions > 0)
    const empty = !(data.life.hasRecords ?? (data.life.tokens || data.life.tools || data.life.req || data.life.retries || data.life.comp))
    return h('div', { className: 'dwb-us-page' },
      h('div', { className: 'dwb-us-pg' },
        h('div', { className: 'dwb-us-top' },
          h('h4', null, t('usage.title')),
          h('span', { className: 'dwb-us-grow' }),
          empty && unreadable === 0 && quotaFailed === 0 ? null : h('button', {
            type: 'button',
            className: 'dwb-us-verdict',
            onClick: () => { if (view === 'overview') monitorRef.current?.scrollIntoView({ block: 'start' }); else { jumpToMonitor.current = true; setView('overview') } },
          },
          verdict.bad > 0 ? h(Fragment, null,
            h('i', { className: 'dwb-us-dot', style: { background: verdict.serious ? 'var(--dwb-us-serious)' : 'var(--dwb-us-warn)' } }),
            h('b', null, t('usage.verdict.bad', { n: verdict.bad })),
            verdict.ok ? ' · ' : null) : null,
          verdict.ok ? t('usage.verdict.ok', { n: verdict.ok }) : verdict.bad ? null : t('usage.verdict.insufficient')),
          scopes.length > 2 ? h(UsageSegment, {
            id: 'dwb-us-scope',
            panelId: 'dwb-us-body',
            label: t('usage.scope'),
            value: displayedScope,
            onChange: choose,
            options: scopes.map(group => ({ value: group.id, label: ['all', 'whale', 'other'].includes(group.id) ? t(`usage.scope.${group.id}`) : group.id })),
          }) : null,
          h('button', { type: 'button', className: 'dwb-us-refresh', 'aria-label': t('usage.refresh'), disabled: loading, onClick: refresh },
            h(ui.IconRefreshOutlineRegular, null),
            h('span', null, loading ? t('usage.loading') : data.nowHm))),
        h('div', { className: 'dwb-us-views-scroll' }, h(UsageSegment, { id: 'dwb-us-views', panelId: 'dwb-us-view-body', label: t('usage.tabs'), value: view, onChange: setView, options: ['overview', 'sessions', 'models', 'tools', 'providers'].map(value => ({ value, label: t(`usage.tabs.${value}`) })) })),
        view === 'overview' && !empty ? h('div', { className: 'dwb-us-rangebar' },
          h(UsageRangeTabs, { t, id: 'dwb-us-range', value: range, onChange: chooseRange, className: 'dwb-us-seg-range' }),
          null) : null,
        failedScope !== null ? h('div', { className: 'dwb-us-cap' },
          t('usage.error'), ' ',
          h(ui.Button, { variant: 'outline', size: 'sm', onClick: () => { void load(failedScope) } }, t('usage.retry'))) : null,
        h('div', { id: 'dwb-us-body', ...(scopes.length > 2 ? { role: 'tabpanel', 'aria-labelledby': `dwb-us-scope-${displayedScope}` } : {}) },
        h('div', { id: 'dwb-us-view-body', role: 'tabpanel', 'aria-labelledby': `dwb-us-views-${view}` },
          view !== 'overview' ? h(UsageDetailTable, { key: view, data, view, rate, scope: displayedScope }) : empty
            ? h(Fragment, null,
              h('div', { className: 'dwb-us-state' }, h('b', null, t('usage.empty.title'))),
              balance === null ? null : h(UsageBalance, { block: balance }),
              // 全部会话都读不了时没有别的数据，监控里仍要有「会话读取失败」这一行。
              unreadable > 0 || quotaFailed > 0 ? h('section', { className: 'dwb-us-sec', ref: monitorRef },
                h('header', { className: 'dwb-us-sh' }, h('h5', null, t('usage.monitor.title'))),
                h('div', { className: 'dwb-us-tb' },
                  h(UsageFailures, { unreadable, balance }))) : null)
            : h('div', { className: 'dwb-us-cols' },
            h(UsageSide, { data, balance, range, rate }),
            h('main', { className: 'dwb-us-main' },
              h(UsageCharts, { data, t, range, clearRef: clearPick, isPageActive: usageIsPageActive }),
              h(UsageMonitor, { data, sectionRef: monitorRef, rate, unreadable, balance }),
              h(UsageSessions, { data, rate }),
              h(UsageProviders, { data }),
              h(UsageDistribution, { data, rate }),
              h(UsageMonths, { data, rate })))))))
  }

  /** 卡片常驻的记录在这台机器上，读不到时不常驻。 */
  function usageCardLoadPinned() {
    try {
      return window.localStorage.getItem(USAGE_CARD_PINNED_KEY) === '1'
    } catch {
      // 存储被禁用时（隐私模式）localStorage 会抛错，不常驻是默认样子。
      return false
    }
  }

  function usageCardSavePinned(pinned) {
    try {
      window.localStorage.setItem(USAGE_CARD_PINNED_KEY, pinned ? '1' : '0')
    } catch {
      // 存储被禁用时这次会话里照样能常驻，只是下次不记得。
    }
  }

  /**
   * 展开后那几行的文字和数字。每行只写一个短的值、不换行；细节放进 tip，悬停时显示，也进卡片的无障碍名称。
   * @param {{today: object | null, extra: {block: object | null} | null, period: {peak: boolean, until: number | null} | undefined, queried: string | undefined}} facts 卡片的数据。
   * @returns {Array<{key: string, label: string, value?: string, parts?: Array<{text: string, tone?: string}>, tone?: string, gap?: boolean, tip?: string}>} 每行一个对象；parts 是额度的两个百分比，各自带颜色。
   */
  function usageCardRows({ today, extra, period, queried }) {
    const t = usageT
    const rows = []
    // 金额各币种自己的数；概览有汇率时折成人民币，提示里写明汇率和参考汇率的日子。
    const rate = today?.rmb?.rate ?? null
    if (today !== null) {
      if (today.bad > 0) {
        const names = today.anomalies.map(key => t(`usage.vital.${key}`)).join(t('usage.list.items'))
        rows.push({ key: 'bad', label: t('usage.card.deviations', { n: today.bad }), tone: 'warn', tip: today.baselineDays === null ? names : t('usage.card.badTip', { names, days: today.baselineDays }) })
      }
      rows.push({ key: 'requests', label: t('usage.card.requests'), value: usageCount(today.requests) })
      rows.push({ key: 'hit', label: t('usage.vital.hit'), value: today.hit === null ? '—' : `${Math.round(today.hit)}%` })
      // 卡片的一行只放金额，提示列出所有未计价模型。
      const money = typeof today.cost === 'number' ? { CNY: today.cost } : today.cost ?? {}
      const priced = (today.pricedRequests ?? Object.keys(money).length) > 0
      const unpriced = (today.unpricedRequests ?? today.priceMissing.length) > 0
      const tip = [
        unpriced ? t('usage.card.priceMissingTip', { models: today.priceMissing.map(model => model ?? t('usage.models.unknown')).join(t('usage.list.items')) }) : null,
        today.rmb ? usageRateText(t, today.rmb, today.day) : null,
      ].filter(text => text !== null).join('\n')
      rows.push({
        key: 'cost', label: t('usage.card.cost'),
        value: priced ? usageMoneyText(money, rate) : unpriced ? t('usage.details.noPrice') : '—',
        ...(tip === '' ? {} : { tip }),
      })
    }
    const block = extra?.block ?? null
    if (block !== null) {
      let gap = true
      const add = row => { rows.push({ ...row, gap }); gap = false }
      if (block.failed) add({ key: 'quota-error', label: usageQuotaError(block), tip: usageQuotaError(block) })
      block.balances.forEach((balance, index) => {
        add({ key: `balance-${balance.currency}`, label: index === 0 ? t('usage.balance.deepseek') : balance.currency, value: usageBalanceText(balance) })
      })
      const official = today?.official
      if (block.balances.length && (official?.pricedRequests || official?.unpricedRequests)) {
        add({ key: 'official', label: t('usage.card.official'), value: usageChargeText(t, official, rate) })
      }
      if (block.balances.length > 0 && period?.until > Date.now()) {
        const time = usageResetTime(new Date(period.until).toISOString())
        add({ key: 'peak', label: t(period.peak ? 'usage.card.peak' : 'usage.card.offPeak', { time }) })
      }
      const plans = usageCardPlans(block.plans)
      if (plans.length > 0) {
        rows.push({ key: 'quota', label: t('usage.card.quota'), value: `${t('usage.quota.5h')} · ${t('usage.quota.week')}`, tone: 'legend', gap: true })
        gap = false
      }
      for (const plan of plans) add(usageCardPlanRow(plan))
      for (const { id, label } of usageCachedReadings(block)) {
        if (id === 'deepseek-official' || plans.some(plan => plan.id === id)) add({ key: `reading-${id}`, label, tip: label })
      }
      for (const problem of block.problems) {
        const label = t(problem.stale ? 'usage.card.stale' : 'usage.card.problem', { name: usageQuotaName(problem.id, problem.name), state: t(`usage.quota.state.${problem.state}`), time: usageSnapshotTime(problem.queriedAt) })
        // 一行放不下时末尾是省略号，整句在提示里。
        add({ key: `problem-${problem.id}`, label, tip: label })
      }
    }
    if (queried !== undefined) rows.push({ key: 'queried', label: t('usage.balance.queried', { time: queried }), gap: true })
    return rows
  }

  /**
   * 额度的一行：两个百分比依次是 5 小时和本周（没有的窗口写「—」），到 75% 橙色、到 100% 红色；提示写全名和每个窗口的百分比（到 100% 写「已用尽」）、重置时间。
   * @param {{id: string, name: string, h5?: {percent: number, resetsAt?: string}, week?: {percent: number, resetsAt?: string}}} plan usageCardPlans 的一项。
   * @returns {{key: string, label: string, parts: Array<{text: string, tone?: string}>, tip: string}} 这一行。
   */
  function usageCardPlanRow(plan) {
    const t = usageT
    const part = item => (item === undefined ? { text: '—' }
      : { text: usageQuotaPercent(item.percent), ...(item.percent >= 100 ? { tone: 'serious' } : item.percent >= USAGE_QUOTA_HOT_PERCENT ? { tone: 'warn' } : {}) })
    const line = (key, item) => {
      if (item === undefined) return []
      const full = item.percent >= 100, time = usageResetTime(item.resetsAt)
      const copy = full ? (time ? 'usage.card.windowFull' : 'usage.card.windowFullNoReset') : (time ? 'usage.card.window' : 'usage.card.windowNoReset')
      return [t(copy, { window: t(USAGE_QUOTA_LABELS[key]), percent: usageQuotaPercent(item.percent), time })]
    }
    const name = usageQuotaName(plan.id, plan.name)
    return { key: `plan-${plan.id}`, label: name, parts: [part(plan.h5), part(plan.week)], tip: [name, ...line('5h', plan.h5), ...line('week', plan.week)].join('\n') }
  }

  /**
   * 卡片展开后的一行。有 tip 时用 DSH 的 ui.Tooltip 悬停显示：细节只用提示，不用卡片，也没有可点的东西。
   * @param {{row: {label: string, value?: string, parts?: Array<{text: string, tone?: string}>, tone?: string, gap?: boolean, tip?: string}}} props usageCardRows 的一行。
   * @returns {object} 这一行。
   */
  function UsageCardRow({ row }) {
    const value = row.parts !== undefined
      ? h('b', null, row.parts.flatMap((part, index) => [...(index > 0 ? [' · '] : []), h('span', { key: index, 'data-tone': part.tone }, part.text)]))
      : row.value === undefined ? null : h('b', null, row.value)
    const line = h('div', {
      className: 'dwb-us-glance-row',
      'data-tone': row.tone,
      'data-gap': row.gap ? 'true' : undefined,
    }, h('span', null, row.label), value)
    return row.tip === undefined ? line : h(ui.Tooltip, { label: row.tip, delayMs: USAGE_CARD_TIP_DELAY_MS }, line)
  }

  /**
   * 侧边栏底部的速览卡片，也是用量主页唯一的入口。默认一行今日用量；鼠标停上去展开，移开收回；右边的按钮让它常驻，
   * 再点一下、按 Esc 收回，收回后鼠标移开之前不再因为悬停展开。点卡片打开用量主页，已经打开时回到会话。
   * 没有定时器：挂载、窗口回到前台、有会话结束、展开时才考虑读，判断见 usageCardShouldRead。悬停展开的延迟也由 CSS 动画做，
   * 动画开始（鼠标真的停住了）才读。余额只在展开时读，宿主有 5 分钟缓存。
   * @param {{wide: boolean}} props 侧边栏是不是展开状态；收成图标栏时只留一个图标入口，不读数据。
   * @returns {object} 卡片。
   */
  function UsageCard({ wide }) {
    const t = usageT
    const [pinned, setPinned] = useState(usageCardLoadPinned)
    const [hover, setHover] = useState(false)
    const [quiet, setQuiet] = useState(false)
    const [overview, setOverview] = useState(null)
    const [extra, setExtra] = useState(null)
    const subscribePanel = useCallback(listener => usageCtx.layout.panelInfo.subscribe(listener), [])
    const active = React.useSyncExternalStore(subscribePanel, () => usageCtx.layout.panelInfo.getSnapshot().activePanelId === USAGE_PANEL_ID)
    const open = pinned || (hover && !quiet)
    const sync = useRef({ readAt: null, attemptedAt: null, extraAt: null, extraRevision: 0, revision: 0, dirty: false, busy: false, open, hover: false, alive: false })
    sync.current.open = open
    const readExtra = useCallback(async (force) => {
      const state = sync.current
      if (!usageStore.has('quota') || document.visibilityState === 'hidden') return
      const now = Date.now()
      if (!force && state.extraAt !== null && now - state.extraAt < USAGE_CARD_MIN_GAP_MS) return
      state.extraAt = now
      const revision = ++state.extraRevision
      const block = await usageFetchBalance(false)
      if (state.alive && revision === state.extraRevision) setExtra(previous => ({ block: usageNextBalance(previous?.block, block) }))
    }, [])
    const read = useCallback(async () => {
      const state = sync.current
      if (state.busy) return
      const revision = ++state.revision
      state.attemptedAt = Date.now()
      state.busy = true
      if (state.open && state.alive) void readExtra(true)
      state.dirty = false
      try {
        const data = await usageFetchJson(`${USAGE_OVERVIEW_PATH}?group=all&rmb=1`)
        if (state.alive && state.revision === revision) {
          state.readAt = Date.now()
          state.snapshot = data
          setOverview(data)
        }
      } catch {
        // 读失败时留着上次的数字，窗口下次回到前台再读。
        if (state.revision === revision) state.dirty = true
      }
      if (state.revision === revision) state.busy = false
    }, [readExtra])
    const consider = useCallback((manual) => {
      const state = sync.current
      const focused = document.visibilityState === 'visible' && document.hasFocus()
      if (usageCardShouldRead({ ...state, focused, manual: manual === true, now: Date.now() })) void read()
    }, [read])
    const collapse = useCallback(() => {
      usageCardSavePinned(false)
      setPinned(false)
      setQuiet(sync.current.hover)
    }, [])
    useEffect(() => {
      const state = sync.current
      if (!wide) {
        // 图标栏不订阅会话和提供商，恢复宽栏时按间隔补读。
        state.dirty = true
        state.extraAt = null
        setExtra(null)
        return
      }
      state.alive = true
      const status = usageCtx.uiSession.sessionStatus
      let before = status.getSnapshot()
      const offStatus = status.subscribe(() => {
        const after = status.getSnapshot()
        const finished = usageSessionFinished(before, after)
        before = after
        if (finished) {
          state.dirty = true
          consider()
        }
      })
      const onKey = event => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        const action = usageCardEscapeAction({
          open: state.open,
          pageActive: usageIsPageActive(),
          hovering: state.hover,
          typing: usageCardTyping(event.target),
          blocked: document.querySelector('[role="dialog"],[role="menu"],[role="listbox"]') !== null,
        })
        if (action === 'collapse') collapse()
        else if (action === 'close-page') usageCtx.layout.selectPanel(null)
      }
      window.addEventListener('focus', consider)
      document.addEventListener('visibilitychange', consider)
      document.addEventListener('keydown', onKey)
      usageCardSink = data => {
        state.revision++
        state.busy = false
        if (data === null) {
          // 分组里改变了折算方式，不能把这个分组的数字当作全量数据。
          state.readAt = null
          state.snapshot = null
          state.dirty = true
          setOverview(null)
          if (document.visibilityState === 'visible' && document.hasFocus()) void read()
          return
        }
        state.readAt = Date.now()
        state.snapshot = data
        state.dirty = false
        setOverview(data)
        if (state.open) void readExtra(true)
      }
      consider()
      const offQuota = watchUsageQuota(() => {
        state.extraRevision++
        state.extraAt = null
        setExtra(null)
      }, () => { if (state.open) void readExtra(false) })
      return () => {
        state.alive = false
        state.extraRevision++
        state.revision++
        state.busy = false
        usageCardSink = null
        offStatus()
        offQuota()
        window.removeEventListener('focus', consider)
        document.removeEventListener('visibilitychange', consider)
        document.removeEventListener('keydown', onKey)
      }
    }, [wide, consider, read, readExtra, collapse])
    const go = () => { usageCtx.layout.selectPanel(active ? null : USAGE_PANEL_ID) }
    const action = t(active ? 'usage.card.back' : 'usage.card.open')
    if (!wide) {
      return h(ui.Tooltip, { label: action, delayMs: 500 },
        h('button', {
          type: 'button',
          className: 'dwb-us-glance-rail',
          'aria-label': action,
          'aria-current': active ? 'page' : undefined,
          onClick: go,
        }, h(ui.IconDataOutlineRegular, null)))
    }
    const reveal = () => {
      consider(true)
      void readExtra(false)
    }
    const toggle = () => {
      if (pinned) {
        collapse()
        return
      }
      usageCardSavePinned(true)
      setPinned(true)
      setQuiet(false)
      reveal()
    }
    const today = overview === null ? null : usageCardToday(overview)
    const value = today === null ? '—' : t('usage.chart.totalTokens', { value: usageTokens(today.tokens) })
    const rows = open ? usageCardRows({ today, extra, period: overview?.period, queried: overview?.nowHm }) : []
    const spoken = [action, t('usage.card.today'), value, ...rows.map(row => [row.label, row.value ?? row.parts?.map(part => part.text).join(' · '), row.tip].filter(Boolean).join(' '))]
    return h('div', {
      className: 'dwb-us-glance',
      onMouseEnter: () => {
        sync.current.hover = true
        setHover(true)
      },
      onMouseLeave: () => {
        sync.current.hover = false
        setHover(false)
        setQuiet(false)
      },
    },
    h('button', {
      type: 'button',
      className: 'dwb-us-glance-main',
      'aria-label': spoken.join(t('usage.list.parts')),
      'aria-current': active ? 'page' : undefined,
      onClick: go,
    },
    h('div', { className: 'dwb-us-glance-head' },
      h(ui.IconDataOutlineRegular, null),
      h('span', null, t('usage.card.today')),
      today !== null && today.bad > 0 ? h('i', { className: 'dwb-us-dot', style: { background: today.serious ? 'var(--dwb-us-serious)' : 'var(--dwb-us-warn)' } }) : null,
      h('b', null, value)),
    open ? h('div', {
      className: 'dwb-us-glance-body',
      'data-reveal': pinned ? undefined : 'true',
      onAnimationStart: reveal,
    }, rows.map(row => h(UsageCardRow, { key: row.key, row }))) : null),
    h('button', {
      type: 'button',
      className: 'dwb-us-glance-toggle',
      'aria-label': t(pinned ? 'usage.card.collapse' : 'usage.card.expand'),
      'aria-expanded': open,
      'aria-pressed': pinned,
      onClick: toggle,
    }, h(pinned ? ui.IconChevronDownOutlineRegular : ui.IconChevronUpOutlineRegular, null)))
  }

  /**
   * 挂载用量主页（插件页里这一行开着时调用）：侧边栏卡片和主区页面。
   * @param {{ctx: object, store: object, t: Function}} app 入口上下文。
   * @returns {() => void} 撤销函数，这一行关掉时撤掉全部。
   */
  function applyUsage(app) {
    const { ctx } = app
    usageCtx = ctx
    usageStore = app.store
    usageT = app.t
    const disposers = [mountModuleStyle('dsh-workbench-usage', USAGE_CSS)]
    disposers.push(ctx.effect(() => ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
      name: 'sidebar.footer.action',
      id: USAGE_CARD_ID,
      locale: PACKAGE_NAME,
    }, UsageCard)), '@miint-sunny/dsh-workbench/usage: sidebar card'))
    disposers.push(ctx.effect(() => ctx.slots.inject('main', function* () {
      yield ctx.slots.register({
        name: 'main',
        key: USAGE_PANEL_ID,
        locale: PACKAGE_NAME,
        children: { [USAGE_PALETTE_SLOT]: { kind: 'list', scope: 'root' } },
      }, UsagePage)
      yield ctx.slots.register({
        name: USAGE_PALETTE_SLOT,
        id: USAGE_PANEL_ID,
        label: () => app.t('usage.paletteLabel'),
      }, () => null)
    }), '@miint-sunny/dsh-workbench/usage: page'))
    return () => {
      for (const dispose of disposers.splice(0).reverse()) dispose()
      usageCtx = undefined
      usageStore = undefined
      usageT = undefined
    }
  }

  defineFeature('usage', { inject: USAGE_INJECT, zh: USAGE_ZH, en: USAGE_EN, mount: applyUsage })

  // ---- lib/model-settings/key-ref.js ----
  /** 凭据名的规则，宿主端（discover.js）和页面（src/client/model-settings/ 的 status.js 等，构建时拼进 lib/client.js）共用这一份；移植自 DSH 0.2.1-rc.5 内置模型页（MIT，见 NOTICE）。 */

  /**
   * 内置页给提供商起凭据名的规则：路由名大写，非字母数字换成 `_`，再加 `_API_KEY`。
   * 别的插件按这个名字找密钥，不能改。
   * @param {string} provider 路由标识符，例如 `minimax-cn`。
   * @returns {string} 凭据名，例如 `MINIMAX_CN_API_KEY`。
   */
  function deriveKeyRef(provider) {
    return `${provider.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`
  }

  // ---- lib/model-settings/companion.js ----
  /**
   * 协议混合的提供商（OpenCode Go、OpenRouter 等）的目录外模型：每种协议一个「伴随条目」，用 DSH 本来就支持的自定义模型 API 配置。
   * DSH 对目录外的模型只能用整家共同的协议（dsh-llm-pi-ai catalog.ts:917-924），单个模型又不能写协议（catalog.ts:604-620），
   * 给整家写 api、baseURL 会连目录里的模型一起改掉，所以把这些模型放进 Provider ID 为 `<原提供商>--<协议简称>` 的条目里。
   * 宿主端和页面（构建时拼进 lib/client.js）共用这一份。
   */

  /** 协议到 Provider ID 里的简称。 */
  const COMPANION_SLUGS = { 'openai-completions': 'openai', 'openai-responses': 'responses', 'anthropic-messages': 'anthropic', 'google-generative-ai': 'gemini' }

  /** 获取列表时用的协议，推不出协议时也用它。 */
  const LISTING_API = 'openai-completions'

  /**
   * 伴随条目的 Provider ID。
   * @param {string} origin 原提供商的 Provider ID。
   * @param {string} api 协议。
   * @returns {string | undefined} Provider ID；这种协议不支持时 undefined。
   */
  function companionRoute(origin, api) {
    const slug = COMPANION_SLUGS[api]
    return slug === undefined ? undefined : `${origin}--${slug}`
  }

  /**
   * 认出伴随条目属于哪一家、哪种协议。
   * @param {string} route Provider ID。
   * @param {(origin: string) => boolean} [isCatalog] 原提供商是不是目录里的提供商；给了就要求是。
   * @returns {{ origin: string, api: string } | undefined} 原提供商和协议；不是伴随条目时 undefined。
   */
  function parseCompanion(route, isCatalog) {
    const match = /^(.+)--([a-z]+)$/.exec(route)
    if (match === null) return undefined
    const api = Object.keys(COMPANION_SLUGS).find(key => COMPANION_SLUGS[key] === match[2])
    if (api === undefined) return undefined
    if (isCatalog !== undefined && !isCatalog(match[1])) return undefined
    return { origin: match[1], api }
  }

  /** 协议名：伴随条目的显示名以「（协议名）」结尾，和页面上的协议名是同一份（src/client/model-settings/copy.js 的 protocol.*，中英文相同）。 */
  const COMPANION_LABELS = { 'openai-completions': 'OpenAI Chat Completions', 'openai-responses': 'OpenAI Responses', 'anthropic-messages': 'Anthropic Messages', 'google-generative-ai': 'Gemini API' }

  /**
   * 认出插件自己建的伴随条目。ID 形状之外还要核对写入时一定带的两样：`api` 是 ID 里的协议，显示名以「（协议名）」或「 (协议名)」结尾；
   * 原提供商必须是目录里的提供商。用户手写的同形条目（例如指向自己中转站的 `openrouter--openai`）对不上就不认：不藏、不改、不跟着删。
   * @param {string} route Provider ID。
   * @param {unknown} profile 这个条目的配置。
   * @param {(origin: string) => boolean} isCatalog 原提供商是不是目录里的提供商。
   * @returns {{ origin: string, api: string } | undefined} 原提供商和协议；不是我们建的时 undefined。
   */
  function ownCompanion(route, profile, isCatalog) {
    const parsed = parseCompanion(route, isCatalog)
    if (parsed === undefined || typeof profile !== 'object' || profile === null || profile.api !== parsed.api) return undefined
    const name = typeof profile.displayName === 'string' ? profile.displayName.trim() : ''
    const label = COMPANION_LABELS[parsed.api]
    return name.endsWith(`（${label}）`) || name.endsWith(` (${label})`) ? parsed : undefined
  }

  /**
   * 模型 ID 的家族：第一个 `-`、`/`、`.` 之前的部分，小写。
   * @param {string} id 模型 ID。
   * @returns {string} 家族。
   */
  function modelFamily(id) {
    return id.toLowerCase().split(/[-/.]/)[0] ?? ''
  }

  /**
   * 目录外的模型要用哪种协议：目录里这一家同一家族的模型都用同一种协议就用它，否则用获取列表时的 OpenAI Chat Completions。
   * @param {string} id 模型 ID。
   * @param {readonly { id: string, api: string }[]} catalog 这一家的安装包目录。
   * @returns {string} 协议。
   */
  function inferApi(id, catalog) {
    const family = modelFamily(id)
    const apis = new Set(catalog.filter(model => modelFamily(model.id) === family).map(model => model.api))
    return apis.size === 1 && COMPANION_SLUGS[[...apis][0]] !== undefined ? [...apis][0] : LISTING_API
  }

  /**
   * 只复制 dsh-llm-pi-ai 的 catalog.ts 为相应协议标为 offer 的字段，withhold 由 pi-ai 管理。
   * DSH 没有运行时查询接口，升级兼容范围时需逐协议核对 COMPAT_GATES。
   */
  const OFFERED_COMPAT = {
    'openai-completions': ['supportsStore', 'supportsDeveloperRole', 'supportsReasoningEffort', 'supportsUsageInStreaming', 'supportsFinishReason', 'maxTokensField',
      'requiresToolResultName', 'requiresAssistantAfterToolResult', 'requiresNonNullAssistantContent', 'requiresToolsWithToolHistory',
      'requiresThinkingAsText', 'requiresReasoningContentOnAssistantMessages', 'thinkingFormat',
      'chatTemplateKwargs', 'chatTemplateArgs', 'supportsThinkingTokenBudget', 'thinkingTokenBudgetField', 'vllmPriority', 'supportsStrictMode', 'cacheControlFormat',
      'promptCacheKeyMode', 'supportsLongCacheRetention'],
    'openai-responses': ['supportsDeveloperRole', 'supportsMaxOutputTokens', 'supportsStrictMode', 'promptCacheKeyMode', 'supportsLongCacheRetention'],
    'anthropic-messages': ['supportsEagerToolInputStreaming', 'supportsLongCacheRetention', 'supportsCacheControlOnTools', 'supportsTemperature', 'forceAdaptiveThinking',
      'allowEmptySignature', 'supportsStrictTools', 'supportsMessageThreads', 'supportsMidConvoSystemMessages', 'supportsMidConvoToolChanges'],
    'google-generative-ai': ['supportsStrictMode'],
  }

  /**
   * 每种协议能不能给目录外的模型用，能用时的地址和兼容开关。
   * - 地址：目录里这种协议的模型地址都相同、是普通的 http(s) 地址才用。地址里带 `{…}` 的要由 pi-ai 从环境变量拼出（Cloudflare AI Gateway），
   *   没有地址的要从环境变量来（Azure），伴随条目都拼不出，不能用。
   * - 模型带专用请求头的（GitHub Copilot 的编辑器头，它还要 pi-ai 自己的登录换令牌）伴随条目带不全，不能用。
   * - 兼容开关：这种协议的目录模型全都一样、在上面那份清单里的才带上；按模型不同的不带。
   * @param {readonly { api: string, baseUrl?: string, compat?: Record<string, unknown>, headers?: Record<string, string> }[]} catalog 安装包目录。
   * @returns {{ usable: Record<string, { base: string, compat: Record<string, unknown> }>, unusable: Record<string, 'template' | 'noBase' | 'headers'> }} 结果。
   */
  function protocolInfo(catalog) {
    const byApi = {}
    for (const model of catalog) if (COMPANION_SLUGS[model.api] !== undefined) (byApi[model.api] ??= []).push(model)
    const usable = {}
    const unusable = {}
    for (const [api, models] of Object.entries(byApi)) {
      const urls = [...new Set(models.map(model => model.baseUrl))]
      if (models.some(model => model.headers !== undefined && Object.keys(model.headers).length > 0)) unusable[api] = 'headers'
      else if (urls.some(url => typeof url === 'string' && url.includes('{'))) unusable[api] = 'template'
      else if (urls.length !== 1 || typeof urls[0] !== 'string' || !/^https?:\/\//.test(urls[0])) unusable[api] = 'noBase'
      else usable[api] = { base: urls[0], compat: sharedCompat(api, models) }
    }
    return { usable, unusable }
  }

  /** 这种协议的目录模型都一样的、在 OFFERED_COMPAT 清单里的兼容开关，按字段名排序。 */
  function sharedCompat(api, models) {
    const shared = {}
    for (const field of [...OFFERED_COMPAT[api] ?? []].sort()) {
      const values = new Set(models.map(model => JSON.stringify(model.compat?.[field])))
      const [value] = values
      if (values.size === 1 && value !== undefined) shared[field] = JSON.parse(value)
    }
    return shared
  }

  /**
   * 伴随条目的地址能选哪几个：原提供商在自定义设置里写的地址（DSH 对目录里的模型也整体换成它，catalog.ts:924），目录里这种协议的地址。
   * 原提供商的自定义地址只对一种协议对（例如以 /v1 结尾时 Anthropic Messages 会变成 /v1/v1/messages），所以两个都给，页面上能选。
   * @param {string | undefined} override 原提供商的自定义地址。
   * @param {string | undefined} catalogBase 目录里这种协议的地址。
   * @returns {string[]} 可选的地址，先自定义地址。
   */
  function addressChoices(override, catalogBase) {
    return [...new Set([override, catalogBase].filter(url => typeof url === 'string' && url.trim().length > 0).map(url => url.trim()))]
  }

  /**
   * 伴随条目该用的地址：存着的是可选地址之一就保留（用户选过的），否则算过时（例如原提供商删掉了自定义地址），换成第一个。
   * @param {string | undefined} stored 条目里存的地址。
   * @param {readonly string[]} choices 可选的地址。
   * @returns {string | undefined} 该用的地址；没有可选的时 undefined。
   */
  function settledAddress(stored, choices) {
    return typeof stored === 'string' && choices.includes(stored) ? stored : choices[0]
  }

  /**
   * 伴随条目用的凭据名：原提供商实际在用的那一个，不复制密钥。配置点名的优先；没点名时原提供商走环境变量，用目录里以 `_API_KEY` 结尾的名字；都没有就用派生名。
   * @param {string} origin 原提供商的 Provider ID。
   * @param {Record<string, unknown> | undefined} profile 原提供商（保存后）的配置。
   * @param {readonly string[] | undefined} nativeEnv 目录里的环境变量名。
   * @returns {string} 凭据名。
   */
  function companionKeyRef(origin, profile, nativeEnv) {
    const named = profile?.apiKeyEnv
    if (typeof named === 'string' && named.length > 0) return named
    return (nativeEnv ?? []).find(ref => /_API_KEY$/.test(ref)) ?? deriveKeyRef(origin)
  }

  /**
   * 把「每种协议要有哪些目录外模型」写成对 llm-pi-ai 的路径操作：新协议建条目；改了的模型、凭据名、地址只写那一项；没有模型的协议删掉条目。
   * @param {{ origin: string, current: Record<string, Record<string, unknown>>, wanted: Record<string, object[]>, keyRef: string, entries: Record<string, { baseURL: string, compat?: Record<string, unknown> }>, nameFor: (api: string) => string }} input
   *   current 是现有伴随条目的用户层配置（按 Provider ID）；wanted 是保存后每种协议的模型；entries 是每种协议该用的地址和兼容开关（没有的协议不写，也不沿用旧地址）；
   *   nameFor 给新条目起显示名：原提供商名接协议名，对话的模型选择器里就显示这个名字；
   *   taken 是被别的条目（手写的、或显示名被改掉的）占着的 Provider ID：DSH 的 set 是整值替换，绝不写它们。
   * @returns {{ op: 'set' | 'unset', path: string[], value?: unknown }[]} 路径操作。
   */
  function companionPlan({ origin, current, wanted, keyRef, entries, nameFor, taken = [] }) {
    const ops = []
    const apis = new Set([...Object.keys(wanted), ...Object.keys(current).flatMap(route => parseCompanion(route)?.api ?? [])])
    for (const api of apis) {
      const route = companionRoute(origin, api)
      if (route === undefined || (current[route] === undefined && taken.includes(route))) continue
      const models = wanted[api] ?? []
      const existing = current[route]
      if (models.length === 0) {
        if (existing !== undefined) ops.push({ op: 'unset', path: ['providers', route] })
        continue
      }
      const entry = entries[api]
      if (entry === undefined || typeof entry.baseURL !== 'string') continue
      const { baseURL } = entry
      const compat = entry.compat ?? {}
      const hasCompat = Object.keys(compat).length > 0
      if (existing === undefined) {
        ops.push({ op: 'set', path: ['providers', route], value: { displayName: nameFor(api), api, baseURL, apiKeyEnv: keyRef, ...hasCompat ? { compat } : {}, models } })
        continue
      }
      if (JSON.stringify(existing.models) !== JSON.stringify(models)) ops.push({ op: 'set', path: ['providers', route, 'models'], value: models })
      if (existing.apiKeyEnv !== keyRef) ops.push({ op: 'set', path: ['providers', route, 'apiKeyEnv'], value: keyRef })
      if (existing.baseURL !== baseURL) ops.push({ op: 'set', path: ['providers', route, 'baseURL'], value: baseURL })
      if (JSON.stringify(existing.compat ?? {}) !== JSON.stringify(compat)) {
        ops.push(hasCompat ? { op: 'set', path: ['providers', route, 'compat'], value: compat } : { op: 'unset', path: ['providers', route, 'compat'] })
      }
    }
    return ops
  }

  // ---- lib/model-settings/missing-models.js ----
  /**
   * DSH 升级后，模型目录可能去掉一些型号，而配置中仍有它们。DSH 启动时照常读取这样的配置，但不接受再次写入。
   * 宿主端（routes.js 的重新启用）和页面（构建时拼进 lib/client.js）共用这一份。
   */

  /**
   * DSH 报告型号不在安装包目录中的两种原文（0.3.0-rc.5 和 0.4.0-rc.1 相同）。DSH 每次只报第一个型号。
   * @param {string} [message] DSH 的原文。
   * @returns {{ provider: string, field: 'models' | 'modelOverrides', id: string } | undefined} 提供商、型号和它所在的配置字段；其他报错返回 undefined。
   */
  function missingCatalogModel(message = '') {
    const listed = /provider "([^"]+)" cannot serve model "([^"]+)"; the installed catalog does not list it/.exec(message)
    if (listed !== null) return { provider: listed[1], field: 'models', id: listed[2] }
    const override = /provider "([^"]+)" modelOverrides names "([^"]+)", which the installed catalog does not describe/.exec(message)
    return override === null ? undefined : { provider: override[1], field: 'modelOverrides', id: override[2] }
  }

  /**
   * 单独修改过、但已不在目录中的型号。
   * 只按读到的目录判断：目录为空、读取失败或正在读取时返回空列表，不移除任何内容。
   * @param {unknown} overrides 配置中的 `modelOverrides`。
   * @param {readonly { id: string }[] | undefined} catalog 读到的 DSH 模型目录；没有读到时为 undefined。
   * @returns {string[]} 型号 ID。
   */
  function staleOverrideIds(overrides, catalog) {
    if (typeof overrides !== 'object' || overrides === null || !(catalog?.length > 0)) return []
    const known = new Set(catalog.map(model => model.id))
    return Object.keys(overrides).filter(id => !known.has(id))
  }

  /** 移除这些型号的单独修改，一项都不剩时连同 `modelOverrides` 一起移除，其余配置项的顺序不变；没有要移除的返回原对象。 */
  function withoutOverrides(profile, ids) {
    if (ids.length === 0) return profile
    return Object.fromEntries(Object.entries(profile).flatMap(([key, value]) => {
      if (key !== 'modelOverrides') return [[key, value]]
      const kept = Object.entries(value ?? {}).filter(([id]) => !ids.includes(id))
      return kept.length > 0 ? [[key, Object.fromEntries(kept)]] : []
    }))
  }

  /**
   * 写入停用期间留存的设置。DSH 因为型号不在目录中而拒绝时，移除这个型号后重试；其他原因的拒绝照原样抛出。
   * @param {Record<string, object>} routes 留存的设置：Provider ID → 配置。
   * @param {(routes: Record<string, object>) => Promise<void>} write 写入，被拒绝时抛出 DSH 的错误。
   * @returns {Promise<{ routes: Record<string, object>, removed: string[], empty?: boolean }>} 实际写入的设置和移除的型号；
   *   empty 表示固定的模型列表已没有可用的型号，没有写入。空的模型列表在 DSH 中等于跟随目录，不能写。
   */
  async function writeWithoutMissing(routes, write) {
    const removed = new Set()
    for (;;) {
      try {
        await write(routes)
        return { routes, removed: [...removed] }
      } catch (error) {
        const missing = missingCatalogModel(error instanceof Error ? error.message : undefined)
        const profile = missing !== undefined && Object.hasOwn(routes, missing.provider) ? routes[missing.provider] : undefined
        const present = missing?.field === 'models' ? profile?.models?.some(model => model?.id === missing.id) : profile?.modelOverrides?.[missing?.id] !== undefined
        if (!present) throw error
        removed.add(missing.id)
        const next = missing.field === 'models' ? { ...profile, models: profile.models.filter(model => model?.id !== missing.id) } : withoutOverrides(profile, [missing.id])
        if (missing.field === 'models' && next.models.length === 0) return { routes, removed: [...removed], empty: true }
        routes = { ...routes, [missing.provider]: next }
      }
    }
  }

  // ---- lib/base-url.js ----
  /**
   * API 地址的比较写法。模型页按它认出照火山方舟的预设建的自定义提供商（src/client/model-settings/catalog.js 的 presetMatching），
   * 余额与额度按它认出用 MiniMax 卡片建的 M Plan 提供商（lib/minimax-m-plan.js 的 mPlanSiteOf）。
   * 宿主端直接 import，构建时拼进网页包（scripts/client-bundle.mjs 的 CLIENT_ORDER）。
   */

  /**
   * 比较 API 地址用的写法：协议、主机和去掉末尾斜杠的路径；主机不分大小写，默认端口不写。
   * 带查询参数、片段或用户信息的地址不和任何地址相同。
   * @param {unknown} url 地址。
   * @returns {string | undefined} 不是字符串或读不出来时为 undefined。
   */
  function baseUrlKey(url) {
    if (typeof url !== 'string') return undefined
    try {
      const parsed = new URL(url.trim())
      if (parsed.search.length > 0 || parsed.hash.length > 0 || parsed.username.length > 0 || parsed.password.length > 0) return undefined
      return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`
    } catch {
      // 地址写错了：不和任何地址相同。
      return undefined
    }
  }

  /**
   * 模型列表接口地址，算法照 DSH discovery.ts 的 listingUrl（去掉分页参数），宿主与客户端共用。
   * @param {string} baseURL API 地址。
   * @param {string} api 协议。
   * @returns {string} 地址。
   */
  function listingUrl(baseURL, api) {
    const base = baseURL.trim().replace(/\/+$/, '')
    if (api !== 'anthropic-messages') return `${base}/models`
    return `${base.endsWith('/v1') ? base.slice(0, -3) : base}/v1/models`
  }

  // ---- lib/minimax-m-plan.js ----
  /**
   * MiniMax M Plan 的两个站点：DSH 自带的那条路由、取订阅 Key 的套餐详情页、额度接口，以及 MiniMax 卡片给自定义提供商写的 API 地址。
   * M Plan 和按量计费用同一套 API 地址，只是密钥不同：订阅 Key 以 sk-cp- 开头，两种密钥不通用。
   * 地址照官方文档（2026-12-03 核对 platform.minimax.cn/docs/m-plan 的「开通订阅」「常见问题」和 guides/text-generation）。
   * 模型页 MiniMax 卡片的「获取 API 密钥」链接（src/client/model-settings/catalog.js）和余额与额度的查询（lib/quota-adapters.js）都从这里取；
   * 宿主端直接 import，构建时拼进网页包（scripts/client-bundle.mjs 的 CLIENT_ORDER）。
   */

  /** 订阅 Key 的前缀。 */
  const M_PLAN_KEY_PREFIX = 'sk-cp-'

  /**
   * cn 是国内站（minimax.cn），intl 是国际站（minimax.io）。route 是 DSH 自带的路由：minimax-cn 的 API 地址是 api.minimaxi.com，
   * 和 api.minimax.cn 是同一套服务。baseURL 是 MiniMax 卡片给自定义提供商写的 API 地址，余额与额度按它认出这样建的提供商。
   */
  const M_PLAN_SITES = {
    cn: {
      route: 'minimax-cn',
      baseURL: 'https://api.minimax.cn/anthropic',
      keyUrl: 'https://platform.minimax.cn/console/plan',
      remainsUrl: 'https://www.minimax.cn/v1/token_plan/remains',
    },
    intl: {
      route: 'minimax',
      baseURL: 'https://api.minimax.io/anthropic',
      keyUrl: 'https://platform.minimax.io/console/plan',
      remainsUrl: 'https://www.minimax.io/v1/token_plan/remains',
    },
  }

  /**
   * 密钥是不是 M Plan 的订阅 Key。
   * @param {unknown} key 解析出的密钥。
   * @returns {boolean} 以 sk-cp- 开头时为 true。
   */
  function isMPlanKey(key) {
    return typeof key === 'string' && key.startsWith(M_PLAN_KEY_PREFIX)
  }

  /**
   * API 地址是哪个站点的 M Plan 地址，按 baseUrlKey 比。
   * @param {unknown} url 提供商配置里的 API 地址。
   * @returns {(typeof M_PLAN_SITES)[keyof typeof M_PLAN_SITES] | undefined} 站点；都不是时为 undefined。
   */
  function mPlanSiteOf(url) {
    const key = baseUrlKey(url)
    if (key === undefined) return undefined
    return Object.values(M_PLAN_SITES).find(site => baseUrlKey(site.baseURL) === key)
  }

  // ---- src/client/model-settings/keys.js ----
  /** API 密钥格式、Provider ID 和 API 地址的判断（凭据名的规则在 lib/model-settings/key-ref.js）；规则照 DSH 0.2.1-rc.5 内置模型页（MIT，见 NOTICE）。 */

  const LEGAL_API_KEY = /^[\x21-\x7E]+$/
  const ENV_LINE = /^[A-Z][A-Z0-9_]*=[^=]/

  /**
   * 判断输入框里的 API 密钥能不能保存。空输入不算错：已配置时留空表示保持当前密钥。
   * @param {string} draft 输入框原样的内容。
   * @returns {'keyBlank' | 'keyIllegalCharacters' | undefined} 文案键，能保存时为 undefined。
   */
  function apiKeyFailure(draft) {
    if (draft.length === 0) return undefined
    const value = draft.trim()
    if (value.length === 0) return 'keyBlank'
    const first = value[0]
    const quoted = (first === '"' || first === '\'' || first === '`') && value.length > 1 && value.endsWith(first)
    if (ENV_LINE.test(value) || quoted || !LEGAL_API_KEY.test(value)) return 'keyIllegalCharacters'
    return undefined
  }

  /** 手工声明的 Provider ID：小写字母开头，可用小写字母、数字和单个短横线分隔。 */
  const ROUTE_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

  /**
   * 判断自定义提供商的 Provider ID。
   * @param {string} route 输入的 ID。
   * @param {readonly string[]} taken 已有的路由标识符。
   * @returns {'customRouteInvalid' | 'customRouteTaken' | undefined} 文案键，可用时为 undefined。
   */
  function routeIdFailure(route, taken) {
    if (route.length === 0) return undefined
    if (!ROUTE_PATTERN.test(route)) return 'customRouteInvalid'
    if (taken.includes(route)) return 'customRouteTaken'
    return undefined
  }

  /**
   * 按显示名称生成 Provider ID 的建议值：取其中的英文字母和数字，其余换成短横线。
   * 显示名称里没有字母开头的英文部分时返回空串，由用户自己填写。
   * @param {string} name 显示名称。
   * @returns {string} 建议的 ID，可能为空。
   */
  function routeIdFromName(name) {
    const slug = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    const start = slug.search(/[a-z]/)
    return start < 0 ? '' : slug.slice(start).replace(/-+$/, '')
  }

  /**
   * 是否是可解析的 HTTP 或 HTTPS 地址。
   * @param {string} value 地址文本。
   * @returns {boolean} 能用作 API 地址时为 true。
   */
  function isHttpUrl(value) {
    try {
      const protocol = new URL(value).protocol
      return protocol === 'http:' || protocol === 'https:'
    } catch {
      // URL 构造失败就是地址写错了，调用方按「请输入有效的地址」提示。
      return false
    }
  }

  /** 各协议在 API 地址后面追加的路径；Anthropic 的 SDK 会补 `/v1/messages`。 */
  const REQUEST_SUFFIX = {
    'openai-completions': '/chat/completions',
    'openai-responses': '/responses',
    'anthropic-messages': '/v1/messages',
  }

  /**
   * 预览实际请求地址，写在 API 地址下面。
   * @param {string} baseURL 填写的 API 地址。
   * @param {string} api 协议标识符。
   * @returns {string | undefined} 预览地址；地址无效或协议未知时为 undefined。
   */
  function requestUrlPreview(baseURL, api) {
    const base = baseURL.trim()
    const suffix = REQUEST_SUFFIX[api]
    if (suffix === undefined || !isHttpUrl(base)) return undefined
    return base.replace(/\/+$/, '') + suffix
  }

  // ---- src/client/model-settings/protocol.js ----
  /** API 协议规则与自动识别顺序。Gemini API 限制与 DSH 的 protocol-rules.ts 一致（MIT，见 NOTICE）。 */

  /** Gemini 原生协议的标识符。 */
  const GEMINI = 'google-generative-ai'

  /** Gemini API 的参数值必须与档位同名。实际选项还需与设置允许的档位取交集。 */
  const GEMINI_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh']

  /**
   * 这种协议没有密钥就不能用。DSH 照样注册这样的路由，第一次请求才失败，所以页面自己拦。
   * @param {string | undefined} protocol 协议标识符。
   * @returns {boolean} Gemini API 时为 true。
   */
  function protocolNeedsKey(protocol) {
    return protocol === GEMINI
  }

  /**
   * 这种协议能用的推理档位。
   * @param {string | undefined} protocol 协议标识符。
   * @param {readonly string[]} levels schema 给的全部档位。
   * @returns {{ levels: string[], levelsOnly: boolean }} 能用的档位；levelsOnly 表示参数值必须和档位同名。
   */
  function protocolReasoningLevels(protocol, levels) {
    if (protocol !== GEMINI) return { levels: [...levels], levelsOnly: false }
    return { levels: levels.filter(level => GEMINI_LEVELS.includes(level)), levelsOnly: true }
  }

  /**
   * 自动识别协议时依次问哪几种。手动选了协议就只问那一种。地址像 Gemini（googleapis.com，或路径以 /v1beta 结尾）先问 Gemini API；
   * 路径里有 anthropic 先问 Anthropic Messages；其余先问 OpenAI Chat Completions。OpenAI Responses 的列表接口和 Chat Completions 相同，不另问。
   * @param {string} baseURL API 地址。
   * @param {readonly string[]} choices schema 给的协议。
   * @param {string} [chosen] 手动选的协议。
   * @returns {string[]} 要问的协议，按顺序。
   */
  function protocolProbeOrder(baseURL, choices, chosen) {
    if (chosen !== undefined) return [chosen]
    let url
    try {
      url = new URL(baseURL)
    } catch {
      // 地址还没写完：按路径文字判断。
      url = { hostname: '', pathname: baseURL }
    }
    const gemini = /(^|\.)googleapis\.com$/i.test(url.hostname) || /\/v1beta\/?$/i.test(url.pathname)
    const anthropic = /anthropic/i.test(baseURL)
    const first = gemini ? GEMINI : anthropic ? 'anthropic-messages' : 'openai-completions'
    const rest = first === 'anthropic-messages' ? ['openai-completions', GEMINI] : ['openai-completions', 'anthropic-messages', GEMINI]
    return [...new Set([first, ...rest])].filter(protocol => choices.includes(protocol))
  }

  // ---- src/client/model-settings/models.js ----
  /** 模型目录的草稿、校验和路径操作；规则照 DSH 0.2.1-rc.5 内置模型页（MIT，见 NOTICE）。 */

  const CAPACITY_PATTERN = /^(\d+(?:\.\d+)?)([km])?$/i
  const CAPACITY_SCALE = { k: 1_000, m: 1_000_000 }

  /**
   * 读容量：可以写 256K、1M。
   * @param {string} text 输入框文字。
   * @returns {number | undefined} token 数；空白时 undefined（用默认值），写错时 NaN。
   */
  function parseCapacity(text) {
    const trimmed = text.trim()
    if (trimmed.length === 0) return undefined
    const match = CAPACITY_PATTERN.exec(trimmed)
    if (match === null) return Number.NaN
    const suffix = match[2]?.toLowerCase()
    const scaled = Number(match[1]) * (suffix === 'k' || suffix === 'm' ? CAPACITY_SCALE[suffix] : 1)
    const rounded = Math.round(scaled)
    return Math.abs(scaled - rounded) < 1e-6 ? rounded : scaled
  }

  /**
   * 把存储的容量写回最短的写法。
   * @param {number} value token 数。
   * @returns {string} 输入框文字。
   */
  function formatCapacity(value) {
    if (!Number.isInteger(value) || value <= 0) return String(value)
    if (value % CAPACITY_SCALE.m === 0) return `${value / CAPACITY_SCALE.m}M`
    if (value % CAPACITY_SCALE.k === 0) return `${value / CAPACITY_SCALE.k}K`
    return String(value)
  }

  /**
   * 把设置里的 `models` 转成可编辑的行，保留编辑器不认识的字段。
   * @param {unknown} value `models` 的值。
   * @returns {Record<string, unknown>[]} 行。
   */
  function modelDrafts(value) {
    if (!Array.isArray(value)) return []
    return value.map(entry => typeof entry === 'object' && entry !== null && !Array.isArray(entry) ? entry : {})
  }

  /**
   * 适配器会拒绝、但设置 schema 表达不了的情况，按行报出第一处。
   * @param {unknown} value 草稿里的 `models`；继承时为 undefined。
   * @returns {{ index: number, key: string } | undefined} 出错的行和文案键。
   */
  function validateModels(value) {
    if (value === undefined) return undefined
    const seen = new Set()
    for (const [index, model] of modelDrafts(value).entries()) {
      const id = typeof model.id === 'string' ? model.id.trim() : undefined
      if (id === undefined || id.length === 0) return { index, key: 'modelIdRequired' }
      if (seen.has(id)) return { index, key: 'modelIdDuplicate' }
      seen.add(id)
      if (model.name !== undefined && (typeof model.name !== 'string' || model.name.length === 0)) return { index, key: 'modelNameInvalid' }
      for (const [field, key] of [['contextWindow', 'modelContextInvalid'], ['maxTokens', 'modelMaxTokensInvalid']]) {
        const count = model[field]
        if (count !== undefined && (typeof count !== 'number' || !Number.isInteger(count) || count <= 0)) return { index, key }
      }
    }
    return undefined
  }

  /**
   * 读一行声明的推理等级，保留表里不认识的档位。
   * @param {Record<string, unknown>} model 模型行。
   * @returns {[string, unknown][] | undefined} 档位和参数值；字段不存在或为 false 时 undefined。
   */
  function readEfforts(model) {
    const value = model.reasoningEfforts
    if (value === null) return []
    if (typeof value !== 'object' || Array.isArray(value)) return undefined
    return Object.entries(value)
  }

  /**
   * 换掉一行的推理等级，其余字段不动。
   * @param {Record<string, unknown>} model 模型行。
   * @param {[string, unknown][] | undefined} entries 新的档位；undefined 表示关闭推理等级。
   * @returns {Record<string, unknown>} 新的行。
   */
  function withEfforts(model, entries) {
    const next = { ...model }
    if (entries === undefined) delete next.reasoningEfforts
    else next.reasoningEfforts = Object.fromEntries(entries)
    return next
  }

  /**
   * 各行的模型 ID，按行的顺序；没有 ID 的行记为空字符串。
   * @param {readonly Record<string, unknown>[]} rows 模型行。
   * @returns {string[]} ID 顺序。
   */
  function rowIds(rows) {
    return rows.map(model => (typeof model?.id === 'string' ? model.id : ''))
  }

  /**
   * 两组 ID 顺序是否一样。
   * @param {readonly string[]} left 一组。
   * @param {readonly string[]} right 另一组。
   * @returns {boolean} 一样时 true。
   */
  function msSameIds(left, right) {
    return left.length === right.length && left.every((id, at) => id === right[at])
  }

  /**
   * 行从外面换了（在选择器里删目录外的模型、恢复默认、取消）时，把旧行的键按模型 ID 对回新行：
   * ID 非空且新旧两边都只出现一次的模型沿用原来的键，其余拿新键。不按位置对，免得键、展开状态和写到一半的文字落到别的模型上。
   * @param {readonly Record<string, unknown>[]} before 旧行。
   * @param {readonly string[]} keys 旧行的键，和 before 一一对应。
   * @param {readonly Record<string, unknown>[]} after 新行。
   * @param {() => string} fresh 发一个新键。
   * @returns {string[]} 新行的键。
   */
  function alignRowKeys(before, keys, after, fresh) {
    const tally = list => rowIds(list).reduce((counts, id) => counts.set(id, (counts.get(id) ?? 0) + 1), new Map())
    const was = tally(before)
    const now = tally(after)
    const kept = new Map(rowIds(before).flatMap((id, at) => (id !== '' && was.get(id) === 1 && now.get(id) === 1 && keys[at] !== undefined ? [[id, keys[at]]] : [])))
    return rowIds(after).map(id => kept.get(id) ?? fresh())
  }

  /** 打开推理等级开关时的初始档位。 */
  const INITIAL_EFFORTS = [['off', null], ['low', 'low'], ['medium', 'medium'], ['high', 'high']]

  /**
   * 手工声明路由的推理等级是否会被 pi-ai 拒绝。
   * @param {unknown} value 草稿里的 `models`。
   * @param {readonly string[]} [only] 协议只接受的档位（Gemini API），参数值必须和档位同名。
   * @returns {{ index: number, key: string } | undefined} 出错的行和文案键。
   */
  function validateReasoningEfforts(value, only) {
    for (const [index, model] of modelDrafts(value).entries()) {
      const entries = readEfforts(model)
      if (entries === undefined) continue
      // 协议只收某几档、参数值和档位同名（Gemini API）：先报这一条，照官方 rc.2 ModelReasoningEfforts.tsx:91-104。
      if (only !== undefined && !entries.every(([level, wire]) => only.includes(level) && wire === level)) return { index, key: 'modelReasoningLevelsOnly' }
      const accepted = ([level, wire]) => typeof wire === 'string' ? wire.length > 0 : wire === null && level === 'off'
      if (!entries.every(accepted)) return { index, key: 'modelReasoningValueRequired' }
      if (!entries.some(([level]) => level !== 'off')) return { index, key: 'modelReasoningNeedsLevel' }
    }
    return undefined
  }

  /**
   * 每行按它自己能用的档位校验推理等级：目录外的模型挂在各自协议的伴随条目上，同一列里可能有 Gemini API 的行。
   * @param {unknown} value 草稿里的 `models`。
   * @param {(model: Record<string, unknown>) => { levels: readonly string[], levelsOnly: boolean }} levelsFor 一行能用的档位；levelsOnly 时参数值必须和档位同名。
   * @returns {{ index: number, key: string } | undefined} 出错的行和文案键；没有档位的行不校验。
   */
  function validateReasoningByRow(value, levelsFor) {
    for (const [index, model] of modelDrafts(value).entries()) {
      const { levels, levelsOnly } = levelsFor(model)
      if (levels.length === 0) continue
      const failure = validateReasoningEfforts([model], levelsOnly ? levels : undefined)
      if (failure !== undefined) return { index, key: failure.key }
    }
    return undefined
  }

  /** 按模型 ID 认出的专用模型：深度研究、图像、语音、实时、嵌入、电脑操作等，发一句话检查连接会被拒绝或很贵。 */
  const SPECIAL_MODEL = /(^|[-_./\s])(deep-research|embedding|embed|tts|speech|audio|transcribe|whisper|image|imagen|veo|video|live|realtime|moderation|rerank|search|computer-use|customtools|codex)(?=$|[-_./\s\d])/i
  /** 轻量档的模型名。前后必须是分隔符，MiniMax、Gemini 里的 mini 不算。 */
  const LIGHT_MODEL = /(^|[-_./\s])(lite|nano|mini|haiku|small|tiny|air)(?=$|[-_./\s\d])/i
  /** 快速档的模型名。 */
  const FAST_MODEL = /(^|[-_./\s])(flash|fast|turbo|instant)(?=$|[-_./\s\d])/i

  /**
   * 挑「检查连接」用的模型：默认模型在这一家时用它；否则跳过专用模型，先挑轻量档，再挑快速档，最后才是其余模型。同一档里优先带 latest 的别名，没有就取列表里最后一个（目录按 ID 排序时是最新的版本）。
   * @param {readonly string[]} ids 这一家的模型 ID，按目录顺序。
   * @param {string | undefined} defaultModel 默认模型在这一家时的模型 ID。
   * @returns {string | undefined} 挑中的模型 ID；一个模型都没有时为 undefined。
   */
  function pickCheckModel(ids, defaultModel) {
    if (defaultModel !== undefined) return defaultModel
    const usable = ids.filter(id => !SPECIAL_MODEL.test(id))
    for (const tier of [LIGHT_MODEL, FAST_MODEL, undefined]) {
      const matched = tier === undefined ? usable : usable.filter(id => tier.test(id))
      if (matched.length > 0) return matched.find(id => /latest/i.test(id)) ?? matched[matched.length - 1]
    }
    return ids[0]
  }

  /**
   * 「获取可用模型」的候选写成一行，带上提供商公布的上下文窗口和输入类型；目录外的模型再按能力数据（lib/model-settings/capabilities.js）补上缺的容量、输入类型和推理档位。
   * 候选里的 maxTokens 不采纳：那是模型的最大输出，写进行里会被 DSH 当作每次请求的输出上限；用户要在编辑器里自己填。
   * @param {{ id: string, name?: string, contextWindow?: number, maxTokens?: number, inputModalities?: string[], origin?: string }} candidate 候选；origin 是 discovery.js mergeCandidates 标的来源。
   * @param {'pi-ai' | 'deepseek'} family 适配器家族，决定输入类型写在哪个字段。
   * @param {string} [endpoint] 提供商的 API 地址：能力数据按这家的写法收窄（capabilities.js 的 knownCapabilities）。
   * @param {object} [capabilitiesData] 能力数据，省略时用随包的 GENERATED_CAPABILITIES。
   * @returns {Record<string, unknown>} 模型行。
   */
  function adoptCandidate(candidate, family, endpoint, capabilitiesData) {
    const row = {
      id: candidate.id,
      ...candidate.name === undefined ? {} : { name: candidate.name },
      ...candidate.contextWindow === undefined ? {} : { contextWindow: candidate.contextWindow },
      ...candidate.inputModalities === undefined ? {} : { [inputField(family)]: [...candidate.inputModalities] },
    }
    // 只有提供商公布、安装包目录里没有的模型（自定义地址的也是）按能力数据补上缺的字段；目录里的模型照目录。
    return candidate.origin === 'provider' || candidate.origin === 'endpoint' ? withKnownCapabilities(row, family, inputField(family), endpoint, capabilitiesData) : row
  }

  /**
   * 模型选择器的行：提供商公布的模型按原顺序（重复的 ID 只留第一个），后面接列表里有、提供商没公布的自定义模型。
   * @param {readonly { id: string, name?: string }[]} candidates 提供商公布的模型。
   * @param {readonly Record<string, unknown>[]} rows 目录里现在的行（草稿）；ID 为空的行还没填完，不算。
   * @returns {{ id: string, name: string | undefined, added: boolean, candidate?: object }[]} 每行带「是否已在列表里」；自定义模型没有 candidate。
   */
  function modelPickerEntries(candidates, rows) {
    const inList = new Set(rows.flatMap(row => typeof row.id === 'string' && row.id.length > 0 ? [row.id] : []))
    const seen = new Set()
    const entries = []
    for (const candidate of candidates) {
      if (seen.has(candidate.id)) continue
      seen.add(candidate.id)
      entries.push({ id: candidate.id, name: candidate.name, added: inList.has(candidate.id), candidate })
    }
    for (const row of rows) {
      if (typeof row.id !== 'string' || row.id.length === 0 || seen.has(row.id)) continue
      seen.add(row.id)
      entries.push({ id: row.id, name: typeof row.name === 'string' ? row.name : undefined, added: true })
    }
    return entries
  }

  /**
   * 选择器当前看到的行和各标签页的数量。搜索先过滤，标签页的数量就是搜索结果里各类的个数。
   * @param {{ id: string, name?: string, added: boolean }[]} entries modelPickerEntries 的结果。
   * @param {{ tab: 'all' | 'added' | 'notAdded', query: string }} state 当前标签页和搜索词；搜索忽略大小写和首尾空白，匹配 ID 和名称。
   * @returns {{ visible: object[], counts: { all: number, added: number, notAdded: number } }} 当前标签页里的行和三个数量。
   */
  function modelPickerView(entries, { tab, query }) {
    const needle = query.trim().toLowerCase()
    const matched = needle.length === 0 ? entries
      : entries.filter(entry => entry.id.toLowerCase().includes(needle) || entry.name?.toLowerCase().includes(needle) === true)
    const added = matched.filter(entry => entry.added)
    const notAdded = matched.filter(entry => !entry.added)
    return { visible: tab === 'added' ? added : tab === 'notAdded' ? notAdded : matched, counts: { all: matched.length, added: added.length, notAdded: notAdded.length } }
  }

  /**
   * 打开选择器时先看哪个标签页：打开它多半是为了加还没加的模型，所以有没加的就看「未添加」，都加了就看「全部」。
   * @param {{ added: boolean }[]} entries modelPickerEntries 的结果。
   * @returns {'all' | 'notAdded'} 标签页。
   */
  function defaultModelPickerTab(entries) {
    return entries.some(entry => !entry.added) ? 'notAdded' : 'all'
  }

  /**
   * 把选择器里的行加进目录：只加还没加过、提供商公布了的，接在现有行后面，带上提供商公布的上下文窗口和输入类型（不带最大输出，见 adoptCandidate）；已有的行不动。
   * @param {readonly Record<string, unknown>[]} rows 目录里现在的行。
   * @param {readonly { added: boolean, candidate?: object }[]} entries 要加的行。
   * @param {'pi-ai' | 'deepseek'} family 适配器家族。
   * @param {string} [endpoint] 提供商的 API 地址，见 adoptCandidate。
   * @param {object} [capabilitiesData] 能力数据，省略时用随包的 GENERATED_CAPABILITIES。
   * @returns {Record<string, unknown>[]} 新的行；没有要加的就是原来的数组。
   */
  function addPickedModels(rows, entries, family, endpoint, capabilitiesData) {
    const fresh = entries.filter(entry => !entry.added && entry.candidate !== undefined)
    return fresh.length === 0 ? rows : [...rows, ...fresh.map(entry => adoptCandidate(entry.candidate, family, endpoint, capabilitiesData))]
  }

  /**
   * 按 ID 从目录里删掉模型。
   * @param {readonly Record<string, unknown>[]} rows 目录里现在的行。
   * @param {ReadonlySet<string>} ids 要删的模型 ID。
   * @returns {Record<string, unknown>[]} 剩下的行。
   */
  function removeModelsById(rows, ids) {
    return rows.filter(row => !ids.has(row.id))
  }

  /**
   * 改一行的若干字段；值为 undefined 或空串的字段从行里去掉，不写成 schema 会拒绝的值。
   * @param {Record<string, unknown>} model 模型行。
   * @param {Record<string, unknown>} next 要改的字段。
   * @returns {Record<string, unknown>} 新的行。
   */
  function patchModel(model, next) {
    const cleared = new Set(Object.entries(next).filter(([, value]) => value === undefined || value === '').map(([key]) => key))
    return Object.fromEntries(Object.entries({ ...model, ...next }).filter(([key]) => !cleared.has(key)))
  }

  /**
   * 输入类型存在哪个字段：DeepSeek 用 `inputModalities`，pi-ai 用 `input`。
   * @param {'pi-ai' | 'deepseek'} family 适配器家族。
   * @returns {string} 字段名。
   */
  function inputField(family) {
    return family === 'deepseek' ? 'inputModalities' : 'input'
  }

  /**
   * 一行显示的输入类型：行里写了就用行里的，否则用安装目录给的，再否则只有文本。
   * @param {Record<string, unknown>} model 模型行。
   * @param {'pi-ai' | 'deepseek'} family 适配器家族。
   * @param {readonly string[] | undefined} fallback 安装目录给的输入类型。
   * @returns {string[]} 输入类型。
   */
  function inputTypesOf(model, family, fallback) {
    const own = model[inputField(family)]
    if (Array.isArray(own) && own.length > 0) return own.filter(type => typeof type === 'string')
    return fallback !== undefined && fallback.length > 0 ? [...fallback] : ['text']
  }

  /**
   * 改一行的输入类型；DeepSeek 去掉图片时一并去掉图片的上限字段，适配器在没有图片输入时会拒绝它们。
   * @param {Record<string, unknown>} model 模型行。
   * @param {'pi-ai' | 'deepseek'} family 适配器家族。
   * @param {readonly string[]} types 至少一种输入类型。
   * @returns {Record<string, unknown>} 新的行。
   */
  function withInputTypes(model, family, types) {
    const next = { ...model, [inputField(family)]: [...types] }
    if (family === 'deepseek' && !types.includes('image')) {
      delete next.imagePixelBudget
      delete next.imageTargetBytes
      delete next.imageMaxBytes
    }
    return next
  }

  /**
   * 「获取可用模型」失败时的原因：把 DSH 给的英文原文归成几类，好写成能照着修的中文。
   * @param {string} message DSH 模型发现接口的错误原文。
   * @returns {{ key: string, vars?: Record<string, string | number> }} 文案键和变量。
   */
  function discoveryFailure(message) {
    const answered = /answered (\d{3})\b/.exec(message)
    const status = answered === null ? undefined : Number(answered[1])
    if (status === 401 || status === 403) return { key: 'fetchAuth', vars: { status } }
    if (status === 404) return { key: 'fetchNotFound' }
    const reach = /could not reach (\S+)/.exec(message)
    if (reach !== null) {
      let host = reach[1]
      try {
        host = new URL(reach[1]).host
      } catch {
        // 原文里的地址读不出来时照原样写。
      }
      return { key: 'fetchUnreachable', vars: { host } }
    }
    if (/has no model listing/.test(message)) return { key: 'fetchUnsupported' }
    if (/did not answer with JSON/.test(message)) return { key: 'fetchNotJson' }
    return { key: 'fetchFailed', vars: { message } }
  }

  const msIsRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value)

  /**
   * 把编辑后的子树写成最少的路径操作。两边都是对象时逐字段往下比，只写改过的叶子，没改的继承字段保持继承（照官方 rc.2 ProviderEditor.tsx:142-159）；数组和其他值整个写。
   * @param {readonly string[]} base 子树在用户层里的路径。
   * @param {unknown} before 原来的子树。
   * @param {Record<string, unknown>} after 编辑后的子树。
   * @returns {{ op: 'set' | 'unset', path: string[], value?: unknown }[]} 路径操作，没有改动时为空。
   */
  function pathOps(base, before, after) {
    const previous = msIsRecord(before) ? before : {}
    const ops = []
    for (const [key, value] of Object.entries(after)) {
      const prior = previous[key]
      if (JSON.stringify(prior) === JSON.stringify(value)) continue
      if (msIsRecord(value) && (prior === undefined || msIsRecord(prior)) && prior !== undefined) ops.push(...pathOps([...base, key], prior, value))
      else ops.push({ op: 'set', path: [...base, key], value })
    }
    for (const key of Object.keys(previous)) if (!(key in after)) ops.push({ op: 'unset', path: [...base, key] })
    return ops
  }

  /**
   * 把一行移到另一个位置；越界时贴到头或尾。
   * @param {readonly object[]} rows 模型行。
   * @param {number} from 原位置。
   * @param {number} to 新位置。
   * @returns {object[]} 新的行。
   */
  function moveModel(rows, from, to) {
    const target = Math.max(0, Math.min(rows.length - 1, to))
    if (from === target || from < 0 || from >= rows.length) return [...rows]
    const next = [...rows]
    const [moved] = next.splice(from, 1)
    next.splice(target, 0, moved)
    return next
  }

  // ---- src/client/model-settings/model-overrides.js ----
  /** 内置模型列表遵循 DSH 的非空 models 语义，并只记录用户实际改过的覆盖字段。 */
  const overrideRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value)
  const sameValue = (left, right) => JSON.stringify(left) === JSON.stringify(right)
  const hasFixedModels = profile => Array.isArray(profile?.models) && profile.models.length > 0

  /** 继承对象按字段递归合并，数组整体替换。unset 后字段会恢复上级值。 */
  function effectiveModelProfile(inherited = {}, own = {}) {
    const value = { ...inherited }
    for (const [field, next] of Object.entries(own)) {
      value[field] = overrideRecord(next) ? effectiveModelProfile(inherited?.[field] ?? {}, next) : next
    }
    return value
  }

  function catalogRowsWithOverrides(catalogRows, overrides) {
    return catalogRows.map(model => ({ ...model, ...(overrideRecord(overrides?.[model.id]) ? overrides[model.id] : {}), id: model.id }))
  }

  /** 按宿主最终写入后的有效对象检查官方 models / modelOverrides 互斥规则。 */
  function modelProfileProblem(profile, inherited = {}) {
    const effective = effectiveModelProfile(inherited, profile)
    const overrides = effective.modelOverrides
    if (overrides === undefined) return undefined
    if (!overrideRecord(overrides) || Object.entries(overrides).some(([id, value]) => !id || !overrideRecord(value) || Object.hasOwn(value, 'id'))) return 'modelOverrideInvalid'
    if (hasFixedModels(effective) && Object.keys(overrides).length > 0) return 'modelSelectionConflict'
    return undefined
  }

  /** 把一次行列表变更合入用户草稿，只写改动的 ID 与字段，并保留目录消失 ID 的覆盖。 */
  function modelProfileForRows(profile, rows, catalogRows, fixed = hasFixedModels(profile), beforeRows = catalogRowsWithOverrides(catalogRows, profile.modelOverrides)) {
    if (sameValue(rows, beforeRows)) return profile
    if (rows.length === 0) throw new Error('modelLastRequired')
    const sameIds = rows.length === beforeRows.length && rows.every((model, index) => model.id === beforeRows[index].id)
    if (fixed) {
      const next = { ...profile, models: rows }
      if (overrideRecord(profile.modelOverrides) && Object.keys(profile.modelOverrides).length === 0) delete next.modelOverrides
      return next
    }
    if (!sameIds) {
      const targetIds = new Set(rows.map(model => model.id))
      const unmatched = Object.fromEntries(Object.entries(profile.modelOverrides ?? {}).filter(([id]) => !targetIds.has(id)))
      const { modelOverrides: _overrides, ...rest } = profile
      return Object.keys(unmatched).length > 0 ? { ...rest, models: rows, modelOverrides: unmatched } : { ...rest, models: rows }
    }
    const overrides = { ...(overrideRecord(profile.modelOverrides) ? profile.modelOverrides : {}) }
    const defaults = new Map(catalogRows.map(model => [model.id, model]))
    rows.forEach((model, index) => {
      const before = beforeRows[index]
      const fields = { ...(overrideRecord(overrides[model.id]) ? overrides[model.id] : {}) }
      for (const field of new Set([...Object.keys(before), ...Object.keys(model)])) {
        if (field === 'id' || sameValue(before[field], model[field])) continue
        if (model[field] === undefined || sameValue(model[field], defaults.get(model.id)?.[field])) delete fields[field]
        else fields[field] = model[field]
      }
      if (Object.keys(fields).length) overrides[model.id] = fields
      else delete overrides[model.id]
    })
    const next = { ...profile }
    if (!hasFixedModels(profile)) delete next.models
    if (Object.keys(overrides).length) next.modelOverrides = overrides
    else delete next.modelOverrides
    return next
  }

  /** 将行列表草稿差异转换成精确的提供商配置路径操作。 */
  function modelProfileOps(basePath, before, after, diffSettings) {
    const beforeProfile = overrideRecord(before) ? before : {}
    const afterProfile = overrideRecord(after) ? after : {}
    const withoutOverrides = profile => Object.fromEntries(Object.entries(profile).filter(([key]) => key !== 'modelOverrides'))
    const operations = diffSettings(basePath, withoutOverrides(beforeProfile), withoutOverrides(afterProfile))
    const oldOverrides = overrideRecord(beforeProfile.modelOverrides) ? beforeProfile.modelOverrides : {}
    const newOverrides = overrideRecord(afterProfile.modelOverrides) ? afterProfile.modelOverrides : {}
    if (Object.keys(oldOverrides).length > 0 && Object.keys(newOverrides).length === 0) {
      operations.push({ op: 'unset', path: [...basePath, 'modelOverrides'] })
      return operations
    }
    for (const id of new Set([...Object.keys(oldOverrides), ...Object.keys(newOverrides)])) {
      const oldFields = overrideRecord(oldOverrides[id]) ? oldOverrides[id] : undefined
      const newFields = overrideRecord(newOverrides[id]) ? newOverrides[id] : undefined
      const path = [...basePath, 'modelOverrides', id]
      if (newFields === undefined) {
        if (oldFields !== undefined) operations.push({ op: 'unset', path })
        continue
      }
      for (const field of new Set([...Object.keys(oldFields ?? {}), ...Object.keys(newFields)])) {
        if (sameValue(oldFields?.[field], newFields[field])) continue
        const fieldPath = [...path, field]
        if (newFields[field] === undefined) operations.push({ op: 'unset', path: fieldPath })
        else operations.push({ op: 'set', path: fieldPath, value: newFields[field] })
      }
    }
    return operations
  }

  /** 恢复跟随预览：固定列表按当前 App 顺序重建，失效 ID 由调用方作为异常列出。 */
  function planCatalogFollowing(profile, catalogRows, beforeRows = profile.models ?? []) {
    if (!catalogRows.length) throw new Error('installed model catalog is unavailable')
    const fixed = Array.isArray(profile.models) ? profile.models : []
    const byId = new Map(fixed.map(model => [model.id, model]))
    const catalogIds = new Set(catalogRows.map(model => model.id))
    const { models: _models, ...rest } = profile
    const rows = catalogRows.map(model => ({
      ...model,
      ...(overrideRecord(profile.modelOverrides?.[model.id]) ? profile.modelOverrides[model.id] : {}),
      ...(byId.get(model.id) ?? {}),
      id: model.id,
    }))
    const result = modelProfileForRows(rest, rows, catalogRows, false, catalogRowsWithOverrides(catalogRows, profile.modelOverrides))
    const invalid = Object.entries(profile.modelOverrides ?? {}).filter(([id]) => !catalogIds.has(id))
      .map(([id, fields]) => ({ id, fields }))
    if (invalid.length > 0) result.modelOverrides = { ...result.modelOverrides, ...Object.fromEntries(invalid.map(({ id, fields }) => [id, fields])) }
    const oldOrder = beforeRows.filter(model => catalogIds.has(model.id)).map(model => model.id)
    const newOrder = catalogRows.filter(model => byId.has(model.id)).map(model => model.id)
    return {
      profile: result,
      overrides: result.modelOverrides ?? {},
      restored: catalogRows.filter(model => !byId.has(model.id)).map(model => model.id),
      invalid,
      outside: fixed.filter(model => !catalogIds.has(model.id)),
      orderChanged: !sameValue(oldOrder, newOrder),
    }
  }

  // ---- src/client/model-settings/retry.js ----
  /** 重试策略：照 DSH 0.2.2-rc.2 官方 RetryPolicyEditor.tsx 的默认值读取和校验（MIT，见 NOTICE）。字段和选项都从 schema 读，DSH 以后加字段或错误码页面自动跟上。 */

  const isPlainObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)

  /** 能写成数字的文字，包括 0.、.5、1e3。 */
  const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu

  /** 初始延迟不能大于最大延迟：两个字段的路径。 */
  const DELAY_ORDER = [['backoff', 'initialDelayMs'], ['backoff', 'maxDelayMs']]

  /**
   * 一个模式分支的模式名。
   * @param {object} branch schema 节点。
   * @returns {string | undefined} 模式名。
   */
  function modeOf(branch) {
    const mode = branch?.dict?.mode?.value
    return typeof mode === 'string' ? mode : undefined
  }

  /**
   * 一个分支里除 mode 以外的字段。
   * @param {object} node 对象节点。
   * @returns {[string, object][]} 字段名和节点。
   */
  function retryFieldsOf(node) {
    return Object.entries(node?.dict ?? {}).filter(([key]) => key !== 'mode')
  }

  /**
   * 错误码数组节点公布的内置选项：元素 union 里 const 分支的值。
   * @param {object} node 数组节点。
   * @returns {string[]} 错误码。
   */
  function retryCodeChoices(node) {
    return (node?.inner?.list ?? []).flatMap(branch => branch.type === 'const' && typeof branch.value === 'string' ? [branch.value] : [])
  }

  /**
   * 读 schema 里的模式和每个字段的默认值。
   * @param {object} schema 设置 schema 操作（getPath、nodeAtPath）。
   * @param {object} node `retryPolicy` 的 schema 节点（模式分支的 union）。
   * @param {unknown} inherited 组合层（不含用户层）的 `retryPolicy`。
   * @returns {{ modes: string[], mode: string, branch: (mode: unknown) => object | undefined, value: (branch: object, path: string[]) => unknown }} 默认值。
   */
  function retryPolicyDefaults(schema, node, inherited) {
    const branches = new Map((node?.list ?? []).flatMap((branch) => {
      const mode = modeOf(branch)
      return mode === undefined ? [] : [[mode, branch]]
    }))
    const modes = [...branches.keys()]
    const stored = schema.getPath(inherited, ['mode'])
    return {
      modes,
      mode: typeof stored === 'string' && branches.has(stored) ? stored : modes[0] ?? '',
      branch: mode => (typeof mode === 'string' ? branches.get(mode) : undefined),
      value: (branch, path) => {
        const value = schema.getPath(inherited, path)
        if (value !== undefined) return value
        return schema.nodeAtPath(branch, path)?.meta?.default
      },
    }
  }

  /**
   * 一个数字字段的问题。
   * @param {object} node 数字节点（meta 里的 min、max、step）。
   * @param {unknown} value 值。
   * @param {(key: string, vars?: object) => string} t 文案。
   * @returns {string | undefined} 原因。
   */
  function numberFailure(node, value, t) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return t('retryValueNumber')
    const { min, max, step } = node.meta ?? {}
    if (step === 1 && !Number.isInteger(value)) return t('retryValueInteger')
    // Number.MIN_VALUE 是 schema 表示「必须大于 0」的写法。
    if (min === Number.MIN_VALUE && value <= 0) return t('retryValuePositive')
    if (typeof min === 'number' && value < min) return t('retryValueMin', { min })
    if (typeof max === 'number' && value > max) return t('retryValueMax', { max })
    return undefined
  }

  /**
   * 草稿里的重试策略哪里不对。DSH 对不合法的策略只记警告，所以必须在页面拦下。
   * @param {object} schema 设置 schema 操作（getPath、nodeAtPath、validate）。
   * @param {object} node `retryPolicy` 的 schema 节点。
   * @param {unknown} policy 草稿里的 `retryPolicy`；undefined 表示用默认。
   * @param {ReturnType<typeof retryPolicyDefaults>} defaults 默认值。
   * @param {(key: string, vars?: object) => string} t 文案。
   * @returns {{ message: string, path?: string[] } | undefined} 第一处问题和它的字段。
   */
  function retryPolicyFailure(schema, node, policy, defaults, t) {
    if (policy === undefined) return undefined
    const whole = () => {
      const message = schema.validate(node, policy)
      return message === undefined ? undefined : { message }
    }
    if (!isPlainObject(policy)) return whole()
    const branch = defaults.branch(policy.mode)
    if (branch === undefined) return whole()
    const read = path => schema.getPath(policy, path) ?? defaults.value(branch, path)
    const check = (owner, base) => {
      for (const [key, field] of retryFieldsOf(owner)) {
        const path = [...base, key]
        if (field.type === 'object') {
          const nested = check(field, path)
          if (nested !== undefined) return nested
        } else if (field.type === 'number') {
          const value = read(path)
          const message = value === undefined ? undefined : numberFailure(field, value, t)
          if (message !== undefined) return { message, path }
        } else if (field.type === 'array') {
          const stored = schema.getPath(policy, path)
          if (stored === undefined) continue
          if (!Array.isArray(stored) || stored.some(code => typeof code !== 'string' || code.length === 0)) return { message: t('retryCodesInvalid'), path }
          if (new Set(stored).size !== stored.length) return { message: t('retryCodesDuplicate'), path }
        }
      }
      return undefined
    }
    const failure = check(branch, [])
    if (failure !== undefined) return failure
    const [lowerPath, upperPath] = DELAY_ORDER
    const lower = read(lowerPath)
    const upper = read(upperPath)
    if (typeof lower === 'number' && typeof upper === 'number' && lower > upper) return { message: t('retryDelayOrder'), path: lowerPath }
    return whole()
  }

  /**
   * 把一个字段改进策略里；改成 undefined 就删掉，删空的对象也一起删。
   * @param {Record<string, unknown>} policy 当前策略。
   * @param {string[]} path 字段路径。
   * @param {unknown} value 新值。
   * @returns {Record<string, unknown>} 新策略。
   */
  function withRetryField(policy, path, value) {
    const [key, ...rest] = path
    if (key === undefined) return policy
    const result = { ...policy }
    const prior = result[key]
    const next = rest.length === 0 ? value : withRetryField(isPlainObject(prior) ? prior : {}, rest, value)
    if (next === undefined || (isPlainObject(next) && Object.keys(next).length === 0)) delete result[key]
    else result[key] = next
    return result
  }

  // ---- src/client/model-settings/discovery.js ----
  /** 「获取可用模型」：安装包目录和提供商返回的列表合在一起，以及加进来的目录外模型缺哪些数据。 */

  /**
   * 合并两份列表。目录里的行在前、按目录顺序，数据用目录的（目录带容量和输入类型，列表接口一般没有）；只在提供商返回里有的排在后面。
   * @param {readonly object[] | undefined} catalog 安装包目录（discoverModels 带 provider 的回答）；自定义的提供商没有。
   * @param {readonly object[] | undefined} live 提供商返回的列表；没查到时 undefined。
   * @param {boolean} acceptsUnlisted 这一家能不能加目录外的模型（目录里的模型协议不统一时不能）。
   * @returns {object[]} 候选，每个带 origin：catalog、provider、both，没有目录时是 endpoint；不能加的带 blocked。
   */
  function mergeCandidates(catalog, live, acceptsUnlisted) {
    const liveIds = new Set((live ?? []).map(model => model.id))
    const catalogIds = new Set((catalog ?? []).map(model => model.id))
    const fromCatalog = (catalog ?? []).map(model => ({ ...model, origin: live === undefined || !liveIds.has(model.id) ? 'catalog' : 'both' }))
    // 没有安装包目录（自定义地址）时整份列表都是向它请求来的，记作 endpoint，不标「仅提供商返回」。
    const onlyLive = (live ?? []).filter(model => !catalogIds.has(model.id)).map(model => ({
      ...model, origin: catalog === undefined ? 'endpoint' : 'provider', ...catalog !== undefined && !acceptsUnlisted ? { blocked: true } : {},
    }))
    return [...fromCatalog, ...onlyLive]
  }

  /**
   * 目录里的提供商，一行目录外的模型缺上下文窗口：DSH 用这一家的默认窗口，压缩的时机可能不对，界面上标「数据不全」。
   * 缺最大输出不算：DSH 把行里写的 maxTokens 当作每次请求的输出上限和压缩时预留的输出，不写才是常态。
   * @param {object} model 模型行。
   * @param {ReadonlySet<string> | undefined} catalogIds 安装包目录里这一家的模型 ID；自定义的提供商传 undefined（它的数据本来就由用户填）。
   * @returns {boolean} 数据不全时为 true。
   */
  function modelDataIncomplete(model, catalogIds) {
    if (catalogIds === undefined || catalogIds.has(model.id)) return false
    return typeof model.contextWindow !== 'number'
  }

  /**
   * 这次失败要不要换一种协议再问：被拒、找不到接口、回答不是列表时换；连不上、超时就不换（换了也连不上，只会多等）。
   * @param {string} message DSH 的报错原文。
   * @returns {boolean} 换的时候为 true。
   */
  function worthAnotherProtocol(message) {
    return /answered (40[0-9])\b|has no model listing|did not answer with JSON|neither a "data" array|no "models" array/.test(message)
  }

  // ---- lib/provider-catalog.js ----
  /** 提供商的产品名、地区和套餐、分类、图标颜色，模型页右栏的条目和搜索。路由标识符来自 DSH 0.2.1-rc.5 的 pi-ai 目录；表里没有的路由显示原标识符。 */

  /*
   * 预设：不在 DSH 自带目录里、做成预先填好地址的自定义提供商的几种，每种是一条线路（按钮上写 label），挂在它那一家的 presets 上。
   * route 是新建时建议的 Provider ID；已添加的按 API 地址认（presetMatching），不按 ID。models 是预先填的模型行，
   * 字段和 DSH 模型目录的一样（id、contextWindow、maxTokens、input、reasoningEfforts、compat），创建时原样写入。
   * 写给人看的字段里有中文的，同一项另带 En 后缀的英文（nameEn、labelEn 等），界面语言不是中文时用它（catalogText）。
   */

  /**
   * 火山方舟：三种都是 OpenAI Chat Completions，按 Agent Plan、Coding Plan、API 排。
   * 地址、获取 API 密钥的页面和模型名照方舟文档（2026-11-19 核对）；两种套餐的地址没有模型列表接口，所以预先填 ark-code-latest。
   */
  const ARK_PRESETS = [
    { label: 'Agent Plan', name: '火山方舟 Agent Plan', nameEn: 'Volcengine Ark Agent Plan', route: 'ark-agent-plan', baseURL: 'https://ark.cn-beijing.volces.com/api/plan/v3', api: 'openai-completions',
      models: [{ id: 'ark-code-latest' }], keyUrl: 'https://ark.volcengine.com/region:cn-beijing/subscription/agent-plan',
      keyNote: 'Agent Plan 使用专属 API 密钥，与火山方舟的其他 API 密钥不通用。',
      keyNoteEn: 'Agent Plan uses its own API key, which does not work interchangeably with other Volcengine Ark API keys.' },
    { label: 'Coding Plan', name: '火山方舟 Coding Plan', nameEn: 'Volcengine Ark Coding Plan', route: 'ark-coding-plan', baseURL: 'https://ark.cn-beijing.volces.com/api/coding/v3', api: 'openai-completions',
      models: [{ id: 'ark-code-latest' }], keyUrl: 'https://ark.volcengine.com/region:cn-beijing/apikey' },
    { label: 'API', name: '火山方舟', nameEn: 'Volcengine Ark', route: 'ark', baseURL: 'https://ark.cn-beijing.volces.com/api/v3', api: 'openai-completions',
      models: [], keyUrl: 'https://ark.volcengine.com/region:cn-beijing/apikey' },
  ]

  /**
   * 一家产品和它的各个变体。variant.tag 写在卡片名称后面；variant.label 是同一家几条线路并排时按钮上的字；keyUrl 是获取 API 密钥的控制台页面。
   * category：domestic 国内、intl 国际、aggregator 聚合平台、cloud 云服务。presets 是这一家的预设（见上），这样的一家没有目录里的 variants。
   * variantNote 写在填写页的线路选择下面。
   */
  const FAMILIES = [
    { id: 'google', name: 'Google Gemini', keywords: ['gemini', 'google', '谷歌'], category: 'intl', color: '#3f7ef3', initials: 'G',
      variants: [{ route: 'google', label: 'API 密钥', labelEn: 'API key', tag: 'API 密钥', tagEn: 'API key', domain: 'generativelanguage.googleapis.com', keyUrl: 'https://aistudio.google.com/apikey' }] },
    { id: 'openai', name: 'OpenAI', keywords: ['gpt', 'chatgpt', 'codex'], category: 'intl', color: '#202022', initials: 'AI', variantLabel: '登录方式', variantLabelEn: 'Sign-in method',
      variants: [
        { route: 'openai', label: 'API 密钥', labelEn: 'API key', tag: 'API 密钥', tagEn: 'API key', domain: 'api.openai.com', keyUrl: 'https://platform.openai.com/api-keys' },
        { route: 'openai-codex', label: 'ChatGPT 账号登录', labelEn: 'ChatGPT sign-in', tag: 'ChatGPT 账号', tagEn: 'ChatGPT account', domain: 'chatgpt.com' },
      ] },
    { id: 'anthropic', name: 'Anthropic', keywords: ['claude'], category: 'intl', color: '#c96a4a', initials: 'A',
      variants: [{ route: 'anthropic', domain: 'api.anthropic.com', keyUrl: 'https://console.anthropic.com/settings/keys' }] },
    { id: 'xiaomi', name: '小米 MiMo', nameEn: 'Xiaomi MiMo', keywords: ['xiaomi', 'mimo', '小米'], category: 'domestic', color: '#ff6a00', initials: 'Mi', variantLabel: '计费方式', variantLabelEn: 'Billing',
      variantNote: '按量计费和 Token Plan 使用不同的 API 密钥。',
      variantNoteEn: 'Pay-as-you-go and Token Plan use different API keys.',
      variants: [
        { route: 'xiaomi', label: '按量计费', labelEn: 'Pay-as-you-go', tag: '按量计费', tagEn: 'Pay-as-you-go', domain: 'api.xiaomimimo.com' },
        { route: 'xiaomi-token-plan-cn', label: 'Token Plan 国内', labelEn: 'Token Plan China', tag: 'Token Plan 国内', tagEn: 'Token Plan China', domain: 'token-plan-cn.xiaomimimo.com' },
        { route: 'xiaomi-token-plan-sgp', label: 'Token Plan 新加坡', labelEn: 'Token Plan Singapore', tag: 'Token Plan 新加坡', tagEn: 'Token Plan Singapore', domain: 'token-plan-sgp.xiaomimimo.com' },
        { route: 'xiaomi-token-plan-ams', label: 'Token Plan 阿姆斯特丹', labelEn: 'Token Plan Amsterdam', tag: 'Token Plan 阿姆斯特丹', tagEn: 'Token Plan Amsterdam', domain: 'token-plan-ams.xiaomimimo.com' },
      ] },
    { id: 'zhipu', name: '智谱 GLM Coding Plan', nameEn: 'Zhipu GLM Coding Plan', keywords: ['zhipu', 'glm', 'z.ai', 'zai', 'bigmodel', '智谱'], category: 'domestic', color: '#3859ff', initials: '智', initialsEn: 'Z', variantLabel: '站点', variantLabelEn: 'Region',
      variants: [
        { route: 'zai-coding-cn', label: '国内', labelEn: 'China', tag: '国内', tagEn: 'China', domain: 'open.bigmodel.cn', keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys' },
        { route: 'zai', label: '国际', labelEn: 'International', tag: '国际', tagEn: 'International', domain: 'api.z.ai' },
      ] },
    { id: 'kimi', name: 'Kimi', keywords: ['moonshot', 'kimi', '月之暗面'], category: 'domestic', color: '#16181d', initials: 'K', variantLabel: '站点', variantLabelEn: 'Region',
      variants: [
        { route: 'moonshotai-cn', label: '国内', labelEn: 'China', tag: '国内', tagEn: 'China', domain: 'api.moonshot.cn', keyUrl: 'https://platform.moonshot.cn/console/api-keys' },
        { route: 'moonshotai', label: '国际', labelEn: 'International', tag: '国际', tagEn: 'International', domain: 'api.moonshot.ai' },
        { route: 'kimi-coding', label: 'Kimi Coding', tag: 'Kimi Coding', domain: 'api.kimi.com' },
      ] },
    // M Plan 和按量计费用同一套 API 地址，只是密钥不同，所以订阅 Key 也填在这两条线路上；获取 API 密钥指向套餐详情页。
    { id: 'minimax', name: 'MiniMax', keywords: ['minimax', 'm plan', 'mplan', '稀宇'], category: 'domestic', color: '#d1475d', initials: 'M', variantLabel: '站点', variantLabelEn: 'Region',
      variantNote: 'M Plan 的 API 密钥（套餐详情页里的订阅 Key，以 sk-cp- 开头）也在这里填写。它与按量计费的 API 密钥不通用，每个站点只能填写其中一种。',
      variantNoteEn: 'Also enter M Plan API keys here (the Subscription Key on the plan details page, which starts with sk-cp-). They do not work interchangeably with pay-as-you-go API keys, and each region takes only one of the two.',
      variants: [
        { route: 'minimax-cn', label: '国内', labelEn: 'China', tag: '国内', tagEn: 'China', domain: 'api.minimaxi.com', keyUrl: M_PLAN_SITES.cn.keyUrl },
        { route: 'minimax', label: '国际', labelEn: 'International', tag: '国际', tagEn: 'International', domain: 'api.minimax.io', keyUrl: M_PLAN_SITES.intl.keyUrl },
      ] },
    { id: 'ark', name: '火山方舟', nameEn: 'Volcengine Ark', keywords: ['ark', 'volcengine', 'volces', '火山', '方舟', '豆包', 'doubao', 'coding plan', 'agent plan'], category: 'domestic', color: '#1664ff', initials: '方', initialsEn: 'Ar',
      variants: [], presets: ARK_PRESETS },
    { id: 'qwen', name: '通义千问 Token Plan', nameEn: 'Qwen Token Plan', keywords: ['qwen', 'aliyun', 'dashscope', '通义', '阿里云', '百炼'], category: 'domestic', color: '#615ced', initials: '通', initialsEn: 'Q', variantLabel: '站点', variantLabelEn: 'Region',
      variants: [
        { route: 'qwen-token-plan-cn', label: '国内', labelEn: 'China', tag: '国内', tagEn: 'China', domain: 'token-plan.cn-beijing.maas.aliyuncs.com' },
        { route: 'qwen-token-plan', label: '国际', labelEn: 'International', tag: '国际', tagEn: 'International', domain: 'token-plan.ap-southeast-1.maas.aliyuncs.com' },
        { route: 'qwen-token-plan-individual', label: '国际个人版', labelEn: 'International (individual)', tag: '国际个人版', tagEn: 'International (individual)', domain: 'token-plan.ap-southeast-1.maas.aliyuncs.com' },
      ] },
    { id: 'deepseek-pi', name: 'DeepSeek（pi-ai）', nameEn: 'DeepSeek (pi-ai)', keywords: ['deepseek', '深度求索'], category: 'domestic', color: '#4d6bfe', initials: 'DS',
      variants: [{ route: 'deepseek', domain: 'api.deepseek.com', keyUrl: 'https://platform.deepseek.com/api_keys' }] },
    { id: 'ant-ling', name: '蚂蚁百灵 Ling', nameEn: 'Ant Ling', keywords: ['ling', 'ant', 'bailing', '蚂蚁', '百灵'], category: 'domestic', color: '#1677ff', initials: 'L',
      variants: [{ route: 'ant-ling', domain: 'api.ant-ling.com' }] },
    { id: 'opencode', name: 'OpenCode', keywords: ['opencode', 'zen', 'go'], category: 'aggregator', color: '#3a3a3c', initials: 'OC', variantLabel: '套餐', variantLabelEn: 'Plan',
      variants: [
        { route: 'opencode-go', label: 'Go', name: 'OpenCode Go', domain: 'opencode.ai', keyUrl: 'https://opencode.ai/auth' },
        { route: 'opencode', label: 'Zen', name: 'OpenCode Zen', domain: 'opencode.ai', keyUrl: 'https://opencode.ai/auth' },
      ] },
    { id: 'openrouter', name: 'OpenRouter', keywords: ['openrouter'], category: 'aggregator', color: '#6467f2', initials: 'OR',
      variants: [{ route: 'openrouter', domain: 'openrouter.ai', keyUrl: 'https://openrouter.ai/settings/keys' }] },
    { id: 'vercel', name: 'Vercel AI Gateway', keywords: ['vercel', 'gateway'], category: 'aggregator', color: '#111111', initials: 'V',
      variants: [{ route: 'vercel-ai-gateway', domain: 'ai-gateway.vercel.sh' }] },
    { id: 'cloudflare-gateway', name: 'Cloudflare AI Gateway', keywords: ['cloudflare', 'gateway'], category: 'aggregator', color: '#f38020', initials: 'CF',
      variants: [{ route: 'cloudflare-ai-gateway', domain: 'gateway.ai.cloudflare.com' }] },
    { id: 'github-copilot', name: 'GitHub Copilot', keywords: ['github', 'copilot'], category: 'aggregator', color: '#24292f', initials: 'GH',
      variants: [{ route: 'github-copilot', domain: 'api.individual.githubcopilot.com' }] },
    { id: 'huggingface', name: 'Hugging Face', keywords: ['huggingface', 'hf'], category: 'aggregator', color: '#e8a400', initials: 'HF',
      variants: [{ route: 'huggingface', domain: 'router.huggingface.co' }] },
    { id: 'xai', name: 'xAI Grok', keywords: ['xai', 'grok'], category: 'intl', color: '#111111', initials: 'X',
      variants: [{ route: 'xai', domain: 'api.x.ai' }] },
    { id: 'mistral', name: 'Mistral', keywords: ['mistral'], category: 'intl', color: '#fa520f', initials: 'Ms',
      variants: [{ route: 'mistral', domain: 'api.mistral.ai' }] },
    { id: 'meta', name: 'Meta Llama API', keywords: ['meta', 'llama'], category: 'intl', color: '#0866ff', initials: 'Me',
      variants: [{ route: 'meta', domain: 'api.meta.ai' }] },
    { id: 'groq', name: 'Groq', keywords: ['groq'], category: 'intl', color: '#f55036', initials: 'Gq',
      variants: [{ route: 'groq', domain: 'api.groq.com' }] },
    { id: 'cerebras', name: 'Cerebras', keywords: ['cerebras'], category: 'intl', color: '#f15a29', initials: 'Ce',
      variants: [{ route: 'cerebras', domain: 'api.cerebras.ai' }] },
    { id: 'fireworks', name: 'Fireworks AI', keywords: ['fireworks'], category: 'intl', color: '#6720ff', initials: 'FW',
      variants: [{ route: 'fireworks', domain: 'api.fireworks.ai' }] },
    { id: 'together', name: 'Together AI', keywords: ['together'], category: 'intl', color: '#0f6fff', initials: 'T',
      variants: [{ route: 'together', domain: 'api.together.ai' }] },
    { id: 'baseten', name: 'Baseten', keywords: ['baseten'], category: 'intl', color: '#2a6f5b', initials: 'B',
      variants: [{ route: 'baseten', domain: 'inference.baseten.co' }] },
    { id: 'nvidia', name: 'NVIDIA NIM', keywords: ['nvidia', 'nim'], category: 'intl', color: '#76b900', initials: 'NV',
      variants: [{ route: 'nvidia', domain: 'integrate.api.nvidia.com' }] },
    { id: 'radius', name: 'Radius', keywords: ['radius'], category: 'intl', color: '#5a5d64', initials: 'R',
      variants: [{ route: 'radius', domain: 'radius.pi.dev' }] },
    { id: 'bedrock', name: 'Amazon Bedrock', keywords: ['aws', 'amazon', 'bedrock'], category: 'cloud', color: '#ff9900', initials: 'AWS',
      variants: [{ route: 'amazon-bedrock', domain: 'bedrock-runtime.amazonaws.com' }] },
    { id: 'azure', name: 'Azure OpenAI', keywords: ['azure', 'microsoft'], category: 'cloud', color: '#0078d4', initials: 'Az',
      variants: [{ route: 'azure', domain: 'openai.azure.com' }] },
    { id: 'vertex', name: 'Google Vertex AI', keywords: ['vertex', 'gcp', 'gemini', 'google cloud'], category: 'cloud', color: '#4a86e8', initials: 'V',
      variants: [{ route: 'google-vertex', label: 'Vertex AI', domain: 'aiplatform.googleapis.com' }] },
    { id: 'cloudflare-workers', name: 'Cloudflare Workers AI', keywords: ['cloudflare', 'workers'], category: 'cloud', color: '#f38020', initials: 'CF',
      variants: [{ route: 'cloudflare-workers-ai', domain: 'api.cloudflare.com' }] },
  ]

  /** DSH 自带的两条 DeepSeek 线路：用 DSH 自己的设置（llm-deepseek）和账号，不在 pi-ai 目录里。按这个顺序排在国内和全部的最前面。 */
  const BUILT_IN = {
    'deepseek-account': { name: 'DeepSeek 账号', nameEn: 'DeepSeek account', color: '#4d6bfe', initials: 'DS', keywords: ['deepseek', '深度求索', '账号', 'account'] },
    'deepseek-official': { name: 'DeepSeek', tag: 'API 密钥', tagEn: 'API key', color: '#4d6bfe', initials: 'DS', domain: 'api.deepseek.com', keyUrl: 'https://platform.deepseek.com/api_keys',
      keywords: ['deepseek', '深度求索'] },
  }

  /** 左边的分类，按这个顺序显示；表外的目录路由有时在「全部」前面加「其他」（categoriesOf）。「已添加」按行列出，不按产品合并。 */
  const CATEGORIES = ['common', 'added', 'domestic', 'intl', 'aggregator', 'cloud', 'all']

  /**
   * 「常用」的条目和顺序，「自定义模型 API」由页面放在最前面。字符串是条目的 ID；带 routes 的只列这几条线路，
   * 可以借别家的线路（Gemini 借 Vertex AI，Vertex AI 同时还在「云服务」里）。目录里没有的跳过。
   */
  const COMMON = [
    'deepseek-account', 'deepseek-official', { id: 'opencode', routes: ['opencode-go'] }, 'kimi', 'zhipu', 'minimax', 'ark',
    'openai', { id: 'google', routes: ['google', 'google-vertex'] }, 'anthropic', 'xai',
  ]

  const BY_ROUTE = new Map(FAMILIES.flatMap(family => family.variants.map(variant => [variant.route, { family, variant }])))
  /** 各家的预设合在一起，按 FAMILIES 的顺序（火山方舟三种）；页面按 route 找，已添加的按 API 地址认。 */
  const PRESETS = FAMILIES.flatMap(family => family.presets ?? [])
  /** 预设的 route → 它那一家：图标和填写页顶上的名字用这一家的。route 在全部预设里不重复。 */
  const PRESET_HOME = new Map(FAMILIES.flatMap(family => (family.presets ?? []).map(preset => [preset.route, family])))

  /** 目录里写给人看的字段。 */
  const TEXT_FIELDS = ['name', 'label', 'tag', 'variantLabel', 'variantNote', 'keyNote', 'initials']

  /**
   * 目录项（一家、一条线路或一种预设）按界面语言取显示字段。只用于显示：写进配置、参与比较和当键的值照读原对象。
   * @param {object} item 目录项。
   * @param {'zh' | 'en'} [lang] 界面语言。
   * @returns {object} 中文界面是原对象；英文界面是换上 En 字段的拷贝，换掉的中文名并进 keywords，照样搜得到。
   */
  function catalogText(item, lang = 'zh') {
    if (lang === 'zh') return item
    const shown = { ...item }
    for (const field of TEXT_FIELDS) if (item[`${field}En`] !== undefined) shown[field] = item[`${field}En`]
    if (item.keywords !== undefined && shown.name !== item.name) shown.keywords = [...item.keywords, item.name]
    return shown
  }

  /**
   * 预设属于哪一家，按 route 认。
   * @param {{ route: string }} preset 预设。
   * @param {'zh' | 'en'} [lang] 界面语言。
   * @returns {object | undefined} FAMILIES 里的那一家；不是预设时为 undefined。
   */
  function presetFamilyOf(preset, lang) {
    const family = PRESET_HOME.get(preset.route)
    return family === undefined ? undefined : catalogText(family, lang)
  }

  /**
   * 一条路由在卡片上怎么显示。
   * @param {string} route 路由标识符。
   * @param {{ displayName?: string, defaultBaseURL?: string }} [entry] DSH 目录里的这一行。
   * @param {'zh' | 'en'} [lang] 界面语言；自定义提供商的显示名称不随它变。
   * @returns {{ name: string, tag?: string, domain?: string, color: string, initials: string, keyUrl?: string, familyId?: string, known: boolean }}
   */
  function routeMeta(route, entry = {}, lang = 'zh') {
    const builtIn = Object.hasOwn(BUILT_IN, route) ? BUILT_IN[route] : undefined
    if (builtIn !== undefined) {
      const { keywords: _keywords, nameEn: _nameEn, tagEn: _tagEn, ...meta } = catalogText(builtIn, lang)
      return { ...meta, known: true }
    }
    const hit = BY_ROUTE.get(route)
    if (hit !== undefined) {
      const family = catalogText(hit.family, lang), variant = catalogText(hit.variant, lang)
      return {
        name: variant.name ?? family.name,
        ...variant.name === undefined && variant.tag !== undefined ? { tag: variant.tag } : {},
        domain: variant.domain, color: family.color, initials: family.initials,
        ...variant.keyUrl === undefined ? {} : { keyUrl: variant.keyUrl },
        familyId: family.id, known: true,
      }
    }
    const name = entry.displayName !== undefined && entry.displayName.length > 0 ? entry.displayName : route
    const domain = hostFrom(entry.defaultBaseURL)
    // 按预设建的自定义提供商：用预设那一家的图标和这一种获取 API 密钥的页面，名字照它自己的显示名称。
    const preset = presetMatching(entry.defaultBaseURL)
    if (preset !== undefined) {
      const home = presetFamilyOf(preset, lang)
      return { name, ...domain === undefined ? {} : { domain }, color: home.color, initials: home.initials, keyUrl: preset.keyUrl, known: false }
    }
    return { name, ...domain === undefined ? {} : { domain }, color: '#5a5d64', initials: initialsOf(name), known: false }
  }

  /**
   * 用量页写的线路名：目录里的线路按界面语言取，按站点、计费方式分线路的那几家带线路标签（MiniMax · China），写法和宿主的 providerNameOf（lib/usage-overview.js）相同。
   * @param {string} route Provider ID。
   * @param {'zh' | 'en'} lang 界面语言。
   * @returns {string | undefined} 名字；表里没有的线路返回 undefined。
   */
  function routeTitle(route, lang) {
    const meta = routeMeta(route, {}, lang)
    if (!meta.known) return undefined
    return meta.tag !== undefined && BY_ROUTE.get(route)?.family.variantLabel !== undefined ? `${meta.name} · ${meta.tag}` : meta.name
  }

  /** 余额与额度里 DSH 自带的两条 MiniMax 路由的名字：宿主（lib/quota-adapters.js）给中文的一份，英文界面由网页端换成 nameEn。 */
  const M_PLAN_NAMES = {
    [M_PLAN_SITES.cn.route]: { name: 'MiniMax M Plan 国内', nameEn: 'MiniMax M Plan China' },
    [M_PLAN_SITES.intl.route]: { name: 'MiniMax M Plan 国际', nameEn: 'MiniMax M Plan International' },
  }

  /**
   * 余额与额度一行的名字按界面语言取。
   * @param {string} id 接口里的提供方 id。
   * @param {string} text 这一行写的字：名字，后面可能接着套餐名。
   * @param {'zh' | 'en'} lang 界面语言。
   * @returns {string} 内置的两条 MiniMax 路由在英文界面换成英文名；自定义提供商的显示名称原样。
   */
  function quotaTitle(id, text, lang) {
    const known = Object.hasOwn(M_PLAN_NAMES, id) ? M_PLAN_NAMES[id] : undefined
    return lang === 'zh' || known === undefined || !text.startsWith(known.name) ? text : known.nameEn + text.slice(known.name.length)
  }

  /**
   * API 地址和哪一种预设相同，按 baseUrlKey（lib/base-url.js）比。
   * @param {string | undefined} url 自定义提供商的 API 地址。
   * @returns {(typeof PRESETS)[number] | undefined} 预设；都不同时为 undefined。
   */
  function presetMatching(url) {
    const key = baseUrlKey(url)
    return key === undefined ? undefined : PRESETS.find(preset => baseUrlKey(preset.baseURL) === key)
  }

  function hostFrom(url) {
    if (url === undefined) return undefined
    try {
      return new URL(url).host
    } catch {
      // 目录给的地址读不出来时不显示域名。
      return undefined
    }
  }

  /**
   * 没在表里的提供商用名字的头两个字符当图标。
   * @param {string} name 显示名称。
   * @returns {string} 一到两个字符，拉丁字母大写。
   */
  function initialsOf(name) {
    const latin = name.match(/[A-Za-z0-9]+/g)
    if (latin !== null && /^[A-Za-z]/.test(name)) return latin.slice(0, 2).map(word => word[0]).join('').toUpperCase() || name.slice(0, 2)
    return [...name.trim()][0] ?? '?'
  }

  /**
   * 一个条目：一家产品，带它在这里列出的线路。name 是条目上写的名字：只列一条线路、这条线路有自己的产品名时用它（OpenCode Go），否则用这一家的名字。
   * @param {object} family 这一家。
   * @param {object[]} variants 线路。
   * @param {'builtin' | 'catalog' | 'preset' | 'other' | 'custom'} kind 来源：内置、目录、预设、表外的目录路由、自定义。
   * @returns {object} 条目。
   */
  function entryOf(family, variants, kind) {
    const name = variants.length === 1 && variants[0].name !== undefined ? variants[0].name : family.name
    return { family, name, variants, allAdded: variants.every(variant => variant.added), category: family.category, kind }
  }

  /**
   * 模型页右栏的条目：两条 DeepSeek 内置线路、按产品合并的目录路由和预设（每家排在 FAMILIES 里自己的位置）、表外的目录路由和自定义的提供商，按这个顺序（也是「全部」的顺序）。
   * 每条线路标明 added；已添加的带 provider（打开它的详情用的 Provider ID），预设的带 preset，familyId 是它自己那一家（打开填写页用）。
   * @param {readonly { provider: string, configured: boolean, declared?: boolean, displayName?: string, defaultBaseURL?: string }[]} rows DSH 目录拼好的行，不含协议混合的提供商的伴随条目。
   * @param {{ account?: boolean, lang?: 'zh' | 'en' }} [options] account：DeepSeek 账号能登录（目录里还没有这一行时也列出，标成没添加）；lang：界面语言。
   * @returns {{ family: object, name: string, variants: object[], allAdded: boolean, category: string, kind: string }[]} 条目。
   */
  function pickerEntries(rows, { account = false, lang = 'zh' } = {}) {
    const entries = []
    for (const [route, item] of Object.entries(BUILT_IN)) {
      const builtIn = catalogText(item, lang)
      const own = rows.find(row => row.provider === route)
      if (own === undefined && !(route === 'deepseek-account' && account)) continue
      const added = own?.configured === true
      const family = { id: route, name: builtIn.name, keywords: builtIn.keywords, category: 'domestic', color: builtIn.color, initials: builtIn.initials }
      entries.push(entryOf(family, [{ route, ...builtIn.tag === undefined ? {} : { tag: builtIn.tag }, ...builtIn.domain === undefined ? {} : { domain: builtIn.domain },
        added, ...added ? { provider: route } : {}, familyId: route }], 'builtin'))
    }
    const catalog = rows.filter(row => row.declared !== true && !Object.hasOwn(BUILT_IN, row.provider))
    const byRoute = new Map(catalog.map(row => [row.provider, row]))
    // 自定义的提供商：API 地址和预设相同的算那一种预设已添加，每种认第一个。
    const declared = rows.filter(row => row.declared === true && row.configured)
    const presetRow = new Map()
    const matchedRow = new Map()
    for (const preset of PRESETS) {
      const hit = declared.find(row => !presetRow.has(row.provider) && presetMatching(row.defaultBaseURL) === preset)
      if (hit !== undefined) {
        presetRow.set(hit.provider, preset)
        matchedRow.set(preset, hit)
      }
    }
    for (const source of FAMILIES) {
      const family = catalogText(source, lang)
      if (family.presets !== undefined) {
        entries.push(entryOf(family, family.presets.map((preset) => {
          const hit = matchedRow.get(preset)
          return { route: preset.route, label: preset.label, domain: hostFrom(preset.baseURL), keyUrl: preset.keyUrl, preset,
            added: hit !== undefined, ...hit === undefined ? {} : { provider: hit.provider, ...hit.displayName === undefined ? {} : { displayName: hit.displayName } }, familyId: family.id }
        }), 'preset'))
        continue
      }
      const variants = family.variants.filter(variant => byRoute.has(variant.route)).map((variant) => {
        const added = byRoute.get(variant.route).configured
        return { ...catalogText(variant, lang), added, ...added ? { provider: variant.route } : {}, familyId: family.id }
      })
      if (variants.length > 0) entries.push(entryOf(family, variants, 'catalog'))
    }
    for (const row of catalog) {
      if (BY_ROUTE.has(row.provider)) continue
      const meta = routeMeta(row.provider, row, lang)
      const family = { id: row.provider, name: meta.name, keywords: [row.provider], category: 'other', color: meta.color, initials: meta.initials }
      entries.push(entryOf(family, [{ route: row.provider, domain: meta.domain, added: row.configured, ...row.configured ? { provider: row.provider } : {}, familyId: row.provider }], 'other'))
    }
    for (const row of declared) {
      if (presetRow.has(row.provider)) continue
      const meta = routeMeta(row.provider, row, lang)
      const family = { id: row.provider, name: meta.name, keywords: [row.provider], category: 'custom', color: meta.color, initials: meta.initials }
      entries.push(entryOf(family, [{ route: row.provider, domain: meta.domain, added: true, provider: row.provider, familyId: row.provider }], 'custom'))
    }
    return entries
  }

  /**
   * 左边要显示的分类：有表外的目录路由时在「全部」前面加「其他」。
   * @param {ReturnType<typeof pickerEntries>} entries 条目。
   * @returns {string[]} 分类。
   */
  function categoriesOf(entries) {
    return [...CATEGORIES.slice(0, -1), ...entries.some(entry => entry.category === 'other') ? ['other'] : [], 'all']
  }

  /**
   * 一个分类下的条目。「常用」照 COMMON 的顺序和线路；「全部」是所有条目；「已添加」按行列出，不在这里。
   * @param {ReturnType<typeof pickerEntries>} entries 条目。
   * @param {string} category 分类。
   * @returns {ReturnType<typeof pickerEntries>} 这一类的条目。
   */
  function entriesIn(entries, category) {
    if (category === 'all') return entries
    if (category === 'common') {
      // 自定义线路的 Provider ID 可能与产品 ID 同名，常用只从内置产品和预设选线路。
      const products = entries.filter(entry => entry.kind !== 'custom' && entry.kind !== 'other')
      const byId = new Map(products.map(entry => [entry.family.id, entry]))
      const variants = products.flatMap(entry => entry.variants)
      return COMMON.flatMap((spec) => {
        const { id, routes } = typeof spec === 'string' ? { id: spec, routes: undefined } : spec
        const home = byId.get(id)
        if (home === undefined) return []
        if (routes === undefined) return [home]
        const picked = routes.flatMap(route => variants.filter(variant => variant.route === route))
        return picked.length === 0 ? [] : [entryOf(home.family, picked, home.kind)]
      })
    }
    return entries.filter(entry => entry.category === category)
  }

  /**
   * 按产品名、中文名、别名、域名和路由标识符搜。名字开头相同的排最前，其次是别的关键词开头相同，再次是包含。
   * @param {ReturnType<typeof pickerEntries>} entries 候选。
   * @param {string} query 输入。
   * @returns {ReturnType<typeof pickerEntries>} 匹配的候选。
   */
  function searchEntries(entries, query) {
    const needle = query.trim().toLowerCase()
    if (needle.length === 0) return entries
    const ranked = []
    entries.forEach((entry, index) => {
      const name = entry.family.name.toLowerCase()
      const keys = [name, ...(entry.family.keywords ?? []), ...entry.variants.flatMap(variant => [variant.route, variant.provider ?? '', variant.displayName ?? '', variant.domain ?? '', variant.label ?? ''])]
        .map(key => key.toLowerCase()).filter(key => key.length > 0)
      let rank
      if (name.startsWith(needle)) rank = 0
      else if (keys.some(key => key.startsWith(needle) || key.split(/[\s.\-（）()]+/).some(word => word.startsWith(needle)))) rank = 1
      else if (keys.some(key => key.includes(needle))) rank = 2
      if (rank !== undefined) ranked.push({ entry, index, rank })
    })
    ranked.sort((left, right) => left.rank - right.rank || left.index - right.index)
    return ranked.map(item => item.entry)
  }

  // ---- src/client/model-settings/status.js ----
  /** 把 DSH 的提供商目录、设置和凭据拼成卡片上的状态；拼接规则照 DSH 0.2.1-rc.5 内置模型页（MIT，见 NOTICE）。 */


  /**
   * 把已注册的路由和可配置的目录拼成一张表：DeepSeek 账号、DeepSeek 在前，其余按目录顺序。
   * @param {readonly { id: string, name: string }[]} registered `llm.listProviders` 的结果。
   * @param {readonly object[]} directory `llm.listConfigurableProviders` 的结果。
   * @returns {object[]} 目录行。
   */
  function joinDirectory(registered, directory) {
    const active = new Set(registered.map(provider => provider.id))
    const declared = new Set(directory.map(entry => entry.provider))
    const rows = directory.map(entry => ({
      provider: entry.provider,
      displayName: entry.displayName,
      settingsNs: entry.settingsNs,
      settingsPath: [...entry.settingsPath],
      active: active.has(entry.provider),
      ...entry.declared === undefined ? {} : { declared: entry.declared },
      ...entry.defaultBaseURL === undefined ? {} : { defaultBaseURL: entry.defaultBaseURL },
      ...entry.baseURLEnv === undefined ? {} : { baseURLEnv: entry.baseURLEnv },
      ...entry.nativeAuth === undefined ? {} : { nativeAuth: entry.nativeAuth },
      ...entry.error === undefined ? {} : { error: entry.error },
    }))
    for (const provider of registered) {
      if (!declared.has(provider.id)) rows.push({ provider: provider.id, displayName: provider.name, settingsNs: '', settingsPath: [], active: true })
    }
    const rank = id => id === 'deepseek-account' ? 0 : id === 'deepseek-official' ? 1 : 2
    return rows.map((row, index) => ({ row, index })).sort((a, b) => rank(a.row.provider) - rank(b.row.provider) || a.index - b.index).map(item => item.row)
  }

  /**
   * 还有哪些提供商从这个凭据名读 key：配置里点名了凭据的按点名的；没点名的按目录给的环境变量名和内置页派生的名字（页面也按这些名字找它的 key）。
   * 删除提供商、新建自定义提供商前查它：有别人在用，凭据就不删；新建的 ID 派生出这个名字时，要选共用还是单独存一把。
   * @param {readonly object[]} rows 拼好的行。
   * @param {string} ref 凭据名。
   * @param {string} self 自己的路由标识符，不算在内。
   * @returns {string[]} 在用它的路由标识符。
   */
  function credentialUsers(rows, ref, self) {
    return rows.filter((row) => {
      const provider = row.entry.provider
      if (provider === self || provider === 'deepseek-account' || inheritsOriginKey(row, rows)) return false
      if (row.apiKeyEnv !== undefined) return row.apiKeyEnv === ref
      return deriveKeyRef(provider) === ref || (row.entry.nativeAuth?.env ?? []).includes(ref)
    }).map(row => row.entry.provider)
  }

  /**
   * 配置里显式点名了这个凭据名的别的提供商。目录里同一家的几个入口按 DSH 的设计共用一个环境变量名（例如 opencode 和 opencode-go），
   * 给其中一个存 key 本来就会换掉它们共用的那把；只有别人显式点名了它，按派生名给目录里的提供商存 key 才会悄悄盖掉别人的。
   * 伴随条目的凭据名是从原提供商继承来的（原提供商没点名时用目录的环境变量名），视同原提供商：原提供商自己没点名，它也不算点名。
   * @param {readonly object[]} rows 拼好的行。
   * @param {string} ref 凭据名。
   * @param {string} self 自己的路由标识符，不算在内。
   * @returns {string[]} 点名了它的路由标识符。
   */
  function credentialNamedBy(rows, ref, self) {
    return rows.filter(row => row.entry.provider !== self && row.apiKeyEnv === ref && !inheritsOriginKey(row, rows)).map(row => row.entry.provider)
  }

  /**
   * 详情页替换密钥时算作「别的提供商也在用这个凭据名」的路由：
   * 1. 配置里显式点名了它的（含同目录的另一家，排除继承原提供商凭据名的伴随条目）；
   * 2. 已配置且按目录环境变量名（nativeAuth.env）或派生名读取它的提供商，排除同属目录里按 DSH 设计共用同一个环境变量名的兄弟入口（例如 opencode 与 opencode-go）。
   * @param {readonly object[]} rows 拼好的行。
   * @param {string} ref 当前要写入的凭据名。
   * @param {object} selfRow 当前正在编辑的提供商行。
   * @returns {string[]} 需要提示「两边一起换还是只换这一家」的路由标识符。
   */
  function credentialReplaceSharers(rows, ref, selfRow) {
    const self = selfRow.entry.provider
    const selfCatalogEnv = selfRow.entry.declared !== true && (selfRow.entry.nativeAuth?.env ?? []).includes(ref)
    return rows.filter((row) => {
      const provider = row.entry.provider
      if (provider === self || provider === 'deepseek-account' || inheritsOriginKey(row, rows)) return false
      if (row.apiKeyEnv !== undefined) return row.apiKeyEnv === ref
      if (row.configured !== true) return false
      const readsEnv = deriveKeyRef(provider) === ref || (row.entry.nativeAuth?.env ?? []).includes(ref)
      if (!readsEnv) return false
      const peerCatalogEnv = row.entry.declared !== true && (row.entry.nativeAuth?.env ?? []).includes(ref)
      return !(selfCatalogEnv && peerCatalogEnv)
    }).map(row => row.entry.provider)
  }

  /**
   * 凭据名被别的提供商用着、这一家要单独存一把时的新凭据名：原名去掉 `_API_KEY` 加 `_2_API_KEY`，
   * 已经有哪一行点名、派生或按目录环境变量名读它，或者凭据库/环境里已经存在，就换成 3、4……。
   * @param {readonly object[]} rows 拼好的行。
   * @param {string} ref 被占用的凭据名。
   * @param {Iterable<string>} [extraTaken] 额外已知已被占用的凭据名（例如 credentials.describe 查出的现有凭据或环境变量）。
   * @returns {string} 没有哪一行在读且未在 extraTaken 里出现过的凭据名。
   */
  function separateKeyRef(rows, ref, extraTaken = []) {
    const taken = new Set([...rows.flatMap(row => [row.apiKeyEnv, deriveKeyRef(row.entry.provider), ...row.entry.nativeAuth?.env ?? []]), ...extraTaken])
    const base = ref.endsWith('_API_KEY') ? ref.slice(0, -'_API_KEY'.length) : ref
    let n = 2
    while (taken.has(`${base}_${n}_API_KEY`)) n += 1
    return `${base}_${n}_API_KEY`
  }

  /**
   * 凭据库里这个凭据名的状态，从点名它、派生出它或检查过它的那一行取；选「共用」时据此判断对方存没存密钥。
   * @param {readonly object[]} rows 拼好的行。
   * @param {string} ref 凭据名。
   * @returns {{ configured?: boolean, source?: string, masked?: string } | undefined} 状态；没有哪一行带着它时 undefined。
   */
  function credentialInfoOf(rows, ref) {
    for (const row of rows) {
      if (row.apiKeyEnv === ref && row.credential !== undefined) return row.credential
      if (row.apiKeyEnv === undefined && deriveKeyRef(row.entry.provider) === ref && row.derivedCredential !== undefined) return row.derivedCredential
      if (row.credentialChecks?.[ref] !== undefined) return row.credentialChecks[ref]
    }
    return undefined
  }

  /**
   * 这一行是不是从原提供商继承凭据名的伴随条目：凭据名和原提供商实际在用的一样（lib/companion.js 的 companionKeyRef）。
   * @param {object} row 拼好的行。
   * @param {readonly object[]} rows 全部行。
   * @returns {boolean} 是时为 true。
   */
  function inheritsOriginKey(row, rows) {
    if (row.companionOf === undefined) return false
    const origin = rows.find(candidate => candidate.entry.provider === row.companionOf.origin)
    if (origin === undefined) return false
    return row.apiKeyEnv === companionKeyRef(origin.entry.provider, { apiKeyEnv: origin.apiKeyEnv }, origin.entry.nativeAuth?.env)
  }

  /**
   * 标出伴随条目（协议混合的提供商的目录外模型，lib/companion.js）：只认插件自己建的（ownCompanion），并且原提供商是目录里的、已经配置。
   * 原提供商不在了的伴随条目不标，列表上照常显示成一家，能看、能删。
   * @param {readonly object[]} rows 拼好的行。
   * @param {(route: string) => unknown} profileOf 读这个 Provider ID 的配置。
   * @returns {object[]} 行；伴随条目带 `companionOf: { origin, api }`。
   */
  function markCompanions(rows, profileOf) {
    const byId = new Map(rows.map(row => [row.entry.provider, row]))
    const isCatalog = origin => byId.has(origin) && byId.get(origin).entry.declared !== true
    return rows.map((row) => {
      const parsed = ownCompanion(row.entry.provider, profileOf(row.entry.provider), isCatalog)
      return parsed !== undefined && byId.get(parsed.origin).configured === true ? { ...row, companionOf: parsed } : row
    })
  }

  /**
   * 这一家现在能不能用来对话：路由已注册，配置里点名的凭据也有值。
   * @param {object} row 拼好的行。
   * @returns {boolean} 能用时为 true。
   */
  function providerUsable(row) {
    if (!row.entry.active) return false
    if (row.entry.provider === 'deepseek-account') return row.accountAvailable === true
    if (row.apiKeyEnv === undefined) return true
    return row.credential?.configured === true
  }

  /**
   * 这一行实际用来存 key 的凭据名：配置里写了就用配置的，没写就用内置页的派生规则。
   * @param {object} row 拼好的行。
   * @returns {string} 凭据名。
   */
  function keyRefOf(row) {
    return row.apiKeyEnv ?? deriveKeyRef(row.entry.provider)
  }

  /**
   * 卡片和详情页头部的状态，只有短文字；DSH 报错的原文写在详情页的标题行下面。
   * 按顺序取第一个成立的：已停用、检查失败、已登录、未运行、配置有误、模型读取失败、密钥。
   * @param {object} row 拼好的行。
   * @param {{ check?: { ok: boolean, reason?: string, status?: number, message?: string }, catalogFailure?: string, credentialError?: boolean }} [extra] 这次打开设置后的检查结果和模型目录的错误。
   * @returns {{ tone: 'ok' | 'warn' | 'err' | 'idle', key: string, vars?: Record<string, string> }} 颜色和文案键。
   */
  function rowStatus(row, extra = {}) {
    if (row.disabled) return { tone: 'idle', key: 'statusDisabled' }
    if (extra.check?.ok === false) return { tone: 'err', key: 'statusCheckFailed' }
    if (row.entry.provider === 'deepseek-account') return { tone: 'ok', key: 'statusSignedIn' }
    // 配置在、DSH 却没有把它注册成路由：写明没有运行，不再落到下面的密钥状态。
    if (row.entry.active === false) return { tone: 'err', key: 'statusNotRunning' }
    if (row.entry.error !== undefined) return { tone: 'err', key: 'statusCatalogError' }
    if (extra.catalogFailure !== undefined) return { tone: 'err', key: 'statusCatalogUnread' }
    if (extra.credentialError) return { tone: 'idle', key: 'statusUnknown' }
    const named = row.apiKeyEnv !== undefined
    const info = named ? row.credential : row.derivedCredential
    if (info?.configured === true) {
      return info.source === 'env'
        ? { tone: 'ok', key: 'statusEnv', vars: { name: keyRefOf(row) } }
        : { tone: 'ok', key: 'statusKeyConfigured' }
    }
    if (!named) {
      const detected = Object.entries(row.credentialChecks ?? {}).find(([, check]) => check.configured)
      if (detected !== undefined) return { tone: 'ok', key: 'statusEnv', vars: { name: detected[0] } }
      // Gemini API 没有密钥不能用，DSH 却照样注册它（官方 rc.2 protocol-rules.ts:1-5）。
      if (protocolNeedsKey(row.api)) return { tone: 'warn', key: 'statusKeyMissing' }
      if ((row.entry.nativeAuth?.env ?? []).length === 0) return { tone: 'ok', key: 'statusNoKeyNeeded' }
      if (row.credentialChecks === undefined) return { tone: 'idle', key: 'statusUnknown' }
      return { tone: 'warn', key: 'statusKeyMissing' }
    }
    if (info === undefined) return { tone: 'idle', key: 'statusUnknown' }
    return { tone: 'warn', key: 'statusKeyMissing' }
  }

  /**
   * 卡片第二行用的模型数和默认模型，来自 `models.catalog`。
   * 协议混合的提供商的伴随条目在列表上不单列：它们的模型算进原提供商，默认模型在伴随条目里时也写在原提供商的卡片上。
   * @param {string} provider 路由标识符。
   * @param {{ default?: { provider: string, model: string }, groups?: { id: string, models: { id: string }[] }[], failures?: { id: string, message: string }[] } | undefined} catalog 模型目录。
   * @param {string[]} [companions] 这一家的伴随条目的路由标识符。
   * @returns {{ count?: number, defaultModel?: string, failure?: string }} 能读到的部分。
   */
  function catalogFactsOf(provider, catalog, companions = []) {
    if (catalog === undefined) return {}
    const own = [provider, ...companions]
    const groups = (catalog.groups ?? []).filter(candidate => own.includes(candidate.id))
    const failure = catalog.failures?.find(candidate => candidate.id === provider)
    return {
      ...groups.length === 0 ? {} : { count: groups.reduce((sum, group) => sum + group.models.length, 0) },
      ...own.includes(catalog.default?.provider) ? { defaultModel: catalog.default.model } : {},
      ...failure === undefined ? {} : { failure: failure.message },
    }
  }

  /** 名字里带 oauth 的引用是登录凭据，不当 API 密钥显示（照官方 rc.2 ProviderEditor.tsx:434）。 */
  const isOauthRef = name => /oauth/i.test(name)

  /**
   * 详情页密钥框的状态，照官方 rc.2：凭据文件里存着的显示打码预览、能清除；环境变量来的只说明来源；都没有时未配置。
   * @param {object} row 拼好的行。
   * @param {readonly string[]} users 还在用同一个凭据名的别的提供商（credentialUsers 的结果）；有人在用时不能在这里清除。
   * @returns {{ state: 'saved' | 'env' | 'unset', ref: string, masked?: string, envHint?: string, canClear: boolean }} 状态。
   */
  function keyViewOf(row, users) {
    const named = row.apiKeyEnv !== undefined
    const ref = keyRefOf(row)
    const info = named ? row.credential : row.derivedCredential
    if (info?.configured === true) {
      if (info.source === 'file') return { state: 'saved', ref, masked: info.masked ?? '', canClear: info.writable === true && users.length === 0 }
      return { state: 'env', ref, canClear: false }
    }
    if (!named) {
      const detected = Object.entries(row.credentialChecks ?? {}).find(([name, check]) => check.configured && !isOauthRef(name))
      if (detected !== undefined) return { state: 'env', ref: detected[0], canClear: false }
    }
    const envHint = named ? undefined : (row.entry.nativeAuth?.env ?? []).find(name => !isOauthRef(name))
    return { state: 'unset', ref, ...envHint === undefined ? {} : { envHint }, canClear: false }
  }

  // ---- src/client/model-settings/copy.js ----
  /** 界面文字。中文照 DESIGN.md：DSH 模型页已有的说法照用，删除确认、校验提示等和内置页一字不差。 */

  const MODEL_SETTINGS_ZH = {
    nav: '模型', title: '模型', categories: '分类',
    catalogLang: 'zh',
    modelSwitchPrompt: '切换模型时提示',
    auxiliaryDefaultModel: '默认辅助模型', auxiliaryAutomatic: '自动', auxiliaryDefault: '默认', auxiliaryUnavailable: '不可用',
    auxiliaryAutomaticHint: '按配置顺序选择第一个可用的模型。如果都不可用，就使用主模型。',
    auxiliaryHint: '用于生成会话标题、自动审查等任务。单项任务的模型可在对应插件中设置。',
    auxiliaryConflict: '这些设置刚在其他位置修改，已重新读取。请重新选择。',
    back: '模型',
    loadFailedSettings: '无法读取最新设置，请重试',
    loadFailedCredentials: '无法读取 API 密钥状态，请重试',
    loadFailedCatalog: '无法读取当前模型目录。请重试后再保存模型列表或切换提供商状态。',
    loadFailed: '加载提供商目录失败：{message}', retry: '重试', readOnly: '当前部署的设置文档为只读。',
    saved: '已保存 {provider}。',
    emptyTitle: '暂无可用模型', emptyBody: '添加模型提供商并填写 API 密钥后即可开始对话。',
    emptyDeepSeek: '填写 DeepSeek API 密钥', emptyOther: '添加其他提供商',
    statusCheckFailed: '检查失败：{reason}', statusSignedIn: '已登录', statusCatalogError: '配置有误', statusCatalogUnread: '无法读取模型',
    statusEnv: '已检测到环境变量 {name}', statusKeyConfigured: 'API 密钥已配置', statusKeyMissing: '未配置 API 密钥',
    statusNoKeyNeeded: '不需要 API 密钥', statusUnknown: 'API 密钥状态未知',
    metaModels: '{count} 个模型', metaDefault: '默认模型 {model}', customTag: '自定义',
    search: '搜索名称或域名，例如 gemini、智谱',
    catcommon: '常用', catadded: '已添加', catdomestic: '国内', catintl: '国际', cataggregator: '聚合平台', catcloud: '云服务', catall: '全部', catother: '其他',
    customEntry: '自定义模型 API', customEntryHint: '兼容 OpenAI、Anthropic 或 Gemini 协议的地址，例如中转站或自部署服务',
    variantAdded: '{label}（已添加）', variantStatus: '{label}：{status}', noMatch: '未找到“{query}”', addWithCustom: '用自定义模型 API 添加',
    changeProtocol: '更改',
    accountSignedOut: '尚未登录', accountSignIn: '登录', accountStarting: '正在发起登录…', accountWaiting: '请在浏览器中继续',
    accountFailed: '登录失败', accountExpired: '登录已超时', accountRetry: '重新登录',
    accountCopyLink: '复制登录链接', accountCopied: '链接已复制', accountCopyFailed: '复制失败',
    keyField: 'API 密钥', keyConfigured: '已配置', keyUnset: '未配置', keyFromEnv: '已检测到环境变量',
    keyHintNew: '保存后只显示部分字符。',
    keyHintEnv: '当前使用环境变量 {name}；填写 API 密钥后优先使用所填密钥。', keyHintEnvAlt: '也可以设置环境变量 {name}。',
    keyGet: '获取 API 密钥', keyNotNeeded: '此提供商无需 API 密钥。',
    keyBlank: '请输入 API 密钥；留空则保持已存储的密钥。', keyIllegalCharacters: '该 API 密钥格式错误，请检查。',
    modelsFromCatalog: '模型来自内置模型目录（{count} 个），添加后可在详情页修改。', modelsFromCatalogPlain: '模型来自内置模型目录，添加后可在详情页修改。',
    cancel: '取消', addAction: '添加', adding: '添加中…',
    customTitle: '添加模型提供商 · 自定义模型 API', displayName: '显示名称', routeId: 'Provider ID',
    routeIdHint: '凭据名：{ref}。Provider ID 以小写字母开头，可用小写字母、数字和短横线，短横线不能连续使用，也不能放在末尾；创建后不可更改。',
    routeIdHintEmpty: '以小写字母开头，可用小写字母、数字和短横线，短横线不能连续使用，也不能放在末尾；凭据名由它生成，创建后不可更改。',
    customRouteInvalid: '需以小写字母开头，之后可用小写字母、数字和短横线；短横线不能连续使用，也不能放在末尾。', customRouteTaken: '此 ID 已被其他提供商使用。',
    keyRefTakenSave: '凭据名 {ref} 已被 {provider} 使用。在此保存会覆盖其 API 密钥。如需使用不同的 API 密钥，请先在 cordis.patch.yml 中为 {provider} 设置其他凭据名。',
    keySharers: '{provider} 等 {count} 个提供商',
    keyShareNotice: '凭据名 {ref} 已被 {provider} 使用。', keyShareNoticeId: '凭据名 {ref} 已被 {provider} 使用。也可以改用其他 ID。',
    keyShareOption: '与 {provider} 共用 API 密钥', keySeparateOption: '使用单独的 API 密钥',
    keyReuseChoose: '凭据名已被占用，请选择此线路要使用的 API 密钥',
    keyReuseOption: '使用已有的 API 密钥',
    keyReuseNote: '此 API 地址将使用已有的密钥。本次输入的密钥不会保存。',
    keyShareSaved: '使用 {provider} 已保存的 API 密钥（{masked}）。修改共用密钥会影响所有使用该密钥的提供商。如需单独使用，请选择“使用单独的 API 密钥”。',
    keyShareSavedPlain: '使用 {provider} 已保存的 API 密钥。修改共用密钥会影响所有使用该密钥的提供商。如需单独使用，请选择“使用单独的 API 密钥”。',
    keyShareEnv: '使用环境变量 {ref} 中的 API 密钥，与 {provider} 共用。修改共用密钥会影响所有使用该密钥的提供商。如需单独使用，请选择“使用单独的 API 密钥”。',
    keyShareUnsaved: '{provider} 尚未保存此 API 密钥。在此处填写后，两处均使用该密钥。',
    keySeparateNote: '密钥将保存到新的凭据名 {ref}，不影响 {provider}。', keyShareChoose: '请选择是否与 {provider} 共用 API 密钥。',
    keyReplaceNotice: '{provider} 也在使用凭据名 {ref}。', keyReplaceBoth: '同时替换', keyReplaceBothNote: '{provider} 也会改用新的 API 密钥。',
    keyReplaceOnly: '只替换 {name}', keyReplaceOnlyNote: '新密钥将保存到凭据名 {ref}，不影响 {provider}。',
    keyReplaceChoose: '请选择是否同时替换 {provider} 的 API 密钥。',
    protocol: 'API 协议', 'protocol.openai-completions': 'OpenAI Chat Completions', 'protocol.openai-responses': 'OpenAI Responses',
    'protocol.anthropic-messages': 'Anthropic Messages', 'protocol.google-generative-ai': 'Gemini API',
    protocolAuto: '自动（{name}）', protocolDetected: '{name}（获取模型时自动识别）', protocolOnFetch: '获取模型时自动识别',
    gone: '未找到该提供商，可能已在其他位置删除。',
    baseUrl: 'API 地址', requestPreview: '实际请求地址：{url}', baseUrlDefault: '没有默认地址',
    customBaseUrlInvalid: '请输入有效的 HTTP 或 HTTPS 地址。', customNeedsBaseUrl: '自定义模型 API 需要填写 API 地址。',
    customNeedsModels: '自定义模型 API 至少需要一个模型。', create: '创建提供商', creating: '创建中…',
    models: '模型', modelsCount: '{count} 个', modelsInherited: '正在使用内置目录的全部模型', modelsInheritedFixed: '正在使用基础配置中的模型列表', modelsCustomized: '已自定义模型目录',
    resetModels: '恢复默认', addModel: '添加模型', removeModel: '删除模型', fetchModels: '获取可用模型', fetching: '正在询问提供商…',
    fixedModelsNotice: '模型列表已固定，内置目录中有 {count} 个模型未显示。恢复时也会恢复此前删除的模型。',
    fixedModelsInherited: '模型列表由基础配置固定，请由该配置的维护者恢复使用内置目录。',
    fixedModelsDirectoryFailed: '模型列表已固定。无法读取内置模型目录，暂时无法显示缺少的模型数。',
    fixedModelsDirectoryLoading: '模型列表已固定，正在读取内置模型目录。',
    followCatalog: '恢复内置目录',
    followCatalogTitle: '恢复使用内置模型目录',
    followCatalogDescription: '确认后只修改本页内容，点击“保存”后才写入设置。',
    followCatalogRestored: '查看将恢复的 {count} 个模型',
    followCatalogSummary: '将恢复 {models} 个模型，保留 {changes} 处修改。{order}',
    followCatalogOrderChanged: '模型顺序将改为内置目录的顺序。',
    followCatalogOrderSame: '顺序与内置目录相同。',
    followCatalogChanged: '模型设置已更改，请重新操作。',
    followCatalogMove: '{model} 将移到“目录外的模型”，使用 {protocol}。',
    followCatalogDuplicate: '无法移动 {model}：“目录外的模型”中已有相同 ID 的模型。请先删除其中一个。',
    followCatalogProtocol: '无法移动 {model}：无法确定它使用的协议。请先从模型列表中删除此模型。',
    followCatalogDestination: '无法移动 {model}：对应协议的设置已被占用，或没有可用地址。请先从模型列表中删除此模型；协议被占用时，也可以在提供商列表中处理占用它的条目。',
    followCatalogInvalidOverride: '内置目录已移除模型 {model}，已保存的修改为 {fields}。点击“删除修改并恢复”会删除这些修改，否则请取消。',
    followCatalogRemoveInvalid: '删除修改并恢复',
    invalidOverridesPrompt: '{models} 将不在列表中，为其保存的修改无法保留。继续操作会删除这些修改。',
    invalidOverridesRemove: '删除并继续',
    invalidOverridesMergeRemove: '删除、合并并继续',
    retiredOverrideMergePrompt: '内置目录里已经没有 {models}。为这些模型保存的修改将并入对应模型行。字段值冲突时，请选择要保留的值。',
    retiredOverrideMergeContinue: '合并并继续',
    retiredOverrideFieldConflict: '{model} 的 {field} 与已保存的修改不一致',
    retiredOverrideChoice: '{model} 的 {field} 冲突',
    retiredOverrideChoicePlaceholder: '选择要保留的值',
    retiredOverrideKeepRow: '保留当前行（{value}）',
    retiredOverrideKeepSaved: '保留已保存的修改（{value}）',
    modelValueEnabled: '开启',
    modelValueDisabled: '关闭',
    modelValueCustom: '自定义值',
    fixedModelsCount: '模型列表已固定，内置目录中有 {count} 个模型未显示。恢复时也会恢复此前删除的模型。',
    fixedModelsNoneMissing: '模型列表已固定，内置目录中的模型均已在列表中。',
    modelSelectionConflict: '固定模型列表与单个模型的修改不能同时生效。请检查当前设置和基础配置，保留其中一种。',
    modelLastRequired: '模型列表未更改，请至少保留一个模型',
    modelOverridesMissing: '以下模型不在内置模型目录中，为这些模型保存的修改已失效：{models}。',
    modelOverridesMissingRemove: '点击“保存”会移除这些修改，其他模型的修改不受影响。', pendingEditFirst: '请先完成或取消上方的处理',
    modelOverridesRemoved: '已移除为以下模型保存的修改：{models}。',
    modelOverridesInherited: '以下模型不在内置模型目录中，基础配置中为这些模型保存的修改已失效：{models}。请由该配置的维护者移除。',
    saveOverridesMissing: '保存失败：为 {model} 保存的修改已失效，读取内置模型目录后才能移除。请在目录读取成功后重新保存。',
    followCatalogEmpty: '内置模型目录为空，当前没有可恢复的模型。',
    resetLocalOverrides: '恢复默认',
    followCatalogOverrides: '将保留的模型修改',
    followCatalogOutside: '将移到“目录外的模型”',
    catalogLoading: '正在读取内置模型目录…',
    followCatalogUnavailable: '无法读取内置模型目录。请重试后再编辑模型列表。',
    modelConfigConflict: '模型列表和单个模型的修改不能同时配置。请编辑固定模型列表。',
    modelOverrideInvalid: '为单个模型保存的设置无效。请检查 cordis.patch.yml 中的 modelOverrides。',
    followField: '{model}：{field} {value}', followCustomValues: '含 {count} 项自定义值', modelCompat: '兼容设置',
    fetchTitle: '选择模型', fetchDescription: '该提供商的可用模型。', fetchSearch: '搜索模型',
    pickAll: '全部 {count}', pickAdded: '已添加 {count}', pickNotAdded: '未添加 {count}', pickAddAll: '添加全部', pickRemoveAll: '删除全部', pickEmptyAdded: '列表中暂无模型。', pickEmptyNotAdded: '列表中的模型均已添加。', close: '关闭', done: '完成',
    fetchNoMatches: '没有匹配的模型。',
    fetchEmpty: '该提供商没有列出任何模型，请手动添加。', fetchFailed: '获取失败：{message}', fetchNeedsBaseUrl: '请先填写 API 地址，再获取。',
    fetchAuth: '获取失败：API 密钥被拒绝（HTTP {status}）。检查 API 密钥后重试，或通过“添加模型”手动填写。',
    fetchNotFound: '获取失败：未找到模型列表接口（HTTP 404）。检查 API 地址，或通过“添加模型”手动填写。',
    fetchUnreachable: '获取失败：无法连接 {host}。检查 API 地址和网络。',
    fetchUnsupported: '此协议不提供可读取的模型列表，请通过“添加模型”手动填写。',
    fetchNotJson: '获取失败：模型列表接口返回的不是 JSON。检查 API 地址。',
    modelId: '模型 ID', modelName: '显示名称', modelNamePlaceholder: '留空时使用模型 ID', contextWindow: '上下文窗口',
    maxTokens: '最大输出 token 数', capacityPlaceholder: '使用提供商默认值', inputTypes: '输入类型', inputText: '文本', inputImage: '图片',
    capReasoning: '推理', modelReasoning: '推理等级', modelReasoningLevel: '档位', modelReasoningValue: 'API 参数值',
    modelReasoningAdd: '添加档位', modelReasoningRemove: '删除档位', modelReasoningOffValuePlaceholder: '关闭思考',
    modelIdRequired: '模型 ID 不能为空。', modelIdDuplicate: '模型 ID 不能重复。', modelNameInvalid: '显示名称不能为空。',
    modelContextInvalid: '上下文窗口换算后必须是正整数的 Token 数，例如 131072、256K 或 1M。', modelMaxTokensInvalid: '最大输出 Token 数换算后必须是正整数，例如 8192、64K 或 1M。',
    modelReasoningValueRequired: 'Off 以外的档位都需要填写 API 参数值，且参数值不能为空字符串。',
    modelReasoningNeedsLevel: '至少添加一个 Off 以外的档位；不需要思考请关闭推理等级。',
    modelRowFailure: '模型 {index}：{message}', defaultModel: '默认',
    check: '检查连接', checking: '正在检查…', checkNeedsKey: '填写并保存 API 密钥后才能检查。',
    checkOk: '可用：使用 {model} 检查，耗时 {seconds} 秒（{time}）', checkFailedLine: '{reason}（使用 {model} 检查，{time}）',
    reasonauth: 'API 密钥无效（HTTP {status}）。重新填写 API 密钥后再检查。',
    reasonforbidden: '无权使用此模型（HTTP 403）。在提供商控制台确认已开通。',
    reasonrate: '请求过多或额度已用尽（HTTP 429）。稍后重试，或在提供商控制台查看额度。',
    reasonnotFound: '未找到接口或模型（HTTP 404）。检查 API 地址和模型 ID。', reasonnetwork: '无法连接 {host}。检查网络或代理。',
    reasontimeout: '{seconds} 秒内没有响应。', reasonnoModel: '此提供商没有可用模型，先添加模型再检查。',
    reasonother: '{message}',
    shortauth: 'API 密钥无效（HTTP {status}）', shortforbidden: '没有权限（HTTP 403）', shortrate: '请求过多或额度已用尽（HTTP 429）',
    shortnotFound: '未找到接口或模型（HTTP 404）', shortnetwork: '无法连接 {host}', shorttimeout: '{seconds} 秒内没有响应',
    shortnoModel: '没有可用的模型', shortother: '{message}',
    customized: '高级设置', customizedSummary: 'API 地址、重试策略和 ID', credentialName: '凭据名',
    advancedHint: '其余字段在 cordis.patch.yml 中，请直接编辑对应段。',
    providerEnabled: '启用', statusDisabled: '已停用', variantDisabled: '{label}（已停用）',
    providerEnabledHint: '停用后，模型选择器中不显示此提供商的模型，也不查询余额和额度。API 密钥和设置保留。',
    providerDirty: '请先保存或取消修改，再切换启用状态。',
    providerModelsRemoved: '已启用。以下模型不在内置模型目录中，已移除这些模型和为其保存的修改：{models}。',
    providerModelsGone: '无法启用：模型列表中的模型都不在内置模型目录中（{models}）。请删除此提供商后重新添加。',
    providerDisableTitle: '停用 {provider}？', providerDisable: '停用',
    providerDisableDescription: '默认模型 {model} 属于此提供商。停用后，新建会话需要重新选择模型。',
    providerReadFailed: '无法读取已停用的提供商。请重试后再修改 API 密钥或切换提供商状态。',
    providerWriteFailed: '无法更改提供商设置。请重试。',
    providerChanged: '提供商设置已更改。请确认当前设置后重试。',
    providerCleanupFailed: '提供商已启用，但未能清除停用时保存的副本。',
    deleteProvider: '删除 {provider}', deleteTitle: '删除 {provider}？',
    deleteDescription: '删除 {provider} 会移除其配置；其使用的凭证（如有）由其他位置管理，将会保留。',
    deleteDescriptionWithCredential: '删除 {provider} 会移除其配置和存储的 API 密钥。', deleting: '正在删除 {provider}…',
    save: '保存', saving: '正在保存…', saveFailed: '保存失败：{message}',
    reloadFailed: '已保留本页的修改。重新加载成功后，这些修改将被替换。',
    conflict: '打开此页期间，这些设置已在其他位置修改。请重新加载，或返回后重新打开，本页未保存的修改将丢失。', reload: '重新加载',
    accountNote: '模型列表来自账号。如需修改单个模型的设置，请在 cordis.patch.yml 中编辑。',
    statusNotRunning: '未运行',
    keyPlaceholder: '输入 API 密钥', keyPlaceholderEnv: '留空使用环境认证（{name}）', keyRemovedPlaceholder: '粘贴新的 API 密钥，留空则保存后清除',
    keyReveal: '显示密钥', keyHide: '隐藏密钥', keyClear: '清除', keyUndo: '撤销',
    keyReplacePending: '保存后替换已保存的 API 密钥。', keyRemovePending: '保存后清除已保存的 API 密钥。',
    keyRemovePendingEnv: '保存后清除已保存的 API 密钥，之后使用环境认证（{name}）。',
    keyChanged: 'API 密钥版本已更改，本次未修改密钥。重新加载会放弃本页的修改。',
    keyChangedAdd: '提供商已添加，但 API 密钥版本已更改。请在提供商详情页核对密钥。',
    keyChangedAfterSave: '设置已保存。API 密钥版本已更改，本次未修改密钥。请重新加载。',
    keyChangedDelete: 'API 密钥已在其他位置更改。请关闭对话框，核对后再删除提供商。',
    keyChangedKept: 'API 密钥已在其他位置更改',
    keyRemoveChanged: '配置已保存，无法确认 API 密钥的使用情况，已保留密钥。请重新加载配置。',
    keyRemoveApplied: '配置已保存，API 密钥未清除。请点击“保存”重试。{message}',
    keyTakenNoClear: '此 API 密钥与 {provider} 共用，无法在此清除。',
    checkNeedsSave: '请保存 API 地址、协议或模型的修改后再检查。',
    keyRollbackFailed: '凭据名 {ref} 无法使用，未能还原配置。请重新加载并核对凭据名。',
    keyWriteChanged: '设置已写入，但无法确认当前使用该凭据的提供商。密钥未保存，请核对后重试。',
    keyRetryOccupied: '凭据名 {ref} 已保存过密钥。', keyRetryTarget: '将改用凭据名 {ref}。',
    keyProbeFailed: '无法确认凭据名是否可用，请重试。',
    keyCheckPending: '保存 API 密钥后才能检查。', fetchNeedsSave: '保存 API 密钥和 API 地址的修改后才能获取。', fetchNeedsCancel: '请先取消 API 密钥和 API 地址的修改，再获取可用模型。保存模型列表后可以重新修改。', protocolNeedsKey: 'Gemini API 需要 API 密钥。',
    modelReasoningLevelsOnly: 'Gemini API 仅支持 minimal、low、medium、high 和 xhigh，参数值须与档位名称相同。请修改或删除不符合要求的档位。',
    retryPolicy: '重试策略', retryModeDefault: '默认（{mode}）', retryModeNormal: '仅临时错误', retryModeAlways: '所有错误',
    retryAlwaysHint: '失败的请求会持续重试，直到成功或本轮被停止。', retryMaxRetries: '最大重试次数', retryCodes: '错误码',
    retryCodeEmptyResponse: '空响应', retryCodeRateLimit: '请求限流', retryCodeServer: '服务器错误', retryCodeTimeout: '超时', retryCodeTransport: '网络错误',
    retryCodeStreamClosed: '流提前结束', retryCodeMalformedResponse: '响应格式错误', retryCodeInvalidToolArguments: '工具参数无效', retryCodeQuota: '额度已用尽',
    retryCodeCustom: '自定义错误码', retryCodeAdd: '添加', retryInitialDelay: '初始延迟 (ms)', retryMaxDelay: '最大延迟 (ms)', retryJitter: '抖动比例', retryBackoff: '退避',
    retryValueNumber: '请输入数字。', retryValueInteger: '请输入整数。', retryValuePositive: '必须大于 0。', retryValueMin: '不能小于 {min}。', retryValueMax: '不能大于 {max}。',
    retryCodesInvalid: '错误码必须是非空文本。', retryCodesDuplicate: '每个错误码只能出现一次。', retryDelayOrder: '初始延迟不能大于最大延迟。',
    sourceCatalogAndLive: '内置模型目录（{catalog} 个）和 {host} 返回的列表（{live} 个，{time} 获取）。',
    sourceCatalogOnly: '内置模型目录（{catalog} 个）。无法获取 {provider} 的列表：{reason}。',
    sourceLive: '{url} 返回的列表（{live} 个，{time} 获取）。',
    livenoKey: '没有可用的 API 密钥', livenoCredentials: '凭据服务不可用', liveauth: 'API 密钥被拒绝（HTTP {status}）', livestatus: '提供商返回 HTTP {status}',
    livenetwork: '无法连接 {host}', livetimeout: '{seconds} 秒内没有响应', liveunsupported: '此提供商的 API 协议不提供模型列表', livenoBaseUrl: '没有 API 地址',
    livebadKey: 'API 密钥格式错误', liveunknownProvider: '不是目录里的提供商', liveother: '{message}',
    livenoCatalog: '无法读取内置模型目录，无法确定此提供商的 API 协议', livebadBaseUrl: '高级设置里的 API 地址无效',
    onlyFromProvider: '仅提供商返回', onlyFromProviderBlocked: '仅提供商返回 · 此提供商的模型协议不统一，DSH 无法添加目录外的模型', dataIncomplete: '数据不全',
    modelsCustomizedPending: '已自定义模型目录（保存后不再随内置目录更新）',
    modelsEmpty: '模型选择器中将不显示任何模型；目录外 ID 仍可直接发送。',
    setDefault: '设为默认模型', setDefaultNeedsSave: '保存后才能设为默认模型', moveUp: '上移', moveDown: '下移', moveFirst: '移到最前', moveLast: '移到最后',
    reorderModel: '调整模型顺序', reorderModelHelp: '拖动排序，或使用上下方向键调整顺序。', rowMenu: '{model} 的操作',
    defaultSaved: '已将 {model} 设为默认模型。', defaultFailed: '设为默认模型失败：{reason}',
    defaultnotSavable: '当前部署不能保存默认模型', defaultunknownModel: 'DSH 找不到此模型', defaultother: '{message}',
    companionModels: '目录外的模型', companionModelsMeta: '{count} 个 · 模型选择器中显示在“{names}”下', companionName: '{provider}（{protocol}）',
    companionModelsEmpty: '该提供商的模型协议不统一，目录外的模型在此添加，每个模型需选择协议',
    companionAddBlocked: '此提供商的模型协议不统一，目前没有可用于目录外模型的协议。',
    modelOutsideCatalog: '以下模型不在内置模型目录中，无法使用：{ids}。',
    modelOutsideCatalogRemove: '请从模型列表中删除，删除后才能保存此页的修改。',
    modelOutsideCatalogReplace: '模型列表至少需要一个模型，请先点击“获取可用模型”添加，再删除这些模型并保存。',
    modelOutsideCatalogReadd: '如需继续使用，请在“目录外的模型”中重新添加并选择协议。',
    modelIdNotInCatalog: '不在内置模型目录中', modelOutsideCatalogLeft: '请先删除无法使用的模型（剩余 {count} 个）',
    modelInCatalog: '“{id}”在内置模型目录中，可删除此行，改用上方的“获取可用模型”将其加入模型列表。',
    saveNeedsApi: '保存失败：DSH 无法确定模型“{model}”使用的协议。{provider} 的模型协议不统一，目录外的模型需添加到“目录外的模型”中并选定协议。',
    saveRouteNeedsApi: '无法保存模型“{model}”。请在 {provider} 的配置中指定 API 协议。',
    onlyFromProviderVia: '仅提供商返回 · 按 {protocol} 添加', deleteDescriptionWithCompanions: '目录外的模型（{names}）也一并删除。',
    onlyFromProviderUnusabletemplate: '仅提供商返回 · {protocol} 的地址由环境变量组成，不能添加目录外的模型',
    onlyFromProviderUnusablenoBase: '仅提供商返回 · 内置目录里没有 {protocol} 的统一地址，不能添加目录外的模型',
    onlyFromProviderUnusableheaders: '仅提供商返回 · {protocol} 的请求需要此提供商专用的请求头，不能添加目录外的模型',
    companionAddress: '{protocol} 的地址', companionAddressOverride: '{url}（{provider} 的 API 地址）', companionAddressCatalog: '{url}（内置目录的地址）',
    companionAddressNote: '{provider} 在高级设置中填写了 API 地址，目录外模型的请求默认也发送到该地址。该地址只支持一种协议时，其他协议的请求会失败，可改用内置目录中的地址。',
    companionAddressStale: '{provider} 的地址设置或内置目录有变化，原来的地址 {old} 已不在可选范围内，保存后改为 {url}。',
    companionCatalogMissing: '无法读取内置模型目录，目录外模型使用的地址无法核对，此页暂时不能保存。',
    companionNoAddress: '{protocol} 没有可用的地址。请先将这些模型改用其他协议，或删除这些模型。',
    setDefaultProtocolPending: '保存协议的修改后才能设为默认模型',
    onlyFromProviderOccupied: '仅提供商返回 · {protocol} 的条目已由“{name}”占用，无法添加',
    protocolOccupied: '{protocol}（已由“{name}”占用）',
    companionOccupied: '{protocol} 的条目已由“{name}”占用，无法添加这些模型。请改用其他协议，或在列表中打开“{name}”确认是否保留。',
    companionCompatStale: '{protocol} 的兼容设置和内置目录不一致，保存后改为：{compat}。', compatNone: '无',
    defaultDangling: '默认模型 {model} 所在的条目已删除，该模型现位于“{name}”中。', defaultRepair: '设为默认模型',
    deleteCredentialLeft: '配置已删除，凭据名 {ref} 下保存的 API 密钥未能删除：{message}',
    defaultMoved: '默认模型 {model} 已改到“{name}”下。', defaultMoveFailed: '默认模型 {model} 的协议已更改，默认设置未能同步更新：{reason}。请在“目录外的模型”中重新设为默认模型。',
    // 「更新能力数据」：入口、改动清单和结果提示。
    capUpdate: '更新模型能力数据',
    capChangeCount: '{count} 处不同',
    capDataDate: '数据日期：{date}',
    capIncompleteRefresh: '上次刷新的数据不完整，未采用',
    capDescription: '改动清单列出的上下文窗口、输入类型和推理等级字段将按模型能力数据更新，已填写的值会被覆盖。这些模型的最大输出 token 数不变。',
    capFetching: '正在获取最新的模型能力数据…',
    capFetchFailed: '获取失败：{reason}。改用 {date} 的数据。',
    capSourceLive: '模型能力数据 · {date} · 实时获取',
    capSourceCache: '{date} 实时数据的缓存',
    capSourceBundled: '安装包内的版本（{date}）',
    capGroupMeta: '{models} 个模型 · {changes} 处不同',
    capUnknownTitle: '没有能力数据的模型',
    capUnknownMeta: '{count} 个 · 未变更',
    capNoChanges: '没有变更',
    capNoChangesHint: '根据现有模型能力数据和协议限制，没有可应用的修改。',
    capApply: '更新 {count} 处',
    capDone: '已更新 {models} 个模型，共 {changes} 处。',
    capDoneDraft: '已更新 {models} 个模型，共 {changes} 处。保存后写入。',
    capOverridesStale: '{provider} 的以下模型不在内置模型目录中，更新时会移除为这些模型保存的全部修改：{models}。',
    capOverridesRemoved: '{provider} 的以下模型不在内置模型目录中，已移除为这些模型保存的修改：{models}。',
    capNotWritten: '{failed} 没有写入：{message}',
    capModelOutsideCatalog: '模型列表中的 {model} 不在内置模型目录中，请打开该提供商的页面删除',
    capConflict: '这些设置刚在其他位置修改，已重新读取。请再次选择“更新模型能力数据”。',
    capUnreadable: '{provider}：无法读取模型列表，未检查。',
    capPlanFailed: '无法读取待检查的模型行：{message}',
    // 现抓失败的原因：认得的几类写明出错的地址和关键数字。
    capFailTimeout: '{source} 在 {ms} 毫秒内没有响应',
    capFailHttp: '{source} 返回 HTTP {status}',
    capFailNetwork: '无法从 {source} 获取完整数据（{detail}）',
    capFailJson: '{source} 返回的内容不是合法 JSON（{detail}）',
    capFailJsonRoot: '{source} 返回的 JSON 顶层不是对象',
    capFailSize: '{source} 返回的内容超过大小上限（{bytes} 字节）',
    capUnset: '未设置',
    capEffortsOff: '关闭',
  }

  const MODEL_SETTINGS_EN = {
    nav: 'Models', title: 'Models', categories: 'Categories',
    catalogLang: 'en',
    modelSwitchPrompt: 'Prompt when switching models',
    auxiliaryDefaultModel: 'Default auxiliary model', auxiliaryAutomatic: 'Automatic', auxiliaryDefault: 'Default', auxiliaryUnavailable: 'Unavailable',
    auxiliaryAutomaticHint: 'Automatic follows the profile order and uses the primary model if none are available.',
    auxiliaryHint: 'Used for tasks like naming sessions and running automatic reviews. To choose a model for one task, open its plugin settings.',
    auxiliaryConflict: 'These settings just changed elsewhere and have been reloaded. Choose again.',
    back: 'Models',
    loadFailedSettings: 'Could not load the latest settings. Try again.',
    loadFailedCredentials: 'Could not check API key status. Try again.',
    loadFailedCatalog: 'Could not load the current model catalog. Retry before saving the model list or changing provider status.',
    loadFailed: 'Failed to load the provider directory: {message}', retry: 'Retry', readOnly: 'The settings document of this deployment is read-only.',
    saved: 'Saved {provider}.',
    emptyTitle: 'No model is available yet', emptyBody: 'Add a model provider and enter its API key to start chatting.',
    emptyDeepSeek: 'Enter DeepSeek API key', emptyOther: 'Add another provider',
    statusCheckFailed: 'Check failed: {reason}', statusSignedIn: 'Signed in', statusCatalogError: 'Configuration error', statusCatalogUnread: 'Could not load models',
    statusEnv: 'Env var detected: {name}', statusKeyConfigured: 'API key configured', statusKeyMissing: 'API key missing',
    statusNoKeyNeeded: 'No API key needed', statusUnknown: 'API key state unknown',
    metaModels: '{count} models', metaDefault: 'Default model {model}', customTag: 'Custom',
    search: 'Search by name or domain, e.g. gemini',
    catcommon: 'Common', catadded: 'Added', catdomestic: 'China', catintl: 'International', cataggregator: 'Aggregators', catcloud: 'Cloud', catall: 'All', catother: 'Other',
    customEntry: 'Custom model API', customEntryHint: 'An OpenAI-, Anthropic- or Gemini-compatible endpoint, such as a relay or a self-hosted service',
    variantAdded: '{label} (added)', variantStatus: '{label}: {status}', noMatch: 'Nothing matches “{query}”.', addWithCustom: 'Add as a custom model API',
    changeProtocol: 'Change protocol',
    accountSignedOut: 'Not signed in', accountSignIn: 'Sign in', accountStarting: 'Starting sign in…', accountWaiting: 'Continue in your browser',
    accountFailed: 'Could not sign in', accountExpired: 'Sign in timed out', accountRetry: 'Sign in again',
    accountCopyLink: 'Copy sign-in link', accountCopied: 'Link copied', accountCopyFailed: 'Copy failed',
    keyField: 'API key', keyConfigured: 'Configured', keyUnset: 'Not configured', keyFromEnv: 'Env var detected',
    keyHintNew: 'Only part of the key is shown after saving.',
    keyHintEnv: 'Using environment variable {name}; a key entered here takes precedence.', keyHintEnvAlt: 'You can also set the environment variable {name}.',
    keyGet: 'Get an API key', keyNotNeeded: 'This route needs no API key.',
    keyBlank: 'Enter an API key; leave the field empty to keep the stored key.', keyIllegalCharacters: 'This API key is malformed. Check it.',
    modelsFromCatalog: 'Models come from the catalog shipped with the installation ({count}); change them on the detail page after adding.', modelsFromCatalogPlain: 'Models come from the catalog shipped with the installation; change them on the detail page after adding.',
    cancel: 'Cancel', addAction: 'Add', adding: 'Adding…',
    customTitle: 'Add model provider · Custom model API', displayName: 'Display name', routeId: 'Provider ID',
    routeIdHint: 'Credential name: {ref}. The provider ID starts with a lowercase letter and uses lowercase letters, digits and hyphens; no consecutive or trailing hyphens; fixed after creation.',
    routeIdHintEmpty: 'Starts with a lowercase letter; lowercase letters, digits and hyphens only, with no consecutive or trailing hyphens. The credential name derives from it and is fixed after creation.',
    customRouteInvalid: 'Start with a lowercase letter, then use lowercase letters, digits and hyphens, with no consecutive or trailing hyphens.', customRouteTaken: 'Another provider already uses this ID.',
    keyRefTakenSave: 'The credential name {ref} is already used by {provider}. Saving here would overwrite its API key. To use separate API keys, first give {provider} a different credential name in cordis.patch.yml.',
    keySharers: '{provider} and {more} more',
    keyShareNotice: 'The credential name {ref} is already used by {provider}.', keyShareNoticeId: 'The credential name {ref} is already used by {provider}. You can also choose a different provider ID.',
    keyShareOption: 'Share the API key with {provider}', keySeparateOption: 'Use a separate API key',
    keyReuseChoose: 'This credential name is in use. Choose an API key for this route.',
    keyReuseOption: 'Use the existing API key',
    keyReuseNote: 'Requests to this API address will use the existing key. Any new key you entered here will be discarded.',
    keyShareSaved: 'Uses the API key saved for {provider} ({masked}). Replacing the shared key affects all providers that use it. Choose “Use a separate API key” to use a different key for this provider.',
    keyShareSavedPlain: 'Uses the API key saved for {provider}. Replacing the shared key affects all providers that use it. Choose “Use a separate API key” to use a different key for this provider.',
    keyShareEnv: 'Uses the API key in environment variable {ref}, shared with {provider}. Replacing the shared key affects all providers that use it. Choose “Use a separate API key” to use a different key for this provider.',
    keyShareUnsaved: '{provider} has no saved API key yet. The key entered here is used by both.',
    keySeparateNote: 'Saved under the new credential name {ref}; {provider} is not affected.', keyShareChoose: 'Choose whether to share the API key with {provider}.',
    keyReplaceNotice: '{provider} also uses the credential name {ref}.', keyReplaceBoth: 'Replace for all', keyReplaceBothNote: '{provider} also switches to the new API key.',
    keyReplaceOnly: 'Replace for {name} only', keyReplaceOnlyNote: 'The new key is saved under the credential name {ref}; {provider} is not affected.',
    keyReplaceChoose: 'Choose whether to replace the API key of {provider} as well.',
    protocol: 'API protocol', 'protocol.openai-completions': 'OpenAI Chat Completions', 'protocol.openai-responses': 'OpenAI Responses',
    'protocol.anthropic-messages': 'Anthropic Messages', 'protocol.google-generative-ai': 'Gemini API',
    protocolAuto: 'Automatic ({name})', protocolDetected: '{name} (detected while fetching models)', protocolOnFetch: 'Detected while fetching models',
    gone: 'This provider no longer exists; it may have been deleted elsewhere.',
    baseUrl: 'API endpoint', requestPreview: 'Request URL: {url}', baseUrlDefault: 'No default endpoint',
    customBaseUrlInvalid: 'Enter a valid HTTP or HTTPS URL.', customNeedsBaseUrl: 'A custom model API needs an endpoint.',
    customNeedsModels: 'A custom model API needs at least one model.', create: 'Create provider', creating: 'Creating…',
    models: 'Models', modelsCount: '{count}', modelsInherited: 'Using all models in the built-in catalog', modelsInheritedFixed: 'Using the model list from inherited settings', modelsCustomized: 'Model catalog customized',
    resetModels: 'Restore defaults', addModel: 'Add model', removeModel: 'Remove model', fetchModels: 'Fetch available models', fetching: 'Asking the provider…',
    fixedModelsNotice: 'The model list is fixed. {count} models in the built-in catalog are missing. Restoring the catalog also restores models previously removed.',
    fixedModelsInherited: 'The model list is fixed by inherited settings. Ask the settings owner to restore the built-in catalog.',
    fixedModelsDirectoryFailed: 'The model list is fixed. The built-in catalog could not be read, so the missing model count is unavailable.',
    fixedModelsDirectoryLoading: 'The model list is fixed. The built-in catalog is loading.',
    followCatalog: 'Restore built-in catalog',
    followCatalogTitle: 'Restore the built-in model catalog',
    followCatalogDescription: 'Confirming updates this page draft. Click Save to write the settings.',
    followCatalogRestored: 'Show {count} models to restore',
    followCatalogSummary: 'Restore {models} App models and keep {changes} field changes. {order}',
    followCatalogOrderChanged: 'The model order will follow the built-in catalog.',
    followCatalogOrderSame: 'The model order already matches the built-in catalog.',
    followCatalogChanged: 'Model settings changed. Try again.',
    followCatalogMove: 'Move {model} to Models outside the catalog using {protocol}.',
    followCatalogDuplicate: 'Cannot move {model} because Models outside the catalog already contains this ID. Delete one of them first.',
    followCatalogProtocol: 'Cannot move {model} because its protocol cannot be determined. Remove it from the model list first.',
    followCatalogDestination: 'Cannot move {model} because its protocol entry is occupied or has no available endpoint. Remove it from the model list first; if the entry is occupied, you can also handle that entry in the provider list.',
    followCatalogInvalidOverride: 'The App removed {model}, which has these saved overrides: {fields}. Confirm Remove invalid overrides to delete them, or cancel.',
    followCatalogRemoveInvalid: 'Remove invalid overrides and restore',
    invalidOverridesPrompt: '{models} will no longer be in the list, so the changes saved for them cannot be kept. Continuing deletes them.',
    invalidOverridesRemove: 'Delete and continue',
    invalidOverridesMergeRemove: 'Delete and merge',
    retiredOverrideMergePrompt: 'The App no longer includes {models}. Its saved changes will be merged into the matching row. Choose which value to keep for each conflict.',
    retiredOverrideMergeContinue: 'Merge and continue',
    retiredOverrideFieldConflict: '{field} for {model} differs from the saved change',
    retiredOverrideChoice: 'Choose a value for {field} on {model}',
    retiredOverrideChoicePlaceholder: 'Choose which value to keep',
    retiredOverrideKeepRow: 'Keep current row ({value})',
    retiredOverrideKeepSaved: 'Keep saved change ({value})',
    modelValueEnabled: 'On',
    modelValueDisabled: 'Off',
    modelValueCustom: 'Custom value',
    fixedModelsCount: 'The model list is fixed. {count} models in the built-in catalog are missing. Restoring the catalog also restores models previously removed.',
    fixedModelsNoneMissing: 'The model list is fixed. Every model in the built-in catalog is in the list.',
    modelSelectionConflict: 'A fixed model list and individual model overrides cannot be active together. Check both local and inherited settings and keep one configuration.',
    modelLastRequired: 'The model list is unchanged. Keep at least one model.',
    modelOverridesMissing: 'These models are not in the built-in catalog, so the changes saved for them no longer apply: {models}.',
    modelOverridesMissingRemove: 'Saving removes these changes. Your changes to other models are kept.', pendingEditFirst: 'Finish or cancel the step above first',
    modelOverridesRemoved: 'Removed the changes saved for these models: {models}.',
    modelOverridesInherited: 'These models are not in the built-in catalog, so the inherited changes for them no longer apply: {models}. Ask the settings owner to remove them.',
    saveOverridesMissing: 'Save failed: the changes saved for {model} no longer apply and can only be removed after the built-in catalog loads. Save again once it has loaded.',
    followCatalogEmpty: 'The built-in model catalog is empty. There are no models to restore.',
    resetLocalOverrides: 'Restore defaults',
    followCatalogOverrides: 'Field overrides to keep',
    followCatalogOutside: 'Models to move to Models outside the catalog',
    catalogLoading: 'Loading the built-in model catalog…',
    followCatalogUnavailable: 'Could not load the built-in model catalog. Retry before editing the model list.',
    modelConfigConflict: 'Models and model overrides cannot be configured together. Edit the fixed model list.',
    modelOverrideInvalid: 'The settings saved for individual models are invalid. Check modelOverrides in cordis.patch.yml.',
    followField: '{model}: {field} {value}', followCustomValues: '{count} custom values', modelCompat: 'Compatibility settings',
    fetchTitle: 'Choose models', fetchDescription: 'Models the provider lists.', fetchSearch: 'Search models',
    pickAll: 'All {count}', pickAdded: 'Added {count}', pickNotAdded: 'Not added {count}', pickAddAll: 'Add all', pickRemoveAll: 'Remove all', pickEmptyAdded: 'The list has no models yet.', pickEmptyNotAdded: 'Every listed model is already added.', close: 'Close', done: 'Done',
    fetchNoMatches: 'No model matches.',
    fetchEmpty: 'The provider lists no models. Add them by hand.', fetchFailed: 'Fetch failed: {message}', fetchNeedsBaseUrl: 'Enter the endpoint before fetching.',
    fetchAuth: 'Fetch failed: the API key was rejected (HTTP {status}). Check the key and retry, or add models by hand.',
    fetchNotFound: 'Fetch failed: no model list at this endpoint (HTTP 404). Check the endpoint, or add models by hand.',
    fetchUnreachable: 'Fetch failed: cannot reach {host}. Check the endpoint and the network.',
    fetchUnsupported: 'This protocol has no model list to read. Add models by hand.',
    fetchNotJson: 'Fetch failed: the model list did not answer with JSON. Check the endpoint.',
    modelId: 'Model ID', modelName: 'Display name', modelNamePlaceholder: 'Uses the model ID when empty', contextWindow: 'Context window',
    maxTokens: 'Max output tokens', capacityPlaceholder: 'Provider default', inputTypes: 'Input types', inputText: 'Text', inputImage: 'Image',
    capReasoning: 'Reasoning', modelReasoning: 'Reasoning levels', modelReasoningLevel: 'Level', modelReasoningValue: 'API value',
    modelReasoningAdd: 'Add level', modelReasoningRemove: 'Remove level', modelReasoningOffValuePlaceholder: 'Thinking off',
    modelIdRequired: 'Model ID is required.', modelIdDuplicate: 'Model IDs must be unique.', modelNameInvalid: 'Display name cannot be empty.',
    modelContextInvalid: 'The context window must resolve to a positive whole number of tokens, such as 131072, 256K or 1M.', modelMaxTokensInvalid: 'Max output tokens must resolve to a positive whole number of tokens, such as 8192, 64K or 1M.',
    modelReasoningValueRequired: 'Every level except Off needs a non-empty API value.',
    modelReasoningNeedsLevel: 'Add at least one level other than Off, or turn reasoning levels off.',
    modelRowFailure: 'Model {index}: {message}', defaultModel: 'Default',
    check: 'Check connection', checking: 'Checking…', checkNeedsKey: 'Enter and save an API key before checking.',
    checkOk: 'Available: checked with {model} in {seconds} s ({time})', checkFailedLine: '{reason} (checked with {model}, {time})',
    reasonauth: 'Invalid API key (HTTP {status}). Enter the key again, then check.',
    reasonforbidden: 'No permission to use this model (HTTP 403). Confirm access in the provider console.',
    reasonrate: 'Too many requests or quota exhausted (HTTP 429). Try later or check the quota.',
    reasonnotFound: 'Endpoint or model not found (HTTP 404). Check the API endpoint and model ID.', reasonnetwork: 'Cannot reach {host}. Check the network or proxy.',
    reasontimeout: 'No response within {seconds} s.', reasonnoModel: 'This provider has no model available. Add a model first.',
    reasonother: '{message}',
    shortauth: 'Invalid API key (HTTP {status})', shortforbidden: 'No permission (HTTP 403)', shortrate: 'Too many requests or quota exhausted (HTTP 429)',
    shortnotFound: 'Endpoint or model not found (HTTP 404)', shortnetwork: 'Cannot reach {host}', shorttimeout: 'No response within {seconds} s',
    shortnoModel: 'No model available', shortother: '{message}',
    customized: 'Advanced settings', customizedSummary: 'API endpoint, retry policy, provider ID', credentialName: 'Credential name',
    advancedHint: 'Other fields live in cordis.patch.yml; edit the matching section there.',
    providerEnabled: 'Enabled', statusDisabled: 'Disabled', variantDisabled: '{label} (disabled)',
    providerEnabledHint: 'Disabling this provider hides its models from the model menu and stops balance and quota checks. Your API key and settings are saved.',
    providerDirty: 'Save or cancel your changes before switching this provider on or off.',
    providerModelsRemoved: 'Enabled. These models are not in the built-in catalog, so they and the changes saved for them were removed: {models}.',
    providerModelsGone: 'Cannot enable this provider because none of the models in its list are in the built-in catalog ({models}). Delete the provider and add it again.',
    providerDisableTitle: 'Disable {provider}?', providerDisable: 'Disable provider',
    providerDisableDescription: 'The default model, {model}, uses this provider. You’ll need to choose another model for new sessions.',
    providerReadFailed: 'Could not load disabled providers. Retry before changing API keys or enabling or disabling a provider.',
    providerWriteFailed: 'Unable to change provider settings. Try again.',
    providerChanged: 'Provider settings changed. Review the current settings and try again.',
    providerCleanupFailed: 'The provider is enabled, but the saved copy of its settings could not be removed.',
    deleteProvider: 'Delete {provider}', deleteTitle: 'Delete {provider}?',
    deleteDescription: 'Deleting {provider} removes its configuration; credentials it uses (if any) are managed elsewhere and are kept.',
    deleteDescriptionWithCredential: 'Deleting {provider} removes its configuration and its stored API key.', deleting: 'Deleting {provider}…',
    save: 'Save', saving: 'Saving…', saveFailed: 'Save failed: {message}',
    reloadFailed: 'Your edits are still here. Reloading will replace them once the latest settings are available.',
    conflict: 'These settings changed elsewhere while this page was open. Reload, or go back and open it again. Unsaved changes on this page will be lost.', reload: 'Reload',
    accountNote: 'Models come from the account model list; model overrides live in cordis.patch.yml.',
    statusNotRunning: 'Not running',
    keyPlaceholder: 'Enter API key', keyPlaceholderEnv: 'Leave blank to use environment authentication ({name})', keyRemovedPlaceholder: 'Paste a new API key, or leave blank to clear on save',
    keyReveal: 'Show key', keyHide: 'Hide key', keyClear: 'Clear', keyUndo: 'Undo',
    keyReplacePending: 'Saving replaces the saved API key.', keyRemovePending: 'Saving clears the saved API key.',
    keyRemovePendingEnv: 'Saving clears the saved API key; environment authentication ({name}) is used afterwards.',
    keyChanged: 'The API key version changed. The key was left untouched. Reloading discards your edits on this page.',
    keyChangedAdd: 'Provider added. The API key version changed. Check the key on the provider page.',
    keyChangedAfterSave: 'Settings saved. The API key version changed, so the key was left untouched. Reload to continue.',
    keyChangedDelete: 'The API key changed elsewhere. Close this dialog and check the key before deleting the provider.',
    keyChangedKept: 'The API key changed elsewhere',
    keyRemoveChanged: 'Settings saved. The API key was kept because its use could not be verified. Reload the settings.',
    keyRemoveApplied: 'Settings saved. The API key could not be cleared. Select Save to retry. {message}',
    keyTakenNoClear: 'This API key is shared with {provider}, so it cannot be cleared here.',
    checkNeedsSave: 'Save changes to the endpoint, protocol or models before checking.',
    keyRollbackFailed: 'Credential name {ref} is unavailable. The settings could not be restored. Reload and check the credential name.',
    keyWriteChanged: 'Settings were saved. The key was not saved because its current providers could not be verified. Check the settings and try again.',
    keyRetryOccupied: 'The credential name {ref} already has a saved key. ', keyRetryTarget: 'The new credential name will be {ref}.',
    keyProbeFailed: 'Could not confirm an available credential name. Try again.',
    keyCheckPending: 'Save the API key before checking.', fetchNeedsSave: 'Save the API key and API endpoint changes before fetching.', fetchNeedsCancel: 'Cancel the API key and API endpoint changes before fetching. You can make them again after saving the model list.', protocolNeedsKey: 'The Gemini API needs an API key.',
    modelReasoningLevelsOnly: 'The Gemini API accepts only minimal, low, medium, high and xhigh. Each API value must match its level name. Change or remove any invalid levels.',
    retryPolicy: 'Retry policy', retryModeDefault: 'Default ({mode})', retryModeNormal: 'Transient errors only', retryModeAlways: 'All errors',
    retryAlwaysHint: 'Failed requests keep retrying until they succeed or the turn is stopped.', retryMaxRetries: 'Maximum retries', retryCodes: 'Error codes',
    retryCodeEmptyResponse: 'Empty response', retryCodeRateLimit: 'Rate limited', retryCodeServer: 'Server error', retryCodeTimeout: 'Timeout', retryCodeTransport: 'Network error',
    retryCodeStreamClosed: 'Stream closed early', retryCodeMalformedResponse: 'Malformed response', retryCodeInvalidToolArguments: 'Invalid tool arguments', retryCodeQuota: 'Quota exhausted',
    retryCodeCustom: 'Custom error code', retryCodeAdd: 'Add', retryInitialDelay: 'Initial delay (ms)', retryMaxDelay: 'Maximum delay (ms)', retryJitter: 'Jitter ratio', retryBackoff: 'Backoff',
    retryValueNumber: 'Enter a number.', retryValueInteger: 'Enter a whole number.', retryValuePositive: 'Must be greater than 0.', retryValueMin: 'Cannot be less than {min}.', retryValueMax: 'Cannot be greater than {max}.',
    retryCodesInvalid: 'Error codes must be non-empty text.', retryCodesDuplicate: 'Each error code can appear only once.', retryDelayOrder: 'The initial delay cannot exceed the maximum delay.',
    sourceCatalogAndLive: 'The catalog shipped with the installation ({catalog}) and the list from {host} ({live}, fetched {time}).',
    sourceCatalogOnly: 'The catalog shipped with the installation ({catalog}). Could not get the list from {provider}: {reason}.',
    sourceLive: 'The list from {url} ({live}, fetched {time}).',
    livenoKey: 'no usable API key', livenoCredentials: 'the credential service is unavailable', liveauth: 'the API key was rejected (HTTP {status})', livestatus: 'the provider answered HTTP {status}',
    livenetwork: 'cannot reach {host}', livetimeout: 'no response within {seconds} s', liveunsupported: 'its API protocol has no model list', livenoBaseUrl: 'no API endpoint',
    livebadKey: 'the API key is malformed', liveunknownProvider: 'not a catalog provider', liveother: '{message}',
    livenoCatalog: 'the model catalog shipped with the installation cannot be read, so its API protocol is unknown', livebadBaseUrl: 'the API endpoint in advanced settings is invalid',
    onlyFromProvider: 'Only from the provider', onlyFromProviderBlocked: 'Only from the provider · this provider mixes API protocols, so DSH cannot add models outside its catalog', dataIncomplete: 'Incomplete data',
    modelsCustomizedPending: 'Model catalog customized (stops following installation updates once saved)',
    modelsEmpty: 'The model picker will show no models; IDs outside the catalog can still be sent directly.',
    setDefault: 'Set as default model', setDefaultNeedsSave: 'Save before setting as default', moveUp: 'Move up', moveDown: 'Move down', moveFirst: 'Move to top', moveLast: 'Move to bottom',
    reorderModel: 'Reorder model', reorderModelHelp: 'Drag to reorder, or use the up and down arrow keys.', rowMenu: 'Actions for {model}',
    defaultSaved: '{model} is now the default model.', defaultFailed: 'Could not set the default model: {reason}',
    defaultnotSavable: 'this deployment cannot save the default model', defaultunknownModel: 'DSH cannot find this model', defaultother: '{message}',
    companionModels: 'Models outside the catalog', companionModelsMeta: '{count} · shown in the model picker under “{names}”', companionName: '{provider} ({protocol})',
    companionModelsEmpty: 'This provider mixes API protocols. Add models outside its catalog here and pick a protocol for each',
    companionAddBlocked: 'This provider mixes API protocols, and none of them can take models outside its catalog right now.',
    modelOutsideCatalog: 'These models are not in the built-in catalog and cannot be used: {ids}.',
    modelOutsideCatalogRemove: 'Remove them from the model list before saving changes on this page.',
    modelOutsideCatalogReplace: 'The model list needs at least one model. Select “Fetch available models” to add one, then remove these and save.',
    modelOutsideCatalogReadd: 'To keep using a model, add it again under “Models outside the catalog” and pick a protocol.',
    modelIdNotInCatalog: 'Not in the built-in catalog', modelOutsideCatalogLeft: 'Remove unusable models first ({count} left)',
    modelInCatalog: '“{id}” is in the built-in catalog. You can remove this row and add it to the model list with “Fetch available models” above.',
    saveNeedsApi: 'Save failed: DSH cannot tell which protocol model “{model}” uses. {provider} mixes API protocols, so add models outside its catalog under “Models outside the catalog” and pick a protocol.',
    saveRouteNeedsApi: 'Cannot save model “{model}”. Set the API protocol in the settings for {provider}.',
    onlyFromProviderVia: 'Only from the provider · added via {protocol}', deleteDescriptionWithCompanions: 'Its models outside the catalog ({names}) are deleted too.',
    onlyFromProviderUnusabletemplate: 'Only from the provider · the {protocol} endpoint is built from environment variables, so models outside the catalog cannot be added',
    onlyFromProviderUnusablenoBase: 'Only from the provider · the catalog has no single {protocol} endpoint, so models outside the catalog cannot be added',
    onlyFromProviderUnusableheaders: 'Only from the provider · {protocol} requests need this provider’s own headers, so models outside the catalog cannot be added',
    companionAddress: '{protocol} endpoint', companionAddressOverride: '{url} ({provider} API endpoint)', companionAddressCatalog: '{url} (catalog endpoint)',
    companionAddressNote: '{provider} sets an API endpoint in Advanced settings, and models outside the catalog use it by default. If it serves only one protocol, the others will not find their endpoint; choose the catalog endpoint for them.',
    companionAddressStale: '{provider}’s endpoint settings or the built-in catalog changed, so the previous endpoint {old} is no longer an option; saving switches to {url}.',
    companionCatalogMissing: 'The installed model catalog cannot be read, so the endpoints of models outside the catalog cannot be checked. This page cannot be saved for now.',
    companionNoAddress: 'There is no endpoint for {protocol}. Change those models to another protocol or remove them first.',
    setDefaultProtocolPending: 'Save the protocol change before setting as default',
    onlyFromProviderOccupied: 'Only from the provider · the {protocol} entry is taken by “{name}”, so it cannot be added',
    protocolOccupied: '{protocol} (taken by “{name}”)',
    companionOccupied: 'The {protocol} entry is taken by “{name}”, so these models cannot go there. Choose another protocol, or open “{name}” in the list to see whether it should stay.',
    companionCompatStale: 'The {protocol} compatibility settings differ from the built-in catalog; saving changes them to: {compat}.', compatNone: 'none',
    defaultDangling: 'The default model {model} still points at a deleted entry; it is now under “{name}”.', defaultRepair: 'Set as default model',
    deleteCredentialLeft: 'The configuration was deleted, but the stored API key {ref} could not be removed: {message}',
    defaultMoved: 'The default model {model} now sits under “{name}”.', defaultMoveFailed: 'The default model {model} changed protocol and could not follow: {reason}. Set it as default again under Models outside the catalog.',
    // Update capability data: entry, change list and result notices.
    capUpdate: 'Update model capability data',
    capChangeCount: '{count} differences',
    capDataDate: 'Data from {date}',
    capIncompleteRefresh: 'The last refresh was incomplete and was kept out',
    capDescription: 'Context window, input types and reasoning level fields listed in the change list will be updated from model capability data, overwriting existing values. Max output tokens for these models are unchanged.',
    capFetching: 'Fetching the latest model capability data…',
    capFetchFailed: 'Fetch failed: {reason}. Using the data from {date} instead.',
    capSourceLive: 'Model capability data · {date} · fetched live',
    capSourceCache: 'Cache of live data from {date}',
    capSourceBundled: 'Included with the installation ({date})',
    capGroupMeta: '{models} models · {changes} differences',
    capUnknownTitle: 'Models without capability data',
    capUnknownMeta: '{count} · unchanged',
    capNoChanges: 'No changes',
    capNoChangesHint: 'There are no applicable changes based on the available capability data and protocol restrictions.',
    capApply: 'Update {count} changes',
    capDone: 'Updated {models} models, {changes} changes in total.',
    capDoneDraft: 'Updated {models} models, {changes} changes in total. Written when you save this page.',
    capOverridesStale: 'Updating removes all changes saved in {provider} for these models because they are not in the built-in catalog: {models}.',
    capOverridesRemoved: 'Removed the changes saved in {provider} for these models because they are not in the built-in catalog: {models}.',
    capNotWritten: 'Not written for {failed}: {message}',
    capModelOutsideCatalog: '{model} in the model list is not in the built-in catalog. Open the page for this provider and remove it',
    capConflict: 'These settings just changed elsewhere and have been reloaded. Select “Update model capability data” again.',
    capUnreadable: '{provider}: the model list cannot be read, not checked.',
    capPlanFailed: 'Could not read the model rows to check: {message}',
    // Why a live fetch failed: the kinds we recognise name the address that failed and the key number.
    capFailTimeout: '{source} did not respond within {ms} ms',
    capFailHttp: '{source} returned HTTP {status}',
    capFailNetwork: 'Could not retrieve the complete data from {source} ({detail})',
    capFailJson: 'The response from {source} is not valid JSON ({detail})',
    capFailJsonRoot: 'The JSON returned by {source} is not an object at the top level',
    capFailSize: 'The response from {source} exceeds the size limit ({bytes} bytes)',
    capUnset: 'Not set',
    capEffortsOff: 'Off',
  }

  // ---- src/client/model-settings/style.js ----
  /** 页面样式。颜色、圆角都用 DSH 的 --dsw-* 变量，跟着 DSH 的深色、浅色主题走；数值照内置模型页（ModelsSection.module.css）。 */

  const STYLE = `
  .dms { display: flex; flex-direction: column; gap: 12px; max-width: 720px; color: var(--dsw-alias-label-primary); container-type: inline-size; min-width: 0; }
  .dms * { box-sizing: border-box; }
  .dms-title { margin: 0; font-size: 16px; line-height: 24px; font-weight: 500; overflow-wrap: anywhere; }
  /* 标题行：左边标题，右边「切换模型时提示」的文字加开关（只有那一行开着时才有）。这一页只有右边的列表滚动，标题行固定不动。
     标题不换行、不被右边挤扁；右边只占自己需要的宽度（放不下时文字自己换行，开关不缩）。 */
  .dms-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
  .dms-head .dms-title { flex: none; white-space: nowrap; }
  .dms-prompt { flex: 0 1 auto; min-width: 0; display: inline-flex; align-items: center; gap: 8px; margin: 0; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); cursor: pointer; }
  .dms-intro { margin: 0; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-tertiary); }
  .dms-note { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); overflow-wrap: anywhere; }
  .dms-ok { color: var(--dsw-alias-state-success-primary); }
  .dms-warn { color: var(--dsw-alias-state-warn-label); }
  .dms-err { color: var(--dsw-alias-state-error-primary); }
  .dms-idle { color: var(--dsw-alias-label-tertiary); }
  .dms-rows { list-style: none; margin: 4px 0 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
  .dms-model:focus-visible, .dms-mhead:focus-visible, .dms-iconbtn:focus-visible, .dms-crumb:focus-visible, .dms-link:focus-visible,
  .dms-danger:focus-visible, .dms-disc:focus-visible, .dms-chip:focus-visible, .dms-opt:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 2px; }
  .dms-ico { width: 32px; height: 32px; border-radius: var(--dsw-radius-xs); display: grid; place-items: center; font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-on-color);
    background: var(--dms-c, var(--dsw-static-neutral-550)); letter-spacing: .02em; flex: 0 0 auto; }
  .dms-ico.dms-lg { width: 40px; height: 40px; border-radius: var(--dsw-radius-sm); font-size: 14px; }
  .dms-main { display: flex; flex-direction: column; min-width: 0; }
  .dms-name { font-size: 14px; line-height: 22px; font-weight: 500; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; min-width: 0; overflow-wrap: anywhere; }
  .dms-meta { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); overflow-wrap: anywhere; }
  .dms-tag { font-size: 12px; line-height: 16px; font-weight: 400; color: var(--dsw-alias-label-secondary); border: .5px solid var(--dsw-alias-border-l3);
    border-radius: var(--dsw-radius-xs); padding: 1px 6px; white-space: nowrap; }
  /* 状态只给圆点上色，文字用次要灰，和 DSH 内置页的凭据圆点一样。 */
  .dms-state { font-size: 12px; line-height: 18px; display: inline-flex; gap: 6px; align-items: baseline; overflow-wrap: anywhere; color: var(--dsw-alias-label-secondary);
    --dms-tone: var(--dsw-alias-state-idle-primary); }
  .dms-state[data-tone="ok"] { --dms-tone: var(--dsw-alias-state-success-primary); }
  .dms-state[data-tone="warn"] { --dms-tone: var(--dsw-alias-state-warn-primary); }
  .dms-state[data-tone="err"] { --dms-tone: var(--dsw-alias-state-error-primary); }
  .dms-state::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: var(--dms-tone); flex: 0 0 auto; transform: translateY(-1px); }
  .dms-enable { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .dms-enable .dms-label { justify-content: space-between; cursor: pointer; }
  .dms-enable .dms-hint { text-wrap: balance; }
  .dms-enable .dms-label:has(:disabled) { cursor: default; }
  .dms-chev { color: var(--dsw-alias-label-caption); flex: none; }
  .dms-crumb { align-self: flex-start; display: inline-flex; align-items: center; gap: 2px; border: 0; background: none; padding: 0; font: inherit;
    font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-tertiary); cursor: pointer; }
  .dms-crumb:hover { color: var(--dsw-alias-label-primary); }
  .dms-link { display: inline-flex; align-items: center; gap: 2px; border: 0; background: none; padding: 0; font: inherit; font-size: 12px; line-height: 18px;
    color: var(--dsw-alias-link); cursor: pointer; text-decoration: none; }
  .dms-link:hover { text-decoration: underline; }
  .dms-danger { align-self: flex-start; border: 0; background: none; padding: 0; font: inherit; font-size: 14px; color: var(--dsw-alias-state-error-primary); cursor: pointer; }
  .dms-danger:disabled { opacity: .4; cursor: default; }
  .dms-module { background: var(--dsw-alias-bg-module-platform); border-radius: var(--dsw-radius-xl); padding: 14px 16px; display: flex; flex-direction: column; gap: 12px; }
  .dms-sec { display: flex; justify-content: space-between; align-items: center; gap: 10px; font-size: 14px; font-weight: 500; padding-top: 16px; flex-wrap: wrap; }
  .dms-sec .dms-meta { font-weight: 400; }
  .dms-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .dms-label { font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); display: flex; gap: 8px; align-items: center; }
  .dms-hint { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); overflow-wrap: anywhere; }
  /* 凭据名被占用时的两选一：选中只靠圆点，悬停只改底色；选项下面的密钥框和选项文字对齐。 */
  .dms-opts { display: flex; flex-direction: column; gap: 2px; }
  .dms-opt { display: grid; grid-template-columns: 14px minmax(0, 1fr); gap: 8px; align-items: start; width: 100%; padding: 6px 8px; border: 0; border-radius: var(--dsw-radius-md);
    background: none; font: inherit; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-primary); text-align: left; cursor: pointer; }
  .dms-opt:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
  .dms-opt:disabled { color: var(--dsw-alias-label-caption); cursor: default; }
  /* DSH 全局把圆角做成 superellipse（方圆形），单选的圆点要真正的圆。 */
  .dms-radio { width: 14px; height: 14px; margin-top: 3px; border: 1px solid var(--dsw-alias-border-l4); border-radius: 50%; corner-shape: round; display: grid; place-items: center; }
  .dms-opt[aria-checked="true"] .dms-radio { border-color: var(--dsw-alias-label-primary); }
  .dms-opt[aria-checked="true"] .dms-radio::after { content: ""; width: 6px; height: 6px; border-radius: 50%; corner-shape: round; background: var(--dsw-alias-label-primary); }
  .dms-opt-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .dms-opt-note { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); overflow-wrap: anywhere; }
  .dms-under { display: flex; flex-direction: column; gap: 6px; padding-left: 30px; }
  .dms-row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
  .dms-fixed-models { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px 12px; min-width: 0; }
  .dms-fixed-models > p { flex: 1 1 16rem; min-width: 0; }
  .dms-follow-body { display: flex; flex-direction: column; gap: 12px; max-height: min(48vh, 400px); min-height: 0; min-width: 0; overflow-y: auto; padding-block: 2px 4px; }
  .dms-follow-group { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .dms-follow-group > p { margin: 0; }
  .dms-follow-list { margin: 0; padding-inline-start: 20px; overflow-wrap: anywhere; }
  .dms-spread { display: flex; justify-content: space-between; gap: 8px; align-items: center; flex-wrap: wrap; }
  /* 底色跟设置窗口的内容区一致：这一页挂在 DSH 的设置窗口里，面板底色是 layer-2（官方 SettingsRoot.module.css 的 .panel）。
     以前用页面底色 bg-base，在设置窗口里就是一块比周围深的黑框。 */
  .dms-foot { position: sticky; bottom: 0; z-index: 1; display: flex; justify-content: flex-end; gap: 8px; align-items: center; flex-wrap: wrap;
    padding: 12px 0 4px; border-top: 0.5px solid var(--dsw-alias-border-l4); background: var(--dsw-alias-bg-layer-2); }
  .dms-foot .dms-note { margin-right: auto; }
  /* DSH 的设置滚动区底部有 24px 内边距，吸底栏停在内边距上方；往下补一块同色底，挡住从下面滚过去的内容。底色继承吸底栏的，跟着一起走。 */
  .dms-foot::after { content: ""; position: absolute; left: 0; right: 0; top: 100%; height: 32px; background: inherit; }
  .dms-skel { height: 72px; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-skeleton); }
  .dms-empty { background: transparent; border: 1px dashed var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-lg); padding: 18px; display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
  .dms-empty-title { margin: 0; font-size: 14px; line-height: 22px; font-weight: 500; }
  /* 模型页：标题、搜索框和分类栏不动，只有右边的提供商列表滚动。设置的内容区（SettingsRoot 的 .options）在高度确定的面板里，
     dms-fill 占满它，两栏这一块拿剩下的高度，列表在这一块里滚动；滚动条在列表自己的右边，样式是 DSH 全局的。 */
  .dms.dms-fill { height: 100%; min-height: 0; }
  .dms-fill > .dms-pick { flex: 1 1 0; min-height: 0; }
  .dms-fill .dms-scroll { overflow-y: auto; overscroll-behavior: contain; padding-right: 4px; }
  .dms-searchbox { display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 12px; border: .5px solid var(--dsw-alias-border-l4);
    border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-1); min-width: 0; flex: none; }
  .dms-searchbox:focus-within { border-color: var(--dsw-alias-state-business-primary); }
  .dms-search-ico { flex: none; color: var(--dsw-alias-label-tertiary); }
  .dms-searchinput { flex: 1; min-width: 0; height: 100%; border: 0; background: none; padding: 0; outline: none; color: var(--dsw-alias-label-primary);
    font: inherit; font-size: 13px; }
  .dms-searchinput::placeholder { color: var(--dsw-alias-label-dimmed); }
  .dms-pick { display: grid; grid-template-columns: 112px minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); gap: 12px; }
  .dms-cats { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; align-self: start; max-height: 100%; min-height: 0; overflow-y: auto; overscroll-behavior-y: contain; scrollbar-width: none; }
  .dms-cats::-webkit-scrollbar { display: none; }
  .dms-cat { display: flex; justify-content: space-between; align-items: baseline; gap: 6px; width: 100%; padding: 7px 12px; border: 0; border-radius: var(--dsw-radius-md); background: none;
    font: inherit; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-secondary); cursor: pointer; text-align: left; white-space: nowrap; }
  .dms-cat:hover { background: var(--dsw-alias-interactive-bg-hover); }
  .dms-cat[aria-pressed="true"] { background: var(--dsw-specific-sidebar-nav-item-active); color: var(--dsw-alias-label-primary); }
  .dms-n { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-caption); font-variant-numeric: tabular-nums; }
  .dms-scroll { min-width: 0; min-height: 0; display: flex; flex-direction: column; gap: 8px; }
  /* 一行提供商：整行是一个透明按钮（dms-pv-hit），看得见的内容叠在上面、不接鼠标，只有线路按钮和登录按钮接。悬停只改底色。 */
  .dms-pvs { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  /* 右边一栏照内容取宽，最多占行宽的四成：状态文字再长，名字一栏也留得下可读的宽度。 */
  .dms-pv { position: relative; display: grid; grid-template-columns: 32px minmax(0, 1fr) fit-content(40%); gap: 12px; align-items: center; padding: 10px 12px;
    border-radius: var(--dsw-radius-md); min-width: 0; }
  .dms-pv-card { background: var(--dsw-alias-settings-card-fill); border: .5px solid var(--dsw-alias-settings-card-stroke); }
  .dms-pv:has(> .dms-pv-hit:enabled):hover { background: var(--dsw-alias-interactive-bg-hover); }
  .dms-pv[data-active="true"] { background: var(--dsw-alias-bg-module-platform); border-color: var(--dsw-alias-border-selected); }
  .dms-pv-hit { position: absolute; inset: 0; width: 100%; margin: 0; padding: 0; border: 0; border-radius: inherit; background: none; font: inherit; color: inherit; cursor: pointer; }
  .dms-pv-hit:disabled { cursor: default; }
  .dms-pv-hit:focus-visible, .dms-cat:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: -2px; }
  .dms-pv > :not(.dms-pv-hit) { position: relative; pointer-events: none; }
  .dms-pv .dms-chip, .dms-pv .dms-pv-side button, .dms-pv .dms-link { pointer-events: auto; }
  .dms-pv-side { display: flex; align-items: center; gap: 10px; min-width: 0; }
  /* 行右边的状态最多两行，放不下用省略号截断。这里不是弹性布局，圆点跟着文字排，间距用外边距。 */
  .dms-pv-side .dms-state { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; max-width: 100%; min-width: 0; }
  .dms-pv-side .dms-state::before { display: inline-block; margin-inline-end: 6px; }
  /* 说明只占一行，放不下时省略（全文在整行按钮的 label 里，详情页也有）；「自定义模型 API」和等待登录链接行照常换行、不裁切。 */
  .dms-pv .dms-meta { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .dms-pv-card .dms-meta, .dms-pv .dms-meta-wrap { white-space: normal; overflow: visible; }
  .dms-chips { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
  /* 「默认辅助模型」在两栏下面，不随列表滚动；名称一栏与上面的分类栏同宽，文字左边对齐。 */
  .dms-aux { flex: none; display: grid; grid-template-columns: 112px minmax(0, 1fr); gap: 4px 12px; align-items: center; }
  .dms-aux-name { padding-left: 12px; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); }
  .dms-aux-picks { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .dms-aux-model { flex: 1 1 0; min-width: 0; }
  .dms-aux-effort { flex: 0 1 136px; min-width: 0; }
  .dms-aux > p { grid-column: 2; }
  .dms-aux-trigger { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; height: 32px; min-width: 0; padding: 0 12px;
    border: .5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
    font: inherit; font-size: 13px; line-height: 20px; cursor: pointer; }
  .dms-aux-trigger:enabled:hover { background: var(--dsw-alias-interactive-bg-hover); }
  .dms-aux-trigger:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 2px; }
  .dms-aux-trigger[aria-busy="true"] { cursor: progress; }
  .dms-aux-trigger > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .dms-aux-trigger > svg { flex: none; color: var(--dsw-alias-label-tertiary); }
  .dms-aux-value { font-size: 13px; line-height: 20px; overflow-wrap: anywhere; }
  /* 菜单挂在 body 下，不在 .dms 里面。 */
  .dms-aux-menuhint { display: block; margin-top: 2px; max-width: 32ch; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); white-space: normal; }
  .dms-chip { font: inherit; font-size: 12px; line-height: 18px; padding: 0 7px; border: .5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-sm);
    background: none; color: var(--dsw-alias-label-secondary); cursor: pointer; white-space: nowrap; }
  .dms-chip:enabled:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
  .dms-chip:disabled { opacity: .45; cursor: default; }
  .dms-states { display: flex; flex-direction: column; gap: 2px; margin-top: 4px; }
  .dms-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-state-idle-primary); flex: none; }
  .dms-models { display: flex; flex-direction: column; gap: 2px; }
  .dms-models > .dms-module { margin: 6px 0; }
  /* 一行 = 点开编辑的主按钮 + 右边的删除按钮；悬停只改整行的底色。 */
  .dms-mrow { display: grid; grid-template-columns: 24px minmax(0, 1fr) 28px; gap: 2px; align-items: center; padding: 0 8px 0 2px; border-radius: var(--dsw-radius-md); }
  /* 拖动把手一直看得见，颜色比正文淡。拖动中的行变淡；落点画在两行之间的空隙里：一条直线，左端一个小箭头，
     不贴在圆角行的边上（贴边会跟着圆角弯）。样式照 DSH 0.2.2-rc.3 官方模型页 ModelsSection.module.css（MIT，见 NOTICE），和工作区排序同一套。 */
  .dms-handle { width: 24px; height: 28px; color: var(--dsw-alias-label-caption); cursor: grab; }
  .dms-handle:active { cursor: grabbing; }
  .dms-models-wrap { position: relative; }
  .dms-mrow, .dms-models > .dms-module { position: relative; }
  .dms [data-dragging="true"] { opacity: .5; }
  .dms [data-drop] { z-index: 1; }
  .dms [data-drop]::before { content: ""; position: absolute; left: 0; right: 0; height: 12px; background:
    linear-gradient(55deg, transparent calc(50% - 1px), var(--dsw-alias-state-business-primary) calc(50% - 1px) calc(50% + 1px), transparent calc(50% + 1px)) 0 0 / 5px 7px no-repeat,
    linear-gradient(125deg, transparent calc(50% - 1px), var(--dsw-alias-state-business-primary) calc(50% - 1px) calc(50% + 1px), transparent calc(50% + 1px)) 0 5px / 5px 7px no-repeat,
    linear-gradient(var(--dsw-alias-state-business-primary) 0 0) 4px 5px / calc(100% - 4px) 2px no-repeat; }
  /* 收起的行之间空 2px，线画在空隙正中；展开的行上下各多 6px 外边距。 */
  .dms-mrow[data-drop="before"]::before { top: -7px; }
  .dms-mrow[data-drop="after"]::before { bottom: -7px; }
  .dms-module[data-drop="before"]::before { top: -10px; }
  .dms-module[data-drop="after"]::before { bottom: -10px; }
  /* 整行拖动预览的底色：WebKit 会把透明处填成白色，所以给一层和设置卡片一样的底。 */
  .dms-drag-preview { background: var(--dsw-alias-bg-module-platform); border-radius: var(--dsw-radius-md); }
  .dms-mtop { display: grid; grid-template-columns: 24px minmax(0, 1fr); gap: 2px; align-items: center; margin-left: -10px; }
  .dms-mrow:hover { background: var(--dsw-alias-interactive-bg-hover); }
  .dms-model { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 10px; align-items: center; padding: 8px 4px 8px 6px; width: 100%;
    border: 0; border-radius: var(--dsw-radius-sm); background: none; text-align: left; font: inherit; color: inherit; cursor: pointer; }
  .dms-idline { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; min-width: 0; }
  .dms-mhead { display: flex; justify-content: space-between; align-items: center; gap: 8px; width: 100%; border: 0; border-radius: var(--dsw-radius-sm); background: none;
    padding: 0; font: inherit; color: inherit; text-align: left; cursor: pointer; }
  .dms-iconbtn { flex: none; width: 28px; height: 28px; display: inline-grid; place-items: center; border: 0; border-radius: var(--dsw-radius-sm); background: none; padding: 0;
    color: var(--dsw-alias-label-tertiary); cursor: pointer; }
  .dms-iconbtn:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
  .dms-iconbtn:disabled { opacity: .4; cursor: default; }
  .dms-mono { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 12px; overflow-wrap: anywhere; }
  .dms-caps { display: flex; gap: 4px; flex-wrap: wrap; justify-content: flex-end; }
  .dms-grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; }
  .dms-lv { display: grid; grid-template-columns: minmax(96px, 140px) minmax(0, 1fr) auto; gap: 8px; align-items: center; }
  .dms-disc { display: flex; gap: 6px; align-items: center; border: 0; background: none; padding: 16px 0 0; width: 100%; text-align: left; font: inherit;
    font-size: 14px; font-weight: 500; color: var(--dsw-alias-label-primary); cursor: pointer; }
  .dms-disc .dms-meta { font-weight: 400; }
  .dms-disc-ico { flex: none; color: var(--dsw-alias-label-tertiary); }
  .dms-select { height: 32px; border: .5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-1); color: inherit;
    font: inherit; font-size: 13px; padding: 0 8px; max-width: 100%; }
  .dms-select-wide { width: 100%; max-width: 320px; }
  .dms-select-full { width: 100%; max-width: 100%; text-overflow: ellipsis; }
  .dms-input { height: 32px; width: 100%; border: .5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-1);
    color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; padding: 0 12px; }
  .dms-input::placeholder { color: var(--dsw-alias-label-dimmed); }
  .dms-input:focus { outline: none; border-color: var(--dsw-alias-state-business-primary); }
  .dms-input[aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary); }
  .dms-input:disabled { opacity: .6; }
  .dms-input.dms-mono { font-size: 12px; }
  /* 输入框的底色和边框照官方模型页（ModelsSection.module.css 的 .input：layer-1 加 l4 边框）；设置面板本身是 layer-2，输入框用 layer-2 会看不见。
     密钥框：输入框和右边的眼睛、「清除」「撤销」在同一个框里。已保存时占位文字是打码预览，用正文颜色。 */
  .dms-keyhead { justify-content: space-between; }
  .dms-keybox { display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 6px 0 12px; border: .5px solid var(--dsw-alias-border-l4);
    border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-1); min-width: 0; }
  .dms-keybox:focus-within { border-color: var(--dsw-alias-state-business-primary); }
  .dms-keybox.dms-keybad { border-color: var(--dsw-alias-state-error-primary); }
  .dms-keybox.dms-keyoff { opacity: .7; }
  .dms-keyinput { flex: 1; min-width: 0; height: 100%; border: 0; background: none; padding: 0; outline: none; color: var(--dsw-alias-label-primary);
    font: inherit; font-size: 13px; }
  .dms-keyinput::placeholder { color: var(--dsw-alias-label-dimmed); }
  .dms-keysaved .dms-keyinput::placeholder { color: var(--dsw-alias-label-secondary); font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 12px; }
  .dms-keyeye { width: 24px; height: 24px; }
  .dms-keyact { flex: none; padding: 0 6px; }
  /* 自定义设置和重试策略。 */
  .dms-fold { display: flex; flex-direction: column; gap: 12px; padding-left: 20px; }
  .dms-sub { display: flex; flex-direction: column; gap: 10px; padding: 10px 12px; border-radius: var(--dsw-radius-xl); background: var(--dsw-alias-bg-module-platform); }
  .dms-sub > .dms-field > .dms-input { max-width: 200px; }
  .dms-codes { display: flex; flex-wrap: wrap; gap: 8px 16px; }
  .dms-grid3 { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; }
  .dms-disc.dms-disc-sub { padding-top: 0; font-size: 13px; }
  /* 选择模型的对话框：DSH 的 Modal 默认只有 380 像素宽，这里要放下一行 ID、标签和按钮。内容挂在 body 下，不在 .dms 里面，所以类名都不靠 .dms。 */
  .dms-pdlg.dms-pdlg { width: min(640px, 100%); max-height: 100%; }
  .dms-pbody, .dms-pbody * { box-sizing: border-box; }
  .dms-pbody { display: flex; flex-direction: column; gap: 12px; min-width: 0; font-size: 13px; color: var(--dsw-alias-label-primary); }
  .dms-pbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; }
  .dms-plist { list-style: none; margin: 0 -8px; padding: 0 8px; display: flex; flex-direction: column; gap: 2px; max-height: min(46vh, 380px); overflow-y: auto; }
  .dms-prow { display: grid; grid-template-columns: minmax(0, 1fr) auto 28px; gap: 10px; align-items: center; padding: 4px 4px 4px 8px; border-radius: var(--dsw-radius-md); }
  .dms-prow[data-added="true"] { border-bottom: 0.5px solid var(--dsw-alias-border-l2); }
  .dms-prow .dms-iconbtn { color: var(--dsw-alias-label-secondary); }
  @media (max-width: 600px) {
    .dms-prow { grid-template-columns: minmax(0, 1fr) 28px; gap: 4px 10px; }
    .dms-prow .dms-caps { grid-column: 1 / -1; grid-row: 2; justify-content: flex-start; }
  }
  /* 「更新能力数据」：入口在模型页标题行右边、「切换模型时提示」开关左边；详情页在标题行右边。 */
  .dms-head-side { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 12px; min-width: 0; }
  .dms-cap-entry { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; min-width: 0; }
  /* DSH 的小按钮高度固定为 28 像素；文字换行时按钮随之变高，不与下面的日期重叠。 */
  .dms-cap-entry button { white-space: normal; height: auto; min-height: 28px; padding-block: 4px; }
  .dms-cap-count { margin-inline-start: 6px; }
  .dms-cap-date { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
  /* 详情页标题行右边有操作时，按钮靠右，始终保持一行。宽度不足时先把日期移到按钮下面，仍然不足时名称才换行。 */
  .dms-headrow > .dms-main { flex: 1 1 auto; }
  .dms-headrow > .dms-cap-entry { flex: 0 999 auto; min-width: min-content; justify-content: flex-end; }
  .dms-headrow > .dms-cap-entry button { white-space: nowrap; }
  .dms-head-side > :not(.dms-prompt) { flex: none; }
  .dms-head-side > .dms-cap-entry { flex: 0 1 auto; }
  .dms-head-side > .dms-prompt { flex: 0 1 auto; min-width: 0; }
  .dms-ico.dms-sm { width: 20px; height: 20px; border-radius: var(--dsw-radius-sm); font-size: 12px; }
  /* 改动清单的对话框：宽度和滚动区照「选择模型」那一个。内容挂在 body 下，不在 .dms 里面，所以类名都不靠 .dms。 */
  .dms-cdlg.dms-cdlg { width: min(640px, 100%); max-height: 100%; }
  .dms-cbody, .dms-cbody * { box-sizing: border-box; }
  .dms-cbody { display: flex; flex-direction: column; gap: 12px; min-width: 0; font-size: 13px; color: var(--dsw-alias-label-primary); }
  .dms-clist { display: flex; flex-direction: column; gap: 12px; max-height: min(46vh, 380px); overflow-y: auto; margin: 0 -8px; padding: 0 8px; }
  .dms-cgrp { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .dms-cghead { display: flex; align-items: center; gap: 8px; min-width: 0; padding-bottom: 4px; }
  .dms-cgname { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 14px; line-height: 22px; font-weight: 500; }
  .dms-cgmeta { margin-left: auto; flex: none; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
  .dms-crow { display: grid; grid-template-columns: minmax(0, 1.4fr) 88px minmax(0, 1fr) 16px minmax(0, 1fr); gap: 10px; align-items: center; padding: 6px 8px;
    border-radius: var(--dsw-radius-md); font-size: 13px; line-height: 20px; }
  .dms-cmodel { color: var(--dsw-alias-label-primary); }
  .dms-cfield { color: var(--dsw-alias-label-secondary); }
  .dms-cold { color: var(--dsw-alias-label-tertiary); overflow-wrap: anywhere; }
  .dms-carrow { color: var(--dsw-alias-label-caption); }
  .dms-cnew { color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }
  .dms-cunk { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr); gap: 10px; align-items: center; padding: 6px 8px; font-size: 13px; line-height: 20px; }
  .dms-cunkp { display: flex; align-items: center; gap: 8px; min-width: 0; color: var(--dsw-alias-label-secondary); }
  .dms-cempty { display: flex; flex-direction: column; gap: 4px; padding: 6px 8px; }
  .dms-cempty-title { margin: 0; font-size: 14px; line-height: 22px; font-weight: 500; }
  /* 窄窗口：模型一行，字段和值一行。 */
  @media (max-width: 600px) {
    .dms-crow { grid-template-columns: 76px minmax(0, 1fr) 16px minmax(0, 1fr); gap: 4px 8px; }
    .dms-cmodel { grid-column: 1 / -1; }
  }
  .dms-banner { background: var(--dsw-alias-state-warn-tertiary); border-radius: var(--dsw-radius-lg); padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
  .dms-btn-danger { color: var(--dsw-alias-state-error-primary); }
  .dms-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  /* 按这一页实际能用的宽度换排法：rc.5 的设置对话框在窄窗口里仍保留左栏，内容区可能只有一两百像素。 */
  @container (max-width: 460px) {
    .dms-headrow { display: grid; grid-template-columns: auto minmax(0, 1fr); }
    .dms-headrow > .dms-cap-entry { grid-column: 1 / -1; min-width: 0; justify-content: flex-start; }
    .dms-headrow > .dms-cap-entry button { white-space: normal; }
    .dms-pick { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
    /* 窄时分类排成一行，照 DSH 设置页自己的窄导航条：放不下的露出半个、横向滑动，不显示滚动条。 */
    .dms-cats { flex-direction: row; max-height: none; overflow-x: auto; overflow-y: hidden; overscroll-behavior-x: contain; scrollbar-width: none; }
    .dms-cats::-webkit-scrollbar { display: none; }
    .dms-cat { width: auto; padding: 7px 10px; }
    .dms-model { grid-template-columns: minmax(0, 1fr) auto; }
    .dms-model .dms-caps { grid-column: 1 / -1; grid-row: 2; justify-content: flex-start; }
    .dms-lv { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
    .dms-lv > :last-child { grid-column: 1 / -1; justify-self: start; }
    .dms-pv .dms-chev { display: none; }
    .dms-aux { grid-template-columns: minmax(0, 1fr); }
    .dms-aux-name { padding-left: 0; }
    .dms-aux > p { grid-column: 1; }
  }
  `

  /**
   * 把样式挂到页面上，插件卸载时摘掉。
   * @param {object} ctx 客户端上下文。
   */
  function mountModelSettingsStyle(ctx) {
    ctx.effect(() => {
      const style = document.createElement('style')
      style.dataset.plugin = 'dsh-workbench-model-settings'
      style.textContent = STYLE
      document.head.appendChild(style)
      return () => { style.remove() }
    }, 'dsh-model-settings: styles')
  }

  // ---- src/client/model-settings/store.js ----
  /** 页面数据：提供商目录、设置命名空间、凭据状态和模型目录拼成一份快照，再加上这次打开设置后的检查结果。读取顺序照 DSH 内置模型页（MIT，见 NOTICE）。 */

  /** 只补目录和凭据引用，不能把停用设置合进可写的 llm-pi-ai 快照。 */
  function withDisabledProviders(directory, namespace, { saved = [], order = [] }) {
    const entries = [...directory]
    const profiles = new Map()
    const groups = new Map()
    const live = namespace?.value.providers ?? {}
    for (const group of saved) {
      groups.set(group.provider, group)
      if (Object.hasOwn(live, group.provider)) continue
      for (const profile of group.routes) {
        const { provider, displayName, baseURL } = profile
        if (Object.hasOwn(live, provider)) continue
        profiles.set(provider, profile)
        const index = entries.findIndex(item => item.provider === provider)
        if (index >= 0) {
          const entry = entries[index]
          entries[index] = { ...entry, displayName: displayName ?? entry.displayName }
        } else {
          // 自定义线路在官方目录中按配置顺序排在内置目录后面。
          const next = entries.findIndex(item => item.declared && order.indexOf(item.provider) > order.indexOf(provider))
          entries.splice(next < 0 ? entries.length : next, 0, {
            provider, displayName: displayName ?? provider, defaultBaseURL: baseURL, declared: true,
            settingsNs: 'llm-pi-ai', settingsPath: ['providers', provider],
          })
        }
      }
    }
    return { entries, profiles, groups }
  }

  // 只保留描述和变更序号。一次编辑沿用首次输入或点清除时看到的版本。
  const keyChanged = Symbol('credential changed')
  const keyUseChanged = Symbol('credential users changed')

  function credentialVersionOf(snapshot, ref) {
    const info = snapshot.verifiedKey?.ref === ref ? snapshot.verifiedKey.info : credentialInfoOf(snapshot.rows, ref)
    const changes = snapshot.credentialChanges
    return {
      ref, clock: snapshot.credentialClock, configured: info?.configured,
      push: Math.max(changes?.get(ref) ?? 0, changes?.get(undefined) ?? 0),
      description: JSON.stringify([info?.configured, info?.source, info?.writable, info?.masked, info?.revision]),
    }
  }

  function credentialChanged(snapshot, before) {
    const current = credentialVersionOf(snapshot, before.ref)
    const clock = current.clock
    if (current.push !== before.push || current.description !== before.description) return true
    // 旧宿主不提供序号。两次读取都没有序号时，仍按凭据描述和收到的通知复核。
    if (!clock || !before.clock) return clock !== before.clock
    return clock.session !== before.clock.session || clock.ref !== before.ref || clock.lastChange > before.clock.sequence
  }

  /**
   * 建一份页面数据。停用的线路由宿主按 profile 单独保存。
   * @param {object} ctx 客户端上下文（需要 remote、configForms、settingsSchema）。
   * @returns {object} 快照、订阅、刷新和写入操作。
   */
  function createModelsStore(ctx) {
    const schema = ctx.settingsSchema
    const describe = ctx.configForms.describe()
    let state = { status: 'idle', error: null, credentialError: false, catalogError: false, writable: false, rows: [], namespaces: new Map(), catalog: undefined, checks: new Map(), capabilities: undefined }
    const listeners = new Set()
    const publish = (patch) => {
      state = { ...state, ...patch }
      for (const listener of listeners) listener()
    }
    let generation = 0
    let dirty = false
    let credentialVersion = 0
    const credentialChanges = new Map()
    let capabilityVersion = 0
    let pending = []
    let disabledDirectory = {}
    let lastCredentials = {}

    const fail = (message, settingsError = false) => publish({ status: 'error', error: message, settingsError })
    const settle = (current, finish) => {
      if (current !== generation) return
      const waiting = pending
      pending = []
      for (const load of waiting) finish(load)
    }

    async function read(current, refreshSettings, credentialRef) {
      if (state.status !== 'ready') publish({ status: 'loading', error: null })
      // 镜像刷新失败时仍保留上次的视图，ensure 不会主动重读。
      const refresh = describe.load && (refreshSettings || describe.getSnapshot().error != null)
      const [registered, declared, stored] = await Promise.all([
        ctx.remote.llm.listProviders(), ctx.remote.llm.listConfigurableProviders(),
        post('providers', { action: 'list', credentialRef }), refresh ? describe.load() : describe.ensure(),
      ])
      if (current !== generation) return
      if (!registered.ok) return fail(registered.error.message)
      if (!declared.ok) return fail(declared.error.message)
      const mirrored = describe.getSnapshot()
      if (mirrored.error != null || !mirrored.view) return fail(mirrored.error, true)
      const namespaces = new Map(mirrored.view.namespaces.map(view => [view.ns, view]))
      const piAi = namespaces.get('llm-pi-ai')
      const providerReadError = stored.ok !== true || !Array.isArray(stored.saved)
      const directory = providerReadError ? disabledDirectory : stored
      const { entries, profiles, groups } = withDisabledProviders(declared.value, piAi, directory)
      let rows = joinDirectory(registered.value, entries).map((entry) => {
        const namespace = namespaces.get(entry.settingsNs)
        const disabled = profiles.has(entry.provider)
        const profile = disabled ? profiles.get(entry.provider) : namespace && schema.getPath(namespace.value, entry.settingsPath)
        const ref = entry.provider === 'deepseek-account' || typeof profile !== 'object' || profile === null ? undefined : profile.apiKeyEnv
        const baseURL = typeof profile === 'object' && profile !== null && typeof profile.baseURL === 'string' ? profile.baseURL : undefined
        const api = typeof profile === 'object' && profile !== null && typeof profile.api === 'string' ? profile.api : undefined
        return {
          // 手工声明的路由没有目录给的默认地址，卡片的域名从它自己的 API 地址来。
          entry: baseURL === undefined || entry.defaultBaseURL !== undefined ? entry : { ...entry, defaultBaseURL: baseURL },
          disabled, savedGroup: groups.get(entry.provider),
          configured: namespace !== undefined && (entry.settingsPath.length === 0 || profile !== undefined),
          removable: namespace !== undefined && entry.settingsPath.length > 0
            && (disabled || schema.hasPath(namespace.user, entry.settingsPath)) && !schema.hasPath(namespace.base, entry.settingsPath),
          apiKeyEnv: typeof ref === 'string' && ref.length > 0 ? ref : undefined,
          // 协议：Gemini API 没有密钥不能用，列表状态要按它判断。
          ...api === undefined ? {} : { api },
        }
      })
      // 协议混合的提供商的伴随条目：列表上并进原提供商，凭据名的判断视同原提供商。
      rows = markCompanions(rows, route => profiles.get(route) ?? (piAi && schema.getPath(piAi.value, ['providers', route])))
      let catalog = state.catalog
      let catalogError = false
      try {
        const answer = await ctx.remote.models.catalog()
        if (answer.ok && Array.isArray(answer.value?.groups)) catalog = answer.value
        else catalogError = true
      } catch { catalogError = true }
      if (current !== generation) return
      const accountAvailable = catalog !== undefined && catalog.groups.some(group => group.id === 'deepseek-account' && group.models.length > 0)
      rows = rows.map(row => row.entry.provider === 'deepseek-account' ? { ...row, accountAvailable } : row)
      const refs = [...new Set(rows.filter(row => row.entry.provider !== 'deepseek-account').flatMap(row =>
        row.apiKeyEnv === undefined ? [deriveKeyRef(row.entry.provider), ...row.entry.nativeAuth?.env ?? []] : [row.apiKeyEnv]))]
      // 删除提供商后，原凭据名可能已不在任何一行中。
      if (credentialRef && !refs.includes(credentialRef)) refs.push(credentialRef)
      const credentials = {}
      let credentialError = false
      for (let index = 0; index < refs.length; index += 64) {
        const batch = refs.slice(index, index + 64)
        const response = await operations.describeCredentials(batch)
        if (current !== generation) return
        if (!response.ok || batch.some(ref => typeof response.value?.[ref]?.configured !== 'boolean')) {
          credentialError = true
          break
        }
        Object.assign(credentials, response.value)
      }
      // 分批读取时有一批失败，旧预览只供显示，不能用于判断能否写入。
      const known = credentialError ? lastCredentials : credentials
      rows = rows.filter(row => row.entry.provider !== 'deepseek-account' || row.accountAvailable === true).map((row) => {
        if (row.entry.provider === 'deepseek-account') return row
        const named = row.apiKeyEnv === undefined ? undefined : known[row.apiKeyEnv]
        const derived = row.apiKeyEnv !== undefined ? undefined : known[deriveKeyRef(row.entry.provider)]
        const checked = row.apiKeyEnv === undefined ? row.entry.nativeAuth?.env ?? [] : [row.apiKeyEnv]
        return {
          ...row,
          ...named === undefined ? {} : { credential: named },
          ...derived === undefined ? {} : { derivedCredential: derived },
          ...!credentialError ? { credentialChecks: Object.fromEntries(checked.flatMap(ref => credentials[ref] === undefined ? [] : [[ref, credentials[ref]]])) } : {},
        }
      })
      // 只比对检查所用的配置与凭据描述。密钥变更推送不一定能从打码预览看出。
      const checks = new Map()
      for (const row of rows) {
        const { provider, settingsNs, settingsPath, defaultBaseURL } = row.entry
        const ns = namespaces.get(settingsNs)
        const profile = ns && schema.getPath(ns.value, settingsPath)
        const group = catalog?.groups.find(item => item.id === provider)
        row.checkInput = JSON.stringify([
          profile?.baseURL ?? defaultBaseURL, row.api, row.apiKeyEnv, row.entry.nativeAuth?.env,
          Array.isArray(profile?.models) ? profile.models.map(model => [model?.id, model?.api]) : [],
          group?.models.map(model => model.id), catalog?.default?.provider === provider ? catalog.default.model : undefined,
          credentialVersion, row.credential, row.derivedCredential, row.credentialChecks,
        ])
        const previous = state.checks.get(provider)
        if (previous && previous.input === row.checkInput && !credentialError && !catalogError) checks.set(provider, previous)
      }
      disabledDirectory = directory
      if (!credentialError) lastCredentials = credentials
      const credentialClock = stored.credentialClock ? { ...stored.credentialClock, ref: credentialRef }
        : providerReadError ? state.credentialClock : undefined
      const verifiedKey = credentialRef && { ref: credentialRef, info: known[credentialRef] }
      publish({ status: 'ready', error: null, settingsError: false, credentialError, catalogError, providerReadError,
        writable: mirrored.view.writable, rows, namespaces, catalog, checks, verifiedKey, credentialClock, credentialChanges: new Map(credentialChanges) })
    }

    /** 刷新一次；同时在等的调用都在最新一次读完后结束。 */
    function load({ refreshSettings = true, credentialRef } = {}) {
      dirty = false
      const current = ++generation
      return new Promise((resolve, reject) => {
        credentialRef ??= pending.at(-1)?.credentialRef
        pending.push({ resolve, reject, credentialRef })
        read(current, refreshSettings, credentialRef).then(() => settle(current, load => load.resolve()), error => {
          if (current === generation) fail(error instanceof Error ? error.message : String(error))
          settle(current, load => load.resolve())
        })
      })
    }

    const message = error => error instanceof Error ? error.message : String(error)
    /** 调插件宿主端的接口；回答不是 JSON 时按「其他」报。 */
    const post = async (name, body) => {
      try {
        const response = await fetch(`api/dsh-workbench.model-settings.${name}`, {
          method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        })
        const answer = await response.json()
        return typeof answer === 'object' && answer !== null ? answer : { ok: false, reason: 'other', message: `HTTP ${response.status}` }
      } catch (error) { return { ok: false, reason: 'other', message: message(error) } }
    }
    /**
     * 能力数据的两个接口：GET 读当前生效的数据，永远不联网；POST 现抓一次（models.dev 和 OpenRouter）。
     * 失败时带上原因（上游原话或 HTTP 状态码），不抛错；现抓失败不会动原来的缓存。
     * @param {string} path 接口地址。
     * @param {'GET' | 'POST'} method 请求方法。
     * @returns {Promise<{ ok: true, data: object } | { ok: false, message: string }>} 能力数据或失败原因。
     */
    const capabilitiesCall = async (path, method, body = {}) => {
      try {
        const response = await fetch(path, { method, credentials: 'same-origin', ...method === 'GET' ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } })
        const answer = await response.json().catch(() => undefined)
        if (response.ok && typeof answer === 'object' && answer !== null) return { ok: true, data: answer }
        return { ok: false, message: typeof answer?.error === 'string' && answer.error.length > 0 ? answer.error : `HTTP ${response.status}` }
      } catch (error) { return { ok: false, message: message(error) } }
    }
    const operations = {
      capabilities: () => capabilitiesCall('api/dsh-workbench.model-capabilities', 'GET'),
      openCapabilities: () => capabilitiesCall('api/dsh-workbench.model-capabilities/open', 'POST'),
      refreshCapabilities: () => capabilitiesCall('api/dsh-workbench.model-capabilities/refresh', 'POST'),
      async describeCredentials(refs) {
        if (refs.length === 0) return { ok: true, value: {} }
        try {
          const response = await ctx.remote.credentials.describe(refs)
          return response.ok ? { ok: true, value: response.value } : { ok: false, message: response.error.message }
        } catch (error) { return { ok: false, message: message(error) } }
      },
      async storeCredential(ref, value, { createOnly, unavailable, locked = false, binding, revision } = {}) {
        const write = async () => {
          if (createOnly) {
            const answer = await operations.describeCredentials([ref])
            if (!answer.ok || answer.value?.[ref]?.configured !== false) {
              return binding && !locked && answer.value?.[ref]?.configured === true ? keyChanged : unavailable
            }
          }
          // 等锁、发布设置、迁移默认模型期间，其他入口都可能改过引用。
          if (binding) {
            await load({ credentialRef: ref })
            const ns = state.namespaces.get(binding.ns)
            const row = state.rows.find(item => item.entry.provider === binding.provider)
            if (locked && createOnly && state.verifiedKey?.ref === ref && state.verifiedKey.info?.configured === true) return unavailable
            if (!credentialSnapshotReady(state) || !ns || !row?.configured
              || ns.revision !== revision || row.entry.settingsNs !== ns.ns || keyRefOf(row) !== ref
              || JSON.stringify(row.entry.settingsPath) !== JSON.stringify(binding.path)
              || JSON.stringify(binding.usersOf(state.rows, row, ns).sort()) !== binding.users
              || (createOnly && credentialInfoOf(state.rows, ref)?.configured !== false)) return binding.changed
            if (binding.version && (binding.version.ref !== ref || credentialChanged(state, binding.version))) return keyChanged
          }
          const response = await ctx.remote.credentials.set(ref, value)
          return response.ok ? undefined : response.error.message
        }
        try {
          return await (locked ? write() : withCredentialLock(ref, write))
        } catch (error) { return message(error) }
      },
      async removeCredential(ref, version) {
        try {
          if (!version || version.ref !== ref || credentialChanged(state, version)) return keyChanged
          const response = await ctx.remote.credentials.unset(ref)
          return response.ok ? undefined : response.error.message
        } catch (error) { return message(error) }
      },
      async writeSettings(ns, ops, revision) {
        try {
          const response = await ctx.remote.settings.mutate(ns, ops, revision)
          if (response.ok) return { kind: 'written', view: response.value }
          // rejected：DSH 收到请求、校验后拒绝。连接中断、超时等没有这一项。
          return response.error.code === 'settings/conflict'
            ? { kind: 'conflict', message: response.error.message }
            : { kind: 'refused', message: response.error.message, ...response.error.code === 'settings/rejected' ? { rejected: true } : {} }
        } catch (error) { return { kind: 'refused', message: message(error) } }
      },
      async discoverModels(ns, request) {
        try {
          const response = await ctx.remote.llm.discoverModels(ns, request)
          return response.ok ? { kind: 'found', models: response.value } : { kind: 'refused', message: response.error.message }
        } catch (error) { return { kind: 'refused', message: message(error) } }
      },
      async changeProvider(request) {
        const answer = await post('providers', request)
        await describe.load?.()
        return answer
      },
      check: (provider, model) => post('check', { provider, model }),
      /** 目录里的提供商向提供商请求一次模型列表。只传 Provider ID：地址、协议和密钥都由宿主端从已保存的配置和凭据里取，密钥不到浏览器。 */
      discoverLive: provider => post('discover', { provider }),
      /** 设为默认模型：宿主端调用 DSH 自己的 agentDefaultModel.saveSelection。 */
      setDefaultModel: (provider, model) => post('default-model', { provider, model }),
      /** 协议混合的提供商加目录外模型要的目录信息：宿主端只读安装包目录，不读密钥、不发请求。 */
      catalogProtocols: provider => post('catalog-protocols', { provider }),
    }

    return {
      schema,
      operations,
      getSnapshot: () => state,
      subscribe(listener) {
        listeners.add(listener)
        if (dirty) void load({ refreshSettings: false })
        return () => { listeners.delete(listener) }
      },
      load,
      /** 每次打开页面通知宿主一次；是否过期、是否抓取由宿主决定，失败继续用已有数据。 */
      async openCapabilities() {
        const mine = ++capabilityVersion
        const current = await operations.capabilities()
        if (mine === capabilityVersion && current.ok) publish({ capabilities: current.data })
        const fresh = await operations.openCapabilities()
        if (mine === capabilityVersion && fresh.ok) publish({ capabilities: fresh.data })
      },
      /** 现抓成功后换成新数据。 */
      setCapabilities(capabilities) { capabilityVersion++; publish({ capabilities }) },
      /** 模型页关闭时只记变化。合并同批推送，写入前后的主动读取始终立即执行。 */
      refreshIfLoaded(credentialsChanged = false, ref) {
        if (credentialsChanged) credentialChanges.set(typeof ref === 'string' ? ref : undefined, ++credentialVersion)
        if (dirty || state.status === 'idle') return
        dirty = true
        if (listeners.size) queueMicrotask(() => { if (dirty && listeners.size) void load({ refreshSettings: false }) })
      },
      setCheck(provider, result) {
        const checks = new Map(state.checks)
        if (result === undefined) checks.delete(provider)
        else checks.set(provider, { ...result, at: Date.now(), input: state.rows.find(row => row.entry.provider === provider)?.checkInput })
        publish({ checks })
      },
    }
  }

  // 停用的线路仍可能引用同一把密钥。缺少任何一份清单都无法核对共用者。
  function credentialSnapshotReady(snapshot) {
    return snapshot.status === 'ready' && snapshot.writable && !snapshot.credentialError && !snapshot.providerReadError
  }

  function withCredentialLock(ref, write) {
    const locks = globalThis.navigator?.locks
    return locks ? locks.request('dsh-workbench.credential.' + ref, write) : write()
  }

  // 清除和替换同名凭据共用一把锁。排队后重新检查版本和使用者，包括已删除的提供商。
  async function removeCheckedCredential(app, version, allowed) {
    const { ref } = version
    try {
      return await withCredentialLock(ref, async () => {
        await app.store.load({ credentialRef: ref })
        const latest = app.store.getSnapshot()
        if (!credentialSnapshotReady(latest) || !allowed(latest)) return keyUseChanged
        return app.ops.removeCredential(ref, version)
      })
    } catch (error) { return error instanceof Error ? error.message : String(error) }
  }

  /** 在同一把锁下核对凭据名、写入配置，并在保存新密钥前再次核对。 */
  async function writeProviderSettings(app, namespace, ops, revision, key) {
    const write = () => app.ops.writeSettings(namespace.ns, ops, revision)
    if (!key) return write()
    const { ref, value, refresh } = key
    const unavailableName = () => ({ kind: 'refused', message: app.t('keyProbeFailed') })
    // 删除线路后，保留的密钥可能已不在提供商列表中。复用时只接受用户确认过的版本。
    const checkExisting = async () => {
      await app.store.load({ credentialRef: ref })
      const latest = app.store.getSnapshot()
      if (!credentialSnapshotReady(latest) || latest.verifiedKey?.ref !== ref || latest.verifiedKey.info?.configured !== true) return unavailableName()
      if (key.reuse && !credentialChanged(latest, key.reuse)) return write()
      return { kind: 'occupied', version: credentialVersionOf(latest, ref) }
    }
    try {
      return await withCredentialLock(ref, async () => {
        const available = await app.ops.describeCredentials([ref])
        const configured = available.ok ? available.value?.[ref]?.configured : undefined
        if (key.offerReuse && configured === true) return checkExisting()
        if (configured !== false || key.reuse) {
          refresh()
          return unavailableName()
        }
        if (value === undefined) return write()
        // 仅在本次写入的版本上撤回改动，其他窗口写过以后不能覆盖。原来就没有值的删除不用撤回：DSH 删除不存在的配置项时会补出空的上级对象。
        const undo = ops.flatMap(({ op, path }) => {
          const old = app.schema.getPath(namespace.user, path)
          return old !== undefined ? [{ op: 'set', path, value: old }] : op === 'unset' ? [] : [{ op: 'unset', path }]
        })
        const written = await write()
        if (written.kind !== 'written') return written
        const unavailable = Symbol()
        const keyError = await app.ops.storeCredential(ref, value, { createOnly: true, unavailable, locked: true,
          binding: key.binding, revision: written.view.revision })
        if (keyError !== unavailable) return { ...written, keyError }
        const restored = await app.ops.writeSettings(namespace.ns, undo, written.view.revision)
        if (restored.kind !== 'written') return { kind: 'refused', message: app.t('keyRollbackFailed', { ref }) }
        refresh(restored.view.revision)
        if (key.offerReuse) return checkExisting()
        await app.store.load()
        return unavailableName()
      })
    } catch (error) {
      return { kind: 'refused', message: error instanceof Error ? error.message : String(error) }
    }
  }

  // ---- src/client/model-settings/account.js ----
  /**
   * DeepSeek 账号的登录，给模型页「DeepSeek 账号」那一行的「登录」按钮用，照官方 dsh-client-ui-settings-account 的 start() 和 BrowserLogin（MIT，见 NOTICE）：
   * 桌面端把登录交给 App 打开浏览器；网页端在点击时先开一个空白标签页，拿到授权地址后再跳过去。登录状态由官方账号插件的账号流给（account-ui/change），
   * 这里不另开账号流。账号功能（remote.account、accountUi）不在时 available 为 false，页面不列 DeepSeek 账号的登录。
   */

  /**
   * 建一个登录状态和操作。section.js 在账号功能可用时 bind、不可用时 unbind。
   * @param {{ desktop: () => boolean, streamBaseUrl: () => string | undefined, origin: () => string, open: () => object | null, writeText: (text: string) => Promise<void> }} env
   *   浏览器环境：是不是桌面端、桌面端的流地址、页面的 origin、开空白标签页、写剪贴板。
   * @returns {object} getSnapshot、subscribe 给页面订阅；bind、unbind、changed 给 section.js；signIn、cancel、copyLink 给页面的按钮。
   */
  function createAccountLink(env) {
    let bound
    let bindEpoch = 0
    let inFlight
    let state = { available: false, view: undefined, failed: false }
    const listeners = new Set()
    const publish = (patch, omit = []) => {
      const next = { ...state, ...patch }
      for (const key of omit) delete next[key]
      state = next
      for (const listener of listeners) listener()
    }
    // 网页端这次登录开的标签页，跟着它的登录尝试走：拿到授权地址时跳过去，失败、过期、取消时关掉。
    let tab = { popup: null, attempt: undefined, navigated: false }
    const closeTab = () => {
      tab.popup?.close()
      tab = { popup: null, attempt: undefined, navigated: false }
    }
    // 授权页按 DSH 当前的深浅色显示（官方 authorize-url.ts）。
    const withTheme = (url) => {
      const next = new URL(url)
      next.searchParams.set('theme', bound?.colorScheme() ?? 'light')
      return next.href
    }
    const follow = (view) => {
      const attempt = view?.attempt
      if (tab.popup === null || attempt == null || attempt.id !== tab.attempt) return
      if (attempt.phase === 'failed' || attempt.phase === 'expired' || attempt.phase === 'cancelled') {
        closeTab()
        return
      }
      if (attempt.phase === 'succeeded') {
        // 还没跳到授权页的标签页是空白的，登录已经在别处完成了，关掉。
        if (!tab.navigated) tab.popup.close()
        tab = { popup: null, attempt: undefined, navigated: false }
        return
      }
      if (attempt.authorizeUrl === undefined || tab.navigated) return
      tab.navigated = true
      try {
        if (!tab.popup.closed) tab.popup.location.replace(withTheme(attempt.authorizeUrl))
      } catch (error) {
        console.error('[dsh-model-settings] sign-in tab navigate failed', error)
      }
    }
    return {
      getSnapshot: () => state,
      subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      /**
       * 账号功能可用了。
       * @param {{ remote: object, view: () => object | undefined, metadata: () => object, colorScheme: () => 'light' | 'dark' }} next
       *   官方的 remote.account、当前账号状态、请求要带的客户端信息、当前深浅色。
       */
      bind(next) {
        bindEpoch++
        inFlight = undefined
        closeTab()
        bound = next
        publish({ available: true, view: next.view(), failed: false }, ['starting', 'cancelling'])
      },
      /** 账号功能不在了：关掉还在等的标签页。 */
      unbind() {
        bindEpoch++
        inFlight = undefined
        bound = undefined
        closeTab()
        publish({ available: false, view: undefined, failed: false }, ['starting', 'cancelling'])
      },
      /**
       * 官方账号插件推来新的账号状态。
       * @param {object | undefined} view AccountView；账号流断了时为 undefined。
       */
      changed(view) {
        if (bound === undefined) return
        const transitioned = view?.status !== state.view?.status
          || view?.attempt?.id !== state.view?.attempt?.id
          || view?.attempt?.phase !== state.view?.attempt?.phase
        publish(transitioned ? { view, failed: false } : { view })
        follow(view)
      },
      /** 发起登录。失败时 failed 为 true，页面写「登录失败」。 */
      async signIn() {
        const current = bound
        if (current === undefined || inFlight !== undefined) return
        const epoch = bindEpoch
        inFlight = 'signIn'
        publish({ failed: false, starting: true }, ['cancelling'])
        try {
          const desktop = env.desktop()
          const stream = env.streamBaseUrl()
          const origin = desktop && stream !== undefined ? new URL(stream).origin : env.origin()
          if (!desktop) {
            // 弹出窗口只能在点击里打开，所以先开空白页；浏览器拦了时页面还有「复制登录链接」。
            closeTab()
            const popup = env.open()
            if (popup !== null) popup.opener = null
            tab = { popup, attempt: undefined, navigated: false }
          }
          const result = await current.remote.startSignIn(current.metadata(), origin, desktop ? 'desktop' : 'web')
          if (epoch !== bindEpoch) return
          if (!result.ok) throw new Error(result.error?.message ?? 'account start failed')
          const latest = current.view()
          if (latest?.status !== 'credential-stored' && latest?.attempt?.id !== result.value?.attempt?.id) {
            publish({ view: result.value })
          }
          if (!desktop) {
            tab.attempt = result.value?.attempt?.id
            follow(result.value)
            follow(current.view())
          }
        } catch (error) {
          if (epoch !== bindEpoch) return
          // 发起失败（拒绝或连接断开）：页面写「登录失败」，可以重新登录；原因留在控制台。
          console.error('[dsh-model-settings] sign-in start failed', error)
          closeTab()
          publish({ failed: true })
        } finally {
          if (epoch === bindEpoch) {
            inFlight = undefined
            publish({}, ['starting'])
          }
        }
      },
      /**
       * 取消这一次登录。
       * @param {string} id 登录尝试的 ID。
       */
      async cancel(id) {
        const current = bound
        if (current === undefined || inFlight !== undefined) return
        const epoch = bindEpoch
        inFlight = 'cancel'
        publish({ cancelling: true })
        try {
          const result = await current.remote.cancelSignIn(id)
          if (epoch !== bindEpoch) return
          if (!result.ok) publish({ failed: true })
        } catch (error) {
          if (epoch !== bindEpoch) return
          // 取消没送到：页面写「登录失败」，可以重新登录；原因留在控制台。
          console.error('[dsh-model-settings] sign-in cancel failed', error)
          publish({ failed: true })
        } finally {
          if (epoch === bindEpoch) {
            inFlight = undefined
            publish({}, ['cancelling'])
          }
        }
      },
      /**
       * 复制授权地址，浏览器没打开时手动打开。
       * @param {string} url 授权地址。
       * @returns {Promise<'copied' | 'failed'>} 复制结果。
       */
      async copyLink(url) {
        try {
          await env.writeText(withTheme(url))
          return 'copied'
        } catch {
          // 剪贴板不可用：页面写「复制失败」。
          return 'failed'
        }
      },
    }
  }

  // ---- src/client/model-settings/nav.js ----
  /**
   * 藏起设置导航里重复的「模型」。DSH 0.2.1-rc.5 的设置导航按登记表逐条出一行，不按「同 id 低优先级遮住」去重，
   * 所以这一页盖住内置页后左边会有两行同名的「模型」，点哪行都打开这一页。这里只在设置对话框里找名字相同的导航按钮，
   * 有两个以上时藏起后面的；上游修好后只剩一个，这段什么都不做。
   * @param {object} ctx 客户端上下文。
   * @param {() => string} label 当前语言下「模型」的叫法。
   */
  function hideDuplicateNav(ctx, label) {
    ctx.effect(() => {
      let frame = 0
      let panelObserver
      let observedPanel
      const hidden = new Map()
      const restore = button => {
        button.style.display = hidden.get(button)
        delete button.dataset.dmsHidden
        hidden.delete(button)
      }
      const dedupe = () => {
        frame = 0
        const panel = document.querySelector('[data-shortcut-modal="settings"]')
        if (panel !== observedPanel) {
          panelObserver?.disconnect()
          observedPanel = panel ?? undefined
          if (panel !== null) {
            panelObserver = new MutationObserver(schedule)
            panelObserver.observe(panel, { childList: true, subtree: true })
          }
        }
        const nav = panel?.querySelector('nav')
        const name = label()
        const duplicates = new Set([...(nav?.querySelectorAll('button') ?? [])].filter(button => button.textContent.trim() === name).slice(1))
        for (const button of hidden.keys()) if (!duplicates.has(button)) restore(button)
        for (const button of duplicates) {
          if (button.style.display === 'none') continue
          hidden.set(button, button.style.display)
          button.style.display = 'none'
          button.dataset.dmsHidden = 'true'
        }
      }
      const schedule = () => { if (frame === 0) frame = requestAnimationFrame(dedupe) }
      // 设置对话框挂在 body 下、#root 旁边，所以 body 只看直接子节点就够了，不跟着聊天流式输出跑。
      const bodyObserver = new MutationObserver(schedule)
      bodyObserver.observe(document.body, { childList: true })
      schedule()
      return () => {
        bodyObserver.disconnect()
        panelObserver?.disconnect()
        if (frame !== 0) cancelAnimationFrame(frame)
        for (const button of hidden.keys()) restore(button)
      }
    }, 'dsh-model-settings: one Models nav row')
  }

  // ---- src/client/model-settings/parts.js ----
  /** 几个页面共用的小部件、取数和 schema 读取。 */

  /**
   * 订阅页面数据。
   * @param {object} app 插件的共享对象。
   * @returns {object} 当前快照。
   */
  function useSnapshot(app) {
    return useSyncExternalStore(app.store.subscribe, app.store.getSnapshot)
  }

  /**
   * 切换语言或词典晚到时重新渲染。
   * @param {object} app 插件的共享对象。
   */
  function useLocaleRevision(app) {
    const locale = app.ctx.locale
    useSyncExternalStore(useCallback(listener => locale.subscribe(listener), [locale]), () => locale.getSnapshot().revision)
  }

  function useCredentialDraft(snapshot, ref, empty) {
    const [edit, setEdit] = useState(undefined)
    const update = draft => setEdit(previous => draft === empty ? undefined : {
      draft, version: previous?.version ?? credentialVersionOf(snapshot, ref),
    })
    return [edit?.draft ?? empty, update, edit?.version]
  }

  function ModelReadFailure({ app, snapshot, catalog = true, providers = true }) {
    const messages = snapshot.status === 'error' ? [snapshot.settingsError ? app.t('loadFailedSettings') : app.t('loadFailed', { message: snapshot.error ?? '' })] : [
      providers && snapshot.providerReadError && app.t('providerReadFailed'),
      snapshot.credentialError && app.t('loadFailedCredentials'),
      catalog && snapshot.catalogError && app.t('loadFailedCatalog'),
    ].filter(Boolean)
    if (!messages.length) return null
    return h('div', { className: 'dms-row' },
      messages.map(text => h('p', { key: text, className: 'dms-note dms-err', role: 'alert' }, text)),
      h(ui.Button, { variant: 'outline', size: 'sm', onClick: () => { void app.store.load() } }, app.t('retry')))
  }

  /** 列表行右侧的箭头，用 DSH 自己的图标。 */
  function Chevron() {
    return h(ui.IconChevronRightOutlineRegular, { size: 16, className: 'dms-chev' })
  }

  /** 图标：首字母加品牌色。 */
  function Icon({ meta, size }) {
    return h('span', { className: `dms-ico${size === undefined ? '' : ` dms-${size}`}`, style: { '--dms-c': meta.color }, 'aria-hidden': 'true' }, meta.initials)
  }

  /**
   * 提供商目录里的名字按哪种语言取：跟着词典，界面上的字是哪种语言就用哪种。
   * @param {object} app 插件的共享对象。
   * @returns {'zh' | 'en'} 语言。
   */
  function catalogLang(app) {
    return app.t('catalogLang') === 'en' ? 'en' : 'zh'
  }

  /**
   * 拼接几项文字用的标点：list 并列的几项，clause 并列的分句，sentence 两句之间，colon 名称和值之间。
   * @param {object} app 插件的共享对象。
   * @returns {{ list: string, clause: string, sentence: string, colon: string }} 标点。
   */
  function punctuation(app) {
    return catalogLang(app) === 'en' ? { list: ', ', clause: '; ', sentence: ' ', colon: ': ' } : { list: '、', clause: '；', sentence: '', colon: '：' }
  }

  /**
   * 一行在界面上的名字、标签、域名和图标。
   * @param {object} app 插件的共享对象。
   * @param {object} row 拼好的行。
   * @returns {object} routeMeta 的结果。
   */
  function metaOf(app, row) {
    return routeMeta(row.entry.provider, row.entry, catalogLang(app))
  }

  /**
   * 检查失败的原因写成一句话。
   * @param {object} app 插件的共享对象。
   * @param {object} check 检查结果。
   * @param {object} meta 这一家的显示信息。
   * @param {boolean} short 列表上用短句。
   * @returns {string} 原因。
   */
  function reasonText(app, check, meta, short) {
    const reason = ['auth', 'forbidden', 'rate', 'notFound', 'network', 'timeout', 'noModel'].includes(check.reason) ? check.reason : 'other'
    // 列表和头部只有一行：别的错误只写 HTTP 状态码，原文留给详情页的检查结果那一行。
    const message = short && reason === 'other'
      ? check.status !== undefined ? `HTTP ${check.status}` : (check.message ?? '').slice(0, 60)
      : check.message ?? ''
    return app.t(`${short ? 'short' : 'reason'}${reason}`, {
      status: check.status ?? 401, host: meta.domain ?? meta.name, seconds: check.seconds ?? 20, message,
    })
  }

  /**
   * 一行的状态：颜色和文字。
   * @param {object} app 插件的共享对象。
   * @param {object} snapshot 页面快照。
   * @param {object} row 拼好的行。
   * @returns {{ tone: string, text: string }} 状态。
   */
  function statusOf(app, snapshot, row) {
    const check = snapshot.checks.get(row.entry.provider)
    const facts = catalogFactsOf(row.entry.provider, snapshot.catalog)
    const status = rowStatus(row, { check, catalogFailure: facts.failure, credentialError: snapshot.credentialError })
    const text = status.key === 'statusCheckFailed'
      ? app.t('statusCheckFailed', { reason: reasonText(app, check, metaOf(app, row), true) })
      : app.t(status.key, status.vars)
    return { key: status.key, tone: status.tone, text }
  }

  /**
   * 「配置有误」「未运行」的原因，DSH 的原文。
   * @param {object} snapshot 页面快照。
   * @param {object} row 拼好的行。
   * @returns {string | undefined} 原文；没有报错时 undefined。
   */
  function configErrorOf(snapshot, row) {
    return row.entry.error ?? catalogFactsOf(row.entry.provider, snapshot.catalog).failure
  }

  function State({ status }) {
    return h('span', { className: 'dms-state', 'data-tone': status.tone }, status.text)
  }

  /**
   * 详情页和填写页顶上的一行：图标、名字和标签、域名，下面可以再接一行状态。
   * @param {object} [side] 标题行右边的操作（详情页的「更新能力数据」）；不给时右边空着。
   */
  function HeadRow({ meta, name, tags, domain, side, children }) {
    return h('div', { className: side === undefined || side === null ? 'dms-row' : 'dms-row dms-headrow', style: { flexWrap: 'nowrap', alignItems: 'flex-start', minWidth: 0 } },
      h(Icon, { meta, size: 'lg' }),
      h('div', { className: 'dms-main' },
        h('h2', { className: 'dms-title dms-name', style: { fontSize: '16px' } }, name, tags.map(tag => h('span', { key: tag, className: 'dms-tag' }, tag))),
        domain === undefined ? null : h('span', { className: 'dms-meta' }, domain),
        children),
      side)
  }

  function Crumb({ label, onClick }) {
    return h('button', { type: 'button', className: 'dms-crumb', onClick }, h(ui.IconChevronLeftOutlineRegular, { size: 14 }), label)
  }

  /** 带标签、错误和说明的一块输入。 */
  function Field({ id, label, extra, error, hint, children }) {
    return h('div', { className: 'dms-field' },
      h('div', { className: 'dms-label' }, h('label', { htmlFor: id }, label), extra ?? null),
      children,
      error ? h('p', { className: 'dms-note dms-err', role: 'alert' }, error) : null,
      hint ? h('p', { className: 'dms-hint' }, hint) : null)
  }

  function TextInput({ id, value, onChange, placeholder, invalid, disabled, mono, autoFocus, onKeyDown, inputRef, label }) {
    return h('input', {
      id, ref: inputRef, className: `dms-input${mono ? ' dms-mono' : ''}`, value, placeholder, disabled, autoFocus, onKeyDown,
      spellCheck: false, autoComplete: 'off', 'aria-invalid': invalid ? 'true' : undefined, 'aria-label': label,
      onChange: event => onChange(event.target.value),
    })
  }

  /** 外部链接，例如控制台的「获取 API 密钥」。 */
  function ExternalLink({ href, children }) {
    return h('a', { className: 'dms-link', href, target: '_blank', rel: 'noreferrer noopener' }, children, h(ui.IconRightUpOutlineRegular, { size: 12 }))
  }

  /**
   * 按 DSH 的界面语言写时间。
   * @param {object} app 插件的共享对象。
   * @param {number} at 毫秒时间戳。
   * @returns {string} 例如 03:40。
   */
  function formatClock(app, at) {
    const active = app.ctx.locale.getSnapshot().active
    return new Date(at).toLocaleTimeString(active === 'zh' ? 'zh-CN' : active, { hour: '2-digit', minute: '2-digit', hour12: false })
  }

  /**
   * 这一家要不要 API 密钥：配置里点名了凭据，或者目录说它读环境变量里的 key。
   * @param {object} row 拼好的行。
   * @returns {boolean} 需要时为 true。
   */
  function needsKey(row) {
    return row.apiKeyEnv !== undefined || row.entry.declared === true || (row.entry.nativeAuth?.env ?? []).length > 0
  }

  /**
   * 在用同一个凭据名的提供商，写成列表上看得到的名字：一家写它的名字，几家写第一家加「等 N 个提供商」。
   * 伴随条目在列表上并进了原提供商，算成原提供商（用户看得到的那张卡片）。
   * @param {object} app 插件的共享对象。
   * @param {object} snapshot 页面快照。
   * @param {readonly string[]} users 使用它的路由标识符（credentialUsers 或 credentialNamedBy 的结果），至少一个。
   * @returns {string} 名字。
   */
  function sharersLabel(app, snapshot, users) {
    const names = [...new Set(users.map((user) => {
      const named = snapshot.rows.find(candidate => candidate.entry.provider === user)
      const row = named?.companionOf === undefined ? named : snapshot.rows.find(candidate => candidate.entry.provider === named.companionOf.origin) ?? named
      return row === undefined ? user : metaOf(app, row).name
    }))]
    return names.length === 1 ? names[0] : spaced(app.t('keySharers', { provider: names[0], count: names.length, more: names.length - 1 }))
  }

  /**
   * 凭据名已被别的提供商使用时的说明；没有别人使用时 undefined。
   * @param {object} app 插件的共享对象。
   * @param {object} snapshot 页面快照。
   * @param {string} ref 凭据名。
   * @param {readonly string[]} users 使用它的路由标识符（credentialUsers 或 credentialNamedBy 的结果）。
   * @param {'keyRefTakenSave' | 'keyTakenNoClear'} key 哪一句：不能改凭据名的命名空间存密钥前用 keyRefTakenSave，别人也在用时不让清除用 keyTakenNoClear。
   * @returns {string | undefined} 说明。
   */
  function keyRefTakenText(app, snapshot, ref, users, key) {
    if (users.length === 0) return undefined
    return spaced(app.t(key, { ref, provider: sharersLabel(app, snapshot, users) }))
  }

  /**
   * 中文和英文、数字之间留一个空格（DESIGN.md 的排版规矩）。提供商的名字可能是中文也可能是英文，
   * 词条里的占位符两边都写空格，填好名字以后按两边的字处理：两边都是中文时去掉，中英文相接处补上。
   * @param {string} text 填好占位符的句子。
   * @returns {string} 空格处理好的句子。
   */
  function spaced(text) {
    return text.replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, '').replace(/(\p{Script=Han})([A-Za-z0-9])/gu, '$1 $2').replace(/([A-Za-z0-9])(\p{Script=Han})/gu, '$1 $2')
  }

  /**
   * 两选一，照 DSH 的 role="radio" 按钮（dsh-client-ui-settings-account 的 OnboardingProcessStep）：整行可点，
   * 上下左右方向键换选项；还没选时 Tab 落在第一项。说明只在传了 note 的选项下出现，读屏软件把它当描述、不并进名字。
   * detail（比如密钥框）紧跟在选中的那一项下面，不放在整组最后，免得看着像属于别的选项。
   * @param {{ id: string, label: string, describedBy?: string, value: string | undefined, options: { value: string, label: string, note?: string }[], detail?: object, disabled?: boolean, onChange: (value: string) => void }} props
   *   id 用来拼各项名字和说明的 id；label 是整组的无障碍名称；describedBy 指向整组的冲突说明；value 是选中的那一项，undefined 时都没选。
   * @returns {object} React 元素。
   */
  function KeyChoice({ id, label, describedBy, value, options, detail, disabled = false, onChange }) {
    const buttons = useRef([])
    const step = (index, delta) => {
      if (disabled) return
      const next = (index + delta + options.length) % options.length
      onChange(options[next].value)
      buttons.current[next]?.focus()
    }
    return h('div', { className: 'dms-opts', role: 'radiogroup', 'aria-label': label, 'aria-describedby': describedBy, 'aria-disabled': disabled ? 'true' : undefined },
      options.flatMap((option, index) => [
        h('button', {
          key: option.value, type: 'button', role: 'radio', className: 'dms-opt', disabled,
          ref: (element) => { buttons.current[index] = element },
          'aria-checked': value === option.value ? 'true' : 'false',
          'aria-labelledby': `${id}-${option.value}`, ...option.note === undefined ? {} : { 'aria-describedby': `${id}-${option.value}-note` },
          tabIndex: value === option.value || (value === undefined && index === 0) ? 0 : -1,
          onClick: () => { if (!disabled && option.value !== value) onChange(option.value) },
          onKeyDown: (event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowRight') { event.preventDefault(); step(index, 1) }
            else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') { event.preventDefault(); step(index, -1) }
          },
        },
        h('span', { className: 'dms-radio', 'aria-hidden': 'true' }),
        h('span', { className: 'dms-opt-main' },
          h('span', { id: `${id}-${option.value}` }, option.label),
          option.note === undefined ? null : h('span', { className: 'dms-opt-note', id: `${id}-${option.value}-note` }, option.note))),
        value === option.value && detail !== undefined && detail !== null ? h('div', { key: `${option.value}-detail`, className: 'dms-under' }, detail) : null,
      ]))
  }

  /**
   * 「共用」时那一行说明：对方已经存了密钥就写用的是哪一把，没存就说填了两边都用。
   * @param {object} app 插件的共享对象。
   * @param {{ configured?: boolean, source?: string, masked?: string } | undefined} info 凭据名在凭据库里的状态（credentialInfoOf）。
   * @param {string} ref 共用的凭据名。
   * @param {string} provider 对方的名字（sharersLabel）。
   * @returns {{ note: string, needsKey: boolean }} 说明，以及这时还要不要填密钥。
   */
  function shareNoteOf(app, info, ref, provider) {
    if (info?.configured !== true) return { note: spaced(app.t('keyShareUnsaved', { provider })), needsKey: true }
    if (info.source !== 'file') return { note: spaced(app.t('keyShareEnv', { ref, provider })), needsKey: false }
    return { note: spaced(info.masked ? app.t('keyShareSaved', { provider, masked: info.masked }) : app.t('keyShareSavedPlain', { provider })), needsKey: false }
  }

  /**
   * 顺次用 `credentials.describe` 跳过凭据库/环境里已经存在的名字（没人引用的旧凭据或环境变量）。
   * 每批最多查 16 个候选（远低于服务端 64 的单批上限），找到第一个 `configured === false` 的即停，查不到可用的名字时停下。
   * @param {(refs: string[]) => Promise<{ ok: boolean, value?: Record<string, { configured?: boolean }> }>} describeCredentials 查询接口。
   * @param {readonly object[]} rows 拼好的行。
   * @param {string} ref 被占用的凭据名。
   * @returns {Promise<string | undefined>} 确认可用的新凭据名。
   */
  async function probeSeparateKeyRef(describeCredentials, rows, ref) {
    const taken = []
    for (let batch = 0; batch < 16; batch += 1) {
      const candidates = []
      for (let index = 0; index < 16; index += 1) candidates.push(separateKeyRef(rows, ref, [...taken, ...candidates]))
      const answer = await describeCredentials(candidates)
      if (!answer?.ok) return undefined
      for (const candidate of candidates) {
        if (answer.value?.[candidate]?.configured === false) return candidate
        taken.push(candidate)
      }
    }
    return undefined
  }

  /**
   * 为「单独存一把 / 只替换这一家」算新凭据名；有冲突且注入了 `describeCredentials` 时顺便查凭据库躲开未引用的旧凭据。
   * @param {object} app 插件的共享对象。
   * @param {readonly object[]} rows 拼好的行。
   * @param {string} ref 原凭据名。
   * @param {boolean} active 当前是否存在凭据名冲突。
   * @returns {{ ref: string, pending: boolean, retry?: Function }} 新凭据名，以及是否还在等 `describeCredentials` 返回。
   */
  function useSeparateKeyRef(app, rows, ref, active) {
    const fallback = separateKeyRef(rows, ref)
    const describe = app.ops?.describeCredentials
    const [resolved, setResolved] = useState(undefined)
    const [attempt, setAttempt] = useState(0)
    useEffect(() => {
      if (!active) return undefined
      let live = true
      void probeSeparateKeyRef(describe, rows, ref).catch(() => undefined).then((next) => {
        if (live) setResolved({ ref, rows, attempt, value: next })
      })
      return () => { live = false }
    }, [active, ref, rows, describe, attempt])
    if (!active) return { ref: fallback, pending: false }
    if (resolved?.ref === ref && resolved?.rows === rows && resolved?.attempt === attempt) {
      if (resolved.value !== undefined) return { ref: resolved.value, pending: false, refresh: () => setAttempt(n => n + 1) }
      return { ref: fallback, pending: true, retry: () => setAttempt(n => n + 1) }
    }
    return { ref: fallback, pending: true }
  }

  /** 已经写入引用但密钥未写成。只有仍然空闲的名字可以原地补存。 */
  function useKeyDestination(app, rows, ref, shared, committed) {
    const [taken, setTaken] = useState()
    const [selected, select] = useState()
    const occupied = committed && !shared && (taken === ref || credentialInfoOf(rows, ref)?.configured === true)
    const separate = useSeparateKeyRef(app, rows, ref, shared || occupied)
    const replacement = occupied && !separate.pending && selected?.from === ref && selected.to === separate.ref
      ? separate.ref : undefined
    return {
      ...separate, occupied, replacement, blocked: occupied && !replacement,
      markTaken() { setTaken(ref); select(undefined) },
      control: disabled => !occupied ? null : h('div', { className: 'dms-note' },
        h('span', null, app.t('keyRetryOccupied', { ref })),
        separate.retry ? h(SeparateKeyRetry, { app, retry: separate.retry })
          : replacement ? h('span', null, app.t('keyRetryTarget', { ref: replacement }))
            : h(ui.Button, { variant: 'outline', size: 'sm', disabled: disabled || separate.pending,
                onClick: () => select({ from: ref, to: separate.ref }) }, app.t('keySeparateOption'))),
    }
  }

  function SeparateKeyRetry({ app, retry }) {
    return retry === undefined ? null : h('div', { className: 'dms-note dms-err', role: 'alert' },
      app.t('keyProbeFailed'), h(ui.Button, { variant: 'outline', size: 'sm', onClick: retry }, app.t('retry')))
  }

  /**
   * 添加提供商时凭据名被别的提供商用着：两个选项、选了以后存到哪个凭据名、选项下面要不要出密钥框。
   * 说明只写在选中的那一项下面。
   * @param {object} app 插件的共享对象。
   * @param {object} snapshot 页面快照。
   * @param {string} ref 这一家按规则会用的凭据名。
   * @param {readonly string[]} users 已经在用它的提供商（至少一个）。
   * @param {'share' | 'separate' | undefined} share 选了哪一项。
   * @param {string | undefined} [fixedSeparate] 已经写进配置的单独凭据名；写好配置后快照重读，再算会往上加，所以沿用它。
   * @returns {{ provider: string, options: object[], target: string | undefined, showKey: boolean, keyRequired: boolean }}
   *   provider 是对方的名字；target 没选时 undefined；showKey 表示要出密钥框，keyRequired 表示这个框必须填。
   */
  function shareChoiceOf(app, snapshot, ref, users, share, fixedSeparate) {
    const provider = sharersLabel(app, snapshot, users)
    const shared = shareNoteOf(app, credentialInfoOf(snapshot.rows, ref), ref, provider)
    const separate = fixedSeparate ?? separateKeyRef(snapshot.rows, ref)
    return {
      provider,
      options: [
        { value: 'share', label: spaced(app.t('keyShareOption', { provider })), ...share === 'share' ? { note: shared.note } : {} },
        { value: 'separate', label: app.t('keySeparateOption'), ...share === 'separate' ? { note: spaced(app.t('keySeparateNote', { ref: separate, provider })) } : {} },
      ],
      target: share === 'share' ? ref : share === 'separate' ? separate : undefined,
      showKey: share === 'separate' || (share === 'share' && shared.needsKey),
      keyRequired: share === 'separate',
    }
  }

  /** 任何 dict 路由键都走到同一个配置节点，这个键不会和真的路由撞上。 */
  const PROBE_ROUTE = '\u0000probe'

  /**
   * 手工声明的路由能用的 API 协议，从 pi-ai 命名空间自己的 schema 读，和适配器接受的保持一致。
   * @param {object} schema 设置 schema 操作。
   * @param {object | undefined} namespace pi-ai 命名空间。
   * @returns {string[]} 协议标识符。
   */
  function protocolChoicesOf(schema, namespace) {
    if (namespace === undefined) return []
    const node = schema.nodeAtPath(schema.rehydrate(namespace.schema), ['providers', PROBE_ROUTE, 'api'])
    if (node?.type !== 'union' || node.list === undefined) return []
    return node.list.map(entry => entry.value).filter(value => typeof value === 'string')
  }

  /**
   * 手工声明的路由的模型能声明的推理档位，同样从 schema 读。
   * @param {object} schema 设置 schema 操作。
   * @param {object | undefined} namespace pi-ai 命名空间。
   * @returns {string[]} 档位，按升级顺序。
   */
  function reasoningLevelsOf(schema, namespace) {
    if (namespace === undefined) return []
    const node = schema.nodeAtPath(schema.rehydrate(namespace.schema), ['providers', PROBE_ROUTE, 'models', '0', 'reasoningEfforts'])
    const keys = (node?.list ?? []).find(branch => branch.type === 'dict')?.sKey
    return (keys?.list ?? []).map(entry => entry.value).filter(value => typeof value === 'string')
  }

  /**
   * 协议的产品名。
   * @param {object} app 插件的共享对象。
   * @param {string} api 协议标识符。
   * @returns {string} 产品名；没起名的协议显示标识符。
   */
  function protocolLabel(app, api) {
    const key = `protocol.${api}`
    const text = app.t(key)
    return text === key ? api : text
  }

  /**
   * 自动判断协议：地址的路径里有 anthropic 就先按 Anthropic Messages，否则按 OpenAI Chat Completions。
   * @param {string} baseURL API 地址。
   * @param {readonly string[]} choices 可用的协议。
   * @returns {string} 协议标识符。
   */
  function guessProtocol(baseURL, choices) {
    const anthropic = /anthropic/i.test(baseURL) && choices.includes('anthropic-messages')
    if (anthropic) return 'anthropic-messages'
    return choices.includes('openai-completions') ? 'openai-completions' : choices[0] ?? 'openai-completions'
  }

  // ---- src/client/model-settings/capabilities-update.js ----
  /**
   * 「更新能力数据」：把各提供商的模型行按能力数据算出改动清单，确认后改行。
   * 改的字段只有上下文窗口、输入类型和推理等级；最大输出 token 数（maxTokens）永远不填、不改。
   */

  /** 清单里只认这三个字段：上下文窗口、输入类型（pi-ai 写 input，DeepSeek 写 inputModalities）、推理等级。 */
  const CAPABILITY_FIELDS = new Set(['contextWindow', 'input', 'inputModalities', 'reasoningEfforts'])

  /**
   * 按改动清单改模型行（不改原行）。同一模型 ID 的改动按清单里的顺序落到同一 ID 的行上，ID 重复的行按出现顺序分。
   * 输入类型走 withInputTypes：DeepSeek 去掉图片时一并去掉图片的上限字段，适配器在没有图片输入时会拒绝它们。
   * @param {readonly Record<string, unknown>[]} rows 模型行。
   * @param {readonly { model: string, field: string, to: unknown }[]} changes 改动清单（diffModelCapabilities 的 changes）。
   * @returns {Record<string, unknown>[]} 新的行；没有改动的行还是原来那一个。
   */
  function applyCapabilityChanges(rows, changes) {
    const pending = new Map()
    for (const change of changes) {
      if (!CAPABILITY_FIELDS.has(change.field)) continue
      const key = change.index ?? change.model
      const queue = pending.get(key)
      if (queue === undefined) pending.set(key, [change])
      else queue.push(change)
    }
    return rows.map((row, index) => {
      const queue = typeof row?.id === 'string' ? pending.get(index) ?? pending.get(row.id) : undefined
      if (queue === undefined || queue.length === 0) return row
      let next = row
      while (queue.length > 0) {
        const change = queue.shift()
        next = change.field === 'input' || change.field === 'inputModalities'
          ? withInputTypes(next, change.field === 'inputModalities' ? 'deepseek' : 'pi-ai', change.to)
          : { ...next, [change.field]: change.to }
      }
      return next
    })
  }

  /**
   * 这一行的推理档位能不能写：协议只收某几档且参数值须和档位同名（Gemini API）时，能力数据里的档位对不上就不写，免得写进去保存不了。
   * @param {{ rows: readonly Record<string, unknown>[], levelsFor?: (row: Record<string, unknown>) => { levels: readonly string[], levelsOnly: boolean } }} target 这一组提供商。
   * @param {{ model: string, field: string, to: unknown }} change 一处改动。
   * @returns {boolean} 能写时为 true。
   */
  function effortsFit(target, change) {
    if (change.field !== 'reasoningEfforts' || target.levelsFor === undefined) return true
    const row = target.rows[change.index]
    const levels = row === undefined ? undefined : target.levelsFor(row)
    if (levels?.levelsOnly !== true) return true
    return validateReasoningEfforts([{ reasoningEfforts: change.to }], levels.levels) === undefined
  }

  /**
   * 各提供商按能力数据算出的改动清单：每家一组，另有合计和查不到能力数据的模型。
   * @param {readonly { provider: string, rows: readonly Record<string, unknown>[], endpoint?: string, endpoints?: readonly (string | undefined)[], family?: 'pi-ai' | 'deepseek', levelsFor?: (row: Record<string, unknown>) => { levels: readonly string[], levelsOnly: boolean } }[]} targets 每组共用一个地址，伴随条目则按行提供地址。
   * @param {object} [data] 能力数据（接口返回的对象）；省略时用随包的那一份。
   * @returns {{ groups: { target: object, changes: object[], unknown: object[] }[], changes: number, models: number, unknown: { provider: string, model: string }[] }}
   *   changes 是改动处数，models 是有改动的模型数（按提供商分别计），unknown 是查不到能力数据的模型。
   */
  function planCapabilityUpdate(targets, data) {
    const groups = []
    const unknown = []
    const models = new Set()
    let changes = 0
    for (const target of targets) {
      const diff = { changes: [], unknown: [] }
      target.rows.forEach((row, index) => {
        const endpoint = target.endpoints?.[index] ?? target.endpoint
        const result = diffModelCapabilities([row], data, { provider: target.provider, endpoint, family: target.family })
        diff.changes.push(...result.changes.map(change => ({ ...change, index })))
        diff.unknown.push(...result.unknown)
      })
      const kept = diff.changes.filter(change => CAPABILITY_FIELDS.has(change.field) && effortsFit(target, change))
      for (const change of kept) models.add(`${target.provider}\u0000${change.model}`)
      changes += kept.length
      unknown.push(...diff.unknown)
      groups.push({ target, changes: kept, unknown: diff.unknown })
    }
    return { groups, changes, models: models.size, unknown }
  }

  /**
   * 能力数据的日期写成 MM-DD：随包的 YYYY-MM-DD 直接取月日，现抓的 ISO 时间按本地时区取。
   * @param {unknown} generated 接口给的 generated。
   * @returns {string} 月日；读不出来时照原样。
   */
  function capabilityDate(generated) {
    const text = typeof generated === 'string' ? generated : ''
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text.slice(5)
    const at = Date.parse(text)
    if (Number.isNaN(at)) return text
    const date = new Date(at)
    return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  }

  /** 页面上显示的数据日期：中文写“M月D日”，英文保留 MM-DD。 */
  function shownDate(app, generated) {
    const text = capabilityDate(generated)
    const match = /^(\d{2})-(\d{2})$/.exec(text)
    return match === null || app.t('catalogLang') !== 'zh' ? text : `${Number(match[1])}月${Number(match[2])}日`
  }

  /** 清单里字段的叫法（copy.js 的键）。 */
  const CAPABILITY_FIELD_KEYS = { contextWindow: 'contextWindow', input: 'inputTypes', inputModalities: 'inputTypes', reasoningEfforts: 'modelReasoning' }

  const capIsRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value)

  /** 能力数据的生成时间：接口没给时用随包那一份的。 */
  const generatedOf = data => (typeof data?.generated === 'string' ? data.generated : GENERATED_CAPABILITIES.generated)

  /** 完整数字：整数带千分位（1,048,576），不是整数的照原样。 */
  const fullNumber = value => (Number.isInteger(value) ? value.toLocaleString('en-US') : String(value))

  /** 清单里单独一个窗口大小的写法：能缩写成 K、M 的缩写（128K、1M），否则写带千分位的完整数字。 */
  const windowText = value => (formatCapacity(value) === String(value) ? fullNumber(value) : formatCapacity(value))

  /**
   * 清单里上下文窗口两边的写法：两边用同一种格式。
   * 两边都能缩写、缩写后还不一样时用缩写（128K › 400K）；否则两边都写带千分位的完整数字（1,048,576 › 1,000,000），
   * 免得一边缩写一边照原样，也免得不同的值被缩写成同一个样子（1,048,576 和 1,000,000 都是「1M」）。值相等的不进清单。
   * @param {object} app 插件的共享对象。
   * @param {unknown} from 当前值。
   * @param {unknown} to 改为后的值。
   * @returns {[string, string]} 当前值和改为后的值的写法。
   */
  function contextWindowPair(app, from, to) {
    const isNumber = value => typeof value === 'number'
    if (!isNumber(from) || !isNumber(to)) return [isNumber(from) ? windowText(from) : app.t('capUnset'), isNumber(to) ? windowText(to) : app.t('capUnset')]
    const shortFrom = formatCapacity(from)
    const shortTo = formatCapacity(to)
    const short = shortFrom !== String(from) && shortTo !== String(to) && shortFrom !== shortTo
    return short ? [shortFrom, shortTo] : [fullNumber(from), fullNumber(to)]
  }

  /**
   * 清单里一个值的写法：输入类型写「文本、图片」；推理等级写档位名，没写写「未填写」，关掉写「关闭」。上下文窗口两边一起写，见 contextWindowPair。
   * @param {object} app 插件的共享对象。
   * @param {string} field 字段名。
   * @param {unknown} value 值。
   * @returns {string} 写法。
   */
  function capabilityValueText(app, field, value) {
    if (field === 'input' || field === 'inputModalities') {
      return Array.isArray(value) && value.length > 0
        ? value.map(type => (type === 'image' ? app.t('inputImage') : type === 'text' ? app.t('inputText') : String(type))).join(punctuation(app).list)
        : app.t('capUnset')
    }
    if (field === 'reasoningEfforts') {
      if (value === null || (typeof value === 'object' && Object.keys(value).length === 0)) return app.t('capEffortsOff')
      return typeof value === 'object' ? Object.entries(value).map(([level, param]) => level === param ? level : `${level} (${JSON.stringify(param)})`).join(punctuation(app).list) : app.t('capUnset')
    }
    return String(value ?? '')
  }

  /**
   * 清单顶上的数据来源和日期，写明这次用的是哪一份：现抓成功的写「现抓」；
   * 现抓失败、改用之前现抓的缓存时写「{date} 现抓的缓存」，改用随包数据时写「随包（{date}）」。
   * @param {object} app 插件的共享对象。
   * @param {object} [data] 这次用的能力数据。
   * @param {string} [failure] 现抓失败的原因；现抓成功时省略。
   * @returns {string} 一行字。
   */
  function capabilitySourceText(app, data, failure) {
    const date = shownDate(app, generatedOf(data))
    if (failure === undefined) return app.t('capSourceLive', { date })
    return app.t(data?.source === 'live' ? 'capSourceCache' : 'capSourceBundled', { date })
  }

  /**
   * 现抓失败的原因换成界面语言时认得的几类（后端 fetchJsonBounded 的原话格式）：超时、HTTP 状态码、连不上、不是合法 JSON、超过大小上限。
   * 每条都带上出错的地址和关键数字；其余少见的照后端原话。
   */
  const CAPABILITY_FAILURES = [
    { pattern: /^(.+?) request timed out after (\d+)ms$/, key: 'capFailTimeout', params: match => ({ source: match[1], ms: fullNumber(Number(match[2])) }) },
    { pattern: /^(.+?) returned HTTP (\d{3})$/, key: 'capFailHttp', params: match => ({ source: match[1], status: match[2] }) },
    { pattern: /^(.+?) (?:fetch|stream read) failed: (.+)$/, key: 'capFailNetwork', params: match => ({ source: match[1], detail: match[2] }) },
    { pattern: /^(.+?) returned invalid JSON: (.+)$/, key: 'capFailJson', params: match => ({ source: match[1], detail: match[2] }) },
    { pattern: /^(.+?) JSON root must be an object$/, key: 'capFailJsonRoot', params: match => ({ source: match[1] }) },
    { pattern: /^(.+?) response exceeds size limit \((\d+) bytes\)$/, key: 'capFailSize', params: match => ({ source: match[1], bytes: fullNumber(Number(match[2])) }) },
  ]

  /**
   * 现抓失败的原因：认得的几类按界面语言写明出错的地址和关键数字，其余照原话。
   * @param {object} app 插件的共享对象。
   * @param {unknown} message 接口给的失败原因。
   * @returns {string} 写法。
   */
  function capabilityFailureText(app, message) {
    const text = typeof message === 'string' ? message : String(message ?? '')
    for (const { pattern, key, params } of CAPABILITY_FAILURES) {
      const match = pattern.exec(text)
      if (match !== null) return app.t(key, params(match))
    }
    return text
  }

  /** 一家提供商的改动：图标、名字、标签、「N 个模型 · M 处改动」，下面是每个字段一行（模型、字段、当前值 → 改为后的值）。 */
  function ChangeGroup({ app, group }) {
    const { target, changes } = group
    const models = new Set(changes.map(change => change.model)).size
    return h('div', { className: 'dms-cgrp' },
      h('div', { className: 'dms-cghead' },
        h(Icon, { meta: target.meta, size: 'sm' }),
        h('span', { className: 'dms-cgname' }, target.name, (target.tags ?? []).map(tag => h('span', { key: tag, className: 'dms-tag' }, tag))),
        h('span', { className: 'dms-cgmeta' }, app.t('capGroupMeta', { models, changes: changes.length }))),
      changes.map((change, index) => {
        const pair = change.field === 'contextWindow' ? contextWindowPair(app, change.from, change.to)
          : [capabilityValueText(app, change.field, change.from), capabilityValueText(app, change.field, change.to)]
        return h('div', { key: `${change.model}-${change.field}-${index}`, className: 'dms-crow' },
          h('span', { className: 'dms-cmodel dms-mono' }, change.model),
          h('span', { className: 'dms-cfield' }, app.t(CAPABILITY_FIELD_KEYS[change.field])),
          h('span', { className: 'dms-cold' }, pair[0]),
          h(ui.IconChevronRightOutlineRegular, { size: 14, className: 'dms-carrow' }),
          h('span', { className: 'dms-cnew' }, pair[1]))
      }))
  }

  /** 查不到能力数据的模型：单独一组，标「未变更」，每行是提供商和模型 ID。 */
  function UnknownGroup({ app, items, targetOf }) {
    return h('div', { className: 'dms-cgrp' },
      h('div', { className: 'dms-cghead' },
        h('span', { className: 'dms-ico dms-sm', style: { '--dms-c': '#4b4d52' }, 'aria-hidden': 'true' }, h(ui.IconSearchOutlineRegular, { size: 12 })),
        h('span', { className: 'dms-cgname' }, app.t('capUnknownTitle')),
        h('span', { className: 'dms-cgmeta' }, app.t('capUnknownMeta', { count: items.length }))),
      items.map((item, index) => {
        const target = targetOf.get(item.provider)
        return h('div', { key: `${item.provider}-${item.model}-${index}`, className: 'dms-cunk' },
          h('span', { className: 'dms-cunkp' },
            target === undefined ? null : h(Icon, { meta: target.meta, size: 'sm' }),
            target?.name ?? item.provider,
            (target?.tags ?? []).map(tag => h('span', { key: tag, className: 'dms-tag' }, tag))),
          h('span', { className: 'dms-mono' }, item.model))
      }))
  }

  /**
   * 「更新能力数据」的入口和改动清单对话框。
   * 点了先现抓最新能力数据（失败就改用 GET 到的数据并在清单顶部写明），再列出每一处要改什么；确认后交给 onApply。
   * @param {object} props
   * @param {object} props.app 插件的共享对象。
   * @param {(data: object | undefined) => { list: object[], unreadable: { name: string, reason: string }[] } | Promise<{ list: object[], unreadable: object[] }>} props.targets 要检查的提供商（见 planCapabilityUpdate），按这次用的能力数据给。
   * @param {(plan: object) => object | Promise<object>} props.onApply 确认后怎么改（模型页直接写入，详情页只改草稿）。
   * @param {(result: object) => void} [props.onDone] 改完后的结果。
   * @param {boolean} [props.disabled] 入口暂时不可点。
   */
  function CapabilitiesUpdate({ app, targets, onApply, onDone, disabled, capabilities, comparisonKey }) {
    const [state, setState] = useState(undefined)
    const [changes, setChanges] = useState(undefined)
    const live = useRef(true)
    const run = useRef(0)
    useEffect(() => {
      live.current = true
      return () => { live.current = false }
    }, [])
    useEffect(() => {
      let active = true
      setChanges(undefined)
      if (capabilities !== undefined && !disabled) {
        void Promise.resolve().then(() => targets(capabilities)).then(({ list }) => {
          if (active) setChanges(planCapabilityUpdate(list, capabilities).changes)
        }).catch(() => {})
      }
      return () => { active = false }
    }, [capabilities, comparisonKey, disabled])
    const close = () => {
      run.current += 1
      if (live.current) setState(undefined)
    }
    const open = async () => {
      const mine = ++run.current
      setState({ phase: 'loading' })
      const fresh = await app.ops.refreshCapabilities()
      if (!live.current || run.current !== mine) return
      let data
      let failure
      if (fresh.ok) {
        data = fresh.data
        app.store.setCapabilities?.(data)
      } else {
        // 现抓失败不动原来的缓存：再读一次当前生效的数据接着列。
        failure = fresh.message
        const current = await app.ops.capabilities()
        if (!live.current || run.current !== mine) return
        data = current.ok ? current.data : undefined
      }
      let next
      try {
        const { list, unreadable } = await targets(data)
        next = { phase: 'ready', data, failure, plan: planCapabilityUpdate(list, data), unreadable }
      } catch (error) {
        next = { phase: 'ready', data, failure, plan: planCapabilityUpdate([], data), unreadable: [], planFailed: error instanceof Error ? error.message : String(error) }
      }
      if (!live.current || run.current !== mine) return
      setState(next)
    }
    const apply = async () => {
      if (state?.phase !== 'ready' || state.plan.changes === 0) return
      setState({ ...state, phase: 'applying' })
      const result = await onApply(state.plan)
      close()
      onDone?.(result)
    }
    const entry = h('span', { className: 'dms-cap-entry' },
      h(ui.Button, { variant: 'outline', size: 'sm', disabled, onClick: () => { void open() } }, app.t('capUpdate'),
        changes > 0 ? h('span', { className: 'dms-cap-count' }, app.t('capChangeCount', { count: changes })) : null),
      h('span', { className: 'dms-cap-date' }, app.t('capDataDate', { date: shownDate(app, generatedOf(capabilities)) }),
        capabilities?.incompleteRefresh === true ? ` · ${app.t('capIncompleteRefresh')}` : null))
    if (state === undefined) return entry
    const plan = state.plan
    const body = state.phase === 'loading'
      ? h('div', { className: 'dms-cbody', 'aria-busy': 'true' }, h('p', { className: 'dms-note', role: 'status' }, app.t('capFetching')))
      : state.planFailed !== undefined
        ? h('div', { className: 'dms-cbody' }, h('p', { className: 'dms-note dms-err', role: 'alert' }, app.t('capPlanFailed', { message: state.planFailed })))
        : h('div', { className: 'dms-cbody' },
          state.failure === undefined ? null : h('p', { className: 'dms-note dms-err', role: 'alert' }, app.t('capFetchFailed', { reason: capabilityFailureText(app, state.failure), date: shownDate(app, generatedOf(state.data)) })),
          h('p', { className: 'dms-note' }, capabilitySourceText(app, state.data, state.failure)),
          // 改动清单可能很长，会移除的修改写在清单上面。
          plan.groups.filter(group => group.changes.length > 0 && group.target.staleOverrides?.length > 0).map(({ target }) => h('p', { key: target.provider, className: 'dms-note dms-warn' },
            spaced(app.t('capOverridesStale', { provider: target.title, models: target.staleOverrides.join(punctuation(app).list) })))),
          plan.changes === 0 && plan.unknown.length === 0 && state.unreadable.length === 0
            ? h('div', { className: 'dms-cempty' },
              h('p', { className: 'dms-cempty-title' }, app.t('capNoChanges')),
              h('p', { className: 'dms-note' }, app.t('capNoChangesHint')))
            : h('div', { className: 'dms-clist' },
              plan.groups.filter(group => group.changes.length > 0).map(group => h(ChangeGroup, { key: group.target.provider, app, group })),
              plan.unknown.length === 0 ? null : h(UnknownGroup, { app, items: plan.unknown, targetOf: new Map(plan.groups.map(group => [group.target.provider, group.target])) }),
              state.unreadable.map((item, index) => h('p', { key: `${item.name}-${index}`, className: 'dms-note dms-warn', role: 'status' }, spaced(app.t('capUnreadable', { provider: item.name }))))))
    const footer = state.phase === 'loading'
      ? h(ui.Button, { variant: 'outline', onClick: close }, app.t('cancel'))
      : state.phase === 'applying'
        ? h(Fragment, null,
          h(ui.Button, { variant: 'outline', disabled: true }, app.t('cancel')),
          h(ui.Button, { variant: 'primary', disabled: true }, app.t('capApply', { count: plan.changes })))
        : state.planFailed !== undefined || plan.changes === 0
          ? h(ui.Button, { variant: 'primary', onClick: close }, app.t('close'))
          : h(Fragment, null,
            h(ui.Button, { variant: 'outline', onClick: close }, app.t('cancel')),
            h(ui.Button, { variant: 'primary', onClick: () => { void apply() } }, app.t('capApply', { count: plan.changes })))
    return h(Fragment, null, entry, h(ui.Modal, {
      open: true, onClose: () => { if (state.phase !== 'applying') close() },
      closeLabel: app.t('close'), title: app.t('capUpdate'), description: app.t('capDescription'), className: 'dms-cdlg', footer,
    }, body))
  }

  /**
   * 模型页这一边要检查的提供商：已添加、设置可写、不是 DeepSeek 账号；目录外的模型（伴随条目）按它自己的条目算。
   * @param {object} snapshot 页面快照。
   * @returns {object[]} 行。
   */
  function capableRows(snapshot) {
    return snapshot.rows.filter(row => row.configured === true && !row.disabled && row.entry.provider !== 'deepseek-account' && snapshot.namespaces.get(row.entry.settingsNs) !== undefined)
  }

  /** schema 给的全部推理档位；读不到时当作没有（Gemini API 这时什么档位都不写）。 */
  function schemaLevelsOf(schema, namespace) {
    try { return reasoningLevelsOf(schema, namespace) } catch { return [] }
  }

  /**
   * 模型页要检查的每一家：模型行、API 地址、写入要用的命名空间、路径和 revision。
   * 还在用安装包自带模型目录的提供商，模型行向 DSH 本机读一次目录（不发请求）；读不到的那一家写进 unreadable，不检查。
   * @param {object} app 插件的共享对象。
   * @param {object} snapshot 页面快照。
   * @param {object} [data] 这次用的能力数据。
   * @returns {Promise<{ list: object[], unreadable: { name: string, reason: string }[] }>} 要检查的提供商和没检查到的。
   */
  async function listCapabilityTargets(app, snapshot, data) {
    const schema = app.schema
    const list = []
    const unreadable = []
    for (const row of capableRows(snapshot)) {
      const namespace = snapshot.namespaces.get(row.entry.settingsNs)
      const path = row.entry.settingsPath
      const family = namespace.ns === 'llm-deepseek' ? 'deepseek' : 'pi-ai'
      const declared = row.entry.declared === true
      const companion = row.companionOf !== undefined
      const userValue = schema.getPath(namespace.user, path)
      const user = capIsRecord(userValue) ? userValue : undefined
      const fallback = schema.getPath(namespace.value, path) ?? {}
      const inherited = schema.getPath(namespace.base, path) ?? {}
      const endpoint = (user?.baseURL ?? fallback.baseURL ?? row.entry.defaultBaseURL ?? '').trim()
      const meta = metaOf(app, row)
      const target = {
        // title 用在提示中：同一提供商的几条线路名称相同，靠线路标签区分。
        provider: row.entry.provider, name: meta.name, title: [meta.name, meta.tag].filter(Boolean).join(' · '), meta, endpoint, family,
        ns: namespace.ns, path, revision: namespace.revision, user, inherited, declared,
        tags: companion ? [] : [meta.tag, declared ? app.t('customTag') : undefined].filter(Boolean),
      }
      const own = user !== undefined && hasFixedModels(user) ? modelDrafts(user.models) : undefined
      if (own !== undefined) target.rows = own
      else if (family === 'deepseek' || declared || hasFixedModels(inherited)) target.rows = modelDrafts(fallback.models)
      else {
        const answer = await app.ops.discoverModels(namespace.ns, { provider: row.entry.provider })
        if (answer.kind !== 'found') { unreadable.push({ name: meta.name, reason: answer.message }); continue }
        target.catalogRows = catalogRowsWithOverrides(answer.models.map(candidate => adoptCandidate(candidate, family, endpoint)), inherited.modelOverrides)
        target.fixed = false
        target.rows = catalogRowsWithOverrides(target.catalogRows, user?.modelOverrides)
        target.staleOverrides = staleOverrideIds(user?.modelOverrides, answer.models)
      }
      if (target.catalogRows === undefined && family === 'pi-ai' && !declared) {
        target.catalogRows = target.rows
        target.fixed = true
      }
      // 推理档位按协议收窄：自定义的提供商看它选的协议，目录外的模型看它所在条目的协议。
      if (companion) {
        const levels = schemaLevelsOf(schema, namespace)
        target.levelsFor = () => protocolReasoningLevels(row.companionOf.api, levels)
      } else if (declared) {
        const levels = protocolReasoningLevels(user?.api ?? fallback.api, schemaLevelsOf(schema, namespace))
        target.levelsFor = () => levels
      }
      list.push(target)
    }
    return { list, unreadable }
  }

  /** 一家提供商没有写入的原因：固定的模型列表里有目录没有的型号时写明处理方法，其他的保留 DSH 的原文。 */
  function listWriteFailure(app, written) {
    if (written.kind === 'conflict') return app.t('capConflict')
    const missing = missingCatalogModel(written.message)
    return missing?.field === 'models' ? app.t('capModelOutsideCatalog', { model: missing.id }) : written.message
  }

  /**
   * 模型页：确认后直接写入，照这一页现有的保存路径（pathOps + writeSettings，带读到的 revision）。目录中已没有的型号的单独修改一并移除。
   * 每个命名空间一次写入。DSH 校验整份写入，被拒绝时改为逐家写入，一家的问题不影响其他提供商；连接中断、被别处改过时不再写其余的。写完重新读一次。
   * @param {object} app 插件的共享对象。
   * @param {object} plan planCapabilityUpdate 的结果。
   * @returns {Promise<{ models: number, changes: number, removed: { name: string, models: string[] }[], failures: { name: string, message: string }[] }>}
   *   写进去的模型数和处数、移除了哪些型号的单独修改、没写进去的。
   */
  async function applyListCapabilityPlan(app, plan) {
    const byNamespace = new Map()
    const removed = []
    const failures = []
    for (const group of plan.groups) {
      if (group.changes.length === 0) continue
      const target = group.target
      const next = applyCapabilityChanges(target.rows, group.changes)
      const profile = withoutOverrides(target.family === 'pi-ai' && target.declared !== true && Array.isArray(target.catalogRows)
        ? modelProfileForRows(target.user ?? {}, next, target.catalogRows, target.fixed === true, target.rows)
        : { ...(target.user ?? {}), models: next }, target.staleOverrides ?? [])
      const problem = modelProfileProblem(profile, target.inherited)
      if (problem !== undefined) {
        failures.push({ name: target.title, message: app.t(problem) })
        continue
      }
      const bucket = byNamespace.get(target.ns) ?? { revision: target.revision, entries: [] }
      const ops = target.family === 'pi-ai' && target.declared !== true
        ? modelProfileOps(target.path, target.user, profile, pathOps) : pathOps(target.path, target.user, profile)
      bucket.entries.push({ group, ops })
      byNamespace.set(target.ns, bucket)
    }
    let models = 0
    let changes = 0
    for (const [ns, { revision, entries }] of byNamespace) {
      let current = revision
      const write = batch => app.ops.writeSettings(ns, batch.flatMap(entry => entry.ops), current)
      const done = (batch, written) => {
        current = written.view.revision
        for (const { group } of batch) {
          changes += group.changes.length
          models += new Set(group.changes.map(change => change.model)).size
          if (group.target.staleOverrides?.length > 0) removed.push({ name: group.target.title, models: group.target.staleOverrides })
        }
      }
      const failed = (batch, written) => failures.push({ name: batch.map(entry => entry.group.target.title).join(punctuation(app).list), message: listWriteFailure(app, written) })
      const written = await write(entries)
      if (written.kind === 'written') done(entries, written)
      else if (!written.rejected || entries.length === 1) failed(entries, written)
      else for (const [index, entry] of entries.entries()) {
        const each = await write([entry])
        if (each.kind === 'written') done([entry], each)
        else if (each.rejected) failed([entry], each)
        else {
          failed(entries.slice(index), each)
          break
        }
      }
    }
    if (byNamespace.size > 0) await app.store.load()
    return { models, changes, removed, failures }
  }

  /**
   * 模型页的结果提示，依次写：更新了多少、移除了哪些型号的单独修改、哪一家没有写入和原因。
   * @param {object} app 插件的共享对象。
   * @param {Awaited<ReturnType<typeof applyListCapabilityPlan>>} result 写入的结果。
   * @returns {{ ok: boolean, text: string }} 提示的文字和颜色。
   */
  function listCapabilityNotice(app, result) {
    const { list, clause, sentence } = punctuation(app)
    const text = [
      ...result.changes > 0 ? [app.t('capDone', { models: result.models, changes: result.changes })] : [],
      ...result.removed.map(item => app.t('capOverridesRemoved', { provider: item.name, models: item.models.join(list) })),
      ...result.failures.length > 0 ? [result.failures.map(({ name, message }) => app.t('capNotWritten', { failed: name, message })).join(clause)] : [],
    ].join(sentence)
    return { ok: result.failures.length === 0, text: spaced(text) }
  }

  // ---- src/client/model-settings/api-key-input.js ----
  /**
   * API 密钥框，照 DSH 0.2.2-rc.2 官方 ApiKeyInput（MIT，见 NOTICE）的行为：
   * 已保存的密钥只显示 DSH 给的打码预览，不能复制、剪切，看不到原文；输入就是替换，输入时可以点眼睛看刚输入的值；
   * 清除暂存到页面的「保存」时执行。官方只能在框里按 Backspace 或 Delete 清除，这里另放一个一直看得见的「清除」，按键也照样支持。
   * 点「清除」或按 Backspace、Delete 之后输入框照样能输入，焦点就在输入框里，可以直接粘贴新密钥（照官方：清除后直接进编辑态）；
   * 只有清除已经执行过（draft.committed）才禁用。清除后输入又删空，回到「保存后清除」，只有「撤销」回到已保存。
   *
   * draft 的三种值：undefined 没动；字符串是新输入的；`{ remove: true }` 是要清除。
   */

  /**
   * @param {object} props
   * @param {object} props.app 插件的共享对象。
   * @param {string} props.id 输入框 id。
   * @param {{ state: 'saved' | 'env' | 'unset' | 'unknown', masked?: string, canClear: boolean, envHint?: string, ref?: string }} props.view keyViewOf 的结果。
   * @param {undefined | string | { remove: true, committed?: true }} props.draft 草稿。
   * @param {(next: undefined | string | { remove: true }) => void} props.onDraft 改草稿。
   * @param {boolean} props.disabled 禁用。
   * @param {string | undefined} props.hint 框下面的一行说明。
   * @param {'hint' | 'warn' | 'err'} [props.hintTone] 说明的颜色。
   * @param {boolean} [props.invalid] 格式不对时标红。
   * @param {boolean} [props.bare] 不出「API 密钥」标签那一行，输入框用它当无障碍名称；放在上面已经有标签的选项下面时用。
   */
  function ApiKeyInput({ app, id, view, draft, onDraft, disabled, hint, hintTone = 'hint', invalid = false, bare = false }) {
    const [revealed, setRevealed] = useState(false)
    const inputRef = useRef(null)
    // 这一轮是从「清除」进来的：输入又删空时回到「保存后清除」，不回到已保存。父组件把草稿收回去（撤销、保存成功、重新加载）就作废。
    const clearing = useRef(false)
    useEffect(() => { if (draft === undefined) clearing.current = false }, [draft])
    const typed = typeof draft === 'string' ? draft : ''
    const removing = typeof draft === 'object' && draft !== null
    const committed = removing && draft.committed === true
    const saved = view.state === 'saved' && draft === undefined
    const canReveal = !saved && !removing && typed.length > 0 && !disabled
    const badge = view.state === 'unknown' ? app.t('statusUnknown') : view.state === 'saved' ? app.t('keyConfigured') : view.state === 'env' ? app.t('keyFromEnv') : app.t('keyUnset')
    const placeholder = removing ? app.t('keyRemovedPlaceholder')
      : saved || view.state === 'unknown' ? view.masked ?? ''
        : view.state === 'env' ? app.t('keyPlaceholderEnv', { name: view.ref }) : app.t('keyPlaceholder')
    const clear = () => {
      setRevealed(false)
      clearing.current = true
      onDraft({ remove: true })
      // 焦点交给输入框：「清除」按钮点完就不在了，官方也是让输入框接住焦点，粘贴不用先点一下。
      inputRef.current?.focus()
    }
    return h('div', { className: 'dms-field' },
      bare ? null : h('div', { className: 'dms-label dms-keyhead' }, h('label', { htmlFor: id }, app.t('keyField')),
        h(ui.Tag, { tone: view.state === 'unset' ? 'quiet' : 'neutral' }, badge)),
      h('div', { className: `dms-keybox${saved ? ' dms-keysaved' : ''}${invalid ? ' dms-keybad' : ''}${committed ? ' dms-keyoff' : ''}` },
        h('input', {
          ref: inputRef, id, className: 'dms-keyinput', type: canReveal && revealed ? 'text' : 'password', autoComplete: 'new-password', spellCheck: false,
          value: typed, placeholder, disabled: disabled || committed, 'aria-invalid': invalid ? 'true' : undefined, ...bare ? { 'aria-label': app.t('keyField') } : {},
          onCopy: (event) => { if (saved) event.preventDefault() },
          onCut: (event) => { if (saved) event.preventDefault() },
          onKeyDown: (event) => {
            if (saved && view.canClear && (event.key === 'Backspace' || event.key === 'Delete')) {
              event.preventDefault()
              clear()
            }
          },
          onChange: (event) => {
            setRevealed(false)
            const next = event.target.value
            // 删空：清除流程里回到「保存后清除」，没清除过才回到没动过。
            onDraft(next === '' ? (clearing.current ? { remove: true } : undefined) : next)
          },
        }),
        canReveal ? h('button', {
          type: 'button', className: 'dms-iconbtn dms-keyeye', 'aria-label': app.t(revealed ? 'keyHide' : 'keyReveal'), 'aria-pressed': revealed ? 'true' : 'false',
          onClick: () => setRevealed(!revealed),
        }, h(revealed ? ui.IconEyeOffOutlineRegular : ui.IconEyeOutlineRegular, { size: 16 })) : null,
        saved && view.canClear && !disabled ? h('button', { type: 'button', className: 'dms-link dms-keyact', onClick: clear }, app.t('keyClear')) : null,
        removing && draft.committed !== true && !disabled ? h('button', { type: 'button', className: 'dms-link dms-keyact', onClick: () => onDraft(undefined) }, app.t('keyUndo')) : null),
      hint === undefined ? null : h('p', { className: hintTone === 'hint' ? 'dms-hint' : `dms-note dms-${hintTone}`, ...hintTone === 'err' ? { role: 'alert' } : {} }, hint))
  }

  /**
   * 密钥框下面那一行：改了什么、保存后会怎样；没改时说明还能用环境变量。
   * @param {object} app 插件的共享对象。
   * @param {object} view keyViewOf 的结果。
   * @param {undefined | string | { remove: true, committed?: true }} draft 草稿。
   * @param {string | undefined} envFallback 清除后接上的环境变量名。
   * @returns {{ text: string, tone: 'hint' | 'warn' } | undefined} 说明。
   */
  function keyHintOf(app, view, draft, envFallback) {
    if (typeof draft === 'object' && draft !== null) {
      if (draft.committed === true) return { text: app.t('keyRemovePending'), tone: 'warn' }
      return { text: envFallback === undefined ? app.t('keyRemovePending') : app.t('keyRemovePendingEnv', { name: envFallback }), tone: 'warn' }
    }
    if (typeof draft === 'string' && draft.length > 0) return view.state === 'saved' ? { text: app.t('keyReplacePending'), tone: 'hint' } : undefined
    if (view.state === 'unset' && view.envHint !== undefined) return { text: app.t('keyHintEnvAlt', { name: view.envHint }), tone: 'hint' }
    return undefined
  }

  // ---- src/client/model-settings/retry-policy.js ----
  /** 重试策略的编辑区，结构、选项和文案照 DSH 0.2.2-rc.2 官方 RetryPolicyEditor.tsx（MIT，见 NOTICE）。字段从 schema 读；没填的字段灰字显示默认值。 */

  /** 字段名到文案键。 */
  const RETRY_LABELS = {
    normal: 'retryModeNormal', always: 'retryModeAlways', maxRetries: 'retryMaxRetries', retryableCodes: 'retryCodes',
    backoff: 'retryBackoff', initialDelayMs: 'retryInitialDelay', maxDelayMs: 'retryMaxDelay', jitterRatio: 'retryJitter',
  }

  /** 内置错误码到文案键；不认识的错误码照原样显示。 */
  const RETRY_CODE_LABELS = {
    EMPTY_RESPONSE: 'retryCodeEmptyResponse', RATE_LIMIT: 'retryCodeRateLimit', SERVER: 'retryCodeServer', TIMEOUT: 'retryCodeTimeout',
    TRANSPORT: 'retryCodeTransport', STREAM_CLOSED: 'retryCodeStreamClosed', MALFORMED_RESPONSE: 'retryCodeMalformedResponse',
    INVALID_TOOL_ARGUMENTS: 'retryCodeInvalidToolArguments', QUOTA: 'retryCodeQuota',
  }

  const textOfValue = value => (typeof value === 'number' || typeof value === 'string' ? String(value) : '')

  /**
   * @param {object} props
   * @param {object} props.app 插件的共享对象。
   * @param {string} props.idBase 输入框 id 前缀。
   * @param {unknown} props.policy 草稿里的 `retryPolicy`。
   * @param {ReturnType<typeof retryPolicyDefaults>} props.defaults 默认值。
   * @param {{ message: string, path?: string[] } | undefined} props.failure 校验结果。
   * @param {boolean} props.disabled 禁用。
   * @param {(next: Record<string, unknown> | undefined) => void} props.onChange 改策略；undefined 表示用默认。
   */
  function RetryPolicyEditor({ app, idBase, policy, defaults, failure, disabled, onChange }) {
    const current = typeof policy === 'object' && policy !== null && !Array.isArray(policy) ? policy : {}
    const branch = defaults.branch(current.mode)
    const mode = branch === undefined ? undefined : String(current.mode)
    // 输入时保留原文，`0.` 这种写到一半的值也看得见。
    const [texts, setTexts] = useState({})
    const [added, setAdded] = useState({})
    const [openFolds, setOpenFolds] = useState(() => new Set(Object.keys(current).filter(key => typeof current[key] === 'object' && current[key] !== null && !Array.isArray(current[key]))))
    const label = key => (RETRY_LABELS[key] === undefined ? key : app.t(RETRY_LABELS[key]))
    const invalidAt = path => failure?.path?.join('.') === path.join('.')
    const read = path => path.reduce((at, key) => (typeof at === 'object' && at !== null ? at[key] : undefined), current)

    const numberField = (root, path, node) => {
      const id = `${idBase}-${path.join('-')}`
      const key = path.join('.')
      return h('div', { key, className: 'dms-field' },
        h('label', { className: 'dms-label', htmlFor: id }, label(path.at(-1))),
        h('input', {
          id, className: 'dms-input', type: 'text', inputMode: node.meta?.step === 1 ? 'numeric' : 'decimal', disabled,
          value: texts[key]?.value === read(path) ? texts[key]?.raw ?? '' : textOfValue(read(path)), placeholder: textOfValue(defaults.value(root, path)), 'aria-invalid': invalidAt(path) ? 'true' : undefined,
          onChange: (event) => {
            const raw = event.target.value
            const trimmed = raw.trim()
            const value = trimmed === '' ? undefined : DECIMAL.test(trimmed) ? Number(trimmed) : trimmed
            setTexts(previous => ({ ...previous, [key]: { raw: trimmed === '' ? '' : raw, value } }))
            onChange(withRetryField(current, path, value))
          },
        }))
    }

    const codesField = (root, path, node) => {
      const key = path.join('.')
      const strings = value => (Array.isArray(value) ? value.filter(code => typeof code === 'string') : [])
      const inherited = strings(defaults.value(root, path))
      const stored = read(path)
      const selected = Array.isArray(stored) ? strings(stored) : inherited
      // 这次加的自定义错误码取消勾选后仍留在列表里。
      const choices = [...new Set([...retryCodeChoices(node), ...inherited, ...selected, ...added[key] ?? []])]
      const select = (next) => {
        // 勾选的正好是继承的那几个时，保持继承，不写配置。
        const inherits = next.length === inherited.length && next.every(code => inherited.includes(code))
        onChange(withRetryField(current, path, inherits ? undefined : [...next]))
      }
      const draftCode = (texts[key] ?? '').trim()
      const add = () => {
        if (draftCode.length === 0) return
        setAdded(previous => ({ ...previous, [key]: [...new Set([...previous[key] ?? [], draftCode])] }))
        setTexts(previous => ({ ...previous, [key]: '' }))
        if (!selected.includes(draftCode)) select([...selected, draftCode])
      }
      return h('div', { key, className: 'dms-field', role: 'group', 'aria-label': label(path.at(-1)) },
        h('div', { className: 'dms-label' }, label(path.at(-1))),
        h('div', { className: 'dms-codes' }, choices.map(code => h(ui.Checkbox, {
          key: code, label: RETRY_CODE_LABELS[code] === undefined ? code : app.t(RETRY_CODE_LABELS[code]), checked: selected.includes(code),
          // 最后一个勾选的不能取消：DSH 要求至少一个错误码。
          disabled: disabled || (selected.length === 1 && selected.includes(code)),
          onChange: checked => select(choices.filter(value => (value === code ? checked : selected.includes(value)))),
        }))),
        h('div', { className: 'dms-row' },
          h('div', { style: { flex: '1 1 200px', minWidth: 0 } }, h(TextInput, {
            id: `${idBase}-code`, value: texts[key] ?? '', placeholder: app.t('retryCodeCustom'), label: app.t('retryCodeCustom'), disabled, mono: true,
            onChange: value => setTexts(previous => ({ ...previous, [key]: value })),
            onKeyDown: (event) => {
              // 输入法确认用的回车不算；回车只加错误码，不提交页面。
              if (event.key !== 'Enter' || event.nativeEvent?.isComposing) return
              event.preventDefault()
              add()
            },
          })),
          h(ui.Button, { variant: 'outline', size: 'sm', disabled: disabled || draftCode.length === 0, onClick: add }, app.t('retryCodeAdd'))))
    }

    const fields = (root, owner, base) => retryFieldsOf(owner).map(([key, node]) => {
      const path = [...base, key]
      if (node.type === 'number') return numberField(root, path, node)
      if (node.type === 'array') return codesField(root, path, node)
      if (node.type === 'object') {
        const open = openFolds.has(key)
        return h('div', { key, className: 'dms-field' },
          h('button', {
            type: 'button', className: 'dms-disc dms-disc-sub', 'aria-expanded': open ? 'true' : 'false',
            onClick: () => setOpenFolds((previous) => { const next = new Set(previous); if (!next.delete(key)) next.add(key); return next }),
          }, h(open ? ui.IconChevronDownOutlineRegular : ui.IconChevronRightOutlineRegular, { size: 14, className: 'dms-disc-ico' }), label(key)),
          open ? h('div', { className: 'dms-grid3' }, fields(root, node, path)) : null)
      }
      return null
    })

    const selectId = `${idBase}-mode`
    return h('div', { className: 'dms-field' },
      h('label', { className: 'dms-label', htmlFor: selectId }, app.t('retryPolicy')),
      h('select', {
        id: selectId, className: 'dms-select dms-select-wide', value: mode ?? '', disabled,
        onChange: (event) => {
          const next = defaults.branch(event.target.value)
          setTexts({})
          if (next === undefined) { onChange(undefined); return }
          // 换模式时只留新模式声明的字段。
          const declared = new Set(retryFieldsOf(next).map(([key]) => key))
          onChange({ ...Object.fromEntries(Object.entries(current).filter(([key]) => declared.has(key))), mode: event.target.value })
        },
      },
      h('option', { value: '' }, app.t('retryModeDefault', { mode: label(defaults.mode) })),
      defaults.modes.map(value => h('option', { key: value, value }, label(value)))),
      mode === 'always' ? h('p', { className: 'dms-hint' }, app.t('retryAlwaysHint')) : null,
      branch === undefined ? null : h('div', { className: 'dms-sub' }, fields(branch, branch, [])),
      failure === undefined ? null : h('p', { className: 'dms-note dms-err', role: 'alert' }, failure.message))
  }

  // ---- src/client/model-settings/auxiliary.js ----
  /**
   * 「默认辅助模型」：DSH 0.4.0 起的设置，决定生成会话标题、自动审查等任务使用哪个模型。0.3 没有这项设置，整行不显示。
   * 这一页盖住了官方模型页，官方的辅助模型卡片随之看不到，所以在这里提供同一项设置。
   * 取值和写入照官方（dsh-client-ui-settings-models 的 AuxiliaryModels.tsx）：更换模型时清除推理等级，只改推理等级时不写模型。
   */

  const AUXILIARY_NS = 'auxiliary-model'
  const AUTOMATIC = 'automatic'

  const auxiliaryKey = route => JSON.stringify([route.provider, route.model])

  /**
   * 从页面数据里取出辅助模型的当前值和可选项。
   * @param {object} schema 设置 schema 操作。
   * @param {object} snapshot 页面快照。
   * @param {(groups: readonly object[]) => readonly object[]} [pickerGroups] 按 DSH 模型选择器的顺序和名称整理提供商。
   * @returns {{ namespace: object, key: string, effort: string | undefined, groups: readonly object[], routes: Map<string, object>, efforts: readonly { id: string, name: string }[], saved: object | undefined } | undefined}
   *   当前 DSH 没有这项设置，或者模型目录还没读到时为 undefined。
   */
  function auxiliaryModelOf(schema, snapshot, pickerGroups = groups => groups) {
    const namespace = snapshot.namespaces.get(AUXILIARY_NS)
    const catalog = snapshot.catalog
    if (namespace === undefined || catalog?.auxiliarySlots === undefined) return undefined
    const provider = schema.getPath(namespace.value, ['model', 'provider'])
    const model = schema.getPath(namespace.value, ['model', 'model'])
    const saved = typeof provider === 'string' && typeof model === 'string' ? { provider, model } : undefined
    const effort = schema.getPath(namespace.value, ['reasoningEffort'])
    const groups = pickerGroups(catalog.groups)
    const routes = new Map(groups.flatMap(group => group.models.map(item => {
      const route = { provider: group.id, model: item.id }
      return [auxiliaryKey(route), { route, item, group }]
    })))
    // 「自动」按宿主给出的结果预览推理等级；宿主没有结论时不猜。
    const automatic = catalog.auxiliaryAutomatic === 'primary' ? catalog.default : catalog.auxiliaryAutomatic
    const target = saved ?? automatic ?? undefined
    return {
      namespace, saved, groups, routes,
      key: saved === undefined ? AUTOMATIC : auxiliaryKey(saved),
      effort: typeof effort === 'string' ? effort : undefined,
      efforts: (target && routes.get(auxiliaryKey(target))?.item.reasoning?.efforts) ?? [],
    }
  }

  /** 一个下拉；不能更改时只显示当前值，不画箭头。 */
  function AuxiliaryPicker({ label, value, valueLabel, items, disabled, busy, className, onSelect }) {
    const [open, setOpen] = useState(false)
    const id = React.useId()
    if (disabled) return h('span', { className: 'dms-aux-value' }, valueLabel)
    return h(ui.Menu, {
      className, open: open && !busy, onClose: () => setOpen(false), items, selectedId: value,
      portal: true, autoFocus: true, align: 'end', minWidthFromAnchor: true,
      onSelect: (next) => {
        setOpen(false)
        if (next !== value) onSelect(next)
      },
      anchor: h('button', {
        type: 'button', className: 'dms-aux-trigger', 'aria-label': label, 'aria-describedby': id,
        'aria-haspopup': 'menu', 'aria-expanded': open && !busy, 'aria-busy': busy, disabled: busy,
        onClick: () => setOpen(current => !current),
      }, h('span', { id }, valueLabel), h(ui.IconChevronDownOutlineRegular, { size: 14 })),
    })
  }

  /** 模型页两栏下面的「默认辅助模型」。选中后立即写入。 */
  function AuxiliaryModel({ app, snapshot }) {
    const [pending, setPending] = useState(undefined)
    const [failure, setFailure] = useState(undefined)
    const liveRef = useRef(true)
    useEffect(() => {
      liveRef.current = true
      return () => { liveRef.current = false }
    }, [])
    const current = auxiliaryModelOf(app.schema, snapshot, app.pickerGroups)
    if (current === undefined) return null
    const { namespace, groups, routes } = current
    const busy = pending !== undefined
    // 写入期间先显示刚选的值；写完重读，显示的总是已保存的值。
    const key = pending?.key ?? current.key
    const effort = busy ? pending.effort : current.effort
    const efforts = pending?.key !== undefined && pending.key !== current.key ? [] : current.efforts
    const labelOf = ({ item, group }) => `${item.name} · ${group.name}`
    const unavailable = value => `${app.t('auxiliaryUnavailable')} · ${value}`
    const modelLabel = key === AUTOMATIC ? app.t('auxiliaryAutomatic')
      : routes.has(key) ? labelOf(routes.get(key)) : unavailable(JSON.parse(key).join('/'))
    const effortLabel = effort === undefined ? app.t('auxiliaryDefault')
      : efforts.find(item => item.id === effort)?.name ?? unavailable(effort)
    const write = async (next, ops) => {
      setPending(next)
      setFailure(undefined)
      const written = await app.ops.writeSettings(AUXILIARY_NS, ops, namespace.revision)
      await app.store.load()
      if (!liveRef.current) return
      setPending(undefined)
      if (written.kind !== 'written') setFailure(written.kind === 'conflict' ? app.t('auxiliaryConflict') : app.t('saveFailed', { message: written.message }))
    }
    const clearEffort = { op: 'unset', path: ['reasoningEffort'] }
    const chooseModel = next => void write({ key: next }, [
      { op: 'set', path: ['model'], value: next === AUTOMATIC ? AUTOMATIC : routes.get(next).route }, clearEffort,
    ])
    const chooseEffort = next => void write({ key, effort: next === '' ? undefined : next }, [
      next === '' ? clearEffort : { op: 'set', path: ['reasoningEffort'], value: next },
    ])
    const models = [
      { id: AUTOMATIC, label: h(Fragment, null, app.t('auxiliaryAutomatic'), h('small', { className: 'dms-aux-menuhint' }, app.t('auxiliaryAutomaticHint'))) },
      // 已保存的模型不在目录里：列出来说明现状，但不能再选。
      ...key !== AUTOMATIC && !routes.has(key) ? [{ id: key, disabled: true, label: modelLabel }] : [],
      ...groups.flatMap(group => [
        { type: 'label', id: `provider:${group.id}`, text: group.name },
        ...group.models.map(item => ({ id: auxiliaryKey({ provider: group.id, model: item.id }), label: item.name })),
      ]),
    ]
    const levels = [
      { id: '', label: app.t('auxiliaryDefault') },
      ...effort !== undefined && !efforts.some(item => item.id === effort) ? [{ id: effort, disabled: true, label: effortLabel }] : [],
      ...efforts.map(item => ({ id: item.id, label: item.name })),
    ]
    const label = app.t('auxiliaryDefaultModel')
    const disabled = !snapshot.writable
    return h('div', { className: 'dms-aux', role: 'group', 'aria-label': label },
      h('span', { className: 'dms-aux-name' }, label),
      h('div', { className: 'dms-aux-picks' },
        h(AuxiliaryPicker, { label, value: key, valueLabel: modelLabel, items: models, disabled, busy, className: 'dms-aux-model', onSelect: chooseModel }),
        // 所选模型没有推理等级、也没有保存过时不显示这一个。
        efforts.length === 0 && effort === undefined ? null
          : h(AuxiliaryPicker, { label: `${label} · ${app.t('modelReasoning')}`, value: effort ?? '', valueLabel: effortLabel, items: levels, disabled, busy, className: 'dms-aux-effort', onSelect: chooseEffort })),
      h('p', { className: 'dms-hint' }, app.t('auxiliaryHint')),
      failure === undefined ? null : h('p', { className: 'dms-note dms-err', role: 'alert' }, failure))
  }

  // ---- src/client/model-settings/list.js ----
  /**
   * 模型页：打开「设置 → 模型」就是这一页，左边分类、右边提供商。已添加的点开进详情，没添加的点开进填写页，都只点一次。
   * 标题、搜索框和分类栏不动，只有右边的列表滚动（高度由 section.js 的 dms-fill 和 style.js 给）。
   */

  /** DSH 自带的两条 DeepSeek 线路，不在 pi-ai 命名空间里。 */
  const BUILT_IN_ROUTES = ['deepseek-account', 'deepseek-official']

  /**
   * 交给 pickerEntries 的行：pi-ai 命名空间里的和两条 DeepSeek 内置线路，不含伴随条目（它们在原提供商的详情页里管理）。
   * DeepSeek 账号这一行只在已登录、账号列得出模型时才有，算已添加。
   * @param {object} snapshot 页面快照。
   * @returns {{ provider: string, configured: boolean, declared?: boolean, displayName?: string, defaultBaseURL?: string }[]} 行。
   */
  function catalogRows(snapshot) {
    return snapshot.rows.filter(row => row.companionOf === undefined && (row.entry.settingsNs === 'llm-pi-ai' || BUILT_IN_ROUTES.includes(row.entry.provider)))
      .map(row => ({
        provider: row.entry.provider,
        configured: row.configured || row.entry.provider === 'deepseek-account',
        ...row.entry.declared === true ? { declared: true } : {},
        ...row.entry.displayName === undefined ? {} : { displayName: row.entry.displayName },
        ...row.entry.defaultBaseURL === undefined ? {} : { defaultBaseURL: row.entry.defaultBaseURL },
      }))
  }

  /**
   * 「已添加」的行，照原来列表页：已配置的和已登录的 DeepSeek 账号，每条线路一行，顺序照目录拼接的顺序。
   * 只藏拼行时标出来的伴随条目（插件自己建的、原提供商已配置）；手写的同形条目、原提供商不在了的照常显示，能看、能删。
   * @param {object} snapshot 页面快照。
   * @returns {object[]} 拼好的行。
   */
  function addedRows(snapshot) {
    return snapshot.rows.filter(row => (row.configured || row.entry.provider === 'deepseek-account') && row.companionOf === undefined)
  }

  /**
   * 点开一条线路去哪：已添加的进详情，预设进预先填好的自定义模型 API，其余进填写页并选好这一条。
   * @param {object} variant pickerEntries 给的线路。
   * @returns {object} go 的参数。
   */
  function variantRoute(variant) {
    if (variant.added) return { page: 'detail', provider: variant.provider }
    if (variant.preset !== undefined) return { page: 'custom', preset: variant.preset.route }
    return { page: 'fill', family: variant.familyId, route: variant.route }
  }

  /**
   * 点整行打开哪一条：有已添加的进第一条已添加的，没有就进第一条的填写页。
   * @param {object} entry 条目。
   * @returns {object} 线路。
   */
  function mainVariant(entry) {
    return entry.variants.find(variant => variant.added) ?? entry.variants[0]
  }

  const NO_ACCOUNT = { available: false, view: undefined, failed: false }
  const noSubscribe = () => () => {}
  const noAccount = () => NO_ACCOUNT

  /**
   * DeepSeek 账号的登录状态（account.js）；没有账号功能时是 NO_ACCOUNT。
   * @param {object} app 插件的共享对象。
   * @returns {{ available: boolean, view?: object, failed: boolean }} 状态。
   */
  function useAccount(app) {
    return useSyncExternalStore(app.account?.subscribe ?? noSubscribe, app.account?.getSnapshot ?? noAccount)
  }

  /**
   * 登录进行到哪一步，照官方登录框（dsh-client-ui-settings-account 的 SignInDialog.tsx）分成几种显示。DSH 以后新加的阶段按没在登录处理。
   * @param {{ view?: object, failed: boolean }} account 登录状态。
   * @returns {'idle' | 'starting' | 'waiting' | 'committing' | 'failed' | 'expired'} 显示用的阶段。
   */
  function signInStage(account) {
    if (account.starting === true) return 'starting'
    if (account.failed) return 'failed'
    switch (account.view?.attempt?.phase) {
      case 'initializing': return 'starting'
      case 'waiting-browser':
      case 'exchanging': return 'waiting'
      case 'committing': return 'committing'
      case 'failed': return 'failed'
      case 'expired': return 'expired'
      default: return 'idle'
    }
  }

  const STAGE_TEXT = { idle: 'accountSignedOut', starting: 'accountStarting', waiting: 'accountWaiting', committing: 'accountWaiting', failed: 'accountFailed', expired: 'accountExpired' }

  /**
   * 一行：图标、名字和标签、下面一行、右边。onOpen 给了时整行是一个按钮（盖在下面的透明按钮），线路按钮和登录按钮叠在它上面；
   * 这时看得见的文字不再给读屏，整行按钮的 label 写全名字、标签、说明和状态。
   */
  function ProviderRowShell({ id, index, icon, name, tags, body, side, label, onOpen, disabled, card, active }) {
    return h('li', { className: card ? 'dms-pv dms-pv-card' : 'dms-pv', 'data-entry': id, 'data-index': index, 'data-active': active ? 'true' : undefined },
      onOpen === undefined ? null : h('button', { type: 'button', className: 'dms-pv-hit', 'aria-label': label, disabled, onClick: onOpen }),
      icon,
      h('span', { className: 'dms-main' },
        h('span', { className: 'dms-name', 'aria-hidden': onOpen === undefined ? undefined : 'true' }, name, (tags ?? []).map(tag => h('span', { key: tag, className: 'dms-tag' }, tag))),
        body),
      h('span', { className: 'dms-pv-side' }, side))
  }

  /** 状态：正常时只有绿点（文字在整行按钮的 label 里），有问题才写字。 */
  function RowState({ status }) {
    if (status.tone === 'ok') return h('span', { className: 'dms-dot', 'data-tone': 'ok', 'aria-hidden': 'true' })
    return h('span', { 'aria-hidden': 'true' }, h(State, { status }))
  }

  /**
   * 已添加的一条线路下面写的说明：域名、几个模型、默认模型（照原来的列表卡片）。
   * @param {object} app 插件的共享对象。
   * @param {object} snapshot 页面快照。
   * @param {object} row 拼好的行。
   * @returns {string} 说明，可能为空。
   */
  function addedMetaLine(app, snapshot, row) {
    const companions = snapshot.rows.filter(candidate => candidate.companionOf?.origin === row.entry.provider).map(candidate => candidate.entry.provider)
    const facts = catalogFactsOf(row.entry.provider, snapshot.catalog, companions)
    return [
      metaOf(app, row).domain,
      facts.count === undefined ? undefined : app.t('metaModels', { count: facts.count }),
      facts.defaultModel === undefined ? undefined : app.t('metaDefault', { model: facts.defaultModel }),
    ].filter(Boolean).join(' · ')
  }

  /** 「已添加」一行的数据与读屏标签。 */
  function addedRowData(app, snapshot, row) {
    const meta = metaOf(app, row)
    const status = statusOf(app, snapshot, row)
    const tags = [meta.tag, row.entry.declared === true ? app.t('customTag') : undefined].filter(Boolean)
    const line = addedMetaLine(app, snapshot, row)
    return { meta, status, tags, line, label: [meta.name, ...tags, line, status.text].filter(Boolean).join(' ') }
  }

  /** 「已添加」里的一行：一条线路，内容照原来的列表卡片。 */
  function AddedRow({ app, snapshot, row, go, index, active }) {
    const { meta, status, tags, line, label } = addedRowData(app, snapshot, row)
    return h(ProviderRowShell, {
      id: row.entry.provider, index, icon: h(Icon, { meta }), name: meta.name, tags, active,
      body: line.length === 0 ? null : h('span', { className: 'dms-meta', 'aria-hidden': 'true' }, line),
      side: h(Fragment, null, h(RowState, { status }), h(Chevron)),
      label,
      onOpen: () => go({ page: 'detail', provider: row.entry.provider }),
    })
  }

  /** 单线路条目在分类里的数据与读屏标签。 */
  function singleEntryData(app, snapshot, entry, single) {
    const row = single.added ? snapshot.rows.find(candidate => candidate.entry.provider === single.provider) : undefined
    const status = row === undefined ? undefined : statusOf(app, snapshot, row)
    const tags = [single.tag, entry.kind === 'custom' ? app.t('customTag') : undefined].filter(Boolean)
    const line = row === undefined ? single.domain ?? '' : addedMetaLine(app, snapshot, row)
    return { status, tags, line, label: [entry.name, ...tags, line, status?.text].filter(Boolean).join(' ') }
  }

  /** 多线路条目在分类里的按钮文案、问题状态与整行读屏标签。 */
  function multiEntryData(app, snapshot, entry) {
    const variants = entry.variants.map((variant) => {
      const row = variant.added ? snapshot.rows.find(candidate => candidate.entry.provider === variant.provider) : undefined
      const status = row === undefined ? undefined : statusOf(app, snapshot, row)
      const rawLabel = variant.label ?? variant.route
      const chipText = variant.added ? app.t(row?.disabled ? 'variantDisabled' : 'variantAdded', { label: rawLabel }) : rawLabel
      const chipLabel = [entry.name, chipText, row?.disabled ? undefined : status?.text].filter(Boolean).join(' ')
      return { variant, status, rawLabel, chipText, chipLabel }
    })
    const addedStatuses = variants.filter(item => item.status !== undefined)
    const problems = addedStatuses.filter(item => item.status.tone !== 'ok' && item.status.key !== 'statusDisabled').map(item => ({
      ...item.status,
      text: app.t('variantStatus', { label: item.rawLabel, status: item.status.text }),
    }))
    const label = [entry.name, ...addedStatuses.map(item => app.t('variantStatus', { label: item.rawLabel, status: item.status.text }))].join(' ')
    return { variants, problems, label }
  }

  /** 分类里的一家：一条线路时写说明和状态，几条线路时每条一个按钮。 */
  function EntryRow({ app, snapshot, entry, go, canAdd, index, active }) {
    const meta = { color: entry.family.color, initials: entry.family.initials }
    const single = entry.variants.length === 1 ? entry.variants[0] : undefined
    const main = mainVariant(entry)
    const open = () => go(variantRoute(main))
    if (single !== undefined) {
      const { status, tags, line, label } = singleEntryData(app, snapshot, entry, single)
      return h(ProviderRowShell, {
        id: entry.family.id, index, icon: h(Icon, { meta }), name: entry.name, tags, active,
        body: line.length === 0 ? null : h('span', { className: 'dms-meta', 'aria-hidden': 'true' }, line),
        side: h(Fragment, null, status === undefined ? null : h(RowState, { status }), h(Chevron)),
        label,
        onOpen: open, disabled: !single.added && !canAdd,
      })
    }
    const { variants, problems, label } = multiEntryData(app, snapshot, entry)
    return h(ProviderRowShell, {
      id: entry.family.id, index, icon: h(Icon, { meta }), name: entry.name, active,
      body: h(Fragment, null,
        h('span', { className: 'dms-chips' }, variants.map(({ variant, chipText, chipLabel }) => h('button', {
          key: variant.route, type: 'button', className: 'dms-chip', 'aria-label': chipLabel, disabled: !variant.added && !canAdd, onClick: () => go(variantRoute(variant)),
        }, chipText))),
        problems.length === 0 ? null : h('span', { className: 'dms-states', 'aria-hidden': 'true' }, problems.map(status => h(State, { key: status.text, status })))),
      side: h(Chevron),
      label,
      onOpen: open, disabled: !main.added && !canAdd,
    })
  }

  /** DeepSeek 账号：没登录时右边是「登录」，直接走官方的浏览器登录；登录后写「已登录」，点开是只读的账号页。 */
  function AccountRow({ app, entry, account, go, index, active }) {
    const [busy, setBusy] = useState(false)
    const [copied, setCopied] = useState(undefined)
    const liveRef = useRef(true)
    useEffect(() => {
      liveRef.current = true
      return () => { liveRef.current = false }
    }, [])
    const attempt = account.view?.attempt
    useEffect(() => { setCopied(undefined) }, [attempt?.id, attempt?.authorizeUrl])
    useEffect(() => {
      if (copied === undefined) return undefined
      const timer = setTimeout(() => setCopied(undefined), 2000)
      return () => { clearTimeout(timer) }
    }, [copied])
    const meta = { color: entry.family.color, initials: entry.family.initials }
    const opens = entry.variants[0].added
    if (opens || account.view?.status === 'credential-stored') {
      return h(ProviderRowShell, {
        id: entry.family.id, index, icon: h(Icon, { meta }), name: entry.name, active,
        body: h('span', { className: 'dms-meta', 'aria-hidden': opens ? 'true' : undefined }, app.t('statusSignedIn')),
        side: opens ? h(Chevron) : null,
        label: `${entry.name} ${app.t('statusSignedIn')}`,
        onOpen: opens ? () => go({ page: 'detail', provider: entry.family.id }) : undefined,
      })
    }
    const stage = signInStage(account)
    const actionBusy = busy || account.starting === true || account.cancelling === true
    const run = async (action) => {
      setBusy(true)
      try { await action() } finally { if (liveRef.current) setBusy(false) }
    }
    const signIn = () => { void run(() => app.account.signIn()) }
    const waiting = stage === 'waiting' || stage === 'committing'
    const btnText = app.t(stage === 'idle' ? 'accountSignIn' : stage === 'failed' || stage === 'expired' ? 'accountRetry' : 'cancel')
    const side = stage === 'idle' || stage === 'failed' || stage === 'expired'
      ? h(ui.Button, { variant: 'outline', size: 'sm', disabled: actionBusy, 'aria-label': `${entry.name} ${btnText}`, onClick: signIn }, btnText)
      : h(ui.Button, { variant: 'outline', size: 'sm', disabled: actionBusy || stage === 'committing' || attempt == null, 'aria-label': `${entry.name} ${btnText}`,
        onClick: () => { void run(() => app.account.cancel(attempt.id)) } }, btnText)
    return h(ProviderRowShell, {
      id: entry.family.id, index, icon: h(Icon, { meta }), name: entry.name, active, side,
      body: h('span', { className: 'dms-meta dms-meta-wrap' },
        h('span', { role: 'status', 'aria-live': 'polite' }, app.t(STAGE_TEXT[stage])),
        waiting && attempt?.authorizeUrl !== undefined
          ? h(Fragment, null, ' · ', h('button', { type: 'button', className: 'dms-link', onClick: () => { void app.account.copyLink(attempt.authorizeUrl).then((result) => { if (liveRef.current) setCopied(result) }) } },
            copied === undefined ? app.t('accountCopyLink') : app.t(copied === 'copied' ? 'accountCopied' : 'accountCopyFailed')))
          : null),
    })
  }

  /** 「自定义模型 API」：常用和全部的第一个。 */
  function CustomEntryRow({ app, go, canAdd, index, active }) {
    return h(ProviderRowShell, {
      id: 'custom', index, card: true, active,
      icon: h('span', { className: 'dms-ico', style: { '--dms-c': '#4b4d52' }, 'aria-hidden': 'true' }, h(ui.IconPlusOutlineRegular, { size: 16 })),
      name: app.t('customEntry'),
      body: h('span', { className: 'dms-meta', 'aria-hidden': 'true' }, app.t('customEntryHint')),
      side: h(Chevron),
      label: `${app.t('customEntry')} ${app.t('customEntryHint')}`,
      onOpen: () => go({ page: 'custom' }), disabled: !canAdd,
    })
  }

  /** 「已添加」：一个可用的提供商都没有时，照原来列表页的条件和原文写空状态。 */
  function EmptyAdded({ app, snapshot, go, onOther }) {
    const official = snapshot.rows.find(row => row.entry.provider === 'deepseek-official')
    return h('div', { className: 'dms-empty' },
      h('h3', { className: 'dms-empty-title' }, app.t('emptyTitle')),
      h('p', { className: 'dms-intro' }, app.t('emptyBody')),
      h('div', { className: 'dms-row' },
        official === undefined ? null : h(ui.Button, { variant: 'primary', onClick: () => go({ page: 'detail', provider: official.entry.provider }) }, app.t('emptyDeepSeek')),
        h(ui.Button, { variant: 'outline', onClick: onOther }, app.t('emptyOther'))))
  }

  /**
   * 这一项的整行操作能不能用：已添加的都能打开；没添加的要设置可写；DeepSeek 账号没登录时整行没有操作（登录是右边的按钮）。
   * @param {object} item 列表里的一项。
   * @param {boolean} canAdd 能不能添加。
   * @returns {boolean} 能用时为 true。
   */
  function itemOpens(item, canAdd) {
    if (item.row !== undefined) return true
    if (item.custom) return canAdd
    const main = mainVariant(item.entry)
    if (item.entry.family.id === 'deepseek-account') return main.added
    return main.added || canAdd
  }

  /**
   * 列表里可打开一项的读屏名字，供键盘方向键高亮时播报。
   * @param {object} app 插件的共享对象。
   * @param {object} snapshot 页面快照。
   * @param {object} item 列表里的一项。
   * @returns {string} 读屏名字。
   */
  function itemLabel(app, snapshot, item) {
    if (item.row !== undefined) return addedRowData(app, snapshot, item.row).label
    if (item.custom) return `${app.t('customEntry')} ${app.t('customEntryHint')}`
    if (item.entry.family.id === 'deepseek-account') return `${item.entry.name} ${app.t('statusSignedIn')}`
    if (item.entry.variants.length === 1) return singleEntryData(app, snapshot, item.entry, item.entry.variants[0]).label
    return multiEntryData(app, snapshot, item.entry).label
  }

  function ListPage({ app, snapshot, go, saved, notice }) {
    const [category, setCategoryState] = useState(() => app.memory?.category ?? 'common')
    const [query, setQuery] = useState('')
    const [active, setActive] = useState(-1)
    const [focused, setFocused] = useState(false)
    const [announced, setAnnounced] = useState('')
    // 「更新能力数据」确认后的提示，写在标题行下面，和「已保存」同一位置。
    const [capNotice, setCapNotice] = useState(undefined)
    const listRef = useRef(null)
    useEffect(() => {
      if (listRef.current !== null) listRef.current.scrollTop = 0
    }, [category, query])
    const account = useAccount(app)
    const canSignIn = account.available && account.view !== undefined
    const lang = catalogLang(app)
    const entries = useMemo(() => (snapshot.status === 'ready' ? pickerEntries(catalogRows(snapshot), { account: canSignIn, lang }) : []), [snapshot, canSignIn, lang])
    const setCategory = (next) => {
      if (app.memory !== undefined) app.memory.category = next
      setCategoryState(next)
      setQuery('')
      setActive(-1)
      setAnnounced('')
    }
    // 标题行右边放「切换模型时提示」开关（src/client/model-switch.js 的 ModelSwitchToggle）；只有那一行开着时才显示。
    const title = h('div', { className: 'dms-head' },
      h('h2', { className: 'dms-title' }, app.t('title')),
      h('span', { className: 'dms-head-side' },
        // 入口 A：一次列出所有提供商要改的行，确认后直接写入。只读的部署、没有可写的提供商时不放。
        snapshot.status === 'ready' && snapshot.writable && capableRows(snapshot).length > 0
          ? h(CapabilitiesUpdate, {
            app,
            capabilities: snapshot.capabilities, comparisonKey: snapshot,
            targets: data => listCapabilityTargets(app, snapshot, data),
            onApply: plan => applyListCapabilityPlan(app, plan),
            onDone: result => setCapNotice(listCapabilityNotice(app, result)),
          })
          : null,
        h(ModelSwitchToggle, { app })))
    if (snapshot.status === 'error') return h(Fragment, null, title, h(ModelReadFailure, { app, snapshot }))
    if (snapshot.status !== 'ready') {
      return h(Fragment, null, title,
        h('div', { className: 'dms-rows', 'aria-busy': 'true' }, h('div', { className: 'dms-skel' }), h('div', { className: 'dms-skel' }), h('div', { className: 'dms-skel' })))
    }
    const canAdd = snapshot.writable && snapshot.namespaces.has('llm-pi-ai')
    const categories = categoriesOf(entries)
    const searching = query.trim().length > 0
    const shown = searching ? 'all' : categories.includes(category) ? category : 'common'
    const added = addedRows(snapshot)
    const listed = shown === 'added' ? [] : searching ? searchEntries(entriesIn(entries, 'all'), query) : entriesIn(entries, shown)
    const items = shown === 'added' ? added.map(row => ({ row }))
      : [...!searching && (shown === 'common' || shown === 'all') ? [{ custom: true }] : [], ...listed.map(entry => ({ entry }))]
    const enabled = items.map((item, index) => (itemOpens(item, canAdd) ? index : -1)).filter(index => index >= 0)
    // 搜索时第一个结果预先选中，按 Enter 打开；方向键在能打开的项之间移动。
    const current = enabled.includes(active) ? active : searching ? enabled[0] ?? -1 : -1
    const openItem = (item) => {
      if (item.row !== undefined) go({ page: 'detail', provider: item.row.entry.provider })
      else if (item.custom) go({ page: 'custom' })
      else go(variantRoute(mainVariant(item.entry)))
    }
    const onKeyDown = (event) => {
      if (event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229) return
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (enabled.length === 0) return
        const step = event.key === 'ArrowDown' ? 1 : -1
        const at = enabled.indexOf(current)
        const next = at < 0 ? enabled[step > 0 ? 0 : enabled.length - 1] : enabled[Math.max(0, Math.min(enabled.length - 1, at + step))]
        setActive(next)
        setAnnounced(itemLabel(app, snapshot, items[next]))
        listRef.current?.querySelector(`[data-index="${next}"]`)?.scrollIntoView({ block: 'nearest' })
      } else if (event.key === 'Enter' && current >= 0) {
        event.preventDefault()
        openItem(items[current])
      }
    }
    const anyUsable = snapshot.rows.some(providerUsable)
    const savedRow = saved === undefined ? undefined : snapshot.rows.find(row => row.entry.provider === saved)
    const rowFor = (item, index) => {
      const key = item.row ? `added:${item.row.entry.provider}` : item.custom ? 'custom' : `${item.entry.kind}:${item.entry.family.id}`
      const shared = { key, app, go, index, active: focused && index === current }
      if (item.row !== undefined) return h(AddedRow, { ...shared, snapshot, row: item.row })
      if (item.custom) return h(CustomEntryRow, { ...shared, canAdd })
      if (item.entry.family.id === 'deepseek-account') return h(AccountRow, { ...shared, entry: item.entry, account })
      return h(EntryRow, { ...shared, snapshot, entry: item.entry, canAdd })
    }
    return h(Fragment, null,
      title,
      snapshot.writable ? null : h('p', { className: 'dms-note dms-warn' }, app.t('readOnly')),
      h(ModelReadFailure, { app, snapshot }),
      savedRow === undefined ? null : h('p', { className: 'dms-note dms-ok', role: 'status', 'aria-live': 'polite' }, app.t('saved', { provider: metaOf(app, savedRow).name })),
      capNotice === undefined ? null : h('p', { className: `dms-note ${capNotice.ok ? 'dms-ok' : 'dms-err'}`, role: capNotice.ok ? 'status' : 'alert', 'aria-live': 'polite' }, capNotice.text),
      notice === undefined ? null : h('p', { className: 'dms-note dms-err', role: 'alert' }, notice),
      h('div', { className: 'dms-searchbox' },
        h(ui.IconSearchOutlineRegular, { size: 16, className: 'dms-search-ico' }),
        h('input', {
          id: 'dms-provider-search', className: 'dms-searchinput', value: query, placeholder: app.t('search'), 'aria-label': app.t('search'),
          spellCheck: false, autoComplete: 'off', onKeyDown, onFocus: () => setFocused(true), onBlur: () => { setFocused(false); setAnnounced('') },
          onChange: (event) => { setQuery(event.target.value); setActive(-1); setAnnounced('') },
        })),
      h('span', { className: 'dms-sr', role: 'status', 'aria-live': 'polite' }, announced),
      h('div', { className: 'dms-pick' },
        h('ul', { className: 'dms-cats', 'aria-label': app.t('categories') }, categories.map(key => h('li', { key },
          h('button', { type: 'button', className: 'dms-cat', 'aria-pressed': key === shown ? 'true' : 'false', onClick: () => setCategory(key) },
            app.t(`cat${key}`), key === 'added' ? h('span', { className: 'dms-n' }, String(added.length)) : null)))),
        h('div', { className: 'dms-scroll', ref: listRef },
          shown === 'added' && !anyUsable ? h(EmptyAdded, { app, snapshot, go, onOther: () => setCategory('common') }) : null,
          searching && listed.length === 0
            ? h('div', { className: 'dms-empty' },
              h('p', { className: 'dms-intro' }, app.t('noMatch', { query: query.trim() })),
              h(ui.Button, { variant: 'outline', size: 'sm', disabled: !canAdd, onClick: () => go({ page: 'custom', name: query.trim() }) }, app.t('addWithCustom')))
            : h('ul', { className: 'dms-pvs', 'aria-label': app.t(`cat${shown}`) }, items.map(rowFor)))),
      h(AuxiliaryModel, { app, snapshot }))
  }

  // ---- src/client/model-settings/add.js ----
  /** 添加模型提供商的填写页：在模型页（list.js）点开没添加的线路就到这里。目录里的提供商只要填 API 密钥；目录外的和火山方舟的预设走「自定义模型 API」。 */

  /** 选择只对当时的引用、共用者和密钥状态生效。 */
  function useKeySharing(ref, sharers, configured) {
    const [selection, setSelection] = useState(undefined)
    const key = JSON.stringify([ref, configured, ...sharers])
    return [selection?.key === key ? selection.value : undefined, value => setSelection({ key, value })]
  }

  /** 旧快照保留输入用，首次写入前还要核对当前读取结果。 */
  function addSnapshotReady(snapshot, committed, writesKey) {
    if (writesKey && snapshot.providerReadError) return false
    return committed || (snapshot.status === 'ready' && snapshot.writable && !snapshot.credentialError)
  }

  /** 配置已经写成。重读后只允许单独改凭据名，保留同一提供商的其他配置。 */
  async function retryAddedKey(app, route, ref, target, sharers, usersOf, newKey) {
    await app.store.load()
    const latest = app.store.getSnapshot()
    if (latest.status !== 'ready') return { kind: 'refused', message: latest.error ?? app.t('conflict') }
    const row = latest.rows.find(item => item.entry.provider === route && item.configured)
    const ns = latest.namespaces.get('llm-pi-ai')
    if (!credentialSnapshotReady(latest) || !ns || !row || keyRefOf(row) !== ref
      || JSON.stringify(usersOf(latest.rows, ref, route)) !== JSON.stringify(sharers)) return { kind: 'conflict' }
    if (target === ref) {
      if (!sharers.length && row.credential?.configured) return { kind: 'occupied' }
      return { kind: 'written', view: ns }
    }
    return writeProviderSettings(app, ns, [{ op: 'set', path: [...row.entry.settingsPath, 'apiKeyEnv'], value: target }], ns.revision, newKey)
  }

  /** 只有填写前已经读到的同名密钥才能替换。新名称和补存重试都只能写空位。 */
  async function saveAddedKey(app, target, value, binding, newKey, written) {
    const stored = newKey ? written.keyError : await app.ops.storeCredential(target, value, {
      binding, revision: written.view.revision, createOnly: !binding.version, unavailable: app.t('keyProbeFailed'),
    })
    if (stored === keyChanged) return app.t('keyChangedAdd')
    if (stored !== undefined) return app.t('saveFailed', { message: stored })
  }

  /** 目录里的提供商：选好点开的那条线路（已添加的不能选），填密钥。 */
  function FillStep({ app, snapshot, entry, route: opened, go }) {
    const firstFree = entry.variants.find(variant => variant.route === opened && !variant.added) ?? entry.variants.find(variant => !variant.added) ?? entry.variants[0]
    const [route, setRoute] = useState(firstFree.route)
    const [busy, setBusy] = useState(false)
    const [failure, setFailure] = useState(undefined)
    const [committed, setCommitted] = useState(false)
    const [committedRef, setCommittedRef] = useState(undefined)
    const variant = entry.variants.find(item => item.route === route) ?? firstFree
    const row = snapshot.rows.find(candidate => candidate.entry.provider === route)
    const namespace = snapshot.namespaces.get('llm-pi-ai')
    const [revision, setRevision] = useState(namespace?.revision)
    const occupied = !committed && (variant.added || row?.configured || namespace?.revision !== revision)
    const keyed = row === undefined || needsKey(row)
    // 别的提供商在配置里点名了这个派生凭据名：直接存会盖掉它的密钥，先让人选共用还是单独存一把。
    const ref = committedRef ?? deriveKeyRef(route)
    const [keyDraft, setKeyDraft, draftVersion] = useCredentialDraft(snapshot, ref, '')
    const sharers = keyed ? credentialNamedBy(snapshot.rows, ref, route) : []
    const [share, setShare] = useKeySharing(ref, sharers)
    const separate = useKeyDestination(app, snapshot.rows, ref, sharers.length > 0, committed)
    const choice = sharers.length === 0 ? undefined : shareChoiceOf(app, snapshot, ref, sharers, share, separate.ref)
    const showKey = keyed && (choice === undefined || choice.showKey)
    const keyFailure = showKey ? apiKeyFailure(keyDraft) : undefined
    const keyValue = keyDraft.trim()
    // 目录里要密钥的提供商，出了密钥框就得填（共用而对方还没存时，填的这把两边都用）。
    const keyMissing = showKey && keyValue.length === 0
    const ready = addSnapshotReady(snapshot, committed, showKey && keyValue) && !occupied && row !== undefined && namespace !== undefined && snapshot.writable && keyFailure === undefined && (choice === undefined || share !== undefined)
      && !separate.blocked && !(choice !== undefined && share === 'separate' && separate.pending) && !keyMissing && !busy
    const gate = occupied ? app.t('conflict') : !snapshot.writable ? app.t('readOnly') : choice !== undefined && share === undefined ? spaced(app.t('keyShareChoose', { provider: choice.provider })) : undefined
    const keyBox = !showKey ? null : h(Fragment, null,
      h(ApiKeyInput, {
        app, id: 'dms-new-key', bare: choice !== undefined, view: { state: 'unset', canClear: false }, draft: keyDraft === '' ? undefined : keyDraft, disabled: busy, invalid: keyFailure !== undefined,
        hint: keyFailure === undefined ? app.t('keyHintNew') : app.t(keyFailure), hintTone: keyFailure === undefined ? 'hint' : 'err',
        onDraft: next => setKeyDraft(typeof next === 'string' ? next : ''),
      }),
      variant.keyUrl === undefined ? null : h('p', { className: 'dms-hint' }, h(ExternalLink, { href: variant.keyUrl }, app.t('keyGet'))))
    const meta = routeMeta(route, row?.entry, catalogLang(app))
    // 模型来自安装包目录：读一次数一数有几个。DSH 本机回答，不发请求。
    const [catalogCount, setCatalogCount] = useState(undefined)
    useEffect(() => {
      let live = true
      setCatalogCount(undefined)
      void app.ops.discoverModels('llm-pi-ai', { provider: route }).then((answer) => { if (live && answer.kind === 'found') setCatalogCount(answer.models.length) })
      return () => { live = false }
    }, [route])
    const add = async () => {
      if (!ready || !addSnapshotReady(app.store?.getSnapshot?.() ?? snapshot, committed, showKey && keyValue)) return
      setBusy(true)
      setFailure(undefined)
      try {
        const target = separate.replacement ?? choice?.target ?? ref
        const binding = {
          version: !committed && !share && draftVersion?.ref === target && draftVersion.configured ? draftVersion : undefined,
          provider: route, ns: namespace.ns, path: row.entry.settingsPath, changed: app.t('keyWriteChanged'),
          users: JSON.stringify(target === ref ? sharers.slice().sort() : []),
          usersOf: rows => credentialNamedBy(rows, target, route),
        }
        const newKey = target !== ref || (!committed && share === 'share' && showKey && keyValue) ? {
          ref: target, value: keyValue, binding,
          refresh: revision => {
            if (!committed && revision !== undefined) setRevision(revision)
            separate.refresh?.()
          },
        } : undefined
        let written
        if (committed) {
          written = await retryAddedKey(app, route, ref, target, sharers, credentialNamedBy, newKey)
        } else {
          const value = choice !== undefined || keyValue.length > 0 ? { apiKeyEnv: target } : {}
          written = await writeProviderSettings(app, namespace, [{ op: 'set', path: [...row.entry.settingsPath], value }], revision, newKey)
        }
        if (written.kind === 'occupied') { separate.markTaken(); setFailure(app.t('keyProbeFailed')); return }
        if (written.kind !== 'written') { setFailure(written.kind === 'conflict' ? app.t('conflict') : app.t('saveFailed', { message: written.message })); return }
        setCommitted(true)
        setCommittedRef(target)
        if (showKey && keyValue.length > 0) {
          const error = await saveAddedKey(app, target, keyValue, binding, newKey, written)
          if (error) { setFailure(error); return }
        }
        await app.store.load()
        go({ page: 'detail', provider: route, saved: route })
      } finally {
        setBusy(false)
      }
    }
    return h(Fragment, null,
      h(Crumb, { label: app.t('back'), onClick: () => go({ page: 'list' }) }),
      h(HeadRow, { meta: entry.family, name: meta.name, tags: meta.tag === undefined ? [] : [meta.tag], domain: variant.domain }),
      entry.variants.length > 1 ? h('div', { className: 'dms-field' },
        // 线路用下拉不用分段控件：DSH 的 SegmentedControl 把选中的底块按轨道等分摆，
        // 线路名长、条数多时（如小米的四条）排不进轨道，各项改按文字宽度排，底块就和选中的那一项对不上。
        h('label', { className: 'dms-label', htmlFor: 'dms-variant' }, entry.family.variantLabel ?? entry.family.name),
        h('select', {
          id: 'dms-variant', className: 'dms-select dms-select-wide', value: route, disabled: busy || committed,
          'aria-label': entry.family.variantLabel ?? entry.family.name,
          onChange: event => { setRoute(event.target.value); setRevision(namespace?.revision); setShare(undefined); setKeyDraft(''); setFailure(undefined) },
        }, entry.variants.map(item => h('option', { key: item.route, value: item.route, disabled: item.added },
          item.added ? app.t('variantAdded', { label: item.label }) : item.label))),
        entry.family.variantNote === undefined ? null : h('p', { className: 'dms-hint' }, entry.family.variantNote)) : null,
      !keyed ? h('p', { className: 'dms-hint' }, app.t('keyNotNeeded'))
        : choice === undefined ? h('div', { className: 'dms-field' }, keyBox)
          : h('div', { className: 'dms-field' },
            h('div', { className: 'dms-label' }, app.t('keyField')),
            h('p', { id: 'dms-new-key-choice-notice', className: 'dms-hint' }, spaced(app.t('keyShareNotice', { ref, provider: choice.provider }))),
            h(KeyChoice, {
              id: 'dms-new-key-choice', label: app.t('keyField'), describedBy: 'dms-new-key-choice-notice', value: share, options: choice.options, detail: keyBox, disabled: busy || !snapshot.writable,
              onChange: (next) => { setShare(next); if (!committed) setKeyDraft(''); setFailure(undefined) },
            })),
      h('p', { className: 'dms-hint' }, catalogCount === undefined ? app.t('modelsFromCatalogPlain') : app.t('modelsFromCatalog', { count: catalogCount })),
      h(ModelReadFailure, { app, snapshot, catalog: false }),
      separate.control(busy || !snapshot.writable),
      share === 'separate' ? h(SeparateKeyRetry, { app, retry: separate.retry }) : null,
      h('div', { className: 'dms-foot' },
        failure !== undefined ? h('p', { className: 'dms-note dms-err', role: 'alert' }, failure)
          : gate !== undefined ? h('p', { className: 'dms-note' }, gate) : null,
        h(ui.Button, { variant: 'outline', disabled: busy, onClick: () => go({ page: 'list' }) }, app.t('cancel')),
        h(ui.Button, { variant: 'primary', disabled: !ready, onClick: () => { void add() } }, busy ? app.t('adding') : app.t('addAction'))))
  }

  /**
   * 自定义模型 API。协议默认自动，想手动指定才点「更改」。preset 是一种预设（catalog.js 的 PRESETS）：显示名称、Provider ID、API 地址和模型行（连同容量、输入类型和推理等级）预先填好，
   * 顶上写成那一家的那一种，密钥框下给获取 API 密钥的链接和说明。
   */
  function CustomStep({ app, snapshot, initialName, preset, go }) {
    const namespace = snapshot.namespaces.get('llm-pi-ai')
    const protocols = useMemo(() => protocolChoicesOf(app.schema, namespace), [namespace])
    const levels = useMemo(() => reasoningLevelsOf(app.schema, namespace), [namespace])
    const [openedAt, setOpenedAt] = useState(() => namespace?.revision)
    const lang = catalogLang(app)
    const shownPreset = preset === undefined ? undefined : catalogText(preset, lang)
    // 预填的预设名称没改过时跟着界面语言。
    const [typedName, setName] = useState(undefined)
    const name = typedName ?? shownPreset?.name ?? initialName ?? ''
    const [routeId, setRouteId] = useState(() => preset?.route ?? routeIdFromName(initialName ?? ''))
    // 预设的 Provider ID 是起好的，改显示名称时不跟着变。
    const [routeTouched, setRouteTouched] = useState(preset !== undefined)
    const [baseURL, setBaseURL] = useState(preset?.baseURL ?? '')
    const [protocolMode, setProtocolMode] = useState('auto')
    const [chosen, setChosen] = useState(undefined)
    const [detected, setDetected] = useState(undefined)
    // 预设的模型行是共用的常量：拷一份再编辑。
    const [models, setModels] = useState(() => structuredClone(preset?.models ?? []))
    const [busy, setBusy] = useState(false)
    const [failure, setFailure] = useState(undefined)
    const [committed, setCommitted] = useState(false)
    const [committedRef, setCommittedRef] = useState(undefined)
    const taken = snapshot.rows.map(row => row.entry.provider)
    const protocol = protocolMode === 'manual' && chosen !== undefined ? chosen : detected ?? protocolProbeOrder(baseURL, protocols)[0] ?? guessProtocol(baseURL, protocols)
    const reasoning = protocolReasoningLevels(protocol, levels)
    // 配置写好以后这个 ID 是这里刚建的：设置推送让页面重读，它出现在已有提供商里，不再算重名，存密钥失败后还能重试。
    const routeFailure = committed ? undefined : routeIdFailure(routeId, taken)
    const routeError = routeFailure === undefined ? undefined : app.t(routeFailure)
    // 这个 ID 派生出的凭据名已经有别的提供商在读：直接存会盖掉它的密钥，先让人选共用还是单独存一把，也可以换个 ID。
    const ref = committedRef ?? deriveKeyRef(routeId)
    const [keyDraft, setKeyDraft] = useState('')
    const [existing, setExisting] = useState()
    const sharers = routeId.length === 0 || routeFailure !== undefined ? [] : credentialUsers(snapshot.rows, ref, routeId)
    const retained = !committed && !sharers.length && existing?.ref === ref
    const [share, setShare] = useKeySharing(ref, sharers, credentialInfoOf(snapshot.rows, ref)?.configured)
    const separate = useKeyDestination(app, snapshot.rows, ref, retained || sharers.length > 0, committed)
    const choice = retained ? {
      options: [
        { value: 'share', label: app.t('keyReuseOption'), note: share === 'share' ? app.t('keyReuseNote') : undefined },
        { value: 'separate', label: app.t('keySeparateOption'), note: share === 'separate' ? app.t('keyRetryTarget', { ref: separate.ref }) : undefined },
      ],
      target: share === 'separate' ? separate.ref : ref,
      showKey: share !== 'share', keyRequired: share === 'separate',
    } : sharers.length === 0 ? undefined : shareChoiceOf(app, snapshot, ref, sharers, share, separate.ref)
    const showKey = choice === undefined || choice.showKey
    // Gemini API 没有密钥不能用：DSH 照样会建，第一次请求才失败，所以这里先拦下（官方 rc.2 同样做法）。共用已经存好的那把时不用再填。
    const geminiNeedsKey = showKey && protocolNeedsKey(protocol)
    const keyRequired = geminiNeedsKey || choice?.keyRequired === true
    const url = baseURL.trim()
    const urlInvalid = url.length > 0 && !isHttpUrl(url)
    const keyFailure = showKey ? apiKeyFailure(keyDraft) : undefined
    const keyValue = keyDraft.trim()
    const modelFailure = validateModels(models) ?? validateReasoningEfforts(models, reasoning.levelsOnly ? reasoning.levels : undefined)
    const ready = addSnapshotReady(snapshot, committed, showKey && keyValue) && namespace !== undefined && snapshot.writable && !busy && routeId.length > 0 && routeError === undefined && (choice === undefined || share !== undefined)
      && !separate.blocked && !(choice !== undefined && share === 'separate' && separate.pending)
      && url.length > 0 && !urlInvalid && models.length > 0 && modelFailure === undefined && keyFailure === undefined && protocols.includes(protocol)
      && (!keyRequired || keyValue.length > 0)
    const gate = ready || routeId.length === 0 || routeError !== undefined || urlInvalid || keyFailure !== undefined ? undefined
      : !snapshot.writable ? app.t('readOnly')
        : choice !== undefined && share === undefined ? retained ? app.t('keyReuseChoose') : spaced(app.t('keyShareChoose', { provider: choice.provider }))
          : url.length === 0 ? app.t('customNeedsBaseUrl')
            : modelFailure !== undefined ? app.t('modelRowFailure', { index: modelFailure.index + 1, message: app.t(modelFailure.key) })
              : models.length === 0 ? app.t('customNeedsModels') : undefined
    const discoveryInput = useMemo(() => ({}), [url, protocolMode, chosen, showKey, keyValue])
    const preview = requestUrlPreview(url, protocol)
    const keyBox = !showKey ? null : h(ApiKeyInput, {
      app, id: 'dms-custom-key', bare: true, view: { state: 'unset', canClear: false }, draft: keyDraft === '' ? undefined : keyDraft, disabled: busy, invalid: keyFailure !== undefined,
      hint: keyFailure !== undefined ? app.t(keyFailure) : geminiNeedsKey && keyValue.length === 0 ? app.t('protocolNeedsKey') : app.t('keyHintNew'),
      hintTone: keyFailure === undefined ? 'hint' : 'err',
      onDraft: next => setKeyDraft(typeof next === 'string' ? next : ''),
    })
    const editRoute = (next) => {
      setRouteId(next)
      setShare(undefined)
      setFailure(undefined)
    }
    const editName = (text) => {
      setName(text)
      if (!routeTouched) editRoute(routeIdFromName(text))
    }
    const create = async () => {
      if (!ready || !addSnapshotReady(app.store?.getSnapshot?.() ?? snapshot, committed, showKey && keyValue)) return
      setBusy(true)
      setFailure(undefined)
      try {
        const target = separate.replacement ?? choice?.target ?? ref
        const typed = showKey && keyValue.length > 0
        const binding = {
          provider: routeId, ns: namespace.ns, path: ['providers', routeId], changed: app.t('keyWriteChanged'),
          users: JSON.stringify(target === ref ? sharers.slice().sort() : []),
          usersOf: rows => credentialUsers(rows, target, routeId),
        }
        const offerReuse = !committed && !sharers.length && target === ref
        const newKey = offerReuse || target !== ref || (!committed && showKey) ? {
          ref: target, value: typed ? keyValue : undefined, binding,
          offerReuse, reuse: retained && share === 'share' ? existing : undefined,
          refresh: revision => {
            if (!committed && revision !== undefined) setOpenedAt(revision)
            if (offerReuse) { setExisting(undefined); setShare(undefined) }
            separate.refresh?.()
          },
        } : undefined
        let written
        if (committed) {
          written = await retryAddedKey(app, routeId, ref, target, sharers, credentialUsers, newKey)
        } else {
          const profile = {
            ...name.trim().length === 0 ? {} : { displayName: name.trim() },
            ...choice !== undefined || typed ? { apiKeyEnv: target } : {},
            api: protocol, baseURL: url, models: models.map(model => ({ ...model })),
          }
          written = await writeProviderSettings(app, namespace, [{ op: 'set', path: ['providers', routeId], value: profile }], openedAt, newKey)
        }
        if (written.kind === 'occupied' && written.version) {
          setExisting(written.version)
          setShare(undefined)
          setFailure(app.t('keyReuseChoose'))
          return
        }
        if (written.kind === 'occupied') { separate.markTaken(); setFailure(app.t('keyProbeFailed')); return }
        if (written.kind !== 'written') { setFailure(written.kind === 'conflict' ? app.t('conflict') : app.t('saveFailed', { message: written.message })); return }
        setCommitted(true)
        setCommittedRef(target)
        if (typed) {
          const error = await saveAddedKey(app, target, keyValue, binding, newKey, written)
          if (error) { setFailure(error); return }
        }
        await app.store.load()
        go({ page: 'detail', provider: routeId, saved: routeId })
      } finally {
        setBusy(false)
      }
    }
    const locked = busy || committed
    const presetMeta = preset === undefined ? undefined : routeMeta(preset.route, { displayName: shownPreset.name, defaultBaseURL: preset.baseURL }, lang)
    // 预设：密钥那一栏最后写这一种要用哪种 API 密钥、去哪里获取，有没有共用还是单独的选择都写。
    const presetKeyNote = shownPreset?.keyNote === undefined ? null : h('p', { className: 'dms-hint' }, shownPreset.keyNote)
    const presetKeyLink = preset?.keyUrl === undefined ? null : h('p', { className: 'dms-hint' }, h(ExternalLink, { href: preset.keyUrl }, app.t('keyGet')))
    return h(Fragment, null,
      h(Crumb, { label: app.t('back'), onClick: () => go({ page: 'list' }) }),
      presetMeta === undefined ? h('h2', { className: 'dms-title' }, app.t('customTitle'))
        : h(HeadRow, { meta: presetMeta, name: presetFamilyOf(preset, lang).name, tags: [preset.label], domain: presetMeta.domain }),
      h(Field, { id: 'dms-custom-name', label: app.t('displayName') },
        h(TextInput, { id: 'dms-custom-name', value: name, placeholder: 'MOSS Pro', disabled: locked, onChange: editName, autoFocus: true })),
      h(Field, { id: 'dms-custom-route', label: app.t('routeId'), error: routeError,
        hint: routeId.length > 0 && routeError === undefined ? app.t('routeIdHint', { ref: choice?.target ?? ref }) : app.t('routeIdHintEmpty') },
      h(TextInput, { id: 'dms-custom-route', mono: true, value: routeId, placeholder: 'moss', disabled: locked, invalid: routeError !== undefined,
        onChange: (text) => { setRouteTouched(true); editRoute(text.trim()) } })),
      h(Field, { id: 'dms-custom-url', label: app.t('baseUrl'), error: urlInvalid ? app.t('customBaseUrlInvalid') : undefined,
        hint: preview === undefined ? undefined : app.t('requestPreview', { url: preview }) },
      h(TextInput, { id: 'dms-custom-url', value: baseURL, placeholder: 'https://gateway.example/v1', disabled: locked, invalid: urlInvalid,
        onChange: (text) => { setBaseURL(text); setDetected(undefined); if (share === 'share') setShare(undefined) } })),
      protocolMode === 'auto'
        ? h('div', { className: 'dms-row' },
          h('span', { className: 'dms-hint' }, detected === undefined
            ? `${app.t('protocol')}${punctuation(app).colon}${app.t('protocolAuto', { name: protocolLabel(app, protocol) })}`
            : `${app.t('protocol')}${punctuation(app).colon}${app.t('protocolDetected', { name: protocolLabel(app, protocol) })}`),
          h('button', { type: 'button', className: 'dms-link', disabled: locked, onClick: () => { setChosen(protocol); setProtocolMode('manual') } }, app.t('changeProtocol')))
        : h('div', { className: 'dms-field' },
          // 协议用下拉不用分段控件（照 DSH 官方模型页的协议选择）：四种协议名排成一行放不进分段控件的轨道，
          // 底块按等分摆，就和选中的那一项对不上，最后一项还被裁掉。
          h('label', { className: 'dms-label', htmlFor: 'dms-custom-protocol' }, app.t('protocol')),
          h('select', {
            id: 'dms-custom-protocol', className: 'dms-select dms-select-wide', value: protocol, disabled: locked, 'aria-label': app.t('protocol'),
            onChange: event => setChosen(event.target.value),
          }, protocols.map(api => h('option', { key: api, value: api }, protocolLabel(app, api))))),
      choice === undefined ? h(Field, { id: 'dms-custom-key', label: app.t('keyField') }, keyBox, presetKeyNote, presetKeyLink)
        : h('div', { className: 'dms-field' },
          h('div', { className: 'dms-label' }, app.t('keyField')),
          h('p', { id: 'dms-custom-key-choice-notice', className: 'dms-hint' }, retained ? app.t('keyRetryOccupied', { ref }) : spaced(app.t('keyShareNoticeId', { ref, provider: choice.provider }))),
          h(KeyChoice, {
            id: 'dms-custom-key-choice', label: app.t('keyField'), describedBy: 'dms-custom-key-choice-notice', value: share, options: choice.options, detail: keyBox, disabled: busy || !snapshot.writable,
            onChange: (next) => { setShare(next); if (!committed && !retained) setKeyDraft(''); setFailure(undefined) },
          }),
          retained && !share ? keyBox : null,
          presetKeyNote, presetKeyLink),
      h(ModelsEditor, {
        app, family: 'pi-ai', rows: models, inherited: false, showSource: false, onChange: setModels, reasoningLevels: reasoning.levels, levelsOnly: reasoning.levelsOnly, disabled: locked, endpoint: url,
        capabilities: snapshot.capabilities,
        discoveryInput,
        discover: endpointDiscover(app, 'llm-pi-ai', { baseURL: url, ...!showKey || keyValue.length === 0 ? {} : { apiKey: keyValue } },
          protocolMode === 'manual' ? [protocol] : protocolProbeOrder(url, protocols), api => { if (protocolMode === 'auto') setDetected(api) }),
        // 没填地址时说明要先填；Gemini API 缺密钥时密钥框下已经说了，这里只禁用不再重复。
        discoverBlocked: url.length === 0 || urlInvalid ? app.t('fetchNeedsBaseUrl') : geminiNeedsKey && keyValue.length === 0 ? '' : undefined,
      }),
      h(ModelReadFailure, { app, snapshot, catalog: false }),
      separate.control(busy || !snapshot.writable),
      share === 'separate' ? h(SeparateKeyRetry, { app, retry: separate.retry }) : null,
      h('div', { className: 'dms-foot' },
        failure !== undefined ? h('p', { className: 'dms-note dms-err', role: 'alert' }, failure)
          : gate !== undefined ? h('p', { className: 'dms-note' }, gate) : null,
        h(ui.Button, { variant: 'outline', disabled: busy, onClick: () => go({ page: 'list' }) }, app.t('cancel')),
        h(ui.Button, { variant: 'primary', disabled: !ready, onClick: () => { void create() } }, busy ? app.t('creating') : app.t('create'))))
  }

  // ---- src/client/model-settings/models-editor.js ----
  /** 模型目录：一行一个模型，点开编辑；继承的目录在第一次修改时整份写进用户层，规则照 DSH 内置页。 */

  const CAPACITY_FIELDS = ['contextWindow', 'maxTokens']

  // 测试用记录调用的替身检查拖动开始和结束。
  let useRowDragPreview = ui.useRowDragPreview

  /** 一行的推理档位编辑：开关加「档位 / API 参数值」若干行。levelsOnly（Gemini API）时参数值固定等于档位名，不能改。 */
  function ReasoningEditor({ app, model, levels, levelsOnly = false, disabled, onChange, idBase }) {
    const entries = readEfforts(model)
    const on = entries !== undefined
    const used = new Set((entries ?? []).map(([level]) => level))
    const turnOn = () => onChange(withEfforts(model, INITIAL_EFFORTS.filter(([level]) => levels.includes(level)).map(([level, wire]) => [level, levelsOnly ? level : wire])))
    const replace = (index, next) => onChange(withEfforts(model, entries.map((entry, at) => at === index ? next : entry)))
    const remove = index => onChange(withEfforts(model, entries.filter((_, at) => at !== index)))
    const free = levels.filter(level => !used.has(level))
    return h('div', { className: 'dms-field' },
      h('div', { className: 'dms-label' }, h(ui.Switch, { checked: on, disabled, label: app.t('modelReasoning'), onChange: next => next ? turnOn() : onChange(withEfforts(model, undefined)) }), app.t('modelReasoning')),
      on ? h(Fragment, null,
        h('div', { className: 'dms-lv dms-hint' }, h('span', null, app.t('modelReasoningLevel')), h('span', null, app.t('modelReasoningValue')), h('span')),
        entries.map(([level, wire], index) => h('div', { key: `${idBase}-${index}`, className: 'dms-lv' },
          h('select', {
            className: 'dms-select', value: level, disabled, 'aria-label': app.t('modelReasoningLevel'),
            onChange: (event) => {
              const next = event.target.value
              const keep = !levelsOnly && typeof wire === 'string' && wire !== level && next !== 'off' && level !== 'off'
              replace(index, [next, next === 'off' ? null : keep ? wire : next])
            },
          }, [level, ...free].map(option => h('option', { key: option, value: option }, option))),
          h(TextInput, {
            id: `${idBase}-value-${index}`, mono: true, disabled: disabled || level === 'off' || levelsOnly, label: app.t('modelReasoningValue'),
            value: typeof wire === 'string' ? wire : '', placeholder: level === 'off' ? app.t('modelReasoningOffValuePlaceholder') : level,
            invalid: (level !== 'off' && !(typeof wire === 'string' && wire.length > 0)) || (levelsOnly && (wire !== level || !levels.includes(level))), onChange: text => replace(index, [level, text]),
          }),
          h(ui.Button, { variant: 'ghost', size: 'sm', disabled, onClick: () => remove(index) }, app.t('modelReasoningRemove')))),
        free.length === 0 ? null : h('div', null, h(ui.Button, { variant: 'outline', size: 'sm', disabled, onClick: () => onChange(withEfforts(model, [...entries, [free[0], free[0] === 'off' ? null : free[0]]])) }, app.t('modelReasoningAdd'))),
        levelsOnly && entries.some(([level, wire]) => !levels.includes(level) || wire !== level) ? h('p', { className: 'dms-note dms-err', role: 'alert' }, app.t('modelReasoningLevelsOnly')) : null)
        : null)
  }

  /**
   * 目录里的提供商的「获取可用模型」：读一次安装包目录（DSH 本机回答，不发请求），再让插件宿主端向提供商请求一次，两份合在一起。
   * 只在点按钮时调用；请求失败也照样列出目录，第一行写明没查到和原因。
   * @param {object} app 插件的共享对象。
   * @param {string} ns 命名空间。
   * @param {string} provider Provider ID。
   * @param {string} providerName 显示名称。
   * @param {{ models: object[], protocols: Record<string, object>, unusable?: Record<string, string> } | undefined} companion 协议混合的提供商：目录里每个模型的协议、能用的协议、不能用的协议和原因；
   *   只在提供商返回里的模型按同类模型推出协议，能用时放进伴随条目，不能用时行上写明原因。
   * @returns {() => Promise<object>} 给 ModelsEditor 的 discover。
   */
  function catalogDiscover(app, ns, provider, providerName, companion) {
    return async () => {
      const [catalog, live] = await Promise.all([app.ops.discoverModels(ns, { provider }), app.ops.discoverLive(provider)])
      const catalogModels = catalog.kind === 'found' ? catalog.models : []
      if (live.ok === true) {
        let host = live.url
        try { host = new URL(live.url).host } catch { /* 地址读不出来时照原样写。 */ }
        const merged = mergeCandidates(catalogModels, live.models, live.acceptsUnlisted)
        return {
          kind: 'found', candidates: companion === undefined ? merged : merged.map((candidate) => {
            if (candidate.blocked !== true) return candidate
            const api = inferApi(candidate.id, companion.models)
            if (companion.occupied?.[api] !== undefined) return { ...candidate, occupied: { api, name: companion.occupied[api] } }
            if (companion.protocols[api] === undefined) {
              const reason = companion.unusable?.[api]
              return reason === undefined ? candidate : { ...candidate, unusable: { reason, api } }
            }
            const { blocked, ...rest } = candidate
            return { ...rest, companionApi: api }
          }),
          source: app.t('sourceCatalogAndLive', { catalog: catalogModels.length, host, live: live.models.length, time: formatClock(app, live.at) }),
        }
      }
      if (catalog.kind !== 'found') {
        const why = discoveryFailure(catalog.message)
        return { kind: 'refused', text: app.t(why.key, why.vars) }
      }
      const reason = app.t(`live${['noKey', 'noCredentials', 'auth', 'status', 'network', 'timeout', 'unsupported', 'noBaseUrl', 'badKey', 'unknownProvider', 'noCatalog', 'badBaseUrl'].includes(live.reason) ? live.reason : 'other'}`, {
        status: live.status ?? '', host: live.host ?? '', seconds: live.seconds ?? 20, message: live.message ?? '',
      })
      return { kind: 'found', candidates: mergeCandidates(catalogModels, undefined, true), source: app.t('sourceCatalogOnly', { catalog: catalogModels.length, provider: providerName, reason }) }
    }
  }

  /**
   * 自定义地址的「获取可用模型」：按顺序换协议问，问通的那种告诉页面（自动识别协议）。
   * @param {object} app 插件的共享对象。
   * @param {string} ns 命名空间。
   * @param {object} request 地址、Provider ID、密钥等，不含协议。
   * @param {readonly string[]} order 依次问的协议（protocolProbeOrder 的结果）。
   * @param {(api: string) => void} [onDetected] 问通时的协议。
   * @returns {() => Promise<object>} 给 ModelsEditor 的 discover。
   */
  function endpointDiscover(app, ns, request, order, onDetected) {
    return async (current = () => true) => {
      let first
      for (const api of order) {
        const answer = await app.ops.discoverModels(ns, { ...request, api })
        if (!current()) return
        if (answer.kind === 'found') {
          onDetected?.(api)
          return {
            kind: 'found', candidates: mergeCandidates(undefined, answer.models, true),
            source: app.t('sourceLive', { url: listingUrl(request.baseURL, api), live: answer.models.length, time: formatClock(app, Date.now()) }),
          }
        }
        first ??= answer
        if (!worthAnotherProtocol(answer.message)) break
      }
      const why = discoveryFailure(first?.message ?? '')
      return { kind: 'refused', text: app.t(why.key, why.vars) }
    }
  }

  /**
   * 「获取可用模型」的选择器，放在对话框里：每个模型一行，点「+」加进列表，点「×」从列表删除。改动直接记进目录草稿，保存还是页面底栏的事。
   * 第一行写这份列表从哪来（安装包目录、提供商返回的列表，或两者）。只在提供商返回里有的行标出来；这一家不能加目录外的模型时「+」禁用。
   */
  function ModelPicker({ app, picker, setPicker, rows, disabled, onAdd, onAddAll, onRemove, onRemoveAll, onClose }) {
    const entries = modelPickerEntries(picker.candidates, rows)
    const { visible, counts } = modelPickerView(entries, picker)
    const typeLabel = type => type === 'image' ? app.t('inputImage') : type === 'text' ? app.t('inputText') : type
    const addable = entry => !entry.added && entry.candidate !== undefined && entry.candidate.blocked !== true
    const canAdd = visible.some(addable)
    const canRemove = visible.some(entry => entry.added)
    const originNote = entry => entry.candidate?.origin !== 'provider' ? undefined
      : entry.candidate.blocked === true && entry.candidate.occupied !== undefined
        ? app.t('onlyFromProviderOccupied', { protocol: protocolLabel(app, entry.candidate.occupied.api), name: entry.candidate.occupied.name })
      : entry.candidate.blocked === true ? (entry.candidate.unusable === undefined ? app.t('onlyFromProviderBlocked')
        : app.t(`onlyFromProviderUnusable${entry.candidate.unusable.reason}`, { protocol: protocolLabel(app, entry.candidate.unusable.api) }))
      : entry.candidate.companionApi !== undefined ? app.t('onlyFromProviderVia', { protocol: protocolLabel(app, entry.candidate.companionApi) }) : app.t('onlyFromProvider')
    return h(ui.Modal, {
      open: true, onClose, title: app.t('fetchTitle'), closeLabel: app.t('close'), description: picker.source, className: 'dms-pdlg',
      footer: h(ui.Button, { variant: 'primary', onClick: onClose }, app.t('done')),
    },
    h('div', { className: 'dms-pbody' },
      h(TextInput, { id: 'dms-candidate-search', value: picker.query, onChange: query => setPicker({ ...picker, query, error: undefined }), placeholder: app.t('fetchSearch'), label: app.t('fetchSearch') }),
      h('div', { className: 'dms-pbar' },
        h(ui.SegmentedControl, {
          label: app.t('fetchTitle'), value: picker.tab, onChange: tab => setPicker({ ...picker, tab, error: undefined }),
          options: [['all', 'pickAll'], ['added', 'pickAdded'], ['notAdded', 'pickNotAdded']].map(([value, key]) => ({ value, label: app.t(key, { count: counts[value] }) })),
        }),
        h('div', { className: 'dms-row' },
          canAdd ? h(ui.Button, { variant: 'outline', size: 'sm', disabled, onClick: () => onAddAll(visible.filter(addable)) }, app.t('pickAddAll')) : null,
          canRemove ? h(ui.Button, { variant: 'outline', size: 'sm', disabled, onClick: () => onRemoveAll(visible) }, app.t('pickRemoveAll')) : null)),
      picker.error ? h('p', { className: 'dms-note dms-err', role: 'alert' }, picker.error) : null,
      visible.length === 0 ? h('p', { className: 'dms-note' }, app.t(picker.query.trim().length > 0 ? 'fetchNoMatches' : picker.tab === 'added' ? 'pickEmptyAdded' : 'pickEmptyNotAdded'))
        : h('ul', { className: 'dms-plist' }, visible.map((entry) => {
          const note = originNote(entry)
          const label = entry.name !== undefined && entry.name !== entry.id ? entry.name : undefined
          return h('li', { key: entry.id, className: 'dms-prow', 'data-added': entry.added ? 'true' : 'false' },
            h('span', { className: 'dms-main' },
              h('span', { className: 'dms-mono' }, entry.id),
              label === undefined && note === undefined ? null : h('span', { className: 'dms-meta' }, [label, note].filter(Boolean).join(' · '))),
            h('span', { className: 'dms-caps' }, (entry.candidate?.inputModalities ?? []).map(type => h('span', { key: type, className: 'dms-tag' }, typeLabel(type)))),
            entry.added
              ? h('button', { type: 'button', className: 'dms-iconbtn', disabled, 'aria-label': `${app.t('removeModel')} ${entry.id}`, title: app.t('removeModel'), onClick: () => onRemove(entry.id) }, h(ui.IconCloseOutlineRegular, { size: 14 }))
              : h('button', { type: 'button', className: 'dms-iconbtn', disabled: disabled || !addable(entry), 'aria-label': `${app.t('addModel')} ${entry.id}`, title: app.t('addModel'), onClick: () => onAdd(entry) }, h(ui.IconPlusOutlineRegular, { size: 14 })))
        }))))
  }

  /**
   * 模型目录编辑器。
   * @param {object} props 见下面的解构。rows 是当前生效的行；inherited 表示还在用适配器默认目录；overridePending 表示这次刚开始自定义、还没保存；
   *   discover 是「获取可用模型」，由页面按提供商的种类给（目录里的提供商同时读目录、向提供商请求一次；自定义的提供商向它的地址请求）；
   *   catalogIds 是安装包目录里的模型 ID（自定义的提供商没有），用来标「数据不全」；outsideIds 是 DSH 因为目录中没有而不能使用的模型 ID，对应的行写明原因；savedIds 是已保存的模型 ID，只有这些能设为默认模型。
   *   isDefault 判断一行是不是默认模型（缺省按 defaultModel 比模型 ID；目录外的模型要连条目一起比）；defaultPendingFor 给出这一行暂时不能设为默认的文案键。
   *   reasoningOf 按行给出能用的推理档位 { levels, levelsOnly }（目录外的模型各行协议不同）；不给时所有行共用 reasoningLevels、levelsOnly。
   *   newRow 给出「添加模型」新加的那一行（目录外的模型要带上协议）；不给时是模型 ID 为空的一行。
   *   endpoint 是提供商的 API 地址，「获取可用模型」加进来的行按这家的写法收窄能力数据（models.js 的 adoptCandidate）。
   *   capabilities 是页面打开时读到的能力数据（接口给的最新一份）；不给时用随包的那一份。
   */
  function ModelsEditor(props) {
    const { app, family, rows, inherited, overridePending = false, onChange, onReset, reasoningLevels = [], levelsOnly = false, reasoningOf, inputDefaults, reasoningIds, defaultModel,
      discover, discoverBlocked, catalogIds, outsideIds, savedIds, onSetDefault, isDefault: isDefaultOf, defaultPendingFor, disabled, title = true, showSource = true,
      heading, headingMeta, hideAdd = false, newRow, protocolOptions, protocolBlocked, extraRows = [], onPick, adoptExtra, endpoint, capabilities,
      catalogFollowStatus, onFollowCatalog } = props
    const [expanded, setExpanded] = useState(() => new Set())
    const [buffers, setBuffers] = useState(() => new Map())
    const [picker, setPicker] = useState(undefined)
    const [busy, setBusy] = useState(false)
    const [failure, setFailure] = useState(undefined)
    const [menu, setMenu] = useState(undefined)
    const [dragSource, setDrag] = useState(undefined)
    const preview = useRowDragPreview('dms-drag-preview')
    // 每行一个稳定的键：移动、删除时跟着行走，动画靠它认出同一行；展开状态和写到一半的容量文字也按这个键记，不按下标。
    // 这里自己的增删、移动在动手时就改好键；行数从外面变了（在选择器里删目录外的模型、恢复默认、取消）时，
    // 按模型 ID 把键对回同一个模型（ID 为空或重复的行拿新键），不按位置在末尾补上或截掉。
    const keySeq = useRef(0)
    const nextKey = () => `m${keySeq.current++}`
    const keys = useRef(null)
    const keyedRows = useRef(rows)
    // 这里自己发出去的改动（编辑、移动、增删）记下 ID 顺序；回来的行和它对得上就是自己的改动，键在动手时已改好。
    // 打字改模型 ID 也是自己的改动，所以不会因为 ID 变了换键、让输入框失焦。
    const emittedIds = useRef(null)
    const ids = rowIds(rows)
    const ownChange = emittedIds.current !== null && msSameIds(emittedIds.current, ids)
    if (ownChange) emittedIds.current = null
    if (keys.current === null) keys.current = rows.map(nextKey)
    else if (keys.current.length !== rows.length || (!ownChange && !msSameIds(rowIds(keyedRows.current), ids))) {
      keys.current = alignRowKeys(keyedRows.current, keys.current, rows, nextKey)
    }
    keyedRows.current = rows
    const menuIndex = menu ? keys.current.indexOf(menu.key) : -1
    const from = dragSource ? keys.current.indexOf(dragSource.key) : -1
    const drag = from < 0 ? undefined : { ...dragSource, from }
    const emit = (next) => {
      emittedIds.current = rowIds(next)
      onChange(next)
    }
    const isDefaultModel = isDefaultOf ?? (model => model.id === defaultModel)
    // 一行能用的推理档位：目录外的模型按各自的协议给（reasoningOf），其余的行共用 reasoningLevels。
    const reasoningFor = model => reasoningOf?.(model) ?? { levels: reasoningLevels, levelsOnly }
    const failureOfRows = validateModels(rows.length === 0 && inherited ? undefined : rows) ?? validateReasoningByRow(rows, reasoningFor)

    const patch = (index, next) => emit(rows.map((model, at) => at === index ? patchModel(model, next) : model))
    const replace = (index, model) => emit(rows.map((current, at) => at === index ? model : current))
    const keyAt = index => keys.current[index]
    const toggle = index => setExpanded(current => { const next = new Set(current); if (!next.delete(keyAt(index))) next.add(keyAt(index)); return next })
    const bufferKey = (index, field) => `${keyAt(index)}:${field}`
    // 写到一半的容量文字只在它和这一行现在的值对得上时才显示：值被别处改了（恢复默认、取消、撤回）就改按值显示。
    const capacityText = (model, index, field) => {
      const text = buffers.get(bufferKey(index, field))
      if (text !== undefined && Object.is(parseCapacity(text), model[field])) return text
      return typeof model[field] === 'number' && !Number.isNaN(model[field]) ? formatCapacity(model[field]) : ''
    }
    const editCapacity = (index, field, text) => {
      setBuffers(current => new Map(current).set(bufferKey(index, field), text))
      patch(index, { [field]: parseCapacity(text) })
    }
    const removeRow = (index) => {
      keys.current = keys.current.filter((_, at) => at !== index)
      emit(rows.filter((_, at) => at !== index))
    }
    const addRow = () => {
      const key = nextKey()
      keys.current = [...keys.current, key]
      setExpanded(current => new Set([...current, key]))
      emit([...rows, newRow?.() ?? { id: '' }])
    }
    // 每个伴随协议单独保存顺序。刚添加或更改协议的行可能与同组的其他行不相邻。
    const sameGroup = (a, b) => protocolOptions === undefined || rows[a].__api === rows[b].__api
    const groupAt = index => rows.flatMap((_, at) => sameGroup(index, at) ? [at] : [])
    const move = (group, from, to) => {
      if (from === to || to < 0 || to >= group.length) return
      const moved = moveModel(group, from, to)
      const order = rows.map((_, at) => at)
      group.forEach((at, i) => { order[at] = moved[i] })
      keys.current = order.map(at => keys.current[at])
      emit(order.map(at => rows[at]))
    }

    const discovery = useRef(0)
    useEffect(() => {
      setBusy(false)
      setFailure(undefined)
      setPicker(undefined)
      return () => { discovery.current++ }
    }, [endpoint, props.discoveryInput])
    const fetchModels = async () => {
      const request = ++discovery.current
      const current = () => request === discovery.current
      setBusy(true)
      setFailure(undefined)
      try {
        const answer = await discover(current)
        if (!current()) return
        if (answer.kind === 'refused') { setFailure(answer.text); return }
        if (answer.candidates.length === 0) { setFailure(app.t('fetchEmpty')); return }
        setPicker({ candidates: answer.candidates, source: answer.source, query: '', tab: defaultModelPickerTab(modelPickerEntries(answer.candidates, pickerRows)) })

      } finally {
        if (current()) setBusy(false)
      }
    }
    // 选择器一次提交两份结果。确认前保留展开状态、输入缓冲和行键，成功后按 ID 对齐。
    const pickerRows = [...rows, ...extraRows]
    const applyPicked = (models, extras) => {
      if (disabled) return
      if (!onPick) { onChange(models); return }
      const result = onPick(models, extras)
      if (result?.pending) setPicker(undefined)
      else setPicker({ ...picker, error: result?.error })
    }
    const addPicked = entries => {
      const usable = entries.filter(entry => !entry.added && entry.candidate?.blocked !== true)
      const own = usable.filter(entry => entry.candidate.companionApi === undefined)
      const companions = usable.filter(entry => entry.candidate.companionApi !== undefined)
      applyPicked(addPickedModels(rows, own, family, endpoint, capabilities),
        companions.length ? [...extraRows, ...companions.map(({ candidate }) => adoptExtra(candidate))] : extraRows)
    }
    const removeOne = id => {
      const index = rows.findIndex(row => row.id === id)
      if (index >= 0) applyPicked(rows.filter((_, at) => at !== index), extraRows)
      else applyPicked(rows, extraRows.filter(row => row.id !== id))
    }
    const removePicked = ids => {
      // 同名行在选择器里只出现一次，优先移除主目录中的行。
      const own = new Set(rows.map(row => row.id).filter(id => ids.has(id)))
      const extra = new Set([...ids].filter(id => !own.has(id)))
      applyPicked(own.size ? removeModelsById(rows, own) : rows, extra.size ? removeModelsById(extraRows, extra) : extraRows)
    }

    const menuItems = (index) => {
      const model = rows[index]
      const group = groupAt(index)
      const items = []
      if (onSetDefault !== undefined) {
        const saved = typeof model.id === 'string' && savedIds?.has(model.id) === true
        const pending = saved ? defaultPendingFor?.(model) : undefined
        items.push({
          id: 'default', label: pending !== undefined ? app.t(pending) : saved ? app.t('setDefault') : app.t('setDefaultNeedsSave'),
          disabled: disabled || !saved || pending !== undefined || isDefaultModel(model),
        }, { type: 'separator', id: 'sep-default' })
      }
      items.push(
        { id: 'up', label: app.t('moveUp'), disabled: disabled || index === group[0] },
        { id: 'down', label: app.t('moveDown'), disabled: disabled || index === group.at(-1) },
        { id: 'first', label: app.t('moveFirst'), disabled: disabled || index === group[0] },
        { id: 'last', label: app.t('moveLast'), disabled: disabled || index === group.at(-1) },
        { type: 'separator', id: 'sep-remove' },
        { id: 'remove', label: app.t('removeModel'), danger: true, disabled },
      )
      return items
    }
    const selectMenu = (id) => {
      const index = menuIndex
      setMenu(undefined)
      if (index < 0 || disabled) return
      if (id === 'default') onSetDefault?.(rows[index].id, rows[index])
      else if (id === 'up' || id === 'down') {
        const group = groupAt(index)
        const at = group.indexOf(index)
        move(group, at, at + (id === 'up' ? -1 : 1))
      } else if (id === 'first' || id === 'last') {
        const group = groupAt(index)
        move(group, group.indexOf(index), id === 'first' ? 0 : group.length - 1)
      } else if (id === 'remove') removeRow(index)
    }
    /** 右键一行，或聚焦后按菜单键、Shift+F10，都打开这一行的菜单。 */
    const rowMenuProps = index => ({
      onContextMenu: (event) => {
        event.preventDefault()
        setMenu({ key: keys.current[index], x: event.clientX, y: event.clientY })
      },
      onKeyDown: (event) => {
        if (!(event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) return
        event.preventDefault()
        const rect = event.currentTarget.getBoundingClientRect?.()
        setMenu({ key: keys.current[index], x: rect?.left ?? 0, y: rect?.bottom ?? 0 })
      },
    })
    /** 拖动把手：一直看得见；点击打开行菜单，拖动或聚焦后用上下方向键移动。 */
    const handle = (index, idText) => h('button', {
      type: 'button', className: 'dms-iconbtn dms-handle', draggable: !disabled, disabled,
      'aria-label': `${app.t('reorderModel')} ${idText}`, 'aria-description': app.t('reorderModelHelp'), 'aria-keyshortcuts': 'ArrowUp ArrowDown',
      'aria-haspopup': 'menu', 'aria-expanded': menuIndex === index ? 'true' : 'false',
      onClick: (event) => {
        const rect = event.currentTarget?.getBoundingClientRect?.()
        setMenu({ key: keys.current[index], x: rect?.left ?? 0, y: rect?.bottom ?? 0 })
      },
      onDragStart: (event) => {
        event.dataTransfer?.setData?.('application/x-dms-model-order', String(index))
        if (event.dataTransfer !== undefined) event.dataTransfer.effectAllowed = 'move'
        setDrag({ key: keys.current[index] })
        // 拖起来的是整行（把手所在的那一行），不是把手这个小按钮。
        preview.start(event, event.currentTarget?.closest?.('[data-row-key]') ?? undefined)
      },
      onDragEnd: () => {
        preview.clear()
        setDrag(undefined)
      },
      onKeyDown: (event) => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
        event.preventDefault()
        event.stopPropagation()
        const group = groupAt(index)
        const at = group.indexOf(index)
        move(group, at, at + (event.key === 'ArrowUp' ? -1 : 1))
      },
    }, h(ui.IconDragHandleOutlineRegular, { size: 14 }))
    const dropProps = index => ({
      onDragOver: (event) => {
        if (drag === undefined || !sameGroup(drag.from, index)) return
        event.preventDefault()
        if (event.dataTransfer !== undefined) event.dataTransfer.dropEffect = 'move'
        const rect = event.currentTarget.getBoundingClientRect?.()
        const half = rect === undefined || event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
        if (drag.over !== index || drag.half !== half) setDrag({ ...drag, over: index, half })
      },
      onDrop: (event) => {
        if (drag === undefined || !sameGroup(drag.from, index)) return
        event.preventDefault()
        const half = drag.over === index ? drag.half : 'before'
        const group = groupAt(index)
        const at = group.indexOf(drag.from)
        const target = group.indexOf(index) + (half === 'before' ? 0 : 1)
        move(group, at, at < target ? target - 1 : target)
        setDrag(undefined)
      },
      // 指针离开这一行（不是进到它里面的元素）时收起插入线，拖出列表外也不会留着。
      onDragLeave: (event) => {
        if (drag === undefined || drag.over !== index) return
        const next = event.relatedTarget
        if (next != null && typeof event.currentTarget?.contains === 'function' && event.currentTarget.contains(next)) return
        setDrag({ key: drag.key })
      },
      'data-drop': drag !== undefined && drag.over === index && drag.from !== index ? drag.half : undefined,
      'data-dragging': drag?.from === index ? 'true' : undefined,
    })

    const typeLabel = type => type === 'image' ? app.t('inputImage') : type === 'text' ? app.t('inputText') : type
    const sourceText = inherited ? app.t(catalogFollowStatus?.fixed || family === 'deepseek' ? 'modelsInheritedFixed' : 'modelsInherited') : overridePending ? app.t('modelsCustomizedPending') : app.t('modelsCustomized')
    return h(Fragment, null,
      heading !== undefined ? h('div', { className: 'dms-sec' }, h('span', null, heading, ' ', h('span', { className: 'dms-meta' }, headingMeta ?? '')))
        : title ? h('div', { className: 'dms-sec' }, h('span', null, app.t('models'), ' ',
          props.waitingForCatalog ? null : h('span', { className: 'dms-meta' }, [app.t('modelsCount', { count: rows.length }), ...showSource ? [sourceText] : []].join(' · ')))) : null,
      catalogFollowStatus?.fixed === true ? h('div', { className: 'dms-fixed-models' },
        h('p', { className: 'dms-note' }, catalogFollowStatus.messageKey === undefined
          ? app.t(catalogFollowStatus.missing === 0 ? 'fixedModelsNoneMissing' : 'fixedModelsCount', { count: catalogFollowStatus.missing }) : app.t(catalogFollowStatus.messageKey)),
        catalogFollowStatus.retry,
        h(ui.Button, { variant: 'outline', size: 'sm', disabled: disabled || catalogFollowStatus.available !== true || onFollowCatalog === undefined, onClick: onFollowCatalog }, app.t('followCatalog')))
        : null,
      rows.length === 0 && !inherited && showSource ? h('p', { className: 'dms-hint' }, app.t('modelsEmpty')) : null,
      // 外面这层给 AnimatedRows 退场动画的浮层定位（它要求父元素是定位元素）。
      rows.length === 0 ? null : h('div', { className: 'dms-models-wrap' }, h(ui.AnimatedRows, {
        className: 'dms-models', rowKeys: keys.current, ready: true, resetKey: '',
      }, rows.map((model, index) => {
        const types = inputTypesOf(model, family, inputDefaults?.get(model.id))
        const reasons = reasoningIds?.has(model.id) === true || readEfforts(model) !== undefined
        const reasoning = reasoningFor(model)
        const open = expanded.has(keys.current[index])
        const rowFailureKey = failureOfRows?.index === index ? failureOfRows.key : outsideIds?.has(model.id) ? 'modelIdNotInCatalog' : undefined
        const rowFailure = rowFailureKey === undefined ? undefined : app.t(rowFailureKey)
        const rowKey = keys.current[index]
        const idBase = `dms-model-${index}`
        const idText = typeof model.id === 'string' && model.id.length > 0 ? model.id : app.t('modelId')
        const incomplete = modelDataIncomplete(model, catalogIds)
        const isDefault = isDefaultModel(model)
        if (!open) {
          return h('div', { key: rowKey, 'data-row-key': rowKey, className: 'dms-mrow', ...rowMenuProps(index), ...dropProps(index) },
            handle(index, idText),
            h('button', { type: 'button', className: 'dms-model', onClick: () => toggle(index), 'aria-expanded': 'false' },
              h('span', { className: 'dms-main' },
                h('span', { className: 'dms-idline' }, h('span', { className: 'dms-mono' }, idText),
                  isDefault ? h('span', { className: 'dms-tag' }, app.t('defaultModel')) : null),
                protocolOptions !== undefined
                  ? h('span', { className: 'dms-meta' }, [typeof model.name === 'string' && model.name !== model.id ? model.name : undefined, protocolLabel(app, model.__api)].filter(Boolean).join(' · '))
                  : typeof model.name === 'string' && model.name !== model.id ? h('span', { className: 'dms-meta' }, model.name) : null,
                rowFailure === undefined ? null : h('span', { className: 'dms-note dms-err' }, rowFailure)),
              h('span', { className: 'dms-caps' }, types.map(type => h('span', { key: type, className: 'dms-tag' }, typeLabel(type))),
                reasons ? h('span', { className: 'dms-tag' }, app.t('capReasoning')) : null,
                incomplete ? h('span', { className: 'dms-tag' }, app.t('dataIncomplete')) : null),
              h(Chevron)),
            h('button', { type: 'button', className: 'dms-iconbtn', disabled, 'aria-label': `${app.t('removeModel')} ${idText}`, title: app.t('removeModel'), onClick: () => removeRow(index) },
              h(ui.IconCloseOutlineRegular, { size: 14 })))
        }
        return h('div', { key: rowKey, 'data-row-key': rowKey, className: 'dms-module', ...rowMenuProps(index), ...dropProps(index) },
          h('div', { className: 'dms-mtop' },
            handle(index, idText),
            h('button', { type: 'button', className: 'dms-mhead', onClick: () => toggle(index), 'aria-expanded': 'true' },
              h('span', { className: 'dms-idline' }, h('span', { className: 'dms-mono' }, idText),
                isDefault ? h('span', { className: 'dms-tag' }, app.t('defaultModel')) : null,
                incomplete ? h('span', { className: 'dms-tag' }, app.t('dataIncomplete')) : null),
              h(ui.IconChevronDownOutlineRegular, { size: 16, className: 'dms-chev' }))),
          // 目录外的模型：协议是按同类模型推出来的，这里看得见、能改；改了保存时就搬到那种协议的条目里。
          // 用下拉不用分段控件：四种协议名排成一行会把设置页撑宽（隔离 DSH 里 1100 宽时已经超出）。
          protocolOptions === undefined ? null : h('div', { className: 'dms-field' }, h('label', { className: 'dms-label', htmlFor: `${idBase}-api` }, app.t('protocol')),
            h('select', {
              id: `${idBase}-api`, className: 'dms-select dms-select-wide', value: model.__api, disabled, 'aria-label': `${app.t('protocol')} ${idText}`,
              onChange: event => replace(index, { ...model, __api: event.target.value }),
            }, [...protocolOptions].sort().map((api) => {
              // 这种协议的路由被别的条目占着：不可选，写明被谁占着（protocolBlocked 给出文字）。
              const blocked = api === model.__api ? undefined : protocolBlocked?.(api)
              return h('option', { key: api, value: api, disabled: blocked !== undefined }, blocked ?? protocolLabel(app, api))
            }))),
          h('div', { className: 'dms-grid2' },
            h(Field, { id: `${idBase}-name`, label: app.t('modelName') },
              h(TextInput, { id: `${idBase}-name`, value: typeof model.name === 'string' ? model.name : '', placeholder: app.t('modelNamePlaceholder'), disabled, onChange: text => patch(index, { name: text }) })),
            h(Field, { id: `${idBase}-id`, label: app.t('modelId') },
              h(TextInput, { id: `${idBase}-id`, mono: true, value: typeof model.id === 'string' ? model.id : '', disabled, invalid: rowFailureKey?.startsWith('modelId') === true, onChange: text => replace(index, { ...model, id: text }) })),
            CAPACITY_FIELDS.map(field => h(Field, { key: field, id: `${idBase}-${field}`, label: app.t(field) },
              h(TextInput, { id: `${idBase}-${field}`, value: capacityText(model, index, field), placeholder: app.t('capacityPlaceholder'), disabled,
                invalid: Number.isNaN(model[field]), onChange: text => editCapacity(index, field, text) })))),
          h('div', { className: 'dms-field' },
            h('div', { className: 'dms-spread' },
              h('div', { className: 'dms-label' }, app.t('inputTypes')),
              h('button', { type: 'button', className: 'dms-danger', style: { fontSize: '12px' }, disabled, onClick: () => removeRow(index) }, app.t('removeModel'))),
            h('div', { className: 'dms-row' }, ['text', 'image'].map(type => h(ui.Checkbox, {
              key: type, label: typeLabel(type), checked: types.includes(type), disabled: disabled || (types.length === 1 && types.includes(type)),
              onChange: checked => replace(index, withInputTypes(model, family, checked ? [...new Set([...types, type])] : types.filter(item => item !== type))),
            })))),
          reasoning.levels.length > 0
            ? h(ReasoningEditor, { app, model, levels: reasoning.levels, levelsOnly: reasoning.levelsOnly, disabled, idBase, onChange: next => replace(index, next) })
            : null,
          // 推理等级只收某几档（Gemini API）的错，推理等级编辑里已经写了一遍，这里不再重复。
          rowFailure === undefined || (rowFailureKey === 'modelReasoningLevelsOnly' && reasoning.levels.length > 0) ? null
            : h('p', { className: 'dms-note dms-err', role: 'alert' }, rowFailure))
      }))),
      menuIndex < 0 ? null : h(ui.Menu, {
        open: true, anchor: null, anchorPoint: { x: menu.x, y: menu.y }, portal: true, autoFocus: true, contextual: true,
        'aria-label': app.t('rowMenu', { model: rows[menuIndex]?.id ?? '' }),
        items: menuItems(menuIndex), onSelect: selectMenu, onClose: () => setMenu(undefined),
      }),
      picker === undefined ? null : h(ModelPicker, {
        app, picker, setPicker, rows: pickerRows, disabled, onClose: () => setPicker(undefined),
        onAdd: entry => addPicked([entry]), onAddAll: addPicked, onRemove: removeOne,
        onRemoveAll: entries => removePicked(new Set(entries.filter(entry => entry.added).map(entry => entry.id))),
      }),
      h('div', { className: 'dms-row' },
        hideAdd ? null : h(ui.Button, { variant: 'outline', size: 'sm', disabled, onClick: addRow }, app.t('addModel')),
        discover === undefined ? null : h(ui.Button, { variant: 'outline', size: 'sm', disabled: disabled || busy || discoverBlocked !== undefined, onClick: () => { void fetchModels() } }, busy ? app.t('fetching') : app.t('fetchModels')),
        (inherited && !props.resetAvailable) || onReset === undefined ? null : h(ui.Button, { variant: 'ghost', size: 'sm', disabled, onClick: onReset }, app.t(props.resetLabel ?? 'resetModels'))),
      discoverBlocked === undefined || discoverBlocked === '' ? null : h('p', { className: 'dms-hint' }, discoverBlocked),
      failure === undefined ? null : h('p', { className: 'dms-note dms-err', role: 'alert' }, failure))
  }

  // ---- src/client/model-settings/detail.js ----
  /** 提供商详情：API 密钥、检查连接、模型目录、高级设置和删除都在这一页。写入规则照 DSH 内置页：路径操作带 revision，密钥只写。 */

  /** 页头只显示这几种状态：密钥状态、检查结果在页面下面各自的位置显示。 */
  const HEADER_STATUS = new Set(['statusSignedIn', 'statusCatalogError', 'statusCatalogUnread', 'statusUnknown', 'statusNotRunning'])

  /** 标题行只写短状态；配置有误的原因（problems）在标题行下面占满宽度写一次。saved 是保存成功后的一句话。 */
  function DetailHeader({ app, snapshot, row, go, saved, notice, action, problems = [] }) {
    const meta = metaOf(app, row)
    const status = statusOf(app, snapshot, row)
    const keyStatusInField = snapshot.credentialError && status.key === 'statusUnknown'
    const headerStatus = HEADER_STATUS.has(status.key) && !keyStatusInField ? status : undefined
    return h(Fragment, null,
      h(Crumb, { label: app.t('back'), onClick: () => go({ page: 'list' }) }),
      h(HeadRow, { meta, name: meta.name, tags: [meta.tag, row.entry.declared === true ? app.t('customTag') : undefined].filter(Boolean), domain: meta.domain, side: action },
        headerStatus === undefined ? null : h(State, { status: headerStatus })),
      problems.map(text => h('p', { key: text, className: 'dms-note dms-err', role: 'alert' }, text)),
      snapshot.writable ? null : h('p', { className: 'dms-note dms-warn' }, app.t('readOnly')),
      saved === undefined ? null : h('p', { className: 'dms-note dms-ok', role: 'status', 'aria-live': 'polite' }, saved),
      notice === undefined ? null : h('p', { className: `dms-note ${notice.ok ? 'dms-ok' : 'dms-err'}`, role: notice.ok ? 'status' : 'alert', 'aria-live': 'polite' }, notice.text))
  }

  /** DeepSeek 账号：和内置页一样只读，登录、退出在账号菜单里。 */
  function AccountDetail({ app, snapshot, row, go }) {
    const group = snapshot.catalog?.groups.find(candidate => candidate.id === row.entry.provider)
    const defaultModel = snapshot.catalog?.default?.provider === row.entry.provider ? snapshot.catalog.default.model : undefined
    return h(Fragment, null,
      h(DetailHeader, { app, snapshot, row, go }), h(ModelReadFailure, { app, snapshot }),
      h('p', { className: 'dms-hint' }, app.t('accountNote')),
      h('div', { className: 'dms-sec' }, h('span', null, app.t('models'), ' ', h('span', { className: 'dms-meta' }, app.t('modelsCount', { count: group?.models.length ?? 0 })))),
      (group?.models ?? []).map(model => h('div', { key: model.id, className: 'dms-model', style: { cursor: 'default' } },
        h('span', { className: 'dms-main' }, h('span', { className: 'dms-idline' }, h('span', { className: 'dms-mono' }, model.id), model.id === defaultModel ? h('span', { className: 'dms-tag' }, app.t('defaultModel')) : null),
          model.name !== model.id ? h('span', { className: 'dms-meta' }, model.name) : null),
        h('span'), h('span'))))
  }

  const isRecordValue = value => typeof value === 'object' && value !== null && !Array.isArray(value)

  const MODEL_OVERRIDE_FIELDS = {
    contextWindow: 'contextWindow', maxTokens: 'maxTokens', input: 'inputTypes', inputModalities: 'inputTypes',
    reasoningEfforts: 'modelReasoning', name: 'modelName', compat: 'modelCompat',
  }

  function modelOverrideFieldLabel(app, field) {
    return app.t(MODEL_OVERRIDE_FIELDS[field] ?? field)
  }

  function modelOverrideValueText(app, field, value) {
    if (field === 'contextWindow' || field === 'maxTokens') return formatCapacity(value)
    if (field === 'input' || field === 'inputModalities') return (Array.isArray(value) ? value : []).map(item => app.t(item === 'image' ? 'inputImage' : 'inputText')).join(punctuation(app).list)
    if (field === 'reasoningEfforts') return Object.entries(value ?? {}).map(([level, wire]) => level + punctuation(app).colon + (wire === null ? app.t('modelValueDisabled') : wire)).join(punctuation(app).list)
    if (typeof value === 'number') return formatCapacity(value)
    if (typeof value === 'string') return value
    if (typeof value === 'boolean') return app.t(value ? 'modelValueEnabled' : 'modelValueDisabled')
    if (isRecordValue(value)) {
      return Object.entries(value).map(([key, item]) => {
        const label = key.replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
        const display = typeof item === 'boolean' ? app.t(item ? 'modelValueEnabled' : 'modelValueDisabled')
          : Array.isArray(item) ? item.join(punctuation(app).list)
            : isRecordValue(item) ? app.t('followCustomValues', { count: Object.keys(item).length }) : String(item)
        return label + punctuation(app).colon + display
      }).join(punctuation(app).list)
    }
    if (Array.isArray(value)) return value.map(item => typeof item === 'string' || typeof item === 'number' ? item : app.t('modelValueCustom')).join(punctuation(app).list)
    return String(value)
  }

  function PendingModelEditPrompt({ app, pending, promptRef, onCancel, onChoice, onContinue }) {
    const ready = pending.conflicts.every(item => pending.choices[item.key] !== undefined)
    const action = pending.invalid.length > 0 && pending.mergeIds.length > 0 ? 'invalidOverridesMergeRemove'
      : pending.invalid.length > 0 ? 'invalidOverridesRemove' : 'retiredOverrideMergeContinue'
    return h('section', { ref: promptRef, className: 'dms-fold dms-invalid-overrides' },
      pending.invalid.length === 0 ? null : h('p', { className: 'dms-note dms-warn', role: 'status' },
        app.t('invalidOverridesPrompt', { models: pending.invalid.join(punctuation(app).list) })),
      pending.mergeIds.length === 0 ? null : h('p', { className: 'dms-note dms-warn', role: 'status' },
        app.t('retiredOverrideMergePrompt', { models: pending.mergeIds.join(punctuation(app).list) })),
      pending.conflicts.map(item => h('div', { key: item.key, className: 'dms-field' },
        h('label', { className: 'dms-label', htmlFor: 'dms-override-choice-' + item.key },
          app.t('retiredOverrideFieldConflict', { model: item.model, field: modelOverrideFieldLabel(app, item.field) })),
        h('select', {
          id: 'dms-override-choice-' + item.key, className: 'dms-select dms-select-full',
          value: pending.choices[item.key] ?? '',
          'aria-label': app.t('retiredOverrideChoice', { model: item.model, field: modelOverrideFieldLabel(app, item.field) }),
          onChange: event => onChoice(item.key, event.target.value),
        },
        h('option', { value: '', disabled: true }, app.t('retiredOverrideChoicePlaceholder')),
        h('option', { value: 'row' }, app.t('retiredOverrideKeepRow', { value: modelOverrideValueText(app, item.field, item.rowValue) })),
        h('option', { value: 'saved' }, app.t('retiredOverrideKeepSaved', { value: modelOverrideValueText(app, item.field, item.savedValue) }))))),
      h('div', { className: 'dms-row' },
        h(ui.Button, { variant: 'outline', onClick: onCancel }, app.t('cancel')),
        h(ui.Button, { variant: 'outline', disabled: !ready, onClick: onContinue }, app.t(action))))
  }

  /** 恢复摘要突出保留的修改，完整恢复名单按需展开。 */
  function FollowCatalogDialog({ app, plan, onCancel, onConfirm }) {
    const overrides = Object.entries(plan.overrides)
    const invalid = plan.invalid ?? []
    const changes = overrides.reduce((total, [, fields]) => total + Object.keys(fields).length, 0)
    const overrideText = (model, fields) => Object.entries(fields).map(([field, value]) => app.t('followField', {
      model, field: modelOverrideFieldLabel(app, field), value: modelOverrideValueText(app, field, value),
    })).join(punctuation(app).clause)
    return h(ui.Modal, {
      open: true, title: app.t('followCatalogTitle'), closeLabel: app.t('close'), description: app.t('followCatalogDescription'), className: 'dms-cdlg', onClose: onCancel,
      footer: h(Fragment, null,
        h(ui.Button, { variant: 'outline', onClick: onCancel }, app.t('cancel')),
        invalid.length > 0
          ? h(ui.Button, { variant: 'primary', disabled: plan.blocked.length > 0, onClick: () => onConfirm(true) }, app.t('followCatalogRemoveInvalid'))
          : h(ui.Button, { variant: 'primary', disabled: plan.blocked.length > 0, onClick: () => onConfirm(false) }, app.t('followCatalog'))),
    }, h('div', { className: 'dms-follow-body' },
      h('p', { className: 'dms-note' }, app.t('followCatalogSummary', { models: plan.restored.length, changes, order: app.t(plan.orderChanged ? 'followCatalogOrderChanged' : 'followCatalogOrderSame') })),
      overrides.map(([model, fields]) => h('p', { key: model, className: 'dms-note' }, overrideText(model, fields))),
      plan.moved.map(model => h('p', { key: model.id, className: 'dms-note' }, app.t('followCatalogMove', { model: model.id, protocol: protocolLabel(app, model.__api) }))),
      invalid.map(item => h('p', { key: `invalid-${item.id}`, className: 'dms-note dms-err', role: 'alert' }, app.t('followCatalogInvalidOverride', { model: item.id, fields: overrideText(item.id, item.fields) }))),
      plan.blocked.map(item => h('p', { key: item.model, className: 'dms-note dms-err', role: 'alert' }, app.t(item.key, { model: item.model }))),
      plan.restored.length === 0 ? null : h('details', { className: 'dms-follow-group' },
        h('summary', null, app.t('followCatalogRestored', { count: plan.restored.length })),
        h('ul', { className: 'dms-follow-list' }, plan.restored.map(id => h('li', { key: id, className: 'dms-mono' }, id))))))
  }

  /**
   * 目录外的模型实际发往哪里：每种协议一行。原提供商在自定义设置里写了地址时，它和安装包目录的地址都能选，并写明为什么要选；
   * 存着的地址已经不是可选的（例如原提供商删掉了自定义地址）时写出旧地址和保存后的新地址。读不到安装包目录时只写明这件事。
   */
  function CompanionAddresses({ app, provider, providerName, apis, catalogMissing, override, choicesFor, addressFor, storedUrlOf, compatNoteFor, disabled, onChoose }) {
    if (catalogMissing) return h('p', { className: 'dms-note dms-err', role: 'alert' }, app.t('companionCatalogMissing'))
    const split = override !== undefined && apis.some(api => choicesFor(api).length > 1)
    return h('div', { className: 'dms-fold' },
      split ? h('p', { className: 'dms-hint' }, app.t('companionAddressNote', { provider: providerName })) : null,
      apis.map((api) => {
        const choices = choicesFor(api)
        const url = addressFor(api)
        const stored = storedUrlOf(api)
        const id = `dms-companion-url-${provider}-${api}`
        const label = app.t('companionAddress', { protocol: protocolLabel(app, api) })
        return h('div', { key: api, className: 'dms-field' },
          h('label', { className: 'dms-label', htmlFor: id }, label),
          choices.length > 1
            ? h('select', { id, className: 'dms-select dms-select-full', value: url, disabled, 'aria-label': label, onChange: event => onChoose(api, event.target.value) },
              choices.map(choice => h('option', { key: choice, value: choice },
                choice === override ? app.t('companionAddressOverride', { url: choice, provider: providerName }) : app.t('companionAddressCatalog', { url: choice }))))
            : h('span', { className: 'dms-mono dms-idle' }, url ?? '—'),
          stored !== undefined && url !== undefined && stored !== url && !choices.includes(stored)
            ? h('p', { className: 'dms-hint' }, app.t('companionAddressStale', { old: stored, url, provider: providerName })) : null,
          compatNoteFor(api) === undefined ? null : h('p', { className: 'dms-hint' }, compatNoteFor(api)))
      }))
  }

  /** 开关独立于底栏，确认框保留点开时的默认模型和版本。 */
  function ProviderToggle({ app, row, namespace, meta, dirty, busy, setSwitching, selection, readError, onSwitched }) {
    const [confirmation, setConfirmation] = useState()
    const [failure, setFailure] = useState()
    const writing = useRef(false)
    const blocked = dirty || busy || readError === true
    const { provider } = row.entry
    const write = async request => {
      if (blocked || writing.current) return
      writing.current = true
      setSwitching(true)
      setConfirmation(undefined)
      setFailure(undefined)
      try {
        const result = await app.ops.changeProvider(request)
        await app.store.load()
        if (!result.ok) {
          const latest = app.store.getSnapshot().rows.find(item => item.entry.provider === provider)
          const cleanup = request.action === 'enable' && latest?.savedGroup && !latest.disabled
          setFailure({ key: cleanup ? 'providerCleanupFailed' : { conflict: 'providerChanged', models: 'providerModelsGone' }[result.reason] ?? 'providerWriteFailed', models: result.models })
        } else {
          app.store.setCheck(provider, undefined)
          onSwitched(result.removed ?? [])
        }
      } finally {
        writing.current = false
        setSwitching(false)
      }
    }
    const request = { provider, revision: namespace.revision, stamp: row.savedGroup?.stamp }
    const change = next => {
      if (blocked || writing.current) return
      const action = next ? 'enable' : 'disable'
      if (!next && selection) setConfirmation({ ...request, action, confirmedModel: selection.model })
      else void write({ ...request, action })
    }
    const close = () => setConfirmation(undefined)
    const label = app.t('providerEnabled')
    const hint = 'dms-enabled-' + provider
    return h('div', { className: 'dms-enable' },
      h('label', { className: 'dms-label' }, label, h(ui.Switch, {
        label, checked: !row.disabled, disabled: blocked, onChange: change, describedBy: hint,
      })),
      h('span', { id: hint, className: 'dms-hint' }, app.t(readError ? 'providerReadFailed' : dirty ? 'providerDirty' : 'providerEnabledHint')),
      readError ? h('div', null, h('button', { type: 'button', className: 'dms-link', onClick: () => { void app.store.load() } }, app.t('retry')))
        : failure ? h('div', { className: 'dms-row' },
        h('span', { className: 'dms-note dms-err', role: 'alert' }, app.t(failure.key, failure.models && { models: failure.models.join(punctuation(app).list) })),
        failure.key === 'providerCleanupFailed' ? h('button', { type: 'button', className: 'dms-link', disabled: blocked,
          onClick: () => { void write({ ...request, action: 'enable' }) } }, app.t('retry')) : null) : null,
      confirmation ? h(ui.Modal, {
        open: true, title: app.t('providerDisableTitle', { provider: meta.name }), closeLabel: app.t('close'),
        description: app.t('providerDisableDescription', { model: confirmation.confirmedModel }), onClose: close,
        footer: h(Fragment, null,
          h(ui.Button, { variant: 'outline', onClick: close }, app.t('cancel')),
          h(ui.Button, { variant: 'primary', disabled: blocked, onClick: () => { void write(confirmation) } }, app.t('providerDisable'))),
      }) : null)
  }

  function ProviderDetail({ app, snapshot, row, namespace, go, saved }) {
    const schema = app.schema
    const provider = row.entry.provider
    const path = row.entry.settingsPath
    const family = namespace.ns === 'llm-deepseek' ? 'deepseek' : 'pi-ai'
    const declared = row.entry.declared === true
    const meta = metaOf(app, row)
    const stale = snapshot.status !== 'ready'
    const readOnly = stale || !snapshot.writable
    const userOf = (view) => {
      const value = schema.getPath(view.user, path)
      return isRecordValue(value) ? value : undefined
    }
    const [base, setBase] = useState(() => ({ original: userOf(namespace), revision: namespace.revision }))
    const [draft, setDraft] = useState(() => structuredClone(base.original ?? {}))
    const [followCatalogPlan, setFollowCatalogPlan] = useState(undefined)
    const [pendingModelEdit, setPendingModelEdit] = useState(undefined)
    const pendingModelEditRef = useRef(undefined)
    useEffect(() => {
      if (pendingModelEdit !== undefined) pendingModelEditRef.current?.scrollIntoView?.({ block: 'nearest' })
    }, [pendingModelEdit])
    // 密钥的草稿：undefined 没动；字符串是新输入的；清除时记下当时所见的凭据名和修订号。
    const [keyDraft, setKeyDraft, draftVersion] = useCredentialDraft(snapshot, keyRefOf(row))
    const keyDirty = keyDraft !== undefined
    // 换密钥时别的提供商也在用这个凭据名：选 both 两边一起换，only 只给这一家另起凭据名。
    const [replacement, setReplacement] = useState(undefined)
    // 配置已把这一家改点名到新凭据名、但后面的 storeCredential 失败且快照还没重读时记住它，防止切回旧凭据名或再次递增。
    const [committedKeyRef, setCommittedKeyRef] = useState(undefined)
    // ---- 目录外的模型（协议混合的提供商的伴随条目，Provider ID 为 <这一家>--<协议简称>） ----
    // 只认插件自己建的（lib/companion.js 的 ownCompanion）；自定义的提供商不认，手写的同形条目不列出、不改、不跟着删。
    const companionsOf = (view) => {
      if (declared || family !== 'pi-ai') return {}
      const providers = schema.getPath(view.user, ['providers'])
      return Object.fromEntries(Object.entries(isRecordValue(providers) ? providers : {})
        .filter(([route, profile]) => ownCompanion(route, profile, origin => origin === provider) !== undefined))
    }
    /** 伴随条目里的模型摊成一列，每行记着自己的协议（__api）和保存时所在的条目（__from），写配置时都去掉。 */
    const companionRowsOf = companions => Object.entries(companions).flatMap(([route, profile]) =>
      modelDrafts(profile.models).map(model => ({ ...model, __api: parseCompanion(route).api, __from: route })))
    const companionModelOf = ({ __api, __from, ...model }) => model
    const [companionBase, setCompanionBase] = useState(() => companionsOf(namespace))
    const [companionDraft, setCompanionDraft] = useState(() => companionRowsOf(companionBase))
    // 伴随条目的地址这一页里选过的（协议 → 地址）。
    const [companionUrlChoice, setCompanionUrlChoice] = useState({})
    const fallback = schema.getPath(namespace.value, path) ?? {}
    const inheritedProfile = schema.getPath(namespace.base, path) ?? {}
    const urlNow = (draft.baseURL ?? fallback.baseURL ?? row.entry.defaultBaseURL ?? '').trim()
    const catalogOverrides = isRecordValue(inheritedProfile.modelOverrides) ? inheritedProfile.modelOverrides : {}
    // 别处改了这份设置、这一页又没有未保存的修改时，直接换成最新的值。
    useEffect(() => {
      if (followCatalogPlan !== undefined && namespace.revision !== followCatalogPlan.revision) {
        setFollowCatalogPlan(undefined)
        setNotice({ ok: false, text: app.t('followCatalogChanged') })
      }
      if (dirty || namespace.revision === base.revision) return
      const original = userOf(namespace)
      setBase({ original, revision: namespace.revision })
      setDraft(structuredClone(original ?? {}))
      setReplaceMode(undefined)
      setCommittedKeyRef(undefined)
      const companions = companionsOf(namespace)
      setCompanionBase(companions)
      setCompanionDraft(companionRowsOf(companions))
      setCompanionUrlChoice({})
    }, [namespace.revision])

    const [savedHere, setSavedHere] = useState(saved === provider)
    const [removedOverrides, setRemovedOverrides] = useState([])
    const [notice, setNotice] = useState(undefined)
    const catalogProvider = family === 'pi-ai' && !declared
    const [catalogAttempt, setCatalogAttempt] = useState(0)
    const [catalogResult, setCatalogResult] = useState(undefined)
    const catalogFailed = catalogResult === null
    const inherited = catalogResult ?? undefined
    const installedCatalogRows = (inherited ?? []).map(candidate => adoptCandidate(candidate, family, urlNow))
    const catalogBaseRows = catalogRowsWithOverrides(installedCatalogRows, catalogOverrides)
    // 空目录是有效结果。读取中或失败时还不知道原有模型，不能用空列表代替。
    useEffect(() => {
      if (row.disabled || !catalogProvider) return undefined
      let live = true
      setCatalogResult(undefined)
      void app.ops.discoverModels(namespace.ns, { provider }).then(answer => {
        if (!live) return
        setCatalogResult(answer.kind === 'found' && Array.isArray(answer.models) ? answer.models : null)
        // 因为没有读到目录而保存失败的提示，读到以后不再成立。
        if (answer.models?.length > 0) setSaveState(current => current.catalogUnread ? { busy: false } : current)
      }).catch(() => { if (live) setCatalogResult(null) })
      return () => { live = false }
    }, [provider, row.disabled, catalogProvider, catalogAttempt])
    // 协议混合的提供商要知道目录里每个模型的协议、每种协议的地址和兼容开关：宿主端只读安装包目录，不发请求。
    // 读不到也记下来（{ ok: false }）：有伴随条目时要在页面上说，并且不让保存，免得沿用旧地址。
    const [protocolAttempt, setProtocolAttempt] = useState(0)
    const [catalogInfo, setCatalogInfo] = useState(undefined)
    useEffect(() => {
      if (row.disabled || !catalogProvider || app.ops.catalogProtocols === undefined) return undefined
      setCatalogInfo(undefined)
      let live = true
      void app.ops.catalogProtocols(provider)
        .then((answer) => { if (live) setCatalogInfo(answer?.ok === true ? answer : { ok: false }) })
        .catch(() => { if (live) setCatalogInfo({ ok: false }) })
      return () => { live = false }
    }, [provider, row.disabled, catalogProvider, protocolAttempt])
    const effectiveProfile = effectiveModelProfile(inheritedProfile, draft)
    const ownModels = hasFixedModels(draft) ? modelDrafts(draft.models) : undefined
    const fixedModels = hasFixedModels(effectiveProfile)
    const waitingForCatalog = catalogProvider && !fixedModels && inherited === undefined
    // 恢复默认后，已保存的 value 仍含旧列表。按上级配置和当前草稿计算显示与编辑所用的行。
    const rowsNow = declared ? modelDrafts(draft.models ?? fallback.models)
      : family === 'deepseek' || fixedModels ? modelDrafts(effectiveProfile.models) : catalogRowsWithOverrides(catalogBaseRows, draft.modelOverrides)
    // DSH 每次只报第一个不在目录中的型号，这里按目录列出全部。单独修改过的随保存移除；上级配置中的不能在这里移除。
    const configError = configErrorOf(snapshot, row)
    const reportedMissing = missingCatalogModel(configError)
    const inheritedStaleIds = staleOverrideIds(inheritedProfile.modelOverrides, inherited)
    const staleIds = staleOverrideIds(draft.modelOverrides, inherited).filter(id => !inheritedStaleIds.includes(id))
    const removalPending = staleIds.length > 0 && !readOnly
    const catalogEmpty = !catalogFailed && inherited !== undefined && inherited.length === 0
    const inputDefaults = useMemo(() => new Map((inherited ?? []).map(candidate => [candidate.id, candidate.inputModalities])), [inherited])
    const catalogIds = useMemo(() => (family === 'pi-ai' && !declared && inherited !== undefined ? new Set(inherited.map(candidate => candidate.id)) : undefined), [inherited])
    const group = snapshot.catalog?.groups.find(candidate => candidate.id === provider)
    const reasoningIds = useMemo(() => new Set((group?.models ?? []).filter(model => (model.reasoning?.efforts?.length ?? 0) > 0).map(model => model.id)), [group])
    const defaultModel = snapshot.catalog?.default?.provider === provider ? snapshot.catalog.default.model : undefined
    const protocol = draft.api ?? fallback.api
    const rootSchema = useMemo(() => schema.rehydrate(namespace.schema), [namespace.schema])
    // schema 允许的全部档位。目录里的提供商自己的模型沿用目录的档位，不给控件（照官方）。它的目录外模型按行用 schemaLevels：
    // 协议混合时在伴随条目上；只走一种协议时写在这一家自己的模型列表里，按目录那一种协议给档位。
    const schemaLevels = useMemo(() => reasoningLevelsOf(schema, namespace), [namespace.schema])
    const allLevels = declared ? schemaLevels : []
    const reasoning = protocolReasoningLevels(protocol, allLevels)
    // DSH 优先采用线路指定的协议。只有未指定协议且目录混用协议时，目录外模型才需要伴随条目。
    const mixedCatalog = family === 'pi-ai' && !declared && catalogInfo?.ok === true && catalogInfo.mixed === true
    const needsCompanion = mixedCatalog && protocol === undefined
    const catalogApi = catalogInfo?.ok === true && !mixedCatalog ? Object.keys(catalogInfo.protocols ?? {})[0] : undefined
    // 目录外的行按这一家的协议给档位；协议还没读到或读不到时不给控件（Gemini 原生接口只收其中几档，不能先全部放开）。
    const ownProtocol = protocol ?? catalogApi
    const ownReasoning = model => (catalogIds !== undefined && !needsCompanion && !catalogIds.has(model.id)
      ? (ownProtocol === undefined ? { levels: [], levelsOnly: false } : protocolReasoningLevels(ownProtocol, schemaLevels))
      : reasoning)
    const protocols = useMemo(() => declared ? protocolChoicesOf(schema, namespace) : [], [declared, namespace.schema])
    const setField = (key, text) => setDraft((current) => {
      const next = { ...current }
      if (text === undefined || text.trim().length === 0) delete next[key]
      else next[key] = text
      return next
    })

    // ---- API 密钥 ----
    const keyRef = keyRefOf(row)
    const effectiveKeyRef = committedKeyRef ?? keyRef
    // 自己的伴随条目用同一个凭据名，不算「别的提供商在用」：清除、换密钥对两边同时生效。
    const ownRoutes = new Set(row.disabled
      ? row.savedGroup.routes.map(item => item.provider).filter(id => id !== provider)
      : Object.keys(companionsOf(namespace)))
    const notOwnCompanion = route => !ownRoutes.has(route)
    // 伴随条目的路由被别的条目占着（用户手写的、或我们建的被改了显示名）：协议 → 列表上看得到的名字。这种协议不可选，绝不写那个条目。
    const occupied = useMemo(() => {
      if (declared || family !== 'pi-ai') return {}
      const providers = schema.getPath(namespace.value, ['providers'])
      return Object.fromEntries(['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'].flatMap((api) => {
        const route = companionRoute(provider, api)
        if (!isRecordValue(providers) || providers[route] === undefined || ownRoutes.has(route)) return []
        const named = snapshot.rows.find(candidate => candidate.entry.provider === route)
        return [[api, named === undefined ? route : metaOf(app, named).name]]
      }))
    }, [namespace.value, snapshot.rows])
    const configuredRows = snapshot.rows.filter(candidate => candidate.configured === true)
    const otherUsers = ref => credentialUsers(configuredRows, ref, provider).filter(notOwnCompanion)
    const keyView = keyViewOf(row, otherUsers(keyRef))
    if (snapshot.credentialError) keyView.state = 'unknown'
    if (snapshot.providerReadError || snapshot.credentialError || stale) keyView.canClear = false
    const keyRequired = protocolNeedsKey(protocol) || row.apiKeyEnv !== undefined || (row.entry.nativeAuth?.env?.length ?? 0) > 0
    const showKey = needsKey(row) || keyRequired
    const keyText = typeof keyDraft === 'string' ? keyDraft : ''
    const keyValue = keyText.trim()
    const keyFailure = apiKeyFailure(keyText)
    // 存这把新密钥会改到别的提供商也在用的凭据名（点名的，或已配置且按目录环境变量读取的非同源入口）：能改 apiKeyEnv 的命名空间让人选两边一起换或只换这一家，改不了的照旧拦下。
    const canSetKeyRef = namespace.ns === 'llm-pi-ai' || namespace.ns === 'llm-deepseek' || schema.nodeAtPath(rootSchema, [...path, 'apiKeyEnv']) !== undefined
    const replaceSharers = keyValue.length > 0 ? credentialReplaceSharers(snapshot.rows, effectiveKeyRef, row).filter(notOwnCompanion) : []
    const sharing = JSON.stringify([effectiveKeyRef, ...replaceSharers.slice().sort()])
    const replaceMode = replacement?.sharing === sharing ? replacement.mode : undefined
    const setReplaceMode = mode => setReplacement(mode ? { mode, sharing } : undefined)
    const keyTaken = canSetKeyRef ? undefined : keyRefTakenText(app, snapshot, effectiveKeyRef, replaceSharers, 'keyRefTakenSave')
    const replaceWith = canSetKeyRef && replaceSharers.length > 0 ? sharersLabel(app, snapshot, replaceSharers) : undefined
    const separate = useKeyDestination(app, snapshot.rows, effectiveKeyRef, replaceWith !== undefined, !!committedKeyRef && !!keyValue)
    const onlyRef = separate.ref
    const replaceChoice = replaceWith === undefined ? undefined : [
      { value: 'both', label: app.t('keyReplaceBoth'), note: spaced(app.t('keyReplaceBothNote', { provider: replaceWith })) },
      { value: 'only', label: spaced(app.t('keyReplaceOnly', { name: metaOf(app, row).name })), note: spaced(app.t('keyReplaceOnlyNote', { ref: onlyRef, provider: replaceWith })) },
    ]
    const replacePending = separate.blocked || replaceChoice !== undefined && (replaceMode === undefined || (replaceMode === 'only' && separate.pending))
    // 清除后接上的环境变量：目录给的第一个不是登录凭据的名字。
    const envFallback = (row.entry.nativeAuth?.env ?? []).find(name => !/oauth/i.test(name) && name !== keyRef)
    const keyHint = keyHintOf(app, keyView, keyDraft, keyView.state === 'saved' ? envFallback : undefined)
    const clearBlocked = keyView.state === 'saved' && !keyView.canClear && otherUsers(keyRef).length > 0
      ? keyRefTakenText(app, snapshot, keyRef, otherUsers(keyRef), 'keyTakenNoClear') : undefined
    const geminiKeyMissing = protocolNeedsKey(protocol) && keyView.state === 'unset' && keyValue.length === 0

    const protocolBlocked = declared && protocol !== base.original?.api && (geminiKeyMissing || (protocolNeedsKey(protocol) && !!snapshot.credentialError))
    // ---- 检查连接 ----
    const check = snapshot.checks.get(provider)
    const [checking, setChecking] = useState(false)
    // 先用 DSH 模型目录里这一家的模型（检查请求只认这些），目录里没有时才用这一页的模型行。
    const knownIds = group !== undefined && group.models.length > 0
      ? group.models.map(model => model.id)
      : rowsNow.map(model => model.id).filter(id => typeof id === 'string' && id.length > 0)
    const checkModel = pickCheckModel(knownIds, defaultModel)
    const checkVersion = useRef(0)
    useEffect(() => () => { checkVersion.current++ }, [provider, namespace.revision, checkModel, row.checkInput])
    const modelsChanged = JSON.stringify(draft.models) !== JSON.stringify(base.original?.models)
      || JSON.stringify(draft.modelOverrides) !== JSON.stringify(base.original?.modelOverrides)
    const checkChanged = draft.baseURL !== base.original?.baseURL || draft.api !== base.original?.api || modelsChanged
    const runCheck = async () => {
      if (checkBlocked !== undefined) return
      const version = ++checkVersion.current
      if (checkModel === undefined) { app.store.setCheck(provider, { ok: false, reason: 'noModel' }); return }
      setChecking(true)
      try {
        const result = await app.ops.check(provider, checkModel)
        if (version !== checkVersion.current) return
        app.store.setCheck(provider, { ...result, model: result.model ?? checkModel })
      } finally {
        setChecking(false)
      }
    }
    const checkBlocked = stale || snapshot.catalogError || snapshot.credentialError ? ''
      : keyDirty ? app.t('keyCheckPending') : checkChanged ? app.t('checkNeedsSave')
        : keyRequired && keyView.state === 'unset' ? app.t('checkNeedsKey') : undefined

    // ---- 自定义设置、协议、重试策略 ----
    const [customizedOpen, setCustomizedOpen] = useState(false)
    const [protocolMode, setProtocolMode] = useState('auto')
    const baseUrlShown = draft.baseURL ?? ''
    const urlInvalid = baseUrlShown.trim().length > 0 && !isHttpUrl(baseUrlShown.trim())
    const preview = declared && protocol !== undefined ? requestUrlPreview(urlNow, protocol) : undefined
    const retryNode = useMemo(() => schema.nodeAtPath(rootSchema, [...path, 'retryPolicy']), [rootSchema])
    const retryDefaults = retryNode === undefined ? undefined : retryPolicyDefaults(schema, retryNode, schema.getPath(namespace.base, [...path, 'retryPolicy']))
    const retryFailure = retryNode === undefined || retryDefaults === undefined ? undefined
      : retryPolicyFailure(schema, retryNode, draft.retryPolicy, retryDefaults, (key, vars) => app.t(key, vars))

    // ---- 获取可用模型 ----
    // 自定义的提供商：手动选了协议就只问它；自动时先问已保存的协议，问不通再按地址猜的顺序换。
    const probeOrder = protocolMode === 'manual' && protocol !== undefined ? [protocol]
      : [...new Set([...protocol === undefined ? [] : [protocol], ...protocolProbeOrder(urlNow, protocols)])]
    // 自动探测写回的协议是本次请求的结果，只有手选协议才使它作废。
    const discoveryInput = useMemo(() => ({}), [
      provider, namespace.revision, urlNow, protocolMode, protocolMode === 'manual' ? protocol : undefined,
      effectiveKeyRef, keyDraft, row.checkInput,
    ])
    const discover = family !== 'pi-ai' ? undefined
      : !declared ? catalogDiscover(app, namespace.ns, provider, meta.name, needsCompanion ? { ...catalogInfo, occupied } : undefined)
        : endpointDiscover(app, namespace.ns, { provider, baseURL: urlNow, ...keyValue.length > 0 ? { apiKey: keyValue } : {} },
          probeOrder,
          (api) => { if (protocolMode === 'auto' && api !== protocol) setField('api', api) })
    // 自定义的提供商：要清除密钥时不能拿它去问；Gemini API 没有密钥时问也是被拒。
    // 目录里的提供商由宿主端用已保存的密钥和地址去问：密钥或 API 地址有没保存的改动时，问出来的和页面上的对不上，先保存再问（和检查连接一样）。
    const savedUrlChanged = (draft.baseURL ?? '') !== (base.original?.baseURL ?? '')
    const discoverNeedsSave = !declared && (keyValue.length > 0 || savedUrlChanged)
    const discoverBlocked = stale || (snapshot.credentialError && !keyValue) ? '' : keyDraft !== undefined && typeof keyDraft === 'object' ? app.t('keyRemovePending')
      : declared && !isHttpUrl(urlNow) ? app.t('customBaseUrlInvalid')
        : discoverNeedsSave ? app.t('fetchNeedsSave')
        : geminiKeyMissing && declared ? '' : undefined

    // 伴随条目的显示名 = 这一家的名字接协议名，对话的模型选择器里就显示它。
    const companionNameFor = api => app.t('companionName', { provider: meta.name, protocol: protocolLabel(app, api) })
    const catalogProtocols = catalogInfo?.ok === true ? catalogInfo.protocols ?? {} : undefined
    const textValue = value => (typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined)
    // 原提供商的自定义地址：用户层写的优先，其次是组合层（预设、bundle）给这一家写的；DSH 的 request.baseURL 就是这两层合起来的值。
    const overrideOf = profile => textValue(profile.baseURL) ?? textValue(inheritedProfile.baseURL)
    const storedUrlOf = api => companionBase[companionRoute(provider, api)]?.baseURL
    /** 这种协议的伴随条目能用的地址：原提供商的自定义地址、目录里这种协议的地址（lib/companion.js 的 addressChoices）。目录没读到时不给。 */
    const choicesFor = (api, profile) => (catalogProtocols === undefined ? [] : addressChoices(overrideOf(profile), catalogProtocols[api]?.base))
    /**
     * 这种协议的伴随条目该用的地址：这一页选过的优先；存着的正是保存时的默认地址（第一个可选地址）就跟着现在的默认走，
     * 例如在这一页给原提供商写上自定义地址时一起换过去；用户选过另一个的，还在可选范围里就保留，否则换成第一个（settledAddress）。
     */
    const addressFor = (api, profile) => {
      if (catalogProtocols === undefined) return undefined
      const choices = choicesFor(api, profile)
      if (companionUrlChoice[api] !== undefined) return settledAddress(companionUrlChoice[api], choices)
      const stored = storedUrlOf(api)
      return stored !== undefined && stored === choicesFor(api, base.original ?? {})[0] ? choices[0] : settledAddress(stored, choices)
    }
    const companionApis = [...new Set(companionDraft.map(model => model.__api))].sort()
    // 协议下拉里能选的：目录里能用的协议（地址统一、不要专用请求头）。
    const companionOptions = [...new Set([...Object.keys(catalogProtocols ?? {}), ...companionApis])]
    /** 只有同一协议内的顺序会写回配置。检查待保存的修改时也按协议比较。 */
    const modelsByApi = rows => {
      const wanted = {}
      for (const model of rows) (wanted[model.__api] ??= []).push(companionModelOf(model))
      return wanted
    }
    const companionWanted = modelsByApi(companionDraft)
    /** 写入时每种协议的地址和兼容开关；没有地址的协议不给（这时不让保存）。 */
    const companionEntriesFor = profile => Object.fromEntries(companionApis.flatMap((api) => {
      const url = addressFor(api, profile)
      return url === undefined ? [] : [[api, { baseURL: url, compat: catalogProtocols?.[api]?.compat ?? {} }]]
    }))
    const addressChanged = companionApis.some(api => storedUrlOf(api) !== undefined && addressFor(api, draft) !== undefined && addressFor(api, draft) !== storedUrlOf(api))
    // 兼容开关：条目里存的和现在的目录算出来的不一样（目录升级过、或早先建的没带）时计入待保存，保存时整份换成目录的。
    const sortedJson = value => JSON.stringify(Object.fromEntries(Object.entries(isRecordValue(value) ? value : {}).sort(([a], [b]) => a.localeCompare(b))))
    const compatStale = api => catalogProtocols?.[api] !== undefined && companionBase[companionRoute(provider, api)] !== undefined
      && sortedJson(companionBase[companionRoute(provider, api)].compat) !== sortedJson(catalogProtocols[api].compat)
    const compatText = compat => (Object.keys(compat).length === 0 ? app.t('compatNone') : Object.entries(compat).map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`).join(', '))
    const companionModelsChanged = sortedJson(companionWanted) !== sortedJson(modelsByApi(companionRowsOf(companionBase)))
    const companionDirty = addressChanged || companionApis.some(compatStale) || companionModelsChanged
    const dirty = JSON.stringify(draft) !== JSON.stringify(base.original ?? {}) || keyDirty || companionDirty
    const companionsInvolved = Object.keys(companionBase).length > 0 || companionDraft.length > 0
    // 有伴随条目时，目录读不到（或还在读）就不让保存：凭据名、地址都要按目录核对，不能只改一半。
    const companionBlock = !companionsInvolved ? undefined
      : catalogInfo === undefined ? ''
        : catalogInfo.ok !== true ? app.t('companionCatalogMissing')
          : companionApis.filter(api => occupied[api] !== undefined).map(api => app.t('companionOccupied', { protocol: protocolLabel(app, api), name: occupied[api] }))[0]
            ?? companionApis.filter(api => addressFor(api, draft) === undefined).map(api => app.t('companionNoAddress', { protocol: protocolLabel(app, api) }))[0]
    // 伴随条目可以使用不同协议，推理等级需要逐行校验。
    const companionReasoning = model => protocolReasoningLevels(model.__api, schemaLevels)
    const validateCompanions = rows => validateModels(rows.map(companionModelOf)) ?? validateReasoningByRow(rows, companionReasoning)
    const companionFailure = validateCompanions(companionDraft)
    const catalogModelIds = new Set(mixedCatalog ? (catalogInfo.models ?? []).map(model => model.id) : [])
    // 新加的一行先用获取列表时用的协议（LISTING_API），它不能用或被别的条目占着时用第一个能用的；一种都没有时不给加。
    const addableApis = Object.keys(catalogProtocols ?? {}).filter(api => occupied[api] === undefined).sort()
    const newCompanionApi = addableApis.includes(LISTING_API) ? LISTING_API : addableApis[0]
    const strayIds = new Set(modelDrafts(effectiveProfile.models).map(model => model.id).filter(id => typeof id === 'string' && id.length > 0
      && (needsCompanion ? !catalogModelIds.has(id) : catalogInfo?.ok === false && reportedMissing?.field === 'models' && reportedMissing.id === id)))
    const onlyStrays = strayIds.size > 0 && rowsNow.every(model => strayIds.has(model.id))
    // 目录外的模型里填了安装包目录本来就有的 ID：能保存，只是重复了，提示改用「获取可用模型」加进这一家的目录。
    const catalogDuplicate = mixedCatalog ? companionDraft.find(model => typeof model.id === 'string' && catalogModelIds.has(model.id)) : undefined
    // 默认模型按「条目 + 模型 ID」认；协议改了还没保存时不能设为默认（条目还没建）。
    const savedDefault = snapshot.catalog?.default
    const isCompanionDefault = model => model.__from !== undefined && savedDefault?.provider === model.__from && savedDefault?.model === model.id
    const companionDefaultPending = model => (model.__from !== undefined && parseCompanion(model.__from)?.api !== model.__api ? 'setDefaultProtocolPending' : undefined)
    // 默认模型还在这一家已经删掉的伴随条目下（例如上次搬默认没成功），而这个模型现在在另一个条目里：写明，能一键改过去。
    // 只在默认模型指向的条目在配置里确实不存在时才算：手写的同形条目、被改了显示名的条目还在，默认设在那里是用户自己的选择。
    const providersNow = schema.getPath(namespace.value, ['providers'])
    const defaultRouteGone = savedDefault !== undefined && !(isRecordValue(providersNow) && providersNow[savedDefault.provider] !== undefined)
    const danglingDefault = !defaultRouteGone || parseCompanion(savedDefault.provider)?.origin !== provider ? undefined
      : companionRowsOf(companionBase).find(model => model.id === savedDefault.model)
    /** 把默认模型改到它现在所在的条目；成功、失败都写在页头。 */
    const moveDefault = async (model, route) => {
      const moved = await app.ops.setDefaultModel(route, model)
      if (moved.ok === true) {
        await app.store.load()
        setNotice({ ok: true, text: app.t('defaultMoved', { model, name: companionNameFor(parseCompanion(route).api) }) })
        return
      }
      const reason = app.t(`default${['notSavable', 'unknownModel'].includes(moved.reason) ? moved.reason : 'other'}`, { message: moved.message ?? '' })
      setNotice({ ok: false, text: app.t('defaultMoveFailed', { model, reason }) })
    }

    // ---- 设为默认模型 ----
    // 目录线路的 models 为空时仍提供整个安装目录。可设默认的 ID 只从已保存的配置和目录取。
    const savedModels = family === 'pi-ai' && !declared && !hasFixedModels(fallback) ? inherited : fallback.models
    const savedIds = useMemo(() => new Set(modelDrafts(savedModels).map(model => model.id)), [savedModels])
    const setDefault = async (model, route = provider) => {
      setNotice(undefined)
      const result = await app.ops.setDefaultModel(route, model)
      if (result.ok === true) {
        await app.store.load()
        setNotice({ ok: true, text: app.t('defaultSaved', { model }) })
        return
      }
      const reason = app.t(`default${['notSavable', 'unknownModel'].includes(result.reason) ? result.reason : 'other'}`, { message: result.message ?? '' })
      setNotice({ ok: false, text: app.t('defaultFailed', { reason }) })
    }

    // ---- 保存 ----
    const [saveState, setSaveState] = useState({ busy: false })
    const validateOwn = rows => validateModels(rows) ?? (catalogIds !== undefined ? validateReasoningByRow(rows, ownReasoning)
      : allLevels.length > 0 ? validateReasoningEfforts(rows, reasoning.levelsOnly ? reasoning.levels : undefined) : undefined)
    const modelFailure = validateOwn(rowsNow)
    /** 区分混合目录无法推断协议、没有读到目录因而未能移除失效的修改、自定义线路未指定协议，其他错误保留原文。 */
    const saveFailedText = (message) => {
      const missing = missingCatalogModel(message)
      if (missing?.field === 'models') return app.t('saveNeedsApi', { model: missing.id, provider: meta.name })
      if (missing !== undefined && !inheritedStaleIds.includes(missing.id)) return app.t('saveOverridesMissing', { model: missing.id })
      const missingApi = /model "([^"]+)" needs an api/.exec(message)
      return missingApi ? app.t('saveRouteNeedsApi', { model: missingApi[1], provider: meta.name }) : app.t('saveFailed', { message })
    }
    const canClearKey = (ref, revision) => {
      const latest = app.store.getSnapshot()
      const fresh = latest.namespaces.get(namespace.ns)
      if (!credentialSnapshotReady(latest) || fresh?.revision !== revision) return false
      const target = latest.rows.find(item => item.entry.provider === provider && item.configured)
      if (!target) return false
      const companions = companionsOf(fresh)
      const users = credentialUsers(latest.rows.filter(item => item.configured), ref, provider)
        .filter(route => !Object.hasOwn(companions, route))
      const view = keyViewOf(target, users)
      return view.canClear && view.ref === ref
    }
    const keyConflict = applied => setSaveState({ conflict: true, error: app.t(applied ? 'keyChangedAfterSave' : 'keyChanged') })
    const save = async () => {
      if (readOnly || replacePending || protocolBlocked || keyReadBlocked || modelWriteBlocked || strayIds.size > 0 || pendingModelEdit !== undefined) return
      if (modelFailure !== undefined) { setSaveState({ error: app.t('modelRowFailure', { index: modelFailure.index + 1, message: app.t(modelFailure.key) }) }); return }
      if (companionFailure !== undefined) { setSaveState({ error: app.t('modelRowFailure', { index: companionFailure.index + 1, message: app.t(companionFailure.key) }) }); return }
      if (companionBlock !== undefined) { setSaveState({ error: companionBlock }); return }
      if (urlInvalid) { setSaveState({ error: app.t('customBaseUrlInvalid') }); return }
      if (retryFailure !== undefined) { setSaveState({ error: retryFailure.message }); return }
      const removing = typeof keyDraft === 'object' && keyDraft !== null
      // 清除目录里的提供商存的派生凭据时，一并去掉配置里点名它的 apiKeyEnv，让它回到原生认证（照官方 rc.2 ProviderEditor.tsx:248-249）。
      const clearsDerivedRef = removing && family === 'pi-ai' && !declared && row.entry.nativeAuth !== undefined && draft.apiKeyEnv === deriveKeyRef(provider)
      const kept = withoutOverrides(draft, staleIds)
      let next = clearsDerivedRef ? Object.fromEntries(Object.entries(kept).filter(([key]) => key !== 'apiKeyEnv')) : kept
      // 只换这一家：配置改点名另起的凭据名，新密钥存到它下面；写配置以后快照可能重读或尚未重读，成功后再记住它。
      const keyTarget = separate.replacement ?? (replaceChoice !== undefined && replaceMode === 'only' ? onlyRef : effectiveKeyRef)
      if (keyTarget !== effectiveKeyRef) next = { ...next, apiKeyEnv: keyTarget }
      const modelProblem = family === 'pi-ai' ? modelProfileProblem(next, inheritedProfile) : undefined
      if (modelProblem !== undefined) { setSaveState({ error: app.t(modelProblem) }); return }
      // pi-ai 的配置只在要存 key 时才点名派生的凭据名，否则保留提供商自己的认证方式。
      if (family === 'pi-ai' && keyValue.length > 0 && row.apiKeyEnv === undefined && next.apiKeyEnv === undefined) next = { ...next, apiKeyEnv: effectiveKeyRef }
      if (path.length === 0) {
        const node = schema.nodeAtPath(rootSchema, [])
        const problem = node === undefined ? undefined : schema.validate(node, next)
        if (problem !== undefined) { setSaveState({ error: problem }); return }
      }
      setSaveState({ busy: true })
      setRemovedOverrides([])
      let writeView = namespace, writeRevision = base.revision
      const version = removing || (keyValue && !committedKeyRef && keyTarget === effectiveKeyRef) ? draftVersion : undefined
      if (keyValue || removing) {
        await app.store.load({ credentialRef: version?.ref })
        const read = app.store.getSnapshot()
        if (read.providerReadError || read.credentialError || read.status !== 'ready' || (read.catalogError && writingModels)) {
          setSaveState({ busy: false })
          return
        }
        if (version && (version.ref !== keyTarget || credentialChanged(read, version))) return keyConflict(keyDraft?.committed)
      }
      if (keyValue) {
        const latest = app.store.getSnapshot()
        const fresh = latest.namespaces.get(namespace.ns)
        const target = latest.rows.find(item => item.entry.provider === provider)
        const companions = fresh && companionsOf(fresh)
        const users = target && companions && credentialReplaceSharers(latest.rows, effectiveKeyRef, target)
          .filter(route => !Object.hasOwn(companions, route)).sort()
        if (!credentialSnapshotReady(latest) || !users
          || keyRefOf(target) !== effectiveKeyRef || target.entry.settingsNs !== namespace.ns
          || JSON.stringify(target.entry.settingsPath) !== JSON.stringify(path)
          || effectiveKeyRef !== (base.original?.apiKeyEnv ?? inheritedProfile.apiKeyEnv ?? deriveKeyRef(provider))
          || (!committedKeyRef && fresh.revision !== base.revision)) {
          setSaveState({ conflict: true })
          return
        }
        if (JSON.stringify([effectiveKeyRef, ...users]) !== sharing) {
          setReplaceMode(undefined)
          setSaveState(committedKeyRef ? { error: app.t('conflict') } : { conflict: true })
          return
        }
        if (committedKeyRef) {
          // 可接受别家的修订，但不能把旧的本家草稿写到被改过的配置或伴随条目上。
          if (!target.configured || JSON.stringify(userOf(fresh)) !== JSON.stringify(base.original)
            || JSON.stringify(companions) !== JSON.stringify(companionBase)) {
            setSaveState({ conflict: true })
            return
          }
          if (keyTarget === committedKeyRef && target.credential?.configured) {
            separate.markTaken()
            setSaveState({ error: app.t('keyProbeFailed') })
            return
          }
          writeView = fresh
          writeRevision = fresh.revision
        }
      }
      if (removing) {
        if (base.revision !== keyDraft.revision || !canClearKey(keyDraft.ref, keyDraft.revision)) {
          setSaveState({ conflict: true })
          return
        }
      }
      // 原提供商和伴随条目的修改在同一次写入里完成；凭据名、地址变了，伴随条目同一次跟着改。
      let companionRef = companionKeyRef(provider, next, row.entry.nativeAuth?.env)
      if (companionsInvolved && !next.apiKeyEnv && !removing) {
        const refs = [...new Set([deriveKeyRef(provider), ...(row.entry.nativeAuth?.env ?? []).filter(ref => /_API_KEY$/.test(ref))])]
        const answer = await app.ops.describeCredentials?.(refs)
        if (answer && !answer.ok) { setSaveState({ error: app.t('keyProbeFailed') }); return }
        companionRef = refs.find(ref => answer?.value?.[ref]?.configured === true) ?? catalogInfo?.keyRef ?? companionRef
      }
      const companionOps = !companionsInvolved ? [] : companionPlan({
        origin: provider, current: companionBase, wanted: companionWanted,
        keyRef: companionRef, entries: companionEntriesFor(next), nameFor: companionNameFor,
        taken: Object.keys(occupied).map(api => companionRoute(provider, api)),
      })
      // 默认模型在伴随条目里、这次换了协议：写入后把默认改到新条目（DSH 不会自己跟过去，会留在已经删掉的条目上）。
      const movedDefault = savedDefault === undefined ? undefined
        : companionDraft.find(model => model.__from === savedDefault.provider && model.id === savedDefault.model && parseCompanion(model.__from)?.api !== model.__api)
      const ownOps = family === 'pi-ai' && !declared ? modelProfileOps(path, base.original, next, pathOps) : pathOps(path, base.original, next)
      const ops = [...ownOps, ...companionOps]
      const binding = {
        provider, ns: namespace.ns, path, version, changed: app.t(ops.length ? 'keyWriteChanged' : 'conflict'),
        users: JSON.stringify(keyTarget === effectiveKeyRef ? replaceSharers.slice().sort() : []),
        usersOf: (rows, current, view) => {
          const companions = companionsOf(view)
          return credentialReplaceSharers(rows, keyTarget, current).filter(id => !Object.hasOwn(companions, id))
        },
      }
      // 撤回时恢复写入前的配置，但不写回其中失效的修改，否则 DSH 会拒绝撤回。按写入前的配置判断，草稿可能已经改过。
      const undoStale = staleOverrideIds(userOf(writeView)?.modelOverrides, inherited)
      const newKey = keyTarget !== effectiveKeyRef ? {
        binding,
        ref: keyTarget, value: keyValue,
        refresh: revision => {
          if (revision !== undefined) {
            setBase(current => ({ original: withoutOverrides(current.original, undoStale), revision }))
            setDraft(current => withoutOverrides(current, undoStale))
            setRemovedOverrides(undoStale)
          }
          separate.refresh()
        },
      } : undefined
      let keyError
      let savedRevision = writeRevision
      if (ops.length > 0) {
        const undoView = undoStale.length === 0 ? writeView
          : { ...writeView, user: { ...writeView.user, providers: { ...writeView.user.providers, [provider]: withoutOverrides(userOf(writeView), undoStale) } } }
        const written = await writeProviderSettings(app, undoView, ops, writeRevision, newKey)
        keyError = written.keyError
        if (written.kind === 'conflict') { setSaveState({ conflict: true }); return }
        if (written.kind !== 'written') {
          setSaveState({ error: saveFailedText(written.message), catalogUnread: missingCatalogModel(written.message)?.field === 'modelOverrides' })
          return
        }
        savedRevision = written.view.revision
        setRemovedOverrides(staleIds)
        if (removing) setKeyDraft({ ...keyDraft, revision: written.view.revision, committed: true })
        if (checkChanged) {
          checkVersion.current++
          app.store.setCheck(provider, undefined)
        }
        // 写进去了：页头那条「保存后写入」的提示不再属实。没写成功时草稿还带着这些改动，提示留着。
        setNotice(undefined)
        if (keyTarget !== effectiveKeyRef) setCommittedKeyRef(keyTarget)
        const original = userOf(written.view)
        setBase({ original, revision: written.view.revision })
        setDraft(structuredClone(original ?? {}))
        if (companionOps.length > 0) {
          const companions = companionsOf(written.view)
          setCompanionBase(companions)
          setCompanionDraft(companionRowsOf(companions))
          setCompanionUrlChoice({})
        }
        // 配置写好了就搬默认，不等后面存密钥：存密钥失败时默认也已经跟过去；搬没成功时页头写明，页面上还留着「改过去」可以再点。
        if (movedDefault !== undefined) {
          await app.store.load()
          await moveDefault(movedDefault.id, companionRoute(provider, movedDefault.__api))
        }
      }
      if (removing) {
        const committed = ops.length > 0 || keyDraft.committed
        const removed = await removeCheckedCredential(app, version, () => canClearKey(keyDraft.ref, savedRevision))
        if (removed === keyChanged) return keyConflict(committed)
        if (removed === keyUseChanged) {
          if (!credentialSnapshotReady(app.store.getSnapshot())) {
            setSaveState({ error: committed ? app.t('keyRemoveApplied', { message: '' }).trim() : undefined })
          } else setSaveState({ conflict: true, error: app.t(committed ? 'keyRemoveChanged' : 'conflict') })
          return
        }
        if (removed !== undefined) {
          setSaveState({ error: app.t(committed ? 'keyRemoveApplied' : 'saveFailed', { message: removed }) })
          return
        }
      }
      if (keyValue.length > 0) {
        const stored = newKey ? keyError : await app.ops.storeCredential(keyTarget, keyValue, { binding, revision: savedRevision, createOnly: replaceMode === 'only' || committedKeyRef !== undefined, unavailable: app.t('keyProbeFailed') })
        if (stored === keyChanged) return keyConflict(ops.length > 0)
        if (stored !== undefined) { setSaveState({ error: app.t('saveFailed', { message: stored }) }); return }
      }
      if (keyDirty && !checkChanged) {
        checkVersion.current++
        app.store.setCheck(provider, undefined)
      }
      setKeyDraft(undefined)
      setReplaceMode(undefined)
      setCommittedKeyRef(undefined)
      setSaveState({ busy: false })
      setSavedHere(true)
      await app.store.load()
    }
    const resetDraft = (fresh) => {
      const original = fresh ? userOf(fresh) : base.original
      const companions = fresh ? companionsOf(fresh) : companionBase
      if (fresh) {
        setBase({ original, revision: fresh.revision })
        setCompanionBase(companions)
      }
      setNotice(undefined)
      setRemovedOverrides([])
      setDraft(structuredClone(original ?? {}))
      setKeyDraft(undefined)
      setReplaceMode(undefined)
      setCommittedKeyRef(undefined)
      setCompanionDraft(companionRowsOf(companions))
      setCompanionUrlChoice({})
      setPendingModelEdit(undefined)
      setFollowCatalogPlan(undefined)
      setSaveState({ busy: false })
    }
    const reload = async () => {
      if (busy) return
      setSaveState({ conflict: true, reloading: true })
      await app.store.load()
      const latest = app.store.getSnapshot()
      const fresh = latest.namespaces.get(namespace.ns)
      if (latest.status !== 'ready' || !fresh || latest.providerReadError || latest.credentialError || latest.catalogError) {
        setSaveState({ conflict: true, error: app.t('reloadFailed') })
        return
      }
      resetDraft(fresh)
    }
    const cancel = () => {
      if (keyDraft?.committed) void app.store.load()
      resetDraft(namespace.revision > base.revision ? namespace : undefined)
    }

    // ---- 删除 ----
    // 只有凭据名由本提供商派生、已配置且可写、且没有其他提供商共用时，删配置后才顺手清凭据。
    const removableCredentialRefOf = (rows, targetRow) => {
      if (targetRow?.apiKeyEnv !== deriveKeyRef(provider)) return undefined
      if (targetRow.credential?.configured !== true || targetRow.credential.writable !== true) return undefined
      const sharers = credentialUsers(rows.filter(candidate => candidate.configured === true), targetRow.apiKeyEnv, provider).filter(notOwnCompanion)
      return sharers.length === 0 ? targetRow.apiKeyEnv : undefined
    }
    const credentialRef = credentialSnapshotReady(snapshot) ? removableCredentialRefOf(snapshot.rows, row) : undefined
    const deleteTarget = (view, candidate) => JSON.stringify([
      candidate.entry.settingsNs, candidate.entry.settingsPath, candidate.apiKeyEnv, candidate.disabled, candidate.savedGroup?.stamp,
      userOf(view), schema.getPath(view.value, path), companionsOf(view),
    ])
    const [deletePlan, setDeletePlan] = useState()
    const confirmed = deletePlan ?? { credentialRef, ownRoutes, target: deleteTarget(namespace, row),
      version: credentialRef && credentialVersionOf(snapshot, credentialRef) }
    const [deleting, setDeleting] = useState(false)
    const [deleteError, setDeleteError] = useState(undefined)
    const confirmDelete = async () => {
      setDeleting(true)
      setDeleteError(undefined)
      try {
        // 连同伴随条目一起删，同一次写入。按最新的配置找（这一页有未保存的修改时，页面上的那份不随别处的修改刷新），带上它的 revision。
        await app.store.load({ credentialRef: confirmed.credentialRef })
        const latest = app.store.getSnapshot()
        const fresh = latest.namespaces.get(namespace.ns)
        if (latest.status !== 'ready' || !latest.writable || !fresh) { setDeleteError(app.t('conflict')); return }
        const freshRows = latest.rows ?? []
        const freshRow = freshRows.find(candidate => candidate.entry.provider === provider)
        // 重新读配置后按最新快照复核共享者；确认框打开期间可能已有新提供商共用了同一把凭据。
        if (!freshRow?.removable || confirmed.target !== deleteTarget(fresh, freshRow)) { setDeleteError(app.t('conflict')); return }
        const companions = freshRow.disabled ? [...ownRoutes] : Object.keys(companionsOf(fresh))
        const sameCompanions = companions.length === confirmed.ownRoutes.size && companions.every(route => confirmed.ownRoutes.has(route))
        const freshCredentialRef = sameCompanions && credentialSnapshotReady(latest) &&
          confirmed.credentialRef === removableCredentialRefOf(freshRows, freshRow) ? confirmed.credentialRef : undefined
        if (freshCredentialRef && credentialChanged(latest, confirmed.version)) { setDeleteError(app.t('keyChangedDelete')); return }
        // 先写配置，成功后才删凭据：写配置冲突或失败时，凭据原样留着。
        // 两边同时有值时先清理副本，否则删除生效配置后提供商会重新出现在停用列表。
        if (freshRow.savedGroup) {
          const result = await app.ops.changeProvider({ provider, action: freshRow.disabled ? 'delete' : 'enable',
            revision: fresh.revision, stamp: freshRow.savedGroup.stamp })
          if (!result.ok) { setDeleteError(app.t(result.reason === 'conflict' ? 'providerChanged' : 'providerWriteFailed')); return }
        }
        const written = freshRow.disabled ? { kind: 'written', view: fresh }
          : await app.ops.writeSettings(namespace.ns, [{ op: 'unset', path: [...path] }, ...companions.map(route => ({ op: 'unset', path: ['providers', route] }))], fresh.revision)
        if (written.kind === 'conflict') { setDeleteError(app.t('conflict')); return }
        if (written.kind !== 'written') { setDeleteError(written.message); return }
        if (freshCredentialRef !== undefined) {
          const result = await removeCheckedCredential(app, confirmed.version, after =>
            after.namespaces.get(namespace.ns)?.revision === written.view.revision
            && credentialUsers(after.rows.filter(r => r.configured), freshCredentialRef).length === 0)
          const removed = result === keyChanged ? app.t('keyChangedKept') : result === keyUseChanged ? app.t('conflict') : result
          // 配置已经删了，这一页的提供商可能已经不在（自定义的提供商）：回到列表页，带着这条提示，写明留下的凭据名。
          if (removed !== undefined) {
            app.store.setCheck(provider, undefined)
            await app.store.load()
            go({ page: 'list', notice: app.t('deleteCredentialLeft', { ref: freshCredentialRef, message: removed }) })
            return
          }
        }
        app.store.setCheck(provider, undefined)
        await app.store.load()
        go({ page: 'list' })
      } finally {
        setDeleting(false)
      }
    }

    const [switching, setSwitching] = useState(false)
    const busy = saveState.busy === true || saveState.reloading === true || deleting || switching
    const keyReadBlocked = keyDirty && !credentialSnapshotReady(snapshot)
    const writingModels = companionModelsChanged || modelsChanged || removalPending
    const modelWriteBlocked = (waitingForCatalog || !!snapshot.catalogError) && writingModels
    const blockedSave = busy || readOnly || modelWriteBlocked || keyReadBlocked || protocolBlocked || saveState.conflict === true || urlInvalid || keyFailure !== undefined || keyTaken !== undefined || replacePending
      || retryFailure !== undefined || modelFailure !== undefined || strayIds.size > 0 || companionFailure !== undefined || companionBlock !== undefined
      || pendingModelEdit !== undefined
    // 输入新密钥时，选项已经说了谁也在用这个凭据名，不再挂「不能在这里清除」。
    const keyError = keyFailure !== undefined ? app.t(keyFailure) : keyTaken ?? (replaceChoice === undefined ? clearBlocked : undefined)
    const shownHint = keyError !== undefined ? { text: keyError, tone: keyFailure !== undefined || keyTaken !== undefined ? 'err' : 'hint' }
      : geminiKeyMissing ? { text: app.t('protocolNeedsKey'), tone: 'hint' } : replaceChoice !== undefined ? undefined : keyHint
    // ---- 更新能力数据（入口 B）：只列这一家要改的行；确认后只改本页草稿，由底栏「保存」写入 ----
    // 伴随模型按各自的协议和地址收窄能力。目录未返回时，已有条目仍按保存的地址比较。
    const companionEndpoint = api => addressFor(api, draft) ?? storedUrlOf(api)
    const companionEndpoints = companionDraft.map(model => companionEndpoint(model.__api))
    const capabilityTargets = () => ({
      list: [
        { provider, revision: base.revision, name: meta.name, meta, tags: [meta.tag, declared ? app.t('customTag') : undefined].filter(Boolean), rows: rowsNow, endpoint: urlNow, family, levelsFor: ownReasoning, own: true },
        ...companionDraft.length === 0 ? [] : [{
          provider: `${provider}--outside`, revision: base.revision, name: app.t('companionModels'), meta, tags: [], rows: companionDraft, endpoints: companionEndpoints, family: 'pi-ai', levelsFor: companionReasoning,
        }],
      ],
      unreadable: [],
    })
    const applyCapabilityPlan = (plan) => {
      if (waitingForCatalog) return { conflict: true }
      for (const { target, changes } of plan.groups) {
        const current = target.own ? rowsNow : companionDraft
        const endpointChanged = target.own ? target.endpoint !== urlNow : JSON.stringify(target.endpoints) !== JSON.stringify(companionEndpoints)
        if (changes.length && (target.revision !== namespace.revision || endpointChanged
          || JSON.stringify(target.rows) !== JSON.stringify(current))) return { conflict: true }
      }
      for (const group of plan.groups) {
        if (group.changes.length === 0) continue
        const next = applyCapabilityChanges(group.target.rows, group.changes)
        if (group.target.own === true) setDraft(current => family === 'pi-ai' && !declared && inherited !== undefined
          ? modelProfileForRows(current, next, catalogBaseRows, fixedModels, group.target.rows)
          : { ...current, models: next })
        else setCompanionDraft(next)
      }
      return { models: plan.models, changes: plan.changes }
    }
    const applyModelEdit = (profile, models, extras) => {
      const next = family === 'pi-ai' && !declared
        ? modelProfileForRows(profile, models, catalogBaseRows, fixedModels, rowsNow) : { ...profile, models }
      const problem = family === 'pi-ai' ? modelProfileProblem(next, inheritedProfile) : undefined
      if (problem) return { error: app.t(problem) }
      setDraft(next)
      if (extras) setCompanionDraft(extras)
    }
    const editModels = (models, extras) => {
      if (waitingForCatalog) return { error: app.t(catalogFailed ? 'followCatalogUnavailable' : 'catalogLoading') }
      if (extras) {
        const failure = validateOwn(models) ?? validateCompanions(extras)
        if (failure) return { error: app.t('modelRowFailure', { index: failure.index + 1, message: app.t(failure.key) }) }
        if (models === rowsNow) { setCompanionDraft(extras); return }
      }
      if (!models.length) return { error: app.t('modelLastRequired') }
      const identityChanged = models.length !== rowsNow.length || models.some((model, index) => model.id !== rowsNow[index]?.id)
      const targetIds = new Set(models.map(model => model.id))
      const overrides = isRecordValue(draft.modelOverrides) ? draft.modelOverrides : {}
      const catalogIds = new Set(catalogBaseRows.map(model => model.id))
      const mergeIds = models.filter(model => !catalogIds.has(model.id) && isRecordValue(overrides[model.id])).map(model => model.id)
      const mergeSet = new Set(mergeIds)
      const invalid = Object.keys(overrides).filter(id => !targetIds.has(id) && !mergeSet.has(id))
      if (identityChanged && (invalid.length > 0 || mergeIds.length > 0)) {
        const conflicts = mergeIds.flatMap(id => Object.entries(overrides[id]).flatMap(([field, savedValue]) => {
          const model = models.find(entry => entry.id === id)
          return model && Object.hasOwn(model, field) && JSON.stringify(model[field]) !== JSON.stringify(savedValue)
            ? [{ key: JSON.stringify([id, field]), model: id, field, rowValue: model[field], savedValue }]
            : []
        }))
        setPendingModelEdit({ models, extras, invalid, mergeIds, conflicts, choices: {}, revision: base.revision, modelState: modelState() })
        return { pending: true }
      }
      return applyModelEdit(draft, models, extras)
    }
    const setPendingModelEditChoice = (key, choice) => setPendingModelEdit(current => ({ ...current, choices: { ...current.choices, [key]: choice } }))
    const continueModelEditAfterResolvingOverrides = () => {
      const pending = pendingModelEdit
      if (!pending || waitingForCatalog) return
      const latest = app.store.getSnapshot().namespaces?.get(namespace.ns)
      if (latest?.revision !== pending.revision || pending.modelState !== modelState()) {
        setPendingModelEdit(undefined)
        setNotice({ ok: false, text: app.t('followCatalogChanged') })
        return
      }
      const profile = { ...draft, modelOverrides: { ...(draft.modelOverrides ?? {}) } }
      const models = pending.models.map(model => {
        if (!pending.mergeIds.includes(model.id)) return model
        const saved = profile.modelOverrides[model.id]
        const merged = { ...model }
        for (const [field, value] of Object.entries(saved ?? {})) {
          const key = JSON.stringify([model.id, field])
          if (pending.choices[key] !== 'row') merged[field] = value
        }
        delete profile.modelOverrides[model.id]
        return merged
      })
      for (const id of pending.invalid) delete profile.modelOverrides[id]
      if (Object.keys(profile.modelOverrides).length === 0) delete profile.modelOverrides
      const result = applyModelEdit(profile, models, pending.extras)
      if (result?.error) setNotice({ ok: false, text: result.error })
      setPendingModelEdit(undefined)
    }
    const cancelPendingModelEdit = () => setPendingModelEdit(undefined)
    const resetModelDefaults = () => {
      if (waitingForCatalog) return
      setSaveState(current => current.conflict ? current : { busy: false })
      setDraft(current => {
        const next = { ...current }
        if (family === 'pi-ai') delete next.modelOverrides
        else delete next.models
        return next
      })
    }
    const resetAvailable = family === 'pi-ai' && !fixedModels && Object.keys(draft.modelOverrides ?? {}).length > 0
      && Object.keys(inheritedProfile.modelOverrides ?? {}).length === 0
    const modelState = () => JSON.stringify([draft.models, draft.modelOverrides, companionDraft, companionBase])
    const closeStalePreview = () => { setFollowCatalogPlan(undefined); setNotice({ ok: false, text: app.t('followCatalogChanged') }) }
    const openFollowCatalog = () => {
      if (!inherited?.length || !fixedModels || hasFixedModels(inheritedProfile)) return
      const plan = planCatalogFollowing({ ...draft, models: rowsNow }, catalogBaseRows, rowsNow)
      const available = Object.keys(catalogProtocols ?? {})
      const api = available.includes(ownProtocol) ? ownProtocol : available.length === 1 ? available[0] : undefined
      const moved = []
      const blocked = []
      for (const model of plan.outside) {
        const key = companionDraft.some(existing => existing.id === model.id) ? 'followCatalogDuplicate'
          : api === undefined ? 'followCatalogProtocol' : occupied[api] !== undefined || addressFor(api, draft) === undefined ? 'followCatalogDestination' : undefined
        if (key) blocked.push({ model: model.id, key })
        else moved.push({ ...model, __api: api, __from: provider })
      }
      setFollowCatalogPlan({ ...plan, moved, blocked, revision: base.revision, ns: namespace.ns, path: JSON.stringify(path), original: structuredClone(base.original ?? {}), companionBase: structuredClone(companionBase), modelState: modelState() })
    }
    const confirmFollowCatalog = (removeInvalid = false) => {
      const plan = followCatalogPlan
      const latest = app.store.getSnapshot().namespaces?.get(namespace.ns)
      if (!plan || plan.blocked.length || (plan.invalid?.length > 0 && !removeInvalid)) return
      if (plan.revision !== base.revision || latest?.revision !== plan.revision || namespace.revision !== plan.revision || plan.ns !== namespace.ns
        || plan.path !== JSON.stringify(path) || plan.modelState !== modelState()) { closeStalePreview(); return }
      setDraft(current => {
        const next = { ...current }
        delete next.models
        const overrides = { ...(plan.profile.modelOverrides ?? {}) }
        if (removeInvalid) for (const item of plan.invalid ?? []) delete overrides[item.id]
        if (Object.keys(overrides).length === 0) delete next.modelOverrides
        else next.modelOverrides = overrides
        return next
      })
      if (plan.moved.length) setCompanionDraft(current => [...current, ...plan.moved])
      setFollowCatalogPlan(undefined)
    }
    const retryProtocols = companionsInvolved && catalogInfo?.ok === false
    const retryCatalog = () => {
      if (catalogFailed) setCatalogAttempt(n => n + 1)
      if (retryProtocols) setProtocolAttempt(n => n + 1)
    }
    const catalogRetry = h(ui.Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: retryCatalog }, app.t('retry'))
    const capabilityAction = readOnly ? null : h(CapabilitiesUpdate, {
      app, targets: capabilityTargets, onApply: applyCapabilityPlan,
      capabilities: snapshot.capabilities, comparisonKey: JSON.stringify([provider, namespace.revision, protocol, schemaLevels, urlNow, rowsNow, companionDraft, companionEndpoints]),
      onDone: result => setNotice(result.conflict ? { ok: false, text: app.t('conflict') } : { ok: true, text: app.t('capDoneDraft', result) }),
      disabled: busy || waitingForCatalog,
    })
    const selection = snapshot.catalog?.default
    const toggle = row.removable && !readOnly ? h(ProviderToggle, {
      app, row, namespace, meta, busy: busy || !!snapshot.catalogError, setSwitching, readError: snapshot.providerReadError,
      dirty: !row.disabled && (dirty || !!pendingModelEdit || !!saveState.conflict),
      onSwitched: removed => setNotice(removed.length === 0 ? undefined : { ok: true, text: app.t('providerModelsRemoved', { models: listed(removed) }) }),
      selection: selection?.provider === provider || ownRoutes.has(selection?.provider) ? selection : undefined,
    }) : null
    const deleteButton = row.removable && !readOnly ? h('button', { type: 'button', className: 'dms-danger', style: { marginTop: '8px' }, disabled: busy, onClick: () => { setDeleteError(undefined); setDeletePlan(confirmed) } },
      app.t('deleteProvider', { provider: meta.name })) : null
    const deleteModal = h(ProviderDetailDeleteModal, {
      app, open: deletePlan !== undefined, deleting, onClose: () => setDeletePlan(undefined), meta, ...confirmed, companionNameFor, confirmDelete, deleteError,
    })
    const readFailure = h(ModelReadFailure, { app, snapshot, providers: !toggle })
    const sentences = (...parts) => parts.filter(Boolean).join(punctuation(app).sentence)
    const listed = ids => ids.join(punctuation(app).list)
    // 没有读到目录时不能确认全部型号，只写 DSH 报出的那一个，也不移除。
    const reportedOnly = (catalogFailed || catalogEmpty) && reportedMissing?.field === 'modelOverrides' && effectiveProfile.modelOverrides?.[reportedMissing.id] !== undefined
    const problems = [
      reportedMissing === undefined ? configError : undefined,
      strayIds.size > 0 ? sentences(app.t('modelOutsideCatalog', { ids: listed([...strayIds]) }),
        app.t(onlyStrays ? 'modelOutsideCatalogReplace' : 'modelOutsideCatalogRemove'),
        needsCompanion && newCompanionApi !== undefined && app.t('modelOutsideCatalogReadd')) : undefined,
      staleIds.length > 0 || reportedOnly ? sentences(app.t('modelOverridesMissing', { models: listed(reportedOnly ? [reportedMissing.id] : staleIds) }),
        removalPending && app.t('modelOverridesMissingRemove')) : undefined,
      inheritedStaleIds.length > 0 ? app.t('modelOverridesInherited', { models: listed(inheritedStaleIds) }) : undefined,
    ].filter(Boolean)
    // 配置写入后密钥没有保存成功时，也要写明哪些修改已经移除。
    const savedText = sentences(savedHere && !dirty && app.t('saved', { provider: meta.name }),
      removedOverrides.length > 0 && app.t('modelOverridesRemoved', { models: listed(removedOverrides) })) || undefined
    if (row.disabled) return h(Fragment, null,
      h(DetailHeader, { app, snapshot, row, go }), readFailure, toggle, deleteButton, deleteModal)
    return h(Fragment, null,
      h(DetailHeader, { app, snapshot, row, go, saved: savedText, notice, action: capabilityAction, problems }),
      toggle,
      readFailure,
      waitingForCatalog && !catalogFailed ? h('p', { className: 'dms-note', role: 'status' }, app.t('catalogLoading')) : null,
      catalogFailed && !fixedModels ? h('div', { className: 'dms-row' },
        h('p', { className: 'dms-note dms-err', role: 'alert' }, app.t('followCatalogUnavailable')), catalogRetry) : null,
      catalogEmpty ? h('p', { className: 'dms-note' }, app.t('followCatalogEmpty')) : null,
      showKey ? h('div', { className: 'dms-field' },
        h(ApiKeyInput, {
          app, id: `dms-key-${provider}`, view: keyView, draft: keyDraft, disabled: readOnly || busy || !!snapshot.credentialError, invalid: keyFailure !== undefined,
          hint: shownHint?.text, hintTone: shownHint?.tone,
          onDraft: (next) => { setKeyDraft(next?.remove ? { ...next, ref: keyView.ref, revision: namespace.revision } : next); setSaveState({ busy: false }); if (typeof next !== 'string' || next.trim().length === 0) setReplaceMode(undefined) },
        }),
        replaceChoice === undefined ? null : h(Fragment, null,
          h('p', { id: `dms-key-${provider}-choice-notice`, className: 'dms-hint' }, spaced(app.t('keyReplaceNotice', { ref: effectiveKeyRef, provider: replaceWith }))),
          h(KeyChoice, { id: `dms-key-${provider}-choice`, label: app.t('keyField'), describedBy: `dms-key-${provider}-choice-notice`, value: replaceMode, options: replaceChoice, disabled: readOnly || busy, onChange: setReplaceMode })),
        separate.control(readOnly || busy),
        replaceMode === 'only' ? h(SeparateKeyRetry, { app, retry: separate.retry }) : null,
        meta.keyUrl === undefined ? null : h('p', { className: 'dms-hint' }, h(ExternalLink, { href: meta.keyUrl }, app.t('keyGet'))))
        : h('p', { className: 'dms-hint' }, app.t('keyNotNeeded')),
      h('div', { className: 'dms-row' },
        h(ui.Button, { variant: 'outline', size: 'sm', disabled: busy || checking || checkBlocked !== undefined, onClick: () => { void runCheck() } }, checking ? app.t('checking') : app.t('check')),
        checkBlocked !== undefined ? (checkBlocked && h('span', { className: 'dms-hint' }, checkBlocked))
          : check === undefined || !check.ok ? null
            : h(State, { status: { tone: 'ok', text: app.t('checkOk', { model: check.model, seconds: (check.ms / 1000).toFixed(1), time: formatClock(app, check.at) }) } })),
      checkBlocked === undefined && check !== undefined && !check.ok
        ? h('p', { className: 'dms-note dms-err', role: 'alert' }, app.t('checkFailedLine', { reason: reasonText(app, check, meta, false), model: check.model ?? '', time: formatClock(app, check.at) })) : null,
      pendingModelEdit === undefined ? null : h(PendingModelEditPrompt, {
        app, pending: pendingModelEdit, promptRef: pendingModelEditRef,
        onCancel: cancelPendingModelEdit,
        onChoice: setPendingModelEditChoice,
        onContinue: continueModelEditAfterResolvingOverrides,
      }),
      h(ModelsEditor, {
        app, family, rows: rowsNow, inherited: ownModels === undefined && !declared, overridePending: ownModels !== undefined && base.original?.models === undefined,
        disabled: readOnly || busy || waitingForCatalog, waitingForCatalog,
        onChange: models => {
          const result = editModels(models)
          if (result?.error) setNotice({ ok: false, text: result.error })
        },
        onPick: editModels,
        onReset: declared ? undefined : family === 'pi-ai' ? (resetAvailable ? resetModelDefaults : undefined) : resetModelDefaults,
        resetLabel: family === 'pi-ai' ? 'resetLocalOverrides' : undefined,
        reasoningLevels: reasoning.levels, levelsOnly: reasoning.levelsOnly, reasoningOf: catalogIds === undefined ? undefined : ownReasoning, inputDefaults, reasoningIds, defaultModel, catalogIds, outsideIds: strayIds, savedIds, endpoint: urlNow,
        capabilities: snapshot.capabilities,
        catalogFollowStatus: family === 'pi-ai' && !declared && fixedModels
          ? {
              fixed: true, retry: catalogFailed ? catalogRetry : null,
              available: inherited?.length > 0 && !hasFixedModels(inheritedProfile),
              messageKey: catalogFailed ? 'fixedModelsDirectoryFailed' : inherited === undefined ? 'fixedModelsDirectoryLoading' : hasFixedModels(inheritedProfile) ? 'fixedModelsInherited' : undefined,
              missing: catalogBaseRows.filter(model => !rowsNow.some(current => current.id === model.id)).length,
            }
          : undefined,
        onFollowCatalog: openFollowCatalog,
        resetAvailable,
        onSetDefault: readOnly || snapshot.catalogError ? undefined : (model) => { void setDefault(model) },
        // 模型列表里全是失效型号时，要先获取才能删除最后一个，再要求先保存就互相等待。
        discover, discoverBlocked: discoverNeedsSave && onlyStrays ? app.t('fetchNeedsCancel') : discoverBlocked, discoveryInput,
        hideAdd: needsCompanion,
        extraRows: companionDraft,
        adoptExtra: candidate => ({ ...adoptCandidate(candidate, 'pi-ai', companionEndpoint(candidate.companionApi), snapshot.capabilities), __api: candidate.companionApi }),
      }),
      followCatalogPlan === undefined ? null : h(FollowCatalogDialog, { app, plan: followCatalogPlan, onCancel: () => setFollowCatalogPlan(undefined), onConfirm: confirmFollowCatalog }),
      // 为整条线路指定协议后，仍可编辑之前保存的伴随条目。
      companionDraft.length === 0 && !needsCompanion ? null : h(ModelsEditor, {
        app, family: 'pi-ai', rows: companionDraft, inherited: false, showSource: false, disabled: readOnly || busy || waitingForCatalog, endpoint: urlNow, capabilities: snapshot.capabilities,
        hideAdd: !needsCompanion || newCompanionApi === undefined,
        newRow: newCompanionApi === undefined ? undefined : () => ({ id: '', __api: newCompanionApi }),
        heading: app.t('companionModels'),
        headingMeta: companionDraft.length === 0 ? app.t('companionModelsEmpty')
          : app.t('companionModelsMeta', { count: companionDraft.length, names: companionApis.map(companionNameFor).join(punctuation(app).list) }),
        protocolOptions: companionOptions, catalogIds: new Set(), reasoningOf: companionReasoning,
        protocolBlocked: api => (occupied[api] === undefined ? undefined : app.t('protocolOccupied', { protocol: protocolLabel(app, api), name: occupied[api] })),
        isDefault: isCompanionDefault, defaultPendingFor: companionDefaultPending,
        savedIds: new Set(companionRowsOf(companionBase).map(model => model.id)),
        onChange: models => { if (!waitingForCatalog) setCompanionDraft(models) },
        onSetDefault: readOnly || snapshot.catalogError ? undefined : (id, model) => { if (model?.__from !== undefined) void setDefault(id, model.__from) },
      }),
      needsCompanion && newCompanionApi === undefined ? h('p', { className: 'dms-hint' }, app.t('companionAddBlocked')) : null,
      catalogDuplicate === undefined ? null : h('p', { className: 'dms-hint' }, app.t('modelInCatalog', { id: catalogDuplicate.id })),
      danglingDefault === undefined || readOnly || snapshot.catalogError ? null : h('div', { className: 'dms-row' },
        h('p', { className: 'dms-note dms-warn' }, app.t('defaultDangling', { model: danglingDefault.id, name: companionNameFor(danglingDefault.__api) })),
        h(ui.Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: () => { void moveDefault(danglingDefault.id, danglingDefault.__from) } }, app.t('defaultRepair'))),
      companionsInvolved && companionBlock !== undefined && companionBlock !== '' && catalogInfo?.ok === true ? h('p', { className: 'dms-note dms-err', role: 'alert' }, companionBlock) : null,
      companionsInvolved ? h(CompanionAddresses, {
        app, provider, providerName: meta.name, apis: companionApis, catalogMissing: catalogInfo !== undefined && catalogInfo.ok !== true,
        override: overrideOf(draft), choicesFor: api => choicesFor(api, draft), addressFor: api => addressFor(api, draft), storedUrlOf,
        compatNoteFor: api => (compatStale(api) ? app.t('companionCompatStale', { protocol: protocolLabel(app, api), compat: compatText(catalogProtocols[api].compat) }) : undefined),
        disabled: readOnly || busy, onChoose: (api, url) => setCompanionUrlChoice(current => ({ ...current, [api]: url })),
      }) : null,
      retryProtocols && !catalogFailed ? catalogRetry : null,
      h('button', { type: 'button', className: 'dms-disc', 'aria-expanded': customizedOpen ? 'true' : 'false', onClick: () => setCustomizedOpen(!customizedOpen) },
        h(customizedOpen ? ui.IconChevronDownOutlineRegular : ui.IconChevronRightOutlineRegular, { size: 14, className: 'dms-disc-ico' }), app.t('customized'),
        customizedOpen ? null : h('span', { className: 'dms-meta' }, app.t('customizedSummary'))),
      customizedOpen ? h(ProviderDetailAdvancedSection, {
        app, provider, declared, draft, setField, setDraft, readOnly, busy, urlInvalid, preview,
        baseUrlShown, fallback, row, protocol, protocolMode, setProtocolMode, protocols,
        retryDefaults, retryFailure, showKey, effectiveKeyRef,
      }) : null,
      retryFailure === undefined || customizedOpen ? null : h('p', { className: 'dms-note dms-err', role: 'alert' }, retryFailure.message),
      deleteButton,
      dirty || removalPending || saveState.conflict ? h(ProviderDetailFooter, {
        app, saveState, replaceChoice, replaceMode, replaceWith, busy, blockedSave, keyDraft, reload, save,
        // 只剩失效的修改要移除时，没有可以取消的内容。
        cancel: dirty || saveState.conflict || saveState.error !== undefined ? cancel : undefined,
        blockedText: pendingModelEdit !== undefined ? app.t('pendingEditFirst') : strayIds.size > 0 ? app.t('modelOutsideCatalogLeft', { count: strayIds.size }) : undefined,
      }) : null,
      deleteModal)
  }

  /** 提供商详情页的高级配置折叠区（显示名、API 地址、协议、重试策略、只读标识）。 */
  function ProviderDetailAdvancedSection({
    app, provider, declared, draft, setField, setDraft, readOnly, busy, urlInvalid, preview,
    baseUrlShown, fallback, row, protocol, protocolMode, setProtocolMode, protocols,
    retryDefaults, retryFailure, showKey, effectiveKeyRef,
  }) {
    return h('div', { className: 'dms-fold' },
      declared ? h(Field, { id: `dms-name-${provider}`, label: app.t('displayName') },
        h(TextInput, { id: `dms-name-${provider}`, value: draft.displayName ?? '', placeholder: provider, disabled: readOnly || busy, onChange: text => setField('displayName', text) })) : null,
      h(Field, { id: `dms-url-${provider}`, label: app.t('baseUrl'), error: urlInvalid ? app.t('customBaseUrlInvalid') : undefined,
        hint: preview === undefined ? undefined : app.t('requestPreview', { url: preview }) },
      h(TextInput, { id: `dms-url-${provider}`, value: baseUrlShown, disabled: readOnly || busy, invalid: urlInvalid,
        placeholder: fallback.baseURL ?? row.entry.defaultBaseURL ?? app.t('baseUrlDefault'), onChange: text => setField('baseURL', text) })),
      declared && protocol !== undefined ? (protocolMode === 'auto'
        ? h('div', { className: 'dms-field' }, h('div', { className: 'dms-label' }, app.t('protocol')),
          h('div', { className: 'dms-row' }, h('span', null, protocolLabel(app, protocol)), h('span', { className: 'dms-hint' }, app.t('protocolOnFetch')),
            h('button', { type: 'button', className: 'dms-link', disabled: readOnly || busy, onClick: () => setProtocolMode('manual') }, app.t('changeProtocol'))))
        // 协议用下拉不用分段控件（照 DSH 官方模型页的协议选择）：四种协议名排不进分段控件的轨道。
        : h('div', { className: 'dms-field' }, h('label', { className: 'dms-label', htmlFor: `dms-protocol-${provider}` }, app.t('protocol')),
          h('select', {
            id: `dms-protocol-${provider}`, className: 'dms-select dms-select-wide', value: protocol, disabled: readOnly || busy, 'aria-label': app.t('protocol'),
            onChange: event => setField('api', event.target.value),
          }, protocols.map(api => h('option', { key: api, value: api }, protocolLabel(app, api)))))) : null,
      retryDefaults === undefined ? null : h(RetryPolicyEditor, {
        app, idBase: `dms-retry-${provider}`, policy: draft.retryPolicy, defaults: retryDefaults, failure: retryFailure, disabled: readOnly || busy,
        onChange: next => setDraft((current) => {
          const copy = { ...current }
          if (next === undefined) delete copy.retryPolicy
          else copy.retryPolicy = next
          return copy
        }),
      }),
      h('div', { className: 'dms-grid2' },
        h('div', { className: 'dms-field' }, h('div', { className: 'dms-label' }, app.t('routeId')), h('span', { className: 'dms-mono dms-idle' }, provider)),
        showKey ? h('div', { className: 'dms-field' }, h('div', { className: 'dms-label' }, app.t('credentialName')), h('span', { className: 'dms-mono dms-idle' }, effectiveKeyRef)) : null),
      h('p', { className: 'dms-hint' }, app.t('advancedHint')))
  }

  /** 提供商详情页底部的吸底保存/冲突栏。 */
  function ProviderDetailFooter({ app, saveState, replaceChoice, replaceMode, replaceWith, busy, blockedSave, blockedText, keyDraft, reload, cancel, save }) {
    return h('div', { className: 'dms-foot' },
      saveState.conflict ? h('div', { className: 'dms-banner', style: { marginRight: 'auto' } },
        h('p', { className: 'dms-note dms-warn', role: 'alert' }, saveState.error ?? app.t('conflict')),
        h(ui.Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: () => { void reload() } }, app.t('reload')))
        : saveState.error !== undefined ? h('p', { className: 'dms-note dms-err', role: 'alert' }, saveState.error)
          : replaceChoice !== undefined && replaceMode === undefined ? h('p', { className: 'dms-note' }, spaced(app.t('keyReplaceChoose', { provider: replaceWith })))
            : blockedText !== undefined ? h('p', { className: 'dms-note' }, blockedText) : null,
      cancel === undefined ? null : h(ui.Button, { variant: 'outline', disabled: busy, onClick: cancel }, keyDraft?.committed ? app.t('close') : app.t('cancel')),
      h(ui.Button, { variant: 'primary', disabled: blockedSave, onClick: () => { void save() } }, saveState.busy ? app.t('saving') : app.t('save')))
  }

  /** 删除提供商的确认弹窗。 */
  function ProviderDetailDeleteModal({ app, open, deleting, onClose, meta, credentialRef, ownRoutes, companionNameFor, confirmDelete, deleteError }) {
    return h(ui.Modal, {
      open, onClose: () => { if (!deleting) onClose() },
      closeLabel: app.t('close'),
      title: app.t('deleteTitle', { provider: meta.name }),
      description: [credentialRef === undefined ? app.t('deleteDescription', { provider: meta.name }) : app.t('deleteDescriptionWithCredential', { provider: meta.name }),
        ...ownRoutes.size === 0 ? [] : [app.t('deleteDescriptionWithCompanions', { names: [...ownRoutes].map(route => companionNameFor(parseCompanion(route).api)).join(punctuation(app).list) })]].join(punctuation(app).sentence),
      footer: h(Fragment, null,
        h(ui.Button, { variant: 'outline', disabled: deleting, onClick: onClose }, app.t('cancel')),
        h(ui.Button, { variant: 'outline', className: 'dms-btn-danger', disabled: deleting, onClick: () => { void confirmDelete() } },
          deleting ? app.t('deleting', { provider: meta.name }) : app.t('deleteProvider', { provider: meta.name }))),
    }, deleteError === undefined ? null : h('p', { className: 'dms-note dms-err', role: 'alert' }, deleteError))
  }

  function DetailPage({ app, snapshot, provider, go, saved }) {
    const row = snapshot.rows.find(candidate => candidate.entry.provider === provider)
    if (row === undefined) {
      return h(Fragment, null,
        h(Crumb, { label: app.t('back'), onClick: () => go({ page: 'list' }) }),
        snapshot.status === 'error' || snapshot.providerReadError || snapshot.catalogError ? h(ModelReadFailure, { app, snapshot })
          : snapshot.status === 'ready' ? h('p', { className: 'dms-note' }, app.t('gone')) : h('div', { className: 'dms-skel', 'aria-busy': 'true' }))
    }
    if (row.entry.provider === 'deepseek-account') return h(AccountDetail, { app, snapshot, row, go })
    const namespace = snapshot.namespaces.get(row.entry.settingsNs)
    if (namespace === undefined) {
      return h(Fragment, null, h(DetailHeader, { app, snapshot, row, go, problems: [configErrorOf(snapshot, row)].filter(Boolean) }), h(ModelReadFailure, { app, snapshot }), h('p', { className: 'dms-hint' }, app.t('advancedHint')))
    }
    return h(ProviderDetail, { key: provider, app, snapshot, row, namespace, go, saved })
  }

  // ---- src/client/model-settings/section.js ----
  /**
   * 模型设置页的注册：用 `settings.section` 的 id `models`、priority -1 盖住 DSH 内置的模型页。这一行关掉或页面出错时，内置页自动回来。
   * 工作台的功能清单里有 model-settings 时由 applyModelSettings 挂上，入口 applyModelSettingsClient 是原来独立插件的入口，跑在子 fiber 里。
   */

  const NS = 'dshModelSettings'

  /** 模型设置页要用的 DSH 服务：设置页的槽位、语言、远程接口、设置镜像和 schema。只给这一行的子 fiber，不进工作台共用的 INJECT。DeepSeek 账号的登录另在 applyModelSettingsClient 里按需接（账号功能可以不在）。 */
  const MODEL_SETTINGS_INJECT = ['slots', 'locale', 'remote', 'remote.credentials', 'remote.llm', 'remote.settings', 'remote.models', 'configForms', 'settingsSchema']

  /** 登录用的官方服务：账号的远程接口、账号插件给的账号状态、深浅色。都在时才列出 DeepSeek 账号的「登录」。 */
  const ACCOUNT_INJECT = ['remote.account', 'accountUi', 'theme']

  /**
   * 填写页：按 family 从当前目录找这一家（已添加的标记跟着目录变）。目录里已经没有这一家时只写明、给返回。
   */
  function FillRoute({ app, snapshot, family, route, go }) {
    const candidates = pickerEntries(catalogRows(snapshot), { lang: catalogLang(app) }).filter(candidate => candidate.kind === 'catalog' || candidate.kind === 'other')
    const entry = candidates.find(candidate => candidate.family.id === family && candidate.variants.some(variant => variant.route === route))
      ?? candidates.find(candidate => candidate.family.id === family)
    if (entry === undefined) {
      return h(Fragment, null,
        h(Crumb, { label: app.t('back'), onClick: () => go({ page: 'list' }) }),
        h('p', { className: 'dms-note' }, app.t('gone')))
    }
    return h(FillStep, { key: `${family}/${route}`, app, snapshot, entry, route, go })
  }

  /** 这一页的路由：模型页（list）、填写页（fill）、自定义模型 API（custom）、某一条线路的详情（detail）。每次打开设置都从模型页开始。 */
  function ModelsPage({ app }) {
    useLocaleRevision(app)
    const snapshot = useSnapshot(app)
    const [route, setRoute] = useState({ page: 'list' })
    const [saved, setSaved] = useState(undefined)
    const rootRef = useRef(null)
    useEffect(() => { if (snapshot.status === 'idle') void app.store.load() }, [snapshot.status])
    // 打开时通知宿主一次，由宿主判断能力数据是否过期并在后台刷新。
    useEffect(() => { void app.store.openCapabilities?.() }, [])
    useEffect(() => {
      if (saved === undefined) return undefined
      const timer = setTimeout(() => setSaved(undefined), 6000)
      return () => { clearTimeout(timer) }
    }, [saved])
    const go = (next) => {
      setSaved(next.saved)
      setRoute(next)
    }
    // 首次读取从列表开始。进入填写页后重读失败仍保留原组件及其内存中的草稿。
    const shown = route.page
    useEffect(() => {
      for (let node = rootRef.current?.parentElement; node != null; node = node.parentElement) {
        if (node.getAttribute?.('role') === 'dialog') break
        if (node.scrollTop > 0) node.scrollTop = 0
      }
    }, [shown, route.provider, route.family, route.route, route.preset])
    const page = shown === 'detail' ? h(DetailPage, { app, snapshot, provider: route.provider, go, saved })
      : shown === 'fill' ? h(FillRoute, { app, snapshot, family: route.family, route: route.route, go })
        : shown === 'custom' ? h(CustomStep, { key: route.preset ?? route.name ?? '', app, snapshot, initialName: route.name, preset: PRESETS.find(preset => preset.route === route.preset), go })
          : h(ListPage, { app, snapshot, go, saved, notice: route.notice })
    // 模型页占满设置的内容区，只有右边的提供商列表滚动；别的页面照常整页滚动。
    return h('div', { ref: rootRef, className: shown === 'list' ? 'dms dms-fill' : 'dms' }, page)
  }

  /**
   * 模型设置页的入口（原来独立插件的入口）：词典、样式、数据、推送刷新、账号登录、导航去重和设置页注册，都登记在 ctx 上。
   * @param {object} ctx 子 fiber 的客户端上下文，已注入 MODEL_SETTINGS_INJECT。
   * @param {{ store?: object }} [workbench] 工作台网页端的入口上下文；它的 store 是功能清单，模型页的「切换模型时提示」开关用它判断那一行开没开。
   */
  function applyModelSettingsClient(ctx, workbench) {
    const t = registerClientCopy(ctx, NS, { zh: { ...MODEL_SETTINGS_ZH }, en: { ...MODEL_SETTINGS_EN } }, 'dsh-model-settings: dictionaries')
    mountModelSettingsStyle(ctx)
    const store = createModelsStore(ctx)
    const account = createAccountLink({
      desktop: () => 'dshDesktop' in globalThis,
      streamBaseUrl: () => globalThis.__DSH_TRANSPORT__?.streamBaseUrl,
      origin: () => window.location.origin,
      open: () => window.open('about:blank', '_blank'),
      writeText: text => navigator.clipboard.writeText(text),
    })
    // memory：同一次打开 DSH 里记住模型页上次选的分类。
    // pickerGroups：提供商的顺序和名称与 DSH 的模型选择器一致；没有那个服务时照目录的顺序。
    const app = { ctx, store, ops: store.operations, schema: store.schema, t, memory: {}, account, features: workbench?.store,
      pickerGroups: groups => ctx.get('modelDirectories')?.pickerGroups?.(groups) ?? groups }
    // 别处改了设置、凭据或提供商时自动刷新，不轮询。
    ctx.effect(() => {
      const refresh = () => { store.refreshIfLoaded() }
      const refreshCredentials = ref => { store.refreshIfLoaded(true, ref) }
      const disposers = [
        ctx.remote.$on('settings/document-updated', refresh),
        ctx.remote.$on('credentials/record-updated', refreshCredentials),
        ctx.remote.$on('credentials/reference-updated', refreshCredentials),
        ctx.remote.$on('llm/adapters-updated', refresh),
        ctx.remote.$on('llm/models-updated', refresh),
        ctx.on('connection/reset', () => store.refreshIfLoaded(true)),
      ]
      return () => { for (const dispose of disposers) dispose() }
    }, 'dsh-model-settings: pushed invalidations')
    // DeepSeek 账号：账号插件和它的远程接口都在时才接上；登录、退出后刷新一次，账号的模型目录跟着变。
    ctx.inject(ACCOUNT_INJECT, (inner) => {
      const viewOf = state => (state.failed ? undefined : state.view)
      account.bind({
        remote: inner.remote.account,
        view: () => viewOf(inner.accountUi.getSnapshot()),
        metadata: () => inner.accountUi.clientMetadata(ctx.locale.getSnapshot().active),
        colorScheme: () => inner.theme.getTheme().active.colorScheme,
      })
      inner.on('account-ui/change', (state, reset) => {
        account.changed(viewOf(state))
        if (reset) store.refreshIfLoaded()
      })
      inner.effect(() => () => { account.unbind() }, 'dsh-model-settings: account sign-in')
    })
    hideDuplicateNav(ctx, () => t('nav'))
    const Section = () => h(ModelsPage, { app })
    ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section', id: 'models', order: 10, priority: -1, label: () => t('nav'),
      // 覆盖同名页面时不会继承官方的子插槽，重复声明会冲突。
    }, Section))
  }

  /**
   * 「模型设置」这一行的网页端挂载：在子 fiber 里注入 MODEL_SETTINGS_INJECT，再跑 applyModelSettingsClient。
   * 撤销时 dispose 子 fiber，入口登记的 effect、监听、设置页、样式和导航去重随它一起撤；这些服务缺了或 DSH 改了，只影响这一行。
   * @param {{ ctx: object }} app 工作台网页端的入口上下文。
   * @returns {() => void} 撤销函数。
   */
  function applyModelSettings(app) {
    const fiber = app.ctx.inject(MODEL_SETTINGS_INJECT, inner => applyModelSettingsClient(inner, app))
    return () => { fiber.dispose() }
  }

  defineFeature('model-settings', { mount: applyModelSettings })

  // ---- src/client/model-switch-model.js ----
  /**
   * 切换模型提示（dsh-workbench/model-switch）的纯逻辑：读 modelSelection 投影、两次选择是不是同一条路由、
   * 这一对的键、抽屉什么时候出现、压缩回答怎么判、模型显示名、「不再提示」怎么记、
   * 压缩后还没有新请求时按比例校正虚高的量。不碰 DOM 和 React。
   *
   * 每个功能行一个模块，由 scripts/build-client.mjs 按顺序拼进 lib/client.js：模块之间共用同一个作用域，
   * 所以本模块的顶层名字都带 modelSwitch／MODEL_SWITCH 标记，不能和别的模块重名
   * （test/client-bundle.test.mjs 查这一条）。
   */

  /** 「不再提示」记在这台机器的这个 DSH 里的键。值是 '1'（关掉）或 '0'（打开）。 */
  const MODEL_SWITCH_HINT_KEY = 'dsh-workbench.model-switch.hint-off'

  /** 抽屉滑出和收回的时长（毫秒）；样式表里的过渡也是这个数。 */
  const MODEL_SWITCH_MS = 180

  /** 压缩不了时，那一句说明在抽屉里显示多久才收起（毫秒）。 */
  const MODEL_SWITCH_SHORT_NOTICE_MS = 4000

  /** 「总结不比原文短」在 DSH 里的原文（dsh-compaction-basic 的 region.ts；那次 compaction/end 的 error 里带它）。 */
  const MODEL_SWITCH_NOT_SMALLER = 'summary is not smaller than the shadowed content'

  /** 客户端拿不到会话事件时：压缩前估算的要重新读入的量小于它，就算「压缩不了」。 */
  const MODEL_SWITCH_ALREADY_SHORT_TOKENS = 2000

  /** 非空字符串，否则 undefined。 */
  function modelSwitchText(value) {
    return typeof value === 'string' && value !== '' ? value : undefined
  }

  /**
   * 把投影里的一次模型选择读成 `{ provider, model, reasoningEffort? }`；形状不对就是 null。
   * @param {unknown} value 投影里的一个选择。
   * @returns {{provider: string, model: string, reasoningEffort?: string} | null} 读到的选择。
   */
  function modelSwitchSelectionOf(value) {
    if (value === null || typeof value !== 'object') return null
    const { provider, model, reasoningEffort } = value
    if (typeof provider !== 'string' || typeof model !== 'string') return null
    return modelSwitchText(reasoningEffort) === undefined
      ? { provider, model }
      : { provider, model, reasoningEffort }
  }

  /**
   * 把 modelSelection 投影的快照读成 `{ lastUsed, next }`；还没读到或形状不对就是 undefined。
   * @param {unknown} value faceOf('modelSelection').getSnapshot() 或 useProjection('modelSelection') 的值。
   * @returns {{lastUsed: object | null, next: object | null} | undefined} 读到的投影。
   */
  function modelSwitchReadView(value) {
    if (value === null || typeof value !== 'object') return undefined
    if (!('lastUsed' in value) && !('next' in value)) return undefined
    return { lastUsed: modelSwitchSelectionOf(value.lastUsed), next: modelSwitchSelectionOf(value.next) }
  }

  /** 同一个原始快照读出来的视图只建一次：useSyncExternalStore 要求快照没变时给同一个对象。 */
  const modelSwitchViewCache = new WeakMap()

  /**
   * modelSwitchReadView 的带缓存版本：同一个快照对象总是得到同一个视图对象。
   * @param {unknown} value 投影的原始快照。
   * @returns {{lastUsed: object | null, next: object | null} | undefined} 读到的投影。
   */
  function modelSwitchCachedView(value) {
    if (value === null || typeof value !== 'object') return undefined
    const hit = modelSwitchViewCache.get(value)
    if (hit !== undefined) return hit
    const view = modelSwitchReadView(value)
    if (view !== undefined) modelSwitchViewCache.set(value, view)
    return view
  }

  /**
   * 两次选择是不是同一条路由（不看推理等级）。
   * @param {object | null | undefined} left 第一次选择。
   * @param {object | null | undefined} right 第二次选择。
   * @returns {boolean} 是不是同一个提供商的同一个模型；两边都没有时算同一条。
   */
  function modelSwitchSameRoute(left, right) {
    const a = left ?? null
    const b = right ?? null
    if (a === null || b === null) return a === b
    return a.provider === b.provider && a.model === b.model
  }

  /**
   * 「这一对」的键：最近一次用的模型 → 下一条要用的模型，按提供商和模型算，不看推理等级。
   * 换到别的模型就是新的一对。
   * @param {{provider: string, model: string}} lastUsed 最近一次主对话请求用的模型。
   * @param {{provider: string, model: string}} next 下一条要用的模型。
   * @returns {string} 这一对的键。
   */
  function modelSwitchPairKey(lastUsed, next) {
    return [lastUsed.provider, lastUsed.model, next.provider, next.model].join('\u0000')
  }

  /** 非负有限数才算数（token 数、门槛）；字符串、NaN、Infinity、负数都不算。 */
  function modelSwitchCount(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0
  }

  /**
   * 要重新读入的量：读 DSH 的 contextPressure 投影给下一条请求算的占用（projectedTokens）。
   * 它是最近一次请求的输入 token（inputTokens + cacheReadTokens + cacheWriteTokens）加上之后会话表面的增减；
   * 压缩时按 compaction/summary 的 shadowedTokenCount 减掉被压掉的部分、加上总结自己的大小——宿主已经算好了。
   * 拿不到（还没有带用量的请求、这一行没挂、形状不对）就是 undefined：没有可靠数字。
   * @param {unknown} pressure useProjection('contextPressure') 或 faceOf('contextPressure').getSnapshot() 的值。
   * @returns {number | undefined} 非负有限数；拿不到是 undefined。
   */
  function modelSwitchReloadTokens(pressure) {
    if (pressure === null || typeof pressure !== 'object') return undefined
    const value = pressure.projectedTokens
    return modelSwitchCount(value) ? value : undefined
  }

  /**
   * DSH 认的「带用量的请求」：assistant/message 自带 usage，或者消息／尝试的流里最后一个 usage 块
   * （照 dsh-token-meter 的 usageOf；contextPressure 就是按它采样的）。
   * @param {object} event 会话事件。
   * @returns {boolean} 这条事件是不是带用量的请求。
   */
  function modelSwitchUsageSeen(event) {
    const type = event.type
    if (type !== 'assistant/message' && type !== 'assistant/attempt') return false
    const data = event.data
    if (data === null || typeof data !== 'object') return false
    if (type === 'assistant/message' && data.usage !== undefined) return true
    const stream = data.stream
    if (!Array.isArray(stream)) return false
    for (let index = stream.length - 1; index >= 0; index -= 1) {
      const record = stream[index]
      if (record === null || typeof record !== 'object' || record.type !== 'chunk') continue
      const chunk = record.chunk
      if (chunk !== null && typeof chunk === 'object' && chunk.type === 'usage') return chunk.usage !== undefined
    }
    return false
  }

  /** 事件窗口的结论按 entries 数组记：窗口没变就给同一个对象（useSyncExternalStore 要求快照没变时给同一个值）。 */
  const modelSwitchSinceCache = new WeakMap()

  /**
   * 从新到旧扫一遍事件窗口，得出「最近一次影响上下文的是不是压缩、之后还有没有带用量的请求」。
   * 先碰到带用量的请求：不用校正（undefined）。
   * 先碰到压缩事件（compaction/summary、compaction/prune）：要校正，被压掉的量是到上一个带用量的请求之间
   * 所有压缩事件的 shadowedTokenCount 之和；压缩事件上读不到这个数时是 { shadowedTokens: undefined }。
   * 窗口里没有压缩：undefined。
   * @param {unknown[]} entries 事件窗口的条目，从旧到新。
   * @returns {{shadowedTokens: number | undefined} | undefined} 要校正时是被压掉的估算量；不用校正是 undefined。
   */
  function modelSwitchSinceOfEntries(entries) {
    let compacted = false
    let readable = true
    let shadowed = 0
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index]
      if (entry === null || typeof entry !== 'object' || entry.type !== 'event') continue
      const event = entry.event
      if (event === null || typeof event !== 'object') continue
      if (modelSwitchUsageSeen(event)) {
        // 压缩之后已经有带用量的请求：最近一次影响上下文的是那次请求，照旧。
        if (!compacted) return undefined
        // 压缩之前的那次请求就是「上次请求」：到这里为止。
        break
      }
      if (event.type !== 'compaction/summary' && event.type !== 'compaction/prune') continue
      compacted = true
      const count = event.data?.shadowedTokenCount
      if (modelSwitchCount(count)) shadowed += count
      else readable = false
    }
    return compacted ? { shadowedTokens: readable ? shadowed : undefined } : undefined
  }

  /**
   * 最近一次影响上下文的是不是压缩、之后还有没有带用量的请求。
   * 只有「压缩之后还没有带用量的请求」才要校正：那时 DSH 的 projectedTokens 还按压缩前的采样推算，被压掉的部分
   * 是它自己的估算（shadowedTokenCount），估算比实际少算时这个数会虚高。
   * 读不到窗口、窗口里没有压缩、压缩之后已经有带用量的请求：undefined，照旧用 projectedTokens。
   * @param {unknown} source ctx.sessions.binding(sessionId).eventSource。
   * @returns {{shadowedTokens: number | undefined} | undefined} 要校正时是被压掉的估算量；不用校正、读不到窗口时是 undefined。
   */
  function modelSwitchCompactionSinceUsage(source) {
    let entries
    try {
      entries = source?.getSnapshot?.()?.entries
    } catch {
      return undefined
    }
    if (!Array.isArray(entries)) return undefined
    if (!modelSwitchSinceCache.has(entries)) modelSwitchSinceCache.set(entries, modelSwitchSinceOfEntries(entries))
    return modelSwitchSinceCache.get(entries)
  }

  /**
   * 压缩后、还没有带用量的请求时，要重新读入的量按比例校正。
   * DSH 的 projectedTokens 按它自己的估算（shadowedTokenCount）减掉被压掉的部分；估算比实际少算多少，被压掉的部分就少减多少。
   * 校正后的量 = projectedTokens − 被压掉的估算 ×（上次请求的实际输入 ÷ 同一时刻 DSH 的估算 − 1），不小于 0。
   * 同一时刻 DSH 的估算 = 现在的估算（contextBreakdown 的三项之和）− 压完之后的增减（projectedTokens − pressureTokens）。
   * 拿不到同一时刻的估算（没有 contextBreakdown、投影对不上）或任何输入读不到：undefined，没有可靠数字。
   * @param {unknown} pressure contextPressure 投影的快照（pressureTokens 是上次请求的实际输入，projectedTokens 是给下一条请求算的占用）。
   * @param {unknown} breakdown contextBreakdown 投影的快照（systemTokens、toolsTokens、messageTokens）。
   * @param {unknown} shadowedTokens 被压掉部分的估算量（modelSwitchCompactionSinceUsage 的 shadowedTokens）。
   * @returns {number | undefined} 校正后的量（非负）；没有可靠数字时是 undefined。
   */
  function modelSwitchCorrectedReload(pressure, breakdown, shadowedTokens) {
    if (pressure === null || typeof pressure !== 'object') return undefined
    const { pressureTokens, projectedTokens } = pressure
    if (!modelSwitchCount(pressureTokens) || !modelSwitchCount(projectedTokens)) return undefined
    if (breakdown === null || typeof breakdown !== 'object') return undefined
    const { systemTokens, toolsTokens, messageTokens } = breakdown
    if (!modelSwitchCount(systemTokens) || !modelSwitchCount(toolsTokens) || !modelSwitchCount(messageTokens)) return undefined
    if (!modelSwitchCount(shadowedTokens)) return undefined
    const estimate = systemTokens + toolsTokens + messageTokens - projectedTokens + pressureTokens
    if (!Number.isFinite(estimate) || estimate <= 0) return undefined
    return Math.max(0, projectedTokens - shadowedTokens * (pressureTokens / estimate - 1))
  }

  /** 中文写「万」、英文写「K」的分界。 */
  const MODEL_SWITCH_TEN_THOUSAND = 10000

  /** 千分位：不足一万时用（8,000）。 */
  function modelSwitchThousands(value) {
    return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  }

  /**
   * 要重新读入的量写成正文里的数字。
   * 中文：≥ 1 万写「29 万」「2.9 万」（一位小数、四舍五入，去掉 .0），不足 1 万写「8,000」。
   * 英文：≥ 1 万写「290K」「29K」，不足 1 万写「8,000」。
   * @param {unknown} value 要重新读入的量（token 数）；不是非负有限数就没有可靠数字。
   * @param {string} [lang] 界面语言（DSH locale 的 active）；zh 开头算中文，其余按英文。
   * @returns {string | undefined} 数字；没有可靠数字时是 undefined。
   */
  function modelSwitchReloadText(value, lang) {
    if (!modelSwitchCount(value)) return undefined
    const count = Math.round(value)
    if (count < MODEL_SWITCH_TEN_THOUSAND) return modelSwitchThousands(count)
    const thousands = Math.round(count / 1000)
    if (typeof lang === 'string' && lang.startsWith('zh')) {
      const tenths = thousands / 10
      return `${Number.isInteger(tenths) ? String(tenths) : tenths.toFixed(1)} 万`
    }
    return `${thousands}K`
  }

  /**
   * 抽屉正文：有可靠数字时写带数字的那句（{model}、{N}），没有时写不带数字的那句（{model}）。
   * @param {(key: string, params?: object) => string} t 词条函数。
   * @param {{model: string, reloadTokens?: number, lang?: string}} options 模型显示名、要重新读入的量、界面语言。
   * @returns {string} 正文。
   */
  function modelSwitchBodyText(t, { model, reloadTokens, lang }) {
    const count = modelSwitchReloadText(reloadTokens, lang)
    return count === undefined ? t('modelSwitch.bodyBare', { model }) : t('modelSwitch.body', { model, N: count })
  }

  /**
   * 抽屉要不要出现。
   * 出现：lastUsed 和 next 都有，而且提供商或模型不同。
   * 不出现：关掉了提示；只改了推理等级；lastUsed 为空（还没发过消息）；next 为空；这一对已经不再显示
   * （压缩成功过，或压缩不了）；要重新读入的量小于门槛。
   * @param {{lastUsed: object | null, next: object | null} | null | undefined} view 读到的投影。
   * @param {{hintOff?: boolean, dismissed?: {has: (key: string) => boolean} | null, reloadTokens?: number, minReloadTokens?: number}} [options] 关没关提示、这一对是不是已经不再显示、要重新读入的量（没有可靠数字时不给）、门槛（读不到行配置时不给）。
   * @returns {boolean} 要不要出现。
   */
  function modelSwitchShouldShow(view, options = {}) {
    if (options.hintOff === true) return false
    const lastUsed = view?.lastUsed ?? null
    const next = view?.next ?? null
    if (lastUsed === null || next === null) return false
    if (modelSwitchSameRoute(lastUsed, next)) return false
    const dismissed = options.dismissed
    if (dismissed !== undefined && dismissed !== null && typeof dismissed.has === 'function'
      && dismissed.has(modelSwitchPairKey(lastUsed, next))) return false
    // 门槛：估算量小于门槛就不出现。没有可靠数字、不知道门槛时都不比，照旧出现。
    const { reloadTokens, minReloadTokens } = options
    if (modelSwitchCount(reloadTokens) && modelSwitchCount(minReloadTokens) && reloadTokens < minReloadTokens) return false
    return true
  }

  /**
   * 宿主拒绝时给的原文；没有原文时给错误码。
   * @param {unknown} result 宿主接口的回答。
   * @returns {string | undefined} 原因。
   */
  function modelSwitchRemoteReason(result) {
    const error = result !== null && typeof result === 'object' ? result.error : undefined
    if (error === null || typeof error !== 'object') return undefined
    return modelSwitchText(error.message) ?? modelSwitchText(error.code)
  }

  /**
   * 抛出来的错里的原因。
   * @param {unknown} error 捕获到的值。
   * @returns {string | undefined} 原因。
   */
  function modelSwitchErrorText(error) {
    if (error instanceof Error) return modelSwitchText(error.message)
    return modelSwitchText(typeof error === 'string' ? error : undefined)
  }

  /**
   * 会话事件窗口里最近一次 compaction/end：它的 seq 和 error（成功结束、或 error 不是非空字符串时是 undefined）。
   * 读不到窗口、没有这样的事件、事件没有数字 seq（认不出是哪一次）时是 undefined。
   * @param {unknown} source ctx.sessions.binding(sessionId).eventSource。
   * @returns {{seq: number, error: string | undefined} | undefined} 最近一次结束事件。
   */
  function modelSwitchCompactionEnd(source) {
    let entries
    try {
      entries = source?.getSnapshot?.()?.entries
    } catch {
      return undefined
    }
    if (!Array.isArray(entries)) return undefined
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index]
      if (entry === null || typeof entry !== 'object' || entry.type !== 'event') continue
      const event = entry.event
      if (event === null || typeof event !== 'object' || event.type !== 'compaction/end') continue
      if (typeof event.seq !== 'number' || !Number.isFinite(event.seq)) return undefined
      const error = event.data?.error
      return { seq: event.seq, error: modelSwitchText(typeof error === 'string' ? error : undefined) }
    }
    return undefined
  }

  /**
   * 压缩失败后抽屉怎么显示。
   * 这次尝试的 compaction/end 写的 error 是「总结不比原文短」：压缩不了（'short'）。
   * 客户端拿不到事件时看压缩前估算的要重新读入的量：小于 MODEL_SWITCH_ALREADY_SHORT_TOKENS 也算 'short'。
   * 其余（别的错误、命令没跑成、拿不到事件且估算不小或拿不到）照旧红字（'failed'）。
   * @param {{ran: boolean, error?: string, reloadTokens?: number}} seen 命令跑过没有、这次 compaction/end 的 error、压缩前的估算。
   * @returns {'short' | 'failed'} 显示哪一种。
   */
  function modelSwitchCompactOutcome({ ran, error, reloadTokens }) {
    if (ran !== true) return 'failed'
    const text = modelSwitchText(error)
    if (text !== undefined) return text.includes(MODEL_SWITCH_NOT_SMALLER) ? 'short' : 'failed'
    return modelSwitchCount(reloadTokens) && reloadTokens < MODEL_SWITCH_ALREADY_SHORT_TOKENS ? 'short' : 'failed'
  }

  /**
   * 判 `/compact` 的回答（判断的办法照 dsh-workbench 的 runRetitle 和 dsh-muse 的 runCompact）。
   * - 宿主拒绝（`ok` 不是 true）：原因取 `error.message`，没有就取 `error.code`；压缩没跑（`ran: false`）。
   * - 宿主不认识 `/compact`（没有回答体）：失败，标成 `unknown`，没有原因；压缩没跑。
   * - 命令自己报错（`value.result.kind === 'error'`）：原因取 `value.result.text`；压缩跑过了（`ran: true`），会话日志里可能有这次的 `compaction/end`。
   * - 其余算成功。
   * @param {unknown} result remote.commands.execute 的回答。
   * @returns {{ok: true} | {ok: false, reason: string | undefined, unknown: boolean, ran: boolean}} 判出来的结果。
   */
  function modelSwitchParseCompact(result) {
    if (result === null || typeof result !== 'object' || result.ok !== true) {
      return { ok: false, reason: modelSwitchRemoteReason(result), unknown: false, ran: false }
    }
    const value = result.value
    if (value === undefined) return { ok: false, reason: undefined, unknown: true, ran: false }
    const inner = value !== null && typeof value === 'object' ? value.result : undefined
    if (inner !== null && typeof inner === 'object' && inner.kind === 'error') {
      return { ok: false, reason: modelSwitchText(inner.text), unknown: false, ran: true }
    }
    return { ok: true }
  }

  /**
   * 对一个会话执行 `/compact`，把回答判成成功或失败。
   * @param {(sessionId: string, line: string, attachments: unknown[]) => Promise<unknown>} execute DSH 的 remote.commands.execute。
   * @param {string} sessionId 会话 id。
   * @returns {Promise<{ok: true} | {ok: false, reason: string | undefined, unknown: boolean, ran: boolean}>} 判出来的结果。
   */
  async function modelSwitchRunCompact(execute, sessionId) {
    let result
    try {
      result = await execute(sessionId, '/compact', [])
    } catch (error) {
      return { ok: false, reason: modelSwitchErrorText(error), unknown: false, ran: false }
    }
    return modelSwitchParseCompact(result)
  }

  /**
   * 模型菜单里显示的名字：按提供商和模型从目录里找，找不到就用模型 ID。
   * @param {unknown} catalog remote.models.catalog() 的 `value`。
   * @param {{provider: string, model: string} | null | undefined} selection 一次模型选择。
   * @param {{hideMissing?: boolean}} options 「换回」只在目录读到后才排除已下架的模型。
   * @returns {string} 显示名；没有选择或要隐藏时是空串。
   */
  function modelSwitchCatalogName(catalog, selection, { hideMissing = false } = {}) {
    if (selection === null || selection === undefined) return ''
    if (!Array.isArray(catalog?.groups)) return selection.model
    if (Array.isArray(catalog.failures) && catalog.failures.some(item => item?.id === selection.provider)) return selection.model
    const group = catalog.groups.find(item => item?.id === selection.provider)
    const found = Array.isArray(group?.models) && group.models.find(item => item?.id === selection.model)
    if (!found && hideMissing) return ''
    return modelSwitchText(found?.name) ?? selection.model
  }

  /**
   * 这台机器上是不是关掉了提示。
   * @param {{getItem: (key: string) => string | null} | undefined} storage 本地存储。
   * @returns {boolean} 关掉了是 true；读不到时按没关算。
   */
  function modelSwitchHintOff(storage) {
    try {
      return storage?.getItem(MODEL_SWITCH_HINT_KEY) === '1'
    } catch {
      return false
    }
  }

  /**
   * 记下提示开着还是关着。
   * @param {{setItem: (key: string, value: string) => void} | undefined} storage 本地存储。
   * @param {boolean} off 关掉是 true。
   * @returns {boolean} 写进去了没有。
   */
  function modelSwitchWriteHintOff(storage, off) {
    try {
      if (typeof storage?.setItem !== 'function') return false
      storage.setItem(MODEL_SWITCH_HINT_KEY, off ? '1' : '0')
      return true
    } catch {
      return false
    }
  }

  /**
   * 抽屉里的红字：压缩失败或换回失败，带上宿主给的原因；没有原因时只写「…失败」。
   * @param {(key: string, params?: object) => string} t 词条函数。
   * @param {'compact' | 'revert'} kind 哪一步失败。
   * @param {string | undefined} reason 宿主给的原因。
   * @returns {string} 红字。
   */
  function modelSwitchFailureText(t, kind, reason) {
    const key = kind === 'revert' ? 'modelSwitch.revertFailed' : 'modelSwitch.compactFailed'
    const bare = kind === 'revert' ? 'modelSwitch.revertFailedBare' : 'modelSwitch.compactFailedBare'
    return modelSwitchText(reason) === undefined ? t(bare) : t(key, { reason })
  }

  // ---- src/client/model-switch.js ----
  /**
   * 切换模型提示（dsh-workbench/model-switch 的网页部分）：会话中途
   * 换模型时，输入框上方滑出一张抽屉，说明新模型没有这段对话的缓存、要重新读取前面的内容，可以先压缩或换回原模型。
   *
   * 抽屉是 conversation.input.dock 的一个条目。这是 list 插槽，注册必须用 id；写成 key 整个客户端入口会激活失败。
   * order 给 200：list 插槽按 order 升序从上到下排，dock 条目排在输入框前面，所以 order 越大越靠近输入框。
   *
   * 样子照抄 DSH 原生排队抽屉（dsh-client-ui-conversation/src/client/queue/QueueDock.module.css）：外壳的宽度是输入框卡片
   * 的宽度减两个 --dsh-composer-dock-inset，负的下边距 = 条目间隔 + 压进输入框的 3 像素；面板只有上面两个角是
   * --dsw-radius-lg 圆角，底色 --dsw-specific-menu 加 --dsw-menu-backdrop-filter，0.5 像素 --dsw-alias-border-l1、没有下边
   * （输入框卡片自己的上边把它收口）。文字、按钮、出现和收起的规则不变。
   * 面板收起时（刚挂上、正在收回）整块不画：它自己上下各有 2 像素的内边距，不藏起来会在输入框上面露出一条。
   * 输入框卡片（[data-composer-card]）的样式一点不改，也不用 :has()：输入框卡片是 position: relative 且排在抽屉后面，
   * 重叠时它自然盖在上面。
   *
   * 每个功能行一个模块，由 scripts/build-client.mjs 按顺序拼进 lib/client.js：模块之间共用同一个作用域，
   * 所以本模块的顶层名字都带 modelSwitch／MODEL_SWITCH／ModelSwitch 标记，不能和别的模块重名。
   */

  /** 本功能要的 DSH 服务（并进 main.js 的 INJECT，去重）。 */
  const MODEL_SWITCH_INJECT = ['slots', 'remote', 'remote.session', 'remote.models', 'remote.commands', 'sessions']

  /** 抽屉在 conversation.input.dock 里的顺序：排在任务面板（0）、队列（20）和工作台别的条目（1、100、101）之后，紧贴输入框。 */
  const MODEL_SWITCH_ORDER = 200

  /** 本功能的中文界面文字；键以 `modelSwitch.` 开头。 */
  const MODEL_SWITCH_ZH = {
    'modelSwitch.label': '切换模型提示',
    'modelSwitch.body': '切换到 {model} 后，需要重新读取前面约 {N} Token，下一条消息的用量可能增加。压缩上下文可以减少需要重新读取的内容。',
    'modelSwitch.bodyBare': '切换到 {model} 后，需要重新读取前面的内容，下一条消息的用量可能增加。压缩上下文可以减少需要重新读取的内容。',
    'modelSwitch.compactableTooShort': '本次压缩未能减少上下文。',
    'modelSwitch.compact': '压缩',
    'modelSwitch.revert': '换回',
    'modelSwitch.never': '不再提示',
    'modelSwitch.compacting': '正在压缩…',
    'modelSwitch.compactFailed': '压缩失败：{reason}',
    'modelSwitch.compactFailedBare': '无法压缩对话，请重试',
    'modelSwitch.revertFailed': '换回失败：{reason}',
    'modelSwitch.revertFailedBare': '无法换回原模型，请重试',
  }

  /** 本功能的英文界面文字，键和 MODEL_SWITCH_ZH 一一对应。 */
  const MODEL_SWITCH_EN = {
    'modelSwitch.label': 'Model switch prompt',
    'modelSwitch.body': 'Switching to {model} may require rereading about {N} tokens and increase usage for the next message. Compacting the context can reduce the amount to reread.',
    'modelSwitch.bodyBare': 'Switching to {model} may require rereading earlier content and increase usage for the next message. Compacting the context can reduce the amount to reread.',
    'modelSwitch.compactableTooShort': 'This compaction did not reduce the context size.',
    'modelSwitch.compact': 'Compact',
    'modelSwitch.revert': 'Switch back to',
    'modelSwitch.never': "Don't show again",
    'modelSwitch.compacting': 'Compacting context…',
    'modelSwitch.compactFailed': 'Compact failed: {reason}',
    'modelSwitch.compactFailedBare': 'Could not compact the conversation. Try again.',
    'modelSwitch.revertFailed': 'Switch back failed: {reason}',
    'modelSwitch.revertFailedBare': 'Could not switch back to the previous model. Try again.',
  }

  /**
   * 抽屉的样式。外壳和面板照 DSH 原生排队抽屉的变量和尺寸；颜色用 DSH 的 --dsw-* 变量，跟着深浅色走。
   * 不放关闭用的小叉，不做悬停才出现的东西。
   */
  const MODEL_SWITCH_CSS = `
  .dwb-msw-drawer{box-sizing:border-box;flex:none;width:calc(100% - var(--dsh-composer-side-clearance) - var(--dsh-composer-side-clearance) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset));max-width:calc(var(--dsh-composer-card-max-width) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset));margin:0 auto calc(0px - var(--dsh-composer-stack-gap) - 3px);padding:0 var(--dsh-composer-dock-inset)}
  .dwb-msw-panel{position:relative;isolation:isolate;overflow:hidden;container-type:inline-size;width:100%;padding:2px 0;border-radius:var(--dsw-radius-lg) var(--dsw-radius-lg) 0 0;visibility:hidden;transition:visibility 0s linear 180ms}
  .dwb-msw-drawer[data-open] .dwb-msw-panel{visibility:visible;transition-delay:0s}
  .dwb-msw-panel::before{position:absolute;z-index:-1;inset:0;border-radius:inherit;background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);content:'';pointer-events:none}
  .dwb-msw-panel::after{position:absolute;inset:0;border:.5px solid var(--dsw-alias-border-l1);border-bottom:none;border-radius:inherit;content:'';pointer-events:none}
  .dwb-msw-grow{display:grid;grid-template-rows:0fr;transition:grid-template-rows 180ms ease-out}
  .dwb-msw-drawer[data-open] .dwb-msw-grow{grid-template-rows:1fr}
  .dwb-msw-clip{overflow:hidden;min-height:0}
  .dwb-msw-body{display:grid;gap:8px;align-content:center;padding:10px 12px}
  .dwb-msw-text{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
  .dwb-msw-status{display:flex;align-items:center;gap:6px;margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
  .dwb-msw-status[data-tone=error]{color:var(--dsw-alias-state-error-primary)}
  .dwb-msw-spin{display:inline-flex;animation:dwb-msw-spin 1s linear infinite}
  @keyframes dwb-msw-spin{to{transform:rotate(360deg)}}
  .dwb-msw-actions{display:flex;flex-wrap:wrap;gap:8px}
  .dwb-msw-swap{min-width:0;white-space:nowrap}
  .dwb-msw-swap-model{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
  /* 窄宽度：三个操作排在同一行，「换回」最多 180 像素宽，模型名太长用省略号截断。用容器查询，右侧栏里的会话也适用。 */
  @container (max-width:440px){
  .dwb-msw-actions{flex-wrap:nowrap}
  .dwb-msw-actions>button{flex:none}
  .dwb-msw-actions>.dwb-msw-swap{flex:0 1 auto;max-width:180px}
  }
  @media (prefers-reduced-motion:reduce){.dwb-msw-spin{animation:none}.dwb-msw-grow{transition:none}}
  `

  // ---------- 「不再提示」的开关 ----------

  /** 订阅「不再提示」变化的回调。 */
  const modelSwitchHintListeners = new Set()

  /** 本地存储写不进去时先记在内存里，至少本次打开的窗口里生效；写进去了就跟着存储。 */
  let modelSwitchHintMemory

  /** 通知订阅者：值变了或者别的窗口改了。 */
  function modelSwitchHintNotify() {
    for (const listener of [...modelSwitchHintListeners]) listener()
  }

  /** 别的窗口改了这个键：跟着变。 */
  function modelSwitchHintOnStorage(event) {
    const key = event !== null && typeof event === 'object' ? event.key : undefined
    if (key !== undefined && key !== null && key !== MODEL_SWITCH_HINT_KEY) return
    modelSwitchHintMemory = undefined
    modelSwitchHintNotify()
  }

  /**
   * 「不再提示」的读写：抽屉里的按钮和模型页的开关共用这一个。读同一个 localStorage 键，点一下立刻生效，不进「保存」。
   */
  function modelSwitchStorage() {
    try { return globalThis.localStorage } catch { return undefined }
  }
  const modelSwitchHint = {
    getSnapshot: () => modelSwitchHintMemory ?? modelSwitchHintOff(modelSwitchStorage()),
    subscribe: (listener) => {
      modelSwitchHintListeners.add(listener)
      return () => { modelSwitchHintListeners.delete(listener) }
    },
    set: (off) => {
      const written = modelSwitchWriteHintOff(modelSwitchStorage(), off)
      modelSwitchHintMemory = written ? undefined : off
      modelSwitchHintNotify()
    },
  }

  // ---------- 行配置：门槛 ----------

  /** 行配置路由（宿主是真身）。 */
  const MODEL_SWITCH_CONFIG_PATH = 'api/dsh-workbench.model-switch.config'

  /** 订阅门槛变化的回调。 */
  const modelSwitchConfigListeners = new Set()

  /** 首次读取结束后即可判断是否提示。后续刷新失败时保留上次的门槛。 */
  let modelSwitchConfigSnapshot = { ready: false, minReloadTokens: undefined }

  let modelSwitchConfigGeneration = 0

  /** 通知订阅者：门槛读到了。 */
  function modelSwitchConfigNotify() {
    for (const listener of [...modelSwitchConfigListeners]) listener()
  }

  /**
   * 挂载、重连和插件配置变化时读取门槛，旧请求的结果不能覆盖新配置。
   */
  const modelSwitchConfig = {
    getSnapshot: () => modelSwitchConfigSnapshot,
    subscribe: (listener) => {
      modelSwitchConfigListeners.add(listener)
      return () => { modelSwitchConfigListeners.delete(listener) }
    },
    load: () => {
      const generation = ++modelSwitchConfigGeneration
      void (async () => {
        let minReloadTokens
        try {
          const signal = typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(5000) : undefined
          const response = await fetch(MODEL_SWITCH_CONFIG_PATH, { credentials: 'same-origin', signal })
          if (response.ok) {
            const value = (await response.json())?.minReloadTokens
            if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) minReloadTokens = value
          }
        } catch {
          // 首次读取失败时保留原来的无门槛行为。
        }
        if (generation !== modelSwitchConfigGeneration) return
        modelSwitchConfigSnapshot = { ready: true, minReloadTokens: minReloadTokens ?? modelSwitchConfigSnapshot.minReloadTokens }
        modelSwitchConfigNotify()
      })()
    },
  }

  // ---------- 这一对不再显示 ----------

  /** 按会话记「这一对已经不再显示」（压缩成功过，或压缩不了）；只记在内存里，刷新后可能再出现一次。 */
  const modelSwitchDismissed = new Map()
  const modelSwitchOperations = new Map()
  const modelSwitchWatchers = new Set()
  function watchModelSwitchOperation(listener) {
    modelSwitchWatchers.add(listener)
    return () => modelSwitchWatchers.delete(listener)
  }

  /**
   * 这个会话里已经不再显示的那些对。
   * @param {string} sessionId 会话 id。
   * @returns {Set<string>} 这一对们的键。
   */
  function modelSwitchDismissedOf(sessionId) {
    let dismissed = modelSwitchDismissed.get(sessionId)
    if (dismissed === undefined) {
      dismissed = new Set()
      modelSwitchDismissed.set(sessionId, dismissed)
    }
    return dismissed
  }

  /**
   * 会话事件窗口；读不到就是 undefined。
   * @param {{ctx: object}} app 入口上下文。
   * @param {string} sessionId 会话 id。
   * @returns {unknown} ctx.sessions.binding(sessionId).eventSource。
   */
  function modelSwitchEventSource(app, sessionId) {
    try {
      return app.ctx.sessions.binding(sessionId)?.eventSource
    } catch {
      return undefined
    }
  }

  /**
   * 等这次尝试的 compaction/end 到事件窗口里：每 100 毫秒看一次，最多看 10 次（约 1 秒）。
   * 窗口里有比按下「压缩」之前更新的结束事件就算到了；读不到事件窗口时不等。
   * @param {unknown} source 会话事件窗口。
   * @param {{seq: number, error: string | undefined} | undefined} before 按下「压缩」之前最近一次 compaction/end。
   * @returns {Promise<{seq: number, error: string | undefined} | undefined>} 这次尝试的结束事件；没等到是 undefined。
   */
  async function modelSwitchWaitCompactionEnd(source, before) {
    if (source === null || source === undefined || typeof source.getSnapshot !== 'function') return undefined
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const after = modelSwitchCompactionEnd(source)
      if (after !== undefined && (before === undefined || after.seq > before.seq)) return after
      if (attempt < 9) await new Promise(resolve => setTimeout(resolve, 100))
    }
    return undefined
  }

  // ---------- 小工具 ----------

  /**
   * 界面语言：读 DSH 的 locale 快照；读不到时按词典里「压缩」按钮的字认（中文界面里不能写「29K」）。
   * @param {{ctx: object, t: (key: string) => string}} app 入口上下文。
   * @returns {string} 语言标记；'zh' 开头算中文，其余按英文。
   */
  function modelSwitchLang(app) {
    try {
      const active = app.ctx.locale?.getSnapshot?.()?.active
      if (typeof active === 'string' && active !== '') return active
    } catch {
      // 读不到语言：按词典认。
    }
    return app.t('modelSwitch.compact') === MODEL_SWITCH_ZH['modelSwitch.compact'] ? 'zh' : 'en'
  }

  /** 系统开了「减少动态效果」时不做动画。 */
  function modelSwitchMotionOff() {
    try {
      return window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true
    } catch {
      return false
    }
  }

  /**
   * 等画面画完两帧再执行；返回撤销函数。没有 requestAnimationFrame 的环境（测试）直接执行。
   * @param {() => void} callback 要执行的事。
   * @returns {() => void} 撤销函数。
   */
  function modelSwitchAfterPaint(callback) {
    if (typeof requestAnimationFrame !== 'function') {
      callback()
      return () => {}
    }
    let second = 0
    const first = requestAnimationFrame(() => { second = requestAnimationFrame(callback) })
    return () => {
      cancelAnimationFrame(first)
      if (second !== 0) cancelAnimationFrame(second)
    }
  }

  /** useSyncExternalStore 用的空订阅。 */
  const modelSwitchNoopSubscribe = () => () => {}

  /**
   * 同一连接里打开的抽屉共享目录，跟随 DSH 模型菜单的通知刷新。最后一个抽屉收回后丢掉目录。
   * @param {object} ctx 客户端上下文。remote.models 每次读取都可能是新代理。
   * @returns {object} 给 useSyncExternalStore 的目录订阅。
   */
  function createModelSwitchCatalog(ctx) {
    const listeners = new Set()
    let disposers = []
    let generation = 0
    let catalog
    async function refresh() {
      const request = ++generation
      let result
      try { result = await ctx.remote.models.catalog() } catch { /* 读不到时仍可按模型 ID 换回。 */ }
      if (request !== generation) return
      catalog = result?.ok === true ? result.value : undefined
      for (const listener of listeners) listener()
    }
    return {
      getSnapshot: () => catalog,
      subscribe(listener) {
        listeners.add(listener)
        if (listeners.size === 1) {
          disposers = [
            ctx.on('connection/reset', refresh),
            ctx.remote.$on('llm/adapters-updated', refresh),
            ctx.remote.$on('llm/models-updated', refresh),
            ctx.remote.$on('settings/document-updated', refresh),
            ctx.remote.$on('credentials/record-updated', refresh),
            ctx.remote.$on('credentials/reference-updated', refresh),
          ]
          void refresh()
        }
        return () => {
          listeners.delete(listener)
          if (listeners.size) return
          generation++
          catalog = undefined
          for (const dispose of disposers) dispose()
          disposers = []
        }
      },
    }
  }

  /**
   * 要重新读入的量：平时是 DSH 给下一条请求算的占用（projectedTokens）。
   * 最近一次影响上下文的是压缩、之后还没有带用量的请求时，被压掉的部分按「上次请求的实际输入 ÷ 同一时刻 DSH 的估算」
   * 的比例校正（DSH 按它自己的估算减掉被压掉的部分，估算比实际少算时这个数会虚高）。
   * 拿不到同一时刻的估算（没有 contextBreakdown）时当作拿不到：没有可靠数字，门槛也不比，照旧显示。
   * @param {{ctx: object}} app 入口上下文。
   * @param {string} sessionId 会话 id。
   * @param {unknown} pressure contextPressure 投影的快照。
   * @param {unknown} breakdown contextBreakdown 投影的快照。
   * @returns {number | undefined} 要重新读入的量；没有可靠数字是 undefined。
   */
  function useModelSwitchReload(app, sessionId, pressure, breakdown) {
    const source = useMemo(() => modelSwitchEventSource(app, sessionId), [app, sessionId])
    const subscribe = useCallback((listener) => source?.subscribe?.(listener) ?? (() => {}), [source])
    const getSince = useCallback(() => modelSwitchCompactionSinceUsage(source), [source])
    // 事件窗口变了（压缩到了、之后又发了消息）就重算。
    const since = useSyncExternalStore(subscribe, getSince)
    return since === undefined
      ? modelSwitchReloadTokens(pressure)
      : modelSwitchCorrectedReload(pressure, breakdown, since.shadowedTokens)
  }

  // ---------- 抽屉 ----------

  /**
   * 抽屉本体。出现规则是纯函数 modelSwitchShouldShow；这里只管滑出、收回、三个操作和压缩不了时的那一句说明。
   * @param {{app: object, sessionId: string, view: object | undefined, reloadTokens: number | undefined}} props 入口上下文、会话 id、读到的投影、要重新读入的量（没有可靠数字是 undefined）。
   * @returns {unknown} React 节点；不该出现、收回放完后是 null。
   */
  function ModelSwitchDrawer({ app, sessionId, view, reloadTokens }) {
    const t = app.t
    const hintOff = useSyncExternalStore(modelSwitchHint.subscribe, modelSwitchHint.getSnapshot)
    const config = useSyncExternalStore(modelSwitchConfig.subscribe, modelSwitchConfig.getSnapshot)
    const dismissed = modelSwitchDismissedOf(sessionId)
    const [, bump] = useState(0)
    // idle | compacting | reverting
    const phase = useSyncExternalStore(watchModelSwitchOperation, () => modelSwitchOperations.get(sessionId) ?? 'idle')
    const setPhase = value => {
      if (value === 'idle') modelSwitchOperations.delete(sessionId)
      else modelSwitchOperations.set(sessionId, value)
      for (const listener of modelSwitchWatchers) listener()
    }
    const [failure, setFailure] = useState(undefined)
    // 正在显示「压缩不了」那句说明的那一对；说明显示约 4 秒后收起。
    const [notice, setNotice] = useState(null)
    const lastUsed = view?.lastUsed ?? null
    const next = view?.next ?? null
    // 这一对的键；变了就是换了一对。
    const pair = lastUsed !== null && next !== null ? modelSwitchPairKey(lastUsed, next) : null
    // 行配置还没读到时先不出现（免得短会话先滑出来再收回）；读到后按门槛决定。
    const wanted = config.ready
      && modelSwitchShouldShow(view, { hintOff, dismissed, reloadTokens, minReloadTokens: config.minReloadTokens })
    // 说明还在显示时抽屉先留着：这一对已经不再显示，但说明还没到收起的时间。
    const holding = notice !== null && notice === pair
    const present = wanted || holding
    // shown：抽屉还在页面上（收回动画放完才卸载）；open：data-open，滑出还是收回。
    const [shown, setShown] = useState(wanted)
    const [open, setOpen] = useState(false)
    const directory = app.modelSwitchCatalog
    const catalog = useSyncExternalStore(shown || present ? directory.subscribe : modelSwitchNoopSubscribe, directory.getSnapshot)

    // 出现：先挂上 DOM（收起状态），下一帧再打开，滑出的过渡才会跑。
    useEffect(() => {
      if (present) setShown(true)
    }, [present])
    useEffect(() => {
      if (!shown || !present) return undefined
      return modelSwitchAfterPaint(() => setOpen(true))
    }, [shown, present])
    // 收回：去掉 data-open，放完 180 毫秒再卸载；系统开了「减少动态效果」时不做动画，直接卸载。
    useEffect(() => {
      if (present) return undefined
      setOpen(false)
      setFailure(undefined)
      if (modelSwitchMotionOff()) {
        setShown(false)
        return undefined
      }
      const timer = setTimeout(() => setShown(false), MODEL_SWITCH_MS)
      return () => { clearTimeout(timer) }
    }, [present])
    // 换了模型就是新的一对：上一对的红字和说明不带过来。红字按这一对的键记，渲染时再核一次，换对的那一帧也不会闪。
    useEffect(() => { setFailure(undefined); setNotice(null) }, [pair])
    // 说明显示约 4 秒后收起。
    useEffect(() => {
      if (notice === null) return undefined
      const timer = setTimeout(() => setNotice(null), MODEL_SWITCH_SHORT_NOTICE_MS)
      return () => { clearTimeout(timer) }
    }, [notice])

    if (!shown) return null

    const busy = phase !== 'idle'
    const nextName = modelSwitchCatalogName(catalog, next)
    const lastName = modelSwitchCatalogName(catalog, lastUsed, { hideMissing: true })

    const onCompact = async () => {
      if (modelSwitchOperations.has(sessionId)) return
      setPhase('compacting')
      setFailure(undefined)
      // 按下之前最近一次 compaction/end：之后只认比它新的结束事件，免得把上一次留下的错误当这次的原因。
      const source = modelSwitchEventSource(app, sessionId)
      const before = modelSwitchCompactionEnd(source)
      const answer = await modelSwitchRunCompact(app.ctx.remote.commands.execute, sessionId)
      if (answer.ok) {
        // 记下这一对：抽屉收回；换到别的模型算新的一对，照常出现。
        if (pair !== null) dismissed.add(pair)
        setPhase('idle')
        bump(count => count + 1)
        return
      }
      // 命令跑过了才等这次的 compaction/end；宿主拒绝、宿主不认识 /compact 时没有事件可等。
      const seen = answer.ran ? await modelSwitchWaitCompactionEnd(source, before) : undefined
      setPhase('idle')
      if (modelSwitchCompactOutcome({ ran: answer.ran, error: seen?.error, reloadTokens }) === 'short') {
        // 这一对压缩不了：抽屉只显示一句说明，约 4 秒后收起；这一对之后不再出现。
        if (pair !== null) {
          dismissed.add(pair)
          setNotice(pair)
        }
        return
      }
      setFailure({ kind: 'compact', reason: answer.reason, pair })
    }

    const onRevert = async () => {
      if (modelSwitchOperations.has(sessionId) || lastUsed === null) return
      setPhase('reverting')
      setFailure(undefined)
      let failed = false
      let reason
      try {
        const result = await app.ctx.remote.session.selectModel({
          sessionId,
          provider: lastUsed.provider,
          model: lastUsed.model,
          ...lastUsed.reasoningEffort === undefined ? {} : { reasoningEffort: lastUsed.reasoningEffort },
        })
        if (result !== null && typeof result === 'object' && result.ok !== true) {
          failed = true
          reason = modelSwitchRemoteReason(result)
        }
      } catch (error) {
        failed = true
        reason = modelSwitchErrorText(error)
      }
      setPhase('idle')
      // 成功时投影自己跟上（next 变成原来的模型），抽屉随之收回。
      if (failed) setFailure({ kind: 'revert', reason, pair })
    }

    const onNever = () => {
      if (busy) return
      modelSwitchHint.set(true)
    }

    return h('section', {
      className: 'dwb-msw-drawer', 'data-open': open ? '' : undefined,
      'data-testid': 'dwb-model-switch', 'aria-label': t('modelSwitch.label'),
    },
      h('div', { className: 'dwb-msw-panel' },
        h('div', { className: 'dwb-msw-grow' },
          h('div', { className: 'dwb-msw-clip' },
            h('div', { className: 'dwb-msw-body' },
              // 压缩不了：只显示这一句，没有正文和按钮。
              holding
                ? h('p', { className: 'dwb-msw-status', role: 'status' }, t('modelSwitch.compactableTooShort'))
                : h(Fragment, null,
                  h('p', { className: 'dwb-msw-text' }, modelSwitchBodyText(t, { model: nextName, reloadTokens, lang: modelSwitchLang(app) })),
                  phase === 'compacting'
                    ? h('p', { className: 'dwb-msw-status', role: 'status' },
                      h('span', { className: 'dwb-msw-spin', 'aria-hidden': true }, h(ui.IconLoadingOutlineRegular, { size: 14 })),
                      t('modelSwitch.compacting'))
                    : failure !== undefined && failure.pair === pair
                      ? h('p', { className: 'dwb-msw-status', 'data-tone': 'error', role: 'alert' },
                        modelSwitchFailureText(t, failure.kind, failure.reason))
                      : null,
                  h('div', { className: 'dwb-msw-actions' },
                    h(ui.Button, { variant: 'primary', size: 'sm', disabled: busy, onClick: onCompact }, t('modelSwitch.compact')),
                    lastName === '' ? null : h(ui.Button, { variant: 'outline', size: 'sm', className: 'dwb-msw-swap', disabled: busy, onClick: onRevert },
                      t('modelSwitch.revert'), ' ', h('span', { className: 'dwb-msw-swap-model' }, lastName)),
                    h(ui.Button, { variant: 'ghost', size: 'sm', disabled: busy, onClick: onNever }, t('modelSwitch.never')))))))))
  }

  // ---------- dock 条目 ----------

  /**
   * 走 dock 条目给的标准属性 useProjection 读投影。
   * @param {{app: object, sessionId: string, useProjection: (name: string) => unknown}} props 插槽属性加入口上下文。
   * @returns {unknown} React 节点。
   */
  function ModelSwitchProjected({ app, sessionId, useProjection }) {
    const view = modelSwitchCachedView(useProjection('modelSelection'))
    // DSH 给下一条请求算的占用：换模型后要重新读入的量；和它现在的估算构成。
    const pressure = useProjection('contextPressure')
    const breakdown = useProjection('contextBreakdown')
    const reloadTokens = useModelSwitchReload(app, sessionId, pressure, breakdown)
    return h(ModelSwitchDrawer, { app, sessionId, view, reloadTokens })
  }

  // ---------- 模型页的开关 ----------

  /**
   * 模型页标题行右边的「切换模型时提示」开关。只有「切换模型提示」这一行开着时才显示；读写同一个 localStorage 键，
   * 点一下立刻生效，不进「保存」。
   * @param {{app: object}} props 模型页的入口上下文（app.features 是工作台的功能清单）。
   * @returns {unknown} React 节点；这一行没开时是 null。
   */
  function ModelSwitchToggle({ app }) {
    const features = app.features
    const enabled = useSyncExternalStore(features?.subscribe ?? modelSwitchNoopSubscribe, () => features?.has('model-switch') === true)
    const hintOff = useSyncExternalStore(modelSwitchHint.subscribe, modelSwitchHint.getSnapshot)
    if (!enabled) return null
    const text = app.t('modelSwitchPrompt')
    // 看得见的文字加开关，包在一个 label 里：点文字也能切换；开关自己的名字（aria-label）也是这句话。
    return h('label', { className: 'dms-prompt' },
      h('span', { className: 'dms-prompt-text' }, text),
      h(ui.Switch, {
        checked: !hintOff,
        label: text,
        onChange: (next) => { modelSwitchHint.set(!next) },
      }))
  }

  // ---------- 挂载 ----------

  /**
   * 挂「切换模型提示」这一行的界面：注册输入框上方的 dock 条目、挂样式、监听别的窗口改「不再提示」。
   * @param {{ctx: object}} app 工作台网页端的入口上下文。
   * @returns {() => void} 撤销函数。
   */
  function applyModelSwitch(app) {
    const { ctx } = app
    const dockApp = { ...app, modelSwitchCatalog: createModelSwitchCatalog(ctx) }
    modelSwitchConfig.load()
    const disposers = [
      () => {
        modelSwitchConfigGeneration++
        modelSwitchConfigSnapshot = { ready: false, minReloadTokens: undefined }
      },
      ctx.on('connection/reset', modelSwitchConfig.load),
      ctx.remote.$on('plugin-manager/changed', modelSwitchConfig.load),
      ctx.slots.inject('conversation.input.dock', () => ctx.slots.register(
        { name: 'conversation.input.dock', id: 'dsh-workbench-model-switch', order: MODEL_SWITCH_ORDER, locale: PACKAGE_NAME },
        (props) => h(ModelSwitchProjected, { ...props, app: dockApp }))),
      mountModuleStyle('dsh-workbench-model-switch', MODEL_SWITCH_CSS),
    ]
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('storage', modelSwitchHintOnStorage)
      disposers.push(() => { window.removeEventListener('storage', modelSwitchHintOnStorage) })
    }
    return () => { for (const dispose of disposers.reverse()) dispose() }
  }

  defineFeature('model-switch', { inject: MODEL_SWITCH_INJECT, zh: MODEL_SWITCH_ZH, en: MODEL_SWITCH_EN, mount: applyModelSwitch })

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
