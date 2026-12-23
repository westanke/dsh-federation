/**
 * 自动接管 e2e：serve 重启换 ticket 后，dial 端靠会合服务自动重新发现并重建隧道。
 * 流程：起会合服务 → serve A 登记 ticket → dial B 发现并派活 → 关闭 A、换新端口重启 A
 *       → 新 ticket 重新登记 → B 看门狗检测掉线 → 重新发现 → 再派活成功。
 *
 * 用法：IROH_SERVE_BIN=<iroh-serve 路径> node test/reconnect.mjs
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

const wait = ms => new Promise(r => setTimeout(r, ms))
const NET = 'rc-net', RTOK = 'rc-token', AUTH = 'fed-auth'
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
const mk = (id, t, executor) => new FederationDaemon({
  identity: { id, name: id, online: true, capabilities: ['agent'] },
  transport: t, ...(executor ? { executor } : {}),
})
const dispatch = async (d, target, text) => {
  const chunks = []
  const r = await d.invoke({ callId: `c-${Date.now()}-${Math.random()}`, target, capability: 'agent', params: { prompt: text } },
    e => { if (e?.kind === 'chunk') chunks.push(e.text) })
  return { ok: r.ok, text: r.result?.text ?? chunks.join('') }
}

async function main() {
  const rvPort = await pickFreePort()
  const rv = createRendezvousServer({ host: '127.0.0.1', port: rvPort, networks: { [NET]: RTOK }, ttlMs: 60000, logger: m => console.log('RV', m) })
  await rv.start()
  const rvUrl = `http://127.0.0.1:${rvPort}`
  const rc = new RendezvousClient({ url: rvUrl, network: NET, token: RTOK, logger: m => console.log('RC', m) })

  const mkServe = async (port, executorText) => {
    const t = new IrohTransport({ peerId: 'peer-a', irohRole: 'serve', listenPort: port, allowedPeers: ['peer-b'], authToken: AUTH, irohBinary: BIN, logger: m => console.log('A', m) })
    // 派活方向：dial 发起 → serve 执行，所以 stub executor 必须装在 serve 端。
    const d = mk('peer-a', t, createAgentExecutor({ agentLoop: stub(executorText) }, { provider: 'p', model: 'm' }))
    await d.start()
    await rc.announce('peer-a', 'A', t.ticket, ['agent'])
    return { t, d }
  }

  let serve = await mkServe(await pickFreePort(), 'RC-1-OK')
  console.log('serve#1 ticket:', serve.t.ticket.slice(0, 50) + '...')

  const dialT = new IrohTransport({
    peerId: 'peer-b', irohRole: 'dial', allowedPeers: ['peer-a'], authToken: AUTH,
    irohBinary: BIN, irohLocalPort: await pickFreePort(),
    irohTicketProvider: async () => {
      const peer = await rc.waitForPeer({ exclude: 'peer-b', timeoutMs: 20000, pollMs: 500 })
      return peer.ticket
    },
    peerDownMs: 6000, reconnectBackoffMs: 1000,
    logger: m => console.log('B', m),
  })
  // 缩短心跳/TTL，让 dial 尽快探测到 serve 掉线（生产默认 30s/90s）。
  const dialD = new FederationDaemon({
    identity: { id: 'peer-b', name: 'peer-b', online: true, capabilities: ['agent'] },
    transport: dialT, heartbeatMs: 2000, peerTtlMs: 6000,
  })
  await dialD.start()
  await wait(800)
  const first = await dispatch(dialD, 'peer-a', '第一轮')
  console.log('first dispatch:', JSON.stringify(first))

  // 模拟 serve 重启：关闭旧 serve、用新端口起新 serve（新 ticket），重新登记。
  await rc.withdraw('peer-a')
  await serve.d.close()
  await wait(500)
  serve = await mkServe(await pickFreePort(), 'RC-2-OK')
  console.log('serve#2 ticket:', serve.t.ticket.slice(0, 50) + '...')

  // 给 dial 的看门狗时间检测掉线 + 重新发现 + 重建隧道。
  // 固定 sleep 12s 在负载高时不够（全量回归里偶发 peers 为空），轮询等 peer 上线更稳。
  const deadline = Date.now() + 20000
  while (!dialD.peers().some(p => p.id === 'peer-a') && Date.now() < deadline) await wait(250)
  console.log('dial peers after reconnect:', JSON.stringify(dialD.peers()))
  // 对端 executor 换成新返回文本，验证确实连到了新 serve
  const second = await dispatch(dialD, 'peer-a', '第二轮')
  console.log('second dispatch:', JSON.stringify(second))

  await dialD.close()
  await serve.d.close()
  await rc.withdraw('peer-a')
  await rv.close()

  const ok = first.ok && first.text === 'RC-1-OK' && second.ok && second.text === 'RC-2-OK'
  console.log(ok ? '\nPASS — serve 重启换 ticket 后 dial 自动重连并恢复派活' : '\nFAIL')
  process.exit(ok ? 0 : 1)
}

main().catch(err => { console.error('FATAL', err); process.exit(1) })
