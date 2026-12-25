import test from 'node:test'
import assert from 'node:assert/strict'
const mod = await import('../lib/usage-config.js').catch(e => { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; return {} })
test('配置补全默认值，并拒绝无效数字、正则、时区和分组', () => {
  assert.equal(typeof mod.parseUsageConfig, 'function')
  const c=mod.parseUsageConfig({timeZone:'Asia/Singapore'})
  assert.equal(c.baselineDays,14); assert.equal(c.recentDays,30); assert.equal('usdCny' in c,false,'固定的美元折算汇率不留在配置里')
  assert.deepEqual(c.prices.map(p=>p.pattern),['deepseek-v4-pro','deepseek.*flash'])
  assert.deepEqual(mod.parseUsageConfig({prices:[{pattern:'x',cur:'USD',off:[1,.1,4,1.25]}]}).prices[0].off,[1,.1,4,1.25],'第四位是缓存写入价')
  for(const bad of [null,[],{baselineDays:0},{baselineDays:Infinity},{missHitBelow:2},{timeZone:'bad/time'},{prices:[{pattern:'[',cur:'CNY',off:[1,2,3]}]},{groups:[{id:'all',preset:'^x'}]},{groups:[{id:'a',preset:'x'},{id:'a',preset:'y'}]},{wakeGroup:'absent'},{peak:{hours:[[12,9]]}},{typo:1}]) assert.throws(()=>mod.parseUsageConfig(bad))
})
test('用量基线默认至少 5 天，最少天数必须是正整数且不能超过统计窗口', () => {
  assert.equal(mod.parseUsageConfig().baselineMinDays, 5)
  assert.equal(mod.parseUsageConfig({ baselineDays: 2 }).baselineMinDays, 2, '旧配置只指定短窗口时仍可用')
  assert.equal(mod.parseUsageConfig({ baselineMinDays: 14 }).baselineMinDays, 14)
  for (const baselineMinDays of [0, -1, 1.5, '5', null, Infinity, 15]) {
    assert.throws(() => mod.parseUsageConfig({ baselineMinDays }), /baselineMinDays/)
  }
  assert.throws(() => mod.parseUsageConfig({ baselineDays: 4, baselineMinDays: 5 }), /baselineMinDays/)
})
test('老配置里的 usdCny 还读得进来，但不再起作用（值是什么都不看，也不留在配置里）', () => {
  for(const usdCny of [7,'x',-1,null]) { const c=mod.parseUsageConfig({timeZone:'UTC',usdCny}); assert.equal('usdCny' in c,false,String(usdCny)) }
})
test('费用在查询时按顺序选价：配置的正则在前（DeepSeek 人民币价分高峰），再按统一能力数据的原厂价，金额是所用价格自己币种的数（不再折成人民币），未知模型明确缺价', () => {
  assert.equal(typeof mod.priceRows, 'function')
  const capabilities={modelsDev:{source:'https://models.dev/api.json',models:{'muse-ember-1.0':{price:{cur:'USD',from:'meta',rates:[.1,.004,.5],tiers:[[200000,[.3,.012,1.5]]]}},'deepseek-v4-flash':{price:{cur:'USD',from:'deepseek',rates:[.15,.003,.6]}}}},openRouter:{source:'https://openrouter.ai/api/v1/models',models:{}}}
  const t=Date.parse('2026-11-06T02:00:00Z') // 北京时间周四 10:00，高峰
  const rows=[{m:'muse-ember-1.0',t,input:1e6,rd:1e6,wr:0,out:1e6,prompt:150000},{m:'deepseek-v4-flash',t,input:1e6,rd:1e6,wr:0,out:1e6},{m:'new',t:0,input:1,rd:0,wr:0,out:0}]
  const c=mod.parseUsageConfig({timeZone:'UTC'})
  const r=mod.priceRows(rows,c,capabilities)
  assert.ok(Math.abs(r.rows[0].c-(.1+.004+.5))<1e-9); assert.equal(r.rows[0].cur,'USD','美元价就是美元数')
  assert.equal(r.rows[1].c,10.04,'配置的 DeepSeek 正则先于官方价目表，按高峰价'); assert.equal(r.rows[1].cur,'CNY')
  assert.ok(Math.abs(r.rows[0].saved-(.1-.004))<1e-9); assert.ok(Math.abs(r.rows[0].missX-(.1-.004))<1e-9,'缓存节省和未命中的额外费用也是美元数')
  assert.ok(Math.abs(r.rows[1].shift-5.02)<1e-9,'高峰比闲时多花的也是人民币数')
  assert.equal(r.rows[2].cur,null)
  assert.deepEqual(r.priceMissing,['new'])
  assert.equal('c' in rows[0],false)
})

