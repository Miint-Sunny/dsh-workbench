/**
 * 余额与额度的 MiniMax M Plan。feat#274：按 llm-pi-ai 配置里的 API 地址认出自定义的提供商（lib/quota-adapters.js 的
 * mPlanAdapters），解析 token_plan/remains（字段照第三方记录），HTTP 200 里的错误码（base_resp.status_code）
 * 按认证失败或返回格式不对报，行加载后每次查询重读配置、按这一家自己的路由 id 解析凭据。feat#277：DSH 自带的
 * minimax-cn、minimax 两条路由也按路由 id 查；两种都只查订阅 Key（sk-cp- 开头），按量计费的 API 密钥不查、不列；
 * 两种认出同一个路由 id 时只查一次。不出网。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, createQuotaService } from '../lib/quota.js'
import { QUOTA_ADAPTERS, adapterById, mPlanAdapters } from '../lib/quota-adapters.js'

const CN_REMAINS = 'https://www.minimax.cn/v1/token_plan/remains'
const INTL_REMAINS = 'https://www.minimax.io/v1/token_plan/remains'
/** 5 小时窗口和每周窗口的结束时间（毫秒，取自第三方记录里的样例）。 */
const END = 1780365600000
const WEEK_END = 1780848000000

/** 一份 token_plan/remains 的回答：general 用给的字段，另带一项 video。 */
function remains(general, extra = {}) {
  return {
    base_resp: { status_code: 0, status_msg: 'success' },
    model_remains: [
      { model_name: 'video', current_interval_remaining_percent: 3, current_weekly_remaining_percent: 4, end_time: END, weekly_end_time: WEEK_END },
      ...general === undefined ? [] : [{ model_name: 'general', ...general }],
    ],
    ...extra,
  }
}

const PERCENT_GENERAL = {
  current_interval_remaining_percent: 72.5, current_interval_total_count: 0, current_interval_usage_count: 0,
  start_time: END - 5 * 3600_000, end_time: END, remains_time: 3600_000,
  current_weekly_remaining_percent: 90, current_weekly_total_count: 0, current_weekly_usage_count: 0,
  weekly_start_time: WEEK_END - 7 * 86400_000, weekly_end_time: WEEK_END, weekly_remains_time: 86400_000,
}

const parseOf = providers => mPlanAdapters(providers)[0].parse

test('feat#274 M Plan 按 API 地址认：自定义提供商用它自己的路由 id，国内查 minimax.cn、国际查 minimax.io；别的地址不认', () => {
  const adapters = mPlanAdapters({
    'my-plan': { displayName: '我的 M Plan', apiKeyEnv: 'MY_PLAN_KEY', api: 'anthropic-messages', baseURL: 'https://API.minimax.cn/anthropic/' },
    relay: { baseURL: 'https://api.minimax.cn/v1' },
    'old-domain': { baseURL: 'https://api.minimaxi.com/anthropic' },
    'with-query': { baseURL: 'https://api.minimax.io/anthropic?x=1' },
    broken: null,
    'no-url': {},
    'intl-plan': { baseURL: 'https://api.minimax.io/anthropic' },
  })
  assert.deepEqual(adapters.map(adapter => [adapter.id, adapter.name, adapter.kind, adapter.url]), [
    ['my-plan', '我的 M Plan', 'plan', CN_REMAINS],
    ['intl-plan', 'MiniMax M Plan', 'plan', INTL_REMAINS],
  ])
  assert.deepEqual(adapters[0].headers('sk-cp-key'), { authorization: 'Bearer sk-cp-key' })
  assert.deepEqual(mPlanAdapters(undefined), [])
  assert.deepEqual(mPlanAdapters({}), [])
})

test('feat#274 M Plan 解析：只读 general，出 5 小时和每周两个窗口，用掉的 = 100 − 剩余百分比，重置时间用 end_time、weekly_end_time；video 不读', () => {
  const parse = parseOf({ p: { baseURL: 'https://api.minimax.cn/anthropic' } })
  assert.deepEqual(parse(200, remains(PERCENT_GENERAL)), {
    plan: undefined,
    windows: [
      { key: '5h', percent: 27.5, resetsAt: new Date(END).toISOString() },
      { key: 'week', percent: 10, resetsAt: new Date(WEEK_END).toISOString() },
    ],
  })
  // 套餐名：顶层优先，其次 general 这一项。
  assert.equal(parse(200, remains(PERCENT_GENERAL, { current_subscribe_title: 'Explore', plan_name: 'x' })).plan, 'Explore')
  assert.equal(parse(200, remains({ ...PERCENT_GENERAL, plan_name: 'Build' })).plan, 'Build')
  assert.equal(parse(200, remains(PERCENT_GENERAL, { plan: { name: 'not a string' } })).plan, undefined)
  // 百分比夹进 0–100。
  assert.equal(parse(200, remains({ ...PERCENT_GENERAL, current_interval_remaining_percent: -5 })).windows[0].percent, 100)
})

