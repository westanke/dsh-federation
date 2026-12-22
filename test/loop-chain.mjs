/**
 * 跨节点环检测回归（0.0.19）：invoke 帧带 via 链，目标发现链中含自己即拒。
 * 这是覆盖「子 agent 派生 / REST / CLI」所有入口的统一兜底——不管谁发起，
 * 只要链绕回起点，daemon 层就掐断，不给 agent 续跑机会。
 * 用法：node test/loop-chain.mjs
 */
import assert from 'node:assert/strict'
import { FederationDaemon } from '../host/daemon.js'
import { LocalTcpTransport } from '../host/local-transport.js'

const wait = ms => new Promise(r => setTimeout(r, ms))

async function main() {
  // 动态端口：不固定任何端口，避开本机常驻 iroh-serve 随机占用导致的 EADDRINUSE。
  const aT = new LocalTcpTransport({ peerId: 'A', listenPort: 0, allowedPeers: ['B'] })
  let runs = 0
  const a = new FederationDaemon({
    identity: { id: 'A', name: 'A', online: true }, transport: aT, permissionMode: 'bypass',
    executor: {
      async run() { runs++; return { ok: true, result: { text: 'A-RAN' } } },
    },
  })
  const bT = new LocalTcpTransport({
    peerId: 'B', listenPort: 0, allowedPeers: ['A'],
    dialTo: { host: '127.0.0.1', port: 0 }, // 占位，a.start() 后用实际端口替换
  })
  const b = new FederationDaemon({
    identity: { id: 'B', name: 'B', online: true }, transport: bT, permissionMode: 'bypass',
  })
  try {
    await a.start()
    bT.dialTarget = { host: '127.0.0.1', port: aT.boundPort }
    await b.start(); await wait(250)

    // 1. via 含目标 A → 必须拒绝，且 executor 一次都不跑
    // 直接注入帧：B 发给 A，via 含 A
    await b.transport.send('A', {
      v: 1, t: 'invoke', from: 'B', callId: 'loop-2', capability: 'agent',
      via: ['B', 'A'], params: { prompt: 'x' },
    })
    await wait(300)
    assert.equal(runs, 0, 'via 含本机时 executor 不应执行')

    // 2. via 不含目标 → 放行（旧版不带 via 也放行）
    await b.transport.send('A', {
      v: 1, t: 'invoke', from: 'B', callId: 'ok-1', capability: 'agent',
      via: ['B', 'C'], params: { prompt: 'x' },
    })
    await wait(300)
    assert.equal(runs, 1, 'via 不含本机时应正常执行')

    // 3. 旧版不带 via → 兼容放行
    await b.transport.send('A', {
      v: 1, t: 'invoke', from: 'B', callId: 'ok-2', capability: 'agent',
      params: { prompt: 'x' },
    })
    await wait(300)
    assert.equal(runs, 2, '旧版无 via 应向后兼容放行')
  } finally {
    await a.close(); await b.close()
  }
  console.log('loop-chain: all assertions passed')
}

main().catch(err => { console.error(err); process.exit(1) })
