/**
 * iroh-serve 子进程管理：serve 产出 ticket，dial 在本地开转发端口。
 * iroh-serve 是纯 TCP 隧道，只搬字节、不碰 NDJSON；联邦协议仍走 LocalTcpTransport。
 *
 * 实测口径（2026-12-19，本机 iroh-serve 0.1.0 native build）：
 *   serve --target 127.0.0.1:P [--relay-mode ap] → stdout 打印 TICKET=<ticket>
 *   dial --ticket <ticket> --listen 127.0.0.1:Q → 本地 Q 端口转发到对端 target
 * 带 --relay-mode ap 时 ticket 约需 10s（要连亚太 relay），不带时亚秒级。
 */
import { spawn } from 'node:child_process'
import net from 'node:net'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { irohServeArgs } from './transport.js'
import { binaryPathForPlatform, defaultDownloadDir } from './iroh-download.js'

/** 从 stdout/stderr 抓 `TICKET=<ticket>`（与桥侧 iroh.ts 同款正则）。 */
export function extractTicket(text) {
  const match = /(?:^|\n)\s*TICKET=(\S+)/.exec(text)
  if (match === null) return null
  const ticket = match[1].trim()
  return ticket.length > 8 ? ticket : null
}

/** 安全加固：ticket 属凭据，不得进入日志或异常文本（M7）。 */
export const redactTicket = text => String(text)
  .replace(/(TICKET=|\s--ticket\s+)([^\s"']+)/gi, '$1<redacted>')

/** 二进制解析：显式 config > IROH_SERVE_BIN > 面板下载的二进制 > PATH 上的 iroh-serve。 */
export function resolveIrohBinary(configured, logger = () => {}) {
  const explicit = (typeof configured === 'string' && configured.trim())
    || process.env.IROH_SERVE_BIN?.trim() || ''
  if (explicit && !/[\x00-\x1f\x7f]/.test(explicit)) {
    // R10/M4：显式二进制做存在性/体积/可选 sha256 校验；
    // 显式钉扎 IROH_SERVE_SHA256 不匹配时 fail-closed，绝不回落下载/PATH 二进制。
    try {
      const resolved = path.resolve(explicit)
      const st = statSync(resolved)
      if (st.isFile() && st.size > 0 && st.size <= 64 * 1024 * 1024) {
        const expected = process.env.IROH_SERVE_SHA256?.trim().toLowerCase()
        if (expected && /^[0-9a-f]{64}$/.test(expected)) {
          const actual = createHash('sha256').update(readFileSync(resolved)).digest('hex')
          if (actual !== expected) {
            const err = new Error(`iroh-serve 二进制 sha256 不匹配（期望 ${expected}，实际 ${actual}）`)
            err.code = 'IROH_SHA256_MISMATCH'
            throw err
          }
          return resolved
        }
        return resolved
      }
    } catch (err) {
      if (err?.code === 'IROH_SHA256_MISMATCH') {
        logger(err.message)
        throw err
      }
      logger('显式 iroh-serve 路径校验失败，回落到自动探测')
    }
  }
  const downloaded = binaryPathForPlatform(defaultDownloadDir(), process.platform, process.arch)
  if (downloaded && existsSync(downloaded)) return downloaded
  return 'iroh-serve'
}

/** 取空闲回环端口（iroh dial --listen 需要确定端口）。 */
export function pickFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
}

function relayArgs(relayMode, relayUrl) {
  if (relayMode === 'ap') return ['--relay-mode', 'ap']
  if (relayMode === 'off') return ['--relay-mode', 'off']
  if (relayMode === 'custom' && relayUrl) return ['--relay-mode', 'custom', '--relay-url', relayUrl]
  return []
}

/**
 * 管一个 iroh-serve 子进程。
 * role='serve'：start() 等到 ticket 出现（从 stdout/stderr 抓）；
 * role='dial'：start() 等到 127.0.0.1:<listenPort> 可连接（本地转发就绪）。
 */
export class IrohTunnel {
  constructor(options) {
    this.role = options.role === 'dial' ? 'dial' : 'serve'
    this.logger = options.logger ?? (() => {})
    this.binary = resolveIrohBinary(options.binary, this.logger)
    this.ticket = typeof options.ticket === 'string' ? options.ticket.trim() : ''
    /** 异步 ticket 来源（如会合服务长轮询）；dial 端没有静态 ticket 时调用。 */
    this.ticketProvider = typeof options.ticketProvider === 'function' ? options.ticketProvider : undefined
    this.listenPort = Number(options.listenPort) || 0
    this.targetPort = Number(options.targetPort) || 0
    this.relayMode = options.relayMode ?? ''
    this.relayUrl = options.relayUrl ?? ''
    this.timeoutMs = Number(options.timeoutMs) || 20000
    this.child = undefined
    this.closed = false
    this.output = ''
    /** 子进程意外退出回调（主动 close/restart 不触发），供上层看门狗重连。 */
    this.onExit = typeof options.onExit === 'function' ? options.onExit : undefined
    /** dial 端的保活连接：iroh dial 是懒建连，第一条本地连接触发上游 iroh 连接，
     *  且这条连接上的首批字节会被丢弃，不能拿它传联邦 hello，所以单独养一条。 */
    this.primer = undefined
  }

  log(message) { this.logger(`[iroh-tunnel ${this.role}] ${message}`) }

  async start() {
    if (this.closed) throw new Error('iroh tunnel closed')
    if (this.role === 'serve') {
      if (!this.targetPort) throw new Error('iroh serve 需要 targetPort')
      this.spawn([...irohServeArgs('serve', this.targetPort), ...relayArgs(this.relayMode, this.relayUrl)])
      await this.waitForTicket()
    } else {
      if (!this.ticket && this.ticketProvider) {
        this.ticket = (await this.ticketProvider()).trim()
        this.log('ticket 来自异步 provider')
      }
      if (!this.ticket) throw new Error('iroh dial 需要 ticket（静态配置或异步 provider）')
      if (!this.listenPort) this.listenPort = await pickFreePort()
      this.spawn([...irohServeArgs('dial', this.listenPort, this.ticket), ...relayArgs(this.relayMode, this.relayUrl)])
      await this.waitForLocalPort()
    }
  }

  spawn(args) {
    this.log(`spawn ${redactTicket(this.binary)} ${redactTicket(args.join(' '))}`)
    const child = spawn(this.binary, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    this.child = child
    const collect = buf => {
      const text = buf.toString('utf8')
      this.output += text
      if (this.output.length > 64 * 1024) this.output = this.output.slice(-32 * 1024)
      if (this.role === 'serve' && !this.ticket) {
        const found = extractTicket(text)
        if (found) { this.ticket = found; this.log('ticket ready') }
      }
    }
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)
    child.on('exit', (code, signal) => {
      if (this.child !== child) return
      this.child = undefined
      if (this.closed) return
      this.log(`iroh-serve exited (code=${code ?? '?'}, signal=${signal ?? '?'})`)
      this.onExit?.({ code, signal })
    })
    child.on('error', err => { this.log(`iroh-serve error: ${redactTicket(err.message)}`) })
  }

  async waitForTicket() {
    const deadline = Date.now() + this.timeoutMs
    while (Date.now() < deadline && !this.ticket) {
      if (!this.child) throw new Error(`iroh-serve 提前退出：${redactTicket(this.output.slice(-300))}`)
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    if (!this.ticket) throw new Error(`等待 TICKET 超时（${this.timeoutMs}ms）`)
    return this.ticket
  }

  async waitForLocalPort() {
    const deadline = Date.now() + this.timeoutMs
    while (Date.now() < deadline) {
      if (!this.child) throw new Error(`iroh-serve 提前退出：${redactTicket(this.output.slice(-300))}`)
      try {
        const socket = net.connect(this.listenPort, '127.0.0.1')
        await new Promise((resolve, reject) => {
          socket.once('connect', resolve)
          socket.once('error', reject)
        })
        this.primer = socket
        socket.on('error', () => {})
        this.log(`local forward ready on 127.0.0.1:${this.listenPort}`)
        // 等 dial 日志出现「建连完成」：上游 iroh 连接就绪，后续流复用它。
        const readyDeadline = Date.now() + this.timeoutMs
        while (Date.now() < readyDeadline && !this.output.includes('建连完成')) {
          if (!this.child) {
            // L6：子进程提前退出时先销毁刚建的 primer，再抛错，避免连接泄漏。
            this.primer?.destroy()
            this.primer = undefined
            throw new Error(`iroh dial 提前退出：${redactTicket(this.output.slice(-300))}`)
          }
          await new Promise(resolve => setTimeout(resolve, 100))
        }
        if (!this.output.includes('建连完成')) this.log('未观察到「建连完成」日志，仍继续')
        return
      } catch {
        // 连接失败/超时路径：primer 可能已建立，统一销毁避免悬挂（L6）。
        this.primer?.destroy()
        this.primer = undefined
        await new Promise(resolve => setTimeout(resolve, 200))
      }
    }
    throw new Error(`等待本地转发端口超时（${this.timeoutMs}ms）`)
  }

  async stop() {
    this.closed = true
    this.primer?.destroy()
    this.primer = undefined
    const child = this.child
    this.child = undefined
    if (child && !child.killed) child.kill('SIGTERM')
  }

  /**
   * 重连：杀掉旧 dial 进程、清空旧 ticket，重新 start()
   * （serve 端重启会换 endpoint id → 新 ticket，必须经 ticketProvider 重新发现）。
   * 仅用于 dial 角色的自动接管；serve 端 ticket 变了要重新发布，由上层负责。
   */
  async restart() {
    if (this.role !== 'dial') throw new Error('只有 dial 角色支持 restart')
    this.closed = false
    this.ticket = ''
    this.primer?.destroy()
    this.primer = undefined
    const child = this.child
    this.child = undefined
    if (child && child.exitCode === null) {
      // 等旧进程真正退出再起新的，否则新旧 dial 抢同一 listenPort，新进程 bind 失败。
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 2000)
        child.once('exit', () => { clearTimeout(timer); resolve() })
        child.kill('SIGTERM')
      })
    }
    await this.start()
  }
}
