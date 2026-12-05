/**
 * 「插件正在忙」的登记（feat#270）：别的插件在一轮之外干活时（小鲸鱼发消息、重启 NapCat）调 `begin`，干完调它返回的
 * `release`。同一个使用方的几次 `begin` 合并成一个不挂会话的后台任务（`ctx.jobs.start` 不写 owner），任务名是使用方的
 * 名字，原因写进进度文字。DSH 桌面端的退出确认和更新重启检查都数运行中和正在停止的无主任务，所以登记期间两处都会先问。
 *
 * - `begin` 必须带 `ttlMs`；超过行配置 `maxTtlMs` 时按 `maxTtlMs` 算。到期自己释放，并写一条 Host 警告。
 * - 任务被停止（任务列表里的「停止」、模型的 `job_kill`）不算释放：使用方还有没到期的 `begin`，就马上开一个新任务。
 *   jobs 服务卸载（Host 停止）时不再开。结束和被停止的任务记录随即移除，任务列表里不留「已完成」「已终止」。
 * - 每个使用方在记号目录里有一个 `<使用方>.json`：名字、原因、最晚到什么时候、Host 的 pid 和进程启动时间。最后一个
 *   `begin` 释放或到期时删掉。App 外面的 `whale-quiet.sh` 读这个目录。
 * - 任务控制器只在本行自己 `ctx.jobs.start` 的那一下挂上，开完就卸。`start` 要有控制器服务这个 owner 才收任务，
 *   无主任务只认无作用域的控制器，而无作用域的控制器服务所有 owner；一直挂着，同一时刻没装 tool-jobs 的会话也能开
 *   后台任务。控制器只在开任务时检查，卸下不影响已开的任务。
 *
 * 本模块不 import 任何 @deepseek-ai 包；jobs 服务、时钟和定时器由调用方传入，`node --test` 直接可跑。
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** 任务种类，也是任务 id 的前缀（`busy-<16 位十六进制>`）；任务列表在名字下面显示它。 */
export const BUSY_JOB_KIND = 'busy'

/** 记号文件格式的版本；`whale-quiet.sh` 只认这一版。 */
export const BUSY_MARKER_VERSION = 1

/** 使用方 id：小写字母、数字和连字符，也是记号文件名。 */
const HOLDER = /^[a-z0-9][a-z0-9-]{0,62}$/

/** Node 单个定时器能等的最长毫秒数。 */
const MAX_TIMER_MS = 2_147_483_647

/** 行卸载时等一个任务结算的上限；本行的任务在 `done` 兑现后马上结算，这只防 jobs 服务已经不在。 */
const SETTLE_WAIT_MS = 2000

/** 几条原因之间的分隔。 */
const JOINER = { zh: '、', en: '; ' }

/**
 * 校验行配置。
 * @param {unknown} value cordis.yml 里这一行的 config；不写时为 undefined。
 * @returns {{ maxTtlMs: number, locale?: 'zh' | 'en' }} `maxTtlMs` 是一次 `begin` 最长保持多久（默认 30 分钟），
 *   `locale` 固定任务名和原因用哪种语言（不写时跟 DSH 的界面语言）。
 * @throws {Error} 有不认识的字段、数值越界或语言不是 zh、en 时。
 */
export function parseBusyConfig(value) {
  const config = value ?? {}
  for (const key of Object.keys(config)) {
    if (key !== 'maxTtlMs' && key !== 'locale') throw new Error(`dsh-workbench/busy: unknown field ${key}`)
  }
  const { maxTtlMs = 30 * 60_000, locale } = config
  if (!Number.isInteger(maxTtlMs) || maxTtlMs < 1000 || maxTtlMs > MAX_TIMER_MS) {
    throw new Error(`dsh-workbench/busy: maxTtlMs must be an integer between 1000 and ${MAX_TIMER_MS}`)
  }
  if (locale !== undefined && locale !== 'zh' && locale !== 'en') throw new Error('dsh-workbench/busy: locale must be zh or en')
  return locale === undefined ? { maxTtlMs } : { maxTtlMs, locale }
}

/**
 * 一个进程是否还活着，以及它的启动时间（`ps -o lstart=`，C 区域、UTC），用来认出被别的进程复用的 pid。
 * 只读启动时间，不读命令行。
 * @param {number} pid 进程号。
 * @param {typeof execFileSync} [run] 执行 ps 的函数；测试注入。
 * @returns {{ alive: boolean | undefined, startedAt?: string }} `alive` 为 undefined 表示查不了（沙箱不让发信号）；
 *   查不了启动时间（沙箱不让启动 ps）时没有 `startedAt`。
 */
