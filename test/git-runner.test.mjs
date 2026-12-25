import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { runGit } from './checkpoints-spawn.mjs'
import { tempDir } from './helpers/temp-dir.mjs'

test('插件只通过共用运行器启动 Git', async () => {
  // 包括直接调用、可执行文件解析、命令字符串、命令数组和 subprocess 的 argv。
  const direct = /(?:[(\[]|\b(?:const|let|var)\s+\w+\s*=)\s*['"`](?:[^'"`\n]*[/\\])?git(?:\.exe)?['"`]/i
  const shell = /(?:\b(?:exec|spawn|execFile)(?:Sync)?\s*\(|['"`]-c['"`]\s*,)\s*['"`](?:[^'"`\n]*[/\\])?git\s/i
  const violations = []
  for (const base of ['lib', 'src']) {
    for (const item of await readdir(base, { recursive: true })) {
      if (!/\.[cm]?[jt]sx?$/.test(item)) continue
      const path = join(base, item)
      if (path === join('lib', 'git-runner.js') || path === join('lib', 'client.js')) continue
      const source = await readFile(path, 'utf8')
      if (direct.test(source) || shell.test(source)) violations.push(path)
    }
  }
  assert.deepEqual(violations, [], '请通过 lib/git-runner.js 执行 Git 命令')
})

test('轮次快照按字节读取 Git 对象，保留非 UTF-8 内容，超限或取消时拒绝读取', async () => {
  const { gitReadBytes } = await import('../lib/git-runner.js')
  const root = await tempDir('dwb-review-bytes-')
  assert.equal((await runGit(root, ['init'])).exitCode, 0)
  const bytes = Buffer.from([0, 0xff, 0x80, 0x0d, 0x0a])
  const blob = await runGit(root, ['hash-object', '-w', '--stdin'], { stdin: bytes })
  assert.equal(blob.exitCode, 0)
  const args = ['cat-file', 'blob', blob.stdout.trim()]
  assert.deepEqual(await gitReadBytes(root, args, { maxBytes: bytes.length }), bytes)
  await assert.rejects(gitReadBytes(root, args, { maxBytes: bytes.length - 1 }), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })
  await assert.rejects(gitReadBytes(root, args, { signal: AbortSignal.abort() }), { name: 'AbortError' })
})
