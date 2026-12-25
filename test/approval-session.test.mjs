import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseApprovalRulesConfig } from '../lib/approval-rules-state.js'

const config = parseApprovalRulesConfig()
async function workspace() {
  return realpath(await mkdtemp(join(tmpdir(), 'approval-session-')))
}

test('只合并固定清单里的简单子命令，run 精确到脚本名', async () => {
  const { commandScope } = await import('../lib/approval-session-scope.js')
  for (const prefix of [
    'git status', 'git log', 'git diff', 'git show', 'git add', 'git commit', 'git fetch', 'git pull', 'git push',
    'npm test', 'npm run build', 'pnpm test', 'pnpm run lint:js',
    'yarn test', 'yarn run dev', 'cargo build', 'cargo check', 'cargo test', 'cargo clippy',
    'cargo fmt', 'go build', 'go test', 'go vet', 'go fmt', 'gh pr view', 'gh pr list', 'gh pr status',
    'gh pr diff', 'gh pr checks', 'gh issue view', 'gh issue list', 'gh run view', 'gh run list',
    'gh release view', 'gh release list', 'gh repo view', 'gh repo list',
  ]) {
    const scope = commandScope(prefix, config)
    assert.equal(scope.kind, 'subcommand')
    assert.deepEqual(scope.prefix, prefix.split(' '))
    assert.deepEqual(commandScope(prefix + ' --verbose', config), { kind: 'exact', command: prefix + ' --verbose' })
    assert.notDeepEqual(commandScope(prefix + '2', config), scope)
  }
  for (const command of [
    'git', 'git -c x=y status', 'git -C foo status', 'A=1 git status', 'git status | cat', 'git status > f',
    'git status && echo a', 'git status\ngit status', 'git status "a"', 'pnpm exec a', 'yarn dlx b', 'npm npx test',
    'npm run', 'npm run -s test', 'npx eslint', 'python3 a', 'node a', 'sh -c "a"', '/tmp/git status',
    'git branch -D topic', 'git checkout main', 'git reset --soft HEAD', 'cargo +stable test', 'cargo publish',
    'go run main.go', 'npm publish', 'npm install', 'pnpm install left-pad', 'pnpm add x', 'yarn add y', 'gh pr', 'gh pr merge 42', 'gh issue status',
    'gh workflow list', 'gh repo', 'gh repo clone owner/repo', 'gh repo view | cat',
  ]) {
    assert.deepEqual(commandScope(command, config), { kind: 'exact', command })
  }
})

test('提权会话许可只接受明确的只读命令清单，其他命令即使完全相同也逐次确认', async () => {
  const { commandScope, resolveScope } = await import('../lib/approval-session-scope.js')
  for (const command of [
    'git fetch --upload-pack=/tmp/helper',
    'git push --receive-pack=/tmp/helper',
    'git push --exec=/tmp/helper',
    'git diff --output=/tmp/result',
    'git log --output=/tmp/result',
    'git show --output=/tmp/result',
    'go test -exec=/tmp/helper',
    'git status --output=/tmp/result',
  ]) {
    assert.deepEqual(commandScope(command, config), { kind: 'exact', command }, command)
  }

  const status = commandScope('git status --short', config)
  assert.equal(status.kind, 'subcommand')
  assert.deepEqual(status.prefix, ['git', 'status'])
  assert.ok(status.safeArgs.includes('--short'))
  assert.deepEqual(commandScope('git status --short', config), commandScope('git status --branch', config))
  assert.deepEqual(commandScope('git status --short --output=/tmp/result', config), {
    kind: 'exact', command: 'git status --short --output=/tmp/result',
  })

  const dir = await workspace()
  const ctx = {
    workingDirectory: { get: () => dir },
    sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access', workspaceRoot: dir }) },
    get: name => name === 'permissionPresets' ? { current: () => 'auto' } : undefined,
  }
  const elevated = command => resolveScope(ctx, { session: {} }, {
    name: 'bash', args: { command, sandbox_permissions: 'danger-full-access' },
  }, config)
  for (const command of [
    'npm test', 'pnpm run lint', 'yarn test', 'cargo build', 'cargo check', 'cargo test', 'cargo clippy',
    'go build', 'go test', 'env npm test', 'nice npm test', 'timeout 30 npm test', 'sudo npm test',
    'command npm test', 'nohup npm test', 'env -i npm test', 'env cargo build', 'env go test',
    'sudo cargo test', 'timeout 10 go test', 'make test', 'node tool.js', 'python3 -m pytest',
    'git status', 'git status --short', 'git diff --stat', 'git show', 'git log',
    'git status --output=/tmp/result',
  ]) {
    await assert.rejects(elevated(command), { code: 'elevated-command' }, command)
  }
  for (const command of [
    'gh pr view', 'gh pr list', 'gh pr status', 'gh pr diff', 'gh pr checks',
    'gh issue view', 'gh issue list', 'gh run view', 'gh run list',
    'gh release view', 'gh release list', 'gh repo view', 'gh repo list',
  ]) {
    assert.equal((await elevated(command)).target.kind, 'subcommand', command)
  }
})

test('常见删除和强制改写命令不提供会话内允许，普通 push 仍可用', async () => {
  const { commandScope } = await import('../lib/approval-session-scope.js')
  for (const command of ['rm -rf foo', '/bin/rm "a b"', 'rmdir x', 'unlink file', 'trash x', 'find . -name "*.tmp" -delete', 'echo ok && rm file', 'git clean -fd', 'git commit --amend --no-edit', 'GH_DEBUG=1 gh repo delete --yes owner/repo', 'A=1 B=2 rm -rf foo', 'git reset --hard HEAD', 'git rm -r foo', 'git push -f', 'git push --force-with-lease origin', 'git push origin --delete a', 'git push origin -d branch', 'git push +main', 'git push origin :release', 'git push --mirror']) {
    assert.equal(commandScope(command, config), null, command)
  }
  assert.equal(commandScope('git push origin main', config).kind, 'exact')
  assert.equal(commandScope('git status --short', config).kind, 'subcommand')
})

