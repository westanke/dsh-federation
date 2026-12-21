/**
 * 会话进度主动查询（invoke-status pull 帧）e2e：node:assert/strict，不依赖 vitest。
 * 覆盖：对端 agent 卡死时 daemon 仍直接答进度、绝对时间、chunk 预览、callId 过滤、
 *       本机快照、peer-not-found / timeout 降级、任务完成后旁路表清理。
 * 用法：node test/status.mjs
 */
import assert from 'node:assert/strict'
import { FederationDaemon } from '../host/daemon.js'
import { LocalTcpTransport } from '../host/local-transport.js'

const wait = ms => new Promise(r => setTimeout(r, ms))

async function main() {
  // ── 1. 对端 agent 卡死，daemon 仍答进度 ──
  const aT = new LocalTcpTransport({ peerId: 'A', listenPort: 44240, allowedPeers: ['B'] })
  const bT = new LocalTcpTransport({ peerId: 'B', listenPort: 44241, allowedPeers: ['A'], dialTo: { host: '127.0.0.1', port: 44240 } })
  const b = new FederationDaemon({
    identity: { id: 'B', name: 'B', online: true }, transport: bT,
    permissionMode: 'bypass',
    executor: {
      async run(request, emit, signal) {
        emit({ kind: 'chunk', text: 'HELPFUL-AGENT-OUTPUT-PREFIX' })
        // 卡住：直到取消（模拟 agent 不回话/卡死），但 daemon 仍应答 status 查询
        await new Promise(resolve => {
          if (signal?.aborted) return resolve()
          if (typeof signal?.addEventListener === 'function') {
            signal.addEventListener('abort', () => resolve(), { once: true })
          }
          setTimeout(resolve, 6000)
        })
        return { ok: true, result: { text: 'late' } }
      },
    },
  })
  const a = new FederationDaemon({ identity: { id: 'A', name: 'A', online: true }, transport: aT, permissionMode: 'bypass' })
  try {
    await a.start(); await b.start(); await wait(200)
    assert.ok(a.peers().some(p => p.id === 'B'), 'A 应发现 B')

    // 派活但不 await（B 的 agent 会卡住）——进度查询不该依赖它回话
    void a.invoke({ callId: 'task-1', target: 'B', capability: 'agent-v1', params: { prompt: 'do' } }, () => {})
    await wait(150)

    const status = await a.queryStatus('B')
    assert.equal(status.ok, true, 'agent 卡死时 queryStatus 仍应成功（daemon 直接答）')
    const t1 = status.tasks.find(x => x.callId === 'task-1')
    assert.ok(t1, '应查到 task-1 在途')
    assert.equal(t1.direction, 'inbound', '从 B 视角是入站任务')
    assert.equal(t1.status, 'running')
    assert.equal(t1.peer, 'A')
    assert.equal(t1.capability, 'agent-v1')
    assert.ok(t1.startedAt && !Number.isNaN(Date.parse(t1.startedAt)), 'startedAt 应是 ISO 绝对时间')
    assert.ok(t1.elapsedMs >= 0, 'elapsedMs 应非负')
    assert.ok(t1.lastText && t1.lastText.includes('HELPFUL-AGENT-OUTPUT-PREFIX'), 'lastText 应采到 chunk 预览')

    // callId 过滤
    const one = await a.queryStatus('B', 'task-1')
    assert.equal(one.tasks.length, 1, '按 callId 过滤应只剩一个')
    assert.equal(one.tasks[0].callId, 'task-1')
    const none = await a.queryStatus('B', 'not-exist')
    assert.equal(none.tasks.length, 0, '不存在的 callId 应返回空')

    // 本机快照（B 自己查自己）
    const local = b.statusSnapshot()
    assert.ok(local.some(x => x.callId === 'task-1'), '本机快照应含在途入站任务')

    // peer-not-found 降级
    const nf = await a.queryStatus('GHOST')
    assert.equal(nf.ok, false)
    assert.equal(nf.code, 'peer-not-found')
  } finally {
    await a.close(); await b.close()
  }

  // ── 2. timeout 降级：对端旧版不认 invoke-status 帧 ──
  const silent = new FederationDaemon({
    identity: { id: 'S', name: 'S', online: true },
    transport: {
      knownPeers: () => ['OLD'],
      send: async () => {}, broadcast: async () => {}, start: async () => {}, close: async () => {},
    },
    statusTimeoutMs: 30,
  })
  try {
    const to = await silent.queryStatus('OLD')
    assert.equal(to.ok, false, '旧版对端不应答应超时降级')
    assert.equal(to.code, 'timeout')
  } finally {
    await silent.close()
  }

  // ── 3. 任务完成后旁路表清理 ──
  const cT = new LocalTcpTransport({ peerId: 'C', listenPort: 44242, allowedPeers: ['D'] })
  const dT = new LocalTcpTransport({ peerId: 'D', listenPort: 44243, allowedPeers: ['C'], dialTo: { host: '127.0.0.1', port: 44242 } })
  const d = new FederationDaemon({
    identity: { id: 'D', name: 'D', online: true }, transport: dT, permissionMode: 'bypass',
    executor: { async run(request, emit) { emit({ kind: 'chunk', text: 'done' }); return { ok: true, result: { text: 'done' } } } },
  })
  const c = new FederationDaemon({ identity: { id: 'C', name: 'C', online: true }, transport: cT, permissionMode: 'bypass' })
  try {
    await c.start(); await d.start(); await wait(200)
    const done = await c.invoke({ callId: 'quick', target: 'D', capability: 'agent-v1', params: {} }, () => {})
    assert.equal(done.ok, true)
    await wait(50)
    assert.equal(c.statusSnapshot().length, 0, '派活方旁路表完成后应清空')
    assert.equal(d.statusSnapshot().length, 0, '被派活方旁路表完成后应清空')
  } finally {
    await c.close(); await d.close()
  }

  console.log('status: all assertions passed')
}

main().catch(err => { console.error(err); process.exit(1) })
