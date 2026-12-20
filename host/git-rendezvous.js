/**
 * 私有 Git 仓库会合客户端：把 iroh ticket 当作私有仓库里的一个文件来交换。
 *
 * 支持平台（API 形状已实测）：
 *   - gitee   : https://gitee.com/api/v5   token 走 access_token 参数（query/body）
 *   - atomgit : https://atomgit.com/api/v5 token 走 access_token 参数（与 Gitee 同款）
 *   - github  : https://api.github.com     token 走 Authorization: Bearer
 * 三者都支持「密钥登录」（token 从 config / 环境变量 / dsh-git tokens.conf 读取，不打印），
 * 以及「自动建私仓」（ensureRepo：仓库不存在则 POST 创建 private=true）。
 *
 * 文件布局：tickets/<hostId>.json，hostId 由 host-id.js 按硬件派生，固定命名。
 * 内容：{ schema, hostId, peerId, name, ticket, capabilities, updatedAt, ttlMs }
 *
 * 限流策略（见 README）：
 *   - dial 发现阶段每 30s 拉目录，±20% 抖动；拿到 ticket 即停。
 *   - serve 心跳每 120s 写一次（TTL 300s，2.5 倍余量）；ticket 未变且未到点则跳过写。
 *   - 失败指数退避 30→60→120→300s；读 X-RateLimit-Remaining，低于阈值间隔翻倍；
 *     403+Retry-After 按头等待。AtomGit 实测会 429，退避同样生效。
 */
import { readFileSync } from 'node:fs'
import { detectHostId, normalizeHostId } from './host-id.js'

const SCHEMA = 1
const DEFAULT_POLL_MS = 30000
const DEFAULT_HEARTBEAT_MS = 120000
const DEFAULT_TTL_MS = 300000
const MAX_BACKOFF_MS = 300000
const MIN_REMAINING = 50

/** 平台配置：API 基址 + token 放置方式 + 建仓端点。 */
const PLATFORMS = {
  gitee: {
    apiBase: 'https://gitee.com/api/v5',
    tokenStyle: 'param',
    host: 'gitee.com',
    createRepoPath: '/user/repos',
    createRepoBody: (token, name, description) => ({
      access_token: token, name, private: true, description,
      has_issues: false, has_wiki: false,
    }),
  },
  atomgit: {
    apiBase: 'https://atomgit.com/api/v5',
    tokenStyle: 'param',
    host: 'atomgit.com',
    createRepoPath: '/user/repos',
    createRepoBody: (token, name, description) => ({
      access_token: token, name, private: true, description,
      has_issues: false, has_wiki: false,
    }),
  },
  github: {
    apiBase: 'https://api.github.com',
    tokenStyle: 'header',
    host: 'github.com',
    createRepoPath: '/user/repos',
    createRepoBody: (_token, name, description) => ({
      name, private: true, description, has_issues: false, has_wiki: false,
    }),
  },
}

/** 读取 token（密钥登录）：config > 环境变量 > dsh-git tokens.conf。绝不打印。 */
export function loadToken({ platform, env, tokenFile, explicitToken }) {
  if (typeof explicitToken === 'string' && explicitToken.trim()) return { token: explicitToken.trim(), source: 'config' }
  const p = PLATFORMS[platform] ?? PLATFORMS.gitee
  const envName = platform === 'github' ? 'GITHUB_TOKEN' : platform === 'atomgit' ? 'ATOMGIT_TOKEN' : 'GITEE_TOKEN'
  const fromEnv = env?.[envName]
  if (typeof fromEnv === 'string' && fromEnv.trim()) return { token: fromEnv.trim(), source: `env:${envName}` }
  if (typeof tokenFile === 'string' && tokenFile) {
    try {
      const text = readFileSync(tokenFile, 'utf8')
      for (const line of text.split('\n')) {
        if (!line.trim().startsWith(p.host + ' ')) continue
        const m = /(?:^|\s)token=(\S+)/.exec(line)
        if (m) return { token: m[1], source: `file:${tokenFile}` }
      }
    } catch { /* 无文件/无权限 */ }
  }
  return { token: '', source: '' }
}

function jitter(ms) { return Math.round(ms * (0.8 + Math.random() * 0.4)) }