test('目录、工具、已生效和请求的权限各自隔离，文件别名按真实路径匹配', async () => {
  const { resolveScope } = await import('../lib/approval-session-scope.js')
  const dir = await workspace()
  await mkdir(join(dir, 'sub'))
  await writeFile(join(dir, 'a'), 'old')
  await symlink('a', join(dir, 'alias'))
  const policy = { mode: 'read-only', workspaceRoot: dir }
  const ctx = {
    workingDirectory: { get: () => dir },
    sandboxPolicy: { resolve: () => policy },
    fs: { resolve: (path, { cwd }) => realpath(resolve(cwd, path)), processPath: file => file },
  }
  const scope = (name, args) => resolveScope(ctx, { session: {} }, { name, args }, config)
  const bash = overrides => scope('bash', { command: 'git status', ...overrides })
  const base = await bash({})
  assert.equal(base.target.kind, 'subcommand')
  assert.deepEqual(await bash({ command: 'git status -sb', description: 'changed' }), base)
  assert.notDeepEqual(await bash({ workdir: 'sub' }), base)
  assert.notDeepEqual(await bash({ sandbox_permissions: 'workspace-write' }), base)
  await assert.rejects(bash({ sandbox_permissions: 'unknown' }))
  await assert.rejects(bash({ workdir: 'missing' }))
  policy.mode = 'workspace-write'
  assert.notDeepEqual(await bash({}), base)
  const edit = await scope('edit', { file_path: 'a' })
  assert.deepEqual(edit.target.paths, [join(dir, 'a')])
  assert.deepEqual(await scope('edit', { file_path: 'alias' }), edit)
  assert.notDeepEqual(await scope('write', { file_path: 'alias' }), edit)
  await assert.rejects(scope('edit', { file_path: 'missing' }))
  await assert.rejects(scope('unrecognized', { file_path: 'a' }))
})

test('会话登记串行写入，重启后按会话隔离；撤销、删会话与修订冲突', async () => {
  const { createSessionAllowStore } = await import('../lib/approval-session-store.js')
  const { resolveScope } = await import('../lib/approval-session-scope.js')
  const dir = await workspace()
  const file = join(dir, 'allowed.json')
  const ctx = { workingDirectory: { get: () => dir }, sandboxPolicy: { resolve: () => ({ mode: 'read-only' }) } }
  const entry = async command => ({ scope: await resolveScope(ctx, {}, { name: 'bash', args: { command } }, config) })
  const first = await entry('git status')
  const second = await entry('git diff')
  const store = createSessionAllowStore(file, config)
  await Promise.all([store.add('a', first), store.add('a', second), store.add('a', first), store.add('b', first)])
  await store.dispose()
  const restarted = createSessionAllowStore(file, config)
  const { revision, buckets } = await restarted.read()
  assert.equal(buckets.find(b => b.sessionId === 'a').entries.length, 2)
  assert.equal(buckets.find(b => b.sessionId === 'b').entries.length, 1)
  const id = buckets[0].entries[0].id
  await assert.rejects(restarted.remove(revision, 'b', id), { code: 'invalid-input' })
  await restarted.remove(revision, 'a', id)
  await assert.rejects(restarted.remove(revision, 'a', id), { code: 'state-changed' })
  await restarted.clear('a')
  assert.deepEqual((await restarted.read()).buckets.map(b => b.sessionId), ['b'])
  await writeFile(file, '{bad')
  await assert.rejects(restarted.read(), { code: 'invalid-state' })
})

test('会话和总条数分别设限，不挤掉已有登记，损坏的条目不能当许可', async () => {
  const { createSessionAllowStore } = await import('../lib/approval-session-store.js')
  const { resolveScope } = await import('../lib/approval-session-scope.js')
  const dir = await workspace()
  const file = join(dir, 'allowed.json')
  const limits = parseApprovalRulesConfig({ maxSessionAllows: 1, maxTotalAllows: 2, maxNoteChars: 4 })
  for (const key of ['maxSessionAllows', 'maxTotalAllows', 'maxNoteChars'])
    assert.throws(() => parseApprovalRulesConfig({ [key]: 0 }), { code: 'invalid-config' })
  const store = createSessionAllowStore(file, limits)
  const ctx = { workingDirectory: { get: () => dir }, sandboxPolicy: { resolve: () => ({ mode: 'read-only' }) } }
  const scope = await resolveScope(ctx, {}, { name: 'bash', args: { command: 'node a' } }, config)
  await store.add('a', { scope })
  await assert.rejects(store.add('a', { scope: { ...scope, target: { kind: 'exact', command: 'node b' } } }), { code: 'session-limit' })
  await store.add('b', { scope })
  await assert.rejects(store.add('c', { scope }), { code: 'total-limit' })
  const state = await store.read()
  assert.deepEqual(state.buckets.map(b => b.sessionId), ['a', 'b'])
  delete state.buckets[0].entries[0].scope.cwd
  await writeFile(file, JSON.stringify(state))
  await assert.rejects(store.read(), { code: 'invalid-state' })
})

async function harness(t, { dir, limits = {}, wrap = store => store } = {}) {
  const { createApprovalRulesManager } = await import('../lib/approval-rules-manager.js')
  const { createApprovalRuleStore } = await import('../lib/approval-rules-store.js')
  const { createSessionAllowStore } = await import('../lib/approval-session-store.js')
  dir ??= await workspace()
  const config = parseApprovalRulesConfig({ executableRoots: ['/bin'], ...limits })
  const store = createApprovalRuleStore(join(dir, 'rules.json'), config)
  const sessionStore = wrap(createSessionAllowStore(join(dir, 'sessions.json'), config))
  class LocalBashExecutor {
    resolve(input) { return { ...input, stdoutMaxBytes: 100 } }
    spawnSpec(input, argv) { return { argv, cwd: input.workdir, env: { PATH: '/bin:/usr/bin' } } }
  }
  const agents = new Map()
  const persisted = new Set(['s', 'fork'])
  function agentFor(id) {
    const agent = { id, session: { id, header: { cwd: dir } }, ctx: { on(name, fn) {
      if (name === 'approval/request') agent.answer = fn
      return () => {}
    } } }
    agents.set(id, agent)
    return agent
  }
  const agent = agentFor('s'), fork = agentFor('fork')
  const ctx = {
    agents: { list: () => [...agents.values()], get: id => agents.get(id) },
    sessionPersistence: { stat: async id => persisted.has(id) ? { id } : undefined },
    agentPresets: { presetForSession: () => null, serviceFor: () => undefined },
    workingDirectory: { get: () => dir },
    approval: { overrideOf: () => 'ask' },
    sandboxPolicy: { resolve: () => ({ mode: 'read-only', workspaceRoot: dir }) },
    shell: new LocalBashExecutor(),
    fs: { resolve: (path, { cwd }) => realpath(resolve(cwd, path)), processPath: file => file },
    subprocess: { resolveExecutable: async cmd => cmd === 'bash' ? '/bin/bash' : cmd },
  }
  const manager = createApprovalRulesManager({ ctx, config, store, sessionStore })
  t.after(() => manager.dispose())
  await manager.start()
  const event = (who, type, data) => manager.onEvent(who.session, { type, data })
  const decide = (who, id, outcome) => event(who, 'approval/decided', { id, outcome })
  function ask(callId, opt = {}, next = () => 'rejected') {
    const { who = agent, toolName = 'bash', args = { command: 'git status' }, reason,
      controller = new AbortController(), id = 'ask-' + callId, displayReason } = opt
    if (!opt.repeat) {
      event(who, 'tool/call', { name: toolName, callId, arguments: JSON.stringify(args) })
      manager.observeExecution({ callId, agent: who, name: toolName, arguments: args })
    }
    event(who, 'approval/asked', { toolName, callId, id, reason })
    const req = { agent: who, toolName, callId, signal: controller.signal, reason, displayReason }
    return who.answer(req, () => next({ sessionId: who.id, callId, approvalId: id }))
  }
  let sequence = 0
  const register = (ids, fields = {}) => manager.intent({ ...ids, intentSeq: ++sequence, allowSession: true, ...fields })
  const grant = async (callId, opt = {}) => {
    const outcome = await ask(callId, opt, async ids => {
      await register(ids)
      return 'allowed-once'
    })
    decide(opt.who ?? agent, opt.id ?? 'ask-' + callId, outcome)
    return outcome
  }
  const post = (callId, result = {}, who = agent, next = () => ({ kind: 'accept' })) =>
    manager.postExecute({ agent: who, name: 'bash', callId }, result, next)
  return { dir, manager, sessionStore, store, persisted, ctx, agent, fork, event, ask, grant, decide, register, post }
}

