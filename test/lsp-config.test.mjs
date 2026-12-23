import {test} from 'node:test'
import assert from 'node:assert/strict'
import {cpSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {parseLspConfig,createLspPresetEntry,assertLspAdmission} from '../lib/lsp-config.js'

const paths={nodePath:'/runtime/node',serverPath:'/language/server.mjs',typescriptPath:'/language/tsserver.js'}
test('语言服务路径必须显式绝对定位，不能从试用目录猜默认值',()=>{
  assert.deepEqual(parseLspConfig(paths),paths)
  for(const key of Object.keys(paths))assert.throws(()=>parseLspConfig({...paths,[key]:'relative'}),/absolute/)
  assert.throws(()=>parseLspConfig({}),/nodePath/)
  assert.throws(()=>parseLspConfig({...paths,initializationOptions:{disableAutomaticTypingAcquisition:false}}),/Unknown/)
})
test('配置片段只有一个可关闭的隔离组，不覆盖现有编码预设列表',()=>{
  const entry=createLspPresetEntry(paths)
  assert.equal(entry.id,'dsh-workbench-lsp');assert.equal(entry.name,'cordis:group');assert.equal(entry.group,true)
  assert.deepEqual(entry.isolate,{lsp:true});assert.equal(entry.config[0].name,'@miint-sunny/dsh-workbench/lsp');assert.deepEqual(entry.config[0].config,paths)
})
test('chore136 LSP 缺包或版本不一致返回不可用；仅全局误挂仍拒绝',()=>{
  assert.throws(()=>assertLspAdmission(false,'0.2.2-rc.1',['0.2.2-rc.1','0.2.2-rc.1','0.2.2-rc.1']),/preset/)
  assert.equal(assertLspAdmission(true,'0.2.2-rc.1',['0.2.2-rc.1','0.2.3','0.2.2-rc.1']),false)
  assert.equal(assertLspAdmission(true,'0.2.3',[]),false)
  assert.equal(assertLspAdmission(true,'0.2.3',['0.2.3','0.2.3','0.2.3']),true)
})

test('预设里按名字加载的模块跟着本包名走：拆出的包里是 <包名>/lsp、<包名>/preset-mcp', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dwb-preset-names-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  cpSync(fileURLToPath(new URL('../lib', import.meta.url)), join(dir, 'lib'), {recursive: true})
  writeFileSync(join(dir, 'package.json'), '{"name":"dsh-guard-desk","type":"module"}')
  const presets = join(dir, 'node_modules/@deepseek-ai/dsh-web-app/presets')
  mkdirSync(presets, {recursive: true})
  for (const [id, order] of [['standard', 1], ['ptc', 3]]) writeFileSync(join(presets, `${id}.patch.yml`),
    JSON.stringify([{insert: [{name: '@deepseek-ai/dsh-agent-preset', config: {id, order, plugins: []}}]}]))
  const mcpFile = join(dir, 'mcp.json')
  writeFileSync(mcpFile, JSON.stringify({version: 1, target: 'dsh-desktop',
    servers: [{name: '@deepseek-ai/dsh-mcp-client', config: {serverName: 'fixture', transport: 'stdio', command: 'x'}}]}))
  const hooks = registerHooks({resolve: (specifier, context, next) => specifier === '@deepseek-ai/dsh-app-boot'
    ? {url: 'data:text/javascript,export const getDshRuntimeVersion = () => "0.0.0"', format: 'module', shortCircuit: true}
    : next(specifier, context)})
  t.after(() => hooks.deregister())
  const load = file => import(pathToFileURL(join(dir, 'lib', file)).href)

  assert.equal((await load('lsp-config.js')).createLspPresetEntry(paths).config[0].name, 'dsh-guard-desk/lsp')

  const definitions = [], disposers = []
  const include = {parseEntryYaml: text => JSON.parse(text), applyEntryPatches: data => ({data})}
  const loader = {
    entries: () => [],
    internal: {import: async specifier => {
      if (specifier === '@deepseek-ai/cordis-plugin-include') return include
      if (specifier === '@deepseek-ai/cordis-plugin-loader') return {isJsExpr: () => false, evaluate: () => false}
      throw new Error('not installed')
    }},
  }
  const entry = {}
  const tree = {ctx: {fiber: {entry}}, entries: () => [], root: {data: []}}
  const ctx = {
    [Symbol.for('cordis.root')]: {},
    loader,
    agentPresets: {register: async definition => { definitions.push(definition); return () => {} }},
    fiber: {entry: {parent: {tree}}},
    get: name => name === 'profileContext' ? {installAnchor: join(dir, 'package.json'), dir} : name === 'loader' ? loader : undefined,
    on() {},
    effect(body) { disposers.push(body()) },
  }
  await (await load('presets.js')).apply(ctx, {mcpConfigFile: mcpFile})
  assert.deepEqual(definitions.map(value => value.id), ['dsh-workbench-coding', 'dsh-workbench-full'])
  for (const definition of definitions) assert.deepEqual(definition.plugins.map(row => row.name), ['dsh-guard-desk/preset-mcp'])
  for (const dispose of disposers) await dispose()
})
