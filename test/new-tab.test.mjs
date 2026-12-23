import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerFeature } from '../lib/features.js'

test('工作台不再登记新标签页替换功能', () => {
  assert.throws(() => registerFeature('new-tab'), /unknown/)
})

test('安装清单保留官方引导页的所有权', () => {
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.equal(patch.includes('@miint-sunny/dsh-workbench/new-tab'), false)
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(manifest.exports['./new-tab'], undefined)
})
