/** cordis.patch.yml 插入的行 id 和 profile 里所有行共用一个命名空间；通用 id 会顶掉官方同 id 的行，所以每个 id 都要带包名前缀。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { FEATURE_META } from '../lib/features.js'

test('cordis.patch.yml 的行 id 都带 dsh-workbench 前缀', () => {
  const text = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  const ids = [...text.matchAll(/^    - id: (\S+)$/gm)].map(match => match[1])
  assert.deepEqual(ids, [
    'dsh-workbench-bundle-guard', 'dsh-workbench-bundle-status', 'dsh-workbench-bundle',
    'dsh-workbench', 'dsh-workbench-tasks', 'dsh-workbench-notify', 'dsh-workbench-review',
    'dsh-workbench-rerun', 'dsh-workbench-reply',
    'dsh-workbench-plan', 'dsh-workbench-pages', 'dsh-workbench-find', 'dsh-workbench-organize', 'dsh-workbench-checkpoints', 'dsh-workbench-usage',
    'dsh-workbench-quota',
    'dsh-workbench-keep-awake',
    'dsh-workbench-memory',
    'dsh-workbench-context',
    'dsh-workbench-compaction',
    'dsh-workbench-mcp',
    'dsh-workbench-approval-rules',
    'dsh-workbench-command-palette',
    'dsh-workbench-attention',
    'dsh-workbench-turn-nav',
    'dsh-workbench-browser-viewport',
    'dsh-workbench-git-commands',
    'dsh-workbench-workspace-trust',
    'dsh-workbench-presets',
    'dsh-workbench-tool-discovery',
    'dsh-workbench-workspace-folders',
    'dsh-workbench-session-cards',
    'dsh-workbench-workspace-guard',
    'dsh-workbench-model-settings',
    'dsh-workbench-opencode-session',
    'dsh-workbench-session-title',
    'dsh-workbench-busy',
    'dsh-workbench-session-keys',
    'dsh-workbench-model-switch',
    'dsh-workbench-ask',
  ])
  for (const id of ids) assert.match(id, /^dsh-workbench(-|$)/)
})

test('plugins.row.config 的键「包名#行 id」指向 cordis.patch.yml 里真有的行，每个配置页单装和装合集两个键都登记', () => {
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  const ids = new Set([...patch.matchAll(/^    - id: (\S+)$/gm)].map(match => match[1]))
  const collection = JSON.parse(readFileSync(new URL('../scripts/packs.json', import.meta.url), 'utf8')).collection.package
  const dir = new URL('../src/client/', import.meta.url)
  const keys = readdirSync(dir).filter(name => name.endsWith('.js'))
    .flatMap(name => [...readFileSync(new URL(name, dir), 'utf8').matchAll(/'([^'\n]*#dsh-workbench-[\w-]+)'/g)].map(match => match[1]))
  const rowsOf = name => keys.filter(key => key.split('#')[0] === name).map(key => key.split('#')[1]).sort()
  assert.ok(keys.length > 0)
  assert.deepEqual(rowsOf('@miint-sunny/dsh-workbench'), rowsOf(collection))
  assert.equal(rowsOf(collection).length * 2, keys.length)
  for (const key of keys) assert.ok(ids.has(key.split('#')[1]), `${key} 指向的行 id 不在 cordis.patch.yml 里`)
})

// Default activation and actual schema filtering are exercised in runtime-presets.test.mjs.
