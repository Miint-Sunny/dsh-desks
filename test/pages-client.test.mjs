/** 网页发布客户端的测试：地址编码、相对路径转换、时间/字节写法、过滤、版本元数据这些纯函数，
 * 加 applyPages 的注册/撤销和资源迭代器、列表读取器，以及预览组件换版本时的状态（替身 React，见 react-harness.mjs）。
 *  */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMemoryStorage, loadClient, textOf } from './react-harness.mjs'
import {
  applyPages, createPagesClientStore, pagesAddress, pagesFilterPages, pagesFormatBytes, pagesFormatTime,
  pagesInlineParams, pagesLatestVersion, pagesMergeBlocked, pagesShouldOfferPublish, pagesVersionFile,
  parsePagesAddress, pagesErrorText,
} from '../src/client/pages.js'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { MAX_HTML_BYTES, readWorkspaceAsset, readWorkspaceHtml } from '../lib/pages-read.js'
import { publishHtml } from '../lib/pages-publish.js'
import { createPagesStore } from '../lib/pages-store.js'
import { applyPagesRoutes } from '../lib/pages-routes.js'
import { tempDir } from './helpers/temp-dir.mjs'

// ---------- 地址 ----------

test('地址：页面 id 和版本编码进去读得回来；? 参数不算', () => {
  assert.equal(pagesAddress('sales-1234', 2), 'dsh-resource://wbpages/page/sales-1234/2')
  assert.deepEqual(parsePagesAddress(pagesAddress('sales-1234', 2)), { pageId: 'sales-1234', version: 2 })
  assert.deepEqual(parsePagesAddress('dsh-resource://wbpages/page/a%2Fb/5?x=1'), { pageId: 'a/b', version: 5 })
})

test('地址：别的协议、坏版本、空 id 都不认', () => {
  for (const bad of [
    'dsh-resource://wbunused/session/s1',
    'dsh-resource://wbpages/other/x/1',
    'dsh-resource://wbpages/page/x/0',
    'dsh-resource://wbpages/page/x/-1',
    'dsh-resource://wbpages/page//2',
    'dsh-resource://wbpages/page/x/',
    'dsh-resource://wbpages/page/%/2',
    undefined,
    42,
  ]) {
    assert.equal(parsePagesAddress(bad), undefined, String(bad))
  }
})

// ---------- 文件预览的「发布为页面」要不要出现 ----------

test('发布入口：只在工作区里的 .html/.htm 上出现，返回 posix 相对路径', () => {
  assert.equal(pagesShouldOfferPublish('/w/x/index.html', '/w/x'), 'index.html')
  assert.equal(pagesShouldOfferPublish('/w/x/web/REPORT.HTML', '/w/x'), 'web/REPORT.HTML')
  assert.equal(pagesShouldOfferPublish('/w/x/a.htm', '/w/x'), 'a.htm')
  assert.equal(pagesShouldOfferPublish('/w/x/./sub/../a.html', '/w/x'), 'a.html')
  // Windows 写法也吃得下
  assert.equal(pagesShouldOfferPublish('C:\\w\\x\\a.html', 'C:\\w\\x'), 'a.html')
})

test('发布入口：工作区外、别的扩展名、绝对路径参数缺失都不出现', () => {
  assert.equal(pagesShouldOfferPublish('/w/other/a.html', '/w/x'), undefined)
  assert.equal(pagesShouldOfferPublish('/w/x/../../escape.html', '/w/x'), undefined)
  assert.equal(pagesShouldOfferPublish('/w/x/a.md', '/w/x'), undefined)
  assert.equal(pagesShouldOfferPublish('/w/x/html', '/w/x'), undefined)
  assert.equal(pagesShouldOfferPublish(undefined, '/w/x'), undefined)
  assert.equal(pagesShouldOfferPublish('/w/x/a.html', undefined), undefined)
  assert.equal(pagesShouldOfferPublish('/w/x/a.html', ''), undefined)
})

// ---------- 写法 ----------

test('字节数：字节、KB、MiB，和宿主端一个写法', () => {
  assert.equal(pagesFormatBytes(512), '512 字节')
  assert.equal(pagesFormatBytes(182 * 1024), '182 KB')
  assert.equal(pagesFormatBytes(4 * 1024 * 1024), '4 MiB')
  assert.equal(pagesFormatBytes(6.2 * 1024 * 1024), '6.2 MiB')
  assert.equal(pagesFormatBytes(-1), '0 KB')
})

test('时间：刚刚、HH:mm、昨天、M 月 D 日、带年份', () => {
  const now = new Date('2026-11-06T21:05:00').getTime()
  assert.equal(pagesFormatTime(now - 30 * 1000, now), '刚刚')
  assert.equal(pagesFormatTime(new Date('2026-11-06T08:03:00').getTime(), now), '08:03')
  assert.equal(pagesFormatTime(new Date('2026-11-05T23:00:00').getTime(), now), '昨天')
  assert.equal(pagesFormatTime(new Date('2026-10-31T10:00:00').getTime(), now), '10 月 31 日')
  assert.equal(pagesFormatTime(new Date('2025-12-30T10:00:00').getTime(), now), '2025 年 12 月 30 日')
})

test('内联参数：计数求和判断有没有；版本文件路径拼对', () => {
  assert.deepEqual(pagesInlineParams({ scripts: 2, styles: 1, images: 3 }), { any: true, scripts: 2, styles: 1, images: 3 })
  assert.deepEqual(pagesInlineParams(undefined), { any: false, scripts: 0, styles: 0, images: 0 })
  assert.equal(pagesVersionFile('/data/pages/a-1', 3), '/data/pages/a-1/v3.html')
  assert.equal(pagesVersionFile('/data/pages/a-1/', 3), '/data/pages/a-1/v3.html')
  assert.equal(pagesVersionFile(undefined, 3), undefined)
})

