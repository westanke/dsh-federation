/**
 * 派活执行约束按会话条件注入 system prompt 回归（0.0.20，issue 本地留档）：
 *   1. federation-peers 在普通会话显示成员清单，在 fed- 会话及其后代隐藏；
 *   2. federation-exec-guard 在普通会话为空，在 fed- 会话及其后代给出 FED_GUARD；
 *   3. 两段文字与 executor 首条 user message 前缀同源；
 *   4. session 缺席 fail-closed（不发清单、仍带约束）；
 *   5. 硬守卫（fed- 前缀 / dispatch-loop-guard / goal disarm / via）未被削弱。
 * 用法: node test/fed-guard-prompt.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { apply } from '../index.js'
import { FED_GUARD } from '../host/executor.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = rel => readFileSync(join(root, rel), 'utf8')

// 1. 静态契约：单一文案来源 + 硬守卫仍在
const exec = read('host/executor.js')
const index = read('index.js')
assert.ok(exec.includes('export const FED_GUARD'), 'FED_GUARD 应由 executor 导出供 systemPrompt 复用')
assert.ok(exec.includes('const messageText = FED_GUARD +'), 'executor 首条 user message 前缀仍应保留 FED_GUARD 兜底')
assert.ok(index.includes("from './host/executor.js'") && index.includes('FED_GUARD') && index.includes('getSessionVia'),
  'index 应 import 同一份 FED_GUARD 与会话 via 注册表')
assert.ok(index.includes("name: 'federation-exec-guard'"), '应注册 federation-exec-guard section')
assert.ok(index.includes('isFederationDescendant(session?.id, session?.header, subagentParents)'),
  '两段 section 应复用工具层谱系守卫')
assert.ok(index.includes('dispatch-loop-guard') && index.includes('isFederationDescendant(sessionId, header, subagentParents)'),
  '工具层硬守卫不得削弱')
assert.ok(exec.includes('goalsSvc.disarm') && exec.includes("ctx.on('goal/changed'"), 'goal disarm 硬守卫不得削弱')
assert.ok(read('host/daemon.js').includes('loop-detected'), '跨节点 via 环检测不得削弱')

// 2. 真正调用 apply() 捕获两段 section 的 text provider
const sections = new Map()
const disposers = []
const ctx = {
  logger: { info() {}, warn() {}, error() {} },
  get: () => undefined,
  effect(handler) { const dispose = handler(); disposers.push(dispose); return dispose },
  inject(deps, handler) {
    const scope = {
      systemPrompt: {
        section(def) {
          sections.set(def.name, def)
          return () => sections.delete(def.name)
        },
      },
      tools: {
        register() { return () => {} },
      },
    }
    const dispose = handler(scope)
    disposers.push(dispose)
    return dispose
  },
  on() { return () => {} },
  agentLoop: {
    async create(id) {
      return { id, followup() {}, async whenIdle() {}, abort() {}, session: { ownEvents: () => [] } }
    },
    abort() {},
  },
  webServer: { register() { return () => {} } },
}

try {
  apply(ctx, { peerId: 'SELF', transportMode: 'direct', listenPort: 43922 })
  const peers = sections.get('federation-peers')
  const guard = sections.get('federation-exec-guard')
  assert.ok(peers, '应注册 federation-peers')
  assert.ok(guard, '应注册 federation-exec-guard')
  assert.equal(peers.order, 600)
  assert.equal(guard.order, 590)

  // 普通本地会话：有成员清单、无执行约束
  const local = { id: 'local-abc', header: { id: 'local-abc' } }
  assert.ok(peers.text({ session: local }).includes('Federated peers'), '普通会话应看到成员清单')
  assert.equal(guard.text({ session: local }), '', '普通会话不得注入派活执行约束')

  // 派活会话：无成员清单、有完整 FED_GUARD
  const fed = { id: 'fed-123', header: { id: 'fed-123' } }
  assert.equal(peers.text({ session: fed }), '', '派活会话不得看到成员清单（消除自相矛盾）')
  assert.equal(guard.text({ session: fed }), FED_GUARD, '派活会话应注入 FED_GUARD 原文')
  assert.ok(guard.text({ session: fed }).includes('严禁调用 federation_dispatch'))
  assert.ok(guard.text({ session: fed }).includes('禁止 create_goal'))
  assert.ok(guard.text({ session: fed }).includes('严禁派生 subagent'))

  // 大小写变体
  const fedUpper = { id: 'FED-XYZ', header: { id: 'FED-XYZ' } }
  assert.equal(peers.text({ session: fedUpper }), '', 'FED- 变体同样隐藏成员清单')
  assert.equal(guard.text({ session: fedUpper }), FED_GUARD, 'FED- 变体同样注入约束')

  // 子 agent：header 兜底（事件未到时）
  const sub = { id: 'sub-1', header: { id: 'sub-1', origin: 'subagent', parentSession: 'fed-root' } }
  assert.equal(peers.text({ session: sub }), '', '派活子 agent 不看到成员清单')
  assert.equal(guard.text({ session: sub }), FED_GUARD, '派活子 agent 也应注入约束')

  // 普通子 agent 不受影响
  const localSub = { id: 'sub-2', header: { id: 'sub-2', origin: 'subagent', parentSession: 'local-abc' } }
  assert.ok(peers.text({ session: localSub }).includes('Federated peers'), '普通会话的子 agent 仍看到成员清单')
  assert.equal(guard.text({ session: localSub }), '', '普通会话的子 agent 不注入派活约束')

  // 多代子 agent：靠 subagent/start 维护的谱系图
  const sections2 = new Map()
  const ctx3 = {
    ...ctx,
    on(event, fn) {
      if (event === 'subagent/start') ctx3.emitSubagent = fn
      return () => {}
    },
    inject(deps, handler) {
      handler({
        systemPrompt: { section(def) { sections2.set(def.name, def); return () => {} } },
        tools: { register() { return () => {} } },
      })
      return () => {}
    },
  }
  apply(ctx3, { peerId: 'SELF2', transportMode: 'direct', listenPort: 43923 })
  assert.equal(typeof ctx3.emitSubagent, 'function', '应订阅 subagent/start 维护谱系')
  ctx3.emitSubagent({ id: 'sub-1', parentSessionId: 'fed-root' })
  ctx3.emitSubagent({ id: 'sub-2', parentSessionId: 'sub-1' })
  ctx3.emitSubagent({ id: 'sub-3', parentSessionId: 'sub-2' })
  const deep = { id: 'sub-3', header: { id: 'sub-3' } }
  assert.equal(sections2.get('federation-peers').text({ session: deep }), '', '第三代派活子 agent 不看到成员清单')
  assert.equal(sections2.get('federation-exec-guard').text({ session: deep }), FED_GUARD, '第三代派活子 agent 也注入约束')

  // session 缺席 fail-closed
  assert.equal(peers.text({}), '', 'session 缺席时不发成员清单')
  assert.equal(guard.text({}), FED_GUARD, 'session 缺席时 fail-closed 仍带约束')
} finally {
  for (const dispose of disposers.reverse()) {
    try { dispose?.() } catch { /* 清理容错 */ }
  }
}

console.log('PASS fed-guard-prompt：派活约束 system prompt 条件注入 + 成员清单隐藏 + 子 agent 谱系 + fail-closed')
