/**
 * 会话快捷键（dsh-workbench/session-keys 的网页部分，feat#316，照 Claude 桌面端 18.44023）。
 *
 * 一、会话右键菜单的字母键：菜单项右边 DSH 放快捷键提示的那一栏改成显示字母，菜单开着时按这个
 *    字母就执行这一项。U 标为未读或清除未读标记、R 重命名、F 分叉、A 归档、D 删除；DSH 没有钉住，
 *    P 不做。只接单个字母，带 ⌘、⌃、⌥ 的不接；只对这个菜单里现有、而且没禁用的项生效。方向键、
 *    回车、Esc、子菜单都照旧（DSH 的菜单自己只处理这几个键，没有字母跳转）。
 *    范围是会话的菜单：侧边栏会话行的右键和「···」按钮（kind 'session'）、会话头部的「更多操作」
 *    （kind 'sessionHeader'），都是 DSH 的同一个共享菜单。
 *
 * 二、全局快捷键：上一个／下一个会话（侧边栏顺序）、跳到侧边栏第 1–9 个会话、聚焦输入框。
 *    照 find.js、attention.js 的写法用 ctx.shortcuts.register，只声明桌面端的默认键。
 *
 * 字母键为什么不走 ctx.shortcuts.register：单字母没有修饰键，官方注册时过不了检查（输入区域里的
 * 字母是打字），而且它只在菜单开着的那一会儿有效。所以改成监听菜单自己的 DOM，按字母时点那一项。
 *
 * 找菜单项为什么按文案：DSH 的 MenuAction.id 只当 React key 用——dsh-client-ui-context-menu 的
 * View.tsx 把 id 交给组件库的 MenuEntry，组件库渲染成 button[role="menuitem"] 时不把 id 写进 DOM
 * （app.asar 里的 dsh-web-frontend/dist/assets/index-*.js 核对过）。所以 DOM 里没有动作 id，只能按
 * DSH 自己的中英文文案认；万一以后的版本把 id 写进 DOM，sessionMenuLetter 会先按 id 认。
 *
 * 每个功能行一个模块，由 scripts/build-client.mjs 按顺序拼进 lib/client.js：模块之间共用同一个
 * 作用域，所以本模块的顶层名字都带 SessionKeys／SESSION_KEYS 标记，不能和别的模块重名。
 */
import { sessionMenuLetter, sessionMenuKeyLetter, sidebarNthId, sidebarStepId } from './session-keys-model.js'
import { mainViewSessionId } from './features.js'
import { mountModuleStyle } from './style.js'

/** 本功能要的 DSH 服务（并进 main.js 的 INJECT，去重）。 */
const SESSION_KEYS_INJECT = ['shortcuts', 'contextMenus', 'uiWorkspace', 'conversation']

/** 本功能的中文界面文字；键以 `sessionKeys.` 开头，都是快捷键窗口里的名字。 */
const SESSION_KEYS_ZH = {
  'sessionKeys.previous': '上一个会话',
  'sessionKeys.next': '下一个会话',
  'sessionKeys.jump': '跳到侧边栏第 {n} 个会话',
  'sessionKeys.focusInput': '聚焦输入框',
}

/** 本功能的英文界面文字，键和 SESSION_KEYS_ZH 一一对应。 */
const SESSION_KEYS_EN = {
  'sessionKeys.previous': 'Previous session',
  'sessionKeys.next': 'Next session',
  'sessionKeys.jump': 'Go to session {n} in the sidebar',
  'sessionKeys.focusInput': 'Focus input',
}

/** 会话菜单的两种 target kind：侧边栏会话行（右键和「···」）、会话头部的「更多操作」。 */
const SESSION_KEYS_MENU_KINDS = new Set(['session', 'sessionHeader'])

/** 字母提示的类名，和 DSH 提示栏同一栏、同样式（见 SESSION_KEYS_CSS）。 */
const SESSION_KEYS_BADGE_CLASS = 'dwb-menu-key'

/** 原本显示全局快捷键的那一栏，字母顶替它以后藏起来。 */
const SESSION_KEYS_HIDDEN_CLASS = 'dwb-menu-key-hidden'

