/** 行入口的纯函数测试：keepDays 的校验（配错了行加载失败）、记录目录跟着 DSH_HOME 走。环境变量注入假的，不读本机。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { reviewHunkDigest } from '../lib/review/copy.js'
import { reviewDataDir } from '../lib/review/index.js'
import { parseGitReviewConfig, rowLocale } from '../lib/git-review/config.js'

test('记录目录：配置的 dataDir 优先；否则跟着注入的 DSH_HOME；没设或空串时在 ~/.dsh 下（和 lib/data-dir.js 一套）', () => {
  assert.equal(reviewDataDir({ dataDir: '/tmp/rr' }, { DSH_HOME: '/tmp/h' }), '/tmp/rr')
  assert.equal(reviewDataDir({}, { DSH_HOME: '/tmp/h' }), join('/tmp/h', 'dsh-workbench', 'review'))
  for (const unset of [undefined, '']) {
    const fallback = reviewDataDir({}, { DSH_HOME: unset })
    assert.ok(fallback.endsWith(join('.dsh', 'dsh-workbench', 'review')), fallback)
  }
})

// 轮次路由与定期清理随依赖一起挂载和卸载。

import { chmod, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { apply, applyReview } from '../lib/review/index.js'
import { tempDir } from './helpers/temp-dir.mjs'

/** 假的 cordis 上下文：inject 直接用同一个对象，effect 收下清理函数；改动记录服务可换。 */
function fakeContext(changes) {
  const disposers = []
  const routes = new Map()
  const events = new Map()
  const ctx = {
    on(type, handler) { events.set(type, handler) },
    effect(body) {
      const dispose = body()
      if (dispose !== undefined) disposers.push(dispose)
      return () => {}
    },
    inject(_names, mount) { return mount(ctx) },
    workspaceChanges: changes ?? { summary: () => undefined, diff: async () => undefined },
    agents: { get: () => undefined },
    connection: { fetch: { register: (route) => { routes.set(route.path, route); return async () => { routes.delete(route.path) } } } },
  }
  return { ctx, disposers, routes, events }
}

