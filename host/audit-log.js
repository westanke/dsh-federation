/**
 * 安全审计日志：JSONL 落盘，只记事件与事实，不记令牌/密钥/完整 prompt。
 *
 * 每行一条：{ ts, event, peer?, callId?, reason?, detail? }
 * 事件名是稳定锚点（见 EVENTS），REST /federation/audit 可按 event/peer 过滤。
 * dir 留空则禁用（不缓冲、不落盘），与 RoomStore/InvokeStore 口径一致。
 */
import { mkdirSync, appendFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const FILE = 'audit.jsonl'

export const EVENTS = Object.freeze({
  HELLO_BAD_TOKEN: 'hello-bad-token',
  HELLO_UNLISTED: 'hello-unlisted',
  HELLO_SELF: 'hello-self',
  FRAME_INVALID: 'frame-invalid',
  FRAME_OVERSIZE: 'frame-oversize',
  CIPHER_REJECT: 'cipher-reject',
  INVOKE_DENIED_PEER: 'invoke-denied-peer',
  INVOKE_DENIED_CAPABILITY: 'invoke-denied-capability',
  INVOKE_CANCELLED: 'invoke-cancelled',
  INVOKE_TIMEOUT: 'invoke-timeout',
})

export class AuditLog {
  constructor({ dir, maxLines = 2000, logger } = {}) {
    this.dir = dir ? resolve(dir) : ''
    this.maxLines = Number(maxLines) || 2000
    this.logger = logger ?? (() => {})
    if (this.dir) {
      try { mkdirSync(this.dir, { recursive: true }) }
      catch (err) { this.logger(`[audit] 建目录失败: ${err.message}`); this.dir = '' }
    }
  }

  get enabled() { return !!this.dir }
  get file() { return join(this.dir, FILE) }

  /** 记一条事件；失败不影响主流程。detail 只放可公开事实，不放凭据。 */
  record(event, detail = {}) {
    if (!this.enabled) return false
    try {
      const line = `${JSON.stringify({
        ts: Date.now(),
        event: String(event),
        ...(detail.peer ? { peer: String(detail.peer) } : {}),
        ...(detail.callId ? { callId: String(detail.callId) } : {}),
        ...(detail.reason ? { reason: String(detail.reason) } : {}),
        ...(Array.isArray(detail.diagnostics) && detail.diagnostics.length
          ? { diagnostics: detail.diagnostics.map(String).slice(0, 8) } : {}),
      })}\n`
      appendFileSync(this.file, line, 'utf8')
      this.trim()
      return true
    } catch (err) {
      this.logger(`[audit] 写入失败: ${err.message}`)
      return false
    }
  }

  read({ limit = 100, event, peer } = {}) {
    if (!this.enabled || !existsSync(this.file)) return []
    try {
      const lines = readFileSync(this.file, 'utf8').split('\n').filter(l => l.trim())
      const all = lines.map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
      const filtered = all.filter(r => (!event || r.event === event) && (!peer || r.peer === peer))
      return filtered.slice(-Math.max(1, Number(limit) || 100)).reverse()
    } catch { return [] }
  }

  /** 按事件名汇总计数（给健康/诊断用）。 */
  stats() {
    const counts = {}
    for (const row of this.read({ limit: this.maxLines })) {
      counts[row.event] = (counts[row.event] ?? 0) + 1
    }
    return counts
  }

  trim() {
    try {
      const lines = readFileSync(this.file, 'utf8').split('\n').filter(l => l.trim())
      if (lines.length > this.maxLines) {
        writeFileSync(this.file, `${lines.slice(-this.maxLines).join('\n')}\n`, 'utf8')
      }
    } catch { /* 裁剪失败不影响主流程 */ }
  }
}
