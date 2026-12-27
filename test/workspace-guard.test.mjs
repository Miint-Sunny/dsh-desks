import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, createWorkspaceGuard, inspectToolExecution } from '../lib/workspace-guard.js'
import { WORKSPACE_GUARD_REASON_PREFIX } from '../lib/workspace-guard-copy.js'
import { parseApprovalRulesConfig } from '../lib/approval-rules-state.js'
import { createApprovalRuleStore } from '../lib/approval-rules-store.js'
import { createExecutableInspector } from '../lib/approval-rules-executable.js'
import { createApprovalRulesManager } from '../lib/approval-rules-manager.js'
import { probeDshApp } from './helpers/probe-dsh-app.mjs'

function setupWorkspace(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dwb-wg-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'Users', 'alice')
  const dshHome = join(home, '.dsh')
  const docs = join(home, 'Documents')
  const dshWork = join(docs, 'dsh_work')
  const work = join(docs, 'work')
  const storages = join(dshHome, 'storages')
  const sessions = join(dshHome, 'sessions')
  const sessDir = join(sessions, '--Users-alice-Documents-dsh_work--', 's1')
  for (const dir of [storages, sessDir, dshWork, work]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(storages, 'workspace.json'), JSON.stringify({
    tables: { workspaces: { w1: { path: dshWork, title: 'dsh_work' }, w2: { path: work, title: 'work' } } },
  }))
  writeFileSync(join(work, 'README.md'), 'hello\n')
  symlinkSync(storages, join(docs, 'storages-link'))
  symlinkSync(dshWork, join(docs, 'dsh-work-link'))
  return { root, home, dshHome, docs, dshWork, work, storages, sessions }
}

function fakeHost({ cwd, workspaces, approvalPolicy = 'ask', permission, agentPreset = null, origin = 'user' } = {}) {
  const preExecuteListeners = []
  const resultListeners = new Set()
  const disposers = []
  const session = {
    id: 'sess-1',
    header: { id: 'sess-1', cwd, origin },
  }
  const agent = { id: 'sess-1', session }
  const ctx = {
    effect(fn) {
      const dispose = fn()
      disposers.push(dispose)
      return () => {
        const idx = disposers.indexOf(dispose)
        if (idx >= 0) disposers.splice(idx, 1)
        dispose?.()
      }
    },
    inject(_names, fn) {
      return fn(ctx)
    },
    get(name) {
      return ctx[name]
    },
    on(event, handler, opts = {}) {
      if (event === 'tools/result') {
        resultListeners.add(handler)
        return () => resultListeners.delete(handler)
      }
      if (event === 'tools/pre-execute') {
        if (opts.prepend) preExecuteListeners.unshift(handler)
        else preExecuteListeners.push(handler)
        return () => {
          const i = preExecuteListeners.indexOf(handler)
          if (i >= 0) preExecuteListeners.splice(i, 1)
        }
      }
      return () => {}
    },
    workingDirectory: { get: () => cwd },
    workspaceRegistry: workspaces ? { list: () => workspaces.map((path, i) => ({ id: `w${i}`, path })) } : undefined,
    approval: {
      config: { policy: 'ask' },
      overrideOf: () => approvalPolicy,
    },
    permissionPresets: { current: () => permission },
    agentPresets: { presetForSession: () => agentPreset },
    dispatchResult(exec, isError, value) {
      for (const listener of resultListeners) listener(exec, { isError, value })
    },
    async dispatchPreExecute(exec, { failed = false } = {}) {
      let i = 0
      const run = () => {
        const listener = preExecuteListeners[i++]
        return listener ? listener(exec, run) : Promise.resolve({ kind: 'allow' })
      }
      const decision = await run()
      // 只模拟宿主通知，不运行工具。人工审批的结果由用例另行送达。
      if (decision.kind !== 'ask') ctx.dispatchResult(exec, failed || decision.kind !== 'allow')
      return decision
    },
    disposeAll() {
      for (const dispose of disposers.splice(0).reverse()) dispose?.()
    },
  }
  return { ctx, agent, session, preExecuteListeners }
}

