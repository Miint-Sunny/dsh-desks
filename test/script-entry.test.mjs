import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tempDirSync } from './helpers/temp-dir.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

function run(args, options = {}) {
  return spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 60_000, ...options })
}

function publicScript(name) {
  return join(root, 'scripts', `${name}.mjs`)
}

test('经目录软链接或脚本软链接调用 public-release.mjs 时照常执行各命令', t => {
  const temp = tempDirSync('public-entry-'), linkDir = join(temp, 'checkout-link')
  symlinkSync(root, linkDir, 'dir')
  const scriptLink = join(temp, 'public-release-link.mjs')
  symlinkSync(publicScript('public-release'), scriptLink)
  const emptyTarget = join(temp, 'empty-target')
  mkdirSync(emptyTarget)

  for (const script of [join(linkDir, 'scripts/public-release.mjs'), scriptLink]) {
    const verify = run([script, 'verify-packages', emptyTarget])
    assert.notEqual(verify.status, 0, script)
    assert.ok((verify.stdout + verify.stderr).length > 0, script)

    const unknown = run([script, 'unknown-command'])
    assert.equal(unknown.status, 1, script)
    assert.match(unknown.stderr, /Usage: public-release\.mjs/)
  }

  const fixture = join(temp, 'fixture')
  mkdirSync(fixture)
  writeFileSync(join(fixture, 'public-files.json'), JSON.stringify({
    version: 1, directory: 'sample', sourceFiles: [], packageFiles: { '.': ['index.js'] },
  }))
  writeFileSync(join(fixture, 'package.json'), JSON.stringify({ files: ['index.js'] }))
  writeFileSync(join(fixture, 'index.js'), 'export default 1\n')
  for (const args of [['init', '-q'], ['add', 'public-files.json', 'package.json', 'index.js']]) {
    const git = spawnSync('git', args, { cwd: fixture, encoding: 'utf8' })
    assert.equal(git.status, 0, git.stderr)
  }
  const checked = run([join(linkDir, 'scripts/public-release.mjs'), 'check', fixture])
  assert.equal(checked.status, 0, checked.stderr)
  assert.deepEqual(JSON.parse(checked.stdout), { files: 2, findings: 0 })
})

test('经软链接调用 mock-standalone.mjs 时执行参数检查和生成', { skip: !existsSync(publicScript('mock-standalone')) && 'scripts/mock-standalone.mjs 只在开发仓库里' }, t => {
  const temp = tempDirSync('mock-entry-'), linkDir = join(temp, 'checkout-link')
  symlinkSync(root, linkDir, 'dir')
  const scriptLink = join(temp, 'mock-link.mjs')
  symlinkSync(publicScript('mock-standalone'), scriptLink)

  for (const script of [join(linkDir, 'scripts/mock-standalone.mjs'), scriptLink]) {
    const missing = run([script])
    assert.equal(missing.status, 2)
    assert.match(missing.stderr, /用法/)
  }

  const input = join(temp, 'page.html'), output = join(temp, 'standalone.html')
  writeFileSync(input, '<!doctype html><html><body><p>sample</p></body></html>\n')
  const made = run([join(linkDir, 'scripts/mock-standalone.mjs'), input, output])
  assert.equal(made.status, 0, made.stderr)
  assert.match(readFileSync(output, 'utf8'), /<p>sample<\/p>/)
})

test('经软链接调用 model-capabilities.mjs 时执行参数校验和本地更新', async t => {
  const temp = tempDirSync('cap-entry-')
  const scriptLink = join(temp, 'capabilities-link.mjs')
  symlinkSync(publicScript('model-capabilities'), scriptLink)
  for (const script of [join(temp, 'scripts/link.mjs'), scriptLink]) {
    if (script.includes('/scripts/')) {
      mkdirSync(join(temp, 'scripts'))
      symlinkSync(publicScript('model-capabilities'), script)
    }
    const badDate = run([script, 'update', '--date', 'tomorrow'])
    assert.equal(badDate.status, 1, badDate.stderr)
    assert.match(badDate.stderr, /日期/)
  }

  const fixture = join(temp, 'fixture')
  const files = ['scripts/model-capabilities.mjs', 'lib/atomic-file.js', 'lib/data-dir.js', 'lib/model-key.js', 'lib/model-settings/capabilities.js', 'lib/model-settings/capabilities-generated.js', 'lib/model-settings/capabilities-source.js']
  for (const file of files) {
    mkdirSync(dirname(join(fixture, file)), { recursive: true })
    copyFileSync(join(root, file), join(fixture, file))
  }
  const before = readFileSync(join(fixture, 'lib/model-settings/capabilities-generated.js'), 'utf8')
  const modelsDev = join(temp, 'models-dev.json'), openRouter = join(temp, 'openrouter.json')
  writeFileSync(modelsDev, JSON.stringify({
    deepseek: { models: { a: { id: 'deepseek-symlink-fixture', limit: { context: 1000, output: 100 }, modalities: { input: ['text'] } } } },
  }))
  writeFileSync(openRouter, JSON.stringify({ data: [{ id: 'other/openrouter-fixture', context_length: 2000 }] }))
  const linkFixture = join(temp, 'fixture-link')
  symlinkSync(fixture, linkFixture, 'dir')
  const updated = run([
    join(linkFixture, 'scripts/model-capabilities.mjs'), 'update',
    '--input', modelsDev, '--openrouter', openRouter, '--date', '2026-12-06',
  ])
  assert.equal(updated.status, 0, updated.stderr)
  const after = readFileSync(join(fixture, 'lib/model-settings/capabilities-generated.js'), 'utf8')
  assert.notEqual(after, before)
  assert.match(after, /deepseek-symlink-fixture/)
})

test('被其他模块 import 时不执行三个脚本的命令行入口', t => {
  const dir = tempDirSync('entry-import-'), entry = join(dir, 'entry.mjs')
  const urls = ['public-release', 'mock-standalone', 'model-capabilities']
    .filter(name => existsSync(publicScript(name)))
    .map(name => new URL(`../scripts/${name}.mjs`, import.meta.url).href)
  writeFileSync(entry, `for (const url of ${JSON.stringify(urls)}) await import(url)\nconsole.log('import-only-ok')\n`)
  const result = run([resolve(entry)], { cwd: root })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), 'import-only-ok')
})
