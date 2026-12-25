import test from 'node:test'
import assert from 'node:assert/strict'
import { loadClient, textOf } from './react-harness.mjs'

const CLIENT = new URL('../lib/client.js', import.meta.url)
const CATALOG = [
  { id: 'alpha', name: 'Alpha', contextWindow: 128000, inputModalities: ['text'] },
  { id: 'beta', name: 'Beta', contextWindow: 256000, inputModalities: ['text', 'image'] },
]
const getPath = (value, path) => path.reduce((at, key) => at?.[key], value)
const schema = { getPath, rehydrate: value => value, nodeAtPath: () => undefined }
const translate = (key, params) => key === 'followCatalogOrderChanged' ? '顺序改用 App 的'
  : key === 'followCatalogOrderSame' ? '顺序与 App 相同'
    : params === undefined ? key : `${key} ${JSON.stringify(params)}`
const mergeProfile = (base, own) => {
  const value = { ...base }
  for (const [key, next] of Object.entries(own)) value[key] = next && typeof next === 'object' && !Array.isArray(next)
    ? mergeProfile(base?.[key] ?? {}, next) : next
  return value
}

async function openProvider(t, profile = {}, options = {}) {
  const client = loadClient(CLIENT)
  const react = client.react
  const calls = []
  const catalog = options.catalog ?? CATALOG
  const row = { entry: { provider: 'openai', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'openai'], defaultBaseURL: 'https://api.openai.com/v1' }, configured: true, credentialChecks: {} }
  const base = { providers: { openai: options.inherited ?? {} } }
  const user = { providers: { openai: structuredClone(profile), ...options.companions } }
  let namespace = { ns: 'llm-pi-ai', revision: 3, schema: {}, user, value: mergeProfile(base, user), base }
  let snapshot = { status: 'ready', writable: true, checks: new Map(), rows: [row], catalog: { groups: [] }, capabilities: options.capabilities, namespaces: new Map([['llm-pi-ai', namespace]]) }
  const catalogInfo = options.catalogInfo ?? { ok: true, mixed: false, models: catalog.map(model => ({ id: model.id, api: 'openai-completions' })), protocols: { 'openai-completions': { base: 'https://api.openai.com/v1', compat: {} } }, unusable: {} }
  const mutate = ops => {
    const user = structuredClone(namespace.user)
    for (const op of ops) {
      let at = user
      for (const key of op.path.slice(0, -1)) at = at[key] ??= {}
      if (op.op === 'unset') delete at[op.path.at(-1)]
      else at[op.path.at(-1)] = structuredClone(op.value)
    }
    namespace = { ...namespace, user, value: mergeProfile(base, user), revision: namespace.revision + 1 }
    snapshot = { ...snapshot, namespaces: new Map([['llm-pi-ai', namespace]]) }
    return namespace
  }
  const app = {
    t: options.translate ?? translate, schema, ctx: { locale: { getSnapshot: () => ({ active: 'zh' }) } },
    ops: {
      discoverModels: async () => options.discover ?? ({ kind: 'found', models: catalog }),
      catalogProtocols: async () => catalogInfo,
      describeCredentials: async () => ({ ok: true, value: {} }),
      async writeSettings(ns, ops, revision) { calls.push({ ns, ops, revision }); return { kind: 'written', view: mutate(ops) } },
      async refreshCapabilities() { return { ok: true, data: options.capabilities } },
      async storeCredential() {},
      async removeCredential() {},
    },
    store: { load: async () => {}, getSnapshot: () => snapshot, subscribe: () => () => {}, setCheck() {}, setCapabilities() {} },
  }
  const render = () => react.mount(react.React.createElement(client.get('ProviderDetail'), { app, snapshot, row, namespace, go() {} }))
  render()
  await react.settle()
  t.after(() => react.unmount())
  const button = key => react.one(node => node.type === 'ui.Button' && textOf(node) === key)
  return {
    client, react, calls, app, button,
    profile: () => namespace.user.providers.openai,
    providers: () => namespace.user.providers,
    async editUrl(value) {
      if (!react.all(node => node.type === 'input' && node.props.id === 'dms-url-openai').length) {
        react.fire(react.one(node => node.type === 'button' && node.props.className === 'dms-disc'), 'onClick')
        await react.settle()
      }
      react.fire(react.one(node => node.type === 'input' && node.props.id === 'dms-url-openai'), 'onChange', { target: { value } })
      await react.settle()
    },
    async editContext(index, value) {
      react.fire(react.all(node => node.type === 'button' && node.props.className === 'dms-model')[index], 'onClick')
      await react.settle()
      react.fire(react.one(node => node.type === 'input' && node.props.id === `dms-model-${index}-contextWindow`), 'onChange', { target: { value } })
      await react.settle()
    },
    async save() { react.fire(button('save'), 'onClick'); await react.settle() },
    async replaceFromOfficial(next) {
      namespace = { ...namespace, user: { providers: { openai: structuredClone(next) } }, value: mergeProfile(base, { providers: { openai: structuredClone(next) } }), revision: namespace.revision + 1 }
      snapshot = { ...snapshot, namespaces: new Map([['llm-pi-ai', namespace]]) }
      render()
      await react.settle()
    },
  }
}

