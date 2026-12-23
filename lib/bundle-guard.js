import { recordLegacyPlugins } from './legacy-plugins.js'
import { offerOfficialRows, withdrawOfficialRows } from './official-rows.js'
import { presetLocale } from './preset-locale.js'

const full = 'dsh-workbench'
const suffix = '-bundle'
/** 旧版工作台发布时的 npm 作用域；分组行 ID 里只有包名本身。 */
const scope = '@miint-sunny/'
const desks = new Set(['dsh-session-desk', 'dsh-review-desk', 'dsh-usage-desk', 'dsh-guard-desk'])
/** 工作台整包和按旧方式拆出的小包；它们和四个台不能同时启用。 */
const legacy = owner => owner === full || owner.startsWith(full + '-')

function rowIds(rows, ids = new Set()) {
  for (const row of rows) {
    if (typeof row.id === 'string') ids.add(row.id)
    if (row.group && Array.isArray(row.config)) rowIds(row.config, ids)
  }
  return ids
}

/**
 * 比较尚未挂载的同级分组；每个有冲突的包都暂缓挂载。冲突指：一方是整包；旧工作台包和台混装；或两个包有相同的行。
 * 旧工作台包和台混装时只列旧包、请用户卸载旧版；其余冲突列出双方。
 * 同一个包的分组出现多次时（合集和单装各插一遍）按一个包算。
 * @param {object[]} rows 守卫所在那一层的行。
 * @param {string} name 本包的分组名。
 * @param {'zh' | 'en'} [locale] 提示用的语言。
 * @returns {string | undefined} 提示；没有冲突时 undefined。
 */
export function workbenchBundleConflict(rows, name, locale = 'zh') {
  const bundles = new Map()
  for (const row of rows) {
    if (row.name !== 'cordis:group' && row.name !== '@deepseek-ai/cordis-plugin-group') continue
    if (!row.id?.endsWith(suffix) || !Array.isArray(row.config)) continue
    const owner = row.id.slice(0, -suffix.length)
    if ((legacy(owner) || desks.has(owner)) && row.inject?.includes(owner + '.bundle-allowed')) {
      bundles.set(owner, rowIds(row.config, bundles.get(owner)))
    }
  }
  // 兼容还没有分组的整包，供新版小包与已安装的旧整包混用时识别。
  if (!bundles.has(full) && rows.some(row => row.name === full)) {
    bundles.set(full, rowIds(rows.filter(row => row.name?.startsWith(full + '/'))))
  }
  const own = bundles.get(name)
  if (!own) return
  const others = [...bundles].filter(([other, ids]) => other !== name && (
    name === full || other === full || legacy(other) !== legacy(name) || [...own].some(id => ids.has(id))
  )).map(([other]) => other)
  if (!others.length) return
  const names = [name, ...others].sort()
  const old = names.filter(legacy)
  if (old.length && old.length < names.length) {
    const packages = old.map(owner => scope + owner)
    return locale === 'en'
      ? `An old version of Workbench was detected (${packages.join(', ')}). Uninstall the old version on the Plugins page, then restart DSH.`
      : `检测到旧版工作台（${packages.join('、')}）。请在「插件」页卸载旧版，然后重启 DSH。`
  }
  const [last, head] = [names.at(-1), names.slice(0, -1)]
  return locale === 'en'
    ? `${head.join(', ')} and ${last} cannot be enabled together. Disable or uninstall one of them on the Plugins page, then restart DSH.`
    : `${head.join('、')} 与 ${last} 无法同时启用。请在「插件」页停用或卸载其中一个，然后重启 DSH。`
}

/** 由原生 Loader 在启动及重组配置时调用，功能分组在获得许可前不会登记子行。 */
export function apply(ctx, options = {}) {
  const rowId = ctx.fiber?.entry?.options?.id
  const inferred = typeof rowId === 'string' && rowId.endsWith('-bundle-guard')
    ? rowId.slice(0, -'-bundle-guard'.length)
    : undefined
  const bundle = options.bundle ?? inferred
  const report = options.report === true
  if (typeof bundle !== 'string' || bundle.length === 0) {
    throw new Error('bundle-guard: could not determine the bundle id from its Loader row id')
  }
  if (report) {
    const { conflict } = ctx.get(bundle + '.bundle-state')
    if (conflict) throw new Error(conflict)
    return
  }
  let current
  let release = []
  async function check() {
    // 已并入工作台的旧插件：只记下，对应的行在自己的 apply 里决定加不加载（legacy-plugins.js）。
    const locale = presetLocale(ctx)
    recordLegacyPlugins(ctx.fiber.entry.parent.data, locale)
    // 工作台顶替的 DSH 自带行等本包的许可：没有行认领时由守卫提供（official-rows.js）。
    offerOfficialRows(ctx, bundle, ctx.fiber.entry.parent.data)
    const conflict = workbenchBundleConflict(ctx.fiber.entry.parent.data, bundle, locale)
    // 混装解除后等新进程统一加载，避免热恢复留下只挂载了一部分的工作台。
    if (release.length && (conflict === current || !conflict)) return
    await Promise.all(release.map(dispose => dispose()))
    current = conflict
    release = [ctx.provide(bundle + '.bundle-state', { conflict })]
    if (conflict) ctx.logger.warn('%s', conflict)
    else release.push(ctx.provide(bundle + '.bundle-allowed', true))
  }
  ctx.effect(() => () => withdrawOfficialRows(ctx), `${bundle}: official row grants`)
  // Loader 强制更新 group 行，即使守卫自己的 config 没变，同级配置也可能已重组。
  ctx.on('internal/update', check)
  return check()
}
