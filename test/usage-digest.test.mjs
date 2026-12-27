import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixtures/usage/events.mjs'
const mod = await import('../lib/usage-digest.js').catch(e => { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; return {} })
test('分叉的分叉只算自己四行用量，恢复 end-seed 不丢已发生请求', () => {
  assert.equal(typeof mod.digestSession, 'function')
  const d = mod.digestSession(fixture())
  assert.equal(d.rows.length, 4)
  assert.equal(d.rows.reduce((n,r)=>n+r.prompt+r.out,0), 154)
  assert.equal(d.rows.filter(r=>r.kind==='main').length,2)
  assert.equal(d.rows[0].kind,'attempt'); assert.equal(d.rows[0].prompt,0)
  assert.equal(d.rows[1].retries,1); assert.equal(d.rows[1].attempts,1)
  assert.equal(d.rows[3].m,'unknown-model')
  assert.equal(d.tools.length,1); assert.equal(d.tools[0].ms,1000)
  assert.equal(d.session.title,'测试 (2)')
  assert.equal(d.session.ws,'workspace')
  assert.equal(d.turnEnds[0].kind,'error'); assert.equal(d.turnEnds[1].kind,'aborted')
  assert.deepEqual(d.retryLog.map(x=>[x.why,x.status]), [['overloaded',429]])
  assert.equal(d.rows[3].comp.sys,0)
  assert.ok(d.rows[1].comp.sys>0)
  const json=JSON.stringify(d)
  for(const text of ['inherited','answer','no usage','not retained','synthetic']) assert.equal(json.includes(text),false)
  assert.equal(d.rows.some(r=>'c' in r || 'saved' in r),false)
})
test('无复制段的恢复标记不截断；继承边界不靠 end-seed 猜测', () => {
  assert.equal(typeof mod.digestSession, 'function')
  const source=fixture()
  assert.equal(mod.digestSession({...source,inheritedEventCount:0}).rows.length,6)
  const d=mod.digestSession({...source,events:source.events.map(e=>e.type==='session/end-seed'?{...e,data:{}}:e)})
  assert.equal(d.rows.length,4)
})
test('上游代码和 HTTP 状态保存为数据，不保存错误正文', () => {
  assert.equal(typeof mod.digestSession, 'function')
  const source=fixture()
  const retry=source.events.find(e=>e.type==='llm/retry')
  retry.data.failure.message='503: Endpoint is unavailable'
  assert.deepEqual(mod.digestSession(source).retryLog.map(x=>[x.why,x.status]), [['endpoint_unavailable',503]])
  retry.data.failure.message='other private text'
  assert.deepEqual(mod.digestSession(source).retryLog.map(x=>[x.why,x.status]), [[null,null]])
})
test('主请求行的 added：DSH 记下的新增工具，只算给紧接着的那次主请求，恢复和分叉后那一次不算', () => {
  assert.equal(typeof mod.digestSession, 'function')
  let seq = 0
  const events = []
  const add = (type, data = {}) => { events.push({ type, data, seq: seq++, time: Date.parse('2026-11-30T01:00:00Z') + seq * 1000 }); return seq - 1 }
  const usage = { inputTokens: 100, cacheReadTokens: 900, outputTokens: 10 }
  const call = (turn, step, callId, name) => {
    add('tool/call', { turn, step, callId, name })
    add('tool/result', { turn, step, message: { source: { callId }, content: 'r' } })
  }
  // DSH 每次请求前比请求头：变了记 request/header（Agent 的第一次请求是 initial 或 resume，之后是 change），
  // 再按工具名记一条来源为 tool-registry 的 developer/message（对话里的「已添加工具：…」），有新增时带着请求头的 seq。
  const header = reason => add('request/header', { header: { tools: [] }, reason })
  const registry = (turn, step, blocks, headerSeq) => add('developer/message', { turn, step, message: { role: 'developer', source: { kind: 'tool-registry' }, content: blocks }, ...(headerSeq === undefined ? {} : { headerSeq }) })
  const changed = (turn, step, blocks, reason = 'change') => { const at = header(reason); registry(turn, step, blocks, blocks.some(b => b.type === 'tool-addition') ? at : undefined) }
  const plus = name => ({ type: 'tool-addition', toolName: name }), minus = name => ({ type: 'tool-removal', toolName: name })
  const request = (turn, step, before = () => {}, withUsage = true) => {
    add('step/start', { turn, step }); before()
    add('assistant/message', { turn, step, message: { content: [] }, ...(withUsage ? { usage } : {}) })
  }
  add('request/context', { model: 'deepseek-v4-flash', provider: 'opencode-go' })
  // 继承段最后一步记下了新增，那次请求却失败了：那是父会话的事。
  add('turn/start', { turn: 1 }); request(1, 1, () => header('initial'))
  add('step/start', { turn: 1, step: 2 }); changed(1, 2, [plus('schedule_list')])
  add('assistant/attempt', { turn: 1, step: 2, stream: [] })
  add('turn/end', { turn: 1, reason: { kind: 'error' } })
  add('session/end-seed', { inherited: true })
  const inheritedEventCount = events.length - 1
  add('turn/start', { turn: 2 })
  request(2, 1, () => changed(2, 1, [plus('mcp__safari__open')], 'resume')) // 分叉后的第一次请求
  call(2, 1, 'c1', 'workbench_discover_tools')
  request(2, 2, () => changed(2, 2, [plus('schedule_view'), plus('schedule_edit'), plus('schedule_view')])) // 选进了两个工具
  call(2, 2, 'c2', 'workbench_discover_tools')
  request(2, 3) // 只搜了一下，工具没变，DSH 也没记
  call(2, 3, 'c3', 'open_tools')
  request(2, 4) // 打开本来就开着的组
  add('step/start', { turn: 2, step: 5 }); changed(2, 5, [plus('image_generate')]) // 这一步的请求失败了，宿主随后退出
  add('assistant/attempt', { turn: 2, step: 5, stream: [] })
  add('turn/end', { turn: 2, reason: { kind: 'error' } })
  add('turn/start', { turn: 3 })
  request(3, 1, () => changed(3, 1, [plus('mcp__safari__read'), plus('mcp__github__issue'), minus('schedule_edit')], 'resume')) // 重启后的第一次请求
  request(3, 2, () => changed(3, 2, [plus('mcp__playwright__click')])) // 恢复之后、同一次运行里别的方式加进的
  request(3, 3, () => changed(3, 3, [minus('mcp__safari__read')])) // 只少了工具
  add('step/start', { turn: 3, step: 4 }); changed(3, 4, [plus('job_list')])
  add('assistant/attempt', { turn: 3, step: 4, stream: [{ type: 'chunk', time: 1, chunk: { type: 'usage', usage } }] })
  add('assistant/message', { turn: 3, step: 4, message: { content: [] }, usage }) // 重试之后成功的那次才算
  request(3, 5, () => changed(3, 5, [plus('look')]), false) // 这次请求没有用量、不出行
  request(3, 6) // 新增已经算给上面那次，不再顺延
  request(3, 7, () => { changed(3, 7, [plus('look_zoom')]); changed(3, 7, [minus('look_zoom')]) }) // 加了又移除
  request(3, 8, () => { changed(3, 8, [minus('look')]); changed(3, 8, [plus('look')]) }) // 移除了又加回
  add('turn/end', { turn: 3, reason: { kind: 'completed' } })
  const d = mod.digestSession({ session: { id: 's273', createdAt: events[0].time, cwd: '/example/w' }, events, inheritedEventCount })
  assert.deepEqual(d.rows.filter(r => r.kind === 'main').map(r => r.added ?? 0), [
    0, // 分叉后的第一次请求：继承段的新增不算，这次请求头是 resume，重新带上的工具也不算
    2, // workbench_discover_tools 选进两个工具，重复的名字只算一次
    0, // 只搜没加
    0, // 开已开的组
    0, // 重启后的第一次请求：重新出现的工具不算，上一次运行里没算出去的 image_generate 也作废
    1, // 恢复之后又真加进的照算，不管是哪种方式加的
    0, // 工具变少
    1, // 重试的那一步
    0, // 上一次请求没有用量，新增不顺延到这一次
    0, // 加了又移除
    0, // 移除了又加回
  ])
  assert.equal('added' in d.rows.find(r => r.kind === 'attempt'), false, '失败的尝试不是主请求')
})

