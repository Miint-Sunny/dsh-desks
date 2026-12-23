import test from 'node:test'
import assert from 'node:assert/strict'
import {
  armDecision,
  classifyFailure,
  fireDecision,
  officialLine,
  resumeDecision,
  selectRegion,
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

test('官方线按官方公式算', () => {
  assert.equal(officialLine({ window: 1_000_000, output: 384_000, thresholdRatio: 0.8, headroomTokens: 65_536 }), 550_464)
  assert.equal(officialLine({ window: 1_000_000, output: 256_000, thresholdRatio: 0.8, headroomTokens: 65_536 }), 678_464)
  assert.equal(officialLine({ window: 1_000_000, output: null, thresholdRatio: 0.8, headroomTokens: 65_536 }), null)
  assert.equal(officialLine({ window: null, output: 256_000, thresholdRatio: 0.8, headroomTokens: 65_536 }), null)
})

const nodes = [
  { seq: 0, tokens: 100 },
  { seq: 1, tokens: 500 },
  { seq: 2, tokens: 500 },
  { seq: 3, tokens: 500 },
  { seq: 4, tokens: 500 },
]

test('选范围：留够尾部，不碰开头的系统提示词', () => {
  const region = selectRegion({ nodes, firstIndex: 1, retain: 900, balancedBefore: () => true })
  assert.deepEqual(region, { start: 1, end: 2 })
})

test('选范围：切点不拆工具调用，往前退', () => {
  const region = selectRegion({ nodes, firstIndex: 1, retain: 900, balancedBefore: seq => seq !== 3 })
  assert.deepEqual(region, { start: 1, end: 1 })
})

test('选范围：压不出东西时返回 null', () => {
  assert.equal(selectRegion({ nodes, firstIndex: 1, retain: 5_000, balancedBefore: () => true }), null)
  assert.equal(selectRegion({ nodes, firstIndex: 1, retain: 900, balancedBefore: () => false }), null)
  assert.equal(selectRegion({ nodes: [], firstIndex: 0, retain: 0, balancedBefore: () => true }), null)
})

test('429 和过载算限流，要冷却；其它失败不算', () => {
  assert.equal(classifyFailure({ status: 429 }), 'rate')
  assert.equal(classifyFailure(new Error('the cell is at capacity')), 'rate')
  assert.equal(classifyFailure(new Error('HTTP 429 Too Many Requests')), 'rate')
  assert.equal(classifyFailure(new Error('model overloaded')), 'rate')
  assert.equal(classifyFailure(new Error('stream idle timeout after 300000ms')), 'other')
  assert.equal(classifyFailure(undefined), 'other')
})
