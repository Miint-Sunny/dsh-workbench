/**
 * 切换模型提示（dsh-workbench/model-switch）的纯逻辑：读 modelSelection 投影、两次选择是不是同一条路由、
 * 这一对的键、抽屉什么时候出现、压缩回答怎么判、模型显示名、「不再提示」怎么记、
 * 压缩后还没有新请求时按比例校正虚高的量。不碰 DOM 和 React。
 *
 * 每个功能行一个模块，由 scripts/build-client.mjs 按顺序拼进 lib/client.js：模块之间共用同一个作用域，
 * 所以本模块的顶层名字都带 modelSwitch／MODEL_SWITCH 标记，不能和别的模块重名
 * （test/client-bundle.test.mjs 查这一条）。
 */

/** 「不再提示」记在这台机器的这个 DSH 里的键。值是 '1'（关掉）或 '0'（打开）。 */
export const MODEL_SWITCH_HINT_KEY = 'dsh-workbench.model-switch.hint-off'

/** 抽屉滑出和收回的时长（毫秒）；样式表里的过渡也是这个数。 */
export const MODEL_SWITCH_MS = 180

/** 压缩不了时，那一句说明在抽屉里显示多久才收起（毫秒）。 */
export const MODEL_SWITCH_SHORT_NOTICE_MS = 4000

/** 「总结不比原文短」在 DSH 里的原文（dsh-compaction-basic 的 region.ts；那次 compaction/end 的 error 里带它）。 */
const MODEL_SWITCH_NOT_SMALLER = 'summary is not smaller than the shadowed content'

/** 客户端拿不到会话事件时：压缩前估算的要重新读入的量小于它，就算「压缩不了」。 */
export const MODEL_SWITCH_ALREADY_SHORT_TOKENS = 2000

