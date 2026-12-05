/**
 * feat#270「插件正在忙」：登记、合并、释放、到期、停止后重新登记、记号文件、行的装卸。
 * jobs 服务用一个照 DSH 0.2.2-rc.5 dsh-jobs-local 写的替身：开任务时没有控制器就不收（这里只有无作用域的控制器，
 * 它服务所有 owner）；`list(caller)` 列无主任务和 caller 自己的；`done` 兑现后下一个微任务结算；
 * `kill` 先调生产者的 cancel、记为正在停止，结算原因是 kill；服务卸载时结算原因是 teardown；`remove` 只收已结算的。
 * 桌面端「有活」的判断照 dsh-desktop-host 的 hasDesktopActiveTasks：无主任务里有运行中或正在停止的。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BUSY_JOB_KIND, createBusy, markerLive, parseBusyConfig, processIdentity } from '../lib/busy-state.js'
import { apply, busyDir } from '../lib/busy.js'
import { enabledFeatures } from '../lib/features.js'
import { tempDirSync } from './helpers/temp-dir.mjs'

const MINUTE = 60_000
const WHALE = { holder: 'one-whale', title: { zh: '小鲸鱼', en: 'One Whale' } }
const SENDING = { zh: '正在发消息', en: 'Sending messages' }
const NAPCAT = { zh: '正在重启 NapCat', en: 'Restarting NapCat' }

/** dsh-jobs-local 的替身。 */
function fakeJobs({ limit = 10 } = {}) {
  const store = new Map(), listeners = new Set()
  let controllers = 0, serial = 0
  const terminal = status => status === 'completed' || status === 'killed' || status === 'failed'
  const view = job => ({ id: job.id, kind: job.kind, label: job.label, ...(job.owner === undefined ? {} : { owner: job.owner }), status: job.status, ...(job.progress === undefined ? {} : { progress: job.progress }), startedAt: 0, output: { total: 0, earliest: 0 } })
  const emit = event => { for (const listener of [...listeners]) listener(event) }
  function settle(job, outcome) {
    if (terminal(job.status)) return
    job.status = outcome.status
    job.progress = undefined
    const waiters = job.waiters.splice(0)
    for (const resolve of waiters) resolve()
    emit({ type: 'settled', job: view(job), cause: job.cause ?? 'producer', awaited: waiters.length > 0 })
  }
  const jobs = {
    starts: [],
    attaches: 0,
    start(spec) {
      if (controllers === 0) throw Object.assign(new Error('background jobs unavailable: no job controller serves this agent'), { code: 'JOB_CONTROLLER_UNAVAILABLE' })
      const active = [...store.values()].filter(job => job.owner === spec.owner && !terminal(job.status)).length
      if (active >= limit) throw Object.assign(new Error(`background job limit reached for this owner (limit: ${limit})`), { code: 'JOB_LIMIT_REACHED' })
      const id = `${spec.kind}-${String(++serial).padStart(16, '0')}`
      const job = { id, kind: spec.kind, label: spec.label, owner: spec.owner, status: 'running', progress: undefined, cause: undefined, waiters: [], committed: false }
      const hooks = spec.run({ id, append() {}, updateProgress(line) {
        if (terminal(job.status)) return
        job.progress = line
        if (job.committed) emit({ type: 'progress', job: view(job) })
      } })
      job.cancel = hooks.cancel
      job.committed = true
      store.set(id, job)
      jobs.starts.push(id)
      emit({ type: 'registered', job: view(job) })
      void hooks.done.then(outcome => settle(job, outcome))
      return id
    },
    list: caller => [...store.values()].filter(job => job.owner === undefined || job.owner === caller).map(view),
    get(id) {
      const job = store.get(id)
      if (job === undefined) throw new Error(`unknown job ${id}`)
      return view(job)
    },
    kill(id, caller, reason) {
      const job = store.get(id)
      if (job === undefined) throw new Error(`unknown job ${id}`)
      if (terminal(job.status)) return 'already-finished'
      job.cancel(reason)
      job.status = 'stopping'
      job.cause = 'kill'
      emit({ type: 'stopping', job: view(job) })
      return 'requested'
    },
    async wait(id, timeoutMs) {
      const job = store.get(id)
      if (job === undefined) throw new Error(`unknown job ${id}`)
      if (!terminal(job.status)) await new Promise(resolve => { job.waiters.push(resolve); setTimeout(resolve, timeoutMs).unref() })
      return view(job)
    },
    remove(id) {
      const job = store.get(id)
      if (job === undefined) throw new Error(`unknown job ${id}`)
      if (!terminal(job.status)) throw new Error(`job ${id} is still ${job.status}`)
      store.delete(id)
      emit({ type: 'removed', job: view(job) })
    },
    attachController() {
      jobs.attaches += 1
      controllers += 1
      let attached = true
      return () => { if (attached) { attached = false; controllers -= 1 } }
    },
    get controllers() { return controllers },
    events: { subscribe(filter, listener) { listeners.add(listener); return () => listeners.delete(listener) } },
    /** 服务卸载：取消全部活着的任务（原因 teardown），等结算，丢掉全部记录。 */
    async disposeAll() {
      const live = [...store.values()].filter(job => !terminal(job.status))
      for (const job of live) {
        job.cause = 'teardown'
        job.cancel('jobs service disposed')
        job.status = 'stopping'
        emit({ type: 'stopping', job: view(job) })
      }
      await new Promise(resolve => setTimeout(resolve, 0))
      for (const job of [...store.values()]) { store.delete(job.id); emit({ type: 'removed', job: view(job) }) }
    },
  }
  return jobs
}

