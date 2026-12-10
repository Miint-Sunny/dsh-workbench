/**
 * 切换模型提示（dsh-workbench/model-switch 的网页部分，feat#325）：会话中途换模型时，输入框上方滑出一张垫在输入框
 * 下面一层的圆角卡片（抽屉），说明新模型没有这段对话的缓存、要重新读取前面的内容，可以先压缩或换回原模型。
 *
 * 抽屉是 conversation.input.dock 的一个条目。这是 list 插槽，注册必须用 id；写成 key 整个客户端入口会激活失败。
 * order 给 200：list 插槽按 order 升序从上到下排，dock 条目排在输入框前面，所以 order 越大越靠近输入框。
 *
 * 宽度是输入框卡片的宽度减 12 像素（每边 6），圆角 --dsw-radius-panel，底色比 --dsw-specific-input-major 深一档，描边和输入框
 * 一样淡；负的下边距 = 条目间隔 6 像素 + 藏在输入框后面的 56 像素。底色用 --dsw-specific-login-input：DSH 里和主输入框
 * 成对的那个深一档的输入面，浅色是比白色输入框略深的浅灰、深色是 rgb(27,27,28)。不能用 --dsw-static-*：那是不随主题变的
 * 固定色，浅色主题下会在白色输入框后面垫出一整块黑。
 * 输入框卡片（[data-composer-card]）的样式一点不改，也不用 :has()：输入框卡片是 position: relative 且排在抽屉后面，
 * 重叠时它自然盖在上面。
 *
 * 每个功能行一个模块，由 scripts/build-client.mjs 按顺序拼进 lib/client.js：模块之间共用同一个作用域，
 * 所以本模块的顶层名字都带 modelSwitch／MODEL_SWITCH／ModelSwitch 标记，不能和别的模块重名。
 */
import { mountModuleStyle } from './style.js'
import { MODEL_SWITCH_HINT_KEY, MODEL_SWITCH_MS, MODEL_SWITCH_SHORT_NOTICE_MS, modelSwitchBodyText, modelSwitchCachedView, modelSwitchCatalogName, modelSwitchCompactOutcome, modelSwitchCompactionEnd, modelSwitchCompactionSinceUsage, modelSwitchCorrectedReload, modelSwitchErrorText, modelSwitchFailureText, modelSwitchHintOff, modelSwitchPairKey, modelSwitchReloadTokens, modelSwitchRemoteReason, modelSwitchRunCompact, modelSwitchShouldShow, modelSwitchWriteHintOff } from './model-switch-model.js'

/** 本功能要的 DSH 服务（并进 main.js 的 INJECT，去重）。 */
const MODEL_SWITCH_INJECT = ['slots', 'remote', 'remote.session', 'remote.commands', 'sessions']

/** 抽屉在 conversation.input.dock 里的顺序：排在任务面板（0）、队列（20）和工作台别的条目（1、100、101）之后，紧贴输入框。 */
const MODEL_SWITCH_ORDER = 200

/** 本功能的中文界面文字；键以 `modelSwitch.` 开头。 */
const MODEL_SWITCH_ZH = {
  'modelSwitch.label': '切换模型提示',
  'modelSwitch.body': '{model} 没有这段对话的缓存，需要重新读取前面约 {N} token，会导致切换后的第一条消息用量增加，压缩能减少这部分用量。',
  'modelSwitch.bodyBare': '{model} 没有这段对话的缓存，需要重新读取前面的全部内容，会导致切换后的第一条消息用量增加，压缩能减少这部分用量。',
  'modelSwitch.compactableTooShort': '前面可压缩的内容短于压缩所需长度，无需压缩。',
  'modelSwitch.compact': '压缩',
  'modelSwitch.revert': '换回',
  'modelSwitch.never': '不再提示',
  'modelSwitch.compacting': '正在压缩…',
  'modelSwitch.compactFailed': '压缩失败：{reason}',
  'modelSwitch.compactFailedBare': '压缩失败',
  'modelSwitch.revertFailed': '换回失败：{reason}',
  'modelSwitch.revertFailedBare': '换回失败',
}