/** 非空字符串，否则 undefined。 */
function modelSwitchText(value) {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/**
 * 把投影里的一次模型选择读成 `{ provider, model, reasoningEffort? }`；形状不对就是 null。
 * @param {unknown} value 投影里的一个选择。
 * @returns {{provider: string, model: string, reasoningEffort?: string} | null} 读到的选择。
 */
export function modelSwitchSelectionOf(value) {
  if (value === null || typeof value !== 'object') return null
  const { provider, model, reasoningEffort } = value
  if (typeof provider !== 'string' || typeof model !== 'string') return null
  return modelSwitchText(reasoningEffort) === undefined
    ? { provider, model }
    : { provider, model, reasoningEffort }
}

/**
 * 把 modelSelection 投影的快照读成 `{ lastUsed, next }`；还没读到或形状不对就是 undefined。
 * @param {unknown} value faceOf('modelSelection').getSnapshot() 或 useProjection('modelSelection') 的值。
 * @returns {{lastUsed: object | null, next: object | null} | undefined} 读到的投影。
 */
export function modelSwitchReadView(value) {
  if (value === null || typeof value !== 'object') return undefined
  if (!('lastUsed' in value) && !('next' in value)) return undefined
  return { lastUsed: modelSwitchSelectionOf(value.lastUsed), next: modelSwitchSelectionOf(value.next) }
}

/** 同一个原始快照读出来的视图只建一次：useSyncExternalStore 要求快照没变时给同一个对象。 */
const modelSwitchViewCache = new WeakMap()

/**
 * modelSwitchReadView 的带缓存版本：同一个快照对象总是得到同一个视图对象。
 * @param {unknown} value 投影的原始快照。
 * @returns {{lastUsed: object | null, next: object | null} | undefined} 读到的投影。
 */
export function modelSwitchCachedView(value) {
  if (value === null || typeof value !== 'object') return undefined
  const hit = modelSwitchViewCache.get(value)
  if (hit !== undefined) return hit
  const view = modelSwitchReadView(value)
  if (view !== undefined) modelSwitchViewCache.set(value, view)
  return view
}

/**
 * 两次选择是不是同一条路由（不看推理等级）。
 * @param {object | null | undefined} left 第一次选择。
 * @param {object | null | undefined} right 第二次选择。
 * @returns {boolean} 是不是同一个提供商的同一个模型；两边都没有时算同一条。
 */
export function modelSwitchSameRoute(left, right) {
  const a = left ?? null
  const b = right ?? null
  if (a === null || b === null) return a === b
  return a.provider === b.provider && a.model === b.model
}

/**
 * 「这一对」的键：最近一次用的模型 → 下一条要用的模型，按提供商和模型算，不看推理等级。
 * 换到别的模型就是新的一对。
 * @param {{provider: string, model: string}} lastUsed 最近一次主对话请求用的模型。
 * @param {{provider: string, model: string}} next 下一条要用的模型。
 * @returns {string} 这一对的键。
 */
export function modelSwitchPairKey(lastUsed, next) {
  return [lastUsed.provider, lastUsed.model, next.provider, next.model].join('\u0000')
}

/** 非负有限数才算数（token 数、门槛）；字符串、NaN、Infinity、负数都不算。 */
function modelSwitchCount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/**
 * 要重新读入的量：读 DSH 的 contextPressure 投影给下一条请求算的占用（projectedTokens）。
 * 它是最近一次请求的输入 token（inputTokens + cacheReadTokens + cacheWriteTokens）加上之后会话表面的增减；
 * 压缩时按 compaction/summary 的 shadowedTokenCount 减掉被压掉的部分、加上总结自己的大小——宿主已经算好了。
 * 拿不到（还没有带用量的请求、这一行没挂、形状不对）就是 undefined：没有可靠数字。
 * @param {unknown} pressure useProjection('contextPressure') 或 faceOf('contextPressure').getSnapshot() 的值。
 * @returns {number | undefined} 非负有限数；拿不到是 undefined。
 */
export function modelSwitchReloadTokens(pressure) {
  if (pressure === null || typeof pressure !== 'object') return undefined
  const value = pressure.projectedTokens
  return modelSwitchCount(value) ? value : undefined
}

/**
 * DSH 认的「带用量的请求」：assistant/message 自带 usage，或者消息／尝试的流里最后一个 usage 块
 * （照 dsh-token-meter 的 usageOf；contextPressure 就是按它采样的）。
 * @param {object} event 会话事件。
 * @returns {boolean} 这条事件是不是带用量的请求。
 */
function modelSwitchUsageSeen(event) {
  const type = event.type
  if (type !== 'assistant/message' && type !== 'assistant/attempt') return false
  const data = event.data
  if (data === null || typeof data !== 'object') return false
  if (type === 'assistant/message' && data.usage !== undefined) return true
  const stream = data.stream
  if (!Array.isArray(stream)) return false
  for (let index = stream.length - 1; index >= 0; index -= 1) {
    const record = stream[index]
    if (record === null || typeof record !== 'object' || record.type !== 'chunk') continue
    const chunk = record.chunk
    if (chunk !== null && typeof chunk === 'object' && chunk.type === 'usage') return chunk.usage !== undefined
  }
  return false
}

/** 事件窗口的结论按 entries 数组记：窗口没变就给同一个对象（useSyncExternalStore 要求快照没变时给同一个值）。 */
const modelSwitchSinceCache = new WeakMap()

/**
 * 从新到旧扫一遍事件窗口，得出「最近一次影响上下文的是不是压缩、之后还有没有带用量的请求」。
 * 先碰到带用量的请求：不用校正（undefined）。
 * 先碰到压缩事件（compaction/summary、compaction/prune）：要校正，被压掉的量是到上一个带用量的请求之间
 * 所有压缩事件的 shadowedTokenCount 之和；压缩事件上读不到这个数时是 { shadowedTokens: undefined }。
 * 窗口里没有压缩：undefined。
 * @param {unknown[]} entries 事件窗口的条目，从旧到新。
 * @returns {{shadowedTokens: number | undefined} | undefined} 要校正时是被压掉的估算量；不用校正是 undefined。
 */
function modelSwitchSinceOfEntries(entries) {
  let compacted = false
  let readable = true
  let shadowed = 0
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (entry === null || typeof entry !== 'object' || entry.type !== 'event') continue
    const event = entry.event
    if (event === null || typeof event !== 'object') continue
    if (modelSwitchUsageSeen(event)) {
      // 压缩之后已经有带用量的请求：最近一次影响上下文的是那次请求，照旧。
      if (!compacted) return undefined
      // 压缩之前的那次请求就是「上次请求」：到这里为止。
      break
    }
    if (event.type !== 'compaction/summary' && event.type !== 'compaction/prune') continue
    compacted = true
    const count = event.data?.shadowedTokenCount
    if (modelSwitchCount(count)) shadowed += count
    else readable = false
  }
  return compacted ? { shadowedTokens: readable ? shadowed : undefined } : undefined
}

