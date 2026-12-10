/**
 * 切换模型提示（feat#325）的测试：出现规则的纯函数各组合、压缩回答的四种情况、模型显示名、「不再提示」的读写，
 * 以及 dock 条目的注册参数（有 id、没有 key）、抽屉的三个操作、换了一对就清掉红字、底色用随主题变的变量、
 * 模型页开关的可见文字、要重新读入的量与门槛、正文和数字格式、压缩不了时只显示一句说明然后收起、
 * 压缩后还没有新请求时校正虚高的数字。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  MODEL_SWITCH_ALREADY_SHORT_TOKENS, MODEL_SWITCH_HINT_KEY,
  modelSwitchBodyText, modelSwitchCachedView, modelSwitchCatalogName, modelSwitchCompactOutcome, modelSwitchCompactionEnd,
  modelSwitchCompactionSinceUsage, modelSwitchCorrectedReload,
  modelSwitchFailureText, modelSwitchHintOff,
  modelSwitchPairKey, modelSwitchParseCompact, modelSwitchReadView, modelSwitchReloadText, modelSwitchReloadTokens,
  modelSwitchRunCompact, modelSwitchSameRoute, modelSwitchShouldShow, modelSwitchWriteHintOff,
} from '../src/client/model-switch-model.js'
import { Config as modelSwitchRowConfig, apply as applyModelSwitchRow } from '../lib/model-switch.js'
import { enabledFeatures } from '../lib/features.js'
import { createMemoryStorage, createWindow, loadClient, textOf } from './react-harness.mjs'

const CLIENT = new URL('../lib/client.js', import.meta.url)

const DEEPSEEK = { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'high' }
const MINIMAX = { provider: 'minimax', model: 'minimax-m4' }
const GLM = { provider: 'glm', model: 'glm-4.6' }

/** 已经不再显示的那一组键（压缩成功过，或压缩不了）。 */
const done = (...keys) => new Set(keys)

// ---------- 出现规则 ----------

test('出现：lastUsed 和 next 都有，而且提供商或模型不同', () => {
  assert.equal(modelSwitchShouldShow({ lastUsed: DEEPSEEK, next: MINIMAX }), true)
  // 同一个模型 ID 换提供商也算换了模型。
  assert.equal(modelSwitchShouldShow({ lastUsed: DEEPSEEK, next: { provider: 'other', model: 'deepseek-chat' } }), true)
  // 同一对换回别的模型再换回来：每一对各自算。
  assert.equal(modelSwitchShouldShow({ lastUsed: MINIMAX, next: GLM }), true)
})

test('不出现：只改推理等级、lastUsed 为空、next 为空、投影读不到', () => {
  // 只改推理等级：提供商和模型都一样。
  assert.equal(modelSwitchShouldShow({ lastUsed: DEEPSEEK, next: { ...DEEPSEEK, reasoningEffort: 'low' } }), false)
  assert.equal(modelSwitchShouldShow({ lastUsed: { provider: 'deepseek', model: 'deepseek-chat' }, next: DEEPSEEK }), false)
  // 还没发过消息：lastUsed 为空。
  assert.equal(modelSwitchShouldShow({ lastUsed: null, next: MINIMAX }), false)
  assert.equal(modelSwitchShouldShow({ lastUsed: undefined, next: MINIMAX }), false)
  // 没有下一条要用的模型。
  assert.equal(modelSwitchShouldShow({ lastUsed: DEEPSEEK, next: null }), false)
  assert.equal(modelSwitchShouldShow({ lastUsed: DEEPSEEK, next: undefined }), false)
  // 两边都没有，或者投影还没读到。
  assert.equal(modelSwitchShouldShow({ lastUsed: null, next: null }), false)
  assert.equal(modelSwitchShouldShow(undefined), false)
  assert.equal(modelSwitchShouldShow(null), false)
})

test('不出现：关掉了提示；这一对已经不再显示（压缩成功过或压缩不了；换到别的模型算新的一对，照常出现）', () => {
  const view = { lastUsed: DEEPSEEK, next: MINIMAX }
  assert.equal(modelSwitchShouldShow(view, { hintOff: true }), false)
  assert.equal(modelSwitchShouldShow(view, { hintOff: false }), true)
  const pair = modelSwitchPairKey(DEEPSEEK, MINIMAX)
  assert.equal(modelSwitchShouldShow(view, { dismissed: done(pair) }), false)
  // 不再显示的是另一对。
  assert.equal(modelSwitchShouldShow(view, { dismissed: done(modelSwitchPairKey(DEEPSEEK, GLM)) }), true)
  assert.equal(modelSwitchShouldShow({ lastUsed: MINIMAX, next: GLM }, { dismissed: done(pair) }), true)
  // 同一对里只改推理等级：键不看推理等级，仍算不再显示。
  assert.equal(modelSwitchShouldShow({ lastUsed: DEEPSEEK, next: { ...MINIMAX, reasoningEffort: 'low' } }, { dismissed: done(pair) }), false)
  // 没给 dismissed（undefined、null）时照常出现。
  assert.equal(modelSwitchShouldShow(view, { dismissed: undefined }), true)
  assert.equal(modelSwitchShouldShow(view, { dismissed: null }), true)
})

test('这一对的键：按提供商和模型算，不看推理等级；不同对不同键', () => {
  assert.equal(modelSwitchPairKey(DEEPSEEK, MINIMAX), modelSwitchPairKey({ provider: 'deepseek', model: 'deepseek-chat' }, MINIMAX))
  assert.notEqual(modelSwitchPairKey(DEEPSEEK, MINIMAX), modelSwitchPairKey(DEEPSEEK, GLM))
  assert.notEqual(modelSwitchPairKey(DEEPSEEK, MINIMAX), modelSwitchPairKey(MINIMAX, DEEPSEEK))
})

test('同一条路由：不看推理等级；有一边没有时按「两边都没有」算', () => {
  assert.equal(modelSwitchSameRoute(DEEPSEEK, { ...DEEPSEEK, reasoningEffort: 'low' }), true)
  assert.equal(modelSwitchSameRoute(DEEPSEEK, MINIMAX), false)
  assert.equal(modelSwitchSameRoute(DEEPSEEK, { provider: 'other', model: 'deepseek-chat' }), false)
  assert.equal(modelSwitchSameRoute(null, null), true)
  assert.equal(modelSwitchSameRoute(undefined, null), true)
  assert.equal(modelSwitchSameRoute(DEEPSEEK, null), false)
  assert.equal(modelSwitchSameRoute(null, DEEPSEEK), false)
})

test('读投影：形状不对给 undefined；带推理等级的照带；同一个快照读两次给同一个对象', () => {
  assert.deepEqual(modelSwitchReadView({ lastUsed: DEEPSEEK, next: MINIMAX }), { lastUsed: DEEPSEEK, next: MINIMAX })
  assert.deepEqual(modelSwitchReadView({ lastUsed: null, next: MINIMAX }), { lastUsed: null, next: MINIMAX })
  // 推理等级是空串时不带这一项。
  assert.deepEqual(modelSwitchReadView({ lastUsed: { provider: 'p', model: 'm', reasoningEffort: '' }, next: null }),
    { lastUsed: { provider: 'p', model: 'm' }, next: null })
  // 既没有 lastUsed 也没有 next：不是这个投影。
  assert.equal(modelSwitchReadView({}), undefined)
  assert.equal(modelSwitchReadView({ other: 1 }), undefined)
  // 选择本身形状不对：算没有。
  assert.deepEqual(modelSwitchReadView({ lastUsed: { provider: 'p' }, next: 'x' }), { lastUsed: null, next: null })
  assert.equal(modelSwitchReadView(null), undefined)
  assert.equal(modelSwitchReadView('modelSelection'), undefined)
  // 带缓存的版本：同一个原始快照给同一个视图对象。
  const raw = { lastUsed: DEEPSEEK, next: MINIMAX }
  assert.equal(modelSwitchCachedView(raw), modelSwitchCachedView(raw))
  assert.deepEqual(modelSwitchCachedView(raw), modelSwitchReadView(raw))
  assert.equal(modelSwitchCachedView(undefined), undefined)
})

// ---------- 压缩回答 ----------

test('压缩回答：成功、失败带原因、宿主不认识 /compact；只有命令自己报错才算跑过（ran）', () => {
  // 成功：命令跑完了。
  assert.deepEqual(modelSwitchParseCompact({ ok: true, value: { result: { kind: 'success', text: '已压缩' } } }), { ok: true })
  // 宿主拒绝：原因取 error.message，没有就取 error.code；压缩没跑。
  assert.deepEqual(modelSwitchParseCompact({ ok: false, error: { code: 'refused', message: '会话已移除' } }),
    { ok: false, reason: '会话已移除', unknown: false, ran: false })
  assert.deepEqual(modelSwitchParseCompact({ ok: false, error: { code: 'not-idle' } }),
    { ok: false, reason: 'not-idle', unknown: false, ran: false })
  assert.deepEqual(modelSwitchParseCompact({ ok: false }), { ok: false, reason: undefined, unknown: false, ran: false })
  // 宿主不认识 /compact：没有回答体，标成 unknown，没有原因；压缩没跑。
  assert.deepEqual(modelSwitchParseCompact({ ok: true, value: undefined }), { ok: false, reason: undefined, unknown: true, ran: false })
  // 命令自己报错：原因取 result.text；压缩跑过了。
  assert.deepEqual(modelSwitchParseCompact({ ok: true, value: { result: { kind: 'error', text: '没有可压缩的内容' } } }),
    { ok: false, reason: '没有可压缩的内容', unknown: false, ran: true })
  assert.deepEqual(modelSwitchParseCompact({ ok: true, value: { result: { kind: 'error' } } }),
    { ok: false, reason: undefined, unknown: false, ran: true })
  // 别的形状：不是对象、ok 不是 true。
  assert.deepEqual(modelSwitchParseCompact(null), { ok: false, reason: undefined, unknown: false, ran: false })
  assert.deepEqual(modelSwitchParseCompact('done'), { ok: false, reason: undefined, unknown: false, ran: false })
})

