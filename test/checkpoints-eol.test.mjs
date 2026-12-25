/** 检查点按工作区原始字节保存 Git 会转换的文件。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeCheckpointsConfig } from '../lib/checkpoints-state.js'
import { createLocalCheckpointsService, createLocalSubprocess, runGit } from './checkpoints-spawn.mjs'

const write = (path, text) => writeFile(path, text, 'utf8')

/**
 * 搭一个 git 仓库的服务场景，带可选的 .gitattributes 和 core.autocrlf。
 * @param {{ attributes?: string, autocrlf?: string }} [options]
 * @returns 情景。
 */
async function eolScenario(options = {}) {
  const work = mkdtempSync(join(tmpdir(), 'dwb-eol-'))
  const repo = join(work, 'repo')
  const made = await runGit(work, ['init', repo])
  assert.equal(made.exitCode, 0, made.stderr)
  if (options.attributes !== undefined) await write(join(repo, '.gitattributes'), options.attributes)
  if (options.autocrlf !== undefined) {
    const set = await runGit(repo, ['config', 'core.autocrlf', options.autocrlf])
    assert.equal(set.exitCode, 0, set.stderr)
  }
  const home = join(work, 'dsh-home')
  writeCheckpointsConfig(join(home, 'dsh-workbench'), { keepDays: 14, maxStoreMB: 2048, skipPresets: [], waitSeconds: 5, maxFileMB: 2 })
  const service = createLocalCheckpointsService({
    subprocess: createLocalSubprocess({ home: join(work, 'git-home') }),
    agents: { get: () => undefined },
    dataRoot: join(home, 'dsh-workbench', 'checkpoints'),
    configDir: join(home, 'dsh-workbench'),
    logger: { warn: () => {}, info: () => {} },
  })
  return { work, repo, service, log: join(home, 'dsh-workbench', 'checkpoints', 's1', 'checkpoints-v2.jsonl') }
}

/** 起一轮并等检查点存完。 */
async function startTurn(service, cwd) {
  service.onSessionEvent({ id: 's1', header: { cwd } }, { type: 'turn/start', seq: 10, data: { turn: 1 } })
  await service.onPreExecute({ agent: { session: { id: 's1' } } }, () => 'ok')
}

for (const [name, config] of [
  ['text=auto', { attributes: '* text=auto\n' }],
  ['eol=lf', { attributes: '*.txt text eol=lf\n' }],
  ['autocrlf=input', { autocrlf: 'input' }],
  ['autocrlf=true', { autocrlf: 'true' }],
  ['无属性', {}],
]) test('恢复仅换行发生变化的文件并保留原始字节，' + name, async t => {
  const scene = await eolScenario(config)
  t.after(() => rm(scene.work, { recursive: true, force: true }))
  const file = join(scene.repo, 'win.txt'), before = 'line1\r\nline2\r\nlast'
  await write(file, before)
  assert.equal((await runGit(scene.repo, ['add', 'win.txt'])).exitCode, 0)
  await startTurn(scene.service, scene.repo)
  await write(file, before.replaceAll('\r\n', '\n'))
  const preview = await (await scene.service.preview('s1', 1)).json()
  assert.deepEqual(preview.files.map(row => [row.path, row.action]), [['win.txt', 'restore']])
  assert.ok(!preview.notes.includes('lfs-or-filters'))
  const restored = await (await scene.service.restore('s1', 1)).json()
  assert.equal(restored.restored, 1)
  assert.equal(await readFile(file, 'utf8'), before)
})

test('旧检查点无法核对原始编码和换行时逐项跳过，仍恢复普通文件', async t => {
  const scene = await eolScenario({ attributes: '*.txt text eol=crlf\n*.utf working-tree-encoding=UTF-16LE\n' })
  t.after(() => rm(scene.work, { recursive: true, force: true }))
  for (const path of ['a.txt', 'plain']) await write(join(scene.repo, path), 'base\n')
  await writeFile(join(scene.repo, 'b.utf'), Buffer.from('base\n', 'utf16le'))
  await startTurn(scene.service, scene.repo)
  const entry = JSON.parse(await readFile(scene.log, 'utf8'))
  delete entry.rawBytes
  await write(scene.log, JSON.stringify(entry) + '\n')
  await rm(join(scene.repo, '.gitattributes'))
  for (const path of ['a.txt', 'b.utf', 'plain']) await write(join(scene.repo, path), 'changed\n')
  const preview = await (await scene.service.preview('s1', 1)).json()
  const result = await (await scene.service.restore('s1', 1)).json()
  for (const path of ['a.txt', 'b.utf']) {
    assert.ok(preview.files.some(row => row.path === path && row.action === 'skip' && row.reason === 'unverified-bytes'))
    assert.ok(result.skipped.some(item => item.path === path && item.reason === 'unverified-bytes'))
    assert.equal(await readFile(join(scene.repo, path), 'utf8'), 'changed\n')
  }
  assert.equal(await readFile(join(scene.repo, 'plain'), 'utf8'), 'base\n')
})