test('最新版本和过滤：列表条目的最后一版；标题不分大小写过滤', () => {
  const page = { id: 'a-1', title: '销售看板', versions: [{ n: 1 }, { n: 2 }] }
  assert.equal(pagesLatestVersion(page).n, 2)
  assert.equal(pagesLatestVersion({}), undefined)
  const pages = [page, { id: 'b-1', title: 'API 文档', versions: [{ n: 1 }] }]
  assert.equal(pagesFilterPages(pages, '销售').length, 1)
  assert.equal(pagesFilterPages(pages, 'api').length, 1)
  assert.equal(pagesFilterPages(pages, '  ').length, 2)
  assert.equal(pagesFilterPages(pages, '没有').length, 0)
})

test('被拦地址去重', () => {
  const first = pagesMergeBlocked([], 'https://a.example/1')
  assert.deepEqual(first, ['https://a.example/1'])
  assert.equal(pagesMergeBlocked(first, 'https://a.example/1'), first)
  assert.deepEqual(pagesMergeBlocked(first, 'https://a.example/2'), ['https://a.example/1', 'https://a.example/2'])
})

// ---------- 列表读取器 ----------

test('列表读取器：load 读 list 接口，失败保留上一份；订阅者收到通知', async () => {
  const store = createPagesClientStore()
  assert.equal(store.get().status, 'loading')
  const pages = [{ id: 'a-1', title: 'A', corrupt: false }]
  let notified = 0
  const unsubscribe = store.subscribe(() => { notified += 1 })
  const okFetch = async () => ({ ok: true, json: async () => ({ pages }) })
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = okFetch
    await store.load()
    assert.equal(store.get().status, 'ready')
    assert.deepEqual(store.get().pages, pages)
    assert.equal(notified, 1)
    // 读了失败：状态还是 ready，内容保留
    globalThis.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) })
    await store.load()
    assert.equal(store.get().status, 'ready')
    assert.deepEqual(store.get().pages, pages)
    assert.equal(notified, 1)
    // 一直失败且从未成功：status 变 error
    const fresh = createPagesClientStore()
    globalThis.fetch = async () => { throw new Error('offline') }
    await fresh.load()
    assert.equal(fresh.get().status, 'error')
  } finally {
    globalThis.fetch = originalFetch
    unsubscribe()
  }
})

// ---------- applyPages 的注册与撤销 ----------

/** 照 split-client 的写法造一个假 ctx。 */
function fakeCtx() {
  const log = { resources: [], tabs: [], slotNames: [], slotDefs: [], disposers: 0, opened: [] }
  const ctx = {
    effect(fn) { const dispose = fn(); return () => { log.disposers += 1; dispose() } },
    resources: { register(def) { log.resources.push(def); return () => { log.resources.pop() } } },
    sidebarRightTabs: { register(def) { log.tabs.push(def); return () => { log.tabs.pop() } } },
    slots: {
      inject(name, factory) {
        log.slotNames.push(name)
        return factory()
      },
      register(def) { log.slotDefs.push(def); return () => {} },
    },
    sessions: { list: { getSnapshot: () => ({ byId: {} }) } },
    layout: { selectPanel() { log.selectPanel = true } },
    sidebarRight: { mounted: { getSnapshot: () => 's' }, openResource: (address) => { log.opened.push(address) } },
    remote: { desktopFiles: { open: async () => ({ ok: true }) } },
  }
  return { ctx, log }
}

