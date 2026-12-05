/**
 * 余额与额度的提供方适配器：一家一个对象，`headers` 出请求头、`parse` 把响应解析成
 * 余额（balances）或套餐窗口（plan、windows），坏形状一律答 undefined（调用方按
 * unexpected 报）；可选的 `refusal` 认出 HTTP 200 里的错误码，答 state 代码；可选的
 * `accepts` 只放行这一家能查的密钥，不放行的当没配密钥。
 * 按 DSH 路由 id 认的（QUOTA_ADAPTERS）：第一批三家，加上 DSH 自带的两条 MiniMax 路由
 * （feat#277，只查 M Plan 的订阅 Key）。用 feat#274 的卡片建的 MiniMax M Plan 是自定义的
 * 提供商，id 是用户起的，按配置里的 API 地址认（mPlanAdapters）。三家的写法改写自
 * @linxin666/dsh-usage 0.4.15 的 src/core/adapters.ts（Apache-2.0，声明见 README「第三方来源」），
 * 改动：只留第一批三家；DeepSeek 读 balance_infos 的全部币种（dsh-usage 只取第一项，
 * 读数会在 CNY 和 USD 之间跳，调研 06 第 7.3 节）；窗口/余额的输出字段换成余额与额度一行
 * 的响应字段（total、key、percent、resetsAt）。本模块不 import 任何 @deepseek-ai 包，
 * `node --test` 直接可跑。
 */
import { M_PLAN_SITES, isMPlanKey, mPlanSiteOf } from './minimax-m-plan.js'

