/**
 * 进程内端到端测试（不依赖宿主鉴权）：两个 FederationDaemon + 真 TCP LocalTcpTransport，
 * B 注入 stub agentLoop 的 executor，验证 A 派活 → B agent 执行 → 文本回流。
 *
 * 用法: node test/e2e.mjs
 */
import { FederationDaemon } from '../host/daemon.js'
import { LocalTcpTransport } from '../host/local-transport.js'
import { createAgentExecutor } from '../host/executor.js'

const wait = ms => new Promise(r => setTimeout(r, ms))

// stub agentLoop：create 返回一个 agent，followup 后 whenIdle，session.ownEvents 给一条 assistant/message。
function stubAgentLoop(text) {
  return {
    async create(id, options, meta) {
      return {
        ctx: { tools: { restrict() {} }, systemPrompt: { section() {} } },
        id,
        options,
        meta,
        followup(msg) { this._msg = msg },
        async whenIdle() { await wait(20) },
        session: {
          ownEvents() {
            return [{ data: { type: 'assistant/message', message: { content: [{ type: 'text', text }] } } }]
          },
        },
      }
    },
  }
}

async function main() {
  const aT = new LocalTcpTransport({ peerId: 'peer-a', listenPort: 44110, allowedPeers: ['peer-b'], logger: m => console.log('A', m) })
  const bT = new LocalTcpTransport({
    peerId: 'peer-b', listenPort: 44111, allowedPeers: ['peer-a'],
    dialTo: { host: '127.0.0.1', port: 44110 }, logger: m => console.log('B', m),
  })
  const a = new FederationDaemon({ identity: { id: 'peer-a', name: 'A', online: true, capabilities: ['agent'] }, transport: aT })
  const b = new FederationDaemon({
    identity: { id: 'peer-b', name: 'B', online: true, capabilities: ['agent'] },
    transport: bT,
    executor: createAgentExecutor({ agentLoop: stubAgentLoop('FEDERATED-AGENT-OK') }, { provider: 'p', model: 'm' }),
  })
  await a.start()
  await b.start()
  await wait(300)

  console.log('A peers:', JSON.stringify(a.peers()))
  const chunks = []
  const result = await a.invoke({
    callId: 'test-1', target: 'peer-b', capability: 'agent', params: { prompt: '做任务' },
  }, ev => { if (ev?.kind === 'chunk') chunks.push(ev.text) })

  console.log('RESULT', JSON.stringify(result))
  console.log('CHUNKS', chunks.join(''))

  await b.close()
  await a.close()

  const ok = result.ok === true && result.result?.text === 'FEDERATED-AGENT-OK' && chunks.join('') === 'FEDERATED-AGENT-OK'
  console.log(ok ? '\nPASS — 迁移后 daemon+transport+executor 派活闭环正常' : '\nFAIL')
  process.exit(ok ? 0 : 1)
}

main().catch(e => { console.error('FATAL', e); process.exit(1) })
