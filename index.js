/**
 * dsh-federation —— 协同（联邦派活）插件 · Host 半。
 *
 * 把「多个 DSH 服务端互相派活、互相通信」的能力收拢到本插件，自包含：
 *   - 本机联邦 daemon（hello 握手 / peer 注册表 / 点对点派活 / 房间广播）；
 *   - 真实 TCP 传输（NDJSON over socket，peerId 身份，不靠 IP）；
 *   - 真实 agent 执行器（本机 DSH agent 真正执行对端派来的活）；
 *   - REST 面（/federation/*）给 Client 半面板读状态、派活。
 *
 * 不依赖 dsh-remote-bridge 的任何设施——这是本插件独立加载的关键。
 * 全部资源注册在 ctx.effect 下，插件卸载即清理（ daemon.stop / 路由 disposer / 定时器）。
 */

import { FederationDaemon } from './host/daemon.js'
import { LocalTcpTransport } from './host/local-transport.js'
import { IrohTransport } from './host/iroh-transport.js'
import { RendezvousClient } from './host/rendezvous-client.js'
import { GitRendezvousClient, loadToken } from './host/git-rendezvous.js'
import { MeshTransport, MeshManager } from './host/mesh-transport.js'
import { RoomStore } from './host/room-store.js'
import { InvokeStore } from './host/invoke-store.js'
import { AuditLog } from './host/audit-log.js'
import { createAgentExecutor, FED_GUARD, getSessionVia } from './host/executor.js'
import { FED_DENIED_TOOLS } from './host/executor.js'
import { isFederationDescendant } from './host/loop-guard.js'
import {
  ADVERTISED_CAPABILITIES, DISPATCH_GUARD_CAPABILITY,
  checkDispatchFeatures, capabilitySupported, dispatchGuardMissing,
} from './host/capabilities.js'
import { createTargetQueue } from './host/target-queue.js'
import { deriveAuthToken } from './host/crypto.js'
import { PERMISSION_MODES, normalizeMode } from './host/permission.js'
import { FileTransferService, FILE_MAX_BYTES, FILE_CHUNK_BYTES } from './host/file-transfer.js'
import { resolveIrohBinary } from './host/iroh-tunnel.js'
import { collectEnvironment, bootstrapLocalEnvironment } from './host/environment.js'
import {
  downloadIrohBinary, assetForPlatform, supportedPlatforms, defaultDownloadDir,
} from './host/iroh-download.js'
import { readFile as fsReadFile } from 'node:fs/promises'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import path from 'node:path'

// 版本画像（#6）：本插件版本 + 宿主 DSH 版本，仅用于 hello 兼容性预检，不含路径。
const PLUGIN_VERSION = (() => {
  try { return JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version || '' }
  catch { return '' }
})()
const DSH_VERSION = (() => {
  try { return createRequire(import.meta.url)('@deepseek-ai/dsh/package.json').version || '' }
  catch { return process.env.DSH_VERSION || '' }
})()

// 0.0.27 队列实现下移到 host/target-queue.js，由 daemon（出站/入站）与 index 共用；
// 保留具名导出兼容既有测试与调用方。
export { createTargetQueue }

