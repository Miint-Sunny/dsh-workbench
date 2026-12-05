// fix#271：宿主端交给会话的消息带着 DSH 能写进日志、重启后读得回来的来源；
// lib/ 和 src/ 里每个 followup、steer、inject 调用的参数都先过这道检查。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertWritableSource } from '../lib/writable-source.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/** 会查它返回的消息的来源的函数；交消息的调用，参数要正好是对其中一个的一次调用。 */
const CHECKED = ['assertWritableSource']
/** Agent 句柄上把一条消息放进会话收件箱的方法。 */
const METHODS = ['followup', 'steer', 'inject']
/** 扫的目录；lib/client.js 是 scripts/build-client.mjs 由 src/client 等拼出来的，扫源文件就够了。 */
const SCANNED = ['lib', 'src']
const BUILT = join(ROOT, 'lib', 'client.js')

const message = source => ({ id: 'm-1', role: 'user', content: [{ type: 'text', text: '你好' }], ...(source === undefined ? {} : { source }) })

test('来源用不了的消息在交给会话之前就被拦下', () => {
  for (const [label, item, reason] of [
    ['没有 source', message(undefined), /消息 m-1 不能交给会话：消息没有 source/],
    ['source 是空对象', message({}), /source 没有 kind/],
    ['kind 是空字符串', message({ kind: '' }), /source\.kind 是空字符串/],
    ['旧的 plugin 包装', message({ kind: 'plugin', plugin: 'dsh-workbench' }), /source\.kind 是 'plugin'/],
    ['source 是 null', message(null), /source 是 null，不是对象/],
    ['source 是数组', message([{ kind: 'user' }]), /source 是 数组，不是对象/],
    ['source 是字符串', message('user'), /source 是 string，不是对象/],
    ['kind 是数字', message({ kind: 1 }), /source\.kind 是 number，不是字符串/],
    ['没有消息', undefined, /交来的不是消息对象，是 undefined/],
  ]) assert.throws(() => assertWritableSource(item), reason, label)
})

test('错误信息写明这样的会话为什么重启后打不开', () => {
  assert.throws(() => assertWritableSource(message({})), error => error.message.includes('Host 重启后读日志报「format v4 message requires a producer-owned source kind」，整个会话打不开') && error.message.includes('fix#271'))
  assert.throws(() => assertWritableSource(message({ kind: 'plugin' })), /这一轮失败，之后这个会话什么都写不进日志/)
})

test('来源合法的消息原样返回同一个对象', () => {
  const report = Object.freeze(message(Object.freeze({ kind: 'workbench-session-report', form: 'notice', summary: '新会话已完成' })))
  assert.equal(assertWritableSource(report), report)
  const user = message({ kind: 'user' })
  assert.equal(assertWritableSource(user), user)
})

const WORDS_BEFORE_EXPRESSION = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await'])
const OPENING = { ')': '(', ']': '[', '}': '{' }
/** 词法器上一个读到的东西（单词以外）：值（后面的 / 是除号）或运算符。标识符不会以空格开头。 */
const VALUE = ' value'
const OPERATOR = ' operator'

/**
 * JavaScript 源码里的代码部分：注释、字符串和模板里的文字、正则的内容都换成空格，查找时只碰到代码；
 * 偏移和换行不变。`/` 出现在开头、运算符、左括号、逗号或上面那些关键字之后时算正则。
 * @param {string} text JavaScript 源码。
 * @returns {{code: string, clean: boolean}} clean 为 false 表示源码在字符串、注释、模板或正则里结束，
 *   或者括号没配上：词法器在那里跟丢了。
 */
