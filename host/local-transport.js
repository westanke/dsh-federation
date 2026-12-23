/**
 * 联邦 daemon 的 TCP 传输（federation-v1 · 跨主机加固版）。
 * 变化：listenHost 可配；authToken 首帧握手鉴权；断线重连 + hello 重放；TCP keepalive。
 * 线协议不变：NDJSON over TCP，身份靠首帧 hello 自报 + 白名单。
 *
 * iroh-transport 复用本类：iroh-serve 是纯 TCP 隧道，只搬字节不碰 NDJSON。
 */
import net from 'node:net'
import { createHash, timingSafeEqual } from 'node:crypto'
import { decodeFedEnvelope, encodeFedEnvelope, FED_FRAME_MAX_BYTES } from './transport.js'
import { deriveKey, encryptLine, decryptLine, createLineReplayGuard } from './crypto.js'

/** 未绑定连接握手超时：防止半开连接长期占着 socket 与缓冲区（M1）。 */
const HANDSHAKE_TIMEOUT_MS = 8000

/** 恒定时间 token 比较：先做 SHA-256 定长摘要，避免长度/前缀时序泄露。 */
const safeTokenEqual = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest())
}

export class LocalTcpTransport {
  constructor(options) {
    this.peerId = options.peerId
    this.options = options
    this.audit = options.audit // 可选：AuditLog；审计失败不影响传输
    this.sockets = new Set()
    this.server = undefined
    this.onEnvelope = undefined
    this.closed = false
    /** 缓存已广播过的 hello；新连接/重连时补发，避免握手帧丢失。 */
    this.helloCache = []
    /** 本机 daemon 广播的 hello（含画像）；主动拨号时客户端先发它完成认证。 */
    this.selfHello = undefined
    this.dialTarget = options.dialTo
    /** 端到端加密：给了 sharedSecret 就对 NDJSON 帧做 AES-GCM，否则明文。 */
    this.cryptoKey = typeof options.sharedSecret === 'string' && options.sharedSecret
      ? deriveKey(options.sharedSecret) : undefined
  }

  log(message) {
    this.options.logger?.(`[fed-transport ${this.peerId}] ${message}`)
    // R10：调试输出只允许脱敏摘要；生产环境不应开启 FED_DEBUG。
    if (process.env.FED_DEBUG === '1') {
      const safe = String(message).replace(/(token=|--ticket\s+|TICKET=)(\S+)/gi, '$1<redacted>')
      process.stderr.write(`[fed-transport ${this.peerId}] ${safe}\n`)
    }
  }

  async start(onEnvelope) {
    this.onEnvelope = onEnvelope
    const bindHost = this.options.listenHost ?? '127.0.0.1'
    this.server = net.createServer(socket => this.accept(socket))
    await new Promise((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(this.options.listenPort, bindHost, resolve)
    })
    // 监听端口可传 0（系统分配）：记录实际端口，供测试/动态拨号使用，不固定端口场景。
    this.boundPort = this.server.address()?.port ?? this.options.listenPort
    this.log(`listening ${bindHost}:${this.boundPort}`)
    if (this.dialTarget !== undefined) void this.maintainDial()
  }

  /** 后台保活：对端未起来时不阻塞 daemon.start()，起来后自动连。
   *  指数退避（250ms→30s）避免对端长期不可达时每秒一次 connect 形成重连风暴。 */
  async maintainDial() {
    let backoff = 250
    const MAX_BACKOFF = 30000
    while (!this.closed) {
      try {
        const socket = net.connect(this.dialTarget.port, this.dialTarget.host)
        await new Promise((resolve, reject) => {
          socket.once('connect', resolve)
          socket.once('error', reject)
        })
        backoff = 250 // 连上后重置，避免偶发断连后越退越久
        this.accept(socket)
        // H1：由拨号方先发带 token 的 hello；服务端校验通过后才回发服务端 hello。
        if (this.selfHello) socket.write(this.line(this.selfHello))
        this.log(`connected to ${this.dialTarget.host}:${this.dialTarget.port}`)
        await new Promise(resolve => {
          const done = () => resolve()
          socket.once('close', done)
          socket.once('error', done)
        })
      } catch { /* 对端尚未就绪，指数退避后重试 */ }
      if (!this.closed) {
        await new Promise(resolve => setTimeout(resolve, backoff))
        backoff = Math.min(backoff * 2, MAX_BACKOFF)
      }
    }
  }

  /** 出站 hello 带共享 token；其余帧原样。 */
  outgoing(envelope) {
    if (envelope.t === 'hello' && this.options.authToken) return { ...envelope, token: this.options.authToken }
    return envelope
  }

  line(envelope) {
    const plain = encodeFedEnvelope(this.outgoing(envelope))
    return `${this.cryptoKey ? encryptLine(plain, this.cryptoKey) : plain}\n`
  }

