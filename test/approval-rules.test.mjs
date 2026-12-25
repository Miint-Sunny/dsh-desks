import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile, copyFile, chmod, symlink, realpath, readFile, stat, readdir } from 'node:fs/promises'
import{join}from'node:path'
import{tmpdir}from'node:os'
import{simpleArgv,approvalPattern,patternMatches,parseApprovalRulesConfig,ruleMatches}from'../lib/approval-rules-state.js'
import{createApprovalRuleStore}from'../lib/approval-rules-store.js'
import{createExecutableInspector}from'../lib/approval-rules-executable.js'
import { resolveScope } from '../lib/approval-session-scope.js'
const config=parseApprovalRulesConfig()
async function temp(t){const dir=await mkdtemp(join(tmpdir(),'rules-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir}
test('简单 argv 保留参数边界；复合命令、展开、赋值、引号和转义一律拒绝',()=>{
 assert.deepEqual(simpleArgv('git status --short'),['git','status','--short'])
 for(const text of ['git status && echo x','git status; echo x','git status | cat','git status > out','echo $(id)','echo $HOME','echo ~','echo *','echo [a]','echo `id`','A=1 git status','git status\necho x','echo "two words"','echo a\\ b','(git status)','git status &'])assert.throws(()=>simpleArgv(text),{code:'not-simple'})
})
test('规则按完整 argv 匹配，git status 只有明确选中的有限尾参数',()=>{
 const proposal=approvalPattern(['git','status','--short']);assert.deepEqual(proposal.fixed,['status']);assert.deepEqual(proposal.required,['--short'])
 assert.deepEqual(proposal.offered,['--short','--branch'])
 assert.deepEqual(approvalPattern(['git','status','--porcelain']).offered,[])
 const pattern={fixed:proposal.fixed,optional:['--short','--branch']}
 assert(patternMatches(pattern,['status']));assert(patternMatches(pattern,['status','--branch','--short']))
 for(const args of [['status-anything'],['status','--short','--short'],['status','--ignored'],['status','--short','file']])assert.equal(patternMatches(pattern,args),false)
 assert.deepEqual(approvalPattern(['/bin/echo','hello']),{fixed:['hello'],required:[],offered:[]})
})
test('禁用、项目/目录、程序/环境变化都不命中',()=>{
 const candidate={project:{key:'p'},cwd:'/p',identity:'native-identity',argv:['git','status']},rule={enabled:true,projectKey:'p',cwd:'/p',identity:'native-identity',pattern:{fixed:['status'],optional:[]}}
 assert(ruleMatches(rule,candidate))
 for(const changed of [{...rule,enabled:false},{...rule,projectKey:'q'},{...rule,cwd:'/p/sub'},{...rule,identity:'new-program'}])assert.equal(ruleMatches(changed,candidate),false)
})
test('保存规则持久化、修订冲突、请求撤回不写入，审计只接受受信任结构',async t=>{
 const dir=await temp(t),store=createApprovalRuleStore(join(dir,'approval-rules.json'),config),candidate={project:{key:'p',path:'/p'},cwd:'/p',executable:'/bin/echo',identity:'id',sandboxMode:'workspace-write',argv:['echo','hello']}
 const first=await store.create(0,candidate,[],()=>true);assert.equal(first.rules.length,1);assert.equal((await createApprovalRuleStore(join(dir,'approval-rules.json'),config).read()).rules.length,1)
 await assert.rejects(store.create(0,candidate,[],()=>true),{code:'state-changed'})
 await assert.rejects(store.create(first.revision,candidate,[],()=>false),{code:'request-ended'})
 const changed=await store.change(first.revision,first.rules[0].id,'disable');assert.equal(changed.rules[0].enabled,false)
})
test('审批规则满额时可以原位替换，新增超限保留原规则，删除后可再新增', async t => {
  const file = join(await temp(t), 'rules.json'), limits = parseApprovalRulesConfig({ maxRules: 1 })
  const store = createApprovalRuleStore(file, limits)
  const candidate = { project: { key: 'p', path: '/p' }, cwd: '/p', executable: '/bin/echo', identity: 'id', sandboxMode: 'read-only', argv: ['echo', 'one'] }
  const other = { ...candidate, argv: ['echo', 'two'] }
  const first = await store.create(0, candidate, [])
  const disabled = await store.change(first.revision, first.rules[0].id, 'disable')
  const replaced = await store.create(disabled.revision, candidate, [])
  assert.deepEqual(replaced.rules, first.rules)
  await assert.rejects(store.create(replaced.revision, other, []), { code: 'state-limit' })
  assert.deepEqual(await createApprovalRuleStore(file, limits).read(), replaced)
  const removed = await store.change(replaced.revision, first.rules[0].id, 'remove')
  const added = await store.create(removed.revision, other, [])
  assert.deepEqual(added.rules[0].pattern.fixed, ['two'])
})

test('审批规则可选参数写入超限报限额，读到超限记录仍报状态无效', async t => {
  const file = join(await temp(t), 'rules.json'), limits = parseApprovalRulesConfig({ maxArgs: 2 })
  const store = createApprovalRuleStore(file, limits)
  const candidate = { project: { key: 'p', path: '/p' }, cwd: '/p', executable: '/usr/bin/git', identity: 'id', sandboxMode: 'read-only', argv: ['git', 'status'] }
  const first = await store.create(0, candidate, ['--short'])
  const options = ['--short', '--branch']
  await assert.rejects(store.create(first.revision, candidate, options), { code: 'state-limit' })
  assert.deepEqual(await store.read(), first)
  await createApprovalRuleStore(file, config).create(first.revision, candidate, options)
  await assert.rejects(createApprovalRuleStore(file, limits).read(), { code: 'invalid-state' })
})

test('程序内容改变会改变身份，脚本包装与越界程序不会被当作原生二进制',async t=>{
 const dir=await temp(t),file=join(dir,'native');await copyFile('/bin/echo',file);await chmod(file,0o755)
 const inspect=createExecutableInspector({...config,executableRoots:[dir]});const before=await inspect.file(file);await writeFile(file,Buffer.concat([await(await import('node:fs/promises')).readFile(file),Buffer.from('changed')]));const after=await inspect.file(file);assert.notEqual(after.hash,before.hash)
 const script=join(dir,'wrapper');await writeFile(script,'#!/bin/sh\necho wrapper\n');await chmod(script,0o755);await assert.rejects(inspect.file(script),{code:'unverified-executable'});await assert.rejects(inspect.file('/bin/echo'),{code:'unverified-executable'})
})

async function commandFixture(t) {
  const dir = await realpath(await temp(t))
  const agent = { session: { header: { cwd: dir } } }
  const settings = { ...config, executableRoots: ['/bin', dir] }
  class LocalBashExecutor {
    resolve(input) { return input }
    spawnSpec(spec, argv) { return { argv, cwd: spec.workdir, env: { PATH: '/bin:/usr/bin' } } }
  }
  const ctx = {
    agentPresets: { serviceFor: () => undefined },
    workingDirectory: { get: () => dir },
    sandboxPolicy: { resolve: () => ({ mode: 'read-only' }) },
    shell: new LocalBashExecutor(),
    subprocess: { resolveExecutable: async cmd => cmd === 'bash' ? '/bin/bash' : cmd },
  }
  const inspector = createExecutableInspector(settings)
  const inspect = args => inspector.inspect(ctx, { agent }, args)
  const scope = args => resolveScope(ctx, agent, { name: 'bash', args }, settings)
  const save = async candidate => (await createApprovalRuleStore(join(dir, 'rules.json'), settings).create(0, candidate, [])).rules[0]
  return { dir, ctx, inspect, scope, save }
}

test('永久规则和会话许可按命令实际进入的目录核对相对和绝对工作目录', async t => {
  const { dir, inspect, scope, save } = await commandFixture(t)
  const parent = join(dir, 'project')
  await mkdir(join(parent, 'sub'), { recursive: true })
  await symlink(join(parent, 'sub'), join(dir, 'link'))
  const command = '/bin/echo ok'
  const base = await save(await inspect({ command }))
  for (const workdir of ['link/..', dir + '/link/..', 'project/sub/..']) {
    const candidate = await inspect({ command, workdir })
    assert.equal(candidate.cwd, parent)
    assert.equal(candidate.cwd, (await scope({ command, workdir })).cwd)
    assert.equal(ruleMatches(base, candidate), false)
  }
  await assert.rejects(inspect({ command, workdir: 'missing/..' }))
})

test('指向同一文件的不同程序名不共用永久规则，程序位置无法核实时重新询问', async t => {
  const { dir, ctx, inspect, save } = await commandFixture(t)
  for (const name of ['first', 'second']) await symlink('/bin/echo', join(dir, name))
  const first = { command: join(dir, 'first') + ' ok' }
  const rule = await save(await inspect(first))
  assert.equal(ruleMatches(rule, await inspect(first)), true)
  assert.equal(ruleMatches({ ...rule, executable: '/bin/cat' }, await inspect(first)), false)
  assert.equal(ruleMatches(rule, await inspect({ command: join(dir, 'second') + ' ok' })), false)
  assert.equal(ruleMatches(rule, await inspect({ command: '/bin/echo ok' })), false)
  ctx.subprocess.resolveExecutable = async cmd => cmd === 'bash' ? '/bin/bash' : '/bin/cat'
  await assert.rejects(inspect(first), { code: 'unverified-executable' })
})

test('新规则保留调用名，旧规则仍按原来的程序身份匹配，读取时不改写', async t => {
  const { dir, inspect } = await commandFixture(t)
  const alias = join(dir, 'alias')
  await symlink('/bin/echo', alias)
  const calls = await Promise.all([alias, '/bin/echo'].map(path => inspect({ command: path + ' ok' })))
  const file = join(dir, 'rules.json')
  const store = createApprovalRuleStore(file, config)
  await store.create(0, calls[0], [])
  await store.create(1, calls[1], [])
  const saved = await createApprovalRuleStore(file, config).read()
  const matches = rules => rules.map(rule => calls.map(call => ruleMatches(rule, call)))
  assert.deepEqual(saved.rules.map(rule => rule.invocation), ['alias', 'echo'])
  assert.deepEqual(matches(saved.rules), [[true, false], [false, true]])

  for (const rule of saved.rules) delete rule.invocation
  const legacy = JSON.stringify(saved)
  await writeFile(file, legacy)
  const reopened = await createApprovalRuleStore(file, config).read()
  assert.deepEqual(reopened, saved)
  assert.deepEqual(matches(reopened.rules), [[true, false], [false, true]])
  assert.equal(await readFile(file, 'utf8'), legacy)
})

test('PATH 中的目录和宿主解析结果指向不同程序时无法确认程序身份', async t => {
  const { dir, ctx, inspect } = await commandFixture(t)
  await mkdir(join(dir, 'project', 'sub'), { recursive: true })
  await symlink(join(dir, 'project', 'sub'), join(dir, 'link'))
  await symlink('/bin/echo', join(dir, 'fixture'))
  await symlink('/bin/cat', join(dir, 'project', 'fixture'))
  ctx.shell.spawnSpec = (spec, argv) => ({ argv, cwd: spec.workdir, env: { PATH: dir + '/link/..:/bin' } })
  ctx.subprocess.resolveExecutable = async cmd => cmd === 'bash' ? '/bin/bash' : join(dir, cmd)
  await assert.rejects(inspect({ command: 'fixture' }), { code: 'unverified-executable' })
  ctx.subprocess.resolveExecutable = async cmd => cmd === 'bash' ? '/bin/bash' : join(dir, 'project', cmd)
  assert.equal((await inspect({ command: 'fixture' })).executable, await realpath('/bin/cat'))
})

test('审计按字节轮换，恰好写满后保留最近一份归档，超长单条不触发轮换', async t => {
  const dir = await temp(t), audit = join(dir, 'approval-rules-audit.jsonl')
  const record = n => ({ kind: 'match-attempt', callId: '请求' + n })
  const bytes = Buffer.byteLength(JSON.stringify({ version: 1, time: Date.now(), ...record(1) }) + '\n')
  const limits = { ...config, maxAuditBytes: bytes * 2 }
  const openStore = () => createApprovalRuleStore(join(dir, 'rules.json'), limits)
  const store = openStore()
  await store.audit(record(1))
  await store.audit(record(2))
  assert.equal((await stat(audit)).size, limits.maxAuditBytes)
  await assert.rejects(stat(audit + '.1'), { code: 'ENOENT' })
  for (const n of [3, 4, 5]) await openStore().audit(record(n))
  await assert.rejects(store.audit(record('x'.repeat(limits.maxAuditBytes))), { code: 'audit-unavailable' })
  const ids = async path => (await readFile(path, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line).callId)
  assert.deepEqual(await ids(audit + '.1'), ['请求3', '请求4'])
  assert.deepEqual(await ids(audit), ['请求5'])
  assert.equal((await stat(audit)).mode & 0o077, 0)
  assert.deepEqual((await readdir(dir)).sort(), ['approval-rules-audit.jsonl', 'approval-rules-audit.jsonl.1'])
})

test('两个存储同时写入审计文件，轮换时仍按整条记录保存', async t => {
  const dir = await temp(t), audit = join(dir, 'approval-rules-audit.jsonl')
  const record = n => ({ kind: 'automatic-result', callId: String(n) })
  const bytes = Buffer.byteLength(JSON.stringify({ version: 1, time: Date.now(), ...record(1) }) + '\n')
  const stores = [0, 1].map(() => createApprovalRuleStore(join(dir, 'rules.json'), { ...config, maxAuditBytes: bytes * 5 }))
  await Promise.all(Array.from({ length: 10 }, (_, i) => stores[i % 2].audit(record(i))))
  const lines = []
  for (const path of [audit + '.1', audit]) {
    assert.equal((await stat(path)).size, bytes * 5)
    lines.push(...(await readFile(path, 'utf8')).trimEnd().split('\n'))
  }
  assert.equal(lines.map(line => JSON.parse(line).callId).sort().join(''), '0123456789')
})

test('审计文件或归档是符号链接时保留原文件，不向链接目标写入', async t => {
  for (const suffix of ['', '.1']) {
    const dir = await temp(t), file = join(dir, 'rules.json')
    const audit = join(dir, 'approval-rules-audit.jsonl')
    await writeFile(file, 'original')
    if (suffix) await writeFile(audit, 'x'.repeat(100))
    await symlink(file, audit + suffix)
    const store = createApprovalRuleStore(file, { ...config, maxAuditBytes: 100 })
    await assert.rejects(store.audit({ kind: 'match-attempt' }))
    assert.equal(await readFile(file, 'utf8'), 'original')
    assert.equal(await realpath(audit + suffix), await realpath(file))
    if (suffix) assert.equal((await stat(audit)).size, 100)
  }
})

test('审批规则锁：确认 owner 已退出后回收，仍存活时保持 busy',async t=>{
 const dir=await temp(t),file=join(dir,'rules.json'),store=createApprovalRuleStore(file,config)
 const candidate={project:{key:'p',path:'/p'},cwd:'/p',executable:'/bin/echo',identity:'id',sandboxMode:'read-only',argv:['echo','hello']}
 const state=await store.create(0,candidate,[],()=>true),lock=`${file}.lock`
 const staleOwner={version:1,pid:process.pid+1_000_000_000,startedAt:Date.now()-1000,token:'stale-owner'}
 await writeFile(lock,JSON.stringify(staleOwner))
 const recovered=await store.change(state.revision,state.rules[0].id,'disable')
 assert.equal(recovered.rules[0].enabled,false)
 await writeFile(lock,JSON.stringify({version:1,pid:process.pid,startedAt:Date.now(),token:'live-owner'}))
 await assert.rejects(store.change(recovered.revision,recovered.rules[0].id,'enable'),{code:'busy'})
})

test('审批规则锁：没有可验证 owner 的旧式目录锁保持 busy',async t=>{
 const dir=await temp(t),file=join(dir,'rules.json'),store=createApprovalRuleStore(file,config)
 const candidate={project:{key:'p',path:'/p'},cwd:'/p',executable:'/bin/echo',identity:'id',sandboxMode:'read-only',argv:['echo','hello']}
 const state=await store.create(0,candidate,[],()=>true),lock=`${file}.lock`
 await mkdir(lock)
 await assert.rejects(store.change(state.revision,state.rules[0].id,'disable'),{code:'busy'})
})

test('写入途中撤回请求，临时文件不成为有效规则',async t=>{
 const dir=await temp(t),store=createApprovalRuleStore(join(dir,'rules.json'),config)
 const candidate={project:{key:'p',path:'/p'},cwd:'/p',executable:'/bin/echo',identity:'id',sandboxMode:'read-only',argv:['echo','hello']}
 let checks=0;await assert.rejects(store.create(0,candidate,[],()=>++checks===1),{code:'request-ended'})
 assert.deepEqual((await store.read()).rules,[])
})

test('规则在审计等待期间被停用或请求被撤回，都不能自动答复',async t=>{
 const dir=await temp(t),store=createApprovalRuleStore(join(dir,'rules.json'),config)
 class LocalBashExecutor {resolve(r){return{...r,stdoutMaxBytes:100}}spawnSpec(r,argv){return{argv,cwd:r.workdir,env:{GIT_PAGER:'cat'}}}}
 let listener
 const agent={id:'s',session:{id:'s',header:{cwd:dir}},ctx:{on:(_name,fn)=>{listener=fn;return()=>{}}}}
 const ctx={agents:{list:()=>[agent],get:()=>agent},agentPresets:{presetForSession:()=>null,serviceFor:()=>undefined},approval:{overrideOf:()=> 'ask'},workingDirectory:{get:()=>dir},sandboxPolicy:{resolve:()=>({mode:'read-only'})},shell:new LocalBashExecutor(),subprocess:{resolveExecutable:async command=>command==='bash'?'/bin/bash':command}}
 const args={description:'QA',command:'/bin/echo hello'},inspector=createExecutableInspector(config),candidate=await inspector.inspect(ctx,{agent},args,new AbortController().signal);let state=await store.create(0,candidate,[],()=>true)
 let release,entered
 const wrapped={...store,audit:async record=>{if(record.kind==='match-attempt'){entered.resolve();await release.promise}return store.audit(record)}}
 const{createApprovalRulesManager}=await import('../lib/approval-rules-manager.js'),manager=createApprovalRulesManager({ctx,config,store:wrapped});t.after(()=>manager.dispose());await manager.start()
 async function ask(id,signal){manager.onEvent(agent.session,{type:'tool/call',data:{name:'bash',callId:id,arguments:JSON.stringify(args)}});manager.onEvent(agent.session,{type:'approval/asked',data:{toolName:'bash',callId:id,id:'approval-'+id}});return listener({agent,toolName:'bash',callId:id,signal},async()=> 'rejected')}
 entered=Promise.withResolvers();release=Promise.withResolvers();const first=ask('one',new AbortController().signal);await entered.promise;state=await store.change(state.revision,state.rules[0].id,'disable');release.resolve();assert.equal(await first,'rejected')
 state=await store.change(state.revision,state.rules[0].id,'enable');entered=Promise.withResolvers();release=Promise.withResolvers();const controller=new AbortController(),second=ask('two',controller.signal);await entered.promise;controller.abort();release.resolve();assert.equal(await second,'cancelled')
 assert.equal((await manager.list()).matches,0)
})

test('审计后规则文件损坏时，不得用缓存许可自动答复',async t=>{
 const dir=await temp(t),file=join(dir,'rules.json'),store=createApprovalRuleStore(file,config)
 class LocalBashExecutor {resolve(r){return{...r,stdoutMaxBytes:100}}spawnSpec(r,argv){return{argv,cwd:r.workdir,env:{GIT_PAGER:'cat'}}}}
 let listener;const agent={id:'s',session:{id:'s',header:{cwd:dir}},ctx:{on:(_name,fn)=>{listener=fn;return()=>{}}}}
 const ctx={agents:{list:()=>[agent],get:()=>agent},agentPresets:{presetForSession:()=>null,serviceFor:()=>undefined},approval:{overrideOf:()=> 'ask'},workingDirectory:{get:()=>dir},sandboxPolicy:{resolve:()=>({mode:'read-only'})},shell:new LocalBashExecutor(),subprocess:{resolveExecutable:async command=>command==='bash'?'/bin/bash':command}}
 const args={description:'QA',command:'/bin/echo hello'},candidate=await createExecutableInspector(config).inspect(ctx,{agent},args,new AbortController().signal);await store.create(0,candidate,[],()=>true)
 const wrapped={...store,audit:async record=>{await store.audit(record);if(record.kind==='match-attempt')await writeFile(file,'{corrupt')}}
 const{createApprovalRulesManager}=await import('../lib/approval-rules-manager.js'),manager=createApprovalRulesManager({ctx,config,store:wrapped});t.after(()=>manager.dispose());await manager.start()
 manager.onEvent(agent.session,{type:'tool/call',data:{name:'bash',callId:'one',arguments:JSON.stringify(args)}});manager.onEvent(agent.session,{type:'approval/asked',data:{toolName:'bash',callId:'one',id:'approval-one'}})
 let manual=0;const outcome=await listener({agent,toolName:'bash',callId:'one',signal:new AbortController().signal},async()=>{manual++;return'rejected'});assert.equal(outcome,'rejected');assert.equal(manual,1)
})

test('删除审批规则文件后，缓存的旧规则不能自动放行',async t=>{
 const dir=await temp(t),file=join(dir,'rules.json'),store=createApprovalRuleStore(file,config)
 class LocalBashExecutor {resolve(r){return{...r,stdoutMaxBytes:100}}spawnSpec(r,argv){return{argv,cwd:r.workdir,env:{GIT_PAGER:'cat'}}}}
 let listener;const agent={id:'s',session:{id:'s',header:{cwd:dir}},ctx:{on:(_name,fn)=>{listener=fn;return()=>{}}}}
 const ctx={agents:{list:()=>[agent],get:()=>agent},agentPresets:{presetForSession:()=>null,serviceFor:()=>undefined},approval:{overrideOf:()=> 'ask'},workingDirectory:{get:()=>dir},sandboxPolicy:{resolve:()=>({mode:'read-only'})},shell:new LocalBashExecutor(),subprocess:{resolveExecutable:async command=>command==='bash'?'/bin/bash':command}}
 const args={description:'QA',command:'/bin/echo hello'},candidate=await createExecutableInspector(config).inspect(ctx,{agent},args,new AbortController().signal)
 await store.create(0,candidate,[],()=>true)
 const{createApprovalRulesManager}=await import('../lib/approval-rules-manager.js'),manager=createApprovalRulesManager({ctx,config,store});t.after(()=>manager.dispose());await manager.start()
 await rm(file)
 manager.onEvent(agent.session,{type:'tool/call',data:{name:'bash',callId:'after-reset',arguments:JSON.stringify(args)}})
 manager.onEvent(agent.session,{type:'approval/asked',data:{toolName:'bash',callId:'after-reset',id:'approval-after-reset'}})
 let manual=0
 const outcome=await listener({agent,toolName:'bash',callId:'after-reset',signal:new AbortController().signal},async()=>{manual++;return'rejected'})
 const current=await manager.list()
 assert.equal(outcome,'rejected');assert.equal(manual,1);assert.deepEqual(current.rules,[]);assert.equal(current.error,null)
})

test('保护路径引发的审批请求，即使规则匹配也不得自动代答，也不能保存新规则',async t=>{
 const dir=await temp(t),store=createApprovalRuleStore(join(dir,'rules.json'),config)
 class LocalBashExecutor {resolve(r){return{...r,stdoutMaxBytes:100}}spawnSpec(r,argv){return{argv,cwd:r.workdir,env:{GIT_PAGER:'cat'}}}}
 let listener;const agent={id:'s',session:{id:'s',header:{cwd:dir}},ctx:{on:(_name,fn)=>{listener=fn;return()=>{}}}}
 const ctx={agents:{list:()=>[agent],get:()=>agent},agentPresets:{presetForSession:()=>null,serviceFor:()=>undefined},approval:{overrideOf:()=> 'ask'},workingDirectory:{get:()=>dir},sandboxPolicy:{resolve:()=>({mode:'read-only'})},shell:new LocalBashExecutor(),subprocess:{resolveExecutable:async command=>command==='bash'?'/bin/bash':command}}
 const args={description:'QA',command:'/bin/echo hello'},candidate=await createExecutableInspector(config).inspect(ctx,{agent},args,new AbortController().signal);await store.create(0,candidate,[],()=>true)
 const{createApprovalRulesManager}=await import('../lib/approval-rules-manager.js'),manager=createApprovalRulesManager({ctx,config,store});t.after(()=>manager.dispose());await manager.start()
 const{WORKSPACE_GUARD_REASON_PREFIX}=await import('../lib/workspace-guard-copy.js')
 const guardReason=`${WORKSPACE_GUARD_REASON_PREFIX}protected`
 manager.onEvent(agent.session,{type:'tool/call',data:{name:'bash',callId:'guard-1',arguments:JSON.stringify(args)}})
 manager.onEvent(agent.session,{type:'approval/asked',data:{toolName:'bash',callId:'guard-1',id:'approval-guard-1',reason:guardReason}})
 let manual=0,inspected;const outcome=await listener({agent,toolName:'bash',callId:'guard-1',reason:guardReason,signal:new AbortController().signal},async()=>{manual++;inspected=manager.card({sessionId:'s',callId:'guard-1'}).sessionAllow;return'rejected'})
 assert.equal(outcome,'rejected');assert.equal(manual,1)
 assert.deepEqual(inspected,{eligible:false,reason:'protected-target',scope:null})
})

test('定位程序期间允许的目录被撤掉：接受之前按现在的允许根再核一遍，答 unverified-executable',async t=>{
 // 允许根用临时目录里的链接表示：指向 /bin。先确认链接在时检查照常通过，再在定位第二个程序的替身里撤掉链接。
 class LocalBashExecutor {resolve(r){return{...r,stdoutMaxBytes:100}}spawnSpec(r,argv){return{argv,cwd:r.workdir,env:{}}}}
 const make=async (revoke,otherRoot=false)=>{const dir=await temp(t),link=join(dir,'allowed');await symlink('/bin',link)
  const agent={id:'s',session:{id:'s',header:{cwd:dir}},ctx:{on:()=>()=>{}}}
  const ctx={agents:{list:()=>[agent],get:()=>agent},agentPresets:{presetForSession:()=>null,serviceFor:()=>undefined},approval:{overrideOf:()=> 'ask'},workingDirectory:{get:()=>dir},sandboxPolicy:{resolve:()=>({mode:'read-only'})},shell:new LocalBashExecutor(),subprocess:{resolveExecutable:async command=>{if(command==='bash')return'/bin/bash';if(revoke)await rm(link);return otherRoot?'/usr/bin/true':'/bin/echo'}}}
  return{ctx,link,inspect:()=>createExecutableInspector({...config,executableRoots:otherRoot?[link,'/usr/bin']:[link]}).inspect(ctx,{agent},{description:'QA',command:otherRoot?'/usr/bin/true':'/bin/echo hello'},new AbortController().signal)}}
 const kept=await make(false);assert.equal((await kept.inspect()).executable,'/bin/echo','链接还在时照常通过')
 const shellRevoked=await make(true,true)
 await assert.rejects(shellRevoked.inspect(),{code:'unverified-executable'})
 const revoked=await make(true);await assert.rejects(revoked.inspect(),{code:'unverified-executable'})
})
