/**
 * dsh-workbench/session-keys 行的宿主端：会话快捷键（feat#316）。只向根行的功能登记处报到；
 * 会话菜单的字母键和全局快捷键都在网页端（src/client/session-keys.js）。
 */
import { registerFeature } from './features.js'

export const name = '@miint-sunny/dsh-workbench/session-keys'

/**
 * 注册 session-keys 行。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文。
 */
export function apply(ctx) {
  ctx.effect(() => registerFeature('session-keys'), '@miint-sunny/dsh-workbench/session-keys: feature registration')
}
