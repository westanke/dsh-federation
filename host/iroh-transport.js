/**
 * iroh 联邦传输：iroh-serve 纯 TCP 隧道 + LocalTcpTransport
 * （NDJSON 分帧 + token 握手鉴权 + 断线重连 + hello 重放）。
 * daemon / executor 完全不用改，只换传输层。
 *
 * serve 端：本机 LocalTcpTransport 监听 127.0.0.1:<listenPort>，iroh serve --target 该端口；
 * dial  端：iroh dial --ticket ... 在 127.0.0.1:<localPort> 开转发，LocalTcpTransport 拨它。
 * ticket 由 serve 端经 REST /federation/iroh-ticket 或带外方式交给 dial 端。
 */
import { LocalTcpTransport } from './local-transport.js'
import { IrohTunnel } from './iroh-tunnel.js'

export class IrohTransport {
  constructor(options) {
    this.peerId = options.peerId
    this.options = options
    this.role = options.irohRole === 'dial' ? 'dial' : 'serve'
    this.logger = options.logger ?? (() => {})
    this.autoReconnect = options.autoReconnect !== false
    this.reconnectTimer = undefined
    this.watchTimer = undefined
    this.reconnectBackoff = Number(options.reconnectBackoffMs) || 2000
    this.maxReconnectBackoff = Number(options.maxReconnectBackoffMs) || 30000
    this.peerDownMs = Number(options.peerDownMs) || 12000
    this.reconnecting = false
    this._hadPeer = false
    this._lastPeerAt = 0
    this._canReconnect = this.role === 'dial' && this.autoReconnect
      && typeof options.irohTicketProvider === 'function'
    this.tunnel = new IrohTunnel({
      role: this.role,
      binary: options.irohBinary,
      ticket: options.irohTicket,
      ticketProvider: options.irohTicketProvider,
      targetPort: options.listenPort,
      listenPort: options.irohLocalPort,
      relayMode: options.irohRelayMode,
      relayUrl: options.irohRelayUrl,
      timeoutMs: options.irohTicketTimeoutMs,
      logger: options.logger,
      // 只有 dial 角色且给了 ticketProvider（会合发现）才自动接管：
      // 静态 ticket 的场景对端重启后 ticket 变了也拿不到新的，重连无意义。
      onExit: this._canReconnect ? () => this.scheduleReconnect() : undefined,
    })
    this.inner = new LocalTcpTransport({
      peerId: options.peerId,
      listenPort: this.role === 'serve' ? Number(options.listenPort) || 0 : 0,
      listenHost: '127.0.0.1',
      allowedPeers: Array.isArray(options.allowedPeers) ? options.allowedPeers : [],
      blockedPeers: Array.isArray(options.blockedPeers) ? options.blockedPeers : [],
      authToken: options.authToken ?? '',
      logger: options.logger,
      audit: options.audit,
    })
    this.closed = false
  }

  /** serve 端对外发布的 ticket（dial 端需要它）。 */
  get ticket() { return this.tunnel.ticket }

  async start(onEnvelope) {
    if (this.role === 'serve') {
      // 先让本机监听起来，iroh serve 的 --target 才有可达目标。
      await this.inner.start(onEnvelope)
      await this.tunnel.start()
    } else {
      await this.tunnel.start()
      this.inner.dialTarget = { host: '127.0.0.1', port: this.tunnel.listenPort }
      await this.inner.start(onEnvelope)
    }
    this.startWatchdog()
  }

  /** daemon 心跳探测到目标 peer 掉线：dial 角色触发重连。 */
  onPeerLost(peerId) {
    // daemon 只在 peerLastSeen 有条目且超时时才调用，这本身就证明曾连上过，
    // 不必依赖看门狗轮询设置的 _hadPeer（快速建连+快速断开时轮询来不及看到）。
    if (!this._canReconnect) return
    this.logger?.(`[fed-iroh] 目标 peer ${peerId} 掉线，触发接管`)
    this._hadPeer = false
    this.scheduleReconnect()
  }

  /** 基于 peer 存活的看门狗：曾连上过但对端消失超过 peerDownMs 时触发重连。 */
  startWatchdog() {
    if (!this._canReconnect || this.watchTimer) return
    const check = () => {
      if (this.closed) return
      const peers = this.inner.knownPeers()
      if (peers.length > 0) { this._hadPeer = true; this._lastPeerAt = Date.now() }
      else if (this._hadPeer && Date.now() - this._lastPeerAt > this.peerDownMs) {
        this._hadPeer = false // 重置，避免重连未成功时反复触发
        this.scheduleReconnect()
      }
      this.watchTimer = setTimeout(check, 3000)
    }
    this.watchTimer = setTimeout(check, 3000)
  }

  async send(target, envelope) { return this.inner.send(target, envelope) }
  async broadcast(envelope) { return this.inner.broadcast(envelope) }
  knownPeers() { return this.inner.knownPeers() }

  /**
   * 看门狗：dial 进程意外退出（对端 serve 重启/换 ticket）后，经 ticketProvider
   * 重新发现新 ticket 并重建隧道；指数退避，避免抖动。
   */
  scheduleReconnect() {
    if (this.closed || this.reconnecting || this.reconnectTimer) return
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = undefined
      if (this.closed) return
      this.reconnecting = true
      try {
        this.logger?.('[fed-iroh] 隧道断开，重新发现 ticket 并接管...')
        await this.tunnel.restart()
        // 重连后本地转发端口可能变（若原来是 0），更新拨号目标。
        this.inner.dialTarget = { host: '127.0.0.1', port: this.tunnel.listenPort }
        this._hadPeer = false
        this._lastPeerAt = Date.now()
        this.reconnectBackoff = Number(this.options.reconnectBackoffMs) || 2000
        this.logger?.('[fed-iroh] 隧道已重建')
      } catch (err) {
        this.logger?.(`[fed-iroh] 重连失败: ${err.message}`)
        this.reconnectBackoff = Math.min(this.maxReconnectBackoff, this.reconnectBackoff * 2)
      } finally {
        this.reconnecting = false
      }
    }, this.reconnectBackoff)
  }

  async close() {
    this.closed = true
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    if (this.watchTimer) clearTimeout(this.watchTimer)
    this.reconnectTimer = undefined
    this.watchTimer = undefined
    await this.inner.close()
    await this.tunnel.stop()
  }
}
