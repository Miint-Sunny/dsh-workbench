/** 会话快捷键（feat#316）的测试：字母对到菜单项、按键算不算字母、侧边栏上一个／下一个和第几个，以及快捷键的注册和撤销。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sessionMenuKeyLetter, sessionMenuLetter, sidebarNthId, sidebarStepId } from '../src/client/session-keys-model.js'
import { applySessionKeys, sessionKeysDecorateItem } from '../src/client/session-keys.js'

// ---------- 字母对到菜单项 ----------

test('字母对到菜单项：DOM 带动作 id 时按 id 认，没有就按 DSH 自己的中英文文案整句认', () => {
  // 官方会话菜单和工作台「会话整理」的 id。
  assert.equal(sessionMenuLetter({ id: 'mark-unread' }), 'U')
  assert.equal(sessionMenuLetter({ id: 'rename' }), 'R')
  assert.equal(sessionMenuLetter({ id: 'fork' }), 'F')
  assert.equal(sessionMenuLetter({ id: 'archive' }), 'A')
  assert.equal(sessionMenuLetter({ id: 'unarchive' }), 'A')
  // 删除项的 id 来自第三方插件，按三种写法收。
  assert.equal(sessionMenuLetter({ id: 'delete' }), 'D')
  assert.equal(sessionMenuLetter({ id: 'delete-session' }), 'D')
  assert.equal(sessionMenuLetter({ id: 'session.delete' }), 'D')
  // id 认不出来时按文案；文案和 id 都有、且 id 认得出时以 id 为准。
  assert.equal(sessionMenuLetter({ id: 'mark-unread', label: '重命名' }), 'U')
  assert.equal(sessionMenuLetter({ id: 'something-else', label: '重命名' }), 'R')
  // DSH 自己的中文文案（dsh-client-ui-workspace locales.ts）。
  assert.equal(sessionMenuLetter({ label: '重命名' }), 'R')
  assert.equal(sessionMenuLetter({ label: '分叉会话' }), 'F')
  assert.equal(sessionMenuLetter({ label: '归档会话' }), 'A')
  assert.equal(sessionMenuLetter({ label: '取消归档' }), 'A')
  // 工作台「会话整理」的项。
  assert.equal(sessionMenuLetter({ label: '标为未读' }), 'U')
  assert.equal(sessionMenuLetter({ label: '取消未读标记' }), 'U')
  // 删除项（第三方插件，文案不在 App 包里，按这几种写法收）。
  assert.equal(sessionMenuLetter({ label: '删除会话' }), 'D')
  assert.equal(sessionMenuLetter({ label: '删除' }), 'D')
  // 英文界面。
  assert.equal(sessionMenuLetter({ label: 'Rename' }), 'R')
  assert.equal(sessionMenuLetter({ label: 'Fork session' }), 'F')
  assert.equal(sessionMenuLetter({ label: 'Archive session' }), 'A')
  assert.equal(sessionMenuLetter({ label: 'Unarchive session' }), 'A')
  assert.equal(sessionMenuLetter({ label: 'Mark as unread' }), 'U')
  assert.equal(sessionMenuLetter({ label: 'Clear unread mark' }), 'U')
  assert.equal(sessionMenuLetter({ label: 'Delete session' }), 'D')
  assert.equal(sessionMenuLetter({ label: 'Delete' }), 'D')
  // 前后有空白也认。
  assert.equal(sessionMenuLetter({ label: '  重命名  ' }), 'R')
})

test('认不出的菜单项不给字母：钉住、复制 Session ID、别的插件的项、只写了一部分文案的项', () => {
  assert.equal(sessionMenuLetter({ id: 'pin', label: '置顶会话' }), undefined)
  assert.equal(sessionMenuLetter({ label: '置顶会话' }), undefined)
  assert.equal(sessionMenuLetter({ label: '取消置顶' }), undefined)
  assert.equal(sessionMenuLetter({ label: '复制 Session ID' }), undefined)
  assert.equal(sessionMenuLetter({ label: '在右侧栏打开' }), undefined)
  assert.equal(sessionMenuLetter({ label: '重命名会话' }), undefined)
  assert.equal(sessionMenuLetter({ label: '删除标签' }), undefined)
  assert.equal(sessionMenuLetter({ label: '' }), undefined)
  assert.equal(sessionMenuLetter({}), undefined)
  assert.equal(sessionMenuLetter(undefined), undefined)
})

// ---------- 按键算不算字母 ----------

test('只接单个字母：带 ⌘、⌃、⌥ 的不接，重复键和输入法组字中的键不接，别的键不接', () => {
  assert.equal(sessionMenuKeyLetter({ key: 'r' }), 'R')
  assert.equal(sessionMenuKeyLetter({ key: 'U' }), 'U')
  assert.equal(sessionMenuKeyLetter({ key: 'a', shiftKey: true }), 'A')
  assert.equal(sessionMenuKeyLetter({ key: 'r', metaKey: true }), undefined)
  assert.equal(sessionMenuKeyLetter({ key: 'r', ctrlKey: true }), undefined)
  assert.equal(sessionMenuKeyLetter({ key: 'r', altKey: true }), undefined)
  assert.equal(sessionMenuKeyLetter({ key: 'r', repeat: true }), undefined)
  assert.equal(sessionMenuKeyLetter({ key: 'r', isComposing: true }), undefined)
  assert.equal(sessionMenuKeyLetter({ key: 'r', keyCode: 229 }), undefined)
  assert.equal(sessionMenuKeyLetter({ key: 'Escape' }), undefined)
  assert.equal(sessionMenuKeyLetter({ key: 'ArrowDown' }), undefined)
  assert.equal(sessionMenuKeyLetter({ key: 'Enter' }), undefined)
  assert.equal(sessionMenuKeyLetter({ key: '1' }), undefined)
  assert.equal(sessionMenuKeyLetter({ key: 'rr' }), undefined)
  assert.equal(sessionMenuKeyLetter({ key: '' }), undefined)
  assert.equal(sessionMenuKeyLetter({}), undefined)
  assert.equal(sessionMenuKeyLetter(null), undefined)
})

// ---------- 侧边栏顺序 ----------

test('上一个、下一个：按侧边栏顺序走，到头绕回去', () => {
  const ids = ['a', 'b', 'c']
  assert.equal(sidebarStepId(ids, 'a', 1), 'b')
  assert.equal(sidebarStepId(ids, 'b', 1), 'c')
  assert.equal(sidebarStepId(ids, 'c', 1), 'a')
  assert.equal(sidebarStepId(ids, 'b', -1), 'a')
  assert.equal(sidebarStepId(ids, 'a', -1), 'c')
  assert.equal(sidebarStepId(ids, 'a', 1), sidebarStepId(ids, 'a', 5))
  // 只有一个会话时上一个、下一个都是它自己。
  assert.equal(sidebarStepId(['a'], 'a', 1), 'a')
  assert.equal(sidebarStepId(['a'], 'a', -1), 'a')
})

test('当前会话不在侧边栏里（或者没有当前会话）：下一个取第一个，上一个取最后一个；列表为空时不去任何地方', () => {
  const ids = ['a', 'b', 'c']
  assert.equal(sidebarStepId(ids, 'zzz', 1), 'a')
  assert.equal(sidebarStepId(ids, 'zzz', -1), 'c')
  assert.equal(sidebarStepId(ids, undefined, 1), 'a')
  assert.equal(sidebarStepId(ids, undefined, -1), 'c')
  assert.equal(sidebarStepId([], 'a', 1), undefined)
  assert.equal(sidebarStepId([], 'a', -1), undefined)
  assert.equal(sidebarStepId(undefined, 'a', 1), undefined)
})

test('跳到第 n 个：从 1 数起，没有第 n 个就不去', () => {
  const ids = ['a', 'b', 'c']
  assert.equal(sidebarNthId(ids, 1), 'a')
  assert.equal(sidebarNthId(ids, 2), 'b')
  assert.equal(sidebarNthId(ids, 3), 'c')
  assert.equal(sidebarNthId(ids, 4), undefined)
  assert.equal(sidebarNthId(ids, 0), undefined)
  assert.equal(sidebarNthId(ids, -1), undefined)
  assert.equal(sidebarNthId(ids, 1.5), undefined)
  assert.equal(sidebarNthId(ids, '1'), undefined)
  assert.equal(sidebarNthId([], 1), undefined)
  assert.equal(sidebarNthId(undefined, 1), undefined)
})

// ---------- 快捷键的注册和撤销 ----------

/**
 * 造一个假的客户端上下文：effect 立刻执行并记下撤销函数，快捷键注册处记账。
 * @param {Record<string, object>} byId 会话列表快照的 byId。
 * @returns {{ctx: object, log: object}} 假上下文和记账。
 */