/** dsh-desktop-host 的 hasDesktopActiveTasks 里数任务的那一半（这里没有智能体）。 */
const desktopActive = jobs => jobs.list(undefined).some(job => job.status === 'running' || job.status === 'stopping')

/** 等结算和移除这些微任务、定时器都跑完。 */
const settleAll = () => new Promise(resolve => setTimeout(resolve, 0))

function rig({ locale = 'zh', maxTtlMs = 30 * MINUTE, limit, identity = () => ({ alive: true, startedAt: 'Tue Dec  1 04:00:00 2026' }), dir } = {}) {
  const jobs = fakeJobs({ limit })
  const timers = new Set(), warnings = []
  let clock = Date.parse('2026-12-01T04:00:00Z')
  const markers = dir ?? tempDirSync('dwb-busy-')
  const busy = createBusy({
    jobs, dir: markers, maxTtlMs, locale: () => locale, pid: 4242, identity,
    attach: () => jobs.attachController('dsh-workbench/busy'),
    warn: message => warnings.push(message),
    now: () => clock,
    setTimer(fn, ms) { const timer = { fn, at: clock + ms }; timers.add(timer); return timer },
    clearTimer(timer) { timers.delete(timer) },
  })
  jobs.events.subscribe({ owners: 'all' }, busy.onJobEvent)
  return {
    jobs, busy, warnings, dir: markers,
    /** 时钟往前走，到点的定时器按时间先后触发。 */
    advance(ms) {
      clock += ms
      for (const timer of [...timers].sort((a, b) => a.at - b.at)) {
        if (timer.at > clock) continue
        timers.delete(timer)
        timer.fn()
      }
    },
    marker(holder = WHALE.holder) {
      const file = join(markers, `${holder}.json`)
      return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined
    },
  }
}

test('登记：一个无主的后台任务，任务名是使用方的名字、进度是原因，桌面端的退出和更新检查都数到它', async () => {
  const r = rig()
  assert.equal(r.jobs.controllers, 0, '没人登记时不挂控制器')
  const release = r.busy.service.begin({ ...WHALE, reason: SENDING, ttlMs: 5 * MINUTE })
  const [job] = r.jobs.list()
  assert.equal(job.kind, BUSY_JOB_KIND)
  assert.match(job.id, /^busy-/)
  assert.equal(job.label, '小鲸鱼')
  assert.equal(job.progress, '正在发消息')
  assert.equal(job.status, 'running')
  assert.equal(desktopActive(r.jobs), true)
  assert.equal(job.owner, undefined, '不挂会话')
  assert.equal(r.jobs.attaches, 1)
  assert.equal(r.jobs.controllers, 0, '控制器只在开任务的那一下挂着')
  assert.deepEqual(r.busy.service.list(), [{ holder: 'one-whale', title: '小鲸鱼', reasons: ['正在发消息'], expiresAt: '2026-12-01T04:05:00.000Z', jobId: job.id }])
  release()
  await settleAll()
})

