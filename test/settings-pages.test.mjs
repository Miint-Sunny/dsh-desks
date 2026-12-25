/**
 * 设置页的顺序和图标：工作台自己四页的排序值和图标。
 * 在替身 React 里跑构建好的 lib/client.js，装上各行，读它们向 settings.section 和 settings.section.icon 注册了什么。
 *
 * 排序值为什么是这几个数：
 * 官方 通用设置 0、模型 10、内置插件 15、Agent 预设 20；第三方 养鱼 6、订阅 90、侧边卡片 100，都不动。
 * 工作台四页夹在 20 和 90 之间，按「模型和智能体 → 工具 → 权限」排：压缩 25、MCP 30、放行规则 40、工作区信任 41。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadClient } from './react-harness.mjs'

const CLIENT = new URL('../lib/client.js', import.meta.url)

/** 官方和第三方设置页的排序值（只用来核对工作台四页夹在哪里，不是工作台注册的）。 */
const OFFICIAL_LAST = 20 // Agent 预设
const THIRD_PARTY_SUBSCRIPTIONS = 90

/** 装上一行（假的 ctx），记下它向设置页相关槽位注册的东西；dispose 撤下这一行。 */
function install(applyName) {
  const client = loadClient(CLIENT)
  const registered = []
  const ctx = {
    // 宿主只在依赖齐全时调用挂载函数。这里没有 configForms，默认模式的提示不挂载。
    inject(names, mount) {
      if (names.every(name => Object.hasOwn(ctx, name))) mount(ctx)
      return { dispose() {} }
    },
    slots: {
      // 生成器写法的工厂（右键菜单图标）在这里不展开：只关心设置页的两个槽位。
      inject: (_slot, make) => { const result = make(); return typeof result === 'function' ? result : () => {} },
      register: (info, render) => {
        const entry = { info, render, disposed: false }
        registered.push(entry)
        return () => { entry.disposed = true }
      },
    },
    sidebarRightTabs: { register: () => () => {} },
  }
  const app = { ctx, t: key => key, clock: key => key }
  const dispose = client.get(applyName)(app)
  return { client, registered, dispose }
}

const PAGES = [
  { apply: 'applyCompactionSettings', id: 'dsh-workbench-compaction', order: 25 },
  { apply: 'applyMcp', id: 'dsh-workbench-mcp', order: 30 },
  { apply: 'applyApprovalRules', id: 'dsh-workbench-approval-rules', order: 40 },
  { apply: 'applyWorkspaceTrust', id: 'dsh-workbench-workspace-trust', order: 41 },
]

test('工作台四页的排序值：压缩 25、MCP 30、放行规则 40、工作区信任 41', () => {
  const orders = {}
  for (const page of PAGES) {
    const { registered, dispose } = install(page.apply)
    const sections = registered.filter(entry => entry.info.name === 'settings.section')
    assert.equal(sections.length, 1, `${page.id} 应该只注册一个设置页`)
    assert.equal(sections[0].info.id, page.id)
    orders[page.id] = sections[0].info.order
    dispose()
  }
  assert.deepEqual(orders, Object.fromEntries(PAGES.map(page => [page.id, page.order])))
})

test('四页排在官方最后一项（Agent 预设 20）之后、第三方订阅（90）之前，顺序是模型和智能体、工具、权限', () => {
  const orders = PAGES.map(page => {
    const { registered, dispose } = install(page.apply)
    const order = registered.find(entry => entry.info.name === 'settings.section').info.order
    dispose()
    return order
  })
  assert.deepEqual(orders, [...orders].sort((a, b) => a - b), '四页的顺序：压缩、MCP、放行规则、工作区信任')
  assert.equal(new Set(orders).size, orders.length, '排序值不能重复：重复时谁在前取决于注册先后')
  assert.ok(Math.min(...orders) > OFFICIAL_LAST)
  assert.ok(Math.max(...orders) < THIRD_PARTY_SUBSCRIPTIONS)
})

test('四页的图标仍按自己的 id 注册，和设置页的 id 一一对应（图标按 id 对应设置页，id 对不上不显示）', () => {
  for (const page of PAGES) {
    const { registered, dispose } = install(page.apply)
    const icons = registered.filter(entry => entry.info.name === 'settings.section.icon')
    assert.deepEqual(icons.map(entry => entry.info.id), [page.id])
    dispose()
  }
})
