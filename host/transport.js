/**
 * 纯 JS 移植，运行时逻辑与源一致。
 * 来源文件：/media/wangke/OFFICE/workspace/dsh-remote-bridge/src/host/federation-transport.ts
 * 移植日期：2026-12-19
 *
 * 联邦 daemon 的传输层（federation-v1，2026-12-19）。
 *
 * ## 为什么传输无关
 *
 * iroh-serve 是**纯 TCP 隧道**：`serve --target 127.0.0.1:P` 把本地端口暴露成一个
 * iroh 节点（输出 ticket），`dial <ticket> --listen 127.0.0.1:Q` 在对端本地开一个端口
 * 转发到那个 target。它只搬字节流、不碰应用层协议。所以跨实例协议自己定义：
 * **换行分隔的 JSON（NDJSON）**，一行一帧，单帧有上限。
 *
 * 这一层把「消息怎么送达对端」抽象成 FederationTransport，daemon 核心只认它：
 * - LoopbackTransport：进程内两个 daemon 经一个共享 hub 互联 —— 单实例自测用，
 *   证明协议状态机与派活闭环正确，不碰网络；
 * - IrohTunnelTransport：基于 iroh-serve 子进程的真实传输骨架 —— ticket 配对与
 *   双机连通需真机环境，本轮只保证参数构造与 NDJSON 收发框架，如实标注未实测。
 *
 * 身份永远是 peerId（对应 iroh EndpointId 派生），**不依赖 IP / 域名**；换网换 NAT 不变。
 */

/** @typedef {import('./types.js').FedInvokeEvent} FedInvokeEvent */
/** @typedef {import('./types.js').FedFailureCode} FedFailureCode */
/** @typedef {import('./types.js').FedTaskStatus} FedTaskStatus */

/**
 * 跨实例信封（一行 NDJSON）。`from` 由接收端按传输层身份覆盖，不信任帧内自报，
 * 这里保留字段只为测试可读；daemon 一律用 transport 给的真实来源。
 * @typedef {(
 *   { v: number; t: 'hello'; from: string; name: string; capabilities: string[]; env?: Record<string,string> } |
 *   { v: number; t: 'room'; from: string; roomId: string; text: string; target?: string; sequence: number; time: number } |
 *   { v: number; t: 'invoke'; from: string; callId: string; capability: string; idempotencyKey?: string; via?: string[]; timeoutMs?: number; params?: Record<string, unknown> } |
 *   { v: number; t: 'invoke-event'; from: string; callId: string; event: FedInvokeEvent } |
 *   { v: number; t: 'invoke-done'; from: string; callId: string; ok: boolean; code?: FedFailureCode; result?: unknown; startedAt?: string; startedAtText?: string; endedAt?: string; endedAtText?: string; durationMs?: number; missing?: string[]; acceptance?: Record<string,unknown>; reloadInterrupted?: boolean; transportFallback?: {from: string; to: string; reason: string}; detail?: string } |
 *   { v: number; t: 'invoke-cancel'; from: string; callId: string } |
 *   { v: number; t: 'invoke-extend'; from: string; requestId: string; callId: string; extendMs: number } |
 *   { v: number; t: 'invoke-extend-resp'; from: string; requestId: string; ok: boolean; deadlineMs?: number; extendedCount?: number; code?: FedFailureCode } |
 *   { v: number; t: 'invoke-status'; from: string; requestId: string; callId?: string } |
 *   { v: number; t: 'invoke-status-resp'; from: string; requestId: string; ok: boolean; tasks?: FedTaskStatus[]; code?: FedFailureCode; at?: string } |
 *   { v: number; t: 'invoke-reconcile'; from: string; requestId: string; callId?: string; idempotencyKey?: string } |
 *   { v: number; t: 'invoke-reconcile-resp'; from: string; requestId: string; ok: boolean; settled?: {ok:boolean;code?:string;result?:unknown;missing?:string[];acceptance?:Record<string,unknown>;reloadInterrupted?:boolean}; running?: FedTaskStatus } |
 *   { v: number; t: 'invoke-results-query'; from: string; requestId: string; limit?: number } |
 *   { v: number; t: 'invoke-results-resp'; from: string; requestId: string; ok: boolean; rows?: Array<{callId:string;ok:boolean;status:string;code?:string;endedAt?:string}> } |
 *   { v: number; t: 'file-offer'; from: string; target: string; transferId: string; name: string; size: number; sha256: string; chunks: number; mime?: string } |
 *   { v: number; t: 'file-chunk'; from: string; target: string; transferId: string; seq: number; data: string } |
 *   { v: number; t: 'file-done'; from: string; target: string; transferId: string; ok: boolean; code?: string; name?: string; size?: number } |
 *   { v: number; t: 'file-cancel'; from: string; target: string; transferId: string }
 * )} FedEnvelope
 */

/**
 * 传输层：把信封送到对端，并把收到的信封交给 daemon。
 * @typedef {Object} FederationTransport
 * @property {string} peerId 本机 peerId（身份 = 传输层密钥派生，永不靠 IP）。
 * @property {(onEnvelope: (from: string, envelope: FedEnvelope) => void) => Promise<void>} start
 * @property {(target: string, envelope: FedEnvelope) => Promise<void>} send
 * @property {(envelope: FedEnvelope) => Promise<void>} broadcast
 * @property {() => string[]} knownPeers
 * @property {() => Promise<void>} close
 */