test('feat#274 M Plan 解析：没有剩余百分比时按次数算（用掉的 ÷ 总数）；总数为 0（积分制）的窗口不出', () => {
  const parse = parseOf({ p: { baseURL: 'https://api.minimax.io/anthropic' } })
  const counted = remains({
    current_interval_total_count: 600, current_interval_usage_count: 150, end_time: END,
    current_weekly_total_count: 0, current_weekly_usage_count: 0, weekly_end_time: WEEK_END,
  })
  assert.deepEqual(parse(200, counted).windows, [{ key: '5h', percent: 25, resetsAt: new Date(END).toISOString() }])
})

test('feat#274 M Plan 解析：缺 general、model_remains 不是数组、两个窗口都算不出、HTTP 不是 200 时答 undefined（按返回格式不对报）', () => {
  const parse = parseOf({ p: { baseURL: 'https://api.minimax.cn/anthropic' } })
  assert.equal(parse(200, remains(undefined)), undefined)
  assert.equal(parse(200, { base_resp: { status_code: 0 }, model_remains: 'x' }), undefined)
  assert.equal(parse(200, remains({ current_interval_total_count: 0, current_interval_usage_count: 0 })), undefined)
  assert.equal(parse(200, null), undefined)
  assert.equal(parse(500, remains(PERCENT_GENERAL)), undefined)
})

