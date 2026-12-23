/** 会话内允许的匹配范围。解析失败只影响这次能否代答，不拦截工具执行。 */
import { realpath } from 'node:fs/promises'
import { basename, isAbsolute, sep } from 'node:path'
import { policyHash } from './policy-scope.js'
import { simpleArgv, rulesFail } from './approval-rules-state.js'

// 仅这些完整参数组合可以忽略后续参数。包管理器的 run 另按脚本名分组。
// install 不在内：装包会执行包里的脚本，每个包都要单独确认。
const prefixes = new Set([
  'git status', 'git log', 'git diff', 'git show', 'git add', 'git commit', 'git fetch', 'git pull', 'git push',
  'npm test', 'pnpm test', 'yarn test',
  'cargo build', 'cargo check', 'cargo test', 'cargo clippy', 'cargo fmt',
  'go build', 'go test', 'go vet', 'go fmt',
  'gh pr view', 'gh pr list', 'gh pr status', 'gh pr diff', 'gh pr checks',
  'gh issue view', 'gh issue list', 'gh run view', 'gh run list',
  'gh release view', 'gh release list', 'gh repo view', 'gh repo list',
])
const runners = new Set(['npm', 'pnpm', 'yarn'])
const noSafeArguments = new Set()
// 提权会话只开放 gh 的查看命令组；其余命令即使完全相同也只能逐次确认。
const elevatedSessionPrefixes = new Set([
  'gh pr view', 'gh pr list', 'gh pr status', 'gh pr diff', 'gh pr checks',
  'gh issue view', 'gh issue list', 'gh run view', 'gh run list',
  'gh release view', 'gh release list', 'gh repo view', 'gh repo list',
])
// 只有这些固定参数会沿用子命令范围。路径、编号、参数值和未列出的选项都按整条命令匹配。
const safeArguments = new Map(Object.entries({
  'git status': ['--short', '--branch', '-s', '-b', '-sb', '--porcelain', '--porcelain=v1', '--untracked-files=no'],
  'git log': ['--oneline', '--decorate', '--no-decorate', '--graph', '--stat'],
  'git diff': ['--stat', '--name-only', '--name-status', '--check', '--no-ext-diff'],
  'git show': ['--stat', '--oneline', '--no-patch', '--format=oneline', '--format=short'],
  'cargo build': ['--locked', '--offline', '--quiet', '-q'],
  'cargo check': ['--locked', '--offline', '--quiet', '-q'],
  'cargo test': ['--locked', '--offline', '--quiet', '-q'],
  'cargo clippy': ['--locked', '--offline', '--quiet', '-q'],
  'go build': ['-v'],
  'go test': ['-v', '-count=1'],
  'go vet': ['-v'],
  'npm run': [],
  'pnpm run': [],
  'yarn run': [],
}).map(([key, values]) => [key, new Set(values)]))