for (const kind of ['unignored', 'readable', 'created', 'legacy', 'replace', 'exclude', 'custom', 'nested', 'rule-created', 'rule-first', 'rule-added', 'rule-negated']) {
  test('按轮次只移除能确认是本轮新建的文件 ' + kind, async t => {
    const cwd = await tempDir('dwb-review-cwd-')
    const dataDir = await tempDir('dwb-review-store-')
    const git = args => execFileSync('git', args, { cwd, encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: '' } }).trim()
    git(['init', '-q', '--template='])
    const file = join(cwd, 'notes.txt')
    const text = 'personal notes\n'
    const rule = ({ exclude: '.git/info/exclude', custom: 'local-rules', nested: 'src/.gitignore' })[kind] ?? '.gitignore'
    const ignore = join(cwd, rule)
    if (kind === 'custom') git(['config', 'core.excludesFile', rule])
    if (kind === 'exclude') await mkdir(join(cwd, '.git/info'), { recursive: true })
    if (kind === 'nested') await mkdir(join(cwd, 'src'))
    // 只增加规则不会让原有文件变成新增，搭建新项目时常与其他新文件一起出现。
    const addedOnly = kind === 'rule-first' || kind === 'rule-added'
    if (kind !== 'rule-first') await writeFile(ignore, kind === 'created' || addedOnly ? '# unchanged\n' : 'notes.txt\n')
    const created = kind === 'created' || kind === 'rule-created' || addedOnly
    if (!created) await writeFile(file, text)
    await writeFile(join(cwd, 'other'), 'staged\n')
    if (kind === 'readable') await chmod(file, 0)
    git(['add', '-A'])
    const snapshot = { before: git(['write-tree']) }
    const diff = { kind: 'text', before: false, after: true, path: 'notes.txt',
      hunks: [{ oldStart: 1, newStart: 1, oldLines: 0, newLines: 1, lines: ['+personal notes'] }] }
    let summary
    const { ctx, disposers, routes, events } = fakeContext({ summary: () => summary, diff: async () => diff })
    applyReview(ctx, { dataDir })
    t.after(async () => { for (const dispose of disposers) await dispose() })
    const session = { id: 's1' }
    await writeFile(join(cwd, 'other'), 'unstaged\n')
    await writeFile(join(cwd, 'draft'), 'untracked\n')
    const start = created ? Date.now() : Math.ceil((await stat(file)).ctimeMs) + 1
    while (Date.now() <= start) await new Promise(resolve => setTimeout(resolve, 2))
    if (kind !== 'legacy') events.get('session/event')?.(session, { type: 'turn/start', time: start, data: { turn: 1 } })
    if (addedOnly) await writeFile(ignore, '# unchanged\ndist/\n')
    else if (kind === 'rule-negated') await writeFile(ignore, 'notes.txt\n!notes.txt\n')
    else if (kind !== 'created') await writeFile(ignore, '# include notes\n')
    if (created) await writeFile(file, text)
    if (['replace', 'exclude', 'custom', 'nested', 'rule-negated'].includes(kind)) {
      await writeFile(join(cwd, 'temp'), text)
      await rename(join(cwd, 'temp'), file)
    }
    if (kind === 'readable') await chmod(file, 0o600)
    git(['add', 'notes.txt'])
    snapshot.after = git(['write-tree'])
    const event = { type: 'workspace/changes', seq: 4, time: Date.now(), data: { turn: 1 } }
    // DSH 先发事件，append 返回后才登记摘要。
    if (kind !== 'legacy') events.get('session/event')?.(session, event)
    summary = { cwd, turn: 1, snapshot, files: [{ path: kind === 'created' ? 'other' : rule, deleted: addedOnly || kind === 'rule-negated' ? 0 : 1 }, { path: 'notes.txt', display: 'notes.txt' }] }
    const post = async (action, extra) => {
      const response = await routes.get('/api/dsh-workbench.review.' + action).fetch(new Request('http://localhost/', {
        method: 'POST', body: JSON.stringify({ sessionId: session.id, seq: 4, fileIndex: 1, ...extra }),
      }))
      return response.json()
    }
    const result = await post('revert')
    if (kind === 'created' || addedOnly) {
      assert.ok(result.ok, JSON.stringify(result))
      await assert.rejects(stat(file), { code: 'ENOENT' })
      assert.ok((await post('undo')).ok)
      assert.ok((await post('revert', { hunkIndex: 0, hunkDigest: reviewHunkDigest(diff, 0) })).ok)
      assert.equal(await readFile(file, 'utf8'), '')
      assert.ok((await post('undo', { hunkIndex: 0 })).ok)
    } else {
      assert.equal(result.code, kind === 'legacy' ? 'turn-unavailable' : 'unconfirmed-creation')
      assert.equal((await post('revert', { hunkIndex: 0, hunkDigest: reviewHunkDigest(diff, 0) })).code, result.code)
    }
    assert.deepEqual(await readFile(file), Buffer.from(text))
  })
}

