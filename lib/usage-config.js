/**
 * 用量统计配置与查询时计价；缺失配置用默认值，损坏配置拒绝加载。
 * 价格先按配置的 prices（正则，按顺序首次命中；默认是按 DeepSeek 官方人民币价核对的两条，带高峰价），再按官方价目表 OFFICIAL_PRICES（scripts/model-prices.mjs 从 models.dev 生成，只收原厂自己平台的标价，美元），按 capabilityKeys 依次查；都没有的模型不计价。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { capabilityKeys } from './model-key.js'
import { holidaySet } from './usage-holidays.js'
import { OFFICIAL_PRICES } from './usage-prices-generated.js'

/** DeepSeek 官方人民币价（元 / 百万 token：[输入, 缓存读取, 输出]），高峰时段按 on。经别家提供商、带中转站标记的 DeepSeek 模型也按这两条（正则）。其余模型查官方价目表。 */
const PRICES = [
  { pattern: 'deepseek-v4-pro', cur: 'CNY', peak: true, off: [4.5, .15, 13.5], on: [9, .3, 27] },
  { pattern: 'deepseek.*flash', cur: 'CNY', peak: true, off: [1, .02, 4], on: [2, .04, 8] },
]
const fail = field => { throw new Error(`usage config: invalid ${field}`) }
function object(value, field) { if (!value || typeof value !== 'object' || Array.isArray(value)) fail(field) }
function zone(value) { if (typeof value !== 'string' || !value) fail('timeZone'); try { new Intl.DateTimeFormat('en', { timeZone: value }).format(0) } catch { fail('timeZone') } }
function pattern(value, field) { if (typeof value !== 'string' || !value) fail(field); try { new RegExp(value) } catch { fail(field) } }
function price(value) { return Array.isArray(value) && (value.length === 3 || value.length === 4) && value.every(x => Number.isFinite(x) && x >= 0) }

/** 校验配置并补默认字段。@param {unknown} value JSON 对象。@returns {object} 可序列化的配置。 */
export function parseUsageConfig(value = {}) {
  object(value, 'object')
  const defaults = { baselineDays: 14, zThreshold: 3, anomalyMinShare: .05, minRequestsPerDay: 5, missHitBelow: .5, missPromptAbove: 2000, recentDays: 30, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, usdCny: 6.68, prices: PRICES, peak: { timeZone: 'Asia/Shanghai', weekdays: [1, 2, 3, 4, 5], hours: [[9, 12], [14, 18]], extraHolidays: [] }, groups: [{ id: 'whale', preset: '^whale' }], wakeGroup: 'whale' }
  for (const key of Object.keys(value)) if (!Object.hasOwn(defaults, key)) fail(key)
  const c = structuredClone({ ...defaults, ...value })
  for (const key of ['baselineDays', 'minRequestsPerDay', 'recentDays']) if (!Number.isSafeInteger(c[key]) || c[key] < 1) fail(key)
  for (const key of ['zThreshold', 'usdCny']) if (!Number.isFinite(c[key]) || c[key] <= 0) fail(key)
  if (!Number.isFinite(c.missPromptAbove) || c.missPromptAbove < 0) fail('missPromptAbove')
  if (!Number.isFinite(c.missHitBelow) || c.missHitBelow < 0 || c.missHitBelow > 1) fail('missHitBelow')
  if (!Number.isFinite(c.anomalyMinShare) || c.anomalyMinShare < 0 || c.anomalyMinShare > 1) fail('anomalyMinShare')
  zone(c.timeZone)
  object(c.peak, 'peak'); zone(c.peak.timeZone)
  // peak 是整对象替换，老配置没写 extraHolidays 时补空数组，其余三个字段照旧必填。
  if (c.peak.extraHolidays === undefined) c.peak.extraHolidays = []
  if (!Array.isArray(c.peak.extraHolidays) || !c.peak.extraHolidays.every(x => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x) && !Number.isNaN(Date.parse(`${x}T00:00:00Z`)) && new Date(`${x}T00:00:00Z`).toISOString().slice(0, 10) === x)) fail('peak.extraHolidays')
  if (!Array.isArray(c.peak.weekdays) || !c.peak.weekdays.every(x => Number.isInteger(x) && x >= 0 && x <= 6)) fail('peak.weekdays')
  if (!Array.isArray(c.peak.hours) || !c.peak.hours.every(x => Array.isArray(x) && x.length === 2 && x.every(Number.isInteger) && x[0] >= 0 && x[1] <= 24 && x[0] < x[1])) fail('peak.hours')
  if (!Array.isArray(c.prices)) fail('prices')
  for (const p of c.prices) {
    object(p, 'prices'); pattern(p.pattern, 'prices.pattern')
    if (!['CNY', 'USD'].includes(p.cur) || !price(p.off) || p.peak !== undefined && typeof p.peak !== 'boolean' || p.peak && !price(p.on)) fail('prices')
  }
  if (!Array.isArray(c.groups)) fail('groups')
  const ids = new Set(['all', 'other'])
  for (const g of c.groups) {
    object(g, 'groups')
    if (typeof g.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(g.id) || ids.has(g.id)) fail('groups.id')
    ids.add(g.id); pattern(g.preset, 'groups.preset')
  }
  if (typeof c.wakeGroup !== 'string' || !c.groups.some(g => g.id === c.wakeGroup)) fail('wakeGroup')
  return c
}

/** 读取 usage.json；只有 ENOENT 使用默认值。@param {string} dir 工作台数据目录。@returns {object} 已校验配置。 */
export function readUsageConfig(dir) {
  let text
  try { text = readFileSync(join(dir, 'usage.json'), 'utf8') } catch (e) { if (e.code === 'ENOENT') return parseUsageConfig(); throw e }
  return parseUsageConfig(JSON.parse(text))
}