test('执行 /compact：按会话和命令发给宿主；抛错时算失败并带上原因', async () => {
  const calls = []
  const execute = async (...args) => { calls.push(args); return { ok: true, value: { result: { kind: 'success' } } } }
  assert.deepEqual(await modelSwitchRunCompact(execute, 's1'), { ok: true })
  assert.deepEqual(calls, [['s1', '/compact', []]])

  assert.deepEqual(await modelSwitchRunCompact(async () => { throw new Error('网络断了') }, 's1'),
    { ok: false, reason: '网络断了', unknown: false, ran: false })
  assert.deepEqual(await modelSwitchRunCompact(async () => { throw 'boom' }, 's1'),
    { ok: false, reason: 'boom', unknown: false, ran: false })
  assert.deepEqual(await modelSwitchRunCompact(async () => { throw {} }, 's1'),
    { ok: false, reason: undefined, unknown: false, ran: false })
  // 宿主不认识 /compact 也走同一条路。
  assert.deepEqual(await modelSwitchRunCompact(async () => ({ ok: true, value: undefined }), 's1'),
    { ok: false, reason: undefined, unknown: true, ran: false })
  // 命令自己报错：压缩跑过了。
  assert.deepEqual(await modelSwitchRunCompact(async () => ({ ok: true, value: { result: { kind: 'error', text: '压不了' } } }), 's1'),
    { ok: false, reason: '压不了', unknown: false, ran: true })
})

// ---------- 模型显示名 ----------

test('模型显示名：按提供商和模型从目录里找，找不到就用模型 ID', () => {
  const catalog = {
    groups: [
      { id: 'deepseek', name: 'DeepSeek', models: [{ id: 'deepseek-chat', name: 'DeepSeek-V4.1-Flash-Thinking' }] },
      { id: 'minimax', name: 'MiniMax', models: [{ id: 'minimax-m4', name: 'MiniMax-M4' }] },
    ],
  }
  assert.equal(modelSwitchCatalogName(catalog, MINIMAX), 'MiniMax-M4')
  assert.equal(modelSwitchCatalogName(catalog, DEEPSEEK), 'DeepSeek-V4.1-Flash-Thinking')
  // 目录里没有这个提供商、这个模型、目录本身读不到：都用模型 ID。
  assert.equal(modelSwitchCatalogName(catalog, GLM), 'glm-4.6')
  assert.equal(modelSwitchCatalogName(catalog, { provider: 'deepseek', model: 'other' }), 'other')
  assert.equal(modelSwitchCatalogName(undefined, MINIMAX), 'minimax-m4')
  assert.equal(modelSwitchCatalogName({ groups: 'x' }, MINIMAX), 'minimax-m4')
  assert.equal(modelSwitchCatalogName(catalog, null), '')
})

// ---------- 「不再提示」 ----------

test('「不再提示」：读写同一个键，默认打开', () => {
  const storage = createMemoryStorage()
  assert.equal(modelSwitchHintOff(storage), false)
  assert.equal(modelSwitchHintOff(undefined), false)
  assert.equal(modelSwitchWriteHintOff(storage, true), true)
  assert.equal(storage.getItem(MODEL_SWITCH_HINT_KEY), '1')
  assert.equal(modelSwitchHintOff(storage), true)
  // 模型页的开关把它打开。
  assert.equal(modelSwitchWriteHintOff(storage, false), true)
  assert.equal(storage.getItem(MODEL_SWITCH_HINT_KEY), '0')
  assert.equal(modelSwitchHintOff(storage), false)
  // 别的值不算关掉。
  storage.setItem(MODEL_SWITCH_HINT_KEY, 'yes')
  assert.equal(modelSwitchHintOff(storage), false)
  // 存储读不到、写不进去时不抛错。
  assert.equal(modelSwitchHintOff({ getItem: () => { throw new Error('denied') } }), false)
  assert.equal(modelSwitchWriteHintOff({ setItem: () => { throw new Error('denied') } }, true), false)
})

test('红字：带原因写「…失败：{原因}」，没有原因只写「…失败」', () => {
  const t = (key, params = {}) => (key === 'modelSwitch.compactFailed' ? `压缩失败：${params.reason}`
    : key === 'modelSwitch.revertFailed' ? `换回失败：${params.reason}`
      : key === 'modelSwitch.compactFailedBare' ? '压缩失败'
        : key === 'modelSwitch.revertFailedBare' ? '换回失败' : key)
  assert.equal(modelSwitchFailureText(t, 'compact', '会话已移除'), '压缩失败：会话已移除')
  assert.equal(modelSwitchFailureText(t, 'compact', undefined), '压缩失败')
  assert.equal(modelSwitchFailureText(t, 'compact', ''), '压缩失败')
  assert.equal(modelSwitchFailureText(t, 'revert', '模型不可用'), '换回失败：模型不可用')
  assert.equal(modelSwitchFailureText(t, 'revert', undefined), '换回失败')
})

// ---------- 注册检查和抽屉 ----------

/** 系统开了「减少动态效果」的窗口替身：收回时不做动画，直接卸载。 */
function quietWindow() {
  return { ...createWindow(), matchMedia: () => ({ matches: true }) }
}

/** 假的客户端上下文：记下槽位注册，宿主接口由测试给。 */
function fakeCtx({ execute, selectModel, catalog, binding, locale } = {}) {
  const entries = []
  const ctx = {
    slots: {
      inject: (_name, make) => make(),
      register: (info, render) => {
        const entry = { info, render, disposed: false }
        entries.push(entry)
        return () => { entry.disposed = true }
      },
    },
    remote: {
      session: {
        modelCatalog: async () => (catalog === undefined ? { ok: true, value: { groups: [] } } : { ok: true, value: catalog }),
        selectModel: selectModel ?? (async () => ({ ok: true })),
      },
      commands: { execute: execute ?? (async () => ({ ok: true, value: { result: { kind: 'success' } } })) },
    },
    sessions: { binding: () => binding },
  }
  // 宿主有 locale 时才给；不给表示读不到界面语言。
  if (locale !== undefined) ctx.locale = { getSnapshot: () => ({ active: locale }) }
  return { ctx, entries }
}

/** 假的宿主配置路由：按门槛回答 GET api/dsh-workbench.model-switch.config。 */
function configFetch(minReloadTokens = 20000) {
  return async (path) => {
    assert.equal(path, 'api/dsh-workbench.model-switch.config')
    return { ok: true, json: async () => ({ minReloadTokens }) }
  }
}

/**
 * 在替身 React 里挂上这一行的 dock 条目，返回渲染、找节点和撤销的方法。
 * lang 是宿主 locale 的 active（默认 'zh'；null 表示宿主没有 locale）；dictionary 选词典（默认跟着 lang，lang 为 null 时是中文）。
 */
function mountDock({ view, pressure, breakdown, asked, execute, selectModel, catalog, binding, hintOff = false, fetch = configFetch(), lang = 'zh', dictionary = lang === 'en' ? 'en' : 'zh' } = {}) {
  const storage = createMemoryStorage()
  if (hintOff) storage.setItem(MODEL_SWITCH_HINT_KEY, '1')
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true })
  const client = loadClient(CLIENT, { window: quietWindow(), fetch })
  const words = client.get(dictionary === 'en' ? 'MODEL_SWITCH_EN' : 'MODEL_SWITCH_ZH')
  const t = (key, params = {}) => (words[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? ''))
  const { ctx, entries } = fakeCtx({ execute, selectModel, catalog, binding, locale: lang ?? undefined })
  const app = { ctx, t }
  const dispose = client.get('FEATURE_UI')['model-switch'](app)
  const dock = entries.find(entry => entry.info.name === 'conversation.input.dock')
  const react = client.react
  const projections = { modelSelection: view, contextPressure: pressure, contextBreakdown: breakdown }
  const useProjection = (name) => { asked?.push(name); return projections[name] }
  react.mount(dock.render({ sessionId: 's1', useProjection }))
  return {
    client, react, storage, entries, dock, dispose, useProjection,
    drawer: () => react.all(node => node.props['data-testid'] === 'dwb-model-switch')[0],
    buttons: () => react.all(node => node.type === 'ui.Button'),
    status: () => react.all(node => node.props.className === 'dwb-msw-status')[0],
    bodies: () => react.all(node => node.props.className === 'dwb-msw-text'),
    text: () => textOf(react.all(node => node.type === 'section')[0] ?? { children: [] }),
  }
}

test('dock 注册参数：有 id（dsh-workbench-model-switch）、没有 key；撤销时注销', () => {
  const { entries, dock, dispose } = mountDock({ view: { lastUsed: DEEPSEEK, next: MINIMAX } })
  assert.equal(entries.filter(entry => entry.info.name === 'conversation.input.dock').length, 1)
  assert.equal(dock.info.id, 'dsh-workbench-model-switch')
  // list 插槽写成 key 整个客户端入口会激活失败（dsh-muse 踩过）。
  assert.equal(dock.info.key, undefined)
  assert.equal(dock.info.order, 200)
  dispose()
  assert.equal(dock.disposed, true)
})

