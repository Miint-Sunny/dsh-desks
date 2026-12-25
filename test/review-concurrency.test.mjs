import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { createReviewService } from '../lib/review/service.js'
import { createRevertStore } from '../lib/review/store.js'

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
const coord = n => ({ sessionId: `session${n}`, seq: 1, fileIndex: 0, hunkIndex: n })
for (const pair of [['revert', 'revert'], ['undo', 'undo'], ['undo', 'revert']]) {
  test(`W-006 ${pair.join('/')} across sessions checks each turn after the preceding write`, async t => {
    // 故障按路径注入，要和插件解析后的路径一致。macOS 的默认临时目录是符号链接，先取真实路径。
    const root = mkdtempSync(join(realpathSync(tmpdir()), 'review-concurrency-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const path = join(root, 'file.txt'), store = createRevertStore(join(root, 'records'))
    const hunks = [0, 1].map(n => ({ oldStart: n + 1, newStart: n + 1, oldLines: 1, newLines: 1, lines: [`-${n}old`, `+${n}new`] }))
    let barrier
    const io = {
      async readFile(path) { const text = readFileSync(path, 'utf8'); if (barrier) { const held = barrier; barrier = null; held.entered.resolve(); await held.release.promise } return text },
      async modeOf() { return 0o600 },
      async writeFile(path, text) { writeFileSync(path, text) },
      async deleteFile(path) { rmSync(path, { force: true }) },
    }
    const service = createReviewService({ io, isRunning: () => false,
      resolvePath: (cwd, path) => resolve(cwd, path),
      changes: { summary: id => ({ turn: 1, cwd: root, files: [{ path: id === 'session0' ? './file.txt' : 'dir/../file.txt', display: 'file.txt' }] }), diff: async () => ({ kind: 'text', before: true, after: true, hunks }) },
      store,
    })
    writeFileSync(path, '0new\n1new\n')
    for (const n of [1, 0]) {
      await service.onSessionEvent({ id: coord(n).sessionId }, { type: 'workspace/changes', seq: 1, time: Date.now(), data: { turn: 1 } })
      if (pair[n] === 'undo') assert.equal((await service.revert(coord(n))).ok, true)
    }
    const held = { entered: deferred(), release: deferred() }
    barrier = held
    const first = service[pair[0]](coord(0))
    await held.entered.promise
    const second = service[pair[1]](coord(1))
    // All fixture IO except the held read completes in microtasks. This event-loop
    // checkpoint deterministically lets an unlocked second operation finish.
    await setImmediate()
    held.release.resolve()
    const results = await Promise.all([first, second])
    // 两个会话看到同一份轮末内容时，第二次回退必须保留第一个会话的改动。
    const stale = pair[0] === 'revert'
    assert.deepEqual(results.map(r => r.ok), [true, !stale])
    assert.equal(readFileSync(path, 'utf8'), stale ? '0old\n1new\n' : pair[1] === 'undo' ? '0new\n1new\n' : '0new\n1old\n')
    assert.equal(Boolean(await store.load(coord(0))), stale)
    assert.equal(Boolean(await store.load(coord(1))), !stale && pair[1] === 'revert')
  })
}