/** 默认只有一家按地址认出的 M Plan（id my-plan）的查询服务：fetcher 按 behavior 答，日志收在 warnings 里；默认每家的密钥都是订阅 Key。 */
function mPlanService(behavior, { adapters = [], configured, resolveKey } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dwb-quota-mplan-'))
  const calls = []
  const warnings = []
  let t = 5_000_000
  const service = createQuotaService({
    dir,
    adapters,
    configuredAdapters: configured ?? (() => mPlanAdapters({ 'my-plan': { displayName: 'MiniMax M Plan 国内', baseURL: 'https://api.minimax.cn/anthropic' } })),
    fetcher: async (url, init) => { calls.push({ url, init }); return behavior(url) },
    resolveKey: resolveKey ?? (adapter => `sk-cp-secret-${adapter.id}`),
    getConfig: () => ({ timeoutSeconds: 10, cacheSeconds: 300 }),
    now: () => t,
    logger: { warn: message => warnings.push(message), info: () => {} },
  })
  return { dir, calls, warnings, service, advance: ms => { t += ms }, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}
const jsonResponse = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const LOGIN_FAIL = { base_resp: { status_code: 1004, status_msg: "login fail: Please carry the API secret key in the 'Authorization' field of the request header" } }

test('feat#274 M Plan 的错误码：1004 按认证失败，别的非 0 码按返回格式不对；日志只写路由 id 和错误码，不写密钥；失败时回退上次成功的值', async () => {
  let answer = jsonResponse(200, LOGIN_FAIL)
  const q = mPlanService(() => answer)
  try {
    let response = await q.service.overview()
    assert.deepEqual(response.providers, [{ id: 'my-plan', name: 'MiniMax M Plan 国内', state: 'auth-failed', queriedAt: 5_000_000, stale: false }])
    assert.equal(q.calls[0].url, CN_REMAINS)
    assert.equal(q.calls[0].init.headers.authorization, 'Bearer sk-cp-secret-my-plan')
    assert.deepEqual(q.warnings, ['dsh-workbench/quota: my-plan 答了错误码 1004'])

    answer = jsonResponse(200, { base_resp: { status_code: 2013, status_msg: 'invalid params' } })
    response = await q.service.overview({ refresh: true })
    assert.equal(response.providers[0].state, 'unexpected')

    answer = jsonResponse(200, remains(PERCENT_GENERAL, { current_subscribe_title: 'Explore' }))
    response = await q.service.overview({ refresh: true })
    assert.deepEqual(response.providers[0].windows.map(window => [window.key, window.percent]), [['5h', 27.5], ['week', 10]])
    assert.equal(response.providers[0].plan, 'Explore')

    q.advance(1000)
    answer = jsonResponse(200, LOGIN_FAIL)
    response = await q.service.overview({ refresh: true })
    assert.equal(response.providers[0].state, 'auth-failed')
    assert.equal(response.providers[0].stale, true)
    assert.equal(response.providers[0].windows.length, 2)

    const leaked = [...q.warnings, JSON.stringify(response), readFileSync(join(q.dir, 'quota-state.json'), 'utf8')].filter(text => text.includes('sk-cp-secret'))
    assert.deepEqual(leaked, [])
  } finally { q.cleanup() }
})

test('feat#274 按配置认出的 M Plan 排在按路由 id 认的几家后面；feat#277 路由 id 和前面重复的不另查：配置里自带的 minimax 写了 M Plan 的地址，同一把密钥只查一次、只列一行', async () => {
  const configured = () => mPlanAdapters({
    'opencode-go': { baseURL: 'https://api.minimax.io/anthropic' },
    minimax: { displayName: '国际站', baseURL: 'https://api.minimax.io/anthropic' },
    mine: { baseURL: 'https://api.minimax.io/anthropic' },
  })
  const q = mPlanService(url => (url === INTL_REMAINS ? jsonResponse(200, remains(PERCENT_GENERAL)) : jsonResponse(500, {})), { adapters: QUOTA_ADAPTERS, configured })
  try {
    const response = await q.service.overview()
    assert.deepEqual(response.providers.map(provider => [provider.id, provider.name]), [
      ['deepseek-official', 'DeepSeek'], ['opencode-go', 'OpenCode Go'], ['zai-coding-cn', 'GLM Coding Plan'],
      ['minimax-cn', 'MiniMax M Plan 国内'], ['minimax', 'MiniMax M Plan 国际'], ['mine', 'MiniMax M Plan'],
    ])
    const sentWith = id => q.calls.filter(call => call.init.headers.authorization === `Bearer sk-cp-secret-${id}`).map(call => call.url)
    assert.deepEqual(sentWith('minimax'), [INTL_REMAINS])
    assert.deepEqual(sentWith('opencode-go'), ['https://opencode.ai/zen/go/v1/usage'])
    assert.deepEqual(sentWith('mine'), [INTL_REMAINS])
    assert.equal(q.calls.length, 6)
    assert.deepEqual(response.providers.filter(provider => provider.state === 'ok').map(provider => provider.id), ['minimax', 'mine'])
  } finally { q.cleanup() }
})

test('feat#277 自带的两条路由：订阅 Key 才查、才列出；按量计费的 API 密钥不查、不列、不报错；日志、响应、状态文件里都没有密钥', async () => {
  const keys = { 'minimax-cn': 'sk-cp-secret-cn', minimax: 'sk-api-secret-paygo' }
  const q = mPlanService(() => jsonResponse(200, remains(PERCENT_GENERAL)), { adapters: QUOTA_ADAPTERS, configured: () => [], resolveKey: adapter => keys[adapter.id] })
  try {
    let response = await q.service.overview()
    assert.deepEqual(response.providers.map(provider => [provider.id, provider.name, provider.state]), [['minimax-cn', 'MiniMax M Plan 国内', 'ok']])
    assert.deepEqual(q.calls.map(call => [call.url, call.init.headers.authorization]), [[CN_REMAINS, 'Bearer sk-cp-secret-cn']])
    assert.deepEqual(q.warnings, [])
    // 国际站换成订阅 Key：下一次查询就查、就列出。
    keys.minimax = 'sk-cp-secret-intl'
    response = await q.service.overview({ refresh: true })
    assert.deepEqual(response.providers.map(provider => [provider.id, provider.state]), [['minimax-cn', 'ok'], ['minimax', 'ok']])
    assert.deepEqual(q.calls.slice(1).map(call => `${call.url} ${call.init.headers.authorization}`).sort(), [`${CN_REMAINS} Bearer sk-cp-secret-cn`, `${INTL_REMAINS} Bearer sk-cp-secret-intl`])
    const leaked = [...q.warnings, JSON.stringify(response), readFileSync(join(q.dir, 'quota-state.json'), 'utf8')].filter(text => text.includes('secret'))
    assert.deepEqual(leaked, [])
  } finally { q.cleanup() }
})

test('feat#277 按地址认出的自定义提供商也只查订阅 Key：别的密钥不查、不列、不报错', async () => {
  let key = 'sk-api-secret-paygo'
  const q = mPlanService(() => jsonResponse(200, remains(PERCENT_GENERAL)), { resolveKey: () => key })
  try {
    let response = await q.service.overview()
    assert.deepEqual([response.providers, q.calls, q.warnings], [[], [], []])
    key = 'sk-cp-secret-plan'
    response = await q.service.overview({ refresh: true })
    assert.deepEqual(response.providers.map(provider => [provider.id, provider.state]), [['my-plan', 'ok']])
    assert.deepEqual(q.calls.map(call => [call.url, call.init.headers.authorization]), [[CN_REMAINS, 'Bearer sk-cp-secret-plan']])
  } finally { q.cleanup() }
})

test('feat#277 DSH 自带的 minimax-cn、minimax 按路由 id 查 M Plan，国内查 minimax.cn、国际查 minimax.io；它们和按地址认出的只在密钥以 sk-cp- 开头时查，第一批三家不看密钥的样子', async () => {
  const cn = adapterById('minimax-cn')
  const intl = adapterById('minimax')
  assert.deepEqual([cn.name, cn.kind, cn.url], ['MiniMax M Plan 国内', 'plan', CN_REMAINS])
  assert.deepEqual([intl.name, intl.kind, intl.url], ['MiniMax M Plan 国际', 'plan', INTL_REMAINS])
  assert.deepEqual(cn.headers('sk-cp-key'), { authorization: 'Bearer sk-cp-key' })
  const configured = () => mPlanAdapters({ mine: { baseURL: 'https://api.minimax.io/anthropic' } })
  const fixed = ['deepseek-official', 'opencode-go', 'zai-coding-cn']
  for (const key of ['sk-cp-abc', 'sk-api-abc', 'eyJhbGciOiJIUzI1NiJ9.e30.x', 'sk-cp']) {
    const q = mPlanService(() => jsonResponse(200, remains(PERCENT_GENERAL)), { adapters: QUOTA_ADAPTERS, configured, resolveKey: () => key })
    try {
      const listed = (await q.service.overview()).providers.map(provider => provider.id)
      assert.deepEqual(listed, key === 'sk-cp-abc' ? [...fixed, 'minimax-cn', 'minimax', 'mine'] : fixed, key)
    } finally { q.cleanup() }
  }
})

/** 假的 quota 行宿主：settings 服务答 llm-pi-ai 的配置，credentials 按表答，inject 直接挂载（照 quota-wiring 的写法）。 */
function hostWith({ config, records = {}, values = {} }) {
  const book = { effects: [], routes: [], records: [], refs: [] }
  const effect = fn => { const dispose = fn(); book.effects.push(dispose); return dispose }
  const settings = { get: ns => (ns === 'llm-pi-ai' ? config.current : undefined) }
  const scope = {
    credentials: {
      readRecord: async key => { book.records.push(key); return records[key] },
      resolve: async ref => { book.refs.push(ref); return values[ref] === undefined ? undefined : { value: values[ref], source: 'file' } },
    },
    connection: { fetch: { register: route => { book.routes.push(route); return () => book.routes.splice(book.routes.indexOf(route), 1) } } },
    effect,
    get: name => (name === 'settings' ? settings : undefined),
    logger: { warn: () => {}, info: () => {} },
  }
  return { ctx: { effect, inject: (_deps, mount) => mount(scope) }, book, dispose: () => { for (const dispose of book.effects.splice(0)) dispose() } }
}

test('feat#274 quota 行：每次查询重读 llm-pi-ai 的 providers，认出 M Plan 的自定义提供商，凭据按它自己的路由 id 解析（记录优先，其次它配置的凭据名）', async (t0) => {
  const dir = mkdtempSync(join(tmpdir(), 'dwb-quota-mplan-wire-'))
  const fetched = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    fetched.push({ url: String(url), authorization: init.headers.authorization })
    return jsonResponse(200, remains(PERCENT_GENERAL))
  }
  t0.after(() => { globalThis.fetch = realFetch; rmSync(dir, { recursive: true, force: true }) })
  const config = { current: { providers: { 'my-plan': { displayName: 'MiniMax M Plan 国内', apiKeyEnv: 'MY_PLAN_KEY', api: 'anthropic-messages', baseURL: 'https://api.minimax.cn/anthropic' } } } }
  const host = hostWith({ config, values: { MY_PLAN_KEY: 'sk-cp-from-ref' }, records: { 'llm-pi-ai/intl-plan': { kind: 'api-key', key: 'sk-cp-from-record' } } })
  apply(host.ctx, { dir })
  t0.after(() => host.dispose())
  const overview = async () => (await host.book.routes[0].fetch(new Request('https://dsh/api/dsh-workbench.quota.overview?refresh=1'))).json()

  let body = await overview()
  assert.deepEqual(body.providers.map(provider => [provider.id, provider.name, provider.state]), [['my-plan', 'MiniMax M Plan 国内', 'ok']])
  assert.deepEqual(fetched, [{ url: CN_REMAINS, authorization: 'Bearer sk-cp-from-ref' }])
  assert.ok(host.book.records.includes('llm-pi-ai/my-plan'))
  assert.ok(host.book.refs.includes('MY_PLAN_KEY'))

  // 配置改了（换成国际站的另一家）：下一次查询就跟着变，不用重开这一行。
  config.current = { providers: { 'intl-plan': { baseURL: 'https://api.minimax.io/anthropic' } } }
  fetched.length = 0
  body = await overview()
  assert.deepEqual(body.providers.map(provider => provider.id), ['intl-plan'])
  assert.deepEqual(fetched, [{ url: INTL_REMAINS, authorization: 'Bearer sk-cp-from-record' }])

  // 没配密钥的不列出、不出网。
  config.current = { providers: { 'keyless-plan': { baseURL: 'https://api.minimax.io/anthropic' } } }
  fetched.length = 0
  body = await overview()
  assert.deepEqual(body.providers, [])
  assert.deepEqual(fetched, [])
})