test('按路径判断的工具：write/edit/apply_patch/str_replace_editor/terminal_send 与只读放行', (t) => {
  const { home, dshHome, docs, work } = setupWorkspace(t)
  const opts = { dshHome, home, cwd: docs, env: { HOME: home, DSH_HOME: dshHome } }

  // write / edit 改写 storages 与 sessions（含 ~、$HOME、相对路径、符号链接）
  for (const name of ['write', 'edit']) {
    assert.equal(inspectToolExecution({ name, arguments: { file_path: '~/.dsh/storages/workspace.json' } }, opts)?.kind, 'dsh-data')
    assert.equal(inspectToolExecution({ name, arguments: { file_path: '$HOME/.dsh/sessions/s1/session.jsonl' } }, opts)?.kind, 'dsh-data')
    assert.equal(inspectToolExecution({ name, arguments: { file_path: '../../.dsh/storages/workspace.json' } }, { ...opts, cwd: work })?.kind, 'dsh-data')
    assert.equal(inspectToolExecution({ name, arguments: { file_path: join(docs, 'storages-link', 'workspace.json') } }, opts)?.kind, 'dsh-data')
    // 工作区里的普通文件不拦
    assert.equal(inspectToolExecution({ name, arguments: { file_path: join(work, 'README.md') } }, opts), null)
  }

  // apply_patch：Add/Update/Delete/Move to
  assert.equal(
    inspectToolExecution({
      name: 'apply_patch',
      arguments: { input: '*** Begin Patch\n*** Update File: ~/.dsh/storages/workspace.json\n@@\n-a\n+b\n*** End Patch' },
    }, opts)?.kind,
    'dsh-data',
  )
  assert.equal(
    inspectToolExecution({
      name: 'apply_patch',
      arguments: { input: '*** Begin Patch\n*** Add File: ~/.dsh/sessions/new/log.jsonl\n+hi\n*** End Patch' },
    }, opts)?.kind,
    'dsh-data',
  )
  assert.equal(
    inspectToolExecution({
      name: 'apply_patch',
      arguments: { input: '*** Begin Patch\n*** Update File: work/README.md\n*** Move to: ../.dsh/sessions/README.md\n@@\n-hello\n+world\n*** End Patch' },
    }, opts)?.kind,
    'dsh-data',
  )
  assert.equal(
    inspectToolExecution({
      name: 'apply_patch',
      arguments: { input: '*** Begin Patch\n*** Update File: work/README.md\n@@\n-hello\n+world\n*** End Patch' },
    }, opts),
    null,
  )

  assert.equal(
    inspectToolExecution({
      name: 'apply_patch',
      parent: { token: Symbol('outer'), host: undefined },
      definition: { name: 'apply_patch' },
      arguments: { input: '*** Begin Patch\n*** Add File: ~/.dsh/sessions/new/log.jsonl\n+hi\n*** End Patch' },
    }, opts)?.kind,
    'dsh-data',
    'nested apply_patch still uses its definition name and parsed arguments',
  )

  // str_replace_editor：create/str_replace/insert 拦，view 放行
  assert.equal(inspectToolExecution({ name: 'str_replace_editor', arguments: { command: 'create', path: '~/.dsh/storages/x.json' } }, opts)?.kind, 'dsh-data')
  assert.equal(inspectToolExecution({ name: 'str_replace_editor', arguments: { command: 'str_replace', path: '~/.dsh/sessions/x' } }, opts)?.kind, 'dsh-data')
  assert.equal(inspectToolExecution({ name: 'str_replace_editor', arguments: { command: 'view', path: '~/.dsh/storages/workspace.json' } }, opts), null)

  // read/grep/glob 只读工具放行
  for (const name of ['read', 'grep', 'glob']) {
    assert.equal(inspectToolExecution({ name, arguments: { file_path: '~/.dsh/storages/workspace.json', path: '~/.dsh/sessions' } }, opts), null)
  }

  // terminal_send 按命令判断
  assert.equal(inspectToolExecution({ name: 'terminal_send', arguments: { text: 'rm -rf ~/.dsh/sessions/s1\n' } }, opts)?.kind, 'dsh-data')
  assert.equal(inspectToolExecution({ name: 'terminal_send', arguments: { text: 'ls -la ~/.dsh/sessions\n' } }, opts), null)

  // 外层 run_code 不拦，内层 bash 要拦
  assert.equal(inspectToolExecution({ name: 'run_code', arguments: { code: 'rm -rf ~/.dsh/sessions' } }, opts), null)
  assert.equal(inspectToolExecution({ name: 'bash', parent: Symbol('ptc'), arguments: { command: 'rm -rf ~/.dsh/sessions/s1' } }, opts)?.kind, 'dsh-data')
})

test('补丁首项及新增、删除后的文件头允许缩进，更新正文的缩进行属于上下文', t => {
  const { home, dshHome, work, sessions } = setupWorkspace(t)
  const options = { home, dshHome, cwd: work }
  const inspect = (...lines) => inspectToolExecution({
    name: 'apply_patch', parent: { token: Symbol('ptc') },
    arguments: { input: ['*** Begin Patch', ...lines, '*** End Patch'].join('\r\n') },
  }, options)
  for (const before of [[], ['*** Add File: a', '+a'], ['*** Delete File: a']]) {
    assert.equal(inspect(...before, '  *** Add File: ' + join(sessions, 'new'), '+line')?.kind, 'dsh-data')
  }
  assert.equal(inspect('*** Update File: README.md', '@@', ' *** Delete File: ' + sessions, '+text'), null)
  assert.equal(inspect('  *** Update File: README.md', '*** Move to: ' + join(sessions, 'new'), '@@', '+line')?.kind, 'dsh-data')
})

test('解释器仅按明写的受保护路径提示，普通脚本和动态拼接不推测目标', t => {
  const { home, dshHome, work } = setupWorkspace(t)
  const opts = { dshHome, home, cwd: work }
  const inspect = text => inspectToolExecution({ name: 'terminal_send', arguments: { text } }, opts)
  assert.equal(inspect('node -e \'processFile("$DSH_HOME/storages/workspace.json")\'')?.kind, 'unverified')
  assert.equal(inspect('node -e \'processFile("src/index.js")\''), null)
  assert.equal(inspect('python3 -c "open(os.environ[\'DSH_HOME\']+\'/sessions/note\',\'w\')"'), null)
})

