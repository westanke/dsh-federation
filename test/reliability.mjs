/**
 * 可靠性回归：invoke 超时、入站去重有界、peer 心跳/离线、房间广播。
 * 用 loopback hub + 真 daemon，不依赖 iroh/Git。
 * 用法：node test/reliability.mjs
 */
import { FederationDaemon, echoExecutor } from '../host/daemon.js'
import { createLoopbackHub } from '../host/transport.js'

const wait = ms => new Promise(r => setTimeout(r, ms))
const mk = (id, transport, opts = {}) => new FederationDaemon({
  identity: { id, name: id, online: true, capabilities: ['agent'] },
  transport,
  ...opts,
})
const results = {}

async function testInvokeTimeout() {
  // 对端 executor 永不返回；短超时应让 invoke 收敛为 timeout，而不是永久悬挂。
  const hub = createLoopbackHub()
  const a = mk('a', hub.transport('a'), { invokeTimeoutMs: 250 })
  const b = mk('b', hub.transport('b'), {
    executor: { async run() { await wait(5000); return { ok: true, result: { text: 'late' } } } },
  })
  await a.start(); await b.start(); await wait(100)
  const t0 = Date.now()
  const r = await a.invoke({ callId: 'timeout-1', target: 'b', capability: 'agent' }, () => {})
  results.timeoutCode = r.ok === false && r.code === 'timeout'
  results.timeoutFast = Date.now() - t0 < 1500
  await a.close(); await b.close()

  // 单次 timeoutMs 覆盖全局：全局 3000ms，单次 1000ms 应更快收敛。
  const hub2 = createLoopbackHub()
  const a2 = mk('a2', hub2.transport('a2'), { invokeTimeoutMs: 3000 })
  const b2 = mk('b2', hub2.transport('b2'), {
    executor: { async run() { await wait(10000); return { ok: true, result: { text: 'late' } } } },
  })
  await a2.start(); await b2.start(); await wait(100)
  const t1 = Date.now()
  const r2 = await a2.invoke({ callId: 'timeout-percall', target: 'b2', capability: 'agent', timeoutMs: 1000 }, () => {})
  results.perCallTimeout = r2.ok === false && r2.code === 'timeout'
  results.perCallFaster = Date.now() - t1 < 2500 // 远小于全局 3000ms
  await a2.close(); await b2.close()
}

async function testDedupBounded() {
  const hub = createLoopbackHub()
  let runs = 0
  // 接收方 a 才是执行者：invoke 帧发给 a，由 a 的 executor 执行。
  const a = mk('a', hub.transport('a'), {
    seenInboundMax: 3, seenInboundTtlMs: 100000,
    executor: { async run() { runs++; return { ok: true, result: { text: 'x' } } } },
  })
  const b = mk('b', hub.transport('b'))
  await a.start(); await b.start(); await wait(50)
  // 同一 callId 反复发：去重应只执行 1 次
  for (let i = 0; i < 5; i++) await b.transport.send('a', {
    v: 1, t: 'invoke', from: 'b', callId: 'dup-1', capability: 'agent',
  })
  await wait(200)
  results.dedup = runs === 1
  // 超过上限后旧键被清：注入 5 个不同 callId，幂等结算表不超过 3。
  // 旧断言读 a.seenInbound.size（该表已不再写入，恒为 0）是假绿，改读真实去重表。
  for (let i = 0; i < 5; i++) await b.transport.send('a', {
    v: 1, t: 'invoke', from: 'b', callId: `k-${i}`, capability: 'agent',
  })
  await wait(200)
  results.bounded = a.idem.stats().size <= 3
  await a.close(); await b.close()
}

async function testPeersHeartbeat() {
  const hub = createLoopbackHub()
  const a = mk('a', hub.transport('a'), { heartbeatMs: 80, peerTtlMs: 200 })
  const b = mk('b', hub.transport('b'), { heartbeatMs: 80, peerTtlMs: 200 })
  await a.start(); await b.start(); await wait(150)
  results.peerVisible = a.peers().some(p => p.id === 'b')
  // 断开 b：hub.disconnect 让 a 的 knownPeers 不再含 b
  hub.disconnect('b')
  await wait(100)
  results.peerGoneOnDisconnect = a.peers().every(p => p.id !== 'b')
  await a.close(); await b.close()
}

async function testRoomBroadcast() {
  const hub = createLoopbackHub()
  const a = mk('a', hub.transport('a'))
  const b = mk('b', hub.transport('b'))
  const got = []
  b.subscribeRoom(m => got.push(m))
  await a.start(); await b.start(); await wait(100)
  const sent = await a.roomSend({ roomId: 'r1', text: 'hello' })
  await wait(100)
  results.roomOk = sent.ok === true
  results.roomDelivered = got.length === 1 && got[0].text === 'hello' && got[0].peerId === 'a'
  // target 限定：发给不存在的 peer 应失败
  const targeted = await a.roomSend({ roomId: 'r1', text: 'x', target: 'nobody' })
  results.roomTargetGuard = targeted.ok === false && targeted.code === 'peer-not-found'
  await a.close(); await b.close()
}

await testInvokeTimeout()
await testDedupBounded()
await testPeersHeartbeat()
await testRoomBroadcast()

console.log('RESULTS', JSON.stringify(results))
const ok = Object.values(results).every(Boolean)
console.log(ok ? '\nPASS — 超时/去重/心跳/房间广播全部正常' : '\nFAIL')
process.exit(ok ? 0 : 1)
