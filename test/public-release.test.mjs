import test from 'node:test'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, symlinkSync, readdirSync, rmSync } from 'node:fs'
import { devNull, homedir, tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { privacyFindings } from '../scripts/privacy.mjs'
import { exportPublic, publicFiles, scanPublic, verifyPackages } from '../scripts/public-release.mjs'
import { fileURLToPath } from 'node:url'

test('公开的源码里不能出现内部称呼和本机路径；测试和文档不查这两条', () => {
  const who = '\u9700\u6c42\u65b9', home = '~' + '/code/dsh-plugins/README.md', launcher = '~' + '/.dsh\u002dlauncher/x'
  for (const file of ['lib/a.js', 'src/client/a.js', 'scripts/a.mjs']) {
    assert.ok(privacyFindings(Buffer.from('// ' + who + '定'), file).some(item => item.rule === 'private-quotation'), file)
    assert.ok(privacyFindings(Buffer.from('// 见 ' + home), file).some(item => item.rule === 'private-directory'), file)
    assert.ok(privacyFindings(Buffer.from('// ' + launcher), file).some(item => item.rule === 'private-directory'), file)
  }
  assert.deepEqual(privacyFindings(Buffer.from('const shown = "~/codex"'), 'lib/a.js'), [])
  assert.deepEqual(privacyFindings(Buffer.from(who + ' ' + home), 'test/a.test.mjs'), [])
  assert.ok(privacyFindings(Buffer.from('// ' + who), 'npm archive', { strictHomePaths: true }).length > 0)
})

test('公开源码带有发布页面的脚本授权回归测试', () => {
  const files = publicFiles(join(import.meta.dirname, '..'))
  assert.ok(files.includes('test/pages-scripts.test.mjs'))
})

// test/ 下不进公开仓库的文件：npm test 不跑的手动脚本，和测本机检出里才有的材料的测试。
const localOnlyTestFiles = {
  'test/usage-page-shots.mjs': '手动跑的截图脚本，用本机 media-look 检出里的 puppeteer-core 和 Headless Shell',
  'test/mock-standalone.test.mjs': '测 scripts/mock-standalone.mjs 和 docs/mocks 的样稿，两者都不公开',
}

test('test/ 下 git 跟踪的文件都登记在 public-files.json 里：不在清单里的不进公开仓库，只在本机用的写明原因', () => {
  const root = join(import.meta.dirname, '..')
  const tracked = git(root, 'ls-files', '-z', '--', 'test').split('\0').filter(Boolean)
  assert.ok(tracked.includes('test/public-release.test.mjs'), 'git ls-files 没列出测试文件')
  const published = new Set(publicFiles(root))
  assert.deepEqual(tracked.filter(file => !published.has(file) && !Object.hasOwn(localOnlyTestFiles, file)), [])
  // packages/ 只在公开仓库里有，那里没有这些只在本机用的文件；登记是否过期在开发仓库里查。
  const isPublic = existsSync(join(root, 'packages'))
  assert.deepEqual(Object.keys(localOnlyTestFiles).filter(file => published.has(file) || (!isPublic && !tracked.includes(file))), [])
})

test('privacy diagnostics locate private material without echoing it', () => {
  const values = [userInfo().username.toUpperCase(), homedir(), '~/' + '.dsh' + '-launcher/private.txt', '~/' + 'Wh' + 'ale/private.txt', '\u4e3b\u4eba说：测试', 'person' + '@' + 'mail.example', 'gh' + 'p_' + 'a1B2c3D4'.repeat(5), 'apiKey = "' + 'aB2_'.repeat(12) + '"']
  for (const value of values) {
    const findings = privacyFindings(Buffer.from('safe\n' + value + '\n'), 'sample.txt')
    assert.ok(findings.some(item => item.line === 2), 'private input must fail with a line number')
    assert.ok(findings.every(item => !JSON.stringify(item).includes(value)), 'diagnostics must not print private contents')
  }
})

test('invented home paths and dependency integrity strings are distributable', () => {
  const account = userInfo().username.toLowerCase()
  const invented = ['alice', 'bob', 'charlie'].find(name => !name.includes(account))
  const text = `/Users/${invented}/project\n/home/${invented}/project\n"integrity": "sha512-` + 'aB5x/'.repeat(20) + '=="\n'
  assert.deepEqual(privacyFindings(Buffer.from(text), 'fixtures.txt'), [])
})

test('the conventional git SSH user is not an email, while personal addresses still fail', () => {
  assert.deepEqual(privacyFindings(Buffer.from('git@' + 'github.com:team/repo.git\nssh://git@' + 'github.com/team/repo.git'), 'README.md'), [])
  assert.ok(privacyFindings(Buffer.from('person@' + 'github.com'), 'README.md').some(item => item.rule === 'email'))
  assert.ok(privacyFindings(Buffer.from('https://person@' + 'github.com/team/repo.git'), 'README.md').some(item => item.rule === 'email'))
})

test('图片里压缩数据拼出的短地址不算邮箱，元数据里的邮箱仍然报出', () => {
  const address = 'person@' + 'github.com'
  const noise = Buffer.concat([Buffer.from([0, 255]), Buffer.from('ek@' + 'Huh.oHD'), Buffer.from([1, 254])])
  assert.deepEqual(privacyFindings(noise, 'a.webp'), [])
  assert.ok(privacyFindings(noise, 'a.md').some(item => item.rule === 'email'))
  assert.ok(privacyFindings(Buffer.from('<dc:creator>' + address + '</dc:creator>'), 'a.webp').some(item => item.rule === 'email'))
})

test('public URLs, model identifiers and a fictional protagonist are not private data', () => {
  const data = ['https://github.com/Miint-Sunny/dsh-nai-desk/blob/main/docs/verification-0.2.0-preview.7.md', 'aufklarer/Parakeet-TDT-v3-CoreML-INT8-30s', '\u4e3b\u4eba公在舞台上', 'https://example.org/assets/some/Public-Model-Version-42-Archive-File.tgz']
  assert.deepEqual(privacyFindings(Buffer.from(data.join('\n')), 'README.md'), [])
})

test('hash provenance and obfuscated library tables do not look like credentials', () => {
  const integrity = '"integrity": "sha512-aBcD+/EcG1eGJ235JHSKUPLMNOPgQrsTxYzA1B2C3D4E5F6G7H8I9J0K=="'
  const table = '`kbnafqOjujmd#ulovnfpBmwklmzoldjm!#QfobwfgF`lmlnzqfb`kfp`vwwjmddqbujwzojef#jm@kbswfq.pkbgltMlwbaof'
  assert.deepEqual(privacyFindings(Buffer.from(integrity + '\n' + table), 'library.js'), [])
  const token = ['aB12cD34eF56gH78iJ90kL12', 'mN34oP56qR78sT90uV12'].join('')
  assert.ok(privacyFindings(Buffer.from('const value = "' + token + '"'), 'config.js').some(item => item.rule === 'token-like'))
})

test('the standard base62 alphabet is encoding data', () => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' + 'abcdefghijklmnopqrstuvwxyz' + '0123456789'
  assert.deepEqual(privacyFindings(Buffer.from('const alphabet = "' + alphabet + '"'), 'library.js'), [])
})

