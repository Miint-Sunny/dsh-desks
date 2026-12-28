#!/usr/bin/env node
/**
 * 会话迁移的命令行入口：DSH App 退出时，把一个工作区整组搬到另一个文件夹，或撤回。
 *
 *   node scripts/workspace-move.mjs plan  --from <工作区 id 或文件夹> --to <文件夹> [--home <DSH_HOME>] [--memory-max-bytes <字节数>] [--json]
 *   node scripts/workspace-move.mjs apply --from … --to … --yes [--home …] [--memory-max-bytes <字节数>]
 *   node scripts/workspace-move.mjs undo  --move <moveId> --yes [--home …]
 *   node scripts/workspace-move.mjs check [--home …]     用 App 自己的代码核对一遍
 *   node scripts/workspace-move.mjs list  [--home …]     以前的迁移和状态
 *
 * --home 默认 $DSH_HOME，没设时 ~/.dsh。apply 动手前后各用 App 自己的代码（lib/workspace-move-appcheck.mjs）
 * 核对一次：动手前读不了就不动；动手后核对不过（读不了，或被搬会话的事件变了）就自动撤回。
 * 机器上没有 DSH App 时跳过这两次核对，只做模块自己的自查。
 * 退出码：0 成功；1 出错；2 有阻碍或没加 --yes（什么都没改）。
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { compareAppChecks, runAppCheck } from '../lib/workspace-move-check.js'
import { dshHomeDir } from '../lib/data-dir.js'
import { parseMemoryConfig } from '../lib/memory-store.js'
import { applyWorkspaceMove, planWorkspaceMove, undoWorkspaceMove } from '../lib/workspace-move.js'
import { mainFolder } from '../lib/workspace-move-registry.js'

const APP_BINARY = join(process.env.DSH_APP ?? '/Applications/DeepSeek Harness.app', 'Contents/MacOS/DeepSeek Harness')

const [command, ...rest] = process.argv.slice(2)
const options = Object.create(null)
const flags = new Set(['json', 'yes'])
const parameters = new Set(['home', 'from', 'to', 'move', 'memory-max-bytes'])
let optionError
for (let i = 0; i < rest.length; i++) {
  const arg = rest[i]
  const name = arg.slice(2)
  if (!arg.startsWith('--') || Object.hasOwn(options, name) || (!flags.has(name) && !parameters.has(name))) {
    optionError = '命令行参数未知或重复。'
    break
  }
  if (flags.has(name)) options[name] = true
  else {
    const value = rest[++i]
    if (!value?.trim() || value.startsWith('--')) { optionError = `参数 --${name} 缺少值。`; break }
    options[name] = value
  }
}
const home = options.home ?? dshHomeDir()
const say = text => process.stdout.write(`${text}\n`)
const kb = bytes => `${Math.ceil(bytes / 1024)} KB`

/** --from 可以是工作区 id，也可以是它的文件夹。 */
function workspaceIdOf(from) {
  const registry = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8'))
  if (registry.tables.workspaces[from] !== undefined) return from
  let real
  try { real = realpathSync(from) } catch { real = from } // 旧文件夹可能已经不在了，按原样比
  // 0.4 允许几个工作区用同一个主文件夹，取登记顺序中的第一个；要指定另一个时写工作区 id。
  const found = registry.global.workspaceIds.find(id => [real, from].includes(mainFolder(registry, id)))
  if (found === undefined) throw new Error(`未找到工作区：${from}`)
  return found
}

/** 用 App 自己的代码核对；机器上没有 App 时 undefined。 */
const appCheck = () => runAppCheck({ home, appBinary: APP_BINARY })

function describe(plan) {
  const target = plan.target.kind === 'workspace' ? `并入工作区“${plan.target.title}”` : '新文件夹，工作区改用此文件夹'
  say(`将迁移：“${plan.source.title}”（${plan.source.path}）→ ${plan.target.path}（${target}）`)
  say(`会话 ${plan.counts.sessions} 个（其中分叉 ${plan.counts.forks} 个、归档 ${plan.counts.archived} 个），子智能体会话 ${plan.counts.subagents} 个，共 ${kb(plan.bytes)}`)
  say(`迁移后：“${plan.result.title}”，${plan.result.sessionIds.length} 个会话`)
  const memory = { move: '迁移', none: '不迁移', conflict: '新位置已有一份，不合并', unreadable: '目录内容或文件开头不符，不迁移' }[plan.workbench.memory.action]
  const trust = { replace: '改为新路径', 'drop-source': '移除旧路径', none: '不涉及' }[plan.workbench.trust.action]
  const retained = plan.warnings.find(item => item.code === 'checkpoints-retained')
  say(retained?.message ?? '原文件夹保留 0 个检查点。')
  say(`项目记忆：${memory}，工作区信任：${trust}`)
  for (const item of plan.workbench.untouched) say(`不会更新：${item.file}（${item.mentions} 处提到旧路径）`)
  for (const item of plan.blockers) say(`阻碍：${item.message}`)
  for (const item of plan.warnings) if (item !== retained) say(`提醒：${item.message}`)
}


