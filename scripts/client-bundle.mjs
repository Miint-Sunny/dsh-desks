/** 网页端打包：整包（build-client.mjs）和四个台（build-packs.mjs）共用的模块顺序和拼法。 */
import { Script } from 'node:vm'

/**
 * 拼进网页的全部模块：先是共用的，再按功能分段，段的先后就是各功能挂载的先后。一段里先被用到的在前，
 * 最后一个模块用 defineFeature 登记这个功能。新加的模块写在这里，再写进 packs.json 里它所属的台。
 */
export const CLIENT_ORDER = [
  'src/client/package.js',
  'src/client/features.js',
  'src/client/style.js',
  'src/client/copy.js',
  'src/client/controls.js',

  'lib/approval-call.js',
  'src/client/approval-card-copy.js',
  'src/client/approval-card-model.js',
  'src/client/approval-card.js',
  'src/client/approval-rules-copy.js',
  'src/client/approval-rules.js',

  'src/client/mcp-copy.js',
  'src/client/mcp.js',

  'src/client/context-copy.js',
  'src/client/context-model.js',
  'src/client/context.js',

  'src/client/attention-model.js',
  'src/client/attention.js',

  'src/client/command-palette-model.js',
  'src/client/command-palette.js',

  'src/client/memory.js',

  'src/client/todo-list.js',
  'src/client/next-step.js',
  'src/client/choice-model.js',
  'src/client/choice.js',
  'src/client/wrapup.js',

  'lib/notify-defaults.js',
  'src/client/notify.js',

  'lib/review/copy.js',
  'src/client/review.js',
  'src/client/review-panel-copy.js',
  'src/client/review-panel-model.js',
  'src/client/review-panel.js',

  'lib/rerun-defaults.js',
  'src/client/rerun.js',

  'lib/reply-text.js',
  'src/client/reply.js',

  'src/client/plan.js',

  'lib/pages-error.js',
  'lib/pages-csp.js',
  'lib/pages-scripts.js',
  'src/client/pages.js',

  'src/client/find.js',

  'lib/organize-defaults.js',
  'src/client/organize-unread.js',
  'src/client/organize.js',

  'src/client/checkpoints.js',

  'lib/model-key.js',
  'lib/model-settings/capabilities-generated.js',
  'lib/model-settings/capabilities.js',
  'lib/usage-money.js',
  'lib/usage-stats.js',
  'src/client/usage-model.js',
  'src/client/usage-charts.js',
  'src/client/usage-copy.js',
  'src/client/usage-style.js',
  'src/client/usage-chart-view.js',
  'src/client/usage.js',

  'src/client/turn-nav-model.js',
  'src/client/turn-nav.js',

  'src/client/browser-viewport-model.js',
  'src/client/browser-viewport.js',

  'lib/workspace-trust-route.js',
  'src/client/workspace-trust-model.js',
  'src/client/workspace-trust-copy.js',
  'src/client/workspace-trust.js',

  'src/client/workspace-move-copy.js',
  'src/client/workspace-move.js',
  'src/client/workspace-folders-copy.js',
  'src/client/workspace-folders.js',

  'lib/session-cards-state.js',
  'src/client/session-links-model.js',
  'src/client/session-links.js',
  'src/client/session-ask.js',
  'src/client/session-cards.js',

  'lib/model-settings/key-ref.js',
  'lib/model-settings/companion.js',
  'lib/model-settings/missing-models.js',
  'lib/base-url.js',
  'lib/minimax-m-plan.js',
  'src/client/model-settings/keys.js',
  'src/client/model-settings/protocol.js',
  'src/client/model-settings/models.js',
  'src/client/model-settings/model-overrides.js',
  'src/client/model-settings/retry.js',
  'src/client/model-settings/discovery.js',
  'lib/provider-catalog.js',
  'src/client/model-settings/status.js',
  'src/client/model-settings/copy.js',
  'src/client/model-settings/style.js',
  'src/client/model-settings/store.js',
  'src/client/model-settings/account.js',
  'src/client/model-settings/nav.js',
  'src/client/model-settings/parts.js',
  'src/client/model-settings/capabilities-update.js',
  'src/client/model-settings/api-key-input.js',
  'src/client/model-settings/retry-policy.js',
  'src/client/model-settings/auxiliary.js',
  'src/client/model-settings/list.js',
  'src/client/model-settings/add.js',
  'src/client/model-settings/models-editor.js',
  'src/client/model-settings/detail.js',
  'src/client/model-settings/section.js',

  'src/client/session-title.js',

  'src/client/session-keys-model.js',
  'src/client/session-keys.js',

  'src/client/model-switch-model.js',
  'src/client/model-switch.js',

  'lib/ask-state.js',
  'src/client/ask-model.js',
  'src/client/ask.js',

  'src/client/main.js',
]

/**
 * 把模块拼成 DSH 的模块加载器能装载的脚本。加载器把客户端入口当普通脚本拼进页面，不能有 import/export，
 * 所以去掉它们，全部放进同一个 factory：模块之间共用一个作用域，顶层名字不能重复。
 * @param {{ id: string, note: string, parts: [string, string][] }} bundle 包名、文件头的说明、按顺序排好的模块（路径和源码）。
 * @returns {string} 脚本内容；有语法错误时抛错。
 */
export function bundleClient({ id, note, parts }) {
  const body = parts.map(([path, source]) => `  // ---- ${path} ----\n${source.split('\n')
    .filter(line => !/^import\s.+\sfrom\s.+$/.test(line))
    .map(line => line.replace(/^export\s+(?=(async\s+)?function\b|const\b|let\b|class\b)/, ''))
    .map(line => line ? '  ' + line : '').join('\n')}`).join('\n')
  const output = `/** ${note} */
window.__ModuleLoader__.load({
  id: '${id}',
  factory: require => {
  'use strict'
  const React = require('react')
  const ReactDOM = require('react-dom')
  const ui = require('@deepseek-ai/dsh-client-ui-primitives')
  const { createElement: h, Fragment, useState, useEffect, useMemo, useRef, useCallback, useSyncExternalStore } = React
${body}
  return { inject: INJECT, apply: applyClient }
  },
})
`
  new Script(output, { filename: id + '/lib/client.js' })
  return output
}