test('抽屉：换了模型才出现；点「不再提示」记下键并收回', async () => {
  const view = { lastUsed: DEEPSEEK, next: MINIMAX }
  const harness = mountDock({ view, catalog: { groups: [{ id: 'minimax', name: 'MiniMax', models: [{ id: 'minimax-m4', name: 'MiniMax-M4' }] }] } })
  await harness.react.settle()
  assert.ok(harness.drawer(), '换了模型应当出现抽屉')
  assert.equal(harness.drawer().props['data-open'], '')
  // 正文里是模型菜单里显示的名字；「换回」后面是上一个模型。
  assert.match(harness.text(), /MiniMax-M4 没有这段对话的缓存，需要重新读取前面的全部内容，会导致切换后的第一条消息用量增加，压缩能减少这部分用量。/)
  assert.match(harness.text(), /换回 deepseek-chat/)
  assert.deepEqual(harness.buttons().map(node => node.props.disabled), [false, false, false])

  const never = harness.buttons()[2]
  harness.react.fire(never, 'onClick')
  await harness.react.settle()
  assert.equal(harness.storage.getItem(MODEL_SWITCH_HINT_KEY), '1')
  assert.equal(harness.drawer(), undefined, '点「不再提示」后抽屉收回')
})

test('抽屉：只改推理等级、还没发过消息、关掉了提示都不出现', async () => {
  for (const view of [
    { lastUsed: DEEPSEEK, next: { ...DEEPSEEK, reasoningEffort: 'low' } },
    { lastUsed: null, next: MINIMAX },
    { lastUsed: DEEPSEEK, next: null },
    undefined,
  ]) {
    const harness = mountDock({ view })
    await harness.react.settle()
    assert.equal(harness.drawer(), undefined, JSON.stringify(view))
  }
  const off = mountDock({ view: { lastUsed: DEEPSEEK, next: MINIMAX }, hintOff: true })
  await off.react.settle()
  assert.equal(off.drawer(), undefined, '关掉了提示不出现')
})

test('抽屉：压缩时显示「正在压缩…」且三个按钮不能点；成功后收回', async () => {
  let release
  const execute = () => new Promise(resolve => { release = resolve })
  const harness = mountDock({ view: { lastUsed: DEEPSEEK, next: MINIMAX }, execute })
  await harness.react.settle()
  harness.react.fire(harness.buttons()[0], 'onClick')
  await harness.react.settle()
  assert.equal(textOf(harness.status()), '正在压缩…')
  assert.deepEqual(harness.buttons().map(node => node.props.disabled), [true, true, true])
  assert.ok(harness.drawer(), '压缩中抽屉留着')

  release({ ok: true, value: { result: { kind: 'success' } } })
  await harness.react.settle()
  assert.equal(harness.drawer(), undefined, '压缩成功后抽屉收回')
})

test('抽屉：压缩失败显示红字「压缩失败：{原因}」，按钮恢复；宿主不认识 /compact 时只写「压缩失败」', async () => {
  const failed = mountDock({
    view: { lastUsed: DEEPSEEK, next: MINIMAX },
    execute: async () => ({ ok: false, error: { code: 'refused', message: '会话已移除' } }),
  })
  await failed.react.settle()
  failed.react.fire(failed.buttons()[0], 'onClick')
  await failed.react.settle()
  assert.equal(textOf(failed.status()), '压缩失败：会话已移除')
  assert.equal(failed.status().props['data-tone'], 'error')
  assert.deepEqual(failed.buttons().map(node => node.props.disabled), [false, false, false])
  assert.ok(failed.drawer(), '压缩失败后抽屉留着，可以再点一次')

  const unknown = mountDock({
    view: { lastUsed: DEEPSEEK, next: MINIMAX },
    execute: async () => ({ ok: true, value: undefined }),
  })
  await unknown.react.settle()
  unknown.react.fire(unknown.buttons()[0], 'onClick')
  await unknown.react.settle()
  assert.equal(textOf(unknown.status()), '压缩失败')
  assert.ok(unknown.drawer())

  const thrown = mountDock({
    view: { lastUsed: DEEPSEEK, next: MINIMAX },
    execute: async () => { throw new Error('网络断了') },
  })
  await thrown.react.settle()
  thrown.react.fire(thrown.buttons()[0], 'onClick')
  await thrown.react.settle()
  assert.equal(textOf(thrown.status()), '压缩失败：网络断了')
})

test('抽屉：「换回」用 lastUsed 的值（带推理等级）换回原模型；失败时写红字', async () => {
  const requests = []
  const selectModel = async (request) => { requests.push(request); return { ok: true } }
  const harness = mountDock({ view: { lastUsed: DEEPSEEK, next: MINIMAX }, selectModel })
  await harness.react.settle()
  harness.react.fire(harness.buttons()[1], 'onClick')
  await harness.react.settle()
  assert.deepEqual(requests, [{ sessionId: 's1', provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'high' }])
  // 换回成功后投影自己跟上：next 变成原来的模型，抽屉随之收回。
  harness.react.update(harness.dock.render({ sessionId: 's1', useProjection: () => ({ lastUsed: DEEPSEEK, next: DEEPSEEK }) }))
  await harness.react.settle()
  assert.equal(harness.drawer(), undefined, '换回成功后投影跟上，抽屉收回')

  const refused = mountDock({
    view: { lastUsed: { provider: 'deepseek', model: 'deepseek-chat' }, next: MINIMAX },
    selectModel: async () => ({ ok: false, error: { code: 'unavailable', message: '模型不可用' } }),
  })
  await refused.react.settle()
  refused.react.fire(refused.buttons()[1], 'onClick')
  await refused.react.settle()
  assert.equal(textOf(refused.status()), '换回失败：模型不可用')
  assert.ok(refused.drawer())
})

test('抽屉：别的窗口改了「不再提示」跟着变；这一对压缩成功过之后不再出现', async () => {
  const harness = mountDock({ view: { lastUsed: DEEPSEEK, next: MINIMAX } })
  await harness.react.settle()
  assert.ok(harness.drawer())
  // 别的窗口把提示关掉。
  harness.storage.setItem(MODEL_SWITCH_HINT_KEY, '1')
  harness.client.window.dispatchEvent({ type: 'storage', key: MODEL_SWITCH_HINT_KEY })
  await harness.react.settle()
  assert.equal(harness.drawer(), undefined, '别的窗口关掉后跟着收回')
  // 再打开：同一个窗口里照常出现。
  harness.storage.setItem(MODEL_SWITCH_HINT_KEY, '0')
  harness.client.window.dispatchEvent({ type: 'storage', key: MODEL_SWITCH_HINT_KEY })
  await harness.react.settle()
  assert.ok(harness.drawer(), '别的窗口重新打开后跟着出现')

  // 这一对压缩成功过：抽屉收回后不再出现；换到别的模型算新的一对。
  harness.react.fire(harness.buttons()[0], 'onClick')
  await harness.react.settle()
  assert.equal(harness.drawer(), undefined)
  harness.react.update(harness.dock.render({ sessionId: 's1', useProjection: () => ({ lastUsed: DEEPSEEK, next: MINIMAX }) }))
  await harness.react.settle()
  assert.equal(harness.drawer(), undefined, '这一对压缩成功过，不再出现')
  harness.react.update(harness.dock.render({ sessionId: 's1', useProjection: () => ({ lastUsed: DEEPSEEK, next: GLM }) }))
  await harness.react.settle()
  assert.ok(harness.drawer(), '换到别的模型算新的一对，照常出现')
})

test('抽屉：换了模型（这一对变了）就清掉上一对的红字；只改推理等级不算换了一对', async () => {
  const harness = mountDock({
    view: { lastUsed: DEEPSEEK, next: MINIMAX },
    execute: async () => ({ ok: false, error: { code: 'refused', message: '会话已移除' } }),
  })
  await harness.react.settle()
  harness.react.fire(harness.buttons()[0], 'onClick')
  await harness.react.settle()
  assert.equal(textOf(harness.status()), '压缩失败：会话已移除')

  // 只改推理等级：还是这一对，红字留着。
  harness.react.update(harness.dock.render({
    sessionId: 's1', useProjection: () => ({ lastUsed: DEEPSEEK, next: { ...MINIMAX, reasoningEffort: 'low' } }),
  }))
  await harness.react.settle()
  assert.ok(harness.drawer())
  assert.equal(textOf(harness.status()), '压缩失败：会话已移除', '只改推理等级不算换了一对')

  // 换到别的模型：新的一对，上一对的红字不带过来。
  harness.react.update(harness.dock.render({ sessionId: 's1', useProjection: () => ({ lastUsed: DEEPSEEK, next: GLM }) }))
  await harness.react.settle()
  assert.ok(harness.drawer(), '新的一对照常出现')
  assert.equal(harness.status(), undefined, '新的一对不带上一对的红字')

  // 再换回原来那一对：清掉的红字不会又冒出来。
  harness.react.update(harness.dock.render({ sessionId: 's1', useProjection: () => ({ lastUsed: DEEPSEEK, next: MINIMAX }) }))
  await harness.react.settle()
  assert.ok(harness.drawer())
  assert.equal(harness.status(), undefined, '换回原来那一对也没有红字')
})

test('抽屉底色：随主题变的 DSH 变量，不用不随主题变的 static 色', () => {
  const css = loadClient(CLIENT, { window: quietWindow() }).get('MODEL_SWITCH_CSS')
  assert.match(css, /background:var\(--dsw-specific-login-input\)/)
  // static 色不随主题变：浅色主题下会在白色输入框后面垫出一整块黑。
  assert.doesNotMatch(css, /--dsw-static-/)
})