test('登记期间不替别的会话开门：没装 tool-jobs 的会话照样开不了后台任务（无作用域的控制器服务所有 owner）', async () => {
  const r = rig()
  const release = r.busy.service.begin({ ...WHALE, reason: SENDING, ttlMs: 5 * MINUTE })
  assert.throws(() => r.jobs.start({ kind: 'pty-send', label: 'echo', owner: 'session-x', run: () => ({ cancel() {}, done: new Promise(() => {}) }) }), { code: 'JOB_CONTROLLER_UNAVAILABLE' })
  // 被停止后重开时也一样：只在开的那一下挂控制器。
  r.jobs.kill(r.jobs.list()[0].id, undefined, 'cancelled by the user')
  await settleAll()
  assert.equal(r.jobs.attaches, 2)
  assert.equal(r.jobs.controllers, 0)
  release()
  await settleAll()
})

test('合并：同一个使用方的几次登记是一个任务，原因都写进进度；释放一部分只改进度', async () => {
  const r = rig()
  const sending = r.busy.service.begin({ ...WHALE, reason: SENDING, ttlMs: 5 * MINUTE })
  const napcat = r.busy.service.begin({ ...WHALE, reason: NAPCAT, ttlMs: 3 * MINUTE })
  const again = r.busy.service.begin({ ...WHALE, reason: SENDING, ttlMs: MINUTE })
  assert.equal(r.jobs.list().length, 1)
  assert.equal(r.jobs.list()[0].progress, '正在发消息、正在重启 NapCat', '同一个原因只写一次')
  const other = r.busy.service.begin({ holder: 'media-look', title: 'media look', reason: { zh: '正在清理缓存', en: 'Cleaning the cache' }, ttlMs: MINUTE })
  assert.equal(r.jobs.list().length, 2, '别的使用方另起一个任务')
  sending()
  again()
  assert.equal(r.jobs.list().length, 2)
  assert.equal(r.jobs.list()[0].progress, '正在重启 NapCat')
  assert.deepEqual(r.marker().reasons, ['正在重启 NapCat'])
  assert.equal(r.marker().expiresAt, '2026-12-01T04:03:00.000Z', '记号写最晚的到期时间')
  napcat()
  other()
  await settleAll()
  assert.deepEqual(r.jobs.list(), [])
})

test('释放：最后一次登记释放后任务结束、记录移除、记号删掉；重复释放无效', async () => {
  const r = rig()
  const release = r.busy.service.begin({ ...WHALE, reason: SENDING, ttlMs: 5 * MINUTE })
  assert.ok(existsSync(join(r.dir, 'one-whale.json')))
  release()
  release()
  assert.equal(r.marker(), undefined)
  await settleAll()
  assert.deepEqual(r.jobs.list(), [], '任务列表里不留「已完成」')
  assert.equal(desktopActive(r.jobs), false)
  assert.equal(r.jobs.controllers, 0)
  assert.deepEqual(r.busy.service.list(), [])
  assert.deepEqual(r.warnings, [])
})

test('到期：到点自己释放并写一条警告；超过 maxTtlMs 的按 maxTtlMs 算', async () => {
  const r = rig({ maxTtlMs: 10 * MINUTE })
  r.busy.service.begin({ ...WHALE, reason: SENDING, ttlMs: 60 * MINUTE })
  assert.equal(r.marker().expiresAt, '2026-12-01T04:10:00.000Z')
  r.advance(10 * MINUTE - 1)
  assert.equal(desktopActive(r.jobs), true)
  r.advance(1)
  assert.equal(r.marker(), undefined)
  await settleAll()
  assert.deepEqual(r.jobs.list(), [])
  assert.equal(r.warnings.length, 1)
  assert.match(r.warnings[0], /one-whale \(正在发消息\) was still registered after 600000 ms; released/)
})

test('点停止：活还没干完、也没到期，马上开一个新任务，旧记录移除；中间桌面端的检查一直看得到', async () => {
  const r = rig()
  const seen = []
  r.jobs.events.subscribe({ owners: 'all' }, () => seen.push(desktopActive(r.jobs)))
  const release = r.busy.service.begin({ ...WHALE, reason: SENDING, ttlMs: 5 * MINUTE })
  const first = r.jobs.list()[0].id
  assert.equal(r.jobs.kill(first, undefined, 'cancelled by the user'), 'requested')
  await settleAll()
  const [replacement] = r.jobs.list()
  assert.notEqual(replacement.id, first)
  assert.equal(replacement.status, 'running')
  assert.equal(replacement.label, '小鲸鱼')
  assert.equal(replacement.progress, '正在发消息')
  assert.equal(r.jobs.list().length, 1, '被停止的那条记录已移除')
  assert.ok(seen.every(Boolean), '从停止到新任务登记，每个事件之后都有活着的任务')
  assert.ok(r.marker() !== undefined, '记号不受影响')
  // 模型的 job_kill 一样处理，可以连着停几次。
  r.jobs.kill(replacement.id, undefined, undefined)
  await settleAll()
  assert.equal(r.jobs.list().length, 1)
  assert.notEqual(r.jobs.list()[0].id, replacement.id)
  release()
  await settleAll()
  assert.deepEqual(r.jobs.list(), [])
})