/**
 * 最近一次影响上下文的是不是压缩、之后还有没有带用量的请求。
 * 只有「压缩之后还没有带用量的请求」才要校正：那时 DSH 的 projectedTokens 还按压缩前的采样推算，被压掉的部分
 * 是它自己的估算（shadowedTokenCount），估算比实际少算时这个数会虚高。
 * 读不到窗口、窗口里没有压缩、压缩之后已经有带用量的请求：undefined，照旧用 projectedTokens。
 * @param {unknown} source ctx.sessions.binding(sessionId).eventSource。
 * @returns {{shadowedTokens: number | undefined} | undefined} 要校正时是被压掉的估算量；不用校正、读不到窗口时是 undefined。
 */
export function modelSwitchCompactionSinceUsage(source) {
  let entries
  try {
    entries = source?.getSnapshot?.()?.entries
  } catch {
    return undefined
  }
  if (!Array.isArray(entries)) return undefined
  if (!modelSwitchSinceCache.has(entries)) modelSwitchSinceCache.set(entries, modelSwitchSinceOfEntries(entries))
  return modelSwitchSinceCache.get(entries)
}

/**
 * 压缩后、还没有带用量的请求时，要重新读入的量按比例校正。
 * DSH 的 projectedTokens 按它自己的估算（shadowedTokenCount）减掉被压掉的部分；估算比实际少算多少，被压掉的部分就少减多少。
 * 校正后的量 = projectedTokens − 被压掉的估算 ×（上次请求的实际输入 ÷ 同一时刻 DSH 的估算 − 1），不小于 0。
 * 同一时刻 DSH 的估算 = 现在的估算（contextBreakdown 的三项之和）− 压完之后的增减（projectedTokens − pressureTokens）。
 * 拿不到同一时刻的估算（没有 contextBreakdown、投影对不上）或任何输入读不到：undefined，没有可靠数字。
 * @param {unknown} pressure contextPressure 投影的快照（pressureTokens 是上次请求的实际输入，projectedTokens 是给下一条请求算的占用）。
 * @param {unknown} breakdown contextBreakdown 投影的快照（systemTokens、toolsTokens、messageTokens）。
 * @param {unknown} shadowedTokens 被压掉部分的估算量（modelSwitchCompactionSinceUsage 的 shadowedTokens）。
 * @returns {number | undefined} 校正后的量（非负）；没有可靠数字时是 undefined。
 */
export function modelSwitchCorrectedReload(pressure, breakdown, shadowedTokens) {
  if (pressure === null || typeof pressure !== 'object') return undefined
  const { pressureTokens, projectedTokens } = pressure
  if (!modelSwitchCount(pressureTokens) || !modelSwitchCount(projectedTokens)) return undefined
  if (breakdown === null || typeof breakdown !== 'object') return undefined
  const { systemTokens, toolsTokens, messageTokens } = breakdown
  if (!modelSwitchCount(systemTokens) || !modelSwitchCount(toolsTokens) || !modelSwitchCount(messageTokens)) return undefined
  if (!modelSwitchCount(shadowedTokens)) return undefined
  const estimate = systemTokens + toolsTokens + messageTokens - projectedTokens + pressureTokens
  if (!Number.isFinite(estimate) || estimate <= 0) return undefined
  return Math.max(0, projectedTokens - shadowedTokens * (pressureTokens / estimate - 1))
}