/** 创建分天、分小时的时区转换器。@param {string} timeZone IANA 时区。@returns {function(number): object} 日历字段。 */
export function calendar(timeZone) {
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const cache = new Map()
  return time => {
    const minute = Math.floor(time / 60000)
    if (cache.has(minute)) return cache.get(minute)
    const p = Object.fromEntries(formatter.formatToParts(time).map(p => [p.type, p.value]))
    const day = `${p.year}-${p.month}-${p.day}`
    const result = { day, month: day.slice(0, 7), hour: Number(p.hour), wd: (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7, hm: `${p.hour}:${p.minute}` }
    cache.set(minute, result)
    return result
  }
}

/** 某个时刻是不是高峰时段的判断。法定节假日（内置表加 extraHolidays）全天闲时。@param {object} config 校验过的配置。@returns {(time: number) => boolean} 毫秒时间 → 是否高峰。 */
function peakRule(config) {
  const at = calendar(config.peak.timeZone), holidays = holidaySet(config.peak.extraHolidays)
  return time => {
    const b = at(time)
    return config.peak.weekdays.includes((b.wd + 1) % 7) && !holidays.has(b.day) && config.peak.hours.some(([from, to]) => b.hour >= from && b.hour < to)
  }
}

/**
 * 现在是不是高峰时段，这个状态什么时候结束。IANA 时区的偏移都是 15 分钟的整数倍，所以每 15 分钟看一次。
 * @param {number} now 毫秒时间。
 * @param {object} config 校验过的配置。
 * @returns {{peak: boolean, until: number | null}} until 是状态变化的毫秒时间，14 天内不变时是 null。
 */
export function peakPeriod(now, config) {
  const isPeak = peakRule(config), peak = isPeak(now), step = 15 * 60000, end = now + 14 * 86400000
  for (let time = (Math.floor(now / step) + 1) * step; time <= end; time += step) {
    if (isPeak(time) !== peak) return { peak, until: time }
  }
  return { peak, until: null }
}

/**
 * 一个模型的价格：配置的 prices 先按正则首次命中，再按 capabilityKeys 依次查官方价目表；都没有时 undefined。
 * @param {string | null} model 模型 ID。
 * @param {Array<object>} table 配置的 prices，带编译好的 re。
 * @param {{models: Record<string, {usd: number[], tiers?: Array<[number, number[]]>}>}} [official] 官方价目表。
 * @returns {{cur: 'CNY' | 'USD', off: number[], on?: number[], peak?: boolean, tiers?: Array<[number, number[]]>} | undefined} 价格。
 */
export function priceFor(model, table, official = OFFICIAL_PRICES) {
  if (!model) return undefined
  const configured = table.find(p => p.re.test(model))
  if (configured) return configured
  // 键来自会话日志里的模型 ID，用 Object.hasOwn 免得 constructor 这类键查到原型上的东西。
  const key = capabilityKeys(model).find(item => Object.hasOwn(official.models, item))
  return key === undefined ? undefined : { cur: 'USD', off: official.models[key].usd, tiers: official.models[key].tiers }
}

/** 一次请求用的那一档：输入（含缓存读取和写入）超过档位起点时整次按那一档，取起点最大的一档。 */
function tierOf(pr, base, prompt) {
  const hit = (pr.tiers ?? []).filter(([size]) => prompt > size).at(-1)
  return hit ? hit[1] : base
}

/** 按配置顺序计价，不改摘要。法定节假日（内置表加 extraHolidays）在 peak.timeZone 下全天闲时，调休上班的周六日不被表收进去、照常闲时。缓存写入有单独标价（第四位）时按它，否则按输入价；有长上下文档位的按 prompt（缺省是 input + rd + wr）选档。@param {object[]} rows 原始请求数值。@param {object} config 已校验配置。@param {object} [official] 官方价目表，默认 OFFICIAL_PRICES。@returns {object} 带费用的行和未计价的模型。 */
export function priceRows(rows, config, official = OFFICIAL_PRICES) {
  const table = config.prices.map(p => ({ ...p, re: new RegExp(p.pattern) }))
  const isPeak = peakRule(config), missing = new Set(), prices = new Map()
  return { rows: rows.map(row => {
    if (!prices.has(row.m)) prices.set(row.m, priceFor(row.m, table, official))
    const pr = prices.get(row.m), peak = isPeak(row.t)
    const base = pr ? pr.peak && peak ? pr.on : pr.off : [0, 0, 0]
    const tab = pr ? tierOf(pr, base, row.prompt ?? row.input + row.rd + row.wr) : base
    if (!pr && row.m) missing.add(row.m)
    const k = (pr?.cur === 'USD' ? config.usdCny : 1) / 1e6
    const costIn = (row.input * tab[0] + row.wr * (tab[3] ?? tab[0])) * k, costRd = row.rd * tab[1] * k, costOut = row.out * tab[2] * k
    const off = pr?.off ?? [0, 0, 0]
    const shift = pr?.peak && peak ? costIn + costRd + costOut - (row.input * off[0] + row.wr * (off[3] ?? off[0]) + row.rd * off[1] + row.out * off[2]) * k : 0
    return { ...row, peak, costIn, costRd, costOut, c: costIn + costRd + costOut, saved: row.rd * (tab[0] - tab[1]) * k, missX: (row.input + row.wr) * (tab[0] - tab[1]) * k, shift }
  }), priceMissing: [...missing].sort() }
}
