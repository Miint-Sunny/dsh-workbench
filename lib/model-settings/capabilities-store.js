/**
 * 能力数据的行配置校验、本地缓存读写与按需现抓存储（feat#301 第三步）。
 * 缓存路径：`$DSH_HOME/dsh-workbench/model-capabilities.json`（默认 `~/.dsh/dsh-workbench/model-capabilities.json`）。
 * 启动和只读（GET）永不联网；只有显式调用 refresh() 时才向 models.dev 和 OpenRouter 现抓并原子落盘。
 * 宿主端模块，不打进浏览器包 lib/client.js。
 */
import { randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { workbenchDataDir } from '../data-dir.js'
import { GENERATED_CAPABILITIES } from './capabilities-generated.js'
import { DEFAULT_CAPABILITY_FETCH_CONFIG, fetchLiveCapabilities, isValidCapabilityDataset } from './capabilities-source.js'

/** 缓存文件名，位于 `$DSH_HOME/dsh-workbench/` 下。 */
export const CAPABILITIES_CACHE_FILE = 'model-capabilities.json'

/** `@miint-sunny/dsh-workbench/model-settings` 行配置的默认值。 */
export const DEFAULT_MODEL_SETTINGS_CONFIG = Object.freeze({
  capabilitiesTimeoutMs: DEFAULT_CAPABILITY_FETCH_CONFIG.timeoutMs,
  capabilitiesMaxBytes: DEFAULT_CAPABILITY_FETCH_CONFIG.maxBytes,
  capabilitiesMinModels: DEFAULT_CAPABILITY_FETCH_CONFIG.minModels,
})

const CONFIG_BOUNDS = Object.freeze({
  capabilitiesTimeoutMs: { min: 100, max: 300_000 },
  capabilitiesMaxBytes: { min: 1024, max: 64 * 1024 * 1024 },
  capabilitiesMinModels: { min: 1, max: 100_000 },
})

const isPlainObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * 校验并规范化 model-settings 行配置。
 * 缺省时全部采用经过检验的默认值；存在未知字段、非对象或越界数值时抛错。
 * @param {unknown} [raw] cordis.patch.yml 这一行的 config；省略时为 undefined。
 * @returns {{ capabilitiesTimeoutMs: number, capabilitiesMaxBytes: number, capabilitiesMinModels: number }}
 */
export function parseModelSettingsConfig(raw = {}) {
  if (!isPlainObject(raw)) {
    throw new TypeError('dsh-workbench/model-settings: config must be a plain object')
  }
  for (const key of Object.keys(raw)) {
    if (!Object.hasOwn(CONFIG_BOUNDS, key)) {
      throw new TypeError(`dsh-workbench/model-settings: unknown config field ${key}`)
    }
  }
  const result = { ...DEFAULT_MODEL_SETTINGS_CONFIG }
  for (const [key, { min, max }] of Object.entries(CONFIG_BOUNDS)) {
    if (raw[key] === undefined) continue
    const value = raw[key]
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      throw new RangeError(`dsh-workbench/model-settings: ${key} must be an integer between ${min} and ${max}`)
    }
    result[key] = value
  }
  return result
}

/**
 * 能力数据缓存文件的绝对路径（`$DSH_HOME/dsh-workbench/model-capabilities.json`）。
 * @param {{ DSH_HOME?: string }} [env] 进程环境，缺省用 process.env；测试注入。
 * @returns {string} 绝对路径。
 */
export function capabilitiesCachePath(env = process.env) {
  return join(workbenchDataDir(env), CAPABILITIES_CACHE_FILE)
}

/**
 * 判断缓存时间是否严格晚于随包生成日期。
 * 随包的 `YYYY-MM-DD` 按 ES 规范解析为该日 UTC 零点，因此同一天稍后抓取的 ISO 时间会更晚；
 * 任一方不是合法日期或相等时均返回 false（以随包数据为准）。
 * @param {unknown} cacheGenerated 缓存的 ISO 时间字符串。
 * @param {unknown} bundledGenerated 随包的日期或时间字符串。
 * @returns {boolean} 缓存严格更新时 true。
 */