test('unquoted environment and YAML credentials, Markdown and bare tokens fail', () => {
  const value = ['aB12cD34eF56gH78iJ90kL12', 'mN34oP56qR78sT90uV12'].join('')
  for (const text of ['apiKey: ' + value, 'API_KEY=' + value, '`' + value + '`', value]) {
    assert.ok(privacyFindings(Buffer.from(text), 'example.txt').some(item => item.rule === 'token-like'), 'unquoted credentials must fail')
  }
})

test('binary bytes elsewhere in an archive do not disable token detection', () => {
  const value = ['aB12cD34eF56gH78iJ90kL12', 'mN34oP56qR78sT90uV12'].join('')
  const archive = Buffer.concat([Buffer.from('const value = "' + value + '"\n'), Buffer.from([0xff])])
  assert.ok(privacyFindings(archive, 'archive').some(item => item.line === 1 && item.rule === 'token-like'))
})

test('an encoded natural-language table is not a random credential', () => {
  const table = ['haoltW259gllqfuboW249', 'ofwpebjolqbosloomlub'].join('')
  assert.deepEqual(privacyFindings(Buffer.from('`' + table + '`'), 'library.js'), [])
})

// The export reads the git index; keep the account's global and system ignore rules out of the fixtures.
Object.assign(process.env, { GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' })

function git(root, ...args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined } })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout
}

