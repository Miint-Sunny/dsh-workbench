/** 用量主页的客户端：页面上看得见的数字、排序、格子位置和字典是否齐全，以及明细表刷新后的展开状态（替身 React）。页面本身在真实 DSH 里核对。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  usageProviderName, usageTokens, usageMoney, usagePercent, usageZ, usagePValue, usageVitalOrder, usageVerdict, usageVitalTone,
  usageHeatLevel, usageGapLabel, usageCacheLifeMinutes,
  usageResetTime, usageCompParts, usageRateLimitUpstream, usageCountList, usageBalanceBlock, usageBalanceText,
  usageMissLever, usageLocalMonthDay, usageSpendGroups,
  usageCardShouldRead, usageSessionFinished, usageCardToday, usageCardPlans, usageLocalMidnight, usageCardEscapeAction, USAGE_CARD_MIN_GAP_MS,
  usageQuotaPercent,
} from '../src/client/usage-model.js'
import { USAGE_RANGES } from '../src/client/usage-charts.js'
import { USAGE_ZH, USAGE_EN } from '../src/client/usage-copy.js'

const usageClientFiles = ['../src/client/usage.js', '../src/client/usage-chart-view.js']

test('数字格式：token 缩写、金额、比例，没有值时都是破折号', () => {
  assert.equal(usageTokens(55684130), '55.68M')
  assert.equal(usageTokens(635000), '635k')
  assert.equal(usageTokens(1349), '1.3k')
  assert.equal(usageTokens(999), '999')
  assert.equal(usageMoney(15.1575), '¥15.16')
  assert.equal(usageMoney(0.0417, 3), '¥0.042')
  assert.equal(usagePercent(0.85), '85.0%')
  for (const text of [usageTokens(null), usageMoney(null), usagePercent(null), usageZ(null)]) assert.equal(text, '—')
})

test('z 和 p 的写法：z 带符号，p 省掉小数点前的 0', () => {
  assert.equal(usageZ(5.33), '+5.3')
  assert.equal(usageZ(-1.72), '-1.7')
  assert.equal(usagePValue(4e-13), 'p < .001')
  assert.equal(usagePValue(0.0526), 'p = .053')
  assert.equal(usagePValue(0.874), 'p = .87')
  assert.equal(usagePValue(undefined), '')
})

test('监控：偏离最大的排最上面，没有基线的排最后；结论只数宿主标的异常', () => {
  const vitals = [
    { key: 'c', z: 2.8, anomaly: false },
    { key: 'retry', z: 22.3, anomaly: true },
    { key: 'tps', z: -4.1, anomaly: true },
    { key: 'hit', z: null, anomaly: false },
  ]
  assert.deepEqual(usageVitalOrder(vitals).map(vital => vital.key), ['retry', 'tps', 'c', 'hit'])
  assert.deepEqual(vitals.map(vital => vital.key), ['c', 'retry', 'tps', 'hit'], '不改接口给的数组')
  assert.deepEqual(usageVerdict(vitals), { bad: 2, ok: 2, serious: true })
  assert.deepEqual(usageVerdict([{ key: 'tps', anomaly: true }]), { bad: 1, ok: 0, serious: false })
})

test('监控行按 |z| 分亮度档', () => {
  assert.equal(usageVitalTone(null), 'none')
  assert.equal(usageVitalTone(undefined), 'none')
  assert.deepEqual([0, 0.99, -0.5].map(usageVitalTone), ['low', 'low', 'low'])
  assert.deepEqual([1, 1.99, -1.5].map(usageVitalTone), ['mid', 'mid', 'mid'])
  assert.deepEqual([2, 2.9, -2, 3, -22.3].map(usageVitalTone), ['strong', 'strong', 'strong', 'strong', 'strong'])
})

test('请求间隔分桶的标签和缓存有效期', () => {
  assert.deepEqual(usageGapLabel({ fromSeconds: 0, toSeconds: 60 }), { kind: 'under', a: 1, unit: 'minute' })
  assert.deepEqual(usageGapLabel({ fromSeconds: 60, toSeconds: 300 }), { kind: 'range', a: 1, b: 5, unit: 'minute' })
  assert.deepEqual(usageGapLabel({ fromSeconds: 3600, toSeconds: 5400 }), { kind: 'range', a: 1, b: 1.5, unit: 'hour' })
  assert.deepEqual(usageGapLabel({ fromSeconds: 43200, toSeconds: null }), { kind: 'over', a: 12, unit: 'hour' })
  const gaps = [
    { toSeconds: 1800, p50: 98 },
    { toSeconds: 3000, p50: 99 },
    { toSeconds: 3600, p50: 0 },
    { toSeconds: 5400, p50: null },
  ]
  assert.equal(usageCacheLifeMinutes(gaps), 50)
  assert.equal(usageCacheLifeMinutes([{ toSeconds: 60, p50: 0 }]), null)
  assert.equal(usageCacheLifeMinutes([{ toSeconds: null, p50: 90 }]), null, '最长的分桶也命中，说不出有效期')
})

test('额度重置时间：今天只写时分，别的日子带月日，坏值是空串', () => {
  const now = new Date(2026, 10, 6, 7, 30).getTime()
  assert.equal(usageResetTime(new Date(2026, 10, 6, 19, 46).toISOString(), now), '19:46')
  assert.equal(usageResetTime(new Date(2026, 10, 8, 2, 5).toISOString(), now), '11-08 02:05')
  assert.equal(usageResetTime(undefined, now), '')
  assert.equal(usageResetTime('不是时间', now), '')
})

test('上下文构成从大到小，缺的部分算 0', () => {
  const parts = usageCompParts({ tools: 5, res: 9, msg: 1 })
  assert.deepEqual(parts.slice(0, 3).map(part => part.key), ['res', 'tools', 'msg'])
  assert.equal(parts.length, 7)
  assert.equal(usageCompParts(undefined).every(part => part.v === 0), true)
})

test('RATE_LIMIT 只有次数和上游原因对得上才说「全部来自上游」', () => {
  assert.equal(usageRateLimitUpstream({ codes: { RATE_LIMIT: 36 }, why: { overloaded: 15, endpoint_unavailable: 21 } }), true)
  assert.equal(usageRateLimitUpstream({ codes: { RATE_LIMIT: 36 }, why: { overloaded: 15 } }), false)
  assert.equal(usageRateLimitUpstream({ codes: { TIMEOUT: 2 }, why: {} }), false)
  assert.equal(usageCountList({ TIMEOUT: 2, overloaded: 15 }), 'overloaded 15 · TIMEOUT 2')
  assert.equal(usageCountList(undefined), '')
})

test('最大来源：心跳唤醒是超过 1 小时的一部分，只和其余原因比', () => {
  const base = { missX: 6.84, T: { c: 10.69 } }
  const missBy = [{ why: 'gap-over-1h', x: 4.8 }, { why: 'first-request', x: 1.17 }]
  assert.deepEqual(usageMissLever({ ...base, missBy, wakeInfo: { n: 101, extra: 4.45 } }), { kind: 'wake', top: 4.45 })
  assert.deepEqual(usageMissLever({ ...base, missBy, wakeInfo: { n: 2, extra: 0.1 } }), { kind: 'reason', reason: 'gap-over-1h', top: 4.8 })
  assert.deepEqual(usageMissLever({ ...base, missBy, wakeInfo: { n: 0, extra: 0 } }), { kind: 'reason', reason: 'gap-over-1h', top: 4.8 })
  assert.equal(usageMissLever({ missX: 0, T: { c: 1 }, missBy, wakeInfo: { n: 0, extra: 0 } }), null)
  assert.equal(usageMissLever({ missX: 1, T: { c: 0 }, missBy, wakeInfo: { n: 0, extra: 0 } }), null)
})

test('余额起算日按本机时区，不按 UTC', () => {
  assert.equal(usageLocalMonthDay(new Date(2026, 9, 13, 0, 30).getTime()), '10-13')
})

test('余额块：人民币在前，差额等于余额减少减本机估算；什么都没有时不显示', () => {
  const quota = {
    queriedAt: 5,
    providers: [
      { id: 'deepseek-official', name: 'DeepSeek', state: 'ok', balances: [{ currency: 'USD', total: '380.27' }, { currency: 'CNY', total: '120.5' }] },
      { id: 'opencode-go', name: 'OpenCode Go', state: 'ok', windows: [{ key: '5h', percent: 12 }] },
      { id: 'zai-coding-cn', name: 'GLM Coding Plan', state: 'rate-limited', stale: true, queriedAt: 3, plan: 'pro', windows: [{ key: 'week', percent: 93 }] },
    ],
    spend: { cny: 560.5, since: 1 },
  }
  const block = usageBalanceBlock(quota, { c: 0.5 })
  assert.deepEqual(block.balances.map(balance => balance.currency), ['CNY', 'USD'])
  assert.deepEqual(block.gap, { since: 1, spend: 560.5, local: 0.5, other: 560 })
  assert.deepEqual(block.plans.map(plan => plan.name), ['OpenCode Go', 'GLM Coding Plan pro'])
  assert.deepEqual(block.problems, [{ id: 'zai-coding-cn', name: 'GLM Coding Plan', state: 'rate-limited', stale: true, queriedAt: 3 }])
  assert.equal(usageBalanceBlock(quota, null).gap, null, '本机估算读不到时不算差额')
  assert.equal(usageBalanceBlock({ ...quota, spend: null }, { c: 1 }).gap, null, '还没观察到余额减少时不算差额')
  assert.equal(usageBalanceBlock({ ...quota, spend: { cny: 0, since: 1 } }, { c: 0 }).gap, null, '两边都是 0 时不列')
  assert.equal(usageBalanceBlock({ ...quota, spend: { cny: 0, since: 1 } }, { c: 0.5 }).gap.other, 0, '余额接口比本机估算慢时不写负数')
  const official = balances => ({ providers: [{ id: 'deepseek-official', name: 'DeepSeek', state: 'ok', balances }], spend: null })
  assert.deepEqual(usageBalanceBlock(official([{ currency: 'USD', total: '0.00' }, { currency: 'CNY', total: '380.27' }]), null).balances.map(balance => balance.currency), ['CNY'], '余额为 0 的币种不列')
  assert.deepEqual(usageBalanceBlock(official([{ currency: 'USD', total: '0.00' }, { currency: 'CNY', total: '0.00' }]), null).balances.map(balance => balance.currency), ['CNY'], '全是 0 时留人民币')
  assert.equal(usageBalanceBlock({ providers: [], spend: null }, null), null, '一家密钥都没配')
  assert.deepEqual(usageBalanceBlock({ providers: [{ id: 'x', name: 'X', state: 'unreachable', stale: false }], spend: null }, null).problems[0].stale, false, '查不到时也要说')
  assert.equal(usageBalanceText({ currency: 'CNY', total: '120.5' }), '¥120.50')
  assert.equal(usageBalanceText({ currency: 'USD', total: '380.27' }), 'USD 380.27')
})

test('卡片什么时候读：第一次一定读，窗口不在前台不读，有会话结束才读，至少隔一分钟，换了一天要读', () => {
  const now = new Date(2026, 10, 6, 15, 0).getTime()
  const later = gap => ({ readAt: now - gap, now })
  assert.equal(usageCardShouldRead({ readAt: null, dirty: false, focused: false, now }), true)
  assert.equal(usageCardShouldRead({ ...later(3600e3), dirty: true, focused: false }), false)
  assert.equal(usageCardShouldRead({ ...later(3600e3), dirty: false, focused: true }), false, '没有新东西就不读')
  assert.equal(usageCardShouldRead({ ...later(USAGE_CARD_MIN_GAP_MS - 1), dirty: true, focused: true }), false)
  assert.equal(usageCardShouldRead({ ...later(USAGE_CARD_MIN_GAP_MS), dirty: true, focused: true }), true)
  const yesterday = new Date(2026, 10, 5, 23, 59).getTime()
  assert.equal(usageCardShouldRead({ readAt: yesterday, dirty: false, focused: true, now: new Date(2026, 10, 6, 0, 1).getTime() }), true)
})

test('有会话结束：运行中变成不在运行才算，刚开始和一直在跑都不算', () => {
  const run = running => ({ running })
  assert.equal(usageSessionFinished(new Map([['a', run(true)]]), new Map([['a', run(false)]])), true)
  assert.equal(usageSessionFinished(new Map([['a', run(false)]]), new Map([['a', run(true)]])), false)
  assert.equal(usageSessionFinished(new Map([['a', run(true)]]), new Map([['a', run(true)]])), false)
  assert.equal(usageSessionFinished(new Map(), new Map([['a', run(false)]])), false)
})

// feat#289 改了额度：原来每家只写用得最多的一个窗口（并列时取接口返回的第一个），现在 5 小时和本周都写，本月只在用量主页。
test('卡片的数字：今天的值来自监控，异常项数和页面的结论一致；额度写 5 小时和本周，只有本月的那一家不上卡片', () => {
  const vitals = [{ key: 'token', x: 5540000 }, { key: 'req', x: 113 }, { key: 'c', x: 0.87 }, { key: 'hit', x: 91.6 }, { key: 'retry', x: 29, anomaly: true }, { key: 'ttft', x: null, anomaly: true }]
  assert.deepEqual(usageCardToday({ vitals, baselineDays: 14, todayInfo: { priceMissing: ['MiniMax-M4'] } }),
    { tokens: 5540000, requests: 113, cost: 0.87, bad: 2, serious: true, hit: 91.6, anomalies: ['retry', 'ttft'], priceMissing: ['MiniMax-M4'], baselineDays: 14 })
  assert.deepEqual(usageCardToday({ vitals: [] }), { tokens: 0, requests: 0, cost: 0, bad: 0, serious: false, hit: null, anomalies: [], priceMissing: [], baselineDays: null })
  const windows = [{ key: '5h', percent: 0 }, { key: 'week', percent: 94, resetsAt: '2026-12-08T01:00:00Z' }, { key: 'month', percent: 99 }]
  assert.deepEqual(usageCardPlans([{ id: 'g', name: 'GLM', windows }]), [{ id: 'g', name: 'GLM', h5: { percent: 0 }, week: { percent: 94, resetsAt: '2026-12-08T01:00:00Z' } }])
  assert.deepEqual(usageCardPlans([{ id: 'o', name: 'Go', windows: [{ key: 'week' }] }]), [{ id: 'o', name: 'Go', week: { percent: 0 } }])
  assert.deepEqual(usageCardPlans([{ id: 'm', name: 'Monthly', windows: [{ key: 'month', percent: 40 }] }]), [], '只有本月的不上卡片')
  assert.equal(usageLocalMidnight(new Date(2026, 10, 6, 15, 30, 12).getTime()), new Date(2026, 10, 6).getTime())
})

test('按 Esc：先收卡片，再回到会话；对话框和菜单优先，输入框里的 Esc 不抢，除非鼠标停在卡片上', () => {
  const base = { open: false, pageActive: false, hovering: false, typing: false, blocked: false }
  assert.equal(usageCardEscapeAction({ ...base, open: true }), 'collapse')
  assert.equal(usageCardEscapeAction({ ...base, open: true, pageActive: true }), 'collapse', '两样都开着时先收卡片')
  assert.equal(usageCardEscapeAction({ ...base, pageActive: true }), 'close-page')
  assert.equal(usageCardEscapeAction(base), null)
  assert.equal(usageCardEscapeAction({ ...base, open: true, blocked: true }), null)
  assert.equal(usageCardEscapeAction({ ...base, open: true, typing: true }), null)
  assert.equal(usageCardEscapeAction({ ...base, open: true, typing: true, hovering: true }), 'collapse')
})

test('用量的文字写「今日」，不写「今天」', () => {
  for (const [key, text] of Object.entries(USAGE_ZH)) assert.ok(!text.includes('今天'), `${key}：${text}`)
  assert.equal(USAGE_ZH['usage.card.today'], '今日用量')
})

test('字典：中英文的键一样，占位符一样，页面用到的键都有', () => {
  assert.deepEqual(Object.keys(USAGE_EN).sort(), Object.keys(USAGE_ZH).sort())
  const holes = text => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort()
  for (const key of Object.keys(USAGE_ZH)) assert.deepEqual(holes(USAGE_EN[key]), holes(USAGE_ZH[key]), key)
  assert.equal(USAGE_ZH['usage.heat.months'].split(',').length, 12)
  assert.equal(USAGE_EN['usage.heat.months'].split(',').length, 12)
  const source = usageClientFiles.map(file => readFileSync(new URL(file, import.meta.url), 'utf8')).join('\n')
  const used = [...source.matchAll(/\bt\('(usage\.[\w.-]+)'/g)].map(match => match[1])
  assert.ok(used.length > 50)
  for (const key of used) assert.ok(key in USAGE_ZH, key)
  // 拼出来的键逐类查：接口给的代码都要有文字。
  for (const key of ['token', 'c', 'req', 'hit', 'ttft', 'tps', 'ctx', 'retry']) assert.ok(`usage.vital.${key}` in USAGE_ZH, key)
  for (const key of ['gap-over-1h', 'first-request', 'resume', 'system-changed', 'tools-changed', 'other']) assert.ok(`usage.miss.${key}` in USAGE_ZH, key)
  for (const key of ['tools', 'res', 'reas', 'msg', 'inject', 'sys', 'comp']) assert.ok(`usage.comp.${key}` in USAGE_ZH, key)
  for (const key of ['all', 'whale', 'other']) assert.ok(`usage.scope.${key}` in USAGE_ZH, key)
  for (const key of USAGE_RANGES) {
    assert.ok(`usage.range.${key}` in USAGE_ZH, key)
    assert.ok(`usage.chart.title.${key}` in USAGE_ZH, key)
  }
  for (const key of ['auth-failed', 'rate-limited', 'unreachable', 'unexpected']) assert.ok(`usage.quota.state.${key}` in USAGE_ZH, key)
})

test('费用构成的分组行：只列有会话的分组，有会话的不到两组时整块不列', () => {
  const whale = { id: 'whale', c: 0, req: 0, s: 0 }
  const other = { id: 'other', c: 0.4, req: 12, s: 3 }
  assert.deepEqual(usageSpendGroups([whale, other]), [], '没有小鲸鱼会话的人不出「小鲸鱼 0 个请求」')
  const used = { ...whale, c: 1.2, req: 40, s: 1 }
  assert.deepEqual(usageSpendGroups([used, other]), [used, other])
  assert.deepEqual(usageSpendGroups([used, { ...other, c: 0, req: 0, s: 0 }]), [], '只有一组时和上面的合计重复')
  const extra = { id: 'team', c: 0.1, req: 2, s: 1 }
  assert.deepEqual(usageSpendGroups([whale, extra, other]), [extra, other], '自己配的分组照样按顺序列')
})

test('页面不轮询：客户端代码里没有定时器', () => {
  const source = usageClientFiles.map(file => readFileSync(new URL(file, import.meta.url), 'utf8')).join('\n')
  assert.equal(/setInterval|setTimeout|requestAnimationFrame/.test(source), false)
})

test('提供方名称保留自定义 ID，只有缺失 ID 使用本地化未知值', () => {
  assert.equal(usageProviderName('custom-a', '未知'), 'custom-a')
  assert.equal(usageProviderName('custom-b', '未知'), 'custom-b')
  assert.equal(usageProviderName('deepseek-official', '未知'), 'DeepSeek')
  assert.equal(usageProviderName(null, '未知'), '未知')
  assert.equal(usageProviderName('', '未知'), '未知')
})

// ---------- 明细表（替身 React 里跑构建好的 lib/client.js） ----------

/** 明细表的一行：统计值随 n 变，刷新后同一行换成新的对象和新数字。 */
function usageDetailRow(identity, n) {
  const stats = { n: 3, p50: n, p90: n * 2, p99: n * 3 }
  return {
    ...identity, ws: '~/w', preset: null, deleted: false, req: n, tokens: n * 1000, c: n / 10, hit: 0.5,
    ttft: stats, tps: stats, context: stats, output: stats, retries: 0, errors: 0, z: 0.5, baselineN: 7,
    todayTokens: n * 100, median: 90, anomaly: false, reasons: {},
  }
}

