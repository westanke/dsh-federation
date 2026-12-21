/**
 * 联邦健壮性完善验证：
 *   1. 安全审计日志（写入/过滤/统计/重启可读）
 *   2. 传输层审计接入（拒绝错误 token hello / 畸形帧）
 *   3. 能力级 ACL（出站与入站拒绝 + 审计）
 *   4. 离线任务队列（上线自动 flush / 超时清理 / 取消）
 *   5. 配置诊断端点（健康 / 错误配置报警）
 *   6. CLI 工具（真实 HTTP 服务 + 子进程调用）
 *
 * 临时目录用工作区内的 .fed-test-*，不写 /tmp。
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import http from 'node:http'
import net from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { apply } from '../index.js'
import { FederationDaemon, echoExecutor } from '../host/daemon.js'
import { createLoopbackHub } from '../host/transport.js'
import { LocalTcpTransport } from '../host/local-transport.js'
import { AuditLog, EVENTS } from '../host/audit-log.js'

const run = promisify(execFile)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const tempDirs = []
const makeDir = () => {
  const d = mkdtempSync(join(process.cwd(), '.fed-test-'))
  tempDirs.push(d)
  return d
}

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
async function call(routes, path, body) {
  const pathname = path.split('?')[0]
  const handler = routes.get(pathname)
  assert.ok(handler, `未注册路由 ${pathname}`)
  const res = mockRes()
  await handler(mockReq(path, body), res)
  return JSON.parse(res.body || '{}')
}

// 通用：起 N 个 apply 实例，返回各自 routes 与 cleanup。
async function withInstances(configs, fn) {
  const all = []
  const cleanupFns = []
  for (const cfg of configs) {
    const routes = new Map(); const disposers = []
    const ctx = {
      logger: { info() {}, warn() {}, error() {} },
      effect(handler) { const dispose = handler(); disposers.push(dispose); return dispose },
      inject(deps, handler) {
        const scope = {
          systemPrompt: { section: () => () => {} },
          tools: { register: () => () => {} },
        }
        const dispose = handler(scope)
        disposers.push(dispose)
        return dispose
      },
      agentLoop: {
        async create(id) {
          return {
            id, followup() {}, async whenIdle() {},
            session: { ownEvents() { return [{
              data: { type: 'assistant/message', message: { content: [{ type: 'text', text: `OK-${id.slice(0, 4)}` }] } },
            }] } },
            abort() {},
          }
        },
        abort() {},
      },
      webServer: { register({ path, handler }) { routes.set(path, handler); return () => routes.delete(path) } },
    }
    apply(ctx, cfg)
    all.push({ routes, cfg })
    cleanupFns.push(...disposers)
  }
  await sleep(250) // daemon 启动 + hello 握手
  try { await fn(all) }
  finally { for (const dispose of cleanupFns) { try { await dispose?.() } catch { /* 忽略 */ } } }
}

// ── 1. AuditLog 单测 ──
async function testAuditLog() {
  const dir = makeDir()
  const audit = new AuditLog({ dir, maxLines: 5 })
  assert.equal(audit.enabled, true)
  audit.record(EVENTS.HELLO_BAD_TOKEN, { peer: 'X' })
  audit.record(EVENTS.HELLO_UNLISTED, { peer: 'Y' })
  audit.record(EVENTS.INVOKE_DENIED_CAPABILITY, { peer: 'X', callId: 'c1', reason: 'agent' })
  assert.equal(audit.read().length, 3)
  assert.equal(audit.read({ event: EVENTS.HELLO_BAD_TOKEN }).length, 1)
  assert.equal(audit.read({ peer: 'X' }).length, 2)
  assert.equal(audit.stats()[EVENTS.HELLO_BAD_TOKEN], 1)
  const reopened = new AuditLog({ dir, maxLines: 5 })
  assert.equal(reopened.read().length, 3, '重启可读')
  assert.deepEqual(new AuditLog({}).read(), [])
  console.log('PASS 审计日志：写入/过滤/统计/重启可读')
}

