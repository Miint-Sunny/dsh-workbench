import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { CURATED_CAPABILITIES, capabilityKey, capabilityKeys, knownCapabilities, withKnownCapabilities } from '../lib/model-settings/capabilities.js'
import { MODELS_DEV_CAPABILITIES } from '../lib/model-settings/capabilities-models-dev.js'
import { buildCapabilities, curatedConflicts, diffCapabilities, moduleText, normalizeModel } from '../scripts/model-capabilities.mjs'
import { adoptCandidate } from '../src/client/model-settings/models.js'
import { officialLine } from '../lib/compaction-policy.js'

/** DSH pi-ai 的推理档位（dsh-llm-pi-ai catalog.ts 的 THINKING_LEVEL_GATE）。 */
const DSH_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const validEfforts = efforts => Object.keys(efforts).length > 0 && Object.keys(efforts).every(level => DSH_LEVELS.includes(level))
  && Object.values(efforts).every(wire => typeof wire === 'string' && wire.length > 0) && Object.keys(efforts).some(level => level !== 'off')

test('models.dev 的一个模型换成能力：只取 effort 档位，none 是关思考；只能开关或按预算的不给档位', () => {
  const base = { reasoning: true, limit: { context: 1000000, output: 131072 }, modalities: { input: ['text', 'image', 'video', 'pdf'] } }
  assert.deepEqual(normalizeModel({ ...base, reasoning_options: [{ type: 'effort', values: ['none', 'low', 'high', 'max'] }] }),
    { contextWindow: 1000000, maxTokens: 131072, input: ['text', 'image'], reasoningEfforts: { off: 'none', low: 'low', high: 'high', max: 'max' } })
  assert.equal('reasoningEfforts' in normalizeModel({ ...base, reasoning_options: [{ type: 'toggle' }] }), false)
  assert.equal('reasoningEfforts' in normalizeModel({ ...base, reasoning_options: [{ type: 'budget_tokens' }] }), false)
  assert.equal('reasoningEfforts' in normalizeModel({ ...base, reasoning_options: [{ type: 'effort', values: ['none'] }] }), false, '只有 none 不算有档位')
  assert.equal('reasoningEfforts' in normalizeModel({ ...base, reasoning: false, reasoning_options: [{ type: 'effort', values: ['low'] }] }), false)
  assert.equal(normalizeModel({ limit: { context: 0 }, modalities: { input: ['image'] } }), undefined)
})

test('同一个模型在几家都有时原厂为准，先取没标 deprecated 的；键不分大小写、去掉厂商前缀', () => {
  const model = (id, context, status) => ({ id, limit: { context }, ...(status ? { status } : {}) })
  const api = {
    'opencode-go': { models: { a: model('minimax-m4', 999), b: model('only-go', 5) } },
    'minimax-cn': { models: { a: model('MiniMax-M4', 1000000) } },
    zhipuai: { models: { a: model('glm-old', 1, 'deprecated'), b: model('vendor/glm-x', 7) } },
    'zai-coding-plan': { models: { a: model('glm-old', 2) } },
  }
  assert.deepEqual(buildCapabilities(api), { 'glm-old': { contextWindow: 2 }, 'glm-x': { contextWindow: 7 }, 'minimax-m4': { contextWindow: 1000000 }, 'only-go': { contextWindow: 5 } })
})

