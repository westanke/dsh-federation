/**
 * 集成回归：借鉴 ds-harness-remote 的新能力在真实 daemon+TCP 下协同工作。
 * 覆盖成员单元测试覆盖不到的跨层链路：
 *   1. 版本化能力位：hello 握手后 peer 广播 agent-v1 等，能力位协商放行同版本派活；
 *   2. 幂等键：同一 idempotencyKey 的重复入站 invoke 只执行一次，第二次重放首次结果；
 *   3. 权限模式：default 模式下高危能力（file）待审批超时默认拒绝，不永久挂起。
 * 用法: node test/integration-new.mjs
 */
import assert from 'node:assert/strict'
import { FederationDaemon } from '../host/daemon.js'
import { LocalTcpTransport } from '../host/local-transport.js'
import { ADVERTISED_CAPABILITIES } from '../host/capabilities.js'

const wait = ms => new Promise(r => setTimeout(r, ms))

async function main() {
  // ── 1. 版本化能力位端到端 ──
  const aT = new LocalTcpTransport({ peerId: 'A', listenPort: 44230, allowedPeers: ['B'] })
  const bT = new LocalTcpTransport({ peerId: 'B', listenPort: 44231, allowedPeers: ['A'], dialTo: { host: '127.0.0.1', port: 44230 } })
  let executes = 0
  const b = new FederationDaemon({
    identity: { id: 'B', name: 'B', online: true }, transport: bT,
    permissionMode: 'bypass', // 本测试只验能力位/幂等，规避高危审批
    executor: {
      async run(request, emit) {
        executes++
        emit({ kind: 'chunk', text: 'OK' })
        return { ok: true, result: { text: 'OK', n: executes } }
      },
    },
  })
  const a = new FederationDaemon({ identity: { id: 'A', name: 'A', online: true }, transport: aT })
  await a.start(); await b.start(); await wait(200) // 先起被拨方 A，再起主动拨号的 B

  const peers = a.peers()
  assert.ok(peers.some(p => p.id === 'B'), 'A 应发现 B')
  const bPeer = peers.find(p => p.id === 'B')
  assert.deepEqual(bPeer.capabilities, ADVERTISED_CAPABILITIES, 'hello 应上报版本化能力位')

  // 派 agent-v1（版本化能力）——协商放行
  const r1 = await a.invoke({ callId: 'i1', target: 'B', capability: 'agent-v1', params: { prompt: 'hi' } }, () => {})
  assert.equal(r1.ok, true, 'agent-v1 派活应成功')
  assert.equal(executes, 1)

  // ── 2. 幂等键重放 ──
  const r2 = await a.invoke({
    callId: 'i2', target: 'B', capability: 'agent-v1',
    idempotencyKey: 'idem-key-1', params: { prompt: 'hi' },
  }, () => {})
  assert.equal(r2.ok, true)
  assert.equal(executes, 2, '第一次带幂等键的派活应执行')
  const r3 = await a.invoke({
    callId: 'i3', target: 'B', capability: 'agent-v1',
    idempotencyKey: 'idem-key-1', params: { prompt: 'hi' },
  }, () => {})
  assert.equal(r3.ok, true, '幂等重放应返回成功')
  assert.equal(executes, 2, '同一 idempotencyKey 第二次不应重复执行（重放首次结果）')
  assert.equal(r3.result.n, r2.result.n, '重放结果应与首次一致')

  await a.close(); await b.close()

  // ── 3. 权限模式：default 高危超时默认拒绝 ──
  const cT = new LocalTcpTransport({ peerId: 'C', listenPort: 44232, allowedPeers: ['D'] })
  const dT = new LocalTcpTransport({ peerId: 'D', listenPort: 44233, allowedPeers: ['C'], dialTo: { host: '127.0.0.1', port: 44232 } })
  let highRiskExecuted = 0
  const d = new FederationDaemon({
    identity: { id: 'D', name: 'D', online: true }, transport: dT,
    permissionMode: 'default', approvalTimeoutMs: 60,
    executor: { async run() { highRiskExecuted++; return { ok: true, result: {} } } },
  })
  const c = new FederationDaemon({ identity: { id: 'C', name: 'C', online: true }, transport: cT, permissionMode: 'bypass' })
  await c.start(); await d.start(); await wait(200) // 先起被拨方 C，再起拨号的 D
  const high = await c.invoke({ callId: 'h1', target: 'D', capability: 'file', params: {} }, () => {})
  assert.equal(high.ok, false, 'default 模式高危能力应被拒')
  assert.equal(high.code, 'capability-forbidden')
  assert.equal(highRiskExecuted, 0, '待审批超时应默认拒绝，不执行高危能力')
  await c.close(); await d.close()

  console.log('PASS integration-new：能力位协商 + 幂等重放 + 高危审批超时全链路')
}

main().catch(err => { console.error('FAIL', err); process.exitCode = 1 })