test('点停止：已经释放或到期以后停止，不再重开', async () => {
  const r = rig()
  const release = r.busy.service.begin({ ...WHALE, reason: SENDING, ttlMs: 5 * MINUTE })
  const id = r.jobs.list()[0].id
  r.jobs.kill(id, undefined, 'cancelled by the user')
  release()
  await settleAll()
  assert.deepEqual(r.jobs.list(), [])
  assert.equal(r.jobs.starts.length, 1)
})

test('停止后、结算前又登记：等旧任务结算再开新任务，不会同时有两个', async () => {
  const r = rig()
  const first = r.busy.service.begin({ ...WHALE, reason: SENDING, ttlMs: 5 * MINUTE })
  r.jobs.kill(r.jobs.list()[0].id, undefined, 'cancelled by the user')
  const second = r.busy.service.begin({ ...WHALE, reason: NAPCAT, ttlMs: 5 * MINUTE })
  assert.equal(r.jobs.starts.length, 1)
  await settleAll()
  assert.equal(r.jobs.starts.length, 2)
  assert.equal(r.jobs.list()[0].progress, '正在发消息、正在重启 NapCat')
  first()
  second()
  await settleAll()
})

test('Host 停止（jobs 服务卸载）时不再重开任务', async () => {
  const r = rig()
  r.busy.service.begin({ ...WHALE, reason: SENDING, ttlMs: 5 * MINUTE })
  await r.jobs.disposeAll()
  await settleAll()
  assert.deepEqual(r.jobs.list(), [])
  assert.equal(r.jobs.starts.length, 1)
})

test('行卸载：任务结束并移除、本 Host 的记号删掉；之后的登记抛错，旧的释放无效', async () => {
  const r = rig()
  const release = r.busy.service.begin({ ...WHALE, reason: SENDING, ttlMs: 5 * MINUTE })
  r.busy.service.begin({ holder: 'media-look', title: 'media look', reason: '正在清理缓存', ttlMs: MINUTE })
  await r.busy.dispose()
  assert.deepEqual(r.jobs.list(), [])
  assert.deepEqual(readdirSync(r.dir), [])
  assert.equal(r.jobs.controllers, 0)
  assert.throws(() => r.busy.service.begin({ ...WHALE, reason: SENDING, ttlMs: MINUTE }), /unloading/)
  assert.doesNotThrow(release)
  r.advance(10 * MINUTE)
  assert.deepEqual(r.warnings, [])
})

test('记号文件：谁、为什么、到期时间、Host 的 pid 和启动时间，只有本人能读', async () => {
  const r = rig()
  const release = r.busy.service.begin({ ...WHALE, reason: SENDING, ttlMs: 5 * MINUTE })
  assert.deepEqual(r.marker(), {
    version: 1, holder: 'one-whale', title: '小鲸鱼', reasons: ['正在发消息'],
    since: '2026-12-01T04:00:00.000Z', expiresAt: '2026-12-01T04:05:00.000Z',
    pid: 4242, processStartedAt: 'Tue Dec  1 04:00:00 2026',
  })
  assert.equal(statSync(join(r.dir, 'one-whale.json')).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(r.dir), ['one-whale.json'], '没有留下临时文件')
  release()
  await settleAll()
})

test('记号文件：查不到进程启动时间（沙箱不让启动 ps）时不写这一项', async () => {
  const r = rig({ identity: () => ({ alive: undefined }) })
  const release = r.busy.service.begin({ ...WHALE, reason: SENDING, ttlMs: MINUTE })
  assert.equal('processStartedAt' in r.marker(), false)
  release()
  await settleAll()
})

