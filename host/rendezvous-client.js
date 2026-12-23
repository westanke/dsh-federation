/**
 * dsh-federation 会合客户端：把本机 iroh ticket 登记到会合服务，或等待对端 ticket。
 *
 * serve 端：拿到 ticket 后 announce（心跳续约，TTL 内不被清理）。
 * dial  端：没有静态 ticket 时，长轮询等一个非自己的 peer 登记，拿到 ticket 去 dial。
 *
 * 只交换 ticket 这类「能力凭证」，不传联邦帧；network+token 与服务端一致才被接受。
 */

const NONEMPTY = v => typeof v === 'string' && v.trim().length > 0

export class RendezvousClient {
  constructor(options) {
    this.baseUrl = String(options.url ?? '').replace(/\/+$/, '')
    this.network = String(options.network ?? '')
    this.token = String(options.token ?? '')
    this.logger = options.logger ?? (() => {})
    this.fetchImpl = options.fetch ?? globalThis.fetch
  }

  get configured() { return NONEMPTY(this.baseUrl) && NONEMPTY(this.network) && NONEMPTY(this.token) }

  async request(path, init) {
    if (!this.fetchImpl) throw new Error('rendezvous 需要 fetch（Node 18+ 或浏览器环境）')
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      // R7：token 走 Header，不进 URL query / 请求体日志。
      headers: { 'Content-Type': 'application/json', 'x-dsh-rendezvous-token': this.token, ...(init?.headers ?? {}) },
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok || body.ok === false) throw new Error(`rendezvous ${path} 失败: ${body.code ?? res.status}`)
    return body
  }

  /** 登记/续约本机的 ticket。 */
  async announce(peerId, name, ticket, capabilities = ['agent']) {
    if (!this.configured) return false
    await this.request('/federation/rendezvous/announce', {
      method: 'POST',
      body: JSON.stringify({ network: this.network, peerId, name, ticket, capabilities }),
    })
    return true
  }

  /** 撤销登记（插件卸载时）。 */
  async withdraw(peerId) {
    if (!this.configured) return false
    try {
      await this.request('/federation/rendezvous/announce', {
        method: 'DELETE',
        body: JSON.stringify({ network: this.network, peerId }),
      })
    } catch (err) {
      this.logger(`rendezvous withdraw 失败: ${err.message}`)
    }
    return true
  }

  /** 单次查询：返回该 network 下除 exclude 外的 peer（含 ticket）。 */
  async listPeers(exclude = '') {
    const qs = new URLSearchParams({ network: this.network, exclude })
    const body = await this.request(`/federation/rendezvous/peers?${qs.toString()}`)
    return Array.isArray(body.peers) ? body.peers : []
  }

  /**
   * 长轮询等待一个可用的对端 ticket。
   * @param {Object} opts
   * @param {string} opts.exclude 自己的 peerId（避免拿到自己）
   * @param {number} opts.timeoutMs 总超时
   * @param {number} opts.pollMs 轮询间隔
   * @returns {Promise<{peerId:string; ticket:string; name:string}>}
   */
  async waitForPeer({ exclude = '', timeoutMs = 120000, pollMs = 1500 } = {}) {
    const deadline = Date.now() + timeoutMs
    let lastPeer = ''
    while (Date.now() < deadline) {
      try {
        const peers = await this.listPeers(exclude)
        const peer = peers.find(p => NONEMPTY(p?.ticket))
        if (peer) {
          if (peer.peerId !== lastPeer) { this.logger(`rendezvous 发现对端 ${peer.peerId}`); lastPeer = peer.peerId }
          return peer
        }
      } catch (err) {
        this.logger(`rendezvous 等待中: ${err.message}`)
      }
      await new Promise(resolve => setTimeout(resolve, pollMs))
    }
    throw new Error(`等待对端 ticket 超时（${timeoutMs}ms）`)
  }
}
