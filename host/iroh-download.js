/**
 * iroh-serve 二进制多源竞速下载：选包 → 三源并行比较 → sha256 校验 → 安全落盘。
 *
 * 实测（2026-12-20 本机，5.7MB linux-amd64）：AtomGit 0.43s / Gitee 3.78s /
 * GitHub 60s 超时（只到 2MB）。所以默认三源同时拉，谁先完整且校验通过谁胜出，
 * 其余立即 abort —— 不硬编码「国内源优先」，让实际速度说话，同时按实测快慢排序。
 *
 * 设计约束：
 *   - 资产名白名单映射（platform-arch → release 资产），绝不拼接用户输入进 URL（防 SSRF）；
 *   - 三源 sha256 交叉验证一致才用，防单源投毒；
 *   - 单源超时 20s、体积上限 64MB，防慢源拖死、防磁盘打满；
 *   - 落盘默认工作区 var/iroh/（不用 /tmp），Unix chmod 0o755；
 *   - 失败只回固定码，绝不把宿主绝对路径或上游错误文本透给面板。
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, writeFile, unlink, chmod, rename } from 'node:fs/promises'
import path from 'node:path'

export const IROH_SERVE_VERSION = '0.1.0'
export const IROH_DOWNLOAD_MAX_BYTES = 64 * 1024 * 1024
export const IROH_DOWNLOAD_TIMEOUT_MS = 20000
const NONEMPTY = v => typeof v === 'string' && v.trim().length > 0

/** 三个镜像源，按本机实测快慢排序（竞速时同速取前者）。 */
const MIRRORS = Object.freeze([
  { id: 'atomgit', base: 'https://atomgit.com/westanke163/dsh-remote-bridge/releases/download/iroh-serve-v0.1.0' },
  { id: 'gitee', base: 'https://gitee.com/westanke/dsh-remote-bridge/releases/download/iroh-serve-v0.1.0' },
  { id: 'github', base: 'https://github.com/westanke/dsh-remote-bridge/releases/download/iroh-serve-v0.1.0' },
])

/** platform-arch → release 资产名（三站同 tag 同资产，逐字节一致）。 */
const ASSETS = Object.freeze({
  'win32-x64': 'iroh-serve-0.1.0-windows-amd64.exe',
  'darwin-x64': 'iroh-serve-0.1.0-darwin-amd64',
  'darwin-arm64': 'iroh-serve-0.1.0-darwin-arm64',
  'linux-x64': 'iroh-serve-0.1.0-linux-amd64',
  'linux-arm64': 'iroh-serve-0.1.0-linux-arm64',
})

/** 面板下拉候选（与 ASSETS 同源）。 */
export function supportedPlatforms() {
  return Object.keys(ASSETS).map(key => {
    const [platform, arch] = key.split('-')
    return { platform, arch, asset: ASSETS[key] }
  })
}

/** 按平台/架构解析资产与三源 URL；不支持返回 null。 */
export function assetForPlatform(platform, arch) {
  if (typeof platform !== 'string' || typeof arch !== 'string') return null
  const asset = ASSETS[`${platform}-${arch}`]
  if (!asset) return null
  return {
    asset,
    urls: MIRRORS.map(m => ({
      id: m.id,
      url: `${m.base}/${asset}`,
      shaUrl: `${m.base}/${asset}.sha256`,
    })),
  }
}

/** 默认落盘目录：工作区 var/iroh（相对 cwd，禁 /tmp）。 */
export function defaultDownloadDir() {
  return path.resolve('var/iroh')
}

/** 已下载二进制的目标路径（供 resolveIrohBinary 自动探测）。 */
export function binaryPathForPlatform(dir, platform, arch) {
  const info = assetForPlatform(platform, arch)
  return info ? path.join(dir, info.asset) : ''
}

/** 解析 `<64hex>  <filename>` 格式的 sha256 文件；文件名不匹配视为无效。 */
export function parseSha256(text, asset) {
  if (typeof text !== 'string') return ''
  const m = /(?:^|\n)\s*([a-fA-F0-9]{64})\s+\*?([^\r\n]+)/.exec(text)
  if (!m) return ''
  const name = m[2].trim().replace(/^\*/, '')
  if (name !== asset && name !== path.basename(asset)) return ''
  return m[1].toLowerCase()
}

const fail = code => ({ ok: false, code })

function deadline(signals, timeoutMs) {
  return AbortSignal.any([...signals.filter(Boolean), AbortSignal.timeout(timeoutMs)])
}

