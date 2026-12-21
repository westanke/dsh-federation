/**
 * 可证伪安全断言（dsh-federation · 纯 JS ESM）。
 *
 * 借鉴 ds-harness-remote AGENTS.md §4：安全性质必须写成可证伪断言并有测试认领，
 * 不许写「已具备」。本文件把散落在 host/ 的安全判据集中成一张断言表：
 *   1. 文件名路径注入   → host/file-transfer.js  safeFileName
 *   2. 单文件体积上限   → host/file-transfer.js  FileTransferService.send / onEnvelope(file-offer)
 *   3. sha256 校验不符  → host/file-transfer.js  FileTransferService._finalize
 *   4. 失败不回显路径   → host/executor.js        createAgentExecutor.attempt / run
 *   5. sessionId 字符集 → host/executor.js        safeSessionId
 *   6. 上下文有界       → host/executor.js        buildContextText
 *   7. 帧上限           → host/transport.js       decodeFedEnvelope
 *   8. 版本不符帧       → host/transport.js       decodeFedEnvelope
 *   9. 来源覆盖         → host/transport.js       createLoopbackHub().send/broadcast
 *
 * 每条断言都是独立小函数；任何一条实现被破坏，对应 assert 都会抛错使整测失败。
 * 只新建本文件，不改任何已有源码（发现断言不成立只标 TODO，绝不改源码凑数）。
 * 临时目录落工作区（遵 AGENTS.md：禁写 /tmp），跑完即清理。
 */
import assert from 'node:assert/strict'
import { createHash, webcrypto } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'

import {
  FileTransferService, safeFileName,
} from '../host/file-transfer.js'
import {
  createAgentExecutor, safeSessionId, buildContextText,
  CONTEXT_MAX_MESSAGES, CONTEXT_MAX_CHARS, CONTEXT_ITEM_MAX_CHARS,
} from '../host/executor.js'
import {
  decodeFedEnvelope, encodeFedEnvelope, createLoopbackHub,
  FED_FRAME_MAX_BYTES, FED_WIRE_VERSION,
} from '../host/transport.js'

// 兼容旧 Node：executor 内部用全局 crypto.randomUUID()，缺则兜底。
if (typeof globalThis.crypto?.randomUUID !== 'function') globalThis.crypto = webcrypto

const ROOT = process.cwd()
const sha = buf => createHash('sha256').update(buf).digest('hex')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** 只收集已认领并跑过的断言名，末尾据此打印准确条数。 */
const claims = []
async function claim(name, fn) {
  await fn()
  claims.push(name)
}

/** 1. 文件名路径注入：../x、a/b、a\b、控制字符、空名一律拒绝。 */
async function assertFileNameInjection() {
  const rejected = [
    '../x', 'a/b', 'a\\b', '..\\x', '/etc/passwd',
    'a\x00b.txt', 'a\x1fb.txt', 'a\nb.txt', 'a\rb.txt',
    '', '   ', '.', '..', 'a..b', 'x'.repeat(201),
  ]
  for (const bad of rejected) {
    assert.equal(safeFileName(bad), '', `路径注入文件名应被拒绝: ${JSON.stringify(bad)}`)
  }
  // 合法对照：证明不是「一律拒绝」，断言本身可被证伪。
  assert.equal(safeFileName('报告-2026.txt'), '报告-2026.txt')
}

/** 2. 单文件体积上限：超限发送被拒；超限 offer 接收端回固定码且不建缓冲。 */
async function assertFileSizeCap(dir) {
  const sent = []
  const transport = {
    send: async (_target, env) => { sent.push(env) },
    broadcast: async () => {}, knownPeers: () => [], close: async () => {},
  }
  const svc = new FileTransferService({
    transport, identity: { id: 'X' }, dir, maxFileBytes: 8,
    isPeerAllowed: () => true, timeoutMs: 500,
  })
  const tooBig = await svc.send({ target: 'peer1', name: 'big.bin', content: Buffer.alloc(9) })
  assert.deepEqual(tooBig, { ok: false, code: 'payload-too-large' }, '发送端超限应被拒（固定码）')

  svc.onEnvelope('peer1', {
    t: 'file-offer', transferId: 'over-cap', name: 'z.bin', size: 9,
    sha256: sha(Buffer.alloc(9)), chunks: 1,
  })
  const done = sent.find(env => env.t === 'file-done')
  assert.equal(done?.ok, false, '超限 offer 不应被接受')
  assert.equal(done?.code, 'invalid-params', '超限 offer 应回固定码（接收端 CODE.INVALID）')
  assert.equal(svc.incoming.has('over-cap'), false, '超限 offer 不应建立接收缓冲')
  await svc.close()
}