test('会话许可只覆盖 cargo +stable test 原文，不能用于 publish', async t => {
  const { grant, ask } = await harness(t)
  const args = { command: 'cargo +stable test' }
  await grant('test', { args })
  assert.equal(await ask('same', { args }), 'allowed-once')
  assert.equal(await ask('publish', { args: { command: 'cargo +stable publish' } }), 'rejected')
  assert.equal(await ask('changed', { args: { command: 'cargo +stable test -q' } }), 'rejected')
})

test('提权旧许可不能提供转存入口，永久规则转换也拒绝', async t => {
  const { manager } = await harness(t, {
    wrap: store => ({
      ...store,
      read: async () => ({ revision: 4, buckets: [{ sessionId: 's', entries: [{
        id: 'legacy-elevated', createdAt: 1,
        scope: {
          toolName: 'bash', cwd: '/tmp',
          sandboxMode: 'danger-full-access', sandboxPermissions: 'danger-full-access',
          policyKey: 'a'.repeat(64), target: { kind: 'exact', command: 'env npm test' },
        },
        source: {
          callId: 'old-call', approvalId: 'old-approval', fingerprint: 'b'.repeat(64),
          args: { command: 'env npm test', sandbox_permissions: 'danger-full-access' },
        },
      }] }] }),
    }),
  })

  const sessions = await manager.sessions('s')
  assert.equal(sessions.entries.length, 1)
  assert.equal(sessions.entries[0].promotionIssue, 'elevated-command')
  assert.equal(sessions.entries[0].proposal, null)
  await assert.rejects(manager.promote({
    sessionId: 's', id: 'legacy-elevated', revision: 4, ruleRevision: 0, options: [],
  }), { code: 'elevated-command' })
})

test('重读旧文件时删除完全权限下 npm test 的会话许可', async () => {
  const { createSessionAllowStore } = await import('../lib/approval-session-store.js')
  const { resolveScope } = await import('../lib/approval-session-scope.js')
  const dir = await workspace()
  const file = join(dir, 'allowed.json')
  const ctx = { workingDirectory: { get: () => dir }, sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) } }
  const scope = await resolveScope(ctx, {}, { name: 'bash', args: { command: 'npm test' } }, config)
  const first = createSessionAllowStore(file, config)
  await first.add('s', {
    scope,
    source: { callId: 'c1', approvalId: 'a1', fingerprint: 'a'.repeat(64), args: { command: 'npm test' } },
  })
  const saved = await first.read()
  await first.dispose()
  saved.buckets[0].entries[0].scope.sandboxMode = 'danger-full-access'
  saved.buckets[0].entries[0].scope.sandboxPermissions = 'danger-full-access'
  await writeFile(file, JSON.stringify(saved))

  const restarted = createSessionAllowStore(file, config)
  assert.deepEqual((await restarted.read()).buckets, [])
  await restarted.dispose()
})

test('重读旧文件时删除完全权限下 git status、diff、show 和 log 会话许可', async () => {
  const { createSessionAllowStore } = await import('../lib/approval-session-store.js')
  const { resolveScope } = await import('../lib/approval-session-scope.js')
  const dir = await workspace()
  const file = join(dir, 'allowed.json')
  const ctx = { workingDirectory: { get: () => dir }, sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) } }
  const commands = ['git status', 'git diff --stat', 'git show', 'git log']
  const first = createSessionAllowStore(file, config)
  for (const [index, command] of commands.entries()) {
    const scope = await resolveScope(ctx, {}, { name: 'bash', args: { command } }, config)
    await first.add('s', {
      scope,
      source: {
        callId: 'c' + index,
        approvalId: 'a' + index,
        fingerprint: String(index).repeat(64),
        args: { command },
      },
    })
  }
  const saved = await first.read()
  await first.dispose()
  for (const entry of saved.buckets[0].entries) {
    entry.scope.sandboxMode = 'danger-full-access'
    entry.scope.sandboxPermissions = 'danger-full-access'
  }
  await writeFile(file, JSON.stringify(saved))

  const restarted = createSessionAllowStore(file, config)
  assert.deepEqual((await restarted.read()).buckets, [])
  await restarted.dispose()
})

test('gh repo view 不能代答 gh repo delete，删除仓库也不能单独登记', async t => {
  const { grant, ask, manager, register } = await harness(t)
  await grant('view', { args: { command: 'gh repo view' } })
  const outcome = await ask('delete', { args: { command: 'gh repo delete --yes owner/repo' } }, async ids => {
    const card = manager.card(ids)
    assert.deepEqual(card.sessionAllow, { eligible: false, reason: 'destructive', scope: null })
    await assert.rejects(register(ids), { code: 'destructive' })
    return 'rejected'
  })
  assert.equal(outcome, 'rejected')
})

