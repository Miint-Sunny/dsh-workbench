/**
 * 模型 ID 的查表键：能力数据（lib/model-settings/capabilities.js）和用量价目（lib/usage-config.js 查官方价目表）用同一套规则，
 * 同一个模型经别的提供商、带「厂商/」前缀、版本号写成连字符或带中转站标记时都查到同一条。
 * 网页端和宿主端共用：构建时拼进 lib/client.js（scripts/build-client.mjs 的 ORDER），「设置」和「用量」两个小包都带这个文件。
 */

/** 小写，去掉「厂商/」前缀。 */
const withoutVendor = id => id.toLowerCase().replace(/^[^/]+\//, '')

/** 版本号里两段一两位数字之间的连字符写成点：claude-sonnet-5-5 和 claude-sonnet-5.5 是同一个键；gpt-4-1106、kimi-k2-0905 和日期（2024-08-06 的 08-06）不动。 */
export const canonicalVersion = key => key.replace(/(?<![\w.])(?<!\d{4}-)(\d{1,2})-(?=\d{1,2}(?!\w))/g, '$1.')

/**
 * 查表用的模型 ID：小写，去掉「厂商/」前缀，版本号的点和连字符统一（canonicalVersion）。生成数据（scripts/model-capabilities.mjs、scripts/model-prices.mjs）和查表用同一个。
 * @param {string} id 模型 ID。
 * @returns {string} 查表用的键。
 */
export function capabilityKey(id) {
  return canonicalVersion(withoutVendor(id))
}

/**
 * 中转站给同一个模型加的标记：连字符后的这几种从末尾逐个去掉，按原模型查（z-ai/glm-5.3-abliterated、gemini-3.5-flash-search、muse-spark-1.3-contributor-free）。
 * 只在这个变体自己查不到时才退回原模型：提供商自己列了变体的按变体自己的条目（OpenCode Zen 的 deepseek-v4.1-flash-free 窗口限到 200000，原模型是 1000000）。
 * -flash、-lite、-highspeed、-pro 这些是另一个模型，不放进来。
 */
const CAPABILITY_NEUTRAL_TAGS = ['abliterated', 'free', 'search', 'contributor']

/** 末尾的日期快照：8 位、6 位数字或 YYYY-MM-DD（claude-sonnet-5-5-20261101、glm-5-2-260617、gpt-4o-2024-08-06）。4 位的 -2507、-0905 常是另一个发布版本，不算。 */
const SNAPSHOT_DATE = '\\d{8}|\\d{6}|\\d{4}-\\d{2}-\\d{2}'

/**
 * 查表时依次试的键：完整的 ID，去掉冒号后的路由标记（:nitro、:floor、:batch 等），再逐个去掉末尾中转站加的标记（CAPABILITY_NEUTRAL_TAGS）和日期快照；
 * 每个都按 capabilityKey 的规则统一。例如 z-ai/glm-5.3-flash-abliterated:nitro 依次是 glm-5.3-flash-abliterated:nitro、glm-5.3-flash-abliterated、glm-5.3-flash，不会到 glm-5.3。
 * @param {string} id 模型 ID。
 * @returns {string[]} 查表用的键，先试的在前。
 */
export function capabilityKeys(id) {
  const raw = withoutVendor(id)
  const keys = [raw]
  let key = raw.replace(/:[^:]+$/, '')
  if (key !== raw && key !== '') keys.push(key)
  const tail = new RegExp(`-(?:${CAPABILITY_NEUTRAL_TAGS.join('|')}|${SNAPSHOT_DATE})$`)
  while (tail.test(key)) {
    key = key.replace(tail, '')
    keys.push(key)
  }
  return [...new Set(keys.map(canonicalVersion))]
}
