/**
 * dsh-workbench/find 行的宿主端：会话里查找。界面和查找逻辑都在客户端（src/client/find.js），宿主端只负责向功能登记处报到。
 */
import { registerFeature } from './features.js'

export const name = '@miint-sunny/dsh-workbench/find'

/**
 * 注册 find 行。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文。
 */
export function apply(ctx) {
  ctx.effect(() => registerFeature('find'), '@miint-sunny/dsh-workbench/find: feature registration')
}