test('命令审批卡保留调用指定的工作目录，未指定时显示会话的当前目录', async t => {
  const { ask, manager, dir } = await harness(t)
  for (const toolName of ['bash', 'pwsh']) {
    await ask(toolName, { toolName, args: { command: 'npm test', workdir: 'ui' } }, ids => {
      const card = manager.card(ids)
      assert.equal(card.command, 'npm test')
      assert.equal(card.workdir, 'ui')
      assert.equal(card.resolvedWorkdir, join(dir, 'ui'))
      return 'rejected'
    })
  }
  await ask('default', { args: { command: 'npm test' } }, ids => {
    assert.equal(manager.card(ids).workdir, dir)
    return 'rejected'
  })
})

test('审批卡按工具解析实际目录，无需授予会话许可', async t => {
  const { ask, manager, dir, register } = await harness(t)
  const project = join(dir, 'project')
  await mkdir(join(project, 'sub'), { recursive: true })
  await symlink(join(project, 'sub'), join(dir, 'link'))
  for (const [toolName, expected, reason, extra] of [
    ['bash', project, null, {}],
    ['bash', project, 'elevated-command', { sandbox_permissions: 'danger-full-access', justification: 'Test' }],
    ['bash', project, 'review-denied', {}],
    ['bash', project, 'destructive', { command: 'git commit --amend' }],
    ['pwsh', dir, 'unsupported-call', {}],
  ]) {
    const args = { command: 'npm test', workdir: 'link/..', ...extra }
    const review = reason === 'review-denied' ? 'Auto review denied tool bash' : undefined
    await ask(reason ?? 'ordinary', { toolName, args, reason: review }, async ids => {
      const card = manager.card(ids)
      assert.equal(card.workdir, args.workdir)
      assert.equal(card.resolvedWorkdir, expected)
      if (reason) {
        assert.deepEqual(card.sessionAllow, { eligible: false, reason, scope: null })
        await assert.rejects(register(ids), { code: reason })
      } else {
        assert.equal(card.sessionAllow.scope.cwd, expected)
      }
      return 'rejected'
    })
  }
})

test('官方自动审核拒绝后，旧会话许可不能代答', async t => {
  const { grant, ask, manager, ctx } = await harness(t)
  await grant('seed', { args: { command: 'git status' } })
  ctx.get = name => name === 'permissionPresets' ? { current: () => 'auto' } : undefined

  let reachedHuman = false
  const outcome = await ask('review-denied', {
    args: { command: 'git status' },
    reason: 'Auto review denied tool bash: command requires a person',
  }, async ids => {
    reachedHuman = true
    const card = await manager.card(ids)
    assert.equal(card.sessionAllow.eligible, false)
    assert.equal(card.sessionAllow.reason, 'review-denied')
    return 'rejected'
  })

  assert.equal(outcome, 'rejected')
  assert.equal(reachedHuman, true)
})

test('开启审批说明仍保留宿主传入的自动审查拒绝理由和本地化标题', async t => {
  const { ask, manager } = await harness(t)
  const reason = 'Auto review denied tool "bash": unclear target'
  const displayReason = { en: 'Review denied: unclear target', zh: '自动审查已拒绝：目标不明确' }
  const args = { command: 'git status', description: '查看项目状态' }
  for (const title of [displayReason, undefined]) {
    await ask('review', { args, reason, displayReason: title }, ids => {
      for (const level of ['off', 'brief', 'detailed']) {
        const card = manager.card(ids, level)
        assert.deepEqual(card.title, title ?? reason)
        assert.equal(card.explanation?.description, level === 'off' ? undefined : args.description)
      }
      return 'rejected'
    })
  }
})

test('重启时丢弃旧的宽前缀，保留同桶的有效范围，空桶不占名额', async t => {
  const { dir, grant, sessionStore, manager } = await harness(t)
  await grant('status', { args: { command: 'git status' } })
  await grant('exact', { args: { command: 'node app.js' } })
  const state = await sessionStore.read()
  await manager.dispose()
  const [bucket] = state.buckets
  const [valid, exact] = bucket.entries
  const old = (id, prefix) => ({
    id, createdAt: valid.createdAt,
    scope: { ...valid.scope, target: { kind: 'subcommand', prefix } },
  })
  bucket.entries.push(old('toolchain', ['cargo', '+stable']), old('repo', ['gh', 'repo']))
  bucket.entries.push({
    id: 'quoted-delete', createdAt: valid.createdAt,
    scope: { ...valid.scope, target: { kind: 'exact', command: 'gh repo delete "owner/repo"' } },
  })
  state.buckets.push({ sessionId: 'fork', entries: [{
    ...old('branch', ['git', 'branch']),
    source: { callId: 'old', approvalId: 'ask-old', fingerprint: 'a'.repeat(64), args: { command: 'git branch -a' } },
  }] })
  bucket.entries.push({
    ...old('unsafe-fetch', ['git', 'fetch']),
    source: {
      callId: 'old-fetch', approvalId: 'ask-old-fetch', fingerprint: 'b'.repeat(64),
      args: { command: 'git fetch --upload-pack=/tmp/helper' },
    },
  })
  const file = join(dir, 'sessions.json')
  await writeFile(file, JSON.stringify(state))
  const reopened = await harness(t, { dir, limits: { maxSessionAllows: 3, maxTotalAllows: 3 } })
  const list = await reopened.manager.sessions()
  assert.deepEqual(list.entries.map(e => e.id), [valid.id, exact.id])
  assert.equal(list.revision, state.revision)
  assert.equal(await reopened.ask('kept', { args: { command: 'git status --short' } }), 'allowed-once')
  assert.equal(await reopened.ask('old', { args: { command: 'gh repo view' } }), 'rejected')
  assert.equal(await reopened.ask('old-exact', { args: { command: 'cargo +stable' } }), 'rejected')
  await reopened.grant('new', { args: { command: 'gh repo view' } })
  await reopened.sessionStore.dispose()
  const saved = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(saved.buckets.map(b => b.sessionId), ['s'])
  assert.deepEqual(saved.buckets[0].entries.map(e => e.scope.target), [
    valid.scope.target, exact.scope.target, { kind: 'subcommand', prefix: ['gh', 'repo', 'view'], safeArgs: [] },
  ])
})

for (const [command, sameScope, other] of [
  ['git fetch', 'git fetch', 'git fetch --upload-pack=/tmp/helper'],
  ['git status', 'git status --short', 'git status --output=/tmp/result'],
  ['npm run build', 'npm run build', 'npm run publish'],
  ['pnpm test', 'pnpm test', 'pnpm test --run'],
  ['yarn test', 'yarn test', 'yarn test --watch'],
  ['cargo check', 'cargo check --quiet', 'cargo build'],
  ['go test', 'go test -v', 'go vet'],
  ['gh pr view', 'gh pr view', 'gh pr diff'],
]) {
  test('登记 ' + command + ' 后只在新命令落入同一安全范围时代答', async t => {
    const { grant, ask } = await harness(t)
    await grant('first', { args: { command } })
    assert.equal(await ask('same', { args: { command: sameScope } }), 'allowed-once')
    assert.equal(await ask('other', { args: { command: other } }), 'rejected')
  })
}

