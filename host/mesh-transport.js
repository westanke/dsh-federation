/**
 * 多主机 mesh 传输：把多条子 transport（1 个 serve + N 个 dial）组合成对 daemon 的单一
 * FederationTransport 接口。daemon 不用改——它只知道「一个 transport」。
 *
 * 拓扑：每个节点都起一个 serve（公布自己的 ticket），并从会合服务发现其他所有节点，
 * 为每个节点建一条 dial。任意两节点间可能各有一条 A→B/B→A 连接（冗余但无害），
 * peerTable 按 peerId 去重，send 只投向第一条含 target 的子 transport。
 *
 * MeshManager 负责：起 serve、定期从 discovery 拉 peers、动态挂/摘 dial。
 */
export class MeshTransport {
  constructor({ peerId, logger } = {}) {
    this.peerId = peerId
    this.logger = logger ?? (() => {})
    this.children = new Set()
    this.onEnvelope = undefined
    this.closed = false
    /** 缓存最近一次 hello：动态挂上的 dial 也要补发，否则 helloCache 为空无法握手。 */
    this.lastHello = undefined
  }

  attach(child) {
    this.children.add(child)
    if (this.onEnvelope && !this.closed) {
      void child.start(this.onEnvelope)
        .then(() => { if (this.lastHello) return child.broadcast(this.lastHello) })
        .catch(err => { this.logger(`[mesh] 子 transport 启动失败: ${err.message}`) })
    }
  }

  detach(child) {
    this.children.delete(child)
  }

  async start(onEnvelope) {
    this.onEnvelope = onEnvelope
    for (const child of this.children) await child.start(onEnvelope)
  }

  async send(target, envelope) {
    for (const child of this.children) {
      if (child.knownPeers().includes(target)) { await child.send(target, envelope); return }
    }
  }

  async broadcast(envelope) {
    if (envelope.t === 'hello') this.lastHello = envelope
    for (const child of this.children) await child.broadcast(envelope)
  }

  knownPeers() {
    const set = new Set()
    for (const child of this.children) for (const p of child.knownPeers()) set.add(p)
    return [...set]
  }

  /** daemon 心跳探测到 peer 掉线：转发给所有子 transport。 */
  onPeerLost(peerId) {
    for (const child of this.children) child.onPeerLost?.(peerId)
  }

  async close() {
    this.closed = true
    for (const child of this.children) await child.close()
    this.children.clear()
  }
}

/**
 * 动态 mesh 管理：serve 固定，dial 随会合服务的 peer 列表增删。
 * @param options
 * @param options.mesh MeshTransport 实例
 * @param options.discovery 有 listPeers(exclude) 的会合客户端
 * @param options.selfId 本节点 peerId（发现时排除自己，避免自拨）
  * @param options.allowedPeers 允许互联的 peerId 白名单
   * @param options.blockedPeers 拒绝互联的 peerId 黑名单（优先于白名单）
 * @param options.makeDialTransport (peer) => transport，为某个发现的 peer 建一条 dial
 * @param options.pollMs 发现间隔
 */
export class MeshManager {
  constructor(options) {
    this.mesh = options.mesh
    this.discovery = options.discovery
    this.selfId = options.selfId ?? ''
    this.allowedPeers = Array.isArray(options.allowedPeers) ? options.allowedPeers : []
    this.blockedPeers = Array.isArray(options.blockedPeers) ? options.blockedPeers : []
    this.makeDialTransport = options.makeDialTransport
    this.pollMs = Number(options.pollMs) || 15000
    this.logger = options.logger ?? (() => {})
    this.dials = new Map() // peerId -> transport
    this.timer = undefined
    this.closed = false
  }

  async start() {
    await this.refresh()
    this.timer = setInterval(() => { void this.refresh().catch(err => this.logger(`[mesh] refresh 失败: ${err.message}`)) }, this.pollMs)
    this.timer.unref?.()
  }

  async refresh() {
    if (this.closed || !this.discovery?.configured) return
    const peers = await this.discovery.listPeers(this.selfId)
    const live = new Set()
    for (const p of peers) {
      if (!p?.peerId || !p.ticket || p.peerId === this.selfId) continue
      if (this.blockedPeers.includes(p.peerId)) continue
      // 白名单留空 = 接收所有 peer（issue IL4IK4）；非空才按名单过滤。
      if (this.allowedPeers.length && !this.allowedPeers.includes(p.peerId)) continue
      live.add(p.peerId)
      if (this.dials.has(p.peerId)) continue
      const dial = this.makeDialTransport(p)
      this.dials.set(p.peerId, dial)
      this.mesh.attach(dial)
      this.logger(`[mesh] 连接新 peer ${p.peerId}`)
    }
    // 从会合服务消失的 peer：摘掉并关闭对应 dial。
    for (const [id, dial] of this.dials) {
      if (live.has(id)) continue
      this.mesh.detach(dial)
      this.dials.delete(id)
      await dial.close()
      this.logger(`[mesh] 摘除离线 peer ${id}`)
    }
  }

  async close() {
    this.closed = true
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    for (const dial of this.dials.values()) await dial.close()
    this.dials.clear()
  }
}
