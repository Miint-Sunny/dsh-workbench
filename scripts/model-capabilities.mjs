#!/usr/bin/env node
/**
 * 从 models.dev 和 OpenRouter 的模型列表生成目录外模型的能力数据（lib/model-settings/capabilities-generated.js），并列出和上一版、和官方文档那一层（capabilities.js 的 CURATED_CAPABILITIES）的差别。
 * 抓取、归一、合并和按提供商地址收窄的实现都在 lib/model-settings/capabilities-source.js，脚本与运行时宿主共用那一份，不留两份实现。
 * 用法：node scripts/model-capabilities.mjs update [--input <models.dev api.json>] [--openrouter <OpenRouter models.json>] [--date YYYY-MM-DD]
 * 没给文件的来源从 CAPABILITY_SOURCES 下载。任何一个来源一个模型都取不到时报错退出，已有的数据文件不动。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CURATED_CAPABILITIES } from '../lib/model-settings/capabilities.js'
import { GENERATED_CAPABILITIES } from '../lib/model-settings/capabilities-generated.js'
import {
  CAPABILITY_SOURCES,
  TRACKED_PROVIDERS,
  buildCapabilityData,
  curatedConflicts,
  diffCapabilities,
  endpointNarrowings,
  fetchJsonBounded,
  modelsDevCapabilities,
  normalizeModel,
  normalizeOpenRouterModel,
  openRouterCapabilities,
} from '../lib/model-settings/capabilities-source.js'

export {
  CAPABILITY_SOURCES,
  TRACKED_PROVIDERS,
  buildCapabilityData,
  curatedConflicts,
  diffCapabilities,
  endpointNarrowings,
  modelsDevCapabilities,
  normalizeModel,
  normalizeOpenRouterModel,
  openRouterCapabilities,
}

const OUTPUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'model-settings', 'capabilities-generated.js')

/**
 * 生成的模块正文：一行一个模型，方便看差别。
 * @param {{modelsDev: Record<string, object>, openRouter: Record<string, object>, endpoints: Record<string, Record<string, object>>}} sections 三段，分别是 modelsDevCapabilities、openRouterCapabilities、endpointNarrowings 的结果。
 * @param {string} date 生成日期 YYYY-MM-DD。
 * @returns {string} 模块正文。
 */
export function moduleText(sections, date) {
  const line = (indent, key, value) => `${indent}${JSON.stringify(key)}: ${JSON.stringify(value)},`
  const section = name => [
    `  ${name}: {`,
    `    source: ${JSON.stringify(CAPABILITY_SOURCES[name])},`,
    '    models: {',
    ...Object.entries(sections[name]).map(([key, fields]) => line('      ', key, fields)),
    '    },',
    '  },',
  ]
  return [
    `/** 由 scripts/model-capabilities.mjs 从 models.dev 和 OpenRouter 生成（${date}），请勿手动修改；按官方文档核对的条目写在 capabilities.js 的 CURATED_CAPABILITIES。 */`,
    'export const GENERATED_CAPABILITIES = {',
    `  generated: ${JSON.stringify(date)},`,
    ...section('modelsDev'),
    ...section('openRouter'),
    '  endpoints: {',
    `    source: ${JSON.stringify(CAPABILITY_SOURCES.modelsDev)},`,
    '    narrowed: {',
    ...Object.entries(sections.endpoints).flatMap(([endpoint, byModel]) => [
      `      ${JSON.stringify(endpoint)}: {`,
      ...Object.entries(byModel).map(([key, fields]) => line('        ', key, fields)),
      '      },',
    ]),
    '    },',
    '  },',
    '}',
    '',
  ].join('\n')
}

async function main(argv) {
  const [command, ...rest] = argv
  if (command !== 'update') throw new Error('用法：node scripts/model-capabilities.mjs update [--input <models.dev api.json>] [--openrouter <OpenRouter models.json>] [--date YYYY-MM-DD]')
  const option = name => { const at = rest.indexOf(name); return at === -1 ? undefined : rest[at + 1] }
  const load = async (file, url, label) => file !== undefined
    ? JSON.parse(readFileSync(file, 'utf8'))
    : fetchJsonBounded(url, { label, userAgent: 'model-capabilities-script' })
  const date = option('--date') ?? new Date().toISOString().slice(0, 10)
  const modelsDevOrigin = option('--input') ?? CAPABILITY_SOURCES.modelsDev
  const openRouterOrigin = option('--openrouter') ?? CAPABILITY_SOURCES.openRouter
  const modelsDevApi = await load(option('--input'), CAPABILITY_SOURCES.modelsDev, 'models.dev')
  const openRouterList = await load(option('--openrouter'), CAPABILITY_SOURCES.openRouter, 'OpenRouter')
  let dataset
  try {
    dataset = buildCapabilityData(modelsDevApi, openRouterList, { generated: date })
  } catch (error) {
    if (error?.code === 'validation') {
      const origin = /OpenRouter/i.test(error.message) ? openRouterOrigin : modelsDevOrigin
      throw new Error(`没有取到任何模型：${origin}（${error.message}），没有改动 ${OUTPUT}`)
    }
    throw error
  }
  const sections = {
    modelsDev: dataset.modelsDev.models,
    openRouter: dataset.openRouter.models,
    endpoints: dataset.endpoints.narrowed,
  }
  const before = { ...GENERATED_CAPABILITIES.openRouter.models, ...GENERATED_CAPABILITIES.modelsDev.models }
  const after = { ...sections.openRouter, ...sections.modelsDev }
  const diff = diffCapabilities(before, after)
  writeFileSync(OUTPUT, moduleText(sections, date))
  const from = key => Object.hasOwn(sections.modelsDev, key) ? 'models.dev' : 'OpenRouter'
  console.log(`${Object.keys(after).length} 个模型（models.dev ${Object.keys(sections.modelsDev).length}，OpenRouter 补 ${Object.keys(sections.openRouter).length}）；新增 ${diff.added.length}，移除 ${diff.removed.length}，字段变更 ${diff.changed.length}`)
  for (const key of diff.added) console.log(`  新增 ${key}（${from(key)}）`)
  for (const key of diff.removed) console.log(`  移除 ${key}`)
  for (const item of diff.changed) console.log(`  变更 ${item.key}：${item.fields.join('、')}（${from(item.key)}）`)
  const conflicts = curatedConflicts(after, CURATED_CAPABILITIES)
  if (conflicts.length > 0) console.log(`与官方文档核对值不一致的字段 ${conflicts.length} 处（以官方文档为准）：`)
  for (const item of conflicts) console.log(`  ${item.key} ${item.field}：官方文档 ${JSON.stringify(item.curated)}，${from(item.key)} ${JSON.stringify(item.generated)}`)
  const narrowed = Object.values(sections.endpoints).flatMap(byModel => Object.values(byModel))
  const previous = Object.values(GENERATED_CAPABILITIES.endpoints?.narrowed ?? {}).flatMap(byModel => Object.values(byModel)).length
  console.log(`按地址收窄：${Object.keys(sections.endpoints).length} 家提供商 ${narrowed.length} 条（不识图 ${narrowed.filter(item => item.input).length}，窗口更小 ${narrowed.filter(item => item.contextWindow).length}；上一版 ${previous} 条）`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).catch((error) => { console.error(error.message); process.exitCode = 1 })
}
