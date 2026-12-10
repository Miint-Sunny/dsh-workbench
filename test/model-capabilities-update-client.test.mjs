/**
 * feat#301「更新能力数据」的网页端：能力数据的两个接口调用（读当前数据、现抓一次）和页面打开时读一次。
 * 在替身 React 里跑构建好的 lib/client.js。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadClient, textOf } from './react-harness.mjs'
import { MODEL_SETTINGS_EN, MODEL_SETTINGS_ZH } from '../src/client/model-settings/copy.js'
import { capabilityDate } from '../src/client/model-settings/capabilities-update.js'
import { GENERATED_CAPABILITIES } from '../lib/model-settings/capabilities-generated.js'

const CLIENT = new URL('../lib/client.js', import.meta.url)
const BUNDLED = { generated: '2026-12-10', source: 'bundled', modelsDev: { source: 'https://models.dev/api.json', models: {} }, openRouter: { source: 'https://openrouter.ai/api/v1/models', models: {} }, endpoints: { source: 'https://models.dev/api.json', narrowed: {} } }
const LIVE = { ...BUNDLED, generated: '2026-12-10T08:30:00.000Z', source: 'live' }

/** 建一个只带样式和 schema 的客户端上下文，够建页面数据用。 */
const fakeCtx = () => ({ configForms: { describe: () => ({}) }, settingsSchema: {} })

/** 按顺序回答的假 fetch：记下地址和方法，按 answers 里的状态码和响应体回答。 */
function fakeFetch(answers) {
  const calls = []
  const fetch = async (url, init) => {
    calls.push([url, init?.method])
    const answer = answers.shift() ?? { status: 500 }
    return {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      json: async () => { if (answer.body === undefined) throw new Error('not json'); return answer.body },
    }
  }
  return { calls, fetch }
}

test('能力数据接口：GET 读当前生效的数据（不联网），POST 现抓一次；失败时带上原因', async () => {
  const { calls, fetch } = fakeFetch([
    { status: 200, body: BUNDLED },
    { status: 200, body: LIVE },
    { status: 502, body: { error: 'models.dev answered HTTP 503' } },
    { status: 504, body: { error: 'openrouter.ai timed out after 20000 ms' } },
    { status: 500 },
  ])
  const client = loadClient(CLIENT, { fetch })
  const store = client.get('createModelsStore')(fakeCtx())
  assert.deepEqual(await store.operations.capabilities(), { ok: true, data: BUNDLED })
  assert.deepEqual(await store.operations.refreshCapabilities(), { ok: true, data: LIVE })
  assert.deepEqual(await store.operations.refreshCapabilities(), { ok: false, message: 'models.dev answered HTTP 503' })
  assert.deepEqual(await store.operations.refreshCapabilities(), { ok: false, message: 'openrouter.ai timed out after 20000 ms' })
  assert.deepEqual(await store.operations.refreshCapabilities(), { ok: false, message: 'HTTP 500' })
  assert.deepEqual(calls, [
    ['api/dsh-workbench.model-capabilities', 'GET'],
    ['api/dsh-workbench.model-capabilities/refresh', 'POST'],
    ['api/dsh-workbench.model-capabilities/refresh', 'POST'],
    ['api/dsh-workbench.model-capabilities/refresh', 'POST'],
    ['api/dsh-workbench.model-capabilities/refresh', 'POST'],
  ])
})

test('连不上时按失败报，不抛错', async () => {
  const fetch = async () => { throw new Error('Failed to fetch') }
  const client = loadClient(CLIENT, { fetch })
  const store = client.get('createModelsStore')(fakeCtx())
  assert.deepEqual(await store.operations.refreshCapabilities(), { ok: false, message: 'Failed to fetch' })
})

test('页面打开时读一次能力数据放进快照；现抓成功后换成新数据', async () => {
  const { calls, fetch } = fakeFetch([{ status: 200, body: BUNDLED }, { status: 200, body: LIVE }])
  const client = loadClient(CLIENT, { fetch })
  const store = client.get('createModelsStore')(fakeCtx())
  assert.equal(store.getSnapshot().capabilities, undefined)
  await store.loadCapabilities()
  assert.deepEqual(store.getSnapshot().capabilities, BUNDLED)
  const fresh = await store.operations.refreshCapabilities()
  store.setCapabilities(fresh.data)
  assert.deepEqual(store.getSnapshot().capabilities, LIVE)
  assert.equal(calls.length, 2)
})

test('读不到能力数据时快照里仍然没有，不影响页面', async () => {
  const { fetch } = fakeFetch([{ status: 500 }])
  const client = loadClient(CLIENT, { fetch })
  const store = client.get('createModelsStore')(fakeCtx())
  assert.deepEqual(await store.loadCapabilities(), { ok: false, message: 'HTTP 500' })
  assert.equal(store.getSnapshot().capabilities, undefined)
})

test('「获取可用模型」新加的行按页面读到的能力数据预填；没读到时照随包的那一份；最大输出不预填', async (t0) => {
  const client = loadClient(CLIENT)
  const react = client.react
  const picked = []
  const open = (capabilities) => {
    react.mount(react.React.createElement(client.get('ModelsEditor'), {
      app: { t: key => key }, family: 'pi-ai', rows: [], inherited: false, disabled: false, endpoint: 'https://relay.example/v1', capabilities,
      onChange: next => picked.push(next),
      discover: async () => ({ kind: 'found', source: 'live', candidates: [{ id: 'relay-chat', origin: 'provider' }] }),
    }))
  }
  t0.after(() => react.unmount())
  const data = { ...BUNDLED, source: 'live', generated: '2026-12-10T08:30:00.000Z', modelsDev: { source: 'https://models.dev/api.json', models: { 'relay-chat': { contextWindow: 1000000, maxTokens: 999, input: ['text', 'image'], reasoningEfforts: { low: 'low' } } } } }
  const pick = async () => {
    await react.settle()
    react.fire(react.one(node => node.type === 'ui.Button' && textOf(node) === 'fetchModels', '「获取可用模型」'), 'onClick')
    await react.settle()
    react.one(node => node.type === 'ui.Button' && textOf(node) === 'pickAddAll', '「添加全部」').props.onClick()
    await react.settle()
  }
  open(data)
  await pick()
  assert.deepEqual(picked.at(-1), [{ id: 'relay-chat', contextWindow: 1000000, input: ['text', 'image'], reasoningEfforts: { low: 'low' } }])
  open(undefined)
  await pick()
  assert.deepEqual(picked.at(-1), [{ id: 'relay-chat' }])
})

