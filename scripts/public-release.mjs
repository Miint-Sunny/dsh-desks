/**
 * Export the git-tracked files of the manifest that owns npm file lists as a standalone source tree. A manifest with
 * `generatedPackages` also gets `packages/<name>/`: the five npm packages built from the exported source, unpacked,
 * plus each desk's screenshots, which are in the repository but not in the npm package.
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readdirSync, renameSync, rmSync, lstatSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listTarball } from './build-packs.mjs'
import { privacyFindings } from './privacy.mjs'

const scriptRoot = fileURLToPath(new URL('..', import.meta.url))
const json = path => JSON.parse(readFileSync(path, 'utf8'))

function safePath(path) {
  if (typeof path !== 'string' || !path || isAbsolute(path) || path.split(/[\\/]/).some(part => ['..', '.git', 'node_modules'].includes(part)) || path.includes('\\')) throw new Error(`Unsafe public path: ${path}`)
  return path
}

/** Read the single manifest and check each package.json against its npm file selection. */
export function readPublicManifest(root, { sync = false } = {}) {
  const manifest = json(join(root, 'public-files.json'))
  if (manifest.version !== 1 || !/^[a-z0-9][a-z0-9-]*$/.test(manifest.directory) || !Array.isArray(manifest.sourceFiles) || !manifest.packageFiles || !Object.keys(manifest.packageFiles).length || ![undefined, true].includes(manifest.generatedPackages)) throw new Error('Invalid public-files.json')
  for (const [directory, files] of Object.entries(manifest.packageFiles)) {
    safePath(directory)
    if (!Array.isArray(files) || !files.length) throw new Error(`No npm files for ${directory}`)
    files.forEach(safePath)
    const path = join(root, directory, 'package.json'), pkg = json(path)
    if (JSON.stringify(pkg.files) !== JSON.stringify(files)) {
      if (!sync) throw new Error(`${directory}/package.json files differ from public manifest; run npm run public:sync`)
      pkg.files = files
      writeFileSync(path, JSON.stringify(pkg, null, 2) + '\n')
    }
  }
  return manifest
}

// An inherited GIT_DIR (git sets it for hooks) would make `git -C root` read another repository.
function git(root, args) {
  return spawnSync('git', ['-C', root, ...args], {
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined },
  })
}

/** Paths in the git index under root; files git does not track are never read. */
function trackedFiles(root) {
  const result = git(root, ['ls-files', '-z'])
  if (result.status !== 0) throw new Error(`Public files must come from a git checkout: ${result.error?.message ?? result.stderr.trim()}`)
  return result.stdout.split('\0').filter(Boolean)
}

/** Paths of staged, unstaged and untracked non-ignored changes in the worktree. */
function uncommittedFiles(root) {
  const result = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  if (result.status !== 0) throw new Error(`Public export requires a git checkout: ${result.error?.message ?? result.stderr.trim()}`)
  const fields = result.stdout.split('\0'), files = []
  for (let index = 0; index < fields.length; index++) {
    const entry = fields[index]
    if (!entry) continue
    files.push(entry.slice(3))
    if (/[RC]/.test(entry.slice(0, 2))) index++
  }
  return files
}

function headCommit(root) {
  const result = git(root, ['rev-parse', 'HEAD'])
  if (result.status !== 0) throw new Error(`Public export requires a git checkout with a commit: ${result.stderr.trim()}`)
  return result.stdout.trim()
}