// ── 2. 传输层审计接入 ──
async function testTransportAudit() {
  const audit = new AuditLog({ dir: makeDir() })
  const transport = new LocalTcpTransport({
    peerId: 'A', listenPort: 39141, listenHost: '127.0.0.1',
    allowedPeers: ['B'], authToken: 'right', audit,
  })
  await transport.start(() => {})
  const socket = net.connect(39141, '127.0.0.1', () => {
    socket.write(`${JSON.stringify({ v: 1, t: 'hello', from: 'X', name: 'X', capabilities: [], token: 'wrong' })}\n`)
    socket.write('not-json\n')
  })
  await sleep(200)
  const events = audit.read().map(r => r.event)
  assert.ok(events.includes(EVENTS.HELLO_BAD_TOKEN), '错误 token hello 应记审计')
  assert.ok(events.includes(EVENTS.FRAME_INVALID), '畸形帧应记审计')
  socket.destroy()
  await transport.close()
  console.log('PASS 传输审计：错误 token + 畸形帧落审计')
}

// ── 3. 能力级 ACL（daemon 层出站/入站） ──
async function testACL() {
  const audit = new AuditLog({ dir: makeDir() })
  const hub = createLoopbackHub()
  const a = new FederationDaemon({
    identity: { id: 'A', name: 'A', capabilities: ['agent'] },
    transport: hub.transport('A'), executor: echoExecutor, audit,
    peerCapabilities: { B: ['echo'] }, // 只允许对 B 派 echo
  })
  const b = new FederationDaemon({
    identity: { id: 'B', name: 'B', capabilities: ['agent'] },
    transport: hub.transport('B'), executor: echoExecutor, audit,
    peerCapabilities: { A: [] }, // 拒绝 A 派来的所有能力
  })
  await a.start(); await b.start(); await sleep(60)
  const deniedOut = await a.invoke({ callId: 'acl-1', target: 'B', capability: 'agent', params: {} }, () => {})
  assert.equal(deniedOut.code, 'capability-forbidden', '出站 ACL 应拒绝未授权能力')
  assert.ok(audit.read({ event: EVENTS.INVOKE_DENIED_CAPABILITY }).some(r => r.peer === 'B'))
  const deniedIn = await a.invoke({ callId: 'acl-2', target: 'B', capability: 'echo', params: {} }, () => {})
  assert.equal(deniedIn.code, 'capability-forbidden', '入站 ACL 应拒绝（B 配 A:[]）')
  assert.ok(audit.read({ event: EVENTS.INVOKE_DENIED_CAPABILITY }).some(r => r.peer === 'A'))
  await a.close(); await b.close()
  console.log('PASS 能力级 ACL：出站/入站双向拒绝 + 审计')
}

// ── 4. 离线队列 ──
async function testOfflineQueue() {
  const hub = createLoopbackHub()
  const a = new FederationDaemon({
    identity: { id: 'A', name: 'A', capabilities: ['agent'] },
    transport: hub.transport('A'), executor: echoExecutor,
    queueOffline: true, invokeTimeoutMs: 2000,
  })
  await a.start() // B 尚未 start → A 的 knownPeers 为空
  const chunks = []
  const queued = a.invoke({ callId: 'q-1', target: 'B', capability: 'echo', params: { prompt: 'offline' } },
    e => chunks.push(e))
  await sleep(50)
  assert.equal(a.queuedInvokes.size, 1, '离线派活应入队')
  const b = new FederationDaemon({
    identity: { id: 'B', name: 'B', capabilities: ['agent'] },
    transport: hub.transport('B'), executor: echoExecutor, invokeTimeoutMs: 2000,
  })
  await b.start() // hello 触发 A flush
  const result = await queued
  assert.equal(result.ok, true, '对端上线后队列应 flush 并成功')
  assert.equal(a.queuedInvokes.size, 0)
  assert.ok(chunks.length >= 1, 'flush 后 chunk 应回流')

  // 超时清理：目标 C 永不在线
  const short = new FederationDaemon({
    identity: { id: 'S', name: 'S', capabilities: ['agent'] },
    transport: hub.transport('S'), executor: echoExecutor,
    queueOffline: true, invokeTimeoutMs: 180,
  })
  await short.start()
  const timedOut = await short.invoke({ callId: 'q-2', target: 'C', capability: 'echo', params: {} }, () => {})
  assert.equal(timedOut.code, 'timeout')
  assert.equal(timedOut.queued, true)
  assert.equal(short.queuedInvokes.size, 0, '超时后队列应清理')
  await short.close(); await b.close(); await a.close()
  console.log('PASS 离线队列：上线自动 flush + 超时清理')
}