// ---- 入口 A：模型页标题行 ----

/** 按路径读设置里的值。 */
const getPath = (root, path) => path.reduce((node, key) => (node === undefined || node === null ? undefined : node[key]), root)
const schema = { getPath, rehydrate: value => value, nodeAtPath: () => undefined }
const t = (key, params) => (params === undefined ? key : `${key} ${JSON.stringify(params)}`)

/** 按文案表填占位符的 t：界面语言不同，文字不同（中文、英文各一张表）。 */
const dictT = dict => (key, params = {}) => {
  const text = dict[key]
  if (text === undefined) throw new Error(`文案表里没有 ${key}`)
  return text.replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? ''))
}

/** 一条提供商行：已添加，配置在 llm-pi-ai 的 providers 下。 */
const providerRow = (provider, extra = {}) => ({ entry: { provider, settingsNs: 'llm-pi-ai', settingsPath: ['providers', provider], ...extra.entry }, configured: true, ...extra.row })

/** 模型页的快照：两个命名空间，rows 是页面数据里的行。 */
function listSnapshot({ rows, user = {}, value = {}, deepseek = {}, writable = true, revision = 7 }) {
  return {
    status: 'ready', writable, checks: new Map(), catalog: { groups: [] }, rows,
    namespaces: new Map([
      ['llm-pi-ai', { ns: 'llm-pi-ai', revision, schema: {}, user, value, base: {} }],
      ['llm-deepseek', { ns: 'llm-deepseek', revision: revision + 1, schema: {}, user: {}, value: deepseek, base: {} }],
    ]),
  }
}

const LIVE_DATA = {
  generated: '2026-12-10T12:00:00.000Z', source: 'live',
  modelsDev: { source: 'https://models.dev/api.json', models: {
    'relay-chat': { contextWindow: 1000000, maxTokens: 131072, input: ['text', 'image'], reasoningEfforts: { low: 'low' } },
    'ds-chat': { contextWindow: 64000, input: ['text'] },
  } },
  openRouter: { source: 'https://openrouter.ai/api/v1/models', models: {} },
  endpoints: { source: 'https://models.dev/api.json', narrowed: {} },
}
const BUNDLED_DATA = { ...LIVE_DATA, generated: '2026-12-10', source: 'bundled', modelsDev: { source: 'https://models.dev/api.json', models: { 'relay-chat': { contextWindow: 200000, input: ['text'] } } } }

/**
 * 打开模型页。refresh、current 是两个接口的回答（可以是 Promise）；write 是写入的回答；discover 是读安装包目录的回答；
 * t 是翻译函数，省略时只回键名和参数。
 */
function openList(t0, { snapshot, refresh, current, write, discover, t: translate = t }) {
  const client = loadClient(CLIENT)
  const react = client.react
  const calls = []
  const app = {
    t: translate, schema, ctx: { locale: { getSnapshot: () => ({ active: 'zh' }) } },
    ops: {
      async discoverModels(ns, request) { calls.push(['discover', ns, request.provider]); return discover ?? { kind: 'refused', message: 'offline' } },
      async refreshCapabilities() { calls.push(['refresh']); return refresh },
      async capabilities() { calls.push(['current']); return current ?? { ok: true, data: BUNDLED_DATA } },
      async writeSettings(ns, ops, revision) { calls.push(['write', ns, ops, revision]); return typeof write === 'function' ? write(ns) : write ?? { kind: 'written', view: {} } },
    },
    store: {
      async load() { calls.push(['load']) },
      getSnapshot: () => snapshot,
      subscribe: () => () => {},
      setCapabilities(data) { calls.push(['set', data.source]) },
    },
  }
  react.mount(react.React.createElement(client.get('ListPage'), { app, snapshot, go() {} }))
  t0.after(() => react.unmount())
  const button = text => react.one(node => node.type === 'ui.Button' && textOf(node) === text, `按钮 ${text}`)
  const modal = () => react.one(node => node.type === 'ui.Modal' && node.props.title === 'capUpdate', '改动清单对话框')
  // 底栏只有一个按钮时是一个元素，多个按钮时是数组；统一成 { text, onClick, disabled }。
  const footer = () => {
    const node = modal().props.footer
    const children = node.props.children
    return (Array.isArray(children) ? children : [children]).map(child => (typeof child === 'string'
      ? { text: child, onClick: node.props.onClick, disabled: node.props.disabled }
      : { text: child.props.children, onClick: child.props.onClick, disabled: child.props.disabled }))
  }
  return {
    client, react, calls, button, modal, footer,
    rows: () => react.all(node => node.props.className === 'dms-crow').map(textOf),
    notes: () => react.all(node => typeof node.props.className === 'string' && /dms-(note|cgmeta|cgname)\b/.test(node.props.className)).map(textOf),
    entries: () => react.all(node => node.type === 'ui.Button' && textOf(node) === 'capUpdate').length,
    // 入口按钮的字：只回键名时是 capUpdate，按文案表翻译时是界面上的字。
    async open() {
      const entry = react.one(node => node.type === 'ui.Button' && (textOf(node) === 'capUpdate' || textOf(node) === MODEL_SETTINGS_ZH.capUpdate || textOf(node) === MODEL_SETTINGS_EN.capUpdate), '「更新能力数据」入口')
      react.fire(entry, 'onClick')
      await react.settle()
    },
    async clickFooter(text) {
      const item = footer().find(node => node.text === text)
      assert.ok(item, `底栏按钮 ${text}`)
      item.onClick()
      await react.settle()
    },
    async close() { modal().props.onClose(); await react.settle() },
  }
}

