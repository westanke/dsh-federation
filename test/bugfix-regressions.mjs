/**
 * 代码审查修复的回归用例（2026-12-20）：
 *   1. hello 帧 capabilities 非数组时不再抛 TypeError
 *   2. LocalTcpTransport.close() 未 start 时不再永久挂起
 *   3. hello 广播只保留最近一条，重连不再重放全部历史握手帧
 *   4. 面板流式派活的 callId 不被 chunk 事件清空（取消按钮可用）
 *   5. 面板 tab 条件括号修复（房间/文件标签不渲染 peer 列表）
 *   6. daemon.start() 失败有 catch，不产生 unhandled rejection
 *   7. 面板按钮用的主题变量必须真实存在（--dsw-alias-accent-primary 等不存在导致白字透明底隐形）
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { decodeFedEnvelope } from '../host/transport.js'
import { LocalTcpTransport } from '../host/local-transport.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = rel => readFileSync(join(root, rel), 'utf8')

// 1. 畸形 capabilities 归一为 []
const env = decodeFedEnvelope(JSON.stringify({
  v: 1, t: 'hello', from: 'B', name: 'B', capabilities: 'not-array',
}))
assert.ok(env, 'hello 帧应被解析')
assert.deepEqual(env.capabilities, [], '非数组 capabilities 必须归一为空数组')

// 2. 未 start 就 close 不能挂起
const t = new LocalTcpTransport({ peerId: 'A', listenPort: 0 })
let timer
try {
  await Promise.race([
    t.close(),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('close() 永久挂起')), 300) }),
  ])
} finally {
  clearTimeout(timer)
}

// 3. helloCache 只保留最近一条
const t2 = new LocalTcpTransport({ peerId: 'A', listenPort: 0 })
await t2.broadcast({ v: 1, t: 'hello', from: 'A', name: 'first', capabilities: [] })
await t2.broadcast({ v: 1, t: 'hello', from: 'A', name: 'second', capabilities: [] })
assert.equal(t2.helloCache.length, 1, 'helloCache 只保留最新一条')
assert.equal(t2.helloCache[0].name, 'second')

// 4/5. 面板静态契约
const client = read('client.js')
assert.ok(!client.includes("callId: ev.callId || ''"), 'chunk 分支不得用 ev.callId 覆盖 callId')
assert.ok(client.includes('setOut({ ok: true, text, callId })'), 'chunk 分支必须保留局部 callId')
assert.ok(client.includes("tab === 'invoke' && (peers.length === 0"), 'tab 条件必须加括号，避免 room/file 渲染 peer 列表')

// 6. daemon.start 失败要有 catch
const index = read('index.js')
assert.ok(index.includes('.catch(err => ctx.logger?.warn?.(`[federation] daemon 启动失败:'),
  'daemon.start() 必须有 catch')

// 7. 面板 CSS 主题变量白名单：DSH 主题里不存在的变量会让按钮/输入框隐形。
//    官方按钮配对 = button-primary-fill（底）+ label-primary-foreground（字）。
const DEFINED_TOKENS = new Set([
  'label-primary', 'label-secondary', 'border-l1',
  'bg-layer-1', 'bg-layer-2', 'brand-primary',
  'button-primary-fill', 'label-primary-foreground',
  'state-error-primary', 'state-idle-primary', 'state-success-primary', 'state-warn-primary',
])
const cssTokens = [...client.matchAll(/--dsw-alias-([a-z0-9-]+)/g)].map(m => m[1])
for (const token of cssTokens) {
  assert.ok(DEFINED_TOKENS.has(token), `client.js 用了 DSH 主题里不存在的变量 --dsw-alias-${token}（会导致元素隐形）`)
}
assert.ok(client.includes('background:var(--dsw-alias-button-primary-fill,#2563eb)'),
  '按钮背景必须用官方 button-primary-fill 并带 fallback')
assert.ok(client.includes('color:var(--dsw-alias-label-primary-foreground,#fff)'),
  '按钮文字必须用官方 label-primary-foreground 并带 fallback')

console.log('PASS 代码审查回归：畸形帧/close 挂起/helloCache/面板 callId/tab 条件/daemon 启动失败/主题变量存在性')
