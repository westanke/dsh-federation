/**
 * 传输层对称加密（AES-256-GCM）：为 direct TCP 的 NDJSON 帧加端到端加密。
 * 密钥由共享 secret 派生（SHA-256）；iroh 隧道自带加密，不需要这一层。
 *
 * 线格式：一行 `FED1.<ivB64>.<tagB64>.<ctB64>`，仍是换行分隔，不改分帧逻辑。
 * 兼容：不以 `FED1.` 开头的行按明文处理（混合部署/未启用加密的对端）。
 */
import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const PREFIX = 'FED1.'

export function deriveKey(secret) {
  return createHash('sha256').update(String(secret ?? '')).digest() // 32 bytes
}

/** 加密一段明文字符串，返回单行密文。 */
export function encryptLine(plain, key) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${PREFIX}${iv.toString('base64')}.${tag.toString('base64')}.${ct.toString('base64')}`
}

/**
 * 解密一行；明文默认原样返回；密文校验失败返回 null。
 * @param {string} line 单行线协议
 * @param {Buffer} key 派生密钥
 * @param {boolean} [strict=false] 严格模式：无 FED1. 前缀的明文帧一律拒绝（返回 null），
 *   用于配置了 sharedSecret 的端点，防止攻击者用明文绕过加密（M4）。
 */
export function decryptLine(line, key, strict = false) {
  if (!line.startsWith(PREFIX)) return strict ? null : line // 明文兼容 / 严格拒绝
  const parts = line.slice(PREFIX.length).split('.')
  if (parts.length !== 3) return null
  try {
    const iv = Buffer.from(parts[0], 'base64')
    const tag = Buffer.from(parts[1], 'base64')
    const ct = Buffer.from(parts[2], 'base64')
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8')
  } catch {
    return null // 认证失败/密钥错误：静默丢弃
  }
}