/** 中文写「万」、英文写「K」的分界。 */
const MODEL_SWITCH_TEN_THOUSAND = 10000

/** 千分位：不足一万时用（8,000）。 */
function modelSwitchThousands(value) {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/**
 * 要重新读入的量写成正文里的数字。
 * 中文：≥ 1 万写「29 万」「2.9 万」（一位小数、四舍五入，去掉 .0），不足 1 万写「8,000」。
 * 英文：≥ 1 万写「290K」「29K」，不足 1 万写「8,000」。
 * @param {unknown} value 要重新读入的量（token 数）；不是非负有限数就没有可靠数字。
 * @param {string} [lang] 界面语言（DSH locale 的 active）；zh 开头算中文，其余按英文。
 * @returns {string | undefined} 数字；没有可靠数字时是 undefined。
 */
export function modelSwitchReloadText(value, lang) {
  if (!modelSwitchCount(value)) return undefined
  const count = Math.round(value)
  if (count < MODEL_SWITCH_TEN_THOUSAND) return modelSwitchThousands(count)
  const thousands = Math.round(count / 1000)
  if (typeof lang === 'string' && lang.startsWith('zh')) {
    const tenths = thousands / 10
    return `${Number.isInteger(tenths) ? String(tenths) : tenths.toFixed(1)} 万`
  }
  return `${thousands}K`
}

/**
 * 抽屉正文：有可靠数字时写带数字的那句（{model}、{N}），没有时写不带数字的那句（{model}）。
 * @param {(key: string, params?: object) => string} t 词条函数。
 * @param {{model: string, reloadTokens?: number, lang?: string}} options 模型显示名、要重新读入的量、界面语言。
 * @returns {string} 正文。
 */
export function modelSwitchBodyText(t, { model, reloadTokens, lang }) {
  const count = modelSwitchReloadText(reloadTokens, lang)
  return count === undefined ? t('modelSwitch.bodyBare', { model }) : t('modelSwitch.body', { model, N: count })
}

/**
 * 抽屉要不要出现。
 * 出现：lastUsed 和 next 都有，而且提供商或模型不同。
 * 不出现：关掉了提示；只改了推理等级；lastUsed 为空（还没发过消息）；next 为空；这一对已经不再显示
 * （压缩成功过，或压缩不了）；要重新读入的量小于门槛。
 * @param {{lastUsed: object | null, next: object | null} | null | undefined} view 读到的投影。
 * @param {{hintOff?: boolean, dismissed?: {has: (key: string) => boolean} | null, reloadTokens?: number, minReloadTokens?: number}} [options] 关没关提示、这一对是不是已经不再显示、要重新读入的量（没有可靠数字时不给）、门槛（读不到行配置时不给）。
 * @returns {boolean} 要不要出现。
 */
export function modelSwitchShouldShow(view, options = {}) {
  if (options.hintOff === true) return false
  const lastUsed = view?.lastUsed ?? null
  const next = view?.next ?? null
  if (lastUsed === null || next === null) return false
  if (modelSwitchSameRoute(lastUsed, next)) return false
  const dismissed = options.dismissed
  if (dismissed !== undefined && dismissed !== null && typeof dismissed.has === 'function'
    && dismissed.has(modelSwitchPairKey(lastUsed, next))) return false
  // 门槛：估算量小于门槛就不出现。没有可靠数字、不知道门槛时都不比，照旧出现。
  const { reloadTokens, minReloadTokens } = options
  if (modelSwitchCount(reloadTokens) && modelSwitchCount(minReloadTokens) && reloadTokens < minReloadTokens) return false
  return true
}

/**
 * 宿主拒绝时给的原文；没有原文时给错误码。
 * @param {unknown} result 宿主接口的回答。
 * @returns {string | undefined} 原因。
 */
export function modelSwitchRemoteReason(result) {
  const error = result !== null && typeof result === 'object' ? result.error : undefined
  if (error === null || typeof error !== 'object') return undefined
  return modelSwitchText(error.message) ?? modelSwitchText(error.code)
}

/**
 * 抛出来的错里的原因。
 * @param {unknown} error 捕获到的值。
 * @returns {string | undefined} 原因。
 */
export function modelSwitchErrorText(error) {
  if (error instanceof Error) return modelSwitchText(error.message)
  return modelSwitchText(typeof error === 'string' ? error : undefined)
}

/**
 * 会话事件窗口里最近一次 compaction/end：它的 seq 和 error（成功结束、或 error 不是非空字符串时是 undefined）。
 * 读不到窗口、没有这样的事件、事件没有数字 seq（认不出是哪一次）时是 undefined。
 * @param {unknown} source ctx.sessions.binding(sessionId).eventSource。
 * @returns {{seq: number, error: string | undefined} | undefined} 最近一次结束事件。
 */
export function modelSwitchCompactionEnd(source) {
  let entries
  try {
    entries = source?.getSnapshot?.()?.entries
  } catch {
    return undefined
  }
  if (!Array.isArray(entries)) return undefined
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (entry === null || typeof entry !== 'object' || entry.type !== 'event') continue
    const event = entry.event
    if (event === null || typeof event !== 'object' || event.type !== 'compaction/end') continue
    if (typeof event.seq !== 'number' || !Number.isFinite(event.seq)) return undefined
    const error = event.data?.error
    return { seq: event.seq, error: modelSwitchText(typeof error === 'string' ? error : undefined) }
  }
  return undefined
}

