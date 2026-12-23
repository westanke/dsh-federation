/**
 * dsh-federation 会合服务（rendezvous）：让两台都在 NAT 后、彼此不可达的主机自动交换 iroh ticket。
 *
 * 为什么需要它：
 *   iroh ticket 由 serve 端产生，但 serve 端在 NAT 后没有入站可达地址，dial 端访问不到它的
 *   REST /federation/iroh-ticket。所以 ticket 必须经一个「双方都能主动连到」的第三方转交。
 *   本服务只做登记/查询，不碰联邦帧、不解密、不转发业务流量（流量仍走 iroh 隧道）。
 *
 * 运行：
 *   node host/rendezvous-server.js --port 44000 --networks '{"team-a":"s3cret"}'
 *   （R6：开放模式已禁用，必须显式配置 --networks；默认只监听回环）
 *
 * 端点（NDJSON over HTTP，零依赖，Node 内置 http）：
 *   POST   /federation/rendezvous/announce   {network, token, peerId, name, ticket, capabilities} -> {ok}
 *   GET    /federation/rendezvous/peers?network=&exclude= -> {peers:[{peerId,name,ticket,capabilities,ageMs}]}
 *   DELETE /federation/rendezvous/announce   {network, token, peerId} -> {ok}
 *   GET    /federation/rendezvous/health -> {ok: true, networks: [...]}
 *
 * 安全（R6/R7）：默认回环绑定、禁止静默开放模式、token 恒定时间比较、优先 Header 认证
 *       （x-dsh-rendezvous-token / Authorization: Bearer，GET 保留 query 回退兼容）；
 *       ticket 是能力凭证（拿到即可 dial），生产环境务必 HTTPS 反代，不要把 token / ticket
 *       写进公开文本。TTL 过期自动清理，serve 端心跳续约。
 */
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash, timingSafeEqual } from 'node:crypto'

const MAX_BODY = 16 * 1024
/** 容量上限（S3）：防开放模式下递增 network / 随机 peerId 把 rooms 撑到 OOM。 */
const MAX_ROOMS = 512
const MAX_PEERS_PER_ROOM = 256

function sendJson(res, code, body) {
  const text = JSON.stringify(body)
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(text)
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size > MAX_BODY) { reject(new Error('payload-too-large')); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) }
      catch { reject(new Error('invalid-json')) }
    })
    req.on('error', reject)
  })
}

const NONEMPTY = v => typeof v === 'string' && v.trim().length > 0
/** 恒定时间 token 比较（先 SHA-256 定长摘要，避免长度/前缀时序泄露，R7）。 */
const safeTokenEqual = (a, b) => {
  if (!NONEMPTY(a) || !NONEMPTY(b)) return false
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest())
}