test('统一能力数据原厂价：一次请求的输入超过档位起点时整次按长上下文价，缓存写入有单独价时按它，人民币价就是人民币数，查表认厂商前缀和中转站标记', () => {
  const capabilities={modelsDev:{source:'https://models.dev/api.json',models:{
    'claude-x':{price:{cur:'USD',from:'anthropic',rates:[4,.2,20,5]}},
    'glm-x':{price:{cur:'USD',from:'zhipuai',rates:[1,.2,4]}},
    'cny-live-x':{price:{cur:'CNY',from:'alibaba-cn',rates:[3,.6,12,3.75]}},
  }},openRouter:{source:'https://openrouter.ai/api/v1/models',models:{}}}
  const c=mod.parseUsageConfig({timeZone:'UTC'})
  const row=(m,fields)=>({m,t:0,input:0,rd:0,wr:0,out:0,...fields})
  const [under,over,derived,write,inputWrite,prefixed,cnyLive]=mod.priceRows([
    row('muse-ember-1.0',{input:1e6,out:1e6,prompt:200000}),
    row('muse-ember-1.0',{input:1e6,out:1e6,prompt:200001}),
    row('muse-ember-1.0',{input:150000,rd:60000,out:1e6}),
    row('claude-x',{wr:1e6}),
    row('glm-x',{wr:1e6}),
    row('meta/muse-ember-1.0-free',{input:1e5}),
    row('cny-live-x',{input:1e6,rd:1e6,wr:1e6,out:1e6}),
  ],c,capabilities).rows
  assert.ok(Math.abs(under.c-.6)<1e-9,'正好在起点不进下一档')
  assert.ok(Math.abs(over.c-1.8)<1e-9)
  assert.ok(Math.abs(derived.c-(.15*.3+.06*.012+1.5))<1e-9,'没给 prompt 时按 input + rd + wr 选档')
  assert.equal(write.c,5)
  assert.equal(inputWrite.c,1,'没有缓存写入价的按输入价')
  assert.ok(Math.abs(prefixed.c-.01)<1e-9,'meta/ 前缀和 -free 标记按原模型的官方价')
  assert.ok(Math.abs(cnyLive.c-(3+.6+3.75+12))<1e-9); assert.equal(cnyLive.cur,'CNY','官方 CNY 标价就是人民币数')
  assert.equal(under.cur,'USD')
  assert.equal(mod.priceFor('constructor',[],capabilities),undefined)
  assert.equal(mod.priceFor(null,[],capabilities),undefined)
})

