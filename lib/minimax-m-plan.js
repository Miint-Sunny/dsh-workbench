/**
 * MiniMax M Plan 的两个站点：DSH 自带的那条路由、取订阅 Key 的套餐详情页、额度接口，以及 feat#274 的卡片给自定义提供商写的 API 地址。
 * M Plan 和按量计费用同一套 API 地址，只是密钥不同：订阅 Key 以 sk-cp- 开头，两种密钥不通用（feat#277）。
 * 地址照官方文档（2026-12-03 核对 platform.minimax.cn/docs/m-plan 的「开通订阅」「常见问题」和 guides/text-generation）。
 * 模型页 MiniMax 卡片的「获取 API 密钥」链接（src/client/model-settings/catalog.js）和余额与额度的查询（lib/quota-adapters.js）都从这里取；
 * 宿主端直接 import，构建时拼进网页包（scripts/build-client.mjs 的 ORDER）。
 */
import { baseUrlKey } from './base-url.js'

/** 订阅 Key 的前缀。 */
export const M_PLAN_KEY_PREFIX = 'sk-cp-'

/**
 * cn 是国内站（minimax.cn），intl 是国际站（minimax.io）。route 是 DSH 自带的路由：minimax-cn 的 API 地址是 api.minimaxi.com，
 * 和 api.minimax.cn 是同一套服务。baseURL 是 feat#274 的卡片给自定义提供商写的 API 地址，余额与额度按它认出这样建的提供商。
 */
export const M_PLAN_SITES = {
  cn: {
    route: 'minimax-cn',
    baseURL: 'https://api.minimax.cn/anthropic',
    keyUrl: 'https://platform.minimax.cn/console/plan',
    remainsUrl: 'https://www.minimax.cn/v1/token_plan/remains',
  },
  intl: {
    route: 'minimax',
    baseURL: 'https://api.minimax.io/anthropic',
    keyUrl: 'https://platform.minimax.io/console/plan',
    remainsUrl: 'https://www.minimax.io/v1/token_plan/remains',
  },
}

/**
 * 密钥是不是 M Plan 的订阅 Key。
 * @param {unknown} key 解析出的密钥。
 * @returns {boolean} 以 sk-cp- 开头时为 true。
 */
export function isMPlanKey(key) {
  return typeof key === 'string' && key.startsWith(M_PLAN_KEY_PREFIX)
}

/**
 * API 地址是哪个站点的 M Plan 地址，按 baseUrlKey 比。
 * @param {unknown} url 提供商配置里的 API 地址。
 * @returns {(typeof M_PLAN_SITES)[keyof typeof M_PLAN_SITES] | undefined} 站点；都不是时为 undefined。
 */
export function mPlanSiteOf(url) {
  const key = baseUrlKey(url)
  if (key === undefined) return undefined
  return Object.values(M_PLAN_SITES).find(site => baseUrlKey(site.baseURL) === key)
}
