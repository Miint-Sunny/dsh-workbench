import test from 'node:test'
import assert from 'node:assert/strict'
import { turnUsageCacheHit, turnUsageMerge, turnUsageTarget, turnUsageTiming, turnUsageView } from '../src/client/turn-usage.js'
import { USAGE_EN, USAGE_ZH } from '../src/client/usage-copy.js'

const translator = dictionary => (key, vars = {}) => {
  assert.ok(Object.hasOwn(dictionary, key), key)
  return dictionary[key].replace(/\{(\w+)\}/g, (_, name) => String(vars[name]))
}
const zh = translator(USAGE_ZH)

/** 一轮：turn-tail 带官方的 tokenUsage，起止 seq 圈住这一轮的工具结果。 */
function turnOf(turn, startSeq, endSeq, messageId, tokenUsage) {
  return { turn, start: { seq: startSeq }, end: { seq: endSeq }, data: new Map([['turn-tail', { seq: endSeq, closing: { finalNode: { messageId } }, tokenUsage }]]) }
}
// 截图里那一轮：495,120 tok，缓存命中 96.6%。
const usage = { uncachedInputTokens: 16721, cacheReadTokens: 473364, outputTokens: 5035, totalTokens: 495120, routes: [{ provider: 'opencode--responses', model: 'muse-ember-1.0' }] }
const snapshot = {
  timeline: { turns: new Map([
    [2, turnOf(2, 10, 50, 'm2', { uncachedInputTokens: 1, outputTokens: 1, totalTokens: 2 })],
    [3, turnOf(3, 100, 200, 'm3', usage)],
    [4, turnOf(4, 300, 400, 'm4', undefined)],
  ]) },
}
const step = (turn, seq, start, first, done, outputTokens) => ({ kind: 'assistant', turn, seq, timing: { stepStartTime: start, firstTokenTime: first, completedTime: done }, usage: { outputTokens } })
const tool = (seq, callTime, time) => ({ kind: 'tool-result', seq, callTime, time })

test('按回答的 messageId 找到这一轮和官方的 token 用量；没有完整用量、找不到或没有 ID 时不出条目', () => {
  assert.deepEqual(turnUsageTarget(snapshot, 'm3'), { turn: 3, startSeq: 100, endSeq: 200, usage })
  for (const id of ['m4', 'nope', '', undefined]) assert.equal(turnUsageTarget(snapshot, id), undefined, String(id))
  assert.equal(turnUsageTarget({}, 'm3'), undefined)
})

test('用时只算这一轮：助手节点按 turn，工具结果按 seq 落在起止之间；首 token 取平均的分子分母，输出速度只用报了输出 token 的步', () => {
  const nodes = [
    step(2, 20, 0, 100, 900, 999),
    step(3, 110, 1000, 1800, 3800, 400),
    tool(120, 3900, 5900),
    step(3, 130, 6000, 7200, 9200, 600),
    step(3, 140, null, 9500, 9700, 50),
    step(3, 150, 10000, 10500, 11000, undefined),
    tool(60, 0, 99999),
    tool(250, 0, 99999),
    tool(160, null, 99999),
  ]
  assert.deepEqual(turnUsageTiming(nodes, turnUsageTarget(snapshot, 'm3')), {
    steps: 4, llmMs: 2800 + 3200 + 1000, toolMs: 2000, ttftMs: 800 + 1200 + 500, ttftSteps: 3, decodeMs: 2000 + 2000 + 200, decodeTokens: 1050,
  })
  assert.deepEqual(turnUsageTiming(undefined, { turn: 3 }), { steps: 0, llmMs: 0, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 })
})

