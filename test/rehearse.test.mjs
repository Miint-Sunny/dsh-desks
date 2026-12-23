/** 只用演练脚本的清理片段。进程、监听端口和登录都由测试提供。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const path = new URL('../scripts/rehearse.sh', import.meta.url)
const script = existsSync(path) ? readFileSync(path, 'utf8') : undefined
const local = { skip: script === undefined ? '演练脚本只在开发检出中提供' : false }

test('演练清理仅匹配完整的 profile 参数，不能误选同前缀的另一场', local, () => {
  const collect = script.match(/^collect\(\) \{[\s\S]*?^\}/m)[0]
  const result = spawnSync('/bin/sh', ['-c', `
    WEB_PID=17 PORT=9999 PROFILE=wbrh1234
    kill() { :; }
    lsof() { :; }
    sleep() { :; }
    pgrep() { return 1; }
    pkill() {
      for pattern in "$@"; do :; done
      printf '%s\\n' 'dsh --profile wbrh1234' 'dsh --profile wbrh1234 --port 9999' 'dsh --profile wbrh12345' 'dsh --profile wbrh1234-extra' | grep -E -e "$pattern"
    }
    ${collect}
    collect
  `], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.stdout.trim().split('\n'), ['dsh --profile wbrh1234', 'dsh --profile wbrh1234 --port 9999'])
})

for (const failed of ['wait_up', 'login']) test('演练启动后 ' + failed + ' 失败仍执行完整清理', local, () => {
  const fragment = script.match(/^WEB_PID=\$!\n(trap [^\n]+\nwait_up\nlogin [^\n]+)/m)[1]
  const result = spawnSync('/bin/sh', ['-c', `
    set -eu
    WEB_PID=42 V=fixture
    collect() { echo collected; }
    kill() { :; }
    wait_up() { test "${failed}" != wait_up; }
    login() { test "${failed}" != login; }
    ${fragment}
  `], { encoding: 'utf8' })
  assert.equal(result.status, 1)
  assert.equal(result.stdout.trim(), 'collected')
})

test('FW2-33 同一父目录两场演练彼此独立', local, async () => {
  const { tempDir } = await import('./helpers/temp-dir.mjs')
  const parent = await tempDir('rehearse-runs-')
  const init = script.slice(script.indexOf('V=${1:'), script.indexOf('PORT=$('))
  const start = () => spawnSync('/bin/sh', ['-c', 'set -eu\n' + init + '\n echo "$V"', 'fixture', parent], { encoding: 'utf8' }).stdout.trim()
  const first = start()
  const { writeFile } = await import('node:fs/promises')
  await writeFile(first + '/work/marker', 'first')
  assert.notEqual(start(), first)
  assert.equal(readFileSync(first + '/work/marker', 'utf8'), 'first')
})

test('FW2-34 禁用未生效时演练明确失败', local, () => {
  const check = (log, body) => {
    const start = script.indexOf('\n', script.indexOf('login "$V/work/' + log))
    const part = script.slice(start, script.indexOf('\ncollect', start))
    return spawnSync('/bin/sh', ['-c', `set -eu
V=fixture PORT=1
FEATURES_BEFORE='{"features":[{"id":"tasks"},{"id":"notify"}]}'
curl() { printf '%s' "$1_ignored" >/dev/null; printf '%s' '${body}'; }
${part}`], { encoding: 'utf8' }).status
  }
  assert.notEqual(check('web-notasks.log', '{"features":[{"id":"tasks"},{"id":"notify"}]}'), 0)
  assert.notEqual(check('web-noroot.log', '200'), 0)
  assert.equal(check('web-notasks.log', '{"features":[{"id":"notify"}]}'), 0)
  assert.equal(check('web-noroot.log', '404'), 0)
})