/** 跳到第 1–9 个会话的默认键（⌘1…9，Windows 是 Ctrl+1…9）；只声明桌面端。 */
const SESSION_KEYS_JUMP_DEFAULTS = {
  1: { 'desktop:macos': { code: 'Digit1', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit1', modifiers: ['primary'] } },
  2: { 'desktop:macos': { code: 'Digit2', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit2', modifiers: ['primary'] } },
  3: { 'desktop:macos': { code: 'Digit3', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit3', modifiers: ['primary'] } },
  4: { 'desktop:macos': { code: 'Digit4', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit4', modifiers: ['primary'] } },
  5: { 'desktop:macos': { code: 'Digit5', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit5', modifiers: ['primary'] } },
  6: { 'desktop:macos': { code: 'Digit6', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit6', modifiers: ['primary'] } },
  7: { 'desktop:macos': { code: 'Digit7', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit7', modifiers: ['primary'] } },
  8: { 'desktop:macos': { code: 'Digit8', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit8', modifiers: ['primary'] } },
  9: { 'desktop:macos': { code: 'Digit9', modifiers: ['primary'] }, 'desktop:windows': { code: 'Digit9', modifiers: ['primary'] } },
}

/**
 * 本功能自己的样式。字母提示取 DSH 菜单提示栏的取值（app.asar 里 index-*.css 的
 * ._shortcut_…：flex:none;margin-inline-start:auto，文字用 --dsw-alias-label-caption、11px/16px）。
 * 字母用自己这个类名，不在 DSH 的提示栏元素里，所以不受它「触屏且当前不是键盘操作时隐藏」那条规则
 * 影响，始终显示：会话菜单多半是用鼠标打开的，藏起来等于看不见。
 */
const SESSION_KEYS_CSS = `
.${SESSION_KEYS_BADGE_CLASS}{display:inline-flex;flex:none;align-items:center;gap:3px;margin-inline-start:auto;color:var(--dsw-alias-label-caption);font-size:11px;line-height:16px;white-space:nowrap}
.${SESSION_KEYS_BADGE_CLASS}>kbd{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;font:inherit}
.${SESSION_KEYS_HIDDEN_CLASS}{display:none}
`

// ---------- 菜单的 DOM ----------

/** 当前这一页的会话菜单根元素；不是会话菜单、正在收起、或子菜单开着时返回 null。 */
function sessionKeysMenuRoot() {
  if (typeof document === 'undefined') return null
  const root = document.querySelector('[data-context-menu]')
  if (root === null) return null
  // 子菜单整页显示时根菜单是 aria-hidden；子菜单侧着显示时另有一个 [data-submenu-layout] 面板。
  // 两种情况下用户看到的是子菜单，字母不接。
  if (root.getAttribute('aria-hidden') === 'true') return null
  if (document.querySelector('[data-submenu-layout]') !== null) return null
  return root
}

/** 按键的来源是不是可编辑的地方（输入框、文本区、可编辑的块）；是就不接字母。 */
function sessionKeysIsEditable(target) {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return target.isContentEditable === true || target.closest('[contenteditable="true"]') !== null
}

/**
 * 一个菜单项的动作 id、文案和 DSH 自己的提示栏。
 * 菜单项的结构是 [图标 span][文案 span][提示 span][勾或箭头]；提示栏是唯一带 kbd 的直接子 span。
 * @param {Element} item button[role="menuitem"]。
 * @returns {{id: string, label: string, hint: Element | null, labelSpan: Element | undefined}} 认菜单项要的东西。
 */
function sessionKeysItemParts(item) {
  // 自己插进去的字母提示既不是 DSH 的提示栏，也不是文案：再装饰一次时不能把它当成旧提示藏掉。
  const spans = [...item.children].filter(child => child.tagName === 'SPAN' && !child.classList.contains(SESSION_KEYS_BADGE_CLASS))
  const hint = spans.find(span => span.querySelector('kbd') !== null) ?? null
  const labelSpan = spans.find(span => span !== hint && typeof span.className === 'string' && span.className.includes('itemLabel'))
    ?? spans.find(span => span !== hint && (span.textContent ?? '').trim() !== '')
  return {
    id: item.getAttribute('data-action-id') ?? item.getAttribute('data-menu-id') ?? item.id ?? '',
    label: (labelSpan?.textContent ?? '').trim(),
    hint,
    labelSpan,
  }
}

/**
 * 给一个菜单项写上字母：藏掉 DSH 原来的提示栏，在文案后面放自己的。
 * 只在值不同时才写 DOM：菜单开着时看着 body 的观察器会被每一次写入唤醒，哪怕写的是同一个值，
 * 唤醒后又装饰一遍，就成了死循环，页面卡住（r18 整页验收发现，fix#317）。
 * @param {Element} item button[role="menuitem"]。
 */
export function sessionKeysDecorateItem(item) {
  const parts = sessionKeysItemParts(item)
  const letter = sessionMenuLetter(parts)
  if (letter === undefined) return
  if (parts.hint !== null && !parts.hint.classList.contains(SESSION_KEYS_HIDDEN_CLASS)) parts.hint.classList.add(SESSION_KEYS_HIDDEN_CLASS)
  let badge = item.querySelector(`:scope > .${SESSION_KEYS_BADGE_CLASS}`)
  if (badge === null) {
    badge = document.createElement('span')
    badge.className = SESSION_KEYS_BADGE_CLASS
    badge.setAttribute('aria-hidden', 'true')
    const kbd = document.createElement('kbd')
    kbd.textContent = letter
    badge.appendChild(kbd)
    // 放在文案后面、勾和箭头前面，和 DSH 提示栏原来的位置一样。
    if (parts.labelSpan !== undefined && parts.labelSpan.nextSibling !== null) item.insertBefore(badge, parts.labelSpan.nextSibling)
    else item.appendChild(badge)
  }
  if (badge.firstChild.textContent !== letter) badge.firstChild.textContent = letter
  if (item.dataset.dwbMenuKey !== letter) item.dataset.dwbMenuKey = letter
}

/** 给当前打开的会话菜单里认得出的项写上字母（认不出的不动，可以反复调）。 */
function sessionKeysDecorateMenu() {
  const root = sessionKeysMenuRoot()
  if (root === null) return
  for (const item of root.querySelectorAll('button[role="menuitem"]')) sessionKeysDecorateItem(item)
}

// ---------- 侧边栏顺序 ----------

/** 侧边栏从上到下的会话 id（折叠起来的分组在 DSH 里只有一个 overflow 行，那些会话不在 DOM 里）。 */
function sessionKeysSidebarIds() {
  if (typeof document === 'undefined') return []
  const area = document.querySelector('[data-sidebar-list-area]')
  if (area === null) return []
  const ids = []
  for (const row of area.querySelectorAll('[data-row-key^="session:"]')) {
    const id = (row.getAttribute('data-row-key') ?? '').slice('session:'.length)
    if (id !== '' && !ids.includes(id)) ids.push(id)
  }
  return ids
}

// ---------- 挂载 ----------

/**
 * 挂载本功能（插件页里这一行开着时调用）：菜单字母、菜单打开期间的装饰、上一个／下一个会话、
 * 跳到第 1–9 个会话、聚焦输入框；返回撤销函数，这一行关掉时撤掉全部。
 * @param {{ctx: object, store: object, t: Function}} app 入口上下文。
 * @returns {() => void} 撤销函数。
 */
export function applySessionKeys(app) {
  const { ctx } = app
  const t = app.t
  const disposers = [mountModuleStyle('dsh-workbench-session-keys', SESSION_KEYS_CSS)]
  const keep = dispose => { disposers.push(dispose) }

  // 菜单打开期间看着 body：菜单项是 React 渲染的，出来一批、换一批都要重新写字母。
  let observer = null
  const syncMenu = () => {
    const open = isSessionMenuOpen()
    if (open && observer === null && typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
      observer = new MutationObserver(() => { sessionKeysDecorateMenu() })
      observer.observe(document.body, { childList: true, subtree: true, characterData: true })
      sessionKeysDecorateMenu()
    } else if (!open && observer !== null) {
      observer.disconnect()
      observer = null
    }
  }
  const isSessionMenuOpen = () => {
    const target = ctx.contextMenus.active.getSnapshot()
    return target !== null && SESSION_KEYS_MENU_KINDS.has(target.kind)
  }
  const onKeyDown = event => {
    const letter = sessionMenuKeyLetter(event)
    if (letter === undefined) return
    if (sessionKeysIsEditable(event.target)) return
    // 现在开着的是不是会话的菜单（别的菜单不带字母，也不接）。
    if (!isSessionMenuOpen()) return
    const root = sessionKeysMenuRoot()
    if (root === null) return
    const item = [...root.querySelectorAll('button[role="menuitem"]')].find(node => node.dataset.dwbMenuKey === letter)
    // 菜单里没有这一项，或者这一项禁用了：不执行，也不拦这次按键。
    if (item === undefined) return
    if (item.disabled || item.getAttribute('aria-disabled') === 'true') return
    if (item.getAttribute('aria-haspopup') === 'menu') return
    event.preventDefault()
    event.stopPropagation()
    item.click()
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onKeyDown, true)
    disposers.push(() => { window.removeEventListener('keydown', onKeyDown, true) })
  }
  keep(ctx.effect(() => ctx.contextMenus.active.subscribe(syncMenu), '@miint-sunny/dsh-workbench/session-keys: menu watcher'))
  syncMenu()

  const currentId = () => mainViewSessionId(ctx.sessions.list.getSnapshot().byId)
  const modalOpen = context => context?.modal != null && context.modal !== 'sidebar'
  // 侧边栏里没有可去的会话（侧边栏收着、没有第 n 个）时不接这个键，让别的功能照常用它。
  const openSidebar = id => id === undefined ? { status: 'pass' } : { status: 'handled', run: () => { ctx.uiWorkspace.openSession(id) } }
  const step = direction => () => openSidebar(sidebarStepId(sessionKeysSidebarIds(), currentId(), direction))
  const jump = n => () => openSidebar(sidebarNthId(sessionKeysSidebarIds(), n))
  const focusInput = () => {
    const id = currentId()
    const binding = id === undefined ? undefined : ctx.sessions.binding(id)
    if (binding === undefined) return { status: 'pass' }
    return { status: 'handled', run: () => { ctx.conversation.input.for(binding.ctx).focus() } }
  }
  // 只声明桌面端的默认键：官方注册时会把全部平台的默认键都查一遍，查不过就抛错。
  const register = (id, label, defaults, resolve) => keep(ctx.effect(() => ctx.shortcuts.register({
    id, label, aliases: [], defaults, regions: ['page', 'editable'], modals: [],
    resolve: context => modalOpen(context) ? { status: 'pass' } : resolve(),
  }), `@miint-sunny/dsh-workbench/session-keys: ${id}`))
  register('dsh-workbench.session.previous', () => t('sessionKeys.previous'), {
    'desktop:macos': { code: 'BracketLeft', modifiers: ['primary', 'shift'] },
    'desktop:windows': { code: 'BracketLeft', modifiers: ['primary', 'shift'] },
  }, step(-1))
  register('dsh-workbench.session.next', () => t('sessionKeys.next'), {
    'desktop:macos': { code: 'BracketRight', modifiers: ['primary', 'shift'] },
    'desktop:windows': { code: 'BracketRight', modifiers: ['primary', 'shift'] },
  }, step(1))
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
    register(`dsh-workbench.session.jump${n}`, () => t('sessionKeys.jump', { n }), SESSION_KEYS_JUMP_DEFAULTS[n], jump(n))
  }
  register('dsh-workbench.focus.input', () => t('sessionKeys.focusInput'), {
    'desktop:macos': { code: 'KeyH', modifiers: ['primary', 'shift'] },
    'desktop:windows': { code: 'KeyH', modifiers: ['primary', 'shift'] },
  }, focusInput)

  return () => {
    for (const dispose of disposers.splice(0).reverse()) dispose()
    if (observer !== null) {
      observer.disconnect()
      observer = null
    }
  }
}
