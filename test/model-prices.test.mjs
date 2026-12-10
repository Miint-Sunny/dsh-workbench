import test from 'node:test'
import assert from 'node:assert/strict'
import { capabilityKey } from '../lib/model-key.js'
import { OFFICIAL_PRICES } from '../lib/usage-prices-generated.js'
import { diffPrices, moduleText, officialPrice, officialPrices, priceTuple } from '../scripts/model-prices.mjs'

const model = (id, cost, extra = {}) => ({ id, cost, ...extra })

test('只收原厂自己平台的标价：托管别家模型的平台不算，原厂按 canonical_model_id 认，没有这个字段的是平台自己的模型', () => {
  const api = {
    'alibaba-cn': { models: {
      'deepseek-v4.1-flash': model('deepseek-v4.1-flash', { input: 0.29, output: 1.19 }, { canonical_model_id: 'deepseek/deepseek-v4.1-flash' }),
      'qwen-long': model('qwen-long', { input: 0.07, output: 0.28 }),
    } },
    deepseek: { models: { 'deepseek-flash': model('deepseek-flash', { input: 0.15, output: 0.6, cache_read: 0.003 }, { canonical_model_id: 'deepseek/deepseek-flash' }) } },
    anthropic: { models: { 'claude-opus-5-5': model('claude-opus-5-5', { input: 4, output: 20, cache_read: 0.2, cache_write: 5 }) } },
    openrouter: { models: { 'muse-x': model('muse-x', { input: 1, output: 2 }) } },
  }
  const prices = officialPrices(api)
  assert.deepEqual(Object.keys(prices), ['claude-opus-5.5', 'deepseek-flash', 'qwen-long'])
  assert.deepEqual(prices['deepseek-flash'], { from: 'deepseek', usd: [0.15, 0.003, 0.6] })
  assert.deepEqual(prices['claude-opus-5.5'], { from: 'anthropic', usd: [4, 0.2, 20, 5] }, '键按 capabilityKey 统一，缓存写入价放第四位')
  assert.equal(prices['qwen-long'].from, 'alibaba-cn')
})

test('同一家的国内平台先取（国产模型按国内标价），没标 deprecated 的先取', () => {
  const api = {
    'minimax-cn': { models: { 'MiniMax-M4': model('MiniMax-M4', { input: 0.7491, output: 2.9963, cache_read: 0.0449 }, { canonical_model_id: 'minimax/MiniMax-M4' }) } },
    minimax: { models: {
      'MiniMax-M4': model('MiniMax-M4', { input: 0.8, output: 3.1 }, { canonical_model_id: 'minimax/MiniMax-M4' }),
      'MiniMax-M2': model('MiniMax-M2', { input: 0.3, output: 1.2 }),
    } },
    zhipuai: { models: { 'glm-old': model('glm-old', { input: 9, output: 9 }, { status: 'deprecated' }) } },
    zai: { models: { 'glm-old': model('glm-old', { input: 1, output: 2 }) } },
  }
  const prices = officialPrices(api)
  assert.equal(prices['minimax-m4'].from, 'minimax-cn')
  assert.deepEqual(prices['minimax-m4'].usd, [0.7491, 0.0449, 2.9963])
  assert.equal(prices['minimax-m2'].from, 'minimax')
  assert.deepEqual(prices['glm-old'], { from: 'zai', usd: [1, 1, 2] }, '没有缓存读取价时按输入价')
})

test('长上下文档位按起点从小到大，只认上下文档位；缺输入或输出价的不收', () => {
  const tiered = officialPrice(model('muse-ember-1.0', {
    input: 0.1, output: 0.5, cache_read: 0.004,
    tiers: [
      { input: 0.6, output: 3, tier: { type: 'context', size: 500000 } },
      { input: 0.3, output: 1.5, cache_read: 0.012, tier: { type: 'context', size: 200000 } },
      { input: 9, output: 9, tier: { type: 'time', size: 1 } },
    ],
  }), 'meta')
  assert.deepEqual(tiered, { from: 'meta', usd: [0.1, 0.004, 0.5], tiers: [[200000, [0.3, 0.012, 1.5]], [500000, [0.6, 0.6, 3]]] })
  assert.equal(priceTuple({ input: 1 }), undefined)
  assert.equal(priceTuple(undefined), undefined)
  assert.deepEqual(priceTuple({ input: 1, output: 2, cache_write: 0 }), [1, 1, 2], '缓存写入标 0 的按输入价，不放第四位')
  assert.deepEqual(officialPrices({ anthropic: { models: { a: model('a', undefined), 'b:x': model('b:x', { input: 1, output: 1 }) } } }), {})
})

test('生成的模块正文能读回同样的数据；差别按新增、移除和价格变了列出', async () => {
  const models = { 'a-1': { from: 'meta', usd: [1, 0.1, 2] }, 'b-2': { from: 'openai', usd: [2, 0.2, 8], tiers: [[272000, [4, 0.4, 16]]] } }
  const text = moduleText(models, '2026-12-07')
  const loaded = await import(`data:text/javascript,${encodeURIComponent(text)}`)
  assert.deepEqual(loaded.OFFICIAL_PRICES, { generated: '2026-12-07', source: 'https://models.dev/api.json', models })
  assert.deepEqual(diffPrices({ 'a-1': { usd: [1, 0.1, 2] }, gone: {} }, { 'a-1': { usd: [1, 0.1, 3] }, fresh: {} }), { added: ['fresh'], removed: ['gone'], changed: ['a-1'] })
})

test('仓库里的官方价目表：键都是统一后的 capabilityKey，价格是三到四个非负数，档位起点递增', () => {
  const entries = Object.entries(OFFICIAL_PRICES.models)
  assert.ok(entries.length > 100, `只有 ${entries.length} 个模型`)
  const tuple = value => Array.isArray(value) && (value.length === 3 || value.length === 4) && value.every(x => Number.isFinite(x) && x >= 0)
  for (const [key, price] of entries) {
    assert.equal(key, capabilityKey(key), key)
    assert.ok(tuple(price.usd), key)
    assert.equal(typeof price.from, 'string', key)
    const starts = (price.tiers ?? []).map(([size, value]) => { assert.ok(tuple(value), key); return size })
    assert.deepEqual(starts, [...starts].sort((a, b) => a - b), key)
  }
})
