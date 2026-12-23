import test from 'node:test'
import assert from 'node:assert/strict'

const MODULE = new URL('../src/client/model-settings/model-overrides.js', import.meta.url)
const CATALOG = [
  { id: 'alpha', name: 'Alpha', contextWindow: 128000, input: ['text'] },
  { id: 'beta', name: 'Beta', contextWindow: 256000, input: ['text', 'image'] },
]

test('只更改内置字段时仅保存modelOverrides，目录新增模型继续出现', async () => {
  const { modelProfileForRows, catalogRowsWithOverrides } = await import(MODULE)
  const profile = modelProfileForRows({ baseURL: 'https://example.invalid' }, [
    { ...CATALOG[0], contextWindow: 200000, input: ['text', 'image'], reasoningEfforts: { low: 'low' } }, CATALOG[1],
  ], CATALOG)
  assert.deepEqual(profile, { baseURL: 'https://example.invalid', modelOverrides: { alpha: { contextWindow: 200000, input: ['text', 'image'], reasoningEfforts: { low: 'low' } } } })
  assert.equal(Object.hasOwn(profile, 'models'), false)
  const updated = [...CATALOG, { id: 'gamma', contextWindow: 1000000 }]
  assert.deepEqual(catalogRowsWithOverrides(updated, profile.modelOverrides).map(model => model.id), ['alpha', 'beta', 'gamma'])
})

test('官方写入的覆盖可继续编辑并保留未知字段，恢复目录值时移除对应覆盖', async () => {
  const { modelProfileForRows, catalogRowsWithOverrides } = await import(MODULE)
  const original = { modelOverrides: { alpha: { contextWindow: 200000, compat: { customFlag: true }, maxTokens: 4096 } } }
  const rows = catalogRowsWithOverrides(CATALOG, original.modelOverrides)
  assert.equal(rows[0].contextWindow, 200000)
  assert.equal(rows[0].maxTokens, 4096)
  const changed = modelProfileForRows(original, rows.map(model => model.id === 'alpha' ? { ...model, contextWindow: 128000 } : model), CATALOG)
  assert.deepEqual(changed, { modelOverrides: { alpha: { compat: { customFlag: true }, maxTokens: 4096 } } })
  assert.deepEqual(original.modelOverrides.alpha, { contextWindow: 200000, compat: { customFlag: true }, maxTokens: 4096 })
})

test('返工3 失效覆盖在删行、调序、加行和改ID时都原样保留并阻止静默清理', async () => {
  const { modelProfileForRows } = await import(MODULE)
  const original = { modelOverrides: { ghost: { contextWindow: 200000 } } }
  for (const rows of [[CATALOG[0]], [...CATALOG].reverse(), [...CATALOG, { id: 'outside' }], [{ ...CATALOG[0], id: 'renamed' }, CATALOG[1]]]) {
    const profile = modelProfileForRows(original, rows, CATALOG)
    assert.deepEqual(profile.models, rows)
    assert.deepEqual(profile.modelOverrides, original.modelOverrides)
  }
})

test('已有固定列表仅改字段时继续使用models，不自动转成覆盖', async () => {
  const { modelProfileForRows } = await import(MODULE)
  const original = { models: structuredClone(CATALOG) }
  const profile = modelProfileForRows(original, [{ ...CATALOG[0], contextWindow: 200000 }, CATALOG[1]], CATALOG)
  assert.equal(profile.models[0].contextWindow, 200000)
  assert.equal(Object.hasOwn(profile, 'modelOverrides'), false)
})

test('继承层固定列表继续固定，覆盖比较以继承后的目录字段为准', async () => {
  const { modelProfileForRows, catalogRowsWithOverrides } = await import(MODULE)
  const inherited = catalogRowsWithOverrides(CATALOG, { alpha: { contextWindow: 192000 } })
  const changed = modelProfileForRows({}, [inherited[0], { ...inherited[1], name: 'Beta custom' }], inherited)
  assert.deepEqual(changed, { modelOverrides: { beta: { name: 'Beta custom' } } })
  assert.deepEqual(modelProfileForRows({}, inherited, inherited, true), {})
})

