/**
 * 目录外模型的能力数据（feat#290）：「获取可用模型」添加只有提供商公布、安装包目录里没有的模型时，预填上下文窗口、输入类型和推理档位；最大输出只查不预填，原因见 withKnownCapabilities。
 * 两层：CURATED_CAPABILITIES 按各家官方文档整理，冲突时为准；MODELS_DEV_CAPABILITIES 由 `scripts/model-capabilities.mjs update` 从 models.dev 生成，补其余模型和官方文档没写的字段。
 * 按模型 ID 查，不分大小写，忽略「厂商/」前缀，所以同一个模型经别的提供商（如 OpenCode Go 的 `minimax-m4`）也用同一条。
 * 推理档位只放能直接发出的值：只能开关、按 token 预算的模型不预填档位；能关思考但没有明确「关」的参数值时不放 off。官方文档那一层的 reasoningEfforts 写 null 表示不预填档位（models.dev 有也不用）。
 * 网页端用这一份：构建时拼进 lib/client.js（scripts/build-client.mjs 的 ORDER）。宿主端的代码不 import 它；它在 lib/model-settings 下，「设置」小包照「这个目录的文件都带上」的规矩（test/build-packs.test.mjs）也带着这两个文件。
 */
import { MODELS_DEV_CAPABILITIES } from './capabilities-models-dev.js'

/** 五档全开、不能关思考：MiniMax M4、M3.1-Flash。 */
const CAPABILITY_FIVE_LEVELS = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }
/** low、high、max 三档：智谱 glm-5.3 起、DeepSeek V4 系列、Kimi K3 系列。 */
const CAPABILITY_THREE_LEVELS = { low: 'low', high: 'high', max: 'max' }

/**
 * 按官方文档整理的条目，对照表和来源见 docs/research/model-settings-04-推理参数官方文档对照.md（2026-12-05 核对）。
 * ids 是完整的模型 ID；prefixes 用于带日期后缀的 ID（火山方舟的 doubao-seed-2-1-pro-260915）。只写文档明确写了的字段，其余由 models.dev 那一层补。
 * @type {ReadonlyArray<{ids?: string[], prefixes?: string[], contextWindow?: number, maxTokens?: number, input?: string[], reasoningEfforts?: Record<string, string> | null, source: string}>}
 */
export const CURATED_CAPABILITIES = [
  { ids: ['MiniMax-M4', 'MiniMax-M3.1-Flash'], contextWindow: 1000000, input: ['text', 'image'], reasoningEfforts: CAPABILITY_FIVE_LEVELS, source: 'https://platform.minimax.cn/docs/api-reference/text-openai-api.md' },
  { ids: ['glm-5.4', 'glm-5.3-flash', 'glm-5.3-flashx'], contextWindow: 1000000, maxTokens: 131072, input: ['text', 'image'], reasoningEfforts: CAPABILITY_THREE_LEVELS, source: 'https://docs.bigmodel.cn/cn/guide/capabilities/thinking' },
  { ids: ['glm-5.3'], contextWindow: 1000000, maxTokens: 131072, reasoningEfforts: CAPABILITY_THREE_LEVELS, source: 'https://docs.bigmodel.cn/cn/guide/capabilities/thinking' },
  // none 关思考；minimal 也关，不单列。
  { ids: ['glm-5.2'], contextWindow: 1000000, maxTokens: 131072, reasoningEfforts: { off: 'none', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }, source: 'https://docs.bigmodel.cn/cn/guide/capabilities/thinking' },
  { ids: ['glm-5.1', 'glm-5', 'glm-5-turbo', 'glm-4.6', 'glm-4.7'], contextWindow: 200000, maxTokens: 131072, source: 'https://docs.bigmodel.cn/cn/guide/start/model-overview' },
  // 关思考要用 thinking.type，不是档位值，所以不放 off。官方写「384K」，按 384000 算，宁可小一点。
  { ids: ['deepseek-v4.1-flash', 'deepseek-flash', 'deepseek-v4-flash'], contextWindow: 1000000, maxTokens: 384000, input: ['text', 'image'], reasoningEfforts: CAPABILITY_THREE_LEVELS, source: 'https://api-docs.deepseek.com/zh-cn/guides/thinking_mode' },
  { ids: ['deepseek-v4-pro'], contextWindow: 1000000, maxTokens: 384000, input: ['text'], reasoningEfforts: CAPABILITY_THREE_LEVELS, source: 'https://api-docs.deepseek.com/zh-cn/guides/thinking_mode' },
  // kimi-k3.1-pro-prime 官方文档没有写，按同一系列取 K3 的档位和窗口（models.dev 给它的 medium 档官方没有）。
  { ids: ['kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k3', 'kimi-k3.1-pro-prime'], contextWindow: 1000000, input: ['text', 'image'], reasoningEfforts: CAPABILITY_THREE_LEVELS, source: 'https://platform.kimi.com/docs/guide/use-kimi-k3-model' },
  // minimal 关思考，none 当 minimal，xhigh、max 当 high，所以只放这四档。
  { prefixes: ['doubao-seed-2-1-', 'doubao-seed-2-0-', 'doubao-seed-evolving'], reasoningEfforts: { off: 'minimal', low: 'low', medium: 'medium', high: 'high' }, source: 'https://docs.volcengine.com/docs/82379/1449737' },
  // 千问按 enable_thinking 和 thinking_budget 控制思考，要 compat.thinkingFormat: qwen 才能按档位发；模型行不写 compat，所以不预填档位。
  { prefixes: ['qwen'], reasoningEfforts: null, source: 'https://help.aliyun.com/zh/model-studio/deep-thinking' },
]

