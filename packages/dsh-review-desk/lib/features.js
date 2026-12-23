/**
 * dsh-workbench 各功能行在 apply 里登记，卸载时注销。经 Loader 分组挂载时，
 * 根行按同组实际运行的行回答网页端。热更新可能只换了根行，旧行仍在原模块实例里登记。
 *
 * 行的中文标题和说明直接从 locale/<行>/zh.json 的 meta 加载，不再手工复抄一份；
 * 单装包只含本包行的语言文件，加载时跳过缺失文件即可。
 * 本模块不 import 任何 @deepseek-ai 包，`node --test` 直接可跑。
 */
import { readFileSync } from 'node:fs'

const FEATURE_IDS = [
  'workspace-trust', 'approval-rules', 'mcp',
  'compaction', 'context', 'attention', 'command-palette', 'memory',
  'busy', 'keep-awake', 'usage', 'tasks', 'notify', 'review', 'rerun',
  'reply', 'plan', 'pages', 'turn-nav', 'find',
  'organize', 'checkpoints', 'quota', 'workspace-folders',
  'browser-viewport', 'session-cards', 'workspace-guard', 'session-title',
  'model-settings', 'session-keys', 'model-switch', 'ask',
]

/** 各功能行的标题和说明，以 locale/<行>/zh.json 的 meta 为唯一来源。 */
export const FEATURE_META = Object.freeze(Object.fromEntries(FEATURE_IDS.flatMap((id) => {
  try {
    const { meta } = JSON.parse(readFileSync(new URL(`../locale/${id}/zh.json`, import.meta.url), 'utf8'))
    if (typeof meta?.title === 'string' && typeof meta?.description === 'string') {
      return [[id, Object.freeze({ title: meta.title, description: meta.description })]]
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  return []
})))

/** 本模块实例中登记的行：id → 条目。 */
const features = new Map()

/**
 * 登记一个功能行。
 * @param {string} id 行 id（FEATURE_META 的键，如 'tasks'、'notify'）。
 * @returns {() => void} 注销函数，行卸载时调用。
 * @throws {Error} id 不在 FEATURE_META 里时。
 */
export function registerFeature(id) {
  const meta = FEATURE_META[id]
  if (meta === undefined) throw new Error(`unknown dsh-workbench feature: ${id}`)
  features.set(id, { id, title: meta.title, description: meta.description })
  return () => { features.delete(id) }
}

// Cordis 的 FiberState.ACTIVE 是编译期枚举，宿主也按这个值判断行是否运行。
const active = 2
const prefix = 'dsh-workbench-'

/**
 * 当前开着的行的快照。没有 Loader 分组时只看本模块的登记。
 * @param {object} [group] 根行所在的 Loader 分组。
 * @returns {{id: string, title: string, description: string}[]} 行列表。
 */
export function enabledFeatures(group) {
  if (!group?.tree) return [...features.values()].map(feature => ({ ...feature }))
  const list = []
  for (const entry of group.tree.entries()) {
    if (entry.parent !== group || entry.fiber?.state !== active || !entry.options.id.startsWith(prefix)) continue
    const id = entry.options.id.slice(prefix.length)
    const meta = FEATURE_META[id]
    if (meta) list.push({ id, title: meta.title, description: meta.description })
  }
  return list
}
