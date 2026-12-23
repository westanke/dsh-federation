import assert from 'node:assert/strict'
import {
  CAPABILITY_BASE,
  ADVERTISED_CAPABILITIES,
  versionedCapability,
  parseCapability,
  capabilitySupported,
  advertiseFor,
  checkDispatchFeatures,
  requiredCapsForDispatch,
  DISPATCH_GUARD_CAPABILITY,
  dispatchGuardMissing,
} from '../host/capabilities.js'

// === 基线常量 ===
assert.deepEqual(CAPABILITY_BASE, { AGENT: 'agent', FILE: 'file', ROOM: 'room', ECHO: 'echo', STATUS: 'status' })
assert.deepEqual(ADVERTISED_CAPABILITIES, [
  'agent-v1', 'file-v1', 'room-v1', 'echo-v1', 'status-v1',
  'dispatch-v2', 'dispatch-v3', 'extend-v1', 'dispatch-guard-v1',
])

// === versionedCapability：正常 / 非法 ===
assert.equal(versionedCapability('agent'), 'agent-v1')
assert.equal(versionedCapability('file', 2), 'file-v2')
assert.equal(versionedCapability('room', 3), 'room-v3')
assert.equal(versionedCapability('Agent'), '')       // 大写非法
assert.equal(versionedCapability('agent_v1'), '')    // 下划线非法
assert.equal(versionedCapability(''), '')
assert.equal(versionedCapability(123), '')
assert.equal(versionedCapability('agent', 0), '')    // 版本非正整数

// === parseCapability：三种形态 ===
assert.deepEqual(parseCapability('agent-v1'), { base: 'agent', version: 1 })
assert.deepEqual(parseCapability('file-v12'), { base: 'file', version: 12 })
assert.deepEqual(parseCapability('agent'), { base: 'agent', version: 0 }) // 裸名=旧版
assert.equal(parseCapability('Agent-v1'), null)
assert.equal(parseCapability('agent_v1'), null)
assert.equal(parseCapability(''), null)
assert.equal(parseCapability(undefined), null)

// === capabilitySupported 矩阵 ===
const peerV1 = ['agent-v1']
assert.equal(capabilitySupported(peerV1, 'agent-v1'), true)   // 对端报 agent-v1，派 agent-v1
assert.equal(capabilitySupported(peerV1, 'agent-v2'), false)  // 版本不符
assert.equal(capabilitySupported(peerV1, 'agent'), true)      // 裸名 + allowLegacy 默认 true

const peerBare = ['agent']
assert.equal(capabilitySupported(peerBare, 'agent'), true)                        // 裸名对端 + allowLegacy=true
assert.equal(capabilitySupported(peerBare, 'agent', { allowLegacy: false }), false) // 关闭 legacy 后不认裸名
assert.equal(capabilitySupported(peerBare, 'agent-v1'), false)                    // 对端只报裸 agent，派 agent-v1=false

// allowLegacy=false 时，对端带版本 token 仍可满足裸名请求（只认带版本的 base-vN）
assert.equal(capabilitySupported(peerV1, 'agent', { allowLegacy: false }), true)
// 非法 capability / 非数组 advertised 一律 false
assert.equal(capabilitySupported(peerV1, 'Agent-v1'), false)
assert.equal(capabilitySupported(undefined, 'agent'), false)

// === advertiseFor：映射 + 去重 + 未知 base 忽略 ===
assert.deepEqual(advertiseFor(['agent', 'file', 'agent', 'echo', 'unknown']),
  ['agent-v1', 'file-v1', 'echo-v1'])
assert.deepEqual(advertiseFor(['agent', 'agent', 'agent']), ['agent-v1'])
assert.deepEqual(advertiseFor(['room', 'file', 'room', 'file']), ['room-v1', 'file-v1'])
assert.deepEqual(advertiseFor([]), [])

// status 能力位（会话进度查询）：只增不撤，映射与协商同其它能力
assert.equal(versionedCapability('status'), 'status-v1')
assert.deepEqual(advertiseFor(['status']), ['status-v1'])
assert.equal(capabilitySupported(['status-v1'], 'status-v1'), true)
assert.equal(capabilitySupported(['status-v1'], 'status-v2'), false)

// === 0.0.27 派活契约门控：新参数按能力位校验，不再静默忽略 ===
const peer0026 = ['agent-v1', 'file-v1', 'room-v1', 'echo-v1', 'status-v1', 'dispatch-v2']
const peer0025 = ['agent-v1', 'file-v1', 'room-v1', 'echo-v1', 'status-v1']
assert.deepEqual(requiredCapsForDispatch({ prompt: 'x' }), [])
assert.deepEqual(requiredCapsForDispatch({ sessionId: 'fed-1', allowedEffects: 'read-only' }), ['dispatch-v2'])
assert.deepEqual(requiredCapsForDispatch({ acceptance: ['ok'], acceptanceStrict: true }), ['dispatch-v2', 'dispatch-v3'])
assert.equal(checkDispatchFeatures(ADVERTISED_CAPABILITIES, { acceptanceStrict: true, reconcile: true }).ok, true)
assert.deepEqual(checkDispatchFeatures(peer0026, { acceptance: ['ok'], acceptanceStrict: true }).missing, ['dispatch-v3'])
assert.deepEqual(checkDispatchFeatures(peer0025, { allowedEffects: 'read-only' }).missing, ['dispatch-v2'])
assert.equal(checkDispatchFeatures(peer0025, { prompt: 'x' }).ok, true)
assert.equal(checkDispatchFeatures(undefined, { sessionId: 'fed-1' }).hasProfile, false)

// === 0.0.30 派活硬守卫能力位协商 ===
assert.equal(DISPATCH_GUARD_CAPABILITY, 'dispatch-guard-v1')
assert.equal(dispatchGuardMissing(undefined), false, '未 hello 完的老 peer 兼容放行')
assert.equal(dispatchGuardMissing([]), false)
assert.equal(dispatchGuardMissing(ADVERTISED_CAPABILITIES), false)
assert.equal(dispatchGuardMissing(['agent-v1', 'file-v1']), true, '已 hello 但缺硬守卫能力位 → 前置拒绝')
assert.equal(dispatchGuardMissing(['agent-v1', 'dispatch-guard-v1']), false)
assert.equal(capabilitySupported(['dispatch-guard-v1'], DISPATCH_GUARD_CAPABILITY), true)

console.log('capabilities: all assertions passed')