function commitAll(root, message = 'fixture') {
  git(root, 'add', '-A')
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-q', '--allow-empty', '-m', message)
  return git(root, 'rev-parse', 'HEAD').trim()
}

/** A git checkout with a clean initial commit of every fixture file. */
function fixture(t) {
  const parent = mkdtempSync(join(tmpdir(), 'release-check-'))
  t.after(() => rmSync(parent, { recursive: true, force: true }))
  const root = join(parent, 'source'), destination = join(parent, 'public')
  mkdirSync(join(root, 'lib'), { recursive: true }); mkdirSync(join(root, 'test')); mkdirSync(join(root, 'docs'))
  writeFileSync(join(root, '.gitignore'), 'lib/client.js\ndist/\n')
  writeFileSync(join(root, 'lib/index.js'), 'export const name = "example"\n')
  writeFileSync(join(root, 'test/example.test.mjs'), '/* Synthetic fixture. */\n')
  writeFileSync(join(root, 'docs/private.md'), 'excluded development notes\n')
  writeFileSync(join(root, 'README.md'), '# Example\n')
  const manifest = { version: 1, directory: 'example', sourceFiles: ['test', 'public-files.json'], packageFiles: { '.': ['lib', 'README.md'] } }
  writeFileSync(join(root, 'public-files.json'), JSON.stringify(manifest))
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'example', version: '1.0.0', files: manifest.packageFiles['.'] }))
  git(root, 'init', '-q')
  commitAll(root)
  return { root, destination, manifest }
}

/** Rewrite the manifest and the matching npm `files` list after a test changes them. */
function declare(root, manifest) {
  writeFileSync(join(root, 'public-files.json'), JSON.stringify(manifest))
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'example', version: '1.0.0', files: manifest.packageFiles['.'] }))
}

const fixtureFiles = ['README.md', 'lib/index.js', 'package.json', 'public-files.json', 'test/example.test.mjs']

test('exports only files git tracks, leaving ignored build outputs out on a clean worktree', t => {
  const { root, destination, manifest } = fixture(t)
  // Built files that .gitignore excludes, inside a tracked directory and as a whole npm `files` entry.
  mkdirSync(join(root, 'dist'))
  writeFileSync(join(root, 'dist/index.js'), 'export const built = true\n')
  writeFileSync(join(root, 'lib/client.js'), 'export const built = true\n')
  manifest.packageFiles['.'].push('dist')
  declare(root, manifest)
  commitAll(root)
  const commit = git(root, 'rev-parse', 'HEAD').trim()
  const result = exportPublic({ root, destination })
  assert.equal(result.files, fixtureFiles.length)
  assert.equal(result.commit, commit)
  for (const path of ['dist', 'lib/client.js']) assert.equal(existsSync(join(destination, path)), false, path)
})

test('a declared entry without tracked files fails unless npm files name an ignored build output', t => {
  const { root, manifest } = fixture(t)
  // A clean clone has no dist/ until npm pack builds it.
  manifest.packageFiles['.'].push('dist')
  declare(root, manifest)
  commitAll(root)
  assert.deepEqual(publicFiles(root), fixtureFiles)
  writeFileSync(join(root, '.gitignore'), 'lib/client.js\n')
  commitAll(root)
  assert.throws(() => publicFiles(root), /not an ignored build output: dist$/)
  manifest.packageFiles['.'].pop()
  manifest.sourceFiles.push('docs/new.md')
  declare(root, manifest)
  writeFileSync(join(root, 'docs/new.md'), 'not added to git\n')
  assert.throws(() => publicFiles(root, manifest), /no file tracked by git: docs\/new\.md$/)
})