/** Select tracked files under declared entries and reject symlinks, including symlinked parent directories. */
export function publicFiles(root, manifest = readPublicManifest(root)) {
  const tracked = trackedFiles(root), files = new Set()
  function select(path, { buildOutput = false } = {}) {
    safePath(path)
    const entry = path.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '') || '.', prefix = entry === '.' ? '' : entry + '/'
    const selected = tracked.filter(file => file === entry || file.startsWith(prefix))
    // npm `files` may name a build output that .gitignore excludes, such as lib/, absent until a clean clone is built.
    // The trailing-slash form lets a `lib/` pattern match the directory before it exists.
    if (!selected.length && !(buildOutput && git(root, ['check-ignore', '--', entry, entry + '/']).status === 0)) {
      throw new Error(`Public entry has no file tracked by git${buildOutput ? ' and is not an ignored build output' : ''}: ${path}`)
    }
    for (const file of selected) {
      safePath(file)
      let cursor = root
      for (const part of file.split('/')) {
        cursor = join(cursor, part)
        if (lstatSync(cursor).isSymbolicLink()) throw new Error(`Public symlink is not allowed: ${file}`)
      }
      if (!lstatSync(cursor).isFile()) throw new Error(`Public entry is not a regular file: ${file}`)
      files.add(file)
    }
  }
  for (const path of manifest.sourceFiles) select(path)
  for (const [directory, entries] of Object.entries(manifest.packageFiles)) {
    const inPackage = path => directory === '.' ? path : `${directory}/${path}`
    select(inPackage('package.json'))
    for (const path of entries) select(inPackage(path), { buildOutput: true })
  }
  return [...files].sort()
}

/** Inspect selected bytes; a missing file is an error, never a skipped check. */
export function scanPublic(root, files = publicFiles(root), options) {
  return files.flatMap(file => [
    ...privacyFindings(Buffer.from(file), file, options),
    ...privacyFindings(readFileSync(join(root, file)), file, options),
  ])
}

/** Every file under directory as sorted posix paths relative to it; Finder metadata is never part of a package. */
function filesUnder(directory) {
  if (!existsSync(directory)) return []
  return readdirSync(directory, { recursive: true }).map(path => path.split(sep).join('/'))
    .filter(path => posix.basename(path) !== '.DS_Store' && !statSync(join(directory, path)).isDirectory()).sort()
}

function writeFile(path, data) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, data)
}

/**
 * Build the five packages with the source tree's own release script and unpack each into output/<name>/, then add the
 * desk screenshots from packs/<name>/. The build writes lib/client.js into the source tree; it is removed again when
 * the tree did not have it.
 * @returns {string[]} one line per desk whose screenshots are not there yet.
 */
