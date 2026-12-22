/**
 * 房间消息读路径回归（0.0.22）：`federation_room list` 不能只读落盘文件。
 * 默认 roomStoreDir 留空时消息只在内存缓冲，工具也必须能列出来；
 * 落盘开启时内存 + 磁盘合并去重，不重复计数。
 * 用法: node test/room-list.mjs
 */
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { apply } from '../index.js'

const dir = join(process.cwd(), `.fed-test-room-list-${process.pid}`)
const disposers = []

function harness(config) {
  const tools = new Map()
  const routes = new Map()
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    get: () => undefined,
    effect(h) { const off = h(); disposers.push(off); return off },
    inject(deps, h) {
      const off = h({
        systemPrompt: { section() { return () => {} } },
        tools: { register(t) { tools.set(t.name, t); return () => tools.delete(t.name) } },
      })
      disposers.push(off)
      return off
    },
    on() { return () => {} },
    agentLoop: { async create(id) { return { id, followup() {}, async whenIdle() {}, abort() {} } } },
    webServer: { register(r) { routes.set(r.path, r.handler); return () => routes.delete(r.path) } },
  }
  apply(ctx, { peerId: 'SELF', transportMode: 'direct', listenPort: 43930, ...config })
  return { tools, routes }
}

const jsonRes = () => {
  const out = { code: 0, body: null }
  return { out, writeHead(c) { out.code = c }, end(t) { out.body = JSON.parse(t) } }
}

try {
  // 1. 默认配置（roomStoreDir 留空）：send 后 list 必须能看到内存消息
  {
    const { tools, routes } = harness({})
    const room = tools.get('federation_room')
    const sent = await room.execute({ action: 'send', text: '内存-only 广播' })
    assert.equal(sent.ok, true, '无落盘时 send 仍应成功')
    const listed = await room.execute({ action: 'list' })
    assert.equal(listed.ok, true)
    assert.equal(listed.messages.length, 1, '默认配置 list 应看到内存消息')
    assert.equal(listed.messages[0].text, '内存-only 广播')
    const roomsRes = jsonRes()
    await routes.get('/federation/room/rooms')({}, roomsRes)
    assert.ok(roomsRes.out.body.rooms.includes('default'), '房间列表应含内存房间')
    const msgRes = jsonRes()
    await routes.get('/federation/room/messages')({ url: '/federation/room/messages' }, msgRes)
    assert.equal(msgRes.out.body.messages.length, 1, 'REST 默认读内存也应可见')
  }

  // 2. 落盘开启：内存 + 磁盘合并，去重后仍是 2 条
  {
    const { tools, routes } = harness({ roomStoreDir: dir })
    const room = tools.get('federation_room')
    await room.execute({ action: 'send', text: '落盘消息 A' })
    await room.execute({ action: 'send', text: '落盘消息 B' })
    const listed = await room.execute({ action: 'list' })
    assert.equal(listed.messages.length, 2, '内存+落盘合并后不应重复计数')
    assert.deepEqual(listed.messages.map(m => m.text), ['落盘消息 A', '落盘消息 B'])
    const roomsRes = jsonRes()
    await routes.get('/federation/room/rooms')({}, roomsRes)
    assert.ok(roomsRes.out.body.rooms.includes('default'))
  }

  console.log('PASS room-list：默认内存可见 + 落盘合并去重 + 房间列表一致')
} finally {
  for (const off of disposers.reverse()) { try { off?.() } catch { /* 清理容错 */ } }
  rmSync(dir, { recursive: true, force: true })
}
