/**
 * 跨主机文件/附件传输验证：
 *   1. 文件名安全 / 分片工具（含中文名、路径穿越拒绝）
 *   2. 两个真实 daemon 经 TCP 互联：A 发 >24KB 文件给 B，B 落盘 + sha256 校验 + A 收到 done
 *   3. REST：send(path) / list / download(二进制) / remove；诊断与 ACL 拒绝
 *   4. 校验失败回固定码、超限拒绝、取消收敛
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { apply } from '../index.js'
import {
  FileTransferService, safeFileName, chunkCount, chunkAt,
  FILE_CHUNK_BYTES, FILE_MAX_BYTES,
} from '../host/file-transfer.js'

const sleep = ms => new Promise(r => setTimeout(r, ms))
const ROOT = path.resolve('.')
const sha = buf => createHash('sha256').update(buf).digest('hex')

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
    statusCode: 0, chunks: [], body: '',
    writeHead(code) { this.statusCode = code },
    write(chunk) { this.chunks.push(Buffer.from(chunk)) },
    end(chunk) { if (chunk) this.chunks.push(Buffer.from(chunk)); this.ended = true },
    buffer() { return Buffer.concat(this.chunks) },
    json() { return JSON.parse(Buffer.concat(this.chunks).toString('utf8') || '{}') },
  }
}
async function call(routes, pathname, body) {
  const handler = routes.get(pathname.split('?')[0])
  assert.ok(handler, `未注册 ${pathname}`)
  const res = mockRes()
  await handler(mockReq(pathname, body), res)
  return res.json()
}

function makeCtx(traces, disposers = []) {
  return {
    logger: { info() {}, warn() {} },
    effect(handler) { const dispose = handler(); disposers.push(dispose); return dispose },
    inject(deps, handler) {
      const scope = { systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} } }
      const dispose = handler(scope)
      disposers.push(dispose)
      return dispose
    },
    agentLoop: {
      async create(id) {
        return {
          ctx: { tools: { restrict() {} }, systemPrompt: { section() {} } },
          id, followup() {}, async whenIdle() {},
          session: { ownEvents() { return [] } }, abort() {},
        }
      },
      abort() {},
    },
    webServer: { register({ path: p, handler }) { traces.routes.set(p, handler); return () => {} } },
  }
}

async function testHelpers() {
  assert.equal(safeFileName('report.txt'), 'report.txt')
  assert.equal(safeFileName('中文 报告.txt'), '中文 报告.txt')
  assert.equal(safeFileName('../etc/passwd'), '')
  assert.equal(safeFileName('/etc/passwd'), '')
  assert.equal(safeFileName('a..b'), '')
  assert.equal(safeFileName('..'), '')
  assert.equal(safeFileName('a\nb.txt'), '')
  assert.equal(safeFileName('x'.repeat(201)), '')
  const buf = Buffer.alloc(FILE_CHUNK_BYTES * 2 + 100, 7)
  assert.equal(chunkCount(buf.length), 3)
  assert.equal(chunkAt(buf, 0).length, FILE_CHUNK_BYTES)
  assert.equal(chunkAt(buf, 2).length, 100)
  console.log('PASS 文件名安全与分片工具')
}

async function testChecksumAndLimits() {
  const dir = await mkdtemp(path.join(ROOT, '.fed-file-unit-'))
  try {
    const sent = []
    const transport = {
      send: async (target, env) => { sent.push({ target, env }) },
      close: async () => {}, knownPeers: () => [], broadcast: async () => {},
    }
    const svc = new FileTransferService({
      transport, identity: { id: 'X' }, dir, isPeerAllowed: () => true, timeoutMs: 2000,
    })
    const id = 'checksum-test'
    svc.onEnvelope('peer1', {
      t: 'file-offer', transferId: id, name: 'x.txt', size: 3,
      sha256: sha(Buffer.from('abc')), chunks: 1,
    })
    svc.onEnvelope('peer1', {
      t: 'file-chunk', transferId: id, seq: 0,
      data: Buffer.from('abd').toString('base64'),
    })
    await sleep(50)
    const done = sent.find(s => s.env.t === 'file-done')
    assert.equal(done?.env.ok, false)
    assert.equal(done?.env.code, 'checksum-mismatch')
    assert.equal(await svc.read('x.txt'), null, '校验失败不应落盘')

    const tooBig = await svc.send({
      target: 'peer1', name: 'big.bin', content: Buffer.alloc(FILE_MAX_BYTES + 1),
    })
    assert.deepEqual(tooBig, { ok: false, code: 'payload-too-large' })
    const badName = await svc.send({
      target: 'peer1', name: '../evil.txt', content: Buffer.from('x'),
    })
    assert.deepEqual(badName, { ok: false, code: 'invalid-params' })
    const denied = await new FileTransferService({
      transport, identity: { id: 'X' }, dir, isPeerAllowed: () => false,
    }).send({ target: 'peer1', name: 'ok.txt', content: Buffer.from('x') })
    assert.deepEqual(denied, { ok: false, code: 'peer-not-found' })

    // 取消：mock transport 永不回 done，cancel 应立即收敛。
    const p = svc.send({ target: 'peer1', name: 'cancel.txt', content: Buffer.from('hello') })
    await sleep(10)
    assert.equal(svc.cancel([...svc.outgoing.keys()][0]), true)
    const cancelled = await p
    assert.equal(cancelled.ok, false)
    assert.equal(cancelled.code, 'cancelled')
    assert.equal(svc.outgoing.size, 0)
    await svc.close()
    console.log('PASS 校验失败/超限/取消收敛')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function testEndToEnd() {
  const dirA = await mkdtemp(path.join(ROOT, '.fed-file-a-'))
  const dirB = await mkdtemp(path.join(ROOT, '.fed-file-b-'))
  const src = path.join(ROOT, '.fed-file-source.bin')
  const content = Buffer.from('跨主机文件传输测试\n'.repeat(3000), 'utf8') // > 24KB，强制分片
  await writeFile(src, content)
  const tracesA = { creates: [], followups: [], routes: new Map() }
  const tracesB = { creates: [], followups: [], routes: new Map() }
  const dispA = []; const dispB = []
  const base = {
    listenHost: '127.0.0.1', transportMode: 'direct',
    heartbeatMs: 60000, peerTtlMs: 180000,
  }
  apply(makeCtx(tracesA, dispA), {
    ...base, peerId: 'A', name: 'A', listenPort: 39161,
    allowedPeers: ['B'], fileTransferDir: dirA,
  })
  apply(makeCtx(tracesB, dispB), {
    ...base, peerId: 'B', name: 'B', listenPort: 39162,
    allowedPeers: ['A'], fileTransferDir: dirB,
    // fileAuthRequired 默认 true：入站 file-offer 需给对端高危及文件授权。
    peerPermissions: { A: { highRiskGranted: true } },
    dialHost: '127.0.0.1', dialPort: 39161,
  })
  await sleep(350)
  try {
    const sent = await call(tracesA.routes, '/federation/file/send', {
      target: 'B', path: src,
    })
    assert.equal(sent.ok, true, `发送失败: ${JSON.stringify(sent)}`)
    assert.equal(sent.name, path.basename(src))
    assert.equal(sent.size, content.length)

    const listed = await call(tracesB.routes, '/federation/file/list')
    assert.equal(listed.available, true)
    assert.equal(listed.files.length, 1)
    assert.equal(listed.files[0].sha256, sha(content))
    assert.equal(listed.files[0].from, 'A')
    // 回归：list 返回绝对路径，收件方无需 find 反查落地位置。
    assert.equal(listed.files[0].path, path.join(dirB, path.basename(src)))
    assert.ok(listed.files[0].receivedAt > 0, '应带 receivedAt')

    // R9：同名文件重复发送不静默覆盖，第二份落盘为 -2 序号文件，原文件保持不变。
    await call(tracesA.routes, '/federation/file/send', { target: 'B', path: src })
    await sleep(60)
    const listed2 = await call(tracesB.routes, '/federation/file/list')
    assert.equal(listed2.files.length, 2, '同名重复发送应保留两份文件')
    const ext = path.extname(path.basename(src))
    const stem = path.basename(src, ext)
    const second = listed2.files.find(f => f.name === `${stem}-2${ext}`)
    assert.ok(second, '重复文件应追加 -2 序号')
    assert.equal(second.sha256, sha(content), '第二份内容校验一致')

    const received = await readFile(path.join(dirB, path.basename(src)))
    assert.deepEqual(received, content, '接收端字节应与源文件一致')
    assert.equal((await stat(path.join(dirB, path.basename(src)))).size, content.length)

    // 二进制下载端点（mockRes 收集字节，不走 JSON）。
    const dl = mockRes()
    const dlHandler = tracesB.routes.get('/federation/file/download')
    await dlHandler(mockReq(`/federation/file/download?name=${encodeURIComponent(path.basename(src))}`), dl)
    assert.equal(dl.statusCode, 200)
    assert.deepEqual(dl.buffer(), content)

    const health = await call(tracesB.routes, '/federation/health')
    assert.equal(health.fileTransfer.enabled, true)
    const diag = await call(tracesA.routes, '/federation/diagnostics')
    assert.ok(diag.checks.some(c => c.name === 'fileTransfer' && c.level === 'ok'))

    // 删除：B 侧移除后 list 为空，下载 404。
    const removed = await call(tracesB.routes, '/federation/file/remove', {
      name: path.basename(src),
    })
    assert.equal(removed.ok, true)
    assert.equal((await call(tracesB.routes, '/federation/file/list')).files.length, 1, '删除原文件后仅剩 -2 副本')
    const removed2 = await call(tracesB.routes, '/federation/file/remove', { name: `${stem}-2${ext}` })
    assert.equal(removed2.ok, true)
    assert.equal((await call(tracesB.routes, '/federation/file/list')).files.length, 0)
    const dl404 = mockRes()
    await dlHandler(mockReq(`/federation/file/download?name=${encodeURIComponent(path.basename(src))}`), dl404)
    assert.equal(dl404.statusCode, 404)

    // 非白名单 peer 发送应被拒（A 的 allowedPeers 只有 B）。
    const denied = await call(tracesA.routes, '/federation/file/send', {
      target: 'C', path: src,
    })
    assert.equal(denied.ok, false)
    assert.equal(denied.code, 'peer-not-found')
    console.log('PASS 端到端：分片/落盘/校验/REST 读写删/诊断/ACL')
  } finally {
    for (const dispose of [...dispA, ...dispB]) {
      try { await dispose?.() } catch { /* 忽略清理失败 */ }
    }
    await sleep(50)
    await rm(dirA, { recursive: true, force: true })
    await rm(dirB, { recursive: true, force: true })
    await rm(src, { force: true })
  }
}

try {
  await testHelpers()
  await testChecksumAndLimits()
  await testEndToEnd()
  console.log('\nALL FILE TRANSFER TESTS PASSED')
} catch (err) {
  console.error('FAILED:', err?.stack || err)
  process.exitCode = 1
}