test('胶囊写「495K tok · 速度」（读屏念「用量 495K tok」），详情先是官方的几行 token，再是模型用时、工具调用用时、首 token 平均和输出速度', () => {
  const timing = { steps: 3, llmMs: 42500, toolMs: 75000, ttftMs: 3600, ttftSteps: 3, decodeMs: 25000, decodeTokens: 5000 }
  const view = turnUsageView(usage, timing, zh)
  assert.equal(view.amount, '495K tok')
  assert.equal(view.compact, '495K', '窄列表里用量只写数字')
  assert.equal(view.consumed, '用量 495K tok')
  assert.equal(view.speed, '200 tok/s')
  assert.equal(view.total, '495,120 tok')
  assert.deepEqual(view.rows.map(row => [row.label, row.value]), [
    ['提供方 / 模型', 'opencode--responses/muse-ember-1.0'],
    ['缓存命中', '96.6%'],
    ['未缓存输入', '16,721 tok'],
    ['缓存读取', '473,364 tok'],
    ['输出', '5,035 tok'],
  ])
  assert.deepEqual(view.timingRows, [
    { label: '模型用时', value: '42.5秒' },
    { label: '工具调用用时', value: '1分15秒' },
    { label: '首 token 平均（TTFT）', value: '1.2秒' },
    { label: '输出速度（TPS）', value: '200 tok/s' },
  ])
  const en = turnUsageView({ ...usage, cacheWriteTokens: 0, reasoningTokens: 1200, routes: undefined }, undefined, translator(USAGE_EN))
  assert.equal(en.consumed, 'Usage 495K tok')
  assert.equal(en.speed, null, '没有用时记录时胶囊只写用量')
  assert.deepEqual(en.timingRows, [])
  assert.deepEqual(en.rows.map(row => row.label), ['Cache hit', 'Uncached input', 'Cached input', 'Cache write', 'Output'])
  assert.equal(en.rows.at(-1).note, ' (1,200 tok reasoning)', '和官方一样带单位')
})

test('速度和用量的数字写法照官方：10 以下留一位小数，千位和百万位缩写', () => {
  const at = (totalTokens, decodeTokens, decodeMs) => turnUsageView({ uncachedInputTokens: 0, outputTokens: 0, totalTokens }, { steps: 1, llmMs: 0, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs, decodeTokens }, zh)
  assert.equal(at(517, 19, 2000).amount, '517 tok')
  assert.equal(at(517, 19, 2000).speed, '9.5 tok/s')
  assert.equal(at(12240, 0, 1000).amount, '12.2K tok')
  assert.equal(at(12240, 0, 1000).speed, '0 tok/s')
  assert.equal(at(1234567, 1, 0).amount, '1.2M tok')
  assert.equal(at(1234567, 1, 0).compact, '1.2M')
  assert.equal(at(517, 19, 2000).compact, '517')
  assert.equal(at(1234567, 1, 0).speed, null)
})

test('缓存命中照官方：没有输入时不写，全中是 100，部分命中不会四舍五入成 100', () => {
  assert.equal(turnUsageCacheHit(0, 0), null)
  assert.equal(turnUsageCacheHit(500, 500), '100')
  assert.equal(turnUsageCacheHit(473364, 495120 - 5035), '96.6')
  assert.equal(turnUsageCacheHit(1, 3), '33.3')
  assert.equal(turnUsageCacheHit(1, 2), '50')
  assert.equal(turnUsageCacheHit(9995, 10000), '99.95')
  assert.equal(turnUsageCacheHit(999999, 1000000), '99.9999')
})

test('宿主有首 token 和输出用时就用宿主的（页面重新加载后没有），费用只有宿主有；宿主没有这一轮时照用页面上刚流式收到的', () => {
  const local = { steps: 2, llmMs: 4000, toolMs: 9, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 }
  const host = { turn: 2, steps: 2, ttftMs: 1600, ttftSteps: 2, decodeMs: 3000, decodeTokens: 600, c: 0.0064, priced: true }
  assert.deepEqual(turnUsageMerge(local, host), { steps: 2, llmMs: 4000, toolMs: 9, ttftMs: 1600, ttftSteps: 2, decodeMs: 3000, decodeTokens: 600, cost: 0.0064, priced: true })
  assert.equal(turnUsageMerge(local, undefined), local)
  const live = { ...local, ttftMs: 800, ttftSteps: 1, decodeMs: 1500, decodeTokens: 300 }
  assert.deepEqual(turnUsageMerge(live, { ...host, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 }), { ...live, cost: 0.0064, priced: true })
  const costRow = (c, priced = true) => turnUsageView(usage, turnUsageMerge(undefined, { ...host, c, priced }), zh).rows.at(-1)
  assert.deepEqual(costRow(0.0064), { label: '估算费用', value: '¥0.006' })
  assert.equal(costRow(1.234).value, '¥1.23')
  assert.equal(costRow(0.0123, false).value, '未计价', '这一轮有没有价格的模型')
  assert.equal(turnUsageView(usage, local, zh).rows.some(row => row.label === '估算费用'), false, '没有宿主统计时不写费用')
})
