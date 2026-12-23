/**
 * 版本化能力位（借鉴 ds-harness-remote AGENTS.md §1.1）
 *
 * 铁律：能力位 `<能力>-vN` 只增不撤；同一能力从 REST 迁帧不重命名能力位。
 * 本模块只做字符串层面的编解码与协商判定，不碰 daemon / transport / executor。
 */

/** 能力基名（裸名，无版本号）。新增能力先在这里加一行，再往 ADVERTISED_CAPABILITIES 追加版本化 token。 */
export const CAPABILITY_BASE = {
  AGENT: 'agent',
  FILE: 'file',
  ROOM: 'room',
  ECHO: 'echo',
  STATUS: 'status',
}

/**
 * 本机 hello 上报的能力位——只增不撤，旧版本永不删除。
 * 升级某能力时追加 `base-v(N+1)`，不要重命名或移除已有的 `base-vN`。
 */
export const ADVERTISED_CAPABILITIES = [
  'agent-v1', 'file-v1', 'room-v1', 'echo-v1', 'status-v1',
  // 0.0.27 契约门控（只增不撤）：dispatch-v2 = 0.0.26 新参数；
  // dispatch-v3 = 严格验收 / 迟到核对 / 自动续接等 0.0.27 增强。
  'dispatch-v2', 'dispatch-v3',
  // 0.0.28 运行期续时（只增不撤）：invoke-extend / invoke-extend-resp。
  'extend-v1',
  // 0.0.30 派活会话硬守卫就绪（只增不撤）：本端内核提供 tools.restrict / tools.guard，
  // 或显式开启 allowGuardDegradation；未宣告该位时本端 M9 必然 fail-closed，无法接活。
  'dispatch-guard-v1',
]

export const DISPATCH_V2_CAPABILITY = 'dispatch-v2'
export const DISPATCH_V3_CAPABILITY = 'dispatch-v3'
export const DISPATCH_GUARD_CAPABILITY = 'dispatch-guard-v1'

/**
 * 按本次派活参数推导所需的能力位。
 * 老对端不带这些能力位时，派活方据此返回 unsupported-capability 或显式降级，
 * 不再让新参数在旧对端上被静默忽略。
 */
export function requiredCapsForDispatch(args) {
  const caps = []
  const a = args && typeof args === 'object' ? args : {}
  if ((Array.isArray(a.attachments) && a.attachments.length)
    || (Array.isArray(a.acceptance) && a.acceptance.length)
    || (a.allowedEffects && a.allowedEffects !== 'full')
    || (typeof a.sessionId === 'string' && a.sessionId.trim())) {
    caps.push(DISPATCH_V2_CAPABILITY)
  }
  if (a.acceptanceStrict === true || a.reconcile === true) caps.push(DISPATCH_V3_CAPABILITY)
  return caps
}

/**
 * 派活前契约校验：返回 {ok, required, missing, hasProfile}。
 * peerCaps 缺席（未 hello 完的老 peer）时 hasProfile=false，missing 列出全部所需能力位，
 * 由派活方按 strictCapabilityGate 决定拒绝还是显式降级。
 */
export function checkDispatchFeatures(advertised, args) {
  const required = requiredCapsForDispatch(args)
  const hasProfile = Array.isArray(advertised) && advertised.length > 0
  const missing = required.filter(cap => !capabilitySupported(advertised, cap))
  return { ok: missing.length === 0, required, missing, hasProfile }
}

/**
 * 对端已 hello（有能力画像）但未宣告 dispatch-guard-v1 → 本端无法安全接派活。
 * peerCaps 缺席/空数组视为未 hello 完的老 peer，兼容放行（与 daemon.invoke 一致）。
 */
export function dispatchGuardMissing(peerCaps) {
  if (!Array.isArray(peerCaps) || peerCaps.length === 0) return false
  return !capabilitySupported(peerCaps, DISPATCH_GUARD_CAPABILITY)
}

const BASE_RE = /^[a-z0-9-]+$/

function isValidVersion(version) {
  return Number.isInteger(version) && version >= 1
}

/** 裸基名 + 版本号 → 版本化能力位；基名非法或版本非正整数时返回 ''。 */
export function versionedCapability(base, version = 1) {
  if (typeof base !== 'string' || !BASE_RE.test(base)) return ''
  if (!isValidVersion(version)) return ''
  return `${base}-v${version}`
}

/**
 * 解析能力位字符串：
 *   'agent-v1' → { base: 'agent', version: 1 }
 *   'agent'    → { base: 'agent', version: 0 }   // 0 = 旧版无版本号，兼容
 *   非法       → null
 */
export function parseCapability(token) {
  if (typeof token !== 'string' || token.length === 0) return null
  const versioned = /^([a-z0-9-]+)-v(\d+)$/.exec(token)
  if (versioned) {
    return { base: versioned[1], version: Number.parseInt(versioned[2], 10) }
  }
  if (BASE_RE.test(token)) return { base: token, version: 0 }
  return null
}

/**
 * 对端是否支持本方要派的能力。
 * @param {string[]} advertised 对端 hello 报的 capabilities 数组
 * @param {string} capability 派活请求的能力（裸名或 vN）
 * @param {{allowLegacy?: boolean}} opts allowLegacy=false 时只接受对端带版本的 `base-vN`
 */
export function capabilitySupported(advertised, capability, { allowLegacy = true } = {}) {
  const parsed = parseCapability(capability)
  if (parsed === null || !Array.isArray(advertised)) return false
  const { base, version } = parsed
  if (version > 0) {
    // 显式版本：advertised 必须含完全相同的 base-vN。
    return advertised.includes(`${base}-v${version}`)
  }
  // 裸名请求：allowLegacy 决定对端是否可以用「裸 base」来匹配。
  return advertised.some(token => {
    const p = parseCapability(token)
    if (p === null || p.base !== base) return false
    return allowLegacy ? true : p.version > 0
  })
}

/**
 * 裸名列表 → ADVERTISED_CAPABILITIES 中的版本化 token（未知 base 忽略、去重、保序）。
 */
export function advertiseFor(baseList) {
  const out = []
  const seen = new Set()
  if (!Array.isArray(baseList)) return out
  for (const base of baseList) {
    const token = versionedCapability(base)
    if (!ADVERTISED_CAPABILITIES.includes(token) || seen.has(token)) continue
    seen.add(token)
    out.push(token)
  }
  return out
}
