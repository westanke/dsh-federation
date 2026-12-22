/**
 * 派活约束同类矛盾全修回归（0.0.21，issue 本地留档-派活约束同类矛盾全修-20261222）：
 *   A1 派活 agent 作用域级硬守卫（隐藏/禁用内核续跑与再派活工具 + 屏蔽冲突引导段）
 *   A2 工具描述不再指向派活会话已隐藏的 "Federated peers" section
 *   A3 @成员 触发器与 REST /federation/invoke 不再绕过 fed- 守卫，且透传 via
 *   B1 工具失败回执同样拼绝对时间
 *   B2 cordis.patch.yml 默认与代码默认/面板一致
 *   B3 移除 name 可编辑项与「房间码」残留
 *   C1 file 高危门禁的入站/出站边界有代码与注释口径
 * 用法: node test/fed-contradictions.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const root = new URL('..', import.meta.url)
const read = p => readFileSync(new URL(p, root), 'utf8')
const indexSrc = read('index.js')
const clientSrc = read('client.js')
const execSrc = read('host/executor.js')
const permSrc = read('host/permission.js')
const patchSrc = read('cordis.patch.yml')

// ── A1：派活 agent 作用域级硬守卫（真实调用 createAgentExecutor） ──
const { createAgentExecutor, FED_GUARD, FED_DENIED_TOOLS, FED_SUPPRESSED_SECTIONS } =
  await import('../host/executor.js')
assert.ok(FED_DENIED_TOOLS.includes('create_goal') && FED_DENIED_TOOLS.includes('schedule_create')
  && FED_DENIED_TOOLS.includes('subagent') && FED_DENIED_TOOLS.includes('workflow')
  && FED_DENIED_TOOLS.includes('federation_dispatch'), 'A1 deny 清单应覆盖续跑/派生/再派活工具')
assert.ok(FED_SUPPRESSED_SECTIONS.includes('tool:goal') && FED_SUPPRESSED_SECTIONS.includes('tool:subagent')
  && FED_SUPPRESSED_SECTIONS.includes('tool:schedule') && FED_SUPPRESSED_SECTIONS.includes('tool:workflow'),
'A1 应屏蔽内核冲突引导段')

const denied = []
const suppressed = []
const agentCtx = {
  tools: { restrict: filter => { denied.push(filter); return () => {} } },
  systemPrompt: { section: def => { suppressed.push(def); return () => {} } },
}
const ctx = {
  get: () => undefined,
  on: () => () => {},
  agentLoop: {
    async create(id) {
      return {
        id, ctx: agentCtx,
        followup() {},
        async whenIdle() { return { ok: true, code: 'idle' } },
        session: { ownEvents: () => [] },
      }
    },
    abort() {},
  },
}
const ex = createAgentExecutor(ctx, {})
await ex.run({ callId: 'a1', capability: 'agent', params: { prompt: 'do' } }, () => {})
assert.equal(denied.length, 1, 'A1 应调用一次 tools.restrict({deny})')
for (const name of FED_DENIED_TOOLS) assert.ok(denied[0].deny.includes(name), `A1 deny 应含 ${name}`)
assert.equal(suppressed.length, FED_SUPPRESSED_SECTIONS.length, 'A1 应逐个屏蔽引导段')
for (const def of suppressed) {
  assert.ok(FED_SUPPRESSED_SECTIONS.includes(def.name), `A1 屏蔽段 ${def.name} 应在清单内`)
  assert.equal(def.text({}), '', `A1 屏蔽段 ${def.name} 应返回空串`)
}
console.log('PASS A1：agent.ctx 作用域级硬守卫 + 冲突引导段屏蔽')

// ── A2：工具描述不再引用派活会话已隐藏的 section ──
assert.ok(!indexSrc.includes('"Federated peers" system section'), 'A2 工具描述不应指向可能为空的 section')
assert.ok(!indexSrc.includes('Exact peer id from the Federated peers list'), 'A2 参数描述不应指向该 section')
assert.ok(FED_GUARD.includes('@成员 快捷派活'), 'A2/A3 FED_GUARD 应点名 @成员 快捷派活')
console.log('PASS A2：工具描述中性化 + FED_GUARD 覆盖 @成员')

// ── A3 + B1：真实 apply() 捕获工具与 REST 处理器 ──
assert.ok(!/Dispatch tasks with the federation_dispatch tool/.test(clientSrc), 'A3 @引用序列化不应注入派活指令')
assert.ok(/if \(\/\^fed-\/i\.test\(sid\)\) return undefined/.test(clientSrc), 'A3 @matchEnter 应拒绝 fed- 会话')
assert.ok(clientSrc.includes('sessionId: sid'), 'A3 @派活请求应带 sessionId 供服务端校验')
assert.ok(indexSrc.includes('invoke(target, capability, params, undefined, undefined, via)'), 'A3 REST 应透传 via')

const { apply } = await import('../index.js')
const sections = new Map()
const tools = new Map()
const routes = new Map()
const disposers = []
const ctxApply = {
  logger: { info() {}, warn() {}, error() {} },
  get: () => undefined,
  effect(h) { const d = h(); disposers.push(d); return d },
  inject(deps, h) {
    const d = h({
      systemPrompt: { section(s) { sections.set(s.name, s); return () => sections.delete(s.name) } },
      tools: { register(t) { tools.set(t.name, t); return () => tools.delete(t.name) } },
    })
    disposers.push(d)
    return d
  },
  on() { return () => {} },
  agentLoop: { async create(id) { return { id, followup() {}, async whenIdle() {}, abort() {} } } },
  webServer: { register(r) { routes.set(r.path, r.handler); return () => routes.delete(r.path) } },
}
apply(ctxApply, { peerId: 'SELF', transportMode: 'direct', listenPort: 43924 })
const fed = { id: 'fed-123', header: { id: 'fed-123' } }
const local = { id: 'local-123', header: { id: 'local-123' } }
assert.equal(sections.get('federation-peers').text({ session: fed }), '')
assert.equal(sections.get('federation-exec-guard').text({ session: fed }), FED_GUARD)
assert.ok(FED_GUARD.includes('严格按任务描述的范围执行'), 'FED_GUARD 应含「不做 prompt 外副作用」软约束')
assert.ok(sections.get('federation-peers').text({ session: local }).includes('Federated peers'))
assert.equal(sections.get('federation-exec-guard').text({ session: local }), '')

// B1：失败回执渲染也带绝对时间
const dispatchTool = tools.get('federation_dispatch')
const failRender = dispatchTool.output.render({}, {
  ok: false, code: 'peer-not-found',
  startedAtText: '2026-12-22 10:00:00', endedAtText: '2026-12-22 10:00:05',
})
assert.ok(failRender[0].text.includes('dispatch failed: peer-not-found'), 'B1 失败码应保留')
assert.ok(failRender[0].text.includes('[派活回执] 开始于 2026-12-22 10:00:00'), 'B1 失败渲染应带开始时间')
assert.ok(failRender[0].text.includes('完成于 2026-12-22 10:00:05'), 'B1 失败渲染应带完成时间')

// A3：REST /federation/invoke 对 fed- sessionId fail-closed
const fakeRes = () => {
  const out = { code: 0, body: null }
  return {
    out,
    writeHead(code) { out.code = code },
    end(text) { out.body = JSON.parse(text) },
  }
}
{
  const res = fakeRes()
  await routes.get('/federation/invoke')({
    on(event, cb) {
      if (event === 'data') queueMicrotask(() => cb(Buffer.from(JSON.stringify({ sessionId: 'fed-abc', target: 'B' }))))
      if (event === 'end') queueMicrotask(() => cb())
    },
    destroy() {},
  }, res)
  assert.equal(res.out.code, 400)
  assert.equal(res.out.body.code, 'dispatch-loop-guard', 'A3 REST 应拦 fed- 会话派活')
}
for (const d of disposers.reverse()) { try { d?.() } catch { /* 清理容错 */ } }
console.log('PASS A3/B1：@成员 + REST 守卫 + 失败回执绝对时间')