/** 3. sha256 校验不符 → file-done ok:false code=checksum-mismatch，且不落盘。 */
async function assertChecksumMismatch(dir) {
  const sent = []
  const transport = {
    send: async (_target, env) => { sent.push(env) },
    broadcast: async () => {}, knownPeers: () => [], close: async () => {},
  }
  const svc = new FileTransferService({
    transport, identity: { id: 'X' }, dir,
    isPeerAllowed: () => true, timeoutMs: 1000,
  })
  // offer 声明 'abc' 的 sha256，实际分片送 'abd' → 校验必不符。
  svc.onEnvelope('peer1', {
    t: 'file-offer', transferId: 'cs-1', name: 'check.txt', size: 3,
    sha256: sha(Buffer.from('abc')), chunks: 1,
  })
  svc.onEnvelope('peer1', {
    t: 'file-chunk', transferId: 'cs-1', seq: 0,
    data: Buffer.from('abd').toString('base64'),
  })
  await sleep(40) // 等异步 _finalize 完成
  const done = sent.find(env => env.t === 'file-done')
  assert.equal(done?.ok, false, '校验失败必须回 ok:false')
  assert.equal(done?.code, 'checksum-mismatch', '校验失败必须回固定码 checksum-mismatch')
  assert.equal(await svc.read('check.txt'), null, '校验失败绝不能落盘')
  await svc.close()
}

/** 4. 失败不回显路径：create 抛含绝对路径的错时，只回固定码且结果无路径片段。 */
async function assertNoPathLeak() {
  const secret = '/home/wangke/secret-project/private.key'
  const ctx = {
    agentLoop: {
      async create() { throw new Error(`ENOENT: cannot open ${secret}`) },
      abort() {},
    },
  }
  let emitted = 0
  const executor = createAgentExecutor(ctx, { modelChain: [] })
  const result = await executor.run(
    { capability: 'agent', params: { prompt: 'hi' } },
    () => { emitted++ },
  )
  assert.equal(result.ok, false)
  assert.equal(result.code, 'runtime-error', '底层异常应收敛为固定码 runtime-error')
  const text = JSON.stringify(result)
  assert.equal(text.includes('/'), false, '结果中不得出现路径分隔符')
  assert.equal(text.includes('wangke'), false, '结果中不得出现宿主路径片段')
  assert.equal(text.includes('secret-project'), false, '结果中不得出现宿主路径片段')
  assert.equal(emitted, 0, '失败路径不应 emit 正文')
}

/** 5. sessionId 安全字符集：[A-Za-z0-9_-]{1,128}；非法值退化为 ''（走新 UUID）。 */
async function assertSessionIdCharset() {
  for (const ok of ['abc-123_XYZ', 'A', '0'.repeat(128), 'sess_01-AB']) {
    assert.equal(safeSessionId(ok), ok, `合法 sessionId 应原样返回: ${ok}`)
  }
  for (const bad of ['a/b', '../x', 'a b', '', '   ', 'a'.repeat(129), '中文', 'a\x00b', null, undefined, 123]) {
    assert.equal(safeSessionId(bad), '', `非法 sessionId 应返回空串: ${String(bad)}`)
  }
}

/** 6. 上下文有界：超 20 条 / 单条超 2000 字 / 总量超 16000 字均被截断。 */
async function assertContextBounded() {
  // (a) 条数：只保留最后 CONTEXT_MAX_MESSAGES 条。
  const many = Array.from({ length: CONTEXT_MAX_MESSAGES + 5 }, (_, i) => ({ role: 'user', text: `M${i}` }))
  const bounded = buildContextText(many)
  assert.equal(bounded.includes('M0'), false, '超出条数的开头消息应被丢弃')
  assert.equal(bounded.includes(`M${CONTEXT_MAX_MESSAGES + 4}`), true, '最后一条消息应保留')

  // (b) 单条字符：截断到 CONTEXT_ITEM_MAX_CHARS。
  const longText = buildContextText([{ role: 'user', text: 'A'.repeat(CONTEXT_ITEM_MAX_CHARS + 100) }])
  const extracted = longText.slice(longText.indexOf('[user] ') + '[user] '.length)
  assert.equal(extracted.length, CONTEXT_ITEM_MAX_CHARS, '单条消息应截断到 2000 字')

  // (c) 总量字符：累计到 CONTEXT_MAX_CHARS 即停，后续条目不进文本。
  const per = 900
  const total = Array.from({ length: CONTEXT_MAX_MESSAGES }, (_, i) =>
    `${String(i).padStart(2, '0')}#${'Z'.repeat(per - 3)}`)
  assert.equal(total.every(t => t.length === per), true, '测试夹具每条应为 900 字')
  assert.ok(per * CONTEXT_MAX_MESSAGES > CONTEXT_MAX_CHARS, '测试夹具总量应超过 16000 字')
  const capped = buildContextText(total)
  assert.equal(capped.includes('16#'), true, '总量上限内的条目应保留')
  assert.equal(capped.includes('17#'), false, '总量超限后的条目应被截断')
}

