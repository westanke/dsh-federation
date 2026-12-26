/**
 * 纯 JS 移植，运行时逻辑与源一致。
 * 来源文件：/media/wangke/OFFICE/workspace/dsh-remote-bridge/src/host/federation-daemon.ts
 * 移植日期：2026-12-19
 *
 * 联邦 daemon 核心状态机（federation-v1，2026-12-19）。
 *
 * ## 这一层做什么
 *
 * 实现 FederationRuntime，把桥的联邦帧翻译成跨实例协议（NDJSON over 传输层）：
 * - peers()：本机已配对、当前可见的 peer（来自传输层 + hello 握手）；
 * - roomSend()：往房间广播，房间归属由本地成员表执法；
 * - invoke()：点对点派活，流式事件经 emit 回传给发起连接的手机客户端。
 *
 * 真正的字节传输在 FederationTransport（iroh-serve 隧道 / loopback 测试替身），
 * 本文件传输无关。身份永远是 peerId，不依赖 IP。
 *
 * ## 派活语义（用户 2026-12-19 定的方向）
 *
 * 「双向消息 / 上下文互通」优先：房间广播做实；invoke 先做**转发 + 回显闭环**
 * —— 本端把派活转成对端可执行的请求，对端执行器（InvokeExecutor）默认回显
 * 任务载荷，流式回传 chunk/progress + done。接真实 agent 执行是下一步，骨架不伪造。
 *
 * ## 安全（对齐桥 §4 与 SECURITY.md 联邦断言）
 *
 * - 收到的信封 `from` 一律用传输层给的真实来源覆盖，不信帧内自报；
 * - 版本不符 / 畸形帧由 decodeFedEnvelope 静默丢弃；
 * - callId 去重（在途 + 完成缓存）与桥侧一致，重放不重复执行；
 * - 房间消息只投递给本机订阅者（由桥推给手机），不回显给发送方以外的房间。
 */
import { decodeFedEnvelope, encodeFedEnvelope } from './transport.js'
import { createHash, randomUUID } from 'node:crypto'
import { IdempotencyStore } from './idempotency.js'
import { capabilitySupported, ADVERTISED_CAPABILITIES } from './capabilities.js'
import { decide, applyApproval, normalizeMode } from './permission.js'
import { createTargetQueue } from './target-queue.js'

/**
 * via 链最大跳数（M8）：旧版用 slice(0,16)/slice(-16) 截断，链首 origin 会被挤出，
 * 导致「A→B→…→第17节点→A」的回环漏检。这里保留全链去重语义，超长直接拒绝而非截断。
 */
const MAX_VIA_HOPS = 64

/**
 * 安全加固：入站幂等键按来源 peer 命名空间隔离。
 * 旧实现直接用 idempotencyKey || callId，任意已认证 peer 可用他人键重放结果/抢占执行权。
 * SHA-256 摘要（64 hex）满足 IdempotencyStore.KEY_RE，且不带分隔符、不泄露 peerId。
 */
const scopedIdempotencyKey = (from, raw) => {
  const clean = String(raw || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 128)
  if (!clean) return ''
  return createHash('sha256').update(`${String(from || '')}\u0000${clean}`).digest('hex')
}

