/**
 * feat#277 撤回 feat#274 的「MiniMax M Plan」卡片：M Plan 和按量计费用同一套 API 地址，订阅 Key（sk-cp- 开头）也填在原来的「MiniMax」卡片上。
 * 前半测目录（catalog.js）：没有 M Plan 这一家和它的预设、常用里 MiniMax 后面直接是火山方舟、MiniMax 的说明和获取 API 密钥的链接、搜索、
 * 用旧卡片建的提供商怎么显示、火山方舟照旧；后半在替身 React 里跑构建好的 lib/client.js，DSH 的接口全是假的。额度那一半在 test/quota-m-plan.test.mjs。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadClient, textOf } from './react-harness.mjs'
import { FAMILIES, PRESETS, entriesIn, pickerEntries, presetFamilyOf, presetMatching, routeMeta, searchEntries } from '../src/client/model-settings/catalog.js'

const familyOf = id => FAMILIES.find(family => family.id === id)
const ids = entries => entries.map(entry => entry.family.id)

/** MiniMax 填写页站点下面的说明。 */
const MINIMAX_NOTE = 'M Plan 的 API 密钥（套餐详情页里的订阅 Key，以 sk-cp- 开头）也在这里填写。它与按量计费的 API 密钥不通用，每个站点只能填写其中一种。'
/** 两个站点的套餐详情页（订阅 Key 在这里取）。 */
const CN_PLAN_PAGE = 'https://platform.minimax.cn/console/plan'
const INTL_PLAN_PAGE = 'https://platform.minimax.io/console/plan'

/** DSH 目录里的一行（catalog.js 的写法）。 */
const row = (provider, extra = {}) => ({ provider, configured: false, ...extra })
const DIRECTORY = [
  row('deepseek-official', { configured: true }), row('zai-coding-cn'), row('moonshotai-cn'), row('opencode-go'),
  row('minimax-cn'), row('minimax'), row('openai'), row('google'), row('anthropic'), row('xai'),
]

test('feat#277 目录：没有「MiniMax M Plan」这一家和它的两种预设；预设只剩火山方舟三种，MiniMax 的 API 地址都不算预设', () => {
  assert.equal(familyOf('minimax-m-plan'), undefined)
  assert.deepEqual(PRESETS.map(preset => [preset.route, presetFamilyOf(preset).id]), [['ark-agent-plan', 'ark'], ['ark-coding-plan', 'ark'], ['ark', 'ark']])
  for (const url of ['https://api.minimax.cn/anthropic', 'https://api.minimax.io/anthropic', 'https://api.minimaxi.com/anthropic']) assert.equal(presetMatching(url), undefined, url)
  assert.equal(ids(entriesIn(pickerEntries(DIRECTORY), 'all')).includes('minimax-m-plan'), false)
})

test('feat#277 常用：MiniMax 后面直接是火山方舟，没有 MiniMax M Plan；MiniMax 还是国内、国际两条线路', () => {
  const entries = pickerEntries(DIRECTORY)
  const common = entriesIn(entries, 'common')
  assert.equal(ids(common).includes('minimax-m-plan'), false)
  assert.equal(ids(common).indexOf('ark'), ids(common).indexOf('minimax') + 1)
  assert.deepEqual(common.find(entry => entry.family.id === 'minimax').variants.map(variant => [variant.label, variant.route, variant.added]),
    [['国内', 'minimax-cn', false], ['国际', 'minimax', false]])
})

test('feat#277 MiniMax 卡片：站点下面写明订阅 Key 也填在这里、与按量计费的 API 密钥不通用、每个站点只能填一种；两条线路的获取 API 密钥指向各自的套餐详情页', () => {
  const minimax = familyOf('minimax')
  assert.equal(minimax.variantNote, MINIMAX_NOTE)
  assert.deepEqual(minimax.variants.map(variant => [variant.route, variant.keyUrl]), [['minimax-cn', CN_PLAN_PAGE], ['minimax', INTL_PLAN_PAGE]])
  // 详情页的「获取 API 密钥」按 routeMeta 给的链接。
  assert.deepEqual(['minimax-cn', 'minimax'].map(route => routeMeta(route).keyUrl), [CN_PLAN_PAGE, INTL_PLAN_PAGE])
})

