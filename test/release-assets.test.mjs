import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { listTarball } from '../scripts/build-packs.mjs'

const script = fileURLToPath(new URL('../scripts/release-assets.mjs', import.meta.url))

test('release preparation produces the four desks, the collection and verified checksums, without the full package', t => {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
  const temp = mkdtempSync(join(tmpdir(), 'workbench-release-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const output = join(temp, 'release assets')
  execFileSync(process.execPath, [script, output])

  const names = ['dsh-session-desk', 'dsh-review-desk', 'dsh-usage-desk', 'dsh-guard-desk', 'dsh-desks']
  const archives = names.map(name => `${name}-${version}.tgz`)
  assert.deepEqual(readdirSync(output).sort(), [...archives, 'SHA256SUMS.txt'].sort())
  const checksums = readFileSync(join(output, 'SHA256SUMS.txt'), 'utf8')
  assert.deepEqual(checksums.trimEnd().split('\n').map(line => line.slice(66)).sort(), [...archives].sort())
  execFileSync('shasum', ['-a', '256', '-c', 'SHA256SUMS.txt'], { cwd: output })

  for (const [i, archive] of archives.entries()) {
    const file = listTarball(readFileSync(join(output, archive))).find(entry => entry.path === 'package/package.json')
    const pkg = JSON.parse(file.data)
    assert.equal(pkg.name, names[i])
    assert.equal(pkg.version, version)
    assert.notEqual(pkg.private, true)
  }

  assert.throws(() => execFileSync(process.execPath, [script, output], { stdio: 'pipe' }), /already exists/)
  assert.equal(readFileSync(join(output, 'SHA256SUMS.txt'), 'utf8'), checksums)
})

/** release.yml 里一步的 run 脚本，去掉 YAML 缩进。 */
function workflowStep(name) {
  const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const step = workflow.split(`- name: ${name}\n`)[1]?.split(/^ {6}- /m)[0]
  const body = step?.split('run: |\n')[1]
  assert.ok(body, `release.yml 里没有这一步：${name}`)
  return body.replace(/^ {10}/gm, '')
}

/**
 * 用假的 npm 跑发布那一步。假 npm 的状态：published 是能查到的包，pending 是已提交但还查不到的包（再发报版本已存在，
 * 查到第 pending[名字] 次起可见），fail 是发布时报别的错的包。
 */
function publishStep(t, state, version = '0.4.0') {
  const temp = mkdtempSync(join(tmpdir(), 'desks-publish-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const bin = join(temp, 'bin'), file = join(temp, 'state.json')
  mkdirSync(bin)
  mkdirSync(join(temp, 'out'))
  writeFileSync(file, JSON.stringify({ published: [], pending: {}, fail: [], log: [], latest: {}, ...state }))
  writeFileSync(join(bin, 'npm'), `#!${process.execPath}
const fs = require('node:fs')
const [command, target, field] = process.argv.slice(2)
const state = JSON.parse(fs.readFileSync(${JSON.stringify(file)}))
const save = () => fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify(state))
if (command === 'root') {
  console.log(process.env.TEST_NPM_ROOT)
} else if (command === 'view' && field === 'dist-tags.latest') {
  console.log(state.latest[target] ?? '0.4.0-beta.0')
} else if (command === 'view') {
  const [name, version] = target.split('@')
  if (name in state.pending && --state.pending[name] < 0) { delete state.pending[name]; state.published.push(name) }
  if (state.published.includes(name)) console.log(version)
  save()
} else if (command === 'publish') {
  const name = target.replace(/^.*\\//, '').replace(/-\\d.*$/, '')
  state.log.push({ name, visible: [...state.published], tag: process.argv[process.argv.indexOf('--tag') + 1] })
  save()
  if (name in state.pending) { console.error('npm error 403 You cannot publish over the previously published versions.'); process.exit(1) }
  if (state.fail.includes(name)) { console.error('npm error code ENEEDAUTH'); process.exit(1) }
  state.pending[name] = 1
  save()
} else process.exit(2)
`)
  writeFileSync(join(bin, 'sleep'), '#!/bin/sh\n')
  chmodSync(join(bin, 'npm'), 0o755)
  chmodSync(join(bin, 'sleep'), 0o755)
  const result = spawnSync('bash', ['-e', '-c', workflowStep('发到 npm')], {
    cwd: temp, encoding: 'utf8', env: {
      ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_REF_NAME: `v${version}`,
      TEST_NPM_ROOT: execFileSync('npm', ['root', '-g', '--offline'], {
        cwd: temp, encoding: 'utf8', env: { ...process.env, HOME: temp, npm_config_userconfig: join(temp, 'npmrc') },
      }).trim(),
    },
  })
  return { ...result, state: JSON.parse(readFileSync(file)) }
}

const desks = ['dsh-session-desk', 'dsh-review-desk', 'dsh-usage-desk', 'dsh-guard-desk']

for (const [version, tag] of [['0.4.0', 'latest'], ['0.4.0-beta.1', 'beta']]) {
  test(`${version} 使用 ${tag}，四个台都能查到以后才发合集`, t => {
    // 有的包刚发过测试版，只有 beta 标签。
    const { status, stdout, stderr, state } = publishStep(t, { latest: { [desks[0]]: '' } }, version)
    assert.equal(status, 0, stdout + stderr)
    assert.deepEqual(state.log.map(call => call.name), [...desks, 'dsh-desks'])
    assert.deepEqual([...state.log.at(-1).visible].sort(), [...desks].sort())
    assert.ok(state.log.every(call => call.tag === tag))
  })

  test(`${version} 补传草稿附件后按版本发布 GitHub Release`, t => {
    const dir = mkdtempSync(join(tmpdir(), 'desks-gh-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    mkdirSync(join(dir, 'out'))
    for (const name of [...desks, 'dsh-desks']) writeFileSync(join(dir, 'out', `${name}-${version}.tgz`), '')
    writeFileSync(join(dir, 'out/SHA256SUMS.txt'), '')
    writeFileSync(join(dir, 'gh'), `#!/bin/bash
echo "$*" >> calls
case "$2" in
  view) echo true ;;
  upload) exit "$UPLOAD_STATUS" ;;
  edit) exit 0 ;;
  *) exit 2 ;;
esac
`, { mode: 0o755 })
    for (const failure of [1, 0]) {
      writeFileSync(join(dir, 'calls'), '')
      const result = spawnSync('bash', ['-e', '-c', workflowStep('建 GitHub Release')], {
        cwd: dir, encoding: 'utf8',
        env: { PATH: `${dir}:/usr/bin:/bin`, GITHUB_REF_NAME: `v${version}`, UPLOAD_STATUS: String(failure) },
      })
      const calls = readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n')
      assert.equal(result.status, failure, result.stderr)
      assert.deepEqual(calls.map(call => call.split(' ')[1]), failure ? ['view', 'upload'] : ['view', 'upload', 'edit'])
      assert.equal(calls[1].match(/\.tgz/g)?.length, 5)
      assert.ok(calls[1].includes('SHA256SUMS.txt'))
      if (!failure) {
        assert.ok(calls[2].includes('--draft=false'))
        assert.ok(calls[2].includes(`--prerelease=${tag === 'beta'}`))
      }
    }
  })
}

test('任一包的 latest 更新时，在发布第一个台之前停止', t => {
  for (const [version, newer] of [['0.4.9', '0.4.10'], ['0.4.0-beta.1', '0.4.0']]) {
    const { status, state } = publishStep(t, { latest: { 'dsh-desks': newer } }, version)
    assert.notEqual(status, 0)
    assert.deepEqual(state.log, [])
  }
})

test('重跑发版流程：能查到的跳过，已提交但还查不到的不算失败', t => {
  const { status, stdout, state } = publishStep(t, { published: desks.slice(0, 2), pending: { 'dsh-usage-desk': 3 } })
  assert.equal(status, 0, stdout)
  assert.deepEqual(state.log.map(call => call.name), ['dsh-usage-desk', 'dsh-guard-desk', 'dsh-desks'])
  assert.ok(state.published.includes('dsh-desks'))
})

test('发版流程遇到别的发布错误就停下，不发合集；一直查不到时也不发合集', t => {
  const failed = publishStep(t, { fail: ['dsh-review-desk'] })
  assert.notEqual(failed.status, 0)
  assert.deepEqual(failed.state.log.map(call => call.name), desks.slice(0, 2))
  const stuck = publishStep(t, { pending: { 'dsh-guard-desk': 1000 } })
  assert.notEqual(stuck.status, 0)
  assert.ok(!stuck.state.log.some(call => call.name === 'dsh-desks'))
})

test('发版和 PR 工作流都跑整套测试，推送分支时不重复跑，并且不拿本机 App 跑测试', () => {
  const release = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')
  const check = workflowStep('检查')
  assert.match(check, /scripts\/build-client\.mjs/)
  assert.match(check, /test\/\*\.test\.mjs/)
  assert.doesNotMatch(check, /test\/\{/)
  assert.ok(release.indexOf('- name: 检查') < release.indexOf('- name: 发到 npm'))
  assert.doesNotMatch(ci, /\n {2}push:/)
  assert.match(ci, /\n {2}pull_request:/)
  assert.match(ci, /scripts\/build-client\.mjs/)
  assert.match(ci, /test\/\*\.test\.mjs/)
  assert.doesNotMatch(ci, /npm publish/)
  for (const workflow of [release, ci]) {
    assert.match(workflow, /DSH_APP:/)
    assert.match(workflow, /DSH_PROTOCOL_APP:/)
    assert.match(workflow, /runs-on: macos-26/)
    assert.match(workflow, /timeout-minutes:/)
    // job 级 env 不能使用 runner 上下文，GitHub 会判定整个工作流无效。
    assert.doesNotMatch(workflow.slice(0, workflow.indexOf('\n    steps:')), /\$\{\{[^}]*\brunner\./)
  }
})
