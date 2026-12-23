/**
 * goal guard × 模型回退 degradedSelect 回归（死循环隐患 P0-4）：
 * 老内核无 agent.model.select() 时，回退轮 select 抛错 → state.agent 置 null 重建。
 * 旧实现未 disarm 旧 agent 的 armed goal，且 guard listener 的 liveAgent.id !== state.agent.id
 * 恒真 → armed goal 永久残留 → goal-round-driver 反复续跑。
 * 用法：node test/goal-guard-degraded.mjs
 */
import assert from 'node:assert/strict'
import { createAgentExecutor } from '../host/executor.js'

const assistantEvent = text => ({
  data: { type: 'assistant/message', message: { content: [{ type: 'text', text }] } },
})

async function main() {
  const disarms = []
  let goalHandler
  const goalsSvc = {
    get() { return { activation: 'armed' } },
    disarm(agent) { disarms.push(agent.id) },
  }
  const creates = []
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    agentLoop: {
      async create(id, options) {
        creates.push({ id, model: options.model })
        let current = options.model
        return {
          ctx: { tools: { restrict() {} }, systemPrompt: { section() {} } },
          id,
          model: {
            select(sel) {
              if (current === 'A') throw new Error('select unavailable on old kernel')
              current = sel.model
            },
          },
          followup() {
            // 模拟 agent 在任务里 create_goal → goal 服务发 goal/changed(armed)
            if (current === 'A') goalHandler?.({ agent: this, change: { operation: 'create' } })
          },
          async whenIdle() {
            // 首模型 A 执行力失败 → 触发回退；回退轮 select 抛错 → degradedSelect 重建
            if (current === 'A') throw new Error('provider failure')
          },
          abort() {},
          session: { ownEvents() { return [assistantEvent('OK:' + current)] } },
        }
      },
      abort() {},
    },
    get: name => name === 'goals' ? goalsSvc : undefined,
    on: (evt, fn) => {
      if (evt === 'goal/changed') { goalHandler = fn; return () => {} }
      return () => {}
    },
  }
  const ex = createAgentExecutor(ctx, {
    provider: 'p', model: 'A',
    modelChain: [{ provider: 'p', model: 'A' }, { provider: 'p2', model: 'B' }],
  })
  const r = await ex.run({ callId: 'c1', capability: 'agent', params: { prompt: 'do' } }, () => {})
  assert.equal(r.ok, true)
  assert.equal(r.result.degradedSelect, true, '应标记 degradedSelect')
  assert.equal(creates.length, 2, 'select 失败后应以同一 sessionId 重建')
  assert.equal(creates[0].id, creates[1].id, '重建不得新开会话')
  assert.ok(disarms.length >= 1, `degradedSelect 应 disarm 旧 agent 的 armed goal，实际 ${disarms.length} 次`)
  assert.equal(disarms[0], creates[0].id, '应 disarm 首个 agent（持有 armed goal 的那个）')

  console.log('goal-guard-degraded: all assertions passed')
}

main().catch(err => { console.error(err); process.exit(1) })
