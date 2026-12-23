/**
 * 拆包：从现有整包的行和源码生成四个台和一个合集，再连同整包打成六个 tgz（`npm run packs`）。
 * 清单是 scripts/packs.json，各包的 README 放在 packs/<包名>/。整包只在开发和测试时使用，仍由
 * scripts/build-client.mjs 单独构建，它的 tgz 就是在仓库根直接 `npm pack` 的那份。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, posix, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Script } from 'node:vm'
import { gunzipSync } from 'node:zlib'
import { officialRowGrant } from '../lib/official-rows.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const fullName = '@miint-sunny/dsh-workbench'
const rowPrefix = 'dsh-workbench'
const bundleId = name => name.split('/').at(-1)
const generated = '.workbench-packs'
/** 每个台都有的导出；其余导出按本台的功能行和内部模块筛。 */
const packageExports = ['.', './client', './bundle-guard', './cordis.patch.yml', './package.json', './locale/en.json', './locale/zh.json']
const readmeFiles = { zh: 'README.md', en: 'README.en.md' }
/** 第三方声明和许可全文：只进清单里标了 `thirdPartyNotice`（含有那些代码）的包。 */
const thirdPartyFiles = ['NOTICE', 'LICENSES']
const read = path => readFileSync(join(root, path), 'utf8')
const readJson = path => JSON.parse(read(path))
const json = value => JSON.stringify(value, null, 2) + '\n'

function bundlePatchHeader(name, rootId, modules = name, group = 'cordis:group') {
  const id = bundleId(name)
  return `- insert:
    - id: ${id}-bundle-guard
      name: '${modules}/bundle-guard'
      group: true
      config: []
    - id: ${id}-bundle-status
      name: '${modules}/bundle-guard'
      inject: [${id}.bundle-state]
      config: { bundle: ${id}, report: true }
    - id: ${id}-bundle
      name: ${group}
      group: true
      inject: [${id}.bundle-allowed]
      config: []
- id: ${id}-bundle
  insert:
    - id: ${rootId}
      name: '${name}'
`
}

/** 组外等本包许可的 DSH 自带行：一段只有 `- id: <行>` 和 `inject: [dsh-workbench.<行>-allowed]` 两行（official-rows.js）。 */
const officialSegment = /^- id: ([\w-]+)\n {2}inject: \[dsh-workbench\.\1-allowed\]\n/gm

/**
 * 读整包补丁：功能组里的行，和组外等许可的 DSH 自带行。别的写法一律报错。
 * @param {string} text 整包的 cordis.patch.yml。
 * @returns {{rows: Map<string, {id: string, module: string, flags?: string}>, official: string[]}} 功能行（含根行），和组外等许可的 DSH 自带行的 id。
 */