function fakeCtx(byId = {}) {
  const log = { shortcuts: [], opened: [], focused: [], disposers: 0 }
  const ctx = {
    effect(fn) { const dispose = fn(); return () => { log.disposers += 1; dispose() } },
    contextMenus: { active: { getSnapshot: () => null, subscribe: () => () => {} } },
    sessions: { list: { getSnapshot: () => ({ byId }) }, binding: id => ({ ctx: { id } }) },
    uiWorkspace: { openSession: id => { log.opened.push(id) } },
    conversation: { input: { for: bindingCtx => ({ focus: () => { log.focused.push(bindingCtx.id) } }) } },
    shortcuts: { register(def) { log.shortcuts.push(def); return () => { log.shortcuts.splice(log.shortcuts.indexOf(def), 1) } } },
  }
  return { ctx, log }
}

const shortcutOf = (log, id) => log.shortcuts.find(item => item.id === id)

test('注册上一个、下一个会话、跳到第 1–9 个会话和聚焦输入框，只声明桌面端的默认键', () => {
  const { ctx, log } = fakeCtx()
  const dispose = applySessionKeys({ ctx, store: {}, t: (key, params) => (params === undefined ? key : `${key}:${params.n}`) })
  assert.deepEqual(log.shortcuts.map(item => item.id), [
    'dsh-workbench.session.previous', 'dsh-workbench.session.next',
    'dsh-workbench.session.jump1', 'dsh-workbench.session.jump2', 'dsh-workbench.session.jump3',
    'dsh-workbench.session.jump4', 'dsh-workbench.session.jump5', 'dsh-workbench.session.jump6',
    'dsh-workbench.session.jump7', 'dsh-workbench.session.jump8', 'dsh-workbench.session.jump9',
    'dsh-workbench.focus.input',
  ])
  for (const item of log.shortcuts) {
    assert.deepEqual(Object.keys(item.defaults), ['desktop:macos', 'desktop:windows'], item.id)
    assert.deepEqual(item.defaults['desktop:macos'], item.defaults['desktop:windows'], item.id)
    assert.deepEqual(item.aliases, [], item.id)
    assert.deepEqual(item.regions, ['page', 'editable'], item.id)
  }
  assert.deepEqual(shortcutOf(log, 'dsh-workbench.session.previous').defaults['desktop:macos'], { code: 'BracketLeft', modifiers: ['primary', 'shift'] })
  assert.deepEqual(shortcutOf(log, 'dsh-workbench.session.next').defaults['desktop:macos'], { code: 'BracketRight', modifiers: ['primary', 'shift'] })
  assert.deepEqual(shortcutOf(log, 'dsh-workbench.focus.input').defaults['desktop:macos'], { code: 'KeyH', modifiers: ['primary', 'shift'] })
  for (let n = 1; n <= 9; n += 1) {
    assert.deepEqual(shortcutOf(log, `dsh-workbench.session.jump${n}`).defaults['desktop:macos'], { code: `Digit${n}`, modifiers: ['primary'] })
  }
  // 名字和说明用工作台自己的词典。
  assert.equal(shortcutOf(log, 'dsh-workbench.session.previous').label(), 'sessionKeys.previous')
  assert.equal(shortcutOf(log, 'dsh-workbench.session.next').label(), 'sessionKeys.next')
  assert.equal(shortcutOf(log, 'dsh-workbench.session.jump1').label(), 'sessionKeys.jump:1')
  assert.equal(shortcutOf(log, 'dsh-workbench.session.jump9').label(), 'sessionKeys.jump:9')
  assert.equal(shortcutOf(log, 'dsh-workbench.focus.input').label(), 'sessionKeys.focusInput')
  dispose()
  assert.equal(log.shortcuts.length, 0)
  // 十二个快捷键加菜单看守。
  assert.equal(log.disposers, 13)
})

