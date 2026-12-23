import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, workbenchBundleConflict } from '../lib/bundle-guard.js'

const full = 'dsh-workbench'
const usage = full + '-usage'
const navigation = full + '-navigation'
const overlap = full + '-overlap'
const usageIds = [full + '-usage', full + '-quota', full + '-context']
const group = (name, ids) => ({
  id: name + '-bundle',
  name: 'cordis:group',
  group: true,
  inject: [name + '.bundle-allowed'],
  config: ids.map(id => ({ id, name: name + '/' + id.slice(full.length + 1) })),
})
const desks = ['dsh-session-desk', 'dsh-review-desk', 'dsh-usage-desk', 'dsh-guard-desk']
const deskRows = {
  'dsh-session-desk': [full + '-tasks', full + '-notify'],
  'dsh-review-desk': [full + '-review'],
  'dsh-usage-desk': usageIds,
  'dsh-guard-desk': [full + '-memory'],
}
const desk = name => group(name, deskRows[name])
/** 界面语言写在 loader 的 locale 行配置里（lib/preset-locale.js 读这一处）。 */
const loaderOf = preference => ({ entries: () => [{ options: { id: 'locale', config: { preference } } }] })

test('whole and small bundles both report the shared ids in either composition order', () => {
  const whole = group(full, [...usageIds, full + '-tasks'])
  const small = group(usage, usageIds)
  for (const rows of [[whole, small], [small, whole]]) {
    for (const name of [full, usage]) {
      const conflict = workbenchBundleConflict(rows, name)
      for (const part of [full, usage]) assert(conflict.includes(part), part)
    }
  }
})

test('disjoint split bundles pass, while two split bundles report their actual shared row', () => {
  const rows = [group(usage, usageIds), group(navigation, [full + '-command-palette'])]
  for (const name of [usage, navigation]) assert.equal(workbenchBundleConflict(rows, name), undefined)
  rows.push(group(overlap, [full + '-quota']))
  for (const name of [usage, overlap]) {
    const conflict = workbenchBundleConflict(rows, name)
    for (const part of [usage, overlap]) assert(conflict.includes(part), part)
  }
  assert.equal(workbenchBundleConflict(rows, navigation), undefined)
})

test('a guarded small bundle detects the flat rows of the pre-guard whole bundle', () => {
  const rows = [
    { id: full, name: full },
    ...usageIds.map(id => ({ id, name: full + '/' + id.slice(full.length + 1) })),
    group(usage, usageIds),
  ]
  const conflict = workbenchBundleConflict(rows, usage)
  for (const part of [full, usage]) assert(conflict.includes(part), part)
})

test('an older full bundle and a desk refuse each other, in either composition order', () => {
  const whole = group(full, [...usageIds, full + '-tasks'])
  for (const name of desks) {
    for (const rows of [[whole, desk(name)], [desk(name), whole]]) {
      for (const owner of [full, name]) {
        const conflict = workbenchBundleConflict(rows, owner)
        assert(conflict?.includes('@miint-sunny/' + full), `${owner}: ${conflict}`)
      }
    }
  }
})

test('an older small bundle blocks a desk, with or without a shared row', () => {
  for (const [small, ids] of [[usage, usageIds], [navigation, [full + '-command-palette']]]) {
    for (const name of desks) {
      const conflict = workbenchBundleConflict([group(small, ids), desk(name)], name)
      assert(conflict?.includes('@miint-sunny/' + small), `${small} + ${name}: ${conflict}`)
    }
  }
})

test('a desk mixed with the old workbench names only the old packages and asks to uninstall them', () => {
  const oldFull = '@miint-sunny/' + full
  const oldUsage = '@miint-sunny/' + usage
  const rows = [group(full, [...usageIds, full + '-tasks']), group(usage, usageIds), desk('dsh-session-desk'), desk('dsh-usage-desk')]
  for (const owner of [full, usage, 'dsh-usage-desk']) {
    for (const locale of ['zh', 'en']) {
      const message = workbenchBundleConflict(rows, owner, locale)
      for (const part of [oldFull, oldUsage]) assert(message.includes(part), message)
      assert.doesNotMatch(message, /-desk/, message)
      assert.match(message, locale === 'zh' ? /卸载旧版/ : /uninstall the old version/i)
    }
  }
})

