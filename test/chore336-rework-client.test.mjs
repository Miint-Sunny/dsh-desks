/**
 * 分段控件阴影防裁切回归：轨道不能有 overflow 裁掉选中滑块的阴影，首尾按钮自行跟随轨道圆角。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { BROWSER_VIEWPORT_CSS } from '../src/client/browser-viewport.js'

const source = file => readFileSync(new URL(file, import.meta.url), 'utf8')

/** 解析 css 中指定选择器的声明键值表（忽略空格与格式排版差异）。 */
function declMap(css, selector) {
  // CSS 把引号外的块注释当作分隔，注释内的分号和右花括号也不结束声明。
  css = css.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\//g, token => token.startsWith('/*') ? ' ' : token)
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
  const match = new RegExp(`(?:^|[}\\s])${escaped}\\s*\\{([^}]*)\\}`).exec(css)
  if (!match) return null
  const map = new Map()
  for (const part of match[1].split(';')) {
    const colon = part.indexOf(':')
    if (colon < 0) continue
    map.set(part.slice(0, colon).trim().toLowerCase(), part.slice(colon + 1).trim())
  }
  return map
}

test('整理页分段控件：轨道不再裁掉选中滑块的阴影，轨道的圆角和底色不变', () => {
  const css = source('../src/client/organize.js')
  const track = declMap(css, '.dwb-og-seg')
  assert.ok(track !== null, '.dwb-og-seg 这条规则还在')
  for (const property of ['overflow', 'overflow-x', 'overflow-y']) {
    assert.equal(track.has(property), false, `轨道的 ${property} 会裁掉选中滑块的阴影`)
  }
  assert.equal(track.get('border-radius'), 'var(--dsw-radius-sm)')
  assert.equal(track.get('background'), 'var(--dsw-alias-interactive-bg-hover)')
  const on = declMap(css, '.dwb-og-seg button.on')
  assert.ok(on !== null, '.dwb-og-seg button.on 这条规则还在')
  assert.equal(on.get('box-shadow'), 'var(--dsw-elevation-soft)')
  assert.equal(on.get('background'), 'var(--dsw-alias-bg-layer-1)')
  const first = declMap(css, '.dwb-og-seg button:first-child')
  const last = declMap(css, '.dwb-og-seg button:last-child')
  assert.equal(first?.get('border-top-left-radius'), 'var(--dsw-radius-sm)')
  assert.equal(first?.get('border-bottom-left-radius'), 'var(--dsw-radius-sm)')
  assert.equal(last?.get('border-top-right-radius'), 'var(--dsw-radius-sm)')
  assert.equal(last?.get('border-bottom-right-radius'), 'var(--dsw-radius-sm)')
})

test('视口菜单分段控件：轨道不再裁掉选中滑块的阴影，轨道的圆角和底色不变', () => {
  const css = BROWSER_VIEWPORT_CSS
  const track = declMap(css, '.dwb-bv-seg')
  assert.ok(track !== null, '.dwb-bv-seg 这条规则还在')
  for (const property of ['overflow', 'overflow-x', 'overflow-y']) {
    assert.equal(track.has(property), false, `轨道的 ${property} 会裁掉选中滑块的阴影`)
  }
  assert.equal(track.get('border-radius'), 'var(--dsw-radius-md)')
  assert.equal(track.get('background'), 'var(--dsw-alias-interactive-bg-hover)')
  const on = declMap(css, '.dwb-bv-seg button[data-on]')
  assert.ok(on !== null, '.dwb-bv-seg button[data-on] 这条规则还在')
  assert.equal(on.get('box-shadow'), 'var(--dsw-elevation-soft)')
  assert.equal(on.get('background'), 'var(--dsw-alias-bg-layer-1)')
  const first = declMap(css, '.dwb-bv-seg button:first-child')
  const last = declMap(css, '.dwb-bv-seg button:last-child')
  assert.equal(first?.get('border-top-left-radius'), 'var(--dsw-radius-md)')
  assert.equal(first?.get('border-bottom-left-radius'), 'var(--dsw-radius-md)')
  assert.equal(last?.get('border-top-right-radius'), 'var(--dsw-radius-md)')
  assert.equal(last?.get('border-bottom-right-radius'), 'var(--dsw-radius-md)')
})

for (const [selector, property, value] of [['.dwb-og-seg', 'overflow-x', 'hidden'], ['.dwb-bv-seg', 'overflow-y', 'clip']]) {
  test('审-24 再补 注释不能遮住单轴裁切 ' + selector, () => {
    const css = selector + '{color:inherit; /* narrow */\n /* menu */ ' + property + '/* axis */:' + value + ';}'
    assert.equal(declMap(css, selector).get(property), value)
    const clean = selector + '{/* ' + property + ':' + value + '; */color:inherit;}'
    assert.equal(declMap(clean, selector).has(property), false)
  })
}
