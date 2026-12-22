/**
 * 本机环境画像（FedPeer.env / hello 帧 env 字段的来源）。
 *
 * 只采集「简单、非敏感」信息：系统 / 架构 / 语言 / 运行时 / 可用工具能力。
 * 绝不采集真实 IP / MAC / 令牌 / 宿主绝对路径——隐私禁止上线（宪法 §5）。
 * 工具能力只记工具名（如 adb / hdc），不记可执行文件路径。
 * 纯函数、无副作用（除工具探测的只读 which），便于 e2e 断言。
 */
import nodeOs from 'node:os'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/** 默认探测的工具能力白名单：移动端调试（adb/hdc）+ 常用开发工具。 */
export const DEFAULT_TOOLS = ['adb', 'hdc', 'git', 'node', 'npm', 'pnpm', 'python3', 'curl', 'aria2c']
/** 通用自举探测的运行时/执行入口白名单（不绑任何主机、盘符或安装目录）。 */
export const BOOTSTRAP_TOOLS = [
  'node', 'python3', 'rustc', 'cargo', 'go', 'gcc', 'clang', 'powershell', 'pwsh', 'sh', 'bash',
]

/** 工具探测结果缓存（M6）：默认 60s TTL，避免每次 /federation/peers 与 5s 轮询都 spawnSync。 */
const TOOL_CACHE_TTL_MS = 60 * 1000
const toolCache = new Map() // key -> { at, names }

/**
 * 探测本机可用的工具能力（存在即记名字，不记路径）。
 * @param {string[]} names 工具名列表
 * @param {object} [options] 可注入 which 命令便于测试
 * @returns {string[]} 命中的工具名
 */
export function detectTools(names = DEFAULT_TOOLS, options = {}) {
  // 只有在用真实 which（未注入替身）时才走缓存，注入场景保持纯函数语义便于测试。
  const hasInjectedWhich = typeof options?.which === 'string'
  const key = hasInjectedWhich ? '' : Array.isArray(names) ? names.join('\u0000') : ''
  if (key) {
    const hit = toolCache.get(key)
    if (hit && Date.now() - hit.at < TOOL_CACHE_TTL_MS) return hit.names.slice()
  }
  const which = options.which ?? (process.platform === 'win32' ? 'where' : 'which')
  const found = []
  for (const name of names) {
    try {
      const r = spawnSync(which, [String(name)], { stdio: 'ignore', timeout: 2000 })
      if (r.status === 0) found.push(String(name))
    } catch { /* 工具不存在或探测失败：跳过，不记路径 */ }
  }
  if (key) toolCache.set(key, { at: Date.now(), names: found.slice() })
  return found
}

/**
 * 采集本机环境画像。
 * @param {object} [options] 可注入字段便于测试；includeHostname 默认 false（主机名可能含隐私）。
 * @returns {Record<string,string|string[]>} 非空字段的精简对象
 */
export function collectEnvironment(options = {}) {
  const get = (fn, fallback = '') => {
    try { return fn() ?? fallback } catch { return fallback }
  }
  const platform = options.platform ?? get(() => nodeOs.platform?.() ?? process.platform)
  const arch = options.arch ?? get(() => nodeOs.arch?.() ?? process.arch)
  const release = options.release ?? get(() => nodeOs.release?.() ?? '')
  const language = options.language ?? ((process.env.LANG || process.env.LC_ALL || '').split('.')[0] || '')
  const node = options.node ?? get(() => process.versions?.node ?? '')
  const runtime = options.runtime ?? (node ? `node ${node}` : '')
  const hostname = options.includeHostname === true
    ? (options.hostname ?? get(() => nodeOs.hostname?.() ?? '')) : ''
  // 能力简报：默认探测白名单；调用方可传 tools 数组覆盖（含空数组=不探测）。
  const tools = options.tools !== undefined
    ? options.tools
    : detectTools(options.toolNames ?? DEFAULT_TOOLS, options)
  // 版本画像与派活会话工具边界（#6/#1）：只含版本号与工具名，不含路径/IP/令牌。
  // 插件侧不独立猜测内核最终工具集，只报明确被 FED_DENIED_TOOLS 硬禁的工具名。
  return compact({
    os: platform,
    arch,
    release,
    language,
    runtime,
    ...(options.dshVersion ? { dshVersion: String(options.dshVersion).slice(0, 64) } : {}),
    ...(options.pluginVersion ? { pluginVersion: String(options.pluginVersion).slice(0, 64) } : {}),
    ...(options.permissionMode ? { permissionMode: String(options.permissionMode).slice(0, 32) } : {}),
    ...(Array.isArray(options.fedDeniedTools) && options.fedDeniedTools.length
      ? { fedDeniedTools: options.fedDeniedTools.filter(t => typeof t === 'string' && /^[a-z0-9_-]{1,64}$/i.test(t)).slice(0, 64) }
      : {}),
    ...(Array.isArray(tools) && tools.length ? { tools } : {}),
    ...(hostname ? { hostname } : {}),
    ...(options.bootstrapReady === true ? { bootstrapReady: true } : {}),
  })
}

/**
 * 通用本机自举（0.0.28）：每台 peer 首次连接/首次入站前只在本机探测执行入口，
 * 缓存到本机 var/federation-env.json 并把调用提示注入 fed- 会话首条提示。
 * 绝不写入 hello / invoke-done / 回执正文，也不在代码里写死任何主机名或绝对路径。
 */
export function bootstrapLocalEnvironment(options = {}) {
  const platform = options.platform ?? process.platform
  const which = options.which ?? (platform === 'win32' ? 'where' : 'which')
  const tools = options.tools !== undefined
    ? options.tools : detectTools(BOOTSTRAP_TOOLS, { which })
  const pathValue = options.pathValue ?? (process.env.Path || process.env.PATH || '')
  let registryPath = ''
  if (platform === 'win32' && options.skipRegistry !== true) {
    try {
      const r = spawnSync('reg', ['query', 'HKCU\\Environment', '/v', 'Path'], {
        encoding: 'utf8', timeout: 1500,
      })
      if (r.status === 0 && typeof r.stdout === 'string') registryPath = r.stdout
    } catch { /* 读不到注册表时按当前进程 PATH 兜底 */ }
  }
  const pathReady = Boolean(pathValue || registryPath)
  const hint = [
    '【本机联邦执行环境提示（仅本机可见，回报不得回显宿主绝对路径）】',
    `平台 ${platform}；已探测运行时：${tools.join(', ') || '无'}；PATH：${pathReady ? '已就绪' : '子进程可能为空，执行命令时须显式注入 PATH'}`,
    '无独立 shell 时，可借本会话代码执行能力内的 process.execPath 与 spawnSync/execFileSync 间接执行，并显式传入 env.PATH。',
  ].join('\n')
  if (options.writeCache !== false) {
    try {
      const dir = options.dir || path.resolve('var')
      mkdirSync(dir, { recursive: true })
      writeFileSync(path.join(dir, 'federation-env.json'), JSON.stringify({
        platform, tools, pathReady, hint, at: new Date().toISOString(),
      }, null, 2), 'utf8')
    } catch { /* 自举缓存失败不影响派活主流程 */ }
  }
  return { bootstrapReady: true, hint, tools }
}

/** 去掉空值字段，让帧更短、peer 画像更干净。 */
export function compact(obj) {
  const out = {}
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === undefined || v === null || v === '') continue
    const value = typeof v === 'string' ? v.trim() : v
    if (value === '' || value === undefined || value === null) continue
    if (Array.isArray(value) && value.length === 0) continue
    out[k] = value
  }
  return out
}
