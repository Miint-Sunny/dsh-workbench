/**
 * 会话快捷键（dsh-workbench/session-keys）的纯逻辑：字母对到哪个菜单项、这次按键算不算字母、
 * 侧边栏顺序里上一个／下一个和第几个是谁。DOM 的事在 session-keys.js，这里不碰。
 *
 * 每个功能行一个模块，由 scripts/build-client.mjs 按顺序拼进 lib/client.js：模块之间共用
 * 同一个作用域，所以本模块的顶层名字都带 SessionKeys／SESSION_KEYS 标记，不能和别的模块重名
 * （test/client-bundle.test.mjs 查这一条）。
 */

/**
 * 动作 id → 字母。DSH 的 MenuAction.id 只当 React key 用，渲染出来的 button[role="menuitem"]
 * 上没有它（见 session-keys.js 开头的说明），所以这一张表只在 DOM 真带上 id 时才用得上；
 * 认得的 id：官方会话菜单的 rename、fork、archive（dsh-client-ui-workspace 的
 * session-actions/context-menus.tsx），工作台「会话整理」的 mark-unread，删除项的 id 来自
 * 第三方插件 dsh-delete-session，没读到源码，按 delete、delete-session、session.delete 三种写法收。
 */
const SESSION_KEYS_LETTER_BY_ID = new Map([
  ['mark-unread', 'U'],
  ['rename', 'R'],
  ['fork', 'F'],
  ['archive', 'A'],
  ['unarchive', 'A'],
  ['delete', 'D'],
  ['delete-session', 'D'],
  ['session.delete', 'D'],
])

/**
 * 菜单项文案 → 字母（DOM 里没有动作 id 时按 DSH 自己的中英文文案认，整句相等才算）。
 * 中文和英文都取自 DSH 自己的词典（dsh-client-ui-workspace locales.ts）和工作台自己的词典
 * （src/client/organize.js 的 ORGANIZE_ZH／ORGANIZE_EN）。
 * 删除项来自第三方插件 dsh-delete-session，它的界面文案不在 App 包里（launcher 里只有宿主补丁），
 * 按「删除会话」「删除」和 Delete session、Delete 四种写法收；真机上若不是这几种写法，字母 D 不出现。
 */
const SESSION_KEYS_LETTER_BY_LABEL = new Map([
  // 工作台「会话整理」加的项：标为未读，已标着时写「取消未读标记」。
  ['标为未读', 'U'], ['取消未读标记', 'U'], ['Mark as unread', 'U'], ['Clear unread mark', 'U'],
  // DSH 官方会话菜单。
  ['重命名', 'R'], ['Rename', 'R'],
  ['分叉会话', 'F'], ['Fork session', 'F'],
  // 归档和取消归档是同一个动作的两种状态，都用 A。
  ['归档会话', 'A'], ['取消归档', 'A'], ['Archive session', 'A'], ['Unarchive session', 'A'],
  // 第三方插件 dsh-delete-session 的删除项。
  ['删除会话', 'D'], ['删除', 'D'], ['Delete session', 'D'], ['Delete', 'D'],
])

/**
 * 一个菜单项该显示哪个字母；认不出返回 undefined。
 * 先按动作 id 认（DOM 带 id 时），再按文案整句认。
 * @param {{id?: string, label?: string}} entry 菜单项的动作 id（可能没有）和文案。
 * @returns {'U' | 'R' | 'F' | 'A' | 'D' | undefined} 大写字母。
 */
export function sessionMenuLetter(entry) {
  const id = typeof entry?.id === 'string' ? entry.id.trim() : ''
  const byId = SESSION_KEYS_LETTER_BY_ID.get(id)
  if (byId !== undefined) return byId
  const label = typeof entry?.label === 'string' ? entry.label.trim() : ''
  return SESSION_KEYS_LETTER_BY_LABEL.get(label)
}

/**
 * 这次按键算不算菜单字母：只接单个字母，带 ⌘、⌃、⌥ 的不接，按住不放的重复键和输入法组字中的键也不接。
 * @param {{key?: string, ctrlKey?: boolean, altKey?: boolean, metaKey?: boolean, isComposing?: boolean, repeat?: boolean, keyCode?: number}} event keydown 事件。
 * @returns {string | undefined} 大写字母；不算字母返回 undefined。
 */
export function sessionMenuKeyLetter(event) {
  if (event === null || typeof event !== 'object') return undefined
  if (event.ctrlKey === true || event.altKey === true || event.metaKey === true) return undefined
  if (event.isComposing === true || event.repeat === true || event.keyCode === 229) return undefined
  const key = typeof event.key === 'string' ? event.key : ''
  if (!/^[A-Za-z]$/.test(key)) return undefined
  return key.toUpperCase()
}

/**
 * 侧边栏顺序里的上一个／下一个（到头绕回去）。当前会话不在列表里时：下一个取第一个，上一个取最后一个。
 * @param {string[]} ids 侧边栏从上到下的会话 id。
 * @param {string | undefined} currentId 当前会话 id。
 * @param {number} direction 1 下一个，-1 上一个。
 * @returns {string | undefined} 目标会话 id；列表为空返回 undefined。
 */
export function sidebarStepId(ids, currentId, direction) {
  if (!Array.isArray(ids) || ids.length === 0) return undefined
  const step = direction < 0 ? -1 : 1
  const at = ids.indexOf(currentId)
  if (at === -1) return step > 0 ? ids[0] : ids[ids.length - 1]
  return ids[(at + step + ids.length) % ids.length]
}

/**
 * 侧边栏顺序里的第 n 个（从 1 数起）。
 * @param {string[]} ids 侧边栏从上到下的会话 id。
 * @param {number} n 第几个，从 1 数起。
 * @returns {string | undefined} 目标会话 id；没有第 n 个返回 undefined。
 */
export function sidebarNthId(ids, n) {
  if (!Array.isArray(ids)) return undefined
  return Number.isInteger(n) && n >= 1 && n <= ids.length ? ids[n - 1] : undefined
}
