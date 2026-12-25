import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createReviewService } from '../lib/review/service.js'
import { createRevertStore } from '../lib/review/store.js'
import { tempDir } from './helpers/temp-dir.mjs'

const context = ['type=service', 'version=1', 'local=true']
const tail = ['cache=true', 'trace=false', 'timeout=4']
const section = (name, value) => ['[' + name + ']', ...context, 'retry=' + value, ...tail, 'end=' + name, ''].join('\n')
const contents = sections => sections.map(([name, value]) => section(name, value)).join('')

async function fixture() {
  const cwd = await tempDir('dwb-turn-')
  const file = join(cwd, 'settings')
  const session = { id: 's1' }
  const store = createRevertStore(join(cwd, 'records'))
  const summary = { cwd, turn: 1, files: [{ path: 'settings', display: 'settings' }] }
  const diff = { kind: 'text', before: true, after: true, path: 'settings', hunks: [{
    newStart: 2, oldStart: 2, oldLines: 7, newLines: 7,
    lines: [...context.map(line => ' ' + line), '-retry=1', '+retry=2', ...tail.map(line => ' ' + line)],
  }] }
  const changes = { summary: () => summary, diff: async () => diff }
  const create = () => createReviewService({ changes, store, isRunning: () => false })
  const service = create()
  const start = Date.now()
  service.onSessionEvent(session, { type: 'turn/start', time: start, data: { turn: 1 } })
  const record = async (seq, sections, hunkIndex, legacy = false) => {
    await writeFile(file, contents(sections))
    if (!legacy) await service.onSessionEvent(session, { type: 'workspace/changes', seq, time: Date.now(), data: { turn: 1 } })
    return { sessionId: session.id, seq, fileIndex: 0, hunkIndex }
  }
  return { file, diff, store, record, service: create(), recorder: service }
}

for (const hunkIndex of [0, null]) {
  for (const op of ['revert', 'undo']) {
    test('重复段落只有在全文未变时按原位置写入 ' + op + '/' + hunkIndex, async () => {
      const { service, file, record, store } = await fixture()
      const value = op === 'revert' ? 2 : 1
      const other = ['backup', value]
      const end = [['primary', 2], other]
      const key = await record(1, end, hunkIndex)
      if (op === 'undo') assert.ok((await service.revert(key)).ok)
      const expected = [['primary', value], other]
      for (const sections of [[other], [['third', value], ...expected], [other, expected[0]]]) {
        const edited = Buffer.from(contents(sections))
        await writeFile(file, edited)
        assert.equal((await service[op](key)).status, 409)
        assert.deepEqual(await readFile(file), edited)
        assert.equal(!!await store.load(key), op === 'undo')
      }
      await writeFile(file, contents(expected))
      if (op === 'revert') {
        assert.ok((await service.revert(key)).ok)
        assert.equal(await readFile(file, 'utf8'), contents([['primary', 1], other]))
      }
      assert.ok((await service.undo(key)).ok)
      assert.equal(await readFile(file, 'utf8'), contents(end))
    })
  }
}

test('写入轮末记录失败时仍使用本次会话已取得的全文哈希', async () => {
  const { file, record, store, recorder } = await fixture()
  store.saveTurn = async () => { throw new Error('storage unavailable') }
  const other = ['backup', 2]
  const key = await record(1, [['primary', 2], other], 0)
  await writeFile(file, contents([other]))
  assert.equal((await recorder.revert(key)).status, 409)
  assert.equal(await readFile(file, 'utf8'), contents([other]))
  await writeFile(file, contents([['primary', 2], other]))
  assert.ok((await recorder.revert(key)).ok)
  assert.ok((await recorder.undo(key)).ok)
})

test('只更换换行格式后，撤销也不能跳过重复段落检查', async () => {
  const { file, record, service } = await fixture()
  for (const hunkIndex of [0, null]) {
    const key = await record(hunkIndex === null ? 2 : 1, [['primary', 2], ['backup', 1]], hunkIndex)
    assert.ok((await service.revert(key)).ok)
    const text = (await readFile(file, 'utf8')).replaceAll('\n', '\r\n')
    await writeFile(file, text)
    assert.equal((await service.undo(key)).status, 409)
    assert.equal(await readFile(file, 'utf8'), text)
  }
})

