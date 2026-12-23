/**
 * 跨主机文件/附件传输（dsh-federation · 独立实现）。
 *
 * 走联邦 daemon 已有的传输层（NDJSON over TCP / iroh 隧道），不新开端口：
 *   发送端：file-offer（元数据） → 若干 file-chunk（base64 分片） → 等 file-done；
 *   接收端：缓冲分片 → 收齐后 sha256 校验 → 落盘到配置目录 → 回 file-done。
 *
 * 设计约束：
 *   - 单帧必须小于 FED_FRAME_MAX_BYTES（64KB），故原始分片固定 24KB（base64 后 32KB）；
 *   - 文件总大小有硬上限（默认 8MB），防止把对端内存/磁盘打满；
 *   - 文件名只接受安全字符（basename + 拒绝 `..` / 路径分隔符 / 控制字符），杜绝路径穿越；
 *   - 来源 peer 必须与 offer 绑定的一致，分片只认该 peer（防伪造注入）；
 *   - 落盘目录由配置显式指定，默认工作区下的 federation-files（不用 /tmp）；
 *   - 元数据写 manifest.json（有界 200 条），重启后 /file/list 仍能给出来源与校验值。
 *
 * 失败只回固定码（file-* 帧的 code 字段），绝不把宿主绝对路径或内核错误透给对端。
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile, readdir, stat, unlink } from 'node:fs/promises'
import path from 'node:path'

/** 原始分片 24KB → base64 32KB，加 JSON 开销仍远低于 64KB 帧上限。 */
export const FILE_CHUNK_BYTES = 24 * 1024
/** 默认单文件上限 8MB。 */
export const FILE_MAX_BYTES = 8 * 1024 * 1024
/** manifest 最多保留条数。 */
export const FILE_MANIFEST_MAX = 200
/** 默认传输超时。 */
export const FILE_TIMEOUT_MS = 120000

const CODE = {
  INVALID: 'invalid-params',
  TOO_LARGE: 'payload-too-large',
  NOT_FOUND: 'peer-not-found',
  CANCELLED: 'cancelled',
  TIMEOUT: 'timeout',
  CHECKSUM: 'checksum-mismatch',
  RUNTIME: 'runtime-error',
}

/** Windows 保留设备名（M3/W2）：含任意扩展名形式（CON.txt / AUX.log）都不能落盘。 */
const WINDOWS_RESERVED_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i

/**
 * 安全文件名：只留 basename，拒绝 `..`、路径分隔符、控制字符，长度 1–200。
 * 允许中文（用户文件名常见），但不允许任何可能穿越目录的写法。
 * 同时拒绝 Windows 保留设备名——与平台无关统一拒绝，避免同一文件名在 Windows 上写失败、
 * 在 POSIX 上却是普通文件的不一致行为。
 */
