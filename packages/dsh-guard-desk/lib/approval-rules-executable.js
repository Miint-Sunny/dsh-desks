/** 用官方 subprocess 解析器定位程序，再核验实际文件；不执行待审批命令。 */
import { access, lstat, open, readlink, realpath, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { relative, isAbsolute, basename, join, sep, delimiter } from 'node:path'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { policyHash, policyProject } from './policy-scope.js'
import { simpleArgv, approvalPattern, rulesFail } from './approval-rules-state.js'
import { commandWorkdir } from './approval-session-scope.js'
const execMetadata = promisify(execFile)
const stamp = (s) => JSON.stringify([s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs])
const inside = (root, path) => {
  const rel = relative(root, path)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
}
const interpreter =
  /^(?:ba|da|z|fi|k)?sh$|^(?:node|nodejs|deno|bun|python[\d.]*|ruby|perl|php|lua[\d.]*|osascript|env|sudo|su|doas|xargs)$/i
function localBash(shell) {
  return ['LocalBashExecutor', 'SandboxBashExecutor'].includes(
    Object.getPrototypeOf(shell)?.constructor?.name,
  )
}
// rc.5 的 PATH 查找会提前折叠 ..。用未经折叠的路径核对 bash 实际找到的第一个程序。
async function commandPath(command, directories, signal) {
  if (isAbsolute(command)) return command
  if (command.includes(sep)) rulesFail('unverified-executable')
  for (const dir of directories) {
    signal?.throwIfAborted()
    const candidate = dir + sep + command
    try {
      await access(candidate, constants.X_OK)
      if ((await stat(candidate)).isFile()) return candidate
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) throw error
    }
  }
  rulesFail('unverified-executable')
}
export function createExecutableInspector(config) {
  const files = new Map(),
    builtins = new Map()
  let active = 0
  let xcodeCache

  /** 按 /var/db/xcode_select_link 符号链接的实时元数据复用 xcode-select 路径，工具链切换立即失效。 */
  async function xcodeDeveloperDir(signal) {
    let linkKey
    try {
      const [info, target] = await Promise.all([
        lstat('/var/db/xcode_select_link'),
        readlink('/var/db/xcode_select_link'),
      ])
      linkKey = `${stamp(info)}:${target}`
    } catch {
      linkKey = undefined
    }
    if (linkKey !== undefined && xcodeCache?.key === linkKey) return xcodeCache.dir
    const { stdout } = await execMetadata('/usr/bin/xcode-select', ['--print-path'], {
      signal,
      timeout: config.lookupTimeoutMs,
      maxBuffer: 4096,
    })
    const dir = stdout.trim()
    if (linkKey !== undefined) xcodeCache = { key: linkKey, dir }
    else xcodeCache = undefined
    return dir
  }

  /** 单次 inspect 内并发解析所有允许的可执行根目录，避免同一次调用中对 2–3 个程序重复解析 10 个目录。 */
  async function resolveRoots(signal) {
    signal?.throwIfAborted()
    const resolved = await Promise.all(
      config.executableRoots.map(async (root) => {
        try {
          const actual = await realpath(root)
          return (await stat(actual)).isDirectory() ? actual : undefined
        } catch (error) {
          if (error.code === 'ENOENT') return undefined
          throw error
        }
      }),
    )
    return resolved.filter((root) => root !== undefined)
  }

  async function file(path, signal, cachedRoots) {
    signal?.throwIfAborted()
    const [canonical, roots] = await Promise.all([
      realpath(path),
      cachedRoots !== undefined ? Promise.resolve(cachedRoots) : resolveRoots(signal),
    ])
    if (!roots.some((root) => inside(root, canonical))) rulesFail('unverified-executable')
    const handle = await open(canonical, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const before = await handle.stat()
      if (
        !before.isFile() ||
        !(before.mode & 0o111) ||
        before.size < 16 ||
        before.size > config.maxProgramBytes
      )
        rulesFail('unverified-executable')
      const key = stamp(before),
        cached = files.get(canonical)
      if (cached?.stamp === key) return cached.value
      const head = Buffer.alloc(16)
      await handle.read(head, 0, 16, 0)
      const magic = head.readUInt32BE(0),
        elf = magic === 0x7f454c46 && [1, 2].includes(head[4]) && [1, 2].includes(head[5]),
        macho = [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(magic),
        fat =
          (magic === 0xcafebabe && head.readUInt32BE(4) > 0 && head.readUInt32BE(4) <= 16) ||
          (magic === 0xbebafeca && head.readUInt32LE(4) > 0 && head.readUInt32LE(4) <= 16)
      if (!elf && !macho && !fat) rulesFail('unverified-executable')
      const digest = createHash('sha256'),
        buffer = Buffer.alloc(131072)
      let offset = 0
      for (;;) {
        signal?.throwIfAborted()
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset)
        if (!bytesRead) break
        offset += bytesRead
        if (offset > config.maxProgramBytes) rulesFail('unverified-executable')
        digest.update(buffer.subarray(0, bytesRead))
      }
      if (stamp(await handle.stat()) !== key) rulesFail('source-changed')
      const value = { path: canonical, hash: digest.digest('hex') }
      files.set(canonical, { stamp: key, value })
      while (files.size > config.maxFingerprintCache) files.delete(files.keys().next().value)
      return value
    } finally {
      await handle.close()
    }
  }
  async function inspect(ctx, req, args, signal) {
    if (active >= config.maxConcurrentChecks) rulesFail('check-busy')
    active++
    try {
      const shellService = ctx.agentPresets.serviceFor(req.agent, 'shell') ?? ctx.shell,
        subprocess = ctx.agentPresets.serviceFor(req.agent, 'subprocess') ?? ctx.subprocess
      if (!['darwin', 'linux'].includes(process.platform) || !localBash(shellService))
        rulesFail('unsupported-provider')
      if (
        !args ||
        typeof args !== 'object' ||
        Array.isArray(args) ||
        Object.keys(args).some(
          (k) =>
            ![
              'description',
              'command',
              'workdir',
              'timeoutMs',
              'run_in_background',
              'sandbox_permissions',
              'justification',
            ].includes(k),
        ) ||
        args.sandbox_permissions !== undefined ||
        args.justification !== undefined ||
        args.run_in_background === true
      )
        rulesFail('unsupported-request')
      const argv = simpleArgv(args.command, config)
      if (interpreter.test(basename(argv[0]))) rulesFail('unverified-executable')
      const base = ctx.workingDirectory.get(req.agent.session),
        policy = ctx.sandboxPolicy.resolve({ session: req.agent.session })
      const workdir = commandWorkdir(base, args.workdir)
      if (!isAbsolute(workdir)) rulesFail('unverified-path')
      const spec = shellService.resolve({
        command: args.command,
        workdir,
        dshEnv: {},
        sandboxPolicy: policy,
        signal,
      })
      const spawn = shellService.spawnSpec(
        spec,
        ['bash', '-c', args.command],
        spec.stdoutMaxBytes,
        signal,
      )
      if (
        !Array.isArray(spawn.argv) ||
        spawn.argv.length !== 3 ||
        spawn.argv[0] !== 'bash' ||
        spawn.argv[1] !== '-c' ||
        spawn.argv[2] !== args.command ||
        spawn.cwd !== spec.workdir || spec.workdir !== workdir
      )
        rulesFail('unsupported-provider')
      const overlay = spawn.env ?? {},
        ambient = process.env,
        keys = new Set([...Object.keys(ambient), ...Object.keys(overlay)])
      for (const key of keys)
        if (
          /^(?:BASH_ENV|ENV|BASHOPTS|SHELLOPTS|BASH_COMPAT|DEVELOPER_DIR)$|^BASH_FUNC_|^LD_|^DYLD_/.test(
            key,
          )
        )
          rulesFail('unverified-environment')
      if (basename(argv[0]) === 'git')
        for (const key of keys)
          if (key.startsWith('GIT_') && !(key === 'GIT_PAGER' && overlay[key] === 'cat'))
            rulesFail('unverified-environment')
      const pathValue = overlay.PATH ?? ambient.PATH ?? ''
      const directories = pathValue.split(delimiter)
      if (directories.some(p => !isAbsolute(p)))
        rulesFail('unverified-environment')
      const roots = await resolveRoots(signal)
      const program = async command => {
        const resolved = await subprocess.resolveExecutable(command, overlay, signal)
        const actual = await commandPath(command, directories, signal)
        const verified = await file(resolved, signal, roots)
        if (actual !== resolved && await realpath(actual) !== verified.path) rulesFail('unverified-executable')
        return verified
      }
      const shell = await program('bash')
      let reserved = builtins.get(shell.hash)
      if (!reserved) {
        const { stdout } = await execMetadata(
          shell.path,
          ['--noprofile', '--norc', '-c', 'compgen -b -k'],
          {
            cwd: '/',
            env: { PATH: '/usr/bin:/bin', BASH_ENV: '/dev/null', LC_ALL: 'C' },
            signal,
            timeout: config.lookupTimeoutMs,
            maxBuffer: 32768,
          },
        )
        reserved = new Set(stdout.trim().split(/\s+/))
        builtins.set(shell.hash, reserved)
        while (builtins.size > config.maxFingerprintCache)
          builtins.delete(builtins.keys().next().value)
      }
      if (!isAbsolute(argv[0]) && reserved.has(argv[0])) rulesFail('unverified-executable')
      const executable = await program(argv[0]),
        programs = [executable]
      if (process.platform === 'darwin' && executable.path === '/usr/bin/git') {
        const developerDir = await xcodeDeveloperDir(signal)
        const actual = await file(join(developerDir, 'usr/bin/git'), signal, roots)
        if (actual.path !== executable.path) programs.push(actual)
      }
      const cwd = await realpath(spec.workdir)
      if (!(await stat(cwd)).isDirectory()) rulesFail('unverified-path')
      const project = await policyProject(cwd, req.agent.session.header.cwd, config.lookupTimeoutMs, signal)
      // 允许的目录在定位、取指纹期间可能被撤掉或换掉：同一次检查里复用前面解析的根只是为了少做重复的解析，
      // 接受这个候选之前仍按现在的允许根把每个程序的位置再核一遍，对不上就要求重新确认。
      const currentRoots = await resolveRoots(signal)
      if ([shell, ...programs].some((program) => !currentRoots.some((root) => inside(root, program.path))))
        rulesFail('unverified-executable')
      const identity = policyHash(
          JSON.stringify({
            programs,
            // 程序可能按调用名选择功能。原名已在路径中，保留这类旧规则的身份。
            ...(basename(argv[0]) === basename(executable.path) ? {} : { invocation: basename(argv[0]) }),
            shell,
            path: pathValue,
            mode: policy.mode,
            provider: Object.getPrototypeOf(shellService).constructor.name,
          }),
        ),
        candidate = {
          project,
          cwd,
          executable: executable.path,
          programs,
          shell,
          identity,
          argv,
          pattern: approvalPattern(argv),
          sandboxMode: policy.mode,
        }
      return { ...candidate, fingerprint: policyHash(JSON.stringify({ candidate, args })) }
    } finally {
      active--
    }
  }
  return { file, inspect }
}