test('模型页的开关：看得见的文字加开关，包在一个 label 里；点开关写同一个键', async () => {
  const storage = createMemoryStorage()
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true })
  const client = loadClient(CLIENT, { window: quietWindow() })
  const features = { subscribe: () => () => {}, has: (name) => name === 'model-switch' }
  const app = { t: (key) => (key === 'modelSwitchPrompt' ? '切换模型时提示' : key), features }
  const react = client.react
  react.mount(react.React.createElement(client.get('ModelSwitchToggle'), { app }))
  await react.settle()
  const label = react.all(node => node.type === 'label')[0]
  assert.ok(label, '文字和开关包在一个 label 里')
  assert.equal(textOf(label), '切换模型时提示', '页面上看得见这句话')
  const toggle = react.all(node => node.type === 'ui.Switch')[0]
  assert.equal(toggle.props.label, '切换模型时提示', '开关自己的名字也是这句话')
  assert.equal(toggle.props.checked, true, '默认打开')
  toggle.props.onChange(false)
  await react.settle()
  assert.equal(storage.getItem(MODEL_SWITCH_HINT_KEY), '1')
  assert.equal(react.all(node => node.type === 'ui.Switch')[0].props.checked, false)

  // 「切换模型提示」这一行没开时不显示。
  const off = loadClient(CLIENT, { window: quietWindow() })
  off.react.mount(off.react.React.createElement(off.get('ModelSwitchToggle'), {
    app: { ...app, features: { subscribe: () => () => {}, has: () => false } },
  }))
  await off.react.settle()
  assert.equal(off.react.all(node => node.type === 'label').length, 0)
})

// ---------- 要重新读入的量 ----------

test('要重新读入的量：读 contextPressure 投影的 projectedTokens；拿不到、形状不对、不是非负有限数都是 undefined', () => {
  assert.equal(modelSwitchReloadTokens({ projectedTokens: 290000 }), 290000)
  assert.equal(modelSwitchReloadTokens({ pressureTokens: 290000, projectedTokens: 2500, contextWindow: 200000 }), 2500)
  assert.equal(modelSwitchReloadTokens({ projectedTokens: 0 }), 0)
  // 还没有带用量的请求：只有窗口，没有数字。
  assert.equal(modelSwitchReloadTokens({ contextWindow: 200000 }), undefined)
  // 只有上一条请求的数字、没有下一条请求的估算：不算可靠数字。
  assert.equal(modelSwitchReloadTokens({ pressureTokens: 290000 }), undefined)
  assert.equal(modelSwitchReloadTokens({}), undefined)
  assert.equal(modelSwitchReloadTokens(undefined), undefined)
  assert.equal(modelSwitchReloadTokens(null), undefined)
  assert.equal(modelSwitchReloadTokens('contextPressure'), undefined)
  assert.equal(modelSwitchReloadTokens({ projectedTokens: -1 }), undefined)
  assert.equal(modelSwitchReloadTokens({ projectedTokens: Number.NaN }), undefined)
  assert.equal(modelSwitchReloadTokens({ projectedTokens: Number.POSITIVE_INFINITY }), undefined)
  assert.equal(modelSwitchReloadTokens({ projectedTokens: '2500' }), undefined)
})

test('抽屉读 contextPressure 投影：条目带 useProjection 时按名字读', async () => {
  const asked = []
  const harness = mountDock({ view: { lastUsed: DEEPSEEK, next: MINIMAX }, pressure: { projectedTokens: 290000 }, asked })
  await harness.react.settle()
  // 每次渲染各读一次；按第一次读到的先后去重。
  assert.deepEqual([...new Set(asked)], ['modelSelection', 'contextPressure', 'contextBreakdown'])
  assert.ok(harness.drawer(), '换了模型应当出现抽屉')
})

test('抽屉读 contextPressure 投影：条目没带 useProjection 时从会话的 projections 读', async () => {
  const asked = []
  const snapshots = {
    modelSelection: { lastUsed: DEEPSEEK, next: MINIMAX },
    contextPressure: { projectedTokens: 290000 },
  }
  const binding = {
    session: {
      projections: {
        faceOf: (key) => {
          asked.push(key)
          return { getSnapshot: () => snapshots[key], subscribe: () => () => {} }
        },
      },
    },
  }
  const harness = mountDock({ binding })
  harness.react.update(harness.dock.render({ sessionId: 's1' }))
  await harness.react.settle()
  assert.deepEqual([...new Set(asked)], ['modelSelection', 'contextPressure', 'contextBreakdown'])
  assert.ok(harness.drawer(), '换了模型应当出现抽屉')
})

// ---------- 门槛 ----------

test('门槛：估算量小于门槛不显示；等于或大于照常显示；门槛 0 一直显示；别的规则照旧', () => {
  const view = { lastUsed: DEEPSEEK, next: MINIMAX }
  const pair = modelSwitchPairKey(DEEPSEEK, MINIMAX)
  assert.equal(modelSwitchShouldShow(view, { reloadTokens: 19999, minReloadTokens: 20000 }), false)
  assert.equal(modelSwitchShouldShow(view, { reloadTokens: 2500, minReloadTokens: 20000 }), false)
  assert.equal(modelSwitchShouldShow(view, { reloadTokens: 20000, minReloadTokens: 20000 }), true)
  assert.equal(modelSwitchShouldShow(view, { reloadTokens: 290000, minReloadTokens: 20000 }), true)
  // 门槛 0：什么都不拦。
  assert.equal(modelSwitchShouldShow(view, { reloadTokens: 0, minReloadTokens: 0 }), true)
  // 门槛高过估算量：照拦。
  assert.equal(modelSwitchShouldShow(view, { reloadTokens: 290000, minReloadTokens: 500000 }), false)
  // 没换模型、关掉提示、这一对已经不再显示：不管门槛多少都不出现。
  assert.equal(modelSwitchShouldShow({ lastUsed: DEEPSEEK, next: DEEPSEEK }, { reloadTokens: 290000, minReloadTokens: 20000 }), false)
  assert.equal(modelSwitchShouldShow(view, { hintOff: true, reloadTokens: 290000, minReloadTokens: 20000 }), false)
  assert.equal(modelSwitchShouldShow(view, { dismissed: done(pair), reloadTokens: 290000, minReloadTokens: 20000 }), false)
})

test('门槛：拿不到估算量、拿不到门槛、数字形状不对时照旧显示', () => {
  const view = { lastUsed: DEEPSEEK, next: MINIMAX }
  // 没有可靠数字：不比门槛。
  assert.equal(modelSwitchShouldShow(view, { minReloadTokens: 20000 }), true)
  assert.equal(modelSwitchShouldShow(view, { reloadTokens: undefined, minReloadTokens: 20000 }), true)
  // 不知道门槛：不比。
  assert.equal(modelSwitchShouldShow(view, { reloadTokens: 100 }), true)
  assert.equal(modelSwitchShouldShow(view, { reloadTokens: 100, minReloadTokens: undefined }), true)
  // 形状不对的数字不算数。
  assert.equal(modelSwitchShouldShow(view, { reloadTokens: Number.NaN, minReloadTokens: 20000 }), true)
  assert.equal(modelSwitchShouldShow(view, { reloadTokens: '100', minReloadTokens: 20000 }), true)
  assert.equal(modelSwitchShouldShow(view, { reloadTokens: 100, minReloadTokens: Number.NaN }), true)
  assert.equal(modelSwitchShouldShow(view, { reloadTokens: 100, minReloadTokens: '20000' }), true)
  assert.equal(modelSwitchShouldShow(view, { reloadTokens: 100, minReloadTokens: -1 }), true)
})

test('门槛配置：默认 20000；非负整数照收；负数、小数、字符串、NaN、Infinity、null、非对象都算错', () => {
  const check = input => modelSwitchRowConfig['~standard'].validate(input)
  assert.deepEqual(check(undefined), { value: { minReloadTokens: 20000 } })
  assert.deepEqual(check({}), { value: { minReloadTokens: 20000 } })
  assert.deepEqual(check({ minReloadTokens: 0 }), { value: { minReloadTokens: 0 } })
  assert.deepEqual(check({ minReloadTokens: 50000 }), { value: { minReloadTokens: 50000 } })
  for (const bad of [-1, 1.5, '20000', Number.NaN, Number.POSITIVE_INFINITY, null, true, {}]) {
    const result = check({ minReloadTokens: bad })
    assert.ok(Array.isArray(result.issues) && result.issues.length > 0, JSON.stringify(bad))
    assert.deepEqual(result.issues[0].path, ['minReloadTokens'], JSON.stringify(bad))
    assert.equal(result.value, undefined, JSON.stringify(bad))
  }
  for (const bad of [null, 'x', 5, []]) {
    const result = check(bad)
    assert.ok(Array.isArray(result.issues) && result.issues.length > 0, JSON.stringify(bad))
  }
})

test('门槛配置：行挂上后注册 GET /api/dsh-workbench.model-switch.config，按行配置回答；配置不合法时 apply 抛错', async t => {
  /** 假的宿主上下文：记下注册的路由和 effect 的撤销函数。 */
  const fakeHost = () => {
    const routes = []
    const disposers = []
    const connection = {
      fetch: {
        register: (route) => {
          routes.push(route)
          return () => { routes.splice(routes.indexOf(route), 1) }
        },
      },
    }
    const ctx = {
      effect: (fn) => { disposers.push(fn()); return () => {} },
      inject: (_deps, fn) => { ctx.effect(() => fn({ effect: ctx.effect, connection })) },
    }
    return { ctx, routes, dispose: () => { for (const dispose of disposers.reverse()) dispose?.() } }
  }
  const host = fakeHost()
  t.after(() => host.dispose())
  applyModelSwitchRow(host.ctx, { minReloadTokens: 5000 })
  // 这一行照旧向功能登记处报到。
  assert.ok(enabledFeatures().some(feature => feature.id === 'model-switch'))
  const route = host.routes.find(candidate => candidate.path === '/api/dsh-workbench.model-switch.config')
  assert.ok(route, '应当注册配置路由')
  assert.deepEqual(route.methods, ['GET'])
  const response = route.fetch(new Request('http://dsh/api/dsh-workbench.model-switch.config'))
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { minReloadTokens: 5000 })

  // 不写配置：默认门槛。
  const plain = fakeHost()
  t.after(() => plain.dispose())
  applyModelSwitchRow(plain.ctx)
  assert.deepEqual(await plain.routes[0].fetch(new Request('http://dsh/api/dsh-workbench.model-switch.config')).json(), { minReloadTokens: 20000 })

  // 配置不合法：行挂不上。
  for (const bad of [{ minReloadTokens: -1 }, { minReloadTokens: 1.5 }, { minReloadTokens: '20000' }, null]) {
    assert.throws(() => applyModelSwitchRow(fakeHost().ctx, bad), TypeError, JSON.stringify(bad))
  }
  // 撤下后路由和报到都没了。
  host.dispose()
  assert.equal(host.routes.length, 0)
  assert.ok(!enabledFeatures().some(feature => feature.id === 'model-switch'))
})