// ── B2 / B3：包内配置模板与面板文案 ──
assert.ok(patchSrc.includes("transportMode: 'iroh'"), 'B2 patch 默认传输模式应为 iroh')
assert.ok(patchSrc.includes("rendezvousBackend: 'git'"), 'B2 patch 默认会合方式应为 git')
assert.ok(!patchSrc.includes("name: 'DSH'"), 'B3 patch 不应再固化重复的 name 字段')
assert.ok(!/^\s{2}name: v =>/m.test(indexSrc), 'B3 EDITABLE_CONFIG 不应再收 name')
assert.ok(!clientSrc.includes('fName') && !clientSrc.includes('hName') && !clientSrc.includes('房间码')
  && !clientSrc.includes('room code'), 'B3 面板不应残留 name 与房间码文案')
console.log('PASS B2/B3：包内配置默认与面板文案对齐')

// ── C1：file 高危门禁入站/出站边界 ──
const { decide } = await import('../host/permission.js')
assert.equal(decide({ mode: 'default', capability: 'file' }).needsApproval, true, 'C1 入站 file 应仍判高危')
assert.ok(permSrc.includes('策略边界'), 'C1 应在 permission.js 写明入站/出站边界')
assert.ok(indexSrc.includes('fileAuthRequired: config.fileAuthRequired === true'), 'C1 入站 file-offer 严格模式应可开启')
assert.ok(indexSrc.includes('if (!isFileSendAllowed(p)) return { ok: false, code: \'invalid-params\' }'),
'C1 出站工具应有路径白名单约束')
console.log('PASS C1：file 高危判定的入站/出站边界口径一致')

console.log('PASS fed-contradictions：7 处矛盾全部有可证伪断言')
