/** 优先读取轮次开始时的树。仓库看不到 DSH 私有快照时，核对索引和 HEAD 中的同名文件。 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { lstat, readFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { isInside, toPosix } from '../checkpoints-git.js'
import { createGitRunner, gitReadBytes } from '../git-runner.js'
import { linesToText, textToLines, uniformText } from './lines.js'

const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/

// 轮次服务没有宿主的 subprocess。只读元数据查询沿用共用运行器的环境隔离和输出上限。
const metadata = createGitRunner({
  spawn({ argv, cwd, env, signal, stdio }) {
    let text
    const done = promisify(execFile)(argv[0], argv.slice(1), {
      cwd, env: { ...process.env, ...env }, signal, windowsHide: true, maxBuffer: stdio.stdout.maxBytes,
    }).then(result => {
      text = result.stdout
      return { exitCode: 0 }
    })
    return { done, collected: { stdout: { readFrom: () => ({ text }) } } }
  },
}, 'git', { hooksDir: '/dev/null', timeoutMs: 10_000, outputMaxBytes: 64 * 1024 })

// 删去规则，或规则中有以 ! 开头的例外，才可能让 Git 把原有文件列为新增。只增加规则时不受影响。
async function ignoreRulesChanged(summary, root, signal) {
  const paths = summary.files.map(file => resolve(summary.cwd, file.path))
  if (summary.total > paths.length) return true
  for (const [i, path] of paths.entries()) {
    if (!/(?:^|\/)(?:\.gitignore|info\/exclude)$/i.test(toPosix(path))) continue
    const { deleted, binary, oversized } = summary.files[i]
    if (deleted !== 0 || binary || oversized || /^\s*!/m.test(await readFile(path, 'utf8'))) return true
  }
  const fallback = join(process.env.XDG_CONFIG_HOME || '~/.config', 'git', 'ignore')
  const { stdout } = await metadata.run(['config', '-z', '--path', '--default', fallback, '--get', 'core.excludesFile'], { cwd: root, signal })
  if (!stdout.endsWith('\0') || stdout.includes('\ufffd')) return true
  const global = resolve(root, stdout.slice(0, -1)).toLowerCase()
  return paths.some(path => path.toLowerCase() === global)
}

function attributesChanged(summary, path) {
  return summary.total > summary.files.length || summary.files.some(file =>
    basename(file.path).toLowerCase() === '.gitattributes' && isInside(dirname(resolve(summary.cwd, file.path)), path))
}

// 仓库外，DSH 的文件工具只记录规范路径上的普通文件。
async function outsideRepository(path) {
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    try {
      await lstat(join(dir, '.git'))
      return false
    } catch (error) {
      if (error.code !== 'ENOENT') return false
    }
    if (dirname(dir) === dir) return true
  }
}

/** 只查属性，不运行过滤器。其他转换可能让快照内容与工作区文字不同。 */
async function plainTextAttributes(root, name, signal, tree) {
  const attrs = ['filter', 'working-tree-encoding', 'ident', 'text', 'eol']
  const source = tree ? ['--source=' + tree] : []
  const output = await gitReadBytes(root, ['check-attr', '-z', ...source, ...attrs, '--', name], { signal })
  const fields = output.toString().split('\0')
  if (fields.length !== attrs.length * 3 + 1 || fields.at(-1) !== '') return
  const values = {}
  for (const [i, attr] of attrs.entries()) {
    if (fields[i * 3] !== name || fields[i * 3 + 1] !== attr) return
    values[attr] = fields[i * 3 + 2]
  }
  if ([values.filter, values['working-tree-encoding'], values.ident].some(value => !['unset', 'unspecified'].includes(value))) return
  return values
}

// Git 只记录所有者的执行位。其他权限无法从树对象还原，不向组或其他用户授权。
function restoreBlob(bytes, mode, attrs) {
  const permissions = mode === '100755' ? 0o700 : 0o600
  if (attrs.text === 'unset' || !['lf', 'crlf'].includes(attrs.eol)) return { bytes, mode: permissions }
  // 每个字节映射为一个字符，只替换换行符，保留非 UTF-8 字节和末行原状。
  const lines = uniformText(bytes.toString('latin1'))
  if (!lines) return { code: 'mixed-endings' }
  const text = attrs.eol === 'crlf' ? lines.text.replaceAll('\n', '\r\n') : lines.text
  return { bytes: Buffer.from(text, 'latin1'), mode: permissions }
}