test('详情内置模型字段编辑保存为覆盖，最大输出保持留空，官方覆盖可往返编辑', async t => {
  const page = await openProvider(t)
  await page.editContext(0, '200K')
  assert.equal(page.calls.length, 0)
  await page.save()
  assert.deepEqual(page.profile(), { modelOverrides: { alpha: { contextWindow: 200000 } } })
  assert.equal(Object.hasOwn(page.profile(), 'models'), false)
  await page.replaceFromOfficial({ modelOverrides: { alpha: { contextWindow: 300000, maxTokens: 4096 } } })
  const context = page.react.one(node => node.type === 'input' && node.props.id === 'dms-model-0-contextWindow')
  assert.equal(context.props.value, '300K')
  page.react.fire(context, 'onChange', { target: { value: '400K' } })
  await page.react.settle()
  await page.save()
  assert.deepEqual(page.profile(), { modelOverrides: { alpha: { contextWindow: 400000, maxTokens: 4096 } } })
})

test('既有固定models字段编辑继续固定，删除和排序也保持models', async t => {
  const fixed = CATALOG.map(({ inputModalities, ...model }) => ({ ...model, input: inputModalities }))
  const page = await openProvider(t, { models: fixed })
  await page.editContext(0, '200K')
  await page.save()
  assert.equal(page.profile().models[0].contextWindow, 200000)
  assert.equal(Object.hasOwn(page.profile(), 'modelOverrides'), false, JSON.stringify(page.profile()))
})

test('能力表缺失字段不作为目录实际值显示或写进模型覆盖', async t => {
  const catalog = [{ id: 'alpha', name: 'Alpha', inputModalities: ['text'] }]
  const capabilities = { generated: '2026-12-18', modelsDev: { models: { alpha: { contextWindow: 1000000, input: ['text', 'image'], reasoningEfforts: { low: 'low' } } } } }
  const page = await openProvider(t, {}, { catalog, capabilities })
  page.react.fire(page.react.one(node => node.type === 'button' && node.props.className === 'dms-model'), 'onClick')
  await page.react.settle()
  let context = page.react.one(node => node.type === 'input' && node.props.id === 'dms-model-0-contextWindow')
  assert.equal(context.props.value, '')
  assert.equal(page.react.all(node => node.type === 'ui.Checkbox' && node.props.label === 'inputImage')[0]?.props.checked ?? false, false)
  page.react.fire(context, 'onChange', { target: { value: '200K' } })
  await page.react.settle()
  await page.save()
  assert.deepEqual(page.profile(), { modelOverrides: { alpha: { contextWindow: 200000 } } })
})

