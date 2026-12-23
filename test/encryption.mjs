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
import { deriveKey, encryptLine } from '../host/crypto.js'
import { encodeFedEnvelope } from '../host/transport.js'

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

  // 2) H1：未认证连接不发任何帧（不泄露 authToken）；认证通过后线上字节为 FED2. 密文。
  const raw = await new Promise(res => {
    const s = net.connect(port, '127.0.0.1'); s.setEncoding('utf8')
    let earlyLeak = false
    const earlyHandler = d => { earlyLeak = true; s.destroy(); res({ earlyLeak, data: d }) }
    s.on('data', earlyHandler)
    s.once('error', () => res({ earlyLeak, data: '' }))
    setTimeout(() => {
      if (earlyLeak) return
      s.off('data', earlyHandler) // 认证阶段改由下方 once('data') 接收服务端回包
      const key = deriveKey(SECRET)
      const hello = encryptLine(encodeFedEnvelope({ v: 1, t: 'hello', from: 'b', name: 'probe', token: 'fed' }), key)
      s.once('data', d => { s.destroy(); res({ earlyLeak, data: d }) })
      s.write(hello + '\n')
      setTimeout(() => { s.destroy(); res({ earlyLeak, data: '' }) }, 1500)
    }, 150)
  })
  results.noPreAuthLeak = raw.earlyLeak === false
  results.wireEncrypted = typeof raw.data === 'string' && raw.data.includes('FED2.') && !raw.data.includes('"t":"hello"')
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