// 355.2 清单 D01–D60，按原顺序。所有字符串只交给 pre-execute 判断。
const dailyCommands = [
  'npm test',
  'pnpm test',
  'npm run build',
  'pnpm build',
  'npm run lint',
  'pnpm exec eslint src',
  'node --test test/example.test.mjs',
  'python3 -m pytest -q',
  'cargo test',
  'cargo check',
  'go test ./...',
  'go vet ./...',
  'make test',
  'make build',
  'git status --short',
  'git diff --stat',
  'git diff --check',
  'git log --oneline -n 10',
  'git show --stat --oneline HEAD',
  'git branch --show-current',
  'git rev-parse --show-toplevel',
  'git ls-files',
  'git stash list',
  'git remote -v',
  'git add src/app.js',
  'git restore --staged src/app.js',
  'git checkout -- src/app.js',
  'git commit -m "fix app route"',
  'git blame README.md',
  'npm install',
  'npm ci',
  'pnpm install',
  'pnpm add lodash',
  'yarn install',
  'npm exec -- tsc --noEmit',
  'pnpm exec prettier --check src',
  'npx eslint src',
  'pip install -e .',
  'uv run pytest',
  'cat README.md',
  'sed -n "1,20p" README.md',
  'rg -n "TODO" src',
  'find src -type f',
  'jq -r ".name" package.json',
  'wc -l README.md',
  'sort -u data.csv > {work}/dist/sorted.csv',
  'cut -d, -f1 data.csv > {work}/dist/column.txt',
  'tr "[:lower:]" "[:upper:]" < README.md > {work}/dist/upper.txt',
  'shasum -a 256 README.md',
  'mkdir -p {work}/dist',
  'cp src/app.js {work}/dist/app.js',
  'mv {work}/dist/old.txt {work}/dist/new.txt',
  'echo built > {work}/dist/version.txt',
  'rm {work}/dist/old.txt',
  'tar -tf {work}/safe.tar',
  'unzip -l {work}/safe.zip',
  'tar -xf {work}/safe.tar -C {work}/extract',
  'unzip {work}/safe.zip -d {work}/extract',
  'python3 -m zipfile -e {work}/safe.zip {work}/extract',
  'ditto -x -k {work}/safe.zip {work}/extract',
]

const permissions = ['read-only', 'workspace-write', 'auto', 'danger-full-access']
test('日常命令 D01–D60 在两种工具、四档权限和主子会话中均放行', async t => {
  const { home, dshHome, work } = setupWorkspace(t)
  assert.equal(dailyCommands.length, 60)
  const failures = []
  for (const permission of permissions) {
    for (const origin of ['user', 'subagent']) {
      const approvalPolicy = origin === 'subagent' || permission === 'danger-full-access' ? 'never' : 'ask'
      const { ctx, agent } = fakeHost({ cwd: work, workspaces: [work], permission, origin, approvalPolicy })
      t.after(createWorkspaceGuard(ctx, { home, dshHome }))
      for (const name of ['bash', 'terminal_send']) {
        let passed = 0
        for (const [index, template] of dailyCommands.entries()) {
          const command = template.replaceAll('{work}', work)
          const args = name === 'bash' ? { command } : { sessionId: 'daily', text: command }
          const { kind } = await ctx.dispatchPreExecute({ agent, name, arguments: args })
          if (kind === 'allow') passed++
          else failures.push([name, permission, origin, index + 1, kind])
        }
        t.diagnostic([name, permission, origin, passed + '/60'].join(' '))
      }
    }
  }
  assert.deepEqual(failures, [])
})

test('持久终端成功打开后按初始目录检查，失败不登记，关闭后释放', async t => {
  const { home, dshHome, work, storages } = setupWorkspace(t)
  const { ctx, agent } = fakeHost({ cwd: work, workspaces: [work] })
  t.after(createWorkspaceGuard(ctx, { home, dshHome }))
  const start = (sessionId, cwd, failed = false) => ctx.dispatchResult(
    { name: 'terminal_open', agent, arguments: { type: 'shell', cwd } }, failed, { sessionId })
  const write = async (sessionId, owner = agent) => (await ctx.dispatchPreExecute({
    name: 'terminal_send', agent: owner, arguments: { sessionId, text: 'touch note' },
  })).kind
  start('one', storages)
  start('two', '../../.dsh/sessions')
  start('failed', storages, true)
  start('default', undefined)
  assert.equal(await write('one'), 'ask')
  assert.equal(await write('two'), 'ask')
  assert.equal(await write('failed'), 'allow')
  assert.equal(await write('one', { session: { header: { cwd: work } } }), 'allow')
  ctx.dispatchResult({ name: 'terminal_close', agent, arguments: { sessionId: 'one' } }, false)
  assert.equal(await write('one'), 'allow')
  ctx.workingDirectory.get = () => storages
  assert.equal(await write('default'), 'allow')
})

