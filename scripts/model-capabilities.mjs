#!/usr/bin/env node
/**
 * 从 models.dev 生成目录外模型的能力数据（lib/model-settings/capabilities-models-dev.js），并列出和上一版、和官方文档那一层（capabilities.js 的 CURATED_CAPABILITIES）的差别。
 * 用法：node scripts/model-capabilities.mjs update [--input <api.json>] [--date YYYY-MM-DD]
 * 不给 --input 时下载 https://models.dev/api.json。每周跑一次：看列出的差别，新模型和变了的字段核对官方文档后再提交；App 里不联网取这份数据。
 * 一个模型都取不到时报错退出，已有的数据文件不动。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SOURCE = 'https://models.dev/api.json'
const OUTPUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'model-settings', 'capabilities-models-dev.js')

/** 取哪些提供商，同一个模型 ID 在几家都有时排在前面的为准（原厂在前，套餐和转售在后）。 */
export const TRACKED_PROVIDERS = [
  'minimax-cn', 'minimax', 'zhipuai', 'zai', 'deepseek', 'moonshotai-cn', 'moonshotai', 'xiaomi', 'volcengine', 'alibaba-cn',
  'minimax-cn-coding-plan', 'zhipuai-coding-plan', 'zai-coding-plan', 'volcengine-coding-plan', 'opencode-go',
]

/** models.dev 的档位值到 DSH 档位：none 是关思考。 */
const LEVELS = { none: 'off', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }

/**
 * 一个 models.dev 模型换成能力字段。推理档位只取 effort 一种：只能开关（toggle）、按 token 预算（budget_tokens）的不给档位。
 * @param {object} model models.dev 的模型。
 * @returns {{contextWindow?: number, maxTokens?: number, input?: string[], reasoningEfforts?: Record<string, string>} | undefined} 能力；一项都没有时 undefined。
 */
export function normalizeModel(model) {
  const positive = value => Number.isSafeInteger(value) && value > 0
  const out = {}
  if (positive(model.limit?.context)) out.contextWindow = model.limit.context
  if (positive(model.limit?.output)) out.maxTokens = model.limit.output
  const input = (model.modalities?.input ?? []).filter(type => type === 'text' || type === 'image')
  if (input.includes('text')) out.input = input
  const effort = (model.reasoning_options ?? []).find(option => option?.type === 'effort')
  if (model.reasoning === true && Array.isArray(effort?.values)) {
    const efforts = Object.fromEntries(effort.values.filter(value => LEVELS[value] !== undefined).map(value => [LEVELS[value], value]))
    if (Object.keys(efforts).some(level => level !== 'off')) out.reasoningEfforts = efforts
  }
  return Object.keys(out).length === 0 ? undefined : out
}

/**
 * 按 TRACKED_PROVIDERS 的顺序合成一份：先取没标 deprecated 的，再用标了的补空缺；键是小写、去掉「厂商/」前缀的模型 ID。
 * @param {object} api models.dev 的 api.json。
 * @param {readonly string[]} [providers] 取哪些提供商。
 * @returns {Record<string, object>} 按键排序的能力。
 */