test('applyPages：注册资源、标签类型、标签内容、面板按钮、面板页、工具行、文件预览按钮，撤销全撤', () => {
  const { ctx, log } = fakeCtx()
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ pages: [] }) })
  try {
    const dispose = applyPages({ ctx, store: {}, t: key => key })
    try {
      assert.equal(log.resources.length, 1)
      assert.equal(log.resources[0].protocol, 'wbpages')
      assert.equal(log.tabs.length, 1)
      assert.equal(log.tabs[0].id, 'dsh-workbench/pages')
      assert.equal(log.tabs[0].kind, 'wbpages')
      assert.equal(log.tabs[0].canOpen(pagesAddress('a-1', 2)), true)
      assert.equal(log.tabs[0].canOpen('dsh-resource://file/session/s1/x.html'), false)
      // 标题回退到词典的「页面」，不写死
      assert.equal(log.tabs[0].title('dsh-resource://wbpages/page/missing-1/1'), 'pages.tab.fallback')
      assert.deepEqual(log.slotNames, [
        'sidebar.right.pane.tab',
        'sidebar.panellist',
        'main',
        'tool.call.toolview',
        'sidebar.right.tab.document.actions',
      ])
      const keys = log.slotDefs.map(def => def.key ?? def.id)
      assert.ok(keys.includes('dsh-workbench/pages'))
      assert.ok(keys.includes('dsh-workbench-pages'))
      assert.ok(keys.includes('publish_page'))
      // 面板按钮的 order 照任务单 21，label 走词典
      const panellist = log.slotDefs.find(def => def.name === 'sidebar.panellist')
      assert.equal(panellist.order, 21)
      assert.equal(panellist.label(), 'pages.panel')
    } finally {
      dispose()
    }
    assert.equal(log.disposers, 7)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('资源的 open：给一帧 { address }，坏地址抛错，信号中止后结束', async () => {
  const { ctx, log } = fakeCtx()
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ pages: [] }) })
  try {
    const dispose = applyPages({ ctx, store: {}, t: key => key })
    try {
      const provider = log.resources[0]
      const controller = new AbortController()
      const stream = provider.open(pagesAddress('a-1', 2), { signal: controller.signal })
      const first = await stream.next()
      assert.equal(first.done, false)
      assert.equal(first.value.ok, true)
      assert.equal(first.value.value.address, pagesAddress('a-1', 2))
      controller.abort()
      const after = await stream.next()
      assert.equal(after.done, true)
      await assert.rejects(provider.open('dsh-resource://wbpages/page//1', { signal: new AbortController().signal }).next(), /地址无效/)
    } finally {
      dispose()
    }
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('pagesMergeBlocked：页面能直接 postMessage，所以只收字符串、最多 20 条、每条最长 300 个字符', () => {
  assert.deepEqual(pagesMergeBlocked([], 42), [])
  assert.deepEqual(pagesMergeBlocked([], ''), [])
  assert.deepEqual(pagesMergeBlocked([], { x: 1 }), [])
  const long = `https://a.example/${'x'.repeat(1000)}`
  const clipped = pagesMergeBlocked([], long)
  assert.equal(clipped.length, 1)
  assert.equal(clipped[0].length, 300)
  let known = []
  for (let i = 0; i < 100; i += 1) known = pagesMergeBlocked(known, `https://a.example/${i}`)
  assert.equal(known.length, 20)
  // 满了以后不再变，也不重新分配
  assert.equal(pagesMergeBlocked(known, 'https://new.example/'), known)
  const started = Date.now()
  let flood = []
  for (let i = 0; i < 80000; i += 1) flood = pagesMergeBlocked(flood, `u${i}`)
  assert.ok(Date.now() - started < 500)
})

// ---------- 预览组件（替身 React 里跑构建好的 lib/client.js） ----------

/** 打开一个有两版的页面的预览：v 版内容是 `<html>v{n}</html>`；copy 为 false 时「复制 HTML」读不到。 */
async function openPreview(t, {
  copy = true, onLoad, onDeleted, html = n => `<html>v${n}</html>`,
  browser = { localStorage: createMemoryStorage() },
  wait, URLClass, postAction = async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }),
} = {}) {
  const fetch = async (url, init) => {
    if (init?.method === 'POST') return postAction(url, init)
    const version = Number(new URL(String(url), 'http://host/').searchParams.get('v'))
    // 组件开始拉某一版时同步调用：测试在这一刻插入旧预览框的上报。
    onLoad?.(version)
    // 测试可以把某一版的回答压住，等别的版本先回来。
    await wait?.(version)
    if (!copy && fetch.loaded.has(version)) return new Response('', { status: 500 })
    fetch.loaded.add(version)
    return new Response(html(version), { status: 200 })
  }
  fetch.loaded = new Set()
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { fetch, globalThis: browser, ...(URLClass ? { URL: URLClass } : {}) })
  client.set('pagesT', (key, params) => (params === undefined ? key : `${key} ${JSON.stringify(params)}`))
  const page = { id: 'sales-1234', title: 'Sales', dir: '/pages/sales-1234', versions: [{ n: 1, createdAt: 1, assets: [] }, { n: 2, createdAt: 2, assets: [] }] }
  const react = client.react
  react.mount(react.React.createElement(client.get('PagesPreview'), { page, version: 1, onDeleted }))
  t.after(() => react.unmount())
  await react.settle()
  return {
    react,
    async choose(n) {
      react.fire(react.one(node => node.type === 'select', '版本下拉'), 'onChange', { target: { value: String(n) } })
      await react.settle()
    },
    /** 预览框里的页面报告一个被 CSP 拦下的地址。 */
    async block(url) {
      const frame = react.one(node => node.type === 'iframe', '预览框')
      client.window.dispatchEvent({ type: 'message', source: frame.contentWindow, data: { type: 'dwb-csp', blocked: url } })
      await react.settle()
    },
    async click(text) {
      react.fire(react.one(node => node.type === 'button' && textOf(node) === text, `「${text}」按钮`), 'onClick')
      await react.settle()
    },
    frame: () => react.one(node => node.type === 'iframe', '预览框'),
    /** 指定的预览框立刻报一条拦截（不等渲染）。 */
    post(frame, url) {
      client.window.dispatchEvent({ type: 'message', source: frame.contentWindow, data: { type: 'dwb-csp', blocked: url } })
    },
    banner: () => react.all(node => node.props.className === 'dwb-pg-blocked').map(textOf),
    scriptsBar: () => react.all(node => node.props.className === 'dwb-pg-scripts').map(textOf),
    errors: () => react.all(node => node.props.className === 'dwb-pg-error').map(textOf),
  }
}

test('预览工具栏只在下拉选项中显示版本和时间，切换后保留版本的无障碍名称', async t => {
  const ui = await openPreview(t)
  await ui.choose(2)
  const toolbar = ui.react.one(node => node.props.className === 'dwb-pg-tool')
  const select = ui.react.one(node => node.type === 'select')
  assert.equal(select.props.value, '2')
  assert.match(select.props['aria-label'], /pages\.version\b.*2/)
  assert.match(textOf(select), /pages\.versionOption.*"time"/)
  assert.doesNotMatch(textOf(toolbar), /pages\.version\b/)
})

test('C-005 换版本后，上一版的拦截提示和操作报错都不留下', async (t) => {
  const ui = await openPreview(t, { copy: false })
  await ui.block('https://cdn.example/a.js')
  await ui.click('pages.tab.copy')
  assert.equal(ui.banner().length, 1)
  assert.deepEqual(ui.errors(), ['pages.tab.copyFailed'])
  await ui.choose(2)
  assert.deepEqual(ui.banner(), [])
  assert.deepEqual(ui.errors(), [])
})

test('C-005 上一版点过「知道了」，新版本被拦截时照样提示', async (t) => {
  const ui = await openPreview(t)
  await ui.block('https://cdn.example/a.js')
  await ui.click('pages.tab.blockedClose')
  assert.deepEqual(ui.banner(), [])
  await ui.choose(2)
  await ui.block('https://cdn.example/b.js')
  assert.equal(ui.banner().length, 1)
  assert.match(ui.banner()[0], /b\.js/)
})