/** @typedef {(from: string, envelope: FedEnvelope) => void} Deliver */

/**
 * 进程内共享总线：把若干 LoopbackTransport 连在一起，模拟一张最小 P2P 网络。
 * @typedef {Object} LoopbackHub
 * @property {(peerId: string) => FederationTransport} transport
 * @property {(peerId: string) => void} disconnect
 * @property {() => string[]} members
 */

/**
 * @typedef {Object} IrohTunnelTransportOptions
 * @property {string} peerId
 * @property {number} servePort
 * @property {number} dialPort
 * @property {string} peerTicket
 * @property {string} binary
 * @property {(command: string, args: string[]) => ({ pid?: number; kill: () => void })} [spawn]
 */

/** NDJSON 单帧上限：与桥侧 params 16KB 对齐 + 事件载荷冗余。超行拒绝（防打满）。 */
export const FED_FRAME_MAX_BYTES = 64 * 1024

/** 线协议版本；对端版本不符直接拒，避免静默误解析。 */
export const FED_WIRE_VERSION = 1

/** 把信封编码成一行（不含换行符）。调用方负责加 `\n` 与限速。 */
export function encodeFedEnvelope(envelope) {
  return JSON.stringify(envelope)
}

/**
 * 解析一行 NDJSON。返回 undefined 表示：空行 / 超长 / 非 JSON / 版本不符 / 缺字段 —— 一律静默丢弃，
 * 不把畸形载荷交给状态机（对齐桥侧「错误不透原文」）。
 */
export function decodeFedEnvelope(line) {
  if (line.length === 0 || line.length > FED_FRAME_MAX_BYTES) return undefined
  let value
  try {
    value = JSON.parse(line)
  } catch {
    return undefined
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const obj = value
  if (obj.v !== FED_WIRE_VERSION || typeof obj.t !== 'string' || typeof obj.from !== 'string') return undefined
  // 畸形 hello 里 capabilities 可能缺失或不是数组；在边界归一，避免下游 .length 抛错。
  if (obj.capabilities !== undefined && !Array.isArray(obj.capabilities)) obj.capabilities = []
  return obj
}

// ───────────────────────── Loopback（单实例自测） ─────────────────────────

/**
 * 建一个进程内 loopback 总线。两个 daemon 各取一个 transport 即可互联，
 * 用来在单机上验证房间广播 / 派活流式回传的完整闭环（不需要 iroh / 网络）。
 */
export function createLoopbackHub() {
  const endpoints = new Map()
  const online = new Set()

  return {
    transport(peerId) {
      const self = peerId
      let deliverSelf
      return {
        peerId: self,
        async start(onEnvelope) {
          deliverSelf = onEnvelope
          endpoints.set(self, onEnvelope)
          online.add(self)
        },
        async send(target, envelope) {
          if (target === self || !online.has(target)) return
          // 来源以传输层为准，覆盖帧内自报值（防伪造 peerId）。
          endpoints.get(target)?.(self, { ...envelope, from: self })
        },
        async broadcast(envelope) {
          for (const [id, deliver] of endpoints) {
            if (id === self || !online.has(id)) continue
            deliver(self, { ...envelope, from: self })
          }
        },
        knownPeers() {
          return [...online].filter(id => id !== self)
        },
        async close() {
          endpoints.delete(self)
          online.delete(self)
          deliverSelf = undefined
        },
      }
    },
    disconnect(peerId) {
      online.delete(peerId)
    },
    members() {
      return [...endpoints.keys()]
    },
  }
}

// ───────────────────────── iroh 隧道传输（骨架） ─────────────────────────

/**
 * 已废弃：真实实现见 ./iroh-tunnel.js 与 ./iroh-transport.js。
 * 保留此类只为兼容旧 import；start() 直接抛错，不再伪造「骨架已连上」。
 */
export class IrohTunnelTransport {
  constructor(options) {
    this.peerId = options.peerId
    this.options = options
    this.onEnvelope = undefined
    this.children = []
  }

  async start(onEnvelope) {
    throw new Error('IrohTunnelTransport 已废弃：请改用 IrohTransport（host/iroh-transport.js）')
  }

  async send(_target, _envelope) {
    // 已废弃：实际发送见 ./local-transport.js（直连）与 ./iroh-transport.js（隧道）。
  }

  async broadcast(envelope) {
    // 点对点隧道拓扑下广播 = 对每个已知 peer 发一遍（peer 列表来自配对阶段）。
    await this.send(this.peerId, envelope)
  }

  knownPeers() {
    // 已废弃：实际 peer 列表由 ./local-transport.js 的已知 socket 绑定关系给出。
    return []
  }

  async close() {
    for (const child of this.children) child.kill()
    this.children.length = 0
    this.onEnvelope = undefined
  }
}

/** 构造 iroh-serve 子进程参数（纯函数，可测，与 src/host/iroh.ts 口径一致）。 */
export function irohServeArgs(mode, port, ticket) {
  return mode === 'serve'
    ? ['serve', '--target', `127.0.0.1:${port}`]
    : ['dial', '--ticket', ticket ?? '', '--listen', `127.0.0.1:${port}`]
}