// 只识别常见写法，供按钮和事实提示使用。复合命令不会进入子命令匹配。
export function destructiveCommand(command) {
  return command.split(/[;&|\n]/).some(part => {
    const words = part.trim().replace(/["']/g, '').split(/\s+/)
    while (words[0] === 'sudo' || /^[A-Za-z_]\w*=/.test(words[0] ?? '')) words.shift()
    const tool = basename(words[0] ?? '')
    if (['rm', 'rmdir', 'unlink', 'trash'].includes(tool)) return true
    if (tool === 'find') return words.includes('-delete')
    if (tool === 'gh') return words[1] === 'repo' && words[2] === 'delete'
    if (tool !== 'git') return false
    const [action, ...args] = words.slice(['-C', '-c'].includes(words[1]) ? 3 : 1)
    if (action === 'clean' || action === 'rm') return true
    if (action === 'reset') return args.includes('--hard')
    if (action === 'commit') return args.includes('--amend')
    return action === 'push' && args.some(arg =>
      /^(?:[+:]|--force(?:-|=|$)|--delete$|--mirror$|--prune$|-[a-zA-Z]*[fd])/.test(arg))
  })
}

export function commandScope(command, config) {
  if (typeof command !== 'string' || !command.trim() || command.length > config.maxCommandChars)
    rulesFail('unsupported-request')
  if (destructiveCommand(command)) return null
  const exact = { kind: 'exact', command }
  let argv
  try {
    argv = simpleArgv(command, config)
  } catch {
    return exact
  }
  const [tool, action, script] = argv
  if (runners.has(tool) && action === 'run') {
    if (!script || script.startsWith('-')) return exact
    const prefix = [tool, action, script]
    return groupedScope(prefix, argv.slice(prefix.length), exact)
  }
  const prefix = argv.slice(0, tool === 'gh' ? 3 : 2)
  return prefixes.has(prefix.join(' ')) ? groupedScope(prefix, argv.slice(prefix.length), exact) : exact
}

function groupedScope(prefix, args, exact) {
  const key = prefix[1] === 'run' && runners.has(prefix[0]) ? `${prefix[0]} run` : prefix.join(' ')
  const allowed = safeArguments.get(key) ?? noSafeArguments
  if (args.some(arg => !allowed.has(arg))) return exact
  return { kind: 'subcommand', prefix, safeArgs: [...allowed] }
}

/** 提权时仅对完整命中 GitHub 查看命令清单及其安全参数开放会话许可。 */
export function elevatedSessionIssue(scope) {
  const elevated = scope?.sandboxPermissions === 'danger-full-access' || scope?.sandboxMode === 'danger-full-access'
  if (!elevated) return null
  if (scope.toolName !== 'bash' || scope.target?.kind !== 'subcommand' ||
      !Array.isArray(scope.target.prefix) || !Array.isArray(scope.target.safeArgs)) return 'elevated-command'
  const prefix = scope.target.prefix.join(' ')
  const safeArgs = safeArguments.get(prefix) ?? noSafeArguments
  if (!elevatedSessionPrefixes.has(prefix) ||
      scope.target.safeArgs.length !== safeArgs.size || scope.target.safeArgs.some(argument => !safeArgs.has(argument)))
    return 'elevated-command'
  return null
}

const lines = text => typeof text !== 'string' ? null : text ? text.replace(/\n$/, '').split('\n').length : 0

// 统计参数中实际给出的增删行。没有旧内容时不读取目标文件，也不推测删了几行。
export function fileChanges({ name, args }) {
  const file = (path, operation, added = null, removed = null) => ({ path, operation, added, removed })
  switch (name) {
    case 'read':
    case 'read_image':
      return [file(args.file_path, 'read')]
    case 'write':
      return [file(args.file_path, 'write', lines(args.content))]
    case 'edit':
      return [{ ...file(args.file_path, 'edit', lines(args.new_string), lines(args.old_string)), perMatch: args.replace_all === true }]
    case 'str_replace_editor':
      switch (args.command) {
        case 'view': return [file(args.path, 'read')]
        case 'create': return [file(args.path, 'add', lines(args.file_text), 0)]
        case 'insert': return [file(args.path, 'edit', lines(args.new_str), 0)]
        case 'str_replace': return [file(args.path, 'edit', lines(args.new_str ?? ''), lines(args.old_str))]
        default: return []
      }
    case 'apply_patch': {
      if (typeof args.input !== 'string') return []
      const files = []
      for (const line of args.input.split(/\r?\n/)) {
        const header = /^\*\*\* (Add File|Update File|Delete File|Move to): (.+)$/.exec(line.trim())
        if (header) {
          const op = { 'Add File': 'add', 'Update File': 'edit', 'Delete File': 'delete', 'Move to': 'move' }[header[1]]
          files.push(op === 'delete' ? file(header[2], op) : file(header[2], op, 0, 0))
        } else if (files.length) {
          if (line.startsWith('+')) files.at(-1).added++
          if (line.startsWith('-')) files.at(-1).removed++
        }
      }
      return files
    }
    default: return []
  }
}

// 在最后一次异步读取后同步复核，不能用之前的工作目录或沙箱范围代答。
export function scopePolicy(ctx, agent) {
  const base = ctx.workingDirectory.get(agent.session)
  const { mode: sandboxMode, workspaceRoot, additionalWritableRoots } = ctx.sandboxPolicy.resolve({ session: agent.session })
  // 官方 auto 与完全权限共用沙箱模式，只有前者仍会转交人工确认。
  const auto = ctx.get?.('permissionPresets')?.current?.(agent.session) === 'auto'
  if (!isAbsolute(base) || (!['read-only', 'workspace-write'].includes(sandboxMode) &&
      !(auto && sandboxMode === 'danger-full-access'))) rulesFail('unsupported-request')
  const policyKey = policyHash(JSON.stringify([base, sandboxMode, auto, workspaceRoot, additionalWritableRoots ?? []]))
  return { base, sandboxMode, policyKey }
}

export async function resolveScope(ctx, agent, call, config, signal) {
  const { name: toolName, args } = call
  const { base, sandboxMode, policyKey } = scopePolicy(ctx, agent)
  const sandboxPermissions = args.sandbox_permissions === undefined ? null : args.sandbox_permissions
  if (args.sandbox_permissions !== undefined && !['workspace-write', 'danger-full-access'].includes(sandboxPermissions))
    rulesFail('unsupported-request')
  let target
  let workdir = base
  if (toolName === 'bash') {
    target = commandScope(args.command, config)
    if (!target) rulesFail('destructive')
    if (args.workdir !== undefined) {
      if (typeof args.workdir !== 'string' || !args.workdir) rulesFail('unsupported-request')
      workdir = isAbsolute(args.workdir) ? args.workdir : base + sep + args.workdir
    }
  } else {
    const files = fileChanges(call)
    if (files.some(f => f.operation === 'delete')) rulesFail('destructive')
    if (!files.length || files.length > config.maxArgs ||
        files.some(f => typeof f.path !== 'string' || !f.path.trim() || f.operation === 'move'))
      rulesFail('unsupported-call')
    const paths = []
    for (const file of files) {
      const path = ctx.fs.processPath(await ctx.fs.resolve(file.path, { cwd: base, signal }))
      if (!isAbsolute(path)) rulesFail('unverified-path')
      paths.push(path)
    }
    target = { kind: 'files', paths, operations: files.map(f => f.operation) }
  }
  const cwd = await realpath(workdir)
  const scope = { toolName, cwd, sandboxMode, sandboxPermissions, policyKey, target }
  const issue = elevatedSessionIssue(scope)
  if (issue) rulesFail(issue)
  return scope
}