test('快捷键的 resolve：弹窗开着时不接；没有可去的会话时不接；聚焦输入框对当前会话生效', () => {
  const { ctx, log } = fakeCtx({ a: { id: 'a', retainedBy: { mainView: 1 } }, b: { id: 'b' } })
  const dispose = applySessionKeys({ ctx, store: {}, t: key => key })
  const focus = shortcutOf(log, 'dsh-workbench.focus.input')
  const resolved = focus.resolve({})
  assert.equal(resolved.status, 'handled')
  resolved.run()
  assert.deepEqual(log.focused, ['a'])
  // 弹窗（不是侧边栏）开着时不接。
  assert.deepEqual(focus.resolve({ modal: 'dialog' }), { status: 'pass' })
  assert.deepEqual(shortcutOf(log, 'dsh-workbench.session.next').resolve({ modal: 'dialog' }), { status: 'pass' })
  // 测试环境里没有页面，侧边栏顺序读不到：上一个、下一个、跳到第几个都不接，不吞键。
  for (const id of ['dsh-workbench.session.previous', 'dsh-workbench.session.next', 'dsh-workbench.session.jump1']) {
    assert.deepEqual(shortcutOf(log, id).resolve({}), { status: 'pass' }, id)
  }
  dispose()

  // 没有当前会话时聚焦输入框也不接。
  const empty = fakeCtx()
  const disposeEmpty = applySessionKeys({ ctx: empty.ctx, store: {}, t: key => key })
  assert.deepEqual(shortcutOf(empty.log, 'dsh-workbench.focus.input').resolve({}), { status: 'pass' })
  disposeEmpty()
})

