/**
 * 入站幂等键 + 持久化去重表（借鉴 ds-harness-remote 的 idempotencyKey 机制）。
 *
 * 与 daemon.js 里旧的 seenInbound（纯内存、重启即丢）不同：
 *   - 结算记录（成功 **和失败** 都落）可持久化到 JSONL，重启后仍能幂等重放。
 *   - inflight（已开始未结算）只在内存里跟踪，进程崩溃后不留下“僵尸记录”，
 *     对端重发可重新执行；结算才是落盘点。
 *   - 有界（maxLines）+ 过期（ttlMs）双约束，避免长跑无界增长。
 *
 * 用法：
 *   const store = new IdempotencyStore({ dir: '', maxLines: 1000, ttlMs: 600000 })
 *   const replay = store.check(key, owner) // null | {ok:true,result} | {ok:false,code}
 *   if (!replay && store.begin(key)) {     // 拿到执行权
 *     try { ...; store.settle(key, { ok:true, result }) }
 *     catch { store.settle(key, { ok:false, code:'runtime-error' }) }
 *   }
 *
 * dir 留空 = 纯内存（enabled=false，但结算记录同样参与 check/去重）；
 * dir 非空 = JSONL 落盘到 <dir>/idempotency.jsonl。
 * 所有对外方法对非法 key 一律返回 null/false，不抛错。
 */
import { mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const FILE = 'idempotency.jsonl'
const KEY_RE = /^[A-Za-z0-9_-]{1,128}$/
const DEFAULT_MAX_LINES = 1000
const DEFAULT_TTL_MS = 10 * 60 * 1000

const safeKey = (key) => typeof key === 'string' && KEY_RE.test(key)

export class IdempotencyStore {
  constructor({ dir, maxLines = DEFAULT_MAX_LINES, ttlMs = DEFAULT_TTL_MS, logger } = {}) {
    this.dir = dir ? resolve(dir) : ''
    const ml = Number(maxLines)
    this.maxLines = Number.isFinite(ml) && ml >= 1 ? Math.floor(ml) : DEFAULT_MAX_LINES
    const ttl = Number(ttlMs)
    this.ttlMs = Number.isFinite(ttl) && ttl >= 0 ? ttl : DEFAULT_TTL_MS
    this.logger = logger ?? (() => {})
    /** key -> { key, state:'inflight'|'settled', ok?, result?, code?, ts } */
    this.records = new Map()
    if (this.dir) {
      try {
        mkdirSync(this.dir, { recursive: true })
        this.#load()
      } catch (err) {
        this.logger(`[idempotency] 初始化失败，退化为内存模式: ${err.message}`)
        this.dir = ''
        this.records.clear()
      }
    }
  }

  get enabled() { return !!this.dir }
  get file() { return join(this.dir, FILE) }

  /**
   * 查上一次结算结果用于幂等重放。
   * - 未见过 / 仅 inflight / 已过期 → null
   * - 已结算 → {ok:true, result} 或 {ok:false, code}
   * - 传 owner 时，归属不同 peer 的记录一律视为未命中（防跨 peer 重放结果正文）。
   * 过期记录会被删除（持久化模式下同步从磁盘清除）。
   */
  check(key, owner) {
    if (!safeKey(key)) return null
    this.#evictExpired()
    const rec = this.records.get(key)
    if (!rec || rec.state !== 'settled') return null
    if (owner !== undefined && rec.owner !== undefined && rec.owner !== owner) return null
    // 失败重放也要带绝对时间（不只 code），否则派活方回执只剩「多少秒」。
    const timeFields = {}
    for (const field of ['startedAt', 'startedAtText', 'endedAt', 'endedAtText', 'durationMs']) {
      if (rec[field] !== undefined) timeFields[field] = rec[field]
    }
    if (rec.ok) return { ok: true, result: rec.result, ...timeFields }
    return {
      ok: false, code: rec.code, ...timeFields,
      ...(rec.missing ? { missing: rec.missing } : {}),
      ...(rec.acceptance ? { acceptance: rec.acceptance } : {}),
      ...(rec.reloadInterrupted ? { reloadInterrupted: true } : {}),
    }
  }

  /** 是否已开始但未结算。 */
  hasInflight(key) {
    if (!safeKey(key)) return false
    this.#evictExpired()
    const rec = this.records.get(key)
    return !!rec && rec.state === 'inflight'
  }

  /** 结算/在途记录的归属 peer（无归属返回 ''）；用于跨 peer 越权审计。 */
  ownerOf(key) {
    if (!safeKey(key)) return ''
    this.#evictExpired()
    return this.records.get(key)?.owner || ''
  }

  /**
   * 标记 inflight，拿到“执行权”。
   * 已存在任何记录（inflight 或 settled）→ false（重复）；否则 true。
   */
  begin(key, owner) {
    if (!safeKey(key)) return false
    this.#evictExpired()
    if (this.records.has(key)) return false
    this.records.set(key, { key, state: 'inflight', ...(owner ? { owner } : {}), ts: Date.now() })
    this.#trim()
    return true
  }

  /**
   * 落结算记录（成功失败都落），清 inflight。
   * 返回的布尔表示是否成功接受该结算；非法 key 返回 false。
   */
  settle(key, {
    ok, result, code, startedAt, startedAtText, endedAt, endedAtText, durationMs,
    missing, acceptance, reloadInterrupted,
  } = {}, owner) {
    if (!safeKey(key)) return false
    this.#evictExpired()
    const rec = { key, state: 'settled', ok: ok === true, ...(owner ? { owner } : {}), ts: Date.now() }
    if (rec.ok) {
      if (result !== undefined) rec.result = result
    } else {
      rec.code = code != null ? String(code) : 'runtime-error'
      // 0.0.27：严格验收缺失字段与重载中断标记随结算落盘，重放时保持语义一致。
      if (Array.isArray(missing)) rec.missing = missing
      if (acceptance && typeof acceptance === 'object') rec.acceptance = acceptance
      if (reloadInterrupted === true) rec.reloadInterrupted = true
    }
    // 绝对时间随结算记录持久化：跨进程/TTL 内重放仍带「开始/完成」。
    const times = { startedAt, startedAtText, endedAt, endedAtText, durationMs }
    for (const [field, value] of Object.entries(times)) {
      if (value !== undefined) rec[field] = value
    }
    this.records.set(key, rec)
    this.#trim()
    this.#flush()
    return true
  }

  /** 统计：{enabled, size, inflight, settled}。会先清掉过期记录。 */
  stats() {
    this.#evictExpired()
    let inflight = 0
    let settled = 0
    for (const rec of this.records.values()) {
      if (rec.state === 'inflight') inflight++
      else settled++
    }
    return { enabled: this.enabled, size: this.records.size, inflight, settled }
  }

  /** 清理资源；持久化模式在每次结算时已同步落盘，这里再兜底刷一次。 */
  close() {
    this.#flush()
  }

  /** 从 JSONL 载入已结算记录；跳过非法/过期/非结算行，随后归一（有界+淘汰）。 */
  #load() {
    if (!existsSync(this.file)) return
    try {
      const now = Date.now()
      for (const line of readFileSync(this.file, 'utf8').split('\n')) {
        if (!line.trim()) continue
        let rec
        try { rec = JSON.parse(line) } catch { continue }
        if (!rec || rec.state !== 'settled' || !safeKey(rec.key)) continue
        if (!Number.isFinite(rec.ts)) continue
        if (now - rec.ts > this.ttlMs) continue
        this.records.set(rec.key, rec)
      }
    } catch (err) {
      this.logger(`[idempotency] 读盘失败: ${err.message}`)
    }
    this.#trim()
    this.#flush()
  }

  /** 删除过期记录（inflight 与 settled 都算），必要时落盘同步。 */
  #evictExpired() {
    const now = Date.now()
    let removed = false
    for (const [key, rec] of this.records) {
      if (now - rec.ts > this.ttlMs) {
        this.records.delete(key)
        removed = true
      }
    }
    if (removed) this.#flush()
  }

  /** 超过 maxLines 时按 ts 淘汰最旧记录。 */
  #trim() {
    if (this.records.size <= this.maxLines) return
    const ordered = [...this.records.entries()].sort((a, b) => a[1].ts - b[1].ts)
    const drop = this.records.size - this.maxLines
    for (let i = 0; i < drop; i++) this.records.delete(ordered[i][0])
    this.#flush()
  }

  /** 把当前所有已结算记录重写到 JSONL（inflight 不落盘）。 */
  #flush() {
    if (!this.dir) return
    try {
      const lines = []
      for (const rec of this.records.values()) {
        if (rec.state === 'settled') lines.push(JSON.stringify(rec))
      }
      // 原子写（L2）：先写同目录临时文件再 rename，避免进程在截断与写入间崩溃清空 JSONL。
      const tmp = `${this.file}.${process.pid}.tmp`
      writeFileSync(tmp, lines.length ? `${lines.join('\n')}\n` : '', 'utf8')
      renameSync(tmp, this.file)
    } catch (err) {
      this.logger(`[idempotency] 落盘失败: ${err.message}`)
    }
  }
}