function readRows(text) {
  const header = bundlePatchHeader(fullName, rowPrefix)
  const content = text.split('\n').filter(line => line.trim() && !line.startsWith('#')).join('\n') + '\n'
  if (!content.startsWith(header)) throw new Error('unsupported Workbench bundle guard')
  const children = content.slice(header.length)
  const pattern = /^    - id: ([\w-]+)\n      name: [\'"]?([\w@/-]+)[\'"]?\n(      disabled: (?:true|false)\n)?/gm
  const rows = new Map([[rowPrefix, { id: rowPrefix, module: fullName }]])
  for (const [, id, module, flags = ''] of children.matchAll(pattern)) {
    if (rows.has(id)) throw new Error(`duplicate source row: ${id}`)
    rows.set(id, { id, module, flags })
  }
  const rest = children.replace(pattern, '')
  const official = [...rest.matchAll(officialSegment)].map(match => match[1])
  if (rest.replace(officialSegment, '').trim() || rows.size === 1) throw new Error('unsupported Workbench patch structure')
  for (const id of official) if (official.indexOf(id) !== official.lastIndexOf(id)) throw new Error(`duplicate official row: ${id}`)
  return { rows, official }
}

/**
 * 核对组外等许可的 DSH 自带行和清单 `officialRows`（功能行 → 它顶替的 DSH 自带行）一一对上。
 * @param {string[]} official readRows 读出的 DSH 自带行。
 * @param {Map<string, object>} rows 功能行。
 * @param {Record<string, string[]>} officialRows 清单里的对应。
 */
function checkOfficialRows(official, rows, officialRows) {
  for (const feature of Object.keys(officialRows)) {
    if (!rows.has(`${rowPrefix}-${feature}`)) throw new Error(`official rows for unknown row: ${feature}`)
  }
  exactCoverage(official, Object.values(officialRows).flat(), 'official row')
}

function exactCoverage(actual, claimed, kind) {
  const all = new Set(actual)
  const pending = new Set(all)
  for (const item of claimed) {
    if (!all.has(item)) throw new Error(`unknown ${kind}: ${item}`)
    if (!pending.delete(item)) throw new Error(`duplicate ${kind}: ${item}`)
  }
  if (pending.size) throw new Error(`missing ${kind}: ${[...pending].join(', ')}`)
}

/**
 * 每个功能行在插件页上的名字和说明来自 `locale/<行>/<语言>.json`。缺名字、缺说明，或整包没有导出这两个文件时
 * 写入前报错：拆出的包按整包的导出带语言文件，漏了会让这一行在 DSH 里挂载失败。
 */
function checkRowLocales(features, full) {
  const filled = value => typeof value === 'string' && value.trim() !== ''
  for (const row of features) {
    for (const lang of ['zh', 'en']) {
      const path = `locale/${row}/${lang}.json`
      const meta = existsSync(join(root, path)) ? readJson(path).meta : undefined
      if (!filled(meta?.title)) throw new Error(`no title for row: ${row} (${lang})`)
      if (!filled(meta.description)) throw new Error(`no description for row: ${row} (${lang})`)
      if (full.exports[`./${row}/locale/${lang}.json`] !== `./${path}`) throw new Error(`missing locale export for row: ${row} (${lang})`)
    }
  }
}

function clientOrder() {
  const body = read('scripts/build-client.mjs').match(/^const ORDER = \[\n([\s\S]*?)^\]\n/m)?.[1]
  if (!body) throw new Error('whole-package client order has moved')
  return body.trimEnd().split('\n').map(line => {
    const path = line.match(/^  '([^']+)',$/)?.[1]
    if (!path) throw new Error('unsupported whole-package client order')
    return path
  })
}

function extractHelpers(sources, locations) {
  const helpers = []
  for (const [path, names] of Object.entries(locations)) {
    let source = sources.get(path)
    for (const name of names) {
      if (!/^\w+$/u.test(name)) throw new Error(`invalid client helper: ${name}`)
      const pattern = new RegExp(`^(?:export )?(?:async )?function ${name}\\([^\\n]*\\) \\{\\n[\\s\\S]*?^\\}\\n`, 'gm')
      const matches = [...source.matchAll(pattern)]
      if (matches.length !== 1) throw new Error(`cannot locate client helper ${name} in ${path}`)
      const [match] = matches
      const doc = source.slice(0, match.index).match(/\/\*\*(?:(?!\*\/)[\s\S])*\*\/\n$/)?.[0] ?? ''
      const segment = doc + match[0]
      helpers.push(segment.trimEnd())
      source = source.replace(segment, '')
    }
    sources.set(path, source)
  }
  return helpers.join('\n\n')
}

function clientMain(source, rows, code, name) {
  const definitions = new Set([...code.matchAll(/^(?:export )?const ([A-Z][\w]*_(?:INJECT|ZH|EN))\s*=/gm)].map(match => match[1]))
  const ui = /^const FEATURE_UI = \{\n([\s\S]*?)^\}/m
  if (!ui.test(source)) throw new Error('whole-package feature UI has moved')
  return source.replace(ui, (_, body) => {
    const kept = body.trimEnd().split('\n').filter(line => {
      const id = line.match(/^  (?:'([\w-]+)'|([\w-]+)):/)?.slice(1).find(Boolean)
      if (!id) throw new Error('unsupported feature UI entry')
      return rows.includes(id)
    })
    return `const FEATURE_UI = {\n${kept.join('\n')}\n}`
  }).replace(/\.\.\.([A-Z][\w]*_(?:INJECT|ZH|EN))(?:,[ \t]*)?/g, (spread, id) => definitions.has(id) ? spread : '')
    .replaceAll("'@miint-sunny/dsh-workbench'", `'${name}'`)
}

