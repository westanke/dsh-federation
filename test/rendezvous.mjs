/**
 * 会合服务端到端：起 rendezvous + 两 daemon，dial 端不填静态 ticket，
 * 靠 serve 端自动登记、dial 端自动发现，完成 iroh 隧道上的派活闭环。
 *
 * 用法：IROH_SERVE_BIN=<iroh-serve 路径> node test/rendezvous.mjs
 */
import { existsSync } from 'node:fs'
import { FederationDaemon } from '../host/daemon.js'
import { IrohTransport } from '../host/iroh-transport.js'
import { RendezvousClient } from '../host/rendezvous-client.js'
import { createRendezvousServer } from '../host/rendezvous-server.js'
import { pickFreePort } from '../host/iroh-tunnel.js'
import { createAgentExecutor } from '../host/executor.js'

const BIN = process.env.IROH_SERVE_BIN
  || '/media/wangke/OFFICE/workspace/dsh-remote-bridge/iroh-serve/target/release/iroh-serve'
if (!existsSync(BIN)) { console.error(`iroh-serve 不存在：${BIN}`); process.exit(1) }

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const TOKEN = 'fed-auth-secret'
const NETWORK = 'test-net'
const RENDEZVOUS_TOKEN = 'room-secret'
const stub = text => ({
  async create(id, options, meta) {
    return {
      ctx: { tools: { restrict() {} }, systemPrompt: { section() {} } },
      id, options, meta,
      followup(message) { this._message = message },
      async whenIdle() { await wait(20) },
      session: { ownEvents: () => [{ data: { type: 'assistant/message', message: { content: [{ type: 'text', text }] } } }] },
    }
  },
})
const mk = (id, transport, executor) => new FederationDaemon({
  identity: { id, name: id, online: true, capabilities: ['agent'] },
  transport,
  ...(executor ? { executor } : {}),
})

async function main() {
  // 1) 起会合服务（配置模式：只有 network=test-net + token=room-secret 能登记/查询）
  const rvPort = await pickFreePort()
  const rv = createRendezvousServer({
    host: '127.0.0.1', port: rvPort,
    networks: { [NETWORK]: RENDEZVOUS_TOKEN }, ttlMs: 60000,
    logger: message => console.log('RV', message),
  })
  await rv.start()
  const rvUrl = `http://127.0.0.1:${rvPort}`

  // 2) 断言：错误 token 看不到 ticket（隔离验证）
  const bad = new RendezvousClient({ url: rvUrl, network: NETWORK, token: 'WRONG' })
  let denied = false
  try { await bad.listPeers('peer-a') } catch { denied = true }
  console.log('bad token denied:', denied)

  // 3) serve 端：irohRole=serve，登记 ticket 到会合服务（模拟 index.js 的 announce 心跳）
  const servePort = await pickFreePort()
  const serveClient = new RendezvousClient({ url: rvUrl, network: NETWORK, token: RENDEZVOUS_TOKEN, logger: m => console.log('SC', m) })
  const aT = new IrohTransport({
    peerId: 'peer-a', irohRole: 'serve', listenPort: servePort,
    allowedPeers: ['peer-b'], authToken: TOKEN, irohBinary: BIN,
    logger: m => console.log('A', m),
  })
  const a = mk('peer-a', aT)
  await a.start()
  await serveClient.announce('peer-a', 'A', aT.ticket, ['agent'])
  console.log('serve announced, ticket:', aT.ticket.slice(0, 60) + '...')

  // 4) dial 端：不填静态 ticket，用异步 provider 从会合服务发现
  const dialPort = await pickFreePort()
  const dialClient = new RendezvousClient({ url: rvUrl, network: NETWORK, token: RENDEZVOUS_TOKEN, logger: m => console.log('DC', m) })
  const bT = new IrohTransport({
    peerId: 'peer-b', irohRole: 'dial',
    allowedPeers: ['peer-a'], authToken: TOKEN, irohBinary: BIN, irohLocalPort: dialPort,
    irohTicketProvider: async () => {
      const peer = await dialClient.waitForPeer({ exclude: 'peer-b', timeoutMs: 20000, pollMs: 500 })
      return peer.ticket
    },
    logger: m => console.log('B', m),
  })
  const b = mk('peer-b', bT, createAgentExecutor({ agentLoop: stub('RENDEZVOUS-E2E-OK') }, { provider: 'p', model: 'm' }))
  await b.start()
  await wait(600)

  const chunks = []
  const result = await a.invoke({
    callId: 'rv-1', target: 'peer-b', capability: 'agent', params: { prompt: '自动发现派活' },
  }, event => { if (event?.kind === 'chunk') chunks.push(event.text) })
  console.log('RESULT', JSON.stringify(result))
  console.log('CHUNKS', chunks.join(''))

  // 5) 清理：撤销登记
  await serveClient.withdraw('peer-a')
  await b.close()
  await a.close()
  await rv.close()

  const ok = denied
    && result.ok === true && result.result?.text === 'RENDEZVOUS-E2E-OK'
    && chunks.join('') === 'RENDEZVOUS-E2E-OK'
  console.log(ok ? '\nPASS — 会合服务自动发现 ticket + iroh 派活闭环正常' : '\nFAIL')
  process.exit(ok ? 0 : 1)
}

main().catch(err => { console.error('FATAL', err); process.exit(1) })
