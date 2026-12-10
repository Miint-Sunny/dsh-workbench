import test from 'node:test'
import assert from 'node:assert/strict'
const mod = await import('../lib/usage-config.js').catch(e => { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; return {} })
test('配置补全默认值，并拒绝无效数字、正则、时区和分组', () => {
  assert.equal(typeof mod.parseUsageConfig, 'function')
  const c=mod.parseUsageConfig({timeZone:'Asia/Singapore'})
  assert.equal(c.baselineDays,14); assert.equal(c.recentDays,30); assert.equal(c.usdCny,6.68)
  assert.deepEqual(c.prices.map(p=>p.pattern),['deepseek-v4-pro','deepseek.*flash'])
  assert.deepEqual(mod.parseUsageConfig({prices:[{pattern:'x',cur:'USD',off:[1,.1,4,1.25]}]}).prices[0].off,[1,.1,4,1.25],'第四位是缓存写入价')
  for(const bad of [null,[],{baselineDays:0},{baselineDays:Infinity},{missHitBelow:2},{usdCny:-1},{timeZone:'bad/time'},{prices:[{pattern:'[',cur:'CNY',off:[1,2,3]}]},{groups:[{id:'all',preset:'^x'}]},{groups:[{id:'a',preset:'x'},{id:'a',preset:'y'}]},{wakeGroup:'absent'},{peak:{hours:[[12,9]]}},{typo:1}]) assert.throws(()=>mod.parseUsageConfig(bad))
})
test('费用在查询时按顺序选价：配置的正则在前（DeepSeek 人民币价分高峰），再按官方价目表（美元按 usdCny 折算），未知模型明确缺价', () => {
  assert.equal(typeof mod.priceRows, 'function')
  const official={models:{'muse-ember-1.0':{from:'meta',usd:[.1,.004,.5],tiers:[[200000,[.3,.012,1.5]]]},'deepseek-v4-flash':{from:'deepseek',usd:[.15,.003,.6]}}}
  const t=Date.parse('2026-11-06T02:00:00Z') // 北京时间周四 10:00，高峰
  const rows=[{m:'muse-ember-1.0',t,input:1e6,rd:1e6,wr:0,out:1e6,prompt:150000},{m:'deepseek-v4-flash',t,input:1e6,rd:1e6,wr:0,out:1e6},{m:'new',t:0,input:1,rd:0,wr:0,out:0}]
  const c=mod.parseUsageConfig({timeZone:'UTC'})
  const r=mod.priceRows(rows,c,official)
  assert.ok(Math.abs(r.rows[0].c-(.1+.004+.5)*6.68)<1e-9)
  assert.equal(r.rows[1].c,10.04,'配置的 DeepSeek 正则先于官方价目表，按高峰价')
  assert.deepEqual(r.priceMissing,['new'])
  const changed=mod.priceRows(rows,{...c,usdCny:1},official)
  assert.ok(Math.abs(changed.rows[0].c-.604)<1e-9)
  assert.equal('c' in rows[0],false)
})

test('官方价目表：一次请求的输入超过档位起点时整次按长上下文价，缓存写入有单独价时按它，查表认厂商前缀和中转站标记', () => {
  const official={models:{'muse-ember-1.0':{from:'meta',usd:[.1,.004,.5],tiers:[[200000,[.3,.012,1.5]]]},'claude-x':{from:'anthropic',usd:[4,.2,20,5]},'glm-x':{from:'zhipuai',usd:[1,.2,4]}}}
  const c=mod.parseUsageConfig({timeZone:'UTC',usdCny:1})
  const row=(m,fields)=>({m,t:0,input:0,rd:0,wr:0,out:0,...fields})
  const [under,over,derived,write,inputWrite,prefixed]=mod.priceRows([
    row('muse-ember-1.0',{input:1e6,out:1e6,prompt:200000}),
    row('muse-ember-1.0',{input:1e6,out:1e6,prompt:200001}),
    row('muse-ember-1.0',{input:150000,rd:60000,out:1e6}),
    row('claude-x',{wr:1e6}),
    row('glm-x',{wr:1e6}),
    row('meta/muse-ember-1.0-free',{input:1e5}),
  ],c,official).rows
  assert.ok(Math.abs(under.c-.6)<1e-9,'正好在起点不进下一档')
  assert.ok(Math.abs(over.c-1.8)<1e-9)
  assert.ok(Math.abs(derived.c-(.15*.3+.06*.012+1.5))<1e-9,'没给 prompt 时按 input + rd + wr 选档')
  assert.equal(write.c,5)
  assert.equal(inputWrite.c,1,'没有缓存写入价的按输入价')
  assert.ok(Math.abs(prefixed.c-.01)<1e-9,'meta/ 前缀和 -free 标记按原模型的官方价')
  assert.equal(mod.priceFor('constructor',[],official),undefined)
  assert.equal(mod.priceFor(null,[],official),undefined)
})

test('明细异常最小占比默认 5%，允许 0–1，拒绝范围外和非数值', () => {
  assert.equal(mod.parseUsageConfig().anomalyMinShare, 0.05)
  for (const anomalyMinShare of [0, 0.05, 1]) assert.equal(mod.parseUsageConfig({ anomalyMinShare }).anomalyMinShare, anomalyMinShare)
  for (const anomalyMinShare of [-0.01, 1.01, NaN, Infinity, '0.05', null]) assert.throws(() => mod.parseUsageConfig({ anomalyMinShare }), /anomalyMinShare/)
})