/** 本功能的英文界面文字，键和 MODEL_SWITCH_ZH 一一对应。 */
const MODEL_SWITCH_EN = {
  'modelSwitch.label': 'Model switch prompt',
  'modelSwitch.body': '{model} has no cache for this conversation and must re-read the earlier ~{N} tokens, which raises the usage of the first message after switching. Compacting reduces that usage.',
  'modelSwitch.bodyBare': '{model} has no cache for this conversation and must re-read all earlier content, which raises the usage of the first message after switching. Compacting reduces that usage.',
  'modelSwitch.compactableTooShort': 'The compactable part of the conversation is shorter than compaction needs, so there is no need to compact.',
  'modelSwitch.compact': 'Compact',
  'modelSwitch.revert': 'Switch back to',
  'modelSwitch.never': "Don't show again",
  'modelSwitch.compacting': 'Compacting context…',
  'modelSwitch.compactFailed': 'Compact failed: {reason}',
  'modelSwitch.compactFailedBare': 'Compact failed',
  'modelSwitch.revertFailed': 'Switch back failed: {reason}',
  'modelSwitch.revertFailedBare': 'Switch back failed',
}

/**
 * 抽屉的样式。颜色、圆角用 DSH 的 --dsw-* 变量，跟着深浅色走；宽度照输入框卡片算。
 * 不放关闭用的小叉，不做悬停才出现的东西。
 */
const MODEL_SWITCH_CSS = `
.dwb-msw-drawer{flex:none;box-sizing:border-box;container-type:inline-size;margin:0 auto calc(0px - var(--dsh-composer-stack-gap,6px) - 56px);width:calc(100% - var(--dsh-composer-side-clearance,16px) - var(--dsh-composer-side-clearance,16px) - 12px);max-width:calc(var(--dsh-composer-card-max-width,952px) - 12px);border-radius:var(--dsw-radius-panel);background:var(--dsw-specific-login-input);box-shadow:0 0 0 .5px var(--dsw-alias-border-l2)}
.dwb-msw-grow{display:grid;grid-template-rows:0fr;transition:grid-template-rows 180ms ease-out}
.dwb-msw-drawer[data-open] .dwb-msw-grow{grid-template-rows:1fr}
.dwb-msw-clip{overflow:hidden;min-height:0;visibility:hidden;transition:visibility 0s linear 180ms}
.dwb-msw-drawer[data-open] .dwb-msw-clip{visibility:visible;transition-delay:0s}
.dwb-msw-body{display:grid;gap:8px;align-content:center;padding:10px 12px}
.dwb-msw-tail{height:56px}
.dwb-msw-text{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.dwb-msw-status{display:flex;align-items:center;gap:6px;margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.dwb-msw-status[data-tone=error]{color:var(--dsw-alias-state-error-primary)}
.dwb-msw-spin{display:inline-flex;animation:dwb-msw-spin 1s linear infinite}
@keyframes dwb-msw-spin{to{transform:rotate(360deg)}}
.dwb-msw-actions{display:flex;flex-wrap:wrap;gap:8px}
.dwb-msw-swap{min-width:0;white-space:nowrap}
.dwb-msw-swap-model{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
/* 窄宽度：三个操作排在同一行，「换回」最多 180 像素宽，模型名太长用省略号截断。用容器查询，右侧栏里的会话也适用。 */
@container (max-width:440px){
.dwb-msw-actions{flex-wrap:nowrap}
.dwb-msw-actions>button{flex:none}
.dwb-msw-actions>.dwb-msw-swap{flex:0 1 auto;max-width:180px}
}
@media (prefers-reduced-motion:reduce){.dwb-msw-spin{animation:none}.dwb-msw-grow{transition:none}}
`

