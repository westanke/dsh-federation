/**
 * 五项能力增强的端到端验证：
 *   1. 任务取消（daemon 层 loopback + REST 层）
 *   2. 流式派活 SSE（逐 chunk + done）
 *   3. 任务历史落盘（写入/过滤/统计/重启可读）
 *   4. 批量派活（多 target 聚合）
 *   5. 健康诊断（聚合状态）
 *
 * 临时目录用工作区内的 .fed-test-*，不写 /tmp（用户偏好）。
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { apply } from '../index.js'
import { FederationDaemon } from '../host/daemon.js'
import { createLoopbackHub } from '../host/transport.js'
import { InvokeStore } from '../host/invoke-store.js'

const sleep = ms => new Promise(r => setTimeout(r, ms))
const tempDirs = []
const makeDir = () => {
  const d = mkdtempSync(join(process.cwd(), '.fed-test-'))
  tempDirs.push(d)
  return d
}
const cleanup = () => { for (const d of tempDirs) rmSync(d, { recursive: true, force: true }) }

function mockRes() {
  return {
    statusCode: 0, headers: {}, body: '', ended: false,
    writeHead(code, headers) { this.statusCode = code; this.headers = headers },
    write(chunk) { this.body += chunk },
    end(chunk) { if (chunk) this.body += chunk; this.ended = true },
  }
}
function mockReq(url, body) {
  const req = new EventEmitter()
  req.url = url
  req.method = body === undefined ? 'GET' : 'POST'
  process.nextTick(() => {
    if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)))
    req.emit('end')
  })
  return req
}
function parseSSE(body) {
  return body.split('\n\n').filter(part => part.trim()).map(part => {
    const line = part.split('\n').find(l => l.startsWith('data: '))
    return line ? JSON.parse(line.slice(6)) : null
  }).filter(Boolean)
}
async function call(routes, path, body) {
  const pathname = path.split('?')[0]
  const handler = routes.get(pathname)
  assert.ok(handler, `未注册路由 ${pathname}`)
  const res = mockRes()
  await handler(mockReq(path, body), res)
  return JSON.parse(res.body || '{}')
}

// ── 1. daemon 层取消（loopback，慢执行器验证 AbortSignal 传导） ──
async function testDaemonCancel() {
  const hub = createLoopbackHub()
  let sawAbort = false
  const slowExecutor = {
    async run(request, emit, signal) {
      emit({ kind: 'chunk', text: 'started' })
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 5000)
        signal?.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
      })
      if (signal?.aborted) { sawAbort = true; return { ok: false, code: 'cancelled' } }
      return { ok: true, result: { text: 'done' } }
    },
  }
  const a = new FederationDaemon({
    identity: { id: 'A', name: 'A', capabilities: ['agent'] },
    transport: hub.transport('A'), executor: slowExecutor, invokeTimeoutMs: 10000,
  })
  const b = new FederationDaemon({
    identity: { id: 'B', name: 'B', capabilities: ['agent'] },
    transport: hub.transport('B'), executor: slowExecutor, invokeTimeoutMs: 10000,
  })
  await a.start(); await b.start()
  await sleep(60) // hello 握手
  const chunks = []
  const pending = a.invoke({ callId: 'cancel-1', target: 'B', capability: 'agent', params: {} },
    e => chunks.push(e))
  await sleep(50)
  assert.equal(pending instanceof Promise, true)
  assert.equal(a.cancel('cancel-1'), true, 'cancel 应命中在途调用')
  assert.equal(a.cancel('cancel-1'), false, '重复 cancel 应返回 false')
  const result = await pending
  assert.equal(result.ok, false)
  assert.equal(result.code, 'cancelled', '本地等待应立即以 cancelled 兑现')
  assert.ok(chunks.length >= 1, '取消前应已收到 chunk')
  await sleep(80)
  assert.equal(sawAbort, true, '对端执行器应收到 AbortSignal')
  assert.equal(b.runningInbound.has('cancel-1'), false, '对端在途表应已清理')
  await a.close(); await b.close()
  console.log('PASS daemon 取消：本地立即兑现 + 对端 AbortSignal 传导')
}

// ── 2. InvokeStore 落盘 / 过滤 / 统计 / 重启可读 ──
async function testInvokeStore() {
  const dir = makeDir()
  const store = new InvokeStore({ dir, maxLines: 5 })
  assert.equal(store.enabled, true)
  for (let i = 1; i <= 7; i++) {
    store.append({
      callId: `c${i}`, direction: i % 2 ? 'outbound' : 'inbound',
      target: i % 2 ? 'B' : 'A', capability: 'agent',
      startedAt: i, endedAt: i + 1, durationMs: 10 * i,
      status: i <= 5 ? 'ok' : 'failed', ...(i > 5 ? { code: 'timeout' } : {}),
      prompt: `prompt-${i}`, text: `text-${i}`,
    })
  }
  const all = store.read({ limit: 100 })
  assert.equal(all.length, 5, 'maxLines=5 应裁掉最旧两条')
  assert.equal(all[0].callId, 'c7', '最新在前')
  assert.equal(store.read({ direction: 'inbound' }).length, 2)
  assert.equal(store.read({ status: 'failed' }).length, 2)
  assert.equal(store.read({ target: 'B' }).length, 3)
  const stats = store.stats()
  assert.equal(stats.total, 5)
  assert.equal(stats.ok, 3)
  assert.equal(stats.failed, 2)
  // 重启可读
  const reopened = new InvokeStore({ dir, maxLines: 5 })
  assert.equal(reopened.read({ limit: 100 }).length, 5, '重启后历史仍在')
  // 无 dir 时禁用但不抛
  const memoryOnly = new InvokeStore({})
  assert.equal(memoryOnly.enabled, false)
  assert.deepEqual(memoryOnly.read(), [])
  console.log('PASS 任务历史：落盘/裁剪/过滤/统计/重启可读')
}

// ── 3~5. apply() REST 端到端（两个真实 daemon 经 TCP 互联） ──
async function withPair(fn) {
  const dirA = makeDir(); const dirB = makeDir()
  const routesA = new Map(); const routesB = new Map()
  const disposersA = []; const disposersB = []
  let agentDelayMs = 60
  const makeCtx = (routes, disposers) => ({
    logger: { info() {}, warn() {}, error() {} },
    effect(handler) { const dispose = handler(); disposers.push(dispose); return dispose },
    inject(deps, handler) {
      const scope = { systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} } }
      const dispose = handler(scope)
      disposers.push(dispose)
      return dispose
    },
    agentLoop: {
      async create(id) {
        return {
          ctx: { tools: { restrict() {} }, systemPrompt: { section() {} } },
          id,
          followup() {},
          async whenIdle() { await sleep(agentDelayMs) },
          session: {
            ownEvents() {
              return [{
                data: {
                  type: 'assistant/message',
                  message: { content: [{ type: 'text', text: `AGENT-OK-${id.slice(0, 4)}` }] },
                },
              }]
            },
          },
          abort() {},
        }
      },
      abort() {},
    },
    webServer: { register({ path, handler }) { routes.set(path, handler); return () => routes.delete(path) } },
  })
  apply(makeCtx(routesA, disposersA), {
    peerId: 'A', name: 'A', listenPort: 39131, listenHost: '127.0.0.1', transportMode: 'direct',
    allowedPeers: ['B'], invokeStoreDir: dirA, roomStoreDir: dirA,
  })
  apply(makeCtx(routesB, disposersB), {
    peerId: 'B', name: 'B', listenPort: 39132, listenHost: '127.0.0.1', transportMode: 'direct',
    allowedPeers: ['A'], dialHost: '127.0.0.1', dialPort: 39131,
    invokeStoreDir: dirB, roomStoreDir: dirB,
  })
  await sleep(250) // 两个 daemon 启动 + hello 握手
  try {
    await fn({ routesA, routesB, dirA, dirB, setDelay: ms => { agentDelayMs = ms } })
  } finally {
    // 真正执行 apply 注册的 cleanup：关 daemon / TCP server / dial 保活循环，避免进程挂住。
    for (const dispose of [...disposersA, ...disposersB]) {
      try { await dispose?.() } catch { /* 清理失败不阻断 */ }
    }
  }
}

