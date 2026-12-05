/** rerun 行的路由：GET 答存着的配置，POST 校验后保存，坏的请求体答 400（照 notify 的写法）。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyRerunReplayRoute, applyRerunRoutes, defaultRerunConfig, readRerunConfig, replayQueuedMessage } from '../lib/rerun-state.js'

test('rerun routes: GET serves defaults, POST validates and saves, bad bodies answer 400', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dwb-rerun-routes-'))
  const routes = []
  const scope = {
    connection: { fetch: { register: route => { routes.push(route); return () => routes.pop() } } },
  }
  try {
    const dispose = applyRerunRoutes(scope, { dir })
    assert.equal(routes.length, 1)
    const route = routes[0]
    assert.equal(route.path, '/api/dsh-workbench.rerun.config')
    assert.deepEqual(route.methods, ['GET', 'POST'])
    assert.deepEqual((await (await route.fetch(new Request('http://dsh/api'))).json()), defaultRerunConfig())

    const saved = { archiveOriginal: true }
    const post = await route.fetch(new Request('http://dsh/api', { method: 'POST', body: JSON.stringify(saved) }))
    assert.equal(post.status, 200)
    assert.deepEqual((await post.json()), { ok: true, config: saved })
    assert.deepEqual(readRerunConfig(dir), saved)

    const bad = await route.fetch(new Request('http://dsh/api', { method: 'POST', body: '{nope' }))
    assert.equal(bad.status, 400)
    const invalid = await route.fetch(new Request('http://dsh/api', { method: 'POST', body: JSON.stringify({ archiveOriginal: 'x' }) }))
    assert.equal(invalid.status, 400)
    assert.match((await invalid.json()).message, /archiveOriginal/)
    // 保存失败以后文件里还是上一次存的
    assert.deepEqual(readRerunConfig(dir), saved)

    dispose()
    assert.equal(routes.length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('feat#299 replayQueuedMessage takes the inherited queued message out of next-turn and follows it up unchanged; otherwise it changes nothing', () => {
  const message = { id: 'm1', source: { kind: 'user' }, content: [{ type: 'text', text: 'look at this' }, { type: 'image', attachmentId: 'a1' }] }
  const injected = { id: 's1', source: { kind: 'system' }, content: [] }
  const calls = []
  const agent = { status: 'idle', inbox: { nextTurn: [injected, message], remove: id => { calls.push(['remove', id]); return true } }, followup: next => { calls.push(['followup', next]) } }
  const agents = { get: id => (id === 'child' ? agent : undefined) }
  assert.deepEqual(replayQueuedMessage(agents, { sessionId: 'child', messageId: 'm1' }), { ok: true })
  assert.deepEqual(calls, [['remove', 'm1'], ['followup', message]])
  // The very same message goes back in, so its images, files, references and skills are kept.
  assert.equal(calls[1][1], message)
  calls.length = 0
  assert.deepEqual(replayQueuedMessage(agents, { sessionId: 'gone', messageId: 'm1' }), { ok: false, reason: 'notLoaded' })
  agent.status = 'running'
  assert.deepEqual(replayQueuedMessage(agents, { sessionId: 'child', messageId: 'm1' }), { ok: false, reason: 'notIdle' })
  agent.status = 'idle'
  assert.deepEqual(replayQueuedMessage(agents, { sessionId: 'child', messageId: 'missing' }), { ok: false, reason: 'notQueued' })
  assert.deepEqual(calls, [])
  // A message whose source the session log would refuse (fix#271) is refused before the queue is touched.
  agent.inbox.nextTurn.push({ id: 'bad', source: { kind: 'plugin' }, content: [] })
  assert.throws(() => replayQueuedMessage(agents, { sessionId: 'child', messageId: 'bad' }), /fix#271/)
  assert.deepEqual(calls, [])
})

test('feat#299 the replay route checks its body and answers the replay result', async () => {
  const routes = []
  const agent = { status: 'idle', inbox: { nextTurn: [{ id: 'm1', source: { kind: 'user' } }, { id: 'bad', source: { kind: 'plugin' } }], remove: () => true }, followup: () => {} }
  const scope = { connection: { fetch: { register: route => { routes.push(route); return () => routes.pop() } } }, agents: { get: () => agent } }
  const dispose = applyRerunReplayRoute(scope)
  const route = routes[0]
  assert.equal(route.path, '/api/dsh-workbench.rerun.replay')
  assert.deepEqual(route.methods, ['POST'])
  const ok = await route.fetch(new Request('http://dsh/api', { method: 'POST', body: JSON.stringify({ sessionId: 'child', messageId: 'm1' }) }))
  assert.deepEqual([ok.status, await ok.json()], [200, { ok: true }])
  const refused = await route.fetch(new Request('http://dsh/api', { method: 'POST', body: JSON.stringify({ sessionId: 'child', messageId: 'bad' }) }))
  assert.equal(refused.status, 500)
  assert.equal((await refused.json()).ok, false)
  for (const body of ['{nope', JSON.stringify({ sessionId: 'child' }), JSON.stringify({ sessionId: '', messageId: 'm1' })]) {
    const bad = await route.fetch(new Request('http://dsh/api', { method: 'POST', body }))
    assert.equal(bad.status, 400, body)
  }
  dispose()
  assert.equal(routes.length, 0)
})