test('入口 A：点「更新能力数据」先现抓，列出要改的行（模型、字段、当前值 → 改为后的值），确认后直接写入', async (t0) => {
  const rows = [
    providerRow('deepseek'),
    providerRow('deepseek-account'),
    providerRow('kimi', { row: { configured: false } }),
  ]
  const snapshot = listSnapshot({ rows, user: { providers: { deepseek: { models: [{ id: 'relay-chat', contextWindow: 128000, input: ['text'], maxTokens: 4096 }] } } } })
  let release
  const pending = new Promise(resolve => { release = resolve })
  const page = openList(t0, { snapshot, refresh: pending })
  assert.equal(page.entries(), 1)
  await page.open()
  // 现抓还没回来：只显示「正在获取最新能力数据…」，底栏只有「取消」。
  assert.match(textOf(page.modal()), /capFetching/)
  assert.deepEqual(page.footer().map(node => node.text), ['cancel'])
  assert.deepEqual(page.rows(), [])
  release({ ok: true, data: LIVE_DATA })
  await page.react.settle()
  const date = page.client.get('capabilityDate')(LIVE_DATA.generated)
  assert.deepEqual(page.rows(), [
    'relay-chatcontextWindow128K1M',
    'relay-chatinputTypesinputTextinputText、inputImage',
    'relay-chatmodelReasoningcapUnsetlow',
  ])
  assert.ok(page.notes().includes(`capSourceLive {"date":"${date}"}`), page.notes().join(' / '))
  assert.ok(page.notes().includes('capGroupMeta {"models":1,"changes":3}'))
  // 最大输出 token 数不在清单里。
  assert.equal(/maxTokens/.test(textOf(page.modal())), false)
  assert.deepEqual(page.footer().map(node => node.text), ['cancel', 'capApply {"count":3}'])
  assert.deepEqual(page.calls.filter(call => call[0] === 'refresh' || call[0] === 'current' || call[0] === 'discover'), [['refresh']])
  await page.clickFooter('capApply {"count":3}')
  assert.deepEqual(page.calls.find(call => call[0] === 'write'), ['write', 'llm-pi-ai', [{
    op: 'set', path: ['providers', 'deepseek', 'models'],
    value: [{ id: 'relay-chat', contextWindow: 1000000, input: ['text', 'image'], reasoningEfforts: { low: 'low' }, maxTokens: 4096 }],
  }], 7])
  assert.ok(page.calls.some(call => call[0] === 'load'))
  assert.deepEqual(page.react.all(node => node.type === 'ui.Modal'), [])
  const notice = page.react.one(node => node.props.role === 'status' && /capDone/.test(textOf(node)), '结果提示')
  assert.equal(textOf(notice), 'capDone {"models":1,"changes":3}')
  assert.equal(notice.props.className, 'dms-note dms-ok')
})

test('入口 A：现抓失败时在清单顶部写明原因，改用 GET 到的数据接着列', async (t0) => {
  const snapshot = listSnapshot({ rows: [providerRow('deepseek')], user: { providers: { deepseek: { models: [{ id: 'relay-chat', contextWindow: 128000, input: ['text'] }] } } } })
  const page = openList(t0, { snapshot, refresh: { ok: false, message: 'models.dev returned HTTP 503' }, current: { ok: true, data: BUNDLED_DATA } })
  await page.open()
  const alert = page.react.one(node => node.props.role === 'alert', '失败提示')
  assert.equal(textOf(alert), t('capFetchFailed', { reason: t('capFailHttp', { source: 'models.dev', status: '503' }), date: '12-10' }))
  assert.ok(page.notes().includes('capSourceBundled {"date":"12-10"}'))
  assert.deepEqual(page.rows(), ['relay-chatcontextWindow128K200K'])
  assert.deepEqual(page.calls.filter(call => call[0] === 'refresh' || call[0] === 'current'), [['refresh'], ['current']])
  assert.deepEqual(page.footer().map(node => node.text), ['cancel', 'capApply {"count":1}'])
})

test('入口 A：清单里上下文窗口两边用同一种格式——缩写会把不同的值写成一样时，两边都写带千分位的完整数字；值相等的不进清单', async (t0) => {
  const data = { ...LIVE_DATA, modelsDev: { ...LIVE_DATA.modelsDev, models: {
    'exact-k': { contextWindow: 400000 },
    'binary-m': { contextWindow: 1000000 },
    'mixed': { contextWindow: 2000000 },
    'same': { contextWindow: 1000000 },
    'unset': { contextWindow: 1048576 },
  } } }
  const snapshot = listSnapshot({ rows: [providerRow('deepseek')], user: { providers: { deepseek: { models: [
    { id: 'exact-k', contextWindow: 128000 },
    { id: 'binary-m', contextWindow: 1048576 },
    { id: 'mixed', contextWindow: 1048576 },
    { id: 'same', contextWindow: 1000000 },
    { id: 'unset' },
  ] } } } })
  const page = openList(t0, { snapshot, refresh: { ok: true, data } })
  await page.open()
  assert.deepEqual(page.rows(), [
    // 两边都能缩写、缩写后不一样：照旧用缩写。
    'exact-kcontextWindow128K400K',
    // 1,048,576 和 1,000,000 缩写了都是「1M」：两边都写完整数字。
    'binary-mcontextWindow1,048,5761,000,000',
    // 一边能缩写、一边不能：两边都写完整数字，不用两种格式。
    'mixedcontextWindow1,048,5762,000,000',
    // 没填的一边写「未设置」，数字那边写完整数字。
    'unsetcontextWindowcapUnset1,048,576',
  ])
  // 1,000,000 和能力数据里的 1,000,000 相等：不进清单。
  assert.equal(page.rows().some(row => row.startsWith('same')), false)
  assert.deepEqual(page.footer().map(node => node.text), ['cancel', 'capApply {"count":4}'])
})