// ---------- 「不再提示」的开关 ----------

/** 订阅「不再提示」变化的回调。 */
const modelSwitchHintListeners = new Set()

/** 本地存储写不进去时先记在内存里，至少本次打开的窗口里生效；写进去了就跟着存储。 */
let modelSwitchHintMemory

/** 通知订阅者：值变了或者别的窗口改了。 */
function modelSwitchHintNotify() {
  for (const listener of [...modelSwitchHintListeners]) listener()
}

/** 别的窗口改了这个键：跟着变。 */
function modelSwitchHintOnStorage(event) {
  const key = event !== null && typeof event === 'object' ? event.key : undefined
  if (key !== undefined && key !== null && key !== MODEL_SWITCH_HINT_KEY) return
  modelSwitchHintMemory = undefined
  modelSwitchHintNotify()
}

/**
 * 「不再提示」的读写：抽屉里的按钮和模型页的开关共用这一个。读同一个 localStorage 键，点一下立刻生效，不进「保存」。
 */
const modelSwitchHint = {
  getSnapshot: () => modelSwitchHintMemory ?? modelSwitchHintOff(globalThis.localStorage),
  subscribe: (listener) => {
    modelSwitchHintListeners.add(listener)
    return () => { modelSwitchHintListeners.delete(listener) }
  },
  set: (off) => {
    const written = modelSwitchWriteHintOff(globalThis.localStorage, off)
    modelSwitchHintMemory = written ? undefined : off
    modelSwitchHintNotify()
  },
}

// ---------- 行配置：门槛 ----------

/** 行配置路由（宿主是真身）。 */
const MODEL_SWITCH_CONFIG_PATH = 'api/dsh-workbench.model-switch.config'

/** 订阅门槛变化的回调。 */
const modelSwitchConfigListeners = new Set()

/** 门槛读到了没有、是多少。读不到配置时 ready 也是 true、门槛是 undefined：不知道门槛，抽屉照旧出现。 */
let modelSwitchConfigSnapshot = { ready: false, minReloadTokens: undefined }

/** 正在读配置。 */
let modelSwitchConfigLoading = false

/** 通知订阅者：门槛读到了。 */
function modelSwitchConfigNotify() {
  for (const listener of [...modelSwitchConfigListeners]) listener()
}

/**
 * 行配置（宿主是真身，这里只是缓存）：读一次 GET api/dsh-workbench.model-switch.config。
 * 客户端不写死门槛：读不到就当不知道门槛。
 */
const modelSwitchConfig = {
  getSnapshot: () => modelSwitchConfigSnapshot,
  subscribe: (listener) => {
    modelSwitchConfigListeners.add(listener)
    return () => { modelSwitchConfigListeners.delete(listener) }
  },
  load: () => {
    if (modelSwitchConfigLoading || modelSwitchConfigSnapshot.ready) return
    modelSwitchConfigLoading = true
    void (async () => {
      let minReloadTokens
      try {
        const signal = typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(5000) : undefined
        const response = await fetch(MODEL_SWITCH_CONFIG_PATH, { credentials: 'same-origin', signal })
        if (response.ok) {
          const value = (await response.json())?.minReloadTokens
          if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) minReloadTokens = value
        }
      } catch {
        // 读不到配置：不知道门槛，抽屉照旧出现。
      }
      modelSwitchConfigLoading = false
      modelSwitchConfigSnapshot = { ready: true, minReloadTokens }
      modelSwitchConfigNotify()
    })()
  },
}

// ---------- 这一对不再显示 ----------

/** 按会话记「这一对已经不再显示」（压缩成功过，或压缩不了）；只记在内存里，刷新后可能再出现一次。 */
const modelSwitchDismissed = new Map()

/**
 * 这个会话里已经不再显示的那些对。
 * @param {string} sessionId 会话 id。
 * @returns {Set<string>} 这一对们的键。
 */