test('applyReview：注册三个路由，state 能答；撤销时路由收走、清理计时器停掉', async () => {
  const dataDir = await tempDir('dsh-workbench-review-row-')
  const { ctx, disposers, routes } = fakeContext()
  try {
    applyReview(ctx, { dataDir })
    assert.deepEqual([...routes.keys()].sort(), [
      '/api/dsh-workbench.review.revert',
      '/api/dsh-workbench.review.state',
      '/api/dsh-workbench.review.undo',
    ])
    const state = routes.get('/api/dsh-workbench.review.state')
    const response = await state.fetch(new Request('http://127.0.0.1:1/api/dsh-workbench.review.state?sessionId=s1&seq=3', { method: 'GET' }))
    assert.deepEqual(await response.json(), { ok: true, reverts: [] })
    // 撤销改动记录不在（DSH 重启过）也拒绝得有原因。
    const revert = routes.get('/api/dsh-workbench.review.revert')
    const refused = await revert.fetch(new Request('http://127.0.0.1:1/api/dsh-workbench.review.revert', {
      method: 'POST', body: JSON.stringify({ sessionId: 's1', seq: 3, fileIndex: 0, hunkIndex: null }),
    }))
    assert.equal(refused.status, 404)
  } finally {
    for (const dispose of disposers) {
      if (typeof dispose === 'function') await dispose()
      else await dispose
    }
  }
  assert.equal(routes.size, 0)
})

test('apply(ctx, config)：行配置传进去——keepDays 不是正整数就报错', async () => {
  const { ctx, disposers } = fakeContext()
  try {
    assert.throws(() => apply(ctx, { keepDays: 0 }), /keepDays 必须是正整数/)
  } finally {
    for (const dispose of disposers) {
      if (typeof dispose === 'function') await dispose()
      else await dispose
    }
  }
})

test('apply(ctx, config)：给了 dataDir，回退记录就写到那里', async () => {
  const dataDir = await tempDir('dsh-workbench-review-config-')
  const workspace = await tempDir('dsh-workbench-review-ws-')
  const file = join(workspace, 'a.ts')
  await writeFile(file, 'l1\nL2\nl3\n')
  const changes = {
    summary: () => ({ turn: 3, cwd: workspace, files: [{ path: 'a.ts', display: 'a.ts', added: 1, deleted: 1 }], total: 1, added: 1, deleted: 1 }),
    diff: async () => ({
      kind: 'text', path: 'a.ts', display: 'a.ts', before: true, after: true, coarse: false,
      hunks: [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: [' l1', '-l2', '+L2', ' l3'] }],
    }),
  }
  const { ctx, disposers, routes, events } = fakeContext(changes)
  let feature
  try {
    apply(ctx, { dataDir })
    events.get('session/event')({ id: 's1' }, { type: 'workspace/changes', seq: 3, time: Date.now(), data: { turn: 3 } })
    const response = await routes.get('/api/dsh-workbench.review.revert').fetch(new Request('http://127.0.0.1:1/api/dsh-workbench.review.revert', {
      method: 'POST', body: JSON.stringify({ sessionId: 's1', seq: 3, fileIndex: 0, hunkIndex: 0, hunkDigest: reviewHunkDigest(await changes.diff(), 0) }),
    }))
    assert.equal(response.status, 200)
    assert.equal(await readFile(file, 'utf8'), 'l1\nl2\nl3\n')
    feature = await readFile(join(dataDir, 's1', '3.0.0.json'), 'utf8')
    assert.ok(feature.includes('\"description\": \"第 1–3 行这一处\"'))
  } finally {
    for (const dispose of disposers) {
      if (typeof dispose === 'function') await dispose()
      else await dispose
    }
  }
})

const HAN = /\p{Script=Han}/u

test('review 行配置报错按界面语言', () => {
  const context = preference => ({ get: () => ({ *entries() { yield { options: { id: 'locale', config: { preference } } } } }) })
  assert.equal(rowLocale(context('en')), 'en')
  assert.equal(rowLocale(context('zh')), 'zh')
  assert.equal(rowLocale(context('en'), 'zh'), 'zh')
  assert.equal(rowLocale({}), 'zh')
  const bad = [null, { other: 1 }, { keepDays: 0 }, { dataDir: '' }, { commitModel: 1 }, { locale: 'ja' }]
  for (const config of bad) {
    assert.throws(() => parseGitReviewConfig(config, 'en'), error => !HAN.test(error.message), JSON.stringify(config))
    assert.throws(() => parseGitReviewConfig(config), error => HAN.test(error.message), JSON.stringify(config))
  }
})