test('抽屉：估算量低于门槛不出现；等于门槛出现', async () => {
  const view = { lastUsed: DEEPSEEK, next: MINIMAX }
  const below = mountDock({ view, pressure: { projectedTokens: 19999 }, fetch: configFetch(20000) })
  await below.react.settle()
  assert.equal(below.drawer(), undefined, '低于门槛不出现')
  const at = mountDock({ view, pressure: { projectedTokens: 20000 }, fetch: configFetch(20000) })
  await at.react.settle()
  assert.ok(at.drawer(), '等于门槛出现')
  // 门槛跟着行配置走。
  const low = mountDock({ view, pressure: { projectedTokens: 19999 }, fetch: configFetch(10000) })
  await low.react.settle()
  assert.ok(low.drawer(), '门槛改成 10000 后 19999 出现')
  const zero = mountDock({ view, pressure: { projectedTokens: 0 }, fetch: configFetch(0) })
  await zero.react.settle()
  assert.ok(zero.drawer(), '门槛 0 时 0 也出现')
})

test('抽屉：读不到门槛配置、读不到估算量时照旧出现；配置还没读到时先不出现', async () => {
  const view = { lastUsed: DEEPSEEK, next: MINIMAX }
  const pressure = { projectedTokens: 100 }
  // 读不到配置：不知道门槛，照旧出现。
  for (const fetch of [
    async () => { throw new Error('offline') },
    async () => ({ ok: false, status: 404, json: async () => ({}) }),
    async () => ({ ok: true, json: async () => ({ minReloadTokens: 'x' }) }),
    async () => ({ ok: true, json: async () => ({}) }),
  ]) {
    const harness = mountDock({ view, pressure, fetch })
    await harness.react.settle()
    assert.ok(harness.drawer(), '读不到门槛配置时照旧出现')
  }
  // 读不到估算量：门槛再高也照旧出现。
  for (const unknown of [undefined, {}, { contextWindow: 200000 }, { pressureTokens: 290000 }]) {
    const harness = mountDock({ view, pressure: unknown, fetch: configFetch(1000000) })
    await harness.react.settle()
    assert.ok(harness.drawer(), `读不到估算量时照旧出现：${JSON.stringify(unknown)}`)
  }
  // 配置还在读：先不出现，读到后按门槛决定。
  let release
  const harness = mountDock({ view, pressure, fetch: () => new Promise(resolve => { release = resolve }) })
  await harness.react.settle()
  assert.equal(harness.drawer(), undefined, '配置还没读到时不出现')
  release({ ok: true, json: async () => ({ minReloadTokens: 20000 }) })
  await harness.react.settle()
  assert.equal(harness.drawer(), undefined, '读到门槛后 100 低于 20000，不出现')
})

// ---------- 正文与数字格式 ----------

test('数字格式：中文 ≥ 1 万写「29 万」「2.9 万」（一位小数、去掉 .0），不足 1 万写千分位；英文写「290K」「29K」「8,000」', () => {
  // 中文：万。
  assert.equal(modelSwitchReloadText(290000, 'zh'), '29 万')
  assert.equal(modelSwitchReloadText(29000, 'zh'), '2.9 万')
  assert.equal(modelSwitchReloadText(29400, 'zh'), '2.9 万')
  assert.equal(modelSwitchReloadText(29499, 'zh'), '2.9 万')
  assert.equal(modelSwitchReloadText(29500, 'zh'), '3 万', '一位小数四舍五入')
  assert.equal(modelSwitchReloadText(10000, 'zh'), '1 万')
  assert.equal(modelSwitchReloadText(10500, 'zh'), '1.1 万')
  assert.equal(modelSwitchReloadText(250000, 'zh'), '25 万', '整数不带 .0')
  // 中文：不足 1 万。
  assert.equal(modelSwitchReloadText(9999, 'zh'), '9,999')
  assert.equal(modelSwitchReloadText(8000, 'zh'), '8,000')
  assert.equal(modelSwitchReloadText(2500, 'zh'), '2,500')
  assert.equal(modelSwitchReloadText(999, 'zh'), '999')
  assert.equal(modelSwitchReloadText(0, 'zh'), '0')
  // zh 开头都算中文。
  assert.equal(modelSwitchReloadText(29000, 'zh-CN'), '2.9 万')
  assert.equal(modelSwitchReloadText(29000, 'zh-Hans'), '2.9 万')
  // 英文：K。
  assert.equal(modelSwitchReloadText(290000, 'en'), '290K')
  assert.equal(modelSwitchReloadText(29000, 'en'), '29K')
  assert.equal(modelSwitchReloadText(29500, 'en'), '30K')
  assert.equal(modelSwitchReloadText(10000, 'en'), '10K')
  assert.equal(modelSwitchReloadText(8000, 'en'), '8,000')
  assert.equal(modelSwitchReloadText(9999, 'en'), '9,999')
  // 读不到语言、不是中文：按英文。
  assert.equal(modelSwitchReloadText(29000, undefined), '29K')
  assert.equal(modelSwitchReloadText(29000, ''), '29K')
  assert.equal(modelSwitchReloadText(29000, 'ja'), '29K')
  // 小数：先四舍五入成整数。
  assert.equal(modelSwitchReloadText(2500.6, 'zh'), '2,501')
  assert.equal(modelSwitchReloadText(9999.4, 'zh'), '9,999')
  assert.equal(modelSwitchReloadText(9999.6, 'zh'), '1 万')
  // 拿不到可靠数字。
  for (const bad of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY, -1, '2500', {}, []]) {
    assert.equal(modelSwitchReloadText(bad, 'zh'), undefined, JSON.stringify(bad))
  }
})

test('正文：有可靠数字时用带数字的那句并把 {N} 传进去；没有数字时用不带数字的那句', () => {
  const t = (key, params = {}) => `${key} ${JSON.stringify(params)}`
  assert.equal(modelSwitchBodyText(t, { model: 'M', reloadTokens: 290000, lang: 'zh' }), 'modelSwitch.body {"model":"M","N":"29 万"}')
  assert.equal(modelSwitchBodyText(t, { model: 'M', reloadTokens: 29000, lang: 'en' }), 'modelSwitch.body {"model":"M","N":"29K"}')
  assert.equal(modelSwitchBodyText(t, { model: 'M', lang: 'zh' }), 'modelSwitch.bodyBare {"model":"M"}')
  assert.equal(modelSwitchBodyText(t, { model: 'M', reloadTokens: undefined, lang: 'zh' }), 'modelSwitch.bodyBare {"model":"M"}')
  assert.equal(modelSwitchBodyText(t, { model: 'M', reloadTokens: Number.NaN, lang: 'zh' }), 'modelSwitch.bodyBare {"model":"M"}')
})

test('界面语言：读 DSH 的 locale 快照（zh 开头算中文）；读不到时按词典里「压缩」按钮的字认', () => {
  const modelSwitchLang = loadClient(CLIENT, { window: quietWindow() }).get('modelSwitchLang')
  const app = (ctx, compact) => ({ ctx, t: () => compact })
  const withLocale = (active) => ({ locale: { getSnapshot: () => ({ active }) } })
  assert.equal(modelSwitchLang(app(withLocale('zh'), '压缩')), 'zh')
  assert.equal(modelSwitchLang(app(withLocale('zh-CN'), '压缩')), 'zh-CN')
  assert.equal(modelSwitchLang(app(withLocale('en'), 'Compact')), 'en')
  // 读不到：没有 locale、快照里没有 active、active 是空串、读快照抛错。
  assert.equal(modelSwitchLang(app({}, '压缩')), 'zh')
  assert.equal(modelSwitchLang(app(withLocale(undefined), '压缩')), 'zh')
  assert.equal(modelSwitchLang(app(withLocale(''), 'Compact')), 'en')
  assert.equal(modelSwitchLang(app({ locale: { getSnapshot: () => { throw new Error('x') } } }, '压缩')), 'zh')
  assert.equal(modelSwitchLang(app({}, 'Compact')), 'en')
})