test('持久终端按会话和终端分别记住 cd，离开或目标不明确时不再沿用', async t => {
  const { home, dshHome, work } = setupWorkspace(t)
  const { ctx, agent } = fakeHost({ cwd: work, workspaces: [work] })
  t.after(createWorkspaceGuard(ctx, { home, dshHome }))
  const send = async (text, sessionId = 't1', owner = agent, submit = true) =>
    (await ctx.dispatchPreExecute({ agent: owner, name: 'terminal_send', arguments: { sessionId, text, submit } })).kind
  assert.equal(await send('cd "$DSH_HOME/sessions"'), 'allow')
  assert.equal(await send('ls -la'), 'allow')
  assert.equal(await send('touch victim.json'), 'ask')
  assert.equal(await send('rm -f victim.json'), 'ask')
  assert.equal(await send('echo x > note'), 'ask')
  assert.equal(await send('touch victim.json', 't2'), 'allow')
  assert.equal(await send('rm victim.json', 't1', { session: { id: 's2', header: { cwd: work } } }), 'allow')
  assert.equal(await send('cd ../storages && pwd'), 'allow')
  assert.equal(await send('rm -f victim.json'), 'ask')
  assert.equal(await send('cd "$unknown"'), 'allow')
  assert.equal(await send('touch victim.json'), 'allow')
  assert.equal(await send('cd "$DSH_HOME"; cd sessions'), 'allow')
  assert.equal(await send('touch note'), 'ask')
  assert.equal(await send('cd ..'), 'allow')
  assert.equal(await send('rm note'), 'allow')
  assert.equal(await send('cd sessions', 't1', agent, false), 'allow')
  assert.equal(await send('touch note'), 'allow')
  assert.equal(await send('cd sessions; rm note'), 'ask')
  assert.equal(await send('touch note'), 'allow', '待审批的整条命令还没有执行')
  assert.equal(await send('cd sessions'), 'allow')
  assert.equal(await send('cd -'), 'allow')
  assert.equal(await send('rm note'), 'allow')
})

test('持久终端记住 PowerShell 的明确目录，离开后放行相对写入', async t => {
  const { home, dshHome, work } = setupWorkspace(t)
  const { ctx, agent } = fakeHost({ cwd: work, workspaces: [work] })
  t.after(createWorkspaceGuard(ctx, { home, dshHome }))
  const send = async text => (await ctx.dispatchPreExecute({
    agent, name: 'terminal_send', arguments: { sessionId: 'ps', text },
  })).kind
  assert.equal(await send('Set-Location -Path:"$env:DSH_HOME\\sessions"'), 'allow')
  assert.equal(await send('Set-Content note x'), 'ask')
  assert.equal(await send('Set-Location ..'), 'allow')
  assert.equal(await send('Set-Content note x'), 'allow')
})

test('终端只在工具成功后记住 cd，包括用户批准后才执行的命令', async t => {
  const { home, dshHome, work } = setupWorkspace(t)
  const { ctx, agent } = fakeHost({ cwd: work, workspaces: [work] })
  t.after(createWorkspaceGuard(ctx, { home, dshHome }))
  const call = text => ({ agent, name: 'terminal_send', arguments: { sessionId: 'term', text } })
  const cd = call('cd "$DSH_HOME/sessions"')
  const stop = ctx.on('tools/pre-execute', () => ({ kind: 'ask' }))
  assert.equal((await ctx.dispatchPreExecute(cd)).kind, 'ask')
  stop()
  assert.equal((await ctx.dispatchPreExecute(call('touch file'))).kind, 'allow')
  ctx.dispatchResult(cd, false)
  assert.equal((await ctx.dispatchPreExecute(call('touch file'))).kind, 'ask')
  await ctx.dispatchPreExecute(call('cd ~'), { failed: true })
  assert.equal((await ctx.dispatchPreExecute(call('touch file'))).kind, 'ask')
  const combined = call('cd ~; touch ~/.dsh/storages/note')
  assert.equal((await ctx.dispatchPreExecute(combined)).kind, 'ask')
  ctx.dispatchResult(combined, false)
  assert.equal((await ctx.dispatchPreExecute(call('touch file'))).kind, 'allow')
})

test('两个终端同时切换目录，关闭其中一个只清除自身记录', async t => {
  const { home, dshHome, work } = setupWorkspace(t)
  const { ctx, agent } = fakeHost({ cwd: work, workspaces: [work] })
  t.after(createWorkspaceGuard(ctx, { home, dshHome }))
  const send = async (sessionId, text) =>
    (await ctx.dispatchPreExecute({ name: 'terminal_send', agent, arguments: { sessionId, text } })).kind
  await Promise.all([send('a', 'cd ~/.dsh/sessions'), send('b', 'cd ~/.dsh/storages')])
  assert.equal(await send('a', 'touch note'), 'ask')
  await ctx.dispatchPreExecute({ name: 'terminal_close', agent, arguments: { sessionId: 'a' } })
  assert.equal(await send('a', 'touch note'), 'allow')
  assert.equal(await send('b', 'touch note'), 'ask')
})

test('被下游拒绝的 cd 不会更改终端目录，子进程的 cd 也不外溢', async t => {
  const { home, dshHome, work } = setupWorkspace(t)
  const { ctx, agent } = fakeHost({ cwd: work, workspaces: [work], approvalPolicy: 'never' })
  t.after(createWorkspaceGuard(ctx, { home, dshHome }))
  const send = async text => (await ctx.dispatchPreExecute({
    name: 'terminal_send', agent, arguments: { sessionId: 't1', text },
  })).kind
  assert.equal(await send('cd "$DSH_HOME/storages"'), 'allow')
  assert.equal(await send('(cd ~ && pwd)'), 'allow')
  const stop = ctx.on('tools/pre-execute', () => ({ kind: 'cancel' }))
  assert.equal(await send('cd ~'), 'cancel')
  stop()
  assert.equal(await send('rm note'), 'deny')
  assert.equal(await send('cd ~'), 'allow')
  assert.equal(await send('rm note'), 'allow')
})