test('入口 A：现抓失败的原因按界面语言写——超时、HTTP 状态码、连不上、不是合法 JSON、超过大小上限写明地址和关键数字；其余少见的照原话', async (t0) => {
  const snapshot = listSnapshot({ rows: [providerRow('deepseek')], user: { providers: { deepseek: { models: [{ id: 'relay-chat', contextWindow: 128000, input: ['text'] }] } } } })
  const failed = async (message, dict) => {
    const page = openList(t0, { snapshot, t: dictT(dict), refresh: { ok: false, message }, current: { ok: true, data: BUNDLED_DATA } })
    await page.open()
    return textOf(page.react.one(node => node.props.role === 'alert', '失败提示'))
  }
  const cases = [
    ['models.dev request timed out after 100ms',
      '获取失败：models.dev 在 100 毫秒内没有响应。改用 12-10 的数据。',
      'Fetch failed: models.dev did not respond within 100 ms. Using the data from 12-10 instead.'],
    ['models.dev request timed out after 20000ms',
      '获取失败：models.dev 在 20,000 毫秒内没有响应。改用 12-10 的数据。',
      'Fetch failed: models.dev did not respond within 20,000 ms. Using the data from 12-10 instead.'],
    ['OpenRouter returned HTTP 503',
      '获取失败：OpenRouter 返回 HTTP 503。改用 12-10 的数据。',
      'Fetch failed: OpenRouter returned HTTP 503. Using the data from 12-10 instead.'],
    ['models.dev fetch failed: fetch failed (getaddrinfo ENOTFOUND models.dev)',
      '获取失败：连接 models.dev 失败（fetch failed (getaddrinfo ENOTFOUND models.dev)）。改用 12-10 的数据。',
      'Fetch failed: Connection to models.dev failed (fetch failed (getaddrinfo ENOTFOUND models.dev)). Using the data from 12-10 instead.'],
    ['OpenRouter stream read failed: terminated',
      '获取失败：连接 OpenRouter 失败（terminated）。改用 12-10 的数据。',
      'Fetch failed: Connection to OpenRouter failed (terminated). Using the data from 12-10 instead.'],
    ['models.dev returned invalid JSON: Unexpected token < in JSON at position 0',
      '获取失败：models.dev 返回的内容不是合法 JSON（Unexpected token < in JSON at position 0）。改用 12-10 的数据。',
      'Fetch failed: The response from models.dev is not valid JSON (Unexpected token < in JSON at position 0). Using the data from 12-10 instead.'],
    ['models.dev JSON root must be an object',
      '获取失败：models.dev 返回的 JSON 顶层不是对象。改用 12-10 的数据。',
      'Fetch failed: The JSON returned by models.dev is not an object at the top level. Using the data from 12-10 instead.'],
    ['OpenRouter response exceeds size limit (16777216 bytes)',
      '获取失败：OpenRouter 返回的内容超过大小上限（16,777,216 字节）。改用 12-10 的数据。',
      'Fetch failed: The response from OpenRouter exceeds the size limit (16,777,216 bytes). Using the data from 12-10 instead.'],
    // 少见的照后端原话。
    ['models.dev response contained no tracked models',
      '获取失败：models.dev response contained no tracked models。改用 12-10 的数据。',
      'Fetch failed: models.dev response contained no tracked models. Using the data from 12-10 instead.'],
  ]
  for (const [message, zh, en] of cases) {
    assert.equal(await failed(message, MODEL_SETTINGS_ZH), zh, message)
    assert.equal(await failed(message, MODEL_SETTINGS_EN), en, message)
  }
})

test('入口 A：来源标签写明这次用的是哪一份——现抓成功才写「现抓」；失败后改用之前现抓的缓存写「{date} 现抓的缓存」，改用随包数据写「随包（{date}）」', async (t0) => {
  const snapshot = listSnapshot({ rows: [providerRow('deepseek')], user: { providers: { deepseek: { models: [{ id: 'relay-chat', contextWindow: 128000, input: ['text'] }] } } } })
  const date = capabilityDate(LIVE_DATA.generated)
  const bundledDate = capabilityDate(GENERATED_CAPABILITIES.generated)
  const failure = { ok: false, message: 'models.dev request timed out after 100ms' }
  const source = async (refresh, current, dict = MODEL_SETTINGS_ZH) => {
    const page = openList(t0, { snapshot, t: dictT(dict), refresh, current })
    await page.open()
    return page.notes()
  }
  assert.ok((await source({ ok: true, data: LIVE_DATA })).includes(`能力数据 · ${date} · 现抓`))
  assert.ok((await source(failure, { ok: true, data: LIVE_DATA })).includes(`${date} 现抓的缓存`))
  assert.ok((await source(failure, { ok: true, data: BUNDLED_DATA })).includes('随包（12-10）'))
  // 连当前生效的数据都读不到：照随包的那一份算。
  assert.ok((await source(failure, { ok: false, message: 'HTTP 500' })).includes(`随包（${bundledDate}）`))
  assert.ok((await source({ ok: true, data: LIVE_DATA }, undefined, MODEL_SETTINGS_EN)).includes(`Capability data · ${date} · fetched now`))
  assert.ok((await source(failure, { ok: true, data: LIVE_DATA }, MODEL_SETTINGS_EN)).includes(`${date} cache from an earlier fetch`))
  assert.ok((await source(failure, { ok: true, data: BUNDLED_DATA }, MODEL_SETTINGS_EN)).includes('Bundled (12-10)'))
})