export function processIdentity(pid, run = execFileSync) {
  if (!Number.isInteger(pid) || pid <= 0) return { alive: undefined }
  let alive
  try {
    process.kill(pid, 0)
    alive = true
  } catch (error) {
    if (error.code === 'ESRCH') return { alive: false }
    // EPERM：进程在，但不是这个用户的；照常查启动时间。
    alive = error.code === 'EPERM' ? true : undefined
  }
  try {
    const startedAt = run('/bin/ps', ['-p', String(pid), '-o', 'lstart='], {
      encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
    }).trim()
    return startedAt ? { alive: true, startedAt } : { alive: false }
  } catch {
    // ps 不能启动（沙箱）或这一刻进程刚退出：只按信号的结果回答。
    return { alive }
  }
}

/** 一行字：非空、不含换行。 */
const oneLine = text => typeof text === 'string' && text.trim() !== '' && !/[\r\n]/.test(text)

/**
 * 把使用方给的文字规范成中英两份。
 * @param {unknown} value 一行字（两种语言共用），或 `{ zh, en }`。
 * @param {string} what 出错时说是哪个参数。
 * @returns {{ zh: string, en: string }} 两种语言的文字。
 * @throws {TypeError} 不是一行字也不是两种语言都有的 `{ zh, en }` 时。
 */
function textPair(value, what) {
  if (oneLine(value)) return { zh: value, en: value }
  if (value !== null && typeof value === 'object' && oneLine(value.zh) && oneLine(value.en)) return { zh: value.zh, en: value.en }
  throw new TypeError(`dsh-workbench/busy: ${what} must be a one-line string or { zh, en }`)
}

/**
 * 读一份记号文件，判断它是否还算「忙」：没到期、写它的 Host 进程还在（pid 没被别的进程复用）。
 * @param {object} marker 记号文件的内容。
 * @param {{ now: number, identity: (pid: number) => { alive: boolean | undefined, startedAt?: string } }} env 当前时间和查进程的函数。
 * @returns {boolean} 还算忙时为 true。
 */
export function markerLive(marker, { now, identity }) {
  if (marker?.version !== BUSY_MARKER_VERSION) return false
  const expiresAt = Date.parse(marker.expiresAt)
  if (!Number.isFinite(expiresAt) || expiresAt <= now) return false
  const owner = identity(marker.pid)
  if (owner.alive === false) return false
  if (marker.processStartedAt !== undefined && owner.startedAt !== undefined) return marker.processStartedAt === owner.startedAt
  return true
}

/**
 * 建「插件正在忙」的登记处。
 * @param {object} options
 * @param {object} options.jobs DSH 的 jobs 服务（`start`、`remove`、`wait`）；事件由调用方订阅后交给 `onJobEvent`。
 * @param {string} options.dir 记号目录。
 * @param {number} options.maxTtlMs 一次 `begin` 最长保持多久。
 * @param {() => 'zh' | 'en'} options.locale 当前用哪种语言写任务名、原因和记号。
 * @param {() => (() => void)} options.attach 挂一个任务控制器，返回卸下它的函数；只在开任务的那一下调用。
 * @param {(message: string) => void} [options.warn] Host 警告。
 * @param {() => number} [options.now] 时钟（毫秒）。
 * @param {(fn: () => void, ms: number) => unknown} [options.setTimer] 到期定时器；默认不占住事件循环。
 * @param {(timer: unknown) => void} [options.clearTimer] 取消到期定时器。
 * @param {(pid: number) => { alive: boolean | undefined, startedAt?: string }} [options.identity] 查进程；测试注入。
 * @param {number} [options.pid] 本 Host 的进程号。
 * @returns {{ service: { begin: Function, list: Function }, onJobEvent: (event: object) => void, dispose: () => Promise<void> }}
 *   `service` 是提供给别的插件的 `workbenchBusy`；`onJobEvent` 接 jobs 事件；`dispose` 结束全部任务、删掉本 Host 的记号。
 */
