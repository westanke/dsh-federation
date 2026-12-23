/**
 * 多主机 mesh e2e：3 个节点各自 serve + 从会合服务发现其他节点并拨入，
 * 验证两两互联（A→B、A→C、B→C 任意方向派活都通）。
 *
 * 用法：IROH_SERVE_BIN=<iroh-serve 路径> node test/mesh.mjs
 */
import { existsSync } from 'node:fs'
import { FederationDaemon } from '../host/daemon.js'
import { IrohTransport } from '../host/iroh-transport.js'
import { MeshTransport, MeshManager } from '../host/mesh-transport.js'
import { RendezvousClient } from '../host/rendezvous-client.js'
import { createRendezvousServer } from '../host/rendezvous-server.js'
import { pickFreePort } from '../host/iroh-tunnel.js'
import { createAgentExecutor } from '../host/executor.js'

const BIN = process.env.IROH_SERVE_BIN
  || '/media/wangke/OFFICE/workspace/dsh-remote-bridge/iroh-serve/target/release/iroh-serve'
if (!existsSync(BIN)) { console.error(`iroh-serve 不存在：${BIN}`); process.exit(1) }

const wait = ms => new Promise(r => setTimeout(r, ms))
const NET = 'mesh-net', RTOK = 'mesh-token', AUTH = 'mesh-auth'
const stub = text => ({
  async create(id, options, meta) {
    return {
      ctx: { tools: { restrict() {} }, systemPrompt: { section() {} } },
      id, options, meta,
      followup(m) { this._m = m },
      async whenIdle() { await wait(20) },
      session: { ownEvents: () => [{ data: { type: 'assistant/message', message: { content: [{ type: 'text', text }] } } }] },
    }
  },
})

async function main() {
  const rvPort = await pickFreePort()
  const rv = createRendezvousServer({ host: '127.0.0.1', port: rvPort, networks: { [NET]: RTOK }, ttlMs: 60000, logger: m => console.log('RV', m) })
  await rv.start()
  const rvUrl = `http://127.0.0.1:${rvPort}`
  const ids = ['mesh-a', 'mesh-b', 'mesh-c']
  const nodes = {}

  for (const id of ids) {
    const rc = new RendezvousClient({ url: rvUrl, network: NET, token: RTOK, logger: m => console.log(id, 'RC', m) })
    const mesh = new MeshTransport({ peerId: id, logger: m => console.log(id, 'MESH', m) })
    const serve = new IrohTransport({ peerId: id, irohRole: 'serve', listenPort: await pickFreePort(), allowedPeers: ids, authToken: AUTH, irohBinary: BIN, logger: m => console.log(id, 'SERVE', m) })
    mesh.attach(serve)
    const mm = new MeshManager({
      mesh, discovery: rc, allowedPeers: ids, selfId: id, pollMs: 2000,
      logger: m => console.log(id, 'MM', m),
      makeDialTransport: peer => new IrohTransport({
        peerId: id, irohRole: 'dial', irohBinary: BIN, irohLocalPort: 0,
        allowedPeers: ids, authToken: AUTH, irohTicket: peer.ticket,
        irohTicketProvider: async () => {
          const fresh = await rc.waitForPeer({ exclude: peer.peerId, timeoutMs: 10000, pollMs: 500 })
          return fresh.ticket
        },
        logger: m => console.log(id, 'DIAL', m),
      }),
    })
    const daemon = new FederationDaemon({
      identity: { id, name: id, online: true, capabilities: ['agent'] },
      transport: mesh,
      executor: createAgentExecutor({ agentLoop: stub(`${id}-OK`) }, { provider: 'p', model: 'm' }),
    })
    await daemon.start()
    await rc.announce(id, id, serve.ticket, ['agent'])
    await mm.start()
    nodes[id] = { daemon, mesh, mm, rc, serve }
  }

  // 等 mesh 发现收敛（3 节点两两互联）
  await wait(12000)
  const peers = Object.fromEntries(ids.map(id => [id, nodes[id].daemon.peers().map(p => p.id)]))
  console.log('PEERS', JSON.stringify(peers))

  const dispatch = async (from, to) => {
    const chunks = []
    const r = await nodes[from].daemon.invoke({ callId: `m-${Date.now()}-${Math.random()}`, target: to, capability: 'agent', params: { prompt: 'hi' } },
      e => { if (e?.kind === 'chunk') chunks.push(e.text) })
    return { ok: r.ok, text: r.result?.text ?? chunks.join('') }
  }
  const rAB = await dispatch('mesh-a', 'mesh-b')
  const rAC = await dispatch('mesh-a', 'mesh-c')
  const rBC = await dispatch('mesh-b', 'mesh-c')
  console.log('A→B', JSON.stringify(rAB), 'A→C', JSON.stringify(rAC), 'B→C', JSON.stringify(rBC))

  for (const id of ids) {
    await nodes[id].mm.close()
    await nodes[id].daemon.close()
    await nodes[id].rc.withdraw(id)
  }
  await rv.close()

  const allConnected = ids.every(id => peers[id].length === 2)
  const ok = allConnected && rAB.ok && rAB.text === 'mesh-b-OK' && rAC.ok && rAC.text === 'mesh-c-OK' && rBC.ok && rBC.text === 'mesh-c-OK'
  console.log(ok ? '\nPASS — 3 节点 mesh 两两互联并可互相派活' : '\nFAIL')
  process.exit(ok ? 0 : 1)
}

main().catch(err => { console.error('FATAL', err); process.exit(1) })
