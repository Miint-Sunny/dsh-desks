import test from 'node:test'
import assert from 'node:assert/strict'
import { mountUsagePage, USAGE_EN } from './usage-page-harness.mjs'
import { pageOverview } from './fixtures/usage/page-data.mjs'
import { textOf } from './react-harness.mjs'

const byClass = (react, name) => react.all(n => n.props.className === name)
const tabs = (react, id) => react.one(n => n.props.items?.[0]?.id?.startsWith('dwb-us-' + id + '-'))
const view = async (react, next) => { tabs(react, 'views').props.onChange(next); await react.settle() }
const open = async (t, data, dictionary) => {
  const { react } = await mountUsagePage(data, { dictionary })
  t.after(() => react.unmount())
  return react
}

test('A35 明细限制挂载量，全量搜索、排序和翻页仍能找到末尾记录', async t => {
  const data = pageOverview()
  data.breakdown.sessions = Array.from({ length: 3000 }, (_, i) => ({ ...data.breakdown.sessions[0], id: String(i), name: 'session-' + i, req: i }))
  const react = await open(t, data)
  await view(react, 'sessions')
  const names = () => byClass(react, 'dwb-us-detail-name').map(textOf)
  assert.ok(names().length <= 100 && names().length > 0)
  const count = names().length
  react.fire(react.one(n => n.type === 'button' && textOf(n).includes('下一页')), 'onClick')
  await react.settle()
  assert.equal(names()[0], 'session-' + count)
  react.fire(react.one(n => n.type === 'button' && textOf(n).includes('模型请求')), 'onClick')
  await react.settle()
  assert.equal(names()[0], 'session-2999')
  react.fire(react.one(n => n.type === 'input'), 'onChange', { target: { value: 'session-1456' } })
  await react.settle()
  assert.deepEqual(names(), ['session-1456'])
})

test('A35 A40 明细紧邻触发行，缺分布时保留其余统计，Esc 回到原行', async t => {
  const data = pageOverview()
  const react = await open(t, data)
  await view(react, 'models')
  const button = byClass(react, 'dwb-us-detail-name')[0]
  react.fire(button, 'onClick')
  await react.settle()
  const expanded = byClass(react, 'dwb-us-detail-expanded')[0]
  const body = button.parent.parent.parent
  assert.ok(body.children[1].contains(expanded))
  react.fire(expanded, 'onKeyDown', { key: 'Escape' })
  await react.settle()
  assert.equal(react.focused, button)
  assert.equal(byClass(react, 'dwb-us-detail-expanded').length, 0)
})

test('A40 没有首 Token 分布时，其他分布可正常展开', async t => {
  const data = pageOverview()
  data.breakdown.models[0].ttft = null
  const react = await open(t, data)
  await view(react, 'models')
  react.fire(byClass(react, 'dwb-us-detail-name')[0], 'onClick')
  await react.settle()
  const expanded = byClass(react, 'dwb-us-detail-expanded')[0]
  assert.match(textOf(expanded), /p90/)
  assert.doesNotMatch(textOf(expanded), /NaN|undefined/)
})

test('A46 无分组选择时不引用不存在的统计范围', async t => {
  const react = await open(t, pageOverview())
  assert.equal(react.all(n => n.props['aria-labelledby']?.startsWith('dwb-us-scope-')).length, 0)
})

test('A46 切到明细或空状态后分组仍指向当前内容', async t => {
  for (const data of [pageOverview(), pageOverview({ idleDays: 70 })]) {
    data.groupsAvailable = ['all', 'whale', 'other'].map(id => ({ id, sessions: 1 }))
    const react = await open(t, data)
    for (const next of ['sessions', 'overview']) {
      await view(react, next)
      const scope = tabs(react, 'scope').props.items[0]
      const body = react.one(n => n.props.id === scope.panelId)
      assert.equal(body.props['aria-labelledby'], scope.id)
      assert.ok(body.contains(react.one(n => n.props.id === 'dwb-us-view-body')))
    }
  }
})

test('C6 C7 移除页签计数和重复天数列，偏离表头标出配置天数', async t => {
  const data = pageOverview()
  data.baselineDays = 11
  const react = await open(t, data)
  assert.ok(tabs(react, 'views').props.items.every(item => !/\d/.test(item.label)))
  for (const next of ['sessions', 'models', 'tools', 'providers']) {
    await view(react, next)
    const labels = react.all(n => n.type === 'th').map(textOf)
    assert.equal(labels.some(label => label.includes('基线天数')), false)
    assert.match(labels.at(-1), /11/)
  }
})

test('A60 清除搜索的建议只用于有内容却筛选为空的列表', async t => {
  const data = pageOverview()
  data.breakdown.tools = []
  for (const [dictionary, pattern] of [[undefined, /清除/], [USAGE_EN, /clear/i]]) {
    const react = await open(t, data, dictionary)
    await view(react, 'tools')
    const text = () => textOf(byClass(react, 'dwb-us-details')[0])
    assert.doesNotMatch(text(), pattern)
    await view(react, 'models')
    react.fire(react.one(n => n.type === 'input'), 'onChange', { target: { value: 'no-such-model' } })
    await react.settle()
    assert.match(text(), pattern)
  }
})

test('返工可选 2 三页明细切组时回首页，保留搜索词，切组失败时保留原页', async t => {
  const data = pageOverview()
  data.groupsAvailable = ['all', 'whale', 'other'].map(id => ({ id, sessions: 120 }))
  const overview = async url => {
    const scope = new URL(url, 'https://local.invalid').searchParams.get('group')
    if (scope === 'other') return Response.json({}, { status: 500 })
    const sessions = Array.from({ length: 121 }, (_, i) => ({
      ...data.breakdown.sessions[0], id: String(i), name: i === 0 ? 'excluded' : scope + '-match-' + i,
    }))
    return Response.json({ ...data, breakdown: { ...data.breakdown, sessions } })
  }
  const { react } = await mountUsagePage(data, { overview })
  t.after(() => react.unmount())
  await view(react, 'sessions')
  const input = () => react.one(n => n.type === 'input')
  react.fire(input(), 'onChange', { target: { value: 'match' } })
  await react.settle()
  const next = async () => {
    react.fire(react.one(n => n.type === 'button' && textOf(n).includes('下一页')), 'onClick')
    await react.settle()
  }
  const switchTo = async scope => { tabs(react, 'scope').props.onChange(scope); await react.settle() }
  const first = () => textOf(byClass(react, 'dwb-us-detail-name')[0])
  await next()
  await next()
  const third = first()
  assert.notEqual(third, 'all-match-1')
  await switchTo('other')
  assert.equal(first(), third)
  await switchTo('whale')
  assert.equal(input().props.value, 'match')
  assert.equal(first(), 'whale-match-1')
  await next()
  await switchTo('all')
  assert.equal(input().props.value, 'match')
  assert.equal(first(), 'all-match-1')
})