async function openDetails(t, view, rows) {
  const { loadClient, textOf } = await import('./react-harness.mjs')
  const client = loadClient(new URL('../lib/client.js', import.meta.url))
  client.set('usageT', (key, params) => (params === undefined ? key : `${key} ${JSON.stringify(params)}`))
  const react = client.react
  const Table = client.get('UsageDetailTable')
  const render = list => react.React.createElement(Table, { view, data: { windowN: 30, priceMissing: [], breakdown: { [view]: list } } })
  react.mount(render(rows))
  t.after(() => react.unmount())
  return {
    async open(name) {
      react.fire(react.one(node => node.props.className === 'dwb-us-detail-name' && textOf(node) === name, `「${name}」那一行`), 'onClick')
      await react.settle()
    },
    async refresh(list) {
      react.update(render(list))
      await react.settle()
    },
    expanded: () => react.all(node => node.props.className === 'dwb-us-detail-expanded').map(node => textOf(node.children[0])),
  }
}

test('C 批用量明细：会话行展开后刷新，换成新数据也保持展开，那一行没了才收起', async (t) => {
  const ui = await openDetails(t, 'sessions', [usageDetailRow({ id: 's1', name: '整理文档' }, 1), usageDetailRow({ id: 's2', name: '写周报' }, 2)])
  await ui.open('整理文档')
  assert.deepEqual(ui.expanded(), ['整理文档'])
  await ui.refresh([usageDetailRow({ id: 's1', name: '整理文档' }, 5), usageDetailRow({ id: 's2', name: '写周报' }, 2)])
  assert.deepEqual(ui.expanded(), ['整理文档'])
  await ui.refresh([usageDetailRow({ id: 's2', name: '写周报' }, 2)])
  assert.deepEqual(ui.expanded(), [])
})

