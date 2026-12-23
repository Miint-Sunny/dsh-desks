/**
 * 中途提问行的宿主端（lib/ask.js）：只登记功能行和 workbenchAsk 投影；参数解析、折叠和存档校验
 * 都在 ask-state.js（ask-state.test.mjs）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { apply, inject, name } from '../lib/ask.js'
import { askFold, askInit, parseAskState } from '../lib/ask-state.js'
import { FEATURE_META, enabledFeatures } from '../lib/features.js'

/** 假的 cordis 上下文：记下投影登记和 effect 的注销函数，disposeAll 对应这一行卸载。 */
function fakeContext() {
  const registrations = []
  const disposers = []
  return {
    registrations,
    sessionProjections: {
      register(definition) {
        registrations.push(definition)
        return () => {}
      },
    },
    effect(body) {
      const dispose = body()
      disposers.push(dispose)
      return () => { const at = disposers.indexOf(dispose); if (at >= 0) disposers.splice(at, 1) }
    },
    disposeAll() {
      for (const dispose of disposers.splice(0)) dispose()
    },
  }
}

test('插件页上的行名取自语言文件：FEATURE_META 和 locale/ask 的中文名一致，中英文都有名字', () => {
  const zh = JSON.parse(readFileSync(new URL('../locale/ask/zh.json', import.meta.url), 'utf8')).meta
  const en = JSON.parse(readFileSync(new URL('../locale/ask/en.json', import.meta.url), 'utf8')).meta
  assert.equal(FEATURE_META.ask.title, zh.title)
  assert.ok(en.title)
  assert.notEqual(en.title, zh.title)
})

test('ask 行：包名、依赖和功能报到；卸载后从功能登记里除名', () => {
  assert.equal(name, '@miint-sunny/dsh-workbench/ask')
  assert.deepEqual(inject, ['sessionProjections'])
  const ctx = fakeContext()
  apply(ctx)
  assert.deepEqual(enabledFeatures().map(feature => feature.id), ['ask'])
  ctx.disposeAll()
  assert.deepEqual(enabledFeatures(), [])
})

test('ask 行：workbenchAsk 投影用共用的折叠、初始状态和校验', () => {
  const ctx = fakeContext()
  apply(ctx)
  ctx.disposeAll()
  assert.equal(ctx.registrations.length, 1)
  const [projection] = ctx.registrations
  assert.equal(projection.key, 'workbenchAsk')
  assert.equal(projection.apply, askFold)
  assert.equal(projection.stateSchema.parse, parseAskState)
  assert.equal(projection.wire.viewSchema.parse, parseAskState)
  assert.equal(projection.stateVersion, 1)
  assert.deepEqual(projection.init(), askInit())
  // 视图原样交回状态，客户端读到的是同一个对象。
  const state = { entries: [] }
  assert.equal(projection.wire.view(state), state)
})
