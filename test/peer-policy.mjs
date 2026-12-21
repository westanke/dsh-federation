/**
 * 端口默认值与 peer 准入策略回归（issue IL4IK4）：
 *   - listenPort 留空/为 0 → 默认 43010（高位非常用端口），显式端口不被覆盖；
 *   - allowedPeers 留空 → 接收所有 peer（不再「拒绝所有」）；
 *   - allowedPeers 非空 → 只接收名单内；
 *   - blockedPeers 命中 → 拒绝，且优先于白名单。
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { apply } from '../index.js'
import { LocalTcpTransport } from '../host/local-transport.js'

const DEFAULT_PORT = 43010
const sleep = ms => new Promise(r => setTimeout(r, ms))

function mockReq(url, body) {
  const req = new EventEmitter()
  req.url = url
  req.method = body === undefined ? 'GET' : 'POST'
  process.nextTick(() => {
    if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)))
    req.emit('end')
  })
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

const allDisposers = []
async function configOf(extra) {
  const routes = new Map()
  const disposers = []
  apply(mockCtx(routes, disposers), {
    peerId: 'A', name: 'A', listenHost: '127.0.0.1', transportMode: 'direct', ...extra,
  })
  allDisposers.push(...disposers)
  await sleep(150)
  const res = mockRes()
  await routes.get('/federation/config')(mockReq('/federation/config'), res)
  return JSON.parse(res.body)
}

const helloFrom = from => ({ t: 'hello', from, token: '', capabilities: [] })
const probe = (transport, from) => {
  const sock = { fedPeerId: undefined, destroyed: false, destroy() { this.destroyed = true } }
  return { bound: transport.resolveFrom(sock, helloFrom(from)), sock }
}

async function main() {
  // 1. 留空 / 0 → 默认端口；显式端口不被覆盖。
  const blank = await configOf({ listenPort: 0 })
  assert.equal(blank.editable.listenPort, DEFAULT_PORT, 'listenPort=0 应回落到默认 43010')
  const explicit = await configOf({ listenPort: 45678 })
  assert.equal(explicit.editable.listenPort, 45678, '显式端口不应被默认值覆盖')

  // 2. allowedPeers 留空 → 接收所有 peer（issue IL4IK4 核心）。
  const open = new LocalTcpTransport({ peerId: 'self', listenPort: 0, allowedPeers: [], logger: () => {} })
  assert.equal(probe(open, 'stranger').bound, 'stranger', '白名单留空应接收任意 peer')

  // 3. allowedPeers 非空 → 只接收名单内。
  const gated = new LocalTcpTransport({ peerId: 'self', listenPort: 0, allowedPeers: ['B'], logger: () => {} })
  assert.equal(probe(gated, 'B').bound, 'B', '白名单内 peer 应放行')
  const rejected = probe(gated, 'stranger')
  assert.equal(rejected.bound, undefined, '白名单外 peer 应拒绝')
  assert.equal(rejected.sock.destroyed, true, '拒绝时应断开 socket')

  // 4. blockedPeers 命中 → 拒绝，且优先于白名单。
  const blocked = new LocalTcpTransport({
    peerId: 'self', listenPort: 0, allowedPeers: [], blockedPeers: ['bad'], logger: () => {},
  })
  assert.equal(probe(blocked, 'bad').bound, undefined, '黑名单 peer 应拒绝')
  assert.equal(probe(blocked, 'good').bound, 'good', '不在黑名单的 peer 应放行')

  const both = new LocalTcpTransport({
    peerId: 'self', listenPort: 0, allowedPeers: ['bad'], blockedPeers: ['bad'], logger: () => {},
  })
  assert.equal(probe(both, 'bad').bound, undefined, '黑名单应优先于白名单')

  // 5. 面板字段回显：黑名单存入配置后应可从 /federation/config 读回。
  const withBlock = await configOf({ listenPort: 0, blockedPeers: ['bad'] })
  assert.deepEqual(withBlock.editable.blockedPeers, ['bad'], '黑名单应回显到面板')

  await Promise.all(allDisposers.map(d => { try { return d() } catch { return undefined } }))
  console.log('PASS — 端口默认值 + 白名单留空接收所有 + 黑名单优先')
}

main().catch(err => { console.error('FATAL', err); process.exit(1) })