test('只有本人登记并收到同一审批的允许一次才保存，分支和迟到消息不能代答', async t => {
  const { manager, ask, agent, fork, decide, sessionStore, register, dir } = await harness(t)
  const outcome = await ask('a', {}, async ids => {
    assert.equal((await manager.card(ids)).sessionAllow.eligible, true)
    await register(ids)
    return 'allowed-once'
  })
  assert.equal(outcome, 'allowed-once')
  assert.deepEqual((await sessionStore.read()).buckets, [])
  decide(fork, 'ask-a', outcome)
  decide(agent, 'other', outcome)
  assert.deepEqual((await sessionStore.read()).buckets, [])
  await assert.rejects(async () => register({ sessionId: 's', callId: 'a', approvalId: 'ask-a' }), { code: 'request-ended' })
  decide(agent, 'ask-a', outcome)
  assert.equal(await ask('b', { args: { command: 'git status -sb' } }), 'allowed-once')
  assert.equal(await ask('c', { who: fork }), 'rejected')
  assert.equal(await ask('d', { args: { command: 'git status', sandbox_permissions: 'workspace-write' } }), 'rejected')
  assert.equal(await ask('e', { args: { command: 'git push -f' } }), 'rejected')
  await manager.dispose()
  const reopened = await harness(t, { dir })
  assert.equal(await reopened.ask('after-restart'), 'allowed-once')
  await reopened.manager.onDisposed(reopened.agent.session)
  assert.equal((await reopened.sessionStore.read()).buckets.length, 1)
  reopened.persisted.delete('s')
  const oldSession = reopened.agent.session
  reopened.agent.session = { ...oldSession }
  await reopened.manager.onDisposed(oldSession)
  assert.equal((await reopened.sessionStore.read()).buckets.length, 1)
  await reopened.manager.onDisposed(reopened.agent.session)
  assert.deepEqual((await reopened.sessionStore.read()).buckets, [])
})

test('工作区确认、删除写法和子智能体不由会话许可应答；登记必须对应本次审批', async t => {
  const { formatGuardPrompt } = await import('../lib/workspace-guard-copy.js')
  const { manager, ask, grant, register, agent } = await harness(t)
  await grant('a')
  const guard = formatGuardPrompt({ kind: 'workspace-root', folder: 'demo', workspace: true })
  for (const [callId, opt, code] of [
    ['a', { ...guard, repeat: true, id: 'guard' }, 'protected-target'],
    ['b', { args: { command: 'git push --force' } }, 'destructive'],
  ]) {
    const answer = await ask(callId, opt, async ids => {
      const card = await manager.card(ids)
      assert.equal(card.sessionAllow.reason, code)
      await assert.rejects(async () => register(ids), { code })
      return 'rejected'
    })
    assert.equal(answer, 'rejected')
  }
  assert.equal(await ask('c', { args: { command: 'node a' } }, async ids => {
    await assert.rejects(async () => register({ ...ids, approvalId: 'wrong' }), { code: 'request-changed' })
    return 'allowed-once'
  }), 'allowed-once')
  agent.session.header.origin = 'subagent'
  assert.equal(await ask('sub'), 'rejected')
  delete agent.session.header.origin
  agent.session.header.delegationDepth = 1
  assert.equal(await ask('delegated'), 'rejected')
})

test('请求取消、失败、登记后未获允许、没有意图、工具结束后迟到的决定都不保存', async t => {
  const { ask, agent, decide, register, sessionStore, event, post } = await harness(t)
  for (const outcome of ['cancelled', 'unavailable', 'rejected', 'allowed-once', 'ended', 'thrown']) {
    const request = ask(outcome, {}, async ids => {
      if (outcome !== 'allowed-once') await register(ids, { note: 'only here' })
      if (outcome === 'thrown') throw Error('answer failed')
      return outcome === 'ended' ? 'allowed-once' : outcome
    })
    if (outcome === 'thrown') await assert.rejects(request)
    else await request
    if (outcome === 'ended') event(agent, 'tool/result', { message: { source: { callId: outcome } } })
    decide(agent, 'ask-' + outcome, ['thrown', 'ended'].includes(outcome) ? 'allowed-once' : outcome)
    if (outcome !== 'rejected') assert.deepEqual(await post(outcome), { kind: 'accept' })
  }
  assert.deepEqual((await sessionStore.read()).buckets, [])
})

test('补充说明保留原文和其他上下文；允许、拒绝各送一次，错误、撤回与同名调用不串', async t => {
  const { ask, agent, fork, decide, register, post, event } = await harness(t, { limits: { maxNoteChars: 12 } })
  const downstream = { kind: 'accept', additionalContexts: [{ id: 'prior' }] }
  for (const [id, outcome] of [['ok', 'allowed-once'], ['no', 'rejected'], ['error', 'allowed-once'], ['end', 'allowed-once']]) {
    await ask(id, {}, async ids => {
      await assert.rejects(async () => register(ids, { note: 'x'.repeat(13) }), { code: 'note-limit' })
      await register(ids, { allowSession: false, note: '  ' + id + '\n' })
      return outcome
    })
    decide(agent, 'ask-' + id, outcome)
    assert.deepEqual(await post(id, {}, fork), { kind: 'accept' })
  }
  for (const id of ['no', 'ok']) {
    const result = await post(id, { isError: id === 'no' }, agent, () => downstream)
    assert.equal(result.additionalContexts.length, 2)
    const message = result.additionalContexts[1]
    assert.equal(message.role, 'user')
    assert.deepEqual(message.source, { kind: 'user' })
    assert.deepEqual(message.content, [{ type: 'text', text: '  ' + id + '\n' }])
    assert.equal(await post(id, {}, agent, () => downstream), downstream)
  }
  assert.deepEqual(await post('error', { isError: true }), { kind: 'accept' })
  event(agent, 'turn/end', {})
  assert.deepEqual(await post('end'), { kind: 'accept' })
})

