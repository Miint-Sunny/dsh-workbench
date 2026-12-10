#!/usr/bin/env node
/**
 * 从 models.dev 生成官方价目表（lib/usage-prices-generated.js）：每个模型只取原厂自己平台的标价，用量统计按它估算费用（lib/usage-config.js 的 priceRows）。
 * 原厂按 models.dev 的 canonical_model_id 前缀认（没有这个字段的是平台自己的模型），托管、转售别家模型的平台（阿里云百炼上的 DeepSeek、OpenCode、OpenRouter）的价格不取。
 * 用法：node scripts/model-prices.mjs update [--input <models.dev api.json>] [--date YYYY-MM-DD]
 * 没给文件时从 models.dev 下载。和 scripts/model-capabilities.mjs 一样定期跑：看列出的差别再提交；App 里不联网取这份数据。
 * 一个价格都取不到时报错退出，已有的数据文件不动。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { capabilityKey } from '../lib/model-key.js'
import { OFFICIAL_PRICES } from '../lib/usage-prices-generated.js'
import { TRACKED_PROVIDERS } from './model-capabilities.mjs'

const SOURCE = 'https://models.dev/api.json'
const OUTPUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'usage-prices-generated.js')

/**
 * 原厂自己的平台：models.dev 的提供商 → 原厂（canonical_model_id 的前缀）。按 TRACKED_PROVIDERS 第一组的顺序取，同一家的国内平台排在国际平台前面，所以国产模型取国内标价。
 * 国内平台的人民币标价被 models.dev 按当时汇率折成了美元，用量统计按 usdCny 折回人民币。
 */
export const MAKER_PLATFORMS = {
  'minimax-cn': 'minimax', minimax: 'minimax',
  zhipuai: 'zhipuai', zai: 'zhipuai',
  deepseek: 'deepseek',
  'moonshotai-cn': 'moonshotai', moonshotai: 'moonshotai',
  xiaomi: 'xiaomi',
  volcengine: 'bytedance-seed', byteplus: 'bytedance-seed',
  'alibaba-cn': 'alibaba', alibaba: 'alibaba',
  stepfun: 'stepfun', 'stepfun-ai': 'stepfun',
  'tencent-tokenhub': 'tencent',
  sensenova: 'sensenova',
  bailing: 'inclusionai',
  longcat: 'meituan',
  openai: 'openai', anthropic: 'anthropic', google: 'google', xai: 'xai', mistral: 'mistral', meta: 'meta',
  cohere: 'cohere', perplexity: 'perplexity', inception: 'inception', upstage: 'upstage', nova: 'amazon',
}

const rate = value => typeof value === 'number' && Number.isFinite(value) && value >= 0

/**
 * models.dev 的一档价格换成 [输入, 缓存读取, 输出, 缓存写入]：没有缓存读取价的按输入价算，缓存写入只在单独标了正数价时放第四位（没有时按输入价算）。
 * @param {object} cost models.dev 的 cost 或 tiers 里的一项。
 * @returns {number[] | undefined} 美元 / 百万 token；输入或输出价缺了时 undefined。
 */
export function priceTuple(cost) {
  if (!rate(cost?.input) || !rate(cost?.output)) return undefined
  const tuple = [cost.input, rate(cost.cache_read) ? cost.cache_read : cost.input, cost.output]
  if (rate(cost.cache_write) && cost.cache_write > 0) tuple.push(cost.cache_write)
  return tuple
}

/**
 * 一个模型的官方价：基础价和按上下文长度的档位（tiers：[起点, 价格]，按起点从小到大）。只认 type 为 context 的档位。
 * @param {object} model models.dev 的模型。
 * @param {string} provider 提供商 ID。
 * @returns {{from: string, usd: number[], tiers?: Array<[number, number[]]>} | undefined} 价格；没有标价时 undefined。
 */
export function officialPrice(model, provider) {
  const usd = priceTuple(model?.cost)
  if (usd === undefined) return undefined
  const tiers = (Array.isArray(model.cost.tiers) ? model.cost.tiers : [])
    .filter(item => item?.tier?.type === 'context' && Number.isSafeInteger(item.tier.size) && item.tier.size > 0)
    .map(item => [item.tier.size, priceTuple(item)])
    .filter(([, tuple]) => tuple !== undefined)
    .sort((a, b) => a[0] - b[0])
  return tiers.length === 0 ? { from: provider, usd } : { from: provider, usd, tiers }
}

