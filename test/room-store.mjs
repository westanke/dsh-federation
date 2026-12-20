/**
 * 房间消息持久化：落盘、回放、容量裁剪、重启后可读。用一个临时目录（工作区内，非 /tmp）。
 * 用法：node test/room-store.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { RoomStore } from '../host/room-store.js'

const dir = mkdtempSync(join(process.env.HOME || '.', '.dsh-fed-room-test-'))
const results = {}
try {
  const store = new RoomStore({ dir, maxLines: 5 })
  results.enabled = store.enabled

  const base = { roomId: 'r1', peerId: 'a', sequence: 1, time: Date.now() }
  for (let i = 0; i < 8; i++) store.append('r1', { ...base, sequence: i, text: `msg-${i}` })
  const read = store.read('r1')
  results.readLatest = read.length === 5 && read[0].text === 'msg-3' && read[4].text === 'msg-7'
  results.rooms = store.rooms().includes('r1')

  // 模拟重启：新建一个实例指向同一目录，应能读到落盘的消息。
  const store2 = new RoomStore({ dir, maxLines: 5 })
  const replay = store2.read('r1')
  results.restartReplay = replay.length === 5 && replay[4].text === 'msg-7'

  // 房间隔离
  store.append('r2', { ...base, roomId: 'r2', text: 'other' })
  results.isolation = store.read('r2').length === 1 && store.read('r2')[0].text === 'other'
} finally {
  rmSync(dir, { recursive: true, force: true })
}

console.log('RESULTS', JSON.stringify(results))
const ok = Object.values(results).every(Boolean)
console.log(ok ? '\nPASS — 房间消息落盘/回放/裁剪/隔离/重启可读正常' : '\nFAIL')
process.exit(ok ? 0 : 1)