test('C-005 删除和撤销遇网络错误时显示可重试的错误', async t => {
  const deleted = await openPreview(t, { postAction: async () => { throw new Error('offline') } })
  await deleted.click('pages.tab.delete')
  assert.deepEqual(deleted.errors(), ['pages.networkError'])

  let posts = 0
  const restored = await openPreview(t, { postAction: async () => {
    posts++
    if (posts === 1) return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
    throw new Error('offline')
  } })
  await restored.click('pages.tab.delete')
  await restored.click('pages.tab.undo')
  assert.deepEqual(restored.errors(), ['pages.tab.undoFailed'])
})

test('C-007 发布入口：Windows 路径不分大小写，盘符根、UNC 和 / 做工作区根也认', () => {
  assert.equal(pagesShouldOfferPublish('c:\\work\\index.html', 'C:\\Work'), 'index.html')
  assert.equal(pagesShouldOfferPublish('C:\\Work\\Site\\A.html', 'c:/work'), 'Site/A.html')
  assert.equal(pagesShouldOfferPublish('C:\\index.html', 'C:\\'), 'index.html')
  assert.equal(pagesShouldOfferPublish('C:\\sub\\a.htm', 'C:/'), 'sub/a.htm')
  assert.equal(pagesShouldOfferPublish('\\\\Server\\Share\\proj\\a.html', '\\\\server\\share\\proj'), 'a.html')
  assert.equal(pagesShouldOfferPublish('/index.html', '/'), 'index.html')
  // posix 路径照旧逐字比较；只有盘符没有斜杠的不是绝对路径
  assert.equal(pagesShouldOfferPublish('/W/x/a.html', '/w/x'), undefined)
  assert.equal(pagesShouldOfferPublish('C:\\a.html', 'C:'), undefined)
  assert.equal(pagesShouldOfferPublish('D:\\work\\a.html', 'C:\\work'), undefined)
})

test('C-005 换版本的那一刻旧页面又报了一条拦截，新版本不显示它', async (t) => {
  let late
  const ui = await openPreview(t, { onLoad: (version) => { if (version === 2) late?.() } })
  const old = ui.frame()
  late = () => ui.post(old, 'https://cdn.example/late.js')
  await ui.choose(2)
  assert.notEqual(ui.frame(), old, '第 2 版是新的预览框')
  assert.deepEqual(ui.banner(), [])
  // 第 2 版自己的拦截照常提示。
  await ui.block('https://cdn.example/own.js')
  assert.equal(ui.banner().length, 1)
  assert.match(ui.banner()[0], /own\.js/)
})

// ---------- 页面里的脚本默认不运行 ----------

/** 页面有一段仅标记本版已加载的脚本。 */
const SCRIPTED = n => `<html><body>v${n}<script>document.body.dataset.version = '${n}'</script></body></html>`

test('不带脚本的页面不出「运行脚本」，预览框也不给 allow-scripts', async (t) => {
  const ui = await openPreview(t)
  assert.deepEqual(ui.scriptsBar(), [])
  assert.equal(ui.frame().props.sandbox, '')
})

test('带脚本的页面默认不运行；点「运行脚本」后这一版才运行，并记在浏览器存储里', async (t) => {
  const browser = { localStorage: createMemoryStorage() }
  const ui = await openPreview(t, { html: SCRIPTED, browser })
  assert.equal(ui.scriptsBar().length, 1)
  assert.match(ui.scriptsBar()[0], /pages\.tab\.scripts/)
  assert.equal(ui.frame().props.sandbox, '')
  await ui.click('pages.tab.runScripts')
  assert.deepEqual(ui.scriptsBar(), [])
  assert.equal(ui.frame().props.sandbox, 'allow-scripts')
  const reopened = await openPreview(t, { html: SCRIPTED, browser })
  assert.equal(reopened.frame().props.sandbox, 'allow-scripts')
})

test('点过的只算那一版：换到第 2 版要重新点，换回第 1 版直接运行', async (t) => {
  const ui = await openPreview(t, { html: SCRIPTED })
  await ui.click('pages.tab.runScripts')
  await ui.choose(2)
  assert.equal(ui.scriptsBar().length, 1)
  assert.equal(ui.frame().props.sandbox, '')
  await ui.choose(1)
  assert.deepEqual(ui.scriptsBar(), [])
  assert.equal(ui.frame().props.sandbox, 'allow-scripts')
})

test('浏览器存储不能用时，点「运行脚本」只在这次打开里运行', async (t) => {
  const browser = { get localStorage() { throw new Error('storage denied') } }
  const ui = await openPreview(t, { html: SCRIPTED, browser })
  assert.equal(ui.frame().props.sandbox, '')
  await ui.click('pages.tab.runScripts')
  assert.equal(ui.frame().props.sandbox, 'allow-scripts')
  const reopened = await openPreview(t, { html: SCRIPTED, browser })
  assert.equal(reopened.frame().props.sandbox, '')
})

test('预览框里的页面：不运行脚本时没有上报脚本，点「运行脚本」后换成完整的页面', async (t) => {
  const { resolveObjectURL } = await import('node:buffer')
  const { applyPageHardening } = await import('../lib/pages-csp.js')
  const ui = await openPreview(t, { html: n => applyPageHardening(SCRIPTED(n)) })
  const shown = async () => resolveObjectURL(ui.frame().props.src).text()
  assert.doesNotMatch(await shown(), /dwb-csp/)
  await ui.click('pages.tab.runScripts')
  assert.match(await shown(), /dwb-csp/)
  assert.equal(ui.frame().props.sandbox, 'allow-scripts')
})

// ---------- 页面脚本的开关 ----------

test('换了版本以后，上一版晚到的内容不再建预览地址', async (t) => {
  let release
  const held = new Promise(resolve => { release = resolve })
  const made = []
  class CountingURL extends URL {
    static createObjectURL(blob) {
      made.push(blob)
      return URL.createObjectURL(blob)
    }
    static revokeObjectURL(url) { URL.revokeObjectURL(url) }
  }
  const ui = await openPreview(t, { wait: version => (version === 1 ? held : undefined), URLClass: CountingURL })
  await ui.choose(2)
  release()
  await ui.react.settle()
  const shown = await Promise.all(made.map(blob => blob.text()))
  assert.deepEqual(shown.map(text => (text.includes('v1') ? 'v1' : 'v2')), ['v2'])
})