function modelSwitchDismissedOf(sessionId) {
  let dismissed = modelSwitchDismissed.get(sessionId)
  if (dismissed === undefined) {
    dismissed = new Set()
    modelSwitchDismissed.set(sessionId, dismissed)
  }
  return dismissed
}

/**
 * 会话事件窗口；读不到就是 undefined。
 * @param {{ctx: object}} app 入口上下文。
 * @param {string} sessionId 会话 id。
 * @returns {unknown} ctx.sessions.binding(sessionId).eventSource。
 */
function modelSwitchEventSource(app, sessionId) {
  try {
    return app.ctx.sessions.binding(sessionId)?.eventSource
  } catch {
    return undefined
  }
}

/**
 * 会话的一个投影面；读不到就是 null。
 * @param {{ctx: object}} app 入口上下文。
 * @param {string} sessionId 会话 id。
 * @param {string} key 投影名。
 * @returns {unknown} faceOf(key) 的结果。
 */
function modelSwitchFace(app, sessionId, key) {
  try {
    return app.ctx.sessions.binding(sessionId)?.session?.projections?.faceOf(key) ?? null
  } catch {
    return null
  }
}

/**
 * 等这次尝试的 compaction/end 到事件窗口里：每 100 毫秒看一次，最多看 10 次（约 1 秒）。
 * 窗口里有比按下「压缩」之前更新的结束事件就算到了；读不到事件窗口时不等。
 * @param {unknown} source 会话事件窗口。
 * @param {{seq: number, error: string | undefined} | undefined} before 按下「压缩」之前最近一次 compaction/end。
 * @returns {Promise<{seq: number, error: string | undefined} | undefined>} 这次尝试的结束事件；没等到是 undefined。
 */
async function modelSwitchWaitCompactionEnd(source, before) {
  if (source === null || source === undefined || typeof source.getSnapshot !== 'function') return undefined
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const after = modelSwitchCompactionEnd(source)
    if (after !== undefined && (before === undefined || after.seq > before.seq)) return after
    if (attempt < 9) await new Promise(resolve => setTimeout(resolve, 100))
  }
  return undefined
}

// ---------- 小工具 ----------

/**
 * 界面语言：读 DSH 的 locale 快照；读不到时按词典里「压缩」按钮的字认（中文界面里不能写「29K」）。
 * @param {{ctx: object, t: (key: string) => string}} app 入口上下文。
 * @returns {string} 语言标记；'zh' 开头算中文，其余按英文。
 */
function modelSwitchLang(app) {
  try {
    const active = app.ctx.locale?.getSnapshot?.()?.active
    if (typeof active === 'string' && active !== '') return active
  } catch {
    // 读不到语言：按词典认。
  }
  return app.t('modelSwitch.compact') === MODEL_SWITCH_ZH['modelSwitch.compact'] ? 'zh' : 'en'
}

/** 系统开了「减少动态效果」时不做动画。 */
function modelSwitchMotionOff() {
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true
  } catch {
    return false
  }
}

/**
 * 等画面画完两帧再执行；返回撤销函数。没有 requestAnimationFrame 的环境（测试）直接执行。
 * @param {() => void} callback 要执行的事。
 * @returns {() => void} 撤销函数。
 */
function modelSwitchAfterPaint(callback) {
  if (typeof requestAnimationFrame !== 'function') {
    callback()
    return () => {}
  }
  let second = 0
  const first = requestAnimationFrame(() => { second = requestAnimationFrame(callback) })
  return () => {
    cancelAnimationFrame(first)
    if (second !== 0) cancelAnimationFrame(second)
  }
}

/** useSyncExternalStore 用的空订阅。 */
const modelSwitchNoopSubscribe = () => () => {}

/**
 * 模型菜单里显示的名字：读一次模型目录，读不到就用模型 ID。
 * @param {{ctx: object}} app 入口上下文。
 * @returns {unknown} 目录的 value；还没读到是 undefined。
 */