async function testRestEnhancements() {
  await withPair(async ({ routesA, dirA, setDelay }) => {
    // 健康诊断
    const health = await call(routesA, '/federation/health')
    assert.equal(health.available, true)
    assert.equal(health.peerId, 'A')
    assert.ok(health.uptimeMs >= 0)
    assert.ok(health.peers.count >= 1, '应至少看到对端 B')
    assert.equal(typeof health.tasks.pending, 'number')
    assert.equal(health.invokeHistoryPersisted, true)
    console.log(`PASS 健康诊断：peer=${health.peers.count} uptime=${health.uptimeMs}ms`)

    // 流式派活 SSE
    const streamRes = mockRes()
    await routesA.get('/federation/invoke/stream')(
      mockReq('/federation/invoke/stream', {
        target: 'B', capability: 'agent', params: { prompt: 'stream-me' },
      }), streamRes)
    const events = parseSSE(streamRes.body)
    const start = events.find(e => e.kind === 'start')
    const chunks = events.filter(e => e.kind === 'chunk')
    const done = events.find(e => e.kind === 'done')
    assert.ok(start?.callId, 'start 应带真实 callId（供取消）')
    assert.ok(chunks.length >= 1, '应逐 chunk 推送')
    assert.equal(done?.ok, true)
    assert.ok(done.text.includes('AGENT-OK'), 'done 带完整结果')
    assert.equal(done.callId, start.callId)
    console.log(`PASS 流式派活 SSE：${chunks.length} chunks + done`)

    // 批量派活（两个 target 都是 B，各自独立结算）
    const batch = await call(routesA, '/federation/invoke/batch', {
      targets: ['B', 'B'], capability: 'agent', params: { prompt: 'batch' },
    })
    assert.equal(batch.results.length, 2)
    assert.equal(batch.anyOk, true)
    assert.ok(batch.results.every(r => r.target === 'B' && r.ok))
    console.log('PASS 批量派活：2 个 target 独立结算')

    // 任务历史：出站 3 条（1 流式 + 2 批量），入站由 B 记录（A 无入站）
    const history = await call(routesA, '/federation/invoke/history?limit=50')
    assert.equal(history.persisted, true)
    assert.ok(history.records.length >= 3, '应看到出站派活记录')
    assert.ok(history.records.every(r => r.direction === 'outbound'))
    assert.ok(history.stats.total >= 3)
    assert.equal(history.stats.failed, 0)
    // 过滤
    const filtered = await call(routesA, '/federation/invoke/history?limit=50&status=failed')
    assert.equal(filtered.records.length, 0)
    console.log(`PASS 任务历史：${history.records.length} 条出站记录 + 统计/过滤`)

    // REST 取消：拉长 agent 延迟，发起流后拿 callId 调 cancel
    setDelay(4000)
    const cancelStream = mockRes()
    const streamP = routesA.get('/federation/invoke/stream')(
      mockReq('/federation/invoke/stream', {
        target: 'B', capability: 'agent', params: { prompt: 'long-run' },
      }), cancelStream)
    await sleep(120) // 等 start 事件写出
    const started = parseSSE(cancelStream.body).find(e => e.kind === 'start')
    assert.ok(started?.callId, '取消测试需要 start.callId')
    const cancelled = await call(routesA, '/federation/invoke/cancel', { callId: started.callId })
    assert.equal(cancelled.ok, true, '取消应在在途时命中')
    await streamP
    const cancelEvents = parseSSE(cancelStream.body)
    const cancelDone = cancelEvents.find(e => e.kind === 'done')
    assert.equal(cancelDone?.code, 'cancelled', '流应以 cancelled 收敛')
    const notFound = await call(routesA, '/federation/invoke/cancel', { callId: started.callId })
    assert.equal(notFound.ok, false, '已结束的 callId 再取消应 404')
    console.log('PASS REST 取消：在途命中 + SSE 收敛 cancelled')

    // 取消也记入历史
    const afterCancel = await call(routesA, '/federation/invoke/history?limit=50')
    assert.ok(afterCancel.records.some(r => r.code === 'cancelled'), '取消记录应落盘')
  })
}

try {
  await testDaemonCancel()
  await testInvokeStore()
  await testRestEnhancements()
  console.log('\nALL ENHANCEMENT TESTS PASSED')
} catch (err) {
  console.error('FAILED:', err?.stack || err)
  process.exitCode = 1
} finally {
  cleanup()
}