function codeOf(text) {
  const units = text.split('')
  const blank = (from, to) => {
    for (let k = from; k < to && k < units.length; k++) if (units[k] !== '\n') units[k] = ' '
  }
  const lost = () => ({ code: units.join(''), clean: false })
  const stack = []
  let mode = 'code'
  let last = ''
  let i = 0
  if (text.startsWith('#!')) {
    i = text.indexOf('\n') === -1 ? text.length : text.indexOf('\n')
    blank(0, i)
  }
  while (i < text.length) {
    const c = text[i]
    const next = text[i + 1]
    if (mode === 'template') {
      if (c === '`') {
        mode = 'code'
        last = VALUE
        i += 1
      } else if (c === '$' && next === '{') {
        blank(i, i + 2)
        stack.push('${')
        mode = 'code'
        last = ''
        i += 2
      } else {
        const width = c === '\\' ? 2 : 1
        blank(i, i + width)
        i += width
      }
      continue
    }
    if (c === '/' && next === '/') {
      const end = text.indexOf('\n', i) === -1 ? text.length : text.indexOf('\n', i)
      blank(i, end)
      i = end
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2)
      if (end === -1) return lost()
      blank(i, end + 2)
      i = end + 2
    } else if (c === '\'' || c === '"') {
      let j = i + 1
      while (j < text.length && text[j] !== c) {
        if (text[j] === '\n') return lost()
        j += text[j] === '\\' ? 2 : 1
      }
      if (j >= text.length) return lost()
      blank(i + 1, j)
      i = j + 1
      last = VALUE
    } else if (c === '`') {
      mode = 'template'
      i += 1
    } else if (c === '/' && (last === '' || last === OPERATOR || WORDS_BEFORE_EXPRESSION.has(last))) {
      let j = i + 1
      let inClass = false
      while (j < text.length && (text[j] !== '/' || inClass)) {
        if (text[j] === '\n') return lost()
        if (text[j] === '[') inClass = true
        else if (text[j] === ']') inClass = false
        j += text[j] === '\\' ? 2 : 1
      }
      if (j >= text.length) return lost()
      blank(i + 1, j)
      i = j + 1
      while (i < text.length && /[a-z]/.test(text[i])) i += 1
      last = VALUE
    } else if (c === '(' || c === '[' || c === '{') {
      stack.push(c)
      last = OPERATOR
      i += 1
    } else if (c === ')' || c === ']' || c === '}') {
      const open = stack.pop()
      if (c === '}' && open === '${') {
        blank(i, i + 1)
        mode = 'template'
      } else if (open !== OPENING[c]) {
        return lost()
      }
      last = VALUE
      i += 1
    } else if (/[A-Za-z_$\u0080-￿]/.test(c)) {
      let j = i + 1
      while (j < text.length && /[\w$\u0080-￿]/.test(text[j])) j += 1
      last = text.slice(i, j)
      i = j
    } else if (/[0-9]/.test(c)) {
      while (i < text.length && /[\w.]/.test(text[i])) i += 1
      last = VALUE
    } else if (/\s/.test(c)) {
      i += 1
    } else if ((c === '+' || c === '-') && next === c) {
      last = VALUE
      i += 2
    } else {
      last = OPERATOR
      i += 1
    }
  }
  return { code: units.join(''), clean: mode === 'code' && stack.length === 0 }
}

/** `open` 处的括号对应的右括号之后的偏移，配不上时是 -1。 */
function closing(code, open) {
  let depth = 0
  for (let k = open; k < code.length; k++) {
    if ('([{'.includes(code[k])) depth += 1
    else if (')]}'.includes(code[k]) && --depth === 0) return k + 1
  }
  return -1
}

/** `from` 到 `to` 之间按顶层逗号分开的各个参数，每个是 `[start, end]` 偏移。 */
function argumentsOf(code, from, to) {
  const parts = []
  let depth = 0
  let start = from
  for (let k = from; k < to; k++) {
    if ('([{'.includes(code[k])) depth += 1
    else if (')]}'.includes(code[k])) depth -= 1
    else if (code[k] === ',' && depth === 0) {
      parts.push([start, k])
      start = k + 1
    }
  }
  parts.push([start, to])
  return parts.filter(([a, b]) => code.slice(a, b).trim() !== '')
}

