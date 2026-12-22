/**
 * 第三批架构改进回归（0.0.26 未发布）：
 *   1. 附件随任务绑定：schema、白名单、发送失败收敛、附件元数据构造
 *   2. 结构化验收回执：extractAcceptance + executor prompt/回执
 *   3. 副作用权限分级：deniedToolsFor('read-only') + agent.ctx tools.restrict
 *   4. 每 target 串行队列：createTargetQueue 串行、跨 target 不阻塞、有界
 *   5. 结果落盘索引：按 idempotencyKey / sessionId 检索
 *
 * 用法: node test/third-batch.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { apply, createTargetQueue } from '../index.js'
import {
  createAgentExecutor, extractAcceptance, deniedToolsFor, FED_DENIED_TOOLS, FED_READ_ONLY_DENIED,
} from '../host/executor.js'

const ROOT = path.resolve('.')
const TMP = mkdtempSync(path.resolve('.fed-third-batch-'))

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
apply(ctx, {
  peerId: 'SELF', transportMode: 'direct', listenPort: 43961,
  cwd: ROOT, fileTransferDir: path.join(TMP, 'recv'), resultStoreDir: path.join(TMP, 'results'),
})
const dispatch = tools.get('federation_dispatch')
const result = tools.get('federation_result')
assert.ok(dispatch && result, '两个工具都应注册')

const exec = { agent: { id: 'local-agent' }, signal: { aborted: false } }

try {
  // ── 1. 纯函数 ──
  assert.deepEqual(deniedToolsFor('full'), FED_DENIED_TOOLS, 'full 保持旧 deny 列表')
  const ro = deniedToolsFor('read-only')
  assert.ok(FED_READ_ONLY_DENIED.every(t => ro.includes(t)), 'read-only 应含全部写类禁用工具')
  assert.ok(ro.includes('federation_dispatch'), 'read-only 仍含联邦硬禁工具')

  const acc = extractAcceptance('正文\n```json\n{"verdict":"ok","usable":true,"extra":1}\n```', ['verdict', 'usable', 'missing'])
  assert.deepEqual(acc, { verdict: 'ok', usable: true }, '验收回执按字段收敛')
  assert.equal(extractAcceptance('无任何代码块', ['verdict']), null, '缺代码块回 null')
  assert.equal(extractAcceptance('```json\n{bad\n```', ['verdict']), null, '非法 JSON 不抛')
  assert.equal(extractAcceptance('{}', []), undefined, '未要求验收时不解析')

  // ── 2. 每 target 串行队列 ──
  const q = createTargetQueue(2, 8)
  const order = []
  let release
  const gate = new Promise(r => { release = r })
  const p1 = q.run('B', async () => { order.push('start-1'); await gate; order.push('end-1'); return 1 })
  const p2 = q.run('B', async () => { order.push('start-2'); return 2 })
  await new Promise(r => setTimeout(r, 20))
  assert.deepEqual(order, ['start-1'], '同 target 第 2 个必须等第 1 个完成')
  assert.equal(q.stats('B').depth, 2)
  const full = await q.run('B', async () => 3)
  assert.equal(full.code, 'runtime-error', '超过每 target 上限应回固定码')
  assert.equal(full.text, 'target queue full')
  const other = await q.run('C', async () => 4)
  assert.equal(other, 4, '不同 target 不受阻塞')
  release()
  assert.deepEqual(await Promise.all([p1, p2]), [1, 2])
  assert.deepEqual(order, ['start-1', 'end-1', 'start-2'])
  assert.equal(q.stats('B').depth, 0, '结算后深度归零')

  // ── 3. executor：附件清单 + 验收要求 + read-only 授权 + 工具收紧 ──
  const traces = { followups: [], restricts: [], sections: [] }
  const agentCtx = {
    tools: { restrict: ({ deny }) => traces.restricts.push(deny) },
    systemPrompt: { section: opt => traces.sections.push(opt.name) },
  }
  const stubCtx = {
    logger: { info() {}, warn() {} },
    get: () => undefined,
    agentLoop: {
      async create(id) {
        return {
          id, ctx: agentCtx,
          followup(message) { traces.followups.push(message) },
          async whenIdle() {},
          abort() {},
          session: { ownEvents: () => [
            { type: 'assistant/message', seq: 1, data: { turn: 1, step: 1,
              message: { role: 'assistant', content: [{ type: 'text',
                text: '审查完毕\n```json\n{"usable":false,"reason":"PowerShell only"}\n```' }] } } },
          ] },
        }
      },
      abort() {},
    },
  }
  const executor = createAgentExecutor(stubCtx, { provider: 'test', model: 'test-model', cwd: ROOT })
  const runRes = await executor.run({
    callId: 'probe-1', target: 'SELF', capability: 'agent',
    params: {
      prompt: '审查 SKILL.md',
      fedAttachments: [{ name: 'SKILL.md', size: 123, sha256: 'abcdef0123456789' }],
      fedAcceptance: ['usable', 'reason'],
      fedAllowedEffects: 'read-only',
    },
  }, () => {})
  assert.equal(runRes.ok, true)
  const firstText = traces.followups[0].content.map(c => c.text || '').join('')
  assert.ok(firstText.includes('SKILL.md(123B, sha256:abcdef0123456789)'), '应注入附件清单')
  assert.ok(firstText.includes('federation_file 的 read 动作'), '应提示用 read 读附件')
  assert.ok(firstText.includes('JSON 代码块'), '应注入验收要求')
  assert.ok(firstText.includes('read-only：仅只读审查'), '应注入副作用授权提示')
  assert.ok(traces.restricts.length >= 1 && traces.restricts[0].includes('write'), 'read-only 应收紧写类工具')
  assert.deepEqual(runRes.result.acceptance, { usable: false, reason: 'PowerShell only' }, '回执应带结构化验收结果')

  // ── 4. dispatch schema + 附件白名单 + 结果索引 ──
  const props = dispatch.parameters.properties
  assert.ok(props.attachments && props.acceptance && props.allowedEffects, 'schema 应含第三批三个参数')
  // 放到工作区父目录，确保不在 fileSendRoots 内（TMP 在 ROOT 下会被白名单放行）
  const outside = path.resolve(ROOT, '..', '.fed-third-batch-outside.txt')
  writeFileSync(outside, 'secret', 'utf8')
  const blocked = await dispatch.execute({
    target: 'OFFLINE', prompt: 'x', wait: false, attachments: [outside],
  }, exec)
  assert.equal(blocked.ok, false)
  assert.equal(blocked.code, 'invalid-params', '白名单外附件应拒绝')
  rmSync(outside, { force: true })
  const missing = await dispatch.execute({
    target: 'OFFLINE', prompt: 'x', wait: false, attachments: [path.join(ROOT, 'no-such-attachment.md')],
  }, exec)
  assert.equal(missing.code, 'not-found', '不存在的附件应回 not-found')

  const bg = await dispatch.execute({
    target: 'OFFLINE', prompt: 'x', wait: false, idempotencyKey: 'third-batch-key',
  }, exec)
  assert.equal(bg.ok, true)
  const deadline = Date.now() + 3000
  let found
  while (Date.now() < deadline) {
    found = await result.execute({ callId: bg.callId })
    if (found.results.length) break
    await new Promise(r => setTimeout(r, 20))
  }
  assert.equal(found.results.length, 1, '后台结果应落盘')
  const byKey = await result.execute({ idempotencyKey: 'third-batch-key' })
  assert.ok(byKey.results.some(r => r.callId === bg.callId), '应可按 idempotencyKey 检索落盘索引')

  console.log('PASS third-batch：附件绑定/验收回执/副作用分级/串行队列/结果索引 可证伪')
} finally {
  for (const off of disposers.reverse()) { try { off?.() } catch { /* 清理容错 */ } }
  rmSync(TMP, { recursive: true, force: true })
}
