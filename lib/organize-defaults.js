/**
 * 会话整理（dsh-workbench/organize）宿主与客户端共用的标签常量与默认状态。
 * 无 Node 依赖，宿主直接 import，客户端由 scripts/build-client.mjs 拼进 lib/client.js。
 */

/** 标签 id，顺序也是「会话」页里的显示顺序（红、橙、黄、绿、蓝、紫）。 */
export const ORGANIZE_LABEL_IDS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple']

/** 标签的默认中文名。 */
export const ORGANIZE_DEFAULT_NAMES = {
  red: '红色', orange: '橙色', yellow: '黄色', green: '绿色', blue: '蓝色', purple: '紫色',
}

/** 默认状态：六个默认名字的标签，没有分配、没有未读。 */
export function defaultOrganizeState() {
  return {
    version: 1,
    labels: ORGANIZE_LABEL_IDS.map(id => ({ id, name: ORGANIZE_DEFAULT_NAMES[id] })),
    assignments: {},
    unread: [],
  }
}