function useModelSwitchCatalog(app) {
  const [catalog, setCatalog] = useState(undefined)
  useEffect(() => {
    let live = true
    const load = async () => {
      try {
        const result = await app.ctx.remote.session.modelCatalog()
        if (live && result !== null && typeof result === 'object' && result.ok === true) setCatalog(result.value)
      } catch {
        // 读不到目录：模型名用模型 ID。
      }
    }
    void load()
    return () => { live = false }
  }, [app])
  return catalog
}

/**
 * 要重新读入的量：平时是 DSH 给下一条请求算的占用（projectedTokens）。
 * 最近一次影响上下文的是压缩、之后还没有带用量的请求时，被压掉的部分按「上次请求的实际输入 ÷ 同一时刻 DSH 的估算」
 * 的比例校正（DSH 按它自己的估算减掉被压掉的部分，估算比实际少算时这个数会虚高）。
 * 拿不到同一时刻的估算（没有 contextBreakdown）时当作拿不到：没有可靠数字，门槛也不比，照旧显示。
 * @param {{ctx: object}} app 入口上下文。
 * @param {string} sessionId 会话 id。
 * @param {unknown} pressure contextPressure 投影的快照。
 * @param {unknown} breakdown contextBreakdown 投影的快照。
 * @returns {number | undefined} 要重新读入的量；没有可靠数字是 undefined。
 */
function useModelSwitchReload(app, sessionId, pressure, breakdown) {
  const source = useMemo(() => modelSwitchEventSource(app, sessionId), [app, sessionId])
  const subscribe = useCallback((listener) => source?.subscribe?.(listener) ?? (() => {}), [source])
  const getSince = useCallback(() => modelSwitchCompactionSinceUsage(source), [source])
  // 事件窗口变了（压缩到了、之后又发了消息）就重算。
  const since = useSyncExternalStore(subscribe, getSince)
  return since === undefined
    ? modelSwitchReloadTokens(pressure)
    : modelSwitchCorrectedReload(pressure, breakdown, since.shadowedTokens)
}

// ---------- 抽屉 ----------

/**
 * 抽屉本体。出现规则是纯函数 modelSwitchShouldShow；这里只管滑出、收回、三个操作和压缩不了时的那一句说明。
 * @param {{app: object, sessionId: string, view: object | undefined, reloadTokens: number | undefined}} props 入口上下文、会话 id、读到的投影、要重新读入的量（没有可靠数字是 undefined）。
 * @returns {unknown} React 节点；不该出现、收回放完后是 null。
 */
