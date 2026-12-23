/**
 * 系统通知（dsh-workbench/notify）宿主与客户端共用的默认配置。
 * 无 Node 依赖，宿主直接 import，客户端由 scripts/build-client.mjs 拼进 lib/client.js。
 */

/** 通知哪几种事件的键（完成、等待审批、等待回答、计划待审）。 */
export const NOTIFY_EVENT_KEYS = ['completed', 'approval', 'question', 'planReview']

/** 默认不通知的预设 ID。 */
export const DEFAULT_EXCLUDED_PRESETS = ['whale', 'whale-dream']

/** 默认配置：四种事件都通知、排除配置列出的预设、前台不发、通知不写回复内容。 */
export function defaultNotifyConfig() {
  return {
    events: { completed: true, approval: true, question: true, planReview: true },
    excludedPresets: [...DEFAULT_EXCLUDED_PRESETS],
    notifyForeground: false,
    showFirstLine: false,
  }
}
