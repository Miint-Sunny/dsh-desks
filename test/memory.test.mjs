import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, readFile, writeFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createMemoryStore, memoryProject, parseMemoryConfig, memoryEligible } from '../lib/memory-store.js'

async function fixture(t) { const root=await mkdtemp(join(tmpdir(),'dwb-memory-'));t.after(()=>rm(root,{recursive:true,force:true}));const a=join(root,'a'),b=join(root,'b');await mkdir(a);await mkdir(b);return{root,a,b,store:createMemoryStore({root:join(root,'data'),maxBytes:1024})} }
test('two sessions in the same project share a revision; other projects remain empty',async t=>{
 const{a,b,store}=await fixture(t);const first=await store.view(a);assert.equal(first.exists,false)
 const saved=await store.write(a,{content:'约定：测试用 node --test。',revision:first.revision})
 assert.equal((await store.view(a)).content,'约定：测试用 node --test。\n');assert.equal((await store.view(b)).exists,false)
 assert.match(await readFile(saved.file,'utf8'),/项目路径：/)
 await assert.rejects(store.write(a,{content:'旧会话写入',revision:first.revision}),/已变化/)
})
test('real git worktrees resolve the same common directory; symlinked workspace resolves the same key',async t=>{
 const{root,a,store}=await fixture(t);const git=(...args)=>execFileSync('git',['-C',a,...args],{stdio:'pipe'})
 git('init','-q');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-qm','fixture')
 const other=join(root,'worktree');git('worktree','add','-q','-b','fixture-worktree',other)
 assert.equal((await memoryProject(a)).key,(await memoryProject(other)).key)
 const link=join(root,'alias');await symlink(a,link);assert.equal((await memoryProject(a)).key,(await memoryProject(link)).key)
 const read=await store.view(a);await store.write(a,{content:'共享约定',revision:read.revision});assert.match((await store.view(other)).content,/共享约定/)
})
test('maxBytes counts UTF-8 and header, oversize preserves existing file',async t=>{
 const{a,store}=await fixture(t);const first=await store.view(a)
 await assert.rejects(store.write(a,{content:'中'.repeat(1000),revision:first.revision}),/先整理/)
 assert.equal((await store.view(a)).exists,false)
})
test('concurrent writes cannot silently overwrite one another; external edits invalidate revision',async t=>{
 const{a,store}=await fixture(t);const first=await store.view(a)
 const results=await Promise.allSettled(['甲','乙'].map(content=>store.write(a,{content,revision:first.revision})))
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
 const read=await store.view(a);await writeFile(read.file,(await readFile(read.file,'utf8'))+'用户补充\n')
 await assert.rejects(store.write(a,{content:'覆盖',revision:read.revision}),/已变化/)
})
test('memory file symlink is refused instead of reading another project',async t=>{
 const{a,b,store}=await fixture(t);const read=await store.view(a);await mkdir(join(read.file,'..'),{recursive:true});const outside=join(b,'private');await writeFile(outside,'其他项目');await symlink(outside,read.file)
 await assert.rejects(store.view(a),/链接|ELOOP/)
 assert.equal(await readFile(outside,'utf8'),'其他项目')
})

test('记忆根是目录链接时，不读取外部目录中即使项目头匹配的文件', async t => {
  const { root, a, b } = await fixture(t)
  const outside = createMemoryStore({ root: b, maxBytes: 1024 })
  await outside.write(a, { revision: (await outside.view(a)).revision, content: '外部正文' })
  const memory = join(root, 'memory')
  await symlink(b, memory, 'junction')
  const store = createMemoryStore({ root: memory, maxBytes: 1024 })
  await assert.rejects(store.view(a), /项目记忆目录不能是链接或文件/)
})

for (const level of ['数据目录', '记忆根', '项目键目录']) {
  test(`读取空修订后${level}变为链接，保存不会在目标目录创建任何文件`, async t => {
    const { root, a, b } = await fixture(t)
    const data = join(root, 'dsh-workbench'), memory = join(data, 'memory')
    const store = createMemoryStore({ root: memory, maxBytes: 1024 })
    const { file, revision } = await store.view(a)
    const link = { 数据目录: data, 记忆根: memory, 项目键目录: dirname(file) }[level]
    await mkdir(dirname(link), { recursive: true })
    await symlink(b, link, 'junction')
    await assert.rejects(store.write(a, { revision, content: '越界写入' }), /项目记忆目录不能是链接或文件/)
    assert.deepEqual(await readdir(b), [])
  })
}

test('preset exclusions and configuration are explicit',()=>{
 const config=parseMemoryConfig();assert.equal(config.maxBytes,16384)
 for(const agentPreset of ['whale','whale-dream','whale-custom'])assert.equal(memoryEligible({cwd:'/project',agentPreset},config),false)
 assert.equal(memoryEligible({cwd:'/project',agentPreset:'coding'},config),true)
 assert.equal(memoryEligible({},config),false)
 for(const x of [{maxBytes:0},{maxBytes:1.2},{skipPresets:['']},{skipPresets:'whale'}])assert.throws(()=>parseMemoryConfig(x))
})

test('记忆保留旧名单对精确名称的覆盖，清空共享名单后只按显式配置排除', () => {
  const presets = ['whale', 'whale-dream', 'whale-other', 'whalebone', 'demo', 'demo-a']
  const excluded = (options, shared) => presets.filter(agentPreset =>
    !memoryEligible({ cwd: '/project', agentPreset }, parseMemoryConfig(options), shared))
  assert.deepEqual(excluded({}), ['whale', 'whale-dream', 'whale-other'])
  assert.deepEqual(excluded({ skipPresets: [] }), ['whale-dream', 'whale-other'])
  assert.deepEqual(excluded({ skipPresets: ['demo'] }), ['whale-dream', 'whale-other', 'demo'])
  assert.deepEqual(excluded({}, []), [])
  assert.deepEqual(excluded({ skipPresets: ['whale-dream', 'demo'] }, []), ['whale-dream', 'demo'])
  assert.deepEqual(excluded({}, ['whale', 'demo-*']), ['whale', 'demo-a'])
})

test('子智能体或正委派深度排除记忆；侧边对话、rewind 与普通会话保留', () => {
  const config = parseMemoryConfig(), base = { cwd: '/project', agentPreset: 'coding' }
  assert.equal(memoryEligible({ ...base, origin: 'subagent' }, config), false)
  assert.equal(memoryEligible({ ...base, origin: 'subagent', delegationDepth: 0 }, config), false)
  // 侧边对话继承主对话的前缀：工具清单要和主对话一致，否则前缀缓存全部作废。
  assert.equal(memoryEligible({ ...base, origin: 'side', delegationDepth: 0 }, config), true)
  assert.equal(memoryEligible({ ...base, origin: 'rewind', parentSession: 'source', delegationDepth: 0 }, config), true)
  assert.equal(memoryEligible({ ...base, delegationDepth: 1 }, config), false)
  assert.equal(memoryEligible({ ...base, delegationDepth: 3 }, config), false)
  assert.equal(memoryEligible({ ...base, delegationDepth: 0 }, config), true)
  assert.equal(memoryEligible(base, config), true)
})

test('空项目的初始记忆修订不可跨项目使用', async t => {
  const { a, b, store } = await fixture(t)
  const { revision } = await store.view(a)
  await assert.rejects(store.write(b, { revision, content: 'for-a' }), /已变化/)
  assert.equal((await store.view(b)).exists, false)
  assert.equal((await store.write(a, { revision, content: 'for-a' })).exists, true)
})