test('新版地址未在本地列表时重读，只打开地址指定版', async t => {
  const versions = [{ n: 1 }]
  const client = loadClient(new URL('../lib/client.js', import.meta.url), {
    fetch: async () => Response.json({ pages: [{ id: 'p', versions }] }),
  })
  const store = client.get('createPagesClientStore')()
  client.set('pagesStore', store)
  client.set('pagesT', key => key)
  const { react } = client
  client.set('PagesPreview', ({ version }) => react.React.createElement('output', { version }))
  await store.load()
  versions.push({ n: 2 })
  react.mount(react.React.createElement(client.get('PagesTabBody'), {
    useTabInfo: () => ({ tab: { contentId: pagesAddress('p', 2) } }),
  }))
  t.after(() => react.unmount())
  await react.settle()
  assert.equal(react.one(n => n.type === 'output').props.version, 2)
})

test('页面列表较早读取最后返回也不能删除新页面', async () => {
  const older = Promise.withResolvers()
  let reads = 0
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { fetch: () => ++reads === 1 ? older.promise : Response.json({ pages: [{ id: 'new' }] }) })
  const store = client.get('createPagesClientStore')()
  const first = store.load()
  await store.load()
  older.resolve(Response.json({ pages: [] }))
  await first
  assert.deepEqual(store.get().pages, [{ id: 'new' }])
})

test('删除成功前离开预览也会刷新一次列表', async t => {
  const pending = Promise.withResolvers()
  let changes = 0
  const ui = await openPreview(t, { postAction: () => pending.promise, onDeleted: () => changes++ })
  await ui.click('pages.tab.delete')
  ui.react.unmount()
  assert.equal(changes, 0)
  pending.resolve(Response.json({ ok: true }))
  await ui.react.settle()
  assert.equal(changes, 1)
})

for (const [label, raw] of [['网关 HTML', '<html>bad gateway</html>'], ['JSON null', 'null']]) {
  test('W2-04 删除和撤销收到 HTTP 200 的' + label + '，显示错误并保留重试入口', async t => {
    const replies = [raw, '{"ok":true}', raw, '{"ok":true}']
    const ui = await openPreview(t, { postAction: async () => new Response(replies.shift()) })
    const click = async name => {
      await ui.react.one(n => n.type === 'button' && textOf(n) === name).props.onClick()
      await ui.react.settle()
    }
    await click('pages.tab.delete')
    assert.deepEqual(ui.errors(), ['pages.networkError'])
    await click('pages.tab.delete')
    await click('pages.tab.undo')
    assert.deepEqual(ui.errors(), ['pages.tab.undoFailed'])
    await click('pages.tab.undo')
    assert.deepEqual(ui.errors(), [])
    assert.ok(ui.frame())
  })
}

test('W2-04 页面操作只有明确成功才算成功，优先保留非空错误说明', async () => {
  let response
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { fetch: async () => response })
  client.set('pagesT', key => key)
  const post = client.get('pagesPost')
  for (const name of ['delete', 'restore', 'publish']) {
    for (const value of [null, 'text', 1, true, [], {}, { ok: 'true' }, { ok: false }, { ok: false, message: '   ' }]) {
      response = Response.json(value)
      assert.deepEqual(await post(name, {}), { ok: false, message: 'pages.networkError' })
    }
    for (const status of [200, 400]) {
      response = Response.json({ ok: false, message: 'invalid page' }, { status })
      assert.deepEqual(await post(name, {}), { ok: false, message: 'invalid page' })
    }
    response = new Response('not json', { status: 503 })
    assert.deepEqual(await post(name, {}), { ok: false, message: 'HTTP 503' })
  }
})

test('W2-04 文件预览发布答复损坏或缺页面坐标时不打开标签，重试成功才打开', async t => {
  const { ctx, log } = fakeCtx()
  ctx.sessions.list.getSnapshot = () => ({ byId: { s: { cwd: '/workspace' } } })
  let raw, loads = 0
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { fetch: async () => new Response(raw) })
  client.set('pagesT', (key, params) => params?.reason ?? key)
  client.set('pagesCtx', ctx)
  client.set('pagesStore', { load: () => { loads++ } })
  const { react } = client
  t.after(() => react.unmount())
  react.mount(react.React.createElement(client.get('PublishPageAction'), { sessionId: 's', absolutePath: '/workspace/x.html' }))
  const button = () => react.one(n => n.props.className === 'dwb-pg-publishbtn')
  for (raw of ['<html>', 'null', '{"ok":true}', '{"ok":true,"page":{"id":"","n":1}}', '{"ok":true,"page":{"id":"p","n":0}}']) {
    await button().props.onClick()
    await react.settle()
    assert.equal(textOf(react.one(n => n.props.role === 'alert')), 'pages.networkError')
    assert.equal(button().props.disabled, false)
    assert.deepEqual(log.opened, [])
    assert.equal(loads, 0)
  }
  raw = '{"ok":true,"page":{"id":"p","n":2}}'
  await button().props.onClick()
  await react.settle()
  assert.deepEqual(log.opened, [pagesAddress('p', 2)])
  assert.equal(loads, 1)
  assert.equal(react.all(n => n.props.role === 'alert').length, 0)
})

