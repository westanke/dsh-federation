/**
 * iroh 端到端：两个 FederationDaemon 经 iroh-serve TCP 隧道 + token 鉴权派活。
 * 用法：IROH_SERVE_BIN=<iroh-serve 路径> node test/iroh.mjs
 */
import { existsSync } from 'node:fs'
import { FederationDaemon } from '../host/daemon.js'
import { IrohTransport } from '../host/iroh-transport.js'
import { pickFreePort } from '../host/iroh-tunnel.js'
import { createAgentExecutor } from '../host/executor.js'

const BIN = process.env.IROH_SERVE_BIN
  || '/media/wangke/OFFICE/workspace/dsh-remote-bridge/iroh-serve/target/release/iroh-serve'
if (!existsSync(BIN)) {
  console.error(`iroh-serve 不存在：${BIN}（设 IROH_SERVE_BIN 指定）`)
  process.exit(1)
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const TOKEN = 'iroh-e2e-secret'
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
  // 动态取空闲端口：固定端口在反复跑测试/同机跑多个 iroh 时容易撞车。
  const servePort = await pickFreePort()
  const dialPort = await pickFreePort()
  const aT = new IrohTransport({
    peerId: 'peer-a', irohRole: 'serve', listenPort: servePort,
    allowedPeers: ['peer-b'], authToken: TOKEN, irohBinary: BIN,
    logger: message => console.log('A', message),
  })
  const a = mk('peer-a', aT)
  await a.start()
  const ticket = aT.ticket
  if (!ticket) throw new Error('serve 端没有拿到 ticket')
  console.log('TICKET', ticket.slice(0, 80) + '...')

  const bT = new IrohTransport({
    peerId: 'peer-b', irohRole: 'dial', irohTicket: ticket, irohLocalPort: dialPort,
    allowedPeers: ['peer-a'], authToken: TOKEN, irohBinary: BIN,
    logger: message => console.log('B', message),
  })
  const b = mk('peer-b', bT, createAgentExecutor({ agentLoop: stub('IROH-E2E-OK') }, { provider: 'p', model: 'm' }))
  await b.start()
  await wait(600)
  console.log('A peers:', JSON.stringify(a.peers()))

  const chunks = []
  const result = await a.invoke({
    callId: 'iroh-1', target: 'peer-b', capability: 'agent', params: { prompt: '跨网段派活' },
  }, event => { if (event?.kind === 'chunk') chunks.push(event.text) })

  console.log('RESULT', JSON.stringify(result))
  console.log('CHUNKS', chunks.join(''))
  await b.close()
  await a.close()

  const ok = result.ok === true && result.result?.text === 'IROH-E2E-OK' && chunks.join('') === 'IROH-E2E-OK'
  console.log(ok ? '\nPASS — iroh 隧道上 daemon+transport+executor 派活闭环正常' : '\nFAIL')
  process.exit(ok ? 0 : 1)
}

main().catch(err => { console.error('FATAL', err); process.exit(1) })
