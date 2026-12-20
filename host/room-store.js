/**
 * 房间消息持久化：JSONL 落盘，重启不丢，可按房间回放。
 *
 * 格式：每行一条 FedRoomMessage JSON。按 roomId 分文件（文件名做安全化）。
 * 上限：单文件 maxLines 条，超出裁掉最旧；避免无限增长。
 * 存储目录由调用方给（config.roomStoreDir），插件不自己猜路径。
 */
import { mkdirSync, appendFileSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

function safeName(roomId) {
  return String(roomId ?? 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'default'
}

export class RoomStore {
  constructor({ dir, maxLines = 2000, logger } = {}) {
    this.dir = dir ? resolve(dir) : ''
    this.maxLines = Number(maxLines) || 2000
    this.logger = logger ?? (() => {})
    if (this.dir) {
      try { mkdirSync(this.dir, { recursive: true }) }
      catch (err) { this.logger(`[room-store] 建目录失败: ${err.message}`); this.dir = '' }
    }
  }

  get enabled() { return !!this.dir }

  file(roomId) { return join(this.dir, `${safeName(roomId)}.jsonl`) }

  /** 追加一条消息；超上限时裁剪最旧的行。 */
  append(roomId, message) {
    if (!this.enabled) return false
    try {
      const file = this.file(roomId)
      const line = `${JSON.stringify(message)}\n`
      appendFileSync(file, line, 'utf8')
      this.trim(file)
      return true
    } catch (err) {
      this.logger(`[room-store] 写入失败: ${err.message}`)
      return false
    }
  }

  /** 回放某房间消息（limit 条最新的）。 */
  read(roomId, limit = 200) {
    if (!this.enabled) return []
    const file = this.file(roomId)
    if (!existsSync(file)) return []
    try {
      const lines = readFileSync(file, 'utf8').split('\n').filter(l => l.trim())
      const selected = lines.slice(-Math.max(1, Number(limit) || 200))
      return selected.map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
    } catch { return [] }
  }

  /** 列出所有房间。 */
  rooms() {
    if (!this.enabled) return []
    try {
      return readdirSync(this.dir).filter(f => f.endsWith('.jsonl')).map(f => f.slice(0, -6))
    } catch { return [] }
  }

  trim(file) {
    try {
      const lines = readFileSync(file, 'utf8').split('\n').filter(l => l.trim())
      if (lines.length > this.maxLines) {
        writeFileSync(file, `${lines.slice(-this.maxLines).join('\n')}\n`, 'utf8')
      }
    } catch { /* 裁剪失败不影响主流程 */ }
  }
}
