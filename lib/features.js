/**
 * 正在运行的功能行，由根行（index.js）回答给网页端。从根行所在的 Loader 分组里读：热更新可能只换了其中几行的模块，
 * 由各行登记在模块变量里会漏掉没换的行。
 * 本模块不 import 任何 @deepseek-ai 包，`node --test` 直接可跑。
 */

// Cordis 的 FiberState.ACTIVE 是编译期枚举，宿主也按这个值判断行是否运行。
const active = 2
const prefix = 'dsh-workbench-'

/**
 * 当前开着的功能行的快照。没有网页部分的行也在里面，网页端不认得的 id 不会挂任何东西。
 * @param {{ tree: { entries: () => Iterable<object> } }} group 根行所在的 Loader 分组。
 * @returns {{id: string}[]} 行列表，id 不带 dsh-workbench- 前缀。
 */
export function enabledFeatures(group) {
  const list = []
  for (const entry of group.tree.entries()) {
    if (entry.parent !== group || entry.fiber?.state !== active || !entry.options.id.startsWith(prefix)) continue
    list.push({ id: entry.options.id.slice(prefix.length) })
  }
  return list
}
