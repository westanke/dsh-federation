/**
 * 传输层对称加密（AES-256-GCM）：为 direct TCP 的 NDJSON 帧加端到端加密。
 * 测试版本不向前兼容：主密钥由 scrypt 慢哈希派生，每帧再以随机 salt + HKDF 派生独立帧密钥。
 * 线格式：`FED2.<saltB64>.<ivB64>.<tagB64>.<ctB64>`，仍是换行分隔，不改分帧逻辑。
 * 无 FED2. 前缀或认证失败的帧一律拒绝，不回落明文。
 */
import { createHash, createCipheriv, createDecipheriv, randomBytes, scryptSync, hkdfSync } from 'node:crypto'

const PREFIX = 'FED2.'
const MASTER_SALT = 'dsh-federation-v2-key-derivation'
const HKDF_INFO = 'dsh-federation-line-v2'
const SALT_BYTES = 16
const IV_BYTES = 12
const TAG_BYTES = 16
const AUTH_SALT = Buffer.from('dsh-federation-frame-auth-salt-v1', 'utf8')

/** 慢哈希派生主密钥（scrypt，抗离线爆破，替代原单次 SHA-256）。 */
export function deriveKey(secret) {
  return scryptSync(String(secret ?? ''), MASTER_SALT, 32) // 32 bytes
}

/**
 * 从私密会合仓 token 单向派生联邦帧 authToken（0.0.31）：
 * 确定性、两端共享同一会合 token 即自动一致，且联邦 peer 无法由派生值反推 gitToken。
 * scope 隔离不同会合域；空输入返回空串，装配层仍按 fail-closed 拒启。
 */
export function deriveAuthToken(sourceToken, scope = '') {
  if (typeof sourceToken !== 'string' || !sourceToken.trim()) return ''
  const ikm = Buffer.from(sourceToken.trim(), 'utf8')
  const info = Buffer.from(`dsh-federation-frame-auth-v1|${scope}`, 'utf8')
  return Buffer.from(hkdfSync('sha256', ikm, AUTH_SALT, info, 32)).toString('hex')
}

/** 每帧随机 salt 经 HKDF 派生独立帧密钥：相同明文也不会产生相同密文。 */
function frameKey(key, salt) {
  return Buffer.from(hkdfSync('sha256', key, salt, HKDF_INFO, 32))
}

/** 加密一段明文字符串，返回单行密文。 */
export function encryptLine(plain, key) {
  const salt = randomBytes(SALT_BYTES)
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', frameKey(key, salt), iv)
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${PREFIX}${salt.toString('base64')}.${iv.toString('base64')}.${tag.toString('base64')}.${ct.toString('base64')}`
}

/** 解密一行；仅认 FED2. 密文，其余（含明文与旧 FED1.）一律返回 null。 */
export function decryptLine(line, key) {
  if (typeof line !== 'string' || !line.startsWith(PREFIX)) return null
  const parts = line.slice(PREFIX.length).split('.')
  if (parts.length !== 4) return null
  try {
    const salt = Buffer.from(parts[0], 'base64')
    const iv = Buffer.from(parts[1], 'base64')
    const tag = Buffer.from(parts[2], 'base64')
    const ct = Buffer.from(parts[3], 'base64')
    if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES || tag.length !== TAG_BYTES) return null
    const decipher = createDecipheriv('aes-256-gcm', frameKey(key, salt), iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8')
  } catch {
    return null // 认证失败/密钥错误：静默丢弃
  }
}

/**
 * 有界密文帧抗重放窗口（M10）：缓存最近见过的密文帧摘要（FIFO）。
 * 每帧 salt/IV 随机，合法帧不会重复；截获的同一密文帧重放会被拒收并写审计。
 */
export function createLineReplayGuard(capacity = 4096) {
  const seen = new Set()
  return {
    /** 返回 true 表示该密文帧已见过（重放）。 */
    seen(line) {
      const digest = createHash('sha256').update(line).digest('hex')
      if (seen.has(digest)) return true
      seen.add(digest)
      if (seen.size > capacity) seen.delete(seen.values().next().value)
      return false
    },
    get size() { return seen.size },
  }
}
