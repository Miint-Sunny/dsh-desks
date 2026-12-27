import test from 'node:test'
import assert from 'node:assert/strict'
import {
  armDecision,
  classifyFailure,
  defaultPolicy,
  fireDecision,
  officialQuote,
  officialSpace,
  resumeDecision,
} from '../lib/compaction-policy.js'

const armBase = { allowed: true, root: true, status: 'idle', turnKind: 'completed', idle: 300_000, used: 350_000 }
const arm = patch => armDecision({ ...armBase, ...patch })

test('一轮正常结束、超过阈值时开定时器', () => {
  assert.deepEqual(arm({}), { arm: true, reason: 'armed' })
})

test('预设不在名单不压', () => {
  assert.deepEqual(arm({ allowed: false }), { arm: false, reason: 'excluded' })
})

test('子代理不压', () => {
  assert.deepEqual(arm({ root: false }), { arm: false, reason: 'subagent' })
})

test('空闲压缩关闭时不开定时器，这是默认', () => {
  assert.deepEqual(arm({ idle: null }), { arm: false, reason: 'off' })
})

test('闲时压缩按自己的阈值判断', () => {
  assert.deepEqual(arm({ idle: 300_000 }), { arm: true, reason: 'armed' })
  assert.deepEqual(arm({ idle: 400_000, used: 399_999 }), { arm: false, reason: 'below' })
})

test('运行中、等审批、等回答都是 running，不开定时器', () => {
  assert.deepEqual(arm({ status: 'running' }), { arm: false, reason: 'running' })
})

test('上一轮出错或被停止，不开定时器', () => {
  for (const turnKind of ['failed', 'cancelled', 'error', null]) assert.deepEqual(arm({ turnKind }), { arm: false, reason: 'turn-failed' })
})

test('没到阈值不开定时器，刚好到阈值算到了', () => {
  assert.deepEqual(arm({ used: 299_999 }), { arm: false, reason: 'below' })
  assert.deepEqual(arm({ used: 300_000 }), { arm: true, reason: 'armed' })
})

test('用量未知不开定时器', () => {
  assert.deepEqual(arm({ used: null }), { arm: false, reason: 'below' })
})

const NOW = 1_000_000_000
const fireBase = { status: 'idle', inbox: 0, activity: [], now: NOW, dueAt: NOW, lateMs: 300_000, cooldownUntil: 0, busy: false, idle: 300_000, used: 350_000, compactable: 200_000, minCompactable: 20_000 }
const fire = patch => fireDecision({ ...fireBase, ...patch })

test('到点、空闲、够大时压缩', () => {
  assert.deepEqual(fire({}), { go: true, reason: 'go' })
})

test('到点时又在跑或有待处理消息，不压', () => {
  assert.deepEqual(fire({ status: 'running' }), { go: false, reason: 'running' })
  assert.deepEqual(fire({ inbox: 1 }), { go: false, reason: 'inbox' })
})

test('后台任务、子代理在跑算不空闲，只排着的自动化任务不算', () => {
  assert.deepEqual(fire({ activity: [{ kind: 'job' }] }), { go: false, reason: 'activity' })
  assert.deepEqual(fire({ activity: [{ kind: 'subagent' }] }), { go: false, reason: 'activity' })
  assert.deepEqual(fire({ activity: [{ kind: 'turn' }] }), { go: false, reason: 'activity' })
  assert.deepEqual(fire({ activity: [{ kind: 'schedule' }] }), { go: true, reason: 'go' })
})

test('电脑休眠过、定时器醒来晚了，不压不补', () => {
  assert.deepEqual(fire({ now: NOW + 300_001 }), { go: false, reason: 'slept' })
  assert.deepEqual(fire({ now: NOW + 300_000 }), { go: true, reason: 'go' })
})

test('429 冷却期内不压', () => {
  assert.deepEqual(fire({ cooldownUntil: NOW + 1 }), { go: false, reason: 'cooldown' })
  assert.deepEqual(fire({ cooldownUntil: NOW }), { go: true, reason: 'go' })
})

test('别的会话正在压时排队，不算放弃', () => {
  assert.deepEqual(fire({ busy: true }), { go: false, reason: 'queue', wait: true })
})

test('量过之后低于阈值不压，可压缩部分太少也不压', () => {
  assert.deepEqual(fire({ used: 299_000 }), { go: false, reason: 'below' })
  assert.deepEqual(fire({ compactable: 19_999 }), { go: false, reason: 'small' })
  assert.deepEqual(fire({ compactable: 20_000 }), { go: true, reason: 'go' })
})

test('App 重启后：没到点的接着等，超过的不压', () => {
  const minute = 60_000
  assert.deepEqual(resumeDecision({ endedAt: NOW - 10 * minute, now: NOW, idleMinutes: 30, lateMs: 5 * minute }), { action: 'wait', dueAt: NOW + 20 * minute })
  assert.deepEqual(resumeDecision({ endedAt: NOW - 31 * minute, now: NOW, idleMinutes: 30, lateMs: 5 * minute }), { action: 'fire', dueAt: NOW - minute })
  assert.deepEqual(resumeDecision({ endedAt: NOW - 36 * minute, now: NOW, idleMinutes: 30, lateMs: 5 * minute }), { action: 'stale' })
})