const DOT_CALL = new RegExp(`(?<![.])\\.\\s*(${METHODS.join('|')})\\s*(?:\\?\\.\\s*)?\\(`, 'g')
const BRACKET_CALL = /\[\s*(['"])\s*\1\s*\]\s*(?:\?\.\s*)?\(/g

/**
 * 源码里只传一个参数给 `.followup(`、`.steer(`、`.inject(` 的调用（也认 `?.` 和 `['followup'](`）。
 * Cordis 的 `ctx.inject(依赖, 回调)`、插槽的 `inject(名字, 工厂)` 这些多于一个参数的不是交消息。
 * @param {string} text JavaScript 源码。
 * @returns {{clean: boolean, code: string, calls: {index: number, close: number, argument: number[]}[]}} 调用和参数的偏移。
 */
function deliveryCalls(text) {
  const { code, clean } = codeOf(text)
  const calls = []
  const add = (index, open) => {
    const close = closing(code, open)
    const args = close === -1 ? [] : argumentsOf(code, open + 1, close - 1)
    if (args.length === 1) calls.push({ index, close, argument: args[0] })
  }
  for (const match of code.matchAll(DOT_CALL)) add(match.index, match.index + match[0].length - 1)
  for (const match of code.matchAll(BRACKET_CALL)) {
    const name = /^\[\s*['"]([^'"]*)/.exec(text.slice(match.index))[1]
    if (METHODS.includes(name)) add(match.index, match.index + match[0].length - 1)
  }
  return { clean, code, calls: calls.sort((a, b) => a.index - b.index) }
}

/** 参数是不是正好一次对 `CHECKED` 里函数的调用。 */
function checked(code, [start, end]) {
  const argument = code.slice(start, end)
  const head = new RegExp(`^\\s*(?:${CHECKED.join('|')})\\s*\\(`).exec(argument)
  if (head === null) return false
  const close = closing(code, start + head[0].length - 1)
  return close !== -1 && code.slice(close, end).trim() === ''
}

const lineOf = (text, index) => text.slice(0, index).split('\n').length

/** 目录下的 JavaScript 文件，顺序固定。 */
function* sourceFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* sourceFiles(path)
    else if (/\.(?:js|mjs|cjs)$/.test(entry.name) && path !== BUILT) yield path
  }
}

test('扫描认得出 ?. 和方括号写法里没过检查的调用，跳过注释、字符串、正则和 Cordis 的 inject', () => {
  const sample = [
    "// agent.followup({ role: 'user' }) 写在注释里",
    "const text = 'agent.steer(item)'",
    "ctx.inject(['agents'], scope => scope.agents)",
    "ctx.slots.inject('main', () => null)",
    'const parts = [...steer(list)]',
    'agent.followup(assertWritableSource(item))',
    'agent.followup(item)',
    'agent?.steer(item)',
    'agent.inject?.(item)',
    "agent['followup'](item)",
    'agent.steer(assertWritableSource(item) ?? other)',
    'const pattern = /agent.followup\\(item\\)/u',
    'const line = `${agent.followup(item)} then agent.steer(item)`',
    '/* agent.inject(item) */ parent.followup({',
    "  id, role: 'user', content,",
    '})',
  ].join('\n')
  const { clean, code, calls } = deliveryCalls(sample)
  assert.equal(clean, true)
  assert.deepEqual(calls.map(call => [lineOf(sample, call.index), checked(code, call.argument)]), [
    [6, true], [7, false], [8, false], [9, false], [10, false], [11, false], [13, false], [14, false],
  ])
  assert.equal(codeOf('const broken = "no end\n').clean, false)
  assert.equal(codeOf('call(open, [1, 2)').clean, false)
})

test('lib/ 和 src/ 里每个 followup、steer、inject 调用交出的消息都查过来源', () => {
  const offenders = []
  const files = SCANNED.flatMap(dir => [...sourceFiles(join(ROOT, dir))])
  assert.ok(files.length > 0, 'lib/ 和 src/ 下没找到 .js 文件')
  for (const path of files) {
    const text = readFileSync(path, 'utf8')
    const { clean, code, calls } = deliveryCalls(text)
    assert.ok(clean, `扫描读不懂 ${relative(ROOT, path)}（字符串、注释、模板、正则或括号没配对），这个文件里的调用查不了。改 test/writable-source.test.mjs 里的 codeOf，让它读懂这个文件。`)
    for (const call of calls) {
      if (checked(code, call.argument)) continue
      const shown = text.slice(call.index, call.close).replace(/\s+/g, ' ')
      offenders.push(`${relative(ROOT, path)}:${lineOf(text, call.index)}  ${shown.length > 100 ? `${shown.slice(0, 100)}…` : shown}`)
    }
  }
  assert.deepEqual(offenders, [], [
    '这些调用把消息直接交给会话，来源没经过检查（fix#271）：',
    ...offenders.map(line => `  ${line}`),
    '改法：参数写成 assertWritableSource(消息)，从 lib/writable-source.js 导入。',
    '来源缺 kind、kind 为空或者是 \'plugin\' 的消息写进会话日志以后，Host 重启时整个会话打不开。',
  ].join('\n'))
})
