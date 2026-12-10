/**
 * 本轮用量（feat#312）：接管 DSH 回答图标排里的「用量」胶囊（ui-chat 的 TurnUsagePanel）。
 * 胶囊写这一轮的用量和输出速度（「495K tok · 200 tok/s」，用量图标在前，不再写「用量」两个字，读屏照官方念「用量 495K tok · 200 tok/s」），详情在官方那几行 token 后面加估算费用，再加模型用时、工具调用用时、首 token 平均和输出速度。
 * token 用量是 DSH 轮次尾巴（turn-tail）的 tokenUsage；模型用时和工具调用用时照官方「会话统计」（ui-chat StatsPills 的 deriveStats）的算法，只取这一轮的节点。
 * 首 token 和输出速度要每步第一个 token 的时间，页面重新加载后快照里没有（流式增量不进快照），所以取宿主按会话日志算的（/api/dsh-workbench.usage.turns），同时给出这一轮按官方标价的估算费用；宿主还没算到这一轮时用页面上刚流式收到的。
 * 条目挂在 conversation.chat.assistant-actions（只给 messageId，按它找轮次），样式把它挪到分叉按钮后面、时间前面。
 * 只在官方胶囊在场时显示，显示时把官方的藏起来：官方胶囊不在（「性能与用量」选了简洁，或这一轮用量不完整）时条目也不显示；关掉「用量主页」这一行就回到官方胶囊。
 * 外观照官方 TurnUsagePanel.module.css 和 stat-dialog.module.css；DSH 改了图标排的结构时选择器对不上，官方胶囊照常显示、这个条目不显示。
 */
import { mountModuleStyle } from './style.js'
import { usageMoney } from './usage-model.js'

/**
 * 按回答的 messageId 找这一轮和它的 token 用量。纯函数。
 * @param {object} snapshot useChat 的对话快照。
 * @param {string} messageId 图标排条目收到的消息 ID。
 * @returns {{turn: number, startSeq: number | undefined, endSeq: number | undefined, usage: object} | undefined} 没有这一轮或这一轮没有完整用量时 undefined。
 */
export function turnUsageTarget(snapshot, messageId) {
  if (typeof messageId !== 'string' || messageId === '') return undefined
  const turns = snapshot?.timeline?.turns
  if (!(turns instanceof Map)) return undefined
  for (const candidate of turns.values()) {
    const tail = candidate?.data?.get?.('turn-tail')
    if (tail?.closing?.finalNode?.messageId !== messageId) continue
    if (tail.tokenUsage === undefined || tail.tokenUsage === null) return undefined
    return { turn: candidate.turn, startSeq: candidate.start?.seq, endSeq: candidate.end?.seq ?? tail.seq, usage: tail.tokenUsage }
  }
  return undefined
}

/** useChat 的比较函数：轮次、起止 seq 和用量数字都没变就不重渲染（快照每次发布都是新对象）。 */
function sameTurnUsageTarget(a, b) {
  if (a === b) return true
  if (a === undefined || b === undefined) return false
  const fields = ['totalTokens', 'uncachedInputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens']
  const routes = usage => (usage.routes ?? []).map(route => `${route.provider}/${route.model}`).join(',')
  return a.turn === b.turn && a.startSeq === b.startSeq && a.endSeq === b.endSeq
    && fields.every(field => a.usage[field] === b.usage[field]) && routes(a.usage) === routes(b.usage)
}

/**
 * 一轮的用时合计，照官方会话统计（deriveStats）的算法：每步模型用时是开始到消息完成，首 token 是开始到第一个 token，输出速度用有首 token 时间、报了输出 token 的步；
 * 工具用时是调用到结果，同一时间并行的照样相加。助手节点按 turn 认，工具结果按 seq 落在这一轮起止之间认。纯函数。
 * @param {ReadonlyArray<object> | undefined} nodes 快照的 legacy.nodes。
 * @param {{turn: number, startSeq?: number, endSeq?: number}} target turnUsageTarget 的结果。
 * @returns {{steps: number, llmMs: number, toolMs: number, ttftMs: number, ttftSteps: number, decodeMs: number, decodeTokens: number}} 合计；没有记录的项是 0。
 */
