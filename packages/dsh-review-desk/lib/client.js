/** dsh-review-desk 的浏览器端：由 scripts/build-packs.mjs 从 src/client 生成，不要手改。 */
window.__ModuleLoader__.load({
  id: 'dsh-review-desk',
  factory: require => {
  'use strict'
  const React = require('react')
  const ReactDOM = require('react-dom')
  const ui = require('@deepseek-ai/dsh-client-ui-primitives')
  const { createElement: h, Fragment, useState, useEffect, useMemo, useRef, useCallback, useSyncExternalStore } = React
  // ---- src/client/package.js ----
  /** 网页端用到的包名。整包用这里的值；四个台打包时，scripts/build-packs.mjs 把 PACKAGE_NAME 换成各自的包名。 */

  /** 本包的包名：词典的命名空间，也是 DSH 登记插槽时记下的模块名。 */
  const PACKAGE_NAME = 'dsh-review-desk'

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

  // ---- lib/review/copy.js ----
  /**
   * 改动审阅的回退指代和发给模型的评论消息。消息会出现在对话里，所以跟着界面语言走（locale 缺省中文）。行区间和指代的三个中文说法只写进回退记录；界面按记录里的行区间从词典取字，只有没记行区间的记录原样显示它。
   */

  /**
   * 所见改动块的摘要，用来发现预览以后的变化。轮次比较超时会改为全文差异，块下标相同也要核对比较方式、行号和正文。
   * 从局域网的 http 地址打开的网页没有 Web Crypto，所以自己算一个 64 位的普通摘要，不用来防篡改。
   */
  function reviewHunkDigest({ coarse, hunks }, index) {
    const hunk = hunks[index]
    if (!hunk) return undefined
    const { oldStart, oldLines, newStart, newLines, lines } = hunk
    const text = JSON.stringify([coarse === true, oldStart, oldLines, newStart, newLines, lines])
    let high = 0xdeadbeef, low = 0x41c6ce57
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i)
      high = Math.imul(high ^ code, 2654435761)
      low = Math.imul(low ^ code, 1597334677)
    }
    high = Math.imul(high ^ (high >>> 16), 2246822507) ^ Math.imul(low ^ (low >>> 13), 3266489909)
    low = Math.imul(low ^ (low >>> 16), 2246822507) ^ Math.imul(high ^ (high >>> 13), 3266489909)
    return [high, low].map(part => (part >>> 0).toString(16).padStart(8, '0')).join('')
  }

  const reviewCommentHeader = (scope, count) => `Revise ${scope} according to the ${count === 1 ? 'comment' : 'comments'} below:`

  /** 评论消息的句子。评论原文、路径和行内容原样插进去。 */
  const MESSAGE_COPY = {
    zh: {
      turnHeader: turn => `请按下面的评论修改第 ${turn} 轮的改动：`,
      scopeHeader: scope => `请按下面的评论修改${scope}：`,
      line: line => `第 ${line} 行`,
      oldLine: line => `旧文件第 ${line} 行`,
      detached: where => `${where}（变更前的位置）`,
      reverted: (display, what) => `我已经回退了 ${display} ${what}。`,
      revertedList: '我已经回退了以下改动：',
      undone: (display, what) => `我撤销了对 ${display} ${what}的回退。`,
      undoneList: '我撤销了对以下改动的回退，这些改动已经恢复：',
      item: (display, what) => `${display} ${what}`,
      scopes: { unstaged: '未暂存的变更', staged: '已暂存的变更', uncommitted: '未提交的变更' },
      branch: name => `分支 ${name}`,
      commit: (where, commits) => `${where} 上提交 ${commits} 的变更`,
      commits: (where, commits) => `${where} 上提交 ${commits} 的变更`,
      base: (where, base) => `${where} 相对 ${base} 的变更`,
      baseWorktree: (where, base) => `${where} 相对 ${base} 的变更（含未提交的修改）`,
    },
    en: {
      turnHeader: (turn, count) => reviewCommentHeader(`the changes from turn ${turn}`, count),
      scopeHeader: reviewCommentHeader,
      line: line => `line ${line}`,
      oldLine: line => `line ${line} of the original file`,
      detached: where => `${where} (location before the changes)`,
      reverted: (display, what) => `I rolled back ${display} (${what}).`,
      revertedList: 'I rolled back these changes:',
      undone: (display, what) => `I undid the rollback of ${display} (${what}).`,
      undoneList: 'I undid the rollback of these changes, so these changes have been reapplied:',
      item: (display, what) => `${display} (${what})`,
      scopes: { unstaged: 'the unstaged changes', staged: 'the staged changes', uncommitted: 'the uncommitted changes' },
      branch: name => `branch ${name}`,
      commit: (where, commits) => `the changes in commit ${commits} on ${where}`,
      commits: (where, commits) => `the changes in commits ${commits} on ${where}`,
      base: (where, base) => `the changes on ${where} compared with ${base}`,
      baseWorktree: (where, base) => `the changes on ${where} compared with ${base} (including uncommitted changes)`,
    },
  }

  /**
   * 某种语言的评论消息句子。
   * @param {'zh' | 'en'} [locale] 界面语言。
   * @returns {typeof MESSAGE_COPY.zh} 句子。
   */
  function reviewMessageCopy(locale = 'zh') {
    return MESSAGE_COPY[locale]
  }

  /**
   * 行区间的写法：一行是「第 42 行」，多行是「第 3–7 行」（用长破折号）。
   * @param {{ start: number, end: number }} range 1 起、含两端的行区间。
   * @returns {string} 行区间的文字。
   */
  function rangeText(range) {
    return range.start === range.end ? `第 ${range.start} 行` : `第 ${range.start}–${range.end} 行`
  }

  /**
   * 一个改动处占的行区间，用来指给用户看。优先用这一轮结束时的行号（审阅页上右栏的行号）；结束时这里是空的（整段被删），用这一轮开始前的行号。
   * @param {{ oldStart: number, oldLines: number, newStart: number, newLines: number }} hunk 改动处。
   * @returns {{ start: number, end: number }} 1 起、含两端的行区间。
   */
  function hunkRange(hunk) {
    if (hunk.newLines > 0) return { start: hunk.newStart, end: hunk.newStart + hunk.newLines - 1 }
    return { start: hunk.oldStart, end: hunk.oldStart + hunk.oldLines - 1 }
  }

  /**
   * 回退记录和转告里指代一处回退的说法：整文件是「整个文件」，一处是「第 3–7 行这一处」。
   * @param {{ oldStart: number, oldLines: number, newStart: number, newLines: number } | null} hunk 改动处；null 表示整个文件。
   * @returns {string} 指代这处回退的文字。
   */
  function describeRevert(hunk) {
    if (hunk === null) return '整个文件'
    return `${rangeText(hunkRange(hunk))}这一处`
  }

  /** @param {{display: string, messagePath?: string, line: number, side?: string, detached?: boolean, snippet: string, text: string}[]} comments 要发送的评论。 @param {'zh' | 'en'} [locale] 界面语言。 */
  function reviewCommentEntries(comments, locale) {
    const copy = reviewMessageCopy(locale)
    const sorted = [...comments].sort((a, b) => (a.display < b.display ? -1 : a.display > b.display ? 1 : a.line - b.line))
    return sorted.map((comment, at) => {
      const where = (comment.side === 'old' ? copy.oldLine : copy.line)(comment.line)
      return [
        `${at + 1}. ${comment.messagePath ?? comment.display} ${comment.detached ? copy.detached(where) : where}`,
        `   > ${comment.snippet}`,
        ...comment.text.split('\n').map(line => `   ${line}`),
      ].join('\n')
    }).join('\n\n')
  }

  /**
   * 把攒下的评论和回退清单拼成一条用户消息。评论按文件和行号排好，带上那几行原文；回退过的地方列在最后，模型就知道文件已经变了。之前报给模型、后来又撤销了的回退也写一句，模型才知道文件又变回来了。
   * @param {object} input 消息的素材。
   * @param {'zh' | 'en'} [input.locale] 界面语言。
   * @param {number} input.turn 轮次号，用在开头。
   * @param {{ display: string, line: number, side?: string, snippet: string, text: string }[]} input.comments 评论：显示路径、行号、差异一侧、那行的原文、评论内容。
   * @param {{ display: string, description: string }[]} input.reverts 回退过的处：显示路径和指代说法。
   * @param {{ display: string, description: string }[]} [input.undoneReverts] 之前报给模型、后来又撤销了的回退。
   * @returns {string | undefined} 消息全文；评论、回退和撤销的回退都为空时是 undefined，调用方不该发。
   */
  function composeReviewMessage({ locale, turn, comments = [], reverts = [], undoneReverts = [] }) {
    const copy = reviewMessageCopy(locale)
    const listed = items => items.map((r, i) => `${i + 1}. ${copy.item(r.display, r.description)}`)
    const revertSentences = reverts.length === 0 ? []
      : reverts.length === 1
        ? [copy.reverted(reverts[0].display, reverts[0].description)]
        : [copy.revertedList, ...listed(reverts)]
    const undoSentences = undoneReverts.length === 0 ? []
      : undoneReverts.length === 1
        ? [copy.undone(undoneReverts[0].display, undoneReverts[0].description)]
        : [copy.undoneList, ...listed(undoneReverts)]
    // 回退清单和撤销说明各成一段，段间空一行；没有评论时直接从这两段里拼。
    const sections = [revertSentences, undoSentences].filter(section => section.length > 0)
    const tail = sections.flatMap((section, at) => (at === 0 ? section : ['', ...section]))
    if (comments.length === 0) {
      return tail.length === 0 ? undefined : tail.join('\n')
    }
    return [
      copy.turnHeader(turn, comments.length),
      '',
      reviewCommentEntries(comments, locale),
      ...(tail.length === 0 ? [] : ['', ...tail]),
    ].join('\n')
  }

  // ---- src/client/review.js ----
  /**
   * 改动审阅和审阅面板共用的帮手：官方「第 N 轮改动」地址的解析、改动处的显示行、已查看存取、攒评论、回退清单的
   * 去重、读 JSON 路由和调改动审阅的回退、撤销路由、往输入框插文字。页面在 review-panel.js（审阅面板接管
   * `dsh-resource://changes-review/**`，把官方卡片打开的地址换成本会话的审阅标签）。
   */

  /** 改动审阅地址的前缀（和官方 ui-deliverables 的地址一个拼法）。 */
  const REVIEW_ADDRESS_PREFIX = 'dsh-resource://changes-review/session/'

  /**
   * 读出审阅页地址里的坐标。纯函数。
   * @param {string} address 资源地址。
   * @returns {{sessionId: string, seq: number, turn: number} | undefined} 会话、事件序号和轮次；不是这个地址就 undefined。
   */
  function parseReviewAddress(address) {
    if (typeof address !== 'string' || !address.startsWith(REVIEW_ADDRESS_PREFIX)) return undefined
    const parts = address.slice(REVIEW_ADDRESS_PREFIX.length).split('/')
    if (parts.length !== 3) return undefined
    const [sessionId, seq, turn] = parts
    if (sessionId === '' || !/^\d+$/.test(seq) || !/^[1-9]\d*$/.test(turn)) return undefined
    try {
      return { sessionId: decodeURIComponent(sessionId), seq: Number(seq), turn: Number(turn) }
    } catch {
      // 百分号序列坏了：不是这个体系发出去的地址。
      return undefined
    }
  }

  /** 统一差异格式的行首：加号是加的行，减号是删的行，其余（空格）是上下文。 */
  const REVIEW_ADDED_LINE = /^\+/
  const REVIEW_REMOVED_LINE = /^-/

  /**
   * 一个改动处拆成显示行：`-` 行带旧行号，`+` 行带新行号，上下文行两个都带。
   * 纯函数。@param {{oldStart: number, newStart: number, lines: string[]}} hunk 改动处。
   * @returns {{old: number | undefined, cur: number | undefined, mark: string, text: string}[]} 显示行。
   */
  function hunkRows(hunk) {
    const rows = []
    let oldLine = hunk.oldStart
    let curLine = hunk.newStart
    for (const raw of hunk.lines) {
      const mark = raw[0]
      const text = raw.slice(1)
      if (REVIEW_REMOVED_LINE.test(raw)) rows.push({ old: oldLine++, cur: undefined, mark, text })
      else if (REVIEW_ADDED_LINE.test(raw)) rows.push({ old: undefined, cur: curLine++, mark, text })
      else rows.push({ old: oldLine++, cur: curLine++, mark: ' ', text })
    }
    return rows
  }

  /** 官方改动卡片点某个文件时 navigation.params 里的 index。纯函数。 */
  function navigatedFileIndex(params) {
    const index = params?.index
    return typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 ? index : undefined
  }

  /** 已查看文件的存取（浏览器 localStorage，按会话和序号一轮一存）。 */
  const SEEN_STORE = 'dsh-workbench-review-seen'

  /**
   * 读一轮的已查看文件下标。纯函数（读写都收在参数上）。
   * @param {string} key 一轮的键（`${sessionId}/${seq}`）。
   * @param {Storage | undefined} storage 存储器，测试注入。
   * @returns {Set<number>} 已查看的文件下标。
   */
  function loadSeen(key, storage) {
    try {
      const raw = storage === undefined ? undefined : storage.getItem(`${SEEN_STORE}:${key}`)
      const list = raw === null || raw === undefined ? [] : JSON.parse(raw)
      return new Set(Array.isArray(list) ? list.filter(at => Number.isSafeInteger(at)) : [])
    } catch {
      // 坏了当没有看过。
      return new Set()
    }
  }

  /**
   * 写一轮的已查看文件下标。
   * @param {string} key 一轮的键。
   * @param {Set<number>} seen 已查看的文件下标。
   * @param {Storage | undefined} storage 存储器，测试注入。
   */
  function saveSeen(key, seen, storage) {
    try {
      storage?.setItem(`${SEEN_STORE}:${key}`, JSON.stringify([...seen]))
    } catch {
      // 存不进去就算了：已查看只是这一轮的显示状态。
    }
  }

  /** 评论和未保存的草稿按范围保存在当前浏览器标签页，重新加载页面后仍可编辑。 */
  const roundCommentStore = 'dsh-workbench-review-comments'
  const emptyRoundComments = { comments: [], composer: undefined, sending: false }
  const commentsByRound = new Map()
  const roundCommentListeners = new Map()
  const roundCommentDrafts = new Map()
  let commentSeq = 0

  function commentDraftId(target) {
    return JSON.stringify([target.id, target.fileIndex, target.line, target.side, target.anchor, target.scopeText])
  }

  function draftsOf(key) {
    if (!roundCommentDrafts.has(key)) roundCommentDrafts.set(key, new Map())
    return roundCommentDrafts.get(key)
  }

  function validRoundCommentTarget(target) {
    return target !== null && typeof target === 'object'
      && (Number.isSafeInteger(target.fileIndex) || typeof target.fileIndex === 'string')
      && Number.isSafeInteger(target.line) && target.line > 0
      && typeof target.display === 'string' && typeof target.snippet === 'string'
  }

  function roundCommentState(key) {
    if (commentsByRound.has(key)) return commentsByRound.get(key)
    let state = emptyRoundComments
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(`${roundCommentStore}:${key}`))
      if (Array.isArray(saved?.comments)) {
        const comments = saved.comments.filter(item => validRoundCommentTarget(item) && Number.isSafeInteger(item.id) && typeof item.text === 'string')
        const composer = validRoundCommentTarget(saved.composer?.target) && typeof saved.composer.draft === 'string' ? saved.composer : undefined
        state = { ...emptyRoundComments, comments, composer: composer?.target }
        const drafts = draftsOf(key)
        for (const pair of Array.isArray(saved.drafts) ? saved.drafts : []) {
          if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string') drafts.set(pair[0], pair[1])
        }
        if (composer !== undefined) drafts.set(commentDraftId(composer.target), composer.draft)
        for (const comment of comments) commentSeq = Math.max(commentSeq, comment.id)
      }
    } catch {
      // 存储被禁用或草稿无法读取时，评论仍可在本次打开中编辑和发送。
      state = emptyRoundComments
    }
    commentsByRound.set(key, state)
    return state
  }

  function subscribeRoundComments(key, listener) {
    const listeners = roundCommentListeners.get(key) ?? new Set()
    listeners.add(listener)
    roundCommentListeners.set(key, listeners)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) roundCommentListeners.delete(key)
    }
  }

  function persistRoundCommentState(key, state) {
    try {
      const storage = window.sessionStorage
      const slot = `${roundCommentStore}:${key}`
      const { comments, composer } = state
      const drafts = [...draftsOf(key)]
      if (comments.length === 0 && composer === undefined && drafts.length === 0) storage.removeItem(slot)
      else storage.setItem(slot, JSON.stringify({ comments, drafts, composer: composer === undefined ? undefined : { target: composer, draft: roundCommentDraft(key) } }))
    } catch {
      // 存储被禁用或空间已满时，保留内存里的评论。
    }
  }

  function updateRoundCommentState(key, patch, draft = '') {
    const previous = roundCommentState(key)
    const state = { ...previous, ...patch }
    commentsByRound.set(key, state)
    if (Object.hasOwn(patch, 'composer')) {
      const drafts = draftsOf(key)
      if (previous.composer && (!state.composer || !drafts.get(commentDraftId(previous.composer)))) drafts.delete(commentDraftId(previous.composer))
      if (state.composer && !drafts.has(commentDraftId(state.composer))) drafts.set(commentDraftId(state.composer), draft)
    }
    if (Object.hasOwn(patch, 'comments') || Object.hasOwn(patch, 'composer')) persistRoundCommentState(key, state)
    for (const listener of roundCommentListeners.get(key) ?? []) listener()
  }

  function roundCommentDraft(key) {
    const { composer } = roundCommentState(key)
    return composer ? draftsOf(key).get(commentDraftId(composer)) ?? '' : ''
  }

  /** 输入时只更新编辑框，避免重新绘制差异里的所有行。 */
  function updateRoundCommentDraft(key, target, draft) {
    const state = roundCommentState(key)
    if (state.composer !== target) return
    draftsOf(key).set(commentDraftId(target), draft)
    persistRoundCommentState(key, state)
  }

  /**
   * 读一轮攒着的评论（发消息的素材按文件和行号排好）。
   * @param {string} key 一轮的键。
   * @returns {{id: number, fileIndex: number, display: string, line: number, snippet: string, text: string}[]} 评论。
   */
  function roundComments(key) {
    return roundCommentState(key).comments
  }

  /**
   * 在同一位置添加评论会更新原评论。用 id 编辑位置已失效的评论。
   * @param {string} key 一轮的键。
   * @param {{id?: number, fileIndex: number | string, display: string, line: number, side?: string, anchor?: string, scopeText?: string, snippet: string, text: string}} comment 评论。
   * @returns {void}
   */
  function addRoundComment(key, comment) {
    const list = [...roundComments(key)]
    const at = list.findIndex(item => comment.id === undefined
      ? item.fileIndex === comment.fileIndex && item.line === comment.line && item.side === comment.side
        && item.anchor === comment.anchor && item.scopeText === comment.scopeText
      : item.id === comment.id)
    if (at >= 0) list[at] = { ...list[at], ...comment }
    else list.push({ ...comment, id: ++commentSeq })
    updateRoundCommentState(key, { comments: list, composer: undefined })
  }

  /**
   * 删一条评论。
   * @param {string} key 一轮的键。
   * @param {number | string} fileIndex 文件下标或路径。
   * @param {number} line 行号。
   * @param {number} [id] 评论编号。同一行的旧版和新版评论可以分别删除。
   * @returns {void}
   */
  function removeRoundComment(key, fileIndex, line, id) {
    const state = roundCommentState(key)
    const comments = state.comments.filter(item => (id === undefined ? item.fileIndex !== fileIndex || item.line !== line : item.id !== id))
    for (const item of state.comments) {
      if (!comments.includes(item)) draftsOf(key).delete(commentDraftId(item))
    }
    updateRoundCommentState(key, state.composer?.id === id && id !== undefined ? { comments, composer: undefined } : { comments })
  }

  /**
   * 发出以后只删和发出时一模一样的评论：等回答期间新写的、改过的（同一条线改了文字）都留着。
   * @param {string} key 一轮的键。
   * @param {{id: number, text: string}[]} sent 拼进消息的那些评论。
   * @returns {void}
   */
  function clearSentRoundComments(key, sent) {
    const state = roundCommentState(key)
    const drafts = draftsOf(key)
    let composer = state.composer
    const left = state.comments.filter(item => {
      if (!sent.some(done => done.id === item.id && done.text === item.text)) return true
      const previous = commentDraftId(item), draft = drafts.get(previous)
      drafts.delete(previous)
      const { id, text, ...target } = item
      if (draft && draft !== text) {
        const line = commentDraftId(target), existing = drafts.get(line)
        drafts.set(line, existing && existing !== draft ? existing + '\n' + draft : draft)
      }
      if (composer?.id === id) composer = draft && draft !== text ? target : undefined
      return false
    })
    updateRoundCommentState(key, { comments: left, composer })
  }

  /** 这一轮已经发给模型的回退：坐标键 → 那条回退（要带显示名和指代说法）。窗口里攒着，消息只带还没报过的。 */
  const sentRevertsByRound = new Map()

  /**
   * 一条已回退记录的坐标键。纯函数。
   * @param {{fileIndex: number, hunkIndex: number | null}} revert state 路由回答的一条回退。
   * @returns {string} 坐标键（`${fileIndex}:${hunkIndex ?? 'w'}`）。
   */
  function revertCoordKey(revert) {
    return `${revert.fileIndex}:${revert.hunkIndex ?? 'w'}`
  }

  /**
   * 一轮当前全部回退的坐标键和条目（发送成功后覆盖式记下：既含这次报的，也含以前报过还在的）。
   * 纯函数。 @param {{fileIndex: number, hunkIndex: number | null, display: string, description: string}[]} reverts 全部回退。
   * @returns {Map<string, object>} 坐标键 → 那条回退。
   */
  function sentRevertsOf(reverts) {
    return new Map(reverts.map(item => [revertCoordKey(item), item]))
  }

  /**
   * 这次发送要告诉模型的回退变化，由当前回退清单和「已报」表比出来，不改参数。纯函数。
   * 新回退的：清单里有、已报表里没有；报过又撤销的：已报表里有、清单里没有。撤销后又重新
   * 回退、中间没发过消息的，两样都不算（模型知道的就是现在的样子）。这一轮的回退清单还没从
   * 宿主读到时（页面刚打开、读失败）两样都是空的，免得把已报的回退当成撤销了。
   * @param {{fileIndex: number, hunkIndex: number | null, display: string, description: string}[]} reverts state 路由回答的全部回退。
   * @param {Map<string, object>} sent 已报的表：坐标键 → 报的时候那条回退。
   * @param {boolean} loaded 这一轮的回退清单是否已经从宿主读到过。
   * @returns {{pending: object[], undone: object[]}} 新回退的和报过又撤销的。
   */
  function revertNews(reverts, sent, loaded) {
    if (!loaded) return { pending: [], undone: [] }
    const present = new Set(reverts.map(revertCoordKey))
    return {
      pending: reverts.filter(item => !sent.has(revertCoordKey(item))),
      undone: [...sent].filter(([key]) => !present.has(key)).map(([, item]) => item),
    }
  }

  /** 带登录 cookie 读一个 JSON 路由；回答状态码和解析好的内容。 */
  async function fetchJson(path, signal) {
    const response = await fetch(path, { credentials: 'same-origin', signal })
    let body
    try {
      body = await response.json()
    } catch {
      body = undefined
    }
    return { status: response.status, ok: response.ok, body }
  }

  /**
   * 把一段文字插进会话输入框的光标处。rc.5 的 `inputActions.insertText(text, span)` 要先用
   * `captureInsertion()` 取到带草稿版本号的选区；输入框正在提交或草稿刚被改过时它拒绝插入。
   * @param {{captureInsertion: () => unknown, insertText: (text: string, span: unknown) => boolean} | undefined} inputActions 会话插槽给的输入框动作。
   * @param {string} text 要插入的文字。
   * @returns {boolean} 插进去了是 true；没有输入框动作或被拒绝是 false。
   */
  function insertIntoDraft(inputActions, text) {
    if (inputActions === undefined) return false
    return inputActions.insertText(text, inputActions.captureInsertion())
  }

  // ---- src/client/review-panel-copy.js ----
  /**
   * 审阅面板的界面文字（中文先写，英文对照）。用语照官方「变更请求与工作树」的「变更」页（dsh-experimental-client-ui-forge）：
   * 未暂存、已暂存、未提交、分支、已审阅、没有变更、二进制、复制路径、刷新变更、包含未提交的修改、全部提交、基准分支；
   * DSH 没有的（暂存这一处、全部暂存、取消暂存、提交信息、提交后推送、提交并推送、没有远程分支、在此建分支…）登记在 ui-guard.json。
   * 改动审阅（review.*）已有的文字照旧用它们的键。
   */

  const REVIEW_PANEL_ZH = {
    'review.running': '会话进行中，结束后才能回退。仍可添加评论，发送的消息排在本轮之后。',
    'review.loading': '正在读取本轮改动…',
    'review.missingTitle': '本轮改动已不可用',
    'review.missingBody': 'DSH 重启或会话卸载后，无法再查看或回退本轮改动。',
    'review.summaryFailed': '暂时无法读取本轮改动',
    'review.refreshHint': '请使用“刷新变更”重试',
    'review.diffFailed': '暂时无法读取此文件的差异，请使用“刷新变更”重试',
    'review.revertedStrip': '已回退：{what}',
    'review.commentAt': '评论 · 第 {line} 行',
    'review.commentPlaceholder': '例如：这里改成只在提交时校验',
    'review.commentAdd': '添加评论',
    'review.commentSave': '保存',
    'review.commentCancel': '取消',
    'review.commentEdit': '编辑',
    'review.commentDelete': '删除',
    'review.selectLine': '选择第 {line} 行',
    'review.commentAria': '在第 {line} 行添加评论',
    'review.footerComments': '{n} 条评论',
    'review.toDraft': '添加到输入框',
    'review.toDraftFailed': '未能添加到输入框：输入框正在发送消息，请稍后重试。',
    'review.send': '发送消息',
    'review.queueSend': '排队发送',
    'review.sendFailed': '发送失败：{reason}',
    'review.disconnected': '和 DSH 的连接已断开',
    'rp.title': '代码评审',
    'rp.guide': '查看、暂存和提交变更',
    'rp.scope.unstaged': '未暂存',
    'rp.scope.staged': '已暂存',
    'rp.scope.uncommitted': '未提交',
    'rp.scope.branch': '分支',
    'rp.scope.turn': '第 {turn} 轮改动',
    'rp.scope.aria': '范围：{scope}',
    'rp.menu.files': '{n} 个文件',
    'rp.menu.compare': '对比 {base}',
    'rp.menu.unavailable': '不可用',
    'rp.menu.readFailed': '读取失败',
    'rp.menu.notGit': '不是 Git 仓库',
    'rp.repo.aria': '仓库：{name}',
    'rp.repo.all': '全部仓库',
    'rp.repo.noChanges': '没有变更',
    'rp.repo.unverified': '无法核验仓库路径',
    'rp.repo.tooLarge': 'Git 输出过大',
    'rp.repo.failed': 'Git 命令执行失败',
    'rp.repo.unavailable': '{reason}，无法读取此仓库的 Git 信息。请检查仓库后重试。',
    'rp.files': '{n} 个文件',
    'rp.filesTruncated': '已列出 {n} 个文件，共 {total} 个',
    'rp.reviewedListed': '列出的文件中已审阅 {viewed} / {total} 个',
    'rp.view': '更多视图选项',
    'rp.split': '切换为左右对比',
    'rp.unified': '切换为单栏对比',
    'rp.wrapOn': '开启自动换行',
    'rp.wrapOff': '关闭自动换行',
    'rp.toggleSplit': '左右对比',
    'rp.toggleWrap': '自动换行',
    'rp.refresh': '刷新变更',
    'rp.reviewed': '已审阅',
    'rp.reviewedAria': '将 {name} 标记为已审阅',
    'rp.reviewedProgress': '已审阅 {viewed} / {total}',
    'rp.branchAria': '分支：{branch}',
    'rp.ahead': '领先 {n} 个提交',
    'rp.behind': '落后 {n} 个提交',
    'rp.push': '推送',
    'rp.pushed': '已推送到 {remote}',
    'rp.noRemoteBranch': '没有上游分支',
    'rp.unborn': '尚无提交',
    'rp.pathConflict': '文件和目录互换，无法单独暂存或回退此路径。',
    'rp.hiddenCopy': '原路径还有未列入差异的本地文件，无法暂存或回退。',
    'rp.turn.hunk-changed': '这一处的改动已变化，请重新查看差异后再回退。',
    'rp.turn.no-text-change': '本轮没有可回退的文本改动。无法按轮次回退文件名或权限的变更。',
    'rp.parentFile': '父目录已替换为文件，此路径仅可查看。',
    'rp.stageAll': '全部暂存',
    'rp.revertAll': '全部回退…',
    'rp.unstageAll': '全部取消暂存',
    'rp.commit': '提交…',
    'rp.createChangeRequest': '创建变更请求',
    'rp.changeRequestPrompt': '为本会话的变更创建变更请求',
    'rp.changeRequestSent': '已发送消息：为本会话的变更创建变更请求',
    'rp.detached': '游离的 HEAD · {head}',
    'rp.detachedNote': '当前为游离的 HEAD，不能在此提交。请先创建分支。',
    'rp.createBranch': '在此创建分支…',
    'rp.base': '基准',
    'rp.base.aria': '基准分支：{base}',
    'rp.base.search': '搜索分支',
    'rp.base.loading': '正在读取分支…',
    'rp.base.empty': '没有匹配的分支',
    'rp.base.local': '本地分支',
    'rp.base.remote': '远程分支',
    'rp.base.default': '默认',
    'rp.base.none': '无基准分支',
    'rp.base.note': '与 HEAD 和所选分支的合并基准比较',
    'rp.includeUncommitted': '包含未提交的修改',
    'rp.branchInfo': '与 HEAD 和 {base} 的合并基准比较。',
    'rp.branchInfoWorktree': '与 HEAD 和 {base} 的合并基准比较，包含未提交的修改。',
    'rp.commits.all': '全部提交',
    'rp.commits.count': '{count} 个提交',
    'rp.commits.range': '{from}…{to}',
    'rp.commits.shiftHint': '按住 Shift 选择连续多个提交',
    'rp.commits.loading': '正在读取提交…',
    'rp.commits.failed': '无法读取提交',
    'rp.commits.truncated': '只列出了最新的 {count} 个提交',
    'rp.commits.aria': '查看的提交：{commits}',
    'rp.time.now': '刚刚',
    'rp.time.minutes': '{n} 分钟前',
    'rp.time.hours': '{n} 小时前',
    'rp.time.days': '{n} 天前',
    'rp.time.months': '{n} 个月前',
    'rp.time.years': '{n} 年前',
    'rp.conflicts': '{n} 个文件有冲突，解决后才能暂存或提交。',
    'rp.notGit': '当前目录不是 Git 仓库。可以查看和回退每一轮的改动；暂存、提交和审查需要 Git 仓库。',
    'rp.gitUnavailable': 'Git 功能不可用。请确认本机已安装 Git。仍可查看和回退每一轮的改动。',
    'rp.loading': '正在读取改动…',
    'rp.loadFailed': '无法读取变更',
    'rp.retry': '重试',
    'rp.empty': '没有变更',
    'rp.emptyHint.staged': '已暂存 {n} 个文件。',
    'rp.emptyHint.unstaged': '未暂存 {n} 个文件。',
    'rp.emptyShow.staged': '查看已暂存',
    'rp.emptyShow.unstaged': '查看未暂存',
    'rp.untracked': '未跟踪',
    'rp.newFile': '新文件',
    'rp.deleted': '已删除',
    'rp.renamed': '由 {from} 重命名',
    'rp.conflict': '冲突',
    'rp.binary': '二进制',
    'rp.binaryBody': '二进制文件，无法显示变更。',
    'rp.tooLargeBody': '文件太大，无法显示变更。',
    'rp.wholeFile.stage': '可以暂存或回退整个文件。',
    'rp.wholeFile.unstage': '可以取消暂存整个文件。',
    'rp.wholeFile.revert': '可以回退整个文件。',
    'rp.stage': '暂存',
    'rp.unstage': '取消暂存',
    'rp.revertFile': '回退整个文件',
    'rp.moreActions': '{name} 的更多操作',
    'rp.line': '第 {line} 行',
    'rp.lines': '第 {start}–{end} 行',
    'rp.stageHunk': '暂存这一处',
    'rp.unstageHunk': '取消暂存这一处',
    'rp.revertHunk': '回退这一处',
    'rp.addComment': '添加评论',
    'rp.copy': '复制',
    'rp.copyHunk': '复制这一处的改动',
    'rp.reverted.hunk': '已回退 {path} {range} 的变更',
    'rp.reverted.file': '已回退 {path}',
    'rp.reverted.all': '已回退 {n} 个文件',
    'rp.undo': '撤销',
    'rp.retainedOriginal': '文件已更新。请核对保留的原文件 {path}，其中可能有操作期间保存的修改。',
    'rp.revertCleanupFailed': '文件已回退，临时文件未能清理。仍可撤销。',
    'rp.checkRestoredFile': '文件已恢复，无法确认原有的全部权限和换行格式。请在使用前核对。',
    'rp.undoCleanupFailed': '文件已恢复，回退记录未能清理。无需再次撤销。',
    'rp.revertAll.title': '回退全部未暂存的变更？',
    'rp.revertAll.body': '将回退 {n} 个文件未暂存的变更。只能在当前窗口撤销。刷新页面、重启 DSH 或备份过期后无法撤销。撤销时会核对文件和暂存区。',
    'rp.revertAll.untracked': '未跟踪的 {paths} 将移到废纸篓。',
    'rp.revertAll.confirm': '回退 {n} 个文件',
    'rp.cancel': '取消',
    'rp.close': '关闭',
    'rp.commit.title': '提交 {n} 个文件',
    'rp.commit.message': '提交信息',
    'rp.commit.placeholder': '说明这次提交做了什么',
    'rp.commit.generate': '生成',
    'rp.commit.unverified': '尚未核对仓库和暂存区，请刷新变更。',
    'rp.commit.changed': '仓库、分支或暂存区已变化。请先复制提交信息，再关闭窗口并重新查看变更。',
    'rp.commit.reviewAgain': '暂存区已更新，请重新查看变更后再生成提交信息。',
    'rp.commit.generating': '正在生成提交信息…',
    'rp.commit.stopGenerate': '停止生成',
    'rp.commit.stopping': '正在停止生成…',
    'rp.commit.pollFailed': '暂时无法查询生成进度。可停止生成后重试。',
    'rp.commit.stopFailed': '未能停止生成：{reason}',
    'rp.commit.generateFailed': '未能生成提交信息：{reason}',
    'rp.commit.generateCancelled': '已停止生成，提交信息保持原样。',
    'rp.commit.push': '提交后推送',
    'rp.commit.pushTarget': '将推送到 {target}。',
    'rp.commit.setUpstream': '将推送到 {target} 并设为上游。',
    'rp.commit.submit': '提交',
    'rp.commit.submitPush': '提交并推送',
    'rp.commit.committing': '正在提交…',
    'rp.commit.done': '已提交 {sha}',
    'rp.commit.donePushed': '已提交 {sha} 并推送',
    'rp.commit.pushFailedAfter': '已提交 {sha}，但推送未完成：{reason}',
    'rp.commit.gitOutput': 'Git 输出的最后几行',
    'rp.err.commitFailed': 'Git 提交失败',
    'rp.err.branchFailed': '无法创建并切换到新分支，请检查仓库状态。',
    'rp.err.gitFailed': 'Git 操作未完成，请检查仓库状态。',
    'rp.branch.title': '在此创建分支',
    'rp.branch.name': '分支名',
    'rp.branch.note': '从 {head} 创建分支并切换到该分支，未提交的修改保持不变。',
    'rp.branch.create': '创建分支',
    'rp.branch.created': '已切换到新分支 {branch}',
    'rp.comment.selectOld': '选择旧文件第 {line} 行',
    'rp.comment.addOld': '在旧文件第 {line} 行添加评论',
    'rp.comment.atOld': '评论 · 旧文件第 {line} 行',
    'rp.comment.unplaced': '变更已更新，以下评论保留原位置。',
    'rp.err.stale': '变更已更新并重新读取，请再操作一次。',
    'rp.err.running': '会话进行中，结束后才能回退。',
    'rp.err.locked': '另一个 Git 操作正在进行，稍后重试。',
    'rp.err.busy': '此仓库的上一个操作未完成，请稍后重试。',
    'rp.err.conflict': '有文件冲突，解决后才能暂存或提交。',
    'rp.err.notGit': '当前目录不是 Git 仓库。',
    'rp.err.noStaged': '没有已暂存的变更。',
    'rp.err.detached': '游离的 HEAD 上不能提交，请先创建分支。',
    'rp.err.hookFailed': '提交被仓库的 Git 钩子拒绝。',
    'rp.err.pushRejected': '远程拒绝了推送。远程有新的提交时，先拉取再推送。',
    'rp.err.pushFailed': '推送失败。请检查网络连接、Git 凭据和远程仓库配置后重试。',
    'rp.err.invalidBranch': '分支名不合法',
    'rp.err.branchExists': '已有同名分支',
    'rp.err.notFound': '未找到此项，可能已被更改。已重新读取。',
    'rp.err.tooLarge': '变更超过大小上限，无法处理。',
    'rp.err.wholeFileOnly': 'Git 可能会转换所选改动以外的内容。请按整个文件操作。',
    'rp.err.badPath': '无法安全访问此路径（可能经过链接目录），已拒绝。',
    'rp.err.badRequest': '请求无效，已拒绝。',
    'rp.err.gitUnavailable': 'Git 功能不可用。请确认本机已安装 Git。',
    'rp.err.noReviewableFiles': '没有可安全用于生成提交信息的暂存文件记录。请检查暂存内容，或手动填写提交信息。',
    'rp.err.forbidden': '和 DSH 的连接已重置，请刷新后重试。',
    'rp.err.network': '和 DSH 的连接已断开',
    'rp.err.notLinear': '这些提交不在同一条提交链上',
    'rp.err.noModel': '当前会话未选择模型',
    'rp.err.generateUnavailable': '提交信息生成功能暂不可用，请手动填写',
    'rp.err.undoStale': '文件、暂存区或回退备份与记录不符，暂时无法撤销。请核对后重试。',
    'rp.err.unknown': '操作未完成（{code}）。',
    'rp.what.file': '整个文件',
    'rp.what.line': '第 {line} 行这一处',
    'rp.what.lines': '第 {start}–{end} 行这一处',
    'rp.turn.running': '会话进行中，结束后才能回退。',
    'rp.turn.running-undo': '会话进行中，结束后才能撤销。',
    'rp.turn.summary-gone': '本轮改动已不可用：DSH 重启后，无法再查看或回退重启前各轮的改动。',
    'rp.turn.file-index': '本轮改动中没有这个文件，请刷新后重试。',
    'rp.turn.hunk-index': '该文件的改动中没有这一处，请刷新后重试。',
    'rp.turn.changes-read-failed': '读取本轮改动失败：{reason}',
    'rp.turn.read-failed': '读取 {file} 失败：{reason}',
    'rp.turn.not-utf8': '{file} 不是有效的 UTF-8 文本。请在支持原编码的编辑器中修改文件。',
    'rp.turn.unknown-encoding': '无法确认 {file} 的原始编码，写回可能产生乱码。请从备份恢复原文件。',
    'rp.turn.mixed-endings': '{file} 或本轮差异混用了换行符，或含有单独的回车符。请在编辑器中核对换行格式并手动修改文件。',
    'rp.turn.content-filter': '无法确认 Git 对 {file} 的内容转换能否无损还原。请核对文件属性后手动恢复。',
    'rp.turn.was-symlink': '{file} 原为符号链接，无法按文本回退。请核对链接目标后手动恢复。',
    'rp.turn.unknown-type': '无法确认 {file} 原来是否为普通文件。请从版本库或备份恢复原件。',
    'rp.turn.snapshot-mismatch': '{file} 的快照与本轮差异不一致。请核对版本后手动恢复。',
    'rp.turn.unsafe-path': '无法确认 {file} 仍是原路径上的普通文件。请检查文件类型和所在文件夹。',
    'rp.turn.unconfirmed-creation': '无法确认 {file} 是本轮新建的文件。文件已保留，请核对后手动处理。',
    'rp.turn.binary': '二进制文件，无法显示改动或回退。',
    'rp.turn.oversized': '文件超过大小上限，无法显示改动或回退。',
    'rp.turn.cancelled': '请求已取消',
    'rp.turn.turn-unavailable': '无法核对 {file} 在本轮结束时的内容。请对照本轮差异手动修改。',
    'rp.turn.conflict-changed-file': '本轮结束后，{file} 又有改动。请对照本轮差异手动修改。',
    'rp.turn.record-save-failed': '保存回退记录失败：{reason}',
    'rp.turn.revert-write-failed': '回退 {file} 时写文件失败：{reason}',
    'rp.turn.revert-held': '回退 {file} 时写文件失败：文件已变化，原文件保留在 {held}',
    'rp.turn.no-record': '未找到该回退记录。',
    'rp.turn.record-changed': '回退记录已变更，请重新加载。',
    'rp.turn.undo-modified': '回退后 {file} 已被修改，无法撤销回退。请对照本轮差异手动恢复改动。',
    'rp.turn.undo-write-failed': '撤销回退 {file} 时写文件失败：{reason}',
    'rp.turn.undo-held': '撤销回退 {file} 时写文件失败：文件已变化，原文件保留在 {held}',
    'rp.turn.invalid-request': '请求不合法，已拒绝。',
    'rp.turn.error': '处理请求时出错，请重试。',
  }

  const REVIEW_PANEL_EN = {
    'review.running': 'The session is running; roll back after it finishes. Comments can still be added; sent messages queue after this turn.',
    'review.loading': 'Reading this turn’s changes…',
    'review.missingTitle': "This turn's changes are no longer available",
    'review.missingBody': "After DSH restarts or the session is unloaded, this turn's changes cannot be viewed or rolled back.",
    'review.summaryFailed': "Could not load this turn's changes",
    'review.refreshHint': 'Select “Refresh changes” to try again.',
    'review.diffFailed': 'Could not load the diff for this file. Select “Refresh changes” to try again.',
    'review.revertedStrip': 'Rolled back {what}',
    'review.commentAt': 'Comment · line {line}',
    'review.commentPlaceholder': 'e.g. validate on submit instead',
    'review.commentAdd': 'Add comment',
    'review.commentSave': 'Save',
    'review.commentCancel': 'Cancel',
    'review.commentEdit': 'Edit',
    'review.commentDelete': 'Delete',
    'review.selectLine': 'Select line {line}',
    'review.commentAria': 'Add comment on line {line}',
    'review.footerComments': '{n} comments',
    'review.toDraft': 'Add to input',
    'review.toDraftFailed': 'Could not add it to the input: a message is being sent. Try again shortly.',
    'review.send': 'Send message',
    'review.queueSend': 'Queue send',
    'review.sendFailed': 'Send failed: {reason}',
    'review.disconnected': 'the connection to DSH is down',
    'rp.title': 'Review',
    'rp.guide': 'View, stage and commit changes',
    'rp.scope.unstaged': 'Unstaged',
    'rp.scope.staged': 'Staged',
    'rp.scope.uncommitted': 'Uncommitted',
    'rp.scope.branch': 'Branch',
    'rp.scope.turn': 'Changes in turn {turn}',
    'rp.scope.aria': 'Scope: {scope}',
    'rp.menu.files': '{n} files',
    'rp.menu.compare': 'vs {base}',
    'rp.menu.unavailable': 'Unavailable',
    'rp.menu.readFailed': 'Read failed',
    'rp.menu.notGit': 'Not a Git repository',
    'rp.repo.aria': 'Repository: {name}',
    'rp.repo.all': 'All repositories',
    'rp.repo.noChanges': 'No changes',
    'rp.repo.unverified': 'Path not verified',
    'rp.repo.tooLarge': 'Git output too large',
    'rp.repo.failed': 'Git command failed',
    'rp.repo.unavailable': 'Could not read Git information for this repository. {reason}. Check the repository and retry.',
    'rp.files': '{n} files',
    'rp.filesTruncated': 'Showing {n} of {total} files',
    'rp.reviewedListed': '{viewed} / {total} listed files viewed',
    'rp.view': 'More view options',
    'rp.split': 'Show side by side',
    'rp.unified': 'Show in one column',
    'rp.wrapOn': 'Wrap long lines',
    'rp.wrapOff': 'Stop wrapping long lines',
    'rp.toggleSplit': 'Split view',
    'rp.toggleWrap': 'Line wrap',
    'rp.refresh': 'Refresh changes',
    'rp.reviewed': 'Viewed',
    'rp.reviewedAria': 'Mark {name} as viewed',
    'rp.reviewedProgress': '{viewed} / {total} viewed',
    'rp.branchAria': 'Branch: {branch}',
    'rp.ahead': '{n} commits ahead',
    'rp.behind': '{n} commits behind',
    'rp.push': 'Push',
    'rp.pushed': 'Pushed to {remote}',
    'rp.noRemoteBranch': 'No upstream branch',
    'rp.unborn': 'No commits yet',
    'rp.pathConflict': 'This file and directory change cannot be applied separately.',
    'rp.hiddenCopy': 'A local file at the original path is missing from the diff. You cannot stage or roll back this change.',
    'rp.turn.hunk-changed': 'The change covers different lines now. Review the diff again before rolling back.',
    'rp.turn.no-text-change': 'There are no text changes to roll back. Per-turn rollback cannot restore file names or permissions.',
    'rp.parentFile': 'A file has replaced the parent directory. This path is read-only.',
    'rp.stageAll': 'Stage all',
    'rp.revertAll': 'Roll back all…',
    'rp.unstageAll': 'Unstage all',
    'rp.commit': 'Commit…',
    'rp.createChangeRequest': 'Create change request',
    'rp.changeRequestPrompt': 'Create a change request for the changes of this Session',
    'rp.changeRequestSent': 'Message sent: create a change request for the changes of this Session',
    'rp.detached': 'Detached HEAD · {head}',
    'rp.detachedNote': 'Cannot commit on a detached HEAD. Create a branch first.',
    'rp.createBranch': 'Create branch here…',
    'rp.base': 'Base',
    'rp.base.aria': 'Base branch: {base}',
    'rp.base.search': 'Search branches',
    'rp.base.loading': 'Reading branches…',
    'rp.base.empty': 'No matching branches',
    'rp.base.local': 'Local branches',
    'rp.base.remote': 'Remote branches',
    'rp.base.default': 'Default',
    'rp.base.none': 'No base branch',
    'rp.base.note': 'Compared with the merge base of HEAD and the selected branch',
    'rp.includeUncommitted': 'Including uncommitted changes',
    'rp.branchInfo': 'Compared with the merge base of HEAD and {base}.',
    'rp.branchInfoWorktree': 'Compared with the merge base of HEAD and {base}, including uncommitted changes.',
    'rp.commits.all': 'All commits',
    'rp.commits.count': '{count} commits',
    'rp.commits.range': '{from}…{to}',
    'rp.commits.shiftHint': 'Hold Shift to select consecutive commits',
    'rp.commits.loading': 'Loading commits…',
    'rp.commits.failed': 'Could not load commits',
    'rp.commits.truncated': 'Only the latest {count} commits are listed',
    'rp.commits.aria': 'Commits shown: {commits}',
    'rp.time.now': 'just now',
    'rp.time.minutes': '{n} min ago',
    'rp.time.hours': '{n} h ago',
    'rp.time.days': '{n} d ago',
    'rp.time.months': '{n} mo ago',
    'rp.time.years': '{n} y ago',
    'rp.conflicts': '{n} files have conflicts. Resolve them before staging or committing.',
    'rp.notGit': 'This directory is not a Git repository. Changes of each turn can be viewed and rolled back; staging, committing and code review need a Git repository.',
    'rp.gitUnavailable': 'Git features are unavailable. Make sure Git is installed. You can still view and roll back per-turn changes.',
    'rp.loading': 'Reading changes…',
    'rp.loadFailed': 'The changes could not be read',
    'rp.retry': 'Retry',
    'rp.empty': 'No changes',
    'rp.emptyHint.staged': '{n} files are staged.',
    'rp.emptyHint.unstaged': '{n} files are unstaged.',
    'rp.emptyShow.staged': 'Show staged',
    'rp.emptyShow.unstaged': 'Show unstaged',
    'rp.untracked': 'Untracked',
    'rp.newFile': 'New file',
    'rp.deleted': 'Deleted',
    'rp.renamed': 'Renamed from {from}',
    'rp.conflict': 'Conflict',
    'rp.binary': 'Binary',
    'rp.binaryBody': 'Binary file; its changes cannot be shown.',
    'rp.tooLargeBody': 'This file is too large to show.',
    'rp.wholeFile.stage': 'The whole file can be staged or rolled back.',
    'rp.wholeFile.unstage': 'The whole file can be unstaged.',
    'rp.wholeFile.revert': 'The whole file can be rolled back.',
    'rp.stage': 'Stage',
    'rp.unstage': 'Unstage',
    'rp.revertFile': 'Roll back the whole file',
    'rp.moreActions': 'More actions for {name}',
    'rp.line': 'Line {line}',
    'rp.lines': 'Lines {start}–{end}',
    'rp.stageHunk': 'Stage this change',
    'rp.unstageHunk': 'Unstage this change',
    'rp.revertHunk': 'Roll back this change',
    'rp.addComment': 'Add comment',
    'rp.copy': 'Copy',
    'rp.copyHunk': 'Copy this change',
    'rp.reverted.hunk': 'Rolled back the {range} change in {path}',
    'rp.reverted.file': 'Rolled back {path}',
    'rp.reverted.all': 'Rolled back {n} files',
    'rp.undo': 'Undo',
    'rp.retainedOriginal': 'File updated. Check the original at {path} for edits saved during the operation.',
    'rp.revertCleanupFailed': 'File reverted. Temporary files could not be removed. Undo is still available.',
    'rp.checkRestoredFile': 'File restored. Check permissions and line endings before use. The snapshot may omit these details.',
    'rp.undoCleanupFailed': 'The file was restored. The revert record could not be removed. No further undo is needed.',
    'rp.revertAll.title': 'Roll back all unstaged changes?',
    'rp.revertAll.body': 'Unstaged changes in {n} files will be rolled back. Undo is available only in this window, before a reload, restart or backup expiry. Files and the staging area are checked before undo.',
    'rp.revertAll.untracked': 'Untracked {paths} will be moved to the Trash.',
    'rp.revertAll.confirm': 'Roll back {n} files',
    'rp.cancel': 'Cancel',
    'rp.close': 'Close',
    'rp.commit.title': 'Commit {n} files',
    'rp.commit.message': 'Commit message',
    'rp.commit.placeholder': 'Describe what this commit does',
    'rp.commit.generate': 'Generate',
    'rp.commit.unverified': 'Refresh changes to verify the repository and staging area.',
    'rp.commit.changed': 'The repository, branch or staging area has changed. Copy your message, close this dialog and review the changes again.',
    'rp.commit.reviewAgain': 'The staging area has changed. Review the changes again before generating a commit message.',
    'rp.commit.generating': 'Generating a commit message…',
    'rp.commit.stopGenerate': 'Stop generating',
    'rp.commit.stopping': 'Stopping generation…',
    'rp.commit.pollFailed': 'Could not check progress. Stop generation before trying again.',
    'rp.commit.stopFailed': 'Could not stop generation: {reason}',
    'rp.commit.generateFailed': 'Could not generate a commit message: {reason}',
    'rp.commit.generateCancelled': 'Generation stopped; the commit message is unchanged.',
    'rp.commit.push': 'Push after commit',
    'rp.commit.pushTarget': 'Pushes to {target}.',
    'rp.commit.setUpstream': 'Pushes to {target} and sets it as upstream.',
    'rp.commit.submit': 'Commit',
    'rp.commit.submitPush': 'Commit and push',
    'rp.commit.committing': 'Committing…',
    'rp.commit.done': 'Committed {sha}',
    'rp.commit.donePushed': 'Committed {sha} and pushed',
    'rp.commit.pushFailedAfter': 'Committed {sha}; the push did not finish: {reason}',
    'rp.commit.gitOutput': 'Last lines of Git output',
    'rp.err.commitFailed': 'Git commit failed',
    'rp.err.branchFailed': 'Could not create and switch to the new branch. Check the repository status.',
    'rp.err.gitFailed': 'The Git operation did not finish. Check the repository status.',
    'rp.branch.title': 'Create branch here',
    'rp.branch.name': 'Branch name',
    'rp.branch.note': 'Creates a branch at {head} and switches to it. Uncommitted changes stay in the working tree.',
    'rp.branch.create': 'Create branch',
    'rp.branch.created': 'Switched to the new branch {branch}',
    'rp.comment.selectOld': 'Select line {line} of the original file',
    'rp.comment.addOld': 'Add comment on line {line} of the original file',
    'rp.comment.atOld': 'Comment · line {line} of the original file',
    'rp.comment.unplaced': 'The diff changed. These comments keep their original locations.',
    'rp.err.stale': 'The changes have changed and were read again. Try once more.',
    'rp.err.running': 'The session is running; roll back after it finishes.',
    'rp.err.locked': 'Another Git operation is in progress. Try again shortly.',
    'rp.err.busy': 'The previous operation on this repository has not finished. Try again shortly.',
    'rp.err.conflict': 'Some files have conflicts. Resolve them before staging or committing.',
    'rp.err.notGit': 'This directory is not a Git repository.',
    'rp.err.noStaged': 'There are no staged changes.',
    'rp.err.detached': 'Cannot commit on a detached HEAD. Create a branch first.',
    'rp.err.hookFailed': 'A Git hook of the repository rejected the commit.',
    'rp.err.pushRejected': 'The remote rejected the push. When the remote has new commits, pull before pushing.',
    'rp.err.pushFailed': 'The push failed. Check the network connection, Git credentials and remote configuration, then try again.',
    'rp.err.invalidBranch': 'This branch name is not valid',
    'rp.err.branchExists': 'A branch with this name already exists',
    'rp.err.notFound': 'This item could not be found; it may have changed. The changes were read again.',
    'rp.err.tooLarge': 'These changes exceed the size limit and cannot be processed.',
    'rp.err.wholeFileOnly': 'Git may change content outside the selected lines. Apply the action to the whole file.',
    'rp.err.badPath': 'This path cannot be accessed safely (it may go through a linked directory). The request was refused.',
    'rp.err.badRequest': 'The request was not valid and was refused.',
    'rp.err.gitUnavailable': 'Git features are unavailable. Make sure Git is installed.',
    'rp.err.noReviewableFiles': 'No staged file information can be safely used to generate a commit message. Check the staged changes or write the message yourself.',
    'rp.err.forbidden': 'The connection to DSH was reset. Refresh and try again.',
    'rp.err.network': 'the connection to DSH is down',
    'rp.err.notLinear': 'These commits are not on one line of history',
    'rp.err.noModel': 'This session has no model selected, so no commit message can be generated.',
    'rp.err.generateUnavailable': 'Commit message generation is unavailable. Write the message yourself.',
    'rp.err.undoStale': 'The files, staging area or rollback backup no longer match the record. Check them and try again.',
    'rp.err.unknown': 'The operation did not finish ({code}).',
    'rp.what.file': 'the whole file',
    'rp.what.line': 'line {line}',
    'rp.what.lines': 'lines {start}–{end}',
    'rp.turn.running': 'The session is running. Roll back after it finishes.',
    'rp.turn.running-undo': 'The session is running. Undo after it finishes.',
    'rp.turn.summary-gone': "This turn's changes are no longer available. After DSH restarts, changes from earlier turns cannot be viewed or rolled back.",
    'rp.turn.file-index': "This file is not among this turn's changes. Refresh and try again.",
    'rp.turn.hunk-index': 'This change is not among the changes to the file. Refresh and try again.',
    'rp.turn.changes-read-failed': "Could not read this turn's changes: {reason}",
    'rp.turn.read-failed': 'Could not read {file}: {reason}',
    'rp.turn.not-utf8': '{file} is not valid UTF-8. Use an editor that supports the original encoding.',
    'rp.turn.unknown-encoding': 'The original encoding of {file} is unknown. Writing the text could corrupt it. Restore the file from a backup.',
    'rp.turn.mixed-endings': '{file} or the diff contains mixed line endings or a lone carriage return. Check the line endings in your editor and edit the file manually.',
    'rp.turn.content-filter': 'Git may have transformed the contents of {file}. Check the Git attributes and restore the file manually.',
    'rp.turn.was-symlink': '{file} was a symbolic link. Check its target and restore the link manually.',
    'rp.turn.unknown-type': 'Could not verify that {file} was a regular file. Restore it from version control or a backup.',
    'rp.turn.snapshot-mismatch': 'The snapshot of {file} differs from the diff for this turn. Check the version and restore it manually.',
    'rp.turn.unsafe-path': 'Could not verify that {file} is still a regular file at its original path. Check the file type and parent folder.',
    'rp.turn.unconfirmed-creation': 'Could not verify that this turn created {file}. The file is unchanged. Review it before removing it manually.',
    'rp.turn.binary': 'Changes to a binary file cannot be shown or rolled back.',
    'rp.turn.oversized': 'This file is over the size limit, so its changes cannot be shown or rolled back.',
    'rp.turn.cancelled': 'The request was cancelled',
    'rp.turn.turn-unavailable': 'Could not check what {file} contained at the end of this turn. Use the turn diff to edit the file manually.',
    'rp.turn.conflict-changed-file': '{file} changed after this turn. Use the turn diff to edit the file manually.',
    'rp.turn.record-save-failed': 'Could not save the rollback record: {reason}',
    'rp.turn.revert-write-failed': 'Could not write {file} while rolling back: {reason}',
    'rp.turn.revert-held': 'Could not write {file} while rolling back: the file changed. The original is kept at {held}',
    'rp.turn.no-record': 'This rollback record could not be found.',
    'rp.turn.record-changed': 'The rollback record changed. Reload and try again.',
    'rp.turn.undo-modified': 'Cannot undo the rollback because {file} has changed. Use the turn diff to reapply the changes manually.',
    'rp.turn.undo-write-failed': 'Could not write {file} while undoing the rollback: {reason}',
    'rp.turn.undo-held': 'Could not write {file} while undoing the rollback: the file changed. The original is kept at {held}',
    'rp.turn.invalid-request': 'The request was not valid and was refused.',
    'rp.turn.error': 'Could not process the request. Try again.',
  }

  // ---- src/client/review-panel-model.js ----
  /** 审阅面板的 Git 范围、操作、评论消息、相对时间和选提交。不碰 DOM 和网络。 */

  /** 审阅标签的 kind（右侧栏新标签页按它分组）和类型 id。 */
  const REVIEW_PANEL_KIND = 'wbreview'
  const REVIEW_PANEL_TAB_ID = 'dsh-workbench-review-panel'
  /** 一个会话一个审阅标签：地址里只有会话 id，入口要的范围走 navigation.params。 */
  const REVIEW_PANEL_PREFIX = 'dsh-resource://wbreview/session/'
  /** 四种 Git 范围，顺序就是范围菜单的顺序。 */
  const GIT_SCOPES = ['unstaged', 'staged', 'uncommitted', 'branch']

  /**
   * 一个会话的审阅标签地址。
   * @param {string} sessionId 会话 id。
   * @returns {string} `dsh-resource://wbreview/session/…`。
   */
  function reviewPanelAddress(sessionId) {
    return `${REVIEW_PANEL_PREFIX}${encodeURIComponent(sessionId)}`
  }

  /**
   * 读出审阅标签地址里的会话 id。
   * @param {string} address 资源地址。
   * @returns {string | undefined} 会话 id；不是这个地址时 undefined。
   */
  function parseReviewPanelAddress(address) {
    if (typeof address !== 'string' || !address.startsWith(REVIEW_PANEL_PREFIX)) return undefined
    const rest = address.slice(REVIEW_PANEL_PREFIX.length)
    if (rest === '' || rest.includes('/')) return undefined
    try {
      return decodeURIComponent(rest)
    } catch {
      // 百分号序列坏了：不是 reviewPanelAddress 拼出来的地址。
      return undefined
    }
  }

  const rpIsIndex = value => Number.isSafeInteger(value) && value >= 0

  /**
   * 入口带来的 navigation.params 整理成面板认得的样子；不合法的项丢掉。
   * @param {unknown} params 打开标签时给的 params：`scope`（unstaged、staged、uncommitted、branch、turn）、
   *   轮次的 `seq` 和 `turn`、分支的 `base` 和 `includeUncommitted`、官方卡片点的文件 `index`。
   * @returns {{scope?: object, index?: number}} 入口要的范围和文件下标。
   */
  function reviewEntryOf(params) {
    const entry = {}
    if (params === null || typeof params !== 'object') return entry
    const { scope } = params
    if (scope === 'unstaged' || scope === 'staged' || scope === 'uncommitted') entry.scope = { kind: scope }
    else if (scope === 'branch') {
      entry.scope = { kind: 'branch', base: typeof params.base === 'string' && params.base !== '' ? params.base : null, includeUncommitted: params.includeUncommitted === true }
    } else if (scope === 'turn' && rpIsIndex(params.seq) && Number.isSafeInteger(params.turn) && params.turn >= 1) {
      entry.scope = { kind: 'turn', seq: params.seq, turn: params.turn }
    }
    if (entry.scope !== undefined && rpIsIndex(params.index)) entry.index = params.index
    return entry
  }

  /**
   * 范围的键：评论、已审阅和撤销按它分开存。分支范围连基准、选的提交和是否含未提交的修改一起算。
   * @param {object} scope 范围。
   * @returns {string} 键。
   */
  function scopeKey(scope) {
    if (scope.kind === 'turn') return `turn:${scope.seq}`
    if (scope.kind !== 'branch') return scope.kind
    return ['branch', scope.base ?? '', scope.from ?? '', scope.to ?? '', scope.includeUncommitted === true ? 'w' : ''].join(':')
  }

  /**
   * 有改动的轮次：官方 deliverables 记在每轮 data 里的 `changes.seq`（来自 workspace/changes 事件），最近的在上面。
   * @param {Map<string, object> | undefined} turns 对话快照的 timeline.turns。
   * @returns {{turn: number, seq: number}[]} 轮次和改动事件的序号。
   */
  function turnEntriesOf(turns) {
    if (!(turns instanceof Map)) return []
    const entries = []
    for (const turn of turns.values()) {
      const seq = turn?.data?.get?.('deliverables')?.changes?.seq
      if (Number.isSafeInteger(turn?.turn) && rpIsIndex(seq)) entries.push({ turn: turn.turn, seq })
    }
    return entries.sort((a, b) => b.turn - a.turn)
  }

  /**
   * 范围菜单的项：四种 Git 范围带文件数（分支写对比的基准），隔一条线，再是有改动的轮次。
   * 不是 Git 仓库时 Git 范围不能选，原因是 not-git。
   * @param {{repo: object | undefined, base: string | null, turns: {turn: number, seq: number}[], turnFiles: Map<number, {count:number,total?:number} | null | 'error'>}} input
   *   repo 是宿主 status 里的仓库；base 是分支范围现在的基准；turnFiles 是各轮的已列数和总数，null 表示已不存在，error 表示暂时读不到。
   * @returns {object[]} 菜单项。
   */
  function scopeMenuEntries({ repo, base, turns, turnFiles }) {
    const git = repo?.kind === 'git'
    const disabled = git ? { disabled: false } : { disabled: true, reason: repo?.kind === 'unavailable' ? 'unavailable' : 'not-git' }
    const entries = GIT_SCOPES.map(id => (id === 'branch'
      ? { id, scope: { kind: 'branch' }, base: git ? base : null, ...disabled }
      : { id, scope: { kind: id }, count: git ? repo.counts[id] : undefined, ...disabled }))
    if (turns.length === 0) return entries
    entries.push({ id: 'sep', separator: true })
    for (const { turn, seq } of turns) {
      const files = turnFiles.get(seq)
      const unavailable = files === null || files === 'error'
      entries.push({ id: `turn:${seq}`, scope: { kind: 'turn', seq, turn }, turn, count: files?.count, total: files?.total, unavailable, disabled: unavailable })
    }
    return entries
  }

  const RP_ENABLED = { disabled: false }
  const rpBlocked = reason => ({ disabled: true, reason })

  /**
   * 整个范围的操作（分支那一栏右边的按钮）。返回的对象只含这个范围有的操作；不能做时带原因。
   * 会话进行中只拦回退；有冲突时整个范围都不能暂存、回退和提交（宿主也这样拒绝）；游离的 HEAD 不能提交。
   * @param {{scope: object, repo: object, diff: {files: object[]} | undefined, running: boolean}} input 范围、仓库状态、差异、会话是否进行中。
   * @returns {{stageAll?: object, revertAll?: object, unstageAll?: object, commit?: object, createChangeRequest?: object}} 操作和是否可用。
   */
  function scopeActions({ scope, repo, diff, running }) {
    const empty = (diff?.files ?? []).every(file => file.status === 'conflict')
    const conflict = (repo?.conflicts ?? 0) > 0
    const blockedPath = (diff?.files ?? []).some(file => file.readOnlyReason || file.unavailable)
    const gate = (...reasons) => {
      const reason = reasons.find(([when]) => when)?.[1]
      return reason === undefined ? RP_ENABLED : rpBlocked(reason)
    }
    if (scope.kind === 'unstaged') {
      return {
        stageAll: gate([conflict, 'conflict'], [empty, 'empty'], [blockedPath, 'bad-path']),
        revertAll: gate([conflict, 'conflict'], [empty, 'empty'], [blockedPath, 'bad-path'], [running, 'running']),
      }
    }
    if (scope.kind === 'staged') {
      return {
        unstageAll: gate([conflict, 'conflict'], [empty, 'empty'], [blockedPath, 'bad-path']),
        commit: gate([repo?.detached === true, 'detached'], [conflict, 'conflict'], [empty, 'empty']),
      }
    }
    if (scope.kind === 'branch') return { createChangeRequest: gate([empty, 'empty']) }
    return {}
  }

  /**
   * 一个文件头上的操作：冲突中的文件只剩「更多操作」里的打开和复制路径。
   * @param {{scope: object, file: object, running: boolean}} input 范围、文件、会话是否进行中。
   * @returns {{stage?: object, unstage?: object, revert?: object, reviewed?: boolean}} 操作和是否可用。
   */
  function fileActions({ scope, file, running }) {
    if (file.unavailable || file.readOnlyReason || file.status === 'conflict') return {}
    const revert = running ? rpBlocked('running') : RP_ENABLED
    if (scope.kind === 'unstaged' || scope.kind === 'uncommitted') return { stage: RP_ENABLED, revert }
    if (scope.kind === 'staged') return { unstage: RP_ENABLED }
    if (scope.kind === 'branch') return { reviewed: true }
    if (scope.kind === 'turn') {
      if (file.binary || file.tooLarge || file.noTextChange || !Array.isArray(file.hunks)) return { reviewed: true }
      return { revert, reviewed: true }
    }
    return {}
  }

  /**
   * 一处改动上的操作。「未提交」不按块操作（一处可能一半已暂存）；分支只看。
   * @param {{scope: object, file: object, running: boolean}} input 范围、文件、会话是否进行中。
   * @returns {{stage?: object, unstage?: object, revert?: object}} 操作和是否可用。
   */
  function hunkActions({ scope, file, running }) {
    if (file.contentFilter || file.typeChanged || file.unavailable || file.readOnlyReason || file.status === 'conflict') return {}
    const revert = running ? rpBlocked('running') : RP_ENABLED
    if (scope.kind === 'unstaged') return { stage: RP_ENABLED, revert }
    if (scope.kind === 'staged') return { unstage: RP_ENABLED }
    if (scope.kind === 'turn') return { revert }
    return {}
  }

  /**
   * 全部回退的确认框要说的：回退几个文件、哪几个未跟踪的文件移到废纸篓。冲突中的文件宿主不回退，不算。
   * @param {object[]} files 未暂存范围的文件。
   * @returns {{count: number, untracked: string[]}} 文件数和未跟踪文件的路径。
   */
  function revertAllSummary(files) {
    const list = files.filter(file => file.status !== 'conflict')
    return { count: list.length, untracked: list.filter(file => file.status === 'untracked').map(file => file.path) }
  }

  /** 错误码 → 文案键。同一个码在几个动作里说法不同的，按动作或 detail 分开。 */
  const RP_ERROR_KEYS = {
    stale: 'rp.err.stale',
    running: 'rp.err.running',
    locked: 'rp.err.locked',
    busy: 'rp.err.busy',
    conflict: 'rp.err.conflict',
    'not-git': 'rp.err.notGit',
    'no-staged': 'rp.err.noStaged',
    detached: 'rp.err.detached',
    'hook-failed': 'rp.err.hookFailed',
    'commit-failed': 'rp.err.commitFailed',
    'branch-failed': 'rp.err.branchFailed',
    'git-failed': 'rp.err.gitFailed',
    'push-rejected': 'rp.err.pushRejected',
    'push-failed': 'rp.err.pushFailed',
    'invalid-branch-name': 'rp.err.invalidBranch',
    'not-found': 'rp.err.notFound',
    'too-large': 'rp.err.tooLarge',
    'whole-file-only': 'rp.err.wholeFileOnly',
    'bad-path': 'rp.err.badPath',
    'bad-request': 'rp.err.badRequest',
    'git-unavailable': 'rp.err.gitUnavailable',
    'no-reviewable-files': 'rp.err.noReviewableFiles',
    forbidden: 'rp.err.forbidden',
    network: 'rp.err.network',
  }

  /**
   * 宿主回的错误码对哪句文案（加上宿主补的 bad-path、bad-request、git-unavailable、no-reviewable-files，
   * 和网页自己的 network）。
   * @param {string} code 错误码。
   * @param {string} [action] 出错的动作：commits（读选中提交的差异）、create-branch、generate-message、undo 等。
   * @param {string} [detail] 宿主给的 detail（只用来分辨同一个码的几种情况）。
   * @returns {string} 文案键。
   */
  function reviewErrorKey(code, action, detail) {
    if (code === 'conflict' && action === 'commits') return 'rp.err.notLinear'
    if (code === 'conflict' && action === 'create-branch') return 'rp.err.branchExists'
    if (code === 'not-found' && action === 'generate-message') return detail === 'no-model' ? 'rp.err.noModel' : 'rp.err.generateUnavailable'
    if (code === 'stale' && action === 'undo') return 'rp.err.undoStale'
    return Object.hasOwn(RP_ERROR_KEYS, code) ? RP_ERROR_KEYS[code] : 'rp.err.unknown'
  }

  /**
   * 改动审阅回退、撤销失败时的一句话。宿主回的是错误码和参数（lib/review/service.js），这里按界面语言取字。
   * @param {Function} t 界面词典。
   * @param {{code: string, params?: object}} failure 错误码和参数。
   * @returns {string} 显示的文字；连不上时说连接断了，没见过的码把码写进去。
   */
  function turnFailureText(t, { code, params = {} }) {
    if (code === 'network') return t('review.disconnected')
    const key = `rp.turn.${code}`
    if (!Object.hasOwn(REVIEW_PANEL_ZH, key)) return t('rp.err.unknown', { code })
    return t(key, params)
  }

  /**
   * 一条回退指代的是什么。没记行区间的记录显示存下的说法。
   * @param {Function} t 界面词典。
   * @param {{description: string, range?: {start: number, end: number} | null}} revert state 路由回答的一条回退。
   * @returns {string} 「整个文件」「第 3–7 行这一处」这样的说法。
   */
  function revertWhat(t, { description, range }) {
    if (range === undefined) return description
    if (range === null) return t('rp.what.file')
    return range.start === range.end ? t('rp.what.line', { line: range.start }) : t('rp.what.lines', range)
  }

  /**
   * Git 范围的评论拼成一条消息，跟着界面语言：开头说是哪个范围的改动，评论按文件和行号排好，每条带那一行的原文。
   * @param {{locale?: 'zh' | 'en', scopeText: string, scopeRef?: {scope: object, branch: string | null}, comments: {scopeText?: string, scopeRef?: {scope: object, branch: string | null}, display: string, line: number, side?: string, detached?: boolean, snippet: string, text: string}[]}} input
   *   评论保留添加时的比较范围；scopeText 和 scopeRef 是现在显示的范围。没带 scopeRef、范围又不是现在这个的评论，开头用它记下的说法。
   * @returns {string | undefined} 消息全文；没有评论时 undefined，调用方不该发。
   */
  function composeScopeMessage({ locale, scopeText, scopeRef, comments }) {
    if (comments.length === 0) return undefined
    const byScope = new Map()
    for (const comment of comments) {
      const scope = comment.scopeText ?? scopeText
      if (!byScope.has(scope)) byScope.set(scope, [])
      byScope.get(scope).push(comment)
    }
    return [...byScope].map(([scope, items]) => {
      const ref = items.find(item => item.scopeRef !== undefined)?.scopeRef ?? (scope === scopeText ? scopeRef : undefined)
      const name = ref === undefined ? scope : scopeMessageText(ref.scope, ref.branch, locale)
      return `${reviewMessageCopy(locale).scopeHeader(name, items.length)}\n\n${reviewCommentEntries(items, locale)}`
    }).join('\n\n')
  }

  /**
   * 消息开头说的是哪个范围的改动。评论也记下中文的这个说法，换了范围靠它认；那一份不随界面语言变，否则切换语言后评论会从原来的行上脱开。
   * @param {object} scope Git 范围。
   * @param {string | null} branch 当前分支名；游离的 HEAD 时 null。
   * @param {'zh' | 'en'} [locale] 界面语言。
   * @returns {string} 「未暂存的改动」「分支 feat/x 相对 main 的改动」「分支 feat/x 上提交 a1b2c3d 的改动」这样的说法。
   */
  function scopeMessageText(scope, branch, locale) {
    const copy = reviewMessageCopy(locale)
    if (Object.hasOwn(copy.scopes, scope.kind)) return copy.scopes[scope.kind]
    const where = branch === null ? 'HEAD' : copy.branch(branch)
    if (scope.from !== undefined && scope.to !== undefined) {
      const short = sha => sha.slice(0, 7)
      return scope.from === scope.to ? copy.commit(where, short(scope.from)) : copy.commits(where, `${short(scope.from)}…${short(scope.to)}`)
    }
    return (scope.includeUncommitted === true ? copy.baseWorktree : copy.base)(where, scope.base)
  }

  const RP_MINUTE = 60_000
  const RP_HOUR = 60 * RP_MINUTE
  const RP_DAY = 24 * RP_HOUR

  /**
   * 提交时间的相对说法，单位照官方「变更」页（time.now、minutes、hours、days、months、years）。
   * @param {string} iso 提交时间（ISO 8601）。
   * @param {number} now 现在的毫秒数。
   * @returns {{unit: 'now' | 'minutes' | 'hours' | 'days' | 'months' | 'years', n: number} | undefined} 单位和数；读不出时间时 undefined。
   */
  function reviewAgo(iso, now) {
    const at = Date.parse(iso)
    if (!Number.isFinite(at)) return undefined
    const span = Math.max(0, now - at)
    if (span < RP_MINUTE) return { unit: 'now', n: 0 }
    if (span < RP_HOUR) return { unit: 'minutes', n: Math.floor(span / RP_MINUTE) }
    if (span < RP_DAY) return { unit: 'hours', n: Math.floor(span / RP_HOUR) }
    const days = Math.floor(span / RP_DAY)
    if (days < 30) return { unit: 'days', n: days }
    if (days < 365) return { unit: 'months', n: Math.floor(days / 30) }
    return { unit: 'years', n: Math.floor(days / 365) }
  }

  /**
   * 选提交（照官方「变更」页）：点一个只看这一个；按住 Shift 再点，和已选的那一段的起点连成一段；点「全部提交」（sha 为 null）回到全部。
   * from 是这一段里最早的提交，to 是最新的。是否在同一条提交链上由宿主核对。
   * @param {{sha: string}[]} commits 分支上的提交，新的在前（宿主 commits 的顺序）。
   * @param {{from: string, to: string} | undefined} current 现在选的。
   * @param {string | null} sha 点的提交；null 是「全部提交」。
   * @param {boolean} shift 是否按住 Shift。
   * @returns {{from: string, to: string} | undefined} 新的选择；undefined 是全部提交。
   */
  function commitSelection(commits, current, sha, shift) {
    const at = sha === null ? -1 : commits.findIndex(commit => commit.sha === sha)
    if (at < 0) return undefined
    const from = shift && current !== undefined ? commits.findIndex(commit => commit.sha === current.from) : -1
    const to = shift && current !== undefined ? commits.findIndex(commit => commit.sha === current.to) : -1
    if (from < 0 || to < 0) return { from: sha, to: sha }
    // 下标大的更早：新的一段从三个点里最早的到最新的。
    const oldest = Math.max(from, at)
    const newest = Math.min(to, at)
    return { from: commits[oldest].sha, to: commits[newest].sha }
  }

  /**
   * 路径拆成目录（带末尾的 /）和文件名，文件头上目录用浅色。
   * @param {string} path 仓库内的相对路径。
   * @returns {{dir: string, name: string}} 目录和文件名。
   */
  function splitPath(path) {
    const at = path.lastIndexOf('/')
    return at < 0 ? { dir: '', name: path } : { dir: path.slice(0, at + 1), name: path.slice(at + 1) }
  }

  // ---- src/client/review-panel.js ----
  /**
   * 右侧栏的代码评审标签按会话打开，导航参数指定范围和文件。
   * 官方改动卡片和新标签页转到该会话的标签，会话菜单直接打开它。
   * Git 范围使用 git-review，逐轮比较从 DSH 读取，回退和撤销使用 review 路由。
   * 切换范围、手动刷新及写入后重新读取，隐藏时的轮末刷新延后到标签可见时。
   */

  const REVIEW_PANEL_INJECT = ['sidebarRight', 'sidebarRightTabs', 'resources', 'contextMenus', 'uiConversation', 'uiWorkspace', 'sessions']

  const RP_ROUTE = 'api/dsh-workbench.git-review'
  const RP_TOKEN_HEADER = 'x-dsh-workbench-git-review'
  /** 生成提交信息时查作业状态的间隔：宿主只回答 GET 查询，生成期间才查，停了或完成就不查。 */
  const RP_GENERATE_POLL_MS = 500
  /** 右键菜单项和「更多操作」项的图标键（contextMenu.icon 槽位，applyReview 里注册）。 */
  const RP_ICON = { panel: 'dwb-rp-panel', stage: 'dwb-rp-stage', unstage: 'dwb-rp-unstage', revert: 'dwb-rp-revert', comment: 'dwb-rp-comment', copy: 'dwb-rp-copy', copyHunk: 'dwb-rp-copy-hunk' }
  /** 接管官方「第 N 轮改动」地址的类型 id（沿用改动审阅原来的 id）。 */
  const RP_TURN_TAB_ID = 'dsh-workbench-review'
  /** 回退后能撤销的记录：会话 id → 记录（最新的在前），窗口里攒着，标签关了再开还在。 */
  const rpUndos = new Map()
  /** 每个审阅面板一个编号，放进右键菜单的值里，菜单只给打开它的那个面板加项。 */
  let rpPanelSeq = 0

  /**
   * 读审阅宿主的 GET 路由。
   * @param {Record<string, string>} params 查询参数。
   * @returns {Promise<object>} 宿主的回答；失败时 `{ ok: false, code, detail? }`，连不上是 network。
   */
  async function rpGet(params, signal) {
    try {
      const { status, ok, body } = await fetchJson(`${RP_ROUTE}?${new URLSearchParams(params)}`, signal)
      if (ok && body?.ok === true) return body
      return { ok: false, code: typeof body?.code === 'string' ? body.code : `http-${status}`, detail: body?.detail }
    } catch {
      // fetch 本身被拒：和 DSH 的连接断了。
      return { ok: false, code: 'network' }
    }
  }

  /**
   * 调审阅宿主的 POST 路由：正文是 JSON，带令牌头。
   * @param {string} token GET status 给的令牌。
   * @param {object} body 请求正文（action 和它的字段）。
   * @returns {Promise<object>} 宿主的回答；失败时 `{ ok: false, code, detail? }`。
   */
  async function rpPost(token, body) {
    try {
      const response = await fetch(RP_ROUTE, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json', [RP_TOKEN_HEADER]: token },
        body: JSON.stringify(body),
      })
      let value
      try {
        value = await response.json()
      } catch {
        // 回答不是 JSON（被别的中间层拦了）：按状态码报。
        value = undefined
      }
      if (response.ok && value?.ok === true) return value
      return { ok: false, status: response.status, code: typeof value?.code === 'string' ? value.code : `http-${response.status}`, detail: value?.detail }
    } catch {
      // fetch 本身被拒：和 DSH 的连接断了。
      return { ok: false, code: 'network' }
    }
  }

  /**
   * 调改动审阅的回退或撤销路由（照 lib/review/routes.js 的坐标）。
   * @param {string} path 路由（api/dsh-workbench.review.revert 或 .undo）。
   * @param {{sessionId: string, seq: number, fileIndex: number, hunkIndex: number | null}} coordinate 回退的坐标。
   * @returns {Promise<object>} 成功时 `{ ok: true, cleanupFailed?, recoveryPath?, checkRestoredFile? }`；失败时 `{ ok: false, code, params? }`，连不上是 network。
   */
  async function rpTurnPost(path, coordinate) {
    try {
      const response = await fetch(path, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(coordinate),
      })
      let body
      try {
        body = await response.json()
      } catch {
        // 回答不是 JSON（被别的中间层拦了）：按状态码报。
        body = undefined
      }
      if (response.ok && body?.ok === true) return body
      return { ok: false, code: typeof body?.code === 'string' ? body.code : `http-${response.status}`, params: body?.params }
    } catch {
      // fetch 本身被拒：和 DSH 的连接断了。
      return { ok: false, code: 'network' }
    }
  }

  /** DSH 的界面语言，发进对话的消息按它写；和宿主端（lib/preset-locale.js）一样，中文以外用英文。 */
  const rpLocale = app => ((app.ctx.locale?.getSnapshot().active ?? 'zh').startsWith('zh') ? 'zh' : 'en')

  /** 浏览器的 localStorage（测试环境和隐私模式里可能拿不到）。 */
  function rpStorage() {
    try {
      return globalThis.localStorage
    } catch {
      // 读 localStorage 会抛（隐私模式、被禁用）：已审阅只在这一次打开里记着。
      return undefined
    }
  }

  /** 范围的名字：Git 范围照官方「变更」页，轮次写「第 N 轮改动」。 */
  function rpScopeName(t, scope) {
    return scope.kind === 'turn' ? t('rp.scope.turn', { turn: scope.turn }) : t(`rp.scope.${scope.kind}`)
  }

  /** 错误码的一句话；没见过的码把码写进去。 */
  function rpErrorText(t, failure, action) {
    const key = reviewErrorKey(failure.code, action, failure.detail)
    return key === 'rp.err.unknown' ? t(key, { code: failure.code }) : t(key)
  }

  /** 宿主 Git 差异的行转成显示行（和 hunkRows 的结果一样：加的行只有新行号，删的行只有旧行号）。 */
  function rpGitRows(hunk) {
    return hunk.lines.map(line => (line.kind === 'add' ? { old: undefined, cur: line.new, text: line.text }
      : line.kind === 'delete' ? { old: line.old, cur: undefined, text: line.text }
        : { old: line.old, cur: line.new, text: line.text }))
  }

  /** 一处改动的行区间（右栏行号；整段删掉时用左栏）。 */
  function rpHunkRange(t, hunk) {
    const range = hunk.newLines > 0 ? { start: hunk.newStart, end: hunk.newStart + hunk.newLines - 1 } : { start: hunk.oldStart, end: hunk.oldStart + hunk.oldLines - 1 }
    return range.start === range.end ? t('rp.line', { line: range.start }) : t('rp.lines', range)
  }

  /** 一处改动拼成统一差异格式的文字（「复制这一处的改动」）。 */
  function rpHunkText(hunk) {
    const line = row => (row.old === undefined ? `+${row.text}` : row.cur === undefined ? `-${row.text}` : ` ${row.text}`)
    return [`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`, ...hunk.rows.map(line)].join('\n')
  }

  // dsh-ui-guard: DSH 没有改动对比图标（文件上一个加号一个减号），审阅的入口用它
  function RpDiffIcon({ size = 16, ...rest }) {
    return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, ...rest },
      h('path', { d: 'M3.5 2.5C3.5 1.95 3.95 1.5 4.5 1.5H9.5L12.5 4.5V13.5C12.5 14.05 12.05 14.5 11.5 14.5H4.5C3.95 14.5 3.5 14.05 3.5 13.5Z' }),
      h('path', { d: 'M8 5V9M6 7H10M6 11.5H10' }))
  }

  // dsh-ui-guard: DSH 没有减号图标，取消暂存用它（暂存用 DSH 的加号）
  function RpMinusIcon({ size = 16, ...rest }) {
    return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1, strokeLinecap: 'round', 'aria-hidden': true, ...rest },
      h('path', { d: 'M3.5 8H12.5' }))
  }

  // dsh-ui-guard: DSH 没有回退图标（向回转的箭头），回退这一处、回退整个文件用它
  function RpRevertIcon({ size = 16, ...rest }) {
    return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, ...rest },
      h('path', { d: 'M4 6.5H10C11.93 6.5 13.5 8.07 13.5 10C13.5 11.93 11.93 13.5 10 13.5H7' }),
      h('path', { d: 'M6.5 4L4 6.5L6.5 9' }))
  }

  /** 增删行数（绿、红，等宽字）。 */
  function RpCounts({ added, deleted }) {
    return h('span', { className: 'dwb-rp-cnt' },
      added > 0 ? h('span', { className: 'dwb-rp-add' }, `+${added}`) : null,
      deleted > 0 ? h('span', { className: 'dwb-rp-del' }, `−${deleted}`) : null)
  }

  /**
   * 打开一个会话的审阅标签：已经开着就聚焦它，换到 params 要的范围。
   * @param {object} ctx 客户端上下文（要 sidebarRight）。
   * @param {string} sessionId 会话 id。
   * @param {object} params 入口参数（reviewEntryOf 认的字段）。
   * @returns {void}
   */
  function openReviewPanel(ctx, sessionId, params) {
    ctx.sidebarRight.openResource(reviewPanelAddress(sessionId), { params })
  }

  /** 官方轮次和新标签页入口都换成当前会话的审阅标签。 */
  function ReviewPanelTab(props) {
    const { app, sessionId, useTabInfo } = props
    const { tab } = useTabInfo()
    const targetSession = parseReviewPanelAddress(tab.contentId)
    const own = targetSession === sessionId
    useEffect(() => {
      if (own || tab.visible === false) return
      const turn = parseReviewAddress(tab.contentId)
      const owner = targetSession ?? turn?.sessionId
      if (owner !== undefined && owner !== sessionId) {
        tab.actions.close()
        return
      }
      const params = tab.navigation?.params
      const index = navigatedFileIndex(params)
      let next = { scope: 'unstaged', ...(params !== null && typeof params === 'object' ? params : {}) }
      if (turn !== undefined) {
        next = { scope: 'turn', seq: turn.seq, turn: turn.turn, ...(index === undefined ? {} : { index }) }
      }
      tab.actions.openResource(reviewPanelAddress(sessionId), { replaceTab: true, params: next })
      // rc.5 聚焦已有标签时会保留原标签，由原标签自己关闭。
      tab.actions.close()
    }, [own, sessionId, tab.visible, tab.contentId, tab.navigation?.revision])
    return own ? h(ReviewPanel, props) : null
  }

  /** 对话快照里有改动的轮次（官方 deliverables 记的 workspace/changes 序号）。只比较轮次/序号列表，避免流式每帧触发整个审阅面板重渲染。 */
  function useRpTurns(app, sessionId) {
    const store = useMemo(() => {
      const binding = app.ctx.sessions?.binding?.(sessionId)
      return binding === undefined ? undefined : app.ctx.uiConversation?.binding?.(binding)?.target?.('chat')
    }, [sessionId])
    const cache = useRef({ turns: undefined, key: '', entries: [] })
    const subscribe = useCallback(listener => (store === undefined ? () => {} : store.subscribe(listener)), [store])
    const getSnapshot = useCallback(() => {
      const turns = store?.getSnapshot()?.timeline?.turns
      if (turns === cache.current.turns) return cache.current.entries
      const next = turnEntriesOf(turns)
      const key = next.map(item => `${item.turn}:${item.seq}`).join(',')
      cache.current.turns = turns
      if (key !== cache.current.key) {
        cache.current.key = key
        cache.current.entries = next
      }
      return cache.current.entries
    }, [store])
    return React.useSyncExternalStore(subscribe, getSnapshot)
  }

  /** 同一批轮次摘要和文件差异最多同时读四项。切换范围后不再派发队列中的旧请求。 */
  function rpReadBatch() {
    const controller = new AbortController()
    const { signal } = controller
    const pending = new Set(), queue = []
    let active = 0
    const next = () => {
      if (signal.aborted || active >= 4 || !queue.length) return
      const [key, read] = queue.shift()
      active++
      void read(signal).finally(() => {
        pending.delete(key)
        active--
        next()
      })
    }
    return {
      signal,
      abort() { controller.abort(); queue.length = 0 },
      enqueue(key, read) {
        if (signal.aborted || pending.has(key)) return
        pending.add(key)
        queue.push([key, read])
        next()
      },
    }
  }

  function rpSelectedRepo(repos, choice) {
    if (!choice) return repos.find(item => item.kind === 'git') ?? repos[0]
    return repos.find(item => item.id === choice.id)
      ?? { id: choice.id, name: choice.name, root: choice.root, kind: 'unavailable', error: 'bad-path' }
  }

  /** 只有 404 表示记录不存在。连接中断、其他错误和不完整的响应都可以刷新重读。 */
  async function rpTurnRead(path, signal, valid) {
    const result = await fetchJson(path, signal).catch(() => undefined)
    if (result?.status === 404) return 'missing'
    return result?.ok && valid(result.body) ? result.body : 'error'
  }

  const rpTurnSummaryValid = body => Array.isArray(body?.files)
    && body.files.every(file => typeof file?.path === 'string' && typeof file.display === 'string')

  const rpTurnDiffValid = body => body?.kind === 'binary' || body?.kind === 'oversized'
    || (body?.kind === 'text' && typeof body.before === 'boolean' && typeof body.after === 'boolean'
      && Array.isArray(body.hunks) && body.hunks.every(hunk => Number.isSafeInteger(hunk?.oldStart)
        && Number.isSafeInteger(hunk.newStart) && Array.isArray(hunk.lines) && hunk.lines.every(line => typeof line === 'string')))

  /** 管理当前查看的仓库、范围、差异和操作状态。 */
  function ReviewPanel(props) {
    const { app, sessionId, useTabInfo, useSessionStatus, inputActions } = props
    const t = app.t
    const { tab } = useTabInfo()
    const sessionRunning = useSessionStatus(map => map.get(sessionId))?.running === true
    const panelId = useMemo(() => `rp${++rpPanelSeq}`, [])
    const turns = useRpTurns(app, sessionId)
    const tokenRef = useRef(undefined)
    const reads = useRef(undefined)
    const writing = useRef(false)
    const [host, setHost] = useState({ phase: 'loading' })
    const [view, setView] = useState({ scope: { kind: 'unstaged' }, repoChoice: undefined })
    const activeView = useRef(view)
    const { scope, repoChoice } = view
    const [loadedDiff, setDiff] = useState({ phase: 'idle' })
    const [loadedBranches, setBranches] = useState(undefined)
    const [loadedCommits, setCommits] = useState(undefined)
    const [turnData, setTurnData] = useState(undefined)
    const turnFiles = useMemo(() => new Map(), [sessionId])
    const [notice, setNotice] = useState(undefined)
    const [dialog, setDialog] = useState(undefined)
    const [split, setSplit] = useState(false)
    const [wrap, setWrap] = useState(false)
    const [busy, setBusy] = useState(false)
    const [undos, setUndos] = useState(() => rpUndos.get(sessionId) ?? [])
    const [reveal, setReveal] = useState(undefined)
    const [openMenu, setOpenMenu] = useState(undefined)
    const menuTrigger = useRef(null)
    const contextTrigger = useRef(null)
    const [, setToolbarTick] = useState(0)

    // 共享菜单的 Tab 会执行聚焦项。审阅菜单的 Tab 只离开菜单，执行用 Enter 或空格。
    useEffect(() => {
      if (typeof document === 'undefined') return undefined
      const menus = app.ctx.contextMenus
      const onTab = (event) => {
        if (event.key !== 'Tab' || !event.target?.closest?.('[data-context-menu]')) return
        if (menus.active?.getSnapshot()?.value.dwbReview?.panel !== panelId) return
        event.stopPropagation()
        menus.close()
        contextTrigger.current?.focus({ preventScroll: true })
      }
      document.addEventListener('keydown', onTab, true)
      return () => document.removeEventListener('keydown', onTab, true)
    }, [app.ctx.contextMenus, panelId])

    function setMenuFrom(event, name) {
      menuTrigger.current = event?.currentTarget
      setOpenMenu(name)
    }

    function leaveMenu(event) {
      if (event.key !== 'Tab' || openMenu === undefined || !event.target?.closest?.('[role="menu"]')) return
      event.stopPropagation()
      setOpenMenu(undefined)
      menuTrigger.current?.focus({ preventScroll: true })
    }

    function openContextMenu(target, point, trigger) {
      contextTrigger.current = trigger
      app.ctx.contextMenus.open(target, point)
    }

    const repos = host.phase === 'ready' ? host.repos : []
    const repo = host.phase === 'ready' ? rpSelectedRepo(repos, repoChoice) : undefined
    const git = repo?.kind === 'git'
    const running = sessionRunning || host.running === true
    const branches = loadedBranches?.repo === repo?.id ? loadedBranches : undefined
    const branchBase = scope.kind === 'branch' ? scope.base ?? branches?.defaultBase ?? null : null
    const commits = loadedCommits?.repo === repo?.id && loadedCommits?.base === branchBase ? loadedCommits : undefined
    const menuBase = scope.kind === 'branch' ? branchBase : branches?.defaultBase ?? null
    const diffKey = scopeKey(scope.kind === 'branch' ? { ...scope, base: branchBase } : scope)
    const diff = loadedDiff.repoId === repo?.id && loadedDiff.key === diffKey
      ? loadedDiff : { phase: 'loading' }

    /** POST 一个写操作；令牌过期（403，宿主重启过）时重新取一次令牌再试。 */
    const post = useCallback(async (body) => {
      const loadToken = async () => {
        const status = await rpGet({ sessionId }, reads.current?.signal)
        if (status.ok) tokenRef.current = status.token
        return status
      }
      if (tokenRef.current === undefined) await loadToken()
      let result = await rpPost(tokenRef.current ?? '', body)
      if (!result.ok && result.code === 'forbidden' && reads.current !== null) {
        const fresh = await loadToken()
        if (fresh.ok && reads.current !== null) result = await rpPost(fresh.token, body)
      }
      return result
    }, [sessionId])

    const loadGitDiff = useCallback(async (target, nextScope, base, signal) => {
      const key = scopeKey(nextScope.kind === 'branch' ? { ...nextScope, base } : nextScope)
      const repoId = target.id
      const params = { sessionId, repo: target.id, scope: nextScope.kind }
      if (nextScope.kind === 'branch') {
        if (base !== null && base !== undefined) params.base = base
        if (nextScope.from !== undefined) {
          params.from = nextScope.from
          params.to = nextScope.to
        }
        if (nextScope.includeUncommitted === true) params.includeUncommitted = '1'
      }
      const body = await rpGet(params, signal)
      if (signal.aborted) return
      setDiff(body.ok ? { ...body, phase: 'ready', key, repoId } : { phase: 'error', key, repoId, code: body.code, detail: body.detail })
    }, [sessionId])

    const readSummary = useCallback(async (seq, signal) => {
      if (turnFiles.get(seq) === null) return 'missing'
      const params = new URLSearchParams({ sessionId, seq: String(seq) })
      const summary = await rpTurnRead(`api/changes.summary?${params}`, signal, rpTurnSummaryValid)
      if (signal.aborted) return
      turnFiles.set(seq, summary === 'missing' ? null : summary === 'error' ? 'error' : { count: summary.files.length, total: summary.total })
      return summary
    }, [sessionId, turnFiles])

    const loadTurn = useCallback(async ({ seq }, signal) => {
      const params = new URLSearchParams({ sessionId, seq: String(seq) })
      setTurnData(current => (current?.seq === seq ? current : { seq, summary: 'loading', diffs: new Map(), reverts: [], revertsLoaded: false, errors: new Map() }))
      const [summary, state] = await Promise.all([
        readSummary(seq, signal),
        fetchJson(`api/dsh-workbench.review.state?${params}`, signal).catch(() => undefined),
      ])
      if (signal.aborted) return
      const reverts = state?.ok && state.body?.ok && Array.isArray(state.body.reverts) ? state.body.reverts : undefined
      setTurnData(current => ({
        seq, summary,
        diffs: current?.seq === seq ? new Map([...current.diffs].filter(([, value]) => typeof value === 'object')) : new Map(),
        reverts: reverts ?? [], revertsLoaded: reverts !== undefined,
        errors: current?.seq === seq ? current.errors : new Map(),
      }))
    }, [readSummary, sessionId])

    /** 每次刷新取消上一批读取，写请求按各自的操作处理。 */
    const refresh = useCallback(async () => {
      if (reads.current === null) return
      reads.current?.abort()
      reads.current = rpReadBatch()
      const { signal } = reads.current
      const { scope: nextScope, repoChoice: nextRepo } = activeView.current
      const turn = nextScope.kind === 'turn' ? loadTurn(nextScope, signal) : undefined
      const status = await rpGet({ sessionId }, signal)
      if (signal.aborted) return
      const target = status.ok ? rpSelectedRepo(status.repos, nextRepo) : undefined
      if (status.ok) {
        tokenRef.current = status.token
        // 首次显示的仓库也是用户正在审阅的仓库。后续刷新不能把操作转到另一份同名文件上。
        if (!turn && !nextRepo && target?.kind === 'git') {
          activeView.current = { scope: nextScope, repoChoice: target }
          setView(activeView.current)
        }
        const repos = target && !status.repos.includes(target) ? [target, ...status.repos] : status.repos
        setHost({ phase: 'ready', repos, running: status.running })
      } else {
        setHost({ phase: 'error', code: status.code })
      }
      if (turn) return turn
      if (target?.kind !== 'git') {
        setDiff({ phase: 'idle' })
        return
      }
      let base = null
      if (nextScope.kind === 'branch') {
        const body = await rpGet({ sessionId, repo: target.id, branches: '1' }, signal)
        if (signal.aborted) return
        const defaultBase = body.ok ? body.defaultBase : null
        setBranches({ repo: target.id, defaultBase, local: body.local ?? [], remote: body.remote ?? [], failed: !body.ok })
        base = nextScope.base ?? defaultBase
        if (base == null) {
          setDiff({ phase: 'error', key: scopeKey(nextScope), repoId: target.id, code: body.ok ? 'no-base' : body.code })
          return
        }
        const loadCommits = async () => {
          const listed = await rpGet({ sessionId, repo: target.id, commits: '1', base }, signal)
          if (signal.aborted) return
          setCommits({ repo: target.id, base, list: listed.commits ?? [], truncated: listed.truncated, failed: !listed.ok })
        }
        await Promise.all([loadCommits(), loadGitDiff(target, nextScope, base, signal)])
        return
      }
      await loadGitDiff(target, nextScope, base, signal)
    }, [loadTurn, loadGitDiff, sessionId])

    // 没有导航参数的标签在挂载时加载默认范围。
    useEffect(() => {
      reads.current = undefined
      if (tab.navigation?.revision === undefined) void refresh()
      return () => {
        reads.current?.abort()
        reads.current = null
      }
    }, [])

    // 入口：同一个标签里换到入口要的范围（不开第二个标签）。
    const navigationRevision = tab.navigation?.revision
    useEffect(() => {
      if (navigationRevision === undefined) return
      const entry = reviewEntryOf(tab.navigation?.params)
      changeScope(entry.scope ?? scope)
      if (entry.index !== undefined) setReveal({ index: entry.index, nonce: navigationRevision })
    }, [navigationRevision])

    // 会话一轮结束时刷新（进行中 → 停下）；标签隐藏时延后到切回可见再补刷，避免后台空跑 Git。
    const visible = tab.visible !== false
    const visibleRef = useRef(visible)
    visibleRef.current = visible
    const dirtyRefresh = useRef(false)
    const wasRunning = useRef(sessionRunning)
    useEffect(() => {
      if (wasRunning.current && !sessionRunning) {
        if (visibleRef.current) void refresh()
        else dirtyRefresh.current = true
      }
      wasRunning.current = sessionRunning
    }, [sessionRunning])
    useEffect(() => {
      if (visible && dirtyRefresh.current) {
        dirtyRefresh.current = false
        void refresh()
      }
    }, [visible])

    useEffect(() => app.ctx.on?.('connection/reset', () => {
      turnFiles.clear()
      reads.current?.abort()
      setDiff({ phase: 'loading' })
      if (visibleRef.current) void refresh()
      else dirtyRefresh.current = true
    }), [app.ctx, refresh, turnFiles])

    function changeScope(next, nextRepo = activeView.current.repoChoice) {
      const previous = activeView.current
      if (scopeKey(previous.scope) !== scopeKey(next) || previous.repoChoice !== nextRepo) {
        setDiff({ phase: 'loading' })
        setDialog(current => current?.kind === 'commit' ? current : undefined)
      }
      const nextView = { scope: next, repoChoice: nextRepo }
      activeView.current = nextView
      setView(nextView)
      setNotice(undefined)
      setOpenMenu(undefined)
      void refresh()
    }

    function changeRepo(id) {
      const choice = repos.find(item => item.id === id)
      if (!choice || repo?.id === id) return
      changeScope(scope.kind === 'branch'
        ? { kind: 'branch', base: null, includeUncommitted: scope.includeUncommitted === true }
        : scope, choice)
    }

    /** 写操作的公共部分：清掉旧通知，发请求，失败时写原因（钩子失败带输出），成功或失败之后都重读。 */
    async function act(body, { action = body.action, onOk } = {}) {
      if (repo === undefined || writing.current) return undefined
      writing.current = true
      setBusy(true)
      setNotice(undefined)
      try {
        const result = await post({ sessionId, repo: repo.id, ...body })
        if (result.ok) onOk?.(result)
        else setNotice({ tone: 'error', text: rpErrorText(t, result, action), detail: result.code === 'hook-failed' ? result.detail : undefined })
        await refresh()
        return result
      } finally {
        writing.current = false
        setBusy(false)
      }
    }

    function pushUndo(record) {
      const next = [record, ...(rpUndos.get(sessionId) ?? [])]
      rpUndos.set(sessionId, next)
      setUndos(next)
    }
    function dropUndo(undoId) {
      const next = (rpUndos.get(sessionId) ?? []).filter(item => item.undoId !== undoId)
      rpUndos.set(sessionId, next)
      setUndos(next)
    }

    const versioned = (action, path, hunk) => ({ action, scope: scope.kind, version: diff.version, ...(path === undefined ? {} : { path }), ...(hunk === undefined ? {} : { hunk }) })
    const controller = {
      reviewedScope: scope.kind === 'branch' ? { ...scope, base: diff.base ?? branchBase } : scope,
      t, app, sessionId, panelId, scope, repo, running, busy, split, wrap, reveal, openMenu,
      commentRepoRoot: repo?.id !== repos[0]?.id ? repo?.root : undefined,
      setMenuFrom, openContextMenu,
      stage: (path, hunk) => act(versioned('stage', path, hunk)),
      unstage: (path, hunk) => act(versioned('unstage', path, hunk)),
      revert: (path, hunkObject, count) => act(versioned('revert', path, hunkObject?.id), {
        onOk: (result) => {
          if (result.undoId === undefined) return
          const what = path === undefined ? { key: 'rp.reverted.all', params: { n: count } }
            : hunkObject === undefined ? { key: 'rp.reverted.file', params: { path } }
              : { key: 'rp.reverted.hunk', params: { path, range: rpHunkRange(t, hunkObject) } }
          pushUndo({ undoId: result.undoId, repoId: repo.id, scopeKind: scope.kind, ...what })
        },
      }),
      undo: async (record) => {
        const result = await act({ action: 'undo', undoId: record.undoId }, { onOk: () => dropUndo(record.undoId) })
        if (result?.status === 404 && result.code === 'not-found') dropUndo(record.undoId)
      },
      push: () => act({ action: 'push', expected: { branch: repo.branch, sha: repo.headOid, pushTarget: repo.pushTarget } }, { onOk: result => setNotice({ tone: 'ok', text: t('rp.pushed', { remote: result.remote }) }) }),
      refresh: () => {
        turnFiles.clear()
        setNotice(undefined)
        void refresh()
      },
      afterWrite: () => refresh(),
      changeScope, changeRepo, setSplit, setWrap, setDialog, setNotice, setOpenMenu, post,
      touchReviewed: () => setToolbarTick(value => value + 1),
      /** 打开范围菜单时读一次分支清单，「分支」后面写对比的基准。 */
      loadBranches: async () => {
        if (repo?.kind !== 'git' || (branches !== undefined && !branches.failed)) return
        const signal = reads.current?.signal
        if (!signal || signal.aborted) return
        const body = await rpGet({ sessionId, repo: repo.id, branches: '1' }, signal)
        if (body.ok && !signal.aborted) setBranches({ repo: repo.id, defaultBase: body.defaultBase, local: body.local, remote: body.remote })
      },
      loadTurnCounts: () => {
        for (const { seq } of turns) {
          if (turnFiles.has(seq) && turnFiles.get(seq) !== 'error') continue
          reads.current?.enqueue('turn:' + seq, async signal => {
            await readSummary(seq, signal)
            if (!signal.aborted) setToolbarTick(value => value + 1)
          })
        }
      },
      loadTurnDiff: index => {
        const seq = turnData?.seq
        if (seq === undefined || activeView.current.scope.seq !== seq) return
        reads.current?.enqueue('diff:' + seq + ':' + index, async signal => {
          const params = new URLSearchParams({ sessionId, seq: String(seq), index: String(index) })
          const value = await rpTurnRead(`api/changes.diff?${params}`, signal, rpTurnDiffValid)
          if (signal.aborted) return
          setTurnData(current => current?.seq === seq ? { ...current, diffs: new Map(current.diffs).set(index, value) } : current)
        })
      },
      turnAction: async (path, fileIndex, hunkIndex) => {
        const coordinate = { sessionId, seq: scope.seq, fileIndex, hunkIndex }
        if (hunkIndex !== null && path.endsWith('.revert')) coordinate.hunkDigest = reviewHunkDigest(turnData.diffs.get(fileIndex), hunkIndex)
        const result = await rpTurnPost(path, coordinate)
        if (result.code === 'hunk-changed') {
          setNotice({ tone: 'error', text: turnFailureText(t, result) })
          controller.loadTurnDiff(fileIndex)
          return
        }
        const key = `${fileIndex}:${hunkIndex ?? 'w'}`
        setTurnData((current) => {
          if (current?.seq !== scope.seq) return current
          const errors = new Map(current.errors)
          if (result.ok) errors.delete(key)
          else errors.set(key, turnFailureText(t, result))
          return { ...current, errors }
        })
        if (result.ok) {
          await refresh()
          if (result.recoveryPath) setNotice({ tone: 'warning', text: t('rp.retainedOriginal', { path: result.recoveryPath }) })
          else if (result.cleanupFailed) setNotice({ tone: 'warning', text: t(path.endsWith('.undo') ? 'rp.undoCleanupFailed' : 'rp.revertCleanupFailed') })
          else if (result.checkRestoredFile) setNotice({ tone: 'warning', text: t('rp.checkRestoredFile') })
        }
      },
    }

    const toolbarFiles = scope.kind === 'turn'
      ? (turnData?.seq === scope.seq && typeof turnData.summary === 'object' ? { files: turnData.summary.total ?? turnData.summary.files.length, added: turnData.summary.added ?? 0, deleted: turnData.summary.deleted ?? 0 } : undefined)
      : diff.phase === 'ready' && git ? diff.totals : undefined
    return h('div', { className: 'dwb-rp', 'data-testid': 'dwb-review-panel', onKeyDown: leaveMenu },
      h(RpToolbar, { controller, entries: scopeMenuEntries({ repo, base: menuBase, turns, turnFiles }), repos, files: toolbarFiles, diff, turnData, turnFiles }),
      host.phase === 'error' ? h(RpHostError, { t, code: host.code, retry: () => controller.refresh() }) : null,
      running ? h('div', { className: 'dwb-rp-banner', role: 'status' }, h(ui.IconWarningOutlineRegular, { size: 16 }), h('span', null, t('review.running'))) : null,
      git && (repo.conflicts ?? 0) > 0 && scope.kind !== 'turn' && scope.kind !== 'branch'
        ? h('div', { className: 'dwb-rp-banner', role: 'status' }, h(ui.IconWarningOutlineRegular, { size: 16 }), h('span', null, t('rp.conflicts', { n: repo.conflicts }))) : null,
      notice !== undefined ? h(RpNotice, { notice }) : null,
      h(RpPanelBody, { t, scope, repo, git, host, controller, turnData, diff, branches, commits, branchBase, inputActions, undos }),
      dialog && (dialog.kind === 'commit' || repo !== undefined) ? h(RpDialog, { controller, dialog, diff }) : null)
  }

  function rpRepoFailure(t, repo) {
    if (repo.error === 'bad-path') return t('rp.repo.unverified')
    if (repo.error === 'too-large') return t('rp.repo.tooLarge')
    return t('rp.repo.failed')
  }

  /** 审阅面板主体区域：根据范围渲染轮次视图、仓库提示或 Git 差异视图。 */
  function RpPanelBody({ t, scope, repo, git, host, controller, turnData, diff, branches, commits, branchBase, inputActions, undos }) {
    if (scope.kind === 'turn') return h(RpTurnView, { key: `turn:${scope.seq}`, controller, turnData, inputActions })
    if (repo?.kind === 'unavailable') return h('div', { className: 'dwb-rp-empty' },
      h('span', { role: 'status' }, t('rp.repo.unavailable', { reason: rpRepoFailure(t, repo) })),
      h(ui.Button, { variant: 'outline', size: 'sm', onClick: controller.refresh }, t('rp.retry')))
    if (repo !== undefined && !git) return h('div', { className: 'dwb-rp-info' }, t('rp.notGit'))
    if (host.phase === 'ready' && repo !== undefined) {
      return h(RpGitView, {
        key: `git:${repo.id}`, controller, diff, branches, commits, branchBase, inputActions,
        undos: undos.filter(item => item.repoId === repo.id && item.scopeKind === scope.kind),
      })
    }
    return host.phase === 'loading' ? h('p', { className: 'dwb-rp-note' }, t('rp.loading')) : null
  }

  /** 宿主不可用：找不到 Git（503）或连不上。轮次照样能看。 */
  function RpHostError({ t, code, retry }) {
    return h('div', { className: 'dwb-rp-notice', 'data-tone': 'error', role: 'alert' },
      h(ui.IconWarningOutlineRegular, { size: 14 }),
      h('span', null, code === 'git-unavailable' ? t('rp.gitUnavailable') : rpErrorText(t, { code })),
      h('span', { className: 'dwb-rp-grow' }),
      h(ui.Button, { variant: 'ghost', size: 'sm', onClick: retry }, t('rp.retry')))
  }

  /** 一条通知：操作的结果或出错原因；钩子失败时带钩子输出的最后几行。 */
  function RpNotice({ notice }) {
    return h('div', { className: 'dwb-rp-notice', 'data-tone': notice.tone, role: notice.tone === 'error' ? 'alert' : 'status' },
      notice.tone === 'ok' ? h(ui.IconCheckOutlineRegular, { size: 14 }) : h(ui.IconWarningOutlineRegular, { size: 14 }),
      notice.detail ? h('div', { className: 'dwb-rp-notice-body' }, h('span', null, notice.text), h('pre', { className: 'dwb-rp-pre' }, notice.detail)) : notice.text)
  }

  /** 工具栏：范围、仓库、文件数和行数、左右对比、自动换行、刷新（窄时后三个收进「更多视图选项」）。 */
  function RpToolbar({ controller, entries, repos, files, diff, turnData, turnFiles }) {
    const { t, scope, repo, split, wrap, openMenu, setOpenMenu } = controller
    const scopeId = scope.kind === 'turn' ? `turn:${scope.seq}` : scope.kind
    const sub = entry => (entry.reason === 'not-git' ? t('rp.menu.notGit')
      : entry.reason === 'unavailable' ? t('rp.menu.readFailed')
      : entry.unavailable ? t(turnFiles.get(entry.scope.seq) === 'error' ? 'rp.menu.readFailed' : 'rp.menu.unavailable')
        : entry.id === 'branch' ? (entry.base ? t('rp.menu.compare', { base: entry.base }) : '')
          : entry.total > entry.count ? t('rp.filesTruncated', { n: entry.count, total: entry.total })
            : entry.count === undefined ? '' : t('rp.menu.files', { n: entry.count }))
    const scopeItems = entries.map(entry => (entry.separator ? { type: 'separator', id: entry.id } : {
      id: entry.id, disabled: entry.disabled,
      label: h('span', { className: 'dwb-rp-mi' }, h('span', { className: 'dwb-rp-mi-name' }, rpScopeName(t, entry.scope)), h('span', { className: 'dwb-rp-mi-sub' }, sub(entry))),
    }))
    const viewItems = [
      { id: 'split', label: split ? t('rp.unified') : t('rp.split') },
      { id: 'wrap', label: wrap ? t('rp.wrapOff') : t('rp.wrapOn') },
      { id: 'refresh', label: t('rp.refresh') },
    ]
    const onView = (id) => {
      setOpenMenu(undefined)
      if (id === 'split') controller.setSplit(value => !value)
      else if (id === 'wrap') controller.setWrap(value => !value)
      else controller.refresh()
    }
    const close = () => setOpenMenu(undefined)
    return h('div', { className: 'dwb-rp-tool' },
      h(ui.Menu, {
        className: 'dwb-rp-scope-menu', open: openMenu === 'scope', onClose: close, portal: true, autoFocus: true, align: 'start',
        items: scopeItems, selectedId: scopeId,
        onSelect: (id) => {
          close()
          const entry = entries.find(item => item.id === id)
          if (entry === undefined || entry.disabled) return
          controller.changeScope(entry.scope.kind === 'branch' ? { kind: 'branch', base: null, includeUncommitted: false } : entry.scope)
        },
        anchor: h('button', {
          type: 'button', className: 'dwb-rp-scope', 'aria-haspopup': 'menu', 'aria-expanded': openMenu === 'scope', 'aria-label': t('rp.scope.aria', { scope: rpScopeName(t, scope) }),
          onClick: (event) => {
            if (openMenu !== 'scope') controller.loadTurnCounts()
            void controller.loadBranches()
            controller.setMenuFrom(event, openMenu === 'scope' ? undefined : 'scope')
          },
        }, h('span', null, rpScopeName(t, scope)), h(ui.IconChevronDownOutlineRegular, { size: 14 })),
      }),
      repos.length > 1 ? h(ui.Menu, {
        className: 'dwb-rp-repo-menu', open: openMenu === 'repo', onClose: close, portal: true, autoFocus: true, align: 'start',
        items: repos.map(item => ({
          id: item.id, disabled: scope.kind !== 'turn' && item.kind !== 'git',
          label: h('span', { className: 'dwb-rp-mi' }, h('span', { className: 'dwb-rp-mi-name' }, item.name),
            h('span', { className: 'dwb-rp-mi-sub' }, item.kind === 'unavailable' ? rpRepoFailure(t, item)
              : item.kind !== 'git' ? t('rp.menu.notGit')
                : item.counts.uncommitted === 0 ? t('rp.repo.noChanges') : t('rp.menu.files', { n: item.counts.uncommitted }))),
        })),
        selectedId: repo?.id,
        onSelect: (id) => { close(); controller.changeRepo(id) },
        anchor: h('button', {
          type: 'button', className: 'dwb-rp-scope', 'aria-haspopup': 'menu', 'aria-expanded': openMenu === 'repo', disabled: scope.kind === 'turn',
          'aria-label': t('rp.repo.aria', { name: scope.kind === 'turn' ? t('rp.repo.all') : repo?.name ?? '' }),
          onClick: event => controller.setMenuFrom(event, openMenu === 'repo' ? undefined : 'repo'),
        }, h('span', null, scope.kind === 'turn' ? t('rp.repo.all') : repo?.name ?? ''), h(ui.IconChevronDownOutlineRegular, { size: 14 })),
      }) : null,
      files === undefined ? null : h('span', { className: 'dwb-rp-sum' }, t('rp.files', { n: files.files }), h(RpCounts, { added: files.added, deleted: files.deleted })),
      h(RpReviewedProgress, { controller, diff, turnData }),
      h('span', { className: 'dwb-rp-grow' }),
      h('button', {
        type: 'button', className: 'dwb-rp-ib dwb-rp-wide', 'aria-pressed': split, 'aria-label': t('rp.toggleSplit'),
        onClick: () => controller.setSplit(value => !value),
      }, h(ui.IconCompareSplitOutlineRegular, { size: 16 })),
      h('button', {
        type: 'button', className: 'dwb-rp-ib dwb-rp-wide', 'aria-pressed': wrap, 'aria-label': t('rp.toggleWrap'),
        onClick: () => controller.setWrap(value => !value),
      }, h(ui.IconWrapLinesOutlineRegular, { size: 16 })),
      h('button', { type: 'button', className: 'dwb-rp-ib dwb-rp-wide', 'aria-label': t('rp.refresh'), onClick: () => controller.refresh() }, h(ui.IconRefreshOutlineRegular, { size: 16 })),
      h(ui.Menu, {
        className: 'dwb-rp-view-menu', open: openMenu === 'view', onClose: close, portal: true, autoFocus: true, align: 'end',
        items: viewItems, onSelect: onView,
        anchor: h('button', {
          type: 'button', className: 'dwb-rp-ib dwb-rp-narrow', 'aria-haspopup': 'menu', 'aria-expanded': openMenu === 'view', 'aria-label': t('rp.view'),
          onClick: event => controller.setMenuFrom(event, openMenu === 'view' ? undefined : 'view'),
        }, h(ui.IconEllipsisOutlineRegular, { size: 16 })),
      }))
  }

  /** 已审阅的进度（分支范围和轮次）：已审阅 1 / 5。 */
  function RpReviewedProgress({ controller, diff, turnData }) {
    const { t, scope, sessionId } = controller
    if (scope.kind === 'turn') {
      const files = turnData?.seq === scope.seq && typeof turnData.summary === 'object' ? turnData.summary.files : []
      if (files.length === 0) return null
      const seen = rpTurnSeen(`${sessionId}/${scope.seq}`)
      return h('span', { className: 'dwb-rp-meta' }, t(turnData.summary.total > files.length ? 'rp.reviewedListed' : 'rp.reviewedProgress', { viewed: files.filter((_file, index) => seen.has(index)).length, total: files.length }))
    }
    if (scope.kind !== 'branch' || diff.phase !== 'ready' || diff.files.length === 0) return null
    const seen = rpReviewedOf(controller)
    return h('span', { className: 'dwb-rp-meta' }, t('rp.reviewedProgress', { viewed: diff.files.filter(file => seen.has(file.path)).length, total: diff.files.length }))
  }

  /** 轮次已审阅的文件下标：照改动审阅原来的存法（loadSeen、saveSeen，按会话和轮次），窗口里另缓存一份，存不进浏览器时也记着。 */
  const rpTurnSeenCache = new Map()
  function rpTurnSeen(roundKey) {
    if (!rpTurnSeenCache.has(roundKey)) rpTurnSeenCache.set(roundKey, loadSeen(roundKey, rpStorage()))
    return rpTurnSeenCache.get(roundKey)
  }
  function rpSetTurnSeen(roundKey, seen) {
    rpTurnSeenCache.set(roundKey, seen)
    saveSeen(roundKey, seen, rpStorage())
  }

  /** 分支范围已审阅的文件：浏览器存储里按会话、仓库、范围存路径，窗口里另缓存一份。 */
  const RP_REVIEWED_STORE = 'dsh-workbench-review-viewed'
  const rpReviewedCache = new Map()
  const rpReviewedKey = controller => `${RP_REVIEWED_STORE}:${controller.sessionId}:${controller.repo?.id}:${scopeKey(controller.reviewedScope)}`
  function rpReviewedOf(controller) {
    const key = rpReviewedKey(controller)
    if (!rpReviewedCache.has(key)) {
      let list = []
      try {
        const raw = rpStorage()?.getItem(key)
        list = raw === null || raw === undefined ? [] : JSON.parse(raw)
      } catch {
        // 存档坏了：当没有审阅过。
        list = []
      }
      rpReviewedCache.set(key, new Set(Array.isArray(list) ? list.filter(item => typeof item === 'string') : []))
    }
    return rpReviewedCache.get(key)
  }
  function rpSetReviewed(controller, path, on) {
    const key = rpReviewedKey(controller)
    const next = new Set(rpReviewedOf(controller))
    if (on) next.add(path)
    else next.delete(path)
    rpReviewedCache.set(key, next)
    try {
      rpStorage()?.setItem(key, JSON.stringify([...next]))
    } catch {
      // 存不进去：已审阅只是显示状态，这一次打开里照样记着。
    }
  }

  /**
   * 「文件」右键目标上本面板加的项：值里带 dwbReview（打开菜单的面板编号、仓库内路径、这一处）才加，别处的文件菜单不加。
   * 选中了文字时最前面加「复制」。
   * @param {object | undefined} panel 视图登记的回调：编号、范围、文件和各操作。
   * @param {{dwbReview?: {panel: string, path: string, hunk?: string}}} value 右键目标的值。
   * @returns {object[]} 菜单项。
   */
  function rpFileMenuItems(panel, value) {
    const mark = value?.dwbReview
    if (panel === undefined || mark === undefined || mark.panel !== panel.id) return []
    const { t, scope, running } = panel
    const file = panel.fileOf(mark.path)
    if (file === undefined) return []
    const items = []
    const selection = typeof globalThis.getSelection === 'function' ? String(globalThis.getSelection() ?? '') : ''
    if (selection !== '') items.push({ id: 'copy', label: t('rp.copy'), icon: { key: RP_ICON.copy }, run: () => { void ui.writeClipboard(selection) } })
    if (mark.hunk === undefined) {
      const actions = fileActions({ scope, file, running })
      if (actions.stage) items.push({ id: 'stage', label: t('rp.stage'), icon: { key: RP_ICON.stage }, run: () => panel.stage(file) })
      if (actions.unstage) items.push({ id: 'unstage', label: t('rp.unstage'), icon: { key: RP_ICON.unstage }, run: () => panel.unstage(file) })
      if (actions.revert) items.push({ id: 'revert', label: t('rp.revertFile'), icon: { key: RP_ICON.revert }, disabled: actions.revert.disabled, run: () => panel.revert(file) })
      return items
    }
    const hunk = Array.isArray(file.hunks) ? file.hunks.find(item => item.id === mark.hunk) : undefined
    if (hunk === undefined) return items
    const actions = hunkActions({ scope, file, running })
    if (actions.stage) items.push({ id: 'stage-hunk', label: t('rp.stageHunk'), icon: { key: RP_ICON.stage }, run: () => panel.stage(file, hunk) })
    if (actions.unstage) items.push({ id: 'unstage-hunk', label: t('rp.unstageHunk'), icon: { key: RP_ICON.unstage }, run: () => panel.unstage(file, hunk) })
    if (actions.revert) items.push({ id: 'revert-hunk', label: t('rp.revertHunk'), icon: { key: RP_ICON.revert }, disabled: actions.revert.disabled, run: () => panel.revert(file, hunk) })
    const row = mark.oldLine !== undefined
      ? hunk.rows.find(item => item.cur === undefined && item.old === mark.oldLine)
      : mark.line !== undefined ? hunk.rows.find(item => item.cur === mark.line)
        : hunk.rows.find(item => item.cur !== undefined) ?? hunk.rows[0]
    if (row !== undefined) items.push({ id: 'comment', label: t('rp.addComment'), icon: { key: RP_ICON.comment }, run: () => panel.comment(file, hunk, row) })
    items.push({ id: 'copy-hunk', label: t('rp.copyHunk'), icon: { key: RP_ICON.copyHunk }, run: () => { void ui.writeClipboard(rpHunkText(hunk)) } })
    return items
  }

  /** 视图登记「文件」右键目标的加项；回调每次渲染更新（放在 ref 里），登记只做一次。 */
  function useRpFileMenu(controller, panelRef) {
    useEffect(() => controller.app.ctx.contextMenus.register({
      id: `dsh-workbench.review-panel.${controller.panelId}`, target: 'file', order: 50,
      resolve: value => rpFileMenuItems(panelRef.current, value),
    }), [])
  }

  /** Context Menu 和 Shift+F10 和右键打开同一组操作。 */
  function rpContextMenuKey(event) {
    return !event.defaultPrevented && !event.repeat && !event.nativeEvent?.isComposing && !event.ctrlKey && !event.altKey && !event.metaKey
      && (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))
  }

  const rpCommentLine = row => row.cur ?? row.old
  const rpCommentSide = row => (row.cur === undefined ? 'old' : 'new')
  const rpCommentAt = (t, item) => t(item.side === 'old' ? 'rp.comment.atOld' : 'review.commentAt', { line: String(item.line) })

  /** 只在行号、内容和相邻行一致时把 Git 评论挂回原处。 */
  function rpCommentAnchor(hunk, row) {
    const at = hunk.rows.indexOf(row)
    return JSON.stringify([hunk.rows[at - 1], row, hunk.rows[at + 1]].map(item => (item === undefined ? null : [item.old, item.cur, item.text])))
  }

  function rpFindCommentRow(hunk, target, scopeText) {
    if (target.scopeText !== scopeText) return undefined
    const row = hunk.rows.find(item => rpCommentLine(item) === target.line && rpCommentSide(item) === (target.side ?? 'new'))
    if (row === undefined || (target.anchor !== undefined && rpCommentAnchor(hunk, row) !== target.anchor)) return undefined
    return row
  }

  /** 当前范围的已保存评论和草稿。切换范围后，异步发送的结果仍更新原范围。 */
  function useRpComments(key, scopeText, repoRoot, scopeRef) {
    const subscribe = useCallback(listener => subscribeRoundComments(key, listener), [key])
    const { comments, composer, sending } = React.useSyncExternalStore(subscribe, () => roundCommentState(key))
    const [selected, setSelected] = useState(undefined)
    const focusTarget = useRef(undefined)
    const openComposer = (target, draft = '') => {
      focusTarget.current = target
      updateRoundCommentState(key, { composer: target }, draft)
    }
    return {
      key, comments, selected: selected?.key === key ? selected : undefined, composer, sending, scopeText,
      select: (fileIndex, row) => {
        const line = rpCommentLine(row)
        const side = rpCommentSide(row)
        setSelected(current => current?.key === key && current.fileIndex === fileIndex && current.side === side && current.line === line
          ? undefined : { key, fileIndex, line, side })
      },
      open: (file, hunk, row) => {
        setSelected(undefined)
        const side = rpCommentSide(row)
        const display = side === 'old' ? file.oldPath ?? file.display : file.display
        const target = {
          fileIndex: file.index ?? file.path, display,
          messagePath: repoRoot === undefined ? undefined : `${repoRoot}/${display}`,
          line: rpCommentLine(row), side, snippet: row.text, scopeText, scopeRef,
          anchor: scopeText === undefined ? undefined : rpCommentAnchor(hunk, row),
        }
        openComposer(target)
      },
      edit: item => openComposer(item, item.text),
      focus: (target, input) => {
        if (focusTarget.current !== target) return
        focusTarget.current = undefined
        input?.focus()
      },
      draft: () => roundCommentDraft(key),
      type: (target, draft) => updateRoundCommentDraft(key, target, draft),
      close: () => updateRoundCommentState(key, { composer: undefined }),
      save: (target, text) => addRoundComment(key, { ...target, text }),
      remove: item => removeRoundComment(key, item.fileIndex, item.line, item.id),
    }
  }

  /** Git 范围：分支那一栏、说明、撤销条、文件和底栏。 */
  function RpGitView({ controller, diff, branches, commits, branchBase, undos, inputActions }) {
    const { t, app, scope, repo, sessionId } = controller
    const commentScope = controller.reviewedScope
    const branch = repo.branch ?? null
    const scopeText = scopeMessageText(commentScope, branch)
    const scopeRef = { scope: commentScope, branch }
    const comment = useRpComments(`git:${sessionId}:${repo.id}:${scopeKey(commentScope)}`, scopeText, controller.commentRepoRoot, scopeRef)
    const [collapsed, setCollapsed] = useState(() => new Set())
    const files = useMemo(() => (diff.phase === 'ready' ? diff.files : []).map(file => ({
      ...file, display: file.path, hunks: file.hunks.map(hunk => ({ ...hunk, rows: rpGitRows(hunk) })),
    })), [diff])
    const seen = scope.kind === 'branch' ? rpReviewedOf(controller) : undefined
    const panelRef = useRef(undefined)
    panelRef.current = {
      id: controller.panelId, t, scope, running: controller.running,
      fileOf: path => files.find(file => file.path === path),
      stage: (file, hunk) => controller.stage(file.path, hunk?.id),
      unstage: (file, hunk) => controller.unstage(file.path, hunk?.id),
      revert: (file, hunk) => controller.revert(file.path, hunk),
      comment: comment.open,
    }
    useRpFileMenu(controller, panelRef)
    const canPlace = item => files.find(file => file.path === item.fileIndex)?.hunks.some(hunk => rpFindCommentRow(hunk, item, scopeText) !== undefined) === true
    const unplaced = comment.comments.filter(item => !canPlace(item))
    const detachedComposer = comment.composer !== undefined && !canPlace(comment.composer) ? comment.composer : undefined
    const message = composeScopeMessage({
      locale: rpLocale(app), scopeText, scopeRef,
      comments: comment.comments.map(item => unplaced.includes(item) ? { ...item, detached: true } : item),
    })
    const toggle = key => setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
    return h(Fragment, null,
      h(RpGitBar, { controller, diff, branches, commits, branchBase }),
      scope.kind === 'branch' && branchBase !== null ? h('div', { className: 'dwb-rp-info' }, t(scope.includeUncommitted === true ? 'rp.branchInfoWorktree' : 'rp.branchInfo', { base: branchBase })) : null,
      repo.detached ? h('div', { className: 'dwb-rp-info' }, t('rp.detachedNote')) : null,
      undos.map(record => h('div', { key: record.undoId, className: 'dwb-rp-strip', role: 'status' },
        h(ui.IconCheckOutlineRegular, { size: 14 }),
        h('span', null, t(record.key, record.params)),
        h('span', { className: 'dwb-rp-grow' }),
        h(ui.Button, { variant: 'ghost', size: 'sm', disabled: controller.running || controller.busy, onClick: () => { void controller.undo(record) } }, t('rp.undo')))),
      diff.phase === 'loading' ? h('p', { className: 'dwb-rp-note' }, t('rp.loading'))
        : diff.phase === 'error' ? h(RpDiffError, { controller, diff })
          : diff.phase === 'ready' && files.length === 0 ? h(RpEmpty, { controller })
            : diff.phase === 'ready' ? h('div', { className: 'dwb-rp-files', 'data-rp-panel': controller.panelId },
              files.map((file) => {
                const reviewed = seen?.has(file.path) === true
                return h(RpFile, {
                  key: file.path, controller, comment, file, reviewed,
                  collapsed: reviewed ? !collapsed.has(`open:${file.path}`) : collapsed.has(file.path),
                  toggle: () => toggle(reviewed ? `open:${file.path}` : file.path),
                  setReviewed: (on) => { rpSetReviewed(controller, file.path, on); controller.touchReviewed() },
                  absolute: repo.root === undefined ? undefined : `${repo.root}/${file.path}`,
                })
              })) : null,
      unplaced.length > 0 || detachedComposer !== undefined ? h('section', { className: 'dwb-rp-unplaced', 'aria-label': t('rp.comment.unplaced') },
        h('p', { className: 'dwb-rp-note' }, t('rp.comment.unplaced')),
        unplaced.map(item => h(RpCommentNote, { key: item.id, t, comment: item, controller: comment, detached: true })),
        detachedComposer === undefined ? null : h(RpComposer, { t, target: detachedComposer, controller: comment, detached: true })) : null,
      h(RpFooter, { key: comment.key, controller, comment, message, inputActions }))
  }

  /** 读差异出错：选的提交不在一条提交链上用官方原话，其余按错误码说，可以重试。 */
  function RpDiffError({ controller, diff }) {
    const { t, scope } = controller
    const commitsPicked = scope.kind === 'branch' && scope.from !== undefined
    const text = diff.code === 'no-base' ? t('rp.base.none') : rpErrorText(t, diff, commitsPicked ? 'commits' : 'diff')
    return h('div', { className: 'dwb-rp-empty', role: 'alert' },
      h('b', null, diff.code === 'no-base' || (commitsPicked && diff.code === 'conflict') ? text : t('rp.loadFailed')),
      diff.code === 'no-base' || (commitsPicked && diff.code === 'conflict') ? null : h('span', null, text),
      h(ui.Button, { variant: 'outline', size: 'sm', onClick: () => controller.refresh() }, t('rp.retry')))
  }

  /** 空了：没有变更，并指向还有内容的范围。 */
  function RpEmpty({ controller }) {
    const { t, scope, repo } = controller
    const other = scope.kind === 'unstaged' ? 'staged' : scope.kind === 'staged' ? 'unstaged' : undefined
    const count = other === undefined ? 0 : repo.counts[other]
    return h('div', { className: 'dwb-rp-empty' },
      h('b', null, t('rp.empty')),
      count > 0 ? h('span', null, t(`rp.emptyHint.${other}`, { n: count })) : null,
      count > 0 ? h(ui.Button, { variant: 'outline', size: 'sm', onClick: () => controller.changeScope({ kind: other }) }, t(`rp.emptyShow.${other}`)) : null)
  }

  /** 分支那一栏：Git 范围是分支、领先几个、推送和整个范围的操作；分支范围是基准、提交、包含未提交的修改和创建变更请求。 */
  function RpGitBar({ controller, diff, branches, commits, branchBase }) {
    const { t, scope, repo, running, busy } = controller
    const actions = scopeActions({ scope, repo, diff: diff.phase === 'ready' ? diff : { files: [] }, running })
    if (scope.kind === 'branch') {
      return h('div', { className: 'dwb-rp-git' },
        h('span', { className: 'dwb-rp-meta' }, t('rp.base')),
        h(RpBaseMenu, { controller, branches, branchBase }),
        h(RpCommitsMenu, { controller, commits }),
        scope.from === undefined ? h(ui.Checkbox, {
          className: 'dwb-rp-check', checked: scope.includeUncommitted === true, label: t('rp.includeUncommitted'),
          onChange: checked => controller.changeScope({ ...scope, includeUncommitted: checked === true }),
        }) : null,
        h('span', { className: 'dwb-rp-grow' }),
        actions.createChangeRequest ? h(ui.Button, {
          variant: 'outline', size: 'sm', disabled: actions.createChangeRequest.disabled || busy,
          onClick: async () => {
            const reason = await sendUserMessage(controller.app, controller.sessionId, t('rp.changeRequestPrompt'), 'review.disconnected')
            controller.setNotice(reason === undefined ? { tone: 'ok', text: t('rp.changeRequestSent') } : { tone: 'error', text: t('review.sendFailed', { reason }) })
          },
        }, t('rp.createChangeRequest')) : null)
    }
    const canPush = repo.pushTarget != null && !repo.detached && repo.head !== null && (repo.ahead > 0 || repo.remoteBranchMissing)
    return h('div', { className: 'dwb-rp-git' },
      repo.detached
        ? h('span', { className: 'dwb-rp-branch' }, h(ui.IconBranchOutlineRegular, { size: 14 }), h('span', null, t('rp.detached', { head: repo.head ?? '' })))
        : h('span', { className: 'dwb-rp-branch', 'aria-label': t('rp.branchAria', { branch: repo.branch ?? '' }) }, h(ui.IconBranchOutlineRegular, { size: 14 }), h('span', null, repo.branch ?? '')),
      !repo.detached && repo.ahead > 0 ? h('span', { className: 'dwb-rp-ahead', 'aria-label': t('rp.ahead', { n: repo.ahead }) }, `↑${repo.ahead}`) : null,
      !repo.detached && repo.behind > 0 ? h('span', { className: 'dwb-rp-ahead', 'aria-label': t('rp.behind', { n: repo.behind }) }, `↓${repo.behind}`) : null,
      canPush && repo.remoteBranchMissing ? h('span', { className: 'dwb-rp-tag' }, t('rp.noRemoteBranch')) : null,
      !repo.detached && repo.head === null ? h('span', { className: 'dwb-rp-tag' }, t('rp.unborn')) : null,
      canPush ? h(ui.Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: () => { void controller.push() } }, t('rp.push')) : null,
      repo.detached ? h(ui.Button, { variant: 'primary', size: 'sm', disabled: busy, onClick: () => controller.setDialog({ kind: 'branch' }) }, t('rp.createBranch')) : null,
      h('span', { className: 'dwb-rp-grow' }),
      actions.stageAll ? h(ui.Button, { variant: 'outline', size: 'sm', disabled: actions.stageAll.disabled || busy, onClick: () => { void controller.stage() } }, t('rp.stageAll')) : null,
      actions.revertAll ? h(ui.Button, { variant: 'ghost', size: 'sm', disabled: actions.revertAll.disabled || busy,
        onClick: () => controller.setDialog({ kind: 'revert-all', repoId: repo.id, scope: scope.kind, version: diff.version, summary: revertAllSummary(diff.files) }),
      }, t('rp.revertAll')) : null,
      actions.unstageAll ? h(ui.Button, { variant: 'ghost', size: 'sm', disabled: actions.unstageAll.disabled || busy, onClick: () => { void controller.unstage() } }, t('rp.unstageAll')) : null,
      actions.commit ? h(ui.Button, { variant: 'primary', size: 'sm', disabled: actions.commit.disabled || busy, onClick: () => controller.setDialog({
        kind: 'commit', repo, sessionId: controller.sessionId, version: diff.version, files: diff.files.length, totals: diff.totals,
      }) }, t('rp.commit')) : null)
  }

  /** 基准分支的菜单（照官方「变更」页：搜索框，本地分支、远程分支两组，默认的标出来）。 */
  function RpBaseMenu({ controller, branches, branchBase }) {
    const { t, scope, openMenu, setOpenMenu } = controller
    const [query, setQuery] = useState('')
    const open = openMenu === 'base'
    const match = name => name.toLowerCase().includes(query.trim().toLowerCase())
    const groups = branches === undefined ? [] : [
      { id: 'local', label: t('rp.base.local'), names: branches.local.filter(match) },
      { id: 'remote', label: t('rp.base.remote'), names: branches.remote.filter(match) },
    ].filter(group => group.names.length > 0)
    const pick = (name) => {
      setOpenMenu(undefined)
      setQuery('')
      controller.changeScope({ kind: 'branch', base: name, includeUncommitted: scope.includeUncommitted === true })
    }
    const label = branchBase ?? t('rp.base.none')
    return h(ui.Menu, {
      className: 'dwb-rp-base-menu', open, onClose: () => setOpenMenu(undefined), portal: true, dense: true, align: 'start',
      anchor: h('button', {
        type: 'button', className: 'dwb-rp-picker', 'aria-haspopup': 'menu', 'aria-expanded': open, 'aria-label': t('rp.base.aria', { base: label }),
        onClick: event => controller.setMenuFrom(event, open ? undefined : 'base'),
      }, h('span', { className: 'dwb-rp-mono' }, label), h(ui.IconChevronDownOutlineRegular, { size: 12 })),
      children: h('div', { className: 'dwb-rp-menu-root' },
        h('div', { className: 'dwb-rp-menu-search' }, h(ui.Input, {
          icon: h(ui.IconSearchOutlineRegular, { size: 14 }), value: query, autoFocus: true, 'aria-label': t('rp.base.search'), placeholder: t('rp.base.search'),
          onChange: event => setQuery(event.target.value),
          onKeyDown: event => { if (event.key === 'Home' || event.key === 'End') event.stopPropagation() },
        })),
        branches === undefined ? h('div', { className: 'dwb-rp-menu-note' }, t('rp.base.loading'))
          : groups.length === 0 ? h('div', { className: 'dwb-rp-menu-note' }, t('rp.base.empty'))
            : groups.map(group => h('div', { key: group.id, role: 'group', 'aria-label': group.label },
              h('div', { className: 'dwb-rp-menu-label', role: 'presentation' }, group.label),
              group.names.map(name => h(ui.MenuItemButton, { key: name, icon: h(ui.IconBranchOutlineRegular, { size: 14 }), current: name === branchBase, onSelect: () => pick(name) },
                h('span', { className: 'dwb-rp-mi' }, h('span', { className: 'dwb-rp-mi-name dwb-rp-mi-branch dwb-rp-mono' }, name),
                  name === branches.defaultBase ? h('span', { className: 'dwb-rp-mi-sub' }, t('rp.base.default')) : null))))),
        h('div', { className: 'dwb-rp-menu-note' }, t('rp.base.note'))),
    })
  }

  /** 查看的提交：全部提交，或一个、按住 Shift 连续几个（照官方「变更」页）。 */
  function RpCommitsMenu({ controller, commits }) {
    const { t, scope, openMenu, setOpenMenu } = controller
    const open = openMenu === 'commits'
    const list = commits?.list ?? []
    const current = scope.from === undefined ? undefined : { from: scope.from, to: scope.to }
    const short = sha => list.find(commit => commit.sha === sha)?.short ?? sha.slice(0, 7)
    const label = current === undefined ? t('rp.commits.all')
      : current.from === current.to ? short(current.from) : t('rp.commits.range', { from: short(current.from), to: short(current.to) })
    const choose = (sha, shift) => {
      setOpenMenu(undefined)
      const next = commitSelection(list, current, sha, shift)
      controller.changeScope(next === undefined
        ? { kind: 'branch', base: scope.base, includeUncommitted: false }
        : { kind: 'branch', base: scope.base, includeUncommitted: false, ...next })
    }
    const from = current === undefined ? -1 : list.findIndex(commit => commit.sha === current.from)
    const to = current === undefined ? -1 : list.findIndex(commit => commit.sha === current.to)
    const now = Date.now()
    return h(ui.Menu, {
      className: 'dwb-rp-commits-menu', open, onClose: () => setOpenMenu(undefined), portal: true, dense: true, autoFocus: true, align: 'start',
      anchor: h('button', {
        type: 'button', className: 'dwb-rp-picker', 'aria-haspopup': 'menu', 'aria-expanded': open, 'aria-label': t('rp.commits.aria', { commits: label }),
        onClick: event => controller.setMenuFrom(event, open ? undefined : 'commits'),
      }, h('span', { className: current === undefined ? undefined : 'dwb-rp-mono' }, label), h(ui.IconChevronDownOutlineRegular, { size: 12 })),
      children: h('div', { className: 'dwb-rp-menu-root' },
        h(ui.MenuItemButton, { current: current === undefined, onSelect: () => choose(null, false) },
          h('span', { className: 'dwb-rp-mi' }, h('span', { className: 'dwb-rp-mi-name' }, t('rp.commits.all')), h('span', { className: 'dwb-rp-mi-sub' }, t('rp.commits.count', { count: list.length })))),
        commits === undefined ? h('div', { className: 'dwb-rp-menu-note' }, t('rp.commits.loading'))
          : commits.failed ? h('div', { className: 'dwb-rp-menu-note' }, t('rp.commits.failed'))
            : list.map((commit, index) => {
              const ago = reviewAgo(commit.time, now)
              return h(ui.MenuItemButton, {
                key: commit.sha, 'data-commit': commit.sha, current: from >= 0 && to >= 0 && index <= from && index >= to,
                onSelect: event => choose(commit.sha, event?.shiftKey === true),
              }, h('span', { className: 'dwb-rp-mi' },
                h('span', { className: 'dwb-rp-mono dwb-rp-mi-sha' }, commit.short),
                h('span', { className: 'dwb-rp-mi-name' }, commit.subject),
                ago === undefined ? null : h('span', { className: 'dwb-rp-mi-sub' }, t(`rp.time.${ago.unit}`, { n: ago.n }))))
            }),
        commits?.truncated ? h('div', { className: 'dwb-rp-menu-note' }, t('rp.commits.truncated', { count: list.length })) : null,
        h('div', { className: 'dwb-rp-menu-note' }, t('rp.commits.shiftHint'))),
    })
  }

  /**
   * 一个文件：文件头（收起展开、路径、标签、行数、已审阅、这个范围的按钮、更多操作），再是每一处改动。
   * file 是统一后的样子：path、display、status、binary、tooLarge、added、deleted、oldPath，hunks 里每一处带 rows；
   * 轮次文件的 hunks 在读取中、记录缺失或读取失败时分别为 'loading'、'missing'、'error'。
   */
  function RpFile({ controller, comment, file, collapsed, toggle, reviewed, setReviewed, absolute, turn }) {
    const { t, scope, running, busy, sessionId, panelId } = controller
    const actions = fileActions({ scope, file, running })
    const { dir, name } = splitPath(file.display)
    const ref = useRef(null)
    const menuButton = useRef(null)
    const hunks = Array.isArray(file.hunks) ? file.hunks : []
    useEffect(() => {
      if (controller.reveal !== undefined && file.index === controller.reveal.index) ref.current?.scrollIntoView?.({ block: 'start' })
    }, [controller.reveal?.nonce])
    const openMenu = (event, point) => {
      event.preventDefault()
      event.stopPropagation()
      const focused = point === undefined && event.target?.closest?.('button, input')
      const trigger = focused || menuButton.current
      const rect = point === undefined ? trigger?.getBoundingClientRect() : undefined
      controller.openContextMenu(
        { kind: 'file', value: { sessionId, path: absolute ?? file.path, dwbReview: { panel: panelId, path: file.path } } },
        point ?? { x: rect?.left ?? 0, y: rect?.bottom ?? 0 },
        trigger,
      )
    }
    const primary = turn !== undefined
      ? (actions.revert ? h(ui.Button, { variant: 'outline', size: 'sm', disabled: actions.revert.disabled || turn.wholeReverted, onClick: () => { void turn.revert(null) } }, t('rp.revertFile')) : null)
      : actions.stage ? h(ui.Button, { variant: 'outline', size: 'sm', disabled: actions.stage.disabled || busy, onClick: () => { void controller.stage(file.path) } }, t('rp.stage'))
        : actions.unstage ? h(ui.Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: () => { void controller.unstage(file.path) } }, t('rp.unstage')) : null
    const wholeHint = actions.stage ? 'rp.wholeFile.stage' : actions.unstage ? 'rp.wholeFile.unstage' : actions.revert ? 'rp.wholeFile.revert' : undefined
    return h('section', { ref, className: 'dwb-rp-file', 'data-path': file.path, 'data-file-index': file.index },
      h('header', {
        className: 'dwb-rp-fhead', onContextMenu: event => openMenu(event, { x: event.clientX, y: event.clientY }),
        onKeyDown: event => { if (rpContextMenuKey(event)) openMenu(event) },
      },
        h('button', { type: 'button', className: 'dwb-rp-chev', 'aria-expanded': !collapsed, 'aria-label': file.display, onClick: toggle },
          collapsed ? h(ui.IconChevronRightOutlineRegular, { size: 14 }) : h(ui.IconChevronDownOutlineRegular, { size: 14 })),
        h('span', { className: 'dwb-rp-path' }, dir === '' ? null : h('span', { className: 'dwb-rp-dir' }, dir), h('span', { className: 'dwb-rp-fname' }, name)),
        file.status === 'untracked' ? h('span', { className: 'dwb-rp-tag' }, t('rp.untracked')) : null,
        file.status === 'added' ? h('span', { className: 'dwb-rp-tag' }, t('rp.newFile')) : null,
        file.status === 'deleted' ? h('span', { className: 'dwb-rp-tag' }, t('rp.deleted')) : null,
        file.status === 'conflict' ? h('span', { className: 'dwb-rp-tag', 'data-tone': 'warn' }, t('rp.conflict')) : null,
        file.binary ? h('span', { className: 'dwb-rp-tag' }, t('rp.binary')) : null,
        file.binary || file.status === 'conflict' ? null : h(RpCounts, { added: file.added, deleted: file.deleted }),
        h('span', { className: 'dwb-rp-grow' }),
        actions.reviewed ? h(ui.Checkbox, {
          className: 'dwb-rp-check', checked: reviewed, label: t('rp.reviewed'), 'aria-label': t('rp.reviewedAria', { name: file.display }),
          onChange: checked => setReviewed(checked === true),
        }) : null,
        primary,
        h('button', {
          ref: menuButton, type: 'button', className: 'dwb-rp-ib', 'aria-label': t('rp.moreActions', { name: file.display }), 'aria-haspopup': 'menu',
          onClick: event => openMenu(event),
        }, h(ui.IconEllipsisOutlineRegular, { size: 16 }))),
      file.contentFilter && !file.readOnlyReason && !file.unavailable && file.status !== 'conflict'
        ? h('p', { className: 'dwb-rp-note' }, t('rp.err.wholeFileOnly')) : null,
      file.readOnlyReason === 'path-conflict' ? h('p', { className: 'dwb-rp-note' }, t('rp.pathConflict')) : null,
      file.readOnlyReason === 'parent-file' ? h('p', { className: 'dwb-rp-note' }, t('rp.parentFile')) : null,
      file.readOnlyReason === 'hidden-copy' ? h('p', { className: 'dwb-rp-note' }, t('rp.hiddenCopy')) : null,
      file.noTextChange ? h('p', { className: 'dwb-rp-note' }, t('rp.turn.no-text-change')) : null,
      file.oldPath !== undefined ? h('div', { className: 'dwb-rp-info' }, t('rp.renamed', { from: file.oldPath })) : null,
      turn?.header ?? null,
      collapsed ? null : h(Fragment, null,
        file.unavailable ? h('p', { className: 'dwb-rp-note' }, t('rp.err.badPath'))
          : file.binary || file.tooLarge ? h('div', { className: 'dwb-rp-body1' }, wholeHint === undefined ? t(file.binary ? 'rp.binaryBody' : 'rp.tooLargeBody') : `${t(file.binary ? 'rp.binaryBody' : 'rp.tooLargeBody')}${t(wholeHint)}`)
          : typeof file.hunks === 'string' ? h('p', { className: 'dwb-rp-note', role: 'status' },
            t(file.hunks === 'loading' ? 'rp.loading' : file.hunks === 'missing' ? 'review.missingTitle' : 'review.diffFailed'))
            : hunks.map((hunk, at) => h(RpHunk, {
              key: hunk.id, controller, comment, file, hunk, hunkIndex: at, absolute, turn,
            }))))
  }

  /** 一处改动：行区间和这一处的操作，再是代码；评论和写评论的框插在对应的行下面。 */
  function RpHunk({ controller, comment, file, hunk, hunkIndex, absolute, turn }) {
    const { t, scope, running, busy, sessionId, panelId, split, wrap } = controller
    const actions = hunkActions({ scope, file, running })
    const fileKey = turn !== undefined ? file.index : file.path
    const reverted = turn?.hunkReverted(hunkIndex)
    const error = turn?.hunkError(hunkIndex)
    const [activeRow, setActiveRow] = useState(0)
    const attachments = new Map()
    const attach = (row, node) => {
      if (!attachments.has(row)) attachments.set(row, [])
      attachments.get(row).push(node)
    }
    for (const item of comment.comments) {
      const row = item.fileIndex === fileKey ? rpFindCommentRow(hunk, item, comment.scopeText) : undefined
      if (row !== undefined) attach(row, h(RpCommentNote, { key: `c${item.id}`, t, comment: item, controller: comment }))
    }
    if (comment.composer?.fileIndex === fileKey) {
      const row = rpFindCommentRow(hunk, comment.composer, comment.scopeText)
      if (row !== undefined) attach(row, h(RpComposer, { key: 'composer', t, target: comment.composer, controller: comment }))
    }
    const code = (key, rows) => h('div', { key, className: 'dwb-rp-code', 'data-split': split ? 'split' : 'unified', 'data-wrap': wrap ? 'wrap' : undefined }, rows)
    const segments = []
    let rows = []
    hunk.rows.forEach((row, at) => {
      rows.push(h(RpRow, {
        key: at, t, row, split,
        tabIndex: at === Math.min(activeRow, hunk.rows.length - 1) ? 0 : -1,
        onFocus: () => setActiveRow(at),
        selected: comment.selected?.fileIndex === fileKey && comment.selected.line === rpCommentLine(row) && comment.selected.side === rpCommentSide(row),
        onSelect: () => comment.select(fileKey, row),
        onComment: () => comment.open(file, hunk, row),
      }))
      const extra = attachments.get(row)
      if (extra !== undefined) {
        segments.push(code(`s${at}`, rows), ...extra)
        rows = []
      }
    })
    if (rows.length > 0) segments.push(code('end', rows))
    const open = (event, keyboard = false) => {
      event.preventDefault()
      event.stopPropagation()
      const picked = Number(event.target?.closest?.('[data-line]')?.dataset?.line)
      const line = Number.isInteger(picked) ? picked : undefined
      const pickedOld = Number(event.target?.closest?.('[data-old-line]')?.dataset?.oldLine)
      const oldLine = Number.isInteger(pickedOld) ? pickedOld : undefined
      const trigger = keyboard ? event.target : event.target?.closest?.('[data-line], [data-old-line]')?.querySelector('.dwb-rp-pick')
        ?? event.currentTarget?.querySelector?.('.dwb-rp-pick[tabindex="0"]')
      const rect = keyboard ? trigger.getBoundingClientRect() : undefined
      controller.openContextMenu(
        { kind: 'file', value: { sessionId, path: absolute ?? file.path, line: line ?? (hunk.newLines > 0 ? hunk.newStart : oldLine ?? hunk.oldStart), dwbReview: { panel: panelId, path: file.path, hunk: hunk.id, line, oldLine } } },
        { x: rect?.left ?? event.clientX, y: rect?.bottom ?? event.clientY },
        trigger,
      )
    }
    const onKeyDown = (event) => {
      if (rpContextMenuKey(event)) {
        open(event, true)
        return
      }
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || !event.target?.classList?.contains('dwb-rp-pick')) return
      const key = event.key
      if (key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'Home' && key !== 'End') return
      const buttons = Array.from(event.currentTarget.querySelectorAll('.dwb-rp-pick'))
      const index = buttons.indexOf(event.target)
      const next = key === 'Home' ? 0 : key === 'End' ? buttons.length - 1 : index + (key === 'ArrowUp' ? -1 : 1)
      event.preventDefault()
      buttons[next]?.focus()
    }
    return h('div', { className: 'dwb-rp-hunkwrap', 'data-hunk': hunk.id, onContextMenu: event => open(event), onKeyDown },
      reverted !== undefined
        ? h('div', { className: 'dwb-rp-strip' }, h(ui.IconCheckOutlineRegular, { size: 14 }), h('span', null, t('review.revertedStrip', { what: revertWhat(t, reverted) })),
          h('span', { className: 'dwb-rp-grow' }), h(ui.Button, { variant: 'ghost', size: 'sm', disabled: running, onClick: () => { void turn.undo(hunkIndex) } }, t('rp.undo')))
        : h('div', { className: 'dwb-rp-hunk' },
          h('span', { className: 'dwb-rp-range' }, rpHunkRange(t, hunk)),
          h('span', { className: 'dwb-rp-grow' }),
          actions.stage ? h(ui.Button, { variant: 'ghost', size: 'sm', disabled: actions.stage.disabled || busy, onClick: () => { void controller.stage(file.path, hunk.id) } }, t('rp.stageHunk')) : null,
          actions.unstage ? h(ui.Button, { variant: 'ghost', size: 'sm', disabled: busy, onClick: () => { void controller.unstage(file.path, hunk.id) } }, t('rp.unstageHunk')) : null,
          actions.revert ? h(ui.Button, {
            variant: 'ghost', size: 'sm', disabled: actions.revert.disabled || busy || turn?.wholeReverted === true,
            onClick: () => turn !== undefined ? turn.revert(hunkIndex) : controller.revert(file.path, hunk),
          }, t('rp.revertHunk')) : null),
      error !== undefined ? h('div', { className: 'dwb-rp-notice', 'data-tone': 'error', role: 'alert' }, h(ui.IconWarningOutlineRegular, { size: 14 }), h('span', null, error)) : null,
      segments)
  }

  /**
   * 一行代码：单栏是「旧行号 新行号 标记 内容」，左右对比各一栏。标记（加号、减号）由样式按 data-tone 画，复制代码时不带上。
   * 行号可选中这一行。选中后显示添加评论按钮。
   */
  function RpRow({ t, row, split, selected, tabIndex, onFocus, onSelect, onComment }) {
    const added = row.old === undefined
    const removed = row.cur === undefined
    const tone = added ? 'add' : removed ? 'del' : undefined
    const no = number => h('span', { className: 'dwb-rp-no' }, number === undefined ? '' : String(number))
    const line = String(rpCommentLine(row))
    const number = h('span', { className: 'dwb-rp-no dwb-rp-gutter' },
      h('button', {
        type: 'button', className: 'dwb-rp-pick', tabIndex, 'aria-pressed': selected === true,
        'aria-label': t(removed ? 'rp.comment.selectOld' : 'review.selectLine', { line }),
        'aria-keyshortcuts': 'ArrowUp ArrowDown Home End Shift+F10', onFocus, onClick: onSelect,
      }, line),
      selected === true ? h('button', { type: 'button', className: 'dwb-rp-plus', 'aria-label': t(removed ? 'rp.comment.addOld' : 'review.commentAria', { line }), onClick: onComment }, h(ui.IconPlusOutlineRegular, { size: 12 })) : null)
    const original = removed ? number : no(row.old)
    const current = removed ? no(row.cur) : number
    const mark = h('span', { className: 'dwb-rp-mk', 'aria-hidden': true })
    const props = { className: 'dwb-rp-ln', 'data-tone': tone, 'data-line': row.cur, 'data-old-line': removed ? row.old : undefined }
    if (split) {
      return h('div', props,
        added ? h('span', { className: 'dwb-rp-cell' }) : h('span', { className: 'dwb-rp-cell', 'data-tone': removed ? 'del' : undefined }, original, mark, h('span', { className: 'dwb-rp-text' }, row.text)),
        removed ? h('span', { className: 'dwb-rp-cell' }) : h('span', { className: 'dwb-rp-cell', 'data-tone': added ? 'add' : undefined }, current, mark, h('span', { className: 'dwb-rp-text' }, row.text)))
    }
    return h('div', props, original, current, mark, h('span', { className: 'dwb-rp-text' }, row.text))
  }

  /** 已添加的评论（行下面，可编辑、删除）。 */
  function RpCommentNote({ t, comment, controller, detached = false }) {
    return h('div', { className: 'dwb-rp-cnote', 'data-testid': 'dwb-review-comment' },
      h('div', { className: 'dwb-rp-cnote-head' },
        h('span', null, detached ? `${comment.display} · ${rpCommentAt(t, comment)}` : rpCommentAt(t, comment)),
        h('span', { className: 'dwb-rp-grow' }),
        h('button', { type: 'button', className: 'dwb-linklike', onClick: () => controller.edit(comment) }, t('review.commentEdit')),
        h('button', { type: 'button', className: 'dwb-linklike', onClick: () => controller.remove(comment) }, t('review.commentDelete'))),
      detached ? h('code', { className: 'dwb-rp-cnote-text' }, comment.snippet) : null,
      h('p', { className: 'dwb-rp-cnote-text' }, comment.text))
  }

  /** 写评论的框（点了某行的「+」或编辑后出现）。 */
  function RpComposer({ t, target, controller, detached = false }) {
    const [draft, setDraft] = useState(controller.draft)
    const input = useRef(null)
    useEffect(() => {
      setDraft(controller.draft())
      controller.focus(target, input.current)
    }, [target])
    const type = (event) => {
      const text = event.target.value
      setDraft(text)
      controller.type(target, text)
    }
    const label = detached ? `${target.display} · ${rpCommentAt(t, target)}` : rpCommentAt(t, target)
    return h('div', { className: 'dwb-rp-cbox', 'data-testid': 'dwb-review-composer' },
      h('div', { className: 'dwb-rp-cnote-head' }, label),
      detached ? h('code', { className: 'dwb-rp-cnote-text' }, target.snippet) : null,
      h('textarea', { ref: input, className: 'dwb-rp-input', value: draft, rows: 2, 'aria-label': label, placeholder: t('review.commentPlaceholder'), onChange: type }),
      h('div', { className: 'dwb-rp-row-end' },
        h(ui.Button, { variant: 'ghost', size: 'sm', onClick: () => controller.close() }, t('review.commentCancel')),
        h(ui.Button, { variant: 'primary', size: 'sm', disabled: draft.trim() === '', onClick: () => controller.save(target, draft.trim()) }, t(target.id === undefined ? 'review.commentAdd' : 'review.commentSave'))))
  }

  /** 底栏：攒着的评论，「添加到输入框」「发送消息」（进行中写「排队发送」）。发出后只清掉发出去时一模一样的那些。 */
  function RpFooter({ controller, comment, message, inputActions, onSent }) {
    const { t, running, app, sessionId } = controller
    const { key, sending } = comment
    const [error, setError] = useState(undefined)
    const send = async () => {
      if (message === undefined || roundCommentState(key).sending) return
      const sent = [...comment.comments]
      updateRoundCommentState(key, { sending: true })
      const reason = await sendUserMessage(app, sessionId, message, 'review.disconnected')
      updateRoundCommentState(key, { sending: false })
      if (reason === undefined) {
        clearSentRoundComments(key, sent)
        onSent?.()
        setError(undefined)
      } else {
        setError(t('review.sendFailed', { reason }))
      }
    }
    return h('footer', { className: 'dwb-rp-foot' },
      h('span', { className: 'dwb-rp-meta' }, t('review.footerComments', { n: comment.comments.length })),
      error !== undefined ? h('span', { className: 'dwb-rp-error', role: 'alert' }, error) : null,
      h('span', { className: 'dwb-rp-grow' }),
      h(ui.Button, {
        variant: 'ghost', size: 'sm', disabled: message === undefined || sending,
        // 末尾带换行（同「回复」）：再添加一段时从新的一行开始，不接在这段后面。
        onClick: () => setError(insertIntoDraft(inputActions, `${message}\n`) ? undefined : t('review.toDraftFailed')),
      }, t('review.toDraft')),
      h(ui.Button, { variant: 'primary', size: 'sm', disabled: message === undefined || sending, onClick: () => { void send() } }, running ? t('review.queueSend') : t('review.send')))
  }

  /** 第 N 轮改动：DSH 的改动摘要和差异，回退、撤销走改动审阅的路由；评论和回退的变化一起发（照改动审阅原来的做法）。 */
  function RpTurnView({ controller, turnData, inputActions }) {
    const { t, app, scope, sessionId, running } = controller
    const roundKey = `${sessionId}/${scope.seq}`
    const summary = turnData?.seq === scope.seq ? turnData.summary : 'loading'
    const files = typeof summary === 'object' ? summary.files : []
    const comment = useRpComments(roundKey)
    const [seen, setSeen] = useState(() => rpTurnSeen(roundKey))
    const [collapsed, setCollapsed] = useState(() => new Set())
    const [sentReverts, setSentReverts] = useState(() => sentRevertsByRound.get(roundKey) ?? new Map())
    const shown = files.map((file, index) => {
      const raw = turnData?.diffs.get(index)
      return {
        path: file.path, display: file.display, index,
        noTextChange: raw?.kind === 'text' && raw.before === raw.after && raw.hunks.length === 0,
        status: raw?.before === false ? 'added' : raw?.after === false ? 'deleted' : 'modified',
        binary: file.binary === true || raw?.kind === 'binary', tooLarge: file.oversized === true || raw?.kind === 'oversized', added: file.added, deleted: file.deleted,
        hunks: typeof raw !== 'object' ? raw ?? 'loading'
          : raw.kind === 'text' ? raw.hunks.map((hunk, at) => ({ ...hunk, id: `t${at}`, rows: hunkRows(hunk) })) : [],
      }
    })
    const isCollapsed = index => (seen.has(index) ? !collapsed.has(`open:${index}`) : collapsed.has(index))
    useEffect(() => {
      shown.forEach((file) => {
        if (!isCollapsed(file.index) && file.hunks === 'loading' && turnData?.diffs.get(file.index) === undefined && !file.binary && !file.tooLarge) void controller.loadTurnDiff(file.index)
      })
    }, [summary, seen, collapsed])
    const reverts = turnData?.reverts ?? []
    const panelRef = useRef(undefined)
    const turnOf = index => ({
      wholeReverted: reverts.some(item => item.fileIndex === index && item.hunkIndex === null),
      revert: hunkIndex => controller.turnAction('api/dsh-workbench.review.revert', index, hunkIndex),
      undo: hunkIndex => controller.turnAction('api/dsh-workbench.review.undo', index, hunkIndex),
      hunkReverted: hunkIndex => reverts.find(item => item.fileIndex === index && item.hunkIndex === hunkIndex),
      hunkError: hunkIndex => turnData?.errors.get(`${index}:${hunkIndex}`),
    })
    panelRef.current = {
      id: controller.panelId, t, scope, running,
      fileOf: path => shown.find(file => file.path === path),
      revert: (file, hunk) => turnOf(file.index).revert(hunk === undefined ? null : Number(hunk.id.slice(1))),
      comment: comment.open,
    }
    useRpFileMenu(controller, panelRef)
    const news = revertNews(reverts, sentReverts, turnData?.revertsLoaded === true)
    const said = item => ({ display: item.display, description: revertWhat(t, item) })
    const message = composeReviewMessage({
      locale: rpLocale(app),
      turn: scope.turn,
      comments: comment.comments,
      reverts: news.pending.map(said),
      undoneReverts: news.undone.map(said),
    })
    const toggleSeen = (index, on) => setSeen((current) => {
      const next = new Set(current)
      if (on) next.add(index)
      else next.delete(index)
      rpSetTurnSeen(roundKey, next)
      return next
    })
    useEffect(() => { controller.touchReviewed() }, [seen])
    if (summary === 'loading') return h('p', { className: 'dwb-rp-note' }, t('review.loading'))
    if (summary === 'error') return h('div', { className: 'dwb-rp-empty', role: 'alert' },
      h('b', null, t('review.summaryFailed')), h('span', null, t('review.refreshHint')))
    if (summary === 'missing') return h('div', { className: 'dwb-rp-empty' }, h('b', null, t('review.missingTitle')), h('span', null, t('review.missingBody')))
    return h(Fragment, null,
      summary.total > files.length ? h('div', { className: 'dwb-rp-info', role: 'status' },
        t('rp.filesTruncated', { n: files.length, total: summary.total })) : null,
      h('div', { className: 'dwb-rp-files', 'data-rp-panel': controller.panelId },
        shown.map((file) => {
          const index = file.index
          const whole = reverts.find(item => item.fileIndex === index && item.hunkIndex === null)
          const wholeError = turnData.errors.get(`${index}:w`)
          return h(RpFile, {
            key: `${index}:${file.path}`, controller, comment, file,
            turn: {
              ...turnOf(index),
              header: whole === undefined && wholeError === undefined ? null : h(Fragment, null,
                whole !== undefined ? h('div', { className: 'dwb-rp-strip' }, h(ui.IconCheckOutlineRegular, { size: 14 }), h('span', null, t('review.revertedStrip', { what: revertWhat(t, whole) })),
                  h('span', { className: 'dwb-rp-grow' }), h(ui.Button, { variant: 'ghost', size: 'sm', disabled: running, onClick: () => { void turnOf(index).undo(null) } }, t('rp.undo'))) : null,
                wholeError !== undefined ? h('div', { className: 'dwb-rp-notice', 'data-tone': 'error', role: 'alert' }, h(ui.IconWarningOutlineRegular, { size: 14 }), h('span', null, wholeError)) : null),
            },
            collapsed: isCollapsed(index),
            toggle: () => setCollapsed((current) => {
              const next = new Set(current)
              const key = seen.has(index) ? `open:${index}` : index
              if (next.has(key)) next.delete(key)
              else next.add(key)
              return next
            }),
            reviewed: seen.has(index), setReviewed: on => toggleSeen(index, on),
          })
        })),
      h(RpFooter, {
        controller, comment, message, inputActions,
        onSent: () => {
          // 记下这一轮报过的回退：现在的整份清单就是模型知道的样子；清单还没读到时不动已报表。
          if (turnData?.revertsLoaded !== true) return
          const now = sentRevertsOf(reverts)
          sentRevertsByRound.set(roundKey, now)
          setSentReverts(now)
        },
      }))
  }

  /** 对话框：全部回退的确认、提交和在此建分支。 */
  function RpDialog({ controller, dialog, diff }) {
    if (dialog.kind === 'revert-all') return h(RpRevertAllDialog, { controller, dialog, diff })
    if (dialog.kind === 'commit') return h(RpCommitDialog, { controller, diff, dialog })
    if (dialog.kind === 'branch') return h(RpBranchDialog, { controller })
    return null
  }

  /** 全部回退：先确认，按钮写清回退几个文件，说明未跟踪的文件移到废纸篓。 */
  function RpRevertAllDialog({ controller, dialog, diff }) {
    const { t } = controller
    const { summary } = dialog
    const close = () => controller.setDialog(undefined)
    return h(ui.Modal, {
      open: true, onClose: close, title: t('rp.revertAll.title'), closeLabel: t('rp.close'), className: 'dwb-rp-dialog',
      footer: h(Fragment, null,
        h(ui.Button, { variant: 'outline', onClick: close }, t('rp.cancel')),
        h(ui.Button, {
          variant: 'primary', className: 'dwb-rp-danger', disabled: controller.running || controller.busy,
          onClick: () => {
            close()
            if (controller.repo.id !== dialog.repoId || controller.scope.kind !== dialog.scope || diff.version !== dialog.version) {
              controller.setNotice({ tone: 'error', text: t('rp.err.stale') })
              return
            }
            void controller.revert(undefined, undefined, summary.count)
          },
        }, t('rp.revertAll.confirm', { n: summary.count }))),
    },
    h('p', { className: 'dwb-rp-dlg-p' }, t('rp.revertAll.body', { n: summary.count }),
      summary.untracked.length > 0 ? t('rp.revertAll.untracked', { paths: summary.untracked.join('、') }) : null))
  }

  /** 提交框显示实际推送目标。钩子失败时保留提交信息并显示输出。 */
  function RpCommitDialog({ controller, diff, dialog }) {
    const { t } = controller
    const { repo, sessionId, version, files, totals } = dialog
    const current = controller.repo
    const ready = current && diff.phase === 'ready'
    const matches = Boolean(ready && current.id === repo.id && controller.scope.kind === 'staged'
      && current.headOid === repo.headOid && current.branch === repo.branch && diff.version === version)
    const [message, setMessage] = useState('')
    const [pushSelected, setPush] = useState(false)
    const pushTarget = repo.pushTarget
    const push = pushTarget != null && pushSelected
    const [phase, setPhase] = useState('idle')
    const [failure, setFailure] = useState(undefined)
    const [generation, setGeneration] = useState(undefined)
    const jobRef = useRef(undefined)
    const finish = (job) => {
      if (jobRef.current !== job) return false
      jobRef.current = undefined
      setPhase('idle')
      return true
    }
    const cancel = async (job) => {
      job.stopped = true
      job.poll.abort()
      if (job.requestId === undefined || job.cancelSent) return
      job.cancelSent = true
      const result = await controller.post({ action: 'cancel-generate', requestId: job.requestId, sessionId, repo: repo.id })
      if (!result.ok && result.code !== 'not-found') {
        job.cancelSent = false
        if (jobRef.current === job) {
          setPhase('generating')
          setGeneration({ tone: 'error', text: t('rp.commit.stopFailed', { reason: rpErrorText(t, result, 'cancel-generate') }) })
        }
        return
      }
      if (finish(job)) setGeneration({ tone: 'note', text: t('rp.commit.generateCancelled') })
    }
    useEffect(() => () => {
      const job = jobRef.current
      jobRef.current = undefined
      if (job !== undefined) void cancel(job)
    }, [])
    const close = () => { if (phase !== 'committing') controller.setDialog(undefined) }
    const generate = async () => {
      if (!matches || jobRef.current !== undefined || phase !== 'idle') return
      const job = { requestId: undefined, stopped: false, cancelSent: false, poll: new AbortController() }
      jobRef.current = job
      setGeneration(undefined)
      setPhase('generating')
      const started = await controller.post({ action: 'generate-message', sessionId, repo: repo.id, version })
      if (!started.ok) {
        if (started.code === 'stale' && finish(job)) {
          setGeneration({ tone: 'error', text: t('rp.commit.reviewAgain') })
          await controller.afterWrite()
          return
        }
        if (finish(job)) setGeneration(job.stopped
          ? { tone: 'note', text: t('rp.commit.generateCancelled') }
          : { tone: 'error', text: t('rp.commit.generateFailed', { reason: rpErrorText(t, started, 'generate-message') }) })
        return
      }
      job.requestId = started.requestId
      if (job.stopped) {
        await cancel(job)
        return
      }
      while (!job.stopped) {
        const state = await rpGet({ requestId: job.requestId }, job.poll.signal)
        if (job.stopped) return
        if (!state.ok && state.code !== 'not-found') {
          // 查询失败不代表作业已经退出，保留停止按钮和卸载时的取消路径。
          setGeneration({ tone: 'error', text: t('rp.commit.pollFailed') })
          return
        }
        if (!state.ok || state.status !== 'running') {
          if (!finish(job)) return
          if (state.ok && state.status === 'done' && typeof state.message === 'string') setMessage(state.message)
          else if (state.ok && state.status === 'cancelled') setGeneration({ tone: 'note', text: t('rp.commit.generateCancelled') })
          else setGeneration({ tone: 'error', text: t('rp.commit.generateFailed', { reason: state.ok ? state.reason ?? state.status : rpErrorText(t, state, 'generate-message') }) })
          return
        }
        await new Promise(resolve => setTimeout(resolve, RP_GENERATE_POLL_MS))
      }
    }
    const stop = () => {
      const job = jobRef.current
      if (job === undefined) return
      setPhase('stopping')
      void cancel(job)
    }
    const submit = async () => {
      if (!matches || phase !== 'idle') return
      setPhase('committing')
      setFailure(undefined)
      const expected = { version, branch: repo.branch, head: repo.head, pushTarget }
      const result = await controller.post({ action: 'commit', sessionId, repo: repo.id, message, push, expected })
      setPhase('idle')
      if (!result.ok) {
        setFailure(result)
        await controller.afterWrite()
        return
      }
      const sha = String(result.sha ?? '').slice(0, 7)
      controller.setDialog(undefined)
      controller.setNotice(result.pushed === true ? { tone: 'ok', text: t('rp.commit.donePushed', { sha }) }
        : result.pushError !== undefined ? { tone: 'error', text: t('rp.commit.pushFailedAfter', { sha, reason: t(reviewErrorKey(result.pushError)) }) }
          : { tone: 'ok', text: t('rp.commit.done', { sha }) })
      await controller.afterWrite()
    }
    const upstreamNote = push ? t(pushTarget.setUpstream ? 'rp.commit.setUpstream' : 'rp.commit.pushTarget', { target: `${pushTarget.remote}/${pushTarget.branch}` }) : undefined
    const generating = phase === 'generating'
    return h(ui.Modal, {
      open: true, onClose: close, title: t('rp.commit.title', { n: files }), closeLabel: t('rp.close'), className: 'dwb-rp-dialog',
      footer: h(Fragment, null,
        h(ui.Button, { variant: 'outline', disabled: phase === 'committing', onClick: close }, t('rp.cancel')),
        h(ui.Button, { variant: 'primary', disabled: !matches || message.trim() === '' || phase !== 'idle', onClick: () => { void submit() } }, push ? t('rp.commit.submitPush') : t('rp.commit.submit'))),
    },
    h('p', { className: 'dwb-rp-dlg-meta' }, h('span', { className: 'dwb-rp-mono' }, repo.branch ?? ''), h(RpCounts, { added: totals.added, deleted: totals.deleted })),
    h('div', { className: 'dwb-rp-dlg-lab' }, h('span', null, t('rp.commit.message')), h('span', { className: 'dwb-rp-grow' }),
      generating
        ? h(ui.Button, { variant: 'ghost', size: 'sm', onClick: () => { void stop() } }, t('rp.commit.stopGenerate'))
        : h(ui.Button, { variant: 'ghost', size: 'sm', icon: h(ui.IconEnhanceOutlineRegular, { size: 14 }), disabled: !matches || phase !== 'idle', onClick: () => { void generate() } }, t('rp.commit.generate'))),
    h('textarea', {
      className: 'dwb-rp-input dwb-rp-commit-input', value: message, rows: 5, placeholder: t('rp.commit.placeholder'), 'aria-label': t('rp.commit.message'),
      readOnly: generating, onChange: event => setMessage(event.target.value),
    }),
    !ready ? h('div', { className: 'dwb-rp-dlg-error', role: 'alert' },
      t('rp.commit.unverified'), h(ui.Button, { size: 'sm', variant: 'outline', onClick: controller.refresh }, t('rp.refresh'))) : null,
    ready && !matches && failure?.code !== 'stale' ? h('p', { className: 'dwb-rp-dlg-error', role: 'alert' }, t('rp.commit.changed')) : null,
    generating ? h('p', { className: 'dwb-rp-dlg-small', role: 'status' }, t('rp.commit.generating')) : null,
    phase === 'stopping' ? h('p', { className: 'dwb-rp-dlg-small', role: 'status' }, t('rp.commit.stopping')) : null,
    generation !== undefined ? h('p', { className: 'dwb-rp-dlg-small', 'data-tone': generation.tone, role: generation.tone === 'error' ? 'alert' : 'status' }, generation.text) : null,
    pushTarget != null ? h(ui.Checkbox, { className: 'dwb-rp-check', checked: push, label: t('rp.commit.push'), onChange: checked => setPush(checked === true) }) : null,
    upstreamNote !== undefined ? h('p', { className: 'dwb-rp-dlg-small' }, upstreamNote) : null,
    phase === 'committing' ? h('p', { className: 'dwb-rp-dlg-small', role: 'status' }, t('rp.commit.committing')) : null,
    failure !== undefined ? h('div', { className: 'dwb-rp-dlg-error', role: 'alert' },
      h('p', null, rpErrorText(t, failure, 'commit')),
      ['commit-failed', 'hook-failed'].includes(failure.code) && failure.detail ? h(Fragment, null, h('p', { className: 'dwb-rp-dlg-small' }, t('rp.commit.gitOutput')), h('pre', { className: 'dwb-rp-pre' }, failure.detail)) : null) : null)
  }

  /** 在此建分支：名字由宿主用 git check-ref-format --branch 校验，不合法时写在框里。 */
  function RpBranchDialog({ controller }) {
    const { t, sessionId } = controller
    const [repo, setRepo] = useState(controller.repo)
    const [name, setName] = useState('')
    const [failure, setFailure] = useState(undefined)
    const [working, setWorking] = useState(false)
    useEffect(() => {
      if (failure?.code === 'stale' && controller.repo?.id === repo.id) setRepo(controller.repo)
    }, [failure, controller.repo])
    const close = () => controller.setDialog(undefined)
    const create = async () => {
      setWorking(true)
      const expected = { headOid: repo.headOid, branch: repo.branch, detached: repo.detached }
      const result = await controller.post({ action: 'create-branch', sessionId, repo: repo.id, name: name.trim(), expected })
      if (result.code === 'stale') await controller.afterWrite()
      setWorking(false)
      if (!result.ok) {
        setFailure(result)
        return
      }
      close()
      controller.setNotice({ tone: 'ok', text: t('rp.branch.created', { branch: result.branch }) })
      await controller.afterWrite()
    }
    return h(ui.Modal, {
      open: true, onClose: close, title: t('rp.branch.title'), closeLabel: t('rp.close'), className: 'dwb-rp-dialog',
      footer: h(Fragment, null,
        h(ui.Button, { variant: 'outline', onClick: close }, t('rp.cancel')),
        h(ui.Button, { variant: 'primary', disabled: name.trim() === '' || working, onClick: () => { void create() } }, t('rp.branch.create'))),
    },
    h('p', { className: 'dwb-rp-dlg-p' }, t('rp.branch.note', { head: repo.head ?? '' })),
    h('label', { className: 'dwb-rp-dlg-field' }, h('span', null, t('rp.branch.name')),
      h('input', {
        className: 'dwb-rp-branch-input', value: name, autoFocus: true, spellCheck: false,
        onChange: (event) => {
          setName(event.target.value)
          setFailure(undefined)
        },
      })),
    failure !== undefined ? h('p', { className: 'dwb-rp-dlg-small', 'data-tone': 'error', role: 'alert' }, rpErrorText(t, failure, 'create-branch')) : null)
  }

  /** 本面板自己的样式（style.js 是共用文件，面板的样式从模块里挂）。颜色只用 DSH 的 --dsw-alias-* 变量，跟随深浅色。 */
  const REVIEW_PANEL_CSS = `
  .dwb-rp{box-sizing:border-box;height:100%;min-height:0;display:flex;flex-direction:column;container:dwb-rp/inline-size;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}
  .dwb-rp *{box-sizing:border-box}
  .dwb-rp-tool{flex:none;display:flex;align-items:center;gap:8px;min-width:0;padding:8px 10px 8px 14px;border-bottom:.5px solid var(--dsw-alias-border-l1)}
  .dwb-rp-tool>*{flex:none}
  .dwb-rp-tool>.dwb-rp-grow{flex:1 1 auto}
  .dwb-rp-tool>.dwb-rp-sum{flex:0 1 auto}
  .dwb-rp-tool>.dwb-rp-scope-menu,.dwb-rp-tool>.dwb-rp-repo-menu{flex:0 1 auto;min-width:32px;max-width:180px}
  .dwb-rp-scope{display:inline-flex;align-items:center;gap:4px;height:28px;max-width:180px;min-width:0;padding:0 6px 0 10px;border-radius:var(--dsw-radius-sm);border:0;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;font-weight:500;white-space:nowrap;cursor:pointer}
  .dwb-rp-scope-menu>.dwb-rp-scope,.dwb-rp-repo-menu>.dwb-rp-scope{max-width:min(180px,100%)}
  .dwb-rp-scope>span{min-width:0;overflow:hidden;text-overflow:ellipsis}
  .dwb-rp-scope>svg{flex:none;color:var(--dsw-alias-label-tertiary)}
  .dwb-rp-scope[aria-expanded=true],.dwb-rp-scope:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-rp-scope:disabled{cursor:default;opacity:.6}
  .dwb-rp-sum{display:inline-flex;align-items:baseline;gap:8px;min-width:0;overflow:hidden;font-size:12px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
  .dwb-rp-cnt{display:inline-flex;gap:6px;font-family:var(--ds-font-family-code,ui-monospace,monospace);font-size:12px;white-space:nowrap}
  .dwb-rp-add{color:var(--dsw-alias-state-success-primary)}
  .dwb-rp-del{color:var(--dsw-alias-state-error-primary)}
  .dwb-rp-meta{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
  .dwb-rp-grow{flex:1 1 auto}
  .dwb-rp-ib{display:inline-grid;place-items:center;width:28px;height:28px;padding:0;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;flex:none}
  .dwb-rp-ib:hover{background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-rp-ib[aria-pressed=true],.dwb-rp-ib[aria-expanded=true]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
  .dwb-rp :focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
  .dwb-rp-view-menu,.dwb-rp-narrow{display:none}
  @container dwb-rp (max-width:479px){.dwb-rp-wide{display:none}.dwb-rp-view-menu,.dwb-rp-narrow{display:inline-grid}}
  /* 右侧栏拖到最窄（300）时，分支栏的按钮换到第二行，分支名不被挤成一两个字。 */
  @container dwb-rp (max-width:379px){.dwb-rp-git{flex-wrap:wrap;row-gap:4px}}
  .dwb-rp-mi{display:flex;align-items:baseline;gap:10px;min-width:0;width:100%}
  .dwb-rp-mi-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .dwb-rp-mi-sha{flex:none;font-size:12px;color:var(--dsw-alias-label-tertiary)}
  .dwb-rp-mi-sub{margin-left:auto;flex:none;padding-left:12px;font-size:12px;color:var(--dsw-alias-label-caption)}
  .dwb-rp-menu-root{display:grid;gap:1px;min-width:260px;max-width:340px}
  .dwb-rp-menu-search{padding:2px 2px 4px}
  .dwb-rp-menu-label{padding:6px 10px 2px;font-size:12px;color:var(--dsw-alias-label-caption)}
  .dwb-rp-menu-note{padding:6px 10px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
  .dwb-rp-mi-branch{white-space:normal;overflow-wrap:anywhere}
  .dwb-rp-git{flex:none;display:flex;align-items:center;gap:8px;min-width:0;padding:6px 10px 6px 14px;border-bottom:.5px solid var(--dsw-alias-border-l1);font-size:12px;color:var(--dsw-alias-label-secondary)}
  .dwb-rp-git>*{flex:none}
  .dwb-rp-git>.dwb-rp-grow{flex:1 1 auto}
  .dwb-rp-git>.dwb-rp-branch{flex:0 1 auto}
  .dwb-rp-git>.dwb-rp-base-menu{flex:0 1 auto;min-width:32px;max-width:160px}
  .dwb-rp-git>.dwb-rp-commits-menu{max-width:160px}
  .dwb-rp-branch{min-width:0;display:inline-flex;align-items:center;gap:6px;overflow:hidden;font-family:var(--ds-font-family-code,ui-monospace,monospace);font-size:12px;color:var(--dsw-alias-label-secondary)}
  .dwb-rp-branch>svg{flex:none;color:var(--dsw-alias-label-tertiary)}
  .dwb-rp-branch>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .dwb-rp-ahead{font-family:var(--ds-font-family-code,ui-monospace,monospace);font-size:12px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
  .dwb-rp-tag{flex:none;font-size:12px;line-height:16px;color:var(--dsw-alias-label-tertiary);border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xs);padding:0 6px;white-space:nowrap}
  .dwb-rp-tag[data-tone=warn]{color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 12%,transparent);border:none}
  .dwb-rp-picker{display:inline-flex;align-items:center;gap:4px;height:26px;max-width:min(160px,100%);min-width:0;padding:0 6px 0 9px;border-radius:var(--dsw-radius-sm);border:0;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;white-space:nowrap;cursor:pointer}
  .dwb-rp-picker>span{min-width:0;overflow:hidden;text-overflow:ellipsis}
  .dwb-rp-picker>svg{flex:none;color:var(--dsw-alias-label-tertiary)}
  .dwb-rp-picker[aria-expanded=true],.dwb-rp-picker:hover{background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-rp-mono{font-family:var(--ds-font-family-code,ui-monospace,monospace)}
  .dwb-rp-check{font-size:12px;white-space:nowrap}
  .dwb-rp-info{flex:none;padding:6px 14px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);border-bottom:.5px solid var(--dsw-alias-border-l1)}
  .dwb-rp-file>.dwb-rp-info{padding-left:38px}
  .dwb-rp-banner{flex:none;display:flex;gap:8px;align-items:flex-start;padding:9px 14px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-state-warn-tertiary);border-bottom:.5px solid var(--dsw-alias-border-l1)}
  .dwb-rp-banner>svg{flex:none;margin-top:2px;color:var(--dsw-alias-state-warn-primary)}
  .dwb-rp-strip{flex:none;display:flex;align-items:center;gap:8px;min-width:0;min-height:36px;padding:2px 10px 2px 14px;font-size:13px;color:var(--dsw-alias-label-secondary);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 10%,transparent);border-bottom:.5px solid var(--dsw-alias-border-l1)}
  .dwb-rp-strip>svg{flex:none;color:var(--dsw-alias-state-success-primary)}
  .dwb-rp-strip>span:not(.dwb-rp-grow){min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .dwb-rp-notice{flex:none;display:flex;gap:8px;align-items:flex-start;padding:8px 10px 8px 14px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);border-bottom:.5px solid var(--dsw-alias-border-l1)}
  .dwb-rp-notice>svg{flex:none;margin-top:3px}
  .dwb-rp-notice[data-tone=ok]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 10%,transparent)}
  .dwb-rp-notice[data-tone=ok]>svg{color:var(--dsw-alias-state-success-primary)}
  .dwb-rp-notice[data-tone=error]{color:var(--dsw-alias-label-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent)}
  .dwb-rp-notice[data-tone=error]>svg{color:var(--dsw-alias-state-error-primary)}
  .dwb-rp-notice-body{display:grid;gap:4px;min-width:0}
  .dwb-rp-pre{margin:0;padding:6px 8px;border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-markdown-code-block);font-family:var(--ds-font-family-code,ui-monospace,monospace);font-size:12px;line-height:18px;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary);max-height:180px;overflow:auto}
  .dwb-rp-note{margin:0;padding:10px 14px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
  .dwb-rp-empty{flex:1 1 auto;display:grid;gap:6px;justify-items:center;align-content:start;text-align:center;padding:40px 24px;color:var(--dsw-alias-label-tertiary);font-size:13px}
  .dwb-rp>.dwb-rp-note{flex:1 1 auto}
  .dwb-rp-empty>b{color:var(--dsw-alias-label-primary);font-weight:500;font-size:14px}
  .dwb-rp-empty>button{margin-top:6px}
  .dwb-rp-files{flex:1 1 auto;min-height:0;overflow-y:auto;scroll-padding-top:36px;display:flex;flex-direction:column}
  .dwb-rp-file{display:flex;flex-direction:column;min-width:0}
  .dwb-rp-fhead{position:sticky;top:0;z-index:2;display:flex;align-items:center;gap:8px;min-height:36px;min-width:0;padding:5px 10px 5px 8px;background:var(--dsw-alias-bg-layer-1);border-top:.5px solid var(--dsw-alias-border-l2);border-bottom:.5px solid var(--dsw-alias-border-l2);font-size:12px}
  .dwb-rp-file:first-child>.dwb-rp-fhead{border-top:none}
  .dwb-rp-fhead>*{flex:none}
  .dwb-rp-fhead>.dwb-rp-path{flex:0 1 auto;min-width:0}
  .dwb-rp-fhead>.dwb-rp-grow{flex:1 1 auto}
  /* 放不下时先截目录，文件名最后才截。 */
  .dwb-rp-path{display:flex;min-width:0;white-space:nowrap;font-size:13px;color:var(--dsw-alias-label-primary)}
  .dwb-rp-dir{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;color:var(--dsw-alias-label-caption)}
  .dwb-rp-fname{flex:none;max-width:100%;overflow:hidden;text-overflow:ellipsis}
  .dwb-rp-chev{display:inline-grid;place-items:center;width:22px;height:22px;padding:0;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer}
  .dwb-rp-chev:hover{background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-rp-body1{padding:8px 14px 8px 38px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);border-bottom:.5px solid var(--dsw-alias-border-l1)}
  .dwb-rp-hunk{display:flex;align-items:center;gap:6px;min-height:30px;padding:2px 10px 2px 14px;font-size:12px;color:var(--dsw-alias-label-caption);border-bottom:.5px solid var(--dsw-alias-border-l1)}
  .dwb-rp-hunk>*{flex:none}
  .dwb-rp-hunk>.dwb-rp-grow{flex:1 1 auto}
  .dwb-rp-range{font-family:var(--ds-font-family-code,ui-monospace,monospace);white-space:nowrap}
  .dwb-rp-code{margin:0;font-family:var(--ds-font-family-code,ui-monospace,monospace);font-size:12px;line-height:20px;overflow-x:auto}
  .dwb-rp-ln{display:grid;grid-template-columns:34px 38px 16px minmax(0,1fr);align-items:start;min-width:max-content}
  .dwb-rp-code[data-wrap=wrap] .dwb-rp-ln{min-width:0}
  .dwb-rp-code[data-split=split] .dwb-rp-ln{grid-template-columns:minmax(0,1fr) minmax(0,1fr);min-width:0}
  .dwb-rp-cell{display:grid;grid-template-columns:54px 16px minmax(0,1fr);align-items:start;min-width:0;overflow:hidden}
  .dwb-rp-no{text-align:right;padding-right:6px;color:var(--dsw-alias-label-dimmed);user-select:none}
  .dwb-rp-mk{text-align:center;color:var(--dsw-alias-label-dimmed);user-select:none}
  .dwb-rp-text{white-space:pre;padding-right:10px}
  .dwb-rp-code[data-wrap=wrap] .dwb-rp-text,.dwb-rp-code[data-split=split] .dwb-rp-text{white-space:pre-wrap;overflow-wrap:anywhere}
  .dwb-rp-ln[data-tone=add],.dwb-rp-cell[data-tone=add]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 8%,transparent)}
  .dwb-rp-ln[data-tone=add] .dwb-rp-no,.dwb-rp-cell[data-tone=add] .dwb-rp-no{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 8%,transparent)}
  .dwb-rp-ln[data-tone=add] .dwb-rp-mk,.dwb-rp-cell[data-tone=add] .dwb-rp-mk{color:var(--dsw-alias-state-success-primary)}
  .dwb-rp-ln[data-tone=del],.dwb-rp-cell[data-tone=del]{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent)}
  .dwb-rp-ln[data-tone=del] .dwb-rp-no,.dwb-rp-cell[data-tone=del] .dwb-rp-no{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent)}
  .dwb-rp-ln[data-tone=del] .dwb-rp-mk,.dwb-rp-cell[data-tone=del] .dwb-rp-mk{color:var(--dsw-alias-state-error-primary)}
  .dwb-rp-code[data-split=split] .dwb-rp-ln[data-tone]{background:transparent}
  .dwb-rp-ln[data-tone=add]>.dwb-rp-mk::before,.dwb-rp-cell[data-tone=add]>.dwb-rp-mk::before{content:"+"}
  .dwb-rp-ln[data-tone=del]>.dwb-rp-mk::before,.dwb-rp-cell[data-tone=del]>.dwb-rp-mk::before{content:"−"}
  .dwb-rp-gutter{position:relative;display:block;padding-right:0}
  .dwb-rp-pick{display:block;width:100%;padding:0 6px 0 0;border:none;background:transparent;color:inherit;font:inherit;text-align:right;cursor:pointer}
  .dwb-rp-pick:hover{background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-rp-pick[aria-pressed=true]{color:var(--dsw-alias-link);font-weight:600}
  .dwb-rp-plus{position:absolute;left:-17px;top:2px;display:inline-grid;place-items:center;width:16px;height:16px;padding:0;border:none;border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-button-info-fill);color:var(--dsw-alias-label-on-color);cursor:pointer}
  .dwb-rp-code[data-split=unified] .dwb-rp-ln[data-tone=del] .dwb-rp-plus{left:35px}
  .dwb-rp-cell .dwb-rp-pick{padding-left:18px}
  .dwb-rp-cell .dwb-rp-plus{left:1px}
  .dwb-rp-cnote{margin:6px 12px 8px 50px;border-left:2px solid var(--dsw-alias-label-caption);padding:2px 0 2px 10px;display:grid;gap:2px}
  .dwb-rp-cnote-head{display:flex;gap:10px;align-items:center;font-size:12px;color:var(--dsw-alias-label-tertiary)}
  .dwb-rp-cnote-text{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);white-space:pre-wrap;overflow-wrap:anywhere}
  .dwb-rp-cbox{margin:6px 12px 8px 50px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);padding:10px 12px;display:grid;gap:8px;font-size:13px}
  .dwb-rp-input{width:100%;min-height:52px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);padding:8px 10px;background:var(--dsw-alias-bg-base,transparent);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;resize:vertical}
  .dwb-rp-input:focus{outline:none;border-color:var(--dsw-alias-state-business-primary)}
  /* 写评论的框只有一层：里面的输入框不另画边框和圆角，聚焦时整个框描边。 */
  .dwb-rp-cbox:focus-within{border-color:var(--dsw-alias-state-business-primary)}
  .dwb-rp-cbox>.dwb-rp-input,.dwb-rp-cbox>.dwb-rp-input:focus{min-height:40px;border:none;border-radius:0;padding:0;background:transparent;box-shadow:none}
  .dwb-rp-row-end{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap}
  .dwb-rp-unplaced{flex:none;max-height:min(35vh,240px);overflow:auto;border-top:.5px solid var(--dsw-alias-border-l1)}
  .dwb-rp-unplaced .dwb-rp-cnote-head>span:first-child{overflow-wrap:anywhere}
  .dwb-rp-foot{flex:none;display:flex;align-items:center;gap:8px;min-width:0;padding:10px 14px;border-top:.5px solid var(--dsw-alias-border-l2);font-size:13px}
  .dwb-rp-foot>*{flex:none}
  .dwb-rp-foot>.dwb-rp-grow{flex:1 1 auto}
  .dwb-rp-foot>.dwb-rp-error{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .dwb-rp-error{font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
  .dwb-rp-dialog{width:min(460px,calc(100vw - 24px))}
  .dwb-rp-dialog .dwb-rp-input{min-height:96px}
  .dwb-rp-dlg-p{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
  .dwb-rp-dlg-meta{margin:0 0 4px;display:flex;align-items:center;gap:8px;font-size:12px;color:var(--dsw-alias-label-tertiary)}
  .dwb-rp-dlg-lab{display:flex;align-items:center;gap:8px;margin:8px 0 6px;font-size:12px;color:var(--dsw-alias-label-tertiary)}
  .dwb-rp-dlg-small{margin:6px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
  .dwb-rp-dlg-small[data-tone=error]{color:var(--dsw-alias-state-error-primary)}
  .dwb-rp-dlg-error{margin-top:8px;display:grid;gap:4px;font-size:13px;color:var(--dsw-alias-label-primary)}
  .dwb-rp-dlg-error>p{margin:0}
  .dwb-rp-dlg-field{display:grid;gap:6px;margin-top:10px;font-size:12px;color:var(--dsw-alias-label-tertiary)}
  .dwb-rp-dlg-field>input{width:100%;height:32px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-family:var(--ds-font-family-code,ui-monospace,monospace);font-size:13px}
  .dwb-rp-dlg-field>input:focus{outline:none;border-color:var(--dsw-alias-state-business-primary)}
  .dwb-rp-dialog .dwb-rp-check{margin-top:10px}
  .dwb-rp-danger{background:var(--dsw-alias-state-error-primary) !important;border-color:var(--dsw-alias-state-error-primary) !important}
  `

  /**
   * 挂审阅面板（改动审阅这一行的网页部分）：审阅标签的类型和资源、接管官方「第 N 轮改动」地址的类型、
   * 两种标签共用的正文、会话「更多操作」里的「审阅」、右键菜单项的图标。返回撤销函数（这一行关掉时调用，
   * 官方「第 N 轮改动」只读页跟着回来）。
   * @param {object} app 入口准备的上下文。
   * @returns {() => void} 撤销函数。
   */
  function applyReview(app) {
    const { ctx, t } = app
    const disposers = [mountModuleStyle('dsh-workbench-review-panel', REVIEW_PANEL_CSS)]
    const keep = (dispose) => { disposers.push(dispose) }
    keep(ctx.effect(() => ctx.resources.register({
      protocol: REVIEW_PANEL_KIND,
      async *open(address, { signal }) {
        if (parseReviewPanelAddress(address) === undefined) throw new Error(`dsh-workbench/review: 地址无效 ${address}`)
        yield { ok: true, value: { address } }
        if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
      },
    }), 'dsh-workbench: review panel resource'))
    keep(ctx.effect(() => ctx.sidebarRightTabs.register({
      id: REVIEW_PANEL_TAB_ID, kind: REVIEW_PANEL_KIND, patterns: ['dsh-resource://wbreview/**'], priority: 'extension',
      canOpen: address => parseReviewPanelAddress(address) !== undefined,
      title: () => t('rp.title'),
      guide: [{ id: 'review', order: 15, title: () => t('rp.title'), description: () => t('rp.guide'), icon: props => h(RpDiffIcon, props) }],
    }), 'dsh-workbench: review panel tab type'))
    keep(ctx.effect(() => ctx.sidebarRightTabs.register({
      id: RP_TURN_TAB_ID, kind: 'changes-review', patterns: ['dsh-resource://changes-review/**'], priority: 'extension',
      canOpen: address => parseReviewAddress(address) !== undefined,
      title: (address) => {
        const coords = parseReviewAddress(address)
        return coords === undefined ? address : t('rp.scope.turn', { turn: coords.turn })
      },
    }), 'dsh-workbench: changes-review takeover'))
    for (const key of [REVIEW_PANEL_TAB_ID, RP_TURN_TAB_ID]) {
      keep(ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
        { name: 'sidebar.right.pane.tab', key, locale: PACKAGE_NAME },
        props => h(ReviewPanelTab, { app, ...props }))))
    }
    keep(ctx.effect(() => ctx.contextMenus.register({
      id: 'dsh-workbench.review.session-header', target: 'sessionHeader', order: 11,
      // 切换界面语言时重新取菜单项的文字。
      observe: () => [ctx.locale],
      resolve: ({ sessionId }) => [{ id: 'review', label: t('rp.title'), icon: { key: RP_ICON.panel }, run: () => openReviewPanel(ctx, sessionId, { scope: 'unstaged' }) }],
    }), 'dsh-workbench: review in the session header menu'))
    keep(ctx.slots.inject('contextMenu.icon', function* () {
      yield ctx.slots.register({ name: 'contextMenu.icon', key: RP_ICON.panel }, props => h(RpDiffIcon, props))
      yield ctx.slots.register({ name: 'contextMenu.icon', key: RP_ICON.stage }, props => h(ui.IconPlusOutlineRegular, props))
      yield ctx.slots.register({ name: 'contextMenu.icon', key: RP_ICON.unstage }, props => h(RpMinusIcon, props))
      yield ctx.slots.register({ name: 'contextMenu.icon', key: RP_ICON.revert }, props => h(RpRevertIcon, props))
      yield ctx.slots.register({ name: 'contextMenu.icon', key: RP_ICON.comment }, props => h(ui.IconEditOutlineRegular, props))
      yield ctx.slots.register({ name: 'contextMenu.icon', key: RP_ICON.copy }, props => h(ui.IconCopyOutlineRegular, props))
      yield ctx.slots.register({ name: 'contextMenu.icon', key: RP_ICON.copyHunk }, props => h(ui.IconCopyOutlineRegular, props))
    }))
    return () => { for (const dispose of disposers.reverse()) dispose() }
  }

  defineFeature('review', { inject: REVIEW_PANEL_INJECT, zh: REVIEW_PANEL_ZH, en: REVIEW_PANEL_EN, mount: applyReview })

  // ---- src/client/plan.js ----
  /**
   * 计划全文行（dsh-workbench/plan）：把计划全文显示在对话里。待审时（提交计划的事件一落盘）
   * 全文直接显示在对话流里，无需等待本轮结束。做法照官方 goal 和 user-questions：
   * `ctx.uiConversation.events.register` 加一个事件定义（认官方 submittedPlan 的三种事件，只带
   * callId，不自己解析计划正文），`conversation.chat.node` 插槽按节点的 kind 渲染；正文从官方
   * `turnDataSource(轮次, 'submitted-plan')` 按 callId 取，和官方「打开计划」卡片同一个数据源。
   * 节点站在轮这一级（groupTree 'turn'），这一轮结束后不会被折叠进「已完成」。待审时按调用号
   * 让出官方轮尾卡和自动侧栏 opener，仍保留官方的手动打开入口；数据缺失时官方展示照常回退。
   */

  /** 计划全文行要的 DSH 服务：会话绑定、对话视图（事件定义和聊天快照里的计划节点）。 */
  const PLAN_INJECT = ['sessions', 'uiConversation']

  /** 本功能的中文界面文字（都是 DSH 词典里已有的叫法）。 */
  const PLAN_ZH = {
    'plan.state.pending': '计划待审',
    'plan.expand': '展开',
    'plan.collapse': '收起',
    'plan.copy': '复制',
    'plan.copied': '已复制',
    'plan.codeBlock': '代码块',
    'plan.wrap': '换行',
    'plan.unwrap': '不换行',
    'plan.footnotes': '脚注',
  }

  /** 本功能的英文界面文字，键和 PLAN_ZH 一一对应。 */
  const PLAN_EN = {
    'plan.state.pending': 'Plan review',
    'plan.expand': 'Expand',
    'plan.collapse': 'Collapse',
    'plan.copy': 'Copy',
    'plan.copied': 'Copied',
    'plan.codeBlock': 'Code block',
    'plan.wrap': 'Wrap',
    'plan.unwrap': 'Do not wrap',
    'plan.footnotes': 'Footnotes',
  }

  const PLAN_CSS = `
  [data-chat-flow-kind=dsh-workbench-plan]:has(>[data-slot="conversation.chat.node"]:empty){display:none}
  .dwb-plan{box-sizing:border-box;width:100%;min-width:0;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-card-fill);overflow:hidden}
  .dwb-plan+.dwb-plan{margin-top:10px}
  .dwb-plan-head{display:flex;align-items:center;gap:8px;padding:10px 14px;color:var(--dsw-alias-label-secondary)}
  .dwb-plan-state{flex:none;display:inline-flex;align-items:center;gap:6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
  .dwb-plan-body{padding:2px 16px 14px;color:var(--dsw-alias-label-primary);font-size:14px;line-height:1.75;overflow-wrap:anywhere}
  .dwb-plan-body[data-collapsed]{box-sizing:content-box;max-height:176px;overflow-y:auto;overscroll-behavior:contain}
  .dwb-plan-foot{display:flex;justify-content:center;padding:0 14px 10px}
  `

  /** 正文高过这个值才收起（CSS 像素）：短计划约 404，不收；长计划要收。收起后限高 176。 */
  const PLAN_ROLLUP_HEIGHT = 480

  const PLAN_NODE_KIND = 'dsh-workbench-plan'
  const OFFICIAL_PLAN_MODULE = '@deepseek-ai/dsh-client-ui-plan'
  const OFFICIAL_PLAN_TAIL = 'conversation.chat.turnTail'
  const OFFICIAL_PLAN_REVIEW_ACTIONS = 'conversation.plan-review.actions'
  const OFFICIAL_PLAN_SLOT_ID = OFFICIAL_PLAN_MODULE

  const NO_CHAT_SUBSCRIBE = () => () => {}
  const NO_CHAT_SNAPSHOT = () => undefined
  const NO_STATUS_SUBSCRIBE = () => () => {}
  const EMPTY_STATUS = new Map()
  const NO_STATUS_SNAPSHOT = () => EMPTY_STATUS

  /**
   * 一个事件是不是提交计划。照官方 dsh-client-ui-plan 的 submittedPlan 认的三种事件
   * （tool/call、tool/ptc-dispatch-start、tool/ptc-dispatch，工具名 exit_plan_mode，计划要有
   * 首个 # 标题）；这里只用来认身份，正文渲染走 turnDataSource，不经过这里。
   * @param {{type: string, data: object}} event 会话日志事件。
   * @returns {{callId: string, markdown: string, title: string} | undefined} 认得的计划；别的 undefined。
   */
  function submittedPlanOf(event) {
    if (event.type !== 'tool/call' && event.type !== 'tool/ptc-dispatch-start' && event.type !== 'tool/ptc-dispatch') return undefined
    const data = event.data
    if (typeof data !== 'object' || data === null || Array.isArray(data) || data.name !== 'exit_plan_mode') return undefined
    const callId = event.type === 'tool/call' ? data.callId : data.subCallId
    if (typeof callId !== 'string' || callId === '') return undefined
    let args = data.arguments
    if (event.type === 'tool/call') {
      if (typeof args !== 'string') return undefined
      try {
        args = JSON.parse(args)
      } catch {
        return undefined
      }
    }
    if (typeof args !== 'object' || args === null || Array.isArray(args) || typeof args.plan !== 'string') return undefined
    const title = /^#\s+(\S[^\r\n]*)/.exec(args.plan.trim())?.[1]
    return title === undefined ? undefined : { callId, markdown: args.plan, title }
  }

  /**
   * 这份计划要不要收起。按实际渲染的高度算，窄窗口里同一份计划更高，也算得对。
   * @param {number} height 正文实际高度。
   * @param {boolean} expanded 用户点开了。
   * @returns {{collapsed: boolean, showsToggle: boolean}} 现在收起没有、要不要显示「展开/收起」。
   */
  function planRollupState(height, expanded) {
    const showsToggle = height > PLAN_ROLLUP_HEIGHT
    return { collapsed: showsToggle && !expanded, showsToggle }
  }

  /**
   * 这一次 exit_plan_mode 的结果。一份被要求修改的计划不是「已批准」，所以要看工具结果，
   * 不能看「现在没在等审阅」。
   * @param {{locations: {getTurn: Function}, nodes: {get: Function}}} snapshot useChat 的 ChatSnapshot。
   * @param {number} turn 计划所在的轮次号。
   * @param {string} callId 工具调用 id。
   * @returns {'open' | 'closed'} 还没有结果或已经结束（包括这一轮找不到这次调用）。
   */
  function planOutcomeOf(snapshot, turn, callId) {
    for (const key of snapshot.locations.getTurn(turn)) {
      const node = snapshot.nodes.get(key)
      const root = node?.kind === 'tool-call' ? node.data.root : undefined
      if (!root) continue
      const calls = [root]
      for (const call of calls) {
        if (call.callId === callId) return call.kind === 'tool-result' ? 'closed' : 'open'
        for (const child of call.subCalls ?? []) calls.push(child)
      }
    }
    return 'closed'
  }

  /**
   * 头部只显示对应调用仍待审的状态。
   * @param {'open' | 'closed'} outcome planOutcomeOf 的结果。
   * @param {string | undefined} pendingCallId 当前等待审阅的工具调用号。
   * @param {string} callId 这份计划的工具调用号。
   * @returns {{key: string, tone: 'pending'} | undefined} 词典键和样子；没有状态时 undefined。
   */
  function planViewState(outcome, pendingCallId, callId) {
    return outcome === 'open' && pendingCallId === callId
      ? { key: 'plan.state.pending', tone: 'pending' }
      : undefined
  }

  /**
   * Whether the exact submitted plan already renders as a full-text workbench node.
   * Unknown snapshots, missing Nodes, unsupported locations, and unavailable plan
   * projections all preserve the official plan UI.
   * @param {object | undefined} snapshot Chat snapshot.
   * @param {string | undefined} callId Submitted-plan invocation identity.
   * @returns {boolean} Whether the corresponding full-text card can render.
   */
  function hasInlinePlan(snapshot, callId) {
    if (typeof callId !== 'string' || callId === '' || snapshot?.nodes === undefined) return false
    try {
      const node = snapshot.nodes.values().find(value => value.kind === PLAN_NODE_KIND && value.id === callId)
      if (node === undefined || (node.location?.kind !== 'turn' && node.location?.kind !== 'step')) return false
      const turn = node.location.turn?.turn
      if (!Number.isInteger(turn)) return false
      const plans = snapshot.nodes.turnDataSource(turn, 'submitted-plan')?.getSnapshot()
      return Array.isArray(plans) && plans.some(plan => plan.callId === callId)
    } catch {
      return false
    }
  }

  /**
   * Remove only the pending invocation whose full-text card is available.
   * @param {readonly object[] | undefined} plans Official submitted plans for one turn.
   * @param {string | undefined} pendingCallId Currently reviewed invocation.
   * @param {boolean} inlineAvailable Whether its workbench full-text node can render.
   * @returns {readonly object[] | undefined} Original plans with only the duplicate removed.
   */
  function plansAfterReviewDeduplication(plans, pendingCallId, inlineAvailable) {
    if (!Array.isArray(plans) || !inlineAvailable || typeof pendingCallId !== 'string' || pendingCallId === '') return plans
    if (!plans.some(plan => plan.callId === pendingCallId)) return plans
    return plans.filter(plan => plan.callId !== pendingCallId)
  }

  /** Read the official Chat observable for one Session without touching transcript internals. */
  function planChat(ctx, sessionId) {
    try {
      const binding = ctx.sessions.binding(sessionId)
      return binding === undefined ? undefined : ctx.uiConversation.binding(binding).target('chat')
    } catch {
      return undefined
    }
  }

  /** Read a Session-bound official slot registration and its injected capability as a shadow. */
  function shadowOfficialPlanSlot(ctx, name, componentFactory) {
    let official
    let disposeShadow
    const reconcile = () => {
      const next = ctx.slots.entries(name).find(entry =>
        entry.module === OFFICIAL_PLAN_MODULE && entry.options.id === OFFICIAL_PLAN_SLOT_ID)
      if (next === official) return
      disposeShadow?.()
      disposeShadow = undefined
      official = next
      // A child declaration belongs to its original entry and cannot be declared twice.
      if (official === undefined || official.children !== undefined) return
      const { id, order, label, priority } = official.options
      disposeShadow = ctx.slots.register({
        name,
        id,
        order,
        label,
        priority: (priority ?? 0) - 1,
        ...(official.locale === undefined ? {} : { locale: official.locale }),
        ...(official.inject === undefined ? {} : { inject: official.inject }),
        ...(official.store === undefined ? {} : { store: official.store }),
      }, componentFactory(ctx, official))
    }
    return ctx.slots.inject(name, () => {
      const unsubscribe = ctx.slots.subscribe(name, reconcile)
      reconcile()
      return () => {
        unsubscribe()
        disposeShadow?.()
        disposeShadow = undefined
        official = undefined
      }
    })
  }

  /** React hook over the Session's plan projection snapshot, used by slot shadows. */
  function usePlanSnapshot(ctx, sessionId) {
    const chat = planChat(ctx, sessionId)
    return React.useSyncExternalStore(
      chat?.subscribe ?? NO_CHAT_SUBSCRIBE,
      chat?.getSnapshot ?? NO_CHAT_SNAPSHOT,
      chat?.getSnapshot ?? NO_CHAT_SNAPSHOT,
    )
  }

  // 阻塞式计划审阅没有 wait，调用号随问题的 plan-review 意图传递。
  function pendingPlanCallId(pending) {
    if (pending?.kind !== 'plan-review') return undefined
    const intent = pending.questions?.[0]?.intent
    return intent?.kind === 'plan-review' ? intent.callId : pending.callId
  }

  /** Wrap the official turn-tail list, omitting just the pending plan already visible inline. */
  function PlanCardsWithoutInlineDuplicate({ ctx, Original, ...props }) {
    const snapshot = usePlanSnapshot(ctx, props.sessionId)
    const statusSource = ctx.uiSession?.sessionStatus
    const status = React.useSyncExternalStore(
      statusSource?.subscribe ?? NO_STATUS_SUBSCRIBE,
      statusSource?.getSnapshot ?? NO_STATUS_SNAPSHOT,
      statusSource?.getSnapshot ?? NO_STATUS_SNAPSHOT,
    )
    const pending = status.get(props.sessionId)?.pendingInteraction
    const pendingCallId = pendingPlanCallId(pending)
    const turnKey = String(props.turn.turn)
    const usePlans = key => {
      const plans = props.usePlans(key)
      if (key !== turnKey) return plans
      return plansAfterReviewDeduplication(plans, pendingCallId, hasInlinePlan(snapshot, pendingCallId))
    }
    return h(Original, { ...props, usePlans })
  }

  /** Keep the official manual plan link while stopping its automatic duplicate sidebar open. */
  function PlanReviewActionWithoutAutoOpen({ ctx, Original, ...props }) {
    const snapshot = usePlanSnapshot(ctx, props.sessionId)
    if (!hasInlinePlan(snapshot, props.review?.callId)) return h(Original, props)
    const t = props.t
    return h(ui.Button, {
      variant: 'ghost',
      size: 'sm',
      title: t('preview.open'),
      'aria-label': t('preview.open'),
      onClick: () => props.openReview(props.review, props.requestKey),
    }, t('preview.full'))
  }

  /** 计划全文的事件定义：提交计划一落盘就在对话流里占一个位置，正文按 callId 现取。 */
  const planDefinition = {
    kind: PLAN_NODE_KIND,
    target: 'chat',
    match: (event) => {
      const plan = submittedPlanOf(event)
      return plan === undefined ? null : {
        id: plan.callId,
        role: event.type === 'tool/ptc-dispatch' ? 'update' : 'start',
      }
    },
    start: (_context, match) => ({ callId: submittedPlanOf(match.event).callId }),
    update: (context) => context.state,
    buildViewNode: (context) => {
      const start = context.start ?? context.matches[0]
      if (start === undefined) return null
      return {
        key: context.key,
        kind: 'dsh-workbench-plan',
        id: context.id,
        target: 'chat',
        // 站在提交计划事件的位置；groupTree 'turn' 让它站在轮这一级，这一轮结束后不折进「已完成」。
        anchorSeq: start.event.seq,
        location: start.location,
        groupTree: 'turn',
        visibility: 'visible',
        data: { callId: context.id },
      }
    },
  }

  /** 一份计划的全文卡。 */
  function PlanCard({ app, plan, turn, useChat, useSessionStatus, sessionId }) {
    const { t } = app
    const outcome = useChat(snapshot => planOutcomeOf(snapshot, turn, plan.callId))
    const pendingCallId = useSessionStatus(map => {
      const pending = map.get(sessionId)?.pendingInteraction
      return pendingPlanCallId(pending)
    })
    const [height, setHeight] = useState(0)
    const [expanded, setExpanded] = useState(false)
    const content = useRef(null)
    // 量里面这层：收起时外层被限高，里面这层还是全文的高度。
    React.useLayoutEffect(() => {
      const element = content.current
      const measure = () => { setHeight(element.offsetHeight) }
      measure()
      const observer = new ResizeObserver(measure)
      observer.observe(element)
      return () => { observer.disconnect() }
    }, [])
    // MarkdownText 按 labels 的引用决定要不要重新渲染；代码块和脚注要用它，不传会抛错。
    const labels = useMemo(() => ({
      code: {
        copyLabel: t('plan.copy'),
        copiedLabel: t('plan.copied'),
        toolbarLabels: { codeLabel: t('plan.codeBlock'), wrapLabel: t('plan.wrap'), unwrapLabel: t('plan.unwrap') },
      },
      footnotes: t('plan.footnotes'),
    }), [t])
    const state = planViewState(outcome, pendingCallId, plan.callId)
    const rollup = planRollupState(height, expanded)
    return h('article', { className: 'dwb-plan', 'data-plan-full-text': plan.callId },
      state === undefined ? null : h('div', { className: 'dwb-plan-head' },
        h('span', { className: 'dwb-plan-state', 'data-tone': state.tone },
          h(ui.StateDot, { state: 'warning' }), t(state.key))),
      h('div', { className: 'dwb-plan-body', 'data-collapsed': rollup.collapsed ? '' : undefined },
        h('div', { ref: content },
          h(ui.MarkdownText, { text: plan.markdown, labels, textInteractionSource: true }))),
      rollup.showsToggle
        ? h('div', { className: 'dwb-plan-foot' },
          h(ui.Button, {
            variant: 'outline',
            size: 'sm',
            icon: h(rollup.collapsed ? ui.IconChevronDownOutlineRegular : ui.IconChevronUpOutlineRegular, { size: 14 }),
            'aria-expanded': !rollup.collapsed,
            onClick: () => { setExpanded(current => !current) },
          }, t(rollup.collapsed ? 'plan.expand' : 'plan.collapse')))
        : null)
  }

  /**
   * 对话流里的一处计划全文：节点带 callId，正文从官方 turnDataSource 按轮次取（和官方卡片
   * 同一个来源），快照还没有或这一轮还没有这份计划时不显示。useChat、useSessionStatus 是
   * DSH 给这个插槽的标准 hook。
   * @param {object} props 插槽的属性：node（数据只带 callId 和位置），加 DSH 给的 useChat、useSessionStatus 和本行注入的 usePlans、sessionId。
   * @returns {object | null} 这一份计划的全文卡。
   */
  function PlanNodeView({ app, node, sessionId, usePlans, useChat, useSessionStatus }) {
    const turn = node.location.kind === 'turn' || node.location.kind === 'step' ? node.location.turn.turn : undefined
    const plans = usePlans(String(turn))
    const plan = plans?.find(entry => entry.callId === node.data.callId)
    if (turn === undefined || plan === undefined) return null
    return h(PlanCard, { app, plan, turn, useChat, useSessionStatus, sessionId })
  }

  /**
   * 和官方计划卡片同一个数据源：本会话聊天快照里这一轮的 submitted-plan 节点（开放轮次也
   * 有，待审时全文就取得到）。快照还没建好时返回 undefined，渲染器按「没有值」处理，行不
   * 显示，不让这一轮崩掉。sessionId 跟着一起给组件。只在这个插槽真的渲染时才被调用，
   * 不用官方对话视图的页面不会走到这里。
   * @param {object} ctx 客户端上下文（要 sessions、uiConversation）。
   * @param {string} sessionId 会话 id。
   * @returns {{sessionId: string, keyedHooks: {plans: (turn: string) => object | undefined}}} 插槽的 inject 结果；组件拿到 usePlans。
   */
  function planSources(ctx, sessionId) {
    const binding = ctx.sessions.binding(sessionId)
    const chat = binding === undefined ? undefined : ctx.uiConversation.binding(binding).target('chat')
    return {
      sessionId,
      keyedHooks: {
        plans: (turn) => chat?.getSnapshot()?.nodes.turnDataSource(Number(turn), 'submitted-plan'),
      },
    }
  }

  /**
   * 挂载计划全文行（插件页里这一行开着时调用）。
   * @param {{ctx: object, t: Function}} app 入口上下文。
   * @returns {() => void} 撤销函数；撤销后对话里只剩官方的「打开计划」卡片。
   */
  function applyPlan(app) {
    const { ctx } = app
    const disposers = [mountModuleStyle('dsh-workbench-plan', PLAN_CSS)]
    disposers.push(ctx.uiConversation.events.register(planDefinition))
    disposers.push(shadowOfficialPlanSlot(ctx, OFFICIAL_PLAN_TAIL, (context, entry) => {
      const Original = entry.component
      return props => h(PlanCardsWithoutInlineDuplicate, { ctx: context, Original, ...props })
    }))
    disposers.push(shadowOfficialPlanSlot(ctx, OFFICIAL_PLAN_REVIEW_ACTIONS, (context, entry) => {
      const Original = entry.component
      return props => h(PlanReviewActionWithoutAutoOpen, { ctx: context, Original, ...props })
    }))
    disposers.push(ctx.slots.inject('conversation.chat.node', () => ctx.slots.register(
      {
        name: 'conversation.chat.node', key: 'dsh-workbench-plan', locale: PACKAGE_NAME,
        inject: (sessionId) => planSources(ctx, sessionId),
      },
      (props) => h(PlanNodeView, { app, ...props }))))
    return () => { for (const dispose of disposers) dispose() }
  }

  defineFeature('plan', { inject: PLAN_INJECT, zh: PLAN_ZH, en: PLAN_EN, mount: applyPlan })

  // ---- lib/pages-error.js ----
  /**
   * 网页发布（dsh-workbench/pages）共用的错误类型、宿主与网页端的中英文句子和字节数写法。错误的
   * message 会原样交给模型（工具抛错时 DSH 把它作为工具结果给模型），也会显示给用户（对话里的
   * 工具行、文件预览的「发布为页面」），所以写成完整的一句话：哪个文件、为什么、怎么办。message
   * 默认是中文；publish_page 按界面语言另取英文（lib/pages-tool.js），网页端按 key 和 params 取
   * PAGES_ERRORS 里的同一句（src/client/pages.js 的 pages.err.*）。
   * 本模块不 import 任何 @deepseek-ai 包。
   */

  /** 工具结果和手动发布的预览最多列出前十条资源警告。 */
  const PUBLISH_WARNINGS_SHOWN = 10

  /** 带词典键的报错：工具和网页端（词条 pages.err.<键>）共用。`{名字}` 由 params 填。 */
  const PAGES_ERRORS = {
    zh: {
      'not-a-relative-path': '路径 {path} 必须是工作区中的相对路径。',
      'file-missing': '文件 {path} 不存在。',
      'not-a-file': '文件 {path} 不是普通文件。',
      'outside-workspace': '文件 {path} 在工作区之外，不能发布。',
      changed: '文件 {path} 在读取时发生变化，请重试。',
      'not-html-extension': '文件 {path} 不是 HTML。请使用 .html 或 .htm 文件。',
      'not-html-binary': '文件 {path} 不是 HTML（内容是二进制）。',
      'html-too-large': '文件 {path} 大小为 {size}，超过 {limit} 的上限。',
      'unknown-asset-type': '无法识别资源 {path} 的类型，不能内联。',
      'asset-too-large': '资源 {path} 大小为 {size}，超过单个资源 {limit} 的上限。请压缩后重新发布；脚本和样式也可以改为从 cdnjs、jsDelivr 或 unpkg 加载。',
      'published-too-large': '发布后的页面超过 32 MiB。',
      'page-too-large': '内联后整页超过 {limit}（放进 {path} 时达到 {output}）：同一资源每引用一次，页面中就多一份完整副本。请减少引用次数，或压缩大图后重新发布。',
      'too-many-assets': '这一版引用的资源超过 {max} 个（第 {next} 个是 {path}）。减少引用的数量再发布。',
      'assets-too-large': '这一版的资源总共超过 {limit} 的上限（加上 {path} 的 {size} 将达到 {total}）。减少或压缩资源再发布。',
      'page-ids-exhausted': '页面 ID 前缀 {base} 的四位编号已用尽。请改用含有其他英文字母或数字的标题。',
      'invalid-page-id': '页面 ID 不合法：{id}',
      'page-corrupt': '页面 {id} 的记录已损坏，无法添加版本。请省略页面 ID 重新发布。已有同来源的可用页面时将添加新版本，否则新建页面。',
      'page-missing': '页面 {id} 不存在。',
      'trash-ids-exhausted': '回收目录中已有过多同名记录，无法删除页面 {id}，请重试。',
      'page-exists': '页面 {id} 已存在，无法用同一个 ID 恢复。',
    },
    en: {
      'not-a-relative-path': 'The path {path} must be a relative path in the workspace.',
      'file-missing': 'The file {path} does not exist.',
      'not-a-file': '{path} is not a regular file.',
      'outside-workspace': 'The file {path} is outside the workspace and cannot be published.',
      changed: 'The file {path} changed while it was being read. Try again.',
      'not-html-extension': '{path} is not an HTML file. Use a .html or .htm file.',
      'not-html-binary': '{path} is not an HTML file: its content is binary.',
      'html-too-large': 'The file {path} is {size}, over the {limit} limit.',
      'unknown-asset-type': 'The type of the asset {path} is not recognized, so it cannot be inlined.',
      'asset-too-large': 'The asset {path} is {size}, over the {limit} limit for one asset. Compress it and publish again. Scripts and styles can also be loaded from cdnjs, jsDelivr or unpkg.',
      'published-too-large': 'The published page is over 32 MiB.',
      'page-too-large': 'The page is over {limit} after inlining (it reached {output} while adding {path}). Each reference to an asset adds a full copy of it. Reference it fewer times, or compress large images and publish again.',
      'too-many-assets': 'This version references more than {max} assets (number {next} is {path}). Reference fewer assets, then publish again.',
      'assets-too-large': 'The assets of this version are over the {limit} limit in total (adding {path} at {size} would make {total}). Remove or compress assets, then publish again.',
      'page-ids-exhausted': 'All four-digit page IDs that start with {base} are used. Use a title with other letters or digits.',
      'invalid-page-id': 'The page ID is not valid: {id}',
      'page-corrupt': 'Page {id} has damaged metadata and cannot accept another version. Publish without a page ID to update an available page from the same source or create a new page.',
      'page-missing': 'The page {id} does not exist.',
      'trash-ids-exhausted': 'The trash has no free name for page {id} at this time. Try deleting it again.',
      'page-exists': 'The page {id} already exists, so it cannot be restored with the same ID.',
    },
  }

  /** 只有宿主用的句子：找不到工作区、内联警告、给模型的结果文字和兜底标题。 */
  const PAGES_HOST_TEXT = {
    zh: {
      'no-workspace': '找不到会话的工作区目录，不能发布。',
      'default-title': '页面',
      'result': '已发布页面“{title}”第 {n} 版（页面 ID {id}）。用户可以点击本次调用结果行的“打开”在右侧栏查看，也可以在侧边栏的“页面”中查看。',
      'result-warnings': '但有 {count} 处资源没有内联，页面在预览沙箱中可能显示不全：',
      'result-more': '（另有 {count} 条未列出。）',
      'warn-read-failed': '资源 {path} 读取失败（{reason}），页面在沙箱中可能无法加载它。',
      'warn-css-import': '样式里的 @import（{url}）不支持，没有内联；页面在沙箱中可能无法加载它。',
      'warn-css-escape': '样式里的 {url} 有 %2f、%5c、%00 这类编码（解码后是路径分隔符或 NUL），没有内联；页面在沙箱中无法加载它。',
      'warn-css-not-image': '样式里的 {url} 不是相对路径的图片，没有内联；页面在沙箱中可能无法加载它。',
      'noun-script': '脚本',
      'noun-style': '样式表',
      'noun-image': '图片',
      'warn-root': '{url} 使用站点根路径，无法内联。请改用相对路径。',
      'warn-query': '{noun} {url} 的地址带 ? 或 #，没有内联；页面在沙箱中可能无法加载它。',
      'warn-escape': '{noun} {url} 有 %2f、%5c、%00 这类编码（解码后是路径分隔符或 NUL），没有内联；页面在沙箱中无法加载它。',
      'warn-outside': '{noun} {url} 在 HTML 所在目录之外，没有内联；页面在沙箱中无法加载它。',
      'warn-image-type': '图片 {url} 的类型不在内联范围（png、jpg、gif、svg、webp、ico），没有内联；页面在沙箱中无法显示它。',
      'warn-base-href': '页面里有 <base href>，相对路径不按 HTML 所在目录解析，这一版没有内联任何资源；页面在沙箱中可能无法加载它们。',
      'warn-module': '模块脚本 {url}：其中 import 的相对路径文件不会内联；页面在沙箱中可能无法加载它们。',
      'warn-style-attribute': '元素的行内样式里的 {url} 没有内联；页面在沙箱中可能无法加载它。',
      'warn-srcset': 'srcset 里的图片（{url}）没有内联；页面在沙箱中可能无法显示它们。',
      'warn-source': 'source 元素的 src（{url}）没有内联；页面在沙箱中可能无法加载它。',
      'warn-poster': 'poster 封面图（{url}）没有内联；页面在沙箱中可能无法显示它。',
    },
    en: {
      'no-workspace': 'The workspace folder of the session was not found, so the page cannot be published.',
      'default-title': 'Page',
      'result': 'Published page “{title}”, version {n} (page ID {id}). The user can open it in the right sidebar with Open on this call’s row, or view it under Pages in the sidebar.',
      'result-warnings': 'Assets not inlined: {count}. The page may be incomplete in the preview sandbox:',
      'result-more': '({count} more not listed.)',
      'warn-read-failed': 'Could not read the asset {path} ({reason}). The page may not be able to load it in the sandbox.',
      'warn-css-import': '@import ({url}) in a style is not supported and was not inlined. The page may not be able to load it in the sandbox.',
      'warn-css-escape': '{url} in a style contains %2f, %5c or %00 (a path separator or NUL once decoded) and was not inlined. The page cannot load it in the sandbox.',
      'warn-css-not-image': '{url} in a style is not an image with a relative path and was not inlined. The page may not be able to load it in the sandbox.',
      'noun-script': 'Script',
      'noun-style': 'Stylesheet',
      'noun-image': 'Image',
      'warn-root': 'Cannot inline {url} because it starts at the site root. Use a relative path.',
      'warn-query': '{noun} {url} has ? or # in its address and was not inlined. The page may not be able to load it in the sandbox.',
      'warn-escape': '{noun} {url} contains %2f, %5c or %00 (a path separator or NUL once decoded) and was not inlined. The page cannot load it in the sandbox.',
      'warn-outside': '{noun} {url} is outside the folder of the HTML file and was not inlined. The page cannot load it in the sandbox.',
      'warn-image-type': 'Image {url} is not a type that can be inlined (png, jpg, gif, svg, webp, ico). The page cannot show it in the sandbox.',
      'warn-base-href': 'The page has <base href>, so relative paths do not resolve from the folder of the HTML file. No assets were inlined in this version, and the page may not be able to load them in the sandbox.',
      'warn-module': 'Module script {url}: relative files that it imports are not inlined. The page may not be able to load them in the sandbox.',
      'warn-style-attribute': '{url} in an inline style attribute was not inlined. The page may not be able to load it in the sandbox.',
      'warn-srcset': 'Images in srcset ({url}) were not inlined. The page may not be able to show them in the sandbox.',
      'warn-source': 'The src of a source element ({url}) was not inlined. The page may not be able to load it in the sandbox.',
      'warn-poster': 'The poster image ({url}) was not inlined. The page may not be able to show it in the sandbox.',
    },
  }

  /**
   * 按语言取一句话：名字以 Bytes 结尾的值是字节数，换算好了插进去掉后缀的占位符。
   * @param {'zh' | 'en'} locale 语言。
   * @param {string} key PAGES_ERRORS 或宿主句子的键。
   * @param {object} [params] 占位符的值。
   * @returns {string} 句子。
   */
  function pagesCopyText(locale, key, params = {}) {
    const template = PAGES_ERRORS[locale][key] ?? PAGES_HOST_TEXT[locale][key]
    const bytesText = locale === 'en' ? n => `${n} B` : undefined
    const values = Object.fromEntries(Object.entries(params).map(([name, value]) => (name.endsWith('Bytes')
      ? [name.slice(0, -'Bytes'.length), formatBytes(value, bytesText)] : [name, value])))
    return template.replace(/\{(\w+)\}/g, (_, name) => String(values[name]))
  }

  /** 网页发布的错误：code 供路由选 HTTP 状态、供测试断言；message 给模型看；key 和 params 按语言取字。 */
  class PagesError extends Error {
    /**
     * @param {string} code 错误种类，如 'not-found'、'outside-workspace'、'asset-too-large'。
     * @param {string | object} [message] 给模型看的原因；不是字符串时它就是 details，原因按键取词典里的中文。
     * @param {{size?: number, key?: string, params?: object}} [details] 超限时文件的字节数；词典键（缺省同 code）
     *   和插进那句话的值，名字以 Bytes 结尾的是字节数。
     */
    constructor(code, message, details = {}) {
      const fromCopy = typeof message !== 'string'
      if (fromCopy) details = message ?? {}
      const key = details.key ?? code
      super(fromCopy ? pagesCopyText('zh', key, details.params) : message)
      this.name = 'PagesError'
      this.code = code
      this.size = details.size
      this.key = key
      this.params = details.params
      /** message 取自词典时为 true，可以换成另一种语言。 */
      this.fromCopy = fromCopy
    }
  }

  const PAGES_KIB = 1024
  const PAGES_MIB = 1024 * 1024

  /**
   * 字节数的写法：不到 1 KB 写字节，不到 1 MiB 写 KB，再大写 MiB（如「182 KB」「6.2 MiB」）。
   * 宿主与客户端共用同一份实现。
   * @param {number} bytes 字节数。
   * @param {(n: number) => string} [bytesText] 不到 1 KB 时的写法；网页端按界面语言传。
   * @returns {string} 例如「182 KB」「6.2 MiB」「4 MiB」。
   */
  function formatBytes(bytes, bytesText = n => `${n} 字节`) {
    if (!Number.isFinite(bytes) || bytes < 0) return '0 KB'
    if (bytes < PAGES_KIB) return bytesText(bytes)
    if (bytes < PAGES_MIB) return `${Math.round(bytes / PAGES_KIB)} KB`
    const mib = bytes / PAGES_MIB
    return `${Number.isInteger(mib) ? mib : mib.toFixed(1)} MiB`
  }

  // ---- lib/pages-csp.js ----
  /**
   * 网页发布（dsh-workbench/pages）的 CSP：内联后的页面要在沙箱 iframe 里安全地展示，发布时
   * 叠上自己的 CSP meta（default-src 'none'，只放行几个 CDN），再插一小段脚本把被拦的地址
   * postMessage 给父窗口，客户端在预览上方出提示条。
   *
   * 页面自己的 CSP meta 不动：多个 meta 时 CSP 逐条叠加、都满足才放行，用户页面想拦得更严
   * 随它去；想拦得更松拦不过我们这条。
   * 本模块不 import 任何 @deepseek-ai 包。
   */

  /** 我们的 CSP：默认全拒，脚本和样式放行内联加三个 CDN，样式另加 Google Fonts 的 css，
   * 字体放行 data: 和 Google Fonts 的字体文件，图片放行 data: 和 blob:；网络请求和表单全拒。 */
  const PAGES_CSP = [
    "default-src 'none'",
    "script-src 'unsafe-inline' cdnjs.cloudflare.com cdn.jsdelivr.net unpkg.com",
    "style-src 'unsafe-inline' cdnjs.cloudflare.com cdn.jsdelivr.net unpkg.com fonts.googleapis.com",
    'font-src data: fonts.gstatic.com',
    'img-src data: blob:',
    "connect-src 'none'",
    "form-action 'none'",
  ].join('; ')

  /** 拦截上报脚本的正文：页面加载时（它在 head 最前，肯定先于页面脚本）挂监听，把被拦的
   * 地址发给父窗口。脚本是固定的，不拼用户内容。 */
  const CSP_REPORT_SCRIPT = [
    '(function(){',
    'var q=function(e){',
    // 事件的属性叫 blockedURI（大写 URI）；只报网络地址：eval、inline 这类不是「访问的地址」，提示条会写成「页面试图访问 eval」。
    'try{var u=e.blockedURI||"";',
    // 一个地址只报一次：同一个地址被反复请求时不刷屏。
    'if(/^(https?|wss?):/i.test(u)&&!q.k[u]){q.k[u]=1;parent.postMessage({type:"dwb-csp",blocked:u},"*");}}catch(r){}};',
    'q.k={};',
    'document.addEventListener("securitypolicyviolation",q,true);',
    '})();',
  ].join('')

  /**
   * 组装完整的 CSP meta 标签。
   * @returns {string} `<meta http-equiv="Content-Security-Policy" content="…">`，content 转义。
   */
  function cspMetaTag() {
    const content = PAGES_CSP.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
    return `<meta http-equiv="Content-Security-Policy" content="${content}">`
  }

  /** 上报脚本的 `<script>…<\/script>` 整体。 */
  function cspReportScriptTag() {
    return `<script>${CSP_REPORT_SCRIPT}</script>`
  }

  /**
   * 把 CSP meta 和拦截上报脚本插进 HTML 的最开头：至多一个首 BOM、HTML 空白、完整注释和 doctype 之后，用我们自己的
   * `<head>…</head>` 包起来。不去找页面里的 `<head>`：注释、脚本字符串、属性值里的 "<head>"
   * 会把 meta 带进注释里，页面在 `<head>` 之前的脚本也会先于 CSP 运行。页面自己随后的
   * `<head>` 标签被解析器忽略，它的 meta、link、title、style、script 照常归进我们的 head。
   * 第一个 meta 声明 UTF-8（读 HTML 时就是按 UTF-8 解码的）。
   * @param {string} html 内联后的 HTML。
   * @returns {string} 加固后的 HTML。
   */
  function applyPageHardening(html) {
    const inject = `<head><meta charset="utf-8">${cspMetaTag()}${cspReportScriptTag()}</head>`
    return insertPagePrelude(html, inject)
  }

  /** Preserve the leading HTML whitespace/comments and distinguish the document type. */
  function pageProlog(html) {
    return /^\uFEFF?((?:[\t\n\f\r ]|<!--(?:>|->|[\s\S]*?--!?>))*)(<!doctype[^>]*>)?(?:[\t\n\f\r ]|<!--(?:>|->|[\s\S]*?--!?>))*/i.exec(html)
  }

  /** Insert trusted headers at the document boundary, including in previously stored HTML. */
  function insertPagePrelude(html, prelude) {
    const at = pageProlog(html)[0].length
    return html.slice(0, at) + prelude + html.slice(at)
  }

  /** Only the reporter at the exact position written by the publisher belongs to us. */
  function withoutPageReporter(html) {
    const head = '<head><meta charset="utf-8">' + cspMetaTag()
    const at = pageProlog(html)[0].length
    const tag = cspReportScriptTag()
    if (!html.startsWith(head + tag + '</head>', at)) return html
    const reporter = at + head.length
    return html.slice(0, reporter) + html.slice(reporter + tag.length)
  }

  /** Add the read-only preview policy. */
  function passivePageHtml(html) {
    const policy = "script-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'"
    const meta = '<meta http-equiv="x-dns-prefetch-control" content="off">' + cspMetaTag()
      + '<meta http-equiv="Content-Security-Policy" content="' + policy + '">'
    // The preview policy is built independently of the stored publishing header. Only a
    // well-formed HTML doctype can precede it; author comments and all other bytes follow.
    const page = withoutPageReporter(html).replace(/^\uFEFF/, '')
    const [, before, declaration = ''] = pageProlog(page)
    const doctype = /^<!doctype[\t\n\f\r ]+html(?:[\t\n\f\r ]+(?:PUBLIC|SYSTEM)[\t\n\f\r ]+(?:"[^"<>]*"|'[^'<>]*')(?:[\t\n\f\r ]+(?:"[^"<>]*"|'[^'<>]*'))?)?[\t\n\f\r ]*>$/i.test(declaration) ? declaration : ''
    return doctype + '<head><meta charset="utf-8">' + meta + '</head>' + before + page.slice(before.length + doctype.length)
  }

  // ---- lib/pages-scripts.js ----
  /**
   * 发布的页面在预览里运行不运行自己的脚本。
   *
   * 预览框是 `sandbox` 的 Blob iframe，叠了 lib/pages-csp.js 的 CSP：页面自己发的 fetch、表单、外部图片都拦得住，
   * 拦不住的是页面让预览框自己跳到别的网址、把页面里的内容放进网址带走。
   * 所以预览默认不给 `allow-scripts`；页面带脚本时预览上方出「运行脚本」，用户点过的那一版记在这台电脑的浏览器存储里。
   * 只记这一版：模型能往用户信过的页面发新版本，新版本要重新点。
   *
   * scripts/build-client.mjs 把本模块拼进 lib/client.js，和别的模块共用一个作用域，顶层名字都带 pagesScripts / PAGES_SCRIPTS。
   */

  /** 浏览器存储里记「点过运行脚本的版本」的键。 */
  const PAGES_SCRIPTS_STORAGE = 'dsh-workbench.pages.scriptsAllowed'

  /** 最多记的版本数；超出时丢掉最早点的。 */
  const PAGES_SCRIPTS_LIMIT = 500

  /**
   * 页面里有没有能自己动起来的内容：脚本、事件属性、`javascript:` 地址、自动刷新跳转、`srcdoc` 内嵌页。
   * 先做保守文本检查，在浏览器中还要检查惰性模板的解析结果，宁可多报：多报只是多出一条「运行脚本」。
   * 发布时叠进页面开头的上报脚本（`cspReportScriptTag()`）是我们自己的，先去掉。
   * @param {string} html 发布后的页面 HTML。
   * @returns {boolean} 有这类内容时为 true。
   */
  function pagesActiveContent(html) {
    const own = withoutPageReporter(html)
    if (/<script[\s/>]/i.test(own) || /[\s"'/]on[a-z]+\s*=/i.test(own) || /[\s"'/]srcdoc\s*=/i.test(own)) return true
    const decoded = pagesScriptsDecode(own)
    if (/<(?:base|embed|object|iframe|animate|set|animatetransform|animatemotion)[\s/>]/i.test(own)
      || /[\s"'/](?:ping|formaction)\s*=/i.test(own)
      || /<link\b[^>]*\b(?:dns-prefetch|preconnect|prefetch|prerender|modulepreload)\b/i.test(decoded)) return true
    return pagesScriptsParsedActive(own) || /<meta\b[^>]*refresh/i.test(decoded) || /(?:java|vb)script:/i.test(decoded.replace(/[\u0000- ]+/g, ''))
  }

  // Template contents stay detached. Read the names and values produced by the browser,
  // including nested template fragments and foreign namespaces; never mount the inspected nodes.
  function pagesScriptsParsedActive(html) {
    const doc = globalThis.document
    if (doc === undefined) return false // Non-rendering hosts use the conservative source checks above.
    if (typeof doc?.createTreeWalker !== 'function') return true
    try {
      const template = doc.createElement('template')
      template.innerHTML = html
      const roots = [template.content]
      while (roots.length) {
        const tree = doc.createTreeWalker(roots.pop(), 1 /* SHOW_ELEMENT */)
        for (let node = tree.nextNode(); node; node = tree.nextNode()) {
          const tag = node.localName.toLowerCase()
          if (tag === 'template' && node.content) roots.push(node.content)
          if (['script', 'base', 'embed', 'object', 'iframe', 'animate', 'set', 'animatetransform', 'animatemotion'].includes(tag)) return true
          if (tag === 'link' && [...node.relList].some(rel => /^(?:dns-prefetch|preconnect|prefetch|prerender|modulepreload)$/i.test(rel))) return true
          if (tag === 'meta' && node.hasAttribute('http-equiv')) {
            const header = node.getAttribute('http-equiv').trim().toLowerCase()
            if (!['content-type', 'content-security-policy', 'default-style'].includes(header)
              && !(header === 'x-dns-prefetch-control' && node.getAttribute('content')?.trim().toLowerCase() === 'off')) return true
          }
          for (const attr of node.attributes) {
            const name = attr.localName.toLowerCase()
            if (name.startsWith('on') || ['srcdoc', 'ping', 'formaction'].includes(name)) return true
            if (['href', 'src', 'action', 'data'].includes(name)
              && /^(?:java|vb)script:/i.test(attr.value.replace(/[\u0000- ]+/g, ''))) return true
          }
        }
      }
      return false
    } catch {
      return true
    }
  }

  /**
   * 把数字字符引用和几个能拼进地址的命名引用换成字符，`&#106;avascript:`、`java&Tab;script&colon;` 这类写法也查得出来。
   * 解析器认不带分号的数字引用，这里也认。
   * @param {string} text 页面文本。
   * @returns {string} 换过的文本，只用来查找。
   */
  function pagesScriptsDecode(text) {
    const named = { colon: ':', tab: '\t', newline: '\n' }
    return text
      .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => pagesScriptsChar(Number.parseInt(hex, 16)))
      .replace(/&#(\d+);?/g, (_, dec) => pagesScriptsChar(Number.parseInt(dec, 10)))
      .replace(/&(colon|tab|newline);/gi, (_, name) => named[name.toLowerCase()])
  }

  /**
   * 码点换成字符；超出范围的引用换成空串（解析器换成替换字符，同样拼不出关键字）。
   * @param {number} code 码点。
   * @returns {string} 字符。
   */
  function pagesScriptsChar(code) {
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
  }

  /**
   * 一版的键：`页面 id@版本号`。页面 id 不含分隔符，版本号是正的安全整数。
   * @param {string} pageId 页面 id。
   * @param {number} version 版本号。
   * @returns {string} 键。
   */
  function pagesScriptsKey(pageId, version) {
    return `${pageId}@${version}`
  }

  function pagesScriptsValidKey(key) {
    const match = typeof key === 'string' && /^[a-z0-9][a-z0-9-]{0,63}@([1-9]\d{0,15})$/.exec(key)
    return !!match && Number.isSafeInteger(Number(match[1]))
  }

  /**
   * 读点过「运行脚本」的版本。存储不能用或内容坏了时当作一版都没点过。
   * @param {() => Storage} [storage] 拿浏览器存储的函数（测试注入）。
   * @returns {string[]} 键的列表，最早点的在前，最多 `PAGES_SCRIPTS_LIMIT` 个。
   */
  function readPagesScriptsAllowed(storage = () => globalThis.localStorage) {
    let list
    try {
      list = JSON.parse(storage().getItem(PAGES_SCRIPTS_STORAGE))
    } catch {
      return [] // 存储不能用（隐私窗口、被禁用）或内容不是 JSON：当作一版都没点过，预览照样不运行脚本。
    }
    if (!Array.isArray(list) || !list.every(pagesScriptsValidKey) || new Set(list).size !== list.length) return []
    return list.slice(-PAGES_SCRIPTS_LIMIT)
  }

  /**
   * 这一版点过「运行脚本」没有。
   * @param {string} pageId 页面 id。
   * @param {number} version 版本号。
   * @param {() => Storage} [storage] 拿浏览器存储的函数（测试注入）。
   * @returns {boolean} 点过时为 true。
   */
  function pagesScriptsAllowed(pageId, version, storage) {
    return readPagesScriptsAllowed(storage).includes(pagesScriptsKey(pageId, version))
  }

  /**
   * 记下这一版运行脚本：挪到列表最后，超出上限时丢掉最早的。
   * @param {string} pageId 页面 id。
   * @param {number} version 版本号。
   * @param {() => Storage} [storage] 拿浏览器存储的函数（测试注入）。
   * @returns {boolean} 记进存储时为 true；存不进去时为 false，调用方只在这次打开里运行。
   */
  function allowPagesScripts(pageId, version, storage = () => globalThis.localStorage) {
    const key = pagesScriptsKey(pageId, version)
    if (!pagesScriptsValidKey(key)) return false
    const next = [...readPagesScriptsAllowed(storage).filter(item => item !== key), key].slice(-PAGES_SCRIPTS_LIMIT)
    try {
      storage().setItem(PAGES_SCRIPTS_STORAGE, JSON.stringify(next))
    } catch {
      return false // 存储不能用或满了：调用方在内存里记着，这次打开照样运行。
    }
    return true
  }

  /**
   * 预览框的 sandbox：页面带脚本、而且这一版点过「运行脚本」才给 `allow-scripts`。
   * 不带脚本的页面也不给：带不带脚本只决定出不出「运行脚本」，不决定预览框能做什么。
   * @param {boolean} active 页面带脚本（`pagesActiveContent`）。
   * @param {boolean} allowed 这一版点过「运行脚本」。
   * @returns {'' | 'allow-scripts'} iframe 的 sandbox 属性值。
   */
  function pagesPreviewSandbox(active, allowed) {
    return active && allowed ? 'allow-scripts' : ''
  }

  /**
   * 放进预览框的页面：不运行脚本时去掉发布时叠进去的上报脚本。它反正不会运行，留着只会让浏览器在控制台报「脚本被沙箱拦下」。
   * @param {string} html 发布后的页面 HTML。
   * @param {'' | 'allow-scripts'} sandbox 预览框的 sandbox（`pagesPreviewSandbox`）。
   * @returns {string} 放进 Blob 的 HTML。
   */
  function pagesPreviewHtml(html, sandbox) {
    return sandbox === '' ? passivePageHtml(html) : html
  }

  // ---- src/client/pages.js ----
  /**
   * 网页发布的网页部分：右侧栏的「页面」标签、侧边栏的「页面」整页、
   * 对话里 publish_page 的工具行、文件预览里的「发布为页面」。页面放在
   * `<iframe sandbox>` 里用 Blob 地址加载（和 DSH 不同源，碰不到登录和接口）。页面里的脚本默认不运行：
   * 带脚本的页面上方出「运行脚本」，点过的那一版才给 `allow-scripts`（见 lib/pages-scripts.js）；
   * 内容从 GET api/dsh-workbench.pages.html 拿，内联时叠的 CSP 把被拦的地址 postMessage
   * 给父窗口（dwb-csp），预览上方出提示条。
   *
   * 地址把页面和版本放在里面：`dsh-resource://wbpages/page/<页面 id>/<版本号>`，刷新后标签还在
   * （DSH 刷新后不保留标签的 params）。面板页里 openResource 会抛错（DSH 的行为），预览组件
   * 两处复用，操作都在各自页面里做。
   *
   * 每个功能行一个模块，由 scripts/build-client.mjs 按顺序拼进 lib/client.js：
   * 模块之间共用同一个作用域，所以本模块的顶层名字都带 Pages/PAGES 标记，不能和别的模块重名。
   */

  /** 本功能要的 DSH 服务（并进 main.js 的 INJECT，去重）。remote.desktopFiles 的 open
   * 做「显示文件位置」（0.2.2-rc.1 的 ui-open-in-app 同款）。 */
  const PAGES_INJECT = ['sidebarRight', 'resources', 'layout', 'uiWorkspace', 'remote', 'remote.desktopFiles', 'sessions']

  /** 和工具共用的报错句子（lib/pages-error.js），词条键是 pages.err.<键>。 */
  const pagesErrorEntries = locale => Object.fromEntries(Object.entries(PAGES_ERRORS[locale]).map(([key, text]) => [`pages.err.${key}`, text]))

  /** 本功能的中文界面文字；键以 `pages.` 开头，词照 DESIGN.md 和 dsh-terms 查过的 DSH 叫法。 */
  const PAGES_ZH = {
    'pages.panel': '页面',
    'pages.tab.fallback': '页面',
    'pages.tab.loading': '正在加载…',
    'pages.tab.warnings': '资源警告（显示 {shown} 条，共 {count} 条）',
    'pages.tab.readFailed': '无法加载此版本，请重试。',
    'pages.tab.missing': '此页面已被删除或文件已损坏',
    'pages.tab.copy': '复制 HTML',
    'pages.tab.copied': '已复制',
    'pages.tab.copyFailed': '无法复制 HTML，请重试',
    'pages.tab.reveal': '显示文件位置',
    'pages.tab.revealFailed': '无法显示文件位置，请重试',
    'pages.tab.delete': '删除页面',
    'pages.tab.undoBar': '已删除页面“{title}”（{n} 个版本）。离开此页后无法撤销。',
    'pages.tab.undo': '撤销',
    'pages.tab.undoFailed': '撤销失败，请重试',
    'pages.tab.blocked': '已拦截页面对 {blocked} 的访问。页面仅能从 cdnjs、jsDelivr、unpkg 和 Google Fonts 加载内容。',
    'pages.tab.blockedClose': '关闭',
    'pages.tab.scripts': '此页面包含脚本或自动运行的内容，默认不运行。运行后，页面可跳转到其他网址，并把页面中的内容发送过去。已允许运行的版本在本机记录；新版本需重新允许。',
    'pages.tab.runScripts': '运行脚本',
    'pages.version': '第 {n} 版',
    'pages.versionOption': '第 {n} 版 · {time}',
    'pages.inline': '已内联 {scripts} 个脚本、{styles} 个样式表、{images} 张图片',
    'pages.row.title': '网页发布',
    'pages.row.failed': '发布失败：{reason}',
    'pages.row.open': '打开',
    'pages.panel.search': '搜索页面',
    'pages.panel.emptyTitle': '还没有发布过页面',
    'pages.panel.corrupt': '已发布页面的记录已损坏，无法显示',
    'pages.panel.noMatch': '未找到符合条件的页面',
    'pages.panel.emptyBody': '让智能体发布网页，或在 HTML 文件的预览中点击“发布为页面”。',
    'pages.panel.loadFailed': '加载失败',
    'pages.panel.retry': '重试',
    'pages.panel.versions': '第 {n} 版',
    'pages.publish': '发布为页面',
    'pages.publishing': '发布中…',
    'pages.publishFailed': '发布失败：{reason}',
    'pages.networkError': '网络错误，请重试',
    'pages.time.now': '刚刚',
    'pages.time.yesterday': '昨天',
    'pages.time.date': '{month} 月 {day} 日',
    'pages.time.dateYear': '{year} 年 {month} 月 {day} 日',
    'pages.bytes': '{n} 字节',
    'pages.err.invalid-page': '页面 ID 不合法。',
    'pages.err.trash-missing': '回收目录中不存在页面 {id}。',
    'pages.err.bad-json': '请求体不是 JSON。',
    'pages.err.bad-body': '请求体不是 JSON 对象。',
    'pages.err.unknown-param': '未知参数：{name}。',
    'pages.err.invalid-session': '会话 ID 不合法。',
    'pages.err.invalid-path': '文件路径必须是工作区中的相对路径。',
    'pages.err.session-not-found': '会话 {sessionId} 不存在。',
    'pages.err.failed': '处理请求时出错，请重试。',
    ...pagesErrorEntries('zh'),
  }

  /** 本功能的英文界面文字，键和 PAGES_ZH 一一对应。 */
  const PAGES_EN = {
    'pages.panel': 'Pages',
    'pages.tab.fallback': 'Page',
    'pages.tab.loading': 'Loading…',
    'pages.tab.warnings': 'Resource warnings ({shown} of {count})',
    'pages.tab.readFailed': 'Unable to load this version. Try again.',
    'pages.tab.missing': 'This page was deleted or its files are damaged',
    'pages.tab.copy': 'Copy HTML',
    'pages.tab.copied': 'Copied',
    'pages.tab.copyFailed': 'Could not copy the HTML. Try again',
    'pages.tab.reveal': 'Show file location',
    'pages.tab.revealFailed': 'Could not show the file location. Try again',
    'pages.tab.delete': 'Delete page',
    'pages.tab.undoBar': 'Deleted page “{title}” ({n} versions). You cannot undo after leaving this page.',
    'pages.tab.undo': 'Undo',
    'pages.tab.undoFailed': 'Undo failed. Try again',
    'pages.tab.blocked': "Blocked the page's request to {blocked}. Pages can load content only from cdnjs, jsDelivr, unpkg and Google Fonts.",
    'pages.tab.blockedClose': 'Close',
    'pages.tab.scripts': 'This page has scripts or other content that runs on its own, which does not run by default. Once it runs, the page can go to another site and take its content with it. The version you run is remembered on this device; a new version asks again.',
    'pages.tab.runScripts': 'Run scripts',
    'pages.version': 'Version {n}',
    'pages.versionOption': 'Version {n} · {time}',
    'pages.inline': 'inlined {scripts} scripts, {styles} stylesheets, {images} images',
    'pages.row.title': 'Publish page',
    'pages.row.failed': 'Publish failed: {reason}',
    'pages.row.open': 'Open',
    'pages.panel.search': 'Search pages',
    'pages.panel.emptyTitle': 'No pages published yet',
    'pages.panel.corrupt': 'Published pages could not be displayed because their metadata is damaged.',
    'pages.panel.noMatch': 'No matching pages',
    'pages.panel.emptyBody': 'Ask the agent to publish a web page, or click “Publish as page” in the preview of an HTML file.',
    'pages.panel.loadFailed': 'Failed to load',
    'pages.panel.retry': 'Retry',
    'pages.panel.versions': 'Version {n}',
    'pages.publish': 'Publish as page',
    'pages.publishing': 'Publishing…',
    'pages.publishFailed': 'Publish failed: {reason}',
    'pages.networkError': 'Network error. Try again',
    'pages.time.now': 'Just now',
    'pages.time.yesterday': 'Yesterday',
    'pages.time.date': '{monthName} {day}',
    'pages.time.dateYear': '{monthName} {day}, {year}',
    'pages.bytes': '{n} B',
    'pages.err.invalid-page': 'The page ID is not valid.',
    'pages.err.trash-missing': 'The page {id} is not in the trash.',
    'pages.err.bad-json': 'The request body is not JSON.',
    'pages.err.bad-body': 'The request body is not a JSON object.',
    'pages.err.unknown-param': 'Unknown parameter: {name}.',
    'pages.err.invalid-session': 'The session ID is not valid.',
    'pages.err.invalid-path': 'path must be a relative path in the workspace.',
    'pages.err.session-not-found': 'The session {sessionId} does not exist.',
    'pages.err.failed': 'Could not process the request. Try again.',
    ...pagesErrorEntries('en'),
  }

  /** 资源协议，也是标签类型的 kind。 */
  const PAGES_PROTOCOL = 'wbpages'

  /** 右侧栏标签类型的 id（全局唯一，也是 `sidebar.right.pane.tab` 的 key）。 */
  const PAGES_TAB_ID = 'dsh-workbench/pages'

  /** 标签地址前缀。 */
  const PAGES_ADDRESS_PREFIX = 'dsh-resource://wbpages/page/'

  /** 侧边栏面板的 id（panellist 的 id 和 main 的 key）。 */
  const PAGES_PANEL_ID = 'dsh-workbench-pages'

  /**
   * 某个页面某一版的标签地址。
   * @param {string} pageId 页面 id。
   * @param {number} version 版本号。
   * @returns {string} 标签地址。
   */
  function pagesAddress(pageId, version) {
    return `${PAGES_ADDRESS_PREFIX}${encodeURIComponent(pageId)}/${version}`
  }

  /**
   * 从标签地址取页面 id 和版本号。
   * @param {unknown} value 可能是标签地址的值。
   * @returns {{ pageId: string, version: number } | undefined} 页面和版本；不是本功能的地址或编码有误时 undefined。
   */
  function parsePagesAddress(value) {
    if (typeof value !== 'string' || !value.startsWith(PAGES_ADDRESS_PREFIX)) return undefined
    const rest = value.slice(PAGES_ADDRESS_PREFIX.length).split('?')[0]
    const slash = rest.lastIndexOf('/')
    if (slash <= 0 || slash === rest.length - 1) return undefined
    const n = rest.slice(slash + 1)
    if (!/^\d+$/.test(n) || Number(n) < 1) return undefined
    try {
      const pageId = decodeURIComponent(rest.slice(0, slash))
      if (pageId === '') return undefined
      return { pageId, version: Number(n) }
    } catch {
      return undefined
    }
  }

  /**
   * 文件预览里的「发布为页面」要不要出现：只在会话工作区里的 .html/.htm 文件上出现。
   * 纯函数（浏览器里没有 node:path，自己算）。
   * @param {string | undefined} absolutePath 文件的绝对路径（document.actions 条目拿到的）。
   * @param {string | undefined} cwd 会话的工作区根（会话列表条目的 cwd）。
   * @returns {string | undefined} 工作区里的相对路径（posix 写法）；不该出现时 undefined。
   */
  function pagesShouldOfferPublish(absolutePath, cwd) {
    if (typeof absolutePath !== 'string' || absolutePath === '' || typeof cwd !== 'string' || cwd === '') return undefined
    const path = absolutePath.replace(/\\/g, '/')
    const root = cwd.replace(/\\/g, '/')
    // 两种都要是绝对路径（posix 或 Windows 盘符，照 DSH 的 isAbsoluteWorkspacePath）
    const isAbsolute = (value) => value.startsWith('/') || /^[a-z]:\//i.test(value)
    if (!isAbsolute(path) || !isAbsolute(root)) return undefined
    if (!path.toLowerCase().endsWith('.html') && !path.toLowerCase().endsWith('.htm')) return undefined
    // 盘符根和 / 也能做工作区根；Windows 路径不分大小写
    const rest = workbenchPathBelow(cwd, absolutePath)
    if (rest === undefined) return undefined
    // 剩下的段照路径解析折起来：`.` 丢掉，`..` 弹一段；折出工作区根就不到这个文件了
    const out = []
    for (const part of rest) {
      if (part === '' || part === '.') continue
      if (part === '..') {
        if (out.length === 0) return undefined
        out.pop()
        continue
      }
      out.push(part)
    }
    if (out.length === 0) return undefined
    return out.join('/')
  }

  /** 没有界面词典时（单测直接调纯函数）用中文词典取字。 */
  const pagesZhText = (key, params = {}) => PAGES_ZH[key].replace(/\{(\w+)\}/g, (_, name) => String(params[name]))

  /**
   * 字节数的写法（复用宿主端 lib/pages-error.js 的 formatBytes）。
   * @param {number} bytes 字节数。
   * @param {Function} [t] 界面词典。
   * @returns {string} 例如「182 KB」。
   */
  function pagesFormatBytes(bytes, t = pagesT) {
    const say = t ?? pagesZhText
    return formatBytes(bytes, n => say('pages.bytes', { n }))
  }

  /**
   * 宿主拒绝时显示的一句话：认得它的词典键就按界面语言取字，不认得的原样显示它给的说明。
   * @param {Function} t 界面词典。
   * @param {{key?: string, params?: object, message?: string}} body 路由的回答。
   * @returns {string} 显示的文字；什么都没给时是空串。
   */
  function pagesErrorText(t, { key, params = {}, message }) {
    if (typeof key === 'string' && Object.hasOwn(PAGES_ZH, `pages.err.${key}`)) {
      // 名字以 Bytes 结尾的是字节数：换算好了再插进去。
      const values = Object.entries(params).map(([name, value]) => (name.endsWith('Bytes')
        ? [name.slice(0, -'Bytes'.length), pagesFormatBytes(value, t)] : [name, value]))
      return t(`pages.err.${key}`, Object.fromEntries(values))
    }
    return typeof message === 'string' ? message.trim() : ''
  }

  /**
   * 相对时间的写法：不到一分钟「刚刚」，今天 HH:mm，昨天写「昨天」，今年「M 月 D 日」，更早带年份；跟着界面语言。
   * @param {number} ts 时间戳（毫秒）。
   * @param {number} now 当前时间（毫秒，测试注入）。
   * @param {Function} [t] 界面词典。
   * @returns {string} 时间文字。
   */
  function pagesFormatTime(ts, now = Date.now(), t = pagesT) {
    const say = t ?? pagesZhText
    const date = new Date(ts)
    const current = new Date(now)
    const minutes = Math.floor((now - ts) / 60000)
    if (minutes < 1) return say('pages.time.now')
    const sameDay = date.toDateString() === current.toDateString()
    if (sameDay) return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
    const yesterday = new Date(now - 24 * 60 * 60 * 1000)
    if (date.toDateString() === yesterday.toDateString()) return say('pages.time.yesterday')
    const parts = {
      year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate(),
      monthName: new Intl.DateTimeFormat('en-US', { month: 'short' }).format(date),
    }
    return say(date.getFullYear() === current.getFullYear() ? 'pages.time.date' : 'pages.time.dateYear', parts)
  }

  /**
   * 面板列表按标题过滤（不分大小写；空串不过滤）。
   * @param {{ id: string, title?: string, corrupt?: boolean }[]} pages 页面列表。
   * @param {string} query 搜索词。
   * @returns {object[]} 过滤后的列表。
   */
  function pagesFilterPages(pages, query) {
    const needle = typeof query === 'string' && query.trim() !== '' ? query.trim().toLowerCase() : ''
    if (needle === '') return pages
    return pages.filter(page => typeof page.title === 'string' && page.title.toLowerCase().includes(needle))
  }

  /**
   * 一个页面 meta 的最新版本（列表条目「第 N 版 · 大小 · 时间」用）。
   * @param {{ versions?: { n: number }[] }} page 页面条目。
   * @returns {object | undefined} 最新版本。
   */
  function pagesLatestVersion(page) {
    const versions = Array.isArray(page?.versions) ? page.versions : []
    return versions[versions.length - 1]
  }

  /**
   * 这一版在磁盘上的文件路径（「显示文件位置」用；宿主在 list 的结果里给出目录）。
   * @param {string | undefined} dir 页面目录（list 结果里的 dir）。
   * @param {number} version 版本号。
   * @returns {string | undefined} v<N>.html 的绝对路径；没有目录时 undefined。
   */
  function pagesVersionFile(dir, version) {
    return typeof dir === 'string' && dir !== '' ? `${dir.replace(/\/+$/, '')}/v${version}.html` : undefined
  }

  /** 提示条最多记几条被拦的地址、每条最长多少个字符。 */
  const PAGES_BLOCKED_MAX = 20
  const PAGES_BLOCKED_MAX_LENGTH = 300

  /**
   * 收进一条被拦的地址：没见过的添在后面，见过的不重复。
   * @param {string[]} known 已知的被拦地址。
   * @param {string} blocked 新的被拦地址。
   * @returns {string[]} 新列表（known 没变时返回原引用）。
   */
  function pagesMergeBlocked(known, blocked) {
    // 消息来自页面（沙箱里的脚本能直接 postMessage）：只收字符串，最多 20 条、每条最长 300 个字符，
    // 不然一个页面发几万条不同的字符串就能卡住宿主界面。
    if (typeof blocked !== 'string' || blocked === '' || known.length >= PAGES_BLOCKED_MAX) return known
    const clipped = blocked.slice(0, PAGES_BLOCKED_MAX_LENGTH)
    if (known.includes(clipped)) return known
    return [...known, clipped]
  }

  /**
   * 工具行的版本资源计数。旧消息缺失整组计数时不展示。
   * @param {{ scripts?: number, styles?: number, images?: number } | undefined} assets 版本的 assets 计数。
   * @returns {{ any: boolean, scripts: number, styles: number, images: number }} 参数。
   */
  function pagesInlineParams(assets) {
    const scripts = assets?.scripts ?? 0
    const styles = assets?.styles ?? 0
    const images = assets?.images ?? 0
    return { any: scripts + styles + images > 0, scripts, styles, images }
  }

  /** 入口上下文里的 DSH 客户端上下文和词典，applyPages 时记下。 */
  let pagesCtx
  let pagesT

  /** 页面列表的客户端读取器（标签、面板和工具行共用；applyPages 时建）。 */
  let pagesStore

  /**
   * 建页面列表的读取器：load 读 GET api/dsh-workbench.pages.list；失败保留上一份并记 error。
   * @returns {{ load: () => Promise<void>, get: () => { status: 'loading' | 'ready' | 'error', pages: object[] }, subscribe: (listener: () => void) => () => void }} 读取器。
   */
  function createPagesClientStore() {
    let state = { status: 'loading', pages: [] }
    const listeners = new Set()
    const changed = () => { for (const listener of listeners) listener() }
    let revision = 0
    const load = async () => {
      const mine = ++revision
      let next
      try {
        const response = await fetch('api/dsh-workbench.pages.list', { credentials: 'same-origin' })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const body = await response.json()
        if (!Array.isArray(body?.pages) || body.pages.some(page => typeof page?.id !== 'string' || !page.id.trim())) {
          throw new Error('invalid page list')
        }
        next = { status: 'ready', pages: body.pages }
      } catch {
        // 读失败保留上一份和 error 标记；面板写「加载失败」带重试。
        if (mine === revision && state.status !== 'ready') {
          state = { status: 'error', pages: [] }
          changed()
        }
        return
      }
      if (mine !== revision) return
      state = next
      changed()
    }
    return {
      load,
      get: () => state,
      subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    }
  }

  /** 发布接口和工具行都需要可用于打开页面的标识与正整数版本号。 */
  function pagesCanOpenPublished(page) {
    return typeof page?.id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(page.id)
      && Number.isSafeInteger(page.n) && page.n > 0
  }

  /** POST pages 的某个动作。只有明确的成功答复才能切换界面，失败始终带有说明。 */
  async function pagesPost(name, body) {
    const t = pagesT
    let response, parsed
    try {
      response = await fetch(`api/dsh-workbench.pages.${name}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      parsed = await response.json()
    } catch {
      // 断线、截断和网关返回的 HTML 都走同一个失败分支。
    }
    const object = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    if (response?.ok && object && parsed.ok === true && (name !== 'publish' || pagesCanOpenPublished(parsed.page))) return parsed
    const message = object ? pagesErrorText(t, parsed) : ''
    if (message) return { ok: false, message }
    return { ok: false, message: response && !response.ok ? `HTTP ${response.status}` : t('pages.networkError') }
  }

  /**
   * 在右侧栏打开一个页面的标签。在面板页里 openResource 会抛错（DSH 的行为），调用前先回对话。
   * @param {string} pageId 页面 id。
   * @param {number} version 版本号。
   * @param {string[]} [warnings] 手动发布的资源警告，随本次导航传给预览。
   */
  function pagesOpen(pageId, version, warnings) {
    try {
      pagesCtx.layout.selectPanel(null)
    } catch {
      // 不在面板里时也照走：openResource 自己会聚焦或新开标签。
    }
    const params = warnings?.length ? { warnings: warnings.slice(0, PUBLISH_WARNINGS_SHOWN), count: warnings.length } : undefined
    pagesCtx.sidebarRight.openResource(pagesAddress(pageId, version), { params })
  }

  /** 等信号中止。 */
  function pagesWaitForAbort(signal) {
    if (signal.aborted) return Promise.resolve()
    return new Promise(resolve => { signal.addEventListener('abort', () => resolve(), { once: true }) })
  }

  /**
   * 页面预览：上面一排（版本下拉、复制 HTML、显示文件位置、删除），下面 iframe 和提示条；
   * 删除时通知父组件保留当前页，避免共享列表刷新时卸载撤销条。
   * @param {{ page: object, version: number, onDeleted: Function, onRemoved: Function, onRestored: Function, warningInfo?: object }} props 预览属性。
   * @returns {unknown} React 节点。
   */
  function PagesPreview({ page, version, onDeleted, onRestored, onRemoved, warningInfo }) {
    const [selected, setSelected] = useState(version)
    const [blobUrl, setBlobUrl] = useState(undefined)
    const [loadFailed, setLoadFailed] = useState(false)
    const [attempt, setAttempt] = useState(0)
    const [blocked, setBlocked] = useState([])
    const [blockedClosed, setBlockedClosed] = useState(false)
    // 这一版带不带脚本、点过「运行脚本」没有；拉到 HTML 之前都是 false，预览框不运行脚本。
    const [scripts, setScripts] = useState({ active: false, allowed: false })
    const [copied, setCopied] = useState(false)
    const [actionError, setActionError] = useState(undefined)
    const [deleted, setDeleted] = useState(false)
    // 离开已删除的页面时刷新共享列表。
    const deletedRef = useRef(false)
    const mounted = useRef(true)
    useEffect(() => {
      mounted.current = true
      return () => {
        mounted.current = false
        if (deletedRef.current) onDeleted?.()
      }
    }, [])
    const frameRef = useRef(null)
    const urlRef = useRef(undefined)
    // 等「运行脚本」时这一版的完整 HTML：点了就用它重新建预览地址；点过、换版本或卸载时清掉。
    const htmlRef = useRef('')

    useEffect(() => {
      setSelected(version)
    }, [version, page.id])

    // 拉这一版的 HTML，建 Blob 地址；换版本和卸载时 revoke。上一版的拦截提示、「知道了」和操作报错不带到这一版。
    useEffect(() => {
      if (deleted) return
      let revoked = false
      setLoadFailed(false)
      setBlocked([])
      setBlockedClosed(false)
      setActionError(undefined)
      setScripts({ active: false, allowed: false })
      ;(async () => {
        try {
          const response = await fetch(`api/dsh-workbench.pages.html?page=${encodeURIComponent(page.id)}&v=${selected}`, { credentials: 'same-origin' })
          if (revoked) return
          if (response.status === 404) {
            setLoadFailed('missing')
            return
          }
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          const html = await response.text()
          // 已经换了版本或卸载：不再查脚本、不建地址。
          if (revoked) return
          const active = pagesActiveContent(html)
          const allowed = pagesScriptsAllowed(page.id, selected)
          const url = URL.createObjectURL(new Blob([pagesPreviewHtml(html, pagesPreviewSandbox(active, allowed))], { type: 'text/html;charset=utf-8' }))
          htmlRef.current = active && !allowed ? html : ''
          urlRef.current = url
          setScripts({ active, allowed })
          setBlobUrl(url)
        } catch {
          if (!revoked) setLoadFailed('error')
        }
      })()
      return () => {
        revoked = true
        if (urlRef.current !== undefined) URL.revokeObjectURL(urlRef.current)
        urlRef.current = undefined
        htmlRef.current = ''
        setBlobUrl(undefined)
      }
    }, [page.id, selected, attempt, deleted])

    // 沙箱里叠的 CSP 把被拦的地址 postMessage 出来；只认自己 iframe 发的。换版本时 urlRef 先清空、再换成新地址，
    // 预览框换上新地址之前旧页面发来的上报不算；预览框按地址重建（key），旧页面的窗口跟着旧元素作废。
    useEffect(() => {
      const onMessage = (event) => {
        if (event.source !== frameRef.current?.contentWindow || frameRef.current?.src !== urlRef.current) return
        if (event.data?.type !== 'dwb-csp' || typeof event.data.blocked !== 'string') return
        setBlocked(current => pagesMergeBlocked(current, event.data.blocked))
      }
      window.addEventListener('message', onMessage)
      return () => { window.removeEventListener('message', onMessage) }
    }, [])

    const revealPath = pagesVersionFile(page.dir, selected)
    const sandbox = pagesPreviewSandbox(scripts.active, scripts.allowed)

    /**
     * 「运行脚本」：记下这一版，换成完整的页面（不运行脚本时去掉了上报脚本）建新地址，预览框按新的 sandbox 重建。
     * 存不进浏览器存储时只在这次打开里运行。
     */
    const runScripts = () => {
      allowPagesScripts(page.id, selected)
      const url = URL.createObjectURL(new Blob([htmlRef.current], { type: 'text/html;charset=utf-8' }))
      htmlRef.current = ''
      if (urlRef.current !== undefined) URL.revokeObjectURL(urlRef.current)
      urlRef.current = url
      setScripts(current => ({ ...current, allowed: true }))
      setBlobUrl(url)
    }

    /** 3 秒后收起「已复制」。 */
    const copyHtml = async () => {
      setActionError(undefined)
      try {
        const response = await fetch(`api/dsh-workbench.pages.html?page=${encodeURIComponent(page.id)}&v=${selected}`, { credentials: 'same-origin' })
        if (!response.ok) throw new Error('http')
        const ok = await ui.writeClipboard(await response.text())
        if (!ok) throw new Error('clipboard')
        setCopied(true)
        setTimeout(() => { setCopied(false) }, 3000)
      } catch {
        setActionError(pagesT('pages.tab.copyFailed'))
      }
    }

    const reveal = async () => {
      setActionError(undefined)
      if (revealPath === undefined) {
        setActionError(pagesT('pages.tab.revealFailed'))
        return
      }
      try {
        const result = await pagesCtx.remote.desktopFiles.open({ path: revealPath, action: 'reveal' })
        if (result?.ok !== true) throw new Error('reveal')
      } catch {
        setActionError(pagesT('pages.tab.revealFailed'))
      }
    }

    const remove = async () => {
      setActionError(undefined)
      const result = await pagesPost('delete', { page: page.id })
      if (!mounted.current) {
        if (result.ok) onDeleted?.()
        return
      }
      if (!result.ok) {
        setActionError(result.message)
        return
      }
      deletedRef.current = true
      onRemoved?.(page)
      setDeleted(true)
    }

    const undo = async () => {
      setActionError(undefined)
      const result = await pagesPost('restore', { page: page.id })
      if (!mounted.current) {
        if (result.ok) onRestored?.()
        return
      }
      if (!result.ok) {
        setActionError(pagesT('pages.tab.undoFailed'))
        return
      }
      deletedRef.current = false
      setDeleted(false)
      setBlocked([])
      setBlockedClosed(false)
      onRestored?.()
    }

    if (deleted) {
      // 刚删掉的页面只给撤销条；「已删除或文件损坏」是页面本来就不在时的说法。
      return h('div', { className: 'dwb-pg-state' },
        actionError === undefined ? null : h('div', { className: 'dwb-pg-error', role: 'alert' }, actionError),
        h('div', { className: 'dwb-pg-undo' },
          h('span', null, pagesT('pages.tab.undoBar', { title: page.title ?? page.id, n: page.versions?.length ?? 1 })),
          h('button', { type: 'button', className: 'dwb-pg-linkbtn', onClick: undo }, pagesT('pages.tab.undo'))))
    }

    return h('div', { className: 'dwb-pg-preview', 'data-dsh-workbench-pages': page.id, tabIndex: 0 },
      h('div', { className: 'dwb-pg-tool' },
        h('select', {
          className: 'dwb-pg-version',
          value: String(selected),
          'aria-label': pagesT('pages.version', { n: selected }),
          onChange: (event) => { setSelected(Number(event.target.value)) },
        }, (page.versions ?? []).map(item => h('option', {
          key: item.n,
          value: String(item.n),
        }, pagesT('pages.versionOption', { n: item.n, time: pagesFormatTime(item.createdAt) })))),
        h('span', { className: 'dwb-pg-grow' }),
        h('button', { type: 'button', className: 'dwb-pg-ghost', onClick: copyHtml },
          h(ui.IconCopyOutlineRegular, { size: 14 }),
          copied ? pagesT('pages.tab.copied') : pagesT('pages.tab.copy')),
        revealPath === undefined ? null : h('button', { type: 'button', className: 'dwb-pg-ghost', onClick: reveal },
          h(ui.IconFolderOpenOutlineRegular, { size: 14 }),
          pagesT('pages.tab.reveal')),
        h('button', { type: 'button', className: 'dwb-pg-ghost', onClick: remove },
          h(ui.IconTrashOutlineRegular, { size: 14 }),
          pagesT('pages.tab.delete'))),
      actionError === undefined ? null : h('div', { className: 'dwb-pg-error', role: 'alert' }, actionError),
      selected === version && Array.isArray(warningInfo?.warnings) && warningInfo.warnings.length > 0
        ? h('details', { className: 'dwb-pg-warnings' },
          h('summary', null, pagesT('pages.tab.warnings', { shown: warningInfo.warnings.length, count: warningInfo.count })),
          warningInfo.warnings.map((warning, index) => h('div', { key: index }, warning)))
        : null,
      blocked.length > 0 && !blockedClosed
        ? h('div', { className: 'dwb-pg-blocked', role: 'alert' },
          h(ui.IconWarningOutlineRegular, { size: 14 }),
          h('span', { className: 'dwb-pg-blockedtext' }, pagesT('pages.tab.blocked', { blocked: blocked[blocked.length - 1] })),
          h('button', { type: 'button', className: 'dwb-pg-ghost', onClick: () => { setBlockedClosed(true) } }, pagesT('pages.tab.blockedClose')))
        : null,
      scripts.active && !scripts.allowed && blobUrl !== undefined && !loadFailed
        ? h('div', { className: 'dwb-pg-scripts', role: 'status' },
          h(ui.IconShieldOutlineRegular, { size: 14 }),
          h('span', { className: 'dwb-pg-blockedtext' }, pagesT('pages.tab.scripts')),
          h('button', { type: 'button', className: 'dwb-pg-ghost', onClick: runScripts }, pagesT('pages.tab.runScripts')))
        : null,
      loadFailed
        ? h('div', { className: 'dwb-pg-frame dwb-pg-frame-empty', role: 'alert' },
          pagesT(loadFailed === 'missing' ? 'pages.tab.missing' : 'pages.tab.readFailed'),
          loadFailed === 'error' ? h('button', { type: 'button', className: 'dwb-pg-linkbtn', onClick: () => setAttempt(n => n + 1) }, pagesT('pages.panel.retry')) : null)
        : blobUrl === undefined
          ? h('div', { className: 'dwb-pg-frame dwb-pg-frame-empty' }, pagesT('pages.tab.loading'))
          : h('iframe', {
            // sandbox 只在加载时生效：点了「运行脚本」要换一个预览框重新加载。
            key: `${blobUrl}#${sandbox}`,
            ref: frameRef,
            className: 'dwb-pg-frame',
            src: blobUrl,
            title: page.title ?? page.id,
            sandbox,
          }))
  }

  /**
   * 标签内容：按地址里的页面和版本显示预览；页面不在列表里（已删除或损坏）时写明。
   * @param {{ useTabInfo: Function }} props 标签组件属性。
   * @returns {unknown} React 节点。
   */
  function PagesTabBody({ useTabInfo }) {
    const { tab } = useTabInfo()
    const parsed = parsePagesAddress(tab.contentId)
    const [snapshot, setSnapshot] = useState(pagesStore?.get())
    useEffect(() => {
      setSnapshot(pagesStore.get())
      return pagesStore.subscribe(() => { setSnapshot(pagesStore.get()) })
    }, [])
    const reload = useCallback(() => { void pagesStore.load() }, [])
    const [removed, setRemoved] = useState()
    const page = removed?.id === parsed?.pageId ? removed : snapshot.pages.find(item => item.id === parsed?.pageId && item.corrupt !== true)
    const found = page?.versions?.some(item => item.n === parsed?.version) === true
    const [checked, setChecked] = useState()
    useEffect(() => {
      if (!parsed || found) return
      let live = true
      void pagesStore.load().then(() => { if (live) setChecked(tab.contentId) })
      return () => { live = false }
    }, [tab.contentId, found])
    if (!found) {
      if (parsed && checked !== tab.contentId) return h('div', { className: 'dwb-pg-state' }, pagesT('pages.tab.loading'))
      return h('div', { className: 'dwb-pg-state' }, pagesT('pages.tab.missing'),
        parsed ? h('button', { type: 'button', className: 'dwb-pg-linkbtn', onClick: reload }, pagesT('pages.panel.retry')) : null)
    }
    const version = parsed.version
    return h('div', { className: 'dwb-pg-tab' },
      h(PagesPreview, { key: page.id, page, version, warningInfo: tab.navigation?.params, onRemoved: setRemoved,
        onDeleted: reload, onRestored: async () => { await pagesStore.load(); setRemoved(undefined) } }))
  }

  /** 侧边栏面板按钮的图标。 */
  function PagesPanelIcon({ size }) {
    return h(ui.IconGlobeOutlineRegular, { size })
  }

  /**
   * 侧边栏「页面」整页：左边列表（搜索、最近更新在前），右边预览；空状态和读取失败各有说法。
   * 面板页里 openResource 会抛错（DSH 的行为），操作都在页面内做。
   * @returns {unknown} React 节点。
   */
  function PagesPanelPage() {
    const [snapshot, setSnapshot] = useState(pagesStore?.get() ?? { status: 'loading', pages: [] })
    const [query, setQuery] = useState('')
    const [selectedId, setSelectedId] = useState(undefined)
    const [removed, setRemoved] = useState()
    useEffect(() => {
      setSnapshot(pagesStore.get())
      return pagesStore.subscribe(() => { setSnapshot(pagesStore.get()) })
    }, [])
    useEffect(() => {
      void pagesStore.load()
    }, [])
    const published = snapshot.pages.filter(page => page.corrupt !== true)
    const pages = pagesFilterPages(published, query)
    // 搜索没有结果、从未发布和只有损坏记录分开写。
    const noMatch = published.length > 0 && pages.length === 0
    const corruptOnly = published.length === 0 && snapshot.pages.some(page => page.corrupt === true)
    const emptyTitleKey = noMatch ? 'pages.panel.noMatch' : corruptOnly ? 'pages.panel.corrupt' : 'pages.panel.emptyTitle'
    const selected = removed ?? pages.find(page => page.id === selectedId) ?? pages[0]
    const itemRefs = useRef([])
    const onListKeyDown = (event) => {
      const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End']
      if (!keys.includes(event.key) || pages.length === 0 || !isPlainKey(event)) return
      const at = itemRefs.current.findIndex(node => node === event.target)
      if (at < 0) return
      event.preventDefault()
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? pages.length - 1
        : (at + (event.key === 'ArrowDown' ? 1 : -1) + pages.length) % pages.length
      itemRefs.current[next]?.focus?.()
    }
    return h('div', { className: 'dwb-pg-panel', 'data-dsh-workbench-pages-panel': '' },
      h('div', { className: 'dwb-pg-list' },
        h('div', { className: 'dwb-pg-search' },
          h(ui.IconSearchOutlineRegular, { size: 14 }),
          h('input', {
            type: 'text', value: query,
            placeholder: pagesT('pages.panel.search'), 'aria-label': pagesT('pages.panel.search'),
            onChange: (event) => { setRemoved(undefined); setQuery(event.target.value) },
          })),
        snapshot.status === 'error'
          ? h('div', { className: 'dwb-pg-empty' },
            h('div', null, pagesT('pages.panel.loadFailed')),
            h('button', { type: 'button', className: 'dwb-pg-linkbtn', onClick: () => { void pagesStore.load() } }, pagesT('pages.panel.retry')))
          : snapshot.status === 'loading'
            ? h('div', { className: 'dwb-pg-empty' }, pagesT('pages.tab.loading'))
            : pages.length === 0
              ? h('div', { className: 'dwb-pg-empty' },
                h('b', null, pagesT(emptyTitleKey)),
                noMatch || corruptOnly ? null : h('span', null, pagesT('pages.panel.emptyBody')))
              : h('ul', { className: 'dwb-pg-items', onKeyDown: onListKeyDown }, pages.map((page, pageIndex) => {
                const latest = pagesLatestVersion(page)
                return h('li', { key: page.id },
                  h('button', {
                    type: 'button', className: 'dwb-pg-item',
                    ref: node => { if (node) itemRefs.current[pageIndex] = node; else delete itemRefs.current[pageIndex] },
                    'data-selected': selected?.id === page.id || undefined,
                    'aria-current': selected?.id === page.id ? 'true' : undefined,
                    onClick: () => { setRemoved(undefined); setSelectedId(page.id) },
                  },
                  h('span', { className: 'dwb-pg-itemtitle' }, page.title ?? page.id),
                  h('span', { className: 'dwb-pg-itemmeta' }, [
                    latest === undefined ? '' : pagesT('pages.panel.versions', { n: latest.n }),
                    latest === undefined ? '' : pagesFormatBytes(latest.size ?? 0),
                    latest === undefined ? '' : pagesFormatTime(latest.createdAt),
                  ].filter(text => text !== '').join(' · '))))
              }))),
      selected === undefined
        ? h('div', { className: 'dwb-pg-main dwb-pg-empty' }, snapshot.status === 'ready' ? pagesT(emptyTitleKey) : null)
        : h('div', { className: 'dwb-pg-main' },
          h(PagesPreview, {
            key: selected.id,
            page: selected,
            version: pagesLatestVersion(selected)?.n ?? 1,
            onDeleted: () => { void pagesStore.load() },
            onRemoved: setRemoved,
            onRestored: async () => { await pagesStore.load(); setRemoved(undefined) },
          })))
  }

  /**
   * 对话里的工具行：成功时一行「已发布页面「标题」第 N 版 · 大小 · 内联了什么」加「打开」，
   * 失败整行变红写原因；展开看参数和结果原文。元数据走工具结果的 meta
   * （presentationMeta，核实过：pipeline 把它记进 block.meta）。
   * @param {{ phase: string, block: object, t: Function }} props 工具行属性。
   * @returns {unknown} React 节点。
   */
  function PublishRow({ phase, block }) {
    const [expanded, setExpanded] = useState(false)
    if (phase === 'preparing' || block === undefined || !('kind' in block)) {
      return h('div', { 'data-tool': 'publish_page', 'data-state': 'running' },
        h(ui.DisclosureRow, {
          title: pagesT('pages.row.title'),
          icon: h(ui.IconGlobeOutlineRegular, { size: 14 }),
          open: false,
          expandable: false,
          onToggle: () => {},
          running: true,
        }))
    }
    const meta = pagesCanOpenPublished(block.meta) ? block.meta : undefined
    const details = (block.content ?? []).map(item => (item.type === 'text' ? item.text : JSON.stringify(item))).join('\n')
    const args = block.call?.argsRaw ?? block.argsRaw ?? ''
    if (block.isError) {
      return h('div', { 'data-tool': 'publish_page', 'data-state': 'error' },
        h(ui.DisclosureRow, {
          title: pagesT('pages.row.title'),
          icon: h(ui.IconWarningOutlineRegular, { size: 14 }),
          open: expanded && details !== '',
          expandable: details !== '',
          expandOnRowClick: true,
          keepContentWhenOpen: true,
          onToggle: () => { setExpanded(value => !value) },
          collapsedContent: toolRowSummary(pagesT('pages.row.failed', { reason: details.split('\n')[0] }), { error: true }),
        }, h('pre', { className: 'dwb-pg-raw' }, details)))
    }
    const inline = pagesInlineParams(meta?.assets)
    const summary = [
      meta === undefined ? '' : pagesT('pages.version', { n: meta.n }),
      meta === undefined ? '' : pagesFormatBytes(meta.size ?? 0),
      meta?.assets && inline.any ? pagesT('pages.inline', inline) : '',
    ].filter(text => text !== '').join(' · ')
    return h('div', { 'data-tool': 'publish_page', 'data-state': 'ok' },
      h(ui.DisclosureRow, {
        title: meta?.title ?? pagesT('pages.row.title'),
        icon: h(ui.IconGlobeOutlineRegular, { size: 14 }),
        open: expanded && (details !== '' || args !== ''),
        expandable: details !== '' || args !== '',
        expandOnRowClick: true,
        keepContentWhenOpen: true,
        onToggle: () => { setExpanded(value => !value) },
        collapsedContent: toolRowSummary(summary, {
          suffix: meta === undefined ? undefined : h('button', {
            type: 'button', className: 'dwb-pg-openbtn',
            onClick: (event) => {
              event.stopPropagation()
              pagesOpen(meta.id, meta.n)
            },
          }, pagesT('pages.row.open')),
        }),
      }, h('pre', { className: 'dwb-pg-raw' }, [args, details].filter(text => text !== '').join('\n\n'))))
  }

  /**
   * 文件预览里的「发布为页面」按钮：只在会话工作区里的 .html/.htm 上出现；
   * 点了 POST publish（走和工具同一份读文件与内联），成功后在右侧栏打开页面标签。
   * 预览的是远程主机上的文件时不显示：发布读的是本机文件，会发布本机同一位置的另一份。
   * @param {{ absolutePath?: string, sessionId?: string, hostId?: string }} props 文件预览插槽属性（条目拿 absolutePath）；hostId 只在远程主机的文件上有，DSH 0.4 起提供。
   * @returns {unknown} React 节点。
   */
  function PublishPageAction({ absolutePath, sessionId, hostId }) {
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState(undefined)
    const request = useRef(0)
    useEffect(() => {
      setBusy(false)
      setError(undefined)
      return () => { request.current++ }
    }, [absolutePath, sessionId])
    const cwd = pagesCtx.sessions.list.getSnapshot().byId[sessionId]?.cwd
    const relative = hostId === undefined ? pagesShouldOfferPublish(absolutePath, cwd) : undefined
    if (relative === undefined) return null
    const publish = async (event) => {
      const ctx = pagesCtx, mine = ++request.current
      const trigger = event?.currentTarget
      setBusy(true)
      setError(undefined)
      const result = await pagesPost('publish', { sessionId, path: relative })
      if (result.ok) void pagesStore.load()
      if (request.current !== mine || ctx !== pagesCtx) return
      setBusy(false)
      if (!result.ok) {
        setError(result.message)
        return
      }
      if (ctx.sidebarRight.mounted.getSnapshot() !== sessionId || trigger?.closest?.('[aria-hidden="true"]')) return
      pagesOpen(result.page.id, result.page.n, result.warnings)
    }
    return h('span', { className: 'dwb-pg-docaction' },
      h('button', {
        type: 'button', className: 'dwb-pg-publishbtn', disabled: busy,
        onClick: publish,
      }, h(ui.IconGlobeOutlineRegular, { size: 14 }), busy ? pagesT('pages.publishing') : pagesT('pages.publish')),
      error === undefined ? null : h('span', { className: 'dwb-pg-docerror', role: 'alert' }, pagesT('pages.publishFailed', { reason: error })))
  }

  /** 本模块自己的样式。 */
  const PAGES_CSS = `
  .dwb-pg-tab{height:100%;min-height:0;display:flex;flex-direction:column}
  .dwb-pg-preview{height:100%;min-height:0;display:flex;flex-direction:column}
  .dwb-pg-tool{flex:none;display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:4px;padding:6px 8px;border-bottom:.5px solid var(--dsw-alias-border-l3)}
  .dwb-pg-version{border:none;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer;max-width:150px}
  .dwb-pg-grow{flex:1 1 auto}
  .dwb-pg-ghost{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 8px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;cursor:pointer}
  .dwb-pg-ghost:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
  .dwb-pg-ghost:disabled{opacity:.5;cursor:default}
  .dwb-pg-error{flex:none;padding:5px 10px;font-size:12px;color:var(--dsw-alias-state-error-primary);border-bottom:.5px solid var(--dsw-alias-border-l3)}
  .dwb-pg-blocked{flex:none;display:flex;align-items:center;gap:8px;margin:8px 8px 0;padding:6px 10px;border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-state-warn-tertiary);color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px}
  .dwb-pg-blocked svg{flex:none;color:var(--dsw-alias-state-warn-primary)}
  .dwb-pg-warnings{flex:none;max-height:25%;overflow:auto;overscroll-behavior:contain;overflow-wrap:anywhere;padding:6px 10px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
  .dwb-pg-warnings summary{cursor:pointer}
  .dwb-pg-blockedtext{flex:1 1 auto;min-width:0;overflow-wrap:anywhere}
  .dwb-pg-scripts{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;margin:8px 8px 0;padding:6px 10px;border-radius:var(--dsw-radius-lg);border:.5px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px}
  .dwb-pg-scripts svg{flex:none;color:var(--dsw-alias-label-secondary)}
  .dwb-pg-scripts .dwb-pg-blockedtext{flex:1 1 200px}
  .dwb-pg-scripts .dwb-pg-ghost{flex:none;white-space:nowrap;border:.5px solid var(--dsw-alias-border-l2)}
  /* 网页预览的画布：预览的是别人写的网页，网页内容默认白底，深色主题下也是白的，所以这里写死 #fff。 */
  .dwb-pg-frame{flex:1 1 auto;min-height:0;width:100%;border:none;background:#fff}
  body[data-ds-dark-theme] .dwb-pg-frame{background:#fff}
  .dwb-pg-frame-empty{display:grid;place-content:center;justify-items:center;background:transparent;color:var(--dsw-alias-label-tertiary);font-size:13px}
  .dwb-pg-state{flex:1 1 auto;display:grid;place-content:center;justify-items:center;gap:8px;padding:16px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:13px}
  .dwb-pg-undo{display:flex;align-items:center;gap:10px;font-size:12px;color:var(--dsw-alias-label-tertiary)}
  .dwb-pg-linkbtn{border:none;background:transparent;color:var(--dsw-alias-link);font-size:12px;cursor:pointer;padding:0}
  .dwb-pg-linkbtn:hover{text-decoration:underline}
  .dwb-pg-panel{height:100%;min-height:0;display:grid;grid-template-columns:minmax(240px,340px) minmax(0,1fr)}
  /* 列表与版本选择放不下时，工具栏随预览移到列表下方。 */
  @media (max-width:640px){
    .dwb-pg-panel:has(.dwb-pg-tool){grid-template-columns:minmax(0,1fr);grid-template-rows:fit-content(35%) minmax(0,1fr)}
    .dwb-pg-list{min-height:0}
  }
  .dwb-pg-list{min-width:0;display:flex;flex-direction:column;border-right:.5px solid var(--dsw-alias-border-l3)}
  .dwb-pg-search{flex:none;display:flex;align-items:center;gap:6px;margin:10px 10px 6px;padding:4px 8px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-tertiary)}
  .dwb-pg-search input{flex:1 1 auto;min-width:0;border:none;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;outline:none}
  .dwb-pg-search input::placeholder{color:var(--dsw-alias-label-dimmed)}
  .dwb-pg-items{flex:1 1 auto;min-height:0;overflow-y:auto;margin:0;padding:4px 6px 10px;list-style:none}
  .dwb-pg-item{display:flex;flex-direction:column;gap:2px;width:100%;padding:8px 10px;border:none;border-radius:var(--dsw-radius-md);background:transparent;text-align:left;cursor:pointer}
  .dwb-pg-item:hover{background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-pg-item[data-selected]{background:var(--dsw-alias-interactive-bg-active)}
  .dwb-pg-itemtitle{font-size:13px;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .dwb-pg-itemmeta{font-size:12px;color:var(--dsw-alias-label-tertiary)}
  .dwb-pg-empty{flex:1 1 auto;display:grid;place-content:center;justify-items:center;gap:6px;padding:24px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:13px}
  .dwb-pg-empty>b{font-size:14px;font-weight:500;color:var(--dsw-alias-label-secondary)}
  .dwb-pg-main{min-width:0;min-height:0;display:flex;flex-direction:column}
  .dwb-pg-openbtn{flex:none;display:inline-flex;align-items:center;height:24px;padding:0 10px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l3);color:var(--dsw-alias-label-primary);font-size:12px;cursor:pointer}
  .dwb-pg-openbtn:hover{background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-pg-raw{margin:0;padding:8px 12px;font:var(--dsw-font-markdown-code-block,12px ui-monospace,monospace);white-space:pre-wrap;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary);max-height:280px;overflow-y:auto}
  .dwb-pg-docaction{display:inline-flex;align-items:center;gap:8px}
  .dwb-pg-publishbtn{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 9px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;cursor:pointer}
  .dwb-pg-publishbtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
  .dwb-pg-publishbtn:disabled{opacity:.5;cursor:default}
  .dwb-pg-docerror{font-size:12px;color:var(--dsw-alias-state-error-primary);max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .dwb-pg-search:focus-within{border-color:var(--dsw-alias-state-business-primary)}
  .dwb-pg-version:focus-visible,.dwb-pg-ghost:focus-visible,.dwb-pg-linkbtn:focus-visible,.dwb-pg-item:focus-visible,.dwb-pg-openbtn:focus-visible,.dwb-pg-publishbtn:focus-visible,.dwb-pg-warnings summary:focus-visible,.dwb-pg-preview:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
  `

  /**
   * 挂载本功能的界面（插件页里这一行开着时调用）。
   * @param {{ctx: object, store: object, t: Function}} app 入口上下文。
   * @returns {() => void} 撤销函数：这一行关掉时调用，撤掉本功能注册的全部界面。
   */
  function applyPages(app) {
    const { ctx } = app
    pagesCtx = ctx
    pagesT = app.t
    pagesStore = pagesStore ?? createPagesClientStore()
    const disposers = [mountModuleStyle('dsh-workbench-pages', PAGES_CSS)]
    const keep = (dispose) => { disposers.push(dispose) }

    keep(ctx.effect(() => ctx.resources.register({
      protocol: PAGES_PROTOCOL,
      // 页面不需要 retain 会话：资源给一帧 { address }，标签按地址自己拉内容。
      async *open(address, { signal }) {
        if (parsePagesAddress(address) === undefined) throw new Error(`dsh-workbench/pages: 地址无效 ${address}`)
        if (signal.aborted) return
        yield { ok: true, value: { address } }
        await pagesWaitForAbort(signal)
      },
    }), '@miint-sunny/dsh-workbench/pages: resources'))

    keep(ctx.effect(() => ctx.sidebarRightTabs.register({
      id: PAGES_TAB_ID,
      kind: PAGES_PROTOCOL,
      patterns: [PAGES_ADDRESS_PREFIX + '**'],
      priority: 'extension',
      multiple: true,
      keepMounted: true,
      canOpen: (address) => parsePagesAddress(address) !== undefined,
      title: (address) => {
        const parsed = parsePagesAddress(address)
        const entry = parsed === undefined ? undefined : pagesStore.get().pages.find(page => page.id === parsed.pageId)
        return entry?.title ?? pagesT('pages.tab.fallback')
      },
    }), '@miint-sunny/dsh-workbench/pages: tab type'))

    keep(ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
      name: 'sidebar.right.pane.tab',
      key: PAGES_TAB_ID,
      locale: PACKAGE_NAME,
    }, PagesTabBody)), '@miint-sunny/dsh-workbench/pages: tab body'))

    keep(ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist',
      id: PAGES_PANEL_ID,
      order: 21,
      locale: PACKAGE_NAME,
      label: () => pagesT('pages.panel'),
    }, PagesPanelIcon)), '@miint-sunny/dsh-workbench/pages: panel button'))

    keep(ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
      name: 'main',
      key: PAGES_PANEL_ID,
      locale: PACKAGE_NAME,
    }, PagesPanelPage)), '@miint-sunny/dsh-workbench/pages: panel page'))

    keep(ctx.effect(() => ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
      name: 'tool.call.toolview',
      key: 'publish_page',
      locale: PACKAGE_NAME,
    }, PublishRow)), '@miint-sunny/dsh-workbench/pages: tool row'))

    keep(ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document.actions', () => ctx.slots.register({
      name: 'sidebar.right.tab.document.actions',
      id: 'dsh-workbench-pages',
      locale: PACKAGE_NAME,
    }, PublishPageAction)), '@miint-sunny/dsh-workbench/pages: document action'))

    void pagesStore.load()

    return () => {
      for (const dispose of disposers.splice(0).reverse()) dispose()
      pagesCtx = undefined
      pagesT = undefined
    }
  }

  defineFeature('pages', { inject: PAGES_INJECT, zh: PAGES_ZH, en: PAGES_EN, mount: applyPages })

  // ---- src/client/browser-viewport-model.js ----
  /**
   * 浏览器视口尺寸（dsh-workbench/browser-viewport）的纯逻辑：尺寸预设、横竖对调、自定义的范围检查、
   * 缩放比例，以及套在网页框上的样式。不碰 DOM，`node --test` 直接可跑；DOM 和界面在 browser-viewport.js。
   *
   * 尺寸的状态：`{ preset: 'auto' }`，或 `{ preset: 'phone' | 'tablet' | 'desktop' | 'custom', width, height }`。
   * 固定尺寸里的 width、height 就是网页看到的视口（已经按方向对调过）。
   *
   * 缩放用 `transform: scale()`，不用 webview 的 `setZoomFactor`：
   * 两种做法点击、滚轮、键盘焦点都对，但 setZoomFactor 会改设备像素比、视口会差 1 像素、系数有 0.25 的下限、
   * 换域名后要重设；transform 对 iframe 和 webview 是同一套，网页视口精确等于设定值。
   */

  /** 自定义尺寸的下限和上限（宽、高都适用）。 */
  const BROWSER_VIEWPORT_MIN = 240
  const BROWSER_VIEWPORT_MAX = 3840
  /** 网页框四周留的空：宽、高各减掉这么多再算缩放（每边 8 像素）。 */
  const BROWSER_VIEWPORT_MARGIN = 16

  /** 尺寸预设：手机和平板是竖向的，桌面是横向的。 */
  const BROWSER_VIEWPORT_PRESETS = Object.freeze([
    Object.freeze({ id: 'phone', width: 375, height: 812 }),
    Object.freeze({ id: 'tablet', width: 768, height: 1024 }),
    Object.freeze({ id: 'desktop', width: 1280, height: 800 }),
  ])

  /** 默认：自动，网页和卡片一样大，一切照官方的样子。 */
  const BROWSER_VIEWPORT_AUTO = Object.freeze({ preset: 'auto' })

  /** 套在网页框（webview 或 iframe）上的样式键；还原时逐个清掉，不动官方原有的 display、border 等。 */
  const BROWSER_VIEWPORT_FRAME_KEYS = Object.freeze(['position', 'left', 'top', 'flex', 'width', 'height', 'transform', 'transformOrigin'])
  /** 套在网页框外面那层容器上的样式键。 */
  const BROWSER_VIEWPORT_CONTAINER_KEYS = Object.freeze(['position', 'overflow'])

  /** 是固定尺寸（有宽高）而不是自动。 */
  function browserViewportFixed(state) {
    return state !== undefined && state !== null && state.preset !== 'auto' && Number.isFinite(state.width) && Number.isFinite(state.height)
  }

  /**
   * 选一个预设，得到它原本方向的尺寸。
   * @param {string} id 'auto'、'phone'、'tablet' 或 'desktop'。
   * @returns {object | undefined} 尺寸状态；自定义要给宽高（browserViewportCustom），未知的名字也没有。
   */
  function browserViewportPreset(id) {
    if (id === 'auto') return BROWSER_VIEWPORT_AUTO
    const preset = BROWSER_VIEWPORT_PRESETS.find(item => item.id === id)
    return preset === undefined ? undefined : { preset: preset.id, width: preset.width, height: preset.height }
  }

  /**
   * 现在是竖向还是横向：宽大于高是横向，其余（含正方形）是竖向。
   * @param {object} state 尺寸状态。
   * @returns {'portrait' | 'landscape' | undefined} 自动时没有方向。
   */
  function browserViewportOrientation(state) {
    if (!browserViewportFixed(state)) return undefined
    return state.width > state.height ? 'landscape' : 'portrait'
  }

  /**
   * 横竖对调：不是要的方向就把宽和高互换，预设名不变；已经是那个方向、或者是自动时原样返回。
   * @param {object} state 尺寸状态。
   * @param {'portrait' | 'landscape'} orientation 要的方向。
   * @returns {object} 新状态（没变时就是原对象）。
   */
  function browserViewportOrient(state, orientation) {
    const current = browserViewportOrientation(state)
    if (current === undefined || current === orientation) return state
    return { ...state, width: state.height, height: state.width }
  }

  /** 一个输入框的内容：只收十进制整数的数字，再看范围。 */
  function browserViewportDimension(text) {
    if (typeof text !== 'string' && typeof text !== 'number') return { error: 'integer' }
    const trimmed = String(text).trim()
    if (!/^[0-9]+$/.test(trimmed)) return { error: 'integer' }
    const value = Number(trimmed)
    return value >= BROWSER_VIEWPORT_MIN && value <= BROWSER_VIEWPORT_MAX ? { value } : { error: 'range' }
  }

  /**
   * 自定义尺寸：宽和高都要是 240 到 3840 的整数。有一个不对就不改尺寸，错误按宽、高分别给出。
   * @param {string} widthText 宽输入框的内容。
   * @param {string} heightText 高输入框的内容。
   * @returns {{ ok: true, state: object } | { ok: false, errors: { width?: 'integer' | 'range', height?: 'integer' | 'range' } }} 结果。
   */
  function browserViewportCustom(widthText, heightText) {
    const width = browserViewportDimension(widthText)
    const height = browserViewportDimension(heightText)
    if (width.error === undefined && height.error === undefined) {
      return { ok: true, state: { preset: 'custom', width: width.value, height: height.value } }
    }
    const errors = {}
    if (width.error !== undefined) errors.width = width.error
    if (height.error !== undefined) errors.height = height.error
    return { ok: false, errors }
  }

  /**
   * 缩放比例：卡片内容区去掉留白后，把视口放进去所需的比例，取宽、高里更紧的那个，最大 1（不放大）。
   * @param {object} state 尺寸状态。
   * @param {{ width: number, height: number }} container 卡片内容区的大小（CSS 像素）。
   * @param {number} [margin] 留白。
   * @returns {number | undefined} 比例；自动、或卡片还没有大小（藏着、还没排版）时 undefined。
   */
  function browserViewportFit(state, container, margin = BROWSER_VIEWPORT_MARGIN) {
    if (!browserViewportFixed(state)) return undefined
    const availableWidth = Number(container?.width) - margin
    const availableHeight = Number(container?.height) - margin
    if (!(availableWidth > 0) || !(availableHeight > 0)) return undefined
    return Math.min(availableWidth / state.width, availableHeight / state.height, 1)
  }

  /**
   * 缩放比例写成百分数：四舍五入成整数，最小显示 1%。
   * @param {number} scale 比例。
   * @returns {number} 百分数。
   */
  function browserViewportPercent(scale) {
    return Math.max(1, Math.round(scale * 100))
  }

  /**
   * 套在网页框上的样式：框按视口的宽高排版，居中，再按比例缩小。元素的排版尺寸就是网页的视口，
   * transform 不改排版，所以网页里的 innerWidth × innerHeight 精确等于设定值，设备像素比也不变。
   * @param {object} state 尺寸状态。
   * @param {number | undefined} scale 缩放比例。
   * @returns {Record<string, string> | undefined} 样式（键见 BROWSER_VIEWPORT_FRAME_KEYS）；自动或没有比例时 undefined。
   */
  function browserViewportFrameStyle(state, scale) {
    if (!browserViewportFixed(state) || !Number.isFinite(scale) || !(scale > 0)) return undefined
    return {
      position: 'absolute',
      left: '50%',
      top: '50%',
      flex: 'none',
      width: `${state.width}px`,
      height: `${state.height}px`,
      transform: `translate(-50%, -50%) scale(${Number(scale.toFixed(6))})`,
      transformOrigin: 'center',
    }
  }

  /**
   * 网页框外面那层容器的样式：作绝对定位的参照，并裁掉溢出。
   * @returns {Record<string, string>} 样式（键见 BROWSER_VIEWPORT_CONTAINER_KEYS）。
   */
  function browserViewportContainerStyle() {
    return { position: 'relative', overflow: 'hidden' }
  }

  /**
   * 「视口尺寸」菜单的各项：自动、手机、平板、桌面、自定义；打勾的是当前的预设（横竖对调后仍是它）。
   * 预设一项带它本来的宽高，不随横竖变。
   * @param {object} state 尺寸状态。
   * @returns {{ id: string, width?: number, height?: number, checked: boolean }[]} 菜单项。
   */
  function browserViewportMenuItems(state) {
    const selected = state?.preset ?? 'auto'
    return [
      { id: 'auto', checked: selected === 'auto' },
      ...BROWSER_VIEWPORT_PRESETS.map(item => ({ id: item.id, width: item.width, height: item.height, checked: selected === item.id })),
      { id: 'custom', checked: selected === 'custom' },
    ]
  }

  // ---- src/client/browser-viewport.js ----
  /**
   * 浏览器视口尺寸（dsh-workbench/browser-viewport）：官方浏览器卡片（右侧栏的「浏览器」）工具栏里的「视口尺寸」按钮。
   * 点开选：自动、手机、平板、桌面、自定义，另有竖向、横向；选了固定尺寸后，网页框（桌面端 webview，网页端 iframe）
   * 按这个宽高排版，再缩放进卡片，工具栏下面多一行写着尺寸和缩放比例。每张卡片各记各的。
   *
   * 官方工具栏没有给插件留位置，按钮和状态行是往它的 DOM 里插的节点：MutationObserver 盯着整页，官方重新渲染把节点弄丢时补回，
   * 已经在就不再插。网页端换标签会卸掉卡片的 DOM、回来是新的，所以状态按右侧栏的 occurrence（标签存活期间不变的 id）记，
   * 不按 DOM 节点记。官方的类名带构建哈希前缀（形如 k_IHJa_toolbar），按「_类名」匹配；结构对不上时什么也不做，卡片保持官方的样子。
   * 尺寸怎么算、怎么缩放见 browser-viewport-model.js。
   */

  /** 这一行不要 DSH 的别的服务：界面挂在壳层的 shell.overlay 槽位里。 */
  const BROWSER_VIEWPORT_INJECT = []

  const BROWSER_VIEWPORT_ZH = {
    'browserViewport.button': '视口尺寸',
    'browserViewport.auto': '自动',
    'browserViewport.autoHint': '卡片大小',
    'browserViewport.phone': '手机',
    'browserViewport.tablet': '平板',
    'browserViewport.desktop': '桌面',
    'browserViewport.custom': '自定义…',
    'browserViewport.size': '{width} × {height}',
    'browserViewport.orientation': '方向',
    'browserViewport.portrait': '竖向',
    'browserViewport.landscape': '横向',
    'browserViewport.width': '宽',
    'browserViewport.widthName': '宽度',
    'browserViewport.height': '高',
    'browserViewport.heightName': '高度',
    'browserViewport.apply': '应用',
    'browserViewport.status': '视口 {width} × {height}，缩放 {percent}%',
    'browserViewport.error.width.range': '宽度需在 {min} 到 {max} 之间',
    'browserViewport.error.height.range': '高度需在 {min} 到 {max} 之间',
    'browserViewport.error.width.integer': '宽度需为整数',
    'browserViewport.error.height.integer': '高度需为整数',
  }

  const BROWSER_VIEWPORT_EN = {
    'browserViewport.button': 'Viewport size',
    'browserViewport.auto': 'Automatic',
    'browserViewport.autoHint': 'Tab size',
    'browserViewport.phone': 'Phone',
    'browserViewport.tablet': 'Tablet',
    'browserViewport.desktop': 'Desktop',
    'browserViewport.custom': 'Custom…',
    'browserViewport.size': '{width} × {height}',
    'browserViewport.orientation': 'Orientation',
    'browserViewport.portrait': 'Portrait',
    'browserViewport.landscape': 'Landscape',
    'browserViewport.width': 'W',
    'browserViewport.widthName': 'Width',
    'browserViewport.height': 'H',
    'browserViewport.heightName': 'Height',
    'browserViewport.apply': 'Apply',
    'browserViewport.status': 'Viewport {width} × {height}, zoom {percent}%',
    'browserViewport.error.width.range': 'Width must be {min} to {max}',
    'browserViewport.error.height.range': 'Height must be {min} to {max}',
    'browserViewport.error.width.integer': 'Width must be a whole number',
    'browserViewport.error.height.integer': 'Height must be a whole number',
  }

  /**
   * 样式。颜色和圆角都用 DSH 的变量；面板的层级和 DSH 自己的菜单一样（1100）。面板盖在任意网页上，所以背景不透明
   * （--dsw-alias-bg-layer-2），不用 DSH 菜单那种磨砂半透明：背后是浅色网页时，半透明会让整块发灰、次要文字看不清。按钮的尺寸、颜色照官方 `.tool`（28 像素、圆角 sm），同时借用官方按钮的类名，
   * 这里的 `:where()` 只是借不到类名时的后备；状态行：12 像素、次要色、底边一条细线。
   */
  const BROWSER_VIEWPORT_CSS = `
  [data-dwb-bv=host],[data-dwb-bv=status]{display:contents}
  :where(.dwb-bv-btn){display:inline-flex;flex:0 0 auto;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
  :where(.dwb-bv-btn):hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-bv-btn[data-active]{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-active)}
  .dwb-bv-btn:focus-visible{outline:1px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-1px}
  .dwb-bv-icon{display:block;flex:none}
  .dwb-bv-status{flex:0 0 auto;box-sizing:border-box;padding:5px 10px;overflow:hidden;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;text-overflow:ellipsis;white-space:nowrap;border-bottom:.5px solid var(--dsw-alias-border-l3)}
  [data-dwb-bv=fixed]{background:repeating-linear-gradient(45deg,transparent 0 6px,var(--dsw-alias-border-l2) 6px 7px)}
  [data-dwb-bv=fixed]>[data-sidebar-browser-frame]{box-shadow:0 0 0 calc(1px / var(--dwb-bv-scale,1)) var(--dsw-alias-border-l2)}
  /* 盖在任意网页上：底色不透明、不用磨砂（背后是浅色网页时次要文字看不清） */
  .dwb-bv-menu{position:fixed;z-index:1100;box-sizing:border-box;display:grid;gap:2px;width:236px;max-width:calc(100vw - 16px);overflow:auto;padding:4px;border:0;border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-2);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent);color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}
  .dwb-bv-list{display:grid;gap:2px}
  .dwb-bv-item{display:flex;align-items:center;gap:8px;box-sizing:border-box;width:100%;height:30px;padding:0 8px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
  .dwb-bv-item:hover{background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-bv-item[aria-checked=true]{background:var(--dsw-alias-interactive-bg-hover)}
  .dwb-bv-item:focus-visible{outline:1px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-1px}
  .dwb-bv-item>svg{flex:none}
  .dwb-bv-size{margin-left:auto;color:var(--dsw-alias-label-secondary);font-size:12px;font-variant-numeric:tabular-nums}
  .dwb-bv-check{flex:none;width:16px;height:16px;margin-left:4px}
  .dwb-bv-sep{height:0;margin:4px 0;border-top:.5px solid var(--dsw-alias-border-l3)}
  .dwb-bv-label{padding:4px 8px 2px;color:var(--dsw-alias-label-secondary);font-size:12px}
  .dwb-bv-seg{display:flex;margin:0 8px 6px;background:var(--dsw-alias-interactive-bg-hover);border-radius:var(--dsw-radius-md)}
  .dwb-bv-seg button{flex:1;height:26px;padding:0;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;cursor:pointer}
  .dwb-bv-seg button[data-on]{background:var(--dsw-alias-bg-layer-1);box-shadow:var(--dsw-elevation-soft);color:var(--dsw-alias-label-primary)}
  .dwb-bv-seg button:focus-visible{outline:1px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-1px}
  .dwb-bv-seg button:disabled{opacity:.55;cursor:default}
  .dwb-bv-custom{display:grid;gap:6px;padding:4px 8px 8px}
  .dwb-bv-fields{display:flex;flex-wrap:wrap;align-items:center;gap:6px;color:var(--dsw-alias-label-secondary);font-size:12px}
  .dwb-bv-fields label{display:flex;align-items:center;gap:4px}
  .dwb-bv-input{box-sizing:border-box;width:56px;height:26px;padding:0 6px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;font-variant-numeric:tabular-nums}
  .dwb-bv-input:focus{outline:1px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-1px}
  .dwb-bv-input[aria-invalid=true]{border-color:var(--dsw-alias-state-error-primary)}
  .dwb-bv-input[aria-invalid=true]:focus{outline-color:var(--dsw-alias-state-error-primary)}
  .dwb-bv-apply{flex:none;white-space:nowrap}
  .dwb-bv-error{color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
  /* 分段轨道不再用 overflow 裁切（否则选中滑块的阴影被裁掉）：首尾按钮贴边的那两角自己跟上轨道的圆角 */
  .dwb-bv-seg button:first-child{border-top-left-radius:var(--dsw-radius-md);border-bottom-left-radius:var(--dsw-radius-md)}
  .dwb-bv-seg button:last-child{border-top-right-radius:var(--dsw-radius-md);border-bottom-right-radius:var(--dsw-radius-md)}
  `

  // ---------- 控制器（状态、缩放比例、通知界面；DOM 的部分由适配器负责） ----------

  /**
   * 控制器：记每张卡片的尺寸状态，卡片大小变了就重新算缩放，把样式交给适配器套上或还原，通知界面刷新。
   * 适配器（见 browserViewportDom）管 DOM：`findCards()` 给出页面上现有的每张官方工具栏，每张是一个「卡片柄」：
   * `key`（跨重新挂载不变的卡片键）、`toolClass`、`ensure()`（把注入的节点插进去，已在就不动，返回 `{ host, statusHost }`）、
   * `size()`（网页框所在容器的大小）、`apply(layout | undefined)`（套上或还原）、`watch(callback)`（容器大小变了、
   * 网页框被换掉时回调；返回停止函数）、`release()`（移除注入的节点并还原）。
   * @param {{ findCards: () => object[] }} adapter DOM 适配器。
   * @returns {{ scan: () => void, setState: (key: string, state: object) => void, subscribe: (listener: () => void) => () => void, getSnapshot: () => { cards: object[] }, dispose: () => void }} 控制器。
   */
  function createBrowserViewportController(adapter) {
    /** 卡片键 → 尺寸状态。只存固定尺寸的，自动不占位。卡片的 DOM 被卸掉再回来时凭它找回。 */
    const states = new Map()
    /** 卡片柄 → 现在页面上这张卡片的记录。 */
    const tracked = new Map()
    const listeners = new Set()
    let snapshot = { cards: [] }
    let serial = 0
    let disposed = false

    const publish = () => {
      snapshot = {
        cards: [...tracked.values()].map(card => ({
          id: card.id, key: card.key, host: card.host, statusHost: card.statusHost, toolClass: card.toolClass, state: card.state, scale: card.scale,
        })),
      }
      for (const listener of [...listeners]) listener()
    }

    /** 按现在的状态和卡片大小套样式。返回缩放比例有没有变（要不要通知界面）。 */
    const relayout = (card) => {
      if (card.state.preset === 'auto') {
        if (card.applied) {
          card.handle.apply(undefined)
          card.applied = false
        }
        const changed = card.scale !== undefined
        card.scale = undefined
        return changed
      }
      const scale = browserViewportFit(card.state, card.handle.size())
      // 卡片暂时没有大小（藏着、还没排版）：保持现状，不套 0，也不还原成自动。
      if (scale === undefined) return false
      card.handle.apply({ scale, frame: browserViewportFrameStyle(card.state, scale), container: browserViewportContainerStyle() })
      card.applied = true
      const changed = scale !== card.scale
      card.scale = scale
      return changed
    }

    const scan = () => {
      if (disposed) return
      const found = adapter.findCards()
      const alive = new Set(found)
      let changed = false
      for (const handle of found) {
        const parts = handle.ensure()
        const existing = tracked.get(handle)
        if (existing === undefined) {
          const card = {
            id: `card${++serial}`, handle, key: handle.key, host: parts.host, statusHost: parts.statusHost, toolClass: handle.toolClass,
            state: states.get(handle.key) ?? BROWSER_VIEWPORT_AUTO, scale: undefined, applied: false, stop: undefined,
          }
          tracked.set(handle, card)
          card.stop = handle.watch(() => { if (relayout(card)) publish() })
          relayout(card)
          changed = true
        } else if (existing.host !== parts.host || existing.statusHost !== parts.statusHost) {
          existing.host = parts.host
          existing.statusHost = parts.statusHost
          changed = true
        }
      }
      for (const [handle, card] of [...tracked]) {
        if (alive.has(handle)) continue
        card.stop?.()
        handle.release()
        tracked.delete(handle)
        changed = true
      }
      if (changed) publish()
    }

    return {
      scan,
      /** 改一张卡片的尺寸（按卡片键）；自动就是不再记。 */
      setState(key, state) {
        if (disposed) return
        if (state.preset === 'auto') states.delete(key)
        else states.set(key, state)
        for (const card of tracked.values()) {
          if (card.key !== key) continue
          card.state = state
          relayout(card)
        }
        publish()
      },
      subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      getSnapshot: () => snapshot,
      dispose() {
        disposed = true
        for (const [handle, card] of tracked) {
          card.stop?.()
          handle.release()
        }
        tracked.clear()
        states.clear()
        snapshot = { cards: [] }
        // 还在渲染的界面要看到「没有卡片了」；之后不再通知。
        const pending = [...listeners]
        listeners.clear()
        for (const listener of pending) listener()
      },
    }
  }

  // ---------- DOM 适配器（官方浏览器卡片的结构） ----------

  /** 官方工具栏：BrowserBody 的 `<form class={css.toolbar}>`。 */
  const BROWSER_VIEWPORT_TOOLBAR = 'form[class*="_toolbar"]'
  /** 工具栏里的地址栏容器；新按钮插在它后面（「在系统浏览器中打开」前面）。 */
  const BROWSER_VIEWPORT_ADDRESS = ':scope > [class*="_addressBox"]'
  /** 网页框所在的容器：工具栏的上一层里的 content > viewport。 */
  const BROWSER_VIEWPORT_CONTAINER = ':scope > [class*="_content"] > [class*="_viewport"]'
  /** 网页框：桌面端是 webview，网页端是 iframe，官方都标了这个属性。 */
  const BROWSER_VIEWPORT_FRAME = ':scope > [data-sidebar-browser-frame]'
  /** 右侧栏给每个标签画的外层：标签 id 和 occurrence（标签存活期间不变，跨会话不重）。 */
  const BROWSER_VIEWPORT_OCCURRENCE = '[data-sidebar-right-occurrence]'

  /** 一个工具栏里要用的三处：地址栏容器、整张卡片、网页框的容器；结构对不上时 undefined。 */
  function browserViewportParts(form) {
    const addressBox = form.querySelector(BROWSER_VIEWPORT_ADDRESS)
    const root = form.parentElement
    const viewport = root?.querySelector(BROWSER_VIEWPORT_CONTAINER)
    if (addressBox === null || viewport === null || viewport === undefined) return undefined
    return { addressBox, root, viewport }
  }

  /**
   * 给一个官方工具栏做卡片柄（接口见 createBrowserViewportController）。
   * @param {Document} doc 页面。
   * @param {HTMLFormElement} form 官方工具栏。
   * @param {string} key 卡片键。
   * @returns {object} 卡片柄。
   */
  function createBrowserViewportHandle(doc, form, key) {
    /** 元素 → 套样式之前它自己的行内值。还原时写回去，不动官方原有的行内样式。 */
    const saved = new WeakMap()
    let host
    let statusHost
    const write = (element, style, keys) => {
      let map = saved.get(element)
      if (map === undefined) {
        map = new Map()
        saved.set(element, map)
      }
      for (const name of keys) {
        if (!map.has(name)) map.set(name, element.style[name])
        element.style[name] = style[name]
      }
    }
    const restore = (element, keys) => {
      const map = saved.get(element)
      if (map === undefined) return
      for (const name of keys) {
        if (!map.has(name)) continue
        element.style[name] = map.get(name)
        map.delete(name)
      }
    }
    /** 最近一次套上样式的网页框容器。还原时直接用它，不再按结构去找：官方结构对不上时也能还原干净。 */
    let styled
    const restoreAll = () => {
      const viewport = styled
      if (viewport === undefined) return
      const frame = viewport.querySelector(BROWSER_VIEWPORT_FRAME)
      if (frame !== null) restore(frame, BROWSER_VIEWPORT_FRAME_KEYS)
      restore(viewport, BROWSER_VIEWPORT_CONTAINER_KEYS)
      viewport.style.removeProperty('--dwb-bv-scale')
      delete viewport.dataset.dwbBv
      styled = undefined
    }
    const apply = (layout) => {
      if (layout === undefined) {
        restoreAll()
        return
      }
      const parts = browserViewportParts(form)
      if (parts === undefined) return
      const frame = parts.viewport.querySelector(BROWSER_VIEWPORT_FRAME)
      write(parts.viewport, layout.container, BROWSER_VIEWPORT_CONTAINER_KEYS)
      parts.viewport.dataset.dwbBv = 'fixed'
      parts.viewport.style.setProperty('--dwb-bv-scale', String(Number(layout.scale.toFixed(6))))
      if (frame !== null) write(frame, layout.frame, BROWSER_VIEWPORT_FRAME_KEYS)
      styled = parts.viewport
    }
    return {
      key,
      get toolClass() { return form.querySelector(':scope > button[type="button"]')?.className ?? '' },
      ensure() {
        const parts = browserViewportParts(form)
        host ??= doc.createElement('span')
        statusHost ??= doc.createElement('div')
        host.dataset.dwbBv = 'host'
        statusHost.dataset.dwbBv = 'status'
        if (parts !== undefined) {
          if (host.parentElement !== form || host.previousElementSibling !== parts.addressBox) parts.addressBox.after(host)
          if (statusHost.parentElement !== form.parentElement || statusHost.previousElementSibling !== form) form.after(statusHost)
        }
        return { host, statusHost }
      },
      size() {
        const viewport = browserViewportParts(form)?.viewport
        return { width: viewport?.clientWidth ?? 0, height: viewport?.clientHeight ?? 0 }
      },
      apply,
      watch(callback) {
        const viewport = browserViewportParts(form)?.viewport
        if (viewport === undefined) return () => {}
        const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { callback() }) : undefined
        resize?.observe(viewport)
        // 官方换网页框（重新创建 webview、iframe 重新挂载）时，新的框要重新套上。
        const mutation = new MutationObserver(() => { callback() })
        mutation.observe(viewport, { childList: true })
        return () => {
          resize?.disconnect()
          mutation.disconnect()
        }
      },
      release() {
        restoreAll()
        host?.remove()
        statusHost?.remove()
        host = undefined
        statusHost = undefined
      },
    }
  }

  /**
   * 真实页面的适配器：找页面上的官方工具栏，每个工具栏配一个卡片柄（工具栏与网页容器均未更换时复用）。
   * @param {Document} [doc] 页面。
   * @returns {{ findCards: () => object[] }} 适配器。
   */
  function browserViewportDom(doc = globalThis.document) {
    /** 官方工具栏 → 卡片柄。工具栏被卸掉后从这里丢掉。 */
    const handles = new Map()
    /** 没有 occurrence 时的后备：给没有 id 的网页框容器编个号。 */
    const anonymous = new WeakMap()
    let counter = 0
    return {
      findCards() {
        const found = []
        for (const form of doc.querySelectorAll(BROWSER_VIEWPORT_TOOLBAR)) {
          const parts = browserViewportParts(form)
          if (parts === undefined) continue
          let handle = handles.get(form)
          if (handle === undefined || handle.viewport !== parts.viewport) {
            const occurrence = form.closest(BROWSER_VIEWPORT_OCCURRENCE)?.dataset.sidebarRightOccurrence
            if (!anonymous.has(parts.viewport)) anonymous.set(parts.viewport, ++counter)
            const key = occurrence ? `occurrence:${occurrence}` : `viewport:${parts.viewport.id || anonymous.get(parts.viewport)}`
            handle = createBrowserViewportHandle(doc, form, handle?.key ?? key)
            handle.viewport = parts.viewport
            handles.set(form, handle)
          }
          found.push(handle)
        }
        const present = new Set(found)
        for (const [form, handle] of [...handles]) if (!present.has(handle)) handles.delete(form)
        return found
      },
    }
  }

  // ---------- 界面 ----------

  /**
   * 菜单放在按钮下方、右边和按钮对齐；贴着窗口边时挪进来，太低时限制高度（里面滚动）。
   * @param {{ left: number, right: number, top: number, bottom: number }} anchor 按钮的矩形。
   * @param {{ width: number, height: number }} view 窗口大小。
   * @param {number} [width] 菜单宽度。
   * @returns {{ left: number, top: number, maxHeight: number }} 摆放。
   */
  function browserViewportMenuPlace(anchor, view, width = 236) {
    const gap = 4
    const margin = 8
    const left = Math.max(margin, Math.min(anchor.right - width, view.width - width - margin))
    const top = anchor.bottom + gap
    return { left, top, maxHeight: Math.max(120, view.height - top - margin) }
  }

  /** 面板现在该放的位置；没有按钮或没有窗口时 undefined。 */
  function browserViewportPlaceNow(anchor) {
    const rect = anchor?.getBoundingClientRect?.()
    if (rect === undefined || typeof window === 'undefined') return undefined
    return browserViewportMenuPlace(rect, { width: window.innerWidth ?? 1000, height: window.innerHeight ?? 800 })
  }

  /**
   * 手机、平板、桌面的图标。DSH 的组件库里没有对应的图标，照它的画法自己画：16 格、1 像素线、圆角连接、跟随文字色。
   * @param {{ kind: 'phone' | 'tablet' | 'desktop' }} props 画哪一个。
   * @returns {object} 图标元素。
   */
  function BrowserViewportIcon({ kind }) {
    // dsh-ui-guard: DSH 没有手机、平板、显示器的图标
    return h('svg', { className: 'dwb-bv-icon', viewBox: '0 0 16 16', width: 16, height: 16, fill: 'none', stroke: 'currentColor', strokeWidth: 1, strokeLinejoin: 'round', 'aria-hidden': true, focusable: 'false' },
      kind === 'desktop'
        ? [h('rect', { key: 'a', x: 1.5, y: 2.5, width: 13, height: 9, rx: 1 }), h('path', { key: 'b', d: 'M8 11.5v2.5M5 14.5h6' })]
        : [h('rect', { key: 'a', x: kind === 'tablet' ? 2.5 : 4.5, y: 1.5, width: kind === 'tablet' ? 11 : 7, height: 13, rx: 1.5 }), h('path', { key: 'b', d: 'M7 12.5h2' })])
  }

  /** 菜单里每一项左边的图标：自动和自定义用 DSH 的，手机、平板、桌面用自画的。 */
  function browserViewportRowIcon(id) {
    if (id === 'auto') return h(ui.IconFullscreenOutlineRegular, { size: 16 })
    if (id === 'custom') return h(ui.IconEditOutlineRegular, { size: 16 })
    return h(BrowserViewportIcon, { kind: id })
  }

  /**
   * 点开按钮出来的面板：尺寸预设、自定义的宽高、方向。点外面、按 Esc、点进网页、焦点移到别处都会关。
   * @param {object} props anchor 是按钮元素，state 是这张卡片的尺寸；onPick、onOrient、onApply、onClose 由按钮那边接。
   * @returns {object} 面板元素。
   */
  function BrowserViewportMenu({ anchor, state, t, onPick, onOrient, onApply, onClose }) {
    const root = useRef(null)
    const widthInput = useRef(null)
    const heightInput = useRef(null)
    const focusInput = useRef(false)
    const fixed = state.preset !== 'auto'
    const labelId = React.useId()
    const [customOpen, setCustomOpen] = useState(state.preset === 'custom')
    const [draft, setDraft] = useState(() => ({ width: String(fixed ? state.width : 1280), height: String(fixed ? state.height : 800) }))
    const orientation = browserViewportOrientation(customOpen ? browserViewportCustom(draft.width, draft.height).state : state)
    const [errors, setErrors] = useState({})
    const [place, setPlace] = useState(() => browserViewportPlaceNow(anchor))
    const presetRefs = useRef([])
    const orientRefs = useRef([])
    const checkedId = customOpen ? 'custom' : browserViewportMenuItems(state).find(item => item.checked)?.id
    const [presetFocus, setPresetFocus] = useState(checkedId)
    const [orientFocus, setOrientFocus] = useState(undefined)

    // 摆放：窗口缩放、页面滚动时重摆。
    useEffect(() => {
      const measure = () => {
        const next = browserViewportPlaceNow(anchor)
        setPlace(previous => (previous !== undefined && next !== undefined && previous.left === next.left && previous.top === next.top && previous.maxHeight === next.maxHeight ? previous : next))
      }
      window.addEventListener('resize', measure)
      document.addEventListener('scroll', measure, true)
      return () => {
        window.removeEventListener('resize', measure)
        document.removeEventListener('scroll', measure, true)
      }
    }, [anchor])

    // 关：点外面（按钮自己除外，它自己会切换）、Esc、焦点移到面板外、窗口失去焦点（点进 iframe 或 webview 里的网页）。
    useEffect(() => {
      const inside = target => root.current?.contains?.(target) === true || anchor?.contains?.(target) === true
      const pressedAway = (event) => { if (!inside(event.target)) onClose(false) }
      const focusedAway = (event) => { if (!inside(event.target)) onClose(false) }
      const windowBlurred = () => { onClose(false) }
      const key = (event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          event.preventDefault?.()
          onClose(true)
        }
      }
      document.addEventListener('pointerdown', pressedAway, true)
      document.addEventListener('focusin', focusedAway, true)
      document.addEventListener('keydown', key, true)
      window.addEventListener('blur', windowBlurred)
      return () => {
        document.removeEventListener('pointerdown', pressedAway, true)
        document.removeEventListener('focusin', focusedAway, true)
        document.removeEventListener('keydown', key, true)
        window.removeEventListener('blur', windowBlurred)
      }
    }, [anchor, onClose])

    // 打开时把焦点放到选中的那一项。
    useEffect(() => {
      const items = browserViewportMenuItems(state)
      const at = items.findIndex(item => item.id === checkedId)
      presetRefs.current[at >= 0 ? at : 0]?.focus?.()
    }, [])
    // 点了「自定义…」才把焦点交给宽的输入框。
    useEffect(() => {
      if (customOpen && focusInput.current) widthInput.current?.focus?.()
      focusInput.current = false
    }, [customOpen])
    const orient = kind => {
      if (!customOpen) return onOrient(kind)
      if (orientation !== undefined && kind !== orientation) {
        setDraft({ width: draft.height, height: draft.width })
        setErrors({})
      }
    }

    const submit = () => {
      const failed = onApply(draft.width, draft.height)
      if (failed === undefined) return
      setErrors(failed)
      const first = failed.width === undefined ? heightInput : widthInput
      first.current?.focus?.()
    }
    const choose = (item) => {
      if (item.id === 'custom') {
        focusInput.current = !customOpen
        if (!customOpen && fixed) setDraft({ width: String(state.width), height: String(state.height) })
        setCustomOpen(true)
      } else {
        onPick(item.id)
      }
    }
    const presetKey = (event) => {
      const items = browserViewportMenuItems(state)
      if (items.length === 0 || !isPlainKey(event)) return
      const at = Math.max(0, items.findIndex(item => item.id === (presetFocus ?? checkedId)))
      let next
      if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (at + 1) % items.length
      else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (at - 1 + items.length) % items.length
      else if (event.key === 'Home') next = 0
      else if (event.key === 'End') next = items.length - 1
      else return
      event.preventDefault()
      const item = items[next]
      setPresetFocus(item.id)
      presetRefs.current[next]?.focus?.()
    }
    const row = (item, itemIndex) => {
      const checked = item.id === checkedId
      const label = t(`browserViewport.${item.id}`)
      const hint = item.id === 'auto' ? t('browserViewport.autoHint') : item.width === undefined ? undefined : t('browserViewport.size', { width: String(item.width), height: String(item.height) })
      return h('button', {
        key: item.id, type: 'button', role: 'radio', className: 'dwb-bv-item', 'data-dwb-bv-item': item.id, 'aria-checked': checked,
        tabIndex: item.id === (presetFocus ?? checkedId) ? 0 : -1,
        ref: node => { if (node) presetRefs.current[itemIndex] = node; else delete presetRefs.current[itemIndex] },
        onFocus: () => { setPresetFocus(item.id) },
        onKeyDown: presetKey,
        onClick: () => { setPresetFocus(item.id); choose(item) },
      },
      browserViewportRowIcon(item.id),
      h('span', null, label),
      hint === undefined ? null : h('span', { className: 'dwb-bv-size' }, hint),
      checked ? h(ui.IconCheckOutlineRegular, { size: 16, className: 'dwb-bv-check' }) : h('span', { className: 'dwb-bv-check', 'aria-hidden': true }))
    }
    const errorId = name => `${labelId}-${name}-error`
    const field = (name, input) => h('label', { key: name },
      h('span', { 'aria-hidden': true }, t(`browserViewport.${name}`)),
      h('input', {
        ref: input, type: 'text', inputMode: 'numeric', autoComplete: 'off', spellCheck: false, className: 'dwb-bv-input', value: draft[name],
        'aria-label': t(`browserViewport.${name}Name`), 'aria-invalid': errors[name] === undefined ? undefined : true,
        'aria-describedby': errors[name] === undefined ? undefined : errorId(name),
        onChange: (event) => {
          setDraft(previous => ({ ...previous, [name]: event.target.value }))
          setErrors(previous => { const { [name]: _removed, ...rest } = previous; return rest })
        },
        onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); submit() } },
      }))
    const range = { min: String(BROWSER_VIEWPORT_MIN), max: String(BROWSER_VIEWPORT_MAX) }
    return h('div', {
      ref: root, className: 'dwb-bv-menu', role: 'dialog', 'aria-label': t('browserViewport.button'),
      style: place === undefined ? undefined : { left: place.left, top: place.top, maxHeight: place.maxHeight },
    },
    h('div', { className: 'dwb-bv-list', role: 'radiogroup', 'aria-label': t('browserViewport.button') }, browserViewportMenuItems(state).map(row)),
    customOpen ? h('div', { className: 'dwb-bv-custom', role: 'group', 'aria-label': t('browserViewport.custom') },
      h('div', { className: 'dwb-bv-fields' }, field('width', widthInput), field('height', heightInput),
        h(ui.Button, { variant: 'outline', size: 'sm', className: 'dwb-bv-apply', onClick: submit }, t('browserViewport.apply'))),
      ['width', 'height'].filter(name => errors[name] !== undefined).map(name => h('div', { key: name, id: errorId(name), className: 'dwb-bv-error', role: 'alert' }, t(`browserViewport.error.${name}.${errors[name]}`, range)))) : null,
    h('div', { className: 'dwb-bv-sep', role: 'separator' }),
    h('div', { className: 'dwb-bv-label', id: labelId }, t('browserViewport.orientation')),
    h('div', { className: 'dwb-bv-seg', role: 'radiogroup', 'aria-labelledby': labelId, 'aria-disabled': orientation === undefined ? true : undefined,
      // 焦点离开方向组后丢掉记录，Tab 停靠点重新跟着当前方向。
      onBlur: (event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOrientFocus(undefined) } },
      ['portrait', 'landscape'].map((kind, kindIndex) => h('button', {
        key: kind, type: 'button', role: 'radio', 'aria-checked': orientation === kind, 'data-on': (orientation ?? 'portrait') === kind ? '' : undefined,
        disabled: orientation === undefined,
        tabIndex: kind === (orientFocus ?? orientation ?? 'portrait') ? 0 : -1,
        ref: node => { if (node) orientRefs.current[kindIndex] = node; else delete orientRefs.current[kindIndex] },
        onFocus: () => { setOrientFocus(kind) },
        onKeyDown: (event) => {
          if (orientation === undefined || !isPlainKey(event)) return
          let next
          if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = 'landscape'
          else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = 'portrait'
          else if (event.key === 'Home') next = 'portrait'
          else if (event.key === 'End') next = 'landscape'
          else return
          event.preventDefault()
          setOrientFocus(next)
          orientRefs.current[next === 'portrait' ? 0 : 1]?.focus?.()
          orient(next)
        },
        onClick: () => { orient(kind) },
      }, t(`browserViewport.${kind}`)))))
  }

  /**
   * 工具栏里的「视口尺寸」按钮和它的面板。固定尺寸时、面板开着时按钮是按下的样子。
   * @param {object} props card 是这张卡片的记录，controller 是控制器。
   * @returns {object} 按钮（和开着的面板）。
   */
  function BrowserViewportControl({ card, controller, t }) {
    const [open, setOpen] = useState(false)
    const anchor = useRef(null)
    const label = t('browserViewport.button')
    const close = useCallback((restoreFocus) => {
      setOpen(false)
      if (restoreFocus) anchor.current?.focus?.()
    }, [])
    const set = (state) => { controller.setState(card.key, state) }
    return h(Fragment, null,
      h('button', {
        ref: anchor, type: 'button', className: `${card.toolClass} dwb-bv-btn`.trim(), 'aria-label': label, title: label,
        'aria-haspopup': 'dialog', 'aria-expanded': open, 'data-active': open || card.state.preset !== 'auto' ? '' : undefined,
        onClick: () => { setOpen(value => !value) },
      }, h(BrowserViewportIcon, { kind: 'phone' })),
      open && typeof document !== 'undefined'
        ? ReactDOM.createPortal(h(BrowserViewportMenu, {
          anchor: anchor.current, state: card.state, t, onClose: close,
          onPick: (id) => { set(browserViewportPreset(id)); close(true) },
          onOrient: (orientation) => { set(browserViewportOrient(card.state, orientation)) },
          onApply: (widthText, heightText) => {
            const result = browserViewportCustom(widthText, heightText)
            if (!result.ok) return result.errors
            set(result.state)
            close(true)
            return undefined
          },
        }), document.body)
        : null)
  }

  /** 工具栏下面一行：「视口 375 × 812，缩放 54%」。 */
  function BrowserViewportStatus({ card, t }) {
    return h('div', { className: 'dwb-bv-status', role: 'status' },
      t('browserViewport.status', { width: String(card.state.width), height: String(card.state.height), percent: String(browserViewportPercent(card.scale)) }))
  }

  /** 一张卡片的界面：按钮渲进注入的宿主节点，固定尺寸时状态行渲进状态行的宿主节点。 */
  function BrowserViewportCard({ card, controller, t }) {
    return h(Fragment, null,
      ReactDOM.createPortal(h(BrowserViewportControl, { card, controller, t }), card.host),
      card.state.preset === 'auto' || card.scale === undefined ? null : ReactDOM.createPortal(h(BrowserViewportStatus, { card, t }), card.statusHost))
  }

  /** 壳层里渲染一次的宿主：跟着控制器的快照，给每张卡片渲染界面。 */
  function BrowserViewportHost({ controller, app }) {
    const snapshot = React.useSyncExternalStore(controller.subscribe, controller.getSnapshot)
    return h(Fragment, null, snapshot.cards.map(card => h(BrowserViewportCard, { key: card.id, card, controller, t: app.t })))
  }

  // ---------- 挂载 ----------

  /**
   * 挂这一行的界面：样式、整页的变化监听、壳层插槽里的宿主；返回撤销函数（关掉这一行时调用：
   * 每张卡片还原成官方的样子，注入的节点和监听全部收回）。
   * @param {{ ctx: object, t: (key: string, params?: object) => string }} app 入口上下文。
   * @returns {() => void} 撤销函数。
   */
  const BROWSER_VIEWPORT_MUTATION_SELECTOR = `${BROWSER_VIEWPORT_TOOLBAR},${BROWSER_VIEWPORT_OCCURRENCE},[class*="_viewport"]`

  /** 判断一批 DOM 变动是否可能涉及浏览器工具栏；聊天流式输出的文本和普通叶子节点直接跳过，避免反复全页 querySelectorAll。 */
  function browserViewportMutationRelevant(records) {
    if (!Array.isArray(records) || records.length === 0) return true
    const relevantNode = (node) => {
      if (node === null || node === undefined || node.nodeType !== 1) return false
      if (node.classList?.contains?.('dwb-bv-host') || node.classList?.contains?.('dwb-bv-status')) return false
      if (typeof node.matches !== 'function') return true
      if (node.matches(BROWSER_VIEWPORT_MUTATION_SELECTOR)) return true
      if (node.childElementCount === 0) return false
      return typeof node.querySelector !== 'function' || node.querySelector(BROWSER_VIEWPORT_MUTATION_SELECTOR) !== null
    }
    for (const record of records) {
      if (record === null || record === undefined) return true
      const target = record.target
      if (target?.nodeType === 1) {
        if (typeof target.closest !== 'function') return true
        if (target.closest(BROWSER_VIEWPORT_MUTATION_SELECTOR) !== null) return true
      }
      for (const node of record.addedNodes ?? []) if (relevantNode(node)) return true
      for (const node of record.removedNodes ?? []) if (relevantNode(node)) return true
    }
    return false
  }

  function applyBrowserViewport(app) {
    const { ctx } = app
    const removeStyle = mountModuleStyle('dsh-workbench-browser-viewport', BROWSER_VIEWPORT_CSS)
    const controller = createBrowserViewportController(browserViewportDom(document))
    // 官方重新渲染、网页端换标签都会增删节点：过滤无关节点并合帧扫一遍，补回丢掉的、给新出现的工具栏插上。
    let scheduled = false
    let frameId
    let disposed = false
    const scheduleScan = () => {
      if (scheduled || disposed) return
      scheduled = true
      const run = () => {
        scheduled = false
        frameId = undefined
        if (!disposed) controller.scan()
      }
      if (typeof requestAnimationFrame === 'function') frameId = requestAnimationFrame(run)
      else queueMicrotask(run)
    }
    const observer = new MutationObserver((records) => {
      if (browserViewportMutationRelevant(records)) scheduleScan()
    })
    observer.observe(document.body, { childList: true, subtree: true })
    controller.scan()
    const disposeHost = ctx.effect(
      () => ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'dsh-workbench-browser-viewport' }, () => h(BrowserViewportHost, { controller, app }))),
      '@miint-sunny/dsh-workbench/browser-viewport: host',
    )
    return () => {
      disposed = true
      if (frameId !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frameId)
      disposeHost?.()
      observer.disconnect()
      controller.dispose()
      removeStyle()
    }
  }

  defineFeature('browser-viewport', { inject: BROWSER_VIEWPORT_INJECT, zh: BROWSER_VIEWPORT_ZH, en: BROWSER_VIEWPORT_EN, mount: applyBrowserViewport })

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
