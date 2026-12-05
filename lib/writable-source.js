/**
 * 宿主端往会话里交消息之前查它的来源（fix#271）。DSH 0.2.2 写会话日志时只拦 kind 是 'plugin' 的来源；
 * 没有来源、来源不是对象、kind 不是非空字符串的消息照样写进日志，之后每次读日志都整份拒收
 * （format v4 message requires a producer-owned source kind），Host 重启后这个会话打不开。
 * 交给 Agent 句柄（followup、steer、inject）的消息和直接写进会话日志的消息都先过这一道；
 * test/writable-source.test.mjs 扫 lib/ 和 src/，拦住参数没过这一道的 followup、steer、inject 调用。
 */

const UNREADABLE = 'DSH 写会话日志时不拦这种来源，Host 重启后读日志报「format v4 message requires a producer-owned source kind」，整个会话打不开'
const REFUSED = 'DSH 写会话日志时拒收，这一轮失败，之后这个会话什么都写不进日志，Host 重启后这期间的内容全丢'

/** 错误信息里写的值的类型。 */
function typeName(value) {
  if (value === null) return 'null'
  return Array.isArray(value) ? '数组' : typeof value
}

/** 消息的来源哪里不对；DSH 能写进日志、重启后读得回来时返回 undefined。 */
function sourceProblem(message) {
  if (message === null || typeof message !== 'object') return `交来的不是消息对象，是 ${typeName(message)}`
  const { source } = message
  if (source === undefined) return '消息没有 source'
  if (source === null || typeof source !== 'object' || Array.isArray(source)) return `source 是 ${typeName(source)}，不是对象`
  if (source.kind === undefined) return 'source 没有 kind'
  if (typeof source.kind !== 'string') return `source.kind 是 ${typeName(source.kind)}，不是字符串`
  if (source.kind === '') return 'source.kind 是空字符串'
  if (source.kind === 'plugin') return 'source.kind 是 \'plugin\'（旧的插件包装写法）'
  return undefined
}

/**
 * 查消息的来源能不能写进会话日志、重启后读得回来；交给 Agent 句柄或写进会话日志之前调用。
 * @param {object} message 要交给会话的用户消息。
 * @returns {object} 原样返回这条消息，方便直接包在调用的参数外面。
 * @throws {Error} 消息没有 source、source 不是对象、kind 不是非空字符串，或者 kind 是旧的 'plugin' 时。
 */
export function assertWritableSource(message) {
  const problem = sourceProblem(message)
  if (problem === undefined) return message
  const id = typeof message?.id === 'string' ? ` ${message.id} ` : ''
  const reason = message?.source?.kind === 'plugin' ? REFUSED : UNREADABLE
  throw new Error(`dsh-workbench: 消息${id}不能交给会话：${problem}。${reason}。source 要写成对象 { kind: '插件自己的来源名', … }，kind 是非空字符串，不能是 'plugin'（fix#271）。`)
}