test('官方文档那一层逐字段优先，没写的用 models.dev；带日期后缀的按前缀认；千问显式不预填档位', () => {
  const m4 = knownCapabilities('minimax/MiniMax-M4')
  assert.equal(m4.contextWindow, 1000000)
  assert.deepEqual(m4.reasoningEfforts, { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' })
  assert.equal('off' in m4.reasoningEfforts, false, 'M4 关不掉思考，传 none 或 disabled 返回 400')
  assert.equal(m4.maxTokens, MODELS_DEV_CAPABILITIES.models['minimax-m4']?.maxTokens, '官方文档没写的输出上限用 models.dev 的')
  assert.deepEqual(knownCapabilities('doubao-seed-2-1-pro-260915').reasoningEfforts, { off: 'minimal', low: 'low', medium: 'medium', high: 'high' })
  assert.deepEqual(knownCapabilities('glm-5.2').reasoningEfforts, { off: 'none', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' })
  assert.equal(knownCapabilities('qwen3.8-max')?.reasoningEfforts, undefined)
  assert.equal(knownCapabilities('no-such-model-x'), undefined)
  assert.equal(capabilityKey('Vendor/Model-A'), 'model-a')
})

test('只补一行没有的字段；DeepSeek 自己的适配器不补推理档位，输入类型写进它的字段', () => {
  const row = withKnownCapabilities({ id: 'MiniMax-M4', contextWindow: 204800 }, 'pi-ai', 'input')
  assert.equal(row.contextWindow, 204800, '用户或提供商给了的不改')
  assert.deepEqual(row.input, ['text', 'image'])
  assert.ok(validEfforts(row.reasoningEfforts))
  const deepseek = withKnownCapabilities({ id: 'deepseek-v4-pro' }, 'deepseek', 'inputModalities')
  assert.deepEqual([deepseek.inputModalities, deepseek.reasoningEfforts, deepseek.maxTokens], [['text'], undefined, undefined])
  const unknown = { id: 'no-such-model-x' }
  assert.equal(withKnownCapabilities(unknown, 'pi-ai', 'input'), unknown)
})

// DSH 0.2.2-rc.5 把模型行里写的 maxTokens 当作这一行的请求上限：没点名 maxTokens 的请求都带上它（dsh-llm 的 defaultMaxTokens），
// 官方自动压缩也按它预留输出（compaction-basic 的 resolveCompactSpec：窗口 − 预留输出 − 余量，不为正就报错）。
// 能力表里的输出上限是模型的最大输出，不是替用户选的请求上限。

test('预填不带走能力表的最大输出：模型行里写了 maxTokens，DSH 就把它当作每次请求的输出上限和压缩时预留的输出', () => {
  for (const id of Object.keys(MODELS_DEV_CAPABILITIES.models)) {
    assert.equal('maxTokens' in withKnownCapabilities({ id }, 'pi-ai', 'input'), false, id)
  }
  assert.equal('maxTokens' in withKnownCapabilities({ id: 'deepseek-v4-pro' }, 'deepseek', 'inputModalities'), false)
  // 提供商的列表自己公布了输出上限时照旧带上，那是提供商给的。
  assert.equal(adoptCandidate({ id: 'kimi-k3', origin: 'endpoint', maxTokens: 32768 }, 'pi-ai').maxTokens, 32768)
})

test('能力表里任何一个模型预填后，官方自动压缩的线都不被压低：窗口减预留输出减余量', () => {
  // 比例和余量照 compaction-basic 的缺省值。
  for (const [id, known] of Object.entries(MODELS_DEV_CAPABILITIES.models)) {
    if (known.contextWindow === undefined) continue
    const row = withKnownCapabilities({ id }, 'pi-ai', 'input')
    const line = output => officialLine({ window: row.contextWindow, output, thresholdRatio: 0.8, headroomTokens: 65_536 })
    assert.equal(line(row.maxTokens ?? 0), line(0), `${id}：输出上限 ${row.maxTokens ?? 0} 把压缩线压到 ${line(row.maxTokens ?? 0)}`)
  }
})

test('获取可用模型：只有提供商公布、目录里没有的模型（和自定义地址的）预填，目录里的照目录', () => {
  for (const origin of ['provider', 'endpoint']) {
    const row = adoptCandidate({ id: 'minimax-m4', origin }, 'pi-ai')
    assert.equal(row.contextWindow, 1000000, origin)
    assert.ok(validEfforts(row.reasoningEfforts), origin)
  }
  for (const origin of ['catalog', 'both', undefined]) {
    assert.deepEqual(adoptCandidate({ id: 'MiniMax-M4', origin }, 'pi-ai'), { id: 'MiniMax-M4' }, String(origin))
  }
})

test('两层数据都合格：DSH 认识的档位、至少一个关以外的档位、正整数容量、输入有文本、官方文档条目有来源', () => {
  assert.match(String(MODELS_DEV_CAPABILITIES.generated), /^\d{4}-\d{2}-\d{2}$/)
  for (const [key, fields] of Object.entries(MODELS_DEV_CAPABILITIES.models)) {
    assert.equal(key, capabilityKey(key), key)
    for (const field of ['contextWindow', 'maxTokens']) if (field in fields) assert.ok(Number.isSafeInteger(fields[field]) && fields[field] > 0, `${key} ${field}`)
    if ('input' in fields) assert.ok(fields.input.includes('text') && fields.input.every(type => type === 'text' || type === 'image'), key)
    if ('reasoningEfforts' in fields) assert.ok(validEfforts(fields.reasoningEfforts), key)
  }
  for (const entry of CURATED_CAPABILITIES) {
    assert.match(entry.source, /^https:\/\//)
    assert.ok((entry.ids?.length ?? 0) + (entry.prefixes?.length ?? 0) > 0)
    if (entry.reasoningEfforts !== undefined && entry.reasoningEfforts !== null) assert.ok(validEfforts(entry.reasoningEfforts), entry.source)
  }
})

test('每周比对：列出新增、去掉、字段变了的模型和与官方文档不一样的字段；生成的模块能原样读回', async () => {
  assert.deepEqual(diffCapabilities({ a: { contextWindow: 1 }, b: { maxTokens: 2 } }, { a: { contextWindow: 3 }, c: {} }),
    { added: ['c'], removed: ['b'], changed: [{ key: 'a', fields: ['contextWindow'] }] })
  assert.deepEqual(curatedConflicts({ 'glm-5.2': { reasoningEfforts: { high: 'high', max: 'max' } }, 'doubao-seed-2-1-pro-260915': {} }, CURATED_CAPABILITIES).map(item => `${item.key} ${item.field}`), ['glm-5.2 reasoningEfforts'])
  // 官方文档那一层写 null 是有意不预填，合并时本来就不取 models.dev 的值，不算不一致（千问的档位每周都会被列成「官方文档 null」）。
  assert.deepEqual(curatedConflicts({ 'qwen3.8-max': { reasoningEfforts: { low: 'low' } }, 'qwen-made-up-x': { reasoningEfforts: { high: 'high' } }, 'glm-5.2': { reasoningEfforts: { high: 'high' } } }, CURATED_CAPABILITIES).map(item => `${item.key} ${item.field}`), ['glm-5.2 reasoningEfforts'])
  const text = moduleText({ 'm-1': { contextWindow: 8 } }, '2026-12-05')
  const module = await import(`data:text/javascript,${encodeURIComponent(text)}`)
  assert.deepEqual(module.MODELS_DEV_CAPABILITIES, { generated: '2026-12-05', source: 'https://models.dev/api.json', models: { 'm-1': { contextWindow: 8 } } })
})

test('每周比对：上游数据里一个跟踪的提供商的模型都没有时不算成功，已有的数据文件不动；取到模型时照常写入', (t) => {
  // 脚本按自己的位置找数据文件，所以在临时目录里照仓库的相对位置摆一份，跑真正的入口。
  const dir = mkdtempSync(join(tmpdir(), 'dwb-capabilities-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const files = ['scripts/model-capabilities.mjs', 'lib/model-settings/capabilities.js', 'lib/model-settings/capabilities-models-dev.js']
  for (const path of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    copyFileSync(new URL(`../${path}`, import.meta.url), join(dir, path))
  }
  const data = join(dir, 'lib/model-settings/capabilities-models-dev.js')
  const before = readFileSync(data, 'utf8')
  const input = join(dir, 'api.json')
  const update = () => spawnSync(process.execPath, ['scripts/model-capabilities.mjs', 'update', '--input', input, '--date', '2026-12-06'], { cwd: dir, encoding: 'utf8' })
  const tracked = { deepseek: { models: { a: { id: 'deepseek-x', limit: { context: 1000, output: 100 } } } } }
  // 接口出错时答的 JSON 里没有这些提供商，或提供商改了名：不能把 142 个模型换成空表。
  for (const api of [{}, { error: { message: 'upstream' } }, { 'vendor-no-longer-tracked': tracked.deepseek }]) {
    writeFileSync(input, JSON.stringify(api))
    const result = update()
    assert.notEqual(result.status, 0, JSON.stringify(api))
    assert.equal(readFileSync(data, 'utf8'), before, JSON.stringify(api))
    assert.match(result.stderr, /没有取到任何模型/)
  }
  writeFileSync(input, JSON.stringify(tracked))
  const ok = update()
  assert.equal(ok.status, 0, ok.stderr)
  assert.match(readFileSync(data, 'utf8'), /"deepseek-x"/)
})

test('chore#295 kimi-k3.1-pro-prime 按 K3 系列的官方档位预填，不带官方没有的 medium', () => {
  assert.deepEqual(knownCapabilities('kimi-k3.1-pro-prime').reasoningEfforts, { low: 'low', high: 'high', max: 'max' })
  assert.equal(knownCapabilities('kimi-k3.1-pro-prime').contextWindow, 1000000)
})

test('feat#298 中转站的变体按原模型查：去掉厂商前缀、冒号后的路由标记和 -abliterated、-free 这类标记，-flash、-highspeed 这类型号不去掉', () => {
  assert.deepEqual(capabilityKeys('z-ai/glm-5.3-flash-abliterated:nitro'), ['glm-5.3-flash-abliterated:nitro', 'glm-5.3-flash-abliterated', 'glm-5.3-flash'])
  assert.deepEqual(capabilityKeys('muse-spark-1.3-contributor-free'), ['muse-spark-1.3-contributor-free', 'muse-spark-1.3-contributor', 'muse-spark-1.3'])
  assert.deepEqual(capabilityKeys('gemini-3.5-flash-search'), ['gemini-3.5-flash-search', 'gemini-3.5-flash'])
  assert.deepEqual(capabilityKeys('glm-5.3-flash'), ['glm-5.3-flash'])
  assert.deepEqual(capabilityKeys('glm-5.3-highspeed'), ['glm-5.3-highspeed'])
  // glm-5.3 和 glm-5.3-flash 是两个模型：输入类型不一样，各自的变体对到各自。
  const base = knownCapabilities('glm-5.3'), flash = knownCapabilities('glm-5.3-flash')
  assert.notDeepEqual(base.input, flash.input)
  for (const id of ['z-ai/glm-5.3-abliterated', 'z-ai/glm-5.3-abliterated:nitro', 'z-ai/glm-5.3-abliterated:floor']) assert.deepEqual(knownCapabilities(id), base, id)
  for (const id of ['z-ai/glm-5.3-flash-abliterated', 'z-ai/glm-5.3-flash-abliterated:nitro', 'z-ai/glm-5.3-flash-abliterated:floor']) assert.deepEqual(knownCapabilities(id), flash, id)
  assert.deepEqual(knownCapabilities('deepseek-v4.1-flash-free'), knownCapabilities('deepseek-v4.1-flash'))
  assert.deepEqual(knownCapabilities('moonshotai/kimi-k3.1-pro-abliterated:floor').reasoningEfforts, { low: 'low', high: 'high', max: 'max' })
  // 原模型也查不到的，变体照旧不预填。
  assert.equal(knownCapabilities('amazon/ergo-abliterated:floor'), undefined)
  // 「获取可用模型」加进来的中转站变体按原模型预填窗口和输入类型。
  const row = withKnownCapabilities({ id: 'z-ai/glm-5.3-flash-abliterated:nitro' }, 'pi-ai', 'input')
  assert.deepEqual([row.contextWindow, row.input], [flash.contextWindow, flash.input])
})
