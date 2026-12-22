/**
 * 0.0.28 超时、进度可见、运行期续时与通用自举回归（B + D1 + D2 + E + rememberSession）：
 *   1. 单次 timeoutMs 随 invoke 帧发往对端并传给 executor，含夹紧/默认回落
 *   2. taskProgress / statusSnapshot / queryStatus 暴露 chunkCount、deadlineMs、remainingMs 等
 *   3. invoke-extend 在途续时跨过原 deadline 完成；越界/非原派活方/已结算拒绝
 *   4. 通用本机自举只报布尔标记与本机提示，不写死主机/盘符/路径
 *   5. wait:false 后台成功同样写 rememberSession（装配层静态守）
 *
 * 用法: node test/dispatch-progress.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { FederationDaemon } from '../host/daemon.js'
import { createLoopbackHub } from '../host/transport.js'
import { FED_DENIED_TOOLS } from '../host/executor.js'
import { bootstrapLocalEnvironment, collectEnvironment } from '../host/environment.js'

const TMP = mkdtempSync(path.resolve('.fed-progress-'))
const wait = ms => new Promise(r => setTimeout(r, ms))

function makePair({ executorA, executorB, timeoutMs = 3000 } = {}) {
  const hub = createLoopbackHub()
  const a = new FederationDaemon({
    identity: { id: 'A', name: 'A' },
    transport: hub.transport('A'),
    executor: executorA,
    idempotencyDir: path.join(TMP, 'idem-a'),
    invokeTimeoutMs: timeoutMs,
  })
  const b = new FederationDaemon({
    identity: { id: 'B', name: 'B' },
    transport: hub.transport('B'),
    executor: executorB,
    idempotencyDir: path.join(TMP, 'idem-b'),
    invokeTimeoutMs: timeoutMs,
  })
  return { a, b, hub }
}

/** 按 deadline 运行的 stub executor：支持 chunk 推流与可重置 deadline。 */
function slowExecutor(record) {
  return {
    async run(request, emit) {
      record.request = request
      emit({ kind: 'chunk', text: 'step-1' })
      await wait(120)
      emit({ kind: 'chunk', text: 'step-2' })
      const deadlineMs = () => request.deadline?.ms ?? (Date.now() + 90000)
      while (Date.now() < deadlineMs()) {
        if (Date.now() - record.startedAt >= record.finishAfterMs) break
        await wait(50)
      }
      if (Date.now() >= deadlineMs()) return { ok: false, code: 'timeout' }
      return { ok: true, result: { text: 'DONE', sessionId: 'fed-stub-session' } }
    },
  }
}