test('feat#277 搜索：m plan、mplan 也找到 MiniMax', () => {
  const all = entriesIn(pickerEntries(DIRECTORY), 'all')
  for (const query of ['m plan', 'MPlan', 'minimax', '稀宇']) assert.deepEqual(ids(searchEntries(all, query)), ['minimax'], query)
})

test('feat#277 用 feat#274 的卡片建的 M Plan 提供商按普通的自定义提供商列出（显示名称、灰色字母方块），不算 MiniMax 已添加；火山方舟的照旧算方舟那一种', () => {
  const oldCard = { displayName: 'MiniMax M Plan 国内', defaultBaseURL: 'https://api.minimax.cn/anthropic' }
  const arkCard = { displayName: '我的方舟', defaultBaseURL: 'https://ark.cn-beijing.volces.com/api/coding/v3' }
  const entries = pickerEntries([...DIRECTORY, row('minimax-m-plan-cn', { configured: true, declared: true, ...oldCard }), row('my-ark', { configured: true, declared: true, ...arkCard })])
  const custom = entries.find(entry => entry.family.id === 'minimax-m-plan-cn')
  assert.deepEqual([custom.kind, custom.name, custom.family.color, custom.family.initials, custom.variants[0].domain, custom.variants[0].added],
    ['custom', 'MiniMax M Plan 国内', '#5a5d64', 'MM', 'api.minimax.cn', true])
  assert.equal(routeMeta('minimax-m-plan-cn', oldCard).keyUrl, undefined)
  assert.deepEqual(entries.find(entry => entry.family.id === 'minimax').variants.map(variant => variant.added), [false, false])
  // 火山方舟：地址相同的自定义提供商算那一种已添加、不单列，图标和获取 API 密钥的页面是方舟的。
  assert.deepEqual(entries.find(entry => entry.family.id === 'ark').variants.map(variant => [variant.label, variant.added, variant.provider]),
    [['Agent Plan', false, undefined], ['Coding Plan', true, 'my-ark'], ['API', false, undefined]])
  assert.equal(entries.some(entry => entry.family.id === 'my-ark'), false)
  const arkMeta = routeMeta('my-ark', arkCard)
  assert.deepEqual([arkMeta.color, arkMeta.initials, arkMeta.keyUrl], ['#1664ff', '方', 'https://ark.volcengine.com/region:cn-beijing/apikey'])
})

// ---- 页面 ----

const CLIENT = new URL('../lib/client.js', import.meta.url)
const t = (key, params) => (params === undefined ? key : `${key} ${JSON.stringify(params)}`)
const getPath = (value, path) => path.reduce((at, key) => (typeof at === 'object' && at !== null ? at[key] : undefined), value)
const schema = {
  rehydrate: value => value,
  nodeAtPath: (_, path) => (path.at(-1) === 'api' ? { type: 'union', list: [{ value: 'openai-completions' }, { value: 'anthropic-messages' }] } : undefined),
  getPath,
}

/** pi-ai 目录里的一行（feat190-client 的写法）。 */
function piRow(provider) {
  return {
    entry: { provider, displayName: provider, settingsNs: 'llm-pi-ai', settingsPath: ['providers', provider], active: false,
      nativeAuth: { env: [`${provider.toUpperCase().replaceAll('-', '_')}_API_KEY`], oauth: false } },
    configured: false, removable: false, credentialChecks: {},
  }
}
const official = { entry: { provider: 'deepseek-official', displayName: 'DeepSeek', settingsNs: 'llm-deepseek', settingsPath: [], active: true },
  configured: true, removable: false, apiKeyEnv: 'DEEPSEEK_API_KEY', credential: { configured: true, source: 'file', writable: true } }
const snapshotOf = rows => ({
  status: 'ready', writable: true, checks: new Map(), rows, catalog: { groups: [] },
  namespaces: new Map([['llm-pi-ai', { ns: 'llm-pi-ai', revision: 3, schema: {}, value: { providers: {} }, user: { providers: {} }, base: {} }], ['llm-deepseek', { ns: 'llm-deepseek', revision: 1 }]]),
})
const directory = () => [official, ...['zai-coding-cn', 'moonshotai-cn', 'opencode-go', 'minimax-cn', 'minimax', 'openai', 'google', 'anthropic', 'xai'].map(piRow)]

