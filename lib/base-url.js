/**
 * API 地址的比较写法。模型页按它认出照火山方舟的预设建的自定义提供商（src/client/model-settings/catalog.js 的 presetMatching），
 * 余额与额度按它认出用 feat#274 的卡片建的 MiniMax M Plan 提供商（lib/minimax-m-plan.js 的 mPlanSiteOf）。
 * 宿主端直接 import，构建时拼进网页包（scripts/build-client.mjs 的 ORDER）。
 */

/**
 * 比较 API 地址用的写法：协议、主机和去掉末尾斜杠的路径；主机不分大小写，默认端口不写。
 * 带查询参数、片段或用户信息的地址不和任何地址相同。
 * @param {unknown} url 地址。
 * @returns {string | undefined} 不是字符串或读不出来时为 undefined。
 */
export function baseUrlKey(url) {
  if (typeof url !== 'string') return undefined
  try {
    const parsed = new URL(url.trim())
    if (parsed.search.length > 0 || parsed.hash.length > 0 || parsed.username.length > 0 || parsed.password.length > 0) return undefined
    return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`
  } catch {
    // 地址写错了：不和任何地址相同。
    return undefined
  }
}