// ── 5. 诊断端点 ──
async function testDiagnostics() {
  await withInstances([
    { peerId: 'A', name: 'A', listenPort: 39142, listenHost: '127.0.0.1', transportMode: 'direct', allowedPeers: ['B'],
      auditLogDir: makeDir(), invokeStoreDir: makeDir() },
  ], async ([{ routes }]) => {
    const d = await call(routes, '/federation/diagnostics')
    assert.equal(d.healthy, true, '正常配置应 healthy')
    assert.ok(d.checks.some(c => c.name === 'allowedPeers' && c.level === 'ok'), '白名单有内容应为 ok')
    const audit = await call(routes, '/federation/audit')
    assert.equal(audit.persisted, true)
    const health = await call(routes, '/federation/health')
    assert.equal(typeof health.tasks.queued, 'number')
    assert.equal(typeof health.audit.stats, 'object')
    console.log(`PASS 诊断/审计 REST：healthy=${d.healthy} warnings=${d.warnings}`)
  })
  // 错误配置：非回环监听无 authToken → error
  await withInstances([
    { peerId: 'C', name: 'C', listenPort: 39143, listenHost: '0.0.0.0', transportMode: 'direct', allowedPeers: ['X'] },
  ], async ([{ routes }]) => {
    const d = await call(routes, '/federation/diagnostics')
    assert.equal(d.healthy, false)
    assert.ok(d.checks.some(c => c.name === 'authToken' && c.level === 'error'), '非回环无 token 应 error')
    console.log('PASS 配置诊断：非回环无 token 报 error')
  })
}

// ── 6. CLI 子进程调用真实 HTTP ──
async function testCLI() {
  const routes = new Map()
  const disposers = []
  const ctx = {
    logger: { info() {}, warn() {} },
    effect(handler) { const d = handler(); disposers.push(d); return d },
    inject(deps, handler) {
      const scope = {
        systemPrompt: { section: () => () => {} },
        tools: { register: () => () => {} },
      }
      const d = handler(scope)
      disposers.push(d)
      return d
    },
    agentLoop: { async create(id) { return {
      id, followup() {}, async whenIdle() {},
      session: { ownEvents() { return [] } }, abort() {},
    } } },
    webServer: { register({ path, handler }) { routes.set(path, handler); return () => routes.delete(path) } },
  }
  apply(ctx, {
    peerId: 'A', name: 'A', listenPort: 39145, listenHost: '127.0.0.1', transportMode: 'direct',
    allowedPeers: ['B'], auditLogDir: makeDir(), invokeStoreDir: makeDir(),
  })
  await sleep(200)
  const server = http.createServer((req, res) => {
    const handler = routes.get(req.url?.split('?')[0])
    if (!handler) { res.writeHead(404); res.end(); return }
    void handler(req, res)
  })
  await new Promise(resolve => server.listen(39146, '127.0.0.1', resolve))
  try {
    const base = 'http://127.0.0.1:39146'
    const status = await run(process.execPath, ['cli.mjs', '--base', base, 'status'])
    assert.match(status.stdout, /self: A/)
    assert.match(status.stdout, /peers:/)
    const diag = await run(process.execPath, ['cli.mjs', '--base', base, 'diagnostics'])
    assert.match(diag.stdout, /healthy=/)
    const health = await run(process.execPath, ['cli.mjs', '--base', base, 'health'])
    assert.match(health.stdout, /uptime:/)
    const hist = await run(process.execPath, ['cli.mjs', '--base', base, 'history', '--limit', '5'])
    assert.match(hist.stdout, /records/)
    console.log('PASS CLI：status/diagnostics/health/history 子进程调用成功')
  } finally {
    await new Promise(resolve => server.close(resolve))
    for (const d of disposers) { try { await d?.() } catch { /* 忽略 */ } }
  }
}

try {
  await testAuditLog()
  await testTransportAudit()
  await testACL()
  await testOfflineQueue()
  await testDiagnostics()
  await testCLI()
  console.log('\nALL HARDENING TESTS PASSED')
} catch (err) {
  console.error('FAILED:', err?.stack || err)
  process.exitCode = 1
} finally {
  for (const d of tempDirs) rmSync(d, { recursive: true, force: true })
}
