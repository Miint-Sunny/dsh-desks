import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './temp-dir.mjs'

/** 空工作区的 workspace v2 登记表，不需要桌面 App。 */
export async function emptyWorkspace(root) {
  const home = realpathSync(root ?? await tempDir('dwb-empty-move-'))
  const id = 'w1'
  const old = join(home, '旧文件夹')
  const work = join(home, 'new folder')
  for (const path of [old, work, join(home, 'sessions'), join(home, 'storages')]) mkdirSync(path)
  const registry = {
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, workspaceIds: [id], defaultWorkspaceId: id },
    tables: { workspaces: { [id]: { title: '旧文件夹', path: old, sessionIds: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' } } },
  }
  writeFileSync(join(home, 'storages', 'workspace.json'), JSON.stringify(registry))
  return { home, old, work, id }
}

/** 用历史版本实际生成迁移记录，供当前版本撤销或恢复。 */
export async function previousWorkspaceMove(t, rev = '481693cdf2b933338a7341832d15b24b8d17e4d9') {
  try { execFileSync('git', ['cat-file', '-e', rev], { stdio: 'ignore' }) }
  catch { return t.skip('baseline Git revision unavailable') }
  const dir = await tempDir('dwb-legacy-release-')
  const archive = execFileSync('git', ['archive', rev, 'package.json', 'lib'], { maxBuffer: 32 * 1024 * 1024 })
  // tar 读到结束标记就能退出，不让父进程继续向已关闭的管道写尾部填充。
  const file = join(dir, 'release.tar')
  writeFileSync(file, archive)
  execFileSync('tar', ['-xf', file, '-C', dir])
  const moduleUrl = pathToFileURL(join(dir, 'lib/workspace-move.js')).href
  return { ...await import(moduleUrl), moduleUrl }
}
