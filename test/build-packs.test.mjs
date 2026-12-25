/**
 * 拆包的测试：清单生成四个台和合集（行归属、导出、宿主文件、语言文件、README、补丁），漏行、重行、漏文件、
 * 没有名字的行在写入前报错；装到一起按包名能解析到每一行，生成的补丁合在一起混装检查放行、和整包一起时拦下；
 * `npm run packs` 一条命令出六个 tgz（整包、四个台、合集），每个 tgz 里正好是该带的文件，版本、engines、许可跟
 * 整包一样；出包前后整包的 lib/client.js 和直接 `npm pack` 的 tgz 逐字节不变。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, posix } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { workbenchBundleConflict } from '../lib/bundle-guard.js'
import { buildPacks, listTarball, verifyTarball } from '../scripts/build-packs.mjs'
import { loadClient } from './react-harness.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const load = path => readFileSync(join(root, path), 'utf8')
const manifest = JSON.parse(load('scripts/packs.json'))
const full = JSON.parse(load('package.json'))
const configurationDocs = ['docs/configuration.md', 'docs/configuration.en.md']
const deskEntries = Object.values(manifest.packs)
const deskNames = deskEntries.map(entry => entry.package)
const collection = manifest.collection.package
const allEntries = [...deskEntries, manifest.collection]
const rowPrefix = 'dsh-workbench-'

/** 每个功能行归哪个台。首次发布以后行不能跨台挪动（只更新一个台的用户会被混装检查拦下），改这里等于发一次不兼容版本。 */
const OWNERSHIP = {
  'dsh-session-desk': ['tasks', 'session-cards', 'ask', 'reply', 'organize', 'attention', 'find', 'turn-nav', 'session-title',
    'session-keys', 'command-palette', 'checkpoints', 'rerun', 'notify', 'keep-awake', 'busy'],
  'dsh-review-desk': ['review', 'plan', 'git-commands', 'pages', 'browser-viewport'],
  'dsh-usage-desk': ['model-settings', 'model-switch', 'opencode-session', 'usage', 'quota', 'context', 'compaction'],
  'dsh-guard-desk': ['approval-rules', 'workspace-trust', 'workspace-folders', 'workspace-guard', 'mcp', 'memory', 'tool-discovery', 'presets'],
}