// 回执绝对时间（2026-12-21 用户定）：ISO 8601 + 本地可读，派活结果不再只给耗时秒数。
const isoTime = ts => {
  const d = ts === undefined ? new Date() : (ts instanceof Date ? ts : new Date(ts))
  return Number.isNaN(d.getTime()) ? '' : d.toISOString()
}
const clockText = ts => {
  const d = ts === undefined ? new Date() : (ts instanceof Date ? ts : new Date(ts))
  if (Number.isNaN(d.getTime())) return ''
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/**
 * 安全加固：把对端自报画像/成员备注收敛为安全单行 token，防 system prompt 注入。
 * 只允许字母数字、下划线、点、连字符、中文与空格；剥离换行、控制字符与指令符号。
 */
export const sanitizePromptText = (value, max = 80) => {
  if (typeof value !== 'string') return ''
  return value.replace(/[^\w.\-一-龥 ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

/**
 * 把来自对端的结算记录（迟到 invoke-done / invoke-reconcile 回填）换算到发起端时钟。
 * 对端时间保存在 remoteStartedAt / remoteEndedAt，主时间一律取本机，
 * 避免跨主机时钟不同步（实测 win10 慢约 3 分钟）导致回执时序误判。
 */
export function normalizeDispatcherClock(row, startedAtMs) {
  if (!row || typeof row !== 'object') return row
  const started = Number.isFinite(startedAtMs) ? startedAtMs : Date.now()
  const ended = Date.now()
  const remoteStartedAt = row.startedAt || row.result?.startedAt || ''
  const remoteEndedAt = row.endedAt || row.result?.endedAt || ''
  const stamp = {
    startedAt: isoTime(started),
    startedAtText: clockText(started),
    endedAt: isoTime(ended),
    endedAtText: clockText(ended),
    durationMs: Math.max(0, ended - started),
    ...(remoteStartedAt ? { remoteStartedAt } : {}),
    ...(remoteEndedAt ? { remoteEndedAt } : {}),
  }
  const out = { ...row, ...stamp }
  if (row.result && typeof row.result === 'object') {
    out.result = { ...row.result, ...stamp }
  }
  return out
}

/** 从本机已有结果行取发起端开始时间（ISO 8601），取不到则回退当前时刻。 */
const localStartedAtOf = row => {
  const ms = Date.parse(row?.startedAt || '')
  return Number.isFinite(ms) ? ms : Date.now()
}

// webServer 是硬依赖：REST 面给面板读状态、派活。声明 inject 才能访问 ctx.webServer。
// `agents` 是 DSH 0.4.0-alpha.2 起的 Agent 注册表；0.3.x 没有这个服务，
// 所以不进静态 inject（硬依赖会让 0.3.x 整体不激活），由 executor 动态探测后使用。
export const inject = ['webServer', 'agentLoop']

/**
 * 插件 Config 在 cordis.patch.yml 的 config: 块里配，原样传入 apply 第二参：
 *   peerId / name / listenPort / allowedPeers[] / dialHost / dialPort /
 *   provider / model / reasoningEffort / cwd / timeoutMs
 * 这里不声明 Config schema —— cordis 的 Config 用 zod DSL，插件不声明时 config 原样传入，
 * 由下面的 apply 自己校验（缺 peerId/listenPort 就显式不启用）。
 */

// 面板留空或填 0 时使用的默认监听端口：高位非常用端口，避开常见服务（issue IL4IK4）。
const DEFAULT_LISTEN_PORT = 43010

const json = (res, code, body) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}

const readBody = req => new Promise((resolve, reject) => {
  const chunks = []
  req.on('data', c => {
    chunks.push(c)
    if (Buffer.concat(chunks).length > 64 * 1024) { reject(new Error('payload-too-large')); req.destroy() }
  })
  req.on('end', () => {
    try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) } catch { reject(new Error('invalid-json')) }
  })
  req.on('error', reject)
})

/**
 * 设置面板可编辑字段白名单（issue IL4GDC）：只收「必须用户拍板」的少量项。
 * 能自动获取的（hostId 硬件派生 / gitToken 走环境变量 / irohBinary 走 PATH /
 * irohTicket 与会合 ticket / 对端地址 dialHost:dialPort / 模型走宿主默认）一律不进表单，
 * 也就不会被写回 patch —— 避免把「会自动获取的值」固化成过期配置。
 * 每个校验器返回 true/false；未知字段在 POST 里直接拒绝。
 */
const EDITABLE_CONFIG = {
  peerId: v => typeof v === 'string' && v.length <= 128,
  listenHost: v => v === '127.0.0.1' || v === '0.0.0.0',
  listenPort: v => Number.isInteger(v) && v >= 0 && v <= 65535,
  transportMode: v => ['direct', 'iroh', 'mesh'].includes(v),
  authToken: v => typeof v === 'string' && v.length <= 256,
  allowedPeers: v => Array.isArray(v) && v.length <= 64
    && v.every(x => typeof x === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(x)),
  blockedPeers: v => Array.isArray(v) && v.length <= 64
    && v.every(x => typeof x === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(x)),
  rendezvousBackend: v => ['http', 'git'].includes(v),
  rendezvousUrl: v => typeof v === 'string' && v.length <= 512,
  rendezvousNetwork: v => typeof v === 'string' && v.length <= 128,
  rendezvousToken: v => typeof v === 'string' && v.length <= 256,
  gitPlatform: v => ['gitee', 'github', 'atomgit'].includes(v),
  gitToken: v => typeof v === 'string' && v.length <= 512,
  // 有序模型回退链：第 1 项主模型，后面依次回退；每项 provider/model 必填，effort 可选。
  // 空数组 = 清空链（回到单模型/宿主默认）；上限 8 项、单字段 64 字，防止塞无界数组进 patch。
  modelChain: v => Array.isArray(v) && v.length >= 0 && v.length <= 8
    && v.every(item => item && typeof item === 'object' && !Array.isArray(item)
      && typeof item.provider === 'string' && item.provider.trim().length > 0 && item.provider.length <= 64
      && typeof item.model === 'string' && item.model.trim().length > 0 && item.model.length <= 64
      && (item.reasoningEffort === undefined
        || (typeof item.reasoningEffort === 'string' && item.reasoningEffort.length <= 32))),
  // 运行时权限模式：default（高危需审批+超时拒绝）/ auto / full-access / bypass。
  permissionMode: v => PERMISSION_MODES.includes(v),
  // 按 peer 的高危授权：{peerId:{highRiskGranted:true}}，条目有界。
  peerPermissions: v => v && typeof v === 'object' && !Array.isArray(v)
    && Object.keys(v).length <= 64
    && Object.values(v).every(x => x && typeof x === 'object' && !Array.isArray(x)
      && (x.highRiskGranted === undefined || typeof x.highRiskGranted === 'boolean')),
  // 待审批超时（ms）：0..600000，0 由 daemon 取默认 30000。
  approvalTimeoutMs: v => Number.isInteger(v) && v >= 0 && v <= 600000,
  // 文件传输高危门禁（S2）：开启后入站 file-offer 必须过 decide()；默认关闭保持兼容。
  // 本机 federation_file 工具是用户主动出站发送，由路径白名单/体积/sha256 约束，不走 decide()。
  fileAuthRequired: v => typeof v === 'boolean',
  // 0.0.28：派活会话硬守卫（tools.restrict）缺席时是否允许降级为仅 prompt 约束；
  // 默认 false = 非 full 授权 fail-closed；老内核需放宽时可在设置面板开启。
  allowGuardDegradation: v => typeof v === 'boolean',
  // 幂等键持久化目录：留空=纯内存；非空=JSONL 落盘（相对工作区）。
  idempotencyDir: v => typeof v === 'string' && v.length <= 512,
  // 派活会话工作目录：绝对路径（以 / 或盘符开头），留空=跟随宿主默认工作目录。
  // 目的：让派活 agent 的 cwd 与 DSH 常用工作目录一致（避免落 _no-cwd 或宿主数据目录）。
  cwd: v => typeof v === 'string' && v.length <= 512 && (v === ''
    || v.startsWith('/') || /^[A-Za-z]:[\\/]/.test(v)),
}
const SECRET_CONFIG_KEYS = ['authToken', 'rendezvousToken', 'gitToken']

export function apply(ctx, config = {}) {
  const startedAtMs = Date.now()
  const peerId = typeof config.peerId === 'string' && config.peerId ? config.peerId : ''
  const listenPort = Number(config.listenPort) || DEFAULT_LISTEN_PORT
  // 显示名称默认取节点 ID，不再要求用户填第二个名字（面板已移除该字段）。
  const name = typeof config.name === 'string' && config.name ? config.name : (peerId || 'DSH')
  // 默认 iroh（用户 2026-12-20 定）：显式 direct/mesh 才走其它模式；旧配置没写该字段的
  // 会切到 iroh，二进制缺失时由面板保存流程自动下载（见 client.js saveConfig）。
  const mode = config.transportMode === 'direct' ? 'direct'
    : config.transportMode === 'mesh' ? 'mesh' : 'iroh'
  const explicitAuthToken = typeof config.authToken === 'string' ? config.authToken.trim() : ''
  const listenHost = typeof config.listenHost === 'string' && config.listenHost ? config.listenHost : '127.0.0.1'
  const irohRole = config.irohRole === 'dial' ? 'dial' : 'serve'
  const irohTicket = typeof config.irohTicket === 'string' ? config.irohTicket.trim() : ''
  const irohBinary = typeof config.irohBinary === 'string' ? config.irohBinary.trim() : ''
  const irohLocalPort = Number(config.irohLocalPort) || 0
  const irohRelayMode = typeof config.irohRelayMode === 'string' ? config.irohRelayMode.trim() : ''
  const irohRelayUrl = typeof config.irohRelayUrl === 'string' ? config.irohRelayUrl.trim() : ''
  const irohTicketTimeoutMs = Number(config.irohTicketTimeoutMs) || 20000
  const rendezvousUrl = typeof config.rendezvousUrl === 'string' ? config.rendezvousUrl.trim() : ''
  const rendezvousNetwork = typeof config.rendezvousNetwork === 'string' ? config.rendezvousNetwork.trim() : ''
  const rendezvousToken = typeof config.rendezvousToken === 'string' ? config.rendezvousToken.trim() : ''
  const rendezvousTtlMs = Number(config.rendezvousTtlMs) || 60000
  const rendezvousPollMs = Number(config.rendezvousPollMs) || 1500
  const rendezvousWaitMs = Number(config.rendezvousWaitMs) || 120000
  // rendezvousBackend: 默认 git（私有仓库交换，用户 2026-12-20 定）| http（常驻会合服务）。
  const rendezvousBackend = config.rendezvousBackend === 'http' ? 'http' : 'git'
  const gitPlatform = config.gitPlatform === 'github' ? 'github'
    : config.gitPlatform === 'atomgit' ? 'atomgit' : 'gitee'
  // gitOwner 不再手填：由 GitRendezvousClient 从令牌反查（/user 端点返回 login）。
  // gitRepo 固定为 federation-RENDEZVOUS，不可通过面板或配置修改。
  const gitRepo = 'federation-RENDEZVOUS'
  const gitBranch = typeof config.gitBranch === 'string' && config.gitBranch.trim() ? config.gitBranch.trim() : 'master'
  const gitDir = typeof config.gitDir === 'string' && config.gitDir.trim() ? config.gitDir.trim() : 'tickets'
  const gitTokenFile = typeof config.gitTokenFile === 'string' ? config.gitTokenFile.trim() : ''
  const gitTokenLoaded = loadToken({
    platform: gitPlatform, env: process.env, tokenFile: gitTokenFile,
    explicitToken: config.gitToken,
  })
  // 0.0.31：未显式填 authToken 时，从私密会合仓 token 单向派生（HKDF-SHA256 + scope 隔离），
  // 两端共享同一私密会合 token 即自动一致，免手填且不反推 gitToken；显式配置仍优先。
  // 派生值只进帧握手，不回写配置、不打印、不进诊断明文。
  let authToken = explicitAuthToken
  let authTokenSource = explicitAuthToken ? 'config' : 'none'
  if (!authToken && rendezvousBackend === 'git' && gitTokenLoaded.token) {
    authToken = deriveAuthToken(gitTokenLoaded.token, `git:${gitPlatform}:${gitRepo}`)
    authTokenSource = 'derived:git'
  } else if (!authToken && rendezvousBackend === 'http' && rendezvousToken) {
    authToken = deriveAuthToken(rendezvousToken, `rendezvous:${rendezvousNetwork || rendezvousUrl}`)
    authTokenSource = 'derived:rendezvous'
  }
  const gitPollMs = Number(config.gitPollMs) || 30000
  const gitHeartbeatMs = Number(config.gitHeartbeatMs) || 120000
  const gitTtlMs = Number(config.gitTtlMs) || 300000
  const gitWaitMs = Number(config.gitWaitMs) || rendezvousWaitMs

  // 安全审计：只记事件与事实，不记令牌/密钥/prompt 全文。留空目录则禁用。
  const audit = new AuditLog({
    dir: config.auditLogDir, maxLines: config.auditMaxLines || 2000,
    logger: msg => ctx.logger?.info?.(msg),
  })

  const rendezvous = new RendezvousClient({
    url: rendezvousUrl, network: rendezvousNetwork, token: rendezvousToken,
    logger: msg => ctx.logger?.info?.(msg),
  })
  const gitRv = new GitRendezvousClient({
    platform: gitPlatform, repo: gitRepo, branch: gitBranch, dir: gitDir,
    token: gitTokenLoaded.token, hostId: config.hostId,
    pollMs: gitPollMs, heartbeatMs: gitHeartbeatMs, ttlMs: gitTtlMs, timeoutMs: gitWaitMs,
    logger: msg => ctx.logger?.info?.(msg),
  })
  const discovery = rendezvousBackend === 'git' ? gitRv : rendezvous

  // 全互联（用户 2026-12-20 定）：mesh 模式，或 iroh 模式且配了会合发现 —— 每台主机
  // 都起一个 serve（公布 ticket）并从会合发现其他所有节点拨入，任意两节点两两双向互连
  // （A↔B / A↔C / B↔C）。静态 ticket 的 iroh（无 discovery）保留原 serve/dial 单连语义。
  const fullMesh = mode === 'mesh' || (mode === 'iroh' && discovery.configured)

  // 直连要 peerId+listenPort；iroh serve 要 listenPort；iroh dial 要静态 ticket 或会合；
  // 全互联要 listenPort + 会合服务（每个节点都 serve 并从会合发现其他节点）。
  const dialCanDiscover = irohRole === 'dial' && discovery.configured
  const meshReady = !!listenPort && discovery.configured
  // M1/R4：非回环 direct 与 iroh/mesh 跨主机模式都必须配 authToken，否则不启动 daemon。
  const authRequired = mode !== 'direct' || listenHost !== '127.0.0.1'
  const needsAuthToken = authRequired && !authToken
  const ready = !needsAuthToken && (mode === 'direct' ? !!listenPort
    : fullMesh ? meshReady
      : (irohRole === 'dial' ? (!!irohTicket || dialCanDiscover) : !!listenPort))

  // 运行时可调的默认模型 + 白名单上移到早退之前：配置面板需要展示两者，
  // 故 config 路由及其依赖不能出现在「daemon 已就绪」之后（issue IL4GLZ）。
  const runtimeModel = {
    provider: typeof config.provider === 'string' ? config.provider.trim() : '',
    model: typeof config.model === 'string' ? config.model.trim() : '',
    reasoningEffort: typeof config.reasoningEffort === 'string' ? config.reasoningEffort.trim() : '',
  }
  // 宿主默认工作目录（仅用于面板展示「当前会是哪个目录」）：非 baseline 服务用 ctx.get 安全取。
  let hostDefaultCwd = ''
  try {
    const wd = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : undefined
    if (typeof wd?.defaultDirectory === 'string') hostDefaultCwd = wd.defaultDirectory
  } catch { /* 服务未就绪，留空展示 */ }
  if (!hostDefaultCwd && typeof process !== 'undefined' && typeof process.cwd === 'function') {
    hostDefaultCwd = process.cwd()
  }
  const configuredCwd = typeof config.cwd === 'string' && config.cwd.trim() ? config.cwd.trim() : ''
  // 有序模型回退链（用户 2026-12-21 定）：面板按 provider 多选排序后写入。
  // 只在配置合法时接纳；非法/空数组退化为「无链」，维持单模型行为（向后兼容）。
  const modelChain = EDITABLE_CONFIG.modelChain(config.modelChain) ? config.modelChain.map(item => ({
    provider: item.provider.trim(),
    model: item.model.trim(),
    ...(typeof item.reasoningEffort === 'string' && item.reasoningEffort.trim()
      ? { reasoningEffort: item.reasoningEffort.trim() } : {}),
  })) : []
  // allowedPeers 非空 = 白名单；留空 = 接收所有 peer，再按 blockedPeers 黑名单排除（issue IL4IK4）。
  const allowedPeers = Array.isArray(config.allowedPeers) ? config.allowedPeers : []
  const blockedPeers = Array.isArray(config.blockedPeers) ? config.blockedPeers : []
  const isPeerAllowed = id => !blockedPeers.includes(id)
    && (allowedPeers.length === 0 || allowedPeers.includes(id))

  // 团队成员画像（0.0.22）：角色/职责是本机视角的【本机设置】，不做跨主机同步。
  // 落盘默认工作区 var/federation-team.json（禁写 /tmp），文件损坏时空表起步不阻塞插件。
  const teamFilePath = typeof config.teamStoreDir === 'string' && config.teamStoreDir.trim()
    ? path.join(config.teamStoreDir.trim(), 'members.json')
    : path.resolve('var/federation-team.json')
  const teamRoles = new Map()
  const TEAM_MAX = 64
  try {
    if (existsSync(teamFilePath)) {
      const raw = JSON.parse(readFileSync(teamFilePath, 'utf8'))
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        for (const [id, value] of Object.entries(raw)) {
          if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || !value || typeof value !== 'object') continue
          teamRoles.set(id, {
            role: typeof value.role === 'string' ? value.role.slice(0, 64) : '',
            description: typeof value.description === 'string' ? value.description.slice(0, 200) : '',
          })
          if (teamRoles.size >= TEAM_MAX) break
        }
      }
    }
  } catch { /* 损坏文件当作空表，不让插件激活失败 */ }
  const saveTeamRoles = () => {
    try {
      mkdirSync(path.dirname(teamFilePath), { recursive: true })
      const obj = {}
      for (const [id, value] of teamRoles) obj[id] = value
      writeFileSync(teamFilePath, `${JSON.stringify(obj, null, 2)}\n`, 'utf8')
      return true
    } catch { return false }
  }
  const teamMemberInfo = peer => {
    const team = teamRoles.get(peer.id) ?? {}
    return {
      id: peer.id, name: peer.name || peer.id, online: peer.online !== false,
      role: team.role || '', description: team.description || '',
      capabilities: Array.isArray(peer.capabilities) ? peer.capabilities : [],
      env: peer.env && typeof peer.env === 'object' ? peer.env : {},
    }
  }
  const listTeamMembers = () => {
    const members = daemon.peers().map(teamMemberInfo)
    const seen = new Set(members.map(m => m.id))
    for (const id of teamRoles.keys()) {
      if (!seen.has(id)) members.push(teamMemberInfo({ id, name: id, online: false }))
    }
    return members.slice(0, TEAM_MAX)
  }
  const setTeamRole = (id, role, description) => {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) return { ok: false, code: 'invalid-params' }
    const r = typeof role === 'string' ? role.trim().slice(0, 64) : ''
    const d = typeof description === 'string' ? description.trim().slice(0, 200) : ''
    if (!r && !d) return { ok: false, code: 'invalid-params' }
    if (!teamRoles.has(id) && teamRoles.size >= TEAM_MAX) return { ok: false, code: 'payload-too-large' }
    const prev = teamRoles.get(id) ?? {}
    teamRoles.set(id, { role: r || prev.role || '', description: d || prev.description || '' })
    if (!saveTeamRoles()) return { ok: false, code: 'runtime-error' }
    return { ok: true, members: [teamMemberInfo({ id, name: id, online: true })] }
  }
  const removeTeamRole = id => {
    if (!teamRoles.delete(id)) return { ok: false, code: 'not-found' }
    if (!saveTeamRoles()) return { ok: false, code: 'runtime-error' }
    return { ok: true }
  }

  // 配置面板路由独立于 daemon 就绪：未配置 peerId 时也必须能读、能写，
  // 否则「配置入口」与「daemon 已就绪」互相依赖，用户无法从零启用（issue IL4GLZ）。
  ctx.effect(() => {
    // 设置面板读：返回可编辑字段的当前值（密钥只回布尔 configured，绝不回明文），
    // 以及自动获取项的来源说明 —— 面板据此显示「已自动获取，无需手填」。
    const offConfigGet = ctx.webServer.register({
      kind: 'exact', path: '/federation/config',
      handler: (_req, res) => {
        const editable = {
          peerId, listenPort, listenHost, transportMode: mode,
          allowedPeers,
          blockedPeers,
          rendezvousBackend, rendezvousUrl, rendezvousNetwork,
          gitPlatform,
          cwd: configuredCwd,
          modelChain,
        }
        const secrets = {
          authToken: !!authToken,
          rendezvousToken: !!rendezvousToken,
          gitToken: !!gitTokenLoaded.token,
        }
        const auto = {
          hostId: { value: gitRv.hostId, source: gitRv.hostIdSource },
          cwdSource: { value: configuredCwd || hostDefaultCwd, source: configuredCwd ? 'config' : 'host-default' },
          authTokenSource: { value: authTokenSource, source: authTokenSource },
          // 只回凭据来源类别，不回显 token 文件路径（低危隐私收敛）。
          gitToken: { configured: !!gitTokenLoaded.token, source: gitTokenLoaded.source ? gitTokenLoaded.source.split(':')[0] : '' },
          gitOwner: { value: gitRv.owner || '', source: gitRv.ownerSource },
          gitRepo: { value: gitRepo, source: 'fixed' },
          irohBinary: { value: resolveIrohBinary(irohBinary, msg => ctx.logger?.warn?.(msg)), source: irohBinary ? 'config' : 'auto' },
          irohTicket: { configured: !!irohTicket, source: irohTicket ? 'config' : (dialCanDiscover ? 'rendezvous' : '') },
          model: { provider: runtimeModel.provider || '宿主默认', model: runtimeModel.model || '宿主默认' },
        }
        json(res, 200, {
          available: true,
          writable: !!ctx.get?.('configEditor'),
          editable, secrets, auto,
          irohDownload: {
            platform: process.platform, arch: process.arch,
            asset: assetForPlatform(process.platform, process.arch)?.asset || null,
            platforms: supportedPlatforms(),
            installed: auto.irohBinary.value.startsWith(defaultDownloadDir()),
          },
          fields: Object.fromEntries(Object.keys(EDITABLE_CONFIG).map(k => [k, {
            type: SECRET_CONFIG_KEYS.includes(k) ? 'secret' : (Array.isArray(editable[k]) ? 'list' : typeof editable[k]),
          }])),
          note: '密钥只回是否已设置，不回明文；留空表示维持原值。自动获取项无需手填。',
        })
      },
    })

    // 设置面板写：白名单字段 + 逐项校验，经 configEditor 写回 profile patch。
    // 普通字段改动会让 Loader 重启插件 → daemon 用新配置重建（无需重启内核）。
    // 无 configEditor（如独立测试环境）时明确拒绝，不谎称已保存。
    const offConfigPost = ctx.webServer.register({
      kind: 'exact', path: '/federation/config/save',
      handler: async (req, res) => {
        let body
        try { body = await readBody(req) }
        catch { json(res, 400, { ok: false, code: 'invalid-params' }); return }
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          json(res, 400, { ok: false, code: 'invalid-params' }); return
        }
        // 未知字段一律拒绝，防止把自动获取项或任意结构写进 patch。
        const keys = Object.keys(body)
        if (!keys.length || keys.some(k => !Object.hasOwn(EDITABLE_CONFIG, k))) {
          json(res, 400, { ok: false, code: 'invalid-params' }); return
        }
        for (const k of keys) {
          // 密钥留空 = 维持原值，不写回；其它字段逐项校验。
          if (SECRET_CONFIG_KEYS.includes(k) && body[k] === '') continue
          if (!EDITABLE_CONFIG[k](body[k])) {
            json(res, 400, { ok: false, code: 'invalid-params', field: k }); return
          }
        }
        const editor = ctx.get?.('configEditor')
        if (!editor?.edit) {
          json(res, 200, { ok: false, code: 'config-editor-unavailable' }); return
        }
        try {
          const updates = Object.fromEntries(
            keys.filter(k => !(SECRET_CONFIG_KEYS.includes(k) && body[k] === ''))
              .map(k => [k, body[k]]))
          // 基于 current 合并（而非 apply 收到的 config），保留 patch 里其它层/其它字段，
          // 并交给 configEditor 做校验、序列化与失败回滚。
          await editor.edit(ctx.fiber?.entry, current => ({ ...current, ...updates }))
          json(res, 200, { ok: true, restarting: true })
        } catch {
          json(res, 200, { ok: false, code: 'config-save-failed' })
        }
      },
    })
    // iroh 二进制按系统下载：三源竞速 + sha256 交叉校验，落盘工作区 var/iroh。
    // 本机管理操作，不依赖 daemon 就绪（未配置 peerId 时也能先下好二进制）。
    const offIrohDownload = ctx.webServer.register({
      kind: 'exact', path: '/federation/iroh/download',
      handler: async (req, res) => {
        let body = {}
        try { body = await readBody(req) || {} }
        catch { json(res, 400, { ok: false, code: 'invalid-params' }); return }
        const platform = typeof body.platform === 'string' && body.platform
          ? body.platform : process.platform
        const arch = typeof body.arch === 'string' && body.arch ? body.arch : process.arch
        if (!assetForPlatform(platform, arch)) {
          json(res, 400, { ok: false, code: 'unsupported-platform' }); return
        }
        try {
          const result = await downloadIrohBinary({ platform, arch })
          // R8：只回资产名与校验信息，不回显宿主绝对路径。
          json(res, result.ok ? 200 : 502, result.ok
            ? { ok: true, asset: result.asset, sha256: result.sha256, size: result.size, source: result.source }
            : result)
        } catch {
          json(res, 200, { ok: false, code: 'runtime-error' })
        }
      },
    })
    // 可用模型目录（按 provider 分组）：给设置面板多选「默认模型回退链」用。
    // modelController / llm 是可选服务（非 baseline），用 ctx.get 按需取，缺席则降级 available=false，
    // 面板据此改手填 provider/model —— 绝不把它放进静态 inject（见 AGENTS 坑位）。
    // 放在 config effect（daemon 早退之前）：未配置 peerId 时也能浏览可用模型（issue IL4GLZ 同款）。
    const offModels = ctx.webServer.register({
      kind: 'exact', path: '/federation/models',
      handler: async (_req, res) => {
        const groups = []
        let defaultSelection = null
        const failures = []
        try {
          const ctrl = ctx.get?.('modelController')
          if (ctrl && typeof ctrl.catalog === 'function') {
            const catalog = await ctrl.catalog()
            for (const g of catalog?.groups ?? []) {
              groups.push({
                id: String(g.id ?? ''),
                name: String(g.name ?? g.id ?? ''),
                models: (g.models ?? []).map(m => ({
                  id: String(m.id ?? ''),
                  name: String(m.name ?? m.id ?? ''),
                  ...(m.description ? { description: String(m.description) } : {}),
                })),
              })
            }
            if (catalog?.default) defaultSelection = {
              provider: String(catalog.default.provider ?? ''),
              model: String(catalog.default.model ?? ''),
            }
            for (const f of catalog?.failures ?? []) {
              failures.push({ id: String(f.id ?? ''), name: String(f.name ?? f.id ?? '') })
            }
          } else {
            // 降级：老内核没有 modelController，试 llm.listProviders + listModels。
            const llm = ctx.get?.('llm')
            if (llm && typeof llm.listProviders === 'function' && typeof llm.listModels === 'function') {
              for (const p of llm.listProviders() ?? []) {
                let models = []
                try { models = await llm.listModels(p.id) } catch { /* 该 provider 不可用，跳过 */ }
                groups.push({
                  id: String(p.id ?? ''), name: String(p.name ?? p.id ?? ''),
                  models: models.map(m => ({
                    id: String(m.id ?? ''), name: String(m.name ?? m.id ?? ''),
                  })),
                })
              }
            }
          }
        } catch { /* 目录读取失败按降级处理，不回显错误文本 */ }
        json(res, 200, {
          available: groups.length > 0,
          groups,
          default: defaultSelection,
          failures,
          note: '按提供商列出的当前可路由模型；勾选顺序即回退顺序',
        })
      },
    })
    return () => { offConfigGet(); offConfigPost(); offIrohDownload(); offModels() }
  }, 'federation.config')

  if (!peerId || !ready) {
    ctx.logger?.warn?.('[federation] peerId 未配置，协同 daemon 未启用（listenPort 留空已默认 43010）')
    // 管理面诊断仍须可达：让用户/面板看到「跨主机缺 authToken 已拒启」的可执行修复建议。
    const offDiagEarly = ctx.webServer.register({
      kind: 'exact', path: '/federation/diagnostics',
      handler: (_req, res) => {
        const checks = [
          ...(peerId ? [] : [{ name: 'peerId', level: 'error', message: '未配置 peerId，daemon 不会启用', fix: '配置 peerId' }]),
          ...(needsAuthToken ? [{
            name: 'authToken', level: 'error',
            message: '跨主机模式未设 authToken，daemon 已拒绝启动',
            fix: '配置 authToken 或 gitToken/rendezvousToken（非回环 direct / iroh / mesh 均要求身份绑定）',
          }] : []),
          { name: 'daemon', level: 'error', message: 'daemon 未启用', fix: '检查 peerId/listenHost/authToken 后重载插件' },
        ]
        json(res, 200, {
          healthy: false, errors: checks.length, warnings: 0, checks,
          summary: { peerId, mode, peers: 0, pending: 0, queued: 0 },
        })
      },
    })
    return () => offDiagEarly()
  }

  const shared = {
    peerId, allowedPeers, blockedPeers, authToken, audit,
    logger: msg => ctx.logger?.info?.(msg),
  }
  let meshManager
  const transport = fullMesh
      ? (() => {
          const mesh = new MeshTransport({ peerId, logger: shared.logger })
          // 本节点作为 serve：公布自己的 ticket，接受其他节点拨入。
          const serve = new IrohTransport({
            ...shared, listenPort,
            irohRole: 'serve', irohBinary, irohRelayMode, irohRelayUrl, irohTicketTimeoutMs,
          })
          mesh.attach(serve)
          // 每个发现的 peer 动态建一条 dial；ticket 变化时经 provider 重新发现。
          meshManager = new MeshManager({
            mesh, discovery, allowedPeers, blockedPeers, selfId: peerId,
            pollMs: Number(config.meshPollMs) || 15000,
            logger: shared.logger,
            makeDialTransport: peer => new IrohTransport({
              ...shared, irohRole: 'dial', irohBinary, irohLocalPort: 0,
              irohRelayMode, irohRelayUrl, irohTicketTimeoutMs,
              irohTicket: peer.ticket,
              irohTicketProvider: async () => {
                const fresh = await discovery.waitForPeer({
                  exclude: peer.peerId, timeoutMs: gitWaitMs, pollMs: rendezvousPollMs,
                })
                return fresh.ticket
              },
            }),
          })
          // 暴露 serve 的 ticket 给 REST 与登记逻辑。
          mesh.serveTicket = () => serve.ticket
          mesh.close = async () => { await meshManager.close(); await MeshTransport.prototype.close.call(mesh) }
          return mesh
        })()
      : mode === 'iroh'
      ? new IrohTransport({
          ...shared,
          listenPort,
          irohRole, irohTicket, irohBinary, irohLocalPort,
          irohRelayMode, irohRelayUrl, irohTicketTimeoutMs,
          ...(config.autoReconnect === false ? { autoReconnect: false } : {}),
          ...(config.peerDownMs ? { peerDownMs: Number(config.peerDownMs) } : {}),
          ...(config.reconnectBackoffMs ? { reconnectBackoffMs: Number(config.reconnectBackoffMs) } : {}),
          ...(irohRole === 'dial' && !irohTicket && dialCanDiscover
            ? {
                irohTicketProvider: async () => {
                  const peer = await discovery.waitForPeer({
                    exclude: peerId,
                    timeoutMs: rendezvousBackend === 'git' ? gitWaitMs : rendezvousWaitMs,
                    pollMs: rendezvousPollMs,
                  })
                  return peer.ticket
                },
              }
            : {}),
        })
    : new LocalTcpTransport({
        ...shared,
        listenPort,
        listenHost,
        ...(config.sharedSecret ? { sharedSecret: String(config.sharedSecret) } : {}),
        ...(config.dialHost && config.dialPort
          ? { dialTo: { host: config.dialHost, port: Number(config.dialPort) } }
          : {}),
      })

  const agentConfig = {
    ...(runtimeModel.provider ? { provider: runtimeModel.provider } : {}),
    ...(runtimeModel.model ? { model: runtimeModel.model } : {}),
    ...(runtimeModel.reasoningEffort ? { reasoningEffort: runtimeModel.reasoningEffort } : {}),
    ...(modelChain.length ? { modelChain } : {}),
    ...(config.cwd ? { cwd: config.cwd } : {}),
    ...(config.timeoutMs ? { timeoutMs: Number(config.timeoutMs) } : {}),
  }
  // 派活历史：入站也记一份，与出站对齐，健康诊断与 /invoke/history 共用。
  // 0.0.27：默认落盘 var/federation-invoke，显式 'none' 才禁用（禁写 /tmp）。
  const invokeStore = new InvokeStore({
    dir: config.invokeStoreDir === 'none' ? ''
      : (config.invokeStoreDir || path.resolve('var/federation-invoke')),
    maxLines: config.invokeMaxLines || 1000,
    logger: msg => ctx.logger?.info?.(msg),
  })
  // 0.0.29：派活会话硬守卫状态常驻内存（auditLogDir 留空时诊断也不漏报），
  // 并按执行期 agent.ctx.tools 的实测结果动态宣告 dispatch-guard-v1。
  // cordis 宿主沙箱 sandboxTools 只暴露 register/schemas/get，刻意不暴露 restrict/guard；
  // 因此启动期 ctx.get('tools') 探测仅供诊断，不得据此否决能力位（否则前置拒绝会挡住
  // 首次派活、永远无法触发 onGuardState 修正，形成双向自锁）。0.0.32 先乐观宣告，
  // 首次派活实测装不上硬守卫时由 onGuardState 立即撤回并 fail-closed。
  let kernelGuardTool = undefined
  try {
    kernelGuardTool = typeof ctx.get === 'function' ? ctx.get('tools') : ctx.tools
  } catch { /* 服务未注入，按缺席处理 */ }
  const kernelGuardProbe = {
    restrict: typeof kernelGuardTool?.restrict === 'function',
    guard: typeof kernelGuardTool?.guard === 'function',
  }
  const allowGuardDegradation = config.allowGuardDegradation === true
  let dispatchGuardReady = true // 执行期 agent.ctx.tools 强制硬守卫，装不上即 fail-closed
  let guardState = { status: 'unknown', probe: kernelGuardProbe }
  let guardDegradedCount = 0
  const capabilitiesForGuard = ready => ready
    ? ADVERTISED_CAPABILITIES.slice()
    : ADVERTISED_CAPABILITIES.filter(c => c !== DISPATCH_GUARD_CAPABILITY)
  const onGuardFailure = (event, detail) => { audit.record(event, detail) }
  const onGuardState = state => {
    guardState = state
    if (state.degraded) guardDegradedCount += 1
    const ready = allowGuardDegradation || state.installed === true
    if (ready !== dispatchGuardReady) {
      dispatchGuardReady = ready
      daemon.updateAdvertisedCapabilities(capabilitiesForGuard(ready))
    }
  }
  // 0.0.28 通用本机自举（方案 E）：首次连接时只在本机探测执行入口并缓存提示，
  // 不绑主机/盘符/路径，不进 hello 与回执正文；画像只报 bootstrapReady 布尔。
  const localBootstrap = bootstrapLocalEnvironment()
  const rawExecutor = createAgentExecutor(ctx, {
    ...agentConfig,
    onGuardFailure,
    onGuardState,
    allowGuardDegradation,
    bootstrapHint: localBootstrap.hint,
  })
  const executor = {
    async run(request, emit, signal) {
      const startedAt = Date.now()
      const chunks = []
      const result = await rawExecutor.run(request, event => {
        if (event?.kind === 'chunk' && typeof event.text === 'string') chunks.push(event.text)
        emit(event)
      }, signal)
      const endedAt = Date.now()
      invokeStore.append({
        callId: request.callId, direction: 'inbound', target: request.target ?? '',
        capability: request.capability, startedAt, endedAt, durationMs: endedAt - startedAt,
        status: result.ok ? 'ok' : 'failed',
        ...(result.code ? { code: result.code } : {}),
        prompt: request.params?.prompt ?? '',
        text: result.ok ? (result.result?.text ?? chunks.join('')) : '',
      })
      return result
    },
  }

  // 跨主机文件传输：默认落在工作区 federation-files（显式配置可改），不用 /tmp。
  const fileTransfer = new FileTransferService({
    transport,
    identity: { id: peerId, name },
    dir: config.fileTransferDir === undefined ? 'federation-files' : config.fileTransferDir,
    maxFileBytes: Number(config.fileTransferMaxBytes) || FILE_MAX_BYTES,
    chunkBytes: Number(config.fileTransferChunkBytes) || FILE_CHUNK_BYTES,
    isPeerAllowed,
    audit,
    logger: msg => ctx.logger?.info?.(msg),
  })
  // 文件发送路径白名单（S1）：path 只能落在工作区 cwd / 配置的 cwd / 接收目录，
  // 堵住任意本地文件外传。REST 与会话工具 federation_file 共用同一判据，避免两处漂移。
  const fileSendRoots = [
    configuredCwd, hostDefaultCwd, fileTransfer.dir,
  ].filter(r => typeof r === 'string' && r).map(r => path.resolve(r))
  // 低危加固：先 realpath 再比对白名单根，堵住符号链接指向工作区外文件。
  const isFileSendAllowed = p => {
    const abs = path.resolve(p)
    let real = abs
    try { real = realpathSync(abs) } catch { /* 目标尚不存在时退回词法路径 */ }
    return fileSendRoots.some(root => {
      let realRoot = root
      try { realRoot = realpathSync(root) } catch { /* 根目录不存在时退回词法路径 */ }
      const rel = path.relative(realRoot, real)
      return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
    })
  }

  // 环境画像统一口径（#6/#1）：版本 + 权限模式 + 联邦硬禁工具名，不含路径/IP/令牌。
  const envOptions = () => ({
    includeHostname: config.includeHostname === true,
    dshVersion: DSH_VERSION,
    pluginVersion: PLUGIN_VERSION,
    permissionMode: normalizeMode(config.permissionMode ?? config.mode),
    fedDeniedTools: FED_DENIED_TOOLS,
    bootstrapReady: localBootstrap.bootstrapReady,
  })

  const daemon = new FederationDaemon({
    identity: {
      id: peerId, name, online: true, capabilities: capabilitiesForGuard(dispatchGuardReady),
      // 握手上报本机简单环境画像（os/arch/language/runtime + 版本与工具边界），对端可见、可引进 prompt。
      env: collectEnvironment(envOptions()),
    },
    advertisedCapabilities: capabilitiesForGuard(dispatchGuardReady),
    transport,
    executor,
    fileTransfer,
    isPeerAllowed,
    audit,
    queueOffline: config.queueOffline === true,
    peerCapabilities: (config.peerCapabilities && typeof config.peerCapabilities === 'object')
      ? config.peerCapabilities : {},
    invokeTimeoutMs: Number(config.timeoutMs) || 90000,
    ...(config.heartbeatMs ? { heartbeatMs: Number(config.heartbeatMs) } : {}),
    ...(config.peerTtlMs ? { peerTtlMs: Number(config.peerTtlMs) } : {}),
    ...(config.seenInboundMax ? { seenInboundMax: Number(config.seenInboundMax) } : {}),
    // 幂等键持久化 + 版本化能力位 + 运行时权限（借鉴 ds-harness-remote，默认全向后兼容）。
    idempotencyDir: config.idempotencyDir === 'none' ? ''
      : (config.idempotencyDir || path.resolve('var/federation-idem')),
    ...(config.idempotencyMaxLines ? { idempotencyMaxLines: Number(config.idempotencyMaxLines) } : {}),
    ...(config.idempotencyTtlMs ? { idempotencyTtlMs: Number(config.idempotencyTtlMs) } : {}),
    // 0.0.27：在途/迟到结算写结果表，断链或 HMR 重载不再丢回执。
    onSettled: ({ callId, target, result, reason }) => {
      recordResult(callId, target, {
        ...result,
        ...(reason === 'timeout' ? { status: 'timeout-pending' } : {}),
      })
    },
    onLateResult: ({ callId, target, result }) => {
      // 迟到 invoke-done 带对端时钟，换算到发起端时钟后回填结果表。
      recordResult(callId, target, normalizeDispatcherClock(result, localStartedAtOf(asyncResults.get(callId))))
    },
    permissionMode: normalizeMode(config.permissionMode ?? config.mode),
    peerPermissions: EDITABLE_CONFIG.peerPermissions(config.peerPermissions) ? config.peerPermissions : {},
    fileAuthRequired: config.fileAuthRequired !== false,
    approvalTimeoutMs: EDITABLE_CONFIG.approvalTimeoutMs(config.approvalTimeoutMs)
      ? config.approvalTimeoutMs : 30000,
  })

  ctx.effect(() => {
    void daemon.start()
      .then(() => {
        if (meshManager) void meshManager.start().catch(err => ctx.logger?.warn?.(`[federation] mesh 启动失败: ${err.message}`))
      })
      .catch(err => ctx.logger?.warn?.(`[federation] daemon 启动失败: ${err.message}`))
    return async () => { await daemon.close('reload-interrupted') }
  }, 'federation.daemon')

  // iroh serve / mesh 节点：ticket 异步生成，登记到会合服务并按 TTL/2 心跳续约；
  // 这样 NAT 后的 dial 端才能不靠手抄、自动发现对端 ticket。
  if ((fullMesh || (mode === 'iroh' && irohRole === 'serve')) && discovery.configured) {
    ctx.effect(() => {
      let stopped = false
      let timer
      const pump = async () => {
        if (stopped) return
        const ticket = fullMesh ? (transport.serveTicket?.() ?? '') : transport.ticket
        if (ticket) {
          try {
            if (rendezvousBackend === 'git') {
              await gitRv.announce(peerId, name, ticket, ['agent'])
            } else {
              await rendezvous.announce(peerId, name, ticket, ['agent'])
            }
          } catch (err) { ctx.logger?.warn?.(`[federation] rendezvous announce 失败: ${err.message}`) }
        }
        const interval = rendezvousBackend === 'git'
          ? gitRv.nextPollMs()
          : Math.max(5000, Math.floor(rendezvousTtlMs / 2))
        if (!stopped) timer = setTimeout(pump, interval)
      }
      void pump()
      return () => {
        stopped = true
        if (timer) clearTimeout(timer)
        if (rendezvousBackend === 'git') void gitRv.withdraw()
        else void rendezvous.withdraw(peerId)
      }
    }, 'federation.rendezvous')
  }

  // 派活结果表（0.0.22 引入，0.0.27 全量覆盖）：所有派活（含 wait:true 同步派发、
  // 超时、重载中断、迟到结算）统一写入有界内存表 + var/federation-results 落盘，
  // 供 federation_result 与 federation_tasks 事后取回；不回显路径。
  const asyncResults = new Map()
  const ASYNC_RESULT_MAX = 200
  const RESULT_FILE_RE = /^[A-Za-z0-9_-]{1,128}$/ // callId 安全字符集，防路径注入
  // M5：'none' 与 invokeStoreDir 同口径禁用落盘，不再创建名为 none 的目录。
  const configuredResultDir = typeof config.resultStoreDir === 'string' ? config.resultStoreDir.trim() : ''
  const resultDir = configuredResultDir && configuredResultDir !== 'none'
    ? path.resolve(configuredResultDir)
    : ''
  const resultIndexPath = () => path.join(resultDir, 'index.json')
  /** M5：收紧升级前遗留的 0o644 结果文件权限（Windows 容错）。 */
  const tightenResultPerms = () => {
    if (!resultDir) return
    try {
      chmodSync(resultDir, 0o700)
      for (const name of readdirSync(resultDir)) {
        if (!name.endsWith('.json')) continue
        try { chmodSync(path.join(resultDir, name), 0o600) } catch { /* 单文件容错 */ }
      }
    } catch { /* 权限收紧失败不影响主流程 */ }
  }
  const readResultIndex = () => {
    if (!resultDir) return []
    try {
      const arr = JSON.parse(readFileSync(resultIndexPath(), 'utf8'))
      return Array.isArray(arr) ? arr : []
    } catch { return [] }
  }
  const updateResultIndex = row => {
    if (!resultDir) return
    if (!RESULT_FILE_RE.test(row?.callId || '')) return
    try {
      mkdirSync(resultDir, { recursive: true, mode: 0o700 })
      tightenResultPerms()
      const next = readResultIndex().filter(r => r?.callId !== row.callId)
      next.unshift({
        callId: row.callId, target: row.target || '', status: row.status || '',
        idempotencyKey: row.idempotencyKey || '', sessionId: row.sessionId || '',
        endedAt: row.endedAt || '',
        resultPath: path.join(resultDir, `${row.callId}.json`),
      })
      if (next.length > ASYNC_RESULT_MAX) next.length = ASYNC_RESULT_MAX
      writeFileSync(resultIndexPath(), JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 })
    } catch { /* 索引失败不影响主流程 */ }
  }
  const loadResultByCallId = callId => {
    if (!resultDir) return null
    if (!RESULT_FILE_RE.test(callId || '')) return null
    try { return JSON.parse(readFileSync(path.join(resultDir, `${callId}.json`), 'utf8')) }
    catch { return null }
  }
  const recordResult = (callId, target, value, meta = {}) => {
    const row = {
      ...value, callId, target,
      status: value?.status || (value?.ok ? 'ok' : 'failed'),
      ...(meta.idempotencyKey ? { idempotencyKey: meta.idempotencyKey } : {}),
    }
    asyncResults.set(callId, row)
    while (asyncResults.size > ASYNC_RESULT_MAX) asyncResults.delete(asyncResults.keys().next().value)
    if (resultDir && RESULT_FILE_RE.test(callId)) {
      try {
        mkdirSync(resultDir, { recursive: true, mode: 0o700 })
        tightenResultPerms()
        // R9/M5：prompt/结果可能含敏感内容，收紧文件权限（设 resultStoreDir='none' 禁用落盘）。
        writeFileSync(path.join(resultDir, `${callId}.json`), JSON.stringify(row, null, 2),
          { encoding: 'utf8', mode: 0o600 })
        updateResultIndex(row)
      } catch { /* 落盘失败不影响主流程，内存表仍可取 */ }
    }
    return row
  }
  const rememberAsyncResult = (callId, target, promise, meta = {}) => {
    promise.then(
      value => {
        const row = recordResult(callId, target, value, meta)
        // 0.0.28：后台成功同样写入会话续接索引，避免 wait:false 下自动续接从未生效。
        if (value?.ok && value?.sessionId) {
          rememberSession(target, value.sessionId, callId, meta.idempotencyKey)
        }
        return row
      },
      err => recordResult(callId, target, {
      ok: false, code: 'runtime-error', text: String(err?.message ?? ''),
      startedAt: '', endedAt: '', startedAtText: '', endedAtText: '', durationMs: 0,
      }, meta),
    )
  }
  // 启动回放：从 resultDir/index.json 预载最近结果，重启后 federation_result / 任务板仍可查。
  for (const entry of readResultIndex().reverse()) {
    const row = loadResultByCallId(entry.callId)
    if (row) asyncResults.set(entry.callId, row)
  }
  // 最近会话自动续接索引（0.0.27）：target → 最近 fed- sessionId/调用记录，落盘可回放。
  const sessionFilePath = path.resolve('var/federation-sessions.json')
  const recentSessions = new Map()
  const SESSION_PER_TARGET = 5
  const SESSION_MAX_TARGETS = 128
  try {
    if (existsSync(sessionFilePath)) {
      const raw = JSON.parse(readFileSync(sessionFilePath, 'utf8'))
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        for (const [id, list] of Object.entries(raw)) {
          if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || !Array.isArray(list)) continue
          recentSessions.set(id, list.slice(-SESSION_PER_TARGET))
          if (recentSessions.size >= SESSION_MAX_TARGETS) break
        }
      }
    }
  } catch { /* 损坏文件当空表 */ }
  const saveRecentSessions = () => {
    try {
      mkdirSync(path.dirname(sessionFilePath), { recursive: true })
      const obj = {}
      for (const [id, list] of recentSessions) obj[id] = list
      writeFileSync(sessionFilePath, `${JSON.stringify(obj, null, 2)}\n`, 'utf8')
    } catch { /* 落盘失败不影响主流程 */ }
  }
  const rememberSession = (target, sessionId, callId, idempotencyKey) => {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId || '') || !target) return
    const list = recentSessions.get(target) ?? []
    const next = list.filter(it => it.sessionId !== sessionId)
    next.push({ sessionId, callId, idempotencyKey: idempotencyKey || '', endedAt: Date.now() })
    if (next.length > SESSION_PER_TARGET) next.splice(0, next.length - SESSION_PER_TARGET)
    recentSessions.set(target, next)
    if (recentSessions.size > SESSION_MAX_TARGETS) {
      recentSessions.delete(recentSessions.keys().next().value)
    }
    saveRecentSessions()
  }
  const latestSessionFor = target => {
    const list = recentSessions.get(target)
    return list?.length ? list[list.length - 1] : null
  }
  // 任务板统一视图（0.0.27）：本机在途 + 结果表 + invokeStore 失败/超时历史
  // + 在线 peer 的在途与最近结算索引（includeRemote 默认 true），跨节点可查。
  const listTeamTasks = async (args = {}) => {
    const callId = typeof args?.callId === 'string' ? args.callId.trim() : ''
    const peerFilter = typeof args?.peer === 'string' ? args.peer.trim() : ''
    const roleFilter = typeof args?.role === 'string' ? args.role.trim().toLowerCase() : ''
    const statusFilter = typeof args?.status === 'string' ? args.status.trim() : ''
    if (callId) {
      const done = asyncResults.get(callId)
      const live = daemon.statusSnapshot(callId)[0]
      const hist = done || live ? null : invokeStore.read({ limit: 50 }).find(r => r.callId === callId)
      const row = done
        ? { ...done, peer: done.target || '', role: teamRoles.get(done.target)?.role || '', source: 'completed' }
        : (live ? { ...live, role: teamRoles.get(live.peer)?.role || '', text: live.lastText || '', source: 'running' }
          : (hist ? {
            callId, peer: hist.target || '', role: teamRoles.get(hist.target)?.role || '',
            status: hist.code === 'timeout' ? 'timeout-pending' : hist.status,
            code: hist.code || '', text: hist.text || '',
            startedAt: hist.startedAt ? new Date(hist.startedAt).toISOString() : '',
            endedAt: hist.endedAt ? new Date(hist.endedAt).toISOString() : '',
            durationMs: hist.durationMs || 0, source: 'history',
          } : null))
      return { ok: true, tasks: row ? [row] : [] }
    }
    const rows = new Map()
    for (const task of daemon.statusSnapshot()) {
      rows.set(task.callId, {
        ...task, role: teamRoles.get(task.peer)?.role || '',
        text: task.lastText || '', source: 'running',
      })
    }
    for (const [id, result] of asyncResults) {
      rows.set(id, {
        callId: id, peer: result.target || '', role: teamRoles.get(result.target)?.role || '',
        status: result.status, code: result.code || '', text: result.text || '',
        startedAt: result.startedAt, endedAt: result.endedAt, durationMs: result.durationMs,
        source: 'completed',
      })
    }
    // invokeStore 超时/失败历史：补上「超时同步派发在任务板消失」的盲区。
    for (const rec of invokeStore.read({ limit: 50, status: 'failed' })) {
      const id = rec.callId
      if (!id || rows.has(id)) continue
      rows.set(id, {
        callId: id, peer: rec.target || '', role: teamRoles.get(rec.target)?.role || '',
        status: rec.code === 'timeout' ? 'timeout-pending' : 'failed',
        code: rec.code || '', text: rec.text || '',
        startedAt: rec.startedAt ? new Date(rec.startedAt).toISOString() : '',
        endedAt: rec.endedAt ? new Date(rec.endedAt).toISOString() : '',
        durationMs: rec.durationMs || 0, source: 'history',
      })
    }
    if (args?.includeRemote !== false) {
      const peers = daemon.peers().map(p => p.id)
      const probes = await Promise.allSettled(peers.flatMap(peer => [
        daemon.queryStatus(peer, undefined, 2000).then(r => ({ peer, kind: 'status', r })),
        daemon.queryRemoteResults(peer, 10, 2000).then(r => ({ peer, kind: 'results', r })),
      ]))
      for (const item of probes) {
        if (item.status !== 'fulfilled') continue
        const { peer, kind, r } = item.value
        if (!r?.ok) continue
        if (kind === 'status') {
          for (const task of r.tasks ?? []) {
            const id = task.callId
            if (!id || rows.has(id)) continue
            rows.set(id, {
              ...task, peer: task.peer || peer, role: teamRoles.get(peer)?.role || '',
              text: task.lastText || '', source: 'remote-running',
            })
          }
        } else {
          for (const row of r.rows ?? []) {
            const id = row.callId
            if (!id || rows.has(id)) continue
            rows.set(id, {
              callId: id, peer, role: teamRoles.get(peer)?.role || '',
              status: row.status, code: row.code || '', text: '',
              startedAt: '', endedAt: row.endedAt || '', durationMs: 0,
              source: 'remote-completed',
            })
          }
        }
      }
    }
    let list = [...rows.values()]
    if (peerFilter) list = list.filter(t => t.peer === peerFilter)
    if (roleFilter) list = list.filter(t => String(t.role).toLowerCase().includes(roleFilter))
    if (statusFilter) list = list.filter(t => t.status === statusFilter)
    list.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')))
    return { ok: true, tasks: list.slice(0, 50) }
  }

  // 派活：收集 chunk 供一次性 REST 返回；emit 回调把 chunk 实时推给 SSE 流。
  // 无论走哪条路径，都把这次派活记入历史（成功/失败/取消/耗时）。
  const invoke = async (target, capability, params, emit, callIdOverride, viaOverride) => {
    const callId = callIdOverride || `web-${randomUUID()}`
    // 跨节点环检测链（0.0.19）：默认把本机记为发起节点；工具层可传 agent.federationVia
    // 续接已有链。目标 daemon 发现链中含自己即拒绝，堵住任意入口的二次转派回环。
    // R3：与 daemon MAX_VIA_HOPS=64 对齐，避免工具层提前截断丢链首 origin。
    const via = Array.isArray(viaOverride) && viaOverride.length
      ? viaOverride.filter(v => typeof v === 'string' && v && v.length <= 128).slice(0, 64)
      : (peerId ? [peerId] : [])
    const startedAt = Date.now()
    const chunks = []
    // 幂等键：调用方可在 params.idempotencyKey 显式给（uuidV7 等），透传给对端去重；
    // 不给则不携带（由 daemon 回退用 callId），保持向后兼容。
    const idempotencyKey = params && typeof params === 'object' && !Array.isArray(params)
      && typeof params.idempotencyKey === 'string' && params.idempotencyKey.trim()
      ? params.idempotencyKey.trim().slice(0, 128) : ''
    // 单次超时覆盖：params.timeoutMs 合法则透传给 daemon.dispatch，不污染 agent 参数。
    const perCallTimeout = params && typeof params === 'object' && !Array.isArray(params)
      ? Number(params.timeoutMs) : NaN
    const timeoutMs = Number.isFinite(perCallTimeout) && perCallTimeout >= 1000 && perCallTimeout <= 3600000
      ? perCallTimeout : 0
    // 单次 params 显式给的 provider/model/effort 优先；否则注入当前运行时默认值。
    const mergedParams = (capability === 'agent' && params && typeof params === 'object' && !Array.isArray(params))
      ? {
          ...params,
          provider: typeof params.provider === 'string' && params.provider.trim()
            ? params.provider : runtimeModel.provider,
          model: typeof params.model === 'string' && params.model.trim()
            ? params.model : runtimeModel.model,
          reasoningEffort: typeof params.reasoningEffort === 'string' && params.reasoningEffort.trim()
            ? params.reasoningEffort : runtimeModel.reasoningEffort,
        }
      : params
    if (mergedParams && typeof mergedParams === 'object') delete mergedParams.timeoutMs
    const resultP = daemon.invoke({
      callId, target, capability,
      ...(via.length ? { via } : {}),
      ...(idempotencyKey ? { idempotencyKey } : {}),
      ...(timeoutMs ? { timeoutMs } : {}),
      ...(mergedParams === undefined ? {} : { params: mergedParams }),
    }, event => {
      if (event?.kind === 'chunk' && typeof event.text === 'string') {
        chunks.push(event.text)
        emit?.(event)
      }
    })
    const result = await resultP
    const endedAt = Date.now()
    // timeout 语义：本地等待超时 ≠ 远端已停止。标记提示，避免被当成终态失败而重派。
    if (!result.ok && result.code === 'timeout') result.timeoutPending = true
    const text = result.ok ? (result.result?.text ?? chunks.join('')) : ''
    invokeStore.append({
      callId, direction: 'outbound', target, capability,
      startedAt, endedAt, durationMs: endedAt - startedAt,
      status: result.ok ? 'ok' : 'failed',
      ...(result.code ? { code: result.code } : {}),
      prompt: params?.prompt ?? '', text,
    })
    // 回执绝对时间（0.0.27 统一发起端时钟）：跨主机时钟可能不同步（实测 win10 慢约 3 分钟），
    // startedAt/endedAt/durationMs 一律取本机，对端时间另放 remote* 字段供诊断。
    const timeFields = {
      startedAt: isoTime(startedAt),
      startedAtText: clockText(startedAt),
      endedAt: isoTime(endedAt),
      endedAtText: clockText(endedAt),
      durationMs: endedAt - startedAt,
      ...(result.result?.startedAt ? { remoteStartedAt: result.result.startedAt } : {}),
      ...(result.result?.endedAt ? { remoteEndedAt: result.result.endedAt } : {}),
    }
    const meta = idempotencyKey ? { idempotencyKey } : {}
    const entry = !result.ok
      ? {
        ok: false, code: result.code, callId,
        status: result.timeoutPending ? 'timeout-pending'
          : result.code === 'peer-not-found' ? 'peer-offline'
            : result.code === 'reload-interrupted' ? 'reload-interrupted' : 'failed',
        ...timeFields,
        ...(result.missing ? { missing: result.missing } : {}),
        ...(result.acceptance ? { acceptance: result.acceptance } : {}),
        ...(result.reloadInterrupted ? { reloadInterrupted: true } : {}),
        ...(result.transportFallback ? { transportFallback: result.transportFallback } : {}),
        ...(typeof result.detail === 'string' ? { detail: result.detail } : {}),
      }
      : {
        ok: true,
        text,
        sessionId: result.result?.sessionId,
        model: result.result?.model ?? null,
        provider: result.result?.provider ?? null,
        reasoningEffort: result.result?.reasoningEffort ?? null,
        contextChars: result.result?.contextChars ?? 0,
        resumed: result.result?.resumed === true,
        ...(result.result?.acceptance !== undefined ? { acceptance: result.result.acceptance } : {}),
        callId,
        ...timeFields,
        ...(result.transportFallback ? { transportFallback: result.transportFallback } : {}),
      }
    // 所有派活（含 wait:true 同步派发、超时、重载中断）统一写结果表，兑现回执文案。
    recordResult(callId, target, entry, meta)
    if (!result.ok) return {
      ok: false, code: result.code, callId,
      ...(result.timeoutPending ? { status: 'timeout-pending' }
        : result.code === 'peer-not-found' ? { status: 'peer-offline' }
          : result.code === 'reload-interrupted' ? { status: 'reload-interrupted', reloadInterrupted: true } : {}),
      ...timeFields,
      ...(result.missing ? { missing: result.missing } : {}),
      ...(result.acceptance ? { acceptance: result.acceptance } : {}),
      ...(result.transportFallback ? { transportFallback: result.transportFallback } : {}),
      ...(typeof result.detail === 'string' ? { detail: result.detail } : {}),
    }
    return entry
  }

  // ---- 把联邦成员引进 prompt + 让 agent 能派活 ----------------------------------
  // ① systemPrompt：把当前在线联邦成员（含握手上报的环境/能力画像）注入每次模型请求的
  //    system prompt，让本地 agent 知道「有哪些成员可调动、各自什么系统/语言/工具」。
  // ② tools：注册 federation_dispatch，agent 据此把任务派给指定成员（复用上面的 invoke）。
  // 两者都注册在 ctx.inject 下：systemPrompt / tools 是内核 baseline 服务，但用
  // ctx.inject 动态等待可在服务尚未就绪时优雅延后注册，不阻塞 daemon 激活；
  // 插件卸载即清理。此前用未声明 inject 的可选链访问会因服务未注入到 ctx
  // 而静默跳过，导致功能加载成功却不生效。
  const describeEnv = env => {
    if (!env || typeof env !== 'object') return ''
    const parts = []
    for (const key of ['os', 'arch', 'language', 'runtime', 'tools']) {
      const v = env[key]
      if (v === undefined || v === null || v === '') continue
      if (Array.isArray(v)) {
        const clean = v.map(x => sanitizePromptText(x, 48)).filter(Boolean).slice(0, 24)
        if (clean.length) parts.push(`${key}=${clean.join('/')}`)
      } else {
        const clean = sanitizePromptText(v, 64)
        if (clean) parts.push(`${key}=${clean}`)
      }
    }
    return parts.join(', ').slice(0, 512)
  }
  const membersPrompt = () => {
    const peers = daemon.peers()
    const lines = peers.map(p => {
      const env = describeEnv(p.env)
      const team = teamRoles.get(p.id) ?? {}
      const role = sanitizePromptText(team.role, 48)
      const duty = sanitizePromptText(team.description, 160)
      const name = sanitizePromptText(p.name, 64)
      return `- ${sanitizePromptText(p.id, 128)}${name && name !== p.id ? ` (${name})` : ''}${role ? ` (role: ${role})` : ''}${env ? ` [${env}]` : ''}${duty ? ` — ${duty}` : ''}`
    })
    return [
      '# Federated peers (dsh-federation)',
      'These remote DSH agents are online and can be dispatched tasks via the federation_dispatch tool. Each peer is a managed team member; its role and responsibility below tell you which work to assign.',
      'Each line lists the peer id, name, and its self-reported environment/capabilities (os, arch, language, runtime, dshVersion/pluginVersion/permissionMode, tools such as adb/hdc, fedDeniedTools).',
      'Note: env.tools are host-detected tool names; fedDeniedTools are tools hard-denied in dispatch sessions. The actual visible tool set in a dispatch session is decided by the host kernel (not by the plugin), so verify with a probe when unsure.',
      'To check a dispatched task\'s live progress without waiting for its reply, use the federation_status tool (the remote daemon answers directly, even if its agent is stuck).',
      peers.length ? lines.join('\n') : '(no peers online)',
    ].join('\n')
  }
  ctx.inject(['systemPrompt', 'tools'], scope => {
    const offs = []
    // 子 agent 谱系图（0.0.19）：child agent id → parent session id。
    // 内核 childSessionMeta 只挑白名单字段、不继承插件自定义 meta，派活标记无法直接随子
    // agent 传递；改由 subagent/start 事件边（parentSessionId → id）追溯多代后代。
    // 有界，避免长期运行无界增长。
    const subagentParents = new Map()
    const offSubagentStart = ctx.on?.('subagent/start', info => {
      if (!info || typeof info.id !== 'string') return
      const parent = typeof info.parentSessionId === 'string' ? info.parentSessionId : ''
      if (!parent) return
      subagentParents.set(info.id, parent)
      if (subagentParents.size > 4096) subagentParents.delete(subagentParents.keys().next().value)
    })
    if (offSubagentStart) offs.push(offSubagentStart)
    if (typeof scope.systemPrompt?.section === 'function') {
      // 派活会话上下文（0.0.20）：消除「system 让派活 vs user 禁派活」的自相矛盾。
      // 判定与工具层硬守卫同源（含多代子 agent 谱系与 header 兜底）；session 缺席时
      // isFederationDescendant 返回 true（fail-closed）：不发成员清单、仍带约束。
      const fedSession = ({ session } = {}) =>
        isFederationDescendant(session?.id, session?.header, subagentParents)
      offs.push(scope.systemPrompt.section({
        name: 'federation-peers',
        order: 600,
        text: (context) => fedSession(context) ? '' : membersPrompt(),
      }))
      offs.push(scope.systemPrompt.section({
        name: 'federation-exec-guard',
        order: 590,
        text: (context) => fedSession(context) ? FED_GUARD : '',
      }))
    }
    if (typeof scope.tools?.register === 'function') {
      offs.push(scope.tools.register({
        name: 'federation_dispatch',
        description: 'Dispatch a task to an online federated DSH peer agent and return its result. Use the exact peer id of an online peer (peer ids are unique host identifiers). Set wait:false to hand off the task in the background: the call returns immediately with a callId, and you can keep working and read the final result later with federation_result. For long tasks (download/install/build) ALWAYS prefer wait:false and poll federation_status for progress — do not block with wait:true beyond the default 90000ms. Optional timeoutMs (1000-3600000) is carried to the peer executor on 0.0.28+ peers; for in-flight time adjustments use federation_extend (requires extend-v1). Before dispatching, check the target\'s current state (federation_team / federation_status) to avoid duplicate upgrades or installs. Do not dispatch several tasks to the same target concurrently: a new task can replace/dispose an in-flight session on the peer — wait for the previous result or cancel it first. On timeout-pending, do NOT re-dispatch: the result is recorded in federation_result and can be reconciled with federation_result {reconcile:true}.',
        parameters: {
          type: 'object',
          properties: {
            target: { type: 'string', description: 'Exact peer id of an online federated peer.' },
            prompt: { type: 'string', description: 'The task to send to the remote agent.' },
            idempotencyKey: { type: 'string', description: 'Optional stable key for retry dedup; the same key reuses the previous result instead of re-executing the task.' },
            wait: { type: 'boolean', description: 'Default true: wait for the peer result. false: return immediately with callId and read the result later via federation_result.' },
            timeoutMs: { type: 'number', description: 'Optional per-call wait timeout in ms (1000-3600000); overrides the global default 90000 for this dispatch only.' },
            sessionId: { type: 'string', description: 'Optional: reuse a specific remote fed- session id so follow-up tasks share context instead of creating a new session (the peer forces a fed- prefix).' },
            attachments: { type: 'array', items: { type: 'string' }, description: 'Optional local file paths (inside cwd / configured default dir / file-transfer dir) to send to the peer before dispatch; the peer receives them in its file-transfer directory and can use federation_file read.' },
            acceptance: { type: 'array', items: { type: 'string' }, description: 'Optional expected field names for structured acceptance; the peer is asked for a trailing JSON block and the parsed fields are returned in the receipt.' },
            allowedEffects: { type: 'string', enum: ['read-only', 'profile-write', 'full'], description: 'Optional side-effect scope sent to the peer (default full). read-only additionally denies write-class tools in the dispatch session.' },
            acceptanceStrict: { type: 'boolean', description: 'Optional: require all acceptance fields present and non-empty; missing fields fail with acceptance-incomplete instead of ok:true.' },
            reconcile: { type: 'boolean', description: 'Optional: do not dispatch a new task; reconcile a timed-out dispatch by callId or idempotencyKey against the peer idempotency store and backfill federation_result.' },
            autoResumeSession: { type: 'boolean', description: 'Optional default true: automatically reuse the most recent fed- session on this target unless sessionId is given explicitly.' },
            strictCapabilityGate: { type: 'boolean', description: 'Optional: reject with unsupported-capability when the target hello profile lacks capability bits for new params; default false degrades with capabilityDegraded.' },
          },
          required: ['target', 'prompt'],
          additionalProperties: false,
        },
        output: {
          schema: {
            type: 'object',
            properties: {
              ok: { type: 'boolean' },
              text: { type: 'string' },
              code: { type: 'string' },
              callId: { type: 'string' },
              status: { type: 'string' },
              startedAt: { type: 'string' },
              startedAtText: { type: 'string' },
              endedAt: { type: 'string' },
              endedAtText: { type: 'string' },
              durationMs: { type: 'number' },
              artifactRefs: { type: 'array', items: { type: 'object' } },
              acceptance: { type: 'object' },
              missing: { type: 'array', items: { type: 'string' } },
              capabilityDegraded: { type: 'array', items: { type: 'string' } },
              detail: { type: 'string' },
              resumed: { type: 'boolean' },
              resumedFromCallId: { type: 'string' },
              remoteStartedAt: { type: 'string' },
              remoteEndedAt: { type: 'string' },
            },
            required: ['ok'],
          },
          // 回执带绝对时间（2026-12-21）：文本里明确写「开始于/完成于 <本地时间>」，
          // 不再只给耗时秒数；结构化字段同时给 ISO 8601 供机器读。
          render: (_args, value) => [{
            type: 'text',
            text: value?.ok
              ? `${String(value.text ?? 'dispatched')}\n[派活回执] 开始于 ${value.startedAtText || value.startedAt || '?'} · 完成于 ${value.endedAtText || value.endedAt || '?'}${value.resumed ? ` · 续接会话 ${value.resumedFromCallId || ''}` : ''}${Array.isArray(value.capabilityDegraded) && value.capabilityDegraded.length ? `\n[能力降级] ${value.capabilityDegraded.join('、')}` : ''}${Array.isArray(value.artifactRefs) && value.artifactRefs.length ? `\n[附件] ${value.artifactRefs.map(a => `${a.name}(${a.size}B)`).join('、')}` : ''}${value.acceptance && typeof value.acceptance === 'object' ? `\n[验收] ${JSON.stringify(value.acceptance).slice(0, 1000)}` : ''}`
              : `${value?.status === 'timeout-pending'
                ? 'dispatch timeout-pending: 本地等待超时，远端可能仍在运行；结果已记入 federation_result，可用 federation_result {reconcile:true} 核对，勿直接重派'
                : value?.status === 'peer-offline'
                  ? 'dispatch peer-offline: 目标当前不在线，任务可能仍在途/排队；结果可经 federation_result 查询，勿直接重派'
                  : value?.status === 'reload-interrupted'
                    ? 'dispatch reload-interrupted: 插件重载中断在途任务，已落盘；重载后查 federation_result，勿直接重派'
                      : value?.code === 'unsupported-capability'
                        ? `dispatch unsupported-capability: 对端缺少能力位 ${(value.missing || []).join('、')}；可改用严格模式前的能力，或在对端核对 /federation/diagnostics 的 dispatchGuard`
                        : value?.code === 'acceptance-incomplete'
                          ? `dispatch acceptance-incomplete: 验收字段缺失 ${(value.missing || []).join('、')}，任务未完成`
                          : `dispatch failed: ${value?.code ?? 'unknown'}`}${value?.startedAtText || value?.endedAtText
                ? `\n[派活回执] 开始于 ${value.startedAtText || value.startedAt || '?'} · 完成于 ${value.endedAtText || value.endedAt || '?'}`
                : ''}${value?.detail ? `\n[失败原因] ${value.detail}` : ''}`,
          }],
        },
        async execute(args, exec) {
          // 防派活死循环：若当前会话是「联邦派活创建的」（sessionId 以 fed- 开头），
          // 硬拒绝再次派活——被派活方不许把任务/子任务再转派给其它节点。
          // executor 给派活会话打 fed- 前缀（见 host/executor.js），这里据此拦截。
          // 大小写不敏感 + fail-closed：exec.agent 缺失时拒绝，堵住 FED-x 变体与上下文缺失绕过。
          const agent = exec?.agent
          const sessionId = typeof agent?.id === 'string' ? agent.id : ''
          const header = agent?.session?.header
          if (!sessionId || isFederationDescendant(sessionId, header, subagentParents)) {
            return { ok: false, code: 'dispatch-loop-guard', text: '本会话由联邦派活创建，禁止再派活给其它节点（防死循环）' }
          }
          if (exec?.signal?.aborted) return { ok: false, code: 'cancelled' }
          const target = typeof args?.target === 'string' ? args.target.trim() : ''
          const promptText = typeof args?.prompt === 'string' ? args.prompt.trim() : ''
          if (!target || !promptText) return { ok: false, code: 'invalid-params' }
          const params = { prompt: promptText }
          // 显式幂等键：agent 重试同一任务时不再重复执行对端活。
          const idemKey = typeof args?.idempotencyKey === 'string'
            ? args.idempotencyKey.trim().slice(0, 128) : ''
          if (idemKey) params.idempotencyKey = idemKey
          // 0.0.27 主动核对：不重派，按 callId / idempotencyKey 查对端幂等结算并回填。
          if (args?.reconcile === true) {
            const checkCallId = typeof args.callId === 'string' ? args.callId.trim() : ''
            const rec = await daemon.queryReconcile(target, {
              ...(checkCallId ? { callId: checkCallId } : {}),
              ...(idemKey ? { idempotencyKey: idemKey } : {}),
            })
            if (!rec.ok) return { ok: false, code: rec.code ?? 'runtime-error' }
            if (!rec.settled) return { ok: false, code: 'not-found', text: '对端尚无结算记录，任务可能仍在运行' }
            const hint = checkCallId ? (asyncResults.get(checkCallId) || loadResultByCallId(checkCallId)) : null
            const row = recordResult(checkCallId || `reconcile-${randomUUID()}`, target,
              normalizeDispatcherClock(rec.settled, localStartedAtOf(hint)),
              idemKey ? { idempotencyKey: idemKey } : {})
            return { ok: true, status: row.status, ...row }
          }
          // 0.0.27 会话自动续接：同 target 未显式给 sessionId 时复用最近 fed- 会话。
          const effectiveArgs = { ...args }
          // 附件路径白名单属安全边界，必须在能力降级之前执法，不因降级而跳过。
          const attachmentPaths = Array.isArray(args?.attachments)
            ? args.attachments.filter(p => typeof p === 'string' && p.trim()).slice(0, 8) : []
          for (const raw of attachmentPaths) {
            if (!isFileSendAllowed(path.resolve(raw.trim()))) return { ok: false, code: 'invalid-params' }
          }
          let resumedFromCallId = ''
          if (!effectiveArgs.sessionId && args?.autoResumeSession !== false) {
            const recent = latestSessionFor(target)
            if (recent) {
              effectiveArgs.sessionId = recent.sessionId
              resumedFromCallId = recent.callId || ''
            }
          }
          // 0.0.27 派活前契约校验：按对端 hello 能力位判断是否支持新参数，不静默忽略。
          const peerCaps = daemon.peers().find(p => p.id === target)?.capabilities
          let capabilityDegraded = []
          const gate = checkDispatchFeatures(peerCaps, effectiveArgs)
          // 0.0.29：对端已 hello 但未宣告 dispatch-guard-v1，说明其内核缺 tools.restrict/guard
          // （或未显式允许降级），M9 必然 fail-closed；前置拒绝，不再白建 agent 拿模糊拒绝。
          if (dispatchGuardMissing(peerCaps)) {
            return {
              ok: false, code: 'unsupported-capability', missing: [DISPATCH_GUARD_CAPABILITY],
              text: '对端内核未提供 tools.restrict / tools.guard，派活会话硬守卫不可用（M9 fail-closed）；请升级对端 DSH 内核，或在其设置面板显式开启 allowGuardDegradation',
            }
          }
          if (!gate.ok) {
            if (args?.strictCapabilityGate === true) {
              return { ok: false, code: 'unsupported-capability', missing: gate.missing }
            }
            capabilityDegraded = gate.missing
            if (gate.missing.includes('dispatch-v2')) {
              delete effectiveArgs.sessionId
              delete effectiveArgs.acceptance
              delete effectiveArgs.allowedEffects
              resumedFromCallId = ''
            }
            if (gate.missing.includes('dispatch-v3')) {
              delete effectiveArgs.acceptanceStrict
              delete effectiveArgs.sessionId
              resumedFromCallId = ''
            }
          }
          if (Number.isFinite(Number(args?.timeoutMs))) params.timeoutMs = Number(args.timeoutMs)
          if (typeof effectiveArgs.sessionId === 'string' && effectiveArgs.sessionId.trim()) {
            params.sessionId = effectiveArgs.sessionId.trim().slice(0, 128)
          }
          // 0.0.26 结构化验收字段与副作用授权级别（只增 params 字段）。
          const acceptance = Array.isArray(effectiveArgs.acceptance)
            ? effectiveArgs.acceptance.filter(f => typeof f === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(f)).slice(0, 32) : []
          if (acceptance.length) params.fedAcceptance = acceptance
          if (effectiveArgs.acceptanceStrict === true) params.fedAcceptanceStrict = true
          const allowedEffects = ['read-only', 'profile-write', 'full'].includes(effectiveArgs.allowedEffects)
            ? effectiveArgs.allowedEffects : 'full'
          if (effectiveArgs.allowedEffects) params.fedAllowedEffects = allowedEffects
          // 附件随任务绑定：派活前分片送达对端，invoke 帧只带元数据（单帧 16KB 上限内）。
          const artifactRefs = []
          const attachmentsToSend = []
          for (const raw of attachmentPaths) {
            const p = path.resolve(raw.trim())
            let content
            try { content = await fsReadFile(p) } catch { return { ok: false, code: 'not-found' } }
            if (!Buffer.isBuffer(content) || content.length > fileTransfer.maxFileBytes) {
              return { ok: false, code: 'payload-too-large' }
            }
            attachmentsToSend.push({ name: path.basename(p), content })
          }
          // 对端不支持 dispatch-v2 时不静默丢弃用户指定的附件，明确回 unsupported-capability。
          if (capabilityDegraded.includes('dispatch-v2') && attachmentPaths.length) {
            return { ok: false, code: 'unsupported-capability', missing: ['dispatch-v2'] }
          }
          for (const { name, content } of attachmentsToSend) {
            const sent = await fileTransfer.send({ target, name, content })
            if (!sent.ok) return { ok: false, code: sent.code ?? 'runtime-error' }
            artifactRefs.push({ name, size: content.length, sha256: createHash('sha256').update(content).digest('hex') })
          }
          if (artifactRefs.length) params.fedAttachments = artifactRefs
          if (runtimeModel.provider) params.provider = runtimeModel.provider
          if (runtimeModel.model) params.model = runtimeModel.model
          if (runtimeModel.reasoningEffort) params.reasoningEffort = runtimeModel.reasoningEffort
          // 续接 executor 挂在 agent 上的链：任何二次转派都带完整 via，目标 daemon 能识别回环。
          const inheritedVia = Array.isArray(exec?.agent?.federationVia)
            ? exec.agent.federationVia : undefined
          const callId = `tool-${randomUUID()}`
          // 串行队列在 daemon.invoke 内按 target 执行，覆盖所有入口（工具/REST/SSE/快捷派活）。
          const running = invoke(target, 'agent', params, undefined, callId, inheritedVia)
          if (args?.wait === false) {
            // 后台派活：立即交还控制权；invoke 结算时统一写结果表。
            return {
              ok: true, status: 'pending', callId,
              ...(capabilityDegraded.length ? { capabilityDegraded } : {}),
              ...(artifactRefs.length ? { artifactRefs } : {}),
              text: `已后台派活给 ${target}；用 federation_result 查询 callId=${callId}`,
            }
          }
          const res = await running
          if (exec?.signal?.aborted) return { ok: false, code: 'cancelled' }
          if (res.ok && res.sessionId) rememberSession(target, res.sessionId, callId, idemKey)
          const timeFields = {
            startedAt: res.startedAt, startedAtText: res.startedAtText,
            endedAt: res.endedAt, endedAtText: res.endedAtText, durationMs: res.durationMs,
            ...(res.remoteStartedAt ? { remoteStartedAt: res.remoteStartedAt } : {}),
            ...(res.remoteEndedAt ? { remoteEndedAt: res.remoteEndedAt } : {}),
          }
          return res.ok
            ? {
                ok: true, text: String(res.text ?? ''), ...timeFields,
                ...(resumedFromCallId ? { resumed: true, resumedFromCallId } : {}),
                ...(capabilityDegraded.length ? { capabilityDegraded } : {}),
                ...(artifactRefs.length ? { artifactRefs } : {}),
                ...(res.acceptance !== undefined ? { acceptance: res.acceptance } : {}),
              }
            : {
              ok: false, code: res.code ?? 'runtime-error', ...(res.status ? { status: res.status } : {}), ...timeFields,
              ...(capabilityDegraded.length ? { capabilityDegraded } : {}),
              ...(res.missing ? { missing: res.missing } : {}),
              ...(res.acceptance ? { acceptance: res.acceptance } : {}),
              ...(res.reloadInterrupted ? { reloadInterrupted: true } : {}),
              ...(typeof res.detail === 'string' ? { detail: res.detail } : {}),
            }
        },
      }))
      // 派活结果回收（0.0.27）：所有派活（含 wait:true、超时、重载中断、迟到回填）统一可查。
      offs.push(scope.tools.register({
        name: 'federation_result',
        description: 'Read the final result of a federation dispatch (wait:true or wait:false, including timeout-pending and reload-interrupted), by callId, idempotencyKey, sessionId, or the most recent results. Results are persisted under var/federation-results (use resultPath/read for full text). Use reconcile:true to actively query the peer idempotency store for a timed-out callId without re-dispatching, or history:true to include invokeStore failure/timeout records.',
        parameters: {
          type: 'object',
          properties: {
            callId: { type: 'string', description: 'Optional: read this dispatch callId; omit to list the most recent results.' },
            idempotencyKey: { type: 'string', description: 'Optional: look up persisted results by the exact idempotencyKey.' },
            sessionId: { type: 'string', description: 'Optional: look up persisted results by the exact remote fed- sessionId.' },
            fullText: { type: 'boolean', description: 'Optional: with a callId, return the complete result text in one entry (avoids truncated snippets).' },
            reconcile: { type: 'boolean', description: 'Optional: actively reconcile a timeout-pending callId against the peer idempotency store and backfill this result table; no re-dispatch.' },
            history: { type: 'boolean', description: 'Optional: include invokeStore failure/timeout records not present in the result table.' },
            status: { type: 'string', description: 'Optional: filter results by status (ok/failed/timeout-pending/pending/reload-interrupted).' },
          },
          additionalProperties: false,
        },
        output: {
          schema: {
            type: 'object',
            properties: {
              ok: { type: 'boolean' },
              results: { type: 'array', items: { type: 'object' } },
            },
            required: ['ok'],
          },
          render: (_args, value) => [{
            type: 'text',
            text: value?.ok
                  ? (value.results?.length
                    ? value.results.map(r => {
                      const full = String(r.text ?? '') || String(r.detail ?? '')
                      const snippet = full.length > 200 ? `${full.slice(0, 200)}…(${full.length} 字，全文见 resultPath)` : full
                  return `- ${r.callId} [${r.status}] ${r.code ?? ''} ${r.fullText ? full : snippet} · 完成于 ${r.endedAtText || r.endedAt || '?'}${r.resultPath ? ` · ${r.resultPath}` : ''}`
                }).join('\n')
                : '(暂无派活结果)')
              : `result failed: ${value?.code ?? 'unknown'}`,
          }],
        },
        async execute(args) {
          const callId = typeof args?.callId === 'string' ? args.callId.trim() : ''
          const idemKey = typeof args?.idempotencyKey === 'string' ? args.idempotencyKey.trim() : ''
          const sessionId = typeof args?.sessionId === 'string' ? args.sessionId.trim() : ''
          const fullText = args?.fullText === true
          const statusFilter = typeof args?.status === 'string' ? args.status.trim() : ''
          // 主动核对：超时/断链后按 callId + idempotencyKey 查对端幂等结算，不重派。
          if (args?.reconcile === true && (callId || idemKey)) {
            const hint = callId ? (asyncResults.get(callId) || loadResultByCallId(callId)) : null
            const target = hint?.target || ''
            if (target) {
              const rec = await daemon.queryReconcile(target, {
                ...(callId ? { callId } : {}),
                ...(idemKey ? { idempotencyKey: idemKey } : {}),
              })
              if (rec.ok && rec.settled) {
                const hint = callId ? (asyncResults.get(callId) || loadResultByCallId(callId)) : null
                recordResult(callId || `reconcile-${randomUUID()}`, target,
                  normalizeDispatcherClock(rec.settled, localStartedAtOf(hint)),
                  idemKey ? { idempotencyKey: idemKey } : {})
              }
            }
          }
          let results
          if (callId) {
            const row = asyncResults.get(callId) || loadResultByCallId(callId)
            results = row ? [row] : []
          } else if (idemKey || sessionId) {
            // 按落盘索引检索（进程重启后仍可用），只回最多 20 条。
            results = readResultIndex()
              .filter(r => (!idemKey || r.idempotencyKey === idemKey) && (!sessionId || r.sessionId === sessionId))
              .slice(0, 20)
              .map(r => loadResultByCallId(r.callId))
              .filter(Boolean)
          } else {
            results = [...asyncResults.values()].slice(-20).reverse()
          }
          if (args?.history === true) {
            const seen = new Set(results.map(r => r?.callId))
            for (const rec of invokeStore.read({ limit: 50, ...(statusFilter ? { status: statusFilter } : {}) })) {
              if (!rec.callId || seen.has(rec.callId)) continue
              results.push({
                callId: rec.callId, target: rec.target, direction: rec.direction,
                status: rec.code === 'timeout' ? 'timeout-pending' : rec.status,
                ...(rec.code ? { code: rec.code } : {}),
                text: rec.text || '',
                startedAt: rec.startedAt ? new Date(rec.startedAt).toISOString() : '',
                endedAt: rec.endedAt ? new Date(rec.endedAt).toISOString() : '',
                durationMs: rec.durationMs || 0,
                source: 'history',
              })
            }
          }
          if (statusFilter) results = results.filter(r => r?.status === statusFilter)
          const decorated = results.map(r => {
            const resultPath = RESULT_FILE_RE.test(r?.callId || '') ? path.join(resultDir, `${r.callId}.json`) : ''
            return { ...r, resultPath, fullText: fullText && !!callId }
          })
          return { ok: true, results: decorated }
        },
      }))
      // 团队成员管理：角色/职责是本机视角的成员画像，落盘工作区，供派活决策使用。
      offs.push(scope.tools.register({
        name: 'federation_team',
        description: 'Manage remote DSH hosts as your team members: list online members with role, responsibility and capabilities, or set/clear a member role. Roles are local-only notes used to decide whom to dispatch.',
        parameters: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['list', 'set', 'remove'], description: 'list = members; set = assign role/responsibility; remove = clear role.' },
            id: { type: 'string', description: 'Peer id to set/remove (exact id from the member list).' },
            role: { type: 'string', description: 'Short role label, e.g. "Windows build host".' },
            description: { type: 'string', description: 'What this member is good at / responsible for.' },
          },
          required: ['action'],
          additionalProperties: false,
        },
        output: {
          schema: {
            type: 'object',
            properties: {
              ok: { type: 'boolean' },
              code: { type: 'string' },
              members: { type: 'array', items: { type: 'object' } },
            },
            required: ['ok'],
          },
          render: (_args, value) => [{
            type: 'text',
            text: value?.ok
              ? (Array.isArray(value.members)
                ? (value.members.length
                  ? value.members.map(m => `- ${m.id}${m.role ? ` [${m.role}]` : ''}${m.online ? '' : ' (offline)'}${m.description ? ` · ${m.description}` : ''}`).join('\n')
                  : '(暂无成员)')
                : '已更新成员画像')
              : `team failed: ${value?.code ?? 'unknown'}`,
          }],
        },
        async execute(args) {
          const action = typeof args?.action === 'string' ? args.action.trim() : 'list'
          if (action === 'set') {
            const id = typeof args?.id === 'string' ? args.id.trim() : ''
            return setTeamRole(id, args.role, args.description)
          }
          if (action === 'remove') {
            const id = typeof args?.id === 'string' ? args.id.trim() : ''
            return removeTeamRole(id)
          }
          if (action === 'list') {
            return { ok: true, members: listTeamMembers() }
          }
          return { ok: false, code: 'invalid-params' }
        },
      }))
      // 任务板（0.0.27）：本机在途 + 结果表 + 失败历史 + 在线 peer 在途与最近结算索引。
      offs.push(scope.tools.register({
        name: 'federation_tasks',
        description: 'Team task board: list in-flight and completed federation dispatches across this host and online peers (including timeout-pending and reload-interrupted), with peer, role, status, result and absolute times; filter by callId, peer, role or status.',
        parameters: {
          type: 'object',
          properties: {
            callId: { type: 'string', description: 'Optional: read one task by callId.' },
            peer: { type: 'string', description: 'Optional: only tasks for this peer id.' },
            role: { type: 'string', description: 'Optional: only tasks whose member role contains this text.' },
            status: { type: 'string', description: 'Optional: running/queued/ok/failed/timeout-pending/reload-interrupted.' },
            includeRemote: { type: 'boolean', description: 'Optional default true: merge in-flight and recent settlement indexes from online peers.' },
          },
          additionalProperties: false,
        },
        output: {
          schema: {
            type: 'object',
            properties: {
              ok: { type: 'boolean' },
              tasks: { type: 'array', items: { type: 'object' } },
            },
            required: ['ok'],
          },
          render: (_args, value) => [{
            type: 'text',
            text: value?.ok
              ? (value.tasks?.length
                ? value.tasks.map(t => `- ${t.callId} [${t.status}] ${t.peer || '?'}${t.role ? ` (${t.role})` : ''} · ${String(t.text ?? '').slice(0, 120)} · 起于 ${t.startedAt || '?'}`).join('\n')
                : '(暂无任务)')
              : `tasks failed: ${value?.code ?? 'unknown'}`,
          }],
        },
        async execute(args) {
          return await listTeamTasks(args)
        },
      }))
      // 会话进度主动查询：daemon 层 pull 帧，对端 daemon 直接答，不依赖对端 agent 回话。
      offs.push(scope.tools.register({
        name: 'federation_status',
        description: 'Query the live session progress of a federated peer (or one specific dispatched task) without waiting for the peer agent to reply. The remote daemon answers directly from its in-flight task table, so this works even if the remote agent is stuck. Optional followMs polls repeatedly (up to 5 rounds at 3s intervals) and returns a progress timeline. Use the exact peer id of an online peer. Note: status only reflects in-flight agent tasks — an agent that finished does NOT mean its files have landed; confirm received files with federation_file list.',
        parameters: {
          type: 'object',
          properties: {
            target: { type: 'string', description: 'Exact peer id of an online federated peer.' },
            callId: { type: 'string', description: 'Optional: only return this task id; omit to list all in-flight tasks on that peer.' },
            followMs: { type: 'integer', description: 'Optional 0-30000ms: keep polling up to 5 rounds (3s apart) and return a progress timeline instead of a single snapshot.' },
          },
          required: ['target'],
          additionalProperties: false,
        },
        output: {
          schema: {
            type: 'object',
            properties: {
              ok: { type: 'boolean' },
              code: { type: 'string' },
              at: { type: 'string' },
              tasks: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    callId: { type: 'string' },
                    direction: { type: 'string' },
                    peer: { type: 'string' },
                    capability: { type: 'string' },
                    status: { type: 'string' },
                    startedAt: { type: 'string' },
                    elapsedMs: { type: 'number' },
                    lastText: { type: 'string' },
                    lastEventAt: { type: 'string' },
                    chunkCount: { type: 'number' },
                    timeoutMs: { type: 'number' },
                    deadlineMs: { type: 'string' },
                    remainingMs: { type: 'number' },
                    extendedCount: { type: 'number' },
                  },
                },
              },
              samples: { type: 'array', items: { type: 'object' } },
            },
            required: ['ok'],
          },
          render: (_args, value) => [{
            type: 'text',
            text: value?.ok
              ? (value.tasks?.length
                ? value.tasks.map(t => `- ${t.callId} [${t.status}/${t.direction}] ${t.capability} · 已运行 ${Math.round((t.elapsedMs || 0) / 1000)}s · 起于 ${t.startedAt}${t.remainingMs !== undefined ? ` · 剩余 ${Math.round(t.remainingMs / 1000)}s` : ''}${t.chunkCount ? ` · 输出块 ${t.chunkCount}` : ''}${t.extendedCount ? ` · 已续时 ${t.extendedCount} 次` : ''}${t.lastText ? ` · 输出: ${t.lastText.slice(0, 80)}` : ''}`).join('\n')
                : '(该 peer 当前无在途任务)')
              : `status failed: ${value?.code ?? 'unknown'}`,
          }],
        },
        async execute(args) {
          const target = typeof args?.target === 'string' ? args.target.trim() : ''
          const callId = typeof args?.callId === 'string' ? args.callId.trim() : ''
          if (!target) return { ok: false, code: 'invalid-params' }
          const followMs = Math.max(0, Math.min(30000, Number(args?.followMs) || 0))
          const rounds = followMs > 0 ? Math.max(2, Math.min(5, Math.ceil(followMs / 3000))) : 1
          let res = { ok: false, code: 'runtime-error', tasks: [] }
          const samples = []
          for (let i = 0; i < rounds; i++) {
            res = await daemon.queryStatus(target, callId || undefined)
            samples.push({ at: res.at, tasks: res.tasks || [] })
            if (!res.ok || i === rounds - 1) break
            await new Promise(r => setTimeout(r, 3000))
          }
          return res.ok
            ? { ok: true, tasks: res.tasks, at: res.at, ...(rounds > 1 ? { samples } : {}) }
            : { ok: false, code: res.code ?? 'runtime-error', tasks: [] }
        },
      }))
      // 运行期续时（0.0.28）：派活方在任务在途时延长对端 deadline；只增帧，能力位 extend-v1 协商。
      offs.push(scope.tools.register({
        name: 'federation_extend',
        description: 'Extend the deadline of an in-flight federated dispatch while it is running, so the dispatcher can adjust time based on live progress. Requires the peer to advertise extend-v1. Only the original dispatcher may extend; 1000-3600000ms per call, at most 5 extensions and 30 minutes total. Settled tasks cannot be resurrected.',
        parameters: {
          type: 'object',
          properties: {
            target: { type: 'string', description: 'Exact peer id of an online federated peer.' },
            callId: { type: 'string', description: 'Call id of the in-flight dispatch.' },
            extendMs: { type: 'integer', description: 'Milliseconds to add (1000-3600000).' },
          },
          required: ['target', 'callId', 'extendMs'],
          additionalProperties: false,
        },
        output: {
          schema: {
            type: 'object',
            properties: {
              ok: { type: 'boolean' },
              code: { type: 'string' },
              deadlineMs: { type: 'number' },
              extendedCount: { type: 'number' },
            },
            required: ['ok'],
          },
          render: (_args, value) => [{
            type: 'text',
            text: value?.ok
              ? `extend ok · extended ${value.extendedCount} 次 · deadlineMs=${value.deadlineMs}`
              : `extend failed: ${value?.code ?? 'unknown'}`,
          }],
        },
        async execute(args) {
          const target = typeof args?.target === 'string' ? args.target.trim() : ''
          const callId = typeof args?.callId === 'string' ? args.callId.trim() : ''
          const extendMs = Number(args?.extendMs)
          if (!target || !callId || !Number.isFinite(extendMs)) return { ok: false, code: 'invalid-params' }
          const caps = daemon.peerTable.get(target)?.capabilities
          if (!capabilitySupported(caps, 'extend-v1')) return { ok: false, code: 'unsupported-capability' }
          return daemon.queryExtend(target, callId, extendMs)
        },
      }))
      // 房间广播（原面板「房间」tab）：send 走 daemon.roomSend 帧、list 读 roomStore。
      // 走帧不走 REST，符合「新能力优先帧」；失败只回固定码，不回显路径/主机信息。
      offs.push(scope.tools.register({
        name: 'federation_room',
        description: 'Send a broadcast message to all online federated peers, or list recent room messages. Use this when the user wants to announce something to the whole federation network.',
        parameters: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['send', 'list'], description: 'send = broadcast a message; list = read recent messages.' },
            text: { type: 'string', description: 'Message text (required for send).' },
            target: { type: 'string', description: 'Optional peer id: send only to this peer instead of broadcasting.' },
            roomId: { type: 'string', description: 'Optional room id; defaults to "default".' },
            limit: { type: 'number', description: 'Optional max messages to return for list.' },
          },
          required: ['action'],
          additionalProperties: false,
        },
        output: {
          schema: {
            type: 'object',
            properties: {
              ok: { type: 'boolean' },
              code: { type: 'string' },
              messages: { type: 'array', items: { type: 'object' } },
              sequence: { type: 'number' },
            },
            required: ['ok'],
          },
          render: (_args, value) => [{
            type: 'text',
            text: value?.ok
              ? (Array.isArray(value.messages)
                ? (value.messages.length
                  ? value.messages.map(m => `- ${m.peerId || m.name || '?'} · ${m.text}`).join('\n')
                  : '(暂无房间消息)')
                : `已广播 (序号 ${value.sequence ?? '?'})`)
              : `room failed: ${value?.code ?? 'unknown'}`,
          }],
        },
        async execute(args) {
          const action = typeof args?.action === 'string' ? args.action.trim() : ''
          const roomId = typeof args?.roomId === 'string' && args.roomId.trim() ? args.roomId.trim() : 'default'
          if (action === 'send') {
            const text = typeof args?.text === 'string' ? args.text.trim() : ''
            if (!text) return { ok: false, code: 'invalid-params' }
            const target = typeof args?.target === 'string' && args.target.trim() ? args.target.trim() : undefined
            const res = await daemon.roomSend({ roomId, text, ...(target ? { target } : {}) })
            if (!res.ok) return { ok: false, code: res.code ?? 'runtime-error' }
            pushRoom(res.message)
            return { ok: true, sequence: res.message?.sequence }
          }
          if (action === 'list') {
            const limit = Number.isFinite(args?.limit) ? Math.max(1, Math.min(200, args.limit)) : 200
            // 统一读路径：内存缓冲 + 可选落盘合并（roomStoreDir 留空时内存仍可读）。
            const messages = readRoomMessages(roomId, limit)
            return { ok: true, messages: Array.isArray(messages) ? messages : [] }
          }
          return { ok: false, code: 'invalid-params' }
        },
      }))
      // 跨主机文件传输（原面板「文件」tab）：send 走 fileTransfer.send 帧、list/remove 读接收目录。
      // 复用外层 isFileSendAllowed 路径白名单 + fileTransfer 的体积上限/文件名安全，失败不回显路径。
      offs.push(scope.tools.register({
        name: 'federation_file',
        description: 'Send a local file to a federated peer, list received files, read a received text file, or remove a received file. IMPORTANT: for action=send, the file must already live inside one of these allowed roots — the session working directory (cwd), the configured default working directory, or the file-transfer receive directory. Paths outside them (e.g. Downloads, Desktop) are rejected with invalid-params even when absolute: copy the file into the working directory first, then send. Received files land in the file-transfer directory (default "federation-files" under the DSH home); list returns the absolute path of each file, and read returns the UTF-8 text of one received file by name (≤64KB). (Outbound send is user-authorized locally; inbound file offers are gated by the daemon permission gate by default; disable with fileAuthRequired=false.)',
        parameters: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['send', 'list', 'read', 'remove'], description: 'send = send a local file; list = received files; read = read a received text file by name (≤64KB UTF-8); remove = delete a received file.' },
            target: { type: 'string', description: 'Peer id (required for send).' },
            path: { type: 'string', description: 'Local file path to send (required for send). MUST be inside an allowed root (cwd / configured default directory / file-transfer dir); absolute paths outside these roots such as Downloads are rejected — copy into cwd first.' },
            name: { type: 'string', description: 'Optional display name for send, or received file name for read / remove.' },
          },
          required: ['action'],
          additionalProperties: false,
        },
        output: {
          schema: {
            type: 'object',
            properties: {
              ok: { type: 'boolean' },
              code: { type: 'string' },
              files: { type: 'array', items: { type: 'object' } },
              name: { type: 'string' },
              size: { type: 'number' },
              text: { type: 'string' },
            },
            required: ['ok'],
          },
          render: (_args, value) => [{
            type: 'text',
            text: value?.ok
              ? (Array.isArray(value.files)
                ? (value.files.length
                  ? value.files.map(f => `- ${f.name} · ${Math.round((f.size || 0) / 1024)}KB · from ${f.from || '?'}${f.path ? ` · ${f.path}` : ''}${f.receivedAt ? ` · 收到于 ${new Date(f.receivedAt).toLocaleString()}` : ''}`).join('\n')
                  : '(暂无收到的文件)')
                : typeof value.text === 'string'
                  ? `读取 ${value.name || ''} (${value.size ?? value.text.length} 字节)：\n${value.text}`
                  : `已发送 ${value.name || ''}${value.size ? ` (${Math.round(value.size / 1024)}KB)` : ''}`)
              : `file failed: ${value?.code ?? 'unknown'}${value?.maxBytes ? ` (max ${value.maxBytes} bytes)` : ''}${value?.hint ? ` · ${value.hint}` : ''}`,
          }],
        },
        async execute(args) {
          const action = typeof args?.action === 'string' ? args.action.trim() : ''
          if (action === 'list') {
            const files = await fileTransfer.list()
            return { ok: true, files: Array.isArray(files) ? files : [] }
          }
          if (action === 'read') {
            const name = typeof args?.name === 'string' ? args.name.trim() : ''
            if (!name) return { ok: false, code: 'invalid-params' }
            const content = await fileTransfer.read(name)
            if (!content) return { ok: false, code: 'not-found' }
            const MAX_READ_BYTES = 65536
            if (content.length > MAX_READ_BYTES) {
              return { ok: false, code: 'payload-too-large', name: path.basename(name), size: content.length, maxBytes: MAX_READ_BYTES }
            }
            try {
              const text = new TextDecoder('utf-8', { fatal: true }).decode(content)
              return { ok: true, name: path.basename(name), size: content.length, text }
            } catch {
              return { ok: false, code: 'invalid-params', name: path.basename(name), hint: 'not-utf8-text' }
            }
          }
          if (action === 'remove') {
            const name = typeof args?.name === 'string' ? args.name.trim() : ''
            if (!name) return { ok: false, code: 'invalid-params' }
            const ok = await fileTransfer.remove(name)
            return ok ? { ok: true } : { ok: false, code: 'not-found' }
          }
          if (action === 'send') {
            const target = typeof args?.target === 'string' ? args.target.trim() : ''
            const filePath = typeof args?.path === 'string' ? args.path.trim() : ''
            if (!target || !filePath) return { ok: false, code: 'invalid-params' }
            const p = path.resolve(filePath)
            if (!isFileSendAllowed(p)) return { ok: false, code: 'invalid-params' }
            let content
            try {
              content = await fsReadFile(p)
            } catch { return { ok: false, code: 'not-found' } }
            if (!Buffer.isBuffer(content)) return { ok: false, code: 'invalid-params' }
            if (content.length > fileTransfer.maxFileBytes) return { ok: false, code: 'payload-too-large' }
            const name = typeof args?.name === 'string' && args.name.trim()
              ? args.name.trim() : path.basename(p)
            const res = await fileTransfer.send({ target, name, content })
            return res.ok
              ? { ok: true, name: res.name || name, size: content.length }
              : { ok: false, code: res.code ?? 'runtime-error' }
          }
          return { ok: false, code: 'invalid-params' }
        },
      }))
    }
    return () => { for (const off of offs) { try { off?.() } catch { /* 卸载清理容错 */ } } }
  })

  // 房间消息：内存环形缓冲（面板即时读）+ JSONL 持久化（重启可回放）。
  const roomMessages = []
  const roomMax = 200
  const roomStore = new RoomStore({
    dir: config.roomStoreDir, maxLines: config.roomMaxLines || 2000,
    logger: msg => ctx.logger?.info?.(msg),
  })
  const pushRoom = message => {
    roomMessages.push(message)
    if (roomMessages.length > roomMax) roomMessages.splice(0, roomMessages.length - roomMax)
    roomStore.append(message.roomId ?? 'default', message)
  }
  /** 房间消息统一读口径（0.0.22 修复）：内存 + 落盘合并，按 (roomId,peerId,sequence,time) 去重。 */
  const readRoomMessages = (roomId, limit = 200) => {
    const n = Math.max(1, Math.min(200, Number(limit) || 200))
    const persisted = roomStore.read(roomId, n)
    const memory = roomMessages.filter(m => (m?.roomId ?? 'default') === roomId)
    const seen = new Set()
    const merged = []
    for (const m of [...persisted, ...memory]) {
      if (!m || typeof m !== 'object') continue
      const key = [m.roomId ?? roomId, m.peerId ?? '', m.sequence ?? '', m.time ?? ''].join('|')
      if (seen.has(key)) continue
      seen.add(key)
      merged.push(m)
    }
    merged.sort((a, b) => (Number(a.time) || 0) - (Number(b.time) || 0))
    return merged.slice(-n)
  }
  const roomIds = () => {
    const rooms = new Set(roomStore.rooms())
    for (const m of roomMessages) rooms.add(m?.roomId ?? 'default')
    return [...rooms]
  }

  ctx.effect(() => {
    const offPeers = ctx.webServer.register({
      kind: 'exact', path: '/federation/peers',
        handler: (_req, res) => json(res, 200, {
          peers: daemon.peers().map(teamMemberInfo),
          available: true,
          self: {
            id: peerId, name, capabilities: capabilitiesForGuard(dispatchGuardReady),
            env: collectEnvironment(envOptions()),
          },
          transport: {
            mode,
            ...(mode === 'direct' ? { listenHost, listenPort }
              : fullMesh ? { role: 'mesh', listenPort, dials: meshManager?.dials.size ?? 0 }
                : { role: irohRole, ...(irohRole === 'serve' ? { listenPort } : { irohLocalPort }) }),
            ...(mode === 'iroh' || mode === 'mesh' ? {
              rendezvous: {
                enabled: discovery.configured,
                backend: rendezvousBackend,
                ...(rendezvousBackend === 'git'
                  ? { owner: gitRv.owner || '', repo: gitRepo, hostId: gitRv.hostId, hostIdSource: gitRv.hostIdSource }
                  : { network: rendezvousNetwork }),
              },
            } : {}),
          },
        }),
    })
    // 智能团队管理（本机管理面）：面板可视化读写角色画像与任务板，不跨主机同步。
    const offTeam = ctx.webServer.register({
      kind: 'exact', path: '/federation/team',
      handler: async (req, res) => {
        try {
          const method = String(req.method || 'GET').toUpperCase()
          if (method === 'GET') { json(res, 200, { ok: true, members: listTeamMembers() }); return }
          const body = await readBody(req)
          const id = typeof body?.id === 'string' ? body.id.trim() : ''
          if (method === 'POST') {
            const r = setTeamRole(id, body.role, body.description)
            json(res, r.ok ? 200 : 400, r)
            return
          }
          if (method === 'DELETE') {
            const r = removeTeamRole(id)
            json(res, r.ok ? 200 : 400, r)
            return
          }
          json(res, 405, { ok: false, code: 'invalid-params' })
        } catch {
          json(res, 400, { ok: false, code: 'invalid-params' })
        }
      },
    })
    const offTasks = ctx.webServer.register({
      kind: 'exact', path: '/federation/tasks',
      handler: async (req, res) => {
        try {
          const u = new URL(req.url || '/federation/tasks', 'http://localhost')
          json(res, 200, await listTeamTasks(Object.fromEntries(u.searchParams)))
        } catch {
          json(res, 400, { ok: false, code: 'invalid-params' })
        }
      },
    })
    const offIroh = ctx.webServer.register({
      kind: 'exact', path: '/federation/iroh-ticket',
      handler: (_req, res) => {
        const active = fullMesh || (mode === 'iroh' && irohRole === 'serve')
        json(res, 200, {
          available: active,
          ticket: active ? ((fullMesh ? transport.serveTicket?.() : transport.ticket) || null) : null,
          role: fullMesh ? 'mesh' : irohRole,
        })
      },
    })
    const offRoom = daemon.subscribeRoom(pushRoom)
    const offRoomSend = ctx.webServer.register({
      kind: 'exact', path: '/federation/room/send',
      handler: async (req, res) => {
        try {
          const body = await readBody(req)
          const roomId = typeof body.roomId === 'string' && body.roomId ? body.roomId : 'default'
          const text = typeof body.text === 'string' ? body.text : ''
          const target = typeof body.target === 'string' && body.target ? body.target : undefined
          if (!text) { json(res, 400, { ok: false, code: 'invalid-params' }); return }
          const result = await daemon.roomSend({ roomId, text, ...(target ? { target } : {}) })
          if (result.ok) pushRoom(result.message) // 本机也看到自己发的
          json(res, result.ok ? 200 : 400, result)
        } catch (err) {
          const code = err?.message === 'payload-too-large' ? 'payload-too-large' : 'invalid-params'
          json(res, 400, { ok: false, code })
        }
      },
    })
    const offRoomMessages = ctx.webServer.register({
      kind: 'exact', path: '/federation/room/messages',
      handler: (req, res) => {
        const u = new URL(req.url ?? '/', 'http://localhost')
        const roomId = u.searchParams.get('roomId') ?? 'default'
        const replay = u.searchParams.get('replay') === '1'
        // replay=1 从磁盘回放（重启后仍在）；否则给内存里的近期消息。
        const messages = replay ? roomStore.read(roomId)
          : roomMessages.filter(m => (m.roomId ?? 'default') === roomId)
        json(res, 200, { messages, persisted: roomStore.enabled, roomId })
      },
    })
    const offRoomRooms = ctx.webServer.register({
      kind: 'exact', path: '/federation/room/rooms',
      handler: (_req, res) => json(res, 200, { rooms: roomIds() }),
    })
    const offInvoke = ctx.webServer.register({
      kind: 'exact', path: '/federation/invoke',
      handler: async (req, res) => {
        try {
          const body = await readBody(req)
          // A3/R3：@成员 快捷派活等 REST 入口不得绕过 fed- 守卫；调用方带 sessionId 时
          // fail-closed 拒绝派活会话的二次转派；via 链不得抹掉本机 origin。
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
          const headerSession = typeof req.headers?.['x-dsh-session-id'] === 'string'
            ? req.headers['x-dsh-session-id'].trim() : ''
          if (/^fed-/i.test(sessionId) || /^fed-/i.test(headerSession)) {
            json(res, 400, { ok: false, code: 'dispatch-loop-guard' }); return
          }
          const target = typeof body.target === 'string' ? body.target : ''
          const capability = typeof body.capability === 'string' ? body.capability : 'agent'
          const params = body.params
          if (!target) { json(res, 400, { ok: false, code: 'invalid-params' }); return }
          const viaFromRest = Array.isArray(body.via)
            ? body.via.filter(v => typeof v === 'string' && v && v.length <= 128).slice(0, 64)
            : undefined
          // M3：带 session 标识时优先从本机会话注册表取可信 via，不信任 body.via；
          // 其余情况始终以本机 peerId 为链首，防止 REST 调用方重置 via 绕过环检测。
          const trustedVia = getSessionVia(headerSession || sessionId)
          const chain = trustedVia?.length ? trustedVia : viaFromRest
          const via = chain && chain.length && peerId
            ? [peerId, ...chain.filter(v => v !== peerId)].slice(0, 64)
            : chain
          const result = await invoke(target, capability, params, undefined, undefined, via)
          json(res, result.ok ? 200 : 400, result)
        } catch (err) {
          const code = err?.message === 'payload-too-large' ? 'payload-too-large' : 'invalid-params'
          json(res, 400, { ok: false, code })
        }
      },
    })

    // 取消一次在途派活：本地停止等待 + 通知对端中止执行/停止回传。
    const offCancel = ctx.webServer.register({
      kind: 'exact', path: '/federation/invoke/cancel',
      handler: async (req, res) => {
        try {
          const body = await readBody(req)
          const callId = typeof body.callId === 'string' ? body.callId : ''
          const ok = callId ? daemon.cancel(callId) : false
          json(res, ok ? 200 : 404, { ok, ...(ok ? {} : { code: 'not-found' }) })
        } catch { json(res, 400, { ok: false, code: 'invalid-params' }) }
      },
    })

    // 派活历史：磁盘回放（重启仍在）+ 过滤 + 统计。
    const offHistory = ctx.webServer.register({
      kind: 'exact', path: '/federation/invoke/history',
      handler: (req, res) => {
        const u = new URL(req.url ?? '/', 'http://localhost')
        const q = u.searchParams
        const records = invokeStore.read({
          limit: Number(q.get('limit')) || 100,
          ...(q.get('direction') ? { direction: q.get('direction') } : {}),
          ...(q.get('target') ? { target: q.get('target') } : {}),
          ...(q.get('status') ? { status: q.get('status') } : {}),
        })
        json(res, 200, { records, persisted: invokeStore.enabled, stats: invokeStore.stats() })
      },
    })

    // 会话进度主动查询：GET 不带 target = 本机在途快照；POST {target, callId?} = 查对端 daemon。
    // daemon 层 pull 帧直接答，不依赖对端 agent 回话（卡死也能看进度）。
    const offStatus = ctx.webServer.register({
      kind: 'exact', path: '/federation/status',
      handler: async (req, res) => {
        if (req.method === 'POST') {
          try {
            const body = await readBody(req)
            const target = typeof body.target === 'string' ? body.target.trim() : ''
            const callId = typeof body.callId === 'string' ? body.callId.trim() : ''
            if (!target) { json(res, 400, { ok: false, code: 'invalid-params' }); return }
            json(res, 200, await daemon.queryStatus(target, callId || undefined))
          } catch {
            json(res, 400, { ok: false, code: 'invalid-params' })
          }
          return
        }
        const u = new URL(req.url ?? '/', 'http://localhost')
        const callId = u.searchParams.get('callId') || undefined
        json(res, 200, { ok: true, tasks: daemon.statusSnapshot(callId), at: new Date().toISOString() })
      },
    })

    // 批量派活：一次发给多个节点，各自独立结算（一个失败不影响其他）。
    const offBatch = ctx.webServer.register({
      kind: 'exact', path: '/federation/invoke/batch',
      handler: async (req, res) => {
        try {
          const body = await readBody(req)
          const targets = Array.isArray(body.targets)
            ? body.targets.filter(t => typeof t === 'string' && t) : []
          const capability = typeof body.capability === 'string' ? body.capability : 'agent'
          if (!targets.length) { json(res, 400, { ok: false, code: 'invalid-params' }); return }
          const settled = await Promise.allSettled(
            targets.map(t => invoke(t, capability, body.params)))
          const results = targets.map((target, i) => {
            const s = settled[i]
            return { target, ...(s.status === 'fulfilled'
              ? s.value : { ok: false, code: 'runtime-error' }) }
          })
          json(res, 200, { results, anyOk: results.some(r => r.ok) })
        } catch (err) {
          const code = err?.message === 'payload-too-large' ? 'payload-too-large' : 'invalid-params'
          json(res, 400, { ok: false, code })
        }
      },
    })

    // 流式派活：SSE 逐 chunk 推送，结束发一条 kind=done；取消走 /invoke/cancel。
    const offStream = ctx.webServer.register({
      kind: 'exact', path: '/federation/invoke/stream',
      handler: async (req, res) => {
        let body
        try { body = await readBody(req) }
        catch { json(res, 400, { ok: false, code: 'invalid-params' }); return }
        const target = typeof body.target === 'string' ? body.target : ''
        if (!target) { json(res, 400, { ok: false, code: 'invalid-params' }); return }
        const capability = typeof body.capability === 'string' ? body.capability : 'agent'
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        })
        const send = event => { res.write(`data: ${JSON.stringify(event)}\n\n`) }
        try {
          const callId = `web-${randomUUID()}`
          send({ kind: 'start', target, callId })
          const result = await invoke(target, capability, body.params, event => {
            if (event?.kind === 'chunk') send({ kind: 'chunk', text: event.text })
          }, callId)
          send({ kind: 'done', ...result })
        } catch {
          send({ kind: 'done', ok: false, code: 'runtime-error' })
        } finally {
          res.end()
        }
      },
    })

    // 健康诊断：传输/peer/会合/任务/房间 + 启动时长，一站式可观测入口。
    const offHealth = ctx.webServer.register({
      kind: 'exact', path: '/federation/health',
      handler: (_req, res) => {
        const peers = daemon.peers()
        json(res, 200, {
          available: true,
          peerId, name, mode,
          uptimeMs: Date.now() - startedAtMs,
          transport: {
            mode,
            ...(mode === 'direct' ? { listenHost, listenPort }
              : fullMesh ? { role: 'mesh', listenPort, dials: meshManager?.dials.size ?? 0 }
                : { role: irohRole, ...(irohRole === 'serve' ? { listenPort } : { irohLocalPort }) }),
          },
          peers: { count: peers.length, online: peers.filter(p => p.online).length, list: peers },
          ...(mode === 'iroh' || mode === 'mesh' ? {
            rendezvous: {
              enabled: discovery.configured, backend: rendezvousBackend,
              ...(rendezvousBackend === 'git'
                ? { owner: gitRv.owner || '', repo: gitRepo, hostId: gitRv.hostId }
                : { network: rendezvousNetwork }),
            },
          } : {}),
          tasks: {
            pending: daemon.pending.size,
            queued: daemon.queuedInvokes.size,
            runningInbound: daemon.runningInbound.size,
            ...invokeStore.stats(),
          },
          room: {
            buffered: roomMessages.length, persisted: roomStore.enabled, rooms: roomIds(),
          },
          fileTransfer: fileTransfer.stats(),
          invokeHistoryPersisted: invokeStore.enabled,
          audit: { persisted: audit.enabled, stats: audit.stats() },
        })
      },
    })

    // 安全审计：只记事实（拒绝的 hello / 畸形帧 / 派活拒绝 / 取消 / 超时）。
    const offAudit = ctx.webServer.register({
      kind: 'exact', path: '/federation/audit',
      handler: (req, res) => {
        const q = new URL(req.url ?? '/', 'http://localhost').searchParams
        const records = audit.read({
          limit: Number(q.get('limit')) || 100,
          ...(q.get('event') ? { event: q.get('event') } : {}),
          ...(q.get('peer') ? { peer: q.get('peer') } : {}),
        })
        json(res, 200, { records, persisted: audit.enabled, stats: audit.stats() })
      },
    })

    // 配置诊断：逐项体检，给可执行的修复建议，降低排障成本。
    const offDiagnostics = ctx.webServer.register({
      kind: 'exact', path: '/federation/diagnostics',
      handler: (_req, res) => {
        const checks = []
        const add = (name, level, message, fix) => checks.push({
          name, level, message, ...(fix ? { fix } : {}),
        })
        add('peerId', peerId ? 'ok' : 'error',
          peerId ? `peerId=${peerId}` : '未配置 peerId，daemon 不会启用', '配置 peerId')
        add('listenPort', listenPort ? 'ok' : 'error',
          listenPort ? `listenPort=${listenPort}` : '未配置监听端口', '配置 listenPort（非 0）')
        add('allowedPeers', allowedPeers.length ? 'ok' : 'warn',
          allowedPeers.length
            ? `白名单 ${allowedPeers.length} 个 peer（其余拒绝）`
            : `接收所有自报 peerId${blockedPeers.length ? `，黑名单 ${blockedPeers.length} 个` : ''}（建议显式白名单）`)
        add('transport', 'ok', `transportMode=${mode}${fullMesh ? ':mesh(全互联)' : (mode === 'iroh' ? `:${irohRole}` : '')}`)
        if (authRequired) {
          add('authToken', authToken ? 'ok' : 'error',
            authToken ? `跨主机模式已设 authToken（来源 ${authTokenSource}）` : '跨主机模式未设 authToken，daemon 已拒绝启动',
            '配置 authToken 或 gitToken/rendezvousToken（非回环 direct / iroh / mesh 均要求身份绑定）')
        } else {
          add('authToken', 'ok', authToken ? `已配置 authToken（来源 ${authTokenSource}）` : '回环监听，无需 authToken')
        }
        if (config.sharedSecret && mode !== 'direct') {
          add('sharedSecret', 'warn', 'sharedSecret 只对 direct 生效；iroh/mesh 隧道已自带加密')
        }
        if ((mode === 'iroh' || mode === 'mesh') && !discovery.configured) {
          add('rendezvous', 'warn', '跨网段模式未配置会合服务，NAT 后端无法自动交换 ticket',
            '配置 rendezvousBackend=http|git 及对应参数')
        }
        add('daemon', daemon.started ? 'ok' : 'error',
          daemon.started ? 'daemon 已启动' : 'daemon 未启动', '检查 peerId/listenPort 后重载插件')
        const peers = daemon.peers()
        add('peers', peers.length ? 'ok' : 'warn',
          peers.length ? `已连接 ${peers.length} 个 peer` : '暂无已连接 peer（对端可能未启动或白名单不匹配）')
        add('audit', audit.enabled ? 'ok' : 'warn',
          audit.enabled ? '安全审计已落盘' : '审计未落盘（auditLogDir 留空）',
          audit.enabled ? undefined : '配置 auditLogDir')
        // 0.0.28：把派活会话硬守卫降级事实暴露到诊断面，避免只在审计文件里可查。
        const guardDegraded = audit.read({ limit: 50, event: 'fed-guard-degraded' })
        const degradedCount = Math.max(guardDegradedCount, guardDegraded.length)
        const probe = guardState.probe || kernelGuardProbe
        const probeText = `内核探测 restrict=${probe.restrict ? '有' : '无'} / guard=${probe.guard ? '有' : '无'}（宿主沙箱，仅供诊断；执行期以 agent.ctx.tools 为准）`
        if (guardState.degraded === true || degradedCount > 0) {
          const reason = guardState.reason || 'tools.restrict and tools.guard unavailable'
          const diagDetails = Array.isArray(guardState.diagnostics) ? guardState.diagnostics : []
          const diagText = diagDetails.length ? `；异常：${diagDetails.join('；')}` : ''
          add('dispatchGuard', 'warn',
            `派活会话硬守卫缺席（${degradedCount} 次；${reason}${diagText}；${probeText}），${allowGuardDegradation ? '已降级为仅 prompt 约束' : '已 fail-closed'}`,
            allowGuardDegradation
              ? '已开启 allowGuardDegradation，仅受 prompt 约束'
              : '升级 DSH 内核以恢复硬守卫，或在设置面板开启 allowGuardDegradation（降低强制力）')
        } else if (guardState.installed === true) {
          add('dispatchGuard', 'ok',
            `派活会话硬守卫已安装（${guardState.reason || 'tools.restrict'}；${probeText}）`)
        } else {
          add('dispatchGuard', allowGuardDegradation ? 'warn' : 'ok',
            allowGuardDegradation
              ? `allowGuardDegradation=true：硬守卫缺席时降级为仅 prompt 约束（${probeText}）`
              : `派活会话硬守卫由执行期 agent.ctx.tools 强制（${probeText}；首次派活实测失败即撤回 dispatch-guard-v1 并 fail-closed）`)
        }
        add('defaultModel', 'ok',
          `默认 provider=${runtimeModel.provider || '(宿主)'} model=${runtimeModel.model || '(宿主默认)'} effort=${runtimeModel.reasoningEffort || '(宿主)'}`)
        add('fileTransfer', fileTransfer.enabled ? 'ok' : 'warn',
          fileTransfer.enabled
            ? `接收目录已配置，单文件上限 ${Math.round(fileTransfer.maxFileBytes / 1024 / 1024)}MB`
            : 'fileTransferDir 为空，跨主机文件传输不可用',
          fileTransfer.enabled ? undefined : '配置 fileTransferDir（如 federation-files）')
        const errors = checks.filter(c => c.level === 'error').length
        const warnings = checks.filter(c => c.level === 'warn').length
        json(res, 200, {
          healthy: errors === 0, errors, warnings, checks,
          summary: { peerId, mode, peers: peers.length, pending: daemon.pending.size, queued: daemon.queuedInvokes.size },
        })
      },
    })

    // 默认模型：读当前值；POST 可在不重载插件的情况下调整（单次派活仍可用 params 覆盖）。
    const offModel = ctx.webServer.register({
      kind: 'exact', path: '/federation/model',
      handler: async (req, res) => {
        if (req.method === 'POST') {
          try {
            const body = await readBody(req)
            for (const key of ['provider', 'model', 'reasoningEffort']) {
              if (typeof body[key] === 'string') {
                // 只接受模型标识安全字符（L9）：拒绝换行/控制串，防止注入下游 agent API。
                const val = body[key].trim().slice(0, 64)
                if (val && /^[A-Za-z0-9._:\/-]+$/.test(val)) runtimeModel[key] = val
              }
            }
          } catch { json(res, 400, { ok: false, code: 'invalid-params' }); return }
        }
        json(res, 200, {
          ok: true,
          provider: runtimeModel.provider || 'deepseek-official',
          model: runtimeModel.model || null,
          reasoningEffort: runtimeModel.reasoningEffort || null,
          modelChain,
          note: '单次派活可用 params.model/provider/reasoningEffort 覆盖；modelChain 来自设置面板，按序回退',
        })
      },
    })

    // 跨主机文件传输：本机路径（或 base64 小内容）→ 对端；另给接收目录的读/删/取消。
    // S1 路径白名单 isFileSendAllowed 见外层（与会话工具 federation_file 共用）。
    const offFileSend = ctx.webServer.register({
      kind: 'exact', path: '/federation/file/send',
      handler: async (req, res) => {
        try {
          const body = await readBody(req)
          const target = typeof body.target === 'string' ? body.target : ''
          let name = typeof body.name === 'string' ? body.name : ''
          let content
          if (typeof body.path === 'string' && body.path.trim()) {
            const p = path.resolve(body.path)
            if (!isFileSendAllowed(p)) { json(res, 400, { ok: false, code: 'invalid-params' }); return }
            content = await fsReadFile(p)
            if (!name) name = path.basename(p)
          } else if (typeof body.content === 'string') {
            content = Buffer.from(body.content, 'base64')
          }
          if (!Buffer.isBuffer(content)) { json(res, 400, { ok: false, code: 'invalid-params' }); return }
          if (content.length > fileTransfer.maxFileBytes) {
            json(res, 400, { ok: false, code: 'payload-too-large' }); return
          }
          const result = await fileTransfer.send({ target, name, content, mime: body.mime })
          json(res, result.ok ? 200 : 400, result)
        } catch (err) {
          const code = err?.message === 'payload-too-large' ? 'payload-too-large' : 'invalid-params'
          json(res, 400, { ok: false, code })
        }
      },
    })
    const offFileList = ctx.webServer.register({
      kind: 'exact', path: '/federation/file/list',
      handler: async (_req, res) => json(res, 200, {
        available: fileTransfer.enabled,
        files: await fileTransfer.list(),
        stats: fileTransfer.stats(),
      }),
    })
    const offFileDownload = ctx.webServer.register({
      kind: 'exact', path: '/federation/file/download',
      handler: async (req, res) => {
        const name = new URL(req.url ?? '/', 'http://localhost').searchParams.get('name') ?? ''
        const content = await fileTransfer.read(name)
        if (!content) { json(res, 404, { ok: false, code: 'not-found' }); return }
        const safe = path.basename(name)
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(safe)}`,
          'Content-Length': content.length,
          'Cache-Control': 'no-store',
        })
        res.end(content)
      },
    })
    const offFileCancel = ctx.webServer.register({
      kind: 'exact', path: '/federation/file/cancel',
      handler: async (req, res) => {
        try {
          const body = await readBody(req)
          const ok = typeof body.transferId === 'string' && fileTransfer.cancel(body.transferId)
          json(res, ok ? 200 : 404, { ok, ...(ok ? {} : { code: 'not-found' }) })
        } catch { json(res, 400, { ok: false, code: 'invalid-params' }) }
      },
    })
    const offFileRemove = ctx.webServer.register({
      kind: 'exact', path: '/federation/file/remove',
      handler: async (req, res) => {
        try {
          const body = await readBody(req)
          const ok = typeof body.name === 'string' && await fileTransfer.remove(body.name)
          json(res, ok ? 200 : 404, { ok, ...(ok ? {} : { code: 'not-found' }) })
        } catch { json(res, 400, { ok: false, code: 'invalid-params' }) }
      },
    })

    return () => {
      offPeers(); offTeam(); offTasks(); offInvoke(); offCancel(); offHistory(); offStatus(); offBatch(); offStream(); offHealth()
      offAudit(); offDiagnostics(); offModel()
      offFileSend(); offFileList(); offFileDownload(); offFileCancel(); offFileRemove()
      offIroh(); offRoom(); offRoomSend(); offRoomMessages(); offRoomRooms()
    }
  }, 'federation.rest')

  ctx.logger?.info?.(`[federation] daemon ready: ${peerId} (${mode}${fullMesh ? ':mesh(全互联)' : (mode === 'iroh' ? `:${irohRole}` : '')})`)
}