export function turnUsageTiming(nodes, target) {
  const total = { steps: 0, llmMs: 0, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 }
  const inTurn = seq => Number.isFinite(target.startSeq) && Number.isFinite(target.endSeq) && seq > target.startSeq && seq < target.endSeq
  for (const node of nodes ?? []) {
    if (node?.kind === 'tool-result') {
      if (inTurn(node.seq) && Number.isFinite(node.callTime)) total.toolMs += Math.max(0, node.time - node.callTime)
      continue
    }
    if (node?.kind !== 'assistant' || node.turn !== target.turn) continue
    total.steps += 1
    const timing = node.timing
    if (timing === undefined || timing === null) continue
    if (timing.stepStartTime !== null) total.llmMs += Math.max(0, timing.completedTime - timing.stepStartTime)
    if (timing.stepStartTime !== null && timing.firstTokenTime !== null) {
      total.ttftMs += Math.max(0, timing.firstTokenTime - timing.stepStartTime)
      total.ttftSteps += 1
    }
    const output = node.usage?.outputTokens
    if (timing.firstTokenTime !== null && Number.isFinite(output) && output >= 0) {
      total.decodeMs += Math.max(0, timing.completedTime - timing.firstTokenTime)
      total.decodeTokens += output
    }
  }
  return total
}

/**
 * 页面算的用时和宿主算的那一轮合在一起：首 token、输出速度在宿主有记录时用宿主的（重新加载后页面上没有），费用只有宿主有。纯函数。
 * @param {object | undefined} local turnUsageTiming 的结果。
 * @param {{ttftMs: number, ttftSteps: number, decodeMs: number, decodeTokens: number, c: number, priced: boolean} | undefined} host /api/dsh-workbench.usage.turns 里这一轮。
 * @returns {object | undefined} 合并后的用时；host 带来 cost（元）和 priced。
 */
export function turnUsageMerge(local, host) {
  if (host === undefined) return local
  const base = local ?? { steps: 0, llmMs: 0, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 }
  return {
    ...base,
    ...(host.ttftSteps > 0 ? { ttftMs: host.ttftMs, ttftSteps: host.ttftSteps } : {}),
    ...(host.decodeMs > 0 ? { decodeMs: host.decodeMs, decodeTokens: host.decodeTokens } : {}),
    cost: host.c, priced: host.priced,
  }
}

/** 每个会话一份宿主统计，所有条目共用：缺了哪一轮就取一次整个会话的，已经问过的轮次不再补取（这一轮宿主还没算到时用页面上的）。 */
const TURN_USAGE_HOST = new Map()

function turnUsageHostEntry(sessionId) {
  if (!TURN_USAGE_HOST.has(sessionId)) TURN_USAGE_HOST.set(sessionId, { turns: new Map(), loading: false, asked: -Infinity, version: 0, listeners: new Set() })
  return TURN_USAGE_HOST.get(sessionId)
}

function turnUsageHostLoad(sessionId, entry) {
  if (entry.loading) return
  entry.loading = true
  fetch(`api/dsh-workbench.usage.turns?session=${encodeURIComponent(sessionId)}`, { credentials: 'same-origin' })
    .then(response => response.ok ? response.json() : undefined)
    .then(body => { for (const item of Array.isArray(body?.turns) ? body.turns : []) entry.turns.set(item.turn, item) })
    // 取不到时只少首 token、速度和费用，页面上有的照常显示。
    .catch(() => {})
    .finally(() => {
      entry.loading = false
      entry.version += 1
      for (const listener of entry.listeners) listener()
    })
}

/** 这一轮的宿主统计；这个会话还没问过这一轮时去取。 */
function useTurnUsageHost(sessionId, turn) {
  const entry = typeof sessionId === 'string' && sessionId !== '' ? turnUsageHostEntry(sessionId) : undefined
  const subscribe = useCallback(listener => {
    if (entry === undefined) return () => {}
    entry.listeners.add(listener)
    return () => { entry.listeners.delete(listener) }
  }, [entry])
  const version = useSyncExternalStore(subscribe, () => entry?.version ?? 0)
  useEffect(() => {
    if (entry === undefined || turn === undefined || entry.turns.has(turn) || entry.asked >= turn) return
    entry.asked = turn
    turnUsageHostLoad(sessionId, entry)
  }, [entry, sessionId, turn, version])
  return turn === undefined ? undefined : entry?.turns.get(turn)
}