const daemons = []
try {
  // ── 1 & 2. 单次 timeoutMs 透传 + 进度字段 ──
  {
    const rec = { startedAt: Date.now(), finishAfterMs: 900 }
    const { a, b } = makePair({
      executorB: {
        async run(request, emit) {
          rec.request = request
          rec.startedAt = Date.now()
          emit({ kind: 'chunk', text: 'chunk-A' })
          await wait(80)
          emit({ kind: 'chunk', text: 'chunk-B' })
          await wait(600)
          return { ok: true, result: { text: 'OK', sessionId: 'fed-s1' } }
        },
      },
    })
    daemons.push(a, b)
    await a.start(); await b.start()
    const callId = 'disp-timeout-1'
    const emitChunks = []
    const p = a.invoke({
      target: 'B', capability: 'agent', callId,
      params: { prompt: 'x' }, timeoutMs: 5000,
    }, ev => emitChunks.push(ev))
    await wait(220)
    assert.equal(rec.request.timeoutMs, 5000, '对端 executor 收到单次 timeoutMs')
    assert.ok(rec.request.deadline?.ms > Date.now(), '对端 executor 收到 deadline 对象')
    const snap = a.statusSnapshot(callId)[0]
    assert.ok(snap, '在途进度快照可见')
    assert.ok(snap.chunkCount >= 1, 'chunkCount 递增')
    assert.ok(snap.deadlineMs && snap.remainingMs > 0, 'deadlineMs/remainingMs 可见')
    assert.equal(snap.timeoutMs, 5000, 'timeoutMs 反映单次覆盖')
    const remote = await a.queryStatus('B', callId)
    assert.ok(remote.ok && remote.tasks[0]?.chunkCount >= 1, 'pull 帧带回进度字段')
    const res = await p
    assert.equal(res.ok, true, '单次覆盖下正常完成')
    assert.equal(emitChunks.length, 2, 'chunk 事件透传给派活方')

    // 不传/越界 timeoutMs 回落默认
    const call2 = a.invoke({
      target: 'B', capability: 'agent', callId: 'disp-timeout-2',
      params: { prompt: 'x' }, timeoutMs: 10,
    }, () => {})
    await wait(120)
    assert.equal(rec.request.timeoutMs, undefined, '越界 timeoutMs 不发往对端')
    assert.ok(rec.request.deadline.ms <= Date.now() + 3000 + 200, '越界值回落默认 3000ms')
    await call2
  }

  // ── 3. D2 运行期续时 ──
  {
    const rec = { startedAt: 0, finishAfterMs: 1500 }
    const execB = () => {
      const e = slowExecutor(rec)
      return {
        async run(request, emit) {
          rec.startedAt = Date.now()
          return e.run(request, emit)
        },
      }
    }
    const { a, b, hub } = makePair({ executorB: execB(), timeoutMs: 3000 })
    const c = new FederationDaemon({
      identity: { id: 'C', name: 'C' },
      transport: hub.transport('C'),
      idempotencyDir: path.join(TMP, 'idem-c'),
      invokeTimeoutMs: 3000,
    })
    daemons.push(a, b, c)
    await a.start(); await b.start(); await c.start()
    const callId = 'disp-extend-1'
    const p = a.invoke({
      target: 'B', capability: 'agent', callId,
      params: { prompt: 'x' }, timeoutMs: 1000,
    }, () => {})
    await wait(250)
    const ext = await a.queryExtend('B', callId, 3000)
    assert.equal(ext.ok, true, '在途续时被对端确认')
    assert.equal(ext.extendedCount, 1, '续时次数递增')
    assert.ok(ext.deadlineMs > Date.now() + 1000, 'deadline 被顺延')
    // 越权、越界、未知 callId 拒绝
    const other = await c.queryExtend('B', callId, 1000)
    assert.equal(other.ok, false, '非原派活方不得续时')
    assert.equal(other.code, 'invalid-params')
    assert.equal((await a.queryExtend('B', callId, 100)).code, 'invalid-params', '小于 1000ms 拒绝')
    assert.equal((await a.queryExtend('B', 'no-such-call', 1000)).code, 'invalid-params', '未知 callId 拒绝')
    const res = await p
    assert.equal(res.ok, true, '续时后跨过原 1000ms deadline 正常完成')
    assert.equal((await a.queryExtend('B', callId, 1000)).ok, false, '已结算任务不可复活')
  }

  // ── 4. E 通用本机自举（不固化路径/主机） ──
  {
    const boot = bootstrapLocalEnvironment({
      tools: ['node', 'rustc'], pathValue: '/example/path', writeCache: false,
    })
    assert.equal(boot.bootstrapReady, true)
    assert.ok(typeof boot.hint === 'string' && boot.hint.includes('node'), '提示含探测结果')
    assert.ok(!/[A-Za-z]:\\/.test(boot.hint) && !boot.hint.includes('/example/path'),
      '提示不含主机绝对路径')
    const env = collectEnvironment({ bootstrapReady: true, tools: ['node'] })
    assert.equal(env.bootstrapReady, true, 'hello 画像只报布尔标记')
    assert.ok(!JSON.stringify(env).includes('/example/path'), '画像不含任何路径')
    assert.ok(FED_DENIED_TOOLS.includes('federation_extend'), '派活会话禁反向续时')
  }

  // ── 5. rememberSession 后台成功修复（装配层静态守） ──
  {
    const src = readFileSync('index.js', 'utf8')
    assert.ok(
      /rememberAsyncResult[\s\S]{0,400}rememberSession\(target, value\.sessionId, callId/.test(src),
      '后台成功结算路径补写 rememberSession',
    )
  }

  console.log('PASS — B 单次超时透传 / D1 进度字段 / D2 运行期续时 / E 通用自举 / rememberSession')
} finally {
  for (const d of daemons) await d.close()
  rmSync(TMP, { recursive: true, force: true })
}
