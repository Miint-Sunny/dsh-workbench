/**
 * dsh-workbench/model-switch 行的宿主端：切换模型提示（feat#325；fix#330 加门槛）。只向根行的功能登记处报到，
 * 并把行配置里的门槛回答给网页端；输入框上方的抽屉、三个操作和模型页的开关都在网页端
 * （src/client/model-switch.js）。
 */
import { registerFeature } from './features.js'

export const name = '@miint-sunny/dsh-workbench/model-switch'

/** 门槛的默认值：估算要重新读入的量小于它就不显示抽屉。 */
export const MODEL_SWITCH_MIN_RELOAD_TOKENS = 20000

/** Cordis consumes the synchronous Standard Schema contract for row configuration. */
export const Config = {
  '~standard': {
    version: 1, vendor: 'dsh-workbench',
    validate(input = {}) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) return { issues: [{ message: 'Expected model switch settings' }] }
      const { minReloadTokens = MODEL_SWITCH_MIN_RELOAD_TOKENS } = input
      if (!Number.isSafeInteger(minReloadTokens) || minReloadTokens < 0) {
        return { issues: [{ path: ['minReloadTokens'], message: 'Expected a non-negative integer' }] }
      }
      return { value: { minReloadTokens } }
    },
  },
}

const json = (value) => new Response(JSON.stringify(value), {
  status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
})

/**
 * 注册 model-switch 行：功能登记处报到，加一条回答门槛的只读路由。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文。
 * @param {{minReloadTokens?: number}} [input] 行配置（在 profile 的 cordis.patch.yml 里按行 ID 写 config）。
 */
export function apply(ctx, input = {}) {
  const checked = Config['~standard'].validate(input)
  if (checked.issues) throw new TypeError(checked.issues[0].message)
  const { minReloadTokens } = checked.value
  ctx.effect(() => registerFeature('model-switch'), '@miint-sunny/dsh-workbench/model-switch: feature registration')
  ctx.inject(['connection'], (scope) => {
    scope.effect(() => scope.connection.fetch.register({
      path: '/api/dsh-workbench.model-switch.config',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: () => json({ minReloadTokens }),
    }), '@miint-sunny/dsh-workbench/model-switch: config route')
  })
}
