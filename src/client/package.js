/** 网页端用到的包名。整包用这里的值；四个台打包时，scripts/build-packs.mjs 把 PACKAGE_NAME 换成各自的包名。 */

/** 本包的包名：词典的命名空间，也是 DSH 登记插槽时记下的模块名。 */
export const PACKAGE_NAME = '@miint-sunny/dsh-workbench'

/** 包名的最后一段，用在接口路径和 style 标记里。 */
export const PACKAGE_ID = PACKAGE_NAME.split('/').at(-1)

/** 可能装着某一行的包：本包和合集。装合集时四个台是它的依赖，插件页只列合集。 */
export const ROW_PACKAGES = [PACKAGE_NAME, 'dsh-desks']

/**
 * 登记一行在插件页上的配置页。插件页按装上的包名加行 id 找，所以每个可能装着它的包名各登记一次。
 * @param {object} ctx 客户端上下文。
 * @param {string} row 行 id，不带 dsh-workbench- 前缀。
 * @param {Function} component 配置页组件。
 * @returns {(() => void)[]} 每次登记的撤销函数。
 */
export function registerRowConfig(ctx, row, component) {
  return ROW_PACKAGES.map(name => ctx.slots.inject('plugins.row.config', () => ctx.slots.register(
    { name: 'plugins.row.config', key: `${name}#dsh-workbench-${row}`, locale: PACKAGE_NAME }, component)))
}