test('匹配读取期间撤回请求或删除许可，均不能放行', async t => {
  let pause
  const { ask, grant, sessionStore } = await harness(t, { wrap: store => ({
    ...store, async read() {
      const state = await store.read()
      if (pause) {
        const current = pause
        pause = null
        current.ready.resolve(state)
        await current.resume.promise
      }
      return state
    },
  }) })
  await grant('a')
  for (const action of ['abort', 'delete']) {
    const gate = pause = { ready: Promise.withResolvers(), resume: Promise.withResolvers() }
    const controller = new AbortController()
    const answer = ask(action, { controller })
    const { buckets, revision } = await gate.ready.promise
    if (action === 'abort') controller.abort()
    else await sessionStore.remove(revision, 's', buckets[0].entries[0].id)
    gate.resume.resolve()
    assert.equal(await answer, action === 'abort' ? 'cancelled' : 'rejected')
  }
})

test('同名远程调用不沿用本地许可；嵌套调用按 subCallId 关联并在结束时清掉', async t => {
  const { agent, manager, decide, event, register, post, ask } = await harness(t)
  const args = { command: 'node hello' }
  const callId = 'root:ptc:1'
  event(agent, 'tool/ptc-dispatch-start', { subCallId: callId, name: 'bash', arguments: args })
  manager.observeExecution({ callId, agent, name: 'bash', arguments: args })
  const outcome = await ask(callId, { repeat: true }, async ids => {
    await register(ids, { note: 'nested' })
    return 'allowed-once'
  })
  decide(agent, 'ask-' + callId, outcome)
  assert.equal(await ask('local', { args }), 'allowed-once')
  event(agent, 'tool/ptc-dispatch', { subCallId: callId })
  assert.deepEqual(await post(callId), { kind: 'accept' })
  event(agent, 'tool/call', { callId: 'remote', name: 'bash', arguments: JSON.stringify(args) })
  manager.observeExecution({ callId: 'remote', agent, name: 'bash', host: { id: 'remote' } })
  assert.equal(await ask('remote', { repeat: true }), 'rejected')
})

test('同一 callId 的第二张卡不能沿用第一张的意图，已登记的权限不扩大', async t => {
  const { manager, ask, register, agent, decide, sessionStore, post } = await harness(t)
  const args = { command: 'git status', sandbox_permissions: 'workspace-write', justification: 'why' }
  await ask('same', { args, id: 'first' }, async ids => {
    await register(ids, { note: 'discard' })
    return 'allowed-once'
  })
  await ask('same', { repeat: true, id: 'second' }, ids => {
    const card = manager.card(ids)
    assert.equal(card.intentRegistered, false)
    assert.equal(card.intentSeq, 0)
    return 'allowed-once'
  })
  decide(agent, 'first', 'allowed-once')
  decide(agent, 'second', 'allowed-once')
  assert.deepEqual((await sessionStore.read()).buckets, [])
  assert.deepEqual(await post('same'), { kind: 'accept' })
  await ask('allow', { args }, async ids => {
    await register(ids)
    return 'allowed-once'
  })
  decide(agent, 'ask-allow', 'allowed-once')
  assert.equal(await ask('equal', { args: { ...args, justification: 'changed' } }), 'allowed-once')
  assert.equal(await ask('wider', { args: { ...args, sandbox_permissions: 'danger-full-access' } }), 'rejected')
})

test('说明默认无提示词；切换程度后持久化，关闭后恢复空串，详细格式支持两种语言', async () => {
  const { createApprovalExplanations } = await import('../lib/approval-explanation.js')
  const dir = await workspace()
  const settings = createApprovalExplanations(dir)
  assert.equal(settings.read().level, 'off')
  assert.equal(settings.prompt(), '')
  settings.write({ level: 'brief' })
  assert.match(settings.prompt(), /description.*justification/)
  assert.doesNotMatch(settings.prompt(), /拒绝以后：/)
  settings.write({ level: 'detailed', locale: 'en' })
  assert.match(settings.prompt(), /Reason:.*Changes:.*Undo:.*If rejected:/s)
  const reopened = createApprovalExplanations(dir)
  assert.equal(reopened.prompt(), settings.prompt())
  reopened.write({ level: 'detailed', locale: 'zh' })
  assert.match(reopened.prompt(), /原因：.*改动范围：.*能否撤销：.*拒绝以后：/s)
  assert.throws(() => reopened.write({ level: 'other' }), { code: 'invalid-input' })
  reopened.write({ level: 'off' })
  assert.equal(reopened.prompt(), '')
})

test('说明只按固定四行拆分；缺行、乱序、附加内容都完整保留为原因', async () => {
  const { explanationFields } = await import('../lib/approval-explanation.js')
  const en = 'Reason: a\r\nChanges: b\r\nUndo: c\r\nIf rejected: d'
  const zh = '原因：a\n改动范围：b\n能否撤销：c\n拒绝以后：d'
  for (const justification of [en, zh]) {
    const fields = explanationFields('detailed', { description: 'title', justification })
    assert.deepEqual(fields, { description: 'title', reason: 'a', changes: 'b', undo: 'c', ifRejected: 'd' })
  }
  for (const justification of ['reason only', en + '\nmore', '原因：a\n能否撤销：c\n改动范围：b\n拒绝以后：d', '原因：a\n改动范围：b\n能否撤销：c']) {
    assert.deepEqual(explanationFields('detailed', { justification }), { description: null, reason: justification })
  }
  assert.equal(explanationFields('off', { description: 'title', justification: en }), null)
})

test('卡片在关闭时沿用官方标题，始终给出命令全文与独立保护事实，模型文字不参与判断', async t => {
  const { formatGuardPrompt } = await import('../lib/workspace-guard-copy.js')
  const { manager, ask } = await harness(t)
  const guard = formatGuardPrompt({ kind: 'unverified', folder: '项目', workspace: true })
  const args = { command: 'rm -r dir', description: 'preview', justification: 'unrelated' }
  await ask('facts', { ...guard, args }, async ids => {
    const card = await manager.card(ids)
    assert.deepEqual(card.title, guard.displayReason)
    assert.equal(card.command, args.command)
    assert.equal(card.explanation, null)
    assert.deepEqual(card.guard, { kind: 'protected' })
    assert.equal(card.sessionAllow.reason, 'protected-target')
    return 'rejected'
  })
  await ask('brief', { args: { ...args, command: 'git status' }, reason: 'official' }, async ids => {
    const card = await manager.card(ids, 'brief')
    assert.equal(card.explanation.description, 'preview')
    assert.equal(card.explanation.reason, 'unrelated')
    assert.equal(card.sessionAllow.eligible, true)
    return 'rejected'
  })
})

