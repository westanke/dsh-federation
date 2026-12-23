/**
 * 回执绝对时间 + 防自动续跑 + 防二次转派回归（2026-12-21 用户定）：
 *   1. executor 成功/失败结果都带 startedAt/endedAt（ISO 8601）+ 可读时钟 + durationMs；
 *   2. FED_GUARD 正文禁 create_goal / resume / 定时续跑 / 再派活；
 *   3. 执行层订阅 goal/changed，对派活会话被 arm 的 goal 立即 disarm（掐断 goal-round-driver）；
 *   4. daemon 的 invoke-done 失败分支透传时间字段；
 *   5. federation_dispatch 工具 output schema/render 带绝对时间。
 * 用法: node test/receipt-time.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createAgentExecutor } from '../host/executor.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const execSrc = readFileSync(join(root, 'host/executor.js'), 'utf8')
const daemonSrc = readFileSync(join(root, 'host/daemon.js'), 'utf8')
const indexSrc = readFileSync(join(root, 'index.js'), 'utf8')

const assistantEvents = () => [
  { type: 'assistant/message', seq: 1, data: { turn: 1, step: 1,
    message: { role: 'assistant', content: [{ type: 'text', text: 'OK' }] } } },
]

// ── 1. 成功结果带绝对时间 ──
{
  const ctx = {
    agentLoop: {
      async create(id) {
        return {
          ctx: { tools: { restrict() {} }, systemPrompt: { section() {} } },
          id,
          followup() {},
          async whenIdle() {},
          session: { ownEvents: assistantEvents },
        }
      },
    },
    get: () => undefined,
  }
  const ex = createAgentExecutor(ctx, {})
  const r = await ex.run({ callId: 't1', capability: 'agent', params: { prompt: 'do' } }, () => {})
  assert.equal(r.ok, true)
  assert.match(r.result.startedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, 'startedAt 应为 ISO 8601')
  assert.match(r.result.endedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, 'endedAt 应为 ISO 8601')
  assert.match(r.result.startedAtText, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/, 'startedAtText 应为本地可读')
  assert.match(r.result.endedAtText, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/, 'endedAtText 应为本地可读')
  assert.ok(Number.isInteger(r.result.durationMs) && r.result.durationMs >= 0, 'durationMs 为非负整数')
  console.log('PASS 成功结果带 startedAt/endedAt（ISO+可读）+ durationMs')
}

// ── 2. 失败结果同样带绝对时间 ──
{
  const ctx = {
    agentLoop: {
      async create() { throw new Error('boom') }, // create 抛错 → runtime-error
    },
    get: () => undefined,
  }
  const ex = createAgentExecutor(ctx, {})
  const r = await ex.run({ callId: 't2', capability: 'agent', params: { prompt: 'do' } }, () => {})
  assert.equal(r.ok, false)
  assert.match(r.startedAt, /^\d{4}-\d{2}-\d{2}T/, '失败结果 startedAt 也应为 ISO 8601')
  assert.match(r.endedAt, /^\d{4}-\d{2}-\d{2}T/, '失败结果 endedAt 也应为 ISO 8601')
  assert.ok(Number.isInteger(r.durationMs), '失败结果 durationMs 为整数')
  console.log('PASS 失败结果同样带绝对时间')
}

// ── 3. FED_GUARD 禁自动续跑/再派活（静态契约） ──
assert.ok(execSrc.includes('严禁用 goal 自动续跑本任务'), 'FED_GUARD 应禁 goal 自动续跑')
assert.ok(execSrc.includes('create_goal'), 'FED_GUARD 应点名 create_goal')
assert.ok(execSrc.includes('update_goal(resume)'), 'FED_GUARD 应点名 resume')
assert.ok(execSrc.includes('严禁调用 federation_dispatch'), 'FED_GUARD 应禁再派活')
console.log('PASS FED_GUARD 禁自动续跑 + 再派活')

// ── 4. 执行层 goal/changed 监听 → disarm ──
{
  let handler
  let disarmCount = 0
  const liveAgent = { id: 'fed-guard-1' }
  const goalsSvc = {
    get(a) { assert.equal(a, liveAgent); return { activation: 'armed' } },
    disarm(a) { assert.equal(a, liveAgent); disarmCount++ },
  }
  const ctx = {
    agentLoop: {
      async create(id) {
        return {
          ctx: { tools: { restrict() {} }, systemPrompt: { section() {} } },
          id: 'fed-guard-1',
          followup() {},
          async whenIdle() {
            // 模拟 agent 在任务里 create_goal → goal 服务发 goal/changed（armed）
            handler({ agent: liveAgent, change: { operation: 'create' } })
          },
          session: { ownEvents: assistantEvents },
        }
      },
    },
    get: (name) => name === 'goals' ? goalsSvc : undefined,
    on: (evt, fn) => { if (evt === 'goal/changed') handler = fn; return () => {} },
  }
  const ex = createAgentExecutor(ctx, {})
  const r = await ex.run({ callId: 't3', capability: 'agent', params: { prompt: 'do' } }, () => {})
  assert.equal(r.ok, true)
  assert.ok(disarmCount >= 1, 'armed goal 应被 disarm（掐断自动续跑）')
  console.log('PASS 执行层 goal/changed → disarm（防自动续跑）')
}

// ── 5. daemon 失败分支透传时间 + 工具 schema/render ──
assert.ok(daemonSrc.includes('framed.startedAt'), 'daemon invoke-done 失败分支应透传 startedAt')
assert.ok(daemonSrc.includes('startedAt: result.startedAt'), 'daemon 出站 settle 应带 startedAt')
assert.ok(indexSrc.includes('startedAtText: { type: \'string\' }'), '工具 output schema 应含 startedAtText')
assert.ok(indexSrc.includes('[派活回执] 开始于'), '工具 render 应写绝对时间')
console.log('PASS daemon 失败分支透传 + 工具 schema/render 带绝对时间')

console.log('ALL PASS receipt-time')