test('估算 token 与逐码点用正则判断汉字的结果完全相同，单独的代理不影响后面的代理对', () => {
  const plain = text => { let n = 0; for (const c of text) n += /\p{Script=Han}/u.test(c) ? .6 : .3; return n }
  const chars = []
  for (let point = 0; point < 0x32000; point++) chars.push(String.fromCodePoint(point))
  for (let from = 0; from < chars.length; from += 256) {
    const text = chars.slice(from, from + 256).join('')
    // 第一遍查正则并记下，第二遍用记下的结果。
    for (let pass = 0; pass < 2; pass++) assert.equal(mod.tokensOf(text), plain(text), from.toString(16))
  }
  for (const text of ['\ud842', '\ud842中', '𠮷', '\udfb7', '中\udfb7文𠮷\ud842', '👩\u200d💻']) assert.equal(mod.tokensOf(text), plain(text), escape(text))
})

/** 有增有减的日志：普通消息、工具表变化、替换旧结果和压缩，长短不一。 */
function growingLog(count) {
  const events = [], shown = []
  let state = 7
  const random = max => (state = state * 48271 % 2147483647) % max
  const content = () => [{ type: 'text', text: ['read the file\n', '先读配置，再检查。', '"a": 0.1, ', '𠮷 '][random(4)].repeat(1 + random(30)) }]
  const add = (type, data, extra = {}) => events.push({ type, data, seq: events.length, time: 1000 + events.length, ...extra })
  const append = (type, data) => { shown.push(events.length); add(type, data, { surfaceOp: 'append' }) }
  const replace = (type, data, from, to) => {
    const [startSeq, endSeq] = [shown[from], shown[to]]
    shown.splice(from, to - from + 1, events.length)
    add(type, data, { surfaceOp: { op: 'replace', startSeq, endSeq } })
  }
  while (events.length < count) {
    const kind = random(20)
    if (kind < 1) add('request/header', { reason: 'change', header: { tools: content() } })
    else if (kind < 2) append('developer/message', { message: { content: content() } })
    else if (kind < 5) append('user/message', { content: content() })
    else if (kind < 10) append('tool/result', { message: { content: content() } })
    else if (kind < 12 && shown.length > 2) { const at = random(shown.length); replace('tool/result', { message: { content: content() } }, at, at) }
    else if (kind < 13 && shown.length > 20) replace('user/message', { source: { kind: 'compact-checkpoint' }, content: content() }, 1, 12)
    else append('assistant/message', { turn: 1, step: events.length, message: { content: content() }, usage: { inputTokens: 1 } })
  }
  return { session: { id: 's', createdAt: 1000 }, inheritedEventCount: 0, events }
}

