import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { capabilityKey, capabilityKeys } from '../lib/model-key.js'
import { CURATED_CAPABILITIES, diffModelCapabilities, endpointKey, generalCapabilities, knownCapabilities, withKnownCapabilities } from '../lib/model-settings/capabilities.js'
import { GENERATED_CAPABILITIES } from '../lib/model-settings/capabilities-generated.js'
import { curatedConflicts, diffCapabilities, endpointNarrowings, moduleText, modelsDevCapabilities, normalizeModel, normalizeOpenRouterModel, openRouterCapabilities } from '../scripts/model-capabilities.mjs'
import { addPickedModels, adoptCandidate } from '../src/client/model-settings/models.js'
import { officialLine } from '../lib/compaction-policy.js'

/** DSH pi-ai 的推理档位（dsh-llm-pi-ai catalog.ts 的 THINKING_LEVEL_GATE）。 */
const DSH_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const validEfforts = efforts => Object.keys(efforts).length > 0 && Object.keys(efforts).every(level => DSH_LEVELS.includes(level))
  && Object.values(efforts).every(wire => typeof wire === 'string' && wire.length > 0) && Object.keys(efforts).some(level => level !== 'off')
/** 生成的两段合在一起（两段的键不重复）。 */
const GENERATED_MODELS = { ...GENERATED_CAPABILITIES.openRouter.models, ...GENERATED_CAPABILITIES.modelsDev.models }
const NARROWED = GENERATED_CAPABILITIES.endpoints.narrowed

test('models.dev 的一个模型换成能力：只取 effort 档位，none 是关思考；只能开关或按预算的不给档位', () => {
  const base = { reasoning: true, limit: { context: 1000000, output: 131072 }, modalities: { input: ['text', 'image', 'video', 'pdf'] } }
  assert.deepEqual(normalizeModel({ ...base, reasoning_options: [{ type: 'effort', values: ['none', 'low', 'high', 'max'] }] }),
    { contextWindow: 1000000, maxTokens: 131072, input: ['text', 'image'], reasoningEfforts: { off: 'none', low: 'low', high: 'high', max: 'max' } })
  assert.equal('reasoningEfforts' in normalizeModel({ ...base, reasoning_options: [{ type: 'toggle' }] }), false)
  assert.equal('reasoningEfforts' in normalizeModel({ ...base, reasoning_options: [{ type: 'budget_tokens' }] }), false)
  assert.equal('reasoningEfforts' in normalizeModel({ ...base, reasoning_options: [{ type: 'effort', values: ['none'] }] }), false, '只有 none 不算有档位')
  assert.equal('reasoningEfforts' in normalizeModel({ ...base, reasoning: false, reasoning_options: [{ type: 'effort', values: ['low'] }] }), false)
  assert.equal(normalizeModel({ limit: { context: 0 }, modalities: { input: ['image'] } }), undefined)
  assert.deepEqual(normalizeModel({ modalities: { input: ['image', 'text'] } }).input, ['text', 'image'], '输入类型按文本、图片排')
})

test('同一个模型在几家都有时按组取：原厂的平台为准（原厂标了 deprecated 也是），同一组里先取没标 deprecated 的；键按 capabilityKey', () => {
  const model = (id, context, status) => ({ id, limit: { context }, ...(status ? { status } : {}) })
  const api = {
    'opencode-go': { models: { a: model('minimax-m4', 999), b: model('only-go', 5), c: model('retired-x', 9) } },
    'minimax-cn': { models: { a: model('MiniMax-M4', 1000000) } },
    zhipuai: { models: { a: model('glm-old', 1, 'deprecated'), b: model('vendor/glm-x', 7), c: model('retired-x', 4, 'deprecated') } },
    zai: { models: { a: model('glm-old', 3) } },
    'zai-coding-plan': { models: { a: model('glm-old', 2) } },
    anthropic: { models: { a: model('claude-sonnet-5-5', 8), b: model('route-x:free', 1) } },
  }
  assert.deepEqual(modelsDevCapabilities(api), {
    'claude-sonnet-5.5': { contextWindow: 8 },
    // 同一组：智谱标了 deprecated，Z.ai 还在卖，取 Z.ai 的；套餐那一组排在后面。
    'glm-old': { contextWindow: 3 },
    'glm-x': { contextWindow: 7 },
    'minimax-m4': { contextWindow: 1000000 },
    'only-go': { contextWindow: 5 },
    // 原厂下架了，后面组里还在卖的不占先（OpenCode Zen 的 qwen3.5-plus 限到 262144，阿里云是 1000000）。
    'retired-x': { contextWindow: 4 },
    // 只有带冒号的那一条，按去掉冒号后的键存。
    'route-x': { contextWindow: 1 },
  })
})

