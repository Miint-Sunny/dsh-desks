/**
 * 重新生成和编辑重发（dsh-workbench/rerun）宿主与客户端共用的默认配置。
 * 无 Node 依赖，宿主直接 import，客户端由 scripts/build-client.mjs 拼进 lib/client.js。
 */

/** 默认配置：分叉后不归档原会话（归档了也只在左栏恢复，先默认保守）。 */
export function defaultRerunConfig() {
  return { archiveOriginal: false }
}
