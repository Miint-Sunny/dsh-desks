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