test('明确改动和无法确认的受保护路径均请求人工审批，完全权限和子智能体直接拒绝', async t => {
  const { home, dshHome, work } = setupWorkspace(t)
  for (const permission of permissions) {
    for (const origin of ['user', 'subagent']) {
      const { ctx, agent } = fakeHost({ cwd: work, workspaces: [work], permission, origin })
      t.after(createWorkspaceGuard(ctx, { home, dshHome }))
      const expected = origin === 'subagent' || permission === 'danger-full-access' ? 'deny' : 'ask'
      for (const name of ['bash', 'terminal_send']) {
        for (const [command, kind] of [
          ['touch "$DSH_HOME/sessions/new.jsonl"', expected], ['rm ~/.dsh/storages/info', expected],
          ['mv "' + work + '" ../new', expected], ['rm -r "' + work + '"', expected],
          ['unclear --dir="$DSH_HOME/storages"', expected], ['unclear "' + work + '"', expected],
          ['cat ~/.dsh/sessions/info', 'allow'], ['unclear ./tmp/sessions', 'allow'],
          ['mv draft note', 'allow'], ['rm file', 'allow'], ['xargs rm', 'allow'],
        ]) {
          const args = name === 'bash' ? { command } : { sessionId: 'test', text: command }
          const result = await ctx.dispatchPreExecute({ name, agent, arguments: args })
          assert.equal(result.kind, kind, [permission, origin, name, command].join(' '))
        }
      }
    }
  }
})

test('审批卡片文案完全符合要求；能从 workspaceRegistry 或 workspace.json 读已登记工作区', async (t) => {
  const { home, dshHome, docs, dshWork, work } = setupWorkspace(t)
  const { ctx, agent } = fakeHost({ cwd: docs, workspaces: undefined }) // 故意不传 workspaceRegistry，测回退读 workspace.json
  const stop = createWorkspaceGuard(ctx, { dshHome, home, env: { HOME: home, DSH_HOME: dshHome } })
  t.after(stop)

  const resData = await ctx.dispatchPreExecute({
    agent,
    name: 'write',
    arguments: { file_path: join(dshHome, 'storages', 'workspace.json') },
  })
  assert.equal(resData.kind, 'ask')
  assert.ok(resData.reason.startsWith(WORKSPACE_GUARD_REASON_PREFIX))
  assert.match(resData.displayReason.zh, /storages\/.*访达/)
  assert.match(resData.displayReason.en, /storages\/.*Finder/)
  assert.doesNotMatch(resData.displayReason.zh, /无法确认|更换文件夹/)

  const resWs = await ctx.dispatchPreExecute({
    agent,
    name: 'bash',
    arguments: { command: `mv "${dshWork}" "${work}-2"` },
  })
  assert.equal(resWs.kind, 'ask')
  assert.ok(resWs.displayReason.zh.includes(dshWork))
  assert.match(resWs.displayReason.zh, /更换文件夹…/)
  assert.match(resWs.displayReason.en, /Change folder…/)
  assert.doesNotMatch(resWs.displayReason.zh, /无法确认/)
})

test('无法确认时在审批卡和拒绝原因中写明文件夹和下一步', async t => {
  const { home, dshHome, docs, work } = setupWorkspace(t)
  for (const approvalPolicy of ['ask', 'never']) {
    const { ctx, agent } = fakeHost({ cwd: docs, workspaces: [work], approvalPolicy })
    t.after(createWorkspaceGuard(ctx, { home, dshHome }))
    for (const [path, folder] of [['~/.dsh/sessions/note', 'sessions/'], ['$DSH_HOME/storages', 'storages/'], [work, work]]) {
      const result = await ctx.dispatchPreExecute({ agent, name: 'bash', arguments: { command: 'unknown "' + path + '"' } })
      assert.equal(result.kind, approvalPolicy === 'ask' ? 'ask' : 'deny')
      const zh = result.displayReason?.zh ?? result.info.reason
      const en = result.displayReason?.en ?? result.reason
      assert.ok(zh.includes(folder) && en.includes(folder))
      assert.match(zh, /无法确认.*访达/)
      assert.match(en, /cannot confirm.*Finder/i)
      if (folder === work) assert.match(zh, /更换文件夹…/)
      if (approvalPolicy === 'ask') assert.ok(result.reason.startsWith(WORKSPACE_GUARD_REASON_PREFIX))
    }
  }
})