export class GitRendezvousClient {
  constructor(options) {
    this.platform = PLATFORMS[options.platform] ? options.platform : 'gitee'
    this.p = PLATFORMS[this.platform]
    this.owner = String(options.owner ?? '')
    this.ownerSource = this.owner ? 'config' : ''
    this.repo = String(options.repo ?? 'federation-RENDEZVOUS')
    this.branch = String(options.branch ?? 'master')
    this.token = String(options.token ?? '')
    this.fetchImpl = options.fetch ?? globalThis.fetch
    this.logger = options.logger ?? (() => {})
    this.dir = String(options.dir ?? 'tickets')
    this.description = String(options.description ?? 'dsh-federation private rendezvous exchange')
    this.autoCreate = options.autoCreate !== false
    const detected = detectHostId()
    const configured = options.hostId == null || options.hostId === ''
      ? undefined : normalizeHostId(String(options.hostId))
    this.hostId = configured ?? detected.id
    this.hostIdSource = configured ? 'config' : detected.source
    this.pollMs = Number(options.pollMs) || DEFAULT_POLL_MS
    this.heartbeatMs = Number(options.heartbeatMs) || DEFAULT_HEARTBEAT_MS
    this.ttlMs = Number(options.ttlMs) || DEFAULT_TTL_MS
    this.timeoutMs = Number(options.timeoutMs) || 120000
    this.maxBackoffMs = Number(options.maxBackoffMs) || MAX_BACKOFF_MS
    this.failures = 0
    this.remaining = Infinity
    this.lastTicket = ''
    this.lastWriteAt = 0
    this.repoReady = false
    // owner 可由令牌反查：同步构造里启动一次，异步入口统一 await；显式 owner 时跳过反查（兼容测试/旧配置）。
    this.ownerResolve = this.owner ? Promise.resolve(true) : this.#fetchOwner()
  }

  get configured() { return !!(this.repo && this.token) }
  get filePath() { return `${this.dir}/${this.hostId}.json` }