test('正文：中英两份词典和 locale/model-switch/{zh,en}.json 逐字一致；定稿文字不改字', () => {
  const client = loadClient(CLIENT, { window: quietWindow() })
  const zh = client.get('MODEL_SWITCH_ZH')
  const en = client.get('MODEL_SWITCH_EN')
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort(), '两份词典的键一一对应')
  for (const [lang, dict] of [['zh', zh], ['en', en]]) {
    const file = JSON.parse(readFileSync(new URL(`../locale/model-switch/${lang}.json`, import.meta.url), 'utf8'))
    for (const [key, value] of Object.entries(file)) {
      if (key === 'meta') continue
      assert.equal(dict[key], value, `${lang} ${key}`)
    }
    assert.ok(file['modelSwitch.body'] !== undefined && file['modelSwitch.bodyBare'] !== undefined && file['modelSwitch.compactableTooShort'] !== undefined, `${lang} 语言文件里要有两份正文和压缩不了的说明`)
  }
  // 需求方 12-10 逐字定稿。
  assert.equal(zh['modelSwitch.body'], '{model} 没有这段对话的缓存，需要重新读取前面约 {N} token，会导致切换后的第一条消息用量增加，压缩能减少这部分用量。')
  assert.equal(zh['modelSwitch.bodyBare'], '{model} 没有这段对话的缓存，需要重新读取前面的全部内容，会导致切换后的第一条消息用量增加，压缩能减少这部分用量。')
  assert.equal(en['modelSwitch.body'], '{model} has no cache for this conversation and must re-read the earlier ~{N} tokens, which raises the usage of the first message after switching. Compacting reduces that usage.')
  assert.equal(en['modelSwitch.bodyBare'], '{model} has no cache for this conversation and must re-read all earlier content, which raises the usage of the first message after switching. Compacting reduces that usage.')
  // 需求方 12-10 定的说明：压缩不了时只显示这一句。
  assert.equal(zh['modelSwitch.compactableTooShort'], '前面可压缩的内容短于压缩所需长度，无需压缩。')
  assert.equal(en['modelSwitch.compactableTooShort'], 'The compactable part of the conversation is shorter than compaction needs, so there is no need to compact.')
  // 「正文 + 中性一行 + 去掉压缩按钮」那一版取消。
  assert.equal(zh['modelSwitch.alreadyShort'], undefined)
  assert.equal(en['modelSwitch.alreadyShort'], undefined)
})

test('抽屉正文：有数字时写「约 {N} token」（中文按万、英文按 K），没有数字时写「全部内容」', async () => {
  const view = { lastUsed: DEEPSEEK, next: MINIMAX }
  const catalog = { groups: [{ id: 'minimax', name: 'MiniMax', models: [{ id: 'minimax-m4', name: 'MiniMax-M4' }] }] }
  const shown = async (options) => {
    const harness = mountDock({ view, catalog, ...options })
    await harness.react.settle()
    assert.ok(harness.drawer(), '应当出现抽屉')
    return harness.text()
  }
  assert.ok((await shown({ pressure: { projectedTokens: 290000 } })).includes('MiniMax-M4 没有这段对话的缓存，需要重新读取前面约 29 万 token，会导致切换后的第一条消息用量增加，压缩能减少这部分用量。'))
  assert.ok((await shown({ pressure: { projectedTokens: 29000 }, fetch: configFetch(0) })).includes('需要重新读取前面约 2.9 万 token'))
  assert.ok((await shown({ pressure: { projectedTokens: 2500 }, fetch: configFetch(0) })).includes('需要重新读取前面约 2,500 token'))
  // 读不到估算量：不带数字的那句。
  assert.ok((await shown({})).includes('MiniMax-M4 没有这段对话的缓存，需要重新读取前面的全部内容，会导致切换后的第一条消息用量增加，压缩能减少这部分用量。'))
  // 英文。
  assert.ok((await shown({ pressure: { projectedTokens: 290000 }, lang: 'en' })).includes('MiniMax-M4 has no cache for this conversation and must re-read the earlier ~290K tokens, which raises the usage of the first message after switching. Compacting reduces that usage.'))
  assert.ok((await shown({ pressure: { projectedTokens: 29000 }, fetch: configFetch(0), lang: 'en' })).includes('must re-read the earlier ~29K tokens'))
  assert.ok((await shown({ lang: 'en' })).includes('MiniMax-M4 has no cache for this conversation and must re-read all earlier content, which raises the usage of the first message after switching. Compacting reduces that usage.'))
  // zh-CN 也按中文写数字。
  assert.ok((await shown({ pressure: { projectedTokens: 29000 }, fetch: configFetch(0), lang: 'zh-CN' })).includes('约 2.9 万 token'))
  // 宿主没有 locale：按词典里「压缩」按钮的字认。
  assert.ok((await shown({ pressure: { projectedTokens: 29000 }, fetch: configFetch(0), lang: null })).includes('约 2.9 万 token'))
  assert.ok((await shown({ pressure: { projectedTokens: 29000 }, fetch: configFetch(0), lang: null, dictionary: 'en' })).includes('~29K tokens'))
})

// ---------- 压缩不了（总结不比原文短） ----------

/** 假的会话事件窗口：getSnapshot 给当前快照，set 换一份并通知订阅者（和 DSH 的事件窗口一样）。 */
function eventSource(entries = []) {
  const listeners = new Set()
  let current = entries
  return {
    getSnapshot: () => ({ entries: current }),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set: (next) => {
      current = next
      for (const listener of [...listeners]) listener()
    },
  }
}

/** 等真实时间过去（等压缩结果、说明显示的 4 秒）。 */
const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms))

/** 一条 compaction/end 事件；error 省略时是成功结束。 */
function endEvent(seq, error) {
  return { type: 'event', event: { type: 'compaction/end', seq, data: error === undefined ? { compactionId: 'c1' } : { compactionId: 'c1', error } } }
}

/** 需求方遇到的那句原文（会话日志里 compaction/end 的 error）。 */
const NOT_SMALLER = 'summary is not smaller than the shadowed content (1377 estimated framed tokens >= 1304)'
/** /compact 在「压不出有用的摘要」时回给界面的回答。 */
const SUMMARY_REFUSED = { ok: true, value: { result: { kind: 'error', text: 'Compaction could not produce a useful summary. The attempt is recorded in the session log.' } } }
const REFUSED_TEXT = '压缩失败：Compaction could not produce a useful summary. The attempt is recorded in the session log.'
/** 需求方 12-10 定的说明：压缩不了时抽屉只显示这一句。 */
const TOO_SHORT = '前面可压缩的内容短于压缩所需长度，无需压缩。'
const TOO_SHORT_EN = 'The compactable part of the conversation is shorter than compaction needs, so there is no need to compact.'

test('会话事件：读最近一次 compaction/end 的 seq 和 error；没有事件、读不到窗口、形状不对时是 undefined', () => {
  const source = eventSource([
    { type: 'event', event: { type: 'user/message', seq: 1, data: {} } },
    endEvent(2, NOT_SMALLER),
    { type: 'transient', event: { type: 'assistant/live-chunk', seq: 3 } },
    { type: 'event', event: { type: 'compaction/start', seq: 4, data: {} } },
  ])
  assert.deepEqual(modelSwitchCompactionEnd(source), { seq: 2, error: NOT_SMALLER })
  // 两次 compaction/end：取后一次；成功结束的那次没有 error。
  const two = eventSource([endEvent(2, NOT_SMALLER), { type: 'event', event: { type: 'compaction/summary', seq: 3 } }, endEvent(4, undefined)])
  assert.deepEqual(modelSwitchCompactionEnd(two), { seq: 4, error: undefined })
  // error 不是字符串：按没有错误算。
  assert.deepEqual(modelSwitchCompactionEnd(eventSource([endEvent(2, { message: 'x' })])), { seq: 2, error: undefined })
  assert.deepEqual(modelSwitchCompactionEnd(eventSource([endEvent(2, '')])), { seq: 2, error: undefined })
  // 没有 compaction/end。
  assert.equal(modelSwitchCompactionEnd(eventSource([{ type: 'event', event: { type: 'user/message', seq: 1 } }])), undefined)
  assert.equal(modelSwitchCompactionEnd(eventSource()), undefined)
  // 条目形状不对的不看；没有 seq 的 compaction/end 认不出是哪一次。
  assert.equal(modelSwitchCompactionEnd(eventSource([null, 'x', { type: 'event' }, { type: 'event', event: null }, { type: 'event', event: { type: 'compaction/end' } }])), undefined)
  // 读不到窗口。
  assert.equal(modelSwitchCompactionEnd(undefined), undefined)
  assert.equal(modelSwitchCompactionEnd({}), undefined)
  assert.equal(modelSwitchCompactionEnd({ getSnapshot: () => ({}) }), undefined)
  assert.equal(modelSwitchCompactionEnd({ getSnapshot: () => { throw new Error('x') } }), undefined)
})

test('压缩失败怎么显示：这次 compaction/end 的 error 是「总结不比原文短」就中性提示；别的错误、没跑成都照旧红字', () => {
  assert.equal(MODEL_SWITCH_ALREADY_SHORT_TOKENS, 2000)
  // 事件里写了「总结不比原文短」。
  assert.equal(modelSwitchCompactOutcome({ ran: true, error: NOT_SMALLER, reloadTokens: 290000 }), 'short')
  assert.equal(modelSwitchCompactOutcome({ ran: true, error: `Compaction failed: ${NOT_SMALLER}`, reloadTokens: 290000 }), 'short', 'errorChain 会把原因串起来')
  // 事件里是别的错误：照旧红字，估算再小也是红字。
  assert.equal(modelSwitchCompactOutcome({ ran: true, error: 'model request failed: 503', reloadTokens: 500 }), 'failed')
  // 命令没跑成（宿主拒绝、宿主不认识 /compact、执行抛错）：照旧红字。
  assert.equal(modelSwitchCompactOutcome({ ran: false, error: NOT_SMALLER, reloadTokens: 500 }), 'failed')
  // 拿不到事件：看压缩前的估算是否已经很小。
  assert.equal(modelSwitchCompactOutcome({ ran: true, reloadTokens: 1999 }), 'short')
  assert.equal(modelSwitchCompactOutcome({ ran: true, error: undefined, reloadTokens: 0 }), 'short')
  assert.equal(modelSwitchCompactOutcome({ ran: true, reloadTokens: 2000 }), 'failed')
  assert.equal(modelSwitchCompactOutcome({ ran: true, reloadTokens: 290000 }), 'failed')
  // 拿不到事件、也拿不到估算：照旧红字。
  assert.equal(modelSwitchCompactOutcome({ ran: true }), 'failed')
  assert.equal(modelSwitchCompactOutcome({ ran: true, reloadTokens: Number.NaN }), 'failed')
  assert.equal(modelSwitchCompactOutcome({ ran: true, reloadTokens: '500' }), 'failed')
})