function ModelSwitchDrawer({ app, sessionId, view, reloadTokens }) {
  const t = app.t
  const hintOff = useSyncExternalStore(modelSwitchHint.subscribe, modelSwitchHint.getSnapshot)
  const config = useSyncExternalStore(modelSwitchConfig.subscribe, modelSwitchConfig.getSnapshot)
  const catalog = useModelSwitchCatalog(app)
  const dismissed = modelSwitchDismissedOf(sessionId)
  const [, bump] = useState(0)
  // idle | compacting | reverting
  const [phase, setPhase] = useState('idle')
  const [failure, setFailure] = useState(undefined)
  // 正在显示「压缩不了」那句说明的那一对；说明显示约 4 秒后收起。
  const [notice, setNotice] = useState(null)
  const lastUsed = view?.lastUsed ?? null
  const next = view?.next ?? null
  // 这一对的键；变了就是换了一对。
  const pair = lastUsed !== null && next !== null ? modelSwitchPairKey(lastUsed, next) : null
  // 行配置还没读到时先不出现（免得短会话先滑出来再收回）；读到后按门槛决定。
  const wanted = config.ready
    && modelSwitchShouldShow(view, { hintOff, dismissed, reloadTokens, minReloadTokens: config.minReloadTokens })
  // 说明还在显示时抽屉先留着：这一对已经不再显示，但说明还没到收起的时间。
  const holding = notice !== null && notice === pair
  const present = wanted || holding
  // shown：抽屉还在页面上（收回动画放完才卸载）；open：data-open，滑出还是收回。
  const [shown, setShown] = useState(wanted)
  const [open, setOpen] = useState(false)

  // 出现：先挂上 DOM（收起状态），下一帧再打开，滑出的过渡才会跑。
  useEffect(() => {
    if (present) setShown(true)
  }, [present])
  useEffect(() => {
    if (!shown || !present) return undefined
    return modelSwitchAfterPaint(() => setOpen(true))
  }, [shown, present])
  // 收回：去掉 data-open，放完 180 毫秒再卸载；系统开了「减少动态效果」时不做动画，直接卸载。
  useEffect(() => {
    if (present) return undefined
    setOpen(false)
    setPhase('idle')
    setFailure(undefined)
    if (modelSwitchMotionOff()) {
      setShown(false)
      return undefined
    }
    const timer = setTimeout(() => setShown(false), MODEL_SWITCH_MS)
    return () => { clearTimeout(timer) }
  }, [present])
  // 换了模型就是新的一对：上一对的红字和说明不带过来。红字按这一对的键记，渲染时再核一次，换对的那一帧也不会闪。
  useEffect(() => { setFailure(undefined); setNotice(null) }, [pair])
  // 说明显示约 4 秒后收起。
  useEffect(() => {
    if (notice === null) return undefined
    const timer = setTimeout(() => setNotice(null), MODEL_SWITCH_SHORT_NOTICE_MS)
    return () => { clearTimeout(timer) }
  }, [notice])

  if (!shown) return null

  const busy = phase !== 'idle'
  const nextName = modelSwitchCatalogName(catalog, next)
  const lastName = modelSwitchCatalogName(catalog, lastUsed)

  const onCompact = async () => {
    if (busy) return
    setPhase('compacting')
    setFailure(undefined)
    // 按下之前最近一次 compaction/end：之后只认比它新的结束事件，免得把上一次留下的错误当这次的原因。
    const source = modelSwitchEventSource(app, sessionId)
    const before = modelSwitchCompactionEnd(source)
    const answer = await modelSwitchRunCompact(app.ctx.remote.commands.execute, sessionId)
    if (answer.ok) {
      // 记下这一对：抽屉收回；换到别的模型算新的一对，照常出现。
      if (pair !== null) dismissed.add(pair)
      setPhase('idle')
      bump(count => count + 1)
      return
    }
    // 命令跑过了才等这次的 compaction/end；宿主拒绝、宿主不认识 /compact 时没有事件可等。
    const seen = answer.ran ? await modelSwitchWaitCompactionEnd(source, before) : undefined
    setPhase('idle')
    if (modelSwitchCompactOutcome({ ran: answer.ran, error: seen?.error, reloadTokens }) === 'short') {
      // 这一对压缩不了：抽屉只显示一句说明，约 4 秒后收起；这一对之后不再出现。
      if (pair !== null) {
        dismissed.add(pair)
        setNotice(pair)
      }
      return
    }
    setFailure({ kind: 'compact', reason: answer.reason, pair })
  }

  const onRevert = async () => {
    if (busy || lastUsed === null) return
    setPhase('reverting')
    setFailure(undefined)
    let failed = false
    let reason
    try {
      const result = await app.ctx.remote.session.selectModel({
        sessionId,
        provider: lastUsed.provider,
        model: lastUsed.model,
        ...lastUsed.reasoningEffort === undefined ? {} : { reasoningEffort: lastUsed.reasoningEffort },
      })
      if (result !== null && typeof result === 'object' && result.ok !== true) {
        failed = true
        reason = modelSwitchRemoteReason(result)
      }
    } catch (error) {
      failed = true
      reason = modelSwitchErrorText(error)
    }
    setPhase('idle')
    // 成功时投影自己跟上（next 变成原来的模型），抽屉随之收回。
    if (failed) setFailure({ kind: 'revert', reason, pair })
  }

  const onNever = () => {
    if (busy) return
    modelSwitchHint.set(true)
  }

  return h('section', {
    className: 'dwb-msw-drawer', 'data-open': open ? '' : undefined,
    'data-testid': 'dwb-model-switch', 'aria-label': t('modelSwitch.label'),
  },
    h('div', { className: 'dwb-msw-grow' },
      h('div', { className: 'dwb-msw-clip' },
        h('div', { className: 'dwb-msw-body' },
          // 压缩不了：只显示这一句，没有正文和按钮。
          holding
            ? h('p', { className: 'dwb-msw-status', role: 'status' }, t('modelSwitch.compactableTooShort'))
            : h(Fragment, null,
              h('p', { className: 'dwb-msw-text' }, modelSwitchBodyText(t, { model: nextName, reloadTokens, lang: modelSwitchLang(app) })),
              phase === 'compacting'
                ? h('p', { className: 'dwb-msw-status', role: 'status' },
                  h('span', { className: 'dwb-msw-spin', 'aria-hidden': true }, h(ui.IconLoadingOutlineRegular, { size: 14 })),
                  t('modelSwitch.compacting'))
                : failure !== undefined && failure.pair === pair
                  ? h('p', { className: 'dwb-msw-status', 'data-tone': 'error', role: 'alert' },
                    modelSwitchFailureText(t, failure.kind, failure.reason))
                  : null,
              h('div', { className: 'dwb-msw-actions' },
                h(ui.Button, { variant: 'primary', size: 'sm', disabled: busy, onClick: onCompact }, t('modelSwitch.compact')),
                h(ui.Button, { variant: 'outline', size: 'sm', className: 'dwb-msw-swap', disabled: busy, onClick: onRevert },
                  t('modelSwitch.revert'), ' ', h('span', { className: 'dwb-msw-swap-model' }, lastName)),
                h(ui.Button, { variant: 'ghost', size: 'sm', disabled: busy, onClick: onNever }, t('modelSwitch.never'))))))),
    h('div', { className: 'dwb-msw-tail', 'aria-hidden': true }))
}