/**
 * 查表用的模型 ID：小写，去掉「厂商/」前缀。
 * @param {string} id 模型 ID。
 * @returns {string} 查表用的键。
 */
export function capabilityKey(id) {
  return id.toLowerCase().replace(/^[^/]+\//, '')
}

/**
 * 中转站给同一个模型加的标记，去掉以后仍是原模型，能力和上下文一样：连字符后的这几种从末尾逐个去掉（z-ai/glm-5.3-abliterated、deepseek-v4.1-flash-free、gemini-3.5-flash-search、muse-spark-1.3-contributor）。
 * 只放不改变能力的标记；-flash、-lite、-highspeed、-pro 这些是另一个模型，不放进来。
 */
const CAPABILITY_NEUTRAL_TAGS = ['abliterated', 'free', 'search', 'contributor']

/**
 * 查表时依次试的键：完整的 ID（capabilityKey），去掉冒号后的路由标记（:nitro、:floor 等），再逐个去掉末尾不改变能力的标记（CAPABILITY_NEUTRAL_TAGS）。
 * 例如 z-ai/glm-5.3-flash-abliterated:nitro 依次是 glm-5.3-flash-abliterated:nitro、glm-5.3-flash-abliterated、glm-5.3-flash，不会到 glm-5.3。
 * @param {string} id 模型 ID。
 * @returns {string[]} 查表用的键，先试的在前。
 */
export function capabilityKeys(id) {
  const keys = [capabilityKey(id)]
  let key = keys[0].replace(/:[^:]+$/, '')
  if (key !== keys[0] && key !== '') keys.push(key)
  const tail = new RegExp(`-(?:${CAPABILITY_NEUTRAL_TAGS.join('|')})$`)
  while (tail.test(key)) {
    key = key.replace(tail, '')
    keys.push(key)
  }
  return keys
}

/**
 * 一个模型已知的能力：官方文档那一层的字段优先，没写的用 models.dev 那一层。按 capabilityKeys 的顺序查，先查到的键为准，所以中转站的变体（glm-5.3-abliterated:nitro）用原模型的能力。
 * @param {string} id 模型 ID。
 * @returns {{contextWindow?: number, maxTokens?: number, input?: string[], reasoningEfforts?: Record<string, string>, sources: string[]} | undefined} 能力和用到的来源；两层都没有时 undefined。
 */
export function knownCapabilities(id) {
  for (const key of capabilityKeys(id)) {
    const found = capabilitiesOfKey(key)
    if (found !== undefined) return found
  }
  return undefined
}

/** 一个查表键的能力，规则同 knownCapabilities；两层都没有时 undefined。 */
function capabilitiesOfKey(key) {
  const curated = CURATED_CAPABILITIES.find(entry => entry.ids?.some(item => capabilityKey(item) === key) || entry.prefixes?.some(prefix => key.startsWith(prefix)))
  const generated = MODELS_DEV_CAPABILITIES.models[key]
  if (curated === undefined && generated === undefined) return undefined
  const { ids: _ids, prefixes: _prefixes, source, ...fields } = curated ?? {}
  const sources = [...(curated ? [source] : []), ...(generated ? [MODELS_DEV_CAPABILITIES.source] : [])]
  const merged = { ...generated, ...fields, sources }
  if (merged.reasoningEfforts === null) delete merged.reasoningEfforts
  return merged
}

/**
 * 给一行补上已知的能力，只补这一行没有的字段。推理档位只补 pi-ai 家族的行（DeepSeek 自己的适配器没有 reasoningEfforts）。
 * 最大输出不补：DSH 把模型行里写的 maxTokens 当作这一行每次请求的输出上限（没点名 maxTokens 的请求都带上），官方自动压缩也按它预留输出。
 * 能力表里的上限是模型的最大输出，照写进去，输出上限接近窗口的模型（Kimi K3 等）切换模型时报错，自动压缩也失效。提供商的列表自己公布的输出上限仍由调用方写入。
 * @param {Record<string, unknown>} row 模型行。
 * @param {'pi-ai' | 'deepseek'} family 适配器家族。
 * @param {string} inputKey 这个家族写输入类型的字段名（models.js 的 inputField）。
 * @returns {Record<string, unknown>} 补过的行；没有已知能力时就是原来的行。
 */
export function withKnownCapabilities(row, family, inputKey) {
  const known = typeof row.id === 'string' ? knownCapabilities(row.id) : undefined
  if (known === undefined) return row
  return {
    ...row,
    ...(row.contextWindow === undefined && known.contextWindow !== undefined ? { contextWindow: known.contextWindow } : {}),
    ...(row[inputKey] === undefined && known.input !== undefined ? { [inputKey]: [...known.input] } : {}),
    ...(family === 'pi-ai' && row.reasoningEfforts === undefined && known.reasoningEfforts !== undefined ? { reasoningEfforts: { ...known.reasoningEfforts } } : {}),
  }
}