test('入口 A：全部已经一致时只写「没有变更。」，底栏只有「关闭」，不写任何设置', async (t0) => {
  const snapshot = listSnapshot({ rows: [providerRow('deepseek')], user: { providers: { deepseek: { models: [{ id: 'relay-chat', contextWindow: 1000000, input: ['text', 'image'], reasoningEfforts: { low: 'low' }, maxTokens: 1 }] } } } })
  const page = openList(t0, { snapshot, refresh: { ok: true, data: LIVE_DATA } })
  await page.open()
  assert.match(textOf(page.modal()), /capNoChanges/)
  assert.match(textOf(page.modal()), /capNoChangesHint/)
  assert.deepEqual(page.rows(), [])
  assert.deepEqual(page.footer().map(node => node.text), ['close'])
  await page.clickFooter('close')
  assert.deepEqual(page.react.all(node => node.type === 'ui.Modal'), [])
  assert.equal(page.calls.some(call => call[0] === 'write'), false)
})

test('入口 A：查不到能力数据的模型单独列在最后、标「未变更」；按钮上的数量只算要改的', async (t0) => {
  const rows = [providerRow('deepseek'), providerRow('my-relay', { entry: { declared: true, displayName: '我的中转站' } })]
  const snapshot = listSnapshot({ rows, user: { providers: {
    deepseek: { models: [{ id: 'relay-chat', contextWindow: 128000, input: ['text'] }] },
    'my-relay': { models: [{ id: 'my-relay-model' }] },
  } } })
  const page = openList(t0, { snapshot, refresh: { ok: true, data: LIVE_DATA } })
  await page.open()
  assert.deepEqual(page.rows(), [
    'relay-chatcontextWindow128K1M',
    'relay-chatinputTypesinputTextinputText、inputImage',
    'relay-chatmodelReasoningcapUnsetlow',
  ])
  const unknown = page.react.one(node => node.props.className === 'dms-cunk', '查不到数据的行')
  assert.match(textOf(unknown), /我的中转站/)
  assert.match(textOf(unknown), /my-relay-model/)
  assert.ok(page.notes().includes('capUnknownTitle'))
  assert.ok(page.notes().includes('capUnknownMeta {"count":1}'))
  assert.deepEqual(page.footer().map(node => node.text), ['cancel', 'capApply {"count":3}'])
  await page.clickFooter('capApply {"count":3}')
  const written = page.calls.find(call => call[0] === 'write')[2]
  assert.deepEqual(written.map(op => op.path.join('.')), ['providers.deepseek.models'])
  assert.deepEqual(written[0].value.map(model => model.id), ['relay-chat'])
})

test('入口 A：还在用安装包自带模型目录的提供商，模型行向本机读一次目录，有改动才写进这一家自己的配置', async (t0) => {
  const snapshot = listSnapshot({ rows: [providerRow('deepseek')], value: { providers: { deepseek: { models: [{ id: 'relay-chat' }] } } } })
  const page = openList(t0, { snapshot, refresh: { ok: true, data: LIVE_DATA }, discover: { kind: 'found', models: [{ id: 'relay-chat', contextWindow: 128000, inputModalities: ['text'] }] } })
  await page.open()
  assert.ok(page.calls.some(call => call[0] === 'discover' && call[1] === 'llm-pi-ai' && call[2] === 'deepseek'))
  assert.deepEqual(page.rows(), [
    'relay-chatcontextWindow128K1M',
    'relay-chatinputTypesinputTextinputText、inputImage',
    'relay-chatmodelReasoningcapUnsetlow',
  ])
  await page.clickFooter('capApply {"count":3}')
  assert.deepEqual(page.calls.find(call => call[0] === 'write')[2], [{
    op: 'set', path: ['providers', 'deepseek', 'models'],
    value: [{ id: 'relay-chat', contextWindow: 1000000, input: ['text', 'image'], reasoningEfforts: { low: 'low' } }],
  }])
})