test('每次请求的可见内容合计与从头累加逐位相同', () => {
  const { events } = growingLog(600), visible = [], items = new Map(), expected = []
  const json = value => mod.tokensOf(JSON.stringify(value))
  let tools = 0, removed = 0
  for (const event of events) {
    const { type, seq, data } = event
    for (const old of mod.updateVisibleSeqs(visible, event)) { items.delete(old); removed++ }
    if (type === 'request/header') tools = json(data.header.tools)
    if (type === 'assistant/message') {
      const comp = { sys: 0, tools, inject: 0, msg: 0, reas: 0, res: 0, comp: 0 }
      for (const [cat, n] of items.values()) comp[cat] += n
      expected.push(comp)
      items.set(seq, ['msg', mod.tokensOf(data.message.content[0].text)])
    } else if (type === 'user/message') items.set(seq, [data.source ? 'comp' : 'msg', json(data.content)])
    else if (type === 'tool/result') items.set(seq, ['res', json(data.message.content)])
    else if (type === 'developer/message') items.set(seq, ['tools', json(data.message.content)])
  }
  assert.ok(removed > 50 && expected.length > 100)
  assert.deepEqual(mod.digestSession({ session: { id: 's' }, inheritedEventCount: 0, events }).rows.map(row => row.comp), expected)
})

test('事件分几次送入与一次送完的摘要相同，已取出的摘要不随后面的事件改变', () => {
  for (const source of [fixture(), growingLog(90)]) for (const size of [1, 4, 25]) {
    const fold = mod.createSessionFold(source.session, source.inheritedEventCount), taken = []
    for (let from = 0; from < source.events.length; from += size) {
      fold.push(source.events.slice(from, from + size))
      const expected = mod.digestSession({ ...source, events: source.events.slice(0, from + size) })
      taken.push([fold.result(), expected])
    }
    for (const [part, expected] of taken) assert.deepEqual(part, expected)
  }
})

test('版本 4 工具结果沿用逐码点累加后的舍入', () => {
  const source = fixture()
  const result = source.events.find(e => e.type === 'tool/result')
  result.data.message.content = [{ type: 'text', text: 'a'.repeat(108) }]
  assert.equal(mod.digestSession(source).tools[0].tok, 40)
})

