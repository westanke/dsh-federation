/**
 * 纯 JS 移植，运行时逻辑与源一致。
 * 来源文件：
 *   - /media/wangke/OFFICE/workspace/dsh-remote-bridge/src/host/ws-federation.ts
 *     （FedPeer / FedInvokeRequest / FedInvokeEvent / FedFailureCode / FedInvokeResult /
 *      FedRoomMessage / FedRoomSendRequest / FederationRuntime）
 *   - /media/wangke/OFFICE/workspace/dsh-remote-bridge/src/host/federation-daemon.ts
 *     （InvokeExecutor）
 * 移植日期：2026-12-19
 *
 * 纯类型模块：源文件里的 interface / type 在 JS 中没有运行时对应物，这里只用 JSDoc typedef
 * 保留形状，不凭空造类、不导出伪值。跨文件引用形如 import('./types.js').FedPeer。
 * 源文件 ws-federation.ts 的 WS 帧处理逻辑（FederationHandler / 常量表 / 参数校验）不在此移植。
 */

/** 本机可见的一个联邦 peer（身份 = EndpointId 派生，永不依赖 IP/域名）。 */
/**
 * @typedef {Object} FedPeer
 * @property {string} id
 * @property {string} name
 * @property {boolean} online
 * @property {string[]} [capabilities]
 * @property {Record<string,string|string[]>} [env] 对端握手上报的简单环境画像（os/arch/language/runtime + 版本与工具边界）
 */

/** 一次派活请求。capability 按 allowlist 授权，不在名单内由 daemon 拒绝。 */
/**
 * @typedef {Object} FedInvokeRequest
 * @property {string} callId
 * @property {string} target
 * @property {string} capability
 * @property {number} [timeoutMs] 单次派活等待超时（1000-3600000ms），覆盖全局 invokeTimeoutMs（只增字段）
 * @property {Record<string, unknown>} [params] 任务参数；0.0.26 只增可选字段：sessionId（续接）、fedAttachments（随任务附件的 name/size/sha256 元数据）、fedAcceptance（结构化验收字段）、fedAllowedEffects（read-only|profile-write|full）
 */

/** 派活流式事件。text/value 是任务载荷（用户数据），不是错误文本。 */
/**
 * @typedef {({ kind: 'chunk'; callId: string; text: string } | { kind: 'progress'; callId: string; value: unknown })} FedInvokeEvent
 */

/** 固定失败码：`ok:false` 只带固定码，绝不带上游自由文本。 */
/**
 * @typedef {('peer-not-found' | 'capability-forbidden' | 'runtime-error' | 'busy' | 'timeout' | 'cancelled' | 'payload-too-large' | 'checksum-mismatch' | 'invalid-params' | 'acceptance-incomplete' | 'unsupported-capability' | 'reload-interrupted')} FedFailureCode
 */

/**
 * 会话进度快照：daemon 从自己的在途表汇总，不经过 agent 会话。
 * startedAt 为 ISO 绝对时间；elapsedMs 为快照时刻已运行时长；lastText 为最近一段输出预览（有界）。
 * @typedef {Object} FedTaskStatus
 * @property {string} callId
 * @property {('inbound'|'outbound')} direction
 * @property {string} peer 对端（inbound=来源，outbound=目标）
 * @property {string} capability
 * @property {('running'|'queued')} status
 * @property {string} startedAt ISO 绝对时间
 * @property {number} elapsedMs 已运行毫秒
 * @property {string} [lastText] 最近一段输出预览
 * @property {string} [lastEventAt] 最近一次 chunk 时间
 * @property {number} [chunkCount] 已收到 chunk 数
 * @property {number} [timeoutMs] 本轮初始超时
 * @property {string} [deadlineMs] 当前生效截止时间
 * @property {number} [remainingMs] 距截止剩余毫秒
 * @property {number} [extendedCount] 已续时次数
 */

/** 派活结果。 */
/**
 * @typedef {({ ok: true; result?: unknown } | { ok: false; code: FedFailureCode })} FedInvokeResult
 */

/** 房间广播请求。 */
/**
 * @typedef {Object} FedRoomSendRequest
 * @property {string} roomId
 * @property {string} text
 * @property {string} [target]
 */

/** 广播出去的一条房间消息。 */
/**
 * @typedef {Object} FedRoomMessage
 * @property {string} roomId
 * @property {string} peerId
 * @property {string} text
 * @property {number} sequence
 * @property {number} time
 */

/** 联邦 daemon 注入面。缺席 = 没有 daemon。 */
/**
 * @typedef {Object} FederationRuntime
 * @property {() => FedPeer[]} peers
 * @property {(request: FedRoomSendRequest) => Promise<({ ok: true; message: FedRoomMessage } | { ok: false; code: FedFailureCode })>} roomSend
 * @property {(request: FedInvokeRequest, emit: (event: FedInvokeEvent) => void) => Promise<FedInvokeResult>} invoke
 */

/** 对端执行一个派活的能力接口：默认回显，接真实 agent 时替换实现。 */
/**
 * @typedef {Object} InvokeExecutor
 * @property {(request: FedInvokeRequest, emit: (event: FedInvokeEvent) => void) => Promise<FedInvokeResult>} run
 */

// 本模块没有运行时导出：源文件的全部符号都是纯类型，去掉纯类型符号后export集合为空。
// export {} 仅用于在 JSDoc / TS 侧把本文件标记为可被 import('./types.js').X 引用的模块。
export {}