async function main() {
  if (optionError) throw new Error(optionError)
  if (command === 'plan' || command === 'apply') {
    if (!options.from || !options.to) {
      const missing = [!options.from && '--from', !options.to && '--to'].filter(Boolean)
      throw new Error(`缺少参数 ${missing.join(' 和 ')}。`)
    }
    const supplied = Object.hasOwn(options, 'memory-max-bytes')
    const { maxBytes: memoryMaxBytes } = parseMemoryConfig(supplied ? { maxBytes: Number(options['memory-max-bytes']) } : {})
    const workspaceId = workspaceIdOf(options.from)
    const preview = () => planWorkspaceMove({ home, workspaceId, targetPath: options.to, memoryMaxBytes })
    let plan = await preview()
    if (!supplied && plan.workbench.memory.action === 'move') {
      plan.warnings.push({ code: 'memory-limit-default', message: `命令行迁移无法读取 DSH 中设置的记忆上限，按默认值 ${memoryMaxBytes} 字节核对。如已修改过该上限，请在 plan 和 apply 中指定 --memory-max-bytes。` })
    }
    if (command === 'plan' && options.json) {
      say(JSON.stringify(plan, null, 2))
      return plan.blockers.length > 0 ? 2 : 0
    }
    describe(plan)
    if (plan.blockers.length > 0) return 2
    if (command === 'plan') return 0
    if (!options.yes) {
      say('未执行任何操作。确认无误后添加 --yes 重新运行。')
      return 2
    }
    const before = await appCheck()
    if (before !== undefined && !before.ok) {
      say(`未执行任何操作：DSH 桌面端当前无法读取此 DSH_HOME：${before.error}`)
      return 2
    }
    // DSH 0.4 第一次读旧数据时会改写工作区登记的格式，核对以后按改写过的登记再预览一次。
    if (before !== undefined) plan = await preview()
    const { moveId, moveDir } = await applyWorkspaceMove({ home, plan })
    say(`moveId: ${moveId}`)
    say(`备份和记录：${moveDir}`)
    if (before === undefined) {
      say('未找到 DSH 桌面端，未使用其代码核对。可用环境变量 DSH_APP 指定 DSH 桌面端的位置。')
      return 0
    }
    const problem = compareAppChecks(before, await appCheck(), plan.sessions.map(item => item.id), plan)
    if (problem !== undefined) {
      await undoWorkspaceMove({ home, moveId, failedApply: true })
      say(`DSH 桌面端核对未通过，已自动撤销迁移：${problem}`)
      return 1
    }
    say(`DSH 桌面端核对通过。已核对 ${plan.sessions.length} 个会话的内容和工作区归属，所有会话均已通过写锁检查。`)
    return 0
  }
  if (command === 'undo') {
    if (!options.move) throw new Error('缺少参数 --move。')
    if (!options.yes) {
      say('未执行任何操作。确认撤销后添加 --yes 重新运行。')
      return 2
    }
    await undoWorkspaceMove({ home, moveId: options.move })
    say(`已撤销迁移 ${options.move}。`)
    const report = await appCheck()
    if (report !== undefined) say(report.ok ? 'DSH 桌面端核对通过。' : `DSH 桌面端核对未通过：${report.error}`)
    return report === undefined || report.ok ? 0 : 1
  }
  if (command === 'check') {
    const report = await appCheck()
    if (report === undefined) throw new Error('未找到 DSH 桌面端。可用环境变量 DSH_APP 指定 DSH 桌面端的位置。')
    say(JSON.stringify(report, null, 2))
    return report.ok ? 0 : 1
  }
  if (command === 'list') {
    const moves = join(home, 'dsh-workbench', 'workspace-moves')
    for (const id of existsSync(moves) ? readdirSync(moves).sort() : []) {
      let status = '?'
      try { status = JSON.parse(readFileSync(join(moves, id, 'journal.json'), 'utf8')).status } catch { status = '记录不完整' } // 列表只是看看，坏的照样列出来
      say(`${id}  ${status}`)
    }
    return 0
  }
  say('用法：node scripts/workspace-move.mjs <plan|apply|undo|check|list> [选项]')
  return 1
}

main().then(code => { process.exitCode = code }, (error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = error?.code === 'app-running' ? 2 : 1
})
