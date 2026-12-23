/**
 * 回落条件可解释 —— 结果对象字段契约与回归测试。
 *
 * 借鉴 ds-harness-remote「回落只允许两个条件，且必须说清是哪一种」：
 * 派活结果必须能自证「为什么回退 / 为什么失败」，不能只给一个裸 ok:false。
 *
 * 本文件覆盖"现有实现已满足"的四类可解释字段：
 *   1. 模型回退 → fallbackUsed:true + attemptedModels:string[]（host/executor.js 成功分支）
 *   2. 离线排队 → queued:true（host/daemon.js queueInvoke 超时结果）
 *   3. 超时     → code:'timeout'
 *   4. 取消     → code:'cancelled'
 *
 * 尚未实现的"传输回退原因"字段只在文末 TODO 块登记契约，不写假断言。
 * 本文件只定义契约 + 测试，不改任何核心实现（由 lead 接入）。
 *
 * 用法: node test/fallback-reason.mjs
 */
import assert from 'node:assert/strict'
import { createAgentExecutor } from '../host/executor.js'
import { FederationDaemon } from '../host/daemon.js'
import { createLoopbackHub } from '../host/transport.js'

// ─────────────────────────────────────────────────────────────
// 1. 可解释字段契约定义：每种回退/失败语义 → 结果上必带的字段与类型。
//    这是 lead 接入核心实现时要对齐的字段口径，测试据此断言真实结果。
// ─────────────────────────────────────────────────────────────
const EXPLAINABILITY_CONTRACT = {
  // 模型回退：第 2+ 个候选成功时，标记 fallbackUsed 并列出按序尝试过的模型。
  modelFallback: {
    fallbackUsed: { type: 'boolean', equals: true },
    attemptedModels: { type: 'array', items: 'string', minLength: 2 },
  },
  // 离线排队：目标不在线而入队时，结果携带 queued:true。
  offlineQueue: {
    queued: { type: 'boolean', equals: true },
  },
  // 超时：端到端 / agent 超时收敛成固定码 timeout。
  timeout: {
    code: { type: 'string', equals: 'timeout' },
  },
  // 取消：本机取消收敛成固定码 cancelled。
  cancelled: {
    code: { type: 'string', equals: 'cancelled' },
  },
}

/** 断言某个真实结果对象满足契约条件里声明的全部可解释字段。 */
function assertExplains(condition, result, label) {
  const fields = EXPLAINABILITY_CONTRACT[condition]
  assert.ok(fields, `契约缺少条件: ${condition}`)
  for (const [name, rule] of Object.entries(fields)) {
    assert.ok(name in result, `${label}: 结果缺少可解释字段 ${name}`)
    const value = result[name]
    if (rule.type === 'array') {
      assert.ok(Array.isArray(value), `${label}: ${name} 应为数组`)
    } else {
      assert.equal(typeof value, rule.type, `${label}: ${name} 应为 ${rule.type}`)
    }
    if (rule.items === 'string') {
      assert.ok(value.every(x => typeof x === 'string'), `${label}: ${name} 元素应全为字符串`)
    }
    if (rule.minLength !== undefined) {
      assert.ok(value.length >= rule.minLength, `${label}: ${name} 至少 ${rule.minLength} 项`)
    }
    if (rule.equals !== undefined) {
      assert.equal(value, rule.equals, `${label}: ${name} 应等于 ${rule.equals}`)
    }
  }
}

function testContractShape() {
  // 契约恰好覆盖约定的四种条件（实现方不能悄悄少一种或加一种而不更新契约）。
  assert.deepEqual(Object.keys(EXPLAINABILITY_CONTRACT).sort(),
    ['cancelled', 'modelFallback', 'offlineQueue', 'timeout'])
  // 每种条件至少声明一个字段，避免空契约。
  for (const [condition, fields] of Object.entries(EXPLAINABILITY_CONTRACT)) {
    assert.ok(Object.keys(fields).length > 0, `${condition}: 契约字段不应为空`)
  }
  console.log('PASS 契约定义：四类可解释条件字段齐备')
}

// ── stub agentLoop ────────────────────────────────────────────
const assistantEvent = text => ({
  data: { type: 'assistant/message', message: { content: [{ type: 'text', text }] } },
})

