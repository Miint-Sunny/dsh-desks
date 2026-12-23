import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import test from 'node:test'
import { presetLocale } from '../lib/preset-locale.js'

const context = preference => ({ get: () => ({ *entries() { yield { options: { id: 'locale', config: { preference } } } } }) })

// 每个用例模拟一个新宿主，不读本机的语言设置。
function host(t, platform, output) {
  const original = process.platform
  const prior = { LC_ALL: process.env.LC_ALL, LANG: process.env.LANG }
  const read = t.mock.method(childProcess, 'execFileSync', () => {
    if (output instanceof Error) throw output
    return output
  })
  t.mock.method(Intl, 'DateTimeFormat', () => ({ resolvedOptions: () => ({ locale: 'en-US' }) }))
  syncBuiltinESMExports()
  Object.defineProperty(process, 'platform', { value: platform })
  delete process.env.LC_ALL
  process.env.LANG = 'C.UTF-8'
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
    Object.defineProperty(process, 'platform', { value: original })
    delete globalThis[Symbol.for('dsh-workbench.systemLanguages')]
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  return read.mock
}

test('行配置和手动选择优先，自动选择时不同模块副本共用一次系统读取', async t => {
  const read = host(t, 'darwin', '(\n    "zh-Hans-CN",\n    "en-US"\n)\n')
  assert.equal(presetLocale(context('en'), 'zh'), 'zh')
  assert.equal(presetLocale(context('zh'), 'en'), 'en')
  assert.equal(presetLocale(context('en')), 'en')
  assert.equal(presetLocale(context('zh-CN')), 'zh')
  assert.equal(read.callCount(), 0)

  assert.equal(presetLocale(context()), 'zh')
  assert.equal(presetLocale(context('en')), 'en')
  const other = await import('../lib/preset-locale.js?another-desk')
  assert.equal(other.presetLocale(context()), 'zh')
  assert.equal(read.callCount(), 1)
  const [command, args, options] = read.calls[0].arguments
  assert.equal(command, '/usr/bin/defaults')
  assert.deepEqual(args, ['read', '-g', 'AppleLanguages'])
  assert.ok(options.timeout > 0)
})

for (const [languages, expected] of [
  ['"en-GB", "zh-HK"', 'en'],
  ['"ko-KR", "ZH-Hant-TW", en', 'zh'],
  ['"ja-JP", "zh-CN"', 'en'],
  ['"ko-KR", "it-IT"', 'en'],
]) {
  test(`按系统偏好顺序选出界面支持的第一种语言 (${languages})`, t => {
    host(t, 'darwin', `(${languages})`)
    process.env.LC_ALL = expected === 'en' ? 'zh_CN.UTF-8' : 'en_US.UTF-8'
    assert.equal(presetLocale(context()), expected)
  })
}

test('Windows 读取当前用户的多字符串语言列表', t => {
  const read = host(t, 'win32', '\r\nHKEY_CURRENT_USER\\Control Panel\\International\\User Profile\r\n    Languages    REG_MULTI_SZ    ko-KR\\0zh-Hans-CN\\0en-US\r\n')
  assert.equal(presetLocale(context()), 'zh')
  assert.equal(presetLocale(context()), 'zh')
  assert.equal(read.callCount(), 1)
  const [command, args, options] = read.calls[0].arguments
  assert.match(command, /\\System32\\reg\.exe$/i)
  assert.deepEqual(args, ['query', 'HKCU\\Control Panel\\International\\User Profile', '/v', 'Languages'])
  assert.equal(options.windowsHide, true)
})

for (const [platform, output] of [['darwin', new Error('timeout')], ['win32', ''], ['win32', new Error('missing key')]]) {
  test(`${platform} 读取失败或为空时只尝试一次，跳过无语言含义的环境变量 (${output})`, t => {
    const read = host(t, platform, output)
    process.env.LANG = 'zh_TW.UTF-8'
    for (const value of ['C', 'C.UTF-8', 'POSIX']) {
      process.env.LC_ALL = value
      assert.equal(presetLocale(context()), 'zh')
    }
    assert.equal(read.callCount(), 1)
  })
}

test('其他系统沿用 LC_ALL、LANG 和 Intl 的顺序，均不可用时才用英文', t => {
  const read = host(t, 'linux')
  process.env.LC_ALL = 'zh_CN.UTF-8'
  process.env.LANG = 'en_US.UTF-8'
  assert.equal(presetLocale(context()), 'zh')
  delete process.env.LC_ALL
  assert.equal(presetLocale(context()), 'en')
  process.env.LANG = 'zh_TW.UTF-8'
  assert.equal(presetLocale(context()), 'zh')
  process.env.LANG = 'C.UTF-8'
  Intl.DateTimeFormat.mock.mockImplementation(() => ({ resolvedOptions: () => ({ locale: 'zh-Hant' }) }))
  assert.equal(presetLocale(context()), 'zh')
  delete process.env.LANG
  Intl.DateTimeFormat.mock.mockImplementation(() => { throw new Error('unavailable') })
  assert.equal(presetLocale(context()), 'en')
  assert.equal(read.callCount(), 0)
})
