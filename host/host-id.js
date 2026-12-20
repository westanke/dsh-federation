/**
 * 稳定主机 ID：按硬件标识派生，同一台机器重启/换 IP 不变，用来给交换文件固定命名。
 *
 * 来源优先级（取第一个可用的）：
 *   1. /etc/machine-id（systemd，装系统时生成，最稳定）
 *   2. /sys/class/dmi/id/product_uuid（主板 UUID）
 *   3. 第一块非回环网卡 MAC + hostname 的哈希
 * 全部经 SHA-256 取前 12 位 hex，避免把原始硬件标识直接暴露在私有仓库文件名里。
 *
 * 可用 config.hostId 覆盖（多实例同机、或想用语义名时）。
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import os from 'node:os'

function firstLine(path) {
  try {
    const text = readFileSync(path, 'utf8').trim().split('\n')[0]?.trim()
    return text && text.length > 0 ? text : undefined
  } catch { return undefined }
}

function macFallback() {
  const ifaces = os.networkInterfaces?.() ?? {}
  for (const list of Object.values(ifaces)) {
    for (const addr of list ?? []) {
      if (addr && !addr.internal && addr.mac && addr.mac !== '00:00:00:00:00:00') return addr.mac
    }
  }
  return os.hostname?.() ?? 'unknown-host'
}

/** 返回 { id, source }；id 是 12 位 hex，可作文件名。 */
export function detectHostId() {
  const machineId = firstLine('/etc/machine-id')
  if (machineId) return { id: hash(machineId), source: 'machine-id' }

  const uuid = firstLine('/sys/class/dmi/id/product_uuid')
  if (uuid) return { id: hash(uuid), source: 'dmi-uuid' }

  return { id: hash(macFallback()), source: 'mac+hostname' }
}

/** 对 config 覆盖值也做规范化（取哈希），保证文件名统一是 12 位 hex。 */
export function normalizeHostId(value) {
  const raw = typeof value === 'string' ? value.trim() : ''
  return raw ? hash(raw) : undefined
}

function hash(input) {
  return createHash('sha256').update(input).digest('hex').slice(0, 12)
}