test('入口 A：读不到这一家的模型列表时写明未检查，不写这一家', async (t0) => {
  const snapshot = listSnapshot({ rows: [providerRow('deepseek')] })
  const page = openList(t0, { snapshot, refresh: { ok: true, data: LIVE_DATA }, discover: { kind: 'refused', message: 'offline' } })
  await page.open()
  assert.ok(page.notes().some(note => /^capUnreadable \{"provider":"[^"]+"\}$/.test(note)), page.notes().join(' / '))
  assert.deepEqual(page.rows(), [])
  assert.deepEqual(page.footer().map(node => node.text), ['close'])
})

test('入口 A：写入失败时写明原因；被别处改过时重新读取并提示再点一次', async (t0) => {
  const snapshot = listSnapshot({ rows: [providerRow('deepseek')], user: { providers: { deepseek: { models: [{ id: 'relay-chat', contextWindow: 128000 }] } } } })
  const failed = openList(t0, { snapshot, refresh: { ok: true, data: LIVE_DATA }, write: { kind: 'refused', message: 'nope' } })
  await failed.open()
  await failed.clickFooter('capApply {"count":3}')
  const alert = failed.react.one(node => node.props.role === 'alert' && /saveFailed/.test(textOf(node)), '失败提示')
  assert.equal(textOf(alert), 'saveFailed {"message":"nope"}')
  assert.equal(alert.props.className, 'dms-note dms-err')
  const conflicted = openList(t0, { snapshot, refresh: { ok: true, data: LIVE_DATA }, write: { kind: 'conflict', message: 'changed' } })
  await conflicted.open()
  await conflicted.clickFooter('capApply {"count":3}')
  assert.equal(textOf(conflicted.react.one(node => node.props.role === 'alert' && /capConflict/.test(textOf(node)), '冲突提示')), 'capConflict')
  assert.ok(conflicted.calls.some(call => call[0] === 'load'))
})

test('入口 A：两个命名空间里有一边写失败时，写明已写了多少、谁没写进去', async (t0) => {
  const rows = [
    providerRow('deepseek'),
    { entry: { provider: 'deepseek-official', settingsNs: 'llm-deepseek', settingsPath: ['providers', 'deepseek-official'] }, configured: true },
  ]
  const snapshot = listSnapshot({
    rows,
    user: { providers: { deepseek: { models: [{ id: 'relay-chat', contextWindow: 128000, input: ['text'] }] } } },
    deepseek: { providers: { 'deepseek-official': { models: [{ id: 'ds-chat', contextWindow: 128000, inputModalities: ['text'] }] } } },
  })
  const page = openList(t0, { snapshot, refresh: { ok: true, data: LIVE_DATA }, write: ns => (ns === 'llm-deepseek' ? { kind: 'refused', message: 'nope' } : { kind: 'written', view: {} }) })
  await page.open()
  assert.deepEqual(page.rows(), [
    'relay-chatcontextWindow128K1M',
    'relay-chatinputTypesinputTextinputText、inputImage',
    'relay-chatmodelReasoningcapUnsetlow',
    'ds-chatcontextWindow128K64K',
  ])
  await page.clickFooter('capApply {"count":4}')
  assert.deepEqual(page.calls.filter(call => call[0] === 'write').map(call => [call[1], call[3]]), [['llm-pi-ai', 7], ['llm-deepseek', 8]])
  const alert = page.react.one(node => node.props.role === 'alert' && /capPartial/.test(textOf(node)), '部分写入提示')
  assert.match(textOf(alert), /^capPartial \{"models":1,"changes":3,"failed":"[^"]+","message":"nope"\}$/)
})

test('入口 A：设置文档只读时不放这个入口', async (t0) => {
  const snapshot = listSnapshot({ rows: [providerRow('deepseek')], writable: false })
  const page = openList(t0, { snapshot })
  assert.equal(page.entries(), 0)
})

// ---- 入口 B：提供商详情页标题行 ----

/**
 * 打开提供商详情页（DeepSeek，llm-pi-ai）。user、value 是设置里的用户层和生效值；discover 是读安装包目录的回答；
 * catalogProtocols 是目录协议的回答；refresh 是现抓的回答；write 是写入的回答。
 */
function openDetail(t0, { user = {}, value = {}, discover, catalogProtocols, refresh, writable = true, write }) {
  const client = loadClient(CLIENT)
  const react = client.react
  const calls = []
  const namespace = { ns: 'llm-pi-ai', revision: 7, schema: {}, user, value, base: {} }
  const row = { entry: { provider: 'deepseek', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'deepseek'], nativeAuth: { env: ['DEEPSEEK_API_KEY'] } }, configured: true, removable: true }
  const snapshot = { status: 'ready', writable, checks: new Map(), rows: [row], catalog: { groups: [], default: undefined }, namespaces: new Map([['llm-pi-ai', namespace]]) }
  const app = {
    t, schema, ctx: { locale: { getSnapshot: () => ({ active: 'zh' }) } },
    ops: {
      async discoverModels(ns, request) { calls.push(['discover', ns, request.provider]); return discover ?? { kind: 'refused', message: 'offline' } },
      async catalogProtocols(provider) { calls.push(['protocols', provider]); return catalogProtocols ?? { ok: false, reason: 'noCatalog' } },
      async refreshCapabilities() { calls.push(['refresh']); return refresh ?? { ok: true, data: LIVE_DATA } },
      async capabilities() { calls.push(['current']); return { ok: true, data: BUNDLED_DATA } },
      async writeSettings(ns, ops, revision) { calls.push(['write', ns, ops, revision]); return write ?? { kind: 'written', view: { revision: revision + 1, user, value, base: {} } } },
      async storeCredential() { return undefined },
      async removeCredential() { return undefined },
      async setDefaultModel() { return { ok: true } },
      async check() { return { ok: true } },
    },
    store: {
      async load() { calls.push(['load']) },
      setCheck() {},
      getSnapshot: () => snapshot,
      subscribe: () => () => {},
      setCapabilities(data) { calls.push(['set', data.source]) },
    },
  }
  react.mount(react.React.createElement(client.get('ProviderDetail'), { app, go() {}, snapshot, row, namespace }))
  t0.after(() => react.unmount())
  const button = text => react.one(node => node.type === 'ui.Button' && textOf(node) === text, `按钮 ${text}`)
  const modal = () => react.one(node => node.type === 'ui.Modal' && node.props.title === 'capUpdate', '改动清单对话框')
  const footer = () => {
    const node = modal().props.footer
    const children = node.props.children
    return (Array.isArray(children) ? children : [children]).map(child => (typeof child === 'string'
      ? { text: child, onClick: node.props.onClick, disabled: node.props.disabled }
      : { text: child.props.children, onClick: child.props.onClick, disabled: child.props.disabled }))
  }
  return {
    client, react, calls, button, modal, footer,
    rows: () => react.all(node => node.props.className === 'dms-crow').map(textOf),
    notes: () => react.all(node => typeof node.props.className === 'string' && /dms-(note|cgmeta|cgname)\b/.test(node.props.className)).map(textOf),
    entries: () => react.all(node => node.type === 'ui.Button' && textOf(node) === 'capUpdate').length,
    editor: heading => react.instancesOf(client.get('ModelsEditor')).find(item => heading === undefined ? item.props.heading === undefined : item.props.heading === heading),
    notice: () => textOf(react.one(node => typeof node.props.className === 'string' && /^dms-note (dms-ok|dms-err)$/.test(node.props.className) && node.props.role !== undefined, '页头提示')),
    // 页头的全部提示（「已保存」和带原因的那几条）。
    notices: () => react.all(node => typeof node.props.className === 'string' && /^dms-note (dms-ok|dms-err)$/.test(node.props.className) && node.props.role !== undefined).map(textOf),
    saves: () => react.all(node => node.type === 'ui.Button' && textOf(node) === 'save').length,
    async open() { react.fire(button('capUpdate'), 'onClick'); await react.settle() },
    async clickFooter(text) {
      const item = footer().find(node => node.text === text)
      assert.ok(item, `底栏按钮 ${text}`)
      item.onClick()
      await react.settle()
    },
    async save() { react.fire(button('save'), 'onClick'); await react.settle() },
    async cancel() { react.fire(button('cancel'), 'onClick'); await react.settle() },
    async reload() { react.fire(button('reload'), 'onClick'); await react.settle() },
  }
}

test('入口 B：详情页标题行有同一个按钮；确认后只改本页草稿（不写入），提示写明保存后写入，由底栏「保存」写入', async (t0) => {
  const user = { providers: { deepseek: { models: [{ id: 'relay-chat', contextWindow: 128000, input: ['text'], maxTokens: 4096 }] } } }
  const page = openDetail(t0, { user, value: user })
  await page.react.settle()
  assert.equal(page.entries(), 1)
  assert.equal(page.saves(), 0)
  await page.open()
  assert.deepEqual(page.rows(), [
    'relay-chatcontextWindow128K1M',
    'relay-chatinputTypesinputTextinputText、inputImage',
    'relay-chatmodelReasoningcapUnsetlow',
  ])
  assert.equal(/maxTokens/.test(textOf(page.modal())), false)
  await page.clickFooter('capApply {"count":3}')
  assert.equal(page.calls.some(call => call[0] === 'write'), false)
  assert.equal(page.calls.some(call => call[0] === 'load'), false)
  assert.deepEqual(page.react.all(node => node.type === 'ui.Modal' && node.props.title === 'capUpdate'), [])
  assert.deepEqual(page.editor().props.rows, [{ id: 'relay-chat', contextWindow: 1000000, input: ['text', 'image'], reasoningEfforts: { low: 'low' }, maxTokens: 4096 }])
  assert.equal(page.notice(), 'capDoneDraft {"models":1,"changes":3}')
  assert.equal(page.saves(), 1)
  await page.save()
  assert.deepEqual(page.calls.find(call => call[0] === 'write'), ['write', 'llm-pi-ai', [{
    op: 'set', path: ['providers', 'deepseek', 'models'],
    value: [{ id: 'relay-chat', contextWindow: 1000000, input: ['text', 'image'], reasoningEfforts: { low: 'low' }, maxTokens: 4096 }],
  }], 7])
})

test('入口 B：这条提示只在草稿还带着这些改动时留着；「取消」丢掉草稿、「保存」写进去之后页头都不再有它', async (t0) => {
  const user = { providers: { deepseek: { models: [{ id: 'relay-chat', contextWindow: 128000, input: ['text'], maxTokens: 4096 }] } } }
  const dropped = openDetail(t0, { user, value: user })
  await dropped.react.settle()
  await dropped.open()
  await dropped.clickFooter('capApply {"count":3}')
  assert.deepEqual(dropped.notices(), ['capDoneDraft {"models":1,"changes":3}'])
  await dropped.cancel()
  // 草稿回到原样，页脚不再有「保存」，页头也不再留着「保存后写入」。
  assert.deepEqual(dropped.editor().props.rows, [{ id: 'relay-chat', contextWindow: 128000, input: ['text'], maxTokens: 4096 }])
  assert.equal(dropped.saves(), 0)
  assert.deepEqual(dropped.notices(), [])

  const saved = openDetail(t0, { user, value: user })
  await saved.react.settle()
  await saved.open()
  await saved.clickFooter('capApply {"count":3}')
  await saved.save()
  // 写进去了：页头只留「已保存」，不再留着「保存后写入」。
  assert.equal(saved.notices().filter(note => /^capDoneDraft/.test(note)).length, 0)
  assert.equal(saved.notices().filter(note => /^saved /.test(note)).length, 1)
})

test('入口 B：保存没成功时草稿和这条提示都还在（改动还没写进去）', async (t0) => {
  const user = { providers: { deepseek: { models: [{ id: 'relay-chat', contextWindow: 128000, input: ['text'], maxTokens: 4096 }] } } }
  const page = openDetail(t0, { user, value: user, write: { kind: 'failed', message: 'boom' } })
  await page.react.settle()
  await page.open()
  await page.clickFooter('capApply {"count":3}')
  await page.save()
  // 页脚写明保存失败；页头的提示还在：这些改动确实还没写进去。
  assert.ok(page.notices().includes('saveFailed {"message":"boom"}'))
  assert.deepEqual(page.notices().filter(note => /^capDoneDraft/.test(note)), ['capDoneDraft {"models":1,"changes":3}'])
  assert.deepEqual(page.editor().props.rows, [{ id: 'relay-chat', contextWindow: 1000000, input: ['text', 'image'], reasoningEfforts: { low: 'low' }, maxTokens: 4096 }])
  assert.equal(page.saves(), 1)
})

test('入口 B：保存遇到冲突后点「重新读取」，草稿换成最新的，页头不再留着这条提示', async (t0) => {
  const user = { providers: { deepseek: { models: [{ id: 'relay-chat', contextWindow: 128000, input: ['text'], maxTokens: 4096 }] } } }
  const page = openDetail(t0, { user, value: user, write: { kind: 'conflict' } })
  await page.react.settle()
  await page.open()
  await page.clickFooter('capApply {"count":3}')
  await page.save()
  assert.deepEqual(page.notices().filter(note => /^capDoneDraft/.test(note)), ['capDoneDraft {"models":1,"changes":3}'])
  await page.reload()
  assert.deepEqual(page.editor().props.rows, [{ id: 'relay-chat', contextWindow: 128000, input: ['text'], maxTokens: 4096 }])
  assert.deepEqual(page.notices(), [])
})

test('入口 B：还在用安装包自带模型目录时，确认后目录变成这一页的草稿（页脚出现「保存」），保存才写进配置', async (t0) => {
  const page = openDetail(t0, { value: { providers: { deepseek: {} } }, discover: { kind: 'found', models: [{ id: 'relay-chat', contextWindow: 128000, inputModalities: ['text'] }] } })
  await page.react.settle()
  assert.equal(page.saves(), 0)
  await page.open()
  assert.deepEqual(page.rows(), [
    'relay-chatcontextWindow128K1M',
    'relay-chatinputTypesinputTextinputText、inputImage',
    'relay-chatmodelReasoningcapUnsetlow',
  ])
  await page.clickFooter('capApply {"count":3}')
  assert.equal(page.saves(), 1)
  assert.deepEqual(page.editor().props.rows, [{ id: 'relay-chat', contextWindow: 1000000, input: ['text', 'image'], reasoningEfforts: { low: 'low' } }])
  await page.save()
  assert.deepEqual(page.calls.find(call => call[0] === 'write')[2], [{
    op: 'set', path: ['providers', 'deepseek', 'models'],
    value: [{ id: 'relay-chat', contextWindow: 1000000, input: ['text', 'image'], reasoningEfforts: { low: 'low' } }],
  }])
})

test('入口 B：目录外的模型（伴随条目）也算这一家，单独一组；确认后改的是「目录外的模型」那份草稿', async (t0) => {
  const companion = { displayName: 'DeepSeek（OpenAI Chat Completions）', api: 'openai-completions', baseURL: 'https://api.deepseek.com/v1', apiKeyEnv: 'DEEPSEEK_API_KEY', models: [{ id: 'relay-chat', contextWindow: 128000 }] }
  const user = { providers: { deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' }, 'deepseek--openai': companion } }
  const protocols = { ok: true, mixed: true, protocols: { 'openai-completions': { base: 'https://api.deepseek.com/v1', compat: {} } }, models: [{ id: 'catalog-model', api: 'openai-completions' }] }
  const page = openDetail(t0, { user, value: user, catalogProtocols: protocols, discover: { kind: 'found', models: [{ id: 'catalog-model' }] } })
  await page.react.settle()
  await page.open()
  assert.deepEqual(page.rows(), [
    'relay-chatcontextWindow128K1M',
    'relay-chatinputTypescapUnsetinputText、inputImage',
    'relay-chatmodelReasoningcapUnsetlow',
  ])
  assert.ok(page.notes().includes('companionModels'), page.notes().join(' / '))
  // 安装包目录里的模型查不到能力数据：单列、未变更。
  assert.ok(page.notes().includes('capUnknownMeta {"count":1}'))
  assert.match(textOf(page.react.one(node => node.props.className === 'dms-cunk', '查不到数据的行')), /catalog-model/)
  await page.clickFooter('capApply {"count":3}')
  assert.deepEqual(page.editor('companionModels').props.rows, [{
    id: 'relay-chat', contextWindow: 1000000, input: ['text', 'image'], reasoningEfforts: { low: 'low' }, __api: 'openai-completions', __from: 'deepseek--openai',
  }])
  assert.equal(page.notice(), 'capDoneDraft {"models":1,"changes":3}')
  await page.save()
  const written = page.calls.find(call => call[0] === 'write')[2]
  assert.deepEqual(written.find(op => op.path.join('.') === 'providers.deepseek--openai.models'), {
    op: 'set', path: ['providers', 'deepseek--openai', 'models'],
    value: [{ id: 'relay-chat', contextWindow: 1000000, input: ['text', 'image'], reasoningEfforts: { low: 'low' } }],
  })
})

test('入口 B：Gemini API 的目录外模型只收四档且参数值同名，能力数据里的档位对不上就不列、不改', async (t0) => {
  const companion = { displayName: 'DeepSeek（Gemini API）', api: 'google-generative-ai', baseURL: 'https://api.deepseek.com/v1', apiKeyEnv: 'DEEPSEEK_API_KEY', models: [{ id: 'relay-chat', contextWindow: 128000 }] }
  const user = { providers: { deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' }, 'deepseek--gemini': companion } }
  const protocols = { ok: true, mixed: true, protocols: { 'google-generative-ai': { base: 'https://api.deepseek.com/v1', compat: {} } }, models: [{ id: 'catalog-model', api: 'google-generative-ai' }] }
  const page = openDetail(t0, { user, value: user, catalogProtocols: protocols, discover: { kind: 'found', models: [{ id: 'catalog-model' }] } })
  await page.react.settle()
  await page.open()
  assert.deepEqual(page.rows(), [
    'relay-chatcontextWindow128K1M',
    'relay-chatinputTypescapUnsetinputText、inputImage',
  ])
  await page.clickFooter('capApply {"count":2}')
  assert.deepEqual(page.editor('companionModels').props.rows, [{
    id: 'relay-chat', contextWindow: 1000000, input: ['text', 'image'], __api: 'google-generative-ai', __from: 'deepseek--gemini',
  }])
})

test('入口 B：安装包目录还没读到时入口先不亮；设置文档只读时不放入口', async (t0) => {
  let release
  const pending = new Promise(resolve => { release = resolve })
  const loading = openDetail(t0, { discover: pending })
  await loading.react.settle()
  assert.equal(loading.button('capUpdate').props.disabled, true)
  release({ kind: 'found', models: [] })
  await loading.react.settle()
  assert.equal(loading.button('capUpdate').props.disabled, false)
  const readOnly = openDetail(t0, { writable: false })
  await readOnly.react.settle()
  assert.equal(readOnly.entries(), 0)
})