/** R8：仅允许同 origin 重定向，防下载被 302 导向第三方域。 */
async function fetchSameOrigin(fetchImpl, rawUrl, timeoutMs, signals) {
  const origin = new URL(rawUrl).origin
  let current = rawUrl
  for (let hop = 0; hop <= 3; hop++) {
    const res = await fetchImpl(current, { redirect: 'manual', signal: deadline(signals, timeoutMs) })
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers?.get?.('location')
      if (!NONEMPTY(loc)) throw Object.assign(new Error('redirect-no-location'), { code: 'redirect-denied' })
      const next = new URL(loc, current)
      if (next.origin !== origin) throw Object.assign(new Error('cross-origin-redirect'), { code: 'redirect-denied' })
      current = next.toString()
      continue
    }
    return res
  }
  throw Object.assign(new Error('too-many-redirects'), { code: 'redirect-denied' })
}

/** 三源并行取 sha256，交叉验证一致（防单源投毒）。 */
async function resolveExpectedHash(info, fetchImpl, timeoutMs, signal) {
  const hashes = await Promise.all(info.urls.map(async u => {
    try {
      const res = await fetchSameOrigin(fetchImpl, u.shaUrl, timeoutMs, [signal])
      if (!res.ok) return ''
      return parseSha256(await res.text(), info.asset)
    } catch { return '' }
  }))
  const valid = hashes.filter(Boolean)
  if (valid.length < 2) return null // 至少 2 源一致才接受，防单源投毒（M1）
  const expected = valid[0]
  return valid.every(h => h === expected) ? expected : null
}

/** 三源并行下载，谁先完整且校验通过谁胜出；失败抛错供 Promise.any 判定。 */
async function raceDownload(u, expected, fetchImpl, timeoutMs, controller, signal) {
  const res = await fetchSameOrigin(fetchImpl, u.url, timeoutMs, [controller.signal, signal])
  if (!res.ok) throw Object.assign(new Error('http'), { code: 'download-failed' })
  const len = Number(res.headers?.get?.('content-length'))
  if (Number.isFinite(len) && len > IROH_DOWNLOAD_MAX_BYTES) {
    throw Object.assign(new Error('too-large'), { code: 'payload-too-large' })
  }
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > IROH_DOWNLOAD_MAX_BYTES) {
    throw Object.assign(new Error('too-large'), { code: 'payload-too-large' })
  }
  if (createHash('sha256').update(buf).digest('hex') !== expected) {
    throw Object.assign(new Error('checksum'), { code: 'checksum-mismatch' })
  }
  return { source: u.id, buf }
}

/**
 * 下载并校验指定平台的 iroh-serve（三源竞速）。
 * @param {{platform:string, arch:string, dir?:string, fetchImpl?:Function, timeoutMs?:number,
 *          signal?:AbortSignal}} opts
 * @returns {Promise<{ok:true, path:string, asset:string, sha256:string, size:number, source:string}
 *                  |{ok:false, code:string}>}
 */
export async function downloadIrohBinary({
  platform, arch, dir = defaultDownloadDir(), fetchImpl = fetch,
  timeoutMs = IROH_DOWNLOAD_TIMEOUT_MS, signal,
} = {}) {
  const info = assetForPlatform(platform, arch)
  if (!info) return fail('unsupported-platform')

  const expected = await resolveExpectedHash(info, fetchImpl, timeoutMs, signal)
  if (!expected) return fail('checksum-mismatch')

  const controllers = info.urls.map(() => new AbortController())
  const attempts = info.urls.map((u, i) =>
    raceDownload(u, expected, fetchImpl, timeoutMs, controllers[i], signal))
  const winner = await Promise.any(attempts).catch(() => null)
  controllers.forEach(c => c.abort())
  if (!winner) return fail('download-failed')

  const target = path.join(dir, info.asset)
  const tmp = `${target}.${process.pid}.${Date.now()}.${randomUUID().slice(0, 8)}.tmp` // 同毫秒并发不碰撞（L8）
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(tmp, winner.buf, { mode: 0o755 })
    if (process.platform !== 'win32') await chmod(tmp, 0o755)
    // Windows 上 rename 到已存在的目标会抛 EPERM/EEXIST；先移除旧文件（M2/W1）。
    // 若旧目标正被 iroh-serve 占用，unlink 也失败 → 落入 catch 回固定码，不静默成功。
    await unlink(target).catch(() => {})
    await rename(tmp, target)
    return {
      ok: true, path: target, asset: info.asset, sha256: expected,
      size: winner.buf.length, source: winner.source,
    }
  } catch {
    await unlink(tmp).catch(() => {})
    return fail('runtime-error')
  }
}