test('新请求头省略工具列表或列表为空时，只保留工具变更消息的用量', () => {
  const toolName = 'read'
  const events = [
    ['request/header', { reason: 'initial', header: { tools: [{ name: toolName, description: 'x'.repeat(500) }] } }],
    ['request/header', { reason: 'change', header: {} }],
    ['developer/message', { message: { role: 'developer', source: { kind: 'tool-registry' }, content: [{ type: 'tool-removal', toolName }] } }],
    ['assistant/message', { message: { content: [] }, usage: { inputTokens: 100 } }],
  ].map(([type, data], seq) => ({ type, data, seq, time: 1000 + seq }))
  const count = () => mod.digestSession({ session: { id: 's' }, events, inheritedEventCount: 0 }).rows[0].comp.tools
  const expected = mod.digestSession({ session: { id: 's' }, events: events.slice(2), inheritedEventCount: 0 }).rows[0].comp.tools
  assert.ok(expected > 0)
  assert.equal(count(), expected)
  events[1].data.header.tools = []
  assert.equal(count(), expected)
})

test('同调用替换工具结果只更新上下文，不新增耗时和错误', () => {
  const source = fixture()
  const before = mod.digestSession(source)
  const original = source.events.find(event => event.type === 'tool/result')
  for (const surfaceOp of [undefined, { op: 'replace', startSeq: original.seq, endSeq: original.seq }]) {
    const next = { ...original, seq: source.events.at(-1).seq + 1, time: original.time + 40, surfaceOp,
      data: { ...original.data, message: { ...original.data.message, content: 'x', isError: true } } }
    assert.deepEqual(mod.digestSession({ ...source, events: [...source.events, next] }).tools, before.tools)
  }
})

test('裁剪工具结果后再压缩，按可见顺序移除裁剪后的结果并保留尾部', () => {
  const events = []
  const add = (type, data, extra = { surfaceOp: 'append' }) => events.push({ type, data, seq: events.length, time: 1000 + events.length, ...extra })
  const text = value => [{ type: 'text', text: value }]
  const tool = content => ({ turn: 1, step: 1, message: { role: 'tool', toolCallId: 'c', source: { kind: 'tool', callId: 'c' }, content: text(content) } })
  add('user/message', { role: 'user', source: { kind: 'user' }, content: text('question') })
  add('assistant/message', { message: { role: 'assistant', content: [{ type: 'tool-call', name: 'read', id: 'c', arguments: '{}' }] } })
  add('tool/call', { callId: 'c', name: 'read' }, {})
  add('tool/result', tool('long result'))
  add('assistant/message', { message: { role: 'assistant', content: text('answer') } })
  add('user/message', { role: 'user', source: { kind: 'user' }, content: text('tail') })
  add('compaction/prune', { shadowedRange: { start: 3, end: 3 }, shadowedSeqs: [3] }, {})
  add('tool/result', tool('short'), { surfaceOp: { op: 'replace', startSeq: 3, endSeq: 3 }, sourceEventSeqs: [3] })
  add('compaction/start', { turn: null, compactionId: 'a' }, {})
  add('compaction/summary', { compactionId: 'a', shadowedRange: { start: 0, end: 4 }, shadowedSeqs: [0, 1, 7, 4] }, {})
  add('user/message', { role: 'user', source: { kind: 'compact-checkpoint', compactionId: 'a' }, content: text('sum') },
    { surfaceOp: { op: 'replace', startSeq: 0, endSeq: 4 }, sourceEventSeqs: [8, 9, 0, 1, 7, 4] })
  add('compaction/end', { turn: null, compactionId: 'a' }, {})
  add('assistant/message', { message: { role: 'assistant', content: text('done') }, usage: { inputTokens: 500 } })
  const result = mod.digestSession({ session: { id: 's' }, inheritedEventCount: 0, events })
  assert.equal(result.tools.length, 1)
  const [{ comp }] = result.rows
  assert.equal(comp.res, 0)
  assert.ok(comp.msg > 0 && comp.comp > 0)
})

test('按选择事件更新请求和会话的预设，分叉继承选择，旧日志沿用会话头', () => {
  const session = { id: 's', agentPreset: 'old' }
  const request = { type: 'assistant/message', time: 1001, seq: 2, data: { message: { content: [] }, usage: { inputTokens: 20 } } }
  const selection = { type: 'agent-preset/selected', time: 1000, seq: 0, data: { agentPreset: 'standard' } }
  const events = [selection, { type: 'session/end-seed', seq: 1, data: {} }, request]
  for (const inheritedEventCount of [0, 1]) {
    const d = mod.digestSession({ session, events, inheritedEventCount })
    assert.equal(d.session.preset, 'standard')
    assert.deepEqual(d.rows.map(row => row.preset), ['standard'])
  }
  const old = mod.digestSession({ session, events: [request], inheritedEventCount: 0 })
  assert.equal(old.session.preset, 'old')
  assert.equal(old.rows[0].preset, 'old')
})