const unknownType = { code: 'unknown-type' }
const filtered = { code: 'content-filter' }

// ls-tree 和 ls-files --stage 都以制表符分隔路径。拒绝多条、未合并或路径不符的结果。
function fileEntry(output, name, index = false) {
  if (!output) return
  const tab = output.indexOf('\t')
  if (tab < 0 || output.slice(tab + 1) !== name + '\0') return unknownType
  const [mode, second, third] = output.slice(0, tab).split(' ')
  if (mode === '120000') return { code: 'was-symlink' }
  const oid = index ? second : third
  if ((index ? third !== '0' : second !== 'blob') || !['100644', '100755'].includes(mode) || !objectId.test(oid)) return unknownType
  return { mode, oid }
}

async function treeEntry(root, name, tree, signal) {
  const output = await gitReadBytes(root, ['ls-tree', '--full-tree', '-z', tree, '--', name], { signal })
  return fileEntry(output.toString(), name)
}

async function matchingBlob(root, entry, restored, signal) {
  const maxBytes = Math.max(1, Buffer.byteLength(restored))
  const bytes = await gitReadBytes(root, ['cat-file', 'blob', entry.oid], { signal, maxBytes }).catch(error => {
    if (error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw error
  })
  if (bytes && linesToText(textToLines(bytes.toString('utf8'))) === restored) return bytes
}

async function restoreWithoutTree(root, name, restored, attrs, signal) {
  const { stdout } = await metadata.run(['ls-files', '--stage', '-z', '--', name], {
    cwd: root, signal, env: { GIT_LITERAL_PATHSPECS: '1', GIT_NO_REPLACE_OBJECTS: '1' },
  })
  const head = await gitReadBytes(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], { signal }).catch(error => {
    if (error.code !== 1) throw error
  })
  const entries = [fileEntry(stdout, name, true), head && await treeEntry(root, name, head.toString().trim(), signal)].filter(Boolean)
  // 即使一侧正文匹配，也不能把另一侧已知的链接恢复为普通文件。
  const unsafe = entries.find(entry => entry.code)
  if (unsafe) return unsafe
  // 不同的原始字节可能解码为相同的替换字符，不能据此确认索引或 HEAD 就是原件。
  if (restored.includes('\ufffd') || !restored.isWellFormed()) return { code: 'unknown-encoding' }
  for (const entry of entries) {
    const bytes = await matchingBlob(root, entry, restored, signal)
    if (bytes) return restoreBlob(bytes, entry.mode, attrs)
  }
  // 单行差异可能只记录了链接目标。其余文本按差异恢复，末行沿用 DSH 的补换行规则。
  if (textToLines(restored).length === 1) return unknownType
  return restoreBlob(Buffer.from(restored), '100644', attrs)
}

export async function reviewOriginal(summary, path, { restored, created, signal }) {
  const deleted = restored !== undefined
  if (!summary.snapshot && await outsideRepository(path)) return {}
  const directory = await gitReadBytes(summary.cwd, ['rev-parse', '--show-toplevel'], { signal }).catch(() => undefined)
  const root = directory?.toString().replace(/\r?\n$/, '')
  if (!root) return filtered
  if (!isInside(root, path)) return deleted ? unknownType : {}
  if (created && summary.snapshot && await ignoreRulesChanged(summary, root, signal).catch(() => true)) {
    return { code: 'unconfirmed-creation' }
  }
  const name = toPosix(relative(root, path))
  const attrs = await plainTextAttributes(root, name, signal).catch(() => undefined)
  if (!attrs) return filtered
  const tree = summary.snapshot?.before
  let entry
  try {
    if (typeof tree === 'string' && objectId.test(tree)) {
      entry = await treeEntry(root, name, tree, signal)
      if (!entry) return deleted ? unknownType : {}
    }
  } catch { /* 轮次树可能只在 DSH 的私有目录中。 */ }
  if (!entry) {
    if (attributesChanged(summary, path)) return filtered
    if (!deleted) return {}
    return restoreWithoutTree(root, name, restored, attrs, signal).catch(() => unknownType)
  }
  if (entry.code) return entry
  const original = await plainTextAttributes(root, name, signal, tree).catch(() => undefined)
  if (!original) return filtered
  if (!deleted) return {}
  const bytes = await matchingBlob(root, entry, restored, signal).catch(() => undefined)
  if (!bytes) return { code: 'snapshot-mismatch' }
  return restoreBlob(bytes, entry.mode, original.eol === 'unspecified' && original.text === 'unspecified' ? attrs : original)
}
