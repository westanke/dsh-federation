/**
 * 端到端加密 e2e：direct TCP 两端配相同 sharedSecret，派活闭环正常；
 * 且线上字节是密文（FED2. 前缀），不是明文 JSON。错误密钥则握手失败。
 * 用法：node test/encryption.mjs
 */
import net from 'node:net'
import { FederationDaemon } from '../host/daemon.js'
import { LocalTcpTransport } from '../host/local-transport.js'
import { createAgentExecutor } from '../host/executor.js'
import { pickFreePort } from '../host/iroh-tunnel.js'

const wait = ms => new Promise(r => setTimeout(r, ms))
const SECRET = 'shared-secret-xyz'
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

async function main() {
  const port = await pickFreePort()
  const results = {}

  // 1) 两端相同密钥 → 派活成功
  const aT = new LocalTcpTransport({ peerId: 'a', listenPort: port, listenHost: '127.0.0.1', allowedPeers: ['b'], authToken: 'fed', sharedSecret: SECRET })
  const bT = new LocalTcpTransport({ peerId: 'b', listenPort: 0, allowedPeers: ['a'], authToken: 'fed', sharedSecret: SECRET, dialTo: { host: '127.0.0.1', port } })
  const a = mk('a', aT), b = mk('b', bT, createAgentExecutor({ agentLoop: stub('ENC-OK') }, { provider: 'p', model: 'm' }))
  await a.start(); await b.start(); await wait(300)
  const chunks = []
  const r = await a.invoke({ callId: 'enc-1', target: 'b', capability: 'agent', params: { prompt: 'hi' } }, e => { if (e?.kind === 'chunk') chunks.push(e.text) })
  results.dispatch = r.ok && r.result?.text === 'ENC-OK' && chunks.join('') === 'ENC-OK'

  // 2) 线上字节是密文：直接连监听端口读一行，应含 FED2. 而不是 "t":"hello"
  const raw = await new Promise(res => {
    const s = net.connect(port, '127.0.0.1'); s.setEncoding('utf8')
    s.once('data', d => { s.destroy(); res(d) })
    s.once('error', () => res(''))
    setTimeout(() => { s.destroy(); res('') }, 2000)
  })
  results.wireEncrypted = typeof raw === 'string' && raw.includes('FED2.') && !raw.includes('"t":"hello"')
  await b.close(); await a.close()

  // 3) 错误密钥 → 握手失败（收不到 hello，peer 列表空）
  const port2 = await pickFreePort()
  const a2T = new LocalTcpTransport({ peerId: 'a', listenPort: port2, listenHost: '127.0.0.1', allowedPeers: ['b'], authToken: 'fed', sharedSecret: SECRET })
  const b2T = new LocalTcpTransport({ peerId: 'b', listenPort: 0, allowedPeers: ['a'], authToken: 'fed', sharedSecret: 'WRONG', dialTo: { host: '127.0.0.1', port: port2 } })
  const a2 = mk('a', a2T), b2 = mk('b', b2T, createAgentExecutor({ agentLoop: stub('X') }, { provider: 'p', model: 'm' }))
  await a2.start(); await b2.start(); await wait(500)
  results.wrongKeyRejected = a2.peers().length === 0 && b2.peers().length === 0
  await b2.close(); await a2.close()

  console.log('RESULTS', JSON.stringify(results))
  const ok = Object.values(results).every(Boolean)
  console.log(ok ? '\nPASS — 加密派活/密文上线/错误密钥拒绝 全部正常' : '\nFAIL')
  process.exit(ok ? 0 : 1)
}
main().catch(err => { console.error('FATAL', err); process.exit(1) })