/**
 * 按 model 决定行为的 stub。
 * behavior: Map<model, 'ok'|'create-fail'|'runtime-fail'|'timeout'>
 * traces.creates 记录实际尝试顺序；runtime-fail 的 session 仍带一段正文，
 * 用来验证"失败尝试不 emit"（若错误实现在失败时 emit，就会漏出 PARTIAL 文本）。
 */
function makeStubCtx(behavior, traces) {
  return {
    agentLoop: {
      async create(id, options) {
        const model = options.model
        traces.creates.push(model)
        const mode = behavior.get(model) ?? 'ok'
        if (mode === 'create-fail') throw new Error('model create failed at /secret/host/path')
        return {
          ctx: { tools: { restrict() {} }, systemPrompt: { section() {} } },
          id,
          followup() {},
          async whenIdle() {
            if (mode === 'runtime-fail') throw new Error('provider error at /secret/path')
            if (mode === 'timeout') throw new Error('agent-timeout')
          },
          abort() {},
          session: {
            ownEvents() {
              if (mode === 'runtime-fail') return [assistantEvent('PARTIAL:' + model)]
              return [assistantEvent('OK:' + model)]
            },
          },
        }
      },
      abort() {},
    },
  }
}

async function runExecutor(behavior, chain, params = {}, signal) {
  const traces = { creates: [] }
  const exec = createAgentExecutor(makeStubCtx(behavior, traces), { modelChain: chain })
  const chunks = []
  const outcome = await exec.run(
    {
      callId: 'c-' + Math.random().toString(36).slice(2),
      capability: 'agent',
      params: { prompt: 'task', ...params },
    },
    ev => chunks.push(ev),
    signal,
  )
  return { traces, chunks, outcome }
}

// 2. 真实跑一次 createAgentExecutor：A create 抛错 → B 成功。
//    证明现有实现已满足"模型回退可解释"，并断言失败尝试不 emit 重复 chunk。
async function testModelFallbackExplainability() {
  const chain = [
    { provider: 'p1', model: 'A' },
    { provider: 'p2', model: 'B' },
  ]
  const { traces, chunks, outcome } = await runExecutor(new Map([['A', 'create-fail']]), chain)

  assert.equal(outcome.ok, true, '回退后第二个模型应成功')
  assert.deepEqual(traces.creates, ['A', 'B'], '应按链顺序尝试 A 后 B')
  assertExplains('modelFallback', outcome.result, 'modelFallback/create-fail')
  assert.deepEqual(outcome.result.attemptedModels, ['p1/A', 'p2/B'], 'attemptedModels 应含失败与成功两者')
  assert.equal(outcome.result.text, 'OK:B')

  // 3. 失败尝试不 emit：只有最终成功的 B 产生一个 chunk，且绝不含 A 的正文。
  assert.equal(chunks.length, 1, '只在最终成功 emit 一次，失败尝试不 emit')
  assert.deepEqual(chunks.map(c => c.text), ['OK:B'], '不应出现重复/失败尝试的 chunk')

  // runtime-error 的失败尝试即使 session 里已有正文，也不得 emit。
  const partial = await runExecutor(new Map([['A', 'runtime-fail']]), chain)
  assert.equal(partial.outcome.ok, true)
  assert.deepEqual(partial.traces.creates, ['A', 'B'])
  assertExplains('modelFallback', partial.outcome.result, 'modelFallback/runtime-fail')
  assert.deepEqual(partial.chunks.map(c => c.text), ['OK:B'], '失败尝试的 PARTIAL 正文不得 emit')
  assert.ok(!partial.chunks.some(c => c.text.includes('PARTIAL')), '不得漏出失败尝试的正文')

  // 首尝即成功时不应标记回退（保证 fallbackUsed 语义干净、可解释）。
  const first = await runExecutor(new Map(), chain)
  assert.equal(first.outcome.result.fallbackUsed, undefined, '未回退时不应有 fallbackUsed')

  console.log('PASS 模型回退可解释：fallbackUsed+attemptedModels 齐备，失败尝试不 emit 重复 chunk')
}

// 4. 超时 / 取消：真实结果收敛成固定码。
async function testTimeoutAndCancelled() {
  const chain = [{ provider: 'p1', model: 'A' }, { provider: 'p2', model: 'B' }]

  const timed = await runExecutor(new Map([['A', 'timeout']]), chain)
  assert.equal(timed.outcome.ok, false)
  assertExplains('timeout', timed.outcome, 'timeout')
  assert.equal(timed.chunks.length, 0, '超时不 emit')
  assert.deepEqual(timed.traces.creates, ['A'], 'timeout 不触发模型回退')

  const cancelled = await runExecutor(new Map(), chain, {}, { aborted: true })
  assert.equal(cancelled.outcome.ok, false)
  assertExplains('cancelled', cancelled.outcome, 'cancelled')
  assert.deepEqual(cancelled.traces.creates, [], '取消时不创建 agent')

  console.log('PASS 固定码：timeout / cancelled 均可解释且不回退')
}