/**
 * 压缩失败后抽屉怎么显示。
 * 这次尝试的 compaction/end 写的 error 是「总结不比原文短」：压缩不了（'short'）。
 * 客户端拿不到事件时看压缩前估算的要重新读入的量：小于 MODEL_SWITCH_ALREADY_SHORT_TOKENS 也算 'short'。
 * 其余（别的错误、命令没跑成、拿不到事件且估算不小或拿不到）照旧红字（'failed'）。
 * @param {{ran: boolean, error?: string, reloadTokens?: number}} seen 命令跑过没有、这次 compaction/end 的 error、压缩前的估算。
 * @returns {'short' | 'failed'} 显示哪一种。
 */
export function modelSwitchCompactOutcome({ ran, error, reloadTokens }) {
  if (ran !== true) return 'failed'
  const text = modelSwitchText(error)
  if (text !== undefined) return text.includes(MODEL_SWITCH_NOT_SMALLER) ? 'short' : 'failed'
  return modelSwitchCount(reloadTokens) && reloadTokens < MODEL_SWITCH_ALREADY_SHORT_TOKENS ? 'short' : 'failed'
}

/**
 * 判 `/compact` 的回答（判断的办法照 dsh-workbench 的 runRetitle 和 dsh-muse 的 runCompact）。
 * - 宿主拒绝（`ok` 不是 true）：原因取 `error.message`，没有就取 `error.code`；压缩没跑（`ran: false`）。
 * - 宿主不认识 `/compact`（没有回答体）：失败，标成 `unknown`，没有原因；压缩没跑。
 * - 命令自己报错（`value.result.kind === 'error'`）：原因取 `value.result.text`；压缩跑过了（`ran: true`），会话日志里可能有这次的 `compaction/end`。
 * - 其余算成功。
 * @param {unknown} result remote.commands.execute 的回答。
 * @returns {{ok: true} | {ok: false, reason: string | undefined, unknown: boolean, ran: boolean}} 判出来的结果。
 */
