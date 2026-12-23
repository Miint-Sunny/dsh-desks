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
export function sidebarStepId(ids, currentId, direction) {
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
export function sidebarNthId(ids, n) {
  if (!Array.isArray(ids)) return undefined
  return Number.isInteger(n) && n >= 1 && n <= ids.length ? ids[n - 1] : undefined
}
