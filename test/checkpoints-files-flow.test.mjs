/**
 * 检查点 files 种类的整条链路（lib/checkpoints.js）：不在 git 里的目录 turn/start 记 files
 * 种类，fs/*-intent 在提供方改文件之前捕获（先 await next()，intent 原样交回），preview 列出
 * 会变的文件（notes 带 nongit），restore 写回，undo 撤销；git 仓库里的会话不走 files 种类；
 * 工作目录外的路径不记；超过 maxFileMB 的文件记 oversized、预览标 skip。写回之后核对出错时
 * 回答写明改了哪些（fix#253），之后再恢复、直接撤销都按路径合成（fix#254）；这次要写的文件存不下
 * 现在的内容时整次不恢复。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile, symlink, lstat, chmod } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCheckpointsService } from '../lib/checkpoints.js'
import { createCheckpointsStore } from '../lib/checkpoints-store.js'
import { writeCheckpointsConfig } from '../lib/checkpoints-state.js'
import { createLocalSubprocess, runGit } from './checkpoints-spawn.mjs'

/**
 * 搭一套 files 种类的场景：临时目录 work/ 不在任何 git 仓库里（tmpdir 下）。
 * @returns 情景：service、store、目录。
 */
async function filesScenario() {
  const work = mkdtempSync(join(tmpdir(), 'dwb-filesflow-'))
  const cwd = join(work, 'workspace')
  await mkdir(cwd, { recursive: true })
  const home = join(work, 'dsh-home')
  const dataRoot = join(home, 'dsh-workbench', 'checkpoints')
  writeCheckpointsConfig(join(home, 'dsh-workbench'), { keepDays: 14, maxStoreMB: 2048, skipPresets: [], waitSeconds: 5, maxFileMB: 1 })
  const service = createCheckpointsService({
    subprocess: createLocalSubprocess({ home: join(work, 'git-home') }),
    // 假的 fs 服务：文件工具的目标在测试里直接用 { path } 表示。
    fs: { processPath: target => target.path },
    agents: { get: () => undefined },
    dataRoot,
    configDir: join(home, 'dsh-workbench'),
    logger: { warn: () => {}, info: () => {} },
  })
  return { work, cwd, home, dataRoot, service, store: createCheckpointsStore(dataRoot) }
}

test('W-003: restore and undo never capture an external symlink target', async t => {
  const scene = await filesScenario()
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const file = join(scene.cwd, 'plan.md'), external = join(scene.work, 'private.txt')
  await writeFile(file, 'old\n')
  await writeFile(external, 'private fixture\n')
  const exec = await startTurn(scene.service, 's1', 1, scene.cwd)
  await toolWrites(scene.service, exec, file, 'new\n')
  await rm(file)
  await symlink(external, file)
  const preview = await (await scene.service.preview('s1', 1)).json()
  assert(preview.files.some(row => row.path === 'plan.md' && row.reason === 'unsafe-path'))
  await scene.service.restore('s1', 1)
  await scene.service.undo('s1')
  assert((await lstat(file)).isSymbolicLink())
  assert.equal(await readFile(external, 'utf8'), 'private fixture\n')
})

/** 起一轮并等检查点存完（工具执行前的那一步）。 */
async function startTurn(service, sessionId, turn, cwd) {
  service.onSessionEvent({ id: sessionId, header: { cwd } }, { type: 'turn/start', seq: turn * 10, data: { turn } })
  const exec = { agent: { session: { id: sessionId } } }
  await service.onPreExecute(exec, () => 'allow')
  return exec
}

/**
 * 模拟文件工具改一个文件：fs 钩子先跑（捕获），钩子放行后才真的改，和提供方的顺序一样。
 * @returns {Promise<*>} 钩子交回的 intent。
 */
async function toolWrites(service, exec, path, text, event = 'write') {
  let nextCalls = 0
  const intent = await service.onFsIntent({ path }, exec, async () => {
    nextCalls += 1
    return { version: 7, event }
  })
  assert.equal(nextCalls, 1, 'next 只调一次')
  if (text === null) await rm(path, { force: true })
  else await writeFile(path, text)
  return intent
}

const post = (service, method, body) => service[method](body.sessionId, body.turn)