test('保存时被忽略的文件在预览和结果中列出，解除忽略也不删除它', async t => {
  const scene = await eolScenario()
  t.after(() => rm(scene.work, { recursive: true, force: true }))
  const file = join(scene.repo, 'draft'), ignore = join(scene.repo, '.gitignore')
  await write(ignore, 'draft\n')
  await write(file, 'old')
  await startTurn(scene.service, scene.repo)
  await rm(ignore)
  await write(file, 'new')
  const preview = await (await scene.service.preview('s1', 1)).json()
  assert.ok(preview.files.some(row => row.path === 'draft' && row.action === 'skip' && row.reason === 'ignored-before'))
  const result = await (await scene.service.restore('s1', 1)).json()
  assert.deepEqual(result.skipped, [{ path: 'draft', reason: 'ignored-before' }])
  assert.equal(await readFile(file, 'utf8'), 'new')
})

test('暂存后改变属性，检查点仍取工作区字节而非旧索引对象', async t => {
  const scene = await eolScenario({ attributes: '*.txt text eol=crlf\n' })
  t.after(() => rm(scene.work, { recursive: true, force: true }))
  const file = join(scene.repo, 'note.txt')
  await write(file, 'original\r\n')
  await utimes(file, 1000000, 1000000)
  assert.equal((await runGit(scene.repo, ['add', '-A'])).exitCode, 0)
  await write(join(scene.repo, '.gitattributes'), '*.txt -text\n')
  await startTurn(scene.service, scene.repo)
  await write(file, 'edited\n')
  assert.equal((await (await scene.service.restore('s1', 1)).json()).restored, 1)
  assert.equal(await readFile(file, 'utf8'), 'original\r\n')
})

test('私有索引仍受仓库属性影响时，保留同内容的文件和替换原文件的目录', async t => {
  const scene = await eolScenario()
  t.after(() => rm(scene.work, { recursive: true, force: true }))
  const attrs = join(scene.repo, '.git/info/attributes')
  const same = join(scene.repo, 'same.txt'), replaced = join(scene.repo, 'replaced.txt')
  await write(attrs, '*.txt text eol=crlf\n')
  await write(same, 'saved\r\n')
  await write(replaced, 'saved\r\n')
  await startTurn(scene.service, scene.repo)
  await rm(attrs)
  await write(same, 'saved\n')
  await rm(replaced)
  await mkdir(replaced)
  await write(join(replaced, 'draft'), 'user')
  const preview = await (await scene.service.preview('s1', 1)).json()
  const result = await (await scene.service.restore('s1', 1)).json()
  assert.equal(await readFile(join(replaced, 'draft'), 'utf8'), 'user')
  for (const path of ['same.txt', 'replaced.txt']) {
    assert.ok(preview.files.some(item => item.path === path && item.reason === 'unverified-bytes'))
    assert.ok(result.skipped.some(item => item.path === path && item.reason === 'unverified-bytes'))
  }
})

test('无法停用的编码转换不阻断其他文件保存和恢复', async t => {
  const scene = await eolScenario()
  t.after(() => rm(scene.work, { recursive: true, force: true }))
  const attrs = join(scene.repo, '.git/info/attributes')
  const bad = join(scene.repo, 'note.txt'), plain = join(scene.repo, 'plain')
  await write(attrs, '*.txt working-tree-encoding=UTF-16LE\n')
  await writeFile(bad, Buffer.from([0xff]))
  await write(plain, 'before')
  await startTurn(scene.service, scene.repo)
  await write(bad, 'local')
  await write(plain, 'after')
  const preview = await (await scene.service.preview('s1', 1)).json()
  assert.equal(preview.ok, true)
  assert.ok(preview.files.some(row => row.path === 'note.txt' && row.reason === 'unverified-bytes'))
  const result = await (await scene.service.restore('s1', 1, preview.version, preview.cwd, preview.manifest)).json()
  assert.equal(result.restored, 1)
  assert.deepEqual(result.skipped, [{ path: 'note.txt', reason: 'unverified-bytes' }])
  assert.equal(await readFile(plain, 'utf8'), 'before')
  assert.equal(await readFile(bad, 'utf8'), 'local')
})