export function buildCapabilities(api, providers = TRACKED_PROVIDERS) {
  const result = {}
  for (const deprecated of [false, true]) {
    for (const provider of providers) {
      for (const model of Object.values(api[provider]?.models ?? {})) {
        if ((model.status === 'deprecated') !== deprecated || typeof model.id !== 'string') continue
        const key = model.id.toLowerCase().replace(/^[^/]+\//, '')
        if (key in result) continue
        const fields = normalizeModel(model)
        if (fields !== undefined) result[key] = fields
      }
    }
  }
  return Object.fromEntries(Object.keys(result).sort().map(key => [key, result[key]]))
}

/**
 * 两版之间的差别。
 * @param {Record<string, object>} before 上一版。
 * @param {Record<string, object>} after 这一版。
 * @returns {{added: string[], removed: string[], changed: Array<{key: string, fields: string[]}>}} 新增、去掉和字段变了的模型。
 */
export function diffCapabilities(before, after) {
  const fields = (a = {}, b = {}) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(field => JSON.stringify(a[field]) !== JSON.stringify(b[field])).sort()
  return {
    added: Object.keys(after).filter(key => !(key in before)),
    removed: Object.keys(before).filter(key => !(key in after)),
    changed: Object.keys(after).filter(key => key in before).map(key => ({ key, fields: fields(before[key], after[key]) })).filter(item => item.fields.length > 0),
  }
}

/**
 * 官方文档那一层和 models.dev 说法不一样的字段（以官方文档为准，列出来提醒核对）。官方文档那一层写 null 的字段是有意不预填，合并时不取 models.dev 的值，不比。
 * @param {Record<string, object>} models 这一版。
 * @param {ReadonlyArray<object>} curated CURATED_CAPABILITIES。
 * @returns {Array<{key: string, field: string, curated: unknown, modelsDev: unknown}>} 不一样的字段。
 */
export function curatedConflicts(models, curated) {
  const conflicts = []
  for (const entry of curated) {
    const keys = [...(entry.ids ?? []).map(id => id.toLowerCase()), ...Object.keys(models).filter(key => entry.prefixes?.some(prefix => key.startsWith(prefix)))]
    for (const key of keys) {
      const generated = models[key]
      if (generated === undefined) continue
      for (const field of ['contextWindow', 'maxTokens', 'input', 'reasoningEfforts']) {
        if (entry[field] !== undefined && entry[field] !== null && generated[field] !== undefined && JSON.stringify(entry[field]) !== JSON.stringify(generated[field])) {
          conflicts.push({ key, field, curated: entry[field], modelsDev: generated[field] })
        }
      }
    }
  }
  return conflicts
}

/**
 * 生成的模块正文：一行一个模型，方便看差别。
 * @param {Record<string, object>} models buildCapabilities 的结果。
 * @param {string} date 生成日期 YYYY-MM-DD。
 * @returns {string} 模块正文。
 */
export function moduleText(models, date) {
  const lines = Object.entries(models).map(([key, fields]) => `    ${JSON.stringify(key)}: ${JSON.stringify(fields)},`)
  return [
    `/** 由 scripts/model-capabilities.mjs 从 ${SOURCE} 生成（${date}），请勿手动修改；按官方文档核对的条目写在 capabilities.js 的 CURATED_CAPABILITIES。 */`,
    'export const MODELS_DEV_CAPABILITIES = {',
    `  generated: ${JSON.stringify(date)},`,
    `  source: ${JSON.stringify(SOURCE)},`,
    '  models: {',
    ...lines,
    '  },',
    '}',
    '',
  ].join('\n')
}

async function main(argv) {
  const [command, ...rest] = argv
  if (command !== 'update') throw new Error('用法：node scripts/model-capabilities.mjs update [--input <api.json>] [--date YYYY-MM-DD]')
  const option = name => { const at = rest.indexOf(name); return at === -1 ? undefined : rest[at + 1] }
  const input = option('--input')
  const date = option('--date') ?? new Date().toISOString().slice(0, 10)
  const api = input !== undefined ? JSON.parse(readFileSync(input, 'utf8')) : await (await fetch(SOURCE, { headers: { 'user-agent': 'model-capabilities-script' } })).json()
  const models = buildCapabilities(api)
  // 接口出错时也会答 JSON（里面没有这些提供商）；空表不覆盖已有的数据。
  if (Object.keys(models).length === 0) throw new Error(`没有取到任何模型：${input ?? SOURCE} 里没有 TRACKED_PROVIDERS 这些提供商的模型，没有改动 ${OUTPUT}`)
  const before = (await import(pathToFileURL(OUTPUT).href)).MODELS_DEV_CAPABILITIES.models
  const { CURATED_CAPABILITIES } = await import(pathToFileURL(join(dirname(OUTPUT), 'capabilities.js')).href)
  const diff = diffCapabilities(before, models)
  writeFileSync(OUTPUT, moduleText(models, date))
  console.log(`${Object.keys(models).length} 个模型；新增 ${diff.added.length}，移除 ${diff.removed.length}，字段变更 ${diff.changed.length}`)
  for (const key of diff.added) console.log(`  新增 ${key}`)
  for (const key of diff.removed) console.log(`  移除 ${key}`)
  for (const item of diff.changed) console.log(`  变更 ${item.key}：${item.fields.join('、')}`)
  const conflicts = curatedConflicts(models, CURATED_CAPABILITIES)
  if (conflicts.length > 0) console.log(`与官方文档核对值不一致的字段 ${conflicts.length} 处（以官方文档为准）：`)
  for (const item of conflicts) console.log(`  ${item.key} ${item.field}：官方文档 ${JSON.stringify(item.curated)}，models.dev ${JSON.stringify(item.modelsDev)}`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).catch((error) => { console.error(error.message); process.exitCode = 1 })
}