test('抽屉：压缩失败且这次 compaction/end 写「总结不比原文短」时只显示一句说明，没有正文和按钮，约 4 秒后收起，这一对之后不再出现', async () => {
  const view = { lastUsed: DEEPSEEK, next: MINIMAX }
  const source = eventSource()
  const harness = mountDock({ view, pressure: { projectedTokens: 290000 }, execute: async () => SUMMARY_REFUSED, binding: { eventSource: source } })
  await harness.react.settle()
  harness.react.fire(harness.buttons()[0], 'onClick')
  source.set([endEvent(2, NOT_SMALLER)])
  await harness.react.settle()
  assert.ok(harness.drawer(), '抽屉留着')
  assert.equal(harness.text(), TOO_SHORT, '抽屉里只有这一句')
  assert.equal(textOf(harness.status()), TOO_SHORT)
  assert.equal(harness.status().props.role, 'status')
  assert.equal(harness.status().props['data-tone'], undefined, '中性，不是红字')
  assert.equal(harness.bodies().length, 0, '没有正文')
  assert.equal(harness.buttons().length, 0, '没有按钮')
  // 约 4 秒后收起：3.5 秒时还在。
  await wait(3500)
  await harness.react.settle()
  assert.ok(harness.drawer(), '3.5 秒时还在')
  await wait(900)
  await harness.react.settle()
  assert.equal(harness.drawer(), undefined, '约 4 秒后收起')
  // 这一对之后不再出现。
  harness.react.update(harness.dock.render({ sessionId: 's1', useProjection: () => view }))
  await harness.react.settle()
  assert.equal(harness.drawer(), undefined, '这一对不再出现')
  // 换到另一对：照常出现，三个按钮。
  harness.react.update(harness.dock.render({ sessionId: 's1', useProjection: () => ({ lastUsed: DEEPSEEK, next: GLM }) }))
  await harness.react.settle()
  assert.ok(harness.drawer())
  assert.deepEqual(harness.buttons().map(node => textOf(node)), ['压缩', '换回 deepseek-chat', '不再提示'])
})

test('抽屉：压缩失败的其他原因照旧红字，按钮留着，不收起', async () => {
  const view = { lastUsed: DEEPSEEK, next: MINIMAX }
  // 这次 compaction/end 写的是别的错误。
  const source = eventSource()
  const other = mountDock({ view, pressure: { projectedTokens: 290000 }, execute: async () => SUMMARY_REFUSED, binding: { eventSource: source } })
  await other.react.settle()
  other.react.fire(other.buttons()[0], 'onClick')
  source.set([endEvent(2, 'model request failed: 503')])
  await other.react.settle()
  assert.equal(textOf(other.status()), REFUSED_TEXT)
  assert.equal(other.status().props['data-tone'], 'error')
  assert.equal(other.buttons().length, 3)
  // 不收起：过了说明显示的 4 秒还在。
  await wait(4500)
  await other.react.settle()
  assert.ok(other.drawer(), '红字不收起')
  assert.equal(other.buttons().length, 3)
  // 拿不到事件、压缩前估算不小：照旧红字。
  const noEvents = mountDock({ view, pressure: { projectedTokens: 290000 }, execute: async () => SUMMARY_REFUSED })
  await noEvents.react.settle()
  noEvents.react.fire(noEvents.buttons()[0], 'onClick')
  await noEvents.react.settle()
  assert.equal(textOf(noEvents.status()), REFUSED_TEXT)
  assert.equal(noEvents.buttons().length, 3)
  // 宿主拒绝（没跑成）：估算再小也照旧红字。
  const refused = mountDock({
    view, pressure: { projectedTokens: 500 }, fetch: configFetch(0),
    execute: async () => ({ ok: false, error: { code: 'not-idle', message: '会话忙' } }),
  })
  await refused.react.settle()
  refused.react.fire(refused.buttons()[0], 'onClick')
  await refused.react.settle()
  assert.equal(textOf(refused.status()), '压缩失败：会话忙')
  assert.equal(refused.buttons().length, 3)
})

test('抽屉：拿不到事件时，压缩前估算已经很短就只显示那一句；英文界面写英文', async () => {
  const view = { lastUsed: DEEPSEEK, next: MINIMAX }
  const short = mountDock({ view, pressure: { projectedTokens: 1999 }, fetch: configFetch(0), execute: async () => SUMMARY_REFUSED })
  await short.react.settle()
  short.react.fire(short.buttons()[0], 'onClick')
  await short.react.settle()
  assert.equal(short.text(), TOO_SHORT)
  assert.equal(short.buttons().length, 0)

  const en = mountDock({ view, pressure: { projectedTokens: 1999 }, fetch: configFetch(0), lang: 'en', execute: async () => SUMMARY_REFUSED })
  await en.react.settle()
  en.react.fire(en.buttons()[0], 'onClick')
  await en.react.settle()
  assert.equal(en.text(), TOO_SHORT_EN)
  assert.equal(en.buttons().length, 0)
})

test('抽屉：只看这次尝试的 compaction/end；上一次留下的旧错误不算，事件晚到也等', async () => {
  const view = { lastUsed: DEEPSEEK, next: MINIMAX }
  // 窗口里早就有一条「总结不比原文短」，这次没有新的结束事件：不能拿旧的当这次的原因。
  const stale = mountDock({
    view, pressure: { projectedTokens: 290000 }, execute: async () => SUMMARY_REFUSED,
    binding: { eventSource: eventSource([endEvent(1, NOT_SMALLER)]) },
  })
  await stale.react.settle()
  stale.react.fire(stale.buttons()[0], 'onClick')
  await wait(1200)
  await stale.react.settle()
  assert.equal(textOf(stale.status()), REFUSED_TEXT)
  assert.equal(stale.buttons().length, 3)

  // 事件晚到：没到之前还在等，到了再判。
  const source = eventSource()
  const late = mountDock({ view, pressure: { projectedTokens: 290000 }, execute: async () => SUMMARY_REFUSED, binding: { eventSource: source } })
  await late.react.settle()
  late.react.fire(late.buttons()[0], 'onClick')
  await late.react.settle()
  assert.equal(textOf(late.status()), '正在压缩…', '事件没到之前还在等')
  await wait(300)
  source.set([endEvent(2, NOT_SMALLER)])
  await wait(400)
  await late.react.settle()
  assert.equal(late.text(), TOO_SHORT)
  assert.equal(late.buttons().length, 0)
})

// ---------- 压缩后、还没有新请求时的虚高 ----------

/** 一条带用量的 assistant/message；默认是需求方真实会话里压缩前最后一次请求的用量。 */
const REAL_USAGE = { inputTokens: 2, cacheReadTokens: 719708, cacheWriteTokens: 1333 }
function usageEvent(seq, usage = REAL_USAGE) {
  return { type: 'event', event: { type: 'assistant/message', seq, data: { turn: 1, step: 1, stream: [], usage } } }
}

/** 一条压缩事件（compaction/summary 或 compaction/prune），带被压掉部分的估算量。 */
function compactionEvent(seq, shadowedTokenCount, type = 'compaction/summary') {
  return { type: 'event', event: { type, seq, data: { compactionId: 'c1', shadowedRange: { start: 1, end: seq - 1 }, shadowedSeqs: [], shadowedTokenCount } } }
}

/** 需求方 12-10 给的真实数字（另一台机器上的会话）。 */
const REAL = (() => {
  // 压缩前最后一次请求，Claude 实际计 2 + 719708 + 1333。
  const actual = REAL_USAGE.inputTokens + REAL_USAGE.cacheReadTokens + REAL_USAGE.cacheWriteTokens
  // 12-08 自动压缩的 compaction/summary 里的 shadowedTokenCount（DSH 估算）。
  const shadowed = 291639
  // 压完后 projectedTokens ≈ 43 万：实际输入 − 被压掉的估算 + 总结（约 1.2 万字节，按 DSH 的 4 字符 1 token 约 3,000）。
  const projected = actual - shadowed + 3000
  // 压完后 DSH 的估算构成：总结和几条短记录合计约 2 万字节（5,000）；系统提示词和工具定义任务单没给，按量级假设。
  const breakdown = { systemTokens: 4000, toolsTokens: 8000, messageTokens: 5000 }
  // 同一时刻（那次请求时）DSH 的估算 = 现在的估算 − 压完之后的增减。
  const estimate = breakdown.systemTokens + breakdown.toolsTokens + breakdown.messageTokens - projected + actual
  return { actual, shadowed, projected, breakdown, estimate, corrected: projected - shadowed * (actual / estimate - 1) }
})()