// ---------- 菜单装饰只写一遍（fix#317） ----------

// 最小的假 DOM：只实现装饰函数用到的几样，并数 DOM 写入次数（插入节点、改文字、加类名、改 data 属性）。
let fakeDomWrites = 0
class FakeElement {
  constructor(tag, { className = '', text = '' } = {}) {
    this.tagName = tag.toUpperCase()
    this.children = []
    this.parent = null
    this.ownText = text
    this.className = className
    this.attributes = new Map()
    this.dataset = new Proxy({}, { set: (store, key, value) => { store[key] = value; fakeDomWrites += 1; return true } })
    this.classList = {
      add: name => { fakeDomWrites += 1; this.className = `${this.className} ${name}`.trim() },
      contains: name => this.className.split(/\s+/).includes(name),
    }
  }
  get id() { return '' }
  get firstChild() { return this.children[0] ?? null }
  get nextSibling() { return this.parent === null ? null : this.parent.children[this.parent.children.indexOf(this) + 1] ?? null }
  get textContent() { return this.children.length > 0 ? this.children.map(child => child.textContent).join('') : this.ownText }
  set textContent(value) { fakeDomWrites += 1; this.children = []; this.ownText = String(value) }
  getAttribute(name) { return this.attributes.get(name) ?? null }
  setAttribute(name, value) { this.attributes.set(name, String(value)) }
  appendChild(child) { fakeDomWrites += 1; child.parent = this; this.children.push(child); return child }
  insertBefore(child, ref) { fakeDomWrites += 1; child.parent = this; this.children.splice(this.children.indexOf(ref), 0, child); return child }
  querySelector(selector) {
    if (selector === 'kbd') {
      for (const child of this.children) {
        if (child.tagName === 'KBD') return child
        const found = child.querySelector('kbd')
        if (found !== null) return found
      }
      return null
    }
    const scoped = selector.match(/^:scope > \.(.+)$/)
    if (scoped !== null) return this.children.find(child => child.classList.contains(scoped[1])) ?? null
    throw new Error(`假 DOM 不支持这个选择器：${selector}`)
  }
}

test('会话菜单装饰写一遍就停：再装饰同一项一处 DOM 都不写，自己加的字母不被当成 DSH 的提示藏掉', () => {
  // r18 整页验收：打开会话菜单后页面卡住。观察器被每一次写入唤醒，装饰函数每次都把同一个字母重写一遍，又唤醒观察器。
  const saved = globalThis.document
  globalThis.document = { createElement: tag => new FakeElement(tag) }
  try {
    const item = new FakeElement('button')
    item.appendChild(new FakeElement('span'))
    item.appendChild(new FakeElement('span', { className: '_itemLabel_x1', text: '重命名' }))
    const hint = item.appendChild(new FakeElement('span'))
    hint.appendChild(new FakeElement('kbd', { text: '⌥⌘R' }))
    fakeDomWrites = 0
    sessionKeysDecorateItem(item)
    assert.ok(fakeDomWrites > 0)
    assert.equal(hint.classList.contains('dwb-menu-key-hidden'), true, 'DSH 原来的提示栏藏起来')
    const badges = () => item.children.filter(child => child.classList.contains('dwb-menu-key'))
    assert.equal(badges().length, 1)
    assert.equal(badges()[0].textContent, 'R')
    assert.equal(item.dataset.dwbMenuKey, 'R')
    // 第一次的写入会唤醒观察器，它再装饰一遍：这一遍必须一处都不写，循环才会停。
    fakeDomWrites = 0
    sessionKeysDecorateItem(item)
    sessionKeysDecorateItem(item)
    assert.equal(fakeDomWrites, 0, '再装饰不写 DOM')
    assert.equal(badges().length, 1)
    assert.equal(badges()[0].classList.contains('dwb-menu-key-hidden'), false, '自己的字母不被当成旧提示藏掉')
  } finally {
    globalThis.document = saved
  }
})