function scratch(t) {
  const path = mkdtempSync(join(tmpdir(), 'dwb-packs-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}

/** 生成一遍五个包：包名 → 目录。 */
function generate(t, options = {}) {
  const output = join(scratch(t), 'packs')
  return new Map(buildPacks({ output, ...options }).map(({ name, dir }) => [name, dir]))
}

/** 一个目录下的全部文件（相对那个目录），npm 总会丢掉的 .DS_Store 不算。 */
function walkIn(base, dir = '') {
  return readdirSync(join(base, dir), { recursive: true })
    .map(path => posix.join(dir, path.split('\\').join('/')))
    .filter(path => !path.endsWith('.DS_Store') && statSync(join(base, path)).isFile())
}
const walk = dir => walkIn(root, dir)
const readIn = (dir, path) => readFileSync(join(dir, path), 'utf8')
const jsonIn = (dir, path) => JSON.parse(readIn(dir, path))
const pathsOf = entries => entries.map(entry => entry.path.replace(/^package\//, '')).sort()
const fileOf = (entries, path) => entries.find(entry => entry.path === 'package/' + path)?.data.toString('utf8')

/** 补丁里功能组下的行（不含根行）。 */
const featureRows = patch => [...patch.split('\n  insert:\n')[1].matchAll(/^    - id: (\S+)$/gm)].slice(1).map(match => match[1])

/** 补丁里插入的行：id 和模块名。 */
const insertedRows = patch => [...patch.matchAll(/^ {4}- id: (\S+)\n {6}name: '?([^'\n]+)'?$/gm)].map(([, id, name]) => ({ id, name }))

/** 按 DSH 合并补丁的方式（插到顶层；`id` 加 `insert` 插进最后一个同名分组）把几份补丁合成守卫看到的行。 */
function compose(...patches) {
  const rows = []
  const groups = new Map()
  for (const patch of patches) {
    for (const block of patch.split(/^(?=- )/m).filter(part => part.startsWith('- '))) {
      const target = block.match(/^- id: (\S+)\n {2}insert:\n/)?.[1]
      if (!target && !block.startsWith('- insert:\n')) continue
      const list = target ? groups.get(target).config : rows
      for (const item of block.split(/^(?= {4}- id: )/m).slice(1)) {
        const id = item.match(/- id: (\S+)/)[1]
        const row = { id, name: item.match(/\n {6}name: '?([^'\n]+)'?/)[1] }
        const inject = item.match(/\n {6}inject: \[([^\]]+)\]/)?.[1]
        if (inject) row.inject = [inject]
        if (/\n {6}group: true/.test(item)) {
          row.config = []
          groups.set(id, row)
        }
        list.push(row)
      }
    }
  }
  return rows
}

test('清单写着五个包：包名、中英名字和说明、npm 说明和关键词', () => {
  assert.deepEqual(deskNames, Object.keys(OWNERSHIP))
  assert.equal(collection, 'dsh-desks')
  for (const entry of allEntries) {
    for (const field of ['title', 'description']) {
      for (const lang of ['zh', 'en']) assert.ok(entry[field][lang].trim(), `${entry.package} ${field} ${lang}`)
    }
    assert.equal(entry.npmDescription, `${entry.description.en} ${entry.description.zh}`, entry.package)
    assert.deepEqual(entry.keywords.slice(0, 3), ['dsh-plugin', 'deepseek-harness', 'dsh'], entry.package)
    assert.ok(entry.keywords.length >= 5 && entry.keywords.length <= 6, entry.package)
    assert.equal(new Set(entry.keywords).size, entry.keywords.length, entry.package)
  }
})

test('每一行属于哪个台固定不变，四个台合起来正好是整包的功能行', t => {
  const products = generate(t)
  const owned = Object.fromEntries(deskNames.map(name => [name, featureRows(readIn(products.get(name), 'cordis.patch.yml')).sort()]))
  assert.deepEqual(owned, Object.fromEntries(Object.entries(OWNERSHIP).map(([name, rows]) => [name, rows.map(row => rowPrefix + row).sort()])))
  assert.deepEqual(Object.values(owned).flat().sort(), featureRows(load('cordis.patch.yml')).sort())
})

test('四个台的 package.json、导出、补丁、宿主端和网页只认自己的名字', async t => {
  const products = generate(t)
  assert.deepEqual([...products.keys()], [...deskNames, collection])
  for (const entry of deskEntries) {
    const name = entry.package
    const dir = products.get(name)
    const pkg = jsonIn(dir, 'package.json')
    assert.equal(pkg.name, name)
    assert.equal(pkg.version, full.version)
    assert.deepEqual(pkg.engines, full.engines)
    assert.equal(pkg.license, full.license)
    assert.equal(pkg.private, undefined)
    assert.equal(pkg.description, entry.npmDescription)
    assert.deepEqual(pkg.keywords, entry.keywords)
    assert.deepEqual(pkg.files, full.files.filter(path => !configurationDocs.includes(path)
      && (entry.thirdPartyNotice || !['NOTICE', 'LICENSES'].includes(path))))
    for (const lang of ['zh', 'en']) assert.ok(pkg.exports[`./bundle-guard/locale/${lang}.json`], name)
    assert.deepEqual(pkg.repository, { type: 'git', url: 'git+https://github.com/Miint-Sunny/dsh-desks.git', directory: `packages/${name}` })
    assert.deepEqual(pkg.bugs, full.bugs)
    assert.equal(pkg.homepage, full.homepage)
    assert.equal(pkg.publishConfig.access, 'public')
    assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
    for (const value of Object.values(pkg.exports)) assert(existsSync(join(dir, value.default ?? value)), `${name} ${value}`)
    const patch = readIn(dir, 'cordis.patch.yml')
    assert.match(patch, new RegExp(`- id: ${name}-bundle-guard\\n      name: '${name}/bundle-guard'\\n      group: true\\n      config: \\[\\]`))
    assert.match(patch, new RegExp(`id: ${name}-single-root\\n      name: '${name}'\\n`))
    assert.match(patch, new RegExp(`name: cordis:group\\n      group: true\\n      inject: \\[${name}\\.bundle-allowed\\]`))
    assert.doesNotMatch(patch, /@miint-sunny\//, name)
    const source = readIn(dir, 'lib/client.js')
    assert(source.includes(`id: '${name}'`))
    // 语言文字的命名空间、插件页的配置页、功能清单接口都用自己的名字（src/client/package.js）。
    assert.deepEqual(source.match(/@miint-sunny\/dsh-workbench(?=['#`])/g) ?? [], [], name + ' 的网页里还留着整包的名字')
    const client = loadClient(pathToFileURL(join(dir, 'lib/client.js')))
    assert.deepEqual(client.get('ROW_PACKAGES'), [name, collection])
    assert.equal(client.get('FEATURES_PATH'), `api/${name}.features`)
    const root = await import(pathToFileURL(join(dir, 'lib/index.js')))
    assert.equal(root.name, name)
    const paths = []
    const ctx = { effect: run => run(), inject: (_names, mount) => mount(ctx), connection: { fetch: { register: route => { paths.push(route.path) } } } }
    root.apply(ctx)
    assert.deepEqual(paths, [`/api/${name}.features`])
  }
})

test('有配置页的行在单装和装合集时都能找到，两个包名各登记一次', t => {
  const products = generate(t)
  const configured = {
    'dsh-session-desk': ['ask', 'checkpoints', 'notify', 'rerun', 'session-cards', 'turn-nav'],
    'dsh-guard-desk': ['approval-rules'],
  }
  for (const name of deskNames) {
    const client = loadClient(pathToFileURL(join(products.get(name), 'lib/client.js')))
    const rows = [...readIn(products.get(name), 'lib/client.js').matchAll(/registerRowConfig\(ctx, '([\w-]+)'/g)].map(match => match[1])
    assert.deepEqual(rows.sort(), configured[name] ?? [], name)
    for (const row of rows) {
      const keys = []
      client.get('registerRowConfig')({ slots: { inject: (_slot, run) => run(), register: entry => { keys.push(entry.key) } } }, row, () => null)
      assert.deepEqual(keys, [`${name}#dsh-workbench-${row}`, `${collection}#dsh-workbench-${row}`])
    }
  }
})

test('单装权限台和安装合集都能从审批规则行修改同一份预设名单', async t => {
  const products = generate(t)
  const dir = products.get('dsh-guard-desk')
  let settings = { excludedPresets: ['whale', 'whale-*'] }
  const client = loadClient(pathToFileURL(join(dir, 'lib/client.js')), {
    async fetch(url, init) {
      assert.equal(url, '/api/dsh-workbench.approval-rules.presets')
      if (init.method === 'POST') settings = JSON.parse(init.body)
      return Response.json(settings)
    },
  })
  const { react } = client
  const rows = new Map()
  const ctx = {
    // 单装时部分服务可能不可用。宿主只在依赖齐全时调用挂载函数。
    inject(names, mount) {
      if (names.every(name => Object.hasOwn(ctx, name))) mount(ctx)
      return { dispose() {} }
    },
    slots: {
      inject: (name, run) => name === 'plugins.row.config' ? run() : () => {},
      register({ key }, render) { rows.set(key, render); return () => rows.delete(key) },
    },
    sidebarRightTabs: { register: () => () => {} },
  }
  const dispose = client.get('applyApprovalRules')({ ctx, t: key => key })
  for (const [name, text, next] of [['dsh-guard-desk', 'whale\nwhale-*', ''], [collection, '', 'demo\nteam-*']]) {
    const entry = rows.get(name + '#dsh-workbench-approval-rules')
    assert.equal(typeof entry, 'function', name)
    react.mount(react.React.createElement(entry, { view: 'page' }))
    await react.settle()
    const field = react.one(n => n.type === 'textarea')
    assert.equal(field.props.value, text)
    assert.equal(react.one(n => n.type === 'label').props.htmlFor, field.props.id)
    react.fire(field, 'onChange', { target: { value: next } })
    await react.settle()
    react.one(n => n.type === 'ui.SettingsForm').props.onSave()
    await react.settle()
    assert.deepEqual(settings, { excludedPresets: next ? next.split('\n') : [] })
    react.unmount()
  }
  dispose()
  assert.equal(rows.size, 0)
})

test('每个台用到的界面文字都在自己的词典里：漏了只有单装时才看得出来，界面上会显示词典的键', t => {
  const copyOf = file => loadClient(pathToFileURL(file)).get('({ zh: { ...SHARED_ZH, ...FEATURE_COPY.zh }, en: { ...SHARED_EN, ...FEATURE_COPY.en } })')
  const all = copyOf(join(root, 'lib/client.js'))
  const products = generate(t)
  for (const name of deskNames) {
    const file = join(products.get(name), 'lib/client.js')
    const own = copyOf(file)
    assert.deepEqual(Object.keys(own.zh).sort(), Object.keys(own.en).sort(), name)
    const used = new Set([...readFileSync(file, 'utf8').matchAll(/(['"`])([a-zA-Z][\w-]*(?:\.[\w-]+)+)\1/g)].map(match => match[2]).filter(key => Object.hasOwn(all.zh, key)))
    assert.ok(used.size > 0, name)
    assert.deepEqual([...used].filter(key => !Object.hasOwn(own.zh, key)), [], name)
  }
})

test('权限台带预设和内部模块：工作区信任默认停用，其余行（含按需加载工具）沿用整包默认值', t => {
  const products = generate(t)
  const rowBlock = (patch, row) => patch.match(new RegExp(`    - id: ${rowPrefix}${row}\\n      name: [^\\n]*\\n((?:      (?!name)[^\\n]*\\n)*)`))?.[1]
  const source = load('cordis.patch.yml')
  for (const name of deskNames) {
    const patch = readIn(products.get(name), 'cordis.patch.yml')
    for (const row of OWNERSHIP[name]) {
      const expected = name === 'dsh-guard-desk' && row === 'workspace-trust' ? '      disabled: true\n' : rowBlock(source, row)
      assert.equal(rowBlock(patch, row), expected, `${name} ${row}`)
    }
  }
  assert.deepEqual(manifest.packs.guard.disabled, ['workspace-trust'])
  const guard = jsonIn(products.get('dsh-guard-desk'), 'package.json')
  for (const key of ['./presets', './preset-mcp', './lsp', './lsp/locale/zh.json', './lsp/locale/en.json']) assert.ok(guard.exports[key], key)
  for (const name of deskNames.filter(name => name !== 'dsh-guard-desk')) {
    const exports = jsonIn(products.get(name), 'package.json').exports
    for (const key of ['./presets', './preset-mcp', './lsp']) assert.equal(exports[key], undefined, `${name} ${key}`)
  }
})

test('每个台带的宿主文件正好是各行和内部模块引用到的那些：缺一个、多一个都不行', t => {
  const products = generate(t)
  for (const name of deskNames) {
    const dir = products.get(name)
    const exports = jsonIn(dir, 'package.json').exports
    // 入口：导出的每个宿主模块；另起进程或按路径启动的文件由 new URL('./…', import.meta.url) 指到，也算引用。
    const todo = Object.values(exports).map(value => (value.default ?? value).slice(2)).filter(path => path.startsWith('lib/') && path !== 'lib/client.js')
    const seen = new Set()
    while (todo.length) {
      const path = todo.pop()
      if (seen.has(path)) continue
      assert(existsSync(join(dir, path)), `${name} 缺 ${path}`)
      seen.add(path)
      const source = readIn(dir, path)
      const specs = [
        ...source.matchAll(/^(?:import|export)(?=[\s{*'"])(?:\s*['"]([^'"]+)['"]|[\s\S]*?\bfrom\s*['"]([^'"]+)['"])/gm),
        ...source.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g),
        ...source.matchAll(/new URL\(\s*['"](\.\/[^'"]+)['"]\s*,\s*import\.meta\.url/g),
      ].map(match => match[1] ?? match[2]).filter(spec => spec.startsWith('.'))
      for (const spec of specs) todo.push(posix.normalize(posix.join(posix.dirname(path), spec)))
    }
    const packed = walkIn(dir, 'lib').filter(path => path !== 'lib/client.js')
    assert.deepEqual(packed.sort(), [...seen].sort(), name)
  }
  // 更换主文件夹的小进程和它的核对脚本只按路径启动，不经 import。
  for (const path of ['lib/workspace-move-helper.mjs', 'lib/workspace-move-appcheck.mjs', 'lib/workspace-move-check.js']) {
    assert(existsSync(join(products.get('dsh-guard-desk'), path)), path)
  }
})

test('插件页的名字、说明和详情文档：meta.detail 指向本语言的 README，README 原样拷自 packs/<包名>/', t => {
  const products = generate(t)
  for (const entry of allEntries) {
    const dir = products.get(entry.package)
    for (const [lang, file] of [['zh', 'README.md'], ['en', 'README.en.md']]) {
      const { meta } = jsonIn(dir, `locale/${lang}.json`)
      assert.equal(meta.title, entry.title[lang])
      assert.equal(meta.description, entry.description[lang])
      // DSH 只接受包内相对路径的 Markdown（plugin-detail 的 detailPath），找不到文件会报错。
      assert.equal(meta.detail, file)
      assert(existsSync(join(dir, meta.detail)))
      assert.equal(readIn(dir, file), load(`packs/${entry.package}/${file}`), `${entry.package} ${file}`)
    }
  }
})

const repoBlob = 'https://github.com/Miint-Sunny/dsh-desks/blob/main/'
const repoRaw = 'https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/'
const readmeLanguages = [['zh', 'README.md', 'README.en.md', '.md', '## 功能'], ['en', 'README.en.md', 'README.md', '.en.md', '## Features']]
const deskDoc = name => name.slice('dsh-'.length)
const targetsOf = text => [...text.matchAll(/(!?)\[[^\]]*\]\(([^)\s]+)\)/g)].map(([, image, target]) => ({ image: image === '!', target }))
const rowTitle = (row, lang) => JSON.parse(load(`locale/${row}/${lang}.json`)).meta.title

test('各包 README：包名和版本范围一致，链接和图片都是指向公开仓库的绝对地址', () => {
  for (const entry of allEntries) {
    const name = entry.package
    for (const [lang, file, other, suffix] of readmeLanguages) {
      const where = `${name} ${file}`
      const text = load(`packs/${name}/${file}`)
      for (const part of [name, full.engines.dsh]) assert.ok(text.includes(part), `${where}: ${part}`)
      const targets = targetsOf(text)
      for (const { target } of targets) assert.match(target, /^https:\/\//, `${where}: ${target}`)
      const links = targets.filter(item => !item.image).map(item => item.target)
      assert.ok(links.includes(`${repoBlob}packages/${name}/${other}`), `${where}: 另一种语言`)
      assert.ok(links.includes(`${repoBlob}packages/${name}/LICENSE`), `${where}: LICENSE`)
      // docs/workspace-trust*.md 不属于这几份说明，这里只核对其余的 docs 链接有对应文件。
      for (const link of links.filter(link => link.startsWith(repoBlob + 'docs/') && !link.includes('/workspace-trust'))) {
        assert.ok(existsSync(join(root, link.slice(repoBlob.length).split('#')[0])), `${where}: ${link}`)
      }
      const desk = deskNames.includes(name)
      if (desk) assert.ok(links.includes(`${repoBlob}docs/${deskDoc(name)}${suffix}`), `${where}: 详细说明`)
      const images = targets.filter(item => item.image).map(item => item.target)
      const expected = desk
        ? [1, 2, 3].map(index => `${repoRaw}packages/${name}/screenshots/${deskDoc(name).replace('-desk', '')}-${index}.${lang}.webp`)
        : [`${repoRaw}docs/media/demo.${lang}.gif`]
      assert.deepEqual(images.sort(), expected, `${where}: 图片`)
      assert.equal(text.includes('NOTICE'), name === 'dsh-usage-desk', `${where}: NOTICE`)
    }
  }
})

test('各台 README 的功能清单和插件页的行一一对应，详细说明提到每一行，中英图片齐全', () => {
  for (const [name, rows] of Object.entries(OWNERSHIP)) {
    for (const [lang, file, , suffix, heading] of readmeLanguages) {
      const section = load(`packs/${name}/${file}`).split(`\n${heading}\n`)[1].split('\n## ')[0]
      const listed = [...section.matchAll(/^- \*\*(.+?)\*\*/gm)].map(match => match[1])
      assert.deepEqual(listed.sort(), rows.map(row => rowTitle(row, lang)).sort(), `${name} ${file}`)
      const detail = load(`docs/${deskDoc(name)}${suffix}`)
      for (const row of rows) assert.ok(detail.toLowerCase().includes(rowTitle(row, lang).toLowerCase()), `${name} ${suffix}: ${row}`)
      for (const index of [1, 2, 3]) {
        assert.ok(detail.includes(`${repoRaw}packages/${name}/screenshots/${deskDoc(name).replace('-desk', '')}-${index}.${lang}.webp`), `${name} ${suffix} 图 ${index}`)
      }
    }
  }
})

test('合集依赖四个台的精确版本，带自己的语言文件和 README，不带代码', t => {
  const products = generate(t)
  const dir = products.get(collection)
  const pkg = jsonIn(dir, 'package.json')
  assert.equal(pkg.name, collection)
  assert.equal(pkg.version, full.version)
  assert.deepEqual(pkg.engines, full.engines)
  assert.equal(pkg.license, full.license)
  assert.equal(pkg.private, undefined)
  assert.equal(pkg.description, manifest.collection.npmDescription)
  assert.deepEqual(pkg.keywords, manifest.collection.keywords)
  assert.equal(pkg.repository.directory, `packages/${collection}`)
  assert.deepEqual(pkg.bugs, full.bugs)
  assert.equal(pkg.homepage, full.homepage)
  assert.equal(pkg.publishConfig.access, 'public')
  assert.deepEqual(pkg.dsh, { bundle: { patch: './cordis.patch.yml' } })
  assert.deepEqual(pkg.dependencies, Object.fromEntries(deskNames.map(name => [name, full.version])))
  assert.equal(readIn(dir, 'LICENSE'), load('LICENSE'))
  assert.deepEqual(walkIn(dir).sort(), ['LICENSE', 'README.en.md', 'README.md', 'cordis.patch.yml', 'locale/en.json', 'locale/zh.json', 'package.json'])
  for (const value of Object.values(pkg.exports)) assert(existsSync(join(dir, value)), value)
})

test('合集和单装的补丁里，同一 id 不能同名，功能行和中英文说明仍指向同一文件', t => {
  const products = generate(t)
  const rows = name => insertedRows(readIn(products.get(name), 'cordis.patch.yml'))
  const bundled = new Map(rows(collection).map(row => [row.id, row.name]))
  for (const name of deskNames) {
    const { exports } = jsonIn(products.get(name), 'package.json')
    assert.equal(bundled.get(name + '-root'), name)
    assert.equal(bundled.get(name + '-bundle'), '@deepseek-ai/cordis-plugin-group')
    for (const row of rows(name)) {
      const other = bundled.get(row.id)
      assert.notEqual(other, row.name, row.id)
      if (!row.name.startsWith(name + '/')) continue
      assert.ok(other?.startsWith(name + '/'), row.id)
      for (const suffix of ['', '/locale/zh.json', '/locale/en.json']) {
        const target = exports['.' + row.name.slice(name.length) + suffix]
        assert.ok(target, row.name + suffix)
        assert.deepEqual(exports['.' + other.slice(name.length) + suffix], target, other + suffix)
      }
    }
  }
})

test('装到一起按包名解析：每一行、行的语言文件、包的语言文件和预设内部模块都找得到', t => {
  const products = generate(t)
  const consumer = scratch(t)
  writeFileSync(join(consumer, 'package.json'), '{"name":"pack-consumer","type":"module","private":true}\n')
  for (const [name, dir] of products) cpSync(dir, join(consumer, 'node_modules', name), { recursive: true })
  const specifiers = new Set(['dsh-guard-desk/preset-mcp', 'dsh-guard-desk/lsp'])
  for (const name of [...deskNames, collection]) for (const lang of ['zh', 'en']) specifiers.add(`${name}/locale/${lang}.json`)
  for (const name of deskNames) specifiers.add(name + '/client')
  for (const dir of products.values()) {
    for (const { name } of insertedRows(readIn(dir, 'cordis.patch.yml'))) {
      if (name === 'cordis:group' || name === '@deepseek-ai/cordis-plugin-group') continue
      specifiers.add(name)
      for (const lang of ['zh', 'en']) specifiers.add(`${name}/locale/${lang}.json`)
    }
  }
  const resolved = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '--eval',
    `import { existsSync } from 'node:fs'; import { fileURLToPath } from 'node:url'
     console.log(JSON.stringify(${JSON.stringify([...specifiers])}.filter(value => {
       try { return !existsSync(fileURLToPath(import.meta.resolve(value))) } catch { return true } })))`], { cwd: consumer, encoding: 'utf8' }))
  assert.deepEqual(resolved, [])
})

test('生成的补丁合在一起：四个台单装、合集加单装、同一个台装两份都放行；旧整包和任何一个台一起时拦下', t => {
  const products = generate(t)
  const patch = name => readIn(products.get(name), 'cordis.patch.yml')
  const conflicts = rows => deskNames.map(name => workbenchBundleConflict(rows, name)).filter(Boolean)
  assert.deepEqual(conflicts(compose(...deskNames.map(patch))), [])
  assert.deepEqual(conflicts(compose(patch(collection))), [])
  for (const name of deskNames) {
    assert.deepEqual(conflicts(compose(patch(collection), patch(name))), [], `合集 + ${name}`)
    assert.deepEqual(conflicts(compose(patch(name), patch(collection))), [], `${name} + 合集`)
    assert.deepEqual(conflicts(compose(patch(name), patch(name))), [], `${name} 两份`)
    const mixed = compose(load('cordis.patch.yml'), patch(name))
    for (const owner of ['dsh-workbench', name]) assert.ok(workbenchBundleConflict(mixed, owner)?.includes('@miint-sunny/dsh-workbench'), `旧整包 + ${name}: ${owner}`)
  }
  assert.equal(conflicts(compose(load('cordis.patch.yml'), patch(collection))).length, deskNames.length)
  for (const old of ['usage', 'checkpoints', 'review', 'navigation', 'pages', 'settings', 'essentials']) {
    const owner = rowPrefix + old
    const legacy = { id: owner + '-bundle', name: 'cordis:group', inject: [owner + '.bundle-allowed'], config: [] }
    const mixed = [...compose(patch(collection), patch('dsh-session-desk')), legacy]
    for (const name of deskNames) assert.ok(workbenchBundleConflict(mixed, name)?.includes('@miint-sunny/' + owner), name + ' + ' + owner)
  }
})

test('各台和整包都保留 DSH 自带的首条消息起名行', t => {
  assert.doesNotMatch(load('cordis.patch.yml'), /session-title-llm/)
  for (const [name, dir] of generate(t)) assert.doesNotMatch(readIn(dir, 'cordis.patch.yml'), /session-title-llm/, name)
})

test('整包补丁里功能组以外的行一律拒绝：台的补丁按行重写，组外的改动（例如改 DSH 自带的行）带不过去', t => {
  const output = join(scratch(t), 'packs')
  const patch = load('cordis.patch.yml')
  for (const row of ['disabled: true', 'inject: [dsh-workbench.bundle-allowed]', 'config: {}']) {
    assert.throws(() => buildPacks({ output, patch: `${patch}- id: session-title-llm\n  ${row}\n` }), /unsupported Workbench patch structure/, row)
  }
  assert(!existsSync(output))
})

test('版本号比套件装过的 0.1.0 新（插件同步只比版本号），安装说明保留从独立插件迁移的说明', () => {
  assert.ok(full.version.localeCompare('0.1.0', undefined, { numeric: true }) > 0, full.version)
  const migration = (file, heading) => load(file).split(heading)[1]?.split('\n## ')[0] ?? ''
  for (const [file, heading] of [['docs/installation.md', '## 从独立插件迁移'], ['docs/installation.en.md', '## Migrating from the standalone plugins']]) {
    const section = migration(file, heading)
    for (const part of ['@miint-sunny/dsh-model-settings', '@miint-sunny/dsh-session-title-headtail', 'session-title-headtail', 'dsh-workbench-model-settings', 'dsh-workbench-session-title']) {
      assert.ok(section.includes(part), `${file}: ${part}`)
    }
  }
})

test('根 README 写的 DSH 版本范围和 engines 一致', () => {
  for (const file of ['README.md', 'README.en.md']) {
    const readme = load(file)
    assert.ok(readme.includes(full.engines.dsh), `${file} DSH range`)
    assert.doesNotMatch(readme, /0\.2\.2-rc\.2 <0\.3\.0-0|22\.19\.0/, file)
  }
})

test('会话标题说明明确保留 DSH 自带首条起名，不暗示工作台接管官方标题行', () => {
  // docs/development.md 不进公开仓库（public-files.json），只在有它的检出里一起核对。
  const files = ['README.md', 'README.en.md', 'scripts/packs.json', 'locale/session-title/zh.json', 'locale/session-title/en.json', 'docs/development.md']
  const texts = Object.fromEntries(files.filter(file => existsSync(join(root, file))).map(file => [file, load(file)]))
  for (const [file, text] of Object.entries(texts)) {
    assert.doesNotMatch(text, /不会回到 DSH 自带的模型起名|不会自己回来|does not bring back DSH's built-in model naming/, file)
  }
  assert.match(JSON.parse(texts['locale/session-title/zh.json']).meta.description, /保留 DSH 自带的首条消息/)
  assert.match(JSON.parse(texts['locale/session-title/en.json']).meta.description, /Keeps DSH’s built-in first-message titles/)
  assert.doesNotMatch(texts['README.md'], /这一行开着时顶替 DSH 自带|停用这一行后.*标题随即回来/)
  assert.doesNotMatch(texts['README.en.md'], /takes the place of DSH's built-in first-message|When this row is off.*titles come back/)
})

test('an omitted or repeated feature row fails before generating packages', t => {
  const output = join(scratch(t), 'packs')
  const missing = structuredClone(manifest)
  missing.packs.guard.rows = missing.packs.guard.rows.filter(row => row !== 'tool-discovery')
  assert.throws(() => buildPacks({ output, manifest: missing }), /missing row.*dsh-workbench-tool-discovery/)
  const duplicate = structuredClone(manifest)
  duplicate.packs.guard.rows.push('context')
  assert.throws(() => buildPacks({ output, manifest: duplicate }), /duplicate row.*dsh-workbench-context/)
  assert(!existsSync(output))
})

test('漏了宿主文件、网页文件，功能行没有名字，停用或内部模块写错：写入前报错，不生成半套包', t => {
  const output = join(scratch(t), 'packs')
  const noStore = structuredClone(manifest)
  noStore.packs.usage.lib = noStore.packs.usage.lib.filter(path => path !== 'lib/usage-store.js')
  assert.throws(() => buildPacks({ output, manifest: noStore }),
    /dsh-usage-desk missing lib dependency: lib\/[\w/-]+\.js imports lib\/usage-store\.js/)
  const noInternal = structuredClone(manifest)
  noInternal.packs.guard.lib = noInternal.packs.guard.lib.filter(path => path !== 'lib/preset-mcp.js')
  assert.throws(() => buildPacks({ output, manifest: noInternal }), /dsh-guard-desk missing export file: lib\/preset-mcp\.js/)
  const noClient = structuredClone(manifest)
  noClient.packs.usage.client = noClient.packs.usage.client.filter(path => path !== 'src/client/usage.js')
  assert.throws(() => buildPacks({ output, manifest: noClient }), /missing client file: src\/client\/usage\.js/)
  const unnamed = structuredClone(manifest)
  unnamed.packs.guard.rows.push('nameless')
  const patch = load('cordis.patch.yml') + "    - id: dsh-workbench-nameless\n      name: '@miint-sunny/dsh-workbench/nameless'\n"
  assert.throws(() => buildPacks({ output, manifest: unnamed, patch }), /no title for row: nameless/)
  const wrongDisabled = structuredClone(manifest)
  wrongDisabled.packs.guard.disabled = ['usage']
  assert.throws(() => buildPacks({ output, manifest: wrongDisabled }), /dsh-guard-desk disables a row it does not carry: usage/)
  const wrongInternal = structuredClone(manifest)
  wrongInternal.packs.guard.internal = ['preset-mpc']
  assert.throws(() => buildPacks({ output, manifest: wrongInternal }), /unknown internal export: preset-mpc/)
  assert(!existsSync(output))
})

test('tgz 里的文件和预期对不上、名字或版本不一致、有包外路径，都报错', () => {
  const entry = (path, data = '') => ({ path: 'package/' + path, data: Buffer.from(data) })
  const manifestOf = (name, version) => entry('package.json', JSON.stringify({ name, version }))
  const expected = { name: 'dsh-usage-desk', version: full.version, files: ['package.json', 'LICENSE', 'README.md', 'lib/index.js'] }
  const good = [manifestOf('dsh-usage-desk', full.version), entry('LICENSE'), entry('README.md'), entry('lib/index.js')]
  assert.doesNotThrow(() => verifyTarball(expected, good))
  assert.throws(() => verifyTarball(expected, good.filter(item => item.path !== 'package/LICENSE')),
    /dsh-usage-desk.*missing.*LICENSE/)
  assert.throws(() => verifyTarball(expected, [...good, entry('test/usage.test.mjs')]),
    /dsh-usage-desk.*unexpected.*test\/usage\.test\.mjs/)
  assert.throws(() => verifyTarball(expected, [manifestOf('dsh-usage-desk', '0.0.9'), ...good.slice(1)]),
    new RegExp(`dsh-usage-desk.*version 0\\.0\\.9.*${full.version.replaceAll('.', '\\.')}`))
  assert.throws(() => verifyTarball(expected, [manifestOf('dsh-workbench', full.version), ...good.slice(1)]),
    /dsh-usage-desk.*name dsh-workbench\b/)
  assert.throws(() => verifyTarball(expected, [...good, { path: 'other/x.js', data: Buffer.from('') }]),
    /dsh-usage-desk.*outside package\/: other\/x\.js/)
})

test('npm run packs：一条命令出六个 tgz；npm run build 的产物和整包 tgz 逐字节不变', async t => {
  const path = scratch(t)
  const npm = args => execFileSync('npm', args, {
    cwd: root,
    env: { ...process.env, HOME: path, npm_config_userconfig: join(path, 'npmrc'), npm_config_cache: join(path, 'cache'), npm_config_offline: 'true' },
    stdio: 'pipe',
  })
  const makeTarball = dir => {
    mkdirSync(dir)
    const [pack] = JSON.parse(npm(['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', dir]))
    return readFileSync(join(dir, pack.filename))
  }
  const existingBuild = load('scripts/build-client.mjs')
  npm(['run', 'build'])
  const beforeClient = readFileSync(join(root, 'lib/client.js'))
  const beforeTarball = makeTarball(join(path, 'before'))
  const output = join(path, 'packs')
  npm(['run', 'packs', '--', output])
  const archive = name => `${name.replace(/^@/, '').replace('/', '-')}-${full.version}.tgz`
  const names = [full.name, ...deskNames, collection]
  const tarballs = Object.fromEntries(names.map(name => [name, listTarball(readFileSync(join(output, archive(name))))]))

  await t.test('出包前后 npm run build 的产物和整包 tgz 逐字节不变，出来的整包就是直接 npm pack 的那份', () => {
    assert.equal(load('scripts/build-client.mjs'), existingBuild)
    assert.deepEqual(readFileSync(join(root, 'lib/client.js')), beforeClient)
    assert.deepEqual(makeTarball(join(path, 'after')), beforeTarball)
    assert.deepEqual(readFileSync(join(output, archive(full.name))), beforeTarball)
  })

  await t.test('输出目录里正好六个 tgz，名字都带整包的版本', () => {
    assert.deepEqual(readdirSync(output).filter(file => !file.startsWith('.')).sort(), names.map(archive).sort())
  })

  await t.test('每个包的 package.json：名字、版本、engines、许可、补丁和整包一致，LICENSE 同一份，只有整包带配置文档，不带测试、源码或截图', () => {
    for (const [name, entries] of Object.entries(tarballs)) {
      const pkg = JSON.parse(fileOf(entries, 'package.json'))
      assert.equal(pkg.name, name)
      assert.equal(pkg.version, full.version)
      assert.deepEqual(pkg.engines, full.engines)
      assert.equal(pkg.license, 'MIT')
      assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
      assert.equal(fileOf(entries, 'LICENSE'), load('LICENSE'))
      assert(entries.every(item => item.path.startsWith('package/')), name)
      const docs = entries.filter(item => item.path.startsWith('package/docs/')).map(item => item.path.slice('package/'.length)).sort()
      assert.deepEqual(docs, name === full.name ? [...configurationDocs].sort() : [], name)
      const extra = entries.filter(item => /^package\/(?:test|scripts|src|packs)\//.test(item.path) || item.path.endsWith('.png'))
      assert.deepEqual(extra.map(item => item.path).sort(), [], name)
    }
  })

  await t.test('每个台的 tgz 里正好是清单里的宿主文件、网页脚本和各行的语言文件，加补丁、许可、README', () => {
    for (const pack of deskEntries) {
      const expected = new Set(['package.json', 'LICENSE', 'README.md', 'README.en.md', 'cordis.patch.yml', 'lib/client.js',
        ...manifest.shared.lib, ...pack.lib, 'locale/en.json', 'locale/zh.json', ...pack.thirdPartyNotice ? ['NOTICE', 'LICENSES/Apache-2.0.txt'] : []])
      for (const row of [...pack.rows, ...pack.internal ?? [], 'bundle-guard']) {
        for (const lang of ['en', 'zh']) if (existsSync(join(root, `locale/${row}/${lang}.json`))) expected.add(`locale/${row}/${lang}.json`)
      }
      assert.deepEqual(pathsOf(tarballs[pack.package]), [...expected].sort(), pack.package)
    }
  })

  await t.test('整包 tgz 包含运行文件、双语配置文档、package.json、README、许可和补丁', () => {
    const expected = ['package.json', 'README.md', 'README.en.md', 'LICENSE', 'NOTICE', 'cordis.patch.yml', ...configurationDocs, ...walk('LICENSES'), ...walk('lib'), ...walk('locale')].sort()
    assert.deepEqual(pathsOf(tarballs[full.name]), expected)
  })

  await t.test('第三方声明只随含有那些代码的包分发：NOTICE 点名的文件都在带声明的包里，不带声明的包里一个都没有', () => {
    const noticed = [...new Set(load('NOTICE').match(/(?<![\w/.-])(?:lib|src)\/[\w./-]+\.js/g))]
    assert(noticed.length > 10, noticed.join(' '))
    const carried = []
    for (const [name, entries] of Object.entries(tarballs)) {
      const client = fileOf(entries, 'lib/client.js') ?? ''
      const has = path => path.startsWith('src/') ? client.includes(`// ---- ${path} ----`) : fileOf(entries, path) !== undefined
      if (fileOf(entries, 'NOTICE') === undefined) {
        assert.deepEqual(noticed.filter(has), [], `${name} 带了第三方代码却没有声明`)
        assert.equal(fileOf(entries, 'LICENSES/Apache-2.0.txt'), undefined, name)
      } else {
        carried.push(name)
        assert.deepEqual(noticed.filter(path => !has(path)), [], `${name} 的声明点到了包里没有的文件`)
        assert.equal(fileOf(entries, 'NOTICE'), load('NOTICE'), name)
        assert.equal(fileOf(entries, 'LICENSES/Apache-2.0.txt'), load('LICENSES/Apache-2.0.txt'), name)
      }
    }
    assert.deepEqual(carried.sort(), [full.name, 'dsh-usage-desk'].sort())
    assert.match(load('NOTICE'), /Copyright \(c\) 2026 DeepSeek/)
    assert.match(load('NOTICE'), /Copyright \(c\) 2021 Basten Gao/)
    assert.match(load('NOTICE'), /LICENSES\/Apache-2\.0\.txt/)
    // 第三方代码的文件都在 NOTICE 里点名。
    for (const path of ['lib/quota-adapters.js', 'lib/quota.js', 'lib/usage-holidays.js', 'lib/model-settings/key-ref.js']) assert(load('NOTICE').includes(path), path)
    assert.match(load('LICENSES/Apache-2.0.txt'), /Apache License\s+Version 2\.0, January 2004/)
    for (const path of walk('lib').concat(walk('src')).filter(path => path !== 'lib/client.js')) assert.doesNotMatch(load(path), /README「第三方来源」/, path)
  })

  await t.test('整包导出的所有运行时入口都在实际 tgz 内，无需安装时构建', () => {
    const entries = tarballs[full.name]
    const pkg = JSON.parse(fileOf(entries, 'package.json'))
    for (const value of Object.values(pkg.exports)) assert(fileOf(entries, (value.default ?? value).replace(/^\.\//, '')), String(value))
  })
})

test('编程入口相对路径能生成整包、四个台和合集', async t => {
  const { buildTarballs } = await import('../scripts/build-packs.mjs')
  const { relative } = await import('node:path')
  const output = join(scratch(t), 'relative-artifacts')
  const archives = buildTarballs({ output: relative(process.cwd(), output) })
  assert.equal(archives.length, 6)
  for (const item of archives) assert.ok(existsSync(item.file))
})

test('客户端语法错误不能覆盖先前可用产物', async t => {
  const dir = scratch(t)
  mkdirSync(join(dir, 'scripts'))
  for (const file of ['scripts/build-client.mjs', 'scripts/client-bundle.mjs', 'src', 'lib']) cpSync(join(root, file), join(dir, file), { recursive: true })
  const build = () => execFileSync(process.execPath, ['scripts/build-client.mjs'], { cwd: dir, stdio: 'pipe' })
  build()
  const output = join(dir, 'lib/client.js')
  const before = readFileSync(output)
  writeFileSync(join(dir, 'src/client/features.js'), 'const invalid =\n;\n', { flag: 'a' })
  assert.throws(build)
  assert.ok(readFileSync(output).equals(before))
})

test('拒绝归档长度不足、错误大小和重复路径', async () => {
  const { gzipSync } = await import('node:zlib')
  const make = size => {
    const header = Buffer.alloc(512)
    header.write('package/file')
    header.write(size, 124)
    return header
  }
  const entry = Buffer.concat([make('10'), Buffer.alloc(512)])
  for (const tar of [entry.subarray(0, 515), entry.subarray(0, 520), make('2xx'), Buffer.concat([entry, entry])]) {
    assert.throws(() => listTarball(gzipSync(tar)))
  }
  const item = { path: 'package/package.json', data: Buffer.from(JSON.stringify(full)) }
  assert.throws(() => verifyTarball({ name: full.name, version: full.version, files: ['package.json'] }, [item, item]))
})