/** 官方 formatTokens 的写法：517、12.2K、517K、1.2M。 */
function turnUsageCompact(value, t) {
  const scaled = candidate => candidate >= 100 ? String(Math.round(candidate)) : String(Math.round(candidate * 10) / 10)
  if (value < 1000) return String(value)
  if (value < 1000000) return t('usage.turn.thousand', { value: scaled(value / 1000) })
  return t('usage.turn.million', { value: scaled(value / 1000000) })
}

/** 官方 formatExactTokens 的写法：三位一组的逗号。 */
function turnUsageExact(value) {
  const digits = String(value)
  const groups = []
  for (let end = digits.length; end > 0; end -= 3) groups.unshift(digits.slice(Math.max(0, end - 3), end))
  return groups.join(',')
}

/**
 * 缓存命中的百分比，照官方 formatCacheHitPercent：一位小数，部分命中不会写成 100，四舍五入只在恰好一半时进位。纯函数。
 * @param {number} cacheReadTokens 缓存读取的 token。
 * @param {number} promptTokens 输入合计（含缓存读取和写入）。
 * @returns {string | null} 百分比文字；没有输入时 null。
 */
export function turnUsageCacheHit(cacheReadTokens, promptTokens) {
  if (promptTokens === 0) return null
  const missed = promptTokens - cacheReadTokens
  if (missed === 0) return '100'
  const scale = 1000, doubled = scale * 2
  const quotient = Math.floor(promptTokens / doubled), remainder = promptTokens % doubled
  let lower = 0, upper = scale
  while (lower < upper) {
    const candidate = Math.floor((lower + upper + 1) / 2)
    const factor = candidate * 2 - 1
    if (cacheReadTokens >= factor * quotient + Math.ceil(factor * remainder / doubled)) lower = candidate
    else upper = candidate - 1
  }
  if (lower < scale) return lower % 10 === 0 ? String(lower / 10) : `${Math.floor(lower / 10)}.${lower % 10}`
  let places = 1
  let gap = missed * 200
  const tens = Math.floor(promptTokens / 10), ones = promptTokens % 10
  while (gap <= tens) { gap *= 10; places += 1 }
  let loss = 5
  for (let step = 1; step < 5; step += 1) {
    const factor = step * 2 + 1
    if (gap <= factor * tens + Math.floor(factor * ones / 10)) { loss = step; break }
  }
  return `99.${'9'.repeat(places - 1)}${10 - loss}`
}

/** 官方 formatTokensPerSecond：10 以上取整，以下留一位小数。 */
function turnUsageTps(tps) {
  const clamped = Math.max(0, tps)
  return clamped >= 10 ? String(Math.round(clamped)) : String(Math.round(clamped * 10) / 10)
}

/** 官方 formatDuration：一分钟内 45.2秒，之后 2分42秒。 */
function turnUsageDuration(ms, t) {
  const seconds = ms / 1000
  if (seconds < 60) return t('usage.turn.seconds', { seconds: Math.round(seconds * 10) / 10 })
  const whole = Math.round(seconds)
  return t('usage.turn.minutes', { minutes: Math.floor(whole / 60), seconds: whole % 60 })
}

/**
 * 胶囊和详情的文字。详情的 token 几行照官方 TurnUsagePanel 的顺序和条件，后面接宿主给的估算费用（不满一元写三位小数）；用时几行照官方会话统计的条件（有记录才出现）。纯函数。
 * @param {object} usage 轮次尾巴的 tokenUsage。
 * @param {object | undefined} timing turnUsageMerge 的结果（没有宿主统计时就是 turnUsageTiming 的结果）。
 * @param {Function} t 翻译函数。
 * @returns {{amount: string, compact: string, consumed: string, speed: string | null, total: string, rows: Array<{label: string, value: string, note?: string, route?: true}>, timingRows: Array<{label: string, value: string}>}} 胶囊上的用量（amount；窄列表里只写数字的 compact）、读屏用的「用量 …」（consumed）和速度、详情标题的合计、token 几行和用时几行。
 */