test('合成用量行迁移前后估算费用逐行一致（各是所用价格的币种，迁移前的人民币口径是美元行乘 6.68），且补齐的手写价格（人民币/免费期/长上下文）生效', () => {
  const cfg = mod.parseUsageConfig({ timeZone: 'Asia/Shanghai' })
  // 与迁移前 lib/usage-prices-generated.js 算出的基线逐行对照。
  const baselineRows = [
    { t: Date.parse('2026-12-07T02:00:00Z'), p: 'deepseek', m: 'deepseek-v4.1-flash', input: 100000, rd: 500000, wr: 0, out: 20000 },
    { t: Date.parse('2026-12-07T14:00:00Z'), p: 'deepseek', m: 'deepseek-v4.1-flash', input: 100000, rd: 500000, wr: 0, out: 20000 },
    { t: Date.parse('2026-12-07T02:00:00Z'), p: 'meta', m: 'muse-ember-1.0', input: 50000, rd: 100000, wr: 0, out: 10000 },
    { t: Date.parse('2026-12-07T02:00:00Z'), p: 'meta', m: 'muse-ember-1.0', input: 50000, rd: 200000, wr: 0, out: 10000 },
    { t: Date.parse('2026-12-07T02:00:00Z'), p: 'anthropic', m: 'claude-opus-5-5', input: 100000, rd: 200000, wr: 50000, out: 20000 },
    { t: Date.parse('2026-12-07T02:00:00Z'), p: 'openrouter', m: 'minimax/MiniMax-M4', input: 100000, rd: 300000, wr: 0, out: 30000 },
    { t: Date.parse('2026-12-07T02:00:00Z'), p: 'openai', m: 'gpt-6.2-sol', input: 100000, rd: 200000, wr: 0, out: 10000 },
    { t: Date.parse('2026-12-07T02:00:00Z'), p: 'opencode', m: 'muse-spark-1.3-contributor-free', input: 100000, rd: 100000, wr: 0, out: 10000 },
    { t: Date.parse('2026-12-07T02:00:00Z'), p: 'zhipu', m: 'glm-5.3', input: 100000, rd: 200000, wr: 0, out: 20000 },
    { t: Date.parse('2026-12-07T02:00:00Z'), p: 'custom', m: 'unknown-model-xyz', input: 50000, rd: 0, wr: 0, out: 10000 },
  ]
  // 迁移前（都折成人民币）：DeepSeek 两行本来就是人民币价；其余是美元价乘 6.68。
  const expected = [
    ['CNY', 0.38], ['CNY', 0.19], ['USD', 0.069472 / 6.68], ['USD', 0.216432 / 6.68], ['USD', 7.2812 / 6.68],
    ['USD', 1.19083692 / 6.68], ['USD', 3.9412 / 6.68], ['USD', 0.081496 / 6.68], ['USD', 1.756407136 / 6.68], [null, 0],
  ]
  const result = mod.priceRows(baselineRows, cfg)
  assert.deepEqual(result.priceMissing, ['unknown-model-xyz'])
  for (let i = 0; i < expected.length; i++) {
    const [cur, c] = expected[i]
    assert.equal(result.rows[i].cur, cur, `row ${i} (${baselineRows[i].m}) 的币种`)
    assert.ok(Math.abs(result.rows[i].c - c) < 1e-9, `row ${i} (${baselineRows[i].m}): ${result.rows[i].c} !== ${c}`)
  }
  const total = cur => result.rows.filter(r => r.cur === cur).reduce((sum, r) => sum + r.c, 0)
  assert.ok(Math.abs(total('CNY') - 0.57) < 1e-9 && Math.abs(total('USD') * 6.68 + total('CNY') - 15.107044056) < 1e-9, '分币种合计，折回人民币和迁移前一样')

  // 新补齐的手写价格在用量计价中直接生效：qwen3.8-27b 为人民币，muse-ember-1.1-free / gpt-6-cyber 为美元折人民币。
  const extra = mod.priceRows([
    { t: 0, p: 'allmodelsio', m: 'qwen/qwen3.8-27b-abliterated:nitro', input: 1e6, rd: 0, wr: 0, out: 1e6 },
    { t: 0, p: 'opencode', m: 'muse-ember-1.1-free', input: 1e6, rd: 0, wr: 0, out: 1e6 },
    { t: 0, p: 'openai', m: 'gpt-6-cyber', input: 300000, rd: 0, wr: 0, out: 100000 },
  ], cfg)
  assert.deepEqual(extra.priceMissing, [])
  assert.deepEqual(extra.rows.map(r => r.cur), ['CNY', 'USD', 'USD'])
  assert.ok(Math.abs(extra.rows[0].c - 15) < 1e-9, 'qwen3.8-27b 人民币 3+12=15 元')
  assert.ok(Math.abs(extra.rows[1].c - (0.07 + 0.35)) < 1e-9)
  assert.ok(Math.abs(extra.rows[2].c - (0.3 * 40 + 0.1 * 150)) < 1e-9, 'gpt-6-cyber 超 272K 按长上下文档')
})

test('用量计价识别 gpt-6.3-astra 的基础价格和长上下文缓存写入价格', () => {
  const config = mod.parseUsageConfig({ timeZone: 'UTC' })
  const table = config.prices.map(price => ({ ...price, re: new RegExp(price.pattern) }))
  assert.deepEqual(mod.priceFor('gpt-6.3-astra', table), {
    cur: 'USD', off: [8, 0.4, 40, 10], tiers: [[272000, [16, 0.8, 60, 20]]], from: 'openai',
    source: 'https://developers.openai.com/api/docs/models/gpt-6.3-astra',
  })
  const priced = mod.priceRows([
    { m: 'gpt-6.3-astra', t: 0, input: 100_000, rd: 50_000, wr: 10_000, out: 25_000, prompt: 272_000 },
    { m: 'gpt-6.3-astra', t: 0, input: 300_000, rd: 50_000, wr: 20_000, out: 50_000, prompt: 272_001 },
  ], config)
  assert.deepEqual(priced.priceMissing, [])
  assert.deepEqual(priced.rows.map(row => [row.cur, row.c]), [['USD', 1.92], ['USD', 8.24]])
})

test('明细异常最小占比默认 5%，允许 0–1，拒绝范围外和非数值', () => {
  assert.equal(mod.parseUsageConfig().anomalyMinShare, 0.05)
  for (const anomalyMinShare of [0, 0.05, 1]) assert.equal(mod.parseUsageConfig({ anomalyMinShare }).anomalyMinShare, anomalyMinShare)
  for (const anomalyMinShare of [-0.01, 1.01, NaN, Infinity, '0.05', null]) assert.throws(() => mod.parseUsageConfig({ anomalyMinShare }), /anomalyMinShare/)
})