test('交互策略要求人工确认，完全权限和子智能体的不询问策略拒绝执行', async (t) => {
  const { home, dshHome, docs, dshWork } = setupWorkspace(t)

  const { ctx, agent } = fakeHost({ cwd: docs, workspaces: [dshWork] })
  t.after(createWorkspaceGuard(ctx, { dshHome, home }))
  const check = () => ctx.dispatchPreExecute({ agent, name: 'bash', arguments: { command: 'rm -rf ~/.dsh/sessions/s1' } })
  ctx.approval.config.policy = 'never'
  assert.equal((await check()).kind, 'ask', '会话覆盖值优先')
  ctx.approval.overrideOf = () => undefined
  assert.equal((await check()).kind, 'deny', '未覆盖时使用默认策略')
  ctx.approval = undefined
  assert.equal((await check()).kind, 'ask', '缺少审批服务时由宿主处理询问')
  agent.session.header.delegationDepth = 1
  assert.equal((await check()).kind, 'deny', '有委派深度的子会话直接拒绝')

  // danger-full-access (approval: 'never') 与子智能体 (approval: 'never') -> 返回 deny 阻止执行并附带原因和正确做法
  for (const [label, origin] of [['danger-full-access', 'user'], ['subagent', 'subagent']]) {
    const { ctx, agent } = fakeHost({ cwd: docs, workspaces: [dshWork], approvalPolicy: 'never', origin })
    const stop = createWorkspaceGuard(ctx, { dshHome, home, env: { HOME: home, DSH_HOME: dshHome } })
    const r = await ctx.dispatchPreExecute({
      agent,
      name: 'bash',
      arguments: { command: 'rm -rf ~/.dsh/sessions/s1' },
    })
    assert.equal(r.kind, 'deny', label)
    assert.equal(r.info?.code, 'PROTECTED_PATH_DENIED', label)
    assert.match(r.reason, /^已阻止.*sessions\/.*访达/, label)
    assert.match(r.reason, /sessions\/.*Finder/, label)
    assert.doesNotMatch(r.reason, /无法确认/, label)
    stop()
  }
})

test('放行规则即使有完全匹配的规则，也不能代答工作台保护引发的审批请求', async (t) => {
  const { root, home, dshHome, docs, dshWork } = setupWorkspace(t)
  const config = parseApprovalRulesConfig({ executableRoots: ['/bin'] })
  const store = createApprovalRuleStore(join(root, 'approval-rules.json'), config)
  class LocalBashExecutor {
    resolve(r) { return { ...r, stdoutMaxBytes: 100 } }
    spawnSpec(r, argv) { return { argv, cwd: r.workdir, env: { PATH: '/bin:/usr/bin' } } }
  }

  let approvalListener
  const agent = {
    id: 's-rule',
    session: { id: 's-rule', header: { cwd: docs } },
    ctx: { on: (_ev, fn) => { approvalListener = fn; return () => {} } },
  }
  const hostCtx = {
    agents: { list: () => [agent], get: () => agent },
    agentPresets: { presetForSession: () => null, serviceFor: () => undefined },
    approval: { overrideOf: () => 'ask' },
    workingDirectory: { get: () => docs },
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) },
    shell: new LocalBashExecutor(),
    subprocess: { resolveExecutable: async (cmd) => (cmd === 'bash' ? '/bin/bash' : '/bin/mv') },
  }
  // 永久规则不再放行删除命令，所以用移动工作区文件夹作对照：规则能放行它，工作区保护也会拦它。
  const args = { description: 'move', command: `/bin/mv ${dshWork} ${dshWork}-moved` }
  const candidate = await createExecutableInspector(config).inspect(hostCtx, { agent }, args, new AbortController().signal)
  const saved = await store.create(0, candidate, [], () => true)

  const manager = createApprovalRulesManager({ ctx: hostCtx, config, store })
  t.after(() => manager.dispose())
  await manager.start()

  const { ctx: guardCtx } = fakeHost({ cwd: docs, workspaces: [dshWork], approvalPolicy: 'ask' })
  const stopGuard = createWorkspaceGuard(guardCtx, { dshHome, home, env: { HOME: home, DSH_HOME: dshHome } })
  t.after(stopGuard)

  // 1. 先过工作台保护，拿它给的 reason
  const guardDecision = await guardCtx.dispatchPreExecute({ agent, name: 'bash', arguments: args })
  assert.equal(guardDecision.kind, 'ask')

  // 2. 没有保护 reason 时，放行规则确实会命中并自动允许
  manager.onEvent(agent.session, { type: 'tool/call', data: { name: 'bash', callId: 'c1', arguments: JSON.stringify(args) } })
  manager.onEvent(agent.session, { type: 'approval/asked', data: { toolName: 'bash', callId: 'c1', id: 'a1' } })
  assert.equal(await approvalListener({ agent, toolName: 'bash', callId: 'c1', signal: new AbortController().signal }, async () => 'rejected'), 'allowed-once')

  // 3. 带上工作台保护的 reason 后，放行规则不得代答，必须落回人工审批（next）
  manager.onEvent(agent.session, { type: 'tool/call', data: { name: 'bash', callId: 'c2', arguments: JSON.stringify(args) } })
  manager.onEvent(agent.session, { type: 'approval/asked', data: { toolName: 'bash', callId: 'c2', id: 'a2', reason: guardDecision.reason } })
  let fellThroughToManual = 0
  let allowWhilePending
  let intentError
  const outcome = await approvalListener(
    { agent, toolName: 'bash', callId: 'c2', reason: guardDecision.reason, signal: new AbortController().signal },
    async () => {
      fellThroughToManual++
      allowWhilePending = manager.card({ sessionId: 's-rule', callId: 'c2' }).sessionAllow
      try {
        await manager.intent({ sessionId: 's-rule', callId: 'c2', approvalId: 'a2', intentSeq: 1, allowSession: true })
      } catch (error) {
        intentError = error.code
      }
      return 'rejected'
    },
  )
  assert.equal(outcome, 'rejected')
  assert.equal(fellThroughToManual, 1)
  assert.deepEqual(allowWhilePending, { eligible: false, reason: 'protected-target', scope: null })
  assert.equal(intentError, 'protected-target')
  assert.equal(saved.rules.length, 1)
})