test('feat#277 quota 行：DSH 自带的 MiniMax 路由按路由 id 解析凭据（凭据记录优先于凭据名），是订阅 Key 才查；按量计费的 API 密钥不查、不列出', async (t0) => {
  const dir = mkdtempSync(join(tmpdir(), 'dwb-quota-mplan-route-'))
  const fetched = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    fetched.push({ url: String(url), authorization: init.headers.authorization })
    return jsonResponse(200, remains(PERCENT_GENERAL))
  }
  t0.after(() => { globalThis.fetch = realFetch; rmSync(dir, { recursive: true, force: true }) })
  // 国内站照模型页添加时写的配置，凭据名下存的是订阅 Key。国际站的派生凭据名下也有一把订阅 Key，
  // 但它的凭据记录（优先）是按量计费的 API 密钥：用的是记录里那把，所以不查、不列出。
  const config = { current: { providers: { 'minimax-cn': { apiKeyEnv: 'MINIMAX_CN_API_KEY' } } } }
  const host = hostWith({ config, values: { MINIMAX_CN_API_KEY: 'sk-cp-route-key', MINIMAX_API_KEY: 'sk-cp-env-intl' }, records: { 'llm-pi-ai/minimax': { kind: 'api-key', key: 'sk-api-paygo-key' } } })
  apply(host.ctx, { dir })
  t0.after(() => host.dispose())
  const response = await host.book.routes[0].fetch(new Request('https://dsh/api/dsh-workbench.quota.overview?refresh=1'))
  const text = await response.text()
  assert.deepEqual(JSON.parse(text).providers.map(provider => [provider.id, provider.name, provider.state]), [['minimax-cn', 'MiniMax M Plan 国内', 'ok']])
  assert.deepEqual(fetched, [{ url: CN_REMAINS, authorization: 'Bearer sk-cp-route-key' }])
  assert.equal(['sk-cp-route-key', 'sk-cp-env-intl', 'sk-api-paygo-key'].some(key => text.includes(key)), false)
})

test('fix#292 M Plan 用掉 0% 的窗口不给重置时间：接口给的是现在 + 窗口长度的占位值', () => {
  const parse = parseOf({ p: { baseURL: 'https://api.minimax.cn/anthropic' } })
  assert.deepEqual(parse(200, remains({ ...PERCENT_GENERAL, current_interval_remaining_percent: 100 })).windows, [
    { key: '5h', percent: 0, resetsAt: undefined },
    { key: 'week', percent: 10, resetsAt: new Date(WEEK_END).toISOString() },
  ])
})