export function modelSwitchParseCompact(result) {
  if (result === null || typeof result !== 'object' || result.ok !== true) {
    return { ok: false, reason: modelSwitchRemoteReason(result), unknown: false, ran: false }
  }
  const value = result.value
  if (value === undefined) return { ok: false, reason: undefined, unknown: true, ran: false }
  const inner = value !== null && typeof value === 'object' ? value.result : undefined
  if (inner !== null && typeof inner === 'object' && inner.kind === 'error') {
    return { ok: false, reason: modelSwitchText(inner.text), unknown: false, ran: true }
  }
  return { ok: true }
}

/**
 * 对一个会话执行 `/compact`，把回答判成成功或失败。
 * @param {(sessionId: string, line: string, attachments: unknown[]) => Promise<unknown>} execute DSH 的 remote.commands.execute。
 * @param {string} sessionId 会话 id。
 * @returns {Promise<{ok: true} | {ok: false, reason: string | undefined, unknown: boolean, ran: boolean}>} 判出来的结果。
 */
export async function modelSwitchRunCompact(execute, sessionId) {
  let result
  try {
    result = await execute(sessionId, '/compact', [])
  } catch (error) {
    return { ok: false, reason: modelSwitchErrorText(error), unknown: false, ran: false }
  }
  return modelSwitchParseCompact(result)
}

/**
 * 模型菜单里显示的名字：按提供商和模型从目录里找，找不到就用模型 ID。
 * @param {unknown} catalog remote.session.modelCatalog() 的 `value`。
 * @param {{provider: string, model: string} | null | undefined} selection 一次模型选择。
 * @returns {string} 显示名；没有选择时是空串。
 */
export function modelSwitchCatalogName(catalog, selection) {
  if (selection === null || selection === undefined) return ''
  const groups = catalog !== null && typeof catalog === 'object' && Array.isArray(catalog.groups) ? catalog.groups : []
  for (const group of groups) {
    if (group === null || typeof group !== 'object' || group.id !== selection.provider) continue
    const models = Array.isArray(group.models) ? group.models : []
    const found = models.find(model => model !== null && typeof model === 'object' && model.id === selection.model)
    return modelSwitchText(found?.name) ?? selection.model
  }
  return selection.model
}

/**
 * 这台机器上是不是关掉了提示。
 * @param {{getItem: (key: string) => string | null} | undefined} storage 本地存储。
 * @returns {boolean} 关掉了是 true；读不到时按没关算。
 */
export function modelSwitchHintOff(storage) {
  try {
    return storage?.getItem(MODEL_SWITCH_HINT_KEY) === '1'
  } catch {
    return false
  }
}

/**
 * 记下提示开着还是关着。
 * @param {{setItem: (key: string, value: string) => void} | undefined} storage 本地存储。
 * @param {boolean} off 关掉是 true。
 * @returns {boolean} 写进去了没有。
 */
export function modelSwitchWriteHintOff(storage, off) {
  try {
    storage?.setItem(MODEL_SWITCH_HINT_KEY, off ? '1' : '0')
    return true
  } catch {
    return false
  }
}

/**
 * 抽屉里的红字：压缩失败或换回失败，带上宿主给的原因；没有原因时只写「…失败」。
 * @param {(key: string, params?: object) => string} t 词条函数。
 * @param {'compact' | 'revert'} kind 哪一步失败。
 * @param {string | undefined} reason 宿主给的原因。
 * @returns {string} 红字。
 */
export function modelSwitchFailureText(t, kind, reason) {
  const key = kind === 'revert' ? 'modelSwitch.revertFailed' : 'modelSwitch.compactFailed'
  const bare = kind === 'revert' ? 'modelSwitch.revertFailedBare' : 'modelSwitch.compactFailedBare'
  return modelSwitchText(reason) === undefined ? t(bare) : t(key, { reason })
}