test('恢复跟随App预览可取消，确认只更新草稿，保存后恢复缺少模型并保留字段覆盖', async t => {
  const page = await openProvider(t, { models: [{ id: 'alpha', name: 'Alpha', contextWindow: 200000, input: ['text'] }] })
  page.react.fire(page.button('followCatalog'), 'onClick')
  await page.react.settle()
  let modal = page.react.one(node => node.type === 'ui.Modal' && node.props.title === 'followCatalogTitle')
  assert.match(textOf(modal), /beta/)
  assert.match(textOf(modal), /alpha/)
  modal.props.onClose()
  await page.react.settle()
  assert.equal(page.calls.length, 0)
  assert.ok(page.profile().models)
  page.react.fire(page.button('followCatalog'), 'onClick')
  await page.react.settle()
  modal = page.react.one(node => node.type === 'ui.Modal' && node.props.title === 'followCatalogTitle')
  modal.props.footer.props.children.at(-1).props.onClick()
  await page.react.settle()
  assert.equal(page.calls.length, 0)
  await page.save()
  assert.deepEqual(page.profile(), { modelOverrides: { alpha: { contextWindow: 200000 } } })
  assert.equal(page.react.all(node => node.props.className === 'dms-mrow').length, 2)
})

test('恢复跟随App把目录外模型保留到伴随条目，最大输出保留原用户值', async t => {
  const page = await openProvider(t, { models: [{ id: 'alpha', name: 'Alpha', contextWindow: 128000, input: ['text'] }, { id: 'outside', contextWindow: 64000, maxTokens: 2048 }] })
  page.react.fire(page.button('followCatalog'), 'onClick')
  await page.react.settle()
  const modal = page.react.one(node => node.type === 'ui.Modal' && node.props.title === 'followCatalogTitle')
  assert.match(textOf(modal), /outside/)
  modal.props.footer.props.children.at(-1).props.onClick()
  await page.react.settle()
  await page.save()
  assert.equal(Object.hasOwn(page.profile(), 'models'), false)
  assert.equal(Object.hasOwn(page.profile(), 'modelOverrides'), false, JSON.stringify(page.profile()))
  assert.deepEqual(page.providers()['openai--openai'].models, [{ id: 'outside', contextWindow: 64000, maxTokens: 2048 }])
})

test('设置推送使恢复预览失效，旧确认不得覆盖新地址别名和最大输出', async t => {
  const page = await openProvider(t, { models: [{ id: 'alpha', name: 'First', maxTokens: 4096 }] })
  page.react.fire(page.button('followCatalog'), 'onClick')
  await page.react.settle()
  const stale = page.react.one(node => node.type === 'ui.Modal' && node.props.title === 'followCatalogTitle')
  const latest = { baseURL: 'https://new.invalid/v1', displayName: 'New name', models: [{ id: 'alpha', name: 'Latest', maxTokens: 8192 }] }
  await page.replaceFromOfficial(latest)
  assert.equal(page.react.all(node => node.type === 'ui.Modal' && node.props.title === 'followCatalogTitle').length, 0)
  stale.props.footer.props.children.at(-1).props.onClick()
  await page.react.settle()
  assert.equal(page.calls.length, 0)
  assert.deepEqual(page.profile(), latest)
})

test('目录读取失败只改URL时不写模型路径', async t => {
  const modelOverrides = { alpha: { name: 'Keep', compat: { custom: true }, maxTokens: 4096 } }
  const page = await openProvider(t, { modelOverrides }, { discover: { kind: 'refused', message: 'offline' } })
  await page.editUrl('https://new.invalid/v1')
  await page.save()
  assert.deepEqual(page.profile(), { baseURL: 'https://new.invalid/v1', modelOverrides })
  assert.ok(page.calls[0].ops.every(op => !op.path.some(part => ['models', 'modelOverrides'].includes(part))))
})

test('目录消失ID的覆盖在编辑另一模型后原样保留', async t => {
  const before = { name: 'Keep old', compat: { custom: true }, maxTokens: 4096 }
  const page = await openProvider(t, { modelOverrides: { before } })
  await page.editContext(0, '200K')
  await page.save()
  assert.deepEqual(page.profile().modelOverrides.before, before)
  assert.ok(page.calls[0].ops.every(op => !op.path.includes('before')))
})

test('上级覆盖不能通过用户层清空，删除模型形成有效冲突时不写入', async t => {
  const page = await openProvider(t, {}, { inherited: { modelOverrides: { alpha: { maxTokens: 4096 } } } })
  page.react.fire(page.react.one(node => node.type === 'button' && node.props['aria-label'] === 'removeModel beta'), 'onClick')
  await page.react.settle()
  assert.equal(page.calls.length, 0)
  assert.ok(page.react.all(node => node.props.role === 'alert').length > 0)
})