test('OpenRouter 的一个模型换成能力：窗口、最大输出、文本和图片、supported_efforts 的档位；只补 models.dev 没有的模型', () => {
  const model = { id: 'vendor/model-a', context_length: 400000, top_provider: { max_completion_tokens: 128000 }, architecture: { input_modalities: ['image', 'text', 'file'] }, reasoning: { mandatory: false, supported_efforts: ['max', 'high', 'none'] } }
  assert.deepEqual(normalizeOpenRouterModel(model), { contextWindow: 400000, maxTokens: 128000, input: ['text', 'image'], reasoningEfforts: { max: 'max', high: 'high', off: 'none' } })
  assert.equal('reasoningEfforts' in normalizeOpenRouterModel({ ...model, reasoning: { mandatory: false } }), false, '没写档位的不给')
  assert.equal('reasoningEfforts' in normalizeOpenRouterModel({ ...model, reasoning: { supported_efforts: ['none'] } }), false, '只有 none 不算有档位')
  assert.equal(normalizeOpenRouterModel({ id: 'x', architecture: { input_modalities: ['audio'] } }), undefined)
  const list = { data: [{ id: 'vendor/model-a:free', context_length: 1 }, model, { id: 'other/model-b', context_length: 2 }, { id: 'openai/known-x', context_length: 3 }, { id: 'other/model-a', context_length: 4 }, { id: 'baidu/only-free-x:free', context_length: 5 }] }
  assert.deepEqual(openRouterCapabilities(list, { 'known-x': { contextWindow: 9 } }), {
    'model-a': normalizeOpenRouterModel(model),
    'model-b': { contextWindow: 2 },
    // 带冒号的排在不带冒号的后面，只补空缺：只列了 :free 一条的模型按去掉冒号后的键存。
    'only-free-x': { contextWindow: 5 },
  })
  assert.deepEqual(openRouterCapabilities({ error: { message: 'upstream' } }, {}), {})
})