test('two desks sharing a row keep the generic message', () => {
  const rows = [desk('dsh-usage-desk'), group('dsh-guard-desk', [full + '-quota'])]
  const message = workbenchBundleConflict(rows, 'dsh-guard-desk')
  for (const part of ['dsh-usage-desk', 'dsh-guard-desk']) assert(message.includes(part), message)
  assert.doesNotMatch(message, /旧版/)
})

test('the four desks installed one by one do not conflict', () => {
  const rows = desks.map(desk)
  for (const name of desks) assert.equal(workbenchBundleConflict(rows, name), undefined, name)
})

test('the collection plus a single desk composes the same group twice and stays allowed', () => {
  // 同一个 patch 插两遍：后一份 `- id: <组>` 落在后插入的组上，前一份组里可能还留着行，也可能是空的。
  for (const first of [desk('dsh-session-desk'), group('dsh-session-desk', [])]) {
    const rows = [...desks.map(desk), first, desk('dsh-session-desk')]
    for (const name of desks) assert.equal(workbenchBundleConflict(rows, name), undefined, name)
  }
})

test('two copies of one desk do not conflict with each other, but an old bundle still blocks both', () => {
  const copies = [desk('dsh-usage-desk'), group('dsh-usage-desk', [...usageIds, full + '-model-switch'])]
  assert.equal(workbenchBundleConflict(copies, 'dsh-usage-desk'), undefined)
  const blocked = workbenchBundleConflict([...copies, group(usage, [full + '-model-switch'])], 'dsh-usage-desk')
  assert(blocked?.includes(usage))
})

test('other packages whose names only look similar are ignored', () => {
  const rows = [desk('dsh-guard-desk'), group('dsh-workbenchx', deskRows['dsh-guard-desk']), group('dsh-other-desk', deskRows['dsh-guard-desk'])]
  assert.equal(workbenchBundleConflict(rows, 'dsh-guard-desk'), undefined)
})

test('the conflict message follows the interface language', async () => {
  const messageFor = async preference => {
    const services = new Map()
    const ctx = {
      fiber: { entry: { parent: { data: [desk('dsh-guard-desk'), group(full, deskRows['dsh-guard-desk'])] } } },
      logger: { warn() {} },
      effect: body => body(),
      on() {},
      get: name => (name === 'loader' ? loaderOf(preference) : undefined),
      provide(key, value) { services.set(key, value); return () => services.delete(key) },
    }
    await apply(ctx, { bundle: 'dsh-guard-desk' })
    return services.get('dsh-guard-desk.bundle-state').conflict
  }
  const zh = await messageFor('zh-CN')
  const en = await messageFor('en-US')
  for (const message of [zh, en]) assert(message.includes('@miint-sunny/' + full), message)
  assert.match(zh, /\p{Script=Han}/u)
  assert.doesNotMatch(en, /\p{Script=Han}/u)
})

test('a live conflict revokes permission and removing it requires a fresh mount', async () => {
  const whole = group(full, usageIds)
  const parent = { data: [whole] }
  const services = new Map()
  let update
  const ctx = {
    fiber: { entry: { parent } },
    logger: { warn() {} },
    effect: body => body(),
    get: name => (name === 'loader' ? loaderOf('zh') : undefined),
    on(event, callback) {
      assert.equal(event, 'internal/update')
      update = callback
    },
    provide(key, value) {
      services.set(key, value)
      return () => services.delete(key)
    },
  }
  const allowed = full + '.bundle-allowed'
  await apply(ctx, { bundle: full })
  assert.equal(services.get(allowed), true)
  parent.data = [whole, group(usage, usageIds)]
  await update()
  assert.equal(services.has(allowed), false)
  parent.data = [whole]
  await update()
  assert.equal(services.has(allowed), false)
  assert.match(services.get(full + '.bundle-state').conflict, /重启/)
})

test('group guard infers its bundle name from its Loader row id', async () => {
  const parent = { data: [group(usage, usageIds)] }
  const services = new Map()
  const ctx = {
    fiber: { entry: { options: { id: usage + '-bundle-guard' }, parent } },
    logger: { warn() {} },
    effect: body => body(),
    on() {},
    get: () => undefined,
    provide(key, value) {
      services.set(key, value)
      return () => services.delete(key)
    },
  }

  await apply(ctx, [])

  assert.equal(services.get(usage + '.bundle-allowed'), true)
  assert.equal(services.get(usage + '.bundle-state').conflict, undefined)
})
