/**
 * 派活历史持久化：JSONL 落盘，重启可查，带过滤与统计。
 *
 * 每行一条 InvokeRecord：
 *   { callId, direction: 'outbound'|'inbound', target, capability,
 *     startedAt, endedAt, durationMs, status: 'ok'|'failed', code?,
 *     prompt, text }
 * prompt/text 做上限截断，避免历史文件无限膨胀；完整结果由当次 invoke 响应给出。
 * 存储目录由调用方给（config.invokeStoreDir），留空则只内存、不落盘（与 RoomStore 口径一致）。
 */
import { mkdirSync, appendFileSync, readFileSync, writeFileSync, existsSync, chmodSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const FILE = 'invoke.jsonl'
const MAX_PROMPT = 500
const MAX_TEXT = 2000

const clip = (value, max) => {
  const str = typeof value === 'string' ? value : ''
  return str.length > max ? `${str.slice(0, max)}…(truncated)` : str
}

export class InvokeStore {
  constructor({ dir, maxLines = 1000, logger } = {}) {
    this.dir = dir ? resolve(dir) : ''
    this.maxLines = Number(maxLines) || 1000
    this.logger = logger ?? (() => {})
    if (this.dir) {
      try {
        mkdirSync(this.dir, { recursive: true, mode: 0o700 })
        // M5：收紧升级前遗留的 0o644 目录/文件权限（Windows 上 chmod 有限，容错）。
        try { chmodSync(this.dir, 0o700) } catch { /* 平台限制容错 */ }
        for (const name of readdirSync(this.dir)) {
          if (!name.endsWith('.jsonl') && !name.endsWith('.json')) continue
          try {
            const p = join(this.dir, name)
            if (statSync(p).isFile()) chmodSync(p, 0o600)
          } catch { /* 单文件容错 */ }
        }
      }
      catch (err) { this.logger(`[invoke-store] 建目录失败: ${err.message}`); this.dir = '' }
    }
  }

  get enabled() { return !!this.dir }
  get file() { return join(this.dir, FILE) }

  /** 追加一条派活记录；超上限裁掉最旧的行。失败不影响主流程。 */
  append(record) {
    if (!this.enabled) return false
    try {
      const line = `${JSON.stringify({
        callId: String(record?.callId ?? ''),
        direction: record?.direction === 'inbound' ? 'inbound' : 'outbound',
        target: String(record?.target ?? ''),
        capability: String(record?.capability ?? ''),
        startedAt: Number(record?.startedAt) || Date.now(),
        endedAt: Number(record?.endedAt) || Date.now(),
        durationMs: Number(record?.durationMs) || 0,
        status: record?.status === 'ok' ? 'ok' : 'failed',
        ...(record?.code ? { code: String(record.code) } : {}),
        prompt: clip(record?.prompt, MAX_PROMPT),
        text: clip(record?.text, MAX_TEXT),
      })}\n`
      // R9：prompt/text 可能含敏感内容，收紧文件权限（敏感部署设 invokeStoreDir='none' 禁用落盘）。
      appendFileSync(this.file, line, { encoding: 'utf8', mode: 0o600 })
      this.trim()
      return true
    } catch (err) {
      this.logger(`[invoke-store] 写入失败: ${err.message}`)
      return false
    }
  }

  /** 读历史：支持 direction/target/status 过滤，返回最新的 limit 条。 */
  read({ limit = 100, direction, target, status } = {}) {
    if (!this.enabled || !existsSync(this.file)) return []
    try {
      const lines = readFileSync(this.file, 'utf8').split('\n').filter(l => l.trim())
      const all = lines.map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
      const filtered = all.filter(r =>
        (!direction || r.direction === direction)
        && (!target || r.target === target)
        && (!status || r.status === status))
      return filtered.slice(-Math.max(1, Number(limit) || 100)).reverse() // 最新在前
    } catch { return [] }
  }

  /** 汇总统计（给健康诊断用）：总数、成功/失败、平均耗时。 */
  stats() {
    const rows = this.read({ limit: this.maxLines })
    const ok = rows.filter(r => r.status === 'ok').length
    const durations = rows.map(r => r.durationMs || 0)
    return {
      total: rows.length,
      ok,
      failed: rows.length - ok,
      avgDurationMs: durations.length
        ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : 0,
    }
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