export function createBusy({
  jobs, dir, maxTtlMs, locale, attach, warn = () => {}, now = Date.now,
  setTimer = (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); return timer },
  clearTimer = clearTimeout, identity = processIdentity, pid = process.pid,
}) {
  /** 使用方 id → `{ id, title, leases: Map<number, lease>, job, since, warned, marker }`。 */
  const holders = new Map()
  /** 本行开过、还没结算的任务 id → 它属于的使用方条目。 */
  const ours = new Map()
  let nextLease = 0, disposed = false, startedAt

  const pick = pair => pair[locale()]
  const reasonsOf = entry => [...new Set([...entry.leases.values()].map(lease => pick(lease.reason)))]
  const progressOf = entry => reasonsOf(entry).join(JOINER[locale()])

  function ownStartedAt() {
    startedAt ??= identity(pid).startedAt ?? null
    return startedAt ?? undefined
  }

  function markerFile(holder) {
    return join(dir, `${holder}.json`)
  }

  function writeMarker(entry) {
    const processStartedAt = ownStartedAt()
    const body = {
      version: BUSY_MARKER_VERSION,
      holder: entry.id,
      title: pick(entry.title),
      reasons: reasonsOf(entry),
      since: new Date(entry.since).toISOString(),
      expiresAt: new Date(Math.max(...[...entry.leases.values()].map(lease => lease.expiresAt))).toISOString(),
      pid,
      ...(processStartedAt === undefined ? {} : { processStartedAt }),
    }
    const text = JSON.stringify(body)
    if (text === entry.marker) return
    const file = markerFile(entry.id), temporary = `${file}.tmp-${pid}`
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      writeFileSync(temporary, text + '\n', { mode: 0o600 })
      renameSync(temporary, file)
      entry.marker = text
    } catch (error) {
      try {
        rmSync(temporary, { force: true })
      } catch {
        // 记号目录本身用不了（不是目录、没有权限）：临时文件也没写出来，没有可删的。
      }
      warn(`dsh-workbench/busy: could not write the marker for ${entry.id}: ${error.message}`)
    }
  }

  function removeMarker(holder) {
    try {
      unlinkSync(markerFile(holder))
    } catch (error) {
      if (error.code !== 'ENOENT') warn(`dsh-workbench/busy: could not remove the marker for ${holder}: ${error.message}`)
    }
  }

  /** 行装上时清掉过期的记号：本进程上一次装这一行留下的、到期的、写它的进程已经不在的。别的活着的 Host 写的留着。 */
  function sweepMarkers() {
    let names
    try {
      names = readdirSync(dir)
    } catch (error) {
      if (error.code !== 'ENOENT') warn(`dsh-workbench/busy: could not read ${dir}: ${error.message}`)
      return
    }
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      let marker
      try {
        marker = JSON.parse(readFileSync(join(dir, name), 'utf8'))
      } catch {
        // 读不出来的记号不是本行能写出来的（写入是先写临时文件再改名），当过期删掉。
        marker = undefined
      }
      const stale = marker === undefined || marker.pid === pid || !markerLive(marker, { now: now(), identity })
      if (!stale) continue
      try {
        unlinkSync(join(dir, name))
      } catch (error) {
        if (error.code !== 'ENOENT') warn(`dsh-workbench/busy: could not remove the stale marker ${name}: ${error.message}`)
      }
    }
  }

  function startJob(entry) {
    let resolveDone
    const done = new Promise(resolve => { resolveDone = resolve })
    const progress = progressOf(entry)
    const job = { id: undefined, handle: undefined, progress, finish: outcome => resolveDone(outcome) }
    const detach = attach()
    try {
      job.id = jobs.start({
        kind: BUSY_JOB_KIND,
        label: pick(entry.title),
        run(handle) {
          job.handle = handle
          handle.updateProgress(progress)
          // 任务列表的「停止」、模型的 job_kill 和 Host 停止都走这里：任务马上结算，要不要重开看结算的原因（onJobEvent）。
          return { cancel: () => resolveDone({ status: 'killed' }), done }
        },
      })
    } catch (error) {
      if (!entry.warned) warn(`dsh-workbench/busy: could not start the background job for ${entry.id}: ${error.message}`)
      entry.warned = true
      return
    } finally {
      detach()
    }
    entry.job = job
    ours.set(job.id, entry)
  }

  /** 让任务和记号跟上租约：没有租约了就结束任务、删记号；还有就保证有任务、更新进度和记号。 */
  function sync(entry) {
    if (entry.leases.size === 0) {
      entry.job?.finish({ status: 'completed' })
      entry.job = undefined
      removeMarker(entry.id)
      holders.delete(entry.id)
      return
    }
    if (entry.job === undefined) startJob(entry)
    else {
      const progress = progressOf(entry)
      if (progress !== entry.job.progress) {
        entry.job.progress = progress
        entry.job.handle.updateProgress(progress)
      }
    }
    writeMarker(entry)
  }

  function dropLease(entry, lease) {
    if (!entry.leases.delete(lease.id)) return
    clearTimer(lease.timer)
    sync(entry)
  }

  /**
   * 登记一次「正在忙」。
   * @param {{ holder: string, title: string | { zh: string, en: string }, reason: string | { zh: string, en: string }, ttlMs: number }} request
   *   `holder` 是使用方 id（小写字母、数字、连字符），同一个使用方的登记合并成一个任务；`title` 是任务名（使用方的名字），
   *   `reason` 是这一次在干什么，两者都可以给中英两份；`ttlMs` 是最长保持多久，必填。
   * @returns {() => void} 释放这一次登记；重复调用无效。
   * @throws {TypeError} 参数不对时。
   * @throws {Error} 这一行正在卸载时。
   */
  function begin(request) {
    if (disposed) throw new Error('dsh-workbench/busy: the row is unloading')
    const { holder, ttlMs } = request ?? {}
    if (typeof holder !== 'string' || !HOLDER.test(holder)) throw new TypeError('dsh-workbench/busy: holder must match /^[a-z0-9][a-z0-9-]{0,62}$/')
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) throw new TypeError('dsh-workbench/busy: ttlMs must be a positive integer')
    const title = textPair(request.title, 'title')
    const reason = textPair(request.reason, 'reason')
    const ttl = Math.min(ttlMs, maxTtlMs)
    let entry = holders.get(holder)
    if (entry === undefined) {
      entry = { id: holder, title, leases: new Map(), job: undefined, since: now(), warned: false, marker: undefined }
      holders.set(holder, entry)
    } else entry.title = title
    const lease = { id: ++nextLease, reason, expiresAt: now() + ttl, timer: undefined }
    const owner = entry
    lease.timer = setTimer(() => {
      if (!owner.leases.has(lease.id)) return
      warn(`dsh-workbench/busy: ${owner.id} (${pick(lease.reason)}) was still registered after ${ttl} ms; released`)
      dropLease(owner, lease)
    }, ttl)
    entry.leases.set(lease.id, lease)
    sync(entry)
    let released = false
    return () => {
      if (released || disposed) return
      released = true
      dropLease(owner, lease)
    }
  }

  /**
   * 现在登记着的使用方。
   * @returns {{ holder: string, title: string, reasons: string[], expiresAt: string, jobId?: string }[]} 每个使用方一项。
   */
  function list() {
    return [...holders.values()].map(entry => ({
      holder: entry.id,
      title: pick(entry.title),
      reasons: reasonsOf(entry),
      expiresAt: new Date(Math.max(...[...entry.leases.values()].map(lease => lease.expiresAt))).toISOString(),
      ...(entry.job === undefined ? {} : { jobId: entry.job.id }),
    }))
  }

  /**
   * 接 jobs 服务的事件（订阅所有 owner）。本行的任务结算后：结算原因不是 Host 停止、使用方还有没到期的登记，
   * 就马上开一个新任务；然后移除旧任务的记录。
   * @param {{ type: string, job?: { id: string }, cause?: string }} event jobs 事件。
   */
  function onJobEvent(event) {
    if (event.type !== 'settled') return
    const entry = ours.get(event.job.id)
    if (entry === undefined) return
    ours.delete(event.job.id)
    if (entry.job?.id === event.job.id) entry.job = undefined
    // Host 停止时 jobs 服务自己丢掉全部记录，不再开新任务。
    if (event.cause === 'teardown') return
    if (!disposed && holders.get(entry.id) === entry && entry.leases.size > 0 && entry.job === undefined) startJob(entry)
    const id = event.job.id
    // 等这次结算的事件发完再移除，别的订阅者先看到「结算」再看到「移除」。
    queueMicrotask(() => {
      try {
        jobs.remove(id)
      } catch {
        // 已经被移除：这一行卸载时自己移除，或 jobs 服务卸载时丢掉了全部记录。
      }
    })
  }

  /**
   * 卸载：结束全部任务并移除记录，删掉本 Host 写的记号。之后的 `begin` 抛错，之前的 `release` 无效。
   * @returns {Promise<void>} 任务都结算并移除（或等满 2 秒）后兑现。
   */
  async function dispose() {
    if (disposed) return
    disposed = true
    for (const entry of holders.values()) {
      for (const lease of entry.leases.values()) clearTimer(lease.timer)
      entry.leases.clear()
      entry.job?.finish({ status: 'completed' })
      entry.job = undefined
      removeMarker(entry.id)
    }
    holders.clear()
    const ids = [...ours.keys()]
    ours.clear()
    await Promise.allSettled(ids.map(async id => {
      await jobs.wait(id, SETTLE_WAIT_MS)
      jobs.remove(id)
    }))
  }

  sweepMarkers()
  return { service: { begin, list }, onJobEvent, dispose }
}
