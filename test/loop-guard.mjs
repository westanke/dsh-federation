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
assert.ok(index.includes('/^fed-/i.test(sessionId)'), '工具应检查 fed- 前缀（大小写不敏感）')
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

// 5. 【防绕过】外部显式非 fed- sessionId 必须强制加前缀，否则工具层守卫失效形成 A→B→A 回环
seenId = ''
await ex.run({ callId: 'c3', capability: 'agent', params: { prompt: 'next', sessionId: 'custom-session' } }, () => {})
assert.equal(seenId, 'fed-custom-session', '外部 sessionId 应强制加 fed- 前缀')

// 6. 【防绕过】大小写变体不重复加前缀（工具守卫已改大小写不敏感）
seenId = ''
await ex.run({ callId: 'c4', capability: 'agent', params: { prompt: 'next', sessionId: 'FED-abc' } }, () => {})
assert.equal(seenId, 'FED-abc', '已是 fed- 前缀（大小写不敏感）不重复加')

// 7. 工具层守卫静态契约：大小写不敏感 + exec.agent 缺失 fail-closed + 禁派生子 agent + 幂等键
assert.ok(index.includes('if (!sessionId || /^fed-/i.test(sessionId))'), '工具守卫应大小写不敏感且 fail-closed')
assert.ok(exec.includes('严禁派生 subagent'), 'FED_GUARD 应禁派生子 agent 绕过')
assert.ok(index.includes("idempotencyKey: { type: 'string'"), '工具 schema 应支持幂等键')

console.log('PASS loop-guard：fed- 前缀 + 正文约束 + 工具硬拦截 + 显式 sid 强制前缀 + 大小写 + 幂等键')