test('a directory that is not a git checkout is neither exported nor checked', t => {
  const { root, destination } = fixture(t)
  rmSync(join(root, '.git'), { recursive: true, force: true })
  assert.throws(() => publicFiles(root), /git checkout|tracked by git/)
  assert.throws(() => exportPublic({ root, destination }), /git checkout|tracked by git/)
  assert.equal(existsSync(destination), false)
})

test('exports only declared source and npm files, without Git history, and records HEAD', t => {
  const { root, destination } = fixture(t)
  const first = exportPublic({ root, destination })
  assert.equal(first.files, 5)
  assert.equal(first.commit, git(root, 'rev-parse', 'HEAD').trim())
  assert.equal(readFileSync(join(destination, 'lib/index.js'), 'utf8'), 'export const name = "example"\n')
  assert.equal(existsSync(join(destination, 'docs')), false)
  assert.equal(existsSync(join(destination, '.git')), false)

  writeFileSync(join(root, 'lib/index.js'), 'export const name = "next"\n')
  const secondCommit = commitAll(root, 'second')
  const second = exportPublic({ root, destination: join(root, '..', 'public-second') })
  assert.equal(second.commit, secondCommit)
  assert.notEqual(second.commit, first.commit)
})

test('a dirty worktree blocks export and lists modified, staged, deleted and untracked files', t => {
  const { root, destination } = fixture(t)
  writeFileSync(join(root, 'lib/index.js'), 'export const name = "dirty"\n')
  writeFileSync(join(root, 'test/untracked.test.mjs'), '// untracked\n')
  writeFileSync(join(root, 'staged.txt'), 'staged\n')
  git(root, 'add', 'staged.txt')
  rmSync(join(root, 'README.md'))
  writeFileSync(join(root, 'docs/private.md'), 'modified outside export selection\n')
  assert.throws(() => exportPublic({ root, destination }), error => {
    for (const path of ['lib/index.js', 'test/untracked.test.mjs', 'staged.txt', 'README.md', 'docs/private.md']) {
      assert.ok(error.message.includes(path), `${path} missing in ${error.message}`)
    }
    return true
  })
  assert.equal(existsSync(destination), false)
})

test('uncommitted changes block both npm run export and CLI export unless the explicit debug flag is given', t => {
  const { root, destination } = fixture(t)
  mkdirSync(join(root, 'scripts'))
  for (const file of ['public-release.mjs', 'build-packs.mjs', 'client-bundle.mjs', 'privacy.mjs']) {
    writeFileSync(join(root, 'scripts', file), readFileSync(new URL(`../scripts/${file}`, import.meta.url)))
  }
  commitAll(root)
  writeFileSync(join(root, 'lib/index.js'), 'export const name = "debug"\n')
  const cli = args => spawnSync(process.execPath, [join(root, 'scripts/public-release.mjs'), 'export', ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' },
  })
  const defaultRun = cli([join(root, '..', 'cli-default')])
  assert.equal(defaultRun.status, 1)
  assert.match(defaultRun.stderr, /lib\/index\.js/)

  const allowed = exportPublic({ root, destination, allowUncommitted: true })
  assert.equal(allowed.commit, git(root, 'rev-parse', 'HEAD').trim())
  assert.equal(readFileSync(join(destination, 'lib/index.js'), 'utf8'), 'export const name = "debug"\n')

  const flagFirst = join(root, '..', 'cli-flag-first'), flagLast = join(root, '..', 'cli-flag-last')
  for (const [args, target] of [[['--allow-uncommitted', flagFirst], flagFirst], [[flagLast, '--allow-uncommitted'], flagLast]]) {
    const run = cli(args)
    assert.equal(run.status, 0, run.stderr)
    assert.equal(JSON.parse(run.stdout).commit, git(root, 'rev-parse', 'HEAD').trim())
  }
  const unknownFlag = cli(['--unknown-option', join(root, '..', 'cli-bad-flag')])
  assert.equal(unknownFlag.status, 1)
})