function clientBundle(order, sources, pack, name, helpers) {
  const files = order.filter(path => pack.client.has(path))
  const declarations = files.filter(path => path !== 'src/client/main.js').map(path => sources.get(path)).join('\n')
  const parts = files.map(path => {
    let source = sources.get(path)
    if (path === 'src/client/main.js') source = clientMain(source, pack.rows, declarations, name)
    return [path, source.replaceAll('api/dsh-workbench.features', `api/${bundleId(name)}.features`)
      .replaceAll("style.dataset.plugin = 'dsh-workbench'", `style.dataset.plugin = '${bundleId(name)}-shared'`)
      .replaceAll("locale: '@miint-sunny/dsh-workbench'", `locale: '${name}'`)
      .replaceAll("entry.module !== '@miint-sunny/dsh-workbench'", `entry.module !== '${name}'`)
      .replaceAll("'@miint-sunny/dsh-workbench#", `'${name}#`)]
  })
  parts.unshift(['shared helpers', helpers])
  const body = parts.map(([path, source]) => `  // ---- ${path} ----\n${source.split('\n')
    .filter(line => !/^import\s.+\sfrom\s.+$/.test(line))
    .map(line => line.replace(/^export\s+(?=(async\s+)?function\b|const\b|let\b|class\b)/, ''))
    .map(line => line ? '  ' + line : '').join('\n')}`).join('\n')
  const output = `/** ${name} 的浏览器端：由 scripts/build-packs.mjs 从 src/client 生成，不要手改。 */
window.__ModuleLoader__.load({
  id: '${name}',
  factory: require => {
  'use strict'
  const React = require('react')
  const ReactDOM = require('react-dom')
  const ui = require('@deepseek-ai/dsh-client-ui-primitives')
  const { createElement: h, Fragment, useState, useEffect, useMemo, useRef, useCallback, useSyncExternalStore } = React
${body}
  return { inject: INJECT, apply: applyClient }
  },
})
`
  new Script(output, { filename: name + '/lib/client.js' })
  return output
}

