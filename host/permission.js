/**
 * 运行时权限模式 + 审批门禁（借鉴 ds-harness-remote Hive 的
 * default/auto/full-access/bypass 四档 + ask-answer 审批，适配联邦
 * 「机器对机器、无人值守」场景）。
 *
 * 关键取舍：联邦是服务端互派、没人盯着屏幕，所以高危能力在 default 模式下
 * 走「待审批」而不是永久挂起 —— 决策里必带 timeoutMs 与 defaultAction:'reject'，
 * 由调用方定时器到点按默认动作收敛。高危能力在 full-access / bypass /
 * peer-granted / auto 下按优先级直接放行。
 *
 * 策略边界（0.0.20 口径统一）：decide() 只裁决**入站能力帧**（对端派来的
 * invoke capability，以及默认开启的 file-offer 门禁 fileAuthRequired）。
 * 本机用户主动经 federation_file 工具发起的**出站发送**不属入站能力授权，
 * 由路径白名单 / 体积上限 / sha256 校验约束，避免把本机主动操作误判为高危拒绝。
 * 测试版 fileAuthRequired 默认 true（显式 false 才关闭入站 file-offer 门禁）。
 *
 * 纯函数模块：无 IO、无全局状态、无副作用，便于 daemon 前置门禁与单测复用。
 */

/** 四档权限模式（合法值白名单）。 */
export const PERMISSION_MODES = ['default', 'auto', 'full-access', 'bypass']

/** 视为高危的能力；'agent'/'echo'/'room' 等不在其列。 */
export const HIGH_RISK_CAPABILITIES = ['file', 'exec', 'shell', 'command']

/**
 * 归一权限模式：合法四档原样返回，其余（含 undefined）一律回落到 'default'。
 * @param {*} value
 * @returns {'default'|'auto'|'full-access'|'bypass'}
 */
export function normalizeMode(value) {
  return PERMISSION_MODES.includes(value) ? value : 'default'
}

/**
 * 能力是否高危：必须是字符串且精确命中 HIGH_RISK_CAPABILITIES。
 * 兼容版本化能力位（file-v1 → file）：取 `-vN` 前的基名再比较，避免 `file-v1`
 * 因字符串不等于 'file' 而绕过门禁（S2）。
 * @param {*} capability
 * @returns {boolean}
 */
export function isHighRisk(capability) {
  if (typeof capability !== 'string') return false
  // 兼容裸名与 `base-vN` 两种写法；只剥一次末尾的版本后缀。
  const base = capability.replace(/-v\d+$/, '')
  return HIGH_RISK_CAPABILITIES.includes(base)
}

/**
 * 前置门禁决策（纯函数，不执行审批、不挂起）。
 *
 * 高危能力的放行优先级（自上而下，命中即返回）：
 *   bypass > full-access > peer-granted > auto > default(待审批，超时默认拒绝)
 * 非高危能力一律直接放行。
 *
 * @param {Object} [opts]
 * @param {*} [opts.mode] 权限模式；非法值按 'default' 处理。
 * @param {*} [opts.capability] 能力名。
 * @param {boolean} [opts.peerGranted] 该 peer 是否被显式授予高危权限。
 * @param {number} [opts.approvalTimeoutMs] 审批超时毫秒，缺省 30000。
 * @param {number} [opts.now] 决策时刻（保留参数，供上层超时计时用，本函数不消费）。
 * @returns {{allowed:boolean, needsApproval:boolean, reason:string, timeoutMs?:number, defaultAction?:string}}
 */
export function decide({ mode, capability, peerGranted, approvalTimeoutMs, now } = {}) {
  // now 保留在签名里以对齐调用方时钟语义；纯决策不使用它。
  void now

  if (!isHighRisk(capability)) {
    return { allowed: true, needsApproval: false, reason: 'low-risk' }
  }

  const normalized = normalizeMode(mode)

  if (normalized === 'bypass') {
    return { allowed: true, needsApproval: false, reason: 'bypass' }
  }
  if (normalized === 'full-access') {
    return { allowed: true, needsApproval: false, reason: 'full-access' }
  }
  if (peerGranted === true) {
    return { allowed: true, needsApproval: false, reason: 'peer-granted' }
  }
  if (normalized === 'auto') {
    return { allowed: true, needsApproval: false, reason: 'auto' }
  }

  // default：无人值守不能永久挂起 —— 必带超时与默认拒绝动作。
  return {
    allowed: false,
    needsApproval: true,
    reason: 'awaiting-approval',
    timeoutMs: approvalTimeoutMs || 30000,
    defaultAction: 'reject',
  }
}

/**
 * 应用审批结果：仅对 needsApproval 的决策生效；非审批决策原样返回。
 * @param {Object} decision decide() 的返回值。
 * @param {boolean} approved 是否批准。
 * @returns {Object}
 */
export function applyApproval(decision, approved) {
  if (!decision || decision.needsApproval !== true) return decision
  return approved
    ? { allowed: true, needsApproval: false, reason: 'approved' }
    : { allowed: false, needsApproval: false, reason: 'rejected' }
}