/**
 * 官方价目表：按 MAKER_PLATFORMS 的顺序（TRACKED_PROVIDERS 第一组里有的）一家一家取，只取这家原厂自己的模型；同一个键（capabilityKey）先取到的为准，先取没标 deprecated 的。
 * @param {object} api models.dev 的 api.json。
 * @returns {Record<string, {from: string, usd: number[], tiers?: Array<[number, number[]]>}>} 按键排序的价格。
 */
export function officialPrices(api) {
  const providers = TRACKED_PROVIDERS[0].filter(provider => Object.hasOwn(MAKER_PLATFORMS, provider))
  const result = {}
  for (const deprecated of [false, true]) {
    for (const provider of providers) {
      for (const model of Object.values(api?.[provider]?.models ?? {})) {
        if (typeof model?.id !== 'string' || (model.status === 'deprecated') !== deprecated) continue
        const canonical = typeof model.canonical_model_id === 'string' ? model.canonical_model_id.split('/')[0] : MAKER_PLATFORMS[provider]
        if (canonical !== MAKER_PLATFORMS[provider]) continue
        const key = capabilityKey(model.id)
        if (key === '' || key.includes(':') || Object.hasOwn(result, key)) continue
        const price = officialPrice(model, provider)
        if (price !== undefined) result[key] = price
      }
    }
  }
  return Object.fromEntries(Object.keys(result).sort().map(key => [key, result[key]]))
}

/**
 * 两版之间的差别。
 * @param {Record<string, object>} before 上一版。
 * @param {Record<string, object>} after 这一版。
 * @returns {{added: string[], removed: string[], changed: string[]}} 新增、去掉和价格变了的模型。
 */
export function diffPrices(before, after) {
  return {
    added: Object.keys(after).filter(key => !Object.hasOwn(before, key)),
    removed: Object.keys(before).filter(key => !Object.hasOwn(after, key)),
    changed: Object.keys(after).filter(key => Object.hasOwn(before, key) && JSON.stringify(before[key]) !== JSON.stringify(after[key])),
  }
}

/**
 * 生成的模块正文：一行一个模型，方便看差别。
 * @param {Record<string, object>} models officialPrices 的结果。
 * @param {string} date 生成日期 YYYY-MM-DD。
 * @returns {string} 模块正文。
 */
export function moduleText(models, date) {
  return [
    `/** 由 scripts/model-prices.mjs 从 models.dev 生成（${date}），请勿手动修改。每个模型只取原厂自己平台的标价，美元 / 百万 token：usd 是 [输入, 缓存读取, 输出, 缓存写入]，缓存写入没有单独标价时省略；tiers 是长上下文档位 [起点, 价格]，一次请求的输入超过起点时整次按这一档计价；from 是取价的提供商。 */`,
    'export const OFFICIAL_PRICES = {',
    `  generated: ${JSON.stringify(date)},`,
    `  source: ${JSON.stringify(SOURCE)},`,
    '  models: {',
    ...Object.entries(models).map(([key, price]) => `    ${JSON.stringify(key)}: ${JSON.stringify(price)},`),
    '  },',
    '}',
    '',
  ].join('\n')
}

async function main(argv) {
  const [command, ...rest] = argv
  if (command !== 'update') throw new Error('用法：node scripts/model-prices.mjs update [--input <models.dev api.json>] [--date YYYY-MM-DD]')
  const option = name => { const at = rest.indexOf(name); return at === -1 ? undefined : rest[at + 1] }
  const date = option('--date') ?? new Date().toISOString().slice(0, 10)
  const file = option('--input')
  const api = file !== undefined
    ? JSON.parse(readFileSync(file, 'utf8'))
    : await (await fetch(SOURCE, { headers: { 'user-agent': 'model-prices-script' } })).json()
  const models = officialPrices(api)
  if (Object.keys(models).length === 0) throw new Error(`没有取到任何价格：${file ?? SOURCE} 里没有 MAKER_PLATFORMS 这些提供商的标价，没有改动 ${OUTPUT}`)
  const diff = diffPrices(OFFICIAL_PRICES.models, models)
  writeFileSync(OUTPUT, moduleText(models, date))
  console.log(`${Object.keys(models).length} 个模型；新增 ${diff.added.length}，移除 ${diff.removed.length}，价格变了 ${diff.changed.length}`)
  for (const key of diff.added) console.log(`  新增 ${key}（${models[key].from}）`)
  for (const key of diff.removed) console.log(`  移除 ${key}`)
  for (const key of diff.changed) console.log(`  变更 ${key}：${JSON.stringify(OFFICIAL_PRICES.models[key])} → ${JSON.stringify(models[key])}`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).catch((error) => { console.error(error.message); process.exitCode = 1 })
}
