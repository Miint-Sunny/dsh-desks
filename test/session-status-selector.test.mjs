import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const WORKSPACE_ENTRY = 'dsh/node_modules/@deepseek-ai/dsh-client-ui-workspace/lib/client.js'
const PRIMITIVES_ENTRY = 'dsh/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/client.js'
const STATUS_ENTRY = 'dsh/node_modules/@deepseek-ai/dsh-client-ui-session-status/lib/client.js'
const SCHEDULE_ENTRY = 'dsh/node_modules/@deepseek-ai/dsh-client-ui-schedule/lib/client.js'

test('官方运行时模块仍匹配工作台行首状态选择器', t => {
  const asar = process.env.DSH_APP_ASAR
  if (typeof asar !== 'string' || asar === '') return t.skip('未设置 DSH_APP_ASAR')
  const status = readPackageEntry(asar, STATUS_ENTRY)
  if (status === undefined) assert.fail('这个版本不适用：缺少官方阅读状态服务')
  const workspace = readPackageEntry(asar, WORKSPACE_ENTRY)
  const primitives = readPackageEntry(asar, PRIMITIVES_ENTRY)
  const schedule = readPackageEntry(asar, SCHEDULE_ENTRY)
  assert.ok(workspace !== undefined, `官方模块路径不存在：${WORKSPACE_ENTRY}`)
  assert.ok(primitives !== undefined, `官方模块路径不存在：${PRIMITIVES_ENTRY}`)
  assert.ok(schedule !== undefined, `官方模块路径不存在：${SCHEDULE_ENTRY}`)

  const rowStart = workspace.indexOf('function SessionNodeItem')
  assertAt(rowStart, '官方会话行属性已变化，需更新 organize.js 的行首选择器')
  const rowEnd = workspace.indexOf('function SessionHoverContent', rowStart)
  const row = workspace.slice(rowStart, rowEnd < 0 ? rowStart + 40_000 : rowEnd)
  assertContract(row, 'sessionRow', '官方会话行类名已变化，需更新 organize.js 的行首选择器')
  assertContract(row, '"data-row-key":`session:${node.id}`', '官方会话行前缀已变化，需更新 organize.js 的 session: 行选择器')
  assertContract(row, 'sidebar.workspaces.session.row.action', '官方会话行状态标记插槽已变化，需更新 organize.js')
  assertContract(row, 'sidebar.session.row.leading', '官方行首插槽已变化，需更新 organize.js')
  assertContract(row, 'className:Rows_module_css_default.slot', '官方行首格类名已变化，需更新 organize.js 的 [class*=slot] 选择器')
  assertContract(row, 'sidebar.session.row.trailing', '官方行尾时间/图钉插槽已变化，需重新核对工作台行首选择器')
  const statusStart = workspace.indexOf('function sessionStatuses')
  const statusEnd = workspace.indexOf('function SessionStatusDots', statusStart)
  assertAt(statusStart, '官方会话行状态映射已变化，需更新行首状态选择器')
  const rowStatuses = workspace.slice(statusStart, statusEnd < 0 ? statusStart + 20_000 : statusEnd)
  for (const state of ['done', 'warning', 'error', 'ongoing']) assertContract(rowStatuses, `state:\`${state}\``, `官方会话行 ${state} 状态映射已变化，需更新行首颜色规则`)
  const dots = primitives.slice(primitives.indexOf('function StateDot'))
  assertContract(dots, 'data-state', '官方状态点属性已变化，需更新 organize.js 的行首状态映射')
  assertContract(dots, '"data-state":state', '官方状态点状态属性已变化，需更新行首状态选择器')
  assertContract(schedule, 'data-session-schedule-mark', '官方定时任务行首标记已变化，需更新工作台时钟优先级规则')
  const client = readFileSync(new URL('../src/client/organize.js', import.meta.url), 'utf8')
  assert.match(client, /\[data-row-key\^='session:'\]:has\(\.dwb-og-row-state\[data-dwb-og-kind=warning\]\)\s*>\s*\[class\*='slot'\]\s+\[data-state='done'\]/)
  assert.match(client, /\[data-row-key\^='session:'\]:has\(\.dwb-og-row-state\[data-dwb-og-kind=error\]\)\s*>\s*\[class\*='slot'\]\s+\[data-state='done'\]/)
  assert.match(client, /\[data-row-key\^='session:'\]:has\(\.dwb-og-row-state\[data-dwb-og-kind\]\)\s+\[data-session-schedule-mark\]\{display:none!important\}/)
  assert.match(client, /\[data-row-key\^='session:'\]:has\(\.dwb-og-row-state\[data-dwb-og-kind\]\)\s+\[data-session-schedule-mark\]\{display:none!important\}/)
  assert.match(client, /sidebar\.session\.row\.leading/)
  assert.match(client, /sidebar\.workspaces\.session\.row\.action/)
  assert.match(client, /\.dwb-og-row-dot-warning\{color:var\(--dsw-alias-state-warn-primary\)\}/)
  assert.match(client, /\.dwb-og-row-dot-error\{color:var\(--dsw-alias-state-error-primary\)\}/)
  assert.match(client, /\.dwb-og-dot-unread\{background:var\(--dsw-alias-state-success-primary\)\}/)
  assert.doesNotMatch(client, /data-state=['\"]done['\"].*state-business-primary!important/s)
})

function assertAt(value, message) {
  if (value < 0) throw new Error(message)
}

function assertContract(source, contract, message) {
  if (!source.includes(contract)) throw new Error(message)
}

function readPackageEntry(root, entry) {
  if (statSync(root).isDirectory()) {
    const file = join(root, entry)
    return existsSync(file) ? readFileSync(file, 'utf8') : undefined
  }
  const bytes = readFileSync(root)
  const headerSize = bytes.readUInt32LE(12)
  const header = JSON.parse(bytes.subarray(16, 16 + headerSize))
  let current = header
  for (const part of entry.split('/')) {
    current = current?.files?.[part]
    if (current === undefined) return undefined
  }
  if (current.files !== undefined) return undefined
  const dataStart = 16 + headerSize
  return bytes.subarray(dataStart + Number(current.offset), dataStart + Number(current.offset) + current.size).toString('utf8')
}