test('rejects a package file list that diverges from the public manifest', t => {
  const { root, destination } = fixture(t)
  writeFileSync(join(root, 'package.json'), JSON.stringify({ files: ['README.md'] }))
  commitAll(root)
  assert.throws(() => exportPublic({ root, destination }), /files.*manifest/i)
  assert.equal(existsSync(destination), false)
})

test('privacy failure leaves no public export and reports the source line', t => {
  const { root, destination } = fixture(t)
  writeFileSync(join(root, 'README.md'), '# Example\n' + userInfo().username + '\n')
  commitAll(root)
  assert.throws(() => exportPublic({ root, destination }), /README\.md:2/)
  assert.equal(existsSync(destination), false)
})

test('refuses to overwrite an existing export', t => {
  const { root, destination } = fixture(t)
  mkdirSync(destination); writeFileSync(join(destination, 'keep'), 'keep\n')
  assert.throws(() => exportPublic({ root, destination }), /exist/i)
  assert.deepEqual(readdirSync(destination), ['keep'])
})

test('rejects tracked symlinks rather than copying outside the selected tree', t => {
  const { root, destination } = fixture(t)
  symlinkSync(join(root, 'docs/private.md'), join(root, 'test/link'))
  commitAll(root)
  assert.throws(() => exportPublic({ root, destination }), /symlink/i)
  assert.equal(existsSync(destination), false)
})

test('rejects traversal and missing source entries', t => {
  const { root, destination, manifest } = fixture(t)
  for (const entry of ['../private', 'missing.txt']) {
    manifest.sourceFiles = [entry]
    writeFileSync(join(root, 'public-files.json'), JSON.stringify(manifest))
    assert.throws(() => exportPublic({ root, destination }))
  }
})