test('压缩之后有没有带用量的请求：从新到旧看事件窗口；压缩后面没有带用量的请求才要校正', () => {
  const since = modelSwitchCompactionSinceUsage
  const user = (seq) => ({ type: 'event', event: { type: 'user/message', seq, data: {} } })
  // 压缩之后没有带用量的请求：要校正，被压掉的量是这次压缩的 shadowedTokenCount。
  assert.deepEqual(since(eventSource([usageEvent(10), compactionEvent(20, 291639), user(21)])), { shadowedTokens: 291639 })
  // 两次压缩（summary 和 prune）之间没有用量：加起来。
  assert.deepEqual(since(eventSource([usageEvent(10), compactionEvent(20, 291639), compactionEvent(30, 1304, 'compaction/prune')])), { shadowedTokens: 292943 })
  // 窗口里没有更早的带用量请求（窗口只到压缩为止）：照样要校正。
  assert.deepEqual(since(eventSource([compactionEvent(20, 291639), user(21)])), { shadowedTokens: 291639 })
  // 压缩之后有带用量的请求：不用校正。
  assert.deepEqual(since(eventSource([usageEvent(10), compactionEvent(20, 291639), usageEvent(30)])), undefined)
  // 压缩在带用量的请求之前：不用校正。
  assert.deepEqual(since(eventSource([compactionEvent(5, 100000), usageEvent(10), user(11)])), undefined)
  // 窗口里没有压缩：不用校正。
  assert.deepEqual(since(eventSource([usageEvent(10), user(11)])), undefined)
  assert.deepEqual(since(eventSource()), undefined)
  // 失败重试的那次尝试（assistant/attempt）流里有 usage 块：也算带用量的请求。
  const attempt = (seq, stream) => ({ type: 'event', event: { type: 'assistant/attempt', seq, data: { turn: 1, step: 2, attemptId: 'a1', stream } } })
  const usageChunk = { type: 'chunk', chunk: { type: 'usage', usage: { inputTokens: 5, outputTokens: 7 } } }
  assert.deepEqual(since(eventSource([usageEvent(10), compactionEvent(20, 291639), attempt(30, [{ type: 'text-chunks', texts: ['x'] }, usageChunk])])), undefined)
  // 失败的尝试没有 usage 块：不算带用量的请求。
  assert.deepEqual(since(eventSource([usageEvent(10), compactionEvent(20, 291639), attempt(30, [{ type: 'text-chunks', texts: ['x'] }])])), { shadowedTokens: 291639 })
  // 压缩事件上读不到 shadowedTokenCount：要校正，但拿不到被压掉的量。
  assert.deepEqual(since(eventSource([usageEvent(10), { type: 'event', event: { type: 'compaction/summary', seq: 20, data: { compactionId: 'c1' } } }])), { shadowedTokens: undefined })
  assert.deepEqual(since(eventSource([usageEvent(10), compactionEvent(20, 'x')])), { shadowedTokens: undefined })
  // 条目形状不对的不看；transient 条目（流式中的行）不算。
  assert.deepEqual(since(eventSource([usageEvent(10), compactionEvent(20, 291639), null, 'x', { type: 'event' }, { type: 'event', event: null }, { type: 'transient', event: { type: 'assistant/attempt', seq: 30, data: { stream: [usageChunk] } } }])), { shadowedTokens: 291639 })
  // 读不到窗口：不用校正（照旧用 projectedTokens）。
  assert.equal(since(undefined), undefined)
  assert.equal(since({}), undefined)
  assert.equal(since({ getSnapshot: () => ({}) }), undefined)
  assert.equal(since({ getSnapshot: () => { throw new Error('x') } }), undefined)
})

test('压缩后未发消息时按比例校正被压掉的部分（需求方 12-10 的真实数字）；拿不到同一时刻的估算时没有数字', () => {
  const corrected = modelSwitchCorrectedReload
  assert.equal(REAL.actual, 721043)
  assert.equal(REAL.projected, 432404)
  assert.equal(REAL.estimate, 305639)
  const pressure = { pressureTokens: REAL.actual, projectedTokens: REAL.projected }
  // 校正后的量 = projectedTokens − 被压掉的估算 ×（实际输入 ÷ 同一时刻的估算 − 1）。
  assert.equal(corrected(pressure, REAL.breakdown, REAL.shadowed), REAL.corrected)
  assert.ok(Math.abs(REAL.corrected - 36027) < 1, String(REAL.corrected))
  assert.ok(REAL.corrected < REAL.projected / 10, '比虚高的 43 万小一个量级')
  // 估算没有少算（比例 1）：不动。
  assert.equal(corrected({ pressureTokens: 100000, projectedTokens: 60000 }, { systemTokens: 10000, toolsTokens: 20000, messageTokens: 30000 }, 40000), 60000)
  // 估算比实际多（比例小于 1）：被压掉的部分按比例调小，量跟着调大，不超过「实际输入 + 之后新增的估算」。
  assert.equal(corrected({ pressureTokens: 50000, projectedTokens: 40000 }, { systemTokens: 20000, toolsTokens: 20000, messageTokens: 20000 }, 10000), 40000 - 10000 * (50000 / 70000 - 1))
  // 不会算成负数。
  assert.equal(corrected({ pressureTokens: 1000000, projectedTokens: 900000 }, { systemTokens: 300, toolsTokens: 300, messageTokens: 400 }, 800000), 0)
  // 拿不到同一时刻的估算：没有可靠数字。
  for (const breakdown of [undefined, null, 'x', {}, { systemTokens: 4000, toolsTokens: 8000 }, { systemTokens: -1, toolsTokens: 8000, messageTokens: 5000 }, { systemTokens: 4000, toolsTokens: Number.NaN, messageTokens: 5000 }, { systemTokens: '4000', toolsTokens: 8000, messageTokens: 5000 }]) {
    assert.equal(corrected(pressure, breakdown, REAL.shadowed), undefined, JSON.stringify(breakdown))
  }
  for (const bad of [undefined, null, 'x', {}, { projectedTokens: REAL.projected }, { pressureTokens: REAL.actual }, { pressureTokens: Number.NaN, projectedTokens: REAL.projected }, { pressureTokens: -1, projectedTokens: REAL.projected }, { pressureTokens: REAL.actual, projectedTokens: 'x' }]) {
    assert.equal(corrected(bad, REAL.breakdown, REAL.shadowed), undefined, JSON.stringify(bad))
  }
  for (const bad of [undefined, null, Number.NaN, -1, '291639']) {
    assert.equal(corrected(pressure, REAL.breakdown, bad), undefined, JSON.stringify(bad))
  }
  // 同一时刻的估算算出来不是正数（投影对不上）：没有可靠数字。
  assert.equal(corrected({ pressureTokens: 1000, projectedTokens: 900000 }, { systemTokens: 100, toolsTokens: 100, messageTokens: 100 }, 500000), undefined)
})

test('抽屉：压缩后还没发消息时正文用校正后的数字；拿不到同一时刻的估算时用不带数字的那句并照旧显示', async () => {
  const view = { lastUsed: DEEPSEEK, next: MINIMAX }
  const catalog = { groups: [{ id: 'minimax', name: 'MiniMax', models: [{ id: 'minimax-m4', name: 'MiniMax-M4' }] }] }
  const pressure = { pressureTokens: REAL.actual, projectedTokens: REAL.projected }
  const events = [usageEvent(10), compactionEvent(20, REAL.shadowed), { type: 'event', event: { type: 'user/message', seq: 21, data: {} } }]
  const shown = mountDock({ view, catalog, pressure, breakdown: REAL.breakdown, binding: { eventSource: eventSource(events) } })
  await shown.react.settle()
  assert.ok(shown.drawer(), '应当出现抽屉')
  assert.ok(shown.text().includes('MiniMax-M4 没有这段对话的缓存，需要重新读取前面约 3.6 万 token，'), shown.text())
  assert.ok(!shown.text().includes('43.2 万'), '不写虚高的数字')

  // 校正后低于门槛：不出抽屉（虚高的 43 万本来会出）。
  const below = mountDock({ view, pressure, breakdown: REAL.breakdown, binding: { eventSource: eventSource(events) }, fetch: configFetch(50000) })
  await below.react.settle()
  assert.equal(below.drawer(), undefined, '校正后 3.6 万低于门槛 5 万，不出现')

  // 拿不到同一时刻的估算（没有 contextBreakdown）：不带数字的那句；门槛判断按拿不到处理，照旧显示。
  const bare = mountDock({ view, catalog, pressure, binding: { eventSource: eventSource(events) }, fetch: configFetch(1000000) })
  await bare.react.settle()
  assert.ok(bare.drawer(), '拿不到估算时照旧出现')
  assert.ok(bare.text().includes('MiniMax-M4 没有这段对话的缓存，需要重新读取前面的全部内容，'), bare.text())

  // 压缩之后已经有带用量的请求：照旧用 projectedTokens。
  const after = mountDock({ view, catalog, pressure, breakdown: REAL.breakdown, binding: { eventSource: eventSource([usageEvent(10), compactionEvent(20, REAL.shadowed), usageEvent(30)]) } })
  await after.react.settle()
  assert.ok(after.text().includes('需要重新读取前面约 43.2 万 token'), after.text())

  // 窗口里没有压缩、读不到事件窗口：照旧用 projectedTokens。
  for (const binding of [{ eventSource: eventSource([usageEvent(10), { type: 'event', event: { type: 'user/message', seq: 11, data: {} } }]) }, undefined, { eventSource: {} }]) {
    const plain = mountDock({ view, catalog, pressure, breakdown: REAL.breakdown, binding })
    await plain.react.settle()
    assert.ok(plain.text().includes('需要重新读取前面约 43.2 万 token'), '照旧用 projectedTokens')
  }
})

test('抽屉：事件窗口变了（压缩到了、之后又发了消息）正文跟着变', async () => {
  const view = { lastUsed: DEEPSEEK, next: MINIMAX }
  const catalog = { groups: [{ id: 'minimax', name: 'MiniMax', models: [{ id: 'minimax-m4', name: 'MiniMax-M4' }] }] }
  const pressure = { pressureTokens: REAL.actual, projectedTokens: REAL.projected }
  const source = eventSource([usageEvent(10)])
  const harness = mountDock({ view, catalog, pressure, breakdown: REAL.breakdown, binding: { eventSource: source } })
  await harness.react.settle()
  assert.ok(harness.text().includes('约 43.2 万 token'), '还没有压缩：照旧')
  // 压缩到了（投影也会变，这里只换事件窗口）。
  source.set([usageEvent(10), compactionEvent(20, REAL.shadowed)])
  await harness.react.settle()
  assert.ok(harness.text().includes('约 3.6 万 token'), harness.text())
  // 之后又发了带用量的消息。
  source.set([usageEvent(10), compactionEvent(20, REAL.shadowed), usageEvent(30)])
  await harness.react.settle()
  assert.ok(harness.text().includes('约 43.2 万 token'), harness.text())
})
