/**
 * 重新生成和编辑重发（dsh-workbench/rerun）的宿主端：行配置的默认值、校验和存取路由，以及带附件的轮次的重放路由。
 * 分叉、发送、归档都在客户端做（ctx.sessions.fork / prompt / uiWorkspace，见
 * src/client/rerun.js）；宿主端存「分叉后归档原会话」这一个开关。提问带图片、文件、@ 引用或技能的轮次，
 * 客户端重发文字带不上它们，改由宿主端把分叉出的会话里继承的那条排队消息原样再投递一次（replayQueuedMessage，feat#299）。
 * 本模块不 import 任何 @deepseek-ai 包，`node --test` 直接可跑。
 *
 * 配置存 `$DSH_HOME/dsh-workbench/rerun.json`（目录见 lib/data-dir.js），读写都走
 * `/api` 通道（进来前已查 Host、Origin、登录 cookie，只放本人）。
 */
import { readJsonConfig, registerJsonConfigRoute, writeJsonConfig } from './data-dir.js'
import { assertWritableSource } from './writable-source.js'

/** 默认配置：分叉后不归档原会话（归档了也只在左栏恢复，先默认保守）。 */
export function defaultRerunConfig() {
  return { archiveOriginal: false }
}

/**
 * 校验并规范化网页端交来的配置（HTTP 请求体，要校验）。
 * @param {unknown} value 请求体里的配置。
 * @returns {{archiveOriginal: boolean}} 规范化后的配置。
 * @throws {Error} 形状不对时。
 */
export function parseRerunConfig(value) {
  if (typeof value !== 'object' || value === null) throw new Error('rerun config must be an object')
  const { archiveOriginal } = value
  if (typeof archiveOriginal !== 'boolean') throw new Error('rerun config archiveOriginal must be a boolean')
  return { archiveOriginal }
}

/** 读行配置（rerun.json）；文件不存在或坏了时用默认值，不写回。 */
export const readRerunConfig = dir => readJsonConfig(dir, 'rerun.json', parseRerunConfig, defaultRerunConfig)

/** 原子写行配置；config 要先经过 parseRerunConfig。 */
export const writeRerunConfig = (dir, config) => writeJsonConfig(dir, 'rerun.json', config)

/**
 * 注册 rerun 行的路由：GET/POST /api/dsh-workbench.rerun.config（回答见 lib/data-dir.js 的 registerJsonConfigRoute）。
 * @param {object} scope 带有 connection 服务的插件作用域（进来前已过鉴权）。
 * @param {object} [options] 注入项：dir 覆盖数据目录（测试用）。
 * @returns {() => void} 注销函数。
 */
export function applyRerunRoutes(scope, options = {}) {
  return registerJsonConfigRoute(scope, { path: '/api/dsh-workbench.rerun.config', file: 'rerun.json', parse: parseRerunConfig, fallback: defaultRerunConfig, dir: options.dir })
}

const replayJson = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json; charset=utf-8' } })

/**
 * 把分叉出的会话里继承的那条排队消息原样再投递一次：从「下一轮」排队消息里取出它，再用 followup 放回去并唤醒会话。
 * 分叉点是这一轮提问入队的事件，分叉出的会话带着这条还没被领走的消息；会话载入时不会为排着的消息自己开一轮，所以要唤醒。
 * 消息里的图片、文件、@ 引用和技能原样保留。不成功时什么都不改；来源写不进会话日志的消息（fix#271）先查出来再动队列，抛错时它还排着。
 * @param {{get(id: string): object | undefined}} agents DSH 的 agents 服务。
 * @param {{sessionId: string, messageId: string}} request 分叉出的会话和那条排队消息的 id。
 * @returns {{ok: true} | {ok: false, reason: 'notLoaded' | 'notIdle' | 'notQueued'}} 结果：会话没载入、正在运行、排队消息里没有这一条。
 * @throws {Error} 这条消息的来源写不进会话日志时（assertWritableSource），队列没动。
 */
export function replayQueuedMessage(agents, { sessionId, messageId }) {
  const agent = agents.get(sessionId)
  if (agent === undefined) return { ok: false, reason: 'notLoaded' }
  if (agent.status !== 'idle') return { ok: false, reason: 'notIdle' }
  const message = agent.inbox.nextTurn.find(item => item.id === messageId)
  if (message === undefined) return { ok: false, reason: 'notQueued' }
  assertWritableSource(message)
  if (!agent.inbox.remove(message.id)) return { ok: false, reason: 'notQueued' }
  agent.followup(assertWritableSource(message))
  return { ok: true }
}

/**
 * 校验重放请求体（HTTP 请求体，要校验）。
 * @param {unknown} value 请求体。
 * @returns {{sessionId: string, messageId: string}} 规范化后的请求。
 * @throws {Error} 形状不对时。
 */
export function parseReplayRequest(value) {
  if (typeof value !== 'object' || value === null) throw new Error('rerun replay request must be an object')
  const { sessionId, messageId } = value
  if (typeof sessionId !== 'string' || sessionId === '') throw new Error('rerun replay sessionId must be a non-empty string')
  if (typeof messageId !== 'string' || messageId === '') throw new Error('rerun replay messageId must be a non-empty string')
  return { sessionId, messageId }
}

/**
 * 注册 POST /api/dsh-workbench.rerun.replay：请求体 {sessionId, messageId}，回答 replayQueuedMessage 的结果，坏的请求体答 400。
 * @param {object} scope 带有 connection 和 agents 服务的插件作用域（进来前已过鉴权）。
 * @returns {() => void} 注销函数。
 */
export function applyRerunReplayRoute(scope) {
  return scope.connection.fetch.register({
    path: '/api/dsh-workbench.rerun.replay',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      let body
      try {
        body = parseReplayRequest(await request.json())
      } catch (error) {
        return replayJson({ ok: false, message: error instanceof Error ? error.message : String(error) }, 400)
      }
      try {
        return replayJson(replayQueuedMessage(scope.agents, body))
      } catch (error) {
        return replayJson({ ok: false, message: error instanceof Error ? error.message : String(error) }, 500)
      }
    },
  })
}