/** 7. 帧上限：decodeFedEnvelope 对超 FED_FRAME_MAX_BYTES 的行返回 undefined。 */
async function assertFrameSizeCap() {
  const big = encodeFedEnvelope({
    v: FED_WIRE_VERSION, t: 'room', from: 'A', roomId: 'r',
    text: 'x'.repeat(FED_FRAME_MAX_BYTES + 1), sequence: 1, time: 1,
  })
  assert.ok(big.length > FED_FRAME_MAX_BYTES, '测试夹具应构造出超长合法帧')
  assert.equal(decodeFedEnvelope(big), undefined, '超 64KB 的帧应被静默丢弃')
  // 对照：合法短帧能解码，证明上面因「长度」而非「非法 JSON」被拒。
  const ok = encodeFedEnvelope({
    v: FED_WIRE_VERSION, t: 'room', from: 'A', roomId: 'r', text: 'hi', sequence: 1, time: 1,
  })
  assert.equal(decodeFedEnvelope(ok)?.t, 'room', '合法帧应能解码')
}

/** 8. 版本不符帧：decodeFedEnvelope 对 v != FED_WIRE_VERSION 返回 undefined。 */
async function assertVersionMismatch() {
  const bad = encodeFedEnvelope({
    v: FED_WIRE_VERSION + 1, t: 'room', from: 'A', roomId: 'r', text: 'hi', sequence: 1, time: 1,
  })
  assert.equal(decodeFedEnvelope(bad), undefined, '版本不符的帧应被静默丢弃')
  const ok = encodeFedEnvelope({
    v: FED_WIRE_VERSION, t: 'room', from: 'A', roomId: 'r', text: 'hi', sequence: 1, time: 1,
  })
  assert.equal(decodeFedEnvelope(ok)?.v, FED_WIRE_VERSION, '版本正确的帧应能解码')
}

/** 9. 来源覆盖：LoopbackTransport 用传输层 from 覆盖帧内自报 from。 */
async function assertSourceOverride() {
  const hub = createLoopbackHub()
  const seenA = []
  const seenB = []
  const a = hub.transport('A')
  const b = hub.transport('B')
  await a.start((from, env) => seenA.push({ from, env }))
  await b.start((from, env) => seenB.push({ from, env }))

  const forged = { v: 1, t: 'room', from: 'EVE-FORGED', roomId: 'r', text: 'hi', sequence: 1, time: 1 }
  await a.send('B', forged)
  assert.equal(seenB.length, 1, 'B 应收到 A 发出的帧')
  assert.equal(seenB[0].from, 'A', '接收方看到的来源是传输层真实身份')
  assert.equal(seenB[0].env.from, 'A', '帧内自报 from 应被真实来源覆盖')
  assert.notEqual(seenB[0].env.from, 'EVE-FORGED', '伪造来源不得透到接收方')

  await a.broadcast(forged)
  assert.equal(seenB.length, 2, 'B 应收到 A 的广播帧')
  assert.equal(seenB[1].from, 'A', 'broadcast 同样应用真实来源覆盖')
  await a.close()
  await b.close()
}

const dir = await mkdtemp(path.join(ROOT, '.fed-sec-assert-'))
try {
  await claim('1 文件名路径注入', assertFileNameInjection)
  await claim('2 单文件体积上限', () => assertFileSizeCap(dir))
  await claim('3 sha256 校验不符', () => assertChecksumMismatch(dir))
  await claim('4 失败不回显路径', assertNoPathLeak)
  await claim('5 sessionId 安全字符集', assertSessionIdCharset)
  await claim('6 上下文有界', assertContextBounded)
  await claim('7 帧上限', assertFrameSizeCap)
  await claim('8 版本不符帧', assertVersionMismatch)
  await claim('9 来源覆盖', assertSourceOverride)
  console.log(`PASS security：${claims.length} 条断言可证伪`)
} catch (err) {
  console.error('FAILED:', err?.stack || err)
  process.exitCode = 1
} finally {
  await rm(dir, { recursive: true, force: true })
}
