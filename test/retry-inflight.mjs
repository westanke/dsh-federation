/**
 * inflight 幂等重试回归（死循环隐患 P0-2）：node:assert/strict，不依赖 vitest。
 * 场景：同一 idempotencyKey 的第二次派活落在首次执行窗口内。
 * 旧实现 begin(key) 失败后静默 return，不回任何帧 → 派活方等自己超时再重试，
 * 形成「重试→丢弃→超时→重试」饥饿环。新实现挂起等首次结算后重放。
 * 用法：node test/retry-inflight.mjs
 */
import assert from 'node:assert/strict'
import { FederationDaemon } from '../host/daemon.js'
import { LocalTcpTransport } from '../host/local-transport.js'
import { pickFreePort } from '../host/iroh-tunnel.js'

const wait = ms => new Promise(r => setTimeout(r, ms))

async function main() {
  const port = await pickFreePort() // 动态端口：避免与运行实例/其它测试 EADDRINUSE
  const aT = new LocalTcpTransport({ peerId: 'A', listenPort: port, allowedPeers: ['B'] })
  const bT = new LocalTcpTransport({ peerId: 'B', listenPort: 0, allowedPeers: ['A'], dialTo: { host: '127.0.0.1', port } })
  let runs = 0
  const b = new FederationDaemon({
    identity: { id: 'B', name: 'B', online: true }, transport: bT,
    permissionMode: 'bypass',
    executor: {
      async run() {
        runs++
        await wait(400) // 慢任务：制造 inflight 窗口
        return { ok: true, result: { text: `RESULT-${runs}`, startedAtText: '2026-12-21 22:00:00' } }
      },
    },
  })
  const a = new FederationDaemon({
    identity: { id: 'A', name: 'A', online: true }, transport: aT, permissionMode: 'bypass',
  })
  try {
    await a.start(); await b.start(); await wait(200)

    const p1 = a.invoke({
      callId: 'c1', target: 'B', capability: 'agent', idempotencyKey: 'stable-key', params: { prompt: 'x' },
    }, () => {})
    await wait(80) // 首次已进入 B 的 inflight 窗口
    const p2 = a.invoke({
      callId: 'c2', target: 'B', capability: 'agent', idempotencyKey: 'stable-key', params: { prompt: 'x' },
    }, () => {})

    const [r1, r2] = await Promise.all([p1, p2])
    assert.equal(r1.ok, true, '首次派活应成功')
    assert.equal(r2.ok, true, 'inflight 内重试应拿到回执，不得超时')
    assert.equal(runs, 1, '同 key 只应执行一次')
    assert.equal(r2.result.text, r1.result.text, '重试应重放首次结果')
    assert.ok(r2.result.startedAtText, '重试回执也应带绝对时间')
  } finally {
    await a.close(); await b.close()
  }

  console.log('retry-inflight: all assertions passed')
}

main().catch(err => { console.error(err); process.exit(1) })