// ---------- dock 条目 ----------

/**
 * 走 dock 条目给的标准属性 useProjection 读投影。
 * @param {{app: object, sessionId: string, useProjection: (name: string) => unknown}} props 插槽属性加入口上下文。
 * @returns {unknown} React 节点。
 */
function ModelSwitchProjected({ app, sessionId, useProjection }) {
  const view = modelSwitchCachedView(useProjection('modelSelection'))
  // DSH 给下一条请求算的占用：换模型后要重新读入的量；和它现在的估算构成。
  const pressure = useProjection('contextPressure')
  const breakdown = useProjection('contextBreakdown')
  const reloadTokens = useModelSwitchReload(app, sessionId, pressure, breakdown)
  return h(ModelSwitchDrawer, { app, sessionId, view, reloadTokens })
}

/**
 * 条目没给 useProjection 时，照 dsh-muse 用过的办法从会话的 projections 读。
 * @param {{app: object, sessionId: string}} props 入口上下文和会话 id。
 * @returns {unknown} React 节点。
 */
function ModelSwitchBound({ app, sessionId }) {
  const face = useMemo(() => modelSwitchFace(app, sessionId, 'modelSelection'), [app, sessionId])
  const subscribe = useCallback((listener) => face?.subscribe?.(listener) ?? (() => {}), [face])
  const getSnapshot = useCallback(() => modelSwitchCachedView(face?.getSnapshot?.()), [face])
  const view = useSyncExternalStore(subscribe, getSnapshot)
  // 同一条路读 contextPressure（给下一条请求算的占用）和 contextBreakdown（它现在的估算构成）。
  const pressureFace = useMemo(() => modelSwitchFace(app, sessionId, 'contextPressure'), [app, sessionId])
  const subscribePressure = useCallback((listener) => pressureFace?.subscribe?.(listener) ?? (() => {}), [pressureFace])
  const getPressure = useCallback(() => pressureFace?.getSnapshot?.(), [pressureFace])
  const pressure = useSyncExternalStore(subscribePressure, getPressure)
  const breakdownFace = useMemo(() => modelSwitchFace(app, sessionId, 'contextBreakdown'), [app, sessionId])
  const subscribeBreakdown = useCallback((listener) => breakdownFace?.subscribe?.(listener) ?? (() => {}), [breakdownFace])
  const getBreakdown = useCallback(() => breakdownFace?.getSnapshot?.(), [breakdownFace])
  const breakdown = useSyncExternalStore(subscribeBreakdown, getBreakdown)
  const reloadTokens = useModelSwitchReload(app, sessionId, pressure, breakdown)
  return h(ModelSwitchDrawer, { app, sessionId, view, reloadTokens })
}

