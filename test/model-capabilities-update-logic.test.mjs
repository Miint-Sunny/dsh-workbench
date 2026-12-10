/**
 * feat#301「更新能力数据」的纯函数：按改动清单改模型行、把各提供商的清单合在一起、能力数据的日期写法。
 * 最大输出 token 数（maxTokens）永远不填、不改：清单里不出现，写回的行里也不动。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyCapabilityChanges, capabilityDate, planCapabilityUpdate } from '../src/client/model-settings/capabilities-update.js'

/** 一份接口返回的能力数据：两个模型，一个带推理档位，一个只有窗口和输入类型。 */
const DATA = {
  generated: '2026-12-10T08:30:00.000Z',
  source: 'live',
  modelsDev: {
    source: 'https://models.dev/api.json',
    models: {
      'relay-chat': { contextWindow: 1000000, maxTokens: 131072, input: ['text', 'image'], reasoningEfforts: { low: 'low', high: 'high', max: 'max' } },
      'plain-chat': { contextWindow: 128000, maxTokens: 8192, input: ['text'] },
    },
  },
  openRouter: { source: 'https://openrouter.ai/api/v1/models', models: {} },
  endpoints: { source: 'https://models.dev/api.json', narrowed: {} },
}

test('按清单改行：只改清单里的字段，其余字段和没点到的行原样不动', () => {
  const rows = [{ id: 'relay-chat', name: 'Relay', contextWindow: 128000, maxTokens: 4096 }, { id: 'other-chat', contextWindow: 1 }]
  const changes = [
    { provider: 'p', model: 'relay-chat', field: 'contextWindow', from: 128000, to: 1000000 },
    { provider: 'p', model: 'relay-chat', field: 'input', from: undefined, to: ['text', 'image'] },
  ]
  const next = applyCapabilityChanges(rows, changes)
  assert.deepEqual(next[0], { id: 'relay-chat', name: 'Relay', contextWindow: 1000000, maxTokens: 4096, input: ['text', 'image'] })
  assert.equal(next[1], rows[1])
  // 原行和清单里的值都不被改坏。
  assert.deepEqual(rows[0], { id: 'relay-chat', name: 'Relay', contextWindow: 128000, maxTokens: 4096 })
  assert.deepEqual(changes[1].to, ['text', 'image'])
  assert.notEqual(next[0].input, changes[1].to)
})

test('DeepSeek 去掉图片输入时，一并去掉图片的上限字段（适配器在没有图片输入时会拒绝它们）', () => {
  const rows = [{ id: 'ds-chat', inputModalities: ['text', 'image'], imagePixelBudget: 1000, imageMaxBytes: 2000, maxTokens: 8 }]
  const next = applyCapabilityChanges(rows, [{ provider: 'p', model: 'ds-chat', field: 'inputModalities', from: ['text', 'image'], to: ['text'] }])
  assert.deepEqual(next, [{ id: 'ds-chat', inputModalities: ['text'], maxTokens: 8 }])
})

test('清单合并：按提供商分组，统计模型数和改动处数，查不到数据的模型单独列出', () => {
  const plan = planCapabilityUpdate([
    { provider: 'relay', rows: [{ id: 'relay-chat', contextWindow: 128000, maxTokens: 4096, input: ['text'], reasoningEfforts: null }] },
    { provider: 'other', rows: [{ id: 'plain-chat', contextWindow: 128000, input: ['text'], maxTokens: 1 }, { id: 'nobody-knows' }] },
  ], DATA)
  assert.deepEqual(plan.groups.map(group => [group.target.provider, group.changes.map(change => change.field), group.unknown.map(item => item.model)]), [
    ['relay', ['contextWindow', 'input', 'reasoningEfforts'], []],
    ['other', [], ['nobody-knows']],
  ])
  // relay-chat 三处改动；plain-chat 三个字段都一致，不列出；nobody-knows 查不到。
  assert.equal(plan.changes, 3)
  assert.equal(plan.models, 1)
  assert.deepEqual(plan.unknown, [{ provider: 'other', model: 'nobody-knows' }])
  assert.equal(plan.groups[0].changes[0].to, 1000000)
  assert.deepEqual(plan.groups[0].changes[2].to, { low: 'low', high: 'high', max: 'max' })
})

test('最大输出 token 数永远不出现在清单里，也永远不改：行里的值和能力数据里的不一样也不动', () => {
  const plan = planCapabilityUpdate([{ provider: 'relay', rows: [{ id: 'relay-chat', contextWindow: 1, maxTokens: 7 }] }], DATA)
  // 能力数据里的最大输出是 131072，行里是 7：清单里没有 maxTokens，只有另外三个字段。
  assert.equal(plan.changes, 3)
  assert.deepEqual(plan.groups[0].changes.map(change => change.field), ['contextWindow', 'input', 'reasoningEfforts'])
  const next = applyCapabilityChanges([{ id: 'relay-chat', contextWindow: 1, maxTokens: 7 }], plan.groups[0].changes)
  assert.equal(next[0].maxTokens, 7)
  // 就算清单里混进了 maxTokens（后端以后改了），也不认。
  const forced = applyCapabilityChanges([{ id: 'relay-chat', maxTokens: 7 }], [{ provider: 'relay', model: 'relay-chat', field: 'maxTokens', from: 7, to: 131072 }])
  assert.equal(forced[0].maxTokens, 7)
})

test('协议只收某几档（Gemini API）时，能力数据里的档位对不上就不列、不改；对得上照列', () => {
  const gemini = { levels: ['minimal', 'low', 'medium', 'high'], levelsOnly: true }
  const blocked = planCapabilityUpdate([{ provider: 'relay', rows: [{ id: 'relay-chat', contextWindow: 1, input: ['text'], reasoningEfforts: {} }], levelsFor: () => gemini }], DATA)
  assert.deepEqual(blocked.groups[0].changes.map(change => change.field), ['contextWindow', 'input'])
  const fits = { ...DATA, modelsDev: { ...DATA.modelsDev, models: { 'relay-chat': { contextWindow: 1, input: ['text'], reasoningEfforts: { low: 'low', high: 'high' } } } } }
  const allowed = planCapabilityUpdate([{ provider: 'relay', rows: [{ id: 'relay-chat', contextWindow: 1, input: ['text'], reasoningEfforts: {} }], levelsFor: () => gemini }], fits)
  assert.deepEqual(allowed.groups[0].changes.map(change => change.field), ['reasoningEfforts'])
})

test('没有能力数据时照随包的那一份算', () => {
  const plan = planCapabilityUpdate([{ provider: 'deepseek', rows: [{ id: 'deepseek-v4.1-flash', contextWindow: 128000, input: ['text'], reasoningEfforts: {} }] }], undefined)
  assert.deepEqual(plan.groups[0].changes.map(change => [change.field, change.to]), [
    ['contextWindow', 1000000],
    ['input', ['text', 'image']],
    ['reasoningEfforts', { low: 'low', high: 'high', max: 'max' }],
  ])
})

test('数据日期：随包的 YYYY-MM-DD 和现抓的 ISO 时间都写成 MM-DD', () => {
  assert.equal(capabilityDate('2026-12-10'), '12-10')
  const at = new Date('2026-12-10T08:30:00.000Z')
  assert.equal(capabilityDate('2026-12-10T08:30:00.000Z'), `${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`)
  assert.equal(capabilityDate('12 月 10 日'), '12 月 10 日')
})
