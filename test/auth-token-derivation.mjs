/**
 * 0.0.31：从私密会合仓 token 单向派生联邦帧 authToken（免手填）。
 * 覆盖确定性、单向性、scope 隔离、显式优先、fail-closed 与诊断不回显明文。
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { deriveAuthToken } from '../host/crypto.js'
import { apply } from '../index.js'

const sleep = ms => new Promise(r => setTimeout(r, ms))

// ── 1：派生函数单向、确定、scope 隔离 ──
{
  const src = 'ghp_fake_private_rendezvous_token_123'
  const scope = 'git:gitee:federation-RENDEZVOUS'
  const a = deriveAuthToken(src, scope)
  const b = deriveAuthToken(src, scope)
  assert.equal(a, b, '同源同 scope 必须确定性一致')
  assert.match(a, /^[0-9a-f]{64}$/, '输出 64 hex（≤256 长度校验）')
  assert.notEqual(a, src, '派生值不得等于源 token')
  assert.equal(a.includes(src), false)
  assert.notEqual(a, deriveAuthToken(src, 'git:atomgit:federation-RENDEZVOUS'), 'scope 隔离')
  assert.notEqual(a, deriveAuthToken(`${src}x`, scope), '源 token 变化即变化')
  assert.equal(deriveAuthToken('', scope), '')
  assert.equal(deriveAuthToken(undefined, scope), '')
  assert.equal(deriveAuthToken(null, scope), '')
}
console.log('PASS 派生函数单向、确定、scope 隔离')

function mockRes() {
  return {
    statusCode: 0, headers: {}, body: '', ended: false,
    writeHead(code, headers) { this.statusCode = code; this.headers = headers },
    write(chunk) { this.body += chunk },
    end(chunk) { if (chunk) this.body += chunk; this.ended = true },
  }
}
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
async function call(routes, path, body) {
  const handler = routes.get(path.split('?')[0])
  assert.ok(handler, `未注册路由 ${path}`)
  const res = mockRes()
  await handler(mockReq(path, body), res)
  return { raw: res.body, data: JSON.parse(res.body || '{}') }
}
async function boot(cfg) {
  const routes = new Map(); const disposers = []
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    effect(handler) { const dispose = handler(); disposers.push(dispose); return dispose },
    inject(_deps, handler) {
      const dispose = handler({
        systemPrompt: { section: () => () => {} },
        tools: { register: () => () => {} },
      })
      disposers.push(dispose)
      return dispose
    },
    on() { return () => {} },
    agentLoop: { async create(id) { return { id, followup() {}, async whenIdle() {} } }, abort() {} },
    webServer: { register({ path, handler }) { routes.set(path, handler); return () => routes.delete(path) } },
  }
  apply(ctx, cfg)
  await sleep(120)
  return {
    routes,
    async cleanup() { for (const d of disposers) { try { await d?.() } catch { /* 忽略 */ } } },
  }
}

const base = {
  peerId: 'AUTH-TEST',
  transportMode: 'direct',
  listenHost: '0.0.0.0', // 触发 authRequired=true，但不拉起 iroh-serve 子进程
  listenPort: 45900 + (process.pid % 900),
  allowedPeers: [],
  auditLogDir: '',
  invokeStoreDir: 'none',
  gitTokenFile: '',
}
const savedEnv = process.env.GITEE_TOKEN
delete process.env.GITEE_TOKEN
const fakeGitToken = 'fake-git-private-token-abcdef'
const derived = deriveAuthToken(fakeGitToken, 'git:gitee:federation-RENDEZVOUS')

try {
  // ── 2：无显式 authToken，有 gitToken → 自动派生、daemon 就绪、不回显明文 ──
  {
    const inst = await boot({ ...base, authToken: '', gitToken: fakeGitToken })
    try {
      const diag = await call(inst.routes, '/federation/diagnostics')
      const cfg = await call(inst.routes, '/federation/config')
      assert.equal(diag.data.healthy, true)
      const check = diag.data.checks.find(c => c.name === 'authToken')
      assert.equal(check.level, 'ok')
      assert.match(check.message, /derived:git/)
      assert.equal(cfg.data.auto.authTokenSource.value, 'derived:git')
      assert.equal(cfg.data.secrets.authToken, true)
      for (const raw of [diag.raw, cfg.raw]) {
        assert.equal(raw.includes(fakeGitToken), false, '不得回显 gitToken 明文')
        assert.equal(raw.includes(derived), false, '不得回显派生 authToken 明文')
      }
    } finally { await inst.cleanup() }
  }
  console.log('PASS 私密仓 token 自动派生并就绪，诊断不回显明文')

  // ── 3：无 token → 仍 fail-closed，daemon 不启用 ──
  {
    const inst = await boot({ ...base, listenPort: base.listenPort + 1, authToken: '', gitToken: '' })
    try {
      const diag = await call(inst.routes, '/federation/diagnostics')
      assert.equal(diag.data.healthy, false)
      assert.equal(diag.data.checks.find(c => c.name === 'authToken').level, 'error')
      assert.equal(diag.data.checks.find(c => c.name === 'daemon').level, 'error')
    } finally { await inst.cleanup() }
  }
  console.log('PASS 无私密仓 token 时保持 fail-closed')

  // ── 4：显式 authToken 优先于派生 ──
  {
    const inst = await boot({ ...base, listenPort: base.listenPort + 2, authToken: 'explicit-secret', gitToken: fakeGitToken })
    try {
      const diag = await call(inst.routes, '/federation/diagnostics')
      const cfg = await call(inst.routes, '/federation/config')
      assert.equal(diag.data.healthy, true)
      assert.equal(cfg.data.auto.authTokenSource.value, 'config')
      assert.match(diag.data.checks.find(c => c.name === 'authToken').message, /来源 config/)
    } finally { await inst.cleanup() }
  }
  console.log('PASS 显式 authToken 优先')

  // ── 5：HTTP 会合模式按 rendezvousToken 派生 ──
  {
    const inst = await boot({
      ...base, listenPort: base.listenPort + 3,
      authToken: '', gitToken: '',
      rendezvousBackend: 'http', rendezvousToken: 'http-rv-secret',
      rendezvousNetwork: 'net1', rendezvousUrl: 'http://127.0.0.1:1',
    })
    try {
      const diag = await call(inst.routes, '/federation/diagnostics')
      const cfg = await call(inst.routes, '/federation/config')
      assert.equal(diag.data.healthy, true)
      assert.equal(cfg.data.auto.authTokenSource.value, 'derived:rendezvous')
      assert.equal(diag.raw.includes('http-rv-secret'), false)
    } finally { await inst.cleanup() }
  }
  console.log('PASS HTTP 会合 token 自动派生')
} finally {
  if (savedEnv === undefined) delete process.env.GITEE_TOKEN
  else process.env.GITEE_TOKEN = savedEnv
}

console.log('auth-token-derivation: all assertions passed')