test('禁止删除最后一个模型形成官方恢复整目录的空数组', async t => {
  const page = await openProvider(t, { models: [{ id: 'alpha' }] })
  page.react.fire(page.react.one(node => node.type === 'button' && node.props['aria-label'] === 'removeModel alpha'), 'onClick')
  await page.react.settle()
  assert.equal(page.react.all(node => node.props.className === 'dms-mrow').length, 1)
  assert.equal(page.calls.length, 0)
})

test('同ID目录外行与伴随行冲突时预览明确阻止确认', async t => {
  const outside = { id: 'outside', name: 'First', maxTokens: 4096 }
  const page = await openProvider(t, { models: [{ id: 'alpha' }, outside] }, { companions: {
    'openai--openai': { displayName: 'OpenAI（OpenAI Chat Completions）', api: 'openai-completions', baseURL: 'https://api.openai.com/v1', models: [{ id: 'outside', name: 'Second', maxTokens: 512 }] },
  } })
  page.react.fire(page.button('followCatalog'), 'onClick')
  await page.react.settle()
  const modal = page.react.one(node => node.type === 'ui.Modal' && node.props.title === 'followCatalogTitle')
  assert.equal(modal.props.footer.props.children.at(-1).props.disabled, true)
  assert.match(textOf(modal), /outside/)
})

test('失效覆盖的调序、加行、删行和改ID都不应静默清理', async t => {
  const original = { modelOverrides: { ghost: { contextWindow: 64000 } } }
  const cases = [
    ['reorder', async page => {
      const row = page.react.all(node => node.props.className === 'dms-mrow')[1]
      page.react.fire(row, 'onContextMenu', { preventDefault() {}, clientX: 1, clientY: 1 })
      await page.react.settle()
      page.react.one(node => node.type === 'ui.Menu').props.onSelect('first')
    }],
    ['add', async page => page.react.fire(page.button('addModel'), 'onClick')],
    ['remove another row', async page => page.react.fire(page.react.one(node => node.type === 'button' && node.props['aria-label'] === 'removeModel beta'), 'onClick')],
    ['edit ID', async page => {
      page.react.fire(page.react.all(node => node.type === 'button' && node.props.className === 'dms-model')[0], 'onClick')
      await page.react.settle()
      page.react.fire(page.react.one(node => node.type === 'input' && node.props.id === 'dms-model-0-id'), 'onChange', { target: { value: 'renamed' } })
    }],
  ]
  for (const [label, action] of cases) {
    const page = await openProvider(t, original)
    await action(page)
    await page.react.settle()
    assert.deepEqual(page.profile(), original, label)
    const nodes = page.react.all(() => true)
    const promptIndex = nodes.findIndex(node => String(node.props.className).includes('dms-invalid-overrides'))
    assert.ok(promptIndex >= 0, label)
    assert.ok(textOf(nodes[promptIndex]).includes('ghost'), label)
    assert.equal(page.calls.length, 0, label)
  }
})

test('把模型 ID 改为 App 已移除的 ID 时合并原覆盖，冲突字段逐项选择', async t => {
  const original = { models: [{ ...CATALOG[0] }, { ...CATALOG[1], maxTokens: 2048 }], modelOverrides: { old: { name: 'Legacy name', maxTokens: 4096, compat: { supportsStore: false } } } }
  const catalog = CATALOG
  const page = await openProvider(t, original, { catalog })
  page.react.fire(page.react.all(node => node.type === 'button' && node.props.className === 'dms-model')[1], 'onClick')
  await page.react.settle()
  page.react.fire(page.react.one(node => node.type === 'input' && node.props.id === 'dms-model-1-id'), 'onChange', { target: { value: 'old' } })
  await page.react.settle()
  assert.deepEqual(page.profile(), original)
  assert.equal(page.calls.length, 0)
  const prompt = page.react.one(node => String(node.props.className).includes('dms-invalid-overrides'), 'prompt missing, nodes: ' + page.react.all(() => true).map(node => [node.type, node.props.className, node.props.id, node.props['aria-label']]).filter(row => row[1] || row[2] || row[3]).map(row => row.join('|')).join('\n'))
  assert.match(textOf(prompt), /old/)
  const choices = page.react.all(node => node.type === 'select' && String(node.props['aria-label']).includes('retiredOverrideChoice'))
  assert.equal(choices.length, 2)
  for (const choice of choices) {
    const field = JSON.parse(String(choice.props['aria-label']).slice('retiredOverrideChoice '.length)).field
    const savedName = field === 'modelName'
    choice.props.onChange({ target: { value: savedName ? 'saved' : 'row' } })
  }
  await page.react.settle()
  assert.equal(page.button('retiredOverrideMergeContinue').props.disabled, false)
  page.react.fire(page.button('retiredOverrideMergeContinue'), 'onClick')
  await page.react.settle()
  assert.deepEqual(page.calls, [])
  await page.save()
  const renamed = page.profile().models.find(model => model.id === 'old')
  assert.equal(renamed.name, 'Legacy name')
  assert.equal(renamed.maxTokens, 2048)
  assert.deepEqual(renamed.compat, { supportsStore: false })
  assert.equal(Object.hasOwn(page.profile(), 'modelOverrides'), false, JSON.stringify(page.profile()))
})