test('C 批用量明细：模型行按名字认，刷新后保持展开', async (t) => {
  const ui = await openDetails(t, 'models', [usageDetailRow({ name: 'deepseek-v4' }, 1), usageDetailRow({ name: 'glm-5' }, 2)])
  await ui.open('deepseek-v4')
  await ui.refresh([usageDetailRow({ name: 'glm-5' }, 3), usageDetailRow({ name: 'deepseek-v4' }, 4)])
  assert.deepEqual(ui.expanded(), ['deepseek-v4'])
})

// ---------- 按请求间隔的缓存命中：末尾「添加工具后」那一行（feat#273，替身 React 里挂载整个用量页） ----------

/** 挂载用量页，取「按请求间隔的缓存命中」那一块的子节点：类名（没有类名的写标签名）、文字和条的样式。 */
async function gapsPanel(afterTools, dictionary = USAGE_ZH) {
  const { mountUsagePage } = await import('./usage-page-harness.mjs')
  const { pageOverview } = await import('./fixtures/usage/page-data.mjs')
  const { textOf } = await import('./react-harness.mjs')
  const data = pageOverview()
  // 前四档（50 分钟以内）命中、之后不命中，页面就写出「缓存有效期约 50 分钟」，看新的一行在它上面。
  data.gaps = data.gaps.map((gap, index) => ({ ...gap, n: 10, p50: index < 4 ? 95 : 5 }))
  if (afterTools === undefined) delete data.afterTools
  else data.afterTools = afterTools
  const { react } = await mountUsagePage(data, { dictionary })
  const panel = react.one(node => node.props.className === 'dwb-us-pan' && textOf(node.children[0]).startsWith(dictionary['usage.gaps.title']), '按请求间隔那一块')
  return panel.children.filter(child => typeof child !== 'string').map(node => {
    const kind = node.props.className ?? node.type
    return { kind, text: textOf(node), bar: kind.startsWith('dwb-us-gb') ? node.children[1].children[0].props.style : undefined }
  })
}
const NINE = Array(9).fill('dwb-us-gb')