test('记号写不进去（目录被占成了文件）：写一条警告，任务照开，不留临时文件', async () => {
  const parent = tempDirSync('dwb-busy-blocked-')
  const blocked = join(parent, 'busy')
  writeFileSync(blocked, 'not a directory')
  const r = rig({ dir: blocked })
  const release = r.busy.service.begin({ ...WHALE, reason: SENDING, ttlMs: MINUTE })
  assert.equal(desktopActive(r.jobs), true)
  // 装上时读不了目录一条，写记号一条。
  assert.equal(r.warnings.length, 2)
  assert.match(r.warnings[0], /could not read .*busy: ENOTDIR/)
  assert.match(r.warnings[1], /could not write the marker for one-whale/)
  assert.deepEqual(readdirSync(parent), ['busy'])
  release()
  await settleAll()
})

test('装上时清掉过期的记号：到期的、进程不在的、pid 被复用的、本进程上次留下的；别的活着的 Host 写的留着', () => {
  const dir = tempDirSync('dwb-busy-sweep-')
  const marker = (holder, fields) => writeFileSync(join(dir, `${holder}.json`), JSON.stringify({
    version: 1, holder, title: holder, reasons: ['x'], since: '2026-12-01T03:00:00.000Z', expiresAt: '2026-12-01T05:00:00.000Z', ...fields,
  }))
  marker('expired', { pid: 100, expiresAt: '2026-12-01T03:59:59.000Z' })
  marker('dead', { pid: 101 })
  marker('reused', { pid: 102, processStartedAt: 'old' })
  marker('mine', { pid: 4242 })
  marker('live', { pid: 103, processStartedAt: 'Tue Dec  1 03:00:00 2026' })
  marker('unstamped', { pid: 104 })
  writeFileSync(join(dir, 'broken.json'), '{')
  writeFileSync(join(dir, 'notes.txt'), 'not a marker')
  const identity = pid => ({ 100: { alive: true }, 101: { alive: false }, 102: { alive: true, startedAt: 'new' }, 103: { alive: true, startedAt: 'Tue Dec  1 03:00:00 2026' }, 104: { alive: undefined } })[pid] ?? { alive: true }
  rig({ dir, identity })
  assert.deepEqual(readdirSync(dir).sort(), ['live.json', 'notes.txt', 'unstamped.json'])
})

test('markerLive 和 whale-quiet.sh 用同一个判断：没到期、进程还在、启动时间对得上', () => {
  const now = Date.parse('2026-12-01T04:00:00Z')
  const marker = { version: 1, expiresAt: '2026-12-01T04:01:00.000Z', pid: 7, processStartedAt: 'a' }
  assert.equal(markerLive(marker, { now, identity: () => ({ alive: true, startedAt: 'a' }) }), true)
  assert.equal(markerLive(marker, { now, identity: () => ({ alive: true, startedAt: 'b' }) }), false)
  assert.equal(markerLive(marker, { now, identity: () => ({ alive: true }) }), true, '查不到启动时间时只看进程在不在')
  assert.equal(markerLive(marker, { now, identity: () => ({ alive: false }) }), false)
  assert.equal(markerLive({ ...marker, expiresAt: '2026-12-01T04:00:00.000Z' }, { now, identity: () => ({ alive: true, startedAt: 'a' }) }), false)
  assert.equal(markerLive({ ...marker, version: 2 }, { now, identity: () => ({ alive: true, startedAt: 'a' }) }), false)
})

test('processIdentity：活着的进程带 ps 给的启动时间，ps 起不来时只说活着；退出了的是 false，pid 不合法时查不了', () => {
  const own = processIdentity(process.pid, () => 'Tue Dec  1 04:00:00 2026\n')
  assert.deepEqual(own, { alive: true, startedAt: 'Tue Dec  1 04:00:00 2026' })
  assert.deepEqual(processIdentity(process.pid, () => { throw new Error('sandbox') }), { alive: true })
  const exited = spawnSync(process.execPath, ['-e', ''])
  assert.deepEqual(processIdentity(exited.pid, assert.fail), { alive: false })
  assert.deepEqual(processIdentity(0), { alive: undefined })
})

test('英文界面：任务名、原因和分隔符都用英文', async () => {
  const r = rig({ locale: 'en' })
  const a = r.busy.service.begin({ ...WHALE, reason: SENDING, ttlMs: MINUTE })
  const b = r.busy.service.begin({ ...WHALE, reason: NAPCAT, ttlMs: MINUTE })
  assert.equal(r.jobs.list()[0].label, 'One Whale')
  assert.equal(r.jobs.list()[0].progress, 'Sending messages; Restarting NapCat')
  assert.deepEqual(r.marker().reasons, ['Sending messages', 'Restarting NapCat'])
  a()
  b()
  await settleAll()
})