test('files 种类：存 → 文件工具改 → preview → restore → undo，intent 原样交回', async () => {
  const scene = await filesScenario()
  try {
    await writeFile(join(scene.cwd, 'plan.md'), '一\n二\n')
    const exec1 = await startTurn(scene.service, 's1', 1, scene.cwd)
    // meta 是 files 种类，第 1 轮有一条空捕获的记录。
    const meta = JSON.parse(await readFile(join(scene.dataRoot, 's1', 'meta.json'), 'utf8'))
    assert.equal(meta.kind, 'files')
    let listed = await (await scene.service.list('s1')).json()
    assert.deepEqual(listed.entries.map(entry => [entry.turn, entry.kind]), [[1, 'files']])

    // 第 1 轮：改 plan.md、新建 notes.md；intent 原样交回。
    const intent = await toolWrites(scene.service, exec1, join(scene.cwd, 'plan.md'), '一\n改\n')
    assert.deepEqual(intent, { version: 7, event: 'write' })
    await toolWrites(scene.service, exec1, join(scene.cwd, 'notes.md'), '新文件\n')
    // 同一轮再改 plan.md 不重复捕获（记的是第一次改之前的内容）。
    await toolWrites(scene.service, exec1, join(scene.cwd, 'plan.md'), '一\n再改\n')
    const entries = await scene.store.readEntries('s1')
    assert.deepEqual(Object.keys(entries[0].captures).sort(), ['notes.md', 'plan.md'])
    assert.equal(entries[0].captures['notes.md'].kind, 'absent')

    // 第 2 轮：删 plan.md。
    const exec2 = await startTurn(scene.service, 's1', 2, scene.cwd)
    await toolWrites(scene.service, exec2, join(scene.cwd, 'plan.md'), null, 'delete')

    // preview 第 1 轮：plan.md 写回（现在不存在），notes.md 删除。
    const preview = await (await post(scene.service, 'preview', { sessionId: 's1', turn: 1 })).json()
    assert.equal(preview.ok, true)
    assert.equal(preview.kind, 'files')
    assert.equal(preview.cwdInside, true)
    assert.deepEqual(preview.notes, ['nongit'])
    assert.deepEqual(preview.files.map(file => [file.path, file.action]), [['notes.md', 'delete'], ['plan.md', 'restore']])
    assert.equal(preview.total, 2)
    assert.equal(preview.truncated, false)

    // restore 第 1 轮：回到第 1 轮开始前。
    const restored = await (await post(scene.service, 'restore', { sessionId: 's1', turn: 1 })).json()
    assert.equal(restored.ok, true)
    assert.equal(restored.restored, 2)
    assert.deepEqual(restored.skipped, [])
    assert.equal(await readFile(join(scene.cwd, 'plan.md'), 'utf8'), '一\n二\n')
    assert.equal(existsSync(join(scene.cwd, 'notes.md')), false)
    listed = await (await scene.service.list('s1')).json()
    assert.equal(listed.undo.turn, 1)

    // undo：回到恢复前（plan.md 不存在、notes.md 在）。
    const undone = await (await post(scene.service, 'undo', { sessionId: 's1' })).json()
    assert.equal(undone.ok, true)
    assert.equal(existsSync(join(scene.cwd, 'plan.md')), false)
    assert.equal(await readFile(join(scene.cwd, 'notes.md'), 'utf8'), '新文件\n')
    // 撤销成功后撤销点清掉。
    listed = await (await scene.service.list('s1')).json()
    assert.equal(listed.undo, null)
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('files 种类：超过 maxFileMB 的文件记 oversized，预览标 skip、恢复跳过', async () => {
  const scene = await filesScenario()
  try {
    await writeFile(join(scene.cwd, 'logo.png'), Buffer.alloc(1024 * 1024 + 10, 1))
    const exec = await startTurn(scene.service, 's1', 1, scene.cwd)
    await toolWrites(scene.service, exec, join(scene.cwd, 'logo.png'), 'small now')
    const entries = await scene.store.readEntries('s1')
    assert.deepEqual(entries[0].captures['logo.png'], { kind: 'oversized' })
    const preview = await (await post(scene.service, 'preview', { sessionId: 's1', turn: 1 })).json()
    assert.deepEqual(preview.files, [{ path: 'logo.png', action: 'skip', added: 0, deleted: 0, binary: false, reason: 'oversized' }])
    const restored = await (await post(scene.service, 'restore', { sessionId: 's1', turn: 1 })).json()
    assert.equal(restored.restored, 0)
    assert.deepEqual(restored.skipped, [{ path: 'logo.png', reason: 'oversized' }])
    assert.equal(await readFile(join(scene.cwd, 'logo.png'), 'utf8'), 'small now')
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('files 种类：工作目录外的路径不记；没登记的 exec 不捕获', async () => {
  const scene = await filesScenario()
  try {
    const exec = await startTurn(scene.service, 's1', 1, scene.cwd)
    const outside = join(scene.work, 'outside.txt')
    await toolWrites(scene.service, exec, outside, '工作目录外\n')
    // 没经过 tools/pre-execute 的 actor：钩子照样交回 intent，什么都不记。
    const intent = await scene.service.onFsIntent({ path: join(scene.cwd, 'x.txt') }, { agent: {} }, async () => 'intent')
    assert.equal(intent, 'intent')
    const entries = await scene.store.readEntries('s1')
    assert.deepEqual(entries[0].captures, {})
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('files 种类：git 仓库里的会话不走 files 种类，fs 钩子不捕获', async () => {
  const scene = await filesScenario()
  try {
    const repo = join(scene.work, 'repo')
    const made = await runGit(scene.work, ['init', repo])
    assert.equal(made.exitCode, 0, made.stderr)
    await writeFile(join(repo, 'a.txt'), 'a\n')
    const exec = await startTurn(scene.service, 'g1', 1, repo)
    await toolWrites(scene.service, exec, join(repo, 'a.txt'), 'changed\n')
    const entries = await scene.store.readEntries('g1')
    assert.deepEqual(entries.map(entry => entry.kind), ['git'])
    assert.equal(existsSync(join(scene.dataRoot, 'g1', 'captures')), false)
    const meta = JSON.parse(await readFile(join(scene.dataRoot, 'g1', 'meta.json'), 'utf8'))
    assert.equal(meta.kind, 'git')
    // 预览走 git 种类：没有 nongit 说明。
    const preview = await (await post(scene.service, 'preview', { sessionId: 'g1', turn: 1 })).json()
    assert.equal(preview.kind, 'git')
    assert.deepEqual(preview.notes, [])
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('files 种类：processPath 对非本地目标抛错时，钩子照样交回 intent（第 40 件阶段三）', async () => {
  const scene = await filesScenario()
  try {
    // fs 服务对非本地目标（比如远程会话的 fs）解析不了进程路径，会抛。
    const throwing = {
      processPath: target => {
        if (target.remote === true) throw new Error('no local path for remote target')
        return target.path
      },
    }
    scene.service.dispose()
    const service = createCheckpointsService({
      subprocess: createLocalSubprocess({ home: join(scene.work, 'git-home') }),
      fs: throwing,
      agents: { get: () => undefined },
      dataRoot: scene.dataRoot,
      configDir: join(scene.work, 'dsh-home', 'dsh-workbench'),
      logger: { warn: () => {}, info: () => {} },
    })
    const exec = await startTurn(service, 's1', 1, scene.cwd)
    const intent = await service.onFsIntent({ remote: true }, exec, async () => ({ version: 3 }))
    assert.deepEqual(intent, { version: 3 }, 'intent 原样交回，钩子不抛')
    const entries = await scene.store.readEntries('s1')
    assert.deepEqual(entries[entries.length - 1].captures, {}, '抛错的路径什么都不记')
  } finally {
    await rm(scene.work, { recursive: true, force: true })
  }
})

test('files 种类：没有可用的 git 时也记 files 种类', async () => {
  const work = mkdtempSync(join(tmpdir(), 'dwb-filesflow-'))
  try {
    const cwd = join(work, 'workspace')
    await mkdir(cwd, { recursive: true })
    const home = join(work, 'dsh-home')
    writeCheckpointsConfig(join(home, 'dsh-workbench'), { keepDays: 14, maxStoreMB: 2048, skipPresets: [], waitSeconds: 5, maxFileMB: 1 })
    const service = createCheckpointsService({
      // 找不到 git：resolveExecutable 抛错。
      subprocess: { resolveExecutable: async () => { throw new Error('git not found') }, spawn: () => { throw new Error('unused') } },
      fs: { processPath: target => target.path },
      agents: { get: () => undefined },
      dataRoot: join(home, 'dsh-workbench', 'checkpoints'),
      configDir: join(home, 'dsh-workbench'),
      logger: { warn: () => {}, info: () => {} },
    })
    await writeFile(join(cwd, 'a.txt'), '原来\n')
    const exec = await startTurn(service, 's1', 1, cwd)
    await toolWrites(service, exec, join(cwd, 'a.txt'), '改了\n')
    const restored = await (await service.restore('s1', 1)).json()
    assert.equal(restored.ok, true)
    assert.equal(await readFile(join(cwd, 'a.txt'), 'utf8'), '原来\n')
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})


for (const partial of [false, true]) {
  test(`TW-001 files undo preserves its target after ${partial ? 'partial' : 'total'} write failure and can retry`, { skip: process.getuid?.() === 0 }, async t => {
    const scene = await filesScenario()
    const blocked = join(scene.cwd, 'blocked')
    await mkdir(blocked)
    t.after(async () => { await chmod(blocked, 0o755); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
    const paths = [join(blocked, 'b.txt'), ...(partial ? [join(scene.cwd, 'a.txt')] : [])]
    for (const path of paths) await writeFile(path, 'checkpoint\n')
    const exec = await startTurn(scene.service, 's1', 1, scene.cwd)
    for (const path of paths) await toolWrites(scene.service, exec, path, 'before restore\n')
    assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
    const target = await scene.store.readRestore('s1')
    await chmod(blocked, 0o555)
    const failed = await scene.service.undo('s1')
    assert.equal(failed.status, 500)
    const body = await failed.json()
    assert.equal(body.ok, false)
    assert.equal(body.restored, partial ? 1 : 0)
    assert.deepEqual(body.skipped.map(x => x.path), ['blocked/b.txt'])
    assert.deepEqual((await scene.store.readRestore('s1')).captures, target.captures)
    await chmod(blocked, 0o755)
    const retried = await scene.service.undo('s1')
    assert.equal(retried.status, 200)
    for (const path of paths) assert.equal(await readFile(path, 'utf8'), 'before restore\n')
    assert.equal(await scene.store.readRestore('s1'), undefined)
  })
}

// ---- fix#253：写回之后核对时读文件出错，回答照实写改了哪些 ----

/** 捕获记录里一个路径的权限位改成只有写（写回之后读不回来，核对时 open 报 EACCES）。 */
const writeOnly = (captures, path) => ({ ...captures, [path]: { ...captures[path], mode: 0o200 } })

test('fix#253 files 种类：恢复写回之后核对出错，回答写明改了哪些，撤销点照常能用', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await filesScenario()
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const a = join(scene.cwd, 'a.txt'), locked = join(scene.cwd, 'locked.txt')
  await writeFile(a, 'a 原来\n')
  await writeFile(locked, 'locked 原来\n')
  const exec = await startTurn(scene.service, 's1', 1, scene.cwd)
  await toolWrites(scene.service, exec, a, 'a 后来\n')
  await toolWrites(scene.service, exec, locked, 'locked 后来\n')
  // 同一轮再追加一条增量（读时同路径以后一条为准）：locked.txt 的权限位只有写。
  const [entry] = await scene.store.readEntries('s1')
  await scene.store.appendEntry('s1', { ...entry, captures: writeOnly(entry.captures, 'locked.txt') })
  const response = await scene.service.restore('s1', 1)
  assert.equal(response.status, 500)
  const body = await response.json()
  assert.equal(body.reason, 'failed')
  assert.equal(body.operation, 'restore')
  assert.deepEqual(body.changed, ['a.txt', 'locked.txt'])
  assert.match(body.detail, /EACCES/)
  assert.equal(await readFile(a, 'utf8'), 'a 原来\n')
  // 撤销点在动文件之前就落盘了：放开 locked.txt 的权限后，撤销回到恢复之前。
  await chmod(locked, 0o644)
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readFile(a, 'utf8'), 'a 后来\n')
  assert.equal(await readFile(locked, 'utf8'), 'locked 后来\n')
})

test('fix#253 files 种类：撤销写回之后核对出错，回答写明改了哪些；读不出的路径在撤销点记 unknown、不核它，排除后重试撤销', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await filesScenario()
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const a = join(scene.cwd, 'a.txt'), locked = join(scene.cwd, 'locked.txt')
  await writeFile(a, 'a 原来\n')
  await writeFile(locked, 'locked 原来\n')
  const exec = await startTurn(scene.service, 's1', 1, scene.cwd)
  await toolWrites(scene.service, exec, a, 'a 后来\n')
  await toolWrites(scene.service, exec, locked, 'locked 后来\n')
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  const point = await scene.store.readRestore('s1')
  await scene.store.writeRestore('s1', { ...point, captures: writeOnly(point.captures, 'locked.txt') })
  const failed = await scene.service.undo('s1')
  assert.equal(failed.status, 500)
  const body = await failed.json()
  assert.equal(body.operation, 'undo')
  assert.deepEqual(body.changed, ['a.txt', 'locked.txt'])
  assert.match(body.detail, /EACCES/)
  assert.equal(await readFile(a, 'utf8'), 'a 后来\n')
  // 撤销点留着；locked.txt 读不了，只有它记 unknown，a.txt 照常记撤销之后的样子（fix#254 第二轮第 5 条）。
  const kept = await scene.store.readRestore('s1')
  assert.deepEqual(kept.captures, writeOnly(point.captures, 'locked.txt'))
  assert.deepEqual(kept.afterCaptures['locked.txt'], { kind: 'unknown' })
  assert.equal(kept.afterCaptures['a.txt'].sha1, point.captures['a.txt'].sha1)
  // 排除障碍（记录里的权限位改回真实值、放开文件权限）后重试：不答 undo-stale，撤销做完。
  await scene.store.writeRestore('s1', { ...kept, captures: point.captures })
  await chmod(locked, 0o644)
  const retried = await scene.service.undo('s1')
  assert.equal(retried.status, 200)
  assert.equal(await readFile(locked, 'utf8'), 'locked 后来\n')
  assert.equal(await scene.store.readRestore('s1'), undefined)
})

// ---- fix#254：恢复写回中途出错后再恢复，沿用第一次存的撤销点 ----

test('fix#254 files 种类：恢复中途失败后重试，撤销点沿用第一次恢复之前的（只给没记过的路径补存），撤销回到那时', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await filesScenario()
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const a = join(scene.cwd, 'a.txt'), locked = join(scene.cwd, 'locked.txt')
  await writeFile(a, 'a 原来\n')
  await writeFile(locked, 'locked 原来\n')
  const exec = await startTurn(scene.service, 's1', 1, scene.cwd)
  await toolWrites(scene.service, exec, a, 'a 后来\n')
  await toolWrites(scene.service, exec, locked, 'locked 后来\n')
  // 记录里 locked.txt 的权限位只有写：每次写回之后核对都读不回来，恢复中途失败。
  const [entry] = await scene.store.readEntries('s1')
  await scene.store.appendEntry('s1', { ...entry, captures: writeOnly(entry.captures, 'locked.txt') })
  assert.equal((await scene.service.restore('s1', 1)).status, 500)
  const first = await scene.store.readRestore('s1')
  // 重试：a.txt 已经写回，这次只剩 locked.txt 要改；撤销点照旧记着两个文件恢复之前的样子。
  await chmod(locked, 0o644)
  assert.equal((await scene.service.restore('s1', 1)).status, 500)
  assert.deepEqual((await scene.store.readRestore('s1')).captures, first.captures)
  await chmod(locked, 0o644)
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readFile(a, 'utf8'), 'a 后来\n')
  assert.equal(await readFile(locked, 'utf8'), 'locked 后来\n')
})

test('fix#254 files 种类：恢复中途失败后改恢复另一轮，撤销点照样沿用（连这次不碰的路径），撤销回到第一次恢复之前', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await filesScenario()
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const a = join(scene.cwd, 'a.txt'), locked = join(scene.cwd, 'locked.txt')
  await writeFile(a, 'a0\n')
  await writeFile(locked, 'L0\n')
  const exec1 = await startTurn(scene.service, 's1', 1, scene.cwd)
  await toolWrites(scene.service, exec1, a, 'a1\n')
  await toolWrites(scene.service, exec1, locked, 'L1\n')
  const exec2 = await startTurn(scene.service, 's1', 2, scene.cwd)
  await toolWrites(scene.service, exec2, a, 'a2\n')
  // 第 1 轮的记录里 locked.txt 的权限位只有写：回到第 1 轮开始前时写回之后核对出错。
  const [entry1] = await scene.store.readEntries('s1')
  await scene.store.appendEntry('s1', { ...entry1, captures: writeOnly(entry1.captures, 'locked.txt') })
  assert.equal((await scene.service.restore('s1', 1)).status, 500)
  assert.equal(await readFile(a, 'utf8'), 'a0\n')
  await chmod(locked, 0o644)
  // 改回到第 2 轮开始前：只改 a.txt；撤销点仍是第一次恢复之前的 a.txt 和 locked.txt。
  assert.equal((await (await scene.service.restore('s1', 2)).json()).ok, true)
  assert.equal(await readFile(a, 'utf8'), 'a1\n')
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readFile(a, 'utf8'), 'a2\n')
  assert.equal(await readFile(locked, 'utf8'), 'L1\n')
})

// ---- fix#254 返工：按路径合成撤销点，出错之后的改动撤销后还在 ----

test('fix#254 files 种类：恢复第 1 轮中途失败后手改了文件，改恢复第 2 轮再撤销，手改都在（F1）', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await filesScenario()
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const a = join(scene.cwd, 'a.txt'), c = join(scene.cwd, 'c.txt'), locked = join(scene.cwd, 'locked.txt')
  await writeFile(a, 'a0\n')
  await writeFile(c, 'c0\n')
  await writeFile(locked, 'L0\n')
  const exec1 = await startTurn(scene.service, 's1', 1, scene.cwd)
  await toolWrites(scene.service, exec1, a, 'a1\n')
  await toolWrites(scene.service, exec1, locked, 'L1\n')
  const exec2 = await startTurn(scene.service, 's1', 2, scene.cwd)
  await toolWrites(scene.service, exec2, c, 'c2\n')
  const [entry1] = await scene.store.readEntries('s1')
  await scene.store.appendEntry('s1', { ...entry1, captures: writeOnly(entry1.captures, 'locked.txt') })
  assert.equal((await scene.service.restore('s1', 1)).status, 500)
  // 出错之后手改 a.txt、c.txt（没开新的一轮）。
  await writeFile(a, 'a 手改\n')
  await writeFile(c, 'c 手改\n')
  await chmod(locked, 0o644)
  assert.equal((await (await scene.service.restore('s1', 2)).json()).ok, true)
  assert.equal(await readFile(c, 'utf8'), 'c0\n')
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readFile(a, 'utf8'), 'a 手改\n')
  assert.equal(await readFile(c, 'utf8'), 'c 手改\n')
  assert.equal(await readFile(locked, 'utf8'), 'L1\n')
})

test('fix#254 范围根不同时不沿用：files 种类在一个目录里恢复中途失败，换到另一个目录的轮次恢复照常存现在的状态', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await filesScenario()
  t.after(async () => { await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const other = join(scene.work, 'other')
  await mkdir(other)
  const a = join(scene.cwd, 'a.txt'), locked = join(scene.cwd, 'locked.txt'), x = join(other, 'x.txt')
  await writeFile(a, 'a0\n')
  await writeFile(locked, 'L0\n')
  const exec1 = await startTurn(scene.service, 's1', 1, scene.cwd)
  await toolWrites(scene.service, exec1, a, 'a1\n')
  await toolWrites(scene.service, exec1, locked, 'L1\n')
  const [entry1] = await scene.store.readEntries('s1')
  await scene.store.appendEntry('s1', { ...entry1, captures: writeOnly(entry1.captures, 'locked.txt') })
  assert.equal((await scene.service.restore('s1', 1)).status, 500)
  await chmod(locked, 0o644)
  // 第 2 轮换了工作目录，新建 x.txt。
  const exec2 = await startTurn(scene.service, 's1', 2, other)
  await toolWrites(scene.service, exec2, x, 'x\n')
  assert.equal((await (await scene.service.restore('s1', 2)).json()).ok, true)
  assert.equal(existsSync(x), false)
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readFile(x, 'utf8'), 'x\n')
  assert.deepEqual(await readdir(other), ['x.txt'], '另一个目录里没有多出第 1 轮的文件')
})

// ---- fix#253 返工：写回做完之后的记账出错不算失败 ----

test('fix#253 返工 files 种类：撤销全部写回、只是清撤销点出错时，照实答成功', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await filesScenario()
  const sessionDir = join(scene.dataRoot, 's1')
  t.after(async () => { await chmod(sessionDir, 0o755); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  const a = join(scene.cwd, 'a.txt')
  await writeFile(a, 'a0\n')
  const exec = await startTurn(scene.service, 's1', 1, scene.cwd)
  await toolWrites(scene.service, exec, a, 'a1\n')
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  // 会话目录只读：撤销写回照常，最后删 restore.json 报 EACCES。
  await chmod(sessionDir, 0o555)
  const undone = await scene.service.undo('s1')
  await chmod(sessionDir, 0o755)
  assert.equal(undone.status, 200)
  assert.deepEqual(await undone.json(), { ok: true, restored: 1, skipped: [] })
  assert.equal(await readFile(a, 'utf8'), 'a1\n')
})

test('fix#253 返工 files 种类：写回全部做完、只是记恢复后的状态时有路径读不了，答成功并带 afterIncomplete，读不了的标成 unknown，撤销不核它', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await filesScenario()
  const a = join(scene.cwd, 'a.txt'), c = join(scene.cwd, 'c.txt'), locked = join(scene.cwd, 'locked.txt')
  t.after(async () => { await chmod(a, 0o644); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await writeFile(a, 'a0\n')
  await writeFile(c, 'c0\n')
  await writeFile(locked, 'L0\n')
  const exec1 = await startTurn(scene.service, 's1', 1, scene.cwd)
  await toolWrites(scene.service, exec1, a, 'a1\n')
  await toolWrites(scene.service, exec1, locked, 'L1\n')
  const exec2 = await startTurn(scene.service, 's1', 2, scene.cwd)
  await toolWrites(scene.service, exec2, c, 'c2\n')
  const [entry1] = await scene.store.readEntries('s1')
  await scene.store.appendEntry('s1', { ...entry1, captures: writeOnly(entry1.captures, 'locked.txt') })
  assert.equal((await scene.service.restore('s1', 1)).status, 500)
  await chmod(locked, 0o644)
  await writeFile(c, 'c 手改\n')
  // 上一个撤销点里这次不碰的 a.txt 读不了。
  await chmod(a, 0o000)
  const response = await scene.service.restore('s1', 2)
  await chmod(a, 0o644)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true, restored: 1, skipped: [], afterIncomplete: true })
  const point = await scene.store.readRestore('s1')
  assert.deepEqual(point.afterCaptures['a.txt'], { kind: 'unknown' })
  assert.equal(point.interrupted, undefined, '恢复做完了，撤销点不再标没做完')
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readFile(a, 'utf8'), 'a1\n')
  assert.equal(await readFile(c, 'utf8'), 'c 手改\n')
  assert.equal(await readFile(locked, 'utf8'), 'L1\n')
})

// ---- fix#254 第二轮：直接撤销没做完的恢复、副本存不下、读不了的路径、这次不碰的变过的路径 ----

/**
 * files 场景里第 turn 轮的记录把 path 的权限位改成只有写（再恢复到这一轮之前时写回之后核对读不回来，恢复中途失败）；
 * 返回改回真实权限位的函数（再追加一条原来的增量）。
 */
async function lockInRecord(scene, turn, path) {
  const entry = (await scene.store.readEntries('s1')).find(item => item.turn === turn)
  await scene.store.appendEntry('s1', { ...entry, captures: writeOnly(entry.captures, path) })
  return () => scene.store.appendEntry('s1', entry)
}

test('fix#254 第二轮 files 种类：恢复中途失败后不重试，手改了文件再直接撤销，手改还在（H2）', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await filesScenario()
  const a = join(scene.cwd, 'a.txt'), locked = join(scene.cwd, 'locked.txt')
  t.after(async () => { await chmod(locked, 0o644); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await writeFile(a, 'a0\n')
  await writeFile(locked, 'L0\n')
  const exec = await startTurn(scene.service, 's1', 1, scene.cwd)
  await toolWrites(scene.service, exec, a, 'a1\n')
  await toolWrites(scene.service, exec, locked, 'L1\n')
  await lockInRecord(scene, 1, 'locked.txt')
  assert.equal((await scene.service.restore('s1', 1)).status, 500)
  assert.equal(await readFile(a, 'utf8'), 'a0\n')
  await writeFile(a, 'a 手改\n')
  await chmod(locked, 0o644)
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readFile(a, 'utf8'), 'a 手改\n')
  assert.equal(await readFile(locked, 'utf8'), 'L1\n')
})

test('fix#254 第二轮 files 种类：这次要写的文件副本存不下时拒绝恢复，一个文件都不碰，撤销点不变；放开之后恢复、撤销照常（FC2）', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await filesScenario()
  const capturesDir = join(scene.dataRoot, 's1', 'captures')
  const d = join(scene.cwd, 'd.txt'), a = join(scene.cwd, 'a.txt'), locked = join(scene.cwd, 'locked.txt')
  t.after(async () => { await chmod(capturesDir, 0o755); await chmod(locked, 0o644); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await writeFile(d, 'd0\n')
  await writeFile(a, 'a0\n')
  await writeFile(locked, 'L0\n')
  const exec1 = await startTurn(scene.service, 's1', 1, scene.cwd)
  await toolWrites(scene.service, exec1, d, 'd1\n')
  const exec2 = await startTurn(scene.service, 's1', 2, scene.cwd)
  await toolWrites(scene.service, exec2, a, 'a2\n')
  await toolWrites(scene.service, exec2, locked, 'L2\n')
  const unlock = await lockInRecord(scene, 2, 'locked.txt')
  assert.equal((await scene.service.restore('s1', 2)).status, 500)
  await unlock()
  await chmod(locked, 0o644)
  const interrupted = await scene.store.readRestore('s1')
  // captures/ 写不进（代替磁盘满）：恢复第 1 轮要写 d.txt，存不下它现在的内容。
  await chmod(capturesDir, 0o555)
  // 服务抛出原始报错（路由按 failed 答，带 detail），没有写回中途失败的 operation。
  await assert.rejects(scene.service.restore('s1', 1), /EACCES/)
  await chmod(capturesDir, 0o755)
  assert.equal(await readFile(d, 'utf8'), 'd1\n')
  assert.deepEqual(await scene.store.readRestore('s1'), interrupted, '撤销点不变')
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  assert.equal(await readFile(d, 'utf8'), 'd0\n')
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readFile(d, 'utf8'), 'd1\n')
  assert.equal(await readFile(a, 'utf8'), 'a2\n')
  assert.equal(await readFile(locked, 'utf8'), 'L2\n')
})

test('fix#254 第二轮 files 种类：出错之后手改的文件重试时副本存不下，拒绝恢复，手改不丢（FC1b）', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await filesScenario()
  const capturesDir = join(scene.dataRoot, 's1', 'captures')
  const a = join(scene.cwd, 'a.txt'), c = join(scene.cwd, 'c.txt'), locked = join(scene.cwd, 'locked.txt')
  t.after(async () => { await chmod(capturesDir, 0o755); await chmod(locked, 0o644); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await writeFile(a, 'a0\n')
  await writeFile(c, 'c0\n')
  await writeFile(locked, 'L0\n')
  const exec = await startTurn(scene.service, 's1', 1, scene.cwd)
  await toolWrites(scene.service, exec, a, 'a1\n')
  await toolWrites(scene.service, exec, c, 'c1\n')
  await toolWrites(scene.service, exec, locked, 'L1\n')
  const unlock = await lockInRecord(scene, 1, 'locked.txt')
  assert.equal((await scene.service.restore('s1', 1)).status, 500)
  await unlock()
  await chmod(locked, 0o644)
  await writeFile(c, 'c 手改\n')
  await chmod(capturesDir, 0o555)
  await assert.rejects(scene.service.restore('s1', 1), /EACCES/)
  await chmod(capturesDir, 0o755)
  assert.equal(await readFile(c, 'utf8'), 'c 手改\n')
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  assert.equal(await readFile(c, 'utf8'), 'c0\n')
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readFile(c, 'utf8'), 'c 手改\n')
  assert.equal(await readFile(a, 'utf8'), 'a1\n')
  assert.equal(await readFile(locked, 'utf8'), 'L1\n')
})

test('fix#254 第二轮 files 种类：撤销中途失败时只有读不了的路径记 unknown，之后手改的文件在再恢复、撤销之后还在（FUR）', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await filesScenario()
  const a = join(scene.cwd, 'a.txt'), locked = join(scene.cwd, 'locked.txt')
  t.after(async () => { await chmod(locked, 0o644); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await writeFile(a, 'a0\n')
  await writeFile(locked, 'L0\n')
  const exec = await startTurn(scene.service, 's1', 1, scene.cwd)
  await toolWrites(scene.service, exec, a, 'a1\n')
  await toolWrites(scene.service, exec, locked, 'L1\n')
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  // 撤销点里 locked.txt 的权限位只有写：撤销写回之后核对读不回来，撤销中途失败。
  const point = await scene.store.readRestore('s1')
  await scene.store.writeRestore('s1', { ...point, captures: writeOnly(point.captures, 'locked.txt') })
  assert.equal((await scene.service.undo('s1')).status, 500)
  const kept = await scene.store.readRestore('s1')
  assert.equal(kept.interrupted, 'undo')
  assert.deepEqual(kept.afterCaptures['locked.txt'], { kind: 'unknown' })
  assert.equal(kept.afterCaptures['a.txt'].sha1, point.captures['a.txt'].sha1)
  // 排除障碍（记录里的权限位改回真实值、放开文件权限），之后手改 a.txt。
  await scene.store.writeRestore('s1', { ...kept, captures: point.captures })
  await chmod(locked, 0o644)
  await writeFile(a, 'a 手改\n')
  assert.equal((await (await scene.service.restore('s1', 1)).json()).ok, true)
  assert.equal(await readFile(a, 'utf8'), 'a0\n')
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readFile(a, 'utf8'), 'a 手改\n')
  assert.equal(await readFile(locked, 'utf8'), 'L1\n')
})

test('fix#254 第二轮 files 种类：恢复中途失败后这次不碰的文件长到超过上限，不进撤销点，撤销照常做完、不碰它（OV1）', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await filesScenario()
  const a = join(scene.cwd, 'a.txt'), c = join(scene.cwd, 'c.txt'), locked = join(scene.cwd, 'locked.txt')
  t.after(async () => { await chmod(locked, 0o644); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await writeFile(a, 'a0\n')
  await writeFile(c, 'c0\n')
  await writeFile(locked, 'L0\n')
  const exec1 = await startTurn(scene.service, 's1', 1, scene.cwd)
  await toolWrites(scene.service, exec1, a, 'a1\n')
  await toolWrites(scene.service, exec1, c, 'c1\n')
  await toolWrites(scene.service, exec1, locked, 'L1\n')
  const exec2 = await startTurn(scene.service, 's1', 2, scene.cwd)
  await toolWrites(scene.service, exec2, a, 'a2\n')
  const unlock = await lockInRecord(scene, 1, 'locked.txt')
  assert.equal((await scene.service.restore('s1', 1)).status, 500)
  await unlock()
  await chmod(locked, 0o644)
  // c.txt 长到 2 MiB，超过 maxFileMB（1 MB）；恢复第 2 轮只改 a.txt。
  const big = Buffer.alloc(2 * 1024 * 1024, 0x61)
  await writeFile(c, big)
  assert.equal((await (await scene.service.restore('s1', 2)).json()).ok, true)
  assert.equal(await readFile(a, 'utf8'), 'a1\n')
  assert.equal(Object.hasOwn((await scene.store.readRestore('s1')).captures, 'c.txt'), false)
  assert.deepEqual(await (await scene.service.undo('s1')).json(), { ok: true, restored: 2, skipped: [] })
  assert.equal(await readFile(a, 'utf8'), 'a2\n')
  assert.equal(await readFile(locked, 'utf8'), 'L1\n')
  assert.deepEqual(await readFile(c), big)
})

test('fix#254 第二轮 files 种类：直接撤销没做完的恢复时撤销又中途失败，重试仍不动出错之后改过的文件（H2 的重试）', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await filesScenario()
  const a = join(scene.cwd, 'a.txt'), locked = join(scene.cwd, 'locked.txt')
  t.after(async () => { await chmod(locked, 0o644); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await writeFile(a, 'a0\n')
  await writeFile(locked, 'L0\n')
  const exec = await startTurn(scene.service, 's1', 1, scene.cwd)
  await toolWrites(scene.service, exec, a, 'a1\n')
  await toolWrites(scene.service, exec, locked, 'L1\n')
  await lockInRecord(scene, 1, 'locked.txt')
  assert.equal((await scene.service.restore('s1', 1)).status, 500)
  await writeFile(a, 'a 手改\n')
  await chmod(locked, 0o644)
  // 撤销点里 locked.txt 的权限位改成只有写：撤销写回之后核对读不回来，撤销中途失败。
  const point = await scene.store.readRestore('s1')
  await scene.store.writeRestore('s1', { ...point, captures: writeOnly(point.captures, 'locked.txt') })
  assert.equal((await scene.service.undo('s1')).status, 500)
  const kept = await scene.store.readRestore('s1')
  assert.deepEqual(Object.keys(kept.captures), ['locked.txt'], '撤销点换成这次真正要写的：手改的 a.txt 不在里面')
  await scene.store.writeRestore('s1', { ...kept, captures: { 'locked.txt': point.captures['locked.txt'] } })
  await chmod(locked, 0o644)
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readFile(a, 'utf8'), 'a 手改\n')
  assert.equal(await readFile(locked, 'utf8'), 'L1\n')
})

test('fix#254 第二轮 files 种类：出错时读不了的文件之后被改了内容，直接撤销不覆盖它（按动手之前、计划做完的状态判断）', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await filesScenario()
  const a = join(scene.cwd, 'a.txt'), locked = join(scene.cwd, 'locked.txt')
  t.after(async () => { await chmod(locked, 0o644); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await writeFile(a, 'a0\n')
  await writeFile(locked, 'L0\n')
  const exec = await startTurn(scene.service, 's1', 1, scene.cwd)
  await toolWrites(scene.service, exec, a, 'a1\n')
  await toolWrites(scene.service, exec, locked, 'L1\n')
  await lockInRecord(scene, 1, 'locked.txt')
  assert.equal((await scene.service.restore('s1', 1)).status, 500)
  assert.deepEqual((await scene.store.readRestore('s1')).partialCaptures['locked.txt'], { kind: 'unknown' })
  // 放开之后改了 locked.txt 的内容：既不是动手之前的 L1，也不是计划写的 L0。
  await chmod(locked, 0o644)
  await writeFile(locked, 'L 手改\n')
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readFile(locked, 'utf8'), 'L 手改\n')
  assert.equal(await readFile(a, 'utf8'), 'a1\n')
})

test('fix#254 第二轮 files 种类：第二次恢复没写成的文件、出错后的状态也没记下（进程被杀）时，按动手之前的状态认，撤销回到第一次恢复之前', { skip: process.getuid?.() === 0 }, async t => {
  const scene = await filesScenario()
  const sub = join(scene.cwd, 'sub'), a = join(sub, 'a.txt'), x = join(scene.cwd, 'x.txt'), locked = join(scene.cwd, 'locked.txt')
  t.after(async () => { await chmod(sub, 0o755); await chmod(x, 0o644); await chmod(locked, 0o644); await scene.service.dispose(); await rm(scene.work, { recursive: true, force: true }) })
  await mkdir(sub)
  await writeFile(a, 'a0\n')
  await writeFile(x, 'x0\n')
  await writeFile(locked, 'L0\n')
  const exec1 = await startTurn(scene.service, 's1', 1, scene.cwd)
  await toolWrites(scene.service, exec1, a, 'a1\n')
  await toolWrites(scene.service, exec1, locked, 'L1\n')
  const exec2 = await startTurn(scene.service, 's1', 2, scene.cwd)
  await toolWrites(scene.service, exec2, a, 'a2\n')
  await toolWrites(scene.service, exec2, x, 'x2\n')
  // 第一次（回到第 1 轮之前）：写了 sub/a.txt（a0），locked.txt 核对时读不回来，中途失败。
  await lockInRecord(scene, 1, 'locked.txt')
  assert.equal((await scene.service.restore('s1', 1)).status, 500)
  assert.equal(await readFile(a, 'utf8'), 'a0\n')
  await chmod(locked, 0o644)
  // 第二次（回到第 2 轮之前）：sub 只读，sub/a.txt 写不成；x.txt 核对时读不回来，中途失败。
  const unlock = await lockInRecord(scene, 2, 'x.txt')
  await chmod(sub, 0o555)
  assert.equal((await scene.service.restore('s1', 2)).status, 500)
  await chmod(sub, 0o755)
  await chmod(x, 0o644)
  await unlock()
  assert.equal(await readFile(a, 'utf8'), 'a0\n', 'sub/a.txt 没写成')
  // 出错后的状态没记下（进程在写回途中被杀时就是这样）：去掉 partialCaptures。
  const { partialCaptures, ...pending } = await scene.store.readRestore('s1')
  assert.notEqual(partialCaptures, undefined)
  await scene.store.writeRestore('s1', pending)
  assert.equal((await (await scene.service.restore('s1', 2)).json()).ok, true)
  assert.equal(await readFile(a, 'utf8'), 'a1\n')
  assert.equal((await (await scene.service.undo('s1')).json()).ok, true)
  assert.equal(await readFile(a, 'utf8'), 'a2\n')
  assert.equal(await readFile(x, 'utf8'), 'x2\n')
  assert.equal(await readFile(locked, 'utf8'), 'L1\n')
})