test('恢复预览列出失效覆盖，取消保留，同意后才删除', async t => {
  const page = await openProvider(t, { models: [{ id: 'alpha' }], modelOverrides: { ghost: { contextWindow: 64000 }, alpha: { name: 'Custom alpha' } } })
  page.react.fire(page.button('followCatalog'), 'onClick')
  await page.react.settle()
  let modal = page.react.one(node => node.type === 'ui.Modal' && node.props.title === 'followCatalogTitle')
  assert.match(textOf(modal), /ghost/)
  modal.props.onClose()
  await page.react.settle()
  assert.deepEqual(page.calls, [])
  page.react.fire(page.button('followCatalog'), 'onClick')
  await page.react.settle()
  modal = page.react.one(node => node.type === 'ui.Modal' && node.props.title === 'followCatalogTitle')
  const confirm = modal.props.footer.props.children.at(-1)
  assert.match(String(confirm.props.children), /followCatalogRemoveInvalid/)
  confirm.props.onClick()
  await page.react.settle()
  assert.deepEqual(page.profile().modelOverrides.ghost, { contextWindow: 64000 })
  await page.save()
  assert.equal(Object.hasOwn(page.profile().modelOverrides, 'ghost'), false)
  assert.deepEqual(page.profile().modelOverrides.alpha, { name: 'Custom alpha' })
})

test('恢复预览的恢复数量与新增模型名单一致', async t => {
  const page = await openProvider(t, { models: [{ id: 'alpha' }], modelOverrides: { alpha: { contextWindow: 64000 } } }, {
    translate: (key, params) => key === 'followCatalogSummary'
      ? `将恢复 ${params.models} 个模型，保留 ${params.changes} 处修改。${params.order}`
      : key === 'followCatalogRestored' ? `查看将恢复的 ${params.count} 个模型`
        : key === 'followCatalogOrderSame' ? '顺序与 App 相同' : key,
  })
  page.react.fire(page.button('followCatalog'), 'onClick')
  await page.react.settle()
  const modal = page.react.one(node => node.type === 'ui.Modal' && node.props.title === 'followCatalogTitle')
  assert.match(textOf(modal), /将恢复 1 个模型，保留 1 处修改/u)
  assert.match(textOf(modal), /查看将恢复的 1 个模型/u)
})

test('恢复预览字段值使用模型行文案', async t => {
  const page = await openProvider(t, { models: [{ id: 'beta' }, { id: 'alpha' }] })
  page.react.fire(page.button('followCatalog'), 'onClick')
  await page.react.settle()
  let modal = page.react.one(node => node.type === 'ui.Modal' && node.props.title === 'followCatalogTitle')
  assert.match(textOf(modal), /顺序改用 App 的/)
  await page.editUrl('https://new.invalid/v1')
  modal = page.react.one(node => node.type === 'ui.Modal' && node.props.title === 'followCatalogTitle')
  modal.props.footer.props.children.at(-1).props.onClick()
  await page.react.settle()
  await page.save()
  assert.equal(page.profile().baseURL, 'https://new.invalid/v1')
})