function staticImports(source) {
  const imports = [...source.matchAll(/^import(?=[\s{*'"])(?:\s*(['"])([^'"]+)\1|[\s\S]*?\bfrom\s*(['"])([^'"]+)\3)/gm)]
    .map(match => match[2] ?? match[4])
  const reexports = [...source.matchAll(/^export\s*(?:\{[^}]*\}|\*(?:\s+as\s+\w+)?)\s*from\s*(['"])([^'"]+)\1/gm)]
    .map(match => match[2])
  return [...imports, ...reexports]
}

function dynamicImports(source) {
  return [...source.matchAll(/\bimport\s*\(\s*(['"])([^'"]+)\1\s*\)/g)].map(match => match[2])
}

function hostFiles(pack, full, name) {
  const assets = new Map()
  const peers = new Set(['@deepseek-ai/cordis'])
  for (const path of pack.lib) {
    // .mjs：会话迁移的小进程和核对脚本，由宿主另起进程运行，不经 import
    if (!/^lib\/(?:[\w-]+\/)*[\w-]+\.m?js$/u.test(path)) throw new Error(`invalid lib path: ${path}`)
    let source = read(path)
    for (const spec of [...staticImports(source), ...dynamicImports(source)]) {
      if (spec.startsWith('.')) {
        const target = posix.normalize(posix.join(posix.dirname(path), spec))
        if (!pack.lib.has(target)) throw new Error(`${name} missing lib dependency: ${path} imports ${target}`)
      } else if (!spec.startsWith('node:')) {
        peers.add(spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/'))
      }
    }
    if (path === 'lib/index.js') source = source.replace("name = '@miint-sunny/dsh-workbench'", `name = '${name}'`)
      .replaceAll('/api/dsh-workbench.features', `/api/${bundleId(name)}.features`)
    assets.set(path, source)
  }
  const peerDependencies = Object.fromEntries([...peers].map(peer => {
    const range = full.peerDependencies[peer]
    if (!range) throw new Error(`${name} needs an undeclared peer: ${peer}`)
    return [peer, range]
  }))
  const peerDependenciesMeta = Object.fromEntries(Object.keys(peerDependencies)
    .filter(peer => full.peerDependenciesMeta?.[peer]).map(peer => [peer, full.peerDependenciesMeta[peer]]))
  return { assets, peerDependencies, peerDependenciesMeta }
}

/** 台和合集共用的发布字段；仓库里每个包在 packages/<包名>/。 */
function publicFields(entry, full) {
  return {
    name: entry.package, version: full.version, publishConfig: full.publishConfig,
    description: entry.npmDescription, keywords: entry.keywords, license: full.license,
    repository: { ...full.repository, directory: `packages/${entry.package}` },
    bugs: full.bugs, homepage: full.homepage,
  }
}

/** 插件页上这个包的名字、说明和详情文档（DSH 按界面语言读 `meta.detail` 指的文件）。 */
function addPackageDocuments(assets, entry) {
  for (const [lang, file] of Object.entries(readmeFiles)) {
    const locale = readJson(`locale/${lang}.json`)
    const meta = { ...locale.meta, title: entry.title[lang], description: entry.description[lang], detail: file }
    assets.set(`locale/${lang}.json`, json({ ...locale, meta }))
    assets.set(file, read(`packs/${entry.package}/${file}`))
  }
  assets.set('LICENSE', read('LICENSE'))
}

function checkExports(name, assets, exports, files) {
  for (const value of Object.values(exports)) {
    const path = (value.default ?? value).slice(2)
    if (!assets.has(path)) throw new Error(`${name} missing export file: ${path}`)
  }
  for (const entry of files) {
    if (!assets.has(entry) && ![...assets.keys()].some(path => path.startsWith(entry + '/'))) throw new Error(`${name} has nothing for files entry: ${entry}`)
  }
}

// DSH 按 id 和 name 判断行是否仍在使用。分组和功能行共用 id，合集用同一模块的另一个名字。
// 根行必须用裸包名才能加载网页，单装另用一个 id。Loader 只挂载最后一个同 id 分组里的根行。
function deskPatches(pack, rows, officialRows, exports) {
  const name = pack.package
  const id = bundleId(name)
  const modules = name + '/collection'
  const single = [bundlePatchHeader(name, id + '-single-root')]
  // cordis:group 是宿主给这个分组模块登记的内置名。
  const collection = [bundlePatchHeader(name, id + '-root', modules, "'@deepseek-ai/cordis-plugin-group'")]
  for (const row of rows.values()) {
    const feature = row.id.slice(rowPrefix.length + 1)
    if (!pack.rows.includes(feature)) continue
    if (row.module !== `${fullName}/${feature}` || !exports['./' + feature]) throw new Error(`missing export for row: ${row.id}`)
    const flags = pack.disabled?.includes(feature) ? '      disabled: true\n' : row.flags
    const entry = base => `    - id: ${row.id}\n      name: '${base}/${feature}'\n${flags}`
    single.push(entry(name))
    collection.push(entry(modules))
  }
  // 顶替 DSH 自带行的功能行在这个包里时，组外照整包让那一行等许可，许可用这个包自己的名字。
  const grants = []
  for (const [feature, ids] of Object.entries(officialRows)) {
    if (pack.rows.includes(feature)) for (const row of ids) grants.push(`- id: ${row}\n  inject: [${officialRowGrant(id, row)}]\n`)
  }
  return { single: single.concat(grants).join(''), collection: collection.concat(grants).join('') }
}

function createDesk(pack, { rows, full, order, sources, helpers, officialRows, shared }) {
  const name = pack.package
  const internal = pack.internal ?? []
  for (const row of pack.disabled ?? []) if (!pack.rows.includes(row)) throw new Error(`${name} disables a row it does not carry: ${row}`)
  for (const item of internal) if (!full.exports['./' + item] || pack.rows.includes(item)) throw new Error(`${name} has an unknown internal export: ${item}`)
  if (!full.license) throw new Error('the whole package has no license')
  const build = { ...pack, lib: new Set([...shared.lib, ...pack.lib]), client: new Set([...shared.client, ...pack.client]) }
  const { assets, peerDependencies, peerDependenciesMeta } = hostFiles(build, full, name)
  assets.set('lib/client.js', clientBundle(order, sources, build, name, helpers))
  const owned = new Set([...pack.rows, ...internal])
  const exports = Object.fromEntries(Object.entries(full.exports).filter(([key]) =>
    packageExports.includes(key) || owned.has(key.split('/')[1])))
  // 冲突检查行在插件页上的名字和说明。
  for (const lang of ['zh', 'en']) exports[`./bundle-guard/locale/${lang}.json`] = `./locale/bundle-guard/${lang}.json`
  // DSH 按完整模块名读行的语言文件。两种入口共用文件，预设内部模块不参与行的切换。
  for (const feature of [...pack.rows, 'bundle-guard']) {
    for (const suffix of ['', '/locale/en.json', '/locale/zh.json']) {
      exports['./collection/' + feature + suffix] = exports['./' + feature + suffix]
    }
  }
  const patches = deskPatches(pack, rows, officialRows, exports)
  addPackageDocuments(assets, pack)
  for (const value of Object.values(exports)) {
    const path = (value.default ?? value).slice(2)
    if (path.startsWith('locale/') && !assets.has(path)) assets.set(path, read(path))
  }
  // 整包的配置文档不随包带出；设置和限制写在各包自己的 README 里。
  const files = readJson('public-files.json').packageFiles['.']
    .filter(entry => !entry.startsWith('docs/') && (pack.thirdPartyNotice || !thirdPartyFiles.includes(entry)))
  assets.set('package.json', json({
    ...publicFields(pack, full), type: full.type, main: full.main, exports, files, engines: full.engines, dsh: full.dsh, peerDependencies,
    ...Object.keys(peerDependenciesMeta).length ? { peerDependenciesMeta } : {},
  }))
  assets.set('cordis.patch.yml', patches.single)
  if (pack.thirdPartyNotice) {
    assets.set('NOTICE', read('NOTICE'))
    assets.set('LICENSES/Apache-2.0.txt', read('LICENSES/Apache-2.0.txt'))
  }
  checkExports(name, assets, exports, files)
  return { name, assets, collectionPatch: patches.collection }
}

/** 合集不带代码，依赖同版本的四个台。 */
function createCollection(collection, desks, full) {
  const name = collection.package
  const assets = new Map()
  addPackageDocuments(assets, collection)
  assets.set('cordis.patch.yml', desks.map(desk => desk.collectionPatch).join(''))
  const exports = Object.fromEntries(['./cordis.patch.yml', './package.json', './locale/en.json', './locale/zh.json']
    .map(key => [key, full.exports[key]]))
  const files = ['locale', 'cordis.patch.yml', ...Object.values(readmeFiles), 'LICENSE']
  assets.set('package.json', json({
    ...publicFields(collection, full), type: full.type, exports, files, engines: full.engines, dsh: { bundle: full.dsh.bundle },
    dependencies: Object.fromEntries(desks.map(desk => [desk.name, full.version])),
  }))
  checkExports(name, assets, exports, files)
  return { name, assets }
}

function assertGenerated(output) {
  if (existsSync(output) && !existsSync(join(output, generated))) throw new Error('output is not a generated pack directory')
}

/** 用 staged 整体换掉 output；换不进去时把原来的 output 放回去。两者要在同一个文件系统里。 */
function replaceDirectory(staged, output) {
  const previous = staged + '-previous'
  if (existsSync(output)) renameSync(output, previous)
  try {
    renameSync(staged, output)
  } catch (error) {
    if (existsSync(previous)) renameSync(previous, output)
    throw error
  }
  rmSync(previous, { recursive: true, force: true })
}

function writeProducts(products, output) {
  assertGenerated(output)
  mkdirSync(dirname(output), { recursive: true })
  const staging = mkdtempSync(join(dirname(output), '.packs-'))
  try {
    for (const { name, assets } of products) for (const [path, source] of assets) {
      const target = join(staging, name, path)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, source)
    }
    writeFileSync(join(staging, generated), 'Generated by scripts/build-packs.mjs\n')
    replaceDirectory(staging, output)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

function checkClientCoverage(order, manifest, groups) {
  const all = new Set(order)
  const pending = new Set(all)
  const exclusive = new Set()
  const claim = (item, allowSharedLib) => {
    if (!all.has(item)) throw new Error(`unknown client file: ${item}`)
    pending.delete(item)
    if (!allowSharedLib || !item.startsWith('lib/')) {
      if (exclusive.has(item)) throw new Error(`duplicate client file: ${item}`)
      exclusive.add(item)
    }
  }
  for (const item of manifest.shared.client) claim(item, false)
  for (const [, pack] of groups) {
    const seen = new Set()
    for (const item of pack.client) {
      if (seen.has(item) || exclusive.has(item)) throw new Error(`duplicate client file: ${item}`)
      seen.add(item)
      claim(item, true)
    }
  }
  if (pending.size) throw new Error(`missing client file: ${[...pending].join(', ')}`)
}

/**
 * 校验清单并把四个台和合集写成目录，整包的构建入口和文件不参与写入。
 * @param {{output: string, manifest?: object, patch?: string}} options 输出目录（不存在，或是以前生成的）、拆包清单和整包补丁的内容（默认读仓库里的 cordis.patch.yml）。
 * @returns {{name: string, dir: string}[]} 五个包的名字和目录：四个台按清单顺序，合集在后。
 */
export function buildPacks({ output, manifest = readJson('scripts/packs.json'), patch = read('cordis.patch.yml') }) {
  if (!output) throw new Error('buildPacks needs an output directory')
  const full = readJson('package.json')
  const { rows, official } = readRows(patch)
  const officialRows = manifest.officialRows ?? {}
  checkOfficialRows(official, rows, officialRows)
  const order = clientOrder()
  const groups = Object.entries(manifest.packs)
  const features = groups.flatMap(([, pack]) => pack.rows)
  exactCoverage(rows.keys(), [...manifest.shared.rows, ...features.map(row => rowPrefix + '-' + row)], 'row')
  // lib/* 纯共享模块允许被多个台同时带上；src/client 下的文件只归一个台。
  checkClientCoverage(order, manifest, groups)
  checkRowLocales(features, full)
  const sources = new Map(order.map(path => [path, read(path)]))
  const helpers = extractHelpers(sources, manifest.shared.helpers)
  const context = { rows, full, order, sources, helpers, officialRows, shared: manifest.shared }
  for (const entry of [...groups.map(([, pack]) => pack), manifest.collection]) {
    if (!/^[a-z0-9-]+$/u.test(entry.package)) throw new Error(`invalid package name: ${entry.package}`)
  }
  const desks = groups.map(([, pack]) => createDesk(pack, context))
  const products = [...desks, createCollection(manifest.collection, desks, full)]
  writeProducts(products, output)
  return products.map(({ name }) => ({ name, dir: join(output, name) }))
}

/**
 * 列出 npm pack 出的 tgz 里的文件。只认普通文件和目录两种条目，别的类型（长路径的 PAX 头之类）直接报错。
 * @param {Buffer} archive tgz 的内容。
 * @returns {{path: string, data: Buffer}[]} 每个文件的路径（带 package/ 前缀）和内容，按包里的顺序。
 */
export function listTarball(archive) {
  const tar = gunzipSync(archive)
  const seen = new Set()
  const entries = []
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) break
    const text = (start, length) => header.toString('utf8', start, start + length).replace(/\0[\s\S]*$/, '')
    const octal = header.toString('latin1', 124, 136).replace(/[\0 ]+$/, '').trimStart()
    if (!/^[0-7]+$/.test(octal)) throw new Error('invalid tar entry size')
    const size = Number.parseInt(octal, 8)
    if (!Number.isSafeInteger(size)) throw new Error('unsupported tar entry size')
    const type = text(156, 1) || '0'
    const prefix = text(345, 155)
    const path = (prefix ? prefix + '/' : '') + text(0, 100)
    const start = offset + 512
    offset = start + Math.ceil(size / 512) * 512
    if (offset > tar.length || start + size > tar.length) throw new Error(`truncated tar entry: ${path}`)
    if (seen.has(path)) throw new Error(`duplicate tar entry: ${path}`)
    seen.add(path)
    if (type === '5') continue
    if (type !== '0') throw new Error(`unsupported tar entry type ${type}: ${path}`)
    entries.push({ path, data: tar.subarray(start, start + size) })
  }
  return entries
}

/**
 * 核对一个 tgz：条目都在 package/ 下，文件正好是预期的那些，package.json 的名字和版本对得上。
 * @param {{name: string, version: string, files: string[]}} expected 包名、版本、相对包根的全部文件。
 * @param {{path: string, data: Buffer}[]} entries listTarball 的结果。
 */
export function verifyTarball({ name, version, files }, entries) {
  const outside = entries.filter(entry => !entry.path.startsWith('package/')).map(entry => entry.path)
  if (outside.length) throw new Error(`${name}.tgz has entries outside package/: ${outside.join(', ')}`)
  const actual = new Set(entries.map(entry => entry.path.slice('package/'.length)))
  if (actual.size !== entries.length) throw new Error(`${name}.tgz has duplicate files`)
  const missing = files.filter(path => !actual.has(path))
  if (missing.length) throw new Error(`${name}.tgz is missing files: ${missing.join(', ')}`)
  const wanted = new Set(files)
  const unexpected = [...actual].filter(path => !wanted.has(path))
  if (unexpected.length) throw new Error(`${name}.tgz has unexpected files: ${unexpected.join(', ')}`)
  const pkg = JSON.parse(entries.find(entry => entry.path === 'package/package.json').data)
  if (pkg.name !== name) throw new Error(`${name}.tgz has package name ${pkg.name}`)
  if (pkg.version !== version) throw new Error(`${name}.tgz has version ${pkg.version}, expected ${version}`)
}

/** base 下 dir 里的全部文件（posix 相对路径）。npm 总会丢掉的 .DS_Store 不算。 */
function filesIn(base, dir) {
  return readdirSync(join(base, dir), { recursive: true })
    .map(path => posix.join(dir, path.split(sep).join('/')))
    .filter(path => !path.endsWith('.DS_Store') && statSync(join(base, path)).isFile())
}

/** 整包 tgz 应有的文件：package.json 的 files 展开，加上 npm 总会带的 package.json 和 LICENSE。 */
function fullFiles(full) {
  const files = new Set(['package.json', 'LICENSE'])
  for (const entry of full.files) {
    if (statSync(join(root, entry)).isDirectory()) for (const path of filesIn(root, entry)) files.add(path)
    else files.add(entry)
  }
  return [...files]
}

/** 离线打包。npm 用隔离的 HOME、配置和缓存，不读用户的 npmrc，不跑生命周期脚本。 */
function npmPack(dir, destination, home) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_/i.test(key)))
  Object.assign(env, {
    HOME: home, npm_config_userconfig: join(home, 'npmrc'), npm_config_cache: join(home, 'cache'),
    npm_config_offline: 'true', npm_config_update_notifier: 'false',
  })
  const [pack] = JSON.parse(execFileSync('npm', ['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', destination], {
    cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }))
  return join(destination, pack.filename)
}

/**
 * `npm run packs`：按 src/client 重新生成整包的 lib/client.js，生成四个台和合集，连同整包离线打成六个 tgz，
 * 逐个核对文件、名字和版本，全部对上才整体换进 output。
 * @param {{output?: string, manifest?: object}} [options] 输出目录（默认 .local/packs；不存在，或是以前生成的）和拆包清单。
 * @returns {{name: string, file: string, bytes: number, files: number}[]} 六个 tgz：整包在前，然后是四个台（清单顺序）和合集。
 */
export function buildTarballs({ output = join(root, '.local/packs'), manifest = readJson('scripts/packs.json') } = {}) {
  output = resolve(output)
  assertGenerated(output)
  execFileSync(process.execPath, [join(root, 'scripts/build-client.mjs')], { stdio: ['ignore', 'ignore', 'inherit'] })
  const full = readJson('package.json')
  mkdirSync(dirname(output), { recursive: true })
  const staging = mkdtempSync(join(dirname(output), '.packs-'))
  try {
    const packed = join(staging, 'tgz')
    mkdirSync(packed)
    const home = join(staging, 'npm')
    const sources = [{ name: fullName, dir: root, files: fullFiles(full) },
      ...buildPacks({ output: join(staging, 'dirs'), manifest }).map(({ name, dir }) => ({ name, dir, files: filesIn(dir, '') }))]
    const results = sources.map(({ name, dir, files }) => {
      const file = npmPack(dir, packed, home)
      const entries = listTarball(readFileSync(file))
      verifyTarball({ name, version: full.version, files }, entries)
      return { name, file: basename(file), bytes: statSync(file).size, files: entries.length }
    })
    writeFileSync(join(packed, generated), 'Generated by scripts/build-packs.mjs\n')
    replaceDirectory(packed, output)
    return results.map(result => ({ ...result, file: join(output, result.file) }))
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const packs = buildTarballs(process.argv[2] ? { output: resolve(process.argv[2]) } : {})
  for (const { file, bytes, files } of packs) console.log(`${file}  ${bytes} 字节  ${files} 个文件`)
}