test('预览远程主机上的文件时不显示发布按钮，本机文件照常显示', async t => {
  const { ctx } = fakeCtx()
  ctx.sessions.list.getSnapshot = () => ({ byId: { s: { cwd: '/workspace' } } })
  const client = loadClient(new URL('../lib/client.js', import.meta.url))
  client.set('pagesT', key => key)
  client.set('pagesCtx', ctx)
  const { react } = client
  t.after(() => react.unmount())
  const action = hostId => react.React.createElement(client.get('PublishPageAction'), { sessionId: 's', absolutePath: '/workspace/x.html', hostId })
  const buttons = () => react.all(n => n.props.className === 'dwb-pg-publishbtn').length
  react.mount(action(undefined))
  assert.equal(buttons(), 1)
  react.update(action('host-1'))
  await react.settle()
  assert.equal(buttons(), 0)
})

test('W2-04 列表异常不清掉上一份页面，真正的空列表仍有效', async () => {
  let body = { pages: [{ id: 'p' }] }
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { fetch: async () => Response.json(body) })
  const store = client.get('createPagesClientStore')()
  await store.load()
  const previous = store.get()
  for (body of [null, [], {}, { pages: [null] }]) {
    await store.load()
    assert.equal(store.get(), previous)
  }
  body = { pages: [] }
  await store.load()
  assert.deepEqual(store.get(), { status: 'ready', pages: [] })
})

test('W2-04 发布工具行缺少可用坐标时不提供错误的打开入口', t => {
  const client = loadClient(new URL('../lib/client.js', import.meta.url))
  const { react } = client
  t.after(() => react.unmount())
  client.set('pagesT', key => key)
  client.set('toolRowSummary', (_, { suffix }) => suffix)
  for (const meta of [null, [], { id: 'p' }, { id: 'p', n: -1 }]) {
    react.mount(react.React.createElement(client.get('PublishRow'), { phase: 'result', block: { kind: 'result', meta } }))
    assert.equal(react.one(n => n.type === 'ui.DisclosureRow').props.collapsedContent, undefined)
  }
})

test('W2-04 请求尚未返回时撤下页面功能，坏响应仍按失败收尾', async () => {
  const pending = Promise.withResolvers()
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { fetch: () => pending.promise })
  client.set('pagesT', key => key)
  const result = client.get('pagesPost')('delete', { page: 'p' })
  client.set('pagesT', undefined)
  pending.resolve(new Response('<html>'))
  assert.deepEqual(await result, { ok: false, message: 'pages.networkError' })
})

// ---- 报错、时间和字节单位跟着界面语言 ----

const HAN = /\p{Script=Han}/u
const fill = (text, params = {}) => text.replace(/\{(\w+)\}/g, (whole, name) => (name in params ? String(params[name]) : whole))
const placeholders = text => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort()
const panelText = dict => (key, params) => fill(dict[key], params)
/** 词典从构建出的客户端里取。 */
const built = loadClient(new URL('../lib/client.js', import.meta.url))
const PAGES_ZH = built.get('PAGES_ZH')
const PAGES_EN = built.get('PAGES_EN')
const pagesEn = panelText(PAGES_EN)
const pagesZh = panelText(PAGES_ZH)

test('网页发布的词条：英文不带汉字，中英文插的值一样', () => {
  const keys = Object.keys(PAGES_ZH).filter(key => /^pages\.(err|time|bytes)/.test(key))
  assert.ok(keys.length > 0)
  for (const key of keys) {
    assert.doesNotMatch(PAGES_EN[key], HAN, key)
    // 英文日期用月份缩写，其余词条两种语言插同一组值。
    if (!key.startsWith('pages.time.date')) assert.deepEqual(placeholders(PAGES_EN[key]), placeholders(PAGES_ZH[key]), key)
  }
})

test('网页发布的报错：中文和宿主给模型的那句一字不差，英文不带汉字', async () => {
  const workspace = await tempDir('dwb-lang-pages-')
  await writeFile(join(workspace, 'note.txt'), 'x')
  await writeFile(join(workspace, 'bin.html'), 'a\u0000b')
  await writeFile(join(workspace, 'big.html'), Buffer.alloc(MAX_HTML_BYTES + 1, 32))
  await writeFile(join(workspace, 'big.png'), Buffer.alloc(2048))
  await writeFile(join(workspace, 'many.html'), Array.from({ length: 65 }, (_, at) => `<img src="i${at}.png">`).join(''))
  for (let at = 0; at < 65; at++) await writeFile(join(workspace, `i${at}.png`), 'x')
  await mkdir(join(workspace, 'dir.html'))
  await writeFile(join(workspace, 'ok.html'), '<p>ok</p>')
  await symlink(join(workspace, 'ok.html'), join(workspace, 'link.html'))
  const store = createPagesStore(await tempDir('dwb-lang-store-'))
  const attempts = [
    () => readWorkspaceHtml('/etc/hosts', workspace),
    () => readWorkspaceHtml('none.html', workspace),
    () => readWorkspaceHtml('dir.html', workspace),
    () => readWorkspaceHtml('link.html', workspace),
    () => readWorkspaceHtml('note.txt', workspace),
    () => readWorkspaceHtml('bin.html', workspace),
    () => readWorkspaceHtml('big.html', workspace),
    () => readWorkspaceAsset('note.txt', workspace),
    () => readWorkspaceAsset('big.png', workspace, { maxBytes: 1 }),
    () => publishHtml(store, { sessionId: 's1', path: 'many.html', workspaceRoot: workspace }),
    () => publishHtml(store, { sessionId: 's1', path: 'ok.html', workspaceRoot: workspace, pageId: 'gone-1' }),
    () => publishHtml(store, { sessionId: 's1', path: 'ok.html', workspaceRoot: workspace, pageId: '../x' }),
  ]
  for (const attempt of attempts) {
    const error = await attempt().then(() => assert.fail('应当报错'), failure => failure)
    const body = { key: error.key, params: error.params, message: error.message }
    assert.equal(pagesErrorText(pagesZh, body), error.message)
    const text = pagesErrorText(pagesEn, body)
    assert.doesNotMatch(text, HAN, error.key)
    assert.doesNotMatch(text, /[{}]/, error.key)
  }
})