/** 安全加固：hello 自报画像/名称收敛为安全单行文本，防注入 system prompt（M6）。 */
const sanitizeHelloText = (value, max = 64) => {
  if (typeof value !== 'string') return ''
  return value.replace(/[^\w.\-一-龥 ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

/** 内部异常脱敏摘要：剥离宿主绝对路径与长随机串，绝不进回执泄露路径（与 executor 同口径）。 */
const errorDetail = err => {
  let text = ''
  try { text = err && typeof err.message === 'string' ? err.message : String(err ?? '') }
  catch { return 'unknown-error' }
  text = text
    .replace(/[A-Za-z]:\\[^\s"'`,;)]+/g, '<path>')
    .replace(/(^|[\s"'`,;:=([{])\/[^\s"'`,;)}\]]+/g, '$1<path>')
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, '<redacted>')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return 'unknown-error'
  return text.length > 120 ? `${text.slice(0, 120)}…` : text
}

const sanitizeHelloEnv = env => {
  if (!env || typeof env !== 'object' || Array.isArray(env)) return undefined
  const out = {}
  for (const key of ['os', 'arch', 'language', 'runtime', 'dshVersion', 'pluginVersion',
    'permissionMode', 'tools', 'fedDeniedTools']) {
    const v = env[key]
    if (Array.isArray(v)) {
      out[key] = v.map(x => sanitizeHelloText(x, 48)).filter(Boolean).slice(0, 32)
    } else if (typeof v === 'string' || typeof v === 'number') {
      const clean = sanitizeHelloText(String(v), 64)
      if (clean) out[key] = clean
    }
  }
  return out
}

/** @typedef {import('./types.js').FedInvokeRequest} FedInvokeRequest */
/** @typedef {import('./types.js').FedInvokeEvent} FedInvokeEvent */
/** @typedef {import('./types.js').FedInvokeResult} FedInvokeResult */
/** @typedef {import('./types.js').FedFailureCode} FedFailureCode */
/** @typedef {import('./types.js').FedPeer} FedPeer */
/** @typedef {import('./types.js').FedRoomMessage} FedRoomMessage */
/** @typedef {import('./types.js').FedRoomSendRequest} FedRoomSendRequest */
/** @typedef {import('./types.js').FederationRuntime} FederationRuntime */
/** @typedef {import('./types.js').InvokeExecutor} InvokeExecutor */
/** @typedef {import('./transport.js').FedEnvelope} FedEnvelope */
/** @typedef {import('./transport.js').FederationTransport} FederationTransport */

/**
 * @typedef {Object} PendingInvoke
 * @property {string} target
 * @property {(event: FedInvokeEvent) => void} emit
 * @property {(result: FedInvokeResult) => void} resolve
 */

/**
 * @typedef {Object} FederationDaemonOptions
 * @property {FedPeer} identity 本机身份（id = EndpointId 派生）。
 * @property {FederationTransport} transport 传输层（loopback 自测或 iroh-serve 隧道）。
 * @property {InvokeExecutor} [executor] 收到对端派活时的执行器；缺省 echoExecutor（回显，不接真实 agent）。
 * @property {(peerId: string) => boolean} [isPeerAllowed] 派活是否允许发给该 target（缺省放行；收紧时注入）。
 * @property {import('./file-transfer.js').FileTransferService} [fileTransfer] 文件传输服务；file-* 帧转交它处理。
 * @property {boolean} [fileAuthRequired] file-offer 是否走高危权限门禁（S2）；缺省 true，显式 false 关闭。
 * @property {string} [idempotencyDir] 幂等结算落盘目录；缺省 var/federation-idem，显式 'none' 禁用。
 * @property {(info: {callId: string, target: string, request: object, result: object, reason: string}) => void} [onSettled] 在途结算钩子（写结果表/历史）。
 * @property {(info: {callId: string, target: string, request: object, result: object}) => void} [onLateResult] 迟到结算回填钩子。
 * @property {number} [targetQueueMaxPerTarget] 每 target 队列深度上限，缺省 8。
 * @property {number} [targetQueueMaxTargets] 队列目标数上限，缺省 128。
 * @property {number} [lateWatcherTtlMs] 迟到回执跟踪有效期，缺省 30 分钟。
 */

/** 在途入站派活：callId → AbortController（收到 invoke-cancel 时中止）。 */
/** @typedef {Map<string, AbortController>} RunningInbound */

/** 默认执行器：把 params.prompt 分块回显，证明端到端流式闭环，不接真实 agent。 */
export const echoExecutor = {
  async run(request, emit) {
    if (request.capability !== 'echo') return { ok: false, code: 'capability-forbidden' }
    const prompt = typeof request.params?.prompt === 'string' ? request.params.prompt : ''
    const chunks = prompt.length > 0 ? prompt.match(/.{1,16}/gu) ?? [] : ['(empty)']
    for (const text of chunks) emit({ kind: 'chunk', callId: request.callId, text })
    return { ok: true, result: { echo: prompt, chunks: chunks.length } }
  },
}

/**
 * 把 daemon 登记到运行时 setRuntime 的可选辅助函数，返回取消登记的函数供 ctx.effect 清理。
 *
 * 当前 dsh-federation 插件的 apply() 直接构造并 start daemon（见 index.js），不经过本函数；
 * 保留它只为兼容从 dsh-remote-bridge 移植过来的调用方。
 */
export function attachFederationDaemon(setRuntime, daemon) {
  setRuntime(daemon)
  return () => setRuntime(undefined)
}

/** 一次 room 广播的序号（对端按 (peerId, sequence) 去重）。 */
/** 回执绝对时间字段：幂等重放同样带，不让失败只剩「多少秒」。 */
const TIME_FIELDS = ['startedAt', 'startedAtText', 'endedAt', 'endedAtText', 'durationMs']
const timeFieldsOf = record => {
  const out = {}
  for (const field of TIME_FIELDS) {
    if (record?.[field] !== undefined) out[field] = record[field]
  }
  return out
}
/** 失败结算的额外字段（0.0.27）：严格验收缺失字段与重载中断标记随重放透传。 */
const failureFieldsOf = record => {
  const out = timeFieldsOf(record)
  if (Array.isArray(record?.missing)) out.missing = record.missing
  if (record?.acceptance && typeof record.acceptance === 'object') out.acceptance = record.acceptance
  if (record?.reloadInterrupted === true) out.reloadInterrupted = true
  return out
}

export class FederationDaemon {
  constructor(options) {
    this.identity = options.identity
    this.transport = options.transport
    this.executor = options.executor ?? echoExecutor
    this.logger = options.logger ?? (() => {})
    this.isPeerAllowed = options.isPeerAllowed ?? (() => true)
    /** 已知 peer：id → 最近一次 hello 的 FedPeer。 */
    this.peerTable = new Map()
    /** 在途派活：callId → 等待中的请求（收到 done 时兑现）。 */
    this.pending = new Map()
    /** 在途入站派活：callId → AbortController（recipient 侧取消）。 */
    this.runningInbound = new Map()
    /** 会话进度旁路表：callId → {direction, peer, capability, startedAt, lastText}。
     *  只服务于 invoke-status 查询，不改变 pending/runningInbound 的既有语义与 value 形状。 */
    this.taskProgress = new Map()
    /** 迟到结算回填：超时后保留 callId → {target, request, ts}，收到 invoke-done 自动回填。 */
    this.lateWatchers = new Map()
    /** 按 callId 缓存本机已结算结果（供 invoke-reconcile 查询），有界。 */
    this.settledByCallId = new Map()
    /** callId → 归属 peer（入站 = from；出站 = target），用于 reconcile/status/cancel 归属校验。 */
    this.settledOwnerByCallId = new Map()
    /** 入站 callId → idempotencyKey，插件重载中断时用于落幂等结算。 */
    this.inboundKeys = new Map()
    this.lateWatcherTtlMs = Number(options.lateWatcherTtlMs) || 30 * 60 * 1000
    this.maxLateWatchers = Number(options.lateWatcherMax) || 500
    /** 主动核对请求：requestId → {resolve, timer}。 */
    this.reconcileRequests = new Map()
    /** 跨节点结果索引查询：requestId → {resolve, timer}。 */
    this.resultQueries = new Map()
    /** 每 target 有界串行队列（0.0.27）：出站按 target、入站按本机身份单键串行。 */
    this.targetQueue = createTargetQueue(
      Number(options.targetQueueMaxPerTarget) || 8,
      Number(options.targetQueueMaxTargets) || 128,
    )
    /** 结算钩子：在途与迟到结算回填结果表/历史，拦截「活干完回执丢」。 */
    this.onSettled = options.onSettled
    this.onLateResult = options.onLateResult
    /** 在途状态查询：requestId → {resolve, timer}；收到 invoke-status-resp 时兑现。 */
    this.statusRequests = new Map()
    /** 运行期续时确认：requestId → {resolve, timer, callId, target, extendMs}。 */
    this.extendRequests = new Map()
    /** 幂等 inflight 等待者：key → wake[]；重复请求挂起等首次结算后重放，切断重试饥饿环。 */
    this.inflightWaiters = new Map()
    /** 离线排队：callId → {target, request, emit, resolve, timer, queuedAt}。 */
    this.queuedInvokes = new Map()
    this.queueOffline = options.queueOffline === true
    /** 按 peer 授权能力：{peerId: ['agent', ...]}；未列出的 peer 不限制（向后兼容）。 */
    this.peerCapabilities = (options.peerCapabilities && typeof options.peerCapabilities === 'object')
      ? options.peerCapabilities : {}
    /** 可选安全审计（AuditLog）；留空则只记日志不落盘。 */
    this.audit = options.audit
    /** 跨主机文件传输：file-* 帧由它消费，daemon 不碰字节细节。 */
    this.fileTransfer = options.fileTransfer
    /** 幂等键存储：daemon 自身默认纯内存，持久化目录由宿主装配层（index.js）注入，
     *  避免直接构造 daemon 的测试共用磁盘导致 callId 跨用例重放污染。 */
    const idemDir = options.idempotencyDir === 'none' ? ''
      : (options.idempotencyDir || '')
    this.idem = new IdempotencyStore({
      dir: idemDir,
      maxLines: Number(options.idempotencyMaxLines) || Number(options.seenInboundMax) || 1000,
      ttlMs: Number(options.idempotencyTtlMs) || Number(options.seenInboundTtlMs) || 10 * 60 * 1000,
      logger: options.logger,
    })
    /** 版本化能力位：hello 上报 agent-v1/file-v1/room-v1/echo-v1（只增不撤）。
     *  装配层可按内核守卫探测结果传入子集/全集（如 dispatch-guard-v1）。 */
    this.advertisedCapabilities = Array.isArray(options.advertisedCapabilities)
      ? options.advertisedCapabilities.slice() : ADVERTISED_CAPABILITIES
    /** 缓存当前 hello 帧，动态更新能力位后心跳也发新帧。 */
    this.helloFrame = null
    /** 运行时权限：默认 default（高危需审批+超时拒绝）；peerPermissions 派生高危授权。 */
    this.permissionMode = normalizeMode(options.permissionMode)
    this.peerPermissions = (options.peerPermissions && typeof options.peerPermissions === 'object')
      ? options.peerPermissions : {}
    this.approvalTimeoutMs = Number(options.approvalTimeoutMs) || 30000
    /** 文件传输高危门禁开关（S2）：默认开启，file-offer 必须过 decide()；显式 false 才关闭。 */
    this.fileAuthRequired = options.fileAuthRequired !== false
    /** 房间消息订阅者（桥把消息推给手机客户端）。 */
    this.roomListeners = new Set()
    this.roomSequence = 0
    this.started = false
    /** invoke 端到端超时：对端崩溃/丢 done 帧时不能让 pending 永久悬挂。 */
    this.invokeTimeoutMs = Number(options.invokeTimeoutMs) || 90000
    /** invoke-status 查询超时：对端旧版不认该帧时不能永久悬挂。 */
    this.statusTimeoutMs = Number(options.statusTimeoutMs) || 10000
    /** peer 存活：lastSeen 时间戳 + 心跳，用于过滤掉已离线但传输层尚未清理的 peer。 */
    this.peerLastSeen = new Map()
    this.peerTtlMs = Number(options.peerTtlMs) || 90000
    this.heartbeatMs = Number(options.heartbeatMs) || 30000
    this.heartbeatTimer = undefined
  }

  /** 构造当前 hello 帧（能力位可能随内核守卫探测动态变化）。 */
  buildHello() {
    return {
      v: 1, t: 'hello', from: this.identity.id,
      name: this.identity.name, capabilities: this.advertisedCapabilities,
      ...(this.identity.env && typeof this.identity.env === 'object' ? { env: this.identity.env } : {}),
    }
  }

  /** 动态更新宣告能力位并立即重播 hello；心跳随之后续发送新帧。 */
  updateAdvertisedCapabilities(caps) {
    if (!Array.isArray(caps)) return false
    const next = caps.slice()
    if (next.length === this.advertisedCapabilities.length
      && next.every((c, i) => c === this.advertisedCapabilities[i])) return false
    this.advertisedCapabilities = next
    this.helloFrame = this.buildHello()
    if (this.started && this.identity?.capabilities) this.identity.capabilities = next
    if (this.started) void this.transport.broadcast(this.helloFrame).catch(() => {})
    return true
  }

  /** 启动：挂传输层，向所有可见 peer 发 hello（身份广播）。 */
  async start() {
    if (this.started) return
    await this.transport.start((from, envelope) => {
      void this.onEnvelope(from, envelope).catch(err => {
        // R10：只记脱敏错误类别，不把异常文本（可能含宿主路径/凭据）写进审计或日志。
        this.audit?.record('frame-invalid', { reason: 'handler-error' })
        this.logger?.('[federation] 处理帧失败: handler-error')
      })
    })
    this.started = true
    this.helloFrame = this.buildHello()
    await this.transport.broadcast(this.helloFrame)
    // 心跳：定期广播 hello，既维持对端 lastSeen，也让 peers() 能剔除离线节点。
    this.heartbeatTimer = setInterval(() => {
      void this.transport.broadcast(this.helloFrame || this.buildHello()).catch(() => {})
      // 心跳里顺便探测 peer 存活：超时未刷新的 peer 通知传输层（如 iroh 自动重连）。
      const now = Date.now()
      for (const [id, last] of this.peerLastSeen) {
        if (now - last > this.peerTtlMs) {
          this.peerLastSeen.delete(id)
          this.peerTable.delete(id)
          this.transport.onPeerLost?.(id)
        }
      }
    }, this.heartbeatMs)
    this.heartbeatTimer.unref?.()
  }

  /** FederationRuntime.peers()：传输层在线 + hello 握手过 + 心跳未超时。 */
  peers() {
    const online = new Set(this.transport.knownPeers())
    const now = Date.now()
    return [...this.peerTable.values()].filter(peer =>
      online.has(peer.id) && (now - (this.peerLastSeen.get(peer.id) ?? 0)) <= this.peerTtlMs)
  }

  /** 能力级 ACL：未配置的 peer 不限制；显式给定数组则只放行列出的能力。 */
  isCapabilityAllowed(peerId, capability) {
    const list = this.peerCapabilities[peerId]
    if (list === undefined) return true
    return Array.isArray(list) && capabilitySupported(list, capability)
  }

  /** 订阅对端发来的房间消息；返回取消函数。 */
  subscribeRoom(listener) {
    this.roomListeners.add(listener)
    return () => { this.roomListeners.delete(listener) }
  }

  /** FederationRuntime.roomSend()：广播房间消息；target 给定时只发该 peer。 */
  async roomSend(request) {
    const peers = this.transport.knownPeers()
    if (request.target !== undefined) {
      if (!peers.includes(request.target) || !this.isPeerAllowed(request.target)) {
        return { ok: false, code: 'peer-not-found' }
      }
    }
    const message = {
      roomId: request.roomId,
      peerId: this.identity.id,
      text: request.text,
      sequence: ++this.roomSequence,
      time: Date.now(),
    }
    const envelope = {
      v: 1, t: 'room', from: this.identity.id,
      roomId: message.roomId, text: message.text,
      ...(request.target === undefined ? {} : { target: request.target }),
      sequence: message.sequence, time: message.time,
    }
    if (request.target === undefined) await this.transport.broadcast(envelope)
    else await this.transport.send(request.target, envelope)
    return { ok: true, message }
  }

  /** FederationRuntime.invoke()：派活给 target，收流式事件与结束结果。 */
  async invoke(request, emit) {
    const callId = request.callId || `daemon-${randomUUID()}`
    if (!this.isPeerAllowed(request.target)) {
      this.audit?.record('invoke-denied-peer', { peer: request.target, callId })
      return { ok: false, code: 'capability-forbidden' }
    }
    if (!this.isCapabilityAllowed(request.target, request.capability)) {
      this.audit?.record('invoke-denied-capability', {
        peer: request.target, callId, reason: request.capability,
      })
      return { ok: false, code: 'capability-forbidden' }
    }
    // 版本化能力位：对端 hello 宣告的 capabilities 不含所派能力/版本则拒绝（peerCaps 缺失时放行，兼容未 hello 完的老 peer）。
    const peerCaps = this.peerTable.get(request.target)?.capabilities
    if (Array.isArray(peerCaps) && !capabilitySupported(peerCaps, request.capability)) {
      this.audit?.record('invoke-denied-capability', {
        peer: request.target, callId, reason: `unsupported:${request.capability}`,
      })
      return { ok: false, code: 'capability-forbidden' }
    }
    if (this.pending.has(callId) || this.queuedInvokes.has(callId)) {
      return { ok: false, code: 'runtime-error' }
    }
    if (!this.transport.knownPeers().includes(request.target)) {
      if (this.queueOffline) return this.queueInvoke(request, emit, callId)
      return { ok: false, code: 'peer-not-found' }
    }
    // 0.0.27 串行队列下移 daemon 出站：工具层、REST /invoke、/invoke/batch、/invoke/stream、
    // @成员快捷派活统一经此，避免并发 dispose 在途会话。
    return this.targetQueue.run(request.target, () =>
      new Promise(resolve => this.dispatch(request, emit, resolve, callId)))
  }

  /** 超时后保留跟踪，收到迟到 invoke-done 时自动回填结果表/历史。 */
  #trackLate(callId, request) {
    const now = Date.now()
    for (const [id, rec] of this.lateWatchers) {
      if (now - rec.ts > this.lateWatcherTtlMs) this.lateWatchers.delete(id)
    }
    if (this.lateWatchers.size >= this.maxLateWatchers) {
      this.lateWatchers.delete(this.lateWatchers.keys().next().value)
    }
    this.lateWatchers.set(callId, { target: request.target, request, ts: now })
  }

  /** 按 callId 缓存已结算结果，供 invoke-reconcile 主动核对；owner 用于归属隔离。 */
  #rememberSettled(callId, result, owner) {
    this.settledByCallId.set(callId, result)
    this.settledOwnerByCallId.set(callId, owner || '')
    if (this.settledByCallId.size > this.maxLateWatchers) {
      const oldest = this.settledByCallId.keys().next().value
      this.settledByCallId.delete(oldest)
      this.settledOwnerByCallId.delete(oldest)
    }
  }

  /** 真正建 pending 并发出 invoke 帧；send 失败也兑现 promise（修掉原有悬挂）。 */
  dispatch(request, emit, resolve, callId) {
    let done = false
    const finish = value => {
      if (done) return
      done = true
      const entry = this.pending.get(callId)
      if (entry?.timer) clearTimeout(entry.timer)
      this.pending.delete(callId)
      this.taskProgress.delete(callId)
      this.#rememberSettled(callId, value, request.target)
      try {
        this.onSettled?.({
          callId, target: request.target, request, result: value,
          reason: value?.code === 'timeout' ? 'timeout' : 'settled',
        })
      } catch { /* 钩子容错，不影响主流程 */ }
      resolve(value)
    }
    // 单次超时覆盖 + 可重置 deadline：本地等待与对端执行器共用同一初始时限。
    const timeoutMs = this.#clampTimeoutMs(request.timeoutMs, this.invokeTimeoutMs)
    const startedAt = Date.now()
    const deadline = { ms: startedAt + timeoutMs, extended: 0 }
    this.pending.set(callId, {
      target: request.target, emit, resolve: finish, request,
      deadline, timer: undefined, startedAt,
    })
    this.taskProgress.set(callId, {
      direction: 'outbound', peer: request.target, capability: request.capability,
      startedAt, lastText: '', lastEventAt: startedAt, chunkCount: 0,
      timeoutMs, deadlineMs: deadline.ms, extendedCount: 0, owner: request.target,
    })
    this.#armDispatchTimer(callId)
    const envelope = {
      v: 1, t: 'invoke', from: this.identity.id,
      callId, capability: request.capability,
      ...(request.idempotencyKey ? { idempotencyKey: request.idempotencyKey } : {}),
      ...(timeoutMs !== this.invokeTimeoutMs ? { timeoutMs } : {}),
      ...(Array.isArray(request.via) ? {
        via: request.via.filter(v => typeof v === 'string' && v && v.length <= 128).slice(0, MAX_VIA_HOPS),
      } : {}),
      ...(request.params === undefined ? {} : { params: request.params }),
    }
    void this.transport.send(request.target, envelope).catch(() => {
      finish({ ok: false, code: 'runtime-error', detail: 'transport-send-failed' })
    })
  }

  /** 目标离线时入队；上线 hello 后 flush，超时前保持 promise 挂起（语义与在途一致）。 */
  queueInvoke(request, emit, callId) {
    return new Promise(resolve => {
    this.taskProgress.set(callId, {
      direction: 'outbound', peer: request.target, capability: request.capability,
      startedAt: Date.now(), lastText: '', queued: true, owner: request.target,
    })
      const timer = setTimeout(() => {
        this.queuedInvokes.delete(callId)
        this.taskProgress.delete(callId)
        this.#trackLate(callId, request)
        this.audit?.record('invoke-timeout', { peer: request.target, callId, reason: 'offline-queue' })
        resolve({
          ok: false, code: 'timeout', queued: true,
          // 回落可解释：直连发送失败（对端离线）→ 退回离线队列，超时未 flush。
          transportFallback: { from: 'direct', to: 'offline-queue', reason: 'peer-offline' },
        })
      }, this.invokeTimeoutMs)
      this.queuedInvokes.set(callId, {
        target: request.target, request, emit,
        resolve: value => {
          clearTimeout(timer)
          this.taskProgress.delete(callId)
          // 上线 flush 后成功发出：结果带「曾回退到队列」的标记（固定码，无路径）。
          resolve(value && typeof value === 'object'
            ? { ...value, transportFallback: { from: 'direct', to: 'offline-queue', reason: 'peer-offline' } }
            : value)
        },
        timer, queuedAt: Date.now(),
      })
    })
  }

  /** 某个 peer 上线（hello）后，把属于它的排队派活全部发出去。 */
  flushQueued(peerId) {
    for (const [callId, item] of [...this.queuedInvokes]) {
      if (item.target !== peerId) continue
      this.queuedInvokes.delete(callId)
      clearTimeout(item.timer)
      if (this.pending.has(callId)) { item.resolve({ ok: false, code: 'runtime-error' }); continue }
      // 排队→在途：把进度条目的 queued 标记去掉，保持原 startedAt（含排队等待时长）。
      const progress = this.taskProgress.get(callId)
      if (progress) progress.queued = false
      void this.targetQueue.run(peerId, () =>
        new Promise(resolve => this.dispatch(item.request, item.emit, item.resolve, callId)))
    }
  }

  /**
   * 取消一次本机发起的在途派活：停止本地等待并通知对端停止回传/中止执行。
   * 返回 true 表示确实取消了一个在途调用；false 表示 callId 不存在或已结束。
   */
  cancel(callId) {
    const queued = this.queuedInvokes.get(callId)
    if (queued) {
      this.queuedInvokes.delete(callId)
      clearTimeout(queued.timer)
      this.taskProgress.delete(callId)
      this.audit?.record('invoke-cancelled', { peer: queued.target, callId, reason: 'queued' })
      const value = { ok: false, code: 'cancelled' }
      this.#rememberSettled(callId, value, queued.target)
      try { this.onSettled?.({ callId, target: queued.target, request: queued.request, result: value, reason: 'cancelled' }) } catch { /* 容错 */ }
      queued.resolve({ ok: false, code: 'cancelled' })
      return true
    }
    const pending = this.pending.get(callId)
    if (!pending) return false
    // 先移除再 resolve：避免 invoke-done 迟到时重复结算。
    this.pending.delete(callId)
    if (pending.timer) clearTimeout(pending.timer)
    this.taskProgress.delete(callId)
    this.audit?.record('invoke-cancelled', { peer: pending.target, callId, reason: 'inflight' })
    const value = { ok: false, code: 'cancelled' }
    this.#rememberSettled(callId, value, pending.target)
    try {
      this.onSettled?.({ callId, target: pending.target, request: pending.request, result: value, reason: 'cancelled' })
    } catch { /* 容错 */ }
    pending.resolve(value)
    void this.transport.send(pending.target, {
      v: 1, t: 'invoke-cancel', from: this.identity.id, callId,
    }).catch(() => {})
    return true
  }

  /**
   * 本机会话进度快照：从 taskProgress 旁路表汇总，不经过 agent 会话。
   * 给 callId 只返回该任务；否则返回全部在途。绝对时间 + 已运行时长，不含宿主路径。
   */
  statusSnapshot(callId, owner) {
    const now = Date.now()
    const rows = []
    for (const [id, p] of this.taskProgress) {
      if (callId && id !== callId) continue
      // 跨 peer 只回属于自己的在途快照，不泄露他人任务的进度/能力/耗时。
      if (owner && p.owner && p.owner !== owner) continue
      rows.push({
        callId: id,
        direction: p.direction,
        peer: p.peer,
        capability: p.capability,
        status: p.queued ? 'queued' : 'running',
        startedAt: new Date(p.startedAt).toISOString(),
        elapsedMs: now - p.startedAt,
        ...(p.lastText ? { lastText: p.lastText } : {}),
        ...(p.lastEventAt ? { lastEventAt: new Date(p.lastEventAt).toISOString() } : {}),
        ...(p.chunkCount ? { chunkCount: p.chunkCount } : {}),
        ...(p.timeoutMs ? { timeoutMs: p.timeoutMs } : {}),
        ...(p.deadlineMs ? {
          deadlineMs: new Date(p.deadlineMs).toISOString(),
          remainingMs: Math.max(0, p.deadlineMs - now),
        } : {}),
        ...(p.extendedCount ? { extendedCount: p.extendedCount } : {}),
      })
    }
    return rows
  }

  /** 单次超时/续时统一夹紧：1000–3600000ms，非法值回落 fallback。 */
  #clampTimeoutMs(value, fallback) {
    const n = Number(value)
    return Number.isFinite(n) && n >= 1000 && n <= 3600000 ? Math.trunc(n) : fallback
  }

  /** 按可重置 deadline 重新武装本端 pending 定时器（续时后不必重建 promise）。 */
  #armDispatchTimer(callId) {
    const entry = this.pending.get(callId)
    if (!entry?.deadline) return
    if (entry.timer) clearTimeout(entry.timer)
    const remaining = Math.max(50, entry.deadline.ms - Date.now())
    entry.timer = setTimeout(() => {
      const cur = this.pending.get(callId)
      if (!cur || cur.timer !== entry.timer) return
      this.audit?.record('invoke-timeout', { peer: cur.target, callId, reason: 'inflight' })
      this.#trackLate(callId, cur.request)
      cur.resolve({ ok: false, code: 'timeout' })
    }, remaining)
    entry.timer.unref?.()
  }

  /** 对端确认续时后，同步顺延本端 deadline 与定时器。 */
  #applyLocalExtension(callId, extendMs) {
    const entry = this.pending.get(callId)
    if (!entry?.deadline) return null
    const maxDeadline = entry.startedAt + 30 * 60 * 1000
    if (entry.deadline.extended >= 5 || entry.deadline.ms >= maxDeadline) return null
    entry.deadline.ms = Math.min(Math.max(entry.deadline.ms, Date.now()) + extendMs, maxDeadline)
    entry.deadline.extended += 1
    const progress = this.taskProgress.get(callId)
    if (progress) {
      progress.deadlineMs = entry.deadline.ms
      progress.extendedCount = entry.deadline.extended
    }
    this.#armDispatchTimer(callId)
    return { deadlineMs: entry.deadline.ms, extendedCount: entry.deadline.extended }
  }

  /** 运行期续时：发 invoke-extend 帧，对端确认后本端才顺延，避免单端误判。 */
  async queryExtend(target, callId, extendMs) {
    const amount = this.#clampTimeoutMs(extendMs, 0)
    if (!amount || !callId || !target) return { ok: false, code: 'invalid-params' }
    const requestId = `ext-${randomUUID()}`
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.extendRequests.delete(requestId)
        resolve({ ok: false, code: 'timeout' })
      }, this.statusTimeoutMs)
      timer.unref?.()
      this.extendRequests.set(requestId, { resolve, timer, callId, target, extendMs: amount })
      void this.transport.send(target, {
        v: 1, t: 'invoke-extend', from: this.identity.id,
        requestId, callId, extendMs: amount,
      }).catch(() => {
        clearTimeout(timer)
        this.extendRequests.delete(requestId)
        resolve({ ok: false, code: 'runtime-error' })
      })
    })
  }

  /**
   * 主动查询对端会话进度：发 invoke-status 帧，对端 daemon 直接答（绕开 agent 会话）。
   * 旧版对端不认该帧 → 超时降级为固定码；peer 不在线 → peer-not-found。不抛异常、不回显路径。
   */
  queryStatus(target, callId, timeoutMs) {
    if (!this.transport.knownPeers().includes(target)) {
      return Promise.resolve({ ok: false, code: 'peer-not-found', tasks: [] })
    }
    const requestId = `status-${randomUUID()}`
    const limit = Number(timeoutMs) || this.statusTimeoutMs
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.statusRequests.delete(requestId)
        this.audit?.record('invoke-status-timeout', { peer: target, requestId })
        resolve({ ok: false, code: 'timeout', tasks: [] })
      }, limit)
      timer.unref?.()
      this.statusRequests.set(requestId, { resolve, timer })
      void this.transport.send(target, {
        v: 1, t: 'invoke-status', from: this.identity.id, requestId,
        ...(callId ? { callId } : {}),
      }).catch(() => {
        clearTimeout(timer)
        this.statusRequests.delete(requestId)
        resolve({ ok: false, code: 'runtime-error', tasks: [] })
      })
    })
  }

  /**
   * 主动向对端核对一次超时/断链派活的最终结算（0.0.27）。
   * 不重派、不烧 token：对端从幂等表 / 已结算缓存回答，用于回填迟到结果。
   */
  queryReconcile(target, { callId, idempotencyKey } = {}, timeoutMs) {
    if (!this.transport.knownPeers().includes(target)) {
      return Promise.resolve({ ok: false, code: 'peer-not-found' })
    }
    const requestId = `reconcile-${randomUUID()}`
    const limit = Number(timeoutMs) || this.statusTimeoutMs
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.reconcileRequests.delete(requestId)
        this.audit?.record('invoke-reconcile-timeout', { peer: target, callId })
        resolve({ ok: false, code: 'timeout' })
      }, limit)
      timer.unref?.()
      this.reconcileRequests.set(requestId, { resolve, timer })
      void this.transport.send(target, {
        v: 1, t: 'invoke-reconcile', from: this.identity.id, requestId,
        ...(callId ? { callId } : {}),
        ...(idempotencyKey ? { idempotencyKey } : {}),
      }).catch(() => {
        clearTimeout(timer)
        this.reconcileRequests.delete(requestId)
        resolve({ ok: false, code: 'runtime-error' })
      })
    })
  }

  /** 查询在线 peer 最近结算索引（供跨节点任务板合并，不含正文防超帧）。 */
  queryRemoteResults(target, limit = 10, timeoutMs) {
    if (!this.transport.knownPeers().includes(target)) {
      return Promise.resolve({ ok: false, code: 'peer-not-found', rows: [] })
    }
    const requestId = `results-${randomUUID()}`
    const limitMs = Number(timeoutMs) || this.statusTimeoutMs
    let resolve
    const promise = new Promise(r => { resolve = r })
    const timer = setTimeout(() => {
      this.resultQueries.delete(requestId)
      resolve({ ok: false, code: 'timeout', rows: [] })
    }, limitMs)
    timer.unref?.()
    this.resultQueries.set(requestId, { resolve, timer })
    void this.transport.send(target, {
      v: 1, t: 'invoke-results-query', from: this.identity.id, requestId,
      limit: Math.max(1, Math.min(20, Number(limit) || 10)),
    }).catch(() => {
      clearTimeout(timer)
      this.resultQueries.delete(requestId)
      resolve({ ok: false, code: 'runtime-error', rows: [] })
    })
    return promise
  }

  /**
   * 关闭：停传输、清空待处理（等待方收到明确失败码避免悬挂）。
   * 0.0.27：reason='reload-interrupted' 时把在途 outbound 结算落盘并给 inbound 幂等表
   * 写 reload-interrupted，避免 HMR/升级时「活干完、回执丢、对端重放无记录」。
   */
  async close(reason = 'disposed') {
    const interrupted = reason === 'reload-interrupted'
    const settleValue = {
      ok: false, code: interrupted ? 'reload-interrupted' : 'runtime-error',
      ...(interrupted ? { reloadInterrupted: true } : {}),
    }
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = undefined
    await this.fileTransfer?.close()
    // 唤醒 inflight 等待者，避免 close 后同 key 重试永久悬挂。
    for (const waiters of this.inflightWaiters.values()) {
      for (const wake of waiters) {
        try { wake() } catch { /* 清理容错 */ }
      }
    }
    this.inflightWaiters.clear()
    for (const [callId, pending] of this.pending) {
      this.#rememberSettled(callId, settleValue, pending.target)
      try {
        this.onSettled?.({ callId, target: pending.target, request: pending.request, result: settleValue, reason })
      } catch { /* 钩子容错 */ }
      pending.resolve(settleValue)
    }
    this.pending.clear()
    this.taskProgress.clear()
    for (const query of this.statusRequests.values()) {
      clearTimeout(query.timer)
      query.resolve({ ok: false, code: 'runtime-error', tasks: [] })
    }
    this.statusRequests.clear()
    for (const q of this.reconcileRequests.values()) {
      clearTimeout(q.timer)
      q.resolve({ ok: false, code: 'runtime-error', tasks: [] })
    }
    this.reconcileRequests.clear()
    for (const q of this.resultQueries.values()) {
      clearTimeout(q.timer)
      q.resolve({ ok: false, code: 'runtime-error', rows: [] })
    }
    this.resultQueries.clear()
    for (const [callId, item] of this.queuedInvokes) {
      clearTimeout(item.timer)
      this.#rememberSettled(callId, settleValue, item.target)
      try {
        this.onSettled?.({ callId, target: item.target, request: item.request, result: settleValue, reason })
      } catch { /* 钩子容错 */ }
      item.resolve(settleValue)
    }
    this.queuedInvokes.clear()
    if (interrupted) {
      for (const item of this.inboundKeys.values()) {
        this.idem.settle(item.key, { ok: false, code: 'reload-interrupted', reloadInterrupted: true }, item.owner)
        this.flushInflightWaiters(item.key)
      }
    }
    this.inboundKeys.clear()
    for (const controller of this.runningInbound.values()) controller.abort()
    this.runningInbound.clear()
    this.peerTable.clear()
    this.peerLastSeen.clear()
    this.targetQueue.clear()
    this.lateWatchers.clear()
    this.idem?.close()
    await this.transport.close()
    this.started = false
  }

  /**
   * 收信封：来源用传输层给的 from 覆盖；按 t 分派。
   * 每一个 case 都不抛到传输层 —— 畸形/未知帧静默忽略。
   */
  async onEnvelope(from, envelope) {
    const framed = decodeFedEnvelope(encodeFedEnvelope({ ...envelope, from }))
    if (framed === undefined) return
    // 任意合法帧都视作对端存活信号，刷新 lastSeen。
    this.peerLastSeen.set(from, Date.now())
    // 文件传输帧转交 FileTransferService（它只认 file-*，其它帧返回 false）。
    if (typeof framed.t === 'string' && framed.t.startsWith('file-')) {
      // 高危权限门禁（S2）：file-offer 是传输起点，开启 fileAuthRequired 后必须过 decide()。
      // 开启时 default 模式无审批通道 → 超时默认拒绝；bypass/auto/full-access/peer 授权放行。
      if (this.fileAuthRequired && framed.t === 'file-offer') {
        const peerHighRisk = this.peerPermissions[from]?.highRiskGranted === true
        const decision = decide({
          mode: this.permissionMode, capability: 'file',
          peerGranted: peerHighRisk, approvalTimeoutMs: this.approvalTimeoutMs, now: Date.now(),
        })
        if (!decision.allowed) {
          this.audit?.record('file-transfer-denied-permission', {
            peer: from, transferId: framed.transferId, reason: decision.reason,
          })
          void this.transport.send(from, {
            v: 1, t: 'file-done', from: this.identity.id, target: from,
            transferId: framed.transferId, ok: false, code: 'capability-forbidden',
          }).catch(() => {})
          return
        }
      }
      this.fileTransfer?.onEnvelope(from, framed)
      return
    }
    if (framed.t === 'hello') {
      const isNew = !this.peerTable.has(from)
      const cleanName = sanitizeHelloText(framed.name, 64)
      const cleanEnv = sanitizeHelloEnv(framed.env)
      this.peerTable.set(from, {
        id: from, name: cleanName || undefined, online: true,
        ...(Array.isArray(framed.capabilities) && framed.capabilities.length > 0
          ? { capabilities: framed.capabilities.filter(c => typeof c === 'string').slice(0, 64) } : {}),
        ...(cleanEnv ? { env: cleanEnv } : {}),
      })
      // 只在**第一次**见到对方时回 hello（握手对称但收敛）——双方启动时的两次广播
      // 各自触发一次回应，之后不再回，避免「你回我我回你」无限环。
      if (isNew) {
        await this.transport.send(from, this.helloFrame || this.buildHello())
      }
      // 对端上线（首次 hello 或重连hello）：把离线期间排队的派活 flush 出去。
      this.flushQueued(from)
      return
    }
    if (framed.t === 'room') {
      // target 限定：不是发给本机的就忽略（房间归属由对端 daemon 执法，本机只认投递目标）。
      if (framed.target !== undefined && framed.target !== this.identity.id) return
      const message = {
        roomId: framed.roomId, peerId: from, text: framed.text,
        sequence: framed.sequence, time: framed.time,
      }
      for (const listener of this.roomListeners) listener(message)
      return
    }
    if (framed.t === 'invoke') {
      await this.onInvoke(from, {
        callId: framed.callId, target: this.identity.id,
        capability: framed.capability,
        ...(framed.idempotencyKey ? { idempotencyKey: framed.idempotencyKey } : {}),
        ...(Number.isFinite(Number(framed.timeoutMs)) ? { timeoutMs: Number(framed.timeoutMs) } : {}),
        ...(Array.isArray(framed.via) ? { via: framed.via } : {}),
        ...(framed.params === undefined ? {} : { params: framed.params }),
      })
      return
    }
    if (framed.t === 'invoke-cancel') {
      // 安全加固：只有原派活方可中止在途入站任务，跨 peer 取消记审计并忽略。
      const controller = this.runningInbound.get(framed.callId)
      if (controller && controller.owner !== from) {
        this.audit?.record('invoke-cancel-denied', { peer: from, callId: framed.callId })
        return
      }
      controller?.abort()
      return
    }
    if (framed.t === 'invoke-extend') {
      // 0.0.28 运行期续时：仅原派活方可延长在途任务 deadline；只增帧、不惊动 agent。
      const controller = this.runningInbound.get(framed.callId)
      const respond = (ok, extra = {}) => void this.transport.send(from, {
        v: 1, t: 'invoke-extend-resp', from: this.identity.id,
        requestId: framed.requestId, ok, ...extra,
      }).catch(() => {})
      if (!controller || controller.owner !== from || !controller.deadline) {
        respond(false, { code: 'invalid-params' })
        return
      }
      const amount = this.#clampTimeoutMs(framed.extendMs, 0)
      const maxDeadline = controller.startedAt + 30 * 60 * 1000
      if (!amount || controller.deadline.extended >= 5 || controller.deadline.ms >= maxDeadline) {
        respond(false, { code: 'busy' })
        return
      }
      controller.deadline.ms = Math.min(Math.max(controller.deadline.ms, Date.now()) + amount, maxDeadline)
      controller.deadline.extended += 1
      const progress = this.taskProgress.get(framed.callId)
      if (progress) {
        progress.deadlineMs = controller.deadline.ms
        progress.extendedCount = controller.deadline.extended
      }
      this.audit?.record('invoke-extended', {
        peer: from, callId: framed.callId, extendMs: amount,
        extendedCount: controller.deadline.extended,
      })
      respond(true, {
        deadlineMs: controller.deadline.ms,
        extendedCount: controller.deadline.extended,
      })
      return
    }
    if (framed.t === 'invoke-extend-resp') {
      const query = this.extendRequests.get(framed.requestId)
      if (query === undefined) return
      clearTimeout(query.timer)
      this.extendRequests.delete(framed.requestId)
      if (framed.ok) {
        const applied = this.#applyLocalExtension(query.callId, query.extendMs)
        query.resolve(applied
          ? { ok: true, deadlineMs: applied.deadlineMs, extendedCount: applied.extendedCount }
          : { ok: false, code: 'busy' })
      } else {
        query.resolve({ ok: false, code: framed.code ?? 'runtime-error' })
      }
      return
    }
    if (framed.t === 'invoke-status') {
      // 对端 daemon 主动问进度：本机直接答，完全不惊动 agent 会话（卡死也能答）。
      // 只回请求方自己的在途表快照，不回显任何宿主路径，不泄露他人任务进度。
      void this.transport.send(from, {
        v: 1, t: 'invoke-status-resp', from: this.identity.id,
        requestId: framed.requestId, ok: true,
        tasks: this.statusSnapshot(framed.callId, from),
        at: new Date().toISOString(),
      }).catch(() => {})
      return
    }
    if (framed.t === 'invoke-status-resp') {
      const query = this.statusRequests.get(framed.requestId)
      if (query === undefined) return
      clearTimeout(query.timer)
      this.statusRequests.delete(framed.requestId)
      query.resolve(framed.ok
        ? { ok: true, tasks: Array.isArray(framed.tasks) ? framed.tasks : [], at: framed.at }
        : { ok: false, code: framed.code ?? 'runtime-error', tasks: [] })
      return
    }
    if (framed.t === 'invoke-reconcile') {
      // 0.0.27 主动核对：按 callId / idempotencyKey 查本机幂等表与已结算缓存，
      // 让超时/断链后无需重派即可补回「迟到结算」。
      // 安全加固：按来源 peer 命名空间查键，且核对结算归属，跨 peer 只回固定拒绝码。
      const rawKey = framed.idempotencyKey || framed.callId || ''
      const key = scopedIdempotencyKey(from, rawKey)
      const callOwner = framed.callId ? this.settledOwnerByCallId.get(framed.callId) : undefined
      const idemOwner = key ? this.idem.ownerOf(key) : ''
      if ((callOwner && callOwner !== from) || (idemOwner && idemOwner !== from)) {
        this.audit?.record('invoke-reconcile-denied', { peer: from, callId: framed.callId })
        void this.transport.send(from, {
          v: 1, t: 'invoke-reconcile-resp', from: this.identity.id,
          requestId: framed.requestId, ok: false, code: 'capability-forbidden',
        }).catch(() => {})
        return
      }
      const replay = key ? this.idem.check(key, from) : null
      const byCall = framed.callId && !callOwner ? this.settledByCallId.get(framed.callId) : null
      const settled = replay || byCall || null
      let payload = settled
      if (payload && JSON.stringify(payload).length > 48000) {
        payload = { ok: payload.ok, code: payload.code, truncated: true }
      }
      const running = framed.callId ? this.statusSnapshot(framed.callId, from)[0] : null
      void this.transport.send(from, {
        v: 1, t: 'invoke-reconcile-resp', from: this.identity.id,
        requestId: framed.requestId, ok: true,
        ...(payload ? { settled: payload } : {}),
        ...(running ? { running } : {}),
      }).catch(() => {})
      return
    }
    if (framed.t === 'invoke-reconcile-resp') {
      const query = this.reconcileRequests.get(framed.requestId)
      if (query === undefined) return
      clearTimeout(query.timer)
      this.reconcileRequests.delete(framed.requestId)
      query.resolve({
        ok: framed.ok !== false,
        ...(framed.ok === false ? { code: framed.code ?? 'capability-forbidden' } : {}),
        settled: framed.settled ?? null, running: framed.running ?? null,
      })
      return
    }
    if (framed.t === 'invoke-results-query') {
      // 跨节点任务板：只回请求方自己派活的结算索引（不含正文/大 result），防超帧与越权枚举。
      const limit = Math.max(1, Math.min(20, Number(framed.limit) || 10))
      const rows = [...this.settledByCallId.entries()]
        .filter(([callId]) => {
          const owner = this.settledOwnerByCallId.get(callId)
          return !owner || owner === from
        })
        .slice(-limit)
        .map(([callId, result]) => ({
          callId,
          ok: result?.ok === true,
          status: result?.ok === true ? 'ok' : 'failed',
          ...(result?.code ? { code: result.code } : {}),
          ...(result?.endedAt || result?.result?.endedAt ? { endedAt: result.endedAt || result.result.endedAt } : {}),
        }))
      void this.transport.send(from, {
        v: 1, t: 'invoke-results-resp', from: this.identity.id,
        requestId: framed.requestId, ok: true, rows,
      }).catch(() => {})
      return
    }
    if (framed.t === 'invoke-results-resp') {
      const query = this.resultQueries.get(framed.requestId)
      if (query === undefined) return
      clearTimeout(query.timer)
      this.resultQueries.delete(framed.requestId)
      query.resolve({ ok: true, rows: Array.isArray(framed.rows) ? framed.rows : [] })
      return
    }
    if (framed.t === 'invoke-event') {
      const pending = this.pending.get(framed.callId)
      if (pending === undefined || pending.target !== from) return
      if (framed.event?.kind === 'chunk' && typeof framed.event.text === 'string') {
        const progress = this.taskProgress.get(framed.callId)
        if (progress) {
          progress.chunkCount = (progress.chunkCount || 0) + 1
          progress.lastText = framed.event.text.slice(-200)
          progress.lastEventAt = Date.now()
        }
      }
      pending.emit(framed.event)
      return
    }
    if (framed.t === 'invoke-done') {
      const pending = this.pending.get(framed.callId)
      const value = framed.ok
        ? { ok: true, ...(framed.result === undefined ? {} : { result: framed.result }) }
        : {
          ok: false, code: framed.code ?? 'runtime-error',
          // 回执绝对时间：失败分支同样透传，别让 invoke-done 丢字段。
          ...(framed.startedAt ? { startedAt: framed.startedAt } : {}),
          ...(framed.startedAtText ? { startedAtText: framed.startedAtText } : {}),
          ...(framed.endedAt ? { endedAt: framed.endedAt } : {}),
          ...(framed.endedAtText ? { endedAtText: framed.endedAtText } : {}),
          ...(framed.durationMs !== undefined ? { durationMs: framed.durationMs } : {}),
          ...(framed.missing ? { missing: framed.missing } : {}),
          ...(framed.acceptance ? { acceptance: framed.acceptance } : {}),
          ...(framed.reloadInterrupted ? { reloadInterrupted: true } : {}),
          ...(typeof framed.detail === 'string' ? { detail: framed.detail.slice(0, 400) } : {}),
        }
      if (pending !== undefined && pending.target === from) {
        pending.resolve(value)
        return
      }
      // 0.0.27 迟到回填：超时/断链后 invoke-done 到达，更新结果表与历史而非静默丢弃。
      const late = this.lateWatchers.get(framed.callId)
      if (late && late.target === from) {
        this.lateWatchers.delete(framed.callId)
        this.#rememberSettled(framed.callId, value, from)
        this.audit?.record('invoke-late-settlement', { peer: from, callId: framed.callId })
        try {
          this.onLateResult?.({ callId: framed.callId, target: from, request: late.request, result: value })
        } catch { /* 回填钩子容错 */ }
      }
    }
  }

  /** 入站派活：去重 → 执行 → 流式回传 → done。任何异常都收敛成固定码。 */
  async onInvoke(from, request) {
    const reply = (envelope) => { void this.transport.send(from, envelope).catch(() => {}) }
    const done = (ok, payload) => reply({
      v: 1, t: 'invoke-done', from: this.identity.id, callId: request.callId, ok,
      ...(payload ?? {}),
    })
    if (!this.isPeerAllowed(from) || !this.isCapabilityAllowed(from, request.capability)) {
      this.audit?.record(this.isPeerAllowed(from)
        ? 'invoke-denied-capability' : 'invoke-denied-peer',
      { peer: from, callId: request.callId, reason: request.capability })
      done(false, { code: 'capability-forbidden' })
      return
    }

    // 版本化能力位：拒绝对端派本机从未宣告的能力/版本。
    if (!capabilitySupported(this.advertisedCapabilities, request.capability)) {
      this.audit?.record('invoke-denied-capability', {
        peer: from, callId: request.callId, reason: `unsupported:${request.capability}`,
      })
      done(false, { code: 'capability-forbidden' })
      return
    }

    // 跨节点环检测（0.0.19）：via 是「已处理过该任务链的节点 peerId」序列。链中含本机
    // 说明任务在 A→B→…→A 绕回起点，直接拒绝，不给 agent 任何续跑机会。旧版对端不带
    // via → 空数组放行，保持向后兼容；nextVia 交给 executor 挂到 agent 供工具层续传。
    // M8：先去重再判环，且超长链直接拒绝而不是截断丢掉链首（否则第 17 跳起 origin 被挤掉漏检）。
    const rawVia = Array.isArray(request.via)
      ? request.via.filter(v => typeof v === 'string' && v && v.length <= 128) : []
    if (rawVia.length > MAX_VIA_HOPS) {
      this.audit?.record('invoke-loop-detected', { peer: from, callId: request.callId, reason: 'via-too-long' })
      done(false, { code: 'loop-detected' })
      return
    }
    const via = [...new Set(rawVia)] // 保序去重，避免重复节点虚增链长
    if (via.includes(this.identity.id)) {
      this.audit?.record('invoke-loop-detected', {
        peer: from, callId: request.callId, via: via.join('>'),
      })
      done(false, { code: 'loop-detected' })
      return
    }
    const nextVia = [...via, this.identity.id]

    // 幂等键：按来源 peer 命名空间隔离，命中直接重放上次结果（含失败），不再执行。
    const key = scopedIdempotencyKey(from, request.idempotencyKey || request.callId)
    const replay = key ? this.idem.check(key, from) : null
    if (replay) {
      this.audit?.record('invoke-idempotent-replay', { peer: from, callId: request.callId, key })
      done(replay.ok, replay.ok
        ? (replay.result === undefined ? {} : { result: replay.result })
        : { code: replay.code, ...failureFieldsOf(replay) })
      return
    }
    if (key && this.idem.hasInflight(key)) {
      // 同 key 重复落在 inflight 窗口：静默丢弃会让派活方等自己超时再重试，
      // 形成「重试→丢弃→超时→重试」饥饿环。改为挂起等首次结算后重放（带上限防悬挂）。
      await new Promise(resolve => {
        const timer = setTimeout(resolve, this.invokeTimeoutMs)
        timer.unref?.()
        const waiters = this.inflightWaiters.get(key) || []
        waiters.push(() => { clearTimeout(timer); resolve() })
        this.inflightWaiters.set(key, waiters)
      })
      const after = this.idem.check(key)
      if (after) {
        done(after.ok, after.ok
          ? (after.result === undefined ? {} : { result: after.result })
          : { code: after.code, ...failureFieldsOf(after) })
      } else {
        // 超时或首次结算异常：回固定码，不给对端留悬挂。
        done(false, { code: 'timeout' })
      }
      return
    }
    if (key && !this.idem.begin(key, from)) return
    if (key) this.inboundKeys.set(request.callId, { key, owner: from })

    // 运行时权限：高危能力按模式判定；default 待审批按超时默认拒绝收敛，无人值守不永久挂起。
    const peerHighRisk = this.peerPermissions[from]?.highRiskGranted === true
    const decision = decide({
      mode: this.permissionMode, capability: request.capability,
      peerGranted: peerHighRisk, approvalTimeoutMs: this.approvalTimeoutMs, now: Date.now(),
    })
    if (!decision.allowed && !decision.needsApproval) {
      this.audit?.record('invoke-denied-capability', {
        peer: from, callId: request.callId, reason: decision.reason,
      })
      done(false, { code: 'capability-forbidden' })
      if (key) { this.idem.settle(key, { ok: false, code: 'capability-forbidden' }, from); this.flushInflightWaiters(key) }
      this.inboundKeys.delete(request.callId)
      return
    }

    const controller = new AbortController()
    const startedAt = Date.now()
    const timeoutMs = this.#clampTimeoutMs(request.timeoutMs, this.invokeTimeoutMs)
    const deadline = { ms: startedAt + timeoutMs, extended: 0 }
    controller.owner = from
    controller.startedAt = startedAt
    controller.deadline = deadline
    this.runningInbound.set(request.callId, controller)
    this.taskProgress.set(request.callId, {
      direction: 'inbound', peer: from, capability: request.capability,
      startedAt, lastText: '', lastEventAt: startedAt, chunkCount: 0,
      timeoutMs, deadlineMs: deadline.ms, extendedCount: 0, owner: from,
    })
    try {
      // 待审批（default 模式 + 高危）：无外部审批通道时按超时默认拒绝收敛。
      // 若未来接入审批通道，可在超时前 applyApproval(decision, true) 放行。
      if (decision.needsApproval) {
        this.audit?.record('invoke-awaiting-approval', {
          peer: from, callId: request.callId, key, timeoutMs: decision.timeoutMs,
        })
        const approved = await new Promise(resolve => {
          const timer = setTimeout(() => resolve(false), decision.timeoutMs)
          timer.unref?.()
          if (typeof controller.signal?.addEventListener === 'function') {
            controller.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(false) }, { once: true })
          }
        })
        const verdict = applyApproval(decision, approved)
        if (!verdict.allowed) {
          this.audit?.record('invoke-approval-timeout', { peer: from, callId: request.callId, key })
          done(false, { code: 'capability-forbidden' })
          if (key) { this.idem.settle(key, { ok: false, code: 'capability-forbidden' }, from); this.flushInflightWaiters(key) }
          this.inboundKeys.delete(request.callId)
          return
        }
      }
      // 0.0.27 入站串行：同一目标侧同时只跑一个入站派活，杜绝并发 dispose 在途会话。
      const result = await this.targetQueue.run(this.identity.id, () =>
        this.executor.run({ ...request, via: nextVia, deadline }, event => {
          if (controller.signal.aborted) return // 取消后不再回传 chunk
          // 进度旁路：采最近一段 chunk 文本（有界），供 invoke-status 查询展示。
          if (event?.kind === 'chunk' && typeof event.text === 'string') {
            const progress = this.taskProgress.get(request.callId)
            if (progress) {
              progress.lastText = event.text.slice(-200)
              progress.lastEventAt = Date.now()
              progress.chunkCount = (progress.chunkCount || 0) + 1
            }
          }
          reply({ v: 1, t: 'invoke-event', from: this.identity.id, callId: request.callId, event })
        }, controller.signal))
      // 回执绝对时间（2026-12-21）：失败结果的时间在 result 顶层，成功在 result.result 内；
      // 两路都透传给派活方，不让 invoke-done 丢字段（幂等重放同样带时间）。
      const timeOnFailure = {
        startedAt: result.startedAt, startedAtText: result.startedAtText,
        endedAt: result.endedAt, endedAtText: result.endedAtText, durationMs: result.durationMs,
      }
      const failureExtra = {
        ...(result.missing ? { missing: result.missing } : {}),
        ...(result.acceptance ? { acceptance: result.acceptance } : {}),
        ...(result.reloadInterrupted ? { reloadInterrupted: true } : {}),
        ...(typeof result.detail === 'string' ? { detail: result.detail.slice(0, 400) } : {}),
      }
      const settledRecord = result.ok
        ? { ok: true, result: result.result, ...timeFieldsOf(result.result ?? {}) }
        : { ok: false, code: result.code, ...timeOnFailure, ...failureExtra }
      if (key) {
        this.idem.settle(key, settledRecord, from)
        this.flushInflightWaiters(key)
      }
      this.#rememberSettled(request.callId, settledRecord, from)
      reply({
        v: 1, t: 'invoke-done', from: this.identity.id, callId: request.callId,
        ok: result.ok,
        ...(result.ok
          ? (result.result === undefined ? {} : { result: result.result })
          : { code: result.code, ...timeOnFailure, ...failureExtra }),
      })
    } catch (err) {
      const detail = `invoke-internal-error: ${errorDetail(err)}`
      const value = { ok: false, code: 'runtime-error', detail }
      if (key) { this.idem.settle(key, value, from); this.flushInflightWaiters(key) }
      this.#rememberSettled(request.callId, value, from)
      reply({
        v: 1, t: 'invoke-done', from: this.identity.id, callId: request.callId,
        ok: false, code: 'runtime-error', detail,
      })
    } finally {
      this.runningInbound.delete(request.callId)
      this.inboundKeys.delete(request.callId)
      this.taskProgress.delete(request.callId)
    }
  }

  /** 首次结算落表后唤醒所有同 key 的等待者，让它们重放结果而非空转到超时。 */
  flushInflightWaiters(key) {
    const waiters = this.inflightWaiters.get(key)
    if (!waiters) return
    this.inflightWaiters.delete(key)
    for (const wake of waiters) {
      try { wake() } catch { /* 清理容错 */ }
    }
  }
}