test('官方文档那一层逐字段优先，没写的用生成的那一层；带日期后缀的按前缀认；千问显式不预填档位', () => {
  const m4 = knownCapabilities('minimax/MiniMax-M4')
  assert.equal(m4.contextWindow, 1000000)
  assert.deepEqual(m4.reasoningEfforts, { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' })
  assert.equal('off' in m4.reasoningEfforts, false, 'M4 关不掉思考，传 none 或 disabled 返回 400')
  assert.equal(m4.maxTokens, GENERATED_MODELS['minimax-m4']?.maxTokens, '官方文档没写的输出上限用生成的')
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
  for (const id of Object.keys(GENERATED_MODELS)) {
    assert.equal('maxTokens' in withKnownCapabilities({ id }, 'pi-ai', 'input'), false, id)
  }
  assert.equal('maxTokens' in withKnownCapabilities({ id: 'deepseek-v4-pro' }, 'deepseek', 'inputModalities'), false)
  // 提供商的列表公布了输出上限也不采纳（fix#332）：那是模型的最大输出，不是用户选的每次请求上限。
  assert.equal('maxTokens' in adoptCandidate({ id: 'kimi-k3', origin: 'endpoint', maxTokens: 32768 }, 'pi-ai'), false)
})

test('fix#332 提供商候选带最大输出时，添加后的行没有 maxTokens，上下文、输入和推理档位照旧保留；批量添加同样不带，用户自己填的不动', () => {
  // 12-10 Windows 实测的三个例子（OpenCode Go「获取可用模型」添加目录外模型）：候选的最大输出分别是 65536、262144 和等于窗口的 1048576。
  for (const [id, maxTokens, contextWindow] of [['gemini-4-argon', 65536, 1048576], ['minimax-m4', 262144, 1000000], ['kimi-k3.1-pro', 1048576, 1000000]]) {
    for (const origin of ['provider', 'endpoint']) {
      const row = adoptCandidate({ id, origin, contextWindow, maxTokens, inputModalities: ['text', 'image'] }, 'pi-ai')
      assert.equal('maxTokens' in row, false, `${id} ${origin} 不采纳候选的 maxTokens ${maxTokens}`)
      assert.equal(row.contextWindow, contextWindow, `${id} ${origin} 上下文照旧保留`)
      assert.deepEqual(row.input, ['text', 'image'], `${id} ${origin} 输入类型照旧保留`)
      assert.ok(validEfforts(row.reasoningEfforts), `${id} ${origin} 推理档位照旧预填`)
    }
    // 目录里的和没标来源的候选同样不采纳最大输出（继承目录经同一处显示一行时也一样）。
    for (const origin of ['catalog', 'both', undefined]) {
      const row = adoptCandidate({ id, origin, contextWindow, maxTokens, inputModalities: ['text', 'image'] }, 'pi-ai')
      assert.equal('maxTokens' in row, false, `${id} ${String(origin)} 不采纳候选的 maxTokens ${maxTokens}`)
      assert.equal(row.contextWindow, contextWindow, `${id} ${String(origin)} 上下文照旧保留`)
      assert.deepEqual(row.input, ['text', 'image'], `${id} ${String(origin)} 输入类型照旧保留`)
    }
  }
  // 批量添加走同一处：新加的行不带，用户已有的行和它自己填的 maxTokens 原样不动。
  const existing = { id: 'own-model', maxTokens: 4096 }
  const picked = addPickedModels([existing], [
    { added: false, candidate: { id: 'minimax-m4', origin: 'provider', contextWindow: 1000000, maxTokens: 262144 } },
    { added: false, candidate: { id: 'kimi-k3.1-pro', origin: 'endpoint', maxTokens: 1048576 } },
    { added: true, candidate: { id: 'skipped-x', origin: 'provider', maxTokens: 1 } },
  ], 'pi-ai')
  assert.equal(picked[0], existing, '已有的行不动')
  assert.equal(picked[0].maxTokens, 4096, '用户自己填的 maxTokens 不受影响')
  assert.equal('maxTokens' in picked[1], false, '批量添加的行不带候选的 maxTokens')
  assert.equal('maxTokens' in picked[2], false, '批量添加的行不带候选的 maxTokens')
  assert.equal(picked.length, 3, '已添加的候选不重复加')
  // 能力预填本身也不改用户写进来的值：行里已有 maxTokens 时照旧保留。
  assert.equal(withKnownCapabilities({ id: 'kimi-k3', maxTokens: 12345 }, 'pi-ai', 'input').maxTokens, 12345)
})

test('能力表里任何一个模型预填后，官方自动压缩的线都不被压低：窗口减预留输出减余量', () => {
  // 比例和余量照 compaction-basic 的缺省值。
  for (const id of Object.keys(GENERATED_MODELS)) {
    const row = withKnownCapabilities({ id }, 'pi-ai', 'input')
    if (row.contextWindow === undefined) continue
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

test('数据都合格：DSH 认识的档位、至少一个关以外的档位、正整数容量、输入有文本、两段的键不重复、收窄只去掉图片或缩小窗口、官方文档条目有来源', () => {
  assert.match(String(GENERATED_CAPABILITIES.generated), /^\d{4}-\d{2}-\d{2}$/)
  for (const section of [GENERATED_CAPABILITIES.modelsDev, GENERATED_CAPABILITIES.openRouter]) {
    assert.match(section.source, /^https:\/\//)
    for (const [key, fields] of Object.entries(section.models)) {
      assert.equal(key, capabilityKey(key), key)
      assert.equal(key.includes(':'), false, key)
      for (const field of ['contextWindow', 'maxTokens']) if (field in fields) assert.ok(Number.isSafeInteger(fields[field]) && fields[field] > 0, `${key} ${field}`)
      if ('input' in fields) assert.ok(fields.input.includes('text') && fields.input.every(type => type === 'text' || type === 'image'), key)
      if ('reasoningEfforts' in fields) assert.ok(validEfforts(fields.reasoningEfforts), key)
    }
  }
  assert.deepEqual(Object.keys(GENERATED_CAPABILITIES.openRouter.models).filter(key => Object.hasOwn(GENERATED_CAPABILITIES.modelsDev.models, key)), [])
  for (const [endpoint, byModel] of Object.entries(NARROWED)) {
    assert.equal(endpointKey(`https://${endpoint}`), endpoint)
    for (const [key, fields] of Object.entries(byModel)) {
      assert.equal(key, capabilityKey(key), `${endpoint} ${key}`)
      assert.deepEqual(Object.keys(fields).filter(field => field !== 'input' && field !== 'contextWindow'), [], `${endpoint} ${key}`)
      if ('input' in fields) assert.deepEqual(fields.input, ['text'], `${endpoint} ${key}`)
      if ('contextWindow' in fields) assert.ok(Number.isSafeInteger(fields.contextWindow) && fields.contextWindow > 0, `${endpoint} ${key}`)
    }
  }
  for (const entry of CURATED_CAPABILITIES) {
    assert.match(entry.source, /^https:\/\//)
    assert.match(String(entry.checked), /^\d{4}-\d{2}-\d{2}$/, entry.source)
    assert.ok((entry.ids?.length ?? 0) + (entry.prefixes?.length ?? 0) > 0)
    if (entry.reasoningEfforts !== undefined && entry.reasoningEfforts !== null) assert.ok(validEfforts(entry.reasoningEfforts), entry.source)
    for (const id of entry.ids ?? []) {
      const resolved = knownCapabilities(id)
      assert.equal('checked' in resolved, false, `${id} 不应把元数据 checked 暴露给调用方`)
      assert.equal('maxTokens' in withKnownCapabilities({ id }, 'pi-ai', 'input'), false, `${id} 预填不带最大输出`)
    }
  }
})

test('每周比对：列出新增、去掉、字段变了的模型和与官方文档不一样的字段；生成的模块能原样读回', async () => {
  assert.deepEqual(diffCapabilities({ a: { contextWindow: 1 }, b: { maxTokens: 2 } }, { a: { contextWindow: 3 }, c: {} }),
    { added: ['c'], removed: ['b'], changed: [{ key: 'a', fields: ['contextWindow'] }] })
  assert.deepEqual(curatedConflicts({ 'glm-5.2': { reasoningEfforts: { high: 'high', max: 'max' } }, 'doubao-seed-2.1-pro-260915': {} }, CURATED_CAPABILITIES).map(item => `${item.key} ${item.field}`), ['glm-5.2 reasoningEfforts'])
  // 官方文档那一层写 null 是有意不预填，合并时本来就不取生成的值，不算不一致（千问的档位每周都会被列成「官方文档 null」）。
  assert.deepEqual(curatedConflicts({ 'qwen3.8-max': { reasoningEfforts: { low: 'low' } }, 'qwen-made-up-x': { reasoningEfforts: { high: 'high' } }, 'glm-5.2': { reasoningEfforts: { high: 'high' } } }, CURATED_CAPABILITIES).map(item => `${item.key} ${item.field}`), ['glm-5.2 reasoningEfforts'])
  const sections = { modelsDev: { 'm-1': { contextWindow: 8 } }, openRouter: { 'm-2': { input: ['text'] } }, endpoints: { 'relay.example': { 'm-1': { input: ['text'] } } } }
  const module = await import(`data:text/javascript,${encodeURIComponent(moduleText(sections, '2026-12-05'))}`)
  assert.deepEqual(module.GENERATED_CAPABILITIES, {
    generated: '2026-12-05',
    modelsDev: { source: 'https://models.dev/api.json', models: sections.modelsDev },
    openRouter: { source: 'https://openrouter.ai/api/v1/models', models: sections.openRouter },
    endpoints: { source: 'https://models.dev/api.json', narrowed: sections.endpoints },
  })
})

test('每周比对：任何一个来源没有取到模型时不算成功，已有的数据文件不动；两个来源都取到时照常写入', (t) => {
  // 脚本按自己的位置找数据文件，所以在临时目录里照仓库的相对位置摆一份，跑真正的入口。
  const dir = mkdtempSync(join(tmpdir(), 'dwb-capabilities-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const files = ['scripts/model-capabilities.mjs', 'lib/model-key.js', 'lib/model-settings/capabilities.js', 'lib/model-settings/capabilities-generated.js', 'lib/model-settings/capabilities-source.js']
  for (const path of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    copyFileSync(new URL(`../${path}`, import.meta.url), join(dir, path))
  }
  const data = join(dir, 'lib/model-settings/capabilities-generated.js')
  const before = readFileSync(data, 'utf8')
  const modelsDevFile = join(dir, 'api.json'), openRouterFile = join(dir, 'models.json')
  const update = (modelsDev, openRouter) => {
    writeFileSync(modelsDevFile, JSON.stringify(modelsDev))
    writeFileSync(openRouterFile, JSON.stringify(openRouter))
    return spawnSync(process.execPath, ['scripts/model-capabilities.mjs', 'update', '--input', modelsDevFile, '--openrouter', openRouterFile, '--date', '2026-12-06'], { cwd: dir, encoding: 'utf8' })
  }
  const tracked = { deepseek: { models: { a: { id: 'deepseek-x', limit: { context: 1000, output: 100 }, modalities: { input: ['text', 'image'] } } } },
    relay: { api: 'https://relay.example/v1', models: { a: { id: 'deepseek-x', limit: { context: 1000 }, modalities: { input: ['text'] } } } } }
  const listed = { data: [{ id: 'other/or-only-x', context_length: 2000 }] }
  // 接口出错时答的 JSON 里没有这些提供商或模型，或提供商改了名：不能把几百个模型换成空表。
  for (const [modelsDev, openRouter] of [[{}, listed], [{ error: { message: 'upstream' } }, listed], [{ 'vendor-no-longer-tracked': tracked.deepseek }, listed],
    [tracked, {}], [tracked, { error: { message: 'upstream' } }], [tracked, { data: [] }]]) {
    const result = update(modelsDev, openRouter)
    const label = JSON.stringify([modelsDev, openRouter])
    assert.notEqual(result.status, 0, label)
    assert.equal(readFileSync(data, 'utf8'), before, label)
    assert.match(result.stderr, /没有取到任何模型/, label)
  }
  const ok = update(tracked, listed)
  assert.equal(ok.status, 0, ok.stderr)
  const written = readFileSync(data, 'utf8')
  assert.match(written, /"deepseek-x"/)
  assert.match(written, /"or-only-x"/)
  assert.match(written, /"relay\.example": \{\n {8}"deepseek-x": \{"input":\["text"\]\}/, '这家中转只收文本，按地址记下')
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
  assert.equal(Object.hasOwn(GENERATED_MODELS, 'kimi-k3.1-pro-free'), false, '没有哪家列了这个变体')
  assert.deepEqual(knownCapabilities('kimi-k3.1-pro-free'), knownCapabilities('kimi-k3.1-pro'))
  assert.deepEqual(knownCapabilities('moonshotai/kimi-k3.1-pro-abliterated:floor').reasoningEfforts, { low: 'low', high: 'high', max: 'max' })
  // 原模型也查不到的，变体照旧不预填。
  assert.equal(knownCapabilities('amazon/ergo-abliterated:floor'), undefined)
  // 「获取可用模型」加进来的中转站变体按原模型预填窗口和输入类型。
  const row = withKnownCapabilities({ id: 'z-ai/glm-5.3-flash-abliterated:nitro' }, 'pi-ai', 'input')
  assert.deepEqual([row.contextWindow, row.input], [flash.contextWindow, flash.input])
})

test('feat#301 版本号的点和连字符当成一样，末尾的日期快照去掉再查；提供商自己列了变体的按变体自己的条目', () => {
  assert.equal(capabilityKey('anthropic/claude-sonnet-5-5'), capabilityKey('claude-sonnet-5.5'))
  assert.equal(capabilityKey('glm-5-2-260617'), 'glm-5.2-260617')
  for (const id of ['gpt-4-1106-preview', 'kimi-k2-0905', 'qwen3-235b-a22b-2507']) assert.equal(capabilityKey(id), id, '两段不都是一两位数字的连字符不动')
  assert.deepEqual(capabilityKeys('claude-sonnet-5-5-20261101'), ['claude-sonnet-5.5-20261101', 'claude-sonnet-5.5'])
  assert.deepEqual(capabilityKeys('gpt-4o-2024-08-06'), ['gpt-4o-2024-08-06', 'gpt-4o'], '日期里的 08-06 不当版本号')
  assert.deepEqual(capabilityKeys(capabilityKey('openai/gpt-5.1-2025-11-13')), ['gpt-5.1-2025-11-13', 'gpt-5.1'], '统一过的键再查一次结果一样')
  assert.deepEqual(capabilityKeys('deepseek-chat:batch'), ['deepseek-chat:batch', 'deepseek-chat'])
  assert.deepEqual(knownCapabilities('anthropic/claude-sonnet-5-5'), knownCapabilities('claude-sonnet-5.5'))
  // OpenCode Zen 的免费档自己列了 deepseek-v4.1-flash-free，窗口限到 200000：按它自己的，不退回原模型的 1000000。
  const free = GENERATED_MODELS['deepseek-v4.1-flash-free']
  assert.ok(free, 'OpenCode Zen 的免费档还在 models.dev 里')
  assert.equal(knownCapabilities('deepseek-v4.1-flash-free').contextWindow, free.contextWindow)
  assert.ok(free.contextWindow < knownCapabilities('deepseek-v4.1-flash').contextWindow)
})

test('feat#301 提供商地址的比较键：主机名小写，去掉版本段、协议段和结尾的斜杠', () => {
  assert.equal(endpointKey('https://opencode.ai/inference/go/v1'), 'opencode.ai/inference/go')
  assert.equal(endpointKey('https://opencode.ai/inference/go/openai/v1/'), 'opencode.ai/inference/go')
  assert.equal(endpointKey('HTTPS://API.MiniMax.CN/anthropic'), 'api.minimax.cn')
  assert.equal(endpointKey('https://generativelanguage.googleapis.com/v1beta'), 'generativelanguage.googleapis.com')
  assert.equal(endpointKey(' https://open.bigmodel.cn/api/coding/paas/v4 '), 'open.bigmodel.cn/api/coding/paas')
  assert.notEqual(endpointKey('https://opencode.ai/inference/v1'), endpointKey('https://opencode.ai/inference/go/v1'), 'OpenCode Zen 和 Go 是两家')
  for (const url of ['ftp://relay.example/v1', 'not a url', '', undefined]) assert.equal(endpointKey(url), undefined, String(url))
})

test('feat#301 按地址记的收窄：原模型能识图、这家只收文本的去掉图片，窗口小一成以上的用这家的；只收窄，地址相同的几家取更窄的', () => {
  const general = id => ({ 'vision-x': { contextWindow: 1000000, input: ['text', 'image'] }, 'text-y': { contextWindow: 200000, input: ['text'] } })[capabilityKey(id)]
  const model = (id, context, input) => ({ id, limit: { context }, modalities: { input } })
  const api = {
    relay: { api: 'https://relay.example/v1', models: { a: model('vendor/vision-x', 1000000, ['text']), b: model('text-y', 100000, ['text']), c: model('unknown-z', 5, ['text']), d: model('vision-x:free', 1, ['text']) } },
    'relay-plan': { api: 'https://relay.example/openai/v1/', models: { a: model('vision-x', 500000, ['text', 'image']) } },
    // 窗口只小不到一成（1000000 和 1048576 这种写法差别）、能识图、窗口更大的都不记。
    honest: { api: 'https://honest.example/v1', models: { a: model('vision-x', 950000, ['text', 'image']), b: model('text-y', 400000, ['text']) } },
    'no-address': { models: { a: model('vision-x', 1, ['text']) } },
  }
  assert.deepEqual(endpointNarrowings(api, general), {
    'relay.example': { 'text-y': { contextWindow: 100000 }, 'vision-x': { input: ['text'], contextWindow: 500000 } },
  })
})

test('feat#301 查表带上提供商地址时按这家收窄，提供商自己公布的输入类型仍然为准', () => {
  let input = 0, window = 0
  for (const [endpoint, byModel] of Object.entries(NARROWED)) {
    for (const [key, narrowed] of Object.entries(byModel)) {
      const general = generalCapabilities(key), there = knownCapabilities(key, `https://${endpoint}/v1`)
      assert.deepEqual(knownCapabilities(key), general, `${key} 不带地址不收窄`)
      if (narrowed.input !== undefined) {
        input++
        assert.ok(general.input.includes('image'), `${endpoint} ${key}`)
        assert.deepEqual(there.input, ['text'], `${endpoint} ${key}`)
      }
      if (narrowed.contextWindow !== undefined) {
        window++
        assert.equal(there.contextWindow, Math.min(narrowed.contextWindow, general.contextWindow ?? Infinity), `${endpoint} ${key}`)
      }
    }
  }
  assert.ok(input > 0 && window > 0, '数据里两种收窄都有')
  // 这家收窄了原模型，它列的变体也收窄。
  const [endpoint, key] = Object.entries(NARROWED).flatMap(([at, byModel]) => Object.keys(byModel).filter(item => byModel[item].input !== undefined).map(item => [at, item]))[0]
  const url = `https://${endpoint}/v1`
  assert.deepEqual(knownCapabilities(`vendor/${key}-abliterated:nitro`, url).input, ['text'])
  assert.deepEqual(adoptCandidate({ id: key, origin: 'endpoint' }, 'pi-ai', url).input, ['text'])
  assert.deepEqual(adoptCandidate({ id: key, origin: 'endpoint' }, 'pi-ai').input, ['text', 'image'])
  assert.deepEqual(addPickedModels([], [{ added: false, candidate: { id: key, origin: 'provider' } }], 'pi-ai', url)[0].input, ['text'], '「获取可用模型」选中加进来的也收窄')
  assert.deepEqual(adoptCandidate({ id: key, origin: 'endpoint', inputModalities: ['text', 'image'] }, 'pi-ai', url).input, ['text', 'image'], '提供商的列表写了能识图的照提供商的')
})

test('feat#301 手写官方条目：Muse 全系（ember 1.1/1.0、wonder、spark、spark-open、glimmer）与各提供商变体均由官方文档层命中', () => {
  const emptyGenerated = {
    modelsDev: { source: 'https://models.dev/api.json', models: {} },
    openRouter: { source: 'https://openrouter.ai/api/v1/models', models: {} },
  }
  const six = { minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }
  const five = { minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' }
  const openFour = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' }

  // Ember 1.1 / 1.0、Wonder 1.0、Spark 1.3 标准版：minimal..max（传 none 返回 400，所以无 off）。
  for (const id of [
    'muse-ember-1.1', 'meta/muse-ember-1.1', 'meta/muse-ember-1.1:free', 'muse-ember-1-1',
    'muse-ember-1.1-free', 'opencode/muse-ember-1.1-free', 'muse-ember-1-1-free',
    'muse-ember-1.0', 'muse-ember-1.0-free', 'muse-ember', 'muse-ember-free',
    'muse-wonder-1.0', 'muse-wonder-1.0-contributor', 'muse-wonder-1.0-free', 'muse-wonder', 'meta/muse-wonder',
    'muse-spark-1.3', 'muse-spark-1.3-free', 'muse-spark-1-3',
  ]) {
    const curatedOnly = generalCapabilities(id, emptyGenerated)
    assert.ok(curatedOnly, `${id} 应不依赖生成数据也能由手写官方条目命中`)
    assert.equal(curatedOnly.contextWindow, 1048576, id)
    assert.deepEqual(curatedOnly.input, ['text', 'image'], id)
    assert.deepEqual(curatedOnly.reasoningEfforts, six, id)
    assert.equal('off' in curatedOnly.reasoningEfforts, false, `${id} 不支持 none`)
    const live = knownCapabilities(id)
    assert.ok(live.sources.some(src => src.startsWith('https://dev.meta.ai/')), `${id} 应带 Meta 官方出处`)
    const row = withKnownCapabilities({ id }, 'pi-ai', 'input')
    assert.equal('maxTokens' in row, false, `${id} 不自动写 maxTokens`)
    assert.equal(row.contextWindow, 1048576, id)
    assert.deepEqual(row.reasoningEfforts, six, id)
  }

  // Muse Spark 1.3 Contributor 与 1.2/1.1：官方明确不支持 max（也不支持 none）。
  for (const id of [
    'muse-spark-1.3-contributor', 'muse-spark-1.3-contributor-free', 'opencode-go/muse-spark-1.3-contributor',
    'muse-spark-1.2', 'muse-spark-1.2-free', 'muse-spark-1.2-contributor', 'muse-spark-1.2-contributor-free',
    'muse-spark-1.1', 'muse-spark-1.1-free',
  ]) {
    const curatedOnly = generalCapabilities(id, emptyGenerated)
    assert.ok(curatedOnly, `${id} 应由手写官方条目命中`)
    assert.equal(curatedOnly.contextWindow, 1048576, id)
    assert.deepEqual(curatedOnly.input, ['text', 'image'], id)
    assert.deepEqual(curatedOnly.reasoningEfforts, five, id)
    assert.equal('max' in curatedOnly.reasoningEfforts, false, `${id} 官方不支持 max`)
    assert.equal('off' in curatedOnly.reasoningEfforts, false, `${id} 官方不支持 none`)
    const live = knownCapabilities(id)
    assert.deepEqual(live.reasoningEfforts, five, `${id} 合并生成数据后仍以官方为准`)
  }

  // 开源权重 Muse 模型：Spark Open (1M)、Glimmer (128K)，四档 low..xhigh，且仍支持按地址收窄。
  const sparkOpen = generalCapabilities('muse-spark-open', emptyGenerated)
  assert.equal(sparkOpen.contextWindow, 1048576)
  assert.deepEqual(sparkOpen.input, ['text', 'image'])
  assert.deepEqual(sparkOpen.reasoningEfforts, openFour)
  assert.deepEqual(knownCapabilities('meta/muse-spark-open', 'https://api.doubleword.ai/v1').input, ['text'])

  for (const id of ['muse-glimmer-30b', 'muse-glimmer', 'muse-glimmer-30b-free']) {
    const glimmer = generalCapabilities(id, emptyGenerated)
    assert.equal(glimmer.contextWindow, 131072, id)
    assert.deepEqual(glimmer.input, ['text', 'image'], id)
    assert.deepEqual(glimmer.reasoningEfforts, openFour, id)
  }
})

test('feat#301 手写官方条目：OpenAI gpt-6-cyber / chat-latest 与 Venice 无审查变体可命中且不写 maxTokens', () => {
  const cyber = knownCapabilities('gpt-6-cyber')
  assert.ok(cyber, 'gpt-6-cyber 应命中手写官方条目')
  assert.equal(cyber.contextWindow, 1050000)
  assert.equal(cyber.maxTokens, 128000)
  assert.deepEqual(cyber.input, ['text', 'image'])
  assert.equal(cyber.reasoningEfforts, undefined)
  assert.deepEqual(cyber.sources, ['https://developers.openai.com/api/docs/models/gpt-6-cyber'])
  assert.equal('maxTokens' in withKnownCapabilities({ id: 'gpt-6-cyber' }, 'pi-ai', 'input'), false)

  const chatLatest = knownCapabilities('openai/chat-latest')
  assert.ok(chatLatest, 'openai/chat-latest 应命中手写官方条目')
  assert.equal(chatLatest.contextWindow, 400000)
  assert.equal(chatLatest.maxTokens, 128000)
  assert.deepEqual(chatLatest.input, ['text', 'image'])
  assert.equal(chatLatest.reasoningEfforts, undefined)
  assert.deepEqual(chatLatest.sources, ['https://developers.openai.com/api/docs/models/chat-latest'])

  for (const id of ['deepseek-v4-1-flash-1017-uncensored', 'deepseek-v4-1-flash-uncensored']) {
    const cap = knownCapabilities(id)
    assert.ok(cap, `${id} 应命中手写官方条目`)
    assert.equal(cap.contextWindow, 1000000, id)
    assert.equal(cap.maxTokens, 131072, id)
    assert.deepEqual(cap.input, ['text', 'image'], id)
    assert.deepEqual(cap.reasoningEfforts, { off: 'none', low: 'low', high: 'high', max: 'max' }, id)
    assert.equal('maxTokens' in withKnownCapabilities({ id }, 'pi-ai', 'input'), false, id)
  }

  for (const id of ['glm-5-3-flash-uncensored', 'glm-5.3-flash-uncensored']) {
    const cap = knownCapabilities(id)
    assert.ok(cap, `${id} 应命中手写官方条目`)
    assert.equal(cap.contextWindow, 1048576, id)
    assert.equal(cap.maxTokens, 131072, id)
    assert.deepEqual(cap.input, ['text', 'image'], id)
    assert.deepEqual(cap.reasoningEfforts, { low: 'low', high: 'high', max: 'max' }, id)
  }
})

test('feat#301 第三步：查表与预填函数接受外部能力数据参数，手写条目始终优先，maxTokens 仍不写入', () => {
  const liveData = {
    generated: '2026-12-12T05:00:00.000Z',
    source: 'live',
    modelsDev: {
      source: 'https://models.dev/api.json',
      models: {
        'brand-new-2026': {
          contextWindow: 512000,
          maxTokens: 65536,
          input: ['text', 'image'],
          reasoningEfforts: { low: 'low', high: 'high' },
        },
        // 故意给手写条目里已有的模型写冲突值，验证手写条目始终盖在 live 数据上面。
        'minimax-m4': {
          contextWindow: 128000,
          maxTokens: 99999,
          input: ['text'],
          reasoningEfforts: { low: 'low' },
        },
        'qwen3.8-max': {
          contextWindow: 262144,
          input: ['text', 'image'],
          reasoningEfforts: { low: 'low', high: 'high' },
        },
      },
    },
    openRouter: {
      source: 'https://openrouter.ai/api/v1/models',
      models: {
        'or-fresh-9': { contextWindow: 300000, maxTokens: 32768, input: ['text'] },
      },
    },
    endpoints: {
      source: 'https://models.dev/api.json',
      narrowed: {
        'relay.example': {
          'brand-new-2026': { input: ['text'], contextWindow: 256000 },
        },
      },
    },
  }

  // 新模型按传入的 liveData 命中，且按 liveData.endpoints 收窄。
  assert.equal(knownCapabilities('brand-new-2026'), undefined, '随包数据里没有这个新模型')
  const general = knownCapabilities('brand-new-2026', undefined, liveData)
  assert.equal(general.contextWindow, 512000)
  assert.deepEqual(general.input, ['text', 'image'])
  assert.deepEqual(general.reasoningEfforts, { low: 'low', high: 'high' })
  const narrowed = knownCapabilities('brand-new-2026', 'https://relay.example/v1', liveData)
  assert.equal(narrowed.contextWindow, 256000)
  assert.deepEqual(narrowed.input, ['text'])

  // 手写条目优先于 liveData（官方文档没写的 maxTokens 仍由 liveData 补；千问 reasoningEfforts: null 仍然不给档位）。
  const m4 = knownCapabilities('MiniMax-M4', undefined, liveData)
  assert.equal(m4.contextWindow, 1000000)
  assert.deepEqual(m4.input, ['text', 'image'])
  assert.deepEqual(m4.reasoningEfforts, { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' })
  assert.equal(m4.maxTokens, 99999)
  assert.equal(knownCapabilities('qwen3.8-max', undefined, liveData).reasoningEfforts, undefined)

  // withKnownCapabilities、adoptCandidate、addPickedModels 均接受数据参数且不写 maxTokens。
  const filled = withKnownCapabilities({ id: 'brand-new-2026' }, 'pi-ai', 'input', 'https://relay.example/v1', liveData)
  assert.deepEqual(filled, {
    id: 'brand-new-2026',
    contextWindow: 256000,
    input: ['text'],
    reasoningEfforts: { low: 'low', high: 'high' },
  })
  assert.equal('maxTokens' in filled, false)

  const adopted = adoptCandidate({ id: 'brand-new-2026', origin: 'provider', maxTokens: 65536 }, 'pi-ai', 'https://relay.example/v1', liveData)
  assert.equal(adopted.contextWindow, 256000)
  assert.deepEqual(adopted.input, ['text'])
  assert.equal('maxTokens' in adopted, false)

  const picked = addPickedModels([], [
    { added: false, candidate: { id: 'or-fresh-9', origin: 'endpoint', maxTokens: 32768 } },
  ], 'pi-ai', undefined, liveData)
  assert.deepEqual(picked, [{ id: 'or-fresh-9', contextWindow: 300000, input: ['text'] }])
})

test('feat#301 第三步：diffModelCapabilities 只含三种字段、按地址收窄、手写优先、未查到单独列出、maxTokens 永远不出现', () => {
  const liveData = {
    generated: '2026-12-12T06:00:00.000Z',
    source: 'live',
    modelsDev: {
      source: 'https://models.dev/api.json',
      models: {
        'model-a': {
          contextWindow: 1000000,
          maxTokens: 131072,
          input: ['text', 'image'],
          reasoningEfforts: { low: 'low', high: 'high', max: 'max' },
        },
        'model-no-effort': {
          contextWindow: 200000,
          maxTokens: 65536,
          input: ['text'],
        },
        // 故意与手写层冲突，验证 diff 仍按手写优先。
        'minimax-m4': {
          contextWindow: 64000,
          maxTokens: 32768,
          input: ['text'],
          reasoningEfforts: { low: 'low' },
        },
        'qwen3.8-max': {
          contextWindow: 262144,
          input: ['text', 'image'],
          reasoningEfforts: { low: 'low', high: 'high' },
        },
      },
    },
    openRouter: { source: 'https://openrouter.ai/api/v1/models', models: {} },
    endpoints: {
      source: 'https://models.dev/api.json',
      narrowed: {
        'relay.example': {
          'model-a': { input: ['text'], contextWindow: 256000 },
        },
      },
    },
  }

  const rows = [
    // model-a：窗口和输入与收窄后的值不同，推理档位顺序不同但等价（不该出改动），maxTokens 不同（永远不该出改动）。
    {
      id: 'model-a',
      contextWindow: 1000000,
      maxTokens: 4096,
      input: ['text', 'image'],
      reasoningEfforts: { max: 'max', low: 'low', high: 'high' },
    },
    // model-no-effort：行里用户手填了 reasoningEfforts，数据里没有该字段 -> 保留原值不清空；input 已一致（顺序不同也算一致）。
    {
      id: 'model-no-effort',
      contextWindow: 128000,
      input: ['text'],
      reasoningEfforts: { low: 'low' },
    },
    // minimax-m4：手写层覆盖 liveData -> 应改为 1000000、['text', 'image']、五档。
    {
      id: 'MiniMax-M4',
      contextWindow: 64000,
      input: ['image', 'text'],
    },
    // qwen3.8-max：手写层 reasoningEfforts: null -> 用户行里已有的档位不改；窗口和输入已一致 -> 无任何改动。
    {
      id: 'qwen3.8-max',
      contextWindow: 262144,
      input: ['image', 'text'],
      reasoningEfforts: { low: 'low' },
    },
    // 查不到的自定义模型 -> 进 unknown，不出 changes。
    { id: 'my-custom-private-model', contextWindow: 8192 },
    // 空白草稿行 -> 忽略，不进 changes 也不进 unknown。
    { id: '   ' },
  ]
  const snapshotBefore = JSON.stringify(rows)

  const plan = diffModelCapabilities(rows, liveData, {
    provider: 'my-relay',
    endpoint: 'https://relay.example/v1',
    family: 'pi-ai',
  })

  assert.equal(JSON.stringify(rows), snapshotBefore, '纯函数不得修改原模型行')
  assert.equal(plan.changes.some(item => item.field === 'maxTokens'), false, 'maxTokens 永远不出现')
  assert.deepEqual(plan.unknown, [{ provider: 'my-relay', model: 'my-custom-private-model' }])
  assert.deepEqual(plan.changes, [
    { provider: 'my-relay', model: 'model-a', field: 'contextWindow', from: 1000000, to: 256000 },
    { provider: 'my-relay', model: 'model-a', field: 'input', from: ['text', 'image'], to: ['text'] },
    { provider: 'my-relay', model: 'model-no-effort', field: 'contextWindow', from: 128000, to: 200000 },
    { provider: 'my-relay', model: 'MiniMax-M4', field: 'contextWindow', from: 64000, to: 1000000 },
    {
      provider: 'my-relay',
      model: 'MiniMax-M4',
      field: 'reasoningEfforts',
      from: undefined,
      to: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
    },
  ])

  // DeepSeek 家族：输入字段名是 inputModalities，且永远不出 reasoningEfforts 或 maxTokens。
  const dsPlan = diffModelCapabilities(
    [{ id: 'deepseek-v4.1-flash', contextWindow: 128000, inputModalities: ['text'], maxTokens: 8192 }],
    liveData,
    { provider: 'deepseek', family: 'deepseek' },
  )
  assert.deepEqual(dsPlan.unknown, [])
  assert.deepEqual(dsPlan.changes, [
    { provider: 'deepseek', model: 'deepseek-v4.1-flash', field: 'contextWindow', from: 128000, to: 1000000 },
    { provider: 'deepseek', model: 'deepseek-v4.1-flash', field: 'inputModalities', from: ['text'], to: ['text', 'image'] },
  ])

  // 返回的数组与对象是克隆副本，修改不影响输入。
  plan.changes[1].from.push('mutated')
  assert.deepEqual(rows[0].input, ['text', 'image'])
})

test('feat#301 审查修复：diffModelCapabilities 的 inputKey 限定为 input/inputModalities，传 maxTokens 等任意值也不得出现 maxTokens 字段', () => {
  const allowedFields = new Set(['contextWindow', 'input', 'inputModalities', 'reasoningEfforts'])
  for (const [family, expectedInputField, badKey] of [
    ['pi-ai', 'input', 'maxTokens'],
    ['pi-ai', 'input', 'arbitraryField'],
    ['deepseek', 'inputModalities', 'maxTokens'],
  ]) {
    const plan = diffModelCapabilities(
      [{ id: 'MiniMax-M4', contextWindow: 128000, maxTokens: 12345 }],
      undefined,
      { provider: 'minimax', family, inputKey: badKey },
    )
    assert.equal(plan.changes.some(item => item.field === 'maxTokens'), false, `${family} ${badKey}`)
    assert.equal(plan.changes.every(item => allowedFields.has(item.field)), true, `${family} ${badKey}`)
    const inputChange = plan.changes.find(item => item.field === expectedInputField)
    assert.ok(inputChange, `${family} ${badKey} 应回退到 ${expectedInputField}`)
    assert.equal(inputChange.from, undefined, '不得把行里的 maxTokens 当作输入类型的 from')
    assert.deepEqual(inputChange.to, ['text', 'image'])
  }
  const filled = withKnownCapabilities({ id: 'MiniMax-M4' }, 'pi-ai', 'maxTokens')
  assert.equal('maxTokens' in filled, false, 'withKnownCapabilities 也不得写入 maxTokens')
  assert.deepEqual(filled.input, ['text', 'image'])
})
