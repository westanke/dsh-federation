/**
 * 防派活死循环回归（2026-12-21 事故）：
 * 1. executor 给联邦派活会话打 fed- 前缀，并在任务正文注入「禁止再派活」约束；
 * 2. federation_dispatch 工具对 fed- 会话硬拒绝（dispatch-loop-guard）。
 * 用法: node test/loop-guard.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const exec = readFileSync(join(root, 'host/executor.js'), 'utf8')
const index = readFileSync(join(root, 'index.js'), 'utf8')

// 1. executor 静态契约
assert.ok(exec.includes("resumeSessionId || `fed-${crypto.randomUUID()}`"), '新建会话应带 fed- 前缀，续接原样保留')
assert.ok(exec.includes('fed-${crypto.randomUUID()}'), '新派活会话应打 fed- 前缀')
assert.ok(exec.includes('严禁调用 federation_dispatch'), '任务正文应注入禁止再派活约束')
assert.ok(exec.includes('FED_GUARD'), '应有 FED_GUARD 约束块')

// 2. 工具硬拦截静态契约
assert.ok(index.includes("sessionId.startsWith('fed-')"), '工具应检查 fed- 前缀')
assert.ok(index.includes('dispatch-loop-guard'), '应返回 dispatch-loop-guard 固定码')

// 3. 运行 executor 验证 sessionId 前缀与正文约束
const { createAgentExecutor } = await import('../host/executor.js')
let seenId, seenMsg
const ctx = {
  agentLoop: {
    async create(id, options, meta) {
      seenId = id
      return {
        id,
        followup(msg) { seenMsg = msg.content[0].text },
        async whenIdle() {},
        session: { ownEvents() { return [
          { type: 'assistant/message', seq: 1, data: { message: { content: [{ type: 'text', text: 'OK' }] } } },
        ] } },
      }
    },
  },
  get: () => undefined,
}
const ex = createAgentExecutor(ctx, {})
const r = await ex.run({ callId: 'c1', capability: 'agent', params: { prompt: 'do task' } }, () => {})
assert.equal(r.ok, true)
assert.ok(seenId.startsWith('fed-'), `sessionId 应带 fed- 前缀，实际 ${seenId}`)
assert.ok(seenMsg.includes('严禁调用 federation_dispatch'), '任务正文应含禁止再派活约束')

// 4. 续接会话保留 fed- 前缀（不重复加）
seenId = ''
await ex.run({ callId: 'c2', capability: 'agent', params: { prompt: 'next', sessionId: 'fed-abc' } }, () => {})
assert.equal(seenId, 'fed-abc', '已有 fed- 前缀的 sessionId 不应重复加')

console.log('PASS loop-guard：fed- 前缀 + 正文约束 + 工具硬拦截 + 续接不重复加前缀')
