import { test } from 'node:test'
import assert from 'node:assert/strict'
import { delegatedSession, subagentSession } from '../lib/session-scope.js'

test('delegatedSession: child and side origins count, rewind and historical parent ids do not', () => {
  for (const origin of ['subagent', 'side']) {
    assert.equal(delegatedSession({ origin }), true, origin)
    assert.equal(delegatedSession({ origin, delegationDepth: 0 }), true, origin)
  }
  assert.equal(delegatedSession({ origin: 'rewind', parentSession: 'source' }), false)
  assert.equal(delegatedSession({ parentSession: 'historical-source' }), false)
  assert.equal(delegatedSession({ delegationDepth: 1 }), true)
  assert.equal(delegatedSession({ delegationDepth: 3 }), true)
})

test('delegatedSession: a header without either marker, or no session at all, is top-level', () => {
  assert.equal(delegatedSession({ delegationDepth: 0 }), false)
  assert.equal(delegatedSession({ cwd: '/tmp/project' }), false)
  assert.equal(delegatedSession({}), false)
  assert.equal(delegatedSession(undefined), false)
})

test('subagentSession: a side conversation is not a subagent, so it keeps the tools of its source', () => {
  assert.equal(subagentSession({ origin: 'side', parentSession: 'source', delegationDepth: 0 }), false)
  assert.equal(subagentSession({ origin: 'subagent' }), true)
  assert.equal(subagentSession({ delegationDepth: 1 }), true)
  assert.equal(subagentSession({ origin: 'rewind', parentSession: 'source' }), false)
  assert.equal(subagentSession(undefined), false)
})