function mount(t0, component, props) {
  const client = loadClient(CLIENT)
  const calls = []
  const goes = []
  const app = {
    t, schema, memory: {}, ctx: { locale: { getSnapshot: () => ({ active: 'zh' }) } },
    ops: {
      async writeSettings(ns, ops) { calls.push(['write', ops[0].path.join('.'), ops[0].value]); return { kind: 'written', view: {} } },
      async storeCredential(ref, value) { calls.push(['store', ref, value]); return undefined },
      async discoverModels() { return { kind: 'refused', message: 'offline' } },
    },
    store: { async load() { calls.push(['load']) }, getSnapshot: () => props.snapshot },
  }
  const react = client.react
  react.mount(react.React.createElement(client.get(component), { app, go: next => goes.push(next), ...props }))
  t0.after(() => react.unmount())
  return { client, react, calls, goes }
}

test('feat#277 模型页的常用：MiniMax 后面直接是火山方舟；MiniMax 的两个按钮是国内、国际，点「国内」进它的填写页', async (t0) => {
  const { react, goes } = mount(t0, 'ListPage', { snapshot: snapshotOf(directory()) })
  await react.settle()
  const entries = react.all(node => node.type === 'li' && typeof node.props['data-entry'] === 'string').map(node => node.props['data-entry'])
  assert.equal(entries.includes('minimax-m-plan'), false)
  assert.equal(entries.indexOf('ark'), entries.indexOf('minimax') + 1)
  const card = react.one(node => node.type === 'li' && node.props['data-entry'] === 'minimax', 'MiniMax 那一行')
  const chips = react.all(node => node.type === 'button' && node.props.className === 'dms-chip' && card.contains(node))
  assert.deepEqual(chips.map(textOf), ['国内', '国际'])
  react.fire(chips[0], 'onClick')
  assert.deepEqual(goes, [{ page: 'fill', family: 'minimax', route: 'minimax-cn' }])
})

test('feat#277 MiniMax 的填写页：站点下面是订阅 Key 的说明，获取 API 密钥跟着站点指向套餐详情页；填的订阅 Key 存进这条路由自己的凭据名', async (t0) => {
  const snapshot = snapshotOf(directory())
  const client = loadClient(CLIENT)
  const entry = client.get('pickerEntries')(client.get('catalogRows')(snapshot)).find(item => item.family.id === 'minimax')
  const { react, calls, goes } = mount(t0, 'FillStep', { snapshot, entry, route: 'minimax-cn' })
  await react.settle()
  const sites = () => react.one(node => node.type === 'ui.SegmentedControl', '站点')
  const keyLink = () => react.one(node => node.type === 'a' && node.props.className === 'dms-link', '获取 API 密钥')
  assert.equal(sites().props.value, 'minimax-cn')
  assert.equal(react.all(node => node.props?.className === 'dms-hint' && textOf(node) === MINIMAX_NOTE).length, 1)
  assert.equal(keyLink().props.href, CN_PLAN_PAGE)
  assert.equal(textOf(keyLink()), 'keyGet')
  sites().props.onChange('minimax')
  await react.settle()
  assert.equal(keyLink().props.href, INTL_PLAN_PAGE)
  sites().props.onChange('minimax-cn')
  await react.settle()
  react.fire(react.one(node => node.type === 'input' && node.props.className === 'dms-keyinput', '密钥输入'), 'onChange', { target: { value: 'sk-cp-test' } })
  await react.settle()
  react.fire(react.one(node => node.type === 'ui.Button' && textOf(node) === 'addAction', '「添加」'), 'onClick')
  await react.settle()
  // 余额与额度按这条路由的凭据名（MINIMAX_CN_API_KEY）读到同一把密钥。
  assert.deepEqual(calls.slice(0, 2), [['write', 'providers.minimax-cn', { apiKeyEnv: 'MINIMAX_CN_API_KEY' }], ['store', 'MINIMAX_CN_API_KEY', 'sk-cp-test']])
  assert.deepEqual(goes.at(-1), { page: 'detail', provider: 'minimax-cn', saved: 'minimax-cn' })
})
