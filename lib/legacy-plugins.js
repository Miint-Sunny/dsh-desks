/**
 * 已并入工作台的独立插件（feat#217）：模型设置（@miint-sunny/dsh-model-settings）和会话标题
 * （@miint-sunny/dsh-session-title-headtail），连同更早的无作用域名字。旧插件没卸、工作台又有了对应的行时，
 * 两边都挂上会撞：设置里会有两个 Models 页、侧栏会有重复的标题菜单项和 `/retitle` 命令。
 *
 * 守卫（bundle-guard.js）每次检查时记下同级里没停用的旧插件行；对应的行 apply 第一步问这里，旧插件还在就抛错：
 * 插件页这一行按界面语言写明原因，旧插件照常工作，其余的行不受影响。同一个包的守卫和各行共用这个模块实例
 * （features.js 的登记处也靠这一点），整包和每个小包各管各的。卸掉旧插件以后要重启才加载，和混装冲突解除时一样，不做热恢复。
 * 本模块不 import 任何 @deepseek-ai 包，`node --test` 直接可跑。
 */

import { readFileSync } from 'node:fs'

/** 每一行对应的旧插件包名：先是带作用域的，再是更早的无作用域名字。 */
export const LEGACY_PACKAGES = Object.freeze({
  'model-settings': Object.freeze(['@miint-sunny/dsh-model-settings', 'dsh-model-settings']),
  'opencode-session': Object.freeze(['@miint-sunny/dsh-model-settings', 'dsh-model-settings']),
  'session-title': Object.freeze(['@miint-sunny/dsh-session-title-headtail', 'dsh-session-title-headtail']),
})

function loadLegacyTitle(row, lang) {
  try {
    const { meta } = JSON.parse(readFileSync(new URL(`../locale/${row}/${lang}.json`, import.meta.url), 'utf8'))
    if (typeof meta?.title === 'string' && meta.title !== '') return meta.title
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  return row
}

/** 这三行在插件页上的名字，按语言直接取自 locale/<行>/<语言>.json 的 meta.title，缺失时回退行 ID。 */
export const LEGACY_TITLES = Object.freeze(Object.fromEntries(['zh', 'en'].map(lang =>
  [lang, Object.freeze(Object.fromEntries(Object.keys(LEGACY_PACKAGES).map(row => [row, loadLegacyTitle(row, lang)])))])))

const LEGACY_MESSAGES = Object.freeze({
  zh: (title, packages) => `「${title}」与旧插件 ${packages.join('、')} 重复。请在「插件」页卸载旧插件，然后重启 DSH。`,
  en: (title, packages) => `“${title}” duplicates the old plugin ${packages.join(', ')}. Uninstall the old plugin on the Plugins page, then restart DSH.`,
})

const ALL = new Set(Object.values(LEGACY_PACKAGES).flat())

/** 守卫最近一次检查时看到的、没停用的旧插件包名。 */
let present = new Set()
/** 守卫最近一次检查时的界面语言，提示按它写。 */
let language = 'zh'

/** 一行（含子组里的行）属于哪个旧插件包；不是旧插件的行时 undefined。 */
function legacyPackageOf(row) {
  if (typeof row.name !== 'string') return undefined
  return [...ALL].find(name => row.name === name || row.name.startsWith(name + '/'))
}

/**
 * 守卫调用：从同级的行里（含子组）找出没停用的旧插件行，按包名记下，并记下界面语言，替换上一次的记录。
 * @param {readonly {name?: unknown, disabled?: unknown, group?: unknown, config?: unknown}[]} rows 守卫所在那一层的行（ctx.fiber.entry.parent.data）。
 * @param {'zh' | 'en'} locale 界面语言（preset-locale.js 的 presetLocale）。
 * @returns {string[]} 找到的旧包名，排好序。
 */
export function recordLegacyPlugins(rows, locale) {
  const found = new Set()
  const visit = (list) => {
    for (const row of list) {
      if (row === null || typeof row !== 'object') continue
      if (row.disabled === true) continue
      const name = legacyPackageOf(row)
      if (name !== undefined) found.add(name)
      if (row.group && Array.isArray(row.config)) visit(row.config)
    }
  }
  visit(rows)
  present = found
  language = locale
  return [...found].sort()
}

/**
 * 并入的行 apply 的第一步：对应的旧插件还装着就抛错，这一行不加载。
 * @param {'model-settings' | 'opencode-session' | 'session-title'} feature 行（不带 dsh-workbench- 前缀）。
 * @throws {Error} 旧插件没停用时，写明这一行、旧包名和怎么办。
 */
export function assertNoLegacyPlugin(feature) {
  const packages = LEGACY_PACKAGES[feature]
  if (packages === undefined) throw new Error(`unknown merged dsh-workbench row: ${feature}`)
  const installed = packages.filter(name => present.has(name))
  if (installed.length === 0) return
  throw new Error(LEGACY_MESSAGES[language](LEGACY_TITLES[language][feature], installed))
}