export function turnUsageView(usage, timing, t) {
  const count = value => t('usage.turn.count', { count: turnUsageExact(value) })
  const routes = (usage.routes ?? []).map(route => `${route.provider}/${route.model}`).join(', ')
  const hit = usage.cacheReadTokens === undefined ? null : turnUsageCacheHit(usage.cacheReadTokens, usage.totalTokens - usage.outputTokens)
  const rows = [
    ...(routes === '' ? [] : [{ label: t('usage.turn.model'), value: routes, route: true }]),
    ...(hit === null ? [] : [{ label: t('usage.turn.cacheHit'), value: `${hit}%` }]),
    { label: t('usage.turn.input'), value: count(usage.uncachedInputTokens) },
    ...(usage.cacheReadTokens === undefined ? [] : [{ label: t('usage.turn.cacheRead'), value: count(usage.cacheReadTokens) }]),
    ...(usage.cacheWriteTokens === undefined ? [] : [{ label: t('usage.turn.cacheWrite'), value: count(usage.cacheWriteTokens) }]),
    {
      label: t('usage.turn.output'), value: count(usage.outputTokens),
      ...(usage.reasoningTokens === undefined ? {} : { note: t('usage.turn.reasoning', { tokens: count(usage.reasoningTokens) }) }),
    },
    ...(timing?.cost === undefined ? [] : [{ label: t('usage.turn.cost'), value: timing.priced ? usageMoney(timing.cost, timing.cost < 1 ? 3 : 2) : t('usage.turn.noPrice') }]),
  ]
  const speed = timing !== undefined && timing.decodeMs > 0
    ? t('usage.turn.speed', { tps: turnUsageTps(timing.decodeTokens / (timing.decodeMs / 1000)) })
    : null
  const timingRows = timing === undefined ? [] : [
    ...(timing.llmMs > 0 ? [{ label: t('usage.turn.llmTime'), value: turnUsageDuration(timing.llmMs, t) }] : []),
    ...(timing.toolMs > 0 ? [{ label: t('usage.turn.toolTime'), value: turnUsageDuration(timing.toolMs, t) }] : []),
    ...(timing.ttftSteps > 0 ? [{ label: t('usage.turn.ttft'), value: turnUsageDuration(timing.ttftMs / timing.ttftSteps, t) }] : []),
    ...(speed === null ? [] : [{ label: t('usage.turn.tps'), value: speed }]),
  ]
  const compact = turnUsageCompact(usage.totalTokens, t)
  const amount = t('usage.turn.count', { count: compact })
  return { amount, compact, consumed: t('usage.turn.consumed', { total: amount }), speed, total: count(usage.totalTokens), rows, timingRows }
}

/** 详情里的一组行（dl）。 */
function TurnUsageRows({ rows }) {
  return h('dl', { className: 'dwb-tu-details' }, rows.map(row => h(Fragment, { key: row.label },
    h('dt', null, row.label),
    h('dd', { className: row.route ? 'dwb-tu-route' : undefined }, row.value,
      row.note === undefined ? null : h('span', { className: 'dwb-tu-reasoning' }, row.note)))))
}

/** 图标排里的「用量」胶囊和它的详情，按钮和浮层的开关照官方 useStatDialog：再点、Esc、点外面都关上。 */
function TurnUsageChip(props) {
  const { app, messageId, sessionId, useChat } = props
  const t = app.t
  const target = useChat(snapshot => turnUsageTarget(snapshot, messageId), sameTurnUsageTarget)
  const nodes = useChat(snapshot => snapshot?.legacy?.nodes)
  const host = useTurnUsageHost(sessionId, target?.turn)
  const timing = useMemo(() => target === undefined ? undefined : turnUsageMerge(turnUsageTiming(nodes, target), host), [nodes, target, host])
  const [open, setOpen] = useState(false)
  const rootRef = useRef(null)
  const panelRef = useRef(null)
  const anchorName = `--dwb-tu-${React.useId().replace(/[^\w-]/g, '')}`
  useEffect(() => {
    if (!open) return undefined
    const outside = event => event.target instanceof Node && rootRef.current?.contains(event.target) !== true && panelRef.current?.contains(event.target) !== true
    const close = event => { if (outside(event)) setOpen(false) }
    const key = event => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('click', close, true)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('click', close, true)
      document.removeEventListener('keydown', key)
    }
  }, [open])
  if (target === undefined) return null
  const view = turnUsageView(target.usage, timing, t)
  const icon = h(ui.IconDatabaseOutlineRegular, null)
  return h('span', { ref: rootRef, className: 'dwb-tu', style: { anchorName } },
    h('button', {
      type: 'button', className: 'dwb-tu-trigger', 'aria-haspopup': 'dialog', 'aria-expanded': open,
      'aria-label': view.speed === null ? view.consumed : `${view.consumed} · ${view.speed}`,
      onClick: () => { setOpen(!open) },
    }, icon, h('span', { className: 'dwb-tu-label' },
      h('span', { className: 'dwb-tu-amount' }, view.amount), h('span', { className: 'dwb-tu-compact' }, view.compact),
      view.speed === null ? null : h(Fragment, null, h('span', { className: 'dwb-tu-sep', 'aria-hidden': true }, '·'), view.speed))),
    open && typeof document !== 'undefined' ? ReactDOM.createPortal(h('div', {
      ref: panelRef, className: 'dwb-tu-panel', role: 'dialog', 'aria-label': t('usage.turn.title'), style: { positionAnchor: anchorName },
    },
    h('div', { className: 'dwb-tu-title' },
      h('span', { className: 'dwb-tu-title-label' }, icon, t('usage.turn.title')),
      h('span', { className: 'dwb-tu-title-value' }, view.total)),
    h('div', { className: 'dwb-tu-rule', 'aria-hidden': true }),
    h(TurnUsageRows, { rows: view.rows }),
    view.timingRows.length === 0 ? null : h(Fragment, null,
      h('div', { className: 'dwb-tu-rule dwb-tu-rule-between', 'aria-hidden': true }),
      h(TurnUsageRows, { rows: view.timingRows }))), document.body) : null)
}