test('gpt窗口覆盖按模型行写法显示，不显示JSON', async t => {
  const page = await openProvider(t, { models: [{ id: 'gpt-6.2-astra', name: 'Astra', contextWindow: 64000, compat: { supportsDeveloperRole: true } }] }, {
    catalog: [{ id: 'gpt-6.2-astra', name: 'Astra', contextWindow: 128000 }],
    translate: (key, params) => key === 'followField' ? `${params.model}：${params.field} ${params.value}`
      : key === 'contextWindow' ? '上下文窗口'
        : key === 'modelCompat' ? '兼容设置'
          : key === 'modelValueEnabled' ? '开启'
          : key === 'followCustomValues' ? `含 ${params.count} 项自定义值` : params === undefined ? key : `${key} ${JSON.stringify(params)}`,
  })
  page.react.fire(page.button('followCatalog'), 'onClick')
  await page.react.settle()
  const modal = page.react.one(node => node.type === 'ui.Modal' && node.props.title === 'followCatalogTitle')
  assert.match(textOf(modal), /gpt-6.2-astra：上下文窗口 64K/)
  assert.match(textOf(modal), /gpt-6.2-astra：兼容设置 supports Developer Role：开启/)
  assert.equal(textOf(modal).includes('{"contextWindow"'), false)
  assert.equal(textOf(modal).includes('{"supportsDeveloperRole"'), false)
})

for (const failed of [false, true]) test('跟随 App 时等目录读取成功再增删模型 ' + (failed ? '失败后重试' : '延迟返回'), async t => {
  const ready = Promise.withResolvers()
  const options = { discover: failed ? { kind: 'refused', message: 'offline' } : ready.promise }
  const page = await openProvider(t, failed ? { models: [] } : {}, options)
  const { react, client, button } = page
  const editor = () => react.instancesOf(client.get('ModelsEditor'))[0].props
  assert.equal(button('addModel').props.disabled, true)
  assert.equal(react.all(n => n.props.className === 'dms-sec' && textOf(n).includes('modelsCount')).length, 0)
  assert.equal(button('fetchModels').props.disabled, true)
  assert.equal(react.one(n => n.type === 'ui.Button' && textOf(n).startsWith('capUpdate')).props.disabled, true)
  editor().onChange([{ id: 'early' }])
  await react.settle()
  assert.deepEqual(editor().rows, [])
  await page.editUrl('https://new.invalid/v1')
  if (failed) {
    options.discover = ready.promise
    react.fire(button('retry'), 'onClick')
    await react.settle()
    assert.equal(button('addModel').props.disabled, true)
  }
  ready.resolve({ kind: 'found', models: CATALOG })
  await react.settle()
  assert.equal(button('addModel').props.disabled, false)
  react.fire(button('addModel'), 'onClick')
  await react.settle()
  react.fire(react.one(n => n.props.id === 'dms-model-2-id'), 'onChange', { target: { value: 'new' } })
  await react.settle()
  await page.save()
  assert.deepEqual(page.profile().models.map(row => row.id), ['alpha', 'beta', 'new'])
  assert.equal(page.profile().baseURL, 'https://new.invalid/v1')
})

test('未读到目录时不把已有覆盖标为失效，重试前不允许重置', async t => {
  const page = await openProvider(t, { modelOverrides: { alpha: { name: 'Keep' } } }, { discover: { kind: 'refused', message: 'offline' } })
  assert.equal(page.button('resetLocalOverrides').props.disabled, true)
  assert.equal(page.react.all(n => textOf(n).includes('modelOverridesMissing')).length, 0)
  assert.ok(page.button('retry'))
})

for (const inherited of [true, false]) test('无法读取 App 目录时固定列表仍可编辑 ' + (inherited ? '上级' : '本地'), async t => {
  const profile = { models: [{ id: 'fixed' }] }
  const page = await openProvider(t, inherited ? {} : profile, { inherited: inherited ? profile : {}, discover: { kind: 'refused', message: 'offline' } })
  assert.equal(page.button('addModel').props.disabled, false)
  await page.editContext(0, '120K')
  await page.save()
  assert.deepEqual(page.profile().models, [{ id: 'fixed', contextWindow: 120000 }])
})