export function isCacheNewer(cacheGenerated, bundledGenerated) {
  if (typeof cacheGenerated !== 'string' || typeof bundledGenerated !== 'string') return false
  const cacheMs = Date.parse(cacheGenerated)
  const bundledMs = Date.parse(bundledGenerated)
  return Number.isFinite(cacheMs) && Number.isFinite(bundledMs) && cacheMs > bundledMs
}

/** 原子写入 JSON 缓存：先独占写临时文件再 rename，失败时清理临时文件且不动原缓存。 */
function writeAtomicJson(dir, file, value) {
  mkdirSync(dir, { recursive: true })
  const target = join(dir, file)
  const temp = `${target}.${randomUUID()}.tmp`
  const fd = openSync(temp, 'wx')
  try {
    try {
      writeFileSync(fd, `${JSON.stringify(value)}\n`)
    } finally {
      closeSync(fd)
    }
    renameSync(temp, target)
  } catch (error) {
    rmSync(temp, { force: true })
    const wrapped = new Error(`failed to write capability cache: ${error instanceof Error ? error.message : String(error)}`)
    wrapped.code = 'storage'
    throw wrapped
  }
}

/** 读取并校验磁盘缓存；文件不存在、JSON 损坏或结构不合格时返回 undefined。 */
function readCachedCapabilities(dir) {
  let parsed
  try {
    parsed = JSON.parse(readFileSync(join(dir, CAPABILITIES_CACHE_FILE), 'utf8'))
  } catch {
    return undefined
  }
  if (!isPlainObject(parsed) || parsed.source !== 'live' || !isValidCapabilityDataset(parsed)) {
    return undefined
  }
  return {
    generated: parsed.generated,
    source: 'live',
    modelsDev: parsed.modelsDev,
    openRouter: parsed.openRouter,
    endpoints: parsed.endpoints,
  }
}

/**
 * 创建能力数据存储：读（GET）永远不联网，刷新（POST）按需现抓并原子写盘；并发刷新合并为一次抓取。
 * @param {{ dir?: string, env?: { DSH_HOME?: string }, bundled?: object, config?: object, sources?: { modelsDev: string, openRouter: string }, fetchImpl?: typeof fetch, now?: () => number }} [options]
 * @returns {{ get: () => object, refresh: () => Promise<object>, dispose: () => void }}
 */
export function createCapabilitiesStore({
  dir,
  env,
  bundled = GENERATED_CAPABILITIES,
  config,
  sources,
  fetchImpl,
  now,
} = {}) {
  const settings = parseModelSettingsConfig(config)
  const lifetime = new AbortController()
  let inFlight = null

  const cacheDir = () => dir ?? workbenchDataDir(env ?? process.env)

  const bundledPayload = () => ({
    generated: bundled.generated,
    source: 'bundled',
    modelsDev: bundled.modelsDev,
    openRouter: bundled.openRouter,
    endpoints: bundled.endpoints,
  })

  function get() {
    const cached = readCachedCapabilities(cacheDir())
    if (cached !== undefined && isCacheNewer(cached.generated, bundled.generated)) {
      return cached
    }
    return bundledPayload()
  }

  function refresh() {
    if (inFlight !== null) return inFlight
    const task = (async () => {
      const live = await fetchLiveCapabilities({
        timeoutMs: settings.capabilitiesTimeoutMs,
        maxBytes: settings.capabilitiesMaxBytes,
        minModels: settings.capabilitiesMinModels,
        sources,
        fetchImpl,
        signal: lifetime.signal,
        now,
      })
      writeAtomicJson(cacheDir(), CAPABILITIES_CACHE_FILE, live)
      return live
    })()
    inFlight = task
    return task.finally(() => {
      if (inFlight === task) inFlight = null
    })
  }

  function dispose() {
    lifetime.abort()
  }

  return { get, refresh, dispose }
}