export function safeFileName(value) {
  if (typeof value !== 'string') return ''
  let name = value.trim()
  if (!name || name === '.' || name === '..') return ''
  // 任何带路径分隔符的输入一律拒绝（不接受 basename 后再放行，避免「看起来安全」的穿越写法）。
  if (/[\\/]/.test(name)) return ''
  name = path.basename(name)
  if (!name || name === '.' || name === '..') return ''
  if (name.length > 200) return ''
  if (/[\x00-\x1f/\\:*?"<>|]/.test(name)) return ''
  if (name.includes('..')) return ''
  if (WINDOWS_RESERVED_RE.test(name)) return ''
  return name
}

/** 计算分片数（向上取整，空文件按 1 片处理——保证 offer 的 chunks 语义一致）。 */
export function chunkCount(size, chunkBytes = FILE_CHUNK_BYTES) {
  return Math.max(1, Math.ceil(size / chunkBytes))
}

/** 从 buffer 取第 seq 片的原始字节。 */
export function chunkAt(buffer, seq, chunkBytes = FILE_CHUNK_BYTES) {
  const start = seq * chunkBytes
  return buffer.subarray(start, Math.min(start + chunkBytes, buffer.length))
}

/**
 * 构造文件传输服务。
 * @param options { transport, identity, dir, maxFileBytes, chunkBytes, timeoutMs,
 *   isPeerAllowed?, audit?, logger? }
 */
export class FileTransferService {
  constructor(options) {
    this.transport = options.transport
    this.identity = options.identity
    this.dir = typeof options.dir === 'string' && options.dir.trim()
      ? path.resolve(options.dir.trim()) : ''
    this.maxFileBytes = Number(options.maxFileBytes) || FILE_MAX_BYTES
    this.chunkBytes = Number(options.chunkBytes) || FILE_CHUNK_BYTES
    this.timeoutMs = Number(options.timeoutMs) || FILE_TIMEOUT_MS
    this.isPeerAllowed = options.isPeerAllowed ?? (() => true)
    this.audit = options.audit
    this.logger = options.logger
    /** 本机发出的传输：transferId → {target, resolve, timer, startedAt} */
    this.outgoing = new Map()
    /** 收到的传输：transferId → {from, name, size, sha256, chunks, parts, timer, startedAt} */
    this.incoming = new Map()
    /** 已完成/失败的出站 transferId 去重（防迟到 file-done 重复结算）。 */
    this.seenOutgoing = new Set()
    /** manifest 串行写锁（L7）：并发 finalize 时排队，避免读-改-写丢记录。 */
    this._manifestChain = Promise.resolve()
    this.manifestPath = this.dir ? path.join(this.dir, 'manifest.json') : ''
  }

  get enabled() { return !!this.dir }

  _send(target, envelope) {
    if (!this.enabled) return Promise.resolve()
    return this.transport.send(target, {
      v: 1, ...envelope, from: this.identity.id,
    }).catch(err => {
      this.logger?.(`[federation] file send ${envelope.t} → ${target} 失败: ${err?.message ?? err}`)
      throw err
    })
  }

  _audit(event, detail) {
    this.audit?.record(event, detail)
  }

  /**
   * 发送文件给 target。content 为 Buffer。
   * 返回 {ok, transferId?, name?, size?, sha256?, code?}。
   */
  async send({ target, name, content, mime }) {
    if (!this.enabled) return { ok: false, code: CODE.INVALID }
    if (!target || !this.isPeerAllowed(target)) return { ok: false, code: CODE.NOT_FOUND }
    const safe = safeFileName(name)
    if (!safe || !Buffer.isBuffer(content)) return { ok: false, code: CODE.INVALID }
    if (content.length > this.maxFileBytes) return { ok: false, code: CODE.TOO_LARGE }

    const transferId = randomUUID()
    const size = content.length
    const sha256 = createHash('sha256').update(content).digest('hex')
    const chunks = chunkCount(size, this.chunkBytes)

    return new Promise(resolve => {
      let done = false
      const finish = value => {
        if (done) return
        done = true
        clearTimeout(timer)
        this.outgoing.delete(transferId)
        this.seenOutgoing.add(transferId)
        if (this.seenOutgoing.size > 512) {
          const oldest = this.seenOutgoing.values().next().value
          this.seenOutgoing.delete(oldest)
        }
        resolve(value)
      }
      const timer = setTimeout(() => {
        this._audit('file-transfer-timeout', { peer: target, transferId })
        finish({ ok: false, code: CODE.TIMEOUT, transferId })
      }, this.timeoutMs)
      timer.unref?.()
      this.outgoing.set(transferId, { target, resolve: finish, timer, startedAt: Date.now() })

      const offer = {
        t: 'file-offer', target, transferId, name: safe, size, sha256, chunks,
        ...(mime && typeof mime === 'string' ? { mime: mime.slice(0, 128) } : {}),
      }
      try {
        // 发 offer 后再发分片；任一帧失败都收敛（finish 保底，不悬挂）。
        void this._send(target, offer).then(async () => {
          for (let seq = 0; seq < chunks; seq++) {
            if (done) return
            await this._send(target, {
              t: 'file-chunk', target, transferId, seq,
              data: chunkAt(content, seq, this.chunkBytes).toString('base64'),
            })
          }
        }).catch(() => finish({ ok: false, code: CODE.RUNTIME, transferId }))
      } catch {
        finish({ ok: false, code: CODE.RUNTIME, transferId })
      }
    })
  }

  /** 取消本机发出的在途传输（同时通知对端丢弃缓冲）。 */
  cancel(transferId) {
    const item = this.outgoing.get(transferId)
    if (!item) return false
    this.outgoing.delete(transferId)
    clearTimeout(item.timer)
    item.resolve({ ok: false, code: CODE.CANCELLED, transferId })
    void this._send(item.target, { t: 'file-cancel', target: item.target, transferId }).catch(() => {})
    return true
  }

  /**
   * 接收 file-* 帧。非 file 帧交给调用方处理（返回 false）。
   * 返回 true 表示本帧已被消费。
   */
  onEnvelope(from, envelope) {
    if (!this.enabled) return false
    const t = envelope?.t
    if (typeof t !== 'string' || !t.startsWith('file-')) return false
    if (!this.isPeerAllowed(from)) {
      this._audit('file-transfer-denied-peer', { peer: from, transferId: envelope.transferId })
      return true
    }

    if (t === 'file-offer') {
      const transferId = envelope.transferId
      if (typeof transferId !== 'string' || !transferId || this.incoming.has(transferId)) return true
      const name = safeFileName(envelope.name)
      const size = Number(envelope.size)
      const chunks = Number(envelope.chunks)
      const sha256 = envelope.sha256
      if (!name || !Number.isInteger(size) || size < 0 || size > this.maxFileBytes
        || !Number.isInteger(chunks) || chunks < 1 || chunks > Math.ceil(this.maxFileBytes / this.chunkBytes) + 1
        || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(sha256)) {
        void this._send(from, { t: 'file-done', target: from, transferId, ok: false, code: CODE.INVALID }).catch(() => {})
        return true
      }
      const timer = setTimeout(() => {
        this.incoming.delete(transferId)
        this._audit('file-transfer-timeout', { peer: from, transferId })
        void this._send(from, { t: 'file-done', target: from, transferId, ok: false, code: CODE.TIMEOUT }).catch(() => {})
      }, this.timeoutMs)
      timer.unref?.()
      this.incoming.set(transferId, {
        from, name, size, sha256, chunks, parts: new Map(), timer, startedAt: Date.now(),
        ...(envelope.mime ? { mime: String(envelope.mime).slice(0, 128) } : {}),
      })
      return true
    }

    if (t === 'file-chunk') {
      const item = this.incoming.get(envelope.transferId)
      if (!item || item.from !== from) return true
      const seq = Number(envelope.seq)
      if (!Number.isInteger(seq) || seq < 0 || seq >= item.chunks || item.parts.has(seq)) return true
      if (typeof envelope.data !== 'string' || envelope.data.length > this.chunkBytes * 2 + 64) return true
      item.parts.set(seq, envelope.data)
      if (item.parts.size === item.chunks) void this._finalize(item, envelope.transferId, from)
      return true
    }

    if (t === 'file-done') {
      const item = this.outgoing.get(envelope.transferId)
      if (!item || item.target !== from) return true
      this.outgoing.delete(envelope.transferId)
      clearTimeout(item.timer)
      item.resolve({
        ok: envelope.ok === true,
        ...(envelope.ok === true
          ? { transferId: envelope.transferId, name: envelope.name, size: envelope.size }
          : { transferId: envelope.transferId, code: envelope.code ?? CODE.RUNTIME }),
      })
      return true
    }

    if (t === 'file-cancel') {
      const item = this.incoming.get(envelope.transferId)
      if (item && item.from === from) {
        clearTimeout(item.timer)
        this.incoming.delete(envelope.transferId)
      }
      return true
    }
    return true
  }

  /** 收齐后校验 sha256 并落盘；任何异常都回固定码，不回显路径/错误原文。 */
  async _finalize(item, transferId, from) {
    clearTimeout(item.timer)
    this.incoming.delete(transferId)
    try {
      const buffers = []
      for (let seq = 0; seq < item.chunks; seq++) {
        const data = item.parts.get(seq)
        if (typeof data !== 'string') throw new Error('missing-chunk')
        buffers.push(Buffer.from(data, 'base64'))
      }
      const content = Buffer.concat(buffers)
      const sha256 = createHash('sha256').update(content).digest('hex')
      if (sha256 !== item.sha256.toLowerCase() || content.length !== item.size) {
        this._audit('file-transfer-checksum-failed', { peer: from, transferId })
        await this._send(from, {
          t: 'file-done', target: from, transferId, ok: false, code: CODE.CHECKSUM,
        })
        return
      }
      await mkdir(this.dir, { recursive: true })
      // 目标名二次安全校验（与 offer 时一致，防 manifest/目录状态被中途改动）。
      const safe = safeFileName(item.name)
      if (!safe) throw new Error('unsafe-name')
      // R9：同名文件不静默覆盖，追加 -2/-3 序号（保留原文件与 manifest 历史）。
      let finalName = safe
      for (let n = 2; existsSync(path.join(this.dir, finalName)); n++) {
        const dot = safe.lastIndexOf('.')
        const stem = dot > 0 ? safe.slice(0, dot) : safe
        const ext = dot > 0 ? safe.slice(dot) : ''
        finalName = `${stem}-${n}${ext}`
        if (!safeFileName(finalName)) throw new Error('unsafe-name')
      }
      await writeFile(path.join(this.dir, finalName), content, { flag: 'wx' })
      await this._appendManifest({
        name: finalName, size: content.length, sha256, from,
        receivedAt: Date.now(), ...(item.mime ? { mime: item.mime } : {}),
      })
      this._audit('file-transfer-ok', { peer: from, transferId, name: finalName, size: content.length })
      await this._send(from, {
        t: 'file-done', target: from, transferId, ok: true, name: finalName, size: content.length,
      })
    } catch {
      this._audit('file-transfer-runtime-error', { peer: from, transferId })
      await this._send(from, {
        t: 'file-done', target: from, transferId, ok: false, code: CODE.RUNTIME,
      }).catch(() => {})
    }
  }

  async _appendManifest(entry) {
    // 串行化整段读-改-写，多个 finalize 并发时不互相覆盖（L7）。
    const task = this._manifestChain.then(async () => {
      let records = []
      try {
        const raw = await readFile(this.manifestPath, 'utf8')
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) records = parsed
      } catch { /* 首次写入或 manifest 损坏：从空表开始 */ }
      // 同名文件覆盖时旧记录先剔除，避免 manifest 累积导致 list 重复列出同一文件。
      records = records.filter(r => safeFileName(r?.name) !== entry.name)
      records.unshift(entry)
      if (records.length > FILE_MANIFEST_MAX) records.length = FILE_MANIFEST_MAX
      await writeFile(this.manifestPath, JSON.stringify(records, null, 2))
    })
    this._manifestChain = task.catch(() => {})
    return task
  }

  /** 列出收到的文件（来源/大小/校验值来自 manifest，文件被手动删掉则跳过）。 */
  async list() {
    if (!this.enabled) return []
    let records = []
    try {
      const raw = await readFile(this.manifestPath, 'utf8')
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) records = parsed
    } catch { return [] }
    const files = []
    const byName = new Map() // 同名只保留 receivedAt 最新的一条（防 manifest 累积导致重复列出）
    for (const rec of records) {
      const name = safeFileName(rec?.name)
      if (!name) continue
      const receivedAt = Number(rec.receivedAt) || 0
      const prev = byName.get(name)
      if (prev && prev.receivedAt >= receivedAt) continue
      byName.set(name, { ...rec, receivedAt })
    }
    for (const [name, rec] of byName) {
      const fullPath = path.join(this.dir, name)
      try {
        const s = await stat(fullPath)
        files.push({
          name, size: s.size,
          path: fullPath, // 绝对路径，收件方无需 find 反查落地位置
          sha256: typeof rec.sha256 === 'string' ? rec.sha256 : null,
          from: typeof rec.from === 'string' ? rec.from : null,
          receivedAt: Number(rec.receivedAt) || 0,
          ...(rec.mime ? { mime: rec.mime } : {}),
        })
      } catch { /* 文件已不在：跳过 */ }
    }
    return files
  }

  /** 读取收到的文件字节（仅安全名）；不存在返回 null。 */
  async read(name) {
    if (!this.enabled) return null
    const safe = safeFileName(name)
    if (!safe) return null
    try { return await readFile(path.join(this.dir, safe)) } catch { return null }
  }

  /** 删除一个收到的文件及其 manifest 记录。 */
  async remove(name) {
    if (!this.enabled) return false
    const safe = safeFileName(name)
    if (!safe) return false
    try { await unlink(path.join(this.dir, safe)) } catch { return false }
    let records = []
    try {
      const raw = await readFile(this.manifestPath, 'utf8')
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) records = parsed.filter(r => r?.name !== safe)
    } catch { /* 无 manifest 也视为删除成功 */ }
    await writeFile(this.manifestPath, JSON.stringify(records, null, 2)).catch(() => {})
    return true
  }

  /** 统计（给健康诊断用）。 */
  stats() {
    return {
      enabled: this.enabled,
      outgoing: this.outgoing.size,
      incoming: this.incoming.size,
      maxFileBytes: this.maxFileBytes,
      chunkBytes: this.chunkBytes,
    }
  }

  /** 关闭：清理定时器，在途出站/入站都按失败收敛，不悬挂。 */
  async close() {
    for (const item of this.outgoing.values()) {
      clearTimeout(item.timer)
      item.resolve({ ok: false, code: CODE.CANCELLED })
    }
    this.outgoing.clear()
    for (const item of this.incoming.values()) clearTimeout(item.timer)
    this.incoming.clear()
  }
}

export { CODE as FILE_FAILURE_CODES }