test('feat#273 添加过工具时，九档下面一条分隔线，再一行「添加工具后」：中位数的条、百分比和 n', async () => {
  const parts = await gapsPanel({ n: 14, p50: 21.4 })
  assert.deepEqual(parts.map(part => part.kind), ['h6', ...NINE, 'dwb-us-div', 'dwb-us-gb added', 'dwb-us-cap'])
  assert.equal(parts[12].text, '缓存有效期约 50 分钟。')
  const added = parts[11]
  assert.equal(added.text, '添加工具后21%n = 14')
  assert.deepEqual(added.bar, { width: '21.4%', background: 'var(--dwb-us-accent)' }, '不到 50% 用蓝')
  assert.deepEqual((await gapsPanel({ n: 3, p50: 80 }))[11].bar, { width: '80.0%', background: 'var(--dwb-us-g1)' }, '高于 50% 用灰')
  assert.equal((await gapsPanel({ n: 2, p50: 50 }))[11].bar.background, 'var(--dwb-us-accent)', '正好 50% 和上面各档一样算蓝')
  assert.equal((await gapsPanel({ n: 1, p50: 0 }))[11].bar.width, '0.6%', '0% 也留一点条，和上面各档一样')
})

test('feat#273 近 N 天没有添加过工具（n = 0 或接口没给）时，分隔线和这一行都不画', async () => {
  for (const afterTools of [{ n: 0, p50: null }, undefined]) {
    assert.deepEqual((await gapsPanel(afterTools)).map(part => part.kind), ['h6', ...NINE, 'dwb-us-cap'], JSON.stringify(afterTools))
  }
})