test('任务开不起来（无主任务满了）：写一次警告，记号照写，下次变化时再试', async () => {
  const r = rig({ limit: 0 })
  const a = r.busy.service.begin({ ...WHALE, reason: SENDING, ttlMs: MINUTE })
  const b = r.busy.service.begin({ ...WHALE, reason: NAPCAT, ttlMs: MINUTE })
  assert.deepEqual(r.jobs.list(), [])
  assert.equal(r.warnings.length, 1)
  assert.match(r.warnings[0], /could not start the background job for one-whale: background job limit reached/)
  assert.deepEqual(r.marker().reasons, ['正在发消息', '正在重启 NapCat'])
  a()
  b()
  await settleAll()
})

test('参数：使用方 id、ttlMs 必填且合法，任务名和原因是一行字或中英两份', () => {
  const r = rig()
  const ok = { ...WHALE, reason: SENDING, ttlMs: MINUTE }
  for (const holder of [undefined, '', 'One-Whale', '-whale', 'a/b', 'x'.repeat(64)]) assert.throws(() => r.busy.service.begin({ ...ok, holder }), TypeError, String(holder))
  for (const ttlMs of [undefined, 0, -1, 1.5, '60000', Infinity]) assert.throws(() => r.busy.service.begin({ ...ok, ttlMs }), TypeError, String(ttlMs))
  for (const reason of [undefined, '', '  ', '两行\n字', { zh: '只有中文' }, { zh: '', en: 'x' }]) assert.throws(() => r.busy.service.begin({ ...ok, reason }), TypeError)
  assert.throws(() => r.busy.service.begin({ ...ok, title: null }), TypeError)
  assert.throws(() => r.busy.service.begin(), TypeError)
  assert.deepEqual(r.jobs.list(), [], '参数不对时什么都不登记')
})

test('行配置：默认 30 分钟，可以改上限和固定语言；越界、多余的字段、别的语言都在装上时报错', () => {
  assert.deepEqual(parseBusyConfig(undefined), { maxTtlMs: 1_800_000 })
  assert.deepEqual(parseBusyConfig({ maxTtlMs: 60_000, locale: 'en' }), { maxTtlMs: 60_000, locale: 'en' })
  for (const value of [{ maxTtlMs: 999 }, { maxTtlMs: 2_147_483_648 }, { maxTtlMs: 1.5 }, { locale: 'ja' }, { ttl: 1 }]) assert.throws(() => parseBusyConfig(value), Error, JSON.stringify(value))
})

test('行装卸：报到功能清单，有 jobs 服务才提供 workbenchBusy，卸载时撤掉服务、结束任务', async () => {
  const jobs = fakeJobs(), effects = [], provided = new Map(), warnings = []
  const scope = {
    jobs,
    logger: { warn: message => warnings.push(message) },
    get: () => undefined,
    effect(fn) { effects.push(fn()) },
    provide(name, value) { provided.set(name, value); effects.push(() => provided.delete(name)) },
  }
  const dsh = tempDirSync('dwb-busy-home-')
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dsh
  try {
    const ctx = { effect(fn) { effects.push(fn()) }, inject(names, callback) { assert.deepEqual(names, ['jobs']); callback(scope) } }
    apply(ctx, { locale: 'zh' })
    assert.ok(enabledFeatures().some(feature => feature.id === 'busy' && feature.title === '插件正在忙'))
    const release = provided.get('workbenchBusy').begin({ ...WHALE, reason: SENDING, ttlMs: MINUTE })
    assert.equal(jobs.list()[0].label, '小鲸鱼')
    assert.ok(existsSync(join(busyDir(), 'one-whale.json')))
    assert.equal(busyDir(), join(dsh, 'dsh-workbench', 'busy'))
    for (const dispose of effects.splice(0).reverse()) await dispose?.()
    assert.equal(provided.size, 0)
    assert.deepEqual(jobs.list(), [])
    assert.deepEqual(readdirSync(busyDir()), [])
    assert.ok(!enabledFeatures().some(feature => feature.id === 'busy'))
    assert.doesNotThrow(release)
    assert.deepEqual(warnings, [])
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
})