test('网页发布的路由拒绝都带词典里有的键', async () => {
  const routes = new Map()
  const store = createPagesStore(await tempDir('dwb-lang-routes-'))
  applyPagesRoutes({ connection: { fetch: { register: route => { routes.set(route.path, route); return () => {} } } } }, { store, workspaceRootOf: async () => undefined })
  const cases = [
    ['delete', '{'], ['delete', 'null'], ['delete', '{"page":"../x"}'], ['delete', '{"page":"gone-1"}'], ['restore', '{"page":"gone-1"}'],
    ['publish', '{"other":1}'], ['publish', '{"sessionId":"../x"}'], ['publish', '{"sessionId":"s1","path":""}'],
    ['publish', '{"sessionId":"s1","path":"a.html","page":"../x"}'], ['publish', '{"sessionId":"s1","path":"a.html"}'],
  ]
  for (const [action, body] of cases) {
    const route = routes.get(`/api/dsh-workbench.pages.${action}`)
    const answer = await (await route.fetch(new Request('http://127.0.0.1:1/', { method: 'POST', body }))).json()
    assert.equal(answer.ok, false)
    assert.equal(pagesErrorText(pagesZh, answer), answer.message)
    assert.doesNotMatch(pagesErrorText(pagesEn, answer), HAN, `${action} ${body}`)
  }
})

test('页面时间和字节单位按词典写', () => {
  const now = new Date('2026-11-06T12:00:00').getTime()
  for (const at of ['2026-11-06T11:59:40', '2026-11-05T23:00:00', '2026-10-31T10:00:00', '2025-12-30T10:00:00']) {
    assert.doesNotMatch(pagesFormatTime(new Date(at).getTime(), now, pagesEn), HAN, at)
  }
  assert.doesNotMatch(pagesFormatBytes(512, pagesEn), HAN)
})

for (const change of ['session', 'file', 'dispose']) test('手动发布成功后切走只刷新列表：' + change, async t => {
  const { ctx, log } = fakeCtx()
  let current = 's', loads = 0
  ctx.sidebarRight.mounted = { getSnapshot: () => current }
  ctx.sessions.list.getSnapshot = () => ({ byId: { s: { cwd: '/workspace' } } })
  const pending = Promise.withResolvers()
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { fetch: () => pending.promise })
  client.set('pagesT', key => key)
  client.set('pagesCtx', ctx)
  client.set('pagesStore', { load: () => { loads++ } })
  const { react } = client
  t.after(() => react.unmount())
  const action = name => react.React.createElement(client.get('PublishPageAction'), { sessionId: 's', absolutePath: '/workspace/' + name })
  react.mount(action('a.html'))
  const done = react.one(n => n.props.className === 'dwb-pg-publishbtn').props.onClick()
  if (change === 'session') current = 'other'
  if (change === 'file') react.update(action('b.html'))
  if (change === 'dispose') { react.unmount(); client.set('pagesCtx', undefined) }
  pending.resolve(Response.json({ ok: true, page: { id: 'report', n: 1 } }))
  await done
  assert.equal(loads, 1)
  assert.deepEqual(log.opened, [])
  assert.equal(log.selectPanel, undefined)
})

test('工具行在旧消息或全为 0 时不显示内联统计', t => {
  const client = loadClient(new URL('../lib/client.js', import.meta.url))
  const { react } = client
  t.after(() => react.unmount())
  client.set('pagesT', (key, params) => key + JSON.stringify(params))
  client.set('toolRowSummary', text => text)
  for (const assets of [undefined, { scripts: 0, styles: 0, images: 0 }, { scripts: 1, styles: 2, images: 3 }]) {
    const meta = { id: 'report', n: 1, size: 100, assets }
    react.mount(react.React.createElement(client.get('PublishRow'), { phase: 'result', block: { kind: 'tool-result', meta } }))
    const summary = react.one(n => n.type === 'ui.DisclosureRow').props.collapsedContent
    const any = assets !== undefined && assets.scripts + assets.styles + assets.images > 0
    assert.equal(summary.includes('pages.inline'), any)
    assert.equal(summary.includes('pages.inlineNone'), false)
    if (any) assert.ok(summary.includes('"images":' + assets.images))
  }
})

test('只有损坏页面时显示记录已损坏，不显示从未发布过页面', async t => {
  const client = loadClient(new URL('../lib/client.js', import.meta.url))
  const { react } = client
  t.after(() => react.unmount())
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ pages: [{ id: 'p-1', corrupt: true, updatedAt: 1 }] }) })
  t.after(() => { globalThis.fetch = originalFetch })
  const store = client.get('createPagesClientStore')()
  await store.load()
  client.set('pagesT', key => key)
  client.set('pagesStore', store)
  react.mount(react.React.createElement(client.get('PagesPanelPage')))
  await react.settle()
  const text = react.all(n => n.parent === null).map(textOf).join('|')
  assert.match(text, /pages\.panel\.corrupt/)
  assert.doesNotMatch(text, /pages\.panel\.emptyTitle/)
})

