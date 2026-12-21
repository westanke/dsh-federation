/**
 * 运行时权限模式 + 审批门禁回归（host/permission.js）。
 *
 * 覆盖：
 *   - normalizeMode：四档合法值原样返回，非法/空值回落 default；
 *   - isHighRisk：file/exec/shell/command 为高危，agent/echo/room 及非字符串不是；
 *   - decide 全部支路：低风险、bypass、full-access、peer-granted、auto、
 *     default 待审批（含 timeoutMs / defaultAction:'reject'）与优先级；
 *   - applyApproval：批准、拒绝、非审批决策透传；
 *   - 无人值守保证：default 分支永不缺超时与默认拒绝动作，不会永久挂起。
 *
 * 用法: node test/permission.mjs
 */
import assert from 'node:assert/strict'
import {
  PERMISSION_MODES,
  HIGH_RISK_CAPABILITIES,
  normalizeMode,
  isHighRisk,
  decide,
  applyApproval,
} from '../host/permission.js'

function main() {
  // 0. 常量形状。
  assert.deepEqual(PERMISSION_MODES, ['default', 'auto', 'full-access', 'bypass'])
  assert.deepEqual(HIGH_RISK_CAPABILITIES, ['file', 'exec', 'shell', 'command'])

  // 1. normalizeMode：合法四档原样返回。
  for (const mode of PERMISSION_MODES) {
    assert.equal(normalizeMode(mode), mode, `合法模式 ${mode} 应原样返回`)
  }
  // 非法/空值一律回落 default。
  for (const bad of [undefined, null, '', 'FULL-ACCESS', 'Full-Access', 'admin', 0, 1, {}, []]) {
    assert.equal(normalizeMode(bad), 'default', `非法模式 ${JSON.stringify(bad)} 应回落 default`)
  }

  // 2. isHighRisk：四个高危能力。
  for (const cap of HIGH_RISK_CAPABILITIES) {
    assert.equal(isHighRisk(cap), true, `${cap} 应为高危`)
  }
  // 非高危能力与非字符串。
  for (const cap of ['agent', 'echo', 'room', 'file-upload', 'File', '', undefined, null, 42, {}, []]) {
    assert.equal(isHighRisk(cap), false, `${JSON.stringify(cap)} 不应为高危`)
  }

  // 3. decide：非高危能力一律直接放行，与模式无关。
  for (const mode of PERMISSION_MODES) {
    assert.deepEqual(
      decide({ mode, capability: 'agent' }),
      { allowed: true, needsApproval: false, reason: 'low-risk' },
      `低风险 agent 在 ${mode} 下应直接放行`,
    )
  }
  assert.deepEqual(
    decide({ mode: 'default', capability: 'echo' }),
    { allowed: true, needsApproval: false, reason: 'low-risk' },
  )
  // 缺省参数（无 opts）也应给出低风险放行，不抛异常。
  assert.deepEqual(decide(), { allowed: true, needsApproval: false, reason: 'low-risk' })

  // 4. decide：高危能力各放行支路。
  assert.deepEqual(
    decide({ mode: 'bypass', capability: 'shell' }),
    { allowed: true, needsApproval: false, reason: 'bypass' },
  )
  assert.deepEqual(
    decide({ mode: 'full-access', capability: 'file' }),
    { allowed: true, needsApproval: false, reason: 'full-access' },
  )
  assert.deepEqual(
    decide({ mode: 'default', capability: 'exec', peerGranted: true }),
    { allowed: true, needsApproval: false, reason: 'peer-granted' },
  )
  assert.deepEqual(
    decide({ mode: 'auto', capability: 'command' }),
    { allowed: true, needsApproval: false, reason: 'auto' },
  )

  // 5. decide：default 高危 → 待审批，超时默认拒绝，无人值守不永久挂起。
  const pending = decide({ mode: 'default', capability: 'file' })
  assert.equal(pending.allowed, false)
  assert.equal(pending.needsApproval, true)
  assert.equal(pending.reason, 'awaiting-approval')
  assert.equal(pending.defaultAction, 'reject', 'default 分支必须默认拒绝')
  assert.equal(pending.timeoutMs, 30000, '缺省审批超时应为 30000ms')
  assert.equal(typeof pending.timeoutMs, 'number', '审批超时必须是数字（可设定时器收敛）')

  // 自定义超时被采纳；0 回落到 30000（|| 语义）。
  assert.equal(decide({ mode: 'default', capability: 'exec', approvalTimeoutMs: 5000 }).timeoutMs, 5000)
  assert.equal(decide({ mode: 'default', capability: 'exec', approvalTimeoutMs: 0 }).timeoutMs, 30000)

  // 非法模式归一为 default，高危同样走待审批（带超时与默认拒绝）。
  const badMode = decide({ mode: 'ADMIN', capability: 'shell' })
  assert.equal(badMode.reason, 'awaiting-approval')
  assert.equal(badMode.needsApproval, true)
  assert.equal(badMode.defaultAction, 'reject')
  assert.equal(typeof badMode.timeoutMs, 'number')

  // 6. 放行优先级：bypass > full-access > peer-granted > auto > default。
  assert.equal(decide({ mode: 'bypass', capability: 'file', peerGranted: false }).reason, 'bypass')
  assert.equal(decide({ mode: 'full-access', capability: 'file', peerGranted: true }).reason, 'full-access')
  assert.equal(decide({ mode: 'auto', capability: 'file', peerGranted: true }).reason, 'peer-granted')
  assert.equal(decide({ mode: 'default', capability: 'file', peerGranted: false }).reason, 'awaiting-approval')

  // 7. applyApproval：批准 / 拒绝。
  assert.deepEqual(
    applyApproval(pending, true),
    { allowed: true, needsApproval: false, reason: 'approved' },
  )
  assert.deepEqual(
    applyApproval(pending, false),
    { allowed: false, needsApproval: false, reason: 'rejected' },
  )
  assert.equal(applyApproval(pending, 'yes').reason, 'approved', 'approved 走真值分支')
  assert.equal(applyApproval(pending, 0).reason, 'rejected', '非真值走 rejected 分支')

  // 8. applyApproval：非审批决策原样透传（同一引用，不改字段）。
  const allowedDecision = decide({ mode: 'bypass', capability: 'shell' })
  assert.equal(applyApproval(allowedDecision, false), allowedDecision, '非审批决策应原样返回同一引用')
  const autoDecision = decide({ mode: 'auto', capability: 'file' })
  assert.deepEqual(applyApproval(autoDecision, true), autoDecision)
  assert.equal(applyApproval(undefined, true), undefined, '空决策应原样返回，不抛异常')

  // 9. 无人值守总断言：所有 default 高危决策都带超时与默认拒绝动作。
  for (const cap of HIGH_RISK_CAPABILITIES) {
    const d = decide({ mode: 'default', capability: cap })
    assert.ok(d.needsApproval === true && typeof d.timeoutMs === 'number' && d.defaultAction === 'reject',
      `${cap} 的 default 决策必须可超时收敛，不能永久挂起`)
  }

  console.log('PASS permission：四档模式 + 高危门禁 + 审批超时默认拒绝，无人值守不挂起')
}

main()