/** 字符串/数字转有限数字，转不出答 undefined。 */
function toNum(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

/** 非空字符串字段，答 undefined 表示没有。 */
function str(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

/** 提供方的百分比夹进可显示的 0–100；不是数字答 undefined。 */
function clampPercent(value) {
  if (value === undefined) return undefined
  return Math.max(0, Math.min(100, value))
}

/** 毫秒时间戳或 ISO 字符串归一成 ISO 8601，归不出答 undefined。 */
function toIso(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value < 1e12 ? value * 1000 : value
    const date = new Date(ms)
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
  }
  const text = str(value)
  if (text === undefined) return undefined
  // 时间戳也会以字符串来（"1756428000"），走数字分支
  if (/^\d+$/.test(text)) return toIso(Number(text))
  const date = new Date(text)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

/** 余额适配器的输出：全部币种各一条。 */
function parseDeepseek(status, body) {
  if (status !== 200 || typeof body !== 'object' || body === null) return undefined
  const infos = body.balance_infos
  if (!Array.isArray(infos) || infos.length === 0) return undefined
  const balances = []
  for (const entry of infos) {
    if (typeof entry !== 'object' || entry === null) continue
    const currency = str(entry.currency)
    const total = str(entry.total_balance)
    if (currency !== undefined && total !== undefined) balances.push({ currency, total })
  }
  if (balances.length === 0) return undefined
  return { balances }
}

/** OpenCode Go 的窗口：rolling/weekly/monthly 对应 5 小时、每周、每月。 */
const OPENCODE_KEYS = [['rolling', '5h'], ['weekly', 'week'], ['monthly', 'month']]

function parseOpencode(status, body) {
  if (status !== 200 || typeof body !== 'object' || body === null) return undefined
  const usage = body.usage
  if (typeof usage !== 'object' || usage === null) return undefined
  const windows = []
  for (const [field, key] of OPENCODE_KEYS) {
    const row = usage[field]
    if (typeof row !== 'object' || row === null) continue
    const percent = toNum(row.percent)
    windows.push({
      key,
      percent: percent === undefined ? undefined : clampPercent(percent),
      // percent 0 的 resetsAt 是占位值（now + 窗口长度），丢弃（dsh-usage 的做法）
      resetsAt: percent === 0 ? undefined : toIso(row.resetsAt),
    })
  }
  if (windows.length === 0) return undefined
  return { windows }
}

/** GLM 的 unit 码到窗口键：3 是 5 小时滚动、6 是每周、5 是每月。 */
const GLM_UNIT_KEYS = { 3: '5h', 5: 'month', 6: 'week' }

/** CREDIT_LIMIT 行用 currentValue/usage 的精确比例，缺了退回接口自己的 percentage。 */
function glmCreditPercent(row) {
  const used = toNum(row.currentValue)
  const limit = toNum(row.usage)
  if (used !== undefined && limit !== undefined && limit > 0) return clampPercent((used / limit) * 100)
  return clampPercent(toNum(row.percentage))
}

function parseGlm(status, body) {
  if (status !== 200 || typeof body !== 'object' || body === null) return undefined
  if (body.success !== true) return undefined
  const data = body.data
  if (typeof data !== 'object' || data === null) return undefined
  const limits = data.limits
  if (!Array.isArray(limits)) return undefined
  const windows = []
  for (const entry of limits) {
    if (typeof entry !== 'object' || entry === null) continue
    const kind = str(entry.type)
    // TIME_LIMIT 是 MCP 请求次数的上限，不是套餐窗口；未知 unit 不硬猜窗口名
    if (kind === 'TIME_LIMIT') continue
    const key = GLM_UNIT_KEYS[toNum(entry.unit) ?? Number.NaN]
    if (key === undefined) continue
    if (kind !== 'TOKENS_LIMIT' && kind !== 'CREDIT_LIMIT') continue
    const percentage = kind === 'CREDIT_LIMIT' ? glmCreditPercent(entry) : clampPercent(toNum(entry.percentage))
    // 和 OpenCode 一样：用掉 0% 时的重置时间是占位值（现在 + 窗口长度），丢弃。
    windows.push({ key, percent: percentage, resetsAt: percentage === 0 ? undefined : toIso(entry.nextResetTime) })
  }
  if (windows.length === 0) return undefined
  return { plan: str(data.level), windows }
}

/**
 * MiniMax M Plan 的一个窗口。用掉的百分比优先用接口给的剩余百分比（100 − 剩余）；没有时按次数算（用掉的 ÷ 总数），
 * 总数为 0（积分制套餐）时算不出。两样都没有就不出这个窗口。
 * @param {string} key 窗口键（5h、week）。
 * @param {unknown} remaining 剩余百分比。
 * @param {unknown} total 总次数。
 * @param {unknown} used 用掉的次数。
 * @param {unknown} end 窗口结束的时间戳。
 * @returns {{key: string, percent: number, resetsAt: string | undefined} | undefined} 窗口；用掉 0% 时重置时间是占位值（现在 + 窗口长度），不给。
 */
function mPlanWindow(key, remaining, total, used, end) {
  const left = toNum(remaining)
  const count = toNum(total)
  const spent = toNum(used)
  const percent = left !== undefined ? 100 - left
    : count !== undefined && count > 0 && spent !== undefined ? (spent / count) * 100 : undefined
  if (percent === undefined) return undefined
  const clamped = clampPercent(percent)
  return { key, percent: clamped, resetsAt: clamped === 0 ? undefined : toIso(end) }
}

/** M Plan 出错时也答 HTTP 200，错误码在 base_resp.status_code：1004 是没带或带错了密钥，别的码按返回格式不对。 */
function mPlanRefusal(body) {
  const code = toNum(body?.base_resp?.status_code)
  if (code === undefined || code === 0) return undefined
  return { state: code === 1004 ? 'auth-failed' : 'unexpected', code }
}

/** 套餐名可能在的字段，依次试，先顶层后 general 这一项。 */
const M_PLAN_NAME_FIELDS = ['current_subscribe_title', 'plan_name', 'plan']

/**
 * MiniMax M Plan 的 token_plan/remains。官方文档只写了地址和请求头（m-plan 常见问题），返回字段照第三方的记录
 * （openusage PR #536，没合并，同一个接口）。只读 model_remains 里 model_name 为 general 的一项，出 5 小时和每周两个窗口，
 * 重置时间用 end_time、weekly_end_time（毫秒时间戳）；video 那一项（视频模型的额度）不读。
 */
function parseMPlan(status, body) {
  if (status !== 200 || typeof body !== 'object' || body === null) return undefined
  const remains = body.model_remains
  if (!Array.isArray(remains)) return undefined
  const general = remains.find(entry => typeof entry === 'object' && entry !== null && str(entry.model_name) === 'general')
  if (general === undefined) return undefined
  const windows = [
    mPlanWindow('5h', general.current_interval_remaining_percent, general.current_interval_total_count, general.current_interval_usage_count, general.end_time),
    mPlanWindow('week', general.current_weekly_remaining_percent, general.current_weekly_total_count, general.current_weekly_usage_count, general.weekly_end_time),
  ].filter(entry => entry !== undefined)
  if (windows.length === 0) return undefined
  const plan = [body, general].flatMap(source => M_PLAN_NAME_FIELDS.map(field => str(source[field]))).find(name => name !== undefined)
  return { plan, windows }
}

/**
 * MiniMax M Plan 的一个适配器：查这个站点的 token_plan/remains，认证头是 Bearer 加订阅 Key；
 * 解析出的密钥不是订阅 Key（按量计费的 API 密钥）时不查、不列出。
 * @param {string} id LLM 路由 id，凭据按它解析。
 * @param {string} name 余额与额度里这一行的名字。
 * @param {(typeof M_PLAN_SITES)[keyof typeof M_PLAN_SITES]} site 站点（lib/minimax-m-plan.js）。
 * @returns {object} 适配器。
 */
function mPlanAdapter(id, name, site) {
  return {
    id,
    name,
    kind: 'plan',
    url: site.remainsUrl,
    headers: key => ({ authorization: `Bearer ${key}` }),
    accepts: isMPlanKey,
    refusal: mPlanRefusal,
    parse: parseMPlan,
  }
}

/**
 * 按 DSH 路由 id 认的几家：第一批三家，加上 DSH 自带的两条 MiniMax 路由（M Plan 的订阅 Key 也填在这两条路由上，feat#277）。
 * id 是 DSH 的 LLM 路由 id（凭据按它解析）；url 都指向各家自己的地址，查询只发给这里写的域名。
 */
export const QUOTA_ADAPTERS = [
  {
    id: 'deepseek-official',
    name: 'DeepSeek',
    kind: 'balance',
    url: 'https://api.deepseek.com/user/balance',
    headers: key => ({ authorization: `Bearer ${key}` }),
    parse: parseDeepseek,
  },
  {
    id: 'opencode-go',
    name: 'OpenCode Go',
    kind: 'plan',
    url: 'https://opencode.ai/zen/go/v1/usage',
    headers: key => ({ authorization: `Bearer ${key}` }),
    parse: parseOpencode,
  },
  {
    id: 'zai-coding-cn',
    name: 'GLM Coding Plan',
    kind: 'plan',
    url: 'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
    // GLM 的认证头是裸 key，不带 Bearer（照 dsh-usage 的写法；调研 L：官方没写，社区两说，真实验证由 Claude 做）
    headers: key => ({ authorization: key, 'accept-language': 'en-US,en' }),
    parse: parseGlm,
  },
  mPlanAdapter(M_PLAN_SITES.cn.route, 'MiniMax M Plan 国内', M_PLAN_SITES.cn),
  mPlanAdapter(M_PLAN_SITES.intl.route, 'MiniMax M Plan 国际', M_PLAN_SITES.intl),
]

/**
 * 按 id 找适配器。
 * @param {string} id LLM 路由 id。
 * @returns {object | undefined} 适配器。
 */
export function adapterById(id) {
  return QUOTA_ADAPTERS.find(adapter => adapter.id === id)
}

/**
 * 按 API 地址认出的 MiniMax M Plan 提供商（用 feat#274 的卡片建的自定义提供商），一家一个适配器，地址按 mPlanSiteOf 比。
 * id 是这一家的路由 id，凭据照 QUOTA_ADAPTERS 按它解析；名字用它的显示名称，没写时是 MiniMax M Plan。
 * 和 QUOTA_ADAPTERS 一样只查订阅 Key。配置里 DSH 自带的 MiniMax 路由写了同一个地址时也会在这里出现，
 * 查询服务按路由 id 去重，只查 QUOTA_ADAPTERS 里的那一个。
 * @param {unknown} providers llm-pi-ai 配置的 providers（路由 id → 这一家的配置）。
 * @returns {object[]} 适配器，按配置里的顺序。
 */
export function mPlanAdapters(providers) {
  if (typeof providers !== 'object' || providers === null) return []
  return Object.entries(providers).flatMap(([id, profile]) => {
    if (typeof profile !== 'object' || profile === null) return []
    const site = mPlanSiteOf(profile.baseURL)
    if (site === undefined) return []
    return [mPlanAdapter(id, str(profile.displayName) ?? 'MiniMax M Plan', site)]
  })
}
