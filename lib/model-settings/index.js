/**
 * dsh-workbench/model-settings 行的宿主端：向根行的功能登记处报到，注册「检查连接」「获取可用模型」（目录里的提供商）、
 * 「目录协议」「设为默认模型」以及能力数据读取与按需现抓接口（routes.js）。页面在网页端（src/client/model-settings/），
 * 读写设置和凭据都走 DSH 自己的接口。OpenCode 目录外模型要的会话 ID 请求头在另一行 @miint-sunny/dsh-workbench/opencode-session
 * （opencode-session.js），和页面分开开关。
 */
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'
import { registerFeature } from '../features.js'
import { assertNoLegacyPlugin } from '../legacy-plugins.js'
import { DEFAULT_MODEL_SETTINGS_CONFIG, parseModelSettingsConfig } from './capabilities-store.js'
import { registerRoutes } from './routes.js'

export const name = '@miint-sunny/dsh-workbench/model-settings'
export { DEFAULT_MODEL_SETTINGS_CONFIG, parseModelSettingsConfig }

/** Cordis 消费的同步 Standard Schema 行配置：控制能力数据按需现抓的超时、大小上限与校验下限。 */
export const Config = {
  '~standard': {
    version: 1,
    vendor: 'dsh-workbench',
    validate(input = {}) {
      try {
        return { value: parseModelSettingsConfig(input) }
      } catch (error) {
        return { issues: [{ message: error instanceof Error ? error.message : String(error) }] }
      }
    },
  },
}

/**
 * 注册 model-settings 行；启动时不发起任何网络请求。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文。
 * @param {{ capabilitiesTimeoutMs?: number, capabilitiesMaxBytes?: number, capabilitiesMinModels?: number }} [config] 行配置。
 */
export function apply(ctx, config) {
  const parsed = parseModelSettingsConfig(config)
  assertNoLegacyPlugin('model-settings')
  ctx.effect(() => registerFeature('model-settings'), '@miint-sunny/dsh-workbench/model-settings: feature registration')
  registerRoutes(ctx, { createUserMessage, BlockAssembler }, { config: parsed })
}
