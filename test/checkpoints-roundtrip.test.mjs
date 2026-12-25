/** 固定种子的文件往返。用磁盘内容核对恢复前后和重启撤销后的目录。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { createLocalCheckpointsService, createLocalSubprocess, fileToolChange, runGit } from './checkpoints-spawn.mjs'
import { tempDir } from './helpers/temp-dir.mjs'

function randomIndex(seed) {
  let state = Math.imul(seed, 2654435761)
  return size => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return Math.floor((state >>> 0) * size / 2 ** 32)
  }
}

async function snapshot(root, git, dir = '', files = {}) {
  for (const child of await fs.readdir(join(root, dir), { withFileTypes: true })) {
    if (child.name === '.git') continue
    const key = join(dir, child.name), path = join(root, key)
    if (child.isDirectory()) await snapshot(root, git, key, files)
    else if (child.isSymbolicLink()) files[key] = { link: await fs.readlink(path) }
    else {
      const mode = (await fs.stat(path)).mode & (git ? 0o100 : 0o777)
      files[key] = { mode, bytes: (await fs.readFile(path)).toString('hex') }
    }
  }
  return files
}

// 非 Git 目录的每次增删都走文件工具。删除目录前逐个删除子文件。
async function mutate(root, pick, steps, git, change) {
  const names = ['a', 'b', 'c', 'd e', '文']
  const info = path => fs.lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  const remove = async path => {
    const current = await info(path)
    if (!current) return
    if (current.isDirectory()) {
      for (const name of await fs.readdir(path)) await remove(join(path, name))
      await fs.rmdir(path)
    } else await change(path, null)
  }
  for (let i = 0; i < steps; i++) {
    const parts = Array.from({ length: 1 + pick(3) }, () => names[pick(names.length)])
    let parent = root
    for (const part of parts.slice(0, -1)) {
      parent = join(parent, part)
      if (!(await info(parent))?.isDirectory()) {
        await remove(parent)
        await fs.mkdir(parent)
      }
    }
    const path = join(root, ...parts), kind = pick(6)
    const exists = await info(path)
    if (exists) await remove(path)
    if (kind === 0 && exists) continue
    if (kind === 1 && git) await fs.symlink('target-' + pick(3), path)
    else if (kind === 2) {
      await fs.mkdir(path)
      await change(join(path, 'z'), 'z' + i)
    } else {
      await change(path, kind === 1 ? Buffer.from([0, pick(256), 255]) : 'v' + pick(4) + '\n')
      if (kind === 3) await fs.chmod(path, 0o755)
    }
  }
}

// 在文件已改名、写入确认尚未完成时中断，重启靠磁盘上的逐项记录撤销。
async function interruptWrite(journal, index, restore) {
  const append = fs.appendFile
  let writes = 0
  fs.appendFile = async (path, line, ...args) => {
    if (path === journal && JSON.parse(line).written && ++writes === index) {
      await append(path, line.slice(0, 5), ...args)
      throw Object.assign(new Error('写入中断'), { code: 'ENOSPC' })
    }
    return append(path, line, ...args)
  }
  syncBuiltinESMExports()
  try {
    const result = await restore()
    assert.equal(result.receiptError?.reason, 'disk-full')
    assert.equal(writes, index)
    return result
  } finally {
    fs.appendFile = append
    syncBuiltinESMExports()
  }
}

async function roundTrip(seed, git, interrupt, conversion) {
  const pick = randomIndex(seed)
  const base = await fs.realpath(await tempDir('dwb-roundtrip-'))
  const root = join(base, 'repo'), dataRoot = join(base, 'checkpoints')
  await fs.mkdir(root)
  if (git) assert.equal((await runGit(root, ['init'], { home: base })).exitCode, 0)
  const write = (path, data) => data === null ? fs.rm(path) : fs.writeFile(path, data)
  await mutate(root, pick, 6, git, write)
  const rename = !git && seed % 4 === 0
  if (rename) await write(join(root, 'Title'), 'original')
  const uncertain = git ? undefined : [undefined, 'pending-write', 'missing-turn'][seed % 4]
  const path = join(root, 'uncertain')
  if (uncertain) await write(path, 'A')
  const attrs = join(root, '.gitattributes'), converted = join(root, 'sample.txt')
  if (conversion) {
    const encoded = conversion === 'encoding'
    await write(attrs, encoded ? '*.txt working-tree-encoding=UTF-16LE\n' : '*.txt text eol=crlf\n')
    const line = '文 ' + pick(1000)
    await write(converted, encoded ? Buffer.from(line + '\n', 'utf16le') : line + '\r\n')
    if (seed % 2) assert.equal((await runGit(root, ['add', 'sample.txt', '.gitattributes'], { home: base })).exitCode, 0)
  }
  const session = { id: 'sample', header: { cwd: root } }
  const agent = { session }, actor = { agent, name: 'write' }
  const open = () => createLocalCheckpointsService({
    dataRoot, agents: new Map([[session.id, agent]]), fs: { processPath: target => target.path },
    subprocess: git ? createLocalSubprocess({ home: base }) : { resolveExecutable: async () => null },
    logger: { warn() {} },
  })
  let service = open()
  const inspect = () => snapshot(root, git)
  const restore = async () => {
    const p = await (await service.preview(session.id, 1)).json()
    assert.equal(p.kind, git ? 'git' : 'files')
    assert.equal(p.counts.skip, uncertain ? 1 : 0, JSON.stringify(p.files))
    if (uncertain) assert.equal(p.files.find(row => row.path === 'uncertain')?.reason, uncertain)
    return (await service.restore(session.id, 1, p.version, p.cwd, p.manifest)).json()
  }
  const undo = async result => {
    assert.ok(result.undoId)
    const undone = await (await service.undo(session.id, result.undoId)).json()
    assert.equal(undone.ok, true, JSON.stringify(undone))
    assert.deepEqual(undone.skipped, [])
  }
  try {
    const before = await inspect()
    service.onSessionEvent(session, { seq: 1, type: 'turn/start', data: { turn: 1 } })
    await service.onPreExecute(actor, () => 'allow')
    const change = git ? write : (path, data) => fileToolChange(service, actor, path, data)
    await mutate(root, pick, 1 + pick(6), git, change)
    if (rename) {
      await change(join(root, 'Title'), null)
      await change(join(root, 'title'), pick(2) ? 'original' : 'revised')
    }
    if (conversion === 'encoding') await change(converted, Buffer.from('edited ' + pick(1000) + '\n', 'utf16le'))
    if (conversion === 'eol-before') {
      await change(attrs, null)
      await change(converted, 'edited ' + pick(1000) + '\n')
    }
    if (interrupt) {
      for (let i = 0; i < 3; i++) await change(join(root, 'extra-' + i), String(pick(99)))
    }
    service.onSessionEvent(session, { seq: 2, type: 'turn/end', data: { turn: 1 } })
    if (uncertain) {
      if (uncertain === 'pending-write') {
        service.onSessionEvent(session, { seq: 3, type: 'turn/start', data: { turn: 2 } })
        await service.onPreExecute(actor, () => 'allow')
        await service.onFsIntent({ path, targetKey: path }, actor, () => ({}), 'fs/write-intent')
      }
      await write(path, 'B' + pick(1000))
      await service.dispose()
      service = open()
      service.onSessionEvent(session, { seq: 4, type: 'turn/start', data: { turn: 3 } })
      await service.onPreExecute(actor, () => 'allow')
      await change(path, 'C' + pick(1000))
      service.onSessionEvent(session, { seq: 5, type: 'turn/end', data: { turn: 3 } })
    }
    const after = await inspect()
    if (uncertain) before.uncertain = after.uncertain
    if (interrupt) {
      const partial = await interruptWrite(join(dataRoot, session.id, 'restore-v2.jsonl'), 1 + pick(2), restore)
      await service.dispose()
      service = open()
      await undo(partial)
      assert.deepEqual(await inspect(), after, '中断后撤销')
    }
    const restored = await restore()
    assert.equal(restored.ok, true, JSON.stringify(restored))
    assert.deepEqual(restored.skipped, uncertain ? [{ path: 'uncertain', reason: uncertain }] : [])
    assert.deepEqual(await inspect(), before, '恢复')
    if (restored.restored) await undo(restored)
    assert.deepEqual(await inspect(), after, '撤销')
  } finally {
    await service.dispose()
  }
}

for (const git of [false, true]) {
  const seeds = git ? [1, 2, 3, 4, 5, 6, 17, 31] : Array.from({ length: 32 }, (_, i) => i + 1)
  for (const seed of seeds) {
    const interrupt = seed % 3 === 0
    test(`${git ? 'Git ' : '文件副本'}随机往返${interrupt ? '，写入中断后重启' : ''}，种子 ${seed}`,
      () => roundTrip(seed, git, interrupt))
  }
}

for (const conversion of ['encoding', 'eol-before']) {
  for (const seed of [2, 3]) test(`Git 随机往返保留原始字节，${conversion}，种子 ${seed}`,
    () => roundTrip(seed, true, seed === 3, conversion))
}
