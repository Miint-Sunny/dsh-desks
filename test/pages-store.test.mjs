/** 网页发布的存储：建页面、加版、列表排序、损坏 meta、回收目录、原子写。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { createPagesStore, parseMeta, slugOfTitle, TRASH_MAX_AGE_DAYS } from '../lib/pages-store.js'

const assets = { scripts: 1, styles: 0, images: 2 }
const dirOf = () => mkdtempSync(join(tmpdir(), 'dwb-pages-store-'))

test('新页面在删除、回收过期和重启后也保留原页面的编号', async t => {
  const dir = dirOf()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  t.mock.method(Math, 'random', () => 0)
  const input = { title: 'Sales', sessionId: 's', path: 'a.html', html: '<p>A</p>', assets }
  const first = createPagesStore(dir)
  const { meta } = await first.createPage(input)
  assert.equal(await first.deletePage(meta.id, { now: 1 }), true)
  assert.equal(await first.purgeTrash({ now: Date.now() }), 1)
  const next = await createPagesStore(dir).createPage({ ...input, html: '<p>B</p>' })
  assert.notEqual(next.meta.id, meta.id)
  assert.equal(next.meta.versions[0].n, 1)
})

for (const state of ['live', 'trash', 'expired']) {
  test(`旧库升级后保留已经分配的页面编号（${state}）`, async t => {
    const dir = dirOf()
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    t.mock.method(Math, 'random', () => 0)
    const id = 'sales-1000'
    const source = { sessionId: 's', path: 'a.html' }
    const stored = state === 'live' ? join(dir, id) : join(dir, '.trash', id + '-1')
    mkdirSync(stored, { recursive: true })
    writeFileSync(join(stored, 'v1.html'), 'A')
    writeFileSync(join(stored, 'meta.json'), JSON.stringify({
      id, title: 'Sales', source, createdAt: 0, updatedAt: 0,
      versions: [{ n: 1, createdAt: 0, size: 1, assets }],
    }))
    const store = createPagesStore(dir)
    if (state === 'live') assert.equal(await store.deletePage(id, { now: 1 }), true)
    if (state !== 'trash') assert.equal(await store.purgeTrash({ now: Date.now() }), 1)
    const next = await createPagesStore(dir).createPage({ ...source, title: 'Sales', html: 'B', assets })
    assert.notEqual(next.meta.id, id)
    if (state === 'trash') {
      assert.equal(await store.restorePage(id), true)
      assert.equal((await store.readVersion(id, 1))?.html, 'A')
    }
  })
}

test('同一标题的四位编号全部已占用时，发布明确报错', async t => {
  const dir = dirOf()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (let n = 1000; n <= 9999; n++) writeFileSync(join(dir, 'sales-' + n), '')
  let draws = 0
  t.mock.method(Math, 'random', () => {
    if (++draws > 9000) throw new Error('编号搜索没有结束')
    return 0
  })
  await assert.rejects(createPagesStore(dir).createPage({ title: 'Sales', sessionId: 's', path: 'b.html', html: 'B', assets }),
    error => error.code === 'page-ids-exhausted' && /Sales|sales/.test(error.message))
})

test('删除时回收目录的时间和首选四位后缀都撞名，已有记录仍保留', async t => {
  const dir = dirOf()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createPagesStore(dir)
  const { meta } = await store.createPage({ title: 'Sales', sessionId: 's', path: 'a.html', html: 'A', assets })
  const trash = join(dir, '.trash')
  const name = meta.id + '-1234567890000'
  mkdirSync(join(trash, name), { recursive: true })
  mkdirSync(join(trash, name + '-1000'))
  let draws = 0
  t.mock.method(Math, 'random', () => {
    if (++draws > 9000) throw new Error('回收目录名称搜索没有结束')
    return 0
  })
  assert.equal(await store.deletePage(meta.id, { now: 1234567890000 }), true)
  const saved = readdirSync(trash)
  assert.equal(saved.length, 3)
  assert.ok(saved.includes(name) && saved.includes(name + '-1000'))
})

test('slug：ASCII 转小写分段，纯中文退回 page，去尾连字符', () => {
  assert.equal(slugOfTitle('Sales Report'), 'sales-report')
  assert.equal(slugOfTitle('销售看板'), 'page')
  assert.equal(slugOfTitle('--API 文档 v2--'), 'api-v2')
  assert.equal(slugOfTitle('a'.repeat(40)).length, 24)
})

test('createPage/addVersion：id 是 slug 加 4 位数字，版本号递增，来源换成最新文件', async () => {
  const dir = dirOf()
  try {
    const store = createPagesStore(dir)
    const { meta } = await store.createPage({ title: 'Sales Report', sessionId: 's1', path: 'out/index.html', html: '<p>1</p>', assets, now: 1000 })
    assert.match(meta.id, /^sales-report-\d{4}$/)
    assert.equal(meta.versions.length, 1)
    assert.equal(meta.versions[0].n, 1)
    assert.equal(meta.versions[0].size, '<p>1</p>'.length)
    assert.equal(readFileSync(join(dir, meta.id, 'v1.html'), 'utf8'), '<p>1</p>')

    // 升级前的来源记录随旧版保留，续版、删除和恢复后仍可读取。
    const sourceRevision = { root: '/workspace', source: meta.source, files: [{ path: meta.source.path, hash: 'a'.repeat(64) }] }
    meta.versions[0].sourceRevision = sourceRevision
    writeFileSync(join(dir, meta.id, 'meta.json'), JSON.stringify(meta))
    const second = await store.addVersion(meta.id, { sessionId: 's1', path: 'out/index.html', html: '<p>22</p>', assets, now: 2000 })
    assert.equal(second.meta.versions.length, 2)
    assert.equal(second.meta.versions[1].n, 2)
    assert.equal(second.meta.updatedAt, 2000)
    assert.equal(second.meta.source.path, 'out/index.html')

    // 换一个来源文件再加版：meta 的 source 跟着换
    const third = await store.addVersion(meta.id, { sessionId: 's2', path: 'other.html', html: '<p>3</p>', assets, now: 3000 })
    assert.equal(third.meta.source.sessionId, 's2')
    assert.equal(third.meta.source.path, 'other.html')
    assert.equal(existsSync(join(dir, meta.id, 'v3.html')), true)
    await store.deletePage(meta.id)
    assert.ok(await store.restorePage(meta.id))
    assert.deepEqual((await store.readVersion(meta.id, 1)).meta.versions[0].sourceRevision, sourceRevision)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('重名标题不冲突：两个「销售看板」各自成页', async () => {
  const dir = dirOf()
  try {
    const store = createPagesStore(dir)
    const a = await store.createPage({ title: '销售看板', sessionId: 's', path: 'a.html', html: 'a', assets, now: 1 })
    const b = await store.createPage({ title: '销售看板', sessionId: 's', path: 'b.html', html: 'b', assets, now: 2 })
    assert.notEqual(a.meta.id, b.meta.id)
    assert.match(a.meta.id, /^page-\d{4}$/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('listPages：最近更新在前，带目录绝对路径；空目录答空列表', async () => {
  const dir = dirOf()
  try {
    const store = createPagesStore(dir)
    assert.deepEqual(await store.listPages(), { pages: [] })
    const a = await store.createPage({ title: 'A', sessionId: 's', path: 'a.html', html: 'a', assets, now: 1000 })
    const b = await store.createPage({ title: 'B', sessionId: 's', path: 'b.html', html: 'b', assets, now: 2000 })
    await store.addVersion(a.meta.id, { sessionId: 's', path: 'a.html', html: 'a2', assets, now: 3000 })
    const { pages } = await store.listPages()
    assert.deepEqual(pages.map(page => page.id), [a.meta.id, b.meta.id])
    assert.equal(pages[0].dir, join(dir, a.meta.id))
    assert.equal(pages[0].corrupt, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readVersion：读得到 HTML 和 meta；页面、版本、id 不存在都答 undefined', async () => {
  const dir = dirOf()
  try {
    const store = createPagesStore(dir)
    const { meta } = await store.createPage({ title: 'A', sessionId: 's', path: 'a.html', html: 'one', assets, now: 1 })
    await store.addVersion(meta.id, { sessionId: 's', path: 'a.html', html: 'two', assets, now: 2 })
    assert.equal((await store.readVersion(meta.id, 2))?.html, 'two')
    assert.equal((await store.readVersion(meta.id, 1))?.html, 'one')
    assert.equal(await store.readVersion(meta.id, 3), undefined)
    assert.equal(await store.readVersion('gone-1234', 1), undefined)
    assert.equal(await store.readVersion('../escape', 1), undefined)
    assert.equal(await store.readVersion('a!b', 1), undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('meta 损坏：那个页面列为 corrupt 排最后，别的页面不受影响，也不被覆盖', async () => {
  const dir = dirOf()
  try {
    const store = createPagesStore(dir)
    const good = await store.createPage({ title: 'Good', sessionId: 's', path: 'g.html', html: 'g', assets, now: 1000 })
    const bad = await store.createPage({ title: 'Bad', sessionId: 's', path: 'b.html', html: 'b', assets, now: 9000 })
    writeFileSync(join(dir, bad.meta.id, 'meta.json'), '{nope')
    const { pages } = await store.listPages()
    assert.equal(pages.length, 2)
    assert.equal(pages[0].id, good.meta.id)
    assert.equal(pages[0].corrupt, false)
    assert.equal(pages[1].id, bad.meta.id)
    assert.equal(pages[1].corrupt, true)
    assert.equal(typeof pages[1].updatedAt, 'number')
    // 损坏的文件没被重写，加版报错
    assert.equal(readFileSync(join(dir, bad.meta.id, 'meta.json'), 'utf8'), '{nope')
    await assert.rejects(store.addVersion(bad.meta.id, { sessionId: 's', path: 'b.html', html: 'x', assets, now: 1 }), error => {
      assert.equal(error.key, 'page-corrupt')
      assert.equal(error.message, `页面 ${bad.meta.id} 的记录已损坏，无法添加版本。请省略页面 ID 重新发布。已有同来源的可用页面时将添加新版本，否则新建页面。`)
      return true
    })
    assert.equal(await store.readVersion(bad.meta.id, 1), undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('delete/restore：挪进回收目录不真删，恢复回来还能读；30 天后清掉', async () => {
  const dir = dirOf()
  try {
    const store = createPagesStore(dir)
    const { meta } = await store.createPage({ title: 'A', sessionId: 's', path: 'a.html', html: 'one', assets, now: 1000 })
    assert.equal(await store.deletePage(meta.id, { now: 5000 }), true)
    assert.equal(existsSync(join(dir, meta.id)), false)
    const trashed = readdirSync(join(dir, '.trash'))
    assert.equal(trashed.length, 1)
    assert.ok(trashed[0].startsWith(`${meta.id}-5000`), trashed[0])
    // list 里没有了；readVersion 没有了
    assert.deepEqual((await store.listPages()).pages.map(page => page.id), [])
    assert.equal(await store.readVersion(meta.id, 1), undefined)
    // 再删一次：不存在了
    assert.equal(await store.deletePage(meta.id, { now: 5001 }), false)
    // 恢复
    assert.equal(await store.restorePage(meta.id), true)
    assert.equal((await store.readVersion(meta.id, 1))?.html, 'one')
    assert.equal(readdirSync(join(dir, '.trash')).length, 0)
    assert.equal(await store.restorePage(meta.id), false)

    // 回收过期清理：再删一个，把回收目录的时间拨到 31 天前
    assert.equal(await store.deletePage(meta.id, { now: 10000 }), true)
    assert.equal(await store.purgeTrash({ now: 10000 }), 0)
    assert.equal(await store.purgeTrash({ now: 10000 + (TRASH_MAX_AGE_DAYS + 1) * 24 * 60 * 60 * 1000 }), 1)
    assert.equal(readdirSync(join(dir, '.trash')).length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('restore 撞上同名页面抛错；写入是原子改名的（目录里没有残留 .tmp）', async () => {
  const dir = dirOf()
  try {
    const store = createPagesStore(dir)
    const a = await store.createPage({ title: 'A', sessionId: 's', path: 'a.html', html: 'a', assets, now: 1 })
    await store.deletePage(a.meta.id, { now: 2000 })
    // 手动占住同一个 id：恢复要抛错，不覆盖
    mkdirSync(join(dir, a.meta.id))
    await assert.rejects(store.restorePage(a.meta.id), /已存在/)
    rmSync(join(dir, a.meta.id), { recursive: true, force: true })
    assert.equal(await store.restorePage(a.meta.id), true)
    // 原子写：临时文件都改名了，目录里只有 meta.json 和 v*.html
    const files = readdirSync(join(dir, a.meta.id)).sort()
    assert.deepEqual(files.filter(name => !/^v\d+\.html$/.test(name)), ['meta.json'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('parseMeta：形状不对抛错（坏 id、缺 source、空版本清单）', () => {
  const good = { id: 'page-1234', title: 'T', createdAt: 1, updatedAt: 1, source: { sessionId: 's', path: 'p' }, versions: [{ n: 1, createdAt: 1, size: 1, assets }] }
  assert.equal(parseMeta(good), good)
  for (const bad of [
    { ...good, id: '../escape' },
    { ...good, title: '' },
    { ...good, source: { sessionId: 1, path: 'p' } },
    { ...good, versions: [] },
    { ...good, versions: [{ n: 0, createdAt: 1, size: 1, assets }] },
    null,
  ]) {
    assert.throws(() => parseMeta(bad))
  }
})

test('TW-004 restoring a page cannot consume a different page with its ID as a prefix', async t => {
  const dir = dirOf(); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createPagesStore(dir)
  const first = await store.createPage({ title: 'page', sessionId: 's', path: 'a.html', html: 'first', assets, now: 1 })
  const second = await store.createPage({ title: first.meta.id, sessionId: 's', path: 'b.html', html: 'second', assets, now: 1 })
  assert.ok(second.meta.id.startsWith(first.meta.id + '-'))
  await store.deletePage(first.meta.id, { now: 100 })
  await store.deletePage(second.meta.id, { now: 100 })
  assert.equal(await store.restorePage(first.meta.id), true)
  assert.equal((await store.readVersion(first.meta.id, 1)).html, 'first')
  assert.equal((await store.readVersion(first.meta.id, 1)).meta.id, first.meta.id)
  assert.equal(await store.restorePage(second.meta.id), true)
  assert.equal((await store.readVersion(second.meta.id, 1)).html, 'second')
  assert.deepEqual(readdirSync(join(dir, '.trash')), [])
})

test('TW-004 a corrupt trash candidate is preserved rather than restored under an unverified ID', async t => {
  const dir = dirOf(); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createPagesStore(dir)
  const { meta } = await store.createPage({ title: 'page', sessionId: 's', path: 'a.html', html: 'fixture', assets, now: 1 })
  await store.deletePage(meta.id, { now: 100 })
  const trash = join(dir, '.trash', `${meta.id}-100`)
  writeFileSync(join(trash, 'meta.json'), '{broken')
  assert.equal(await store.restorePage(meta.id), false)
  assert.equal(readFileSync(join(trash, 'v1.html'), 'utf8'), 'fixture')
  assert.equal(existsSync(join(dir, meta.id)), false)
})

test('仅以页面编号命名的旧回收目录不能按尾号判过期', async t => {
  const { renameSync } = await import('node:fs')
  const dir = dirOf()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createPagesStore(dir)
  const { meta } = await store.createPage({ title: 'Report', sessionId: 's', path: 'a', html: 'x', assets })
  await store.deletePage(meta.id, { now: 1 })
  renameSync(join(dir, '.trash', meta.id + '-1'), join(dir, '.trash', meta.id))
  const fresh = createPagesStore(dir)
  assert.equal(await fresh.purgeTrash({ now: Date.now() }), 0)
  assert.ok(await fresh.restorePage(meta.id))
})

test('加版元数据写失败不留下可读正文，孤立文件也不公开', async t => {
  const dir = dirOf()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createPagesStore(dir)
  const input = { title: 'a', sessionId: 's', path: 'a.html', html: 'one', assets }
  const { meta } = await store.createPage(input)
  const orphan = join(dir, meta.id, 'v2.html')
  // 正文写入之后、替换元数据之前，在元数据的位置放一个目录，替换必然失败。
  const file = join(dir, meta.id, 'meta.json'), kept = readFileSync(file)
  let written
  const blocked = { ...assets, toJSON() { written = existsSync(orphan); rmSync(file); mkdirSync(file); return assets } }
  await assert.rejects(store.addVersion(meta.id, { ...input, html: 'two', assets: blocked }))
  assert.equal(written, true, '失败时正文已经写入')
  rmSync(file, { recursive: true })
  writeFileSync(file, kept)
  assert.equal(await store.readVersion(meta.id, 2), undefined)
  assert.equal(existsSync(orphan), false)
  writeFileSync(orphan, 'orphan')
  assert.equal(await store.readVersion(meta.id, 2), undefined)
  await store.addVersion(meta.id, { ...input, html: 'second' })
  assert.equal((await store.readVersion(meta.id, 2)).html, 'second')
})

test('同一来源同时发布几次只建一个页面，版本依次递增', async t => {
  const dir = dirOf()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createPagesStore(dir)
  const save = html => store.savePage({ title: 'A', sessionId: 's', path: 'a.html', html, assets }, page => page.source.path === 'a.html')
  const results = await Promise.all(['one', 'two', 'three'].map(save))
  assert.equal(new Set(results.map(({ meta }) => meta.id)).size, 1)
  const { pages } = await store.listPages()
  assert.deepEqual(pages.map(page => page.versions.map(version => version.n)), [[1, 2, 3]])
  for (const [i, html] of ['one', 'two', 'three'].entries()) assert.equal((await store.readVersion(pages[0].id, i + 1)).html, html)
})

test('写入大页面期间主线程仍可处理其他任务，写完之前列表中没有这个页面', async t => {
  const dir = dirOf()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createPagesStore(dir), html = Buffer.alloc(24 * 1024 * 1024, '<p>text</p>\n')
  let done = false, turns = 0
  const created = store.createPage({ title: 'big', sessionId: 's', path: 'a.html', html, assets }).finally(() => { done = true })
  const seen = []
  while (!done) {
    const { pages } = await store.listPages()
    seen.push(...pages)
    turns++
    await setImmediate()
  }
  const { meta } = await created
  assert.ok(turns > 3, `写入期间只执行了 ${turns} 次其他任务`)
  // 登记信息最后写入，列表看到页面时正文已经完整。
  for (const page of seen) assert.equal(page.versions[0].size, html.length)
  assert.equal(meta.versions[0].size, html.length)
  assert.ok((await store.readVersion(meta.id, 1, { encoding: null })).html.equals(html))
  assert.equal((await store.readVersion(meta.id, 1)).html, html.toString())
})

test('删除、恢复和加版按调用的先后执行', async t => {
  const dir = dirOf()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createPagesStore(dir), input = { title: 'A', sessionId: 's', path: 'a.html', html: 'one', assets }
  const { meta } = await store.createPage(input)
  const [removed, again, restored, added] = await Promise.all([
    store.deletePage(meta.id), store.deletePage(meta.id), store.restorePage(meta.id), store.addVersion(meta.id, { ...input, html: 'two' }),
  ])
  assert.deepEqual([removed, again, restored, added.meta.versions.length], [true, false, true, 2])
  await store.settled()
  assert.deepEqual((await store.listPages()).pages.map(page => page.id), [meta.id])
})

test('同一目录的两个存储实例同时加版，版本号不重复，正文都保留', async t => {
  const dir = dirOf()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  // 重新启用插件后，旧实例可能还有没写完的发布。
  const [before, after] = [createPagesStore(dir), createPagesStore(dir)]
  const input = { title: 'A', sessionId: 's', path: 'a.html', html: 'one', assets }
  const { meta } = await before.createPage(input)
  const added = await Promise.all([before.addVersion(meta.id, { ...input, html: 'old' }), after.addVersion(meta.id, { ...input, html: 'new' })])
  assert.deepEqual(added.map(result => result.meta.versions.at(-1).n), [2, 3])
  for (const [n, html] of [[1, 'one'], [2, 'old'], [3, 'new']]) assert.equal((await after.readVersion(meta.id, n)).html, html)
})

test('写入期间取消发布，不留下页面、版本和正文；之后可以正常发布', async t => {
  // 依次在开始写入、替换正文和替换登记信息之前取消。
  for (const stop of [1, 2, 3]) {
    const dir = dirOf()
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const store = createPagesStore(dir), input = { title: 'A', sessionId: 's', path: 'a.html', html: 'one', assets }
    const cancelled = () => { let calls = 0; return { throwIfAborted() { if (++calls >= stop) throw new DOMException('已取消', 'AbortError') } } }
    await assert.rejects(store.createPage({ ...input, signal: cancelled() }), { name: 'AbortError' })
    assert.deepEqual(readdirSync(dir).filter(name => !name.startsWith('.')), [])
    const { meta } = await store.createPage(input)
    const files = () => readdirSync(join(dir, meta.id)).sort()
    await assert.rejects(store.addVersion(meta.id, { ...input, html: 'two', title: 'B', signal: cancelled() }), { name: 'AbortError' })
    assert.deepEqual(files(), ['meta.json', 'v1.html'])
    assert.equal((await store.listPages()).pages[0].title, 'A')
    assert.equal((await store.addVersion(meta.id, { ...input, html: 'two' })).meta.versions.length, 2)
  }
})