test('feat#273 英文界面的那一行', async () => {
  const added = (await gapsPanel({ n: 14, p50: 21 }, USAGE_EN)).find(part => part.kind === 'dwb-us-gb added')
  assert.equal(added.text, `${USAGE_EN['usage.gaps.afterTools']}21%n = 14`)
})

// ---------- feat#289 今日用量卡片展开后的行（样稿 docs/mocks/2026-12-05-今日用量卡片.html 第二版） ----------

/** 卡片测试里的「现在」：本机时区 2026-12-05 09:36。卡片按它判断重置时间是不是今天，不读真实时钟（跨午夜那一瞬会错一天）。 */
const CARD_NOW = new Date(2026, 11, 5, 9, 36).getTime()

/** 加载网页包，用中文词典取卡片的行。 */
async function cardRows(facts) {
  const { loadClient } = await import('./react-harness.mjs')
  const { usageTranslator } = await import('./usage-page-harness.mjs')
  const client = loadClient(new URL('../lib/client.js', import.meta.url))
  client.set('usageT', usageTranslator(USAGE_ZH))
  client.set('usageResetTime', iso => usageResetTime(iso, CARD_NOW))
  return { rows: client.get('usageCardRows')(facts), client }
}
const localIso = (date, hours, minutes) => { const at = new Date(date); at.setHours(hours, minutes, 0, 0); return at.toISOString() }
const CARD_TODAY = { tokens: 20260000, requests: 269, cost: 0, bad: 3, serious: false, hit: 91.6, anomalies: ['token', 'req', 'ctx'], priceMissing: ['MiniMax-M4', 'glm-5.4'], baselineDays: 14 }
const CARD_PLANS = [
  { id: 'glm', name: 'GLM Coding Plan', windows: [{ key: '5h', percent: 0 }, { key: 'week', percent: 3, resetsAt: localIso(new Date(2030, 11, 8), 9, 0) }] },
  { id: 'mm', name: 'MiniMax M Plan', windows: [{ key: '5h', percent: 100, resetsAt: localIso(new Date(CARD_NOW), 14, 20) }, { key: 'week', percent: 83, resetsAt: localIso(new Date(2030, 11, 8), 9, 0) }] },
  { id: 'go', name: 'OpenCode Go', windows: [{ key: 'week', percent: 12 }, { key: 'month', percent: 40 }] },
  { id: 'month', name: 'Monthly Plan', windows: [{ key: 'month', percent: 70 }] },
]
const shown = row => [row.label, row.value ?? row.parts?.map(part => part.text + (part.tone ? `(${part.tone})` : '')).join(' · ') ?? '']

