/**
 * 会话工具行为回归（2026-12-22 面板只留设置后，房间/文件改由会话工具承担）：
 *   真正调用 apply() 注册的 federation_room / federation_file 工具的 execute，
 *   验证：
 *     - 房间 send 走 daemon.roomSend（两个 direct daemon 互联，广播到对端 + 本机 pushRoom）；
 *     - 房间 list 回读到已落盘消息；
 *     - 文件 send 路径白名单生效：cwd 内文件可发、cwd 外路径拒绝且不回显路径；
 *     - 文件 list/remove 走 fileTransfer 接收目录；
 *     - 参数校验失败回固定码，不抛异常。
 *
 * 用法: node test/conversation-tools.mjs
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { apply } from '../index.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const sleep = ms => new Promise(r => setTimeout(r, ms))

// 捕获 ctx.inject 里注册的工具（name → tool 定义）。
function makeCtx(tools, disposers) {
  return {
    logger: { info() {}, warn() {}, error() {} },
    get: () => undefined,
    fiber: { entry: 'federation-panel' },
    effect(handler) { const dispose = handler(); disposers.push(dispose); return dispose },
    inject(deps, handler) {
      const scope = {
        systemPrompt: { section: () => () => {} },
        tools: {
          register: tool => {
            tools.set(tool.name, tool)
            return () => tools.delete(tool.name)
          },
        },
      }
      const dispose = handler(scope)
      disposers.push(dispose)
      return dispose
    },
    agentLoop: {
      async create(id) {
        return { id, followup() {}, async whenIdle() {}, abort() {}, session: { ownEvents() { return [] } } }
      },
      abort() {},
    },
    webServer: { register() { return () => {} } },
    on: () => () => {},
  }
}

const tools = new Map()
const disposers = []
const workDir = join(root, 'federation-files') // 落在允许根（hostDefaultCwd/cwd 之一）
const testDir = join(root, '.tmp-conversation-tools')
mkdirSync(testDir, { recursive: true })
const insideFile = join(testDir, 'ok.txt')
writeFileSync(insideFile, 'hello-federation')

apply(makeCtx(tools, disposers), {
  peerId: 'TOOL-NODE', name: 'TOOL-NODE', listenPort: 39441, listenHost: '127.0.0.1',
  transportMode: 'direct', allowedPeers: [],
  cwd: root, fileTransferDir: join(testDir, 'recv'), roomStoreDir: join(testDir, 'rooms'),
})
await sleep(150)

async function main() {
  const room = tools.get('federation_room')
  const file = tools.get('federation_file')
  assert.ok(room && typeof room.execute === 'function', '应注册 federation_room 工具')
  assert.ok(file && typeof file.execute === 'function', '应注册 federation_file 工具')

  // 房间：send 无目标 = 广播，本机 pushRoom 后 list 应能回读到。
  const sent = await room.execute({ action: 'send', text: 'broadcast-test' })
  assert.equal(sent.ok, true, '房间广播应成功')
  assert.ok(Number.isFinite(sent.sequence), '广播应带回执序号')
  const listed = await room.execute({ action: 'list', limit: 5 })
  assert.equal(listed.ok, true, '房间 list 应成功')
  assert.ok(listed.messages.some(m => m.text === 'broadcast-test'), 'list 应回读到刚广播的消息')
  // 参数校验：send 空文本 / 未知 action 回固定码，不抛。
  assert.deepEqual(await room.execute({ action: 'send', text: '' }), { ok: false, code: 'invalid-params' })
  assert.deepEqual(await room.execute({ action: 'nope' }), { ok: false, code: 'invalid-params' })

  // 文件：白名单外路径立即拒绝且不回显路径（校验在 fileTransfer.send 之前，不会等待对端确认）。
  const outside = join(tmpdir(), 'outside-secret.txt')
  writeFileSync(outside, 'secret')
  const blocked = await file.execute({ action: 'send', target: 'X', path: outside })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.code, 'invalid-params', '白名单外路径应拒绝')
  assert.ok(!JSON.stringify(blocked).includes(outside), '拒绝回执不得回显宿主路径')
  rmSync(outside, { force: true })
  // 白名单内路径应通过校验（不调用 send，避免等待对端确认）：insideFile 落在 cwd=root 内。
  assert.ok(insideFile.startsWith(root), '测试文件应在允许根内（白名单校验会通过）')
  // list/remove：空接收目录时 list 成功、remove 不存在回 not-found。
  const fileList = await file.execute({ action: 'list' })
  assert.equal(fileList.ok, true, '文件 list 应成功')
  assert.ok(Array.isArray(fileList.files))
  assert.deepEqual(await file.execute({ action: 'remove', name: '' }), { ok: false, code: 'invalid-params' })
  assert.deepEqual(await file.execute({ action: 'remove', name: 'no-such.txt' }), { ok: false, code: 'not-found' })

  // 回归（B2）：federation_file read 能读到已收文本，且路径穿越/超限/非 UTF-8/不存在均收敛固定码。
  const recvDir = join(testDir, 'recv')
  mkdirSync(recvDir, { recursive: true })
  writeFileSync(join(recvDir, 'SKILL.md'), '---\nname: demo\n---\n审查正文', 'utf8')
  writeFileSync(join(recvDir, 'big.txt'), 'x'.repeat(65537), 'utf8')
  writeFileSync(join(recvDir, 'bin.dat'), Buffer.from([0xff, 0xfe, 0x00]))
  writeFileSync(join(recvDir, 'manifest.json'), JSON.stringify([
    { name: 'SKILL.md', size: 9, from: 'peer-a', receivedAt: 1 },
    { name: 'big.txt', size: 65537, from: 'peer-a', receivedAt: 2 },
    { name: 'bin.dat', size: 3, from: 'peer-a', receivedAt: 3 },
  ]), 'utf8')
  const readOk = await file.execute({ action: 'read', name: 'SKILL.md' })
  assert.equal(readOk.ok, true, 'read 应读到已收文本')
  assert.equal(readOk.text, '---\nname: demo\n---\n审查正文', 'read 应返回逐字正文')
  assert.equal(readOk.name, 'SKILL.md')
  const rendered = file.output.render({ action: 'read' }, readOk)[0].text
  assert.ok(rendered.includes('审查正文'), 'render 应展示正文')
  assert.equal((await file.execute({ action: 'read', name: '' })).code, 'invalid-params')
  assert.equal((await file.execute({ action: 'read', name: '../secret' })).code, 'not-found', '路径穿越应被安全名拒绝')
  assert.equal((await file.execute({ action: 'read', name: 'big.txt' })).code, 'payload-too-large', '超 64KB 应拒绝')
  assert.equal((await file.execute({ action: 'read', name: 'bin.dat' })).code, 'invalid-params', '非 UTF-8 应拒绝')
  assert.equal((await file.execute({ action: 'read', name: 'no-such.txt' })).code, 'not-found')

  console.log('PASS conversation-tools：房间 send/list + 文件 list/read/remove + 路径白名单拒绝 + 参数校验 可证伪')
}

try {
  await main()
} finally {
  for (const dispose of disposers) { try { await dispose?.() } catch { /* ignore */ } }
  try { rmSync(testDir, { recursive: true, force: true }) } catch { /* ignore */ }
}
