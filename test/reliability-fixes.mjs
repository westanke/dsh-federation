/**
 * 0.0.27 全量可靠性修正回归（7 项核心 + 3 项补充）：
 *   1. HMR/卸载在途收尾（reload-interrupted 结算落盘 + 入站幂等记录）
 *   2. 结算默认落盘、迟到 invoke-done 回填、invoke-reconcile 主动核对
 *   3. 每 target 串行队列下移 daemon 入站层（含状态查询不排队）
 *   4. 跨节点结果索引帧 invoke-results-query / resp
 *   5. acceptance 严格验收（acceptance-incomplete + missing）
 *   6. allowedEffects 分级（profile-write）与 fail-closed 守卫
 *   7. 派活前契约能力门控（checkDispatchFeatures）与回执发起端时钟
 *
 * 用法: node test/reliability-fixes.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import path from 'node:path'
import { FederationDaemon } from '../host/daemon.js'
import { createLoopbackHub } from '../host/transport.js'
import { IdempotencyStore } from '../host/idempotency.js'
import { createAgentExecutor, deniedToolsFor, installFedExecutionGuards, validateAcceptance } from '../host/executor.js'
import { checkDispatchFeatures, ADVERTISED_CAPABILITIES } from '../host/capabilities.js'
import { createTargetQueue } from '../host/target-queue.js'
import { normalizeDispatcherClock } from '../index.js'

const TMP = mkdtempSync(path.resolve('.fed-reliability-'))
const wait = ms => new Promise(r => setTimeout(r, ms))

function makePair({ executorA, executorB, timeoutMs = 3000 } = {}) {
  const hub = createLoopbackHub()
  const settledA = []
  const lateA = []
  const auditA = []
  const auditB = []
  const a = new FederationDaemon({
    identity: { id: 'A', name: 'A' },
    transport: hub.transport('A'),
    executor: executorA,
    idempotencyDir: path.join(TMP, 'idem-a'),
    invokeTimeoutMs: timeoutMs,
    onSettled: info => settledA.push(info),
    onLateResult: info => lateA.push(info),
    audit: { record: (event, detail) => auditA.push({ event, ...detail }) },
  })
  const b = new FederationDaemon({
    identity: { id: 'B', name: 'B' },
    transport: hub.transport('B'),
    executor: executorB,
    idempotencyDir: path.join(TMP, 'idem-b'),
    invokeTimeoutMs: timeoutMs,
    audit: { record: (event, detail) => auditB.push({ event, ...detail }) },
  })
  return { a, b, hub, settledA, lateA, auditA, auditB }
}

try {
  // ── 1. 默认幂等落盘 + HMR/卸载在途收尾 ──
  const defaultDaemon = new FederationDaemon({
    identity: { id: 'D', name: 'D' },
    transport: createLoopbackHub().transport('D'),
    idempotencyDir: undefined,
  })
  assert.equal(defaultDaemon.idem.enabled, false, 'daemon 自身默认纯内存，持久化目录由宿主装配层注入')
  const indexSrc0 = (await import('node:fs')).readFileSync('index.js', 'utf8')
  assert.ok(indexSrc0.includes("path.resolve('var/federation-idem')"), '插件装配层默认落盘 var/federation-idem')
  await defaultDaemon.close()

  {
    const { a, b, settledA } = makePair({
      executorB: { async run() { return await new Promise(() => {}) } }, // 永不结算，模拟 HMR 打断
    })
    await a.start()
    await b.start()
    const pending = a.invoke({ callId: 'call-reload', target: 'B', capability: 'agent', params: { prompt: 'x' } }, () => {})
    await wait(30)
    await a.close('reload-interrupted')
    const res = await pending
    assert.equal(res.code, 'reload-interrupted', '卸载在途任务收敛为 reload-interrupted')
    assert.equal(res.reloadInterrupted, true)
    const settled = settledA.find(s => s.callId === 'call-reload')
    assert.equal(settled?.result?.code, 'reload-interrupted', '在途中断结算写 onSettled 钩子')
    await b.close('reload-interrupted')
    const scopedKey = [...b.idem.records.keys()].find(k => b.idem.ownerOf(k) === 'A')
    const replay = scopedKey ? b.idem.check(scopedKey, 'A') : null
    assert.equal(replay?.code, 'reload-interrupted', '入站幂等表按来源 peer 命名空间落 reload-interrupted，对端重放可查')
    assert.equal(replay?.reloadInterrupted, true)
    assert.equal(scopedKey ? b.idem.check(scopedKey, 'C') : null, null, '跨 peer 不可查到 A 的结算')
  }
  console.log('PASS #1 HMR/卸载在途收尾：明确失败码 + 结果表钩子 + 入站幂等落盘')

  // ── 2. 迟到 invoke-done 回填 + invoke-reconcile 主动核对 ──
  {
    const { a, b, lateA } = makePair({
      timeoutMs: 40,
      executorB: {
        async run() {
          await wait(120) // 慢于 A 的 40ms 超时，制造迟到结算
          return { ok: true, result: { text: 'LATE_OK', sessionId: 'fed-late' } }
        },
      },
    })
    await a.start()
    await b.start()
    const res = await a.invoke({
      callId: 'call-late', target: 'B', capability: 'agent',
      idempotencyKey: 'late-key', params: { prompt: 'x' },
    }, () => {})
    assert.equal(res.code, 'timeout', 'A 本地等待超时')
    await wait(160)
    assert.equal(lateA.length, 1, '迟到 invoke-done 触发回填钩子')
    assert.equal(lateA[0].result.ok, true)
    assert.equal(lateA[0].result.result.text, 'LATE_OK')
    const rec = await a.queryReconcile('B', { callId: 'call-late', idempotencyKey: 'late-key' })
    assert.equal(rec.ok, true)
    assert.equal(rec.settled?.ok, true, 'invoke-reconcile 无需重派即可从对端幂等表补回结算')
    const remote = await a.queryRemoteResults('B', 10)
    assert.equal(remote.ok, true)
    assert.ok(remote.rows.some(r => r.callId === 'call-late' && r.status === 'ok'), '跨节点结果索引可查')
    await a.close()
    await b.close()
  }
  console.log('PASS #2/#4 迟到回填 + reconcile 核对 + 跨节点结果索引')

  // ── 3. 串行队列下移 daemon 入站层 + 状态查询不排队 ──
  {
    let active = 0
    let peak = 0
    const { a, b } = makePair({
      timeoutMs: 5000,
      executorB: {
        async run(request, emit) {
          active++
          peak = Math.max(peak, active)
          await wait(60)
          emit({ kind: 'chunk', text: request.params.prompt })
          active--
          return { ok: true, result: { text: request.params.prompt } }
        },
      },
    })
    await a.start()
    await b.start()
    const results = await Promise.all([
      a.invoke({ callId: 'q1', target: 'B', capability: 'agent', params: { prompt: 'one' } }, () => {}),
      a.invoke({ callId: 'q2', target: 'B', capability: 'agent', params: { prompt: 'two' } }, () => {}),
      a.invoke({ callId: 'q3', target: 'B', capability: 'agent', params: { prompt: 'three' } }, () => {}),
    ])
    assert.ok(results.every(r => r.ok), '并发派活全部成功')
    assert.equal(peak, 1, '入站单键串行：同一目标侧不并发执行 executor')
    const status = await a.queryStatus('B', undefined, 1000)
    assert.equal(status.ok, true, '排队期间进度查询仍可返回')
    await a.close()
    await b.close()
  }
  console.log('PASS #3 串行队列下移 daemon 入站：峰值 1 + 进度查询不阻塞')

  // ── 4. queueOnTarget 纯函数满队列回 busy ──
  {
    const q = createTargetQueue(1, 4)
    let release
    const gate = new Promise(r => { release = r })
    const p = q.run('X', async () => { await gate; return 1 })
    const full = await q.run('X', async () => 2)
    assert.equal(full.code, 'busy', '满队列回固定码 busy')
    release()
    assert.equal(await p, 1)
  }

  // ── 5. acceptance 严格验收 ──
  {
    const check = validateAcceptance({ reportSent: true, version: '' }, ['reportSent', 'version'])
    assert.equal(check.ok, false)
    assert.deepEqual(check.missing, ['version'], '空值视为缺失')
    assert.equal(validateAcceptance(null, ['reportSent']).ok, false, '无 JSON 验收块视为未完成')
    assert.equal(validateAcceptance({ reportSent: true, version: '0.0.27' }, ['reportSent', 'version']).ok, true)

    const body = '正文\n```json\n{"reportSent":true}\n```'
    const stubAgent = {
      id: 'fed-strict',
      ctx: { tools: { restrict() {} }, systemPrompt: { section() {} } },
      followup() {},
      async whenIdle() {},
      session: { ownEvents: () => [{ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: body }] } } }] },
    }
    const executor = createAgentExecutor({ agentLoop: { async create() { return stubAgent } } }, {})
    const strict = await executor.run({
      capability: 'agent',
      params: { prompt: 'do', fedAcceptance: ['reportSent', 'version'], fedAcceptanceStrict: true },
    }, () => {})
    assert.equal(strict.ok, false)
    assert.equal(strict.code, 'acceptance-incomplete')
    assert.deepEqual(strict.missing, ['version'])
  }
  console.log('PASS #5 acceptance 严格验收：缺失字段判 acceptance-incomplete + missing')

  // ── 6. allowedEffects 分级 + fail-closed 守卫 ──
  {
    const pw = deniedToolsFor('profile-write')
    assert.ok(pw.includes('plugin_manager') && pw.includes('adb_sh'), 'profile-write 禁装包/禁宿主 shell')
    assert.ok(!pw.includes('write'), 'profile-write 仍允许工作区文件写入')
    const guard = installFedExecutionGuards({ ctx: {} }, 'read-only')
    assert.equal(guard.degraded, true, 'restrict 缺席时守卫降级标记')
    assert.equal(guard.installed, false)

    const events = []
    const ctx = { agentLoop: { async create() { return { id: 'fed-guard', followup() {}, async whenIdle() {} } } } }
    const executor = createAgentExecutor(ctx, { onGuardFailure: (event, d) => events.push({ event, ...d }) })
    const denied = await executor.run({ capability: 'agent', params: { prompt: 'x', fedAllowedEffects: 'read-only' } }, () => {})
    assert.equal(denied.ok, false)
    assert.equal(denied.code, 'capability-forbidden', '非 full 且硬守卫缺席时 fail-closed')
    assert.equal(events[0]?.event, 'fed-guard-degraded', '守卫软降级写审计')
    const allowed = await executor.run({ capability: 'agent', params: { prompt: 'x', fedAllowedEffects: 'full' } }, () => {})
    assert.equal(allowed.ok, false) // stub 无正文 → runtime-error，但不应被 fail-closed 提前拦
    assert.equal(allowed.code, 'capability-forbidden', '测试版 full 授权在硬守卫缺席时同样 fail-closed')

    // tools.guard 兜底：restrict 缺席时仍能装执行期硬拒绝，保证内核缺乏 restrict 时功能完整。
    const guardCalls = []
    const fallback = installFedExecutionGuards({
      ctx: { tools: { guard: fn => guardCalls.push(fn) } },
    }, 'full')
    assert.equal(fallback.installed, true)
    assert.equal(fallback.degraded, false)
    assert.equal(fallback.reason, 'tools.guard fallback')
    assert.match(guardCalls[0]({ name: 'federation_dispatch' }), /denied/, 'full 授权仍硬禁反向派活')
    assert.equal(guardCalls[0]({ name: 'bash' }), undefined, 'full 授权允许 bash')
  }
  console.log('PASS #6 allowedEffects 分级 + 守卫 fail-closed 与审计')

  // ── 7. 派活前契约门控 + 回执时钟口径 ──
  {
    assert.equal(checkDispatchFeatures(ADVERTISED_CAPABILITIES, {
      acceptance: ['ok'], acceptanceStrict: true, allowedEffects: 'read-only',
    }).ok, true)
    const oldPeer = ['agent-v1', 'file-v1', 'room-v1', 'echo-v1', 'status-v1']
    assert.deepEqual(checkDispatchFeatures(oldPeer, { sessionId: 'fed-1', acceptance: ['ok'] }).missing, ['dispatch-v2'])
    assert.equal(checkDispatchFeatures(oldPeer, { prompt: 'x' }).ok, true)
    const indexSrc = (await import('node:fs')).readFileSync('index.js', 'utf8')
    assert.ok(indexSrc.includes('remoteStartedAt: result.result.startedAt'), '对端时钟另放 remote* 字段')
    assert.ok(indexSrc.includes('startedAt: isoTime(startedAt)'), '回执主时间取发起端时钟')
  }
  console.log('PASS #7 capability gate + 发起端时钟统一')

  // ── 8. reconcile / 迟到回填的发起端时钟换算 ──
  {
    const remote = {
      ok: true,
      startedAt: '2026-12-22T14:35:59.000Z',
      startedAtText: '2026-12-22 22:35:59',
      endedAt: '2026-12-22T14:36:01.000Z',
      endedAtText: '2026-12-22 22:36:01',
      durationMs: 2000,
      result: { text: 'OK', startedAt: '2026-12-22T14:35:59.000Z' },
    }
    const now = Date.now()
    const out = normalizeDispatcherClock(remote, now - 5000)
    assert.equal(out.remoteStartedAt, remote.startedAt, '对端开始时间保留在 remoteStartedAt')
    assert.equal(out.remoteEndedAt, remote.endedAt, '对端完成时间保留在 remoteEndedAt')
    assert.equal(Date.parse(out.startedAt), now - 5000, '主开始时间换算为发起端时钟')
    assert.equal(out.durationMs, Date.parse(out.endedAt) - Date.parse(out.startedAt), 'durationMs 与发起端起止时间自洽')
    assert.ok(out.durationMs >= 5000 && out.durationMs <= 5010, 'durationMs 按发起端计算')
    assert.equal(out.result.startedAt, out.startedAt, 'result 内时间同步换算')
  }
  console.log('PASS #8 reconcile/迟到回填时钟换算：对端时间入 remote*，主时间统一发起端')

  assert.ok(existsSync(path.join(TMP, 'idem-b', 'idempotency.jsonl')), '幂等结算确实落盘')
  console.log('reliability-fixes: all assertions passed')
} finally {
  rmSync(TMP, { recursive: true, force: true })
}
