/** 轮次记录和 Git 预览共用的目录核对。对尚不存在的父目录，记录最近的现有祖先。 */
import { lstat, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isInside } from '../checkpoints-git.js'

const identity = info => [info.dev, info.ino, info.birthtimeNs].join(':')
const inspect = path => lstat(path, { bigint: true }).catch(error => {
  if (error.code !== 'ENOENT') throw error
})

export async function reviewDirectories(cwd, path, ancestor) {
  const root = await realpath(cwd)
  const base = await inspect(root)
  if (!base?.isDirectory()) return null
  const state = { cwd, root, rootId: identity(base) }
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    const info = dir === root ? base : await inspect(dir)
    if (info) {
      if (!info.isDirectory()) return null
      if (!state.parent && (!ancestor || dir === ancestor)) {
        if (dir !== root && await realpath(dir) !== dir) return null
        state.parent = dir
        state.parentId = identity(info)
      }
      // 原目录也可能在预览后成为独立仓库，或改用另一个工作树。
      if (!state.repository) {
        const marker = await inspect(join(dir, '.git'))
        if (marker) state.repository = { dir, id: identity(marker) }
      }
    }
    if (dir === root || dirname(dir) === dir || (state.parent && !isInside(root, dir))) break
  }
  return state.parent ? state : null
}

// 核对记录时最近的现有目录。其下重建的各级仍须逐层检查类型和仓库边界。
export async function sameDirectories(expected, path) {
  if (!expected) return false
  const current = await reviewDirectories(expected.cwd, path, expected.parent).catch(() => null)
  return current !== null && current.root === expected.root && current.rootId === expected.rootId
    && current.parent === expected.parent && current.parentId === expected.parentId
    && current.repository?.dir === expected.repository?.dir
    && current.repository?.id === expected.repository?.id
}