test('feat#289 卡片：每行一个短的值；额度两个百分比各自着色；本月只有的那一家不出现', async () => {
  const { rows } = await cardRows({ today: CARD_TODAY, extra: { block: { balances: [], plans: CARD_PLANS, problems: [] }, official: null }, period: undefined, queried: '05:36' })
  assert.deepEqual(rows.map(shown), [
    ['3 项异常', ''], ['模型请求', '269'], ['缓存命中', '92%'], ['估算费用', '未计价'],
    ['额度', '5 小时 · 本周'], ['GLM Coding Plan', '0% · 3%'], ['MiniMax M Plan', '100%(serious) · 83%(warn)'], ['OpenCode Go', '— · 12%'],
    ['查询于 05:36', ''],
  ])
  assert.deepEqual(rows.filter(row => row.gap).map(row => row.key), ['quota', 'queried'])
})

test('feat#289 卡片：重置时间、异常是哪几项、哪些模型没有价格放进悬停提示', async () => {
  const { rows } = await cardRows({ today: CARD_TODAY, extra: { block: { balances: [], plans: CARD_PLANS, problems: [] }, official: null }, period: undefined, queried: '05:36' })
  const tips = Object.fromEntries(rows.filter(row => row.tip !== undefined).map(row => [row.key, row.tip]))
  assert.deepEqual(tips, {
    bad: 'Token、模型请求、上下文\n偏离近 14 天基线',
    cost: '未计价：MiniMax-M4、glm-5.4',
    'plan-glm': 'GLM Coding Plan\n5 小时 0%\n本周 3% · 12-08 09:00 重置',
    'plan-mm': 'MiniMax M Plan\n5 小时 已用尽 · 14:20 重置\n本周 83% · 12-08 09:00 重置',
    'plan-go': 'OpenCode Go\n本周 12%',
  })
  // 有一部分模型有价格：照写金额，提示仍列出没有价格的模型；都有价格时没有提示。
  const partial = (await cardRows({ today: { ...CARD_TODAY, cost: 0.42 }, extra: null, period: undefined, queried: undefined })).rows.find(row => row.key === 'cost')
  assert.deepEqual([partial.value, partial.tip], [usageMoney(0.42), '未计价：MiniMax-M4、glm-5.4'])
  const priced = (await cardRows({ today: { ...CARD_TODAY, cost: 0.42, priceMissing: [] }, extra: null, period: undefined, queried: undefined })).rows.find(row => row.key === 'cost')
  assert.deepEqual([priced.value, priced.tip], [usageMoney(0.42), undefined])
  // 还没有请求时缓存命中写破折号。
  assert.equal((await cardRows({ today: { ...CARD_TODAY, hit: null }, extra: null, period: undefined, queried: undefined })).rows.find(row => row.key === 'hit').value, '—')
})

