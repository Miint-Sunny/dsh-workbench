import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixtures/usage/events.mjs'
const mod = await import('../lib/usage-digest.js').catch(e => { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; return {} })
test('分叉的分叉只算自己四行用量，恢复 end-seed 不丢已发生请求', () => {
  assert.equal(typeof mod.digestSession, 'function')
  const d = mod.digestSession(fixture())
  assert.equal(d.rows.length, 4)
  assert.equal(d.rows.reduce((n,r)=>n+r.prompt+r.out,0), 154)
  assert.equal(d.rows.filter(r=>r.kind==='main').length,2)
  assert.equal(d.rows[0].kind,'attempt'); assert.equal(d.rows[0].prompt,0)
  assert.equal(d.rows[1].retries,1); assert.equal(d.rows[1].attempts,1)
  assert.equal(d.rows[3].m,'unknown-model')
  assert.equal(d.tools.length,1); assert.equal(d.tools[0].ms,1000)
  assert.equal(d.session.title,'测试 (2)')
  assert.equal(d.session.ws,'workspace')
  assert.equal(d.turnEnds[0].kind,'error'); assert.equal(d.turnEnds[1].kind,'aborted')
  assert.deepEqual(d.retryLog.map(x=>[x.why,x.status]), [['overloaded',429]])
  assert.equal(d.rows[3].comp.sys,0)
  assert.ok(d.rows[1].comp.sys>0)
  const json=JSON.stringify(d)
  for(const text of ['inherited','answer','no usage','not retained','synthetic']) assert.equal(json.includes(text),false)
  assert.equal(d.rows.some(r=>'c' in r || 'saved' in r),false)
})
test('无复制段的恢复标记不截断；继承边界不靠 end-seed 猜测', () => {
  assert.equal(typeof mod.digestSession, 'function')
  const source=fixture()
  assert.equal(mod.digestSession({...source,inheritedEventCount:0}).rows.length,6)
  const d=mod.digestSession({...source,events:source.events.map(e=>e.type==='session/end-seed'?{...e,data:{}}:e)})
  assert.equal(d.rows.length,4)
})
test('上游代码和 HTTP 状态保存为数据，不保存错误正文', () => {
  assert.equal(typeof mod.digestSession, 'function')
  const source=fixture()
  const retry=source.events.find(e=>e.type==='llm/retry')
  retry.data.failure.message='503: Endpoint is unavailable'
  assert.deepEqual(mod.digestSession(source).retryLog.map(x=>[x.why,x.status]), [['endpoint_unavailable',503]])
  retry.data.failure.message='other private text'
  assert.deepEqual(mod.digestSession(source).retryLog.map(x=>[x.why,x.status]), [[null,null]])
})
test('feat#273 主请求行的 added：DSH 记下的新增工具，只算给紧接着的那次主请求，恢复和分叉后那一次不算', () => {
  assert.equal(typeof mod.digestSession, 'function')
  let seq = 0
  const events = []
  const add = (type, data = {}) => { events.push({ type, data, seq: seq++, time: Date.parse('2026-11-30T01:00:00Z') + seq * 1000 }); return seq - 1 }
  const usage = { inputTokens: 100, cacheReadTokens: 900, outputTokens: 10 }
  const call = (turn, step, callId, name) => {
    add('tool/call', { turn, step, callId, name })
    add('tool/result', { turn, step, message: { source: { callId }, content: 'r' } })
  }
  // DSH 每次请求前比请求头：变了记 request/header（Agent 的第一次请求是 initial 或 resume，之后是 change），
  // 再按工具名记一条来源为 tool-registry 的 developer/message（对话里的「已添加工具：…」），有新增时带着请求头的 seq。
  const header = reason => add('request/header', { header: { tools: [] }, reason })
  const registry = (turn, step, blocks, headerSeq) => add('developer/message', { turn, step, message: { role: 'developer', source: { kind: 'tool-registry' }, content: blocks }, ...(headerSeq === undefined ? {} : { headerSeq }) })
  const changed = (turn, step, blocks, reason = 'change') => { const at = header(reason); registry(turn, step, blocks, blocks.some(b => b.type === 'tool-addition') ? at : undefined) }
  const plus = name => ({ type: 'tool-addition', toolName: name }), minus = name => ({ type: 'tool-removal', toolName: name })
  const request = (turn, step, before = () => {}, withUsage = true) => {
    add('step/start', { turn, step }); before()
    add('assistant/message', { turn, step, message: { content: [] }, ...(withUsage ? { usage } : {}) })
  }
  add('request/context', { model: 'deepseek-v4-flash', provider: 'opencode-go' })
  // 继承段最后一步记下了新增，那次请求却失败了：那是父会话的事。
  add('turn/start', { turn: 1 }); request(1, 1, () => header('initial'))
  add('step/start', { turn: 1, step: 2 }); changed(1, 2, [plus('schedule_list')])
  add('assistant/attempt', { turn: 1, step: 2, stream: [] })
  add('turn/end', { turn: 1, reason: { kind: 'error' } })
  add('session/end-seed', { inherited: true })
  const inheritedEventCount = events.length - 1
  add('turn/start', { turn: 2 })
  request(2, 1, () => changed(2, 1, [plus('mcp__safari__open')], 'resume')) // 分叉后的第一次请求
  call(2, 1, 'c1', 'workbench_discover_tools')
  request(2, 2, () => changed(2, 2, [plus('schedule_view'), plus('schedule_edit'), plus('schedule_view')])) // 选进了两个工具
  call(2, 2, 'c2', 'workbench_discover_tools')
  request(2, 3) // 只搜了一下，工具没变，DSH 也没记
  call(2, 3, 'c3', 'open_tools')
  request(2, 4) // 打开本来就开着的组
  add('step/start', { turn: 2, step: 5 }); changed(2, 5, [plus('image_generate')]) // 这一步的请求失败了，宿主随后退出
  add('assistant/attempt', { turn: 2, step: 5, stream: [] })
  add('turn/end', { turn: 2, reason: { kind: 'error' } })
  add('turn/start', { turn: 3 })
  request(3, 1, () => changed(3, 1, [plus('mcp__safari__read'), plus('mcp__github__issue'), minus('schedule_edit')], 'resume')) // 重启后的第一次请求
  request(3, 2, () => changed(3, 2, [plus('mcp__playwright__click')])) // 恢复之后、同一次运行里别的方式加进的
  request(3, 3, () => changed(3, 3, [minus('mcp__safari__read')])) // 只少了工具
  add('step/start', { turn: 3, step: 4 }); changed(3, 4, [plus('job_list')])
  add('assistant/attempt', { turn: 3, step: 4, stream: [{ type: 'chunk', time: 1, chunk: { type: 'usage', usage } }] })
  add('assistant/message', { turn: 3, step: 4, message: { content: [] }, usage }) // 重试之后成功的那次才算
  request(3, 5, () => changed(3, 5, [plus('look')]), false) // 这次请求没有用量、不出行
  request(3, 6) // 新增已经算给上面那次，不再顺延
  request(3, 7, () => { changed(3, 7, [plus('look_zoom')]); changed(3, 7, [minus('look_zoom')]) }) // 加了又移除
  request(3, 8, () => { changed(3, 8, [minus('look')]); changed(3, 8, [plus('look')]) }) // 移除了又加回
  add('turn/end', { turn: 3, reason: { kind: 'completed' } })
  const d = mod.digestSession({ session: { id: 's273', createdAt: events[0].time, cwd: '/example/w' }, events, inheritedEventCount })
  assert.deepEqual(d.rows.filter(r => r.kind === 'main').map(r => r.added ?? 0), [
    0, // 分叉后的第一次请求：继承段的新增不算，这次请求头是 resume，重新带上的工具也不算
    2, // workbench_discover_tools 选进两个工具，重复的名字只算一次
    0, // 只搜没加
    0, // 开已开的组
    0, // 重启后的第一次请求：重新出现的工具不算，上一次运行里没算出去的 image_generate 也作废
    1, // 恢复之后又真加进的照算，不管是哪种方式加的
    0, // 工具变少
    1, // 重试的那一步
    0, // 上一次请求没有用量，新增不顺延到这一次
    0, // 加了又移除
    0, // 移除了又加回
  ])
  assert.equal('added' in d.rows.find(r => r.kind === 'attempt'), false, '失败的尝试不是主请求')
})