test('文件卡片按实际参数计算增删行；多文件补丁保留各项，拒绝删除补丁的会话登记', async t => {
  const { manager, ask, dir, grant } = await harness(t)
  await writeFile(join(dir, 'a'), 'example')
  const args = { file_path: 'a', old_string: 'x\ny\n', new_string: 'z' }
  await ask('edit', { toolName: 'edit', args }, async ids => {
    const card = await manager.card(ids)
    assert.deepEqual(card.files, [{ path: 'a', operation: 'edit', added: 1, removed: 2, perMatch: false }])
    assert.equal(card.sessionAllow.eligible, true)
    return 'rejected'
  })
  await grant('edit1', { toolName: 'edit', args })
  assert.equal(await ask('edit2', { toolName: 'edit', args: { ...args, new_string: 'new' } }), 'allowed-once')
  assert.equal(await ask('write', { toolName: 'write', args: { file_path: 'a', content: 'text' } }), 'rejected')
  const input = '*** Begin Patch\n*** Update File: a\n@@\n-old\n+new\n+more\n*** Delete File: b\n*** End Patch'
  await ask('patch', { toolName: 'apply_patch', args: { input } }, async ids => {
    const card = await manager.card(ids)
    assert.equal(card.sessionAllow.reason, 'destructive')
    assert.deepEqual(card.files, [
      { path: 'a', operation: 'edit', added: 2, removed: 1 },
      { path: 'b', operation: 'delete', added: null, removed: null },
    ])
    return 'rejected'
  })
})

test('审批卡按补丁操作统计行数，移动与正文中的文件头不改变增删归属', async t => {
  const { manager, ask } = await harness(t)
  const input = [
    "<<'EOF'", '*** Begin Patch', '  *** Add File: a', '+one', '+two',
    '\t*** Update File: b', '*** Move to: c', '@@', ' *** Delete File: d',
    '-old', '+new', '+more', '*** End Patch', 'EOF',
  ].join('\r\n')
  await ask('move', { toolName: 'apply_patch', args: { input } }, ids => {
    const card = manager.card(ids)
    assert.deepEqual(card.files, [
      { path: 'a', operation: 'add', added: 2, removed: 0 },
      { path: 'b', operation: 'edit', added: 2, removed: 1 },
      { path: 'c', operation: 'move', added: null, removed: null },
    ])
    assert.equal(card.sessionAllow.reason, 'unsupported-call')
    return 'rejected'
  })
})

test('审计文件写满后仍可转存永久规则，移除会话许可后仍能自动允许', async t => {
  const { manager, dir, ask, grant, agent, decide, store } = await harness(t, { limits: { maxAuditBytes: 2048 } })
  const audit = join(dir, 'approval-rules-audit.jsonl')
  const args = { command: '/bin/echo hello' }
  await grant('a', { args })
  const { entries, revision, ruleRevision } = await manager.sessions('s')
  const target = { sessionId: 's', id: entries[0].id, revision }
  await writeFile(audit, 'x'.repeat(2048))
  assert.equal((await manager.promote({ ...target, ruleRevision, options: [] })).saved, true)
  assert.equal(JSON.parse(await readFile(audit, 'utf8')).kind, 'create-request')
  await manager.forget(target)
  await writeFile(audit, 'y'.repeat(2048))
  assert.equal(await ask('b', { args }), 'allowed-once')
  decide(agent, 'ask-b', 'allowed-once')
  await store.dispose()
  assert.equal((await manager.list()).matches, 1)
  assert.equal(await readFile(audit + '.1', 'utf8'), 'y'.repeat(2048))
  const events = (await readFile(audit, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line).kind)
  assert.deepEqual(events, ['match-attempt', 'automatic-result'])
})

test('把会话许可保存为规则要重验原命令和选项，已保存的规则优先于会话许可', async t => {
  const { manager, ctx, agent, ask, grant, decide, event, store } = await harness(t)
  const args = { command: '/bin/echo hello', description: 'test' }
  await grant('a', { args })
  event(agent, 'tool/result', { message: { source: { callId: 'a' } } })
  const list = await manager.sessions('s')
  assert.equal(list.entries.length, 1)
  assert.deepEqual((await manager.sessions('fork')).entries, [])
  const [entry] = list.entries
  assert.equal(entry.sessionId, 's')
  assert.equal(entry.proposal.command, args.command)
  assert.deepEqual(entry.proposal.pattern.fixed, ['hello'])
  assert.equal('source' in entry, false)
  const body = { id: entry.id, sessionId: 's', revision: list.revision, ruleRevision: list.ruleRevision, options: [] }
  await assert.rejects(manager.promote({ ...body, options: ['--short'] }), { code: 'invalid-options' })
  const original = ctx.subprocess.resolveExecutable
  ctx.subprocess.resolveExecutable = async cmd => cmd === 'bash' ? '/bin/bash' : '/bin/cat'
  await assert.rejects(manager.promote(body), { code: 'source-changed' })
  ctx.subprocess.resolveExecutable = original
  assert.equal((await store.read()).rules.length, 0)
  assert.equal((await manager.promote(body)).saved, true)
  await assert.rejects(manager.promote(body), { code: 'state-changed' })
  assert.equal(await ask('b', { args }), 'allowed-once')
  decide(agent, 'ask-b', 'allowed-once')
  assert.equal((await manager.list()).matches, 1)
  assert.equal((await manager.forget(body)).removed, true)
  assert.deepEqual((await manager.sessions()).entries, [])
  await assert.rejects(manager.promote({ ...body, ruleRevision: 1 }), { code: 'state-changed' })
  assert.equal(await ask('c', { args }), 'allowed-once')
})

test('解释器、放宽权限的命令、已撤销或会话已释放的许可都不能绕过审批规则校验', async t => {
  const { manager, grant, ctx } = await harness(t)
  await grant('script', { args: { command: 'node script' } })
  await grant('escalated', { args: { command: '/bin/echo hi', sandbox_permissions: 'workspace-write', justification: 'test' } })
  const state = await manager.sessions()
  for (const entry of state.entries) {
    assert.equal(entry.proposal, null)
    await assert.rejects(manager.promote({ id: entry.id, sessionId: entry.sessionId, revision: state.revision, ruleRevision: 0, options: [] }), { code: 'unsupported-call' })
  }
  await grant('ok', { args: { command: '/bin/echo hello' } })
  ctx.agents.get = () => undefined
  const { revision, entries } = await manager.sessions()
  const last = entries.at(-1)
  assert.equal(last.promotionIssue, 'session-inactive')
  await assert.rejects(manager.promote({ id: last.id, sessionId: 's', revision, ruleRevision: 0, options: [] }), { code: 'session-inactive' })
})

