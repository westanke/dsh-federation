/**
 * iroh 模式全互联回归（用户 2026-12-20 定）：
 *   iroh + 会合发现时，每台主机同时 serve + 拨号其他所有 peer（两两双向互连），
 *   而不是单 serve/dial。静态 ticket 无 discovery 时保留原单连语义。
 *
 * 本套验证「iroh 模式确实走了 mesh 全互联分支」；真实三节点两两派活由 test/mesh.mjs 覆盖。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { apply } from '../index.js'
import { resolveIrohBinary } from '../host/iroh-tunnel.js'

const BIN = resolveIrohBinary()
const sleep = ms => new Promise(r => setTimeout(r, ms))
function mockReq(url) {
  const req = new EventEmitter()
  req.url = url
  req.method = 'GET'
  process.nextTick(() => req.emit('end'))
  return req
}
function mockRes() {
  return {
    statusCode: 0, body: '',
    writeHead(code) { this.statusCode = code },
    end(chunk) { if (chunk) this.body += chunk },
  }
}
function mockCtx(routes, disposers) {
  return {
    logger: { info() {}, warn() {}, error() {} },
    get: () => undefined,
    fiber: { entry: 'federation-panel' },
    effect(handler) { const dispose = handler(); disposers.push(dispose); return dispose },
    inject(deps, handler) {
      const scope = { systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} } }
      const dispose = handler(scope)
      disposers.push(dispose)
      return dispose
    },
    agentLoop: {
      async create(id) {
        return { id, followup() {}, async whenIdle() {}, abort() {}, session: { ownEvents: () => [] } }
      },
      abort() {},
    },
    webServer: { register({ path, handler }) { routes.set(path, handler); return () => routes.delete(path) } },
  }
}

async function main() {
  const routes = new Map()
  const disposers = []
  apply(mockCtx(routes, disposers), {
    peerId: 'A', listenPort: 43010, transportMode: 'iroh', authToken: 'test-auth-token',
    // 会合发现打开 → iroh 应走全互联（mesh）分支
    rendezvousBackend: 'http',
    rendezvousUrl: 'http://127.0.0.1:59999',
    rendezvousNetwork: 'fullmesh-test',
    rendezvousToken: 'tok',
    ...(existsSync(BIN) ? { irohBinary: BIN } : {}),
  })
  await sleep(250)
  try {
    const res = mockRes()
    await routes.get('/federation/peers')(mockReq('/federation/peers'), res)
    const peers = JSON.parse(res.body)
    assert.equal(peers.transport.mode, 'iroh', '配置模式仍是 iroh')
    assert.equal(peers.transport.role, 'mesh', 'iroh + discovery 应走 mesh 全互联')
    assert.equal(typeof peers.transport.dials, 'number', '应暴露 dials 数（全互联的拨号端）')

    const tres = mockRes()
    await routes.get('/federation/iroh-ticket')(mockReq('/federation/iroh-ticket'), tres)
    const ticket = JSON.parse(tres.body)
    assert.equal(ticket.role, 'mesh', 'iroh-ticket 应报告 mesh 角色')

    const dres = mockRes()
    await routes.get('/federation/diagnostics')(mockReq('/federation/diagnostics'), dres)
    const diag = JSON.parse(dres.body)
    const transportCheck = diag.checks.find(c => c.name === 'transport')
    assert.ok(transportCheck, '诊断应含 transport 检查')
    assert.match(transportCheck.message ?? transportCheck.detail ?? '', /mesh\(全互联\)/, '诊断应标明全互联')
  } finally {
    for (const d of disposers) { try { d?.() } catch {} }
  }
  console.log('PASS iroh + discovery 走 mesh 全互联：peers/iroh-ticket/diagnostics 均报告 mesh 角色')
}
main().catch(e => { console.error(e); process.exit(1) })
