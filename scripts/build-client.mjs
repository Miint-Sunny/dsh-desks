/** 把 src/client/ 下的模块拼成 lib/client.js。DSH 的模块加载器把客户端入口当普通脚本拼进页面，不能有 import/export，所以这里去掉它们，全部放进同一个 factory 里。 */
import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Script } from 'node:vm'
import { randomUUID } from 'node:crypto'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const ORDER = [
  'src/client/features.js',
  'lib/reply-text.js',
  'lib/review/copy.js',
  'src/client/style.js',
  'src/client/copy.js',
  'src/client/todo-list.js',
  'src/client/next-step.js',
  'src/client/choice-model.js',
  'src/client/choice.js',
  'src/client/wrapup.js',
  'lib/session-cards-state.js',
  'src/client/session-cards.js',
  'src/client/session-links-model.js',
  'src/client/session-links.js',
  'src/client/session-ask.js',
  'lib/ask-state.js',
  'src/client/ask-model.js',
  'src/client/ask.js',
  'lib/notify-defaults.js',
  'src/client/notify.js',
  'src/client/review.js',
  'lib/rerun-defaults.js',
  'src/client/rerun.js',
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
  'lib/model-settings/capabilities-prices.js',
  'lib/usage-holidays.js',
  'lib/usage-api-cost.js',
  'lib/usage-money.js',
  'src/client/usage-model.js',
  'src/client/usage-charts.js',
  'src/client/usage-copy.js',
  'src/client/usage-style.js',
  'src/client/usage-chart-view.js',
  'src/client/usage.js',
  'src/client/memory.js',
  'src/client/controls.js',
  'src/client/context-copy.js',
  'src/client/context-model.js',
  'src/client/context.js',
  'src/client/review-panel-copy.js',
  'src/client/review-panel-model.js',
  'src/client/review-panel.js',
  'src/client/mcp-copy.js',
  'src/client/mcp.js',
  'src/client/approval-card-copy.js',
  'src/client/approval-card-model.js',
  'src/client/approval-card.js',
  'src/client/approval-rules-copy.js',
  'src/client/approval-rules.js',
  'src/client/command-palette-model.js',
  'src/client/command-palette.js',
  'src/client/attention-model.js',
  'src/client/attention.js',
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
  'lib/model-settings/key-ref.js',
  'lib/model-settings/companion.js',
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
  'src/client/main.js',
]

const body = ORDER.map((file) => {
  const source = readFileSync(join(root, file), 'utf8')
    .split('\n')
    .filter(line => !/^import\s.+\sfrom\s.+$/.test(line))
    .map(line => line.replace(/^export\s+(?=(async\s+)?function\b|const\b|let\b|class\b)/, ''))
    .join('\n')
  return `  // ---- ${file} ----\n${source.replace(/^/gm, '  ').replace(/^ +$/gm, '')}`
}).join('\n')

const output = `/** dsh-workbench 的浏览器端：由 scripts/build-client.mjs 从 src/client 生成，不要手改。 */
window.__ModuleLoader__.load({
  id: '@miint-sunny/dsh-workbench',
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
const target = join(root, 'lib/client.js')
new Script(output, { filename: target })
const temp = `${target}.${randomUUID()}.tmp`
try {
  writeFileSync(temp, output, { flag: 'wx' })
  renameSync(temp, target)
} finally { rmSync(temp, { force: true }) }
// npm pack --json keeps stdout machine-readable when this runs as prepack.
console.error(`lib/client.js：${output.split('\n').length} 行`)