async function pageViews(t, { panel = false, responses = [] } = {}) {
  const { ctx } = fakeCtx()
  ctx.sessions.list.getSnapshot = () => ({ byId: { s: { cwd: '/work' } } })
  const page = { id: 'p', title: 'report', versions: [{ n: 1, createdAt: 1 }, { n: 2, createdAt: 2 }] }
  let deleted = false, navigation, reads = 0
  ctx.sidebarRight.openResource = (address, options) => { navigation = { address, ...options } }
  const client = loadClient(new URL('../lib/client.js', import.meta.url), { fetch: async url => {
    if (url.includes('pages.list')) return Response.json({ pages: deleted ? [] : [page] })
    if (url.includes('pages.delete')) deleted = true
    if (url.includes('pages.restore')) deleted = false
    if (url.includes('pages.publish')) return Response.json({ ok: true, page: { id: 'p', n: 2 }, warnings: ['missing.jpg'] })
    if (url.includes('pages.html')) {
      reads++
      return responses.shift() ?? new Response('<h1>ok</h1>')
    }
    return Response.json({ ok: true })
  } })
  const { react } = client
  t.after(() => react.unmount())
  const store = client.get('createPagesClientStore')()
  client.set('pagesT', key => key)
  client.set('pagesStore', store)
  client.set('pagesCtx', ctx)
  const h = react.React.createElement
  await store.load()
  return {
    react, store, reads: () => reads,
    async publish() {
      react.mount(h(client.get('PublishPageAction'), { sessionId: 's', absolutePath: '/work/report.html' }))
      await react.one(n => n.props.className === 'dwb-pg-publishbtn').props.onClick()
    },
    async open() {
      const tab = { contentId: pagesAddress('p', 2), navigation }
      react.mount(panel ? h(client.get('PagesPanelPage')) : h(client.get('PagesTabBody'), { useTabInfo: () => ({ tab }) }))
      await react.settle()
    },
    async click(label) {
      react.fire(react.one(n => n.type === 'button' && textOf(n) === label, label), 'onClick')
      await react.settle()
    },
    text: () => react.all(n => n.props.className === 'dwb-pg-preview').map(textOf).join(''),
  }
}

test('手动发布打开的预览只在对应版本显示资源警告', async t => {
  const page = await pageViews(t)
  await page.publish()
  await page.open()
  assert.match(page.text(), /missing\.jpg/)
  page.react.fire(page.react.one(n => n.type === 'select'), 'onChange', { target: { value: '1' } })
  await page.react.settle()
  assert.doesNotMatch(page.text(), /missing\.jpg/)
})

for (const panel of [false, true]) test('其他页面刷新列表不撤掉刚删除页面的撤销条：' + (panel ? '面板' : '标签'), async t => {
  const page = await pageViews(t, { panel })
  await page.open()
  await page.click('pages.tab.delete')
  await page.store.load()
  await page.react.settle()
  assert.equal(page.react.all(n => n.type === 'iframe').length, 0)
  await page.click('pages.tab.undo')
  assert.equal(page.store.get().pages[0].id, 'p')
  assert.equal(page.react.one(n => n.type === 'iframe').props.sandbox, '')
})

test('正文临时失败后在原版本重试，404 仍显示缺失，重试不扩大脚本权限', async t => {
  const page = await pageViews(t, { responses: [new Response('', { status: 503 }), new Response('<script>0</script>'), new Response('', { status: 404 })] })
  await page.open()
  assert.doesNotMatch(page.text(), /pages\.tab\.missing/)
  await page.click('pages.panel.retry')
  assert.equal(page.reads(), 2)
  assert.equal(page.react.one(n => n.type === 'iframe').props.sandbox, '')
  page.react.fire(page.react.one(n => n.type === 'select'), 'onChange', { target: { value: '1' } })
  await page.react.settle()
  assert.match(page.text(), /pages\.tab\.missing/)
})


test('页面列表：方向键移动焦点，搜索框和自绘控件有键盘焦点样式', async t => {
  const { ctx } = fakeCtx()
  const originalFetch = globalThis.fetch
  const pages = [
    { id: 'p1', title: 'First', dir: '/p1', versions: [{ n: 1, createdAt: 1, size: 10, assets: [] }] },
    { id: 'p2', title: 'Second', dir: '/p2', versions: [{ n: 1, createdAt: 2, size: 20, assets: [] }] },
  ]
  globalThis.fetch = async (url) => String(url).includes('pages.list')
    ? Response.json({ ok: true, pages })
    : new Response('<html>ok</html>', { status: 200 })
  let client
  try {
    const { loadClient } = await import('./react-harness.mjs')
    client = loadClient(new URL('../lib/client.js', import.meta.url))
    const dispose = client.get('applyPages')({ ctx, store: {}, t: key => key })
    const { react } = client
    t.after(() => { react.unmount(); dispose(); globalThis.fetch = originalFetch })
    react.mount(react.React.createElement(client.get('PagesPanelPage')))
    await react.settle()
    const items = () => react.all(node => node.props.className === 'dwb-pg-item')
    assert.equal(items().length, 2)
    const first = items()[0], second = items()[1]
    react.fire(first, 'onKeyDown', { key: 'ArrowDown' })
    assert.equal(react.focused, second)
    react.fire(second, 'onKeyDown', { key: 'ArrowUp' })
    assert.equal(react.focused, first)
    react.fire(first, 'onKeyDown', { key: 'End' })
    assert.equal(react.focused, second)
    react.fire(second, 'onKeyDown', { key: 'ArrowDown' })
    assert.equal(react.focused, first, '末尾回绕到开头')
    for (const extra of [{ metaKey: true }, { altKey: true }, { ctrlKey: true }, { shiftKey: true }, { isComposing: true }, { defaultPrevented: true }]) {
      react.fire(first, 'onKeyDown', { key: 'ArrowDown', ...extra })
      assert.equal(react.focused, first, JSON.stringify(extra))
    }
    const css = client.get('PAGES_CSS')
    assert.match(css, /\.dwb-pg-item:focus-visible[^}]*--dsw-focus-ring-color/)
    assert.match(css, /\.dwb-pg-ghost:focus-visible[^}]*--dsw-focus-ring-color/)
  } finally {
    globalThis.fetch = originalFetch
  }
})


test('页面列表搜索框聚焦时只改边框颜色，不画外框', () => {
  const client = loadClient(new URL('../lib/client.js', import.meta.url))
  const css = client.get('PAGES_CSS')
  assert.match(css, /\.dwb-pg-search\{[^}]*border:\.5px solid var\(--dsw-alias-border-l4\)/)
  assert.match(css, /\.dwb-pg-search:focus-within\{border-color:var\(--dsw-alias-state-business-primary\)\}/)
  assert.doesNotMatch(css, /\.dwb-pg-search:focus-within\{[^}]*outline/)
})