test('DSH 0.3 的官方线：先扣输出上限，再扣余量', () => {
  const space = (window, output, options) => officialSpace({ window, output, policy: { thresholdRatio: 0.8, headroomTokens: 65_536 }, ...options })
  assert.deepEqual(space(1_000_000, 384_000), { line: 550_464, reserve: 384_000, headroom: 65_536 })
  assert.equal(space(1_000_000, 256_000).line, 678_464)
  assert.equal(space(1_000_000, null).line, null)
  assert.deepEqual(space(null, 256_000), { line: null, reserve: 256_000, headroom: 65_536 })
  assert.deepEqual(space(1_000_000, 256_000, { applies: false }), { line: null, reserve: 256_000, headroom: 65_536 })
})

test('DSH 0.4 的官方线：不扣输出上限，线上方都是余量；摘要的输出空间不够时官方不自动压缩', () => {
  const policy = { thresholdRatio: 0.9, headroomTokens: 32_768, maxTokens: 65_536, minSummaryTokens: 16_384, summarizationProvider: '' }
  const space = (window, options) => officialSpace({ window, output: 256_000, policy, ...options })
  const none = { line: null, reserve: 0, headroom: null }
  // 官方升级指南里 DeepSeek 默认路由的数：窗口 1,048,576，在 943,718 处压缩。
  assert.deepEqual(space(1_048_576), { line: 943_718, reserve: 0, headroom: 104_858 })
  assert.deepEqual(space(1_048_576, { output: null }), { line: 943_718, reserve: 0, headroom: 104_858 }, '输出上限未知也算得出')
  assert.equal(space(200_000).line, 167_232, '窗口较小时由余量决定')
  assert.deepEqual([null, 32_768].map(window => space(window)), [none, none])
  assert.deepEqual(space(1_048_576, { applies: false }), none)
  // 指南第 2 条：余量低于 21846 时留给摘要的输出不够；另指定摘要模型时官方不检查。
  assert.deepEqual(space(200_000, { policy: { ...policy, headroomTokens: 21_844 } }), none)
  assert.equal(space(200_000, { policy: { ...policy, headroomTokens: 21_846 } }).line, 178_154)
  assert.equal(space(200_000, { policy: { ...policy, headroomTokens: 4096, summarizationProvider: 'p' } }).line, 180_000)
})

test('默认策略按 DSH 版本取', () => {
  for (const version of ['0.3.0-rc.1', '0.3.0-rc.5', '0.3.2']) assert.equal(defaultPolicy(version).thresholdRatio, 0.8, version)
  for (const version of ['0.4.0-alpha.1', '0.4.0-rc.1', '0.5.0', '1.3.0']) assert.equal(defaultPolicy(version).thresholdRatio, 0.9, version)
  assert.equal(officialSpace({ window: 1_048_576, output: 256_000, policy: defaultPolicy('0.4.0-rc.1') }).line, 943_718)
  assert.equal(officialSpace({ window: 1_048_576, output: 256_000, policy: defaultPolicy('0.3.0-rc.5') }).line, 727_040)
})

test('压缩后留下的对话原文：0.4 取窗口的 16% 和 32,768 中较小的；0.3、另存末尾消息和窗口未知时没有', () => {
  const policy = defaultPolicy('0.4.0-rc.1')
  assert.deepEqual([1_048_576, 128_000, null].map(window => officialQuote({ window, policy })), [32_768, 20_480, 0])
  assert.equal(officialQuote({ window: 1_048_576, policy: { ...policy, retainTail: true } }), 0)
  assert.equal(officialQuote({ window: 1_048_576, policy: defaultPolicy('0.3.0-rc.5') }), 0)
})

test('429 和过载算限流，要冷却；其它失败不算', () => {
  assert.equal(classifyFailure({ status: 429 }), 'rate')
  assert.equal(classifyFailure(new Error('the cell is at capacity')), 'rate')
  assert.equal(classifyFailure(new Error('HTTP 429 Too Many Requests')), 'rate')
  assert.equal(classifyFailure(new Error('model overloaded')), 'rate')
  assert.equal(classifyFailure(new Error('stream idle timeout after 300000ms')), 'other')
  assert.equal(classifyFailure(undefined), 'other')
})

test('压缩失败从底层模型错误识别限流，普通摘要失败不冷却', () => {
  const wrapped = failure => new Error('manual compaction could not produce a smaller summary', {
    cause: Object.assign(new Error(failure.message), { failure }),
  })
  assert.equal(classifyFailure(wrapped({ code: 'PI_AI_ERROR', status: 429, message: 'busy' })), 'rate')
  assert.equal(classifyFailure(wrapped({ code: 'RATE_LIMIT', message: 'busy' })), 'rate')
  assert.equal(classifyFailure(wrapped({ code: 'PI_AI_ERROR', message: 'overloaded' })), 'rate')
  assert.equal(classifyFailure(wrapped({ code: 'AUTH', status: 401, message: 'invalid key' })), 'other')
})