/** OS adapters are replaced only in a separate process; this test runner stays unchanged. */
function systemIdentityProbe(unavailable = []) {
  const moduleUrl = new URL('../scripts/privacy.mjs', import.meta.url).href
  const source = `
    import assert from 'node:assert/strict'
    import os from 'node:os'
    import childProcess from 'node:child_process'
    import { syncBuiltinESMExports } from 'node:module'
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    const unavailable = ${JSON.stringify(unavailable)}
    os.hostname = () => {
      if (unavailable.includes('hostname')) throw new Error('unavailable')
      return 'Fixture-Node.local'
    }
    const calls = []
    childProcess.execFileSync = (command, args, options = {}) => {
      calls.push({ command, args, options })
      const key = command.endsWith('scutil') ? args[1] : command.endsWith('id') && args[0] === '-F' ? 'FullName' : ''
      if (unavailable.includes(key)) throw new Error('unavailable')
      const values = { ComputerName: 'Studio Notebook', LocalHostName: 'studio-device', FullName: 'Robin Green' }
      if (!(key in values)) throw new Error('unexpected identity command')
      const output = Buffer.from(values[key] + String.fromCharCode(10))
      return options.encoding && options.encoding !== 'buffer' ? output.toString(options.encoding) : output
    }
    syncBuiltinESMExports()
    const { privacyFindings } = await import(${JSON.stringify(moduleUrl)})
    const text = ['Fixture-Node.local', 'FIXTURE-NODE', 'STUDIO NOTEBOOK', 'STUDIO-DEVICE.local', 'studio-device', 'ROBIN GREEN', 'Robin', 'green', 'unrelated synthetic machine'].join(String.fromCharCode(10))
    const findings = privacyFindings(Buffer.from(text), 'identity-fixture.txt')
    // Check after collection so the optional lookup's catch cannot swallow an assertion.
    for (const { command, args, options } of calls) {
      if (command.endsWith('scutil')) {
        assert.equal(command, '/usr/sbin/scutil')
        assert.ok(['ComputerName', 'LocalHostName'].includes(args[1]))
        assert.deepEqual(args, ['--get', args[1]])
      } else {
        assert.equal(command, '/usr/bin/id')
        assert.deepEqual(args, ['-F'])
      }
      assert.equal(options.timeout, 1000)
    }
    console.log(JSON.stringify(findings.filter(item => item.rule === 'local-system-name').map(item => item.line)))
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
    encoding: 'utf8', timeout: 10_000,
  })
  assert.equal(result.status, 0, 'isolated identity probe must complete')
  return JSON.parse(result.stdout)
}

test('runtime machine names include local suffix variants and ignore case', () => {
  assert.deepEqual(systemIdentityProbe(), [1, 2, 3, 4, 5, 6])
})

for (const [source, expected] of [
  ['hostname', [3, 4, 5, 6]],
  ['ComputerName', [1, 2, 4, 5, 6]],
  ['LocalHostName', [1, 2, 3, 6]],
  ['FullName', [1, 2, 3, 4, 5]],
]) {
  test(`an unavailable ${source} lookup leaves other identity checks active`, () => {
    assert.deepEqual(systemIdentityProbe([source]), expected)
  })
}

test('unavailable identity sources do not make the privacy check fail', () => {
  assert.deepEqual(systemIdentityProbe(['hostname', 'ComputerName', 'LocalHostName', 'FullName']), [])
})

test('account full names match the full phrase rather than common component words', () => {
  assert.deepEqual(systemIdentityProbe(['hostname', 'ComputerName', 'LocalHostName']), [6])
})

test('the published files carry no owner quotations, private directories, addresses or tokens', () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  // Account and machine names depend on the machine running the test, so this repository-state check leaves them to `public:check`.
  const portable = new Set(['private-quotation', 'private-directory', 'email', 'token-like'])
  const findings = scanPublic(root).filter(item => portable.has(item.rule))
  assert.deepEqual(findings.map(item => `${item.file}:${item.line} ${item.rule}`), [])
})

test('中途复制失败不留下半份导出，同一路径能重试', async t => {
  const { root, destination } = fixture(t)
  const { default: fs } = await import('node:fs')
  const { syncBuiltinESMExports } = await import('node:module')
  const copy = fs.copyFileSync
  let calls = 0
  try {
    fs.copyFileSync = (...args) => {
      if (++calls === 2) throw new Error('ENOSPC')
      return copy(...args)
    }
    syncBuiltinESMExports()
    assert.throws(() => exportPublic({ root, destination }), /ENOSPC/)
  } finally {
    fs.copyFileSync = copy
    syncBuiltinESMExports()
  }
  assert.equal(existsSync(destination), false)
  assert.equal(exportPublic({ root, destination }).files, fixtureFiles.length)
  assert.throws(() => exportPublic({ root, destination }), /already exists/)
})

// 导出时的隐私检查按本机账号名查，只在导出用的机器上运行；GitHub 托管机器的账号名 runner 是代码里的常用词。
const hosted = process.env.RUNNER_ENVIRONMENT === 'github-hosted'

test('导出结果带四个台和合集的包目录与截图，只改了源码或包目录一边时检查不通过', { skip: hosted && '导出只在本机做' }, t => {
  const temp = mkdtempSync(join(tmpdir(), 'desks-export-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  // 从本检出导出一份源码，给一个台放上截图后提交，再从它导出：截图的有无不依赖仓库里现有的文件。
  const source = join(temp, 'source'), destination = join(temp, 'public')
  exportPublic({ destination: source, allowUncommitted: true })
  rmSync(join(source, 'packages'), { recursive: true, force: true })
  rmSync(join(source, 'packs/dsh-session-desk/screenshots'), { recursive: true, force: true })
  rmSync(join(source, 'packs/dsh-session-desk/screenshots.json'), { force: true })
  mkdirSync(join(source, 'packs/dsh-guard-desk/screenshots'), { recursive: true })
  writeFileSync(join(source, 'packs/dsh-guard-desk/screenshots/guard-1.zh.webp'), 'picture')
  writeFileSync(join(source, 'packs/dsh-guard-desk/screenshots.json'), '[]\n')
  git(source, 'init', '-q')
  commitAll(source)

  const result = exportPublic({ root: source, destination })
  const names = ['dsh-desks', 'dsh-guard-desk', 'dsh-review-desk', 'dsh-session-desk', 'dsh-usage-desk']
  assert.deepEqual(readdirSync(join(destination, 'packages')).sort(), names)
  for (const name of names) {
    assert.equal(JSON.parse(readFileSync(join(destination, 'packages', name, 'package.json'))).name, name)
  }
  assert.equal(readFileSync(join(destination, 'packages/dsh-guard-desk/screenshots/guard-1.zh.webp'), 'utf8'), 'picture')
  assert.ok(existsSync(join(destination, 'packages/dsh-guard-desk/screenshots.json')))
  assert.ok(result.notices.some(line => line.startsWith('dsh-session-desk:')))
  assert.ok(!result.notices.some(line => line.startsWith('dsh-guard-desk:') || line.startsWith('dsh-desks:')))
  assert.equal(existsSync(join(destination, 'lib/client.js')), false, '导出目录不留构建产物')

  assert.deepEqual(verifyPackages(destination), [])
  writeFileSync(join(destination, 'packages/dsh-usage-desk/README.md'), 'edited by hand\n')
  writeFileSync(join(destination, 'packages/dsh-usage-desk/extra.txt'), 'stray\n')
  rmSync(join(destination, 'packages/dsh-desks/LICENSE'))
  writeFileSync(join(destination, 'packs/dsh-guard-desk/screenshots/guard-1.zh.webp'), 'new picture')
  assert.deepEqual(verifyPackages(destination).map(line => line.split(':')[0]).sort(), [
    'packages/dsh-desks/LICENSE',
    'packages/dsh-guard-desk/screenshots/guard-1.zh.webp',
    'packages/dsh-usage-desk/README.md',
    'packages/dsh-usage-desk/extra.txt',
  ])
})

test('公开仓库提供中英文开发测试说明，写明不启动本机 App 的测试命令并从 README 链接', () => {
  const root = join(import.meta.dirname, '..')
  const published = new Set(publicFiles(root))
  const engines = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).engines.node
  const command = 'DSH_APP=/nonexistent/dsh-app DSH_PROTOCOL_APP=/nonexistent/dsh-app'
  for (const file of ['CONTRIBUTING.md', 'CONTRIBUTING.en.md']) {
    assert.ok(published.has(file), `${file} 未进公开导出`)
    const text = readFileSync(join(root, file), 'utf8')
    for (const expected of ['npm ci --legacy-peer-deps', 'npm run build', 'node --test', engines, command, '/Applications/DeepSeek Harness.app']) {
      assert.ok(text.includes(expected), `${file} 缺少 ${expected}`)
    }
  }
  assert.match(readFileSync(join(root, 'CONTRIBUTING.md'), 'utf8'), /不会启动本机的 DSH 应用/)
  assert.match(readFileSync(join(root, 'CONTRIBUTING.en.md'), 'utf8'), /do(?:es)? not launch the DSH app on your machine/i)
  assert.ok(readFileSync(join(root, 'README.md'), 'utf8').includes('](CONTRIBUTING.md)'))
  assert.ok(readFileSync(join(root, 'README.en.md'), 'utf8').includes('](CONTRIBUTING.en.md)'))
})

test('ui-guard.json 的 copyExclusions 只引用公开导出里的文件', () => {
  const root = join(import.meta.dirname, '..')
  const config = JSON.parse(readFileSync(join(root, 'ui-guard.json'), 'utf8'))
  const published = new Set(publicFiles(root))
  assert.deepEqual(Object.keys(config.copyExclusions ?? {}).filter(file => !published.has(file)), [])
})

test('更新说明进了仓库就要登记进公开清单，发版流程读它', t => {
  const root = join(import.meta.dirname, '..')
  if (!git(root, 'ls-files', '--', 'CHANGELOG.md').trim()) return t.skip('本检出还没有 CHANGELOG.md')
  assert.ok(publicFiles(root).includes('CHANGELOG.md'))
})
