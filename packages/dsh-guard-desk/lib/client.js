/** dsh-guard-desk 的浏览器端：由 scripts/build-packs.mjs 从 src/client 生成，不要手改。 */
window.__ModuleLoader__.load({
  id: 'dsh-guard-desk',
  factory: require => {
  'use strict'
  const React = require('react')
  const ReactDOM = require('react-dom')
  const ui = require('@deepseek-ai/dsh-client-ui-primitives')
  const { createElement: h, Fragment, useState, useEffect, useMemo, useRef, useCallback, useSyncExternalStore } = React
  // ---- src/client/package.js ----
  /** 网页端用到的包名。整包用这里的值；四个台打包时，scripts/build-packs.mjs 把 PACKAGE_NAME 换成各自的包名。 */

  /** 本包的包名：词典的命名空间，也是 DSH 登记插槽时记下的模块名。 */
  const PACKAGE_NAME = 'dsh-guard-desk'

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

  // ---- lib/approval-call.js ----
  /** 宿主审批与网页端读卡前的详情从同一份工具参数提取。仅展示本次调用的实际输入。 */
  function approvalCommandOf({ name, args }) {
    const text = name === 'terminal_send' ? args.text : name === 'run_code' ? args.code
      : name === 'bash' || name === 'pwsh' ? args.command : null
    return typeof text === 'string' ? text : null
  }

  function approvalWorkdirOf({ name, args }, fallback) {
    if (name !== 'bash' && name !== 'pwsh') return null
    const path = args.workdir === undefined ? fallback?.() : args.workdir
    return typeof path === 'string' && path.length ? path : null
  }

  const approvalLines = text => typeof text !== 'string' ? null : text ? text.replace(/\n$/, '').split('\n').length : 0

  // 统计参数中实际给出的增删行。没有旧内容时不读取目标文件，也不推测删了几行。
  function fileChanges({ name, args }) {
    const file = (path, operation, added = null, removed = null) => ({ path, operation, added, removed })
    switch (name) {
      case 'read':
      case 'read_image':
        return [file(args.file_path, 'read')]
      case 'write':
        return [file(args.file_path, 'write', approvalLines(args.content))]
      case 'edit':
        return [{ ...file(args.file_path, 'edit', approvalLines(args.new_string), approvalLines(args.old_string)), perMatch: args.replace_all === true }]
      case 'str_replace_editor':
        switch (args.command) {
          case 'view': return [file(args.path, 'read')]
          case 'create': return [file(args.path, 'add', approvalLines(args.file_text), 0)]
          case 'insert': return [file(args.path, 'edit', approvalLines(args.new_str), 0)]
          case 'str_replace': return [file(args.path, 'edit', approvalLines(args.new_str ?? ''), approvalLines(args.old_str))]
          default: return []
        }
      case 'apply_patch': return patchChanges(args.input)
      default: return []
    }
  }

  /** 保护检查和审批卡共用补丁中的路径与行数。补丁语法校验和实际应用仍由宿主负责。 */
  function patchChanges(input) {
    if (typeof input !== 'string') return []
    const files = []
    let current, canMove = false
    for (const line of input.split(/\r?\n/)) {
      // 更新段行首的空格标记上下文，里面即使写着补丁头也属于原文件。
      const editing = current?.operation === 'edit'
      const header = editing ? line : line.replace(/^\p{White_Space}+/u, '')
      const match = /^\*\*\* (Add File|Update File|Delete File|Move to): /.exec(header)
      if (match) {
        let end = header.length
        while (end > match[0].length && /\p{White_Space}/u.test(header[end - 1])) end--
        const path = header.slice(match[0].length, end)
        if (!path) continue
        if (match[1] === 'Move to') {
          // 移动只给出目标，后面的增删行仍属于这次更新。
          if (canMove) files.push({ path, operation: 'move', added: null, removed: null })
          canMove = false
          continue
        }
        const operation = { 'Add File': 'add', 'Update File': 'edit', 'Delete File': 'delete' }[match[1]]
        const count = operation === 'delete' ? null : 0
        current = { path, operation, added: count, removed: count }
        files.push(current)
        canMove = operation === 'edit'
      } else if (current && current.operation !== 'delete') {
        if (header.startsWith('*** End Patch')) break
        if (!header.startsWith('*** End of File')) canMove = false
        if (line.startsWith('+')) current.added++
        if (editing && line.startsWith('-')) current.removed++
      }
    }
    return files
  }

  // ---- src/client/approval-card-copy.js ----
  /** 审批卡和“审批规则”页新增部分的界面文字。官方已有的词（等待审批、拒绝、允许一次、标题模板）取官方 approval 词典，不在这里重复。 */
  const APCARD_ZH = {
    'apcard.more': '另有 {n} 个审批请求',
    'apcard.allowSession': '当前会话内允许',
    'apcard.scope.exact': '选择“{action}”后，执行完全相同的命令时不再询问。',
    'apcard.scope.safe': '选择“{action}”后，执行 {prefix} 时不再询问。可不带参数，也可仅使用 {args}。',
    'apcard.scope.script': '选择“{action}”后，执行 {prefix} 时不再询问。脚本内容更改后仍然有效。',
    'apcard.scope.file': '选择“{action}”后，对文件 {name} 重复相同操作时不再询问。',
    'apcard.scope.files': '选择“{action}”后，对以上 {n} 个文件重复相同操作时不再询问。',
    'apcard.only.protected-target': '受保护的位置只能逐次允许',
    'apcard.only.destructive': '删除或强制覆盖的命令只能逐次允许',
    'apcard.only.elevated-command': '请求完全权限时，只有部分 gh 查看命令（如 gh pr view）可以在当前会话内允许。',
    'apcard.only.review-denied': '官方自动审查已拒绝此请求，只能逐次处理',
    'apcard.note': '补充说明',
    'apcard.note.placeholder': '补充说明（可选）',
    'apcard.perm': '请求的权限：{mode}',
    'apcard.perm.danger-full-access': '完全权限，不受沙箱限制',
    'apcard.perm.workspace-write': '工作区内修改',
    'apcard.perm.read-only': '仅可查看',
    'apcard.cmdMore': '命令未完全显示，可滚动查看',
    'apcard.modelDescription': '模型说明：{description}',
    'apcard.byModel': '说明由模型填写，实际执行的是以上操作。',
    'apcard.fact.changes': '改动范围',
    'apcard.fact.undo': '能否撤销',
    'apcard.fact.ifRejected': '拒绝以后',
    'apcard.files': '文件清单',
    'apcard.workdir': '工作目录',
    'apcard.resolved': '实际目录',
    'apcard.op.read': '读取',
    'apcard.op.write': '写入',
    'apcard.op.add': '创建',
    'apcard.op.edit': '编辑',
    'apcard.op.delete': '删除',
    'apcard.op.move': '移动',
    'apcard.perMatch': '每处替换',
    'apcard.added': '新增 {n} 行',
    'apcard.removed': '删除 {n} 行',
    'apcard.countSeparator': '，',
    'apcard.fail.note': '无法发送补充说明，审批请求尚未处理。请重试，或清空补充说明后再选择。',
    'apcard.fail.session': '无法登记“当前会话内允许”，审批请求尚未处理。请重试，或改选“允许一次”。',
    'apcard.fail.noteLimit': '补充说明超过 {n} 个字符，请缩短后重试。',
    'apcard.fail.changed': '审批请求已变化，本次选择未生效。',
    'apcard.fail.answer': '无法提交选择，请重试。',
    'rules.saved': '已保存的审批规则',
    'rules.explain.title': '审批说明',
    'rules.explain.description': '请求审批时，由模型用日常语言说明要做什么和原因。对所有会话生效。',
    'rules.explain.off': '关闭',
    'rules.explain.brief': '简短',
    'rules.explain.detailed': '详细',
    'rules.session.title': '各会话内的允许',
    'rules.session.empty': '暂无会话内的允许记录',
    'rules.session.current': '当前会话',
    'rules.session.exact': '{prefix}（仅限完全相同的命令）',
    'rules.session.safe': '{prefix}（可选参数仅限 {args}）',
    'rules.session.script': '{prefix}（仅限完全相同的命令，脚本内容更改后仍然有效）',
    'rules.session.files': '{n} 个文件',
    'rules.session.allowedAt': '{time} 允许',
    'rules.session.forget': '删除',
    'rules.promote.open': '存为审批规则',
    'rules.promote.title': '存为审批规则',
    'rules.promote.confirm': '保存',
    'rules.promoteIssue.lead': '以下几类不能存为审批规则：{list}。',
    'rules.promoteIssue.separator': '、',
    'rules.promoteIssue.files': '文件操作',
    'rules.promoteIssue.sandbox': '指定了沙箱权限的命令',
    'rules.promoteIssue.session-inactive': '所属会话未运行的命令',
    'rules.promoteIssue.other': '其他无法核验的命令',
  }

  /** 英文界面文字，键和 APCARD_ZH 一一对应。 */
  const APCARD_EN = {
    'apcard.more': '{n} more approvals waiting',
    'apcard.allowSession': 'Allow in this session',
    'apcard.scope.exact': 'If you select “{action}”, DSH won’t ask again for this exact command.',
    'apcard.scope.safe': 'If you select “{action}”, DSH won’t ask again for {prefix} with no arguments or any combination of {args}.',
    'apcard.scope.script': 'If you select “{action}”, DSH won’t ask again for {prefix}, even if the script contents change.',
    'apcard.scope.file': 'If you select “{action}”, DSH won’t ask again for the same operation on {name}.',
    'apcard.scope.files': 'If you select “{action}”, DSH won’t ask again for the same operations on the {n} files above.',
    'apcard.only.protected-target': 'Protected locations can only be allowed one call at a time',
    'apcard.only.destructive': 'Commands that delete or force-overwrite can only be allowed one call at a time',
    'apcard.only.elevated-command': 'With full access, only listed gh read-only commands can be allowed in this session.',
    'apcard.only.review-denied': 'Official automatic review rejected this request. It can only be handled one call at a time',
    'apcard.note': 'Note',
    'apcard.note.placeholder': 'Add a note (optional)',
    'apcard.perm': 'Requested permission: {mode}',
    'apcard.perm.danger-full-access': 'Full access, not limited by the sandbox',
    'apcard.perm.workspace-write': 'Workspace Write',
    'apcard.perm.read-only': 'Read Only',
    'apcard.cmdMore': 'The command is not fully shown. Scroll to see the rest.',
    'apcard.modelDescription': 'Model explanation: {description}',
    'apcard.byModel': 'The model wrote this explanation. The operation above is what runs.',
    'apcard.fact.changes': 'Affects',
    'apcard.fact.undo': 'Reversible',
    'apcard.fact.ifRejected': 'If rejected',
    'apcard.files': 'File list',
    'apcard.workdir': 'Working directory',
    'apcard.resolved': 'Resolved directory',
    'apcard.op.read': 'Read',
    'apcard.op.write': 'Write',
    'apcard.op.add': 'Create',
    'apcard.op.edit': 'Edit',
    'apcard.op.delete': 'Delete',
    'apcard.op.move': 'Move',
    'apcard.perMatch': 'Per replacement',
    'apcard.added': '{n} lines added',
    'apcard.removed': '{n} lines removed',
    'apcard.countSeparator': ', ',
    'apcard.fail.note': 'The note was not delivered and this request was not answered. Retry, or clear the note and choose again.',
    'apcard.fail.session': 'Allow in this session could not be registered and this request was not answered. Retry, or choose Allow once.',
    'apcard.fail.noteLimit': 'The note is longer than {n} characters. Shorten it and retry.',
    'apcard.fail.changed': 'The approval request changed. This request was not answered.',
    'apcard.fail.answer': 'The answer was not delivered. Retry.',
    'rules.saved': 'Saved approval rules',
    'rules.explain.title': 'Approval explanations',
    'rules.explain.description': 'When asking for approval, the model explains in everyday language what it will do and why. Applies to all sessions.',
    'rules.explain.off': 'Off',
    'rules.explain.brief': 'Brief',
    'rules.explain.detailed': 'Detailed',
    'rules.session.title': 'Allowed in sessions',
    'rules.session.empty': 'Nothing is allowed for a session yet',
    'rules.session.current': 'Current session',
    'rules.session.exact': '{prefix} (this exact command only)',
    'rules.session.safe': '{prefix} with no arguments or any combination of {args}',
    'rules.session.script': '{prefix} (this exact command only, even if the script contents change)',
    'rules.session.files': '{n} files',
    'rules.session.allowedAt': 'allowed {time}',
    'rules.session.forget': 'Delete',
    'rules.promote.open': 'Save as approval rule',
    'rules.promote.title': 'Save as approval rule',
    'rules.promote.confirm': 'Save',
    'rules.promoteIssue.lead': 'These cannot be saved as approval rules: {list}.',
    'rules.promoteIssue.separator': ', ',
    'rules.promoteIssue.files': 'file operations',
    'rules.promoteIssue.sandbox': 'commands that request sandbox permissions',
    'rules.promoteIssue.session-inactive': 'commands whose session is not running',
    'rules.promoteIssue.other': 'other commands that cannot be verified',
  }

  // ---- src/client/approval-card-model.js ----
  /**
   * 审批卡的纯函数：认读宿主 approval-rules.card 的返回、算范围文字和说明行、判断按键、拼登记意图的请求体，
   * 以及“审批规则”页里会话内允许的排序和不能转存的原因。字段认不出就返回 null，调用方保留逐次应答。
   * 顶层名字都带 approval 前缀：客户端各模块拼进同一个作用域。
   */

  const APPROVAL_FILE_OPERATIONS = new Set(['read', 'write', 'add', 'edit', 'delete', 'move'])
  const APPROVAL_GUARD_KINDS = new Set(['dsh-data', 'workspace-root', 'unverified', 'protected'])
  const APPROVAL_LEVELS = new Set(['off', 'brief', 'detailed'])

  const approvalIsText = value => typeof value === 'string'
  const approvalIsTextOrNull = value => value === null || typeof value === 'string'
  const approvalIsCount = value => Number.isSafeInteger(value) && value >= 0
  const approvalIsObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)

  /** 官方的语言字典（`{ en, zh, … }`，值都是字符串，至少有 en）。 */
  function approvalIsLocalized(value) {
    return approvalIsObject(value) && approvalIsText(value.en) && Object.values(value).every(approvalIsText)
  }

  /**
   * 会话内允许的范围（宿主 Scope.target）。
   * @param {unknown} target 宿主给的 target。
   * @returns {boolean} 三种形状之一且字段齐全。
   */
  function approvalTargetKnown(target) {
    if (!approvalIsObject(target)) return false
    if (target.kind === 'subcommand') {
      return Array.isArray(target.prefix) && target.prefix.length > 0 && target.prefix.every(part => approvalIsText(part) && part !== '') &&
        (target.safeArgs === undefined || (Array.isArray(target.safeArgs) &&
          target.safeArgs.every(approvalIsText) && new Set(target.safeArgs).size === target.safeArgs.length))
    }
    if (target.kind === 'exact') return approvalIsText(target.command) && target.command !== ''
    if (target.kind === 'files') {
      return Array.isArray(target.paths) && target.paths.length > 0 && target.paths.every(approvalIsText) &&
        Array.isArray(target.operations) && target.operations.length === target.paths.length
    }
    return false
  }

  function approvalFileKnown(file) {
    return approvalIsObject(file) && approvalIsText(file.path) && APPROVAL_FILE_OPERATIONS.has(file.operation) &&
      (file.added === null || approvalIsCount(file.added)) && (file.removed === null || approvalIsCount(file.removed)) &&
      (file.perMatch === undefined || typeof file.perMatch === 'boolean')
  }

  function approvalExplanationKnown(value) {
    if (value === null) return true
    if (!approvalIsObject(value) || !approvalIsTextOrNull(value.description) || !approvalIsTextOrNull(value.reason)) return false
    return ['changes', 'undo', 'ifRejected'].every(key => value[key] === undefined || approvalIsText(value[key]))
  }

  /**
   * 认读 GET approval-rules.card 的返回。只认宿主接口清单里的字段；多出的字段不看，缺的或类型不对就整张不认。
   * @param {unknown} data 响应体。
   * @param {{ sessionId: string, callId: string }} ids 这张卡所属的会话和调用；宿主回的编号对不上也不认。
   * @returns {object | null} 原样的卡片数据；认不出时 null。
   */
  function approvalCardOf(data, ids) {
    if (!approvalIsObject(data)) return null
    if (data.sessionId !== ids.sessionId || data.callId !== ids.callId) return null
    if (!approvalIsText(data.approvalId) || data.approvalId === '' || !approvalIsText(data.toolName)) return null
    if (!approvalIsCount(data.otherPending) || !Number.isSafeInteger(data.maxNoteChars) || data.maxNoteChars <= 0) return null
    if (!(data.title === null || approvalIsText(data.title) || approvalIsLocalized(data.title))) return null
    if (!approvalIsTextOrNull(data.command) || !Array.isArray(data.files) || !data.files.every(approvalFileKnown)) return null
    if (data.workdir !== undefined && !approvalIsTextOrNull(data.workdir)) return null
    if (data.resolvedWorkdir !== undefined && !approvalIsTextOrNull(data.resolvedWorkdir)) return null
    if (!(data.guard === null || (approvalIsObject(data.guard) && APPROVAL_GUARD_KINDS.has(data.guard.kind)))) return null
    if (!APPROVAL_LEVELS.has(data.level)) return null
    if (typeof data.intentRegistered !== 'boolean' || !approvalIsCount(data.intentSeq)) return null
    if (!approvalExplanationKnown(data.explanation)) return null
    const allow = data.sessionAllow
    if (!approvalIsObject(allow) || typeof allow.eligible !== 'boolean' || !approvalIsTextOrNull(allow.reason)) return null
    if (allow.eligible && !(approvalIsObject(allow.scope) && approvalTargetKnown(allow.scope.target))) return null
    if (allow.scope?.cwd !== undefined && !approvalIsText(allow.scope.cwd)) return null
    return data
  }

  /**
   * 路径的最后一段，用于范围文字里的文件名。
   * @param {string} path 路径。
   * @returns {string} 文件名；路径以分隔符结尾时取前一段。
   */
  function approvalFileName(path) {
    const trimmed = path.replace(/[/\\]+$/, '')
    return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1) || path
  }

  /** 审批卡和规则页用同一份命令范围。只有宿主明确列出的参数可以增减。 */
  function approvalCommandScope(target) {
    if (target.kind === 'exact') return { kind: 'exact', prefix: target.command }
    const prefix = target.prefix.join(' ')
    if (target.safeArgs?.length) return { kind: 'safe', prefix, args: target.safeArgs }
    const script = ['npm', 'pnpm', 'yarn'].includes(target.prefix[0]) && ['test', 'run'].includes(target.prefix[1])
    return { kind: script ? 'script' : 'exact', prefix }
  }

  /**
   * 范围文字要写什么（不含措辞）。
   * @param {object} card approvalCardOf 认过的卡片。
   * @returns {{ key: string, prefix?: string, args?: string[], name?: string, n?: number } | null} 词典键和要填的值；不写字时 null。
   */
  function approvalScopeLine(card) {
    const { eligible, reason, scope } = card.sessionAllow
    if (!eligible) {
      return ['protected-target', 'destructive', 'elevated-command', 'review-denied'].includes(reason)
        ? { key: 'apcard.only.' + reason } : null
    }
    const target = scope.target
    if (target.kind !== 'files') {
      const { kind, ...params } = approvalCommandScope(target)
      return kind === 'exact' ? { key: 'apcard.scope.exact' } : { key: 'apcard.scope.' + kind, ...params }
    }
    return target.paths.length === 1
      ? { key: 'apcard.scope.file', name: approvalFileName(target.paths[0]) }
      : { key: 'apcard.scope.files', n: target.paths.length }
  }

  /**
   * 卡片正文里说明的部分。关闭时什么都不加；简短加原因一行；详细再加三行事实，缺了的不占位。
   * @param {object} card approvalCardOf 认过的卡片。
   * @returns {{ titleFromModel: boolean, description?: string, reason: string | null, facts: Array<[string, string]>, byModel: boolean }}
   *   titleFromModel 表示标题取的是模型写的 description；byModel 表示卡片上出现了模型写的文字。
   */
  function approvalExplainLines(card) {
    const explanation = card.level === 'off' ? null : card.explanation
    if (explanation === null) return { titleFromModel: false, reason: null, facts: [], byModel: false }
    const filled = value => approvalIsText(value) && value.trim() !== ''
    const denied = card.sessionAllow?.reason === 'review-denied'
    const titleFromModel = !denied && card.guard === null && filled(explanation.description) && card.title === explanation.description
    const reason = filled(explanation.reason) ? explanation.reason : null
    // 标题退回官方取值时，里面已经带着模型写的全部理由，不再重复。
    const titles = approvalIsObject(card.title) ? Object.values(card.title) : [card.title]
    if (!denied && !titleFromModel && card.guard === null && reason !== null && titles.some(text => approvalIsText(text) && text.includes(reason)))
      return { titleFromModel, reason: null, facts: [], byModel: true }
    const facts = card.level === 'detailed'
      ? ['changes', 'undo', 'ifRejected'].filter(key => filled(explanation[key])).map(key => [key, explanation[key]])
      : []
    if (denied && filled(explanation.description)) {
      return { titleFromModel, description: explanation.description, reason, facts, byModel: true }
    }
    return { titleFromModel, reason, facts, byModel: titleFromModel || reason !== null || facts.length > 0 }
  }

  const APPROVAL_PERMISSION_MODES = new Set(['read-only', 'workspace-write', 'danger-full-access'])

  /**
   * 说明打开时由工作台写的“请求的权限”。说明会替换官方标题，官方标题里写着的权限就看不到了，所以另写一行。
   * 关闭档、没有请求权限、请求的和当前模式相同（没有放宽）时不写；认不出的值写原文。
   * @param {object} card approvalCardOf 认过的卡片。
   * @returns {{ key: string } | { raw: string } | null} 档位名的词典键，或原文；不写时 null。
   */
  function approvalPermissionLine(card) {
    const requested = card.sandboxPermissions
    if (card.level === 'off' || typeof requested !== 'string' || requested === '') return null
    if (requested === card.sessionAllow.scope?.sandboxMode) return null
    return APPROVAL_PERMISSION_MODES.has(requested) ? { key: 'apcard.perm.' + requested } : { raw: requested }
  }

  /**
   * 卡片上的按键对应哪个选择。照官方审批卡：焦点在输入框、按钮上的 Enter、带 Ctrl/⌘/⌥ 的组合、按住重复、输入法正在选字都不算。
   * Shift+Enter 不归审批卡处理，保留输入框的换行行为。
   * @param {{ key: string, shiftKey?: boolean, ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean, repeat?: boolean,
   *   composing?: boolean, keyCode?: number, inField?: boolean, onButton?: boolean }} key 按键和焦点所在。
   * @returns {'once' | 'reject' | 'ignore' | null} null 表示不归卡片处理（不拦截）；ignore 表示归卡片但这次不应答。
   */
  function approvalKeyChoice(key) {
    if (key.inField) return null
    if (key.key !== 'Enter' && key.key !== 'Escape') return null
    if (key.key === 'Enter' && key.onButton) return null
    if (key.ctrlKey || key.metaKey || key.altKey) return null
    if (key.shiftKey) return null
    if (key.repeat || key.composing || key.keyCode === 229) return 'ignore'
    if (key.key === 'Escape') return 'reject'
    return 'once'
  }

  /**
   * 应答前要不要先登记意图：选了会话内允许、填了补充说明，或者这张卡登记过（要用 false 加空串覆盖）。
   * @param {{ choice: 'once' | 'session' | 'reject', note: string, registered: boolean }} input 选择、补充说明和是否登记过。
   * @returns {boolean} 要先调 intent。
   */
  function approvalNeedsIntent({ choice, note, registered }) {
    return choice === 'session' || note.trim() !== '' || registered
  }

  /**
   * POST approval-rules.intent 的请求体。补充说明只有空白时按没填写，发空串；有正文时原样发。
   * @param {object} card approvalCardOf 认过的卡片。
   * @param {'once' | 'session' | 'reject'} choice 选择。
   * @param {string} note 补充说明原文。
   * @param {number} intentSeq 这次登记的序号，比这条请求发出过的和宿主见过的都大。
   * @returns {{ sessionId: string, callId: string, approvalId: string, intentSeq: number, allowSession: boolean, note: string }} 请求体。
   */
  function approvalIntentBody(card, choice, note, intentSeq) {
    return {
      sessionId: card.sessionId, callId: card.callId, approvalId: card.approvalId, intentSeq,
      allowSession: choice === 'session', note: note.trim() === '' ? '' : note,
    }
  }

  /**
   * 登记失败时卡片上写哪句。
   * @param {'once' | 'session' | 'reject'} choice 选择。
   * @param {string | undefined} code 宿主的错误代码。
   * @returns {string} 词典键。
   */
  function approvalIntentFailure(choice, code) {
    if (code === 'note-limit') return 'apcard.fail.noteLimit'
    if (code === 'request-ended' || code === 'request-changed') return 'apcard.fail.changed'
    return choice === 'session' ? 'apcard.fail.session' : 'apcard.fail.note'
  }

  /**
   * “审批规则”页的会话内允许：当前会话排最前，同一会话里新的在前。
   * @param {Array<{ sessionId: string, createdAt: number }>} entries 宿主 sessions 列表的 entries。
   * @param {string | undefined} currentId 当前打开的会话。
   * @returns {Array<object>} 排好的新数组。
   */
  function approvalSessionRows(entries, currentId) {
    return [...entries].sort((a, b) => {
      const ac = a.sessionId === currentId, bc = b.sessionId === currentId
      if (ac !== bc) return ac ? -1 : 1
      return b.createdAt - a.createdAt
    })
  }

  /**
   * 一条会话内允许不能存为审批规则的原因。宿主的 promotionIssue 对文件操作和放宽沙箱权限都给 unsupported-call，
   * 这里按范围分开写，用户看得懂为什么。
   * @param {{ proposal: object | null, promotionIssue: string | null, scope: object }} entry 会话内允许的一条。
   * @returns {string | null} 原因代码；能存时 null。
   */
  function approvalPromoteIssue(entry) {
    if (entry.proposal) return null
    if (entry.scope?.target?.kind === 'files') return 'files'
    if (entry.scope?.sandboxPermissions != null) return 'sandbox'
    return entry.promotionIssue ?? 'unsupported-call'
  }

  // ---- src/client/approval-card.js ----
  /**
   * 审批卡：在 conversation.composer 链上以优先级 0 接管官方的工具审批（官方在 1，电脑操控授权在 -1 先走）。
   * 卡片的边框、状态条、标题、按钮照官方 ApprovalCard，另加“当前会话内允许”、补充说明一行、等待数量和审批说明。
   *
   * 每条审批从请求出现起只画一张工作台卡。先按聊天节点显示对应命令或文件目标；数据到达后在固定内容区
   * 补充说明、范围和按钮资格，底部按钮槽的位置保持不变。官方详情 slot 可用时优先显示，读卡失败、超时或 409 时仍可逐次应答。
   * 没有 callId 的请求不接管。
   *
   * 应答照宿主回报的接入顺序：选会话内允许、填了补充说明、或这张卡登记过意图时，先 POST intent，成功后核对
   * 官方待审批对象仍是这一个且还能应答，再用它的 answer 应答；登记失败只在卡片上写明，不替用户改选。
   * 其余情况直接走官方应答。正式决定由官方产生，宿主只在官方结果和登记一致时保存会话内允许。
   *
   * 顶层名字都带 ap 前缀：客户端各模块拼进同一个作用域。
   */

  const AP_CARD_STYLE_ID = 'dsh-workbench-approval-card'
  /** 读卡接口的等待上限；超过后继续显示工作台卡的逐次应答内容。 */
  const AP_CARD_READ_TIMEOUT_MS = 5000
  /** 登记意图的等待上限；超过就按登记失败处理，按钮恢复可用。 */
  const AP_CARD_INTENT_TIMEOUT_MS = 10000

  /** 照官方 ApprovalPanel.module.css 的取值；类名用 dwb-ap- 前缀。 */
  const AP_CARD_STYLE = `
  .dwb-ap-root{display:flex;flex-direction:column;align-items:center;padding:8px calc(var(--dsh-composer-side-clearance, 0px) + 16px) 12px}
  .dwb-ap-card{container-type:inline-size;display:flex;flex-direction:column;max-height:60vh;overflow:hidden;width:100%;max-width:var(--dsh-chat-content-width);border:1px solid var(--dsw-alias-state-warn-secondary);border-radius:var(--dsw-radius-xl);background:var(--dsw-specific-input-major);box-shadow:var(--dsw-shadow-lv2);box-sizing:border-box;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2)}
  .dwb-ap-card *{box-sizing:border-box;min-width:0}
  .dwb-ap-strip{display:flex;flex:none;align-items:center;gap:8px;min-height:38px;padding:10px 16px;background:var(--dsw-alias-state-warn-tertiary);color:var(--dsw-alias-state-warn-primary);font-size:13px;line-height:18px}
  .dwb-ap-more{margin-left:auto;font-variant-numeric:tabular-nums}
  .dwb-ap-body{display:flex;flex:0 1 auto;min-height:0;max-height:calc(60vh - 108px);flex-direction:column;gap:6px;overflow-y:auto;padding:12px 16px 0;overscroll-behavior:contain}
  .dwb-ap-explain{display:flex;flex-direction:column;gap:6px;flex:none}
  .dwb-ap-perm{margin:0;color:var(--dsw-alias-state-warn-primary);font-size:13px;line-height:20px;overflow-wrap:anywhere}
  .dwb-ap-title{color:var(--dsw-alias-label-primary);font-size:15px;font-weight:500;line-height:24px;overflow-wrap:anywhere;white-space:pre-wrap}
  .dwb-ap-reason{margin:0;color:var(--dsw-alias-label-secondary);font-size:14px;line-height:22px;overflow-wrap:anywhere;white-space:pre-wrap}
  .dwb-ap-facts{display:grid;grid-template-columns:auto minmax(0,1fr);gap:6px 12px;margin:4px 0 2px;font-size:13px;line-height:20px}
  .dwb-ap-facts dt{color:var(--dsw-alias-label-tertiary);white-space:nowrap}
  .dwb-ap-facts dd{margin:0;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;white-space:pre-wrap}
  .dwb-ap-cmd{flex:none;color:var(--dsw-alias-label-tertiary);font-family:var(--ds-font-family-code);font-size:13px;line-height:20px;word-break:break-all;white-space:pre-wrap;direction:ltr;unicode-bidi:isolate}
  .dwb-ap-command-fallback{display:block;direction:ltr;unicode-bidi:isolate}
  .dwb-ap-workdir{margin:0 0 4px;font-family:var(--dsw-font-family);word-break:normal;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary)}
  .dwb-ap-workdir code{font-family:var(--ds-font-family-code);unicode-bidi:isolate}
  .dwb-ap-cmd:has(.dwb-ap-official-detail:not(:empty)) .dwb-ap-command-fallback{display:none}
  .dwb-ap-files{flex:none;list-style:none;margin:0;padding:0;display:grid;gap:2px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary)}
  .dwb-ap-files li{display:flex;flex-wrap:wrap;gap:0 8px}
  .dwb-ap-files code{font-family:var(--ds-font-family-code);word-break:break-all;color:var(--dsw-alias-label-secondary)}
  .dwb-ap-files .dwb-ap-count{font-variant-numeric:tabular-nums}
  .dwb-ap-cmd-more{overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
  .dwb-ap-by{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
  .dwb-ap-note{display:flex;flex:none;align-items:flex-start;gap:8px;margin:8px 8px 0;min-height:40px;padding:8px 12px 8px 8px;border:.5px solid transparent;border-radius:var(--dsw-radius-md)}
  .dwb-ap-note[data-filled=true],.dwb-ap-note:focus-within{background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-border-l2)}
  .dwb-ap-note-icon{display:grid;flex:0 0 20px;place-items:center;width:20px;height:20px;margin-top:2px;border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary)}
  .dwb-ap-note input{flex:1;min-width:0;padding:0;border:0;outline:0;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:24px}
  .dwb-ap-note input::placeholder{color:var(--dsw-alias-label-caption)}
  .dwb-ap-error{margin:8px 16px 0;color:var(--dsw-alias-state-error-primary);font-size:13px;line-height:20px;overflow-wrap:anywhere}
  .dwb-ap-row{display:grid;flex:none;grid-template-columns:minmax(0,1fr);align-items:center;gap:8px;min-height:68px;padding:8px 16px}
  .dwb-ap-scope{margin:0;color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:20px;overflow-wrap:anywhere}
  .dwb-ap-scope code{font-family:var(--ds-font-family-code);color:var(--dsw-alias-label-secondary)}
  .dwb-ap-arg{display:inline-block;max-width:100%}
  .dwb-ap-actions{display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:8px;width:100%}
  .dwb-ap-actions>button{flex:none;white-space:nowrap;width:max-content}
  .dwb-ap-actions[data-centered]{display:grid;grid-template-columns:minmax(0,1fr) max-content minmax(0,1fr)}
  .dwb-ap-reject{justify-self:end}
  .dwb-ap-session{justify-self:center}
  .dwb-ap-session-placeholder{visibility:hidden;pointer-events:none}
  .dwb-ap-allow-once{justify-self:start}
  .dwb-ap-reject{font-variant-numeric:tabular-nums}
  @media (hover:hover){.dwb-ap-reject:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary);--dsh-button-outline-color:transparent}}
  @container (max-width:320px){.dwb-ap-row{padding-inline:4px}.dwb-ap-actions{column-gap:2px}.dwb-ap-actions .dwb-ap-reject,.dwb-ap-actions .dwb-ap-session,.dwb-ap-actions .dwb-ap-allow-once{padding-inline:4px;font-size:11px}}
  `

  /** 两侧都留得下较宽的按钮时，保持会话许可按钮居中。空间不足时按按钮原宽排版、换行。 */
  function ApprovalActions({ children }) {
    const ref = useRef(null)
    React.useLayoutEffect(() => {
      if (!window.ResizeObserver) return
      const row = ref.current
      const buttons = [...row.children]
      const align = () => {
        const [left, middle, right] = buttons.map(button => button.getBoundingClientRect().width)
        const gap = parseFloat(getComputedStyle(row).columnGap)
        row.toggleAttribute('data-centered', middle + 2 * (Math.max(left, right) + gap) <= row.getBoundingClientRect().width)
      }
      align()
      const observer = new ResizeObserver(align)
      observer.observe(row)
      for (const button of buttons) observer.observe(button)
      return () => observer.disconnect()
    }, [])
    return h('div', { className: 'dwb-ap-actions', ref }, children)
  }

  /** 各官方待审批对象的读卡状态：pending → { status: 'loading' | 'ready' | 'fallback', card?, promise? }。 */
  const apCardStates = new WeakMap()
  /**
   * 各条审批请求的登记状态：`会话\0调用\0审批编号` → { registered, seq }。放在模块级，卡片卸载再挂载（切换会话）
   * 也不丢；读卡时和宿主的 intentRegistered、intentSeq 合并（取或、取大），迟到的读卡结果不会把它调低。
   * 应答以后删除。页面刷新后靠宿主的读卡结果。
   */
  const apIntents = new Map()
  let apBoundaryClass = null

  /**
   * 给请求加等待上限。页面里的 fetch 不一定响应 AbortSignal，所以另用计时器结束等待，同时尽量中止请求。
   * @param {(signal: AbortSignal) => Promise<T>} run 发请求。
   * @param {number} ms 上限。
   * @param {string} code 超时时错误的 code。
   * @returns {Promise<T>} 请求的结果。
   * @template T
   */
  function apWithTimeout(run, ms, code) {
    const abort = new AbortController()
    let timer
    const expired = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error(code)
        error.code = code
        reject(error)
        abort.abort()
      }, ms)
    })
    return Promise.race([run(abort.signal), expired]).finally(() => clearTimeout(timer))
  }

  /**
   * 读一张卡。超时、非 200、字段认不出都算失败。
   * @param {{ sessionId: string, callId: string }} ids 会话和调用编号。
   * @returns {Promise<object>} approvalCardOf 认过的卡片。
   */
  function apReadCard(ids) {
    return apWithTimeout(async signal => {
      const response = await fetch('/api/dsh-workbench.approval-rules.card?' + new URLSearchParams(ids), { signal })
      if (!response.ok) throw new Error('card-' + response.status)
      const card = approvalCardOf(await response.json(), ids)
      if (card === null) throw new Error('card-shape')
      return card
    }, AP_CARD_READ_TIMEOUT_MS, 'card-timeout')
  }

  /**
   * 登记补充说明和会话内允许的意图。
   * @param {object} body approvalIntentBody 拼好的请求体。
   * @returns {Promise<void>} 宿主回 registered: true 才算成功；失败时 error.code 是宿主的错误代码。
   */
  function apPostIntent(body) {
    return apWithTimeout(async signal => {
      const response = await fetch('/api/dsh-workbench.approval-rules.intent', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
      })
      let value = null
      try { value = await response.json() } catch { value = null }
      if (!response.ok || value?.registered !== true) {
        const error = new Error('intent')
        error.code = value?.error?.code
        throw error
      }
    }, AP_CARD_INTENT_TIMEOUT_MS, 'intent-timeout')
  }

  /**
   * 这张卡的读卡状态；第一次问到时开始读，读完通知 onChange。
   * @param {object} pending 官方待审批对象。
   * @param {() => void} onChange 状态变了时调用。
   * @returns {{ status: string, card?: object }} 当前状态。
   */
  function apCardState(pending, onChange) {
    let state = apCardStates.get(pending)
    if (state === undefined) {
      state = { status: 'loading' }
      apCardStates.set(pending, state)
      state.promise = apReadCard({ sessionId: pending.sessionId, callId: pending.callId }).then(card => {
        apCardStates.set(pending, { status: 'ready', card })
      }, () => {
        apCardStates.set(pending, { status: 'fallback' })
      })
    }
    if (state.status === 'loading') void state.promise.then(onChange)
    return state
  }

  /** 官方词典里的文字；语言字典按当前界面语言取，缺项用 en。 */
  function apResolveText(app, value) {
    if (typeof value === 'string') return value
    const resolve = app.ctx.locale?.resolveText
    if (typeof resolve === 'function') return resolve.call(app.ctx.locale, value)
    const active = String(app.ctx.locale?.getSnapshot?.()?.active ?? 'en').slice(0, 2)
    return value[active] ?? value.en
  }

  /** DSH 已在权限提示后加了冒号。只在显示首行时省去紧跟的原因标签，四行说明仍用原文解析。 */
  function apPermissionTitle(title) {
    return title.replace(/^([^\r\n]*?(?:权限：|permissions: ))(?:原因：|Reason:)[ \t]*(?=\S)/, '$1')
  }

  // PTC 子调用挂在聊天节点的 subCalls 中。审批只对应一个仍在执行的调用。
  function apChatRequest(snapshot, callId, toolName) {
    if (typeof callId !== 'string' || !snapshot?.nodes) return null
    function find(call) {
      if (!call || call.phase !== 'start') return
      if (call.callId === callId && call.name === toolName) return call
      for (const child of call.subCalls ?? []) {
        const match = find(child)
        if (match) return match
      }
    }
    for (const node of snapshot.nodes.values()) {
      if (node.kind !== 'tool-call') continue
      const call = find(node.data?.root)
      if (!call) continue
      try {
        const args = JSON.parse(call.argsRaw)
        if (!args || typeof args !== 'object' || Array.isArray(args)) return null
        const input = { name: call.name, args }
        const command = approvalCommandOf(input)
        const files = fileChanges(input).map(item => item.path).filter(path => typeof path === 'string')
        return { command, workdir: approvalWorkdirOf(input), files }
      } catch {
        return null
      }
    }
    return null
  }

  function apFileList(t, files) {
    if (files.length === 0) return null
    return h('ul', { className: 'dwb-ap-files', 'aria-label': t('apcard.files') },
      files.map((path, index) => h('li', { key: index }, h('code', null, path))))
  }

  /** 官方详情只替换命令文本，工作目录在读卡前后和逐次应答时都保留。 */
  function apCommandDetail(t, command, detail, files, workdir, cwd) {
    if (detail === null && command === null) return files
    const directory = (key, path) => h('p', { className: 'dwb-ap-workdir' },
      t(key), ' ', h('code', { dir: 'ltr' }, path))
    return h(Fragment, null,
      workdir || cwd ? directory('apcard.workdir', workdir || cwd) : null,
      workdir && cwd && cwd !== workdir ? directory('apcard.resolved', cwd) : null,
      detail === null ? null : h('span', { className: 'dwb-ap-official-detail' }, detail),
      command === null ? null : h('span', { className: 'dwb-ap-command-fallback' }, command),
      files)
  }

  /** 卡片组件自身渲染失败时的兜底卡；保留官方详情和聊天节点的命令或文件信息。 */
  function apBoundaryCard(props, pending, officialT) {
    const reason = pending.displayReason === undefined ? pending.reason : apResolveText(props.app, pending.displayReason)
    const detail = typeof props.renderSlot === 'function' && typeof pending.callId === 'string'
      ? props.renderSlot('conversation.approval.detail', { callId: pending.callId }) : null
    const command = props.chatRequest?.command ?? null
    const files = apFileList(props.app.t, props.chatRequest?.files ?? [])
    const content = apCommandDetail(props.app.t, command, detail, files, props.chatRequest?.workdir)
    return h('div', { className: 'dwb-ap-root', 'data-approval-key': pending.key },
      h('div', { className: 'dwb-ap-card' },
        h('div', { className: 'dwb-ap-strip' }, h(ui.StateDot, { state: 'warning' }), officialT('waiting')),
        h('div', { className: 'dwb-ap-body', 'data-approval-scroll': '', tabIndex: 0, role: 'group', 'aria-label': officialT('detail.aria') },
          h('div', { className: 'dwb-ap-explain' }, h('div', { className: 'dwb-ap-title' },
            apPermissionTitle(reason ?? officialT('escalation', { toolName: pending.toolName })))),
          content === null ? null : h('div', { className: 'dwb-ap-cmd' }, content)),
        h('div', { className: 'dwb-ap-row' },
          h(ApprovalActions, null,
            h(ui.Button, { variant: 'outline', className: 'dwb-ap-reject', onClick: () => pending.answer('rejected') }, officialT('reject')),
            h(ui.Button, { variant: 'outline', className: 'dwb-ap-session-placeholder', disabled: true, 'aria-hidden': true, tabIndex: -1 }, props.app.t('apcard.allowSession')),
            h(ui.Button, { variant: 'primary', className: 'dwb-ap-allow-once', onClick: () => pending.answer('allowed-once') }, officialT('allowOnce'))))))
  }

  /** 这张卡对应请求的登记状态，并和宿主的读卡结果合并。 */
  function apIntentState(card) {
    const key = [card.sessionId, card.callId, card.approvalId].join('\u0000')
    let state = apIntents.get(key)
    if (state === undefined) {
      state = { key, registered: false, seq: 0 }
      apIntents.set(key, state)
    }
    state.registered ||= card.intentRegistered
    state.seq = Math.max(state.seq, card.intentSeq)
    return state
  }

  /** 官方待审批对象仍是这个会话当前的那一个，并且还能应答。 */
  function apStillCurrent(app, pending) {
    if (!pending.answerable) return false
    const map = app.ctx.uiSession?.pendingInteractions?.getSnapshot?.()
    if (map instanceof Map) return map.get(pending.sessionId) === pending
    return app.ctx.uiSession?.sessionStatus?.getSnapshot?.()?.get?.(pending.sessionId)?.pendingInteraction === pending
  }

  /** 范围文字：命令前缀、安全参数和文件名用等宽字，其余照词典。 */
  function apScopeText(t, line) {
    const slots = ['prefix', 'args', 'name'].filter(slot => line[slot] !== undefined)
    const params = line.n === undefined ? {} : { n: String(line.n) }
    if (line.key.startsWith('apcard.scope.')) params.action = t('apcard.allowSession')
    const markers = slots.map((slot, index) => {
      const marker = `\u0000${index}\u0000`
      params[slot] = marker
      return { marker, value: line[slot] }
    })
    if (markers.length === 0) return t(line.key, Object.keys(params).length ? params : undefined)
    const message = t(line.key, params)
    const parts = []
    let cursor = 0
    for (const { marker, value } of markers) {
      const at = message.indexOf(marker, cursor)
      if (at < 0) continue
      parts.push(message.slice(cursor, at))
      if (Array.isArray(value)) {
        // 优先在参数之间换行，保留每个选项开头的连字符。
        value.forEach((arg, index) => {
          if (index) parts.push(', ')
          parts.push(h('code', { className: 'dwb-ap-arg' }, arg))
        })
      } else parts.push(h('code', null, value))
      cursor = at + marker.length
    }
    parts.push(message.slice(cursor))
    return h(Fragment, null, ...parts)
  }

  /** 文件清单的一行：操作、路径、增删行数（未知的不写）。 */
  function apFileRow(t, file, index) {
    const parts = [
      file.added === null ? null : t('apcard.added', { n: String(file.added) }),
      file.removed === null ? null : t('apcard.removed', { n: String(file.removed) }),
    ].filter(Boolean)
    const counts = parts.length === 0 ? null : parts.join(t('apcard.countSeparator'))
    return h('li', { key: index },
      h('span', null, t('apcard.op.' + file.operation)),
      h('code', null, file.path),
      counts === null ? null : h('span', { className: 'dwb-ap-count' }, (file.perMatch ? t('apcard.perMatch') + t('apcard.countSeparator') : '') + counts))
  }

  /**
   * 接管后的审批卡。
   * @param {{ app: object, pending: object, card: object, officialT: Function }} props 工作台上下文、官方待审批对象、卡片数据、官方词典。
   * @returns {*} 卡片。
   */
  function ApprovalCardView({ app, pending, card, officialT, renderSlot, readState, chatRequest }) {
    const t = app.t
    const ready = card !== undefined && card !== null
    const officialTitle = pending.displayReason === undefined ? pending.reason : apResolveText(app, pending.displayReason)
    const requestCommand = card?.command ?? chatRequest?.command ?? null
    const [note, setNote] = useState('')
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const lock = useRef(false)
    const active = useRef(true)
    const composing = useRef(false)
    const compositionEnded = useRef(false)
    useEffect(() => {
      active.current = true
      return () => { active.current = false }
    }, [])
    const canSession = ready && card.sessionAllow.eligible === true
    // 命令框随内容长高。看它相对正文滚动区的位置，提示本身放在滚动区外。
    const commandBox = useRef(null)
    const scrollBox = useRef(null)
    const [commandClipped, setCommandClipped] = useState(false)
    const checkCommand = useCallback(() => {
      const command = commandBox.current?.getBoundingClientRect()
      const body = scrollBox.current?.getBoundingClientRect()
      setCommandClipped(!!(requestCommand && command && body &&
        (command.top < body.top - 1 || command.bottom > body.bottom + 1)))
    }, [requestCommand])
    React.useLayoutEffect(() => {
      checkCommand()
      if (!requestCommand || !commandBox.current || typeof ResizeObserver !== 'function') return
      const observer = new ResizeObserver(checkCommand)
      observer.observe(scrollBox.current)
      observer.observe(commandBox.current)
      return () => observer.disconnect()
    }, [checkCommand, card])
    const choose = async choice => {
      if (lock.current || !pending.answerable || (choice === 'session' && !canSession)) return
      lock.current = true
      setBusy(true)
      setError('')
      const outcome = choice === 'reject' ? 'rejected' : 'allowed-once'
      const intent = ready ? apIntentState(card) : { key: undefined, registered: false, seq: 0 }
      let failure = 'apcard.fail.answer', params
      try {
        if (approvalNeedsIntent({ choice, note, registered: intent.registered })) {
          // 发送前就占用序号、记下登记过：超时、失败、卸载都不回退，之后的选择都要用更大的序号覆盖。
          const seq = intent.seq + 1
          intent.seq = seq
          intent.registered = true
          try {
            await apPostIntent(approvalIntentBody(card, choice, note, seq))
          } catch (e) {
            if (intent.seq !== seq) return
            failure = approvalIntentFailure(choice, e.code)
            if (e.code === 'note-limit') params = { n: String(card.maxNoteChars) }
            throw e
          }
          // 期间有了更新的选择（卡片重新挂载后又选了一次），这次的回包作废，不应答。
          if (intent.seq !== seq) return
          if (!apStillCurrent(app, pending)) {
            failure = 'apcard.fail.changed'
            throw new Error('changed')
          }
        }
        await pending.answer(outcome)
        apIntents.delete(intent.key)
      } catch {
        if (!active.current) return
        setError(t(failure, params))
        if (pending.answerable) {
          lock.current = false
          setBusy(false)
        }
      }
    }
    const keydown = event => {
      if (event.defaultPrevented || !event.currentTarget.contains(document.activeElement)) return
      const target = event.target
      const choice = approvalKeyChoice({
        key: event.key, shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey,
        repeat: event.repeat, keyCode: event.keyCode,
        composing: composing.current || compositionEnded.current || event.nativeEvent?.isComposing === true,
        inField: target.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable=""]') != null,
        onButton: target.closest?.('button, a[href], [role="button"]') != null,
      })
      if (choice === null) return
      event.preventDefault()
      event.stopPropagation()
      if (choice !== 'ignore') void choose(choice)
    }
    const title = !ready || card.title === null
      ? officialTitle ?? officialT('escalation', { toolName: pending.toolName })
      : apResolveText(app, card.title)
    const explain = ready
      ? approvalExplainLines(card)
      : { titleFromModel: false, reason: null, facts: [], byModel: false }
    const scope = ready ? approvalScopeLine(card) : null
    const permission = ready ? approvalPermissionLine(card) : null
    const officialDetail = typeof renderSlot === 'function' && typeof pending.callId === 'string'
      ? renderSlot('conversation.approval.detail', { callId: pending.callId })
      : null
    const requestFiles = ready && card.files.length > 0
      ? h('ul', { className: 'dwb-ap-files', 'aria-label': t('apcard.files') },
        card.files.map((file, index) => apFileRow(t, file, index)))
      : apFileList(t, chatRequest?.files ?? [])
    const commandDetail = apCommandDetail(t, requestCommand, officialDetail, requestFiles,
      card?.workdir ?? chatRequest?.workdir,
      requestCommand === null ? null : card?.resolvedWorkdir ?? card?.sessionAllow?.scope?.cwd)
    const otherPending = ready ? card.otherPending : 0
    return h('div', {
      className: 'dwb-ap-root', 'data-approval-key': pending.key, 'data-read-state': readState, 'aria-busy': busy, onKeyDown: keydown,
      onKeyUpCapture: () => { compositionEnded.current = false },
      onCompositionStartCapture: () => { composing.current = true },
      onCompositionEndCapture: () => { composing.current = false; compositionEnded.current = true },
    },
    h('div', { className: 'dwb-ap-card' },
      h('div', { className: 'dwb-ap-strip' },
        h(ui.StateDot, { state: busy ? 'ongoing' : 'warning' }),
        officialT('waiting'),
        commandClipped ? h('span', { className: 'dwb-ap-cmd-more' }, t('apcard.cmdMore')) : null,
        otherPending > 0 ? h('span', { className: 'dwb-ap-more' }, t('apcard.more', { n: String(otherPending) })) : null),
      h('div', { className: 'dwb-ap-body', ref: scrollBox, onScroll: checkCommand, 'data-approval-scroll': '', tabIndex: 0, role: 'group', 'aria-label': officialT('detail.aria') },
        h('div', { className: 'dwb-ap-explain' },
          h('div', { className: 'dwb-ap-title' }, explain.titleFromModel ? title : apPermissionTitle(title)),
          explain.description ? h('p', { className: 'dwb-ap-reason' }, t('apcard.modelDescription', { description: explain.description })) : null,
          explain.reason === null ? null : h('p', { className: 'dwb-ap-reason' }, explain.reason),
          explain.facts.length === 0 ? null : h('dl', { className: 'dwb-ap-facts' },
            ...explain.facts.flatMap(([key, value]) => [
              h('dt', { key: key + '-k' }, t('apcard.fact.' + key)),
              h('dd', { key: key + '-v' }, value),
            ]))),
        permission === null ? null : h('p', { className: 'dwb-ap-perm' },
          t('apcard.perm', { mode: 'key' in permission ? t(permission.key) : permission.raw })),
        commandDetail !== null ? h('div', { className: 'dwb-ap-cmd', ref: commandBox }, commandDetail) : null,
        explain.byModel ? h('p', { className: 'dwb-ap-by' }, t('apcard.byModel')) : null,
        ready ? h('label', { className: 'dwb-ap-note', 'data-filled': note.trim() !== '' },
          h('span', { className: 'dwb-ap-note-icon', 'aria-hidden': true }, h(ui.IconEditOutlineRegular, { size: 12 })),
          h('input', {
            type: 'text', value: note, maxLength: card.maxNoteChars, disabled: busy,
            placeholder: t('apcard.note.placeholder'), 'aria-label': t('apcard.note'),
            onChange: event => setNote(event.target.value),
          })) : null,
        error ? h('p', { className: 'dwb-ap-error', role: 'alert' }, error) : null,
        scope === null ? null : h('p', { className: 'dwb-ap-scope' }, apScopeText(t, scope))),
      h('div', { className: 'dwb-ap-row' },
        h(ApprovalActions, null,
          h(ui.Button, { variant: 'outline', className: 'dwb-ap-reject', disabled: busy, onClick: () => { void choose('reject') } }, officialT('reject')),
          canSession
            ? h(ui.Button, { variant: 'outline', className: 'dwb-ap-session', disabled: busy, onClick: () => { void choose('session') } }, t('apcard.allowSession'))
            : h(ui.Button, { variant: 'outline', className: 'dwb-ap-session dwb-ap-session-placeholder', disabled: true, 'aria-hidden': true, tabIndex: -1 }, t('apcard.allowSession')),
          h(ui.Button, { variant: 'primary', className: 'dwb-ap-allow-once', disabled: busy, onClick: () => { void choose('once') } }, officialT('allowOnce'))))))
  }

  /**
   * 读卡状态只填充内容；外层卡片和底部操作槽不随状态卸载。
   * @param {object} props 链条目属性加 app、officialT。
   * @returns {*} 卡片或 null。
   */
  function ApprovalTakeoverBody(props) {
    const [, rerender] = useState(0)
    const state = apCardState(props.matched, () => rerender(count => count + 1))
    return h(ApprovalCardView, {
      app: props.app,
      pending: props.matched,
      card: state.status === 'ready' ? state.card : undefined,
      officialT: props.officialT,
      renderSlot: props.renderSlot,
      readState: state.status,
      chatRequest: props.chatRequest,
    })
  }

  /** 每次请求独立处理渲染错误，失败时仍能逐次应答。 */
  function apBoundary() {
    apBoundaryClass ??= class ApprovalCardBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { failed: false }
      }
      static getDerivedStateFromError() { return { failed: true } }
      componentDidCatch(error) {
        console.warn('[dsh-workbench]', error)
      }
      render() { return this.state.failed ? this.props.fallback() : this.props.children }
    }
    return apBoundaryClass
  }

  /**
   * 链条目的组件：每条请求一个错误边界。
   * @param {object} props 链条目属性（matched 是官方待审批对象）加 app。
   * @returns {*} 卡片。
   */
  function ApprovalTakeover(props) {
    const pending = props.matched
    const officialT = props.app.ctx.locale.bind('approval')
    const chatRequest = props.useChat(snapshot => apChatRequest(snapshot, pending.callId, pending.toolName))
    const cardProps = { ...props, chatRequest }
    const Boundary = apBoundary()
    return h(Boundary, { key: pending.key, fallback: () => apBoundaryCard(cardProps, pending, officialT) },
      h(ApprovalTakeoverBody, { ...cardProps, officialT }))
  }

  /**
   * 链选择器：只接有 callId、能应答的官方工具审批。
   * @param {{ pendingInteraction?: object }} owner 链的属性。
   * @returns {object | null} 官方待审批对象；不接时 null。
   */
  function apSelect({ pendingInteraction: pending }) {
    if (pending?.kind !== 'approval' || typeof pending.callId !== 'string' || pending.callId === '') return null
    if (typeof pending.answer !== 'function' || typeof pending.sessionId !== 'string') return null
    return pending
  }

  /**
   * 挂上审批卡的接管。链不是预期的结构或缺少语言服务时不接管。
   * @param {object} app 工作台客户端上下文。
   * @returns {() => void} 撤销。
   */
  function applyApprovalCard(app) {
    const { ctx } = app
    const disposers = [mountModuleStyle(AP_CARD_STYLE_ID, AP_CARD_STYLE)]
    const chain = ctx.slots.spec?.('conversation.composer')
    if ((chain === undefined || chain?.kind === 'chain') && typeof ctx.locale?.bind === 'function') {
      disposers.push(ctx.slots.inject('conversation.composer', () => ctx.slots.register(
        { name: 'conversation.composer', priority: 0, select: apSelect },
        props => h(ApprovalTakeover, { ...props, app }),
      )))
    }
    return () => {
      for (const dispose of disposers.reverse()) dispose()
    }
  }

  // ---- src/client/approval-rules-copy.js ----
  /** 审批规则：人工应答与官方自动审查的边界保持明确。 */
  const RULES_ZH = {
    'rules.sandbox': '沙箱模式',
    'rules.mode.read-only': '仅可查看',
    'rules.mode.workspace-write': '工作区内修改',
    'rules.mode.danger-full-access': '完全权限',
    'rules.title': '审批规则',
    'rules.presetFallback': '默认模式不可用，本次会话暂用标准模式',
    'rules.guide': '管理同一项目中自动允许命令的审批规则',
    'rules.limit': 'DSH 默认在沙箱中直接运行命令，放宽权限时才请求审批，这类请求不能存为审批规则。“当前会话内允许”只对当前会话生效。其他插件为简单 bash 命令请求人工审批时，核验通过后可将会话内的允许存为审批规则，供同一项目和目录下的其他会话使用。',
    'rules.manual': '逐次审批',
    'rules.destructive': '此命令涉及删除或强制覆盖，旧规则不再自动允许',
    'rules.presets.label': '排除的 Agent 预设',
    'rules.presets.loading': '正在读取预设名单…',
    'rules.presets.scope': '审批规则、MCP 工具管理和项目记忆共用此名单。清空后，各功能单独配置的排除项仍然有效。',
    'rules.presets.hint': '每行填写一个预设 ID。末尾加 * 表示匹配前缀，例如 whale-*。',
    'rules.presets.invalid': '最多填写 128 项，每项不超过 128 个字符。ID 不能含空格，* 只能放在 ID 末尾。',
    'rules.presets.unavailable': '无法读取预设名单',
    'rules.presets.retry': '重试',
    'rules.presets.writeFailed': '无法保存预设名单，已保留填写的内容。请重试。',
    'rules.cancel': '取消',
    'rules.refresh': '刷新',
    'rules.cwd': '工作目录',
    'rules.executable': '程序路径',
    'rules.fixed': '固定参数',
    'rules.optional': '允许的末尾参数',
    'rules.noOptional': '不允许其他参数',
    'rules.scope': '规则仅适用于此工作目录及其所属项目。程序、PATH 或沙箱模式改变后，需要重新审批。',
    'rules.enabled': '已启用',
    'rules.disabled': '已停用',
    'rules.enable': '启用',
    'rules.disable': '停用',
    'rules.remove': '移除',
    'rules.search': '搜索项目或命令',
    'rules.empty': '暂无审批规则',
    'rules.noMatch': '没有匹配的规则',
    'rules.matches': '本次启动后已按规则允许 {n} 次',
    'rules.loadingList': '正在读取审批规则…',
    'rules.fail': '无法读取规则，请刷新重试。',
    'rules.not-simple': '命令含复合语法、引号、展开或转义，继续使用普通审批。',
    'rules.sensitive-arguments': '命令包含敏感参数，不保存为规则。',
    'rules.unverified-executable':
      '无法核实程序身份，或程序是脚本、内建命令或解释器，请使用普通审批。',
    'rules.unverified-environment': '执行环境或 PATH 无法核实，请使用普通审批。',
    'rules.unsupported-provider': '当前执行器不支持身份核验，请使用普通审批。',
    'rules.unsupported-request': '后台或提权请求不使用审批规则。',
    'rules.unsupported-call': '此调用不是独立的 bash 请求，不使用审批规则。',
    'rules.check-busy': '正在核对其他命令，请刷新后重试。',
    'rules.review-denied': '自动审查未允许，本次需要人工审批。',
    'rules.protected-target': '涉及受保护的 DSH 数据或工作区文件夹，必须人工审批，不使用审批规则。',
    'rules.never-policy': '当前审批策略不允许按规则自动允许。',
    'rules.request-ended': '原审批请求已结束。',
    'rules.request-changed': '审批请求已变化，请刷新后核对。',
    'rules.source-changed': '程序、环境或工作目录已变化，请刷新后核对。',
    'rules.state-changed': '规则已在其他位置更新，请刷新后重试。',
    'rules.invalid-state': '规则文件损坏，已退回普通审批；请修复后刷新。',
    'rules.state-limit': '规则超过配置限额，请先移除不用的规则。',
    'rules.busy': '规则文件正在被写入，请稍后重试。',
    'rules.audit-unavailable': '无法保存审计记录，已退回普通审批。',
    'rules.write-failed': '无法保存，已保留填写的内容；本次未按规则自动允许。',
    'rules.invalid-options': '可选参数不符合当前请求，请刷新后核对。',
    'rules.invalid-input': '请求参数无效，请刷新后重试。',
  }
  const RULES_EN = {
    'rules.sandbox': 'Sandbox mode',
    'rules.mode.read-only': 'Read only',
    'rules.mode.workspace-write': 'Workspace write',
    'rules.mode.danger-full-access': 'Full access',
    'rules.title': 'Approval rules',
    'rules.presetFallback': 'Your default mode is unavailable. This session is using Standard mode.',
    'rules.guide': 'Manage approval rules that automatically allow commands in the same project',
    'rules.limit': 'By default, DSH runs commands in a sandbox without asking and requests approval only to widen permissions, so such requests cannot be saved as approval rules. “Allow in this session” applies only to the current session. If another plugin requests manual approval for a simple bash command, you can save the verified permission from that session as an approval rule for other sessions in the same project and directory.',
    'rules.manual': 'Manual approval',
    'rules.destructive': 'This command can delete or force-overwrite data. The saved rule no longer allows it automatically.',
    'rules.presets.label': 'Excluded Agent presets',
    'rules.presets.loading': 'Loading preset list…',
    'rules.presets.scope': 'Approval rules, MCP tool management and Project memory share this list. Clearing it keeps any separate exclusions for each feature.',
    'rules.presets.hint': 'Enter one preset ID per line. Add * at the end to match a prefix, as in whale-*.',
    'rules.presets.invalid': 'Enter up to 128 IDs of up to 128 characters each. Use no spaces and put * only after an ID.',
    'rules.presets.unavailable': 'Could not load the preset list',
    'rules.presets.retry': 'Retry',
    'rules.presets.writeFailed': 'Could not save the preset list. Your changes are still here. Try again.',
    'rules.cancel': 'Cancel',
    'rules.refresh': 'Refresh',
    'rules.cwd': 'Working directory',
    'rules.executable': 'Program path',
    'rules.fixed': 'Fixed arguments',
    'rules.optional': 'Allowed trailing options',
    'rules.noOptional': 'No other arguments are allowed',
    'rules.scope':
      'This rule applies only in this working directory within its current project. Changes to the program, PATH or sandbox mode require new approval.',
    'rules.enabled': 'Enabled',
    'rules.disabled': 'Disabled',
    'rules.enable': 'Enable',
    'rules.disable': 'Turn off',
    'rules.remove': 'Remove',
    'rules.search': 'Search projects or commands',
    'rules.empty': 'No approval rules yet',
    'rules.noMatch': 'No matching rules',
    'rules.matches': 'Allowed {n} times by rules since startup',
    'rules.loadingList': 'Loading approval rules…',
    'rules.fail': 'Unable to read rules. Refresh and try again.',
    'rules.not-simple': 'Compound syntax, quotes, expansion or escapes require ordinary approval.',
    'rules.sensitive-arguments': 'Commands with sensitive arguments are not saved as rules.',
    'rules.unverified-executable':
      'The program identity cannot be verified, or it is a script, builtin or interpreter. Use ordinary approval.',
    'rules.unverified-environment':
      'The environment or PATH cannot be verified. Use ordinary approval.',
    'rules.unsupported-provider':
      'This executor does not support identity verification. Use ordinary approval.',
    'rules.unsupported-request': 'Background and privilege-escalation requests do not use rules.',
    'rules.unsupported-call': 'This is not an independent bash call and does not use rules.',
    'rules.check-busy': 'Other commands are being verified. Refresh and try again.',
    'rules.review-denied':
      'Automatic review did not allow this call. Manual approval is required.',
    'rules.protected-target':
      'This action affects protected DSH data or a workspace folder and requires manual approval; rules do not apply.',
    'rules.never-policy': 'The current approval policy does not allow a rule answer.',
    'rules.request-ended': 'The original approval request ended.',
    'rules.request-changed': 'The pending request changed. Refresh and review it.',
    'rules.source-changed':
      'The program, environment or working directory changed. Refresh and review it.',
    'rules.state-changed': 'Rules changed elsewhere. Refresh and try again.',
    'rules.invalid-state':
      'The rules file is invalid. Ordinary approval is used until it is repaired.',
    'rules.state-limit': 'The configured rule limit was reached. Remove unused rules first.',
    'rules.busy': 'Another writer is updating the rules. Try again shortly.',
    'rules.audit-unavailable': 'The audit record could not be saved. Ordinary approval is used.',
    'rules.write-failed':
      'Save failed. The entered values are kept; this request was not answered automatically.',
    'rules.invalid-options':
      'The optional arguments do not match this request. Refresh and review them.',
    'rules.invalid-input': 'Invalid request. Refresh and try again.',
  }

  // ---- src/client/approval-rules.js ----
  /** “审批规则”页：审批说明的程度、当前会话内的允许、已保存的审批规则；审批卡本身在 approval-card.js。 */
  const RULES_INJECT = ['uiSession', 'contextMenus', 'sidebarRight'],
    RULES_PAGE = 'dsh-workbench-approval-rules',
    RULES_KIND = 'wbrules'
  const RULES_STYLE = `
  .dwb-rules-presets{display:grid;gap:8px;min-width:0;grid-template-columns:minmax(0,1fr);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5;overflow-wrap:anywhere}
  .dwb-rules-presets label{font-weight:500}
  .dwb-rules-presets p{margin:0;font-size:12px;color:var(--dsw-alias-label-secondary)}
  .dwb-rules-presets textarea{box-sizing:border-box;width:100%;min-width:0;resize:vertical;padding:8px;font:inherit;color:inherit;background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm)}
  .dwb-rules-presets textarea:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
  @media(max-width:500px){.dwb-rules-presets textarea{font-size:16px}}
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

  function GuardPresetSettings({ app }) {
    const { t } = app
    const id = React.useId()
    const field = useRef(null)
    const [loaded, setLoaded] = useState(null)
    const [draft, setDraft] = useState('')
    const [saving, setSaving] = useState(false)
    const [error, setError] = useState('')
    const [attempt, retry] = useState(0)
    const adopt = value => {
      const text = value.excludedPresets.join('\n')
      setLoaded(text)
      setDraft(text)
    }
    useEffect(() => {
      const abort = new AbortController()
      void rulesRequest('presets', {}, abort.signal, 'GET')
        .then(value => { if (!abort.signal.aborted) adopt(value) })
        .catch(() => { if (!abort.signal.aborted) setError('unavailable') })
      return () => abort.abort()
    }, [attempt])
    if (loaded === null) return error
      ? h('div', { role: 'alert' }, t('rules.presets.unavailable'), ' ',
        h(ui.Button, { size: 'sm', onClick: () => { setError(''); retry(n => n + 1) } }, t('rules.presets.retry')))
      : h('p', { role: 'status' }, t('rules.presets.loading'))
    const save = async () => {
      const excludedPresets = draft.split('\n').map(line => line.trim()).filter(Boolean)
      setSaving(true)
      setError('')
      try {
        adopt(await rulesRequest('presets', { excludedPresets }))
      } catch (e) {
        setError(e.message === 'invalid-input' ? 'invalid' : 'writeFailed')
        field.current?.focus()
      } finally { setSaving(false) }
    }
    return h(ui.SettingsForm, {
      labels: settingsFormLabels(t, error === 'writeFailed' ? t('rules.presets.writeFailed') : undefined, 'rules.presets.unavailable'),
      state: { available: true, writable: true, dirty: draft !== loaded, invalid: false, saving, failed: error === 'writeFailed' },
      onSave: () => { void save() },
      onDiscard: () => { setDraft(loaded); setError('') },
    }, h('div', { className: 'dwb-rules-presets' },
      h('label', { htmlFor: id }, t('rules.presets.label')),
      h('p', { id: id + '-scope' }, t('rules.presets.scope')),
      h('textarea', {
        id, ref: field, rows: 4, dir: 'ltr', spellCheck: false, value: draft, readOnly: saving,
        'aria-invalid': error === 'invalid',
        'aria-describedby': id + '-scope ' + id + '-hint',
        onChange: e => { setDraft(e.target.value); setError('') },
      }),
      h('p', { id: id + '-hint', role: 'status' }, t(error === 'invalid' ? 'rules.presets.invalid' : 'rules.presets.hint'))))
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
    const saving = useRef(false)
    const [error, setError] = useState('')
    const dialog = useRef(null)
    useEffect(() => {
      dialog.current?.showModal?.()
      return () => { if (dialog.current?.open) dialog.current.close() }
    }, [])
    const cancel = () => { if (!saving.current) onClose() }
    const save = async () => {
      if (saving.current) return
      saving.current = true
      // 两个按钮都会停用，让确认框继续接收 Esc。
      dialog.current?.focus?.()
      setBusy(true)
      setError('')
      try {
        await rulesRequest('promote', { sessionId: entry.sessionId, id: entry.id, revision, ruleRevision, options })
        onSaved()
      } catch (e) {
        setError(rulesError(t, e.message))
        saving.current = false
        setBusy(false)
      }
    }
    return h('dialog', {
      ref: dialog, className: 'dwb-rules-dialog', 'aria-label': t('rules.promote.title'),
      closedby: busy ? 'none' : 'closerequest',
      onKeyDown: e => {
        e.stopPropagation()
        if (e.key === 'Escape' && saving.current) e.preventDefault()
      },
      onCancel: e => { e.preventDefault(); cancel() },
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
      h('button', { type: 'button', disabled: busy, onClick: cancel }, t('rules.cancel')),
      h('button', { type: 'button', disabled: busy, 'aria-live': 'polite', onClick: () => { void save() } },
        t(busy ? 'form.saving' : 'rules.promote.confirm'))))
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
    const closePromotion = () => setPromoting(current => current === promoting ? null : current)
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
                    setPromoting(current => current ?? { entry, revision: data.revision, ruleRevision: data.ruleRevision })
                  } }, t('rules.promote.open')) : null,
                  h('button', { type: 'button', disabled: busy, onClick: () => { void forget(entry) } }, t('rules.session.forget')))),
              entry.scope.cwd ? h('p', { className: 'dwb-rules-note' },
                h('code', null, entry.scope.cwd), ' · ', t('rules.mode.' + entry.scope.sandboxMode)) : null,
              h('p', { className: 'dwb-rules-note' }, [entry.scope.toolName, title, t('rules.session.allowedAt', { time: workbenchClock(entry.createdAt, app.clock) })].join(' · ')))
          }),
      promoting ? h(RulesPromoteDialog, {
        app, ...promoting,
        onClose: closePromotion,
        onSaved: () => { closePromotion(); onPromoted() },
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
            if (!rule) return []
            const items = []
            if (rule.enabled || !rule.blockedReason) items.push({
              id: 'toggle',
              label: t(rule.enabled ? 'rules.disable' : 'rules.enable'),
              icon: { key: rule.enabled ? 'dwb-rules-disable' : 'dwb-rules-enable' },
              disabled: busy,
              run: () => change(id, rule.enabled ? 'disable' : 'enable'),
            })
            items.push({
              id: 'remove',
              label: t('rules.remove'),
              icon: { key: 'dwb-rules-remove' },
              disabled: busy,
              run: () => change(id, 'remove'),
            })
            return items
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
    const search = query.trim().toLowerCase()
    const rows = data?.rules.filter(r => {
      const args = [...r.pattern.fixed, ...r.pattern.optional]
      return [r.projectPath, r.cwd, r.executable, ...args].join(' ').toLowerCase().includes(search) ||
        (r.invocation && [r.invocation, ...args].join(' ').toLowerCase().includes(search))
    }) ?? []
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
                      'data-enabled': r.enabled && !r.blockedReason,
                      onContextMenu: (e) => menu(e, r.id),
                      onKeyDown: (e) => menu(e, r.id),
                    },
                    h(
                      'header',
                      null,
                      h('code', null, [r.invocation ?? r.executable, ...r.pattern.fixed].join(' ')),
                      h('span', null, t(!r.enabled ? 'rules.disabled' : r.blockedReason ? 'rules.manual' : 'rules.enabled')),
                    ),
                    r.blockedReason === 'destructive' ? h('p', { className: 'dwb-rules-note' }, t('rules.destructive')) : null,
                    r.invocation ? h('p', { className: 'dwb-rules-note' }, t('rules.executable') + ' · ' + r.executable) : null,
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
  /** 预设行停用后，仍可能有旧配置提供同名预设。以宿主当前的预设列表为准。 */
  function PresetFallbackNotice({ app, sessionId }) {
    const { ctx, store, t } = app
    const enabled = useSyncExternalStore(store.subscribe, () => store.has('presets'))
    const list = ctx.sessions.list
    const standard = useSyncExternalStore(fn => list.subscribe(fn), () => {
      const row = list.getSnapshot().byId[sessionId]
      return row?.blank === true && row.projectionValues?.agentPreset === 'standard'
    })
    const form = ctx.configForms.get('agent-preset-registry')
    const id = useSyncExternalStore(fn => form.subscribe(fn), () => {
      const { status, value } = form.getSnapshot()
      if (status === 'ready') return value?.selectedDefault ?? value?.default
    })
    const [missing, setMissing] = useState(null)
    const check = !enabled && standard && ['dsh-workbench-coding', 'dsh-workbench-full'].includes(id)
    useEffect(() => {
      if (!check) { setMissing(null); return }
      let active = true
      void ctx.remote.agentPresets.list().then(result => {
        if (active && result.ok && !result.value.presets.some(row => row.id === id)) setMissing(id)
      }).catch(() => {})
      return () => { active = false }
    }, [check, id])
    return check && missing === id
      ? h('p', { className: 'dwb-rules-note', role: 'status' }, t('rules.presetFallback'))
      : null
  }
  function applyApprovalRules(app) {
    const { ctx, t } = app,
      disposers = [],
      keep = (d) => disposers.push(d)
    keep(mountModuleStyle(RULES_PAGE, RULES_STYLE))
    // 读取默认预设要用 configForms。DSH 没有这个服务时只是不显示提示，其余照常。
    const notice = ctx.inject(['slots', 'sessions', 'remote', 'remote.agentPresets', 'configForms'], inner => {
      inner.slots.inject('conversation.input.dock', () => inner.slots.register(
        { name: 'conversation.input.dock', id: 'dsh-workbench-preset-fallback', locale: PACKAGE_NAME },
        props => h(PresetFallbackNotice, { app: { ...app, ctx: inner }, sessionId: props.sessionId })))
    })
    keep(() => { notice.dispose() })
    disposers.push(...registerRowConfig(ctx, 'approval-rules', ({ view }) =>
      view === 'summary' ? t('rules.limit') : h(GuardPresetSettings, { app })))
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

  // ---- src/client/mcp-copy.js ----
  /** MCP 可见性和观测区间文案，不给插件状态冒充连接状态。 */
  const MCP_ZH = {
    'mcp.title': 'MCP',
    'mcp.guide': '工具可见性与本次启动后的调用统计',
    'mcp.refresh': '刷新',
    'mcp.session': '会话',
    'mcp.scope': '生效范围',
    'mcp.project': '当前项目',
    'mcp.current': '当前会话',
    'mcp.noSession': '打开一个会话后刷新',
    'mcp.loading': '正在读取 MCP 工具…',
    'mcp.empty': '当前没有 MCP 插件或工具',
    'mcp.excluded': '当前预设已排除，不应用本页的可见性规则，也不计入本页统计',
    'mcp.since': '统计开始：{time}',
    'mcp.measure':
      '仅统计此时间之后的普通 MCP 工具调用，不含 PTC 内部发起的调用。统计范围是未被排除的预设的会话。',
    'mcp.effect':
      '项目规则与会话规则同时生效。“显示工具”只取消当前范围内的隐藏，预设和其他范围的限制仍然有效。正在执行的调用会继续。隐藏某个服务器的工具，不会隐藏该服务器的说明和资源。',
    'mcp.grouping': '归属无法核实，请按完整工具名管理。',
    'mcp.unverified': '来源未核实',
    'mcp.resources': '共享资源工具',
    'mcp.unknownTarget': '目标未公开',
    'mcp.tools': '工具',
    'mcp.visible': '可见',
    'mcp.hidden': '已隐藏',
    'mcp.unregistered': '未注册',
    'mcp.calls': '调用',
    'mcp.failures': '失败',
    'mcp.inFlight': '运行中',
    'mcp.average': '平均耗时',
    'mcp.lastFailure': '最近失败',
    'mcp.show': '显示工具',
    'mcp.hide': '隐藏工具',
    'mcp.openSession': '打开来源会话',
    'mcp.remove': '移除规则',
    'mcp.rules': '已保存的规则',
    'mcp.noRules': '此范围没有保存的规则',
    'mcp.stale': '已失效',
    'mcp.all': '此服务器的工具',
    'mcp.exceptions': '此规则不隐藏其中 {n} 个工具',
    'mcp.exact': '此规则按名称隐藏 {n} 个工具',
    'mcp.readonly': '此工具在当前范围内直接注册，无法在本页隐藏。',
    'mcp.disabled': '已停用',
    'mcp.active': '运行中',
    'mcp.pending': '等待依赖',
    'mcp.loadingPhase': '正在加载',
    'mcp.failed': '加载失败',
    'mcp.unloading': '卸载中',
    'mcp.unloaded': '未运行',
    'mcp.phase': '插件状态',
    'mcp.limited': '超出统计上限：{calls} 次新工具的调用未计入，{pending} 次进行中的调用不再跟踪结果。',
    'mcp.incomplete': '未观察到结果：{n}',
    'mcp.filter': '搜索服务器或工具',
    'mcp.emptyMatch': '没有匹配的服务器或工具',
    'mcp.read-failed': '无法读取 MCP 状态，请刷新重试。',
    'mcp.save-failed': '无法保存可见性规则，当前设置未确认。请刷新重试。',
    'mcp.invalid-state':
      '无法读取规则文件，未排除的预设中的 MCP 工具暂时全部隐藏。请修复 MCP 规则文件后刷新。',
    'mcp.state-changed': '规则已在其他位置更新，请刷新后重试。',
    'mcp.state-limit': '规则超过配置限额，请先移除不用的规则。',
    'mcp.busy': '规则文件正在被写入，请稍后刷新重试。',
    'mcp.session-unavailable': '会话已关闭，请重新打开后刷新。',
    'mcp.scope-unavailable': '无法核对项目目录，请确认会话工作目录后刷新。',
    'mcp.scope-changed': '项目目录已更改，请核对当前路径后重试。',
    'mcp.tool-unavailable': '工具已移除或不能在此范围限制，请刷新。',
    'mcp.unverifiedError': '服务器归属无法核实，请按完整工具名操作。',
    'mcp.invalid-input': '请求参数无效，请刷新后重试。',
  }
  const MCP_EN = {
    'mcp.title': 'MCP',
    'mcp.guide': 'Tool visibility and calls observed since startup',
    'mcp.refresh': 'Refresh',
    'mcp.session': 'Session',
    'mcp.scope': 'Scope',
    'mcp.project': 'Current project',
    'mcp.current': 'Current session',
    'mcp.noSession': 'Open a session, then refresh',
    'mcp.loading': 'Reading MCP tools…',
    'mcp.empty': 'No MCP plugins or tools are available',
    'mcp.excluded': 'The current preset is excluded from these visibility rules and statistics.',
    'mcp.since': 'Observed since: {time}',
    'mcp.measure':
      'Ordinary MCP tool calls observed after this time, excluding PTC internal dispatches. Counts span sessions outside excluded presets.',
    'mcp.effect':
      'Project and session rules both apply. Showing a tool only removes this scope’s mask; preset and other scope restrictions remain. Running calls continue. Server instructions and resources are not isolated by server tool visibility.',
    'mcp.grouping': 'Ownership is unverified. Manage these tools by exact name.',
    'mcp.unverified': 'Unverified source',
    'mcp.resources': 'Shared resource tools',
    'mcp.unknownTarget': 'Target unavailable',
    'mcp.tools': 'Tools',
    'mcp.visible': 'Visible',
    'mcp.hidden': 'Hidden',
    'mcp.unregistered': 'Unregistered',
    'mcp.calls': 'Calls',
    'mcp.failures': 'Failed',
    'mcp.inFlight': 'Running',
    'mcp.average': 'Mean duration',
    'mcp.lastFailure': 'Last failure',
    'mcp.show': 'Show tools',
    'mcp.hide': 'Hide tools',
    'mcp.openSession': 'Open source session',
    'mcp.remove': 'Remove rule',
    'mcp.rules': 'Saved rules',
    'mcp.noRules': 'No rules saved for this scope',
    'mcp.stale': 'Inactive',
    'mcp.all': 'Tools from this server',
    'mcp.exceptions': 'Tools excluded from this rule: {n}',
    'mcp.exact': 'Tools hidden by name: {n}',
    'mcp.readonly': 'This tool is registered in the current scope and cannot be hidden here.',
    'mcp.disabled': 'Disabled',
    'mcp.active': 'Running',
    'mcp.pending': 'Waiting for dependencies',
    'mcp.loadingPhase': 'Loading',
    'mcp.failed': 'Load failed',
    'mcp.unloading': 'Unloading',
    'mcp.unloaded': 'Not running',
    'mcp.phase': 'Plugin state',
    'mcp.limited':
      'Counter limits omitted {calls} new-tool calls and {pending} in-flight correlations.',
    'mcp.incomplete': 'No result observed: {n}',
    'mcp.filter': 'Search servers or tools',
    'mcp.emptyMatch': 'No matching servers or tools',
    'mcp.read-failed': 'Unable to read MCP state. Refresh and try again.',
    'mcp.save-failed':
      'Visibility rules could not be saved. The change is not confirmed; refresh and try again.',
    'mcp.invalid-state':
      'Rules could not be read; MCP tools in non-excluded presets are temporarily hidden. Repair the MCP rules file and refresh.',
    'mcp.state-changed': 'Rules changed elsewhere. Refresh and try again.',
    'mcp.state-limit': 'The configured rule limit was reached. Remove unused rules first.',
    'mcp.busy': 'Another writer is updating the rules. Refresh and try again shortly.',
    'mcp.session-unavailable': 'This session closed. Open it and refresh.',
    'mcp.scope-unavailable':
      'Unable to verify the project directory. Check the session working directory and refresh.',
    'mcp.scope-changed': 'The project directory changed. Check the current path and try again.',
    'mcp.tool-unavailable': 'The tool was removed or cannot be restricted in this scope. Refresh.',
    'mcp.unverifiedError': 'Server ownership is ambiguous. Use an exact tool name instead.',
    'mcp.invalid-input': 'Invalid request. Refresh and try again.',
  }

  // ---- src/client/mcp.js ----
  /** 设置分类与右侧栏入口共用按需 MCP 页面。 */
  const MCP_INJECT = ['contextMenus', 'sidebarRight', 'uiWorkspace']
  const MCP_PAGE = 'dsh-workbench-mcp',
    MCP_KIND = 'wbmcp'
  const MCP_STYLE = `
  .dwb-mcp {
    padding: 16px;
    height: 100%;
    overflow: auto;
    box-sizing: border-box;
    color: var(--dsw-alias-label-primary);
    font-size: 13px;
    line-height: 1.5;
    container: mcp/inline-size;
  }
  .dwb-mcp * {
    box-sizing: border-box;
    min-width: 0;
  }
  .dwb-mcp h2,
  .dwb-mcp h3,
  .dwb-mcp p {
    margin: 0;
  }
  .dwb-mcp h2,
  .dwb-mcp h3 {
    font-size: 14px;
    font-weight: 500;
  }
  :where(.dwb-mcp) button,
  :where(.dwb-mcp) input:not([type="checkbox"]),
  :where(.dwb-mcp) select {
    font: inherit;
    color: inherit;
    background: var(--dsw-alias-bg-layer-1);
    border: 0.5px solid var(--dsw-alias-border-l4);
    border-radius: var(--dsw-radius-sm);
    padding: 4px 8px;
    min-height: 28px;
  }
  :where(.dwb-mcp) button {
    cursor: pointer;
  }
  :where(.dwb-mcp) button:disabled {
    opacity: 0.5;
  }
  .dwb-mcp :focus-visible {
    outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
    outline-offset: 2px;
  }
  .dwb-mcp-head {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 16px;
  }
  .dwb-mcp-head h2 {
    flex: 1;
  }
  .dwb-mcp-filters {
    display: grid;
    grid-template-columns: minmax(120px, 1fr) 130px;
    gap: 10px;
    margin-bottom: 12px;
  }
  .dwb-mcp-filters label {
    display: grid;
    gap: 4px;
  }
  .dwb-mcp-filters > input:not([type="checkbox"]) {
    grid-column: 1/-1;
    width: 100%;
  }
  .dwb-mcp-small {
    font-size: 12px;
    color: var(--dsw-alias-label-secondary);
  }
  .dwb-mcp-notice {
    margin-block: 10px !important;
    padding-block: 8px;
    border-block: 0.5px solid var(--dsw-alias-border-l2);
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .dwb-mcp-list {
    margin: 14px 0 20px;
  }
  .dwb-mcp-server {
    border-bottom: 0.5px solid var(--dsw-alias-border-l2);
  }
  .dwb-mcp-summary {
    list-style: none;
    cursor: pointer;
    display: grid;
    grid-template-columns: minmax(100px, 1fr) auto 76px 55px 55px;
    align-items: center;
    gap: 10px;
    padding: 11px 0;
  }
  .dwb-mcp-summary::-webkit-details-marker {
    display: none;
  }
  .dwb-mcp-group-row {
    height: auto;
    min-height: 40px;
    overflow: visible;
  }
  .dwb-mcp-group-content {
    flex: 1;
    min-width: 0;
  }
  .dwb-mcp-group-layout {
    display: block;
    width: 100%;
  }
  .dwb-mcp-group-title {
    display: none;
  }
  .dwb-mcp-name {
    display: flex;
    align-items: center;
    gap: 7px;
    overflow-wrap: anywhere;
  }
  .dwb-mcp-phase {
    white-space: nowrap;
  }
  .dwb-mcp-target {
    font-size: 12px;
    color: var(--dsw-alias-label-secondary);
    overflow-wrap: anywhere;
  }
  .dwb-mcp-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
    table-layout: fixed;
  }
  .dwb-mcp-table th,
  .dwb-mcp-table td {
    text-align: start;
    padding: 7px 6px;
    border-top: 0.5px solid var(--dsw-alias-border-l2);
    overflow-wrap: anywhere;
    font-variant-numeric: tabular-nums;
  }
  .dwb-mcp-table th {
    color: var(--dsw-alias-label-secondary);
    font-weight: 500;
  }
  .dwb-mcp-table th:first-child {
    width: 44%;
  }
  .dwb-mcp-table tbody tr {
    cursor: context-menu;
  }
  .dwb-mcp-table tbody tr:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
  .dwb-mcp-warn {
    color: var(--dsw-alias-state-warn-primary);
  }
  .dwb-mcp-rule {
    padding: 10px 0;
    border-bottom: 0.5px solid var(--dsw-alias-border-l2);
    overflow-wrap: anywhere;
    cursor: context-menu;
  }
  .dwb-mcp-rule[data-stale="true"] {
    color: var(--dsw-alias-label-secondary);
  }
  .dwb-mcp-foot {
    display: grid;
    gap: 8px;
    margin-top: 18px;
  }
  @container mcp (max-width:500px) {
    .dwb-mcp-summary {
      grid-template-columns: minmax(70px, 1fr) auto 60px;
      gap: 6px;
    }
    .dwb-mcp-summary > .dwb-mcp-summary-call {
      display: none;
    }
    .dwb-mcp-table th:first-child {
      width: 40%;
    }
    .dwb-mcp-table th,
    .dwb-mcp-table td {
      padding: 6px 3px;
    }
    :where(.dwb-mcp) input:not([type="checkbox"]),
    :where(.dwb-mcp) select {
      font-size: 16px;
    }
    .dwb-mcp-filters {
      grid-template-columns: minmax(100px, 1fr) 115px;
    }
  }
  @container mcp (max-width:350px) {
    .dwb-mcp-filters {
      grid-template-columns: 1fr;
    }
    .dwb-mcp-summary {
      grid-template-columns: minmax(0, 1fr) auto;
    }
    .dwb-mcp-summary > .dwb-mcp-small:last-of-type {
      grid-column: 2;
    }
    .dwb-mcp-table,
    .dwb-mcp-table thead,
    .dwb-mcp-table tbody {
      display: block;
    }
    .dwb-mcp-table tr {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
    .dwb-mcp-table th:first-child,
    .dwb-mcp-table td:first-child {
      grid-column: 1/-1;
      width: auto;
    }
  }
  `
  async function mcpRequest(action, body, { signal, token } = {}) {
    const read = action === 'state',
      response = await fetch(
        '/api/dsh-workbench.mcp.' + action + (read ? '?' + new URLSearchParams(body) : ''),
        {
          method: read ? 'GET' : 'POST',
          ...(read
            ? {}
            : { headers: { 'content-type': 'application/json', 'x-dsh-workbench-mcp': token ?? '' }, body: JSON.stringify(body) }),
          signal,
        },
      )
    const value = await response.json()
    if (!response.ok) throw new Error(value.error?.code ?? 'read-failed')
    return read ? value : { ...value, token }
  }
  function mcpError(t, code) {
    return t(
      code === 'unverified'
        ? 'mcp.unverifiedError'
        : Object.hasOwn(MCP_ZH, 'mcp.' + code)
          ? 'mcp.' + code
          : 'mcp.read-failed',
    )
  }
  function McpPanel({ app, close }) {
    const { ctx, t } = app
    // 同一个窗口可同时有多个停靠、分栏或浮动的 MCP 页。
    const owner = MCP_PAGE + '-' + React.useId()
    const [sessionId, setSession] = useState(
        () => mainViewSessionId(ctx.sessions.list.getSnapshot().byId) ?? '',
      ),
      [scope, setScope] = useState('session'),
      [data, setData] = useState(null),
      [error, setError] = useState(''),
      [busy, setBusy] = useState(false),
      [revision, reload] = useState(0),
      [query, setQuery] = useState(''),
      [loading, setLoading] = useState(true)
    useEffect(() => {
      const abort = new AbortController()
      setLoading(true)
      void mcpRequest('state', sessionId ? { sessionId } : {}, { signal: abort.signal })
        .then((value) => {
          if (abort.signal.aborted) return
          // 未能核实目录时只显示本次读取的提示，不叠加上一次保存的目录提示。
          if (value.scopeError === 'scope-unavailable') setError('')
          setData(value)
        })
        .catch((e) => {
          if (!abort.signal.aborted) setError(mcpError(t, e.message))
        })
        .finally(() => {
          if (!abort.signal.aborted) setLoading(false)
        })
      return () => abort.abort()
    }, [sessionId, revision])
    const currentRules = data?.rules.filter((r) => r.scope === scope) ?? []
    const disabled = busy || loading || !data?.sessionId ||
      (sessionId !== '' && sessionId !== data.sessionId) ||
      (scope === 'project' && (!data.project?.key || !data.project.path)) ||
      data.excluded || !!data.error || !!data.scopeError
    // 刷新、切换会话或切换范围后，旧菜单不再代表当前显示的目标。
    const latest = useRef(null)
    latest.current = { data, scope, disabled }
    const change = async (target, hidden) => {
      const now = latest.current
      if (disabled || now.disabled || now.data !== data || now.scope !== scope) return
      setBusy(true)
      setError('')
      try {
        setData(
          await mcpRequest('change', {
            sessionId: data.sessionId,
            scope,
            ...(scope === 'project' ? { projectKey: data.project.key } : {}),
            revision: data.revision,
            target,
            hidden,
          }, { token: data.token }),
        )
      } catch (e) {
        // 目标待重新核对或宿主已重启时只刷新页面，不自动重放写入。
        if (e.message === 'scope-changed' || e.message === 'scope-unavailable' || e.message === 'forbidden') {
          setData(null)
          setLoading(true)
          reload(n => n + 1)
        }
        setError(mcpError(t, e.message === 'forbidden' ? 'save-failed' : e.message))
      } finally {
        setBusy(false)
      }
    }
    const toolRule = (name, serverKey) =>
      currentRules.find(
        (r) =>
          r.serverKey === serverKey && !r.stale && !r.retired && (r.hidden.includes(name) || (r.all && !r.shown.includes(name))),
      )
    const openSession = async (id) => {
      try {
        await ctx.sessions.refresh()
        close?.()
        ctx.uiWorkspace.openSession(id)
      } catch {
        setError(t('mcp.session-unavailable'))
      }
    }
    useEffect(
      () =>
        ctx.contextMenus.register({
          id: owner,
          target: 'workbench-mcp',
          order: 100,
          resolve: (target) => {
            if (target.owner !== owner) return []
            if (target.kind === 'rule')
              return [
                {
                  id: 'remove',
                  label: t('mcp.remove'),
                  icon: { key: 'dwb-mcp-remove' },
                  disabled,
                  run: () => change({ kind: 'remove', id: target.id }, false),
                },
              ]
            if (target.kind === 'server') {
              const server = data?.servers.find((s) => s.key === target.key)
              if (!server) return []
              const hidden = currentRules.some(
                (r) => r.serverKey === server.key && r.all && !r.retired && !r.stale,
              )
              return [
                {
                  id: 'visibility',
                  label: t(hidden ? 'mcp.show' : 'mcp.hide'),
                  icon: { key: hidden ? 'dwb-mcp-show' : 'dwb-mcp-hide' },
                  disabled:
                    disabled ||
                    !server.bulk ||
                    !server.serverName ||
                    server.serverName.includes('__'),
                  run: () => change({ kind: 'server', key: server.key }, !hidden),
                },
              ]
            }
            const tool = data?.tools.find((s) => s.serverKey === target.serverKey && s.name === target.name),
              stat = data?.statistics.rows.find(
                (s) => s.serverKey === target.serverKey && s.name === target.name,
              ),
              hidden = !tool?.visible && !!toolRule(target.name, target.serverKey)
            const rows = [
              {
                id: 'visibility',
                label: t(hidden ? 'mcp.show' : 'mcp.hide'),
                icon: { key: hidden ? 'dwb-mcp-show' : 'dwb-mcp-hide' },
                disabled: disabled || !tool?.restrictable,
                run: () => tool?.restrictable && change({ kind: 'tool', name: target.name, serverKey: target.serverKey }, !hidden),
              },
            ]
            if (stat?.lastSessionId)
              rows.push({
                id: 'session',
                label: t('mcp.openSession'),
                icon: { key: 'dwb-mcp-session' },
                run: () => openSession(stat.lastSessionId),
              })
            return rows
          },
        }),
      [data, scope, busy, close, loading, sessionId, owner],
    )
    const menu = (e, target) => {
      if (e.type === 'keydown' && e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return
      e.preventDefault()
      e.stopPropagation()
      e.currentTarget.focus({ preventScroll: true })
      const r = e.currentTarget.getBoundingClientRect()
      ctx.contextMenus.open(
        { kind: 'workbench-mcp', value: { ...target, owner } },
        {
          x: e.type === 'keydown' ? r.left : e.clientX,
          y: e.type === 'keydown' ? r.bottom : e.clientY,
        },
      )
    }
    const stats = data?.statistics.rows ?? [],
      groups = data
        ? [
            ...data.servers,
            ...['unverified', 'resources']
              .filter(
                (key) =>
                  data.tools.some((r) => r.serverKey === key) ||
                  stats.some((r) => r.serverKey === key),
              )
              .map((key) => ({ key, serverName: t('mcp.' + key) })),
          ]
        : []
    for (const stat of stats)
      if (!groups.some((g) => g.key === stat.serverKey))
        groups.push({ key: stat.serverKey, serverName: t('mcp.stale'), retired: true })
    const filtered = groups.filter((g) =>
      [
        g.serverName,
        g.entryId,
        g.target,
        ...data.tools.filter((r) => r.serverKey === g.key).map((r) => r.name),
        ...stats.filter((r) => r.serverKey === g.key).map((r) => r.name),
      ]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
    )
    const titleOf = (id) => ctx.sessions.list.getSnapshot().byId?.[id]?.displayTitle ?? id
    const phaseOf = (g) =>
      g.enabled === false
        ? 'disabled'
        : ['active', 'pending', 'failed', 'unloading'].includes(g.phase)
          ? g.phase
          : g.phase === 'loading'
            ? 'loadingPhase'
            : 'unloaded'

    return h('div', { className: 'dwb-mcp', 'aria-busy': loading },
      h('header', { className: 'dwb-mcp-head' },
        h(ui.IconCordisPluginOutlineRegular, { size: 16 }),
        h('h2', null, t('mcp.title')),
        h('button', { disabled: busy, onClick: () => { setError(''); reload((n) => n + 1) } }, t('mcp.refresh'))),
      loading ? h('p', { role: 'status' }, t('mcp.loading')) : null,
      error ? h('p', { className: 'dwb-mcp-notice', role: 'status' }, error) : null,
      data ? h(Fragment, null,
        h('div', { className: 'dwb-mcp-filters' },
          h(WorkbenchSelect, {
            label: t('mcp.session'), value: data.sessionId ?? '', onChange: id => { setError(''); setSession(id) }, disabled: busy,
            options: [...(!data.sessionId ? [{ id: '', label: t('mcp.noSession') }] : []), ...data.sessions.map((s) => ({ id: s.id, label: titleOf(s.id) }))],
          }),
          h(WorkbenchSelect, {
            label: t('mcp.scope'), value: scope, onChange: setScope, disabled: busy,
            options: [{ id: 'session', label: t('mcp.current') }, { id: 'project', label: t('mcp.project') }],
          }),
          h('input', { type: 'search', value: query, onChange: (e) => setQuery(e.target.value), placeholder: t('mcp.filter'), 'aria-label': t('mcp.filter') })),
        data.project ? h('p', { className: 'dwb-mcp-small' }, data.project.path) : null,
        data.excluded ? h('p', { className: 'dwb-mcp-notice' }, t('mcp.excluded')) : null,
        data.error || data.scopeError ? h('p', { className: 'dwb-mcp-notice', role: 'status' }, mcpError(t, data.error ?? data.scopeError)) : null,
        h('p', { className: 'dwb-mcp-small' }, t('mcp.since', { time: workbenchClock(data.statistics.startedAt, app.clock) })),
        h('div', { className: 'dwb-mcp-list' },
          !filtered.length
            ? h('p', null, t(query ? 'mcp.emptyMatch' : 'mcp.empty'))
            : filtered.map((group) => h(McpServerGroup, { key: group.key, t, clock: app.clock, group, data, stats, query, phaseOf, menu }))),
        h(McpRulesSection, { t, rules: currentRules, menu }),
        h('footer', { className: 'dwb-mcp-foot dwb-mcp-small' },
          h('p', null, t('mcp.measure')),
          h('p', null, t('mcp.effect')),
          data.statistics.droppedCalls || data.statistics.droppedPending
            ? h('p', null, t('mcp.limited', { calls: data.statistics.droppedCalls, pending: data.statistics.droppedPending }))
            : null)) : null)
  }
  /** MCP 工具表格的一行（名称、只读/运行中状态、可见性与调用统计）。 */
  function McpToolRow({ t, clock, tool, serverKey, stat, menu }) {
    const detail = h('td', null,
      tool.name,
      !tool.restrictable && tool.registered !== false ? h('p', { className: 'dwb-mcp-small' }, t('mcp.readonly')) : null,
      stat?.inFlight ? h('p', { className: 'dwb-mcp-small' }, `${stat.inFlight} ${t('mcp.inFlight')}`) : null,
      stat?.incomplete ? h('p', { className: 'dwb-mcp-small' }, t('mcp.incomplete', { n: stat.incomplete })) : null,
      stat?.lastFailureAt ? h('p', { className: 'dwb-mcp-small' }, `${t('mcp.lastFailure')} · ${workbenchClock(stat.lastFailureAt, clock)}`) : null)
    return h('tr', {
      tabIndex: 0,
      onContextMenu: (e) => menu(e, { kind: 'tool', name: tool.name, serverKey }),
      onKeyDown: (e) => menu(e, { kind: 'tool', name: tool.name, serverKey }),
    },
    detail,
    h('td', null, t(tool.registered === false ? 'mcp.unregistered' : tool.visible ? 'mcp.visible' : 'mcp.hidden')),
    h('td', null, stat?.calls ?? 0),
    h('td', { className: stat?.failures ? 'dwb-mcp-warn' : '' }, stat?.failures ?? 0),
    h('td', null, stat?.completed ? `${(stat.durationMs / stat.completed).toFixed(1)} ms` : '—'))
  }

  /** 单个 MCP 服务器折叠分组与其下属工具表。 */
  function McpServerGroup({ t, clock, group, data, stats, query, phaseOf, menu }) {
    const tools = new Map(data.tools.filter((r) => r.serverKey === group.key).map((r) => [r.name, r]))
    for (const r of stats.filter((r) => r.serverKey === group.key)) {
      if (!tools.has(r.name)) tools.set(r.name, { name: r.name, serverKey: group.key, registered: false, visible: false, restrictable: false })
    }
    const total = stats.filter((r) => r.serverKey === group.key)
      .reduce((a, r) => ({ calls: a.calls + r.calls, failures: a.failures + r.failures }), { calls: 0, failures: 0 })
    const needle = query.trim().toLowerCase()
    const groupText = [group.serverName, group.entryId, group.target].join(' ').toLowerCase()
    const matches = [...tools.values()].filter((r) => r.name.toLowerCase().includes(needle) || groupText.includes(needle))
    const collapsedContent = h('div', { className: 'dwb-mcp-summary' },
      h('span', { className: 'dwb-mcp-name' },
        h('span', null, group.serverName ?? group.entryId,
          h('div', { className: 'dwb-mcp-target' }, group.entryId ? `${group.transport ?? 'MCP'} · ${group.target ?? t('mcp.unknownTarget')}` : ''))),
      h('span', { className: 'dwb-mcp-small dwb-mcp-phase' }, group.entryId ? `${t('mcp.phase')} · ${t('mcp.' + phaseOf(group))}` : ''),
      h('span', { className: 'dwb-mcp-small' }, `${[...tools.values()].filter((r) => r.visible).length}/${tools.size} ${t('mcp.visible')}`),
      h('span', { className: 'dwb-mcp-summary-call' }, `${total.calls} ${t('mcp.calls')}`),
      h('span', { className: `dwb-mcp-summary-call${total.failures ? ' dwb-mcp-warn' : ''}` }, `${total.failures} ${t('mcp.failures')}`))
    return h('div', {
      className: 'dwb-mcp-server',
      onContextMenu: (e) => menu(e, { kind: 'server', key: group.key }),
      onKeyDown: (e) => { if (!e.target.closest('tr')) menu(e, { kind: 'server', key: group.key }) },
    },
    h(WorkbenchDisclosure, {
      title: group.serverName ?? group.entryId, keepContentWhenOpen: true,
      rowClassName: 'dwb-mcp-group-row', contentClassName: 'dwb-mcp-group-content',
      contentLayoutClassName: 'dwb-mcp-group-layout', titleClassName: 'dwb-mcp-group-title',
      collapsedContent,
    },
    group.key === 'unverified' ? h('p', { className: 'dwb-mcp-small' }, t('mcp.grouping')) : null,
    h('table', { className: 'dwb-mcp-table' },
      h('thead', null, h('tr', null, ...['tools', 'visible', 'calls', 'failures', 'average'].map((k) => h('th', { key: k, scope: 'col' }, t('mcp.' + k))))),
      h('tbody', null, ...matches.map((tool) => h(McpToolRow, {
        key: tool.name, t, clock, tool, serverKey: group.key,
        stat: stats.find((r) => r.serverKey === group.key && r.name === tool.name), menu,
      }))))))
  }

  /** MCP 隐藏规则区。 */
  function McpRulesSection({ t, rules, menu }) {
    return h('section', null,
      h('h3', null, t('mcp.rules')),
      rules.length
        ? rules.map((r) =>
          h('div', {
            key: r.id, className: 'dwb-mcp-rule', tabIndex: 0, 'data-stale': r.stale,
            onContextMenu: (e) => menu(e, { kind: 'rule', id: r.id }),
            onKeyDown: (e) => menu(e, { kind: 'rule', id: r.id }),
          },
          h('p', null,
            r.serverName ?? t('mcp.' + (r.serverKey === 'resources' ? 'resources' : 'unverified')), ' · ',
            r.stale ? t('mcp.stale') : r.all ? t('mcp.all') : t('mcp.exact', { n: r.hidden.length })),
          r.shown.length ? h('p', { className: 'dwb-mcp-small' }, t('mcp.exceptions', { n: r.shown.length })) : null))
        : h('p', { className: 'dwb-mcp-small' }, t('mcp.noRules')))
  }

  function applyMcp(app) {
    const { ctx, t } = app,
      disposers = [],
      keep = (d) => disposers.push(d)
    keep(mountModuleStyle(MCP_PAGE, MCP_STYLE))
    keep(
      ctx.slots.inject('settings.section', () =>
        ctx.slots.register(
          {
            name: 'settings.section',
            id: MCP_PAGE,
            order: 30,
            label: () => t('mcp.title'),
            locale: PACKAGE_NAME,
          },
          (props) => h(McpPanel, { ...props, app }),
        ),
      ),
    )
    keep(
      ctx.slots.inject('settings.section.icon', () =>
        ctx.slots.register({ name: 'settings.section.icon', id: MCP_PAGE }, (props) =>
          h(ui.IconCordisPluginOutlineRegular, props),
        ),
      ),
    )
    keep(
      ctx.slots.inject('contextMenu.icon', function* () {
        yield ctx.slots.register({ name: 'contextMenu.icon', key: 'dwb-mcp-show' }, (props) =>
          h(ui.IconCheckOutlineRegular, props),
        )
        yield ctx.slots.register({ name: 'contextMenu.icon', key: 'dwb-mcp-hide' }, (props) =>
          h(ui.IconCloseOutlineRegular, props),
        )
        yield ctx.slots.register({ name: 'contextMenu.icon', key: 'dwb-mcp-remove' }, (props) =>
          h(ui.IconTrashOutlineRegular, props),
        )
        yield ctx.slots.register({ name: 'contextMenu.icon', key: 'dwb-mcp-session' }, (props) =>
          h(ui.IconQueueOutlineRegular, props),
        )
      }),
    )
    keep(
      ctx.sidebarRightTabs.register({
        id: MCP_PAGE,
        kind: MCP_KIND,
        title: () => t('mcp.title'),
        guide: [
          {
            id: 'mcp',
            order: 58,
            title: () => t('mcp.title'),
            description: () => t('mcp.guide'),
            icon: (props) => h(ui.IconCordisPluginOutlineRegular, props),
          },
        ],
      }),
    )
    keep(
      ctx.slots.inject('sidebar.right.pane.tab', () =>
        ctx.slots.register(
          { name: 'sidebar.right.pane.tab', key: MCP_PAGE, locale: PACKAGE_NAME },
          (props) => h(McpPanel, { ...props, app }),
        ),
      ),
    )
    return () => {
      for (const dispose of disposers.reverse()) dispose()
    }
  }

  defineFeature('mcp', { inject: MCP_INJECT, zh: MCP_ZH, en: MCP_EN, mount: applyMcp })

  // ---- src/client/memory.js ----
  /** 项目记忆工具行使用原生 DisclosureRow，展开查看项目路径和记忆正文或失败原因。 */

  const MEMORY_ZH = {
    'memory.read': '读取项目记忆', 'memory.write': '写入项目记忆',
    'memory.empty': '暂无项目记忆', 'memory.size': '{bytes} 字节', 'memory.failed': '无法完成项目记忆操作',
  }
  const MEMORY_EN = {
    'memory.read': 'Read project memory', 'memory.write': 'Write project memory',
    'memory.empty': 'No project memory yet', 'memory.size': '{bytes} bytes', 'memory.failed': 'Could not complete the project memory operation',
  }

  /** 两个工具共用一行结构，正文按纯文本显示，不执行记忆里的 HTML。 */
  function MemoryToolRow({ phase, block, writing, t }) {
    const [open, setOpen] = useState(false)
    const preparing = phase === 'preparing' || block === undefined || !('kind' in block)
    const meta = block?.meta
    const details = (block?.content ?? []).map(item => item.type === 'text' ? item.text : JSON.stringify(item)).join('\n')
    const failed = block?.isError === true
    let memoryText = details
    if (!failed && details) {
      // 旧日志或工具失败可能不是本行的 JSON 结果；这种情况下保留原文。
      try { const result = JSON.parse(details); if (typeof result.content === 'string') memoryText = result.content } catch { /* 保留非 JSON 的日志结果。 */ }
    }
    const title = t(writing ? 'memory.write' : 'memory.read')
    const summary = failed ? t('memory.failed') : meta?.exists === false ? t('memory.empty') : meta ? t('memory.size', { bytes: meta.bytes }) : ''
    return h('div', { 'data-tool': writing ? 'memory_write' : 'memory_view', 'data-state': preparing ? 'running' : failed ? 'error' : 'ok' },
      h(ui.DisclosureRow, {
        title, icon: h(failed ? ui.IconWarningOutlineRegular : writing ? ui.IconSaveOutlineRegular : ui.IconSearchOutlineRegular, { size: 14 }),
        open, expandable: !preparing && details !== '', expandOnRowClick: true,
        running: preparing, onToggle: () => setOpen(value => !value),
        collapsedContent: toolRowSummary(summary, { error: failed }),
      }, h('div', null,
        meta?.project ? h('p', { style: { overflowWrap: 'anywhere', fontSize: 12 } }, meta.project) : null,
        h('pre', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 12 } }, memoryText || t('memory.empty')))))
  }

  /** 注册两个工具名的呈现；关闭功能行撤销两个槽位。 */
  function applyMemory({ ctx, t }) {
    const disposers = [false, true].map(writing => ctx.effect(() => ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
      name: 'tool.call.toolview', key: writing ? 'memory_write' : 'memory_view', locale: PACKAGE_NAME,
    }, props => h(MemoryToolRow, { ...props, writing, t }))), 'workbench memory tool row'))
    return () => { for (const dispose of disposers.reverse()) dispose() }
  }

  defineFeature('memory', { zh: MEMORY_ZH, en: MEMORY_EN, mount: app => applyMemory(app) })

  // ---- lib/workspace-trust-route.js ----
  /**
   * 工作区信任（dsh-workbench/workspace-trust）：dsh-better-sidebar 的 HTML 预览路由
   * `/sidebar/html/<会话 id>/<绝对路径>` 的解码，和浏览器一侧对内联资源地址的分类。
   * 宿主端和网页端共用（scripts/build-client.mjs 把它拼进 lib/client.js），所以不 import 任何模块。
   * 解码规则照抄 dsh-better-sidebar 0.32.0 `src/html-route.ts` 的 decodeHtmlUrl：会话 id 和路径各段
   * 分别 decodeURIComponent；第一个路径段为空表示 UNC；`~` 开头保留原样；Windows 盘符段不加前导斜杠。
   */

  /** 预览路由的前缀（不含反向代理的目录前缀）。 */
  const PREVIEW_ROUTE_MARK = '/sidebar/html/'

  /**
   * 解码路由前缀之后的那一段。
   * @param {unknown} rest 形如 `S1/workspace/project/index.html`。
   * @returns {{ sessionId: string, path: string } | null} 解码不了、缺会话或路径、含 NUL 时为 null。
   */
  function decodePreviewRoute(rest) {
    if (typeof rest !== 'string' || rest === '' || rest.startsWith('/')) return null
    let segments
    try {
      segments = rest.split('/').map(segment => decodeURIComponent(segment))
    } catch {
      return null
    }
    if (segments.some(segment => segment.includes('\0'))) return null
    const [sessionId, ...pathSegments] = segments
    if (sessionId === undefined || sessionId === '') return null
    const unc = pathSegments[0] === ''
    const tail = unc ? pathSegments.slice(1) : pathSegments
    if (tail.length === 0 || tail.some(segment => segment === '')) return null
    if (unc) return { sessionId, path: `//${tail.join('/')}` }
    if (tail[0] === '~' || /^[A-Za-z]:$/.test(tail[0])) return { sessionId, path: tail.join('/') }
    return { sessionId, path: `/${tail.join('/')}` }
  }

  /** 协议、用户名、密码、主机、端口都相同。`dsh-app:` 这类自定义协议的 URL.origin 是 "null"，不能拿来比。 */
  function sameOrigin(a, b) {
    return a.protocol === b.protocol && a.username === b.username && a.password === b.password
      && a.hostname === b.hostname && a.port === b.port
  }

  /**
   * 内联器要取的一个地址该怎么办。只看地址形状，不判断边界（边界在宿主端）：
   * - `route`：和文档同源、同一个反向代理前缀、同一个会话的 `/sidebar/html/` 地址，交给宿主端；
   * - `other-session`：同一路由下别的会话；
   * - `other-route`：同源的其他路径（`/api/…`、`/sidebar/api/…` 等）；
   * - `cross-origin`：不同源或不是合法地址（内联器本来就不会取）。
   * @param {string} url 内联器解析出的绝对地址。
   * @param {string} documentUrl 预览文档的绝对地址。
   * @returns {{ kind: 'route', document: string, resource: string } | { kind: 'other-session' | 'other-route' | 'cross-origin' }} 分类。
   */
  function classifyPreviewResource(url, documentUrl) {
    let target, doc
    try {
      target = new URL(url)
      doc = new URL(documentUrl)
    } catch {
      return { kind: 'cross-origin' }
    }
    if (!sameOrigin(target, doc)) return { kind: 'cross-origin' }
    const at = doc.pathname.indexOf(PREVIEW_ROUTE_MARK)
    if (at === -1) return { kind: 'other-route' }
    const prefix = doc.pathname.slice(0, at + PREVIEW_ROUTE_MARK.length)
    const documentRest = doc.pathname.slice(prefix.length)
    const session = documentRest.split('/')[0]
    if (!target.pathname.startsWith(prefix)) return { kind: 'other-route' }
    if (session === '' || !target.pathname.startsWith(`${prefix}${session}/`)) return { kind: 'other-session' }
    return { kind: 'route', document: documentRest, resource: target.pathname.slice(prefix.length) }
  }

  // ---- src/client/workspace-trust-model.js ----
  /**
   * 工作区信任（dsh-workbench/workspace-trust）网页端的纯函数：判断预览是否走内联、每个文档的资源记录、
   * 说明条该显示哪一种。不碰 DOM 和 React，测试直接 import。
   */

  /** 每个文档最多内联的资源个数和总字节数；超过的按「超过读取上限」拦下。 */
  const TRUST_MAX_RESOURCES = 256
  const TRUST_MAX_TOTAL_BYTES = 64 * 1024 * 1024
  /** 每个文档同时在途的资源请求数。内联器用 Promise.all 一次发出全部请求，这里排队。 */
  const TRUST_MAX_INFLIGHT = 4

  /**
   * 并发闸门：同时最多 max 个在跑，其余排队（不拒绝；总数由资源记录的名额限住）。
   * @param {number} max 同时在跑的上限。
   * @returns {{ run: <T>(task: () => Promise<T>) => Promise<T> }} 闸门。
   */
  function createConcurrencyGate(max) {
    let active = 0
    const waiting = []
    const next = () => {
      if (active >= max || waiting.length === 0) return
      active++
      const { task, resolve, reject } = waiting.shift()
      Promise.resolve().then(task).then(resolve, reject).finally(() => { active--; next() })
    }
    return { run: task => new Promise((resolve, reject) => { waiting.push({ task, resolve, reject }); next() }) }
  }

  /** 拦下原因在汇总里的先后。 */
  const TRUST_REASON_ORDER = ['outside', 'hidden', 'type', 'other-route', 'other-session', 'too-large', 'limit', 'not-file', 'changed', 'missing', 'no-workspace', 'error']

  /**
   * 和 dsh-better-sidebar 的 HtmlPreviewFrame 同一个条件：沙箱开着，且页面基准是桌面壳的 `dsh-app:`。
   * 只有这时它才在顶层页面里取资源再内联；其余情况 iframe 直接指向路由，和信任无关。
   * @param {{ sandboxed?: boolean, src?: string }} props 预览框的属性。
   * @param {string} baseUrl 页面基准。
   * @returns {boolean} 是否走内联。
   */
  function previewInlines(props, baseUrl) {
    if (props?.sandboxed !== true || typeof props.src !== 'string' || props.src === '') return false
    try {
      return new URL(baseUrl).protocol === 'dsh-app:'
    } catch {
      return false
    }
  }

  /**
   * 预览文档地址里的会话和路径。
   * @param {string} documentUrl 绝对地址。
   * @returns {{ sessionId: string, path: string } | null} 不是 /sidebar/html/ 地址时 null。
   */
  function previewDocumentOf(documentUrl) {
    let url
    try {
      url = new URL(documentUrl)
    } catch {
      return null
    }
    const at = url.pathname.indexOf(PREVIEW_ROUTE_MARK)
    return at === -1 ? null : decodePreviewRoute(url.pathname.slice(at + PREVIEW_ROUTE_MARK.length))
  }

  /**
   * 显示用的地址：同源时写路径（解码），不同源时写原地址。
   * @param {string} url 绝对地址。
   * @returns {string} 显示文字。
   */
  function displayOfUrl(url) {
    try {
      const parsed = new URL(url)
      const at = parsed.pathname.indexOf(PREVIEW_ROUTE_MARK)
      const decoded = at === -1 ? null : decodePreviewRoute(parsed.pathname.slice(at + PREVIEW_ROUTE_MARK.length))
      if (decoded !== null) return decoded.path
      return decodeURIComponent(parsed.pathname) + parsed.search
    } catch {
      return url
    }
  }

  /**
   * 每个文档按信任版本记录未内联的资源，成功读取只计入额度。
   * @returns {{ note: (entry: { reason: string, display?: string }) => void, reserve: () => boolean, charge: (bytes: number) => boolean, snapshot: () => object, subscribe: (listener: () => void) => () => void }} 记录。
   */
  function createTrustRecord() {
    let state = { items: [] }
    let count = 0, total = 0
    const listeners = new Set()
    return {
      /** 发请求之前占一个名额（同步，并发调用也不会超）；名额用完返回 false。 */
      reserve() {
        if (count >= TRUST_MAX_RESOURCES) return false
        count += 1
        return true
      },
      /** 字节数计入总量；超过总量时返回 false，调用方按 limit 记。 */
      charge(bytes) {
        if (total + bytes > TRUST_MAX_TOTAL_BYTES) return false
        total += bytes
        return true
      },
      note({ reason, display }) {
        if (reason !== 'untrusted' && reason !== 'document-outside' && !TRUST_REASON_ORDER.includes(reason)) reason = 'error'
        state = { items: [...state.items, { reason, display }] }
        for (const listener of [...listeners]) listener()
      },
      snapshot: () => state,
      subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    }
  }

  /**
   * 预览是否运行脚本（交互预览）。只有工作区已信任、而且文档在这个工作区里时才是；其余一律按官方的静态预览：
   * sandbox=""，脚本不运行，CSP 只放行 data:（better-sidebar 补丁里的默认）。
   * @param {{ state: string, trusted?: boolean, documentInside?: boolean } | undefined} status 宿主判定的工作区和文档状态。
   * @param {object} record 资源记录；宿主在读取时报告文档越界或撤销信任，也退回静态。
   * @returns {boolean} 是否运行脚本。
   */
  function previewInteractive(status, record) {
    const notice = trustNoticeOf(status, record)
    return status?.state === 'ready' && status.trusted === true && status.documentInside === true
      && (notice === null || notice.kind === 'blocked')
  }

  /**
   * 说明条显示哪一种。
   * - untrusted：没信任，静态预览，一直显示（带信任按钮）；
   * - document-outside：文件不在会话的工作区里，静态预览，一直显示（没有信任按钮）；
   * - error：读不到信任状态，静态预览，一直显示（带重试）；
   * - blocked：已信任，有资源被拦下或没找到；
   * - null：不显示（状态还没回来；已信任且全部加载）。
   * @param {{ state: 'loading' | 'ready' | 'error', trusted?: boolean, documentInside?: boolean } | undefined} status 宿主判定的工作区和文档状态。
   * @param {{ items: { reason: string, display: string }[] }} record 资源记录。
   * @returns {null | { kind: string, count?: number, blocked?: number, missing?: number, reasons?: [string, number][], items?: object[] }} 说明条。
   */
  function trustNoticeOf(status, record) {
    if (status === undefined || status.state === 'loading') return null
    if (status.state === 'error') return { kind: 'error' }
    if (status.documentInside !== true || record.items.some(item => item.reason === 'document-outside')) return { kind: 'document-outside' }
    if (!status.trusted || record.items.some(item => item.reason === 'untrusted')) return { kind: 'untrusted' }
    const notLoaded = record.items.length
    if (notLoaded === 0) return null
    const tally = new Map()
    for (const item of record.items) tally.set(item.reason, (tally.get(item.reason) ?? 0) + 1)
    const reasons = [...tally].sort((a, b) => rank(a[0]) - rank(b[0]))
    const missing = tally.get('missing') ?? 0
    return { kind: 'blocked', count: notLoaded, blocked: notLoaded - missing, missing, reasons, items: record.items }
  }

  const rank = reason => {
    const at = TRUST_REASON_ORDER.indexOf(reason)
    return at === -1 ? TRUST_REASON_ORDER.length : at
  }

  // ---- src/client/workspace-trust-copy.js ----
  /** 工作区信任的界面文字。用语查过 dsh-terms：工作区、信任、撤销（Revoke）、未找到、重试、查看、收起都是 DSH 的词。 */
  const WORKSPACE_TRUST_ZH = {
    'trust.notice.static': '未运行脚本，未加载本地和网络资源',
    'trust.notice.changed': '工作区或预览文件已变化，请重新确认是否信任工作区 {path}。确认后，页面脚本可读取工作区中允许的资源，也可将其发送到外部。',
    'trust.notice.untrusted': '工作区 {path} 未被信任，预览仅显示页面本身的静态内容。信任后将运行页面脚本，读取工作区中的样式、脚本、图片、字体、音视频和字幕；页面中的脚本可读取这些文件的内容，也可将其发送到外部。点文件和工作区之外的文件仍不读取。',
    'trust.notice.outside': '此文件不在工作区 {path} 内，预览只显示静态内容。',
    'trust.notice.error': '无法读取工作区信任状态，预览只显示静态内容。',
    'trust.notice.blocked': '已拦截 {count} 个本地资源',
    'trust.notice.missing': '{count} 个本地资源未找到',
    'trust.action.trust': '信任此工作区',
    'trust.action.retry': '重试',
    'trust.action.show': '展开',
    'trust.action.hide': '收起',
    'trust.error.tooBroad': '根目录、主目录及其上层文件夹，以及主目录下的 Downloads、Desktop、Documents 本身不能设为信任；其他子文件夹可以。',
    'trust.error.failed': '无法信任此工作区，请重试。',
    'trust.reason.outside': '不在工作区内',
    'trust.reason.hidden': '点文件或点目录',
    'trust.reason.type': '类型不允许',
    'trust.reason.other-route': '同源的其他接口',
    'trust.reason.other-session': '其他会话的文件',
    'trust.reason.too-large': '超过大小上限',
    'trust.reason.limit': '超过读取上限',
    'trust.reason.not-file': '不是普通文件',
    'trust.reason.changed': '读取时文件已变化',
    'trust.reason.missing': '未找到',
    'trust.reason.error': '无法读取',
    'trust.reason.no-workspace': '未找到工作区',
    'trust.settings.title': '工作区信任',
    'trust.settings.description': '桌面端预览 HTML 时，只为下列工作区读取页面引用的样式、脚本、图片、字体、音视频和字幕；页面中的脚本可以读取这些文件，也可以将其发送到外部。点文件和工作区之外的文件不读取。',
    'trust.settings.empty': '没有已信任的工作区。',
    'trust.settings.trustedAt': '信任于 {time}',
    'trust.settings.revoke': '撤销信任',
    'trust.settings.loadFailed': '无法读取或更新已信任的工作区。请重新打开此页面后重试。',
  }

  const WORKSPACE_TRUST_EN = {
    'trust.notice.static': 'Scripts not run; local and network resources not loaded',
    'trust.notice.changed': 'The workspace or preview file changed. Confirm whether you trust workspace {path}. After confirmation, scripts on the page can read permitted workspace resources and send them elsewhere.',
    'trust.notice.untrusted': 'Workspace {path} is not trusted, so the preview shows only the page’s static content. Once trusted, the preview runs page scripts and reads styles, scripts, images, fonts, audio, video and subtitles inside the workspace, and scripts on the page can read these files and send them elsewhere; dotfiles and files outside it stay unread.',
    'trust.notice.outside': 'This file is not inside workspace {path}, so the preview shows only static content.',
    'trust.notice.error': 'Could not read the workspace trust state, so the preview shows only static content.',
    'trust.notice.blocked': '{count} local resources blocked',
    'trust.notice.missing': '{count} local resources not found',
    'trust.action.trust': 'Trust this workspace',
    'trust.action.retry': 'Retry',
    'trust.action.show': 'Show',
    'trust.action.hide': 'Collapse',
    'trust.error.tooBroad': 'Root folders, the home folder and the folders that contain it, and Downloads, Desktop and Documents themselves cannot be trusted; other subfolders can.',
    'trust.error.failed': 'Could not trust this workspace. Try again.',
    'trust.reason.outside': 'Outside the workspace',
    'trust.reason.hidden': 'Dotfile or dot folder',
    'trust.reason.type': 'Type not allowed',
    'trust.reason.other-route': 'Other same-origin route',
    'trust.reason.other-session': 'Another session’s file',
    'trust.reason.too-large': 'Over the size limit',
    'trust.reason.limit': 'Over the read limit',
    'trust.reason.not-file': 'Not a regular file',
    'trust.reason.changed': 'File changed while reading',
    'trust.reason.missing': 'Not found',
    'trust.reason.error': 'Could not read',
    'trust.reason.no-workspace': 'Workspace not found',
    'trust.settings.title': 'Workspace trust',
    'trust.settings.description': 'When previewing HTML on desktop, only these workspaces have the styles, scripts, images, fonts, audio, video and subtitles a page references read, and scripts on the page can read them and send them elsewhere; dotfiles and files outside the workspace are never read.',
    'trust.settings.empty': 'No trusted workspaces.',
    'trust.settings.trustedAt': 'Trusted {time}',
    'trust.settings.revoke': 'Revoke trust',
    'trust.settings.loadFailed': 'Could not read or update the trusted workspaces. Reopen this page and try again.',
  }

  // ---- src/client/workspace-trust.js ----
  /**
   * 工作区信任（dsh-workbench/workspace-trust）的网页端。
   *
   * dsh-better-sidebar 打过工作台补丁后，它的 HtmlPreviewFrame 每次渲染都看 `globalThis.__dshWorkbenchHtmlPreviewFrame`：
   * 在时把预览交给这里的 WorkspaceTrustFrame（并把原来的预览框作为 Frame 传进来），不在时照原样渲染，原样渲染时
   * 自带的 fetchInlineResource 什么都不读。这里只在它会内联的时候（沙箱开着、桌面壳 `dsh-app:`）加一个外框：
   * 上面是说明条，下面是原来的预览框，并给它一个按工作区信任取资源的读取函数（fetchInlineResource 属性）。
   * 每次打开或切换文档都重新预检；本次回答回来前不挂预览框。信任或撤销后版本号加一，预览框重新挂载、重新内联。
   *
   * 浏览器一侧只做便宜的分类（不是同一个会话的 /sidebar/html/ 地址直接拦下；没信任时不发请求），
   * 边界检查和读取都在宿主端（lib/workspace-trust-read.js）。
   */

  const WORKSPACE_TRUST_GLOBAL = '__dshWorkbenchHtmlPreviewFrame'
  const WORKSPACE_TRUST_PAGE = 'dsh-workbench-workspace-trust'
  const WORKSPACE_TRUST_API = 'api/dsh-workbench.workspace-trust'

  /**
   * 宿主端信任状态在网页端的缓存。按会话和文档路径记状态；信任、撤销、重试之后，状态变了的文档版本号加一。
   * @param {(url: string, init?: object) => Promise<Response>} [request] fetch（测试注入）。
   * @returns {object} 状态缓存和请求方法。
   */
  function createTrustClient(request = (url, init) => fetch(url, init)) {
    const documents = new Map()
    const previews = new Map()
    const retain = ref => {
      const key = keyOf(ref)
      const slot = previews.get(key) ?? { count: 0, controller: new AbortController() }
      previews.set(key, slot)
      slot.count++
      return () => {
        if (--slot.count || previews.get(key) !== slot) return
        previews.delete(key)
        documents.delete(key)
        pending.delete(key)
        slot.controller.abort()
      }
    }
    const keyOf = ref => JSON.stringify([ref.sessionId, ref.path])
    const pending = new Map()
    const listeners = new Set()
    const emit = () => { for (const listener of [...listeners]) listener() }
    // POST 要带的令牌只由 GET 列表回答（见 lib/workspace-trust.js）；宿主端重启后换了，就重新取一次再发。
    let token
    const readList = async signal => {
      const response = await request(WORKSPACE_TRUST_API, { credentials: 'same-origin', signal })
      const value = await response.json()
      if (!response.ok || value?.ok !== true || !Array.isArray(value.workspaces)) throw new Error('list')
      if (typeof value.token === 'string') token = value.token
      return value.workspaces
    }
    const post = async (path, body, signal) => {
      if (token === undefined) await readList(signal)
      const attempt = () => request(path, {
        method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-dsh-workbench-trust': token ?? '' }, body: JSON.stringify(body), signal,
      })
      let response = await attempt()
      if (response.status === 403) {
        const reason = await response.clone().json().then(value => value?.reason, () => undefined)
        if (reason === 'forbidden') {
          await readList(signal)
          response = await attempt()
        }
      }
      return response
    }
    const send = async (path, body, signal) => {
      const response = await post(path, body, signal)
      let value
      try {
        value = await response.json()
      } catch {
        value = undefined
      }
      return { ok: response.ok, value }
    }
    const load = (documentRef, { bump = false, reconfirm = false, confirmed } = {}) => {
      const key = keyOf(documentRef)
      const slot = previews.get(key)
      if (!slot) return Promise.resolve(undefined)
      const before = documents.get(key)
      // 首次预检还在途的文档也参与信任变更后的刷新。
      if (before === undefined) documents.set(key, { state: 'loading', documentRef, revision: 0 })
      const job = (async () => {
        let next
        try {
          const { ok, value } = await send(WORKSPACE_TRUST_API, { action: 'status', sessionId: documentRef.sessionId, documentPath: documentRef.path }, slot.controller.signal)
          if (!ok || value?.ok !== true) throw new Error('status')
          const documentInside = value.documentInside === true
          const confirmation = value.confirmation
          if (documentInside && (typeof confirmation !== 'string' || !confirmation)) throw new Error('confirmation')
          // 提交后再取状态时目标也可能刚好换了。即使新目录在名单里，旧点击也不能启用它的脚本。
          const targetChanged = before?.confirmation !== undefined && before.confirmation !== confirmation
          const needsConfirmation = reconfirm || (before?.reconfirm === true && confirmed !== confirmation)
            || (before?.trusted === false && targetChanged)
          const trusted = value.trusted === true && !needsConfirmation
          const changed = before?.state === 'ready' && (before.trusted !== trusted || before.documentInside !== documentInside || before.realRoot !== value.realRoot)
          next = { state: 'ready', documentRef, trusted, documentInside, confirmation, reconfirm: needsConfirmation,
            root: value.root, realRoot: value.realRoot, display: value.display, revision: (before?.revision ?? 0) + (changed || bump ? 1 : 0) }
        } catch {
          next = { ...before, documentRef, state: 'error', revision: (before?.revision ?? 0) + (bump ? 1 : 0) }
        }
        // 撤销或重试可能已发出更新的查询；旧响应不能覆盖它，也不能交给等候中的资源读取器。
        if (pending.get(key) !== job) return pending.get(key) ?? documents.get(key)
        documents.set(key, next)
        pending.delete(key)
        emit()
        return next
      })()
      pending.set(key, job)
      return job
    }
    const reloadAll = confirmed => Promise.all([...documents.values()].map(status => load(status.documentRef, { confirmed })))
    return {
      retain,
      dispose() {
        for (const slot of previews.values()) slot.controller.abort()
        previews.clear()
        pending.clear()
        documents.clear()
      },
      subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      status: ref => ref === null ? undefined : documents.get(keyOf(ref)),
      /** 状态回来之后的值；已有就直接给，正在读就等它。 */
      ready(documentRef) {
        const key = keyOf(documentRef)
        if (pending.has(key)) return pending.get(key)
        const known = documents.get(key)
        return known !== undefined ? Promise.resolve(known) : load(documentRef)
      },
      load,
      async trust(status) {
        // 必须使用本次渲染显示的目录及其确认值，不能从后来刷新的缓存里替换目标。
        const { documentRef, confirmation } = status
        const current = documents.get(keyOf(documentRef))
        if (current?.state !== 'ready' || !confirmation || current.confirmation !== confirmation) return { ok: false, reason: 'changed' }
        let result
        try {
          result = await send(WORKSPACE_TRUST_API, { action: 'trust', sessionId: documentRef.sessionId, documentPath: documentRef.path, confirmation })
        } catch {
          return { ok: false, reason: 'failed' }
        }
        if (result.value?.reason === 'changed' || result.value?.reason === 'no-workspace') {
          await load(documentRef, { bump: true, reconfirm: true })
          return { ok: false, reason: 'changed' }
        }
        if (!result.ok || result.value?.ok !== true) return { ok: false, reason: typeof result.value?.reason === 'string' ? result.value.reason : 'failed' }
        await reloadAll(confirmation)
        return { ok: true }
      },
      list: readList,
      async revoke(path) {
        const { ok, value } = await send(WORKSPACE_TRUST_API, { action: 'revoke', path })
        if (!ok || value?.ok !== true || !Array.isArray(value.workspaces)) throw new Error('revoke')
        await reloadAll()
        return value.workspaces
      },
      async readResource(document, resource, signal) {
        const response = await post(`${WORKSPACE_TRUST_API}.resource`, { document, resource }, signal)
        if (response.ok) {
          const mediaType = (response.headers.get('content-type') ?? '').split(';')[0].trim() || 'application/octet-stream'
          return { ok: true, bytes: new Uint8Array(await response.arrayBuffer()), mediaType }
        }
        let value
        try {
          value = await response.json()
        } catch {
          value = undefined
        }
        return { ok: false, reason: typeof value?.reason === 'string' ? value.reason : 'error', display: typeof value?.display === 'string' ? value.display : undefined }
      },
    }
  }

  /** 这一行挂着时的状态缓存和文字；撤下时清空。 */
  let workspaceTrustClient = null
  let workspaceTrustT = key => key
  const workspaceTrustListeners = new Set()
  const subscribeWorkspaceTrust = listener => {
    workspaceTrustListeners.add(listener)
    return () => { workspaceTrustListeners.delete(listener) }
  }
  const publishWorkspaceTrust = () => { for (const listener of [...workspaceTrustListeners]) listener() }

  /**
   * 给 better-sidebar 内联器的读取函数（一个文档、一个信任版本一份）。返回 undefined 表示不内联，引用保持原样。
   * @param {{ client: object, documentUrl: string, documentRef: object | null, record: object }} options 参数。
   * @returns {(url: string, signal?: AbortSignal) => Promise<{ bytes: Uint8Array, mediaType: string } | undefined>} 读取函数。
   */
  function createTrustReader({ client, documentUrl, documentRef, record }) {
    const gate = createConcurrencyGate(TRUST_MAX_INFLIGHT)
    return async (url, signal) => {
      const target = classifyPreviewResource(url, documentUrl)
      if (target.kind === 'cross-origin') return undefined
      const display = displayOfUrl(url)
      if (target.kind !== 'route' || documentRef === null) {
        record.note({ reason: target.kind === 'route' ? 'other-route' : target.kind, display })
        return undefined
      }
      // 名额在任何等待之前同步占掉：内联器一次并发发出全部请求，也不会超过上限。
      if (!record.reserve()) {
        record.note({ reason: 'limit', display })
        return undefined
      }
      const status = await client.ready(documentRef)
      if (signal?.aborted) return undefined
      if (status?.state !== 'ready') {
        record.note({ reason: 'error', display })
        return undefined
      }
      // 没有信任时不发请求，保持静态预览。
      if (!status.trusted) {
        record.note({ reason: 'untrusted', display })
        return undefined
      }
      if (status.documentInside !== true || record.snapshot().items.some(item => item.reason === 'document-outside')) {
        record.note({ reason: 'document-outside', display })
        return undefined
      }
      let result
      try {
        result = await gate.run(() => (signal?.aborted ? Promise.reject(new Error('aborted')) : client.readResource(target.document, target.resource, signal)))
      } catch {
        if (!signal?.aborted) record.note({ reason: 'error', display })
        return undefined
      }
      if (!result.ok) {
        // 信任或文档真实位置可能已改变；同时刷新共享状态，避免其他预览沿用旧的判定。
        if (result.reason === 'untrusted' || result.reason === 'document-outside') void client.load(documentRef)
        record.note({ reason: result.reason, display: result.display ?? display })
        return undefined
      }
      if (!record.charge(result.bytes.byteLength)) {
        record.note({ reason: 'limit', display })
        return undefined
      }
      return { bytes: result.bytes, mediaType: result.mediaType }
    }
  }

  /** 把含 {path} 的一句话拆开，路径单独用等宽字显示。 */
  function trustSentence(key, path) {
    const [before, after = ''] = String(workspaceTrustT(key, { path: '{path}' })).split('{path}')
    // 路径单行显示，太长时从左边截断，保留结尾的目录名；完整路径放在 title 里。
    return [before, h('span', { key: 'path', className: 'dwb-wt-path dwb-wt-clip', title: path }, h('bdi', null, path)), after]
  }

  /** 说明条：一直显示在预览上方，不靠悬停。 */
  function TrustNotice({ notice, status, documentRef, client }) {
    const t = workspaceTrustT
    const [open, setOpen] = useState(false)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const warn = notice.kind === 'blocked' || notice.kind === 'error'
    const icon = h(warn ? ui.IconWarningOutlineRegular : ui.IconInfoOutlineRegular, { size: 16 })
    const path = status?.display ?? status?.root ?? ''
    const trust = async () => {
      setBusy(true)
      setError('')
      const result = await client.trust(status)
      setBusy(false)
      if (!result.ok && result.reason !== 'changed') setError(t(result.reason === 'too-broad' ? 'trust.error.tooBroad' : 'trust.error.failed'))
    }
    let title, body, action = null, list = null
    if (notice.kind === 'untrusted') {
      title = t('trust.notice.static')
      body = [...trustSentence(status.reconfirm ? 'trust.notice.changed' : 'trust.notice.untrusted', path), error ? h('span', { key: 'error', className: 'dwb-wt-error', role: 'alert' }, ` ${error}`) : null]
      action = h(ui.Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: () => { void trust() } }, t('trust.action.trust'))
    } else if (notice.kind === 'document-outside') {
      title = t('trust.notice.static')
      body = trustSentence('trust.notice.outside', path)
    } else if (notice.kind === 'error') {
      title = t('trust.notice.static')
      body = t('trust.notice.error')
      action = h(ui.Button, { variant: 'outline', size: 'sm', onClick: () => { void client.load(documentRef, { bump: true }) } }, t('trust.action.retry'))
    } else {
      title = notice.blocked > 0 ? t('trust.notice.blocked', { count: notice.blocked }) : t('trust.notice.missing', { count: notice.missing })
      body = notice.reasons.map(([reason, count]) => `${t(`trust.reason.${reason}`)} ${count}`).join(' · ')
      action = h(ui.Button, { variant: 'ghost', size: 'sm', className: 'dwb-wt-toggle', 'aria-expanded': open, onClick: () => setOpen(!open) },
        t(open ? 'trust.action.hide' : 'trust.action.show'),
        h(open ? ui.IconChevronUpOutlineRegular : ui.IconChevronDownOutlineRegular, { size: 14 }))
      list = open
        ? h('ul', { className: 'dwb-wt-list' }, notice.items.map((item, index) => h('li', { key: index },
          h('span', { className: 'dwb-wt-item dwb-wt-clip', title: item.display ?? '' }, h('bdi', null, item.display ?? '')),
          h('span', { className: 'dwb-wt-reason' }, t(`trust.reason.${item.reason}`)))))
        : null
    }
    // 展开列表的按钮跟标题同一行；信任、重试这类主要操作放在说明文字下面，窄栏里也不挤占正文。
    const inline = notice.kind === 'blocked'
    return h('div', { className: `dwb-wt-notice${warn ? ' dwb-wt-warn' : ''}`, role: 'status', 'data-trust-notice': notice.kind },
      h('span', { className: 'dwb-wt-icon' }, icon),
      h('span', { className: 'dwb-wt-title' }, title),
      action && inline ? h('span', { className: 'dwb-wt-action' }, action) : null,
      h('span', { className: 'dwb-wt-body' }, body),
      action && !inline ? h('span', { className: 'dwb-wt-below' }, action) : null,
      list)
  }

  /** 会内联时的外框：说明条加原来的预览框。外框结构不随说明条变化，免得预览框重新挂载。 */
  function TrustedPreview({ Frame, frameProps, baseUrl, client }) {
    const documentUrl = useMemo(() => {
      try {
        return new URL(frameProps.src, baseUrl).href
      } catch {
        return ''
      }
    }, [frameProps.src, baseUrl])
    const documentRef = useMemo(() => previewDocumentOf(documentUrl), [documentUrl])
    const cached = React.useSyncExternalStore(client.subscribe, () => client.status(documentRef))
    const [checked, setChecked] = useState(null)
    const status = checked?.client === client && checked.documentRef === documentRef ? cached : undefined
    useEffect(() => {
      if (documentRef === null) return
      let live = true
      const release = client.retain(documentRef)
      void client.load(documentRef).then(() => {
        if (live) setChecked({ client, documentRef })
      })
      return () => { live = false; release() }
    }, [client, documentRef])
    const revision = status?.revision ?? 0
    const record = useMemo(() => createTrustRecord(), [documentUrl, revision])
    const recorded = React.useSyncExternalStore(record.subscribe, record.snapshot)
    const reader = useMemo(() => createTrustReader({ client, documentUrl, documentRef, record }), [client, documentUrl, documentRef, record])
    const notice = trustNoticeOf(status, recorded)
    // 信任了、文件也在工作区里才运行脚本（dshInteractive）；否则 better-sidebar 补丁按官方静态预览渲染。
    // 状态回来之前不挂预览框，免得先按静态内联一遍再重来；模式变了换 key，让预览框按新的沙箱重新挂载。
    const known = status !== undefined && status.state !== 'loading'
    const interactive = previewInteractive(status, recorded)
    return h('div', { className: [frameProps.className, 'dwb-wt-box'].filter(Boolean).join(' ') },
      notice ? h(TrustNotice, { notice, status, documentRef, client }) : null,
      known || documentRef === null
        ? h(Frame, { ...frameProps, key: `trust-${revision}-${interactive ? 'run' : 'static'}`, className: 'dwb-wt-frame', fetchInlineResource: reader, dshInteractive: interactive || undefined })
        : null)
  }

  /**
   * better-sidebar 的预览框交过来的组件。不内联时原样渲染，什么都不加；订阅这一行的挂载状态，
   * 停用时立即卸载交互预览并重新挂载原来的静态预览。
   * @param {object} props better-sidebar 给 HtmlPreviewFrame 的属性，加上原来的预览框 Frame。
   * @returns {object} React 元素。
   */
  function WorkspaceTrustFrame(props) {
    const { Frame, ...frameProps } = props
    const client = React.useSyncExternalStore(subscribeWorkspaceTrust, () => workspaceTrustClient)
    const baseUrl = frameProps.baseUrl ?? (typeof document === 'undefined' ? '' : document.baseURI)
    if (client === null || !previewInlines(frameProps, baseUrl)) return h(Frame, frameProps)
    return h(TrustedPreview, { Frame, frameProps, baseUrl, client })
  }

  /** 「设置 → 工作区信任」：已信任的工作区，能撤销。 */
  function WorkspaceTrustSettings({ app }) {
    const t = app.t
    const client = workspaceTrustClient
    const [rows, setRows] = useState(null)
    const [error, setError] = useState('')
    const [busy, setBusy] = useState(false)
    useEffect(() => {
      let live = true
      client?.list().then(value => { if (live) setRows(value) }, () => { if (live) setError(t('trust.settings.loadFailed')) })
      return () => { live = false }
    }, [client, t])
    const revoke = async (path) => {
      setBusy(true)
      try {
        setRows(await client.revoke(path))
        setError('')
      } catch {
        setError(t('trust.settings.loadFailed'))
      } finally {
        setBusy(false)
      }
    }
    return h('div', { className: 'dwb-wt-page' },
      h('header', { className: 'dwb-wt-page-head' }, h(ui.IconFolderOpenOutlineRegular, { size: 16 }), h('h2', null, t('trust.settings.title'))),
      h('div', { className: 'dwb-wt-page-body' },
        h('p', { className: 'dwb-wt-note' }, t('trust.settings.description')),
        error ? h('p', { className: 'dwb-wt-alert', role: 'alert' }, error) : null,
        rows === null ? null
          : rows.length === 0 ? h('p', { className: 'dwb-wt-empty' }, t('trust.settings.empty'))
            : h('ul', { className: 'dwb-wt-trusted' }, rows.map(row => h('li', { key: row.path },
              h('div', { className: 'dwb-wt-trusted-text' },
                h('span', { className: 'dwb-wt-path dwb-wt-clip', title: row.path }, h('bdi', null, row.display ?? row.path)),
                h('span', { className: 'dwb-wt-note' }, t('trust.settings.trustedAt', { time: workbenchClock(Date.parse(row.trustedAt), app.clock) }))),
              h(ui.Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: () => { void revoke(row.path) } }, t('trust.settings.revoke')))))))
  }

  const WORKSPACE_TRUST_STYLE = `
  .dwb-wt-box { display: flex; flex-direction: column; min-height: 0; min-width: 0; }
  .dwb-wt-frame { flex: 1; min-height: 0; width: 100%; border: none; background: var(--dsw-alias-bg-base); }
  .dwb-wt-notice { flex: none; display: grid; grid-template-columns: 16px minmax(0, 1fr) auto; column-gap: 8px; row-gap: 2px; align-items: start;
    padding: 8px 10px; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-secondary);
    background: var(--dsw-alias-interactive-bg-hover); }
  .dwb-wt-warn { background: var(--dsw-alias-state-warn-tertiary); }
  .dwb-wt-icon { display: inline-flex; align-items: center; height: 18px; line-height: 0; color: var(--dsw-alias-label-tertiary); }
  .dwb-wt-warn .dwb-wt-icon { color: var(--dsw-alias-state-warn-primary); }
  .dwb-wt-icon svg { display: block; }
  .dwb-wt-title { color: var(--dsw-alias-label-primary); font-weight: 500; min-width: 0; }
  .dwb-wt-action { grid-column: 3; grid-row: 1; align-self: center; display: inline-flex; }
  .dwb-wt-body { grid-column: 2 / span 2; min-width: 0; }
  .dwb-wt-below { grid-column: 2 / span 2; display: flex; gap: 8px; margin-top: 4px; }
  .dwb-wt-path { font-family: var(--dsw-alias-font-mono, ui-monospace, monospace); color: var(--dsw-alias-label-primary); }
  .dwb-wt-clip { display: inline-block; max-width: 100%; vertical-align: bottom; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; direction: rtl; text-align: left; }
  .dwb-wt-clip bdi { direction: ltr; unicode-bidi: isolate; }
  .dwb-wt-error { color: var(--dsw-alias-state-warn-primary); }
  .dwb-wt-toggle svg { display: block; }
  .dwb-wt-list { grid-column: 2 / span 2; list-style: none; margin: 4px 0 0; padding: 0; display: grid; gap: 2px; max-height: 160px; overflow: auto; }
  .dwb-wt-list li { display: flex; gap: 8px; min-width: 0; }
  .dwb-wt-item { flex: 1; min-width: 0; font-family: var(--dsw-alias-font-mono, ui-monospace, monospace); color: var(--dsw-alias-label-primary); }
  .dwb-wt-reason { flex: none; color: var(--dsw-alias-label-tertiary); }
  .dwb-wt-trusted { list-style: none; margin: 0; padding: 0; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-lg); }
  .dwb-wt-trusted li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 12px; align-items: center; padding: 10px 12px; }
  .dwb-wt-trusted li + li { border-top: 0.5px solid var(--dsw-alias-border-l2); }
  .dwb-wt-trusted-text { display: grid; gap: 2px; min-width: 0; }
  .dwb-wt-empty { margin: 0; color: var(--dsw-alias-label-secondary); }
  .dwb-wt-page { padding: 16px; height: 100%; overflow: auto; box-sizing: border-box; color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.5; }
  .dwb-wt-page-head { display: flex; align-items: center; gap: 8px; margin-bottom: 16px; }
  .dwb-wt-page-head h2 { margin: 0; font-size: 14px; font-weight: 500; }
  .dwb-wt-page-body { display: grid; gap: 16px; max-width: 640px; }
  .dwb-wt-note { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; }
  .dwb-wt-alert { margin: 0; color: var(--dsw-alias-state-warn-primary); font-size: 12px; }
  `

  /**
   * 这一行（dsh-workbench-workspace-trust）开着时：设全局组件、样式和设置页；撤下时全部收回。
   * @param {{ ctx: object, t: (key: string, params?: object) => string, clock: Function }} app 客户端上下文。
   * @param {{ request?: Function }} [options] 测试注入 fetch。
   * @returns {() => void} 撤销函数。
   */
  function applyWorkspaceTrust(app, options = {}) {
    const { ctx, t } = app
    const disposers = []
    const keep = dispose => disposers.push(dispose)
    const client = createTrustClient(options.request)
    keep(() => client.dispose())
    workspaceTrustClient = client
    workspaceTrustT = t
    keep(mountModuleStyle(WORKSPACE_TRUST_PAGE, WORKSPACE_TRUST_STYLE))
    globalThis[WORKSPACE_TRUST_GLOBAL] = WorkspaceTrustFrame
    publishWorkspaceTrust()
    keep(() => {
      if (workspaceTrustClient !== client) return
      if (globalThis[WORKSPACE_TRUST_GLOBAL] === WorkspaceTrustFrame) delete globalThis[WORKSPACE_TRUST_GLOBAL]
      workspaceTrustClient = null
      publishWorkspaceTrust()
    })
    keep(ctx.slots.inject('settings.section', () =>
      ctx.slots.register(
        { name: 'settings.section', id: WORKSPACE_TRUST_PAGE, order: 41, label: () => t('trust.settings.title'), locale: PACKAGE_NAME },
        props => h(WorkspaceTrustSettings, { ...props, app }),
      )))
    keep(ctx.slots.inject('settings.section.icon', () =>
      ctx.slots.register({ name: 'settings.section.icon', id: WORKSPACE_TRUST_PAGE }, props => h(ui.IconFolderOpenOutlineRegular, props))))
    return () => {
      for (const dispose of disposers.reverse()) dispose()
    }
  }

  defineFeature('workspace-trust', { zh: WORKSPACE_TRUST_ZH, en: WORKSPACE_TRUST_EN, mount: app => applyWorkspaceTrust(app) })

  // ---- src/client/workspace-move-copy.js ----
  /**
   * 更换工作区文件夹的界面文字。
   * 用语查过 dsh-terms：更换（「更换安装源」）、撤销、恢复、重新检查、稍后、取消、关闭、在文件夹显示、侧边栏、已归档、分叉会话、
   * 子智能体都是 DSH 的词；「不存在」是自定的用词（DSH 侧栏文件页写「这个目录不在了」，不照它）。
   * 退出并迁移、退出并撤销、退出并恢复、开始迁移、迁移的内容、不迁移的内容是 DSH 没有的新词。
   * 英文没有单复数机制，数量照工作台其他英文写成「Sessions: 3」。
   */
  const WORKSPACE_MOVE_ZH = {
    'move.change': '更换文件夹…',
    'move.mainMissing': '此文件夹不存在，可能已被移动或删除。',
    'move.record': '{time} 迁移自 {from}',
    'move.undo': '撤销',
    'move.planning': '正在检查迁移内容…',
    'move.kind.folder': '此文件夹尚未添加为工作区。工作区 {source} 将改用此文件夹。',
    'move.kind.folderRenamed': '此文件夹尚未添加为工作区。工作区 {source} 将改用此文件夹，名称随之改为 {result}。',
    'move.kind.workspace': '此文件夹已是工作区“{target}”（{count} 个会话）。{source} 的会话将并入 {target}，两组各自的会话顺序保留。{source} 将从侧边栏移除，其文件夹设置合并到 {target}。',
    'move.blocked': '暂时无法迁移',
    'move.blocker.open-turn': '会话“{title}”正在运行，结束后可迁移。',
    'move.blocker.open-turn.untitled': '{count} 个会话正在运行，结束后可迁移。',
    'move.blocker.open-job': '会话“{title}”中有后台任务正在运行，结束后可迁移。',
    'move.blocker.open-job.untitled': '{count} 个会话中有后台任务正在运行，结束后可迁移。',
    'move.blocker.memory-oversized': '迁移后项目记忆将超出大小限制，请先精简项目记忆。',
    'move.blocker.registry': '工作区登记表的内容异常或有未完成的操作，暂时无法迁移。',
    'move.blocker.accounted-elsewhere': '会话“{title}”位于当前主文件夹，但登记在另一个工作区中。',
    'move.blocker.target-session-exists': '新位置已有会话“{title}”的记录。',
    'move.blocker.log': '无法读取会话“{title}”的记录。',
    'move.blocker.sqlite-unsupported': '当前使用 SQLite 会话存储，暂不支持工作区迁移。',
    'move.blocker.other': '无法迁移：{code}',
    'move.moves': '迁移的内容',
    'move.sessions': '{count} 个会话',
    'move.sessionsDetail': '{count} 个会话（{detail}）',
    'move.archived': '已归档 {count} 个',
    'move.forks': '分叉会话 {count} 个',
    'move.subagents': '{count} 个子智能体会话',
    'move.carries': '插件数据：{list}',
    'move.listSep': '、',
    'move.listLast': '和',
    'move.carry.memory': '项目记忆',
    'move.carry.trust': '工作区信任设置',
    'move.carry.folders': '文件夹设置',
    'move.stays': '不迁移的内容',
    'move.untouched': '以下数据中可能包含原文件夹的路径，本次迁移不会修改这些数据：{list}。请在迁移后按需核对。',
    'move.untouched.mcp': 'MCP 项目规则',
    'move.untouched.rules': '审批规则',
    'move.untouched.pages': '网页发布',
    'move.untouched.other': '其他插件数据',
    'move.subfolderSessions': '{count} 个会话位于原文件夹的子文件夹中，不迁移',
    'move.otherFolderSessions': '{count} 个会话使用其他文件夹，不迁移',
    'move.ungroupedSessions': '“未分组”中有 {count} 个会话使用原文件夹，不迁移',
    'move.schedules': '{count} 个自动化任务在 {source} 中新建会话。{source} 移除后，这些任务需要重新选择工作区才能运行。',
    'move.checkpointsRetained': '{count} 个检查点不随工作区移动，只能在原文件夹中恢复和撤销。',
    'move.memoryConflict': '新位置已有项目记忆，原记忆不合并。',
    'move.memoryRetained': '共享或无法确认归属的项目记忆保留在原位置。',
    'move.memoryUnreadable': '原位置的项目记忆目录含有其他文件，或文件开头与记录不符，不迁移。',
    'move.oldPaths': '会话记录中的原路径不会更新；继续这些会话时，模型需按新路径查找文件。',
    'move.quitTip': '迁移需要退出 DSH：DSH 关闭后开始迁移，完成后自动重新打开。迁移前自动备份，默认 30 天内可以撤销；迁移后新建会话或修改工作区设置，可能无法撤销。',
    'move.quitTip.terminal': '点击“开始迁移”后，在终端中退出 DSH，随即开始迁移；完成后需要重新启动 DSH。迁移前自动备份，默认 30 天内可以撤销；迁移后新建会话或修改工作区设置，可能无法撤销。',
    'move.quitTip.manual': '点击“开始迁移”后，请手动退出 DSH；迁移完成后重新启动 DSH。迁移前自动备份，默认 30 天内可以撤销；迁移后新建会话或修改工作区设置，可能无法撤销。',
    'move.recheck': '重新检查',
    'move.start': '退出并迁移',
    'move.start.terminal': '开始迁移',
    'move.error.same-folder': '此文件夹就是当前的主文件夹。',
    'move.error.target-missing': '此文件夹不存在。',
    'move.error.target-invalid': '目标文件夹路径无效，请重新选择文件夹。',
    'move.error.target-trust': '无法使用此文件夹。原文件夹已设为信任，而此文件夹范围过大，不能继承信任。请选择其他文件夹，或先撤销原文件夹的信任。',
    'move.error.no-workspace': '这个工作区已不存在。',
    'move.error.source-unknown': '这个工作区已不存在。',
    'move.error.data-format': '无法确认 DSH 数据的格式或位置。请检查工作区数据后重试。',
    'move.error.stale-plan': '迁移内容已过期，请重新选择文件夹。',
    'move.error.registry-unsupported': '插件不支持此 DSH 版本的工作区数据格式，未做任何更改。请更新插件后重试。',
    'move.error.blocked': '暂时无法迁移，请重新检查。',
    'move.error.busy': '另一项迁移正在进行。',
    'move.error.failed': '操作未完成：{reason}',
    'move.verb.move': '迁移',
    'move.verb.undo': '撤销',
    'move.verb.recover': '恢复',
    'move.quitting': '正在退出 DSH…',
    'move.quitManual': 'DSH 尚未退出。请按 ⌘Q 退出，退出后开始“{verb}”。',
    'move.quitTerminal': '请在终端中退出 DSH，退出后开始“{verb}”。',
    'move.quitDesktop': '请手动退出 DSH，退出后开始“{verb}”。',
    'move.result.moved': '{source} 已迁移到 {target}，共 {count} 个会话（含子智能体会话）。',
    'move.result.undone': '已撤销迁移，{source} 已回到 {target}。',
    'move.result.recovered': '上次迁移未完成，现已撤销已做的改动，{source} 已回到 {target}。',
    'move.result.not-quit': '未开始“{verb}”：等待 DSH 退出超时。',
    'move.result.stale': '未迁移：退出前工作区发生了变更。请在工作区设置中重新选择文件夹。',
    'move.result.blocked': '未迁移：退出时检查未通过。请在工作区设置中重新检查。',
    'move.result.app-cannot-read': '未迁移：迁移前校验未通过，未做任何更改。',
    'move.result.check-failed-undone': '迁移失败：迁移后的会话内容校验未通过，已自动撤销，工作区保持原状。',
    'move.result.refused.undo': '未撤销：迁移后会话数据、工作区登记或插件数据有改动。',
    'move.result.refused.recover': '未恢复：中断后会话数据、工作区登记或插件数据有改动。迁移记录已保留，部分会话可能仍在新位置。',
    'move.result.error': '无法完成“{verb}”，详细信息见迁移记录。',
    'move.result.interrupted': '“{verb}”已中断，完成情况见迁移记录。',
    'move.result.no-request': '迁移请求不存在。请在工作区设置中查看当前位置。',
    'move.result.unreachable': '暂时无法读取迁移结果。请在 DSH 重新打开后查看。',
    'move.result.checkFailed': '{result} 会话内容校验未通过，请查看迁移记录。',
    'move.result.reopenFailed': '{result} 未能自动重新打开 DSH。请手动打开 DSH。',
    'move.readingResult': 'DSH 已重新打开，正在读取结果…',
    'move.reveal': '在文件夹显示',
    'move.recordGone': '未找到迁移记录，记录可能已清理。',
    'move.revealFailed': '无法显示迁移记录，请重试。',
    'move.undoTitle': '撤销此次迁移？',
    'move.undoBody': '将退出 DSH，把 {count} 个会话（含子智能体会话）移回原位置，并恢复迁移改过的工作区设置，然后重新打开。文件夹中的文件不受影响；原文件夹不存在时，撤销后工作区显示“此文件夹不存在”。',
    'move.undoBody.terminal': '点击“开始撤销”后，在终端中退出 DSH。退出后会把 {count} 个会话（含子智能体会话）移回原位置，并恢复迁移改过的工作区设置；完成后需要重新启动 DSH。文件夹中的文件不受影响。',
    'move.undoBody.manual': '点击“开始撤销”后，请手动退出 DSH。退出后会把 {count} 个会话（含子智能体会话）移回原位置，并恢复迁移改过的工作区设置。文件夹中的文件不受影响。完成后请重新启动 DSH。',
    'move.undoKeeps': '迁移后在这些会话中新增的内容会保留，并随会话移回原位置。',
    'move.undoConfirm': '退出并撤销',
    'move.undoConfirm.terminal': '开始撤销',
    'move.cancel': '取消',
    'move.close': '关闭',
    'move.checking': '正在检查…',
    'move.undoRefusedTitle': '无法撤销此次迁移',
    'move.undoRefused.session': '会话“{title}”的数据在迁移后有改动，无法撤销。',
    'move.undoRefused.sessions': '{count} 个会话的数据在迁移后有改动，无法撤销。',
    'move.undoRefused.others': '迁移后工作区登记或插件数据有变更，撤销会覆盖这些变更。',
    'move.conflict.path-changed': '未做更改：迁移后，工作区的文件夹已再次更改。',
    'move.conflict.new-sessions': '未做更改：迁移后，此工作区新增了 {count} 个会话。',
    'move.conflict.original-occupied': '未做更改：原文件夹已被重新使用，例如重新添加为工作区。请从工作区列表中移除对应的工作区后重试，不要移动文件夹中的文件。',
    'move.conflict.trust-changed': '未做更改：迁移涉及的工作区信任设置已更改。',
    'move.conflict.folders-changed': '未做更改：迁移涉及的工作区文件夹设置已更改。',
    'move.conflict.checkpoint-changed': '未做更改：检查点的路径或内容与迁移记录不符。',
    'move.conflict.memory-oversized': '未做更改：项目记忆将超出大小限制，请先精简项目记忆。',
    'move.conflict.memory-changed': '未做更改：项目记忆中的文件头与迁移记录不符。',
    'move.conflict.registry-changed': '未做更改：工作区登记有冲突，请检查工作区路径和会话归属。',
    'move.conflict.registry-upgraded': '合并工作区后升级过 DSH，工作区数据的格式已改变，无法撤销此次合并。会话和文件不受影响。',
    'move.undoRefused.gone': '此次迁移已无法撤销。',
    'move.recoverTitle': '上次迁移未完成',
    'move.recoverBody': '{source} 迁移到 {target} 时中断。部分会话可能已在新位置。恢复到迁移前的状态需要退出 DSH，完成后自动重新打开。恢复前请勿继续这些会话。',
    'move.recoverBody.terminal': '{source} 迁移到 {target} 时中断。点击“开始恢复”后，在终端中退出 DSH，待恢复完成后重新启动 DSH。恢复前请勿继续这些会话。',
    'move.recoverBody.manual': '{source} 迁移到 {target} 时中断。部分会话可能已在新位置。点击“开始恢复”后，请手动退出 DSH，待恢复完成后重新启动 DSH。恢复前请勿继续这些会话。',
    'move.recoverLater': '稍后',
    'move.recoverConfirm': '退出并恢复',
    'move.recoverConfirm.terminal': '开始恢复',
    'move.recoverInline': '上次迁移未完成。恢复到迁移前的状态需要退出 DSH。',
  }

  const WORKSPACE_MOVE_EN = {
    'move.change': 'Change folder…',
    'move.mainMissing': 'This folder does not exist. It may have been moved or deleted.',
    'move.record': 'Moved from {from} on {time}',
    'move.undo': 'Undo',
    'move.planning': 'Checking what will move…',
    'move.kind.folder': 'This folder is not a workspace yet. Workspace {source} will use this folder.',
    'move.kind.folderRenamed': 'This folder is not a workspace yet. Workspace {source} will use this folder and be renamed to {result}.',
    'move.kind.workspace': 'This folder is already the workspace “{target}” (sessions: {count}). The sessions of {source} will join {target}. Each workspace keeps its session order. {source} will be removed from the sidebar and its folder settings merged into {target}.',
    'move.blocked': 'Cannot move yet',
    'move.blocker.open-turn': 'Session “{title}” is running. Move after it finishes.',
    'move.blocker.open-turn.untitled': 'Running sessions: {count}. Wait for them to finish before moving.',
    'move.blocker.open-job': 'Session “{title}” has a background task running. Move after it finishes.',
    'move.blocker.open-job.untitled': 'Sessions with running background tasks: {count}. Wait for the tasks to finish before moving.',
    'move.blocker.memory-oversized': 'The moved memory file would exceed the size limit. Shorten the project memory first.',
    'move.blocker.registry': 'The workspace registry is invalid or has an unfinished operation, so the workspace cannot move yet.',
    'move.blocker.accounted-elsewhere': 'Session “{title}” is in the current main folder but registered to another workspace.',
    'move.blocker.target-session-exists': 'The new location already has a log for session “{title}”.',
    'move.blocker.log': 'Cannot read the log of session “{title}”.',
    'move.blocker.sqlite-unsupported': 'Workspace moves do not support the SQLite session store yet.',
    'move.blocker.other': 'Cannot move: {code}',
    'move.moves': 'What moves',
    'move.sessions': 'Sessions: {count}',
    'move.sessionsDetail': 'Sessions: {count} ({detail})',
    'move.archived': 'archived: {count}',
    'move.forks': 'forks: {count}',
    'move.subagents': 'Subagent sessions: {count}',
    'move.carries': 'Plugin data: {list}',
    'move.listSep': ', ',
    'move.listLast': ' and ',
    'move.carry.memory': 'project memory',
    'move.carry.trust': 'workspace trust settings',
    'move.carry.folders': 'folder settings',
    'move.stays': 'What stays',
    'move.untouched': 'These items may contain references to the original folder and will not be updated during the move: {list}. Review them after the move if needed.',
    'move.untouched.mcp': 'MCP project rules',
    'move.untouched.rules': 'approval rules',
    'move.untouched.pages': 'published pages',
    'move.untouched.other': 'other plugin data',
    'move.subfolderSessions': 'Sessions in subfolders of the old folder stay where they are: {count}',
    'move.otherFolderSessions': 'Sessions that use other folders stay where they are: {count}',
    'move.ungroupedSessions': 'Sessions under Ungrouped that use the old folder stay where they are: {count}',
    'move.schedules': 'Automation tasks that create sessions in {source}: {count}. After {source} is removed, choose another workspace for these tasks so that they can run.',
    'move.checkpointsRetained': 'Checkpoints stay with the original folder and can only be restored or undone there ({count}).',
    'move.memoryConflict': 'The new location already has project memory. The old project memory is not merged.',
    'move.memoryRetained': 'Shared memory and memory with unclear ownership stay at the old location.',
    'move.memoryUnreadable': 'The old project memory folder contains other files, or the file header does not match the record, so it does not move.',
    'move.oldPaths': 'Paths written in session logs are not updated. When you continue these sessions, the model has to find files at the new path.',
    'move.quitTip': 'Moving requires quitting DSH: the move starts after DSH closes, and DSH reopens when it finishes. A backup is made first, and by default you can undo the move for 30 days. Creating sessions or changing workspace settings after the move may prevent undoing it.',
    'move.quitTip.terminal': 'Click “Start move”, then quit DSH in the terminal. The move starts after DSH quits. When it finishes, start DSH again. A backup is made first, and by default you can undo the move for 30 days. Creating sessions or changing workspace settings after the move may prevent undoing it.',
    'move.quitTip.manual': 'Click “Start move”, then quit DSH manually. The move starts after DSH quits. When it finishes, start DSH again. A backup is made first, and by default you can undo the move for 30 days. Creating sessions or changing workspace settings after the move may prevent undoing it.',
    'move.recheck': 'Check again',
    'move.start': 'Quit and move',
    'move.start.terminal': 'Start move',
    'move.error.same-folder': 'This folder is already the main folder.',
    'move.error.target-missing': 'This folder does not exist.',
    'move.error.target-invalid': 'The destination folder path is invalid. Choose the folder again.',
    'move.error.target-trust': 'This folder cannot be used. The original folder is trusted, and this folder is too broad to inherit that trust. Choose another folder, or revoke trust for the original folder first.',
    'move.error.no-workspace': 'This workspace no longer exists.',
    'move.error.source-unknown': 'This workspace no longer exists.',
    'move.error.data-format': 'DSH could not verify the format or location of the workspace data. Check the data and try again.',
    'move.error.stale-plan': 'The move details are out of date. Choose the folder again.',
    'move.error.registry-unsupported': 'The plugin does not support the workspace data format of this DSH version. Nothing was changed. Update the plugin and try again.',
    'move.error.blocked': 'Cannot move yet. Check again.',
    'move.error.busy': 'Another move is in progress.',
    'move.error.failed': 'Could not finish: {reason}',
    'move.verb.move': 'move',
    'move.verb.undo': 'undo',
    'move.verb.recover': 'restore',
    'move.quitting': 'Quitting DSH…',
    'move.quitManual': 'DSH has not quit. Press ⌘Q to quit. Then start “{verb}”.',
    'move.quitTerminal': 'Quit DSH in the terminal. Then start “{verb}”.',
    'move.quitDesktop': 'Quit DSH manually to start “{verb}”.',
    'move.result.moved': '{source} moved to {target}. Sessions (including subagent sessions): {count}.',
    'move.result.undone': 'Move undone. {source} is back at {target}.',
    'move.result.recovered': 'The unfinished move was restored. {source} is back at {target}.',
    'move.result.not-quit': '“{verb}” did not start: timed out waiting for DSH to quit.',
    'move.result.stale': 'Did not move: the workspace changed before DSH quit. Choose the folder again in workspace settings.',
    'move.result.blocked': 'Did not move: the check at quit time failed. Check again in workspace settings.',
    'move.result.app-cannot-read': 'Did not move: the check before moving failed, and nothing was changed.',
    'move.result.check-failed-undone': 'Move failed: the session check after moving did not pass. The move was undone and the workspace is unchanged.',
    'move.result.refused.undo': 'Did not undo: session data, the workspace registry, or plugin data changed after the move.',
    'move.result.refused.recover': 'Did not restore: session data, the workspace registry, or plugin data changed after the interruption. The move record is kept. Some sessions may still be at the new location.',
    'move.result.error': 'Could not complete “{verb}”. See the move record for details.',
    'move.result.interrupted': '“{verb}” was interrupted. See the move record for completion status.',
    'move.result.no-request': 'The move request does not exist. Check the current folder in workspace settings.',
    'move.result.unreachable': 'The move result is unavailable. Check again after DSH reopens.',
    'move.result.checkFailed': '{result} The session check failed. See the move record for details.',
    'move.result.reopenFailed': '{result} DSH could not reopen automatically. Open DSH manually.',
    'move.readingResult': 'DSH has reopened. Checking the result…',
    'move.reveal': 'Show in folder',
    'move.recordGone': 'The move record may have been removed.',
    'move.revealFailed': 'Could not show the move record. Try again.',
    'move.undoTitle': 'Undo this move?',
    'move.undoBody': 'After DSH quits, it will move {count} sessions back to the original folder, including any subagent sessions, and restore the workspace settings changed by the move, then reopen. Files in the folders are not affected. If the old folder no longer exists, the workspace will show “This folder does not exist”.',
    'move.undoBody.terminal': 'Click “Start undo”, then quit DSH in the terminal. After DSH quits, it will move {count} sessions back to the original folder, including any subagent sessions, and restore the workspace settings changed by the move. When it finishes, start DSH again. Files in the folders are not affected.',
    'move.undoBody.manual': 'Click “Start undo”, then quit DSH manually. After DSH quits, it will move {count} sessions back to the original folder, including any subagent sessions, and restore the workspace settings changed by the move. When it finishes, start DSH again. Files in the folders are not affected.',
    'move.undoKeeps': 'Content written in these sessions since the move is kept and goes back with them.',
    'move.undoConfirm': 'Quit and undo',
    'move.undoConfirm.terminal': 'Start undo',
    'move.cancel': 'Cancel',
    'move.close': 'Close',
    'move.checking': 'Checking…',
    'move.undoRefusedTitle': 'Cannot undo this move',
    'move.undoRefused.session': 'Data for session “{title}” changed after the move, so the move cannot be undone.',
    'move.undoRefused.sessions': 'Sessions with changed data after the move: {count}. The move cannot be undone.',
    'move.undoRefused.others': 'The workspace registry or plugin data changed after the move. Undoing would overwrite those changes.',
    'move.conflict.path-changed': 'Nothing was changed. The workspace folder has changed again since the move.',
    'move.conflict.new-sessions': 'Nothing was changed. Sessions added to this workspace since the move: {count}.',
    'move.conflict.original-occupied': 'Nothing was changed. The original folder is in use again, for example because it was added back as a workspace. Remove that workspace from the workspace list and try again. Do not move the files in the folder.',
    'move.conflict.trust-changed': 'Nothing was changed. The trust setting for the moved workspace has changed.',
    'move.conflict.folders-changed': 'Nothing was changed. Folder settings affected by the move have changed.',
    'move.conflict.checkpoint-changed': 'Nothing was changed. The checkpoint path or data no longer matches the move record.',
    'move.conflict.memory-oversized': 'Nothing was changed. The project memory would exceed the size limit. Shorten it first.',
    'move.conflict.memory-changed': 'Nothing was changed. The project memory header no longer matches the move record.',
    'move.conflict.registry-changed': 'Nothing was changed. The workspace registrations conflict. Check the folder paths and session assignments.',
    'move.conflict.registry-upgraded': 'DSH was upgraded after the workspaces were merged and the workspace data format changed, so this merge cannot be undone. Sessions and files are not affected.',
    'move.undoRefused.gone': 'This move can no longer be undone.',
    'move.recoverTitle': 'The last move did not finish',
    'move.recoverBody': 'Moving {source} to {target} was interrupted. Some sessions may already be at the new location. Restoring requires quitting DSH, and DSH reopens when it finishes. Do not continue these sessions before restoring.',
    'move.recoverBody.terminal': 'Moving {source} to {target} was interrupted. Click “Start restore”, then quit DSH in the terminal. After the restore finishes, start DSH again. Do not continue these sessions before restoring.',
    'move.recoverBody.manual': 'Moving {source} to {target} was interrupted. Some sessions may already be at the new location. Click “Start restore”, then quit DSH manually. After the restore finishes, start DSH again. Do not continue these sessions before restoring.',
    'move.recoverLater': 'Later',
    'move.recoverConfirm': 'Quit and restore',
    'move.recoverConfirm.terminal': 'Start restore',
    'move.recoverInline': 'The last move did not finish. Restoring requires quitting DSH.',
  }

  // ---- src/client/workspace-move.js ----
  /**
   * 更换工作区文件夹（dsh-workbench/workspace-folders 行）的网页端。
   * 宿主端见 lib/workspace-move-route.js。
   * - 工作区设置对话框里（src/client/workspace-folders.js 调用）：选好新位置后的迁移面板（MovePanel）、做完的迁移那一行（「撤销」）、
   *   停在中途的迁移的提示（「退出并恢复」）。
   * - 对话框外（createMoveNotices，挂在 shell.overlay）：DSH 打开时提示上次的结果（ui.Toast；迁移成功带「撤销」，失败带「在文件夹显示」）、
   *   上次迁移未完成时的恢复对话框、撤销的确认。
   * 迁移、撤销、恢复都要退出 DSH：宿主起小进程，小进程请 DSH 退出（桌面 App 用 AppleScript），等 DSH 退干净再动手、核对、重新打开。
   * 点了以后 DSH 还开着时（退出确认里点了取消、macOS 不许用 AppleScript 控制 DSH），界面每秒查一次进度，10 秒后请用户自己按 ⌘Q；
   * 小进程等不到退出会放弃（宿主端 120 秒），这里显示结果。
   */

  const MOVE_API = 'api/dsh-workbench.workspace-move'
  const MOVE_TOKEN_HEADER = 'x-dsh-workbench-move'
  /** shell.overlay 里这一层的 id，也是样式的标记。 */
  const MOVE_OVERLAY = 'dsh-workbench-workspace-move'
  /** 等 DSH 退出时多久查一次进度。 */
  const MOVE_POLL_MS = 1000
  /** DSH 过了多久还没退出，就请用户自己退出。 */
  const MOVE_MANUAL_AFTER_MS = 10_000
  /** 连续多久没有收到宿主的进度后停止等待。 */
  const MOVE_UNREACHABLE_MS = 120_000
  /** 结果提示停留多久：带按钮、要读路径，比 DSH 归档提示的 6 秒多一点。 */
  const MOVE_TOAST_HOLD_MS = 8000

  let stopWebMoveRecovery

  /** 命令行宿主重开后，DSH 可能因会话组件错误卸载整棵界面。仅在该请求已有结果且原页面仍为空时刷新。 */
  function watchWebMoveRecovery(action, { requestId, hostId }, progress) {
    const doc = typeof window === 'undefined' ? undefined : window.document
    const root = doc?.getElementById('root')
    if (!root?.childElementCount || !requestId || !hostId) return
    stopWebMoveRecovery?.()
    const href = window.location.href
    const controller = new AbortController()
    let timer
    const leave = ['pagehide', 'popstate', 'hashchange']
    const blank = () => window.document === doc && window.location.href === href && doc.getElementById('root') === root
      && root.childElementCount === 0 && doc.body.innerText.trim() === ''
    const stop = () => {
      clearTimeout(deadline)
      clearTimeout(timer)
      controller.abort()
      window.removeEventListener('error', onError)
      for (const type of leave) window.removeEventListener(type, stop)
      stopWebMoveRecovery = undefined
    }
    const check = async () => {
      if (!blank()) return stop()
      let view
      try {
        view = await progress(requestId, controller.signal)
      } catch {
        // 原宿主已退出，新宿主的端口可能尚未打开。
      }
      if (controller.signal.aborted) return
      if (!blank() || (view && (view.requestId !== requestId || view.action !== action))) return stop()
      if (view && !view.running && view.outcome !== undefined) {
        stop()
        if (view.hostId && view.hostId !== hostId && ['finished', 'failed'].includes(view.phase)) window.location.reload()
        return
      }
      timer = setTimeout(() => { void check() }, MOVE_POLL_MS)
    }
    const onError = (event) => {
      if (event.message !== "Uncaught Error: scope 'session-maybe' rendered without an installed adapter") return
      window.removeEventListener('error', onError)
      timer = setTimeout(() => { void check() }, 0)
    }
    const deadline = setTimeout(stop, MOVE_UNREACHABLE_MS)
    stopWebMoveRecovery = stop
    for (const type of leave) window.addEventListener(type, stop)
    window.addEventListener('error', onError)
  }

  /**
   * 和宿主路由说话。POST 要带只由 GET 回答的令牌；宿主重启换了令牌时（403 forbidden）重新拿一次再发。
   * @param {(url: string, init?: object) => Promise<Response>} [request] fetch（测试注入）。
   * @returns {object} status、progress、plan、start、undoCheck、undo、recover、ack、reveal；回答是宿主端的 JSON。
   */
  function createMoveClient(request = (url, init) => fetch(url, init)) {
    let token
    const readJson = async (response) => {
      try {
        return await response.json()
      } catch {
        return undefined
      }
    }
    const status = async (signal) => {
      const response = await request(MOVE_API, { credentials: 'same-origin', signal })
      const value = await readJson(response)
      if (!response.ok || value?.ok !== true) throw new Error(value?.reason ?? `HTTP ${response.status}`)
      token = value.token
      return value
    }
    const progress = async (requestId, signal) => {
      const response = await request(`${MOVE_API}?requestId=${encodeURIComponent(requestId)}`, { credentials: 'same-origin', signal })
      const value = await readJson(response)
      if (response.status === 404 && value?.reason === 'no-request') return { running: false, outcome: 'no-request' }
      if (!response.ok || value?.ok !== true) throw new Error(value?.reason ?? `HTTP ${response.status}`)
      return { ...value.request, hostId: value.hostId }
    }
    const post = async (body) => {
      if (token === undefined) await status()
      const attempt = () => request(MOVE_API, {
        method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', [MOVE_TOKEN_HEADER]: token ?? '' }, body: JSON.stringify(body),
      })
      let response = await attempt()
      if (response.status === 403 && (await readJson(response.clone()))?.reason === 'forbidden') {
        await status()
        response = await attempt()
      }
      const value = await readJson(response)
      if (value?.ok !== true && typeof value?.reason !== 'string') throw new Error(`HTTP ${response.status}`)
      return value
    }
    const launch = async (body) => {
      const value = await post(body)
      if (value.ok && value.kind === 'command') watchWebMoveRecovery(body.action === 'start' ? 'move' : body.action, value, progress)
      return value
    }
    return {
      status,
      progress,
      plan: (workspaceId, path) => post({ action: 'plan', workspaceId, path }),
      start: planId => launch({ action: 'start', planId }),
      undoCheck: moveId => post({ action: 'undo-check', moveId }),
      undo: moveId => launch({ action: 'undo', moveId }),
      recover: moveId => launch({ action: 'recover', moveId }),
      ack: requestId => post({ action: 'ack', requestId }),
      reveal: requestId => post({ action: 'reveal', requestId }),
    }
  }

  /** 错误的文字。 */
  const moveReason = error => (error instanceof Error ? error.message : String(error))

  /** 几项连成一句：中文「甲、乙和丙」，英文「a, b and c」。 */
  function moveJoin(t, items) {
    if (items.length <= 1) return items[0] ?? ''
    return `${items.slice(0, -1).join(t('move.listSep'))}${t('move.listLast')}${items.at(-1)}`
  }

  /** 迁移记录那一行的时间，按系统的日期写法。 */
  const moveTime = at => new Intl.DateTimeFormat(undefined, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(at))

  /**
   * 会话的标题：从 DSH 侧边栏的会话列表里找。
   * @param {object} ctx 客户端上下文。
   * @returns {(id: string) => string | undefined} 找不到或没有标题时 undefined。
   */
  const moveTitles = ctx => (id) => {
    const title = ctx.sessions?.list?.getSnapshot?.()?.byId?.[id]?.title
    return typeof title === 'string' && title.trim() !== '' ? title : undefined
  }

  /**
   * 一条阻碍的文字。
   * @param {(key: string, params?: object) => string} t 文案。
   * @param {{ code: string, sessionId?: string }} blocker 预览里的阻碍。
   * @param {(id: string) => string | undefined} titleOf 会话标题。
   * @returns {string} 文字。
   */
  function moveBlockerText(t, blocker, titleOf) {
    const title = blocker.sessionId === undefined ? undefined : titleOf(blocker.sessionId)
    const named = title ?? blocker.sessionId
    switch (blocker.code) {
      case 'memory-oversized': return t('move.blocker.memory-oversized')
      case 'open-turn':
      case 'open-job':
        return title === undefined ? t(`move.blocker.${blocker.code}.untitled`, { count: 1 }) : t(`move.blocker.${blocker.code}`, { title })
      case 'registry-format':
      case 'registry-pending':
      case 'registry-invalid':
        return t('move.blocker.registry')
      case 'accounted-elsewhere':
      case 'target-session-exists':
        return t(`move.blocker.${blocker.code}`, { title: named })
      case 'session-dir':
      case 'header-mismatch':
      case 'log-format':
        return t('move.blocker.log', { title: named })
      case 'sqlite-unsupported':
        return t('move.blocker.sqlite-unsupported')
      default:
        // 宿主端以后新加的阻碍码：照原样写出，不当成能迁移
        return t('move.blocker.other', { code: blocker.code })
    }
  }

  /**
   * 预览的第一句：改用新文件夹，或者并入已有工作区。
   * @param {(key: string, params?: object) => string} t 文案。
   * @param {object} preview 宿主端 planView 的结果。
   * @returns {string} 文字。
   */
  function moveKindText(t, preview) {
    if (preview.target.kind === 'workspace') return t('move.kind.workspace', { target: preview.target.title, count: preview.target.sessions, source: preview.source.title })
    if (preview.result.title === preview.source.title) return t('move.kind.folder', { source: preview.source.title })
    return t('move.kind.folderRenamed', { source: preview.source.title, result: preview.result.title })
  }

  /**
   * 「迁移的内容」「不迁移的内容」两张列表和额外的提醒。
   * @param {(key: string, params?: object) => string} t 文案。
   * @param {object} preview 宿主端 planView 的结果。
   * @returns {{ moves: string[], stays: string[], tips: string[] }} 每项一行。
   */
  function moveSummaryLines(t, preview) {
    const { counts } = preview
    const detail = [
      ...counts.archived > 0 ? [t('move.archived', { count: counts.archived })] : [],
      ...counts.forks > 0 ? [t('move.forks', { count: counts.forks })] : [],
    ]
    const moves = [
      detail.length === 0 ? t('move.sessions', { count: counts.sessions }) : t('move.sessionsDetail', { count: counts.sessions, detail: detail.join(t('move.listSep')) }),
      ...counts.subagents > 0 ? [t('move.subagents', { count: counts.subagents })] : [],
      ...preview.carries.length > 0 ? [t('move.carries', { list: moveJoin(t, preview.carries.map(key => t(`move.carry.${key}`))) })] : [],
    ]
    const subfolder = preview.warnings.find(item => item.code === 'subfolder-sessions')
    const elsewhere = preview.warnings.find(item => item.code === 'other-folder-sessions')
    const ungrouped = preview.warnings.find(item => item.code === 'ungrouped-sessions')
    const schedules = preview.warnings.find(item => item.code === 'schedules-affected')
    const retained = preview.warnings.find(item => item.code === 'checkpoints-retained')
    const stays = [
      ...retained ? [t('move.checkpointsRetained', { count: retained.count })] : [],
      ...preview.untouched.length > 0 ? [t('move.untouched', { list: moveJoin(t, preview.untouched.map(key => t(`move.untouched.${key}`))) })] : [],
      ...subfolder === undefined ? [] : [t('move.subfolderSessions', { count: subfolder.count })],
      ...elsewhere === undefined ? [] : [t('move.otherFolderSessions', { count: elsewhere.count })],
      ...ungrouped === undefined ? [] : [t('move.ungroupedSessions', { count: ungrouped.count })],
    ]
    const tips = [
      ...schedules === undefined ? [] : [t('move.schedules', { count: schedules.count, source: preview.source.title })],
      ...preview.warnings.some(item => item.code === 'memory-conflict') ? [t('move.memoryConflict')] : [],
      ...preview.warnings.some(item => item.code === 'memory-retained') ? [t('move.memoryRetained')] : [],
      ...preview.warnings.some(item => item.code === 'memory-unreadable') ? [t('move.memoryUnreadable')] : [],
    ]
    return { moves, stays, tips }
  }

  /**
   * 一次请求的结果：文字、成功还是警告、能不能撤销、要不要「在文件夹显示」。
   * @param {(key: string, params?: object) => string} t 文案。
   * @param {object} view 宿主端的请求（GET 列出的 results 或 ?requestId= 的 request）。
   * @returns {{ text: string, tone: 'success' | 'warning', undo?: string, reveal?: boolean }} 提示。
   */
  function moveResultNotice(t, view) {
    const notice = moveOutcomeNotice(t, view)
    if (view.checked === false && ['undone', 'recovered'].includes(view.outcome)) {
      notice.text = t('move.result.checkFailed', { result: notice.text })
      notice.tone = 'warning'
      notice.reveal = true
    }
    if (view.relaunched?.startsWith('failed')) {
      notice.text = t('move.result.reopenFailed', { result: notice.text })
      notice.tone = 'warning'
      notice.reveal = true
    }
    return notice
  }

  /** 迁移本身的结果；退出后的校验和重开另行报告。 */
  function moveOutcomeNotice(t, view) {
    const action = view.action ?? 'move'
    const verb = t(`move.verb.${action}`)
    const source = view.source?.title ?? ''
    switch (view.outcome) {
      case 'moved':
        return { text: t('move.result.moved', { source, target: view.target?.display ?? '', count: view.sessions ?? 0 }), tone: 'success', ...view.moveId === undefined ? {} : { undo: view.moveId } }
      case 'undone':
      case 'recovered':
        return { text: t(`move.result.${view.outcome}`, { source, target: view.source?.display ?? '' }), tone: 'success' }
      case 'not-quit':
        return { text: t('move.result.not-quit', { verb }), tone: 'warning' }
      case 'no-request':
      case 'unreachable':
      case 'stale':
      case 'blocked':
        return { text: t(`move.result.${view.outcome}`), tone: 'warning' }
      case 'app-cannot-read':
      case 'check-failed-undone':
        return { text: t(`move.result.${view.outcome}`), tone: 'warning', reveal: true }
      case 'refused':
        if (view.conflict) return { text: t(`move.conflict.${view.conflict.code}`, view.conflict), tone: 'warning' }
        return { text: t(`move.result.refused.${action === 'recover' ? 'recover' : 'undo'}`), tone: 'warning' }
      case 'interrupted':
        return { text: t('move.result.interrupted', { verb }), tone: 'warning', reveal: true }
      default:
        // error，以及宿主端以后新加的结果：按失败提示，详细原因在迁移记录里
        return { text: t('move.result.error', { verb }), tone: 'warning', reveal: true }
    }
  }

  /**
   * 点了「退出并迁移」等以后：等 DSH 退出。DSH 还开着时每秒查一次进度，10 秒后（或请退出没成功时）请用户自己退出；
   * 小进程有了结果就交给 onResult，并说明 DSH 是否重开过（宿主编号变了）。DSH 正在退出、重开时查询会失败，照常再查。
   * @param {{ t: Function, client: object, requestId: string, hostId?: string, kind: string, action: 'move' | 'undo' | 'recover', onResult: (view: object, restarted: boolean) => void }} props
   *   hostId 是发起时宿主的编号（start、undo、recover 的回答里带）。
   * @returns {object} React 元素。
   */
  function MoveWait({ t, client, requestId, hostId, kind, action, onResult }) {
    const [manual, setManual] = useState(false)
    const [reopened, setReopened] = useState(false)
    const done = useRef(onResult)
    done.current = onResult
    useEffect(() => {
      const controller = new AbortController()
      const { signal } = controller
      let timer
      let deadline
      const manualTimer = setTimeout(() => setManual(true), MOVE_MANUAL_AFTER_MS)
      const stop = () => {
        clearTimeout(timer)
        clearTimeout(deadline)
        clearTimeout(manualTimer)
        controller.abort()
      }
      const resetDeadline = () => {
        clearTimeout(deadline)
        deadline = setTimeout(() => {
          stop()
          done.current({ outcome: 'unreachable' }, false)
        }, MOVE_UNREACHABLE_MS)
      }
      const tick = async () => {
        let view
        try {
          view = await client.progress(requestId, signal)
        } catch {
          // 宿主重开时端口会暂时关闭。
        }
        if (signal.aborted) return
        if (view !== undefined) {
          const restarted = hostId !== undefined && view.hostId !== undefined && view.hostId !== hostId
          if (!view.running && view.outcome !== undefined) {
            stop()
            done.current(view, restarted)
            return
          }
          if (restarted) setReopened(true)
          if (view.quitError) setManual(true)
          resetDeadline()
        }
        timer = setTimeout(() => { void tick() }, MOVE_POLL_MS)
      }
      resetDeadline()
      void tick()
      return stop
    }, [client, requestId, hostId])
    const verb = t(`move.verb.${action}`)
    let message = 'move.quitting'
    if (reopened) message = 'move.readingResult'
    else if (kind === 'manual') message = 'move.quitDesktop'
    else if (kind === 'terminal' || (manual && kind === 'command')) message = 'move.quitTerminal'
    else if (manual) message = 'move.quitManual'
    const text = t(message, { verb })
    return h('p', { className: 'dwb-mv-wait', role: 'status' }, text)
  }

  /** 面板、对话框和结果提示共用，保留原失败信息并允许重试。 */
  function useMoveReveal(t, client) {
    const [error, setError] = useState()
    const show = async id => {
      try {
        const result = await client.reveal(id)
        setError(result?.ok ? undefined : { id, text: t(result?.reason === 'no-request' ? 'move.recordGone' : 'move.revealFailed') })
      } catch {
        setError({ id, text: t('move.revealFailed') })
      }
    }
    const text = id => error && error.id === id ? error.text : undefined
    return { show, text, alert: id => text(id) ? h('p', { role: 'alert', className: 'dwb-mv-alert' }, text(id)) : null }
  }

  /**
   * 工作区设置里选好新位置以后的面板：正在检查、出错、预览（含阻碍）、等 DSH 退出、DSH 没退出时的结果。
   * @param {{ t: Function, client: object, titleOf: Function, move: object, busy: boolean, reveal: boolean,
   *   onRechoose: () => void, onRecheck: () => void, onStart: () => void, onResult: (view: object) => void, onClose: () => void }} props
   *   move 是对话框里的迁移状态：{ planning, display } | { error, display } | { preview, planId, kind, display } | 再加 waiting（请求号）| { result }。
   * @returns {object} React 元素。
   */
  function MovePanel({ t, client, titleOf, move, busy, reveal, onRechoose, onRecheck, onStart, onResult, onClose }) {
    const record = useMoveReveal(t, client)
    const heading = useRef(null)
    React.useLayoutEffect(() => {
      heading.current?.focus()
    }, [move.planning, move.preview, move.error, move.result])
    const focusTarget = { ref: heading, tabIndex: -1 }
    const line = move.display === undefined ? null : h('div', { className: 'dwb-wf-line' }, h('span', null, t('folders.picked')), h('span', { className: 'dwb-wf-dir' }, move.display))
    if (move.planning) return h('div', { className: 'dwb-wf-panel', role: 'status' }, line, h('p', { ...focusTarget, className: 'dwb-wf-kind' }, t('move.planning')))
    if (move.result !== undefined) {
      const notice = moveResultNotice(t, move.result)
      return h('div', { className: 'dwb-wf-panel' },
        h('p', { ...focusTarget, className: notice.tone === 'success' ? 'dwb-wf-kind' : 'dwb-wf-alert', role: 'status' }, notice.text),
        record.alert(move.result.requestId),
        h('div', { className: 'dwb-wf-btns' },
          notice.reveal && reveal ? h(ui.Button, { variant: 'outline', size: 'sm', onClick: () => { void record.show(move.result.requestId) } }, t('move.reveal')) : null,
          h(ui.Button, { variant: 'primary', size: 'sm', onClick: onClose }, t('move.close'))))
    }
    if (move.error !== undefined) {
      const known = move.error !== 'failed' && Object.hasOwn(WORKSPACE_MOVE_ZH, `move.error.${move.error}`)
      return h('div', { className: 'dwb-wf-panel' }, line,
        h('p', { ...focusTarget, className: 'dwb-wf-alert', role: 'alert' }, known ? t(`move.error.${move.error}`) : t('move.error.failed', { reason: move.error })),
        h('div', { className: 'dwb-wf-btns' }, h(ui.Button, { variant: 'primary', size: 'sm', disabled: busy, onClick: onRechoose }, t('folders.rechoose'))))
    }
    const { preview } = move
    const manual = move.kind === 'manual' || move.kind === 'terminal'
    const blockers = []
    const unnamed = new Map()
    for (const item of preview.blockers) {
      if ((item.code === 'open-turn' || item.code === 'open-job') && titleOf(item.sessionId) === undefined) {
        unnamed.set(item.code, (unnamed.get(item.code) ?? 0) + 1)
        continue
      }
      const text = moveBlockerText(t, item, titleOf)
      if (item.sessionId !== undefined || !blockers.includes(text)) blockers.push(text)
    }
    for (const [code, count] of unnamed) blockers.push(t(`move.blocker.${code}.untitled`, { count }))
    const list = items => h('ul', { className: 'dwb-mv-list' }, items.map((text, index) => h('li', { key: index }, text)))
    const buttons = move.waiting !== undefined
      ? h(MoveWait, { t, client, requestId: move.waiting, hostId: move.hostId, kind: move.kind, action: 'move', onResult })
      : h('div', { className: 'dwb-wf-btns' },
        h(ui.Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: onRechoose }, t('folders.rechoose')),
        blockers.length > 0 ? h(ui.Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: onRecheck }, t('move.recheck')) : null,
        h(ui.Button, { variant: 'primary', size: 'sm', disabled: busy || blockers.length > 0, onClick: onStart }, t(manual ? 'move.start.terminal' : 'move.start')))
    if (blockers.length > 0) {
      return h('div', { className: 'dwb-wf-panel' }, line,
        h('p', { ...focusTarget, className: 'dwb-wf-kind' }, moveKindText(t, preview)),
        h('div', { className: 'dwb-mv-block', role: 'alert' }, h('h4', { className: 'dwb-mv-head' }, t('move.blocked')), list(blockers)),
        buttons)
    }
    const lines = moveSummaryLines(t, preview)
    return h('div', { className: 'dwb-wf-panel' }, line,
      h('p', { ...focusTarget, className: 'dwb-wf-kind' }, moveKindText(t, preview)),
      h('div', null, h('h4', { className: 'dwb-mv-head' }, t('move.moves')), list(lines.moves)),
      lines.stays.length > 0 ? h('div', null, h('h4', { className: 'dwb-mv-head' }, t('move.stays')), list(lines.stays)) : null,
      ...lines.tips.map(text => h('p', { key: text, className: 'dwb-mv-tip' }, text)),
      h('p', { className: 'dwb-mv-tip' }, t('move.oldPaths')),
      h('p', { className: 'dwb-mv-tip' }, t(move.kind === 'manual' ? 'move.quitTip.manual' : manual ? 'move.quitTip.terminal' : 'move.quitTip')),
      buttons)
  }

  /**
   * 撤销一次做完的迁移：先只读检查（不用等 DSH 退出才知道撤不了），能撤销时确认，确认后等 DSH 退出。
   * @param {{ t: Function, client: object, titleOf: Function, target: { moveId: string, sessions: number }, kind: string, reveal: boolean, close: () => void }} props
   * @returns {object} React 元素。
   */
  function MoveUndoDialog({ t, client, titleOf, target, kind, reveal, close }) {
    const record = useMoveReveal(t, client)
    const [state, setState] = useState({ phase: 'checking' })
    const live = useRef(true)
    useEffect(() => {
      live.current = true
      void client.undoCheck(target.moveId).then((value) => {
        if (!live.current) return
        if (value.ok !== true) setState({ phase: 'error', reason: value.reason })
        else setState(value.undoable ? { phase: 'confirm', keeps: (value.appended ?? []).length > 0 } : { phase: 'refused', check: value })
      }, (reason) => {
        if (live.current) setState({ phase: 'error', reason: moveReason(reason) })
      })
      return () => { live.current = false }
    }, [client, target.moveId])
    const confirm = async () => {
      setState({ phase: 'starting', keeps: state.keeps })
      try {
        const value = await client.undo(target.moveId)
        if (!live.current) return
        if (value.ok === true) setState({ phase: 'waiting', requestId: value.requestId, hostId: value.hostId, kind: value.kind })
        else if (value.reason === 'changed-since-move') setState({ phase: 'refused', check: await client.undoCheck(target.moveId) })
        else setState({ phase: 'error', reason: value.reason })
      } catch (reason) {
        if (live.current) setState({ phase: 'error', reason: moveReason(reason) })
      }
    }
    const finished = (view, restarted) => {
      if (!restarted && view.requestId !== undefined) void client.ack(view.requestId).catch(() => {}) // 已在这里显示过；记不下时下次打开再提示一遍
      if (live.current) setState({ phase: 'result', view })
    }
    const mode = state.kind ?? kind
    const undoBody = mode === 'manual' ? 'move.undoBody.manual' : mode === 'terminal' ? 'move.undoBody.terminal' : 'move.undoBody'
    const refusal = (check) => {
      if (check.reason !== 'changed-since-move') return t('move.undoRefused.gone')
      if (check.conflict) return t(`move.conflict.${check.conflict.code}`, check.conflict)
      const title = check.sessions.length === 1 ? titleOf(check.sessions[0]) : undefined
      if (title !== undefined) return t('move.undoRefused.session', { title })
      if (check.sessions.length > 0) return t('move.undoRefused.sessions', { count: check.sessions.length })
      return t('move.undoRefused.others')
    }
    let body
    let buttons
    const closeButton = h(ui.Button, { key: 'close', variant: 'primary', onClick: close }, t('move.close'))
    switch (state.phase) {
      case 'checking':
        body = h('p', { role: 'status' }, t('move.checking'))
        buttons = [h(ui.Button, { key: 'cancel', variant: 'outline', onClick: close }, t('move.cancel'))]
        break
      case 'confirm':
      case 'starting':
        body = h(Fragment, null,
          h('p', null, t(undoBody, { count: target.sessions })),
          state.keeps ? h('p', null, t('move.undoKeeps')) : null)
        buttons = [
          h(ui.Button, { key: 'cancel', variant: 'outline', disabled: state.phase === 'starting', onClick: close }, t('move.cancel')),
          h(ui.Button, { key: 'go', variant: 'primary', disabled: state.phase === 'starting', onClick: () => { void confirm() } }, t(mode === 'manual' || mode === 'terminal' ? 'move.undoConfirm.terminal' : 'move.undoConfirm')),
        ]
        break
      case 'waiting':
        body = h(Fragment, null, h('p', null, t(undoBody, { count: target.sessions })),
          h(MoveWait, { t, client, requestId: state.requestId, hostId: state.hostId, kind: state.kind ?? kind, action: 'undo', onResult: finished }))
        buttons = [h(ui.Button, { key: 'close', variant: 'outline', onClick: close }, t('move.close'))]
        break
      case 'refused':
        body = h('p', { role: 'status' }, refusal(state.check))
        buttons = [closeButton]
        break
      case 'result': {
        const notice = moveResultNotice(t, state.view)
        body = h(Fragment, null, h('p', { role: 'status' }, notice.text), record.alert(state.view.requestId))
        buttons = [
          notice.reveal && reveal ? h(ui.Button, { key: 'reveal', variant: 'outline', onClick: () => { void record.show(state.view.requestId) } }, t('move.reveal')) : null,
          closeButton,
        ]
        break
      }
      default:
        body = h('p', { className: 'dwb-mv-alert', role: 'alert' }, t('move.error.failed', { reason: state.reason }))
        buttons = [closeButton]
    }
    return h(ui.Modal, {
      open: true, onClose: close, closeLabel: t('move.close'), className: 'dwb-mv-modal',
      title: t(state.phase === 'refused' ? 'move.undoRefusedTitle' : 'move.undoTitle'),
      footer: h('div', { className: 'dwb-mv-foot' }, buttons),
    }, h('div', { className: 'dwb-mv-body' }, body))
  }

  /**
   * 上次迁移停在中途：说明情况，确认后由小进程在 DSH 退出后恢复。
   * @param {{ t: Function, client: object, target: { moveId: string, source: object, target: object }, kind: string, reveal: boolean, close: () => void, requestIds?: string[] }} props
   * @returns {object} React 元素。
   */
  function MoveRecoverDialog({ t, client, target, kind, reveal, close, requestIds }) {
    const record = useMoveReveal(t, client)
    const [state, setState] = useState({ phase: 'confirm' })
    const live = useRef(true)
    useEffect(() => {
      live.current = true
      return () => { live.current = false }
    }, [])
    useEffect(() => {
      for (const id of requestIds ?? []) void client.ack(id).catch(() => {})
    }, [client, requestIds])
    const mode = state.kind ?? kind
    const confirm = async () => {
      setState({ phase: 'starting' })
      try {
        const value = await client.recover(target.moveId)
        if (!live.current) return
        setState(value.ok === true ? { phase: 'waiting', requestId: value.requestId, hostId: value.hostId, kind: value.kind } : { phase: 'error', reason: value.reason })
      } catch (reason) {
        if (live.current) setState({ phase: 'error', reason: moveReason(reason) })
      }
    }
    const finished = (view, restarted) => {
      if (!restarted && view.requestId !== undefined) void client.ack(view.requestId).catch(() => {}) // 已在这里显示过；记不下时下次打开再提示一遍
      if (live.current) setState({ phase: 'result', view })
    }
    const recoverBody = mode === 'manual' ? 'move.recoverBody.manual' : mode === 'terminal' ? 'move.recoverBody.terminal' : 'move.recoverBody'
    const text = t(recoverBody, { source: target.source.title, target: target.target.display })
    let body = h('p', null, text)
    let buttons = [
      h(ui.Button, { key: 'later', variant: 'outline', disabled: state.phase === 'starting', onClick: close }, t('move.recoverLater')),
      h(ui.Button, { key: 'go', variant: 'primary', disabled: state.phase === 'starting', onClick: () => { void confirm() } }, t(mode === 'manual' || mode === 'terminal' ? 'move.recoverConfirm.terminal' : 'move.recoverConfirm')),
    ]
    if (state.phase === 'waiting') {
      body = h(Fragment, null, body, h(MoveWait, { t, client, requestId: state.requestId, hostId: state.hostId, kind: state.kind ?? kind, action: 'recover', onResult: finished }))
      buttons = [h(ui.Button, { key: 'close', variant: 'outline', onClick: close }, t('move.close'))]
    } else if (state.phase === 'result') {
      const notice = moveResultNotice(t, state.view)
      body = h(Fragment, null, h('p', { role: 'status' }, notice.text), record.alert(state.view.requestId))
      buttons = [
        notice.reveal && reveal ? h(ui.Button, { key: 'reveal', variant: 'outline', onClick: () => { void record.show(state.view.requestId) } }, t('move.reveal')) : null,
        h(ui.Button, { key: 'close', variant: 'primary', onClick: close }, t('move.close')),
      ]
    } else if (state.phase === 'error') {
      body = h('p', { className: 'dwb-mv-alert', role: 'alert' }, t('move.error.failed', { reason: state.reason }))
      buttons = [h(ui.Button, { key: 'close', variant: 'primary', onClick: close }, t('move.close'))]
    }
    return h(ui.Modal, {
      open: true, onClose: close, closeLabel: t('move.close'), className: 'dwb-mv-modal', title: t('move.recoverTitle'),
      footer: h('div', { className: 'dwb-mv-foot' }, buttons),
    }, h('div', { className: 'dwb-mv-body' }, body))
  }

  /**
   * 一条结果提示：照 DSH 归档会话后的提示用 ui.Toast。显示时就标记为已提示，下次打开不再列出。
   * @param {{ t: Function, client: object, view: object, reveal: boolean, onUndo: (target: object) => void, onDone: () => void }} props
   * @returns {object} React 元素。
   */
  function MoveToast({ t, client, view, reveal, onUndo, onDone }) {
    const record = useMoveReveal(t, client)
    useEffect(() => {
      void client.ack(view.requestId).catch(() => {}) // 记不下时下次打开再提示一遍，不影响这次
    }, [client, view.requestId])
    const notice = moveResultNotice(t, view)
    const actions = [
      ...notice.undo === undefined ? [] : [{ label: t('move.undo'), onClick: () => { onDone(); onUndo({ moveId: notice.undo, sessions: view.sessions ?? 0 }) } }],
      ...notice.reveal && reveal ? [{ label: t('move.reveal'), onClick: () => { void record.show(view.requestId) } }] : [],
    ]
    return h(ui.Toast, {
      text: [notice.text, record.text(view.requestId)].filter(Boolean).join(' '), onDone, holdMs: MOVE_TOAST_HOLD_MS,
      ...notice.tone === 'success' ? { tone: 'success' } : { icon: h(ui.IconWarningOutlineRegular, {}) },
      ...actions.length > 0 ? { actions } : {},
    })
  }

  /** 迁移面板、确认框和记录那一行的样式。颜色取 DSH 的深浅色变量，和工作区设置对话框（dwb-wf-）同一套。 */
  const WORKSPACE_MOVE_STYLE = `
  .dwb-mv-head { margin: 0; font-size: 12px; font-weight: 500; color: var(--dsw-alias-label-primary); }
  .dwb-mv-list { margin: 2px 0 0; padding-left: 18px; font-size: 12px; line-height: 1.7; color: var(--dsw-alias-label-secondary); }
  .dwb-mv-block .dwb-mv-list { color: var(--dsw-alias-state-error-primary); }
  .dwb-mv-tip { margin: 0; font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-tertiary); }
  .dwb-mv-wait { margin: 0; font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-secondary); }
  .dwb-mv-side { display: inline-flex; align-items: center; gap: 10px; white-space: nowrap; }
  .dwb-mv-side button { white-space: nowrap; }
  .dwb-wf-row.dwb-mv-attached { border-bottom: none; }
  .dwb-mv-record { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; padding: 0 12px 10px 38px; margin-top: -4px; border-bottom: 0.5px solid var(--dsw-alias-border-l2);
    font-size: 12px; color: var(--dsw-alias-label-tertiary); overflow-wrap: anywhere; }
  .dwb-mv-modal { width: min(400px, calc(100vw - 32px)); max-width: calc(100vw - 32px); }
  .dwb-mv-body { display: grid; gap: 10px; font-size: 13px; line-height: 1.6; color: var(--dsw-alias-label-secondary); }
  .dwb-mv-body p { margin: 0; overflow-wrap: anywhere; }
  .dwb-mv-alert { color: var(--dsw-alias-state-error-primary); }
  .dwb-mv-foot { display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; }
  `

  /**
   * 对话框外的提示：DSH 打开时查上次的结果和停在中途的迁移，小进程尚在运行时继续查询；撤销、恢复的对话框也从这里开（结果提示里的「撤销」、
   * 工作区设置里的「撤销」「退出并恢复」）。
   * @param {{ ctx: object, t: (key: string, params?: object) => string }} app 客户端上下文。
   * @param {object} client createMoveClient 的结果。
   * @returns {{ start: () => Promise<void>, open: (dialog: object) => void, Overlay: Function, dispose: () => void }}
   *   start 查询并排好提示；open 开撤销（{ type: 'undo', target }）或恢复（{ type: 'recover', target }）对话框。
   */
  function createMoveNotices(app, client) {
    const { ctx, t } = app
    const titleOf = moveTitles(ctx)
    let state = { toasts: [], seq: 0, dialog: null, kind: 'desktop', reveal: false }
    const listeners = new Set()
    const set = (patch) => {
      state = { ...state, ...patch }
      for (const listener of [...listeners]) listener()
    }
    const source = {
      subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      getSnapshot: () => state,
    }
    const open = (dialog) => { set({ dialog }) }
    const recoveries = new Map()
    const nextRecovery = () => {
      const dialog = recoveries.values().next().value
      if (dialog) {
        recoveries.delete(dialog.target.moveId)
        offeredRecovery.add(dialog.target.moveId)
      }
      set({ dialog: dialog ?? null })
    }
    const close = () => {
      if (controller.signal.aborted) { recoveries.clear(); set({ dialog: null }) }
      else nextRecovery()
    }
    const controller = new AbortController()
    const seen = new Set()
    const offeredRecovery = new Set()
    let timer
    let lastReply = Date.now()
    const start = async () => {
      let status
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(MOVE_UNREACHABLE_MS)])
        status = await client.status(signal)
      } catch {
        if (!controller.signal.aborted && Date.now() - lastReply < MOVE_UNREACHABLE_MS) {
          timer = setTimeout(() => { void start() }, MOVE_POLL_MS)
        }
        return
      }
      if (controller.signal.aborted) return
      lastReply = Date.now()
      const fresh = status.results.filter(view => !seen.has(view.requestId))
      for (const view of fresh) seen.add(view.requestId)
      const matching = new Set()
      for (const id of recoveries.keys()) {
        if (!status.interrupted.some(item => item.moveId === id)) recoveries.delete(id)
      }
      for (const target of status.interrupted) {
        if (offeredRecovery.has(target.moveId)) continue
        const requestIds = recoveries.get(target.moveId)?.requestIds ?? []
        for (const view of fresh) {
          if (view.outcome === 'interrupted' && view.moveId === target.moveId) {
            matching.add(view.requestId)
            requestIds.push(view.requestId)
          }
        }
        recoveries.set(target.moveId, { type: 'recover', target, requestIds })
      }
      if (state.dialog === null && recoveries.size) nextRecovery()
      set({ kind: status.kind, reveal: status.reveal })
      for (const view of fresh) {
        if (!matching.has(view.requestId)) set({ toasts: [...state.toasts, { ...view, seq: state.seq + 1 }], seq: state.seq + 1 })
      }
      if (status.runningRequests?.length > 0) timer = setTimeout(() => { void start() }, MOVE_POLL_MS)
    }
    const unmountStyle = mountModuleStyle(MOVE_OVERLAY, WORKSPACE_MOVE_STYLE)
    function Overlay() {
      const current = React.useSyncExternalStore(source.subscribe, source.getSnapshot)
      const toast = current.toasts[0]
      const dialog = current.dialog
      return h(React.Fragment, null,
        dialog !== null || toast === undefined ? null : h(MoveToast, {
          key: toast.seq, t, client, view: toast, reveal: current.reveal,
          onUndo: target => open({ type: 'undo', target }),
          onDone: () => { set({ toasts: state.toasts.filter(item => item.seq !== toast.seq) }) },
        }),
        dialog?.type === 'undo' ? h(MoveUndoDialog, { key: `undo-${dialog.target.moveId}`, t, client, titleOf, target: dialog.target, kind: current.kind, reveal: current.reveal, close }) : null,
        dialog?.type === 'recover' ? h(MoveRecoverDialog, { key: `recover-${dialog.target.moveId}`, t, client, target: dialog.target, requestIds: dialog.requestIds, kind: current.kind, reveal: current.reveal, close }) : null)
    }
    return {
      start,
      open,
      Overlay,
      dispose() {
        controller.abort()
        clearTimeout(timer)
        close()
        unmountStyle()
      },
    }
  }

  // ---- src/client/workspace-folders-copy.js ----
  /**
   * 工作区文件夹和权限的界面文字。用语查过 dsh-terms：重命名、工作区名称、重新选择、取消、移除、关闭、只读、
   * 仅可查看 / 工作区内修改（权限的名字）都是 DSH 的词；「已存在名为……的工作区」「将把……从工作区列表中移除……」照 DSH 原句。
   * 工作区设置、主文件夹、子文件夹、外部文件夹、添加文件夹是 DSH 没有的新词，登记在 ui-guard.json 的 allow.terms。
   * 两种拒绝：根目录、用户主目录、数据目录也是 DSH 没有的词，同样登记；$DSH_HOME 照 DSH 设置页的写法。
   */
  const WORKSPACE_FOLDERS_ZH = {
    'folders.menu': '工作区设置…',
    'folders.subtitle': '管理此工作区的文件夹，以及工作区的会话可写入哪些文件夹。',
    'folders.close': '关闭',
    'folders.rename': '重命名',
    'folders.renameField': '工作区名称',
    'folders.renameConflict': '已存在名为“{name}”的工作区。',
    'folders.renameFailed': '无法重命名：{reason}',
    'folders.heading': '文件夹',
    'folders.loading': '正在读取文件夹…',
    'folders.loadFailed': '无法读取此工作区的文件夹。',
    'folders.retry': '重试',
    'folders.main': '主文件夹',
    'folders.followsSession': '跟随会话权限',
    'folders.official': '工作区的其他目录，在“编辑工作区”中添加或移除',
    'folders.subfolder': '子文件夹，单独的工作区。该工作区的会话里，主文件夹：',
    'folders.notFound': '未找到此文件夹',
    'folders.writeAccess': '“{name}”的会话能否写入主文件夹',
    'folders.readOnly': '只读',
    'folders.writable': '可写',
    'folders.writableFrom': '主文件夹由上层授权可写（{paths}）',
    'folders.writableOwn': '主文件夹可写：“{name}”的工作区包含 {paths}',
    'folders.noteJoin': '；',
    'folders.grantHere': '是否单独允许“{name}”的会话写入主文件夹',
    'folders.inherit': '沿用上层',
    'folders.noGrant': '不另外授权',
    'folders.grant': '单独授权',
    'folders.external': '外部文件夹，权限与主文件夹相同',
    'folders.externalTag': '外部文件夹',
    'folders.externalMissing': '未找到此文件夹，工作区的会话暂时无法写入',
    'folders.externalRefused.too-broad': '此文件夹范围过大，工作区的会话无法写入',
    'folders.externalRefused.dsh-data': '此文件夹与 DSH 的数据目录重叠，工作区的会话无法写入',
    'folders.remove': '移除 {name}',
    'folders.add': '添加文件夹',
    'folders.picking': '正在选择文件夹…',
    'folders.picked': '已选择',
    'folders.kind.subfolder': '位于主文件夹内，将添加为子文件夹：单独成为一个工作区，侧边栏按工作区树分组时显示在“{name}”下面。该工作区的会话默认不能写入主文件夹，添加后可改为可写。',
    'folders.kind.external': '位于主文件夹外，将添加为外部文件夹：此工作区的会话在“工作区内修改”权限下也能写入该文件夹，权限与主文件夹相同。',
    'folders.rechoose': '重新选择',
    'folders.confirmAdd': '添加',
    'folders.error.ancestor': '不能添加包含主文件夹的上层文件夹。',
    'folders.error.duplicate': '此文件夹已在列表中。',
    'folders.error.missing': '未找到此文件夹。',
    'folders.error.not-directory': '选中的不是文件夹。',
    'folders.error.invalid': '无法识别此路径。',
    'folders.error.too-broad': '不能添加根目录、用户主目录或包含用户主目录的文件夹。',
    'folders.error.dsh-data': '不能添加 DSH 的数据目录（$DSH_HOME）、数据目录内的文件夹或包含数据目录的文件夹。',
    'folders.error.failed': '操作未完成：{reason}',
    'folders.error.pick': '无法打开选择文件夹的窗口：{reason}',
    'folders.removeSubfolder': '将把“{name}”从工作区列表中移除。文件夹与会话记录会保留，其会话将显示在“未分组”下。',
    'folders.cancel': '取消',
    'folders.confirmRemove': '移除',
  }

  const WORKSPACE_FOLDERS_EN = {
    'folders.menu': 'Workspace settings…',
    'folders.subtitle': 'Manage the folders of this workspace and which of them the workspace’s sessions can write to.',
    'folders.close': 'Close',
    'folders.rename': 'Rename',
    'folders.renameField': 'Workspace name',
    'folders.renameConflict': 'A workspace named “{name}” already exists.',
    'folders.renameFailed': 'Could not rename: {reason}',
    'folders.heading': 'Folders',
    'folders.loading': 'Loading folders…',
    'folders.loadFailed': 'Could not read the folders of this workspace.',
    'folders.retry': 'Retry',
    'folders.main': 'Main folder',
    'folders.followsSession': 'Follows session permission',
    'folders.official': 'Another directory of this workspace; add or remove it in Edit workspace',
    'folders.subfolder': 'Subfolder, a separate workspace. In sessions of that workspace, the main folder is:',
    'folders.notFound': 'Folder not found',
    'folders.writeAccess': 'Whether sessions of “{name}” can write the main folder',
    'folders.readOnly': 'Read-only',
    'folders.writable': 'Writable',
    'folders.writableFrom': 'The main folder is writable via {paths}',
    'folders.writableOwn': 'The main folder is writable because the workspace “{name}” includes {paths}',
    'folders.noteJoin': '; ',
    'folders.grantHere': 'Grant sessions in “{name}” separate write access to the main folder',
    'folders.inherit': 'Inherit',
    'folders.noGrant': 'No extra grant',
    'folders.grant': 'Grant here',
    'folders.external': 'External folder, same access as the main folder',
    'folders.externalTag': 'External folder',
    'folders.externalMissing': 'Folder not found; the workspace’s sessions cannot write to it for now',
    'folders.externalRefused.too-broad': 'This folder is too broad; the workspace’s sessions cannot write to it',
    'folders.externalRefused.dsh-data': 'This folder overlaps the DSH data folder; the workspace’s sessions cannot write to it',
    'folders.remove': 'Remove {name}',
    'folders.add': 'Add folder',
    'folders.picking': 'Choosing a folder…',
    'folders.picked': 'Selected',
    'folders.kind.subfolder': 'Inside the main folder, so it will be added as a subfolder: a separate workspace, nested under “{name}” when the sidebar groups by workspace tree. Sessions of that workspace cannot write the main folder by default; this can be changed after the folder is added.',
    'folders.kind.external': 'Outside the main folder, so it will be added as an external folder: sessions of this workspace can also write to that folder under the Workspace Write permission, with the same access as the main folder.',
    'folders.rechoose': 'Choose again',
    'folders.confirmAdd': 'Add',
    'folders.error.ancestor': 'A folder that contains the main folder cannot be added.',
    'folders.error.duplicate': 'This folder is already in the list.',
    'folders.error.missing': 'Folder not found.',
    'folders.error.not-directory': 'The selection is not a folder.',
    'folders.error.invalid': 'This path cannot be recognized.',
    'folders.error.too-broad': 'A root folder, your home folder, or a folder that contains your home folder cannot be added.',
    'folders.error.dsh-data': 'The DSH data folder ($DSH_HOME), a folder inside the data folder, or a folder that contains the data folder cannot be added.',
    'folders.error.failed': 'Not completed: {reason}',
    'folders.error.pick': 'Could not open the folder chooser: {reason}',
    'folders.removeSubfolder': 'This removes “{name}” from the workspace list. The folder and session logs will be kept. Its sessions will appear under Ungrouped.',
    'folders.cancel': 'Cancel',
    'folders.confirmRemove': 'Remove',
  }

  // ---- src/client/workspace-folders.js ----
  /**
   * 工作区文件夹和权限（dsh-workbench/workspace-folders）的网页端：侧边栏工作区那一行的右键菜单加「工作区设置…」，
   * 打开一个对话框（版式照 Antigravity 的项目设置）：名字（就地改名，用官方 workspaces.rename）和说明，文件夹列表，最后一行「添加文件夹」。
   * - 子文件夹：主文件夹里面另登记的工作区。添加用官方 workspaces.create，移除用官方 workspaces.delete（先确认，说明照官方删除工作区），
   *   「只读 / 可写」存到宿主端。
   * - 外部文件夹：存到宿主端，由宿主端给这个工作区的会话登记可写目录。
   * - DSH 0.4 的「编辑工作区」里主目录以外的目录：只列出，添加和移除仍在「编辑工作区」里进行。
   * 选文件夹：桌面端用它的选择文件夹窗口（preload 的 __DSH_DIRECTORY_PICKER__），浏览器里请宿主打开（官方 uiWorkspace.pickDirectory），
   * 和官方「添加工作区」的原生做法一样。选好以后由宿主端解析真实路径并分类（lib/workspace-folders.js）。
   */

  /** 这一行要的 DSH 服务。 */
  const WORKSPACE_FOLDERS_INJECT = ['contextMenus', 'workspaces', 'uiWorkspace', 'sessions']

  const FOLDERS_API = 'api/dsh-workbench.workspace-folders'
  const FOLDERS_TOKEN_HEADER = 'x-dsh-workbench-folders'
  const FOLDERS_MENU_ICON = 'dsh-workbench.workspace-folders'
  const FOLDERS_OVERLAY = 'dsh-workbench-workspace-folders'
  /** 宿主端的分类拒绝原因里有文案的那几种；其余的按「操作未完成」显示原因码。 */
  const FOLDERS_PICK_ERRORS = ['ancestor', 'duplicate', 'missing', 'not-directory', 'invalid', 'too-broad', 'dsh-data']

  /**
   * 打开选择文件夹的窗口。
   * @param {{ uiWorkspace: { pickDirectory: () => Promise<string | null> } }} ctx 客户端上下文。
   * @param {{ pick: () => Promise<string | null> } | undefined} [bridge] 桌面端的选择文件夹接口，缺省读全局的。
   * @returns {Promise<string | null>} 选中的路径；取消时 null。
   */
  function pickDirectory(ctx, bridge = globalThis.__DSH_DIRECTORY_PICKER__) {
    if (bridge !== undefined && bridge !== null && typeof bridge.pick === 'function') return bridge.pick()
    return ctx.uiWorkspace.pickDirectory()
  }

  /**
   * 工作区右键菜单里的「工作区设置…」。
   * @param {{ t: (key: string) => string, open: (target: { workspaceId: string, displayTitle: string }) => void }} deps 文案、打开对话框。
   * @returns {(target: { workspaceId: string, displayTitle: string }) => object[]} contextMenus 的 resolve。
   */
  function foldersMenu({ t, open }) {
    return ({ workspaceId, displayTitle }) => [{
      id: 'workspace-settings', label: t('folders.menu'), icon: { key: FOLDERS_MENU_ICON },
      run: () => open({ workspaceId, displayTitle }),
    }]
  }

  /**
   * 和宿主路由说话。POST 要带只由 GET 回答的令牌；宿主重启换了令牌时（403 forbidden）重新拿一次再发。
   * @param {(url: string, init?: object) => Promise<Response>} [request] fetch（测试注入）。
   * @returns {object} load、classify、addExternal、removeExternal、setWritable；回答是宿主端的 JSON。
   */
  function createFoldersClient(request = (url, init) => fetch(url, init)) {
    let token
    const readJson = async (response) => {
      try {
        return await response.json()
      } catch {
        return undefined
      }
    }
    const load = async (workspaceId) => {
      const response = await request(`${FOLDERS_API}?workspaceId=${encodeURIComponent(workspaceId)}`, { credentials: 'same-origin' })
      const value = await readJson(response)
      if (!response.ok || value?.ok !== true) throw new Error(value?.reason ?? `HTTP ${response.status}`)
      if (typeof value.token === 'string') token = value.token
      return value
    }
    const post = async (body) => {
      if (token === undefined) await load(body.workspaceId)
      const attempt = () => request(FOLDERS_API, {
        method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', [FOLDERS_TOKEN_HEADER]: token ?? '' }, body: JSON.stringify(body),
      })
      let response = await attempt()
      if (response.status === 403 && (await readJson(response.clone()))?.reason === 'forbidden') {
        await load(body.workspaceId)
        response = await attempt()
      }
      const value = await readJson(response)
      if (value?.ok !== true && typeof value?.reason !== 'string') throw new Error(`HTTP ${response.status}`)
      return value
    }
    return {
      load,
      classify: (workspaceId, path) => post({ action: 'classify', workspaceId, path }),
      addExternal: (workspaceId, path) => post({ action: 'add-external', workspaceId, path }),
      removeExternal: (workspaceId, path) => post({ action: 'remove-external', workspaceId, path }),
      setWritable: (workspaceId, subfolderId, writable) => post({ action: 'set-writable', workspaceId, subfolderId, writable }),
    }
  }

  /** 错误的文字。 */
  const foldersReason = error => (error instanceof Error ? error.message : String(error))
  /** 路径最后一段（移除按钮的无障碍标签用）。 */
  const foldersLeaf = path => path.replace(/[/\\]+$/, '').split(/[/\\]/).at(-1) || path

  /**
   * 工作区设置对话框。
   * @param {{ app: { ctx: object, t: Function }, target: { workspaceId: string, displayTitle: string }, client: object, moves?: { client: object, notices: object, titleOf: Function }, close: () => void }} props
   *   moves 是更换文件夹要的：迁移的路由、对话框外的撤销和恢复、会话标题；没有时主文件夹那一行不显示「更换文件夹…」。
   * @returns {object} React 元素。
   */
  function WorkspaceFoldersDialog({ app, target, client, moves, close }) {
    const { ctx, t } = app
    const workspaceId = target.workspaceId
    const [data, setData] = useState(null)
    const [loadError, setLoadError] = useState(false)
    const [name, setName] = useState(target.displayTitle)
    const [editing, setEditing] = useState(false)
    const [draft, setDraft] = useState('')
    const [renameError, setRenameError] = useState('')
    const [pick, setPick] = useState(null)
    const [confirming, setConfirming] = useState(null)
    const [busyState, setBusy] = useState(false)
    const [error, setError] = useState('')
    const [moveStatus, setMoveStatus] = useState(null)
    const [move, setMove] = useState(null)
    const returnToChange = useRef(false)
    const focusAfterMove = useCallback((button) => {
      if (button !== null && returnToChange.current) {
        returnToChange.current = false
        button.focus()
      }
    }, [])
    // 检查迁移内容、等 DSH 退出时，对话框里的其他操作都先停用
    const busy = busyState || (move !== null && (move.planning === true || move.waiting !== undefined))
    const live = useRef(true)
    useEffect(() => {
      live.current = true
      return () => { live.current = false }
    }, [])
    const reload = useCallback(async () => {
      try {
        const value = await client.load(workspaceId)
        if (!live.current) return
        setData(value)
        setLoadError(false)
      } catch {
        if (live.current) setLoadError(true)
      }
    }, [client, workspaceId])
    useEffect(() => { void reload() }, [reload])
    /** 迁移的记录和停在中途的迁移；读不到时只是不显示它们，文件夹照常管理。 */
    const reloadMoves = useCallback(async () => {
      if (moves === undefined) return
      try {
        const value = await moves.client.status()
        if (live.current) setMoveStatus(value)
      } catch {
        // 迁移的路由没回答（这一行刚关、宿主重启中）：不显示迁移记录和恢复提示
      }
    }, [moves])
    useEffect(() => { void reloadMoves() }, [reloadMoves])

    const failed = reason => t('folders.error.failed', { reason })
    /** 跑一个操作：期间禁用按钮，出错写在列表下面。 */
    const perform = async (action) => {
      setBusy(true)
      setError('')
      try {
        await action()
      } catch (reason) {
        if (live.current) setError(failed(foldersReason(reason)))
      } finally {
        if (live.current) setBusy(false)
      }
    }
    /** 宿主端改完设置的回答：成功时换成新的列表。 */
    const adopt = (value) => {
      if (!live.current) return
      if (value.ok === true) {
        setData(value)
        if (move?.preview?.target.kind === 'workspace') refreshMove()
      } else setError(failed(value.reason))
    }

    const startRename = () => {
      setDraft(name)
      setRenameError('')
      setEditing(true)
    }
    const cancelRename = () => {
      setEditing(false)
      setRenameError('')
    }
    const saveRename = () => {
      const title = draft.trim()
      if (title === '' || title === name) {
        cancelRename()
        return
      }
      // 0.3 的工作区不能重名，和官方重命名一样先在本地检查（按工作区 id 排除自己）；0.4 起可以重名。
      if (ctx.workspaces.environments === undefined && ctx.workspaces.list.getSnapshot().items.some(item => item.workspaceId !== workspaceId && item.title === title)) {
        setRenameError(t('folders.renameConflict', { name: title }))
        return
      }
      void perform(async () => {
        try {
          await ctx.workspaces.rename(workspaceId, title)
        } catch (reason) {
          const text = foldersReason(reason)
          if (live.current) setRenameError(text.includes('workspace/name-conflict') ? t('folders.renameConflict', { name: title }) : t('folders.renameFailed', { reason: text }))
          return
        }
        if (!live.current) return
        setName(title)
        setEditing(false)
        refreshMove()
      })
    }
    // 官方对话框在 document 上听 Esc，看到 defaultPrevented 就不关：改名时 Esc 只取消改名。
    const keepOpenOnEscape = (event) => {
      if (event.key === 'Escape') event.preventDefault()
    }

    const choose = async () => {
      setError('')
      setPick({ picking: true })
      setBusy(true)
      let picked
      try {
        picked = await pickDirectory(ctx)
      } catch (reason) {
        if (live.current) {
          setPick(null)
          setBusy(false)
          setError(t('folders.error.pick', { reason: foldersReason(reason) }))
        }
        return
      }
      if (!live.current) return
      if (typeof picked !== 'string' || picked === '') {
        setPick(null)
        setBusy(false)
        return
      }
      try {
        const result = await client.classify(workspaceId, picked)
        if (live.current) { setMove(null); setPick(result) }
      } catch (reason) {
        if (live.current) {
          setPick(null)
          setError(failed(foldersReason(reason)))
        }
      } finally {
        if (live.current) setBusy(false)
      }
    }
    const confirmAdd = () => perform(async () => {
      if (pick.kind === 'subfolder') {
        await ctx.workspaces.create({ path: pick.path })
        await reload()
      } else {
        adopt(await client.addExternal(workspaceId, pick.path))
      }
      if (live.current) setPick(null)
    })
    /** 更换文件夹：选新位置并检查迁移内容；取消选择时什么都不变。 */
    const changeFolder = async () => {
      setError('')
      setBusy(true)
      let picked
      try {
        picked = await pickDirectory(ctx)
      } catch (reason) {
        if (live.current) {
          setBusy(false)
          setError(t('folders.error.pick', { reason: foldersReason(reason) }))
        }
        return
      }
      if (!live.current) return
      setBusy(false)
      if (typeof picked === 'string' && picked !== '') await planMove(picked)
    }
    /** 请宿主预览：迁移的内容、阻碍；宿主拒绝时显示原因。 */
    const planMove = async (path) => {
      setPick(null)
      setMove({ planning: true, path })
      try {
        const value = await moves.client.plan(workspaceId, path)
        if (!live.current) return
        setMove(value.ok === true
          ? { path, display: value.preview.target.display, preview: value.preview, planId: value.planId, kind: value.kind }
          : { path, error: value.reason, ...value.display === undefined ? {} : { display: value.display } })
      } catch (reason) {
        if (live.current) setMove({ path, error: foldersReason(reason) })
      }
    }
    // 改过登记表或即将合并的设置后，原计划在退出时一定会过期。
    const refreshMove = () => {
      if (live.current && move?.planId && !move.waiting) void planMove(move.path)
    }
    /** 「退出并迁移」：宿主起小进程，小进程请 DSH 退出；DSH 没退出时面板里显示进度和结果。 */
    const startMove = async () => {
      const current = move
      setBusy(true)
      try {
        const value = await moves.client.start(current.planId)
        if (!live.current) return
        setMove(value.ok === true ? { ...current, waiting: value.requestId, hostId: value.hostId, kind: value.kind } : { ...current, error: value.reason })
      } catch (reason) {
        if (live.current) setMove({ ...current, error: foldersReason(reason) })
      } finally {
        if (live.current) setBusy(false)
      }
    }
    /**
     * 小进程有了结果：在面板里显示。DSH 没重开过（放弃了、退出前出错）时标记为已提示；重开过的页面多半会重新加载，
     * 留给下次打开时的提示条。
     */
    const moveFinished = (view, restarted) => {
      if (!restarted && view.requestId !== undefined) void moves.client.ack(view.requestId).catch(() => {}) // 记不下时下次打开再提示一遍
      if (live.current) setMove({ result: view })
    }
    /** 撤销、恢复在对话框外进行（要退出 DSH）：先关掉工作区设置。 */
    const openOutside = (dialog) => {
      close()
      moves.notices.open(dialog)
    }
    const removeExternal = row => perform(async () => { adopt(await client.removeExternal(workspaceId, row.path)) })
    const removeSubfolder = row => perform(async () => {
      await ctx.workspaces.delete(row.id)
      refreshMove()
      if (live.current) setConfirming(null)
      await reload()
    })
    const setWritable = (row, value) => perform(async () => { adopt(await client.setWritable(workspaceId, row.id, value === 'writable')) })

    const iconButton = (label, onClick, Icon, extra = '') => h('button', {
      type: 'button', className: `dwb-wf-iconbtn${extra}`, 'aria-label': label, disabled: busy, onClick,
    }, h(Icon, { size: 14 }))
    /** 列表里的一行：图标、路径和说明、右边的标签或切换、移除按钮。 */
    const folderRow = ({ key, child = false, attached = false, display, note, warn = false, side, remove }) => h('div', { key, className: `dwb-wf-row${child ? ' dwb-wf-child' : ''}${attached ? ' dwb-mv-attached' : ''}` },
      h('span', { className: 'dwb-wf-glyph', 'aria-hidden': 'true' }, h(ui.IconFolderOpenOutlineRegular, { size: 16 })),
      h('span', { className: 'dwb-wf-text' },
        h('span', { className: 'dwb-wf-dir' }, display),
        h('span', { className: warn ? 'dwb-wf-note dwb-wf-warn' : 'dwb-wf-note' }, note)),
      side,
      remove === undefined ? h('span', { className: 'dwb-wf-spacer' }) : iconButton(t('folders.remove', { name: remove.name }), remove.onClick, ui.IconCloseOutlineRegular))
    const tag = text => h('span', { className: 'dwb-wf-tag' }, text)

    const rows = []
    if (data !== null) {
      const missing = data.workspace.missing
      const record = move === null ? moveStatus?.records?.find(item => item.workspaceId === workspaceId) : undefined
      const changeButton = moves === undefined || move !== null ? null
        : h(ui.Button, { ref: focusAfterMove, variant: missing ? 'primary' : 'outline', size: 'sm', disabled: busy, onClick: () => { void changeFolder() } }, t('move.change'))
      rows.push(folderRow({
        key: 'main', attached: record !== undefined, display: data.workspace.display, note: missing ? t('move.mainMissing') : t('folders.main'), warn: missing,
        side: h('span', { className: 'dwb-mv-side' }, tag(missing ? t('folders.main') : t('folders.followsSession')), changeButton),
      }))
      if (record !== undefined) {
        rows.push(h('div', { key: 'move-record', className: 'dwb-mv-record' },
          h('span', null, t('move.record', { time: moveTime(record.at), from: record.from })),
          record.undoable
            ? h(ui.Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: () => { openOutside({ type: 'undo', target: { moveId: record.moveId, sessions: record.sessions } }) } }, t('move.undo'))
            : null))
      }
      const stuck = moveStatus?.interrupted?.find(item => item.workspaceId === workspaceId)
      if (stuck !== undefined) {
        rows.push(h('div', { key: 'move-stuck', className: 'dwb-wf-panel', role: 'alert' },
          h('p', { className: 'dwb-wf-alert' }, t('move.recoverInline')),
          h('div', { className: 'dwb-wf-btns' },
            h(ui.Button, { variant: 'primary', size: 'sm', disabled: busy, onClick: () => { openOutside({ type: 'recover', target: stuck }) } },
              t(moveStatus.kind === 'terminal' || moveStatus.kind === 'manual' ? 'move.recoverConfirm.terminal' : 'move.recoverConfirm')))))
      }
      if (move !== null) {
        rows.push(h(MovePanel, {
          key: 'move', t, client: moves.client, titleOf: moves.titleOf, move, busy: busyState, reveal: moveStatus?.reveal === true,
          onRechoose: () => { void changeFolder() }, onRecheck: () => { void planMove(move.path) }, onStart: () => { void startMove() },
          onResult: moveFinished, onClose: () => { returnToChange.current = true; setMove(null); void reloadMoves() },
        }))
      }
      for (const row of data.official ?? []) {
        rows.push(folderRow({
          key: `official-${row.path}`, display: row.display, note: t(row.missing ? 'folders.notFound' : 'folders.official'), warn: row.missing,
          side: tag(t('folders.followsSession')),
        }))
      }
      for (const row of data.subfolders) {
        // 即使这里不授权，主文件夹仍可写：来源是上层工作区的授权，或者子工作区自己添加的文件夹，要到不同的地方撤销。
        const granted = row.writableFrom ?? [], own = row.writableOwn ?? []
        const covered = granted.length + own.length > 0
        const note = covered ? [
          ...granted.length > 0 ? [t('folders.writableFrom', { paths: granted.join(' · ') })] : [],
          ...own.length > 0 ? [t('folders.writableOwn', { name: row.title, paths: own.join(' · ') })] : [],
        ].join(t('folders.noteJoin')) : t('folders.subfolder')
        rows.push(folderRow({
          key: `sub-${row.id}`, child: true, display: row.display, note: row.missing ? t('folders.notFound') : note, warn: row.missing,
          side: h(ui.SegmentedControl, {
            id: `dwb-wf-${row.id}`, className: 'dwb-wf-seg', label: t(covered ? 'folders.grantHere' : 'folders.writeAccess', { name: row.title }), disabled: busy,
            value: row.writable ? 'writable' : 'read-only',
            options: [
              { value: 'read-only', label: t(granted.length > 0 ? 'folders.inherit' : covered ? 'folders.noGrant' : 'folders.readOnly') },
              { value: 'writable', label: t(covered ? 'folders.grant' : 'folders.writable') },
            ],
            onChange: value => { void setWritable(row, value) },
          }),
          remove: { name: row.title, onClick: () => { setConfirming(row) } },
        }))
        if (confirming?.id === row.id) {
          rows.push(h('div', { key: `confirm-${row.id}`, className: 'dwb-wf-panel', role: 'group', 'aria-label': t('folders.remove', { name: row.title }) },
            h('p', { className: 'dwb-wf-kind' }, t('folders.removeSubfolder', { name: row.title })),
            h('div', { className: 'dwb-wf-btns' },
              h(ui.Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: () => { setConfirming(null) } }, t('folders.cancel')),
              h(ui.Button, { variant: 'outline', size: 'sm', className: 'dwb-wf-danger', disabled: busy, onClick: () => { void removeSubfolder(row) } }, t('folders.confirmRemove')))))
        }
      }
      for (const row of data.externals) {
        // 失效的两种：找不到（含被换成符号链接），宿主拒绝的目录（设置文件被手改过）。宿主都不登记。
        const invalid = row.missing || row.refused !== undefined
        const note = row.refused !== undefined ? t(`folders.externalRefused.${row.refused}`) : row.missing ? t('folders.externalMissing') : t('folders.external')
        rows.push(folderRow({
          key: `ext-${row.path}`, display: row.display, note, warn: invalid,
          side: tag(invalid ? t('folders.externalTag') : t('folders.followsSession')),
          remove: { name: foldersLeaf(row.path), onClick: () => { void removeExternal(row) } },
        }))
      }
      if (pick === null) {
        rows.push(h('button', { key: 'add', type: 'button', className: 'dwb-wf-add', disabled: busy, onClick: () => { void choose() } },
          h(ui.IconPlusOutlineRegular, { size: 16 }), h('span', null, t('folders.add'))))
      } else if (pick.picking) {
        rows.push(h('div', { key: 'pick', className: 'dwb-wf-panel', role: 'status' }, t('folders.picking')))
      } else {
        const known = pick.ok === true || FOLDERS_PICK_ERRORS.includes(pick.reason)
        rows.push(h('div', { key: 'pick', className: 'dwb-wf-panel' },
          pick.display === undefined ? null : h('div', { className: 'dwb-wf-line' }, h('span', null, t('folders.picked')), h('span', { className: 'dwb-wf-dir' }, pick.display)),
          pick.ok === true
            ? h('p', { className: 'dwb-wf-kind' }, t(`folders.kind.${pick.kind}`, { name }))
            : h('p', { className: 'dwb-wf-alert', role: 'alert' }, known ? t(`folders.error.${pick.reason}`) : failed(pick.reason)),
          h('div', { className: 'dwb-wf-btns' },
            pick.ok === true ? h(ui.Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: () => { void choose() } }, t('folders.rechoose')) : null,
            pick.ok === true
              ? h(ui.Button, { variant: 'primary', size: 'sm', disabled: busy, onClick: () => { void confirmAdd() } }, t('folders.confirmAdd'))
              : h(ui.Button, { variant: 'primary', size: 'sm', disabled: busy, onClick: () => { void choose() } }, t('folders.rechoose')))))
      }
    }

    return h(ui.Modal, { open: true, onClose: close, title: name, closeLabel: t('folders.close'), headless: true, className: 'dwb-wf-modal' },
      h('div', { className: 'dwb-wf' },
        h('div', { className: 'dwb-wf-top' },
          h('div', { className: 'dwb-wf-head' },
            editing
              ? h('div', { className: 'dwb-wf-rename', onKeyDown: keepOpenOnEscape },
                h(ui.InlineEditor, {
                  value: draft, label: t('folders.renameField'), className: 'dwb-wf-rename-input',
                  onChange: (value) => { setDraft(value); setRenameError('') }, onSave: saveRename, onCancel: cancelRename,
                }))
              : h('h2', { className: 'dwb-wf-title' }, h('span', { className: 'dwb-wf-name' }, name), iconButton(t('folders.rename'), startRename, ui.IconEditOutlineRegular)),
            renameError ? h('p', { className: 'dwb-wf-alert', role: 'alert' }, renameError) : null,
            h('p', { className: 'dwb-wf-sub' }, t('folders.subtitle'))),
          h('button', { type: 'button', className: 'dwb-wf-iconbtn dwb-wf-close', 'aria-label': t('folders.close'), onClick: close }, h(ui.IconCloseOutlineRegular, { size: 14 }))),
        h('h3', { className: 'dwb-wf-heading' }, t('folders.heading')),
        loadError
          ? h('div', { className: 'dwb-wf-panel' },
            h('p', { className: 'dwb-wf-alert', role: 'alert' }, t('folders.loadFailed')),
            h('div', { className: 'dwb-wf-btns' }, h(ui.Button, { variant: 'outline', size: 'sm', onClick: () => { void reload() } }, t('folders.retry'))))
          : data === null
            ? h('p', { className: 'dwb-wf-sub', role: 'status' }, t('folders.loading'))
            : h('div', { className: 'dwb-wf-folders' }, rows),
        error ? h('p', { className: 'dwb-wf-alert', role: 'alert' }, error) : null))
  }

  /**
   * 样式。对话框 560 像素宽，行内 13 像素字、说明 12 像素；颜色都取 DSH 的深浅色变量。
   * 文件夹卡片的圆角 = DSH 对话框的 28 像素 − 内边距 22 像素 = 6 像素（套在里面的圆角跟着外面的走）。
   * 「只读 / 可写」用官方的 SegmentedControl，格子压到 20 像素高（连官方 4 像素的内边距共 28 像素；它本来是设置页的 36 像素）。
   * 官方对话框自带 24 像素的下边距，这里的内容自己留边，去掉它。「添加文件夹」那一行和选好后的说明用文字色调出的 4% 叠色，
   * 深色下略亮、浅色下略暗（DSH 对话框本身已经是抬高一层的颜色）。窄到 422 像素左右时，右边的标签和切换换到路径下面。
   */
  const WORKSPACE_FOLDERS_STYLE = `
  .dwb-wf-modal { width: min(560px, calc(100vw - 32px)); max-width: calc(100vw - 32px); }
  [role="dialog"].dwb-wf-modal { padding-bottom: 0; }
  .dwb-wf { display: grid; gap: 16px; padding: 20px 22px; color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.5; max-height: min(80dvh, 720px); overflow: auto; box-sizing: border-box; }
  .dwb-wf-top { display: flex; align-items: flex-start; gap: 8px; }
  .dwb-wf-head { flex: 1; min-width: 0; display: grid; gap: 4px; }
  .dwb-wf-title { margin: 0; display: flex; align-items: center; gap: 4px; min-width: 0; font-size: 18px; font-weight: 600; line-height: 26px; }
  .dwb-wf-name { min-width: 0; overflow-wrap: anywhere; }
  .dwb-wf-sub { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 13px; }
  .dwb-wf-rename { min-width: 0; }
  .dwb-wf-rename-input { width: 100%; font-size: 16px; font-weight: 600; }
  .dwb-wf-heading { margin: 0; font-size: 14px; font-weight: 500; }
  .dwb-wf-iconbtn { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; padding: 0; border: none; border-radius: var(--dsw-radius-sm);
    background: transparent; color: var(--dsw-alias-label-tertiary); cursor: pointer; }
  .dwb-wf-iconbtn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
  .dwb-wf-iconbtn:disabled { opacity: .5; cursor: default; }
  .dwb-wf-iconbtn svg { display: block; }
  .dwb-wf-close { width: 28px; height: 28px; margin: -2px -6px 0 0; }
  .dwb-wf-folders { border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-lg); overflow: hidden; }
  .dwb-wf-row { display: grid; grid-template-columns: 16px minmax(0, 1fr) auto 24px; gap: 10px; align-items: center; padding: 10px 12px; border-bottom: 0.5px solid var(--dsw-alias-border-l2); }
  .dwb-wf-child { padding-left: 30px; }
  .dwb-wf-glyph { display: inline-flex; color: var(--dsw-alias-label-secondary); }
  .dwb-wf-glyph svg { display: block; }
  .dwb-wf-text { display: grid; gap: 2px; min-width: 0; }
  .dwb-wf-dir { font-family: var(--dsw-alias-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: 12px; color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }
  .dwb-wf-note { font-size: 12px; color: var(--dsw-alias-label-tertiary); overflow-wrap: anywhere; }
  .dwb-wf-warn { color: var(--dsw-alias-state-warn-label); }
  .dwb-wf-tag { font-size: 12px; color: var(--dsw-alias-label-tertiary); white-space: nowrap; }
  .dwb-wf-spacer { width: 24px; }
  .dwb-wf-seg { min-width: 0; height: auto; }
  .dwb-wf-seg [role="tab"] { height: 20px; min-height: 20px; padding: 0 9px; font-size: 12px; line-height: 20px; }
  .dwb-wf-add { display: flex; align-items: center; gap: 8px; width: 100%; padding: 10px 12px; border: none; background: transparent; box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l3); color: var(--dsw-alias-label-primary);
    font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
  .dwb-wf-add:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
  .dwb-wf-add:disabled { opacity: .5; cursor: default; }
  .dwb-wf-add svg { display: block; }
  .dwb-wf-panel { display: grid; gap: 8px; padding: 12px; border-bottom: 0.5px solid var(--dsw-alias-border-l2); font-size: 13px; }
  .dwb-wf-folders > .dwb-wf-panel:last-child, .dwb-wf-folders > .dwb-wf-row:last-child { border-bottom: none; }
  .dwb-wf-line { display: flex; flex-wrap: wrap; gap: 8px; align-items: baseline; }
  .dwb-wf-kind { margin: 0; font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-secondary); }
  .dwb-wf-alert { margin: 0; font-size: 12px; color: var(--dsw-alias-state-error-primary); }
  .dwb-wf-btns { display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; }
  .dwb-wf-danger { color: var(--dsw-alias-state-error-primary); }
  @media (max-width: 480px) {
    .dwb-wf { padding: 16px; }
    .dwb-wf-row { grid-template-columns: 16px minmax(0, 1fr) 24px; }
    .dwb-wf-row > .dwb-wf-tag, .dwb-wf-row > .dwb-wf-seg, .dwb-wf-row > .dwb-mv-side { grid-column: 2; grid-row: 2; justify-self: start; }
    .dwb-wf-row > .dwb-wf-seg { grid-column-end: -1; }
    .dwb-wf-row > .dwb-wf-iconbtn, .dwb-wf-row > .dwb-wf-spacer { grid-column: 3; grid-row: 1; }
  }
  `

  /**
   * 这一行（dsh-workbench-workspace-folders）开着时：样式、工作区右键菜单项和它的图标、对话框层；撤下时全部收回。
   * @param {{ ctx: object, t: (key: string, params?: object) => string }} app 客户端上下文。
   * @param {{ request?: Function }} [options] 测试注入 fetch。
   * @returns {() => void} 撤销函数。
   */
  function applyWorkspaceFolderSettings(app, options = {}) {
    const { ctx, t } = app
    const client = createFoldersClient(options.request)
    const moveClient = createMoveClient(options.request)
    const notices = createMoveNotices(app, moveClient)
    const moves = { client: moveClient, notices, titleOf: moveTitles(ctx) }
    let target = null
    const listeners = new Set()
    const show = (next) => {
      target = next
      for (const listener of [...listeners]) listener()
    }
    const source = {
      subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      getSnapshot: () => target,
    }
    const close = () => { show(null) }
    function Overlay() {
      const current = React.useSyncExternalStore(source.subscribe, source.getSnapshot)
      return current === null ? null : h(WorkspaceFoldersDialog, { key: current.workspaceId, app, target: current, client, moves, close })
    }
    const disposers = [
      mountModuleStyle(FOLDERS_OVERLAY, WORKSPACE_FOLDERS_STYLE),
      ctx.contextMenus.register({
        id: 'dsh-workbench.workspace-folders', target: 'workspace', order: 150,
        // 切换界面语言时重新取菜单项的文字。
        observe: () => [ctx.locale],
        resolve: foldersMenu({ t, open: show }),
      }),
      ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({ name: 'contextMenu.icon', key: FOLDERS_MENU_ICON }, props => h(ui.IconSettingsOutlineRegular, props))),
      ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: FOLDERS_OVERLAY }, Overlay)),
      ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: MOVE_OVERLAY }, notices.Overlay)),
      () => { notices.dispose() },
    ]
    void notices.start()
    return () => {
      close()
      for (const dispose of disposers.reverse()) dispose?.()
    }
  }

  defineFeature('workspace-folders', { inject: WORKSPACE_FOLDERS_INJECT, zh: { ...WORKSPACE_FOLDERS_ZH, ...WORKSPACE_MOVE_ZH }, en: { ...WORKSPACE_FOLDERS_EN, ...WORKSPACE_MOVE_EN }, mount: app => applyWorkspaceFolderSettings(app) })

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