test('恢复跟随预览列出恢复模型、保留字段和目录外模型，确认前不修改输入', async () => {
  const { planCatalogFollowing } = await import(MODULE)
  const outside = { id: 'outside', contextWindow: 64000, maxTokens: 2048, compat: { customFlag: true } }
  const fixed = { baseURL: 'https://example.invalid', models: [{ ...CATALOG[0], contextWindow: 200000, maxTokens: 4096 }, outside] }
  const before = structuredClone(fixed)
  const plan = planCatalogFollowing(fixed, CATALOG)
  assert.deepEqual(plan.restored, ['beta'])
  assert.deepEqual(plan.outside, [outside])
  assert.deepEqual(plan.overrides, { alpha: { contextWindow: 200000, maxTokens: 4096 } })
  assert.deepEqual(plan.profile, { baseURL: 'https://example.invalid', modelOverrides: { alpha: { contextWindow: 200000, maxTokens: 4096 } } })
  assert.deepEqual(fixed, before)
})

test('写入前拒绝models和modelOverrides共存及覆盖值内嵌id', async () => {
  const { modelProfileProblem } = await import(MODULE)
  assert.equal(modelProfileProblem({ models: [], modelOverrides: {} }), undefined)
  assert.equal(modelProfileProblem({ modelOverrides: { alpha: { id: 'renamed' } } }), 'modelOverrideInvalid')
  assert.equal(modelProfileProblem({ modelOverrides: { alpha: { contextWindow: 200000 } } }), undefined)
  assert.equal(modelProfileProblem({ models: CATALOG }), undefined)
})

test('返工2 审查2 仅修改alpha窗口时保留目录已消失ID的原覆盖与未改字段', async () => {
  const { modelProfileForRows, catalogRowsWithOverrides, modelProfileOps } = await import(MODULE)
  const original = { modelOverrides: { before: { name: 'Old', maxTokens: 4096, compat: { custom: true } }, alpha: { name: 'Custom alpha' } } }
  const before = catalogRowsWithOverrides(CATALOG, original.modelOverrides)
  const after = [{ ...before[0], contextWindow: 200000 }, before[1]]
  const next = modelProfileForRows(original, after, CATALOG, false, before)
  assert.deepEqual(next, {
    modelOverrides: { before: original.modelOverrides.before, alpha: { name: 'Custom alpha', contextWindow: 200000 } },
  })
  const operations = modelProfileOps(['providers', 'openai'], original, next, () => [])
  assert.deepEqual(operations, [{ op: 'set', path: ['providers', 'openai', 'modelOverrides', 'alpha', 'contextWindow'], value: 200000 }])
  assert.equal(modelProfileForRows(original, before, CATALOG, false, before), original)
})

test('返工4 清空最后一个模型覆盖时删除整个覆盖对象', async () => {
  const { modelProfileOps } = await import(MODULE)
  const operations = modelProfileOps(
    ['providers', 'openai'],
    { modelOverrides: { old: { name: 'Legacy' } } },
    {},
    () => [],
  )
  assert.deepEqual(operations, [{ op: 'unset', path: ['providers', 'openai', 'modelOverrides'] }])
})

test('返工2 审查3 有效配置递归合并后校验继承冲突，空models继续允许覆盖', async () => {
  const { modelProfileProblem } = await import(MODULE)
  const inherited = { modelOverrides: { alpha: { maxTokens: 4096 } } }
  assert.equal(modelProfileProblem({ models: [CATALOG[0]], modelOverrides: {} }, inherited), 'modelSelectionConflict')
  assert.equal(modelProfileProblem({ models: [], modelOverrides: { alpha: { name: 'Custom' } } }, inherited), undefined)
  assert.equal(modelProfileProblem({ modelOverrides: { alpha: { name: 'Custom' } } }, { models: CATALOG }), 'modelSelectionConflict')
})

test('返工2 空列表按跟随App处理，恢复预览明确App顺序', async () => {
  const { modelProfileForRows, planCatalogFollowing } = await import(MODULE)
  assert.deepEqual(modelProfileForRows({ models: [], modelOverrides: { alpha: { name: 'Custom' } } }, [
    { ...CATALOG[0], name: 'Custom', contextWindow: 200000 }, CATALOG[1],
  ], CATALOG), { modelOverrides: { alpha: { name: 'Custom', contextWindow: 200000 } } })
  assert.equal(planCatalogFollowing({ models: [...CATALOG].reverse() }, CATALOG).orderChanged, true)
})

test('返工3 恢复预览列出失效覆盖，但计划不删除它们', async () => {
  const { planCatalogFollowing } = await import(MODULE)
  const plan = planCatalogFollowing({ models: [CATALOG[0]], modelOverrides: { ghost: { contextWindow: 64000 } } }, CATALOG)
  assert.deepEqual(plan.invalid, [{ id: 'ghost', fields: { contextWindow: 64000 } }])
  assert.deepEqual(plan.profile.modelOverrides, { ghost: { contextWindow: 64000 } })
})