  /** 从令牌反查仓库所有者（平台 /user 端点返回 login）；失败只记状态，不回显令牌。 */
  async #fetchOwner() {
    if (!this.token) return false
    const url = this.p.tokenStyle === 'param'
      ? `${this.p.apiBase}/user?access_token=${encodeURIComponent(this.token)}`
      : `${this.p.apiBase}/user`
    try {
      const info = await this.request(url)
      const login = typeof info?.login === 'string' ? info.login.trim() : ''
      if (!login) { this.logger('git-rendezvous 令牌反查 owner 未返回 login'); return false }
      this.owner = login
      this.ownerSource = 'token'
      this.logger(`git-rendezvous owner 从令牌反查为 ${login}（${this.platform}）`)
      return true
    } catch (err) {
      this.logger(`git-rendezvous 令牌反查 owner 失败: ${err.status ?? 'request-failed'}`)
      return false
    }
  }

  /** 构造带 token 的 URL（param 平台把 token 放进 query）。 */
  url(path, query = {}) {
    const base = `${this.p.apiBase}/repos/${this.owner}/${this.repo}/contents/${path}`
    const u = new URL(base)
    for (const [k, v] of Object.entries(query)) u.searchParams.set(k, String(v))
    if (this.p.tokenStyle === 'param') u.searchParams.set('access_token', this.token)
    return u.toString()
  }

  /** 通用请求：header 平台放 Bearer，param 平台放 body/query。 */
  async request(url, init = {}) {
    if (!this.fetchImpl) throw new Error('Git rendezvous 需要 fetch（Node 18+）')
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json', ...(init.headers ?? {}) }
    if (this.p.tokenStyle === 'header') headers.Authorization = `Bearer ${this.token}`
    const res = await this.fetchImpl(url, { ...init, headers })
    const rem = res.headers?.get?.('x-ratelimit-remaining')
    if (rem !== null && rem !== undefined) this.remaining = Number(rem)
    const retryAfter = res.headers?.get?.('retry-after')

    let body = {}
    try { body = await res.json() } catch { /* 空响应 */ }
    if (!res.ok) {
      const err = new Error(`git-rendezvous ${res.status}: ${body?.message ?? 'request failed'}`)
      err.status = res.status
      err.retryAfter = retryAfter ? Number(retryAfter) * 1000 : undefined
      throw err
    }
    this.failures = 0
    return body
  }

  /** 自动建私仓：仓库不存在则创建 private=true；已存在则复用。 */
  async ensureRepo() {
    if (!this.configured || !this.autoCreate) return false
    if (!(await this.ownerResolve)) return false
    const checkUrl = `${this.p.apiBase}/repos/${this.owner}/${this.repo}`
    const u = this.p.tokenStyle === 'param'
      ? `${checkUrl}?access_token=${encodeURIComponent(this.token)}`
      : checkUrl
    try {
      await this.request(u)
      this.repoReady = true
      return false // 已存在
    } catch (err) {
      if (err.status !== 404) throw err
    }
    const createUrl = `${this.p.apiBase}${this.p.createRepoPath}`
    const createU = this.p.tokenStyle === 'param'
      ? `${createUrl}?access_token=${encodeURIComponent(this.token)}`
      : createUrl
    const body = this.p.createRepoBody(this.token, this.repo, this.description)
    await this.request(createU, { method: 'POST', body: JSON.stringify(body) })
    this.repoReady = true
    this.logger(`自动创建私有仓库 ${this.owner}/${this.repo}（${this.platform}）`)
    return true
  }

  /** 写文件（创建或更新）。ticket 未变且未到心跳则跳过。 */
  async announce(peerId, name, ticket, capabilities = ['agent'], force = false) {
    if (!this.configured || !ticket) return false
    if (!(await this.ownerResolve)) return false
    if (!this.repoReady) await this.ensureRepo()
    const now = Date.now()
    if (!force && ticket === this.lastTicket && now - this.lastWriteAt < this.heartbeatMs) return false

    const payload = {
      schema: SCHEMA, hostId: this.hostId, peerId, name, ticket,
      capabilities, updatedAt: now, ttlMs: this.ttlMs,
    }
    const content = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')

    let sha
    try {
      const existing = await this.request(this.url(this.filePath, { ref: this.branch }))
      sha = existing?.sha
    } catch (err) {
      if (err.status !== 404) throw err
    }

    const body = {
      message: `federation: announce ${peerId}@${this.hostId}`,
      content,
      branch: this.branch,
      ...(sha ? { sha } : {}),
    }
    if (this.p.tokenStyle === 'param') body.access_token = this.token
    const method = this.p.tokenStyle === 'param' ? (sha ? 'PUT' : 'POST') : 'PUT'
    await this.request(this.url(this.filePath), { method, body: JSON.stringify(body) })
    this.lastTicket = ticket
    this.lastWriteAt = now
    this.logger(`announce ${peerId}@${this.hostId} (${this.filePath})`)
    return true
  }

  /** 删除自己的文件（插件卸载时）。 */
  async withdraw() {
    if (!this.configured || !this.repoReady) return false
    if (!(await this.ownerResolve)) return false
    let sha
    try {
      const existing = await this.request(this.url(this.filePath, { ref: this.branch }))
      sha = existing?.sha
    } catch (err) {
      if (err.status === 404) return false
      throw err
    }
    const body = { message: `federation: withdraw ${this.hostId}`, branch: this.branch, sha }
    if (this.p.tokenStyle === 'param') body.access_token = this.token
    await this.request(this.url(this.filePath), { method: 'DELETE', body: JSON.stringify(body) })
    this.logger(`withdraw ${this.hostId}`)
    return true
  }

  /** 列出目录里的 ticket 文件，过滤自己与过期项。 */
  async listPeers(exclude = '') {
    if (!this.configured) return []
    if (!(await this.ownerResolve)) return []
    if (!this.repoReady) {
      try { await this.ensureRepo() } catch { return [] }
    }
    let entries
    try {
      entries = await this.request(this.url(this.dir, { ref: this.branch }))
    } catch (err) {
      if (err.status === 404) return [] // 目录还没建
      throw err
    }
    if (!Array.isArray(entries)) return []

    const jsonFiles = entries.filter(e => e?.type === 'file' && e.name?.endsWith('.json'))
    const now = Date.now()
    const peers = []
    for (const entry of jsonFiles) {
      if (entry.name === `${this.hostId}.json`) continue
      try {
        const raw = await this.request(this.url(`${this.dir}/${entry.name}`, { ref: this.branch }))
        const text = Buffer.from(String(raw?.content ?? '').replace(/\s/g, ''), 'base64').toString('utf8')
        const p = JSON.parse(text)
        if (p?.schema !== SCHEMA || typeof p.ticket !== 'string' || !p.ticket) continue
        // 以读取方 ttlMs 为准（防止对端把 ttlMs 写成超大值让过期 ticket 永不失效）
        if (now - Number(p.updatedAt || 0) > this.ttlMs) continue
        if (p.hostId === this.hostId || (exclude && p.peerId === exclude)) continue
        peers.push({ hostId: p.hostId, peerId: p.peerId, name: p.name, ticket: p.ticket, capabilities: p.capabilities ?? [], ageMs: now - p.updatedAt })
      } catch { /* 单文件读失败不影响其它 */ }
    }
    return peers
  }

  /** 退避后的实际拉取间隔（含抖动与限流惩罚）。 */
  nextPollMs() {
    const backoff = Math.min(this.maxBackoffMs, this.pollMs * (2 ** Math.min(this.failures, 4)))
    const limited = this.remaining < MIN_REMAINING ? backoff * 2 : backoff
    return jitter(Math.min(this.maxBackoffMs, limited))
  }

  /** 长轮询等待对端 ticket。 */
  async waitForPeer({ exclude = '', timeoutMs = this.timeoutMs, onProgress } = {}) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      try {
        const peers = await this.listPeers(exclude)
        const peer = peers.find(p => p.ticket)
        if (peer) { this.logger(`git-rendezvous 发现 ${peer.peerId}@${peer.hostId}`); return peer }
      } catch (err) {
        this.failures++
        this.logger(`git-rendezvous 等待: ${err.message}`)
        if (err.retryAfter) await new Promise(r => setTimeout(r, err.retryAfter))
      }
      const waitMs = this.nextPollMs()
      onProgress?.(waitMs)
      await new Promise(r => setTimeout(r, waitMs))
    }
    throw new Error(`等待对端 ticket 超时（${timeoutMs}ms）`)
  }
}