test('fix#294 卡片：高峰时段和额度出错的那一家用「 · 」分隔，结尾不加句号', async () => {
  const queriedAt = new Date(2030, 11, 5, 7, 1).toISOString()
  const block = { balances: [{ currency: 'CNY', total: '374.76' }], plans: [], problems: [
    { id: 'kimi', name: 'Kimi', state: 'unreachable', stale: false },
    { id: 'glm', name: 'GLM Coding Plan', state: 'rate-limited', stale: true, queriedAt },
  ] }
  const { rows } = await cardRows({ today: null, extra: { block, official: null }, period: { peak: false, until: new Date(2030, 11, 8, 9, 0).getTime() }, queried: undefined })
  assert.deepEqual(rows.map(row => [row.label, row.tip]), [
    ['DeepSeek 余额', undefined], ['空闲时段 · 12-08 09:00 进入高峰', undefined],
    ['Kimi：无法连接', 'Kimi：无法连接'], ['GLM Coding Plan：请求过于频繁 · 显示 07:01 的数据', 'GLM Coding Plan：请求过于频繁 · 显示 07:01 的数据'],
  ])
})

test('feat#289 卡片的一行：有提示时套 DSH 的 ui.Tooltip（0.5 秒），没有提示时就是那一行', async (t) => {
  const { client, rows } = await cardRows({ today: CARD_TODAY, extra: { block: { balances: [], plans: CARD_PLANS, problems: [] }, official: null }, period: undefined, queried: '05:36' })
  const { textOf } = await import('./react-harness.mjs')
  const react = client.react
  const Row = client.get('UsageCardRow')
  const plan = rows.find(row => row.key === 'plan-mm')
  react.mount(react.React.createElement(Row, { row: plan }))
  t.after(() => react.unmount())
  const tip = react.one(node => node.type === 'ui.Tooltip', '提示')
  assert.deepEqual([tip.props.label, tip.props.delayMs], [plan.tip, 500])
  const line = react.one(node => node.props?.className === 'dwb-us-glance-row', '那一行')
  assert.equal(textOf(line), 'MiniMax M Plan100% · 83%')
  assert.deepEqual(react.all(node => node.type === 'span' && node.props['data-tone'] !== undefined).map(node => node.props['data-tone']), ['serious', 'warn'])
  react.update(react.React.createElement(Row, { row: rows.find(row => row.key === 'requests') }))
  await react.settle()
  assert.equal(react.all(node => node.type === 'ui.Tooltip').length, 0)
})

test('chore#295 额度没用尽不显示 100%：99.5% 写 99%，到 100% 才写「已用尽」并标红', async () => {
  assert.deepEqual([0, 3.2, 99.4, 99.5, 99.99, 100, 104.6].map(usageQuotaPercent), ['0%', '3%', '99%', '99%', '99%', '100%', '105%'])
  const plans = [{ id: 'z', name: 'GLM Coding Plan', windows: [{ key: '5h', percent: 99.5, resetsAt: localIso(new Date(CARD_NOW), 14, 20) }, { key: 'week', percent: 100 }] }]
  const { rows } = await cardRows({ today: CARD_TODAY, extra: { block: { balances: [], plans, problems: [] }, official: null }, period: undefined, queried: undefined })
  const row = rows.find(item => item.key === 'plan-z')
  assert.deepEqual(shown(row), ['GLM Coding Plan', '99%(warn) · 100%(serious)'])
  assert.equal(row.tip, 'GLM Coding Plan\n5 小时 99% · 14:20 重置\n本周 已用尽')
})
