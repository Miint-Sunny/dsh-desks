import test from 'node:test'
import assert from 'node:assert/strict'
import { loadClient } from './react-harness.mjs'

const CLIENT = new URL('../lib/client.js', import.meta.url)

test('问答记录的中英文说明都指向官方面板回答和对话记录', () => {
  const client = loadClient(CLIENT)
  const zh = client.get('ASK_ZH')
  const en = client.get('ASK_EN')
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
  assert.match(zh['ask.row.summary'], /官方面板中回答/)
  assert.match(zh['ask.row.summary'], /保留问题和答案/)
  assert.match(en['ask.row.summary'], /DSH’s panel/)
  assert.match(en['ask.row.summary'], /keeps the questions and answers/)
  assert.equal(zh['ask.status.waitingAnswer'], '等待回答')
})