// 5. 离线排队：真实跑 daemon.queueInvoke，超时结果带 queued:true。
function makeOfflineDaemon() {
  // 不调用 start()：loopback 的 knownPeers() 为空 → target 视为离线 → 走 queueInvoke。
  const hub = createLoopbackHub()
  return new FederationDaemon({
    identity: { id: 'local', name: 'local', capabilities: [] },
    transport: hub.transport('local'),
    queueOffline: true,
    invokeTimeoutMs: 40,
  })
}

async function testOfflineQueueExplainability() {
  const daemon = makeOfflineDaemon()
  const result = await daemon.invoke(
    { callId: 'q-timeout', target: 'offline-peer', capability: 'agent', params: { prompt: 'hi' } },
    () => {},
  )
  assert.equal(result.ok, false)
  assertExplains('offlineQueue', result, 'offlineQueue/timeout')
  assert.equal(result.code, 'timeout', '排队超时仍收敛成 timeout 固定码')
  await daemon.close()

  // 排队中被取消 → code:'cancelled'（与在途取消同口径）。
  const daemon2 = makeOfflineDaemon()
  const pending = daemon2.invoke(
    { callId: 'q-cancel', target: 'offline-peer', capability: 'agent' },
    () => {},
  )
  await Promise.resolve()
  assert.equal(daemon2.cancel('q-cancel'), true, '应能取消排队中的派活')
  const cancelled = await pending
  assertExplains('cancelled', cancelled, 'offlineQueue/cancelled')
  await daemon2.close()

  console.log('PASS 离线排队可解释：queued:true，排队超时 timeout / 取消 cancelled')
}

// ─────────────────────────────────────────────────────────────
// 传输层回退原因随结果回传（已由 lead 实现）：本架构每台 daemon 单一传输，
// 真实的「发送回落」是对端离线时从直连退回离线队列（daemon.queueInvoke）。
// 字段契约：transportFallback = {from, to, reason} | undefined，reason 走固定码白名单。
// ─────────────────────────────────────────────────────────────
async function testTransportFallbackExplainability() {
  // 对端离线 + queueOffline → 超时结果带 transportFallback（直连→离线队列）。
  const daemon = makeOfflineDaemon()
  const result = await daemon.invoke(
    { callId: 'fb-timeout', target: 'offline-peer', capability: 'agent', params: { prompt: 'hi' } },
    () => {},
  )
  assert.equal(result.ok, false)
  assert.ok(result.transportFallback, '离线回退结果必须带 transportFallback')
  assert.deepEqual(Object.keys(result.transportFallback).sort(), ['from', 'reason', 'to'])
  assert.equal(result.transportFallback.from, 'direct')
  assert.equal(result.transportFallback.to, 'offline-queue')
  assert.equal(result.transportFallback.reason, 'peer-offline')
  assert.ok(!JSON.stringify(result.transportFallback).includes('/'), 'reason 不回显宿主路径')
  await daemon.close()

  // 未回退的普通成功派活不带 transportFallback（正交缺省）。
  const okExec = createAgentExecutor(
    { agentLoop: { create: async id => ({ id, followup() {}, async whenIdle() {}, session: { ownEvents: () => [
      { data: { type: 'assistant/message', message: { content: [{ type: 'text', text: 'OK' }] } } },
    ] } }) } },
    {},
  )
  const ok = await okExec.run({ callId: 'no-fb', capability: 'agent', params: { prompt: 'hi' } }, () => {})
  assert.equal(ok.transportFallback, undefined, '无回退时 transportFallback 缺省')

  console.log('PASS 传输回退可解释：transportFallback={from,to,reason} 固定码，未回退缺省')
}

async function main() {
  testContractShape()
  await testModelFallbackExplainability()
  await testTimeoutAndCancelled()
  await testOfflineQueueExplainability()
  await testTransportFallbackExplainability()
  console.log('PASS fallback-reason：五类可解释字段契约全部满足（含传输回退）')
}

main().catch(err => { console.error('FAIL', err); process.exitCode = 1 })