/**
 * 条目显示和藏起官方胶囊的条件都写成「这一排同时有本条目和官方胶囊」：官方胶囊是时间那一格（图标排最后一格）里带 aria-haspopup=dialog 按钮的 span。
 * 插件条目外面是一层 display: contents 的列表容器，条目本身就是图标排的弹性项，order 和外边距写在条目上。
 * 尺寸、颜色和浮层照官方 TurnUsagePanel.module.css、stat-dialog.module.css；离前面的按钮是 2px 外边距加图标排的间隔（style.js 的 ICON_ROW_CSS）。
 * 分隔点照官方会话统计的间距；官方给它写的分隔线颜色变量在 DSH 0.2.2-rc.5 里没有定义，实际继承文字颜色，这里不写颜色，效果相同。
 * 时间那一格不缩，放不下时只截用量条。回答列表（官方 ChatView 的 .scroll，是宽度查询容器）不到 440px 宽时，用量条去掉图标、用量只写数字（读屏照旧念「用量 … tok」）、留白收窄：
 * 12-07 真 App 里回答列表约 352px，图标排到分叉按钮占 148px，带日期的时间 86px，原来的写法差 9px，这样留出二十来像素。
 */
const TURN_USAGE_ROW = "[data-clock='end']:has(.dwb-tu):has(> :last-child > span > button[aria-haspopup='dialog'])"
const TURN_USAGE_CSS = `
.dwb-tu{display:none;min-width:0}
${TURN_USAGE_ROW} .dwb-tu{display:inline-flex;order:1;margin-left:2px}
${TURN_USAGE_ROW} > :last-child{order:2;margin-left:0;flex-shrink:0}
${TURN_USAGE_ROW} > :last-child > span:has(> button[aria-haspopup='dialog']){display:none}
.dwb-tu-trigger{display:inline-flex;align-items:center;gap:4px;min-width:0;height:calc(28px + var(--dsh-content-font-delta, 0px));padding:6px 8px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);font-size:calc(var(--dsh-content-font-size-secondary, 13px) - 1px);font-variant-numeric:tabular-nums;line-height:calc(24px + var(--dsh-content-font-delta, 0px));white-space:nowrap;cursor:pointer}
.dwb-tu-label{min-width:0;overflow:hidden;text-overflow:ellipsis}
.dwb-tu-sep{margin:0 6px}
.dwb-tu-compact{display:none}
.dwb-tu-trigger svg{width:calc(15px + var(--dsh-content-font-delta, 0px));height:calc(15px + var(--dsh-content-font-delta, 0px));flex:none}
.dwb-tu-trigger[aria-expanded='true']{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-tertiary)}
@media (hover: hover){.dwb-tu-trigger:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-tertiary)}}
@container (max-width: 440px){${TURN_USAGE_ROW} .dwb-tu{margin-left:0}.dwb-tu-trigger{padding:6px 3px}.dwb-tu-trigger svg{display:none}.dwb-tu-sep{margin:0 3px}.dwb-tu-amount{display:none}.dwb-tu-compact{display:inline}}
@media (max-width: 480px){.dwb-tu-trigger{justify-content:center;width:calc(28px + var(--dsh-content-font-delta, 0px));padding:6px}.dwb-tu-trigger svg{display:inline-block}.dwb-tu-trigger .dwb-tu-label{display:none}}
.dwb-tu-panel{position:fixed;z-index:1100;box-sizing:border-box;width:max-content;min-width:min(300px, calc(100vw - 24px));max-width:min(440px, calc(100vw - 24px));padding:16px;border:0;border-radius:var(--dsw-radius-lg);background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);cursor:default;max-height:calc(100dvh - 12px - max(12px, var(--dsh-frame-overlay-top, 12px)));overflow-x:hidden;overflow-y:auto;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2);position-area:none;top:max(12px, var(--dsh-frame-overlay-top, 12px));bottom:max(12px, calc(anchor(top) + 8px));left:max(12px, anchor(left));right:12px;position-try-fallbacks:--dwb-tu-window, --dwb-tu-opposite, --dwb-tu-wide-opposite, --dwb-tu-tall, --dwb-tu-viewport;align-self:end;justify-self:start;height:fit-content;min-height:0;margin:0}
.dwb-tu-title{display:flex;justify-content:space-between;gap:16px;margin-bottom:8px;color:var(--dsw-alias-label-primary);font-weight:500}
.dwb-tu-rule{margin-bottom:10px;border-top:0.5px solid var(--dsw-alias-border-l2)}
.dwb-tu-rule-between{margin-top:10px}
.dwb-tu-title-value{font-variant-numeric:tabular-nums}
.dwb-tu-title-label{display:inline-flex;align-items:center;gap:6px;min-width:0}
.dwb-tu-title-label svg{width:14px;height:14px;flex:none}
.dwb-tu-details{display:grid;grid-template-columns:minmax(76px, auto) minmax(0, 1fr);gap:6px 16px;margin:0;color:var(--dsw-alias-label-tertiary)}
.dwb-tu-details dt,.dwb-tu-details dd{min-width:0;margin:0}
.dwb-tu-details dd{color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;text-align:right}
.dwb-tu-details .dwb-tu-route{overflow-wrap:anywhere}
.dwb-tu-reasoning{color:var(--dsw-alias-label-tertiary);white-space:nowrap}
@position-try --dwb-tu-window{position-area:none;top:max(12px, var(--dsh-frame-overlay-top, 12px));bottom:max(12px, calc(anchor(top) + 8px));left:12px;right:12px;margin:0;align-self:safe end;justify-self:safe end}
@position-try --dwb-tu-opposite{top:max(12px, calc(anchor(bottom) + 8px));bottom:12px;align-self:start}
@position-try --dwb-tu-wide-opposite{top:max(12px, calc(anchor(bottom) + 8px));bottom:12px;left:12px;right:12px;align-self:start;justify-self:safe end}
@position-try --dwb-tu-tall{position-area:none;top:max(12px, var(--dsh-frame-overlay-top, 12px));bottom:12px;left:max(12px, anchor(left));right:12px;margin:0;align-self:safe start;justify-self:start}
@position-try --dwb-tu-viewport{position-area:none;inset:max(12px, var(--dsh-frame-overlay-top, 12px)) 12px 12px;margin:0;align-self:safe start;justify-self:safe end}
`

/**
 * 挂上本轮用量条目和它的样式，属于「用量主页」这一行；返回撤销函数。
 * @param {{ctx: object, t: Function}} app 入口上下文。
 * @returns {() => void} 撤销函数。
 */
export function applyTurnUsage(app) {
  const { ctx } = app
  const disposeStyle = mountModuleStyle('dsh-workbench-turn-usage', TURN_USAGE_CSS)
  const disposeSlot = ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register(
    // order 只决定在官方点赞点踩（10）、重新生成（20）、检查点（30）之后；实际位置由样式挪到分叉按钮后面。
    { name: 'conversation.chat.assistant-actions', id: 'dsh-workbench-turn-usage', order: 90, locale: '@miint-sunny/dsh-workbench' },
    (props) => h(TurnUsageChip, { app, ...props })))
  return () => {
    disposeSlot()
    disposeStyle()
    TURN_USAGE_HOST.clear()
  }
}