function writePackages(source, output) {
  const temp = mkdtempSync(join(tmpdir(), 'desks-packages-'))
  const client = join(source, 'lib/client.js'), hadClient = existsSync(client)
  try {
    const assets = join(temp, 'assets')
    const built = spawnSync(process.execPath, [join(source, 'scripts/release-assets.mjs'), assets], { encoding: 'utf8' })
    if (built.status !== 0) throw new Error(`Package build failed: ${built.error?.message ?? built.stderr.trim()}`)
    for (const archive of readdirSync(assets).filter(file => file.endsWith('.tgz'))) {
      const entries = listTarball(readFileSync(join(assets, archive)))
      const { name } = JSON.parse(entries.find(entry => entry.path === 'package/package.json').data)
      for (const { path, data } of entries) writeFile(join(output, safePath(name), safePath(path.slice('package/'.length))), data)
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
    if (!hadClient) rmSync(client, { force: true })
  }
  const missing = []
  for (const { package: name } of Object.values(json(join(source, 'scripts/packs.json')).packs)) {
    const desk = join(source, 'packs', name), absent = []
    const index = join(desk, 'screenshots.json')
    if (existsSync(index)) writeFile(join(output, name, 'screenshots.json'), readFileSync(index))
    else absent.push('screenshots.json')
    const shots = filesUnder(join(desk, 'screenshots'))
    for (const file of shots) writeFile(join(output, name, 'screenshots', file), readFileSync(join(desk, 'screenshots', file)))
    if (!shots.length) absent.push('screenshots/')
    if (absent.length) missing.push(`${name}: no ${absent.join(' and ')} yet, skipped`)
  }
  return missing
}

/**
 * Compare packages/ with what the source tree builds now, so that an edit made on only one side stops a release.
 * @returns {string[]} one line per file that is missing, extra or different under packages/.
 */
export function verifyPackages(root = scriptRoot) {
  const temp = mkdtempSync(join(tmpdir(), 'desks-verify-'))
  try {
    writePackages(resolve(root), temp)
    const committed = join(resolve(root), 'packages')
    const built = filesUnder(temp), present = filesUnder(committed)
    return [
      ...built.filter(file => !present.includes(file)).map(file => `packages/${file}: missing`),
      ...present.filter(file => !built.includes(file)).map(file => `packages/${file}: not produced by the source`),
      ...built.filter(file => present.includes(file) && !readFileSync(join(temp, file)).equals(readFileSync(join(committed, file))))
        .map(file => `packages/${file}: differs from the source`),
    ]
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

/**
 * Copy a clean, privacy-checked selection into a new directory; existing exports are preserved.
 * allowUncommitted skips only the worktree cleanliness check for debug exports; commit still records HEAD.
 */
export function exportPublic({ root = scriptRoot, destination, allowUncommitted = false } = {}) {
  root = resolve(root)
  if (!allowUncommitted) {
    const dirty = uncommittedFiles(root)
    if (dirty.length) throw new Error(`Source working tree has uncommitted changes; commit them first (or pass allowUncommitted / --allow-uncommitted for a debug export):\n${dirty.join('\n')}`)
  }
  const commit = headCommit(root)
  const manifest = readPublicManifest(root)
  destination = resolve(destination ?? join(homedir(), 'code/dsh-plugins/.public', manifest.directory))
  if (destination === root || relative(root, destination).split(/[\\/]/)[0] !== '..') throw new Error('Export must be outside the source directory')
  if (existsSync(destination)) throw new Error('Export destination already exists; move it aside before exporting again')
  const files = publicFiles(root, manifest), findings = scanPublic(root, files)
  if (findings.length) throw new Error(findings.map(item => `${item.file}:${item.line}: ${item.rule}`).join('\n'))
  mkdirSync(dirname(destination), { recursive: true })
  const staged = mkdtempSync(join(dirname(destination), '.export-'))
  let notices = [], generated = []
  try {
    for (const file of files) {
      const output = join(staged, file)
      mkdirSync(dirname(output), { recursive: true })
      copyFileSync(join(root, file), output)
    }
    if (manifest.generatedPackages) {
      notices = writePackages(staged, join(staged, 'packages'))
      generated = filesUnder(join(staged, 'packages')).map(file => `packages/${file}`)
      // Generated files are what npm users receive, so the stricter archive rule on home paths applies to them.
      const leaks = scanPublic(staged, generated, { strictHomePaths: true })
      if (leaks.length) throw new Error(leaks.map(item => `${item.file}:${item.line}: ${item.rule}`).join('\n'))
    }
    if (existsSync(destination)) throw new Error('Export destination already exists; move it aside before exporting again')
    renameSync(staged, destination)
  } catch (error) {
    rmSync(staged, { recursive: true, force: true })
    throw error
  }
  return { destination, commit, files: files.length, generated: generated.length, findings: 0, notices }
}

const USAGE = 'Usage: public-release.mjs export [destination] [--allow-uncommitted] | check [source] | privacy [source] | verify-packages [source] | sync'

if (import.meta.main) {
  try {
    const [command = 'export', ...rest] = process.argv.slice(2)
    const target = rest[0]
    if (command === 'export') {
      const allowUncommitted = rest.includes('--allow-uncommitted')
      const positional = rest.filter(arg => arg !== '--allow-uncommitted')
      if (positional.some(arg => arg.startsWith('--')) || positional.length > 1 || rest.length !== positional.length + (allowUncommitted ? 1 : 0)) throw new Error(USAGE)
      const { notices, ...result } = exportPublic({ destination: positional[0], allowUncommitted })
      for (const notice of notices) console.error(notice)
      console.log(JSON.stringify(result))
    } else if (command === 'verify-packages') {
      const differences = verifyPackages(target)
      for (const line of differences) console.error(line)
      console.log(JSON.stringify({ differences: differences.length }))
      if (differences.length) process.exitCode = 1
    }
    else if (command === 'sync') { readPublicManifest(scriptRoot, { sync: true }); console.log('npm files match public-files.json') }
    else if (command === 'check' || command === 'privacy') {
      const root = target ? resolve(target) : scriptRoot
      const files = publicFiles(root), findings = scanPublic(root, files)
      for (const item of findings) console.error(`${item.file}:${item.line}: ${item.rule}`)
      console.log(JSON.stringify({ files: files.length, findings: findings.length }))
      if (findings.length) process.exitCode = 1
    } else throw new Error(USAGE)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