for (const hunkIndex of [0, null]) {
  for (const op of ['revert', 'undo']) {
    test('两处配置先后变化，不能把唯一匹配当作原段 ' + op + '/' + hunkIndex, async () => {
      const { service, file, record, store } = await fixture()
      const undo = op === 'undo'
      const key = await record(1, [['primary', 2], ['backup', undo ? 2 : 1]], hunkIndex)
      if (undo) assert.ok((await service.revert(key)).ok)
      const edited = contents([['primary', undo ? 2 : 3], ['backup', undo ? 1 : 2]])
      await writeFile(file, edited)
      assert.equal((await service[op](key)).status, 409)
      assert.equal(await readFile(file, 'utf8'), edited)
      assert.equal(!!await store.load(key), undo)
    })

    test('轮末记录过期后不推断文件内容 ' + op + '/' + hunkIndex, async () => {
      const { service, file, record, store } = await fixture()
      const key = await record(1, [['primary', 2], ['backup', 2]], hunkIndex)
      const end = await store.loadTurn(key)
      if (op === 'undo') {
        while (Date.now() <= end.savedAt) await new Promise(resolve => setTimeout(resolve, 2))
        assert.ok((await service.revert(key)).ok)
      }
      await store.prune(end.savedAt + 1)
      assert.equal(await store.loadTurn(key), undefined)
      if (op === 'revert') await writeFile(file, section('backup', 2))
      const before = await readFile(file)
      assert.equal((await service[op](key)).code, 'turn-unavailable')
      assert.deepEqual(await readFile(file), before)
      assert.equal(!!await store.load(key), op === 'undo')
    })
  }
}

test('旧轮次和轮末读取失败时，即使段落唯一也不回退', async () => {
  const { service, file, record, store, diff } = await fixture()
  const sections = [['primary', 2], ['backup', 3]]
  const key = await record(1, sections, 0, true)
  for (const failed of [false, true]) {
    if (failed) {
      const changes = { summary: () => ({ turn: 1, cwd: dirname(file), files: [{ path: 'settings' }] }), diff: async () => diff }
      const io = { readFile: async () => { throw new Error('read failed') } }
      const recorder = createReviewService({ changes, store, io, isRunning: () => false })
      await recorder.onSessionEvent({ id: 's1' }, { type: 'workspace/changes', seq: 1, time: Date.now(), data: { turn: 1 } })
      assert.equal((await store.loadTurn(key)).files[0].hash, undefined)
    }
    assert.equal((await service.revert(key)).code, 'turn-unavailable')
    assert.equal(await readFile(file, 'utf8'), contents(sections))
    assert.equal(await store.load(key), undefined)
  }
})

test('随机文件逐处回退和撤销，外部改动必须保留，恢复后按原行号逐字节核对', { timeout: 60_000 }, async () => {
  const { service, file, diff, store } = await fixture()
  let seed = 40314
  const random = n => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return Math.floor(seed * n / 0x100000000)
  }
  for (let seq = 1; seq <= 48; seq++) {
    const eol = random(2) ? '\n' : '\r\n'
    const final = random(2) ? eol : ''
    const blocks = Array.from({ length: 2 + random(5) }, () => ({
      old: Array(1 + random(3)).fill('旧值'),
      next: Array(1 + random(3)).fill('新值'),
      gap: Array.from({ length: 2 + random(5) }, () => ['', '同名', '📝'][random(3)]),
    }))
    let newStart = 1, oldStart = 1
    diff.hunks = blocks.map(({ old, next, gap }) => {
      const lines = [...old.map(row => '-' + row), ...next.map(row => '+' + row)]
      const hunk = { newStart, oldStart, oldLines: old.length, newLines: next.length, lines }
      newStart += next.length + gap.length
      oldStart += old.length + gap.length
      return hunk
    })
    const active = new Set()
    const expected = () => Buffer.from([...blocks.flatMap(({ old, next, gap }, i) =>
      [...(active.has(i) ? old : next), ...gap]), '末行'].join(eol) + (active.size ? eol : final))
    await writeFile(file, expected())
    await service.onSessionEvent({ id: 's1' }, { type: 'workspace/changes', seq, time: Date.now(), data: { turn: 1 } })
    const toggle = async i => {
      const key = { sessionId: 's1', seq, fileIndex: 0, hunkIndex: i }
      const undo = active.has(i)
      const act = () => service[undo ? 'undo' : 'revert'](key)
      if (random(3) === 0) {
        const text = expected().toString()
        const at = random(text.length + 1)
        const edited = Buffer.from(text.slice(0, at) + '外部修改' + text.slice(at))
        await writeFile(file, edited)
        assert.equal((await act()).ok, false)
        assert.deepEqual(await readFile(file), edited)
        assert.equal(!!await store.load(key), undo)
        await writeFile(file, expected())
      }
      const result = await act()
      assert.ok(result.ok, JSON.stringify({ seq, i, undo, result }))
      if (undo) active.delete(i)
      else active.add(i)
      assert.deepEqual(await readFile(file), expected(), JSON.stringify({ seq, i, undo }))
    }
    for (let n = 0; n < blocks.length * 3; n++) await toggle(random(blocks.length))
    while (active.size) await toggle([...active][random(active.size)])
  }
})