/** token 来源优先级：Header > Bearer > body/query（生产建议只用 Header）。 */
function tokenFrom(req, bodyToken, queryToken) {
  const header = req.headers?.['x-dsh-rendezvous-token']
  if (NONEMPTY(header)) return String(header).trim()
  const auth = req.headers?.authorization
  if (typeof auth === 'string' && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim()
  return NONEMPTY(bodyToken) ? bodyToken : (NONEMPTY(queryToken) ? queryToken : '')
}

/**
 * @param {Object} options
 * @param {string} options.host 监听地址
 * @param {number} options.port 监听端口
 * @param {Record<string,string>} options.networks network -> token；空对象 = 开放模式
 * @param {number} options.ttlMs ticket 有效期（ms），超时未续约自动失效
 * @param {(msg:string)=>void} options.logger
 */
export function createRendezvousServer({ host = '127.0.0.1', port = 44000, networks = {}, ttlMs = 60000, logger = () => {} } = {}) {
  /** network -> Map(peerId -> { name, ticket, capabilities, updatedAt }) */
  const rooms = new Map()
  const allowed = networks && typeof networks === 'object' ? networks : {}
  const openMode = Object.keys(allowed).length === 0
  if (openMode) logger('rendezvous 开放模式已禁用（R6）：必须显式配置 --networks，所有鉴权请求将回 403')

  /** token 校验：必须命中已配置 network 且恒定时间匹配；开放模式一律拒绝。 */
  function authorized(network, token) {
    if (openMode || !NONEMPTY(network) || !NONEMPTY(token)) return false
    return Object.prototype.hasOwnProperty.call(allowed, network)
      && safeTokenEqual(String(allowed[network]), token)
  }

  function room(name) {
    let r = rooms.get(name)
    if (!r) { r = new Map(); rooms.set(name, r) }
    return r
  }

  /** 全局回收：announce 时调用，先按 TTL 清理所有过期记录，再对超限房间做 LRU 淘汰。 */
  function pruneAll() {
    const now = Date.now()
    for (const [name, r] of rooms) {
      for (const [id, rec] of r) if (now - rec.updatedAt > ttlMs) r.delete(id)
      if (r.size === 0) rooms.delete(name)
    }
    // rooms 数超限：淘汰最久未更新的房间（按各房间最近 updatedAt 排序）。
    if (rooms.size > MAX_ROOMS) {
      const ranked = [...rooms.entries()].map(([name, r]) => {
        let newest = 0
        for (const rec of r.values()) if (rec.updatedAt > newest) newest = rec.updatedAt
        return { name, newest }
      }).sort((a, b) => a.newest - b.newest)
      for (const item of ranked.slice(0, rooms.size - MAX_ROOMS)) rooms.delete(item.name)
    }
  }

  function prune(name, r) {
    const now = Date.now()
    for (const [id, rec] of r) if (now - rec.updatedAt > ttlMs) r.delete(id)
    if (r.size === 0) rooms.delete(name)
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const path = url.pathname

    if (req.method === 'GET' && path === '/federation/rendezvous/health') {
      sendJson(res, 200, { ok: true, networks: Object.keys(allowed), openMode })
      return
    }

    const headerToken = tokenFrom(req, undefined, undefined)

    if (req.method === 'POST' && path === '/federation/rendezvous/announce') {
      void (async () => {
        try {
          const body = await readJson(req)
          if (!authorized(body.network, headerToken || body.token) || !NONEMPTY(body.peerId) || !NONEMPTY(body.ticket)) {
            sendJson(res, 403, { ok: false, code: 'forbidden' }); return
          }
          pruneAll() // 写入前先回收，堵住无界增长（S3）
          const r = room(body.network)
          // 单房间条目超限：淘汰最旧的 peer（按 updatedAt 插入顺序，Map 保序）。
          if (!r.has(body.peerId) && r.size >= MAX_PEERS_PER_ROOM) {
            const oldest = r.keys().next().value
            if (oldest !== undefined) r.delete(oldest)
          }
          r.set(body.peerId, {
            name: typeof body.name === 'string' ? body.name : body.peerId,
            ticket: body.ticket.trim(),
            capabilities: Array.isArray(body.capabilities) ? body.capabilities : [],
            updatedAt: Date.now(),
          })
          logger(`announce ${body.network}/${body.peerId}`)
          sendJson(res, 200, { ok: true })
        } catch (err) {
          sendJson(res, 400, { ok: false, code: err?.message === 'payload-too-large' ? 'payload-too-large' : 'invalid-json' })
        }
      })()
      return
    }

    if (req.method === 'GET' && path === '/federation/rendezvous/peers') {
      const network = url.searchParams.get('network') ?? ''
      const token = headerToken || (url.searchParams.get('token') ?? '')
      const exclude = url.searchParams.get('exclude') ?? ''
      if (!authorized(network, token)) { sendJson(res, 403, { ok: false, code: 'forbidden' }); return }
      const r = rooms.get(network)
      if (!r) { sendJson(res, 200, { peers: [] }); return }
      prune(network, r)
      const now = Date.now()
      const peers = [...r.entries()]
        .filter(([id]) => id !== exclude)
        .map(([id, rec]) => ({ peerId: id, name: rec.name, ticket: rec.ticket, capabilities: rec.capabilities, ageMs: now - rec.updatedAt }))
      sendJson(res, 200, { peers })
      return
    }

    if (req.method === 'DELETE' && path === '/federation/rendezvous/announce') {
      void (async () => {
        try {
          const body = await readJson(req)
          if (!authorized(body.network, headerToken || body.token) || !NONEMPTY(body.peerId)) {
            sendJson(res, 403, { ok: false, code: 'forbidden' }); return
          }
          const r = rooms.get(body.network)
          r?.delete(body.peerId)
          if (r && r.size === 0) rooms.delete(body.network)
          logger(`withdraw ${body.network}/${body.peerId}`)
          sendJson(res, 200, { ok: true })
        } catch {
          sendJson(res, 400, { ok: false, code: 'invalid-json' })
        }
      })()
      return
    }

    sendJson(res, 404, { ok: false, code: 'not-found' })
  })

  return {
    async start() {
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, resolve)
      })
      logger(`rendezvous listening ${host}:${port}`)
    },
    async close() {
      await new Promise(resolve => server.close(() => resolve()))
      rooms.clear()
      logger('rendezvous closed')
    },
    /** 测试/运维用：当前登记快照。 */
    snapshot() {
      const out = {}
      for (const [network, r] of rooms) {
        prune(network, r)
        out[network] = [...r.entries()].map(([id, rec]) => ({ peerId: id, ticket: rec.ticket, ageMs: Date.now() - rec.updatedAt }))
      }
      return out
    },
  }
}

// 独立运行入口
// W3：Windows 上 argv[1] 是 C:\...，与 file:///C:/... 永不相等；用 pathToFileURL 规范化比较。
if (process.argv[1] && typeof process.argv[1] === 'string'
  && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const argv = process.argv.slice(2)
  const arg = name => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined }
  let networks = {}
  if (arg('networks')) {
    try { networks = JSON.parse(arg('networks')) }
    catch { console.error('--networks 必须是 JSON，例如 {"team-a":"s3cret"}'); process.exit(1) }
  }
  const server = createRendezvousServer({
    host: arg('host') ?? '127.0.0.1',
    port: Number(arg('port') ?? 44000),
    networks,
    ttlMs: Number(arg('ttl') ?? 60000),
    logger: message => console.log(message),
  })
  server.start().catch(err => { console.error(err); process.exit(1) })
}