test('最后一次读取许可期间工作目录或有效权限变了，交回人工', async t => {
  let afterRead, reads = 0
  const { ask, grant, ctx, dir } = await harness(t, { wrap: store => ({
    ...store, async read() {
      const current = await store.read()
      if (afterRead && ++reads === 2) afterRead()
      return current
    },
  }) })
  await grant('first')
  await mkdir(join(dir, 'sub'))
  afterRead = () => { ctx.workingDirectory.get = () => join(dir, 'sub') }
  assert.equal(await ask('cwd'), 'rejected')
  ctx.workingDirectory.get = () => dir
  reads = 0
  afterRead = () => { ctx.sandboxPolicy.resolve = () => ({ mode: 'workspace-write', workspaceRoot: dir }) }
  assert.equal(await ask('permissions'), 'rejected')
})

test('记录和执行参数不一致时不代答，常见带目录选项的删除命令只允许一次', async t => {
  const { ask, grant, manager, agent, event } = await harness(t)
  await grant('first')
  event(agent, 'tool/call', { callId: 'mismatch', name: 'bash', arguments: JSON.stringify({ command: 'git status' }) })
  manager.observeExecution({ callId: 'mismatch', agent, name: 'bash', arguments: { command: 'git push --force' } })
  assert.equal(await ask('mismatch', { repeat: true }), 'rejected')
  for (const command of ['git -C sub clean -fd', 'git -c a=b reset --hard', 'git push --prune origin', 'sudo rm file']) {
    await ask(command, { args: { command } }, async ids => {
      assert.equal((await manager.card(ids)).sessionAllow.reason, 'destructive', command)
      return 'rejected'
    })
  }
})

test('卡片只计本会话还在等人应答的其他审批；登记期间变更范围须重新核对', async t => {
  const { ask, manager, fork, ctx, register } = await harness(t)
  await ask('other', { who: fork }, async () => ask('a', {}, async first => {
    assert.equal((await manager.card(first)).otherPending, 0)
    await ask('b', {}, async second => {
      assert.equal((await manager.card(second)).otherPending, 1)
      return 'rejected'
    })
    assert.equal((await manager.card(first)).otherPending, 0)
    ctx.sandboxPolicy.resolve = () => ({ mode: 'workspace-write' })
    await assert.rejects(async () => register(first), { code: 'source-changed' })
    return 'allowed-once'
  }))
})

test('多文件补丁只匹配同一组真实路径和操作，换掉一项需要确认', async t => {
  const { ask, grant, dir } = await harness(t)
  for (const file of ['a', 'b', 'c']) await writeFile(join(dir, file), 'old')
  const patch = (last, text) => ({
    toolName: 'apply_patch',
    args: { input: '*** Begin Patch\n*** Update File: a\n@@\n-old\n+new\n*** Update File: ' + last + '\n@@\n-old\n+' + text + '\n*** End Patch' },
  })
  await grant('first', patch('b', 'new'))
  assert.equal(await ask('next', patch('b', 'newer')), 'allowed-once')
  assert.equal(await ask('other', patch('c', 'new')), 'rejected')
})

test('慢登记不覆盖后一次的允许一次，撤回登记和不一致的决定不交付说明', async t => {
  const { manager, ask, agent, event, decide, register, post, sessionStore } = await harness(t)
  await ask('retry', {}, async ids => {
    const slow = register(ids, { note: 'stale' })
    const checking = manager.card(ids)
    await register(ids, { allowSession: false, note: 'latest' })
    await assert.rejects(slow, { code: 'request-changed' })
    assert.equal(checking.intentRegistered, true)
    assert.equal(checking.intentSeq, 1)
    return 'allowed-once'
  })
  decide(agent, 'ask-retry', 'allowed-once')
  assert.equal((await post('retry')).additionalContexts[0].content[0].text, 'latest')
  await ask('aborted', {}, async ids => {
    const controller = new AbortController()
    const request = manager.intent({ ...ids, intentSeq: 1, allowSession: true, note: 'abort' }, controller.signal)
    controller.abort()
    await assert.rejects(request, { code: 'request-ended' })
    return 'allowed-once'
  })
  decide(agent, 'ask-aborted', 'allowed-once')
  assert.deepEqual(await post('aborted'), { kind: 'accept' })
  await ask('wrong', {}, async ids => {
    await register(ids, { note: 'other' })
    return 'allowed-once'
  })
  event(agent, 'approval/decided', { id: 'ask-wrong', callId: 'different', outcome: 'allowed-once' })
  assert.deepEqual(await post('wrong'), { kind: 'accept' })
  assert.deepEqual((await sessionStore.read()).buckets, [])
})

test('按发出顺序处理登记，倒序到达或重复的请求不能修改后一次的选择和说明', async t => {
  const { manager, ask, agent, decide, post, sessionStore } = await harness(t)
  for (const allowSession of [false, true]) {
    const callId = allowSession ? 'session' : 'once'
    await ask(callId, {}, async ids => {
      const earlier = { ...ids, intentSeq: 1, allowSession: !allowSession, note: 'stale' }
      const later = { ...ids, intentSeq: 2, allowSession, note: 'latest' }
      await manager.intent(later)
      await assert.rejects(manager.intent(earlier), { code: 'request-changed' })
      await assert.rejects(manager.intent({ ...earlier, intentSeq: 2 }), { code: 'request-changed' })
      assert.equal(manager.card(ids).intentSeq, 2)
      return 'allowed-once'
    })
    decide(agent, 'ask-' + callId, 'allowed-once')
    assert.equal((await post(callId)).additionalContexts[0].content[0].text, 'latest')
    assert.equal((await sessionStore.read()).buckets.length, allowSession ? 1 : 0)
  }
})

test('覆盖登记失败也不恢复旧意图，迟到的旧请求不能重新写入', async t => {
  const { manager, ask, agent, decide, post, sessionStore } = await harness(t, { limits: { maxNoteChars: 5 } })
  await ask('failed', {}, async ids => {
    const initial = { ...ids, intentSeq: 1, allowSession: true, note: 'stale' }
    await manager.intent(initial)
    await assert.rejects(manager.intent({ ...ids, intentSeq: 3, allowSession: false, note: 'too long' }), { code: 'note-limit' })
    await assert.rejects(manager.intent({ ...initial, intentSeq: 2 }), { code: 'request-changed' })
    assert.equal(manager.card(ids).intentSeq, 3)
    return 'allowed-once'
  })
  decide(agent, 'ask-failed', 'allowed-once')
  assert.deepEqual(await post('failed'), { kind: 'accept' })
  assert.deepEqual((await sessionStore.read()).buckets, [])
})