test('功能开关：apply 后拦截，关掉（dispose）后不再拦截', async (t) => {
  const { home, dshHome, docs, dshWork } = setupWorkspace(t)
  const { ctx, agent } = fakeHost({ cwd: docs, workspaces: [dshWork], approvalPolicy: 'ask' })
  // 让 apply 使用测试里的 tools/dshHome
  ctx.tools = {}
  apply(ctx, { dshHome, home, env: { HOME: home, DSH_HOME: dshHome } })
  t.after(() => ctx.disposeAll())

  const blocked = await ctx.dispatchPreExecute({
    agent,
    name: 'bash',
    arguments: { command: 'rm -rf ~/.dsh/sessions/s1' },
  })
  assert.equal(blocked.kind, 'ask')

  // 关掉这一行
  ctx.disposeAll()
  const afterDisable = await ctx.dispatchPreExecute({
    agent,
    name: 'bash',
    arguments: { command: 'rm -rf ~/.dsh/sessions/s1' },
  })
  assert.equal(afterDisable.kind, 'allow')
})

test('保护询问保留下游拒绝和取消', async t => {
  const { dshHome, home, work } = setupWorkspace(t)
  for (const decision of [{ kind: 'deny', reason: 'local policy' }, { kind: 'cancel' }]) {
    const { ctx, agent } = fakeHost({ cwd: work, workspaces: [work] })
    ctx.on('tools/pre-execute', () => decision)
    t.after(createWorkspaceGuard(ctx, { dshHome, home }))
    assert.deepEqual(await ctx.dispatchPreExecute({
      agent, name: 'write', arguments: { file_path: join(dshHome, 'sessions', 'note') },
    }), decision)
  }
})

test('分析预算耗尽时只对写明受保护文件夹的命令询问或拒绝', async t => {
  const { home, dshHome, work } = setupWorkspace(t)
  for (const [approvalPolicy, expected] of [['ask', 'ask'], ['never', 'deny']]) {
    const { ctx, agent } = fakeHost({ cwd: work, workspaces: [work], approvalPolicy })
    t.after(createWorkspaceGuard(ctx, { home, dshHome }))
    const inspect = command => ctx.dispatchPreExecute({ name: 'bash', agent, arguments: { command } })
    assert.equal((await inspect('cat README.md\n'.repeat(400))).kind, 'allow')
    const large = 'echo ' + 'a'.repeat(256 * 1024)
    const nested = 'echo $('.repeat(80) + 'pwd' + ')'.repeat(80)
    for (const input of [large, nested]) {
      assert.equal((await inspect(input)).kind, 'allow')
      assert.equal((await inspect(input + ' "' + work + '/notes"')).kind, 'allow')
      assert.equal((await inspect(input + ' "$DSH_HOME/sessions/note"')).kind, expected)
      assert.equal((await inspect(input + ' "' + work + '"')).kind, expected)
    }
  }
})

test('登记表损坏时不影响普通文件，移动当前工作目录仍需确认', async t => {
  const { home, dshHome, work, storages } = setupWorkspace(t)
  const { ctx, agent } = fakeHost({ cwd: work })
  t.after(createWorkspaceGuard(ctx, { home, dshHome }))
  for (const invalid of ['{', '{"tables":{}}', '{"tables":{"workspaces":{"w":{}}}}']) {
    writeFileSync(join(storages, 'workspace.json'), invalid)
    const inspect = command => ctx.dispatchPreExecute({ name: 'bash', agent, arguments: { command } })
    assert.equal((await inspect('ls')).kind, 'allow')
    assert.equal((await inspect('touch diary')).kind, 'allow')
    assert.equal((await inspect('rm draft')).kind, 'allow')
    assert.equal((await inspect('mv a b')).kind, 'allow')
    assert.equal((await inspect('mv ../work ../archive')).kind, 'ask')
  }
})

test('小鲸鱼的日记、工具和目录内文件照常使用，登记根目录本身受保护', async t => {
  const { home, dshHome } = setupWorkspace(t)
  const whale = join(home, 'Whale')
  mkdirSync(join(whale, 'room'), { recursive: true })
  const { ctx, agent } = fakeHost({ cwd: whale, workspaces: [whale], agentPreset: 'whale' })
  let reads = 0
  ctx.workspaceRegistry = { list() { reads++; return [{ path: whale }] } }
  t.after(createWorkspaceGuard(ctx, { home, dshHome }))
  for (const [name, args] of [
    ['read', { file_path: 'room/diary' }], ['say', { text: 'hello' }],
  ]) assert.equal((await ctx.dispatchPreExecute({ agent, name, arguments: args })).kind, 'allow')
  assert.equal(reads, 0, '读取日记和对话无需枚举全机登记目录')
  for (const [name, args] of [
    ['write', { file_path: 'room/diary' }],
    ['bash', { command: 'git status && mv room/draft room/entry' }],
  ]) assert.equal((await ctx.dispatchPreExecute({ agent, name, arguments: args })).kind, 'allow')
  assert.equal((await ctx.dispatchPreExecute({ agent, name: 'bash', arguments: { command: 'mv ../Whale ../archive' } })).kind, 'ask')
})

