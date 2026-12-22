/**
 * 后台派活 + 结果回收回归（0.0.22，issue 本地留档-后台派活与结果回收-20261222）：
 *   wait:false 立即返回 callId，本地 agent 不阻塞；invoke 后台结算后可由 federation_result 取回。
 *   默认 wait:true 仍同步返回最终结果；派活会话拒绝清单含 federation_result。
 * 用法: node test/background-dispatch.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import path from 'node:path'
import { apply } from '../index.js'

const RESULT_DIR = mkdtempSync(path.resolve('.fed-results-'))
const tools = new Map()
const disposers = []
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
  webServer: { register() { return () => {} } },
}
apply(ctx, { peerId: 'SELF', transportMode: 'direct', listenPort: 43933, resultStoreDir: RESULT_DIR })
const dispatch = tools.get('federation_dispatch')
const result = tools.get('federation_result')
assert.ok(dispatch && result, '两个工具都应注册')

const exec = { agent: { id: 'local-agent' }, signal: { aborted: false } }

try {
  // 1. 后台模式：立即返回 pending + callId，不等待对端
  const t0 = Date.now()
  const bg = await dispatch.execute({ target: 'OFFLINE', prompt: 'x', wait: false }, exec)
  const elapsed = Date.now() - t0
  assert.equal(bg.ok, true, '后台派活应成功受理')
  assert.equal(bg.status, 'pending', '后台派活状态应为 pending')
  assert.match(bg.callId, /^tool-/, '应返回可追踪的 callId')
  assert.ok(elapsed < 200, `后台派活不应等待对端（耗时 ${elapsed}ms）`)

  // 2. 后台结算后结果可回收（离线目标 → peer-not-found，固定码）
  const deadline = Date.now() + 3000
  let found
  while (Date.now() < deadline) {
    found = await result.execute({ callId: bg.callId })
    if (found.results.length) break
    await new Promise(r => setTimeout(r, 20))
  }
  assert.equal(found.results.length, 1, '后台结果应写入结果表')
  assert.equal(found.results[0].callId, bg.callId, 'callId 应对应同一次派活')
  assert.equal(found.results[0].status, 'peer-offline', '离线目标应标记 peer-offline 提示而非终态 failed')
  assert.equal(found.results[0].code, 'peer-not-found', '固定码保持 peer-not-found 不变')
  assert.match(found.results[0].startedAt, /^\d{4}-\d{2}-\d{2}T/, '结果应带绝对时间')
  const rendered = result.output.render({}, found)[0].text
  assert.ok(rendered.includes('完成于'), 'render 应显示完成时间')

  // 2b. 回归：结果落盘，resultPath 指向完整 JSON，fullText 返回全文
  assert.ok(found.results[0].resultPath, '每项应带 resultPath')
  const persisted = path.join(RESULT_DIR, `${bg.callId}.json`)
  assert.ok(existsSync(persisted), '结果应落盘到 resultStoreDir')
  const disk = JSON.parse(readFileSync(persisted, 'utf8'))
  assert.equal(disk.callId, bg.callId, '落盘文件应含完整结果')
  assert.equal(disk.code, 'peer-not-found')
  const full = await result.execute({ callId: bg.callId, fullText: true })
  assert.equal(full.results[0].fullText, true, 'fullText 应标记')
  assert.equal(full.results[0].text, disk.text, 'fullText 应返回与落盘一致的完整 text')

  // 3. 省略 callId 时列出最近结果
  const recent = await result.execute({})
  assert.ok(recent.results.length >= 1, '最近结果列表应非空')

  // 4. 默认同步语义不变
  const sync = await dispatch.execute({ target: 'OFFLINE', prompt: 'x' }, exec)
  assert.equal(sync.ok, false, '默认同步派活仍返回最终结果')
  assert.equal(sync.code, 'peer-not-found')

  // 5. 派活会话拒绝清单含结果查询工具
  const { FED_DENIED_TOOLS } = await import('../host/executor.js')
  assert.ok(FED_DENIED_TOOLS.includes('federation_dispatch')
    && FED_DENIED_TOOLS.includes('federation_result'), '派活会话应隐藏派活与结果工具')

  // 6. 回归（#3）：sessionId 续接参数暴露且透传不破坏现有语义
  assert.ok(dispatch.parameters.properties.sessionId, '派活工具应暴露 sessionId 续接参数')
  const followup = await dispatch.execute({ target: 'OFFLINE', prompt: 'x', wait: false, sessionId: 'followup-1' }, exec)
  assert.equal(followup.ok, true, '带 sessionId 的后台派活应正常受理')
  assert.match(followup.callId, /^tool-/)

  console.log('PASS background-dispatch：后台派活立即返回 + 结果回收 + 同步语义不变')
} finally {
  for (const off of disposers.reverse()) { try { off?.() } catch { /* 清理容错 */ } }
  rmSync(RESULT_DIR, { recursive: true, force: true })
}
