import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { tempDir } from './helpers/temp-dir.mjs'

const shortcutCheck = ['官方快捷键', 'shortcut-defaults.test.mjs', '工作台声明的默认键']
const autoReviewCheck = ['官方自动审查', 'workspace-guard.test.mjs', '随 App 发布的自动审查']
const entryPoints = [
  ['会话标题', 'session-title-switch-app.test.mjs', '会话标题行开关不会接管或停用 DSH 自带的首条起名'],
  autoReviewCheck,
  shortcutCheck,
]

async function fakeApp() {
  const dir = await tempDir('dwb-app-probe-')
  const app = join(dir, 'Fake.app')
  const binary = join(app, 'Contents/MacOS/DeepSeek Harness')
  const marker = join(dir, 'app-started')
  await mkdir(dirname(binary), { recursive: true })
  await writeFile(binary, '#!/bin/sh\nprintf "started\\n" > "$DWB_APP_PROBE_MARKER"\nprintf "[]\\n"\n', { mode: 0o700 })
  return { app, marker }
}

function runAppTest({ app, marker }, file, name) {
  const env = { ...process.env, DSH_APP: app, DSH_PROTOCOL_APP: app, DWB_APP_PROBE_MARKER: marker }
  // 子进程在命令行指定自己的报告格式和测试名。
  delete env.NODE_OPTIONS
  delete env.NODE_TEST_CONTEXT
  return spawnSync(process.execPath, [
    '--test', '--test-reporter=tap', '--test-name-pattern', name,
    fileURLToPath(new URL(file, import.meta.url)),
  ], { encoding: 'utf8', env, timeout: 20_000 })
}

async function scriptPathFixture(linked) {
  const { app } = await fakeApp()
  const dir = dirname(app)
  const repository = join(dir, '工作台 空格 %23 #')
  const helpers = join(repository, 'test/helpers')
  await mkdir(helpers, { recursive: true })
  await mkdir(join(repository, 'lib'))
  for (const file of ['dsh-app.mjs', 'probe-dsh-app.mjs']) {
    await copyFile(new URL(`helpers/${file}`, import.meta.url), join(helpers, file))
  }
  await writeFile(join(helpers, 'dsh-app-seed.mjs'), 'seed fixture')
  await writeFile(join(repository, 'lib/workspace-move-appcheck.mjs'), 'appcheck fixture')
  const framework = join(app, 'Contents/Frameworks/Electron Framework.framework/Electron Framework')
  await mkdir(dirname(framework), { recursive: true })
  await writeFile(framework, 'fixture')
  await writeFile(join(app, 'Contents/MacOS/DeepSeek Harness'), `#!/usr/bin/env node
const { readFileSync } = require('node:fs')
const script = process.argv[2]
console.log(JSON.stringify({
  script,
  content: readFileSync(script, 'utf8'),
  home: process.env.DWB_SEED_HOME ?? process.env.DWB_MOVE_HOME,
  spec: process.env.DWB_SEED_SPEC && JSON.parse(process.env.DWB_SEED_SPEC),
}))
`)
  const root = linked ? join(dir, '软链 空格 %23 #') : repository
  if (linked) await symlink(repository, root, 'dir')
  return { app, root, home: join(dir, '测试 home %23 #') }
}

for (const linked of [false, true]) {
  for (const [method, script, content] of [
    ['seedHome', 'test/helpers/dsh-app-seed.mjs', 'seed fixture'],
    ['appCheck', 'lib/workspace-move-appcheck.mjs', 'appcheck fixture'],
  ]) {
    test(`fix#331 ${method} 从含中文、空格、百分号和井号的${linked ? '软链' : '普通'}路径传入可读脚本`, { skip: process.platform === 'win32' }, async () => {
      const fixture = await scriptPathFixture(linked)
      const env = { ...process.env, DSH_APP: fixture.app }
      delete env.NODE_OPTIONS
      delete env.NODE_TEST_CONTEXT
      const result = spawnSync(process.execPath, [
        '--preserve-symlinks', '--input-type=module', '-e', `
const helper = await import(process.argv[1])
console.log(JSON.stringify(helper[process.argv[2]](process.argv[3], { folders: ['测试'] })))
`,
        pathToFileURL(join(fixture.root, 'test/helpers/dsh-app.mjs')).href, method, fixture.home,
      ], { encoding: 'utf8', env, timeout: 20_000 })
      assert.ifError(result.error)
      assert.equal(result.status, 0, result.stdout + result.stderr)
      const actual = JSON.parse(result.stdout)
      assert.equal(actual.script, join(fixture.root, script))
      assert.equal(actual.content, content)
      assert.equal(actual.home, fixture.home)
      if (method === 'seedHome') assert.deepEqual(actual.spec, { folders: ['测试'] })
    })
  }
}

for (const [label, file, name] of entryPoints) {
  test(`${label}在读不到 Electron 框架时跳过，不启动 App`, { skip: process.platform === 'win32' }, async () => {
    const fixture = await fakeApp()
    const result = runAppTest(fixture, file, name)
    assert.ifError(result.error)
    assert.equal(existsSync(fixture.marker), false, '没有框架时不执行 App 二进制')
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, /# SKIP 读不到正式 App 的 Electron 框架/)
  })
}

for (const [label, file, name] of [shortcutCheck, autoReviewCheck]) {
  test(`Electron 框架可读时继续执行${label}`, { skip: process.platform === 'win32' }, async () => {
    const fixture = await fakeApp()
    const framework = join(fixture.app, 'Contents/Frameworks/Electron Framework.framework/Electron Framework')
    await mkdir(dirname(framework), { recursive: true })
    await writeFile(framework, 'fixture')
    const result = runAppTest(fixture, file, name)
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.equal(existsSync(fixture.marker), true)
  })
}
