/**
 * dsh-workbench/busy 行（插件页叫「插件正在忙」）：向别的插件提供 `workbenchBusy` 服务，登记在一轮之外干的活
 * （lib/busy-state.js）。任务名、原因、记号写哪种语言跟 DSH 的界面语言，行配置 `locale` 可以固定。
 * 记号目录是 `$DSH_HOME/dsh-workbench/busy`，App 外面的重启前检查脚本按这个位置读，所以不做成配置。
 *
 * 别的插件这样用（工作台没装或这一行关着时 `ctx.get('workbenchBusy')` 是 undefined，跳过即可）：
 *
 *   const release = ctx.get('workbenchBusy')?.begin({ holder: 'one-whale', title: { zh: '小鲸鱼', en: 'One Whale' },
 *     reason: { zh: '正在发消息', en: 'Sending messages' }, ttlMs: 5 * 60_000 })
 *   try { ... } finally { release?.() }
 */
import { join } from 'node:path'
import { createBusy, parseBusyConfig } from './busy-state.js'
import { workbenchDataDir } from './data-dir.js'
import { registerFeature } from './features.js'
import { presetLocale } from './preset-locale.js'

export const name = '@miint-sunny/dsh-workbench/busy'

/**
 * 记号目录。
 * @param {{ DSH_HOME?: string }} [env] 进程环境，缺省用进程的；测试注入。
 * @returns {string} `$DSH_HOME/dsh-workbench/busy` 的绝对路径。
 */
export function busyDir(env = process.env) {
  return join(workbenchDataDir(env), 'busy')
}

/**
 * 装上这一行：报到，jobs 服务在时提供 `workbenchBusy`。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文。
 * @param {{ maxTtlMs?: number, locale?: 'zh' | 'en' }} [config] 行配置，见 lib/busy-state.js 的 parseBusyConfig。
 */
export function apply(ctx, config) {
  const { maxTtlMs, locale } = parseBusyConfig(config)
  ctx.effect(() => registerFeature('busy'), '@miint-sunny/dsh-workbench/busy: feature registration')
  ctx.inject(['jobs'], (scope) => {
    const busy = createBusy({
      jobs: scope.jobs,
      dir: busyDir(),
      maxTtlMs,
      locale: () => presetLocale(scope, locale),
      attach: () => scope.jobs.attachController('dsh-workbench/busy'),
      warn: message => scope.logger.warn(message),
    })
    // 卸载按登记的倒序开始：先撤服务（不再收新登记），再停订阅，最后结束任务、删记号。
    scope.effect(() => () => busy.dispose(), '@miint-sunny/dsh-workbench/busy: jobs and markers')
    scope.jobs.events.subscribe({ owners: 'all' }, busy.onJobEvent)
    scope.provide('workbenchBusy', busy.service)
  })
}