/**
 * dock 条目：优先用 useProjection，没有就退回从会话读。两条路各是一个组件，钩子不在组件里条件调用。
 * @param {object} props 插槽给的属性。
 * @returns {unknown} React 节点。
 */
function ModelSwitchDock(props) {
  const { app, sessionId, useProjection } = props
  return typeof useProjection === 'function'
    ? h(ModelSwitchProjected, { app, sessionId, useProjection })
    : h(ModelSwitchBound, { app, sessionId })
}

// ---------- 模型页的开关 ----------

/**
 * 模型页标题行右边的「切换模型时提示」开关。只有「切换模型提示」这一行开着时才显示；读写同一个 localStorage 键，
 * 点一下立刻生效，不进「保存」。
 * @param {{app: object}} props 模型页的入口上下文（app.features 是工作台的功能清单）。
 * @returns {unknown} React 节点；这一行没开时是 null。
 */
function ModelSwitchToggle({ app }) {
  const features = app.features
  const enabled = useSyncExternalStore(features?.subscribe ?? modelSwitchNoopSubscribe, () => features?.has('model-switch') === true)
  const hintOff = useSyncExternalStore(modelSwitchHint.subscribe, modelSwitchHint.getSnapshot)
  if (!enabled) return null
  const text = app.t('modelSwitchPrompt')
  // 看得见的文字加开关，包在一个 label 里：点文字也能切换；开关自己的名字（aria-label）也是这句话。
  return h('label', { className: 'dms-prompt' },
    h('span', { className: 'dms-prompt-text' }, text),
    h(ui.Switch, {
      checked: !hintOff,
      label: text,
      onChange: (next) => { modelSwitchHint.set(!next) },
    }))
}

// ---------- 挂载 ----------

/**
 * 挂「切换模型提示」这一行的界面：注册输入框上方的 dock 条目、挂样式、监听别的窗口改「不再提示」。
 * @param {{ctx: object}} app 工作台网页端的入口上下文。
 * @returns {() => void} 撤销函数。
 */
function applyModelSwitch(app) {
  const { ctx } = app
  modelSwitchConfig.load()
  const disposers = [
    ctx.slots.inject('conversation.input.dock', () => ctx.slots.register(
      { name: 'conversation.input.dock', id: 'dsh-workbench-model-switch', order: MODEL_SWITCH_ORDER, locale: '@miint-sunny/dsh-workbench' },
      (props) => h(ModelSwitchDock, { ...props, app }))),
    mountModuleStyle('dsh-workbench-model-switch', MODEL_SWITCH_CSS),
  ]
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', modelSwitchHintOnStorage)
    disposers.push(() => { window.removeEventListener('storage', modelSwitchHintOnStorage) })
  }
  return () => { for (const dispose of disposers.reverse()) dispose() }
}