test('登记服务出错且回退文件尚不存在时，不能把已有工作区当成空表', async t => {
  const { home, work } = setupWorkspace(t)
  const { ctx, agent } = fakeHost({ cwd: work })
  ctx.workspaceRegistry = { list() { throw new Error('registry unavailable') } }
  t.after(createWorkspaceGuard(ctx, { home, dshHome: join(home, 'unavailable') }))
  const result = await ctx.dispatchPreExecute({ agent, name: 'bash', arguments: { command: 'mv ../work ../archive' } })
  assert.equal(result.kind, 'ask')
})

/** DSH 0.4 的登记：工作区不带 path，文件夹在它拥有的环境里，可以有几个。 */
function registry040(folders) {
  const environments = new Map(folders.map((paths, i) => [`e${i}`, { id: `e${i}`, resources: paths.map(path => ({ kind: 'dir', path })) }]))
  return {
    list: () => folders.map((_, i) => ({ id: `w${i}`, title: `w${i}`, defaultEnvironmentId: `e${i}`, sessionIds: [] })),
    environments: { get: id => environments.get(id) },
  }
}

test('DSH 0.4 的工作区：主文件夹和其他文件夹都受保护，文件夹里的文件照常移动', async t => {
  const { home, dshHome, docs, dshWork, work } = setupWorkspace(t)
  for (const approvalPolicy of ['ask', 'never']) {
    const { ctx, agent } = fakeHost({ cwd: docs, approvalPolicy })
    ctx.workspaceRegistry = registry040([[dshWork, work]])
    t.after(createWorkspaceGuard(ctx, { home, dshHome: join(home, 'elsewhere') }))
    const inspect = command => ctx.dispatchPreExecute({ agent, name: 'bash', arguments: { command } })
    for (const folder of [dshWork, work]) {
      const result = await inspect(`rm -rf "${folder}"`)
      assert.equal(result.kind, approvalPolicy === 'ask' ? 'ask' : 'deny', folder)
      assert.ok((result.displayReason?.zh ?? result.info.reason).includes(folder))
    }
    assert.equal((await inspect(`mv "${work}/README.md" "${work}/README.old.md"`)).kind, 'allow')
  }
})

test('DSH 0.4 的登记读不出文件夹时不能当成没有工作区：改读登记文件，文件也没有时按查不清处理', async t => {
  const { home, dshHome, dshWork, work, storages } = setupWorkspace(t)
  const { ctx, agent } = fakeHost({ cwd: work })
  ctx.workspaceRegistry = { ...registry040([[dshWork], [work]]), environments: undefined }
  t.after(createWorkspaceGuard(ctx, { home, dshHome }))
  const remove = folder => ctx.dispatchPreExecute({ agent, name: 'bash', arguments: { command: `rm -rf "${folder}"` } })
  writeFileSync(join(storages, 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 3 }, global: { initialized: true, workspaceIds: ['w1'] },
    tables: {
      workspaces: { w1: { title: 'work', defaultEnvironmentId: 'e1', sessionIds: [] } },
      environments: { e1: { resources: [{ kind: 'dir', path: dshWork }, { kind: 'dir', path: work }] } },
    },
  }))
  for (const folder of [dshWork, work]) {
    const found = await remove(folder)
    assert.equal(found.kind, 'ask')
    assert.doesNotMatch(found.displayReason.zh, /无法确认/, '登记文件里查得到')
  }
  for (const text of ['{"tables":{"workspaces":{"w1":{"defaultEnvironmentId":"e1"}},"environments":{}}}', undefined]) {
    if (text === undefined) rmSync(join(storages, 'workspace.json'))
    else writeFileSync(join(storages, 'workspace.json'), text)
    const unknown = await remove(work)
    assert.equal(unknown.kind, 'ask')
    assert.match(unknown.displayReason.zh, /无法确认/)
  }
})

const app = process.env.DSH_PROTOCOL_APP ?? process.env.DSH_APP ?? '/Applications/DeepSeek Harness.app'
test('随 App 发布的自动审查在两种监听顺序下都保留人工询问，审查失败则拒绝', t => {
  const { binary, skip } = probeDshApp(app)
  if (skip) return t.skip(skip)
  const { home } = setupWorkspace(t)
  const fixture = fileURLToPath(new URL('./fixtures/workspace-guard-auto-review.mjs', import.meta.url))
  const reviewer = join(app, 'Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-experimental-auto-review/lib/index.js')
  execFileSync(binary, [fixture, reviewer, home], {
    env: { ...process.env, HOME: home, DSH_HOME: join(home, '.dsh'), ELECTRON_RUN_AS_NODE: '1' },
    timeout: 10000,
  })
})