  accept(socket) {
    if (this.closed) { socket.destroy(); return }
    this.sockets.add(socket)
    socket.setKeepAlive(true, 30000)
    if (socket.fedPeerId === undefined) {
      const timer = setTimeout(() => {
        if (socket.fedPeerId === undefined && !socket.destroyed) {
          this.audit?.record('hello-timeout', { reason: 'unbound-handshake' })
          socket.destroy()
        }
      }, HANDSHAKE_TIMEOUT_MS)
      timer.unref?.()
      socket.fedHandshakeTimer = timer
    }
    let buffer = ''
    // 每连接独立抗重放窗口（M10）：新连接重放 helloCache 不应被误判；同一连接重复密文帧拒收。
    const replayGuard = this.cryptoKey ? createLineReplayGuard(4096) : undefined
    socket.setEncoding('utf8')
    socket.on('data', chunk => {
      buffer += chunk
      if (buffer.length > FED_FRAME_MAX_BYTES * 4) {
        this.audit?.record('frame-oversize', { reason: 'buffer-limit' })
        socket.destroy()
        return
      }
      let newline
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (line.length === 0) continue
        // 配了 sharedSecret 就拒绝明文与重复密文帧，防止绕过加密与重放（M4/M10）。
        if (replayGuard?.seen(line)) {
          this.audit?.record('cipher-replay', { reason: 'duplicate-ciphertext' })
          continue
        }
        const plain = this.cryptoKey ? decryptLine(line, this.cryptoKey) : line
        if (plain === null) {
          this.audit?.record('cipher-reject', { reason: 'auth-failed' })
          continue // 密文认证失败：静默丢弃
        }
        const envelope = decodeFedEnvelope(plain)
        if (envelope === undefined) {
          this.audit?.record('frame-invalid', { reason: 'decode-failed' })
          continue
        }
        const from = this.resolveFrom(socket, envelope)
        if (from === undefined) continue
        this.onEnvelope?.(from, envelope)
      }
    })
    const cleanup = () => {
      clearTimeout(socket.fedHandshakeTimer)
      socket.fedHandshakeTimer = undefined
      this.sockets.delete(socket)
    }
    socket.on('close', cleanup)
    socket.on('error', cleanup)
  }

  /** 未绑定连接只认首帧 hello：peerId 在白名单且 token 一致。 */
  resolveFrom(socket, envelope) {
    // R4：已绑定 socket 的后续心跳 hello 也必须校验 token，防止绑定后身份被改写/冒用。
    if (socket.fedPeerId !== undefined) {
      if (envelope.t !== 'hello') return socket.fedPeerId
      if (this.options.authToken && !safeTokenEqual(envelope.token, this.options.authToken)) {
        this.audit?.record('hello-bad-token', { peer: socket.fedPeerId, reason: 'rehello-token-mismatch' })
        this.log('rejected re-hello: bad token')
        socket.destroy()
        return undefined
      }
      return socket.fedPeerId
    }
    if (envelope.t !== 'hello') return undefined
    const claimed = envelope.from
    if (claimed === this.peerId || claimed.length === 0) {
      this.audit?.record('hello-self', { reason: claimed === this.peerId ? 'self' : 'empty' })
      return undefined
    }
    if (this.options.authToken && !safeTokenEqual(envelope.token, this.options.authToken)) {
      this.audit?.record('hello-bad-token', { peer: claimed, reason: 'token-mismatch' })
      this.log('rejected hello: bad token')
      socket.destroy()
      return undefined
    }
    if (Array.isArray(this.options.blockedPeers) && this.options.blockedPeers.includes(claimed)) {
      this.audit?.record('hello-blocked', { peer: claimed })
      this.log(`rejected hello from blocked peer ${claimed}`)
      socket.destroy()
      return undefined
    }
    // 白名单留空 = 接收所有 peer（issue IL4IK4）；非空才按名单拒绝。
    const allowList = Array.isArray(this.options.allowedPeers) ? this.options.allowedPeers : []
    if (allowList.length && !allowList.includes(claimed)) {
      this.audit?.record('hello-unlisted', { peer: claimed, reason: 'peer-not-in-whitelist' })
      this.log(`rejected hello from unlisted peer ${claimed}`)
      socket.destroy()
      return undefined
    }
    socket.fedPeerId = claimed
    clearTimeout(socket.fedHandshakeTimer)
    socket.fedHandshakeTimer = undefined
    this.log(`bound socket to peer ${claimed}`)
    // H1：客户端带 token hello 校验通过后，才回发服务端 hello（此时发 token 安全）。
    for (const hello of this.helloCache) socket.write(this.line(hello))
    return claimed
  }

  async send(target, envelope) {
    const line = this.line(envelope)
    for (const socket of this.sockets) if (socket.fedPeerId === target) socket.write(line)
  }

  async broadcast(envelope) {
    // 只保留最近一条 hello：心跳每次都广播，无界 push 会让重连时重放全部历史握手帧。
    if (envelope.t === 'hello') {
      this.helloCache = [envelope]
      this.selfHello = envelope
    }
    const line = this.line(envelope)
    // H1：未绑定连接不得收到任何帧（含 authToken）；认证通过后由 resolveFrom 补发 helloCache。
    for (const socket of this.sockets) if (socket.fedPeerId !== undefined) socket.write(line)
  }

  knownPeers() {
    const peers = new Set()
    for (const socket of this.sockets) if (socket.fedPeerId !== undefined) peers.add(socket.fedPeerId)
    return [...peers]
  }

  async close() {
    this.closed = true
    for (const socket of this.sockets) socket.destroy()
    this.sockets.clear()
    if (this.server) await new Promise(resolve => this.server.close(() => resolve()))
    this.log('closed')
  }
}
